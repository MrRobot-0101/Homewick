/**
 * Chore repeat rules: a small builder state the editor works with, converted
 * to and from RRULE values with the `rrule` package, plus plain-English
 * summaries and an "upcoming dates" preview.
 *
 * Chores are due on a day, never at a time, so dates are handled the way the
 * server does: as UTC midnights with no timezone attached.
 */
import { RRule, type Options } from 'rrule';
import { format, parseISO } from 'date-fns';
import type { IsoDate } from '@homewick/shared';
import { datesBetween } from '../../lib/repeats';

export type RepeatKind = 'once' | 'daily' | 'weekdays' | 'weekly' | 'fortnightly' | 'monthly' | 'custom';

export interface RepeatState {
  kind: RepeatKind;
  /** Chosen weekdays, 0 = Monday … 6 = Sunday. Used by weekly (one or more) and fortnightly (exactly one). */
  days: number[];
  /** Day of the month for monthly, 1–28, or -1 for the last day. */
  monthDay: number;
  /** A rule made elsewhere that the builder cannot express; kept untouched. */
  custom: string | null;
}

const DAY_MS = 86_400_000;
const RRULE_DAYS = [RRule.MO, RRule.TU, RRule.WE, RRule.TH, RRule.FR, RRule.SA, RRule.SU];
const DAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const toUtc = (date: IsoDate): Date => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const fromUtc = (d: Date): IsoDate => d.toISOString().slice(0, 10);

/** Weekday of a date as 0 = Monday … 6 = Sunday. */
export function weekdayOf(date: IsoDate): number {
  return (toUtc(date).getUTCDay() + 6) % 7;
}

/** Day of the month clamped to what the monthly builder offers (1–28, else "last day"). */
export function monthDayOf(date: IsoDate): number {
  const d = toUtc(date).getUTCDate();
  return d <= 28 ? d : -1;
}

export function defaultRepeat(kind: RepeatKind, startDate: IsoDate): RepeatState {
  return { kind, days: [weekdayOf(startDate)], monthDay: monthDayOf(startDate), custom: null };
}

const stripPrefix = (s: string) => s.replace(/^RRULE:/i, '');

/** Builder state → RRULE value (no "RRULE:" prefix), or null for a one-off. */
export function buildRRule(state: RepeatState): string | null {
  const days = [...new Set(state.days)].sort((a, b) => a - b);
  let options: Partial<Options>;
  switch (state.kind) {
    case 'once':
      return null;
    case 'custom':
      return state.custom;
    case 'daily':
      options = { freq: RRule.DAILY };
      break;
    case 'weekdays':
      options = { freq: RRule.WEEKLY, byweekday: RRULE_DAYS.slice(0, 5) };
      break;
    case 'weekly':
      options = { freq: RRule.WEEKLY, byweekday: days.map((d) => RRULE_DAYS[d]) };
      break;
    case 'fortnightly':
      options = { freq: RRule.WEEKLY, interval: 2, byweekday: [RRULE_DAYS[days[0] ?? 0]] };
      break;
    case 'monthly':
      options = { freq: RRule.MONTHLY, bymonthday: [state.monthDay] };
      break;
  }
  return stripPrefix(RRule.optionsToString(options));
}

/** Weekday indexes from a parsed BYDAY, or null when absent or using "2nd Tuesday" style positions. */
function plainDays(byweekday: Partial<Options>['byweekday']): number[] | null {
  if (byweekday === undefined || byweekday === null) return null;
  const list = Array.isArray(byweekday) ? byweekday : [byweekday];
  if (!list.length) return null;
  const out: number[] = [];
  for (const w of list) {
    if (typeof w === 'number') out.push(w);
    else if (typeof w === 'string') {
      const i = DAY_CODES.indexOf(w);
      if (i < 0) return null;
      out.push(i);
    } else {
      if (w.n) return null;
      out.push(w.weekday);
    }
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

const isEmpty = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && v.length === 0);

/** RRULE value → builder state. Anything the builder cannot express comes back as `custom`. */
export function parseRepeat(rrule: string | null, startDate: IsoDate): RepeatState {
  const base = defaultRepeat('once', startDate);
  if (!rrule) return base;
  const custom: RepeatState = { ...base, kind: 'custom', custom: rrule };
  try {
    const o = RRule.parseString(stripPrefix(rrule));
    const plain =
      isEmpty(o.count) && isEmpty(o.until) && isEmpty(o.bysetpos) && isEmpty(o.bymonth) && isEmpty(o.byyearday) && isEmpty(o.byweekno) && isEmpty(o.byeaster);
    if (!plain) return custom;
    const interval = o.interval ?? 1;
    const days = plainDays(o.byweekday);
    const hasByDay = !isEmpty(o.byweekday);
    if (hasByDay && !days) return custom;
    const monthDays = isEmpty(o.bymonthday) ? [] : Array.isArray(o.bymonthday) ? o.bymonthday : [o.bymonthday as number];

    if (o.freq === RRule.DAILY && interval === 1 && !days && !monthDays.length) return { ...base, kind: 'daily' };
    if (o.freq === RRule.WEEKLY && !monthDays.length) {
      const chosen = days ?? base.days;
      if (interval === 1) {
        if (chosen.length === 7) return { ...base, kind: 'daily' };
        if (chosen.join() === '0,1,2,3,4') return { ...base, kind: 'weekdays' };
        return { ...base, kind: 'weekly', days: chosen };
      }
      if (interval === 2 && chosen.length === 1) return { ...base, kind: 'fortnightly', days: chosen };
    }
    if (o.freq === RRule.MONTHLY && interval === 1 && !days) {
      if (!monthDays.length) return base.monthDay === toUtc(startDate).getUTCDate() ? { ...base, kind: 'monthly' } : custom;
      const d = monthDays[0];
      if (monthDays.length === 1 && ((d >= 1 && d <= 28) || d === -1)) return { ...base, kind: 'monthly', monthDay: d };
    }
  } catch {
    /* fall through to custom */
  }
  return custom;
}

export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** "Sam", "Sam and Alex", "Sam, Alex and Mum". */
export function joinWords(words: string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** The repeat in plain words: "Every day", "Every Mon, Wed and Fri", "Every other Tuesday", "Once, on Sat 12 Dec". */
export function describeRepeat(rrule: string | null, startDate: IsoDate): string {
  const s = parseRepeat(rrule, startDate);
  switch (s.kind) {
    case 'once':
      return `Once, on ${format(parseISO(startDate), 'EEE d MMM')}`;
    case 'daily':
      return 'Every day';
    case 'weekdays':
      return 'Every weekday';
    case 'weekly':
      if (s.days.join() === '5,6') return 'Every weekend';
      return s.days.length === 1 ? `Every ${DAY_NAMES[s.days[0]]}` : `Every ${joinWords(s.days.map((d) => DAY_SHORT[d]))}`;
    case 'fortnightly':
      return `Every other ${DAY_NAMES[s.days[0]]}`;
    case 'monthly':
      return s.monthDay === -1 ? 'Monthly, on the last day' : `Monthly, on the ${ordinal(s.monthDay)}`;
    case 'custom':
      try {
        const text = new RRule(RRule.parseString(stripPrefix(rrule ?? ''))).toText();
        return text.charAt(0).toUpperCase() + text.slice(1);
      } catch {
        return 'Custom repeat';
      }
  }
}

export interface Upcoming {
  date: IsoDate;
  /** Position in the series counted from the start date — what "take turns" rotates on. */
  index: number;
}

/** The next `count` due dates on or after `from`, with each one's position in the series. */
export function upcomingDates(rrule: string | null, startDate: IsoDate, from: IsoDate, count: number): Upcoming[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return [];
  if (!rrule) return startDate >= from ? [{ date: startDate, index: 0 }] : [];
  try {
    const options = RRule.parseString(stripPrefix(rrule));
    delete options.byhour;
    delete options.byminute;
    delete options.bysecond;
    delete options.tzid;
    const start = toUtc(startDate);
    const rule = new RRule({ ...options, dtstart: start });
    const lo = from > startDate ? toUtc(from) : start;
    const before = lo > start ? datesBetween(rule, start, new Date(lo.getTime() - DAY_MS)).length : 0;
    const next = datesBetween(rule, lo, new Date(lo.getTime() + 3 * 366 * DAY_MS), (_d, found) => found < count);
    return next.map((d, i) => ({ date: fromUtc(d), index: before + i }));
  } catch {
    return [];
  }
}
