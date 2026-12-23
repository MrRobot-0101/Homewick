import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AuthStatus, DeviceSession, DisplayInfo, DisplayLink, HouseholdSettings, Member, PinResetLink, StepUpGrant } from '@homewick/shared';
import { buildApp } from '../app.js';
import { createTestApp, cookieFrom, deviceOnly, pairWithCode, TEST_PIN, type TestApp, withoutIdsOrTimes } from '../test/helpers.js';
import { displayCookie } from '../test/scenario-kit.js';
import { isWeakPin, Limiter, requireStepUp, storedCode } from './auth.js';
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
    expect((await call(t.app, kid.cookie, 'PATCH', '/api/settings', { security: { childPinsRequired: false } })).status).toBe(403);
    expect((await t.api('PATCH', '/api/settings', { security: { childPinsRequired: 'yes' }, parentPin: TEST_PIN })).status).toBe(400);
    expect((await t.api('PATCH', '/api/settings', { security: { childPinsRequired: false } })).body.error).toBe('parent_pin_required');
    expect((await login(t, kid.member.id)).body.error).toBe('pin_not_set');
    const status = await call<AuthStatus>(t.app, kid.cookie, 'GET', '/api/auth/status');
    expect(status.body.members.find((m) => m.id === kid.member.id)!.canSignIn).toBe(false);
    expect(status.body.session!.mustSetPin).toBe(true);
    expect((await call(t.app, kid.cookie, 'PATCH', `/api/members/${kid.member.id}`, { pin: '1111' })).status).toBe(200);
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
    await t.api('PATCH', '/api/settings', { postcode: 'BS1 4DJ', interests: ['castles'], integrations: { anthropicApiKey: 'sk-secret-123456789' } });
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

  it('a look-only display still takes an action someone has entered their PIN for', async () => {
    const hall = await pair();
    await call(app, admin, 'PATCH', `/api/auth/display-links/${hall.id}`, { config: { allowTicks: false } });
    expect((await call(app, hall.cookie, 'POST', '/api/test/anyone')).body.error).toBe('display_look_only');
    const grant = await stepUp(hall.cookie, adminId, TEST_PIN);
    expect((await call(app, hall.cookie, 'POST', '/api/test/anyone', undefined, { 'x-homewick-step-up': grant.body.token })).status).toBe(200);
  });
});
