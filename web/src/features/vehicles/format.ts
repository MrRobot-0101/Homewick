import { differenceInCalendarDays, format, formatDistanceToNowStrict, parseISO } from 'date-fns';
import type { IsoDate, VehicleFuel, VehicleKeyDate, VehicleKeyDateKind, VehicleSummary } from '@homewick/shared';
import { parseTypedNumber } from '../../lib/typedNumber';

export const iso = (d: Date): IsoDate => format(d, 'yyyy-MM-dd');
export const todayIso = (): IsoDate => iso(new Date());
export const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parseISO(value).getTime());

/** "£412" / "£9.99" — pence only when there are some. */
export function money(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const whole = Number.isInteger(rounded);
  return `${rounded < 0 ? '−' : ''}£${Math.abs(rounded).toLocaleString('en-GB', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}
/** Whole pounds, for estimates: "£1,843". */
export const pounds = (amount: number): string => `${amount < 0 ? '−' : ''}£${Math.round(Math.abs(amount)).toLocaleString('en-GB')}`;
/** Always with pence: "£2.10". */
export const pence2 = (amount: number): string =>
  `${amount < 0 ? '−' : ''}£${Math.abs(amount).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** A unit rate: "7p", "27.03p". */
export const rate = (pence: number): string => `${Number(pence.toFixed(2))}p`;
export const num = (n: number): string => Math.round(n).toLocaleString('en-GB');
export const miles = (n: number): string => `${num(n)} miles`;
/** Said after saving work whose mileage is below an earlier reading, or above a later one. */
export const NOT_LOGGED = 'The mileage did not fit the mileage log, so it was not added there. Check the Mileage tab.';

/** "14 Jun 2027" (the year is dropped for dates this year). */
export function dateLabel(date: IsoDate): string {
  const d = parseISO(date);
  return format(d, d.getFullYear() === new Date().getFullYear() ? 'EEE d MMM' : 'd MMM yyyy');
}
export const longDate = (date: IsoDate): string => format(parseISO(date), 'd MMMM yyyy');
/** "Nov 2026" from "2026-11". */
export const monthLabel = (month: string): string => format(parseISO(`${month}-01`), 'MMM yyyy');
export const monthShort = (month: string): string => format(parseISO(`${month}-01`), 'MMM');
export const daysFromToday = (date: IsoDate): number => differenceInCalendarDays(parseISO(date), new Date());

/** "today", "tomorrow", "in 23 days", "in about 3 months", "5 days ago". */
export function dueLabel(daysLeft: number): string {
  if (daysLeft === 0) return 'today';
  if (daysLeft === 1) return 'tomorrow';
  if (daysLeft === -1) return 'yesterday';
  if (daysLeft < 0) return -daysLeft <= 60 ? `${-daysLeft} days ago` : `about ${Math.round(-daysLeft / 30.4)} months ago`;
  if (daysLeft <= 60) return `in ${daysLeft} days`;
  if (daysLeft < 350) return `in about ${Math.round(daysLeft / 30.4)} months`;
  // Up to two years, months say more than "about a year" (and match "in 14 months" elsewhere).
  if (daysLeft < 730) {
    const months = Math.round(daysLeft / 30.4);
    return months === 12 ? 'in about a year' : `in ${months} months`;
  }
  const years = Math.round(daysLeft / 365);
  return years <= 1 ? 'in about a year' : `in about ${years} years`;
}

/** "3 minutes ago" */
export function ago(isoTime: string | null): string | null {
  if (!isoTime) return null;
  const d = new Date(isoTime);
  if (Number.isNaN(d.getTime())) return null;
  return Date.now() - d.getTime() < 60_000 ? 'just now' : `${formatDistanceToNowStrict(d)} ago`;
}

/** "3h 20m" / "45m" */
export function duration(hours: number): string {
  const mins = Math.max(1, Math.round(hours * 60));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** "AB12 CDE" from "AB12CDE" (other formats are left alone). */
export const plate = (registration: string): string => (/^[A-Z]{2}\d{2}[A-Z]{3}$/.test(registration) ? `${registration.slice(0, 4)} ${registration.slice(4)}` : registration);

/** A number typed into a form: "1,234.5" → 1234.5; "12,50" → 12.5; empty → null; rubbish → NaN. */
export const parseNum = (text: string): number | null => parseTypedNumber(text);
export const str = (n: number | null | undefined): string => (n === null || n === undefined ? '' : String(n));

export const FUELS: { value: VehicleFuel; label: string }[] = [
  { value: 'electric', label: 'Electric' },
  { value: 'plug-in-hybrid', label: 'Plug-in hybrid' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'petrol', label: 'Petrol' },
  { value: 'diesel', label: 'Diesel' },
];
export const fuelLabel = (fuel: VehicleFuel): string => FUELS.find((f) => f.value === fuel)?.label ?? fuel;
export const plugsIn = (fuel: VehicleFuel): boolean => fuel === 'electric' || fuel === 'plug-in-hybrid';

export interface KindInfo {
  kind: VehicleKeyDateKind;
  label: string;
  emoji: string;
  /** What the date is called in the form. */
  dateLabel: string;
  repeatMonths: number | null;
  /** Fields worth showing for this kind. */
  provider: string | null;
  policy: boolean;
  cost: string | null;
  doneLabel: string | null;
}
export const KINDS: KindInfo[] = [
  { kind: 'mot', label: 'MOT', emoji: '🔧', dateLabel: 'MOT runs out on', repeatMonths: 12, provider: 'Garage', policy: false, cost: 'Cost', doneLabel: 'Passed' },
  { kind: 'tax', label: 'Road tax', emoji: '💷', dateLabel: 'Tax is due on', repeatMonths: 12, provider: null, policy: false, cost: 'Cost a year', doneLabel: 'Taxed' },
  { kind: 'insurance', label: 'Insurance', emoji: '🛡️', dateLabel: 'Renews on', repeatMonths: 12, provider: 'Insurer', policy: true, cost: 'Price', doneLabel: 'Renewed' },
  { kind: 'service', label: 'Service', emoji: '🛠️', dateLabel: 'Next service due', repeatMonths: 12, provider: 'Garage', policy: false, cost: 'Usual cost', doneLabel: 'Serviced' },
  { kind: 'breakdown', label: 'Breakdown cover', emoji: '🚨', dateLabel: 'Renews on', repeatMonths: 12, provider: 'Provider', policy: true, cost: 'Price', doneLabel: 'Renewed' },
  { kind: 'warranty', label: 'Warranty', emoji: '📄', dateLabel: 'Runs out on', repeatMonths: null, provider: null, policy: false, cost: null, doneLabel: null },
  { kind: 'battery-warranty', label: 'Battery warranty', emoji: '🔋', dateLabel: 'Runs out on', repeatMonths: null, provider: null, policy: false, cost: null, doneLabel: null },
  { kind: 'custom', label: 'Something else', emoji: '📅', dateLabel: 'Date', repeatMonths: null, provider: null, policy: false, cost: 'Cost', doneLabel: 'Done' },
];
export const kindInfo = (kind: VehicleKeyDateKind): KindInfo => KINDS.find((k) => k.kind === kind) ?? KINDS[KINDS.length - 1];

export type Tone = 'danger' | 'warning' | 'good' | 'quiet';
export const statusTone = (status: VehicleKeyDate['status']): Tone => (status === 'overdue' ? 'danger' : status === 'due-soon' ? 'warning' : status === 'ok' ? 'good' : 'quiet');

/** "Polestar 2 · 2023 · Grey" */
export const describe = (v: Pick<VehicleSummary, 'make' | 'model' | 'year' | 'colour'>): string =>
  [[v.make, v.model].filter(Boolean).join(' '), v.year ? String(v.year) : '', v.colour].filter(Boolean).join(' · ');

export const FINANCE_LABEL: Record<string, string> = { pcp: 'PCP', hp: 'Hire purchase', lease: 'Lease', loan: 'Loan' };

export const CHARGING_LABEL: Record<string, string> = { charging: 'Charging', 'plugged-in': 'Plugged in', 'not-charging': 'Not plugged in', unknown: '' };
