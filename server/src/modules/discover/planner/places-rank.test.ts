/**
 * "Best for you now" over four made-up areas (a coast, a city, a town and open countryside), at three times. The first
 * eight places of each list, with their reasons, are pinned: a change to a weight or a rule shows here.
 */
import { describe, expect, it } from 'vitest';
import type { PlannerPlace, SpotKind } from './model.js';
import { merge } from './places-merge.js';
import { rank, type RankContext } from './places-rank.js';

type Extra = Partial<Pick<PlannerPlace, 'website' | 'areaHa' | 'unnamed' | 'indoor' | 'categories' | 'chain' | 'ageMin' | 'status'>> & {
  notable?: boolean;
  hours?: string;
  hygiene?: string;
  highchair?: boolean;
};
type Row = [string, SpotKind, number, number, 'o' | 'g' | 'v', Extra?];

/** A made-up record `km` from a point on the given bearing. */
function make(id: string, provider: string, name: string, kind: SpotKind, lat: number, lon: number, x: Extra = {}): PlannerPlace {
  const { notable, hours, hygiene, highchair, ...rest } = x;
  return {
    id, provider, providerLabel: provider, kind: 'place', name, categories: [], latitude: lat, longitude: lon, accuracy: 'exact', town: null,
    openingHours: hours ?? null, seasonalMonths: null, typicalMinutes: { min: 60, max: 120, basis: 'category-default' }, indoor: null, fee: 'unknown',
    prices: [], dogs: 'unknown', wheelchair: 'unknown', ageMin: null, parking: { available: null, feeKnown: false }, website: null, bookingUrl: null,
    evidenceUrl: null, status: 'open', lastCheckedAt: null, freshness: 'fresh', event: null, season: null, description: null, placeKind: kind,
    rights: { attribution: null, aiSummaries: true, spokenBriefings: true, cacheMaxMinutes: 60, redistribution: true },
    ...(notable || hygiene || highchair
      ? { extras: { osmTag: null, facilities: highchair ? { highchair: true } : {}, cuisine: [], hygiene: hygiene ? { rating: hygiene, date: '2026-01-05', scheme: 'FHRS' as const, url: 'https://example.org/' } : null, notable: !!notable, wikidata: null } }
      : {}),
    ...rest,
  };
}

const HOME = { coast: [54.5, -3.5], city: [53.2, -1.9], town: [52.6, -0.9], countryside: [55.4, -2.3] } as const;
const n = { notable: true, website: 'https://example.org/' }, w = { website: 'https://example.org/' };
const ROWS: Record<keyof typeof HOME, Row[]> = {
  coast: [
    ['Beach near Saltmere', 'beach', 0.6, 270, 'o', { unnamed: true }], ['Gannet Sands', 'beach', 5.2, 200, 'o', w], ['Saltmere Pier', 'view', 3.1, 200, 'o', { notable: true }],
    ['Marram Park', 'park', 0.7, 40, 'o'], ['Marram Park', 'park', 0.8, 42, 'g', { areaHa: 9 }], ['Tern Gardens', 'park', 1.4, 120, 'g', { areaHa: 1.2 }],
    ['Play area', 'playground', 0.75, 41, 'o', { unnamed: true }], ['Play area, Marram Park', 'playground', 0.76, 41, 'g', { areaHa: 0.1 }], ['Play area', 'playground', 1.1, 300, 'g', { unnamed: true, areaHa: 0.04 }], ['Play area', 'playground', 1.9, 90, 'g', { unnamed: true, areaHa: 0.05 }],
    ['Saltmere Lifeboat Museum', 'museum', 3.0, 201, 'o', n], ['Lifeboat Museum Saltmere', 'museum', 3.05, 201, 'v'], ['Sandpiper Zoo', 'zoo', 7.0, 150, 'o', { ...n, hours: 'Mo-Su 10:00-17:00' }], ['Rockpool Aquarium', 'zoo', 3.3, 199, 'v', w],
    ['Tumble Cove Soft Play', 'softplay', 2.4, 100, 'v', w], ['Neptune Bowl', 'active', 3.2, 198, 'v', { ...w, indoor: true }], ['Seagull Crazy Golf', 'active', 3.0, 203, 'o'], ['Regent Cinema', 'show', 0.9, 60, 'o', w], ['Regent', 'show', 0.92, 60, 'v'], ['Saltmere Baths', 'swim', 2.9, 170, 'o', w],
    ['Saltmere Library', 'library', 0.8, 80, 'v'], ['The Kittiwake Café', 'cafe', 0.3, 20, 'o', { hygiene: '5', highchair: true }], ['Kittiwake Cafe', 'cafe', 0.32, 20, 'v'], ['Big Bean', 'cafe', 0.1, 10, 'v', { chain: true, ...w }], ['Harbour Fry', 'eat', 0.2, 350, 'o', { hygiene: '4' }], ['Golden Batter', 'eat', 0.15, 340, 'o'], ['Curry Lane', 'eat', 0.25, 330, 'v', w], ['The Old Net Shed', 'history', 0.5, 280, 'o'],
  ],
  city: [
    ['Canal Street Gallery', 'museum', 0.6, 10, 'o', n], ['Museum of Bobbins', 'museum', 1.1, 80, 'o', n], ['Tram Museum', 'museum', 1.5, 200, 'o', n], ['Museum of Clay', 'museum', 2.1, 220, 'v', w], ['Foundry Park', 'park', 0.5, 150, 'o', { notable: true }], ['Foundry Park', 'park', 0.55, 152, 'g', { areaHa: 20 }], ['Weavers Green', 'park', 0.9, 300, 'g', { areaHa: 0.8 }], ['Lockside Park', 'park', 1.3, 340, 'g', { areaHa: 4 }],
    ['Foundry Adventure Playground', 'playground', 0.6, 155, 'o', w], ['Play area, Weavers Green', 'playground', 0.9, 301, 'g'], ['Play area', 'playground', 0.4, 20, 'g', { unnamed: true }], ['Play area', 'playground', 0.7, 240, 'o', { unnamed: true }], ['Play area, Lockside Park', 'playground', 1.3, 341, 'g'],
    ['Jungle Jim Soft Play', 'softplay', 2.8, 100, 'v', w], ['Strike City Bowling', 'active', 1.2, 30, 'v', { chain: true, indoor: true, ...w }], ['Summit Climbing Centre', 'active', 1.8, 270, 'v', { ...w, indoor: true }], ['Locked In Escape Rooms', 'active', 0.8, 15, 'v', { ...w, indoor: true }], ['Odeum Cinema', 'show', 0.7, 25, 'o', { ...w, hours: 'Mo-Su 10:00-24:00' }], ['Playhouse Theatre', 'show', 0.9, 35, 'o', { ...n, categories: ['theatre', 'rainy-day'] }], ['Foundry Baths', 'swim', 1.4, 160, 'o', w], ['City Farm', 'zoo', 2.6, 130, 'v', w],
    ['Central Library', 'library', 0.5, 45, 'v', w], ['Guildhall Market', 'market', 0.4, 60, 'o', w], ['Clocktower', 'history', 0.3, 50, 'o', { notable: true }], ['Milestone', 'history', 0.2, 100, 'o'], ['Old Wash House', 'history', 0.6, 110, 'o'], ['Heronry Reserve', 'woods', 3.4, 320, 'o'],
    ['Bean Yard', 'cafe', 0.2, 60, 'o', { hygiene: '5', ...w }], ['Big Bean', 'cafe', 0.1, 70, 'o', { chain: true, hygiene: '5' }], ['Crumb', 'cafe', 0.25, 90, 'v', w], ['Noodle Row', 'eat', 0.15, 80, 'o', { hygiene: '5' }], ['Burger Barn', 'eat', 0.1, 20, 'o', { chain: true, hygiene: '4' }], ['Grease Spot', 'eat', 0.12, 30, 'o', { hygiene: '1' }], ['Pizza Arch', 'eat', 0.3, 45, 'v', w], ['Tapas Corner', 'eat', 0.35, 47, 'v', w],
  ],
  town: [
    ['Abbey Meadow', 'park', 0.6, 90, 'o'], ['Abbey Meadow', 'park', 0.65, 92, 'g', { areaHa: 6 }], ['Play area, Abbey Meadow', 'playground', 0.62, 88, 'g', { areaHa: 0.2 }], ['Play area', 'playground', 0.63, 88, 'o', { unnamed: true }], ['Play area', 'playground', 1.2, 180, 'g', { unnamed: true }], ['Kiln Lane Recreation Ground Play Park', 'playground', 1.7, 250, 'o'], ['Priory Ruins', 'history', 0.5, 95, 'o', { notable: true }],
    ['Town Museum', 'museum', 0.4, 10, 'o', w], ['Wendle Leisure Centre Pool', 'swim', 1.6, 200, 'o', w], ['Wendle Leisure Centre', 'sports', 1.6, 200, 'o', w], ['Town Library', 'library', 0.3, 20, 'v', w], ['Market Square', 'market', 0.3, 15, 'o'], ['The Picture House', 'show', 0.45, 40, 'v', w], ['Giggles Play Barn', 'softplay', 5.5, 300, 'v', w], ['Lane End Bowl', 'active', 9.0, 280, 'v', { ...w, indoor: true }],
    ['Oakridge Country Park', 'park', 6.5, 330, 'o', { ...n, areaHa: 60 }], ['Hazel Copse', 'woods', 3.0, 310, 'o'], ['Wendle Farm Park', 'zoo', 8.0, 60, 'v', w], ['Hall and Gardens', 'attraction', 11.0, 140, 'o', n], ['Tea at Two', 'cafe', 0.35, 25, 'o', { hygiene: '5', highchair: true, ...w }], ['Corner Café', 'cafe', 0.2, 200, 'o', { hygiene: '3' }], ['The Bull', 'eat', 0.3, 210, 'o', { hygiene: '5', ...w }], ['Wok Inn', 'eat', 0.25, 190, 'v'],
  ],
  countryside: [
    ['Play area near Hollin', 'playground', 0.3, 30, 'o', { unnamed: true }], ['Play area', 'playground', 6.0, 200, 'g', { unnamed: true }], ['Hollin Inn', 'eat', 0.2, 10, 'o', { hygiene: '5', ...w }], ['Post Office Tearoom', 'cafe', 0.25, 15, 'o', { hygiene: '5' }], ['Riverbank Tearoom', 'cafe', 7.5, 210, 'v', w], ['Fellside Folk Museum', 'museum', 4.0, 120, 'o', { ...n, hours: 'Mo-Su 10:00-16:00' }],
    ['Blackhouse', 'attraction', 4.1, 121, 'o'], ['Weaver\'s Cottage', 'attraction', 4.05, 119, 'o'], ['Sheep Fank', 'history', 4.1, 119, 'o'], ['Smiddy', 'attraction', 4.0, 118, 'o'], ['Hollin Force', 'view', 2.5, 300, 'o', { notable: true }], ['Cairn', 'history', 1.2, 330, 'o'], ['Boundary Stone', 'history', 0.9, 340, 'o'], ['Chapel Cross', 'history', 0.6, 350, 'o'],
    ['Hollin Wood', 'woods', 1.5, 280, 'o'], ['Mire Reserve', 'woods', 9.0, 40, 'o', n], ['Drovers Castle', 'attraction', 13.0, 170, 'o', n], ['Highfell Wildlife Park', 'zoo', 16.0, 45, 'o', n], ['Highfell Wildlife Park and Farm', 'zoo', 16.1, 45, 'v', w], ['Marketby Pool', 'swim', 18.0, 190, 'o', w], ['Marketby Memorial Park', 'park', 18.2, 191, 'g', { areaHa: 5 }], ['Marketby Library', 'library', 18.0, 189, 'v'], ['Rialto Marketby', 'show', 18.1, 188, 'v', w], ['Marketby Soft Play', 'softplay', 18.4, 187, 'v', w],
  ],
};
function places(area: keyof typeof HOME): PlannerPlace[] {
  const [la, lo] = HOME[area];
  return ROWS[area].map(([name, kind, d, b, src, x], i) =>
    make(
      `${{ o: 'osm-overpass:node/', g: 'os-greenspace:', v: 'overture:' }[src]}${area}-${String(i + 1).padStart(2, '0')}`,
      { o: 'osm-overpass', g: 'os-greenspace', v: 'overture' }[src],
      name,
      kind,
      Math.round((la + (d * Math.cos((b * Math.PI) / 180)) / 111.195) * 1e5) / 1e5,
      Math.round((lo + (d * Math.sin((b * Math.PI) / 180)) / (111.195 * Math.cos((la * Math.PI) / 180))) * 1e5) / 1e5,
      x,
    ),
  );
}

const base = { bankHoliday: false, sunset: null, ages: [4, 8] };
const WHEN = {
  'dry summer Saturday 10:00': { ...base, month: 6, minutes: 600, weekday: false, schoolHoliday: false, rain: 10 },
  'wet school holiday Tuesday 13:00, December': { ...base, month: 12, minutes: 780, weekday: true, schoolHoliday: true, rain: 80 },
  'school day 16:00, September': { ...base, month: 9, minutes: 960, weekday: true, schoolHoliday: false, rain: 30 },
};

type Area = keyof typeof HOME;
const AREAS = Object.keys(HOME) as Area[];
const at = (area: Area, when: keyof typeof WHEN, more: Partial<RankContext> = {}): RankContext => ({ ...WHEN[when], origin: { latitude: HOME[area][0], longitude: HOME[area][1] }, ...more });
const list = (all: PlannerPlace[], c: RankContext) => rank(merge(all), c);
const names = (all: PlannerPlace[], c: RankContext, n = 8) => list(all, c).slice(0, n).map((r) => r.spot.place.name);
const SUMMER = 'dry summer Saturday 10:00';
const WET = 'wet school holiday Tuesday 13:00, December';

const PINNED: Record<Area, Record<keyof typeof WHEN, string[]>> = {
  'coast': {
    'dry summer Saturday 10:00': [
      'Marram Park | Near you, Good for a dry day',
      'Saltmere Lifeboat Museum | Well known, Nearest museum',
      'Sandpiper Zoo | Well known',
      'Play area, Marram Park | Near you, Good for little ones',
      'Beach near Saltmere | Near you, Good for a dry day',
      'The Kittiwake Café | Near you, Food hygiene 5, High chairs',
      'Tumble Cove Soft Play | Nearest soft play, Good for little ones',
      'Regent Cinema | Near you'
    ],
    'wet school holiday Tuesday 13:00, December': [
      'Saltmere Lifeboat Museum | Good for rain, Well known, Nearest museum',
      'Tumble Cove Soft Play | Good for rain, Nearest soft play, Good for little ones',
      'The Kittiwake Café | Near you, Food hygiene 5, High chairs',
      'Sandpiper Zoo | Well known, Good for the school holidays',
      'Saltmere Baths | Good for rain, Nearest swimming, Good for the school holidays',
      'Regent Cinema | Good for rain, Near you',
      'Neptune Bowl | Good for rain, Good for the school holidays',
      'Harbour Fry | Near you'
    ],
    'school day 16:00, September': [
      'Marram Park | Close enough after school, Near you',
      'Play area, Marram Park | Close enough after school, Near you, Good for little ones',
      'The Kittiwake Café | Near you, Food hygiene 5, High chairs',
      'Tumble Cove Soft Play | Nearest soft play, Good for little ones',
      'Saltmere Lifeboat Museum | Well known, Nearest museum',
      'Beach near Saltmere | Near you',
      'Regent Cinema | Near you',
      'Tern Gardens | Close enough after school, Near you'
    ]
  },
  'city': {
    'dry summer Saturday 10:00': [
      'Foundry Park | Well known, Near you, Good for a dry day',
      'Canal Street Gallery | Well known, Near you',
      'Jungle Jim Soft Play | Nearest soft play, Good for little ones',
      'City Farm | Nearest zoo or aquarium',
      'Foundry Adventure Playground | Near you, Good for little ones',
      'Bean Yard | Near you, Food hygiene 5',
      'Museum of Bobbins | Well known, Near you',
      'Odeum Cinema | Near you'
    ],
    'wet school holiday Tuesday 13:00, December': [
      'Canal Street Gallery | Good for rain, Well known, Near you',
      'Jungle Jim Soft Play | Good for rain, Nearest soft play, Good for little ones',
      'Museum of Bobbins | Good for rain, Well known, Near you',
      'Foundry Baths | Good for rain, Near you, Good for the school holidays',
      'Bean Yard | Near you, Food hygiene 5',
      'Locked In Escape Rooms | Good for rain, Near you, Good for the school holidays',
      'City Farm | Nearest zoo or aquarium, Good for the school holidays',
      'Odeum Cinema | Good for rain, Near you'
    ],
    'school day 16:00, September': [
      'Foundry Park | Close enough after school, Well known, Near you',
      'Foundry Adventure Playground | Close enough after school, Near you, Good for little ones',
      'Jungle Jim Soft Play | Nearest soft play, Good for little ones',
      'Lockside Park | Close enough after school, Near you',
      'Bean Yard | Near you, Food hygiene 5',
      'Odeum Cinema | Near you',
      'Foundry Baths | Near you',
      'Canal Street Gallery | Well known, Near you'
    ]
  },
  'town': {
    'dry summer Saturday 10:00': [
      'Oakridge Country Park | Well known, Good for a dry day, Big park',
      'Play area, Abbey Meadow | Near you, Good for little ones',
      'Tea at Two | Near you, Food hygiene 5, High chairs',
      'Hall and Gardens | Well known',
      'Giggles Play Barn | Nearest soft play, Good for little ones',
      'Abbey Meadow | Near you, Good for a dry day',
      'Wendle Farm Park | Nearest zoo or aquarium',
      'Town Museum | Near you'
    ],
    'wet school holiday Tuesday 13:00, December': [
      'Giggles Play Barn | Good for rain, Nearest soft play, Good for little ones',
      'Tea at Two | Near you, Food hygiene 5, High chairs',
      'Town Museum | Good for rain, Near you, Good for the school holidays',
      'Wendle Leisure Centre Pool | Good for rain, Near you, Good for the school holidays',
      'The Bull | Near you, Food hygiene 5',
      'Lane End Bowl | Good for rain, Good for the school holidays',
      'Wendle Farm Park | Nearest zoo or aquarium, Good for the school holidays',
      'The Picture House | Good for rain, Near you'
    ],
    'school day 16:00, September': [
      'Play area, Abbey Meadow | Close enough after school, Near you, Good for little ones',
      'Abbey Meadow | Close enough after school, Near you',
      'Tea at Two | Near you, Food hygiene 5, High chairs',
      'Play area | Close enough after school, Near you, Good for little ones',
      'The Bull | Near you, Food hygiene 5',
      'Wendle Leisure Centre Pool | Near you',
      'The Picture House | Near you',
      'Priory Ruins | Well known, Near you'
    ]
  },
  'countryside': {
    'dry summer Saturday 10:00': [
      'Highfell Wildlife Park | Well known, Nearest zoo or aquarium',
      'Fellside Folk Museum | Well known, Nearest museum',
      'Mire Reserve | Well known, Good for a dry day',
      'Play area near Hollin | Near you, Good for little ones',
      'Hollin Inn | Near you, Food hygiene 5',
      'Post Office Tearoom | Near you, Food hygiene 5',
      'Marketby Soft Play | Nearest soft play, Good for little ones',
      'Hollin Force | Well known'
    ],
    'wet school holiday Tuesday 13:00, December': [
      'Fellside Folk Museum | Good for rain, Well known, Nearest museum',
      'Highfell Wildlife Park | Well known, Nearest zoo or aquarium, Good for the school holidays',
      'Marketby Soft Play | Good for rain, Nearest soft play, Good for little ones',
      'Hollin Inn | Near you, Food hygiene 5',
      'Post Office Tearoom | Near you, Food hygiene 5',
      'Marketby Pool | Good for rain, Nearest swimming, Good for the school holidays',
      'Rialto Marketby | Good for rain, Nearest cinema or theatre',
      'Drovers Castle | Well known'
    ],
    'school day 16:00, September': [
      'Play area near Hollin | Close enough after school, Near you, Good for little ones',
      'Fellside Folk Museum | Well known, Nearest museum',
      'Hollin Inn | Near you, Food hygiene 5',
      'Post Office Tearoom | Near you, Food hygiene 5',
      'Hollin Force | Well known',
      'Hollin Wood | Near you',
      'Chapel Cross | Near you',
      'Highfell Wildlife Park | Well known, Nearest zoo or aquarium'
    ]
  }
};

describe('the first screen in four made-up areas', () => {
  for (const area of AREAS)
    for (const when of Object.keys(WHEN) as (keyof typeof WHEN)[])
      it(`${area}, ${when}`, () => {
        const top = list(places(area), at(area, when)).slice(0, 8);
        expect(top.map((r) => `${r.spot.place.name} | ${r.reasons.join(', ')}`)).toEqual(PINNED[area][when]);
        expect(top.every((r) => r.recommended)).toBe(true);
      });
});

describe('what the order will not do', () => {
  it('keeps small huts at a folk museum out of the first 24', () => {
    for (const when of Object.keys(WHEN) as (keyof typeof WHEN)[]) {
      const first = list(places('countryside'), at('countryside', when)).filter((r) => r.recommended).map((r) => r.spot.place.name);
      for (const hut of ['Blackhouse', 'Weaver\'s Cottage', 'Sheep Fank', 'Smiddy']) expect(first).not.toContain(hut);
    }
  });

  it('never recommends a place to eat with a hygiene rating of 1', () => {
    const got = list(places('city'), at('city', SUMMER)).find((r) => r.spot.place.name === 'Grease Spot')!;
    expect(got.recommended).toBe(false);
  });

  it('puts no play area in the first 12 for a home without children', () => {
    for (const area of AREAS) {
      const top = list(places(area), at(area, SUMMER, { ages: [] })).slice(0, 12);
      expect(top.filter((r) => r.spot.place.placeKind === 'playground')).toEqual([]);
    }
  });

  it('leaves out a place hidden by any of its records', () => {
    for (const id of merge(places('coast')).find((s) => s.place.name === 'Marram Park')!.ids) {
      const taste = { weights: {}, vetoes: new Set([id]), vetoCategories: new Set<string>(), wouldReturn: new Set<string>() };
      expect(names(places('coast'), at('coast', SUMMER, { taste }), 99)).not.toContain('Marram Park');
    }
  });

  it('gives the same order for the same input, whatever order it arrives in', () => {
    const c = at('city', SUMMER);
    expect(names([...places('city')].reverse(), c, 99)).toEqual(names(places('city'), c, 99));
  });

  it('never calls a lido good for rain, and keeps a theatre out of the first 8', () => {
    const lido = make('a', 'osm-overpass', 'Larkmoor Lido', 'swim', 53.201, -1.9, { indoor: true });
    const got = list([...places('city'), lido], at('city', WET)).find((r) => r.spot.place.id === 'a')!;
    expect(got.reasons).not.toContain('Good for rain');
    for (const when of Object.keys(WHEN) as (keyof typeof WHEN)[]) expect(names(places('city'), at('city', when))).not.toContain('Playhouse Theatre');
  });

  it('keeps an adults-only place further down in a home with children', () => {
    const bar = make('a', 'osm-overpass', 'Late Lounge', 'cafe', 53.2001, -1.9, { ageMin: 18, hygiene: '5', website: 'https://example.org/' });
    expect(list([...places('city'), bar], at('city', SUMMER)).find((r) => r.spot.place.id === 'a')!.recommended).toBe(false);
    expect(list([...places('city'), bar], at('city', SUMMER, { ages: [] })).find((r) => r.spot.place.id === 'a')!.recommended).toBe(true);
  });

  it('puts an open place before one that is shut, by what its hours say', () => {
    const shut = make('a', 'osm-overpass', 'Shut Museum', 'museum', 53.201, -1.9);
    const open = make('b', 'osm-overpass', 'Open Museum', 'museum', 53.201, -1.901);
    const c = at('city', SUMMER, { opening: (p) => (p.id === 'a' ? { state: 'closed-today' } : { state: 'open', closesIn: 300 }) });
    expect(list([shut, open], c).map((r) => [r.spot.place.name, r.reasons[0]])).toEqual([['Open Museum', 'Open now'], ['Shut Museum', 'Near you']]);
  });

  it('goes by score alone, with nothing picked out, when the list is narrowed', () => {
    const got = list(places('city'), at('city', SUMMER, { narrowed: true }));
    expect(got.some((r) => r.recommended)).toBe(false);
  });
});

describe('one entry per place across sources', () => {
  it.each([['coast', 28, 23], ['city', 35, 34], ['town', 23, 21], ['countryside', 24, 23]] as const)('puts the doubles of the %s together', (area, records, entries) => {
    const all = places(area);
    const before = structuredClone(all);
    expect(all).toHaveLength(records);
    expect(merge(all)).toHaveLength(entries);
    // The stored records are as they were.
    expect(all).toEqual(before);
  });

  it('leads with OpenStreetMap and borrows only what it lacks', () => {
    const osm = make('o', 'osm-overpass', 'Marram Park', 'park', 54.5, -3.5);
    const os = make('g', 'os-greenspace', 'Marram Park', 'park', 54.501, -3.5, { areaHa: 9, website: 'https://example.org/' });
    const [got] = merge([os, osm]);
    expect(got!.place).toMatchObject({ id: 'o', latitude: 54.5, areaHa: 9, website: 'https://example.org/' });
    expect(got!.ids).toEqual(['o', 'g']);
    expect(got!.providers).toEqual(['osm-overpass', 'os-greenspace']);
  });

  it('takes a real name over a given one for a play area', () => {
    const given = make('o', 'osm-overpass', 'Play area', 'playground', 54.5, -3.5, { unnamed: true });
    const real = make('g', 'os-greenspace', 'Play area, Marram Park', 'playground', 54.5003, -3.5);
    expect(merge([given, real])[0]!.place).toMatchObject({ id: 'o', name: 'Play area, Marram Park' });
  });

  it('keeps a place whose old closed record sits beside an open one, and leaves out one another source calls closed', () => {
    const open = make('n', 'osm-overpass', 'Old Baths', 'swim', 54.5, -3.5);
    const old = make('w', 'osm-overpass', 'Old Baths', 'swim', 54.5001, -3.5, { status: 'closed' });
    expect(merge([old, open]).map((s) => s.place.id)).toEqual(['n']);
    expect(merge([open, make('v', 'overture', 'Old Baths', 'swim', 54.5, -3.5, { status: 'closed' })])).toEqual([]);
  });
});
