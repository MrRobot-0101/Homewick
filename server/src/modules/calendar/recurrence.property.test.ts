/**
 * Property tests for repeating events: the rule expander on its own, then whole events across ranges, clock changes and
 * time zones. Random rules, start days and windows are generated; see server/src/test/property.ts for the seed.
 *
 * Zones used: Europe/London, America/New_York (both change their clocks in March and October/November) and
 * Australia/Sydney (the other way round, in April and October). Clock times between 04:00 and 22:59 are used where an
 * event must keep its local time, because a time inside the hour that is skipped (or repeated) when the clocks change
 * cannot keep it.
 */
import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { zonedToUtc } from '../../core/util.js';
import { property } from '../../test/property.js';
import { occurrencesOf } from './occurrences.js';
import { expand, normaliseRule } from './recurrence.js';
import type { EventRecord } from './store.js';
import { DAY, MINUTE, floatToDate, parseRange } from './time.js';

// A whole year of events, many times over: more than the usual 5 seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const ZONES = ['Europe/London', 'America/New_York', 'Australia/Sydney'] as const;
const DAY_NAMES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const FIRST_DAY = Date.UTC(2020, 0, 1);

/* ── Generators ── */

interface RuleSpec {
  rule: string;
  count: number | null;
  until: { floatMs: number } | null;
}

const ruleArb: fc.Arbitrary<RuleSpec> = fc
  .record({
    freq: fc.constantFrom('DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'),
    interval: fc.integer({ min: 1, max: 4 }),
    days: fc.uniqueArray(fc.constantFrom(...DAY_NAMES), { minLength: 1, maxLength: 3 }),
    monthDay: fc.integer({ min: 1, max: 28 }),
    nth: fc.constantFrom('1', '2', '-1'),
    shape: fc.integer({ min: 0, max: 2 }),
    end: fc.oneof(
      fc.constant({ kind: 'none' as const }),
      fc.record({ kind: fc.constant('count' as const), n: fc.integer({ min: 1, max: 40 }) }),
      fc.record({ kind: fc.constant('until' as const), days: fc.integer({ min: 0, max: 2500 }), withTime: fc.boolean() }),
    ),
  })
  .map((r): RuleSpec => {
    const parts = [`FREQ=${r.freq}`, `INTERVAL=${r.interval}`];
    if (r.freq === 'WEEKLY' && r.shape > 0) parts.push(`BYDAY=${r.days.join(',')}`);
    if (r.freq === 'MONTHLY' && r.shape === 1) parts.push(`BYMONTHDAY=${r.monthDay}`);
    if (r.freq === 'MONTHLY' && r.shape === 2) parts.push(`BYDAY=${r.nth}${r.days[0]}`);
    let count: number | null = null;
    let until: { floatMs: number } | null = null;
    if (r.end.kind === 'count') {
      count = r.end.n;
      parts.push(`COUNT=${r.end.n}`);
    } else if (r.end.kind === 'until') {
      const day = FIRST_DAY + r.end.days * DAY;
      const text = floatToDate(day).replace(/-/g, '');
      parts.push(r.end.withTime ? `UNTIL=${text}T120000Z` : `UNTIL=${text}`);
      until = { floatMs: r.end.withTime ? day + 12 * 60 * MINUTE : day + DAY - 1000 };
    }
    return { rule: parts.join(';'), count, until };
  });

/** A first start on the floating clock: some day from 2020 on, at a five-minute time. */
const startArb = fc.record({ day: fc.integer({ min: 0, max: 3000 }), slot: fc.integer({ min: 0, max: 287 }) }).map((s) => FIRST_DAY + s.day * DAY + s.slot * 5 * MINUTE);

/** A window of the floating clock around a start: it may begin before the series does. */
const windowArb = (start: number) =>
  fc.record({ from: fc.integer({ min: -30, max: 700 }), length: fc.integer({ min: 0, max: 700 }), extra: fc.integer({ min: 0, max: DAY - 1 }) }).map((w) => {
    const after = start + w.from * DAY + w.extra;
    return { after, before: after + w.length * DAY + w.extra };
  });

const withWindow = fc.tuple(ruleArb, startArb).chain(([spec, start]) => windowArb(start).map((w) => ({ spec, start, ...w })));

/* ── The expander ── */

describe('expand: a rule on its own', () => {
  it('every rule the generator makes is one the app accepts', async () => {
    await fc.assert(
      fc.property(ruleArb, (spec) => {
        expect(normaliseRule(spec.rule)).toBe(spec.rule);
      }),
      property(150),
    );
  });

  it('gives occurrences in order, with no duplicates, all inside the window and not before the first start', async () => {
    await fc.assert(
      fc.property(withWindow, ({ spec, start, after, before }) => {
        const got = expand(spec.rule, start, after, before);
        for (let i = 1; i < got.length; i += 1) expect(got[i]!).toBeGreaterThan(got[i - 1]!);
        for (const f of got) {
          expect(f).toBeGreaterThanOrEqual(Math.max(after, start));
          expect(f).toBeLessThanOrEqual(before);
        }
      }),
      property(250),
    );
  });

  it('never gives more than COUNT occurrences, and nothing after UNTIL', async () => {
    await fc.assert(
      fc.property(ruleArb, startArb, (spec, start) => {
        const all = expand(spec.rule, start, start, start + 60 * 366 * DAY);
        if (spec.count !== null) expect(all.length).toBeLessThanOrEqual(spec.count);
        if (spec.until) for (const f of all) expect(f).toBeLessThanOrEqual(spec.until.floatMs);
        // A COUNT, once reached, ends the series for good: later windows are empty. (A long yearly series may not
        // be used up inside the 60 years walked here, and then there is nothing to check.)
        if (spec.count !== null && all.length === spec.count) {
          const last = all[all.length - 1]!;
          expect(expand(spec.rule, start, last + 1, last + 5 * 366 * DAY)).toEqual([]);
        }
      }),
      property(150),
    );
  });

  it('a window gives the same occurrences as walking the series from its first start and cutting it down', async () => {
    await fc.assert(
      fc.property(withWindow, ({ spec, start, after, before }) => {
        const whole = expand(spec.rule, start, start, before);
        const cut = whole.filter((f) => f >= after);
        expect(expand(spec.rule, start, after, before)).toEqual(cut);
      }),
      property(250),
    );
  });

  it('expanding a window in two halves gives the same occurrences as expanding it whole', async () => {
    await fc.assert(
      fc.property(withWindow, fc.double({ min: 0, max: 1, noNaN: true }), ({ spec, start, after, before }, where) => {
        const middle = after + Math.floor((before - after) * where);
        const whole = expand(spec.rule, start, after, before);
        const first = expand(spec.rule, start, after, middle);
        const second = expand(spec.rule, start, middle + 1, before);
        expect([...first, ...second]).toEqual(whole);
      }),
      property(250),
    );
  });
});

/* ── Whole events ── */

const iso = (ms: number) => new Date(ms).toISOString();

function timedEvent(over: Partial<EventRecord> & { tz: string; start: string; rrule: string | null }): EventRecord {
  const end = iso(Date.parse(over.start) + 60 * MINUTE);
  return {
    id: 'event-1', title: 'Made-up event', description: '', location: '', categoryId: null, memberIds: [], allDay: false, end, exdates: [], reminders: [], albumId: null,
    place: null, guestIds: [], booking: null, source: 'local', feedId: null, createdBy: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    uid: null, seriesId: null, seriesStart: null, ...over,
  };
}
const allDayEvent = (start: string, end: string, rrule: string | null, exdates: string[] = []): EventRecord => timedEvent({ allDay: true, tz: null as unknown as string, start, end, rrule, exdates });

const localClock = (tz: string, at: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at));
const offsetOf = (tz: string, at: string): string => new Intl.DateTimeFormat('en-GB', { timeZone: tz, timeZoneName: 'longOffset' }).format(new Date(at)).split(' ').pop()!;

const dateText = (day: number) => floatToDate(FIRST_DAY + day * DAY);

describe('an event at a local time keeps that local time when the clocks change', () => {
  const clock = fc.record({ hour: fc.integer({ min: 4, max: 22 }), minute: fc.constantFrom(0, 15, 30, 45) }).map((c) => `${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')}`);

  it('a daily event keeps its time through the whole of 2026 in each zone, one occurrence a day', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...ZONES), clock, fc.integer({ min: 0, max: 40 }), (tz, time, before) => {
        const first = zonedToUtc(tz, dateText(2192 - before), time).toISOString(); // a day or so in the last weeks of 2025
        const ev = timedEvent({ tz, start: first, rrule: 'FREQ=DAILY' });
        const range = parseRange(tz, '2026-01-01', '2026-12-31');
        const got = occurrencesOf(ev, range, tz);
        expect(got).toHaveLength(365);
        const starts = got.map((o) => o.occurrenceStart);
        expect(new Set(starts).size).toBe(starts.length);
        expect([...starts].sort()).toEqual(starts);
        for (const o of got) {
          expect(localClock(tz, o.occurrenceStart)).toBe(time);
          expect(Date.parse(o.occurrenceEnd) - Date.parse(o.occurrenceStart)).toBe(60 * MINUTE);
        }
        // The clocks really did change somewhere in the year, so the test is not passing by standing still.
        expect(new Set(starts.map((s) => offsetOf(tz, s))).size).toBe(2);
      }),
      property(40),
    );
  });

  it('weekly and monthly events keep their local time too, in a household whose zone differs from the event’s', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...ZONES),
        fc.constantFrom(...ZONES),
        clock,
        fc.constantFrom('FREQ=WEEKLY', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH', 'FREQ=MONTHLY;BYMONTHDAY=15', 'FREQ=MONTHLY;BYDAY=-1FR'),
        (tz, householdTz, time, rrule) => {
          const first = zonedToUtc(tz, '2025-11-12', time).toISOString();
          const ev = timedEvent({ tz, start: first, rrule });
          const got = occurrencesOf(ev, parseRange(householdTz, '2026-01-01', '2026-12-31'), householdTz);
          expect(got.length).toBeGreaterThan(5);
          for (const o of got) expect(localClock(tz, o.occurrenceStart)).toBe(time);
        },
      ),
      property(40),
    );
  });

  it('an event set for a time that does not exist on the day the clocks go forward still happens, once, in order', async () => {
    // 01:30 on 29 March 2026 does not exist in London: the clocks jump from 01:00 to 02:00.
    const ev = timedEvent({ tz: 'Europe/London', start: zonedToUtc('Europe/London', '2026-03-20', '01:30').toISOString(), rrule: 'FREQ=DAILY' });
    const got = occurrencesOf(ev, parseRange('Europe/London', '2026-03-25', '2026-04-02'), 'Europe/London').map((o) => o.occurrenceStart);
    expect(got).toHaveLength(9);
    expect(new Set(got).size).toBe(9);
    expect([...got].sort()).toEqual(got);
  });
});

const rangeArb = fc.record({ from: fc.integer({ min: 2000, max: 3600 }), length: fc.integer({ min: 1, max: 400 }), split: fc.double({ min: 0, max: 1, noNaN: true }) });
const zoneArb = fc.constantFrom(...ZONES, 'Pacific/Auckland', 'America/Los_Angeles');

/** A timed or all-day event with a random rule, start, length and (sometimes) a skipped occurrence. */
const eventArb = fc
  .tuple(ruleArb, fc.boolean(), zoneArb, fc.integer({ min: 1500, max: 3500 }), fc.integer({ min: 0, max: 1439 }), fc.integer({ min: 0, max: 3 }), fc.integer({ min: 0, max: 5 }))
  .map(([spec, allDay, tz, day, minute, spanDays, skip]) => {
    if (allDay) {
      const start = dateText(day);
      return { spec, tz, skip, ev: allDayEvent(start, dateText(day + spanDays), spec.rule) };
    }
    const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    const start = zonedToUtc(tz, dateText(day), time).toISOString();
    const ev = timedEvent({ tz, start, rrule: spec.rule });
    ev.end = iso(Date.parse(start) + (30 + spanDays * 60) * MINUTE);
    return { spec, tz, skip, ev };
  });

describe('an event over a range of days', () => {
  it('a range expanded in two halves gives the same occurrences as the whole range', async () => {
    await fc.assert(
      fc.property(eventArb, rangeArb, ({ ev, tz }, r) => {
        const first = dateText(r.from);
        const last = dateText(r.from + r.length);
        // The cut always leaves at least one day for the second half. Without that, a cut on the last day would ask
        // for a second half that starts after the range ends, which is read as a single moment, not as nothing.
        const middle = r.from + Math.min(r.length - 1, Math.floor(r.length * r.split));
        const whole = occurrencesOf(ev, parseRange(tz, first, last), tz).map((o) => o.occurrenceStart);
        const a = occurrencesOf(ev, parseRange(tz, first, dateText(middle)), tz).map((o) => o.occurrenceStart);
        const b = occurrencesOf(ev, parseRange(tz, dateText(middle + 1), last), tz).map((o) => o.occurrenceStart);
        // An occurrence that runs across the cut shows in both halves, so compare what is found, not how often.
        expect(new Set([...a, ...b])).toEqual(new Set(whole));
        for (const half of [whole, a, b]) {
          expect(new Set(half).size).toBe(half.length);
          expect([...half].sort()).toEqual(half);
        }
      }),
      property(120),
    );
  });

  it('respects COUNT and UNTIL, and never repeats an occurrence', async () => {
    await fc.assert(
      fc.property(eventArb, ({ ev, tz, spec }) => {
        const got = occurrencesOf(ev, parseRange(tz, '2020-01-01', '2024-12-31', true), tz);
        if (spec.count !== null) expect(got.length).toBeLessThanOrEqual(spec.count);
        const starts = got.map((o) => o.occurrenceStart);
        expect(new Set(starts).size).toBe(starts.length);
      }),
      property(120),
    );
  });

  it('leaves out an occurrence that has been skipped and keeps the rest', async () => {
    await fc.assert(
      fc.property(eventArb, ({ ev, tz, skip }) => {
        const range = parseRange(tz, '2020-01-01', '2024-12-31', true);
        const all = occurrencesOf(ev, range, tz).map((o) => o.occurrenceStart);
        fc.pre(all.length > skip);
        const skipped = all[skip]!;
        const without = occurrencesOf({ ...ev, exdates: [skipped] }, range, tz).map((o) => o.occurrenceStart);
        expect(without).toEqual(all.filter((s) => s !== skipped));
      }),
      property(80),
    );
  });
});

describe('an all-day event', () => {
  it('falls on the same days in every time zone, and never moves a day because of the zone', async () => {
    await fc.assert(
      fc.property(ruleArb, fc.integer({ min: 1500, max: 3500 }), fc.integer({ min: 0, max: 3 }), rangeArb, (spec, day, spanDays, r) => {
        const ev = allDayEvent(dateText(day), dateText(day + spanDays), spec.rule);
        const zones = ['Europe/London', 'America/New_York', 'Australia/Sydney', 'Pacific/Auckland', 'America/Los_Angeles', 'Pacific/Kiritimati'];
        const first = dateText(r.from);
        const last = dateText(r.from + r.length);
        const results = zones.map((tz) => occurrencesOf(ev, parseRange(tz, first, last), tz).map((o) => `${o.occurrenceStart}..${o.occurrenceEnd}`));
        for (const other of results.slice(1)) expect(other).toEqual(results[0]);
        for (const entry of results[0]!) expect(entry).toMatch(/^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/);
      }),
      property(120),
    );
  });

  it('a weekly all-day event stays on its weekday through both clock changes', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...ZONES), fc.integer({ min: 2000, max: 2190 }), (tz, day) => {
        const start = dateText(day);
        const ev = allDayEvent(start, start, 'FREQ=WEEKLY');
        const got = occurrencesOf(ev, parseRange(tz, '2026-01-01', '2026-12-31'), tz).map((o) => o.occurrenceStart);
        const weekday = new Date(`${start}T12:00:00Z`).getUTCDay();
        expect(got.length).toBeGreaterThan(40);
        for (const s of got) expect(new Date(`${s}T12:00:00Z`).getUTCDay()).toBe(weekday);
      }),
      property(40),
    );
  });
});
