/**
 * Household security: parent PINs, the PIN update for households set up under older rules, trusted
 * devices (asking, approving, rejecting, pairing, revoking), wall displays, recovery and isolation.
 * These drive the real server in memory with `app.inject`; no browser is involved.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { AuthStatus, Member, TrustedDevicesView } from '@homewick/shared';
import { buildApp } from '../app.js';
import { createTestApp, cookieFrom, deviceOnly as deviceOnlyOf, TEST_PIN, type TestApp } from '../test/helpers.js';
import { authMigrations, createResetLink, hashPin, RECOVERY_MINUTES, storedCode } from './auth.js';
import { isDatePin, isWeakPin, pinProblem, verifyPin } from './pins.js';
import { TrustProxyError } from './proxy.js';
import { newPairCode, normaliseCode } from './trust.js';

vi.setConfig({ testTimeout: 30_000 });

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** One browser: it keeps the cookies the server gives it, like a real one. */
class Browser {
  jar: string;
  constructor(
    private app: FastifyInstance,
    jar = '',
    private headers: Record<string, string> = {},
  ) {
    this.jar = jar;
  }
  async send<T = any>(method: Method, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T; res: LightMyRequestResponse }> {
    const res = await this.app.inject({ method, url, headers: { ...this.headers, ...(this.jar ? { cookie: this.jar } : {}), ...headers }, ...(body !== undefined ? { payload: body as object } : {}) });
    this.jar = cookieFrom(res, this.jar);
    let parsed: any;
    try {
      parsed = res.json();
    } catch {
      parsed = res.body;
    }
    return { status: res.statusCode, body: parsed as T, res };
  }
  status() {
    return this.send<AuthStatus>('GET', '/api/auth/status');
  }
}

const PHONE = { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36' };
const count = (app: FastifyInstance, sql: string, ...args: unknown[]) => (app.db.prepare(sql).get(...args) as { n: number }).n;

/* ─────────────────────────────── PIN rules ─────────────────────────────── */

describe('parent PIN rules', () => {
  it('grown-ups need at least 6 digits, at most 12, and nothing easy to guess', () => {
    expect(pinProblem('48261', 'admin')?.code).toBe('pin_too_short');
    expect(pinProblem('4826', 'adult')?.code).toBe('pin_too_short');
    expect(pinProblem('4826130000123', 'admin')?.code).toBe('pin_format');
    expect(pinProblem('48a613', 'admin')?.code).toBe('pin_format');
    for (const weak of ['123456', '654321', '000000', '111111', '121212', '123123', '112211', '135791', '246802', '147258', '696969', '12345678', '555555555555']) {
      expect(pinProblem(weak, 'admin')?.code, weak).toBe('weak_pin');
    }
    for (const good of [TEST_PIN, '739104', '582913', '30571948', '918273645012']) expect(pinProblem(good, 'admin'), good).toBeNull();
  });

  it('a grown-up cannot use a family birthday', () => {
    expect(pinProblem('020385', 'admin', ['1985-03-02'])?.code).toBe('pin_is_birthday');
    expect(pinProblem('19850302', 'adult', [null, '1985-03-02'])?.code).toBe('pin_is_birthday');
    expect(pinProblem('020385', 'admin', ['1990-01-01'])).toBeNull();
  });

  it('obvious dates are refused, without refusing every six-digit date', () => {
    // Whole dates with a four-digit year, and a month with a four-digit year.
    for (const date of ['15032014', '03152014', '20140315', '01011990', '25122099', '032014', '201403', '121987']) {
      expect(pinProblem(date, 'admin')?.code, date).toBe('pin_is_date');
    }
    // Six-digit day-month-year dates are refused only when they are someone's birthday in the household.
    for (const fine of ['150314', '310599', '070788', '31021990', '13202014', '739104']) expect(pinProblem(fine, 'admin'), fine).toBeNull();
    expect(pinProblem('150314', 'admin', ['2014-03-15'])?.code).toBe('pin_is_birthday');
    expect(pinProblem('032014', 'admin', ['2014-03-15'])?.code).toBe('pin_is_birthday');
    // Less than one six-digit PIN in a hundred is ruled out as a date.
    let dates = 0;
    for (let i = 0; i < 1_000_000; i++) if (isDatePin(String(i).padStart(6, '0'))) dates++;
    expect(dates / 1_000_000).toBeLessThan(0.01);
    // Children choose freely (a parent sets them).
    expect(pinProblem('032014', 'child')).toBeNull();
  });

  it('children’s PINs are optional, may be 4 digits and may be easy (a parent chooses)', () => {
    expect(pinProblem('1234', 'child')).toBeNull();
    expect(pinProblem('123', 'child')?.code).toBe('pin_too_short');
    expect(isWeakPin('1234')).toBe(true);
  });

  it('PINs are stored as a salted slow hash, never as themselves', () => {
    const a = hashPin(TEST_PIN);
    const b = hashPin(TEST_PIN);
    expect(a).not.toBe(b);
    expect(a).not.toContain(TEST_PIN);
    expect(a).toMatch(/^[0-9a-f]{32}:[0-9a-f]+$/);
    expect(verifyPin(TEST_PIN, a)).toBe(true);
    expect(verifyPin('739104', a)).toBe(false);
  });

  it('the server refuses weak parent PINs everywhere one is chosen', async () => {
    const t = await createTestApp();
    try {
      const add = await t.api('POST', '/api/members', { name: 'Gran', role: 'adult', pin: '111111', parentPin: TEST_PIN });
      expect(add.body.error).toBe('weak_pin');
      const short = await t.api('POST', '/api/members', { name: 'Gran', role: 'admin', pin: '73910', parentPin: TEST_PIN });
      expect(short.body.error).toBe('pin_too_short');
      const self = await t.api('PATCH', `/api/members/${t.admin.id}`, { pin: '123456', currentPin: TEST_PIN });
      expect(self.body.error).toBe('weak_pin');
      // Nothing about the PIN is kept in the activity log or the database in readable form.
      const dump = JSON.stringify(t.app.db.prepare('SELECT * FROM platform_activity').all()) + JSON.stringify(t.app.db.prepare('SELECT * FROM members').all());
      expect(dump).not.toContain(TEST_PIN);
    } finally {
      await t.close();
    }
  });
});

/* ─────────────────────── Households set up under older rules ─────────────────────── */

describe('existing households: PIN update on the next visit', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('a 4-digit parent PIN must be confirmed, then replaced, before parent features; nothing is lost', async () => {
    const list = await t.api('POST', '/api/lists', { name: 'Holiday', type: 'todo' });
    expect(list.status).toBe(200);
    // Saved under the old rules (4 digits were allowed).
    t.app.db.prepare(`UPDATE members SET pin_hash = ?, pin_status = 'legacy' WHERE id = ?`).run(hashPin('4826'), t.admin.id);
    const parent = new Browser(t.app, t.cookie);

    const status = await parent.status();
    expect(status.body.session!.pinUpdate).toBe('confirm');
    // Reading the household still works; changes and parent features wait.
    expect((await parent.send('GET', '/api/lists')).status).toBe(200);
    for (const [method, url, body] of [
      ['POST', '/api/lists', { name: 'x', type: 'todo' }],
      ['GET', '/api/security/devices', undefined],
      ['POST', '/api/auth/invites', { parentPin: '4826' }],
      ['GET', '/api/auth/devices', undefined],
    ] as const) {
      const res = await parent.send(method, url, body);
      expect(res.status, url).toBe(403);
      expect(res.body.error, url).toBe('pin_update_required');
    }

    // The current PIN is checked against its stored hash; a wrong one is refused.
    expect((await parent.send('POST', '/api/auth/pin-upgrade', { currentPin: '9999' })).status).toBe(401);
    const confirm = await parent.send('POST', '/api/auth/pin-upgrade', { currentPin: '4826' });
    expect(confirm.status).toBe(409);
    expect(confirm.body.error).toBe('new_pin_needed');
    expect((await parent.status()).body.session!.pinUpdate).toBe('change');
    expect((await parent.send('POST', '/api/auth/pin-upgrade', { currentPin: '4826', newPin: '123456' })).body.error).toBe('weak_pin');
    const changed = await parent.send('POST', '/api/auth/pin-upgrade', { currentPin: '4826', newPin: '739104' });
    expect(changed.body).toEqual({ ok: true, changed: true });

    expect((await parent.status()).body.session!.pinUpdate).toBeUndefined();
    expect((await parent.send('POST', '/api/lists', { name: 'Shopping 2', type: 'todo' })).status).toBe(200);
    const lists = (await parent.send<{ id: string; name: string }[]>('GET', '/api/lists')).body;
    expect(lists.some((l) => l.id === list.body.id && l.name === 'Holiday')).toBe(true);
    // Still signed in on the same device; the new PIN works for the next sign-in.
    expect((await new Browser(t.app, t.deviceCookie).send('POST', '/api/auth/login', { memberId: t.admin.id, pin: '739104' })).status).toBe(200);
  });

  it('until the PIN is confirmed, what everyone may read leaves out what is for grown-ups only', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    expect((await t.api('POST', '/api/trips/documents', { memberId: sam.member.id, type: 'passport', expiryDate: '2034-01-01' })).status).toBe(200);
    expect((await t.api('POST', '/api/money/payments', { name: 'Broadband', amount: 32, frequency: 'yearly', nextDate: '2030-01-05' })).status).toBe(200);
    const parent = new Browser(t.app, t.cookie);
    const documents = async () => (await parent.send<{ memberId: string }[]>('GET', '/api/trips/documents')).body.length;
    const found = async () => JSON.stringify((await parent.send('GET', '/api/search?q=Broadband')).body).includes('/money');
    const agenda = async () => JSON.stringify((await parent.send('GET', '/api/agenda?from=2030-01-01&to=2030-01-31')).body).includes('Broadband');
    expect([await documents(), await found(), await agenda()]).toEqual([1, true, true]);

    t.app.db.prepare(`UPDATE members SET pin_status = 'legacy' WHERE id = ?`).run(t.admin.id);
    expect([await documents(), await found(), await agenda()]).toEqual([0, false, false]);
    // The session itself is still the admin's, and the settings are as ever.
    expect((await parent.status()).body.session).toMatchObject({ role: 'admin', pinUpdate: 'confirm' });
    expect((await parent.send('GET', '/api/settings')).status).toBe(200);

    expect((await parent.send('POST', '/api/auth/pin-upgrade', { currentPin: TEST_PIN })).status).toBe(200);
    expect([await documents(), await found(), await agenda()]).toEqual([1, true, true]);
  });

  it('a grown-up with no PIN at all reads nothing for grown-ups only', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    expect((await t.api('POST', '/api/trips/documents', { memberId: sam.member.id, type: 'passport', expiryDate: '2034-01-01' })).status).toBe(200);
    t.app.db.prepare('UPDATE members SET pin_hash = NULL WHERE id = ?').run(t.admin.id);
    const parent = new Browser(t.app, t.cookie);
    for (const url of ['/api/money/summary', '/api/auth/display-links']) expect((await parent.send('GET', url)).body.error, url).toBe('pin_required');
    expect((await parent.send<unknown[]>('GET', '/api/trips/documents')).body).toEqual([]);
    expect((await parent.send('PATCH', `/api/members/${t.admin.id}`, { pin: '739104' })).status).toBe(200);
    expect((await parent.send<unknown[]>('GET', '/api/trips/documents')).body).toHaveLength(1);
    expect((await parent.send('GET', '/api/money/summary')).status).toBe(200);
  });

  it('an old PIN that already meets the rules only needs confirming once', async () => {
    t.app.db.prepare(`UPDATE members SET pin_status = 'legacy' WHERE id = ?`).run(t.admin.id);
    const parent = new Browser(t.app, t.cookie);
    expect((await parent.status()).body.session!.pinUpdate).toBe('confirm');
    expect((await parent.send('POST', '/api/auth/pin-upgrade', { currentPin: TEST_PIN })).body).toEqual({ ok: true, changed: false });
    expect((await parent.status()).body.session!.pinUpdate).toBeUndefined();
    expect((await parent.send('GET', '/api/security/devices')).status).toBe(200);
  });

  it('signing in with a strong old PIN counts as confirming it', async () => {
    t.app.db.prepare(`UPDATE members SET pin_status = 'legacy' WHERE id = ?`).run(t.admin.id);
    const login = await new Browser(t.app, t.deviceCookie).send('POST', '/api/auth/login', { memberId: t.admin.id, pin: TEST_PIN });
    expect(login.body.pinUpdate).toBeUndefined();
    expect((t.app.db.prepare('SELECT pin_status FROM members WHERE id = ?').get(t.admin.id) as { pin_status: string }).pin_status).toBe('ok');
  });

  it('a grown-up with no PIN at all must set one before anything changes', async () => {
    t.app.db.prepare('UPDATE members SET pin_hash = NULL WHERE id = ?').run(t.admin.id);
    const parent = new Browser(t.app, t.cookie);
    expect((await parent.status()).body.session!.mustSetPin).toBe(true);
    expect((await parent.send('POST', '/api/lists', { name: 'x', type: 'todo' })).body.error).toBe('pin_required');
    expect((await parent.send('PATCH', `/api/members/${t.admin.id}`, { pin: '000000' })).body.error).toBe('weak_pin');
    expect((await parent.send('PATCH', `/api/members/${t.admin.id}`, { pin: '739104' })).status).toBe(200);
    expect((await parent.send('POST', '/api/lists', { name: 'x', type: 'todo' })).status).toBe(200);
  });

  it('the database update keeps the data and every live sign-in, but trusts only admins’ own browsers, for now', () => {
    const db = new Database(':memory:');
    try {
      for (const m of authMigrations.filter((m) => m.id === 'core-auth-001' || m.id === 'core-auth-002-devices')) db.exec(m.sql);
      const member = db.prepare(`INSERT INTO members (id, name, role, color, avatar, pin_hash, created_at) VALUES (?, ?, ?, '#000', '', ?, '2026-01-01')`);
      member.run('m1', 'Alex', 'admin', hashPin('4826'));
      member.run('m2', 'Sam', 'adult', hashPin('739104'));
      member.run('m3', 'Maya', 'child', null);
      db.prepare(`INSERT INTO display_links (id, name, key_hash, created_at) VALUES ('d1', 'Kitchen', 'k', '2026-01-01')`).run();
      const session = db.prepare(`INSERT INTO sessions (id, token_hash, role, member_id, display_link_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, '2026-01-01', '2026-01-02', ?)`);
      const later = new Date(Date.now() + 30 * 86_400_000).toISOString();
      session.run('s1', 'h1', 'admin', 'm1', null, later);
      session.run('s2', 'h2', 'display', null, 'd1', later);
      session.run('s3', 'h3', 'adult', 'm2', null, later);
      session.run('s4', 'h4', 'child', 'm3', null, later);
      session.run('s5', 'h5', 'admin', 'm1', null, '2025-01-01T00:00:00.000Z'); // ran out long ago
      db.exec(authMigrations.find((m) => m.id === 'core-auth-003-trusted-devices')!.sql);
      const devices = db.prepare('SELECT id, kind, status, requested_by, requested_via, token_hash, decided_at, display_link_id, name, expires_at FROM devices ORDER BY id').all() as Record<string, unknown>[];
      expect(devices.map(({ expires_at: _e, ...d }) => d)).toEqual([
        // The admin's own browser: kept, but only for them, until they confirm their PIN on it.
        { id: 'mig-s1', kind: 'member', status: 'approved', requested_by: 'm1', requested_via: 'migrated', token_hash: null, decided_at: null, display_link_id: null, name: '' },
        // Everyone else's, wall displays included: an admin approves them.
        { id: 'mig-s2', kind: 'display', status: 'pending', requested_by: null, requested_via: 'migrated', token_hash: null, decided_at: null, display_link_id: 'd1', name: 'Kitchen' },
        { id: 'mig-s3', kind: 'member', status: 'pending', requested_by: 'm2', requested_via: 'migrated', token_hash: null, decided_at: null, display_link_id: null, name: '' },
        { id: 'mig-s4', kind: 'member', status: 'pending', requested_by: 'm3', requested_via: 'migrated', token_hash: null, decided_at: null, display_link_id: null, name: '' },
      ]);
      // None of it lasts for ever: thirty days to confirm or approve.
      for (const d of devices) {
        const days = (Date.parse(String(d.expires_at)) - Date.now()) / 86_400_000;
        expect(days, String(d.id)).toBeGreaterThan(29.9);
        expect(days, String(d.id)).toBeLessThan(30.1);
      }
      expect(db.prepare('SELECT id, device_id FROM sessions ORDER BY id').all()).toEqual([
        { id: 's1', device_id: 'mig-s1' },
        { id: 's2', device_id: 'mig-s2' },
        { id: 's3', device_id: 'mig-s3' },
        { id: 's4', device_id: 'mig-s4' },
        { id: 's5', device_id: null },
      ]);
      // Every member and PIN is untouched; PINs are marked for checking at the next visit.
      expect(db.prepare('SELECT id, name, pin_status FROM members ORDER BY id').all()).toEqual([
        { id: 'm1', name: 'Alex', pin_status: 'legacy' },
        { id: 'm2', name: 'Sam', pin_status: 'legacy' },
        { id: 'm3', name: 'Maya', pin_status: 'legacy' },
      ]);
    } finally {
      db.close();
    }
  });

  /** Make `member`'s sessions look as the update leaves them, on a device from before trusted devices. */
  const fromBefore = (memberId: string, status: 'approved' | 'pending', id = 'mig-x', days = 30) => {
    const expires = new Date(Date.now() + days * 86_400_000).toISOString();
    t.app.db
      .prepare(`INSERT INTO devices (id, kind, status, requested_by, requested_via, requested_at, approved_at, expires_at) VALUES (?, 'member', ?, ?, 'migrated', '2026-01-01', ?, ?)`)
      .run(id, status, memberId, status === 'approved' ? '2026-01-01' : null, expires);
    t.app.db.prepare(`UPDATE sessions SET device_id = ? WHERE member_id = ?`).run(id, memberId);
  };
  const sessionOnly = (cookie: string) => cookie.split('; ').filter((p) => p.startsWith('homewick_session=')).join('; ');

  it('an admin’s browser from before is kept only once they confirm their PIN on it; a copy elsewhere never works', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'admin' });
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    fromBefore(jo.member.id, 'approved');
    const laptop = new Browser(t.app, sessionOnly(jo.cookie));

    // Still signed in, but nothing at all until the PIN is confirmed, even with a PIN that meets today's rules.
    const status = await laptop.status();
    expect(laptop.jar).toContain('homewick_device=');
    expect(status.body.session).toMatchObject({ member: { id: jo.member.id }, pinUpdate: 'confirm' });
    for (const url of ['/api/lists', '/api/members', '/api/security/devices', '/api/calendar/export', '/api/settings', '/api/stream', '/api/notifications']) {
      expect((await laptop.send('GET', url)).body.error, url).toBe('pin_update_required');
    }
    for (const [method, url] of [['POST', '/api/lists'], ['POST', '/api/security/devices/pair'], ['POST', '/api/members']] as const) {
      expect((await laptop.send(method, url, { parentPin: TEST_PIN })).body.error, url).toBe('pin_update_required');
    }
    expect((await laptop.send('GET', '/api/geocode?q=London')).status).toBe(401);
    // What it shows before then is the least needed to confirm: the household's name and its admins, nobody else.
    expect(status.body.members.map((m: { name: string }) => m.name).sort()).toEqual([t.admin.name, 'Jo'].sort());
    // A copy of the session on another browser is refused.
    expect((await new Browser(t.app, sessionOnly(jo.cookie)).send('GET', '/api/lists')).status).toBe(401);
    // Nobody else may sign in on it in the meantime.
    expect((await new Browser(t.app, laptop.jar.split('; ').filter((p) => p.startsWith('homewick_device=')).join('; ')).send('POST', '/api/auth/login', { memberId: sam.member.id, pin: TEST_PIN })).body.error).toBe(
      'device_not_trusted',
    );

    expect((await laptop.send('POST', '/api/auth/pin-upgrade', { currentPin: '739104' })).status).toBe(401);
    expect((await laptop.send('POST', '/api/auth/pin-upgrade', { currentPin: TEST_PIN })).body).toEqual({ ok: true, changed: false });
    expect((await laptop.status()).body.session!.pinUpdate).toBeUndefined();
    expect((await laptop.send('GET', '/api/lists')).status).toBe(200);
    expect((await laptop.status()).body.members.map((m: { name: string }) => m.name)).toContain('Sam');
    const row = t.app.db.prepare(`SELECT status, decided_by, expires_at FROM devices WHERE id = 'mig-x'`).get();
    expect(row).toEqual({ status: 'approved', decided_by: jo.member.id, expires_at: null });
  });

  it('signing in on it with an admin PIN confirms it too', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'admin' });
    fromBefore(jo.member.id, 'approved');
    const laptop = new Browser(t.app, sessionOnly(jo.cookie));
    await laptop.status();
    await laptop.send('POST', '/api/auth/logout');
    expect((await laptop.send('POST', '/api/auth/login', { memberId: jo.member.id, pin: '739104' })).status).toBe(401);
    const login = await laptop.send('POST', '/api/auth/login', { memberId: jo.member.id, pin: TEST_PIN });
    expect(login.status).toBe(200);
    expect(login.body.pinUpdate).toBeUndefined();
    expect((await laptop.send('GET', '/api/lists')).status).toBe(200);
  });

  it('an admin with no PIN cannot use their browser from before: it cannot set a PIN and then confirm itself', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'admin' });
    t.app.db.prepare(`UPDATE members SET pin_hash = NULL WHERE id = ?`).run(jo.member.id);
    fromBefore(jo.member.id, 'approved');
    const laptop = new Browser(t.app, sessionOnly(jo.cookie));
    expect((await laptop.send('GET', '/api/lists')).status).toBe(401);
    expect((await laptop.send('PATCH', `/api/members/${jo.member.id}`, { pin: '739104' })).status).toBe(401);
    expect((await laptop.send('POST', '/api/auth/pin-upgrade', { currentPin: '739104' })).status).toBe(401);
    expect(t.app.db.prepare(`SELECT pin_hash, (SELECT decided_at FROM devices WHERE id = 'mig-x') AS decided FROM members WHERE id = ?`).get(jo.member.id)).toEqual({ pin_hash: null, decided: null });
    // Its session is gone, and nobody can sign in there without a PIN.
    expect(t.app.db.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE member_id = ?`).get(jo.member.id)).toEqual({ n: 0 });
    const device = laptop.jar.split('; ').filter((p) => p.startsWith('homewick_device=')).join('; ');
    if (device) expect((await new Browser(t.app, device).send('POST', '/api/auth/login', { memberId: jo.member.id })).body.error).toBe('device_not_trusted');
  });

  it('anyone else’s browser from before is signed out and waits for an admin; approved, it carries on', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const kit = await t.addMember({ name: 'Kit', role: 'adult' });
    fromBefore(sam.member.id, 'pending');
    const phone = new Browser(t.app, sessionOnly(sam.cookie), PHONE);

    expect((await phone.send('GET', '/api/members')).status).toBe(401);
    expect(phone.jar).not.toContain('homewick_session=');
    expect(phone.jar).toContain('homewick_device_request=');
    const waiting = await phone.status();
    expect(waiting.body).toMatchObject({ householdName: '', members: [], device: { status: 'pending', via: 'migrated' } });

    // The admins are told, and see it with who it was for.
    await new Promise((r) => setTimeout(r, 20));
    expect((await t.api<{ kind: string }[]>('GET', '/api/notifications')).body.some((n) => n.kind === 'security')).toBe(true);
    const req = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests.find((r) => r.id === 'mig-x')!;
    expect(req).toMatchObject({ via: 'migrated', requestedBy: { name: 'Sam' }, status: 'pending' });

    // Only an admin can approve it: another grown-up cannot, even with the admin's PIN.
    expect((await new Browser(t.app, kit.cookie).send('POST', '/api/security/devices/mig-x/approve', { parentPin: TEST_PIN })).status).toBe(403);
    expect((await t.api('POST', '/api/security/devices/mig-x/approve', { parentPin: TEST_PIN })).status).toBe(200);
    expect((await phone.status()).body.device.status).toBe('approved');
    expect(phone.jar).toContain('homewick_device=');
    expect((await phone.send('POST', '/api/auth/login', { memberId: sam.member.id, pin: TEST_PIN })).status).toBe(200);
  });

  it('approved before the browser is next opened, it simply stays signed in', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    fromBefore(sam.member.id, 'pending');
    expect((await t.api('POST', '/api/security/devices/mig-x/approve', { parentPin: TEST_PIN })).status).toBe(200);
    const phone = new Browser(t.app, sessionOnly(sam.cookie), PHONE);
    expect((await phone.send('GET', '/api/members')).status).toBe(200);
    expect(phone.jar).toContain('homewick_device=');
  });

  it('a wall display from before waits for an admin, then shows the dashboard again', async () => {
    const link = await t.api<{ id: string }>('POST', '/api/auth/display-links', { name: 'Kitchen' });
    const expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
    t.app.db
      .prepare(`INSERT INTO devices (id, kind, name, status, requested_via, requested_at, expires_at, display_link_id) VALUES ('mig-d', 'display', 'Kitchen', 'pending', 'migrated', '2026-01-01', ?, ?)`)
      .run(expires, link.body.id);
    const token = 'old-display-session-token';
    t.app.db
      .prepare(`INSERT INTO sessions (id, token_hash, role, member_id, display_link_id, device_id, created_at, last_seen_at, expires_at) VALUES ('sd', ?, 'display', NULL, ?, 'mig-d', ?, ?, ?)`)
      .run(crypto.createHash('sha256').update(token).digest('hex'), link.body.id, new Date().toISOString(), new Date().toISOString(), expires);
    const screen = new Browser(t.app, `homewick_session=${token}`);
    expect((await screen.status()).body.device).toMatchObject({ status: 'pending', kind: 'display', via: 'migrated' });
    expect((await t.api('POST', '/api/security/devices/mig-d/approve', { parentPin: TEST_PIN })).status).toBe(200);
    const after = await screen.status();
    expect(after.body.device.status).toBe('approved');
    expect(after.body.session?.role).toBe('display');
    expect((await screen.send('GET', '/api/auth/display')).status).toBe(200);
  });

  it('what is not confirmed or approved within the transition stops being trusted', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'admin' });
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    fromBefore(jo.member.id, 'approved', 'mig-jo', -1);
    fromBefore(sam.member.id, 'pending', 'mig-sam', -1);
    expect((await new Browser(t.app, sessionOnly(jo.cookie)).send('GET', '/api/lists')).status).toBe(401);
    expect((await new Browser(t.app, sessionOnly(sam.cookie)).send('GET', '/api/lists')).status).toBe(401);
    await t.api('GET', '/api/security/devices');
    expect(t.app.db.prepare(`SELECT id, status FROM devices WHERE id LIKE 'mig-%' ORDER BY id`).all()).toEqual([
      { id: 'mig-jo', status: 'expired' },
      { id: 'mig-sam', status: 'expired' },
    ]);
    // A confirmed one is not affected by the date.
    const lee = await t.addMember({ name: 'Lee', role: 'admin' });
    fromBefore(lee.member.id, 'approved', 'mig-jo2', 1);
    const laptop = new Browser(t.app, sessionOnly(lee.cookie));
    await laptop.send('POST', '/api/auth/pin-upgrade', { currentPin: TEST_PIN });
    t.app.db.prepare(`UPDATE devices SET expires_at = ? WHERE id = 'mig-jo2'`).run(new Date(Date.now() - 1000).toISOString());
    await t.api('GET', '/api/security/devices');
    expect((await laptop.send('GET', '/api/lists')).status).toBe(200);
  });

  it('browsers waiting from before do not crowd out new requests', async () => {
    for (let i = 0; i < 35; i++) {
      t.app.db.prepare(`INSERT INTO devices (id, kind, status, requested_via, requested_at, expires_at) VALUES (?, 'member', 'pending', 'migrated', '2026-01-01', ?)`).run(`mig-${i}`, new Date(Date.now() + 86_400_000).toISOString());
    }
    expect((await new Browser(t.app).send('POST', '/api/auth/device/request', { via: 'code' })).status).toBe(200);
  });
});

/* ─────────────────────────── Devices nobody has approved ─────────────────────────── */

describe('a device the household has not approved', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
    await t.addMember({ name: 'Maya', role: 'child', birthday: '2015-06-01' });
  });
  afterEach(() => t.close());

  it('learns nothing about the household: no name, people, look or data', async () => {
    const stranger = new Browser(t.app, '', PHONE);
    const status = await stranger.status();
    expect(status.body).toMatchObject({ setupComplete: true, householdName: '', members: [], session: null, device: { status: 'none' } });
    expect(status.body.appearance).toBeUndefined();
    expect(JSON.stringify(status.body)).not.toMatch(/Test Family|Alex|Maya|Bristol/);
    for (const url of ['/api/members', '/api/settings', '/api/lists', '/api/notifications', '/api/geocode?q=Bristol', '/api/activity']) {
      expect((await stranger.send('GET', url)).status, url).toBe(401);
    }
    // It cannot set the household up again or sign anyone in.
    expect((await stranger.send('POST', '/api/auth/setup', { householdName: 'Mine', member: { name: 'Eve', pin: '739104' } })).status).toBe(409);
    const login = await stranger.send('POST', '/api/auth/login', { memberId: t.admin.id, pin: TEST_PIN });
    expect(login.status).toBe(403);
    expect(login.body.error).toBe('device_not_trusted');
  });

  it('a session cookie copied from a trusted device does not work on it', async () => {
    const sessionOnly = t.cookie.split('; ').filter((p) => p.startsWith('homewick_session=')).join('; ');
    expect((await new Browser(t.app, sessionOnly).send('GET', '/api/members')).status).toBe(401);
    // A made-up device cookie is no better.
    expect((await new Browser(t.app, `${sessionOnly}; homewick_device=made-up`).send('GET', '/api/members')).status).toBe(401);
  });

  it('asking with a name and PIN: the same answer for an unknown name and a wrong PIN', async () => {
    const stranger = new Browser(t.app, '', PHONE);
    const unknown = await stranger.send('POST', '/api/auth/device/request', { via: 'sign-in', name: 'Nobody', pin: TEST_PIN });
    const wrong = await stranger.send('POST', '/api/auth/device/request', { via: 'sign-in', name: 'Alex', pin: '739104' });
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
    expect(count(t.app, `SELECT COUNT(*) AS n FROM devices WHERE status = 'pending'`)).toBe(0);
  });

  it('guessing from an unapproved device is locked out, without locking the parent out of their own devices', async () => {
    const from = { ...PHONE, 'x-forwarded-for': '203.0.113.7' };
    const stranger = new Browser(t.app, '', from);
    for (let i = 0; i < 5; i++) expect((await stranger.send('POST', '/api/auth/device/request', { via: 'sign-in', name: 'Alex', pin: `73910${i}` })).status).toBe(401);
    const locked = await stranger.send('POST', '/api/auth/device/request', { via: 'sign-in', name: 'Alex', pin: TEST_PIN });
    expect(locked.status).toBe(429);
    // Alex still signs in on the family computer, and can still confirm security changes.
    expect((await new Browser(t.app, t.deviceCookie).send('POST', '/api/auth/login', { memberId: t.admin.id, pin: TEST_PIN })).status).toBe(200);
    expect((await t.api('POST', '/api/auth/invites', { parentPin: TEST_PIN })).status).toBe(200);
    // Guessing Alex from a new address does not get round it: Alex is paused for unapproved devices, with the same answer as a wrong PIN.
    const elsewhere = new Browser(t.app, '', { ...PHONE, 'x-forwarded-for': '198.51.100.20' });
    expect((await elsewhere.send('POST', '/api/auth/device/request', { via: 'sign-in', name: 'Alex', pin: TEST_PIN })).body.error).toBe('not_recognised');
    expect(count(t.app, `SELECT COUNT(*) AS n FROM devices WHERE status = 'pending'`)).toBe(0);
  });
});

/* ─────────────────────────── Approving and rejecting ─────────────────────────── */

describe('trusted-device approval', () => {
  let t: TestApp;
  let kid: { member: Member; cookie: string };
  let sam: { member: Member; cookie: string };
  beforeEach(async () => {
    t = await createTestApp();
    kid = await t.addMember({ name: 'Maya', role: 'child', pin: '2468' });
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
  });
  afterEach(() => t.close());

  const ask = async (name = 'Sam', pin = TEST_PIN) => {
    const phone = new Browser(t.app, '', PHONE);
    const res = await phone.send('POST', '/api/auth/device/request', { via: 'sign-in', name, pin });
    expect(res.status).toBe(200);
    const id = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests.find((r) => r.requestedBy?.name === name)!.id;
    return { phone, id };
  };

  it('a parent approves with their PIN; only then may the device sign in', async () => {
    const { phone, id } = await ask();
    const pending = await phone.status();
    expect(pending.body.device).toMatchObject({ status: 'pending', via: 'sign-in' });
    expect(pending.body.members).toEqual([]);
    expect((await phone.send('POST', '/api/auth/login', { memberId: sam.member.id, pin: TEST_PIN })).status).toBe(403);

    // The parents are told, with what is asking, who for and when.
    const view = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests.find((r) => r.id === id)!;
    expect(view).toMatchObject({ kind: 'member', type: 'phone', device: 'Chrome on Android', requestedBy: { id: sam.member.id, name: 'Sam' }, status: 'pending' });
    expect(Date.parse(view.requestedAt)).toBeGreaterThan(Date.now() - 60_000);
    await new Promise((r) => setTimeout(r, 20));
    const note = (await t.api<{ kind: string; url: string; title: string }[]>('GET', '/api/notifications')).body.find((n) => n.kind === 'security');
    expect(note).toMatchObject({ url: '/settings/devices', title: 'A new device is asking to join' });

    expect((await t.api('POST', `/api/security/devices/${id}/approve`, {})).status).toBe(400);
    expect((await t.api('POST', `/api/security/devices/${id}/approve`, { parentPin: '739104' })).status).toBe(401);
    expect((await t.api('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN, name: 'Sam’s phone' })).status).toBe(200);
    // Answered once only.
    expect((await t.api('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN })).status).toBe(409);
    expect((await t.api('POST', `/api/security/devices/${id}/reject`, { parentPin: TEST_PIN })).status).toBe(409);

    // The phone collects its credential on its next check, once.
    const requestCookie = phone.jar;
    const approved = await phone.status();
    expect(approved.body.device.status).toBe('approved');
    expect(phone.jar).toContain('homewick_device=');
    expect(phone.jar).not.toContain('homewick_device_request=');
    expect((await new Browser(t.app, requestCookie).status()).body.device.status).toBe('none');
    expect(approved.body.members.map((m) => m.name).sort()).toEqual(['Alex', 'Maya', 'Sam']);
    expect((await phone.send('POST', '/api/auth/login', { memberId: sam.member.id, pin: TEST_PIN })).status).toBe(200);
    // Approval gives the device no parent powers.
    expect((await phone.send('GET', '/api/security/devices')).status).toBe(403);

    const listed = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.devices.find((d) => d.id === id)!;
    expect(listed).toMatchObject({ name: 'Sam’s phone', status: 'approved', decidedBy: { id: t.admin.id, name: 'Alex' }, signedIn: [{ id: sam.member.id, name: 'Sam' }] });
    expect(JSON.stringify(listed)).not.toMatch(/token|hash/i);
  });

  it('a rejected device is told once and stays out', async () => {
    const { phone, id } = await ask();
    expect((await t.api('POST', `/api/security/devices/${id}/reject`, { parentPin: TEST_PIN })).status).toBe(200);
    expect((await phone.status()).body.device.status).toBe('rejected');
    expect((await phone.status()).body.device.status).toBe('none');
    expect((await phone.send('POST', '/api/auth/login', { memberId: sam.member.id, pin: TEST_PIN })).status).toBe(403);
    expect((await t.api('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN })).status).toBe(409);
  });

  it('requests run out, and an expired request cannot be approved', async () => {
    const { phone, id } = await ask();
    t.app.db.prepare('UPDATE devices SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
    expect((await t.api('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN })).status).toBe(409);
    expect((await phone.status()).body.device.status).toBe('expired');
    expect((await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests).toHaveLength(0);
  });

  it('two parents answering at the same moment: exactly one wins', async () => {
    const second = await t.addMember({ name: 'Jo', role: 'admin' });
    const { phone, id } = await ask();
    const jo = new Browser(t.app, second.cookie);
    const results = await Promise.all([
      t.api('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN }),
      jo.send('POST', `/api/security/devices/${id}/reject`, { parentPin: TEST_PIN }),
      t.api('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(['approved', 'rejected']).toContain((await phone.status()).body.device.status);
  });

  it('a child cannot approve, pair, reject or revoke devices, even their own', async () => {
    const { id } = await ask('Maya', '2468');
    const child = new Browser(t.app, kid.cookie);
    for (const [method, url, body] of [
      ['GET', '/api/security/devices', undefined],
      ['POST', `/api/security/devices/${id}/approve`, { parentPin: '2468' }],
      ['POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN }],
      ['POST', `/api/security/devices/${id}/reject`, { parentPin: TEST_PIN }],
      ['POST', '/api/security/devices/pair', { code: 'ABCD-EFGH', parentPin: TEST_PIN, kind: 'member' }],
      ['POST', '/api/security/devices/revoke-others', { parentPin: TEST_PIN }],
    ] as const) {
      expect((await child.send(method, url, body)).status, url).toBe(403);
    }
    // Nor by pretending to be a parent: picking Alex without the PIN, or sending a made-up role.
    expect((await child.send('POST', '/api/auth/login', { memberId: t.admin.id })).status).toBe(401);
    expect((await child.send('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN, role: 'admin' }, { 'x-hearth-role': 'admin' })).status).toBe(403);
    expect((await child.send('PATCH', `/api/members/${kid.member.id}`, { role: 'admin' })).status).toBe(403);
    expect(count(t.app, 'SELECT COUNT(*) AS n FROM devices WHERE id = ? AND status = ?', id, 'pending')).toBe(1);
  });

  it('a grown-up who is not an admin cannot approve or manage devices, until an admin makes them one', async () => {
    const { id } = await ask('Maya', '2468');
    const other = (await t.newDevice()).deviceId;
    const adult = new Browser(t.app, sam.cookie);
    for (const [method, url, body] of [
      ['GET', '/api/security/devices', undefined],
      ['POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN }],
      ['POST', `/api/security/devices/${id}/reject`, { parentPin: TEST_PIN }],
      ['POST', '/api/security/devices/pair', { code: 'ABCD-EFGH', parentPin: TEST_PIN, kind: 'member' }],
      ['PATCH', `/api/security/devices/${other}`, { name: 'Mine now' }],
      ['POST', `/api/security/devices/${other}/revoke`, { parentPin: TEST_PIN }],
      ['POST', '/api/security/devices/revoke-others', { parentPin: TEST_PIN }],
    ] as const) {
      expect((await adult.send(method, url, body)).status, `${method} ${url}`).toBe(403);
    }
    // Nor can they make themselves an admin; an admin can, with their own PIN.
    expect((await adult.send('PATCH', `/api/members/${sam.member.id}`, { role: 'admin', parentPin: TEST_PIN })).status).toBe(403);
    expect((await t.api('PATCH', `/api/members/${sam.member.id}`, { role: 'admin' })).body.error).toBe('parent_pin_required');
    expect((await t.api('PATCH', `/api/members/${sam.member.id}`, { role: 'admin', parentPin: TEST_PIN })).status).toBe(200);
    // Promoted: the same session may now approve, with Sam's own PIN.
    expect((await adult.send('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN })).status).toBe(200);
    // Back to a grown-up: at once, no more.
    expect((await t.api('PATCH', `/api/members/${sam.member.id}`, { role: 'adult', parentPin: TEST_PIN })).status).toBe(200);
    expect((await adult.send('GET', '/api/security/devices')).status).toBe(403);
  });

  it('a child on a device nobody has approved is blocked', async () => {
    const tablet = new Browser(t.app, '', PHONE);
    const res = await tablet.send('POST', '/api/auth/login', { memberId: kid.member.id, pin: '2468' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('device_not_trusted');
  });
});

/* ─────────────────────────── Pairing with a code ─────────────────────────── */

describe('pairing a phone or a wall display with a code', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('codes are 8 unambiguous characters', () => {
    for (let i = 0; i < 200; i++) expect(newPairCode()).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(normaliseCode('abcd efgh')).toBe('ABCDEFGH');
  });

  it('the new device shows a code; a parent types it in with their PIN; the code works once', async () => {
    const phone = new Browser(t.app, '', PHONE);
    const asked = await phone.send('POST', '/api/auth/device/request', { via: 'code' });
    const code: string = asked.body.pairCode;
    expect(asked.body.device).toMatchObject({ status: 'pending', via: 'code' });
    // Not listed for anyone to approve with a click: only whoever holds the device knows the code.
    expect((await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests).toHaveLength(0);
    const id = (t.app.db.prepare(`SELECT id FROM devices WHERE status = 'pending'`).get() as { id: string }).id;
    expect((await t.api('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN })).body.error).toBe('use_code');

    expect((await t.api('POST', '/api/security/devices/pair', { code, kind: 'member', parentPin: '739104' })).status).toBe(401);
    const paired = await t.api('POST', '/api/security/devices/pair', { code: code.toLowerCase().replace('-', ' '), kind: 'member', parentPin: TEST_PIN, name: 'Hall iPad' });
    expect(paired.status).toBe(200);
    expect((await t.api('POST', '/api/security/devices/pair', { code, kind: 'member', parentPin: TEST_PIN })).status).toBe(404);
    expect((await phone.status()).body.device.status).toBe('approved');
  });

  it('a code runs out after ten minutes', async () => {
    const phone = new Browser(t.app, '', PHONE);
    const code: string = (await phone.send('POST', '/api/auth/device/request', { via: 'code' })).body.pairCode;
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10 * 60_000 + 1000 });
    try {
      expect((await t.api('POST', '/api/security/devices/pair', { code, kind: 'member', parentPin: TEST_PIN })).status).toBe(404);
      expect((await phone.status()).body.device.status).toBe('expired');
    } finally {
      vi.useRealTimers();
    }
  });

  it('guessing codes is stopped after five wrong ones', async () => {
    for (let i = 0; i < 5; i++) expect((await t.api('POST', '/api/security/devices/pair', { code: `AAAA-AAA${i + 2}`, kind: 'member', parentPin: TEST_PIN })).status).toBe(404);
    expect((await t.api('POST', '/api/security/devices/pair', { code: 'AAAA-AAAA', kind: 'member', parentPin: TEST_PIN })).status).toBe(429);
  });

  it('asking for codes is rate-limited', async () => {
    const from = { 'x-forwarded-for': '203.0.113.50' };
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await new Browser(t.app, '', from).send('POST', '/api/auth/device/request', { via: 'code' })).status;
    expect(last).toBe(429);
  });

  it('a wall display gets a dashboard-only credential: no sign-in, no admin, no private settings', async () => {
    await t.api('PATCH', '/api/settings', { integrations: { anthropicApiKey: 'sk-secret-123456789' } });
    const display = await t.pairDisplay('Kitchen');
    const wall = new Browser(t.app, display.cookie);
    const status = await wall.status();
    expect(status.body.session).toMatchObject({ role: 'display', member: null, display: { name: 'Kitchen' } });
    expect(status.body.members).toEqual([]);
    expect((await wall.send('GET', '/api/settings')).status).toBe(200);
    expect(JSON.stringify((await wall.send('GET', '/api/settings')).body)).not.toContain('sk-secret');
    for (const [method, url, body] of [
      ['GET', '/api/security/devices', undefined],
      ['POST', '/api/members', { name: 'X', parentPin: TEST_PIN }],
      ['POST', '/api/auth/invites', { parentPin: TEST_PIN }],
      ['PATCH', '/api/settings', { householdName: 'x' }],
      ['POST', '/api/security/devices/revoke-others', { parentPin: TEST_PIN }],
    ] as const) {
      expect((await wall.send(method, url, body)).status, url).toBe(403);
    }
    const login = await wall.send('POST', '/api/auth/login', { memberId: t.admin.id, pin: TEST_PIN });
    expect(login.status).toBe(403);
    expect(login.body.error).toBe('display_device');
    // Its session is restored by the device credential alone (a display has nobody to sign it in).
    const deviceOnly = wall.jar.split('; ').filter((p) => p.startsWith('homewick_device=')).join('; ');
    const restarted = new Browser(t.app, deviceOnly);
    expect((await restarted.status()).body.session?.role).toBe('display');
  });

  it('an old wall display link only asks; it signs nothing in', async () => {
    const link = await t.api('POST', '/api/auth/display-links', { name: 'Old hall' });
    expect(link.body.url).toBe('');
    const key = 'legacy-key-123';
    t.app.db.prepare('UPDATE display_links SET key_hash = ? WHERE id = ?').run(crypto.createHash('sha256').update(key).digest('hex'), link.body.id);
    const wall = new Browser(t.app);
    const res = await wall.send('GET', `/api/auth/display-login?key=${key}`);
    expect(res.status).toBe(302);
    expect(wall.jar).not.toContain('homewick_session=');
    expect((await wall.status()).body.device).toMatchObject({ status: 'pending', via: 'display-link', kind: 'display' });
    const id = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests[0]!.id;
    await t.api('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN });
    const after = await wall.status();
    expect(after.body.session).toMatchObject({ role: 'display', display: { id: link.body.id, name: 'Old hall' } });
  });
});

/* ─────────────────────────── Revoking ─────────────────────────── */

describe('revoking a trusted device', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('takes effect at once, ends its sessions and live streams, and keeps everyone’s data', async () => {
    const kid = await t.addMember({ name: 'Maya', role: 'child' });
    const list = (await t.api('POST', '/api/lists', { name: 'Maya’s', type: 'todo' })).body;
    const phone = await t.newDevice();
    const kidPhone = new Browser(t.app, phone.cookie);
    expect((await kidPhone.send('POST', '/api/auth/login', { memberId: kid.member.id })).status).toBe(200);
    expect((await kidPhone.send('GET', '/api/lists')).status).toBe(200);
    const sessions = (t.app.db.prepare('SELECT id FROM sessions WHERE device_id = ?').all(phone.deviceId) as { id: string }[]).map((s) => s.id);
    const drop = vi.spyOn(t.app.bus, 'drop');

    expect((await t.api('POST', `/api/security/devices/${phone.deviceId}/revoke`, {})).status).toBe(400);
    expect((await t.api('POST', `/api/security/devices/${phone.deviceId}/revoke`, { parentPin: '739104' })).status).toBe(401);
    expect((await t.api('POST', `/api/security/devices/${phone.deviceId}/revoke`, { parentPin: TEST_PIN })).status).toBe(200);

    expect(drop).toHaveBeenCalledWith(sessions);
    expect((await kidPhone.send('GET', '/api/lists')).status).toBe(401);
    expect((await kidPhone.status()).body).toMatchObject({ device: { status: 'none' }, members: [], session: null });
    expect((await kidPhone.send('POST', '/api/auth/login', { memberId: kid.member.id })).status).toBe(403);
    // Maya and her things are still there.
    expect((await t.api<Member[]>('GET', '/api/members')).body.some((m) => m.id === kid.member.id)).toBe(true);
    expect((await t.api<{ id: string }[]>('GET', '/api/lists')).body.some((l) => l.id === list.id)).toBe(true);
    const listed = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.devices.find((d) => d.id === phone.deviceId)!;
    expect(listed).toMatchObject({ status: 'revoked', decidedBy: { name: 'Alex' } });
  });

  it('“sign out all other devices” keeps the one in use; the device in use cannot remove itself', async () => {
    const a = await t.newDevice();
    const b = await t.newDevice();
    const wall = await t.pairDisplay('Hall');
    const current = (t.app.db.prepare(`SELECT id FROM devices WHERE requested_via = 'setup'`).get() as { id: string }).id;
    expect((await t.api('POST', `/api/security/devices/${current}/revoke`, { parentPin: TEST_PIN })).status).toBe(400);
    const res = await t.api('POST', '/api/security/devices/revoke-others', { parentPin: TEST_PIN, includeDisplays: false });
    expect(res.body.revoked).toBe(2);
    expect((await new Browser(t.app, wall.cookie).send('GET', '/api/settings')).status).toBe(200);
    for (const d of [a, b]) expect((await new Browser(t.app, d.cookie).status()).body.device.status).toBe('none');
    expect((await t.api('POST', '/api/security/devices/revoke-others', { parentPin: TEST_PIN })).body.revoked).toBe(1);
    expect((await new Browser(t.app, wall.cookie).send('GET', '/api/settings')).status).toBe(401);
    expect((await t.api('GET', '/api/members')).status).toBe(200);
  });

  it('renaming needs no PIN, never shows a secret, and only works on trusted devices', async () => {
    const a = await t.newDevice();
    const renamed = await t.api('PATCH', `/api/security/devices/${a.deviceId}`, { name: 'Living room tablet' });
    expect(renamed.body.name).toBe('Living room tablet');
    expect(Object.keys(renamed.body)).not.toEqual(expect.arrayContaining(['token_hash']));
    await t.api('POST', `/api/security/devices/${a.deviceId}/revoke`, { parentPin: TEST_PIN });
    expect((await t.api('PATCH', `/api/security/devices/${a.deviceId}`, { name: 'x' })).status).toBe(404);
  });

  it('the activity log shows what happened to devices, to admins only', async () => {
    const a = await t.newDevice();
    await t.api('POST', `/api/security/devices/${a.deviceId}/revoke`, { parentPin: TEST_PIN });
    const rows = t.app.db.prepare(`SELECT action, admin_only FROM platform_activity WHERE module = 'auth' AND record_type = 'device'`).all() as { action: string; admin_only: number }[];
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['device-approved', 'device-joined', 'device-revoked']));
    expect(rows.every((r) => r.admin_only === 1)).toBe(true);
  });
});

/* ─────────────────── People and devices are separate decisions ─────────────────── */

describe('child profiles and device approvals are independent', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('adding a child needs the parent’s PIN and trusts no device; approving a device adds nobody', async () => {
    const devicesBefore = count(t.app, 'SELECT COUNT(*) AS n FROM devices');
    expect((await t.api('POST', '/api/members', { name: 'Finn', role: 'child' })).body.error).toBe('parent_pin_required');
    expect((await t.api('POST', '/api/members', { name: 'Finn', role: 'child', parentPin: '739104' })).status).toBe(401);
    expect((await t.api('POST', '/api/members', { name: 'Finn', role: 'child', parentPin: TEST_PIN })).status).toBe(200);
    expect(count(t.app, 'SELECT COUNT(*) AS n FROM devices')).toBe(devicesBefore);

    const membersBefore = count(t.app, 'SELECT COUNT(*) AS n FROM members');
    await t.newDevice();
    expect(count(t.app, 'SELECT COUNT(*) AS n FROM members')).toBe(membersBefore);
  });

  it('removing a child leaves the devices they used trusted for everyone else', async () => {
    const kid = await t.addMember({ name: 'Maya', role: 'child' });
    const tablet = await t.newDevice();
    const shared = new Browser(t.app, tablet.cookie);
    // A parent has used it too: a device only the person being removed has used is another matter (auth.test.ts).
    await shared.send('POST', '/api/auth/login', { memberId: t.admin.id, pin: TEST_PIN });
    await shared.send('POST', '/api/auth/login', { memberId: kid.member.id });
    expect((await t.api('DELETE', `/api/members/${kid.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect((await shared.send('GET', '/api/lists')).status).toBe(401);
    expect((await shared.status()).body.device.status).toBe('approved');
    expect((await shared.send('POST', '/api/auth/login', { memberId: t.admin.id, pin: TEST_PIN })).status).toBe(200);
  });

  it('a new member joining with an invite on their own phone still needs the device approved', async () => {
    const invite = await t.api('POST', '/api/auth/invites', { parentPin: TEST_PIN });
    const info = await new Browser(t.app).send('GET', `/api/auth/invites/${invite.body.code}`);
    expect(info.body.needsApproval).toBe(true);
    const phone = new Browser(t.app, '', PHONE);
    const joined = await phone.send('POST', '/api/auth/join', { code: invite.body.code, member: { name: 'Gran' }, pin: '739104' });
    expect(joined.status).toBe(200);
    expect(joined.body.session).toBeNull();
    expect(joined.body.device).toMatchObject({ status: 'pending', via: 'invite' });
    expect(phone.jar).not.toContain('homewick_session=');
    const req = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests[0]!;
    expect(req.requestedBy?.name).toBe('Gran');
    await t.api('POST', `/api/security/devices/${req.id}/approve`, { parentPin: TEST_PIN });
    // Once approved, the phone moves on signed in as Gran: she proved who she is with the link and her PIN.
    expect((await phone.status()).body.session?.member?.name).toBe('Gran');
    expect((await phone.send('POST', '/api/auth/login', { memberId: req.requestedBy!.id, pin: '739104' })).status).toBe(200);
  });

  it('a "someone new" invite: the admin chooses the role, the person joining cannot', async () => {
    const grownUp = await t.api('POST', '/api/auth/invites', { role: 'adult', parentPin: TEST_PIN });
    expect(grownUp.body.role).toBe('adult');
    expect((await new Browser(t.app).send('GET', `/api/auth/invites/${grownUp.body.code}`)).body.newRole).toBe('adult');
    const kid = await t.api('POST', '/api/auth/invites', { role: 'child', parentPin: TEST_PIN });
    // The page asks for a grown-up and even an admin: a kid's link still makes a kid.
    const sam = await new Browser(t.app, '', PHONE).send('POST', '/api/auth/join', { code: kid.body.code, member: { name: 'Cousin Sam', role: 'adult' }, pin: '739104' });
    expect(sam.status).toBe(200);
    expect(count(t.app, `SELECT COUNT(*) AS n FROM members WHERE name = 'Cousin Sam' AND role = 'child'`)).toBe(1);
    const gran = await new Browser(t.app, '', PHONE).send('POST', '/api/auth/join', { code: grownUp.body.code, member: { name: 'Gran', role: 'admin' }, pin: '739104' });
    expect(gran.status).toBe(200);
    expect(count(t.app, `SELECT COUNT(*) AS n FROM members WHERE name = 'Gran' AND role = 'adult'`)).toBe(1);
    // The approval box is told who is joining, and as what.
    const requests = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests;
    expect(requests.find((r) => r.requestedBy?.name === 'Cousin Sam')?.joining).toEqual({ role: 'child' });
    expect(requests.find((r) => r.requestedBy?.name === 'Gran')?.joining).toEqual({ role: 'adult' });
  });

  it('an older "someone new" invite with no role saved makes a child, never a grown-up', async () => {
    const invite = await t.api('POST', '/api/auth/invites', { parentPin: TEST_PIN });
    // As an invite made before the role was saved.
    t.app.db.prepare('UPDATE invites SET role = NULL WHERE code = ?').run(storedCode(invite.body.code));
    expect((await new Browser(t.app).send('GET', `/api/auth/invites/${invite.body.code}`)).body.newRole).toBe('child');
    const joined = await new Browser(t.app, '', PHONE).send('POST', '/api/auth/join', { code: invite.body.code, member: { name: 'Sam', role: 'adult' }, pin: '739104' });
    expect(joined.status).toBe(200);
    expect(count(t.app, `SELECT COUNT(*) AS n FROM members WHERE name = 'Sam' AND role = 'child'`)).toBe(1);
  });

  it('turning down a "someone new" join removes the person it made, and signs them out', async () => {
    const invite = await t.api('POST', '/api/auth/invites', { role: 'adult', parentPin: TEST_PIN });
    const phone = new Browser(t.app, '', PHONE);
    await phone.send('POST', '/api/auth/join', { code: invite.body.code, member: { name: 'Cousin Sam' }, pin: '739104' });
    const req = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests[0]!;
    // Meanwhile Sam signs in on the family tablet, which is already trusted.
    const tablet = await t.newDevice();
    const shared = new Browser(t.app, tablet.cookie);
    expect((await shared.send('POST', '/api/auth/login', { memberId: req.requestedBy!.id, pin: '739104' })).status).toBe(200);
    expect((await t.api('POST', `/api/security/devices/${req.id}/reject`, { parentPin: TEST_PIN })).status).toBe(200);
    expect(count(t.app, `SELECT COUNT(*) AS n FROM members WHERE name = 'Cousin Sam'`)).toBe(0);
    expect((await shared.send('GET', '/api/lists')).status).toBe(401);
    expect((await phone.status()).body.device.status).toBe('rejected');
    // Turning down an existing member's new phone removes nobody.
    const kid = await t.addMember({ name: 'Maya', role: 'child' });
    const link = await t.api('POST', '/api/auth/invites', { memberId: kid.member.id, parentPin: TEST_PIN });
    await new Browser(t.app, '', PHONE).send('POST', '/api/auth/join', { code: link.body.code });
    const mayaReq = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests.find((r) => r.requestedBy?.id === kid.member.id)!;
    expect(mayaReq.joining).toBeUndefined();
    expect((await t.api('POST', `/api/security/devices/${mayaReq.id}/reject`, { parentPin: TEST_PIN })).status).toBe(200);
    expect(count(t.app, 'SELECT COUNT(*) AS n FROM members WHERE id = ?', kid.member.id)).toBe(1);
  });

  it('cancelling a "someone new" request and asking again still lets turning it down remove the person', async () => {
    const invite = await t.api('POST', '/api/auth/invites', { role: 'adult', parentPin: TEST_PIN });
    const phone = new Browser(t.app, '', PHONE);
    await phone.send('POST', '/api/auth/join', { code: invite.body.code, member: { name: 'Cousin Sam' }, pin: '739104' });
    expect((await phone.send('DELETE', '/api/auth/device/request')).status).toBe(200);
    expect((await phone.send('POST', '/api/auth/device/request', { via: 'sign-in', name: 'Cousin Sam', pin: '739104' })).status).toBe(200);
    const [req] = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests;
    expect(req!.joining).toEqual({ role: 'adult' });
    expect((await t.api('POST', `/api/security/devices/${req!.id}/reject`, { parentPin: TEST_PIN })).status).toBe(200);
    expect(count(t.app, `SELECT COUNT(*) AS n FROM members WHERE name = 'Cousin Sam'`)).toBe(0);
  });

  it('someone who joined and has since used the family tablet is not removed by turning down their phone', async () => {
    const invite = await t.api('POST', '/api/auth/invites', { role: 'child', parentPin: TEST_PIN });
    const phone = new Browser(t.app, '', PHONE);
    await phone.send('POST', '/api/auth/join', { code: invite.body.code, member: { name: 'Sam' }, pin: '739104' });
    await phone.send('DELETE', '/api/auth/device/request');
    const tablet = await t.newDevice();
    const id = (t.app.db.prepare(`SELECT id FROM members WHERE name = 'Sam'`).get() as { id: string }).id;
    expect((await new Browser(t.app, tablet.cookie).send('POST', '/api/auth/login', { memberId: id, pin: '739104' })).status).toBe(200);
    await phone.send('POST', '/api/auth/device/request', { via: 'sign-in', name: 'Sam', pin: '739104' });
    const [req] = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests;
    expect(req!.joining).toBeUndefined();
    await t.api('POST', `/api/security/devices/${req!.id}/reject`, { parentPin: TEST_PIN });
    expect(count(t.app, 'SELECT COUNT(*) AS n FROM members WHERE id = ?', id)).toBe(1);
  });

  it('approving a request without naming it calls it after the person ("Maya’s phone")', async () => {
    const kid = await t.addMember({ name: 'Maya', role: 'child' });
    const link = await t.api('POST', '/api/auth/invites', { memberId: kid.member.id, parentPin: TEST_PIN });
    const phone = new Browser(t.app, '', PHONE);
    await phone.send('POST', '/api/auth/join', { code: link.body.code });
    const req = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.requests[0]!;
    await t.api('POST', `/api/security/devices/${req.id}/approve`, { parentPin: TEST_PIN });
    await phone.status();
    const devices = (await t.api<TrustedDevicesView>('GET', '/api/security/devices')).body.devices;
    expect(devices.find((d) => d.id === req.id)?.name).toBe('Maya’s phone');
  });

  it('a used link says it was used, not that it expired', async () => {
    const invite = await t.api('POST', '/api/auth/invites', { role: 'child', parentPin: TEST_PIN });
    await new Browser(t.app, t.deviceCookie).send('POST', '/api/auth/join', { code: invite.body.code, member: { name: 'Finn' } });
    const again = await new Browser(t.app).send('GET', `/api/auth/invites/${invite.body.code}`);
    expect(again.status).toBe(410);
    expect(again.body.error).toBe('invite_used');
  });

  it('removing a family member needs a fresh admin PIN, checked by the server', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const kid = await t.addMember({ name: 'Maya', role: 'child' });
    expect((await new Browser(t.app, sam.cookie).send('DELETE', `/api/members/${kid.member.id}`, { parentPin: TEST_PIN })).status).toBe(403);
    expect((await new Browser(t.app, kid.cookie).send('DELETE', `/api/members/${kid.member.id}`, { parentPin: TEST_PIN })).status).toBe(403);
    expect((await t.api('DELETE', `/api/members/${kid.member.id}`)).body.error).toBe('parent_pin_required');
    expect((await t.api('DELETE', `/api/members/${kid.member.id}`, { parentPin: '739104' })).status).toBe(401);
    expect(count(t.app, 'SELECT COUNT(*) AS n FROM members WHERE id = ?', kid.member.id)).toBe(1);
    expect((await t.api('DELETE', `/api/members/${kid.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect(count(t.app, 'SELECT COUNT(*) AS n FROM members WHERE id = ?', kid.member.id)).toBe(0);
    expect(count(t.app, `SELECT COUNT(*) AS n FROM platform_activity WHERE action = 'member-removed'`)).toBe(1);
  });

  it('inviting and resetting PINs need the parent’s PIN', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    expect((await t.api('POST', '/api/auth/invites', {})).body.error).toBe('parent_pin_required');
    expect((await t.api('POST', `/api/members/${sam.member.id}/reset-pin`, { parentPin: '000000' })).status).toBe(401);
    expect((await t.api('PATCH', '/api/settings', { security: { childPinsRequired: true } })).body.error).toBe('parent_pin_required');
    // Everyday settings need no PIN.
    expect((await t.api('PATCH', '/api/settings', { display: { slideshowSeconds: 12 } })).status).toBe(200);
  });
});

/* ─────────────────────────── Households are separate ─────────────────────────── */

describe('one household’s devices mean nothing to another', () => {
  it('cookies, codes and requests do not cross between households', async () => {
    const ralph = await createTestApp();
    const other = await createTestApp();
    try {
      // Ralph's trusted family computer, and an admin session, sent to the other household.
      const visitor = new Browser(other.app, ralph.cookie);
      expect((await visitor.send('GET', '/api/members')).status).toBe(401);
      expect((await visitor.status()).body).toMatchObject({ householdName: '', members: [], device: { status: 'none' } });
      expect((await visitor.send('POST', '/api/auth/login', { memberId: other.admin.id, pin: TEST_PIN })).body.error).toBe('device_not_trusted');
      // A code shown by a device asking the other household cannot be approved from Ralph's.
      const code = (await new Browser(other.app).send('POST', '/api/auth/device/request', { via: 'code' })).body.pairCode;
      expect((await ralph.api('POST', '/api/security/devices/pair', { code, kind: 'member', parentPin: TEST_PIN })).status).toBe(404);
      // A request id from one is unknown to the other.
      const id = (other.app.db.prepare(`SELECT id FROM devices WHERE status = 'pending'`).get() as { id: string }).id;
      expect((await ralph.api('POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN })).status).toBe(404);
    } finally {
      await ralph.close();
      await other.close();
    }
  });

  it('changes from another website (another household’s address included) are refused', async () => {
    const t = await createTestApp();
    try {
      const host = { host: 'ralph.homewick.app' };
      const send = (headers: Record<string, string>) => t.app.inject({ method: 'POST', url: '/api/lists', headers: { cookie: t.cookie, ...host, ...headers }, payload: { name: 'x', type: 'todo' } });
      expect((await send({ origin: 'https://evil.homewick.app' })).statusCode).toBe(403);
      expect((await send({ origin: 'https://ralph.homewick.app', 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
      expect((await send({ origin: 'null' })).statusCode).toBe(403);
      expect((await send({ origin: 'https://ralph.homewick.app', 'sec-fetch-site': 'same-origin' })).statusCode).toBe(200);
      // The device cookie only travels with the household's own pages.
      const pair = await new Browser(t.app).send('POST', '/api/auth/device/request', { via: 'code' });
      expect(String(pair.res.headers['set-cookie'])).toMatch(/homewick_device_request=[^;]+;.*HttpOnly;.*SameSite=Strict/i);
    } finally {
      await t.close();
    }
  });
});

/* ─────────────────────────── First run and recovery ─────────────────────────── */

describe('first parent, first device, and recovery', () => {
  let dataDir: string;
  let app: FastifyInstance;
  afterEach(async () => {
    await app?.close();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const fresh = async (overrides: Record<string, unknown> = {}) => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-sec-'));
    app = await buildApp({ dbFile: ':memory:', dataDir, disableJobs: true, webDist: path.join(dataDir, 'none'), ...overrides });
    return app;
  };

  it('the browser that sets the household up is its first trusted device; nobody else is', async () => {
    await fresh();
    const first = new Browser(app);
    expect((await new Browser(app).send('POST', '/api/auth/device/request', { via: 'code' })).body.error).toBe('not_setup');
    const setup = await first.send('POST', '/api/auth/setup', { householdName: 'H', member: { name: 'Pat', pin: '739104' } });
    expect(setup.status).toBe(200);
    expect((await first.status()).body.device).toMatchObject({ status: 'approved', via: 'setup' });
    const second = new Browser(app);
    expect((await second.status()).body.members).toEqual([]);
    expect((await second.send('POST', '/api/auth/setup', { householdName: 'Mine', member: { name: 'Eve', pin: '739104' } })).status).toBe(409);
  });

  it('a setup code, when the installer sets one, stops a stranger claiming a new server', async () => {
    await fresh({ setupToken: 'brass-otter-7' });
    const body = { householdName: 'H', member: { name: 'Pat', pin: '739104' } };
    // The welcome screen knows to ask for it, without being told what it is.
    const before = (await new Browser(app).status()).body;
    expect(before.setupCodeRequired).toBe(true);
    expect(JSON.stringify(before)).not.toContain('brass-otter-7');
    // A missing code and a wrong one are the same refusal, in words that say which it was.
    const missing = await new Browser(app).send('POST', '/api/auth/setup', body);
    const wrong = await new Browser(app).send('POST', '/api/auth/setup', { ...body, setupToken: 'wrong' });
    expect([missing.status, missing.body.error]).toEqual([403, 'setup_token']);
    expect([wrong.status, wrong.body.error]).toEqual([403, 'setup_token']);
    expect(missing.body.message).toMatch(/^Enter the setup code/);
    expect(wrong.body.message).toMatch(/^That setup code isn’t right/);
    expect(wrong.body.message).not.toContain('brass-otter-7');
    expect((await new Browser(app).send('POST', '/api/auth/setup', { ...body, setupToken: 'brass-otter-7' })).status).toBe(200);
  });

  it('a long setup code is taken also once wrong codes have reached the shared limit', async () => {
    const setup = (from: string, setupToken: string) =>
      app.inject({ method: 'POST', url: '/api/auth/setup', remoteAddress: from, payload: { householdName: 'H', member: { name: 'Pat', pin: '739104' }, setupToken } });
    const fill = async () => {
      for (let i = 0; i < 100; i++) expect((await setup(`198.51.100.${Math.floor(i / 10) + 1}`, 'WRONG')).statusCode).toBe(403);
    };
    // A code Homewick made itself.
    await fresh({ setupCodeAuto: true });
    const code = app.config.setupToken;
    await fill();
    expect((await setup('203.0.113.5', 'WRONG')).statusCode).toBe(429);
    // Each connection still has only its ten, also while the shared limit is up.
    for (let i = 0; i < 10; i++) expect((await setup('203.0.113.6', 'WRONG')).statusCode).toBe(429);
    expect((await setup('203.0.113.6', code)).statusCode).toBe(429);
    expect((await setup('203.0.113.7', code)).statusCode).toBe(200);
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    // A short code of the installer's own choosing keeps the shared limit.
    await fresh({ setupToken: 'brass-otter-7' });
    await fill();
    expect((await setup('203.0.113.7', 'brass-otter-7')).statusCode).toBe(429);
  });

  it('a recovery link from the server’s command line restores a parent with no trusted device left', async () => {
    await fresh();
    const first = new Browser(app);
    const setup = await first.send('POST', '/api/auth/setup', { householdName: 'H', member: { name: 'Pat', pin: '739104' } });
    const patId = setup.body.member.id;
    // Every device is lost (all revoked).
    app.db.prepare(`UPDATE devices SET status = 'revoked', token_hash = NULL`).run();
    app.db.prepare('DELETE FROM sessions').run();
    expect((await first.send('GET', '/api/members')).status).toBe(401);

    // Knowing the address is not enough: a PIN reset link made in the app still needs an approval.
    const reset = createResetLink(app.db, patId, 'https://ralph.homewick.app');
    const stranger = new Browser(app, '', PHONE);
    const viaReset = await stranger.send('POST', '/api/auth/join', { code: reset.code, pin: '582913' });
    expect(viaReset.body.session).toBeNull();

    // Only someone with the server itself can make a recovery link.
    const recovery = createResetLink(app.db, patId, 'https://ralph.homewick.app', 'recovery');
    const phone = new Browser(app, '', PHONE);
    expect((await phone.send('GET', `/api/auth/invites/${recovery.code}`)).body).toMatchObject({ kind: 'reset', needsApproval: false, pin: 'new' });
    const joined = await phone.send('POST', '/api/auth/join', { code: recovery.code, pin: '918273' });
    expect(joined.body.session).toMatchObject({ role: 'admin', member: { id: patId } });
    expect(joined.body.device.status).toBe('approved');
    expect((await phone.send('GET', '/api/security/devices')).status).toBe(200);
    // Single use.
    expect((await new Browser(app).send('POST', '/api/auth/join', { code: recovery.code, pin: '918273' })).status).toBe(410);
  });

  it('recovery links are short-lived and only the command line makes one', async () => {
    await fresh();
    const first = new Browser(app);
    const pat = (await first.send('POST', '/api/auth/setup', { householdName: 'H', member: { name: 'Pat', pin: '739104' } })).body.member.id;
    const recovery = createResetLink(app.db, pat, 'https://x.example', 'recovery');
    const minutes = (Date.parse(recovery.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(RECOVERY_MINUTES - 1);
    expect(minutes).toBeLessThanOrEqual(RECOVERY_MINUTES);
    expect(recovery.code.length).toBeGreaterThanOrEqual(22);
    // Past its time it does nothing.
    app.db.prepare('UPDATE invites SET expires_at = ? WHERE code = ?').run(new Date(Date.now() - 1000).toISOString(), storedCode(recovery.code));
    expect((await new Browser(app, '', PHONE).send('POST', '/api/auth/join', { code: recovery.code, pin: '918273' })).status).toBe(410);
    // The app's own reset link for an admin is an ordinary reset: the device it is opened on still needs approving.
    const jo = await first.send('POST', '/api/members', { name: 'Jo', role: 'admin', pin: '582913', parentPin: '739104' });
    const reset = await first.send('POST', `/api/members/${jo.body.id}/reset-pin`, { parentPin: '739104' });
    expect((app.db.prepare('SELECT kind FROM invites WHERE code = ?').get(storedCode(reset.body.code)) as { kind: string }).kind).toBe('reset');
    const joined = await new Browser(app, '', PHONE).send('POST', '/api/auth/join', { code: reset.body.code, pin: '918273' });
    expect(joined.body.session).toBeNull();
    expect(joined.body.device.status).toBe('pending');
    // No web route makes a recovery link.
    expect(count(app, `SELECT COUNT(*) AS n FROM invites WHERE kind = 'recovery'`)).toBe(1);
  });
});

/* ─────────────────────────── Reverse proxies ─────────────────────────── */

describe('a reverse proxy’s word is taken only from a proxy Homewick trusts', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  /** Ask to be trusted with a made-up name, as if from `peer`, claiming to be `claimed`. */
  const guess = (peer: string, claimed: string) =>
    t.app.inject({ method: 'POST', url: '/api/auth/device/request', remoteAddress: peer, headers: { 'x-forwarded-for': claimed, 'user-agent': PHONE['user-agent'] }, payload: { via: 'sign-in', name: 'Nobody', pin: '739104' } });

  it('a client cannot dodge the limits by making up addresses', async () => {
    // Straight to the server from the home network (not a listed proxy): the made-up addresses are ignored.
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await guess('192.168.1.50', `203.0.113.${i}`)).statusCode);
    expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('by default a proxy in Docker is not believed: it must be listed by its address', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await guess('172.18.0.5', `203.0.113.${i}`)).statusCode);
    expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-proxy-'));
    const listed = await buildApp({ dbFile: ':memory:', dataDir: dir, disableJobs: true, webDist: path.join(dir, 'no-web'), trustProxy: '172.18.0.5' });
    try {
      expect(listed.proxyTrust.trusts('172.18.0.5')).toBe(true);
      expect(listed.proxyTrust.trusts('172.18.0.6')).toBe(false);
      expect(listed.proxyTrust.trusts('127.0.0.1')).toBe(false);
    } finally {
      await listed.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('cookies for the public HTTPS address are Secure even behind a proxy that is not listed; the LAN address still works', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-secure-'));
    const app = await buildApp({ dbFile: ':memory:', dataDir: dir, disableJobs: true, webDist: path.join(dir, 'no-web'), publicUrl: 'https://home.example' });
    try {
      const setup = await app.inject({
        method: 'POST',
        url: '/api/auth/setup',
        remoteAddress: '172.18.0.5',
        headers: { host: 'home.example', 'x-forwarded-proto': 'https' },
        payload: { householdName: 'Test Family', member: { name: 'Alex', pin: TEST_PIN }, locationName: 'Bristol', latitude: 51.4545, longitude: -2.5879, timezone: 'Europe/London' },
      });
      expect(setup.statusCode).toBe(200);
      const set = setup.cookies.filter((c) => c.name.startsWith('homewick_'));
      expect(set.map((c) => c.name).sort()).toEqual(['homewick_device', 'homewick_session']);
      for (const c of set) expect(c.secure, c.name).toBe(true);
      const member = (setup.json() as { member: Member }).member;
      const lan = await app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '192.168.1.50', headers: { host: '192.168.1.10:3000', cookie: deviceOnlyOf(cookieFrom(setup)) }, payload: { memberId: member.id, pin: TEST_PIN } });
      expect(lan.statusCode).toBe(200);
      expect(lan.cookies.find((c) => c.name === 'homewick_session')?.secure).toBeFalsy();
    } finally {
      await app.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('through a listed proxy (here, the same machine), each real client is counted on its own', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await guess('127.0.0.1', `203.0.113.${i}`)).statusCode);
    expect(codes).toEqual([401, 401, 401, 401, 401, 401]);
  });

  it('the address a proxy claims only counts for the cross-site check when the proxy is trusted', async () => {
    const send = (peer: string) =>
      t.app.inject({ method: 'POST', url: '/api/lists', remoteAddress: peer, headers: { cookie: t.cookie, host: 'homewick:4000', origin: 'https://family.example', 'x-forwarded-host': 'family.example' }, payload: { name: 'x', type: 'todo' } });
    expect((await send('192.168.1.50')).statusCode).toBe(403);
    expect((await send('127.0.0.1')).statusCode).toBe(200);
  });

  it('a device request records only a rough network kind, and that never approves anything', async () => {
    await t.app.inject({ method: 'POST', url: '/api/auth/device/request', remoteAddress: '192.168.1.50', headers: { 'x-forwarded-for': '8.8.8.8' }, payload: { via: 'code' } });
    const row = t.app.db.prepare(`SELECT network, status FROM devices WHERE requested_via = 'code'`).get();
    expect(row).toEqual({ network: 'home', status: 'pending' });
  });

  it('a setting that would trust everyone stops the server from starting', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-proxy-'));
    try {
      for (const bad of ['all', '*', 'true', '0.0.0.0/0', 'proxy.local', '10.0.0.0/33', 'docker', 'private']) {
        await expect(buildApp({ dbFile: ':memory:', dataDir: dir, disableJobs: true, trustProxy: bad }), bad).rejects.toThrow(TrustProxyError);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('an address has one spelling: escaped letters cannot slip past the checks', () => {
  let t: TestApp;
  afterEach(async () => t?.close());

  it('sign-in, the cross-site check and private feeds cannot be reached by escaping a letter', async () => {
    t = await createTestApp();
    const get = (url: string, headers: Record<string, string> = {}) => t.app.inject({ method: 'GET', url, headers });
    expect((await get('/api/members')).statusCode).toBe(401);
    for (const url of ['/%61pi/members', '/%41pi/members', '/api/%6Dembers', '/%61pi/calendar/export', '/%6Dedia/x.jpg', '/api/members%2e']) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(400);
      expect(res.json().error, url).toBe('bad_address');
    }
    // Signed in, too: an escaped address is refused, not served.
    expect((await get('/%61pi/settings', { cookie: t.cookie })).statusCode).toBe(400);
    const evil = await t.app.inject({ method: 'PATCH', url: '/%61pi/settings', headers: { cookie: t.cookie, origin: 'https://evil.example' }, payload: { householdName: 'Owned' } });
    expect(evil.statusCode).toBe(400);
    expect((await t.api('GET', '/api/settings')).body.householdName).toBe('Test Family');
  });

  it('over a real connection too, including a "#" that a test request would drop', async () => {
    t = await createTestApp();
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = t.app.server.address() as { port: number };
    const status = (target: string, cookie = '') =>
      new Promise<number>((resolve, reject) => {
        const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\n${cookie ? `Cookie: ${cookie}\r\n` : ''}Connection: close\r\n\r\n`));
        let d = '';
        s.on('data', (c) => (d += c));
        s.on('end', () => resolve(Number(d.split(' ')[1])));
        s.on('error', reject);
      });
    expect(await status('/api/settings', t.cookie)).toBe(200);
    expect(await status('/%61pi/settings')).toBe(400);
    expect(await status('/api/settings#x', t.cookie)).toBe(400);
    expect(await status('/api/se%74tings', t.cookie)).toBe(400);
  });

  it('the licence checks cannot be dodged by escaping part of the address', async () => {
    t = await createTestApp({ edition: 'free' });
    const plain = await t.app.inject({ method: 'GET', url: '/api/energy/tariff', headers: { cookie: t.cookie } });
    expect(plain.json().error).toBe('plus_required');
    for (const url of ['/api/%65nergy/tariff', '/api/discover/%66eeds', '/%61pi/discover/local']) {
      expect((await t.app.inject({ method: 'GET', url, headers: { cookie: t.cookie } })).statusCode, url).toBe(400);
    }
  });

  it('ordinary escapes still work: in a query, and for characters that need one', async () => {
    t = await createTestApp();
    expect((await t.app.inject({ method: 'GET', url: '/api/members?q=%61%20b', headers: { cookie: t.cookie } })).statusCode).toBe(200);
    const spaced = await t.app.inject({ method: 'GET', url: '/api/members/no%20such%2Fone', headers: { cookie: t.cookie } });
    expect(spaced.statusCode).not.toBe(400);
    expect((await t.app.inject({ method: 'GET', url: '/api/members/no%20such' })).statusCode).toBe(401);
  });
});

/* ─────────────────────────────── A PIN typed with an invite link ─────────────────────────────── */

describe('a PIN typed with an invite link on a device nobody has approved', () => {
  let t: TestApp;
  let sam: { member: Member; cookie: string };
  beforeEach(async () => {
    t = await createTestApp();
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
  });
  afterEach(() => t.close());

  const link = async () => (await t.api<{ code: string }>('POST', '/api/auth/invites', { memberId: sam.member.id, parentPin: TEST_PIN })).body.code;
  const join = (code: string, pin: string, ip = '203.0.113.9') => t.app.inject({ method: 'POST', url: '/api/auth/join', remoteAddress: ip, headers: PHONE, payload: { code, pin } });

  it('takes five wrong PINs, then the link stops working, whatever address they come from', async () => {
    const code = await link();
    const answers: [number, string][] = [];
    for (let i = 0; i < 5; i++) {
      const res = await join(code, '739104', `2001:db8:0:${i}::1`);
      answers.push([res.statusCode, res.json().error]);
    }
    expect(answers).toEqual([[401, 'wrong_pin'], [401, 'wrong_pin'], [401, 'wrong_pin'], [401, 'wrong_pin'], [410, 'invite_expired']]);
    expect((await join(code, TEST_PIN)).statusCode).toBe(410);
    expect(count(t.app, "SELECT COUNT(*) AS n FROM platform_activity WHERE action = 'pin-failed'")).toBe(5);
  });

  it('never pauses the person on the devices they already use', async () => {
    for (let i = 0; i < 4; i++) {
      const code = await link();
      for (let j = 0; j < 5; j++) await join(code, '739104');
    }
    expect(count(t.app, 'SELECT COUNT(*) AS n FROM auth_pin_limits')).toBe(0);
    const login = await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: t.deviceCookie }, payload: { memberId: sam.member.id, pin: TEST_PIN } });
    expect(login.statusCode).toBe(200);
  });

  it('still joins with the right PIN after a slip or two', async () => {
    const code = await link();
    expect((await join(code, '739104')).statusCode).toBe(401);
    const res = await join(code, TEST_PIN);
    expect(res.statusCode).toBe(200);
    expect(res.json().device.status).toBe('pending');
  });
});
