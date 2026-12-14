import type { QueryClient } from '@tanstack/react-query';
import { addDays, addMinutes, format, parseISO } from 'date-fns';
import type { Category, ID, IsoDate, NearbyEvent, NearbyEventCategory, Suggestion, SuggestionAudience, SuggestionKind } from '@homewick/shared';
import { EVENT_CATEGORY_LABEL, KIND_LABEL, isIsoDate, priceRange, safeUrl, toIso } from './format';

/** What the "Add to calendar" sheet starts from; everything is editable there. */
export interface CalendarDraft {
  /** Changes whenever a different thing is being added, so the sheet resets. */
  key: string;
  title: string;
  date: IsoDate;
  /** Last day (inclusive) for all-day entries. */
  endDate: IsoDate;
  allDay: boolean;
  /** "HH:mm" local. */
  startTime: string;
  endTime: string;
  location: string;
  description: string;
  /** Lower-case names to look for among the family's categories, best first. */
  categoryHints: string[];
  audience: SuggestionAudience | null;
}

const EVENT_HINTS: Record<NearbyEventCategory, string[]> = {
  musical: ['musical', 'theatre', 'show', 'entertainment', 'social'],
  theatre: ['theatre', 'show', 'entertainment', 'social'],
  music: ['music', 'gig', 'concert', 'entertainment', 'social'],
  comedy: ['comedy', 'entertainment', 'social'],
  family: ['family', 'days out', 'day out', 'social'],
  sport: ['sport', 'social'],
  festival: ['festival', 'days out', 'day out', 'social'],
  film: ['film', 'cinema', 'entertainment', 'social'],
  other: ['event', 'entertainment', 'social'],
};

const KIND_HINTS: Record<SuggestionKind, string[]> = {
  'day-out': ['day out', 'days out', 'outing', 'trip'],
  evening: ['evening out', 'evening', 'night out', 'date night', 'social'],
  'night-away': ['night away', 'nights away', 'travel', 'holiday', 'trip'],
  'at-home': ['at home', 'home', 'family'],
  event: ["what's on", 'event', 'show', 'theatre', 'entertainment', 'social'],
  deal: ['deal', 'social'],
};

const DEFAULT_START = '10:00';
const DEFAULT_END = '16:00';

export function draftFromEvent(ev: NearbyEvent): CalendarDraft {
  const start = new Date(ev.start);
  const valid = !Number.isNaN(start.getTime());
  const startTime = valid ? format(start, 'HH:mm') : '19:30';
  // Providers send midnight when only the day is known.
  const allDay = !valid || startTime === '00:00';
  const date = isIsoDate(ev.date) ? ev.date : valid ? toIso(start) : toIso(new Date());
  const price = priceRange(ev.priceFrom, ev.priceTo, ev.currency);
  const url = safeUrl(ev.url);
  return {
    key: `event:${ev.id}`,
    title: ev.title,
    date,
    endDate: date,
    allDay,
    startTime: allDay ? '19:30' : startTime,
    endTime: allDay ? '22:00' : format(addMinutes(start, 150), 'HH:mm'),
    location: [ev.venue, ev.city].filter(Boolean).join(', '),
    description: [price ? `Price: ${price}` : null, url ? `Tickets: ${url}` : null].filter(Boolean).join('\n'),
    categoryHints: [EVENT_CATEGORY_LABEL[ev.category].toLowerCase(), ...EVENT_HINTS[ev.category]],
    audience: null,
  };
}

// Use a loaded show's actual start time and venue from either Today or Discover.
export function suggestionDraft(qc: QueryClient, s: Suggestion): CalendarDraft {
  if (s.nearbyEventId) {
    for (const [, list] of qc.getQueriesData<NearbyEvent[]>({ queryKey: ['discover', 'events'] })) {
      const nearby = list?.find((event) => event.id === s.nearbyEventId);
      if (nearby) return draftFromSuggestion(s, nearby);
    }
  }
  return draftFromSuggestion(s);
}

/** `nearby` is the event a suggestion wraps, when we happen to have it loaded. */
export function draftFromSuggestion(s: Suggestion, nearby?: NearbyEvent): CalendarDraft {
  const links = s.links
    .map((l) => ({ label: l.label, url: safeUrl(l.url) }))
    .filter((l): l is { label: string; url: string } => l.url !== null)
    .map((l) => `${l.label}: ${l.url}`);
  const description = [s.description, ...links].filter(Boolean).join('\n');
  const audienceHints = s.audience === 'couple' ? ['social'] : ['family', 'social'];
  const hints = [KIND_LABEL[s.kind].toLowerCase(), ...KIND_HINTS[s.kind], ...audienceHints];

  if (nearby) {
    const base = draftFromEvent(nearby);
    return { ...base, key: `suggestion:${s.id}`, title: s.title || base.title, description: [s.description, base.description].filter(Boolean).join('\n'), categoryHints: [...base.categoryHints, ...hints], audience: s.audience };
  }

  const date = isIsoDate(s.date) ? s.date : toIso(new Date());
  const puzzle = s.id === 'idea-jigsaw';
  const timed = puzzle || s.kind === 'evening';
  return {
    key: `suggestion:${s.id}`,
    title: s.title,
    date,
    endDate: s.kind === 'night-away' ? toIso(addDays(parseISO(date), 1)) : date,
    allDay: !timed,
    startTime: timed ? '19:00' : DEFAULT_START,
    endTime: puzzle ? '19:20' : timed ? '22:00' : DEFAULT_END,
    location: '',
    description,
    categoryHints: hints,
    audience: s.audience,
  };
}

/** The family's category whose name best matches the hints, if any. */
export function pickCategory(categories: Category[], hints: string[]): ID | null {
  const named = categories.map((c) => ({ id: c.id, name: c.name.trim().toLowerCase() }));
  for (const hint of hints) {
    const exact = named.find((c) => c.name === hint);
    if (exact) return exact.id;
  }
  for (const hint of hints) {
    const partial = named.find((c) => c.name.includes(hint) || (c.name.length >= 4 && hint.includes(c.name)));
    if (partial) return partial.id;
  }
  return null;
}
