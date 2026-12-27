import type { FastifyInstance } from 'fastify';
import type { Deal, FreeDay, HouseholdSettings, ID, IsoDate, NearbyEvent, Suggestion, SuggestionAudience, SuggestionFocus, WeatherForecast } from '@homewick/shared';
import { addDays, localDate, nowIso } from '../../core/util.js';
import { computeDays, toFreeDay } from './days.js';
import { fetchDealFeed } from './deals.js';
import { coarseKm } from './events/model.js';
import { UnsafeUrlError } from './safeFetch.js';
import { ideaHistory, preferences } from './preferences.js';
import { categoriesFor } from './planner/taste.js';
import { CATALOGUE } from './catalogue.js';

const ideaTopics = (key: string): string[] => {
  const t = CATALOGUE.find((x) => x.key === key);
  return t ? categoriesFor([t.title, ...t.keywords].join(' ')) : [];
};
import { DiscoverStore } from './store.js';
import { buildSuggestions, dealSuggestionId, eventAudience, eventSuggestionId, EVENT_HORIZON_DAYS, WEEKEND_HORIZON_DAYS } from './suggestions.js';
import { hash } from './text.js';
import { fetchTicketmasterEvents } from './ticketmaster.js';
import { entitled } from '../../core/licensing/index.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Nearby events are refetched roughly four times a day. */
export const EVENT_TTL_MS = 6 * HOUR;
/** After a failed fetch, serve what we have and leave the provider alone for a while. */
const EVENT_RETRY_MS = 10 * 60_000;
/** Most date ranges a request can make the server fetch in an hour (each is up to three calls). */
const ON_DEMAND_PER_HOUR = 20;
/** A second "refresh" within this time does not fetch again what is already held. */
const REFRESH_GAP_MS = 5 * 60_000;
/** A stale window is still better than nothing for a few days (e.g. the internet is down). */
const EVENT_STALE_MAX_MS = 3 * DAY;

export const DEAL_TTL_MS = 3 * HOUR;
const DEAL_RETRY_MS = 15 * 60_000;
const DEAL_STALE_MAX_MS = 7 * DAY;
const MAX_FEEDS = 20;
const MAX_DEALS = 200;

const SUGGESTION_TTL_MS = 2 * 60_000;
export const DISMISS_DAYS = 30;

const EUROZONE = new Set(['AT', 'BE', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK']);
function defaultCurrency(country: string): string {
  const c = (country || 'GB').toUpperCase();
  if (c === 'US') return 'USD';
  if (EUROZONE.has(c)) return 'EUR';
  return 'GBP';
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

interface Loaded<T> {
  items: T[];
  /** A fetch happened and its result differs from what was stored (or nothing was stored). */
  changed: boolean;
  /** There was a stored result before this fetch. */
  hadPrevious: boolean;
}

export interface DiscoverService {
  nearbyEvents(from: IsoDate, to: IsoDate): Promise<NearbyEvent[]>;
  deals(): Promise<Deal[]>;
  freeDays(from: IsoDate, to: IsoDate): Promise<FreeDay[]>;
  history: ReturnType<typeof ideaHistory>;
  /** `opts.deals: false` builds the ideas without the deal feeds (for a child's account). */
  suggestions(audience: SuggestionAudience | null, focus?: SuggestionFocus, member?: ID | null, opts?: { deals?: boolean; coarse?: boolean }): Promise<Suggestion[]>;
  /** Is this a suggestion this person could have been shown? (`child`: not the grown-ups' ideas or any deal.) */
  canDismiss(suggestionId: string, child: boolean): Promise<boolean>;
  dismiss(suggestionId: string, memberId: ID | null): void;
  /** Forget what is cached and fetch everything again. Never throws. */
  refresh(): Promise<void>;
  /** Background upkeep: prune, top up anything stale, and tell clients if something changed. */
  runJob(): Promise<void>;
}

export function createDiscoverService(app: FastifyInstance): DiscoverService {
  const store = new DiscoverStore(app.db);
  const history = ideaHistory(app);
  const eventFailures = new Map<string, number>();
  /** When a request (not the background job) last made the server ask Ticketmaster for new dates, newest last. */
  let onDemand: number[] = [];
  /** The last failed answer: requests for other dates wait too. */
  let providerFailure: { fingerprint: string; at: number } | null = null;
  let forcedRefreshAt = 0;
  const eventInflight = new Map<string, Promise<Loaded<NearbyEvent>>>();
  const feedInflight = new Map<string, Promise<Loaded<Deal>>>();
  const suggestionCache = new Map<string, { at: number; value: Suggestion[] }>();
  /** Bumped whenever provider data, dismissals or caches change, so suggestions are rebuilt. */
  let generation = 0;

  const invalidateSuggestions = () => {
    generation += 1;
    suggestionCache.clear();
  };
  const announce = () => {
    invalidateSuggestions();
    app.bus.publish('discover');
  };

  /* ───────────────────────────── Nearby events ─────────────────────────── */

  function eventProvider(s: HouseholdSettings): { apiKey: string; latitude: number; longitude: number; fingerprint: string } | null {
    // Licence first (core/providers): never on Homewick Cloud or a commercial server until Ticketmaster approves
    // commercial use. While it is not active, no request is made and the stored windows are not shown.
    if (!app.providers.permits('ticketmaster')) return null;
    // Off in its own switch: no request is made.
    if ((app.db.prepare("SELECT enabled FROM discover_sources WHERE id = 'ticketmaster'").get() as { enabled: number | null } | undefined)?.enabled === 0) return null;
    const apiKey = (s.integrations.ticketmasterApiKey ?? '').trim();
    if (!apiKey || typeof s.latitude !== 'number' || typeof s.longitude !== 'number') return null;
    if (!Number.isFinite(s.latitude) || !Number.isFinite(s.longitude)) return null;
    const fingerprint = hash([apiKey, s.latitude.toFixed(3), s.longitude.toFixed(3), Math.round(s.searchRadiusKm), s.timezone].join('|'), 24);
    return { apiKey, latitude: s.latitude, longitude: s.longitude, fingerprint };
  }

  const windowKey = (fingerprint: string, from: IsoDate, to: IsoDate) => hash(`${fingerprint}|${from}|${to}`, 24);
  const within = (events: NearbyEvent[], from: IsoDate, to: IsoDate) => events.filter((e) => e.date >= from && e.date <= to);

  /** May a request for dates not held yet go to Ticketmaster? Counted, as the household's key has a daily limit. */
  function mayAsk(fingerprint: string, now: number): boolean {
    if (providerFailure?.fingerprint === fingerprint && providerFailure.at > now - EVENT_RETRY_MS) return false;
    onDemand = onDemand.filter((at) => at > now - 60 * 60_000);
    if (onDemand.length >= ON_DEMAND_PER_HOUR) return false;
    onDemand.push(now);
    return true;
  }

  async function loadEvents(from: IsoDate, to: IsoDate, force = false, asked = false): Promise<Loaded<NearbyEvent>> {
    const s = app.settings.get();
    const provider = eventProvider(s);
    if (!provider || to < from) return { items: [], changed: false, hadPrevious: false };

    const now = Date.now();
    const cached = store.findEventWindow(provider.fingerprint, from, to);
    const cachedAge = cached ? now - new Date(cached.fetchedAt).getTime() : Infinity;
    if (cached && !force && cachedAge < EVENT_TTL_MS) return { items: within(cached.events, from, to), changed: false, hadPrevious: true };

    const key = windowKey(provider.fingerprint, from, to);
    const fallback = (): Loaded<NearbyEvent> => ({
      items: cached && cachedAge < EVENT_STALE_MAX_MS ? within(cached.events, from, to) : [],
      changed: false,
      hadPrevious: Boolean(cached),
    });
    if (!force && (eventFailures.get(key) ?? 0) > now - EVENT_RETRY_MS) return fallback();

    const running = eventInflight.get(key);
    if (running) return running;
    if (asked && !mayAsk(provider.fingerprint, now)) return fallback();
    const task = (async (): Promise<Loaded<NearbyEvent>> => {
      try {
        const result = await fetchTicketmasterEvents({
          apiKey: provider.apiKey,
          latitude: provider.latitude,
          longitude: provider.longitude,
          radiusKm: s.searchRadiusKm,
          from,
          to,
          timezone: s.timezone,
        });
        const payload = JSON.stringify(result.events);
        const previous = store.eventPayload(key);
        store.saveEventWindow({ cacheKey: key, fingerprint: provider.fingerprint, from, to, complete: result.complete, fetchedAt: nowIso(), payload });
        eventFailures.delete(key);
        providerFailure = null;
        app.services.health?.report('ticketmaster', { label: 'Nearby events (Ticketmaster)', status: 'ok', ok: true, verified: false, message: `Found ${result.events.length} events nearby`, detail: { events: result.events.length } });
        return { items: result.events, changed: previous !== payload, hadPrevious: previous !== null };
      } catch (err) {
        // Never log the request URL: it carries the API key.
        app.log.warn({ reason: errorMessage(err) }, 'discover: nearby events could not be fetched');
        eventFailures.set(key, Date.now());
        providerFailure = { fingerprint: provider.fingerprint, at: Date.now() };
        // The reason never carries the address (it holds the key); the key itself is taken out in case.
        app.services.health?.report('ticketmaster', {
          label: 'Nearby events (Ticketmaster)',
          status: 'error',
          ok: false,
          verified: false,
          message: `${errorMessage(err).split(provider.apiKey).join('••••')}. Homewick is showing the events it already had.`,
        });
        return fallback();
      } finally {
        eventInflight.delete(key);
      }
    })();
    eventInflight.set(key, task);
    return task;
  }

  async function nearbyEvents(from: IsoDate, to: IsoDate): Promise<NearbyEvent[]> {
    if (!entitled(app, 'discover.localIntegrations')) return [];
    try {
      const loaded = await loadEvents(from, to, false, true);
      // A background-style refetch that found something different: let open clients know.
      if (loaded.changed && loaded.hadPrevious) announce();
      else if (loaded.changed) invalidateSuggestions();
      return loaded.items;
    } catch (err) {
      app.log.warn({ reason: errorMessage(err) }, 'discover: nearby events failed');
      return [];
    }
  }

  /* ───────────────────────────────── Deals ─────────────────────────────── */

  function feedUrls(s: HouseholdSettings): string[] {
    const raw = Array.isArray(s.integrations.dealFeeds) ? s.integrations.dealFeeds : [];
    return [...new Set(raw.map((u) => String(u ?? '').trim()).filter(Boolean))].slice(0, MAX_FEEDS);
  }

  async function loadFeed(url: string, force: boolean): Promise<Loaded<Deal>> {
    const s = app.settings.get();
    const now = Date.now();
    const row = store.getFeed(url);
    if (row && !force) {
      const sinceAttempt = now - new Date(row.attemptedAt).getTime();
      if (sinceAttempt < (row.error ? DEAL_RETRY_MS : DEAL_TTL_MS)) return { items: staleDeals(row, now), changed: false, hadPrevious: true };
    }
    const running = feedInflight.get(url);
    if (running) return running;
    const task = (async (): Promise<Loaded<Deal>> => {
      try {
        const feed = await fetchDealFeed(url, s.timezone, defaultCurrency(s.country));
        const payload = JSON.stringify(feed.deals);
        const previous = store.feedPayload(url);
        store.saveFeedSuccess(url, feed.title, nowIso(), payload);
        return { items: feed.deals, changed: previous !== payload, hadPrevious: previous !== null };
      } catch (err) {
        const reason = errorMessage(err);
        app.log.warn({ feed: safeHost(url), reason, refused: err instanceof UnsafeUrlError }, 'discover: deal feed could not be read');
        // A feed we refuse to fetch must not keep serving anything it returned before.
        const refused = err instanceof UnsafeUrlError;
        store.saveFeedFailure(url, nowIso(), reason, refused);
        return { items: refused || !row ? [] : staleDeals(row, Date.now()), changed: false, hadPrevious: Boolean(row) };
      } finally {
        feedInflight.delete(url);
      }
    })();
    feedInflight.set(url, task);
    return task;
  }

  function staleDeals(row: { fetchedAt: string | null; deals: Deal[] }, now: number): Deal[] {
    if (!row.fetchedAt) return [];
    return now - new Date(row.fetchedAt).getTime() < DEAL_STALE_MAX_MS ? row.deals : [];
  }

  function safeHost(url: string): string {
    try {
      return new URL(url).hostname;
    } catch {
      return 'invalid-url';
    }
  }

  /** One line on the admin overview for all the deal feeds: which could not be read (by site, never the full address). */
  function reportFeeds(urls: string[]): void {
    const failed = urls.filter((url) => store.getFeed(url)?.error);
    const hosts = [...new Set(failed.map(safeHost))].join(', ');
    app.services.health?.report('deal-feeds', {
      label: 'Deal feeds',
      status: failed.length === 0 ? 'ok' : failed.length === urls.length ? 'error' : 'warning',
      ok: failed.length < urls.length,
      verified: false,
      message: failed.length === 0 ? `Read ${urls.length} deal ${urls.length === 1 ? 'feed' : 'feeds'}` : `${failed.length} of ${urls.length} deal ${urls.length === 1 ? 'feed' : 'feeds'} could not be read (${hosts})`,
      detail: { feeds: urls.length, failed: failed.length },
    });
  }

  async function loadDeals(force = false): Promise<Loaded<Deal>> {
    const urls = feedUrls(app.settings.get());
    if (!urls.length) return { items: [], changed: false, hadPrevious: false };
    const loaded = await Promise.all(urls.map((url) => loadFeed(url, force)));
    reportFeeds(urls);
    const now = Date.now();
    const seen = new Set<string>();
    const items: Deal[] = [];
    for (const feed of loaded) {
      for (const deal of feed.items) {
        if (seen.has(deal.id)) continue;
        if (deal.expiresAt && new Date(deal.expiresAt).getTime() < now) continue;
        seen.add(deal.id);
        items.push(deal);
      }
    }
    items.sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') || a.title.localeCompare(b.title));
    return {
      items: items.slice(0, MAX_DEALS),
      changed: loaded.some((l) => l.changed),
      hadPrevious: loaded.some((l) => l.hadPrevious),
    };
  }

  async function deals(): Promise<Deal[]> {
    if (!entitled(app, 'discover.localIntegrations')) return [];
    try {
      const loaded = await loadDeals();
      if (loaded.changed && loaded.hadPrevious) announce();
      else if (loaded.changed) invalidateSuggestions();
      return loaded.items;
    } catch (err) {
      app.log.warn({ reason: errorMessage(err) }, 'discover: deals failed');
      return [];
    }
  }

  /* ─────────────────────────── Free days & suggestions ─────────────────── */

  async function freeDays(from: IsoDate, to: IsoDate): Promise<FreeDay[]> {
    return (await computeDays(app, from, to)).map(toFreeDay);
  }

  const defaultEventWindow = (today: IsoDate): [IsoDate, IsoDate] => [today, addDays(today, EVENT_HORIZON_DAYS)];

  async function forecast(): Promise<WeatherForecast | null> {
    try {
      const f = await app.services.weather?.forecast();
      return f && f.available && Array.isArray(f.daily) ? f : null;
    } catch (err) {
      app.log.warn({ reason: errorMessage(err) }, 'discover: no weather forecast for suggestions');
      return null;
    }
  }

  async function suggestions(audience: SuggestionAudience | null, focus: SuggestionFocus = 'all', member: ID | null = null, opts: { deals?: boolean; coarse?: boolean } = {}): Promise<Suggestion[]> {
    const withDeals = opts.deals !== false;
    const coarse = opts.coarse === true;
    const s = app.settings.get();
    const now = new Date();
    const today = localDate(s.timezone, now);
    const viewer = member && history.enabled(member) ? member : null;
    let boosts: Record<string, number> = {};
    const days = await computeDays(
      app, today, addDays(today, WEEKEND_HORIZON_DAYS - 1),
      viewer
        ? (events) => {
            const { reset, forgotten } = history.usable(viewer);
            const kept = reset ? events.filter((e) => e.updatedAt > reset) : events;
            boosts = preferences(viewer, kept, reset ? [] : history.taps(viewer));
            // A forgotten topic stays forgotten here too.
            if (forgotten.size) for (const key of Object.keys(boosts)) if (ideaTopics(key).some((c) => forgotten.has(c))) delete boosts[key];
          }
        : undefined,
    );
    const members = app.listMembers().map((m) => ({ role: m.role, birthday: m.birthday }));

    // Everything cheap and local goes into the cache key, so calendar, member and settings changes show up at once.
    const cacheKey = hash(
      JSON.stringify([
        generation,
        audience,
        focus,
        withDeals,
        coarse,
        viewer,
        boosts,
        !!eventProvider(s),
        today,
        days.map((d) => [d.free, d.eveningFree, d.holiday, d.calendarKnown]),
        members,
        [s.locationName, s.latitude, s.longitude, s.searchRadiusKm, s.interests, s.country, s.timeFormat, s.units, s.timezone],
        [hash(s.integrations.ticketmasterApiKey ?? ''), s.integrations.dealFeeds],
      ]),
      32,
    );
    const cached = suggestionCache.get(cacheKey);
    if (cached && now.getTime() - cached.at < SUGGESTION_TTL_MS) return cached.value;

    const [weather, events, dealList] = await Promise.all([
      forecast(),
      focus === 'all' ? nearbyEvents(...defaultEventWindow(today)) : [],
      focus === 'all' && withDeals ? deals() : [],
    ]);
    const dismissed = store.dismissedIds(new Date(now.getTime() - DISMISS_DAYS * DAY).toISOString());
    const value = buildSuggestions({
      now,
      timezone: s.timezone,
      days,
      weather,
      // A wall display is not told the home's name or the family's interests (nor is it by the settings).
      settings: coarse ? { ...s, locationName: '', interests: [] } : s,
      members,
      events: coarse ? events.map((e) => ({ ...e, distanceKm: coarseKm(e.distanceKm) })) : events,
      deals: dealList,
      dismissed,
      boosts,
      focus,
      audience,
    });
    // nearbyEvents()/deals() may have bumped the generation; the key computed above is then simply never hit again.
    if (suggestionCache.size > 64) suggestionCache.clear();
    suggestionCache.set(cacheKey, { at: now.getTime(), value });
    return value;
  }

  async function canDismiss(suggestionId: string, child: boolean): Promise<boolean> {
    if (suggestionId.startsWith('idea-')) {
      const idea = CATALOGUE.find((t) => `idea-${t.key}` === suggestionId);
      return !!idea && !(child && (idea.audience === 'couple' || idea.kind === 'night-away'));
    }
    if (suggestionId.startsWith('event-')) {
      const events = await nearbyEvents(...defaultEventWindow(localDate(app.settings.get().timezone)));
      return events.some((e) => eventSuggestionId(e) === suggestionId && !(child && eventAudience(e) === 'couple'));
    }
    if (child || !suggestionId.startsWith('offer-')) return false;
    return (await deals()).some((d) => dealSuggestionId(d) === suggestionId);
  }

  function dismiss(suggestionId: string, memberId: ID | null): void {
    store.dismiss(suggestionId, memberId, nowIso());
    announce();
  }

  /* ───────────────────────────── Refresh & upkeep ───────────────────────── */

  async function refresh(): Promise<void> {
    // Local listings and deals are Plus: on Free a refresh asks no outside service (suggestions stay as they are).
    if (!entitled(app, 'discover.localIntegrations')) return announce();
    const s = app.settings.get();
    const today = localDate(s.timezone);
    const [from, to] = defaultEventWindow(today);
    try {
      const provider = eventProvider(s);
      // Pressed again within a few minutes, only what is not held yet is fetched.
      const force = Date.now() - forcedRefreshAt >= REFRESH_GAP_MS;
      if (force) {
        forcedRefreshAt = Date.now();
        // Keep only the window we are about to refetch (as a fallback should the provider be down).
        store.clearEventWindows(provider ? windowKey(provider.fingerprint, from, to) : null);
        eventFailures.clear();
        providerFailure = null;
      }
      store.pruneFeeds(feedUrls(s));
      await Promise.all([loadEvents(from, to, force), loadDeals(force)]);
    } catch (err) {
      app.log.warn({ reason: errorMessage(err) }, 'discover: refresh failed');
    }
    announce();
  }

  async function runJob(): Promise<void> {
    history.prune();
    if (!entitled(app, 'discover.localIntegrations')) return;
    const s = app.settings.get();
    const today = localDate(s.timezone);
    store.pruneEventWindows(new Date(Date.now() - EVENT_STALE_MAX_MS).toISOString());
    store.pruneFeeds(feedUrls(s));
    const [from, to] = defaultEventWindow(today);
    const [events, dealList] = await Promise.all([loadEvents(from, to), loadDeals()]);
    if (events.changed || dealList.changed) announce();
  }

  return { history, nearbyEvents, deals, freeDays, suggestions, canDismiss, dismiss, refresh, runJob };
}
