/** Recurrence: building, reading and describing RRULE strings, and expanding a series locally for optimistic updates. */
import { addDays, differenceInCalendarDays, format, parseISO } from 'date-fns';
import { RRule, Weekday, type Options } from 'rrule';
import type { CalendarEvent, EventOccurrence } from '@homewick/shared';
import { datesBetween } from '../../lib/repeats';
import { dayKey, joinList, parseDay } from './dates';

export type RepeatFreq = 'none' | 'daily' | 'weekdays' | 'weekly' | 'fortnightly' | 'monthly' | 'yearly' | 'custom';
export type RepeatEnds = 'never' | 'until' | 'count';

/** The editor's model of a repeat rule. */
export interface RepeatState {
  freq: RepeatFreq;
  /** rrule weekday numbers (0 = Monday … 6 = Sunday); used by weekly and fortnightly ("weekdays" keeps Mon–Fri here). */
  weekdays: number[];
  ends: RepeatEnds;
  /** IsoDate; used when ends === 'until'. */
  until: string;
  /** Kept as text so the input can be empty while typing. */
  count: string;
  /** The original rule when it is something the editor cannot express. */
  custom: string | null;
}

export const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const ORDINAL_WORDS: Record<string, string> = { '1': 'first', '2': 'second', '3': 'third', '4': 'fourth', '5': 'fifth', '-1': 'last' };

/** rrule's weekday number (0 = Monday) for a local date. */
export const rruleWeekday = (d: Date): number => (d.getDay() + 6) % 7;

const MON_TO_FRI = [0, 1, 2, 3, 4];

export const noRepeat = (): RepeatState => ({ freq: 'none', weekdays: [], ends: 'never', until: '', count: '10', custom: null });

/* rrule works in "floating" time: we hand it wall-clock times dressed up as UTC so a 09:00 event stays 09:00 across DST. */
const toFloating = (d: Date): Date => new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()));
const fromFloating = (d: Date): Date => new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());

function ordinal(n: number): string {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

function weekdayList(by: Options['byweekday'] | undefined): { weekday: number; n?: number }[] {
  if (by === undefined || by === null) return [];
  const arr = Array.isArray(by) ? by : [by];
  return arr.map((w) => {
    if (typeof w === 'number') return { weekday: w };
    if (typeof w === 'string') return { weekday: Weekday.fromStr(w).weekday };
    return { weekday: w.weekday, n: w.n || undefined };
  });
}

const numList = (v: number | number[] | null | undefined): number[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

/** Turn the editor's repeat settings into an RRULE value (no "RRULE:" prefix). Null = one-off. */
export function buildRRule(r: RepeatState, startDay: string): string | null {
  if (r.freq === 'none') return null;
  if (r.freq === 'custom') return r.custom;
  const freq = { daily: RRule.DAILY, weekdays: RRule.WEEKLY, weekly: RRule.WEEKLY, fortnightly: RRule.WEEKLY, monthly: RRule.MONTHLY, yearly: RRule.YEARLY }[r.freq];
  const opts: Partial<Options> = { freq };
  if (r.freq === 'fortnightly') opts.interval = 2;
  if (r.freq === 'weekdays') opts.byweekday = MON_TO_FRI.map((n) => new Weekday(n));
  if (r.freq === 'weekly' || r.freq === 'fortnightly') {
    const days = r.weekdays.length ? [...new Set(r.weekdays)].sort((a, b) => a - b) : [rruleWeekday(parseDay(startDay))];
    opts.byweekday = days.map((n) => new Weekday(n));
  }
  if (r.ends === 'until' && r.until) {
    const [y, m, d] = r.until.split('-').map(Number);
    opts.until = new Date(Date.UTC(y, m - 1, d, 23, 59, 59));
  } else if (r.ends === 'count') {
    const n = Number.parseInt(r.count, 10);
    if (Number.isFinite(n) && n > 0) opts.count = n;
  }
  return RRule.optionsToString(opts)
    .split('\n')
    .filter((line) => !line.startsWith('DTSTART'))
    .join('')
    .replace(/^RRULE:/, '');
}

/**
 * How many of a rule's dates come before the one at `before`, for a series starting at `first` (both wall-clock times
 * written as if UTC). Excluded dates count: they were part of the number it stops after.
 */
export function datesBeforeOccurrence(rrule: string, first: Date, before: Date): number {
  try {
    const rule = new RRule({ ...RRule.parseString(rrule), dtstart: first });
    // Dates are at least a day apart, so half a day's room allows for a series that repeats by another zone's clock.
    return datesBetween(rule, first, new Date(before.getTime() - 43_200_000)).length;
  } catch {
    return 0;
  }
}

/** Read an RRULE value into the editor's model; anything it cannot express becomes "custom" and is kept verbatim. */
export function parseRepeat(rrule: string | null, startDay: string): RepeatState {
  const base = noRepeat();
  if (!rrule) return base;
  const custom: RepeatState = { ...base, freq: 'custom', custom: rrule };
  let o: Partial<Options>;
  try {
    o = RRule.parseString(rrule);
  } catch {
    return custom;
  }
  const start = parseDay(startDay);
  const interval = o.interval ?? 1;
  const days = weekdayList(o.byweekday);
  const monthDays = numList(o.bymonthday);
  const months = numList(o.bymonth);
  const exotic = numList(o.bysetpos).length || numList(o.byyearday).length || numList(o.byweekno).length || numList(o.byhour).length || numList(o.byminute).length;
  if (exotic) return custom;

  const state: RepeatState = { ...base };
  if (o.until) {
    state.ends = 'until';
    state.until = format(fromFloating(o.until), 'yyyy-MM-dd');
  } else if (o.count) {
    state.ends = 'count';
    state.count = String(o.count);
  }

  const plainDays = days.every((d) => !d.n);
  const dayMatches = monthDays.length === 0 || (monthDays.length === 1 && monthDays[0] === start.getDate());
  const monthMatches = months.length === 0 || (months.length === 1 && months[0] === start.getMonth() + 1);

  if (o.freq === RRule.DAILY && interval === 1 && !days.length && !monthDays.length && !months.length) return { ...state, freq: 'daily' };
  if (o.freq === RRule.WEEKLY && (interval === 1 || interval === 2) && plainDays && !monthDays.length && !months.length) {
    const weekdays = days.length ? [...new Set(days.map((d) => d.weekday))].sort((a, b) => a - b) : [rruleWeekday(start)];
    if (interval === 1 && weekdays.join() === MON_TO_FRI.join()) return { ...state, freq: 'weekdays', weekdays };
    return { ...state, freq: interval === 2 ? 'fortnightly' : 'weekly', weekdays };
  }
  if (o.freq === RRule.MONTHLY && interval === 1 && !days.length && dayMatches && !months.length) return { ...state, freq: 'monthly' };
  if (o.freq === RRule.YEARLY && interval === 1 && !days.length && dayMatches && monthMatches) return { ...state, freq: 'yearly' };
  return custom;
}

/** "Every week on Tuesday and Thursday until 20 March 2027". Empty string for one-off events. */
export function describeRRule(rrule: string | null, start: Date): string {
  if (!rrule) return '';
  let o: Partial<Options>;
  try {
    o = RRule.parseString(rrule);
  } catch {
    return 'Repeats';
  }
  const interval = o.interval ?? 1;
  const days = weekdayList(o.byweekday);
  const monthDays = numList(o.bymonthday);
  const months = numList(o.bymonth);
  const exotic = numList(o.bysetpos).length || numList(o.byyearday).length || numList(o.byweekno).length;
  let text: string | null = null;

  if (!exotic) {
    if (o.freq === RRule.DAILY && !days.length) {
      text = interval === 1 ? 'Every day' : `Every ${interval} days`;
    } else if (o.freq === RRule.WEEKLY && days.every((d) => !d.n)) {
      const list = days.length ? [...new Set(days.map((d) => d.weekday))].sort((a, b) => a - b) : [rruleWeekday(start)];
      if (interval === 1 && list.length === 7) text = 'Every day';
      else if (interval === 1 && list.length === 5 && list.every((n) => n < 5)) text = 'Every weekday';
      else text = `${interval === 1 ? 'Every week' : `Every ${interval} weeks`} on ${joinList(list.map((n) => WEEKDAY_NAMES[n]))}`;
    } else if (o.freq === RRule.MONTHLY && !months.length) {
      const every = interval === 1 ? 'Every month' : `Every ${interval} months`;
      if (days.length === 1 && days[0].n && ORDINAL_WORDS[String(days[0].n)] && !monthDays.length) {
        text = `${every} on the ${ORDINAL_WORDS[String(days[0].n)]} ${WEEKDAY_NAMES[days[0].weekday]}`;
      } else if (!days.length && monthDays.length <= 1) {
        const day = monthDays[0] ?? start.getDate();
        text = day === -1 ? `${every} on the last day` : `${every} on the ${ordinal(day)}`;
      }
    } else if (o.freq === RRule.YEARLY && !days.length && monthDays.length <= 1 && months.length <= 1) {
      const when = new Date(2024, (months[0] ?? start.getMonth() + 1) - 1, monthDays[0] ?? start.getDate());
      text = `${interval === 1 ? 'Every year' : `Every ${interval} years`} on ${format(when, 'd MMMM')}`;
    }
  }

  if (!text) {
    // Something unusual (often from an imported calendar): let rrule put it into words.
    try {
      const { until: _until, count: _count, ...rest } = o;
      const words = new RRule(rest).toText();
      text = words.charAt(0).toUpperCase() + words.slice(1);
    } catch {
      text = 'Repeats';
    }
  }
  if (o.until) text += ` until ${format(fromFloating(o.until), 'd MMMM yyyy')}`;
  else if (o.count) text += o.count === 1 ? ', once' : `, ${o.count} times`;
  return text;
}

/**
 * Expand an event into the occurrences that overlap [from, to] (IsoDates, inclusive).
 * Only used to paint optimistic updates; the server's answer replaces it moments later.
 */
export function expandEvent(ev: CalendarEvent, from: string, to: string): EventOccurrence[] {
  const rangeStart = parseDay(from);
  const rangeEnd = addDays(parseDay(to), 1);
  const s0 = ev.allDay ? parseDay(ev.start) : new Date(ev.start);
  const e0 = ev.allDay ? parseDay(ev.end) : new Date(ev.end);
  if (Number.isNaN(s0.getTime()) || Number.isNaN(e0.getTime())) return [];
  const extraDays = ev.allDay ? Math.max(0, differenceInCalendarDays(e0, s0)) : 0;
  const durationMs = ev.allDay ? (extraDays + 1) * 86_400_000 : Math.max(0, e0.getTime() - s0.getTime());

  const make = (s: Date): EventOccurrence => {
    const occurrenceStart = ev.allDay ? dayKey(s) : s.toISOString();
    const occurrenceEnd = ev.allDay ? dayKey(addDays(s, extraDays)) : new Date(s.getTime() + durationMs).toISOString();
    return { ...ev, occurrenceId: `${ev.id}:${occurrenceStart}`, occurrenceStart, occurrenceEnd, isRecurring: Boolean(ev.rrule) };
  };
  const overlaps = (s: Date) => s < rangeEnd && s.getTime() + Math.max(durationMs, 1) > rangeStart.getTime();

  if (!ev.rrule) return overlaps(s0) ? [make(s0)] : [];

  let starts: Date[];
  try {
    const rule = new RRule({ ...RRule.parseString(ev.rrule), dtstart: toFloating(s0) });
    starts = datesBetween(rule, toFloating(new Date(rangeStart.getTime() - durationMs)), toFloating(rangeEnd)).map(fromFloating);
  } catch {
    return overlaps(s0) ? [make(s0)] : [];
  }
  const excluded = new Set(ev.exdates.map((x) => (ev.allDay ? x.slice(0, 10) : String(parseISO(x).getTime()))));
  return starts
    .filter(overlaps)
    .filter((s) => !excluded.has(ev.allDay ? dayKey(s) : String(s.getTime())))
    .slice(0, 400)
    .map(make);
}
