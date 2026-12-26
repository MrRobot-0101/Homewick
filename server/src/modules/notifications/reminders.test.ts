import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, BinCollection, EventOccurrence } from '@homewick/shared';

const push = vi.hoisted(() => ({
  sendNotification: vi.fn(async (..._args: unknown[]) => ({ statusCode: 201, body: '', headers: {} })),
  generateVAPIDKeys: vi.fn(() => ({ publicKey: `B${'k'.repeat(86)}`, privateKey: 'p'.repeat(43) })),
}));
vi.mock('web-push', () => ({ default: push, ...push }));

import { join } from 'node:path';
import { buildApp } from '../../app.js';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { dueReminders, getRuntime, runReminderTick } from './index.js';

let t: TestApp;

function occurrence(over: Partial<EventOccurrence> & Pick<EventOccurrence, 'id' | 'title' | 'start'>): EventOccurrence {
  const start = over.start;
  return {
    description: '', location: '', categoryId: null, memberIds: [], allDay: false, end: start, rrule: null, exdates: [], reminders: [],
    albumId: null, place: null, guestIds: [], booking: null, source: 'local', feedId: null, createdBy: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    occurrenceId: `${over.id}:${start}`, occurrenceStart: start, occurrenceEnd: over.end ?? start, isRecurring: false, ...over,
  };
}
const collection = (date: string, names: string[]): BinCollection => ({ date, moved: false, bins: names.map((name, i) => ({ id: `bin${i}`, name, color: '#3E8E5A', icon: '♻️' })) });
const iso = (s: string) => new Date(s);
const feed = async () => (await t.api<AppNotification[]>('GET', '/api/notifications')).body;
const settle = () => getRuntime(t.app).idle();
const tickAt = async (when: string) => {
  const due = await runReminderTick(t.app, iso(when));
  await settle();
  return due;
};

beforeEach(async () => {
  push.sendNotification.mockReset();
  push.sendNotification.mockImplementation(async () => ({ statusCode: 201, body: '', headers: {} }));
  t = await createTestApp();
  t.app.services.events = { occurrences: () => [] };
  t.app.services.bins = { upcoming: () => [] };
  t.app.services.chores = { schedule: () => [] };
});
afterEach(async () => {
  await t.close();
  vi.restoreAllMocks();
});

/** June: BST, so 09:00 local is 08:00Z. */
const SCHOOL = occurrence({ id: 'school', title: 'School run', start: '2026-06-10T08:00:00.000Z', reminders: [15], memberIds: [] });

describe('a failed source does not lose a due reminder (release review 02)', () => {
  it('retries the calendar after one failed read and keeps bins working', async () => {
    await t.api('POST', '/api/push/subscriptions', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/alex', expirationTime: null, keys: { p256dh: 'p', auth: 'a' } } });
    let calendarDown = false;
    const occurrences = vi.fn(() => {
      if (calendarDown) throw new Error('calendar read failed');
      return [SCHOOL];
    });
    t.app.services.events = { occurrences };
    // Bins keep working throughout: the evening-before reminder is set for 09:45 local (08:45Z) on 10 June.
    await t.api('PUT', '/api/notifications/prefs', { binReminderTime: '09:45' });
    t.app.services.bins = { upcoming: () => [collection('2026-06-11', ['Recycling'])] };

    await tickAt('2026-06-10T07:44:00.000Z');
    calendarDown = true;
    await tickAt('2026-06-10T07:45:00.000Z'); // 08:45 local: the reminder falls due and the read fails
    expect(await feed()).toEqual([]);
    calendarDown = false;
    await tickAt('2026-06-10T07:46:00.000Z'); // 08:46 local: recovered

    const titles = async () => (await feed()).map((n) => n.title).sort();
    expect(await titles()).toEqual(['School run at 09:00']);
    expect(push.sendNotification).toHaveBeenCalledTimes(1);

    // The other reminder type (bins at 09:45 local = 08:45Z) is not affected, and not duplicated by the retry window.
    await tickAt('2026-06-10T08:45:00.000Z');
    await tickAt('2026-06-10T08:46:00.000Z');
    expect((await feed()).filter((n) => n.kind === 'bin')).toHaveLength(1);
    expect((await feed()).filter((n) => n.kind === 'event')).toHaveLength(1);
  });

  it('reopens the database after a failed read and deduplicates a second overlapping restart', async () => {
    const dataDir = t.app.config.dataDir;
    const config = { dataDir, dbFile: join(dataDir, 'restart.db'), disableJobs: true };
    const first = await createTestApp({ config, edition: 'free' });
    try {
      await first.api('POST', '/api/push/subscriptions', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/restart', expirationTime: null, keys: { p256dh: 'p', auth: 'a' } } });
      first.app.services.events = { occurrences: () => { throw new Error('offline'); } };
      await runReminderTick(first.app, iso('2026-06-10T07:45:00Z'));
      // The main checkpoint moved on. Only the failed source knows it owes us 07:45.
      getRuntime(first.app).store.setState('reminders.lastTick', '2026-06-10T07:45:00Z');
    } finally {
      await first.close();
    }
    for (const minute of [46, 47]) {
      const app = await buildApp(config);
      try {
        app.services.events = { occurrences: () => [SCHOOL] };
        const sent = await runReminderTick(app, iso(`2026-06-10T07:${minute}:00Z`));
        await getRuntime(app).idle();
        expect(sent.filter((r) => r.kind === 'event')).toHaveLength(minute === 46 ? 1 : 0);
        const res = await app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: first.cookie } });
        expect(res.statusCode).toBe(200);
        expect((res.json() as AppNotification[]).filter((r) => r.kind === 'event')).toHaveLength(1);
        expect(push.sendNotification).toHaveBeenCalledTimes(1);
        getRuntime(app).store.setState('reminders.lastTick', '2026-06-10T07:44:00Z');
      } finally {
        await app.close();
      }
    }
  });

  it('keeps retrying while the source stays down, and does not send other types twice meanwhile', async () => {
    t.app.services.events = { occurrences: () => { throw new Error('down'); } };
    t.app.services.bins = { upcoming: () => [collection('2026-06-11', ['Recycling'])] };
    await t.api('PUT', '/api/notifications/prefs', { binReminderTime: '08:45' }); // evening before at 08:45 local = 07:45Z
    await tickAt('2026-06-10T07:44:00.000Z');
    await tickAt('2026-06-10T07:45:00.000Z');
    await tickAt('2026-06-10T07:46:00.000Z');
    await tickAt('2026-06-10T07:47:00.000Z');
    expect((await feed()).map((n) => n.kind)).toEqual(['bin']);
    t.app.services.events = { occurrences: () => [SCHOOL] };
    await tickAt('2026-06-10T07:48:00.000Z');
    expect((await feed()).map((n) => n.title).sort()).toEqual(['Bins tomorrow: Recycling', 'School run at 09:00']); // late by three minutes: wall-clock wording
    await tickAt('2026-06-10T07:49:00.000Z');
    expect(await feed()).toHaveLength(2);
  });

  it('retries a reminder whose notification could not be stored', async () => {
    t.app.services.events = { occurrences: () => [SCHOOL] };
    const rt = getRuntime(t.app);
    const real = rt.store.insertNotification;
    let failing = true;
    rt.store.insertNotification = ((...args: Parameters<typeof real>) => {
      if (failing) throw new Error('database is locked');
      return real(...args);
    }) as typeof real;
    await tickAt('2026-06-10T07:44:00.000Z');
    await tickAt('2026-06-10T07:45:00.000Z');
    await tickAt('2026-06-10T07:47:00.000Z');
    expect(await feed()).toEqual([]);
    failing = false;
    await tickAt('2026-06-10T07:48:00.000Z');
    expect((await feed()).map((n) => n.title)).toEqual(['School run at 09:00']);
    await tickAt('2026-06-10T07:49:00.000Z');
    expect(await feed()).toHaveLength(1);
  });
});

describe('late alerts use the start time, not the original countdown (release review 03)', () => {
  const titleAt = async (when: string, ev = SCHOOL) => {
    t.app.services.events = { occurrences: () => [ev] };
    const out = dueReminders(t.app, iso('2026-06-10T07:44:00.000Z'), iso(when), { sentAt: iso(when) });
    return out.map((r) => r.title);
  };

  it('uses a stable time even when queued on time', async () => {
    expect(await titleAt('2026-06-10T07:45:20.000Z')).toEqual(['School run at 09:00']);
  });
  it.each([['07:45:00', 2700], ['08:29:50', 10], ['08:30:00', 0]] as const)('bounds the queued push lifetime at %s', async (time, ttl) => {
    await t.api('POST', '/api/push/subscriptions', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/boundary', expirationTime: null, keys: { p256dh: 'p', auth: 'a' } } });
    t.app.services.events = { occurrences: () => [SCHOOL] };
    await tickAt('2026-06-10T07:44:00Z');
    await tickAt('2026-06-10T' + time + 'Z');
    expect(push.sendNotification).toHaveBeenCalledTimes(ttl ? 1 : 0);
    if (ttl) {
      const [, payload, options] = push.sendNotification.mock.calls[0]!;
      expect(options).toMatchObject({ TTL: ttl });
      expect(JSON.parse(String(payload)).body).toBe('Wed 10 Jun at 09:00');
      expect(JSON.parse(String(payload)).title).not.toContain('in 15 minutes');
    }
  });
  it('says "at 09:00" when late but before the start, "started at" once begun, and drops it when stale', async () => {
    expect(await titleAt('2026-06-10T07:55:00.000Z')).toEqual(['School run at 09:00']); // five minutes before
    expect(await titleAt('2026-06-10T08:10:00.000Z')).toEqual(['School run started at 09:00']); // ten minutes after
    expect(await titleAt('2026-06-10T08:29:00.000Z')).toEqual(['School run started at 09:00']);
    expect(await titleAt('2026-06-10T08:31:00.000Z')).toEqual([]); // more than 30 minutes after the start: expired
  });
  it('drops an alert for yesterday and anything past the two-hour catch-up limit', async () => {
    expect(await titleAt('2026-06-11T08:10:00.000Z')).toEqual([]);
    const events = [SCHOOL];
    t.app.services.events = { occurrences: () => events };
    await runReminderTick(t.app, iso('2026-06-10T01:00:00.000Z'));
    expect(await runReminderTick(t.app, iso('2026-06-10T10:10:00.000Z'))).toEqual([]); // due at 07:45Z, 2h25 earlier: past the catch-up limit
  });
  it('uses the household time format and says which day when it is not today', async () => {
    t.app.settings.patch({ timeFormat: '12h' } as never);
    expect(await titleAt('2026-06-10T08:10:00.000Z')).toEqual(['School run started at 9:00 am']);
    t.app.settings.patch({ timeFormat: '24h' } as never);
    const tomorrow = occurrence({ id: 'early', title: 'Flight', start: '2026-06-11T05:00:00.000Z', reminders: [180] }); // due 02:00Z on the 11th
    t.app.services.events = { occurrences: () => [tomorrow] };
    const late = dueReminders(t.app, iso('2026-06-10T22:30:00.000Z'), iso('2026-06-10T23:30:00.000Z'), { sentAt: iso('2026-06-10T23:30:00.000Z') });
    expect(late).toEqual([]); // fire time is after the window: nothing yet
    const day = dueReminders(t.app, iso('2026-06-11T01:50:00.000Z'), iso('2026-06-11T02:20:00.000Z'), { sentAt: iso('2026-06-11T02:20:00.000Z') });
    expect(day.map((r) => r.title)).toEqual(['Flight at 06:00']);
    expect(day[0].body).toBe('Thu 11 Jun at 06:00');
  });
  it('is right across the UK clock changes', async () => {
    // 29 March 2026: clocks go forward at 01:00Z. A 10:00 local event is 09:00Z.
    const spring = occurrence({ id: 's', title: 'Church', start: '2026-03-29T09:00:00.000Z', reminders: [15] });
    const springOut = (when: string) => dueReminders(t.app, iso('2026-03-29T08:40:00.000Z'), iso(when), { sentAt: iso(when) }).map((r) => r.title);
    t.app.services.events = { occurrences: () => [spring] };
    expect(springOut('2026-03-29T08:45:10.000Z')).toEqual(['Church at 10:00']);
    expect(springOut('2026-03-29T08:58:00.000Z')).toEqual(['Church at 10:00']);
    expect(springOut('2026-03-29T09:10:00.000Z')).toEqual(['Church started at 10:00']);
    // 25 October 2026: clocks go back at 01:00Z. A 09:00 local event is 09:00Z.
    const autumn = occurrence({ id: 'a', title: 'Church', start: '2026-10-25T09:00:00.000Z', reminders: [15] });
    t.app.services.events = { occurrences: () => [autumn] };
    const autumnOut = (when: string) => dueReminders(t.app, iso('2026-10-25T08:40:00.000Z'), iso(when), { sentAt: iso(when) }).map((r) => r.title);
    expect(autumnOut('2026-10-25T08:45:10.000Z')).toEqual(['Church at 09:00']);
    expect(autumnOut('2026-10-25T08:58:00.000Z')).toEqual(['Church at 09:00']);
    expect(autumnOut('2026-10-25T09:10:00.000Z')).toEqual(['Church started at 09:00']);
    // An event just after the change, 01:30 local on 29 March does not exist; 02:30 local is 01:30Z.
    const early = occurrence({ id: 'e', title: 'Early start', start: '2026-03-29T01:30:00.000Z', reminders: [0] });
    t.app.services.events = { occurrences: () => [early] };
    expect(dueReminders(t.app, iso('2026-03-29T01:20:00.000Z'), iso('2026-03-29T01:40:00.000Z'), { sentAt: iso('2026-03-29T01:40:00.000Z') }).map((r) => r.title)).toEqual(['Early start started at 02:30']);
  });
  it('keeps the all-day event date accurate if delivered after midnight', async () => {
    const sports = occurrence({ id: 'sd', title: 'Sports day', allDay: true, start: '2026-06-11', end: '2026-06-11', reminders: [900] }); // due 18:00 on the 10th
    t.app.services.events = { occurrences: () => [sports] };
    const onTime = dueReminders(t.app, iso('2026-06-10T16:50:00.000Z'), iso('2026-06-10T17:00:30.000Z'), { sentAt: iso('2026-06-10T17:00:30.000Z') });
    expect(onTime.map((r) => r.title)).toEqual(['Sports day Thu 11 Jun']);
    const lateSameDay = dueReminders(t.app, iso('2026-06-10T16:50:00.000Z'), iso('2026-06-10T18:30:00.000Z'), { sentAt: iso('2026-06-10T18:30:00.000Z') });
    expect(lateSameDay.map((r) => r.title)).toEqual(['Sports day Thu 11 Jun']);
    const afterMidnight = dueReminders(t.app, iso('2026-06-10T16:50:00.000Z'), iso('2026-06-10T23:30:00.000Z'), { sentAt: iso('2026-06-10T23:30:00.000Z') });
    expect(afterMidnight.map((r) => r.title)).toEqual(['Sports day Thu 11 Jun']); // 00:30 local on the day
    const afterTheDay = dueReminders(t.app, iso('2026-06-10T16:50:00.000Z'), iso('2026-06-12T09:00:00.000Z'), { sentAt: iso('2026-06-12T09:00:00.000Z') });
    expect(afterTheDay).toEqual([]);
  });
});

describe('a switched-off Chores area', () => {
  it('is left out of the digest, the chore reminder and what is coming up', async () => {
    await t.api('PUT', '/api/notifications/prefs', { dailyDigest: true, dailyDigestTime: '07:00', choreReminders: true });
    t.app.services.chores = {
      schedule: (day: string) => [{ id: `c1:${day}`, choreId: 'c1', title: 'Water the plants', icon: '🪴', points: 1, date: day, assigneeId: t.admin.id, done: false, doneBy: null, doneAt: null }],
    };
    const window = () => dueReminders(t.app, iso('2026-06-10T00:00:00.000Z'), iso('2026-06-10T23:00:00.000Z'));
    expect(window().map((r) => r.kind)).toEqual(['digest', 'chore']);
    expect((await t.api('PATCH', '/api/settings', { disabledModules: ['chores'] })).status).toBe(200);
    expect(window().map((r) => r.kind)).toEqual(['digest']);
    expect(window()[0].body).not.toContain('Water the plants');
  });
});
