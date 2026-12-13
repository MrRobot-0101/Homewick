import type { FastifyInstance, FastifyReply } from 'fastify';
import { httpError } from './util.js';

// Demo visitors know the admin PIN. Decide on the matched route, before parsing a
// body, looking up credentials, recording an offline request or starting a job.
const restrictedReads = new Set([
  '/api/admin/export',
  '/api/admin/ember/providers/:id/models',
  '/api/auth/devices',
  '/api/auth/display-login',
  '/api/auth/invites/:code',
  '/api/security/devices',
  '/api/calendar/export',
  '/api/discover/feeds',
  '/api/discover/feeds/links',
  '/api/gcal/callback',
  '/api/gcal/calendars',
  '/api/licence/download',
  '/api/medicines/export',
]);

// Keep everyday demo interactions. New areas and administrative actions are
// locked by default. The simulated assistant may chat but cannot confirm actions.
const interactiveRoutes = new Set([
  '/api/auth/login', '/api/auth/logout',
  '/api/assistant/chat', '/api/assistant/pending/:id/cancel',
  '/api/notifications/read',
  '/api/smarthome/heating/:id', '/api/smarthome/hot-water/:id',
  '/api/smarthome/lights/:id', '/api/smarthome/lights/all-off', '/api/smarthome/scenes/:id/activate',
  '/api/discover/local/:id/saved', '/api/discover/local/:id/hidden', '/api/discover/local/:id/calendar',
  '/api/discover/offers/:id/mark', '/api/discover/suggestions/:id/dismiss',
]);

function interactive(route: string): boolean {
  if (interactiveRoutes.has(route)) return true;
  // These modules also offer imports, bulk operations or external lookups.
  if (/\/(?:import|refresh|settings|dvla|charging|clear|clear-done|copy-week|apply|archive|starter-recipes)(?:\/|$)/.test(route)) return false;
  return /^\/api\/(?:events|lists|chores|house|meals|medicines|money|occasions|pets|trips|vehicles|renewals)(?:\/|$)/.test(route);
}

// Per server, bounded even with many different clients. req.ip honours only
// explicitly trusted proxies. Separate budgets keep navigation and logout usable.
function minuteBudget(perClient: number, total: number) {
  const counts = new Map<string, number>();
  let until = 0;
  let used = 0;
  return (ip: string, now: number) => {
    if (now >= until) {
      until = now + 60_000;
      counts.clear();
      used = 0;
    }
    const count = counts.get(ip) ?? 0;
    if (count >= perClient || used >= total) return Math.ceil((until - now) / 1000);
    counts.set(ip, count + 1);
    used++;
    return 0;
  };
}

function slowDown(reply: FastifyReply, seconds: number): never {
  reply.header('Retry-After', seconds);
  throw httpError(429, 'demo_busy', 'Please wait a moment before trying again in the shared demo.');
}

export function registerDemoAccess(app: FastifyInstance): void {
  const reads = minuteBudget(600, 6000);
  const writes = minuteBudget(30, 240);
  const signIns = minuteBudget(10, 100);
  const status = minuteBudget(60, 600);
  const devices = minuteBudget(10, 100);
  const chat = minuteBudget(10, 80);
  const admin = minuteBudget(30, 300);

  app.addHook('onRequest', async (req, reply) => {
    const route = req.routeOptions.url ?? '';
    const read = req.method === 'GET' || req.method === 'HEAD';
    const blocked = read
      ? restrictedReads.has(route) || route.startsWith('/ical/') ||
        (route === '/media/photos/:id/:variant' && (req.params as { variant: string }).variant === 'original')
      : req.routeOptions.config.admin || !interactive(route);
    if (blocked || /^multipart\//i.test(req.headers['content-type'] ?? '')) {
      throw httpError(403, 'demo_locked', 'This action is disabled in the shared demo.');
    }
    if (!route.startsWith('/api/') && !route.startsWith('/media/')) return;
    if (route === '/api/health') return;
    let budget = read ? reads : writes;
    if (route === '/api/auth/status') budget = status;
    else if (route === '/api/auth/login') budget = signIns;
    else if (route === '/api/auth/logout') budget = reads;
    else if (route === '/api/assistant/chat') budget = chat;
    else if (route.startsWith('/api/admin/')) budget = admin;
    const wait = budget(req.ip, Date.now());
    if (wait) slowDown(reply, wait);
  });

  // Auth has now resolved the device cookie. A fresh status request creates a
  // database row. An existing visitor checking their session does not.
  const streams = new Map<string, number>();
  let openStreams = 0;
  app.addHook('preHandler', async (req, reply) => {
    const route = req.routeOptions.url;
    if (route === '/api/auth/status' && !req.hearthDevice) {
      const wait = devices(req.ip, Date.now());
      if (wait) slowDown(reply, wait);
    }
    // SSE clients can stay connected indefinitely, beyond any rate window.
    if (route !== '/api/stream') return;
    const ip = req.ip;
    const active = streams.get(ip) ?? 0;
    if (active >= 12 || openStreams >= 200) slowDown(reply, 10);
    streams.set(ip, active + 1);
    openStreams++;
    reply.raw.once('close', () => {
      openStreams--;
      const remaining = (streams.get(ip) ?? 1) - 1;
      if (remaining) streams.set(ip, remaining);
      else streams.delete(ip);
    });
  });
}
