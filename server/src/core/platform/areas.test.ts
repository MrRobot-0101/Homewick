/** The calendar, lists and chores in the activity log, Recently deleted and search. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActivityPage, CalendarEvent, Chore, DeletedItem, LeaderboardEntry, List, ListItem, ListWithItems, SearchResults } from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { as, displayCookie, ok, plus, today } from '../../test/scenario-kit.js';

describe('calendar, lists and chores on the platform', () => {
  let t: TestApp;
  let sam: { member: { id: string; name: string }; cookie: string };
  let jo: { member: { id: string; name: string }; cookie: string };
  let display: string;

  beforeEach(async () => {
    t = await createTestApp();
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
    jo = await t.addMember({ name: 'Jo', role: 'child' });
    display = await displayCookie(t);
  });
  afterEach(() => t.close());

  /** This file's areas only (other areas, sign-ins say, write lines too). */
  const activity = async (cookie = t.cookie) =>
    (await ok<ActivityPage>(t, cookie, 'GET', '/api/activity?limit=100')).entries.filter((e) => ['calendar', 'lists', 'chores'].includes(e.module));
  const trash = async (cookie = t.cookie) => ok<DeletedItem[]>(t, cookie, 'GET', '/api/trash');
  const search = async (cookie: string, q: string) => (await ok<SearchResults>(t, cookie, 'GET', `/api/search?q=${encodeURIComponent(q)}`)).hits;

  describe('calendar', () => {
    it('logs, finds, deletes and puts back an event exactly once', async () => {
      const ev = await ok<CalendarEvent>(t, sam.cookie, 'POST', '/api/events', { title: 'Swimming lesson', location: 'Leisure centre', allDay: true, start: plus(3), end: plus(3), memberIds: [jo.member.id] });
      await ok(t, sam.cookie, 'PATCH', `/api/events/${ev.id}`, { title: 'Swimming gala' });
      const lines = await activity(jo.cookie);
      expect(lines.map((l) => l.summary)).toEqual(['Sam changed “Swimming gala”', 'Sam added “Swimming lesson” to the calendar']);
      expect(lines[0]!.changes).toEqual([{ field: 'Title', from: 'Swimming lesson', to: 'Swimming gala' }]);
      expect(lines[0]!.url).toBe(`/calendar?date=${plus(3)}&event=${ev.id}`);

      const hits = await search(jo.cookie, 'gala');
      expect(hits).toMatchObject([{ module: 'calendar', type: 'event', id: ev.id, title: 'Swimming gala', date: plus(3) }]);
      expect((await search(jo.cookie, 'leisure')).map((h) => h.id)).toEqual([ev.id]);
      expect((await as(t, display, 'GET', '/api/search?q=gala')).status).toBe(403);

      // A child deletes it (it is Jo's event), and may put it back (events are for the whole family).
      await ok(t, jo.cookie, 'DELETE', `/api/events/${ev.id}`);
      expect((await activity())[0]!.summary).toBe('Jo deleted “Swimming gala” from the calendar');
      const [item] = await trash(jo.cookie);
      expect(item).toMatchObject({ module: 'calendar', recordType: 'calendar.event', recordId: ev.id, title: 'Swimming gala', deletedBy: jo.member.id });
      await ok(t, jo.cookie, 'POST', `/api/trash/${item!.id}/restore`);
      const back = await ok<CalendarEvent>(t, t.cookie, 'GET', `/api/events/${ev.id}`);
      expect(back).toMatchObject({ title: 'Swimming gala', location: 'Leisure centre', start: plus(3) });
      expect((await as(t, jo.cookie, 'POST', `/api/trash/${item!.id}/restore`)).status).toBe(404);
      const occ = await ok<unknown[]>(t, t.cookie, 'GET', `/api/events?from=${plus(3)}&to=${plus(3)}`);
      expect(occ).toHaveLength(1);

      // An old snapshot can never bring back a second copy.
      t.app.services.trash!.put({ recordType: 'calendar.event', recordId: ev.id, title: 'Swimming gala', snapshot: { event: { ...back, source: 'local', exdates: [] }, detached: [] }, actor: { memberId: null } });
      const [stale] = await trash();
      expect((await t.api('POST', `/api/trash/${stale!.id}/restore`)).status).toBe(409);
      expect(await ok<unknown[]>(t, t.cookie, 'GET', `/api/events?from=${plus(3)}&to=${plus(3)}`)).toHaveLength(1);
    });

    it('puts back a repeating event with the dates that had been changed on their own', async () => {
      const ev = await ok<CalendarEvent>(t, t.cookie, 'POST', '/api/events', { title: 'Football', allDay: true, start: plus(1), end: plus(1), rrule: 'FREQ=WEEKLY;COUNT=4' });
      await ok(t, t.cookie, 'PATCH', `/api/events/${ev.id}?scope=one&occurrenceStart=${plus(8)}`, { title: 'Football (away)' });
      const before = await ok<{ title: string; occurrenceStart: string }[]>(t, t.cookie, 'GET', `/api/events?from=${plus(0)}&to=${plus(30)}`);
      expect(before).toHaveLength(4);
      await ok(t, t.cookie, 'DELETE', `/api/events/${ev.id}`);
      expect(await ok<unknown[]>(t, t.cookie, 'GET', `/api/events?from=${plus(0)}&to=${plus(30)}`)).toHaveLength(0);
      const [item] = await trash();
      await ok(t, t.cookie, 'POST', `/api/trash/${item!.id}/restore`);
      const after = await ok<{ title: string; occurrenceStart: string }[]>(t, t.cookie, 'GET', `/api/events?from=${plus(0)}&to=${plus(30)}`);
      expect(after.map((o) => [o.title, o.occurrenceStart])).toEqual(before.map((o) => [o.title, o.occurrenceStart]));
    });

    it('removing one date of a series is logged, and that date (not the event) can be put back', async () => {
      const ev = await ok<CalendarEvent>(t, t.cookie, 'POST', '/api/events', { title: 'Piano', allDay: true, start: plus(1), end: plus(1), rrule: 'FREQ=WEEKLY;COUNT=3' });
      await ok(t, t.cookie, 'DELETE', `/api/events/${ev.id}?scope=one&occurrenceStart=${plus(8)}`);
      expect((await trash()).map((d) => [d.recordType, d.title.startsWith('Piano (')])).toEqual([['calendar.dates', true]]);
      expect((await activity())[0]!.summary).toMatch(/^Alex removed .+ from “Piano”$/);
    });
  });

  describe('lists', () => {
    it('logs list changes, keeps shopping quiet, and restores a deleted list with its items', async () => {
      const list = await ok<List>(t, jo.cookie, 'POST', '/api/lists', { name: 'Party', type: 'todo' });
      const balloons = await ok<ListItem>(t, jo.cookie, 'POST', `/api/lists/${list.id}/items`, { text: 'Balloons', assigneeId: sam.member.id });
      await ok(t, jo.cookie, 'POST', `/api/lists/${list.id}/items`, { text: 'Cake' });
      await ok(t, sam.cookie, 'PATCH', `/api/lists/${list.id}/items/${balloons.id}`, { done: true });
      const shopping = (await ok<List[]>(t, t.cookie, 'GET', '/api/lists')).find((l) => l.type === 'shopping')!;
      await ok(t, display, 'POST', `/api/lists/${shopping.id}/items`, { text: 'Milk' });
      expect((await activity()).map((l) => l.summary)).toEqual([
        'Sam ticked off “Balloons” on Party',
        'Jo added “Cake” to Party',
        'Jo added “Balloons” to Party',
        'Jo made a new list, “Party”',
      ]);

      expect((await search(jo.cookie, 'party')).map((h) => [h.type, h.title])).toEqual([['list', 'Party']]);
      expect((await search(jo.cookie, 'cake')).map((h) => [h.type, h.title, h.subtitle, h.url])).toEqual([['item', 'Cake', 'On Party', `/lists/${list.id}`]]);

      // Sam leaves the family while the list is in Recently deleted.
      // Only a grown-up may delete a whole list (audit 0.8.5); a child can still put it back.
      expect((await as(t, jo.cookie, 'DELETE', `/api/lists/${list.id}`)).status).toBe(403);
      await ok(t, sam.cookie, 'DELETE', `/api/lists/${list.id}`);
      expect((await activity())[0]!.summary).toBe('Sam deleted the list “Party” (1 thing still on it)');
      await ok(t, t.cookie, 'DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN });
      const [item] = await trash(jo.cookie);
      expect(item).toMatchObject({ recordType: 'lists.list', title: 'Party' });
      expect((await as(t, display, 'POST', `/api/trash/${item!.id}/restore`)).status).toBe(403);
      await ok(t, jo.cookie, 'POST', `/api/trash/${item!.id}/restore`);
      const back = await ok<ListWithItems>(t, jo.cookie, 'GET', `/api/lists/${list.id}`);
      expect(back.items.map((i) => [i.text, i.done, i.assigneeId, i.doneBy])).toEqual([
        ['Balloons', true, null, null],
        ['Cake', false, null, null],
      ]);
      // Suggestions history came back too.
      expect(await ok<string[]>(t, jo.cookie, 'GET', `/api/lists/${list.id}/suggestions?q=ca`)).toEqual(['Cake']);
      expect((await activity())[0]!.summary).toBe('Jo put back “Party”');
    });

    it('a switched-off lists area drops out of search, activity and Recently deleted', async () => {
      const list = await ok<List>(t, t.cookie, 'POST', '/api/lists', { name: 'Camping kit' });
      await ok(t, t.cookie, 'DELETE', `/api/lists/${list.id}`);
      await ok(t, t.cookie, 'POST', '/api/lists', { name: 'Camping food' });
      await t.api('PATCH', '/api/settings', { disabledModules: ['lists'] });
      expect(await search(t.cookie, 'camping')).toEqual([]);
      expect(await trash()).toEqual([]);
      expect((await activity()).filter((l) => l.module === 'lists')).toEqual([]);
    });
  });

  describe('chores', () => {
    it('logs ticks, and a deleted chore comes back without counting points twice', async () => {
      const chore = await ok<Chore>(t, t.cookie, 'POST', '/api/chores', { title: 'Feed the cat', points: 3, startDate: today() });
      await ok(t, display, 'POST', `/api/chores/${chore.id}/complete`, { date: today(), memberId: jo.member.id });
      const lines = await activity(jo.cookie);
      expect(lines.map((l) => l.summary)).toEqual(['Jo did “Feed the cat” (ticked off by The wall display)', 'Alex added the chore “Feed the cat”']);
      expect(lines[0]!.viaDisplay).toBe(true);

      const board = async () => (await ok<LeaderboardEntry[]>(t, t.cookie, 'GET', '/api/chores/leaderboard')).find((e) => e.memberId === jo.member.id);
      expect(await board()).toMatchObject({ points: 3, completed: 1 });

      expect((await search(jo.cookie, 'cat')).map((h) => h.url)).toEqual(['/chores?view=week']);
      expect((await search(sam.cookie, 'cat')).map((h) => h.url)).toEqual(['/chores/manage']);

      expect((await as(t, jo.cookie, 'DELETE', `/api/chores/${chore.id}`)).status).toBe(403);
      await ok(t, sam.cookie, 'DELETE', `/api/chores/${chore.id}`);
      expect(await trash(jo.cookie)).toEqual([]); // grown-ups put chores back
      const [item] = await trash(sam.cookie);
      expect((await as(t, jo.cookie, 'POST', `/api/trash/${item!.id}/restore`)).status).toBe(404);
      await ok(t, sam.cookie, 'POST', `/api/trash/${item!.id}/restore`);
      expect(await board()).toMatchObject({ points: 3, completed: 1 });
      const sched = await ok<{ choreId: string; done: boolean }[]>(t, t.cookie, 'GET', `/api/chores/schedule?from=${today()}&to=${today()}`);
      expect(sched.filter((o) => o.choreId === chore.id)).toEqual([expect.objectContaining({ done: true })]);
      expect((await as(t, sam.cookie, 'POST', `/api/trash/${item!.id}/restore`)).status).toBe(404);
    });
  });
});
