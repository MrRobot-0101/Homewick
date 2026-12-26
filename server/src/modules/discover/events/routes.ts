import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type {
  CalendarEvent,
  CalendarLayerEvent,
  DiscoverAreaInfo,
  DiscoverFeedLink,
  DiscoverFeedLinksView,
  DiscoverFeedsInfo,
  DiscoverMemberPrefs,
  DiscoverPrefs,
  LocalEvent,
  LocalEventCategory,
  LocalEventPage,
} from '@homewick/shared';
import { addDays, badRequest, forbidden, httpError, isIsoDate, keyedQueue, notFound, nowIso, originOf, parse } from '../../../core/util.js';
import { entitled } from '../../../core/licensing/index.js';
import { plusRequired } from '../../../core/licensing/service.js';
import { buildFeed, type FeedItem } from '../feeds/ics.js';
import { FeedTokens } from '../feeds/tokens.js';
import { AREAS, ALL_CATEGORIES, CATEGORY_LABELS } from './model.js';
import { DEMO_AREAS } from '../sources/demo.js';
import type { EventService, Viewer } from './service.js';
import type { EventRow, LinkRow } from './store.js';

/**
 * Local events: the list and filters, saved/hidden, "Add to calendar", household and personal settings,
 * the calendar layer, and the ICS feeds under /ical/discover/<token>/… (see `feeds/ics.ts`).
 */

const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const bool = z.preprocess((v) => (v === '1' || v === 'true' ? true : v === '0' || v === 'false' ? false : blank(v)), z.boolean().optional());
const numQ = (max: number) => z.preprocess(blank, z.coerce.number().min(0).max(max).optional());
const dateQ = z.preprocess(blank, z.string().refine(isIsoDate, 'expected a date (YYYY-MM-DD)').optional());
const category = z.enum(ALL_CATEGORIES as [LocalEventCategory, ...LocalEventCategory[]]);

const listQuery = z.object({
  when: z.preprocess(blank, z.enum(['all', 'this-weekend', 'next-weekend', 'this-month']).optional()),
  from: dateQ,
  to: dateQ,
  category: z.preprocess(blank, category.optional()),
  q: z.preprocess(blank, z.string().trim().max(100).optional()),
  free: bool,
  maxDistanceKm: numQ(500),
  budget: numQ(100_000),
  people: z.preprocess(blank, z.coerce.number().int().min(1).max(20).optional()),
  area: z.preprocess(blank, z.string().trim().max(60).optional()),
  saved: bool,
  includeHidden: bool,
  includeCancelled: bool,
  group: bool,
  lead: z.preprocess(blank, z.enum(['earliest', 'nearest']).optional()),
  sessions: z.preprocess(blank, z.enum(['only', 'hide']).optional()),
  limit: z.preprocess(blank, z.coerce.number().int().min(1).max(500).optional()),
});
const idParams = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/, 'Not an event id') });
const markBody = z.object({ on: z.boolean() });
const bulkHideBody = z.object({ ids: z.array(z.string().regex(/^[A-Za-z0-9_-]{6,64}$/)).min(1).max(100), on: z.boolean() }).strict();
const prefsBody = z
  .object({
    home: z.object({ label: z.string().trim().max(80), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).nullable().optional(),
    radiusKm: z.number().min(1).max(300).optional(),
    areas: z.array(z.string().trim().min(1).max(60)).max(40).optional(),
    categories: z.array(category).max(ALL_CATEGORIES.length).optional(),
  })
  .strict();
const memberPrefsBody = z
  .object({
    categories: z.array(category).max(ALL_CATEGORIES.length).optional(),
    areas: z.array(z.string().trim().min(1).max(60)).max(40).optional(),
    radiusKm: z.number().min(1).max(300).nullable().optional(),
    maxPrice: z.number().min(0).max(10_000).nullable().optional(),
    onlyFree: z.boolean().optional(),
    includeSaved: z.boolean().optional(),
  })
  .strict();
const calendarBody = z
  .object({
    categoryId: z.string().min(1).max(64).nullable().optional(),
    memberIds: z.array(z.string().min(1).max(64)).max(50).optional(),
    allDay: z.boolean().optional(),
  })
  .strict();
const layerQuery = z.object({ from: z.string().refine(isIsoDate, 'from: expected a date'), to: z.string().refine(isIsoDate, 'to: expected a date') });

export interface ExtraFeed {
  /** File name without ".ics", e.g. "offers-expiry". Lowercase letters, digits and hyphens. */
  key: string;
  label: string;
  adultOnly?: boolean;
  build(ctx: { timezone: string; origin: string }): string;
}

const viewerOf = (req: FastifyRequest): Viewer => ({ role: req.auth?.role ?? 'display', memberId: req.auth?.memberId ?? null });

function memberOnly(req: FastifyRequest): string {
  const id = req.auth?.memberId;
  if (!id || req.auth?.role === 'display') throw forbidden('Sign in as yourself to do that');
  return id;
}

/** The text a calendar app shows for one event: every field the family asked for. */
type FeedSource = { label: string; url: string; publisher?: { name: string; url: string; licenceUrl: string } };

/** A listing as a source to name: with its publisher where the data is published under CC BY 4.0. */
const feedSource = (l: LinkRow): FeedSource => ({ label: l.label, url: l.data.url, ...(l.data.publisherCredit ? { publisher: l.data.publisherCredit } : {}) });

export function feedDescription(e: EventRow, sources: FeedSource[]): string {
  const lines: string[] = [];
  if (e.statusNote) lines.push(e.statusNote, '');
  if (e.description) lines.push(e.description, '');
  lines.push(`Category: ${e.categories.map((c) => CATEGORY_LABELS[c]).join(', ')}`);
  const where = [e.venue, e.address && e.address !== e.venue ? e.address : ''].filter(Boolean).join(', ');
  if (where) lines.push(`Venue: ${where}`);
  const money = (n: number) => `${({ GBP: '£', EUR: '€', USD: '$' } as Record<string, string>)[e.currency] ?? `${e.currency} `}${n.toFixed(2)}`;
  if (e.free) lines.push('Price: Free');
  else if (e.priceMin !== null) lines.push(`Price: from ${money(e.priceMin)}${e.priceMax !== null && e.priceMax > e.priceMin ? ` to ${money(e.priceMax)}` : ''}`);
  else if (e.priceText) lines.push(`Price: ${e.priceText}`);
  if (e.priceText && e.priceMin !== null) lines.push(`Prices: ${e.priceText}`);
  if (!e.allDay && !e.endUtc) lines.push('Finish time not given by the source.');
  lines.push(`Event page: ${e.url}`);
  if (e.bookingUrl && e.bookingUrl !== e.url) lines.push(`Booking: ${e.bookingUrl}`);
  lines.push(`Source: ${sources.map((s) => `${s.label} (${s.url})`).join('; ')}`);
  for (const p of new Map(sources.flatMap((s) => (s.publisher ? [[s.publisher.name, s.publisher] as const] : []))).values()) {
    lines.push(`Source: ${p.name} (${p.url}), CC BY 4.0 (${p.licenceUrl}), adapted by Homewick`);
  }
  lines.push('Found by Homewick Discover. Check details with the organiser before you go.');
  return lines.join('\n');
}

export function toFeedItem(e: EventRow, sources: FeedSource[]): FeedItem {
  return {
    uid: e.uid,
    title: e.title,
    description: feedDescription(e, sources),
    allDay: e.allDay,
    start: e.allDay ? e.startDate : e.startUtc,
    end: e.allDay ? e.endDate : e.endUtc,
    location: e.address && e.venue && e.address.includes(e.venue) ? e.address : [e.venue, e.address].filter(Boolean).join(', '),
    url: e.url,
    categories: e.categories.map((c) => CATEGORY_LABELS[c]),
    status: e.status,
    sequence: e.sequence,
    created: e.firstSeenAt,
    updated: e.updatedAt,
    geo: e.latitude !== null && e.longitude !== null ? { lat: e.latitude, lon: e.longitude } : null,
  };
}

export function registerEventRoutes(app: FastifyInstance, svc: EventService) {
  const tokens = new FeedTokens(app.db);
  const extraFeeds = new Map<string, ExtraFeed>();

  /* ── Lists ── */

  app.get('/api/discover/local', async (req): Promise<LocalEventPage> => {
    const q = parse(listQuery, req.query);
    // Up to a month asked for by its dates, with no limit, is a calendar month: cutting it would empty its last days.
    const month = q.limit === undefined && !!q.from && !!q.to && q.to <= addDays(q.from, 31);
    return svc.list(q, viewerOf(req), month ? Infinity : undefined);
  });

  app.get('/api/discover/local/:id', async (req): Promise<LocalEvent> => {
    const { id } = parse(idParams, req.params);
    const e = svc.get(id, viewerOf(req));
    if (!e) throw notFound('That event is no longer listed');
    return e;
  });

  for (const mark of ['saved', 'hidden'] as const) {
    app.put(`/api/discover/local/:id/${mark}`, async (req): Promise<LocalEvent> => {
      const memberId = memberOnly(req);
      const { id } = parse(idParams, req.params);
      const { on } = parse(markBody, req.body ?? {});
      if (!svc.get(id, viewerOf(req))) throw notFound('That event is no longer listed');
      svc.store.setMark(id, memberId, mark, on, nowIso());
      app.bus.publish('discover');
      return svc.get(id, viewerOf(req))!;
    });
  }

  // Hide (or show again) every listing of a grouped card in one request, so a lost connection cannot leave it half hidden.
  // Every id must be a listing this person may see; if one is not, nothing changes.
  app.put('/api/discover/local/hidden', async (req): Promise<{ ids: string[]; on: boolean }> => {
    const memberId = memberOnly(req);
    const { ids, on } = parse(bulkHideBody, req.body ?? {});
    const unique = [...new Set(ids)];
    const viewer = viewerOf(req);
    for (const id of unique) if (!svc.get(id, viewer)) throw notFound('One of those events is no longer listed');
    const at = nowIso();
    app.db.transaction(() => {
      for (const id of unique) svc.store.setMark(id, memberId, 'hidden', on, at);
    })();
    app.bus.publish('discover');
    return { ids: unique, on };
  });

  /* ── Add to the household calendar (always an explicit action) ── */

  // Two adds at once take turns, so the second sees the first one's entry rather than making another.
  const oneAtATime = keyedQueue();
  app.post('/api/discover/local/:id/calendar', (req) => oneAtATime((req.params as { id: string }).id, () => addToCalendar(req)));

  async function addToCalendar(req: FastifyRequest): Promise<LocalEvent> {
    const memberId = memberOnly(req);
    const { id } = parse(idParams, req.params);
    const input = parse(calendarBody, req.body ?? {});
    // Only an event this person may see: a child cannot add an adults-only listing.
    const e = svc.get(id, viewerOf(req)) ? svc.visibleGet(id) : null;
    if (!e) throw notFound('That event is no longer listed');
    if (e.status === 'cancelled') throw badRequest('That event has been cancelled');
    if (!app.services.calendar) throw httpError(503, 'calendar_unavailable', 'The calendar is not available right now');
    const existing = svc.liveCalendarLinks().get(id);
    if (existing) throw httpError(409, 'already_added', 'That event is already on the calendar');
    const sources = svc.visibleLinks(id).map(feedSource);
    const allDay = input.allDay ?? e.allDay;
    const timedEnd = e.endUtc ?? new Date(Date.parse(e.startUtc) + 3_600_000).toISOString();
    const payload = {
      title: e.title,
      allDay,
      start: allDay ? e.startDate : e.startUtc,
      end: allDay ? e.endDate : timedEnd,
      description: feedDescription(e, [...new Map(sources.map((s) => [s.label, s])).values()]).slice(0, 5000),
      location: [e.venue, e.address].filter(Boolean).join(', ').slice(0, 300),
      memberIds: input.memberIds ?? [memberId],
      ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
    };
    const res = await app.inject({ method: 'POST', url: '/api/events', headers: { cookie: req.headers.cookie ?? '' }, payload });
    let body: unknown = null;
    try {
      body = res.json();
    } catch {
      body = null;
    }
    if (res.statusCode !== 200) {
      const b = (body ?? {}) as { error?: string; message?: string };
      throw httpError(res.statusCode, b.error ?? 'calendar_refused', b.message ?? 'The calendar would not take it');
    }
    svc.store.addCalendarLink(id, (body as CalendarEvent).id, memberId, nowIso());
    app.services.activity?.record({
      module: 'discover',
      action: 'created',
      recordType: 'discover.event',
      recordId: id,
      summary: `Added “${e.title}” from Discover to the calendar`,
      url: `/discover/event/${id}`,
      actor: req,
    });
    app.bus.publish('discover');
    return svc.get(id, viewerOf(req))!;
  }

  app.services.calendar?.onEventDeleted((calendarEventId) => {
    svc.store.removeCalendarLink(calendarEventId);
    app.bus.publish('discover');
  });

  /* ── Settings ── */

  app.get('/api/discover/prefs', async (req): Promise<DiscoverPrefs> => {
    const p = svc.prefs();
    // Wall displays never get the home location.
    return req.auth?.role === 'display' ? { ...p, home: { ...p.home, label: '', latitude: null, longitude: null } } : p;
  });

  app.put('/api/discover/prefs', { config: { adult: true } }, async (req): Promise<DiscoverPrefs> => {
    const p = svc.savePrefs(parse(prefsBody, req.body ?? {}));
    app.bus.publish('discover');
    return p;
  });

  app.get('/api/discover/prefs/me', async (req): Promise<DiscoverMemberPrefs> => svc.memberPrefs(memberOnly(req)));

  app.put('/api/discover/prefs/me', async (req): Promise<DiscoverMemberPrefs> => {
    const memberId = memberOnly(req);
    const p = svc.saveMemberPrefs(memberId, parse(memberPrefsBody, req.body ?? {}));
    app.bus.publish('discover');
    return p;
  });

  const localFeedName = 'Local Events';

  app.get('/api/discover/areas', async (): Promise<{ areas: DiscoverAreaInfo[]; categories: { id: LocalEventCategory; label: string }[] }> => ({
    areas: app.config.demo ? DEMO_AREAS : AREAS,
    categories: ALL_CATEGORIES.map((id) => ({ id, label: CATEGORY_LABELS[id] })),
  }));

  app.get('/api/discover/layer', async (req): Promise<CalendarLayerEvent[]> => {
    const q = parse(layerQuery, req.query);
    if (q.to < q.from) throw badRequest('"to" must not be before "from"');
    return svc.layer(q.from, q.to > addDays(q.from, 400) ? addDays(q.from, 400) : q.to, viewerOf(req));
  });

  /* ── Feeds ── */

  const feedUrl = (req: FastifyRequest, token: string, file: string) => `${originOf(req)}/ical/discover/${token}/${file}.ics`;

  // Every feed address is a lasting key that works without signing in, so only admins see, copy, replace or switch
  // them off (and with their PIN for changes). Switching off, and replacing a link that is live, work on every plan:
  // a leaked link must always be revocable. Making a new link is part of Discover's listings (Plus).
  const canCreate = () => entitled(app, 'discover.localIntegrations');
  const pinOf = (req: FastifyRequest) => parse(z.object({ parentPin: z.string().max(12).optional() }), req.body ?? {}).parentPin;
  const feedEvent = (req: FastifyRequest, action: string, summary: string) => {
    try {
      app.services.activity?.record({ module: 'auth', url: null, adminOnly: true, action, recordType: 'discover-feed', recordId: null, summary, actor: { memberId: req.auth?.memberId ?? null, viaDisplay: false } });
    } catch (err) {
      app.log.warn({ err }, 'could not write to the activity log');
    }
  };

  const householdLinks = (req: FastifyRequest, t: string) => [
    { key: 'local-events', label: localFeedName, url: feedUrl(req, t, 'local-events') },
    ...ALL_CATEGORIES.map((c) => ({ key: c, label: CATEGORY_LABELS[c], url: feedUrl(req, t, c) })),
    ...[...extraFeeds.values()].map((f) => ({ key: f.key, label: f.label, url: feedUrl(req, t, f.key) })),
  ];

  function feedsInfo(req: FastifyRequest): DiscoverFeedsInfo {
    const memberId = memberOnly(req);
    const personal = tokens.member(memberId);
    const household: DiscoverFeedLink[] = [];
    const categories: DiscoverFeedLink[] = [];
    const extra: DiscoverFeedLink[] = [];
    // Reading never makes a link: a new one takes the admin's PIN (the rotate route).
    const live = tokens.liveHousehold();
    if (live) {
      const t = live.token;
      household.push({ key: 'local-events', label: localFeedName, url: feedUrl(req, t, 'local-events') });
      for (const c of ALL_CATEGORIES) categories.push({ key: c, label: CATEGORY_LABELS[c], url: feedUrl(req, t, c) });
      for (const f of extraFeeds.values()) extra.push({ key: f.key, label: f.label, url: feedUrl(req, t, f.key) });
    }
    return {
      household,
      categories,
      personal: personal ? { key: 'me', label: 'My Discover events', url: feedUrl(req, personal.token, 'me') } : null,
      personalCreatedAt: personal?.createdAt ?? null,
      extra,
      ...(!live && { householdOff: true }),
    };
  }

  app.get('/api/discover/feeds', { config: { admin: true } }, async (req): Promise<DiscoverFeedsInfo> => feedsInfo(req));

  // Settings → Private calendar links: what exists, on every plan, without making anything.
  app.get('/api/discover/feeds/links', { config: { admin: true, whileOff: true } }, async (req): Promise<DiscoverFeedLinksView> => {
    const me = memberOnly(req);
    const live = tokens.liveHousehold();
    const names = new Map(app.listMembers().map((m) => [m.id, m.name]));
    return {
      canCreate: canCreate(),
      household: { on: !!live, createdAt: live?.createdAt ?? null, links: live ? householdLinks(req, live.token) : [] },
      personal: tokens
        .liveMembers()
        .filter((r) => r.memberId && names.has(r.memberId))
        .map((r) => ({ memberId: r.memberId!, name: names.get(r.memberId!)!, createdAt: r.createdAt, mine: r.memberId === me, url: r.memberId === me ? feedUrl(req, r.token, 'me') : null })),
    };
  });

  /** Create (or replace: the old address stops working) the admin's own personalised feed. */
  app.post('/api/discover/feeds/personal', { config: { admin: true } }, async (req): Promise<DiscoverFeedsInfo> => {
    const memberId = memberOnly(req);
    const parent = app.homewickAuth.confirmParent(req, pinOf(req));
    const had = !!tokens.member(memberId);
    if (!had && !canCreate()) throw plusRequired('discover.localIntegrations', false);
    tokens.rotate('member', memberId, true);
    feedEvent(req, had ? 'discover-feed-rotated' : 'discover-feed-created', `${parent.name} ${had ? 'replaced' : 'made'} their personal Discover calendar link`);
    return feedsInfo(req);
  });

  app.delete('/api/discover/feeds/personal', { config: { admin: true, whileOff: true } }, async (req): Promise<DiscoverFeedsInfo> => {
    const memberId = memberOnly(req);
    const parent = app.homewickAuth.confirmParent(req, pinOf(req));
    tokens.rotate('member', memberId, false);
    feedEvent(req, 'discover-feed-revoked', `${parent.name} switched off their personal Discover calendar link`);
    return feedsInfo(req);
  });

  // Someone else's personal link (made before links were admin-only, or by another admin): an admin can switch it off.
  app.delete<{ Params: { memberId: string } }>('/api/discover/feeds/personal/:memberId', { config: { admin: true, whileOff: true } }, async (req): Promise<{ ok: true }> => {
    const parent = app.homewickAuth.confirmParent(req, pinOf(req));
    const who = app.listMembers().find((m) => m.id === req.params.memberId);
    if (!who) throw notFound('No such family member');
    tokens.rotate('member', who.id, false);
    feedEvent(req, 'discover-feed-revoked', `${parent.name} switched off ${who.name}'s personal Discover calendar link`);
    return { ok: true };
  });

  // New household addresses (the old ones stop working at once), or turning them back on: an admin, with their PIN.
  app.post('/api/discover/feeds/household/rotate', { config: { admin: true } }, async (req): Promise<DiscoverFeedsInfo> => {
    const parent = app.homewickAuth.confirmParent(req, pinOf(req));
    if (!tokens.liveHousehold() && !canCreate()) throw plusRequired('discover.localIntegrations', false);
    tokens.rotate('household', null, true);
    feedEvent(req, 'discover-feed-rotated', `${parent.name} made new household Discover calendar links; the old ones stopped working`);
    app.bus.publish('discover');
    return feedsInfo(req);
  });

  // Turn the household addresses off until an admin makes new ones (personal links are not affected).
  app.delete('/api/discover/feeds/household', { config: { admin: true, whileOff: true } }, async (req): Promise<DiscoverFeedsInfo> => {
    const parent = app.homewickAuth.confirmParent(req, pinOf(req));
    tokens.rotate('household', null, false);
    feedEvent(req, 'discover-feed-revoked', `${parent.name} switched the household Discover calendar links off`);
    app.bus.publish('discover');
    return feedsInfo(req);
  });

  // The household addresses are replaced when someone stops being an admin (unless switched off). A removed person's
  // own link goes with them (discover_feed_tokens); someone who stays but is no longer an admin has theirs switched off.
  const replaceHouseholdLinks = (name: string) => {
    if (!tokens.liveHousehold()) return;
    tokens.rotate('household', null, true);
    const summary = `The household Discover calendar links were changed because ${name} is no longer an admin; the old ones stopped working`;
    try {
      app.services.activity?.record({ module: 'auth', url: null, adminOnly: true, action: 'discover-feed-rotated', recordType: 'discover-feed', recordId: null, summary, actor: { memberId: null, viaDisplay: false } });
    } catch (err) {
      app.log.warn({ err }, 'could not write to the activity log');
    }
    const admins = app.listMembers().filter((m) => m.role === 'admin').map((m) => m.id);
    void app.services.notify
      ?.send({ kind: 'security', title: 'Discover calendar links changed', body: 'Calendar apps using the old links have stopped updating. Add the new ones from Settings → Private calendar links.', url: '/settings/feed-links', memberIds: admins })
      .catch((err: unknown) => app.log.warn({ err }, 'could not send the calendar links notification'));
    app.bus.publish('discover');
  };
  // Their role can only be read before the row goes; the links are replaced once they have gone.
  const leavingAdmins = new Map<string, string>();
  app.services.members?.beforeRemoved?.((memberId) => {
    const member = app.getMember(memberId);
    if (member.role === 'admin') leavingAdmins.set(memberId, member.name);
  });
  app.services.members?.onRemoved((memberId) => {
    const name = leavingAdmins.get(memberId);
    leavingAdmins.delete(memberId);
    if (name !== undefined) replaceHouseholdLinks(name);
  });
  app.services.members?.onRoleChanged?.((memberId, { from }) => {
    if (from !== 'admin') return;
    tokens.rotate('member', memberId, false);
    replaceHouseholdLinks(app.getMember(memberId).name);
  });

  const sendIcs = (reply: import('fastify').FastifyReply, body: string, file: string) =>
    reply
      .header('content-type', 'text/calendar; charset=utf-8')
      .header('content-disposition', `inline; filename="${file}.ics"`)
      .header('cache-control', 'private, max-age=900')
      .send(body);

  // Public by design (calendar apps cannot sign in); the long random token in the path is the secret.
  app.get<{ Params: { token: string; file: string } }>('/ical/discover/:token/:file', { config: { public: true } }, async (req, reply) => {
    const m = /^([a-z0-9-]{1,40})\.ics$/.exec(req.params.file);
    const tok = tokens.verify(req.params.token);
    // With Discover switched off its addresses answer nothing; they work again when it is switched back on.
    if (!m || !tok || !app.moduleEnabled('discover')) throw notFound('Not found');
    const key = m[1];
    const tz = svc.tz();
    const from = addDays(svc.today(), -7);
    const to = addDays(svc.today(), 400);
    const links = (e: EventRow) => [...new Map(svc.store.links(e.id).filter((l) => app.providers.sourceAllowsFeeds(l.sourceId)).map((l) => [l.sourceId, feedSource(l)])).values()];
    const items = (rows: EventRow[]) => rows.slice(0, 3000).map((e) => toFeedItem(e, links(e)));
    if (tok.kind === 'member') {
      if (key !== 'me' || !tok.memberId) throw notFound('Not found');
      let member;
      try {
        member = app.getMember(tok.memberId);
      } catch {
        throw notFound('Not found');
      }
      const rows = svc.forMember(tok.memberId, from, to).filter((e) => member.role !== 'child' || ((!e.dateNight || e.categories.includes('family')) && !((svc.ageMinOf(e.id) ?? 0) >= 18)));
      return sendIcs(reply, buildFeed({ name: `Discover: ${member.name}`, description: `Local events chosen for ${member.name} by Homewick Discover`, timezone: tz, items: items(rows) }), 'me');
    }
    if (key === 'local-events') {
      return sendIcs(
        reply,
        buildFeed({ name: localFeedName, description: 'Upcoming local events found by Homewick Discover (official listings, not the family calendar)', timezone: tz, items: items(svc.forHousehold(from, to)) }),
        key,
      );
    }
    if ((ALL_CATEGORIES as string[]).includes(key)) {
      const c = key as LocalEventCategory;
      return sendIcs(reply, buildFeed({ name: `Local Events: ${CATEGORY_LABELS[c]}`, description: `${CATEGORY_LABELS[c]} found by Homewick Discover`, timezone: tz, items: items(svc.forHousehold(from, to, c)) }), key);
    }
    const extra = extraFeeds.get(key);
    if (extra) return sendIcs(reply, extra.build({ timezone: tz, origin: originOf(req) }), key);
    throw notFound('Not found');
  });

  return {
    tokens,
    /** For the offers area: add a household-token feed at /ical/discover/<token>/<key>.ics (listed in `extra`). */
    registerFeed(feed: ExtraFeed) {
      if (!/^[a-z0-9-]{1,40}$/.test(feed.key) || feed.key === 'local-events' || feed.key === 'me' || (ALL_CATEGORIES as string[]).includes(feed.key)) {
        throw new Error(`Feed key "${feed.key}" is not allowed`);
      }
      extraFeeds.set(feed.key, feed);
    },
  };
}
