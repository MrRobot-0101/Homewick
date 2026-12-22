/**
 * Telling a self-hosted household that a new version of Homewick is out.
 *
 * Off until an admin says yes: they are asked once, on Today, and can change it in Settings → About Homewick.
 * While it is on, the server reads one small public file on Homewick's website, at most once a day:
 *
 *   - Nothing about the household is sent: no version, no installation id, no cookie, no "changed since" marker.
 *     The website sees what any website sees, the internet address the request came from.
 *   - It goes through the guarded request (core/outbound.ts), only ever to `VERSION_FILE_URL`. A redirect is not
 *     followed and a large answer is not read.
 *   - The time of day moves a little each day (`JITTER_MS`), so homes do not all ask together.
 *   - Never on Homewick Cloud, where updates are looked after for the household, and never in the demo.
 *
 * What comes back is text from outside, so none of it is trusted: a version must look exactly like a released
 * version, the wording is cut short and shown as plain text, and every link and command shown is Homewick's own.
 *
 * The file (all but `applicationVersion` may be missing):
 *
 *   applicationVersion  the newest released version, "0.9.12"
 *   security            true when that version fixes a security problem, false when it does not
 *   securityVersion     the newest version that fixed one, so a home several versions behind is told too
 *   summary             a sentence or two about what changed
 *
 * The answer is kept in `backup_settings` (a key/value table every database has; no schema change).
 */
import type Database from 'better-sqlite3';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import fs from 'node:fs';
import { z } from 'zod';
import type { AvailableUpdate, UpdateCheckStatus } from '@homewick/shared';
import { appVersion } from './backup.js';
import { outboundRequest } from './outbound.js';
import { compareVersions, releaseNotesUrl, shortVersion } from './upgrade.js';
import { httpError, parse } from './util.js';

export const VERSION_FILE_URL = 'https://homewick.app/version.json';
/** The `backup_settings` key that holds the UpdateCheckRecord. */
export const UPDATE_CHECK_KEY = 'update-check';

const HOUR = 3_600_000;
export const DAY_MS = 24 * HOUR;
/** Added to each day's wait: up to this long, at random. */
export const JITTER_MS = 4 * HOUR;
/** After switching it on, the first look is within this long. */
const FIRST_LOOK_MS = HOUR;
const TICK_MS = 10 * 60_000;
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 16 * 1024;
const SUMMARY_MAX = 300;

/** A released version and nothing else: "0.9.12" or "1.2". Never a pre-release (docs/INSTALL.md promises that). */
const RELEASED = /^(0|[1-9]\d{0,3})(\.(0|[1-9]\d{0,3})){1,2}$/;

/** What the version file said, once cleaned. */
export interface PublishedVersion {
  version: string;
  /** null: the file does not say. */
  security: boolean | null;
  securityVersion: string | null;
  summary: string | null;
}

export interface UpdateCheckRecord {
  enabled: boolean;
  /** An admin has said yes or no, so nobody is asked again. */
  answered: boolean;
  /** When to look next (ms). */
  nextAt: number | null;
  /** When the last request was made, whatever came of it (ms). */
  triedAt: number | null;
  /** When the file was last read successfully (ms). */
  checkedAt: number | null;
  /** The last request got no usable answer. */
  failed: boolean;
  latest: PublishedVersion | null;
  /** Admins who have closed the card for this version. */
  closed: { version: string; security: boolean; by: string[] } | null;
}

const EMPTY: UpdateCheckRecord = { enabled: false, answered: false, nextAt: null, triedAt: null, checkedAt: null, failed: false, latest: null, closed: null };

/* ───────────────────────────── What the file says ───────────────────────────── */

/** One line of plain text: no control characters or hidden ones that reorder the words around them. Not long. */
function cleanSummary(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.slice(0, MAX_BYTES).replace(/[\p{Cf}\p{Cs}\p{Co}]/gu, '').replace(/[\p{Cc}\s]+/gu, ' ').trim();
  if (!text) return null;
  const letters = [...text];
  return letters.length > SUMMARY_MAX ? `${letters.slice(0, SUMMARY_MAX).join('').trimEnd()}…` : text;
}

/** The parts of the version file Homewick uses, or null when it does not name a released version. */
export function cleanPublished(value: unknown): PublishedVersion | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  // A copy of the website that is not the real one says so.
  if (typeof v.channel === 'string' && v.channel !== 'production') return null;
  const version = v.applicationVersion;
  if (typeof version !== 'string' || !RELEASED.test(version)) return null;
  const sec = v.securityVersion;
  // A security fix newer than the newest version makes no sense: ignored.
  const securityVersion = typeof sec === 'string' && RELEASED.test(sec) && (compareVersions(sec, version) ?? 1) <= 0 ? sec : null;
  return { version, security: typeof v.security === 'boolean' ? v.security : null, securityVersion, summary: cleanSummary(v.summary) };
}

/** What to tell someone running `running`, or null when there is nothing newer (or the file is behind). */
export function availableUpdate(latest: PublishedVersion | null, running: string, inContainer: boolean): AvailableUpdate | null {
  if (!latest || (compareVersions(latest.version, running) ?? 0) <= 0) return null;
  const missesFix = latest.securityVersion ? (compareVersions(latest.securityVersion, running) ?? 0) > 0 : null;
  return {
    version: latest.version,
    // "No" needs both: `security` is about the newest version only, and `securityVersion` may be left over from before it.
    security: latest.security === true || missesFix ? 'yes' : latest.security === false && missesFix === false ? 'no' : 'unknown',
    summary: latest.summary,
    notesUrl: releaseNotesUrl(latest.version),
    guideUrl: `https://github.com/MrRobot-0101/Homewick/blob/v${latest.version}/docs/INSTALL.md#updating`,
    command: inContainer ? 'docker compose pull && docker compose up -d' : null,
  };
}

/** Running from the image? If not, the Docker command would be the wrong one to show. */
const inContainer = (): boolean => fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv');

/* ───────────────────────────── What is kept ───────────────────────────── */

const time = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Never throws: anything missing or unreadable is as if nobody had been asked, so it is off. */
export function readUpdateCheck(db: Database.Database): UpdateCheckRecord {
  try {
    const row = db.prepare('SELECT value FROM backup_settings WHERE key = ?').get(UPDATE_CHECK_KEY) as { value: string } | undefined;
    const v = (row ? JSON.parse(row.value) : null) as Partial<UpdateCheckRecord> | null;
    if (!v || typeof v !== 'object') return { ...EMPTY };
    const latest = v.latest && typeof v.latest === 'object' ? cleanPublished({ ...v.latest, applicationVersion: v.latest.version }) : null;
    const c = v.closed;
    return {
      enabled: v.enabled === true,
      answered: v.answered === true,
      nextAt: time(v.nextAt),
      triedAt: time(v.triedAt),
      checkedAt: time(v.checkedAt),
      failed: v.failed === true,
      latest,
      closed: c && typeof c.version === 'string' && Array.isArray(c.by) ? { version: c.version, security: c.security === true, by: c.by.filter((x): x is string => typeof x === 'string') } : null,
    };
  } catch {
    return { ...EMPTY };
  }
}

function write(db: Database.Database, record: UpdateCheckRecord): void {
  db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(UPDATE_CHECK_KEY, JSON.stringify(record));
}

/* ───────────────────────────── The daily look ───────────────────────────── */

/** Only a household that looks after its own updates: not Homewick Cloud, not the demo. */
export const updateCheckAvailable = (app: FastifyInstance): boolean => !app.config.cloud && !app.config.demo;

async function readVersionFile(): Promise<PublishedVersion | null> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  // The same words from every home: no version and nothing that tells one from another.
  const res = await outboundRequest(new URL(VERSION_FILE_URL), { headers: { accept: 'application/json', 'user-agent': 'Homewick (+https://homewick.app/)' }, signal, ownConnection: true });
  if (res.status !== 200 || !res.body) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`answered with HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  signal.addEventListener('abort', () => void reader.cancel().catch(() => undefined), { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error('the answer was too large');
    }
    chunks.push(value);
  }
  if (signal.aborted) throw new Error('timed out');
  return cleanPublished(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

/**
 * Look, if it is on and due. Resolves true when a request was made. The next time is written down before asking, so
 * a server that stops half-way, or restarts all day, still asks no more than once a day.
 */
export async function runUpdateCheck(app: FastifyInstance, opts: { now?: () => number; random?: () => number } = {}): Promise<boolean> {
  const now = opts.now ?? Date.now;
  const random = opts.random ?? Math.random;
  if (!updateCheckAvailable(app)) return false;
  const before = readUpdateCheck(app.db);
  if (!before.enabled) return false;
  const at = now();
  // A time further off than any wait means the server's clock was wrong when it was set.
  if (before.nextAt !== null && at < before.nextAt && before.nextAt - at <= DAY_MS + JITTER_MS) return false;
  write(app.db, { ...before, triedAt: at, nextAt: at + DAY_MS + Math.floor(random() * JITTER_MS) });

  let latest: PublishedVersion | null = null;
  try {
    latest = await readVersionFile();
    if (!latest) app.log.info('Looked for a new version of Homewick: the version file did not name a released version');
  } catch (err) {
    app.log.info(`Could not look for a new version of Homewick: ${(err as Error)?.message ?? 'no answer'}`);
  }
  // Read again: an admin may have switched it off, or closed the card, meanwhile.
  const after = readUpdateCheck(app.db);
  if (!after.enabled) return true;
  // With no usable answer, what was known before still stands.
  write(app.db, latest ? { ...after, latest, checkedAt: at, failed: false } : { ...after, failed: true });
  if (latest && JSON.stringify(latest) !== JSON.stringify(after.latest)) app.bus.publish('settings');
  return true;
}

/* ───────────────────────────── Admins only ───────────────────────────── */

export function updateCheckStatus(app: FastifyInstance, memberId: string | null, running: string = appVersion()): UpdateCheckStatus {
  const available = updateCheckAvailable(app);
  const r = readUpdateCheck(app.db);
  const enabled = available && r.enabled;
  const update = enabled ? availableUpdate(r.latest, running, inContainer()) : null;
  // Closed is for one version, and not once it turns out to be a security fix.
  const closed = Boolean(update && memberId && r.closed?.version === update.version && r.closed.by.includes(memberId) && (r.closed.security || update.security !== 'yes'));
  return {
    available,
    enabled,
    offer: available && !r.answered,
    running: shortVersion(running),
    checkedAt: enabled && r.checkedAt !== null ? new Date(r.checkedAt).toISOString() : null,
    failed: enabled && r.failed,
    update,
    closed,
  };
}

const admin = { config: { admin: true } } as const;

export function registerUpdateCheck(app: FastifyInstance): void {
  const status = (req: FastifyRequest) => updateCheckStatus(app, req.auth?.memberId ?? null);

  app.get('/api/admin/update-check', admin, async (req): Promise<UpdateCheckStatus> => status(req));

  /** Yes or no, from the question on Today or the switch in Settings. */
  app.patch('/api/admin/update-check', admin, async (req): Promise<UpdateCheckStatus> => {
    const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
    if (!updateCheckAvailable(app)) throw httpError(409, 'not_available', 'Updates are looked after for you here.');
    const r = readUpdateCheck(app.db);
    const now = Date.now();
    // Switching it off and on again does not bring the next request forward to less than a day after the last.
    const soon = now + Math.floor(Math.random() * FIRST_LOOK_MS);
    const nextAt = r.triedAt !== null && r.triedAt <= now ? Math.max(soon, r.triedAt + DAY_MS) : soon;
    write(app.db, { ...r, answered: true, enabled, nextAt: enabled ? (r.enabled ? r.nextAt : nextAt) : null });
    if (enabled !== r.enabled) {
      try {
        app.services.activity?.record({
          module: 'settings',
          action: enabled ? 'update-check-enabled' : 'update-check-disabled',
          recordType: 'settings',
          recordId: null,
          summary: `Looking for new versions of Homewick ${enabled ? 'switched on' : 'switched off'}`,
          url: null,
          actor: req,
          adminOnly: true,
        });
      } catch (err) {
        app.log.warn({ err }, 'could not write to the activity log');
      }
    }
    app.bus.publish('settings');
    return status(req);
  });

  /** Close the card for the admin who asks, for the version they saw. */
  app.post('/api/admin/update-check/close', admin, async (req): Promise<UpdateCheckStatus> => {
    const { version } = parse(z.object({ version: z.string().max(20) }), req.body);
    const memberId = req.auth?.memberId;
    if (!memberId) throw httpError(403, 'forbidden', 'Only a family member can close this');
    const update = status(req).update;
    if (update && update.version === version) {
      const r = readUpdateCheck(app.db);
      const security = update.security === 'yes';
      const by = r.closed?.version === version && r.closed.security === security ? r.closed.by : [];
      write(app.db, { ...r, closed: { version, security, by: [...new Set([...by, memberId])] } });
      app.bus.publish('settings');
    }
    return status(req);
  });

  app.scheduler.every('update-check', TICK_MS, async () => void (await runUpdateCheck(app)), { runAtStart: true });
}
