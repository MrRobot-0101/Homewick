/** Date helpers and the client-side occurrence model for the calendar feature. */
import {
  addDays,
  addMonths,
  addWeeks,
  differenceInCalendarDays,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameMonth,
  isValid,
  parseISO,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import { labelInName, type EventOccurrence } from '@homewick/shared';

/** Which part of a repeating series a change applies to. */
export type Scope = 'all' | 'one' | 'following';

export type CalView = 'month' | 'week' | 'agenda';
export type WeekStart = 0 | 1;
export type TimeFormatter = (d: Date | string) => string;

/** How far ahead the agenda looks. */
export const AGENDA_DAYS = 60;
/** Days shown by the phone-sized week view. */
export const COMPACT_WEEK_DAYS = 3;
const DAY_MS = 86_400_000;

export const isView = (v: string | null | undefined): v is CalView => v === 'month' || v === 'week' || v === 'agenda';

/** IsoDate ("2026-12-06") for a local Date. */
export const dayKey = (d: Date): string => format(d, 'yyyy-MM-dd');
/** Local midnight for an IsoDate. */
export const parseDay = (s: string): Date => parseISO(s.slice(0, 10));
export const isDayString = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && isValid(parseISO(s));
export const isTimeString = (s: unknown): s is string => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

/** Combine a day and "HH:mm" into a local Date. */
export const atTime = (day: string, time: string): Date => new Date(`${day}T${time}:00`);
export const timeKey = (d: Date): string => format(d, 'HH:mm');
export const minutesOfDay = (d: Date): number => d.getHours() * 60 + d.getMinutes();

/* ───────── Visible ranges ───────── */

export interface ViewRange {
  /** First visible day (local midnight). */
  start: Date;
  /** Last visible day (local midnight), inclusive. */
  end: Date;
  days: Date[];
}

export function viewRange(view: CalView, anchor: Date, weekStartsOn: WeekStart, compact: boolean): ViewRange {
  let start: Date;
  let end: Date;
  if (view === 'month') {
    start = startOfWeek(startOfMonth(anchor), { weekStartsOn });
    end = startOfDay(endOfWeek(endOfMonth(anchor), { weekStartsOn }));
  } else if (view === 'week') {
    start = compact ? startOfDay(anchor) : startOfWeek(anchor, { weekStartsOn });
    end = addDays(start, (compact ? COMPACT_WEEK_DAYS : 7) - 1);
  } else {
    start = startOfDay(anchor);
    end = addDays(start, AGENDA_DAYS - 1);
  }
  return { start, end, days: eachDayOfInterval({ start, end }) };
}

/** The anchor date one period before/after. */
export function shiftAnchor(view: CalView, anchor: Date, dir: 1 | -1, compact: boolean): Date {
  if (view === 'month') return addMonths(anchor, dir);
  if (view === 'week') return compact ? addDays(anchor, COMPACT_WEEK_DAYS * dir) : addWeeks(anchor, dir);
  return addDays(anchor, 28 * dir);
}

/** "7 – 13 Dec", "28 Nov – 4 Dec", "28 Dec – 3 Jan 2027" (the year only appears, once, when the range does not end this year). */
export function rangeTitle(start: Date, end: Date, today: Date): string {
  const tailYear = end.getFullYear() === today.getFullYear() ? '' : ` ${end.getFullYear()}`;
  if (isSameMonth(start, end)) return `${format(start, 'd')} – ${format(end, 'd MMM')}${tailYear}`;
  return `${format(start, 'd MMM')} – ${format(end, 'd MMM')}${tailYear}`;
}

/** The page heading for the visible period. `narrow` picks wording that fits beside the header buttons on a small phone. */
export function periodTitle(view: CalView, anchor: Date, range: ViewRange, today: Date, narrow = false): string {
  const thisYear = anchor.getFullYear() === today.getFullYear();
  if (view === 'month') return format(anchor, narrow ? (thisYear ? 'MMMM' : 'MMM yyyy') : 'MMMM yyyy');
  if (view === 'agenda') {
    if (dayKey(anchor) === dayKey(today)) return 'Coming up';
    return `From ${format(anchor, thisYear ? (narrow ? 'd MMM' : 'd MMMM') : 'd MMM yyyy')}`;
  }
  return rangeTitle(range.start, range.end, today);
}

/** A stable id for the visible period (used to key animations and queries). */
export const periodKey = (view: CalView, range: ViewRange): string => `${view}:${dayKey(range.start)}:${dayKey(range.end)}`;

/* ───────── Occurrences ───────── */

/** An occurrence enriched with local dates and display info. */
export interface Occ extends EventOccurrence {
  /** Local start instant (midnight of the first day for all-day events). */
  s: Date;
  /** Local end instant (midnight after the last day for all-day events). */
  e: Date;
  /** First and last calendar day this occurrence is shown on (inclusive). */
  startDay: string;
  endDay: string;
  /** True for all-day events and timed events lasting 24 hours or more: drawn as a bar across days. */
  banner: boolean;
  color: string;
}

export function toOcc(o: EventOccurrence, color: string): Occ {
  let s: Date;
  let e: Date;
  let startDay: string;
  let endDay: string;
  let banner = true;
  if (o.allDay) {
    s = parseDay(o.occurrenceStart);
    let last = parseDay(o.occurrenceEnd || o.occurrenceStart);
    if (!isValid(last) || last < s) last = s;
    e = addDays(last, 1);
    startDay = dayKey(s);
    endDay = dayKey(last);
  } else {
    s = new Date(o.occurrenceStart);
    e = new Date(o.occurrenceEnd);
    if (!isValid(e) || e < s) e = s;
    startDay = dayKey(s);
    banner = e.getTime() - s.getTime() >= DAY_MS;
    // An event that ends exactly at midnight does not spill into the next day.
    const lastInstant = e > s && minutesOfDay(e) === 0 && e.getSeconds() === 0 ? new Date(e.getTime() - 1) : e;
    endDay = banner ? dayKey(lastInstant) : startDay;
  }
  return { ...o, s, e, startDay, endDay, banner, color };
}

export function compareOcc(a: Occ, b: Occ): number {
  if (a.banner !== b.banner) return a.banner ? -1 : 1;
  return a.s.getTime() - b.s.getTime() || a.e.getTime() - b.e.getTime() || a.title.localeCompare(b.title);
}

/** Group occurrences under every visible day they are shown on. */
export function bucketByDay(occs: Occ[], range: ViewRange): Map<string, Occ[]> {
  const first = dayKey(range.start);
  const last = dayKey(range.end);
  const map = new Map<string, Occ[]>();
  for (const o of occs) {
    if (o.endDay < first || o.startDay > last) continue;
    let d = parseDay(o.startDay < first ? first : o.startDay);
    const stop = o.endDay > last ? last : o.endDay;
    for (let k = dayKey(d); k <= stop; d = addDays(d, 1), k = dayKey(d)) {
      const list = map.get(k);
      if (list) list.push(o);
      else map.set(k, [o]);
    }
  }
  for (const list of map.values()) list.sort(compareOcc);
  return map;
}

/** How many calendar days an occurrence covers. */
export const spanDays = (o: Occ): number => differenceInCalendarDays(parseDay(o.endDay), parseDay(o.startDay)) + 1;

/* ───────── Wording ───────── */

/** "3 pm" for whole hours in 12-hour mode; unchanged otherwise. */
export function shortTime(fmt: TimeFormatter, d: Date): string {
  return fmt(d).replace(/:00(?=\s?[ap]m)/i, '').trim();
}

export function relativeDay(day: string, todayKey: string): string | null {
  const diff = differenceInCalendarDays(parseDay(day), parseDay(todayKey));
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return null;
}

/** "Tuesday 8 December" (+ year when it is not this year). */
export function longDay(d: Date, today: Date): string {
  return format(d, d.getFullYear() === today.getFullYear() ? 'EEEE d MMMM' : 'EEEE d MMMM yyyy');
}

export interface WhenText {
  /** "Tuesday 8 December" or "Sat 19 – Tue 22 December". */
  date: string;
  /** "15:00 – 16:00", "All day", "All day · 4 days"; null when the date line already carries the times. */
  time: string | null;
}

export function describeWhen(o: Occ, fmt: TimeFormatter, today: Date): WhenText {
  const first = parseDay(o.startDay);
  const thisYear = today.getFullYear();
  const yr = (d: Date) => (d.getFullYear() === thisYear ? '' : ` ${d.getFullYear()}`);
  if (o.allDay) {
    const last = parseDay(o.endDay);
    if (o.startDay === o.endDay) return { date: longDay(first, today), time: 'All day' };
    const days = spanDays(o);
    const date = isSameMonth(first, last)
      ? `${format(first, 'EEE d')} – ${format(last, 'EEE d MMMM')}${yr(last)}`
      : `${format(first, 'EEE d MMM')}${first.getFullYear() === last.getFullYear() ? '' : yr(first)} – ${format(last, 'EEE d MMM')}${yr(last)}`;
    return { date, time: `All day · ${days} days` };
  }
  const sameDay = dayKey(o.s) === dayKey(o.e) || (!o.banner && o.e.getTime() - o.s.getTime() <= DAY_MS && minutesOfDay(o.e) === 0 && dayKey(addDays(o.s, 1)) === dayKey(o.e));
  if (sameDay) {
    const time = o.e.getTime() === o.s.getTime() ? fmt(o.s) : `${fmt(o.s)} – ${fmt(o.e)}`;
    return { date: longDay(first, today), time };
  }
  return {
    date: `${format(o.s, 'EEE d MMM')}${yr(o.s)}, ${fmt(o.s)} – ${format(o.e, 'EEE d MMM')}${yr(o.e)}, ${fmt(o.e)}`,
    time: null,
  };
}

/** The time column for an occurrence as listed under one particular day. */
export function dayTimeLabel(o: Occ, day: string, fmt: TimeFormatter): { main: string; sub: string | null } {
  if (o.allDay) {
    const total = spanDays(o);
    if (total === 1) return { main: 'All day', sub: null };
    const n = differenceInCalendarDays(parseDay(day), parseDay(o.startDay)) + 1;
    return { main: 'All day', sub: `Day ${n} of ${total}` };
  }
  if (o.banner) {
    if (day === o.startDay) return { main: shortTime(fmt, o.s), sub: 'starts' };
    if (day === o.endDay) return { main: shortTime(fmt, o.e), sub: 'ends' };
    return { main: 'All day', sub: null };
  }
  const zero = o.e.getTime() === o.s.getTime();
  return { main: shortTime(fmt, o.s), sub: zero ? null : shortTime(fmt, o.e) };
}

/**
 * Screen-reader name of an occurrence. It starts with the text the control shows (`visible`, in order;
 * the title by default), so speech control can find it by what is on screen, then adds the date, the
 * times and the place.
 */
export function occAriaLabel(o: Occ, fmt: TimeFormatter, today: Date, visible?: (string | null | undefined | false)[]): string {
  const w = describeWhen(o, fmt, today);
  const place = o.location && !visible?.includes(o.location) ? `at ${o.location}` : null;
  return labelInName(visible ?? [o.title || 'Untitled event'], o.title, w.date, w.time, place);
}

export function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
