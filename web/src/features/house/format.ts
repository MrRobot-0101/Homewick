import { useEffect, useState } from 'react';
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { HouseItemCategory, HouseMeterKind, HousePaymentMethod, HouseProjectStatus, HouseQuoteJob, HouseUtilityKind, IsoDate, MoveKind, MoveStage } from '@homewick/shared';
import { parseTypedNumber } from '../../lib/typedNumber';

export const iso = (d: Date): IsoDate => format(d, 'yyyy-MM-dd');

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
export function money(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const whole = Number.isInteger(rounded);
  const text = Math.abs(rounded).toLocaleString('en-GB', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
  return `${rounded < 0 ? '−' : ''}£${text}`;
}
/** Whole pounds, for big figures and estimates: "£197,950". */
export const pounds = (amount: number): string => `${amount < 0 ? '−' : ''}£${Math.round(Math.abs(amount)).toLocaleString('en-GB')}`;

/** "7 Dec 2026". */
export const shortDate = (date: IsoDate): string => format(parseISO(date), 'd MMM yyyy');
/** "Mon 7 December 2026". */
export const longDate = (date: IsoDate): string => format(parseISO(date), 'EEE d MMMM yyyy');
/** "Dec 2026". */
export const shortMonth = (date: IsoDate): string => format(parseISO(date), 'MMM yyyy');
/** "December 2026". */
export const monthYear = (date: IsoDate): string => format(parseISO(date), 'MMMM yyyy');

/** Whole days from today to a date (negative once it has passed). */
export const daysUntil = (date: IsoDate): number => differenceInCalendarDays(parseISO(date), new Date());

/** "today", "tomorrow", "in 23 days", "in 5 weeks", "in 3 months", "5 days ago". */
export function inDays(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  const n = Math.abs(days);
  const text = n < 14 ? `${n} days` : n < 70 ? `${Math.round(n / 7)} weeks` : n < 730 ? `${Math.round(n / 30.4)} months` : `${Math.round(n / 365)} years`;
  return days < 0 ? `${text} ago` : `in ${text}`;
}

/** "2 years 5 months" / "7 months" / "3 weeks" / "12 days" — how long is left. */
export function timeLeft(days: number): string {
  const n = Math.max(0, days);
  if (n < 14) return n === 1 ? '1 day' : `${n} days`;
  if (n < 70) return `${Math.round(n / 7)} weeks`;
  const months = Math.round(n / 30.44);
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const y = years === 1 ? '1 year' : `${years} years`;
  const m = rest === 1 ? '1 month' : `${rest} months`;
  return years === 0 ? m : rest === 0 ? y : `${y} ${m}`;
}

/** 300 → "25 years"; 289 → "24 years 1 month". */
export function monthsText(months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const y = years === 1 ? '1 year' : `${years} years`;
  const m = rest === 1 ? '1 month' : `${rest} months`;
  return years === 0 ? m : rest === 0 ? y : `${y} ${m}`;
}

/** "Every month" / "Every 3 months" / "Every year" / "Every 10 years" / "One-off". */
export function intervalText(months: number | null): string {
  if (months === null) return 'One-off';
  if (months === 1) return 'Every month';
  if (months === 12) return 'Every year';
  if (months % 12 === 0) return `Every ${months / 12} years`;
  return `Every ${months} months`;
}

/** A number as people write it: up to 2 decimals, thousands separated. */
export const num = (n: number, digits = 2): string => n.toLocaleString('en-GB', { maximumFractionDigits: digits });

/* ───────── Form helpers ───────── */

/** '' → null; "1,250.50" → 1250.5; "12,50" → 12.5; anything else that is not a number → undefined (a typing mistake). */
export function toNumber(text: string): number | null | undefined {
  const n = parseTypedNumber(text);
  if (n === null) return null;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}
export const fromNumber = (n: number | null | undefined): string => (n === null || n === undefined ? '' : String(n));
export const orNull = (text: string): string | null => (text.trim() === '' ? null : text.trim());

/** A phone number as a tel: link target. */
export const telHref = (phone: string): string => `tel:${phone.replace(/[^\d+]/g, '')}`;
/** A typed web address as something a link can open. */
export const webHref = (site: string): string => (/^https?:\/\//i.test(site) ? site : `https://${site}`);

/* ───────── Labels ───────── */

export const ITEM_CATEGORIES: { value: HouseItemCategory; label: string; icon: string }[] = [
  { value: 'appliance', label: 'Appliance', icon: '🧺' },
  { value: 'electronics', label: 'Electronics', icon: '📺' },
  { value: 'furniture', label: 'Furniture', icon: '🛋️' },
  { value: 'tool', label: 'Tool', icon: '🧰' },
  { value: 'valuables', label: 'Valuables', icon: '💍' },
  { value: 'other', label: 'Other', icon: '📦' },
];
export const categoryMeta = (c: HouseItemCategory) => ITEM_CATEGORIES.find((x) => x.value === c) ?? ITEM_CATEGORIES[5];

/**
 * `subject` is the real-world bill in the words the cost registry uses (CostItem.subject), the same
 * as the server reports; it lets the form spot a bill that another area already counts.
 */
export const UTILITY_KINDS: { value: HouseUtilityKind; label: string; icon: string; hint: string; subject: string | null }[] = [
  { value: 'energy', label: 'Gas and electricity', icon: '⚡', hint: 'Both from one supplier', subject: 'energy' },
  { value: 'electricity', label: 'Electricity', icon: '💡', hint: '', subject: 'energy' },
  { value: 'gas', label: 'Gas', icon: '🔥', hint: '', subject: 'energy' },
  { value: 'water', label: 'Water', icon: '🚰', hint: '', subject: 'water' },
  { value: 'broadband', label: 'Broadband', icon: '🌐', hint: '', subject: 'broadband' },
  { value: 'council-tax', label: 'Council tax', icon: '🏛️', hint: '', subject: 'council-tax' },
  { value: 'tv-licence', label: 'TV licence', icon: '📺', hint: '', subject: 'tv-licence' },
  { value: 'home-insurance', label: 'Home insurance', icon: '🛡️', hint: 'Buildings and contents', subject: 'home-insurance' },
  { value: 'phone', label: 'Phone', icon: '📞', hint: '', subject: 'mobile' },
  { value: 'other', label: 'Something else', icon: '🧾', hint: '', subject: null },
];
export const utilityMeta = (k: HouseUtilityKind) => UTILITY_KINDS.find((x) => x.value === k) ?? UTILITY_KINDS[9];

export const PAYMENT_METHODS: { value: HousePaymentMethod; label: string }[] = [
  { value: 'direct-debit', label: 'Direct Debit' },
  { value: 'card', label: 'Card' },
  { value: 'standing-order', label: 'Standing order' },
  { value: 'on-bill', label: 'When the bill comes' },
  { value: 'prepay', label: 'Pay as you go' },
  { value: 'other', label: 'Another way' },
];

export const METER_KINDS: { value: HouseMeterKind; label: string; icon: string; numberLabel: string; unit: string }[] = [
  { value: 'electricity', label: 'Electricity', icon: '💡', numberLabel: 'MPAN (supply number)', unit: 'kWh' },
  { value: 'gas', label: 'Gas', icon: '🔥', numberLabel: 'MPRN (supply number)', unit: 'm³' },
  { value: 'water', label: 'Water', icon: '🚰', numberLabel: 'Supply number', unit: 'm³' },
];
export const meterMeta = (k: HouseMeterKind) => METER_KINDS.find((x) => x.value === k) ?? METER_KINDS[0];

export const PROJECT_STATUSES: { value: HouseProjectStatus; label: string; tone: 'quiet' | 'info' | 'warning' | 'accent' | 'good' }[] = [
  { value: 'idea', label: 'Idea', tone: 'quiet' },
  { value: 'planning', label: 'Planning', tone: 'info' },
  { value: 'quoted', label: 'Quoted', tone: 'warning' },
  { value: 'in-progress', label: 'In progress', tone: 'accent' },
  { value: 'done', label: 'Done', tone: 'good' },
];
export const statusMeta = (s: HouseProjectStatus) => PROJECT_STATUSES.find((x) => x.value === s) ?? PROJECT_STATUSES[0];

export const TRADES = ['Plumber', 'Electrician', 'Gas engineer', 'Roofer', 'Builder', 'Decorator', 'Locksmith', 'Gardener', 'Carpenter', 'Plasterer', 'Window cleaner', 'Chimney sweep', 'Handyperson', 'Tiler', 'Pest control'];

/**
 * Does an emergency line's label sound like something only the grown-ups should see ("Alarm code",
 * "Key safe", "Wi-Fi password")? A new line like that starts hidden from children and the wall
 * display. The same rule as the server's (house/contacts.ts), which applies it when none is given.
 */
export function looksPrivate(label: string): boolean {
  const rest = label.replace(/\b(smoke|fire|heat|carbon(\s+monoxide)?|co)\s+(alarms?|detectors?|panels?)\b/gi, ' ');
  return /\b(alarms?|codes?|keys?|key\s?safes?|key\s?box(es)?|lock\s?box(es)?|safes?|passwords?|passcodes?|pins?|combinations?)\b/i.test(rest);
}

/* ───────── Moving house ───────── */

/** The jobs worth comparing quotes for. `name` is what the comparison is called when it is started. */
export const QUOTE_JOBS: { value: HouseQuoteJob; label: string; name: string; icon: string; regular: boolean }[] = [
  { value: 'removals', label: 'Removals', name: 'Removals', icon: '🚚', regular: false },
  { value: 'conveyancing', label: 'Solicitor or conveyancer', name: 'Conveyancing', icon: '⚖️', regular: false },
  { value: 'survey', label: 'Survey', name: 'Survey', icon: '🔍', regular: false },
  { value: 'broadband', label: 'Broadband', name: 'Broadband for the new home', icon: '🌐', regular: true },
  { value: 'insurance', label: 'Home insurance', name: 'Home insurance', icon: '🛡️', regular: true },
  { value: 'energy', label: 'Energy', name: 'Energy for the new home', icon: '💡', regular: true },
  { value: 'custom', label: 'Something else', name: '', icon: '🧾', regular: false },
];
export const quoteJobMeta = (j: HouseQuoteJob) => QUOTE_JOBS.find((x) => x.value === j) ?? QUOTE_JOBS[6];

export const stageTitle = (stage: MoveStage, kind: MoveKind): string =>
  ({ legal: kind === 'renting' ? 'Securing the new home' : 'Offer to exchange', ready: 'Getting ready', day: 'Moving day', after: 'The first fortnight' })[stage];

/** "£25 a month" / "£330 a year". */
export const perPeriod = (amount: number, period: 'month' | 'year'): string => `${money(amount)} a ${period}`;
/** 24 → "24 months"; 12 → "1 year"; 36 → "3 years". */
export const termText = (months: number): string => (months % 12 === 0 ? (months === 12 ? '1 year' : `${months / 12} years`) : months === 1 ? '1 month' : `${months} months`);

