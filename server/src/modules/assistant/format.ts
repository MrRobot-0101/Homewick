/**
 * Small date/text helpers for Ember. Everything a person (or the model) reads
 * is in household-local wall-clock time; UTC stays on the wire between modules.
 */
import type { IsoDate } from '@homewick/shared';
import { addDays, isIsoDate, localDate, localTime, weekday, zonedToUtc } from '../../core/util.js';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const dayOfMonth = (date: IsoDate): number => Number(date.slice(8, 10));
const monthIndex = (date: IsoDate): number => Number(date.slice(5, 7)) - 1;

export const weekdayName = (date: IsoDate): string => WEEKDAYS[weekday(date)];

/** "Sunday 6 December" */
export const longDate = (date: IsoDate): string => `${weekdayName(date)} ${dayOfMonth(date)} ${MONTHS[monthIndex(date)]}`;

/** "Sunday 6 December 2026" */
export const fullDate = (date: IsoDate): string => `${longDate(date)} ${date.slice(0, 4)}`;

/** "Sun 6 Dec" */
export const shortDate = (date: IsoDate): string =>
  `${weekdayName(date).slice(0, 3)} ${dayOfMonth(date)} ${MONTHS[monthIndex(date)].slice(0, 3)}`;

/** Whole days from `a` to `b` (positive when b is later). */
export function daysBetween(a: IsoDate, b: IsoDate): number {
  const ms = (d: IsoDate) => Date.UTC(Number(d.slice(0, 4)), monthIndex(d), dayOfMonth(d));
  return Math.round((ms(b) - ms(a)) / 86_400_000);
}

/** "today", "tomorrow", "Wednesday" (within the coming week) or "Wed 16 Dec". */
export function relativeDay(date: IsoDate, today: IsoDate): string {
  const diff = daysBetween(today, date);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff > 1 && diff < 7) return weekdayName(date);
  return shortDate(date);
}

/** "on Wednesday" / "today" / "on Wed 16 Dec" — reads naturally mid-sentence. */
export function onDay(date: IsoDate, today: IsoDate): string {
  const rel = relativeDay(date, today);
  return rel === 'today' || rel === 'tomorrow' ? rel : `on ${rel}`;
}

/** Format "HH:mm" for people: "15:00" (24h) or "3pm" / "3:30pm" (12h). */
export function fmtTime(hhmm: string, timeFormat: '12h' | '24h'): string {
  if (timeFormat === '24h') return hhmm;
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h < 12 ? 'am' : 'pm';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${hour}${suffix}` : `${hour}:${String(m).padStart(2, '0')}${suffix}`;
}

export const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Local "YYYY-MM-DDTHH:mm" for an instant — the format tools hand to the model. */
export function isoLocal(tz: string, instant: string | Date): string {
  const at = typeof instant === 'string' ? new Date(instant) : instant;
  return `${localDate(tz, at)}T${localTime(tz, at)}`;
}

export type ParsedWhen = { allDay: true; date: IsoDate } | { allDay: false; instant: Date; date: IsoDate };

const LOCAL_DATETIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
const ABSOLUTE_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

function isRealDate(date: string): boolean {
  if (!isIsoDate(date)) return false;
  return addDays(date, 0) === date;
}

/**
 * Parse a date/time the model supplied. Accepts a plain date (all-day), a
 * household-local "YYYY-MM-DDTHH:mm", or a full ISO instant with an offset.
 * Returns null when it is none of those.
 */
export function parseWhen(tz: string, raw: string): ParsedWhen | null {
  const value = raw.trim();
  if (isRealDate(value)) return { allDay: true, date: value };
  const local = LOCAL_DATETIME.exec(value);
  if (local) {
    const [, date, hh, mm] = local;
    if (!isRealDate(date) || Number(hh) > 23 || Number(mm) > 59) return null;
    return { allDay: false, instant: zonedToUtc(tz, date, `${hh}:${mm}`), date };
  }
  if (ABSOLUTE_DATETIME.test(value)) {
    const instant = new Date(value);
    if (Number.isNaN(instant.getTime())) return null;
    return { allDay: false, instant, date: localDate(tz, instant) };
  }
  return null;
}

/** Collapse whitespace and cap length — for titles, previews and anything echoed into prompts. */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** ["a", "b", "c"] → "a, b and c" */
export function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
