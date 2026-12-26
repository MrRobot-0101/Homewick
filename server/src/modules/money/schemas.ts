/** Shared request validation for the money module. */
import { z } from 'zod';
import type { IsoDate } from '@homewick/shared';
import { badRequest } from '../../core/util.js';
import { addDays, addMonths, dayOfMonth, FREQUENCIES, isRealDate, nextDayOfMonth, occurrences, REGULAR_FREQUENCIES } from './maths.js';

export const isoDate = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
/** The most any one amount can be: £10 million, in pence. */
export const MAX_PENCE = 10_000_000_00;
/** Pounds, at least a penny once rounded to whole pence. */
export const amount = z
  .number({ error: (iss) => (iss.input === undefined ? undefined : 'expected an amount in pounds') })
  .finite()
  .gt(0, 'must be more than £0')
  .max(10_000_000, 'can be at most £10 million')
  .refine((v) => Math.round(v * 100) >= 1, 'must be at least 1p');
export const amountOrZero = z.number().finite().min(0, 'cannot be negative').max(10_000_000);
export const frequency = z.enum(FREQUENCIES);
export const regularFrequency = z.enum(REGULAR_FREQUENCIES);
export const dayInMonth = z.number().int().min(1, 'a day of the month, 1 to 31').max(31, 'a day of the month, 1 to 31');
export const memberId = z.string().min(1).max(40);
export const note = z.string().trim().max(500);
export const webAddress = z
  .string()
  .trim()
  .max(500)
  .refine((u) => /^https?:\/\/\S+$/i.test(u), 'expected a web address starting https://');

const MONTH_BASED = new Set(['monthly', 'quarterly', 'yearly']);

/**
 * Turn "next date" and "day of the month" as typed into what is stored: one known date (the anchor)
 * and the day of the month the payment really falls on.
 */
export function scheduleFrom(frequency: string, nextDate: IsoDate | null | undefined, day: number | null | undefined, today: IsoDate): { anchor: IsoDate | null; day: number | null } {
  const monthBased = MONTH_BASED.has(frequency);
  if (nextDate) return { anchor: nextDate, day: monthBased ? (day ?? dayOfMonth(nextDate)) : null };
  if (frequency === 'monthly' && day) return { anchor: nextDayOfMonth(day, today), day };
  return { anchor: null, day: monthBased ? (day ?? null) : null };
}

/**
 * The first date to keep for a schedule: the next date given, when the schedule would otherwise put dates
 * between `from` and it (a monthly payment first taken in three months' time). Nothing is shown before the
 * kept date; `waitingStart` says whether it also means "not started yet". A payment counts from today, so
 * one paid today shows the next date as given. Pay counts from tomorrow: on pay day the money is coming in.
 */
export function startOf(frequency: string, anchor: string | null, day: number | null, today: IsoDate, from: IsoDate = today): IsoDate | null {
  const known = FREQUENCIES.find((f) => f === frequency);
  if (!anchor || !known || known === 'one-off' || anchor <= today) return null;
  return occurrences({ frequency: known, anchor, anchorDay: day }, from, addDays(anchor, -1)).length > 0 ? anchor : null;
}

/** The same for an edit, where only some of the three may have been sent. */
export function rescheduleFrom(
  current: { frequency: string; anchor: IsoDate | null; day: number | null; startsOn?: IsoDate | null },
  patch: { frequency?: string; nextDate?: IsoDate | null; day?: number | null },
  today: IsoDate,
): { anchor: IsoDate | null; day: number | null } {
  const frequency = patch.frequency ?? current.frequency;
  if (patch.nextDate !== undefined) return scheduleFrom(frequency, patch.nextDate, patch.day !== undefined ? patch.day : patch.nextDate ? null : current.day, today);
  if (patch.day && frequency === 'monthly' && current.frequency === 'monthly' && current.startsOn && current.startsOn > today) {
    // Not started yet: a new day of the month keeps the month it starts in (the one after, if that day has gone by).
    if (patch.day === current.day) return { anchor: current.anchor, day: current.day };
    const inStartMonth = nextDayOfMonth(patch.day, `${current.startsOn.slice(0, 7)}-01`);
    return { anchor: inStartMonth > today ? inStartMonth : addMonths(inStartMonth, 1, patch.day), day: patch.day };
  }
  if (patch.day !== undefined) {
    // A new day of the month: monthly payments simply move to it; rarer ones keep their month.
    if (frequency === 'monthly' || !current.anchor) return scheduleFrom(frequency, null, patch.day, today);
    return { anchor: current.anchor, day: MONTH_BASED.has(frequency) ? patch.day : null };
  }
  if (patch.frequency !== undefined) return scheduleFrom(frequency, current.anchor, current.day, today);
  return { anchor: current.anchor, day: current.day };
}

/** Every id must be a member of the household (and a grown-up when `adultsOnly`). Returns the ids without repeats. */
export function checkMembers(ids: string[], members: Map<string, { role: string }>, adultsOnly: boolean, field = 'memberIds'): string[] {
  const unique = [...new Set(ids)];
  for (const id of unique) {
    const m = members.get(id);
    if (!m) throw badRequest(`${field}: that person is not in this household`);
    if (adultsOnly && m.role === 'child') throw badRequest(`${field}: only grown-ups can be chosen here`);
  }
  return unique;
}
