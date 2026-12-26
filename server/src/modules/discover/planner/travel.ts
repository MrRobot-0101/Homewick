/**
 * Travel time between two points. Without a routing service this is an ESTIMATE: straight-line distance times a
 * detour factor, at a cautious average speed, plus time to park or wait. It is labelled as an estimate everywhere
 * it is shown and never treated as a guarantee: a stop whose estimate is close to the household's limit is kept
 * but marked as something to check.
 *
 * A routing provider can be plugged in (`RouteProvider`); its answers are labelled `route`. None is built in, so
 * self-hosted households need no extra service.
 */
import type { PlanTravelLeg, PlanTravelMode } from '@homewick/shared';

export interface Point {
  latitude: number;
  longitude: number;
}

export interface RouteProvider {
  /** Minutes and km by the given mode, or null when unknown. Must never throw. */
  route(from: Point, to: Point, mode: PlanTravelMode, departAt: Date): Promise<{ minutes: number; km: number } | null>;
}

/** Detour factor (road distance over straight line), average speed km/h, fixed minutes (parking, waiting). */
const PROFILE: Record<PlanTravelMode, { detour: number; kmh: number; fixed: number }> = {
  car: { detour: 1.35, kmh: 42, fixed: 8 },
  'public-transport': { detour: 1.4, kmh: 20, fixed: 12 },
  walk: { detour: 1.25, kmh: 4.5, fixed: 0 },
  cycle: { detour: 1.3, kmh: 14, fixed: 3 },
};

export function haversineKm(a: Point, b: Point): number {
  const R = 6371;
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** An estimated leg. Under 400 m on foot is treated as a short walk even when the household drives. */
export function estimateLeg(from: Point, to: Point, mode: PlanTravelMode): PlanTravelLeg {
  const straight = haversineKm(from, to);
  const effective: PlanTravelMode = straight < 0.4 ? 'walk' : mode;
  const p = PROFILE[effective];
  const km = straight * p.detour;
  const minutes = Math.max(effective === 'walk' ? 2 : 5, Math.round((km / p.kmh) * 60 + p.fixed));
  return { minutes, km: Math.round(km * 10) / 10, mode: effective, basis: 'estimate' };
}

/** How far the household could get in `minutes` by `mode`, straight-line km (for search radius and region cells). */
export function reachKm(minutes: number, mode: PlanTravelMode): number {
  const p = PROFILE[mode];
  return Math.max(1, ((Math.max(0, minutes - p.fixed) / 60) * p.kmh) / p.detour);
}

/** Minutes to go `km` in a straight line by `mode`, parking or waiting included: the other way round from `reachKm`. */
export function minutesForKm(km: number, mode: PlanTravelMode): number {
  const p = PROFILE[mode];
  return Math.ceil(((km * p.detour) / p.kmh) * 60 + p.fixed);
}

/** Round to about 1 km, so a stored or shared origin is never an exact address. */
export function approximate(p: Point): Point {
  return { latitude: Math.round(p.latitude * 100) / 100, longitude: Math.round(p.longitude * 100) / 100 };
}

export const KM_PER_MILE = 1.609344;

/** Midpoint of two areas (meet halfway). Good enough at UK scale. */
export function midpoint(a: Point, b: Point): Point {
  return { latitude: (a.latitude + b.latitude) / 2, longitude: (a.longitude + b.longitude) / 2 };
}

export function directionsUrl(to: Point, mode: PlanTravelMode): string {
  const travelmode = mode === 'public-transport' ? 'transit' : mode === 'cycle' ? 'bicycling' : mode === 'walk' ? 'walking' : 'driving';
  return `https://www.google.com/maps/dir/?api=1&destination=${to.latitude.toFixed(5)},${to.longitude.toFixed(5)}&travelmode=${travelmode}`;
}
