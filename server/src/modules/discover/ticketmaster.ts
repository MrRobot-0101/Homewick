import type { IsoDate, NearbyEvent, NearbyEventCategory } from '@homewick/shared';
import { addDays, isIsoDate, localDate, zonedToUtc } from '../../core/util.js';
import { readCapped } from './safeFetch.js';
import { normaliseKey } from './text.js';

/**
 * Ticketmaster Discovery API v2 client.
 * https://developer.ticketmaster.com/products-and-docs/apis/discovery-api/v2/
 *
 * Only the fields we read are typed; everything is optional because the API
 * omits rather than nulls missing data.
 */

export const TICKETMASTER_ENDPOINT = 'https://app.ticketmaster.com/discovery/v2/events.json';

interface TmNamed {
  id?: string;
  name?: string;
}

export interface TmClassification {
  primary?: boolean;
  family?: boolean;
  segment?: TmNamed;
  genre?: TmNamed;
  subGenre?: TmNamed;
  type?: TmNamed;
  subType?: TmNamed;
}

export interface TmImage {
  ratio?: string;
  url?: string;
  width?: number;
  height?: number;
  fallback?: boolean;
}

export interface TmVenue {
  name?: string;
  timezone?: string;
  city?: { name?: string };
  distance?: number;
  units?: string;
  location?: { latitude?: string | number; longitude?: string | number };
}

export interface TmEvent {
  id?: string;
  name?: string;
  url?: string;
  test?: boolean;
  distance?: number;
  units?: string;
  images?: TmImage[];
  dates?: {
    timezone?: string;
    start?: {
      localDate?: string;
      localTime?: string;
      dateTime?: string;
      dateTBD?: boolean;
      dateTBA?: boolean;
      timeTBA?: boolean;
      noSpecificTime?: boolean;
    };
    status?: { code?: string };
  };
  classifications?: TmClassification[];
  priceRanges?: { type?: string; currency?: string; min?: number; max?: number }[];
  _embedded?: { venues?: TmVenue[] };
}

export interface TmResponse {
  _embedded?: { events?: TmEvent[] };
  page?: { size?: number; totalElements?: number; totalPages?: number; number?: number };
}

const has = (value: string | undefined, pattern: RegExp): boolean => Boolean(value && pattern.test(value));

/** Map Ticketmaster's segment / genre / sub-genre taxonomy (plus a few title cues) onto our categories. */
export function classifyEvent(ev: Pick<TmEvent, 'name' | 'classifications'>): NearbyEventCategory {
  const all = ev.classifications ?? [];
  const primary = all.find((c) => c.primary) ?? all[0];
  const name = ev.name ?? '';
  const segment = primary?.segment?.name ?? '';
  const genre = primary?.genre?.name ?? '';
  const subGenre = primary?.subGenre?.name ?? '';
  const type = `${primary?.type?.name ?? ''} ${primary?.subType?.name ?? ''}`;
  const labels = `${genre} | ${subGenre}`;

  if (/\bmusicals?\b/i.test(labels) || /\bmusicals?\b/i.test(type)) return 'musical';
  if (/\bfestivals?\b/i.test(labels) || /\bfairs?\b/i.test(genre) || /\b(festival|fest|fayre)\b/i.test(name)) return 'festival';
  if (/\bcomedy\b/i.test(genre) || (has(segment, /arts/i) && /\bcomedy\b/i.test(subGenre))) return 'comedy';
  if (
    all.some((c) => c.family === true) ||
    /\b(family|children|kids)\b/i.test(labels) ||
    /\b(panto|pantomime|ice shows?|circus|puppet)/i.test(`${labels} ${name}`)
  ) {
    return 'family';
  }
  if (has(segment, /^film$/i)) return 'film';
  if (has(segment, /^sports?$/i)) return 'sport';
  if (has(segment, /arts|theat/i)) return /\b(the musical|musical)\b/i.test(name) ? 'musical' : 'theatre';
  if (has(segment, /^music$/i)) return 'music';
  if (/\b(the musical)\b/i.test(name)) return 'musical';
  return 'other';
}

/** Prefer a real (non-fallback) 16:9 image that is big enough for a card without being enormous. */
export function pickImage(images: TmImage[] | undefined): string | null {
  const usable = (images ?? []).filter((i) => typeof i.url === 'string' && /^https?:\/\//i.test(i.url));
  if (!usable.length) return null;
  const rank = (i: TmImage): number => {
    const width = i.width ?? 0;
    let score = 0;
    if (i.ratio === '16_9') score += 1000;
    else if (i.ratio === '3_2') score += 400;
    else if (i.ratio === '4_3') score += 200;
    if (!i.fallback) score += 300;
    // Sweet spot ~640–1200px wide; penalise tiny thumbnails and huge hero images.
    if (width >= 600 && width <= 1300) score += 200 - Math.abs(width - 1024) / 10;
    else if (width > 1300) score += 80 - Math.min(60, (width - 1300) / 30);
    else score += width / 10;
    return score;
  };
  return [...usable].sort((a, b) => rank(b) - rank(a))[0].url ?? null;
}

const EARTH_RADIUS_KM = 6371;
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function distanceOf(ev: TmEvent, venue: TmVenue | undefined, origin: { latitude: number; longitude: number } | null): number | null {
  const toKm = (value: number | undefined, units: string | undefined): number | null => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    return /^mi/i.test(units ?? '') ? round1(value * 1.609344) : round1(value);
  };
  const direct = toKm(ev.distance, ev.units) ?? toKm(venue?.distance, venue?.units);
  if (direct !== null) return direct;
  const lat = Number(venue?.location?.latitude);
  const lon = Number(venue?.location?.longitude);
  if (origin && Number.isFinite(lat) && Number.isFinite(lon) && venue?.location?.latitude !== undefined) {
    return round1(haversineKm(origin.latitude, origin.longitude, lat, lon));
  }
  return null;
}

function isValidTimezone(tz: string | undefined): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export interface MapContext {
  /** Household timezone, used when the venue's is unknown. */
  timezone: string;
  origin: { latitude: number; longitude: number } | null;
}

/** One Ticketmaster event → `NearbyEvent`, or null when it is unusable (test event, cancelled, no date, no link). */
export function mapEvent(ev: TmEvent, ctx: MapContext): NearbyEvent | null {
  if (!ev || ev.test === true) return null;
  const title = (ev.name ?? '').trim();
  const url = (ev.url ?? '').trim();
  if (!ev.id || !title || !/^https?:\/\//i.test(url)) return null;
  const status = ev.dates?.status?.code?.toLowerCase();
  if (status === 'cancelled' || status === 'canceled') return null;

  const start = ev.dates?.start;
  const venue = ev._embedded?.venues?.[0];
  const venueTz = isValidTimezone(ev.dates?.timezone) ? ev.dates!.timezone! : isValidTimezone(venue?.timezone) ? venue!.timezone! : ctx.timezone;

  let startInstant: Date | null = null;
  if (start?.dateTime) {
    const d = new Date(start.dateTime);
    if (!Number.isNaN(d.getTime())) startInstant = d;
  }
  const localDay = start?.localDate && isIsoDate(start.localDate) ? start.localDate : null;
  if (!startInstant && localDay) {
    // No instant given: build one from the venue-local date (and time when there is one).
    const time = start?.localTime && /^\d{2}:\d{2}/.test(start.localTime) ? start.localTime.slice(0, 5) : '00:00';
    startInstant = zonedToUtc(venueTz, localDay, time);
  }
  if (!startInstant) return null;
  const date: IsoDate = localDay ?? localDate(venueTz, startInstant);

  const ranges = (ev.priceRanges ?? []).filter((r) => typeof r.min === 'number' || typeof r.max === 'number');
  const standard = ranges.filter((r) => (r.type ?? 'standard') === 'standard');
  const priced = standard.length ? standard : ranges;
  const lows = priced.map((r) => r.min ?? r.max!).filter((n) => Number.isFinite(n) && n >= 0);
  const highs = priced.map((r) => r.max ?? r.min!).filter((n) => Number.isFinite(n) && n >= 0);
  const currency = (priced.find((r) => r.currency)?.currency ?? 'GBP').toUpperCase();

  return {
    id: `tm-${ev.id}`,
    source: 'ticketmaster',
    title,
    category: classifyEvent(ev),
    venue: (venue?.name ?? '').trim(),
    city: (venue?.city?.name ?? '').trim(),
    distanceKm: distanceOf(ev, venue, ctx.origin),
    start: startInstant.toISOString(),
    date,
    url,
    imageUrl: pickImage(ev.images),
    priceFrom: lows.length ? Math.min(...lows) : null,
    priceTo: highs.length ? Math.max(...highs) : null,
    currency,
  };
}

/**
 * Collapse repeat performances: the same show at the same venue on the same
 * day (matinee + evening, or the per-price-band duplicates Ticketmaster lists)
 * becomes one entry — the earliest performance, with the widest price range.
 */
export function dedupeEvents(events: NearbyEvent[]): NearbyEvent[] {
  const byKey = new Map<string, NearbyEvent>();
  for (const ev of [...events].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id))) {
    const key = `${normaliseKey(ev.title)}|${normaliseKey(ev.venue)}|${ev.date}`;
    const kept = byKey.get(key);
    if (!kept) {
      byKey.set(key, { ...ev });
      continue;
    }
    if (ev.priceFrom !== null) kept.priceFrom = kept.priceFrom === null ? ev.priceFrom : Math.min(kept.priceFrom, ev.priceFrom);
    if (ev.priceTo !== null) kept.priceTo = kept.priceTo === null ? ev.priceTo : Math.max(kept.priceTo, ev.priceTo);
    kept.imageUrl ??= ev.imageUrl;
    kept.distanceKm ??= ev.distanceKm;
  }
  return [...byKey.values()].sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
}

/** Ticketmaster wants second precision with a literal Z: "2026-12-06T00:00:00Z". */
export const tmDateTime = (d: Date): string => `${d.toISOString().slice(0, 19)}Z`;

export interface TicketmasterQuery {
  apiKey: string;
  latitude: number;
  longitude: number;
  radiusKm: number;
  /** Household-local days, both inclusive. */
  from: IsoDate;
  to: IsoDate;
  timezone: string;
}

export function buildTicketmasterUrl(q: TicketmasterQuery, page = 0): string {
  const start = zonedToUtc(q.timezone, q.from, '00:00');
  const end = new Date(zonedToUtc(q.timezone, addDays(q.to, 1), '00:00').getTime() - 1000);
  const params = new URLSearchParams({
    apikey: q.apiKey,
    // Two decimal places (about 1 km): the search radius is kilometres wide, so the exact home location is not needed.
    latlong: `${q.latitude.toFixed(2)},${q.longitude.toFixed(2)}`,
    radius: String(Math.min(19999, Math.max(1, Math.round(q.radiusKm)))),
    unit: 'km',
    startDateTime: tmDateTime(start),
    endDateTime: tmDateTime(end),
    size: '100',
    sort: 'date,asc',
    locale: '*',
  });
  if (page > 0) params.set('page', String(page));
  return `${TICKETMASTER_ENDPOINT}?${params.toString()}`;
}

const PAGE_SIZE = 100;
/** 3 × 100 events is plenty for a few weeks around one town, and stays far inside the free quota. */
const MAX_PAGES = 3;
const TIMEOUT_MS = 12_000;
/** A page of 100 events is well under this. */
const MAX_PAGE_BYTES = 8 * 1024 * 1024;

async function fetchPage(q: TicketmasterQuery, page: number): Promise<TmResponse> {
  const res = await fetch(buildTicketmasterUrl(q, page), {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    const hint = res.status === 401 ? ' (is the API key valid?)' : res.status === 429 ? ' (rate limited)' : '';
    throw new Error(`Ticketmaster responded with HTTP ${res.status}${hint}`);
  }
  const body = JSON.parse(new TextDecoder().decode(await readCapped(res, MAX_PAGE_BYTES))) as TmResponse;
  if (!body || typeof body !== 'object') throw new Error('Ticketmaster returned an unexpected response');
  return body;
}

export interface TicketmasterResult {
  events: NearbyEvent[];
  /** False when more pages existed than we were willing (or able) to read. */
  complete: boolean;
}

/** Fetch, map and de-duplicate every event in the window. Throws when the first page cannot be read. */
export async function fetchTicketmasterEvents(q: TicketmasterQuery): Promise<TicketmasterResult> {
  const ctx: MapContext = { timezone: q.timezone, origin: { latitude: q.latitude, longitude: q.longitude } };
  const raw: TmEvent[] = [];
  const first = await fetchPage(q, 0);
  const totalPages = Math.max(1, Number(first.page?.totalPages) || 1);
  let complete = totalPages <= MAX_PAGES;
  /** No more than a page's worth from one answer. A longer one marks the window as partial. */
  const take = (events: TmEvent[]) => {
    if (events.length > PAGE_SIZE) complete = false;
    raw.push(...events.slice(0, PAGE_SIZE));
  };
  take(first._embedded?.events ?? []);
  for (let page = 1; page < Math.min(totalPages, MAX_PAGES); page++) {
    try {
      const next = await fetchPage(q, page);
      const events = next._embedded?.events ?? [];
      take(events);
      if (events.length < PAGE_SIZE) break;
    } catch {
      // Keep what we have; the window is simply marked as partial.
      complete = false;
      break;
    }
  }
  const mapped = raw.map((ev) => mapEvent(ev, ctx)).filter((ev): ev is NearbyEvent => ev !== null);
  // The API filters on UTC instants; trim anything whose local day fell just outside the window.
  const inWindow = mapped.filter((ev) => ev.date >= q.from && ev.date <= q.to);
  return { events: dedupeEvents(inWindow), complete };
}
