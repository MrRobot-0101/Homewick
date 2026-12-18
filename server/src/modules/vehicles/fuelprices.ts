/**
 * Forecourt fuel prices from the UK's open price data (optional; an admin switches it on).
 *
 * Under the CMA's interim fuel-price transparency scheme each participating retailer publishes one
 * JSON file of its sites, refreshed through the day:
 *
 *   { "last_updated": "17/07/2023 09:25:27",
 *     "stations": [ { "site_id", "brand", "address", "postcode",
 *                     "location": { "latitude": 51.6, "longitude": -3.9 },
 *                     "prices": { "E10": 140.9, "E5": 150.9, "B7": 145.9, "SDV": 155.9 } } ] }
 *
 * Prices are pence per litre (a few files have given pounds, 1.409, or tenths of a penny, 1409:
 * both are recognised). E10 is ordinary petrol, B7 ordinary diesel. The government's statutory Fuel
 * Finder scheme publishes the same kind of per-site prices; files in either shape that list sites
 * with a `prices` object are read. The feed addresses are a setting, so the list can change.
 *
 * Nothing here has been run against the live feeds (outbound network is blocked where it was
 * built): it is written from the published format and tested against stand-ins.
 */
import { outboundRequest } from '../../core/outbound.js';

/** Retailer feeds published under the CMA's interim scheme, as a starting point. Check them before relying on them. */
export const SUGGESTED_FEEDS = [
  'https://storelocator.asda.com/fuel_prices_data.json',
  'https://www.bp.com/en_gb/united-kingdom/home/fuelprices/fuel_prices_data.json',
  'https://www.morrisons.com/fuel-prices/fuel.json',
  'https://api.sainsburys.co.uk/v1/exports/latest/fuel_prices_data.json',
  'https://www.tesco.com/fuel_prices/fuel_prices_data.json',
  'https://jetlocal.co.uk/fuel_prices_data.json',
  'https://applegreenstores.com/fuel-prices/data.json',
  'https://fuel.motorfuelgroup.com/fuel_prices_data.json',
];

const TIMEOUT_MS = 15_000;
/** The biggest file read from one feed (the larger retailers' files are a few megabytes). */
export const MAX_FEED_BYTES = 20 * 1024 * 1024;
const USER_AGENT = 'Homewick/0.1 (self-hosted family hub)';
/** At least this many sites near home before a "near home" average is used. */
const MIN_NEAR = 3;

export interface Site {
  id: string;
  lat: number | null;
  lon: number | null;
  /** Pence per litre. */
  petrol: number | null;
  diesel: number | null;
}

export interface FeedAverages {
  petrol: number | null;
  diesel: number | null;
  stations: number;
  area: 'near-home' | 'national';
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** A price as pence per litre, or null when it is not believable. */
export function pencePerLitre(raw: unknown): number | null {
  let n = num(raw);
  if (n === null || n <= 0) return null;
  if (n < 10) n *= 100; // pounds
  else if (n > 1000) n /= 10; // tenths of a penny
  return n >= 50 && n <= 500 ? Math.round(n * 10) / 10 : null;
}

/** Is this an address Homewick may fetch? https only, a real host name, nothing on the home network. */
export function safeFeedUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan') || host === 'localhost' || host.endsWith('.localhost')) return false;
  // No IP addresses at all: forecourt feeds live on retailers' own names.
  if (/^\d+(\.\d+){3}$/.test(host) || host.startsWith('[') || host.includes(':')) return false;
  return true;
}

function priceOf(prices: unknown, codes: string[]): number | null {
  if (isRecord(prices)) {
    for (const code of codes) {
      const key = Object.keys(prices).find((k) => k.toUpperCase() === code);
      if (key) {
        const p = pencePerLitre(prices[key]);
        if (p !== null) return p;
      }
    }
    return null;
  }
  // Also a list: [{ fuel_type: "E10", price: 140.9 }]
  if (Array.isArray(prices)) {
    for (const code of codes) {
      for (const item of prices) {
        if (!isRecord(item)) continue;
        const type = String(item.fuel_type ?? item.fuelType ?? item.type ?? '').toUpperCase();
        if (type === code) {
          const p = pencePerLitre(item.price ?? item.value);
          if (p !== null) return p;
        }
      }
    }
  }
  return null;
}

/** The sites in one feed's JSON. Lenient: anything not understood is skipped, never thrown. */
export function parseFeed(body: unknown, feedIndex = 0): Site[] {
  const list = Array.isArray(body) ? body : isRecord(body) ? (body.stations ?? body.sites ?? body.data ?? body.results) : null;
  if (!Array.isArray(list)) return [];
  const out: Site[] = [];
  list.forEach((s, i) => {
    if (!isRecord(s)) return;
    const loc = isRecord(s.location) ? s.location : s;
    const lat = num(loc.latitude ?? loc.lat);
    const lon = num(loc.longitude ?? loc.lng ?? loc.lon);
    const prices = s.prices ?? s.fuel_prices ?? s.fuelPrices;
    const petrol = priceOf(prices, ['E10', 'UNLEADED', 'E5']);
    const diesel = priceOf(prices, ['B7', 'DIESEL', 'SDV']);
    if (petrol === null && diesel === null) return;
    const id = String(s.site_id ?? s.siteId ?? s.node_id ?? s.id ?? `${feedIndex}:${i}`);
    out.push({
      id: `${String(s.brand ?? feedIndex)}:${id}`,
      lat: lat !== null && Math.abs(lat) <= 90 ? lat : null,
      lon: lon !== null && Math.abs(lon) <= 180 ? lon : null,
      petrol,
      diesel,
    });
  });
  return out;
}

/** Miles between two points (haversine). */
export function milesBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = 3958.8;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The average with the dearest and cheapest twentieth left out, so one odd price does not skew it. Pence, one decimal. */
function robustMean(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const cut = Math.floor(sorted.length * 0.05);
  const kept = sorted.slice(cut, sorted.length - cut);
  return Math.round((kept.reduce((s, v) => s + v, 0) / kept.length) * 10) / 10;
}

/** Average prices near home (within `radiusMiles`) when enough sites are near, else across the country. */
export function averagePrices(sites: Site[], home: { lat: number; lon: number } | null, radiusMiles: number): FeedAverages | null {
  const unique = [...new Map(sites.map((s) => [s.id, s])).values()];
  if (!unique.length) return null;
  const near = home ? unique.filter((s) => s.lat !== null && s.lon !== null && milesBetween(home, { lat: s.lat, lon: s.lon }) <= radiusMiles) : [];
  const useNear = near.filter((s) => s.petrol !== null || s.diesel !== null).length >= MIN_NEAR;
  const pool = useNear ? near : unique;
  const petrol = robustMean(pool.map((s) => s.petrol).filter((p): p is number => p !== null));
  const diesel = robustMean(pool.map((s) => s.diesel).filter((p): p is number => p !== null));
  if (petrol === null && diesel === null) return null;
  return { petrol, diesel, stations: pool.length, area: useNear ? 'near-home' : 'national' };
}

/** Read a response body as text, giving up past `max` bytes. */
async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > max) throw new Error('too big');
  if (!res.body) return await res.text();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new Error('too big');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * GET a feed, following up to three redirects, each of which must itself be a safe address. Every hop
 * resolves the name, refuses private answers and connects to the address it checked (`core/outbound.ts`).
 */
async function getFollowingSafeRedirects(url: string): Promise<Response | null> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    const res = await outboundRequest(new URL(current), { headers: { accept: 'application/json', 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status < 300 || res.status >= 400) return res;
    // A redirect's own body is never read: let its connection go at once rather than when the timeout fires.
    await res.body?.cancel().catch(() => undefined);
    const location = res.headers.get('location');
    if (!location) return null;
    const next = new URL(location, current).href;
    if (!safeFeedUrl(next)) return null;
    current = next;
  }
  return null;
}

export interface FetchResult {
  sites: Site[];
  /** How many feeds answered with something usable, and how many were asked. */
  answered: number;
  asked: number;
}

/** Fetch every feed (a few at a time). Never throws: a feed that fails just adds no sites. */
export async function fetchFeeds(urls: string[]): Promise<FetchResult> {
  const sites: Site[] = [];
  let answered = 0;
  const queue = urls.filter(safeFeedUrl).map((url, i) => ({ url, i }));
  const asked = queue.length;
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        const res = await getFollowingSafeRedirects(next.url);
        if (!res || !res.ok) {
          await res?.body?.cancel().catch(() => undefined);
          continue;
        }
        const found = parseFeed(JSON.parse(await readCapped(res, MAX_FEED_BYTES)) as unknown, next.i);
        if (found.length) {
          answered++;
          sites.push(...found);
        }
      } catch {
        // One feed down is not a reason to give up on the rest.
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { sites, answered, asked };
}

const HOUR = 3_600_000;
/** After failures in a row: an hour, then two, four… at most a day. */
export const feedRetryAfterMs = (failures: number): number => Math.min(24 * HOUR, HOUR * 2 ** Math.max(0, failures - 1));
/** Good prices are kept and not fetched again for a day. */
export const FEED_TTL_MS = 24 * HOUR;
