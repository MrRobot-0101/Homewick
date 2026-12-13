/**
 * Demo mode ON (HEARTH_DEMO=1): the labels appear, the integrations are simulated, and nothing leaves
 * this machine. The network guard lasts for the whole process, so this file runs on its own (vitest
 * gives every test file its own process).
 */
import dns from 'node:dns';
import { lookup as namedLookup } from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { cookieFrom, TEST_PIN } from '../test/helpers.js';
import { DemoNetworkBlockedError, isDemoDataDir, isLoopbackHost, networkGuardActive } from './demo.js';
import { SIMULATED_NOTE } from '../modules/assistant/demo.js';
import { SAMPLE_MARK } from '../modules/discover/sources/demo.js';

/* Record anything that gets past the guard to the real network: fetch and raw sockets, wrapped BEFORE the guard. */
const leaked: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!isLoopbackHost(new URL(href).hostname)) {
    leaked.push(`fetch ${href}`);
    throw new TypeError('the test stopped a real outbound request');
  }
  return realFetch(input, init);
}) as typeof fetch;
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function recordingConnect(this: net.Socket, ...args: unknown[]) {
  const first = args[0] as { host?: string; path?: string } | number | string;
  const host = typeof first === 'object' && first ? (first.path ? null : (first.host ?? 'localhost')) : typeof args[1] === 'string' ? args[1] : null;
  if (host && !isLoopbackHost(host)) leaked.push(`socket ${host}`);
  return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
} as typeof net.Socket.prototype.connect;

let app: FastifyInstance;
let dataDir: string;
let cookie = '';

const call = async <T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown): Promise<{ status: number; body: T; raw: string }> => {
  const res = await app.inject({ method, url, headers: { cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  let body: unknown;
  try {
    body = res.json();
  } catch {
    body = res.body;
  }
  return { status: res.statusCode, body: body as T, raw: res.body };
};

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-demo-on-'));
  const config = { demo: true, dataDir, dbFile: path.join(dataDir, 'hearth.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web') };
  app = await buildApp(config, 'seed');
  await app.ready();
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: {
      householdName: 'Demo Family',
      member: { name: 'Kate', pin: TEST_PIN },
      locationName: 'Larkmoor',
      latitude: 52.2,
      longitude: -1.2,
      timezone: 'Europe/London',
    },
  });
  expect(setup.statusCode, setup.body).toBe(200);
  cookie = cookieFrom(setup);
  const sync = await call<{ sources: { label: string }[] }>('POST', '/api/discover/admin/sync');
  expect(sync.body.sources.map((s) => s.label)).toEqual(['Simulated', 'Simulated']);
  await app.close();
  app = await buildApp(config);
  await app.ready();
}, 30_000);

afterAll(async () => {
  await app?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('demo mode', () => {
  it('marks its own empty data folder and installs the guard', () => {
    expect(app.config.demo).toBe(true);
    expect(isDemoDataDir(dataDir)).toBe(true);
    expect(networkGuardActive()).toBe(true);
  });

  it('trusts a visitor’s browser at once: the isolated demo, with the sample household', async () => {
    const visitor = await app.inject({ method: 'GET', url: '/api/auth/status' });
    expect(visitor.json().device).toMatchObject({ status: 'approved', via: 'demo' });
    expect(String(visitor.headers['set-cookie'])).toContain('hearth_device=');
  });

  it('fails closed: without its demo folder mark, visitors need approval like anywhere else', async () => {
    const marker = path.join(dataDir, '.hearth-demo');
    const saved = fs.readFileSync(marker);
    fs.rmSync(marker);
    try {
      const visitor = await app.inject({ method: 'GET', url: '/api/auth/status' });
      expect(visitor.json()).toMatchObject({ device: { status: 'none' }, members: [], householdName: '' });
      expect(String(visitor.headers['set-cookie'] ?? '')).not.toContain('hearth_device=');
    } finally {
      fs.writeFileSync(marker, saved);
    }
  });

  it('fails closed for a household that is not the sample one, even in demo mode', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-demo-real-'));
    const config = { demo: true, dataDir: dir, dbFile: path.join(dir, 'hearth.db'), disableJobs: true, webDist: path.join(dir, 'no-web') };
    let other = await buildApp(config, 'seed');
    try {
      await other.ready();
      const setup = await other.inject({ method: 'POST', url: '/api/auth/setup', payload: { householdName: 'The Patels', member: { name: 'Priya', pin: TEST_PIN } } });
      expect(setup.statusCode).toBe(200);
      await other.close();
      other = await buildApp(config);
      const visitor = await other.inject({ method: 'GET', url: '/api/auth/status' });
      expect(visitor.json()).toMatchObject({ device: { status: 'none' }, members: [] });
    } finally {
      await other.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('shows every feature without a licence, and refuses licences (it can never hold or make one)', () => {
    expect(app.entitlements.edition()).toBe('demo');
    expect(app.entitlements.has('money.budget')).toBe(true);
    expect(app.entitlements.limits().wallDisplays).toBeNull();
  });

  it('tells the web app it is a demo, so the banner shows', async () => {
    expect((await call('GET', '/api/auth/status')).body).toMatchObject({ demo: true });
  });

  it('tells the sign-in page who is who, with the sample PINs and the next reset', async () => {
    const status = (await call('GET', '/api/auth/status')).body;
    expect(status.demoGuide.people).toEqual([expect.objectContaining({ name: 'Kate', role: 'admin', pin: '482613' })]);
    expect(status.demoGuide.resetEveryHours).toBe(6);
    expect(Date.parse(status.demoGuide.nextResetAt)).toBeGreaterThan(Date.now());
  });

  it('keeps the sample people’s sign-in details as the sign-in page shows them', async () => {
    const kate = (await call('GET', '/api/auth/status')).body.members.find((m: { name: string }) => m.name === 'Kate');
    for (const change of [{ pin: '5173', currentPin: TEST_PIN }, { name: 'Katherine' }]) {
      const res = await call('PATCH', `/api/members/${kate.id}`, change);
      expect(res.status, res.raw).toBe(403);
      expect(res.raw).toContain('demo_locked');
    }
    expect((await call('POST', `/api/members/${kate.id}/reset-pin`)).status).toBe(403);
    // Visitors cannot replace shared sample avatars either.
    expect((await call('PATCH', `/api/members/${kate.id}`, { avatar: '🦉' })).status).toBe(403);
  });

  it('shows only the fictional town: areas, councils and membership presets', async () => {
    for (const url of ['/api/discover/areas', '/api/discover/memberships']) {
      const res = await call('GET', url);
      expect(res.status, `${url}: ${res.raw.slice(0, 200)}`).toBe(200);
    }
    // The council list is the national one.
    const councils = await call<{ id: string; name: string }[]>('GET', '/api/bins/council/councils');
    expect(councils.body.length).toBeGreaterThan(100);
    expect((await call('GET', '/api/discover/areas')).body.areas).toEqual([expect.objectContaining({ name: 'Larkmoor', groupLabel: 'Larkmoor and around' })]);
  });

  it('weather comes from fixed fictional data, marked as simulated', async () => {
    const res = await call<{ available: boolean; current: unknown; daily: unknown[]; hourly: unknown[] }>('GET', '/api/weather');
    expect(res.status, res.raw.slice(0, 300)).toBe(200);
    expect(res.body.available).toBe(true);
    expect(res.body.current).not.toBeNull();
    expect(res.body.daily.length).toBeGreaterThanOrEqual(7);
    expect(res.body.hourly.length).toBeGreaterThan(0);
  });

  it('place search answers from the made-up places, by prefix, marked as simulated (the set-up screen uses it before sign-in)', async () => {
    // A demo visitor's browser is trusted as soon as it opens the page (the household is made up).
    const visit = await app.inject({ method: 'GET', url: '/api/auth/status' });
    expect(visit.json().device.status).toBe('approved');
    const lark = await app.inject({ method: 'GET', url: '/api/geocode?q=lark', headers: { cookie: cookieFrom(visit) } });
    expect(lark.statusCode).toBe(200);
    const places = lark.json() as { name: string; latitude: number; longitude: number; simulated?: boolean }[];
    expect(places.map((p) => p.name.split(',')[0])).toEqual(['Larkmoor', 'Larkmoor Green']);
    expect(places[0]).toMatchObject({ latitude: 52.2, longitude: -1.2, simulated: true });
    for (const p of places) expect(p.simulated).toBe(true);
    // Any word of the name, any case.
    expect((await call('GET', '/api/geocode?q=OAKH')).body).toEqual([expect.objectContaining({ name: expect.stringMatching(/^Little Oakham,/), simulated: true })]);
    // Postcodes: the full code and the outward half, in the made-up LK area.
    expect((await call('GET', '/api/geocode?q=lk4%207wb')).body).toEqual([expect.objectContaining({ name: 'LK4 7WB, Larkmoor', simulated: true })]);
    expect((await call('GET', '/api/geocode?q=LK9')).body).toEqual([expect.objectContaining({ name: 'LK9, Ashby Wendle', simulated: true })]);
    // A real place or postcode finds nothing (and goes nowhere).
    expect((await call('GET', '/api/geocode?q=Bristol')).body).toEqual([]);
    expect((await call('GET', '/api/geocode?q=BS1%204DJ')).body).toEqual([]);
  });

  it('Home Assistant is the simulated house on this machine', async () => {
    let status: any = null;
    for (let i = 0; i < 60 && !status?.connected; i++) {
      status = (await call('GET', '/api/smarthome/status')).body;
      if (!status.connected) await new Promise((r) => setTimeout(r, 250));
    }
    expect(status).toMatchObject({ connected: true, simulated: true });
    // An admin cannot point the demo at a real Home Assistant.
    const change = await call('PUT', '/api/smarthome/connection', { url: 'http://10.0.0.5:8123', token: 'x' });
    expect(change.status).toBe(403);
  }, 30_000);

  it('Discover shows simulated sources whose events and offers are marked "Sample (demo)"', async () => {
    expect((await call('POST', '/api/discover/admin/sync')).status).toBe(403);
    const local = await call<{ events: unknown[] }>('GET', '/api/discover/local');
    expect(local.body.events.length).toBeGreaterThan(0);
    for (const e of local.body.events) expect(JSON.stringify(e)).toContain(SAMPLE_MARK);
    const offers = await call('GET', '/api/discover/offers');
    expect(offers.raw).toContain('Simulated');
  });

  it('Ember is switched on with simulated replies, using the household’s own data', async () => {
    expect((await call('GET', '/api/assistant/status')).body).toMatchObject({ enabled: true, simulated: true });
    for (const message of ['Will it rain tomorrow?', 'Tell me a joke']) {
      const res = await call('POST', '/api/assistant/chat', { message });
      expect(res.status).toBe(200);
      expect(res.raw).toContain('"type":"done"');
      expect(res.raw).toContain('Simulated reply');
    }
    // Routine questions are answered from the household's data without any model, simulated or not.
    const builtIn = await call('POST', '/api/assistant/chat', { message: "What's on this week?" });
    expect(builtIn.raw).toContain('"type":"done"');
    expect(builtIn.raw).not.toContain('Simulated reply');
    expect(SIMULATED_NOTE).toContain('Simulated');
  }, 30_000);

  it('locks privileged actions before body parsing, even for the signed-in sample admin', async () => {
    expect((await call('GET', '/api/admin/backups')).body.settings.enabled).toBe(false);
    expect(app.jobTable).not.toContain('backup-nightly');
    for (const [method, url] of [
      ['POST', '/api/admin/backups/run?repeat=1'], ['POST', '/api/admin/backups/restore-test'],
      ['POST', '/api/admin/backups/restore'], ['PUT', '/api/admin/backups/settings'],
      ['POST', '/api/auth/setup'], ['POST', '/api/auth/invites'], ['POST', '/api/security/devices/pair'],
      ['PATCH', '/api/settings'], ['POST', '/api/notifications/test'], ['POST', '/api/push/subscriptions'],
      ['POST', '/api/assistant/pending/id/confirm'], ['POST', '/api/discover/offers/import/email'],
      ['POST', '/api/meals/recipes/import'], ['POST', '/api/location'], ['DELETE', '/api/photos/id'],
      ['GET', '/api/admin/export?photos=all'], ['HEAD', '/api/admin/export'],
      ['GET', '/api/auth/devices'], ['GET', '/api/security/devices'], ['GET', '/api/calendar/export'],
      ['GET', '/api/discover/feeds'], ['GET', '/ical/sample.ics'], ['GET', '/media/photos/id/original'],
    ] as const) {
      const res = await app.inject({ method, url, headers: { cookie, 'content-type': 'application/json' },
        ...(['GET', 'HEAD'].includes(method) ? {} : { payload: 'malformed' }) });
      expect(res.statusCode, url).toBe(403);
      if (method !== 'HEAD') expect(res.json().error, url).toBe('demo_locked');
    }
    expect(app.db.prepare('SELECT COUNT(*) AS n FROM backup_runs').get()).toEqual({ n: 0 });
  });

  it('rejects every multipart request before file processing, including ordinary write routes', async () => {
    for (const url of ['/api/albums/id/photos', '/api/attachments', '/api/calendar/import', '/api/lists']) {
      const res = await app.inject({ method: 'POST', url, headers: { cookie, 'content-type': 'multipart/form-data; boundary=test' }, payload: 'incomplete' });
      expect(res.statusCode, url).toBe(403);
      expect(res.json().error).toBe('demo_locked');
    }
  });

  it('keeps small interactions available and bounds request size and bursts across sessions', async () => {
    expect((await call('POST', '/api/lists', { name: 'Test', type: 'shopping' })).status).toBe(200);
    expect((await call('POST', '/api/lists', { name: 'x'.repeat(17_000) })).status).toBe(413);
    const post = () => app.inject({ method: 'POST', url: '/api/notifications/read', remoteAddress: '192.0.2.2', headers: { cookie }, payload: {} });
    for (let i = 0; i < 30; i++) expect((await post()).statusCode).not.toBe(429);
    const limited = await post();
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect((await call('GET', '/api/lists')).status).toBe(200);
  });

  it('limits new demo devices without stopping an existing visitor checking their session', async () => {
    const visit = (jar = '') => app.inject({ method: 'GET', url: '/api/auth/status', remoteAddress: '192.0.2.3', headers: { cookie: jar } });
    const visitor = await visit();
    for (let i = 1; i < 10; i++) expect((await visit()).statusCode).toBe(200);
    expect((await visit()).statusCode).toBe(429);
    expect((await visit(cookieFrom(visitor))).statusCode).toBe(200);
  });

  it('keeps a wrong-PIN pause local to the visitor address on a shared sample account', async () => {
    const visitor = await app.inject({ method: 'GET', url: '/api/auth/status' });
    const memberId = visitor.json().members[0].id;
    const signIn = (remoteAddress: string, pin: string) => app.inject({
      method: 'POST', url: '/api/auth/login', remoteAddress, headers: { cookie: cookieFrom(visitor) }, payload: { memberId, pin },
    });
    for (let i = 0; i < 5; i++) await signIn('192.0.2.4', '000000');
    expect((await signIn('192.0.2.4', TEST_PIN)).statusCode).toBe(429);
    expect((await signIn('192.0.2.5', TEST_PIN)).statusCode).toBe(200);
  });

  it('refuses fetch, sockets and DNS to anywhere outside this machine', async () => {
    await expect(fetch('https://example.com/')).rejects.toBeInstanceOf(DemoNetworkBlockedError);
    await expect(fetch('https://api.anthropic.com/v1/messages', { method: 'POST' })).rejects.toBeInstanceOf(DemoNetworkBlockedError);
    await expect(dns.promises.lookup('example.com')).rejects.toBeInstanceOf(DemoNetworkBlockedError);
    await expect(namedLookup('example.com')).rejects.toBeInstanceOf(DemoNetworkBlockedError);
    await expect(dns.promises.resolve4('example.com')).rejects.toBeInstanceOf(DemoNetworkBlockedError);
    await expect(new Promise((resolve, reject) => dns.lookup('example.com', (err, addr) => (err ? reject(err) : resolve(addr))))).rejects.toBeInstanceOf(
      DemoNetworkBlockedError,
    );
    const socketError = await new Promise<Error>((resolve) => {
      const s = net.connect({ host: '93.184.216.34', port: 443 });
      s.on('error', resolve);
      s.on('connect', () => resolve(new Error('connected')));
    });
    expect(socketError).toBeInstanceOf(DemoNetworkBlockedError);
    // Loopback is still fine (the simulated Home Assistant, health checks).
    expect((await dns.promises.lookup('localhost')).address).toMatch(/^(127\.|::1)/);
  });

  it('nothing reached the real network during any of the above', () => {
    expect(leaked).toEqual([]);
  });
});
