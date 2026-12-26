/**
 * The planner's own view of a place, event or idea, whatever it came from: the regional catalogue, the
 * household's own OpenStreetMap source, Discover's local events, built-in ideas, or saved ideas.
 * Text fields are provider data: shown as text, never treated as instructions.
 */
import type { PlanTravelMode } from '@homewick/shared';

export type PlaceKind = 'place' | 'event' | 'seasonal' | 'at-home' | 'lead';
export type Tri = 'yes' | 'leashed' | 'limited' | 'no' | 'unknown';

export interface PlacePrice {
  amountMinor: number;
  currency: string;
  basis: 'adult' | 'child' | 'concession' | 'person' | 'group' | 'vehicle' | 'parking';
  groupSize?: number;
  evidence: 'provider' | 'official-site';
  checkedAt: string;
}

export interface PlaceRights {
  attribution: string | null;
  aiSummaries: boolean;
  spokenBriefings: boolean;
  cacheMaxMinutes: number;
  redistribution: boolean;
}

/** Open-data facts the regional catalogue adds to OpenStreetMap places (0.9.3). Absent means not known. */
export interface PlaceExtras {
  /** The OpenStreetMap feature, e.g. "amenity=restaurant". */
  osmTag: string | null;
  /** Only what OpenStreetMap records: true / false; a missing key is not known (never "no"). */
  facilities: Partial<Record<'highchair' | 'changingTable' | 'kidsArea' | 'outdoorSeating' | 'toilets' | 'servesFood', boolean>>;
  cuisine: string[];
  /** Food Standards Agency rating as given, with the date it was given (Open Government Licence). */
  hygiene: { rating: string; date: string; scheme: 'FHRS' | 'FHIS'; url: string } | null;
  /** Has an English Wikipedia article (via Wikidata or OSM's own tag): a day out in itself. */
  notable: boolean;
  /** Wikidata's label and short description (CC0). */
  wikidata: { label: string | null; description: string | null } | null;
}

export interface PlannerPlace {
  id: string;
  provider: string;
  /** Shown to people as the data source. */
  providerLabel: string;
  kind: PlaceKind;
  name: string;
  categories: string[];
  latitude: number | null;
  longitude: number | null;
  accuracy: 'exact' | 'approximate' | 'area' | 'none';
  town: string | null;
  openingHours: string | null;
  seasonalMonths: number[] | null;
  typicalMinutes: { min: number; max: number; basis: 'provider' | 'category-default' };
  indoor: boolean | null;
  fee: 'free' | 'paid' | 'donation' | 'unknown';
  prices: PlacePrice[];
  dogs: 'yes' | 'leashed' | 'no' | 'unknown';
  wheelchair: 'yes' | 'limited' | 'no' | 'unknown';
  ageMin: number | null;
  parking: { available: boolean | null; feeKnown: boolean };
  website: string | null;
  bookingUrl: string | null;
  evidenceUrl: string | null;
  status: 'open' | 'temporarily-closed' | 'closed' | 'cancelled' | 'postponed';
  rights: PlaceRights;
  lastCheckedAt: string | null;
  freshness: 'fresh' | 'stale' | 'unknown';
  /** Timed events: UTC instants. */
  event: { start: string; end: string | null; allDay: boolean; placeId: string | null; priceIncluded: boolean; performances?: string[]; /** A listing that runs for a few days, open the same hours on each. */ daily?: boolean } | null;
  /** Seasonal opportunities: local dates. */
  season: { from: string; to: string } | null;
  /** The part of every year an idea is for, as "MM-DD" to "MM-DD" (may wrap the new year). */
  yearly?: { from: string; to: string } | null;
  /** For at-home ideas and leads. */
  description: string | null;
  /** Hygiene rating, family facilities, notability (regional catalogue places only). */
  extras?: PlaceExtras;
  /** The Discover listing this event is (its event id), when Discover holds it: plans show its card (0.9.4). */
  listingId?: string | null;
}

/** Categories that mean walking a fair way. */
export const WALKING = new Set(['walk', 'woodland', 'beach', 'scenic', 'park', 'farm']);
/** Categories that are mostly indoors and low effort. */
export const GENTLE = new Set(['museum', 'gallery', 'cafe', 'food', 'cinema', 'theatre', 'workshop', 'accessible-route', 'heritage']);
export const MEAL = new Set(['cafe', 'food']);

export const CATEGORY_LABEL: Record<string, string> = {
  walk: 'walks', beach: 'beaches', scenic: 'views', woodland: 'woodland', park: 'parks', 'accessible-route': 'level routes',
  picnic: 'picnics', stargazing: 'stargazing', heritage: 'heritage', animals: 'wildlife', museum: 'museums', farm: 'farms',
  market: 'markets', cafe: 'cafés', workshop: 'making things', sport: 'sport', swimming: 'swimming', community: 'community groups',
  volunteering: 'volunteering', 'rainy-day': 'rainy-day trips', playground: 'playgrounds', gallery: 'galleries', cinema: 'films',
  theatre: 'theatre', food: 'food', shop: 'browsing shops',
};

/** Typical visit length by category when a source gives none (labelled as a default). */
export const DEFAULT_MINUTES: Record<string, [number, number]> = {
  walk: [60, 120], beach: [60, 150], scenic: [30, 60], woodland: [60, 120], park: [45, 120], 'accessible-route': [30, 60],
  picnic: [45, 90], stargazing: [45, 90], heritage: [60, 120], animals: [120, 210], museum: [75, 150], farm: [90, 150],
  market: [45, 90], cafe: [45, 60], food: [45, 75], workshop: [90, 150], sport: [60, 120], swimming: [60, 90],
  community: [60, 120], volunteering: [120, 180], playground: [30, 75], gallery: [60, 90], cinema: [120, 150], theatre: [150, 180], shop: [45, 90],
};

export function isMealPlace(p: PlannerPlace): boolean {
  return p.categories.some((c) => MEAL.has(c)) && !p.categories.some((c) => c === 'animals' || c === 'museum');
}

export const TRANSPORT_LABEL: Record<PlanTravelMode, string> = { car: 'by car', 'public-transport': 'by bus or train', walk: 'on foot', cycle: 'by bike' };
