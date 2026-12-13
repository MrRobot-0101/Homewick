/**
 * Awin product feeds (https://wiki.awin.com/index.php/Product_Feeds_for_Publishers), for advertisers the
 * operator's Awin publisher account has been approved to promote.
 *
 * Set on the server only (never by a household, never sent to the browser): HOMEWICK_AWIN_API_KEY (the
 * publisher's feed key) and HOMEWICK_AWIN_FEED_IDS (the approved advertisers' feed ids). The provider registry
 * keeps this source off until the operator records the Awin agreement (HOMEWICK_PROVIDER_APPROVALS="awin=…").
 *
 * What is kept: the product name, the advertiser's name, its own prices and dates, and the tracked deep link
 * (`aw_deep_link`) exactly as Awin issues it, so the affiliate attribution survives. Images are not copied.
 * Offers from Awin are never given to an AI model or read aloud (core/providers: aiSummaries false).
 *
 * Not verified against a live feed: the download address and columns follow Awin's Create-a-Feed
 * documentation. Check the first real download before relying on it.
 */
import type { OfferKind } from '@homewick/shared';
import { HttpStatusError } from '../../safeFetch.js';
import { SourceError, type SourceContext } from '../types.js';
import type { OfferSourceAdapter, SourcedOffer } from './types.js';

const COLUMNS = [
  'aw_deep_link',
  'product_name',
  'aw_product_id',
  'merchant_name',
  'merchant_id',
  'search_price',
  'rrp_price',
  'store_price',
  'currency',
  'description',
  'merchant_category',
  'category_name',
  'valid_from',
  'valid_to',
  'in_stock',
  'is_for_sale',
] as const;
const MAX_ROWS_PER_FEED = 5000;

export function buildAwinUrl(key: string, feedId: string): string {
  const parts = ['apikey', encodeURIComponent(key), 'language', 'en', 'fid', encodeURIComponent(feedId), 'columns', COLUMNS.join(','), 'format', 'csv', 'delimiter', '%2C', 'adultcontent', '0'];
  return `https://productdata.awin.com/datafeed/download/${parts.join('/')}/`;
}

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and new lines inside quotes. */
export function parseCsv(text: string, maxRows = Infinity): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
      if (rows.length > maxRows) break;
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    if (row.some((f) => f !== '')) rows.push(row);
  }
  return rows;
}

const price = (s: string | undefined): number | null => {
  const n = Number((s ?? '').replace(/[^0-9.]/g, ''));
  return s && s.trim() && Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};
const day = (s: string | undefined): string | null => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

const KIND_WORDS: [RegExp, OfferKind][] = [
  [/\b(spa|massage|pamper)\b/i, 'spa'],
  [/\b(restaurant|dinner|lunch|afternoon tea|dining)\b/i, 'restaurant'],
  [/\b(ticket|theatre|attraction|zoo|theme park|day out|experience)\b/i, 'day-out'],
];

export function mapAwinRow(r: Record<string, string>): SourcedOffer | null {
  const url = (r.aw_deep_link ?? '').trim();
  const title = (r.product_name ?? '').trim();
  const id = (r.aw_product_id ?? '').trim();
  if (!url || !title || !id || !/^https:\/\//i.test(url)) return null;
  if (/^(0|no|false)$/i.test((r.is_for_sale ?? '').trim()) || /^(0|no|false)$/i.test((r.in_stock ?? '').trim())) return null;
  const now = price(r.search_price) ?? price(r.store_price);
  const was = price(r.rrp_price);
  const tags = [r.merchant_category, r.category_name].map((t) => (t ?? '').trim()).filter(Boolean);
  const kinds = [...new Set(KIND_WORDS.filter(([re]) => re.test(`${title} ${tags.join(' ')}`)).map(([, k]) => k))];
  return {
    sourceOfferId: id.slice(0, 200),
    title: title.slice(0, 300),
    description: (r.description ?? '').trim().slice(0, 2000) || null,
    provider: (r.merchant_name ?? '').trim() || 'Awin advertiser',
    // Exactly as Awin issues it: the tracked link carries the affiliate attribution.
    url,
    imageUrl: null,
    kinds,
    tags,
    standardPrice: was && now && was > now ? was : null,
    discountedPrice: now,
    currency: (r.currency ?? '').trim().toUpperCase() || 'GBP',
    bookFrom: day(r.valid_from),
    expiresOn: day(r.valid_to),
    verification: 'verified',
  };
}

export function offersFromCsv(text: string): SourcedOffer[] {
  const rows = parseCsv(text, MAX_ROWS_PER_FEED);
  const [header, ...data] = rows;
  if (!header || !header.includes('aw_deep_link')) throw new SourceError('Awin: the feed did not have the expected columns.');
  const out: SourcedOffer[] = [];
  for (const cells of data.slice(0, MAX_ROWS_PER_FEED)) {
    const r: Record<string, string> = {};
    header.forEach((h, i) => (r[h.trim()] = cells[i] ?? ''));
    const o = mapAwinRow(r);
    if (o) out.push(o);
  }
  return out;
}

export const awin: OfferSourceAdapter = {
  id: 'awin',
  label: 'Awin product feeds',
  kind: 'offers',
  method: 'feed',
  homepage: 'https://www.awin.com/',
  terms: 'Product feeds of advertisers approved for the operator’s Awin publisher account (set on the server). Tracked links kept as issued; no images; not sent to AI models.',
  operator: (p) => ({ key: p.awinApiKey, lines: p.awinFeedIds }),
  minIntervalMinutes: 24 * 60,
  minRequestGapMs: 5000,
  enabledByDefault: true,
  verified: false,
  priority: 1,
  async fetch(ctx: SourceContext) {
    if (!ctx.key || !ctx.config.length) throw new SourceError('No Awin key or approved feeds are set on this server.');
    const items: SourcedOffer[] = [];
    const seen = new Set<string>();
    for (const feedId of ctx.config) {
      let text: string;
      try {
        text = (await ctx.fetch(buildAwinUrl(ctx.key, feedId), { accept: 'text/csv, text/plain;q=0.9', maxBytes: 16 * 1024 * 1024, timeoutMs: 60_000 })).text;
      } catch (err) {
        // HTTP status errors carry no address (and drive the runner's back-off). Anything else might, and the
        // key is part of the address: never let it reach a log or the admin page.
        if (err instanceof HttpStatusError || err instanceof SourceError) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        throw new SourceError(`Awin feed ${feedId}: ${msg.split(ctx.key).join('[key]').replace(/https?:\/\/\S+/g, '[address]')}`);
      }
      for (const o of offersFromCsv(text)) {
        if (seen.has(o.sourceOfferId)) continue;
        seen.add(o.sourceOfferId);
        items.push(o);
      }
    }
    return { items, complete: true, note: `${ctx.config.length} approved feed${ctx.config.length === 1 ? '' : 's'} read` };
  },
};
