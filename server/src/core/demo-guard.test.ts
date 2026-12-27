/**
 * The public demo (HOMEWICK_DEMO=1): every visitor signs in as the sample household's admin on one shared server,
 * so what would spoil it for the next visitor, or keep anything on the host's disk, is refused by the server.
 * The network guard lasts for the whole process, so this file runs on its own.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { cookieFrom, TEST_PIN } from '../test/helpers.js';
import { sweepDemoDevices } from './demo-guard.js';

let app: FastifyInstance;
let dataDir: string;
let cookie = '';

const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.inject({ method, url, headers: { cookie, ...headers }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  let body: { error?: string; message?: string } & Record<string, unknown> = {};
  try {
    body = res.json();
  } catch {
    /* not JSON */
  }
  return { status: res.statusCode, body };
};

/** Every file under a folder, relative to it. */
const filesIn = (dir: string): string[] => (fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(dir, f)).isFile()) : []);

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-demo-guard-'));
  app = await buildApp({ demo: true, dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web') });
  await app.ready();
  const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { householdName: 'Demo Family', member: { name: 'Kate', pin: TEST_PIN }, timezone: 'Europe/London' } });
  expect(setup.statusCode, setup.body).toBe(200);
  cookie = cookieFrom(setup);
}, 30_000);

afterAll(async () => {
  await app?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const multipart = (field: string, filename: string, type: string, bytes: Buffer, extra: Record<string, string> = {}) => {
  const boundary = '----demoGuardTest';
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(extra)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
};
// The smallest PNG there is.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

describe('the demo household keeps nothing a visitor sends', () => {
  it('no photo can be added', async () => {
    const album = await call('POST', '/api/albums', { title: 'Visitor album' });
    const albumId = (album.body as { id?: string }).id ?? 'any';
    const up = multipart('photos', 'visitor.png', 'image/png', PNG);
    const res = await app.inject({ method: 'POST', url: `/api/albums/${albumId}/photos`, headers: { cookie, ...up.headers }, payload: up.payload });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('demo');
    expect((app.db.prepare('SELECT COUNT(*) AS n FROM photos').get() as { n: number }).n).toBe(0);
    expect(filesIn(path.join(dataDir, 'photos'))).toEqual([]);
  });

  it('no file can be attached to anything, by any route that takes files', async () => {
    const up = multipart('file', 'visitor.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n%%EOF\n'), { ownerType: 'calendar.event', ownerId: 'x' });
    for (const url of ['/api/attachments', '/api/calendar/import', '/api/anything/that/takes/a/file']) {
      const res = await app.inject({ method: 'POST', url, headers: { cookie, ...up.headers }, payload: up.payload });
      expect(res.statusCode, url).toBe(403);
      expect(res.json().error, url).toBe('demo');
    }
    expect((app.db.prepare('SELECT COUNT(*) AS n FROM attachments').get() as { n: number }).n).toBe(0);
    expect(filesIn(path.join(dataDir, 'attachments'))).toEqual([]);
  });

  it('no backup can be made, tested, scheduled or changed, and nothing is written to the backup folder', async () => {
    for (const [method, url, body] of [
      ['POST', '/api/admin/backups/run', {}],
      ['POST', '/api/admin/backups/restore-test', {}],
      ['PUT', '/api/admin/backups/settings', { enabled: true }],
    ] as const) {
      const r = await call(method, url, body);
      expect(r.status, url).toBe(403);
      expect(r.body.error, url).toBe('demo');
    }
    expect((app.db.prepare('SELECT COUNT(*) AS n FROM backup_runs').get() as { n: number }).n).toBe(0);
    expect(filesIn(path.join(dataDir, 'backups'))).toEqual([]);
  });

  it('no export can be downloaded', async () => {
    expect((await call('POST', '/api/admin/export/ticket', { parentPin: TEST_PIN })).body.error).toBe('demo');
    expect((await call('GET', '/api/admin/export?ticket=anything')).body.error).toBe('demo');
  });
});

describe('the demo household stays usable for the next visitor', () => {
  it('its people, PINs and sign-in rules cannot be changed', async () => {
    const me = (await call('GET', '/api/members')).body as unknown as { id: string }[];
    const id = me[0]!.id;
    // The sample people's own details are locked where members are changed.
    for (const [method, url, body] of [
      ['PATCH', `/api/members/${id}`, { name: 'Renamed' }],
      ['PATCH', `/api/members/${id}`, { pin: '739105', currentPin: TEST_PIN }],
      ['DELETE', `/api/members/${id}`, { parentPin: TEST_PIN }],
    ] as const) {
      expect((await call(method, url, body)).status, `${method} ${url}`).toBe(403);
    }
    for (const [method, url, body] of [
      ['POST', '/api/members', { name: 'Visitor', role: 'adult', pin: '739105' }],
      ['POST', `/api/members/${id}/reset-pin`, { parentPin: TEST_PIN }],
      ['POST', '/api/auth/invites', { parentPin: TEST_PIN, role: 'child' }],
      ['POST', '/api/auth/join', { code: 'x', pin: '739105' }],
      ['PATCH', '/api/settings', { security: { childPinsRequired: true }, parentPin: TEST_PIN }],
    ] as const) {
      const r = await call(method, url, body);
      expect(r.status, `${method} ${url}`).toBe(403);
      expect(r.body.error, `${method} ${url}`).toBe('demo');
    }
    expect(((await call('GET', '/api/settings')).body as { security?: { childPinsRequired: boolean } }).security?.childPinsRequired).toBe(false);
  });

  it('devices, the storage limit, providers, the licence and Ember’s set-up cannot be changed', async () => {
    for (const [method, url] of [
      ['POST', '/api/security/devices/revoke-others'],
      ['POST', '/api/security/devices/pair'],
      ['POST', '/api/auth/devices/sign-out-others'],
      ['POST', '/api/auth/display-links'],
      ['PUT', '/api/storage/quota'],
      ['PATCH', '/api/admin/providers/ticketmaster'],
      ['POST', '/api/admin/ember/providers'],
      ['PUT', '/api/admin/ember/safety'],
      ['POST', '/api/licence/import'],
      ['PATCH', '/api/discover/admin/sources/any'],
      ['PATCH', '/api/integrations/sources/deal-feeds'],
      ['PATCH', '/api/integrations/lookups/maps'],
      ['DELETE', '/api/integrations/saved-keys/dvla'],
      ['DELETE', '/api/vehicles/dvla/key'],
    ] as const) {
      const r = await call(method, url, { parentPin: TEST_PIN });
      expect(r.status, `${method} ${url}`).toBe(403);
      expect(r.body.error, `${method} ${url}`).toBe('demo');
    }
  });

  it('settings of the wrong shape are refused, so the sign-in page keeps working', async () => {
    expect((await call('PATCH', '/api/settings', { householdName: { not: 'a name' } })).status).toBe(400);
    expect((await call('PATCH', '/api/settings', { integrations: { dealFeeds: null } })).status).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/auth/status' })).statusCode).toBe(200);
  });

  it('outside services, their keys and which areas are on stay as they are', async () => {
    for (const body of [{ integrations: { dealFeeds: [] } }, { disabledModules: ['money'] }]) {
      const r = await call('PATCH', '/api/settings', body);
      expect([r.status, r.body.error], JSON.stringify(body)).toEqual([403, 'demo']);
    }
    expect(((await call('GET', '/api/settings')).body as { disabledModules: string[] }).disabledModules).toEqual([]);
  });

  it('the everyday things can still be tried', async () => {
    expect((await call('PATCH', '/api/settings', { units: 'imperial' })).status).toBe(200);
    expect((await call('POST', '/api/lists', { name: 'Visitor list' })).status).toBe(200);
    expect((await call('GET', '/api/admin/backups')).status).toBe(200);
  });

  it('visitors’ device rows are tidied: old ones go, and there is a ceiling', () => {
    const now = Date.now();
    const add = app.db.prepare("INSERT INTO devices (id, kind, name, user_agent, status, token_hash, requested_via, requested_at, approved_at, last_active_at) VALUES (?, 'member', 'Visitor', '', 'trusted', ?, 'demo', ?, ?, ?)");
    const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
    for (let i = 0; i < 12; i++) add.run(`fresh-${i}`, `h-fresh-${i}`, at(1), at(1), at(i / 100));
    for (let i = 0; i < 5; i++) add.run(`old-${i}`, `h-old-${i}`, at(60), at(60), at(30));
    const count = () => (app.db.prepare("SELECT COUNT(*) AS n FROM devices WHERE requested_via = 'demo'").get() as { n: number }).n;
    app.db.prepare("INSERT INTO sessions (id, token_hash, role, device_id, created_at, last_seen_at, expires_at) VALUES ('old-visit', 'h-old-visit', 'child', 'old-0', ?, ?, ?)").run(at(60), at(30), at(-60));
    const drop = vi.spyOn(app.bus as { drop: (ids: string[]) => void }, 'drop');
    expect(sweepDemoDevices(app, now, 500)).toBe(5);
    expect(drop).toHaveBeenCalledWith(['old-visit']); // their live updates close with them
    drop.mockRestore();
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM devices WHERE id LIKE 'old-%'").get()).toEqual({ n: 0 });
    const before = count();
    sweepDemoDevices(app, now, 10);
    expect(count()).toBe(Math.min(before, 10));
    // The household's own first device (made by setup) is never touched.
    expect((app.db.prepare("SELECT COUNT(*) AS n FROM devices WHERE requested_via = 'setup'").get() as { n: number }).n).toBe(1);
  });

  it('a browser someone is signed in on is kept before any number of newer ones nobody is', () => {
    const now = Date.now();
    const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
    const add = app.db.prepare("INSERT INTO devices (id, kind, name, user_agent, status, token_hash, requested_via, requested_at, approved_at, last_active_at) VALUES (?, 'member', 'Visitor', '', 'approved', ?, 'demo', ?, ?, ?)");
    add.run('signed-in', 'h-signed-in', at(5), at(5), at(5));
    app.db.prepare("INSERT INTO sessions (id, token_hash, role, device_id, created_at, last_seen_at, expires_at) VALUES ('a-visit', 'h-a-visit', 'child', 'signed-in', ?, ?, ?)").run(at(5), at(5), at(-60));
    for (let i = 0; i < 8; i++) add.run(`newer-${i}`, `h-newer-${i}`, at(0), at(0), at(0));
    sweepDemoDevices(app, now, 3);
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM devices WHERE id = 'signed-in'").get()).toEqual({ n: 1 });
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id = 'a-visit'").get()).toEqual({ n: 1 });
  });
});

describe('each visitor keeps their own place', () => {
  const visit = (from: string) => app.inject({ method: 'GET', url: '/api/auth/status', remoteAddress: from });

  it('wrong PINs for a sample person never pause them on everyone’s device', async () => {
    const id = ((await call('GET', '/api/members')).body as unknown as { id: string; name: string }[]).find((m) => m.name === 'Kate')!.id;
    const browsers: string[] = [];
    for (let i = 0; i < 4; i++) browsers.push(cookieFrom(await visit('198.51.100.10')));
    const signIn = (browser: string, pin: string) => app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: browser }, payload: { memberId: id, pin } });
    for (const browser of browsers.slice(0, 3)) for (let i = 0; i < 5; i++) await signIn(browser, '111111');
    expect((await signIn(browsers[0]!, TEST_PIN)).statusCode).toBe(429);
    expect((await signIn(browsers[3]!, TEST_PIN)).statusCode).toBe(200);
  }, 30_000);

  it('one network can only have so many new browsers trusted in an hour', async () => {
    const trusted = async (from: string) => (await visit(from)).json().device.status as string;
    for (let i = 0; i < 200; i++) expect(await trusted('198.51.100.20')).toBe('approved');
    expect(await trusted('198.51.100.20')).toBe('none');
    expect(await trusted('198.51.100.21')).toBe('approved');
  }, 30_000);
});
