/**
 * Places: place search for events ("Center Parcs Longleat") and the map tiles behind the place picker.
 *
 *   GET /api/places/search?q=[&anywhere=1]   → PlaceSearchResult[]   (OpenStreetMap Nominatim)
 *   GET /api/places/reverse?lat=&lon=        → PlaceSearchResult | null
 *   GET /api/map/status                      → MapStatus
 *   GET /api/map/tiles/:z/:x/:y.png          → a map tile, fetched by this server and cached
 *
 * `anywhere=1` on search is the one addition to the shared contract: it searches worldwide instead of only the
 * household's country (the picker offers it when nothing is found nearby).
 *
 * Signed-in members only (wall displays get 403). Every outbound request is a registered provider
 * (core/providers/registry.ts: `osm-nominatim`, `osm-tiles`) and goes through the guarded helpers in core/outbound.ts,
 * so the household's address and the person's IP never reach OpenStreetMap, and nothing leaves a demo server.
 *
 * Nominatim's usage policy is why search is only ever asked on demand (never as people type), is queued one request a
 * second for the whole server, and is cached for 24 hours. The tile policy is why tiles are only fetched for what
 * is on screen, two at a time, kept for at least 7 days, and never prefetched.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { MapStatus, PlaceSearchResult } from '@homewick/shared';
import type { HomewickModule } from '../../core/types.js';
import { outboundRequest } from '../../core/outbound.js';
import { forbidden, HttpError, httpError } from '../../core/util.js';
import { createFairQueue } from '../attachments/originals.js';
import { failureReason, isRecord, queryString, reportHealth, warn } from '../home/common.js';
import { createRateLimiter } from '../home/geocode.js';
import { OSM_ATTRIBUTION, OSM_MAX_ZOOM, mapsProxy, mapsProxyIgnored, operatorTiles, tileUrl } from './config.js';
import { demoReverse, demoSearch, demoTile } from './demo.js';
import { LruCache, mapPlace, QueueFullError, RequestQueue } from './nominatim.js';

export const NOMINATIM = 'https://nominatim.openstreetmap.org';
export const OSM_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

const MIN_QUERY = 3;
const MAX_QUERY = 200;
const SEARCH_CACHE_MAX = 500;
const SEARCH_CACHE_MS = 24 * 3_600_000;
/** Uncached searches per client per minute. */
export const SEARCH_RATE_LIMIT = 20;
/** Tiles per client per minute (a busy map shows a few dozen at once). */
export const TILE_RATE_LIMIT = 600;
const TILE_CACHE_MAX = 1_500;
const TILE_MIN_KEEP_MS = 7 * 24 * 3_600_000;
const TILE_MAX_KEEP_MS = 30 * 24 * 3_600_000;
const TILE_MAX_BYTES = 1_000_000;
const TILE_CONCURRENCY = 2;
/** What the tiles kept in memory may take between them. */
const TILE_CACHE_BYTES = 64 * 1024 * 1024;
/** Tiles one person, and everyone together, may have waiting to be fetched. */
export const TILE_WAITING_EACH = 120;
const TILE_WAITING_ALL = 360;
/** Place searches one person may have waiting, so that there is room in the line for everyone else. */
const SEARCH_WAITING_EACH = 3;
const JSON_MAX_BYTES = 1_000_000;

interface CachedTile {
  body: Buffer;
  type: string;
}

const busy = () => httpError(429, 'busy', 'Place search is busy, try again in a moment');
const providerOff = (what: string) => new HttpError(503, 'provider-off', `${what} is switched off on this server.`, { code: 'provider-off' });

const signedInMember = (req: FastifyRequest): void => {
  if (!req.auth || req.auth.role === 'display') throw forbidden();
};
const clientOf = (req: FastifyRequest): string => req.auth?.memberId ?? req.ip;

/** The household's country as a Nominatim country code: "gb" when it is the UK or not known. */
export function countryCode(setting: string | undefined | null): string {
  const c = (setting ?? '').trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(c) || c === 'uk') return 'gb';
  return c;
}

/** The longest max-age an upstream tile response allows, in ms (0 when it gives none). */
const maxAgeMs = (cacheControl: string | null): number => {
  const m = /(?:^|[\s,])max-age=(\d+)/i.exec(cacheControl ?? '');
  return m ? Number(m[1]) * 1000 : 0;
};

/** The body, read a piece at a time and dropped as soon as it passes `max` (counted after any decompression). */
async function readCapped(res: Response, max: number): Promise<Buffer> {
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new Error('The map service sent more than expected');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function registerPlaces(app: FastifyInstance): void {
  const searchCache = new LruCache<PlaceSearchResult[]>(SEARCH_CACHE_MAX, SEARCH_CACHE_MS);
  const reverseCache = new LruCache<PlaceSearchResult | null>(SEARCH_CACHE_MAX, SEARCH_CACHE_MS);
  const inflight = new Map<string, Promise<unknown>>();
  const queue = new RequestQueue(1_000, 10, SEARCH_WAITING_EACH);
  const allowSearch = createRateLimiter(SEARCH_RATE_LIMIT, 60_000);
  const allowTile = createRateLimiter(TILE_RATE_LIMIT, 60_000);
  const tiles = new LruCache<CachedTile>(TILE_CACHE_MAX, TILE_MIN_KEEP_MS, TILE_CACHE_BYTES, (t) => t.body.length);
  /** Tiles being fetched or waiting to be, each with everyone who is asking for it. */
  const tileInflight = new Map<string, { tile: Promise<CachedTile>; asking: (() => boolean)[] }>();
  const tileQueue = createFairQueue({ atOnce: TILE_CONCURRENCY, waitingEach: TILE_WAITING_EACH, waitingAll: TILE_WAITING_ALL });
  const lastHealth = new Map<string, { ok: boolean; at: number }>();

  const proxy = (): string | null => mapsProxy();
  const demo = app.config.demo;

  const op = operatorTiles();
  if (op && !demo) app.log.info({ host: op.host }, 'maps: map tiles come from the operator\'s own tile service (HOMEWICK_MAP_TILE_URL); its terms are the operator\'s responsibility');
  else if (process.env.HOMEWICK_MAP_TILE_URL?.trim() && !demo) app.log.warn('HOMEWICK_MAP_TILE_URL needs to be an https:// address containing {z}, {x} and {y}; ignoring it');
  if (mapsProxyIgnored()) app.log.warn('HOMEWICK_MAPS_PROXY is not an http://host:port address; place search and maps connect directly');

  const searchOn = (): boolean => demo || app.providers.permits('osm-nominatim');
  /** Where tiles come from right now: the operator's service anywhere, else OpenStreetMap where it is switched on. */
  const tileSource = (): { template: string; maxZoom: number; attribution: { text: string; url: string } } | null => {
    if (demo) return null;
    const own = operatorTiles();
    if (own) return { template: own.template, maxZoom: own.maxZoom, attribution: own.attribution };
    if (app.providers.permits('osm-tiles')) return { template: OSM_TILES, maxZoom: OSM_MAX_ZOOM, attribution: { ...OSM_ATTRIBUTION } };
    return null;
  };

  /** Report how an outside service is doing: every search, but tiles only when it changes or every 5 minutes. */
  const health = (name: string, ok: boolean, message: string, always = true): void => {
    const last = lastHealth.get(name);
    const now = Date.now();
    if (!always && last && last.ok === ok && now - last.at < 300_000) return;
    lastHealth.set(name, { ok, at: now });
    reportHealth(app, name, ok, message);
  };

  async function fetchUpstream(url: URL, accept: string): Promise<Response> {
    const res = await outboundRequest(url, { headers: { 'user-agent': app.providers.userAgent(), accept }, signal: AbortSignal.timeout(10_000), proxy: proxy() ?? undefined });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => undefined);
      throw Object.assign(new Error(`HTTP ${res.status} from ${url.host}`), { upstreamStatus: res.status });
    }
    return res;
  }

  /** One request to Nominatim, in the queue. Answers are cached by the callers. */
  async function nominatim(path: string, params: Record<string, string>, who: string): Promise<unknown> {
    const url = new URL(`${NOMINATIM}${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    try {
      const body = await queue.run(async () => JSON.parse((await readCapped(await fetchUpstream(url, 'application/json'), JSON_MAX_BYTES)).toString('utf8')) as unknown, who);
      health('places', true, 'Place search answered');
      return body;
    } catch (err) {
      if (err instanceof QueueFullError) throw busy();
      warn(app, 'places: Nominatim request failed', err);
      health('places', false, `Place search couldn't be reached: ${failureReason(err)}`);
      throw httpError(502, 'places_unavailable', 'Place search couldn’t be reached. Try again in a moment.');
    }
  }

  /** Share one upstream request between identical callers. */
  function once<T>(key: string, work: () => Promise<T>): Promise<T> {
    let p = inflight.get(key) as Promise<T> | undefined;
    if (!p) {
      p = work().finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    return p;
  }

  app.get('/api/places/search', async (req): Promise<PlaceSearchResult[]> => {
    signedInMember(req);
    const q = (queryString(req.query, 'q') ?? '').trim().replace(/\s+/g, ' ');
    if (q.length < MIN_QUERY || q.length > MAX_QUERY) throw httpError(400, 'validation', `Type ${MIN_QUERY} to ${MAX_QUERY} characters to search for a place.`);
    const anywhere = queryString(req.query, 'anywhere') === '1';
    if (demo) return demoSearch(q);
    if (!searchOn()) throw providerOff('Place search');
    const country = anywhere ? null : countryCode(app.settings.get().country);
    const key = `${country ?? '*'}|${q.toLowerCase()}`;
    const hit = searchCache.get(key);
    if (hit) return hit;
    if (!allowSearch(clientOf(req))) throw httpError(429, 'rate_limited', 'Too many searches. Please wait a minute and try again.');
    return once(`s|${key}`, async () => {
      const params: Record<string, string> = { q, format: 'jsonv2', addressdetails: '1', namedetails: '1', limit: '8', 'accept-language': 'en-GB' };
      if (country) params.countrycodes = country;
      const body = await nominatim('/search', params, clientOf(req));
      const results = (Array.isArray(body) ? body : []).map(mapPlace).filter((r): r is PlaceSearchResult => r !== null);
      searchCache.set(key, results);
      return results;
    });
  });

  app.get('/api/places/reverse', async (req): Promise<PlaceSearchResult | null> => {
    signedInMember(req);
    const num = (name: string): number => {
      const raw = (queryString(req.query, name) ?? '').trim();
      return raw === '' ? NaN : Number(raw);
    };
    const lat = num('lat');
    const lon = num('lon');
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw httpError(400, 'validation', 'lat must be between -90 and 90 and lon between -180 and 180.');
    if (demo) return demoReverse(lat, lon);
    if (!searchOn()) throw providerOff('Place search');
    const key = `${lat.toFixed(5)},${lon.toFixed(5)}`;
    const hit = reverseCache.get(key);
    if (hit !== undefined) return hit;
    if (!allowSearch(clientOf(req))) throw httpError(429, 'rate_limited', 'Too many searches. Please wait a minute and try again.');
    return once(`r|${key}`, async () => {
      const body = await nominatim('/reverse', { lat: lat.toFixed(6), lon: lon.toFixed(6), format: 'jsonv2', addressdetails: '1', namedetails: '1', zoom: '18', 'accept-language': 'en-GB' }, clientOf(req));
      const found = isRecord(body) && !body.error ? mapPlace(body) : null;
      reverseCache.set(key, found);
      return found;
    });
  });

  app.get('/api/map/status', async (req): Promise<MapStatus> => {
    signedInMember(req);
    if (demo) return { search: true, tiles: true, attribution: [{ text: 'Map preview (demo)', url: '' }], maxZoom: OSM_MAX_ZOOM };
    const search = searchOn();
    const source = tileSource();
    const attribution: MapStatus['attribution'] = [];
    if (search) attribution.push({ ...OSM_ATTRIBUTION });
    if (source && !attribution.some((a) => a.text === source.attribution.text)) attribution.push(source.attribution);
    return { search, tiles: source !== null, attribution, maxZoom: source?.maxZoom ?? OSM_MAX_ZOOM };
  });

  async function fetchTile(template: string, z: number, x: number, y: number): Promise<CachedTile> {
    const res = await fetchUpstream(tileUrl(template, z, x, y), 'image/png,image/*;q=0.8');
    const type = (res.headers.get('content-type') ?? 'image/png').split(';')[0].trim().toLowerCase();
    if (!/^image\/(png|jpeg|webp)$/.test(type)) throw new Error('The map service did not send a picture');
    const body = await readCapped(res, TILE_MAX_BYTES);
    const keep = Math.min(Math.max(TILE_MIN_KEEP_MS, maxAgeMs(res.headers.get('cache-control'))), TILE_MAX_KEEP_MS);
    tiles.set(`${template}|${z}/${x}/${y}`, { body, type }, keep);
    return { body, type };
  }

  /** Has whoever asked for this gone away? */
  const gone = (req: FastifyRequest, reply: FastifyReply) => (): boolean => reply.raw.destroyed || req.raw.socket.destroyed === true;

  app.get<{ Params: { z: string; x: string; y: string } }>('/api/map/tiles/:z/:x/:y.png', async (req, reply) => {
    signedInMember(req);
    const { z: zs, x: xs, y: ys } = req.params;
    if (![zs, xs, ys].every((v) => /^\d{1,8}$/.test(v))) throw httpError(400, 'validation', 'That is not a map tile.');
    const z = Number(zs);
    const x = Number(xs);
    const y = Number(ys);
    const send = (body: Buffer, type: string) =>
      reply.header('content-type', type).header('cache-control', 'private, max-age=604800').header('x-content-type-options', 'nosniff').send(body);
    if (demo) {
      if (z > OSM_MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) throw httpError(400, 'validation', 'That is not a map tile.');
      return send(demoTile(), 'image/png');
    }
    const source = tileSource();
    if (!source) throw httpError(404, 'maps_off', 'Maps are switched off on this server.');
    if (z > source.maxZoom || x >= 2 ** z || y >= 2 ** z) throw httpError(400, 'validation', 'That is not a map tile.');
    if (!allowTile(clientOf(req))) throw httpError(429, 'rate_limited', 'Too many map tiles requested. Please wait a moment.');
    const key = `${source.template}|${z}/${x}/${y}`;
    let tile = tiles.get(key);
    if (!tile) {
      let p = tileInflight.get(key);
      if (p) p.asking.push(gone(req, reply));
      else {
        // People take turns, and a tile nobody is waiting for any more is not fetched.
        const asking = [gone(req, reply)];
        const fetched = tileQueue(clientOf(req), () => fetchTile(source.template, z, x, y), () => asking.every((hasLeft) => hasLeft())).finally(() => tileInflight.delete(key));
        p = { tile: fetched, asking };
        tileInflight.set(key, p);
      }
      try {
        tile = await p.tile;
        health('map-tiles', true, 'Map tiles loaded', false);
      } catch (err) {
        if (err instanceof HttpError && err.code === 'busy') throw httpError(429, 'busy', 'The map is busy. Try again in a moment.');
        if ((err as { upstreamStatus?: number }).upstreamStatus === 404) throw httpError(404, 'not_found', 'There is no map tile there.');
        warn(app, 'maps: tile request failed', err);
        health('map-tiles', false, `Map tiles couldn't be loaded: ${failureReason(err)}`, false);
        throw httpError(502, 'tiles_unavailable', 'The map couldn’t be loaded. Try again in a moment.');
      }
    }
    return send(tile.body, tile.type);
  });
}

const mod: HomewickModule = {
  name: 'places',
  migrations: [],
  register(app) {
    registerPlaces(app);
  },
};

export default mod;
