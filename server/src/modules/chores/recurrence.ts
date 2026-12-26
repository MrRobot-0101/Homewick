/**
 * Chore recurrence as pure calendar dates.
 *
 * Chores are due "on a day", never at a time, so the whole expansion is done
 * in rrule's floating convention: every date is represented as UTC midnight,
 * the rule has no TZID, and results are read back with UTC getters. No
 * household timezone is involved, so a DST change can never shift a chore to
 * the neighbouring day.
 */
import * as rruleNs from 'rrule';
import type { IsoDate } from '@homewick/shared';
import { addDays } from '../../core/util.js';
import { expand, hasAnyOccurrence } from '../calendar/recurrence.js';

// `rrule` ships a UMD bundle: under native Node ESM the named exports live on
// `default`, under bundlers they are on the namespace itself. Support both.
const lib = (
  (rruleNs as { RRule?: unknown }).RRule ? rruleNs : (rruleNs as unknown as { default: typeof rruleNs }).default
) as typeof rruleNs;
const { RRule } = lib;
type RRuleInstance = InstanceType<typeof RRule>;

/** One due date of a chore plus its position in the series counted from the chore's start. */
export interface DueDate {
  date: IsoDate;
  /** 0 for the first occurrence on/after startDate, 1 for the next… Independent of the queried range. */
  index: number;
}

const toUtc = (date: IsoDate): Date => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const fromUtc = (d: Date): IsoDate => d.toISOString().slice(0, 10);

/** True for a well-formed "YYYY-MM-DD" that is a real calendar day (rejects 2026-02-30). */
export function isRealDate(s: unknown): s is IsoDate {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = toUtc(s);
  return !Number.isNaN(t.getTime()) && fromUtc(t) === s;
}

/** Whole days from `a` to `b` (negative when b is earlier). */
export function daysBetween(a: IsoDate, b: IsoDate): number {
  return Math.round((toUtc(b).getTime() - toUtc(a).getTime()) / 86_400_000);
}

const NEVER_FALLS = 'That repeat rule never falls on a day from the start date onwards';

/**
 * Validate and normalise an RRULE value for storage. Accepts an optional
 * "RRULE:" prefix; returns the bare upper-cased value. Throws an Error with a
 * human message when the rule cannot be used for a day-based chore, or when it
 * would never produce a single day counted from `startDate` (an UNTIL before
 * the start, "30 February", …).
 */
export function normaliseRRule(input: string, startDate: IsoDate): string {
  let value = input.trim();
  if (/^RRULE:/i.test(value)) value = value.slice(6).trim();
  value = value.toUpperCase();
  if (!value) throw new Error('The repeat rule is empty');
  if (/[\r\n]/.test(value) || value.includes('DTSTART') || value.includes('TZID')) {
    throw new Error('The repeat rule must be a single RRULE value without DTSTART or TZID');
  }
  let options: ReturnType<typeof RRule.parseString>;
  try {
    options = RRule.parseString(value);
  } catch {
    throw new Error('That repeat rule is not valid');
  }
  if (typeof options.freq !== 'number' || !Number.isInteger(options.freq) || options.freq < RRule.YEARLY || options.freq > RRule.SECONDLY) {
    throw new Error('The repeat rule needs a FREQ (DAILY, WEEKLY, MONTHLY or YEARLY)');
  }
  if (options.freq > RRule.DAILY) throw new Error('Chores can repeat daily at most');
  if (options.interval !== undefined && (!Number.isInteger(options.interval) || options.interval < 1)) {
    throw new Error('The repeat interval must be a whole number of 1 or more');
  }
  if (options.count !== undefined && options.count !== null && (!Number.isInteger(options.count) || options.count < 1)) {
    throw new Error('The repeat count must be a whole number of 1 or more');
  }
  if (options.until instanceof Date && Number.isNaN(options.until.getTime())) throw new Error('The repeat end date is not valid');
  let first: Date | null;
  try {
    // Looked for with a limit first: some rules never land (30 February). Without the time-of-day parts, which a
    // chore never uses: they change which dates BYSETPOS picks.
    if (!hasAnyOccurrence(ruleOf(partsOf(value)), toUtc(startDate).getTime())) throw new Error('never lands');
    // Building the rule surfaces any remaining nonsense (bad BYDAY values and the like).
    // Asking for the first day also keeps rules that can never match out of the
    // table, where they would make every schedule read scan to the end of time.
    first = buildRule(value, startDate).after(toUtc(startDate), true);
  } catch (err) {
    if (err instanceof Error && err.message === 'never lands') throw new Error(NEVER_FALLS);
    throw new Error('That repeat rule is not valid');
  }
  if (!first) throw new Error(NEVER_FALLS);
  return value;
}

function buildRule(rrule: string, startDate: IsoDate): RRuleInstance {
  const options = RRule.parseString(rrule);
  // Day-based only: never let a time-of-day part produce several hits per day.
  delete options.byhour;
  delete options.byminute;
  delete options.bysecond;
  delete options.tzid;
  return new RRule({ ...options, dtstart: toUtc(startDate) }, /* noCache */ true);
}

/*
 * Reading the rota never walks a chore from its start date up to the days asked about, which for a chore that began
 * long ago is a great many steps. The dates in a range are reached by jumping (see calendar `expand`), and the number
 * of turns before them (rotation needs it) is worked out from the rule's cycle or from the start of that year.
 */

const DAY = 86_400_000;
/** Parts that make no sense for something due on a day: left in, they would give several hits per day. */
const TIME_PARTS = new Set(['BYHOUR', 'BYMINUTE', 'BYSECOND']);
/**
 * Parts that stop a daily or weekly rule repeating in a short, fixed cycle: the ones tied to the calendar, and
 * BYSETPOS, which treats the part week a series starts in differently from the weeks after it.
 */
const CALENDAR_PARTS = ['BYMONTH', 'BYMONTHDAY', 'BYYEARDAY', 'BYWEEKNO', 'BYEASTER', 'BYSETPOS'];

/** A stored rule as its parts, without the time-of-day ones. */
function partsOf(rrule: string): Map<string, string> {
  const parts = new Map<string, string>();
  for (const part of rrule.split(';')) {
    const [key, value] = part.split('=').map((x) => x.trim());
    if (key && value && !TIME_PARTS.has(key)) parts.set(key, value);
  }
  return parts;
}
const ruleOf = (parts: Map<string, string>): string => [...parts].map(([k, v]) => `${k}=${v}`).join(';');

/** More than any chore can have: a date every day for every year a start date may be in. */
const NO_CAP = 2_000_000;

/** Dates of the rule in [from, to], as whole days at UTC midnight. */
const datesIn = (rule: string, start: number, from: number, to: number): number[] => expand(rule, start, from, to, NO_CAP);

/** How many days a daily or weekly rule takes to come round to the same dates again, or null when it does not. */
function cycleDays(parts: Map<string, string>): number | null {
  const freq = parts.get('FREQ');
  if ((freq !== 'DAILY' && freq !== 'WEEKLY') || CALENDAR_PARTS.some((key) => parts.has(key))) return null;
  const period = (freq === 'WEEKLY' ? 7 : 1) * Math.max(1, Number(parts.get('INTERVAL') ?? 1));
  return period % 7 === 0 ? period : period * 7;
}

/** Turns before the start of a year, for the rules that have no short cycle. */
const beforeCache = new Map<string, number>();
const BEFORE_CACHE_MAX = 2000;

/** How many dates a rule with no end has from `start` up to, not including, `date`. */
function countEndless(parts: Map<string, string>, start: number, date: number): number {
  const rule = ruleOf(parts);
  const count = (from: number, to: number): number => (to > from ? datesIn(rule, start, from, to - DAY).length : 0);
  const cycle = cycleDays(parts);
  if (cycle !== null) {
    const cycles = Math.floor((date - start) / (cycle * DAY));
    if (cycles < 1) return count(start, date);
    return cycles * count(start, start + cycle * DAY) + count(start, date - cycles * cycle * DAY);
  }
  const newYear = Date.UTC(new Date(date).getUTCFullYear(), 0, 1);
  if (newYear <= start) return count(start, date);
  const key = `${rule}|${start}|${newYear}`;
  let before = beforeCache.get(key);
  if (before === undefined) {
    before = count(start, newYear);
    if (beforeCache.size >= BEFORE_CACHE_MAX) beforeCache.clear();
    beforeCache.set(key, before);
  }
  return before + count(newYear, date);
}

/**
 * Due dates of a chore within [from, to] (inclusive), oldest first.
 * `rrule` null means a one-off on `startDate`. Nothing is ever due before
 * `startDate`. An unusable stored rule yields no dates rather than throwing.
 */
export function dueDates(rrule: string | null, startDate: IsoDate, from: IsoDate, to: IsoDate): DueDate[] {
  if (to < from) return [];
  if (!rrule) return startDate >= from && startDate <= to ? [{ date: startDate, index: 0 }] : [];
  const lo = from > startDate ? from : startDate;
  if (lo > to) return [];
  try {
    const parts = partsOf(rrule);
    const { until, count } = RRule.parseString(ruleOf(parts));
    // Where the series stops is applied here, so the dates and turns are read from the rule without an end.
    parts.delete('UNTIL');
    parts.delete('COUNT');
    const start = toUtc(startDate).getTime();
    const first = toUtc(lo).getTime();
    const last = Math.min(toUtc(to).getTime(), until ? until.getTime() : Infinity);
    const dates = first <= last ? datesIn(ruleOf(parts), start, first, last) : [];
    if (dates.length === 0) return [];
    const offset = countEndless(parts, start, first);
    const left = count == null ? dates.length : Math.max(0, count - offset);
    return dates.slice(0, left).map((ms, i) => ({ date: fromUtc(new Date(ms)), index: offset + i }));
  } catch {
    return [];
  }
}

/** The chore's occurrence on exactly `date`, or null when it is not due that day. */
export function dueOn(rrule: string | null, startDate: IsoDate, date: IsoDate): DueDate | null {
  return dueDates(rrule, startDate, date, date)[0] ?? null;
}
