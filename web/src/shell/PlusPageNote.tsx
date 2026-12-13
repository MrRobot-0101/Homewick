import { useLocation } from 'react-router-dom';
import type { FeatureId } from '@homewick/shared';
import { PlusNotice } from '../lib/licence';

/**
 * Pages whose capability is part of Plus, by path (longest match wins). Only for the explanation at the top of
 * the page: the server enforces every one of these on each request whatever this shows.
 */
const PAGES: [prefix: string, feature: FeatureId | null][] = [
  ['/money', 'money.budget'],
  ['/money/forecast', 'money.forecast'],
  ['/vehicles', 'vehicles.manage'],
  ['/occasions', 'occasions.manage'],
  ['/occasions/dates', 'occasions.dateNights'],
  ['/trips', 'trips.manage'],
  ['/house', 'house.property'],
  ['/house/emergency', null],
  ['/house/projects', 'house.projects'],
  ['/house/inventory', 'house.projects'],
  ['/house/moving', 'house.moving'],
  ['/meals/inventory', 'meals.pantry'],
  ['/renewals/energy', 'renewals.advanced'],
  ['/smarthome', 'integrations.homeAssistant'],
];

export function featureForPage(pathname: string): FeatureId | null {
  let best: [string, FeatureId | null] | null = null;
  for (const p of PAGES) {
    if ((pathname === p[0] || pathname.startsWith(`${p[0]}/`)) && (!best || p[0].length > best[0].length)) best = p;
  }
  return best?.[1] ?? null;
}

/** A short, quiet explanation at the top of a Plus page on Free (nothing on Plus, the trial or for pages in Free). */
export function PlusPageNote() {
  const { pathname } = useLocation();
  const feature = featureForPage(pathname);
  if (!feature) return null;
  return (
    <div className="shell__plus-note">
      <PlusNotice feature={feature} compact />
    </div>
  );
}
