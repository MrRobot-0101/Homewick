import type { NearbyPlace, PlaceGroup, PlaceOpening } from '@homewick/shared';
import { formatStored } from '../../../lib/storedDate';
import { safeUrl } from '../format';

export const PLACE_GROUP_EMOJI: Record<PlaceGroup, string> = {
  'cinema-theatre': '🎬',
  museums: '🏛️',
  outdoors: '🌳',
  sport: '🏊',
  'indoor-fun': '🎳',
  food: '🍽️',
  shops: '🛍️',
  clubs: '🎨',
};

/** A household "HH:mm" in the family's own clock. */
export function clockText(hhmm: string, timeFormat: '12h' | '24h'): string {
  if (timeFormat !== '12h') return hhmm;
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h % 24 < 12 ? 'am' : 'pm'}`;
}

export function openingText(o: PlaceOpening, timeFormat: '12h' | '24h'): string {
  if (o.state === 'open') return o.closes ? `Open now · closes ${clockText(o.closes, timeFormat)}` : 'Open now';
  if (o.state === 'opens-later') return `Opens today at ${clockText(o.opens, timeFormat)}`;
  return o.state === 'closed-now' ? 'Closed now' : 'Closed today';
}

/** What a "best for you now" card must say about the day it is about. Nothing when the hours are known. */
export function plannedText(hours: NearbyPlace['plannedHours'], tomorrow: boolean): string | null {
  if (hours === 'unlisted') return 'Opening times not listed, check first';
  if (hours === 'holiday') return 'Hours may differ on a bank holiday, check first';
  if (hours === 'unsure') return 'Opening times may differ, check first';
  // Today's line already says so.
  return hours === 'closed' && tomorrow ? 'Closed tomorrow' : null;
}

export const PRICE_TEXT: Record<NonNullable<NearbyPlace['price']>, string> = { free: 'Free', paid: 'Paid', donation: 'Free (donations welcome)' };

/** The short facts on a card: only what the source says. */
export function factsOf(p: NearbyPlace): string[] {
  const facts: string[] = [];
  if (p.indoor === true) facts.push('Indoors');
  if (p.wheelchair) facts.push(p.wheelchair === 'yes' ? 'Wheelchair access' : p.wheelchair === 'limited' ? 'Limited wheelchair access' : 'No wheelchair access');
  if (p.dogs) facts.push(p.dogs === 'yes' ? 'Dogs welcome' : p.dogs === 'leashed' ? 'Dogs on leads' : 'No dogs');
  return [...facts, ...p.facilities];
}

export function hygieneText(h: NonNullable<NearbyPlace['hygiene']>): string {
  return `Food hygiene rating ${h.rating}${/^\d$/.test(h.rating) ? ' out of 5' : ''} (rated ${formatStored(h.date, 'd MMM yyyy')})`;
}

/** The website when the place has one, else a map search for it by name. */
export function cinemaLink(p: NearbyPlace): { href: string; text: 'Website' | 'Find on a map' } {
  const site = safeUrl(p.website);
  if (site) return { href: site, text: 'Website' };
  // Without a town a search by name could land anywhere: go by where it is.
  return { href: p.town ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${p.name}, ${p.town}`)}` : p.mapUrl, text: 'Find on a map' };
}

/** A reason as the card shows it, with any time in the family's own clock. */
export const reasonText = (reason: string, timeFormat: '12h' | '24h'): string => reason.replace(/\b\d\d:\d\d\b/, (t) => clockText(t, timeFormat));
