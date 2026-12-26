import { XMLParser } from 'fast-xml-parser';
import type { Deal, DealKind, IsoDateTime } from '@homewick/shared';
import { zonedToUtc } from '../../core/util.js';
import { safeFetchText } from './safeFetch.js';
import { decodeEntities, firstImageSrc, hash, htmlToText, MAX_URL_LENGTH, truncate } from './text.js';

/* ───────────────────────────── Price parsing ───────────────────────────── */

export interface ParsedPrice {
  price: number | null;
  wasPrice: number | null;
  currency: string;
}

const SYMBOL_CURRENCY: Record<string, string> = { '£': 'GBP', '€': 'EUR', $: 'USD' };

interface Mention {
  amount: number;
  currency: string;
  role: 'was' | 'now' | 'saving' | 'plain';
  /** Where the price starts and ends in the text. */
  start: number;
  end: number;
}

const WAS_BEFORE =
  /(?:\bwas|\bwere|\brrp|\bworth(?: up to)?|\bnormally|\busually|\boriginally|\bvalued at|\binstead of|\bdown from|\breduced from|\bfull price|\bregular price)\s*:?\s*$/i;
const NOW_BEFORE =
  /(?:\bnow(?: only| just| from)?|\bonly|\bjust|\bfrom(?: only| just)?|\bfor(?: only| just)?|\bprices? (?:from|start(?:s|ing)? (?:at|from))|\bstart(?:s|ing)? (?:at|from)|\breduced to|\bdown to|\bpay|\bas little as|\bunder|\bless than)\s*:?\s*$/i;
const SAVING_BEFORE = /(?:\bsave(?: up to| over| an extra)?|\bsaving(?: of)?|\bsavings of|\bextra|\bdeposit(?: of)?|\bdeposits from|\bvoucher|\bcredit)\s*:?\s*$/i;
const SAVING_AFTER = /^\s*(?:off\b|discount\b|saving\b|voucher\b|credit\b|deposit\b|cash ?back\b|gift card\b)/i;
/** What may stand between a crossed-out price and the offer price: spaces or an arrow, and nothing else. */
const SIDE_BY_SIDE = /^(?:\s|->|=>|→)*$/;

/**
 * Pull a price (and a "was" price when one is quoted) out of free text:
 * "£79", "from £49pp", "was £120 now £79", "£79 (RRP £120)", "Save £40 — only £59".
 * Amounts that are savings or deposits rather than prices are ignored. Two prices with no words to say which
 * is which count as "was" and "now" only when they are side by side ("£120 £79"), not "adults £12, children £8".
 */
export function parsePrice(text: string, defaultCurrency = 'GBP'): ParsedPrice {
  const mentions: Mention[] = [];
  // The number of ",000" groups is limited so that a very long run of them is still read in one pass.
  const re = /(?:([£€$])\s?(\d{1,3}(?:,\d{3}){1,6}|\d+)(\.\d{1,2})?|\b(GBP|EUR|USD)\s?(\d{1,3}(?:,\d{3}){1,6}|\d+)(\.\d{1,2})?|\b(\d{1,3}(?:,\d{3}){1,6}|\d+)(\.\d{1,2})?\s?(GBP|EUR|USD)\b)(?![\d%])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const symbol = m[1];
    const whole = m[2] ?? m[5] ?? m[7];
    const fraction = m[3] ?? m[6] ?? m[8] ?? '';
    const code = m[4] ?? m[9];
    const amount = Number(`${whole.replace(/,/g, '')}${fraction}`);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000) continue;
    const before = text.slice(Math.max(0, m.index - 28), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 14);
    let role: Mention['role'] = 'plain';
    if (SAVING_BEFORE.test(before) || SAVING_AFTER.test(after)) role = 'saving';
    else if (WAS_BEFORE.test(before)) role = 'was';
    else if (NOW_BEFORE.test(before)) role = 'now';
    mentions.push({ amount, currency: symbol ? SYMBOL_CURRENCY[symbol] : code!.toUpperCase(), role, start: m.index, end: m.index + m[0].length });
  }

  const now = mentions.find((x) => x.role === 'now');
  const was = mentions.find((x) => x.role === 'was');
  const plain = mentions.filter((x) => x.role === 'plain');

  let price: number | null = now?.amount ?? null;
  let wasPrice: number | null = was?.amount ?? null;
  let currency = now?.currency ?? was?.currency ?? plain[0]?.currency ?? defaultCurrency;

  if (price === null && plain.length) {
    if (wasPrice === null && plain.length === 2 && plain[0].amount > plain[1].amount && SIDE_BY_SIDE.test(text.slice(plain[0].end, plain[1].start))) {
      // "£120 £79" — a struck-through price followed by the offer price.
      wasPrice = plain[0].amount;
      price = plain[1].amount;
      currency = plain[1].currency;
    } else {
      const candidate = wasPrice !== null ? (plain.find((x) => x.amount < wasPrice!) ?? plain[0]) : plain[0];
      price = candidate.amount;
      currency = candidate.currency;
    }
  }
  // A "was" price that is not above the offer price is a misreading; drop it.
  if (wasPrice !== null && price !== null && wasPrice <= price) wasPrice = null;
  return { price, wasPrice, currency };
}

/* ─────────────────────────── Kind classification ───────────────────────── */

interface KindRule {
  kind: Exclude<DealKind, 'other'>;
  /** Unambiguous cues. */
  strong: RegExp[];
  /** Words that hint but also appear in other kinds of deal. */
  weak: RegExp[];
}

const KIND_RULES: KindRule[] = [
  {
    kind: 'night-away',
    strong: [
      /\bhotels?\b/i,
      /\b(?:b\s?&\s?b|bed (?:and|&) breakfast)\b/i,
      /\b(?:mini|city|short|weekend|country|coastal|seaside|romantic|spa|theatre|uk|luxury|glamping|lodge|cottage)[- ]?breaks?\b/i,
      /\bstaycations?\b/i,
      /\bgetaways?\b/i,
      /\b(?:overnight|night away|nights away|nights? stay|night stay)\b/i,
      /\b(?:\d+|one|two|three|four|five|seven)[- ]?nights?\b/i,
      /\b(?:per|a|\/)\s?night\b/i,
      /\b(?:glamping|cottages?|lodges?|inn|guest ?house|resort|suite)\b/i,
    ],
    // A bare "night" is deliberately absent: "comedy night", "quiz night" and "film night" are not nights away.
    weak: [/\bstays?\b/i, /\bbreaks?\b/i, /\bspa\b/i, /\bescapes?\b/i, /\bretreats?\b/i, /\bbreakfast included\b/i],
  },
  {
    kind: 'theatre',
    strong: [
      /\btheatres?\b/i,
      /\bmusicals?\b/i,
      /\bwest end\b/i,
      /\b(?:panto|pantomime)\b/i,
      /\b(?:ballet|opera|cabaret)\b/i,
      /\b(?:stage show|live show|comedy show|magic show)\b/i,
    ],
    weak: [/\bshows?\b/i, /\bperformances?\b/i, /\bmatinee\b/i, /\bstalls\b/i, /\bconcerts?\b/i, /\bcomedy\b/i],
  },
  {
    kind: 'dining',
    strong: [
      /\brestaurants?\b/i,
      /\bafternoon tea\b/i,
      /\b(?:dinner|lunch|brunch|supper)\b/i,
      /\b(?:two|three|four|five|six|seven|\d+)[- ]course\b/i,
      /\btasting menu\b/i,
      /\b(?:bottomless|sunday roast|carvery|steakhouse|bistro|brasserie|gastropub)\b/i,
      /\bdining\b/i,
    ],
    weak: [/\bmeals?\b/i, /\bmenu\b/i, /\bcocktails?\b/i, /\bprosecco\b/i, /\bpizza\b/i, /\bburgers?\b/i],
  },
  {
    kind: 'day-out',
    strong: [
      /\bdays? out\b/i,
      /\bzoos?\b/i,
      /\btheme parks?\b/i,
      /\battractions?\b/i,
      /\b(?:safari|aquarium|sea life|water ?park|adventure park|farm park|wildlife park)\b/i,
      /\b(?:castle|museum|gardens|stately home|steam railway)\b/i,
      /\b(?:entry|admission)\b/i,
      /\b(?:family ticket|day ticket|day pass|annual pass|spa days?|pamper days?)\b/i,
      /\b(?:experience day|driving experience|escape room|crazy golf|bowling|trampoline|climbing|kayak|paddleboard)/i,
    ],
    weak: [/\btickets?\b/i, /\bexperiences?\b/i, /\btours?\b/i, /\bfamily\b/i, /\bkids go free\b/i, /\bpass\b/i],
  },
];

/** Tie-break order when two kinds score the same. */
const KIND_PRIORITY: DealKind[] = ['night-away', 'theatre', 'day-out', 'dining'];

/** Classify a deal from its title (weighted double) and description. */
export function classifyDeal(title: string, description = ''): DealKind {
  let best: DealKind = 'other';
  let bestScore = 0;
  for (const rule of KIND_RULES) {
    const count = (text: string, patterns: RegExp[]) => patterns.reduce((n, p) => n + (p.test(text) ? 1 : 0), 0);
    const score =
      2 * (2 * count(title, rule.strong) + count(title, rule.weak)) + (2 * count(description, rule.strong) + count(description, rule.weak));
    if (score > bestScore || (score === bestScore && score > 0 && KIND_PRIORITY.indexOf(rule.kind) < KIND_PRIORITY.indexOf(best))) {
      best = rule.kind;
      bestScore = score;
    }
  }
  return bestScore > 0 ? best : 'other';
}

/* ──────────────────────────────── Feed parsing ─────────────────────────── */

/** The places in a feed that may repeat, so are always read as a list. */
const ARRAY_PATHS = new Set([
  'rss.channel.item',
  'rdf:RDF.item',
  'feed.entry',
  'feed.entry.link',
  'feed.link',
  'rss.channel.item.category',
  'rss.channel.item.enclosure',
  'rss.channel.item.media:content',
  'rss.channel.item.media:thumbnail',
  'feed.entry.media:content',
  'feed.entry.media:thumbnail',
  'feed.entry.category',
]);
const ARRAY_TAGS = new Set([...ARRAY_PATHS].map((p) => p.slice(p.lastIndexOf('.') + 1)));

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: true,
  // Keep rich-text fields raw: they may hold CDATA, escaped HTML or inline XHTML, which we flatten ourselves.
  stopNodes: ['*.description', '*.content:encoded', '*.summary', '*.content', '*.subtitle'],
  // The path of an element is built only where it is asked for.
  jPath: false,
  isArray: (name, at) => {
    if (!ARRAY_TAGS.has(name) || typeof at === 'string' || at.getDepth() > 4) return false;
    const path = at.toArray();
    return path.every((tag) => tag.length <= 20) && ARRAY_PATHS.has(path.join('.'));
  },
});

type Node = Record<string, unknown>;

const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);
const asArray = <T>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

/** Raw string content of an element whether or not it carried attributes. */
function rawOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return rawOf(v[0]);
  if (isNode(v)) return rawOf(v['#text']);
  return '';
}

const textOf = (v: unknown): string => htmlToText(rawOf(v));
const attr = (v: unknown, name: string): string => (isNode(v) && typeof v[`@_${name}`] === 'string' ? decodeEntities(v[`@_${name}`] as string).trim() : '');

function absoluteHttpUrl(candidate: string, base: string): string | null {
  const value = candidate.trim();
  if (!value) return null;
  try {
    const url = new URL(value, base || undefined);
    const out = url.toString();
    return (url.protocol === 'http:' || url.protocol === 'https:') && out.length <= MAX_URL_LENGTH ? out : null;
  } catch {
    return null;
  }
}

function toIso(value: string): IsoDateTime | null {
  const v = value.trim();
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** A feed's end date. A date with no time is good until the end of that day where the household lives. */
function toExpiry(value: string, timezone: string): IsoDateTime | null {
  const v = value.trim();
  const at = toIso(v);
  if (!at || /\d:\d\d/.test(v)) return at;
  // "2026-12-31" is read as UTC midnight, and "31 Dec 2026" as the server's own midnight.
  const d = new Date(v);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(v) ? at.slice(0, 10) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return zonedToUtc(timezone, day, '23:59').toISOString();
}

const IMAGE_EXT = /\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i;

function imageFrom(item: Node, htmlFields: string[], base: string): string | null {
  const candidates: string[] = [];
  for (const m of asArray(item['media:content'])) {
    const url = attr(m, 'url');
    const type = attr(m, 'type');
    const medium = attr(m, 'medium');
    if (url && (medium === 'image' || type.startsWith('image/') || (!type && !medium) || IMAGE_EXT.test(url))) candidates.push(url);
  }
  const group = item['media:group'];
  if (isNode(group)) {
    for (const m of asArray(group['media:content'])) if (attr(m, 'url')) candidates.push(attr(m, 'url'));
    for (const m of asArray(group['media:thumbnail'])) if (attr(m, 'url')) candidates.push(attr(m, 'url'));
  }
  for (const e of asArray(item.enclosure)) {
    const url = attr(e, 'url');
    if (url && (attr(e, 'type').startsWith('image/') || IMAGE_EXT.test(url))) candidates.push(url);
  }
  for (const l of asArray(item.link)) {
    if (attr(l, 'rel') === 'enclosure' && (attr(l, 'type').startsWith('image/') || IMAGE_EXT.test(attr(l, 'href')))) candidates.push(attr(l, 'href'));
  }
  for (const m of asArray(item['media:thumbnail'])) if (attr(m, 'url')) candidates.push(attr(m, 'url'));
  const itunes = attr(item['itunes:image'], 'href');
  if (itunes) candidates.push(itunes);
  const image = item.image;
  if (typeof image === 'string') candidates.push(image);
  else if (isNode(image)) candidates.push(rawOf(image.url) || attr(image, 'href') || attr(image, 'url'));
  for (const html of htmlFields) {
    const src = firstImageSrc(html);
    if (src) candidates.push(src);
  }
  for (const c of candidates) {
    const url = absoluteHttpUrl(c, base);
    if (url) return url;
  }
  return null;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** "Ends 31 December", "book by 14th Feb 2027", "valid until 3 March" → end of that local day. */
function expiryFromText(text: string, timezone: string, published: Date | null): IsoDateTime | null {
  const m =
    /\b(?:ends?|ending|expires?|expiring|until|book by|book before|valid (?:un)?til|valid to|offer closes)\s+(?:on\s+)?(?:(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*,?\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3,9})\.?(?:,?\s+(\d{4}))?/i.exec(
      text,
    );
  if (!m) return null;
  const day = Number(m[1]);
  const month = MONTHS.findIndex((name) => name.startsWith(m[2].toLowerCase()));
  if (month < 0 || day < 1 || day > 31) return null;
  const reference = published ?? new Date();
  let year = m[3] ? Number(m[3]) : reference.getUTCFullYear();
  const build = (y: number) => `${y}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  // Without a year, an expiry that would be long before publication means next year.
  if (!m[3] && Date.UTC(year, month, day) < reference.getTime() - 30 * 86_400_000) year += 1;
  const check = new Date(Date.UTC(year, month, day));
  if (check.getUTCMonth() !== month) return null;
  return zonedToUtc(timezone, build(year), '23:59').toISOString();
}

const NOT_A_PLACE =
  /^(?:the\s+)?(?:january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday|spring|summer|autumn|winter|christmas|easter|half[- ]term|style|time|store|stock|advance|person|total|full|uk)\b/i;

/** Titles are cut to this length before a place is looked for. Real titles are far shorter. */
const PLACE_TITLE_CHARS = 500;

/** A place name from "… in Bath", "… at The Ivy, Bristol" style titles. Empty when nothing convincing is found. */
export function locationFromTitle(fullTitle: string): string {
  const title = fullTitle.slice(0, PLACE_TITLE_CHARS);
  const m = /\b(?:in|at|near)\s+((?:(?:the|The)\s+)?[A-Z][\w'’&.-]*(?:(?:\s+|,\s+)(?:[A-Z][\w'’&.-]*|upon|on|under|in|le|de|of|the|by|and))*)/.exec(title);
  if (!m) return '';
  const place = m[1]
    .replace(/(?:\s+|,\s+)(?:upon|on|under|in|le|de|of|the|by|and)$/i, '')
    .replace(/[,.\s]+$/, '')
    .trim();
  if (place.length < 3 || place.length > 60) return '';
  if (NOT_A_PLACE.test(place)) return '';
  return place;
}

export interface FeedParseOptions {
  /** URL the feed was fetched from: the base for relative links, and part of id fallbacks. */
  feedUrl: string;
  timezone: string;
  defaultCurrency?: string;
  maxItems?: number;
  descriptionLength?: number;
}

export interface ParsedFeed {
  title: string;
  deals: Deal[];
}

function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'Deals';
  }
}

interface RawItem {
  title: string;
  link: string | null;
  guid: string;
  html: string[];
  published: IsoDateTime | null;
  expires: IsoDateTime | null;
  location: string;
  categories: string[];
  node: Node;
}

function rssItems(items: unknown[], base: string, timezone: string): RawItem[] {
  const until = (v: unknown) => toExpiry(rawOf(v), timezone);
  return items.filter(isNode).map((item) => {
    const guidNode = item.guid;
    const guid = rawOf(guidNode).trim();
    const guidIsLink = attr(guidNode, 'isPermaLink') !== 'false' && /^https?:\/\//i.test(guid);
    const link = absoluteHttpUrl(decodeEntities(rawOf(item.link)), base) ?? (guidIsLink ? absoluteHttpUrl(guid, base) : null);
    return {
      title: textOf(item.title),
      link,
      guid,
      html: [rawOf(item.description), rawOf(item['content:encoded'])].filter(Boolean),
      published: toIso(rawOf(item.pubDate)) ?? toIso(rawOf(item['dc:date'])) ?? toIso(rawOf(item.date)),
      expires: until(item.expires) ?? until(item.expirationDate) ?? until(item['ev:enddate']) ?? until(item.endDate) ?? until(item.validUntil),
      location: textOf(item.location) || textOf(item['georss:featurename']) || textOf(item.city),
      categories: asArray(item.category).map(textOf).filter(Boolean),
      node: item,
    };
  });
}

function atomEntries(entries: unknown[], base: string, timezone: string): RawItem[] {
  return entries.filter(isNode).map((entry) => {
    const links = asArray(entry.link);
    const alternate =
      links.find((l) => isNode(l) && (attr(l, 'rel') === 'alternate' || attr(l, 'rel') === '') && attr(l, 'href')) ??
      links.find((l) => isNode(l) && attr(l, 'href') && !['self', 'enclosure', 'edit', 'replies'].includes(attr(l, 'rel')));
    const href = alternate ? attr(alternate, 'href') : typeof links[0] === 'string' ? links[0] : '';
    const id = rawOf(entry.id).trim();
    return {
      title: textOf(entry.title),
      link: absoluteHttpUrl(href, base) ?? (/^https?:\/\//i.test(id) ? absoluteHttpUrl(id, base) : null),
      guid: id,
      html: [rawOf(entry.summary), rawOf(entry.content)].filter(Boolean),
      published: toIso(rawOf(entry.published)) ?? toIso(rawOf(entry.updated)) ?? toIso(rawOf(entry['dc:date'])),
      expires: toExpiry(rawOf(entry.expires), timezone) ?? toExpiry(rawOf(entry.validUntil), timezone),
      location: textOf(entry.location) || textOf(entry['georss:featurename']),
      categories: asArray(entry.category)
        .map((c) => attr(c, 'label') || attr(c, 'term') || textOf(c))
        .filter(Boolean),
      node: entry,
    };
  });
}

/**
 * Parse an RSS 2.0, RSS 1.0 (RDF) or Atom document into deals.
 * Throws when the document is not a recognisable feed.
 */
export function parseDealFeed(xml: string, opts: FeedParseOptions): ParsedFeed {
  const maxItems = opts.maxItems ?? 60;
  const descriptionLength = opts.descriptionLength ?? 280;
  let doc: Node;
  try {
    doc = parser.parse(xml.replace(/^﻿/, '')) as Node;
  } catch {
    throw new Error('Feed is not valid XML');
  }

  let feedTitle = '';
  let base = opts.feedUrl;
  let items: RawItem[];
  const rss = doc.rss;
  const rdf = doc['rdf:RDF'];
  const atom = doc.feed;
  if (isNode(rss) && isNode(rss.channel)) {
    feedTitle = textOf(rss.channel.title);
    base = absoluteHttpUrl(decodeEntities(rawOf(rss.channel.link)), opts.feedUrl) ?? opts.feedUrl;
    items = rssItems(asArray(rss.channel.item), base, opts.timezone);
  } else if (isNode(rdf)) {
    feedTitle = isNode(rdf.channel) ? textOf(rdf.channel.title) : '';
    items = rssItems(asArray(rdf.item), base, opts.timezone);
  } else if (isNode(atom)) {
    feedTitle = textOf(atom.title);
    const site = asArray(atom.link).find((l) => isNode(l) && ['', 'alternate'].includes(attr(l, 'rel')) && attr(l, 'href'));
    base = (site ? absoluteHttpUrl(attr(site, 'href'), opts.feedUrl) : null) ?? opts.feedUrl;
    items = atomEntries(asArray(atom.entry), base, opts.timezone);
  } else {
    throw new Error('Not an RSS or Atom feed');
  }

  const source = truncate(feedTitle || hostLabel(opts.feedUrl), 80);
  const seen = new Set<string>();
  const deals: Deal[] = [];
  for (const item of items) {
    if (deals.length >= maxItems) break;
    if (!item.title || !item.link) continue;
    const id = `deal-${hash(item.link)}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const fullText = item.html.map(htmlToText).filter(Boolean).sort((a, b) => b.length - a.length)[0] ?? '';
    const summary = item.html.length ? htmlToText(item.html[0]) || fullText : '';
    const fromTitle = parsePrice(item.title, opts.defaultCurrency);
    const fromBody = parsePrice(fullText, opts.defaultCurrency);
    // The title is the headline offer; the body only fills in what the title leaves out.
    const price = fromTitle.price ?? fromBody.price;
    let wasPrice = fromTitle.wasPrice ?? fromBody.wasPrice;
    if (wasPrice !== null && (price === null || wasPrice <= price)) wasPrice = null;
    const published = item.published ? new Date(item.published) : null;

    deals.push({
      id,
      source,
      title: truncate(item.title, 160),
      kind: classifyDeal(item.title, `${fullText} ${item.categories.join(' ')}`),
      description: truncate(summary, descriptionLength),
      price,
      wasPrice,
      currency: fromTitle.price !== null ? fromTitle.currency : fromBody.price !== null ? fromBody.currency : (opts.defaultCurrency ?? 'GBP'),
      url: item.link,
      imageUrl: imageFrom(item.node, item.html, item.link),
      location: truncate(item.location || locationFromTitle(item.title), 80),
      publishedAt: item.published,
      expiresAt: item.expires ?? expiryFromText(`${item.title}. ${fullText}`, opts.timezone, published),
    });
  }
  return { title: source, deals };
}

/* ──────────────────────────────── Fetching ─────────────────────────────── */

export const FEED_MAX_BYTES = 2 * 1024 * 1024;
export const FEED_TIMEOUT_MS = 10_000;

/** Fetch one deal feed (public http/https hosts only) and parse it. Throws on any failure. */
export async function fetchDealFeed(feedUrl: string, timezone: string, defaultCurrency = 'GBP'): Promise<ParsedFeed> {
  const { text, finalUrl } = await safeFetchText(feedUrl, {
    maxBytes: FEED_MAX_BYTES,
    timeoutMs: FEED_TIMEOUT_MS,
    accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5',
  });
  return parseDealFeed(text, { feedUrl: finalUrl, timezone, defaultCurrency });
}
