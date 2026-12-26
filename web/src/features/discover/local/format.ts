import { format, parseISO } from 'date-fns';
import type { IsoDate, LocalEvent, LocalEventCategory, LocalEventShowing } from '@homewick/shared';
import { formatMoney, shortDay } from '../format';

export const LOCAL_CATEGORY_LABEL: Record<LocalEventCategory, string> = {
  'food-drink': 'Food & drink',
  'markets-crafts': 'Markets & crafts',
  music: 'Live music',
  'comedy-theatre': 'Comedy & theatre',
  'car-shows': 'Car shows',
  'fireworks-illuminations': 'Fireworks & illuminations',
  'christmas-seasonal': 'Christmas & seasonal',
  'festivals-carnivals': 'Festivals & carnivals',
  outdoor: 'Outdoors',
  family: 'Family days out',
  'sports-exhibitions': 'Sport & exhibitions',
  community: 'Community',
  cinema: 'Cinema',
  workshops: 'Workshops & classes',
  free: 'Free',
  'date-night': 'Date night',
};

export const LOCAL_CATEGORY_EMOJI: Record<LocalEventCategory, string> = {
  'food-drink': '🍽️',
  'markets-crafts': '🧺',
  music: '🎵',
  'comedy-theatre': '🎭',
  'car-shows': '🚗',
  'fireworks-illuminations': '🎆',
  'christmas-seasonal': '🎄',
  'festivals-carnivals': '🎪',
  outdoor: '🌳',
  family: '👨‍👩‍👧',
  'sports-exhibitions': '🏟️',
  community: '🤝',
  cinema: '🎬',
  workshops: '🧶',
  free: '🆓',
  'date-night': '🥂',
};

export const ALL_LOCAL_CATEGORIES = Object.keys(LOCAL_CATEGORY_LABEL) as LocalEventCategory[];

/** The most telling category for the card's kicker and fallback picture ("free" and "date night" are badges). */
export function mainCategory(e: Pick<LocalEvent, 'categories'>): LocalEventCategory {
  return e.categories.find((c) => c !== 'free' && c !== 'date-night' && c !== 'community') ?? e.categories[0] ?? 'community';
}

/**
 * Headings for the Events list grouped by category. Each event sits under one heading: the first of these, in
 * `PRIORITY` order, that its categories match ("LEGO Club" is family and community: Family & kids). Films are cinema
 * only. Shown in `ORDER`.
 */
export type EventGroup = 'cinema' | 'family' | 'workshops' | 'shows' | 'community' | 'sport' | 'food' | 'other';
export const EVENT_GROUP_LABEL: Record<EventGroup, string> = {
  cinema: 'Cinema',
  family: 'Family & kids',
  workshops: 'Workshops & classes',
  shows: 'Music, comedy & theatre',
  community: 'Community',
  sport: 'Sport & exhibitions',
  food: 'Food & drink',
  other: 'Other',
};
export const EVENT_GROUP_ORDER: EventGroup[] = ['cinema', 'family', 'workshops', 'shows', 'community', 'sport', 'food', 'other'];
const GROUP_MATCH: [EventGroup, LocalEventCategory[]][] = [
  ['cinema', ['cinema']],
  ['family', ['family']],
  ['workshops', ['workshops']],
  ['food', ['food-drink']],
  ['sport', ['sports-exhibitions']],
  ['shows', ['music', 'comedy-theatre']],
  ['community', ['community']],
];

export function eventGroup(e: Pick<LocalEvent, 'categories'>): EventGroup {
  for (const [g, cats] of GROUP_MATCH) if (e.categories.some((c) => cats.includes(c))) return g;
  return 'other';
}

/** Events in their groups, in heading order, each group keeping the list's own (date) order. Empty groups left out. */
export function groupEvents<T extends Pick<LocalEvent, 'categories'>>(events: T[]): { group: EventGroup; events: T[] }[] {
  const by = new Map<EventGroup, T[]>();
  for (const e of events) {
    const g = eventGroup(e);
    by.set(g, [...(by.get(g) ?? []), e]);
  }
  return EVENT_GROUP_ORDER.filter((g) => by.has(g)).map((g) => ({ group: g, events: by.get(g)! }));
}

/** "Free", "£12", "£12–£30", or null when the source gives no price. */
export function localPrice(e: Pick<LocalEvent, 'free' | 'priceMin' | 'priceMax' | 'currency'>): string | null {
  const money = (n: number) => formatMoney(n, e.currency);
  if (e.free) return 'Free';
  if (e.priceMin === null) return null;
  if (e.priceMax !== null && e.priceMax > e.priceMin) return `${money(e.priceMin)}–${money(e.priceMax)}`;
  return `From ${money(e.priceMin)}`;
}

/** "Sat 12 Dec", "Today", or a run: "Fri 4 Dec – Sun 3 Jan". */
export function localDays(e: Pick<LocalEvent, 'startDate' | 'endDate'>, today: IsoDate): string {
  if (e.startDate === e.endDate) return shortDay(e.startDate, today);
  const a = parseISO(e.startDate);
  const b = parseISO(e.endDate);
  if (e.startDate <= today) return `On now · until ${format(b, 'EEE d MMM')}`;
  const sameMonth = a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
  return `${format(a, sameMonth ? 'EEE d' : 'EEE d MMM')} – ${format(b, 'EEE d MMM')}`;
}

/** "19:30" (or "7:30pm") start, with the finish when known. */
export function localTimes(e: Pick<LocalEvent, 'allDay' | 'startTime' | 'endTime' | 'startDate' | 'times'>, fmt: (d: Date | string) => string): string | null {
  if (e.allDay || !e.startTime) return null;
  const at = (t: string) => fmt(parseISO(`${e.startDate}T${t}:00`)).trim();
  // A session that runs more than once that day: each start.
  if (e.times && e.times.length > 1) return e.times.map(at).join(', ');
  return e.endTime ? `${at(e.startTime)} – ${at(e.endTime)}` : at(e.startTime);
}

export const STATUS_LABEL: Record<LocalEvent['status'], string | null> = {
  scheduled: null,
  cancelled: 'Cancelled',
  postponed: 'Postponed',
  rescheduled: 'Rescheduled',
};

/** "Larkmoor Odeon · Fernby": the venue, with its town unless the venue's name already says it. */
export function placeOf(venue: string, town: string): string {
  return [venue, town && !venue.includes(town) ? town : null].filter(Boolean).join(' · ');
}

/** How many different places a card covers. Same-named venues in different towns count as two. */
export function placeCount(e: Pick<LocalEvent, 'venue' | 'town' | 'alsoAt'>): number {
  return new Set([e, ...(e.alsoAt ?? [])].map((s) => `${s.venue.toLowerCase()}|${s.town.toLowerCase()}`)).size;
}

/** A listing folded under a card, as a whole listing (so the calendar sheet, Save and Hide can treat it as one). */
export function asListing(lead: LocalEvent, s: LocalEventShowing): LocalEvent {
  const { alsoAt: _alsoAt, ...rest } = lead;
  void _alsoAt;
  return {
    ...rest,
    id: s.id,
    title: s.title,
    format: s.format,
    venue: s.venue,
    town: s.town,
    startDate: s.startDate,
    endDate: s.endDate,
    startTime: s.startTime,
    endTime: s.endTime,
    allDay: s.allDay,
    distanceKm: s.distanceKm,
    distanceApprox: s.distanceApprox,
    free: s.free,
    priceMin: s.priceMin,
    priceMax: s.priceMax,
    currency: s.currency,
    sources: s.sources,
    credits: s.credits,
    url: s.url,
    bookingUrl: s.bookingUrl,
    status: s.status,
    saved: s.saved,
    calendarEventId: s.calendarEventId,
  };
}

/**
 * Every listing a card stands for (its lead and the others): nearest venue first (one with no known distance last),
 * then soonest. A card with no others gives just itself.
 */
export function listingsOf(e: LocalEvent): LocalEvent[] {
  if (!e.alsoAt?.length) return [e];
  const { alsoAt: _others, ...self } = e;
  void _others;
  const all: LocalEvent[] = [self, ...e.alsoAt.map((s) => asListing(e, s))];
  const km = (l: LocalEvent) => l.distanceKm ?? Number.MAX_VALUE;
  return all.sort((a, b) => km(a) - km(b) || a.startDate.localeCompare(b.startDate) || (a.startTime ?? '').localeCompare(b.startTime ?? '') || a.venue.localeCompare(b.venue));
}

/** Keep hide and its Undo in a single transaction (the API accepts up to 100 IDs). */
export function hideBatch(listings: Pick<LocalEvent, 'id'>[]) {
  const ids = listings.slice(0, 100).map((l) => l.id);
  return { ids, label: ids.length < listings.length ? `Hide first ${ids.length}` : `Hide all ${ids.length}` };
}
