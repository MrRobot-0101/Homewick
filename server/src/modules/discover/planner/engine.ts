/**
 * The planner engine: pure, deterministic, synchronous. Same input, same plans.
 *
 * 1. Hard constraints first (closed, out of season, too far, over budget, dogs, step-free access, age, indoors,
 *    exclusions, vetoes). These are never relaxed automatically.
 * 2. Build a timeline for each feasible main activity: leave time, travel each way, opening hours, a timed event's
 *    start, a meal stop if the day spans a mealtime, an optional second stop, buffers, home by the end of the window.
 * 3. Cost it for the actual party in pence (confirmed, estimated, unknown).
 * 4. Rank (taste, novelty, weather, distance, cost, evidence quality, modes) and choose up to three distinct plans.
 *    Sparse results give fewer plans, never padding.
 * 5. If nothing fits, find the smallest useful change for the household to choose, plus clearly labelled fallbacks.
 */
import type { PlanCostLine, PlanNoFit, PlanOption, PlanRequest, PlanStop, PlanTravelLeg, PlanWeather, PlanTravelMode } from '@homewick/shared';
import { createHash } from 'node:crypto';
import { addDays, zonedToUtc } from '../../../core/util.js';
import { entryCost, faresCost, fuelCost, mealCost, parkingCost, partySize, pounds, summarise, type Party } from './costs.js';
import { clock, fitWithin, hoursNote, hoursOn, minutesOf, planningHours, type DayHours } from './hours.js';
import { CATEGORY_LABEL, GENTLE, isMealPlace, WALKING, type PlannerPlace } from './model.js';
import { MIN_DAY_OUT_MINUTES, type ModeEffects } from './modes.js';
import { dayOutScore, EVENING_MEAL_END, eveningMealPlace, hasLittleOnes, hygienePoints, isDayOutPlace, qualityScore } from './things.js';
import { directionsUrl, estimateLeg, type Point } from './travel.js';

export interface GroupTaste {
  /** Category → weight 0..20 for the party, from authorised preferences only. */
  weights: Record<string, number>;
  /** Categories liked by the party (for the explanation). */
  shared: string[];
  /** Place ids someone going has said never to suggest again. Who said it is never kept here. */
  vetoes: Set<string>;
  /** Categories someone going has excluded. */
  vetoCategories: Set<string>;
  beenBefore: Set<string>;
  wouldReturn: Set<string>;
  /** 0 (none) to 1: how much "too expensive" feedback should push cheaper choices. */
  priceSensitivity: number;
  foodDislikes: string[];
}

export interface EngineInput {
  request: PlanRequest;
  party: Party;
  /** Names of members going, for "You both". */
  goingCount: number;
  wholeHousehold: boolean;
  places: PlannerPlace[];
  timezone: string;
  dayName: string;
  isBankHoliday: boolean;
  weather: PlanWeather | null;
  taste: GroupTaste;
  effects: ModeEffects;
  pencePerMile: number;
  /** Where the end of the window came from, for the explanation. */
  windowEndSource: 'calendar' | 'you' | 'default';
  /** For today: nothing starts before this (local minutes). */
  earliestStart: number | null;
  /** Stable seed for tie-breaks: household, date and request. */
  seed: string;
  /** Places with a verified offer that matches the party (deal hunter). */
  verifiedDeals: Map<string, { saving: string; url: string | null }>;
  /** Timed events that happen at a place (a flying display at a wildlife park), by place id. */
  linked?: Map<string, PlannerPlace[]>;
  now: Date;
}

export interface EngineResult {
  options: PlanOption[];
  noFit: PlanNoFit | null;
  /** All feasible options before choosing three (for edits and alternatives). */
  pool: Built[];
}

export interface Built {
  option: PlanOption;
  score: number;
  main: PlannerPlace;
  sequence: PlannerPlace[];
}

const BUFFER = 10;
const MEAL_MAX_FROM_MAIN = 20;
const EXTRA_MAX_FROM_LAST = 20;

const hash = (s: string): number => parseInt(createHash('sha256').update(s).digest('hex').slice(0, 8), 16);
const point = (p: PlannerPlace): Point | null => (p.latitude === null || p.longitude === null ? null : { latitude: p.latitude, longitude: p.longitude });

export function stopId(planSeed: string, placeId: string, slot: number): string {
  return 's' + createHash('sha256').update(`${planSeed}|${placeId}|${slot}`).digest('hex').slice(0, 12);
}

/* ─────────────────────────────── Hard constraints ─────────────────────────────── */

export function localDateOf(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}
export function localMinutesOf(iso: string, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

export function hoursFor(p: PlannerPlace, input: EngineInput): DayHours {
  return hoursOn(p.openingHours, input.request.date, input.isBankHoliday);
}

/** Why a place cannot be part of this plan, or null when it can. */
export function excludedBecause(p: PlannerPlace, input: EngineInput, role: 'main' | 'meal' | 'extra'): string | null {
  const { request, party, taste, effects } = input;
  const r = request.requirements;
  if (p.kind === 'lead') return 'a lead, not a place';
  if (p.kind === 'at-home') return effects.atHomeOnly ? null : 'at home';
  if (effects.atHomeOnly) return 'staying at home';
  if (p.status !== 'open') return p.status === 'temporarily-closed' ? 'temporarily closed' : p.status;
  if (request.exclusions.includes(p.id) || p.categories.some((c) => request.exclusions.includes(c))) return 'excluded';
  if (taste.vetoes.has(p.id) || p.categories.some((c) => taste.vetoCategories.has(c))) return 'not for someone going';
  if (role === 'meal' && taste.foodDislikes.some((d) => p.name.toLowerCase().includes(d.toLowerCase()))) return 'food someone dislikes';
  if (role === 'meal' && ['0', '1', 'Improvement Required'].includes(p.extras?.hygiene?.rating ?? '')) return 'low food hygiene rating';
  const month = Number(request.date.slice(5, 7));
  if (p.seasonalMonths && p.seasonalMonths.length && !p.seasonalMonths.includes(month)) return 'out of season';
  if (p.season && (request.date < p.season.from || request.date > p.season.to)) return 'not on that date';
  if (p.event) {
    const day = p.event.allDay ? p.event.start.slice(0, 10) : localDateOf(p.event.start, input.timezone);
    const last = p.event.end ? (p.event.allDay ? p.event.end.slice(0, 10) : localDateOf(p.event.end, input.timezone)) : day;
    if (request.date < day || request.date > last) return 'not on that date';
  }
  const hours = hoursFor(p, input);
  if (hours.known && !hours.intervals.length) return `closed on ${input.dayName}`;
  if (r.dog && p.dogs !== 'yes' && p.dogs !== 'leashed') return p.dogs === 'no' ? 'no dogs' : 'dog policy not known';
  if (r.stepFree && p.wheelchair !== 'yes' && p.wheelchair !== 'limited') return 'step-free access not confirmed';
  if (r.indoorOnly && p.indoor !== true) return 'not indoors';
  if (r.lessWalking && role !== 'meal' && p.categories.some((c) => WALKING.has(c)) && !p.categories.includes('accessible-route')) return 'too much walking';
  if (p.ageMin !== null && party.childAges.some((a) => a < 0 || a < p.ageMin!)) return `for ages ${p.ageMin} and over`;
  if (effects.adultsOnly && party.childAges.length) return 'grown-ups only';
  if (effects.freeEntryOnly && role !== 'meal' && p.fee !== 'free') return 'not free';
  if (effects.beenThereOnly && role === 'main' && !taste.wouldReturn.has(p.id) && !taste.beenBefore.has(p.id)) return 'not somewhere you have been';
  if (point(p) === null) return 'no location';
  return null;
}

/* ─────────────────────────────── Timelines ─────────────────────────────── */

function legLimit(input: EngineInput): number {
  return input.request.maxTravelMinutes ?? 45;
}

function legTo(from: Point, to: Point, mode: PlanTravelMode): PlanTravelLeg {
  return estimateLeg(from, to, mode);
}

function visitMinutes(p: PlannerPlace, input: EngineInput, role: 'main' | 'meal' | 'extra'): number {
  const { min, max } = p.typicalMinutes;
  const short = input.effects.shorterVisits || input.request.requirements.lessWalking;
  // A proper day out: the main attraction gets a full visit, at least three hours (0.9.4).
  if (role === 'main' && input.effects.dayOut && !p.event && !short) return Math.max(180, Math.round(max / 15) * 15);
  const raw = role === 'extra' || short ? min : (min + max) / 2;
  return Math.max(15, Math.round(raw / 15) * 15);
}

/** The evening: the window starts at five or later (tonight, date night). */
export const isEvening = (input: EngineInput): boolean => !!input.request.window && minutesOf(input.request.window.start) >= 17 * 60;

/**
 * Start times (local minutes) of a timed event on the plan's day, from the listing: every showing that day when the
 * catalogue lists them; otherwise its first showing (on its first day) or its last (on its last day). On a day in
 * between, with no list of showings, the time is not known and the event is not planned (0.9.4: never the first
 * showing's time on another day).
 */
export function showingsOn(p: PlannerPlace, input: EngineInput): number[] {
  const e = p.event;
  if (!e || e.allDay) return [];
  const date = input.request.date;
  if (e.performances?.length) {
    return [...new Set(e.performances.filter((t) => localDateOf(t, input.timezone) === date).map((t) => localMinutesOf(t, input.timezone)))].sort((a, b) => a - b);
  }
  if (localDateOf(e.start, input.timezone) === date) return [localMinutesOf(e.start, input.timezone)];
  if (e.end && localDateOf(e.end, input.timezone) === date) return [localMinutesOf(e.end, input.timezone)];
  return [];
}

/** Hours to plan a place with: the source's, or the daytime only when they (or the closing time) are not listed. */
function plannedHours(p: PlannerPlace, hours: DayHours, input: EngineInput, role: 'main' | 'meal' | 'extra') {
  const outdoors = p.indoor !== true;
  return planningHours(hours, input.request.date, outdoors, role === 'meal' && eveningMealPlace(p) ? EVENING_MEAL_END : undefined);
}

interface Slot {
  place: PlannerPlace;
  role: 'main' | 'meal' | 'extra';
}

type Timeline = { ok: true; option: PlanOption; leaveAt: number; returnAt: number } | { ok: false; why: string };

/** Lay a sequence out in time and cost it. Every constraint the household gave is checked here. */
export function buildTimeline(slots: Slot[], input: EngineInput, planSeed: string, keepIds?: (string | undefined)[]): Timeline {
  const { request } = input;
  const origin: Point = { latitude: request.origin.latitude, longitude: request.origin.longitude };
  const windowStart = Math.max(minutesOf(request.window.start), input.earliestStart ?? 0);
  const windowEnd = minutesOf(request.window.end);
  const limit = legLimit(input);
  const mode = request.transport;

  const stops: PlanStop[] = [];
  const costLines: PlanCostLine[] = [];
  const uncertainty = new Set<string>();
  const checks: string[] = [];
  let travelKm = 0;
  let t = windowStart;
  let here = origin;
  let leaveAt: number | null = null;

  for (let i = 0; i < slots.length; i++) {
    const { place, role } = slots[i]!;
    const at = point(place)!;
    const leg = legTo(here, at, mode);
    if (i === 0 && leg.minutes > limit) return { ok: false, why: `${place.name} is about ${leg.minutes} minutes away, over your ${limit}` };
    if (i === 0 && request.meetArea) {
      const other = legTo({ latitude: request.meetArea.latitude, longitude: request.meetArea.longitude }, at, mode);
      if (other.minutes > limit) return { ok: false, why: `${place.name} is too far from ${request.meetArea.label}` };
    }
    if (i > 0 && leg.minutes > (role === 'meal' ? MEAL_MAX_FROM_MAIN : EXTRA_MAX_FROM_LAST) + 10) return { ok: false, why: 'stops too far apart' };
    if (leg.basis === 'estimate' && leg.mode !== 'walk' && i === 0 && leg.minutes >= limit * 0.85) uncertainty.add(`The journey to ${place.name} is an estimate close to your ${limit}-minute limit`);
    travelKm += leg.km;

    const hours = hoursFor(place, input);
    const planned = plannedHours(place, hours, input, role);
    const length = visitMinutes(place, input, role);
    let start: number;
    let end: number;
    if (place.event && !place.event.allDay) {
      // The showing on the day that can be reached in time (the listing's own times, never a guess).
      const times = showingsOn(place, input);
      if (!times.length) return { ok: false, why: `no showing time is listed for ${place.name} on ${input.dayName}` };
      const ready = (i === 0 ? windowStart : t) + leg.minutes + BUFFER;
      const pick = times.find((m) => m >= ready);
      if (pick === undefined) return { ok: false, why: `${place.name} starts at ${clock(times[times.length - 1]!)}, too soon to get there` };
      start = pick;
      const listedEnd = place.event.end && !place.event.performances?.length && localDateOf(place.event.end, input.timezone) === input.request.date ? localMinutesOf(place.event.end, input.timezone) : null;
      end = listedEnd !== null && listedEnd > start ? listedEnd : start + length;
      if (i === 0) leaveAt = Math.max(windowStart, start - BUFFER - leg.minutes - 5);
    } else {
      const earliest = (i === 0 ? windowStart : t) + leg.minutes;
      const show = linkedShow(place, input);
      let fit = fitWithin(planned, earliest, length);
      if (show && fit) {
        // Plan the visit round the show: arrive in time for it and stay until it ends.
        const covers = fit.start <= show.start - BUFFER && fit.end >= show.end + 15;
        if (!covers && fit.start <= show.start - BUFFER) {
          const end2 = Math.max(fit.end, show.end + 15);
          const stretched = fitWithin(planned, fit.start, end2 - fit.start);
          if (stretched) fit = stretched;
        }
      }
      if (!fit) {
        // A shorter visit before closing still counts, if it is at least the shortest sensible visit.
        const short = fitWithin(planned, earliest, Math.max(30, place.typicalMinutes.min));
        if (!short) return { ok: false, why: planned.assumed ? `${place.name}'s opening hours are not listed, so it is only planned in the daytime` : `${place.name} is not open long enough after you arrive` };
        start = short.start;
        end = short.end;
      } else {
        start = fit.start;
        end = fit.end;
      }
      if (i === 0) leaveAt = Math.max(windowStart, start - leg.minutes);
    }
    if (i > 0 && start < t + leg.minutes) start = t + leg.minutes; // never earlier than you can arrive
    if (end <= start) end = start + length;
    t = end + BUFFER;

    const id = keepIds?.[i] ?? stopId(planSeed, place.id, i);
    const stop = makeStop(id, place, role, start, end, leg, hours, input, planned.assumed);
    const show = linkedShow(place, input);
    if (show) {
      const sees = start <= show.start - BUFFER + 1 && end >= show.end;
      if (sees) stop.checks.unshift(`${show.place.name} at ${clock(show.start)}${show.place.event?.priceIncluded ? ' (included with entry)' : ''}: check the time on the day`);
      else uncertainty.add(`This visit misses ${show.place.name} at ${clock(show.start)}`);
    }
    stops.push(stop);
    if (role === 'meal') costLines.push(mealCost(place, input.party, id));
    else costLines.push(...entryCost(place, input.party, id));
    if (mode === 'car' && (i === 0 || haversineFar(here, at))) {
      const parking = parkingCost(place, id);
      if (parking) costLines.push(parking);
    }
    checks.push(...stops[stops.length - 1]!.checks);
    here = at;
  }

  const home = legTo(here, origin, mode);
  travelKm += home.km;
  const returnAt = t - BUFFER + home.minutes;
  if (stops.some((s) => s.details.hoursNote.startsWith('Opening hours not listed') || s.details.hoursNote.includes('closing time not listed'))) uncertainty.add('Some opening hours are not listed: those stops are planned in the daytime only');
  if (home.minutes > limit + 5) return { ok: false, why: 'too far to get home in your journey limit' };
  if (returnAt + BUFFER > windowEnd) return { ok: false, why: `you would be home at ${clock(returnAt)}, after ${request.window.end}` };

  if (mode === 'car') costLines.push(fuelCost(travelKm, input.pencePerMile));
  else if (mode === 'public-transport') costLines.push(faresCost(input.party));
  const money = summarise(costLines, request.budgetMinor);
  if (money.withinBudget === 'no') return { ok: false, why: `about ${pounds(money.confirmedMinor + money.estimatedMinor)}, over your ${pounds(request.budgetMinor!)}` };

  if (stops.some((s) => s.travelFromPrevious?.basis === 'estimate')) uncertainty.add('Journey times are estimates from distance, not a route');
  if (money.unknown.length) uncertainty.add(`${money.unknown.length === 1 ? 'One cost is' : `${money.unknown.length} costs are`} not known`);
  if (input.weather?.stale) uncertainty.add('The forecast is old or far ahead: check it nearer the day');
  if (stops.some((s) => s.details.freshness === 'stale')) uncertainty.add('Some details have not been checked recently');

  const homeStop: PlanStop = {
    id: stopId(planSeed, 'home', 99),
    kind: 'home',
    placeId: null,
    title: request.origin.kind === 'trip' ? `Back to ${request.origin.label}` : 'Home',
    category: null,
    start: clock(returnAt),
    end: clock(returnAt),
    travelFromPrevious: home,
    town: null,
    latitude: null,
    longitude: null,
    locked: false,
    details: emptyDetails(),
    checks: [],
    hidden: false,
  };
  const main = slots.find((s) => s.role === 'main')!.place;
  const option: PlanOption = {
    id: 'o' + createHash('sha256').update(`${planSeed}|${slots.map((s) => s.place.id).join('>')}`).digest('hex').slice(0, 10),
    title: main.name,
    reason: '',
    leaveAt: clock(leaveAt ?? windowStart),
    returnAt: clock(returnAt),
    stops: [...stops, homeStop],
    money,
    weather: input.weather,
    rainyAlternative: null,
    checks: [...new Set(checks)].slice(0, 8),
    uncertainty: [...uncertainty],
    novelty: 'related',
  };
  return { ok: true, option, leaveAt: leaveAt ?? windowStart, returnAt };
}

function linkedShow(place: PlannerPlace, input: EngineInput): { place: PlannerPlace; start: number; end: number } | null {
  const ev = input.linked?.get(place.id)?.find((e) => e.event && !e.event.allDay && e.status === 'open' && localDateOf(e.event.start, input.timezone) === input.request.date);
  if (!ev?.event) return null;
  const start = localMinutesOf(ev.event.start, input.timezone);
  return { place: ev, start, end: ev.event.end ? localMinutesOf(ev.event.end, input.timezone) : start + 45 };
}

/** Free outdoor places with no hours (a beach, a wood, a promenade) are open access. */
function openAccess(p: PlannerPlace): boolean {
  return p.fee === 'free' && p.indoor !== true && p.categories.some((c) => WALKING.has(c) || c === 'accessible-route' || c === 'stargazing' || c === 'picnic');
}

function haversineFar(a: Point, b: Point): boolean {
  return estimateLeg(a, b, 'walk').km > 0.8;
}

function emptyDetails(): PlanStop['details'] {
  return {
    openingHours: null, hoursNote: '', parking: null, access: null, dogs: null, indoor: null, website: null, bookingUrl: null,
    directionsUrl: null, evidenceUrl: null, attribution: null, source: 'Homewick', lastCheckedAt: null, freshness: 'unknown', aiAllowed: true, speechAllowed: true,
  };
}

function makeStop(id: string, p: PlannerPlace, role: Slot['role'], start: number, end: number, leg: PlanTravelLeg, hours: DayHours, input: EngineInput, assumedHours = false): PlanStop {
  const at = point(p);
  const checks: string[] = [];
  if (p.event && !p.event.allDay) checks.push(`Check the start time of ${p.name} on the day`);
  else if (!hours.known && !openAccess(p)) checks.push(`Check opening hours for ${p.name}`);
  else if (hours.closeUnknown) checks.push(`Check closing time for ${p.name}`);
  if (hours.holidayUncertain) checks.push(`Bank holiday hours at ${p.name} may differ`);
  if (p.bookingUrl || (p.event && p.fee === 'paid')) checks.push(`Book or check tickets for ${p.name}`);
  if (input.request.transport === 'car' && p.parking.available === null) checks.push(`Check parking near ${p.name}`);
  if (input.request.requirements.stepFree && p.wheelchair === 'limited') checks.push(`Ask ${p.name} about step-free access`);
  if (input.request.requirements.dog && p.dogs === 'leashed') checks.push(`Dogs on leads at ${p.name}`);
  if (p.season) checks.push(`Check dates for ${p.name} on the official listing`);
  if (p.fee === 'unknown') checks.push(`Check prices at ${p.name}`);
  const access = p.wheelchair === 'yes' ? 'Step-free access' : p.wheelchair === 'limited' ? 'Some step-free access' : p.wheelchair === 'no' ? 'Not step-free' : null;
  const dogs = p.dogs === 'yes' ? 'Dogs welcome' : p.dogs === 'leashed' ? 'Dogs on leads' : p.dogs === 'no' ? 'No dogs' : null;
  const parking = p.parking.available === false ? 'No parking on site' : p.parking.available ? (p.prices.some((x) => x.basis === 'parking') ? 'Pay parking' : 'Parking (charge not listed)') : null;
  return {
    id,
    kind: role === 'meal' ? 'meal' : 'activity',
    placeId: p.id,
    title: p.name,
    category: p.categories[0] ?? null,
    start: clock(start),
    end: clock(end),
    travelFromPrevious: leg,
    town: p.town,
    latitude: at?.latitude ?? null,
    longitude: at?.longitude ?? null,
    locked: false,
    details: {
      openingHours: p.openingHours,
      hoursNote: p.event && !p.event.allDay
        ? `Starts ${clock(start)}`
        : !hours.known && openAccess(p)
          ? 'Open access outdoors; go in daylight'
          : assumedHours && !hours.known
            ? `Opening hours not listed: planned for the daytime only; check before you go`
            : hoursNote(hours, input.dayName),
      parking,
      access,
      dogs,
      indoor: p.indoor,
      website: p.website,
      bookingUrl: p.bookingUrl,
      directionsUrl: at ? directionsUrl(at, input.request.transport) : null,
      evidenceUrl: p.evidenceUrl,
      attribution: p.rights.attribution,
      source: p.providerLabel,
      lastCheckedAt: p.lastCheckedAt,
      freshness: p.freshness,
      aiAllowed: p.rights.aiSummaries,
      speechAllowed: p.rights.spokenBriefings,
      eventId: p.listingId ?? (p.kind === 'event' && p.id.startsWith('event:') ? p.id.slice(6) : null),
    },
    checks,
    hidden: false,
  };
}

/* ─────────────────────────────── Composing a day ─────────────────────────────── */

function wantsMeal(input: EngineInput): 'lunch' | 'dinner' | null {
  const { request } = input;
  const start = minutesOf(request.window.start);
  const end = minutesOf(request.window.end);
  if (request.requirements.meal === false) return null;
  const spansLunch = start <= 12 * 60 + 30 && end >= 14 * 60;
  const spansDinner = start <= 18 * 60 + 30 && end >= 20 * 60 && start >= 15 * 60;
  if (request.requirements.meal === true) return spansDinner && !spansLunch ? 'dinner' : 'lunch';
  if (spansLunch && end - start >= 4 * 60) return 'lunch';
  if (spansDinner && input.effects.adultsOnly) return 'dinner';
  return null;
}

function mealChoices(near: PlannerPlace, input: EngineInput, exclude: Set<string>): PlannerPlace[] {
  const at = point(near)!;
  return input.places
    .filter((p) => isMealPlace(p) && !exclude.has(p.id) && excludedBecause(p, input, 'meal') === null)
    .map((p) => ({ p, leg: estimateLeg(at, point(p)!, input.request.transport) }))
    .filter((x) => x.leg.minutes <= MEAL_MAX_FROM_MAIN)
    .map((x) => ({ ...x, rank: mealRank(x.p, input, x.leg) }))
    .sort((a, b) => a.rank - b.rank || a.p.id.localeCompare(b.p.id))
    .map((x) => x.p);
}

/** Lower is better: price (when money matters), the hop from the main stop, and parking we cannot vouch for. */
export function mealRank(p: PlannerPlace, input: EngineInput, leg: PlanTravelLeg): number {
  const price = p.prices.find((x) => x.basis === 'person' || x.basis === 'adult')?.amountMinor ?? 1500;
  const cheap = input.effects.preferCheap || input.request.budgetMinor !== null ? price / 100 : price / 400;
  const walk = leg.mode === 'walk';
  const parking = !walk && input.request.transport === 'car' && p.parking.available === null ? 3 : 0;
  // Food hygiene (FSA) and, with little ones, high chairs: from the catalogue's open data where it has them.
  const quality = hygienePoints(p) / 2 + (hasLittleOnes(input.party) && p.extras?.facilities.highchair ? 2 : 0);
  return cheap + leg.minutes / 3 + parking - Math.min(6, input.taste.weights.food ?? 0) - quality + (hash(input.seed + p.id) % 3);
}

function extraChoices(after: PlannerPlace, input: EngineInput, exclude: Set<string>): PlannerPlace[] {
  const at = point(after)!;
  const mainGroup = after.categories.some((c) => WALKING.has(c) || c === 'accessible-route');
  return input.places
    .filter((p) => !exclude.has(p.id) && !isMealPlace(p) && !p.event && excludedBecause(p, input, 'extra') === null)
    .filter((p) => p.fee === 'free' || (p.prices.find((x) => x.basis === 'adult' || x.basis === 'person')?.amountMinor ?? Infinity) <= 600)
    .filter((p) => p.typicalMinutes.min <= 90)
    .filter((p) => p.categories.some((c) => WALKING.has(c) || c === 'accessible-route') !== mainGroup)
    .map((p) => ({ p, leg: estimateLeg(at, point(p)!, input.request.transport) }))
    .filter((x) => x.leg.minutes <= EXTRA_MAX_FROM_LAST)
    .sort((a, b) => scorePlace(b.p, input) - scorePlace(a.p, input) || a.p.id.localeCompare(b.p.id))
    .map((x) => x.p);
}

/** Lay out one day around a main activity: with a meal where it fits, then a second stop if there is time. */
export function composeAround(main: PlannerPlace, input: EngineInput, planSeed: string): Timeline & { sequence?: PlannerPlace[] } {
  const base = buildTimeline([{ place: main, role: 'main' }], input, planSeed);
  if (!base.ok) return base;
  let best: (Timeline & { ok: true }) = base;
  let sequence = [main];
  const meal = wantsMeal(input);
  let mealNote: string | null = null;
  if (meal) {
    const used = new Set([main.id]);
    const target = meal === 'lunch' ? 12 * 60 + 30 : 19 * 60;
    let found = false;
    for (const m of mealChoices(main, input, used).slice(0, 6)) {
      // Eat after if the activity ends near the mealtime, before if it starts after it.
      const before = minutesOf(base.option.stops[0]!.start) >= target;
      const order: Slot[] = before ? [{ place: m, role: 'meal' }, { place: main, role: 'main' }] : [{ place: main, role: 'main' }, { place: m, role: 'meal' }];
      const tl = buildTimeline(order, input, planSeed);
      if (tl.ok) {
        best = tl;
        sequence = order.map((o) => o.place);
        found = true;
        break;
      }
    }
    if (!found) mealNote = meal === 'lunch' ? 'No lunch stop fits nearby: take a picnic or eat on the way' : 'No dinner stop fits nearby';
  }
  const spare = minutesOf(input.request.window.end) - best.returnAt;
  if (spare >= 100 && !input.effects.shorterVisits && input.request.requirements.meal !== false) {
    const used = new Set(sequence.map((p) => p.id));
    for (const x of extraChoices(sequence[sequence.length - 1]!, input, used).slice(0, 4)) {
      const slots: Slot[] = [...sequence.map((p) => ({ place: p, role: (p === main ? 'main' : isMealPlace(p) ? 'meal' : 'extra') as Slot['role'] })), { place: x, role: 'extra' }];
      const tl = buildTimeline(slots, input, planSeed);
      if (tl.ok) {
        best = tl;
        sequence = slots.map((s) => s.place);
        break;
      }
    }
  }
  if (mealNote) best.option.uncertainty.push(mealNote);
  return { ...best, sequence };
}

/* ─────────────────────────────── Ranking ─────────────────────────────── */

export function scorePlace(p: PlannerPlace, input: EngineInput): number {
  const { taste, effects, request, weather } = input;
  let s = 50;
  for (const c of p.categories) s += Math.min(20, taste.weights[c] ?? 0) * 0.6 + (effects.categoryBoost[c] ?? 0);
  const novelty = effects.novelty ?? request.novelty;
  const been = taste.beenBefore.has(p.id) || taste.wouldReturn.has(p.id);
  if (novelty === 'new') s += been ? -12 : 8;
  else if (novelty === 'familiar') s += taste.wouldReturn.has(p.id) ? 12 : been ? 6 : 0;
  else if (taste.wouldReturn.has(p.id)) s += 4;
  if (weather && weather.rainChance !== null) {
    if (weather.rainChance >= 60) s += p.indoor ? 12 : p.indoor === false ? -15 : -4;
    else if (weather.rainChance < 20 && p.indoor === false) s += 4;
  }
  if (effects.hiddenGems) {
    const big = p.prices.some((x) => x.basis === 'adult' && x.amountMinor >= 1200);
    s += big ? -8 : 4;
  }
  if (effects.preferTimed && p.event && !p.event.allDay) s += 10;
  if (effects.preferEnding && (p.season || p.event)) s += 8;
  if (effects.preferDeals && input.verifiedDeals.has(p.id)) s += 12;
  if (request.requirements.avoidCrowds && p.categories.some((c) => c === 'woodland' || c === 'heritage' || c === 'scenic')) s += 3;
  if (p.freshness === 'stale') s -= 4;
  // Shared with Ember's find_things_to_do (things.ts): hygiene, notable attractions, family facilities, and for a day
  // out how much of one the place is (dayOutScore).
  const dayOut = effects.dayOut || request.modes.some((m) => m === 'worth-the-drive' || m === 'road-trip' || m === 'mystery-day-out' || m === 'new-to-the-area');
  s += qualityScore(p, input.party, { dayOut });
  if (effects.dayOut) s += dayOutScore(p) * 0.8 + (p.event ? -10 : 0);
  if (!p.openingHours && !p.event && p.fee !== 'free') s -= 2;
  // The evening: something with a set time that night, or somewhere known to be open, beats a guess (0.9.4).
  if (isEvening(input)) {
    if (p.event && !p.event.allDay) s += 15;
    else if (hoursFor(p, input).known && !hoursFor(p, input).closeUnknown) s += 6;
  } else if (p.event && !p.event.allDay) s += 3;
  if (p.fee === 'unknown') s -= 3;
  if (effects.preferCheap || taste.priceSensitivity > 0) {
    const adult = p.prices.find((x) => x.basis === 'adult' || x.basis === 'person')?.amountMinor ?? (p.fee === 'free' ? 0 : 1000);
    s -= (adult / 100) * (effects.preferCheap ? 0.8 : 0.4 * taste.priceSensitivity);
  }
  s += hash(input.seed + p.id) % 5;
  return s;
}

function scoreBuilt(b: { option: PlanOption; main: PlannerPlace }, input: EngineInput): number {
  let s = scorePlace(b.main, input);
  const firstLeg = b.option.stops[0]?.travelFromPrevious?.minutes ?? 0;
  s += input.effects.distanceWeight * firstLeg;
  const total = b.option.money.confirmedMinor + b.option.money.estimatedMinor;
  if (input.request.budgetMinor) s += ((input.request.budgetMinor - total) / input.request.budgetMinor) * 6;
  if (b.option.money.withinBudget === 'uncertain') s -= 4;
  s -= b.option.money.unknown.length * 1.5;
  if (b.option.stops.some((x) => x.kind === 'meal')) s += 2;
  return s;
}

function noveltyClass(p: PlannerPlace, taste: GroupTaste): PlanOption['novelty'] {
  if (taste.beenBefore.has(p.id) || taste.wouldReturn.has(p.id)) return 'familiar';
  const strong = p.categories.some((c) => (taste.weights[c] ?? 0) >= 8);
  if (strong) return 'familiar';
  if (p.categories.some((c) => (taste.weights[c] ?? 0) > 0)) return 'related';
  return 'new';
}

/* ─────────────────────────────── Explanations ─────────────────────────────── */

function who(input: EngineInput): string {
  if (input.wholeHousehold && partySize(input.party) > 2) return 'The whole family';
  const n = partySize(input.party);
  return n === 1 ? 'You' : n === 2 ? 'You both' : 'You all';
}

export function explain(b: Built, input: EngineInput): string {
  const p = b.main;
  const end = input.request.window.end;
  const endWords = clockWords(minutesOf(end));
  const shared = p.categories.find((c) => input.taste.shared.includes(c));
  const parts: string[] = [];
  if (shared) parts.push(`${who(input)} enjoy ${CATEGORY_LABEL[shared] ?? shared}`);
  else if (b.option.novelty === 'new' && (input.request.novelty === 'new' || input.effects.novelty === 'new')) parts.push(`${cap(CATEGORY_LABEL[p.categories[0] ?? ''] ?? 'Somewhere')}: something different for ${partySize(input.party) === 2 ? 'you both' : partySize(input.party) === 1 ? 'you' : 'everyone'}`);
  else if (input.weather?.rainChance !== null && input.weather && input.weather.rainChance >= 60 && p.indoor) parts.push('It is indoors, so the rain will not matter');
  else if (p.extras?.notable && !isMealPlace(p)) parts.push("It is one of the area's well-known sights");
  else if (p.fee === 'free') parts.push('It is free to get in');
  else parts.push(`It suits ${partySize(input.party) === 2 ? 'two' : 'your group'}`);
  let time = '';
  if (input.windowEndSource === 'calendar') time = `this fits before your ${endWords} plans`;
  else if (input.windowEndSource === 'you') time = `you are home by ${endWords}`;
  const meal = b.option.stops.find((s) => s.kind === 'meal');
  const eat = meal ? `, with time for ${minutesOf(meal.start) >= 16 * 60 ? 'dinner' : 'lunch'}` : '';
  const sentence = (time ? `${parts[0]} and ${time}` : parts[0]!) + eat;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1) + '.';
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function clockWords(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
}

/* ─────────────────────────────── Choosing ─────────────────────────────── */

const GROUP_OF: Record<string, string> = {
  walk: 'outdoors', beach: 'outdoors', scenic: 'outdoors', woodland: 'outdoors', park: 'outdoors', 'accessible-route': 'outdoors', picnic: 'outdoors', stargazing: 'outdoors',
  heritage: 'culture', museum: 'culture', gallery: 'culture', theatre: 'culture', cinema: 'culture',
  animals: 'animals', farm: 'animals', market: 'shops', shop: 'shops', cafe: 'food', food: 'food',
  workshop: 'making', sport: 'active', swimming: 'active', playground: 'active', community: 'community', volunteering: 'community',
};
const groupOf = (p: PlannerPlace): string => GROUP_OF[p.categories.find((c) => GROUP_OF[c]) ?? ''] ?? p.categories[0] ?? 'other';

/** The 70/20/10 mix: given what was shown before, which novelty class is most under-represented. */
export function underRepresented(history: { familiar: number; related: number; new: number }): PlanOption['novelty'] {
  const total = history.familiar + history.related + history.new || 1;
  const target = { familiar: 0.7, related: 0.2, new: 0.1 };
  const gap = (k: keyof typeof target) => target[k] - history[k] / total;
  return (['new', 'related', 'familiar'] as const).reduce((a, b) => (gap(b) > gap(a) ? b : a));
}

export function plan(input: EngineInput, mix: { familiar: number; related: number; new: number } = { familiar: 0, related: 0, new: 0 }, searchChanges = true): EngineResult {
  const planSeed = input.seed;
  const pool: Built[] = [];
  if (input.effects.atHomeOnly) {
    for (const idea of input.places.filter((p) => p.kind === 'at-home')) pool.push(atHomeBuilt(idea, input, planSeed));
  } else {
    for (const p of input.places) {
      if (isMealPlace(p) && !p.categories.some((c) => c !== 'cafe' && c !== 'food')) continue; // a meal is not a day out on its own
      if (p.event?.placeId && input.places.some((q) => q.id === p.event!.placeId)) continue; // part of its place's visit
      if (excludedBecause(p, input, 'main') !== null) continue;
      const tl = composeAround(p, input, planSeed);
      if (!tl.ok) continue;
      const built: Built = { option: tl.option, score: 0, main: p, sequence: tl.sequence ?? [p] };
      built.option.novelty = noveltyClass(p, input.taste);
      built.score = scoreBuilt(built, input);
      pool.push(built);
    }
  }
  pool.sort((a, b) => b.score - a.score || a.main.id.localeCompare(b.main.id));
  // A proper day out: never a two-hour trip, and a major attraction leads whenever one fits (0.9.4).
  if (input.effects.dayOut) {
    const long = pool.filter((b) => minutesOf(b.option.returnAt) - minutesOf(b.option.leaveAt) >= MIN_DAY_OUT_MINUTES);
    const major = long.filter((b) => isDayOutPlace(b.main));
    pool.splice(0, pool.length, ...(major.length ? [...major, ...long.filter((b) => !major.includes(b) && dayOutScore(b.main) >= 0)] : long));
  }

  const chosen: Built[] = [];
  const groups = new Set<string>();
  const want = underRepresented(mix);
  for (const b of pool) {
    if (chosen.length >= 3) break;
    const ids = new Set(b.sequence.map((p) => p.id));
    if (chosen.some((c) => ids.has(c.main.id) || c.sequence.some((p) => p.id === b.main.id))) continue;
    const g = groupOf(b.main);
    if (groups.has(g) && pool.some((o) => !groups.has(groupOf(o.main)) && !chosen.includes(o) && o.score >= b.score - 12)) continue;
    chosen.push(b);
    groups.add(g);
  }
  // Rotate novelty: if the lead's class is over-represented and a close alternative of the wanted class exists, lead with it.
  if (chosen.length > 1 && chosen[0]!.option.novelty !== want && !input.effects.beenThereOnly) {
    const alt = chosen.findIndex((c, i) => i > 0 && c.option.novelty === want && c.score >= chosen[0]!.score - 8);
    if (alt > 0) chosen.unshift(...chosen.splice(alt, 1));
  }

  const indoor = pool.find((b) => b.main.indoor === true);
  const options = chosen.map((b) => {
    b.option.reason = explain(b, input);
    b.option.reasonFromTaste = b.main.categories.some((c) => input.taste.shared.includes(c));
    if (b.main.indoor === false && indoor && indoor.main.id !== b.main.id) b.option.rainyAlternative = { placeId: indoor.main.id, title: indoor.main.name };
    if (input.verifiedDeals.has(b.main.id)) b.option.checks.unshift(`Offer: ${input.verifiedDeals.get(b.main.id)!.saving} (check terms before booking)`);
    if (input.effects.mystery) b.option.stops.forEach((s, i) => { s.hidden = i > 0 && s.kind !== 'home'; });
    return b.option;
  });
  return { options, noFit: options.length ? null : searchChanges ? noFit(input) : { reason: describeConstraints(input), suggestions: [], fallbacks: [] }, pool };
}

function atHomeBuilt(idea: PlannerPlace, input: EngineInput, planSeed: string): Built {
  const start = Math.max(minutesOf(input.request.window.start), input.earliestStart ?? 0);
  const length = Math.min(visitMinutes(idea, input, 'main'), Math.max(30, minutesOf(input.request.window.end) - start));
  const id = stopId(planSeed, idea.id, 0);
  const stop: PlanStop = {
    id, kind: 'activity', placeId: idea.id, title: idea.name, category: 'at-home', start: clock(start), end: clock(start + length),
    travelFromPrevious: null, town: null, latitude: null, longitude: null, locked: false,
    details: { ...emptyDetails(), hoursNote: idea.description ?? 'At home', indoor: true, source: 'Homewick' }, checks: [], hidden: false,
  };
  const money = summarise(entryCost(idea, input.party, id), input.request.budgetMinor);
  const option: PlanOption = {
    id: 'o' + createHash('sha256').update(`${planSeed}|${idea.id}`).digest('hex').slice(0, 10),
    title: idea.name, reason: '', leaveAt: clock(start), returnAt: clock(start + length), stops: [stop], money, weather: input.weather,
    rainyAlternative: null, checks: [], uncertainty: [], novelty: noveltyClass(idea, input.taste),
  };
  return { option, score: scorePlace(idea, input), main: idea, sequence: [idea] };
}

/* ─────────────────────────────── When nothing fits ─────────────────────────────── */

function noFit(input: EngineInput): PlanNoFit {
  const r = input.request;
  const tries: { label: string; patch: Partial<PlanRequest> }[] = [];
  if (r.budgetMinor !== null) {
    for (const extra of [1000, 2000, Math.max(3000, Math.round(r.budgetMinor * 0.5))]) {
      tries.push({ label: `Raise the budget to ${pounds(r.budgetMinor + extra)}`, patch: { budgetMinor: r.budgetMinor + extra } });
    }
  }
  const limit = r.maxTravelMinutes ?? 45;
  for (const extra of [15, 30]) tries.push({ label: `Allow up to ${limit + extra} minutes each way`, patch: { maxTravelMinutes: limit + extra } });
  const end = minutesOf(r.window.end);
  if (end < 22 * 60) tries.push({ label: `Be home by ${clockWords(end + 60)} instead`, patch: { window: { start: r.window.start, end: clock(end + 60) } } });
  const start = minutesOf(r.window.start);
  if (start > 8 * 60) tries.push({ label: `Leave at ${clockWords(start - 60)} instead`, patch: { window: { start: clock(start - 60), end: r.window.end } } });
  if (r.requirements.meal !== false) tries.push({ label: 'Skip the meal stop', patch: { requirements: { ...r.requirements, meal: false } } });
  tries.push({ label: `Try ${dayWord(addDays(r.date, 1))} instead`, patch: { date: addDays(r.date, 1) } });

  const suggestions: PlanNoFit['suggestions'] = [];
  const seenKinds = new Set<string>();
  for (const t of tries) {
    const kind = Object.keys(t.patch)[0]!;
    if (seenKinds.has(kind)) continue;
    const next = { ...input, request: { ...r, ...t.patch } as PlanRequest };
    if (t.patch.date) next.dayName = dayWord(t.patch.date);
    if (suggestions.length < 3 && plan(next, undefined, false).options.length) {
      suggestions.push(t);
      seenKinds.add(kind);
    }
  }

  const fallbacks: PlanNoFit['fallbacks'] = [];
  const home = input.places.filter((p) => p.kind === 'at-home').sort((a, b) => scorePlace(b, input) - scorePlace(a, input))[0];
  if (home) fallbacks.push({ kind: 'at-home', title: home.name, note: home.description ?? 'At home, free' });
  for (const lead of input.places.filter((p) => p.kind === 'lead').slice(0, 2)) fallbacks.push({ kind: 'saved', title: lead.name, note: `${lead.providerLabel}: check details yourself` });
  const nearbyClosed = input.places.find((p) => p.kind === 'place' && p.status === 'open' && excludedBecause(p, input, 'main')?.startsWith('closed'));
  if (nearbyClosed) fallbacks.push({ kind: 'lead', title: nearbyClosed.name, note: `Closed on ${input.dayName}: worth another day` });

  const reason = describeConstraints(input);
  return { reason, suggestions, fallbacks };
}

function describeConstraints(input: EngineInput): string {
  const r = input.request;
  const bits: string[] = [];
  if (r.budgetMinor !== null) bits.push(`${pounds(r.budgetMinor)} all in`);
  bits.push(`${r.maxTravelMinutes ?? 45} minutes each way`);
  bits.push(`${r.window.start}–${r.window.end}`);
  const req = r.requirements;
  if (req.dog) bits.push('with the dog');
  if (req.stepFree) bits.push('step-free');
  if (req.indoorOnly) bits.push('indoors');
  return `Nothing we know of fits ${bits.join(', ')} on ${input.dayName}.`;
}

export function dayWord(date: string): string {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
}

/** "Sat 19 Dec": how Homewick writes a day in the app (never year-month-day, never 19/12). */
export function dayShort(date: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).formatToParts(new Date(`${date}T12:00:00Z`));
  const get = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  return `${get('weekday')} ${get('day')} ${get('month')}`;
}

/** A clock time the way the household reads it: "14:30", or "2:30 pm" when the household chose 12-hour times. */
export function clockLabel(hhmm: string, timeFormat: '12h' | '24h'): string {
  if (timeFormat !== '12h') return hhmm;
  const h = Number(hhmm.slice(0, 2));
  return `${h % 12 === 0 ? 12 : h % 12}:${hhmm.slice(3, 5)} ${h < 12 ? 'am' : 'pm'}`;
}

/** UTC instant of a local clock time on the plan's date. */
export function instantOf(date: string, hhmm: string, timezone: string): string {
  return zonedToUtc(timezone, date, hhmm).toISOString();
}
