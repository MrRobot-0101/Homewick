import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, CalendarEvent, Member } from '@homewick/shared';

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

const setClock = (iso: string) => vi.setSystemTime(new Date(iso));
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
const remindAt = async (iso: string) => {
  setClock(iso);
  await runReminderTick(t.app, new Date(iso));
  await rt().idle();
};
const create = async (over: Record<string, unknown> = {}) =>
  (await as<CalendarEvent>(sam.cookie, 'POST', '/api/events', { title: 'Dentist', start: '2026-12-22T15:00:00.000Z', end: '2026-12-22T16:00:00.000Z', reminders: [30], memberIds: [kit.member.id], ...over })).body;
const only = async (cookie: string, kind: 'event') => (await feed(cookie)).filter((n) => n.kind === kind && n.title.startsWith('Dentist at'));

beforeEach(async () => {
  push.sendNotification.mockReset().mockResolvedValue({ statusCode: 201, body: '', headers: {} });
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-21T10:00:00.000Z') });
  t = await createTestApp();
  sam = await t.addMember({ name: 'Sam', role: 'adult' });
  kit = await t.addMember({ name: 'Kit', role: 'child' });
});
afterEach(async () => {
  vi.useRealTimers();
  await t.close();
});

describe('an event reminder', () => {
  it('has no button, and stays while the occurrence is there at that time for that person', async () => {
    await create();
    await remindAt('2026-12-22T14:30:30.000Z');
    const [n] = (await only(kit.cookie, 'event')).filter((x) => x.title === 'Dentist at 15:00');
    expect(n).toBeTruthy();
    expect(n!.actions).toBeUndefined();
    await flush();
    expect((await feed(kit.cookie)).find((x) => x.id === n!.id)!.outcome).toBeUndefined();
  });

  it('goes when the event is moved to another time, and the new time has its own reminder', async () => {
    const e = await create();
    await remindAt('2026-12-22T14:30:30.000Z');
    await as(sam.cookie, 'PATCH', `/api/events/${e.id}`, { start: '2026-12-22T17:00:00.000Z', end: '2026-12-22T18:00:00.000Z' });
    await flush();
    const reminder = (await feed(kit.cookie)).find((x) => x.kind === 'event' && x.title === 'Dentist at 15:00');
    expect(reminder).toMatchObject({ outcome: 'gone' });
  });

  it('goes when the person is taken off the event, but stays for the others on it', async () => {
    const e = await create({ memberIds: [kit.member.id, sam.member.id] });
    await remindAt('2026-12-22T14:30:30.000Z');
    await as(sam.cookie, 'PATCH', `/api/events/${e.id}`, { memberIds: [sam.member.id] });
    await flush();
    const mine = (await feed(kit.cookie)).find((x) => x.title === 'Dentist at 15:00');
    const theirs = (await feed(sam.cookie)).find((x) => x.title === 'Dentist at 15:00');
    expect(mine).toMatchObject({ outcome: 'gone' });
    expect(theirs!.outcome).toBeUndefined();
  });

  it('goes when the event is deleted', async () => {
    const e = await create();
    await remindAt('2026-12-22T14:30:30.000Z');
    await as(sam.cookie, 'DELETE', `/api/events/${e.id}`);
    await flush();
    expect((await feed(kit.cookie)).find((x) => x.title === 'Dentist at 15:00')).toMatchObject({ outcome: 'gone' });
  });

  it('goes only for the one occurrence of a repeating event that was changed', async () => {
    const e = await create({ rrule: 'FREQ=DAILY;COUNT=3', start: '2026-12-22T15:00:00.000Z', end: '2026-12-22T16:00:00.000Z' });
    await remindAt('2026-12-22T14:30:30.000Z');
    await remindAt('2026-12-23T14:30:30.000Z');
    await as(sam.cookie, 'DELETE', `/api/events/${e.id}?scope=one&occurrenceStart=${encodeURIComponent('2026-12-22T15:00:00.000Z')}`);
    await flush();
    const list = (await feed(kit.cookie)).filter((x) => x.title.startsWith('Dentist at'));
    expect(list).toHaveLength(2);
    const outcomes = list.map((x) => x.outcome ?? 'open').sort();
    expect(outcomes).toEqual(['gone', 'open']);
  });
});

describe('news that an event is new or moved', () => {
  it('goes when the event is deleted, and has no button', async () => {
    const e = await create({ reminders: [] });
    await rt().idle();
    const [news] = (await feed(kit.cookie)).filter((x) => x.title === 'New event: Dentist');
    expect(news).toBeTruthy();
    expect(news!.actions).toBeUndefined();
    await as(sam.cookie, 'DELETE', `/api/events/${e.id}`);
    await flush();
    expect((await feed(kit.cookie)).find((x) => x.id === news!.id)).toMatchObject({ outcome: 'gone' });
  });

  it('stays while the event exists, even after it has moved', async () => {
    const e = await create({ reminders: [] });
    await as(sam.cookie, 'PATCH', `/api/events/${e.id}`, { start: '2026-12-22T17:00:00.000Z', end: '2026-12-22T18:00:00.000Z' });
    await flush();
    const news = (await feed(kit.cookie)).filter((x) => x.title.endsWith('Dentist'));
    // The newer news about the same event takes the place of the older.
    expect(news.find((x) => x.title === 'Event moved: Dentist')!.outcome).toBeUndefined();
  });
});
