import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { CostFrequency, IsoDate } from '@hearth/shared';

export const iso = (d: Date): IsoDate => format(d, 'yyyy-MM-dd');
export const todayIso = (): IsoDate => iso(new Date());
export const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parseISO(value).getTime());

/** "£412" / "£9.99" — pence only when there are some. A minus sign for negatives. */
export function gbp(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const whole = Number.isInteger(rounded);
  const text = Math.abs(rounded).toLocaleString('en-GB', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
  return `${rounded < 0 ? '−' : ''}£${text}`;
}
/** Whole pounds, for headline figures: "£1,843". */
export const gbp0 = (amount: number): string => `${Math.round(amount) < 0 ? '−' : ''}£${Math.abs(Math.round(amount)).toLocaleString('en-GB')}`;
/** Compact, for chart axes: "£1.2k". */
export const gbpShort = (amount: number): string => (Math.abs(amount) >= 1000 ? `£${(amount / 1000).toFixed(amount % 1000 === 0 ? 0 : 1)}k` : `£${Math.round(amount)}`);

/** Parse a typed amount ("412.50", "£412", "1,234") — null when empty, NaN when it is not a number. */
export function parseAmount(raw: string): number | null {
  const cleaned = raw.replace(/[£,\s]/g, '');
  if (cleaned === '') return null;
  return /^-?\d*\.?\d+$/.test(cleaned) ? Number(cleaned) : Number.NaN;
}

export const FREQUENCIES: { value: CostFrequency; label: string; each: string }[] = [
  { value: 'weekly', label: 'Every week', each: 'a week' },
  { value: 'fortnightly', label: 'Every fortnight', each: 'a fortnight' },
  { value: 'four-weekly', label: 'Every four weeks', each: 'every four weeks' },
  { value: 'monthly', label: 'Every month', each: 'a month' },
  { value: 'quarterly', label: 'Every three months', each: 'a quarter' },
  { value: 'yearly', label: 'Every year', each: 'a year' },
  { value: 'one-off', label: 'Just once', each: 'once' },
];
export const frequencyEach = (f: CostFrequency): string => FREQUENCIES.find((x) => x.value === f)?.each ?? f;
/** "£35 a month", "£480 a year", "£800 once". */
export const priceEach = (amount: number, f: CostFrequency): string => `${gbp(amount)} ${frequencyEach(f)}`;
export const isMonthBased = (f: CostFrequency): boolean => f === 'monthly' || f === 'quarterly' || f === 'yearly';

/** "Fri 11 Dec" (with the year when it is not this one). */
export function dayLabel(date: IsoDate): string {
  if (!isDate(date)) return date;
  const d = parseISO(date);
  return format(d, d.getFullYear() === new Date().getFullYear() ? 'EEE d MMM' : 'EEE d MMM yyyy');
}
/** "11 December" (with the year when it is not this one). */
export function longDate(date: IsoDate): string {
  if (!isDate(date)) return date;
  const d = parseISO(date);
  return format(d, d.getFullYear() === new Date().getFullYear() ? 'd MMMM' : 'd MMMM yyyy');
}
/** "December 2026" from "2026-12". */
export const monthLabel = (month: string): string => format(parseISO(`${month}-01`), 'MMMM yyyy');
export const monthShort = (month: string): string => format(parseISO(`${month}-01`), 'MMM');

export const daysUntil = (date: IsoDate): number => differenceInCalendarDays(parseISO(date), parseISO(todayIso()));
/** "today", "tomorrow", "in 23 days", "in about 3 months", "5 days ago". */
export function dueLabel(date: IsoDate): string {
  const days = daysUntil(date);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  if (days < 0) return -days <= 60 ? `${-days} days ago` : `about ${Math.round(-days / 30.4)} months ago`;
  if (days <= 60) return `in ${days} days`;
  if (days < 350) return `in about ${Math.round(days / 30.4)} months`;
  const years = Math.round(days / 365);
  return years <= 1 ? 'in about a year' : `in about ${years} years`;
}

export const ordinal = (n: number): string => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
};

/** The `ref` of a cost as it appears in a link. */
export const costPath = (ref: string): string => `/money/costs/${encodeURIComponent(ref)}`;
