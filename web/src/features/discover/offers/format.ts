import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { Offer } from '@homewick/shared';
import { formatDistance, formatMoney } from '../format';
import { formatStored } from '../../../lib/storedDate';

export { formatMoney };

const day = (iso: string) => formatStored(iso, 'EEE d MMM');
export const dayYear = (iso: string) => formatStored(iso, 'd MMM yyyy');

export function dateRange(a: string, b: string | null): string {
  if (!b || b === a) return day(a);
  return `${day(a)} – ${day(b)}`;
}

/** "Ends in 3 days" etc. for a date-only end (the last day it can be used). */
export function endsLabel(iso: string, today = new Date()): { label: string; urgent: boolean } {
  const days = differenceInCalendarDays(parseISO(iso), today);
  if (days < 0) return { label: `Ended ${dayYear(iso)}`, urgent: false };
  if (days === 0) return { label: 'Ends today', urgent: true };
  if (days === 1) return { label: 'Ends tomorrow', urgent: true };
  if (days <= 7) return { label: `Ends in ${days} days`, urgent: days <= 3 };
  return { label: `Ends ${dayYear(iso)}`, urgent: false };
}

/** "Use from 6 Jan 2027", while an offer cannot be used yet. */
export function useFromLabel(bookFrom: string | null, today = new Date()): string | null {
  return bookFrom && differenceInCalendarDays(parseISO(bookFrom), today) > 0 ? `Use from ${dayYear(bookFrom)}` : null;
}

export function releaseLabel(iso: string): string {
  return format(new Date(iso), "EEE d MMM 'at' HH:mm");
}

export function checkedLabel(iso: string | null): string | null {
  if (!iso) return null;
  return format(new Date(iso), 'd MMM yyyy');
}

/** The price line: "Free", "£19 a person", "£59.95 for 2", "From £22". */
export function priceText(o: Offer): string | null {
  if (o.free) return 'Free';
  if (o.discountedPrice === null) return null;
  const money = formatMoney(o.discountedPrice, o.currency);
  const from = o.priceText && /^from$/i.test(o.priceText) ? 'From ' : '';
  if (o.pricePer === 'person') return `${from}${money} a person`;
  if (o.pricePer === 'group' && o.groupSize) return `${from}${money} for ${o.groupSize}`;
  return `${from}${money}`;
}

/** Whose "was" figure this is, in words ("Wowcher's 'was' price"). */
export function wasLabel(o: Offer): string {
  return `${o.provider || 'The provider'}’s own “was” price`;
}

export function distanceText(o: Offer, units: 'metric' | 'imperial' = 'metric'): string | null {
  if (o.distanceKm === null) return null;
  if (units === 'imperial') {
    const miles = formatDistance(o.distanceKm, units)!;
    if (miles === 'Under a mile') return 'Under a mile away';
    return `${o.distanceApprox ? 'about ' : ''}${miles} away`;
  }
  const km = o.distanceKm < 10 ? o.distanceKm.toFixed(1) : String(Math.round(o.distanceKm));
  return `${o.distanceApprox ? 'about ' : ''}${km} km away`;
}
