/**
 * Plan my day: the service behind the routes and Ember's planning tool.
 *
 * Builds a full request from what was said, the person's profile, household settings and the calendar (showing
 * each as an editable assumption), gathers places the household may use, runs the deterministic engine and keeps
 * plans with stable plan/stop ids and a version number. Saving, sharing, voting, confirming to the calendar and
 * feedback all live here. Nothing is booked, bought or moved without someone confirming it.
 */
import { isCatalogueSource } from '../../../core/providers/service.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import type {
  CalendarEvent, EventOccurrence, ID, IsoDate, Plan, PlanAssumption, PlanConfirmPreview, PlanEditInput, PlanEditResult, PlanFeedbackInput,
  PlanOption, PlanQuestion, PlanRequest, PlanStartInput, PlanSummary, PlanVoteInput, PlanVoteSummary, PlanWeather, PlannerSettings, SessionRole,
} from '@homewick/shared';
import { addDays, badRequest, forbidden, httpError, keyedQueue, localDate, localTime, newId, notFound, nowIso, weekday } from '../../../core/util.js';
import { entitled } from '../../../core/licensing/index.js';
import type { EventService } from '../events/service.js';
import type { ideaHistory } from '../preferences.js';
import { normaliseKey } from '../text.js';
import { pounds } from './costs.js';
import { applyEdit } from './edits.js';
import { buildTimeline, clockLabel, clockWords, dayShort, dayWord, excludedBecause, instantOf, plan as runEngine, type EngineInput, type GroupTaste } from './engine.js';
import { demoPlaces } from './fixtures.js';
import { clock, minutesOf } from './hours.js';
import { partyFromIntent, readIntent, stripPrivate } from './intent.js';
import { isMealPlace, TRANSPORT_LABEL, type PlannerPlace } from './model.js';
import { isPrivateKind, modeEffects, MODES } from './modes.js';
import { atHomeIdeas, fromLocalEvent, savedLeads } from './places.js';
import { plannerStore, type PlanRow } from './store.js';
import { tasteService } from './taste.js';
import { catalogueSourceId } from './catalogue-events.js';
import { rankThings, type EventInput, type ThingsQuery, type ThingsResult } from './things.js';
import { approximate, haversineKm, reachKm } from './travel.js';

export interface Viewer {
  role: SessionRole;
  memberId: ID | null;
}

interface PlanBody {
  assumptions: PlanAssumption[];
  questions: PlanQuestion[];
  options: PlanOption[];
  chosenOptionId: ID | null;
  noFit: Plan['noFit'];
  sources: Plan['sources'];
  checkedAt: string;
  revealed: boolean;
}

const PREP_MINUTES = 30;
const DEFAULT_WINDOW = { start: '09:30', end: '18:00' };
/** Less than this left of today's window (from 15 minutes from now) and nobody chose the day: plan tomorrow. */
export const MIN_MINUTES_LEFT = 90;

/**
 * The day to plan when nobody said which: today, unless today's time window has already ended or too little of it is
 * left for anything to fit (opened at 23:40, "today 09:30–18:00" can only say nothing fits), then tomorrow. A day
 * someone chose is never changed.
 */
export function assumedDay(input: { date: string; today: string; chosen: boolean; window: { start: string; end: string }; nowMinutes: number }): { date: string; rolled: boolean } {
  if (input.chosen || input.date !== input.today) return { date: input.date, rolled: false };
  const toMin = (c: string) => Number(c.slice(0, 2)) * 60 + Number(c.slice(3, 5));
  const start = Math.max(toMin(input.window.start), input.nowMinutes + 15);
  if (toMin(input.window.end) - start >= MIN_MINUTES_LEFT) return { date: input.date, rolled: false };
  return { date: addDays(input.today, 1), rolled: true };
}
const MAX_REQUEST_TEXT = 500;

export function createPlanner(app: FastifyInstance, deps: { events: EventService; history: ReturnType<typeof ideaHistory>; regionalPlaces?: (near: { latitude: number; longitude: number }, km: number) => PlannerPlace[] }) {
  const db = app.db;
  const store = plannerStore(db);
  const tz = () => app.settings.get().timezone || 'Europe/London';
  const today = () => localDate(tz());
  const settings = (): PlannerSettings => store.settings();

  const taste = tasteService({
    store,
    today,
    householdLearning: () => settings().learning && !app.config.demo,
    history: deps.history,
    calendar: () => {
      try {
        return app.services.events?.occurrences(addDays(today(), -45), addDays(today(), 42)) ?? null;
      } catch {
        return null;
      }
    },
    deleteTaps: (member) => db.prepare('DELETE FROM discover_idea_taps WHERE member_id = ?').run(member),
    now: () => new Date(),
    demo: () => app.config.demo,
  });

  /* ─────────────────────────── People ─────────────────────────── */

  function ageOn(birthday: string | null, date: IsoDate): number {
    if (!birthday) return -1;
    const [y, m, d] = birthday.split('-').map(Number);
    const [ty, tm, td] = date.split('-').map(Number);
    return ty! - y! - (tm! < m! || (tm === m && td! < d!) ? 1 : 0);
  }

  function party(r: PlanRequest) {
    const members = app.listMembers().filter((m) => r.memberIds.includes(m.id));
    const childAges = members.filter((m) => m.role === 'child').map((m) => ageOn(m.birthday, r.date));
    const adults = members.length - childAges.length + r.guests.adults;
    return { adults: Math.max(0, adults), childAges: [...childAges, ...r.guests.childAges.slice(0, r.guests.children), ...Array(Math.max(0, r.guests.children - r.guests.childAges.length)).fill(-1)] };
  }

  /* ─────────────────────────── Where from ─────────────────────────── */

  function homeOrigin(): PlanRequest['origin'] | null {
    const h = deps.events.homeContext().home;
    const s = app.settings.get();
    const lat = h?.latitude ?? s.latitude;
    const lon = h?.longitude ?? s.longitude;
    if (typeof lat !== 'number' || typeof lon !== 'number') return null;
    const a = approximate({ latitude: lat, longitude: lon });
    return { kind: 'home', label: h?.label || s.locationName || 'Home', latitude: a.latitude, longitude: a.longitude, tripId: null };
  }

  /* ─────────────────────────── Free time ─────────────────────────── */

  /** Busy times on a date for the people going (feeds count; birthdays do not). Learning plays no part here. */
  function busy(date: IsoDate, memberIds: ID[]): { start: number; end: number }[] {
    let occ: EventOccurrence[] = [];
    try {
      occ = app.services.events?.occurrences(date, addDays(date, 1)) ?? [];
    } catch {
      return [];
    }
    const out: { start: number; end: number }[] = [];
    for (const e of occ) {
      if (e.source === 'birthday' || e.allDay) continue;
      if (e.memberIds.length && !e.memberIds.some((m) => memberIds.includes(m))) continue;
      const startDay = localDate(tz(), new Date(e.occurrenceStart));
      if (startDay !== date) continue;
      const s = minutesFromInstant(e.occurrenceStart);
      const end = localDate(tz(), new Date(e.occurrenceEnd)) === date ? minutesFromInstant(e.occurrenceEnd) : 1440;
      out.push({ start: s, end });
    }
    return out.sort((a, b) => a.start - b.start);
  }

  function minutesFromInstant(iso: string): number {
    return minutesOf(localTime(tz(), new Date(iso)));
  }

  /** The free window around the busy times: starts after anything already under way, ends before the next thing (with time to get ready). */
  function freeWindow(date: IsoDate, memberIds: ID[], wanted: { start: string; end: string }): { start: string; end: string; endFromCalendar: boolean; startFromCalendar: boolean } {
    let start = minutesOf(wanted.start);
    let end = minutesOf(wanted.end);
    let endFromCalendar = false;
    let startFromCalendar = false;
    for (const b of busy(date, memberIds)) {
      if (b.start <= start && b.end > start) { start = b.end + PREP_MINUTES; startFromCalendar = true; }
      else if (b.start > start && b.start - PREP_MINUTES < end) { end = b.start - PREP_MINUTES; endFromCalendar = true; break; }
    }
    return { start: clock(start), end: clock(Math.max(start, end)), endFromCalendar, startFromCalendar };
  }

  /** The next stretch of at least `minutes` when everyone going is free, in the next week (magic window). */
  function magicWindow(memberIds: ID[], minutes = 180): { date: IsoDate; start: string; end: string } | null {
    for (let i = 0; i < 7; i++) {
      const date = addDays(today(), i);
      const earliest = i === 0 ? Math.max(9 * 60, minutesOf(localTime(tz())) + PREP_MINUTES) : 9 * 60;
      let cursor = earliest;
      for (const b of [...busy(date, memberIds), { start: 21 * 60, end: 24 * 60 }]) {
        if (b.start - PREP_MINUTES - cursor >= minutes) return { date, start: clock(cursor), end: clock(b.start - PREP_MINUTES) };
        cursor = Math.max(cursor, b.end + PREP_MINUTES);
      }
    }
    return null;
  }

  /* ─────────────────────────── Building the request ─────────────────────────── */

  function resolve(input: PlanStartInput, viewer: Viewer): { request: PlanRequest; assumptions: PlanAssumption[]; questions: PlanQuestion[]; windowEndSource: EngineInput['windowEndSource']; distanceNote: string | null } {
    const members = app.listMembers();
    const me = viewer.memberId;
    const s = settings();
    const profile = me ? taste.explicitOf(me) : null;
    const text = (input.text ?? '').slice(0, MAX_REQUEST_TEXT).trim();
    const intent = text ? readIntent(text, today(), members.map((m) => ({ id: m.id, name: m.name, role: m.role })), me, input.request?.transport ?? profile?.transport ?? s.defaultTransport) : null;
    const said = new Set<string>([...(intent?.said ?? []), ...Object.keys(input.request ?? {}).map((k) => (k === 'memberIds' || k === 'guests' ? 'people' : k === 'maxTravelMinutes' ? 'travel' : k === 'budgetMinor' ? 'budget' : k))]);
    const fromText = intent ? stripPrivate(intent.patch) : {};
    const form = input.request ?? {};
    const origin = form.origin ?? homeOrigin();
    const assumptions: PlanAssumption[] = [];
    const questions: PlanQuestion[] = [];

    // People: the form, then the sentence, then "just me"; a headcount ("two of us") adds guests around me.
    let memberIds = form.memberIds ?? fromText.memberIds ?? (me ? [me] : []);
    let guests = form.guests ?? fromText.guests ?? { adults: 0, children: 0, childAges: [] };
    const head = intent ? partyFromIntent(intent) : null;
    if (head && !form.memberIds && !form.guests) {
      memberIds = me ? [me] : [];
      const extraAdults = Math.max(0, head.adults - memberIds.length);
      guests = { adults: extraAdults, children: head.kids, childAges: [] };
      if (head.kids) questions.push({ key: 'people', question: 'How old are the children? Child prices and age limits depend on it.', options: [] });
    }
    memberIds = memberIds.filter((id) => members.some((m) => m.id === id));

    const base: PlanRequest = {
      text: text || null,
      date: form.date ?? fromText.date ?? today(),
      window: form.window ?? fromText.window ?? DEFAULT_WINDOW,
      memberIds,
      guests,
      budgetMinor: form.budgetMinor !== undefined ? form.budgetMinor : fromText.budgetMinor ?? null,
      maxTravelMinutes: form.maxTravelMinutes ?? fromText.maxTravelMinutes ?? profile?.maxTravelMinutes ?? s.defaultMaxTravelMinutes,
      transport: form.transport ?? fromText.transport ?? profile?.transport ?? s.defaultTransport,
      origin: origin ?? { kind: 'area', label: 'Not set', latitude: 0, longitude: 0, tripId: null },
      meetArea: form.meetArea ?? null,
      requirements: {
        dog: false, stepFree: (profile?.accessNeeds ?? []).includes('step-free'), lessWalking: (profile?.accessNeeds ?? []).includes('short-walks') || profile?.energy === 'easy',
        indoorOnly: false, avoidCrowds: profile?.crowds === 'avoid', meal: null,
        ...(fromText.requirements ?? {}), ...(form.requirements ?? {}),
      },
      exclusions: form.exclusions ?? [],
      modes: [...new Set([...(form.modes ?? []), ...(fromText.modes ?? [])])],
      novelty: form.novelty ?? fromText.novelty ?? 'balanced',
    };
    if (base.date < today()) throw badRequest('date: that day has gone');
    if (base.date > addDays(today(), 366)) throw badRequest('date: plan up to a year ahead');

    // Modes change the request only where the person did not say otherwise.
    const effects = modeEffects(base.modes, base);
    if (effects.request.window && !said.has('window')) base.window = effects.request.window;
    if (effects.request.maxTravelMinutes && !said.has('travel')) base.maxTravelMinutes = effects.request.maxTravelMinutes;
    if (effects.request.requirements) base.requirements = { ...base.requirements, ...effects.request.requirements, ...(fromText.requirements ?? {}), ...(form.requirements ?? {}) };
    if (effects.time === 'today' || effects.time === 'tonight' || effects.time === 'hour') {
      if (!said.has('date')) base.date = today();
      const now = minutesOf(localTime(tz())) + 15;
      if (effects.time === 'tonight' && !said.has('window')) base.window = { start: clock(Math.max(now, 18 * 60)), end: '22:30' };
      if (effects.time === 'today' && !said.has('window')) base.window = { start: clock(Math.max(now, minutesOf(DEFAULT_WINDOW.start))), end: '21:00' };
      if (effects.time === 'hour' && !said.has('window')) base.window = { start: clock(now), end: clock(Math.min(1439, now + 60)) };
    }
    if (effects.time === 'magic' && !said.has('date')) {
      const w = magicWindow(base.memberIds);
      if (w) { base.date = w.date; base.window = { start: w.start, end: w.end }; }
      else questions.push({ key: 'date', question: 'Nobody has a free three hours together this week. Pick a day?', options: [] });
    }
    questions.push(...effects.questions);

    // Nobody chose the day and today's time has passed: tomorrow instead ("today", "tonight" and "in the next hour"
    // modes mean today, so they keep it).
    const day = effects.time === 'today' || effects.time === 'tonight' || effects.time === 'hour' || effects.time === 'magic'
      ? { date: base.date, rolled: false }
      : assumedDay({ date: base.date, today: today(), chosen: said.has('date'), window: base.window, nowMinutes: minutesOf(localTime(tz())) });
    base.date = day.date;

    // Real free time: busy calendar entries (and getting ready) trim the window. An empty calendar is not a promise.
    const free = freeWindow(base.date, base.memberIds, base.window);
    const windowEndSource: EngineInput['windowEndSource'] = free.endFromCalendar ? 'calendar' : said.has('window') ? 'you' : 'default';
    base.window = { start: free.start, end: free.end };

    // Assumptions, each with where it came from.
    const src = (key: string, profileKey?: unknown): PlanAssumption['source'] => (said.has(key) ? 'you' : profileKey !== undefined && profileKey !== null ? 'profile' : 'default');
    const p = party(base);
    const people = base.memberIds.map((id) => members.find((m) => m.id === id)?.name).filter(Boolean) as string[];
    const extra = [base.guests.adults ? `${base.guests.adults} more ${base.guests.adults === 1 ? 'adult' : 'adults'}` : '', base.guests.children ? `${base.guests.children} ${base.guests.children === 1 ? 'child' : 'children'}` : ''].filter(Boolean);
    const hh = (c: string) => clockLabel(c, app.settings.get().timeFormat);
    // Say plainly when the day was not chosen: today (or tomorrow, once today's time has passed) is an assumption, not a request.
    const dayNote = day.rolled ? " (assumed: today's time has passed)" : !said.has('date') ? (base.date === today() ? ' (assumed: today)' : ' (assumed: you did not say which day)') : '';
    assumptions.push({ key: 'date', label: 'Day', value: `${dayShort(base.date)}${dayNote}`, source: said.has('date') ? 'you' : 'default' });
    assumptions.push({ key: 'window', label: 'Time', value: `${hh(base.window.start)}–${hh(base.window.end)}${free.endFromCalendar ? ' (before your next plans)' : ''}${free.startFromCalendar ? ' (after your earlier plans)' : ''}`, source: free.endFromCalendar || free.startFromCalendar ? 'calendar' : src('window') });
    assumptions.push({ key: 'people', label: 'Who', value: [...people, ...extra].join(', ') || `${p.adults} ${p.adults === 1 ? 'adult' : 'adults'}`, source: src('people') });
    assumptions.push({ key: 'budget', label: 'Budget', value: base.budgetMinor === null ? 'No limit set' : `${pounds(base.budgetMinor)} all in`, source: src('budget') });
    assumptions.push({ key: 'travel', label: 'Journey', value: `Up to ${base.maxTravelMinutes} minutes each way${intent?.distanceKm ? ` (your ${app.settings.get().units === 'imperial' ? `${Math.round(intent.distanceKm * 0.621371)} miles` : `${Math.round(intent.distanceKm)} km`}, estimated)` : ''}`, source: src('travel', profile?.maxTravelMinutes) });
    assumptions.push({ key: 'transport', label: 'Getting there', value: TRANSPORT_LABEL[base.transport], source: src('transport', profile?.transport) });
    assumptions.push({ key: 'origin', label: 'Starting from', value: `Around ${base.origin.label}`, source: form.origin ? 'you' : 'settings' });
    const reqs = Object.entries(base.requirements).filter(([k, v]) => v === true && k !== 'meal').map(([k]) => ({ dog: 'with the dog', stepFree: 'step-free', lessWalking: 'less walking', indoorOnly: 'indoors', avoidCrowds: 'quieter places' })[k as 'dog']);
    if (reqs.length) assumptions.push({ key: 'requirements', label: 'Needs', value: reqs.join(', '), source: said.has('requirements') ? 'you' : 'profile' });
    if (base.novelty !== 'balanced') assumptions.push({ key: 'novelty', label: 'Style', value: base.novelty === 'new' ? 'Somewhere new' : 'Old favourites', source: src('novelty') });

    if (!origin) questions.push({ key: 'origin', question: 'Where are you starting from? Set your home area in Discover settings, or add a town.', options: [] });
    if (intent?.ambiguousDay && !form.date) {
      const [sat, sun] = intent.ambiguousDay;
      questions.push({ key: 'date', question: 'Saturday or Sunday?', options: [{ label: 'Saturday', patch: { date: sat } }, { label: 'Sunday', patch: { date: sun } }] });
    }
    if (base.budgetMinor !== null && !said.has('people') && base.memberIds.length <= 1) {
      questions.push({ key: 'people', question: 'Who is coming? The budget covers everyone going.', options: [{ label: 'Just me', patch: {} }, { label: 'Two of us', patch: { guests: { adults: 1, children: 0, childAges: [] } } }] });
    }
    return { request: base, assumptions, questions, windowEndSource, distanceNote: null };
  }

  /* ─────────────────────────── Places ─────────────────────────── */

  function gather(r: PlanRequest, viewer: Viewer): { places: PlannerPlace[]; sources: Plan['sources'] } {
    const places: PlannerPlace[] = [];
    const sources = new Map<string, Plan['sources'][number]>();
    const origin = { latitude: r.origin.latitude, longitude: r.origin.longitude };
    const reach = reachKm((r.maxTravelMinutes ?? 45) + 5, r.transport) + 2;
    const keep = (p: PlannerPlace) => p.latitude === null || haversineKm(origin, { latitude: p.latitude, longitude: p.longitude! }) <= reach;

    if (app.config.demo) {
      for (const p of demoPlaces(new Date())) if (keep(p)) places.push(p);
      sources.set('demo', { id: 'demo', label: 'Sample places (made up for the demo)', attribution: null });
    } else if (r.origin.label !== 'Not set') {
      // Cached places: the household's own OpenStreetMap source and, on Homewick Cloud, the regional catalogue.
      // Both are listings, so both sit behind the same entitlement as Discover's local events.
      if (entitled(app, 'discover.localIntegrations')) {
        for (const p of deps.regionalPlaces?.(origin, reach) ?? []) {
          // A catalogue event is also a Discover listing: the plan shows that listing's own card (0.9.4).
          if (p.kind === 'event') p.listingId = deps.events.store.link(catalogueSourceId(p.provider), p.id)?.eventId ?? null;
          places.push(p);
          if (!sources.has(p.provider)) sources.set(p.provider, { id: p.provider, label: p.providerLabel, attribution: p.rights.attribution });
        }
      }
      try {
        const page = deps.events.list({ from: r.date, to: r.date, includeCancelled: false }, { role: viewer.role, memberId: viewer.memberId });
        for (const e of page.events) {
          // Catalogue listings are already here as regional places (with their own rights): not twice.
          if (e.sources.some((x) => isCatalogueSource(x.sourceId))) continue;
          const sid = e.sources[0]?.sourceId ?? 'discover';
          const p = fromLocalEvent(e, { ai: app.providers.sourceAllowsAi(sid), speech: app.providers.sourceAllowsSpoken(sid), attribution: e.sources[0]?.label ?? null });
          if (p && keep(p)) {
            places.push(p);
            if (!sources.has(sid)) sources.set(sid, { id: sid, label: e.sources[0]?.label ?? 'Local listings', attribution: null });
          }
        }
      } catch (err) {
        app.log.warn({ err: (err as Error).message }, 'planner: local events unavailable');
      }
    }
    places.push(...atHomeIdeas());
    places.push(...savedLeads(savedIdeas(viewer)));
    // Duplicate listings of one place (two feeds) collapse to the better-evidenced one; separate performances stay.
    const seen = new Map<string, PlannerPlace>();
    for (const p of places) {
      const key = p.kind === 'event' ? p.id : `${normaliseKey(p.name)}|${p.latitude?.toFixed(3)}|${p.longitude?.toFixed(3)}`;
      const prior = seen.get(key);
      if (!prior || (prior.freshness !== 'fresh' && p.freshness === 'fresh') || (prior.prices.length < p.prices.length)) seen.set(key, p);
    }
    return { places: [...seen.values()], sources: [...sources.values()] };
  }

  function savedIdeas(viewer: Viewer): { id: string; title: string; from: 'bucket' | 'date-idea' }[] {
    const off = new Set(app.settings.get().disabledModules ?? []);
    if (off.has('occasions')) return [];
    const out: { id: string; title: string; from: 'bucket' | 'date-idea' }[] = [];
    try {
      for (const r of db.prepare('SELECT id, title FROM occasions_bucket WHERE done_on IS NULL ORDER BY created_at DESC LIMIT 5').all() as { id: string; title: string }[]) out.push({ ...r, from: 'bucket' });
      if (viewer.role !== 'child') for (const r of db.prepare('SELECT id, title FROM occasions_date_ideas ORDER BY created_at DESC LIMIT 3').all() as { id: string; title: string }[]) out.push({ ...r, from: 'date-idea' });
    } catch {
      /* occasions not installed in this build */
    }
    return out;
  }

  /* ─────────────────────────── Weather, deals, holidays ─────────────────────────── */

  async function weatherFor(date: IsoDate): Promise<PlanWeather | null> {
    try {
      const f = await app.services.weather?.forecast();
      if (!f?.available) return null;
      const day = f.daily.find((d) => d.date === date);
      if (!day) return { summary: 'No forecast yet for that day', rainChance: null, stale: true };
      const old = !f.fetchedAt || Date.now() - Date.parse(f.fetchedAt) > 6 * 3_600_000;
      const far = date > addDays(today(), 7);
      return { summary: day.summary, rainChance: day.precipitationChance, stale: old || far };
    } catch {
      return null;
    }
  }

  async function isBankHoliday(date: IsoDate): Promise<boolean> {
    try {
      return ((await app.services.holidays?.between(date, date)) ?? []).length > 0;
    } catch {
      return false;
    }
  }

  /** Verified offers that name the same venue and town and price the actual party. Anything else is not a deal for this plan. */
  async function verifiedDeals(req: FastifyRequest | null, places: PlannerPlace[], p: { adults: number; childAges: number[] }): Promise<Map<string, { saving: string; url: string | null }>> {
    const out = new Map<string, { saving: string; url: string | null }>();
    if (!req) return out;
    try {
      const res = await app.inject({ method: 'GET', url: '/api/discover/offers?eligibleOnly=1', headers: { cookie: req.headers.cookie ?? '' } });
      if (res.statusCode !== 200) return out;
      const offers = (res.json() as { offers: { venue: string; town: string; verification: string; eligible: boolean; pricePer: string | null; groupSize: number | null; saving: { status: string; note: string }; url: string }[] }).offers ?? [];
      const n = p.adults + p.childAges.length;
      for (const place of places) {
        const o = offers.find((x) => x.verification === 'verified' && x.eligible && x.venue && normaliseKey(x.venue) === normaliseKey(place.name.replace(/\s*\(fictional\)$/, '')) && (!x.town || !place.town || normaliseKey(x.town) === normaliseKey(place.town)) && (x.pricePer !== 'group' || (x.groupSize ?? 0) >= 1) && n > 0);
        if (o && o.saving.status === 'confirmed') out.set(place.id, { saving: o.saving.note, url: o.url });
      }
    } catch {
      /* offers unavailable: no deals, never a guess */
    }
    return out;
  }

  /* ─────────────────────────── Running the engine ─────────────────────────── */

  async function engineInput(r: PlanRequest, viewer: Viewer, req: FastifyRequest | null, windowEndSource: EngineInput['windowEndSource']): Promise<{ input: EngineInput; sources: Plan['sources'] }> {
    const { places, sources } = gather(r, viewer);
    const linked = new Map<string, PlannerPlace[]>();
    for (const p of places) if (p.event?.placeId) linked.set(p.event.placeId, [...(linked.get(p.event.placeId) ?? []), p]);
    const going = r.memberIds;
    const groupTaste: GroupTaste = taste.group(going, Math.floor(Date.parse(r.date) / 86_400_000), viewer.memberId);
    const pt = party(r);
    const settingsNow = settings();
    const input: EngineInput = {
      request: r,
      party: pt,
      goingCount: going.length,
      wholeHousehold: going.length > 1 && app.listMembers().every((m) => going.includes(m.id)),
      places,
      linked,
      timezone: tz(),
      dayName: dayWord(r.date),
      isBankHoliday: await isBankHoliday(r.date),
      weather: await weatherFor(r.date),
      taste: groupTaste,
      effects: modeEffects(r.modes, r),
      pencePerMile: settingsNow.pencePerMile,
      windowEndSource,
      earliestStart: r.date === today() ? minutesOf(localTime(tz())) + 15 : null,
      seed: createHash('sha256').update(JSON.stringify([r.date, r.window, r.memberIds, r.guests, r.budgetMinor, r.maxTravelMinutes, r.transport, r.origin, r.requirements, r.modes, r.novelty])).digest('hex').slice(0, 16),
      verifiedDeals: new Map(),
      now: new Date(),
    };
    input.verifiedDeals = await verifiedDeals(req, places, pt);
    return { input, sources };
  }

  function guard(viewer: Viewer, r: PlanRequest) {
    if (viewer.role === 'display' || !viewer.memberId) throw forbidden('Plans are personal: sign in as a member');
    if (viewer.role === 'child' && r.modes.some((m) => MODES.find((x) => x.mode === m)?.adultsOnly)) throw forbidden('That kind of plan is for grown-ups');
    // A child plans only days they are going on. A grown-up may plan a day for others (the children's day out with
    // their grandparents): the ideas then draw only on what those people have told Ember, never on what it has
    // learned about them (taste.group), so a plan cannot be used to read someone else's profile.
    if (viewer.role === 'child' && r.memberIds.length && !r.memberIds.includes(viewer.memberId)) throw forbidden('Add yourself to the people going to plan this');
  }

  async function build(input: PlanStartInput, viewer: Viewer, req: FastifyRequest | null): Promise<{ request: PlanRequest; body: PlanBody }> {
    const { request, assumptions, questions, windowEndSource } = resolve(input, viewer);
    guard(viewer, request);
    const { input: ei, sources } = await engineInput(request, viewer, req, windowEndSource);
    const result = runEngine(ei, store.mix());
    return {
      request,
      body: { assumptions, questions, options: result.options, chosenOptionId: result.options[0]?.id ?? null, noFit: result.noFit, sources, checkedAt: nowIso(), revealed: false },
    };
  }

  /* ─────────────────────────── Plans as people see them ─────────────────────────── */

  const body = (row: PlanRow): PlanBody => {
    const b = store.json<PlanBody>(row.body, { assumptions: [], questions: [], options: [], chosenOptionId: null, noFit: null, sources: [], checkedAt: row.updated_at, revealed: false });
    const mystery = isMystery(store.request(row));
    for (const o of b.options) keepSurprises(o, mystery);
    return b;
  };
  /** The copy of the plan that is on the calendar. */
  const confirmedOf = (row: PlanRow): PlanOption | null => {
    const o = row.confirmed_option ? store.json<PlanOption | null>(row.confirmed_option, null) : null;
    return o && keepSurprises(o, isMystery(store.request(row)));
  };
  const isPrivate = (row: PlanRow) => row.private === 1 || isPrivateKind(store.request(row).modes);
  const shared = (row: PlanRow): ID[] => store.json<ID[]>(row.shared_with, []);
  const adultsOnlyPlan = (row: PlanRow) => store.request(row).modes.some((m) => MODES.find((x) => x.mode === m)?.adultsOnly);
  // A grown-ups-only plan stays hidden from children even if it was shared with them before it became one.
  const canSee = (row: PlanRow, viewer: Viewer) =>
    !!viewer.memberId && viewer.role !== 'display' && (row.owner_id === viewer.memberId || (shared(row).includes(viewer.memberId) && !(viewer.role === 'child' && adultsOnlyPlan(row))));

  function visible(id: ID, viewer: Viewer): PlanRow {
    const row = store.plan(id);
    // Someone else's private draft is simply not there for you.
    if (!row || !canSee(row, viewer)) throw notFound('No such plan');
    return row;
  }

  function votes(row: PlanRow, viewer: Viewer, options: PlanOption[]): Record<ID, PlanVoteSummary> {
    const all = store.q.votes.all(row.id) as { member_id: string; option_id: string; vote: 'yes' | 'maybe' | 'no' }[];
    const people = new Set([row.owner_id, ...shared(row)]);
    const out: Record<ID, PlanVoteSummary> = {};
    for (const o of options) {
      const mine = all.find((v) => v.option_id === o.id && v.member_id === viewer.memberId)?.vote ?? null;
      const these = all.filter((v) => v.option_id === o.id && people.has(v.member_id));
      out[o.id] = { yes: these.filter((v) => v.vote === 'yes').length, maybe: these.filter((v) => v.vote === 'maybe').length, no: these.filter((v) => v.vote === 'no').length, of: people.size, mine };
    }
    return out;
  }

  /* A mystery plan's surprise: nothing named for a hidden stop is shown until a grown-up reveals the plan. */
  const isMystery = (r: PlanRequest) => r.modes.includes('mystery-day-out');
  /**
   * In a mystery plan every stop after the first is a surprise. A stop that was one (in `before`) stays one through
   * every rebuild, even when it moves to the front.
   */
  function keepSurprises(option: PlanOption, mystery: boolean, before?: PlanOption): PlanOption {
    const were = new Set(before?.stops.filter((s) => s.hidden).map((s) => s.id));
    option.stops.forEach((s, i) => { s.hidden = s.kind !== 'home' && (s.hidden || were.has(s.id) || (mystery && i > 0)); });
    return option;
  }
  const revealedTo = (b: PlanBody, viewer: Viewer) => !!b.revealed && (viewer.role === 'admin' || viewer.role === 'adult');
  const namesOfHidden = (options: (PlanOption | null | undefined)[]) => options.flatMap((o) => o?.stops.filter((s) => s.hidden && s.title).map((s) => s.title) ?? []);
  /** A sentence about the plan (an answer to a change, say) with the hidden stops' names taken out. */
  const keptSecret = (message: string, b: PlanBody, viewer: Viewer, options = b.options) =>
    revealedTo(b, viewer) ? message : namesOfHidden(options).reduce((text, name) => text.split(name).join('the mystery stop'), message);
  /** The plan's title is made from its main place, which may be the surprise. */
  function titleFor(row: PlanRow, viewer: Viewer): string {
    const b = body(row);
    const chosen = b.options.find((o) => o.id === b.chosenOptionId) ?? b.options[0];
    // The stored title may name a surprise that has since left the chosen option, so a mystery plan never shows it.
    return !revealedTo(b, viewer) && (isMystery(store.request(row)) || chosen?.stops.some((s) => s.hidden)) ? `${dayWord(row.plan_date)}: Mystery day out` : row.title;
  }

  function present(row: PlanRow, viewer: Viewer): Plan {
    const b = body(row);
    const confirmed = confirmedOf(row);
    const eventGone = row.event_id ? !(app.services.calendar?.eventExists(row.event_id) ?? true) : false;
    const mask = (o: PlanOption): PlanOption => {
      if (revealedTo(b, viewer)) return o;
      const secret = o.stops.filter((s) => s.hidden);
      if (!secret.length) return o;
      // The surprise is also in the cost lines and notes ("Parking at <place>"): name the stop nowhere until it is revealed.
      const ids = new Set(secret.map((s) => s.id));
      let text = JSON.stringify({ ...o, money: { ...o.money, lines: o.money.lines.map((l) => (l.stopId && ids.has(l.stopId) ? { ...l, evidenceUrl: null } : l)) } });
      for (const s of secret) if (s.title) text = text.split(JSON.stringify(s.title).slice(1, -1)).join('the mystery stop');
      const out = JSON.parse(text) as PlanOption;
      // The stops come from the scrubbed copy, so a note on the stop itself ("Check parking near …") is covered too.
      return { ...out, stops: out.stops.map((s) => (s.hidden ? hide(s) : s)) };
    };
    const options = b.options.map(mask);
    return {
      id: row.id,
      version: row.version,
      status: row.status,
      ownerId: row.owner_id,
      sharedWith: shared(row),
      title: titleFor(row, viewer),
      request: store.request(row),
      assumptions: b.assumptions,
      questions: b.questions,
      options,
      chosenOptionId: b.chosenOptionId,
      noFit: b.noFit,
      votes: votes(row, viewer, b.options),
      calendar: { eventId: eventGone ? null : row.event_id, confirmedVersion: row.confirmed_version, outOfDate: !!row.confirmed_version && row.version > row.confirmed_version },
      canUndo: !!store.q.lastHistory.get(row.id, row.version),
      lastConfirmed: confirmed ? mask(confirmed) : null,
      checkedAt: b.checkedAt,
      sources: b.sources,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /** Mystery: the stop's time and travel stay visible (and its cost in the totals); what and where do not. */
  function hide(s: PlanOption['stops'][number]) {
    return { ...s, title: 'Mystery stop', placeId: null, town: null, latitude: null, longitude: null, details: { ...s.details, website: null, bookingUrl: null, directionsUrl: null, evidenceUrl: null, openingHours: null, eventId: null } };
  }

  function previewPlan(request: PlanRequest, b: PlanBody, viewer: Viewer): Plan {
    const now = nowIso();
    const row: PlanRow = { id: 'preview', owner_id: viewer.memberId!, status: 'draft', title: titleOf(request, b), plan_date: request.date, version: 0, request: JSON.stringify(request), body: JSON.stringify(b), shared_with: '[]', private: 0, event_id: null, confirmed_version: null, confirmed_option: null, created_at: now, updated_at: now };
    return { ...present(row, viewer), canUndo: false };
  }

  function titleOf(r: PlanRequest, b: PlanBody): string {
    const chosen = b.options.find((o) => o.id === b.chosenOptionId) ?? b.options[0];
    return `${dayWord(r.date)}: ${chosen ? chosen.title : 'ideas'}`.slice(0, 120);
  }

  /* ─────────────────────────── Saving and changing ─────────────────────────── */

  function insert(request: PlanRequest, b: PlanBody, viewer: Viewer): PlanRow {
    const now = nowIso();
    const row: PlanRow = {
      id: newId(), owner_id: viewer.memberId!, status: 'draft', title: titleOf(request, b), plan_date: request.date, version: 1,
      request: JSON.stringify(request), body: JSON.stringify(b), shared_with: '[]', private: isPrivateKind(request.modes) ? 1 : 0,
      event_id: null, confirmed_version: null, confirmed_option: null, created_at: now, updated_at: now,
    };
    store.q.insertPlan.run(row);
    store.q.history.run(row.id, row.version, row.request, row.body, now);
    const chosen = b.options[0];
    if (chosen) taste.signal(viewer.memberId!, chosenCategories(chosen, b), 'draft');
    return row;
  }

  function chosenCategories(o: PlanOption, _b?: PlanBody): string[] {
    return o.stops.filter((s) => s.kind === 'activity' && s.category && s.category !== 'at-home').map((s) => s.category!);
  }

  /** Write a new version, refusing a stale one (someone else changed it first). Votes are separate rows, so voting never loses an edit. */
  function update(row: PlanRow, patch: Partial<PlanRow>, expected: number): PlanRow {
    const next: PlanRow = { ...row, ...patch, version: expected + 1, updated_at: nowIso() };
    const res = db.transaction(() => {
      const r = store.q.updatePlan.run({ ...next, expected });
      if (r.changes) {
        store.q.history.run(next.id, next.version, next.request, next.body, next.updated_at);
        store.q.trimHistory.run(next.id, next.version - 20);
      }
      return r.changes;
    })();
    if (!res) throw httpError(409, 'plan_changed', 'Someone changed this plan a moment ago. Here is the latest version.');
    app.bus.publish('discover');
    return next;
  }

  async function edit(id: ID, e: PlanEditInput, viewer: Viewer, req: FastifyRequest): Promise<PlanEditResult> {
    const row = visible(id, viewer);
    if (row.version !== e.version) throw httpError(409, 'plan_changed', 'Someone changed this plan a moment ago. Here is the latest version.');
    if (row.status === 'cancelled' || row.status === 'done') throw httpError(409, 'plan_closed', 'This plan is finished. Start a new one from it instead.');
    const b = body(row);
    const request = store.request(row);
    const optionId = e.optionId ?? b.chosenOptionId;
    const option = b.options.find((o) => o.id === optionId);

    if (e.kind === 'choose') {
      if (!option) throw badRequest('optionId: not one of this plan’s options');
      const next = update(row, { body: JSON.stringify({ ...b, chosenOptionId: option.id }), title: titleOf(request, { ...b, chosenOptionId: option.id }) }, row.version);
      return { plan: present(next, viewer), changed: true, message: keptSecret(`Chose ${option.title}.`, b, viewer) };
    }
    if (e.kind === 'reveal') {
      if (viewer.role !== 'admin' && viewer.role !== 'adult') throw forbidden('A grown-up can reveal the whole plan');
      const next = update(row, { body: JSON.stringify({ ...b, revealed: true }) }, row.version);
      return { plan: present(next, viewer), changed: true, message: 'Every stop is shown.' };
    }
    if (e.kind === 'request') {
      const merged = { ...request, ...(e.request ?? {}), requirements: { ...request.requirements, ...(e.request?.requirements ?? {}) } } as PlanRequest;
      const wasMystery = isMystery(request);
      // A mystery stays one until a grown-up has revealed it.
      if (wasMystery && !revealedTo(b, viewer) && !isMystery(merged)) merged.modes = [...merged.modes, 'mystery-day-out'];
      const rebuilt = await build({ request: merged }, viewer, req);
      // Keep locked stops: if the chosen plan had locks and still works with the new request, it stays first.
      const kept = await keepLocked(option, rebuilt.request, viewer, req);
      const options = kept ? [kept, ...rebuilt.body.options.filter((o) => o.id !== kept.id && o.title !== kept.title)] : rebuilt.body.options;
      const nb = { ...rebuilt.body, options: options.slice(0, 3), chosenOptionId: options[0]?.id ?? null, revealed: wasMystery && b.revealed };
      // Adding a grown-ups-only mode takes the plan away from any child it was shared with.
      const keepShared = rebuilt.request.modes.some((m) => MODES.find((x) => x.mode === m)?.adultsOnly) ? shared(row).filter((m) => app.listMembers().find((x) => x.id === m)?.role !== 'child') : shared(row);
      const stillPrivate = row.private === 1 || isPrivateKind(rebuilt.request.modes) ? 1 : 0;
      const next = update(row, { private: stillPrivate, shared_with: JSON.stringify(keepShared), request: JSON.stringify(rebuilt.request), body: JSON.stringify(nb), title: titleOf(rebuilt.request, nb), plan_date: rebuilt.request.date }, row.version);
      return { plan: present(next, viewer), changed: true, message: nb.options.length ? 'Updated the plans for your changes.' : nb.noFit?.reason ?? 'Nothing fits those changes.' };
    }
    if (!option) throw badRequest('optionId: not one of this plan’s options');
    if (e.kind === 'lock' || e.kind === 'unlock') {
      const stop = option.stops.find((s) => s.id === e.stopId);
      if (!stop || stop.kind === 'home') throw badRequest('stopId: not a stop in this plan');
      const options = b.options.map((o) => (o.id === option.id ? { ...o, stops: o.stops.map((s) => (s.id === stop.id ? { ...s, locked: e.kind === 'lock' } : s)) } : o));
      const next = update(row, { body: JSON.stringify({ ...b, options }) }, row.version);
      return { plan: present(next, viewer), changed: true, message: keptSecret(e.kind === 'lock' ? `${stop.title} is kept whatever else changes.` : `${stop.title} can change again.`, b, viewer) };
    }

    const { input } = await engineInput(request, viewer, req, 'you');
    input.windowEndSource = (b.assumptions.find((a) => a.key === 'window')?.source === 'calendar' ? 'calendar' : 'you');
    const byId = new Map(input.places.map((p) => [p.id, p]));
    const out = applyEdit(e.kind, option, input, input.seed, byId, { stopId: e.stopId, placeId: e.placeId });
    if (!out.option) return { plan: present(row, viewer), changed: false, message: keptSecret(out.message, b, viewer) };
    keepSurprises(out.option, isMystery(request), option);
    out.option.id = option.id; // the same option, changed: votes on it stay meaningful
    out.option.reason = option.reason;
    out.option.rainyAlternative = option.rainyAlternative;
    const options = b.options.map((o) => (o.id === option.id ? out.option! : o));
    const next = update(row, { request: JSON.stringify(out.request), body: JSON.stringify({ ...b, options, checkedAt: nowIso() }) }, row.version);
    // Both the plan as it was and as it is now: a swapped stop is named in the answer too.
    return { plan: present(next, viewer), changed: true, message: keptSecret(out.message, b, viewer, [...b.options, out.option]) };
  }

  async function keepLocked(option: PlanOption | undefined, request: PlanRequest, viewer: Viewer, req: FastifyRequest): Promise<PlanOption | null> {
    if (!option || !option.stops.some((s) => s.locked)) return null;
    const { input } = await engineInput(request, viewer, req, 'you');
    const byId = new Map(input.places.map((p) => [p.id, p]));
    const stops = option.stops.filter((s) => s.kind !== 'home' && s.placeId);
    const places = stops.map((s) => byId.get(s.placeId!));
    if (places.some((p) => !p)) return null;
    let mainSeen = false;
    const tl = buildTimeline(places.map((p, i) => ({ place: p!, role: stops[i]!.kind === 'meal' ? 'meal' as const : mainSeen ? 'extra' as const : ((mainSeen = true), 'main' as const) })), input, input.seed, stops.map((s) => s.id));
    if (!tl.ok) return null;
    tl.option.id = option.id;
    tl.option.reason = option.reason;
    tl.option.stops.forEach((s) => { s.locked = stops.find((x) => x.id === s.id)?.locked ?? false; });
    return keepSurprises(tl.option, isMystery(request), option);
  }

  /** Undo steps back one change at a time: the restored copy becomes the newest version, and both the undone
   *  version and the one restored leave the history, so the next undo goes one further back. */
  function undo(id: ID, version: number, viewer: Viewer): Plan {
    const row = visible(id, viewer);
    if (row.version !== version) throw httpError(409, 'plan_changed', 'Someone changed this plan a moment ago. Here is the latest version.');
    const prev = store.q.lastHistory.get(row.id, row.version) as { version: number; request: string; body: string } | undefined;
    if (!prev) throw httpError(409, 'nothing_to_undo', 'There is nothing to undo.');
    const prevBody = store.json<PlanBody>(prev.body, body(row));
    const takesMysteryOff = isMystery(store.request(row)) && !isMystery(JSON.parse(prev.request) as PlanRequest);
    if (takesMysteryOff && viewer.role !== 'admin' && viewer.role !== 'adult') throw forbidden('A grown-up can take the mystery off this plan');
    const next = update(row, { request: prev.request, body: prev.body, title: titleOf(JSON.parse(prev.request) as PlanRequest, prevBody), plan_date: (JSON.parse(prev.request) as PlanRequest).date }, row.version);
    db.prepare('DELETE FROM planner_plan_history WHERE plan_id = ? AND version IN (?, ?)').run(row.id, row.version, prev.version);
    return present(next, viewer);
  }

  function share(id: ID, version: number, memberIds: ID[], viewer: Viewer): Plan {
    const row = visible(id, viewer);
    if (row.owner_id !== viewer.memberId) throw forbidden('Only the person who made the plan can share it');
    const members = app.listMembers();
    const ids = [...new Set(memberIds)].filter((m) => m !== row.owner_id);
    for (const m of ids) if (!members.some((x) => x.id === m)) throw badRequest('memberIds: that person is not in this household');
    const r = store.request(row);
    // A grown-ups-only plan is never shared with a child.
    if (r.modes.some((m) => MODES.find((x) => x.mode === m)?.adultsOnly) && ids.some((m) => members.find((x) => x.id === m)?.role === 'child')) throw badRequest('memberIds: this plan is for grown-ups');
    const next = update(row, { shared_with: JSON.stringify(ids), status: row.status === 'draft' && ids.length ? 'shared' : row.status === 'shared' && !ids.length ? 'draft' : row.status }, version);
    // Revoked sharing: their votes go too, and they cannot see it any more.
    store.q.dropVotesFor.run(row.id, JSON.stringify([row.owner_id, ...ids]));
    return present(next, viewer);
  }

  function vote(id: ID, v: PlanVoteInput, viewer: Viewer): Plan {
    const row = visible(id, viewer);
    if (!body(row).options.some((o) => o.id === v.optionId)) throw badRequest('optionId: not one of this plan’s options');
    store.q.vote.run(row.id, viewer.memberId!, v.optionId, v.vote, nowIso());
    app.bus.publish('discover');
    return present(store.plan(row.id)!, viewer);
  }

  /* ─────────────────────────── Confirming to the calendar ─────────────────────────── */

  async function recheck(row: PlanRow, option: PlanOption, viewer: Viewer, req: FastifyRequest): Promise<{ problems: PlanConfirmPreview['problems']; fresh: PlanOption | null }> {
    const problems: PlanConfirmPreview['problems'] = [];
    const r = store.request(row);
    if (r.date < today()) problems.push({ message: 'That day has passed.', blocking: true });
    const { input } = await engineInput(r, viewer, req, 'you');
    const byId = new Map(input.places.map((p) => [p.id, p]));
    for (const s of option.stops.filter((x) => x.kind !== 'home' && x.placeId)) {
      const p = byId.get(s.placeId!);
      if (!p) { problems.push({ message: `${s.title} is no longer listed. Check it is still open before going.`, blocking: false }); continue; }
      const why = excludedBecause(p, input, s.kind === 'meal' ? 'meal' : 'main');
      if (why && why !== 'not somewhere you have been') problems.push({ message: `${s.title}: ${why}.`, blocking: ['cancelled', 'postponed', 'temporarily closed', 'closed'].includes(why) || why.startsWith('closed on') });
      if (p.freshness === 'stale') problems.push({ message: `${s.title} was last checked ${p.lastCheckedAt?.slice(0, 10) ?? 'a while ago'}.`, blocking: false });
    }
    // Busy since planning? Name no one and no event: just the clash.
    for (const b of busy(r.date, r.memberIds)) {
      if (b.start < minutesOf(option.returnAt) && b.end > minutesOf(option.leaveAt)) problems.push({ message: `Someone going now has something else on at ${clock(b.start)}.`, blocking: false });
    }
    let fresh: PlanOption | null = null;
    const stops = option.stops.filter((s) => s.kind !== 'home' && s.placeId);
    const places = stops.map((s) => byId.get(s.placeId!));
    if (places.every(Boolean)) {
      let main = false;
      const tl = buildTimeline(places.map((p, i) => ({ place: p!, role: stops[i]!.kind === 'meal' ? 'meal' as const : main ? 'extra' as const : ((main = true), 'main' as const) })), input, input.seed, stops.map((s) => s.id));
      if (tl.ok) {
        fresh = keepSurprises(tl.option, isMystery(r), option);
        const before = option.money.confirmedMinor + option.money.estimatedMinor;
        const after = fresh.money.confirmedMinor + fresh.money.estimatedMinor;
        if (after !== before) problems.push({ message: `The total is now about ${pounds(after)} (was ${pounds(before)}).`, blocking: false });
        if (fresh.leaveAt !== option.leaveAt || fresh.returnAt !== option.returnAt) problems.push({ message: `Times have moved: leave ${fresh.leaveAt}, home ${fresh.returnAt}.`, blocking: false });
      } else problems.push({ message: `The plan no longer fits as it is (${tl.why}). Change it before confirming.`, blocking: true });
    }
    return { problems: problems.map((p) => ({ ...p, message: keptSecret(p.message, body(row), viewer, [option]) })), fresh };
  }

  function entryFor(row: PlanRow, option: PlanOption, ref: string): PlanConfirmPreview['entry'] {
    const r = store.request(row);
    const privatePlan = isPrivate(row);
    const lines = option.stops.filter((s) => s.kind !== 'home').map((s) => `${s.start} ${s.hidden ? 'Mystery stop' : s.title}`);
    return {
      title: privatePlan ? 'Plans' : option.title,
      start: instantOf(r.date, option.leaveAt, tz()),
      end: instantOf(r.date, option.returnAt, tz()),
      location: privatePlan ? '' : option.stops.find((s) => s.kind === 'activity')?.town ?? '',
      memberIds: privatePlan ? [row.owner_id] : r.memberIds,
      description: `${privatePlan ? '' : `${lines.join('\n')}\n\n`}Planned with Homewick (ref ${ref})`,
    };
  }

  async function confirmPreview(id: ID, version: number, optionId: ID, viewer: Viewer, req: FastifyRequest): Promise<PlanConfirmPreview> {
    if (viewer.role !== 'admin' && viewer.role !== 'adult') throw forbidden('A grown-up confirms plans to the calendar');
    const row = visible(id, viewer);
    if (row.version !== version) throw httpError(409, 'plan_changed', 'Someone changed this plan a moment ago. Here is the latest version.');
    const option = body(row).options.find((o) => o.id === optionId);
    if (!option) throw badRequest('optionId: not one of this plan’s options');
    const { problems } = await recheck(row, option, viewer, req);
    const confirmKey = newId();
    store.q.putConfirmation.run(confirmKey, row.id, version, optionId, viewer.memberId, null, 'pending', nowIso());
    return { version, optionId, entry: entryFor(row, option, confirmKey.slice(0, 8)), problems, confirmKey };
  }

  const oneAtATime = keyedQueue();

  async function asCaller(req: FastifyRequest, method: 'POST' | 'PATCH' | 'DELETE' | 'GET', url: string, payload?: object) {
    const res = await app.inject({ method, url, headers: { cookie: req.headers.cookie ?? '' }, ...(payload ? { payload } : {}) });
    let b: unknown = null;
    try { b = res.json(); } catch { b = null; }
    return { status: res.statusCode, body: b };
  }

  /**
   * Put the chosen plan on the calendar. Idempotent: the same confirm key never makes a second event, even if the
   * answer was lost after the calendar saved it (the entry carries the key's reference and is found again).
   * A failed calendar write leaves the last confirmed plan as it was.
   */
  function confirm(id: ID, input: { version: number; optionId: ID; confirmKey: string; acceptWarnings?: boolean }, viewer: Viewer, req: FastifyRequest): Promise<Plan> {
    return oneAtATime(id, async () => {
      if (viewer.role !== 'admin' && viewer.role !== 'adult') throw forbidden('A grown-up confirms plans to the calendar');
      const row = visible(id, viewer);
      const conf = store.q.confirmation.get(input.confirmKey) as { plan_id: string; version: number; option_id: string; member_id: string; event_id: string | null; state: string } | undefined;
      if (!conf || conf.plan_id !== row.id || conf.option_id !== input.optionId || conf.member_id !== viewer.memberId) throw badRequest('confirmKey: preview the calendar entry again');
      if (conf.state === 'done') return present(row, viewer); // a retry: already on the calendar
      if (row.version !== input.version || conf.version !== input.version) throw httpError(409, 'plan_changed', 'The plan changed after the preview. Preview it again.');
      const b = body(row);
      const option = b.options.find((o) => o.id === input.optionId);
      if (!option) throw badRequest('optionId: not one of this plan’s options');
      const { problems, fresh } = await recheck(row, option, viewer, req);
      if (problems.some((p) => p.blocking)) throw httpError(409, 'plan_needs_change', problems.filter((p) => p.blocking).map((p) => p.message).join(' '));
      if (problems.length && !input.acceptWarnings) throw httpError(409, 'plan_warnings', problems.map((p) => p.message).join(' '));
      const final = fresh ? { ...fresh, id: option.id, reason: option.reason, rainyAlternative: option.rainyAlternative } : option;
      const ref = input.confirmKey.slice(0, 8);
      const entry = entryFor(row, final, ref);
      const r = store.request(row);
      if (!app.services.calendar) throw httpError(503, 'calendar_unavailable', 'The calendar is not available right now');

      // A previous attempt may have reached the calendar before the answer was lost: find it by its reference.
      let eventId = conf.event_id ?? null;
      if (!eventId && conf.state === 'writing') eventId = findByRef(r.date, ref);
      store.q.setConfirmation.run(eventId, 'writing', input.confirmKey);
      const payload = { title: entry.title, allDay: false, start: entry.start, end: entry.end, memberIds: entry.memberIds, location: entry.location, description: entry.description, reminders: [60] };
      let res = (eventId ?? row.event_id) && app.services.calendar.eventExists((eventId ?? row.event_id)!) ? await asCaller(req, 'PATCH', `/api/events/${encodeURIComponent((eventId ?? row.event_id)!)}`, payload) : null;
      if (!res || res.status === 404) res = await asCaller(req, 'POST', '/api/events', payload);
      if (res.status !== 200) {
        store.q.setConfirmation.run(null, 'failed', input.confirmKey);
        const e = (res.body ?? {}) as { error?: string; message?: string };
        throw httpError(res.status >= 500 ? 502 : res.status, e.error ?? 'calendar_refused', `${e.message ?? 'The calendar would not take it'}. Your last confirmed plan is unchanged.`);
      }
      const event = res.body as CalendarEvent;
      const options = b.options.map((o) => (o.id === option.id ? final : o));
      const next = db.transaction(() => {
        store.q.setConfirmation.run(event.id, 'done', input.confirmKey);
        return update(row, { status: 'confirmed', event_id: event.id, confirmed_version: row.version + 1, confirmed_option: JSON.stringify(final), body: JSON.stringify({ ...b, options, chosenOptionId: option.id, checkedAt: nowIso() }) }, row.version);
      })();
      for (const m of r.memberIds) taste.signal(m, chosenCategories(final), 'plan');
      store.bumpMix(final.novelty);
      app.services.activity?.record({ module: 'discover', action: 'confirmed', recordType: 'discover.plan', recordId: row.id, summary: `${app.getMember(viewer.memberId!)?.name ?? 'Someone'} put a plan on the calendar`, url: `/discover/plan/${row.id}`, actor: req, adultOnly: isPrivate(row) } as never);
      return present(next, viewer);
    });
  }

  function findByRef(date: IsoDate, ref: string): ID | null {
    try {
      const occ = app.services.events?.occurrences(date, addDays(date, 1)) ?? [];
      return occ.find((e) => e.source === 'local' && e.description.includes(`(ref ${ref})`))?.id ?? null;
    } catch {
      return null;
    }
  }

  async function cancel(id: ID, removeFromCalendar: boolean, viewer: Viewer, req: FastifyRequest): Promise<Plan> {
    return oneAtATime(id, async () => {
      const row = visible(id, viewer);
      if (row.owner_id !== viewer.memberId && viewer.role !== 'admin') throw forbidden('Only the person who made the plan can cancel it');
      if (removeFromCalendar && row.event_id) {
        const res = await asCaller(req, 'DELETE', `/api/events/${encodeURIComponent(row.event_id)}`);
        if (res.status !== 200 && res.status !== 404) throw httpError(res.status, 'calendar_refused', 'The calendar would not remove the entry; the plan is unchanged.');
      }
      const next = update(row, { status: 'cancelled', event_id: removeFromCalendar ? null : row.event_id }, row.version);
      return present(next, viewer);
    });
  }

  function remove(id: ID, viewer: Viewer) {
    const row = visible(id, viewer);
    if (row.owner_id !== viewer.memberId) throw forbidden('Only the person who made the plan can delete it');
    store.q.deletePlan.run(row.id); // the calendar entry, if any, stays: it is a plan in its own right by now
    app.bus.publish('discover');
  }

  /* ─────────────────────────── After the day ─────────────────────────── */

  async function feedback(id: ID, f: PlanFeedbackInput, viewer: Viewer, req: FastifyRequest, onFeedback: (row: PlanRow, option: PlanOption, member: ID) => void): Promise<Plan> {
    const row = visible(id, viewer);
    const r = store.request(row);
    if (row.status !== 'confirmed' && row.status !== 'done' && row.status !== 'cancelled') throw httpError(409, 'not_confirmed', 'Feedback is for plans that were on the calendar');
    if (r.date > today()) throw httpError(409, 'not_yet', 'You can say how it went once the day has come');
    if (f.memory && f.memory.length > 1000) throw badRequest('memory: keep it under 1000 characters');
    if (f.albumId && !(await albumVisible(f.albumId, req))) throw badRequest('albumId: that album is not one you can see');
    const member = viewer.memberId!;
    const option = confirmedOf(row) ?? body(row).options[0];
    store.q.putFeedback.run(row.id, member, f.outcome, f.verdict ?? null, JSON.stringify(f.reasons ?? []), f.memory ?? '', f.albumId ?? null, nowIso());
    if (option) {
      const main = option.stops.find((s) => s.kind === 'activity' && s.placeId);
      const cats = chosenCategories(option);
      // A cancelled outing or one you did not go to says nothing about taste.
      if (f.outcome === 'went') {
        taste.signal(member, cats, 'went');
        if (main?.placeId) {
          if (f.verdict === 'would-return') store.q.putMark.run(member, main.placeId, 'return', JSON.stringify(cats), nowIso());
          else if (f.verdict === 'never-suggest-again') store.q.putMark.run(member, main.placeId, 'never', JSON.stringify(cats), nowIso());
          else store.q.putMark.run(member, main.placeId, 'been', JSON.stringify(cats), nowIso());
        }
        if (f.verdict === 'would-return') taste.signal(member, cats, 'return');
        if (f.verdict === 'liked-it') taste.signal(member, cats, 'liked');
        if (f.verdict === 'not-for-us') {
          // Learn why it missed: price is about price, weather about weather; only "not our thing" is about the topic.
          if (f.reasons?.includes('too-expensive')) taste.signal(member, ['price'], 'price');
          if (f.reasons?.includes('not-our-thing')) taste.signal(member, cats, 'not-for-us');
        }
      } else if (f.verdict === 'been-before' && main?.placeId) store.q.putMark.run(member, main.placeId, 'been', JSON.stringify(cats), nowIso());
      else if (f.verdict === 'never-suggest-again' && main?.placeId) store.q.putMark.run(member, main.placeId, 'never', JSON.stringify(cats), nowIso());
    }
    // Challenges follow the final answer, whichever way it went (and however many people have answered).
    if (option) onFeedback(row, option, member);
    const status = f.outcome === 'went' ? 'done' : f.outcome === 'cancelled' ? 'cancelled' : row.status;
    const next = status !== row.status ? update(row, { status }, row.version) : row;
    app.bus.publish('discover');
    return present(next, viewer);
  }

  /** Photo links are checked through the albums route as the person asking, so album visibility and deletion always apply. */
  async function albumVisible(albumId: ID, req: FastifyRequest): Promise<boolean> {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(albumId)) return false;
    const res = await asCaller(req, 'GET', `/api/albums/${encodeURIComponent(albumId)}`);
    return res.status === 200;
  }

  function list(viewer: Viewer): PlanSummary[] {
    if (!viewer.memberId || viewer.role === 'display') return [];
    return store.plans().filter((r) => canSee(r, viewer)).map((r) => ({
      id: r.id, title: titleFor(r, viewer), status: r.status, date: r.plan_date, ownerId: r.owner_id, sharedWith: shared(r), updatedAt: r.updated_at,
      feedbackDue: r.status === 'confirmed' && r.plan_date <= today() && !store.q.feedback.get(r.id, viewer.memberId!) && (store.request(r).memberIds.includes(viewer.memberId!) || r.owner_id === viewer.memberId),
    }));
  }

  async function memories(viewer: Viewer, range: 'all' | 'year', req: FastifyRequest) {
    if (!viewer.memberId || viewer.role === 'display') return [];
    const from = range === 'year' ? `${today().slice(0, 4)}-01-01` : '0000-00-00';
    const out = [];
    for (const f of store.feedbackRows(viewer.memberId)) {
      if (f.outcome !== 'went') continue;
      const row = store.plan(f.plan_id);
      if (!row || row.plan_date < from || !canSee(row, viewer)) continue;
      const option = confirmedOf(row);
      // A deleted album, or one the person can no longer see, is simply not linked.
      const albumId = f.album_id && (await albumVisible(f.album_id, req)) ? f.album_id : null;
      const secret = !revealedTo(body(row), viewer) && (isMystery(store.request(row)) || option?.stops.some((s) => s.hidden));
      const title = secret || !option ? titleFor(row, viewer) : option.title;
      out.push({ planId: row.id, date: row.plan_date, title, places: option?.stops.filter((s) => s.kind !== 'home' && !s.hidden).map((s) => s.title) ?? [], verdict: f.verdict, memory: f.memory, albumId });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
  }

  /* ─────────────────────────── Entry points ─────────────────────────── */

  async function preview(input: PlanStartInput, viewer: Viewer, req: FastifyRequest | null): Promise<Plan> {
    const { request, body: b } = await build(input, viewer, req);
    if (input.save) return present(insert(request, b, viewer), viewer);
    return previewPlan(request, b, viewer);
  }

  async function start(input: PlanStartInput, viewer: Viewer, req: FastifyRequest): Promise<Plan> {
    const { request, body: b } = await build(input, viewer, req);
    const row = insert(request, b, viewer);
    app.bus.publish('discover');
    return present(row, viewer);
  }

  function get(id: ID, viewer: Viewer): Plan {
    return present(visible(id, viewer), viewer);
  }

  async function alternatives(id: ID, optionId: ID, stopId: ID, viewer: Viewer, req: FastifyRequest) {
    const row = visible(id, viewer);
    const option = body(row).options.find((o) => o.id === optionId);
    const stop = option?.stops.find((s) => s.id === stopId);
    if (!option || !stop || stop.kind === 'home') throw badRequest('stopId: not a stop in this plan');
    const { input } = await engineInput(store.request(row), viewer, req, 'you');
    const used = new Set(option.stops.map((s) => s.placeId));
    const role = stop.kind === 'meal' ? 'meal' : 'main';
    const near = (p: PlannerPlace) => stop.latitude === null || p.latitude === null || haversineKm({ latitude: stop.latitude, longitude: stop.longitude! }, { latitude: p.latitude, longitude: p.longitude! }) <= 12;
    const alts = input.places
      .filter((p) => !used.has(p.id) && (role === 'meal' ? isMealPlace(p) : !isMealPlace(p)) && excludedBecause(p, input, role) === null && near(p))
      .slice(0, 8)
      .map((p) => ({ placeId: p.id, title: p.name, note: [p.town, p.fee === 'free' ? 'Free' : p.prices[0] ? `from ${pounds(p.prices[0].amountMinor)}` : 'Price not listed', p.indoor ? 'Indoors' : null].filter(Boolean).join(' · ') }));
    return { stopId, alternatives: alts };
  }

  function settingsFor(): PlannerSettings {
    return settings();
  }

  function saveSettings(patch: Partial<PlannerSettings>) {
    store.saveSettings({ ...settings(), ...patch });
    app.bus.publish('discover');
  }

  /**
   * Things to do (Ember's find_things_to_do): ranked candidates from the place cache and Discover's events, for the
   * party going (the household, or just the person asking, plus any guests). Members' ages come from their
   * birthdays here and never leave this function: the result says only whether something suits the ages.
   */
  async function things(input: ThingsQuery & { people?: 'household' | 'me'; adults?: number; children?: number; maxTravelMinutes?: number; transport?: PlanRequest['transport'] }, viewer: Viewer): Promise<ThingsResult & { from: IsoDate; to: IsoDate; hasHome: boolean; weather: { date: IsoDate; summary: string; rainChance: number | null }[]; party: { adults: number; children: number } }> {
    if (viewer.role === 'display' || !viewer.memberId) throw forbidden('Sign in as a member');
    const t = today();
    const from = input.from < t ? t : input.from;
    const to = input.to < from ? from : input.to > addDays(from, 13) ? addDays(from, 13) : input.to;
    const s = settings();
    const profile = taste.explicitOf(viewer.memberId);
    const transport = input.transport ?? profile?.transport ?? s.defaultTransport;
    const minutes = input.maxTravelMinutes ?? profile?.maxTravelMinutes ?? s.defaultMaxTravelMinutes;
    const maxKm = reachKm(minutes + 5, transport) + 2;
    const everyone = input.people !== 'me' && viewer.role !== 'child';
    const memberIds = everyone ? app.listMembers().map((m) => m.id) : [viewer.memberId];
    const pt = party({ date: from, memberIds, guests: { adults: 0, children: 0, childAges: [] } } as unknown as PlanRequest);
    // A headcount the person gave ("four of us", "me and the kids") overrides the household's: unknown ages stay unknown (-1).
    if (input.adults !== undefined) pt.adults = input.adults;
    else if (!everyone && viewer.role === 'child') pt.adults = 0;
    if (input.children !== undefined) pt.childAges = [...pt.childAges.slice(0, input.children), ...Array(Math.max(0, input.children - pt.childAges.length)).fill(-1)];
    const origin = homeOrigin();
    const places: PlannerPlace[] = [];
    if (app.config.demo) places.push(...demoPlaces(new Date()));
    else if (origin && entitled(app, 'discover.localIntegrations')) places.push(...(deps.regionalPlaces?.(origin, maxKm) ?? []));
    // Catalogue listings carry every showing; Discover keeps one event per listing: join them by the source link.
    const showings = new Map<string, string[]>();
    for (const p of places) {
      if (p.kind !== 'event' || !p.event?.performances?.length) continue;
      const link = deps.events.store.link(catalogueSourceId(p.provider), p.id);
      if (link) showings.set(link.eventId, [...(showings.get(link.eventId) ?? []), ...p.event.performances]);
    }
    const events: EventInput[] = [];
    try {
      for (const e of deps.events.list({ from, to, includeCancelled: false }, { role: viewer.role, memberId: viewer.memberId }).events) {
        const sids = e.sources.map((x) => x.sourceId);
        events.push({
          event: e,
          ai: sids.length > 0 && sids.every((x) => app.providers.sourceAllowsAi(x)),
          picks: sids.length > 0 && sids.every((x) => app.providers.sourceAllowsAiPicks(x)),
          credits: e.credits ?? [],
          ...(showings.has(e.id) ? { performances: showings.get(e.id) } : {}),
        });
      }
    } catch (err) {
      app.log.warn({ err: (err as Error).message }, 'things: local events unavailable');
    }
    const dates: IsoDate[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
    const weather = new Map<IsoDate, { rainChance: number | null; summary: string }>();
    const holidays = new Set<IsoDate>();
    for (const d of dates) {
      const w = await weatherFor(d);
      if (w && !w.stale) weather.set(d, { rainChance: w.rainChance, summary: w.summary });
      if (await isBankHoliday(d)) holidays.add(d);
    }
    const result = rankThings({ ...input, from, to }, {
      places,
      events,
      origin: origin ?? { latitude: 0, longitude: 0 },
      maxKm: origin ? maxKm : 0,
      transport,
      party: pt,
      weather,
      bankHolidays: holidays,
      taste: taste.group(memberIds, Math.floor(Date.parse(from) / 86_400_000), viewer.memberId),
      today: t,
      nowMinutes: minutesOf(localTime(tz())),
      timezone: tz(),
    });
    // Head counts only (never ages or birthdays), so Ember needs no separate look at the family list.
    return { ...result, from, to, hasHome: !!origin, weather: [...weather].map(([date, w]) => ({ date, ...w })), party: { adults: pt.adults, children: pt.childAges.length } };
  }

  /** For Ember: words to describe a plan, with listing details only where the provider allows AI use. */
  function forModel(p: Plan) {
    return p.options.map((o) => ({
      title: o.stops.some((s) => s.kind !== 'home' && !s.details.aiAllowed) ? 'A plan with local listings (details shown in the app)' : o.title,
      why: o.reason,
      leave: o.leaveAt,
      home: o.returnAt,
      total: `${pounds(o.money.confirmedMinor + o.money.estimatedMinor)}${o.money.estimatedMinor ? ' (includes estimates)' : ''}`,
      unknownCosts: o.money.unknown.length,
      budget: o.money.withinBudget,
      stops: o.stops.filter((s) => s.kind !== 'home').map((s) => (s.details.aiAllowed && !s.hidden ? `${s.start} ${s.title}` : `${s.start} a stop from local listings`)),
      toCheck: o.checks.slice(0, 3).filter((c) => o.stops.every((s) => s.details.aiAllowed || !c.includes(s.title))),
    }));
  }

  return {
    store, taste, preview, start, get, list, edit, undo, share, vote, confirmPreview, confirm, cancel, remove, feedback, memories, alternatives,
    settings: settingsFor, saveSettings, forModel, magicWindow, busy, today, tz, homeOrigin, resolve, clockWords, weekday, things,
  };
}

export type Planner = ReturnType<typeof createPlanner>;
