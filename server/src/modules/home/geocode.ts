import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { GeocodeKind, GeocodeOutcome, GeocodeResult, GeocodeStatus, ProviderId } from '@homewick/shared';
import { httpError } from '../../core/util.js';
import { failureKind, failureReason, fetchJson, isRecord, ProviderError, queryString, reportHealth, warn } from './common.js';

/** Open-Meteo place search: the free endpoint (non-commercial use) and the commercial one (an API key). */
export const PLACE_SEARCH_URL = 'https://geocoding-api.open-meteo.com/v1/search';
export const COMMERCIAL_PLACE_SEARCH_URL = 'https://customer-geocoding-api.open-meteo.com/v1/search';
export const POSTCODES_URL = 'https://api.postcodes.io';

const CACHE_TTL_MS = 24 * 3_600_000;
const CACHE_MAX = 500;
/** "No such place" is remembered for less time than a place: a new postcode or a typo fixed should not wait a day. */
const NO_MATCH_TTL_MS = 3_600_000;
/** What nobody signed in (the first-run page) may keep. */
const SETUP_CACHE_MAX = 30;
/** Uncached searches allowed from everyone not yet signed in, together, per minute. */
export const SETUP_GEOCODE_RATE_LIMIT = 90;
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

/** The household's country as saved: blank, GB or UK all mean Great Britain's side of things (as for bank holidays). */
const isGreatBritain = (country: string | null | undefined): boolean => ['', 'GB', 'UK'].includes((country ?? '').trim().toUpperCase());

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
  if (body.error) throw new Error('Geocoding provider error');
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

/** The settlement types of OS Open Names worth offering for weather, best first. Roads, hills, stations and the like are not places to live. */
const SETTLEMENT_RANK: Record<string, number> = { city: 0, town: 1, village: 2, 'suburban area': 3, hamlet: 4, 'other settlement': 5 };
const PLACES_LIMIT = 20;
const MAX_RESULTS = 6;

/** "Newport - Casnewydd" → "Newport"; "Bristol, City of" → "Bristol"; "Lancashire" stays. */
const tidyArea = (name: string): string => tidyDistrict(name.split(' - ')[0]);

/** The family of names for a row, from the most to the least local ("Lancashire", "North West", "England"). */
function areaOf(r: Record<string, unknown>, own: string): string[] {
  return [r.county_unitary, r.district_borough, r.region, r.country].map((v) => tidyArea(text(v))).filter((a, i, all) => a && a.toLowerCase() !== own.toLowerCase() && all.indexOf(a) === i);
}

/**
 * postcodes.io place names (OS Open Names, Great Britain). Reads as "Poulton-le-Fylde, Lancashire"; when two places
 * would read the same ("Newport, Wales" and "Newport, Isle of Wight") the country or the next area is added.
 * Cities and towns come before hamlets, and a name typed in full comes before one that only starts with it.
 */
async function searchOpenNames(query: string, ua: string): Promise<GeocodeResult[]> {
  const result = await postcodesIo(`/places?q=${encodeURIComponent(query)}&limit=${PLACES_LIMIT}`, ua);
  const rows = (Array.isArray(result) ? result : []).filter(
    (r): r is Record<string, unknown> => isRecord(r) && finite(r.latitude) && finite(r.longitude) && text(r.name_1) !== '' && text(r.local_type).toLowerCase() in SETTLEMENT_RANK,
  );
  const wanted = query.trim().toLowerCase();
  const ranked = rows
    .map((row, order) => ({ row, order, exact: text(row.name_1).toLowerCase() === wanted ? 0 : 1, rank: SETTLEMENT_RANK[text(row.local_type).toLowerCase()] }))
    .sort((a, b) => a.exact - b.exact || a.rank - b.rank || a.order - b.order);

  const labelWith = (row: Record<string, unknown>, depth: number): string => {
    const own = text(row.name_1);
    return [own, ...areaOf(row, own).slice(0, depth)].join(', ');
  };
  // One area is enough where it tells the places apart; otherwise add the next one (county, then country).
  const depthFor = (i: number): number => {
    for (let depth = 1; depth <= 3; depth++) {
      const mine = labelWith(ranked[i].row, depth);
      if (ranked.every((o, j) => j === i || labelWith(o.row, depth) !== mine)) return depth;
    }
    return 1;
  };
  const seen = new Set<string>();
  const out: GeocodeResult[] = [];
  ranked.forEach(({ row }, i) => {
    const latitude = Math.round((row.latitude as number) * 10_000) / 10_000;
    const longitude = Math.round((row.longitude as number) * 10_000) / 10_000;
    const name = labelWith(row, depthFor(i));
    // Two rows that read the same cannot be told apart by the person, so only the better-ranked one is offered.
    if (seen.has(name) || out.length >= MAX_RESULTS) return;
    seen.add(name);
    out.push({ name, latitude, longitude, ...simulated(row) });
  });
  return out;
}

const normalise = (q: string): string => q.trim().replace(/\s+/g, ' ');

/**
 * A full postcode somewhere in longer text ("12 Acorn Road, BS1 4DJ"), a house number first ("12 Acorn Road"),
 * or a flat: street details, which are never sent to a town search.
 */
const EMBEDDED_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;
const HOUSE_NUMBER_FIRST = /^\d+[a-z]?\s*[,-]?\s+\p{L}/iu;
const FLAT = /\b(flat|apartment|apt|unit)\s+\d/i;
const NUMBER_THEN_STREET = /\b\d+[a-z]?\s+[\p{L}'. ]+\s(road|rd|street|st|lane|ln|avenue|ave|close|drive|dr|way|court|crescent|gardens|terrace|grove|place|walk|mews|row)\b/iu;

/** Why this text cannot be searched, or null when it can. */
export function invalidQuery(q: string): string | null {
  if (q.length < MIN_QUERY) return 'Type at least two characters: a town, a postcode or the first part of one (like BS1).';
  if (q.length > MAX_QUERY) return 'That is too long. Type just a town or a postcode.';
  if (!/[\p{L}\d]/u.test(q)) return 'Type a town, or a postcode.';
  const full = FULL_POSTCODE.test(q);
  if (!full && (EMBEDDED_POSTCODE.test(q) || HOUSE_NUMBER_FIRST.test(q) || FLAT.test(q) || NUMBER_THEN_STREET.test(q))) {
    return 'Type just your town or postcode, without the house number or street. Weather only needs the area.';
  }
  return null;
}

type Scope = 'household' | 'setup';

interface Entry {
  at: number;
  outcome: GeocodeOutcome;
  /** The provider that gave the answer: an entry is not served while it is switched off. */
  provider: ProviderId;
}

const outcome = (status: GeocodeStatus, kind: GeocodeKind | null, message = '', results: GeocodeResult[] = [], extra: Partial<GeocodeOutcome> = {}): GeocodeOutcome => ({ status, results, kind, message, ...extra });

const MESSAGES = {
  'no-match': 'No match. Check the spelling, or try a postcode.',
  /** From the Great Britain place list only: it has no Northern Ireland or overseas places. */
  'no-match-gb': 'No match. Check the spelling, or try your postcode. This search covers Great Britain; for anywhere else, enter the position by hand.',
  offline: 'Homewick could not reach the place search. Check this server’s internet connection and try again.',
  timeout: 'The place search took too long to answer. Try again in a moment.',
  throttled: 'The place search is busy. Wait a minute and try again.',
  unavailable: 'The place search is not working just now. Try again later, or enter the position by hand.',
} as const;

export interface Geocoder {
  /** Place-name / postcode search. Resolves [] on failure, never rejects. */
  search(query: string): Promise<GeocodeResult[]>;
  /** The same search, saying why when it found nothing. Never rejects, never caches a failure. */
  lookup(query: string, opts?: { scope?: Scope }): Promise<GeocodeOutcome>;
  /** A still-fresh cached answer, if there is one. */
  cached(query: string): GeocodeResult[] | undefined;
  /** A still-fresh cached outcome (an answer or "no match"), if there is one. */
  cachedOutcome(query: string, scope?: Scope): GeocodeOutcome | undefined;
}

export function createGeocoder(app: FastifyInstance): Geocoder {
  const cache = new Map<string, Entry>();
  /** The first-run page's own small cache: nobody signed in can add to, or push anything out of, the household's. */
  const setupCache = new Map<string, Entry>();
  const inflight = new Map<string, Promise<GeocodeOutcome>>();

  const keyOf = (q: string) => normalise(q).toLowerCase();

  function fresh(map: Map<string, Entry>, key: string): GeocodeOutcome | undefined {
    const hit = map.get(key);
    if (!hit) return undefined;
    const ttl = hit.outcome.status === 'ok' ? CACHE_TTL_MS : NO_MATCH_TTL_MS;
    if (Date.now() - hit.at > ttl || !app.providers.permits(hit.provider)) {
      map.delete(key);
      return undefined;
    }
    return hit.outcome;
  }

  function cachedOutcome(query: string, scope: Scope = 'household'): GeocodeOutcome | undefined {
    const key = keyOf(query);
    // The setup page may read what the household has already looked up, but only ever writes to its own.
    return (scope === 'setup' ? fresh(setupCache, key) : undefined) ?? fresh(cache, key);
  }

  function remember(scope: Scope, key: string, entry: Entry): void {
    const map = scope === 'setup' ? setupCache : cache;
    const max = scope === 'setup' ? SETUP_CACHE_MAX : CACHE_MAX;
    map.delete(key);
    map.set(key, entry);
    while (map.size > max) map.delete(map.keys().next().value as string);
  }

  /** Open-Meteo place search as this server may use it (core/providers), or null when it may not. */
  function placeSearchEndpoint(): { url: string; apiKey?: string } | null {
    if (!app.providers.permits('open-meteo-geocoding')) return null;
    // A commercial server reaches it only through the commercial subscription.
    return app.providers.commercial ? { url: COMMERCIAL_PLACE_SEARCH_URL, apiKey: app.config.providers.openMeteoApiKey } : { url: PLACE_SEARCH_URL };
  }

  const failed = (step: string, kind: GeocodeKind, err: unknown): GeocodeOutcome => {
    warn(app, `geocode: ${step} failed`, err);
    reportHealth(app, 'geocode', false, `Place search couldn't be reached: ${failureReason(err)}`);
    const k = failureKind(err);
    const status: GeocodeStatus = k === 'offline' || k === 'refused' ? 'offline' : k === 'timeout' ? 'timeout' : k === 'throttled' ? 'throttled' : 'unavailable';
    return outcome(status, kind, MESSAGES[status], [], status === 'throttled' ? { retryAfterSeconds: 60 } : {});
  };

  /** One search, no cache. Resolves, never throws. `provider` says whose answer it is (null: nothing to remember it under). */
  async function resolve(q: string): Promise<{ outcome: GeocodeOutcome; provider: ProviderId | null }> {
    const ua = app.providers.userAgent();
    const full = FULL_POSTCODE.exec(q);
    const outcodeLike = !full && OUTCODE.test(q);
    const ni = NORTHERN_IRELAND.test(q);
    if (full || outcodeLike) {
      const kind: GeocodeKind = full ? 'postcode' : 'outcode';
      // Not sent anywhere unless the Northern Ireland licence is in place; never passed on to place search either.
      const provider: ProviderId = ni ? 'postcodes-io-ni' : 'postcodes-io';
      if (!app.providers.permits(provider)) {
        return { provider: null, outcome: outcome('disabled', kind, ni ? 'Postcodes beginning BT cannot be looked up on this server. Search for your town instead, or enter the position by hand.' : 'Postcode search is switched off on this server. Search for your town instead, or enter the position by hand.') };
      }
      try {
        const found = full ? await lookupPostcode(full[1].toUpperCase(), full[2].toUpperCase(), ua) : await lookupOutcode(q.toUpperCase(), ua);
        reportHealth(app, 'geocode', true, 'Place search answered');
        // The provider answered. A postcode it does not know is "no match", and is not passed on to the place search.
        return { provider, outcome: found.length ? outcome('ok', kind, '', found) : outcome('no-match', kind, MESSAGES['no-match']) };
      } catch (err) {
        return { provider: null, outcome: failed('postcode lookup', kind, err) };
      }
    }
    const endpoint = placeSearchEndpoint();
    const openNames = app.providers.permits('postcodes-io-places');
    if (!endpoint && !openNames) {
      return {
        provider: null,
        outcome: outcome('disabled', 'place', 'Town search is switched off on this server. Use your postcode, or enter the position by hand.'),
      };
    }
    // Open-Meteo first where it is allowed (it covers the whole world); otherwise the Great Britain place list.
    if (endpoint) {
      let miss: GeocodeOutcome;
      try {
        const found = await searchPlaces(q, app.settings.get().country ?? '', endpoint, ua);
        reportHealth(app, 'geocode', true, 'Place search answered');
        if (found.length) return { provider: 'open-meteo-geocoding', outcome: outcome('ok', 'place', '', found) };
        miss = outcome('no-match', 'place', MESSAGES['no-match']);
      } catch (err) {
        return { provider: null, outcome: failed('town search', 'place', err) };
      }
      // Nothing from Open-Meteo for a household in Great Britain: its small villages may be in the place list.
      if (!openNames || !isGreatBritain(app.settings.get().country)) return { provider: 'open-meteo-geocoding', outcome: miss };
      try {
        const found = await searchOpenNames(q, ua);
        return found.length ? { provider: 'postcodes-io-places', outcome: outcome('ok', 'place', '', found) } : { provider: 'open-meteo-geocoding', outcome: miss };
      } catch (err) {
        // The fallback failing must not turn Open-Meteo's real answer into an error, nor be remembered as one.
        warn(app, 'geocode: place list fallback failed', err);
        return { provider: null, outcome: miss };
      }
    }
    try {
      const found = await searchOpenNames(q, ua);
      reportHealth(app, 'geocode', true, 'Place search answered');
      return { provider: 'postcodes-io-places', outcome: found.length ? outcome('ok', 'place', '', found) : outcome('no-match', 'place', MESSAGES['no-match-gb']) };
    } catch (err) {
      return { provider: null, outcome: failed('town search', 'place', err) };
    }
  }

  async function lookup(query: string, opts: { scope?: Scope } = {}): Promise<GeocodeOutcome> {
    const scope = opts.scope ?? 'household';
    const q = normalise(typeof query === 'string' ? query : '');
    const bad = invalidQuery(q);
    if (bad) return outcome('invalid', null, bad);
    const hit = cachedOutcome(q, scope);
    if (hit) return hit;

    // Searches from the setup page and from signed-in people are kept apart, so one cannot hand the other its answer to write down.
    const key = `${scope}|${keyOf(q)}`;
    let pending = inflight.get(key);
    if (!pending) {
      pending = (async () => {
        try {
          const { outcome: result, provider } = await resolve(q);
          // Only an answer is remembered (a match, or the provider saying there is none): never a failure or a "switched off".
          if (provider && (result.status === 'ok' || result.status === 'no-match')) remember(scope, keyOf(q), { at: Date.now(), outcome: result, provider });
          return result;
        } catch (err) {
          return failed('search', 'place', err);
        } finally {
          inflight.delete(key);
        }
      })();
      inflight.set(key, pending);
    }
    return pending;
  }

  return {
    lookup,
    cachedOutcome,
    cached(query) {
      return cachedOutcome(query)?.results;
    },
    async search(query) {
      return (await lookup(query)).results;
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
  const allowSetup = createRateLimiter(SETUP_GEOCODE_RATE_LIMIT, RATE_WINDOW_MS);

  // Nobody signed in and no trusted device: only the first-run setup page, before there is a household.
  const scopeOf = (req: FastifyRequest): Scope => (!req.auth && !req.homewickDevice ? 'setup' : 'household');
  const permitted = (req: FastifyRequest, scope: Scope): boolean => allow(req.ip) && (scope !== 'setup' || allowSetup('all'));

  // Public: the first-run setup screen looks up the household's location before anyone can sign in.
  // Always an array, for every existing caller; `/api/geocode/lookup` below says why when it is empty.
  app.get('/api/geocode', { config: { public: true } }, async (req): Promise<GeocodeResult[]> => {
    const q = normalise(queryString(req.query, 'q') ?? '');
    if (invalidQuery(q)) return [];
    const scope = scopeOf(req);
    const hit = geocoder.cachedOutcome(q, scope);
    if (hit) return hit.results;
    if (!permitted(req, scope)) throw httpError(429, 'rate_limited', 'Too many searches — please wait a minute and try again');
    return (await geocoder.lookup(q, { scope })).results;
  });

  // The same search with a status, as a typed answer: nothing found, could not ask, not allowed to ask, and so on.
  app.get('/api/geocode/lookup', { config: { public: true } }, async (req): Promise<GeocodeOutcome> => {
    const q = normalise(queryString(req.query, 'q') ?? '');
    const bad = invalidQuery(q);
    if (bad) return { status: 'invalid', results: [], kind: null, message: bad };
    const scope = scopeOf(req);
    const hit = geocoder.cachedOutcome(q, scope);
    if (hit) return hit;
    if (!permitted(req, scope)) return { status: 'throttled', results: [], kind: null, message: MESSAGES.throttled, retryAfterSeconds: 60 };
    return geocoder.lookup(q, { scope });
  });

  app.services.geocode = { search: (query) => geocoder.search(query), lookup: (query) => geocoder.lookup(query) };

  return geocoder;
}
