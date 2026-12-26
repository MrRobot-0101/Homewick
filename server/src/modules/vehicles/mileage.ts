/** Mileage tracking: odometer readings in, miles per month and year and a projection out. Pure maths. */
import type { IsoDate, VehicleMileageStats } from '@homewick/shared';
import { addDays } from '../../core/util.js';
import { addMonths, daysBetween, monthOf, monthStart, nextMonth } from './dates.js';

export interface Reading {
  date: IsoDate;
  miles: number;
}

/** Oldest first; two readings on one day keep the higher. */
export function tidy(readings: Reading[]): Reading[] {
  const byDate = new Map<IsoDate, number>();
  for (const r of readings) byDate.set(r.date, Math.max(byDate.get(r.date) ?? 0, r.miles));
  return [...byDate.entries()].map(([date, miles]) => ({ date, miles })).sort((a, b) => a.date.localeCompare(b.date));
}

/** A rate from less than this many days of readings is too rough to plan by: one long weekend looks like a habit. */
export const ROUGH_DAYS = 30;

/**
 * Miles per day at the recent rate: from the earliest reading in the year before the latest one
 * (or the one before the latest, if that is all there is) to the latest. Null with fewer than two days of readings.
 */
export function rate(sorted: Reading[]): { perDay: number; spanDays: number } | null {
  if (sorted.length < 2) return null;
  const latest = sorted[sorted.length - 1];
  const windowStart = addDays(latest.date, -365);
  let base = sorted.find((r) => r.date >= windowStart && r.date < latest.date);
  if (!base) base = sorted[sorted.length - 2];
  const spanDays = daysBetween(base.date, latest.date);
  if (spanDays < 1) return null;
  return { perDay: Math.max(0, (latest.miles - base.miles) / spanDays), spanDays };
}

/** The miles a day to look ahead with: the readings' own, or `usualPerDay` (when given) while theirs is rough. Null with no rate. */
function pace(sorted: Reading[], usualPerDay?: number): number | null {
  const r = rate(sorted);
  if (!r) return null;
  return r.spanDays < ROUGH_DAYS && usualPerDay !== undefined ? usualPerDay : r.perDay;
}

/** The likely odometer reading on a date on or after the latest reading. Null when there is no rate to go on. */
export function projectAt(sorted: Reading[], date: IsoDate, usualPerDay?: number): number | null {
  const perDay = pace(sorted, usualPerDay);
  if (perDay === null) return null;
  const latest = sorted[sorted.length - 1];
  return latest.miles + perDay * Math.max(0, daysBetween(latest.date, date));
}

/** The date the odometer is likely to reach `miles`. Null when it cannot be told (no rate, or not moving). */
export function dateReaching(sorted: Reading[], miles: number, usualPerDay?: number): IsoDate | null {
  const latest = sorted[sorted.length - 1];
  if (!latest) return null;
  if (miles <= latest.miles) return latest.date;
  const perDay = pace(sorted, usualPerDay);
  if (perDay === null || perDay <= 0) return null;
  const days = Math.ceil((miles - latest.miles) / perDay);
  return days > 36_500 ? null : addDays(latest.date, days);
}

/** Odometer on a date between the first and last readings, by straight-line interpolation. Null outside them. */
export function milesAt(sorted: Reading[], date: IsoDate): number | null {
  if (!sorted.length || date < sorted[0].date || date > sorted[sorted.length - 1].date) return null;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const a = sorted[i];
    if (a.date > date) continue;
    const b = sorted[i + 1];
    if (!b || a.date === date) return a.miles;
    return a.miles + ((b.miles - a.miles) * daysBetween(a.date, date)) / daysBetween(a.date, b.date);
  }
  return null;
}

/** Miles driven between two dates, counting only the part covered by readings. Null when none of it is. */
export function milesBetween(sorted: Reading[], from: IsoDate, to: IsoDate): number | null {
  if (sorted.length < 2) return null;
  const lo = from < sorted[0].date ? sorted[0].date : from;
  const hi = to > sorted[sorted.length - 1].date ? sorted[sorted.length - 1].date : to;
  if (hi <= lo) return null;
  return (milesAt(sorted, hi) ?? 0) - (milesAt(sorted, lo) ?? 0);
}

export function stats(readings: Reading[], today: IsoDate): VehicleMileageStats {
  const sorted = tidy(readings);
  const latest = sorted[sorted.length - 1] ?? null;
  const r = rate(sorted);
  const months: VehicleMileageStats['months'] = [];
  let month = monthOf(addMonths(monthStart(monthOf(today)), -11));
  for (let i = 0; i < 12; i++) {
    const miles = milesBetween(sorted, monthStart(month), monthStart(nextMonth(month)));
    months.push({ month, miles: miles === null ? null : Math.round(miles) });
    month = nextMonth(month);
  }
  const years: VehicleMileageStats['years'] = [];
  if (sorted.length >= 2) {
    for (let year = Number(sorted[0].date.slice(0, 4)); year <= Number(latest!.date.slice(0, 4)); year++) {
      const miles = milesBetween(sorted, `${year}-01-01`, `${year + 1}-01-01`);
      if (miles !== null) years.push({ year, miles: Math.round(miles) });
    }
  }
  const now = latest && today >= latest.date ? projectAt(sorted, today) : null;
  return {
    latest,
    estimatedNow: now === null ? (latest?.miles ?? null) : Math.round(now),
    milesPerDay: r ? Math.round(r.perDay * 10) / 10 : null,
    projectedAnnual: r ? Math.round((r.perDay * 365) / 10) * 10 : null,
    rough: r ? r.spanDays < ROUGH_DAYS : false,
    months,
    years: years.reverse(),
  };
}
