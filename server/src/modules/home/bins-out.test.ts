import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, Bin, BinCollection, DisplayLink, HouseholdSettings, Member } from '@homewick/shared';

const push = vi.hoisted(() => ({
  sendNotification: vi.fn(async (..._args: unknown[]) => ({ statusCode: 201, body: '', headers: {} })),
  generateVAPIDKeys: vi.fn(() => ({ publicKey: `B${'k'.repeat(86)}`, privateKey: 'p'.repeat(43) })),
}));
vi.mock('web-push', () => ({ default: push, ...push }));

import { createTestApp, type TestApp } from '../../test/helpers.js';
import { getRuntime, runReminderTick } from '../notifications/index.js';

let t: TestApp;
let sam: { member: Member; cookie: string };
let kit: { member: Member; cookie: string };

/** A Monday in winter (local time is UTC). Bins go out on Tuesdays. */
const TODAY = '2026-12-21';
const TUESDAY = '2026-12-22';
const EVENING = new Date('2026-12-21T18:00:30.000Z');
const setClock = (iso: string) => vi.setSystemTime(new Date(iso));

async function as<T = any>(cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}
const feed = async (cookie: string) => (await as<AppNotification[]>(cookie, 'GET', '/api/notifications')).body;
const rt = () => getRuntime(t.app);
const flush = async () => {
  rt().flush();
  await rt().idle();
};
const remind = async () => {
  setClock(EVENING.toISOString());
  await runReminderTick(t.app, EVENING);
  await rt().idle();
};
const upcoming = async () => (await t.api<BinCollection[]>('GET', '/api/bins/upcoming?days=3')).body;
const out = (cookie: string, date: string) => as<BinCollection>(cookie, 'POST', '/api/bins/out', { date });
const reminders = async (cookie: string) => (await feed(cookie)).filter((n) => n.kind === 'bin');

beforeEach(async () => {
  push.sendNotification.mockReset().mockResolvedValue({ statusCode: 201, body: '', headers: {} });
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-21T12:00:00.000Z') });
  t = await createTestApp();
  sam = await t.addMember({ name: 'Sam', role: 'adult' });
  kit = await t.addMember({ name: 'Kit', role: 'child' });
  await t.api<Bin>('POST', '/api/bins', { name: 'Green', rrule: 'FREQ=WEEKLY;BYDAY=TU', startDate: '2026-12-01' });
  for (const c of [sam.cookie, kit.cookie]) await as(c, 'PUT', '/api/notifications/prefs', { binReminderTime: '18:00' });
});
afterEach(async () => {
  vi.useRealTimers();
  await t.close();
});

describe('saying the bins are out', () => {
  it('can be done by anyone, shows on the collection, and is the same however often it is said', async () => {
    const first = await out(kit.cookie, TUESDAY);
    expect(first.status).toBe(200);
    expect(first.body.putOut).toMatchObject({ by: kit.member.id });
    const at = first.body.putOut!.at;
    setClock('2026-12-21T13:00:00.000Z');
    expect((await out(sam.cookie, TUESDAY)).body.putOut).toEqual({ by: kit.member.id, at });
    expect((await upcoming())[0]).toMatchObject({ date: TUESDAY, putOut: { by: kit.member.id, at } });
    expect((await as(sam.cookie, 'DELETE', `/api/bins/out?date=${TUESDAY}`)).body.putOut).toBeUndefined();
    expect((await as(sam.cookie, 'DELETE', `/api/bins/out?date=${TUESDAY}`)).status).toBe(200);
    expect((await upcoming())[0]!.putOut).toBeUndefined();
  });

  it('works from the wall display, with nobody named', async () => {
    const display = (await t.pairDisplay('Kitchen')).cookie;
    expect((await out(display, TUESDAY)).body.putOut).toMatchObject({ by: null });
  });

  it('is refused on a display that is only for looking at, which is told so', async () => {
    const paired = await t.pairDisplay('Hallway');
    const lookOnly = async () => (await as<HouseholdSettings>(paired.cookie, 'GET', '/api/settings')).body.display.lookOnly;
    expect(await lookOnly()).toBeUndefined();
    const [link] = (await t.api<DisplayLink[]>('GET', '/api/auth/display-links')).body;
    expect((await t.api('PATCH', `/api/auth/display-links/${link!.id}`, { config: { allowTicks: false } })).status).toBe(200);
    expect(await lookOnly()).toBe(true);
    expect((await out(paired.cookie, TUESDAY)).status).toBe(403);
    // Only the display is told: it is not a household setting.
    expect((await t.api<HouseholdSettings>('GET', '/api/settings')).body.display.lookOnly).toBeUndefined();
  });

  it('is only for a real collection today or tomorrow', async () => {
    expect((await out(kit.cookie, TODAY)).status).toBe(400); // nothing is collected on a Monday
    expect((await out(kit.cookie, '2026-12-29')).status).toBe(400); // a real collection, but a week away
    expect((await out(kit.cookie, '2026-12-20')).status).toBe(400);
    expect((await out(kit.cookie, 'tomorrow')).status).toBe(400);
    setClock(`${TUESDAY}T07:00:00.000Z`);
    expect((await out(kit.cookie, TUESDAY)).status).toBe(200); // on the day itself
  });

  it('is forgotten when the collection is moved, and old ones are pruned', async () => {
    await out(kit.cookie, TUESDAY);
    const bin = (await t.api<Bin[]>('GET', '/api/bins')).body[0]!;
    await t.api('POST', '/api/bins/overrides', { binId: bin.id, originalDate: TUESDAY, newDate: '2026-12-23' });
    expect((await upcoming()).every((c) => !c.putOut)).toBe(true);
    await t.api('POST', '/api/bins/overrides', { binId: bin.id, originalDate: '2026-12-23', newDate: TUESDAY });
    expect((await upcoming())[0]!.putOut).toBeUndefined();

    await out(kit.cookie, TUESDAY);
    const rows = () => (t.app.db.prepare('SELECT date FROM home_bins_out').all() as { date: string }[]).map((r) => r.date);
    t.app.db.prepare("INSERT INTO home_bins_out (date, member_id, at) VALUES ('2026-11-01', NULL, '2026-11-01T07:00:00.000Z')").run();
    setClock('2026-12-21T14:00:00.000Z');
    await out(kit.cookie, TUESDAY);
    expect(rows()).toEqual([TUESDAY]);
  });
});

describe('the evening reminder', () => {
  it('has a button for anyone, and once the bins are out it goes for everyone', async () => {
    await remind();
    const [mine] = await reminders(kit.cookie);
    const [theirs] = await reminders(sam.cookie);
    expect(mine).toMatchObject({ actions: ['done'] });
    expect(theirs).toMatchObject({ actions: ['done'] });
    const res = await as(kit.cookie, 'POST', '/api/notifications/act', { id: mine!.id, action: 'done' });
    expect(res).toMatchObject({ status: 200, body: { result: 'done', notification: { outcome: 'done', doneBy: kit.member.id } } });
    expect((await upcoming())[0]!.putOut).toMatchObject({ by: kit.member.id });
    await flush();
    expect((await reminders(sam.cookie))[0]).toMatchObject({ outcome: 'done', doneBy: kit.member.id });
  });

  it('goes for everyone when the bins are put out in the app', async () => {
    await remind();
    await out(sam.cookie, TUESDAY);
    await flush();
    expect((await reminders(kit.cookie))[0]).toMatchObject({ outcome: 'done', doneBy: sam.member.id });
  });

  it('is not sent at all when they are already out', async () => {
    await out(sam.cookie, TUESDAY);
    await remind();
    expect(await reminders(kit.cookie)).toEqual([]);
    expect(await reminders(sam.cookie)).toEqual([]);
  });

  it('goes when the collection is moved or cancelled', async () => {
    await remind();
    const bin = (await t.api<Bin[]>('GET', '/api/bins')).body[0]!;
    await t.api('POST', '/api/bins/overrides', { binId: bin.id, originalDate: TUESDAY, newDate: null });
    await flush();
    expect((await reminders(kit.cookie))[0]).toMatchObject({ outcome: 'gone' });
    expect((await reminders(sam.cookie))[0]).toMatchObject({ outcome: 'gone' });
  });

  it('has run out by the afternoon of the collection day, and tapping it then does nothing', async () => {
    await remind();
    const [mine] = await reminders(kit.cookie);
    setClock(`${TUESDAY}T12:00:01.000Z`);
    expect((await as(kit.cookie, 'POST', '/api/notifications/act', { id: mine!.id, action: 'done' })).status).toBe(409);
    expect((await upcoming())[0]!.putOut).toBeUndefined();
    await flush();
    expect((await reminders(kit.cookie))[0]).toMatchObject({ outcome: 'expired' });
  });
});
