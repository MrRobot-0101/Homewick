import { z } from 'zod';
import type { Deal, FreeDay, NearbyEvent, Suggestion } from '@homewick/shared';
import type { FastifyInstance } from 'fastify';
import type { SourceRunner } from './sources/runner.js';
import { registerPlanner } from './planner/routes.js';
import type { HomewickModule } from '../../core/types.js';
import { addDays, badRequest, forbidden, isIsoDate, localDate, notFound, parse } from '../../core/util.js';
import { createDiscoverService } from './service.js';
import { discoverMigrations } from './store.js';
import { setupSources } from './sources/setup.js';
import { tidyCalendarLinks } from './events/calendar-links.js';
import { setupLocalEvents } from './events/setup.js';
import { registerOffers } from './offers/routes.js';
import { coarseKm } from './events/model.js';

/**
 * Discover — "what shall we do?"
 *
 * Nearby events (Ticketmaster), deals (the household's RSS/Atom feeds), free
 * days from the calendar, and a rules engine that turns those plus the weather,
 * holidays and the family's interests into a short list of suggestions.
 *
 * Files: ticketmaster.ts (client + mapping), deals.ts (feed parsing, prices,
 * classification), safeFetch.ts (SSRF-guarded fetch), days.ts (free days),
 * catalogue.ts (the built-in ideas), suggestions.ts (the engine),
 * store.ts (tables), service.ts (caching and orchestration).
 */

const EVENT_CATEGORIES = ['musical', 'theatre', 'music', 'comedy', 'family', 'sport', 'festival', 'film', 'other'] as const;
const DEAL_KINDS = ['night-away', 'day-out', 'dining', 'theatre', 'other'] as const;
const AUDIENCES = ['family', 'couple', 'kids', 'anyone'] as const;

const MAX_EVENT_RANGE_DAYS = 180;
const MAX_FREE_DAY_RANGE = 366;
const JOB_INTERVAL_MS = 60 * 60_000;

/** Query strings arrive as "" when a client sends `?category=`; treat that as absent. */
const blankToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const bound = z.preprocess(blankToUndefined, z.string().trim().max(40).optional());

const eventsQuery = z.object({
  from: bound,
  to: bound,
  category: z.preprocess(blankToUndefined, z.enum(EVENT_CATEGORIES).optional()),
});
const dealsQuery = z.object({ kind: z.preprocess(blankToUndefined, z.enum(DEAL_KINDS).optional()) });
const freeDaysQuery = z.object({ from: bound, to: bound });
const suggestionsQuery = z.object({ focus: z.enum(['all', 'home', 'shops']).optional(), audience: z.preprocess(blankToUndefined, z.enum(AUDIENCES).optional()) });
const dismissParams = z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,95}$/, 'Not a suggestion id') });

/** What Settings → Integrations asks Discover (modules/integrations). */
export interface DiscoverHandle {
  sources: SourceRunner;
  /** The local listings Homewick Cloud provides cannot be fetched just now. */
  listingsFailing(): boolean;
}
const handles = new WeakMap<FastifyInstance, DiscoverHandle>();
export const discoverHandle = (app: FastifyInstance): DiscoverHandle | null => handles.get(app) ?? null;

const mod: HomewickModule = {
  name: 'discover',
  migrations: discoverMigrations,
  register(app) {
    const service = createDiscoverService(app);
    app.services.members?.onRoleChanged?.((memberId, { from, to }) => service.history.roleChanged(memberId, from, to));

    /** Accepts an IsoDate or an IsoDateTime and returns the household-local day. */
    const toLocalDay = (value: string | undefined, name: string, fallback: string): string => {
      if (value === undefined) return fallback;
      if (isIsoDate(value)) {
        if (addDays(value, 0) !== value) throw badRequest(`"${name}" is not a real date`);
        return value;
      }
      const instant = new Date(value);
      if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(instant.getTime())) {
        throw badRequest(`"${name}" must be a date (YYYY-MM-DD) or an ISO date-time`);
      }
      return localDate(app.settings.get().timezone, instant);
    };

    app.get('/api/discover/events', async (req): Promise<NearbyEvent[]> => {
      const q = parse(eventsQuery, req.query);
      const today = localDate(app.settings.get().timezone);
      let from = toLocalDay(q.from, 'from', today);
      let to = toLocalDay(q.to, 'to', addDays(from, 30));
      if (to < from) throw badRequest('"to" must not be before "from"');
      if (to < today) return []; // listings only exist for the future
      if (from < today) from = today;
      if (to > addDays(from, MAX_EVENT_RANGE_DAYS)) to = addDays(from, MAX_EVENT_RANGE_DAYS);
      let events = await service.nearbyEvents(from, to);
      if (req.auth?.role === 'display') events = events.map((e) => ({ ...e, distanceKm: coarseKm(e.distanceKm) }));
      return q.category ? events.filter((e) => e.category === q.category) : events;
    });

    app.get('/api/discover/deals', async (req): Promise<Deal[]> => {
      const q = parse(dealsQuery, req.query);
      // Deals are adverts for things to buy: never shown to a child's account.
      if (req.auth?.role === 'child') return [];
      const deals = await service.deals();
      return q.kind ? deals.filter((d) => d.kind === q.kind) : deals;
    });

    app.get('/api/discover/free-days', async (req): Promise<FreeDay[]> => {
      const q = parse(freeDaysQuery, req.query);
      const today = localDate(app.settings.get().timezone);
      const from = toLocalDay(q.from, 'from', today);
      const to = toLocalDay(q.to, 'to', addDays(from, 13));
      if (to < from) throw badRequest('"to" must not be before "from"');
      if (to > addDays(from, MAX_FREE_DAY_RANGE - 1)) throw badRequest('That is too long a range (a year at most)');
      return service.freeDays(from, to);
    });

    app.get('/api/discover/suggestions', async (req): Promise<Suggestion[]> => {
      const q = parse(suggestionsQuery, req.query);
      const child = req.auth?.role === 'child';
      // A child's ideas are built without the deal feeds, so none carries a deal or its link.
      const list = await service.suggestions(q.audience ?? null, q.focus, req.auth?.memberId, { deals: !child, coarse: req.auth?.role === 'display' });
      // Evenings out for the grown-ups ("just the two of you") are not offered to the children.
      return child ? list.filter((s) => s.audience !== 'couple') : list;
    });

    app.get('/api/discover/personalisation', async (req) => {
      const member = req.auth?.memberId;
      // Not available to a child until an admin has turned learning on for them.
      return { available: !!member && !app.config.demo && !service.history.locked(member), enabled: !!member && service.history.enabled(member) };
    });

    app.put('/api/discover/personalisation', async (req) => {
      const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
      if (enabled && req.auth?.memberId && service.history.locked(req.auth.memberId)) throw forbidden('A parent or guardian can turn this on for you');
      if (req.auth?.memberId) service.history.setEnabled(req.auth.memberId, enabled);
      return { ok: true };
    });

    app.post('/api/discover/suggestions/:id/open', async (req) => {
      const { id } = parse(dismissParams, req.params);
      if (!id.startsWith('idea-')) throw badRequest('Unknown idea');
      if (req.auth?.memberId) service.history.open(req.auth.memberId, id.slice(5));
      return { ok: true };
    });

    app.post('/api/discover/suggestions/:id/dismiss', async (req): Promise<{ ok: true }> => {
      const { id } = parse(dismissParams, req.params);
      if (!(await service.canDismiss(id, req.auth?.role === 'child'))) throw notFound('That idea is no longer listed');
      service.dismiss(id, req.auth?.memberId ?? null);
      return { ok: true };
    });

    app.post('/api/discover/refresh', { config: { adult: true } }, async (): Promise<{ ok: true }> => {
      await service.refresh();
      return { ok: true };
    });

    app.addHook('onReady', async () => {
      try {
        tidyCalendarLinks(app.db);
      } catch (err) {
        app.log.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'discover: could not tidy saved event links');
      }
    });

    app.services.discover = {
      nearbyEvents: (from, to) => service.nearbyEvents(from, to),
      deals: () => service.deals(),
    };

    app.scheduler.every('discover-refresh', JOB_INTERVAL_MS, () => service.runJob(), { runAtStart: true });

    // Sources framework (sources/types.ts): events and offers adapters, the admin page and the 6-hourly collection.
    // Local events (events/setup.ts): ingest, routes, ICS feeds and the calendar layer.
    const localEvents = setupLocalEvents(app);
    const sources = setupSources(app, {
      homeContext: () => localEvents.service.homeContext(),
      upcomingEvents: () => localEvents.service.store.countUpcoming(localEvents.service.today()),
    });
    localEvents.attach(sources);
    // Plan my day (0.9.0): one planner for every Discover experience, under /api/discover.
    const { cache } = registerPlanner(app, { events: localEvents.service, history: service.history, runner: sources, ingestEvents: (items, meta) => localEvents.ingest(items, meta) });
    handles.set(app, { sources, listingsFailing: () => cache.failing() });
    // Offers & memberships (offers/routes.ts): the offers ingest, routes, feeds and Ember data.
    registerOffers(app, sources);
  },
};

export default mod;
