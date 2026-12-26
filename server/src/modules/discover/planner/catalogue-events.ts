/**
 * Homewick Cloud's regional catalogue in Discover's Events list (0.9.2).
 *
 * The catalogue (contract `regional-catalogue/1.0`, client in regional.ts) already feeds Plan my day. Its events are
 * also listings, so Discover shows them alongside the household's own sources: each catalogue provider becomes one
 * events source, `catalogue-<provider>` (today `catalogue-datathistle`), going through the same ingest as every other
 * source (normalise, categorise, de-duplicate), so cards, the detail page, saving, hiding and "Add to calendar" work
 * the same way.
 *
 * Rights travel with each item, exactly as for the planner:
 *  - nothing is kept longer than the provider allows: after every catalogue check, the source's stored listings are
 *    made exactly the items still inside their cache time (`exact` ingest), so a listing goes when its cache row does.
 *    Only who saved or hid it is remembered, by its id, until its day has passed (events/store.ts);
 *  - shown only while the catalogue is switched on (`HOMEWICK_REGIONAL=on`). Shadow mode fetches, never shows;
 *  - AI summaries, spoken briefings and calendar feeds (ICS links, which leave the server) only when every item of
 *    that provider allows it (core/providers `setCatalogueSource`). Data Thistle allows none of the first two, so its
 *    events never reach Ember;
 *  - the provider's credit is shown wherever its events appear (web ProviderCredits).
 *
 * Classes and sessions (provider `openactive`, contract 1.1) come as one item with all its times. They are listed one
 * day at a time, each with its publisher's credit, so a Saturday and Sunday swim is not shown on the Tuesday.
 *
 * Privacy: the catalogue is asked for the same coarse areas (geohash-4 cells) as for Plan my day, from the same
 * approximate home position. The only other thing sent is the venues' postcodes, to place them (events/postcodes.ts).
 */
import type { FastifyInstance } from 'fastify';
import type { CatalogueEventsStatus, LocalEventStatus } from '@homewick/shared';
import { addDays, localDate, localTime } from '../../../core/util.js';
import { CATALOGUE_SOURCE_PREFIX, isCatalogueSource, type CatalogueRights } from '../../../core/providers/service.js';
import type { EventService } from '../events/service.js';
import type { IngestMeta, IngestResult, SourcedEvent } from '../sources/types.js';
import { PROVIDER_LABEL, publisherCredit, type RegionalItem } from './places.js';
import { cellsAround, type PlaceCache } from './regional.js';
import { haversineKm } from './travel.js';

/** Below the household's own licensed sources (Ticketmaster, Skiddle: 2): when both list an event, theirs leads. */
export const CATALOGUE_PRIORITY = 1;
/** How far ahead Discover keeps catalogue events (the catalogue itself sends at most 62 days). */
const WINDOW_DAYS = 366;

export const catalogueSourceId = (provider: string): string => `${CATALOGUE_SOURCE_PREFIX}${provider.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40)}`;

/**
 * Catalogue categories as words Discover's own categoriser understands (events/model.ts tag rules), so a catalogue
 * event lands in the same categories as the same event from any other source. Cinema stays cinema only.
 */
const TAG_WORDS: Record<string, string> = {
  cinema: 'cinema',
  theatre: 'theatre',
  workshop: 'workshop',
  community: 'community',
  volunteering: 'volunteering',
  family: 'family',
  playground: 'family',
  sport: 'sport',
  swimming: 'sport',
  food: 'food',
  cafe: 'food',
  market: 'market',
  gallery: 'exhibition',
  museum: 'museum',
  heritage: 'heritage',
  walk: 'walking',
  park: 'outdoors',
  woodland: 'outdoors',
  beach: 'outdoors',
  scenic: 'outdoors',
};

const STATUS: Record<string, LocalEventStatus> = { open: 'scheduled', cancelled: 'cancelled', closed: 'cancelled', postponed: 'postponed' };
const https = (u: unknown): string | null => (typeof u === 'string' && /^https:\/\/[^\s]+$/.test(u) && u.length < 2000 ? u : null);

/** One catalogue event as a Discover source item. Null for anything that is not a usable event (never guessed). */
export function catalogueEvent(item: RegionalItem): SourcedEvent | null {
  if (!item || item.type !== 'event' || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.start !== 'string') return null;
  const website = https(item.website);
  const evidence = https(item.evidenceUrl);
  const url = website ?? evidence;
  if (!url) return null;
  const categories = Array.isArray(item.categories) ? item.categories.filter((c): c is string => typeof c === 'string') : [];
  const prices = Array.isArray(item.prices)
    ? item.prices.filter((p) => p && Number.isInteger(p.amountMinor) && p.amountMinor >= 0 && typeof p.currency === 'string' && /^[A-Z]{3}$/.test(p.currency))
    : [];
  const gbp = prices.filter((p) => p.currency === (prices[0]?.currency ?? 'GBP'));
  const amounts = gbp.map((p) => p.amountMinor / 100);
  const loc = item.location ?? ({} as RegionalItem['location']);
  // The catalogue places most events by area (the cell centre), not at the venue: only an exact position is a position.
  const exact = loc?.accuracy === 'exact' && typeof loc.lat === 'number' && typeof loc.lon === 'number';
  const venue = Array.isArray(item.provenance) ? (item.provenance.find((p) => p && typeof p.venue === 'string' && p.venue.trim())?.venue ?? null) : null;
  const allDay = item.allDay === true;
  return {
    sourceEventId: item.id,
    title: item.name,
    description: typeof item.note === 'string' ? item.note : null,
    allDay,
    start: allDay ? item.start.slice(0, 10) : item.start,
    end: typeof item.end === 'string' ? (allDay ? item.end.slice(0, 10) : item.end) : null,
    venue,
    town: typeof loc?.town === 'string' ? loc.town : null,
    postcode: typeof loc?.postcode === 'string' ? loc.postcode : null,
    latitude: exact ? loc.lat : null,
    longitude: exact ? loc.lon : null,
    url,
    bookingUrl: evidence && evidence !== url ? evidence : null,
    priceMin: amounts.length ? Math.min(...amounts) : null,
    priceMax: amounts.length ? Math.max(...amounts) : null,
    currency: gbp[0]?.currency ?? 'GBP',
    free: item.fee === 'free' ? true : item.fee === 'paid' ? false : null,
    status: (Object.hasOwn(STATUS, item.status as string) ? STATUS[item.status as string] : undefined) ?? 'scheduled',
    tags: [...new Set(categories.filter((c) => Object.hasOwn(TAG_WORDS, c)).map((c) => TAG_WORDS[c]!))],
    updatedAt: typeof item.lastCheckedAt === 'string' ? item.lastCheckedAt : null,
    ageMin: Number.isInteger(item.ageMin) ? item.ageMin : null,
  };
}

export const SESSIONS_PROVIDER = 'openactive';
/** How far ahead sessions are listed, and how many at most (the nearest). */
export const SESSION_DAYS = 14;
export const MAX_SESSIONS = 400;
const NO_TOP_AGE = 100;

/** One session item as a listing for each day it is on. Nothing without its publisher's credit. */
export function sessionEvents(item: RegionalItem, today: string, tz: string): SourcedEvent[] {
  const credit = publisherCredit(item);
  const base = catalogueEvent(item);
  if (!credit || !base || base.allDay) return [];
  const listed = Array.isArray(item.performances) ? item.performances.filter((t): t is string => typeof t === 'string' && !Number.isNaN(Date.parse(t))) : [];
  const days = new Map<string, number[]>();
  const last = addDays(today, SESSION_DAYS - 1);
  for (const at of listed.length ? listed : [item.start!]) {
    const t = Date.parse(at);
    if (Number.isNaN(t)) continue;
    const day = localDate(tz, new Date(t));
    if (day < today || day > last) continue;
    days.set(day, [...(days.get(day) ?? []), t]);
  }
  const min = Number.isInteger(item.ageMin) ? (item.ageMin as number) : null;
  const max = Number.isInteger(item.ageMax) ? (item.ageMax as number) : null;
  // A top age of 100 or more means there is none: it is not worth saying.
  const ages =
    max === null ? '' : max >= NO_TOP_AGE ? (min ? `For ages ${min} and over.` : '') : min === null ? `For ages up to ${max}.` : `For ages ${min} to ${max}.`;
  const description = [base.description, ages, 'Check and book with the venue.'].filter(Boolean).join(' ');
  return [...days].map(([day, at]) => {
    at.sort((a, b) => a - b);
    return {
      ...base,
      sourceEventId: `${item.id}@${day}`,
      description,
      start: new Date(at[0]!).toISOString(),
      end: null,
      session: true,
      publisherCredit: credit,
      times: [...new Set(at.map((t) => localTime(tz, new Date(t))))].slice(0, 40),
    };
  });
}

/** Every session listing to keep: the nearest first where there are too many. */
function sessionsNearest(items: RegionalItem[], today: string, tz: string, from: { latitude: number; longitude: number } | null): SourcedEvent[] {
  const km = (e: SourcedEvent) => (from && typeof e.latitude === 'number' && typeof e.longitude === 'number' ? haversineKm(from, { latitude: e.latitude, longitude: e.longitude }) : Infinity);
  return items
    .flatMap((i) => sessionEvents(i, today, tz))
    .map((e) => ({ e, km: km(e) }))
    .sort((a, b) => (a.km === b.km ? 0 : a.km - b.km) || a.e.start.localeCompare(b.e.start))
    .slice(0, MAX_SESSIONS)
    .map((x) => x.e);
}

/** What a provider's items allow, together: each right only when every item grants it. */
function combinedRights(items: RegionalItem[], visible: boolean): CatalogueRights {
  const all = (k: 'aiSummaries' | 'spokenBriefings' | 'redistribution') => items.length > 0 && items.every((i) => i.rights?.[k] === true);
  return { visible, aiSummaries: all('aiSummaries'), spokenBriefings: all('spokenBriefings'), redistribution: all('redistribution') };
}

export interface CatalogueEventsDeps {
  cache: PlaceCache;
  events: EventService;
  ingest: (items: SourcedEvent[], meta: IngestMeta) => IngestResult;
  /** The household's approximate home (the planner's), or null when it has no coordinates. */
  origin: () => { latitude: number; longitude: number } | null;
  /** The radius the catalogue is asked about, km (the planner's: Discover asks for no more areas than before). */
  km: () => number;
}

export function catalogueEvents(app: FastifyInstance, deps: CatalogueEventsDeps) {
  const on = () => deps.cache.config?.mode === 'on';

  const cells = (): Set<string> => {
    const o = deps.origin();
    return o ? new Set(cellsAround(o.latitude, o.longitude, deps.km())) : new Set();
  };

  /** Make Discover's catalogue listings exactly what the cache may still show. Synchronous: local data only. */
  function sync(): boolean {
    const items = on() ? deps.cache.eventItems(cells()) : [];
    const byProvider = new Map<string, RegionalItem[]>();
    for (const i of items) {
      if (typeof i.provider !== 'string' || !i.provider) continue;
      const sid = catalogueSourceId(i.provider);
      if (sid === CATALOGUE_SOURCE_PREFIX) continue;
      byProvider.set(sid, [...(byProvider.get(sid) ?? []), i]);
    }
    const t = localDate(deps.events.tz());
    const to = addDays(t, WINDOW_DAYS);
    const at = new Date();
    const window = { from: t, to, fromUtc: new Date(`${t}T00:00:00Z`), toUtc: new Date(`${to}T23:59:59Z`) };
    let changed = false;
    const known = new Set([...deps.events.store.sourceIdsWithPrefix(CATALOGUE_SOURCE_PREFIX), ...byProvider.keys()]);
    for (const sid of known) {
      const list = byProvider.get(sid) ?? [];
      const provider = sid.slice(CATALOGUE_SOURCE_PREFIX.length);
      // One provider's trouble must not leave the others out of date.
      try {
        if (list.length) app.providers.setCatalogueSource(sid, combinedRights(list, on()));
        const sourced = provider === SESSIONS_PROVIDER ? sessionsNearest(list, t, deps.events.tz(), deps.origin()) : list.map(catalogueEvent).filter((e): e is SourcedEvent => e !== null);
        const r = deps.ingest(sourced, { sourceId: sid, label: PROVIDER_LABEL[provider] ?? provider, priority: CATALOGUE_PRIORITY, complete: false, exact: true, notModified: false, at, window });
        if (r.added + r.updated + r.cancelled + r.duplicatesRemoved > 0) changed = true;
        if (!list.length) app.providers.setCatalogueSource(sid, null);
      } catch (err) {
        app.log.warn({ err: (err as Error).message, source: sid }, 'discover: catalogue listings not updated');
      }
    }
    if (changed) app.bus.publish('discover');
    return changed;
  }

  /** Look up where the venues of listings without a position are (events/postcodes.ts). */
  async function locate(): Promise<void> {
    if (!on()) return;
    const t = localDate(deps.events.tz());
    const wanted = deps.events.store
      .sourceIdsWithPrefix(CATALOGUE_SOURCE_PREFIX)
      .filter((sid) => app.providers.sourceVisible(sid))
      .flatMap((sid) => deps.events.store.linksForSource(sid))
      .filter((l) => l.data.latitude === null && l.data.endDate >= t)
      .sort((a, b) => a.data.startDate.localeCompare(b.data.startDate))
      .map((l) => l.data.postcode);
    if (await deps.events.postcodes.locate(wanted)) app.bus.publish('discover');
  }

  let running: Promise<void> | null = null;
  /** Ask the catalogue (only areas that are due, unless `force`), then sync. One at a time. */
  function refresh(force = false): Promise<void> {
    if (running) return running;
    running = (async () => {
      try {
        if (deps.cache.config && deps.cache.config.mode !== 'off') await deps.cache.refresh(deps.origin(), deps.km(), force);
      } catch (err) {
        app.log.warn({ err: (err as Error).message }, 'discover: catalogue refresh failed');
      } finally {
        sync();
        // Not waited for: whoever asked for the check gets the listings now, and their distances when found.
        if (!app.config.disableJobs) void locate().catch((err: unknown) => app.log.warn({ err: (err as Error).message }, 'discover: venue postcodes not looked up'));
      }
    })().finally(() => {
      running = null;
    });
    return running;
  }

  function status(): CatalogueEventsStatus {
    const s = app.settings.get();
    const summary = on() ? deps.events.catalogueSummary() : { events: 0, credits: [] };
    const label = deps.events.prefs().home.label || s.locationName || '';
    return {
      active: on(),
      hasHome: deps.origin() !== null,
      locationName: label.trim() || null,
      lastSuccessAt: on() ? deps.cache.status().lastSuccessAt : null,
      events: summary.events,
      credits: summary.credits,
    };
  }

  return { sync, refresh, status, isCatalogueSource };
}

export type CatalogueEvents = ReturnType<typeof catalogueEvents>;
