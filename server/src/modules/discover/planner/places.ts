/**
 * Turning every source into planner places, keeping each source's rights with the data.
 *
 * - Regional catalogue items (Homewick Cloud) and the household's own OpenStreetMap places: `fromRegionalItem`.
 * - Discover's local events (the household's licensed listings): `fromLocalEvent`. Their AI and speech rights
 *   come from the provider registry, exactly as Discover's own Ember tools use them.
 * - Built-in at-home ideas (Discover's catalogue): `atHomeIdeas`.
 * - Saved ideas (bucket list, date ideas): `savedLeads`, shown only as clearly labelled leads.
 *
 * Nothing here invents a venue, price, distance or time. A missing value stays missing.
 */
import type { LocalEvent } from '@homewick/shared';
import { addDays } from '../../../core/util.js';
import { CATALOGUE } from '../catalogue.js';
import { DEFAULT_MINUTES, SPOT_KINDS, type PlaceExtras, type PlacePrice, type PlaceRights, type PlannerPlace, type SpotKind } from './model.js';

/** One item of a `regional-catalogue/1.0` bundle (see the contract). Unknown fields are ignored. */
export interface RegionalItem {
  id: string;
  type: 'place' | 'event' | 'seasonal';
  provider: string;
  name: string;
  categories: string[];
  location: { lat: number; lon: number; accuracy: 'exact' | 'approximate' | 'area'; town: string; postcode?: string | null };
  evidenceUrl: string | null;
  website?: string | null;
  lastCheckedAt: string;
  status: PlannerPlace['status'];
  rights: PlaceRights;
  openingHours?: string | null;
  seasonalMonths?: number[] | null;
  typicalMinutes?: { min: number; max: number; basis: 'provider' | 'category-default' };
  indoor?: boolean | null;
  fee?: PlannerPlace['fee'];
  prices?: PlacePrice[];
  dogs?: PlannerPlace['dogs'];
  wheelchair?: PlannerPlace['wheelchair'];
  ageMin?: number | null;
  parking?: { available: boolean | null; feeKnown: boolean };
  allDay?: boolean;
  start?: string;
  end?: string | null;
  placeId?: string | null;
  priceIncluded?: boolean;
  fromDate?: string;
  toDate?: string;
  note?: string;
  /** Where an event's details came from: the venue's name and the provider's "update this listing" page. */
  provenance?: { provider?: string; venue?: string | null; updateUrl?: string | null }[];
  /** Every showing with a known time (catalogue 0.9.3), UTC instants. */
  performances?: unknown[];
  /** Additive fields (catalogue 0.9.3 enrichment; see PlaceExtras). */
  osmTag?: string;
  facilities?: Record<string, unknown>;
  cuisine?: unknown[];
  hygiene?: { rating?: unknown; date?: unknown; scheme?: unknown; url?: unknown } | null;
  notable?: boolean;
  wikidata?: { label?: unknown; description?: unknown } | null;
  /** `regional-catalogue/1.1`, all optional: places. */
  placeKind?: unknown;
  label?: unknown;
  unnamed?: unknown;
  areaHa?: unknown;
  chain?: unknown;
  /** `regional-catalogue/1.1`: dated classes and sessions. */
  ageMax?: unknown;
  credit?: { name?: unknown; url?: unknown; licenceUrl?: unknown } | null;
}

/** The facts contract 1.1 adds to a place, each kept only in the shape agreed (provider data is untrusted). */
function placeFacts(item: RegionalItem): Pick<PlannerPlace, 'placeKind' | 'label' | 'unnamed' | 'areaHa' | 'chain'> {
  const label = typeof item.label === 'string' ? clean(item.label, 30) : '';
  return {
    ...(typeof item.placeKind === 'string' && SPOT_KINDS.has(item.placeKind) ? { placeKind: item.placeKind as SpotKind } : {}),
    ...(label ? { label } : {}),
    ...(item.unnamed === true ? { unnamed: true } : {}),
    ...(typeof item.areaHa === 'number' && Number.isFinite(item.areaHa) && item.areaHa > 0 && item.areaHa < 1e6 ? { areaHa: item.areaHa } : {}),
    ...(item.chain === true ? { chain: true } : {}),
  };
}

/** The publisher of a session, with its dataset page and licence. Null unless all three are there: it must be shown. */
export function publisherCredit(item: RegionalItem): { name: string; url: string; licenceUrl: string } | null {
  const c = item.credit;
  if (!c || typeof c.name !== 'string') return null;
  const name = clean(c.name, 120);
  const url = https(typeof c.url === 'string' ? c.url : null);
  const licenceUrl = https(typeof c.licenceUrl === 'string' ? c.licenceUrl : null);
  return name && url && licenceUrl ? { name, url, licenceUrl } : null;
}

const FACILITY_KEYS = ['highchair', 'changingTable', 'kidsArea', 'outdoorSeating', 'toilets', 'servesFood'] as const;
const HYGIENE_RATINGS = new Set(['0', '1', '2', '3', '4', '5', 'Pass', 'Pass and Eat Safe', 'Improvement Required']);

/** The catalogue's open-data extras, validated (provider data is untrusted). Undefined when there are none. */
export function extrasOf(item: RegionalItem): PlaceExtras | undefined {
  const facilities: PlaceExtras['facilities'] = {};
  if (item.facilities && typeof item.facilities === 'object') for (const k of FACILITY_KEYS) if (typeof item.facilities[k] === 'boolean') facilities[k] = item.facilities[k] as boolean;
  const cuisine = Array.isArray(item.cuisine) ? item.cuisine.filter((c): c is string => typeof c === 'string' && /^[a-z_]{2,30}$/.test(c)).slice(0, 5) : [];
  const h = item.hygiene;
  const hygiene =
    h && typeof h.rating === 'string' && HYGIENE_RATINGS.has(h.rating) && typeof h.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(h.date)
      ? { rating: h.rating, date: h.date, scheme: (h.scheme === 'FHIS' ? 'FHIS' : 'FHRS') as 'FHRS' | 'FHIS', url: https(typeof h.url === 'string' ? h.url : null) ?? 'https://ratings.food.gov.uk/' }
      : null;
  const w = item.wikidata;
  const wikidata = w && (typeof w.label === 'string' || typeof w.description === 'string')
    ? { label: typeof w.label === 'string' ? clean(w.label, 120) : null, description: typeof w.description === 'string' ? clean(w.description, 160) : null }
    : null;
  const osmTag = typeof item.osmTag === 'string' && /^[a-z_]{2,20}(=[a-z_]{2,30})?$/.test(item.osmTag) ? item.osmTag : null;
  const notable = item.notable === true;
  if (!osmTag && !Object.keys(facilities).length && !cuisine.length && !hygiene && !notable && !wikidata) return undefined;
  return { osmTag, facilities, cuisine, hygiene, notable, wikidata };
}

export const PROVIDER_LABEL: Record<string, string> = {
  'osm-overpass': 'OpenStreetMap',
  'os-greenspace': 'OS Open Greenspace',
  overture: 'Overture Maps',
  openactive: 'OpenActive',
  'builtin-seasonal': 'Homewick',
  datathistle: 'Data Thistle',
  fixture: 'Sample data',
  demo: 'Sample data',
};

const https = (u: string | null | undefined): string | null => (typeof u === 'string' && /^https:\/\/[^\s]+$/.test(u) ? u : null);
const clean = (s: string, max = 200): string => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function defaultMinutes(categories: string[]): { min: number; max: number; basis: 'category-default' } {
  for (const c of categories) {
    const d = Object.hasOwn(DEFAULT_MINUTES, c) ? DEFAULT_MINUTES[c] : undefined;
    if (d) return { min: d[0], max: d[1], basis: 'category-default' };
  }
  return { min: 60, max: 120, basis: 'category-default' };
}

const isTime = (v: unknown): boolean => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const textOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Validates loosely and converts. Returns null for anything malformed (provider data is untrusted). */
export function fromRegionalItem(item: RegionalItem, staleAfter: string | null, now: Date): PlannerPlace | null {
  if (!item || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.provider !== 'string' || !item.location) return null;
  // An event needs times that can be read, and a status or season dates that are not words are not guessed at.
  if (item.type === 'event' && (!isTime(item.start) || (item.end != null && !isTime(item.end)))) return null;
  if ([item.status, item.fromDate, item.toDate].some((v) => v != null && typeof v !== 'string')) return null;
  // Older catalogue rows may report an open venue with a standalone closure notice in opening_hours.
  // Never treat a scheduled exception such as "Mo off" as a closure for the whole week.
  const closure = typeof item.openingHours === 'string' &&
    /^"?(?:off|(?:temporarily )?closed(?: for (?:refurbishment|renovations?|repairs?))?)"?$/i.test(item.openingHours.trim());
  const { lat, lon } = item.location;
  if (typeof lat !== 'number' || typeof lon !== 'number' || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const categories = Array.isArray(item.categories) ? item.categories.filter((c) => typeof c === 'string').slice(0, 12) : [];
  const prices = Array.isArray(item.prices)
    ? item.prices.filter((p) => p && Number.isInteger(p.amountMinor) && p.amountMinor >= 0 && /^[A-Z]{3}$/.test(p.currency))
    : [];
  const rights: PlaceRights = {
    attribution: typeof item.rights?.attribution === 'string' ? clean(item.rights.attribution) : null,
    aiSummaries: item.rights?.aiSummaries === true,
    spokenBriefings: item.rights?.spokenBriefings === true,
    cacheMaxMinutes: Number.isInteger(item.rights?.cacheMaxMinutes) ? item.rights.cacheMaxMinutes : 0,
    redistribution: item.rights?.redistribution === true,
  };
  return {
    id: item.id,
    provider: item.provider,
    providerLabel: PROVIDER_LABEL[item.provider] ?? item.provider,
    kind: item.type === 'event' ? 'event' : item.type === 'seasonal' ? 'seasonal' : 'place',
    name: clean(item.name),
    categories,
    latitude: lat,
    longitude: lon,
    accuracy: item.location.accuracy ?? 'approximate',
    town: typeof item.location.town === 'string' && item.location.town ? clean(item.location.town, 100) : null,
    ...(typeof item.location.postcode === 'string' && item.location.postcode ? { postcode: clean(item.location.postcode, 12) } : {}),
    openingHours: typeof item.openingHours === 'string' ? item.openingHours.slice(0, 255) : null,
    seasonalMonths: Array.isArray(item.seasonalMonths) ? item.seasonalMonths.filter((m) => Number.isInteger(m) && m >= 1 && m <= 12) : null,
    typicalMinutes: item.typicalMinutes && typeof item.typicalMinutes.min === 'number' && typeof item.typicalMinutes.max === 'number' && item.typicalMinutes.min > 0 && item.typicalMinutes.max >= item.typicalMinutes.min ? item.typicalMinutes : defaultMinutes(categories),
    indoor: typeof item.indoor === 'boolean' ? item.indoor : null,
    fee: item.fee ?? 'unknown',
    prices,
    dogs: item.dogs ?? 'unknown',
    wheelchair: item.wheelchair ?? 'unknown',
    ageMin: Number.isInteger(item.ageMin) ? item.ageMin! : null,
    parking: item.parking ?? { available: null, feeKnown: false },
    website: https(item.website),
    bookingUrl: null,
    evidenceUrl: https(item.evidenceUrl),
    status: closure && (!item.status || item.status === 'open') ? 'temporarily-closed' : item.status ?? 'open',
    rights,
    lastCheckedAt: textOrNull(item.lastCheckedAt),
    freshness: staleAfter ? (Date.parse(staleAfter) < now.getTime() ? 'stale' : 'fresh') : 'unknown',
    event:
      item.type === 'event'
        ? {
            start: item.start!,
            end: item.end ?? null,
            allDay: item.allDay === true,
            placeId: item.placeId ?? null,
            priceIncluded: item.priceIncluded === true,
            ...(Array.isArray(item.performances) ? { performances: item.performances.filter((t): t is string => typeof t === 'string' && !Number.isNaN(Date.parse(t))).slice(0, 40) } : {}),
          }
        : null,
    season: item.type === 'seasonal' && item.fromDate && item.toDate ? { from: item.fromDate, to: item.toDate } : null,
    description: typeof item.note === 'string' ? clean(item.note, 300) : null,
    ...(item.type === 'place' ? ((x) => (x ? { extras: x } : {}))(extrasOf(item)) : {}),
    ...(item.type === 'place' ? placeFacts(item) : {}),
  };
}

const EVENT_CATEGORY_MAP: Record<string, string[]> = {
  music: ['community'], 'comedy-theatre': ['theatre'], family: ['playground', 'community'], 'markets-crafts': ['market', 'workshop'],
  'food-drink': ['food'], outdoor: ['walk', 'park'], 'christmas-seasonal': ['market', 'scenic'], sport: ['sport'],
  'arts-culture': ['gallery', 'museum'], 'car-shows': ['heritage'], 'date-night': ['theatre'], community: ['community'],
};

/** A Discover local event (already licence-checked by Discover for this household). */
export function fromLocalEvent(e: LocalEvent, rights: { ai: boolean; speech: boolean; attribution: string | null }): PlannerPlace | null {
  if (e.latitude === null || e.longitude === null) return null;
  const categories = [...new Set(e.categories.flatMap((c) => EVENT_CATEGORY_MAP[c] ?? []))];
  // The listing's own length is one visit only when it starts and ends within the day (or runs on past midnight). A
  // show from Saturday morning to Sunday afternoon is not one visit of thirty hours.
  const length = e.start && e.end && !e.allDay ? Math.round((Date.parse(e.end) - Date.parse(e.start)) / 60_000) : null;
  const minutes = length !== null && (e.startDate === e.endDate || length <= 12 * 60) ? Math.max(30, length) : null;
  // A few days, from a morning time to a later one: open between those times on each of them.
  const daily = !e.allDay && !!e.startTime && !!e.endTime && e.startTime < e.endTime && e.endDate > e.startDate && e.endDate <= addDays(e.startDate, 2);
  const prices: PlacePrice[] = e.priceMin !== null && !e.free ? [{ amountMinor: Math.round(e.priceMin * 100), currency: e.currency, basis: 'person', evidence: 'provider', checkedAt: e.updatedAt }] : [];
  return {
    id: `event:${e.id}`,
    provider: e.sources[0]?.sourceId ?? 'discover',
    providerLabel: e.sources[0]?.label ?? 'Discover',
    kind: 'event',
    name: clean(e.title),
    categories: categories.length ? categories : ['community'],
    latitude: e.latitude,
    longitude: e.longitude,
    accuracy: e.distanceApprox ? 'approximate' : 'exact',
    town: e.town || null,
    openingHours: daily ? `Mo-Su ${e.startTime}-${e.endTime}` : null,
    seasonalMonths: null,
    typicalMinutes: minutes ? { min: minutes, max: minutes, basis: 'provider' } : defaultMinutes(categories),
    indoor: null,
    fee: e.free ? 'free' : e.priceMin !== null ? 'paid' : 'unknown',
    prices,
    dogs: 'unknown',
    wheelchair: 'unknown',
    ageMin: null,
    parking: { available: null, feeKnown: false },
    website: https(e.url),
    bookingUrl: https(e.bookingUrl),
    evidenceUrl: https(e.url),
    status: e.status === 'scheduled' || e.status === 'rescheduled' ? 'open' : e.status,
    rights: { attribution: rights.attribution, aiSummaries: rights.ai, spokenBriefings: rights.speech, cacheMaxMinutes: 360, redistribution: false },
    lastCheckedAt: e.updatedAt,
    freshness: 'fresh',
    event: daily
      ? { start: e.startDate, end: e.endDate, allDay: true, placeId: null, priceIncluded: false, daily }
      : { start: e.start, end: e.end, allDay: e.allDay || !e.startTime, placeId: null, priceIncluded: false },
    season: null,
    description: null,
  };
}

/** Built-in at-home ideas: free, ours to word, fine for AI and speech. */
export function atHomeIdeas(): PlannerPlace[] {
  return CATALOGUE.filter((t) => t.kind === 'at-home').map((t) => ({
    id: `idea:${t.key}`,
    provider: 'homewick',
    providerLabel: 'Homewick',
    kind: 'at-home' as const,
    name: t.title,
    categories: ['at-home', ...t.keywords.slice(0, 4)],
    latitude: null,
    longitude: null,
    accuracy: 'none' as const,
    town: null,
    openingHours: null,
    seasonalMonths: t.months ?? null,
    yearly: t.window ?? null,
    typicalMinutes: t.time === 'evening' ? { min: 60, max: 120, basis: 'category-default' as const } : { min: 45, max: 120, basis: 'category-default' as const },
    indoor: t.setting !== 'outdoor',
    fee: 'free' as const,
    prices: [],
    dogs: 'yes' as const,
    wheelchair: 'yes' as const,
    ageMin: null,
    parking: { available: false, feeKnown: true },
    website: null,
    bookingUrl: null,
    evidenceUrl: null,
    status: 'open' as const,
    rights: { attribution: null, aiSummaries: true, spokenBriefings: true, cacheMaxMinutes: 525600, redistribution: true },
    lastCheckedAt: null,
    freshness: 'fresh' as const,
    event: null,
    season: null,
    description: t.description,
  }));
}

/** The source named on a saved date idea. */
export const DATE_IDEAS = 'Your date ideas';

/** Saved ideas with no place data: offered only as leads ("From your bucket list"). */
export function savedLeads(items: { id: string; title: string; from: 'bucket' | 'date-idea' }[]): PlannerPlace[] {
  return items.map((s) => ({
    ...atHomeIdeas()[0]!,
    id: `saved:${s.from}:${s.id}`,
    provider: 'household',
    providerLabel: s.from === 'bucket' ? 'Your bucket list' : DATE_IDEAS,
    kind: 'lead' as const,
    name: clean(s.title, 120),
    categories: ['saved'],
    indoor: null,
    fee: 'unknown' as const,
    dogs: 'unknown' as const,
    wheelchair: 'unknown' as const,
    description: null,
  }));
}
