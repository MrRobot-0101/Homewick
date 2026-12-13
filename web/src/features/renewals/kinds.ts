import type { RenewalKind, RenewalStage } from '@homewick/shared';

export interface KindMeta {
  kind: RenewalKind;
  /** "Car insurance" */
  label: string;
  emoji: string;
  /** How it reads mid-sentence: "car insurance". */
  noun: string;
  /** Title suggested when adding one. */
  title: string;
  /** Months between renewals; null = one-off. */
  repeatMonths: number | null;
  pricePeriod: 'year' | 'month';
  autoRenews: boolean;
  /** Default reminders, days before. Mirrors the server's defaults. */
  reminders: number[];
  providerHint: string;
  /** What the pill says once the shop-around window opens. */
  actNow: string;
}

/** The kinds in the order they appear in the picker — the most common first. */
export const KINDS: KindMeta[] = [
  { kind: 'car-insurance', label: 'Car insurance', emoji: '🚗', noun: 'car insurance', title: 'Car insurance', repeatMonths: 12, pricePeriod: 'year', autoRenews: true, reminders: [28, 14, 3], providerHint: 'e.g. Admiral', actNow: 'Time to compare' },
  { kind: 'home-insurance', label: 'Home insurance', emoji: '🏠', noun: 'home insurance', title: 'Home insurance', repeatMonths: 12, pricePeriod: 'year', autoRenews: true, reminders: [28, 14, 3], providerHint: 'e.g. Aviva', actNow: 'Time to compare' },
  { kind: 'energy', label: 'Energy', emoji: '⚡', noun: 'energy deal', title: 'Energy deal ends', repeatMonths: 12, pricePeriod: 'month', autoRenews: false, reminders: [49, 28, 7], providerHint: 'e.g. Octopus Energy', actNow: 'Time to compare' },
  { kind: 'broadband', label: 'Broadband', emoji: '🌐', noun: 'broadband', title: 'Broadband contract', repeatMonths: 12, pricePeriod: 'month', autoRenews: false, reminders: [30, 14, 3], providerHint: 'e.g. BT', actNow: 'Time to compare' },
  { kind: 'mobile', label: 'Mobile', emoji: '📱', noun: 'mobile contract', title: 'Mobile contract', repeatMonths: 12, pricePeriod: 'month', autoRenews: false, reminders: [30, 14, 3], providerHint: 'e.g. giffgaff', actNow: 'Time to compare' },
  { kind: 'mot', label: 'MOT', emoji: '🔧', noun: 'MOT', title: 'MOT', repeatMonths: 12, pricePeriod: 'year', autoRenews: false, reminders: [30, 7], providerHint: 'Garage, if you have a usual one', actNow: 'Time to book' },
  { kind: 'car-tax', label: 'Car tax', emoji: '🚙', noun: 'car tax', title: 'Car tax', repeatMonths: 12, pricePeriod: 'year', autoRenews: false, reminders: [14, 3], providerHint: 'DVLA', actNow: 'Ready to renew' },
  { kind: 'breakdown-cover', label: 'Breakdown cover', emoji: '🛟', noun: 'breakdown cover', title: 'Breakdown cover', repeatMonths: 12, pricePeriod: 'year', autoRenews: true, reminders: [21, 7], providerHint: 'e.g. the AA', actNow: 'Time to compare' },
  { kind: 'pet-insurance', label: 'Pet insurance', emoji: '🐾', noun: 'pet insurance', title: 'Pet insurance', repeatMonths: 12, pricePeriod: 'year', autoRenews: true, reminders: [21, 7], providerHint: 'e.g. Petplan', actNow: 'Check the price' },
  { kind: 'life-insurance', label: 'Life insurance', emoji: '🫶', noun: 'life insurance', title: 'Life insurance', repeatMonths: 12, pricePeriod: 'month', autoRenews: true, reminders: [14, 3], providerHint: 'e.g. Legal & General', actNow: 'Time to review' },
  { kind: 'travel-insurance', label: 'Travel insurance', emoji: '✈️', noun: 'travel insurance', title: 'Travel insurance', repeatMonths: 12, pricePeriod: 'year', autoRenews: true, reminders: [21, 7], providerHint: 'e.g. Staysure', actNow: 'Time to compare' },
  { kind: 'tv-licence', label: 'TV licence', emoji: '📺', noun: 'TV licence', title: 'TV licence', repeatMonths: 12, pricePeriod: 'year', autoRenews: false, reminders: [14, 3], providerHint: 'TV Licensing', actNow: 'Renews soon' },
  { kind: 'boiler-service', label: 'Boiler service', emoji: '🔥', noun: 'boiler service', title: 'Boiler service', repeatMonths: 12, pricePeriod: 'year', autoRenews: false, reminders: [28, 7], providerHint: 'Engineer or cover plan', actNow: 'Time to book' },
  { kind: 'subscription', label: 'Subscription', emoji: '🔁', noun: 'subscription', title: '', repeatMonths: 1, pricePeriod: 'month', autoRenews: true, reminders: [3], providerHint: 'e.g. Netflix', actNow: 'Still want it?' },
  { kind: 'passport', label: 'Passport', emoji: '🛂', noun: 'passport', title: 'Passport', repeatMonths: 120, pricePeriod: 'year', autoRenews: false, reminders: [180, 90, 30], providerHint: 'HM Passport Office', actNow: 'Time to renew' },
  { kind: 'other', label: 'Something else', emoji: '📌', noun: 'renewal', title: '', repeatMonths: 12, pricePeriod: 'year', autoRenews: false, reminders: [14, 3], providerHint: 'Who it is with', actNow: 'Time to look around' },
];

const BY_KIND = new Map(KINDS.map((k) => [k.kind, k]));

export const kindMeta = (kind: RenewalKind): KindMeta => BY_KIND.get(kind) ?? KINDS[KINDS.length - 1];

export type StageTone = 'danger' | 'warning' | 'accent' | 'quiet';

/** The words and colour of the stage pill. */
export function stagePill(kind: RenewalKind, stage: RenewalStage, archived = false, autoRenews = false): { label: string; tone: StageTone } {
  if (archived) return { label: 'Archived', tone: 'quiet' };
  // Past its date, something that renews by itself has most likely renewed: it needs its new date, not alarm.
  if (stage === 'overdue' && autoRenews && kind !== 'mot' && kind !== 'passport') return { label: 'Check it renewed', tone: 'warning' };
  if (stage === 'overdue') return { label: 'Overdue', tone: 'danger' };
  if (stage === 'due-soon') return { label: 'Due soon', tone: 'warning' };
  if (stage === 'shop-around') return { label: kindMeta(kind).actNow, tone: 'accent' };
  return { label: 'All set', tone: 'quiet' };
}

const OFFICIAL: ReadonlySet<RenewalKind> = new Set(['mot', 'car-tax', 'tv-licence', 'passport', 'boiler-service']);

/** Kinds whose links are official services to renew with, rather than places to compare prices. */
export const isOfficialKind = (kind: RenewalKind): boolean => OFFICIAL.has(kind);

/** The label of the "where to go" action for a kind. */
export const compareLabel = (kind: RenewalKind): string => (isOfficialKind(kind) ? 'Useful links' : 'Compare prices');

/** Reminder choices offered as chips, in days before the date. */
export const REMINDER_CHOICES = [56, 28, 14, 7, 3, 1];
