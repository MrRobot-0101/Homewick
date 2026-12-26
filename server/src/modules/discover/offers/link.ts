/**
 * A shared offer link → a draft. Homewick reads the page only on sites whose terms were checked and allow it
 * (`LINK_POLICIES`), and then only public metadata: OpenGraph tags and schema.org JSON-LD (Offer, Product,
 * Event). Everything else is saved with what the person types. Never signs in, never sends cookies.
 * No site is read at present: Wowcher was the only one allowed, and its terms allow extracts for personal,
 * non-commercial use only, so it was withdrawn (core/providers). A site is added back only with a licence.
 */
import type { IsoDate, OfferDraft, OfferLinkImportResult } from '@homewick/shared';
import { parsePrice } from '../deals.js';
import { decodeEntities, htmlToText, scriptBodies, truncate } from '../text.js';
import { classifyOffer, groupSizeFrom, percentSaved, pricePerFrom, saysFreeOffer, statedPercent } from './classify.js';
import { placeIn } from './places.js';
import { membershipFromText } from './presets.js';

export interface LinkPolicy {
  /** Host, without "www." */
  host: string;
  allowed: boolean;
  /** The terms in a line, with the date they were read. */
  note: string;
}

/** Sites whose terms were read (2026-12-07). Add a line after reading a site's robots.txt and terms. */
export const LINK_POLICIES: LinkPolicy[] = [
  { host: 'wowcher.co.uk', allowed: false, note: 'Withdrawn 2026-12-12: Wowcher’s terms (§4.2) allow extracts for personal, non-commercial use only, and Homewick has no licence for its pages.' },
  { host: 'travelzoo.com', allowed: false, note: 'Travelzoo’s terms exclude "data mining, robots or similar data gathering and extraction methods".' },
  { host: 'groupon.co.uk', allowed: false, note: 'Groupon’s terms forbid robots, spiders and scrapers, and the site answers automated requests with a challenge.' },
  { host: 'groupon.com', allowed: false, note: 'Groupon’s terms forbid robots, spiders and scrapers.' },
];

/** Plain names for the sites links are read from, when the page does not name itself. */
const SITE_NAMES: Record<string, string> = {};

export function linkPolicy(url: URL): LinkPolicy | null {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  return LINK_POLICIES.find((p) => host === p.host || host.endsWith(`.${p.host}`)) ?? null;
}

/* ───────────────────────────── Metadata ───────────────────────────── */

function meta(html: string, name: string): string | null {
  const re = new RegExp(`<meta\\b[^<>]{0,2000}?(?:property|name)\\s*=\\s*["']${name.replace(/[.:]/g, '\\$&')}["'][^<>]{0,2000}>`, 'i');
  const tag = re.exec(html)?.[0];
  if (!tag) return null;
  const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
  const v = content ? decodeEntities(content[1] ?? content[2] ?? '').trim() : '';
  return v || null;
}

type Json = Record<string, unknown>;

function jsonLdNodes(html: string): Json[] {
  const out: Json[] = [];
  const push = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(push);
    else if (v && typeof v === 'object') {
      const o = v as Json;
      out.push(o);
      if (Array.isArray(o['@graph'])) (o['@graph'] as unknown[]).forEach(push);
    }
  };
  for (const body of scriptBodies(html, /type\s*=\s*["']application\/ld\+json["']/i)) {
    try {
      push(JSON.parse(body.trim()));
    } catch {
      /* not valid JSON-LD: ignore */
    }
  }
  return out;
}

const typeOf = (n: Json): string[] => (Array.isArray(n['@type']) ? (n['@type'] as string[]) : [String(n['@type'] ?? '')]);
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/[£,\s]/g, '')) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const isoDay = (v: unknown): IsoDate | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

interface PageFacts {
  title: string | null;
  description: string | null;
  siteName: string | null;
  price: number | null;
  wasPrice: number | null;
  validThrough: IsoDate | null;
  eventStart: IsoDate | null;
  eventEnd: IsoDate | null;
  venue: string | null;
  read: string[];
}

/** The text of the page's `<title>`, or null. Looks for the closing tag once, only after the opening one. */
function titleOf(html: string): string | null {
  const open = /<title\b[^<>]{0,2000}>/i.exec(html);
  if (!open) return null;
  const from = open.index + open[0].length;
  const end = html.indexOf('</', from);
  const raw = end < 0 ? '' : html.slice(from, end);
  return raw ? htmlToText(raw) : null;
}

/** Public facts from a page: schema.org first, then OpenGraph. */
export function pageFacts(html: string, url: URL): PageFacts {
  const f: PageFacts = {
    title: meta(html, 'og:title') ?? titleOf(html),
    description: meta(html, 'og:description') ?? meta(html, 'description'),
    siteName: meta(html, 'og:site_name'),
    price: num(meta(html, 'product:price:amount') ?? meta(html, 'og:price:amount')),
    wasPrice: null,
    validThrough: null,
    eventStart: null,
    eventEnd: null,
    venue: null,
    read: [],
  };
  if (f.title || f.description) f.read.push('OpenGraph tags');
  for (const n of jsonLdNodes(html)) {
    const types = typeOf(n);
    const offersRaw = n.offers ?? (types.includes('Offer') || types.includes('AggregateOffer') ? n : null);
    const offers = (Array.isArray(offersRaw) ? offersRaw : offersRaw ? [offersRaw] : []) as Json[];
    if (types.some((t) => ['Event', 'Product', 'Offer', 'AggregateOffer', 'TouristAttraction', 'Service'].includes(t))) {
      if (typeof n.name === 'string' && !f.title) f.title = n.name;
      if (types.includes('Event')) {
        f.eventStart = isoDay(n.startDate) ?? f.eventStart;
        f.eventEnd = isoDay(n.endDate) ?? f.eventEnd;
        const loc = n.location as Json | undefined;
        if (loc && typeof loc.name === 'string') f.venue = loc.name;
      }
    }
    for (const o of offers) {
      const p = num(o.price) ?? num(o.lowPrice);
      if (p !== null && f.price === null) f.price = p;
      f.validThrough = isoDay(o.validThrough) ?? isoDay(o.priceValidUntil) ?? f.validThrough;
      if (p !== null) f.read.push('schema.org offer');
    }
  }
  return f;
}

export function emptyDraft(url: string, origin: OfferDraft['origin']): OfferDraft {
  return {
    title: '', description: '', provider: '', url, kinds: [], standardPrice: null, discountedPrice: null, percentSaved: null,
    pricePer: null, groupSize: null, priceText: null, free: false, expiresOn: null, bookFrom: null, bookUntil: null,
    eventStart: null, eventEnd: null, ballotClosesOn: null, releaseAt: null, membershipKey: null, restrictions: '', code: null,
    town: '', venue: '', notes: [], origin,
  };
}

export function draftFromPage(html: string, url: URL): OfferDraft {
  const f = pageFacts(html, url);
  const draft = emptyDraft(url.toString(), 'link');
  const title = f.title ? htmlToText(f.title) : '';
  const description = f.description ? htmlToText(f.description) : '';
  const all = `${title}. ${description}`;
  const fromText = parsePrice(all);
  const price = f.price ?? fromText.price;
  const was = f.wasPrice ?? fromText.wasPrice;
  draft.title = truncate(title, 160);
  draft.description = truncate(description, 1200);
  draft.provider = f.siteName ?? SITE_NAMES[url.hostname.toLowerCase().replace(/^www\./, '')] ?? url.hostname.replace(/^www\./, '');
  draft.discountedPrice = price;
  draft.standardPrice = was;
  draft.percentSaved = percentSaved(was, price) ?? statedPercent(all);
  draft.pricePer = pricePerFrom(all, groupSizeFrom(all));
  draft.groupSize = draft.pricePer === 'group' ? groupSizeFrom(all) : null;
  draft.free = price === 0 || (price === null && saysFreeOffer(all));
  draft.expiresOn = f.validThrough;
  draft.eventStart = f.eventStart;
  draft.eventEnd = f.eventEnd;
  draft.venue = f.venue ?? '';
  draft.town = placeIn(`${all} ${f.venue ?? ''}`)?.name ?? '';
  draft.membershipKey = membershipFromText(`${url.hostname} ${all}`);
  draft.kinds = classifyOffer(all, { free: draft.free, price, hasDiscount: draft.percentSaved !== null });
  draft.notes.push(f.read.length ? `Read from the page's public ${[...new Set(f.read)].join(', ')}.` : 'The page had no public offer details; please type them in.');
  if (was !== null) draft.notes.push('The "was" price is the site\'s own figure: the saving stays unconfirmed until a standard price is checked.');
  return draft;
}

/** A link Homewick will not read: the draft keeps only the address, and says why. */
export function unreadLink(url: string, reason: string): OfferLinkImportResult {
  const d = emptyDraft(url, 'link');
  d.notes.push(reason);
  return { draft: d, fetched: false, reason };
}
