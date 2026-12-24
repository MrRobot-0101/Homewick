import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BinCollection, ChoreOccurrence, EventOccurrence } from '@homewick/shared';

const push = vi.hoisted(() => ({
  sendNotification: vi.fn(async (..._args: unknown[]) => ({ statusCode: 201, body: '', headers: {} })),
  generateVAPIDKeys: vi.fn(() => ({ publicKey: `B${'k'.repeat(86)}`, privateKey: 'p'.repeat(43) })),
}));
vi.mock('web-push', () => ({ default: push, ...push }));

import { createTestApp, type TestApp } from '../../test/helpers.js';
import { dueReminders } from './index.js';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  t.app.services.events = { occurrences: () => [] };
  t.app.services.bins = { upcoming: () => [] };
  t.app.services.chores = { schedule: () => [] };
});
afterEach(() => t.close());

const chore = (over: Partial<ChoreOccurrence>): ChoreOccurrence => ({
  id: 'c1:2026-03-29', choreId: 'c1', title: 'Hoover', icon: '🧹', points: 1, date: '2026-03-29', assigneeId: t.admin.id, done: false, doneBy: null, doneAt: null, ...over,
});
const around = (day: string, hour: number) => [new Date(`${day}T${String(hour - 1).padStart(2, '0')}:59:00.000Z`), new Date(`${day}T${String(hour).padStart(2, '0')}:00:30.000Z`)] as const;

describe('what the timed reminders are about', () => {
  it('names the one chore, and ends the day it was for, even on the day the clocks go forward', async () => {
    t.app.services.chores = { schedule: (from) => [chore({ date: from })] };
    // 16:00 BST on 29 March 2026 is 15:00Z, and the day is 23 hours long.
    const [r] = dueReminders(t.app, ...around('2026-03-29', 15)).filter((x) => x.kind === 'chore');
    expect(r).toMatchObject({ about: { type: 'chore', id: 'c1', date: '2026-03-29', slot: t.admin.id }, expiresAt: '2026-03-29T23:00:00.000Z' });
  });

  it('ends the day the clocks go back at midnight local time, a 25 hour day', async () => {
    t.app.services.chores = { schedule: (from) => [chore({ date: from }), chore({ date: from, choreId: 'c2', id: 'c2:x', title: 'Dusting' })] };
    const [r] = dueReminders(t.app, ...around('2026-10-25', 16)).filter((x) => x.kind === 'chore');
    expect(r).toMatchObject({ about: { type: 'chores-day', id: t.admin.id, date: '2026-10-25' }, expiresAt: '2026-10-26T00:00:00.000Z' });
    expect(r!.about).not.toHaveProperty('slot');
  });

  it('names nothing about other people’s chores or finished ones', async () => {
    t.app.services.chores = { schedule: (from) => [chore({ date: from, done: true }), chore({ date: from, assigneeId: null })] };
    expect(dueReminders(t.app, ...around('2026-03-29', 15)).filter((x) => x.kind === 'chore')).toEqual([]);
  });

  it('names the occurrence of an event, so a later reminder for it takes the place of an earlier one', async () => {
    const start = '2026-06-10T08:00:00.000Z';
    const occ: EventOccurrence = {
      id: 'ev1', title: 'School run', description: '', location: '', categoryId: null, memberIds: [], allDay: false, start, end: start, rrule: null, exdates: [], reminders: [15, 60],
      albumId: null, place: null, guestIds: [], booking: null, source: 'local', feedId: null, createdBy: null, createdAt: start, updatedAt: start,
      occurrenceId: `ev1:${start}`, occurrenceStart: start, occurrenceEnd: start, isRecurring: false,
    };
    t.app.services.events = { occurrences: () => [occ] };
    const list = dueReminders(t.app, new Date('2026-06-10T06:00:00.000Z'), new Date('2026-06-10T08:00:00.000Z')).filter((x) => x.kind === 'event');
    expect(list).toHaveLength(2);
    for (const r of list) expect(r).toMatchObject({ about: { type: 'event', id: 'ev1', date: start }, expiresAt: '2026-06-10T08:30:00.000Z' });
    expect(new Set(list.map((r) => r.id)).size).toBe(2); // each still has its own key
  });

  it('names the collection, runs out at noon on its day, and is left out once the bins are out', async () => {
    const c = (putOut?: BinCollection['putOut']): BinCollection => ({ date: '2026-07-14', moved: false, bins: [{ id: 'b', name: 'Green', color: '#000000', icon: '♻️' }], ...(putOut ? { putOut } : {}) });
    t.app.services.bins = { upcoming: () => [c()] };
    await t.api('PUT', '/api/notifications/prefs', { binReminderTime: '18:00' });
    const window = [new Date('2026-07-13T16:59:00.000Z'), new Date('2026-07-13T17:00:30.000Z')] as const; // 18:00 BST
    const [r] = dueReminders(t.app, ...window).filter((x) => x.kind === 'bin');
    expect(r).toMatchObject({ about: { type: 'bins-out', id: 'bins', date: '2026-07-14' }, expiresAt: '2026-07-14T11:00:00.000Z' });
    t.app.services.bins = { upcoming: () => [c({ by: t.admin.id, at: '2026-07-13T16:00:00.000Z' })] };
    expect(dueReminders(t.app, ...window).filter((x) => x.kind === 'bin')).toEqual([]);
  });

  it('lets the digest run out at the end of its day', async () => {
    await t.api('PUT', '/api/notifications/prefs', { dailyDigest: true, dailyDigestTime: '07:00' });
    const [r] = dueReminders(t.app, new Date('2026-12-21T06:59:00.000Z'), new Date('2026-12-21T07:00:30.000Z')).filter((x) => x.kind === 'digest');
    expect(r).toMatchObject({ expiresAt: '2026-12-22T00:00:00.000Z' });
    expect(r!.about).toBeUndefined();
  });
});
