import { useEffect, useState } from 'react';
import { addMonths, differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { EnergyComparison, IsoDate, Renewal, RenewalHistoryEntry } from '@homewick/shared';
import { parseTypedNumber } from '../../lib/typedNumber';

export const iso = (d: Date): IsoDate => format(d, 'yyyy-MM-dd');
export const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parseISO(value).getTime());

/** Today's date, kept fresh across midnight and when the app comes back to the foreground. */
export function useToday(): IsoDate {
  const [today, setToday] = useState(() => iso(new Date()));
  useEffect(() => {
    const check = () => setToday(iso(new Date()));
    const timer = window.setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return today;
}

/** "£412" / "£9.99" — pence only when there are some. */
export function money(amount: number, currency = 'GBP'): string {
  const whole = Number.isInteger(Math.round(amount * 100) / 100);
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(amount);
  } catch {
    return `${amount.toFixed(whole ? 0 : 2)} ${currency}`;
  }
}

/** Whole pounds, for estimates: "£1,843". */
export const pounds = (amount: number): string => `£${Math.round(Math.abs(amount)).toLocaleString('en-GB')}`;

/** Pence with up to two decimals: "27.03p". */
export const pence = (value: number): string => `${Number(value.toFixed(2))}p`;

type Priced = Pick<Renewal, 'price' | 'pricePeriod' | 'currency' | 'repeatMonths'>;

/**
 * "£412 a year" / "£35 a month". Something that comes round less often than
 * yearly (a passport) or only once has a price per renewal, so no period.
 */
export function priceLine(r: Priced): string | null {
  if (r.price === null) return null;
  const amount = money(r.price, r.currency);
  if (r.pricePeriod === 'month') return `${amount} a month`;
  return r.repeatMonths !== null && r.repeatMonths <= 12 ? `${amount} a year` : amount;
}

/** What it costs over a year, or null when unknown or a one-off. */
export function yearlyCost(r: Priced): number | null {
  if (r.price === null || r.repeatMonths === null) return null;
  if (r.pricePeriod === 'month') return r.price * 12;
  return r.repeatMonths > 12 ? (r.price * 12) / r.repeatMonths : r.price;
}

/**
 * The tariff looks no worse, but there is nothing up to date to say so from: at most a price cap that is out of
 * date or has not started.
 */
export function cannotTell(c: Pick<EnergyComparison, 'verdict' | 'references'>): boolean {
  return c.verdict === 'stay' && c.references.every((r) => r.source === 'price-cap' && (r.stale || Boolean(r.startsOn)));
}

/** "today", "tomorrow", "in 23 days", "in about 3 months", "5 days ago". */
export function dueLabel(daysLeft: number): string {
  if (daysLeft === 0) return 'today';
  if (daysLeft === 1) return 'tomorrow';
  if (daysLeft === -1) return 'yesterday';
  if (daysLeft < 0) return -daysLeft <= 60 ? `${-daysLeft} days ago` : `about ${Math.round(-daysLeft / 30.4)} months ago`;
  if (daysLeft <= 60) return `in ${daysLeft} days`;
  if (daysLeft < 350) return `in about ${Math.round(daysLeft / 30.4)} months`;
  const years = Math.round(daysLeft / 365);
  return years <= 1 ? 'in about a year' : `in about ${years} years`;
}

/** "Wed 30 Dec 2026" */
export const dateLabel = (date: IsoDate): string => (isDate(date) ? format(parseISO(date), 'EEE d MMM yyyy') : date);
/** "30 December 2026" */
export const longDate = (date: IsoDate): string => (isDate(date) ? format(parseISO(date), 'd MMMM yyyy') : date);

/** "3 days", "1 week", "7 weeks", "6 months" — the lead time of a reminder. */
export function leadLabel(days: number): string {
  if (days >= 60 && days % 30 === 0) return `${days / 30} months`;
  if (days % 7 === 0) return days === 7 ? '1 week' : `${days / 7} weeks`;
  return days === 1 ? '1 day' : `${days} days`;
}

export function repeatLabel(months: number | null): string {
  if (months === null) return 'One-off';
  if (months === 1) return 'Every month';
  if (months === 12) return 'Every year';
  if (months % 12 === 0) return `Every ${months / 12} years`;
  return `Every ${months} months`;
}

/**
 * The next date a renewal would move to — the same rule the server applies:
 * calendar months on, and past today if it is long overdue. Null for a one-off.
 */
export function nextDateAfter(r: Pick<Renewal, 'renewalDate' | 'repeatMonths'>, today: IsoDate): IsoDate | null {
  if (r.repeatMonths === null || !isDate(r.renewalDate)) return null;
  const start = parseISO(r.renewalDate);
  let next = iso(addMonths(start, r.repeatMonths));
  for (let i = 2; i < 600 && next <= today; i++) next = iso(addMonths(start, r.repeatMonths * i));
  return next;
}

/** "last year" for something yearly, "last month" for monthly, otherwise "last time". */
export const sinceWord = (repeatMonths: number | null): string => (repeatMonths === 12 ? 'last year' : repeatMonths === 1 ? 'last month' : 'last time');

/** "£38 cheaper than last year" / "£12 more than last year" / "Same price as last year". */
export function savingLine(saving: number | null, currency = 'GBP', since = 'last time'): { text: string; tone: 'good' | 'bad' | 'same' } | null {
  if (saving === null) return null;
  if (saving > 0) return { text: `${money(saving, currency)} cheaper than ${since}`, tone: 'good' };
  if (saving < 0) return { text: `${money(-saving, currency)} more than ${since}`, tone: 'bad' };
  return { text: `Same price as ${since}`, tone: 'same' };
}

/** Short form for history rows: "£38 less" / "£12 more" / "No change". */
export function savingShort(entry: Pick<RenewalHistoryEntry, 'saving'>, currency = 'GBP'): { text: string; tone: 'good' | 'bad' | 'same' } | null {
  if (entry.saving === null) return null;
  if (entry.saving > 0) return { text: `${money(entry.saving, currency)} less`, tone: 'good' };
  if (entry.saving < 0) return { text: `${money(-entry.saving, currency)} more`, tone: 'bad' };
  return { text: 'No change', tone: 'same' };
}

export const daysSince = (date: IsoDate, today: IsoDate): number => differenceInCalendarDays(parseISO(today), parseISO(date));

/** Parse a typed number ("412.50", "£412", "1,234", "12,50" = 12.5, "24.5p") — null when empty, NaN when it is not a number. */
export function parseAmount(raw: string): number | null {
  const n = parseTypedNumber(raw.trim().replace(/p$/i, ''));
  return n !== null && n < 0 ? Number.NaN : n;
}
