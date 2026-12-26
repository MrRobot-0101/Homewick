/**
 * Summaries the household areas publish for the Today page. Each card asks for its own;
 * a 403 or 404 (the area is switched off, or not for this person) just leaves `data` empty,
 * and the card then renders nothing. Keys start with the area's topic so live updates reach them,
 * and match the area's own keys where it has one, so the two share what is already loaded.
 */
import { useQuery } from '@tanstack/react-query';
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { HouseSummary, IsoDate, MealsToday, MoneySummary, TripNextView, VehicleSummary } from '@homewick/shared';
import { api } from '../../lib/api';

const MIN = 60_000;

/** One quiet request: no retries, no error state to show. */
function useSummary<T>(key: readonly [string, string], path: string, options: { refetchMs?: number; enabled?: boolean } = {}) {
  return useQuery({ queryKey: key, queryFn: () => api.get<T>(path), retry: false, staleTime: MIN, refetchInterval: options.refetchMs, enabled: options.enabled ?? true }).data;
}

/** "Tonight" and the countdown move with the calendar, which nothing announces: asked again every few minutes. */
export const useMealsToday = (enabled = true) => useSummary<MealsToday>(['meals', 'today'], '/api/meals/today', { enabled, refetchMs: 5 * MIN });
export const useNextTrip = () => useSummary<TripNextView>(['trips', 'next'], '/api/trips/next', { refetchMs: 5 * MIN });
export const useMoneySummary = () => useSummary<MoneySummary>(['money', 'summary'], '/api/money/summary');
export const useHouseSummary = () => useSummary<HouseSummary>(['house', 'summary'], '/api/house/summary');
/** Battery levels move on their own, so this one is asked again every few minutes. */
export const useVehicleSummary = () => useSummary<VehicleSummary[]>(['vehicles', 'summary'], '/api/vehicles/summary', { refetchMs: 5 * MIN });

/* ───────── Wording shared by the cards ───────── */

/** "£1,240" — whole pounds for a figure to glance at. */
export const wholePounds = (n: number): string => `${n < 0 ? '−' : ''}£${Math.abs(Math.round(n)).toLocaleString('en-GB')}`;

/** "£12" or "£12.99" — a payment as it will leave the account. */
export const pounds = (n: number): string =>
  `${n < 0 ? '−' : ''}£${Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** "today", "tomorrow", "Thursday" (this week) or "Thu 17 Dec". */
export function dayName(date: IsoDate, now: Date): string {
  const d = parseISO(date);
  const days = differenceInCalendarDays(d, now);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days > 1 && days < 7) return format(d, 'EEEE');
  return format(d, d.getFullYear() === now.getFullYear() ? 'EEE d MMM' : 'd MMM yyyy');
}

/** "in 5 days", "in 6 weeks", "in 4 months", "2 weeks ago". */
export function inDays(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  const n = Math.abs(days);
  const text = n < 14 ? `${n} days` : n < 70 ? `${Math.round(n / 7)} weeks` : `${Math.round(n / 30.4)} months`;
  return days > 0 ? `in ${text}` : `${text} ago`;
}
