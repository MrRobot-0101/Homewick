/**
 * OpenStreetMap permanent places via the Overpass API (ODbL; see the 'osm-overpass' provider entry).
 *
 * One query a day around the household's Discover home, within its Discover radius (at most 40 km): parks,
 * beaches, woods, viewpoints, picnic sites, nature reserves, museums, galleries, zoos and aquariums, farms,
 * markets, cafés, restaurants, pubs, takeaways, heritage sites, swimming pools, playgrounds, indoor play and bowling.
 * OpenStreetMap answers with points before outlines, and a limited answer is cut from the end. So parks, play areas
 * and beaches (mostly outlines) have their own limit, as have places to eat, and what is near is asked for first.
 * Only what OSM says: no invented prices or hours.
 * A missing `fee` tag is "unknown", never free. Marked unverified until it has been run against the live service.
 */
import type { SourceAdapter, SourceContext, SourceResult } from '../types.js';
import { SourceError } from '../types.js';
import type { RegionalItem } from '../../planner/places.js';

export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const MAX_RADIUS_M = 40_000;
/** Asked for on its own first, so that a busy area does not crowd out what is closest. */
const NEAR_RADIUS_M = 5_000;

interface OsmElement {
  /** `count`: how many a part of the question found, before its limit. */
  type: 'node' | 'way' | 'relation' | 'count';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/** The places kind's item: a regional-catalogue item from the household's own source. */
export type SourcedPlace = RegionalItem;

/** What is asked for, each part with the most taken from near home and from further out. */
const PARTS: { near: number; far: number; select: string[] }[] = [
  // Parks, play areas and beaches.
  {
    near: 1000,
    far: 600,
    select: ['nwr["leisure"~"^(park|nature_reserve|garden|playground)$"]["name"]', 'nwr["natural"="beach"]["name"]'],
  },
  // Places to eat.
  { near: 800, far: 500, select: ['nwr["amenity"~"^(cafe|restaurant|fast_food|pub|ice_cream)$"]["name"]'] },
  // Everything else.
  {
    near: 1000,
    far: 800,
    select: [
      'nwr["leisure"~"^(swimming_pool|sports_centre|water_park|picnic_table|indoor_play|trampoline_park|bowling_alley|miniature_golf)$"]["name"]',
      'nwr["natural"="wood"]["name"]',
      'nwr["tourism"~"^(museum|gallery|viewpoint|picnic_site|zoo|aquarium|attraction|theme_park)$"]["name"]',
      'nwr["amenity"~"^(marketplace|theatre|cinema|community_centre|arts_centre)$"]["name"]',
      'nwr["historic"~"^(castle|ruins|monument|memorial|archaeological_site|building|manor)$"]["name"]',
      'nwr["shop"="farm"]["name"]',
    ],
  },
];

/** The question, and the limit of each of its outputs in turn. */
function question(lat: number, lon: number, radiusM: number): { query: string; limits: number[] } {
  const r = Math.min(MAX_RADIUS_M, Math.max(1000, Math.round(radiusM)));
  const around = (m: number) => `(around:${m},${lat.toFixed(4)},${lon.toFixed(4)})`;
  const limits: number[] = [];
  const statements = PARTS.map((part, i) => {
    const set = (name: string, m: number) => `(${part.select.map((s) => s + around(m) + ';').join('')})->.${name};`;
    const output = (name: string, limit: number) => {
      limits.push(limit);
      return `.${name} out count;.${name} out center tags ${limit};`;
    };
    const near = set(`n${i}`, Math.min(r, NEAR_RADIUS_M)) + output(`n${i}`, part.near);
    return r <= NEAR_RADIUS_M ? near : `${near}${set(`a${i}`, r)}(.a${i}; - .n${i};)->.f${i};${output(`f${i}`, part.far)}`;
  });
  return { query: `[out:json][timeout:60];${statements.join('')}`, limits };
}

export const overpassQuery = (lat: number, lon: number, radiusM: number): string => question(lat, lon, radiusM).query;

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
    case 'water_park': add('swimming'); break;
    case 'indoor_play': add('playground', 'rainy-day'); break;
    case 'trampoline_park': case 'bowling_alley': add('sport', 'rainy-day'); break;
    case 'miniature_golf': add('sport'); break;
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
    case 'cafe': case 'ice_cream': add('cafe', 'food'); break;
    case 'restaurant': case 'fast_food': case 'pub': add('food'); break;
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

const shortSights = ['monument', 'memorial', 'cannon', 'wayside_cross'];

/** The one tag that says best what the place is ("amenity=cafe"), for how it is named and grouped. */
export function osmTagFor(t: Record<string, string>): string | undefined {
  const pick = (key: string, values?: string[]) => (t[key] && (!values || values.includes(t[key]!)) ? `${key}=${t[key]}` : undefined);
  return (
    pick('tourism', ['museum', 'gallery', 'zoo', 'aquarium', 'theme_park']) ??
    pick('amenity', ['cinema', 'theatre', 'cafe', 'restaurant', 'fast_food', 'pub', 'ice_cream', 'marketplace']) ??
    pick('leisure') ??
    pick('natural') ??
    pick('shop') ??
    pick('historic', shortSights) ??
    pick('tourism') ??
    pick('amenity') ??
    pick('historic')
  );
}

export function osmItem(e: OsmElement, checkedAt: string): SourcedPlace | null {
  const t = e.tags ?? {};
  const lat = e.lat ?? e.center?.lat;
  const lon = e.lon ?? e.center?.lon;
  if (!t.name || typeof lat !== 'number' || typeof lon !== 'number') return null;
  if (['private', 'no', 'members', 'customers'].includes(t.access ?? '')) return null;
  // A pub that says it serves no food is not a place to eat.
  if (t.amenity === 'pub' && t.food === 'no') return null;
  const categories = categoriesForTags(t);
  if (!categories.length) return null;
  const indoor = ['museum', 'gallery'].includes(t.tourism ?? '') || ['cafe', 'restaurant', 'fast_food', 'pub', 'ice_cream', 'theatre', 'cinema', 'arts_centre'].includes(t.amenity ?? '') || ['swimming_pool', 'sports_centre', 'indoor_play', 'trampoline_park', 'bowling_alley'].includes(t.leisure ?? '') ? (t.leisure === 'swimming_pool' && t.indoor !== 'yes' && t.covered !== 'yes' ? null : true) : ['park', 'nature_reserve', 'garden', 'playground'].includes(t.leisure ?? '') || t.natural || t.tourism === 'viewpoint' || t.tourism === 'picnic_site' ? false : null;
  const dog = t.dog === 'yes' ? 'yes' : t.dog === 'leashed' ? 'leashed' : t.dog === 'no' ? 'no' : 'unknown';
  const fee = t.fee === 'no' ? 'free' : t.fee === 'yes' ? 'paid' : t.fee === 'donation' ? 'donation' : 'unknown';
  const website = (t.website ?? t['contact:website'] ?? '').trim();
  const osmTag = osmTagFor(t);
  const quickStop = osmTag?.startsWith('historic=') && shortSights.includes(t.historic ?? '');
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
    osmTag,
    ...(quickStop ? { typicalMinutes: { min: 15, max: 30, basis: 'category-default' as const } } : {}),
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
    const { query, limits } = question(ctx.home.latitude, ctx.home.longitude, ctx.radiusKm * 1000);
    const res = await ctx.fetch(`${OVERPASS_URL}?data=${encodeURIComponent(query)}`, { accept: 'application/json', maxBytes: 8 * 1024 * 1024, timeoutMs: 75_000 });
    if (res.status === 429) throw new SourceError('OpenStreetMap asked us to slow down.', 120);
    if (res.status !== 200) throw new SourceError(`OpenStreetMap answered ${res.status}.`);
    let data: { elements?: OsmElement[]; remark?: string };
    try {
      data = JSON.parse(res.text) as { elements?: OsmElement[]; remark?: string };
    } catch {
      throw new SourceError('OpenStreetMap sent something that was not JSON.');
    }
    const at = ctx.now.toISOString();
    const elements = data.elements ?? [];
    // One element may answer two parts of the question.
    const items = [...new Map(elements.flatMap((e) => (e.type === 'count' ? [] : [osmItem(e, at)])).flatMap((x) => (x ? [[x.id, x] as const] : []))).values()];
    // Everything found was sent: no part was cut at its limit, and the server did not give up part-way.
    const found = elements.filter((e) => e.type === 'count').map((e) => Number(e.tags?.total));
    const complete = !data.remark && found.length === limits.length && found.every((n, i) => n <= limits[i]!);
    return { items, complete, note: `${items.length} places` };
  },
};
