/**
 * Public standard prices for the genuine-saving check, read live from an attraction's own price page
 * (only pages whose robots.txt and terms allow it). Each price is the lowest published per-person price for
 * that ticket, so a saving worked out against it is the smallest the family could make, never an inflated one.
 */
import type { FastifyInstance } from 'fastify';
import { safeRequest } from '../safeFetch.js';
import { decodeEntities } from '../text.js';
import type { OffersStore, PriceCheckRow } from './store.js';

export interface LivePrice {
  /** Stable id: a refresh replaces the row. */
  id: string;
  label: string;
  keywords: string[];
  price: number;
}

export interface PricePage {
  id: string;
  name: string;
  host: string;
  url: string;
  terms: string;
  parse(text: string): LivePrice[];
}

/** Page text with tags, scripts and styles removed and spaces collapsed. */
export function pageText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

const money = (s: string | undefined): number | null => {
  if (!s) return null;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 && n < 1000 ? Math.round(n * 100) / 100 : null;
};

function pick(text: string, re: RegExp, make: (n: number) => LivePrice): LivePrice[] {
  const n = money(re.exec(text)?.[1]);
  return n === null ? [] : [make(n)];
}

/**
 * Pages whose published prices are read for the genuine-saving check. None are built in: a saving is
 * checked against a price the family entered or imported.
 */
export const PRICE_PAGES: PricePage[] = [];

/** How long a live price counts as current for a confirmed saving. */
export const LIVE_PRICE_MAX_AGE_DAYS = 14;
/** How often the pages are read. */
export const LIVE_PRICE_INTERVAL_DAYS = 7;

export const liveOrigin = (pageId: string) => `live:${pageId}`;
export const isLiveOrigin = (origin: string) => origin.startsWith('live:');
export const livePage = (origin: string) => PRICE_PAGES.find((p) => liveOrigin(p.id) === origin) ?? null;

export interface RefreshOptions {
  now?: Date;
  /** Read a page's HTML (tests pass recorded pages). Defaults to a safe, honest GET. */
  fetchText?: (url: string) => Promise<string>;
}

const readPage = async (url: string) => (await safeRequest(url, { accept: 'text/html', maxBytes: 4 * 1024 * 1024, timeoutMs: 20_000 })).text;

/** Read one page and store its prices. Returns how many were stored (0 = the layout changed or it failed). */
export async function refreshPricePage(app: FastifyInstance, store: OffersStore, page: PricePage, opts: RefreshOptions = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const health = (status: 'ok' | 'warning' | 'error', message: string | null) =>
    app.services.health?.report(`discover-price-${page.id}`, { label: `Discover: ${page.name} prices`, status, ok: status === 'ok', verified: true, message });
  try {
    const prices = page.parse(pageText(await (opts.fetchText ?? readPage)(page.url)));
    if (!prices.length) {
      health('warning', 'No prices found: the page layout may have changed');
      return 0;
    }
    const at = now.toISOString();
    for (const p of prices) {
      const row: PriceCheckRow = { id: p.id, label: p.label, keywords: p.keywords, price: p.price, url: page.url, origin: liveOrigin(page.id), checkedAt: at, checkedBy: null };
      store.savePriceCheck(row);
    }
    health('ok', `${prices.length} prices read live (verified)`);
    return prices.length;
  } catch (err) {
    health('error', `Could not read the price page (${err instanceof Error ? err.message.slice(0, 80) : 'error'})`);
    return 0;
  }
}

/** Read every page whose prices are older than the interval (or all, when `force`). */
export async function refreshLivePrices(app: FastifyInstance, store: OffersStore, opts: RefreshOptions & { force?: boolean } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const checks = store.priceChecks();
  let stored = 0;
  for (const page of PRICE_PAGES) {
    const last = checks.filter((c) => c.origin === liveOrigin(page.id)).reduce((m, c) => (c.checkedAt > m ? c.checkedAt : m), '');
    const due = !last || now.getTime() - Date.parse(last) > (LIVE_PRICE_INTERVAL_DAYS - 1) * 86_400_000;
    if (opts.force || due) stored += await refreshPricePage(app, store, page, { ...opts, now });
  }
  return stored;
}
