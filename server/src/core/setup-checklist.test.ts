/**
 * The short checklist a new household sees on Today (core/onboarding.ts): ticked off from what is really there,
 * closed for good once settled or hidden, and never offered to a household that was set up before it existed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { OnboardingState, SetupItemId } from '@homewick/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { cookieFrom, createTestApp, TEST_PIN, type TestApp } from '../test/helpers.js';

const at = (s: OnboardingState, id: SetupItemId) => s.checklist?.find((x) => x.id === id)?.state;

describe('a new household', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  const get = async (cookie = t.cookie) => (await t.app.inject({ method: 'GET', url: '/api/onboarding', headers: { cookie } })).json() as OnboardingState;
  const put = async (body: unknown, cookie = t.cookie) => (await t.app.inject({ method: 'PUT', url: '/api/onboarding', headers: { cookie }, payload: body as object })).json() as OnboardingState;
  const subscribe = (cookie: string, endpoint: string) =>
    t.app.inject({ method: 'POST', url: '/api/push/subscriptions', headers: { cookie }, payload: { subscription: { endpoint, keys: { p256dh: 'BPk', auth: 'c2VjcmV0' } } } });

  it('ticks each thing off when it is really there, and unticks it when it is not', async () => {
    let s = await get();
    expect(s.checklist?.map((x) => x.id)).toEqual(['home', 'bins', 'family', 'https', 'install', 'notifications', 'display']);
    expect(at(s, 'home')).toBe('done'); // setup gave it a location
    expect(s.checklist?.filter((x) => x.state === 'done')).toHaveLength(1);

    await t.api('PATCH', '/api/settings', { latitude: null, longitude: null });
    expect(at(await get(), 'home')).toBe('todo');

    const bin = await t.api('POST', '/api/bins', { name: 'Recycling', color: '#2f855a', icon: 'recycle', rrule: 'FREQ=WEEKLY', startDate: '2026-01-05' });
    expect(bin.status).toBe(200);
    expect(at(await get(), 'bins')).toBe('done');

    expect((await subscribe(t.cookie, 'https://fcm.googleapis.com/fcm/send/morgan')).statusCode).toBe(200);
    expect(at(await get(), 'notifications')).toBe('done');

    // Display settings on their own are not a display; a paired screen is.
    await t.api('POST', '/api/auth/display-links', { name: 'Hall' });
    expect(at(await get(), 'display')).toBe('todo');
    await t.pairDisplay('Kitchen');
    s = await get();
    expect(at(s, 'display')).toBe('done');
    expect(s.finished).toBe(false);
  });

  it('counts the family as invited by an invitation that works or someone who can sign in, not by a name alone', async () => {
    await t.addMember({ name: 'Kid', role: 'child' });
    expect(at(await get(), 'family')).toBe('todo');

    const made = await t.api('POST', '/api/auth/invites', { role: 'child', parentPin: TEST_PIN });
    expect(made.status).toBe(200);
    expect(at(await get(), 'family')).toBe('done');
    t.app.db.prepare('UPDATE invites SET expires_at = ?').run(new Date(Date.now() - 60_000).toISOString());
    expect(at(await get(), 'family')).toBe('todo'); // ran out, and nobody came

    await t.addMember({ name: 'Sam', role: 'adult' });
    expect(at(await get(), 'family')).toBe('done');
  });

  it('does not count a link the admin made to sign in on their own phone as inviting anyone', async () => {
    const link = async (memberId: string) => expect((await t.api('POST', '/api/auth/invites', { memberId, parentPin: TEST_PIN })).status).toBe(200);
    await link(t.admin.id);
    expect(at(await get(), 'family')).toBe('todo');
    t.app.db.prepare('UPDATE invites SET used_at = ?').run(new Date().toISOString());
    expect(at(await get(), 'family')).toBe('todo');

    const { member: kid } = await t.addMember({ name: 'Kid', role: 'child' });
    await link(kid.id);
    expect(at(await get(), 'family')).toBe('done');
  });

  it('keeps notifications and the phone app to the admin they belong to', async () => {
    const other = await t.addMember({ name: 'Sam', role: 'admin' });
    await subscribe(t.cookie, 'https://fcm.googleapis.com/fcm/send/morgan');
    await put({ installed: true });
    const mine = await get();
    const theirs = await get(other.cookie);
    expect([at(mine, 'install'), at(mine, 'notifications')]).toEqual(['done', 'done']);
    expect([at(theirs, 'install'), at(theirs, 'notifications')]).toEqual(['todo', 'todo']);
  });

  it('remembers what was skipped, says done once it is, and can be put back', async () => {
    expect(at(await put({ item: 'bins', itemState: 'skipped' }), 'bins')).toBe('skipped');
    expect(at(await get(), 'bins')).toBe('skipped');
    expect(at(await put({ item: 'bins', itemState: 'todo' }), 'bins')).toBe('todo');
    await put({ item: 'family', itemState: 'skipped' });
    await t.addMember({ name: 'Sam', role: 'adult' });
    expect(at(await get(), 'family')).toBe('done');
  });

  it('closes for good once everything is settled, even if something is taken away later', async () => {
    const { displayLinkId } = await t.pairDisplay('Kitchen');
    for (const item of ['bins', 'family', 'install'] as const) expect((await put({ item, itemState: 'skipped' })).checklist).not.toBeNull();
    // https is left to the browser, which knows its own address, so it holds nothing up.
    let s = await put({ item: 'notifications', itemState: 'skipped' });
    expect(s.checklist).toBeNull();
    expect(s.finished).toBe(true);
    t.app.db.prepare('DELETE FROM sessions WHERE display_link_id = ?').run(displayLinkId);
    s = await get();
    expect(s.checklist).toBeNull();
    expect(s.steps.length).toBeGreaterThan(0); // the guide stays in Settings
  });

  it('skipping https settles what needs it', async () => {
    for (const item of ['bins', 'family', 'display'] as const) await put({ item, itemState: 'skipped' });
    expect((await get()).checklist).not.toBeNull();
    expect((await put({ item: 'https', itemState: 'skipped' })).checklist).toBeNull();
  });

  it('hidden is hidden for every admin', async () => {
    const other = await t.addMember({ name: 'Sam', role: 'admin' });
    expect((await get(other.cookie)).checklist).not.toBeNull();
    expect((await put({ dismissed: true })).checklist).toBeNull();
    expect((await get(other.cookie)).checklist).toBeNull();
  });

  it('refuses nonsense, and everyone who is not an admin', async () => {
    for (const body of [{ item: 'spaceship', itemState: 'skipped' }, { item: 'bins' }, { item: 'bins', itemState: 'done' }, { installed: false }])
      expect((await t.api('PUT', '/api/onboarding', body)).status, JSON.stringify(body)).toBe(400);
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const child = await t.addMember({ name: 'Kid', role: 'child' });
    const display = await t.pairDisplay('Kitchen');
    for (const cookie of [adult.cookie, child.cookie, display.cookie]) {
      expect((await t.app.inject({ method: 'GET', url: '/api/onboarding', headers: { cookie } })).statusCode).toBe(403);
      expect((await t.app.inject({ method: 'PUT', url: '/api/onboarding', headers: { cookie }, payload: { item: 'bins', itemState: 'skipped' } })).statusCode).toBe(403);
    }
  });
});

describe('updating', () => {
  const MIGRATION = 'first-run-001-settled-households';
  let dataDir: string;
  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-checklist-'));
  });
  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const open = () => buildApp({ dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web') });
  const setUp = async (app: Awaited<ReturnType<typeof open>>) =>
    cookieFrom(await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { householdName: 'Fernbank', member: { name: 'Morgan', pin: TEST_PIN }, timezone: 'Europe/London' } }));
  const look = async (app: Awaited<ReturnType<typeof open>>, cookie: string) => (await app.inject({ method: 'GET', url: '/api/onboarding', headers: { cookie } })).json() as OnboardingState;
  /** The data as the version before the checklist left it. */
  const beforeChecklist = () => {
    const db = new Database(path.join(dataDir, 'homewick.db'));
    db.prepare('DELETE FROM _migrations WHERE id = ?').run(MIGRATION);
    db.prepare("DELETE FROM onboarding_state WHERE key = 'checklist'").run();
    db.close();
  };

  it('never offers it to a household that was already set up, and leaves the card it had', async () => {
    let app = await open();
    const cookie = await setUp(app);
    await app.inject({ method: 'PUT', url: '/api/onboarding', headers: { cookie }, payload: { step: 'household', state: 'done' } });
    await app.close();
    beforeChecklist();

    app = await open();
    const s = await look(app, cookie);
    await app.close();
    expect(s.checklist).toBeNull();
    expect({ finished: s.finished, dismissed: s.dismissed, current: s.current }).toEqual({ finished: false, dismissed: false, current: 'areas' });
  });

  it('offers it when Homewick was updated before anyone had set it up, and keeps it across restarts', async () => {
    await (await open()).close();
    beforeChecklist();
    let app = await open();
    const cookie = await setUp(app);
    expect((await look(app, cookie)).checklist).not.toBeNull();
    await app.close();
    app = await open();
    expect((await look(app, cookie)).checklist).not.toBeNull();
    await app.close();
  });
});
