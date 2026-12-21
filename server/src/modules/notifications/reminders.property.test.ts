/**
 * Property tests for event reminders: a reminder comes before its event, an all-day event's reminders count from 09:00 on
 * its day on the wall clock (also across a clock change), and a reminder is never due twice however the time is cut up.
 * See server/src/test/property.ts for the seed.
 */
import * as fc from 'fast-check';
import type { EventOccurrence } from '@homewick/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, zonedToUtc } from '../../core/util.js';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { property } from '../../test/property.js';
import { dueReminders, eventReminderInstant, runReminderTick } from './reminders.js';

const MINUTE = 60_000;
const ZONES = ['Europe/London', 'America/New_York', 'Australia/Sydney'] as const;
const zoneArb = fc.constantFrom(...ZONES);
const dayArb = fc.integer({ min: 0, max: 1500 }).map((n) => addDays('2025-01-01', n));
const minutesArb = fc.oneof(fc.integer({ min: 0, max: 60 * 24 * 14 }), fc.constantFrom(0, 5, 10, 15, 30, 60, 120, 900, 1440, 2880));

const localParts = (tz: string, at: Date) => {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const get = (type: string) => f.find((p) => p.type === type)!.value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
};

describe('eventReminderInstant', () => {
  it('a timed event is reminded exactly that many minutes before it starts, so never after it', async () => {
    await fc.assert(
      fc.property(zoneArb, fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 }), minutesArb, (tz, startMs, minutes) => {
        const start = new Date(startMs).toISOString();
        const at = eventReminderInstant(tz, { allDay: false, occurrenceStart: start }, minutes)!;
        expect(at.getTime()).toBe(startMs - minutes * MINUTE);
        expect(at.getTime()).toBeLessThanOrEqual(startMs);
      }),
      property(200),
    );
  });

  it('an earlier reminder is never later than a closer one', async () => {
    await fc.assert(
      fc.property(zoneArb, dayArb, fc.boolean(), minutesArb, minutesArb, (tz, day, allDay, a, b) => {
        const occ = { allDay, occurrenceStart: allDay ? day : `${day}T10:15:00.000Z` };
        const [near, far] = a <= b ? [a, b] : [b, a];
        expect(eventReminderInstant(tz, occ, far)!.getTime()).toBeLessThanOrEqual(eventReminderInstant(tz, occ, near)!.getTime());
      }),
      property(200),
    );
  });

  it('an all-day event counts from 09:00 on its day: 0 is 09:00 that day and 900 is 18:00 the evening before, in any zone', async () => {
    await fc.assert(
      fc.property(zoneArb, dayArb, (tz, day) => {
        const occ = { allDay: true, occurrenceStart: day };
        expect(localParts(tz, eventReminderInstant(tz, occ, 0)!)).toEqual({ date: day, time: '09:00' });
        expect(localParts(tz, eventReminderInstant(tz, occ, 900)!)).toEqual({ date: addDays(day, -1), time: '18:00' });
        expect(localParts(tz, eventReminderInstant(tz, occ, 60 * 24 + 540)!)).toEqual({ date: addDays(day, -1), time: '00:00' });
      }),
      property(300),
    );
  });

  it('an all-day reminder is before the end of its day, and a later "minutes before" gives an earlier time', async () => {
    await fc.assert(
      fc.property(zoneArb, dayArb, minutesArb, (tz, day, minutes) => {
        const at = eventReminderInstant(tz, { allDay: true, occurrenceStart: day }, minutes)!;
        expect(at.getTime()).toBeLessThanOrEqual(zonedToUtc(tz, day, '09:00').getTime());
        expect(at.getTime()).toBeLessThan(zonedToUtc(tz, addDays(day, 1), '00:00').getTime());
      }),
      property(300),
    );
  });

  it('gives nothing for a start it cannot read', () => {
    expect(eventReminderInstant('Europe/London', { allDay: false, occurrenceStart: 'not a time' }, 10)).toBeNull();
    expect(eventReminderInstant('Europe/London', { allDay: true, occurrenceStart: 'not a day' }, 10)).toBeNull();
  });
});

describe('what is due', () => {
  let t: TestApp;
  let events: EventOccurrence[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    t.app.services.events = { occurrences: () => events };
    t.app.services.bins = { upcoming: () => [] };
    t.app.services.chores = { schedule: () => [] };
  });
  afterAll(async () => {
    await t.close();
  });

  const occurrence = (i: number, start: string, allDay: boolean, reminders: number[]): EventOccurrence => ({
    id: `e${i}`, title: `Made-up event ${i}`, description: '', location: '', categoryId: null, memberIds: [], allDay, start, end: start, rrule: null, exdates: [], reminders,
    albumId: null, place: null, guestIds: [], booking: null, source: 'local', feedId: null, createdBy: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    occurrenceId: `e${i}:${start}`, occurrenceStart: start, occurrenceEnd: start, isRecurring: false,
  });

  /** Events in the week from 2026-06-08, some timed and some all-day, with repeated and odd reminder times. */
  const eventsArb = fc.array(
    fc.record({ day: fc.integer({ min: 0, max: 6 }), minute: fc.integer({ min: 0, max: 1439 }), allDay: fc.boolean(), reminders: fc.array(fc.constantFrom(0, 5, 15, 30, 60, 120, 900, 1440), { maxLength: 5 }) }),
    { minLength: 1, maxLength: 8 },
  ).map((list) =>
    list.map((e, i) => {
      const day = addDays('2026-06-08', e.day);
      const start = e.allDay ? day : zonedToUtc('Europe/London', day, `${String(Math.floor(e.minute / 60)).padStart(2, '0')}:${String(e.minute % 60).padStart(2, '0')}`).toISOString();
      return occurrence(i, start, e.allDay, e.reminders);
    }),
  );

  const cutsArb = fc.uniqueArray(fc.integer({ min: 0, max: 8 * 24 * 60 }), { minLength: 1, maxLength: 5 }).map((xs) => xs.sort((a, b) => a - b));
  const windowStart = Date.parse('2026-06-07T00:00:00Z');

  it('cutting a stretch of time into pieces gives the same reminders as the whole stretch, each one once', async () => {
    let seen = 0;
    await fc.assert(
      fc.property(eventsArb, cutsArb, (list, cuts) => {
        events = list;
        const end = new Date(windowStart + 9 * 24 * 60 * MINUTE);
        const whole = dueReminders(t.app, new Date(windowStart), end);
        const keys = (xs: typeof whole) => xs.map((r) => `${r.memberId}|${r.id}`);
        // Within one answer, no reminder appears twice (even when an event lists the same time twice).
        expect(new Set(keys(whole)).size).toBe(whole.length);

        const edges = [windowStart, ...cuts.map((c) => windowStart + c * MINUTE), end.getTime()];
        const pieces: typeof whole = [];
        for (let i = 0; i + 1 < edges.length; i += 1) {
          if (edges[i]! < edges[i + 1]!) pieces.push(...dueReminders(t.app, new Date(edges[i]!), new Date(edges[i + 1]!)));
        }
        // Across the pieces, none twice either, and together they are exactly the whole.
        expect(new Set(keys(pieces)).size).toBe(pieces.length);
        expect(new Set(keys(pieces))).toEqual(new Set(keys(whole)));
        seen += whole.length;
      }),
      property(40),
    );
    expect(seen).toBeGreaterThan(0);
  });

  it('every reminder fires at or before the start of its event, and inside the stretch asked for', async () => {
    await fc.assert(
      fc.property(eventsArb, (list) => {
        events = list;
        const from = new Date(windowStart);
        const to = new Date(windowStart + 9 * 24 * 60 * MINUTE);
        for (const r of dueReminders(t.app, from, to)) {
          const occ = list.find((o) => r.id.startsWith(`event:${o.occurrenceId}:`))!;
          expect(Date.parse(r.fireAt)).toBeGreaterThan(from.getTime());
          expect(Date.parse(r.fireAt)).toBeLessThanOrEqual(to.getTime());
          const startsAt = occ.allDay ? zonedToUtc('Europe/London', occ.occurrenceStart, '09:00').getTime() : Date.parse(occ.occurrenceStart);
          expect(Date.parse(r.fireAt)).toBeLessThanOrEqual(startsAt);
        }
      }),
      property(40),
    );
  });

  it('the minute job sends each reminder once, however often or irregularly it runs', async () => {
    let round = 0;
    let everSent = 0;
    await fc.assert(
      fc.asyncProperty(eventsArb, fc.array(fc.integer({ min: 0, max: 90 }), { minLength: 2, maxLength: 12 }), async (list, gaps) => {
        round += 1;
        // Each run uses events of its own, so what an earlier run stored cannot be mistaken for this run's.
        events = list.map((o) => ({ ...o, id: `r${round}${o.id}`, occurrenceId: `r${round}${o.occurrenceId}` }));
        let now = Date.parse('2026-06-08T00:00:00Z');
        const sent: string[] = [];
        for (const gap of gaps) {
          now += gap * MINUTE;
          for (const r of await runReminderTick(t.app, new Date(now))) sent.push(`${r.memberId}|${r.id}`);
          // The same instant again (a repeated or late tick) sends nothing new.
          for (const r of await runReminderTick(t.app, new Date(now))) sent.push(`${r.memberId}|${r.id}`);
        }
        expect(new Set(sent).size).toBe(sent.length);
        everSent += sent.length;
      }),
      property(15),
    );
    // Not passing by sending nothing at all.
    expect(everSent).toBeGreaterThan(0);
  });
});
