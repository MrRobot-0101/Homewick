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

/** The longest repeat rule taken in, as long as the event form sends. */
export const MAX_RULE_LENGTH = 500;
/**
 * A rule already stored may be a little longer (splitting a series adds an end date). Past this it is not walked: the
 * event shows on its first date only.
 */
export const MAX_WALKED_LENGTH = MAX_RULE_LENGTH + 40;
const walkable = (rule: string): boolean => rule.length <= MAX_WALKED_LENGTH;

/** The most different values each BY list may hold. */
const BY_LIMITS: Record<string, number> = { BYDAY: 100, BYMONTHDAY: 62, BYMONTH: 12, BYSETPOS: 366, BYYEARDAY: 366, BYWEEKNO: 53 };

/** A BY list with each value once ("1", "+1" and "01" are the same value), in the order first written. */
function withoutRepeats(list: string): string[] {
  const seen = new Map<string, string>();
  for (const item of list.split(',')) {
    const [, number, day] = /^([+-]?\d*)(.*)$/.exec(item)!;
    const key = `${number ? Number(number) : ''}${day}`;
    if (!seen.has(key)) seen.set(key, item);
  }
  return [...seen.values()];
}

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
  if (raw.length > MAX_RULE_LENGTH) throw badRequest('That repeat rule is too long');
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
  const tidied = parts.map(([key, value]): [string, string] => {
    const limit = BY_LIMITS[key];
    if (limit === undefined) return [key, value];
    const values = withoutRepeats(value);
    if (values.length > limit) throw badRequest(`The repeat rule has a bad ${key} value`);
    return [key, values.join(',')];
  });
  const rule = join(tidied);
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

/* ─────────────────────────── Keeping the work small ─────────────────────── */

/**
 * The most one import or feed sync may spend working through repeat rules, counted in steps of a daily rule (a few
 * microseconds each, so a few seconds at most). Thousands of weekly events fit.
 */
export const REPEAT_BUDGET = 750_000;
/** How much longer one step of each frequency takes than a daily step, and what each date it gives costs. */
const STEP_COST: Record<string, number> = { DAILY: 1, WEEKLY: 2, MONTHLY: 3, YEARLY: 15 };
const DATE_COST = 0.5;
/** The same for one read of the calendar. A very busy family's read costs a small part of it. */
export const READ_BUDGET = 750_000;

/**
 * rrule looks through the BY lists on every step, so a rule that names more than a week of days costs more per step.
 */
function stepCost(freq: string, parts: Parts): number {
  const values = parts.reduce((n, [key, value]) => (key in BY_LIMITS ? n + value.split(',').length : n), 0);
  return (STEP_COST[freq] ?? 1) * (1 + Math.max(0, values - 7) / 16);
}

export class TooMuchRepeating extends Error {
  constructor() {
    super('This calendar has more repeating events than Homewick can work through, so nothing was changed.');
  }
}

/** The budget being spent, when something is counting. Expansion never waits for anything, so one at a time is enough. */
let meter: { left: number; counted: Set<string>; chargeKept: boolean } | null = null;

function spend(units: number): void {
  if (!meter) return;
  meter.left -= units;
  if (meter.left < 0) throw new TooMuchRepeating();
}

/** Run `work`, throwing TooMuchRepeating once the repeat rules in it have cost more than `budget`. */
export function withRepeatBudget<T>(work: () => T, budget = REPEAT_BUDGET): T {
  const outer = meter;
  const mine = (meter = { left: budget, counted: new Set<string>(), chargeKept: true });
  try {
    const out = work();
    // Something along the way may have caught the error: it still counts.
    if (mine.left < 0) throw new TooMuchRepeating();
    return out;
  } finally {
    meter = outer;
  }
}

/**
 * Run `work` for a read of the calendar, stopping quietly where the repeat rules in it have cost more than `budget`:
 * what it had gathered by then is kept. Walking done earlier and remembered is free here.
 */
export function withReadBudget(work: () => void, budget = READ_BUDGET): void {
  const outer = meter;
  meter = { left: budget, counted: new Set<string>(), chargeKept: false };
  try {
    work();
  } catch (err) {
    if (!(err instanceof TooMuchRepeating)) throw err;
  } finally {
    meter = outer;
  }
}

/**
 * Give `visit` the rule's dates within [from, to] until it says stop, stepping no further than the window needs.
 * Returns what it cost.
 */
function walk(r: RRuleType, cost: number, periodMs: number, start: number, from: number, to: number, visit: (ms: number) => boolean): number {
  const steps = Math.ceil((to - start) / periodMs) + 2;
  // rrule reads the interval twice per step today; allow double that before calling time.
  const budget = steps * 4 + 16;
  let reads = 0;
  let dates = 0;
  const realInterval = r.options.interval;
  Object.defineProperty(r.options, 'interval', {
    configurable: true,
    enumerable: true,
    get() {
      if (++reads > budget) throw WALKED_FAR_ENOUGH;
      spend(cost / 2);
      return realInterval;
    },
  });
  try {
    r.between(new Date(from), new Date(to), true, (d) => {
      dates++;
      spend(DATE_COST);
      return visit(d.getTime());
    });
  } catch (err) {
    if (err !== WALKED_FAR_ENOUGH) throw err;
  }
  return (reads * cost) / 2 + dates * DATE_COST;
}

/** Nothing is ever asked about past here. */
const END_OF_TIME = Date.UTC(MAX_YEAR + 2, 0, 1);
/** A window this many periods past the first date is reached by jumping, not walking. */
const FAR_PERIODS = 200;

interface CountEnd {
  /** The last date the walk reached, or null when it reached none. */
  last: number | null;
  /** True when the COUNT was used up, so `last` is where the series ends. */
  done: boolean;
  units: number;
}

/**
 * Where a series with a COUNT ends, as kept with a stored event so that it is not walked again. It stands only for the
 * rule and first date it was worked out from.
 */
export interface CountBound {
  rule: string;
  /** The first date, in whole seconds on the floating clock. */
  from: number;
  /** The last date, or null when the COUNT is never used up (within the years kept, or before UNTIL). */
  last: number | null;
}

const wholeSeconds = (ms: number): number => ms - (((ms % 1000) + 1000) % 1000);
const stands = (known: CountBound | null | undefined, rule: string, first: number): known is CountBound => !!known && known.rule === rule && known.from === first;

const countEnds = new Map<string, CountEnd>();
const COUNT_ENDS_MAX = 50_000;

/**
 * Where a series with a COUNT ends. Only walking it from its first date can tell, so it is done once and remembered:
 * reading the calendar can then jump straight to the dates it wants. `first` is in whole seconds.
 */
function countEnd(rule: string, first: number): CountEnd {
  const key = `${first}|${rule}`;
  const known = countEnds.get(key);
  if (known) {
    if (meter?.chargeKept && !meter.counted.has(key)) {
      meter.counted.add(key);
      spend(known.units);
    }
    return known;
  }
  meter?.counted.add(key);
  const parts = split(rule);
  const options: Partial<Options> = RRule.parseString(join(without(parts, 'UNTIL')));
  const until = get(parts, 'UNTIL');
  const parsed = until === undefined ? null : parseUntil(until);
  if (parsed) options.until = new Date(parsed.floatMs);
  options.dtstart = new Date(first);
  const freq = get(parts, 'FREQ') ?? 'DAILY';
  const periodMs = (PERIOD_DAYS[freq] ?? 1) * Math.max(1, Number(get(parts, 'INTERVAL') ?? 1)) * DAY;
  const count = Number(get(parts, 'COUNT'));
  let seen = 0;
  let last: number | null = null;
  const to = Math.max(first, Math.min(END_OF_TIME, parsed ? parsed.floatMs : END_OF_TIME));
  const units = walk(new RRule(options, true), stepCost(freq, parts), periodMs, first, first, to, (ms) => {
    last = ms;
    return ++seen < count;
  });
  const end: CountEnd = { last, done: seen >= count, units };
  if (countEnds.size >= COUNT_ENDS_MAX) countEnds.delete(countEnds.keys().next().value!);
  countEnds.set(key, end);
  return end;
}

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
 *  - series are fast-forwarded to just before the window (by a whole number
 *    of intervals, so the rhythm is unchanged) instead of being walked from
 *    their first day — rrule rebuilds a year of masks per step, which adds up
 *    over decades of birthdays and anniversaries. A series with a COUNT is
 *    first turned into one that ends on its last date (`known`, or see `countEnd`).
 */
export function expand(rule: string, dtstartFloat: number, afterFloat: number, beforeFloat: number, cap = MAX_OCCURRENCES_PER_SERIES, known?: CountBound): number[] {
  if (beforeFloat < afterFloat || beforeFloat < dtstartFloat || cap < 1) return [];
  if (!walkable(rule)) return dtstartFloat >= afterFloat ? [dtstartFloat] : [];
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

  let counting = get(parts, 'COUNT') !== undefined;
  if (counting && from - first > FAR_PERIODS * periodMs) {
    const end = stands(known, rule, first) ? { done: known.last !== null, last: known.last } : countEnd(rule, first);
    if (end.done) {
      if (end.last === null || end.last < from) return [];
      options.until = new Date(end.last);
    }
    // Not used up (by the end of the years kept, or by UNTIL): the COUNT never comes into it.
    delete options.count;
    counting = false;
  }

  // noCache: instances are short-lived, and rrule's cache grows with every distinct window.
  const r: RRuleType = new RRule(options, true);

  // Fast-forward. The rule was built from the real first start, so everything rrule infers from it
  // (weekday, day of month, time of day) is already fixed; only where the walk begins is moved, and
  // only by whole intervals, leaving one period of run-up before the window.
  let start = first;
  if (!counting) {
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

  const out: number[] = [];
  walk(r, stepCost(freq, parts), periodMs, start, from, to, (ms) => {
    out.push(ms + rem);
    return out.length < cap;
  });
  return out;
}

/** Is `float` exactly one of the series' occurrence starts (ignoring exdates)? */
export function isOccurrence(rule: string, dtstartFloat: number, float: number, known?: CountBound): boolean {
  return expand(rule, dtstartFloat, float, float, 1, known).length === 1;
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
 * ends. A COUNT series is walked to its end unless `known` already says where that is.
 */
export function lastOccurrence(rule: string, dtstartFloat: number, known?: CountBound): number | null {
  if (!walkable(rule)) return dtstartFloat;
  const parts = split(rule);
  const until = get(parts, 'UNTIL');
  const parsed = until === undefined ? null : parseUntil(until);
  if (get(parts, 'COUNT') !== undefined) {
    const first = wholeSeconds(dtstartFloat);
    const end = stands(known, rule, first) ? { done: known.last !== null, last: known.last } : countEnd(rule, first);
    // A sparse rule that has not used up its COUNT by the end of the years kept is treated as endless.
    if (!end.done && !parsed) return null;
    const last = end.last === null ? (parsed?.floatMs ?? dtstartFloat) : end.last + (dtstartFloat - first);
    return parsed ? Math.min(Math.max(last, dtstartFloat), parsed.floatMs) : last;
  }
  return parsed ? parsed.floatMs : null;
}

/** True when a stored repeat has something to work out and keep: it stops after a number of times, or is not walked. */
export function needsCountBound(rule: string): boolean {
  return !walkable(rule) || get(split(rule), 'COUNT') !== undefined;
}

/** What to keep with an event about where its COUNT ends; null when there is nothing to keep. */
export function countBound(rule: string, dtstartFloat: number): CountBound | null {
  if (!walkable(rule) || get(split(rule), 'COUNT') === undefined) return null;
  const first = wholeSeconds(dtstartFloat);
  const end = countEnd(rule, first);
  return { rule, from: first, last: end.done ? end.last : null };
}

/**
 * Do now all the walking that keeping and showing this repeat will ask for, so that `withRepeatBudget` counts it
 * before anything is written: where it lands, where a COUNT ends, and a year of its dates from today (or from its
 * start, when that is later). False when it never lands on a date.
 */
export function rehearseRepeat(rule: string, dtstartFloat: number, now = Date.now()): boolean {
  if (!hasAnyOccurrence(rule, dtstartFloat)) return false;
  countBound(rule, dtstartFloat);
  const from = Math.max(now, dtstartFloat);
  expand(rule, dtstartFloat, from, from + 366 * DAY);
  return true;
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
 * When a series moves to a different time of day, keep its date-time UNTIL on the same last date, so that the dates it
 * takes in stay the same. An UNTIL that is the last start itself follows it to the new time; one later in the day than
 * the old start takes in that whole day; one earlier means the day before was the last. (Date-only UNTILs need no
 * change.) Both starts are floating.
 */
export function shiftUntilTime(rule: string, oldStartFloat: number, newStartFloat: number): string {
  const parts = split(rule);
  const until = get(parts, 'UNTIL');
  const parsed = until === undefined ? null : parseUntil(until);
  const timeOfDay = (ms: number): number => ((wholeSeconds(ms) % DAY) + DAY) % DAY;
  const was = timeOfDay(oldStartFloat);
  const is = timeOfDay(newStartFloat);
  if (!parsed || parsed.dateOnly || was === is) return rule;
  const at = timeOfDay(parsed.floatMs);
  const day = parsed.floatMs - at;
  const last = at === was ? day + is : (at > was ? day + DAY : day) - 1000;
  const moved = new Date(last).toISOString();
  const value = `${moved.slice(0, 10).replace(/-/g, '')}T${moved.slice(11, 19).replace(/:/g, '')}Z`;
  return join(parts.map(([k, v]): [string, string] => (k === 'UNTIL' ? [k, value] : [k, v])));
}

/**
 * A monthly or yearly rule may name the day (and month) of its first date ("BYMONTHDAY=5"), as calendar files often
 * do. When that date moves, they move with it. Rules that pick their dates any other way are left as they are.
 */
export function moveNamedDay(rule: string, oldStartFloat: number, newStartFloat: number): string {
  const parts = split(rule);
  const freq = get(parts, 'FREQ');
  if (freq !== 'MONTHLY' && freq !== 'YEARLY') return rule;
  if (parts.some(([key]) => key in BY_LIMITS && key !== 'BYMONTHDAY' && key !== 'BYMONTH')) return rule;
  const was = new Date(oldStartFloat);
  const is = new Date(newStartFloat);
  return join(
    parts.map(([k, v]): [string, string] => {
      if (k === 'BYMONTHDAY' && Number(v) === was.getUTCDate()) return [k, String(is.getUTCDate())];
      if (k === 'BYMONTH' && freq === 'YEARLY' && Number(v) === was.getUTCMonth() + 1) return [k, String(is.getUTCMonth() + 1)];
      return [k, v];
    }),
  );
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
