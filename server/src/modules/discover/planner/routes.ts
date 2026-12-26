/**
 * Plan my day over HTTP. Everything lives under /api/discover, so switching Discover off switches it off too.
 * Members only: a wall display gets nothing personal (403). Children can plan and vote; a grown-up confirms to the
 * calendar. Every body is validated; ids and versions come from the server.
 */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { PLACE_GROUPS, type CatalogueEventsStatus, type ChildLearning, type HiddenPlace, type NearbyPlacesPage, type PlaceDataSources, type PlaceGroup, type Plan, type PlanConfirmPreview, type PlanEditResult, type PlanSummary, type PlannerSettings, type ProactiveSettings, type ProactiveSuggestion, type TasteProfile } from '@homewick/shared';
import { badRequest, forbidden, httpError, isRealDay, notFound, parse } from '../../../core/util.js';
import { createRateLimiter, GEOCODE_RATE_LIMIT } from '../../home/geocode.js';
import type { EventService } from '../events/service.js';
import type { ideaHistory } from '../preferences.js';
import type { SourceRunner } from '../sources/runner.js';
import type { IngestMeta, IngestResult, SourcedEvent } from '../sources/types.js';
import { catalogueEvents } from './catalogue-events.js';
import { challengeService } from './challenges.js';
import { isPrivateKind, MODE_KEYS, MODES } from './modes.js';
import { proactiveService } from './proactive.js';
import { placeCache } from './regional.js';
import { createPlanner, type Viewer } from './service.js';
import { NEEDS, PURPOSES } from './things.js';
import { reachKm } from './travel.js';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, 'Not an id');
const date = z.string().refine((s) => isRealDay(s), 'expected a date like 2026-12-19');
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected a time like 17:00');
const travel = z.enum(['car', 'public-transport', 'walk', 'cycle']);
const origin = z.object({ kind: z.enum(['home', 'area', 'trip']), label: z.string().trim().min(1).max(80), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), tripId: id.nullable().optional() });
const requirements = z.object({ dog: z.boolean(), stepFree: z.boolean(), lessWalking: z.boolean(), indoorOnly: z.boolean(), avoidCrowds: z.boolean(), meal: z.boolean().nullable() }).partial();

export const requestSchema = z.object({
  date,
  window: z.object({ start: clock, end: clock }).refine((w) => w.start < w.end, 'window: the end must be after the start'),
  memberIds: z.array(id).max(20),
  guests: z.object({ adults: z.number().int().min(0).max(20), children: z.number().int().min(0).max(20), childAges: z.array(z.number().int().min(0).max(17)).max(20) }),
  budgetMinor: z.number().int().min(0).max(10_000_00).nullable(),
  maxTravelMinutes: z.number().int().min(5).max(240).nullable(),
  // null: back to the usual way of getting there, or back to home.
  transport: travel.nullable(),
  origin: origin.nullable(),
  meetArea: origin.nullable(),
  requirements,
  exclusions: z.array(z.string().max(80)).max(30),
  modes: z.array(z.enum(MODE_KEYS)).max(6),
  novelty: z.enum(['familiar', 'balanced', 'new']),
}).partial();

const startSchema = z.object({ text: z.string().max(500).optional(), request: requestSchema.optional(), save: z.boolean().optional() });
const editSchema = z.object({
  kind: z.enum(['swap-lunch', 'less-walking', 'cheaper', 'bring-the-dog', 'rain', 'swap-stop', 'remove-stop', 'lock', 'unlock', 'choose', 'reveal', 'request']),
  version: z.number().int().min(1),
  optionId: z.string().max(40).optional(),
  stopId: z.string().max(40).optional(),
  placeId: z.string().max(200).optional(),
  request: requestSchema.optional(),
});
const tasteExplicit = z.object({
  interests: z.array(z.string().trim().min(1).max(40)).max(20),
  foodLikes: z.array(z.string().trim().min(1).max(40)).max(20),
  foodDislikes: z.array(z.string().trim().min(1).max(40)).max(20),
  usualSpendMinor: z.number().int().min(0).max(1_000_00).nullable(),
  transport: travel.nullable(),
  maxTravelMinutes: z.number().int().min(5).max(240).nullable(),
  crowds: z.enum(['avoid', 'dont-mind']).nullable(),
  energy: z.enum(['easy', 'moderate', 'active']).nullable(),
  walkingKm: z.number().min(0).max(50).nullable(),
  accessNeeds: z.array(z.enum(['step-free', 'seating', 'quiet-space', 'accessible-toilet', 'short-walks'])).max(5),
  pets: z.boolean().nullable(),
  preferredCompany: z.array(z.enum(['family', 'couple', 'friends', 'solo'])).max(4),
  // Names only: refuse anything that looks like a membership number or a log-in.
  memberships: z.array(z.string().trim().min(1).max(60).refine((s) => !/\d{4,}|@|password|pin\b/i.test(s), 'memberships: names only, never numbers or log-ins')).max(12),
  routines: z.array(z.string().trim().min(1).max(80)).max(10),
  seasonal: z.array(z.enum(['spring', 'summer', 'autumn', 'winter'])).max(4),
}).partial();
const tasteAction = z.object({
  action: z.enum(['pin', 'unpin', 'forget', 'correct', 'pause', 'resume', 'reset', 'learning-on', 'learning-off']),
  topic: z.string().regex(/^[a-z-]{2,30}$/).optional(),
  strength: z.enum(['light', 'some', 'strong', 'none']).optional(),
  until: date.optional(),
});
const plannerSettings = z.object({
  learning: z.boolean(), modelAssist: z.boolean(), proactive: z.boolean(), defaultMaxTravelMinutes: z.number().int().min(5).max(240),
  defaultTransport: travel, pencePerMile: z.number().int().min(0).max(200), monthlyAllowanceMinor: z.number().int().min(0).max(1_000_000).nullable(),
}).partial();
const proactivePrefs = z.object({ frequency: z.enum(['off', 'weekly', 'fortnightly']), quietStart: clock, quietEnd: clock, muted: z.array(z.enum(['weekend', 'dry-spell', 'favourite-announced', 'saved-expiring', 'weather-backup'])), notify: z.boolean() }).partial();
const feedbackSchema = z.object({
  outcome: z.enum(['went', 'didnt-go', 'cancelled']),
  verdict: z.enum(['would-return', 'been-before', 'never-suggest-again', 'liked-it', 'not-for-us']).nullable().optional(),
  reasons: z.array(z.enum(['too-expensive', 'too-far', 'too-busy', 'weather', 'too-tiring', 'not-our-thing', 'closed', 'other'])).max(8).optional(),
  memory: z.string().max(1000).optional(),
  albumId: z.string().max(40).nullable().optional(),
});
const challengeInput = z.object({
  template: z.enum(['twelve-dates', 'explore-your-county', 'ten-free-outings', 'seasonal-adventures', 'milestones', 'custom']),
  title: z.string().trim().max(120).optional(),
  scope: z.enum(['household', 'personal']).optional(),
  target: z.number().int().min(1).max(100).optional(),
  startDate: date.optional(),
  endDate: date.nullable().optional(),
});

const thingsSchema = z.object({
  from: date,
  to: date,
  start: clock.optional(),
  end: clock.optional(),
  purpose: z.enum(PURPOSES).default('any'),
  categories: z.array(z.string().regex(/^[a-z-]{2,30}$/)).max(8).optional(),
  indoor: z.boolean().optional(),
  budgetMinor: z.number().int().min(0).max(10_000_00).nullable().optional(),
  freeOnly: z.boolean().optional(),
  needs: z.array(z.enum(NEEDS)).max(5).optional(),
  dayOut: z.boolean().optional(),
  text: z.string().max(100).optional(),
  limit: z.number().int().min(1).max(30).optional(),
  people: z.enum(['household', 'me']).optional(),
  adults: z.number().int().min(0).max(20).optional(),
  children: z.number().int().min(0).max(20).optional(),
  maxTravelMinutes: z.number().int().min(5).max(240).optional(),
  transport: travel.optional(),
}).strict().refine((q) => q.to >= q.from, 'to: must not be before from');

const flag = z.enum(['1', 'true', '0', 'false', '']).transform((v) => v === '1' || v === 'true').optional();
const placeMark = z.object({ placeId: z.string().min(1).max(250), mark: z.enum(['never']).nullable() }).strict();
const placesQuery = z.object({
  sort: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['best', 'near']).default('best')),
  group: z.preprocess((v) => (v === '' ? undefined : v), z.enum(PLACE_GROUPS as [PlaceGroup, ...PlaceGroup[]]).optional()),
  q: z.string().trim().max(100).optional(),
  maxDistanceKm: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().min(1).max(500).optional()),
  openNow: flag,
  free: flag,
  indoor: flag,
  noFilms: flag,
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

export function registerPlanner(
  app: FastifyInstance,
  deps: { events: EventService; history: ReturnType<typeof ideaHistory>; runner: SourceRunner; ingestEvents: (items: SourcedEvent[], meta: IngestMeta) => IngestResult },
) {
  const planner = createPlanner(app, { events: deps.events, history: deps.history, regionalPlaces: (p, km) => cache.near(p, km), spotsNear: (p, km) => cache.spotsNearSoon(p, km), spotOf: (id) => cache.spotOf(id), spotsOf: (ids) => cache.spotsOf(ids), placesStatus: () => cache.placesStatus() });
  const cache = placeCache(app, planner.store);
  /** The radius the catalogue is asked about: the planner's reach, as before (Discover adds no areas). */
  const regionalKm = () => {
    const s = planner.settings();
    return reachKm(s.defaultMaxTravelMinutes + 15, s.defaultTransport);
  };
  // Discover's Events list shows the catalogue's events too (catalogue-events.ts).
  const catalogue = catalogueEvents(app, { cache, events: deps.events, ingest: deps.ingestEvents, origin: () => planner.homeOrigin(), km: regionalKm });
  const proactive = proactiveService(app, planner, deps.events, (member) => deps.history.locked(member));
  const challenges = challengeService(app);
  deps.runner.setIngest('places', (items, meta) => cache.ingestLocal(items as never, meta), () => (app.db.prepare("SELECT COUNT(*) AS n FROM planner_places WHERE cell = 'local'").get() as { n: number }).n);

  const viewer = (req: FastifyRequest): Viewer & { memberId: string } => {
    const v = { role: req.auth!.role, memberId: req.auth!.memberId };
    if (v.role === 'display' || !v.memberId) throw forbidden('Sign in as a member to plan');
    return v as Viewer & { memberId: string };
  };
  const params = (req: FastifyRequest) => parse(z.object({ id }), req.params).id;
  const admin = { config: { admin: true } } as const;

  /* ── Set-up and settings ── */
  app.get('/api/discover/planner', async (req) => {
    const v = viewer(req);
    return { settings: planner.settings(), modes: MODES.filter((m) => v.role !== 'child' || !m.adultsOnly), regional: cache.status(), hasOrigin: !!planner.homeOrigin() };
  });
  app.put('/api/discover/planner/settings', admin, async (req): Promise<PlannerSettings> => {
    planner.saveSettings(parse(plannerSettings, req.body));
    return planner.settings();
  });

  /**
   * Children: nothing is learned about a child, and Ember suggests nothing to them unprompted, until an admin
   * turns it on for that child here. Turning it off again removes what was learned about them.
   */
  const childLearning = (): ChildLearning[] =>
    app.listMembers().filter((m) => m.role === 'child').map((m) => ({ memberId: m.id, name: m.name, learning: !deps.history.locked(m.id) }));
  app.get('/api/discover/planner/children', admin, async (): Promise<ChildLearning[]> => childLearning());
  app.put('/api/discover/planner/children/:id', admin, async (req): Promise<ChildLearning[]> => {
    const child = app.listMembers().find((m) => m.id === params(req));
    if (!child) throw notFound('No such person');
    if (child.role !== 'child') throw badRequest('That switch is for children. Grown-ups choose for themselves in What Ember knows about me.');
    const { learning } = parse(z.object({ learning: z.boolean() }), req.body);
    deps.history.setChildLearning(child.id, learning, req.auth!.memberId);
    app.bus.publish('discover');
    return childLearning();
  });

  /** Approximate areas for "start from", "meet halfway" and a trip base: rounded to about 1 km, never stored as given. */
  const allowAreaSearch = createRateLimiter(GEOCODE_RATE_LIMIT, 60_000);
  app.get('/api/discover/planner/areas', async (req) => {
    const v = viewer(req);
    const { q } = parse(z.object({ q: z.string().trim().min(2).max(80) }), req.query);
    // The same allowance as the other place searches: they share the geocoding providers.
    if (!allowAreaSearch(v.memberId)) throw httpError(429, 'rate_limited', 'Too many searches — please wait a minute and try again');
    const found = (await app.services.geocode?.search(q).catch(() => [])) ?? [];
    return found.slice(0, 5).map((g) => ({ label: g.name.split(',')[0]!.trim(), latitude: Math.round(g.latitude * 100) / 100, longitude: Math.round(g.longitude * 100) / 100 }));
  });

  /** A trip base may only be used by someone who can see that trip. */
  const checkTrip = async (req: FastifyRequest, body: { request?: { origin?: { kind?: string; tripId?: string | null } | null } }) => {
    const o = body.request?.origin;
    if (o?.kind !== 'trip') return;
    if (!o.tripId) throw badRequest('origin: choose which trip');
    const res = await app.inject({ method: 'GET', url: `/api/trips/${encodeURIComponent(o.tripId)}`, headers: { cookie: req.headers.cookie ?? '' } });
    if (res.statusCode !== 200) throw badRequest('origin: that trip is not one you can see');
  };

  /* ── Things to do (Ember's find_things_to_do; also usable by the app) ── */
  app.post('/api/discover/things', async (req) => planner.things(parse(thingsSchema, req.body ?? {}), viewer(req)));

  /* ── Where places come from: whose information is held here. Not personal, so a wall display may read it too ── */
  app.get('/api/discover/credits', async (): Promise<PlaceDataSources> => cache.dataSources());

  /* ── Places near you (what the server already holds; hiding one, and showing it again, are all that is written) ── */
  app.get('/api/discover/places', async (req): Promise<NearbyPlacesPage> => planner.nearby(parse(placesQuery, req.query), viewer(req)));
  app.get('/api/discover/places/hidden', async (req): Promise<HiddenPlace[]> => planner.hiddenPlaces(viewer(req)));
  app.post('/api/discover/places/mark', async (req) => {
    const b = parse(placeMark, req.body);
    return planner.markPlace(b.placeId, b.mark, viewer(req));
  });

  /* ── Plans ── */
  app.post('/api/discover/plans/preview', async (req): Promise<Plan> => {
    const body = parse(startSchema, req.body ?? {});
    await checkTrip(req, body);
    return planner.preview(body, viewer(req), req);
  });
  app.post('/api/discover/plans', async (req): Promise<Plan> => {
    const body = parse(startSchema, req.body ?? {});
    await checkTrip(req, body);
    return planner.start(body, viewer(req), req);
  });
  app.get('/api/discover/plans', async (req): Promise<PlanSummary[]> => planner.list(viewer(req)));
  app.get('/api/discover/plans/:id', async (req): Promise<Plan> => planner.get(params(req), viewer(req)));
  app.post('/api/discover/plans/:id/edit', async (req): Promise<PlanEditResult> => {
    const body = parse(editSchema, req.body);
    await checkTrip(req, body);
    return planner.edit(params(req), body, viewer(req), req);
  });
  app.post('/api/discover/plans/:id/undo', async (req): Promise<Plan> => planner.undo(params(req), parse(z.object({ version: z.number().int().min(1) }), req.body).version, viewer(req)));
  app.get('/api/discover/plans/:id/alternatives', async (req) => {
    const qy = parse(z.object({ optionId: z.string().max(40), stopId: z.string().max(40) }), req.query);
    return planner.alternatives(params(req), qy.optionId, qy.stopId, viewer(req), req);
  });
  app.post('/api/discover/plans/:id/share', async (req): Promise<Plan> => {
    const b = parse(z.object({ version: z.number().int().min(1), memberIds: z.array(id).max(20) }), req.body);
    return planner.share(params(req), b.version, b.memberIds, viewer(req));
  });
  app.post('/api/discover/plans/:id/vote', async (req): Promise<Plan> => planner.vote(params(req), parse(z.object({ optionId: z.string().max(40), vote: z.enum(['yes', 'maybe', 'no']) }), req.body), viewer(req)));
  app.post('/api/discover/plans/:id/confirm/preview', async (req): Promise<PlanConfirmPreview> => {
    const b = parse(z.object({ version: z.number().int().min(1), optionId: z.string().max(40) }), req.body);
    return planner.confirmPreview(params(req), b.version, b.optionId, viewer(req), req);
  });
  app.post('/api/discover/plans/:id/confirm', async (req): Promise<Plan> => {
    const b = parse(z.object({ version: z.number().int().min(1), optionId: z.string().max(40), confirmKey: z.string().max(40), acceptWarnings: z.boolean().optional() }), req.body);
    return planner.confirm(params(req), b, viewer(req), req);
  });
  app.post('/api/discover/plans/:id/cancel', async (req): Promise<Plan> => planner.cancel(params(req), parse(z.object({ removeFromCalendar: z.boolean() }), req.body ?? { removeFromCalendar: false }).removeFromCalendar, viewer(req), req));
  app.delete('/api/discover/plans/:id', async (req) => {
    await planner.remove(params(req), viewer(req));
    return { ok: true };
  });
  app.post('/api/discover/plans/:id/feedback', async (req): Promise<Plan> => {
    const v = viewer(req);
    return planner.feedback(params(req), parse(feedbackSchema, req.body), v, req, (row, option) => {
      const r = planner.store.request(row);
      const members = app.listMembers().filter((m) => r.memberIds.includes(m.id));
      const children = members.filter((m) => m.role === 'child').length + r.guests.children;
      const outcomes = (planner.store.q.allFeedback.all(row.id) as { member_id: string; outcome: string }[]).map((f) => ({ memberId: f.member_id, went: f.outcome === 'went' }));
      const adultsOnly = r.modes.some((m) => MODES.find((x) => x.mode === m)?.adultsOnly);
      challenges.countOuting({ id: row.id, request: r, date: row.plan_date, ownerId: row.owner_id, sharedWith: planner.store.json<string[]>(row.shared_with, []), private: row.private === 1 || isPrivateKind(r.modes), adultsOnly }, option, outcomes, members.length - members.filter((m) => m.role === 'child').length + r.guests.adults, children);
    });
  });
  app.get('/api/discover/memories', async (req) => {
    const { range } = parse(z.object({ range: z.enum(['all', 'year']).default('all') }), req.query);
    return planner.memories(viewer(req), range, req);
  });

  /* ── What Ember knows about me ── */
  app.get('/api/discover/taste', async (req): Promise<TasteProfile> => planner.taste.profile(viewer(req).memberId));
  app.put('/api/discover/taste', async (req): Promise<TasteProfile> => {
    const v = viewer(req);
    const b = parse(z.object({ explicit: tasteExplicit, onboarded: z.boolean().optional() }), req.body);
    planner.taste.setExplicit(v.memberId, b.explicit, b.onboarded === true);
    app.bus.publish('discover');
    return planner.taste.profile(v.memberId);
  });
  app.post('/api/discover/taste/action', async (req): Promise<TasteProfile> => {
    const v = viewer(req);
    planner.taste.act(v.memberId, parse(tasteAction, req.body));
    app.bus.publish('discover');
    return planner.taste.profile(v.memberId);
  });
  /** An explicit save in Discover (bucket list, saving an idea). Not a click stream: only saves are accepted. */
  app.post('/api/discover/taste/saved', async (req) => {
    const v = viewer(req);
    const b = parse(z.object({ categories: z.array(z.string().regex(/^[a-z-]{2,30}$/)).max(5) }), req.body);
    planner.taste.signal(v.memberId, b.categories, 'save');
    return { ok: true };
  });

  /* ── Proactive ── */
  app.get('/api/discover/proactive', async (req): Promise<ProactiveSuggestion | null> => {
    const v = viewer(req);
    return proactive.current(v.memberId, v.role) ?? ((await proactive.generate(v.memberId)) && proactive.current(v.memberId, v.role));
  });
  app.post('/api/discover/proactive/:id', async (req) => proactive.act(viewer(req).memberId, params(req), parse(z.object({ action: z.enum(['show', 'cheaper', 'another-weekend', 'dismiss', 'stop']) }), req.body).action));
  app.get('/api/discover/proactive/settings', async (req): Promise<ProactiveSettings> => proactive.prefs(viewer(req).memberId));
  app.put('/api/discover/proactive/settings', async (req): Promise<ProactiveSettings> => {
    const v = viewer(req);
    proactive.savePrefs(v.memberId, parse(proactivePrefs, req.body));
    return proactive.prefs(v.memberId);
  });

  /* ── Challenges ── */
  app.get('/api/discover/challenges', async (req) => challenges.list(viewer(req).memberId, viewer(req).role));
  app.post('/api/discover/challenges', async (req) => {
    const v = viewer(req);
    return challenges.create(parse(challengeInput, req.body), v.memberId, v.role);
  });
  app.patch('/api/discover/challenges/:id', async (req) => {
    const v = viewer(req);
    return challenges.patch(params(req), parse(z.object({ title: z.string().max(120), target: z.number().int().min(1).max(100), endDate: date.nullable(), dismissed: z.boolean() }).partial(), req.body), v.memberId, v.role);
  });
  app.delete('/api/discover/challenges/:id', async (req) => {
    const v = viewer(req);
    challenges.remove(params(req), v.memberId, v.role);
    return { ok: true };
  });
  app.post('/api/discover/challenges/:id/entries', async (req) => {
    const v = viewer(req);
    return challenges.tick(params(req), parse(z.object({ title: z.string().max(120), date: date.optional() }), req.body), v.memberId, v.role);
  });
  app.delete('/api/discover/challenges/:id/entries/:entryId', async (req) => {
    const v = viewer(req);
    const p = parse(z.object({ id, entryId: id }), req.params);
    return challenges.untick(p.id, p.entryId, v.memberId, v.role);
  });

  /* ── Regional catalogue status (admins) ── */
  app.get('/api/discover/regional', admin, async () => cache.status());
  app.post('/api/discover/regional/refresh', admin, async () => {
    await catalogue.refresh(true);
    return cache.status();
  });

  /* ── The catalogue's events in Discover (members) ── */
  app.get('/api/discover/catalogue', async (req): Promise<CatalogueEventsStatus> => {
    viewer(req);
    return catalogue.status();
  });
  // Opening the Events list asks for areas that are due (the same rule as the 15-minute check, so asking often costs
  // nothing); an admin may ask for everything now, like the planner's "Refresh now".
  app.post('/api/discover/catalogue/refresh', async (req): Promise<CatalogueEventsStatus> => {
    const v = viewer(req);
    const { force } = parse(z.object({ force: z.boolean().optional() }), req.body ?? {});
    if (force && v.role !== 'admin') throw forbidden('Only a family admin can do that');
    await catalogue.refresh(force === true);
    return catalogue.status();
  });

  /* ── Background work ── */
  // The regional catalogue: checked every 15 minutes from shortly after start-up, fetching only areas that are due
  // (first fetch, the 6-hourly refresh, or a retry time the catalogue gave). The first check waits 30 s to 2.5 min,
  // so households restarted together (a fleet upgrade) do not all ask at once. Does nothing unless configured.
  // Every check also brings Discover's catalogue events in line with the cache (and the first, at start-up, shows what
  // is already cached at once, or clears them if the catalogue is no longer switched on). This runs whenever the
  // catalogue is configured and the household has a home position, whether or not anyone uses Plan my day.
  let started = false;
  let synced = false;
  app.scheduler.every('discover-regional', cache.TICK_MS, async () => {
    if (!synced) {
      synced = true;
      catalogue.sync();
    }
    // Whether or not the catalogue is on: positions with a time limit go when it is up.
    deps.events.postcodes.forgetExpired();
    if (!cache.config || cache.config.mode === 'off') return;
    if (!started) {
      started = true;
      await new Promise((r) => setTimeout(r, 30_000 + Math.floor(Math.random() * 120_000)));
    }
    await catalogue.refresh();
  }, { runAtStart: true });

  // Proactive suggestions and learning housekeeping, every 6 hours.
  app.scheduler.every('discover-planner', cache.REFRESH_MS, async () => {
    await proactive.job();
    app.db.prepare('DELETE FROM planner_signals WHERE day < ?').run(new Date(Date.now() - 200 * 86_400_000).toISOString().slice(0, 10));
  });

  return { planner, cache, catalogue, proactive, challenges };
}
