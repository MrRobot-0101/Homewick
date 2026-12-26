/**
 * "Things to do": ranked candidates for Ember's find_things_to_do tool (0.9.3), from what the household already has:
 *  - the place cache (the regional catalogue on Homewick Cloud, or the household's own OpenStreetMap source), with
 *    the catalogue's open-data extras: opening hours, food hygiene ratings, family facilities, notable attractions;
 *  - Discover's local events (every events source, catalogue ones included), as the person asking may see them.
 *
 * Every figure comes from a source: a price is a listed price (or "Price not listed"), never a guess; hours are the
 * source's hours read for that day (or "not known"); a distance is measured from the household's approximate home.
 * The same quality signals (`qualityScore`) feed Plan my day's ranking (engine.ts), so a plan and Ember's ideas agree.
 *
 * Rights: an event whose provider allows AI use is a normal candidate. One whose provider only allows "picks"
 * (Data Thistle, core/providers AI_PICK_SOURCES) is a restricted candidate: the minimum needed to choose (title,
 * category, day and time, price, town, age guidance) and never a description; Ember shows it with a pick card,
 * which the app draws from the listing itself. Anything else is left out and counted.
 */
import type { IsoDate, LocalEvent, LocalEventCategory, PlanTravelMode } from '@homewick/shared';
import { addDays, weekday } from '../../../core/util.js';
import { entryCost, partySize, pounds, type Party } from './costs.js';
import type { GroupTaste } from './engine.js';
import { clock, hoursOn, openAt, planningHours, type DayHours } from './hours.js';
import { localDateOf, localMinutesOf } from './engine.js';
import { isMealPlace, type PlannerPlace, type SpotKind } from './model.js';
import { attributionsOf, hasMark, isVetoed, sourceLabels } from './model.js';
import { estimateLeg, haversineKm, type Point } from './travel.js';
import { onlyFallbackCategory } from '../events/model.js';
import { formatMoney } from '../text.js';

export const NEEDS = ['highchair', 'changingTable', 'kidsArea', 'stepFree', 'dog'] as const;
export type Need = (typeof NEEDS)[number];
export const PURPOSES = ['any', 'activity', 'meal', 'event'] as const;

export interface ThingsQuery {
  /** Inclusive local dates (at most 14 days). */
  from: IsoDate;
  to: IsoDate;
  /** Local HH:mm window on each day: events must start inside it, places must be open for part of it. */
  start?: string;
  end?: string;
  purpose: (typeof PURPOSES)[number];
  /** Any of these (planner categories like museum, cafe, playground; or event categories like cinema, family). */
  categories?: string[];
  indoor?: boolean;
  /** Whole party, pence. */
  budgetMinor?: number | null;
  freeOnly?: boolean;
  needs?: Need[];
  /** A day out: notable attractions first. */
  dayOut?: boolean;
  /** Words to look for in the name. */
  text?: string;
  limit?: number;
}

export interface EventInput {
  /** Its distance is only approximate and nobody picked a journey limit: too far lowers it, but does not leave it out. */
  keepFar?: boolean;
  event: LocalEvent;
  /** The provider allows AI use of the listing. */
  ai: boolean;
  /** The provider allows Ember to pick from it (ai, or AI_PICK_SOURCES). */
  picks: boolean;
  credits: string[];
  /** Every showing with a known time (catalogue listings), UTC instants. */
  performances?: string[];
}

export interface ThingsContext {
  places: PlannerPlace[];
  events: EventInput[];
  origin: Point;
  maxKm: number;
  transport: PlanTravelMode;
  party: Party;
  weather: Map<IsoDate, { rainChance: number | null; summary: string }>;
  bankHolidays: Set<IsoDate>;
  taste: GroupTaste;
  today: IsoDate;
  /** Local minutes now (for "open now" on today). */
  nowMinutes: number;
  timezone: string;
}

export interface ThingCandidate {
  /** Place id, or `event:<Discover event id>`. */
  id: string;
  kind: 'event' | 'place' | 'seasonal';
  /** Only "pick" rights: the app shows the details (card); never describe it. */
  restricted: boolean;
  name: string;
  /** Plain words for what it is ("Museum", "Cinema", "Café"). */
  what: string;
  categories: string[];
  date: IsoDate | null;
  /** Event start times on that day (several showings collapse into one candidate), local HH:mm. */
  times: string[];
  allDay: boolean;
  /** Opening hours on `date`: "10:00–16:00", "Closed", or null when the source gives none. */
  hours: string | null;
  /** Open right now (today only; null when not known or not today). */
  openNow: boolean | null;
  price: { text: string; known: boolean; free: boolean; fromMinor: number | null; partyMinor: number | null; partyIsEstimate: boolean };
  distanceKm: number | null;
  distanceApprox: boolean;
  /** "under 2 km", "2–5 km", "5–15 km", "15–30 km", "30 km+" */
  distanceBand: string | null;
  travelMinutes: number | null;
  town: string | null;
  venue: string | null;
  indoor: boolean | null;
  ageMin: number | null;
  hygiene: { rating: string; date: string } | null;
  facilities: string[];
  notable: string | null;
  saved: boolean;
  /** Why it ranks where it does, in plain words (from the data, never invented). */
  reasons: string[];
  /** Why it suits this person, from what they like and have said. For the app only: never sent to an AI provider. */
  tasteReasons: string[];
  source: string;
  attribution: string | null;
  credits: string[];
  url: string | null;
  score: number;
}

export interface ThingsResult {
  candidates: ThingCandidate[];
  /** Events left out because their provider allows neither AI use nor picks (shown in Discover). */
  withheld: number;
  considered: number;
}

/* ─────────────────────────────── Shared quality signals (also used by Plan my day) ─────────────────────────────── */

/** The credit shown wherever a rating is. */
export const HYGIENE_CREDIT = 'Food hygiene rating: Food Standards Agency (Open Government Licence)';

const HYGIENE_POINTS: Record<string, number> = { '5': 8, '4': 5, '3': 0, '2': -15, '1': -25, '0': -30, Pass: 5, 'Pass and Eat Safe': 7, 'Improvement Required': -15 };

/** A food place's hygiene rating as points (none known: a small nudge down). */
export function hygienePoints(p: PlannerPlace): number {
  if (!isMealPlace(p)) return 0;
  const h = p.extras?.hygiene;
  return h ? (HYGIENE_POINTS[h.rating] ?? 0) : -1;
}

/** Young children in the party (under 5): high chairs and baby changing matter. */
export const hasLittleOnes = (party: Party): boolean => party.childAges.some((a) => a >= 0 && a < 5);

/**
 * Quality beyond taste and weather, shared with the planner: food hygiene, notable attractions, family facilities
 * when children are going, and a known "for families" category.
 */
export function qualityScore(p: PlannerPlace, party: Party, opts: { dayOut?: boolean } = {}): number {
  let s = hygienePoints(p);
  const x = p.extras;
  // One of a chain is much like the rest; two sources that agree are less likely to be out of date.
  if (p.chain) s -= 6;
  if ((p.providers?.length ?? 1) >= 2) s += 3;
  if (x?.notable && !isMealPlace(p)) s += 4;
  if (opts.dayOut) s += dayOutScore(p);
  const kids = party.childAges.length > 0;
  if (kids) {
    if (p.categories.includes('family') || p.categories.includes('playground')) s += 4;
    if (x?.facilities.kidsArea) s += 3;
    if (hasLittleOnes(party)) {
      if (x?.facilities.highchair && isMealPlace(p)) s += 4;
      if (x?.facilities.changingTable) s += 2;
    }
  }
  return s;
}

/** Big attractions by their OpenStreetMap feature: a day out in themselves. */
const BIG_TAGS = /^(tourism=(zoo|aquarium|theme_park)|leisure=water_park)$/;
/** Attractions that are a day out when they are well documented (a Wikidata entry or an official site). */
const SIGHT_TAGS = /^(tourism=(attraction|museum|gallery)|historic(=.*)?)$/;
/** Categories that can carry a day out when the catalogue's enrichment is absent (with an official site). */
const DAY_OUT_FALLBACK = new Set(['museum', 'heritage', 'farm', 'swimming', 'family', 'gallery']);
/** Small outdoor places: a stop, not a day out, unless they are notable. */
const SMALL_OUTDOOR = new Set(['park', 'walk', 'scenic', 'woodland', 'accessible-route', 'picnic', 'playground']);

/**
 * How much of a "proper day out" a place is, from the data alone (0.9.4): the catalogue's notable flag (an English
 * Wikipedia article) and OpenStreetMap feature first; without that enrichment (an older catalogue, or the household's
 * own OpenStreetMap source), its categories and whether it has an official site. A viewing platform or a playground
 * scores below zero; a zoo, aquarium, theme park or notable sight scores 10 or more (`isDayOutPlace`).
 */
export function dayOutScore(p: PlannerPlace): number {
  if (isMealPlace(p) || p.kind === 'event' || p.kind === 'at-home' || p.kind === 'lead') return 0;
  const x = p.extras;
  const tag = x?.osmTag ?? '';
  let s = 0;
  if (x?.notable) s += 12;
  if (BIG_TAGS.test(tag)) s += 12;
  else if (SIGHT_TAGS.test(tag) && (x?.wikidata || p.website)) s += 6;
  if (!tag) {
    if (p.categories.includes('animals') && p.website) s += 10;
    else if (p.categories.some((c) => DAY_OUT_FALLBACK.has(c)) && p.website) s += 5;
  }
  if (!x?.notable && p.categories.length && p.categories.every((c) => SMALL_OUTDOOR.has(c) || c === 'rainy-day')) s -= 10;
  return s;
}
export const isDayOutPlace = (p: PlannerPlace): boolean => dayOutScore(p) >= 10;

/** A place to eat that usually opens in the evening (a restaurant, pub or takeaway; not a café). */
export function eveningMealPlace(p: PlannerPlace): boolean {
  if (!isMealPlace(p)) return false;
  const tag = p.extras?.osmTag ?? '';
  if (tag) return /^amenity=(restaurant|pub|fast_food|bar)$/.test(tag);
  return !p.categories.includes('cafe');
}
/** Latest a meal place with unknown hours is planned to serve: evening for restaurants, daytime for cafés. */
export const EVENING_MEAL_END = 21 * 60 + 30;

/* ─────────────────────────────── Helpers ─────────────────────────────── */

/** Event titles for babies and toddlers. */
const LITTLE_ONES = /\b(bab(y|ies)|toddlers?|tots|bump|under[- ]?(5|fives?)s?|rhyme ?time|bounce)\b/i;
/** Events that can be a day out in themselves. */
const DAY_OUT_EVENTS = new Set<string>(['festivals-carnivals', 'christmas-seasonal', 'fireworks-illuminations', 'sports-exhibitions', 'outdoor', 'car-shows']);

/** Categories that mean being outside when a source does not say indoor or outdoor. */
const OUTDOOR = new Set(['walk', 'beach', 'woodland', 'scenic', 'park', 'stargazing', 'picnic', 'accessible-route']);

const toMin = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

export function distanceBand(km: number | null): string | null {
  if (km === null) return null;
  if (km < 2) return 'under 2 km';
  if (km < 5) return '2–5 km';
  if (km < 15) return '5–15 km';
  if (km < 30) return '15–30 km';
  return '30 km+';
}

const WHAT: Record<string, string> = {
  'amenity=restaurant': 'Restaurant', 'amenity=cafe': 'Café', 'amenity=fast_food': 'Takeaway', 'amenity=pub': 'Pub', 'amenity=ice_cream': 'Ice cream',
  'amenity=cinema': 'Cinema', 'amenity=theatre': 'Theatre', 'amenity=marketplace': 'Market', 'tourism=museum': 'Museum', 'tourism=gallery': 'Gallery',
  'tourism=zoo': 'Zoo', 'tourism=aquarium': 'Aquarium', 'tourism=theme_park': 'Theme park', 'tourism=attraction': 'Attraction', 'tourism=viewpoint': 'Viewpoint',
  'tourism=picnic_site': 'Picnic spot', 'leisure=park': 'Park', 'leisure=nature_reserve': 'Nature reserve', 'leisure=playground': 'Playground',
  'leisure=swimming_pool': 'Swimming pool', 'leisure=sports_centre': 'Sports centre', 'leisure=water_park': 'Water park', 'leisure=bowling_alley': 'Bowling',
  'leisure=indoor_play': 'Indoor play', 'leisure=trampoline_park': 'Trampoline park', 'leisure=miniature_golf': 'Crazy golf', 'leisure=amusement_arcade': 'Arcade',
  'natural=beach': 'Beach', 'natural=wood': 'Woodland', 'man_made=pier': 'Pier', historic: 'Historic site',
};
const CAT_WHAT: Record<string, string> = {
  museum: 'Museum', gallery: 'Gallery', animals: 'Animals', park: 'Park', beach: 'Beach', woodland: 'Woodland', walk: 'Walk', playground: 'Playground',
  swimming: 'Swimming', sport: 'Sport', cinema: 'Cinema', theatre: 'Theatre', market: 'Market', cafe: 'Café', food: 'Food', heritage: 'Heritage',
  scenic: 'Scenic spot', family: 'Family', workshop: 'Workshop', community: 'Community', farm: 'Farm',
};
const EVENT_WHAT: Partial<Record<LocalEventCategory, string>> = {
  cinema: 'Film', family: 'Family event', workshops: 'Workshop or class', 'comedy-theatre': 'Show', music: 'Music', community: 'Community event',
  'markets-crafts': 'Market', 'food-drink': 'Food & drink', 'sports-exhibitions': 'Sport or exhibition', outdoor: 'Outdoors', 'christmas-seasonal': 'Seasonal event',
  'fireworks-illuminations': 'Fireworks or lights', 'festivals-carnivals': 'Festival', 'car-shows': 'Car show',
};
/** Event categories as planner categories, so one filter word works for both. */
const EVENT_AS_PLACE: Partial<Record<LocalEventCategory, string[]>> = {
  cinema: ['cinema', 'rainy-day'], family: ['family'], workshops: ['workshop'], 'comedy-theatre': ['theatre'], music: ['music', 'community'], community: ['community'],
  'markets-crafts': ['market'], 'food-drink': ['food'], 'sports-exhibitions': ['sport'], outdoor: ['walk', 'park'], 'christmas-seasonal': ['seasonal'],
  'fireworks-illuminations': ['scenic'], 'festivals-carnivals': ['festival'],
};
const FACILITY_WORDS: Record<string, string> = {
  highchair: 'high chairs', changingTable: 'baby changing', kidsArea: 'play area', outdoorSeating: 'outdoor seating', toilets: 'toilets',
};

const KIND_WHAT: Record<SpotKind, string> = {
  playground: 'Playground', park: 'Park', beach: 'Beach', woods: 'Woodland', swim: 'Swimming', softplay: 'Soft play', active: 'Indoor fun', museum: 'Museum',
  library: 'Library', zoo: 'Zoo or aquarium', attraction: 'Attraction', history: 'Historic site', show: 'Cinema or theatre', view: 'Viewpoint',
  sports: 'Sports centre', market: 'Market', cafe: 'Café', eat: 'Restaurant',
};

export function placeWhat(p: PlannerPlace): string {
  // The source's own words come first, then its tag, then the kind it gives.
  if (p.label) return p.label;
  const tag = p.extras?.osmTag;
  if (tag && WHAT[tag]) return WHAT[tag]!;
  if (tag?.startsWith('historic')) return 'Historic site';
  if (p.placeKind) return KIND_WHAT[p.placeKind];
  for (const c of p.categories) if (CAT_WHAT[c]) return CAT_WHAT[c]!;
  return p.kind === 'seasonal' ? 'Seasonal idea' : 'Place';
}

function facilityWords(p: PlannerPlace): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(p.extras?.facilities ?? {})) if (v === true && FACILITY_WORDS[k]) out.push(FACILITY_WORDS[k]!);
  if (p.wheelchair === 'yes') out.push('step-free');
  else if (p.wheelchair === 'limited') out.push('partly step-free');
  if (p.dogs === 'yes' || p.dogs === 'leashed') out.push(p.dogs === 'leashed' ? 'dogs on leads' : 'dogs welcome');
  return out;
}

function hoursText(h: DayHours): string | null {
  if (!h.known) return null;
  if (!h.intervals.length) return 'Closed';
  if (h.closeUnknown) return `from ${h.intervals.map(([a]) => clock(a)).join(', ')} (closing time not listed)`;
  return h.intervals.map(([a, b]) => `${clock(a)}–${b >= 1440 ? '24:00' : clock(b)}`).join(', ');
}

function placePrice(p: PlannerPlace, party: Party): ThingCandidate['price'] {
  if (isMealPlace(p) && !p.prices.length) return { text: 'Menu prices not listed', known: false, free: false, fromMinor: null, partyMinor: null, partyIsEstimate: false };
  const lines = entryCost(p, party, null);
  const unknown = lines.some((l) => l.amountMinor === null);
  const free = lines.every((l) => l.status === 'free');
  if (free) return { text: p.fee === 'donation' ? 'Free (donations welcome)' : 'Free', known: true, free: true, fromMinor: 0, partyMinor: 0, partyIsEstimate: false };
  if (unknown) return { text: 'Price not listed', known: false, free: false, fromMinor: null, partyMinor: null, partyIsEstimate: false };
  const gbp = p.prices.filter((x) => x.currency === 'GBP' && x.basis !== 'parking' && x.basis !== 'vehicle');
  const adult = gbp.find((x) => x.basis === 'adult');
  const child = gbp.find((x) => x.basis === 'child');
  const person = gbp.find((x) => x.basis === 'person');
  const group = gbp.find((x) => x.basis === 'group' && x.groupSize);
  const text = group ? `${pounds(group.amountMinor)} for ${group.groupSize}` : adult && child ? `${pounds(adult.amountMinor)} adult, ${pounds(child.amountMinor)} child` : `${pounds((adult ?? person ?? gbp[0]!).amountMinor)} ${adult ? 'adult' : 'per person'}`;
  const from = Math.min(...gbp.map((x) => x.amountMinor));
  const total = lines.reduce((a, l) => a + (l.amountMinor ?? 0), 0);
  const est = lines.some((l) => l.status === 'estimate');
  return { text, known: true, free: false, fromMinor: from, partyMinor: total, partyIsEstimate: est };
}

function eventPrice(e: LocalEvent, party: Party): ThingCandidate['price'] {
  if (e.free) return { text: 'Free', known: true, free: true, fromMinor: 0, partyMinor: 0, partyIsEstimate: false };
  if (e.priceMin === null) return { text: 'Price not listed', known: false, free: false, fromMinor: null, partyMinor: null, partyIsEstimate: false };
  // The planner counts in pounds: a price in another currency is worded as listed, and not counted or compared.
  if (e.currency !== 'GBP' && e.priceMin > 0) return { text: `from ${formatMoney(e.priceMin, e.currency)}`, known: false, free: false, fromMinor: null, partyMinor: null, partyIsEstimate: false };
  const from = Math.round(e.priceMin * 100);
  const text = e.priceMax !== null && e.priceMax !== e.priceMin ? `£${e.priceMin.toFixed(e.priceMin % 1 ? 2 : 0)}–£${e.priceMax.toFixed(e.priceMax % 1 ? 2 : 0)}` : `from ${pounds(from)}`;
  if (from === 0) return { text: 'Free', known: true, free: true, fromMinor: 0, partyMinor: 0, partyIsEstimate: false };
  // The lowest listed price for everyone: an estimate (child or concession prices may differ).
  return { text, known: true, free: false, fromMinor: from, partyMinor: from * Math.max(1, partySize(party)), partyIsEstimate: partySize(party) > 1 };
}

function datesBetween(from: IsoDate, to: IsoDate): IsoDate[] {
  const out: IsoDate[] = [];
  for (let d = from; d <= to && out.length < 15; d = addDays(d, 1)) out.push(d);
  return out;
}

const dayName = (date: IsoDate): string => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][weekday(date)]!;

/* ─────────────────────────────── Ranking ─────────────────────────────── */

interface Scored extends ThingCandidate {
  group: string;
}

function matchesCategories(cats: string[], q: ThingsQuery): boolean {
  if (!q.categories?.length) return true;
  return q.categories.some((c) => cats.includes(c));
}

function matchesText(name: string, cats: string[], q: ThingsQuery): boolean {
  if (!q.text?.trim()) return true;
  const hay = `${name} ${cats.join(' ')}`.toLowerCase();
  return q.text.toLowerCase().split(/\s+/).filter((w) => w.length > 2).some((w) => hay.includes(w));
}

/** Points for the weather on that day: rain favours indoors. */
function weatherPoints(indoor: boolean | null, rain: number | null): { points: number; reason: string | null } {
  if (rain === null) return { points: 0, reason: null };
  // Heavy rain likely: anything outdoors goes below everything under a roof (the planner's own weights are milder,
  // because a plan can still fit a short walk between showers).
  if (rain >= 60) return indoor ? { points: 12, reason: 'indoors, and rain is likely' } : indoor === false ? { points: -30, reason: null } : { points: -4, reason: null };
  if (rain < 20 && indoor === false) return { points: 4, reason: 'outdoors on a dry day' };
  return { points: 0, reason: null };
}

function tasteScore(cats: string[], taste: GroupTaste): { points: number; liked: string | null } {
  let points = 0;
  let liked: string | null = null;
  for (const c of cats) {
    const w = Math.min(20, taste.weights[c] ?? 0);
    points += w * 0.6;
    if (w >= 8 && !liked) liked = c;
  }
  return { points, liked };
}

function scorePlaceCandidate(p: PlannerPlace, q: ThingsQuery, ctx: ThingsContext, dates: IsoDate[]): Scored | null {
  if (p.status !== 'open' || p.kind === 'event' || p.kind === 'at-home' || p.kind === 'lead') return null;
  if (p.latitude === null || p.longitude === null) return null;
  if (isVetoed(p, ctx.taste)) return null;
  const meal = isMealPlace(p);
  if (q.purpose === 'event' || (q.purpose === 'meal' && !meal) || (q.purpose === 'activity' && meal)) return null;
  if (!matchesCategories(p.categories, q) || !matchesText(p.name, p.categories, q)) return null;
  const km = haversineKm(ctx.origin, { latitude: p.latitude, longitude: p.longitude });
  if (km > ctx.maxKm) return null;
  if (q.indoor === true && p.indoor !== true) return null;
  if (q.indoor === false && p.indoor === true) return null;
  if (p.ageMin !== null && ctx.party.childAges.some((a) => a < 0 || a < p.ageMin!)) return null;
  const price = placePrice(p, ctx.party);
  if (q.freeOnly && !price.free) return null;
  if (q.budgetMinor !== undefined && q.budgetMinor !== null && price.partyMinor !== null && price.partyMinor > q.budgetMinor) return null;

  const reasons: string[] = [];
  const tasteReasons: string[] = [];
  let s = 50;
  // Needs: a "no" rules it out; "not known" costs a little and is said.
  for (const need of q.needs ?? []) {
    const f = p.extras?.facilities ?? {};
    const known = need === 'stepFree' ? (p.wheelchair === 'unknown' ? null : p.wheelchair !== 'no') : need === 'dog' ? (p.dogs === 'unknown' ? null : p.dogs !== 'no') : (f[need] ?? null);
    if (known === false) return null;
    if (known === true) { s += 15; reasons.push(`has ${need === 'stepFree' ? 'step-free access' : need === 'dog' ? 'dogs allowed' : FACILITY_WORDS[need]}`); }
    else s -= 5;
  }

  // The first day in range it is open inside the window. Hours not known (or no closing time) count as the daytime
  // only: never "open tonight" on a guess (0.9.4).
  const outdoors = p.indoor !== true;
  const timed = !!(q.start || q.end);
  let date: IsoDate | null = null;
  let hours: DayHours | null = null;
  for (const d of dates) {
    if (p.season && (d < p.season.from || d > p.season.to)) continue;
    if (p.seasonalMonths?.length && !p.seasonalMonths.includes(Number(d.slice(5, 7)))) continue;
    const h = hoursOn(p.openingHours, d, ctx.bankHolidays.has(d));
    const plan = planningHours(h, d, outdoors, meal && eveningMealPlace(p) ? EVENING_MEAL_END : undefined);
    const from = q.start ? toMin(q.start) : d === ctx.today ? ctx.nowMinutes : 0;
    const to = q.end ? toMin(q.end) : 24 * 60;
    if (!plan.intervals.some(([a, b]) => a < to && b > from + 30)) continue;
    date = d;
    hours = h;
    break;
  }
  if (!date || !hours) return null;
  const fullyKnown = hours.known && !hours.closeUnknown;
  if (fullyKnown) {
    s += 6;
    reasons.push(`open ${dayName(date)} ${hoursText(hours)}`);
    // An evening question: somewhere known to be open then beats a guess.
    if (q.start && toMin(q.start) >= 17 * 60) s += 6;
  } else {
    // For a time-specific question, a place with known hours ranks above an equivalent without them.
    if (timed) s -= 8;
    else if (p.fee !== 'free' && p.kind === 'place') s -= 2;
    reasons.push(hours.closeUnknown ? 'closing time not listed (daytime only)' : 'opening hours not listed (daytime only)');
  }
  const openNow = date === ctx.today ? openAt(p.openingHours, date, ctx.nowMinutes, ctx.bankHolidays.has(date)) : null;

  const t = tasteScore(p.categories, ctx.taste);
  s += t.points;
  if (t.liked) tasteReasons.push(`you like ${t.liked}`);
  const w = weatherPoints(p.indoor ?? (p.categories.some((c) => OUTDOOR.has(c)) ? false : null), ctx.weather.get(date)?.rainChance ?? null);
  s += w.points;
  if (w.reason) reasons.push(w.reason);
  if (hasMark(ctx.taste.wouldReturn, p)) { s += 4; tasteReasons.push('you said you would go back'); }
  const quality = qualityScore(p, ctx.party, { dayOut: q.dayOut });
  s += quality;
  const hy = meal ? p.extras?.hygiene : null;
  if (hy && (HYGIENE_POINTS[hy.rating] ?? 0) > 0) reasons.push(`food hygiene ${hy.rating}${/^\d$/.test(hy.rating) ? '/5' : ''}`);
  if (hy && (HYGIENE_POINTS[hy.rating] ?? 0) < 0) reasons.push(`low food hygiene rating (${hy.rating})`);
  if (p.extras?.notable && !meal) reasons.push('well-known attraction');
  else if (q.dayOut && !meal && isDayOutPlace(p)) reasons.push('a day out in itself');
  if (price.free) { s += q.budgetMinor !== undefined && q.budgetMinor !== null ? 4 : 1; reasons.push('free'); }
  else if (!price.known) s -= q.budgetMinor !== undefined && q.budgetMinor !== null ? 6 : 3;
  else if (q.budgetMinor) {
    // A known price inside the budget beats a place whose prices are not listed.
    s += 6;
    reasons.push(`about ${pounds(price.partyMinor!)} for everyone${price.partyIsEstimate ? ' (estimate)' : ''}`);
  }
  if (p.freshness === 'stale') s -= 4;
  s -= Math.max(0, km - 3) * 0.35;
  const leg = estimateLeg(ctx.origin, { latitude: p.latitude, longitude: p.longitude }, ctx.transport);

  return {
    id: p.id,
    kind: p.kind === 'seasonal' ? 'seasonal' : 'place',
    restricted: false,
    name: p.name,
    what: placeWhat(p),
    categories: p.categories,
    date,
    times: [],
    allDay: false,
    hours: hoursText(hours),
    openNow,
    price,
    distanceKm: Math.round(km * 10) / 10,
    distanceApprox: p.accuracy !== 'exact',
    distanceBand: distanceBand(km),
    travelMinutes: leg.minutes,
    town: p.town,
    venue: null,
    indoor: p.indoor,
    ageMin: p.ageMin,
    hygiene: hy ? { rating: hy.rating, date: hy.date } : null,
    facilities: facilityWords(p),
    notable: p.extras?.notable ? (p.extras.wikidata?.description ?? 'Well-known attraction') : null,
    saved: false,
    reasons,
    tasteReasons,
    source: sourceLabels(p),
    attribution: attributionsOf(p).join(' · ') || null,
    credits: [...attributionsOf(p), hy ? HYGIENE_CREDIT : null, p.extras?.wikidata ? 'Wikidata' : null].filter((x): x is string => !!x),
    url: p.website ?? p.evidenceUrl,
    score: s,
    group: meal ? 'food' : (p.categories[0] ?? 'place'),
  };
}

function scoreEventCandidate(input: EventInput, q: ThingsQuery, ctx: ThingsContext, dates: Set<IsoDate>): Scored | null {
  const e = input.event;
  if (!input.picks) return null;
  if (e.status === 'cancelled' || e.status === 'postponed') return null;
  if (q.purpose === 'meal' && !e.categories.includes('food-drink')) return null;
  const cats = [...new Set([...e.categories, ...e.categories.flatMap((c) => EVENT_AS_PLACE[c] ?? [])])];
  if (!matchesCategories(cats, q) || !matchesText(e.title, cats, q)) return null;
  // On a day in range: a multi-day event counts on every day it runs.
  let date: IsoDate | null = null;
  for (const d of dates) if (d >= e.startDate && d <= e.endDate) { date = d; break; }
  if (!date) return null;
  const inWindow = (m: number) => !(q.start && m < toMin(q.start)) && !(q.end && m >= toMin(q.end)) && !(date === ctx.today && m < ctx.nowMinutes - 15);
  let times: string[] = [];
  if (e.times?.length && date === e.startDate) {
    // A session with its times for the day.
    times = e.times.filter((t) => inWindow(toMin(t)));
    if (!times.length) return null;
  } else if (input.performances?.length) {
    // Each showing on that day, inside the window (cinema times).
    times = input.performances.filter((t) => localDateOf(t, ctx.timezone) === date).map((t) => clock(localMinutesOf(t, ctx.timezone))).filter((t) => inWindow(toMin(t)));
    times = [...new Set(times)].sort();
    if (!times.length) return null;
  } else if (!e.allDay && e.startTime && date === e.startDate) {
    if (!inWindow(toMin(e.startTime))) return null;
    times = [e.startTime];
  } else if (!e.allDay && e.end && date === e.endDate && date !== e.startDate && localDateOf(e.end, ctx.timezone) === date) {
    // The last day of a run: the listing's last showing is that day.
    const last = clock(localMinutesOf(e.end, ctx.timezone));
    if (!inWindow(toMin(last))) return null;
    times = [last];
  } else if (!e.allDay && e.startTime && (q.start || q.end)) {
    // A run of days with only its first and last showings known: on a day between, the time is not known. For a
    // question about a time of day (tonight), a showing time we cannot vouch for is not offered.
    if (!inWindow(toMin(e.startTime))) return null;
    if (q.start && toMin(q.start) >= 17 * 60) return null;
  }
  // A distance worked out from a postcode only rules a listing out when somebody picked how far to go.
  if (e.distanceKm !== null && e.distanceKm > ctx.maxKm && !input.keepFar) return null;
  if (typeof e.ageMin === 'number' && e.ageMin > 0 && ctx.party.childAges.some((a) => a < 0 || a < e.ageMin!)) return null;
  if (typeof e.ageMin === 'number' && e.ageMin >= 18 && ctx.party.childAges.length) return null;
  const indoor = e.categories.includes('cinema') || e.categories.includes('comedy-theatre') ? true : e.categories.includes('outdoor') || e.categories.includes('fireworks-illuminations') ? false : null;
  if (q.indoor === true && indoor !== true) return null;
  if (q.indoor === false && indoor === true) return null;
  const price = eventPrice(e, ctx.party);
  if (q.freeOnly && !price.free) return null;
  if (q.budgetMinor !== undefined && q.budgetMinor !== null && price.partyMinor !== null && price.partyMinor > q.budgetMinor) return null;
  if ((q.needs ?? []).some((n) => n === 'highchair' || n === 'changingTable')) return null; // a listing never says

  const reasons: string[] = [];
  const tasteReasons: string[] = [];
  let s = 52;
  const placeCats = e.categories.flatMap((c) => EVENT_AS_PLACE[c] ?? []);
  const t = tasteScore(placeCats, ctx.taste);
  s += t.points;
  if (t.liked) tasteReasons.push(`you like ${t.liked}`);
  const w = weatherPoints(indoor, ctx.weather.get(date)?.rainChance ?? null);
  s += w.points;
  if (w.reason) reasons.push(w.reason);
  if (e.saved) { s += 10; reasons.push('you saved it'); }
  const kids = ctx.party.childAges;
  if (kids.length && e.categories.includes('family')) {
    // Baby and toddler sessions suit a party with a child under five (when ages are known); otherwise they slide.
    const littleOnly = LITTLE_ONES.test(e.title);
    if (littleOnly && kids.every((a) => a >= 5)) s -= 12;
    else { s += 8; reasons.push(littleOnly ? 'for little ones' : 'for families'); }
  } else if (!kids.length && e.categories.includes('family') && !e.categories.some((c) => c !== 'family' && c !== 'free')) s -= 10;
  else if (kids.length && !e.categories.includes('family') && e.categories.every((c) => c === 'community' || c === 'workshops')) s -= 4;
  if (!ctx.party.childAges.length && e.dateNight) s += 3;
  if (times.length) {
    s += 3;
    // An evening question: a showing that evening is exactly what was asked for.
    if (q.start && toMin(q.start) >= 17 * 60) { s += 14; reasons.push(`on at ${times[0]}`); }
  }
  if (price.free) { s += q.budgetMinor !== undefined && q.budgetMinor !== null ? 4 : 1; reasons.push('free'); }
  else if (!price.known) s -= q.budgetMinor !== undefined && q.budgetMinor !== null ? 6 : 2;
  if (e.distanceKm !== null) s -= Math.max(0, e.distanceKm - 3) * 0.35;
  // A day out is a place or a big occasion, not a library session.
  if (q.dayOut) s -= e.categories.some((c) => DAY_OUT_EVENTS.has(c)) ? 2 : 15;
  const restricted = !input.ai;
  return {
    id: `event:${e.id}`,
    kind: 'event',
    restricted,
    name: e.title,
    // With no category the listing says nothing of what it is: say so, so nothing is guessed from the title.
    what: onlyFallbackCategory(e) || !e.categories.length ? 'Event (type not listed)' : (EVENT_WHAT[e.categories.find((c) => EVENT_WHAT[c as LocalEventCategory]) as LocalEventCategory] ?? 'Event'),
    categories: cats,
    date,
    times,
    allDay: e.allDay || !e.startTime,
    hours: null,
    openNow: null,
    price,
    distanceKm: e.distanceKm !== null ? Math.round(e.distanceKm * 10) / 10 : null,
    distanceApprox: e.distanceApprox,
    distanceBand: distanceBand(e.distanceKm),
    travelMinutes: null,
    town: e.town || null,
    venue: restricted ? null : e.venue || null,
    indoor,
    ageMin: typeof e.ageMin === 'number' ? e.ageMin : null,
    hygiene: null,
    facilities: [],
    notable: null,
    saved: e.saved,
    reasons,
    tasteReasons,
    source: e.sources.map((x) => x.label).join(', '),
    attribution: null,
    credits: input.credits,
    url: e.bookingUrl ?? e.url,
    score: s,
    group: `event:${e.categories[0] ?? 'other'}`,
  };
}

/** Which of two showings of a film to offer: the nearer (a known distance before an unknown one), then the sooner. */
function nearerShowing(a: Scored, b: Scored): number {
  const km = (c: Scored) => c.distanceKm ?? Number.POSITIVE_INFINITY;
  return (km(a) === km(b) ? 0 : km(a) - km(b)) || (a.times[0] ?? '99').localeCompare(b.times[0] ?? '99');
}

/**
 * Rank everything the household has for this question. Showings of one film (or one event) on the same day collapse
 * into one candidate with all its times; a film at several cinemas is offered at the nearest, with that cinema's own
 * times, distance and score. Then a little variety: a third museum or a fourth takeaway in a row slides down.
 */
export function rankThings(q: ThingsQuery, ctx: ThingsContext): ThingsResult {
  const dates = datesBetween(q.from, q.to);
  const dateSet = new Set(dates);
  const scored: Scored[] = [];
  for (const p of ctx.places) {
    const c = scorePlaceCandidate(p, q, ctx, dates);
    if (c) scored.push(c);
  }
  let withheld = 0;
  const byShowing = new Map<string, Scored>();
  const venueOf = new Map<Scored, string>();
  for (const input of ctx.events) {
    if (!input.picks) { withheld++; continue; }
    const c = scoreEventCandidate(input, q, ctx, dateSet);
    if (!c) continue;
    // Sessions of one name at two venues are two things.
    const key = `${c.name.toLowerCase()}|${c.date}|${c.town ?? ''}${input.event.session ? `|${input.event.venue.trim().toLowerCase()}` : ''}`;
    const prior = byShowing.get(key);
    const venue = input.event.venue.trim().toLowerCase();
    venueOf.set(c, venue);
    if (prior && input.event.categories.includes('cinema')) {
      const keep = nearerShowing(c, prior) < 0 ? c : prior;
      // Times are joined only for one cinema: another cinema's times are not offered under this one.
      if (venue && venue === venueOf.get(prior) && !c.allDay && !prior.allDay) {
        keep.times = [...new Set([...prior.times, ...c.times])].sort();
        keep.score = Math.max(prior.score, c.score);
      }
      byShowing.set(key, keep);
      continue;
    }
    if (prior && !c.allDay && !prior.allDay) {
      prior.times = [...new Set([...prior.times, ...c.times])].sort();
      prior.score = Math.max(prior.score, c.score);
      continue;
    }
    if (!prior) byShowing.set(key, c);
  }
  scored.push(...byShowing.values());
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const seen = new Map<string, number>();
  const titles = new Map<string, number>();
  const varied = scored.map((c) => {
    const n = seen.get(c.group) ?? 0;
    seen.set(c.group, n + 1);
    // The same session at another library, or another branch of a chain, slides further.
    const key = c.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const same = titles.get(key) ?? 0;
    titles.set(key, same + 1);
    return { c, s: c.score - Math.max(0, n - 1) * 6 - same * 15 };
  });
  varied.sort((a, b) => b.s - a.s || a.c.id.localeCompare(b.c.id));
  const limit = Math.min(Math.max(q.limit ?? 12, 1), 30);
  return {
    candidates: varied.slice(0, limit).map(({ c, s }) => {
      const { group: _group, ...rest } = c;
      return { ...rest, score: Math.round(s * 10) / 10 };
    }),
    withheld,
    considered: scored.length,
  };
}
