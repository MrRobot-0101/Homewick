import type { FastifyInstance } from 'fastify';
import type { GeocodeResult } from '@homewick/shared';
import { httpError } from '../../core/util.js';
import { failureReason, fetchJson, isRecord, ProviderError, queryString, reportHealth, warn } from './common.js';

/** Open-Meteo place search: the free endpoint (non-commercial use) and the commercial one (an API key). */
export const PLACE_SEARCH_URL = 'https://geocoding-api.open-meteo.com/v1/search';
export const COMMERCIAL_PLACE_SEARCH_URL = 'https://customer-geocoding-api.open-meteo.com/v1/search';
export const POSTCODES_URL = 'https://api.postcodes.io';

const CACHE_TTL_MS = 24 * 3_600_000;
const CACHE_MAX = 500;
const MIN_QUERY = 2;
const MAX_QUERY = 100;
/** Uncached searches allowed per client per minute on the public route. */
export const GEOCODE_RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;

/** A full UK postcode: "BS1 4DJ", "sw1a1aa". */
const FULL_POSTCODE = /^([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})$/i;
/** Just the outward half: "BS1", "SW1A". */
const OUTCODE = /^[A-Z]{1,2}\d[A-Z\d]?$/i;
/**
 * Northern Ireland (BT). Its postcode locations come from Land & Property Services under a licence that does
 * not cover commercial use, so a BT postcode is only looked up where 'postcodes-io-ni' is active (core/providers).
 */
const NORTHERN_IRELAND = /^BT/i;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
/** postcodes.io gives a string for a postcode and an array of strings for an outcode. */
const firstText = (v: unknown): string => (Array.isArray(v) ? text(v[0]) : text(v));

/** Demo mode's made-up places say so (`demo-places.ts`); real providers never set this, so real answers are unchanged. */
const simulated = (r: Record<string, unknown>): { simulated?: true } => (r.simulated === true ? { simulated: true } : {});

/** "Bristol, City of" → "Bristol"; "Bristol, City of, unparished area" → "Bristol". */
function tidyDistrict(name: string): string {
  return name
    .replace(/,\s*unparished area$/i, '')
    .replace(/,\s*(City|County|Royal Borough|London Borough) of$/i, '')
    .trim();
}

function postcodeResult(label: string, result: unknown): GeocodeResult[] {
  if (!isRecord(result) || !finite(result.latitude) || !finite(result.longitude)) return [];
  const place =
    tidyDistrict(firstText(result.admin_district)) ||
    tidyDistrict(firstText(result.parish)) ||
    firstText(result.region) ||
    firstText(result.country);
  return [{ name: place ? `${label}, ${place}` : label, latitude: result.latitude, longitude: result.longitude, ...simulated(result) }];
}

/** A 404 from postcodes.io means "no such postcode", which is an answer rather than a failure. */
async function postcodesIo(path: string, ua: string): Promise<unknown> {
  try {
    const body = await fetchJson(`${POSTCODES_URL}${path}`, 8_000, { userAgent: ua });
    return isRecord(body) ? body.result : null;
  } catch (err) {
    if (err instanceof ProviderError && err.status === 404) return null;
    throw err;
  }
}

async function lookupPostcode(outward: string, inward: string, ua: string): Promise<GeocodeResult[]> {
  const result = await postcodesIo(`/postcodes/${encodeURIComponent(outward + inward)}`, ua);
  const label = isRecord(result) && text(result.postcode) ? text(result.postcode) : `${outward} ${inward}`;
  return postcodeResult(label, result);
}

async function lookupOutcode(outcode: string, ua: string): Promise<GeocodeResult[]> {
  const result = await postcodesIo(`/outcodes/${encodeURIComponent(outcode)}`, ua);
  const label = isRecord(result) && text(result.outcode) ? text(result.outcode) : outcode;
  return postcodeResult(label, result);
}

async function searchPlaces(query: string, preferCountry: string, endpoint: { url: string; apiKey?: string }, ua: string): Promise<GeocodeResult[]> {
  const params = new URLSearchParams({ name: query, count: '6', language: 'en' });
  if (endpoint.apiKey) params.set('apikey', endpoint.apiKey);
  const body = await fetchJson(`${endpoint.url}?${params.toString()}`, 8_000, { userAgent: ua });
  if (!isRecord(body)) throw new Error('Unexpected geocoding response');
  if (body.error) throw new Error(`Geocoding provider error: ${String(body.reason ?? 'unknown')}`);
  // No matches: Open-Meteo omits `results` altogether.
  const rows = (Array.isArray(body.results) ? body.results : []).filter(
    (r): r is Record<string, unknown> => isRecord(r) && finite(r.latitude) && finite(r.longitude) && text(r.name) !== '',
  );

  const label = (r: Record<string, unknown>, withDistrict: boolean): string => {
    const parts = [text(r.name), withDistrict ? text(r.admin2) : '', text(r.admin1), text(r.country)];
    // Drop blanks and repeats ("Singapore, Singapore").
    return parts.filter((p, i) => p && parts.indexOf(p) === i).join(', ');
  };
  const plain = rows.map((r) => label(r, false));
  const named = rows.map((r, i) => ({
    row: r,
    // Two Newports in Wales? Add the district so they can be told apart.
    name: plain.indexOf(plain[i]) !== plain.lastIndexOf(plain[i]) ? label(r, true) : plain[i],
  }));

  // Places in the household's own country first; otherwise keep the provider's relevance order.
  const home = preferCountry.toUpperCase();
  const local = (r: Record<string, unknown>) => (home && text(r.country_code).toUpperCase() === home ? 0 : 1);
  named.sort((a, b) => local(a.row) - local(b.row));

  const seen = new Set<string>();
  const out: GeocodeResult[] = [];
  for (const { row, name } of named) {
    const latitude = row.latitude as number;
    const longitude = row.longitude as number;
    const key = `${name}|${latitude.toFixed(3)}|${longitude.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, latitude, longitude, ...simulated(row) });
  }
  return out;
}

const normalise = (q: string): string => q.trim().replace(/\s+/g, ' ');

export interface Geocoder {
  /** Place-name / postcode search. Resolves [] on failure, never rejects. */
  search(query: string): Promise<GeocodeResult[]>;
  /** A still-fresh cached answer, if there is one. */
  cached(query: string): GeocodeResult[] | undefined;
}

export function createGeocoder(app: FastifyInstance): Geocoder {
  const cache = new Map<string, { at: number; results: GeocodeResult[] }>();
  const inflight = new Map<string, Promise<GeocodeResult[]>>();

  const keyOf = (q: string) => normalise(q).toLowerCase();

  function cached(query: string): GeocodeResult[] | undefined {
    const key = keyOf(query);
    const hit = cache.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at > CACHE_TTL_MS) {
      cache.delete(key);
      return undefined;
    }
    return hit.results;
  }

  /** Open-Meteo place search as this server may use it (core/providers), or null when it may not. */
  function placeSearchEndpoint(): { url: string; apiKey?: string } | null {
    if (!app.providers.permits('open-meteo-geocoding')) return null;
    // A commercial server reaches it only through the commercial subscription.
    return app.providers.commercial ? { url: COMMERCIAL_PLACE_SEARCH_URL, apiKey: app.config.providers.openMeteoApiKey } : { url: PLACE_SEARCH_URL };
  }

  /** Throws only when no provider could give an answer at all. */
  async function lookup(q: string): Promise<GeocodeResult[]> {
    const ua = app.providers.userAgent();
    const full = FULL_POSTCODE.exec(q);
    const postcodeLike = Boolean(full) || OUTCODE.test(q);
    if (postcodeLike && NORTHERN_IRELAND.test(q)) {
      // Not sent anywhere unless the Northern Ireland licence is in place; never passed on to place search either.
      if (!app.providers.permits('postcodes-io-ni')) return [];
    } else if (postcodeLike && !app.providers.permits('postcodes-io')) {
      return [];
    }
    if (postcodeLike) {
      try {
        const found = full ? await lookupPostcode(full[1].toUpperCase(), full[2].toUpperCase(), ua) : await lookupOutcode(q.toUpperCase(), ua);
        if (found.length) return found;
      } catch (err) {
        warn(app, 'geocode: postcode lookup failed, trying place search', err);
      }
      if (NORTHERN_IRELAND.test(q)) return [];
    }
    const endpoint = placeSearchEndpoint();
    if (!endpoint) return [];
    return searchPlaces(q, app.settings.get().country ?? '', endpoint, ua);
  }

  return {
    cached,
    async search(query) {
      const q = normalise(typeof query === 'string' ? query : '');
      if (q.length < MIN_QUERY || q.length > MAX_QUERY) return [];
      const hit = cached(q);
      if (hit) return hit;

      const key = keyOf(q);
      let pending = inflight.get(key);
      if (!pending) {
        pending = (async () => {
          try {
            const results = await lookup(q);
            reportHealth(app, 'geocode', true, 'Place search answered');
            cache.delete(key);
            cache.set(key, { at: Date.now(), results });
            while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
            return results;
          } catch (err) {
            warn(app, 'geocode: search failed', err);
            reportHealth(app, 'geocode', false, `Place search couldn't be reached: ${failureReason(err)}`);
            return [];
          } finally {
            inflight.delete(key);
          }
        })();
        inflight.set(key, pending);
      }
      return pending;
    },
  };
}

/** Fixed-window counter per client; plenty for a household, and it keeps strangers from using us as a geocoding proxy. */
export function createRateLimiter(max: number, windowMs: number): (client: string) => boolean {
  const windows = new Map<string, { count: number; resetAt: number }>();
  return (client) => {
    const now = Date.now();
    if (windows.size > 2_000) {
      for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
      if (windows.size > 2_000) windows.clear();
    }
    const w = windows.get(client);
    if (!w || w.resetAt <= now) {
      windows.set(client, { count: 1, resetAt: now + windowMs });
      return true;
    }
    w.count += 1;
    return w.count <= max;
  };
}

export function registerGeocode(app: FastifyInstance): Geocoder {
  const geocoder = createGeocoder(app);
  const allow = createRateLimiter(GEOCODE_RATE_LIMIT, RATE_WINDOW_MS);

  // Public: the first-run setup screen looks up the household's location before anyone can sign in.
  app.get('/api/geocode', { config: { public: true } }, async (req): Promise<GeocodeResult[]> => {
    const q = normalise(queryString(req.query, 'q') ?? '');
    if (q.length < MIN_QUERY || q.length > MAX_QUERY) return [];
    const hit = geocoder.cached(q);
    if (hit) return hit;
    if (!allow(req.ip)) throw httpError(429, 'rate_limited', 'Too many searches — please wait a minute and try again');
    return geocoder.search(q);
  });

  app.services.geocode = { search: (query) => geocoder.search(query) };

  return geocoder;
}
