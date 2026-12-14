/**
 * Synthetic places for tests, the public demo and screenshots. Every place is fictional (the names say so), so
 * nothing here implies a real business, price or opening time.
 *
 * - `fixturePlaces()`: the Blackpool-area bundle from the regional catalogue contract (fixtures/regional-gctf.json).
 * - `demoPlaces()`: the same places moved to the demo household's made-up town of Larkmoor, with Wendleshire towns.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PlannerPlace } from './model.js';
import { fromRegionalItem, type RegionalItem } from './places.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface Bundle {
  contract: string;
  cell: string;
  generatedAt: string;
  freshness: { provider: string; fetchedAt: string; staleAfter: string; status: 'fresh' | 'stale' | 'expired' }[];
  items: RegionalItem[];
  next: string | null;
}

export function fixtureBundle(): Bundle {
  return JSON.parse(readFileSync(path.join(here, 'fixtures', 'regional-gctf.json'), 'utf8')) as Bundle;
}

export const BLACKPOOL = { latitude: 53.82, longitude: -3.04, label: 'Blackpool' };

export function placesFromBundle(b: Bundle, now: Date): PlannerPlace[] {
  const stale = new Map(b.freshness.map((f) => [f.provider, f.staleAfter]));
  return b.items.map((i) => fromRegionalItem(i, stale.get(i.provider) ?? null, now)).filter((p): p is PlannerPlace => p !== null);
}

export function fixturePlaces(now = new Date('2026-12-14T09:00:00Z')): PlannerPlace[] {
  return placesFromBundle(fixtureBundle(), now);
}

const DEMO_TOWNS: Record<string, string> = {
  Blackpool: 'Larkmoor', 'Poulton-le-Fylde': 'Fernhollow', Lytham: 'Ashby Wendle', Pilling: 'Kestrel Bridge', Hambleton: 'Little Oakham',
  Fleetwood: 'Brackenwick', 'Dunsop Bridge': 'Wendlebrook',
};

/** The fixture moved to Larkmoor (52.2, -1.2), keeping every distance the same. */
export function demoPlaces(now = new Date()): PlannerPlace[] {
  const dLat = 52.2 - BLACKPOOL.latitude;
  const dLon = -1.2 - BLACKPOOL.longitude;
  const b = fixtureBundle();
  // Keep the demo's dates current: freshness is relative to today, and the flying display is on the coming Saturday.
  for (const f of b.freshness) f.staleAfter = new Date(now.getTime() + 7 * 86_400_000).toISOString();
  const day = now.getUTCDay();
  const sat = new Date(now.getTime() + (((6 - day + 7) % 7) || 7) * 86_400_000).toISOString().slice(0, 10);
  for (const i of b.items) {
    if (i.type === 'event' && i.start && i.end) {
      // Same local clock time on the coming Saturday (12:00/13:00 UTC is 13:00 in winter; the demo accepts the hour's drift in summer).
      i.start = `${sat}${i.start.slice(10)}`;
      i.end = `${sat}${i.end.slice(10)}`;
    }
  }
  return placesFromBundle(b, now).map((p) => ({
    ...p,
    id: p.id.replace(/^fixture:/, 'demo:'),
    provider: 'demo',
    providerLabel: 'Sample data',
    name: p.name.replace(/\bFylde\b/g, 'Wendle'),
    latitude: p.latitude === null ? null : Math.round((p.latitude + dLat) * 10_000) / 10_000,
    longitude: p.longitude === null ? null : Math.round((p.longitude + dLon) * 10_000) / 10_000,
    town: p.town ? (DEMO_TOWNS[p.town] ?? p.town) : null,
    website: null,
    evidenceUrl: null,
    event: p.event ? { ...p.event, placeId: p.event.placeId?.replace(/^fixture:/, 'demo:') ?? null } : null,
    lastCheckedAt: now.toISOString(),
  }));
}
