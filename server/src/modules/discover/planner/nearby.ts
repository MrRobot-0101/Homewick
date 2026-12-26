/**
 * "Places near you": the places the household's server already holds for Plan my day (the Homewick Cloud catalogue,
 * the household's own OpenStreetMap source, or the demo's samples), as a list to browse. Nothing is fetched and nothing
 * is stored: this only reads what is there, inside each provider's cache time.
 *
 * One entry per place (places-merge.ts), in the order of places-rank.ts or nearest first. Pure functions; the route
 * (routes.ts) decides who may ask and passes in the places.
 */
import { PLACE_GROUP_LABEL, type HiddenPlace, type NearbyPlace, type NearbyPlacesPage, type PlaceGroup, type PlaceOpening, type PlanTravelMode } from '@homewick/shared';
import { addDays } from '../../../core/util.js';
import { findTown } from '../events/model.js';
import { clock, hoursOn, minutesOf } from './hours.js';
import { kindOf, type PlannerPlace, type SpotKind } from './model.js';
import { plain, type Spot } from './places-merge.js';
import { rank, type RankContext } from './places-rank.js';
import { HYGIENE_CREDIT, placeWhat } from './things.js';
import { directionsUrl, haversineKm } from './travel.js';

/* ───────── Groups ───────── */

const TAG_GROUP: [RegExp, PlaceGroup][] = [
  [/^amenity=(cinema|theatre)$/, 'cinema-theatre'],
  [/^leisure=(indoor_play|trampoline_park|bowling_alley|miniature_golf|amusement_arcade)$/, 'indoor-fun'],
  [/^leisure=(swimming_pool|sports_centre|water_park)$/, 'sport'],
  [/^amenity=(restaurant|cafe|fast_food|pub|ice_cream|bar)$/, 'food'],
  [/^(amenity=marketplace|shop=.*)$/, 'shops'],
  [/^(tourism=(museum|gallery|zoo|aquarium|theme_park|attraction)|historic(=.*)?)$/, 'museums'],
  [/^(leisure=(park|nature_reserve|playground|garden)|natural=(beach|wood)|tourism=(viewpoint|picnic_site)|man_made=pier)$/, 'outdoors'],
];

/** Tried in this order: the first that any category matches is the place's one group. */
const CATEGORY_GROUP: [string[], PlaceGroup][] = [
  [['cinema', 'theatre'], 'cinema-theatre'],
  [['swimming', 'sport'], 'sport'],
  [['museum', 'gallery', 'animals'], 'museums'],
  [['market', 'shop'], 'shops'],
  [['cafe', 'food'], 'food'],
  [['playground', 'park', 'beach', 'woodland', 'walk', 'scenic', 'picnic', 'stargazing', 'accessible-route'], 'outdoors'],
  // A listed building or old site: only when nothing above says what the place is now.
  [['heritage', 'farm'], 'museums'],
];

const KIND_GROUP: Record<SpotKind, PlaceGroup> = {
  playground: 'outdoors', park: 'outdoors', beach: 'outdoors', woods: 'outdoors', view: 'outdoors', swim: 'sport', sports: 'sport', softplay: 'indoor-fun',
  active: 'indoor-fun', museum: 'museums', library: 'museums', zoo: 'museums', attraction: 'museums', history: 'museums', show: 'cinema-theatre',
  market: 'shops', cafe: 'food', eat: 'food',
};

export function groupOf(p: PlannerPlace): PlaceGroup {
  if (p.placeKind) return KIND_GROUP[p.placeKind];
  const tag = p.extras?.osmTag;
  if (tag) for (const [re, group] of TAG_GROUP) if (re.test(tag)) return group;
  // OpenStreetMap's farm shops come as "farm" and "food".
  if (p.categories.includes('farm') && p.categories.includes('food') && !p.categories.includes('animals')) return 'shops';
  for (const [cats, group] of CATEGORY_GROUP) if (p.categories.some((c) => cats.includes(c))) return group;
  return 'clubs';
}

export { onePerPlace } from './places-merge.js';

export const isCinema = (p: PlannerPlace): boolean => p.extras?.osmTag === 'amenity=cinema' || p.categories.includes('cinema');

/* ───────── Opening today ───────── */

/**
 * What can be said for certain about today. Null (say nothing) when the hours cannot be read, carry a note, may differ
 * on a bank holiday, give no closing time, or when an opening from last night may still be running.
 */
export function openingNow(p: Pick<PlannerPlace, 'openingHours' | 'seasonalMonths'>, today: string, minutes: number, bankHoliday: (date: string) => boolean): PlaceOpening | null {
  if (p.seasonalMonths?.length && !p.seasonalMonths.includes(Number(today.slice(5, 7)))) return { state: 'closed-today' };
  const spec = p.openingHours;
  if (!spec || spec.includes('"')) return null;
  const h = hoursOn(spec, today, bankHoliday(today));
  if (!h.known || h.holidayUncertain || h.closeUnknown) return null;
  // Spans that touch or overlap are one opening.
  const spans: [number, number][] = [];
  for (const [a, b] of [...h.intervals].sort((x, y) => x[0] - y[0])) {
    const last = spans[spans.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else spans.push([a, b]);
  }
  const now = spans.find(([a, b]) => a <= minutes && minutes < b);
  // A span that reaches midnight may run on: its closing time is not given here.
  if (now) return { state: 'open', closes: now[1] >= 1440 ? null : clock(now[1]) };
  // Last night's opening, until it has closed. With no closing time given, nothing is said before six.
  const yesterday = addDays(today, -1);
  const before = hoursOn(spec, yesterday, bankHoliday(yesterday));
  if (minutes < (before.pastMidnight ?? 0) || (before.closeUnknown && minutes < 6 * 60)) return null;
  if (!spans.length) return { state: 'closed-today' };
  const next = spans.find(([a]) => a > minutes);
  return next ? { state: 'opens-later', opens: clock(next[0]) } : { state: 'closed-now' };
}

/* ───────── Places someone has hidden ───────── */

/** Who had a part in an entry: named wherever it is shown. */
function sourcesShown(s: Spot): Pick<NearbyPlace, 'provider' | 'source' | 'attribution' | 'credits'> {
  return {
    provider: s.place.provider,
    source: s.providers.map((id) => s.records.find((r) => r.provider === id)!.providerLabel).join(', '),
    attribution: s.place.rights.attribution,
    credits: creditsOf(s),
  };
}

/** The entries someone has hidden, by name. A child is not shown an adults-only one, as in the list. */
export function hiddenList(spots: Spot[], child: boolean): HiddenPlace[] {
  return spots
    .filter((s) => !child || s.records.every((x) => (x.ageMin ?? 0) < 18))
    .map((s) => ({ id: s.place.id, name: s.place.name, kind: placeWhat(s.place), town: s.place.town, ...sourcesShown(s) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/* ───────── Cinemas with no film listed ───────── */

export interface FilmVenue {
  venue: string;
  town: string;
  address: string;
  postcode: string;
  /** The venue's own position, or its postcode's. */
  latitude: number | null;
  longitude: number | null;
}

const postcodeOf = (s: string | undefined): string => (s ?? '').replace(/\s/g, '').toUpperCase();
const CINEMA_WORDS = new Set(['the', 'cinema', 'cinemas', 'cineplex', 'theatre', 'screen', 'screens', 'and', 'of', 'at']);
const distinctive = (s: string): string[] => plain(s).split(' ').filter((w) => w && !CINEMA_WORDS.has(w));

/**
 * Might this cinema be a venue that already has films listed? Compared by postcode, position, name and town. When it
 * cannot be told apart, the answer is yes: a cinema is left out rather than shown twice.
 */
export function mayHaveFilms(p: PlannerPlace, v: FilmVenue): boolean {
  const pc = postcodeOf(p.postcode);
  if (pc && pc === postcodeOf(v.postcode)) return true;
  const at = { latitude: p.latitude!, longitude: p.longitude! };
  const words = distinctive(p.name);
  const theirs = distinctive(v.venue);
  // "CineWorld" and "Cine World" are one name.
  const shared = words.some((w) => theirs.includes(w)) || (!!words.length && words.join('') === theirs.join(''));
  const nameless = !words.length || !theirs.length;
  const town = plain(p.town ?? '');
  const theirTown = plain(v.town);
  const townsMayMatch = !town || !theirTown || town === theirTown;
  const exact = v.latitude !== null && v.longitude !== null;
  const centre = exact ? null : findTown(v.town, v.address);
  if (exact) {
    const km = haversineKm(at, { latitude: v.latitude!, longitude: v.longitude! });
    // The same name in the same town, also when the two positions are some way apart.
    if (km <= 0.4 || (shared && !!town && town === theirTown && km <= 10)) return true;
    if (p.accuracy !== 'area') return km <= 1.5 && shared;
  } else if (centre && haversineKm(at, centre) <= 5) return true;
  // No position to go by: the name and the town.
  if (shared) return townsMayMatch;
  // A listing with no position, no town we know and no name to tell it by could be this cinema.
  if (!exact && !centre && nameless) return townsMayMatch;
  return !!town && town === theirTown && (nameless || !exact);
}

/* ───────── The page ───────── */

export interface NearbyFilter {
  sort?: 'best' | 'near';
  group?: PlaceGroup;
  q?: string;
  openNow?: boolean;
  free?: boolean;
  indoor?: boolean;
  /** Cinemas that have no film listed. */
  noFilms?: boolean;
  limit: number;
  offset: number;
}

/** What "best for you now" goes by, apart from the places (see places-rank.ts). */
export type BestContext = Omit<RankContext, 'origin' | 'opening' | 'narrowed'> & {
  /** The day planned for: today, or tomorrow from the evening. */
  day: string;
  goodFor: 'today' | 'tomorrow';
};

export interface NearbyContext {
  origin: { latitude: number; longitude: number };
  today: string;
  minutes: number;
  bankHoliday: (date: string) => boolean;
  transport: PlanTravelMode;
  child: boolean;
  filmVenues: FilmVenue[];
  best: BestContext;
}

const FACILITIES: [keyof NonNullable<PlannerPlace['extras']>['facilities'], string][] = [
  ['highchair', 'High chairs'], ['changingTable', 'Baby changing'], ['kidsArea', 'Play area'], ['outdoorSeating', 'Outdoor seating'], ['toilets', 'Toilets'],
];

function priceOf(p: PlannerPlace): NearbyPlace['price'] {
  if (p.fee === 'free' || p.fee === 'donation' || p.fee === 'paid') return p.fee;
  const entry = p.prices.filter((x) => x.basis !== 'parking' && x.basis !== 'vehicle');
  return !entry.length ? null : entry.some((x) => x.amountMinor > 0) ? 'paid' : 'free';
}

/** The page a source's credit links to. */
function creditUrl(text: string): string | null {
  if (text.includes('OpenStreetMap')) return 'https://www.openstreetmap.org/copyright';
  if (text.includes('Open Government Licence')) return 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/';
  if (text.includes('CDLA-Permissive-2.0')) return 'https://cdla.dev/permissive-2-0/';
  if (text.includes('CC0')) return 'https://creativecommons.org/publicdomain/zero/1.0/';
  return null;
}

/** Every source that had a part in an entry, each with its own credit. */
function creditsOf(s: Spot): NearbyPlace['credits'] {
  const texts = new Set(s.records.map((r) => r.rights.attribution).filter((t): t is string => !!t));
  return [...texts].map((text) => ({ text, url: creditUrl(text) }));
}

/** Kinds of place out of doors that have no opening times by nature. */
const OPEN_AIR: ReadonlySet<SpotKind> = new Set<SpotKind>(['playground', 'park', 'beach', 'woods', 'view']);
const OPEN_AIR_CATEGORIES = ['walk', 'stargazing'];

/** Somewhere with no door to find shut. A pier, anything indoors or anywhere that charges to get in may have one. */
function openAir(p: PlannerPlace): boolean {
  if (p.indoor === true || priceOf(p) === 'paid' || p.extras?.osmTag === 'man_made=pier' || /\bpier\b/i.test(p.name)) return false;
  const kind = kindOf(p);
  return kind ? OPEN_AIR.has(kind) : p.categories.some((c) => OPEN_AIR_CATEGORIES.includes(c));
}

/** What can be said about the hours on the day being planned for. */
function plannedHours(p: PlannerPlace, day: string, minutes: number, bankHoliday: (date: string) => boolean): NearbyPlace['plannedHours'] {
  const o = openingNow(p, day, minutes, bankHoliday);
  if (o) return o.state === 'open' || o.state === 'opens-later' ? 'open' : 'closed';
  if (!p.openingHours) return openAir(p) ? 'open-air' : 'unlisted';
  return hoursOn(p.openingHours, day, bankHoliday(day)).holidayUncertain ? 'holiday' : 'unsure';
}

/** Every entry that matches the filters, in order. */
export function nearbyList(spots: Spot[], f: NearbyFilter, ctx: NearbyContext) {
  const words = plain(f.q ?? '').split(' ').filter(Boolean);
  const narrowed = !!(f.group || words.length || f.noFilms);
  const { day, goodFor, ...best } = ctx.best;
  const ranked = rank(ctx.child ? spots.filter((s) => s.records.every((x) => (x.ageMin ?? 0) < 18)) : spots, {
    ...best,
    origin: ctx.origin,
    narrowed,
    opening: (p) => {
      const o = openingNow(p, day, best.minutes, ctx.bankHoliday);
      if (o?.state !== 'open') return o;
      return { state: 'open', closesIn: o.closes ? minutesOf(o.closes) - best.minutes : null };
    },
  });
  const found: { spot: Spot; group: PlaceGroup; kind: string; km: number; opening: PlaceOpening | null; planned: NearbyPlace['plannedHours']; price: NearbyPlace['price']; reasons: string[]; recommended: boolean }[] = [];
  for (const { spot, km, reasons, recommended } of ranked) {
    const p = spot.place;
    const group = groupOf(p);
    if (f.group && group !== f.group) continue;
    if (f.noFilms && (!isCinema(p) || spot.records.some((r) => ctx.filmVenues.some((v) => mayHaveFilms(r, v))))) continue;
    if (f.indoor && p.indoor !== true) continue;
    const price = priceOf(p);
    if (f.free && price !== 'free' && price !== 'donation') continue;
    const kind = placeWhat(p);
    if (words.length) {
      const hay = plain(`${p.name} ${p.town ?? ''} ${kind} ${PLACE_GROUP_LABEL[group]}`);
      if (!words.every((w) => hay.includes(w))) continue;
    }
    const opening = openingNow(p, ctx.today, ctx.minutes, ctx.bankHoliday);
    if (f.openNow && opening?.state !== 'open') continue;
    // "Open now" would not be true of tomorrow morning.
    // Nearest first is about now; "best for you now" about the day planned for.
    const planned = f.sort === 'near' ? plannedHours(p, ctx.today, ctx.minutes, ctx.bankHoliday) : plannedHours(p, day, best.minutes, ctx.bankHoliday);
    found.push({ spot, group, kind, km, opening, planned, price, recommended, reasons: goodFor === 'tomorrow' ? reasons.map((r) => (r === 'Open now' ? `Open at ${clock(best.minutes)}` : r)) : reasons });
  }
  if (f.sort === 'near') found.sort((a, b) => a.km - b.km || a.spot.place.name.localeCompare(b.spot.place.name) || a.spot.place.id.localeCompare(b.spot.place.id));
  return found;
}

export type NearbyList = ReturnType<typeof nearbyList>;

/** One page of that list, as the app is told it. */
export function nearbyPage(spots: Spot[], f: NearbyFilter, ctx: NearbyContext, found: NearbyList = nearbyList(spots, f, ctx)): Pick<NearbyPlacesPage, 'places' | 'total' | 'offset' | 'goodFor'> {
  const goodFor = ctx.best.goodFor;
  return {
    total: found.length,
    offset: f.offset,
    goodFor,
    places: found.slice(f.offset, f.offset + f.limit).map(({ spot, group, kind, km, opening, planned, price, reasons, recommended }) => {
      const p = spot.place;
      return {
        id: p.id,
        name: p.name,
        group,
        kind,
        town: p.town,
        distanceKm: Math.round(km * 10) / 10,
        distanceApprox: p.accuracy === 'area',
        opening,
        plannedHours: planned,
        price,
        indoor: p.indoor,
        wheelchair: p.wheelchair === 'unknown' ? null : p.wheelchair,
        dogs: p.dogs === 'unknown' ? null : p.dogs,
        facilities: FACILITIES.filter(([k]) => p.extras?.facilities[k] === true).map(([, label]) => label),
        hygiene: p.extras?.hygiene ? { rating: p.extras.hygiene.rating, date: p.extras.hygiene.date, url: p.extras.hygiene.url, credit: HYGIENE_CREDIT } : null,
        website: p.website,
        mapUrl: directionsUrl({ latitude: p.latitude!, longitude: p.longitude! }, ctx.transport),
        ...sourcesShown(spot),
        reasons,
        recommended,
      };
    }),
  };
}
