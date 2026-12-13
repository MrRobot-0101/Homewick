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
    // Building the rule surfaces any remaining nonsense (bad BYDAY values and the like).
    // Asking for the first day also keeps rules that can never match out of the
    // table, where they would make every schedule read scan to the end of time.
    first = buildRule(value, startDate).after(toUtc(startDate), true);
  } catch {
    throw new Error('That repeat rule is not valid');
  }
  if (!first) throw new Error('That repeat rule never falls on a day from the start date onwards');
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

/** How many occurrences fall before a date — memoised because rotation needs it on every schedule read. */
const beforeCache = new Map<string, number>();
const BEFORE_CACHE_MAX = 2000;

function countBefore(rule: RRuleInstance, rrule: string, startDate: IsoDate, date: IsoDate): number {
  if (date <= startDate) return 0;
  const key = `${rrule}|${startDate}|${date}`;
  const hit = beforeCache.get(key);
  if (hit !== undefined) return hit;
  const dates = new Set(rule.between(toUtc(startDate), toUtc(addDays(date, -1)), true).map(fromUtc));
  if (beforeCache.size >= BEFORE_CACHE_MAX) beforeCache.clear();
  beforeCache.set(key, dates.size);
  return dates.size;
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
    const rule = buildRule(rrule, startDate);
    const offset = countBefore(rule, rrule, startDate, lo);
    const seen = new Set<string>();
    const out: DueDate[] = [];
    for (const d of rule.between(toUtc(lo), toUtc(to), true)) {
      const date = fromUtc(d);
      if (seen.has(date)) continue;
      seen.add(date);
      out.push({ date, index: offset + out.length });
    }
    return out;
  } catch {
    return [];
  }
}

/** The chore's occurrence on exactly `date`, or null when it is not due that day. */
export function dueOn(rrule: string | null, startDate: IsoDate, date: IsoDate): DueDate | null {
  return dueDates(rrule, startDate, date, date)[0] ?? null;
}
