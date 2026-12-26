import { addDays, zonedToUtc } from '../../../../core/util.js';
import { pickImage, tmDateTime, type TmEvent, type TmResponse } from '../../ticketmaster.js';
import { SourceError, type SourceAdapter, type SourceContext, type SourcedEvent } from '../types.js';

/**
 * Ticketmaster Discovery API v2 (https://developer.ticketmaster.com/products-and-docs/apis/discovery-api/v2/).
 * Official API; needs the household's own free key (Settings → Integrations, `ticketmasterApiKey`).
 * Quota: 5000 calls a day, 5 a second. Deep paging stops at 1000 results (size × page), so a run reads at most
 * five pages of 200 around the Discover home. Images are allowed for showing the event (API terms).
 */

const ENDPOINT = 'https://app.ticketmaster.com/discovery/v2/events.json';
const PAGE_SIZE = 200;
const MAX_PAGES = 5;

/** The circle asked for. Two decimal places (about 1 km): the radius is kilometres wide, so the exact home is not needed. */
function searchArea(ctx: SourceContext): { latitude: number; longitude: number; radiusKm: number } {
  return {
    latitude: Number(ctx.home!.latitude.toFixed(2)),
    longitude: Number(ctx.home!.longitude.toFixed(2)),
    radiusKm: Math.min(19999, Math.max(1, Math.round(ctx.radiusKm))),
  };
}

export function buildTmUrl(ctx: SourceContext, page: number): string {
  const end = new Date(zonedToUtc(ctx.timezone, addDays(ctx.window.to, 1), '00:00').getTime() - 1000);
  const area = searchArea(ctx);
  const params = new URLSearchParams({
    apikey: ctx.key ?? '',
    latlong: `${area.latitude.toFixed(2)},${area.longitude.toFixed(2)}`,
    radius: String(area.radiusKm),
    unit: 'km',
    startDateTime: tmDateTime(zonedToUtc(ctx.timezone, ctx.window.from, '00:00')),
    endDateTime: tmDateTime(end),
    size: String(PAGE_SIZE),
    sort: 'date,asc',
    locale: '*',
  });
  if (page > 0) params.set('page', String(page));
  return `${ENDPOINT}?${params.toString()}`;
}

type TmVenueFull = NonNullable<NonNullable<TmEvent['_embedded']>['venues']>[number] & {
  address?: { line1?: string };
  postalCode?: string;
};

export function mapTmEvent(ev: TmEvent): SourcedEvent | null {
  if (!ev.id || !ev.name || !ev.url || ev.test === true) return null;
  const s = ev.dates?.start;
  const venue = ev._embedded?.venues?.[0] as TmVenueFull | undefined;
  let start: string | null = null;
  let allDay = false;
  if (s?.dateTime && !s.timeTBA && !s.noSpecificTime) start = s.dateTime;
  else if (s?.localDate && s.localTime && !s.timeTBA && !s.noSpecificTime) start = `${s.localDate}T${s.localTime.slice(0, 5)}`;
  else if (s?.localDate) {
    start = s.localDate;
    allDay = true;
  }
  if (!start || s?.dateTBD || s?.dateTBA) return null;
  const code = (ev.dates?.status?.code ?? '').toLowerCase();
  const status = code === 'cancelled' || code === 'canceled' ? 'cancelled' : code === 'postponed' ? 'postponed' : code === 'rescheduled' ? 'rescheduled' : 'scheduled';
  const ranges = (ev.priceRanges ?? []).filter((r) => typeof r.min === 'number' || typeof r.max === 'number');
  const lat = Number(venue?.location?.latitude);
  const lon = Number(venue?.location?.longitude);
  const tags = (ev.classifications ?? []).flatMap((c) => [c.segment?.name, c.genre?.name, c.subGenre?.name, c.family ? 'Family' : undefined]).filter((t): t is string => Boolean(t) && t !== 'Undefined');
  return {
    sourceEventId: ev.id,
    title: ev.name,
    allDay,
    start,
    timezone: ev.dates?.timezone ?? venue?.timezone ?? null,
    venue: venue?.name ?? null,
    address: [venue?.address?.line1, venue?.city?.name, venue?.postalCode].filter(Boolean).join(', ') || null,
    town: venue?.city?.name ?? null,
    postcode: venue?.postalCode ?? null,
    latitude: Number.isFinite(lat) && venue?.location?.latitude !== undefined ? lat : null,
    longitude: Number.isFinite(lon) && venue?.location?.longitude !== undefined ? lon : null,
    url: ev.url,
    bookingUrl: ev.url,
    imageUrl: pickImage(ev.images),
    priceMin: ranges.length ? Math.min(...ranges.map((r) => r.min ?? r.max!)) : null,
    priceMax: ranges.length ? Math.max(...ranges.map((r) => r.max ?? r.min!)) : null,
    currency: ranges.find((r) => r.currency)?.currency ?? 'GBP',
    status,
    tags,
  };
}

export const ticketmaster: SourceAdapter<SourcedEvent> = {
  id: 'ticketmaster',
  label: 'Ticketmaster',
  kind: 'events',
  method: 'api',
  homepage: 'https://www.ticketmaster.co.uk/',
  terms: 'Official Discovery API with the household’s own free key; 5000 calls a day. Event images may be shown with the event.',
  needsKey: { setting: 'ticketmasterApiKey', label: 'a Ticketmaster API key', help: 'Free from developer.ticketmaster.com (Consumer Key).' },
  minIntervalMinutes: 360,
  minRequestGapMs: 300,
  dailyCallLimit: 5000,
  enabledByDefault: true,
  verified: false,
  priority: 2,
  async fetch(ctx: SourceContext) {
    if (!ctx.home) throw new SourceError('Set a home location first (Settings → Household, or Discover settings).');
    const items: SourcedEvent[] = [];
    let complete = true;
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await ctx.fetch(buildTmUrl(ctx, page), { accept: 'application/json' });
      const body = JSON.parse(res.text) as TmResponse;
      // No more than a page's worth from one answer. A longer one does not count as the complete listing.
      const events = body._embedded?.events ?? [];
      if (events.length > PAGE_SIZE) complete = false;
      for (const ev of events.slice(0, PAGE_SIZE)) {
        const mapped = mapTmEvent(ev);
        if (mapped) items.push(mapped);
      }
      const totalPages = Number(body.page?.totalPages) || 1;
      if (page + 1 >= totalPages) break;
      if (page + 1 === MAX_PAGES) complete = false;
    }
    return { items, complete, area: searchArea(ctx) };
  },
};
