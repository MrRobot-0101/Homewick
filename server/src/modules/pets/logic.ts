/**
 * Pure date and number helpers for the pets module — no database, no clock.
 * Everything takes household-local dates ("YYYY-MM-DD") and times ("HH:mm").
 */
import type { IsoDate, PetDoseState, PetFeedState, PetMedSchedule, PetSpecies, PetWalkState, PetWeightTrend } from '@homewick/shared';
import { addDays } from '../../core/util.js';

export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A real calendar date in YYYY-MM-DD form (rejects 2026-02-30). */
export function isRealDate(s: unknown): s is IsoDate {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

const daysInMonth = (year: number, month1: number): number => new Date(Date.UTC(year, month1, 0)).getUTCDate();

/** Add calendar months, clamping the day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const [y, m, d] = date.split('-').map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month1 = (total % 12) + 1;
  const day = Math.min(d, daysInMonth(year, month1));
  return `${String(year).padStart(4, '0')}-${String(month1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** "HH:mm" → minutes since midnight. */
export const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** The latest a second reminder about today can usefully go out: just before midnight. */
const LAST_CHASE = 23 * 60 + 55;

/**
 * How long after `time` to chase it: `minutes`, or less when that would fall on the next day. Left as it is when there
 * is under five minutes to spare.
 */
export function chaseAfter(time: string, minutes: number): number {
  const at = minutesOf(time);
  return at + minutes > LAST_CHASE && LAST_CHASE - at >= 5 ? LAST_CHASE - at : minutes;
}

/**
 * The times of a daily medicine changed after some of today's doses were logged: where each log whose time has gone
 * belongs now (the nearest new time with nothing logged), so that the same dose is not asked for again. A time taken
 * away with nothing added in its place leaves its log where it is.
 */
export function movedSlots(before: string[], after: string[], logged: string[]): [from: string, to: string][] {
  const free = after.filter((t) => !before.includes(t) && !logged.includes(t));
  const out: [string, string][] = [];
  for (const from of [...new Set(logged)].filter((t) => before.includes(t) && !after.includes(t)).sort()) {
    const to = [...free].sort((a, b) => Math.abs(minutesOf(a) - minutesOf(from)) - Math.abs(minutesOf(b) - minutesOf(from)))[0];
    if (to === undefined) break;
    free.splice(free.indexOf(to), 1);
    out.push([from, to]);
  }
  return out;
}

/* ───────────────────────────────── Age ───────────────────────────────── */

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "4 years", "1 year 3 months" (under 3), "7 months", "9 weeks", "5 days". Null for a missing or future date. */
export function ageText(dateOfBirth: IsoDate | null, today: IsoDate): string | null {
  if (!dateOfBirth || !isRealDate(dateOfBirth) || dateOfBirth > today) return null;
  const days = daysBetween(dateOfBirth, today);
  const [by, bm, bd] = dateOfBirth.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  let months = (ty - by) * 12 + (tm - bm);
  if (td < bd) months -= 1;
  if (months >= 36) return plural(Math.floor(months / 12), 'year');
  if (months >= 12) {
    const rest = months % 12;
    return rest ? `${plural(Math.floor(months / 12), 'year')} ${plural(rest, 'month')}` : plural(Math.floor(months / 12), 'year');
  }
  if (months >= 4) return plural(months, 'month');
  if (days >= 14) return plural(Math.floor(days / 7), 'week');
  return plural(days, 'day');
}

/** Birthdays falling within [from, to]: the date and the age reached. A 29 February birthday is kept on 28 February in other years. */
export function birthdaysBetween(dateOfBirth: IsoDate, from: IsoDate, to: IsoDate): { date: IsoDate; age: number }[] {
  const out: { date: IsoDate; age: number }[] = [];
  const birthYear = Number(dateOfBirth.slice(0, 4));
  for (let year = Math.max(Number(from.slice(0, 4)), birthYear + 1); year <= Number(to.slice(0, 4)); year++) {
    const date = addMonths(dateOfBirth, (year - birthYear) * 12);
    if (date >= from && date <= to) out.push({ date, age: year - birthYear });
  }
  return out;
}

/** The next time a yearly date comes round: itself if still to come, otherwise rolled forward a year at a time. */
export function rollYearly(date: IsoDate, today: IsoDate): IsoDate {
  let next = date;
  for (let i = 1; next < today && i <= 200; i++) next = addMonths(date, 12 * i);
  return next;
}

/* ───────────────────────── States for today's ticks ───────────────────────── */

/** How far back children (and the wall display) can tick something off, or change a tick: yesterday. */
export const CHILD_BACKDATE_DAYS = 1;

/** Minutes after its time at which an unfed meal counts as late (and the nudge goes out). */
export const FEED_LATE_MINUTES = 30;
/** Minutes after its time at which a dose or a walk counts as late. */
export const LATE_MINUTES = 60;

function timedState(date: IsoDate, time: string, today: IsoDate, now: string, lateAfter: number): 'upcoming' | 'due' | 'late' {
  if (date < today) return 'late';
  if (date > today) return 'upcoming';
  const diff = minutesOf(now) - minutesOf(time);
  if (diff < 0) return 'upcoming';
  return diff >= lateAfter ? 'late' : 'due';
}

export const feedState = (fed: boolean, date: IsoDate, time: string, today: IsoDate, now: string): PetFeedState =>
  fed ? 'fed' : timedState(date, time, today, now, FEED_LATE_MINUTES);

export const walkState = (walked: boolean, date: IsoDate, time: string, today: IsoDate, now: string): PetWalkState =>
  walked ? 'walked' : timedState(date, time, today, now, LATE_MINUTES);

export const timedDoseState = (given: boolean, date: IsoDate, time: string, today: IsoDate, now: string): PetDoseState =>
  given ? 'given' : timedState(date, time, today, now, LATE_MINUTES);

/* ─────────────────────────────── Medication ─────────────────────────────── */

export interface MedTiming {
  schedule: PetMedSchedule;
  intervalDays: number | null;
  intervalMonths: number | null;
  startDate: IsoDate;
  endDate: IsoDate | null;
}

/** The date after `date` for a date-based medicine (every N days, or every N months). */
export function stepDate(med: Pick<MedTiming, 'schedule' | 'intervalDays' | 'intervalMonths'>, date: IsoDate): IsoDate {
  if (med.schedule === 'monthly') return addMonths(date, Math.max(1, med.intervalMonths ?? 1));
  return addDays(date, Math.max(1, med.intervalDays ?? 1));
}

/** The date before `date` for a date-based medicine (one interval back). */
export function stepBack(med: Pick<MedTiming, 'schedule' | 'intervalDays' | 'intervalMonths'>, date: IsoDate): IsoDate {
  if (med.schedule === 'monthly') return addMonths(date, -Math.max(1, med.intervalMonths ?? 1));
  return addDays(date, -Math.max(1, med.intervalDays ?? 1));
}

/**
 * When a date-based medicine is next due: its start date until the first dose, then one interval
 * after the day it was last given (so a late flea treatment pushes the next one back too, and an
 * early one brings it forward). A dose given up to one interval before the start date counts as the
 * first one; anything older belongs to an earlier course and is ignored.
 * Null once that would fall after the end of the course, or for other schedules.
 */
export function nextDueDate(med: MedTiming, lastGiven: IsoDate | null): IsoDate | null {
  if (med.schedule !== 'every-n-days' && med.schedule !== 'monthly') return null;
  const counts = lastGiven !== null && lastGiven > stepBack(med, med.startDate);
  const next = counts ? stepDate(med, lastGiven) : med.startDate;
  return med.endDate && next > med.endDate ? null : next;
}

/** The due date and the ones projected after it that fall within [from, to] (for the agenda). */
export function dueDatesBetween(med: MedTiming, lastGiven: IsoDate | null, from: IsoDate, to: IsoDate): IsoDate[] {
  const out: IsoDate[] = [];
  let date = nextDueDate(med, lastGiven);
  for (let i = 0; date && date <= to && i < 400; i++) {
    if (med.endDate && date > med.endDate) break;
    if (date >= from) out.push(date);
    date = stepDate(med, date);
  }
  return out;
}

/** Whether a daily medicine is being given on `date`. */
export const inCourse = (med: Pick<MedTiming, 'startDate' | 'endDate'>, date: IsoDate): boolean => date >= med.startDate && (!med.endDate || date <= med.endDate);

/* ───────────────────────────────── Weight ───────────────────────────────── */

const round = (n: number, places: number): number => Math.round(n * 10 ** places) / 10 ** places;

/** The latest weight against the one before it. `weights` oldest first. Null with fewer than two. */
export function weightTrend(weights: { date: IsoDate; kg: number }[]): PetWeightTrend | null {
  if (weights.length < 2) return null;
  const latest = weights[weights.length - 1];
  const previous = weights[weights.length - 2];
  const changeKg = round(latest.kg - previous.kg, 2);
  const changePct = previous.kg > 0 ? round(((latest.kg - previous.kg) / previous.kg) * 100, 1) : 0;
  return {
    latestKg: latest.kg,
    latestDate: latest.date,
    previousKg: previous.kg,
    previousDate: previous.date,
    changeKg,
    changePct,
    direction: Math.abs(changePct) < 2 ? 'steady' : changeKg > 0 ? 'up' : 'down',
  };
}

/* ───────────────────────────────── Walks ───────────────────────────────── */

/** Days in a row with a walk, ending today — or yesterday when today's walk has not happened yet. `dates` in any order. */
export function walkStreak(dates: IsoDate[], today: IsoDate): number {
  const have = new Set(dates);
  let day = have.has(today) ? today : addDays(today, -1);
  let streak = 0;
  while (have.has(day)) {
    streak++;
    day = addDays(day, -1);
  }
  return streak;
}

/* ──────────────────────────────── Defaults ──────────────────────────────── */

export const SPECIES: readonly PetSpecies[] = ['dog', 'cat', 'rabbit', 'guinea-pig', 'hamster', 'bird', 'fish', 'reptile', 'horse', 'other'];

export const SPECIES_EMOJI: Record<PetSpecies, string> = {
  dog: '🐶',
  cat: '🐱',
  rabbit: '🐰',
  'guinea-pig': '🐹',
  hamster: '🐹',
  bird: '🦜',
  fish: '🐟',
  reptile: '🦎',
  horse: '🐴',
  other: '🐾',
};

/** Species that are walked unless the family says otherwise. */
export const walksByDefault = (species: PetSpecies): boolean => species === 'dog';

/** Pounds, to the penny. */
export const money = (n: number): number => Math.round(n * 100) / 100;

/** "£12" or "£12.50". */
export const gbp = (n: number): string => `£${Number.isInteger(n) ? n : n.toFixed(2)}`;

/** "a, b and c". */
export function listText(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/* ─────────────────────────────── Dose limits ─────────────────────────────── */

/** The limits a grown-up typed in from the vet's instructions. Null = not said (and then not enforced). */
export interface DoseLimits {
  minHoursBetween: number | null;
  maxDoses: number | null;
  maxDosesHours: number | null;
}

export type LimitProblem =
  /** Another dose is closer than the gap allows. `other` = its time (ms). */
  | { kind: 'gap'; other: number }
  /** `count` doses (this one included) would fall within one window of `maxDosesHours`. */
  | { kind: 'window'; count: number };

const HOUR_MS = 3_600_000;

/**
 * Would a dose at `at` (ms) break the limits, given the other doses that count (`others`, ms)?
 * Gap: no other dose less than `minHoursBetween` either side (a dose recorded afterwards is checked against
 * later ones too). Window: no stretch of `maxDosesHours` (doses exactly that far apart are in different
 * stretches) holds more than `maxDoses`, looking at every stretch this dose falls in.
 */
export function limitProblem(limits: DoseLimits, others: number[], at: number): LimitProblem | null {
  const gap = limits.minHoursBetween && limits.minHoursBetween > 0 ? limits.minHoursBetween * HOUR_MS : 0;
  if (gap) {
    const near = others.filter((o) => Math.abs(at - o) < gap).sort((a, b) => b - a)[0];
    if (near !== undefined) return { kind: 'gap', other: near };
  }
  const max = limits.maxDoses;
  const span = limits.maxDosesHours && limits.maxDosesHours > 0 ? limits.maxDosesHours * HOUR_MS : 0;
  if (max && span) {
    const times = [...others.filter((o) => Math.abs(at - o) < span), at].sort((a, b) => a - b);
    for (const start of times) {
      if (start > at) break;
      if (at - start >= span) continue;
      const count = times.filter((x) => x >= start && x - start < span).length;
      if (count > max) return { kind: 'window', count };
    }
  }
  return null;
}

/** The earliest moment from `now` (ms) at which a dose would keep to the limits; `now` itself when it already does. */
export function nextAllowedAt(limits: DoseLimits, others: number[], now: number): number {
  if (!limitProblem(limits, others, now)) return now;
  const gap = (limits.minHoursBetween ?? 0) * HOUR_MS;
  const span = (limits.maxDosesHours ?? 0) * HOUR_MS;
  const candidates = [...new Set(others.flatMap((o) => [o + gap, o + span]).filter((c) => c > now))].sort((a, b) => a - b);
  for (const c of candidates) if (!limitProblem(limits, others, c)) return c;
  return candidates[candidates.length - 1] ?? now;
}

/** "3 hours", "40 minutes", "1 hour 30 minutes". */
export function waitText(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hours = h ? `${h} hour${h === 1 ? '' : 's'}` : '';
  const mins = m ? `${m} minute${m === 1 ? '' : 's'}` : '';
  return h >= 3 ? `${Math.round(minutes / 60)} hours` : [hours, mins].filter(Boolean).join(' ');
}

/** "1 tablet", "2.5 ml", "2 tablets" — the unit as typed, with a plain "s" for more than one of a word unit. */
export function quantityText(quantity: number, unit: string): string {
  const u = unit.trim();
  if (!u) return String(quantity);
  const word = /^[a-z]{3,}$/i.test(u) && !/s$/i.test(u) && quantity !== 1 ? `${u}s` : u;
  return `${quantity} ${word}`;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Mon 7 Dec". */
export function shortDay(date: IsoDate): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTH_NAMES[m - 1]}`;
}
