import type { FastifyInstance } from 'fastify';
import type {
  CalendarLayerEvent,
  DiscoverMemberPrefs,
  DiscoverPrefs,
  DiscoverPrefsInput,
  LocalEvent,
  LocalEventCategory,
  LocalEventPage,
  LocalEventQuery,
  SessionRole,
} from '@homewick/shared';
import { addDays, localDate, localTime, weekday, zonedToUtc } from '../../../core/util.js';
import { CATALOGUE_SOURCE_PREFIX, isCatalogueSource } from '../../../core/providers/service.js';
import type { HomeContext } from '../sources/runner.js';
import { ALL_CATEGORIES, CATEGORY_LABELS, coarsePoint, distanceFrom, inAreas } from './model.js';
import { eventFromVisibleLinks } from './ingest.js';
import { EventStore, type EventRow, type LinkRow } from './store.js';
import { groupShowings } from './group.js';
import { venuePostcodes, type PostcodeReader } from './postcodes.js';

export interface Viewer {
  role: SessionRole;
  memberId: string | null;
}

export const DEFAULT_RADIUS_KM = 40;
const MAX_LIST = 500;

/**
 * Categories added after households could save a category list (0.9.2: cinema, workshops). A list saved before then
 * never mentions them, so they count as chosen until the list is saved again (with `categoriesV`).
 */
const CATEGORIES_V = 2;
const NEW_IN_V2: LocalEventCategory[] = ['cinema', 'workshops'];
function savedCategories(stored: unknown, version: unknown): LocalEventCategory[] | null {
  if (!Array.isArray(stored)) return null;
  const list = (stored as LocalEventCategory[]).filter((c) => ALL_CATEGORIES.includes(c));
  return version === CATEGORIES_V ? list : ALL_CATEGORIES.filter((c) => list.includes(c) || NEW_IN_V2.includes(c));
}

/** Providers whose terms ask for a visible credit where their listings appear (see web ProviderCredits). */
const CREDITED = new Set(['datathistle']);

/** Is this person a child, and is the event for adults only (the source says 18 or over)? */
const adultsOnly = (ageMin: number | null | undefined): boolean => typeof ageMin === 'number' && ageMin >= 18;

export const DEFAULT_MEMBER_PREFS: DiscoverMemberPrefs = {
  categories: [...ALL_CATEGORIES],
  areas: [],
  radiusKm: null,
  maxPrice: null,
  onlyFree: false,
  includeSaved: true,
};

/** Household-local weekend/month windows. Weekends are Saturday and Sunday. */
export function whenRange(when: LocalEventQuery['when'], today: string): { from: string; to: string } | null {
  const wd = weekday(today); // 0 = Sunday … 6 = Saturday
  if (when === 'this-weekend') {
    if (wd === 6) return { from: today, to: addDays(today, 1) };
    if (wd === 0) return { from: today, to: today };
    const sat = addDays(today, 6 - wd);
    return { from: sat, to: addDays(sat, 1) };
  }
  if (when === 'next-weekend') {
    const sat = wd === 6 ? addDays(today, 7) : wd === 0 ? addDays(today, 6) : addDays(today, 6 - wd + 7);
    return { from: sat, to: addDays(sat, 1) };
  }
  if (when === 'this-month') {
    const [y, m] = today.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: today, to: `${today.slice(0, 8)}${String(last).padStart(2, '0')}` };
  }
  return null;
}

export function createEventService(app: FastifyInstance) {
  const store = new EventStore(app.db);
  const postcodes = venuePostcodes(app);
  const tz = () => app.settings.get().timezone || 'Europe/London';
  const today = () => localDate(tz());

  /* ── What may be shown (core/providers) ──
   * Stored listings from a provider that is not active here (withdrawn, unlicensed, switched off) are hidden,
   * never deleted: they come back if the provider does. A mixed event is shown as built from the visible listings
   * only. Households' marks and calendar entries are kept whatever happens. */

  const visibleLinks = (eventId: string): LinkRow[] => store.links(eventId).filter((l) => app.providers.sourceVisible(l.sourceId));

  /** `feed`: for the calendar feeds, which leave the server, only listings whose provider allows that. */
  function visible(e: EventRow | null, feed = false): EventRow | null {
    if (!e) return null;
    const all = store.links(e.id);
    return eventFromVisibleLinks(e, all, all.filter((l) => (feed ? app.providers.sourceAllowsFeeds(l.sourceId) : app.providers.sourceVisible(l.sourceId))));
  }

  /** Stored events in the window, as they may be shown here (or, with `feed`, put in a calendar feed). */
  function visibleBetween(from: string, to: string, feed = false): EventRow[] {
    const out: EventRow[] = [];
    for (const raw of store.between(from, to)) {
      const e = visible(raw, feed);
      if (e && e.endDate >= from && e.startDate <= to) out.push(e);
    }
    return out;
  }

  /** The youngest age any shown listing gives (the strictest wins). */
  function ageMinOf(eventId: string): number | null {
    const ages = visibleLinks(eventId).map((l) => l.data.ageMin).filter((n): n is number => typeof n === 'number');
    return ages.length ? Math.max(...ages) : null;
  }

  /** Children are not shown events their listing says are for adults only. */
  const childMaySee = (eventId: string, role: SessionRole | undefined): boolean => role !== 'child' || !adultsOnly(ageMinOf(eventId));

  /** A class or session: every listing shown for it is one. One also listed as an event elsewhere is an event. */
  function isSession(eventId: string): boolean {
    const links = visibleLinks(eventId);
    return links.length > 0 && links.every((l) => l.data.session);
  }

  /** Upcoming events with a shown listing from the regional catalogue, and the providers among them that ask for a credit. */
  function catalogueSummary(): { events: number; credits: string[] } {
    const t = today();
    const events = new Set<string>();
    const credits = new Set<string>();
    const place = postcodes.reader();
    for (const sid of store.sourceIdsWithPrefix(CATALOGUE_SOURCE_PREFIX)) {
      if (!app.providers.sourceVisible(sid)) continue;
      for (const l of store.linksForSource(sid)) {
        // Classes and sessions are counted on their own chip, and carry their own credit on each card.
        if (l.data.endDate < t || l.data.session) continue;
        events.add(l.eventId);
        const provider = sid.slice(CATALOGUE_SOURCE_PREFIX.length);
        if (CREDITED.has(provider)) credits.add(provider);
        // Distances worked out from venue postcodes carry that data's credit too.
        const placed = l.data.latitude === null ? place(l.data.postcode) : null;
        if (placed) credits.add(placed.provider);
      }
    }
    return { events: events.size, credits: [...credits] };
  }

  const visibleGet = (id: string): EventRow | null => visible(store.get(id));

  /** May this event's content go to an AI model (or, with `spoken`, be read aloud)? Every listing it is built from must allow it. */
  function aiAllowed(eventId: string, spoken = false): boolean {
    const links = visibleLinks(eventId);
    return links.length > 0 && links.every((l) => (spoken ? app.providers.sourceAllowsSpoken(l.sourceId) : app.providers.sourceAllowsAi(l.sourceId)));
  }

  /* ── Prefs ── */

  function prefs(): DiscoverPrefs {
    const s = app.settings.get();
    const stored = store.prefs<Partial<DiscoverPrefs> & { customHome?: { label: string; latitude: number; longitude: number } | null }>('household') ?? {};
    const custom = stored.customHome ?? null;
    const householdHome = typeof s.latitude === 'number' && typeof s.longitude === 'number';
    return {
      home: custom
        ? { ...custom, fromHousehold: false }
        : { label: s.locationName || '', latitude: householdHome ? s.latitude : null, longitude: householdHome ? s.longitude : null, fromHousehold: true },
      radiusKm: typeof stored.radiusKm === 'number' ? stored.radiusKm : s.searchRadiusKm || DEFAULT_RADIUS_KM,
      areas: Array.isArray(stored.areas) ? stored.areas : [],
      categories: savedCategories(stored.categories, (stored as { categoriesV?: number }).categoriesV) ?? [...ALL_CATEGORIES],
    };
  }

  function savePrefs(input: DiscoverPrefsInput): DiscoverPrefs {
    const stored = store.prefs<Record<string, unknown>>('household') ?? {};
    const next: Record<string, unknown> = { ...stored };
    if (input.home !== undefined) next.customHome = input.home;
    if (input.radiusKm !== undefined) next.radiusKm = input.radiusKm;
    if (input.areas !== undefined) next.areas = [...new Set(input.areas.map((a) => a.trim()).filter(Boolean))];
    if (input.categories !== undefined) {
      next.categories = ALL_CATEGORIES.filter((c) => input.categories!.includes(c));
      next.categoriesV = CATEGORIES_V;
    }
    store.savePrefs('household', next);
    return prefs();
  }

  function memberPrefs(memberId: string): DiscoverMemberPrefs {
    const stored = store.prefs<Partial<DiscoverMemberPrefs> & { categoriesV?: number }>(`member:${memberId}`) ?? {};
    const { categoriesV, ...rest } = stored;
    return { ...DEFAULT_MEMBER_PREFS, ...rest, categories: savedCategories(rest.categories, categoriesV) ?? [...DEFAULT_MEMBER_PREFS.categories] };
  }

  function saveMemberPrefs(memberId: string, input: Partial<DiscoverMemberPrefs>): DiscoverMemberPrefs {
    const next = { ...memberPrefs(memberId), ...input };
    next.categories = ALL_CATEGORIES.filter((c) => next.categories.includes(c));
    store.savePrefs(`member:${memberId}`, { ...next, categoriesV: CATEGORIES_V });
    return next;
  }

  function homeContext(): HomeContext {
    const p = prefs();
    return {
      home: p.home.latitude !== null && p.home.longitude !== null ? { latitude: p.home.latitude, longitude: p.home.longitude, label: p.home.label } : null,
      radiusKm: p.radiusKm,
      areas: p.areas,
    };
  }

  /* ── Shaping ── */

  /** The home that distances are measured from, for this viewer. */
  const homeFor = (viewer: Viewer): HomeContext['home'] => (viewer.role === 'display' ? coarsePoint(homeContext().home) : homeContext().home);

  function toLocal(e: EventRow, marks: Set<string> | undefined, calendarId: string | null, home: HomeContext['home'], place: PostcodeReader = postcodes.reader()): LocalEvent {
    const shown = visibleLinks(e.id);
    const links = shown.filter((l) => l.missingRuns < 2);
    const all = links.length ? links : shown;
    const d = distanceFrom(home, e, place(e.postcode));
    return {
      id: e.id,
      uid: e.uid,
      title: e.title,
      description: e.description,
      allDay: e.allDay,
      start: e.startUtc,
      end: e.endUtc,
      startDate: e.startDate,
      endDate: e.endDate,
      startTime: e.startTime,
      endTime: e.endTime,
      venue: e.venue,
      address: e.address,
      town: e.town,
      postcode: e.postcode,
      latitude: e.latitude,
      longitude: e.longitude,
      distanceKm: d.km,
      distanceApprox: d.approx,
      categories: e.categories,
      free: e.free,
      dateNight: e.dateNight,
      priceMin: e.priceMin,
      priceMax: e.priceMax,
      currency: e.currency,
      priceText: e.priceText,
      url: e.url,
      bookingUrl: e.bookingUrl,
      imageUrl: e.imageUrl,
      status: e.status,
      statusNote: e.statusNote,
      sources: [...new Map(all.map((l) => [l.sourceId, { sourceId: l.sourceId, label: l.label, url: l.data.url }])).values()],
      ageMin: ((ages) => (ages.length ? Math.max(...ages) : null))(shown.map((l) => l.data.ageMin).filter((n): n is number => typeof n === 'number')),
      credits: [...new Set(shown.filter((l) => isCatalogueSource(l.sourceId)).map((l) => l.sourceId.slice(CATALOGUE_SOURCE_PREFIX.length)).filter((p) => CREDITED.has(p)))],
      ...(all.length && all.every((l) => l.data.session) ? { session: true, times: all[0]!.data.times } : {}),
      ...((c) => (c.length ? { publisherCredits: c } : {}))([...new Map(shown.flatMap((l) => (l.data.publisherCredit ? [[l.data.publisherCredit.name, l.data.publisherCredit] as const] : []))).values()]),
      firstSeenAt: e.firstSeenAt,
      updatedAt: e.updatedAt,
      sequence: e.sequence,
      saved: marks?.has('saved') ?? false,
      hidden: marks?.has('hidden') ?? false,
      calendarEventId: calendarId,
    };
  }

  function liveCalendarLinks(): Map<string, string> {
    const links = store.calendarLinks();
    const exists = app.services.calendar?.eventExists;
    if (!exists) return links;
    for (const [eventId, calId] of links) {
      if (!exists(calId)) {
        store.removeCalendarLink(calId);
        links.delete(eventId);
      }
    }
    return links;
  }

  /**
   * Has the family picked a distance? Discover's own choice, or a household radius other than the one it starts with.
   */
  function radiusChosen(): boolean {
    const own = store.prefs<{ radiusKm?: unknown }>('household')?.radiusKm;
    const household = app.settings.get().searchRadiusKm;
    return typeof own === 'number' || (!!household && household !== DEFAULT_RADIUS_KM);
  }

  /**
   * Household filters (area/radius/categories) applied to a stored event. A distance worked out from a postcode only
   * leaves a listing out when somebody picked the distance (`chosen`): otherwise it is shown, with that distance.
   */
  function inScope(e: EventRow, home: HomeContext['home'], radiusKm: number, areas: string[], categories: LocalEventCategory[], place: PostcodeReader, chosen: boolean): boolean {
    if (!e.categories.some((c) => categories.includes(c))) return false;
    if (areas.length && !inAreas(areas, e.town, e.address, e.venue)) return false;
    if (home) {
      const placed = e.latitude === null || e.longitude === null ? place(e.postcode) : null;
      const d = distanceFrom(home, e, placed);
      if (d.km !== null && d.km > radiusKm && (chosen || !placed)) return false;
    }
    return true;
  }

  /**
   * A session listing without the times that have passed today: null when none is left, so that a later day leads
   * instead.
   */
  function stillToCome(e: LocalEvent, today: string, now: string): LocalEvent | null {
    if (e.startDate !== today) return e;
    const times = e.times ?? (e.startTime ? [e.startTime] : []);
    const left = times.filter((time) => time >= now);
    if (left.length === times.length) return e;
    if (!left.length) return null;
    return { ...e, times: left, startTime: left[0]!, start: zonedToUtc(tz(), today, left[0]!).toISOString() };
  }

  /** `max` is the most events returned; the calendar asks for every one in its range. */
  function list(q: LocalEventQuery, viewer: Viewer, max = MAX_LIST): LocalEventPage {
    const t = today();
    const range = q.when && q.when !== 'all' ? whenRange(q.when, t) : null;
    let from = range?.from ?? q.from ?? t;
    if (from < t) from = t;
    const to = range?.to ?? q.to ?? addDays(t, 366);
    const p = prefs();
    const home = homeFor(viewer);
    const marks = store.marks(viewer.memberId);
    const cal = liveCalendarLinks();
    const words = (q.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const out: LocalEvent[] = [];
    const place = postcodes.reader();
    const chosen = q.maxDistanceKm !== undefined || radiusChosen();
    const now = localTime(tz());
    for (const e of visibleBetween(from, to)) {
      const m = marks.get(e.id);
      if (q.saved && !m?.has('saved')) continue;
      if (!q.includeHidden && m?.has('hidden') && !q.saved) continue;
      if (!q.includeCancelled && e.status === 'cancelled' && !m?.has('saved')) continue;
      if (viewer.role === 'child' && e.dateNight && !e.categories.includes('family')) continue;
      if (!childMaySee(e.id, viewer.role)) continue;
      if (!q.saved && !inScope(e, home, q.maxDistanceKm ?? p.radiusKm, q.area ? [q.area] : p.areas, p.categories, place, chosen)) continue;
      if (q.category && !e.categories.includes(q.category)) continue;
      // A class for adults only is not a family one, whatever its title says.
      if (q.category === 'family' && isSession(e.id) && adultsOnly(ageMinOf(e.id))) continue;
      if (q.free && !e.free) continue;
      if (words.length) {
        const hay = `${e.title} ${e.venue} ${e.town} ${e.description} ${e.categories.map((c) => CATEGORY_LABELS[c]).join(' ')}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) continue;
      }
      if (q.budget !== undefined) {
        const people = Math.max(1, q.people ?? 2);
        if (!e.free && (e.priceMin === null || e.currency !== 'GBP' || Math.round(e.priceMin * 100) * people / 100 > q.budget)) continue;
      }
      const local = toLocal(e, m, cal.get(e.id) ?? null, home, place);
      // The saved list stays as it was saved.
      const shownNow = local.session && !q.saved ? stillToCome(local, t, now) : local;
      if (shownNow) out.push(shownNow);
    }
    if (q.maxDistanceKm !== undefined) {
      // An explicit distance filter needs a known distance.
      for (let i = out.length - 1; i >= 0; i--) if (out[i].distanceKm === null) out.splice(i, 1);
    }
    out.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
    const sessions = out.filter((e) => e.session).length;
    // Classes and sessions would bury the events: they are listed when asked for. A saved one is in the saved list.
    const wanted = q.saved ? out : out.filter((e) => (q.sessions === 'only') === !!e.session);
    // Saved lists stay one row per listing: each was saved on its own.
    const shown = q.group && !q.saved ? groupShowings(wanted, q.lead ?? 'nearest') : wanted;
    const limit = Math.min(max, q.limit ?? max);
    return { events: shown.slice(0, limit), total: shown.length, from, to, sessions };
  }

  function get(id: string, viewer: Viewer): LocalEvent | null {
    const e = visibleGet(id);
    if (!e) return null;
    if (viewer.role === 'child' && e.dateNight && !e.categories.includes('family')) return null;
    if (!childMaySee(e.id, viewer.role)) return null;
    return toLocal(e, store.marks(viewer.memberId).get(id), liveCalendarLinks().get(id) ?? null, homeFor(viewer));
  }

  /** Events for a member's personalised feed (their choices, their hidden ones left out, saved ones kept). */
  function forMember(memberId: string, from: string, to: string): EventRow[] {
    const mp = memberPrefs(memberId);
    const p = prefs();
    const home = homeContext().home;
    const marks = store.marks(memberId);
    const place = postcodes.reader();
    const chosen = mp.radiusKm !== null || radiusChosen();
    // Calendar feeds leave the server: only listings whose provider allows that.
    return visibleBetween(from, to, true).filter((e) => {
      const m = marks.get(e.id);
      if (m?.has('hidden')) return false;
      if (mp.includeSaved && m?.has('saved')) return true;
      if (isSession(e.id)) return false;
      if (!inScope(e, home, mp.radiusKm ?? p.radiusKm, mp.areas.length ? mp.areas : p.areas, mp.categories, place, chosen)) return false;
      if (mp.onlyFree && !e.free) return false;
      // The limit is in pounds: a price in another currency counts as not known.
      if (mp.maxPrice !== null && !e.free && (e.priceMin === null || e.currency !== 'GBP' || e.priceMin > mp.maxPrice)) return false;
      return true;
    });
  }

  /** Household feed / category feed contents. */
  function forHousehold(from: string, to: string, category?: LocalEventCategory): EventRow[] {
    const p = prefs();
    const home = homeContext().home;
    const place = postcodes.reader();
    const chosen = radiusChosen();
    return visibleBetween(from, to, true).filter((e) => !isSession(e.id) && inScope(e, home, p.radiusKm, p.areas, category ? [category] : p.categories, place, chosen) && (!category || e.categories.includes(category)));
  }

  function layer(from: string, to: string, viewer: Viewer): CalendarLayerEvent[] {
    return list({ from, to, includeCancelled: true }, viewer, Infinity).events.map((e) => ({
      id: e.id,
      title: e.title,
      start: e.start,
      end: e.end,
      startDate: e.startDate,
      endDate: e.endDate,
      allDay: e.allDay,
      status: e.status,
      town: e.town,
      url: e.url,
    }));
  }

  return { store, postcodes, visibleGet, visibleLinks, visibleBetween, aiAllowed, ageMinOf, catalogueSummary, prefs, savePrefs, memberPrefs, saveMemberPrefs, homeContext, list, get, forMember, forHousehold, layer, liveCalendarLinks, today, tz, toLocal };
}

export type EventService = ReturnType<typeof createEventService>;
