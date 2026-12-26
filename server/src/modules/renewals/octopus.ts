/**
 * Live reference tariffs from Octopus Energy's public, key-less API.
 *
 * This is ONE supplier's published prices — useful as a yardstick next to the
 * price cap, not a market comparison. Everything here fails soft: any network
 * or shape problem resolves to `null` and the comparison simply carries on
 * without supplier figures.
 *
 * API (https://developer.octopus.energy/rest/):
 *   GET /v1/products/                         → { results: Product[], next }
 *   GET /v1/products/<code>/                  → { single_register_electricity_tariffs: { _A: { direct_debit_monthly: {...} } }, … }
 *   GET /v1/industry/grid-supply-points/?postcode=BS1  → { results: [{ group_id: "_L" }] }
 */
import { readCapped } from '../discover/safeFetch.js';
import { DEFAULT_GSP_REGION, GSP_REGIONS, OCTOPUS_API } from './data.js';

const USER_AGENT = 'Homewick/0.1 (self-hosted family hub)';
const TIMEOUT_MS = 8_000;
const MAX_PRODUCT_PAGES = 3;
/** Far more than a page of products or one product's prices. */
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_NAME = 80;

export interface SupplierTariff {
  /** Stable id for the reference: "octopus-variable" / "octopus-fixed-12m". */
  id: string;
  /** "Octopus — Flexible Octopus" */
  name: string;
  productCode: string;
  fixed: boolean;
  /** Pence per kWh / pence per day, including VAT, paying by monthly Direct Debit. */
  electricityUnitRate: number;
  electricityStandingCharge: number;
  gasUnitRate: number | null;
  gasStandingCharge: number | null;
}

export interface SupplierSnapshot {
  /** Region letter the prices are for, e.g. "_L". */
  region: string;
  tariffs: SupplierTariff[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** GET a JSON document. Uses `globalThis.fetch` at call time (so tests can stub it) and throws on any failure. */
async function getJson(url: string): Promise<unknown> {
  const res = await globalThis.fetch(url, {
    headers: { accept: 'application/json', 'user-agent': USER_AGENT },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    // The API answers where it is asked; being sent somewhere else is a failure.
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return JSON.parse(new TextDecoder().decode(await readCapped(res, MAX_BYTES))) as unknown;
}

/* ─────────────────────────────────── Region ─────────────────────────────────── */

export const isGspRegion = (value: unknown): value is string => typeof value === 'string' && Object.hasOwn(GSP_REGIONS, value);

/**
 * Split a UK postcode into what we are willing to send: the outward half
 * ("BS1") first, the whole thing only if that is ambiguous. Null when it does
 * not look like a UK postcode at all.
 */
export function postcodeParts(raw: string): { outward: string; full: string | null } | null {
  const compact = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const full = /^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})$/.exec(compact);
  if (full) return { outward: full[1], full: `${full[1]} ${full[2]}` };
  if (/^[A-Z]{1,2}\d[A-Z\d]?$/.test(compact)) return { outward: compact, full: null };
  return null;
}

async function regionsFor(postcode: string): Promise<string[]> {
  const body = await getJson(`${OCTOPUS_API}/industry/grid-supply-points/?postcode=${encodeURIComponent(postcode)}`);
  const results = isRecord(body) && Array.isArray(body.results) ? body.results : [];
  return [...new Set(results.map((r) => (isRecord(r) ? r.group_id : null)).filter(isGspRegion))];
}

/**
 * The electricity region for a postcode, or null when it cannot be worked out.
 * Only the outward half of the postcode leaves the house unless that half
 * straddles two regions.
 */
export async function lookupRegion(postcode: string): Promise<string | null> {
  const parts = postcodeParts(postcode);
  if (!parts) return null;
  const byOutward = await regionsFor(parts.outward);
  if (byOutward.length === 1) return byOutward[0];
  if (byOutward.length === 0 || !parts.full) return null;
  const byFull = await regionsFor(parts.full);
  return byFull.length === 1 ? byFull[0] : null;
}

/* ────────────────────────────────── Products ────────────────────────────────── */

interface Product {
  code: string;
  displayName: string;
  isVariable: boolean;
  term: number | null;
  availableFrom: string;
}

const stringOf = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A household import tariff anyone can sign up to today. */
function toProduct(raw: unknown, now: Date): Product | null {
  if (!isRecord(raw)) return null;
  const code = stringOf(raw.code);
  if (!code || !/^[A-Z0-9-]+$/i.test(code)) return null;
  if (raw.direction !== 'IMPORT' || raw.brand !== 'OCTOPUS_ENERGY') return null;
  if (raw.is_business === true || raw.is_prepay === true || raw.is_tracker === true || raw.is_restricted === true) return null;
  const from = stringOf(raw.available_from);
  const to = stringOf(raw.available_to);
  if (from && new Date(from).getTime() > now.getTime()) return null;
  if (to && new Date(to).getTime() <= now.getTime()) return null;
  return {
    code,
    displayName: (stringOf(raw.display_name) || stringOf(raw.full_name) || code).slice(0, MAX_NAME),
    isVariable: raw.is_variable === true,
    term: typeof raw.term === 'number' ? raw.term : null,
    availableFrom: from,
  };
}

/** Time-of-use and device-linked tariffs are not comparable with a single unit rate. */
const SMART = /agile|tracker|\bgo\b|cosy|flux|intelligent|snug|heat|\bev\b|power pack|outgoing/i;

const newest = (a: Product, b: Product) => b.availableFrom.localeCompare(a.availableFrom);

/** Pick the standard variable tariff and a 12-month fix out of the product list. */
export function pickProducts(rawProducts: unknown[], now: Date): { variable: Product | null; fixed: Product | null } {
  const products = rawProducts.map((p) => toProduct(p, now)).filter((p): p is Product => p !== null && !SMART.test(p.displayName));
  const variable =
    products.filter((p) => p.isVariable && (/^VAR-/i.test(p.code) || /flexible/i.test(p.displayName))).sort(newest)[0] ?? null;
  const fixes = products.filter((p) => !p.isVariable && p.term === 12 && /fix/i.test(`${p.code} ${p.displayName}`)).sort(newest);
  // Prefer the plain "Octopus 12M Fixed" over loyalty or partner variants when both are on sale.
  const fixed = fixes.find((p) => /^octopus 12m fixed/i.test(p.displayName)) ?? fixes[0] ?? null;
  return { variable, fixed };
}

async function listProducts(): Promise<unknown[]> {
  const all: unknown[] = [];
  let url: string | null = `${OCTOPUS_API}/products/?is_business=false&is_prepay=false&page_size=100`;
  for (let page = 0; url && page < MAX_PRODUCT_PAGES; page++) {
    const body = await getJson(url);
    if (!isRecord(body) || !Array.isArray(body.results)) throw new Error('unexpected product list shape');
    all.push(...body.results);
    // Only ever follow a link back to the same API.
    url = typeof body.next === 'string' && body.next.startsWith(`${OCTOPUS_API}/products/`) ? body.next : null;
  }
  return all;
}

/** A rate in pence, or null when it is missing or implausible. */
function pence(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? Math.round(value * 100) / 100 : null;
}

function ratesFor(tariffs: unknown, region: string): { unit: number; standing: number } | null {
  if (!isRecord(tariffs)) return null;
  const regional = tariffs[region];
  const dd = isRecord(regional) ? regional.direct_debit_monthly : null;
  if (!isRecord(dd)) return null;
  const unit = pence(dd.standard_unit_rate_inc_vat, 200);
  const standing = pence(dd.standing_charge_inc_vat, 500);
  return unit !== null && unit > 0 && standing !== null ? { unit, standing } : null;
}

/** Map one product's detail document onto the rates for a region. Null when it has no single-rate electricity price there. */
export function mapProduct(detail: unknown, product: Pick<Product, 'code' | 'displayName' | 'isVariable'>, region: string): SupplierTariff | null {
  if (!isRecord(detail)) return null;
  const electricity = ratesFor(detail.single_register_electricity_tariffs, region);
  if (!electricity) return null;
  const gas = ratesFor(detail.single_register_gas_tariffs, region);
  const displayName = (stringOf(detail.display_name) || product.displayName).slice(0, MAX_NAME);
  return {
    id: product.isVariable ? 'octopus-variable' : 'octopus-fixed-12m',
    name: /octopus/i.test(displayName) ? displayName : `Octopus ${displayName}`,
    productCode: product.code,
    fixed: !product.isVariable,
    electricityUnitRate: electricity.unit,
    electricityStandingCharge: electricity.standing,
    gasUnitRate: gas?.unit ?? null,
    gasStandingCharge: gas?.standing ?? null,
  };
}

/**
 * Fetch Octopus's standard variable tariff and a 12-month fix for a region.
 * Resolves null on any failure, or when neither could be read.
 */
export async function fetchSupplierTariffs(region: string, now: Date): Promise<SupplierSnapshot | null> {
  const gsp = isGspRegion(region) ? region : DEFAULT_GSP_REGION;
  try {
    const { variable, fixed } = pickProducts(await listProducts(), now);
    const wanted = [variable, fixed].filter((p): p is Product => p !== null);
    const details = await Promise.allSettled(wanted.map((p) => getJson(`${OCTOPUS_API}/products/${encodeURIComponent(p.code)}/`)));
    const tariffs: SupplierTariff[] = [];
    details.forEach((result, i) => {
      if (result.status !== 'fulfilled') return;
      const mapped = mapProduct(result.value, wanted[i], gsp);
      if (mapped) tariffs.push(mapped);
    });
    return tariffs.length ? { region: gsp, tariffs } : null;
  } catch {
    return null;
  }
}
