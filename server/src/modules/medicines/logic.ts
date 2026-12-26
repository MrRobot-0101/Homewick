/**
 * Pure helpers for the medicines module — no database, no clock. The dose-limit arithmetic is the pets
 * module's (one implementation of "at most N in H hours" and "at least H hours apart" for the whole app).
 */
import type { IsoDate, MedicineDoseState } from '@homewick/shared';
import { weekday } from '../../core/util.js';
import { TIME_RE, chaseAfter, isRealDate, limitProblem, minutesOf, movedSlots, nextAllowedAt, shortDay, waitText, type DoseLimits } from '../pets/logic.js';

export { TIME_RE, chaseAfter, isRealDate, limitProblem, minutesOf, movedSlots, nextAllowedAt, shortDay, waitText, type DoseLimits };

/** A second as-needed dose this soon after another is taken for a double tap (unless overridden). */
export const DOUBLE_TAP_MINUTES = 2;
/** A phone's clock a little ahead of the server's is not "in the future". */
export const CLOCK_SKEW_MS = 2 * 60_000;
/** A reminder whose moment was missed (server off) is still sent up to this many minutes late. */
export const CATCH_UP_MINUTES = 120;

/** The limits of an as-needed medicine, in the pets module's terms. */
export const limitsOf = (m: { min_hours_between: number | null; max_per_24h: number | null }): DoseLimits => ({
  minHoursBetween: m.min_hours_between,
  maxDoses: m.max_per_24h,
  maxDosesHours: m.max_per_24h ? 24 : null,
});

/** Is a daily medicine taken on `date`? (Within its course, and on one of its weekdays when it has any.) */
export function scheduledOn(m: { start_date: string; end_date: string | null; weekdays: number[] }, date: IsoDate): boolean {
  if (date < m.start_date) return false;
  if (m.end_date && date > m.end_date) return false;
  return m.weekdays.length === 0 || m.weekdays.includes(weekday(date));
}

/** Where a scheduled dose stands: logged, or still to come, due, or late (after the follow-up delay). */
export function doseState(logged: 'taken' | 'skipped' | null, time: string, nowTime: string, lateAfterMinutes: number): MedicineDoseState {
  if (logged) return logged;
  const diff = minutesOf(nowTime) - minutesOf(time);
  if (diff < 0) return 'upcoming';
  return diff >= lateAfterMinutes ? 'late' : 'due';
}

/** "a, b and c". */
export function listText(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** "Sam's" / "James'" — the possessive the notifications use. */
export const possessive = (name: string): string => (/s$/i.test(name.trim()) ? `${name.trim()}'` : `${name.trim()}'s`);

/** Parse a JSON array of strings (or numbers), tolerating anything malformed. */
export function jsonList<T extends string | number>(text: string | null | undefined, kind: 'string' | 'number'): T[] {
  try {
    const v: unknown = JSON.parse(text ?? '[]');
    return Array.isArray(v) ? (v.filter((x) => typeof x === kind) as T[]) : [];
  } catch {
    return [];
  }
}
