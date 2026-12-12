import { XMLParser } from 'fast-xml-parser';
import { decodeEntities } from '../../text.js';
import { SourceError, type SourceAdapter, type SourceContext, type SourcedEvent } from '../types.js';

/**
 * Skiddle affiliate XML event feeds (https://www.skiddle.com/affiliates/). Replaces the Skiddle Events API
 * adapter, which is withdrawn.
 *
 * The feed addresses are issued to the operator under the Skiddle affiliate agreement and set on the server
 * (HOMEWICK_SKIDDLE_FEED_URLS); households never enter them, and they never reach the browser (they carry the
 * affiliate identifier). The provider registry keeps this source off until the operator has recorded the
 * agreement (HOMEWICK_PROVIDER_APPROVALS="skiddle-affiliate=<reference>").
 *
 * Links are kept exactly as the feed gives them, so the affiliate tracking survives (events/normalise.ts keeps
 * query strings). Images are not copied: the agreement has not been confirmed to allow it.
 *
 * Not verified against a real feed: Skiddle's feed documentation is behind the affiliate sign-in. The parser
 * accepts the field names of the Events API and the usual feed variants (eventname/title, startdate/date,
 * link/url/affiliate_url, venue fields nested or flat); check it against the first real feed before relying on it.
 */

const MAX_EVENTS_PER_FEED = 2000;

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', parseTagValue: false, trimValues: true, processEntities: true });

type Node = Record<string, unknown>;

const text = (v: unknown): string => {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v).trim();
  if (typeof v === 'object' && '#text' in (v as Node)) return text((v as Node)['#text']);
  return '';
};
const first = (n: Node, ...keys: string[]): string => {
  for (const k of keys) {
    const found = Object.keys(n).find((x) => x.toLowerCase() === k);
    if (found) {
      const t = text(n[found]);
      if (t) return t;
    }
  }
  return '';
};
const child = (n: Node, key: string): Node | null => {
  const found = Object.keys(n).find((x) => x.toLowerCase() === key);
  const v = found ? n[found] : null;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Node) : null;
};

/** The repeating element that holds the events: the largest array of objects with an event name and a link. */
function eventNodes(doc: unknown): Node[] {
  let best: Node[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 6 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      const objs = v.filter((x): x is Node => Boolean(x) && typeof x === 'object' && !Array.isArray(x));
      if (objs.length > best.length && objs.some((o) => first(o, 'eventname', 'title', 'name') && first(o, 'link', 'url', 'affiliate_url', 'affiliatelink', 'deeplink'))) best = objs;
      for (const o of objs) walk(o, depth + 1);
      return;
    }
    for (const x of Object.values(v as Node)) walk(x, depth + 1);
    // A feed with exactly one event parses as an object, not an array.
    const o = v as Node;
    if (!best.length && first(o, 'eventname', 'title') && first(o, 'link', 'url', 'affiliate_url', 'affiliatelink', 'deeplink')) best = [o];
  };
  walk(doc, 0);
  return best;
}

const isLocalDateTime = (s: string) => /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$/.test(s);

function when(raw: string): { allDay: boolean; value: string } | null {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { allDay: true, value: s };
  if (isLocalDateTime(s)) return { allDay: false, value: s.replace(' ', 'T').slice(0, 16) };
  // An instant with an offset or Z: kept as given (the ingest reads it as an instant).
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(s)) return { allDay: false, value: s };
  return null;
}

export function mapSkiddleFeedEvent(n: Node): SourcedEvent | null {
  const title = decodeEntities(first(n, 'eventname', 'title', 'name'));
  const link = first(n, 'affiliate_url', 'affiliatelink', 'deeplink', 'link', 'url');
  const id = first(n, 'id', 'eventid', 'event_id') || link;
  const start = when(first(n, 'startdate', 'start', 'date', 'eventdate'));
  if (!title || !link || !start || !/^https:\/\//i.test(link)) return null;
  const endRaw = when(first(n, 'enddate', 'end'));
  const venue = child(n, 'venue') ?? {};
  const pick = (...keys: string[]) => first(venue, ...keys) || first(n, ...keys.map((k) => `venue_${k}`), ...keys.map((k) => `venue${k}`));
  const lat = Number(pick('latitude', 'lat'));
  const lon = Number(pick('longitude', 'lon', 'lng'));
  const priceText = first(n, 'entryprice', 'price', 'minprice');
  const priceNum = Number(priceText.replace(/[^0-9.]/g, ''));
  const cancelled = /^(1|true|yes|cancelled)$/i.test(first(n, 'cancelled', 'status'));
  const venueName = first(venue, 'name') || first(n, 'venue_name', 'venuename') || text(n.venue);
  const town = pick('town', 'city');
  const postcode = pick('postcode');
  const genre = first(n, 'genre', 'category', 'eventcode');
  return {
    sourceEventId: id.slice(0, 300),
    title: title.slice(0, 300),
    description: decodeEntities(first(n, 'description', 'summary')).slice(0, 4000) || null,
    allDay: start.allDay,
    start: start.value,
    end: endRaw?.value ?? null,
    venue: venueName || null,
    address: [pick('address'), town, postcode].filter(Boolean).join(', ') || null,
    town: town || null,
    postcode: postcode || null,
    latitude: Number.isFinite(lat) && lat !== 0 ? lat : null,
    longitude: Number.isFinite(lon) && lon !== 0 ? lon : null,
    // Exactly as issued: the affiliate tracking must survive.
    url: link,
    bookingUrl: link,
    imageUrl: null,
    priceMin: priceText && Number.isFinite(priceNum) ? priceNum : null,
    priceText: priceText || null,
    status: cancelled ? 'cancelled' : 'scheduled',
    tags: genre ? [genre] : [],
  };
}

export function parseSkiddleFeed(xml: string): SourcedEvent[] {
  let doc: unknown;
  try {
    doc = parser.parse(xml);
  } catch {
    throw new SourceError('Skiddle feed: the feed is not valid XML.');
  }
  return eventNodes(doc)
    .slice(0, MAX_EVENTS_PER_FEED)
    .map(mapSkiddleFeedEvent)
    .filter((e): e is SourcedEvent => e !== null);
}

export const skiddleFeed: SourceAdapter<SourcedEvent> = {
  id: 'skiddle-feed',
  label: 'Skiddle (affiliate feeds)',
  kind: 'events',
  method: 'feed',
  homepage: 'https://www.skiddle.com/affiliates/',
  terms: 'XML feeds issued under the Skiddle affiliate agreement (set by the server operator). Affiliate links are kept; images are not copied; not sent to AI models.',
  operator: (p) => ({ lines: p.skiddleFeedUrls }),
  minIntervalMinutes: 360,
  minRequestGapMs: 2000,
  enabledByDefault: true,
  verified: false,
  priority: 2,
  async fetch(ctx: SourceContext) {
    if (!ctx.config.length) throw new SourceError('No Skiddle feed addresses are set on this server.');
    const items: SourcedEvent[] = [];
    const seen = new Set<string>();
    for (const url of ctx.config) {
      const res = await ctx.fetch(url, { accept: 'application/xml, text/xml;q=0.9', maxBytes: 8 * 1024 * 1024 });
      for (const e of parseSkiddleFeed(res.text)) {
        if (seen.has(e.sourceEventId)) continue;
        seen.add(e.sourceEventId);
        // Only what falls in the collection window.
        const day = e.start.slice(0, 10);
        if (day < ctx.window.from || day > ctx.window.to) continue;
        items.push(e);
      }
    }
    return { items, complete: true, note: `${ctx.config.length} feed${ctx.config.length === 1 ? '' : 's'} read` };
  },
};
