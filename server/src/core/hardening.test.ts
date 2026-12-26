/**
 * Things every answer and every request must get right, whatever the route: how an address may be written,
 * what browsers are told, what the log keeps, and what the household's settings document may hold.
 */
import http from 'node:http';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { neverStored, pageSecurityPolicy, SIGNED_OUT_BODY_MS } from '../app.js';
import { createTestApp, type TestApp } from '../test/helpers.js';
import { redactLogUrl } from './proxy.js';

let t: TestApp;
let port: number;
beforeAll(async () => {
  t = await createTestApp();
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  port = (t.app.server.address() as net.AddressInfo).port;
});
afterAll(async () => {
  await t.close();
});

/** One request written by hand, so the request line is exactly what is sent. */
const send = (requestLine: string, cookie = '') =>
  new Promise<number>((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`${requestLine}\r\nHost: 127.0.0.1:${port}\r\nCookie: ${cookie}\r\nConnection: close\r\n\r\n`));
    let buf = '';
    s.on('data', (d) => (buf += d));
    s.on('end', () => resolve(Number(buf.split(' ')[1])));
    s.on('error', reject);
  });

describe('how a request names what it wants', () => {
  it('is a path on this server; a whole address or "*" is refused whoever sends it', async () => {
    const display = await t.pairDisplay('Hall', { areas: ['chores'] });
    expect(await send('GET /api/chores HTTP/1.1', display.cookie)).toBe(200);
    expect(await send('GET /api/lists HTTP/1.1', display.cookie)).toBe(403);
    expect(await send(`GET http://127.0.0.1:${port}/api/lists HTTP/1.1`, display.cookie)).toBe(400);
    expect(await send(`GET http://127.0.0.1:${port}/api/health HTTP/1.1`)).toBe(400);
    expect(await send('OPTIONS * HTTP/1.1')).toBe(400);
    expect(await send('GET /api/health HTTP/1.1')).toBe(200);
  });
});

describe('how long a request may take to arrive', () => {
  /** A POST whose headers arrive and whose body stops half-way. */
  const half = async (url: string, cookie: string, body: string) => {
    const arrived = new Promise((resolve) => t.app.server.once('request', resolve));
    const s = net.connect(port, '127.0.0.1', () =>
      s.write(`POST ${url} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nCookie: ${cookie}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body.slice(0, 5)}`),
    );
    let answer = '';
    s.on('data', (d) => (answer += d));
    s.on('error', () => undefined);
    const closed = new Promise<string>((resolve) => s.once('close', () => resolve(answer)));
    await arrived;
    return { s, closed, rest: () => s.write(body.slice(5)) };
  };

  it('is a minute for whoever is not signed in, and longer for a member', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const body = JSON.stringify({ name: 'Holiday packing', icon: 'x' });
      const visitor = await half('/api/auth/login', '', body);
      const refused = await half('/api/lists', '', body);
      const member = await half('/api/lists', t.cookie, body);
      await vi.advanceTimersByTimeAsync(SIGNED_OUT_BODY_MS + 1);
      await visitor.closed;
      await refused.closed;
      expect(member.s.destroyed).toBe(false);
      member.rest();
      expect(await member.closed).toMatch(/^HTTP\/1\.1 20/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a phone’s open live stream does not hold up stopping, and the database is closed', async () => {
    const other = await createTestApp();
    await other.app.listen({ port: 0, host: '127.0.0.1' });
    const address = other.app.server.address() as net.AddressInfo;
    const agent = new http.Agent({ keepAlive: true });
    const stream = await new Promise<http.IncomingMessage>((resolve, reject) =>
      http.get({ host: '127.0.0.1', port: address.port, path: '/api/stream', headers: { cookie: other.cookie }, agent }, resolve).on('error', reject),
    );
    expect(stream.statusCode).toBe(200);
    stream.resume();
    const started = Date.now();
    await other.close();
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(other.app.db.open).toBe(false);
    agent.destroy();
  }, 15_000);
});

describe('what browsers are told', () => {
  it('on every answer: no type guessing, no framing, no addresses passed to other sites', async () => {
    for (const url of ['/api/health', '/api/members', '/api/nothing-here']) {
      const r = await t.app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['x-frame-options']).toBe('DENY');
      expect(r.headers['referrer-policy']).toBe('same-origin');
      expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    }
  });

  it('the page runs its own scripts and the one written into it, and nothing else', () => {
    const page = '<html><head><script>setColours()</script><script type="module" src="/assets/app.js"></script></head></html>';
    const policy = pageSecurityPolicy(page);
    expect(policy).toMatch(/script-src 'self' 'sha256-[A-Za-z0-9+/]+='(;|$)/);
    expect(policy).not.toContain("'unsafe-eval'");
    expect(policy.match(/script-src[^;]*/)![0]).not.toContain("'unsafe-inline'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    // A different script written into the page would not match.
    expect(pageSecurityPolicy(page.replace('setColours()', 'somethingElse()'))).not.toBe(policy);
  });

  it('never to keep medicines, what was said to Ember, or where people are', async () => {
    for (const url of ['/api/medicines', '/api/medicines/today', '/api/assistant/conversations', '/api/assistant/memory', '/api/assistant/briefing', '/api/admin/ember/children', '/api/location/family', '/api/places', '/api/place-reminders']) {
      const r = await t.app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
      expect(r.headers['cache-control'], url).toBe('no-store');
    }
    // Ordinary reads, and the switches the app needs offline, are left alone.
    for (const url of ['/api/members', '/api/assistant/status', '/api/assistant/prefs', '/api/location/prefs']) {
      const r = await t.app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
      expect(r.headers['cache-control'], url).toBeUndefined();
    }
    expect(neverStored('/api/medicines-not-this')).toBe(false);
  });

  it('never to keep search results, deleted things, address searches or who is home', async () => {
    for (const url of ['/api/search?q=milk', '/api/trash', '/api/geocode?q=x', '/api/geocode/lookup?q=x', '/api/smarthome', '/api/smarthome/summary', '/api/discover/planner/areas?q=x']) {
      const r = await t.app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
      expect(r.headers['cache-control'], url).toBe('no-store');
    }
    expect(neverStored('/api/smarthome/status')).toBe(false);
  });

  it('never to keep the activity log, or the reminders still to come', async () => {
    for (const url of ['/api/activity', '/api/notifications/upcoming']) {
      const r = await t.app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
      expect(r.headers['cache-control'], url).toBe('no-store');
    }
  });

  it('asks for https only where the household is known to live at an https address', async () => {
    const plain = await t.app.inject({ method: 'GET', url: '/api/health' });
    expect(plain.headers['strict-transport-security']).toBeUndefined();
  });
});

describe('what the log keeps of an address', () => {
  it('leaves out feed keys, invite codes and the values in a link', () => {
    expect(redactLogUrl('/ical/abc123SECRET.ics')).not.toContain('abc123SECRET');
    expect(redactLogUrl('/api/auth/invites/K7Q2-PLMN-9XYZ')).toBe('/api/auth/invites/[secret]');
    expect(redactLogUrl('/join?code=K7Q2PLMN9XYZ')).toBe('/join?code=…');
    expect(redactLogUrl('/api/gcal/callback?code=4/0AbCd&state=xyz789')).toBe('/api/gcal/callback?code=…&state=…');
    expect(redactLogUrl('/display-login?key=legacyDisplayKey')).not.toContain('legacyDisplayKey');
    expect(redactLogUrl('/api/events?from=2026-12-01&to=2026-12-31')).toBe('/api/events?from=…&to=…');
    expect(redactLogUrl('/api/members')).toBe('/api/members');
  });
});

describe('the household settings document', () => {
  it('refuses a value of the wrong shape and stays readable', async () => {
    for (const bad of [{ integrations: { dealFeeds: null } }, { householdName: { a: 1 } }, { householdName: '' }, { interests: 'castles' }, { latitude: 'north' }, { display: { slideshowSeconds: 'fast' } }, { searchRadiusKm: 1e9 }]) {
      const r = await t.api('PATCH', '/api/settings', bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await t.api('GET', '/api/settings')).status).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie: t.cookie } })).statusCode).toBe(200);
  });

  it('keeps only the settings it knows', async () => {
    const r = await t.api('PATCH', '/api/settings', { householdName: 'The Larkmoors', somethingElse: { big: 'x'.repeat(1000) }, display: { nightStart: '22:00', extra: true }, integrations: { dealFeeds: ['https://deals.example/feed.xml'], other: 'x' } });
    expect(r.status).toBe(200);
    expect(r.body.householdName).toBe('The Larkmoors');
    expect(r.body.somethingElse).toBeUndefined();
    expect(r.body.display.extra).toBeUndefined();
    expect(r.body.display.nightStart).toBe('22:00');
    const stored = JSON.parse((t.app.db.prepare("SELECT value FROM settings WHERE key = 'household'").get() as { value: string }).value);
    expect(stored.somethingElse).toBeUndefined();
    expect(stored.integrations.other).toBeUndefined();
  });

  it('reads a document that already holds something odd as its defaults', async () => {
    const row = t.app.db.prepare("SELECT value FROM settings WHERE key = 'household'").get() as { value: string };
    const doc = { ...JSON.parse(row.value), householdName: { broken: true }, interests: 7, integrations: { dealFeeds: null }, display: { nightStart: 99, panels: 'x' }, madeUp: [1, 2, 3] };
    t.app.db.prepare("UPDATE settings SET value = ? WHERE key = 'household'").run(JSON.stringify(doc));
    // Any write makes the store read the document again.
    expect((await t.api('PATCH', '/api/settings', { units: 'metric' })).status).toBe(200);
    const s = (await t.api('GET', '/api/settings')).body;
    expect(typeof s.householdName).toBe('string');
    expect(Array.isArray(s.interests)).toBe(true);
    expect(s.integrationStatus.dealFeeds).toBe(0);
    expect(s.display.nightStart).toBe('21:30');
    expect(s.madeUp).toBeUndefined();
  });
});
