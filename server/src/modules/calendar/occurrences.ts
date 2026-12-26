/** Expanding stored events (and member birthdays) into concrete occurrences. */
import type { CalendarEvent, EventOccurrence, ID, Member } from '@homewick/shared';
import { zonedToUtc } from '../../core/util.js';
import { MAX_OCCURRENCES_PER_SERIES, expand, isOccurrence } from './recurrence.js';
import { publicEvent, type EventRecord } from './store.js';
import { DAY, dayMs, diffDays, floatToDate, fromFloat, overlapsDays, overlapsInstants, toFloat, toIso, type Range } from './time.js';

/** The zone a (timed) event's wall-clock lives in. */
export const zoneOf = (e: Pick<EventRecord, 'tz'>, householdTz: string): string => e.tz ?? householdTz;

/** Where an event's first start sits on the floating clock. */
export function startFloatOf(e: Pick<EventRecord, 'allDay' | 'start' | 'tz'>, householdTz: string): number {
  return e.allDay ? dayMs(e.start) : toFloat(zoneOf(e, householdTz), Date.parse(e.start));
}

/** Floating position of an occurrence start written in the event's own format. */
export function floatOf(e: Pick<EventRecord, 'allDay' | 'tz'>, value: string, householdTz: string): number {
  return e.allDay ? dayMs(value) : toFloat(zoneOf(e, householdTz), Date.parse(value));
}

/** An occurrence start in the event's own format, from its floating position. */
export function fromFloatOf(e: Pick<EventRecord, 'allDay' | 'tz'>, float: number, householdTz: string): string {
  return e.allDay ? floatToDate(float) : toIso(fromFloat(zoneOf(e, householdTz), float));
}

/** Length of an event on the floating clock (whole days for all-day events). */
function spanOf(e: Pick<EventRecord, 'allDay' | 'start' | 'end' | 'tz'>, householdTz: string): number {
  if (e.allDay) return diffDays(e.start, e.end) * DAY;
  const zone = zoneOf(e, householdTz);
  return Math.max(0, toFloat(zone, Date.parse(e.end)) - toFloat(zone, Date.parse(e.start)));
}

/** Start and end of the occurrence beginning at floating position `float`. */
export function occurrenceAt(e: EventRecord, float: number, householdTz: string): { start: string; end: string } {
  const span = spanOf(e, householdTz);
  return { start: fromFloatOf(e, float, householdTz), end: fromFloatOf(e, float + span, householdTz) };
}

const sameStart = (allDay: boolean, a: string, b: string): boolean => (allDay ? a === b : Date.parse(a) === Date.parse(b));

/**
 * Where one date of a series sits on the floating clock. When the clocks go forward a repeat's time may not exist:
 * that date is shown an hour later, and is still the date the rule names.
 */
export function ruleFloatOf(e: EventRecord, value: string, householdTz: string): number {
  const float = floatOf(e, value, householdTz);
  if (e.allDay || !e.rrule) return float;
  const startFloat = startFloatOf(e, householdTz);
  // Only a time of day other than the series' own can be a skipped one (checked first: it is quick).
  if ((float - startFloat) % DAY === 0 || isOccurrence(e.rrule, startFloat, float, e.countBound)) return float;
  const zone = zoneOf(e, householdTz);
  return expand(e.rrule, startFloat, float - DAY, float, undefined, e.countBound).find((f) => fromFloat(zone, f) === Date.parse(value)) ?? float;
}

/**
 * Find the live occurrence of a series that starts at `occurrenceStart`
 * (null when the series has none there or it has been excluded).
 */
export function findOccurrence(e: EventRecord, occurrenceStart: string, householdTz: string): { start: string; end: string; float: number } | null {
  if (!e.rrule) return null;
  const float = ruleFloatOf(e, occurrenceStart, householdTz);
  if (!isOccurrence(e.rrule, startFloatOf(e, householdTz), float, e.countBound)) return null;
  const occ = occurrenceAt(e, float, householdTz);
  if (!sameStart(e.allDay, occ.start, occurrenceStart)) return null;
  if (e.exdates.some((x) => sameStart(e.allDay, x, occ.start))) return null;
  // An end in the skipped hour must not come out before its start.
  return { start: occ.start, end: !e.allDay && Date.parse(occ.end) < Date.parse(occ.start) ? occ.start : occ.end, float };
}

function occurrence(e: CalendarEvent, start: string, end: string, isRecurring: boolean): EventOccurrence {
  return { ...e, occurrenceId: `${e.id}:${start}`, occurrenceStart: start, occurrenceEnd: end, isRecurring };
}

/** Every occurrence of one stored event overlapping the range, oldest first; no more than `limit` of them. */
export function occurrencesOf(e: EventRecord, range: Range, householdTz: string, limit = MAX_OCCURRENCES_PER_SERIES): EventOccurrence[] {
  if (limit < 1) return [];
  const base = publicEvent(e);

  if (!e.rrule) {
    const hit = e.allDay ? overlapsDays(range, e.start, e.end) : overlapsInstants(range, Date.parse(e.start), Date.parse(e.end));
    return hit ? [occurrence(base, e.start, e.end, false)] : [];
  }

  const span = spanOf(e, householdTz);
  const startFloat = startFloatOf(e, householdTz);
  const out: EventOccurrence[] = [];
  // Room for the excluded dates, and for the day or two of slack at the edges of the range.
  const cap = Math.min(MAX_OCCURRENCES_PER_SERIES, limit + e.exdates.length + 4);

  if (e.allDay) {
    const excluded = new Set(e.exdates);
    for (const float of expand(e.rrule, startFloat, dayMs(range.firstDay) - span, dayMs(range.lastDay), cap, e.countBound)) {
      if (out.length >= limit) break;
      const start = floatToDate(float);
      if (excluded.has(start)) continue;
      const end = floatToDate(float + span);
      if (overlapsDays(range, start, end)) out.push(occurrence(base, start, end, true));
    }
    return out;
  }

  const zone = zoneOf(e, householdTz);
  const excluded = new Set(e.exdates.map((x) => Date.parse(x)));
  // A day of slack either side covers the wobble between floating and real time; exact overlap is checked below.
  const after = toFloat(zone, range.fromMs) - span - DAY;
  const before = toFloat(zone, range.toMs) + DAY;
  for (const float of expand(e.rrule, startFloat, after, before, cap, e.countBound)) {
    if (out.length >= limit) break;
    const startMs = fromFloat(zone, float);
    if (excluded.has(startMs)) continue;
    const endMs = Math.max(startMs, fromFloat(zone, float + span));
    if (overlapsInstants(range, startMs, endMs)) out.push(occurrence(base, toIso(startMs), toIso(endMs), true));
  }
  return out;
}

/* ─────────────────────────────── Birthdays ──────────────────────────── */

export const BIRTHDAY_PREFIX = 'birthday-';
export const isBirthdayId = (id: string): boolean => id.startsWith(BIRTHDAY_PREFIX);

/** "Sam's", "Chris's": the same as Occasions and Trips. */
const possessive = (name: string): string => `${name}'s`;

/** A real calendar day of any year (birth years may be long ago, or a placeholder). */
function isRealDay(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(2000, mo - 1, d));
  t.setUTCFullYear(y); // Date.UTC would read years 0–99 as 1900–1999
  return y >= 1 && t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/** The virtual, read-only yearly event for a member's birthday (null when they have none on record). */
export function birthdayEvent(member: Member, categoryId: ID | null): CalendarEvent | null {
  if (!member.birthday || !isRealDay(member.birthday)) return null;
  return {
    id: `${BIRTHDAY_PREFIX}${member.id}`,
    title: `🎂 ${possessive(member.name)} birthday`,
    description: '',
    location: '',
    categoryId,
    memberIds: [member.id],
    allDay: true,
    start: member.birthday,
    end: member.birthday,
    rrule: 'FREQ=YEARLY',
    exdates: [],
    reminders: [],
    albumId: null,
    place: null,
    guestIds: [],
    booking: null,
    source: 'birthday',
    feedId: null,
    createdBy: null,
    createdAt: member.createdAt,
    updatedAt: member.createdAt,
  };
}

const isLeapYear = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** The day a birthday is marked in a given year (29 February falls back to the 28th outside leap years). */
export function birthdayIn(year: number, birthday: string): string {
  const monthDay = birthday.slice(5);
  return `${String(year).padStart(4, '0')}-${monthDay === '02-29' && !isLeapYear(year) ? '02-28' : monthDay}`;
}

function ageLine(name: string, age: number): string {
  if (age === 0) return `The day ${name} was born`;
  if (age > 0 && age <= 120) return `${name} turns ${age}`;
  return ''; // an implausible age means the year on record is a placeholder
}

/** Birthday occurrences (one per year) falling inside the range; with `anyYear`, years before the birth too. */
export function birthdayOccurrences(members: Member[], categoryId: ID | null, range: Range, anyYear = false): EventOccurrence[] {
  const out: EventOccurrence[] = [];
  const firstYear = Number(range.firstDay.slice(0, 4));
  const lastYear = Number(range.lastDay.slice(0, 4));
  for (const member of members) {
    const base = birthdayEvent(member, categoryId);
    if (!base) continue;
    const bornIn = Number(base.start.slice(0, 4));
    for (let year = anyYear ? firstYear : Math.max(firstYear, bornIn); year <= lastYear; year++) {
      const day = birthdayIn(year, base.start);
      if (day < range.firstDay || day > range.lastDay) continue;
      out.push(occurrence({ ...base, description: ageLine(member.name, year - bornIn) }, day, day, true));
    }
  }
  return out;
}

/* ──────────────────────────────── Sorting ───────────────────────────── */

/** Chronological order by occurrence start; on a tie all-day events lead, then by title. */
export function sortOccurrences(list: EventOccurrence[], householdTz: string): EventOccurrence[] {
  const dayStarts = new Map<string, number>();
  const key = (o: EventOccurrence): number => {
    if (!o.allDay) return Date.parse(o.occurrenceStart);
    let ms = dayStarts.get(o.occurrenceStart);
    if (ms === undefined) {
      ms = zonedToUtc(householdTz, o.occurrenceStart).getTime();
      dayStarts.set(o.occurrenceStart, ms);
    }
    return ms;
  };
  return list
    .map((o) => ({ o, k: key(o) }))
    .sort((a, b) => a.k - b.k || Number(b.o.allDay) - Number(a.o.allDay) || a.o.title.localeCompare(b.o.title) || a.o.id.localeCompare(b.o.id))
    .map((x) => x.o);
}
