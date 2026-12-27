import type { FastifyInstance } from 'fastify';
import { httpError } from './util.js';

/**
 * What a visitor to the public demo may not do (HOMEWICK_DEMO=1 only; nothing here runs otherwise).
 * =================================================================================================
 *
 * The demo hands every visitor a working sign-in, the admin's included, on one shared server. So the things an
 * admin of a real household can do that would spoil the demo for the next visitor, fill the host's disk or keep
 * someone's files are refused here, on the server, whatever the app shows:
 *
 *   - nothing is uploaded or kept: no photos, no documents, no file of any kind;
 *   - no backups, restore tests or exports;
 *   - the people, their PINs and who may sign in stay as they are: no invites, no joining, no new people;
 *   - trusted devices and wall displays cannot be removed, paired or signed out by another visitor;
 *   - the server's own settings stay put: storage limit, data providers and keys, Ember's set-up, the licence,
 *     which areas are on, and the household's sign-in rules.
 *
 * Everything else (events, lists, chores, plans, the look of the app) can be tried freely and is put back when
 * the demo resets.
 */
const NOT_IN_DEMO = 'This is the demo household, so that is switched off here.';

/** State-changing requests refused in the demo: [pattern, message]. GET and HEAD are handled separately. */
const REFUSED_WRITES: [RegExp, string][] = [
  [/^\/api\/admin\//, NOT_IN_DEMO],
  [/^\/api\/storage\//, NOT_IN_DEMO],
  // Data providers and their keys. Fetching the sample sources again is still allowed.
  [/^\/api\/discover\/admin\/sources\/[^/]+$/, NOT_IN_DEMO],
  [/^\/api\/vehicles\/dvla\/key$/, NOT_IN_DEMO],
  [/^\/api\/integrations\//, NOT_IN_DEMO],
  [/^\/api\/security\//, 'Devices are looked after for you in the demo.'],
  [/^\/api\/auth\/(invites|join|pin-upgrade|display-links|devices)(\/|$)/, 'The demo’s people and devices stay as they are.'],
  // Nobody new, and no PIN reset links. The sample people's own name, PIN, role and place in the household are
  // locked where members are changed (core/auth.ts); their colour and picture can still be tried.
  [/^\/api\/members$/, 'The demo’s people stay as they are.'],
  [/^\/api\/members\/[^/]+\/reset-pin$/, 'The demo’s people stay as they are.'],
  [/^\/api\/licence\//, NOT_IN_DEMO],
  [/^\/api\/albums\/[^/]+\/photos$/, 'Photos can’t be added to the demo.'],
  [/^\/api\/attachments(\/|$)/, 'Files can’t be added to the demo.'],
];
/** Reads refused in the demo. */
const REFUSED_READS: RegExp[] = [/^\/api\/admin\/export$/];
/** Admin actions that are harmless and part of trying the app out. */
const ALLOWED_WRITES: RegExp[] = [/^\/api\/admin\/update-notice\/dismiss$/];

/** Trusted-device rows the demo makes for visitors: kept for a day, and never more than this many. */
const DEMO_DEVICE_DAYS = 1;
const DEMO_DEVICE_LIMIT = 500;

/**
 * The seed script builds the sample household through the same routes a visitor uses, people and photos
 * included, from inside the server process. While it does, the guard stands aside. Nothing a visitor can send
 * reaches this: it is a function call in the server's own code, not a request.
 */
const paused = new WeakSet<FastifyInstance>();
export function pauseDemoGuard(app: FastifyInstance): () => void {
  paused.add(app);
  return () => void paused.delete(app);
}

export function registerDemoGuard(app: FastifyInstance): void {
  if (!app.config.demo) return;
  const refuse = (message: string) => httpError(403, 'demo', message);

  app.addHook('onRequest', async (req) => {
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/api/') || paused.has(app)) return;
    // No file is ever taken in, whatever the route: nothing a visitor sends is stored on the demo's disk.
    if (/multipart\/form-data/i.test(String(req.headers['content-type'] ?? ''))) throw refuse('Files and photos can’t be added to the demo.');
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (REFUSED_READS.some((re) => re.test(path))) throw refuse(NOT_IN_DEMO);
      return;
    }
    if (ALLOWED_WRITES.some((re) => re.test(path))) return;
    for (const [re, message] of REFUSED_WRITES) if (re.test(path)) throw refuse(message);
  });

  // Settings everyone shares: who may sign in, outside services and their keys, and which areas are on.
  app.addHook('preHandler', async (req) => {
    if (paused.has(app) || req.method !== 'PATCH' || (req.url.split('?')[0] ?? '') !== '/api/settings') return;
    const body = req.body as Record<string, unknown> | null | undefined;
    if (!body || typeof body !== 'object') return;
    if ('security' in body) throw refuse('The demo’s sign-in rules stay as they are.');
    if ('integrations' in body || 'disabledModules' in body) throw refuse(NOT_IN_DEMO);
  });

  // Every visitor's browser gets a trusted-device row. Old ones go, so the table cannot grow without end.
  let lastSweep = 0;
  app.addHook('onResponse', async () => {
    const now = Date.now();
    if (now - lastSweep < 5 * 60_000) return;
    lastSweep = now;
    try {
      sweepDemoDevices(app, now);
    } catch (err) {
      app.log.warn({ err }, 'could not tidy the demo’s device list');
    }
  });
}

/**
 * Remove demo visitors' device rows not used for a day, then those beyond the limit: browsers nobody is signed in
 * on go first, then the longest unused. Exported for the tests.
 */
export function sweepDemoDevices(app: FastifyInstance, now = Date.now(), limit = DEMO_DEVICE_LIMIT): number {
  const db = app.db;
  const cutoff = new Date(now - DEMO_DEVICE_DAYS * 86_400_000).toISOString();
  const stale = db.prepare("SELECT id FROM devices WHERE requested_via = 'demo' AND COALESCE(last_active_at, approved_at, requested_at) < ?").all(cutoff) as { id: string }[];
  const over = db
    .prepare(
      `SELECT d.id FROM devices d WHERE d.requested_via = 'demo'
       ORDER BY EXISTS (SELECT 1 FROM sessions s WHERE s.device_id = d.id) DESC, COALESCE(d.last_active_at, d.approved_at, d.requested_at) DESC LIMIT -1 OFFSET ?`,
    )
    .all(limit) as { id: string }[];
  const ids = [...new Set([...stale, ...over].map((r) => r.id))];
  if (!ids.length) return 0;
  const sessions: string[] = [];
  const drop = db.transaction((list: string[]) => {
    for (const id of list) {
      for (const s of db.prepare('SELECT id FROM sessions WHERE device_id = ?').all(id) as { id: string }[]) sessions.push(s.id);
      db.prepare('DELETE FROM sessions WHERE device_id = ?').run(id);
      db.prepare('DELETE FROM devices WHERE id = ?').run(id);
    }
  });
  drop(ids);
  app.bus.drop?.(sessions);
  return ids.length;
}
