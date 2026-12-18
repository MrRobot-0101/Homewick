/**
 * A fictional Blackpool-like catalogue for Ember's "things to do" tests and evaluation (0.9.3): the planner's own
 * fixture places, plus OpenStreetMap-style places with the catalogue's open-data extras (food hygiene ratings, family
 * facilities, notable attractions) and Data Thistle-style events (restricted: picks only) on dates relative to today.
 * Every name, price, rating and time is made up.
 */
import { addDays, weekday } from '../../../core/util.js';
import { fixtureBundle } from './fixtures.js';
import type { RegionalItem } from './places.js';

const OSM = { attribution: '© OpenStreetMap contributors, ODbL', aiSummaries: true, spokenBriefings: true, cacheMaxMinutes: 10080, redistribution: true };
const DT = { attribution: 'Event listings by Data Thistle (datathistle.com)', aiSummaries: false, spokenBriefings: false, cacheMaxMinutes: 1440, redistribution: true };

/** The coming Friday and Saturday (never today). */
export function evalDays(today: string): { friday: string; saturday: string } {
  // The coming Friday (never today) and the Saturday straight after it: picked separately, a Friday's "next
  // Friday" fell a week after its "next Saturday", and listings that run Friday then Saturday went backwards.
  const fri = addDays(today, (5 - weekday(today) + 7) % 7 || 7);
  return { friday: fri, saturday: addDays(fri, 1) };
}

function osm(id: number, name: string, lat: number, lon: number, osmTag: string, categories: string[], extra: Partial<RegionalItem> = {}): RegionalItem {
  return {
    id: `osm-overpass:node/${id}`,
    type: 'place',
    provider: 'osm-overpass',
    name,
    categories,
    location: { lat, lon, accuracy: 'exact', town: 'Blackpool', postcode: null },
    evidenceUrl: `https://www.openstreetmap.org/node/${id}`,
    website: null,
    lastCheckedAt: new Date().toISOString(),
    status: 'open',
    rights: OSM,
    openingHours: null,
    indoor: true,
    fee: 'unknown',
    prices: [],
    dogs: 'unknown',
    wheelchair: 'unknown',
    ageMin: null,
    osmTag,
    ...extra,
  } as RegionalItem;
}

const hygiene = (rating: string, date = '2026-06-01', id = 1) => ({ rating, date, scheme: 'FHRS', fhrsId: id, url: `https://ratings.food.gov.uk/business/${id}`, source: 'Food hygiene rating: Food Standards Agency, Open Government Licence v3.0' });
const price = (amountMinor: number, basis: 'adult' | 'child' | 'person' = 'person') => ({ amountMinor, currency: 'GBP', basis, evidence: 'provider' as const, checkedAt: '2026-12-15T10:00:00Z' });

function dt(id: string, name: string, categories: string[], times: string[], extra: Partial<RegionalItem> = {}): RegionalItem {
  return {
    id: `datathistle:${id}/pl-${id}`,
    type: 'event',
    provider: 'datathistle',
    name,
    categories,
    location: { lat: 53.82, lon: -3.03, accuracy: 'area', town: 'Blackpool', postcode: 'FY1 1AA' },
    evidenceUrl: `https://www.datathistle.com/details/${id}`,
    website: `https://venue.example/${id}`,
    lastCheckedAt: new Date().toISOString(),
    status: 'open',
    rights: DT,
    start: times[0],
    end: times.length > 1 ? times[times.length - 1] : null,
    allDay: false,
    fee: 'unknown',
    prices: [],
    ageMin: null,
    placeId: `datathistle-place:pl-${id}`,
    provenance: [{ provider: 'datathistle', venue: 'Fictional Venue', updateUrl: 'https://www.datathistle.com/update/event-listing/' }],
    performances: times,
    ...extra,
  } as RegionalItem;
}

/** In winter the UK is on UTC, so "14:00" local is 14:00Z (the tests run against Europe/London in December too). */
const at = (date: string, hhmm: string) => `${date}T${hhmm}:00+00:00`;

export function evalItems(today: string): RegionalItem[] {
  const { friday, saturday } = evalDays(today);
  const base = fixtureBundle().items.filter((i) => i.type !== 'event');
  return [
    ...base,
    // Food: hygiene ratings and family facilities.
    osm(9101, 'Prom Kitchen (fictional)', 53.8172, -3.0502, 'amenity=restaurant', ['food'], { openingHours: 'Mo-Su 11:30-21:00', facilities: { highchair: true, changingTable: true, kidsArea: true }, cuisine: ['british'], hygiene: hygiene('5', '2026-03-06', 9101) }),
    osm(9102, "Gull's Rest Café (fictional)", 53.8201, -3.0521, 'amenity=cafe', ['cafe', 'food'], { openingHours: 'Mo-Su 09:00-16:00', facilities: { highchair: true }, hygiene: hygiene('4', '2025-11-10', 9102) }),
    osm(9103, 'Greasy Spoon Diner (fictional)', 53.8190, -3.0480, 'amenity=restaurant', ['food'], { openingHours: 'Mo-Su 08:00-20:00', facilities: { highchair: true }, hygiene: hygiene('1', '2026-09-01', 9103) }),
    osm(9104, 'Burger Shack (fictional)', 53.8185, -3.0470, 'amenity=fast_food', ['food'], { openingHours: 'Mo-Su 11:00-23:00', hygiene: hygiene('5', '2026-01-20', 9104) }),
    osm(9105, 'No High Chairs Bistro (fictional)', 53.8180, -3.0510, 'amenity=restaurant', ['food'], { openingHours: 'Mo-Su 12:00-22:00', facilities: { highchair: false }, hygiene: hygiene('5', '2026-02-02', 9105) }),
    // Things to do: notable sights, indoor play, a pier.
    osm(9201, 'North Strand Pier (fictional)', 53.8195, -3.0560, 'man_made=pier', ['scenic', 'walk'], { indoor: false, fee: 'free', openingHours: 'Mo-Su 09:00-23:00', notable: true, wikidata: { label: 'North Strand Pier', description: 'fictional Victorian pleasure pier' } }),
    osm(9202, 'Tower of Lights (fictional)', 53.8160, -3.0550, 'tourism=attraction', ['scenic'], { indoor: true, fee: 'paid', prices: [price(2200, 'adult'), price(1600, 'child')], openingHours: 'Mo-Su 10:00-18:00', notable: true, wikidata: { label: 'Tower of Lights', description: 'fictional seafront tower and ballroom' } }),
    osm(9203, "Jungle Jim's Play Barn (fictional)", 53.8210, -3.0400, 'leisure=indoor_play', ['playground', 'rainy-day', 'family'], { indoor: true, fee: 'paid', prices: [price(750)], openingHours: 'Mo-Su 09:30-18:00', facilities: { changingTable: true, toilets: true } }),
    osm(9204, 'Sandcastle Model Village (fictional)', 53.8150, -3.0530, 'tourism=attraction', ['scenic'], { indoor: false, openingHours: 'Mar-Oct Mo-Su 10:00-17:00' }),
    // 0.9.4: a major attraction whose closing time is not listed ("10:00+"), and a park with no hours at all: both
    // daytime only, never tonight.
    osm(9205, 'Fylde Zoo (fictional)', 53.8300, -3.0300, 'tourism=zoo', ['animals'], { indoor: false, fee: 'paid', openingHours: '10:00+', website: 'https://zoo.example/', notable: true, wikidata: { label: 'Fylde Zoo', description: 'fictional zoo' } }),
    osm(9206, 'Harbour Park (fictional)', 53.8230, -3.0450, 'leisure=park', ['park', 'walk'], { indoor: false, fee: 'free' }),
    // Data Thistle-style events: restricted (picks only).
    dt('film1', 'Frozen Sing-Along (U) (fictional)', ['cinema'], [at(friday, '14:00'), at(friday, '17:30'), at(friday, '20:00'), at(saturday, '11:00')], { fee: 'paid', prices: [price(650, 'adult')] }),
    dt('film2', 'Late Night Horror (18) (fictional)', ['cinema'], [at(friday, '22:15')], { fee: 'paid', prices: [price(900, 'adult')], ageMin: 18 }),
    dt('rhyme', 'Toddler Rhyme Time (fictional)', ['family', 'community'], [at(saturday, '10:30')], { fee: 'free', prices: [price(0)] }),
    dt('panto', 'Aladdin Pantomime (fictional)', ['theatre', 'family'], [at(saturday, '14:00'), at(saturday, '18:00')], { fee: 'paid', prices: [price(1800, 'adult'), price(1200, 'child')] }),
    dt('quiz', 'Pub Quiz Night (fictional)', ['community'], [at(today, '20:00')], { fee: 'unknown' }),
    dt('lights', 'Illuminations Lantern Walk (fictional)', ['family', 'walk'], [at(today, '18:30')], { fee: 'free', prices: [price(0)] }),
    // No category: the listing says nothing about what kind of event it is (Ember must not guess from the title).
    dt('games', 'Real Games Morning (fictional)', [], [at(saturday, '10:00')], { fee: 'free', prices: [price(0)] }),
  ];
}
