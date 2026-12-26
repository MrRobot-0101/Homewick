/**
 * Request ids: a change is applied once, however many times it is sent.
 *
 * The web app's outbox keeps changes made with no connection and sends them later. A send can time
 * out after the server has already done the work, so the outbox sends the same change again with
 * the same `X-Homewick-Request-Id`. This file remembers the answer to every successful write that came
 * with an id (for `REQUEST_ID_KEEP_DAYS`), and answers a repeat with that answer instead of running
 * the route again. Requests without the header are untouched, so older apps behave as before.
 *
 * - Only signed-in writes (`POST`, `PUT`, `PATCH`, `DELETE`) to the addresses the outbox sends to
 *   (`REMEMBERED`: list items, chore ticks, pet feeds, photo and file uploads) are remembered, and only
 *   successful ones (2xx).
 *   A refused request changed nothing, so running it again is safe. Answers from anywhere else (sign-in,
 *   devices, invites) can carry tokens, so they are never stored, even if a client sends an id.
 * - An id belongs to whoever first sent it (the member, or the wall display's session) and to that
 *   method and address. The same id for anything else is refused with `422 request_id_reused`.
 * - While the first copy is still being handled, a second answers `409 request_in_progress`; the
 *   outbox simply tries again a little later.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type Database from 'better-sqlite3';
import { LEGACY_REQUEST_ID_HEADER, REPLAYED_HEADER, REQUEST_ID_HEADER, REQUEST_ID_KEEP_DAYS, REQUEST_ID_PATTERN, REQUEST_IN_PROGRESS } from '@homewick/shared';
import type { AuthContext, Migration } from './types.js';
import { httpError } from './util.js';

export const idempotencyMigrations: Migration[] = [
  {
    id: 'core-requests-001',
    sql: `
      CREATE TABLE request_log (
        id TEXT PRIMARY KEY,
        who TEXT NOT NULL,
        method TEXT NOT NULL,
        url TEXT NOT NULL,
        status INTEGER NOT NULL,
        content_type TEXT,
        body TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX request_log_created ON request_log (created_at);
    `,
  },
];

/**
 * One person's (or wall display's) newest answers that are kept, far more than a phone holds back while offline. Trimmed
 * every `TRIM_EVERY` new ones, so there can be that many more for a while.
 */
export const KEEP_PER_OWNER = 2000;
const TRIM_EVERY = 100;
/** Longer addresses than any the app sends are not remembered. */
const MAX_URL_CHARS = 512;
/** Answers bigger than this are not kept word for word; a repeat gets the status and an empty body. */
const MAX_BODY_CHARS = 256 * 1024;
/** A copy still "in progress" after this long is assumed lost (the connection dropped mid-way). */
const IN_FLIGHT_LIMIT_MS = 2 * 60_000;
const PRUNE_EVERY_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const HEADER = REQUEST_ID_HEADER.toLowerCase();
const LEGACY_HEADER = LEGACY_REQUEST_ID_HEADER.toLowerCase();

interface LogRow {
  id: string;
  who: string;
  method: string;
  url: string;
  status: number;
  content_type: string | null;
  body: string | null;
  created_at: string;
}

/**
 * The addresses the outbox writes to, and the two the upload queues send files to (a lost answer must not add a
 * photo or a file twice). Their answers carry no secrets, so they are safe to keep.
 */
const REMEMBERED = [
  /^\/api\/lists\/[^/]+\/items(?:\/[^/]+)?$/,
  /^\/api\/chores\/[^/]+\/complete$/,
  /^\/api\/pets\/meals\/[^/]+\/fed$/,
  /^\/api\/attachments$/,
  /^\/api\/albums\/[^/]+\/photos$/,
];
export const isRemembered = (path: string): boolean => REMEMBERED.some((r) => r.test(path));

const isWrite = (method: string) => method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
const ownerOf = (auth: AuthContext): string => auth.memberId ?? `session:${auth.sessionId}`;

/** Forget request ids older than the keeping period. Returns how many went. */
export function pruneRequestLog(db: Database.Database, now: number = Date.now()): number {
  const cutoff = new Date(now - REQUEST_ID_KEEP_DAYS * DAY_MS).toISOString();
  return db.prepare('DELETE FROM request_log WHERE created_at < ?').run(cutoff).changes;
}

export function registerIdempotency(app: FastifyInstance): void {
  const db = app.db;
  const q = {
    get: db.prepare('SELECT * FROM request_log WHERE id = ?'),
    put: db.prepare(
      `INSERT OR IGNORE INTO request_log (id, who, method, url, status, content_type, body, created_at)
       VALUES (@id, @who, @method, @url, @status, @content_type, @body, @created_at)`,
    ),
    trim: db.prepare('DELETE FROM request_log WHERE rowid IN (SELECT rowid FROM request_log WHERE who = ? ORDER BY rowid DESC LIMIT -1 OFFSET ?)'),
  };
  /** Owner → answers stored since theirs were last trimmed. */
  const sinceTrim = new Map<string, number>();
  const trim = (who: string) => {
    const n = sinceTrim.get(who) ?? TRIM_EVERY;
    if (n >= TRIM_EVERY) q.trim.run(who, KEEP_PER_OWNER);
    sinceTrim.set(who, n >= TRIM_EVERY ? 1 : n + 1);
  };
  /** Request id → when its first copy started. */
  const inFlight = new Map<string, number>();
  /** Requests whose answer should be remembered, with their id and owner. */
  const pending = new WeakMap<FastifyRequest, { id: string; who: string }>();
  let lastPrune = 0;

  const prune = () => {
    const now = Date.now();
    if (now - lastPrune < PRUNE_EVERY_MS) return;
    lastPrune = now;
    try {
      pruneRequestLog(db, now);
    } catch (err) {
      app.log.warn({ err }, 'could not prune the request log');
    }
  };

  const release = (req: FastifyRequest) => {
    const p = pending.get(req);
    if (p) inFlight.delete(p.id);
  };

  // After sign-in checks (core auth's hooks were added first), before the route runs.
  app.addHook('preHandler', async (req, reply) => {
    if (!isWrite(req.method)) return;
    const raw = req.headers[HEADER] ?? req.headers[LEGACY_HEADER];
    if (raw === undefined) return;
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/api/') || !req.auth) return;
    const id = Array.isArray(raw) ? raw[0] : raw;
    if (!id || !REQUEST_ID_PATTERN.test(id)) throw httpError(400, 'validation', `${REQUEST_ID_HEADER}: expected 16–64 letters, digits, - or _`);
    const who = ownerOf(req.auth);

    const seen = q.get.get(id) as LogRow | undefined;
    if (seen) {
      if (seen.who !== who || seen.method !== req.method || seen.url !== req.url) {
        throw httpError(422, 'request_id_reused', 'That request id was already used for a different change');
      }
      reply.code(seen.status).header(REPLAYED_HEADER, '1');
      if (seen.content_type) reply.type(seen.content_type);
      return reply.send(seen.body ?? '');
    }
    // Anywhere else the id is checked (above) but the answer is not kept.
    if (!isRemembered(path) || req.url.length > MAX_URL_CHARS) return;

    const started = inFlight.get(id);
    if (started !== undefined && Date.now() - started < IN_FLIGHT_LIMIT_MS) {
      throw httpError(409, REQUEST_IN_PROGRESS, 'This change is already being saved');
    }
    inFlight.set(id, Date.now());
    pending.set(req, { id, who });
  });

  app.addHook('onSend', async (req, reply, payload) => {
    const p = pending.get(req);
    if (!p || reply.statusCode < 200 || reply.statusCode >= 300) return payload;
    let body: string | null = null;
    if (typeof payload === 'string') body = payload;
    else if (Buffer.isBuffer(payload)) body = payload.toString('utf8');
    else if (payload === null || payload === undefined) body = '';
    if (body !== null && body.length > MAX_BODY_CHARS) body = null;
    const type = reply.getHeader('content-type');
    try {
      q.put.run({
        id: p.id,
        who: p.who,
        method: req.method,
        url: req.url,
        status: reply.statusCode,
        content_type: typeof type === 'string' ? type : null,
        body,
        created_at: new Date().toISOString(),
      });
      trim(p.who);
      prune();
    } catch (err) {
      // The change itself is done; failing to remember it only loses the protection against a repeat.
      app.log.warn({ err }, 'could not remember a request id');
    }
    return payload;
  });

  app.addHook('onResponse', async (req) => release(req));
  app.addHook('onRequestAbort', async (req) => release(req));
}
