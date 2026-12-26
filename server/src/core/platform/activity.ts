/**
 * The household activity log: "Kate marked the boiler service done · 2 hours ago".
 *
 * Areas call `app.services.activity?.record({...})`; every entry carries the record's Visibility and
 * GET /api/activity filters each one for the viewer here, in one place. Children only see what the whole
 * household may see, wall displays see nothing. `record` never throws: a log line can't break a save.
 */
import type { FastifyInstance } from 'fastify';
import type { ActivityEntry, ActivityPage, ID, Visibility } from '@homewick/shared';
import type { PlatformServices } from '../types.js';
import { badRequest, forbidden, newId, nowIso } from '../util.js';
import { actorOf, canSee, normaliseVisibility, viewerOf, type Viewer } from './visibility.js';

type RecordInput = Parameters<NonNullable<PlatformServices['activity']>['record']>[0];

const MAX_SUMMARY = 300;
const MAX_VALUE = 200;
const MAX_CHANGES = 20;

/** Words in a field name that mean "this is a secret": never logged, whatever an area sends. */
const SECRET_WORDS = new Set(['pin', 'pins', 'token', 'tokens', 'key', 'keys', 'apikey', 'password', 'passwords', 'passcode', 'passphrase', 'secret', 'secrets', 'credential', 'credentials', 'otp', 'cvv', 'cvc']);

/** "apiKey", "api_key", "refresh-token", "PIN" → ['api','key'] … */
const fieldWords = (field: string): string[] =>
  field
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

export function isSecretField(field: string): boolean {
  const words = fieldWords(field);
  return words.some((w) => SECRET_WORDS.has(w)) || SECRET_WORDS.has(words.join(''));
}

/** Values that look like a credential whatever the field is called (API keys, bearer tokens, JWTs). */
export function looksSecret(value: string): boolean {
  return (
    /\b(sk|pk|rk)[-_](live|test|ant|proj)?[-_]?[A-Za-z0-9_-]{12,}/.test(value) ||
    /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i.test(value) ||
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./.test(value) ||
    /\b(ghp|gho|xox[abp])_[A-Za-z0-9]{12,}/.test(value) ||
    /\bya29\.[A-Za-z0-9_-]{12,}/.test(value)
  );
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Drop secret-looking changes and clip the rest. Returns what is safe to store and what was refused. */
export function cleanChanges(changes: RecordInput['changes']): { kept: ActivityEntry['changes']; refused: string[] } {
  const kept: ActivityEntry['changes'] = [];
  const refused: string[] = [];
  for (const c of Array.isArray(changes) ? changes : []) {
    if (!c || typeof c.field !== 'string' || !c.field.trim()) continue;
    const from = c.from == null ? null : String(c.from);
    const to = c.to == null ? null : String(c.to);
    if (isSecretField(c.field) || (from && looksSecret(from)) || (to && looksSecret(to))) {
      refused.push(c.field);
      continue;
    }
    if (from === to) continue;
    kept.push({ field: clip(c.field.trim(), 60), from: from === null ? null : clip(from, MAX_VALUE), to: to === null ? null : clip(to, MAX_VALUE) });
    if (kept.length >= MAX_CHANGES) break;
  }
  return { kept, refused };
}

interface Row {
  id: string;
  at: string;
  member_id: string | null;
  via_display: number;
  module: string;
  action: string;
  record_type: string;
  record_id: string | null;
  summary: string;
  changes: string;
  url: string | null;
  admin_only: number;
  adult_only: number;
  hidden_from: string;
  member_ids: string;
  former_member?: number;
}

const parseIds = (s: string): ID[] => {
  try {
    const v = JSON.parse(s) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

const visibilityOf = (r: Row): Visibility => ({ adminOnly: !!r.admin_only, adultOnly: !!r.adult_only, hiddenFrom: parseIds(r.hidden_from), memberIds: parseIds(r.member_ids) });

const toEntry = (r: Row): ActivityEntry => {
  let changes: ActivityEntry['changes'] = [];
  try {
    changes = JSON.parse(r.changes) as ActivityEntry['changes'];
  } catch {
    changes = [];
  }
  return {
    id: r.id,
    at: r.at,
    memberId: r.member_id,
    viaDisplay: !!r.via_display,
    module: r.module,
    action: r.action,
    recordType: r.record_type,
    recordId: r.record_id,
    summary: r.summary,
    changes,
    url: r.url,
    ...(r.former_member ? { formerMember: true } : {}),
  };
};

export interface ActivityQuery {
  limit?: number;
  before?: string | null;
  module?: string | null;
  memberId?: ID | null;
}

export function createActivity(app: FastifyInstance) {
  const db = app.db;
  const insert = db.prepare(
    `INSERT INTO platform_activity (id, at, member_id, via_display, module, action, record_type, record_id, summary, changes, url, admin_only, adult_only, hidden_from, member_ids)
     VALUES (@id, @at, @member_id, @via_display, @module, @action, @record_type, @record_id, @summary, @changes, @url, @admin_only, @adult_only, @hidden_from, @member_ids)`,
  );

  /** An area's say, by record type, on whether a stored line may still be shown to this viewer. */
  const screens = new Map<string, (viewer: Viewer, recordId: string | null, at: string) => boolean>();

  const service: NonNullable<PlatformServices['activity']> = {
    screen(recordType, check) {
      screens.set(recordType, check);
    },
    record(entry) {
      try {
        const summary = typeof entry.summary === 'string' ? entry.summary.trim() : '';
        if (!summary || !entry.module || !entry.action) return;
        const { kept, refused } = cleanChanges(entry.changes);
        if (refused.length) app.log.warn({ module: entry.module, fields: refused }, 'activity: refused secret-looking fields');
        if (looksSecret(summary)) {
          app.log.warn({ module: entry.module }, 'activity: refused a summary that looks like it holds a secret');
          return;
        }
        const who = actorOf(entry.actor);
        const v = normaliseVisibility(entry, entry.module);
        insert.run({
          id: newId(),
          at: nowIso(),
          member_id: who.memberId,
          via_display: who.viaDisplay ? 1 : 0,
          module: String(entry.module),
          action: String(entry.action),
          record_type: String(entry.recordType ?? ''),
          record_id: entry.recordId ?? null,
          summary: clip(summary, MAX_SUMMARY),
          changes: JSON.stringify(kept),
          url: typeof entry.url === 'string' && entry.url.startsWith('/') ? entry.url : null,
          admin_only: v.adminOnly ? 1 : 0,
          adult_only: v.adultOnly ? 1 : 0,
          hidden_from: JSON.stringify(v.hiddenFrom),
          member_ids: JSON.stringify(v.memberIds),
        });
        app.bus.publish('activity');
      } catch (err) {
        app.log.error({ err, module: entry?.module }, 'activity: could not record');
      }
    },
    restrict({ module, recordIds = [], url }, to) {
      try {
        const v = normaliseVisibility(to, module);
        const rows = db
          .prepare('SELECT * FROM platform_activity WHERE module = ? AND (record_id IN (SELECT value FROM json_each(?)) OR url = ?)')
          .all(module, JSON.stringify(recordIds), url ?? null) as Row[];
        const narrow = db.prepare('UPDATE platform_activity SET admin_only = ?, adult_only = ?, hidden_from = ?, member_ids = ? WHERE id = ?');
        db.transaction(() => {
          for (const r of rows) {
            const was = visibilityOf(r);
            let named = was.memberIds ?? [];
            if (v.memberIds.length) {
              named = named.length ? named.filter((id) => v.memberIds.includes(id)) : v.memberIds;
              // An empty list means everyone.
              if (!named.length) named = ['nobody'];
            }
            narrow.run(was.adminOnly || v.adminOnly ? 1 : 0, was.adultOnly || v.adultOnly ? 1 : 0, JSON.stringify([...new Set([...(was.hiddenFrom ?? []), ...v.hiddenFrom])]), JSON.stringify(named), r.id);
          }
        })();
        if (rows.length) app.bus.publish('activity');
      } catch (err) {
        app.log.error({ err, module }, 'activity: could not narrow earlier lines');
      }
    },
  };

  /** One page for `viewer`, newest first. The cursor is the position of the last entry returned. */
  function page(viewer: Viewer, q: ActivityQuery): ActivityPage {
    if (viewer.role === 'display') return { entries: [], nextCursor: null };
    const limit = Math.min(100, Math.max(1, Math.round(q.limit ?? 30)));
    const isGrownUp = viewer.role === 'admin' || viewer.role === 'adult';
    const where: string[] = [];
    const params: unknown[] = [];
    if (viewer.role !== 'admin') where.push('admin_only = 0');
    if (!isGrownUp) where.push('adult_only = 0');
    if (q.module) {
      where.push('module = ?');
      params.push(q.module);
    }
    if (q.memberId) {
      where.push('member_id = ?');
      params.push(q.memberId);
    }
    // Newest first by insertion order (rowid), which is also time order and never ties.
    let cursor: number | null = null;
    if (q.before) {
      cursor = Number(q.before);
      if (!Number.isInteger(cursor) || cursor <= 0) throw badRequest('before: not a valid cursor');
    }
    const disabled = new Set(app.settings.get().disabledModules as string[]);
    const out: (ActivityEntry & { seq: number })[] = [];
    const batch = Math.max(limit * 2, 50);
    // Scan in batches: some rows may be filtered out for this viewer, so keep going until the page is full.
    for (let scanned = 0; scanned < 20_000; scanned += batch) {
      const conds = [...where];
      const ps = [...params];
      if (cursor !== null) {
        conds.push('rowid < ?');
        ps.push(cursor);
      }
      const rows = db
        .prepare(`SELECT rowid AS seq, * FROM platform_activity ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY rowid DESC LIMIT ?`)
        .all(...ps, batch) as (Row & { seq: number })[];
      for (const r of rows) {
        cursor = r.seq;
        if (disabled.has(r.module)) continue;
        if (!canSee(visibilityOf(r), viewer, r.module)) continue;
        if (screens.get(r.record_type)?.(viewer, r.record_id, r.at) === false) continue;
        out.push({ ...toEntry(r), seq: r.seq });
        if (out.length > limit) break;
      }
      if (out.length > limit || rows.length < batch) break;
    }
    const entries = out.slice(0, limit);
    const last = entries[entries.length - 1];
    return { entries: entries.map(({ seq: _seq, ...e }) => e), nextCursor: out.length > limit && last ? String(last.seq) : null };
  }

  /** Remove entries older than `days`. Returns how many went. */
  function prune(days: number, now = new Date()): number {
    const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
    return db.prepare('DELETE FROM platform_activity WHERE at < ?').run(cutoff).changes;
  }

  return { service, page, prune };
}

export function registerActivityRoutes(app: FastifyInstance, activity: ReturnType<typeof createActivity>): void {
  app.get('/api/activity', async (req): Promise<ActivityPage> => {
    const viewer = viewerOf(req);
    if (viewer.role === 'display') throw forbidden('The wall display has no activity log');
    const q = req.query as { limit?: string; before?: string; module?: string; memberId?: string };
    const limit = q.limit ? Number(q.limit) : undefined;
    if (limit !== undefined && !Number.isFinite(limit)) throw badRequest('limit: expected a number');
    return activity.page(viewer, { limit, before: q.before ?? null, module: q.module || null, memberId: q.memberId || null });
  });
}
