/**
 * Recurrence rules.
 *
 * A stored rule is an RFC 5545 RRULE value without the "RRULE:" prefix and
 * without DTSTART ("FREQ=WEEKLY;BYDAY=TU"). Rules are expanded on the floating
 * wall-clock (see time.ts), so:
 *  - BYDAY and friends mean local weekdays;
 *  - UNTIL is read as a household wall-clock time, whether or not it carries a
 *    trailing "Z"; a date-only UNTIL ("UNTIL=20260401") includes that whole day.
 */
import * as rruleNs from 'rrule';
import type { Options, RRule as RRuleType } from 'rrule';
import { badRequest } from '../../core/util.js';
import { DAY, MAX_YEAR, MIN_YEAR, compactDate } from './time.js';

// `rrule` ships CommonJS: under native ESM its exports arrive on `default`, under bundlers as named exports.
const lib = ((rruleNs as unknown as { default?: typeof rruleNs }).default ?? rruleNs) as typeof rruleNs;
const RRule = lib.RRule;

/** Most occurrences one series contributes to a single query. */
export const MAX_OCCURRENCES_PER_SERIES = 5000;

const FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
const WEEKDAY = '(MO|TU|WE|TH|FR|SA|SU)';
const intList = (min: number, max: number, allowZero: boolean) => (value: string) =>
  value.split(',').every((v) => {
    if (!/^[+-]?\d{1,3}$/.test(v)) return false;
    const n = Number(v);
    return n >= min && n <= max && (allowZero || n !== 0);
  });

const UNTIL_RE = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/;

const VALIDATORS: Record<string, (value: string) => boolean> = {
  FREQ: (v) => FREQS.has(v),
  INTERVAL: (v) => /^\d{1,4}$/.test(v) && Number(v) >= 1 && Number(v) <= 1000,
  COUNT: (v) => /^\d{1,5}$/.test(v) && Number(v) >= 1,
  UNTIL: (v) => parseUntil(v) !== null,
  BYDAY: (v) => v.split(',').every((d) => new RegExp(`^([+-]?\\d{1,2})?${WEEKDAY}$`).test(d) && !/^[+-]?0+[A-Z]/.test(d)),
  BYMONTHDAY: intList(-31, 31, false),
  BYMONTH: intList(1, 12, false),
  BYSETPOS: intList(-366, 366, false),
  BYYEARDAY: intList(-366, 366, false),
  BYWEEKNO: intList(-53, 53, false),
  WKST: (v) => new RegExp(`^${WEEKDAY}$`).test(v),
};

interface Until {
  /** Floating wall-clock milliseconds; inclusive. */
  floatMs: number;
  dateOnly: boolean;
}

function parseUntil(value: string): Until | null {
  const m = UNTIL_RE.exec(value);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dateOnly = m[4] === undefined;
  const [hh, mi, ss] = dateOnly ? [23, 59, 59] : [Number(m[4]), Number(m[5]), Number(m[6])];
  if (y < MIN_YEAR - 1 || y > MAX_YEAR + 1 || mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mi > 59 || ss > 60) return null;
  return { floatMs: Date.UTC(y, mo - 1, d, hh, mi, ss), dateOnly };
}

type Parts = [key: string, value: string][];

function split(rule: string): Parts {
  return rule
    .split(';')
    .filter(Boolean)
    .map((p): [string, string] => {
      const i = p.indexOf('=');
      return i < 0 ? [p, ''] : [p.slice(0, i), p.slice(i + 1)];
    });
}
const join = (parts: Parts): string => parts.map(([k, v]) => `${k}=${v}`).join(';');
const get = (parts: Parts, key: string): string | undefined => parts.find(([k]) => k === key)?.[1];
const without = (parts: Parts, ...keys: string[]): Parts => parts.filter(([k]) => !keys.includes(k));

/**
 * Validate and tidy a rule from a client or a feed. Throws a 400 for anything
 * that is not a plain daily/weekly/monthly/yearly rule (sub-daily frequencies
 * and BYHOUR-style parts are refused: they are not calendar events and would
 * explode expansion).
 */
export function normaliseRule(input: string): string {
  const raw = input.trim().replace(/^RRULE:/i, '').replace(/\s+/g, '').toUpperCase();
  const parts = split(raw);
  if (parts.length === 0) throw badRequest('The repeat rule is empty');
  const seen = new Set<string>();
  for (const [key, value] of parts) {
    const check = VALIDATORS[key];
    if (!check) throw badRequest(`Repeat rules cannot use ${key || 'that'}`);
    if (seen.has(key)) throw badRequest(`The repeat rule mentions ${key} twice`);
    if (!check(value)) throw badRequest(`The repeat rule has a bad ${key} value`);
    seen.add(key);
  }
  if (!seen.has('FREQ')) throw badRequest('The repeat rule needs a FREQ');
  const rule = join(parts);
  try {
    RRule.parseString(join(without(parts, 'UNTIL')));
  } catch {
    throw badRequest('That repeat rule could not be understood');
  }
  return rule;
}

/** Thrown (and caught) inside `expand` when rrule has walked as far as the window needs. */
const WALKED_FAR_ENOUGH = Symbol('rrule step budget spent');

/** Shortest possible length of one FREQ period, in days. */
const PERIOD_DAYS: Record<string, number> = { DAILY: 1, WEEKLY: 7, MONTHLY: 28, YEARLY: 365 };

/**
 * Floating occurrence starts of a series whose first start is `dtstartFloat`,
 * within [afterFloat, beforeFloat] inclusive, capped at `cap`.
 *
 * rrule only stops walking when it *produces* a date past the window, so a
 * rule that can never match again ("30 February", an interval that always
 * lands on the wrong weekday) would otherwise spin to the year 9999 and block
 * the server for seconds. Two things keep every expansion small:
 *  - a step budget sized to the window: rrule re-reads `options.interval` on
 *    every period it steps through, so a counting getter there lets us stop it
 *    once it has stepped past the window (dates arrive in order, so nothing in
 *    the window can be missed);
 *  - series without a COUNT are fast-forwarded to just before the window (by
 *    a whole number of intervals, so the rhythm is unchanged) instead of
 *    being walked from their first day — rrule rebuilds a year of masks per
 *    step, which adds up over decades of birthdays and anniversaries.
 */
export function expand(rule: string, dtstartFloat: number, afterFloat: number, beforeFloat: number, cap = MAX_OCCURRENCES_PER_SERIES): number[] {
  if (beforeFloat < afterFloat || beforeFloat < dtstartFloat || cap < 1) return [];
  const parts = split(rule);
  const options: Partial<Options> = RRule.parseString(join(without(parts, 'UNTIL')));
  const until = get(parts, 'UNTIL');
  const parsedUntil = until === undefined ? null : parseUntil(until);
  if (parsedUntil) options.until = new Date(parsedUntil.floatMs);

  const freq = get(parts, 'FREQ') ?? 'DAILY';
  const interval = Math.max(1, Number(get(parts, 'INTERVAL') ?? 1));
  const periodMs = (PERIOD_DAYS[freq] ?? 1) * interval * DAY;

  // rrule works in whole seconds; carry any sub-second part of the start through untouched.
  const rem = ((dtstartFloat % 1000) + 1000) % 1000;
  const first = dtstartFloat - rem;
  const from = Math.max(afterFloat, dtstartFloat) - rem;
  const to = beforeFloat - rem;
  options.dtstart = new Date(first);

  // noCache: instances are short-lived, and rrule's cache grows with every distinct window.
  const r: RRuleType = new RRule(options, true);

  // Fast-forward. The rule was built from the real first start, so everything rrule infers from it
  // (weekday, day of month, time of day) is already fixed; only where the walk begins is moved, and
  // only by whole intervals, leaving one period of run-up before the window.
  let start = first;
  if (get(parts, 'COUNT') === undefined) {
    const origin = new Date(first);
    const target = new Date(from);
    if (freq === 'DAILY' || freq === 'WEEKLY') {
      const skip = Math.floor((from - first) / periodMs) - 1;
      if (skip > 0) start = first + skip * periodMs;
    } else if (freq === 'MONTHLY') {
      const months = (target.getUTCFullYear() - origin.getUTCFullYear()) * 12 + (target.getUTCMonth() - origin.getUTCMonth());
      const skip = Math.floor(months / interval) - 1;
      if (skip > 0) start = Date.UTC(origin.getUTCFullYear(), origin.getUTCMonth() + skip * interval, 1);
    } else if (freq === 'YEARLY') {
      const skip = Math.floor((target.getUTCFullYear() - origin.getUTCFullYear()) / interval) - 1;
      if (skip > 0) start = Date.UTC(origin.getUTCFullYear() + skip * interval, 0, 1);
    }
    if (start !== first) r.options.dtstart = new Date(start);
  }

  const steps = Math.ceil((to - start) / periodMs) + 2;
  // rrule reads the interval twice per step today; allow double that before calling time.
  const budget = steps * 4 + 16;
  let reads = 0;
  const realInterval = r.options.interval;
  Object.defineProperty(r.options, 'interval', {
    configurable: true,
    enumerable: true,
    get() {
      if (++reads > budget) throw WALKED_FAR_ENOUGH;
      return realInterval;
    },
  });

  const out: number[] = [];
  try {
    r.between(new Date(from), new Date(to), true, (d) => {
      out.push(d.getTime() + rem);
      return out.length < cap;
    });
  } catch (err) {
    if (err !== WALKED_FAR_ENOUGH) throw err;
  }
  return out;
}

/** Is `float` exactly one of the series' occurrence starts (ignoring exdates)? */
export function isOccurrence(rule: string, dtstartFloat: number, float: number): boolean {
  return expand(rule, dtstartFloat, float, float, 1).length === 1;
}

/** How many occurrences the rule produces strictly before `float`. */
export function countBefore(rule: string, dtstartFloat: number, float: number): number {
  return expand(rule, dtstartFloat, dtstartFloat, float - 1, 100_000).length;
}

/** Does the rule produce at least one occurrence (looking up to 12 years past its start)? */
export function hasAnyOccurrence(rule: string, dtstartFloat: number): boolean {
  return expand(rule, dtstartFloat, dtstartFloat, dtstartFloat + 12 * 366 * DAY, 1).length === 1;
}

/**
 * The floating start of the last occurrence, or null when the series never
 * ends (or is too long to be worth walking).
 */
export function lastOccurrence(rule: string, dtstartFloat: number): number | null {
  const parts = split(rule);
  const until = get(parts, 'UNTIL');
  const count = get(parts, 'COUNT');
  const parsed = until === undefined ? null : parseUntil(until);
  if (count !== undefined && Number(count) <= 2000) {
    // Walk at most 60 years: a sparse rule that has not used up its COUNT by then is treated as endless.
    const horizon = Math.min(Date.UTC(MAX_YEAR + 2, 0, 1), dtstartFloat + 60 * 366 * DAY);
    const all = expand(rule, dtstartFloat, dtstartFloat, parsed ? Math.min(horizon, parsed.floatMs) : horizon, Number(count));
    if (all.length < Number(count) && !parsed) return null;
    const last = all.length ? all[all.length - 1] : dtstartFloat;
    return parsed ? Math.min(Math.max(last, dtstartFloat), parsed.floatMs) : last;
  }
  return parsed ? parsed.floatMs : null;
}

/** The rule cut off so its last occurrence falls before the day of `splitFloat`. */
export function truncateBefore(rule: string, splitFloat: number): string {
  const parts = without(split(rule), 'UNTIL', 'COUNT');
  parts.push(['UNTIL', compactDate(splitFloat - DAY)]);
  return join(parts);
}

/** The rule for the remainder of a split series: a COUNT is reduced by the occurrences already used. */
export function continueRule(rule: string, usedOccurrences: number): string {
  const parts = split(rule);
  const count = get(parts, 'COUNT');
  if (count === undefined) return rule;
  const left = Math.max(1, Number(count) - usedOccurrences);
  return join(parts.map(([k, v]): [string, string] => (k === 'COUNT' ? [k, String(left)] : [k, v])));
}

/**
 * When a series moves to a different time of day, carry a date-time UNTIL
 * along by the same amount so the final occurrence is not clipped (the UNTIL
 * day itself is left alone; date-only UNTILs need no change).
 */
export function shiftUntilTime(rule: string, deltaFloatMs: number): string {
  const parts = split(rule);
  const until = get(parts, 'UNTIL');
  const parsed = until === undefined ? null : parseUntil(until);
  if (!parsed || parsed.dateOnly) return rule;
  let shift = ((deltaFloatMs % DAY) + DAY) % DAY;
  if (shift > DAY / 2) shift -= DAY;
  if (shift === 0) return rule;
  const moved = new Date(parsed.floatMs + shift).toISOString();
  const value = `${moved.slice(0, 10).replace(/-/g, '')}T${moved.slice(11, 19).replace(/:/g, '')}Z`;
  return join(parts.map(([k, v]): [string, string] => (k === 'UNTIL' ? [k, value] : [k, v])));
}

/** The rule's UNTIL, if any. */
export function untilOf(rule: string): Until | null {
  const until = get(split(rule), 'UNTIL');
  return until === undefined ? null : parseUntil(until);
}

/** Replace (or drop, with null) the UNTIL value verbatim. */
export function withUntilValue(rule: string, value: string | null): string {
  const parts = split(rule);
  if (value === null) return join(without(parts, 'UNTIL'));
  if (get(parts, 'UNTIL') === undefined) return join([...parts, ['UNTIL', value]]);
  return join(parts.map(([k, v]): [string, string] => (k === 'UNTIL' ? [k, value] : [k, v])));
}
