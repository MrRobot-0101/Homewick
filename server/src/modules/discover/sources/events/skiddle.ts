import { decodeEntities } from '../../text.js';
import { SourceError, type SourceAdapter, type SourceContext, type SourcedEvent } from '../types.js';

/**
 * Skiddle Events API v1 (https://github.com/Skiddle/web-api/wiki). Official API; needs a free key from
 * https://www.skiddle.com/api/join.php, entered on the Discover sources page. Search is by latitude/longitude
 * and a radius in MILES, with minDate/maxDate, 100 results a page (offset paging). Not verified live: the
 * request shape follows the documentation and a keyless call (which answers "A valid API Key must be provided").
 */

const ENDPOINT = 'https://www.skiddle.com/api/v1/events/search/';
const PAGE = 100;
const MAX_PAGES = 10;

export function buildSkiddleUrl(ctx: SourceContext, offset: number): string {
  const p = new URLSearchParams({
    api_key: ctx.key ?? '',
    latitude: ctx.home!.latitude.toFixed(4),
    longitude: ctx.home!.longitude.toFixed(4),
    radius: String(Math.max(1, Math.round(ctx.radiusKm / 1.609344))),
    minDate: ctx.window.from,
    maxDate: ctx.window.to,
    limit: String(PAGE),
    offset: String(offset),
    description: '1',
    order: 'date',
  });
  return `${ENDPOINT}?${p.toString()}`;
}

interface SkVenue {
  name?: string;
  address?: string;
  town?: string;
  postcode?: string;
  latitude?: number | string;
  longitude?: number | string;
}
export interface SkEvent {
  id?: string | number;
  EventCode?: string;
  eventname?: string;
  cancelled?: string | number | boolean;
  venue?: SkVenue;
  imageurl?: string;
  largeimageurl?: string;
  link?: string;
  date?: string;
  startdate?: string;
  enddate?: string;
  description?: string;
  entryprice?: string | number;
  genres?: { name?: string }[];
  openingtimes?: { doorsopen?: string; doorsclose?: string };
}

const CODES: Record<string, string> = { FEST: 'Festival', LIVE: 'Live music', CLUB: 'Clubbing', DATE: 'Dating', THEATRE: 'Theatre', COMEDY: 'Comedy', EXHIB: 'Exhibitions', KIDS: 'Kids', BARPUB: 'Bar/Pub', LGB: 'LGBT', SPORT: 'Sport', ARTS: 'Arts' };

export function mapSkiddleEvent(e: SkEvent): SourcedEvent | null {
  const title = decodeEntities(e.eventname ?? '').trim();
  if (!e.id || !title || !e.link || !(e.startdate || e.date)) return null;
  const cancelled = e.cancelled === true || e.cancelled === 1 || e.cancelled === '1';
  const priceNum = Number(String(e.entryprice ?? '').replace(/[^0-9.]/g, ''));
  const hasPrice = e.entryprice !== undefined && e.entryprice !== '' && Number.isFinite(priceNum);
  const lat = Number(e.venue?.latitude);
  const lon = Number(e.venue?.longitude);
  return {
    sourceEventId: String(e.id),
    title,
    description: e.description ?? null,
    allDay: !e.startdate,
    start: e.startdate ?? e.date!,
    end: e.enddate ?? null,
    venue: e.venue?.name ?? null,
    address: [e.venue?.address, e.venue?.town, e.venue?.postcode].filter(Boolean).join(', ') || null,
    town: e.venue?.town ?? null,
    postcode: e.venue?.postcode ?? null,
    latitude: Number.isFinite(lat) && e.venue?.latitude !== undefined ? lat : null,
    longitude: Number.isFinite(lon) && e.venue?.longitude !== undefined ? lon : null,
    url: e.link,
    bookingUrl: e.link,
    imageUrl: e.largeimageurl || e.imageurl || null,
    priceMin: hasPrice ? priceNum : null,
    priceText: hasPrice ? String(e.entryprice) : null,
    status: cancelled ? 'cancelled' : 'scheduled',
    tags: [CODES[e.EventCode ?? ''] ?? '', ...(e.genres ?? []).map((g) => g.name ?? '')].filter(Boolean),
  };
}

export const skiddle: SourceAdapter<SourcedEvent> = {
  id: 'skiddle',
  label: 'Skiddle',
  kind: 'events',
  method: 'api',
  homepage: 'https://www.skiddle.com/',
  terms: 'Official Events API; needs a free key from Skiddle. robots.txt does not cover the API.',
  needsKey: { setting: 'skiddleApiKey', label: 'a Skiddle API key', help: 'Free from https://www.skiddle.com/api/join.php' },
  minIntervalMinutes: 360,
  minRequestGapMs: 1000,
  enabledByDefault: true,
  verified: false,
  priority: 2,
  async fetch(ctx: SourceContext) {
    if (!ctx.home) throw new SourceError('Set a home location first (Settings → Household, or Discover settings).');
    const items: SourcedEvent[] = [];
    let complete = true;
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await ctx.fetch(buildSkiddleUrl(ctx, page * PAGE), { accept: 'application/json' });
      const body = JSON.parse(res.text) as { error?: number; errormessage?: string; totalcount?: number | string; results?: SkEvent[] };
      if (body.error) throw new SourceError(`Skiddle: ${body.errormessage ?? 'error'}`);
      for (const e of body.results ?? []) {
        const m = mapSkiddleEvent(e);
        if (m) items.push(m);
      }
      const total = Number(body.totalcount) || 0;
      if ((page + 1) * PAGE >= total || (body.results ?? []).length < PAGE) break;
      if (page + 1 === MAX_PAGES) complete = false;
    }
    return { items, complete };
  },
};
