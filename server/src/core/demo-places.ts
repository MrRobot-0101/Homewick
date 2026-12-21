/**
 * Demo mode's place search: a handful of made-up places around Larkmoor (the demo household's
 * made-up town), so the set-up screens and "Where home is" find something without going online.
 *
 * Served by the demo network guard in place of the real services (see `demoFixture`):
 *  - geocoding-api.open-meteo.com/v1/search?name=…   place names, matched by prefix (any word)
 *  - api.postcodes.io/postcodes/<postcode>            full postcodes
 *  - api.postcodes.io/outcodes/<outcode>              the outward half
 *  - api.postcodes.io/places?q=…                      place names, matched like the Open-Meteo search
 *
 * Every postcode is in "LK", which is not a UK postcode area, so none can belong to a real address.
 * Every answer carries `simulated: true`, which the geocoder passes on to the page.
 * A real install never loads any of this.
 */

export interface DemoPlace {
  name: string;
  county: string;
  latitude: number;
  longitude: number;
  /** A fictional postcode in the non-existent LK area. */
  postcode: string;
}

/** The fictional county the demo places are in. */
export const DEMO_COUNTY = 'Wendleshire';

export const DEMO_PLACES: readonly DemoPlace[] = [
  { name: 'Larkmoor', county: DEMO_COUNTY, latitude: 52.2, longitude: -1.2, postcode: 'LK4 7WB' },
  { name: 'Larkmoor Green', county: DEMO_COUNTY, latitude: 52.213, longitude: -1.187, postcode: 'LK5 2QS' },
  { name: 'Fernhollow', county: DEMO_COUNTY, latitude: 52.241, longitude: -1.268, postcode: 'LK7 3FH' },
  { name: 'Ashby Wendle', county: DEMO_COUNTY, latitude: 52.152, longitude: -1.118, postcode: 'LK9 1AW' },
  { name: 'Little Oakham', county: DEMO_COUNTY, latitude: 52.178, longitude: -1.312, postcode: 'LK12 6LO' },
  { name: 'Kestrel Bridge', county: DEMO_COUNTY, latitude: 52.268, longitude: -1.149, postcode: 'LK3 8KB' },
  { name: 'Brackenwick', county: DEMO_COUNTY, latitude: 52.121, longitude: -1.236, postcode: 'LK15 4BW' },
  { name: 'Wendlebrook', county: DEMO_COUNTY, latitude: 52.205, longitude: -1.052, postcode: 'LK18 9WD' },
];

const MAX_RESULTS = 6;
const squash = (s: string): string => s.toUpperCase().replace(/\s+/g, '');

/** Places whose name, or any word of it, starts with `query` (case and extra spaces ignored). */
export function matchDemoPlaces(query: string): DemoPlace[] {
  const q = query.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!q) return [];
  return DEMO_PLACES.filter((p) => {
    const name = p.name.toLowerCase();
    return name.startsWith(q) || name.split(' ').some((word) => word.startsWith(q));
  }).slice(0, MAX_RESULTS);
}

/** The place with this full postcode ("LK4 7WB", "lk47wb"), if any. */
export const demoPlaceByPostcode = (postcode: string): DemoPlace | undefined => DEMO_PLACES.find((p) => squash(p.postcode) === squash(postcode));

/** The place with this outward code ("LK4"), if any. */
export const demoPlaceByOutcode = (outcode: string): DemoPlace | undefined => DEMO_PLACES.find((p) => squash(p.postcode.split(' ')[0]) === squash(outcode));

/** Open-Meteo's geocoding answer, made from the demo places. */
export function simulatedPlaceSearch(url: URL): unknown {
  const results = matchDemoPlaces(url.searchParams.get('name') ?? '').map((p, i) => ({
    id: 900_000 + i,
    name: p.name,
    latitude: p.latitude,
    longitude: p.longitude,
    country_code: 'GB',
    country: 'United Kingdom',
    admin1: 'England',
    admin2: p.county,
    postcodes: [p.postcode],
    simulated: true,
  }));
  // Like the real service, no matches means no `results` at all.
  return results.length ? { results, generationtime_ms: 0.1, simulated: true } : { generationtime_ms: 0.1, simulated: true };
}

/** postcodes.io's answer for a full postcode or an outcode, or null for "no such postcode" (a 404). */
export function simulatedPostcodeLookup(url: URL): unknown | null {
  const full = /^\/postcodes\/([^/]+)$/.exec(url.pathname);
  const out = /^\/outcodes\/([^/]+)$/.exec(url.pathname);
  if (full) {
    const p = demoPlaceByPostcode(decodeURIComponent(full[1]));
    if (!p) return null;
    return { status: 200, result: { postcode: p.postcode, latitude: p.latitude, longitude: p.longitude, admin_district: p.name, region: 'England', country: 'England', simulated: true } };
  }
  if (out) {
    const p = demoPlaceByOutcode(decodeURIComponent(out[1]));
    if (!p) return null;
    return { status: 200, result: { outcode: p.postcode.split(' ')[0], latitude: p.latitude, longitude: p.longitude, admin_district: [p.name], region: ['England'], country: ['England'], simulated: true } };
  }
  return null;
}

/** postcodes.io's place-name answer (`/places?q=`), made from the demo places. No match is `result: null`, as from the real service. */
export function simulatedPlacesLookup(url: URL): unknown {
  const rows = matchDemoPlaces(url.searchParams.get('q') ?? '').map((p) => ({
    name_1: p.name,
    local_type: 'Town',
    county_unitary: p.county,
    region: 'England',
    country: 'England',
    outcode: p.postcode.split(' ')[0],
    latitude: p.latitude,
    longitude: p.longitude,
    simulated: true,
  }));
  return { status: 200, result: rows.length ? rows : null, simulated: true };
}
