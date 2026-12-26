import { addDays, differenceInCalendarDays, endOfMonth, format, getDay, isValid, parseISO } from 'date-fns';
import type { DealKind, IsoDate, NearbyEventCategory, SuggestionAudience, SuggestionKind } from '@homewick/shared';
import { formatStored } from '../../lib/storedDate';

/* ───────── Dates ───────── */

export const toIso = (d: Date): IsoDate => format(d, 'yyyy-MM-dd');

export function isIsoDate(s: string | null | undefined): s is IsoDate {
  return !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && isValid(parseISO(s));
}

/** "Today", "Tomorrow" or "Sat 12 Dec". */
export function shortDay(date: IsoDate, today: IsoDate = toIso(new Date())): string {
  const diff = differenceInCalendarDays(parseISO(date), parseISO(today));
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  return formatStored(date, 'EEE d MMM');
}

export type RangeKey = 'weekend' | 'week' | 'month' | 'custom';
export const RANGE_KEYS: RangeKey[] = ['weekend', 'week', 'month', 'custom'];

/** Resolve a quick pick to inclusive IsoDate bounds. */
export function rangeFor(key: Exclude<RangeKey, 'custom'>, now: Date = new Date()): { from: IsoDate; to: IsoDate } {
  if (key === 'weekend') {
    const day = getDay(now); // 0 = Sunday
    if (day === 0) return { from: toIso(now), to: toIso(now) };
    const saturday = addDays(now, 6 - day);
    return { from: toIso(saturday), to: toIso(addDays(saturday, 1)) };
  }
  if (key === 'month') return { from: toIso(now), to: toIso(endOfMonth(now)) };
  return { from: toIso(now), to: toIso(addDays(now, 6)) };
}

/** How long a deal has left. Null when it has no expiry. */
export function expiryInfo(expiresAt: string | null, now: Date = new Date()): { label: string; urgent: boolean; expired: boolean } | null {
  if (!expiresAt) return null;
  const end = new Date(expiresAt);
  if (Number.isNaN(end.getTime())) return null;
  if (end.getTime() < now.getTime()) return { label: 'Ended', urgent: false, expired: true };
  const days = differenceInCalendarDays(end, now);
  if (days <= 0) return { label: 'Ends today', urgent: true, expired: false };
  if (days === 1) return { label: 'Ends tomorrow', urgent: true, expired: false };
  if (days <= 7) return { label: `Ends in ${days} days`, urgent: days <= 3, expired: false };
  return { label: `Ends ${format(end, 'd MMM')}`, urgent: false, expired: false };
}

/* ───────── Money & distance ───────── */

export function formatMoney(amount: number, currency: string): string {
  const digits = Number.isInteger(amount) ? 0 : 2;
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency: currency || 'GBP', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(amount);
  } catch {
    return `${amount.toFixed(digits)} ${currency}`.trim();
  }
}

/** "£25–£85", "From £25", "£40", "Free" — or null when no price is known. */
export function priceRange(from: number | null, to: number | null, currency: string): string | null {
  if (from === null && to === null) return null;
  if (from !== null && to !== null) {
    if (to > from) return `${formatMoney(from, currency)}–${formatMoney(to, currency)}`;
    return from === 0 ? 'Free' : formatMoney(from, currency);
  }
  if (from !== null) return from === 0 ? 'Free' : `From ${formatMoney(from, currency)}`;
  return `Up to ${formatMoney(to as number, currency)}`;
}

/** Whole-number percentage saved, or null when there is no genuine saving. */
export function savingPercent(price: number | null, wasPrice: number | null): number | null {
  if (price === null || wasPrice === null || wasPrice <= 0 || price >= wasPrice) return null;
  const pct = Math.round((1 - price / wasPrice) * 100);
  return pct >= 1 ? pct : null;
}

export function formatDistance(km: number | null, units: 'metric' | 'imperial' = 'metric'): string | null {
  if (km === null || !Number.isFinite(km)) return null;
  const value = units === 'imperial' ? km * 0.621371 : km;
  const unit = units === 'imperial' ? (Math.round(value) === 1 ? 'mile' : 'miles') : 'km';
  if (value < 1) return units === 'imperial' ? 'Under a mile' : 'Under 1 km';
  return `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)} ${unit}`;
}

/* ───────── Links ───────── */

/** Feed and provider URLs are untrusted: only ever follow http(s). */
export function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url, window.location.origin);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/* ───────── Labels ───────── */

export const KIND_LABEL: Record<SuggestionKind, string> = {
  'day-out': 'Day out',
  evening: 'Evening out',
  'night-away': 'Night away',
  'at-home': 'At home',
  event: "What's on",
  deal: 'Deal',
};

/** Token colours (not hard-coded values) so both themes stay right. */
export const KIND_COLOR: Record<SuggestionKind, string> = {
  'day-out': 'var(--success)',
  evening: 'var(--accent)',
  'night-away': 'var(--info)',
  'at-home': 'var(--warning)',
  event: 'var(--accent-2)',
  deal: 'var(--danger)',
};

export const KIND_EMOJI: Record<SuggestionKind, string> = {
  'day-out': '🧺',
  evening: '🌆',
  'night-away': '🛏️',
  'at-home': '🏡',
  event: '🎟️',
  deal: '🏷️',
};

export const AUDIENCE_LABEL: Record<SuggestionAudience, string> = {
  family: 'Family',
  couple: 'Couple',
  kids: 'Kids',
  anyone: 'Everyone',
};

export const EVENT_CATEGORY_LABEL: Record<NearbyEventCategory, string> = {
  musical: 'Musical',
  theatre: 'Theatre',
  music: 'Music',
  comedy: 'Comedy',
  family: 'Family',
  sport: 'Sport',
  festival: 'Festival',
  film: 'Film',
  other: 'Event',
};

export const EVENT_CATEGORY_EMOJI: Record<NearbyEventCategory, string> = {
  musical: '🎶',
  theatre: '🎭',
  music: '🎸',
  comedy: '🎤',
  family: '🎪',
  sport: '🏟️',
  festival: '🎉',
  film: '🎬',
  other: '🎟️',
};

export const DEAL_KIND_LABEL: Record<DealKind, string> = {
  'night-away': 'Night away',
  'day-out': 'Day out',
  dining: 'Dining',
  theatre: 'Theatre',
  other: 'Deal',
};

export const DEAL_KIND_EMOJI: Record<DealKind, string> = {
  'night-away': '🛏️',
  'day-out': '🎡',
  dining: '🍽️',
  theatre: '🎭',
  other: '🏷️',
};
