/**
 * Recently deleted. An area deletes its record as it always has, then hands a snapshot here with
 * `trash.put(...)`; the snapshot is kept for the retention period (30 days by default) and can be put back
 * by the area's own `restore` handler, or removed for good (then `purge` tidies files).
 *
 * Duplicates are refused: a restore that hits a record with the same id (a UNIQUE/PRIMARY KEY clash) is
 * rolled back and answered with 409, and the item stays in Recently deleted. A synchronous handler runs
 * inside one transaction, so a half-restored record (parent without children) can't happen.
 */
import type { FastifyInstance } from 'fastify';
import type { DeletedItem, ID, SessionRole, Visibility } from '@homewick/shared';
import type { PlatformServices } from '../types.js';
import { forbidden, httpError, newId, notFound, nowIso } from '../util.js';
import { actorOf, canSee, normaliseVisibility, viewerOf, type Viewer } from './visibility.js';
import type { RetentionStore } from './retention.js';
import { whoDid } from './names.js';

type Handler = Parameters<NonNullable<PlatformServices['trash']>['handler']>[1];
type PutInput = Parameters<NonNullable<PlatformServices['trash']>['put']>[0];

interface Row {
  id: string;
  module: string;
  record_type: string;
  record_id: string;
  title: string;
  snapshot: string;
  deleted_at: string;
  deleted_by: string | null;
  via_display: number;
  purge_at: string;
  admin_only: number;
  adult_only: number;
  hidden_from: string;
  member_ids: string;
  children_may_restore: number;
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
const toItem = (r: Row): DeletedItem => ({
  id: r.id,
  module: r.module,
  recordType: r.record_type,
  recordId: r.record_id,
  title: r.title,
  deletedAt: r.deleted_at,
  deletedBy: r.deleted_by,
  purgeAt: r.purge_at,
});

const DAY = 86_400_000;
const isGrownUp = (role: SessionRole) => role === 'admin' || role === 'adult';

/** A SQLite unique/primary-key clash: the record (or one of its rows) is already back. */
const isDuplicate = (err: unknown): boolean => {
  const code = (err as { code?: string } | null)?.code ?? '';
  return code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || code === 'SQLITE_CONSTRAINT_UNIQUE';
};

export function createTrash(app: FastifyInstance, retention: RetentionStore) {
  const db = app.db;
  const handlers = new Map<string, Handler>();
  const insert = db.prepare(
    `INSERT INTO platform_trash (id, module, record_type, record_id, title, snapshot, deleted_at, deleted_by, via_display, purge_at, admin_only, adult_only, hidden_from, member_ids, children_may_restore)
     VALUES (@id, @module, @record_type, @record_id, @title, @snapshot, @deleted_at, @deleted_by, @via_display, @purge_at, @admin_only, @adult_only, @hidden_from, @member_ids, @children_may_restore)`,
  );
  const byId = db.prepare('SELECT * FROM platform_trash WHERE id = ?');
  const remove = db.prepare('DELETE FROM platform_trash WHERE id = ?');

  /** The area a record type belongs to: from its handler, else the part before the first dot. */
  const moduleOf = (recordType: string): string => handlers.get(recordType)?.module ?? recordType.split('.')[0] ?? recordType;

  const service: NonNullable<PlatformServices['trash']> = {
    handler(recordType, h) {
      handlers.set(recordType, h);
    },
    put(item: PutInput) {
      try {
        const module = moduleOf(item.recordType);
        const v = normaliseVisibility(item, module);
        const who = actorOf(item.actor);
        const now = new Date();
        const days = retention.get().trashDays;
        // The same record deleted twice (deleted, restored, deleted again) keeps only its latest snapshot.
        db.prepare('DELETE FROM platform_trash WHERE record_type = ? AND record_id = ?').run(item.recordType, item.recordId);
        const id = newId();
        insert.run({
          id,
          module,
          record_type: item.recordType,
          record_id: item.recordId,
          title: String(item.title ?? '').trim().slice(0, 200) || 'Untitled',
          snapshot: JSON.stringify(item.snapshot ?? null),
          deleted_at: now.toISOString(),
          deleted_by: who.memberId,
          via_display: who.viaDisplay ? 1 : 0,
          purge_at: new Date(now.getTime() + days * DAY).toISOString(),
          admin_only: v.adminOnly ? 1 : 0,
          adult_only: v.adultOnly ? 1 : 0,
          hidden_from: JSON.stringify(v.hiddenFrom),
          member_ids: JSON.stringify(v.memberIds),
          children_may_restore: item.childrenMayRestore ? 1 : 0,
        });
        app.bus.publish('trash');
        return id;
      } catch (err) {
        app.log.error({ err, recordType: item?.recordType }, 'trash: could not keep a deleted record');
        return null;
      }
    },
    async forget(recordType, change) {
      const rows = db.prepare('SELECT * FROM platform_trash WHERE record_type = ?').all(recordType) as Row[];
      let changed = false;
      for (const r of rows) {
        const next = change(JSON.parse(r.snapshot) as unknown);
        if (next === undefined) continue;
        changed = true;
        if (next === null) await runPurge(r);
        else db.prepare('UPDATE platform_trash SET snapshot = ? WHERE id = ?').run(JSON.stringify(next), r.id);
      }
      if (changed) app.bus.publish('trash');
    },
  };

  const enabled = (module: string) => app.moduleEnabled(module);

  /** Who may see it now, where its area limits that further than the stored visibility. */
  const membersNow = (r: Row): ID[] | null => handlers.get(r.record_type)?.membersNow?.(JSON.parse(r.snapshot) as unknown) ?? null;

  /** The visibility saved with the item. Where its area says who may see it now, the people named then do not count. */
  const savedVisibility = (r: Row): Visibility => (handlers.get(r.record_type)?.membersNowDecide ? { ...visibilityOf(r), memberIds: [] } : visibilityOf(r));

  function visibleTo(r: Row, viewer: Viewer): boolean {
    if (viewer.role === 'display') return false;
    if (!enabled(r.module)) return false;
    if (!canSee(savedVisibility(r), viewer, r.module)) return false;
    if (!isGrownUp(viewer.role) && !r.children_may_restore) return false;
    const now = membersNow(r);
    if (now && !(viewer.memberId && now.includes(viewer.memberId))) return false;
    return true;
  }

  function list(viewer: Viewer): DeletedItem[] {
    const rows = db.prepare('SELECT * FROM platform_trash WHERE purge_at > ? ORDER BY deleted_at DESC, rowid DESC').all(nowIso()) as Row[];
    return rows.filter((r) => visibleTo(r, viewer)).map(toItem);
  }

  /** Find an item the viewer may see; 404 otherwise (never say that something hidden exists). */
  function find(id: ID, viewer: Viewer): Row {
    const r = byId.get(id) as Row | undefined;
    if (!r || r.purge_at <= nowIso() || !visibleTo(r, viewer)) throw notFound('That is no longer in Recently deleted');
    return r;
  }

  async function restore(id: ID, viewer: Viewer): Promise<DeletedItem> {
    const r = find(id, viewer);
    const h = handlers.get(r.record_type);
    if (!h) throw httpError(409, 'no_handler', 'This can’t be put back at the moment');
    const snapshot = JSON.parse(r.snapshot) as unknown;
    const stored = savedVisibility(r);
    const now = membersNow(r);
    const name = h.logName?.(snapshot) ?? `“${r.title}”`;
    let pending: Promise<void> | null = null;
    try {
      db.transaction(() => {
        // Claim the item first, so two people pressing "Put back" at once can't both restore it.
        if (remove.run(r.id).changes === 0) throw notFound('That is no longer in Recently deleted');
        const out = h.restore(snapshot, viewer);
        if (out && typeof (out as Promise<void>).then === 'function') pending = out as Promise<void>;
      })();
      if (pending) await pending;
    } catch (err) {
      if (pending) {
        // An async handler failed after the claim was committed: keep the item so it can be tried again.
        try {
          insert.run(r);
        } catch (e) {
          app.log.error({ err: e }, 'trash: could not keep an item after a failed restore');
        }
      }
      if (isDuplicate(err)) throw httpError(409, 'already_exists', `“${r.title}” is already back, so it can’t be put back twice`);
      throw err;
    }
    app.services.activity?.record({
      module: r.module,
      action: 'restored',
      recordType: r.record_type,
      recordId: r.record_id,
      summary: `${whoDid(app, { memberId: viewer.memberId })} put back ${name}`,
      actor: { memberId: viewer.memberId },
      ...stored,
      ...(now ? { memberIds: stored.memberIds?.length ? stored.memberIds.filter((m) => now.includes(m)) : now } : {}),
    });
    app.bus.publish('trash');
    return toItem(r);
  }

  async function runPurge(r: Row): Promise<void> {
    remove.run(r.id);
    const h = handlers.get(r.record_type);
    if (!h?.purge) return;
    try {
      await h.purge(JSON.parse(r.snapshot) as unknown);
    } catch (err) {
      app.log.error({ err, recordType: r.record_type }, 'trash: purge clean-up failed');
    }
  }

  async function deleteForGood(id: ID, viewer: Viewer): Promise<void> {
    if (!isGrownUp(viewer.role)) throw forbidden('Only a grown-up can delete things for good');
    const r = find(id, viewer);
    await runPurge(r);
    app.bus.publish('trash');
  }

  /** Remove everything past its time. Returns how many went. */
  async function purgeExpired(now = new Date()): Promise<number> {
    const rows = db.prepare('SELECT * FROM platform_trash WHERE purge_at <= ?').all(now.toISOString()) as Row[];
    for (const r of rows) await runPurge(r);
    if (rows.length) app.bus.publish('trash');
    return rows.length;
  }

  /** Retention changed: every item's purge date follows the new setting. */
  function reschedule(days: number): void {
    const rows = db.prepare('SELECT id, deleted_at FROM platform_trash').all() as { id: string; deleted_at: string }[];
    const upd = db.prepare('UPDATE platform_trash SET purge_at = ? WHERE id = ?');
    db.transaction(() => {
      for (const r of rows) upd.run(new Date(Date.parse(r.deleted_at) + days * DAY).toISOString(), r.id);
    })();
  }

  return { service, list, restore, deleteForGood, purgeExpired, reschedule, handlers };
}

export function registerTrashRoutes(app: FastifyInstance, trash: ReturnType<typeof createTrash>): void {
  app.get('/api/trash', async (req): Promise<DeletedItem[]> => {
    const viewer = viewerOf(req);
    if (viewer.role === 'display') throw forbidden('The wall display can’t see deleted things');
    return trash.list(viewer);
  });
  app.post<{ Params: { id: string } }>('/api/trash/:id/restore', async (req): Promise<DeletedItem> => trash.restore(req.params.id, viewerOf(req)));
  app.delete<{ Params: { id: string } }>('/api/trash/:id', { config: { adult: true } }, async (req) => {
    await trash.deleteForGood(req.params.id, viewerOf(req));
    return { ok: true };
  });
}
