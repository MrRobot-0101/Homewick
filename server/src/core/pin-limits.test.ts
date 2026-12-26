/**
 * How often a PIN may be guessed, and when guessing is blocked (core/pin-limits.ts), plus the other limits on
 * getting in: asking to join from a new device, link codes and the first-run setup code.
 */
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { cookieFrom, createTestApp, TEST_PIN, type TestApp } from '../test/helpers.js';
import { storedCode } from './auth.js';
import { hereKey, PIN_RULES_HERE, PinLimits, pinLimitMigrations } from './pin-limits.js';
import { clientKey, trimLimits } from './trust.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Each sign-in attempt does real PIN hashing, so the tests that make many of them are given room on a busy machine.
const SLOW = 30_000;

describe('the wrong-PIN counts', () => {
  let db: Database.Database;
  let now: number;
  let limits: PinLimits;
  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(pinLimitMigrations[0]!.sql);
    now = 1_800_000_000_000;
    limits = new PinLimits(db, () => now);
  });
  const missUntilPaused = (key: string) => {
    let hit = { ms: 0, blocked: false };
    for (let i = 0; i < PIN_RULES_HERE.limit; i++) hit = limits.fail(key, PIN_RULES_HERE);
    return hit;
  };

  it('pauses after five misses, for twice as long each time, up to an hour', () => {
    expect(limits.triesLeft('k', PIN_RULES_HERE)).toBe(5);
    expect(missUntilPaused('k')).toEqual({ ms: MINUTE, blocked: false });
    expect(limits.waitFor('k').ms).toBe(MINUTE);
    now += MINUTE + 1;
    expect(limits.waitFor('k').ms).toBe(0);
    expect(missUntilPaused('k').ms).toBe(2 * MINUTE);
    now += 2 * MINUTE + 1;
    expect(missUntilPaused('k').ms).toBe(4 * MINUTE);
  });

  it('a right PIN ends the run of misses but does not shorten the next pause or reset the day’s count', () => {
    missUntilPaused('k');
    now += MINUTE + 1;
    for (let i = 0; i < 3; i++) limits.fail('k', PIN_RULES_HERE);
    limits.succeed('k');
    expect(limits.triesLeft('k', PIN_RULES_HERE)).toBe(5);
    // The next pause is the second one, not the first again.
    expect(missUntilPaused('k').ms).toBe(2 * MINUTE);
  });

  it('blocks for a day after twenty misses in a day, whatever happens in between', () => {
    let hit = { ms: 0, blocked: false };
    for (let i = 1; i <= 20; i++) {
      hit = limits.fail('k', PIN_RULES_HERE);
      limits.succeed('k');
      now += 2 * HOUR / 20; // spread out, with a right PIN after every miss: never a pause
      if (i < 20) expect(hit.blocked, `miss ${i}`).toBe(false);
    }
    expect(hit).toEqual({ ms: DAY, blocked: true });
    expect(limits.waitFor('k')).toMatchObject({ blocked: true });
    now += DAY + 1;
    expect(limits.waitFor('k').ms).toBe(0);
  });

  it('forgets everything after a day with no misses, and keeps it across a restart until then', () => {
    missUntilPaused('k');
    // A new server process reading the same database still knows.
    const afterRestart = new PinLimits(db, () => now);
    expect(afterRestart.waitFor('k').ms).toBe(MINUTE);
    expect(afterRestart.level('k')).toBe(1);
    now += DAY + MINUTE;
    expect(missUntilPaused('k').ms).toBe(MINUTE);
  });

  it('a reset clears one person, on every device, and nobody else', () => {
    for (const key of [hereKey('sam', 'phone'), hereKey('sam', 'tablet'), 'm:sam', hereKey('samantha', 'phone'), 'd:phone']) missUntilPaused(key);
    limits.clearPerson('sam');
    expect(limits.waitFor(hereKey('sam', 'phone')).ms).toBe(0);
    expect(limits.waitFor(hereKey('sam', 'tablet')).ms).toBe(0);
    expect(limits.waitFor('m:sam').ms).toBe(0);
    expect(limits.waitFor(hereKey('samantha', 'phone')).ms).toBeGreaterThan(0);
    expect(limits.waitFor('d:phone').ms).toBeGreaterThan(0);
  });
});

describe('addresses are counted by connection', () => {
  it('an IPv6 address counts as its /64 block; IPv4 as itself', () => {
    expect(clientKey('203.0.113.9')).toBe('203.0.113.9');
    expect(clientKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(clientKey('2001:db8:aa:bb:1:2:3:4')).toBe(clientKey('2001:db8:aa:bb:ffff:ffff:ffff:ffff'));
    expect(clientKey('2001:db8:aa:bb::1')).toBe(clientKey('2001:0db8:00aa:00bb:9:9:9:9'));
    expect(clientKey('2001:db8:aa:bb::1')).not.toBe(clientKey('2001:db8:aa:bc::1'));
    expect(clientKey('::1')).toBe(clientKey('::2'));
  });
});

describe('wrong PINs in a household', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await t.close();
  });
  const login = (memberId: string, pin: string, cookie: string) => t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie }, payload: { memberId, pin } });

  it('misses on one device pause that person there, not on their own phone', async () => {
    const tablet = await t.newDevice();
    for (let i = 0; i < 4; i++) expect((await login(t.admin.id, '111111', tablet.cookie)).statusCode).toBe(401);
    expect((await login(t.admin.id, '111111', tablet.cookie)).statusCode).toBe(429);
    // Paused on the tablet, even with the right PIN…
    expect((await login(t.admin.id, TEST_PIN, tablet.cookie)).statusCode).toBe(429);
    // …but the parent's own phone is unaffected, and so is confirming a security action there.
    expect((await login(t.admin.id, TEST_PIN, t.deviceCookie)).statusCode).toBe(200);
    expect((await t.api('POST', '/api/admin/export/ticket', { parentPin: TEST_PIN })).status).toBe(200);
  }, SLOW);

  it('a wall display’s wrong PINs do not pause the parent on their phone', async () => {
    const display = await t.pairDisplay('Kitchen');
    for (let i = 0; i < 5; i++) await t.app.inject({ method: 'POST', url: '/api/auth/step-up', headers: { cookie: display.cookie }, payload: { memberId: t.admin.id, pin: '111111' } });
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/step-up', headers: { cookie: display.cookie }, payload: { memberId: t.admin.id, pin: TEST_PIN } })).statusCode).toBe(429);
    expect((await login(t.admin.id, TEST_PIN, t.deviceCookie)).statusCode).toBe(200);
  });

  it('one device, however long it keeps trying, never pauses a parent everywhere; three do', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const tablet = await t.newDevice();
    // Three runs of five on the tablet, waiting out its own pauses.
    for (const wait of [0, MINUTE + 1000, 2 * MINUTE + 1000]) {
      vi.setSystemTime(Date.now() + wait);
      for (let i = 0; i < 5; i++) await login(t.admin.id, '111111', tablet.cookie);
    }
    expect((await login(t.admin.id, TEST_PIN, t.deviceCookie)).statusCode).toBe(200);
    // Wrong PINs from three devices pause the person on every device.
    vi.setSystemTime(Date.now() + DAY + HOUR);
    for (const device of [await t.newDevice(), await t.newDevice(), await t.newDevice()]) {
      for (let i = 0; i < 5; i++) await login(t.admin.id, '111111', device.cookie);
    }
    expect((await login(t.admin.id, TEST_PIN, t.deviceCookie)).statusCode).toBe(429);
  }, SLOW);

  it('a device that tries many people is paused for everyone on it; another device is not', async () => {
    const people = [];
    for (const name of ['Ann', 'Ben', 'Cal', 'Dee']) people.push((await t.addMember({ name, role: 'adult' })).member);
    const tablet = await t.newDevice();
    let last = 0;
    for (let i = 0; i < 15; i++) last = (await login(people[i % 4]!.id, '111111', tablet.cookie)).statusCode;
    expect(last).toBe(429);
    expect((await login(t.admin.id, TEST_PIN, tablet.cookie)).statusCode).toBe(429);
    expect((await login(t.admin.id, TEST_PIN, t.deviceCookie)).statusCode).toBe(200);
  }, SLOW);

  it('twenty misses in a day block that person’s PIN on that device for a day, and the admins are told', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const tablet = await t.newDevice();
    const sent: { title: string; body: string }[] = [];
    const notify = t.app.services.notify;
    if (notify) vi.spyOn(notify, 'send').mockImplementation(async (n: { title: string; body: string }) => void sent.push(n) as never);
    let res = await login(sam.member.id, '111111', tablet.cookie);
    for (let i = 1; i < 20; i++) {
      // Wait out each pause, however long it has grown.
      vi.setSystemTime(Date.now() + HOUR + MINUTE);
      res = await login(sam.member.id, '111111', tablet.cookie);
    }
    expect(Date.now() - start).toBeLessThan(DAY);
    expect(res.statusCode).toBe(429);
    expect(res.json().message).toMatch(/can't be used on this device/);
    vi.setSystemTime(Date.now() + 2 * HOUR);
    expect((await login(sam.member.id, TEST_PIN, tablet.cookie)).statusCode).toBe(429);
    // Their own phone still works, and a day later so does the tablet.
    expect((await login(sam.member.id, TEST_PIN, t.deviceCookie)).statusCode).toBe(200);
    if (notify) expect(sent.some((n) => /Wrong PINs for Sam/.test(n.title) && /blocked/.test(n.body))).toBe(true);
    vi.setSystemTime(Date.now() + DAY + MINUTE);
    expect((await login(sam.member.id, TEST_PIN, tablet.cookie)).statusCode).toBe(200);
  }, SLOW);

  it('changing a PIN signs that person out everywhere else', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const tablet = await t.newDevice();
    const second = await login(sam.member.id, TEST_PIN, tablet.cookie);
    const elsewhere = cookieFrom(second, tablet.cookie);
    expect((await t.app.inject({ method: 'GET', url: '/api/members', headers: { cookie: elsewhere } })).statusCode).toBe(200);
    const changed = await t.app.inject({ method: 'PATCH', url: `/api/members/${sam.member.id}`, headers: { cookie: sam.cookie }, payload: { pin: '905174', currentPin: TEST_PIN } });
    expect(changed.statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/members', headers: { cookie: sam.cookie } })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/members', headers: { cookie: elsewhere } })).statusCode).toBe(401);
  });

  it('two people cannot go by the same name', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const taken = await t.api('POST', '/api/members', { name: ' sam ', role: 'child', parentPin: TEST_PIN });
    expect(taken.status).toBe(409);
    // A child cannot take a parent's name either.
    const rename = await t.app.inject({ method: 'PATCH', url: `/api/members/${sam.member.id}`, headers: { cookie: sam.cookie }, payload: { name: t.admin.name.toUpperCase() } });
    expect(rename.statusCode).toBe(409);
    expect((await t.app.inject({ method: 'PATCH', url: `/api/members/${sam.member.id}`, headers: { cookie: sam.cookie }, payload: { name: 'Sammy' } })).statusCode).toBe(200);
  });
});

describe('asking to join from a new device', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());
  const ask = (payload: object, ip: string) => t.app.inject({ method: 'POST', url: '/api/auth/device/request', remoteAddress: ip, payload });

  it('pairing codes nobody answers do not use up the room for requests a parent has to answer', async () => {
    for (let i = 0; i < 40; i++) expect((await ask({ via: 'code' }, `198.51.100.${i + 1}`)).statusCode, `code ${i}`).toBe(200);
    const real = await ask({ via: 'sign-in', name: t.admin.name, pin: TEST_PIN }, '203.0.113.50');
    expect(real.statusCode).toBe(200);
  });

  it('answers a network that asks for too many new devices with its own status and a wait, and still allows ten an hour', async () => {
    // Ten requests an hour from one network are allowed, as before; the eleventh is turned away.
    for (let i = 0; i < 10; i++) expect((await ask({ via: 'code' }, '198.51.100.9')).statusCode, `ask ${i + 1}`).toBe(200);
    const limited = await ask({ via: 'code' }, '198.51.100.9');
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toBe('too_many_devices');
    expect(limited.json().message).toMatch(/Too many new devices have asked for approval from this network/);
    // The only extra detail is the wait, in seconds, and it is also the Retry-After header.
    expect(Object.keys(limited.json()).sort()).toEqual(['error', 'message', 'retryAfterSeconds']);
    const wait = limited.json().retryAfterSeconds as number;
    expect(wait).toBeGreaterThan(3500);
    expect(wait).toBeLessThanOrEqual(3600);
    expect(limited.headers['retry-after']).toBe(String(wait));
    // Another network is not affected.
    expect((await ask({ via: 'code' }, '203.0.113.9')).statusCode).toBe(200);
  });

  it('wrong guesses from many addresses do not shut the name-and-PIN way in for the household', async () => {
    for (let i = 0; i < 40; i++) expect((await ask({ via: 'sign-in', name: 'Nobody', pin: '111111' }, `198.51.100.${i + 1}`)).statusCode).toBe(401);
    expect((await ask({ via: 'sign-in', name: t.admin.name, pin: TEST_PIN }, '203.0.113.50')).statusCode).toBe(200);
  }, SLOW);

  it('wrong PINs while a person is paused do not make the pause longer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const wrongPin = (ip: string) => ask({ via: 'sign-in', name: t.admin.name, pin: '739104' }, ip);
      for (let i = 0; i < 5; i++) expect((await wrongPin('198.51.100.1')).statusCode).toBe(401);
      for (let i = 0; i < 5; i++) expect((await wrongPin('198.51.100.2')).statusCode).toBe(401);
      vi.setSystemTime(Date.now() + 16 * MINUTE);
      expect((await ask({ via: 'sign-in', name: t.admin.name, pin: TEST_PIN }, '203.0.113.50')).statusCode).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  }, SLOW);

  it('the right PIN can ask ten times an hour for one person, from wherever', async () => {
    const mine = (ip: string) => ask({ via: 'sign-in', name: t.admin.name, pin: TEST_PIN }, ip);
    for (let i = 0; i < 10; i++) expect((await mine(`198.51.100.${i + 1}`)).statusCode, `ask ${i + 1}`).toBe(200);
    const more = await mine('203.0.113.50');
    expect(more.statusCode).toBe(429);
    expect(more.json().message).toContain(`for ${t.admin.name} in the last hour`);
  }, SLOW);

  it('the right PIN can ask ten times an hour from one network, whoever it is for', async () => {
    await t.addMember({ name: 'Sam', role: 'adult' });
    const from = (name: string) => ask({ via: 'sign-in', name, pin: TEST_PIN }, '198.51.100.9');
    for (let i = 0; i < 10; i++) expect((await from(i % 2 ? 'Sam' : t.admin.name)).statusCode, `ask ${i + 1}`).toBe(200);
    const more = await from('Sam');
    expect(more.statusCode).toBe(429);
    expect(more.json().error).toBe('too_many_devices');
  }, SLOW);

  it('waiting codes from elsewhere leave places for the home network', async () => {
    const add = t.app.db.prepare("INSERT INTO devices (id, kind, name, user_agent, status, request_hash, requested_via, requested_at, expires_at) VALUES (?, 'member', '', '', 'pending', ?, 'code', ?, ?)");
    for (let i = 0; i < 200; i++) add.run(`code-${i}`, `ch-${i}`, new Date().toISOString(), new Date(Date.now() + HOUR).toISOString());
    expect((await ask({ via: 'code' }, '203.0.113.9')).statusCode).toBe(429);
    for (let i = 0; i < 20; i++) expect((await ask({ via: 'code' }, `192.168.1.${i + 10}`)).statusCode, `home ${i + 1}`).toBe(200);
    expect((await ask({ via: 'code' }, '192.168.1.99')).statusCode).toBe(429);
  });

  it('a full list of limits keeps the household’s and each person’s counts, and drops the oldest of the rest', () => {
    const limits = new Map<string, number>([['all', 1], ['code:all', 1], ['member:m1', 1], ['pin-req:member:m1', 1]]);
    for (let i = 0; i < 20; i++) limits.set(`ip:198.51.100.${i}`, 1);
    trimLimits(limits, 6);
    expect([...limits.keys()]).toEqual(['all', 'code:all', 'member:m1', 'pin-req:member:m1', 'ip:198.51.100.18', 'ip:198.51.100.19']);
  });

  it('a reset link is not used up when the request to trust the device cannot be made', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const link = await t.api('POST', `/api/members/${sam.member.id}/reset-pin`, { parentPin: TEST_PIN });
    const code = new URL(link.body.url).searchParams.get('code')!;
    // Thirty requests are already waiting for a parent.
    const add = t.app.db.prepare("INSERT INTO devices (id, kind, name, user_agent, status, request_hash, requested_via, requested_at, expires_at) VALUES (?, 'member', 'Waiting', '', 'pending', ?, 'sign-in', ?, ?)");
    for (let i = 0; i < 30; i++) add.run(`wait-${i}`, `rh-${i}`, new Date().toISOString(), new Date(Date.now() + HOUR).toISOString());
    const refused = await t.app.inject({ method: 'POST', url: '/api/auth/join', payload: { code, pin: '905174' } });
    expect(refused.statusCode).toBe(429);
    // Nothing changed: the old PIN and sessions still work, and the link is still good.
    expect((await t.app.inject({ method: 'GET', url: '/api/members', headers: { cookie: sam.cookie } })).statusCode).toBe(200);
    t.app.db.prepare("DELETE FROM devices WHERE id LIKE 'wait-%'").run();
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/join', payload: { code, pin: '905174' } })).statusCode).toBe(200);
  });
});

describe('link codes and the setup code', () => {
  it('invite and reset codes are kept as a hash, and the stored value cannot be used as a code', async () => {
    const t = await createTestApp();
    try {
      const invite = await t.api('POST', '/api/auth/invites', { parentPin: TEST_PIN, role: 'child' });
      const code = invite.body.code as string;
      const rows = t.app.db.prepare('SELECT code FROM invites').all() as { code: string }[];
      expect(rows.map((r) => r.code)).toEqual([storedCode(code)]);
      expect(JSON.stringify(rows)).not.toContain(code);
      expect((await t.app.inject({ method: 'GET', url: `/api/auth/invites/${code}` })).statusCode).toBe(200);
      expect((await t.app.inject({ method: 'GET', url: `/api/auth/invites/${encodeURIComponent(storedCode(code))}` })).statusCode).toBe(410);
    } finally {
      await t.close();
    }
  });

  it('a new household makes itself a setup code, asks for it, and limits wrong tries', async () => {
    const app = await buildApp({ dbFile: ':memory:', disableJobs: true, setupCodeAuto: true });
    try {
      await app.ready();
      const code = app.config.setupToken;
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect((await app.inject({ method: 'GET', url: '/api/auth/status' })).json().setupCodeRequired).toBe(true);
      const household = { householdName: 'The Larkmoors', member: { name: 'Alex', pin: TEST_PIN } };
      expect((await app.inject({ method: 'POST', url: '/api/auth/setup', payload: household })).statusCode).toBe(403);
      for (let i = 0; i < 9; i++) expect((await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { ...household, setupToken: 'WRNG-CODE' } })).statusCode).toBe(403);
      // Ten wrong from one address: paused, even with the right code…
      expect((await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { ...household, setupToken: code } })).statusCode).toBe(429);
      // …and from another address the right code works, typed in lower case without the dash.
      const ok = await app.inject({ method: 'POST', url: '/api/auth/setup', remoteAddress: '203.0.113.7', payload: { ...household, setupToken: code.toLowerCase().replace('-', ' ') } });
      expect(ok.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
