/**
 * Pure date maths for occasions: when something next happens, how old someone turns,
 * and the handful of occasions that move every year. No clock, no database.
 */
import type { IsoDate, OccasionDateRule } from '@hearth/shared';
import { addDays, weekday } from '../../core/util.js';

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
export const iso = (y: number, m: number, d: number): IsoDate => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
export const yearOf = (date: IsoDate): number => Number(date.slice(0, 4));

export const isLeapYear = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** A real calendar day written YYYY-MM-DD (so not 2026-02-30). */
export function isRealDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y < 1 || m < 1 || m > 12 || d < 1) return false;
  const days = [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return d <= days[m - 1];
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export const daysBetween = (from: IsoDate, to: IsoDate): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Easter Sunday (Gregorian), by the anonymous "Meeus/Jones/Butcher" method. */
export function easterSunday(year: number): IsoDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(year, month, day);
}

/** The n-th (1-based) given weekday (0 = Sunday) of a month. */
export function nthWeekday(year: number, month: number, dayOfWeek: number, n: number): IsoDate {
  const first = iso(year, month, 1);
  const offset = (dayOfWeek - weekday(first) + 7) % 7;
  return addDays(first, offset + (n - 1) * 7);
}

/**
 * The day an occasion falls on in a given year. For `fixed`, the day and month of `anchor`
 * (29 February is kept on the 28th outside leap years, as the calendar does for birthdays).
 */
export function dateInYear(rule: OccasionDateRule, anchor: IsoDate, year: number): IsoDate {
  switch (rule) {
    case 'easter':
      return easterSunday(year);
    case 'mothers-day-uk':
      return addDays(easterSunday(year), -21);
    case 'fathers-day':
      return nthWeekday(year, 6, 0, 3);
    default: {
      const monthDay = anchor.slice(5);
      return `${pad(year, 4)}-${monthDay === '02-29' && !isLeapYear(year) ? '02-28' : monthDay}`;
    }
  }
}

/** The next time a yearly occasion happens, today included. Never before `anchor` itself for fixed dates with a known year. */
export function nextYearly(rule: OccasionDateRule, anchor: IsoDate, today: IsoDate, notBefore?: IsoDate): IsoDate {
  const floor = notBefore && notBefore > today ? notBefore : today;
  let year = yearOf(floor);
  for (let i = 0; i < 3; i++, year++) {
    const day = dateInYear(rule, anchor, year);
    if (day >= floor) return day;
  }
  return dateInYear(rule, anchor, year);
}

/** Years between the original date and an occurrence (age turned, years married). Null when it is not a sensible number. */
export function yearsOn(anchor: IsoDate, occurrence: IsoDate): number | null {
  const n = yearOf(occurrence) - yearOf(anchor);
  return n >= 0 && n <= 130 ? n : null;
}

/** Reminder lead times: whole days 0–120, no repeats, longest first, at most eight. */
export function tidyReminders(days: number[]): number[] {
  return [...new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 120))].sort((a, b) => b - a).slice(0, 8);
}

/** "12 Dec" style short date for one-line details. */
export function shortDate(date: IsoDate): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${Number(date.slice(8))} ${months[Number(date.slice(5, 7)) - 1]}`;
}

/** "Sam's" / "Chris'" — the same rule the calendar uses for birthday titles. */
export const possessive = (name: string): string => (/s$/i.test(name) ? `${name}'` : `${name}'s`);
