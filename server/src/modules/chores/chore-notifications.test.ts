import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, Chore, ChoreOccurrence, Member } from '@homewick/shared';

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

const DAY = '2026-12-21';
/** Winter, so local time is UTC. */
const FOUR = new Date(`${DAY}T16:00:30.000Z`);
const clock = (iso: string) => vi.setSystemTime(new Date(iso));

async function as<T = any>(cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) {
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
  clock(FOUR.toISOString());
  await runReminderTick(t.app, FOUR);
  await rt().idle();
};
const make = async (title: string, over: Record<string, unknown> = {}) =>
  (await t.api<Chore>('POST', '/api/chores', { title, rrule: 'FREQ=DAILY', startDate: DAY, rotation: 'fixed', assigneeIds: [kit.member.id], points: 2, ...over })).body;
const schedule = async (day = DAY) => (await t.api<ChoreOccurrence[]>('GET', `/api/chores/schedule?from=${day}&to=${day}`)).body;

beforeEach(async () => {
  push.sendNotification.mockReset().mockResolvedValue({ statusCode: 201, body: '', headers: {} });
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${DAY}T10:00:00.000Z`) });
  t = await createTestApp();
  sam = await t.addMember({ name: 'Sam', role: 'adult' });
  kit = await t.addMember({ name: 'Kit', role: 'child' });
});
afterEach(async () => {
  vi.useRealTimers();
  await t.close();
});

describe('the four o’clock reminder for one chore', () => {
  it('has its button days ahead, for phones that plan their reminders, but cannot be pressed early', async () => {
    const hoover = await make('Hoover');
    const ahead = (await as<{ id: string; actions?: string[] }[]>(kit.cookie, 'GET', '/api/notifications/upcoming?hours=72')).body.filter((r) => r.id.startsWith('chore:'));
    expect(ahead.map((r) => [r.id, r.actions])).toEqual(['2026-12-21', '2026-12-22', '2026-12-23'].map((d) => [`chore:${d}`, ['done']]));
    await t.app.services.notify!.send({ kind: 'chore', title: 'Early', body: '', url: '/chores', memberIds: [kit.member.id], dedupeKey: 'chore:2026-12-22', about: { type: 'chore', id: hoover.id, date: '2026-12-22', slot: kit.member.id } });
    expect((await as(kit.cookie, 'POST', '/api/notifications/act', { key: 'chore:2026-12-22', action: 'done' })).status).toBe(409);
    expect((await schedule('2026-12-22')).some((o) => o.done)).toBe(false);
  });

  it('has a Done button that ticks that turn as the person who pressed it', async () => {
    const hoover = await make('Hoover');
    await remind();
    const [n] = await feed(kit.cookie);
    expect(n).toMatchObject({ title: 'Still to do today: Hoover', actions: ['done'] });
    const res = await as(kit.cookie, 'POST', '/api/notifications/act', { id: n!.id, action: 'done' });
    expect(res).toMatchObject({ status: 200, body: { result: 'done', notification: { outcome: 'done', doneBy: kit.member.id } } });
    expect(await schedule()).toMatchObject([{ choreId: hoover.id, done: true, doneBy: kit.member.id }]);
    // Pressing it again changes nothing.
    expect((await as(kit.cookie, 'POST', '/api/notifications/act', { id: n!.id, action: 'done' })).body.result).toBe('already');
  });

  it('goes for good when the wall display ticks it, and says who did it', async () => {
    await make('Hoover');
    await remind();
    const display = (await t.pairDisplay('Kitchen')).cookie;
    const ticked = await as(display, 'POST', `/api/chores/${(await schedule())[0]!.choreId}/complete`, { date: DAY, assigneeId: kit.member.id });
    expect(ticked.status).toBe(200);
    await flush();
    expect((await feed(kit.cookie))[0]).toMatchObject({ outcome: 'done', doneBy: kit.member.id });
    expect((await feed(kit.cookie))[0]!.actions).toBeUndefined();
  });

  it('goes when the chore is handed to someone else, and the old button does nothing', async () => {
    const hoover = await make('Hoover');
    await remind();
    const [n] = await feed(kit.cookie);
    await t.api('PATCH', `/api/chores/${hoover.id}`, { assigneeIds: [sam.member.id] });
    await flush();
    expect((await feed(kit.cookie))[0]).toMatchObject({ outcome: 'gone' });
    expect((await as(kit.cookie, 'POST', '/api/notifications/act', { id: n!.id, action: 'done' })).body.result).toBe('already');
    expect((await schedule()).every((o) => !o.done)).toBe(true);
  });

  it('goes when the chore is deleted or paused', async () => {
    const hoover = await make('Hoover');
    const dusting = await make('Dusting');
    await remind();
    expect(await feed(kit.cookie)).toHaveLength(1); // two chores: one reminder for the day
    await t.api('DELETE', `/api/chores/${hoover.id}`);
    await t.api('PATCH', `/api/chores/${dusting.id}`, { active: false });
    await flush();
    expect((await feed(kit.cookie))[0]).toMatchObject({ outcome: 'gone' });
  });

  it('is out of date the next day: tapping it then ticks nothing', async () => {
    await make('Hoover');
    await remind();
    const [n] = await feed(kit.cookie);
    clock('2026-12-22T08:00:00.000Z');
    const res = await as(kit.cookie, 'POST', '/api/notifications/act', { id: n!.id, action: 'done' });
    expect(res.status).toBe(409);
    expect(await schedule(DAY)).toMatchObject([{ done: false }]);
    expect(await schedule('2026-12-22')).toMatchObject([{ done: false }]);
    await flush();
    expect((await feed(kit.cookie))[0]).toMatchObject({ outcome: 'expired' });
  });

  it('is offered to the person whose turn it is in a shared chore, and ticks only their turn', async () => {
    const tidy = await make('Tidy room', { assigneeIds: [kit.member.id, sam.member.id] });
    await remind();
    const [mine] = await feed(kit.cookie);
    expect(mine!.actions).toEqual(['done']);
    await as(kit.cookie, 'POST', '/api/notifications/act', { id: mine!.id, action: 'done' });
    const turns = await schedule();
    expect(turns.find((o) => o.assigneeId === kit.member.id)).toMatchObject({ done: true, doneBy: kit.member.id });
    expect(turns.find((o) => o.assigneeId === sam.member.id)).toMatchObject({ done: false });
    // Sam's own turn is still waiting, with its own reminder.
    expect((await feed(sam.cookie)).find((x) => x.title.startsWith('Still to do'))).toMatchObject({ actions: ['done'] });
    expect(tidy.id).toBeTruthy();
  });
});

describe('the four o’clock reminder for several chores', () => {
  it('has no button and goes once all of that person’s own turns are done', async () => {
    const a = await make('Hoover');
    const b = await make('Dusting');
    await make('Mop', { assigneeIds: [sam.member.id] });
    await remind();
    const [n] = await feed(kit.cookie);
    expect(n).toMatchObject({ title: '2 chores still to do today' });
    expect(n!.actions).toBeUndefined();
    expect((await as(kit.cookie, 'POST', '/api/notifications/act', { id: n!.id, action: 'done' })).status).toBe(409);
    await t.api('POST', `/api/chores/${a.id}/complete`, { date: DAY, assigneeId: kit.member.id });
    await flush();
    expect((await feed(kit.cookie))[0]!.outcome).toBeUndefined();
    await t.api('POST', `/api/chores/${b.id}/complete`, { date: DAY, assigneeId: kit.member.id });
    await flush();
    expect((await feed(kit.cookie))[0]).toMatchObject({ outcome: 'done' });
    // Sam's one chore is untouched.
    expect((await feed(sam.cookie)).find((x) => x.title.startsWith('Still to do'))!.outcome).toBeUndefined();
  });
});
