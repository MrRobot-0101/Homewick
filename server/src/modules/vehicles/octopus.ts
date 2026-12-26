/**
 * Half-hourly prices from Octopus Agile's public, key-less API.
 *
 *   GET https://api.octopus.energy/v1/products/                       → { results: [{ code, direction, brand, available_from, available_to }], next }
 *   GET …/v1/products/{product}/electricity-tariffs/E-1R-{product}-{region}/standard-unit-rates/?period_from=…&period_to=…
 *                                                                     → { results: [{ value_inc_vat, valid_from, valid_to }], next }
 *
 * Everything here throws on failure; the caller keeps the last good prices and carries on.
 */
import type { AgileRate } from './charging.js';
import { readCapped } from './fuelprices.js';

export const OCTOPUS_API = 'https://api.octopus.energy/v1';
const USER_AGENT = 'Homewick/0.1 (self-hosted family hub)';
const TIMEOUT_MS = 8_000;
const MAX_PAGES = 4;
/** Far more than a page of prices or products needs. */
const MAX_BODY_BYTES = 1024 * 1024;
/** We ask for two days at most, which is about a hundred half hours. */
const MAX_RATES = 200;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Electricity regions (grid supply areas), by the letter Octopus uses in tariff codes. */
export const AGILE_REGIONS: Record<string, string> = {
  A: 'Eastern England',
  B: 'East Midlands',
  C: 'London',
  D: 'Merseyside and North Wales',
  E: 'West Midlands',
  F: 'North East England',
  G: 'North West England',
  H: 'Southern England',
  J: 'South East England',
  K: 'South Wales',
  L: 'South West England',
  M: 'Yorkshire',
  N: 'Southern Scotland',
  P: 'Northern Scotland',
};
export const isAgileRegion = (v: unknown): v is string => typeof v === 'string' && Object.hasOwn(AGILE_REGIONS, v);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

async function getJson(fetch: FetchLike, url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from Octopus`);
  return JSON.parse(await readCapped(res, MAX_BODY_BYTES)) as unknown;
}

/** Only follow "next" links that stay on the Octopus API. */
const safeNext = (next: unknown): string | null => (typeof next === 'string' && next.startsWith(`${OCTOPUS_API}/`) ? next : null);

/** The code of the Agile import product on sale now, e.g. "AGILE-24-10-01". Throws when there is none. */
export async function findAgileProduct(fetch: FetchLike, now: Date): Promise<string> {
  let url: string | null = `${OCTOPUS_API}/products/?brand=OCTOPUS_ENERGY&is_business=false`;
  const found: { code: string; from: number }[] = [];
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const body = await getJson(fetch, url);
    if (!isRecord(body) || !Array.isArray(body.results)) throw new Error('Unexpected answer from Octopus');
    for (const p of body.results) {
      if (!isRecord(p) || typeof p.code !== 'string') continue;
      if (!/^AGILE-[A-Z0-9-]+$/.test(p.code)) continue;
      // "AGILE-OUTGOING-…" is the export tariff: what Octopus pays you, not what you pay.
      if (p.direction === 'EXPORT' || /OUTGOING|EXPORT/.test(p.code)) continue;
      if (p.is_business === true || p.is_prepay === true) continue;
      const to = typeof p.available_to === 'string' ? Date.parse(p.available_to) : NaN;
      if (!Number.isNaN(to) && to <= now.getTime()) continue;
      const from = typeof p.available_from === 'string' ? Date.parse(p.available_from) : 0;
      if (from > now.getTime()) continue;
      found.push({ code: p.code, from: Number.isNaN(from) ? 0 : from });
    }
    url = safeNext(body.next);
  }
  if (!found.length) throw new Error('No Agile tariff found');
  return found.sort((a, b) => b.from - a.from)[0].code;
}

/** Half-hourly unit rates for a product and region between two instants, oldest first. */
export async function fetchAgileRates(fetch: FetchLike, product: string, region: string, from: Date, to: Date): Promise<AgileRate[]> {
  if (!isAgileRegion(region)) throw new Error('Unknown region');
  if (!/^[A-Z0-9-]+$/.test(product)) throw new Error('Unknown product');
  const query = new URLSearchParams({ period_from: from.toISOString(), period_to: to.toISOString(), page_size: '250' });
  let url: string | null = `${OCTOPUS_API}/products/${product}/electricity-tariffs/E-1R-${product}-${region}/standard-unit-rates/?${query}`;
  const out: AgileRate[] = [];
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const body = await getJson(fetch, url);
    if (!isRecord(body) || !Array.isArray(body.results)) throw new Error('Unexpected answer from Octopus');
    for (const r of body.results) {
      if (!isRecord(r) || typeof r.value_inc_vat !== 'number' || !Number.isFinite(r.value_inc_vat)) continue;
      const start = typeof r.valid_from === 'string' ? Date.parse(r.valid_from) : NaN;
      const end = typeof r.valid_to === 'string' ? Date.parse(r.valid_to) : NaN;
      if (Number.isNaN(start) || Number.isNaN(end) || end <= start) continue;
      out.push({ from: start, to: end, rate: r.value_inc_vat });
    }
    url = safeNext(body.next);
  }
  const byStart = new Map(out.map((r) => [r.from, r]));
  if (byStart.size > MAX_RATES) throw new Error('Too many prices from Octopus');
  return [...byStart.values()].sort((a, b) => a.from - b.from);
}
