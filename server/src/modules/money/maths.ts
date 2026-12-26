/**
 * Pure money and calendar maths for the money module. No database, no clock.
 *
 * Money is kept in whole pence everywhere inside the module and only turned into pounds
 * (two decimals) at the edge, so sums never drift by fractions of a penny.
 */
import type { CostFrequency, SavingsGoalStatus, IsoDate } from '@homewick/shared';
import { LAST_CALENDAR_DAY } from '../../core/util.js';

/* ─────────────────────────────────── Pence ─────────────────────────────────── */

export const toPence = (pounds: number): number => Math.round(pounds * 100);
export const toPounds = (pence: number): number => Math.round(pence) / 100;

/** "£1,234" for whole pounds, "£9.99" otherwise. */
export function gbp(pence: number): string {
  const abs = Math.abs(Math.round(pence));
  const whole = abs % 100 === 0;
  const text = (abs / 100).toLocaleString('en-GB', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
  return `${pence < 0 ? '-' : ''}£${text}`;
}

/* ───────────────────────────────── Frequencies ─────────────────────────────── */

export const FREQUENCIES = ['weekly', 'fortnightly', 'four-weekly', 'monthly', 'quarterly', 'yearly', 'one-off'] as const satisfies readonly CostFrequency[];
export const REGULAR_FREQUENCIES = ['weekly', 'fortnightly', 'four-weekly', 'monthly', 'quarterly', 'yearly'] as const;

/** Payments in a year. A one-off is not a regular cost, so it has none. */
export const PER_YEAR: Record<CostFrequency, number> = {
  weekly: 52,
  fortnightly: 26,
  'four-weekly': 13,
  monthly: 12,
  quarterly: 4,
  yearly: 1,
  'one-off': 0,
};

/** What a payment of `pence` at `frequency` comes to over a year. */
export const yearlyPence = (pence: number, frequency: CostFrequency): number => pence * PER_YEAR[frequency];
/** …and normalised to a month (a twelfth of the year), rounded to the penny. */
export const monthlyPence = (pence: number, frequency: CostFrequency): number => Math.round((pence * PER_YEAR[frequency]) / 12);

export const FREQUENCY_WORDS: Record<CostFrequency, string> = {
  weekly: 'a week',
  fortnightly: 'a fortnight',
  'four-weekly': 'every four weeks',
  monthly: 'a month',
  quarterly: 'a quarter',
  yearly: 'a year',
  'one-off': 'one-off',
};

/* ────────────────────────────────── Calendar ───────────────────────────────── */

const pad = (n: number) => String(n).padStart(2, '0');
const parts = (date: IsoDate): [number, number, number] => {
  const [y, m, d] = date.split('-').map(Number);
  return [y, m, d];
};
const utc = (date: IsoDate): number => {
  const [y, m, d] = parts(date);
  return Date.UTC(y, m - 1, d);
};

/** "YYYY-MM-DD" that is also a real calendar day. */
export function isRealDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = parts(value);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
export const isMonth = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

export const dayOfMonth = (date: IsoDate): number => parts(date)[2];
export const daysBetween = (from: IsoDate, to: IsoDate): number => Math.round((utc(to) - utc(from)) / 86_400_000);
export function addDays(date: IsoDate, days: number): IsoDate {
  return new Date(utc(date) + days * 86_400_000).toISOString().slice(0, 10);
}

const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * Add calendar months, clamping to the end of a shorter month. `anchorDay` is the day the
 * payment really falls on, so a clamped date springs back: 31 Jan → 28 Feb → 31 Mar.
 */
export function addMonths(date: IsoDate, months: number, anchorDay: number = dayOfMonth(date)): IsoDate {
  const [y, m] = parts(date);
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (((index % 12) + 12) % 12) + 1;
  return `${year}-${pad(month)}-${pad(Math.min(anchorDay, daysInMonth(year, month)))}`;
}

/** "YYYY-MM" of a date. */
export const monthOf = (date: IsoDate): string => date.slice(0, 7);
/** 0 for January … 11 for December. */
export const monthNumber = (date: IsoDate): number => Number(date.slice(5, 7)) - 1;
export const monthStart = (month: string): IsoDate => `${month}-01`;
export function monthEnd(month: string): IsoDate {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${pad(daysInMonth(y, m))}`;
}
export function addToMonth(month: string, months: number): string {
  return addMonths(monthStart(month), months, 1).slice(0, 7);
}
const monthIndex = (date: IsoDate): number => {
  const [y, m] = parts(date);
  return y * 12 + (m - 1);
};

/** The next date on or after `from` that falls on day `day` of a month (clamped to short months). */
export function nextDayOfMonth(day: number, from: IsoDate): IsoDate {
  const [y, m, d] = parts(from);
  const thisMonth = `${y}-${pad(m)}-${pad(Math.min(day, daysInMonth(y, m)))}`;
  return dayOfMonth(thisMonth) >= d ? thisMonth : addMonths(`${y}-${pad(m)}-01`, 1, day);
}

/* ────────────────────────────────── Schedules ──────────────────────────────── */

export interface Schedule {
  frequency: CostFrequency;
  /** Any one date it is (or was) paid on; null when no date is known. */
  anchor: IsoDate | null;
  /** The day of the month it really falls on (for clamped month-ends). Default: the anchor's day. */
  anchorDay?: number | null;
  /** Last payment date, when it stops. */
  endsOn?: IsoDate | null;
  /** First payment date, when it has not begun yet: nothing is paid before it. */
  start?: IsoDate | null;
}

const STEP_DAYS: Partial<Record<CostFrequency, number>> = { weekly: 7, fortnightly: 14, 'four-weekly': 28 };
const STEP_MONTHS: Partial<Record<CostFrequency, number>> = { monthly: 1, quarterly: 3, yearly: 12 };

/**
 * Every payment date of a schedule within [from, to] (both inclusive), in order.
 * Works in both directions from the anchor, so a known next date also places earlier payments.
 * A schedule with no anchor has no dates.
 */
export function occurrences(s: Schedule, from: IsoDate, to: IsoDate): IsoDate[] {
  if (s.start && s.frequency !== 'one-off' && s.start > from) from = s.start;
  if (!s.anchor || to < from) return [];
  let last = s.endsOn && s.endsOn < to ? s.endsOn : to;
  // Dates are compared as text (four-digit years), so the walk stops at the years Homewick keeps.
  if (last > LAST_CALENDAR_DAY) last = LAST_CALENDAR_DAY;
  if (last < from) return [];
  if (s.frequency === 'one-off') return s.anchor >= from && s.anchor <= last ? [s.anchor] : [];

  const out: IsoDate[] = [];
  const stepDays = STEP_DAYS[s.frequency];
  if (stepDays) {
    const first = Math.ceil(daysBetween(s.anchor, from) / stepDays);
    for (let k = first; out.length < 1_000; k++) {
      const date = addDays(s.anchor, k * stepDays);
      if (date > last) break;
      out.push(date);
    }
    return out;
  }
  const stepMonths = STEP_MONTHS[s.frequency]!;
  const anchorDay = s.anchorDay ?? dayOfMonth(s.anchor);
  // Start one step early: clamping can put a date either side of `from` within the same month.
  const first = Math.floor((monthIndex(from) - monthIndex(s.anchor)) / stepMonths) - 1;
  for (let k = first; out.length < 1_000; k++) {
    const date = addMonths(s.anchor, k * stepMonths, anchorDay);
    if (date > last) break;
    if (date >= from) out.push(date);
  }
  return out;
}

/**
 * The next payment date on or after `today`; null when there is none (no anchor, ended).
 * A one-off keeps its date even once it has passed.
 */
export function nextOccurrence(s: Schedule, today: IsoDate): IsoDate | null {
  if (!s.anchor) return null;
  if (s.frequency === 'one-off') return s.anchor;
  // A first payment may be further off than a year: look from the day it starts.
  const from = s.start && s.start > today ? s.start : today;
  return occurrences(s, from, addMonths(from, 13))[0] ?? null;
}

/** How long before it is due a bill or pay day is often dealt with. */
const EARLY_DAYS: Record<(typeof REGULAR_FREQUENCIES)[number], number> = { weekly: 3, fortnightly: 7, 'four-weekly': 7, monthly: 3, quarterly: 14, yearly: 31 };

/**
 * The first date of a payment (or pay) that has not begun yet, else null. `startsOn` is the stored first
 * date and `givenOn` the day it was given. A date about one period after that day belongs to one already
 * running (paid that day, or a little early): the stored date then only keeps earlier dates from showing.
 */
export function waitingStart(frequency: string, startsOn: IsoDate | null, givenOn: string, today: IsoDate): IsoDate | null {
  const known = REGULAR_FREQUENCIES.find((f) => f === frequency);
  if (!known || !startsOn || startsOn <= today) return null;
  const day = givenOn.slice(0, 10);
  const days = STEP_DAYS[known];
  const onePeriodOn = days ? addDays(day, days) : addMonths(day, STEP_MONTHS[known]!);
  return startsOn > addDays(onePeriodOn, EARLY_DAYS[known]) ? startsOn : null;
}

/* ─────────────────────────────────── Splits ────────────────────────────────── */

/**
 * Instalment `index` (0-based) of `total` pence paid in `count` whole-pence instalments that add up
 * to it exactly: the odd pennies go on the first ones (£500 a year monthly = 8 × £41.67 + 4 × £41.66).
 */
export function instalment(total: number, count: number, index: number): number {
  if (count <= 0) return total;
  const base = Math.floor(total / count);
  const extra = total - base * count;
  const i = ((index % count) + count) % count;
  return base + (i < extra ? 1 : 0);
}

/**
 * Share `total` pence out by weight using the largest-remainder method, so the parts are
 * whole pence and add up exactly. Ties go to whoever comes first.
 */
export function splitByWeights(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (weights.length === 0 || sum <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const out = exact.map((x) => Math.floor(x));
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let n = 0; left > 0; n++, left--) out[order[n % order.length].i] += 1;
  return out;
}
export const splitEqually = (total: number, people: number): number[] => splitByWeights(total, Array.from({ length: people }, () => 1));

export interface Transfer {
  from: string;
  to: string;
  pence: number;
}

/**
 * The repayments that settle a set of balances (positive = is owed, negative = owes; they sum to
 * zero). Greedy: the person who owes most pays the person owed most, which never needs more than
 * n − 1 repayments and gives exactly one for two people.
 */
export function simplifyDebts(balances: Map<string, number> | Record<string, number>): Transfer[] {
  const entries = balances instanceof Map ? [...balances.entries()] : Object.entries(balances);
  const owed = entries.filter(([, v]) => v > 0).map(([id, v]) => ({ id, v }));
  const owes = entries.filter(([, v]) => v < 0).map(([id, v]) => ({ id, v: -v }));
  const byAmount = (a: { id: string; v: number }, b: { id: string; v: number }) => b.v - a.v || a.id.localeCompare(b.id);
  const out: Transfer[] = [];
  for (let guard = 0; guard < 10_000; guard++) {
    owed.sort(byAmount);
    owes.sort(byAmount);
    const creditor = owed[0];
    const debtor = owes[0];
    if (!creditor || !debtor || creditor.v <= 0 || debtor.v <= 0) break;
    const pence = Math.min(creditor.v, debtor.v);
    out.push({ from: debtor.id, to: creditor.id, pence });
    creditor.v -= pence;
    debtor.v -= pence;
    if (creditor.v === 0) owed.shift();
    if (debtor.v === 0) owes.shift();
  }
  return out;
}

/* ─────────────────────────────────── Goals ─────────────────────────────────── */

export interface GoalProgress {
  percent: number;
  remaining: number;
  neededPerMonth: number | null;
  expectedByNow: number | null;
  status: SavingsGoalStatus;
}

/** How much slack either side of a steady pace still counts as "on track" (5% of the target). */
const GOAL_TOLERANCE = 0.05;

/**
 * Where a savings goal stands. "Needed per month" spreads what is left over the calendar months remaining
 * (part months round up, so a goal due in five weeks needs two more monthly payments).
 */
export function goalProgress(input: { target: number; saved: number; startDate: IsoDate; targetDate: IsoDate | null; today: IsoDate }): GoalProgress {
  const { target, saved, startDate, targetDate, today } = input;
  const remaining = Math.max(0, target - saved);
  const percent = target > 0 ? Math.max(0, Math.min(100, Math.floor((saved / target) * 100))) : 0;
  if (remaining === 0 && target > 0) return { percent: 100, remaining: 0, neededPerMonth: null, expectedByNow: targetDate ? target : null, status: 'reached' };
  if (!targetDate) return { percent, remaining, neededPerMonth: null, expectedByNow: null, status: 'no-date' };
  if (targetDate < today) return { percent, remaining, neededPerMonth: remaining, expectedByNow: target, status: 'overdue' };

  const wholeMonths = monthIndex(targetDate) - monthIndex(today);
  const monthsLeft = Math.max(1, addMonths(today, wholeMonths) < targetDate ? wholeMonths + 1 : wholeMonths);
  const neededPerMonth = Math.ceil(remaining / monthsLeft);
  const span = daysBetween(startDate, targetDate);
  const elapsed = Math.max(0, daysBetween(startDate, today));
  const expectedByNow = span <= 0 ? target : Math.round((target * Math.min(elapsed, span)) / span);
  const slack = target * GOAL_TOLERANCE;
  const status: SavingsGoalStatus = saved < expectedByNow - slack ? 'behind' : saved > expectedByNow + slack ? 'ahead' : 'on-track';
  return { percent, remaining, neededPerMonth, expectedByNow, status };
}
