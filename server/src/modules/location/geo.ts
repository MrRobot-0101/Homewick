/**
 * Pure geography helpers for the location module: distances, geofences with
 * hysteresis, friendly labels and rough travel-time estimates. No I/O in here
 * so everything can be unit tested with plain numbers.
 */
import type { ID, Place, TravelMode } from '@homewick/shared';

export interface LatLng {
  latitude: number;
  longitude: number;
}

const EARTH_RADIUS_M = 6_371_008.8;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* ───────────────────────────── Geofences ───────────────────────────── */

/** Fixes less certain than this are discarded outright. */
export const MAX_ACCURACY_M = 1_500;

/**
 * How far beyond a geofence's radius someone must be before we say they have
 * left it. GPS jitter of a few tens of metres at the boundary must not flap
 * between "at" and "not at", and a vague fix must be clearly outside.
 */
export function exitMarginM(radiusM: number, accuracyM: number | null | undefined): number {
  return Math.max(50, radiusM * 0.25, Math.min(accuracyM ?? 0, 400));
}

/** A fix too vague to say someone has newly arrived inside a geofence of this radius. */
function tooCoarseToEnter(radiusM: number, accuracyM: number | null | undefined): boolean {
  return (accuracyM ?? 0) > Math.max(250, radiusM * 1.5);
}

/**
 * Which saved place a fix is "at".
 *
 * - Entering needs the fix to be inside the radius (nearest centre wins when
 *   geofences overlap) and reasonably accurate.
 * - Once inside, the member stays "at" that place until the fix is beyond
 *   radius + exit margin — unless they are only in the margin band and
 *   squarely inside a different place.
 */
export function resolvePlace<P extends Pick<Place, 'id' | 'latitude' | 'longitude' | 'radiusM'>>(
  fix: LatLng & { accuracyM?: number | null },
  places: readonly P[],
  previousPlaceId: ID | null,
): P | null {
  let entered: P | null = null;
  let enteredDistance = Infinity;
  for (const p of places) {
    const d = haversineM(fix, p);
    if (d <= p.radiusM && d < enteredDistance && (p.id === previousPlaceId || !tooCoarseToEnter(p.radiusM, fix.accuracyM))) {
      entered = p;
      enteredDistance = d;
    }
  }

  const previous = previousPlaceId ? places.find((p) => p.id === previousPlaceId) : undefined;
  if (previous) {
    const d = haversineM(fix, previous);
    if (d <= previous.radiusM) return previous;
    if (d <= previous.radiusM + exitMarginM(previous.radiusM, fix.accuracyM)) return entered ?? previous;
  }
  return entered;
}

/* ─────────────────────────────── Labels ─────────────────────────────── */

/** Beyond this distance from every saved place a member is just "Out and about". */
export const NEAR_PLACE_M = 3_000;

export function formatDistance(metres: number, units: 'metric' | 'imperial'): string {
  const value = units === 'imperial' ? metres / 1609.344 : metres / 1000;
  const unit = units === 'imperial' ? 'mi' : 'km';
  const shown = value >= 10 ? String(Math.round(value)) : Math.max(0.1, Math.round(value * 10) / 10).toFixed(1);
  return `${shown} ${unit}`;
}

/** "At School", "Near Home (0.8 km)" or "Out and about". Without `withDistance`: "Near Home". */
export function describeWhereabouts(
  fix: LatLng,
  at: Pick<Place, 'name'> | null,
  places: readonly Pick<Place, 'name' | 'latitude' | 'longitude'>[],
  units: 'metric' | 'imperial',
  withDistance = true,
): string {
  if (at) return `At ${at.name}`;
  let nearest: { name: string; d: number } | null = null;
  for (const p of places) {
    const d = haversineM(fix, p);
    if (!nearest || d < nearest.d) nearest = { name: p.name, d };
  }
  if (nearest && nearest.d <= NEAR_PLACE_M) return withDistance ? `Near ${nearest.name} (${formatDistance(nearest.d, units)})` : `Near ${nearest.name}`;
  return 'Out and about';
}

/* ───────────────────────────── Name matching ───────────────────────────── */

/** Lower-case, punctuation-free, single-spaced — used for matching and cache keys. */
export function normaliseText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const containsPhrase = (haystack: string, needle: string) => needle.length >= 3 && ` ${haystack} `.includes(` ${needle} `);

/**
 * Find the saved place an event's free-text location refers to: an exact name
 * or address match first, then a place name appearing inside the text
 * ("Football at School field" → School; longest name wins), then the text
 * appearing inside exactly one place name ("Tesco" → "Tesco Eastville").
 */
export function matchPlaceByName<P extends Pick<Place, 'name' | 'address'>>(text: string, places: readonly P[]): P | null {
  const wanted = normaliseText(text);
  if (!wanted) return null;
  const named = places.map((p) => ({ place: p, name: normaliseText(p.name), address: normaliseText(p.address) }));

  const exact = named.find((n) => n.name === wanted) ?? named.find((n) => n.address !== '' && n.address === wanted);
  if (exact) return exact.place;

  const inside = named.filter((n) => containsPhrase(wanted, n.name)).sort((a, b) => b.name.length - a.name.length);
  if (inside.length) return inside[0].place;

  const around = named.filter((n) => containsPhrase(n.name, wanted));
  return around.length === 1 ? around[0].place : null;
}

const UK_POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;

export interface GeocodeCandidate {
  query: string;
  /** False when the query is only part of the text (a town rather than the venue itself). */
  precise: boolean;
}

/**
 * Queries worth trying for a free-text location, best first: a UK postcode
 * found inside it, the whole text, then its comma-separated parts from the
 * end ("Hippodrome, St Augustine's Parade, Bristol" → "Bristol").
 */
export function geocodeCandidates(text: string, max = 4): GeocodeCandidate[] {
  const full = text.trim().replace(/\s+/g, ' ');
  if (!full) return [];
  const out: GeocodeCandidate[] = [];
  const seen = new Set<string>();
  const add = (query: string, precise: boolean) => {
    const q = query.trim();
    const key = normaliseText(q);
    if (q.length < 3 || !key || seen.has(key)) return;
    seen.add(key);
    out.push({ query: q, precise });
  };

  const postcode = UK_POSTCODE.exec(full);
  if (postcode) add(`${postcode[1]} ${postcode[2]}`.toUpperCase(), true);
  add(full, true);
  const parts = full.split(',').map((s) => s.replace(UK_POSTCODE, '').trim());
  if (parts.length > 1) for (const part of parts.reverse()) add(part, false);
  return out.slice(0, max);
}

/* ─────────────────────────── Travel estimates ─────────────────────────── */

/** Roads are never straight: straight-line distance × this ≈ distance travelled. */
export const DETOUR_FACTOR = 1.35;

/** Driving speed bands by distance into the journey: town, A-roads, motorway. */
const DRIVE_BANDS: { uptoKm: number; kmh: number }[] = [
  { uptoKm: 8, kmh: 30 },
  { uptoKm: 40, kmh: 55 },
  { uptoKm: Infinity, kmh: 85 },
];

/** Fixed minutes on top of moving time: parking and faff, unlocking the bike, waiting for the bus. */
const FIXED_MINUTES: Record<TravelMode, number> = { drive: 4, walk: 0, cycle: 2, transit: 8 };
const FLAT_SPEED_KMH: Record<Exclude<TravelMode, 'drive'>, number> = { walk: 4.8, cycle: 15, transit: 22 };

function driveMinutes(routeKm: number): number {
  let minutes = 0;
  let from = 0;
  for (const band of DRIVE_BANDS) {
    if (routeKm <= from) break;
    minutes += ((Math.min(routeKm, band.uptoKm) - from) / band.kmh) * 60;
    from = band.uptoKm;
  }
  return minutes;
}

export interface TravelGuess {
  /** Estimated distance travelled (straight line × detour factor), km to one decimal. */
  distanceKm: number;
  /** Whole minutes door to door. */
  minutes: number;
}

/**
 * Rough door-to-door travel time without a routing service. The first 8 km of
 * a drive are at town speed, the next 32 km at A-road speed and the rest at
 * motorway speed, so longer journeys never come out quicker than shorter ones.
 */
export function estimateTravel(straightLineKm: number, mode: TravelMode): TravelGuess {
  const routeKm = Math.max(0, straightLineKm) * DETOUR_FACTOR;
  const moving = mode === 'drive' ? driveMinutes(routeKm) : (routeKm / FLAT_SPEED_KMH[mode]) * 60;
  return {
    distanceKm: Math.round(routeKm * 10) / 10,
    minutes: Math.max(1, Math.round(moving + FIXED_MINUTES[mode])),
  };
}

/** Minutes of slack so people arrive a little early. */
export const ARRIVE_EARLY_MIN = 5;

/** When to set off: start − travel − 5 minutes. */
export function leaveAtFor(startMs: number, minutes: number): Date {
  return new Date(startMs - (minutes + ARRIVE_EARLY_MIN) * 60_000);
}

export const MODE_PHRASE: Record<TravelMode, string> = {
  drive: 'by car',
  walk: 'on foot',
  cycle: 'by bike',
  transit: 'by public transport',
};

/** "18 min", "1 h 5 min". */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
