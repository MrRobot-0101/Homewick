import { RRule } from 'rrule';
import { addDays, parseISO } from 'date-fns';
import type { Bin, BinCollection, ID, IsoDate } from '@homewick/shared';
import { toIso } from './util';
import { datesBetween } from '../../../lib/repeats';

export type WeekdayCode = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';
export type WeekInterval = 1 | 2 | 3 | 4;

/** Monday-first; `js` is the Date#getDay() number. */
export const WEEKDAYS: { code: WeekdayCode; label: string; short: string; js: number }[] = [
  { code: 'MO', label: 'Monday', short: 'Mon', js: 1 },
  { code: 'TU', label: 'Tuesday', short: 'Tue', js: 2 },
  { code: 'WE', label: 'Wednesday', short: 'Wed', js: 3 },
  { code: 'TH', label: 'Thursday', short: 'Thu', js: 4 },
  { code: 'FR', label: 'Friday', short: 'Fri', js: 5 },
  { code: 'SA', label: 'Saturday', short: 'Sat', js: 6 },
  { code: 'SU', label: 'Sunday', short: 'Sun', js: 0 },
];

export const INTERVALS: { value: WeekInterval; label: string }[] = [
  { value: 1, label: 'Every week' },
  { value: 2, label: 'Every 2 weeks' },
  { value: 3, label: 'Every 3 weeks' },
  { value: 4, label: 'Every 4 weeks' },
];

export interface SimpleSchedule {
  interval: WeekInterval;
  weekday: WeekdayCode;
}

export const weekdayOf = (iso: IsoDate): WeekdayCode => WEEKDAYS.find((w) => w.js === parseISO(iso).getDay())?.code ?? 'MO';
export const weekdayLabel = (code: WeekdayCode): string => WEEKDAYS.find((w) => w.code === code)?.label ?? code;

/** The first date on or after `from` that falls on `weekday`. */
export function nextWeekdayOnOrAfter(from: IsoDate, weekday: WeekdayCode): IsoDate {
  const target = WEEKDAYS.find((w) => w.code === weekday)?.js ?? 1;
  const d = parseISO(from);
  return toIso(addDays(d, (target - d.getDay() + 7) % 7));
}

/** `{ interval: 2, weekday: 'TH' }` → "FREQ=WEEKLY;INTERVAL=2;BYDAY=TH". */
export function buildRrule({ interval, weekday }: SimpleSchedule): string {
  return interval === 1 ? `FREQ=WEEKLY;BYDAY=${weekday}` : `FREQ=WEEKLY;INTERVAL=${interval};BYDAY=${weekday}`;
}

/**
 * Reads an RRULE back into the friendly builder's shape. Returns null for
 * anything the builder cannot express (monthly rules, several weekdays, end
 * dates…), which the UI then treats as a custom schedule.
 */
export function parseSimple(rrule: string, startDate: IsoDate): SimpleSchedule | null {
  const parts = new Map<string, string>();
  for (const seg of rrule.replace(/^RRULE:/i, '').split(';')) {
    const [k, v] = seg.split('=');
    if (k && v !== undefined) parts.set(k.trim().toUpperCase(), v.trim().toUpperCase());
  }
  if (parts.get('FREQ') !== 'WEEKLY') return null;
  for (const key of parts.keys()) if (!['FREQ', 'INTERVAL', 'BYDAY', 'WKST'].includes(key)) return null;
  const interval = Number(parts.get('INTERVAL') ?? '1');
  if (![1, 2, 3, 4].includes(interval)) return null;
  const byday = parts.get('BYDAY');
  let weekday: WeekdayCode;
  if (byday === undefined) weekday = weekdayOf(startDate);
  else if (WEEKDAYS.some((w) => w.code === byday)) weekday = byday as WeekdayCode;
  else return null;
  // An interval only stays in step when the anchor date is itself a collection day.
  if (interval > 1 && weekdayOf(startDate) !== weekday) return null;
  return { interval: interval as WeekInterval, weekday };
}

export function describeSimple({ interval, weekday }: SimpleSchedule): string {
  const day = weekdayLabel(weekday);
  return interval === 1 ? `Every ${day}` : `Every ${interval} weeks on ${day}`;
}

/** A bin's schedule in plain words: "Every 2 weeks on Thursday". A bin with no repeat of its own (dates from the council only) says so. */
export function describeSchedule(bin: Pick<Bin, 'rrule' | 'startDate'>): string {
  if (!bin.rrule) return 'No repeat schedule';
  const simple = parseSimple(bin.rrule, bin.startDate);
  if (simple) return describeSimple(simple);
  try {
    const text = RRule.fromString(`RRULE:${bin.rrule.replace(/^RRULE:/i, '')}`).toText();
    return text.charAt(0).toUpperCase() + text.slice(1);
  } catch {
    return 'Custom schedule';
  }
}

const utcDay = (iso: IsoDate): Date => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};

/**
 * The scheduled collection dates of a bin (before any one-off changes),
 * on or after `from`, at most `limit` of them and no further than a year out.
 * Dates are handled as UTC midnights so daylight saving never shifts a day.
 */
export function scheduledDates(bin: Pick<Bin, 'rrule' | 'startDate'>, from: IsoDate, limit: number): IsoDate[] {
  if (!bin.rrule) return [];
  try {
    const options = RRule.parseString(bin.rrule.replace(/^RRULE:/i, ''));
    const rule = new RRule({ ...options, dtstart: utcDay(bin.startDate) });
    const start = utcDay(from);
    const horizon = new Date(start.getTime() + 366 * 86_400_000);
    return datesBetween(rule, start, horizon, (_d, found) => found < limit).map((d) => d.toISOString().slice(0, 10));
  } catch {
    return [];
  }
}

/**
 * A bin's coming collection dates (before any one-off changes), the way the
 * server works them out: dates known from the council are used as they are for
 * as long as they reach, and the repeat rule only carries on after the last of them.
 */
export function collectionDates(bin: Pick<Bin, 'rrule' | 'startDate' | 'knownDates'>, from: IsoDate, limit: number): IsoDate[] {
  const known = (bin.knownDates ?? []).filter((d) => d >= from);
  if (known.length === 0) return scheduledDates(bin, from, limit);
  const last = known[known.length - 1];
  // Like the server: the repeat carries on in step with the last known date when that date is one the rule could produce.
  const inStep = last >= bin.startDate && !/(^|;)COUNT=/i.test(bin.rrule) && scheduledDates({ rrule: bin.rrule, startDate: last }, last, 1)[0] === last;
  const after = scheduledDates(inStep ? { rrule: bin.rrule, startDate: last } : bin, last, limit + 1).filter((d) => d > last);
  return [...known, ...after].slice(0, limit);
}

/* ───────── Presets ───────── */

export interface BinPreset {
  name: string;
  /** A typical UK lid colour for this kind of bin. */
  color: string;
  icon: string;
}

export const BIN_PRESETS: BinPreset[] = [
  { name: 'General waste', color: '#2B2F36', icon: '🗑️' },
  { name: 'Recycling', color: '#2F6FB5', icon: '♻️' },
  { name: 'Food waste', color: '#7A5230', icon: '🍎' },
  { name: 'Garden waste', color: '#3E8E5A', icon: '🌿' },
  { name: 'Glass', color: '#8A5CB8', icon: '🍾' },
  { name: 'Paper & card', color: '#C23B3B', icon: '📦' },
];

/** Lid colours councils actually use. */
export const BIN_COLORS = ['#2B2F36', '#6B7280', '#2F6FB5', '#3E8E5A', '#7A5230', '#8A5CB8', '#C23B3B', '#E0A21A', '#D9603B', '#C74B7A'];
export const BIN_ICONS = ['🗑️', '♻️', '🍎', '🌿', '🍾', '📦', '📰', '🥫', '🧴', '👕', '🔋', '🎄'];

/** Was this bin moved to this day? A server from before bins said so themselves marks only the whole day. */
export const binMoved = (c: BinCollection, id: ID): boolean => (c.bins.some((b) => b.moved) ? c.bins.some((b) => b.id === id && b.moved) : c.moved);
