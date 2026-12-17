import { format, parseISO } from 'date-fns';
import type { IsoDate, LocalEvent, LocalEventCategory } from '@homewick/shared';
import { shortDay } from '../format';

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

const money = (n: number) => `£${Number.isInteger(n) ? n : n.toFixed(2)}`;

/** "Free", "£12", "£12–£30", or null when the source gives no price. */
export function localPrice(e: Pick<LocalEvent, 'free' | 'priceMin' | 'priceMax'>): string | null {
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
export function localTimes(e: Pick<LocalEvent, 'allDay' | 'startTime' | 'endTime' | 'startDate'>, fmt: (d: Date | string) => string): string | null {
  if (e.allDay || !e.startTime) return null;
  const at = (t: string) => fmt(parseISO(`${e.startDate}T${t}:00`)).trim();
  return e.endTime ? `${at(e.startTime)} – ${at(e.endTime)}` : at(e.startTime);
}

export const STATUS_LABEL: Record<LocalEvent['status'], string | null> = {
  scheduled: null,
  cancelled: 'Cancelled',
  postponed: 'Postponed',
  rescheduled: 'Rescheduled',
};
