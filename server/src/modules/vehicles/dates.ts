/** Small calendar helpers for the vehicles module. Dates are IsoDate strings ("2026-12-07"); all arithmetic is pure. */
import type { IsoDate } from '@homewick/shared';

const DAY_MS = 86_400_000;
const ms = (date: IsoDate): number => Date.parse(`${date}T00:00:00Z`);

/** A real calendar date in YYYY-MM-DD form (rejects 2026-02-30). */
export function isRealDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const t = ms(value);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value;
}

export const isClockTime = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export const daysBetween = (from: IsoDate, to: IsoDate): number => Math.round((ms(to) - ms(from)) / DAY_MS);

export const dayOfMonth = (date: IsoDate): number => Number(date.slice(8, 10));

const daysInMonth = (year: number, month1: number): number => new Date(Date.UTC(year, month1, 0)).getUTCDate();

/** The given day in a month, pulled back to the month's last day when it is too short (31 → 28 Feb). */
export function dayInMonth(year: number, month1: number, day: number): IsoDate {
  const d = Math.min(Math.max(1, day), daysInMonth(year, month1));
  return `${String(year).padStart(4, '0')}-${String(month1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Add calendar months, keeping the day of the month where the month is long enough (31 Jan + 1 → 28 Feb). `anchorDay` keeps a 31st a 31st across short months. */
export function addMonths(date: IsoDate, months: number, anchorDay = dayOfMonth(date)): IsoDate {
  const [y, m] = date.split('-').map(Number);
  const total = y * 12 + (m - 1) + months;
  return dayInMonth(Math.floor(total / 12), (((total % 12) + 12) % 12) + 1, anchorDay);
}

/** "2026-12" */
export const monthOf = (date: IsoDate): string => date.slice(0, 7);
/** First day of a "YYYY-MM" month. */
export const monthStart = (month: string): IsoDate => `${month}-01`;
/** The month after a "YYYY-MM" month. */
export const nextMonth = (month: string): string => monthOf(addMonths(monthStart(month), 1));

/** Calendar months from one date to another, rounded up (at least 0). */
export function monthsUntil(from: IsoDate, to: IsoDate): number {
  if (to <= from) return 0;
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  const whole = (ty - fy) * 12 + (tm - fm);
  return Math.max(1, dayOfMonth(to) > dayOfMonth(from) ? whole + 1 : whole);
}

export const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
export const round1 = (n: number): number => Math.round(n * 10) / 10;
