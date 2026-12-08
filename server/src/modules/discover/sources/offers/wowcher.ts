/**
 * Wowcher local deals (www.wowcher.co.uk), read once a day from the public city category pages that Wowcher
 * lists in its own sitemap (`/v1/gb/<city>.xml`) and robots.txt allows (`/deals/<city>/<category>`).
 * Terms (Website General Terms of Use, effective 10 February 2025, §4.2): extracts "for personal
 * non-commercial use". Hearth reads facts only (title, price, Wowcher's was-price, closing date, link back);
 * no images are copied. The was-price is Wowcher's own figure: the genuine-saving check is separate.
 *
 * Each page carries its listing as JSON in `__NEXT_DATA__` (server-rendered: the first dozen deals).
 * Cities: an admin lists the Wowcher city slugs to read (one per line). Nothing is read until one is entered.
 */
import type { OfferKind } from '@hearth/shared';
import { placeIn } from '../../offers/places.js';
import { SourceError, type SourceContext } from '../types.js';
import type { OfferSourceAdapter, SourcedOffer } from './types.js';

const BASE = 'https://www.wowcher.co.uk';
const CATEGORIES: { path: string; kinds: OfferKind[] }[] = [
  { path: 'activities-entertainment', kinds: ['day-out'] },
  { path: 'restaurants-food', kinds: ['restaurant'] },
  { path: 'beauty/pamper-packages', kinds: ['spa'] },
];

/** Wowcher region slugs in deal URLs that are real places (others, like "shop" or "travel", are national). */
const CITY_NAMES: Record<string, string> = {
  manchester: 'Manchester', liverpool: 'Liverpool', leeds: 'Leeds',
  york: 'York', sheffield: 'Sheffield', birmingham: 'Birmingham', london: 'London', leicester: 'Leicester',
  derby: 'Derby', edinburgh: 'Edinburgh', glasgow: 'Glasgow', newcastle: 'Newcastle', bradford: 'Bradford',
};

interface WowcherDeal {
  id?: number;
  status?: string;
  open?: boolean;
  headline?: string;
  title?: string;
  price?: number;
  originalPrice?: number;
  discountPercentage?: number;
  pricePerPerson?: boolean;
  priceIndicative?: boolean;
  closingDate?: number;
  expiryDate?: number;
  currency?: string;
  soldOut?: boolean;
  urlPath?: string;
  subCategoryName?: string;
  display?: { vipExclusive?: boolean };
}

export function dealsFromPage(html: string): WowcherDeal[] {
  const data = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1];
  if (!data) throw new SourceError('Wowcher page had no deal data (the page layout may have changed).');
  let parsed: { props?: { pageProps?: { initialState?: { deals?: { mainDeal?: WowcherDeal | null; deals?: WowcherDeal[] } } } } };
  try {
    parsed = JSON.parse(data);
  } catch {
    throw new SourceError('Wowcher deal data could not be read.');
  }
  const d = parsed.props?.pageProps?.initialState?.deals;
  if (!d) throw new SourceError('Wowcher deal data was not where expected (the page layout may have changed).');
  return [...(d.mainDeal ? [d.mainDeal] : []), ...(d.deals ?? [])];
}

const day = (ms: number | undefined, tz: string): string | null => {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
};

export function mapDeal(d: WowcherDeal, kinds: OfferKind[], ctx: Pick<SourceContext, 'timezone'>): SourcedOffer | null {
  if (!d.id || !d.urlPath || !(d.headline || d.title)) return null;
  // Products to post, lottery lines and gambling are not days out or offers to go and do.
  if (/^\/deal\/shop\//.test(d.urlPath) || /\/bingo-gambling\//.test(d.urlPath)) return null;
  const headline = (d.headline || d.title)!.replace(/^PRICE DROP!\s*/i, '');
  const national = /\b(?:nationwide|\d+ uk locations|uk locations|available nationally|multiple locations|choice of \d+ locations)\b/i.test(headline) || /^\/deal\/(?:shop|travel|national)\//.test(d.urlPath);
  const citySlug = /^\/deal\/([a-z-]+)\//.exec(d.urlPath)?.[1] ?? '';
  // "… | St George's Hall, Liverpool": the place after the bar is the venue and town.
  const after = headline.includes('|') ? headline.split('|').pop()!.trim() : '';
  const first = after.split(',')[0]!.trim();
  const afterPlace = after ? placeIn(after) : null;
  // "| Milton Keynes, Warrington or …" is a list of towns, not a venue.
  const venue = after && !national && placeIn(first)?.name.toLowerCase() !== first.toLowerCase() ? first : null;
  // A place named in the headline beats Wowcher's region (a Warrington afternoon tea is filed under Liverpool).
  const town = national ? null : (afterPlace?.name ?? placeIn(headline)?.name ?? CITY_NAMES[citySlug] ?? null);
  const price = typeof d.price === 'number' ? d.price : null;
  const was = typeof d.originalPrice === 'number' && price !== null && d.originalPrice > price ? d.originalPrice : null;
  return {
    sourceOfferId: String(d.id),
    title: headline,
    description: d.title && d.title !== d.headline ? d.title : null,
    provider: 'Wowcher',
    url: `${BASE}${d.urlPath}`,
    kinds,
    tags: [d.subCategoryName ?? ''].filter(Boolean),
    standardPrice: was,
    discountedPrice: price,
    currency: (d.currency ?? 'gbp').toUpperCase(),
    percentSaved: typeof d.discountPercentage === 'number' ? d.discountPercentage : null,
    pricePer: d.pricePerPerson ? 'person' : null,
    priceText: d.priceIndicative ? 'From' : null,
    expiresOn: day(d.closingDate, ctx.timezone),
    bookUntil: day(d.expiryDate, ctx.timezone),
    membershipKey: null,
    restrictions: d.display?.vipExclusive ? 'Wowcher VIP members only.' : null,
    venue,
    town,
    verification: 'verified',
    ended: d.soldOut === true || d.open === false || (d.status !== undefined && d.status !== 'live'),
  };
}

export const wowcherAdapter: OfferSourceAdapter = {
  id: 'wowcher',
  label: 'Wowcher local deals',
  kind: 'offers',
  method: 'structured-data',
  homepage: 'https://www.wowcher.co.uk',
  terms:
    'Terms §4.2 allow extracts "for personal non-commercial use"; robots.txt allows /deals/<city> pages (read 2026-12-07). Facts and links only, once a day.',
  minIntervalMinutes: 24 * 60,
  minRequestGapMs: 2000,
  enabledByDefault: true,
  verified: true,
  configSpec: {
    label: 'Wowcher cities',
    help: 'Wowcher city names as they appear in their web addresses, one per line (for example manchester or leeds).',
    placeholder: 'manchester\nleeds',
    maxLines: 6,
    required: true,
  },
  async fetch(ctx) {
    const cities = ctx.config.map((c) => c.toLowerCase().trim()).filter((c) => /^[a-z-]{2,40}$/.test(c));
    if (!cities.length) throw new SourceError('No valid Wowcher city names are set.');
    const items = new Map<string, SourcedOffer>();
    let pages = 0;
    let failed = 0;
    for (const city of cities) {
      for (const cat of CATEGORIES) {
        try {
          const res = await ctx.fetch(`${BASE}/deals/${city}/${cat.path}`, { accept: 'text/html', maxBytes: 6 * 1024 * 1024 });
          pages++;
          for (const d of dealsFromPage(res.text)) {
            const offer = mapDeal(d, cat.kinds, ctx);
            if (!offer) continue;
            const prev = items.get(offer.sourceOfferId);
            if (prev) prev.kinds = [...new Set([...(prev.kinds ?? []), ...cat.kinds])];
            else items.set(offer.sourceOfferId, offer);
          }
        } catch (err) {
          failed++;
          ctx.log('wowcher page failed', { city, category: cat.path, error: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    if (!pages) throw new SourceError('No Wowcher page could be read.');
    return {
      items: [...items.values()],
      // Only the first page of each listing is server-rendered, so this is never the full listing.
      complete: false,
      note: `${pages} pages read${failed ? `, ${failed} failed` : ''}; ${items.size} deals.`,
    };
  },
};
