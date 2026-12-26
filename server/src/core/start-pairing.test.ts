/**
 * start.homewick.app (Homewick Cloud): a parent types a wall display's code from the start site into "Pair a wall
 * display"; the household approves the display and returns a one-time ticket for the parent's browser to hand over;
 * the display arrives at /display/join and collects its credential with that ticket. The start site itself is not
 * involved here (it never talks to the household), so these drive the household's side only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthStatus, StartPairing, TrustedDevicesView } from '@homewick/shared';
import { createTestApp, cookieFrom, TEST_PIN, type TestApp } from '../test/helpers.js';
import { pageSecurityPolicy } from '../app.js';
import { START_MINUTES } from './trust.js';

vi.setConfig({ testTimeout: 30_000 });

const PI = { 'user-agent': 'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36' };
let t: TestApp;
afterEach(async () => {
  vi.useRealTimers();
  await t?.close();
});

async function cloudApp(): Promise<TestApp> {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'hw-start-'));
  return createTestApp({ edition: 'free', config: { cloud: { installationId: '6f1c2a4e-1b2c-4d5e-8f90-123456789abc', licenceFile: path.join(dir, 'licence'), statusFile: path.join(dir, 'status.json') } } });
}

const startPair = (extra: Record<string, unknown> = {}) => t.api<StartPairing>('POST', '/api/security/devices/pair', { code: 'KX7P-3MRD', parentPin: TEST_PIN, kind: 'display', name: 'Kitchen', ...extra });

async function redeem(ticket: string, cookie = '') {
  const res = await t.app.inject({ method: 'POST', url: '/api/auth/device/start-ticket', headers: { ...PI, ...(cookie ? { cookie } : {}) }, payload: { ticket } });
  return { status: res.statusCode, body: res.json(), cookie: cookieFrom(res, cookie) };
}

describe('pairing a wall display with a start.homewick.app code', () => {
  it('approves the display, hands back a ticket, and the display collects a look-only session with it once', async () => {
    t = await cloudApp();
    const res = await startPair();
    expect(res.status).toBe(200);
    expect(res.body.start).toMatchObject({ householdName: 'Test Family', origin: 'https://start.homewick.app' });
    const { ticket, deviceId } = res.body.start;
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Only the hash is kept, and no display settings exist until the display arrives.
    expect(JSON.stringify(t.app.db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId))).not.toContain(ticket);
    expect((t.app.db.prepare('SELECT COUNT(*) AS n FROM display_links').get() as { n: number }).n).toBe(0);
    // Not listed while it waits for the display.
    const list = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body;
    expect([...list.devices, ...list.requests].some((d) => d.id === deviceId)).toBe(false);

    const got = await redeem(ticket);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ status: 'approved', kind: 'display', via: 'start' });
    expect(got.cookie).toContain('homewick_device=');
    expect(got.cookie).toContain('homewick_session=');
    const status = (await t.app.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie: got.cookie } })).json() as AuthStatus;
    expect(status.session).toMatchObject({ role: 'display', member: null, display: { name: 'Kitchen' } });

    const after = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.devices.find((d) => d.id === deviceId);
    expect(after).toMatchObject({ kind: 'display', name: 'Kitchen', via: 'start', status: 'approved', device: 'Chrome on Linux' });

    // Once only.
    expect((await redeem(ticket)).status).toBe(404);
  });

  it('needs an admin and their PIN, like any pairing', async () => {
    t = await cloudApp();
    expect((await startPair({ parentPin: '739104' })).status).toBe(401);
    const anon = await t.app.inject({ method: 'POST', url: '/api/security/devices/pair', payload: { code: 'KX7P-3MRD', parentPin: TEST_PIN, kind: 'display', name: 'Kitchen' } });
    expect(anon.statusCode).toBe(401);
    const { cookie } = await t.addMember({ name: 'Sam', role: 'adult' });
    const adult = await t.app.inject({ method: 'POST', url: '/api/security/devices/pair', headers: { cookie }, payload: { code: 'KX7P-3MRD', parentPin: TEST_PIN, kind: 'display', name: 'Kitchen' } });
    expect(adult.statusCode).toBe(403);
  });

  it('only for wall displays on Homewick Cloud; this household’s own codes still pair as before', async () => {
    t = await createTestApp({ edition: 'free' });
    const selfHosted = await startPair();
    expect(selfHosted.status).toBe(404);
    expect((selfHosted.body as unknown as { error: string }).error).toBe('bad_code');
    await t.close();

    t = await cloudApp();
    expect((await startPair({ kind: 'member' })).status).toBe(404);
    // A code this household made itself is still this household's.
    const display = await t.pairDisplay('Hall');
    expect(display.cookie).toContain('homewick_session=');
  });

  it('a ticket stops working if the admin who paired it stops being one before the display arrives', async () => {
    t = await cloudApp();
    const kim = await t.addMember({ name: 'Kim', role: 'admin' });
    const res = await t.app.inject({ method: 'POST', url: '/api/security/devices/pair', headers: { cookie: kim.cookie }, payload: { code: 'KX7P-3MRD', parentPin: TEST_PIN, kind: 'display', name: 'Kitchen' } });
    const { ticket } = (res.json() as StartPairing).start;
    expect((await t.api('PATCH', `/api/members/${kim.member.id}`, { role: 'adult', parentPin: TEST_PIN })).status).toBe(200);
    expect((await redeem(ticket)).status).toBe(404);
  });

  it('a ticket lasts ten minutes; a withdrawn one never works; nonsense is refused', async () => {
    t = await cloudApp();
    vi.useFakeTimers({ toFake: ['Date'] });
    const late = (await startPair()).body.start;
    vi.setSystemTime(Date.now() + (START_MINUTES * 60 + 5) * 1000);
    expect((await redeem(late.ticket)).status).toBe(404);
    vi.useRealTimers();

    const withdrawn = (await startPair({ name: 'Hall' })).body.start;
    expect((await t.api('DELETE', `/api/security/devices/start/${withdrawn.deviceId}`)).status).toBe(200);
    expect((await redeem(withdrawn.ticket)).status).toBe(404);

    for (const bad of ['', 'short', 'x'.repeat(43) + '!', 'a'.repeat(200)]) expect((await redeem(bad)).status, bad).toBe(400);
    expect((await redeem('A'.repeat(43))).status).toBe(404);
  });

  it('a display that is removed from Trusted devices stops working', async () => {
    t = await cloudApp();
    const { ticket, deviceId } = (await startPair()).body.start;
    const got = await redeem(ticket);
    expect((await t.api('POST', `/api/security/devices/${deviceId}/revoke`, { parentPin: TEST_PIN })).status).toBe(200);
    const status = (await t.app.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie: got.cookie } })).json() as AuthStatus;
    expect(status.session).toBeNull();
  });

  it('can set up a screen again for existing display settings', async () => {
    t = await cloudApp();
    const first = await t.pairDisplay('Kitchen');
    const { ticket } = (await startPair({ displayLinkId: first.displayLinkId })).body.start;
    const got = await redeem(ticket);
    const status = (await t.app.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie: got.cookie } })).json() as AuthStatus;
    expect(status.session?.display?.name).toBe('Kitchen');
    expect((await startPair({ displayLinkId: 'nope' })).status).toBe(404);
  });

  it('on Homewick Free, a ticket waiting for its screen holds the one wall display place', async () => {
    t = await cloudApp();
    const first = (await startPair()).body.start;
    // A second screen cannot be paired while the first one's ticket is unused.
    const second = await startPair({ name: 'Hall' });
    expect(second.status).toBe(403);
    expect((second.body as unknown as { error: string }).error).toBe('plus_required');
    // Withdrawn, the place is free again; the screen that then arrives is the household's one display, not paused.
    expect((await t.api('DELETE', `/api/security/devices/start/${first.deviceId}`)).status).toBe(200);
    const hall = (await startPair({ name: 'Hall' })).body.start;
    const got = await redeem(hall.ticket);
    expect(got.status).toBe(200);
    const settings = await t.app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: got.cookie } });
    expect(settings.statusCode).toBe(200);
    // Collected, it still counts: no third pairing.
    expect((await startPair({ name: 'Landing' })).status).toBe(403);
  });

  it('on Homewick Free, an expired ticket gives its place back', async () => {
    t = await cloudApp();
    vi.useFakeTimers({ toFake: ['Date'] });
    expect((await startPair()).status).toBe(200);
    vi.setSystemTime(Date.now() + (START_MINUTES * 60 + 5) * 1000);
    expect((await startPair({ name: 'Hall' })).status).toBe(200);
  });

  it('limits how fast tickets can be tried', async () => {
    t = await cloudApp();
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await redeem('B'.repeat(43))).status;
    expect(last).toBe(429);
  });

  it('a waiting ticket is always taken, apart from the limit on other asks', async () => {
    t = await cloudApp();
    const { ticket } = (await startPair()).body.start;
    for (let i = 0; i < 21; i++) await redeem('B'.repeat(43));
    expect((await redeem(ticket)).status).toBe(200);
  });
});

describe('a set-up link opened on a device somebody is using', () => {
  it('changes nothing unless they agreed to it', async () => {
    t = await cloudApp();
    const { ticket } = (await startPair()).body.start;
    const open = (payload: Record<string, unknown>) => t.app.inject({ method: 'POST', url: '/api/auth/device/start-ticket', headers: { ...PI, cookie: t.cookie }, payload });

    const refused = await open({ ticket });
    expect(refused.statusCode).toBe(409);
    expect((await t.api<AuthStatus>('GET', '/api/auth/status')).body.session?.member?.name).toBe('Alex');
    // The ticket is still good once they have said yes.
    expect((await open({ ticket, replaceSession: true })).statusCode).toBe(200);
  });
});

describe('page security policy', () => {
  it('lets Homewick Cloud pages reach start.homewick.app, and nothing else changes', () => {
    expect(pageSecurityPolicy('', { cloud: true })).toContain("connect-src 'self' https://start.homewick.app;");
    expect(pageSecurityPolicy('')).toContain("connect-src 'self';");
    expect(pageSecurityPolicy('').replace("connect-src 'self';", '')).toBe(pageSecurityPolicy('', { cloud: true }).replace("connect-src 'self' https://start.homewick.app;", ''));
  });
});
