import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent, CalendarFeed, Category, EventOccurrence } from '@homewick/shared';
import { createTestApp, TEST_PIN, type TestApp, withoutIdsOrTimes } from '../../test/helpers.js';
import { countBound, expand, lastOccurrence, normaliseRule, withRepeatBudget, MAX_RULE_LENGTH, TooMuchRepeating } from './recurrence.js';
import { calendarHooks } from './hooks.js';
import { parseIcs, vtimezone } from './ics.js';
import { isPrivateAddress } from './net.js';
import { isValidTimezone } from './time.js';
import { routeOutboundThroughFetch } from '../../test/outbound-fetch.js';

// Requests the server makes to outside addresses go to whatever `fetch` is stubbed as in these tests.
routeOutboundThroughFetch();

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: dns.lookup, default: { lookup: dns.lookup } }));

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

let t: TestApp;
let published: string[];

beforeEach(async () => {
  t = await createTestApp();
  published = [];
  const publish = t.app.bus.publish.bind(t.app.bus);
  t.app.bus.publish = (topic) => {
    published.push(topic);
    publish(topic);
  };
  dns.lookup.mockReset();
  dns.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await t.close();
});

/** Call the API as someone other than the admin. */
function as(cookie: string) {
  return async <T = any>(method: Method, url: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
    let parsed: unknown;
    try {
      parsed = res.json();
    } catch {
      parsed = res.body;
    }
    return { status: res.statusCode, body: parsed as T };
  };
}

async function displayCookie(): Promise<string> {
  return (await t.pairDisplay('Hall')).cookie;
}

const list = async (from: string, to: string, extra = ''): Promise<EventOccurrence[]> => {
  const res = await t.api<EventOccurrence[]>('GET', `/api/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${extra}`);
  expect(res.status).toBe(200);
  return res.body;
};
const starts = (occurrences: EventOccurrence[]): string[] => occurrences.map((o) => o.occurrenceStart);

async function create(input: Record<string, unknown>): Promise<CalendarEvent> {
  const res = await t.api<CalendarEvent>('POST', '/api/events', input);
  expect(res.status).toBe(200);
  return res.body;
}

/** A weekly Tuesday 09:00 (London) series starting 3 March 2026, while the UK is on GMT. */
const weekly = (extra: Record<string, unknown> = {}) =>
  create({ title: 'Swimming', start: '2026-03-03T09:00:00.000Z', end: '2026-03-03T10:00:00.000Z', rrule: 'FREQ=WEEKLY;BYDAY=TU', ...extra });

const enc = encodeURIComponent;

/** The household's first calendar address: an admin makes it, with their PIN. */
const makeLink = () => t.api<{ icsUrl: string; webcalUrl: string }>('POST', '/api/calendar/export/rotate', { parentPin: TEST_PIN });

/* ───────────────────────────── Categories ───────────────────────────── */

describe('categories', () => {
  it('seeds sensible defaults in order', async () => {
    const res = await t.api<Category[]>('GET', '/api/categories');
    expect(res.status).toBe(200);
    expect(res.body.map((c) => c.name)).toEqual(['Family', 'School', 'Work', 'Health', 'Sports & clubs', 'Social', 'Travel', 'Birthdays', 'Home']);
    for (const c of res.body) {
      expect(c.color).toMatch(/^#[0-9A-F]{6}$/i);
      expect(c.icon.length).toBeGreaterThan(0);
    }
  });

  it('lets adults create, edit and delete; events fall back to no category', async () => {
    const made = await t.api<Category>('POST', '/api/categories', { name: 'Music', color: '#123456', icon: '🎻' });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ name: 'Music', color: '#123456', icon: '🎻', sortOrder: 9 });

    const event = await create({ title: 'Violin', start: '2026-05-01T16:00:00.000Z', end: '2026-05-01T17:00:00.000Z', categoryId: made.body.id });
    expect(event.categoryId).toBe(made.body.id);

    const edited = await t.api<Category>('PATCH', `/api/categories/${made.body.id}`, { name: 'Music lessons', sortOrder: 2 });
    expect(edited.body).toMatchObject({ id: made.body.id, name: 'Music lessons', color: '#123456', sortOrder: 2 });

    published.length = 0;
    expect((await t.api('DELETE', `/api/categories/${made.body.id}`)).body).toEqual({ ok: true });
    expect(published).toEqual(expect.arrayContaining(['categories', 'events']));
    expect((await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body.categoryId).toBeNull();
    expect((await t.api('DELETE', `/api/categories/${made.body.id}`)).status).toBe(404);
    expect((await t.api('PATCH', '/api/categories/nope', { name: 'x' })).status).toBe(404);
  });

  it('validates input and keeps children out of category management', async () => {
    expect((await t.api('POST', '/api/categories', { name: '' })).status).toBe(400);
    expect((await t.api('POST', '/api/categories', { name: 'Bad', color: 'red' })).status).toBe(400);

    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const api = as(child.cookie);
    expect((await api('GET', '/api/categories')).status).toBe(200);
    expect((await api('POST', '/api/categories', { name: 'Sweets' })).status).toBe(403);
    expect((await api('PATCH', '/api/categories/cat-family', { name: 'Mine' })).status).toBe(403);
    expect((await api('DELETE', '/api/categories/cat-family')).status).toBe(403);

    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    expect((await as(adult.cookie)('POST', '/api/categories', { name: 'Garden' })).status).toBe(200);
  });
});

/* ──────────────────────────────── Events ────────────────────────────── */

describe('events CRUD', () => {
  it('takes an album only by an id', async () => {
    const base = { title: 'Party', start: '2026-06-10T15:00:00+01:00', end: '2026-06-10T16:00:00+01:00' };
    for (const albumId of ['../discover/offers?offer=x', 'a/b', '..', '.']) {
      expect((await t.api('POST', '/api/events', { ...base, albumId })).status, albumId).toBe(400);
    }
    const event = (await t.api<CalendarEvent>('POST', '/api/events', { ...base, albumId: 'V1StGXR8_Z5jdH' })).body;
    expect(event.albumId).toBe('V1StGXR8_Z5jdH');
    expect((await t.api('PATCH', `/api/events/${event.id}`, { albumId: '../lists' })).status).toBe(400);
  });

  it('does not send the link to a private album, to anyone', async () => {
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const album = (await t.api<{ id: string }>('POST', '/api/albums', { title: 'Surprise', private: true })).body;
    const made = (await t.api<CalendarEvent>('POST', '/api/events', { title: 'Party', start: '2026-06-10T14:00:00.000Z', end: '2026-06-10T15:00:00.000Z', albumId: album.id })).body;
    expect(made.albumId).toBeNull();
    const seen = async () => {
      const read = async (url: string) => (await t.app.inject({ method: 'GET', url, headers: { cookie: child.cookie } })).json() as CalendarEvent | CalendarEvent[];
      return [((await read(`/api/events/${made.id}`)) as CalendarEvent).albumId, ((await read('/api/events?from=2026-06-10&to=2026-06-10')) as CalendarEvent[])[0].albumId];
    };
    expect(await seen()).toEqual([null, null]);
    // Shared with the family, the link shows again.
    expect((await t.api('PATCH', `/api/albums/${album.id}`, { private: false })).status).toBe(200);
    expect(await seen()).toEqual([album.id, album.id]);
  });

  it('creates, reads, updates and deletes a timed event', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    published.length = 0;
    const event = await create({
      title: '  Dentist ',
      description: 'Check-up',
      location: 'High Street',
      categoryId: 'cat-health',
      memberIds: [sam.member.id, sam.member.id],
      start: '2026-06-10T15:00:00+01:00',
      end: '2026-06-10T15:30:00+01:00',
      reminders: [60, 10, 10],
      albumId: 'album-1',
    });
    expect(event).toMatchObject({
      title: 'Dentist',
      description: 'Check-up',
      location: 'High Street',
      categoryId: 'cat-health',
      memberIds: [sam.member.id],
      allDay: false,
      start: '2026-06-10T14:00:00.000Z',
      end: '2026-06-10T14:30:00.000Z',
      rrule: null,
      exdates: [],
      reminders: [10, 60],
      albumId: 'album-1',
      source: 'local',
      feedId: null,
      createdBy: t.admin.id,
    });
    expect(published).toContain('events');
    // Exactly the contract's keys — no internals leak.
    expect(Object.keys(event).sort()).toEqual(
      [
        'albumId', 'allDay', 'booking', 'categoryId', 'createdAt', 'createdBy', 'description', 'end', 'exdates', 'feedId', 'id',
        'guestIds', 'location', 'memberIds', 'place', 'reminders', 'rrule', 'source', 'start', 'title', 'updatedAt',
      ].sort(),
    );

    expect((await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body).toEqual(event);

    const patched = await t.api<CalendarEvent>('PATCH', `/api/events/${event.id}`, { title: 'Dentist (Sam)', memberIds: [] });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ title: 'Dentist (Sam)', memberIds: [], start: event.start, location: 'High Street' });

    const occ = await list('2026-06-10', '2026-06-10');
    expect(occ).toHaveLength(1);
    expect(occ[0]).toMatchObject({
      id: event.id,
      occurrenceId: `${event.id}:2026-06-10T14:00:00.000Z`,
      occurrenceStart: '2026-06-10T14:00:00.000Z',
      occurrenceEnd: '2026-06-10T14:30:00.000Z',
      isRecurring: false,
    });

    expect((await t.api('DELETE', `/api/events/${event.id}`)).body).toMatchObject({ ok: true });
    expect((await t.api('GET', `/api/events/${event.id}`)).status).toBe(404);
    expect((await t.api('DELETE', `/api/events/${event.id}`)).status).toBe(404);
    expect(await list('2026-06-10', '2026-06-10')).toEqual([]);
  });

  it('records who created an event, including children', async () => {
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const res = await as(child.cookie)<CalendarEvent>('POST', '/api/events', { title: 'Sleepover', allDay: true, start: '2026-07-03', end: '2026-07-04' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ createdBy: child.member.id, allDay: true, start: '2026-07-03', end: '2026-07-04' });
  });

  it('rejects bad input', async () => {
    const bad = async (input: Record<string, unknown>) => (await t.api('POST', '/api/events', input)).status;
    const ok = { title: 'x', start: '2026-06-10T14:00:00.000Z', end: '2026-06-10T15:00:00.000Z' };
    expect(await bad({ ...ok, title: '   ' })).toBe(400);
    expect(await bad({ start: ok.start, end: ok.end })).toBe(400);
    expect(await bad({ ...ok, end: '2026-06-10T13:00:00.000Z' })).toBe(400); // end before start
    expect(await bad({ ...ok, start: '2026-06-10' })).toBe(400); // a date for a timed event
    expect(await bad({ ...ok, start: '2026-06-10T14:00:00', end: '2026-06-10T15:00:00' })).toBe(400); // no offset
    expect(await bad({ ...ok, allDay: true })).toBe(400); // date-times for an all-day event
    expect(await bad({ title: 'x', allDay: true, start: '2026-02-30', end: '2026-02-30' })).toBe(400);
    expect(await bad({ title: 'x', allDay: true, start: '2026-06-12', end: '2026-06-10' })).toBe(400);
    expect(await bad({ ...ok, categoryId: 'no-such-category' })).toBe(400);
    expect(await bad({ ...ok, memberIds: ['ghost'] })).toBe(400);
    expect(await bad({ ...ok, reminders: [-5] })).toBe(400);
    expect(await bad({ ...ok, rrule: 'FREQ=SOMETIMES' })).toBe(400);
    expect(await bad({ ...ok, rrule: 'FREQ=HOURLY' })).toBe(400);
    expect(await bad({ ...ok, rrule: 'FREQ=DAILY;INTERVAL=0' })).toBe(400);
    expect(await bad({ ...ok, rrule: 'BYDAY=TU' })).toBe(400);
    expect(await bad({ ...ok, rrule: 'FREQ=WEEKLY;UNTIL=20200101' })).toBe(400); // ends before it starts
    expect((await t.api('GET', '/api/events')).status).toBe(400);
    expect((await t.api('GET', '/api/events?from=2026-06-10&to=2026-06-01')).status).toBe(400);
    expect((await t.api('GET', '/api/events?from=2026-06-10&to=banana')).status).toBe(400);
    expect((await t.api('GET', '/api/events?from=2020-01-01&to=2030-01-01')).status).toBe(400);
    expect((await t.api('PATCH', '/api/events/nope', { title: 'x' })).status).toBe(404);
  });

  it('accepts an all-day equal start and end, and an "RRULE:" prefix', async () => {
    const e = await create({ title: 'Sports day', allDay: true, start: '2026-06-19', end: '2026-06-19', rrule: 'rrule:freq=yearly' });
    expect(e.rrule).toBe('FREQ=YEARLY');
  });

  it('converts times when an event flips between timed and all-day', async () => {
    const e = await create({ title: 'Fair', start: '2026-07-04T10:00:00.000Z', end: '2026-07-04T23:00:00.000Z' }); // 11:00–midnight BST
    const allDay = await t.api<CalendarEvent>('PATCH', `/api/events/${e.id}`, { allDay: true });
    expect(allDay.body).toMatchObject({ allDay: true, start: '2026-07-04', end: '2026-07-04' });
    const timed = await t.api<CalendarEvent>('PATCH', `/api/events/${e.id}`, { allDay: false });
    expect(timed.body).toMatchObject({ allDay: false, start: '2026-07-04T08:00:00.000Z', end: '2026-07-04T09:00:00.000Z' });
    expect((await t.api('PATCH', `/api/events/${e.id}`, { allDay: true, start: '2026-07-05' })).status).toBe(400);
  });
});

/* ───────────────────────── Recurrence expansion ─────────────────────── */

describe('dates that do not exist', () => {
  it('are refused rather than read as a day near by', async () => {
    const at = (start: string) => t.api('POST', '/api/events', { title: 'Made up', start, end: start });
    expect((await at('2026-02-30T10:00:00.000Z')).status).toBe(400);
    expect((await at('2026-02-28T10:00:00.000Z')).status).toBe(200);
    expect((await t.api('GET', '/api/events?from=2026-02-30T00:00:00Z&to=2026-03-02T00:00:00Z')).status).toBe(400);
  });
});

describe('recurrence expansion', () => {
  it('keeps a weekly 09:00 event at 09:00 London time when the clocks go forward (late March)', async () => {
    const e = await weekly();
    const occ = await list('2026-03-16', '2026-04-12');
    expect(starts(occ)).toEqual([
      '2026-03-17T09:00:00.000Z', // GMT
      '2026-03-24T09:00:00.000Z', // GMT
      '2026-03-31T08:00:00.000Z', // BST began 29 March: still 09:00 on the wall
      '2026-04-07T08:00:00.000Z',
    ]);
    expect(occ.map((o) => o.occurrenceEnd)).toEqual([
      '2026-03-17T10:00:00.000Z',
      '2026-03-24T10:00:00.000Z',
      '2026-03-31T09:00:00.000Z',
      '2026-04-07T09:00:00.000Z',
    ]);
    expect(occ.every((o) => o.isRecurring && o.id === e.id && o.start === '2026-03-03T09:00:00.000Z')).toBe(true);
    expect(occ[2].occurrenceId).toBe(`${e.id}:2026-03-31T08:00:00.000Z`);
  });

  it('keeps a weekly 09:00 event at 09:00 London time when the clocks go back (late October)', async () => {
    await create({ title: 'Choir', start: '2026-10-06T08:00:00.000Z', end: '2026-10-06T09:30:00.000Z', rrule: 'FREQ=WEEKLY' }); // 09:00 BST
    const occ = await list('2026-10-12', '2026-11-08');
    expect(starts(occ)).toEqual([
      '2026-10-13T08:00:00.000Z',
      '2026-10-20T08:00:00.000Z',
      '2026-10-27T09:00:00.000Z', // GMT from 25 October
      '2026-11-03T09:00:00.000Z',
    ]);
    expect(occ[2].occurrenceEnd).toBe('2026-10-27T10:30:00.000Z');
  });

  it('expands a daily event straight across both clock changes without a gap or a double', async () => {
    await create({ title: 'Meds', start: '2026-01-01T07:30:00.000Z', end: '2026-01-01T07:35:00.000Z', rrule: 'FREQ=DAILY' });
    const spring = await list('2026-03-28', '2026-03-30');
    expect(starts(spring)).toEqual(['2026-03-28T07:30:00.000Z', '2026-03-29T06:30:00.000Z', '2026-03-30T06:30:00.000Z']);
    const autumn = await list('2026-10-24', '2026-10-26');
    expect(starts(autumn)).toEqual(['2026-10-24T06:30:00.000Z', '2026-10-25T07:30:00.000Z', '2026-10-26T07:30:00.000Z']);
  });

  it('honours COUNT, UNTIL (date and date-time) and INTERVAL', async () => {
    await weekly({ title: 'Count', rrule: 'FREQ=WEEKLY;COUNT=3' });
    await weekly({ title: 'Until date', rrule: 'FREQ=WEEKLY;UNTIL=20260317' }); // the 17th itself is included
    await weekly({ title: 'Until time', rrule: 'FREQ=WEEKLY;UNTIL=20260317T085959Z' }); // wall-clock: stops before 09:00 on the 17th
    await weekly({ title: 'Fortnightly', rrule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=3' });
    const occ = await list('2026-03-01', '2026-05-01');
    const of = (title: string) => starts(occ.filter((o) => o.title === title)).map((s) => s.slice(0, 10));
    expect(of('Count')).toEqual(['2026-03-03', '2026-03-10', '2026-03-17']);
    expect(of('Until date')).toEqual(['2026-03-03', '2026-03-10', '2026-03-17']);
    expect(of('Until time')).toEqual(['2026-03-03', '2026-03-10']);
    expect(of('Fortnightly')).toEqual(['2026-03-03', '2026-03-17', '2026-03-31']);
  });

  it('handles monthly "last Friday" and yearly rules on local weekdays', async () => {
    await create({ title: 'Pub quiz', start: '2026-01-30T20:00:00.000Z', end: '2026-01-30T22:00:00.000Z', rrule: 'FREQ=MONTHLY;BYDAY=-1FR' });
    const occ = await list('2026-01-01', '2026-06-30');
    expect(starts(occ)).toEqual([
      '2026-01-30T20:00:00.000Z',
      '2026-02-27T20:00:00.000Z',
      '2026-03-27T20:00:00.000Z',
      '2026-04-24T19:00:00.000Z',
      '2026-05-29T19:00:00.000Z',
      '2026-06-26T19:00:00.000Z',
    ]);
  });

  it('uses the local weekday for late-evening events (BYDAY is not evaluated in UTC)', async () => {
    // 00:30 BST on Wednesday 1 July is 23:30 UTC on Tuesday.
    await create({ title: 'Night shift', start: '2026-06-30T23:30:00.000Z', end: '2026-07-01T05:00:00.000Z', rrule: 'FREQ=WEEKLY;BYDAY=WE' });
    expect(starts(await list('2026-07-01', '2026-07-14'))).toEqual(['2026-06-30T23:30:00.000Z', '2026-07-07T23:30:00.000Z']);
  });

  it('includes occurrences that started before the range but are still running, and respects range edges', async () => {
    const e = await create({ title: 'Night feed', start: '2026-05-04T22:00:00.000Z', end: '2026-05-05T02:00:00.000Z', rrule: 'FREQ=DAILY;COUNT=3' });
    // 5 May (local) starts at 23:00Z on the 4th: the first occurrence is already under way.
    const occ = await list('2026-05-05', '2026-05-05');
    expect(starts(occ)).toEqual(['2026-05-04T22:00:00.000Z', '2026-05-05T22:00:00.000Z']);
    // Instant bounds: an event ending exactly at `from`, or starting exactly at `to`, is outside.
    expect(await list('2026-05-05T02:00:00.000Z', '2026-05-05T22:00:00.000Z')).toEqual([]);
    expect(starts(await list('2026-05-05T01:59:00.000Z', '2026-05-05T22:00:01.000Z'))).toEqual(['2026-05-04T22:00:00.000Z', '2026-05-05T22:00:00.000Z']);
    // A point-in-time query finds what is happening at that instant.
    expect(starts(await list('2026-05-05T00:00:00.000Z', '2026-05-05T00:00:00.000Z'))).toEqual(['2026-05-04T22:00:00.000Z']);
    expect(e.rrule).toBe('FREQ=DAILY;COUNT=3');
  });

  it('caps runaway expansion and never hangs on a rule that cannot match', async () => {
    const began = Date.now();
    const never = await t.api('POST', '/api/events', {
      title: 'Never',
      start: '2026-03-03T09:00:00.000Z',
      end: '2026-03-03T10:00:00.000Z',
      rrule: 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30',
    });
    expect(never.status).toBe(400);
    // The interval can never land on a Tuesday when the series starts on a Monday.
    const phase = await t.api('POST', '/api/events', {
      title: 'Never',
      start: '2026-03-02T09:00:00.000Z',
      end: '2026-03-02T10:00:00.000Z',
      rrule: 'FREQ=DAILY;INTERVAL=7;BYDAY=TU',
    });
    expect(phase.status).toBe(400);
    // Straight from the expander too, from a century back.
    expect(expand('FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', Date.UTC(1900, 0, 1, 9), Date.UTC(2026, 0, 1), Date.UTC(2031, 0, 1))).toEqual([]);
    expect(Date.now() - began).toBeLessThan(3000);

    expect(expand('FREQ=DAILY', Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 1), Date.UTC(2040, 0, 1), 50)).toHaveLength(50);
    // Fast-forwarding an old series does not disturb its rhythm.
    expect(expand('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH', Date.UTC(2010, 0, 5, 9), Date.UTC(2026, 2, 1), Date.UTC(2026, 2, 31)).map((ms) => new Date(ms).toISOString().slice(0, 10))).toEqual([
      '2026-03-10',
      '2026-03-12',
      '2026-03-24',
      '2026-03-26',
    ]);
    // …and gives exactly what walking it from its first day gives.
    expect(expand('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH', Date.UTC(2010, 0, 5, 9), Date.UTC(2026, 2, 1), Date.UTC(2026, 2, 31))).toEqual(
      expand('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;COUNT=100000', Date.UTC(2010, 0, 5, 9), Date.UTC(2026, 2, 1), Date.UTC(2026, 2, 31)),
    );
    expect(() => normaliseRule('FREQ=DAILY;BYHOUR=9,10')).toThrow();
    expect(normaliseRule(' rrule:freq=weekly;byday=mo,we ')).toBe('FREQ=WEEKLY;BYDAY=MO,WE');
  });
});

describe('all-day and multi-day events', () => {
  it('matches all-day events on any day they cover, at either edge of the range', async () => {
    const camp = await create({ title: 'Camping', allDay: true, start: '2026-07-10', end: '2026-07-12' });
    const hit = async (from: string, to: string) => (await list(from, to)).some((o) => o.id === camp.id);
    expect(await hit('2026-07-01', '2026-07-09')).toBe(false);
    expect(await hit('2026-07-01', '2026-07-10')).toBe(true); // range ends on its first day
    expect(await hit('2026-07-11', '2026-07-11')).toBe(true); // wholly inside the event
    expect(await hit('2026-07-12', '2026-07-20')).toBe(true); // range starts on its last day
    expect(await hit('2026-07-13', '2026-07-20')).toBe(false);
    // Date-time bounds are read in household time: 23:30Z on the 9th is already the 10th in London (BST).
    expect(await hit('2026-07-09T23:30:00.000Z', '2026-07-09T23:45:00.000Z')).toBe(true);
    expect(await hit('2026-07-09T22:30:00.000Z', '2026-07-09T22:45:00.000Z')).toBe(false);

    const [occ] = await list('2026-07-11', '2026-07-11');
    expect(occ).toMatchObject({ allDay: true, occurrenceStart: '2026-07-10', occurrenceEnd: '2026-07-12', occurrenceId: `${camp.id}:2026-07-10`, isRecurring: false });
  });

  it('expands recurring multi-day all-day events, including ones that began before the range', async () => {
    await create({ title: 'Grandparents visit', allDay: true, start: '2026-03-27', end: '2026-03-29', rrule: 'FREQ=MONTHLY;COUNT=3' });
    const occ = await list('2026-03-29', '2026-05-27');
    expect(occ.map((o) => [o.occurrenceStart, o.occurrenceEnd])).toEqual([
      ['2026-03-27', '2026-03-29'],
      ['2026-04-27', '2026-04-29'],
      ['2026-05-27', '2026-05-29'],
    ]);
    expect(await list('2026-03-30', '2026-04-26')).toEqual([]);
  });

  it('matches timed events that span midnight on both days', async () => {
    await create({ title: 'Ferry', start: '2026-08-01T21:00:00.000Z', end: '2026-08-02T05:00:00.000Z' });
    expect(await list('2026-07-31', '2026-07-31')).toHaveLength(0);
    expect(await list('2026-08-01', '2026-08-01')).toHaveLength(1);
    expect(await list('2026-08-02', '2026-08-02')).toHaveLength(1);
    expect(await list('2026-08-03', '2026-08-03')).toHaveLength(0);
  });

  it('sorts by occurrence start with all-day events first on the day', async () => {
    await create({ title: 'Late', start: '2026-09-01T18:00:00.000Z', end: '2026-09-01T19:00:00.000Z' });
    await create({ title: 'Early', start: '2026-09-01T07:00:00.000Z', end: '2026-09-01T08:00:00.000Z' });
    await create({ title: 'INSET day', allDay: true, start: '2026-09-01', end: '2026-09-01' });
    await create({ title: 'Tomorrow', allDay: true, start: '2026-09-02', end: '2026-09-02' });
    expect((await list('2026-09-01', '2026-09-02')).map((o) => o.title)).toEqual(['INSET day', 'Early', 'Late', 'Tomorrow']);
  });
});

describe('filters', () => {
  it('filters by member (whole-family events match everyone) and by category', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const base = { start: '2026-06-10T14:00:00.000Z', end: '2026-06-10T15:00:00.000Z' };
    await create({ ...base, title: 'Everyone' });
    await create({ ...base, title: 'Sam only', memberIds: [sam.member.id], categoryId: 'cat-school' });
    await create({ ...base, title: 'Jo only', memberIds: [jo.member.id], categoryId: 'cat-work' });
    await create({ ...base, title: 'Both', memberIds: [sam.member.id, jo.member.id], categoryId: 'cat-school' });

    const titles = async (extra: string) => (await list('2026-06-10', '2026-06-10', extra)).map((o) => o.title).sort();
    expect(await titles('')).toEqual(['Both', 'Everyone', 'Jo only', 'Sam only']);
    expect(await titles(`&memberId=${sam.member.id}`)).toEqual(['Both', 'Everyone', 'Sam only']);
    expect(await titles(`&memberId=${jo.member.id}`)).toEqual(['Both', 'Everyone', 'Jo only']);
    expect(await titles('&categoryId=cat-school')).toEqual(['Both', 'Sam only']);
    expect(await titles(`&categoryId=cat-school&memberId=${jo.member.id}`)).toEqual(['Both']);
  });

  it('drops a removed family member from events', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const e = await create({ title: 'Jo run', start: '2026-06-10T06:00:00.000Z', end: '2026-06-10T07:00:00.000Z', memberIds: [jo.member.id] });
    await t.api('DELETE', `/api/members/${jo.member.id}`, { parentPin: TEST_PIN });
    expect((await t.api<CalendarEvent>('GET', `/api/events/${e.id}`)).body.memberIds).toEqual([]);
    expect((await list('2026-06-10', '2026-06-10'))[0].memberIds).toEqual([]);
  });
});

/* ─────────────────────────── Scoped edits ───────────────────────────── */

describe('editing and deleting part of a series', () => {
  it('scope=one detaches a single occurrence into its own event', async () => {
    const series = await weekly({ location: 'Pool', reminders: [30] });
    const res = await t.api<CalendarEvent>(
      'PATCH',
      `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-03-10T09:00:00.000Z')}`,
      { title: 'Swimming gala', start: '2026-03-10T14:00:00.000Z', end: '2026-03-10T16:00:00.000Z' },
    );
    expect(res.status).toBe(200);
    expect(res.body.id).not.toBe(series.id);
    expect(res.body).toMatchObject({
      title: 'Swimming gala',
      start: '2026-03-10T14:00:00.000Z',
      end: '2026-03-10T16:00:00.000Z',
      rrule: null,
      exdates: [],
      location: 'Pool',
      reminders: [30],
      source: 'local',
    });

    const master = (await t.api<CalendarEvent>('GET', `/api/events/${series.id}`)).body;
    expect(master.exdates).toEqual(['2026-03-10T09:00:00.000Z']);
    expect(master.title).toBe('Swimming');

    const occ = await list('2026-03-03', '2026-03-17');
    expect(occ.map((o) => [o.title, o.occurrenceStart, o.isRecurring])).toEqual([
      ['Swimming', '2026-03-03T09:00:00.000Z', true],
      ['Swimming gala', '2026-03-10T14:00:00.000Z', false],
      ['Swimming', '2026-03-17T09:00:00.000Z', true],
    ]);
  });

  it('scope=one keeps the occurrence time when only other fields change, and works after a clock change', async () => {
    const series = await weekly();
    const res = await t.api<CalendarEvent>('PATCH', `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-03-31T08:00:00.000Z')}`, {
      title: 'Swimming (bring goggles)',
    });
    expect(res.body).toMatchObject({ title: 'Swimming (bring goggles)', start: '2026-03-31T08:00:00.000Z', end: '2026-03-31T09:00:00.000Z', rrule: null });
    expect(starts(await list('2026-03-24', '2026-04-07'))).toEqual(['2026-03-24T09:00:00.000Z', '2026-03-31T08:00:00.000Z', '2026-04-07T08:00:00.000Z']);
  });

  it('scope=one delete excludes just that date', async () => {
    const series = await weekly();
    const res = await t.api('DELETE', `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-03-10T09:00:00.000Z')}`);
    expect(res.body).toMatchObject({ ok: true });
    expect(starts(await list('2026-03-01', '2026-03-20'))).toEqual(['2026-03-03T09:00:00.000Z', '2026-03-17T09:00:00.000Z']);
    // Already gone: no longer one of the series' dates.
    expect((await t.api('DELETE', `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-03-10T09:00:00.000Z')}`)).status).toBe(400);
  });

  it('removing the last remaining date removes the event', async () => {
    const e = await weekly({ rrule: 'FREQ=WEEKLY;COUNT=2' });
    await t.api('DELETE', `/api/events/${e.id}?scope=one&occurrenceStart=${enc('2026-03-03T09:00:00.000Z')}`);
    expect((await t.api('GET', `/api/events/${e.id}`)).status).toBe(200);
    await t.api('DELETE', `/api/events/${e.id}?scope=one&occurrenceStart=${enc('2026-03-10T09:00:00.000Z')}`);
    expect((await t.api('GET', `/api/events/${e.id}`)).status).toBe(404);
  });

  it('scope=following splits the series: the old one ends, a new one carries the change', async () => {
    const series = await weekly({ rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=6' });
    await t.api('DELETE', `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-03-10T09:00:00.000Z')}`);
    await t.api('DELETE', `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-03-31T08:00:00.000Z')}`);

    const res = await t.api<CalendarEvent>(
      'PATCH',
      `/api/events/${series.id}?scope=following&occurrenceStart=${enc('2026-03-24T09:00:00.000Z')}`,
      { title: 'Swimming (new pool)', start: '2026-03-24T10:00:00.000Z', end: '2026-03-24T11:00:00.000Z' },
    );
    expect(res.status).toBe(200);
    expect(res.body.id).not.toBe(series.id);
    expect(res.body).toMatchObject({
      title: 'Swimming (new pool)',
      start: '2026-03-24T10:00:00.000Z',
      rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=3', // 6 minus the three dates already used
      exdates: ['2026-03-31T09:00:00.000Z'], // the excluded date moved with the series (10:00 BST)
    });

    const old = (await t.api<CalendarEvent>('GET', `/api/events/${series.id}`)).body;
    expect(old.rrule).toBe('FREQ=WEEKLY;BYDAY=TU;UNTIL=20260323');
    expect(old.exdates).toEqual(['2026-03-10T09:00:00.000Z']);

    const occ = await list('2026-03-01', '2026-05-31');
    expect(occ.map((o) => [o.title, o.occurrenceStart])).toEqual([
      ['Swimming', '2026-03-03T09:00:00.000Z'],
      ['Swimming', '2026-03-17T09:00:00.000Z'],
      ['Swimming (new pool)', '2026-03-24T10:00:00.000Z'],
      ['Swimming (new pool)', '2026-04-07T09:00:00.000Z'],
    ]);
  });

  it('scope=following can change the repeat itself, and from the first date edits the whole series', async () => {
    const series = await weekly();
    const split = await t.api<CalendarEvent>('PATCH', `/api/events/${series.id}?scope=following&occurrenceStart=${enc('2026-03-17T09:00:00.000Z')}`, {
      rrule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=2',
    });
    expect(split.body).toMatchObject({ start: '2026-03-17T09:00:00.000Z', rrule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=2' });
    expect(starts(await list('2026-03-01', '2026-06-01'))).toEqual([
      '2026-03-03T09:00:00.000Z',
      '2026-03-10T09:00:00.000Z',
      '2026-03-17T09:00:00.000Z',
      '2026-03-31T08:00:00.000Z',
    ]);

    const whole = await t.api<CalendarEvent>('PATCH', `/api/events/${series.id}?scope=following&occurrenceStart=${enc('2026-03-03T09:00:00.000Z')}`, {
      title: 'Renamed',
    });
    expect(whole.body.id).toBe(series.id);
    expect(whole.body.title).toBe('Renamed');
  });

  it('scope=following delete ends the series and removes later detached dates', async () => {
    const series = await weekly();
    const kept = await t.api<CalendarEvent>('PATCH', `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-03-10T09:00:00.000Z')}`, { title: 'Kept one-off' });
    const dropped = await t.api<CalendarEvent>('PATCH', `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-04-07T08:00:00.000Z')}`, { title: 'Dropped one-off' });

    const res = await t.api('DELETE', `/api/events/${series.id}?scope=following&occurrenceStart=${enc('2026-03-24T09:00:00.000Z')}`);
    expect(res.body).toMatchObject({ ok: true });
    expect((await list('2026-03-01', '2026-12-31')).map((o) => [o.title, o.occurrenceStart])).toEqual([
      ['Swimming', '2026-03-03T09:00:00.000Z'],
      ['Kept one-off', '2026-03-10T09:00:00.000Z'],
      ['Swimming', '2026-03-17T09:00:00.000Z'],
    ]);
    expect((await t.api('GET', `/api/events/${dropped.body.id}`)).status).toBe(404);

    // Deleting the whole series takes its remaining detached date with it.
    await t.api('DELETE', `/api/events/${series.id}`);
    expect((await t.api('GET', `/api/events/${kept.body.id}`)).status).toBe(404);
    expect(await list('2026-03-01', '2026-12-31')).toEqual([]);
  });

  it('scope=all moves the whole series and keeps excluded dates lined up', async () => {
    const series = await weekly({ rrule: 'FREQ=WEEKLY;UNTIL=20260331T090000Z' });
    await t.api('DELETE', `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-03-17T09:00:00.000Z')}`);
    const moved = await t.api<CalendarEvent>('PATCH', `/api/events/${series.id}?scope=all`, {
      start: '2026-03-03T17:00:00.000Z',
      end: '2026-03-03T18:00:00.000Z',
    });
    expect(moved.body.exdates).toEqual(['2026-03-17T17:00:00.000Z']);
    expect(moved.body.rrule).toBe('FREQ=WEEKLY;UNTIL=20260331T170000Z'); // the final date is not clipped by the old UNTIL time
    expect(starts(await list('2026-03-01', '2026-04-30'))).toEqual([
      '2026-03-03T17:00:00.000Z',
      '2026-03-10T17:00:00.000Z',
      '2026-03-24T17:00:00.000Z',
      '2026-03-31T16:00:00.000Z',
    ]);
  });

  it('works for all-day series and rejects dates that are not part of the series', async () => {
    const series = await create({ title: 'Bins out', allDay: true, start: '2026-01-07', end: '2026-01-07', rrule: 'FREQ=WEEKLY' });
    expect((await t.api('PATCH', `/api/events/${series.id}?scope=one`, { title: 'x' })).status).toBe(400); // no occurrenceStart
    expect((await t.api('PATCH', `/api/events/${series.id}?scope=one&occurrenceStart=2026-01-08`, { title: 'x' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-01-14T00:00:00.000Z')}`, { title: 'x' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/events/${series.id}?scope=sideways&occurrenceStart=2026-01-14`, { title: 'x' })).status).toBe(400);

    const one = await t.api<CalendarEvent>('PATCH', `/api/events/${series.id}?scope=one&occurrenceStart=2026-01-14`, { start: '2026-01-15', end: '2026-01-15' });
    expect(one.body).toMatchObject({ allDay: true, start: '2026-01-15', end: '2026-01-15', rrule: null });
    await t.api('DELETE', `/api/events/${series.id}?scope=following&occurrenceStart=2026-01-28`);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${series.id}`)).body).toMatchObject({ rrule: 'FREQ=WEEKLY;UNTIL=20260127', exdates: ['2026-01-14'] });
    expect(starts(await list('2026-01-01', '2026-03-01'))).toEqual(['2026-01-07', '2026-01-15', '2026-01-21']);

    // Scope is ignored for a one-off event.
    const single = await create({ title: 'One-off', allDay: true, start: '2026-02-02', end: '2026-02-02' });
    expect((await t.api('DELETE', `/api/events/${single.id}?scope=following&occurrenceStart=2026-02-02`)).body).toMatchObject({ ok: true });
    expect((await t.api('GET', `/api/events/${single.id}`)).status).toBe(404);
  });
});

/* ──────────────────────── Changed and removed dates ─────────────────── */

describe('this and following, with no earlier date left', () => {
  const at = (day: string) => `${day}T09:00:00.000Z`;
  const occurrence = (id: string, scope: string, start: string) => `/api/events/${id}?scope=${scope}&occurrenceStart=${enc(start)}`;

  it('carries the series on from the date chosen: it stays, and a count does not start again', async () => {
    const series = await weekly({ rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=4' });
    await t.api('DELETE', occurrence(series.id, 'one', at('2026-03-03')));
    const res = await t.api<CalendarEvent>('PATCH', occurrence(series.id, 'following', at('2026-03-10')), {
      title: 'Renamed',
      start: at('2026-03-10'),
      end: '2026-03-10T10:00:00.000Z',
    });
    expect(res.body).toMatchObject({ id: series.id, start: at('2026-03-10'), rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=3', exdates: [] });
    expect((await list('2026-03-01', '2026-05-31')).map((o) => [o.title, o.occurrenceStart])).toEqual([
      ['Renamed', at('2026-03-10')],
      ['Renamed', at('2026-03-17')],
      ['Renamed', at('2026-03-24')],
    ]);
  });

  it('takes a new time from that date, keeping later excluded dates', async () => {
    const series = await weekly();
    await t.api('DELETE', occurrence(series.id, 'one', at('2026-03-03')));
    await t.api('DELETE', occurrence(series.id, 'one', at('2026-03-17')));
    await t.api('PATCH', occurrence(series.id, 'following', at('2026-03-10')), { start: '2026-03-10T11:00:00.000Z', end: '2026-03-10T12:00:00.000Z' });
    expect(starts(await list('2026-03-01', '2026-03-24'))).toEqual(['2026-03-10T11:00:00.000Z', '2026-03-24T11:00:00.000Z']);
  });

  it('deleting it leaves a date before it that was moved, and Undo ties that date to the series again', async () => {
    const series = await weekly();
    const moved = (await t.api<CalendarEvent>('PATCH', occurrence(series.id, 'one', at('2026-03-03')), { title: 'First lesson', start: '2026-03-04T09:00:00.000Z', end: '2026-03-04T10:00:00.000Z' })).body;
    const res = await t.api<{ trashId: string }>('DELETE', occurrence(series.id, 'following', at('2026-03-10')));
    expect((await list('2026-03-01', '2026-05-31')).map((o) => o.title)).toEqual(['First lesson']);
    expect((await t.api('GET', `/api/events/${series.id}`)).status).toBe(404);

    expect((await t.api('POST', `/api/trash/${res.body.trashId}/restore`)).status).toBe(200);
    expect(calendarHooks(t.app).store.event(moved.id)).toMatchObject({ seriesId: series.id, seriesStart: at('2026-03-03') });
    expect(starts(await list('2026-03-01', '2026-03-17'))).toEqual(['2026-03-04T09:00:00.000Z', at('2026-03-10'), at('2026-03-17')]);
  });
});

describe('changed dates when their series goes', () => {
  const at = (day: string) => `${day}T09:00:00.000Z`;
  const occurrence = (id: string, scope: string, start: string) => `/api/events/${id}?scope=${scope}&occurrenceStart=${enc(start)}`;

  it('keeps a moved date when the other dates are deleted one by one', async () => {
    const series = await weekly({ rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=3' });
    await t.api('PATCH', occurrence(series.id, 'one', at('2026-03-10')), { title: 'Thursday session', start: '2026-03-12T09:00:00.000Z', end: '2026-03-12T10:00:00.000Z' });
    await t.api('DELETE', occurrence(series.id, 'one', at('2026-03-03')));
    await t.api('DELETE', occurrence(series.id, 'one', at('2026-03-17')));
    expect((await list('2026-03-01', '2026-03-31')).map((o) => o.title)).toEqual(['Thursday session']);
    expect((await t.api('GET', `/api/events/${series.id}`)).status).toBe(404);
  });

  it('a child deleting a series leaves a changed date that only a grown-up may delete', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const series = await weekly({ memberIds: [mia.member.id] });
    await t.api('PATCH', occurrence(series.id, 'one', at('2026-03-10')), { title: 'Grown-ups only', memberIds: [t.admin.id] });
    expect((await as(mia.cookie)('DELETE', `/api/events/${series.id}`)).status).toBe(200);
    expect((await list('2026-03-01', '2026-03-31')).map((o) => o.title)).toEqual(['Grown-ups only']);
  });
});

describe('putting back after the person who made it has been removed', () => {
  const at = (day: string) => `${day}T09:00:00.000Z`;

  it('restores a whole series with its changed date, and dates taken out of one', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const api = as(sam.cookie);
    const series = (await api<CalendarEvent>('POST', '/api/events', { title: 'Holiday club', start: at('2026-03-03'), end: '2026-03-03T10:00:00.000Z', rrule: 'FREQ=WEEKLY' })).body;
    const changed = (await api<CalendarEvent>('PATCH', `/api/events/${series.id}?scope=one&occurrenceStart=${enc(at('2026-03-17'))}`, { title: 'Changed' })).body;
    const dates = (await api<{ trashId: string }>('DELETE', `/api/events/${series.id}?scope=following&occurrenceStart=${enc(at('2026-03-10'))}`)).body;
    expect((await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);

    expect((await t.api('POST', `/api/trash/${dates.trashId}/restore`)).status).toBe(200);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${changed.id}`)).body.createdBy).toBeNull();

    const whole = (await t.api<{ trashId: string }>('DELETE', `/api/events/${series.id}`)).body;
    expect((await t.api('POST', `/api/trash/${whole.trashId}/restore`)).status).toBe(200);
    expect((await list('2026-03-01', '2026-03-17')).map((o) => o.title)).toEqual(['Holiday club', 'Holiday club', 'Changed']);
  });

  it('restores a single event', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const made = (await as(sam.cookie)<CalendarEvent>('POST', '/api/events', { title: 'Holiday cottage', allDay: true, start: '2026-08-01', end: '2026-08-08' })).body;
    const gone = (await t.api<{ trashId: string }>('DELETE', `/api/events/${made.id}`)).body;
    await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN });
    expect((await t.api('POST', `/api/trash/${gone.trashId}/restore`)).status).toBe(200);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${made.id}`)).body).toMatchObject({ title: 'Holiday cottage', createdBy: null });
  });
});

describe('moving a series that stops on a date', () => {
  it('keeps the last date when an all-day series gets a time', async () => {
    const e = await create({ title: 'Football club', allDay: true, start: '2026-03-05', end: '2026-03-05', rrule: 'FREQ=WEEKLY;UNTIL=20260326T235959Z' });
    const res = await t.api<CalendarEvent>('PATCH', `/api/events/${e.id}`, { allDay: false, start: '2026-03-05T15:30:00.000Z', end: '2026-03-05T16:30:00.000Z' });
    expect(res.body.rrule).toBe('FREQ=WEEKLY;UNTIL=20260326T235959Z');
    expect(starts(await list('2026-03-01', '2026-04-30')).at(-1)).toBe('2026-03-26T15:30:00.000Z');
  });

  it('keeps the same last date when the time moves later or much later', async () => {
    const e = await create({ title: 'Practice', start: '2026-03-02T08:00:00.000Z', end: '2026-03-02T08:30:00.000Z', rrule: 'FREQ=DAILY;UNTIL=20260320T235959Z' });
    for (const hour of ['09', '21']) {
      const res = await t.api<CalendarEvent>('PATCH', `/api/events/${e.id}`, { start: `2026-03-02T${hour}:00:00.000Z`, end: `2026-03-02T${hour}:30:00.000Z` });
      expect(res.body.rrule).toBe('FREQ=DAILY;UNTIL=20260320T235959Z');
      expect(starts(await list('2026-03-01', '2026-04-30')).at(-1)).toBe(`2026-03-20T${hour}:00:00.000Z`);
    }
  });

  it('does not add the day an UNTIL earlier than the start had left out', async () => {
    const e = await create({ title: 'Run', start: '2026-03-02T12:00:00.000Z', end: '2026-03-02T13:00:00.000Z', rrule: 'FREQ=DAILY;UNTIL=20260310T100000Z' });
    const res = await t.api<CalendarEvent>('PATCH', `/api/events/${e.id}`, { start: '2026-03-02T07:00:00.000Z', end: '2026-03-02T08:00:00.000Z' });
    expect(res.body.rrule).toBe('FREQ=DAILY;UNTIL=20260309T235959Z');
    expect(starts(await list('2026-03-01', '2026-03-31')).at(-1)).toBe('2026-03-09T07:00:00.000Z');
  });
});

describe('moving a repeat that names its day', () => {
  it('moves the named day with the first date, monthly and yearly', async () => {
    const monthly = await create({ title: 'Book club', allDay: true, start: '2026-03-05', end: '2026-03-05', rrule: 'FREQ=MONTHLY;BYMONTHDAY=5' });
    const res = await t.api<CalendarEvent>('PATCH', `/api/events/${monthly.id}`, { start: '2026-03-06', end: '2026-03-06' });
    expect(res.body.rrule).toBe('FREQ=MONTHLY;BYMONTHDAY=6');
    expect(starts(await list('2026-03-01', '2026-05-31'))).toEqual(['2026-03-06', '2026-04-06', '2026-05-06']);

    const yearly = await create({ title: 'Fete', allDay: true, start: '2026-06-13', end: '2026-06-13', rrule: 'FREQ=YEARLY;BYMONTH=6;BYMONTHDAY=13' });
    const moved = await t.api<CalendarEvent>('PATCH', `/api/events/${yearly.id}`, { start: '2026-07-04', end: '2026-07-04' });
    expect(moved.body.rrule).toBe('FREQ=YEARLY;BYMONTH=7;BYMONTHDAY=4');
  });
});

/* ─────────────────────────────── Birthdays ──────────────────────────── */

describe('birthdays', () => {
  it('shows a read-only yearly birthday for members who have one', async () => {
    const sam = await t.api('POST', '/api/members', { parentPin: TEST_PIN, name: 'Sam', role: 'child', birthday: '2018-03-14' });
    await t.api('POST', '/api/members', { parentPin: TEST_PIN, name: 'Chris', birthday: '1980-08-02' });
    const occ = await list('2026-03-01', '2027-03-31');
    const sams = occ.filter((o) => o.id === `birthday-${sam.body.id}`);
    expect(sams.map((o) => [o.occurrenceStart, o.occurrenceEnd, o.description])).toEqual([
      ['2026-03-14', '2026-03-14', 'Sam turns 8'],
      ['2027-03-14', '2027-03-14', 'Sam turns 9'],
    ]);
    expect(sams[0]).toMatchObject({
      title: "🎂 Sam's birthday",
      source: 'birthday',
      allDay: true,
      isRecurring: true,
      categoryId: 'cat-birthdays',
      memberIds: [sam.body.id],
      occurrenceId: `birthday-${sam.body.id}:2026-03-14`,
      feedId: null,
      createdBy: null,
    });
    expect(occ.filter((o) => o.source === 'birthday').map((o) => o.title)).toEqual(["🎂 Sam's birthday", "🎂 Chris's birthday", "🎂 Sam's birthday"]);

    const got = await t.api<CalendarEvent>('GET', `/api/events/birthday-${sam.body.id}`);
    expect(got.body).toMatchObject({ id: `birthday-${sam.body.id}`, source: 'birthday', start: '2018-03-14', rrule: 'FREQ=YEARLY' });

    expect((await t.api('PATCH', `/api/events/birthday-${sam.body.id}`, { title: 'Party' })).status).toBe(403);
    expect((await t.api('DELETE', `/api/events/birthday-${sam.body.id}`)).status).toBe(403);
    expect((await t.api('GET', `/api/events/birthday-${t.admin.id}`)).status).toBe(404); // no birthday on record
    expect((await t.api('GET', '/api/events/birthday-nobody')).status).toBe(404);
  });

  it('handles 29 February, the year of birth, placeholder years and a missing Birthdays category', async () => {
    const leap = await t.api('POST', '/api/members', { parentPin: TEST_PIN, name: 'Leap', birthday: '2024-02-29' });
    const old = await t.api('POST', '/api/members', { parentPin: TEST_PIN, name: 'Gran', birthday: '1604-06-01' });
    const mine = async (id: string, from: string, to: string) =>
      (await list(from, to)).filter((o) => o.id === `birthday-${id}`).map((o) => [o.occurrenceStart, o.description]);
    expect(await mine(leap.body.id, '2023-01-01', '2026-12-31')).toEqual([
      ['2024-02-29', 'The day Leap was born'],
      ['2025-02-28', 'Leap turns 1'],
      ['2026-02-28', 'Leap turns 2'],
    ]);
    expect(await mine(old.body.id, '2026-01-01', '2026-12-31')).toEqual([['2026-06-01', '']]);

    // Filters apply to birthdays too.
    expect((await list('2026-01-01', '2026-12-31', '&categoryId=cat-birthdays')).length).toBe(2);
    expect((await list('2026-01-01', '2026-12-31', '&categoryId=cat-work')).length).toBe(0);
    expect((await list('2026-01-01', '2026-12-31', `&memberId=${old.body.id}`)).map((o) => o.title)).toEqual(["🎂 Gran's birthday"]);

    await t.api('DELETE', '/api/categories/cat-birthdays');
    expect((await list('2026-06-01', '2026-06-01'))[0].categoryId).toBeNull();
  });
});

/* ───────────────────────────────── Feeds ────────────────────────────── */

const FEED_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//School//Term dates//EN',
  'BEGIN:VTIMEZONE',
  'TZID:Europe/London',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:+0000',
  'TZOFFSETTO:+0100',
  'DTSTART:19700329T010000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0000',
  'DTSTART:19701025T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'UID:swim@school',
  'DTSTAMP:20260101T000000Z',
  'DTSTART;TZID=Europe/London:20260605T183000',
  'DTEND;TZID=Europe/London:20260605T193000',
  'RRULE:FREQ=WEEKLY;BYDAY=FR;UNTIL=20260703T173000Z',
  'EXDATE;TZID=Europe/London:20260612T183000',
  'SUMMARY:Swim club',
  'LOCATION:Leisure centre\\, Bristol',
  'DESCRIPTION:Bring kit\\nand a towel',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'TRIGGER:-PT30M',
  'DESCRIPTION:Reminder',
  'END:VALARM',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:swim@school',
  'RECURRENCE-ID;TZID=Europe/London:20260619T183000',
  'DTSTART;TZID=Europe/London:20260619T190000',
  'DTEND;TZID=Europe/London:20260619T200000',
  'SUMMARY:Swim club (late start)',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:camp@school',
  'DTSTART;VALUE=DATE:20260710',
  'DTEND;VALUE=DATE:20260713',
  'SUMMARY:Year 6 camp',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:nycall@school',
  'DTSTART;TZID=America/New_York:20260302T090000',
  'DTEND;TZID=America/New_York:20260302T093000',
  'RRULE:FREQ=WEEKLY;COUNT=3',
  'SUMMARY:Call with New York',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:founders@school',
  'DTSTART;VALUE=DATE:20250520',
  'RRULE:FREQ=YEARLY',
  'EXDATE;VALUE=DATE:20270520',
  'SUMMARY:Founders day',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:utc@school',
  'DTSTART:20260704T120000Z',
  'DTEND:20260704T133000Z',
  'SUMMARY:Summer fair',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:cancelled@school',
  'DTSTART:20260705T120000Z',
  'DTEND:20260705T130000Z',
  'STATUS:CANCELLED',
  'SUMMARY:Cancelled thing',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');

const icsResponse = (body: string, init: ResponseInit = {}) =>
  new Response(body, { status: 200, headers: { 'content-type': 'text/calendar; charset=utf-8' }, ...init });

describe('subscribed feeds', () => {
  it('imports a feed, honouring RRULE, EXDATE, overrides, all-day events and timezones', async () => {
    const fetchMock = vi.fn(async (..._args: any[]) => icsResponse(FEED_ICS));
    vi.stubGlobal('fetch', fetchMock);
    const sam = await t.addMember({ name: 'Sam', role: 'child' });

    published.length = 0;
    const made = await t.api<CalendarFeed>('POST', '/api/calendar/feeds', {
      name: 'School',
      url: 'webcal://calendar.example.com/term.ics',
      categoryId: 'cat-school',
      memberIds: [sam.member.id],
    });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({
      name: 'School',
      url: 'https://calendar.example.com/term.ics',
      categoryId: 'cat-school',
      memberIds: [sam.member.id],
      lastError: null,
      eventCount: 6,
    });
    expect(made.body.lastSyncedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(published).toEqual(expect.arrayContaining(['feeds', 'events']));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://calendar.example.com/term.ics');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
    expect((await t.api<CalendarFeed[]>('GET', '/api/calendar/feeds')).body).toEqual([made.body]);

    const june = await list('2026-06-01', '2026-07-31');
    expect(june.map((o) => [o.title, o.occurrenceStart, o.occurrenceEnd])).toEqual([
      ['Swim club', '2026-06-05T17:30:00.000Z', '2026-06-05T18:30:00.000Z'],
      // 12 June is an EXDATE; 19 June is overridden by a moved one-off.
      ['Swim club (late start)', '2026-06-19T18:00:00.000Z', '2026-06-19T19:00:00.000Z'],
      ['Swim club', '2026-06-26T17:30:00.000Z', '2026-06-26T18:30:00.000Z'],
      ['Swim club', '2026-07-03T17:30:00.000Z', '2026-07-03T18:30:00.000Z'], // UNTIL (given in UTC) includes the last one
      ['Summer fair', '2026-07-04T12:00:00.000Z', '2026-07-04T13:30:00.000Z'],
      ['Year 6 camp', '2026-07-10', '2026-07-12'], // exclusive DTEND → inclusive end
    ]);
    const swim = june[0];
    expect(swim).toMatchObject({
      source: 'feed',
      feedId: made.body.id,
      categoryId: 'cat-school',
      memberIds: [sam.member.id],
      location: 'Leisure centre, Bristol',
      description: 'Bring kit\nand a towel',
      reminders: [],
      createdBy: null,
      isRecurring: true,
    });

    // The New York call repeats on New York's clock: the US changes its clocks on 8 March, the UK not until the 29th.
    const calls = (await list('2026-03-01', '2026-03-31')).filter((o) => o.title === 'Call with New York');
    expect(starts(calls)).toEqual(['2026-03-02T14:00:00.000Z', '2026-03-09T13:00:00.000Z', '2026-03-16T13:00:00.000Z']);

    // Yearly all-day with an excluded year.
    const founders = (await list('2025-01-01', '2028-12-31')).filter((o) => o.title === 'Founders day');
    expect(starts(founders)).toEqual(['2025-05-20', '2026-05-20', '2028-05-20']);

    // Feed events are read-only.
    expect((await t.api('PATCH', `/api/events/${swim.id}`, { title: 'Hacked' })).status).toBe(403);
    expect((await t.api('DELETE', `/api/events/${swim.id}`)).status).toBe(403);
    expect((await t.api('DELETE', `/api/events/${swim.id}?scope=one&occurrenceStart=${enc(swim.occurrenceStart)}`)).status).toBe(403);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${swim.id}`)).body.title).toBe('Swim club');
  });

  it('re-syncs on demand with stable ids, picks up changes and drops removed events', async () => {
    let body = FEED_ICS;
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => icsResponse(body)));
    const feed = (await t.api<CalendarFeed>('POST', '/api/calendar/feeds', { name: 'School', url: 'https://calendar.example.com/term.ics' })).body;
    const before = await list('2026-07-01', '2026-07-31');
    const fair = before.find((o) => o.title === 'Summer fair')!;

    // Unchanged feed: nothing to tell clients about events.
    published.length = 0;
    const same = await t.api<CalendarFeed>('POST', `/api/calendar/feeds/${feed.id}/sync`);
    expect(same.status).toBe(200);
    expect(same.body.eventCount).toBe(6);
    expect(published).toEqual(['feeds']);

    body = FEED_ICS.replace('SUMMARY:Summer fair', 'SUMMARY:Summer fair (moved indoors)').replace(/BEGIN:VEVENT\r\nUID:camp@school[\s\S]*?END:VEVENT\r\n/, '');
    published.length = 0;
    const synced = await t.api<CalendarFeed>('POST', `/api/calendar/feeds/${feed.id}/sync`);
    expect(synced.body).toMatchObject({ eventCount: 5, lastError: null });
    expect(published).toEqual(expect.arrayContaining(['feeds', 'events']));

    const after = await list('2026-07-01', '2026-07-31');
    expect(after.find((o) => o.id === fair.id)?.title).toBe('Summer fair (moved indoors)');
    expect(after.some((o) => o.title === 'Year 6 camp')).toBe(false);
    expect((await t.api('POST', '/api/calendar/feeds/nope/sync')).status).toBe(404);
  });

  it('records the error and keeps existing events when a sync fails', async () => {
    const fetchMock = vi.fn(async (..._args: any[]) => icsResponse(FEED_ICS));
    vi.stubGlobal('fetch', fetchMock);
    const feed = (await t.api<CalendarFeed>('POST', '/api/calendar/feeds', { name: 'School', url: 'https://calendar.example.com/term.ics' })).body;

    fetchMock.mockImplementationOnce(async () => new Response('nope', { status: 500 }));
    let res = await t.api<CalendarFeed>('POST', `/api/calendar/feeds/${feed.id}/sync`);
    expect(res.status).toBe(200);
    expect(res.body.lastError).toBe('The calendar’s website had a problem. Homewick will try again');
    expect(res.body.eventCount).toBe(6);
    expect(res.body.lastSyncedAt).toBe(feed.lastSyncedAt);
    expect((await list('2026-07-04', '2026-07-04')).map((o) => o.title)).toEqual(['Summer fair']);

    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError('fetch failed');
    });
    res = await t.api<CalendarFeed>('POST', `/api/calendar/feeds/${feed.id}/sync`);
    expect(res.body.lastError).toMatch(/Could not reach calendar\.example\.com/);

    fetchMock.mockImplementationOnce(async () => icsResponse('<html>Sign in</html>'));
    res = await t.api<CalendarFeed>('POST', `/api/calendar/feeds/${feed.id}/sync`);
    expect(res.body.lastError).toMatch(/does not look like a calendar/);

    fetchMock.mockImplementationOnce(async () => icsResponse('x', { headers: { 'content-length': String(50 * 1024 * 1024) } }));
    res = await t.api<CalendarFeed>('POST', `/api/calendar/feeds/${feed.id}/sync`);
    expect(res.body.lastError).toMatch(/too large/);

    res = await t.api<CalendarFeed>('POST', `/api/calendar/feeds/${feed.id}/sync`);
    expect(res.body.lastError).toBeNull();
  });

  it('caps the size of a streamed response that does not declare its length', async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(65);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent > 64) controller.close();
        else controller.enqueue(chunk);
      },
    });
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => new Response(stream, { status: 200 })));
    const feed = await t.api<CalendarFeed>('POST', '/api/calendar/feeds', { name: 'Huge', url: 'https://calendar.example.com/huge.ics' });
    expect(feed.body.lastError).toMatch(/too large/);
    expect(sent).toBeLessThan(20);
  });

  it('refuses addresses on this device or the home network (SSRF guard)', async () => {
    const fetchMock = vi.fn(async (..._args: any[]) => icsResponse(FEED_ICS));
    vi.stubGlobal('fetch', fetchMock);
    for (const url of [
      'http://localhost/cal.ics',
      'http://localhost:4000/api/settings',
      'http://127.0.0.1/cal.ics',
      'http://2130706433/cal.ics', // 127.0.0.1 in disguise
      'http://[::1]/cal.ics',
      'http://[::ffff:10.0.0.5]/cal.ics',
      'http://10.1.2.3/cal.ics',
      'http://172.20.0.1/cal.ics',
      'http://192.168.1.10/cal.ics',
      'http://169.254.169.254/latest/meta-data',
      'http://nas/cal.ics',
      'http://printer.local/cal.ics',
      'ftp://calendar.example.com/cal.ics',
      'file:///etc/passwd',
      'not a url',
    ]) {
      const res = await t.api('POST', '/api/calendar/feeds', { name: 'Sneaky', url });
      expect(res.status, url).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await t.api<CalendarFeed[]>('GET', '/api/calendar/feeds')).body).toEqual([]);

    // A public-looking name that resolves to a private address is refused at fetch time.
    dns.lookup.mockResolvedValue([{ address: '192.168.1.20', family: 4 }]);
    const rebound = await t.api<CalendarFeed>('POST', '/api/calendar/feeds', { name: 'Rebind', url: 'https://innocent.example.com/cal.ics' });
    expect(rebound.status).toBe(200);
    expect(rebound.body.lastError).toMatch(/home network/);
    expect(rebound.body.eventCount).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();

    // …and so is a redirect to one.
    dns.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 302, headers: { location: 'http://192.168.1.1/admin' } }));
    const redirected = await t.api<CalendarFeed>('POST', `/api/calendar/feeds/${rebound.body.id}/sync`);
    expect(redirected.body.lastError).toMatch(/home network/);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // A redirect to another public address is followed.
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 301, headers: { location: 'https://cdn.example.org/cal.ics' } }));
    const followed = await t.api<CalendarFeed>('POST', `/api/calendar/feeds/${rebound.body.id}/sync`);
    expect(followed.body).toMatchObject({ lastError: null, eventCount: 6 });
    expect(String(fetchMock.mock.calls.at(-1)![0])).toBe('https://cdn.example.org/cal.ics');

    expect(isPrivateAddress('8.8.8.8')).toBe(false);
    expect(isPrivateAddress('100.64.0.1')).toBe(true);
    expect(isPrivateAddress('fd00::1')).toBe(true);
    expect(isPrivateAddress('fe80::1')).toBe(true);
    expect(isPrivateAddress('2606:4700::1111')).toBe(false);
  });

  it('lets adults edit and remove feeds; children and displays cannot manage them', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => icsResponse(FEED_ICS)));
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    expect((await as(child.cookie)('POST', '/api/calendar/feeds', { name: 'x', url: 'https://calendar.example.com/a.ics' })).status).toBe(403);

    const made = await as(adult.cookie)<CalendarFeed>('POST', '/api/calendar/feeds', { name: 'School', url: 'https://calendar.example.com/a.ics' });
    expect(made.status).toBe(200);
    expect((await as(child.cookie)('GET', '/api/calendar/feeds')).status).toBe(200);
    expect((await as(child.cookie)('PATCH', `/api/calendar/feeds/${made.body.id}`, { name: 'Mine' })).status).toBe(403);
    expect((await as(child.cookie)('DELETE', `/api/calendar/feeds/${made.body.id}`)).status).toBe(403);
    expect((await as(await displayCookie())('POST', `/api/calendar/feeds/${made.body.id}/sync`)).status).toBe(403);

    published.length = 0;
    const patched = await t.api<CalendarFeed>('PATCH', `/api/calendar/feeds/${made.body.id}`, {
      name: 'School term dates',
      categoryId: 'cat-school',
      memberIds: [child.member.id],
    });
    expect(patched.body).toMatchObject({ name: 'School term dates', categoryId: 'cat-school', memberIds: [child.member.id], eventCount: 6 });
    expect(published).toEqual(expect.arrayContaining(['feeds', 'events']));
    expect((await list('2026-07-04', '2026-07-04'))[0]).toMatchObject({ categoryId: 'cat-school', memberIds: [child.member.id] });
    expect((await t.api('PATCH', `/api/calendar/feeds/${made.body.id}`, { url: 'http://192.168.0.2/a.ics' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/calendar/feeds/${made.body.id}`, { categoryId: 'nope' })).status).toBe(400);

    expect((await t.api('DELETE', `/api/calendar/feeds/${made.body.id}`)).body).toEqual({ ok: true });
    expect(await list('2026-01-01', '2026-12-31')).toEqual([]);
    expect((await t.api('DELETE', `/api/calendar/feeds/${made.body.id}`)).status).toBe(404);
  });
});

describe('a subscribed calendar with more repeats than can be worked through', () => {
  const HOUR = 3_600_000;
  const TOO_MUCH = 'This calendar has more repeating events than Homewick can work through, so nothing was changed.';
  const tooMany = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    ...Array.from({ length: 40 }, (_, i) => ['BEGIN:VEVENT', `UID:long-${i}`, `DTSTART:19000101T09${String(i).padStart(2, '0')}00Z`, 'RRULE:FREQ=DAILY;COUNT=99999', `SUMMARY:Long ${i}`, 'END:VEVENT']).flat(),
    'END:VCALENDAR',
  ].join('\r\n');

  it('is tried again once a day, not every hour; a grown-up can still ask for it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2026-05-20T12:00:00.000Z') });
    const fetched = vi.fn(async (url: any, ..._rest: any[]) => icsResponse(String(url).includes('long.ics') ? tooMany : FEED_ICS));
    vi.stubGlobal('fetch', fetched);
    const house = await createTestApp({ config: { disableJobs: false } });
    try {
      const fetches = () => fetched.mock.calls.filter(([url]) => String(url).includes('long.ics')).length;
      const child = await house.addMember({ name: 'Sam', role: 'child' });
      const made = await house.api<CalendarFeed>('POST', '/api/calendar/feeds', { name: 'Long', url: 'https://calendar.example.com/long.ics' });
      expect(made.body.lastError).toBe(TOO_MUCH);
      expect(fetches()).toBe(1);

      for (let hour = 0; hour < 5; hour++) await vi.advanceTimersByTimeAsync(HOUR);
      const asked = await house.app.inject({ method: 'POST', url: `/api/calendar/feeds/${made.body.id}/sync`, headers: { cookie: child.cookie } });
      expect(asked.statusCode).toBe(200);
      expect(fetches()).toBe(1);

      expect((await house.api('POST', `/api/calendar/feeds/${made.body.id}/sync`)).status).toBe(200);
      expect(fetches()).toBe(2);

      vi.setSystemTime(Date.now() + 25 * HOUR);
      await vi.advanceTimersByTimeAsync(HOUR);
      await vi.waitFor(() => expect(fetches()).toBe(3), { timeout: 10_000 });
    } finally {
      await house.close();
    }
  }, 60_000);
});

/* ───────────────────────────── Import / export ──────────────────────── */

function multipart(filename: string, content: string, field = 'file') {
  const boundary = '----homewicktest';
  const payload = [`--${boundary}`, `Content-Disposition: form-data; name="${field}"; filename="${filename}"`, 'Content-Type: text/calendar', '', content, `--${boundary}--`, ''].join('\r\n');
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function upload(content: string, cookie = t.cookie) {
  const { payload, headers } = multipart('calendar.ics', content);
  const res = await t.app.inject({ method: 'POST', url: '/api/calendar/import', payload, headers: { ...headers, cookie } });
  return { status: res.statusCode, body: res.json() as any };
}

describe('very long UIDs in a calendar', () => {
  const file = (uid: string) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${uid}`, 'DTSTART:20260601T100000Z', 'SUMMARY:Long', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

  it('are kept short, and still match when the file is imported again', async () => {
    const uid = 'u'.repeat(50_000);
    const [first] = parseIcs(file(uid), 'Europe/London');
    expect(first!.uid.length).toBeLessThanOrEqual(100);
    expect(parseIcs(file(`${uid}2`), 'Europe/London')[0]!.uid).not.toBe(first!.uid);
    expect((await upload(file(uid))).body).toEqual({ imported: 1, added: 1, updated: 0 });
    expect((await upload(file(uid))).body).toEqual({ imported: 1, added: 0, updated: 1 });
    // An ordinary one is left exactly as it was.
    expect(parseIcs(file('x'.repeat(400)), 'Europe/London')[0]!.uid).toBe('x'.repeat(400));
  });
});

describe('.ics import', () => {
  it('takes only a few pieces of text beside the file', async () => {
    const { payload, headers } = multipart('calendar.ics', FEED_ICS);
    const extra = Array.from({ length: 30 }, (_, i) => `------homewicktest\r\nContent-Disposition: form-data; name="n${i}"\r\n\r\nx\r\n`).join('');
    const res = await t.app.inject({ method: 'POST', url: '/api/calendar/import', payload: extra + payload, headers: { ...headers, cookie: t.cookie } });
    expect(res.statusCode).toBe(413);
    expect(await list('2026-01-01', '2026-12-31')).toEqual([]);
  });

  it('creates local, editable events and is idempotent on re-import', async () => {
    published.length = 0;
    const first = await upload(FEED_ICS);
    expect(first).toEqual({ status: 200, body: { imported: 6, added: 6, updated: 0 } });
    expect(published).toContain('events');

    const occ = await list('2026-06-01', '2026-06-30');
    const swim = occ.find((o) => o.title === 'Swim club')!;
    expect(swim).toMatchObject({ source: 'local', feedId: null, createdBy: t.admin.id, reminders: [30], rrule: 'FREQ=WEEKLY;BYDAY=FR;UNTIL=20260703T183000Z' });
    expect(starts(occ.filter((o) => o.title.startsWith('Swim club')))).toEqual([
      '2026-06-05T17:30:00.000Z',
      '2026-06-19T18:00:00.000Z',
      '2026-06-26T17:30:00.000Z',
    ]);

    // Imported events can be edited like any other.
    const patched = await t.api<CalendarEvent>('PATCH', `/api/events/${swim.id}`, { categoryId: 'cat-sports' });
    expect(patched.status).toBe(200);

    // The same file again changes nothing.
    expect((await upload(FEED_ICS)).body).toEqual({ imported: 6, added: 0, updated: 6 });
    const again = await upload(FEED_ICS.replace('SUMMARY:Summer fair', 'SUMMARY:Summer fete'));
    // A repeat import says that nothing new was added.
    expect(again.body).toEqual({ imported: 6, added: 0, updated: 6, changed: 1 });
    const all = await list('2026-01-01', '2026-12-31');
    expect(all.filter((o) => o.title === 'Summer fete')).toHaveLength(1);
    expect(all.filter((o) => o.title === 'Summer fair')).toHaveLength(0);
    expect(all.filter((o) => o.title === 'Year 6 camp')).toHaveLength(1);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${swim.id}`)).body.categoryId).toBe('cat-sports');
  });

  it('rejects things that are not calendars, and displays', async () => {
    expect((await upload('hello world')).status).toBe(400);
    const notMultipart = await t.api('POST', '/api/calendar/import', { file: 'x' });
    expect(notMultipart.status).toBe(400);
    expect((await upload(FEED_ICS, await displayCookie())).status).toBe(403);
  });

  /** A made-up calendar of repeating events. */
  const repeating = (count: number, start: string | ((i: number) => string), rule: string | ((i: number) => string), tag = 'r'): string =>
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      ...Array.from({ length: count }, (_, i) => [
        'BEGIN:VEVENT',
        `UID:${tag}-${i}`,
        `DTSTART:${typeof start === 'string' ? start : start(i)}`,
        `RRULE:${typeof rule === 'string' ? rule : rule(i)}`,
        `SUMMARY:Repeat ${tag} ${i}`,
        'END:VEVENT',
      ]).flat(),
      'END:VCALENDAR',
    ].join('\r\n');
  /** The same day at a different minute for each event, so no two repeats are the same one. */
  const eachMinute = (i: number): string => `19000101T09${String(i).padStart(2, '0')}00Z`;
  const TOO_MUCH = 'This calendar has more repeating events than Homewick can work through, so nothing was changed.';

  it('turns a whole file away, keeping nothing, when its repeats would take too long to work through', async () => {
    // Very long COUNTs from long ago, and rules that hardly ever land.
    for (const content of [repeating(40, eachMinute, 'FREQ=DAILY;COUNT=99999'), repeating(40, eachMinute, 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29;COUNT=2000')]) {
      const res = await upload(content);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(TOO_MUCH);
    }
    expect(await list('2026-01-01', '2026-12-31')).toEqual([]);
  }, 30_000);

  it('takes a large ordinary calendar, and repeats that began decades ago', async () => {
    const school = repeating(1500, '20260907T090000Z', (i) => (i % 2 ? 'FREQ=WEEKLY;COUNT=39' : 'FREQ=WEEKLY;UNTIL=20270721T000000Z'), 'class');
    expect((await upload(school)).body).toMatchObject({ added: 1500 });
    const birthdays = repeating(300, '19400310T090000Z', 'FREQ=YEARLY', 'born');
    expect((await upload(birthdays)).body).toMatchObject({ added: 300 });
    const clubs = repeating(100, '19900305T180000Z', 'FREQ=WEEKLY', 'club');
    expect((await upload(clubs)).body).toMatchObject({ added: 100 });
    expect((await list('2027-03-08', '2027-03-14')).length).toBeGreaterThan(1000);
  }, 60_000);

  it('keeps what a subscribed calendar had when a new copy of it would take too long', async () => {
    let content = repeating(3, '20260907T090000Z', 'FREQ=WEEKLY;COUNT=10', 'ok');
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => icsResponse(content)));
    const feed = (await t.api<CalendarFeed>('POST', '/api/calendar/feeds', { name: 'Club', url: 'https://calendar.example.com/club.ics' })).body;
    expect(feed).toMatchObject({ eventCount: 3, lastError: null });

    content = repeating(40, eachMinute, 'FREQ=DAILY;COUNT=99999', 'long');
    const after = (await t.api<CalendarFeed>('POST', `/api/calendar/feeds/${feed.id}/sync`)).body;
    expect(after).toMatchObject({ eventCount: 3, lastError: TOO_MUCH });
  }, 30_000);

  /** A made-up calendar file of all-day events, one VEVENT per entry. */
  const allDayCalendar = (events: { uid: string; start: string; end: string; rule?: string; text?: string }[]): string =>
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      ...events.flatMap((e) => [
        'BEGIN:VEVENT',
        `UID:${e.uid}`,
        `DTSTART;VALUE=DATE:${e.start}`,
        `DTEND;VALUE=DATE:${e.end}`,
        ...(e.rule ? [`RRULE:${e.rule}`] : []),
        `SUMMARY:${e.uid}`,
        ...(e.text ? [`DESCRIPTION:${e.text}`] : []),
        'END:VEVENT',
      ]),
      'END:VCALENDAR',
    ].join('\r\n');
  /** Daily all-day events that each last for decades, so that very many of their dates overlap any one day. */
  const longDaily = (count: number, extra: { rule?: string; start?: string; text?: string } = {}) =>
    Array.from({ length: count }, (_, i) => ({ uid: `long-${i}`, start: extra.start ?? '20120101', end: '21500101', rule: extra.rule ?? 'FREQ=DAILY', text: extra.text }));

  it('stops a read at a fixed number of dates, keeping the family’s own events', async () => {
    await create({ title: 'Own one-off', start: '2026-06-10T09:00:00.000Z', end: '2026-06-10T10:00:00.000Z' });
    await create({ title: 'Own weekly', start: '2026-06-03T09:00:00.000Z', end: '2026-06-03T10:00:00.000Z', rrule: 'FREQ=WEEKLY' });
    expect((await upload(allDayCalendar(longDaily(8)))).status).toBe(200);
    const day = await list('2026-06-10', '2026-06-10'); // 8 × 5,000 dates fall on this day
    expect(day).toHaveLength(25_000);
    expect(day.filter((o) => o.title.startsWith('Own')).map((o) => o.title).sort()).toEqual(['Own one-off', 'Own weekly']);
  }, 60_000);

  it('allows fewer dates when each one carries a lot of text', async () => {
    expect((await upload(allDayCalendar(longDaily(3, { text: 'word '.repeat(1000) })))).status).toBe(200);
    const day = await list('2026-06-10', '2026-06-10'); // about 5,000 characters on each
    expect(day.length).toBeGreaterThan(5000);
    expect(day.length).toBeLessThan(7000);
  }, 60_000);

  it('stops a read once its repeats have taken long enough to work through', async () => {
    await create({ title: 'Own one-off', start: '2026-06-10T09:00:00.000Z', end: '2026-06-10T10:00:00.000Z' });
    // Each lands once in four years and lasts for centuries, so every read steps through more than a century of days.
    const sparse = allDayCalendar(longDaily(60, { start: '19000101', rule: 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29' }));
    expect((await upload(sparse)).status).toBe(200);
    const day = await list('2026-06-10', '2026-06-10');
    expect(day.map((o) => o.title)).toContain('Own one-off');
    const each = day.filter((o) => o.title === 'long-0').length || 31;
    expect(day.length).toBeLessThan(40 * each); // well under 60 × 31
  }, 60_000);

  it('does not cut a very busy family’s year', async () => {
    const events = [
      ...Array.from({ length: 60 }, (_, i) => ({ uid: `club-${i}`, start: '20260105', end: '20260106', rule: 'FREQ=WEEKLY' })),
      ...Array.from({ length: 12 }, (_, i) => ({ uid: `daily-${i}`, start: '20250101', end: '20250102', rule: 'FREQ=DAILY' })),
      ...Array.from({ length: 800 }, (_, i) => ({ uid: `once-${i}`, start: '20260310', end: '20260311' })),
    ];
    expect((await upload(allDayCalendar(events))).status).toBe(200);
    expect(await list('2026-01-05', '2027-01-03')).toHaveLength(60 * 52 + 12 * 364 + 800);
  }, 60_000);

  it('reads floating times as household time and date-only UNTILs inclusively', () => {
    const events = parseIcs(
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:float',
        'DTSTART:20260706T090000',
        'DTEND:20260706T100000',
        'RRULE:FREQ=DAILY;UNTIL=20260708',
        'SUMMARY;LANGUAGE=en:Holiday club',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:hourly',
        'DTSTART:20260706T090000Z',
        'RRULE:FREQ=HOURLY;COUNT=5',
        'SUMMARY:Too often',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n'),
      'Europe/London',
    );
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      uid: 'float',
      title: 'Holiday club',
      allDay: false,
      start: '2026-07-06T08:00:00.000Z', // 09:00 BST
      end: '2026-07-06T09:00:00.000Z',
      rrule: 'FREQ=DAILY;UNTIL=20260708',
      tz: null,
    });
    // A sub-daily repeat is not something Homewick repeats: the event is kept as a one-off.
    expect(events[1]).toMatchObject({ title: 'Too often', rrule: null, start: '2026-07-06T09:00:00.000Z' });
  });
});

describe('ICS export', () => {
  it('hands out a tokenised public URL and serves local events as iCalendar', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => icsResponse(FEED_ICS)));
    await t.api('POST', '/api/calendar/feeds', { name: 'School', url: 'https://calendar.example.com/term.ics' });
    const sam = await t.api('POST', '/api/members', { parentPin: TEST_PIN, name: 'Sam', role: 'child', birthday: '2018-03-14' });

    const series = await weekly({ location: 'Pool, Bristol', description: 'Bring kit\nand towel', categoryId: 'cat-sports', reminders: [30], rrule: 'FREQ=WEEKLY;BYDAY=TU;UNTIL=20260630' });
    await t.api('DELETE', `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-03-31T08:00:00.000Z')}`);
    const camp = await create({ title: 'Camping; with friends', allDay: true, start: '2026-07-10', end: '2026-07-12' });
    await create({ title: 'Anniversary', allDay: true, start: '2020-09-05', end: '2020-09-05', rrule: 'FREQ=YEARLY' });

    // Looking at the settings makes no address: there is none until an admin asks for one with their PIN.
    expect((await t.api('GET', '/api/calendar/export')).body).toEqual({ icsUrl: null, webcalUrl: null });
    expect((await t.api('GET', '/api/calendar/export')).body).toEqual({ icsUrl: null, webcalUrl: null });
    const info = await makeLink();
    expect(info.status).toBe(200);
    expect(info.body.icsUrl).toMatch(/^http:\/\/localhost(:\d+)?\/ical\/[A-Za-z0-9_-]{20,}\.ics$/);
    expect(info.body.webcalUrl).toBe(info.body.icsUrl.replace(/^http/, 'webcal'));
    expect((await t.api('GET', '/api/calendar/export')).body).toEqual(info.body); // stable until rotated
    // Behind https the subscribe link says so too.
    t.app.config.publicUrl = 'https://family.example.test';
    const secure = (await t.api<{ icsUrl: string; webcalUrl: string }>('GET', '/api/calendar/export')).body;
    t.app.config.publicUrl = '';
    expect(secure.webcalUrl).toBe(secure.icsUrl.replace('https://', 'webcals://'));

    // No cookie: the token is the credential.
    const res = await t.app.inject({ method: 'GET', url: new URL(info.body.icsUrl).pathname });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/calendar/);
    const ics = res.body.replace(/\r\n[ \t]/g, ''); // unfold
    const lines = ics.split('\r\n');

    expect(lines[0]).toBe('BEGIN:VCALENDAR');
    expect(lines).toContain('VERSION:2.0');
    expect(lines).toContain('X-WR-CALNAME:Test Family');
    expect(lines).toContain('X-WR-TIMEZONE:Europe/London');
    expect(lines).toContain('TZID:Europe/London'); // a VTIMEZONE accompanies the TZID references
    expect(lines.at(-2)).toBe('END:VCALENDAR');

    const block = (uid: string) => {
      const begin = lines.indexOf(`UID:${uid}`);
      expect(begin, uid).toBeGreaterThan(-1);
      return lines.slice(begin, lines.indexOf('END:VEVENT', begin));
    };
    const swim = block(`${series.id}@homewick`);
    expect(swim).toContain('DTSTART;TZID=Europe/London:20260303T090000');
    expect(swim).toContain('DTEND;TZID=Europe/London:20260303T100000');
    expect(swim).toContain('RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260630T225959Z'); // end of 30 June, London, in UTC
    expect(swim).toContain('EXDATE;TZID=Europe/London:20260331T090000');
    expect(swim).toContain('SUMMARY:Swimming');
    expect(swim).toContain('LOCATION:Pool\\, Bristol');
    expect(swim).toContain('DESCRIPTION:Bring kit\\nand towel');
    expect(swim).toContain('CATEGORIES:Sports & clubs');
    expect(swim).toContain('TRIGGER:-PT30M');
    expect(swim.some((l) => /^DTSTAMP:\d{8}T\d{6}Z$/.test(l))).toBe(true);

    const camping = block(`${camp.id}@homewick`);
    expect(camping).toContain('DTSTART;VALUE=DATE:20260710');
    expect(camping).toContain('DTEND;VALUE=DATE:20260713'); // exclusive
    expect(camping).toContain('SUMMARY:Camping\\; with friends');
    expect(camping.some((l) => l.startsWith('RRULE'))).toBe(false);

    const birthday = block(`birthday-${sam.body.id}@homewick`);
    // The day and month only: the address does not give the year of birth.
    expect(birthday).toContain('DTSTART;VALUE=DATE:20000314');
    expect(ics).not.toContain('2018');
    expect(birthday).toContain('RRULE:FREQ=YEARLY');
    expect(birthday).toContain('CATEGORIES:Birthdays');

    // Subscribed-feed events are not re-exported.
    expect(ics).not.toContain('Swim club');
    expect(ics).not.toContain('Founders day');

    // What we publish, we can read back to the same events.
    const back = parseIcs(res.body, 'Europe/London');
    expect(back.find((e) => e.uid === `${series.id}@homewick`)).toMatchObject({
      start: '2026-03-03T09:00:00.000Z',
      end: '2026-03-03T10:00:00.000Z',
      rrule: 'FREQ=WEEKLY;BYDAY=TU;UNTIL=20260630T235959Z',
      exdates: ['2026-03-31T08:00:00.000Z'],
      reminders: [30],
    });
    expect(back.find((e) => e.uid === `${camp.id}@homewick`)).toMatchObject({ allDay: true, start: '2026-07-10', end: '2026-07-12' });

    // Importing our own export neither duplicates nor changes the events that are already here.
    const reimport = await upload(res.body);
    expect(reimport.body).toEqual({ imported: 0, added: 0, updated: 0 });
    // Nor does an export from before 0.8.7, whose UIDs end in @hearth.
    const older = await upload(res.body.replace(/@homewick/g, '@hearth'));
    expect(older.body).toEqual({ imported: 0, added: 0, updated: 0 });
    expect((await list('2026-07-10', '2026-07-10')).filter((o) => o.title.startsWith('Camping'))).toHaveLength(1);
  });

  it('rejects wrong tokens, and rotating (admin only) retires the old address', async () => {
    const info = (await makeLink()).body;
    const path = new URL(info.icsUrl).pathname;
    expect((await t.app.inject({ method: 'GET', url: '/ical/wrong-token.ics' })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: path.replace(/\.ics$/, '') })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: path })).statusCode).toBe(200);

    // The address is a credential: only admins see it, copy it or change it.
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    for (const who of [adult, child]) {
      expect((await as(who.cookie)('POST', '/api/calendar/export/rotate', { parentPin: TEST_PIN })).status).toBe(403);
      const seen = await as(who.cookie)('GET', '/api/calendar/export');
      expect(seen.status).toBe(403);
      expect(JSON.stringify(seen.body)).not.toContain('/ical/');
    }

    // A new address takes the admin's PIN, checked by the server.
    expect((await t.api('POST', '/api/calendar/export/rotate')).body).toMatchObject({ error: 'parent_pin_required' });
    expect((await t.api('POST', '/api/calendar/export/rotate', { parentPin: '864208' })).status).toBe(401);
    const rotated = await t.api<{ icsUrl: string; webcalUrl: string }>('POST', '/api/calendar/export/rotate', { parentPin: TEST_PIN });
    expect(rotated.status).toBe(200);
    expect(rotated.body.icsUrl).not.toBe(info.icsUrl);
    expect(rotated.body.webcalUrl).toMatch(/^webcal:\/\//);
    // 24 random bytes, base64url: 32 characters.
    expect(new URL(rotated.body.icsUrl).pathname).toMatch(/^\/ical\/[A-Za-z0-9_-]{32}\.ics$/);
    expect((await t.app.inject({ method: 'GET', url: path })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: new URL(rotated.body.icsUrl).pathname })).statusCode).toBe(200);
  });

  it('an admin can switch the feed off (with their PIN); it stays off until they make a new address', async () => {
    const info = (await makeLink()).body;
    const path = new URL(info.icsUrl).pathname;
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    expect((await as(adult.cookie)('DELETE', '/api/calendar/export', { parentPin: TEST_PIN })).status).toBe(403);
    expect((await t.api('DELETE', '/api/calendar/export')).body).toMatchObject({ error: 'parent_pin_required' });
    const off = await t.api('DELETE', '/api/calendar/export', { parentPin: TEST_PIN });
    expect(off.status).toBe(200);
    expect(off.body).toEqual({ icsUrl: null, webcalUrl: null });
    expect((await t.app.inject({ method: 'GET', url: path })).statusCode).toBe(404);
    // Asking for the address does not quietly make a new one.
    expect((await t.api('GET', '/api/calendar/export')).body).toEqual({ icsUrl: null, webcalUrl: null });
    const on = await t.api<{ icsUrl: string }>('POST', '/api/calendar/export/rotate', { parentPin: TEST_PIN });
    expect(on.body.icsUrl).not.toBe(info.icsUrl);
    expect((await t.app.inject({ method: 'GET', url: new URL(on.body.icsUrl).pathname })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: path })).statusCode).toBe(404);
  });

  it('replaces the address when an admin is removed or stops being one, and tells the other admins', async () => {
    const address = async () => new URL((await t.api<{ icsUrl: string }>('GET', '/api/calendar/export')).body.icsUrl).pathname;
    const opens = async (path: string) => (await t.app.inject({ method: 'GET', url: path })).statusCode;
    const kim = await t.addMember({ name: 'Kim', role: 'admin' });
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    await makeLink();
    const first = await address();

    // Changes that take nobody's admin role away leave it alone.
    await t.api('PATCH', `/api/members/${jo.member.id}`, { role: 'child', parentPin: TEST_PIN });
    await t.api('DELETE', `/api/members/${jo.member.id}`, { parentPin: TEST_PIN });
    expect(await address()).toBe(first);

    await t.api('PATCH', `/api/members/${kim.member.id}`, { role: 'adult', parentPin: TEST_PIN });
    const second = await address();
    expect(second).not.toBe(first);
    expect(await opens(first)).toBe(404);
    expect(await opens(second)).toBe(200);
    expect(published).toContain('feeds');
    const log = (await t.api<{ items: { summary: string }[] }>('GET', '/api/activity')).body;
    expect(JSON.stringify(log)).toContain('The family calendar address was changed because Kim is no longer an admin');
    await vi.waitFor(async () => expect(JSON.stringify((await t.api('GET', '/api/notifications')).body)).toContain('Family calendar address changed'));

    await t.api('PATCH', `/api/members/${kim.member.id}`, { role: 'admin', parentPin: TEST_PIN });
    expect(await address()).toBe(second);
    await t.api('DELETE', `/api/members/${kim.member.id}`, { parentPin: TEST_PIN });
    expect(await address()).not.toBe(second);
    expect(await opens(second)).toBe(404);
  });

  it('leaves a feed that is switched off alone when an admin goes', async () => {
    const kim = await t.addMember({ name: 'Kim', role: 'admin' });
    await t.api('DELETE', '/api/calendar/export', { parentPin: TEST_PIN });
    await t.api('DELETE', `/api/members/${kim.member.id}`, { parentPin: TEST_PIN });
    expect((await t.api('GET', '/api/calendar/export')).body).toEqual({ icsUrl: null, webcalUrl: null });
  });

  it('describes timezones with the right daylight-saving rules', () => {
    expect(vtimezone('Europe/London')).toContain('RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU');
    expect(vtimezone('Europe/London')).toContain('RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU');
    expect(vtimezone('America/New_York')).toContain('RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU');
    expect(vtimezone('Asia/Kolkata')).toContain('TZOFFSETTO:+0530');
    expect(vtimezone('Not/AZone')).toBeNull();
  });
});

/* ───────────────────────── Roles, service, notify ───────────────────── */

describe('roles', () => {
  it('lets a wall display read the calendar but not change it', async () => {
    const event = await weekly();
    const display = as(await displayCookie());
    expect((await display('GET', '/api/events?from=2026-03-01&to=2026-03-31')).status).toBe(200);
    expect((await display('GET', `/api/events/${event.id}`)).status).toBe(200);
    expect((await display('GET', '/api/categories')).status).toBe(200);
    expect((await display('GET', '/api/calendar/feeds')).status).toBe(200);
    expect((await display('POST', '/api/events', { title: 'x', start: '2026-06-10T14:00:00.000Z', end: '2026-06-10T15:00:00.000Z' })).status).toBe(403);
    expect((await display('PATCH', `/api/events/${event.id}`, { title: 'x' })).status).toBe(403);
    expect((await display('DELETE', `/api/events/${event.id}`)).status).toBe(403);
    expect((await display('POST', '/api/categories', { name: 'x' })).status).toBe(403);
    expect((await display('POST', '/api/calendar/export/rotate')).status).toBe(403);
    // The subscription address works without signing in, so it would outlive unlinking the display.
    expect((await display('GET', '/api/calendar/export')).status).toBe(403);
  });

  it('requires a session for the API', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/events?from=2026-03-01&to=2026-03-31' })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/calendar/export' })).statusCode).toBe(401);
  });
});

describe('events service', () => {
  it('exposes occurrences (local, feed and birthday) to other modules', async () => {
    await weekly();
    await t.api('POST', '/api/members', { parentPin: TEST_PIN, name: 'Sam', birthday: '2018-03-14' });
    const service = t.app.services.events!;
    const occ = service.occurrences('2026-03-09', '2026-03-17');
    expect(occ.map((o) => [o.title, o.occurrenceStart])).toEqual([
      ['Swimming', '2026-03-10T09:00:00.000Z'],
      ["🎂 Sam's birthday", '2026-03-14'],
      ['Swimming', '2026-03-17T09:00:00.000Z'],
    ]);
    expect(service.occurrences('2026-03-10T09:30:00.000Z', '2026-03-10T09:30:00.000Z').map((o) => o.title)).toEqual(['Swimming']);
    // Over-long windows are clamped rather than refused for internal callers.
    expect(service.occurrences('2026-03-01', '2040-01-01').length).toBeGreaterThan(200);
  });
});

describe('notifications', () => {
  it('tells the other people on an event when it is created or moved, but not the person who did it', async () => {
    vi.useFakeTimers({ now: new Date('2026-05-01T12:00:00.000Z'), toFake: ['Date'] });
    const send = vi.fn(async (..._args: any[]) => undefined);
    t.app.services.notify = { send };
    const sam = await t.addMember({ name: 'Sam', role: 'child' });

    const event = await create({ title: 'Dentist', location: 'High Street', start: '2026-06-10T14:00:00.000Z', end: '2026-06-10T14:30:00.000Z', memberIds: [sam.member.id] });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({
      kind: 'event',
      title: 'New event: Dentist',
      url: expect.stringMatching(/^\/calendar\?date=2026-06-10&event=/),
      memberIds: [sam.member.id],
      exceptMemberId: t.admin.id,
    });
    expect(send.mock.calls[0][0].body).toContain('Wed 10 Jun');
    expect(send.mock.calls[0][0].body).toContain('15:00'); // household time, not UTC
    expect(send.mock.calls[0][0].body).toContain('High Street');
    expect(send.mock.calls[0][0].body).toContain('Alex');

    // Renaming is not a move.
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist (check-up)' });
    expect(send).toHaveBeenCalledTimes(1);

    await t.api('PATCH', `/api/events/${event.id}`, { start: '2026-06-11T09:00:00.000Z', end: '2026-06-11T09:30:00.000Z' });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toMatchObject({ kind: 'event', title: 'Event moved: Dentist (check-up)', url: expect.stringMatching(/^\/calendar\?date=2026-06-11&event=/), exceptMemberId: t.admin.id });

    // Only for me: nobody else to tell.
    await create({ title: 'Run', start: '2026-06-12T06:00:00.000Z', end: '2026-06-12T07:00:00.000Z', memberIds: [t.admin.id] });
    expect(send).toHaveBeenCalledTimes(2);

    // Whole-family events go to everyone (no memberIds) except the author; all-day wording has no time.
    await as(sam.cookie)('POST', '/api/events', { title: 'Beach day', allDay: true, start: '2026-08-01', end: '2026-08-02' });
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2][0]).toMatchObject({ title: 'New event: Beach day', exceptMemberId: sam.member.id, url: expect.stringMatching(/^\/calendar\?date=2026-08-01&event=/) });
    expect(send.mock.calls[2][0].memberIds).toBeUndefined();
    expect(send.mock.calls[2][0].body).toContain('Sat 1 Aug – Sun 2 Aug');

    // Something already over is history being filled in.
    await create({ title: 'Last year', start: '2025-06-12T06:00:00.000Z', end: '2025-06-12T07:00:00.000Z' });
    expect(send).toHaveBeenCalledTimes(3);

    // Moving one date of a series notifies about that date.
    const series = await weekly({ start: '2026-06-02T08:00:00.000Z', end: '2026-06-02T09:00:00.000Z' });
    expect(send).toHaveBeenCalledTimes(4);
    await t.api('PATCH', `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-06-09T08:00:00.000Z')}`, {
      start: '2026-06-09T15:00:00.000Z',
      end: '2026-06-09T16:00:00.000Z',
    });
    expect(send).toHaveBeenCalledTimes(5);
    expect(send.mock.calls[4][0]).toMatchObject({ title: 'Event moved: Swimming', url: expect.stringMatching(/^\/calendar\?date=2026-06-09&event=/) });
  });

  it('carries on when notifications are unavailable or fail', async () => {
    t.app.services.notify = undefined;
    await create({ title: 'Quiet', start: '2027-06-10T14:00:00.000Z', end: '2027-06-10T14:30:00.000Z' });
    t.app.services.notify = {
      send: vi.fn(async (..._args: any[]) => {
        throw new Error('push is down');
      }),
    };
    const res = await t.api('POST', '/api/events', { title: 'Still fine', start: '2027-06-10T14:00:00.000Z', end: '2027-06-10T14:30:00.000Z' });
    expect(res.status).toBe(200);
  });
});

/* ──────────────────────── Who can see and change what ───────────────────── */

describe('access by role', () => {
  const secret = 'https://calendar.example.com/private-SECRETTOKEN/basic.ics';

  it('shows a subscribed calendar’s address to grown-ups only, and never repeats it in an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async (..._args: any[]) => { throw new Error(`connect failed for ${secret}`); }));
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const display = await displayCookie();
    const made = await t.api<CalendarFeed>('POST', '/api/calendar/feeds', { name: 'School', url: secret });
    expect(made.body.lastError).toMatch(/^Could not reach/);

    for (const [who, cookie] of [['admin', t.cookie], ['adult', adult.cookie]] as const) {
      const feeds = (await as(cookie)<CalendarFeed[]>('GET', '/api/calendar/feeds')).body;
      expect(feeds[0], who).toMatchObject({ name: 'School', url: secret });
    }
    for (const [who, cookie] of [['child', child.cookie], ['display', display]] as const) {
      const res = await as(cookie)<CalendarFeed[]>('GET', '/api/calendar/feeds');
      expect(res.status, who).toBe(200);
      expect(res.body[0], who).toMatchObject({ id: made.body.id, name: 'School', eventCount: 0 });
      expect(res.body[0], who).not.toHaveProperty('url');
      expect(res.body[0].lastError, who).toBe('This calendar could not be read.');
      expect(JSON.stringify(res.body), who).not.toContain('SECRETTOKEN');
    }
    // "Sync now" answers with the same row, so it follows the same rule.
    const synced = await as(child.cookie)<CalendarFeed>('POST', `/api/calendar/feeds/${made.body.id}/sync`);
    expect(synced.status).toBe(200);
    expect(JSON.stringify(synced.body)).not.toContain('SECRETTOKEN');
    expect(synced.body).not.toHaveProperty('url');
  });

  it('lets a child change only an event they made or are named on, like deleting', async () => {
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    const base = { start: '2026-07-01T10:00:00.000Z', end: '2026-07-01T11:00:00.000Z' };
    const grownUps = (await as(adult.cookie)<CalendarEvent>('POST', '/api/events', { title: 'Dentist', ...base })).body;
    const named = (await as(adult.cookie)<CalendarEvent>('POST', '/api/events', { title: 'Swimming', memberIds: [sam.member.id], ...base })).body;
    const mine = (await as(sam.cookie)<CalendarEvent>('POST', '/api/events', { title: 'Sleepover', ...base })).body;

    // A grown-up's event: no change, and no way of adding themselves so as to delete it afterwards.
    const take = await as(sam.cookie)('PATCH', `/api/events/${grownUps.id}`, { title: 'x', memberIds: [sam.member.id] });
    expect(take.status).toBe(403);
    expect((await as(sam.cookie)('DELETE', `/api/events/${grownUps.id}`)).status).toBe(403);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${grownUps.id}`)).body).toMatchObject({ title: 'Dentist', memberIds: [] });
    expect((await as(kit.cookie)('PATCH', `/api/events/${named.id}`, { title: 'x' })).status).toBe(403);

    expect((await as(sam.cookie)('PATCH', `/api/events/${named.id}`, { title: 'Swim club' })).status).toBe(200);
    expect((await as(sam.cookie)('PATCH', `/api/events/${mine.id}`, { title: 'Sleepover at Kit’s' })).status).toBe(200);
    // Grown-ups change anything; a wall display cannot write at all.
    expect((await as(adult.cookie)('PATCH', `/api/events/${grownUps.id}`, { title: 'Dentist 2' })).status).toBe(200);
    expect((await t.api('PATCH', `/api/events/${named.id}`, { title: 'Swimming' })).status).toBe(200);
    expect((await as(await displayCookie())('PATCH', `/api/events/${grownUps.id}`, { title: 'x' })).status).toBe(403);
  });

  it('never lets an import replace an event it did not bring in, and writes it to the activity log', async () => {
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const handmade = await create({ title: 'Parents’ evening', start: '2026-07-02T17:00:00.000Z', end: '2026-07-02T18:00:00.000Z' });
    const file = (uid: string, title: string) =>
      ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${uid}`, 'DTSTART:19990101T100000Z', 'DTEND:19990101T110000Z', `SUMMARY:${title}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');

    // Naming an event by Homewick's own id changes nothing (and adds no copy).
    for (const [who, cookie] of [['child', sam.cookie], ['adult', adult.cookie], ['admin', t.cookie]] as const) {
      expect((await upload(file(`${handmade.id}@homewick`, 'gone'), cookie)).body, who).toEqual({ imported: 0, added: 0, updated: 0 });
    }
    expect((await t.api<CalendarEvent>('GET', `/api/events/${handmade.id}`)).body).toMatchObject({ title: 'Parents’ evening', start: '2026-07-02T17:00:00.000Z' });

    // What a grown-up imported is theirs: a child cannot refresh it, the grown-up can.
    expect((await upload(file('club@school', 'Chess club'), adult.cookie)).body).toEqual({ imported: 1, added: 1, updated: 0 });
    expect((await upload(file('club@school', 'Hijacked'), sam.cookie)).body).toEqual({ imported: 0, added: 0, updated: 0 });
    expect((await upload(file('club@school', 'Chess club (Weds)'), adult.cookie)).body).toEqual({ imported: 1, added: 0, updated: 1, changed: 1 });
    // A child's own import stays theirs to refresh.
    expect((await upload(file('mine@school', 'Choir'), sam.cookie)).body).toEqual({ imported: 1, added: 1, updated: 0 });
    expect((await upload(file('mine@school', 'Choir (Thurs)'), sam.cookie)).body).toEqual({ imported: 1, added: 0, updated: 1, changed: 1 });
    expect((await list('1999-01-01', '1999-01-02')).map((o) => o.title).sort()).toEqual(['Chess club (Weds)', 'Choir (Thurs)']);

    const log = (await t.api<{ entries: { summary: string }[] }>('GET', '/api/activity?module=calendar')).body.entries.map((i) => i.summary);
    expect(log).toEqual(expect.arrayContaining(['Jo imported 1 event from a calendar file', 'Sam imported 1 event from a calendar file']));
  });

  it('tells a wall display the day of a birthday, never the year or an age', async () => {
    const sam = await t.api('POST', '/api/members', { parentPin: TEST_PIN, name: 'Sam', role: 'child', birthday: '2018-03-14' });
    const display = await displayCookie();
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });

    const seen = (await as(display)<EventOccurrence[]>('GET', '/api/events?from=2026-03-01&to=2026-03-31')).body.filter((o) => o.source === 'birthday');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ title: "🎂 Sam's birthday", start: '2026-03-14', end: '2026-03-14', occurrenceStart: '2026-03-14', description: '' });
    expect(withoutIdsOrTimes(JSON.stringify(seen))).not.toContain('2018');
    expect((await as(display)('GET', `/api/events/birthday-${sam.body.id}`)).status).toBe(404);

    // Everyone else is unchanged.
    const full = (await as(adult.cookie)<EventOccurrence[]>('GET', '/api/events?from=2026-03-01&to=2026-03-31')).body.find((o) => o.source === 'birthday')!;
    expect(full).toMatchObject({ start: '2018-03-14', description: 'Sam turns 8' });
    expect((await as(adult.cookie)('GET', `/api/events/birthday-${sam.body.id}`)).status).toBe(200);
  });
});

describe('the lists in a repeat rule', () => {
  const list = (count: number, value: (i: number) => number | string): string => Array.from({ length: count }, (_, i) => value(i)).join(',');

  it('keeps each value once, and refuses more values than a list can mean', () => {
    expect(normaliseRule('FREQ=YEARLY;BYYEARDAY=1,01,+1,2,1;BYDAY=MO,+1TU,1TU,MO;BYMONTH=3,3')).toBe('FREQ=YEARLY;BYYEARDAY=1,2;BYDAY=MO,+1TU;BYMONTH=3');
    expect(() => normaliseRule(`FREQ=YEARLY;BYWEEKNO=${list(53, (i) => i + 1)},-1`)).toThrow('bad BYWEEKNO');
  });

  it('refuses a rule longer than the event form can send', () => {
    const long = `FREQ=YEARLY;BYYEARDAY=${list(200, () => 366)}`;
    expect(long.length).toBeGreaterThan(MAX_RULE_LENGTH);
    expect(() => normaliseRule(long)).toThrow('too long');
  });

  it('counts a rule with long lists as more work', () => {
    const start = Date.UTC(2000, 0, 1, 9);
    const read = (rule: string) => withRepeatBudget(() => expand(rule, start, start, Date.UTC(2040, 0, 1), 1000), 800);
    expect(read('FREQ=YEARLY')).toHaveLength(40);
    expect(() => read(`FREQ=YEARLY;BYYEARDAY=${list(100, (i) => i + 1)}`)).toThrow(TooMuchRepeating);
  });

  it('does not walk an over-long rule that is stored already: it shows on its first date only', () => {
    const start = Date.UTC(1904, 0, 1, 9);
    const stored = `FREQ=YEARLY;COUNT=2000;BYYEARDAY=${list(100_000, () => 366)}`;
    withRepeatBudget(() => {
      expect(expand(stored, start, Date.UTC(1904, 0, 1), Date.UTC(2030, 0, 1))).toEqual([start]);
      expect(expand(stored, start, Date.UTC(2026, 0, 1), Date.UTC(2030, 0, 1))).toEqual([]);
      expect(lastOccurrence(stored, start)).toBe(start);
      expect(countBound(stored, start)).toBeNull();
    }, 1);
  });

  it('takes a file with a very long list as a single event', async () => {
    const content = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:long-list', 'DTSTART:20260601T090000Z', `RRULE:FREQ=YEARLY;COUNT=2000;BYYEARDAY=${list(200_000, () => 366)}`, 'SUMMARY:Long list', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    expect((await upload(content)).body).toMatchObject({ added: 1 });
    const stored = t.app.db.prepare('SELECT rrule FROM calendar_events WHERE uid = ?').get('long-list') as { rrule: string | null };
    expect(stored.rrule).toBeNull();
  }, 30_000);
});

describe('where a repeat that stops after a number of times ends', () => {
  const FOREVER = 8_640_000_000_000_000;
  type Kept = { end_ms: number; count_from: number | null; count_last: number | null };
  const kept = (id: string): Kept => t.app.db.prepare('SELECT end_ms, count_from, count_last FROM calendar_events WHERE id = ?').get(id) as Kept;
  const series = async (rrule: string): Promise<string> => {
    const res = await t.api<CalendarEvent>('POST', '/api/events', { title: 'Long run', start: '2000-01-01T09:00:00.000Z', end: '2000-01-01T10:00:00.000Z', rrule });
    expect(res.status).toBe(200);
    return res.body.id;
  };
  /** A row with nothing worked out: taken to go on for ever. */
  const asBefore = (id: string) => t.app.db.prepare('UPDATE calendar_events SET end_ms = ?, count_from = NULL, count_last = NULL WHERE id = ?').run(FOREVER, id);
  const workOut = () => {
    const store = calendarHooks(t.app).store;
    let steps = 0;
    while (store.workOutCountEnds(t.app.settings.get().timezone) && steps < 1000) steps += 1;
  };

  it('is worked out when the event is saved, however long the count, and bounds what range reads pick up', async () => {
    const id = await series('FREQ=DAILY;COUNT=5000');
    const last = Date.UTC(2000, 0, 1, 9) + 4999 * 86_400_000;
    expect(kept(id)).toMatchObject({ count_from: Date.UTC(2000, 0, 1, 9), count_last: last });
    expect(kept(id).end_ms).toBeLessThan(Date.UTC(2014, 0, 1));
    expect(calendarHooks(t.app).store.eventsInWindow(Date.UTC(2026, 0, 1), Date.UTC(2026, 1, 1))).toEqual([]);
    expect((await list('2013-09-01', '2013-09-30')).length).toBe(8);
  });

  it('is worked out once for events saved before it was kept', async () => {
    const id = await series('FREQ=DAILY;COUNT=5000');
    const endless = await series('FREQ=WEEKLY');
    const worked = kept(id);
    asBefore(id);
    workOut();
    expect(kept(id)).toEqual(worked);
    expect(kept(endless)).toMatchObject({ end_ms: FOREVER, count_from: null });
    expect(calendarHooks(t.app).store.workOutCountEnds(t.app.settings.get().timezone)).toBe(false);
  });

  it('is worked out again when the household moves time zone', async () => {
    const id = await series('FREQ=DAILY;COUNT=3000');
    workOut();
    const before = kept(id).count_from!;
    calendarHooks(t.app).store.workOutCountEnds('America/New_York');
    calendarHooks(t.app).store.workOutCountEnds('America/New_York');
    expect(kept(id).count_from).toBe(before - 5 * 3_600_000);
  });

  it('is filled in for old events by a background job, after start-up', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2026-05-20T12:00:00.000Z') });
    const house = await createTestApp({ config: { disableJobs: false } });
    try {
      const made = await house.api<CalendarEvent>('POST', '/api/events', { title: 'Long run', start: '2000-01-01T09:00:00.000Z', end: '2000-01-01T10:00:00.000Z', rrule: 'FREQ=DAILY;COUNT=5000' });
      house.app.db.prepare('UPDATE calendar_events SET end_ms = ?, count_from = NULL, count_last = NULL').run(FOREVER);
      const endOf = () => (house.app.db.prepare('SELECT end_ms FROM calendar_events WHERE id = ?').get(made.body.id) as { end_ms: number }).end_ms;
      expect(endOf()).toBe(FOREVER);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(endOf()).toBeLessThan(Date.UTC(2014, 0, 1));
    } finally {
      await house.close();
    }
  }, 60_000);

  it('is used when the calendar is read, without walking the series again', async () => {
    const id = await series('FREQ=DAILY;COUNT=99999');
    const e = calendarHooks(t.app).store.event(id)!;
    const start = Date.UTC(2000, 0, 1, 9);
    const read = () => expand(e.rrule!, start, Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 7, 23), 100, e.countBound);
    // Only the days in the window are walked.
    expect(withRepeatBudget(read, 100)).toHaveLength(7);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${id}`)).body).not.toHaveProperty('countBound');
  });
});

/* ─────────────────────── Children and grown-ups' plans ──────────────────── */

describe('what stays with the person who made an event', () => {
  const at = (date: string) => enc(`${date}T09:00:00.000Z`);

  it('splitting a series does not make the child who split it its maker', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const series = await weekly({ memberIds: [sam.member.id] });
    const api = as(sam.cookie);
    const onward = await api<CalendarEvent>('PATCH', `/api/events/${series.id}?scope=following&occurrenceStart=${at('2026-03-17')}`, {});
    const single = await api<CalendarEvent>('PATCH', `/api/events/${series.id}?scope=one&occurrenceStart=${at('2026-03-10')}`, {});
    for (const split of [onward, single]) {
      expect(split.body.createdBy).toBe(t.admin.id);
      await t.api('PATCH', `/api/events/${split.body.id}`, { memberIds: [] });
      expect((await api('PATCH', `/api/events/${split.body.id}`, { title: 'Mine' })).status).toBe(403);
      expect((await api('DELETE', `/api/events/${split.body.id}`)).status).toBe(403);
    }
  });

  it('a child cannot delete a group booking with its event', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const booking = { total: 90, split: 'equal', shares: [{ memberId: t.admin.id }] };
    const trip = await create({ title: 'Zoo', start: '2026-06-10T09:00:00.000Z', end: '2026-06-10T15:00:00.000Z', memberIds: [sam.member.id], booking });
    const api = as(sam.cookie);
    for (const url of [`/api/events/${trip.id}`, `/api/events/${trip.id}?scope=one`]) expect((await api('DELETE', url)).status).toBe(403);

    // The last date of a booked series takes the series with it, so that stays too.
    const short = await weekly({ rrule: 'FREQ=WEEKLY;COUNT=1', memberIds: [sam.member.id], booking });
    expect((await api('DELETE', `/api/events/${short.id}?scope=one&occurrenceStart=${at('2026-03-03')}`)).status).toBe(403);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${short.id}`)).body.booking).not.toBeNull();

    // A booked single date is left on the calendar when a child deletes the rest of its series.
    const series = await weekly({ title: 'Judo', memberIds: [sam.member.id] });
    const booked = await t.api<CalendarEvent>('PATCH', `/api/events/${series.id}?scope=one&occurrenceStart=${at('2026-03-10')}`, { title: 'Judo trip', booking });
    expect((await api('DELETE', `/api/events/${series.id}`)).status).toBe(200);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${booked.body.id}`)).body.booking).toMatchObject({ total: 90 });
    expect((await t.api<CalendarEvent>('GET', `/api/events/${trip.id}`)).body.booking).toMatchObject({ total: 90 });
    expect((await t.api('DELETE', `/api/events/${trip.id}`)).status).toBe(200);
  });

  it('a child puts back only what they could have deleted', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const robin = await t.addMember({ name: 'Robin', role: 'child' });
    const trash = async (cookie: string) => (await as(cookie)<{ id: string; title: string }[]>('GET', '/api/trash')).body;

    const plans = await weekly({ title: 'Grown-ups’ plan' });
    await t.api('DELETE', `/api/events/${plans.id}?scope=one&occurrenceStart=${at('2026-03-10')}`);
    await t.api('DELETE', `/api/events/${plans.id}`);
    expect(await trash(sam.cookie)).toEqual([]);

    const club = await weekly({ title: 'Club', memberIds: [sam.member.id] });
    const date = await t.api<{ trashId: string }>('DELETE', `/api/events/${club.id}?scope=one&occurrenceStart=${at('2026-03-10')}`);
    expect((await as(robin.cookie)('POST', `/api/trash/${date.body.trashId}/restore`)).status).toBe(403);
    expect((await as(sam.cookie)('POST', `/api/trash/${date.body.trashId}/restore`)).status).toBe(200);
    const whole = await t.api<{ trashId: string }>('DELETE', `/api/events/${club.id}`);
    expect((await as(robin.cookie)('POST', `/api/trash/${whole.body.trashId}/restore`)).status).toBe(403);
    expect((await as(sam.cookie)('POST', `/api/trash/${whole.body.trashId}/restore`)).status).toBe(200);

    const booking = { total: 30, split: 'equal', shares: [{ memberId: t.admin.id }] };
    const paid = await create({ title: 'Cinema', start: '2026-06-10T09:00:00.000Z', end: '2026-06-10T11:00:00.000Z', memberIds: [sam.member.id], booking });
    const gone = await t.api<{ trashId: string }>('DELETE', `/api/events/${paid.id}`);
    expect((await as(sam.cookie)('POST', `/api/trash/${gone.body.trashId}/restore`)).status).toBe(404);
    expect((await t.api('POST', `/api/trash/${gone.body.trashId}/restore`)).status).toBe(200);
  });

  it('sends only so many new and moved notifications for one child in an hour, and all of a grown-up’s', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-05-01T12:00:00.000Z') });
    const send = vi.fn(async (..._args: any[]) => undefined);
    t.app.services.notify = { send } as never;
    const jo = await t.addMember({ name: 'Jo', role: 'child' });
    const plan = (title: string) => ({ title, start: '2026-06-10T09:00:00.000Z', end: '2026-06-10T10:00:00.000Z' });
    const byJo = async (title: string) => expect((await as(jo.cookie)('POST', '/api/events', plan(title))).status).toBe(200);
    for (let i = 0; i < 25; i++) await byJo(`Plan ${i}`);
    expect(send).toHaveBeenCalledTimes(20);
    expect(await list('2026-06-10', '2026-06-10')).toHaveLength(25);
    vi.setSystemTime(Date.now() + 3_600_000);
    await byJo('Later');
    expect(send).toHaveBeenCalledTimes(21);

    send.mockClear();
    for (let i = 0; i < 22; i++) await create(plan(`Term ${i}`));
    expect(send).toHaveBeenCalledTimes(22);
  });
});

/* ──────────────────────── Dates, restoring and searching ─────────────────── */

describe('the date in the hour the clocks skip', () => {
  const skipped = enc('2026-03-29T01:30:00.000Z'); // 01:30 does not exist that night: it is shown at 02:30
  const night = () => create({ title: 'Night feed', start: '2026-03-27T01:30:00.000Z', end: '2026-03-27T01:45:00.000Z', rrule: 'FREQ=DAILY;COUNT=5' });
  const days = async () => starts(await list('2026-03-27', '2026-03-31'));

  it('can be changed or deleted on its own, and stays deleted when the series is moved', async () => {
    const series = await night();
    expect(await days()).toContain('2026-03-29T01:30:00.000Z');
    const one = await t.api<CalendarEvent>('PATCH', `/api/events/${series.id}?scope=one&occurrenceStart=${skipped}`, { title: 'Just that night' });
    expect(one.status).toBe(200);
    expect(one.body.start).toBe('2026-03-29T01:30:00.000Z');
    expect((await list('2026-03-29', '2026-03-29')).map((o) => o.title)).toEqual(['Just that night']);

    const other = await night();
    expect((await t.api('DELETE', `/api/events/${other.id}?scope=one&occurrenceStart=${skipped}`)).status).toBe(200);
    await t.api('PATCH', `/api/events/${other.id}`, { start: '2026-03-27T09:00:00.000Z', end: '2026-03-27T09:15:00.000Z' });
    expect((await list('2026-03-29', '2026-03-29')).filter((o) => o.id === other.id)).toEqual([]);
  });

  it('can end a series, but not carry one on an hour late', async () => {
    const series = await night();
    const onward = await t.api<{ message: string }>('PATCH', `/api/events/${series.id}?scope=following&occurrenceStart=${skipped}`, { title: 'x' });
    expect(onward.status).toBe(400);
    expect(onward.body.message).toMatch(/clocks go forward/);
    expect((await t.api('DELETE', `/api/events/${series.id}?scope=following&occurrenceStart=${skipped}`)).status).toBe(200);
    expect(await days()).toEqual(['2026-03-27T01:30:00.000Z', '2026-03-28T01:30:00.000Z']);
  });
});

it('shows a wall display a birthday in every year it asks for, so the first does not give the year of birth', async () => {
  await t.api('POST', '/api/members', { parentPin: TEST_PIN, name: 'Sam', role: 'child', birthday: '2018-03-14' });
  const url = '/api/events?from=2015-01-01&to=2018-12-31';
  const shown = (await as(await displayCookie())<EventOccurrence[]>('GET', url)).body.filter((o) => o.source === 'birthday');
  expect(starts(shown)).toEqual(['2015-03-14', '2016-03-14', '2017-03-14', '2018-03-14']);
  expect((await list('2015-01-01', '2018-12-31')).filter((o) => o.source === 'birthday')).toHaveLength(1);
});

describe('putting dates back after the series has been moved to another time', () => {
  const remove = async (id: string, scope: string, date: string) =>
    (await t.api<{ trashId: string }>('DELETE', `/api/events/${id}?scope=${scope}&occurrenceStart=${enc(`${date}T09:00:00.000Z`)}`)).body.trashId;
  const move = (id: string) => t.api('PATCH', `/api/events/${id}`, { start: '2026-03-03T10:00:00.000Z', end: '2026-03-03T11:00:00.000Z' });
  const march = async () => starts(await list('2026-03-01', '2026-03-28'));
  const allMoved = ['2026-03-03T10:00:00.000Z', '2026-03-10T10:00:00.000Z', '2026-03-17T10:00:00.000Z', '2026-03-24T10:00:00.000Z'];

  it('brings back one date', async () => {
    const series = await weekly();
    const trashId = await remove(series.id, 'one', '2026-03-10');
    await move(series.id);
    expect((await t.api('POST', `/api/trash/${trashId}/restore`)).status).toBe(200);
    expect(await march()).toEqual(allMoved);
  });

  it('brings back a date and every one after it, keeping the dates already left out', async () => {
    const series = await weekly({ rrule: 'FREQ=WEEKLY;UNTIL=20260324T090000Z' });
    await remove(series.id, 'one', '2026-03-24');
    const trashId = await remove(series.id, 'following', '2026-03-17');
    await move(series.id);
    expect((await t.api('POST', `/api/trash/${trashId}/restore`)).status).toBe(200);
    expect(await march()).toEqual(allMoved.slice(0, 3));
  });

  it('says so when the date can no longer be put back', async () => {
    const series = await weekly();
    const trashId = await remove(series.id, 'one', '2026-03-10');
    await t.api('PATCH', `/api/events/${series.id}`, { rrule: null });
    const res = await t.api<{ message: string }>('POST', `/api/trash/${trashId}/restore`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/can’t be put back/);
  });
});

describe('searching the calendar', () => {
  const search = async (q: string) =>
    (await t.api<{ hits: { module: string; title: string }[] }>('GET', `/api/search?q=${enc(q)}`)).body.hits.filter((h) => h.module === 'calendar').map((h) => h.title);

  it('finds a single date changed on its own', async () => {
    const series = await weekly();
    await t.api('PATCH', `/api/events/${series.id}?scope=one&occurrenceStart=${enc('2026-03-10T09:00:00.000Z')}`, { title: 'Swimming gala' });
    expect(await search('gala')).toEqual(['Swimming gala']);
  });

  it('lists a person’s coming events, soonest first, without series that have ended', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-05-01T12:00:00.000Z') });
    const finn = await t.addMember({ name: 'Finn', role: 'child' });
    const memberIds = [finn.member.id];
    for (let i = 0; i < 22; i++) await create({ title: `Old ${i}`, start: '2025-01-07T09:00:00.000Z', end: '2025-01-07T10:00:00.000Z', rrule: 'FREQ=WEEKLY;COUNT=3', memberIds });
    await create({ title: 'Weekly since last year', start: '2025-01-03T09:00:00.000Z', end: '2025-01-03T10:00:00.000Z', rrule: 'FREQ=WEEKLY', memberIds });
    await create({ title: 'Dentist', start: '2026-05-04T09:00:00.000Z', end: '2026-05-04T10:00:00.000Z', memberIds });
    expect((await search('Finn')).sort()).toEqual(['Dentist', 'Weekly since last year']);
  });
});

describe('one event asked for by itself', () => {
  const single = async (id: string) => (await t.api<CalendarEvent & { nextStart?: string }>('GET', `/api/events/${id}`)).body;

  it('says which date a repeat is on next, and its last once it has finished', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-05-01T12:00:00.000Z') });
    const endless = await create({ title: 'Book club', start: '2024-01-09T19:00:00.000Z', end: '2024-01-09T20:00:00.000Z', rrule: 'FREQ=MONTHLY' });
    expect((await single(endless.id)).nextStart).toBe('2026-05-09T18:00:00.000Z');
    await t.api('DELETE', `/api/events/${endless.id}?scope=one&occurrenceStart=${enc('2026-05-09T18:00:00.000Z')}`);
    expect((await single(endless.id)).nextStart).toBe('2026-06-09T18:00:00.000Z');
    expect((await single(endless.id)).start).toBe('2024-01-09T19:00:00.000Z');

    const over = await create({ title: 'Course', start: '2025-01-07T09:00:00.000Z', end: '2025-01-07T10:00:00.000Z', rrule: 'FREQ=WEEKLY;COUNT=3' });
    expect((await single(over.id)).nextStart).toBe('2025-01-21T09:00:00.000Z');
    const once = await create({ title: 'Dentist', start: '2025-01-07T09:00:00.000Z', end: '2025-01-07T10:00:00.000Z' });
    expect((await single(once.id)).nextStart).toBeUndefined();
  });
});

describe('time zone names', () => {
  it('does not look up a name longer than any zone has', () => {
    const looked = vi.spyOn(Intl, 'DateTimeFormat');
    try {
      expect(isValidTimezone('Europe/'.repeat(1000))).toBe(false);
      expect(looked).not.toHaveBeenCalled();
    } finally {
      looked.mockRestore();
    }
    expect(isValidTimezone('America/Argentina/ComodRivadavia')).toBe(true);
  });
});

/* ─────────────────────────── Feeds and imported files ────────────────────── */

describe('checking a subscribed calendar', () => {
  const calendar = (title: string) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${title}`, 'DTSTART:20260601T100000Z', `SUMMARY:${title}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

  it('reads the new address when it is changed while the old one is still being read', async () => {
    let stall = false;
    let fail: () => void = () => undefined;
    const fetched = vi.fn(async (url: any, ..._rest: any[]) => {
      if (String(url).includes('new.ics')) return icsResponse(calendar('New'));
      if (stall) await new Promise<void>((_ok, no) => (fail = () => no(new TypeError('fetch failed'))));
      return icsResponse(calendar('Old'));
    });
    vi.stubGlobal('fetch', fetched);
    const feed = (await t.api<CalendarFeed>('POST', '/api/calendar/feeds', { name: 'School', url: 'https://calendar.example.com/old.ics' })).body;
    stall = true;
    const checking = t.api('POST', `/api/calendar/feeds/${feed.id}/sync`);
    await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(2));
    const changing = t.api<CalendarFeed>('PATCH', `/api/calendar/feeds/${feed.id}`, { url: 'https://calendar.example.com/new.ics' });
    await vi.waitFor(async () => expect((await t.api<CalendarFeed[]>('GET', '/api/calendar/feeds')).body[0]!.url).toContain('new.ics'));
    fail();
    const [changed] = await Promise.all([changing, checking]);
    expect(changed.body).toMatchObject({ lastError: null, eventCount: 1 });
    expect((await list('2026-06-01', '2026-06-01')).map((o) => o.title)).toEqual(['New']);
  });

  it('does not fetch again for a child within a few minutes of the last try', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-05-01T12:00:00.000Z') });
    const fetched = vi.fn(async (..._args: any[]) => new Response('no', { status: 500 }));
    vi.stubGlobal('fetch', fetched);
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const feed = (await t.api<CalendarFeed>('POST', '/api/calendar/feeds', { name: 'School', url: 'https://calendar.example.com/a.ics' })).body;
    const check = () => as(sam.cookie)<CalendarFeed>('POST', `/api/calendar/feeds/${feed.id}/sync`);
    expect((await check()).status).toBe(200);
    expect(fetched).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await check();
    await check();
    expect(fetched).toHaveBeenCalledTimes(2);
    await t.api('POST', `/api/calendar/feeds/${feed.id}/sync`); // a grown-up can always ask
    expect(fetched).toHaveBeenCalledTimes(3);
  });
});

describe('what a child can import', () => {
  const file = (notes = '') => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:one', 'DTSTART:20260601T100000Z', 'SUMMARY:One', `DESCRIPTION:${notes}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

  it('takes a file no larger than a subscribed calendar, and only so many in an hour', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const large = file('x'.repeat(2_200_000));
    const refused = await upload(large, sam.cookie);
    expect(refused.status).toBe(413);
    expect(refused.body.message).toMatch(/Ask a grown-up/);
    expect((await upload(large)).status).toBe(200);
    for (let i = 0; i < 10; i++) expect((await upload(file(), sam.cookie)).status).toBe(200);
    expect((await upload(file(), sam.cookie)).status).toBe(429);
    expect((await upload(file())).status).toBe(200);
  });
});

describe('importing a file again after changing its events here', () => {
  const file = (title: string, hour = '16', alarm = '-PT30M') =>
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:choir@example',
      `DTSTART;TZID=Europe/London:20260602T${hour}0000`,
      `DTEND;TZID=Europe/London:20260602T${hour}3000`,
      'RRULE:FREQ=WEEKLY;COUNT=6',
      `SUMMARY:${title}`,
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `TRIGGER:${alarm}`,
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
  const june = async () => (await list('2026-06-01', '2026-07-31')).map((o) => `${o.title} ${o.occurrenceStart.slice(5, 16)}`);
  const on = (date: string) => enc(`2026-${date}T15:00:00.000Z`);

  async function changedHere(): Promise<string> {
    expect((await upload(file('Choir'))).status).toBe(200);
    const id = (await list('2026-06-02', '2026-06-02'))[0]!.id;
    await t.api('PATCH', `/api/events/${id}?scope=one&occurrenceStart=${on('06-09')}`, { title: 'Moved', start: '2026-06-11T15:00:00.000Z', end: '2026-06-11T15:30:00.000Z' });
    await t.api('DELETE', `/api/events/${id}?scope=one&occurrenceStart=${on('06-16')}`);
    await t.api('DELETE', `/api/events/${id}?scope=following&occurrenceStart=${on('06-30')}`);
    return id;
  }

  it('keeps moved, deleted and ended dates, and the reminders set here', async () => {
    const id = await changedHere();
    await t.api('PATCH', `/api/events/${id}`, { reminders: [60] });
    await upload(file('Choir practice'));
    expect(await june()).toEqual(['Choir practice 06-02T15:00', 'Moved 06-11T15:00', 'Choir practice 06-23T15:00']);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${id}`)).body.reminders).toEqual([60]);
  });

  it('keeps the same days out when the file gives a new time, and follows its reminders if left alone', async () => {
    const id = await changedHere();
    await upload(file('Choir', '17', '-PT10M'));
    const dates = await june();
    expect(dates.filter((d) => /06-(09|16)T/.test(d))).toEqual([]);
    expect(dates).toContain('Choir 06-23T16:00');
    expect((await t.api<CalendarEvent>('GET', `/api/events/${id}`)).body.reminders).toEqual([10]);
  });

  it('keeps them too for an event with no record of its last import', async () => {
    await changedHere();
    t.app.db.prepare("DELETE FROM calendar_meta WHERE key LIKE 'import-was:%'").run();
    await upload(file('Choir'));
    expect((await june()).filter((d) => /06-(09|16)T/.test(d))).toEqual([]);
  });
});

describe('what is taken from a calendar file', () => {
  const file = (...lines: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', ...lines, 'SUMMARY:x', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

  it('keeps only so many excluded dates, the latest, and none outside the years the calendar holds', () => {
    const day = (i: number) => new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
    const dates = ['18000101', ...Array.from({ length: 3500 }, (_, i) => day(i).replace(/-/g, ''))];
    const [event] = parseIcs(file('UID:many', 'DTSTART;VALUE=DATE:20200101', 'RRULE:FREQ=DAILY', `EXDATE;VALUE=DATE:${dates.join(',')}`), 'Europe/London');
    expect(event!.exdates).toHaveLength(3000);
    expect(event!.exdates[0]).toBe(day(500));
    expect(event!.exdates.at(-1)).toBe(day(3499));
  });

  it('keeps one spelling of a time zone', () => {
    const zoned = (zone: string) => parseIcs(file('UID:z', `DTSTART;TZID=${zone}:20260601T100000`, 'RRULE:FREQ=WEEKLY'), 'Europe/London')[0]!.tz;
    expect(zoned('america/NEW_YORK')).toBe('America/New_York');
    expect(zoned('europe/london')).toBeNull();
  });

  it('keeps a UID to one line, coming in and going out', async () => {
    const [event] = parseIcs(file('UID:abc\\nX-EXTRA:1', 'DTSTART:20260601T100000Z'), 'Europe/London');
    expect(event!.uid).toBe('abcX-EXTRA:1');
    // A stored UID and zone are written the same way: one line, and the zone spelled properly.
    const made = await weekly();
    t.app.db.prepare('UPDATE calendar_events SET uid = ?, tz = ? WHERE id = ?').run('old\r\nX-EXTRA:1', 'america/new_york', made.id);
    const link = (await makeLink()).body.icsUrl;
    const lines = (await t.app.inject({ method: 'GET', url: new URL(link).pathname })).body.replace(/\r\n[ \t]/g, '').split(/\r?\n/);
    expect(lines).toContain('UID:oldX-EXTRA:1');
    expect(lines.filter((l) => l.startsWith('X-EXTRA'))).toEqual([]);
    expect(lines).toContain('TZID:America/New_York');
    expect(lines.join('\n')).not.toContain('america/new_york');
  });
});

it('never sends a calendar password over plain http, and does not follow a secure address down to it', async () => {
  const fetched = vi.fn(async (url: any, ..._rest: any[]) =>
    String(url).endsWith('/moved.ics') ? new Response(null, { status: 302, headers: { location: 'http://plain.example.org/a.ics' } }) : icsResponse(FEED_ICS),
  );
  vi.stubGlobal('fetch', fetched);
  const add = (url: string) => t.api<CalendarFeed>('POST', '/api/calendar/feeds', { name: 'Club', url });
  const asked = () => fetched.mock.calls.map(([url]) => String(url));

  expect((await add('http://sam:word@calendar.example.org/a.ics')).body.url).toBe('https://sam:word@calendar.example.org/a.ics');
  expect(asked()).toEqual(['https://calendar.example.org/a.ics']);
  fetched.mockClear();
  await add('https://calendar.example.org/moved.ics');
  expect(asked()).toEqual(['https://calendar.example.org/moved.ics', 'https://plain.example.org/a.ics']);
  fetched.mockClear();
  // An address with no password is read as typed.
  await add('http://calendar.example.org/open.ics');
  expect(asked()).toEqual(['http://calendar.example.org/open.ics']);
  // A stored http address with a password is read over https too.
  fetched.mockClear();
  t.app.db.prepare("UPDATE calendar_feeds SET url = 'http://sam:word@calendar.example.org/old.ics' WHERE url LIKE '%open.ics'").run();
  const id = (await t.api<CalendarFeed[]>('GET', '/api/calendar/feeds')).body.find((f) => f.url?.endsWith('old.ics'))!.id;
  await t.api('POST', `/api/calendar/feeds/${id}/sync`);
  expect(asked()).toEqual(['https://calendar.example.org/old.ics']);
});
