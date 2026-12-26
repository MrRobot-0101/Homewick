import { addDays, differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { CostFrequency, IsoDate, PetCostKind, PetHealthType, PetMedication, PetMedSchedule, PetRecordKind, PetSpecies } from '@homewick/shared';
import { parseTypedNumber } from '../../lib/typedNumber';

/**
 * The household's time zone (from settings), so "today" is the family's today even on a phone abroad.
 * Set once from the feature's root (`useHouseholdZone`); until then the browser's own zone is used.
 */
let householdZone: string | undefined;
export function setHouseholdZone(zone: string | undefined): void {
  householdZone = zone || undefined;
}

/** Today in the household's time zone, "YYYY-MM-DD". Screens outside the feature pass the zone. */
export function todayIso(zone: string | undefined = householdZone): IsoDate {
  if (zone) {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    } catch {
      /* an unknown zone: fall back to the browser's */
    }
  }
  return format(new Date(), 'yyyy-MM-dd');
}

/** "Mon 7 Dec", with the year when it is not this one. */
export function dayLabel(date: IsoDate): string {
  const d = parseISO(date);
  return format(d, d.getFullYear() === new Date().getFullYear() ? 'EEE d MMM' : 'd MMM yyyy');
}
/** "15 Jan 2026": always with the year, for records read beside a date in another year. */
export const yearLabel = (date: IsoDate): string => format(parseISO(date), 'd MMM yyyy');
/** "7 December 2026". */
export const longDate = (date: IsoDate): string => format(parseISO(date), 'd MMMM yyyy');
/** "7 Dec". */
export const shortDate = (date: IsoDate): string => format(parseISO(date), 'd MMM');

/** "today", "tomorrow", "in 5 days", "3 days ago", "in 6 weeks". */
export function relativeDays(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  const n = Math.abs(days);
  const text = n < 14 ? `${n} days` : n < 70 ? `${Math.round(n / 7)} weeks` : n < 730 ? `${Math.round(n / 30.4)} months` : `${Math.round(n / 365)} years`;
  return days > 0 ? `in ${text}` : `${text} ago`;
}
export const daysFromToday = (date: IsoDate): number => differenceInCalendarDays(parseISO(date), parseISO(todayIso()));
/** A day `days` after `date` (calendar arithmetic, no time zones). */
export const plusDays = (date: IsoDate, days: number): IsoDate => format(addDays(parseISO(date), days), 'yyyy-MM-dd');

/** Which scheduled dose a tick is for: its time and its day. */
export const doseSlot = (d: { time?: string | null; date?: IsoDate }): { time?: string; date?: IsoDate } => (d.time ? { time: d.time, ...(d.date ? { date: d.date } : {}) } : {});

/** The day of an instant, on the same clock as the time shown beside it. */
export const dayOf = (instant: string): IsoDate => format(new Date(instant), 'yyyy-MM-dd');

/** The last day to keep when "How often?" changes: a course that has ended does not end the "only when needed" one. */
export const lastDayFor = (schedule: PetMedSchedule, lastDay: string, today: IsoDate): string => (schedule === 'as-needed' && lastDay < today ? '' : lastDay);

/** "07:30" or "7:30 am", following the household's setting. */
export function timeLabel(time: string, timeFormat: '12h' | '24h' | undefined): string {
  if (timeFormat !== '12h') return time;
  const [h, m] = time.split(':').map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
}

/** "£12" or "£12.50". */
export function pounds(n: number): string {
  return `£${n.toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
}
/** "12.4 kg" (trailing zeros dropped). */
export const kilos = (kg: number): string => `${Number(kg.toFixed(2))} kg`;

/** A typed number from a text box, or null when it is empty or not a number. "0,5" is a half. */
export function numberFrom(text: string): number | null {
  // Nothing has thousands after a leading 0, so "0,125" is a decimal comma too.
  const n = parseTypedNumber(text.trim().replace(/^0,(?=\d+$)/, '0.'));
  return n === null || Number.isNaN(n) ? null : n;
}

/**
 * The fields of an edit form that are no longer as they were when it opened. Saving sends only these, so a number that
 * moved meanwhile (stock after a dose or a refill) is not put back.
 */
export function changedOnly<T extends object>(now: T, opened: T): Partial<T> {
  return Object.fromEntries(Object.entries(now).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(opened[key as keyof T]))) as Partial<T>;
}

export const SPECIES: { value: PetSpecies; label: string; emoji: string }[] = [
  { value: 'dog', label: 'Dog', emoji: '🐶' },
  { value: 'cat', label: 'Cat', emoji: '🐱' },
  { value: 'rabbit', label: 'Rabbit', emoji: '🐰' },
  { value: 'guinea-pig', label: 'Guinea pig', emoji: '🐹' },
  { value: 'hamster', label: 'Hamster', emoji: '🐹' },
  { value: 'bird', label: 'Bird', emoji: '🦜' },
  { value: 'fish', label: 'Fish', emoji: '🐟' },
  { value: 'reptile', label: 'Reptile', emoji: '🦎' },
  { value: 'horse', label: 'Horse or pony', emoji: '🐴' },
  { value: 'other', label: 'Something else', emoji: '🐾' },
];
export const speciesLabel = (s: PetSpecies): string => SPECIES.find((x) => x.value === s)?.label ?? 'Pet';
export const PET_EMOJI = ['🐶', '🐕', '🦮', '🐩', '🐱', '🐈', '🐈‍⬛', '🐰', '🐹', '🐭', '🦜', '🐦', '🐟', '🐠', '🐢', '🦎', '🐍', '🐴', '🐔', '🐾'];

export const FREQUENCIES: { value: CostFrequency; label: string; per: string }[] = [
  { value: 'weekly', label: 'Every week', per: 'a week' },
  { value: 'fortnightly', label: 'Every fortnight', per: 'a fortnight' },
  { value: 'four-weekly', label: 'Every 4 weeks', per: 'every 4 weeks' },
  { value: 'monthly', label: 'Every month', per: 'a month' },
  { value: 'quarterly', label: 'Every 3 months', per: 'a quarter' },
  { value: 'yearly', label: 'Every year', per: 'a year' },
  { value: 'one-off', label: 'One-off', per: 'one-off' },
];
const PER_YEAR: Record<CostFrequency, number> = { weekly: 52, fortnightly: 26, 'four-weekly': 13, monthly: 12, quarterly: 4, yearly: 1, 'one-off': 0 };
/** What a regular cost comes to per month, for a rough total. */
export const monthlyAmount = (amount: number, frequency: CostFrequency): number => (amount * PER_YEAR[frequency]) / 12;
export const perLabel = (f: CostFrequency): string => FREQUENCIES.find((x) => x.value === f)?.per ?? '';

export const COST_KINDS: { value: PetCostKind; label: string; emoji: string }[] = [
  { value: 'food', label: 'Food', emoji: '🥫' },
  { value: 'grooming', label: 'Grooming', emoji: '✂️' },
  { value: 'pet-plan', label: 'Pet health plan', emoji: '🩺' },
  { value: 'boarding', label: 'Kennels, sitter or walker', emoji: '🏠' },
  { value: 'training', label: 'Training', emoji: '🎓' },
  { value: 'other', label: 'Something else', emoji: '🐾' },
];

export const HEALTH_TYPES: { value: PetHealthType; label: string; emoji: string }[] = [
  { value: 'illness', label: 'Illness', emoji: '🤒' },
  { value: 'injury', label: 'Injury', emoji: '🩹' },
  { value: 'check-up', label: 'Check-up', emoji: '🩺' },
  { value: 'grooming', label: 'Grooming', emoji: '✂️' },
  { value: 'dental', label: 'Teeth', emoji: '🦷' },
  { value: 'behaviour', label: 'Behaviour', emoji: '💭' },
  { value: 'other', label: 'Note', emoji: '📝' },
];
export const healthMeta = (t: PetHealthType) => HEALTH_TYPES.find((x) => x.value === t) ?? HEALTH_TYPES[HEALTH_TYPES.length - 1];

export const RECORD_KINDS: { value: PetRecordKind; label: string; emoji: string }[] = [
  { value: 'vaccination', label: 'Vaccination', emoji: '💉' },
  { value: 'treatment', label: 'Treatment', emoji: '🧴' },
  { value: 'other', label: 'Other', emoji: '📋' },
];

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Twice a day at 08:00 and 20:00", "Every 3 days", "Every month", "When needed". */
export function scheduleLabel(
  m: Pick<PetMedication, 'schedule' | 'times' | 'intervalDays' | 'intervalMonths'> & Partial<Pick<PetMedication, 'maxPerDay' | 'minHoursBetween'>>,
  timeFormat: '12h' | '24h' | undefined,
): string {
  if (m.schedule === 'daily') {
    const times = m.times.map((t) => timeLabel(t, timeFormat));
    const list = times.length > 1 ? `${times.slice(0, -1).join(', ')} and ${times[times.length - 1]}` : (times[0] ?? '');
    const often = m.times.length === 1 ? 'Every day' : m.times.length === 2 ? 'Twice a day' : `${m.times.length} times a day`;
    return `${often} at ${list}`;
  }
  if (m.schedule === 'every-n-days') {
    const n = m.intervalDays ?? 1;
    return n === 1 ? 'Every day' : n === 7 ? 'Every week' : n === 14 ? 'Every fortnight' : `Every ${n} days`;
  }
  if (m.schedule === 'monthly') {
    const n = m.intervalMonths ?? 1;
    return n === 1 ? 'Every month' : n === 12 ? 'Every year' : `Every ${n} months`;
  }
  return 'When needed';
}

/** "2.5 ml", "2 tablets": the unit as typed, with a plain "s" for more than one of a word. */
export function quantityText(quantity: number, unit: string): string {
  const u = unit.trim();
  const n = Number(quantity.toFixed(3)).toLocaleString('en-GB');
  if (!u) return n;
  const word = /^[a-z]{3,}$/i.test(u) && !/s$/i.test(u) && quantity !== 1 ? `${u}s` : u;
  return `${n} ${word}`;
}

/** "At least 8 hours apart · at most 2 in 24 hours · at most 1 tablet a dose", or null when the family set none. */
export function limitsText(m: Pick<PetMedication, 'minHoursBetween' | 'maxDoses' | 'maxDosesHours' | 'maxPerDose' | 'unit'>): string | null {
  const parts = [
    m.minHoursBetween ? `at least ${m.minHoursBetween} hours apart` : '',
    m.maxDoses && m.maxDosesHours ? `at most ${m.maxDoses} in ${m.maxDosesHours} hours` : '',
    m.maxPerDose !== null ? `at most ${quantityText(m.maxPerDose, m.unit)} a dose` : '',
  ].filter(Boolean);
  if (!parts.length) return null;
  const text = parts.join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Said when a medicine has no limits: Homewick never suggests a dose of its own. */
export const NO_LIMITS_TEXT = "No limits set — follow your vet's instructions.";
