import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AuthStatus, DeviceRequestResult, DeviceSession, DisplayInfo, DisplayLink, HouseholdSettings, Member, PinResetLink, StepUpGrant, TrustedDevicesView } from '@homewick/shared';
import { buildApp } from '../app.js';
import { createTestApp, cookieFrom, deviceOnly, pairWithCode, TEST_PIN, type TestApp, withoutIdsOrTimes } from '../test/helpers.js';
import { displayCookie } from '../test/scenario-kit.js';
import { createResetLink, hashPin, isWeakPin, Limiter, requireStepUp, storedCode } from './auth.js';
import { plusLicence, TEST_KEYS } from '../test/licence-fixtures.js';

// Every PIN check is a deliberate scrypt hash, so these tests are slower than most.
vi.setConfig({ testTimeout: 30_000 });

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

async function call<T = any>(app: FastifyInstance, cookie: string | null, method: Method, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method, url, headers: { ...(cookie ? { cookie } : {}), ...headers }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: any;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  // The cookies the browser holds afterwards: what it sent, updated by what the response set.
  return { status: res.statusCode, body: parsed as T, cookie: cookieFrom(res, cookie ?? ''), res };
}

/** Signing in on the household's trusted family computer (the device the admin set up on). */
const login = (t: TestApp, memberId: string, pin?: string, headers: Record<string, string> = {}) =>
  call(t.app, t.deviceCookie, 'POST', '/api/auth/login', { memberId, ...(pin !== undefined ? { pin } : {}) }, headers);

/** Records every activity line instead of the real log, so a test can see what auth wrote. */
function spyActivity(app: FastifyInstance) {
  const record = vi.fn();
  app.services.activity = { record };
  return record;
}

describe('core auth', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('reports status and guards the API', async () => {
    const anon = await t.app.inject({ method: 'GET', url: '/api/members' });
    expect(anon.statusCode).toBe(401);
    const status = await t.api('GET', '/api/auth/status');
    expect(status.body.setupComplete).toBe(true);
    expect(status.body.session.member.name).toBe('Alex');
    expect(status.body.session.mustSetPin).toBeUndefined();
    expect((await t.api('GET', '/api/members')).body).toHaveLength(1);
  });

  it('does not apply a change kept for one person as whoever is signed in by the time it arrives', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const list = await t.api('POST', '/api/lists', { name: 'Shopping', type: 'shopping' });
    const url = `/api/lists/${list.body.id}/items`;
    const add = (cookie: string, owner: string, text: string) => call(t.app, cookie, 'POST', url, { text }, { 'x-homewick-change-owner': owner });

    const refused = await add(sam.cookie, t.admin.id, 'Milk');
    expect(refused.status).toBe(401);
    expect(refused.body.error).toBe('signed_in_changed');
    expect((await call(t.app, t.cookie, 'GET', `/api/lists/${list.body.id}`)).body.items).toEqual([]);
    expect((await add(sam.cookie, sam.member.id, 'Eggs')).status).toBe(200);
  });

  it('knows a wall display’s own changes by its display id', async () => {
    const display = await t.pairDisplay('Hall');
    const status = await call<AuthStatus>(t.app, display.cookie, 'GET', '/api/auth/status');
    const chores = (owner: string) => call(t.app, display.cookie, 'GET', '/api/chores', undefined, { 'x-homewick-change-owner': owner });
    expect((await chores(`display:${status.body.session!.display!.id}`)).status).toBe(200);
    expect((await chores('display:another')).status).toBe(401);
  });

  it('invites a new member and enforces roles', async () => {
    const invite = await t.api('POST', '/api/auth/invites', { role: 'adult', parentPin: TEST_PIN });
    // A grown-up joining must choose a PIN, and an easy one is refused (the link still works afterwards).
    const noPin = await call(t.app, null, 'POST', '/api/auth/join', { code: invite.body.code, member: { name: 'Sam', role: 'admin' } });
    expect(noPin.status).toBe(400);
    expect(noPin.body.error).toBe('pin_needed');
    const weak = await call(t.app, null, 'POST', '/api/auth/join', { code: invite.body.code, member: { name: 'Sam' }, pin: '123456' });
    expect(weak.status).toBe(400);
    expect(weak.body.error).toBe('weak_pin');
    const short = await call(t.app, null, 'POST', '/api/auth/join', { code: invite.body.code, member: { name: 'Sam' }, pin: '4791' });
    expect(short.body.error).toBe('pin_too_short');
    // Opened on the family computer, which the household already trusts.
    const join = await call(t.app, t.deviceCookie, 'POST', '/api/auth/join', { code: invite.body.code, member: { name: 'Sam', role: 'admin' }, pin: TEST_PIN });
    expect(join.status).toBe(200);
    expect(join.body.session.role).toBe('adult');
    expect(join.body.session.member.hasPin).toBe(true);
    const cookie = join.cookie;
    const denied = await t.app.inject({ method: 'PATCH', url: '/api/settings', headers: { cookie }, payload: { householdName: 'x' } });
    expect(denied.statusCode).toBe(403);
    const reuse = await t.app.inject({ method: 'POST', url: '/api/auth/join', payload: { code: invite.body.code, member: { name: 'Eve' }, pin: '4791' } });
    expect(reuse.statusCode).toBe(410);
  });

  describe('opening an invite on a device that is already signed in', () => {
    const newPerson = { member: { name: 'Sam' }, pin: TEST_PIN };

    it('is refused with a clear status unless the request says the person agreed, and changes nothing', async () => {
      const invite = await t.api('POST', '/api/auth/invites', { role: 'adult', parentPin: TEST_PIN });
      const refused = await call(t.app, t.cookie, 'POST', '/api/auth/join', { code: invite.body.code, ...newPerson });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe('session_in_use');
      expect(refused.body.message).toContain('signed in as Alex');
      // The person who was signed in still is, and the invite can still be used.
      expect((await call(t.app, t.cookie, 'GET', '/api/auth/status')).body.session.member.name).toBe('Alex');
      expect((await t.api('GET', '/api/members')).body).toHaveLength(1);
      const agreed = await call(t.app, t.cookie, 'POST', '/api/auth/join', { code: invite.body.code, ...newPerson, replaceSession: true });
      expect(agreed.status).toBe(200);
      expect(agreed.body.session.member.name).toBe('Sam');
      // The earlier session was ended by the change.
      expect((await call(t.app, t.cookie, 'GET', '/api/members')).status).toBe(401);
    });

    it('does not ask when nobody is signed in on the device', async () => {
      const invite = await t.api('POST', '/api/auth/invites', { role: 'adult', parentPin: TEST_PIN });
      const joined = await call(t.app, t.deviceCookie, 'POST', '/api/auth/join', { code: invite.body.code, ...newPerson });
      expect(joined.status).toBe(200);
      expect(joined.body.session.member.name).toBe('Sam');
    });

    it('does not ask when someone opens their own invite again', async () => {
      const sam = await t.addMember({ name: 'Sam', role: 'adult' });
      const invite = await t.api('POST', '/api/auth/invites', { memberId: sam.member.id, parentPin: TEST_PIN });
      const joined = await call(t.app, sam.cookie, 'POST', '/api/auth/join', { code: invite.body.code, pin: TEST_PIN });
      expect(joined.status).toBe(200);
      expect(joined.body.session.member.name).toBe('Sam');
    });

    it('asks when the invite is for a different member, and checks no PIN before they agree', async () => {
      const sam = await t.addMember({ name: 'Sam', role: 'adult' });
      const invite = await t.api('POST', '/api/auth/invites', { memberId: sam.member.id, parentPin: TEST_PIN });
      const refused = await call(t.app, t.cookie, 'POST', '/api/auth/join', { code: invite.body.code, pin: '000000' });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe('session_in_use');
    });
  });

  it('checks PINs and keeps displays read-only', async () => {
    const bad = await login(t, t.admin.id, '0000');
    expect(bad.status).toBe(401);
    const good = await login(t, t.admin.id, TEST_PIN);
    expect(good.status).toBe(200);

    const { cookie } = await t.pairDisplay('Hall');
    const read = await t.app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(read.statusCode).toBe(200);
    expect(read.json().integrations.anthropicApiKey).toBe('');
    const write = await t.app.inject({ method: 'POST', url: '/api/members', headers: { cookie }, payload: { name: 'X' } });
    expect(write.statusCode).toBe(403);
  });

  it("ignores a reverse proxy's own Authorization header and falls back to the session cookie", async () => {
    const res0 = await login(t, t.admin.id, TEST_PIN);
    const token = res0.res.cookies.find((c) => c.name === 'homewick_session')!.value;
    const cookie = res0.cookie;
    for (const authorization of ['Basic cHJveHk6cHJveHk=', 'Bearer not-a-hearth-token']) {
      const res = await t.app.inject({ method: 'GET', url: '/api/members', headers: { cookie, authorization } });
      expect(res.statusCode).toBe(200);
    }
    // A real Homewick bearer token works from the device it was issued to, never from anywhere else; a wrong one is refused.
    expect((await t.app.inject({ method: 'GET', url: '/api/members', headers: { cookie: t.deviceCookie, authorization: `Bearer ${token}` } })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/members', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/members', headers: { authorization: 'Bearer not-a-hearth-token' } })).statusCode).toBe(401);
  });

  it('patches settings deeply', async () => {
    const res = await t.api('PATCH', '/api/settings', { display: { slideshowSeconds: 9 }, interests: ['musicals'] });
    expect(res.body.display.slideshowSeconds).toBe(9);
    expect(res.body.display.nightStart).toBe('21:30');
    expect(res.body.interests).toEqual(['musicals']);
  });
});

describe('PINs', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('spots easy PINs', () => {
    for (const pin of ['1234', '0000', '1111', '9876', '4321', '8901', '2580', '1212', '121212', '123123', '12345678', '7777777', '0123', '6969']) {
      expect(isWeakPin(pin), pin).toBe(true);
    }
    for (const pin of [TEST_PIN, '7316', '50918', '284619', '9035']) expect(isWeakPin(pin), pin).toBe(false);
  });

  it('tells two names apart only by what shows', async () => {
    await t.addMember({ name: 'Mum', role: 'adult' });
    const add = (name: string) => t.api('POST', '/api/members', { name, role: 'child', parentPin: TEST_PIN });
    // A space of no width, a soft hyphen, wide letters, a no-break space at the end.
    for (const name of ['Mum\u200b', 'M\u00adum', '\uff2d\uff55\uff4d', 'mum\u00a0']) expect((await add(name)).body.error, JSON.stringify(name)).toBe('name_taken');
    expect((await add('\u200b')).status).toBe(400);
    const two = await add('Mary Jane');
    expect((await add('Mary   Jane')).body.error).toBe('name_taken');
    expect((await t.api('PATCH', `/api/members/${two.body.id}`, { name: 'Mu\u200dm' })).body.error).toBe('name_taken');
    expect((await add('Mum B')).status).toBe(200);
  });

  it('first-run setup needs the admin’s PIN, and a good one', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-auth-'));
    const app = await buildApp({ dbFile: ':memory:', dataDir, disableJobs: true, webDist: path.join(dataDir, 'none') });
    try {
      const payload = (pin?: string) => ({ householdName: 'H', member: { name: 'Pat', ...(pin !== undefined ? { pin } : {}) } });
      expect((await call(app, null, 'POST', '/api/auth/setup', payload())).status).toBe(400);
      expect((await call(app, null, 'POST', '/api/auth/setup', payload('12'))).status).toBe(400);
      expect((await call(app, null, 'POST', '/api/auth/setup', payload('4826'))).body.error).toBe('pin_too_short');
      const weak = await call(app, null, 'POST', '/api/auth/setup', payload('111111'));
      expect(weak.status).toBe(400);
      expect(weak.body.error).toBe('weak_pin');
      const ok = await call(app, null, 'POST', '/api/auth/setup', payload('739104'));
      expect(ok.status).toBe(200);
      expect(ok.body.member.hasPin).toBe(true);
    } finally {
      await app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('children’s PINs stay optional and may be easy; grown-ups’ may not', async () => {
    expect((await t.api('POST', '/api/members', { name: 'Kid', role: 'child', pin: '1111', parentPin: TEST_PIN })).status).toBe(200);
    expect((await t.api('POST', '/api/members', { name: 'Kid2', role: 'child', parentPin: TEST_PIN })).status).toBe(200);
    const adult = await t.api('POST', '/api/members', { name: 'Gran', role: 'adult', pin: '000000', parentPin: TEST_PIN });
    expect(adult.status).toBe(400);
    expect(adult.body.error).toBe('weak_pin');
  });

  it('changing your own PIN needs the current one; an admin cannot quietly change another grown-up’s', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const kid = await t.addMember({ name: 'Kit', role: 'child' });
    const record = spyActivity(t.app);

    const noCurrent = await call(t.app, sam.cookie, 'PATCH', `/api/members/${sam.member.id}`, { pin: '739104' });
    expect(noCurrent.body.error).toBe('current_pin_needed');
    expect((await call(t.app, sam.cookie, 'PATCH', `/api/members/${sam.member.id}`, { pin: '739104', currentPin: '9999' })).status).toBe(401);
    expect((await call(t.app, sam.cookie, 'PATCH', `/api/members/${sam.member.id}`, { pin: '739104', currentPin: TEST_PIN })).status).toBe(200);
    expect((await login(t, sam.member.id, '739104')).status).toBe(200);

    // Grown-ups cannot remove their PIN.
    expect((await call(t.app, sam.cookie, 'PATCH', `/api/members/${sam.member.id}`, { pin: null })).body.error).toBe('pin_needed');

    const admin = await t.api('PATCH', `/api/members/${sam.member.id}`, { pin: '582913', parentPin: TEST_PIN });
    expect(admin.status).toBe(403);
    expect(admin.body.error).toBe('use_reset_link');
    // A child's PIN an admin may set or remove.
    expect((await t.api('PATCH', `/api/members/${kid.member.id}`, { pin: '2468' })).body.error).toBe('parent_pin_required');
    expect((await t.api('PATCH', `/api/members/${kid.member.id}`, { pin: '2468', parentPin: TEST_PIN })).status).toBe(200);
    expect((await t.api('PATCH', `/api/members/${kid.member.id}`, { pin: null, parentPin: TEST_PIN })).body.hasPin).toBe(false);

    const lines = record.mock.calls.map((c) => c[0]);
    expect(lines.some((l) => l.action === 'pin-changed' && l.adminOnly)).toBe(true);
    // Never the PIN itself.
    expect(withoutIdsOrTimes(JSON.stringify(lines))).not.toMatch(/739104|582913|2468|4826/);
  });

  it('a child removing their own PIN must type it first (a sibling on the tablet cannot take it off)', async () => {
    const kid = await t.addMember({ name: 'Maisie', role: 'child', pin: '2580' });
    const noPin = await call(t.app, kid.cookie, 'PATCH', `/api/members/${kid.member.id}`, { pin: null });
    expect(noPin.status).toBe(400);
    expect(noPin.body.error).toBe('current_pin_needed');
    expect((await call(t.app, kid.cookie, 'PATCH', `/api/members/${kid.member.id}`, { pin: null, currentPin: '1357' })).status).toBe(401);
    expect(t.app.db.prepare('SELECT pin_hash FROM members WHERE id = ?').get(kid.member.id)).toMatchObject({ pin_hash: expect.any(String) });
    const ok = await call(t.app, kid.cookie, 'PATCH', `/api/members/${kid.member.id}`, { pin: null, currentPin: '2580' });
    expect(ok.status).toBe(200);
    expect(ok.body.hasPin).toBe(false);
  });

  it('warns on the last wrong PIN before signing in pauses', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const tries = [];
    for (let i = 0; i < 4; i++) tries.push((await login(t, sam.member.id, '135790')).body.message as string);
    expect(tries[0]).toBe('That PIN is not right');
    expect(tries[3]).toMatch(/One more wrong try/);
  });

  it('a child cannot sign in as, switch to or change the PIN of a grown-up', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const kid = await t.addMember({ name: 'Kit', role: 'child' });
    // A grown-up made by an admin who has not chosen a PIN yet.
    const gran = (await t.api<Member>('POST', '/api/members', { name: 'Gran', role: 'adult', parentPin: TEST_PIN })).body;

    // From the child's phone (their session cookie is sent along).
    const asKid = (memberId: string, pin?: string) => call(t.app, kid.cookie, 'POST', '/api/auth/login', { memberId, ...(pin ? { pin } : {}) });
    expect((await asKid(sam.member.id)).status).toBe(401);
    expect((await asKid(sam.member.id, '5555')).status).toBe(401);
    expect((await asKid(t.admin.id)).status).toBe(401);
    const pinless = await asKid(gran.id);
    expect(pinless.status).toBe(403);
    expect(pinless.body.error).toBe('pin_not_set');
    expect(pinless.res.cookies.find((c) => c.name === 'homewick_session')).toBeUndefined();

    const status = await call<AuthStatus>(t.app, t.deviceCookie, 'GET', '/api/auth/status');
    expect(status.body.members.find((m) => m.id === gran.id)!.canSignIn).toBe(false);
    expect(status.body.members.find((m) => m.id === kid.member.id)!.canSignIn).toBe(true);

    // The child's own session is still the child.
    expect((await call(t.app, kid.cookie, 'GET', '/api/auth/status')).body.session.member.id).toBe(kid.member.id);
    expect((await call(t.app, kid.cookie, 'PATCH', `/api/members/${sam.member.id}`, { pin: '739104' })).status).toBe(403);
    expect((await call(t.app, kid.cookie, 'PATCH', `/api/members/${gran.id}`, { pin: '739104' })).status).toBe(403);
    expect((await call(t.app, kid.cookie, 'POST', `/api/members/${gran.id}/reset-pin`)).status).toBe(403);
    expect((await call(t.app, kid.cookie, 'POST', '/api/auth/invites', { memberId: gran.id, parentPin: TEST_PIN })).status).toBe(403);
    expect((await call(t.app, kid.cookie, 'PATCH', `/api/members/${kid.member.id}`, { role: 'adult' })).status).toBe(403);
    // Nor through step-up from their own phone.
    expect((await call(t.app, kid.cookie, 'POST', '/api/auth/step-up', { memberId: sam.member.id, pin: '9999' })).status).toBe(401);
    expect((await call(t.app, kid.cookie, 'POST', '/api/auth/step-up', { memberId: gran.id, pin: '9999' })).body.error).toBe('pin_not_set');
  });

  it('a household can require children’s PINs', async () => {
    const kid = await t.addMember({ name: 'Kit', role: 'child' });
    expect((await t.api<HouseholdSettings>('PATCH', '/api/settings', { security: { childPinsRequired: true }, parentPin: TEST_PIN })).body.security?.childPinsRequired).toBe(true);
    // Turning it on signs out a child who has no PIN; a child with one is still refused a parent's setting.
    expect((await call(t.app, kid.cookie, 'PATCH', '/api/settings', { security: { childPinsRequired: false } })).status).toBe(401);
    const jo = await t.addMember({ name: 'Jo', role: 'child', pin: '2468' });
    expect((await call(t.app, jo.cookie, 'PATCH', '/api/settings', { security: { childPinsRequired: false } })).status).toBe(403);
    expect((await t.api('PATCH', '/api/settings', { security: { childPinsRequired: 'yes' }, parentPin: TEST_PIN })).status).toBe(400);
    expect((await t.api('PATCH', '/api/settings', { security: { childPinsRequired: false } })).body.error).toBe('parent_pin_required');
    expect((await login(t, kid.member.id)).body.error).toBe('pin_not_set');
    const status = await call<AuthStatus>(t.app, kid.cookie, 'GET', '/api/auth/status');
    expect(status.body.members.find((m) => m.id === kid.member.id)!.canSignIn).toBe(false);
    // The sign-in made without a PIN has ended: an admin gives the child a PIN.
    expect(status.body.session).toBeNull();
    expect((await call(t.app, kid.cookie, 'PATCH', `/api/members/${kid.member.id}`, { pin: '1111' })).status).toBe(401);
    expect((await t.api('PATCH', `/api/members/${kid.member.id}`, { pin: '1111', parentPin: TEST_PIN })).status).toBe(200);
    expect((await login(t, kid.member.id, '1111')).status).toBe(200);
  });
});

describe('upgrading a household that had grown-ups without PINs', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('keeps their sessions, but nothing changes until they set a PIN', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    // Before this version: Sam signed in with no PIN at all.
    t.app.db.prepare('UPDATE members SET pin_hash = NULL WHERE id = ?').run(sam.member.id);

    const status = await call<AuthStatus>(t.app, sam.cookie, 'GET', '/api/auth/status');
    expect(status.body.session!.member!.id).toBe(sam.member.id);
    expect(status.body.session!.mustSetPin).toBe(true);
    // Reading still works…
    expect((await call(t.app, sam.cookie, 'GET', '/api/lists')).status).toBe(200);
    // …but every change is refused with a clear reason.
    for (const [method, url, body] of [
      ['POST', '/api/lists', { name: 'Hols', type: 'todo' }],
      ['PATCH', `/api/members/${sam.member.id}`, { name: 'Samantha' }],
      ['POST', '/api/auth/devices/sign-out-others', {}],
      ['PUT', '/api/me/prefs', { favourites: [] }],
    ] as const) {
      const res = await call(t.app, sam.cookie, method, url, body);
      expect(res.status, `${method} ${url}`).toBe(403);
      expect(res.body.error).toBe('pin_required');
      expect(res.body.message).toMatch(/set your PIN/i);
    }
    // Nobody can pick them on the sign-in screen meanwhile.
    expect((await login(t, sam.member.id)).body.error).toBe('pin_not_set');
    // A weak PIN is refused, a good one unlocks everything (no current PIN needed: there is none).
    expect((await call(t.app, sam.cookie, 'PATCH', `/api/members/${sam.member.id}`, { pin: '123456' })).body.error).toBe('weak_pin');
    expect((await call(t.app, sam.cookie, 'PATCH', `/api/members/${sam.member.id}`, { pin: '739104' })).status).toBe(200);
    expect((await call(t.app, sam.cookie, 'GET', '/api/auth/status')).body.session.mustSetPin).toBeUndefined();
    expect((await call(t.app, sam.cookie, 'POST', '/api/lists', { name: 'Hols', type: 'todo' })).status).toBe(200);
    // Signing out was always allowed.
    expect((await call(t.app, sam.cookie, 'POST', '/api/auth/logout')).status).toBe(200);
  });

  it('a new grown-up sets their PIN through their invite link', async () => {
    const gran = (await t.api<Member>('POST', '/api/members', { name: 'Gran', role: 'adult', parentPin: TEST_PIN })).body;
    const invite = await t.api('POST', '/api/auth/invites', { memberId: gran.id, parentPin: TEST_PIN });
    const info = await call(t.app, null, 'GET', `/api/auth/invites/${invite.body.code}`);
    expect(info.body.pin).toBe('new');
    expect((await call(t.app, null, 'POST', '/api/auth/join', { code: invite.body.code })).body.error).toBe('pin_needed');
    const joined = await call(t.app, t.deviceCookie, 'POST', '/api/auth/join', { code: invite.body.code, pin: '739104' });
    expect(joined.status).toBe(200);
    expect(joined.body.session.member.hasPin).toBe(true);
    expect((await login(t, gran.id, '739104')).status).toBe(200);
  });

  it('a link for someone who already has a PIN still asks for it', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const invite = await t.api('POST', '/api/auth/invites', { memberId: sam.member.id, parentPin: TEST_PIN });
    expect((await call(t.app, null, 'GET', `/api/auth/invites/${invite.body.code}`)).body.pin).toBe('existing');
    expect((await call(t.app, null, 'POST', '/api/auth/join', { code: invite.body.code })).status).toBe(400);
    expect((await call(t.app, null, 'POST', '/api/auth/join', { code: invite.body.code, pin: '9999' })).status).toBe(401);
    expect((await call(t.app, null, 'POST', '/api/auth/join', { code: invite.body.code, pin: TEST_PIN })).status).toBe(200);
  });
});

describe('wrong-PIN limits', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('locks a member after five wrong PINs, even for the right one, and logs it for admins only', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const record = spyActivity(t.app);
    for (let i = 0; i < 4; i++) expect((await login(t, sam.member.id, '1357')).status).toBe(401);
    const fifth = await login(t, sam.member.id, '1357');
    expect(fifth.status).toBe(429);
    expect(fifth.body.message).toMatch(/try again in a minute/i);
    expect((await login(t, sam.member.id, TEST_PIN)).status).toBe(429);
    // Someone else can still sign in.
    expect((await login(t, t.admin.id, TEST_PIN)).status).toBe(200);

    const lines = record.mock.calls.map((c) => c[0]);
    const failed = lines.filter((l) => l.action === 'pin-failed');
    expect(failed).toHaveLength(5);
    expect(failed.every((l) => l.adminOnly === true && l.module === 'auth' && l.recordId === sam.member.id)).toBe(true);
    expect(lines.some((l) => l.action === 'locked' && l.adminOnly)).toBe(true);
    expect(withoutIdsOrTimes(JSON.stringify(lines))).not.toContain('1357');
  });

  it('pauses a device that tries many people, wherever it connects from', async () => {
    const people: Member[] = [];
    for (const name of ['A', 'B', 'C', 'D']) people.push((await t.addMember({ name, role: 'adult' })).member);
    const from = { 'x-forwarded-for': '203.0.113.9' };
    const other = await t.newDevice();
    let last = 0;
    for (let i = 0; i < 15; i++) last = (await login(t, people[i % 4]!.id, '1357', from)).status;
    expect(last).toBe(429);
    // That device is paused for everyone, including the admin with the right PIN, and changing address does not help…
    expect((await login(t, t.admin.id, TEST_PIN, from)).status).toBe(429);
    expect((await login(t, t.admin.id, TEST_PIN, { 'x-forwarded-for': '198.51.100.4' })).status).toBe(429);
    // …while another trusted device is not (core/pin-limits.test.ts covers the rest).
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: other.cookie }, payload: { memberId: t.admin.id, pin: TEST_PIN } })).statusCode).toBe(200);
  });

  it('escalates: each lock lasts twice as long as the one before', () => {
    let now = 1_000_000;
    const l = new Limiter(3, 60_000, 1_000, 8_000, () => now);
    const lockAfterMisses = () => {
      let locked = 0;
      for (let i = 0; i < 3; i++) locked = l.fail('k');
      return locked;
    };
    expect(lockAfterMisses()).toBe(1_000);
    expect(l.lockedFor('k')).toBe(1_000);
    now += 1_001;
    expect(l.lockedFor('k')).toBe(0);
    expect(lockAfterMisses()).toBe(2_000);
    now += 2_001;
    expect(lockAfterMisses()).toBe(4_000);
    now += 4_001;
    expect(lockAfterMisses()).toBe(8_000);
    now += 8_001;
    expect(lockAfterMisses()).toBe(8_000); // capped
    l.succeed('k');
    now += 1;
    expect(lockAfterMisses()).toBe(1_000); // a right PIN starts again
  });
});

describe('PIN reset links', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('an admin makes a one-time link; it lets them choose a new PIN and signs out their other devices', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const record = spyActivity(t.app);
    expect((await call(t.app, sam.cookie, 'POST', `/api/members/${t.admin.id}/reset-pin`)).status).toBe(403);
    expect((await t.api('POST', `/api/members/${sam.member.id}/reset-pin`)).body.error).toBe('parent_pin_required');
    const link = await t.api<PinResetLink>('POST', `/api/members/${sam.member.id}/reset-pin`, { parentPin: TEST_PIN });
    expect(link.status).toBe(200);
    expect(link.body.url).toContain(`/join?code=${link.body.code}`);
    const hours = (Date.parse(link.body.expiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);

    const info = await call(t.app, null, 'GET', `/api/auth/invites/${link.body.code}`);
    expect(info.body).toMatchObject({ kind: 'reset', pin: 'new', member: { id: sam.member.id } });
    expect((await call(t.app, null, 'POST', '/api/auth/join', { code: link.body.code })).body.error).toBe('pin_needed');
    expect((await call(t.app, null, 'POST', '/api/auth/join', { code: link.body.code, pin: '111111' })).body.error).toBe('weak_pin');
    const used = await call(t.app, t.deviceCookie, 'POST', '/api/auth/join', { code: link.body.code, pin: '739104' });
    expect(used.status).toBe(200);
    expect(used.body.session.member.id).toBe(sam.member.id);
    // Single use.
    expect((await call(t.app, null, 'POST', '/api/auth/join', { code: link.body.code, pin: '582913' })).status).toBe(410);
    // The old PIN is gone, the new one works, and the phone Sam had is signed out.
    expect((await login(t, sam.member.id, TEST_PIN)).status).toBe(401);
    expect((await login(t, sam.member.id, '739104')).status).toBe(200);
    expect((await call(t.app, sam.cookie, 'GET', '/api/members')).status).toBe(401);
    expect((await call(t.app, used.cookie, 'GET', '/api/members')).status).toBe(200);

    const actions = record.mock.calls.map((c) => c[0]).filter((l) => l.module === 'auth');
    expect(actions.map((l) => l.action)).toEqual(expect.arrayContaining(['pin-reset-link', 'pin-reset']));
    expect(actions.every((l) => l.adminOnly)).toBe(true);
    expect(JSON.stringify(actions)).not.toContain(link.body.code);
  });

  it('expires after 24 hours, and a newer link replaces an older one', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const first = (await t.api<PinResetLink>('POST', `/api/members/${sam.member.id}/reset-pin`, { parentPin: TEST_PIN })).body;
    const second = (await t.api<PinResetLink>('POST', `/api/members/${sam.member.id}/reset-pin`, { parentPin: TEST_PIN })).body;
    expect((await call(t.app, null, 'GET', `/api/auth/invites/${first.code}`)).status).toBe(410);
    t.app.db.prepare('UPDATE invites SET expires_at = ? WHERE code = ?').run(new Date(Date.now() - 1000).toISOString(), storedCode(second.code));
    expect((await call(t.app, null, 'POST', '/api/auth/join', { code: second.code, pin: '739104' })).status).toBe(410);
    expect((await login(t, sam.member.id, TEST_PIN)).status).toBe(200);
  });
});

describe('sessions and devices', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const sessionIdOf = async (cookie: string) => (await call<DeviceSession[]>(t.app, cookie, 'GET', '/api/auth/devices')).body.find((d) => d.current)!.id;

  it('slides: 60 days idle signs a phone out, use keeps it going, and a year is the most', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const id = await sessionIdOf(sam.cookie);
    const set = (created: string, seen: string) => t.app.db.prepare('UPDATE sessions SET created_at = ?, last_seen_at = ? WHERE id = ?').run(created, seen, id);

    set(daysAgo(100), daysAgo(59));
    expect((await call(t.app, sam.cookie, 'GET', '/api/members')).status).toBe(200);
    // That request counted as use: the session slid forward.
    const seen = (t.app.db.prepare('SELECT last_seen_at FROM sessions WHERE id = ?').get(id) as { last_seen_at: string }).last_seen_at;
    expect(Date.now() - Date.parse(seen)).toBeLessThan(60_000);

    set(daysAgo(366), daysAgo(0.5));
    expect((await call(t.app, sam.cookie, 'GET', '/api/members')).status).toBe(401);

    const again = await t.addMember({ name: 'Sam2', role: 'adult' });
    const id2 = await sessionIdOf(again.cookie);
    t.app.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(daysAgo(61), id2);
    expect((await call(t.app, again.cookie, 'GET', '/api/members')).status).toBe(401);
  });

  it('says whose session a browser has, without that counting as use', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const id = await sessionIdOf(sam.cookie);
    const long = daysAgo(59);
    t.app.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(long, id);

    expect((await call(t.app, sam.cookie, 'GET', '/api/auth/who')).body).toEqual({ who: sam.member.id });
    expect((t.app.db.prepare('SELECT last_seen_at FROM sessions WHERE id = ?').get(id) as { last_seen_at: string }).last_seen_at).toBe(long);

    const display = await displayCookie(t);
    expect((await call<{ who: string }>(t.app, display, 'GET', '/api/auth/who')).body.who).toMatch(/^display:.+/);

    expect((await t.api('DELETE', `/api/auth/devices/${id}`)).status).toBe(200);
    expect((await call(t.app, sam.cookie, 'GET', '/api/auth/who')).body).toEqual({ who: null });
    expect((await call(t.app, null, 'GET', '/api/auth/who')).body).toEqual({ who: null });
  });

  it('a wall display stays signed in as long as its link exists', async () => {
    const display = await displayCookie(t);
    t.app.db.prepare('UPDATE sessions SET created_at = ?, last_seen_at = ? WHERE role = ?').run(daysAgo(500), daysAgo(200), 'display');
    expect((await call(t.app, display, 'GET', '/api/settings')).status).toBe(200);
    const links = await t.api<DisplayLink[]>('GET', '/api/auth/display-links');
    expect(links.body[0]!.sessions).toBe(1);
    expect((await t.api('DELETE', `/api/auth/display-links/${links.body[0]!.id}`)).body.error).toBe('parent_pin_required');
    await t.api('DELETE', `/api/auth/display-links/${links.body[0]!.id}`, { parentPin: TEST_PIN });
    expect((await call(t.app, display, 'GET', '/api/settings')).status).toBe(401);
  });

  it('admins see and sign out anyone’s devices; others only their own', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const kid = await t.addMember({ name: 'Kit', role: 'child' });
    const display = await displayCookie(t);
    const record = spyActivity(t.app);

    const all = await t.api<DeviceSession[]>('GET', '/api/auth/devices');
    expect(all.body.map((d) => d.memberId)).toEqual(expect.arrayContaining([t.admin.id, sam.member.id, kid.member.id, null]));
    expect(all.body.find((d) => d.kind === 'display')!.displayName).toBe('Hall');
    expect(all.body.filter((d) => d.current)).toHaveLength(1);

    const own = await call<DeviceSession[]>(t.app, sam.cookie, 'GET', '/api/auth/devices');
    expect(own.body.every((d) => d.memberId === sam.member.id)).toBe(true);
    expect((await call(t.app, display, 'GET', '/api/auth/devices')).status).toBe(403);
    expect((await call(t.app, null, 'GET', '/api/auth/devices')).status).toBe(401);

    const kidSession = all.body.find((d) => d.memberId === kid.member.id)!.id;
    expect((await call(t.app, sam.cookie, 'DELETE', `/api/auth/devices/${kidSession}`)).status).toBe(404);
    expect((await t.api('DELETE', `/api/auth/devices/${kidSession}`)).status).toBe(200);
    expect((await call(t.app, kid.cookie, 'GET', '/api/members')).status).toBe(401);
    const displaySession = all.body.find((d) => d.kind === 'display')!.id;
    expect((await t.api('DELETE', `/api/auth/devices/${displaySession}`)).status).toBe(200);
    expect((await call(t.app, display, 'GET', '/api/settings')).status).toBe(401);
    expect(record.mock.calls.filter((c) => c[0].action === 'signed-out-device').every((c) => c[0].adminOnly)).toBe(true);

    // Sam signs in on a second phone, then signs out the others from it.
    const second = await login(t, sam.member.id, TEST_PIN, { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36' });
    const mine = await call<DeviceSession[]>(t.app, second.cookie, 'GET', '/api/auth/devices');
    expect(mine.body.find((d) => d.current)!.device).toBe('Chrome on Android');
    expect((await call(t.app, second.cookie, 'POST', '/api/auth/devices/sign-out-others')).body.signedOut).toBe(1);
    expect((await call(t.app, sam.cookie, 'GET', '/api/members')).status).toBe(401);
    expect((await call(t.app, second.cookie, 'GET', '/api/members')).status).toBe(200);
  });

  it('switching profile on a browser ends the session it had', async () => {
    const kid = await t.addMember({ name: 'Kit', role: 'child' });
    const switched = await call(t.app, kid.cookie, 'POST', '/api/auth/login', { memberId: t.admin.id, pin: TEST_PIN });
    expect(switched.status).toBe(200);
    expect((await call(t.app, kid.cookie, 'GET', '/api/members')).status).toBe(401);
  });

  it('removing a member signs them out everywhere', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN });
    expect((await call(t.app, sam.cookie, 'GET', '/api/members')).status).toBe(401);
    expect((await login(t, sam.member.id, TEST_PIN)).status).toBe(404);
  });

  it('tells areas before a member goes (they can still read the row) and after; neither can stop the removal', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const seen: string[] = [];
    const rowNow = (id: string) => (t.app.db.prepare('SELECT name FROM members WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? 'gone';
    t.app.services.members!.beforeRemoved!((id) => void seen.push(`before:${rowNow(id)}`));
    t.app.services.members!.beforeRemoved!(() => {
      throw new Error('a broken area');
    });
    t.app.services.members!.beforeRemoved!(async () => {
      throw new Error('a broken async area');
    });
    t.app.services.members!.onRemoved((id) => void seen.push(`after:${rowNow(id)}`));
    expect((await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect(seen).toEqual(['before:Sam', 'after:gone']);
    expect(rowNow(sam.member.id)).toBe('gone');
  });
});

describe('wall displays: their own set-up, and nothing private', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('each display has its own panels, lists and areas, falling back to the household’s', async () => {
    await t.api('PATCH', '/api/settings', { postcode: 'BS1 4DJ', interests: ['castles'] });
    t.app.settings.patch({ integrations: { anthropicApiKey: 'sk-secret-123456789' } } as never);
    const hall = await displayCookie(t, 'Hall');
    const kitchen = await displayCookie(t, 'Kitchen');
    const links = (await t.api<DisplayLink[]>('GET', '/api/auth/display-links')).body;
    const kitchenId = links.find((l) => l.name === 'Kitchen')!.id;
    expect(links[0]!.config).toEqual({ panels: null, layoutId: null, pinnedListIds: null, areas: null, place: null, allowTicks: true, allowStepUp: true, palette: null, theme: null });
    expect(links.every((l) => l.url === '')).toBe(true);

    const patched = await t.api<DisplayLink>('PATCH', `/api/auth/display-links/${kitchenId}`, { config: { panels: ['clock', 'dinner', 'lists', 'chores', 'made-up'], areas: ['meals', 'chores'], pinnedListIds: ['abc'] } });
    expect(patched.status).toBe(200);
    expect(patched.body.config!.panels).toEqual(['clock', 'dinner', 'lists', 'chores']);

    const household = (await t.api<HouseholdSettings>('GET', '/api/settings')).body;
    const hallSettings = (await call<HouseholdSettings>(t.app, hall, 'GET', '/api/settings')).body;
    expect(hallSettings.display.panels).toEqual(household.display.panels);
    const kitchenSettings = (await call<HouseholdSettings>(t.app, kitchen, 'GET', '/api/settings')).body;
    // Lists are not among the kitchen display's areas, so its panel is dropped.
    expect(kitchenSettings.display.panels).toEqual(['clock', 'dinner', 'chores']);
    expect(kitchenSettings.display.pinnedListIds).toEqual(['abc']);
    expect(kitchenSettings.disabledModules).toContain('lists');
    expect(kitchenSettings.disabledModules).not.toContain('chores');

    for (const s of [hallSettings, kitchenSettings]) {
      expect(s.postcode).toBe('');
      expect(s.latitude).toBeNull();
      expect(s.locationName).toBe('');
      expect(s.interests).toEqual([]);
      expect(JSON.stringify(s)).not.toContain('sk-secret');
    }

    // The kitchen display cannot use lists at all; the hall one can.
    const refused = await call(t.app, kitchen, 'GET', '/api/lists');
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe('display_area_off');
    expect((await call(t.app, hall, 'GET', '/api/lists')).status).toBe(200);

    const info = await call<DisplayInfo>(t.app, kitchen, 'GET', '/api/auth/display');
    expect(info.body).toMatchObject({ name: 'Kitchen', areas: ['chores', 'meals'], allowTicks: true });
    expect((await t.api('GET', '/api/auth/display')).status).toBe(403);
    expect((await call(t.app, kitchen, 'GET', '/api/auth/status')).body.session.display).toEqual({ id: kitchenId, name: 'Kitchen' });

    // Only admins configure displays.
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    expect((await call(t.app, sam.cookie, 'PATCH', `/api/auth/display-links/${kitchenId}`, { config: { areas: null } })).status).toBe(403);
    expect((await call(t.app, sam.cookie, 'GET', '/api/auth/display-links')).status).toBe(403);
    expect((await call(t.app, kitchen, 'PATCH', `/api/auth/display-links/${kitchenId}`, { config: { areas: null } })).status).toBe(403);
    // Back to the household's choice.
    await t.api('PATCH', `/api/auth/display-links/${kitchenId}`, { parentPin: TEST_PIN, config: { panels: null, areas: null } });
    expect((await call<HouseholdSettings>(t.app, kitchen, 'GET', '/api/settings')).body.display.panels).toEqual(household.display.panels);
  });

  it('a look-only display refuses anonymous ticks', async () => {
    const hall = await displayCookie(t, 'Hall');
    const list = (await t.api('GET', '/api/lists')).body[0];
    expect((await call(t.app, hall, 'POST', `/api/lists/${list.id}/items`, { text: 'Milk' })).status).toBe(200);
    const id = (await t.api<DisplayLink[]>('GET', '/api/auth/display-links')).body[0]!.id;
    await t.api('PATCH', `/api/auth/display-links/${id}`, { config: { allowTicks: false } });
    const refused = await call(t.app, hall, 'POST', `/api/lists/${list.id}/items`, { text: 'Bread' });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe('display_look_only');
  });

  it('a display gets nothing grown-ups-only from the sign-in routes', async () => {
    await t.addMember({ name: 'Sam', role: 'adult', birthday: '1985-03-02' });
    const hall = await displayCookie(t, 'Hall');
    const status = await call(t.app, hall, 'GET', '/api/auth/status');
    expect(status.body.session).toMatchObject({ role: 'display', member: null });
    for (const m of status.body.members) expect(Object.keys(m).sort()).toEqual(['avatar', 'canSignIn', 'color', 'hasPin', 'id', 'name']);
    for (const url of ['/api/auth/devices', '/api/auth/display-links']) expect((await call(t.app, hall, 'GET', url)).status).toBe(403);
    // Names and avatars for what it shows, but nobody's birthday.
    const people = (await call<Member[]>(t.app, hall, 'GET', '/api/members')).body;
    expect(people.find((m) => m.name === 'Sam')?.birthday).toBeNull();
    expect((await t.api<Member[]>('GET', '/api/members')).body.find((m) => m.name === 'Sam')?.birthday).toBe('1985-03-02');
    for (const [method, url] of [
      ['POST', '/api/auth/invites'],
      ['POST', `/api/members/${t.admin.id}/reset-pin`],
      ['POST', '/api/auth/devices/sign-out-others'],
      ['PATCH', '/api/settings'],
    ] as const) {
      expect((await call(t.app, hall, method, url, {})).status, url).toBe(403);
    }
  });

  it('dinner rollover time is a household setting', async () => {
    expect((await t.api<HouseholdSettings>('GET', '/api/settings')).body.display.dinnerRollover).toBe('20:00');
    expect((await t.api<HouseholdSettings>('PATCH', '/api/settings', { display: { dinnerRollover: '19:30' } })).body.display.dinnerRollover).toBe('19:30');
    expect((await t.api('PATCH', '/api/settings', { display: { dinnerRollover: '25:00' } })).status).toBe(400);
    const hall = await displayCookie(t, 'Hall');
    expect((await call<HouseholdSettings>(t.app, hall, 'GET', '/api/settings')).body.display.dinnerRollover).toBe('19:30');
  });
});

describe('step-up on a wall display', () => {
  let app: FastifyInstance;
  let dataDir: string;
  let admin: string;
  let adminId: string;
  const seen: unknown[] = [];

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-stepup-'));
    // Two wall displays: Plus (Free includes one).
    app = await buildApp({ dbFile: ':memory:', dataDir, disableJobs: true, webDist: path.join(dataDir, 'none'), licenceTestKeys: TEST_KEYS });
    app.entitlements.importLicence(plusLicence(), null);
    // A sensitive action as an area would write it.
    app.post('/api/test/medicine', { config: { displayWritable: true } }, async (req) => {
      const who = requireStepUp(req, { adult: true });
      seen.push(who);
      return who;
    });
    app.post('/api/test/anyone', { config: { displayWritable: true } }, async (req) => requireStepUp(req));
    // An everyday tick: it does not ask who it is.
    app.post('/api/test/tick', { config: { displayWritable: true } }, async () => ({ ok: true }));
    const setup = await call(app, null, 'POST', '/api/auth/setup', { householdName: 'H', member: { name: 'Alex', pin: TEST_PIN } });
    admin = setup.cookie;
    adminId = setup.body.member.id;
    seen.length = 0;
  });
  afterEach(async () => {
    vi.useRealTimers();
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function pair(name = 'Hall') {
    const { cookie } = await pairWithCode(app, admin, 'display', { name });
    const links = (await call<DisplayLink[]>(app, admin, 'GET', '/api/auth/display-links')).body;
    return { cookie, id: links.find((l) => l.name === name)!.id };
  }
  const stepUp = (cookie: string, memberId: string, pin: string) => call<StepUpGrant & { error?: string }>(app, cookie, 'POST', '/api/auth/step-up', { memberId, pin });

  it('a grown-up whose PIN must be replaced cannot confirm anything, as on their own phone', async () => {
    const hall = await pair('Hall');
    const good = await stepUp(hall.cookie, adminId, TEST_PIN);
    // Confirmed a moment before the PIN was found too weak (on another device).
    app.db.prepare("UPDATE members SET pin_status = 'weak' WHERE id = ?").run(adminId);
    const held = await call(app, hall.cookie, 'POST', '/api/test/medicine', undefined, { 'x-homewick-step-up': good.body.token });
    expect(held.body.error).toBe('pin_update_required');
    // A PIN that is too short is found when it is typed, so nothing is confirmed.
    app.db.prepare("UPDATE members SET pin_hash = ?, pin_status = 'legacy' WHERE id = ?").run(hashPin('4826'), adminId);
    const res = await stepUp(hall.cookie, adminId, '4826');
    expect([res.status, res.body.error]).toEqual([403, 'pin_update_required']);
    expect(res.body.token).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it('needs a PIN, works once, for one person, on the display that asked', async () => {
    const hall = await pair('Hall');
    const kitchen = await pair('Kitchen');
    const none = await call(app, hall.cookie, 'POST', '/api/test/medicine');
    expect(none.status).toBe(403);
    expect(none.body.error).toBe('step_up_required');

    expect((await stepUp(hall.cookie, adminId, '9999')).status).toBe(401);
    const grant = await stepUp(hall.cookie, adminId, TEST_PIN);
    expect(grant.status).toBe(200);
    expect(grant.body.member).toEqual({ id: adminId, name: 'Alex', role: 'admin' });
    const ms = Date.parse(grant.body.expiresAt) - Date.now();
    expect(ms).toBeGreaterThan(110_000);
    expect(ms).toBeLessThanOrEqual(120_000);
    const headers = { 'x-homewick-step-up': grant.body.token };

    // Another display cannot borrow it.
    expect((await call(app, kitchen.cookie, 'POST', '/api/test/medicine', undefined, headers)).body.error).toBe('step_up_required');
    const done = await call(app, hall.cookie, 'POST', '/api/test/medicine', undefined, headers);
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ memberId: adminId, role: 'admin', name: 'Alex', viaDisplay: true });
    // Used up.
    expect((await call(app, hall.cookie, 'POST', '/api/test/medicine', undefined, headers)).body.error).toBe('step_up_required');
    expect(seen).toHaveLength(1);
  });

  it('accepts the header under its name from before 0.8.7 (a web app still open since the update)', async () => {
    const hall = await pair();
    const grant = await stepUp(hall.cookie, adminId, TEST_PIN);
    const done = await call(app, hall.cookie, 'POST', '/api/test/medicine', undefined, { 'x-hearth-step-up': grant.body.token });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ memberId: adminId, viaDisplay: true });
  });

  it('runs out after two minutes', async () => {
    const hall = await pair();
    const grant = await stepUp(hall.cookie, adminId, TEST_PIN);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 121_000 });
    const late = await call(app, hall.cookie, 'POST', '/api/test/medicine', undefined, { 'x-homewick-step-up': grant.body.token });
    expect(late.body.error).toBe('step_up_required');
  });

  it('a child can identify themselves, but not for a grown-ups-only action', async () => {
    const hall = await pair();
    const kid = await call(app, admin, 'POST', '/api/members', { name: 'Kit', role: 'child', pin: '1111', parentPin: TEST_PIN });
    const pinless = await call(app, admin, 'POST', '/api/members', { name: 'Finn', role: 'child', parentPin: TEST_PIN });
    const g1 = await stepUp(hall.cookie, kid.body.id, '1111');
    const refused = await call(app, hall.cookie, 'POST', '/api/test/medicine', undefined, { 'x-homewick-step-up': g1.body.token });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe('forbidden');
    const g2 = await stepUp(hall.cookie, kid.body.id, '1111');
    expect((await call(app, hall.cookie, 'POST', '/api/test/anyone', undefined, { 'x-homewick-step-up': g2.body.token })).body.name).toBe('Kit');
    const noPin = (await stepUp(hall.cookie, pinless.body.id, '1234')).body;
    expect(noPin.error).toBe('pin_not_set');
    expect(noPin).toHaveProperty('message', expect.stringContaining('Settings → Me)')); // the page's name in the menu
  });

  it('on a phone it is simply the signed-in member, and children are refused grown-up actions', async () => {
    const mine = await call(app, admin, 'POST', '/api/test/medicine');
    expect(mine.body).toEqual({ memberId: adminId, role: 'admin', name: 'Alex', viaDisplay: false });
    await call(app, admin, 'POST', '/api/members', { name: 'Kit', role: 'child', parentPin: TEST_PIN });
    const kitId = (await call(app, admin, 'GET', '/api/members')).body.find((m: Member) => m.name === 'Kit').id;
    const kid = await call(app, deviceOnly(admin), 'POST', '/api/auth/login', { memberId: kitId });
    expect((await call(app, kid.cookie, 'POST', '/api/test/medicine')).status).toBe(403);
    expect((await call(app, null, 'POST', '/api/test/medicine')).status).toBe(401);
  });

  it('shares the wrong-PIN limits', async () => {
    const hall = await pair();
    for (let i = 0; i < 4; i++) expect((await stepUp(hall.cookie, adminId, '1357')).status).toBe(401);
    expect((await stepUp(hall.cookie, adminId, '1357')).status).toBe(429);
    expect((await stepUp(hall.cookie, adminId, TEST_PIN)).status).toBe(429);
  });

  it('an admin can switch it off for one display', async () => {
    const hall = await pair();
    await call(app, admin, 'PATCH', `/api/auth/display-links/${hall.id}`, { config: { allowStepUp: false } });
    expect((await stepUp(hall.cookie, adminId, TEST_PIN)).body.error).toBe('step_up_off');
    expect((await call(app, hall.cookie, 'POST', '/api/test/medicine')).body.error).toBe('step_up_off');
  });

  it('on a look-only display one PIN entry is good for one change, whatever the change', async () => {
    const hall = await pair();
    await call(app, admin, 'PATCH', `/api/auth/display-links/${hall.id}`, { config: { allowTicks: false } });
    const headers = { 'x-homewick-step-up': (await stepUp(hall.cookie, adminId, TEST_PIN)).body.token };
    expect((await call(app, hall.cookie, 'POST', '/api/test/tick', undefined, headers)).status).toBe(200);
    for (const url of ['/api/test/tick', '/api/test/anyone']) {
      expect((await call(app, hall.cookie, 'POST', url, undefined, headers)).body.error, url).toBe('display_look_only');
    }
    const again = { 'x-homewick-step-up': (await stepUp(hall.cookie, adminId, TEST_PIN)).body.token };
    expect((await call(app, hall.cookie, 'POST', '/api/test/medicine', undefined, again)).body).toMatchObject({ memberId: adminId, viaDisplay: true });
    expect((await call(app, hall.cookie, 'POST', '/api/test/tick', undefined, again)).body.error).toBe('display_look_only');
  });

  it('an action confirmed before a PIN change can no longer be done', async () => {
    const hall = await pair();
    const grant = await stepUp(hall.cookie, adminId, TEST_PIN);
    expect((await call(app, admin, 'PATCH', `/api/members/${adminId}`, { pin: '739104', currentPin: TEST_PIN })).status).toBe(200);
    const late = await call(app, hall.cookie, 'POST', '/api/test/medicine', undefined, { 'x-homewick-step-up': grant.body.token });
    expect(late.body.error).toBe('step_up_required');
    expect(seen).toHaveLength(0);
  });

  it('a look-only display still takes an action someone has entered their PIN for', async () => {
    const hall = await pair();
    await call(app, admin, 'PATCH', `/api/auth/display-links/${hall.id}`, { config: { allowTicks: false } });
    expect((await call(app, hall.cookie, 'POST', '/api/test/anyone')).body.error).toBe('display_look_only');
    const grant = await stepUp(hall.cookie, adminId, TEST_PIN);
    expect((await call(app, hall.cookie, 'POST', '/api/test/anyone', undefined, { 'x-homewick-step-up': grant.body.token })).status).toBe(200);
  });
});

/**
 * Sends a change the way a slow connection does: its headers and first byte, then `meanwhile` happens, then the rest.
 */
async function slowly(app: FastifyInstance, cookie: string, method: Method, url: string, body: unknown, meanwhile: () => Promise<unknown>, type = 'application/json') {
  if (!app.server.listening) await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as { port: number };
  const data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const arrived = new Promise<void>((resolve) => app.server.once('request', () => setTimeout(resolve, 50)));
  const req = http.request({ host: '127.0.0.1', port, method, path: url, agent: false, headers: { cookie, 'content-type': type, 'content-length': data.length } });
  const answer = new Promise<{ status: number; body: any }>((resolve, reject) => {
    req.on('error', reject);
    req.on('response', (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(text) }));
    });
  });
  req.write(data.subarray(0, 1));
  await arrived;
  await meanwhile();
  req.end(data.subarray(1));
  return answer;
}

describe('a change is checked again once its body has arrived', () => {
  let t: TestApp;
  let kim: { member: Member; cookie: string };
  beforeEach(async () => {
    t = await createTestApp();
    kim = await t.addMember({ name: 'Kim', role: 'admin' });
  });
  afterEach(() => t.close());

  const demote = async (role: 'adult' | 'child' = 'adult') => {
    expect((await t.api('PATCH', `/api/members/${kim.member.id}`, { role, parentPin: TEST_PIN })).status).toBe(200);
  };
  const roleOf = (id: string) => t.app.getMember(id).role;

  it('someone who stops being an admin part-way cannot finish an admin change', async () => {
    const own = await slowly(t.app, kim.cookie, 'PATCH', `/api/members/${kim.member.id}`, { role: 'admin', parentPin: TEST_PIN }, demote);
    expect([own.status, own.body.error]).toEqual([403, 'forbidden']);
    expect(roleOf(kim.member.id)).toBe('adult');

    await t.api('PATCH', `/api/members/${kim.member.id}`, { role: 'admin', parentPin: TEST_PIN });
    const before = t.app.settings.get().householdName;
    const settings = await slowly(t.app, kim.cookie, 'PATCH', '/api/settings', { householdName: 'Changed' }, demote);
    expect(settings.status).toBe(403);
    expect(t.app.settings.get().householdName).toBe(before);
  });

  it('keeps the grown-up checks too', async () => {
    const res = await slowly(t.app, kim.cookie, 'POST', '/api/money/goals', { name: 'Holiday', target: 100 }, () => demote('child'));
    expect([res.status, res.body.message]).toEqual([403, 'Only a grown-up can do that']);
  });

  it('refuses the change once the person has been signed out or their device removed', async () => {
    const out = await slowly(t.app, kim.cookie, 'POST', '/api/lists', { name: 'After', type: 'todo' }, async () => {
      t.app.db.prepare('DELETE FROM sessions WHERE member_id = ?').run(kim.member.id);
    });
    expect([out.status, out.body.error]).toEqual([401, 'unauthenticated']);

    const again = await login(t, kim.member.id, TEST_PIN);
    const gone = await slowly(t.app, again.cookie, 'POST', '/api/lists', { name: 'After', type: 'todo' }, async () => {
      t.app.db.prepare("UPDATE devices SET status = 'revoked' WHERE id IN (SELECT device_id FROM sessions WHERE member_id = ?)").run(kim.member.id);
    });
    expect(gone.status).toBe(401);
    expect(t.app.db.prepare("SELECT COUNT(*) AS n FROM lists WHERE name = 'After'").get()).toEqual({ n: 0 });
  });

  it('does not sign anyone in on a device removed part-way', async () => {
    const phone = await t.newDevice();
    const res = await slowly(t.app, phone.cookie, 'POST', '/api/auth/login', { memberId: kim.member.id, pin: TEST_PIN }, async () => {
      expect((await t.api('POST', `/api/security/devices/${phone.deviceId}/revoke`, { parentPin: TEST_PIN })).status).toBe(200);
    });
    expect([res.status, res.body.error]).toEqual([403, 'device_not_trusted']);
  });

  it('checks a file upload again after its last part', async () => {
    const file = '--b\r\nContent-Disposition: form-data; name="file"; filename="a.ics"\r\nContent-Type: text/calendar\r\n\r\nBEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:slow-1\r\nDTSTART:20260601T100000Z\r\nSUMMARY:Slow\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n\r\n--b--\r\n';
    const res = await slowly(t.app, kim.cookie, 'POST', '/api/calendar/import', file, async () => {
      t.app.db.prepare('DELETE FROM sessions WHERE member_id = ?').run(kim.member.id);
    }, 'multipart/form-data; boundary=b');
    expect([res.status, res.body.error]).toEqual([401, 'unauthenticated']);
    expect(t.app.db.prepare("SELECT COUNT(*) AS n FROM calendar_events WHERE title = 'Slow'").get()).toEqual({ n: 0 });
  });

  it('asks the member row, not only the session, before accepting a parent’s PIN', () => {
    t.app.db.prepare("UPDATE members SET role = 'adult' WHERE id = ?").run(kim.member.id);
    const req = { auth: { sessionId: 'x', role: 'admin', memberId: kim.member.id }, homewickDevice: null, ip: '127.0.0.1', headers: {} };
    expect(() => t.app.homewickAuth.confirmParent(req as never, TEST_PIN)).toThrow('Only a family admin can do that');
  });
});

describe('birthdays of the family', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('open screens read the calendar, Occasions and what is coming up again when one changes', async () => {
    const publish = vi.spyOn(t.app.bus, 'publish');
    const told = () => {
      const topics = publish.mock.calls.map((c) => c[0]).filter((x) => x === 'events' || x === 'occasions' || x === 'agenda');
      publish.mockClear();
      return topics.sort();
    };
    const all = ['agenda', 'events', 'occasions'];
    const change = (id: string, body: object) => t.api('PATCH', `/api/members/${id}`, body);

    const sam = await t.api('POST', '/api/members', { name: 'Sam', role: 'child', birthday: '2015-06-10', parentPin: TEST_PIN });
    expect(told()).toEqual(all);
    expect((await change(sam.body.id, { name: 'Sammy' })).status).toBe(200);
    expect(told()).toEqual(all);
    await change(sam.body.id, { birthday: '2015-06-11' });
    expect(told()).toEqual(all);
    await change(sam.body.id, { birthday: null });
    expect(told()).toEqual(all);
    // Nothing on the calendar changes for these.
    await change(sam.body.id, { name: 'Sam' });
    await change(sam.body.id, { color: '#2F7F86', birthday: null });
    await t.api('POST', '/api/members', { name: 'Ann', role: 'child', parentPin: TEST_PIN });
    expect(told()).toEqual([]);

    const invite = await t.api('POST', '/api/auth/invites', { role: 'adult', parentPin: TEST_PIN });
    told();
    await call(t.app, t.deviceCookie, 'POST', '/api/auth/join', { code: invite.body.code, member: { name: 'Bo', birthday: '1990-01-02' }, pin: TEST_PIN, replaceSession: true });
    expect(told()).toEqual(all);
  });

  const birthdayOf = async (id: string) => (await t.api<Member[]>('GET', '/api/members')).body.find((m) => m.id === id)!.birthday;
  const refused = { status: 403, body: { message: 'Ask a family admin to change your birthday' } };

  it('a child cannot set, change or clear their own; the rest of their profile still saves', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child', birthday: '2015-06-10' });
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    const change = (who: typeof sam, body: object) => call(t.app, who.cookie, 'PATCH', `/api/members/${who.member.id}`, body);

    expect(await change(sam, { birthday: '2014-06-10' })).toMatchObject(refused);
    expect(await change(sam, { birthday: null })).toMatchObject(refused);
    expect(await change(sam, { name: 'Sammy', birthday: '2014-06-10' })).toMatchObject(refused);
    expect(await change(kit, { birthday: '2016-01-02' })).toMatchObject(refused);
    expect(await birthdayOf(sam.member.id)).toBe('2015-06-10');
    expect(await birthdayOf(kit.member.id)).toBeNull();

    // A page that sends the whole form sends the saved birthday back with it.
    expect(await change(sam, { name: 'Sammy', color: '#2F7F86', birthday: '2015-06-10' })).toMatchObject({ status: 200, body: { name: 'Sammy', birthday: '2015-06-10' } });
    expect(await change(kit, { color: '#2F7F86', birthday: null })).toMatchObject({ status: 200, body: { birthday: null } });
  });

  it('parents change a child’s, and grown-ups their own', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult', birthday: '1985-06-10' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    expect((await t.api('PATCH', `/api/members/${sam.member.id}`, { birthday: '2015-06-10' })).status).toBe(200);
    expect((await call(t.app, jo.cookie, 'PATCH', `/api/members/${jo.member.id}`, { birthday: '1986-06-10' })).status).toBe(200);
    expect((await call(t.app, jo.cookie, 'PATCH', `/api/members/${jo.member.id}`, { birthday: null })).status).toBe(200);
    expect(await birthdayOf(sam.member.id)).toBe('2015-06-10');
    expect(await birthdayOf(jo.member.id)).toBeNull();
  });

  it('a child joining with a link does not choose one, and the link is still good', async () => {
    const invite = await t.api('POST', '/api/auth/invites', { role: 'child', parentPin: TEST_PIN });
    const join = (member: object) => call(t.app, t.deviceCookie, 'POST', '/api/auth/join', { code: invite.body.code, member, replaceSession: true, pin: '4791' });
    expect(await join({ name: 'Bo', birthday: '2016-01-02' })).toMatchObject(refused);
    expect((await t.api<Member[]>('GET', '/api/members')).body).toHaveLength(1);
    expect((await join({ name: 'Bo' })).status).toBe(200);
  });
});

describe('links made by an admin, or for an old PIN, stop working', () => {
  let t: TestApp;
  let kim: { member: Member; cookie: string };
  let sam: { member: Member; cookie: string };
  beforeEach(async () => {
    t = await createTestApp();
    kim = await t.addMember({ name: 'Kim', role: 'admin' });
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
  });
  afterEach(() => t.close());

  const reset = async (cookie: string, id: string) => (await call<PinResetLink>(t.app, cookie, 'POST', `/api/members/${id}/reset-pin`, { parentPin: TEST_PIN })).body.code;
  const invite = async (cookie: string) => (await call<{ code: string }>(t.app, cookie, 'POST', '/api/auth/invites', { role: 'adult', parentPin: TEST_PIN })).body.code;
  const opens = async (code: string) => (await call(t.app, null, 'GET', `/api/auth/invites/${code}`)).status;
  const setRole = (id: string, role: string) => t.api('PATCH', `/api/members/${id}`, { role, parentPin: TEST_PIN });

  it('when their maker stops being an admin, for good', async () => {
    const forAlex = await reset(kim.cookie, t.admin.id);
    const someone = await invite(kim.cookie);
    const alexs = await invite(t.cookie);
    expect(await opens(forAlex)).toBe(200);
    expect((await setRole(kim.member.id, 'adult')).status).toBe(200);
    expect(await opens(forAlex)).toBe(410);
    expect((await call(t.app, null, 'POST', '/api/auth/join', { code: forAlex, pin: '739104' })).status).toBe(410);
    expect(await opens(someone)).toBe(410);
    // Made an admin again: the old links stay dead. Another admin's links are untouched.
    await setRole(kim.member.id, 'admin');
    expect(await opens(someone)).toBe(410);
    expect(await opens(alexs)).toBe(200);
  });

  it('when the role of the person they are for changes', async () => {
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    expect((await t.api('PATCH', `/api/members/${kit.member.id}`, { pin: '2468', parentPin: TEST_PIN })).status).toBe(200);
    const forKit = await reset(t.cookie, kit.member.id);
    const signIn = (await call<{ code: string }>(t.app, t.cookie, 'POST', '/api/auth/invites', { memberId: kit.member.id, parentPin: TEST_PIN })).body.code;
    expect((await setRole(kit.member.id, 'adult')).status).toBe(200);
    expect(await opens(forKit)).toBe(410);
    expect(await opens(signIn)).toBe(410);
    expect((await call(t.app, t.deviceCookie, 'POST', '/api/auth/join', { code: forKit, pin: '739104' })).status).toBe(410);
    // A link made for the new role works.
    expect(await opens(await reset(t.cookie, kit.member.id))).toBe(200);
  });

  it('a recovery link is only good while the person is an admin', async () => {
    const link = createResetLink(t.app.db, kim.member.id, 'http://localhost', 'recovery').code;
    expect(await opens(link)).toBe(200);
    // A link still stored for someone whose role has changed.
    t.app.db.prepare("UPDATE members SET role = 'adult' WHERE id = ?").run(kim.member.id);
    expect(await opens(link)).toBe(410);
    const res = await call(t.app, null, 'POST', '/api/auth/join', { code: link, pin: '739104' });
    expect(res.status).toBe(410);
    expect(res.cookie).not.toContain('homewick_device');
  });

  it('when their maker is removed; a link from the server’s command line is not tied to anyone', async () => {
    const someone = await invite(kim.cookie);
    const server = createResetLink(t.app.db, sam.member.id, 'http://localhost').code;
    expect((await t.api('DELETE', `/api/members/${kim.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect(await opens(someone)).toBe(410);
    expect(await opens(server)).toBe(200);
  });

  it('when the person’s PIN changes: by themselves, or set by an admin', async () => {
    const forSam = await reset(t.cookie, sam.member.id);
    expect((await call(t.app, sam.cookie, 'PATCH', `/api/members/${sam.member.id}`, { pin: '739104', currentPin: TEST_PIN })).status).toBe(200);
    expect(await opens(forSam)).toBe(410);

    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    const forKit = await reset(t.cookie, kit.member.id);
    expect((await t.api('PATCH', `/api/members/${kit.member.id}`, { pin: '2468', parentPin: TEST_PIN })).status).toBe(200);
    expect(await opens(forKit)).toBe(410);

    const again = await reset(t.cookie, sam.member.id);
    expect((await call(t.app, sam.cookie, 'POST', '/api/auth/pin-upgrade', { currentPin: '739104', newPin: '582913' })).status).toBe(200);
    expect(await opens(again)).toBe(410);
  });
});

describe('a request to trust a device made before a PIN change', () => {
  let t: TestApp;
  let sam: { member: Member; cookie: string };
  beforeEach(async () => {
    t = await createTestApp();
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
  });
  afterEach(() => t.close());

  const ask = async () => {
    const res = await call(t.app, null, 'POST', '/api/auth/device/request', { via: 'sign-in', name: 'Sam', pin: TEST_PIN });
    expect(res.status).toBe(200);
    const id = (t.app.db.prepare("SELECT id FROM devices WHERE status = 'pending'").get() as { id: string }).id;
    return { cookie: res.cookie, id };
  };
  const changePin = () => call(t.app, sam.cookie, 'PATCH', `/api/members/${sam.member.id}`, { pin: '739104', currentPin: TEST_PIN });
  const approve = (id: string) => t.api('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN });

  it('can no longer be approved', async () => {
    const phone = await ask();
    await changePin();
    expect((await approve(phone.id)).status).toBe(409);
    const status = await call<AuthStatus>(t.app, phone.cookie, 'GET', '/api/auth/status');
    expect(status.body.device!.status).toBe('expired');
    expect(status.body.session).toBeNull();
  });

  it('does not sign in if it was approved but not yet collected', async () => {
    const phone = await ask();
    expect((await approve(phone.id)).status).toBe(200);
    await changePin();
    const status = await call<AuthStatus>(t.app, phone.cookie, 'GET', '/api/auth/status');
    expect(status.body.device!.status).toBe('expired');
    expect(status.body.session).toBeNull();
    expect(status.cookie).not.toContain('homewick_session=');
  });

  it('a reset link opened on a new device ends older requests, and its own still works', async () => {
    const old = await ask();
    const link = (await t.api<PinResetLink>('POST', `/api/members/${sam.member.id}/reset-pin`, { parentPin: TEST_PIN })).body;
    const join = await call(t.app, null, 'POST', '/api/auth/join', { code: link.code, pin: '739104' });
    expect(join.status).toBe(200);
    expect((await approve(old.id)).status).toBe(409);
    const mine = (t.app.db.prepare("SELECT id FROM devices WHERE status = 'pending'").get() as { id: string }).id;
    expect((await approve(mine)).status).toBe(200);
    const status = await call<AuthStatus>(t.app, join.cookie, 'GET', '/api/auth/status');
    expect(status.body.session!.member!.name).toBe('Sam');
  });
});

describe('removing a person ends trust in the devices only they used', () => {
  let t: TestApp;
  let sam: { member: Member; cookie: string };
  let kit: { member: Member; cookie: string };
  beforeEach(async () => {
    t = await createTestApp();
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
    kit = await t.addMember({ name: 'Kit', role: 'child' });
  });
  afterEach(() => t.close());

  const status = (id: string) => (t.app.db.prepare('SELECT status FROM devices WHERE id = ?').get(id) as { status: string }).status;
  const signInOn = (cookie: string, id: string, pin?: string) => call(t.app, cookie, 'POST', '/api/auth/login', { memberId: id, ...(pin ? { pin } : {}) });
  const removeSam = () => t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN });

  it('their own phone needs approving again', async () => {
    const phone = await t.newDevice();
    await signInOn(phone.cookie, sam.member.id, TEST_PIN);
    const record = spyActivity(t.app);
    expect((await removeSam()).status).toBe(200);
    expect(status(phone.deviceId)).toBe('revoked');
    const tried = await signInOn(phone.cookie, kit.member.id);
    expect([tried.status, tried.body.error]).toEqual([403, 'device_not_trusted']);
    expect(record.mock.calls.find((c) => c[0].action === 'member-removed')![0].summary).toBe('Alex removed Sam from the family. 1 phone or computer was signed out for good');
  });

  it('a device a child with a PIN has used stays trusted, even when nobody else is signed in on it now', async () => {
    expect((await t.api('PATCH', `/api/members/${kit.member.id}`, { pin: '2468', parentPin: TEST_PIN })).status).toBe(200);
    const tablet = await t.newDevice();
    const first = await signInOn(tablet.cookie, kit.member.id, '2468');
    await call(t.app, first.cookie, 'POST', '/api/auth/logout');
    await signInOn(tablet.cookie, sam.member.id, TEST_PIN);
    const record = spyActivity(t.app);
    expect((await removeSam()).status).toBe(200);
    expect(status(tablet.deviceId)).toBe('approved');
    expect((await signInOn(tablet.cookie, kit.member.id, '2468')).status).toBe(200);
    // The family computer, which the admin asked for and others have used, stays too.
    expect((await signInOn(t.deviceCookie, kit.member.id, '2468')).status).toBe(200);
    expect(record.mock.calls.find((c) => c[0].action === 'member-removed')![0].summary).toBe('Alex removed Sam from the family');
  });

  it('a child without a PIN does not count as another user, and the answer names what was and was not signed out', async () => {
    const tablet = await t.newDevice();
    const child = await signInOn(tablet.cookie, kit.member.id);
    await call(t.app, child.cookie, 'POST', '/api/auth/logout');
    const sams = await signInOn(tablet.cookie, sam.member.id, TEST_PIN);
    await call(t.app, sams.cookie, 'POST', '/api/auth/logout');
    const onTablet = await signInOn(tablet.cookie, kit.member.id);
    t.app.db.prepare("UPDATE devices SET name = 'Old tablet' WHERE id = ?").run(tablet.deviceId);
    t.app.db.prepare("UPDATE devices SET name = 'Family computer' WHERE requested_via = 'setup'").run();
    await signInOn(t.deviceCookie, sam.member.id, TEST_PIN);
    const removed = await removeSam();
    expect(removed.body).toEqual({ ok: true, signedOut: ['Old tablet'], stillTrusted: ['Family computer'] });
    expect(status(tablet.deviceId)).toBe('revoked');
    expect((await call(t.app, onTablet.cookie, 'GET', '/api/members')).status).toBe(401);
    expect((await signInOn(tablet.cookie, kit.member.id)).status).toBe(403);
  });

  it('a phone they asked for is signed out for good though a child without a PIN is the one signed in on it', async () => {
    const asked = await call(t.app, null, 'POST', '/api/auth/device/request', { via: 'sign-in', name: 'Sam', pin: TEST_PIN });
    const id = (t.app.db.prepare("SELECT id FROM devices WHERE status = 'pending'").get() as { id: string }).id;
    expect((await t.api('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN })).status).toBe(200);
    const sams = await call(t.app, asked.cookie, 'GET', '/api/auth/status');
    await call(t.app, sams.cookie, 'POST', '/api/auth/logout');
    const phone = sams.cookie.split('; ').filter((c) => c.startsWith('homewick_device=')).join('; ');
    expect((await signInOn(phone, kit.member.id)).status).toBe(200);
    // The record of Sam signing in there is not needed: asking for it is enough.
    t.app.db.prepare('DELETE FROM auth_device_members WHERE device_id = ? AND member_id = ?').run(id, sam.member.id);
    await removeSam();
    expect(status(id)).toBe('revoked');
  });

  /** Sam, made an admin, adds a phone with the code it shows. */
  const addedBySam = async () => {
    expect((await t.api('PATCH', `/api/members/${sam.member.id}`, { role: 'admin', parentPin: TEST_PIN })).status).toBe(200);
    const sams = await signInOn(t.deviceCookie, sam.member.id, TEST_PIN);
    const asked = await call<DeviceRequestResult>(t.app, null, 'POST', '/api/auth/device/request', { via: 'code' });
    const added = await call<{ id: string }>(t.app, sams.cookie, 'POST', '/api/security/devices/pair', { code: asked.body.pairCode, kind: 'member', parentPin: TEST_PIN, name: 'Second phone' });
    expect(added.status).toBe(200);
    return { id: added.body.id, asked: asked.cookie };
  };
  const collected = async (asked: string) => (await call(t.app, asked, 'GET', '/api/auth/status')).cookie.split('; ').filter((c) => c.startsWith('homewick_device=')).join('; ');
  const setUpBy = (id: string) => (t.app.db.prepare('SELECT set_up_by_name AS name FROM devices WHERE id = ?').get(id) as { name: string | null }).name;

  it('a phone they added with a code, used only by a child without a PIN, is named as still trusted and keeps their name', async () => {
    const added = await addedBySam();
    const phone = await collected(added.asked);
    expect((await signInOn(phone, kit.member.id)).status).toBe(200);
    const record = spyActivity(t.app);
    const removed = await removeSam();
    expect((removed.body as { stillTrusted: string[] }).stillTrusted).toContain('Second phone');
    expect(status(added.id)).toBe('approved');
    expect(setUpBy(added.id)).toBe('Sam');
    expect(record.mock.calls.find((c) => c[0].action === 'member-removed')![0].summary).toContain('Added with a code by Sam and still trusted: 1 phone. Check Trusted devices');
    const listed = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.devices.find((d) => d.id === added.id)!;
    expect(listed.setUpByName).toBe('Sam');
  });

  it('the same for one nobody has signed in on', async () => {
    const idle = await addedBySam();
    await collected(idle.asked);
    const removed = await removeSam();
    expect((removed.body as { stillTrusted: string[] }).stillTrusted).toContain('Second phone');
    expect(setUpBy(idle.id)).toBe('Sam');
  });

  it('one they added with a code that has not been collected yet is ended', async () => {
    const added = await addedBySam();
    const removed = await removeSam();
    expect((removed.body as { signedOut: string[] }).signedOut).toContain('Second phone');
    expect(status(added.id)).toBe('revoked');
    expect(await collected(added.asked)).toBe('');
  });

  it('a request they made and nobody else has used is ended too', async () => {
    const asked = await call(t.app, null, 'POST', '/api/auth/device/request', { via: 'sign-in', name: 'Sam', pin: TEST_PIN });
    const id = (t.app.db.prepare("SELECT id FROM devices WHERE status = 'pending'").get() as { id: string }).id;
    await removeSam();
    expect((await t.api('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN })).status).toBe(409);
    const after = await call<AuthStatus>(t.app, asked.cookie, 'GET', '/api/auth/status');
    expect(after.body.members).toEqual([]);
  });
});

describe('“Forget this device too” at sign-out', () => {
  let t: TestApp;
  let sam: { member: Member; cookie: string };
  let kit: { member: Member; cookie: string };
  beforeEach(async () => {
    t = await createTestApp();
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
    kit = await t.addMember({ name: 'Kit', role: 'child' });
  });
  afterEach(() => t.close());

  const status = (id: string) => (t.app.db.prepare('SELECT status FROM devices WHERE id = ?').get(id) as { status: string }).status;
  const signInOn = (cookie: string, id: string, pin?: string) => call(t.app, cookie, 'POST', '/api/auth/login', { memberId: id, ...(pin ? { pin } : {}) });
  /** Sam's own phone, signed in. */
  const samsPhone = async () => {
    const phone = await t.newDevice();
    const session = await signInOn(phone.cookie, sam.member.id, TEST_PIN);
    return { ...phone, device: phone.cookie, cookie: session.cookie };
  };
  const sessionIn = async (cookie: string) => (await call<DeviceSession[]>(t.app, cookie, 'GET', '/api/auth/devices')).body.find((d) => d.current)!.id;

  it('on the phone in your hand: its trust ends and its cookies are cleared', async () => {
    const phone = await samsPhone();
    const out = await call(t.app, phone.cookie, 'POST', '/api/auth/logout', { forget: true });
    expect(out.status).toBe(200);
    expect(out.res.cookies.filter((c) => !c.value).map((c) => c.name)).toEqual(expect.arrayContaining(['homewick_session', 'homewick_device', 'hearth_device', 'homewick_device_request']));
    expect(status(phone.deviceId)).toBe('revoked');
    // The old device cookie no longer lets anyone sign in.
    const tried = await signInOn(phone.device, kit.member.id);
    expect([tried.status, tried.body.error]).toEqual([403, 'device_not_trusted']);
  });

  it('a plain sign-out leaves the device trusted, as before', async () => {
    const phone = await samsPhone();
    expect((await call(t.app, phone.cookie, 'POST', '/api/auth/logout')).status).toBe(200);
    expect(status(phone.deviceId)).toBe('approved');
    expect((await signInOn(phone.device, kit.member.id)).status).toBe(200);
  });

  it('for a lost phone that only you have used, from the device list, without an admin', async () => {
    const phone = await samsPhone();
    const list = (await call<DeviceSession[]>(t.app, sam.cookie, 'GET', '/api/auth/devices')).body;
    const lost = await sessionIn(phone.cookie);
    expect(list.find((d) => d.id === lost)!.onlyTheirs).toBe(true);
    // The family computer, where Sam is also signed in, is used by others.
    expect(list.find((d) => d.current)!.onlyTheirs).toBe(false);
    expect((await call(t.app, sam.cookie, 'DELETE', `/api/auth/devices/${lost}`, { forget: true })).status).toBe(200);
    expect(status(phone.deviceId)).toBe('revoked');
    expect((await signInOn(phone.device, kit.member.id)).status).toBe(403);
    expect((await call(t.app, sam.cookie, 'GET', '/api/members')).status).toBe(200);
  });

  /** Kit, given a PIN: someone else who counts. */
  const pinForKit = async () => expect((await t.api('PATCH', `/api/members/${kit.member.id}`, { pin: '2468', parentPin: TEST_PIN })).status).toBe(200);

  it('a device others use is for an admin to forget, with their PIN', async () => {
    await pinForKit();
    const tablet = await t.newDevice();
    const first = await signInOn(tablet.cookie, kit.member.id, '2468');
    await call(t.app, first.cookie, 'POST', '/api/auth/logout');
    const onTablet = await signInOn(tablet.cookie, sam.member.id, TEST_PIN);
    const id = await sessionIn(onTablet.cookie);
    const bySam = await call(t.app, sam.cookie, 'DELETE', `/api/auth/devices/${id}`, { forget: true });
    expect([bySam.status, bySam.body.error]).toEqual([403, 'forbidden']);
    // Refused means nothing changed.
    expect((await call(t.app, onTablet.cookie, 'GET', '/api/members')).status).toBe(200);
    expect((await t.api('DELETE', `/api/auth/devices/${id}`, { forget: true })).body.error).toBe('parent_pin_required');
    expect(status(tablet.deviceId)).toBe('approved');
    expect((await t.api('DELETE', `/api/auth/devices/${id}`, { forget: true, parentPin: TEST_PIN })).status).toBe(200);
    expect(status(tablet.deviceId)).toBe('revoked');
  });

  it('is refused for the only device an admin can approve others from, and nothing changes', async () => {
    const computer = (t.app.db.prepare("SELECT id FROM devices WHERE requested_via = 'setup'").get() as { id: string }).id;
    const onTablet = await t.newDevice();
    await signInOn(onTablet.cookie, kit.member.id);
    const mine = await sessionIn(t.cookie);
    for (const refused of [
      await call(t.app, t.cookie, 'POST', '/api/auth/logout', { forget: true }),
      await call(t.app, t.cookie, 'DELETE', `/api/auth/devices/${mine}`, { forget: true }),
      await call(t.app, sam.cookie, 'POST', '/api/auth/logout', { forget: true }),
    ]) {
      expect([refused.status, refused.body.error]).toEqual([400, 'only_admin_device']);
    }
    expect(status(computer)).toBe('approved');
    expect((await call(t.app, t.cookie, 'GET', '/api/members')).status).toBe(200);
    expect((await call(t.app, sam.cookie, 'GET', '/api/members')).status).toBe(200);
    // With a second device the admin has signed in on, the first can be forgotten.
    const second = await t.newDevice();
    await signInOn(second.cookie, t.admin.id, TEST_PIN);
    expect((await call(t.app, t.cookie, 'POST', '/api/auth/logout', { forget: true })).status).toBe(200);
    expect(status(computer)).toBe('revoked');
  });

  it('signing out the others can forget the ones only you have used, and names the ones that stay trusted', async () => {
    await pinForKit();
    const phone = await samsPhone();
    const tablet = await t.newDevice();
    const first = await signInOn(tablet.cookie, kit.member.id, '2468');
    await call(t.app, first.cookie, 'POST', '/api/auth/logout');
    await signInOn(tablet.cookie, sam.member.id, TEST_PIN);
    t.app.db.prepare("UPDATE devices SET name = 'Kit’s tablet' WHERE id = ?").run(tablet.deviceId);
    t.app.db.prepare("UPDATE devices SET name = 'Family computer' WHERE requested_via = 'setup'").run();
    const laptop = await samsPhone();
    const out = await call(t.app, laptop.cookie, 'POST', '/api/auth/devices/sign-out-others', { forget: true });
    expect(out.status).toBe(200);
    expect([status(phone.deviceId), status(tablet.deviceId), status(laptop.deviceId)]).toEqual(['revoked', 'approved', 'approved']);
    expect((out.body as { stillTrusted: string[] }).stillTrusted.sort()).toEqual(['Family computer', 'Kit’s tablet']);
    expect((await call(t.app, laptop.cookie, 'GET', '/api/members')).status).toBe(200);
  });

  it('a lost phone is forgotten though a child without a PIN was tapped on it since', async () => {
    const phone = await samsPhone();
    expect((await signInOn(phone.device, kit.member.id)).status).toBe(200);
    const laptop = await samsPhone();
    const out = await call(t.app, laptop.cookie, 'POST', '/api/auth/devices/sign-out-others', { forget: true });
    expect(out.status).toBe(200);
    expect(status(phone.deviceId)).toBe('revoked');
    expect((await signInOn(phone.device, kit.member.id)).status).toBe(403);
  });

  it('without the forget choice, every other device stays trusted and is named', async () => {
    const phone = await samsPhone();
    t.app.db.prepare("UPDATE devices SET name = 'Lost phone' WHERE id = ?").run(phone.deviceId);
    const laptop = await samsPhone();
    const out = await call(t.app, laptop.cookie, 'POST', '/api/auth/devices/sign-out-others', {});
    expect((out.body as { stillTrusted: string[] }).stillTrusted).toContain('Lost phone');
    expect(status(phone.deviceId)).toBe('approved');
  });
});

describe('a removed admin’s wall displays', () => {
  let t: TestApp;
  let kim: { member: Member; cookie: string };
  beforeEach(async () => {
    t = await createTestApp();
    kim = await t.addMember({ name: 'Kim', role: 'admin' });
  });
  afterEach(() => t.close());

  it('carry on working, and the admins who are left are told which they are', async () => {
    const hall = await pairWithCode(t.app, kim.cookie, 'display', { name: 'Hall' });
    await t.pairDisplay('Kitchen');
    const removed = await t.api<{ ok: boolean; wallDisplays?: string[] }>('DELETE', `/api/members/${kim.member.id}`, { parentPin: TEST_PIN });
    // Kim has also signed in on the family computer, which others use.
    expect(removed.body).toEqual({ ok: true, wallDisplays: ['Hall'], stillTrusted: [expect.any(String)] });
    expect((await call(t.app, hall.cookie, 'GET', '/api/auth/display')).status).toBe(200);
    const view = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body;
    expect(view.devices.find((d) => d.id === hall.deviceId)).toMatchObject({ status: 'approved', decidedBy: null, setUpByName: 'Kim' });
    await vi.waitFor(async () => expect(JSON.stringify((await t.api('GET', '/api/notifications')).body)).toContain('These wall displays were set up by Kim: Hall. Check them in Trusted devices.'));
  });

  it('says nothing when they set none up', async () => {
    await t.pairDisplay('Kitchen');
    expect((await t.api('DELETE', `/api/members/${kim.member.id}`, { parentPin: TEST_PIN })).body).toEqual({ ok: true, stillTrusted: [expect.any(String)] });
  });
});

describe('the PIN of a grown-up who is now a child', () => {
  let t: TestApp;
  let sam: { member: Member; cookie: string };
  beforeEach(async () => {
    t = await createTestApp();
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
  });
  afterEach(() => t.close());

  const patch = (body: object) => t.api('PATCH', `/api/members/${sam.member.id}`, { ...body, parentPin: TEST_PIN });

  it('is still theirs: an admin sends a reset link instead of setting or removing it', async () => {
    const demoted = await patch({ role: 'child' });
    expect(demoted.body).toMatchObject({ role: 'child', wasGrownUp: true });
    for (const pin of ['2468', null]) {
      const res = await patch({ pin });
      expect([res.status, res.body.error]).toEqual([403, 'use_reset_link']);
    }
    expect((await login(t, sam.member.id, TEST_PIN)).status).toBe(200);
    expect((await t.api('POST', `/api/members/${sam.member.id}/reset-pin`, { parentPin: TEST_PIN })).status).toBe(200);
  });

  it('cannot be taken off in the same step as the change of role', async () => {
    const res = await patch({ role: 'child', pin: null });
    expect([res.status, res.body.error]).toEqual([403, 'use_reset_link']);
    expect(t.app.getMember(sam.member.id)).toMatchObject({ role: 'adult', hasPin: true });
  });

  it('forgets the mark once they are a grown-up again, and a real child never has it', async () => {
    const mark = (id: string) => (t.app.db.prepare('SELECT was_grown_up_at FROM members WHERE id = ?').get(id) as { was_grown_up_at: string | null }).was_grown_up_at;
    await patch({ role: 'child' });
    expect(mark(sam.member.id)).toBeTruthy();
    await patch({ name: 'Sammy' });
    expect(mark(sam.member.id)).toBeTruthy();
    await patch({ role: 'adult' });
    expect(mark(sam.member.id)).toBeNull();
    const kit = await t.addMember({ name: 'Kit', role: 'child', pin: '1357' });
    expect(mark(kit.member.id)).toBeNull();
    expect((await t.api('PATCH', `/api/members/${kit.member.id}`, { pin: '2468', parentPin: TEST_PIN })).status).toBe(200);
    expect((await t.api('PATCH', `/api/members/${kit.member.id}`, { pin: null, parentPin: TEST_PIN })).status).toBe(200);
  });
});

describe('sign-ins opened without a PIN', () => {
  let t: TestApp;
  let kit: { member: Member; cookie: string };
  beforeEach(async () => {
    t = await createTestApp();
    kit = await t.addMember({ name: 'Kit', role: 'child' });
  });
  afterEach(() => t.close());

  const patch = (body: object) => t.api('PATCH', `/api/members/${kit.member.id}`, { ...body, parentPin: TEST_PIN });
  const reads = async (cookie: string) => (await call(t.app, cookie, 'GET', '/api/members')).status;
  const invite = async () => (await t.api<{ code: string }>('POST', '/api/auth/invites', { memberId: kit.member.id, parentPin: TEST_PIN })).body.code;
  const opens = async (code: string) => (await call(t.app, null, 'GET', `/api/auth/invites/${code}`)).status;

  it('end at once, with unused links and requests, when a child without a PIN is made a grown-up', async () => {
    const code = await invite();
    const asked = await call(t.app, null, 'POST', '/api/auth/join', { code: await invite() });
    expect(asked.status).toBe(200);
    const request = (t.app.db.prepare("SELECT id FROM devices WHERE status = 'pending'").get() as { id: string }).id;
    expect((await patch({ role: 'adult' })).status).toBe(200);
    expect(await reads(kit.cookie)).toBe(401);
    expect(await opens(code)).toBe(410);
    expect((await t.api('POST', `/api/security/devices/${request}/approve`, { parentPin: TEST_PIN })).status).toBe(409);
    // A link made now has them choose a PIN.
    expect((await call(t.app, null, 'GET', `/api/auth/invites/${await invite()}`)).body.pin).toBe('new');
  });

  it('end when the admin sets a PIN in the same step, and a child with a PIN who is made a grown-up stays signed in', async () => {
    const code = await invite();
    expect((await patch({ role: 'admin', pin: '739104' })).status).toBe(200);
    expect(await reads(kit.cookie)).toBe(401);
    expect(await opens(code)).toBe(410);
    const jo = await t.addMember({ name: 'Jo', role: 'child', pin: '2468' });
    expect((await t.api('PATCH', `/api/members/${jo.member.id}`, { role: 'adult', parentPin: TEST_PIN })).status).toBe(200);
    expect(await reads(jo.cookie)).toBe(200);
  });

  it('end when a grown-up who never chose a PIN is made an admin', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    t.app.db.prepare('UPDATE members SET pin_hash = NULL WHERE id = ?').run(sam.member.id);
    expect(await reads(sam.cookie)).toBe(200);
    expect((await t.api('PATCH', `/api/members/${sam.member.id}`, { role: 'admin', parentPin: TEST_PIN })).status).toBe(200);
    expect(await reads(sam.cookie)).toBe(401);
  });

  it('end when a first PIN is chosen with a link', async () => {
    const phone = await t.newDevice();
    const joined = await call(t.app, phone.cookie, 'POST', '/api/auth/join', { code: await invite(), pin: '2468' });
    expect(joined.status).toBe(200);
    expect(await reads(kit.cookie)).toBe(401);
    expect(await reads(joined.cookie)).toBe(200);
  });

  it('are left alone by a link used without choosing a PIN', async () => {
    const phone = await t.newDevice();
    expect((await call(t.app, phone.cookie, 'POST', '/api/auth/join', { code: await invite() })).status).toBe(200);
    expect(await reads(kit.cookie)).toBe(200);
  });

  it('end when children need a PIN', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'child', pin: '2468' });
    const drop = vi.spyOn(t.app.bus, 'drop');
    expect((await t.api('PATCH', '/api/settings', { security: { childPinsRequired: true }, parentPin: TEST_PIN })).status).toBe(200);
    // Ended with the change itself, so an open live connection closes too.
    expect(drop.mock.calls.flatMap(([ids]) => ids)).toHaveLength(1);
    expect((await call(t.app, kit.cookie, 'PATCH', `/api/members/${kit.member.id}`, { pin: '1357' })).status).toBe(401);
    expect(t.app.getMember(kit.member.id).hasPin).toBe(false);
    expect(await reads(jo.cookie)).toBe(200);
  });

  it('are not accepted where children already need a PIN', async () => {
    // A sign-in left open from before: the rule is on already.
    t.app.settings.patch({ security: { childPinsRequired: true } });
    expect((await call(t.app, kit.cookie, 'PATCH', `/api/members/${kit.member.id}`, { pin: '1357' })).status).toBe(401);
    expect(t.app.getMember(kit.member.id).hasPin).toBe(false);
  });
});

describe('who keeps a grown-up’s own say once they are a child', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  const role = async (id: string, next: 'adult' | 'child') => expect((await t.api('PATCH', `/api/members/${id}`, { role: next, parentPin: TEST_PIN })).status).toBe(200);
  const former = (id: string) => t.app.services.members!.isFormerGrownUp!(id);
  const times = (id: string) => t.app.services.members!.grownUpTimes!(id);
  const setPin = async (id: string) => (await t.api('PATCH', `/api/members/${id}`, { pin: '2468', parentPin: TEST_PIN })).status;

  it('is not someone added as a grown-up by mistake who never signed in', async () => {
    const added = await t.api<Member>('POST', '/api/members', { name: 'Finn', role: 'adult', parentPin: TEST_PIN });
    await role(added.body.id, 'child');
    expect(former(added.body.id)).toBe(false);
    expect(times(added.body.id)).toEqual([]);
    expect(t.app.getMember(added.body.id).wasGrownUp).toBeUndefined();
    expect(await setPin(added.body.id)).toBe(200);
  });

  it('is not a child who was made a grown-up and changed back, though the time as one is noted', async () => {
    const kit = await t.addMember({ name: 'Kit', role: 'child', pin: '1357' });
    await role(kit.member.id, 'adult');
    await role(kit.member.id, 'child');
    expect(former(kit.member.id)).toBe(false);
    expect(times(kit.member.id)).toEqual([{ since: expect.stringMatching(/^\d{4}-/), until: expect.stringMatching(/^\d{4}-/) }]);
    expect(await setPin(kit.member.id)).toBe(200);
  });

  it('is someone who used Homewick as a grown-up, and stays so after going back and forth', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    for (const next of ['child', 'adult', 'child'] as const) await role(sam.member.id, next);
    expect(former(sam.member.id)).toBe(true);
    expect(times(sam.member.id)).toContainEqual({ since: '', until: expect.any(String) });
    expect(await setPin(sam.member.id)).toBe(403);
  });

  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const backdate = (id: string, column: 'created_at' | 'grown_up_since', days: number) => t.app.db.prepare(`UPDATE members SET ${column} = ? WHERE id = ?`).run(daysAgo(days), id);
  const signIn = async (id: string, pin: string) => expect((await call(t.app, t.deviceCookie, 'POST', '/api/auth/login', { memberId: id, pin })).status).toBe(200);
  /** The times as a grown-up, none of which starts before the person was made one. */
  const fromTheChange = (id: string) => {
    expect(times(id).length).toBeGreaterThan(0);
    for (const time of times(id)) expect(time.since).toMatch(/^\d{4}-/);
  };

  it('is a child who grew up and signed in as a grown-up, with what they did as a child kept apart', async () => {
    const kit = await t.addMember({ name: 'Kit', role: 'child', pin: '739164' });
    await role(kit.member.id, 'adult');
    await signIn(kit.member.id, '739164');
    await role(kit.member.id, 'child');
    expect(former(kit.member.id)).toBe(true);
    expect(await setPin(kit.member.id)).toBe(403);
    fromTheChange(kit.member.id);
    // A grown-up again and back: still theirs, and the childhood before stays outside the grown-up times.
    await role(kit.member.id, 'adult');
    await role(kit.member.id, 'child');
    expect(former(kit.member.id)).toBe(true);
    fromTheChange(kit.member.id);
  });

  it('is someone who chose a PIN with a link as a grown-up, or typed theirs', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'child' });
    await role(jo.member.id, 'adult');
    const link = await t.api<{ code: string }>('POST', '/api/auth/invites', { memberId: jo.member.id, parentPin: TEST_PIN });
    const phone = await t.newDevice();
    expect((await call(t.app, phone.cookie, 'POST', '/api/auth/join', { code: link.body.code, pin: '739164' })).status).toBe(200);
    await role(jo.member.id, 'child');
    expect(former(jo.member.id)).toBe(true);

    const kit = await t.addMember({ name: 'Kit', role: 'child', pin: '739164' });
    await role(kit.member.id, 'adult');
    expect((await call(t.app, kit.cookie, 'POST', '/api/auth/pin-upgrade', { currentPin: '739164' })).status).toBe(200);
    await role(kit.member.id, 'child');
    expect(former(kit.member.id)).toBe(true);
  });

  it('is someone who has been a grown-up for 7 days, signed in or not', async () => {
    const kit = await t.addMember({ name: 'Kit', role: 'child', pin: '1357' });
    await role(kit.member.id, 'adult');
    backdate(kit.member.id, 'grown_up_since', 8);
    await role(kit.member.id, 'child');
    expect(former(kit.member.id)).toBe(true);
    fromTheChange(kit.member.id);

    const added = await t.api<Member>('POST', '/api/members', { name: 'Finn', role: 'adult', parentPin: TEST_PIN });
    backdate(added.body.id, 'created_at', 8);
    await role(added.body.id, 'child');
    expect(former(added.body.id)).toBe(true);

    // Six days is still a change that can be put back.
    const lee = await t.addMember({ name: 'Lee', role: 'child', pin: '1357' });
    await role(lee.member.id, 'adult');
    backdate(lee.member.id, 'grown_up_since', 6);
    await role(lee.member.id, 'child');
    expect(former(lee.member.id)).toBe(false);
  });

  it('notes each time as a grown-up on its own, for a former grown-up too', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const wait = () => new Promise((r) => setTimeout(r, 5));
    await role(sam.member.id, 'child');
    await wait();
    await role(sam.member.id, 'adult');
    await wait();
    await role(sam.member.id, 'child');
    const [first, second, ...more] = times(sam.member.id).sort((a, b) => a.since.localeCompare(b.since));
    expect(more).toEqual([]);
    expect(first.since).toBe('');
    expect(second.since > first.until).toBe(true);
    expect(second.until > second.since).toBe(true);
    expect(former(sam.member.id)).toBe(true);
  });

  it('goes by the activity log for a child made a grown-up before those times were noted', async () => {
    const kit = await t.addMember({ name: 'Kit', role: 'child', pin: '1357' });
    await role(kit.member.id, 'adult');
    // As on a household that has just updated: nothing noted about when.
    t.app.db.prepare('UPDATE members SET grown_up_since = NULL WHERE id = ?').run(kit.member.id);
    await role(kit.member.id, 'child');
    expect(former(kit.member.id)).toBe(false);
    expect(times(kit.member.id)).toEqual([{ since: expect.stringMatching(/^\d{4}-/), until: expect.stringMatching(/^\d{4}-/) }]);
    expect(await setPin(kit.member.id)).toBe(200);
  });
});

describe('the warning at start when no admin can approve a device', () => {
  let t: TestApp;
  let dir: string;
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-warning-'));
    t = await createTestApp({ config: { dbFile: path.join(dir, 'homewick.db') } });
  });
  afterEach(async () => {
    await t.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Does another start on the same household say how to get back in? (Without a logger, apps share its methods.) */
  const warnsAtStart = async () => {
    const warn = vi.spyOn(Object.getPrototypeOf(t.app.log) as typeof t.app.log, 'warn');
    const app = await buildApp({ dataDir: t.app.config.dataDir, dbFile: t.app.config.dbFile, disableJobs: true, webDist: t.app.config.webDist });
    await app.close();
    const said = warn.mock.calls.some((c) => String(c[0]).includes('No family admin has a trusted device'));
    warn.mockRestore();
    return said;
  };

  it('counts a phone added with a code that an admin has signed in on', async () => {
    const phone = await t.newDevice();
    expect((await call(t.app, phone.cookie, 'POST', '/api/auth/login', { memberId: t.admin.id, pin: TEST_PIN })).status).toBe(200);
    t.app.db.exec('DELETE FROM sessions');
    t.app.db.prepare("UPDATE devices SET status = 'revoked', token_hash = NULL WHERE id != ?").run(phone.deviceId);
    expect(await warnsAtStart()).toBe(false);
  });

  it('does not count a browser from before trusted devices that has no credential and nobody signed in', async () => {
    t.app.db.exec('DELETE FROM sessions');
    t.app.db.prepare("UPDATE devices SET requested_via = 'migrated', token_hash = NULL").run();
    expect(await warnsAtStart()).toBe(true);
  });

  it('counts one while the admin is still signed in on it', async () => {
    expect((await call(t.app, t.deviceCookie, 'POST', '/api/auth/login', { memberId: t.admin.id, pin: TEST_PIN })).status).toBe(200);
    t.app.db.prepare("UPDATE devices SET requested_via = 'migrated', token_hash = NULL").run();
    expect(await warnsAtStart()).toBe(false);
  });
});
