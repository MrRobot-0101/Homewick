/**
 * OpenStreetMap permanent places via the Overpass API (ODbL; see the 'osm-overpass' provider entry).
 *
 * One query a day around the household's Discover home, within its Discover radius (at most 40 km): parks,
 * beaches, woods, viewpoints, picnic sites, nature reserves, museums, galleries, zoos and aquariums, farms,
 * markets, cafés, heritage sites, swimming pools, playgrounds. Only what OSM says: no invented prices or hours.
 * A missing `fee` tag is "unknown", never free. Marked unverified until it has been run against the live service.
 */
import type { SourceAdapter, SourceContext, SourceResult } from '../types.js';
import { SourceError } from '../types.js';
import type { RegionalItem } from '../../planner/places.js';

export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const MAX_RADIUS_M = 40_000;
const MAX_ELEMENTS = 600;

interface OsmElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/** The places kind's item: a regional-catalogue item from the household's own source. */
export type SourcedPlace = RegionalItem;

export function overpassQuery(lat: number, lon: number, radiusM: number): string {
  const r = Math.min(MAX_RADIUS_M, Math.max(1000, Math.round(radiusM)));
  const around = `(around:${r},${lat.toFixed(4)},${lon.toFixed(4)})`;
  const sel = [
    'nwr["leisure"~"^(park|nature_reserve|garden|playground|swimming_pool|sports_centre|picnic_table)$"]["name"]',
    'nwr["natural"~"^(beach|wood)$"]["name"]',
    'nwr["tourism"~"^(museum|gallery|viewpoint|picnic_site|zoo|aquarium|attraction|theme_park)$"]["name"]',
    'nwr["amenity"~"^(cafe|marketplace|theatre|cinema|community_centre|arts_centre)$"]["name"]',
    'nwr["historic"~"^(castle|ruins|monument|memorial|archaeological_site|building|manor)$"]["name"]',
    'nwr["shop"="farm"]["name"]',
  ];
  return `[out:json][timeout:60];(${sel.map((s) => s + around + ';').join('')});out center tags ${MAX_ELEMENTS};`;
}

const yesNo = (v: string | undefined): 'yes' | 'no' | 'limited' | 'unknown' => (v === 'yes' || v === 'designated' ? 'yes' : v === 'no' ? 'no' : v === 'limited' ? 'limited' : 'unknown');

export function categoriesForTags(t: Record<string, string>): string[] {
  const c = new Set<string>();
  const add = (...x: string[]) => x.forEach((y) => c.add(y));
  switch (t.leisure) {
    case 'park': case 'garden': add('park'); break;
    case 'nature_reserve': add('walk', 'woodland'); break;
    case 'playground': add('playground'); break;
    case 'swimming_pool': add('swimming', 'rainy-day'); break;
    case 'sports_centre': add('sport', 'rainy-day'); break;
    case 'picnic_table': add('picnic'); break;
  }
  if (t.natural === 'beach') add('beach', 'walk');
  if (t.natural === 'wood') add('woodland', 'walk');
  switch (t.tourism) {
    case 'museum': add('museum', 'rainy-day'); break;
    case 'gallery': add('gallery', 'rainy-day'); break;
    case 'viewpoint': add('scenic'); break;
    case 'picnic_site': add('picnic'); break;
    case 'zoo': case 'aquarium': add('animals'); break;
    case 'attraction': case 'theme_park': add('park'); break;
  }
  switch (t.amenity) {
    case 'cafe': add('cafe', 'food'); break;
    case 'marketplace': add('market'); break;
    case 'theatre': add('theatre', 'rainy-day'); break;
    case 'cinema': add('cinema', 'rainy-day'); break;
    case 'community_centre': add('community'); break;
    case 'arts_centre': add('workshop', 'gallery'); break;
  }
  if (t.historic) add('heritage');
  if (t.shop === 'farm') add('farm', 'food');
  if (t.wheelchair === 'yes' && (c.has('walk') || c.has('park'))) add('accessible-route');
  return [...c];
}

export function osmItem(e: OsmElement, checkedAt: string): SourcedPlace | null {
  const t = e.tags ?? {};
  const lat = e.lat ?? e.center?.lat;
  const lon = e.lon ?? e.center?.lon;
  if (!t.name || typeof lat !== 'number' || typeof lon !== 'number') return null;
  const categories = categoriesForTags(t);
  if (!categories.length) return null;
  const indoor = ['museum', 'gallery'].includes(t.tourism ?? '') || ['cafe', 'theatre', 'cinema', 'arts_centre'].includes(t.amenity ?? '') || ['swimming_pool', 'sports_centre'].includes(t.leisure ?? '') ? (t.leisure === 'swimming_pool' && t.indoor !== 'yes' && t.covered !== 'yes' ? null : true) : ['park', 'nature_reserve', 'garden', 'playground'].includes(t.leisure ?? '') || t.natural || t.tourism === 'viewpoint' || t.tourism === 'picnic_site' ? false : null;
  const dog = t.dog === 'yes' ? 'yes' : t.dog === 'leashed' ? 'leashed' : t.dog === 'no' ? 'no' : 'unknown';
  const fee = t.fee === 'no' ? 'free' : t.fee === 'yes' ? 'paid' : t.fee === 'donation' ? 'donation' : 'unknown';
  const website = (t.website ?? t['contact:website'] ?? '').trim();
  const id = `${e.type}/${e.id}`;
  return {
    id: `osm-overpass:${id}`,
    type: 'place',
    provider: 'osm-overpass',
    name: t.name.slice(0, 200),
    categories,
    location: { lat, lon, accuracy: e.type === 'node' ? 'exact' : 'approximate', town: (t['addr:city'] ?? t['addr:town'] ?? t['addr:village'] ?? '').slice(0, 100), postcode: t['addr:postcode'] ?? null },
    evidenceUrl: `https://www.openstreetmap.org/${id}`,
    website: /^https:\/\//.test(website) ? website : null,
    lastCheckedAt: checkedAt,
    status: t.disused === 'yes' || t['disused:amenity'] ? 'closed' : 'open',
    rights: { attribution: '© OpenStreetMap contributors, ODbL 1.0', aiSummaries: true, spokenBriefings: true, cacheMaxMinutes: 7 * 24 * 60, redistribution: true },
    openingHours: t.opening_hours ? t.opening_hours.slice(0, 255) : null,
    seasonalMonths: null,
    indoor,
    fee,
    prices: [],
    dogs: dog,
    wheelchair: yesNo(t.wheelchair),
    ageMin: null,
    parking: { available: null, feeKnown: false },
  };
}

export const osmPlaces: SourceAdapter<SourcedPlace> = {
  id: 'osm-places',
  label: 'OpenStreetMap places',
  kind: 'places',
  method: 'api',
  homepage: 'https://www.openstreetmap.org/',
  terms: 'ODbL 1.0: attribution required, share-alike for derived databases. Overpass public instance fair use (checked 2026-12-14).',
  minIntervalMinutes: 24 * 60,
  minRequestGapMs: 2000,
  dailyCallLimit: 20,
  enabledByDefault: false,
  verified: false,
  priority: 1,
  async fetch(ctx: SourceContext): Promise<SourceResult<SourcedPlace>> {
    if (!ctx.home) throw new SourceError('Set where home is in Discover settings first.');
    const body = overpassQuery(ctx.home.latitude, ctx.home.longitude, ctx.radiusKm * 1000);
    const res = await ctx.fetch(`${OVERPASS_URL}?data=${encodeURIComponent(body)}`, { accept: 'application/json', maxBytes: 8 * 1024 * 1024, timeoutMs: 75_000 });
    if (res.status === 429) throw new SourceError('OpenStreetMap asked us to slow down.', 120);
    if (res.status !== 200) throw new SourceError(`OpenStreetMap answered ${res.status}.`);
    let data: { elements?: OsmElement[] };
    try {
      data = JSON.parse(res.text) as { elements?: OsmElement[] };
    } catch {
      throw new SourceError('OpenStreetMap sent something that was not JSON.');
    }
    const at = ctx.now.toISOString();
    const items = (data.elements ?? []).map((e) => osmItem(e, at)).filter((x): x is SourcedPlace => x !== null);
    return { items, complete: (data.elements ?? []).length < MAX_ELEMENTS, note: `${items.length} places` };
  },
};
