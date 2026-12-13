/**
 * The rest of the 0.8.5 audit fixes for Today, Calendar, Lists, Chores, Bin days, Search and Notifications:
 * the small pure helpers the web uses, and the server changes (jobs reach the person given them, bin days
 * can be found and their changes are logged, a person's name finds their events).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mayDeleteEvent, type ActivityEntry, type AgendaItem, type AppNotification, type Bin, type ChoreOccurrence, type List, type ListItem, type SearchResults } from '@homewick/shared';
import { localDate } from '../core/util.js';
import { dueTitle } from '../modules/renewals/index.js';
import { nearDuplicate, splitShoppingText } from '../../../web/src/features/lists/text';
import { groupNotifications } from '../../../web/src/features/notifications/group';
import { lostRace } from '../../../web/src/features/chores/race';
import { relativeDay } from '../../../web/src/features/settings/home/relativeDay';
import { createTestApp, type TestApp } from './helpers.js';

const note = (over: Partial<AppNotification>): AppNotification =>
  ({ id: Math.random().toString(36).slice(2), kind: 'chore', title: '', body: '', url: '/', createdAt: '2026-12-12T10:00:00.000Z', read: false, ...over }) as AppNotification;

describe('small helpers', () => {
  it('splits "milk, 6 eggs, bread" into three things', () => {
    expect(splitShoppingText('milk, 6 eggs , bread')).toEqual(['milk', '6 eggs', 'bread']);
    expect(splitShoppingText('Kitchen roll, cat litter;mince 500g\n')).toEqual(['Kitchen roll', 'cat litter', 'mince 500g']);
    expect(splitShoppingText('  , ,')).toEqual([]);
  });

  it('spots a near-duplicate but not an exact one', () => {
    expect(nearDuplicate('milk', ['Semi-skimmed milk', 'Bread'])).toBe('Semi-skimmed milk');
    expect(nearDuplicate('Milk', ['milk'])).toBeNull();
    expect(nearDuplicate('eggs', ['Bread'])).toBeNull();
  });

  it('groups a flood of chore and new-event notifications', () => {
    const rows = groupNotifications([
      note({ title: 'Finn finished a chore', body: 'Tidy room · 5 points' }),
      note({ title: 'Maya finished a chore', body: 'Feed Biscuit · 2 points', read: true }),
      note({ title: 'Finn finished a chore', body: 'Lay the table · 2 points' }),
      note({ kind: 'event', title: 'New event: Parents evening' }),
      note({ kind: 'event', title: 'New event: Swimming' }),
      note({ kind: 'event', title: 'Event moved: Dentist' }),
    ]);
    expect(rows.map((r) => r.title)).toEqual(['Maya and Finn finished 3 chores', '2 new events on the calendar', 'Event moved: Dentist']);
    expect(rows[0]).toMatchObject({ count: 3, url: '/chores', read: false, body: 'Tidy room, Feed Biscuit and Lay the table' });
    expect(rows[0].ids).toHaveLength(3);
  });

  it('does not say "ends renews"', () => {
    expect(dueTitle('Broadband contract ends', 'renews')).toBe('Broadband contract ends');
    expect(dueTitle('Car insurance', 'renews')).toBe('Car insurance renews');
  });

  it('says who got to a chore first', () => {
    const won = { done: true, doneBy: 'jess' } as ChoreOccurrence;
    const names = new Map([['jess', { name: 'Jess' }]]);
    expect(lostRace(won, true, 'finn', names)).toBe('Jess got there first');
    expect(lostRace(won, true, 'jess', names)).toBeNull();
    expect(lostRace(won, false, 'finn', names)).toBeNull();
  });

  it('gives bin days their own words, not "in 3 weeks" for 19 days', () => {
    expect(relativeDay('2026-12-31', '2026-12-12')).toBe('in 19 days');
    expect(relativeDay('2027-01-02', '2026-12-12')).toBe('in 3 weeks');
    expect(relativeDay('2026-12-13', '2026-12-12')).toBe('tomorrow');
  });

  it('lets grown-ups delete any event, and children only their own or ones they are on', () => {
    const e = { createdBy: 'kate', memberIds: ['kate', 'tom'] };
    expect(mayDeleteEvent(e, { role: 'adult', memberId: 'tom' })).toBe(true);
    expect(mayDeleteEvent(e, { role: 'child', memberId: 'finn' })).toBe(false);
    expect(mayDeleteEvent({ createdBy: 'kate', memberIds: [] }, { role: 'child', memberId: 'finn' })).toBe(false);
    expect(mayDeleteEvent({ createdBy: 'finn', memberIds: [] }, { role: 'child', memberId: 'finn' })).toBe(true);
    expect(mayDeleteEvent({ createdBy: 'kate', memberIds: ['finn'] }, { role: 'child', memberId: 'finn' })).toBe(true);
    expect(mayDeleteEvent(e, { role: 'display', memberId: null })).toBe(false);
  });
});

/* ───────────────────────── With the server ───────────────────────── */

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});
const as = (cookie: string) => async <T = any>(method: Method, url: string, body?: unknown) => {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined && { payload: body as object }) });
  return { status: res.statusCode, body: res.json() as T };
};
const plusDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe('jobs given to someone on a to-do list', () => {
  it('tells them and puts the job in Coming up', async () => {
    const jess = await t.addMember({ name: 'Jess' });
    const today = localDate(t.app.settings.get().timezone);
    const tomorrow = plusDays(today, 1);
    const list = (await t.api<List>('POST', '/api/lists', { name: 'To-do', type: 'todo' })).body;
    const item = (await t.api<ListItem>('POST', `/api/lists/${list.id}/items`, { text: 'Clear out the garage', assigneeId: jess.member.id, dueDate: tomorrow })).body;
    expect(item.assigneeId).toBe(jess.member.id);

    await new Promise((r) => setTimeout(r, 20));
    const inbox = (await as(jess.cookie)<AppNotification[]>('GET', '/api/notifications')).body;
    expect(inbox.find((n) => n.title.includes('gave you a job: Clear out the garage'))).toMatchObject({ kind: 'list', body: 'On To-do · due tomorrow', url: `/lists/${list.id}` });

    const agenda = (await as(jess.cookie)<AgendaItem[]>('GET', `/api/agenda?from=${today}&to=${plusDays(today, 14)}`)).body;
    expect(agenda.find((a) => a.id === `job-${item.id}`)).toMatchObject({ title: 'Clear out the garage', date: tomorrow, detail: expect.stringContaining('Jess’s job') });

    // Once it's done it leaves Coming up.
    await t.api('PATCH', `/api/lists/${list.id}/items/${item.id}`, { done: true });
    const after = (await as(jess.cookie)<AgendaItem[]>('GET', `/api/agenda?from=${today}&to=${plusDays(today, 14)}`)).body;
    expect(after.find((a) => a.id === `job-${item.id}`)).toBeUndefined();
  });

  it('does not notify for shopping items or jobs you give yourself', async () => {
    const shop = (await t.api<List>('POST', '/api/lists', { name: 'Shopping', type: 'shopping' })).body;
    await t.api('POST', `/api/lists/${shop.id}/items`, { text: 'Bread', assigneeId: t.admin.id });
    const todo = (await t.api<List>('POST', '/api/lists', { name: 'Jobs', type: 'todo' })).body;
    await t.api('POST', `/api/lists/${todo.id}/items`, { text: 'Fix the gate', assigneeId: t.admin.id });
    await new Promise((r) => setTimeout(r, 20));
    const inbox = (await t.api<AppNotification[]>('GET', '/api/notifications')).body;
    expect(inbox.filter((n) => n.title.includes('gave you a job'))).toEqual([]);
  });
});

describe('bin days', () => {
  it('can be found in search, and changes to a collection are logged', async () => {
    const bin = (await t.api<Bin>('POST', '/api/bins', { name: 'Recycling', rrule: 'FREQ=WEEKLY;BYDAY=TH', startDate: '2026-12-03' })).body;
    for (const q of ['bin', 'bins', 'recycling']) {
      const res = (await t.api<SearchResults>('GET', `/api/search?q=${q}`)).body;
      expect(res.hits.find((h) => h.module === 'bins'), q).toMatchObject({ title: 'Recycling bin', url: '/settings/bins', subtitle: expect.stringMatching(/^Next out (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d+ \w{3}$/) });
    }

    const nextThursday = (await t.api<{ date: string }[]>('GET', '/api/bins/upcoming?days=14')).body[0].date;
    await t.api('POST', '/api/bins/overrides', { binId: bin.id, originalDate: nextThursday, newDate: plusDays(nextThursday, 1) });
    const log = (await t.api<{ entries: ActivityEntry[] }>('GET', '/api/activity')).body;
    expect(log.entries.find((e) => e.module === 'bins')?.summary).toMatch(/moved the Recycling collection from \w{3} \d+ \w{3} to \w{3} \d+ \w{3}/);
  });
});

describe('search', () => {
  it('finds a person’s upcoming events by their name', async () => {
    const finn = await t.addMember({ name: 'Finn', role: 'child' });
    const soon = new Date(Date.now() + 3 * 86_400_000);
    soon.setUTCHours(16, 0, 0, 0);
    await t.api('POST', '/api/events', { title: 'Football practice', memberIds: [finn.member.id], start: soon.toISOString(), end: new Date(soon.getTime() + 3_600_000).toISOString() });
    await t.api('POST', '/api/events', { title: 'Book club', start: soon.toISOString(), end: new Date(soon.getTime() + 3_600_000).toISOString() });
    const hits = (await t.api<SearchResults>('GET', '/api/search?q=finn')).body.hits.filter((h) => h.module === 'calendar');
    expect(hits.map((h) => h.title)).toEqual(['Football practice']);
  });
});
