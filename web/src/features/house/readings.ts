/** Meter reading checks. Pure: no browser, so the server's tests can run them too. */
import type { HouseReading, IsoDate } from '@homewick/shared';

type ReadingLike = Pick<HouseReading, 'date' | 'time' | 'value' | 'usage' | 'days'>;
const readingMs = (date: IsoDate, time: string): number => Date.parse(`${date}T${time || '12:00'}:00Z`);

/**
 * A new meter reading that is far above what the meter usually does — nearly always an extra digit
 * ("453310" for 45331). True when it means more than 3× the usual daily use and more than a week's
 * worth; with too little history to know what is usual, when it is 5× the last reading or more.
 * Lower readings have their own question; this is the same check the other way.
 */
export function muchHigherThanUsual(readings: ReadingLike[], value: number, date: IsoDate, time: string): { before: ReadingLike; used: number; days: number; usualPerDay: number | null } | null {
  const at = readingMs(date, time);
  const earlier = readings.filter((r) => readingMs(r.date, r.time) <= at).sort((a, b) => readingMs(a.date, a.time) - readingMs(b.date, b.time));
  const before = earlier[earlier.length - 1];
  if (!before || value <= before.value) return null;
  const used = value - before.value;
  const days = Math.max(1, (at - readingMs(before.date, before.time)) / 86_400_000);
  const counted = earlier.filter((r) => r.usage !== null && r.days !== null && r.days > 0);
  const totalDays = counted.reduce((sum, r) => sum + (r.days ?? 0), 0);
  const usualPerDay = totalDays >= 7 ? counted.reduce((sum, r) => sum + (r.usage ?? 0), 0) / totalDays : null;
  if (usualPerDay !== null && usualPerDay > 0) return used / days > 3 * usualPerDay && used > 7 * usualPerDay ? { before, used, days, usualPerDay } : null;
  return before.value >= 1000 && value >= before.value * 5 ? { before, used, days, usualPerDay: null } : null;
}
