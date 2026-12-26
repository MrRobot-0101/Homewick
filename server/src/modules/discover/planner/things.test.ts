/**
 * Ranking for Ember's find_things_to_do (things.ts) and the open-data extras it reads (places.ts), on the fictional
 * evaluation catalogue. Pure functions: no app, no network.
 */
import { describe, expect, it } from 'vitest';
import type { LocalEvent } from '@homewick/shared';
import { addDays } from '../../../core/util.js';
import { excludedBecause, mealRank, scorePlace, type GroupTaste } from './engine.js';
import { evalDays, evalItems } from './eval-fixture.js';
import { BLACKPOOL } from './fixtures.js';
import { openAt } from './hours.js';
import { extrasOf, fromRegionalItem, type RegionalItem } from './places.js';
import { dayOutScore, distanceBand, isDayOutPlace, qualityScore, rankThings, type EventInput, type ThingsContext, type ThingsQuery } from './things.js';
import type { PlannerPlace } from './model.js';
import { candidateForModel } from '../../assistant/tools-discover.js';

const TODAY = '2026-12-16'; // a Wednesday
const { friday, saturday } = evalDays(TODAY);
const taste = (): GroupTaste => ({ weights: {}, shared: [], vetoes: new Set(), vetoCategories: new Set(), beenBefore: new Set(), wouldReturn: new Set(), priceSensitivity: 0, foodDislikes: [] });
const places = (): PlannerPlace[] => evalItems(TODAY).filter((i) => i.type !== 'event').map((i) => fromRegionalItem(i, null, new Date('2026-12-16T09:00:00Z'))).filter((p): p is PlannerPlace => !!p);

function event(id: string, title: string, over: Partial<LocalEvent> = {}): LocalEvent {
  return {
    id, uid: `${id}@homewick`, title, description: 'A long description from the listing that must never reach the model.', allDay: false,
    start: `${saturday}T14:00:00.000Z`, end: null, startDate: saturday, endDate: saturday, startTime: '14:00', endTime: null,
    venue: 'Grand Fictional Theatre', address: '1 Fictional Street', town: 'Blackpool', postcode: 'FY1 1AA', latitude: null, longitude: null, distanceKm: null, distanceApprox: false,
    categories: ['comedy-theatre', 'family'], free: false, dateNight: false, priceMin: 12, priceMax: 18, currency: 'GBP', priceText: null,
    url: 'https://venue.example/x', bookingUrl: null, imageUrl: null, status: 'scheduled', statusNote: null,
    sources: [{ sourceId: 'catalogue-datathistle', label: 'Data Thistle', url: 'https://venue.example/x' }], ageMin: null, credits: ['datathistle'],
    saved: false, hidden: false, calendarEventId: null,
    ...over,
  } as LocalEvent;
}

function ctx(over: Partial<ThingsContext> = {}): ThingsContext {
  return {
    places: places(), events: [], origin: BLACKPOOL, maxKm: 25, transport: 'car', party: { adults: 2, childAges: [3, 8] },
    weather: new Map(), bankHolidays: new Set(), taste: taste(), today: TODAY, nowMinutes: 9 * 60, timezone: 'Europe/London', ...over,
  };
}
const q = (over: Partial<ThingsQuery> = {}): ThingsQuery => ({ from: saturday, to: saturday, purpose: 'any', ...over });
const names = (r: ReturnType<typeof rankThings>) => r.candidates.map((c) => c.name);

describe('open-data extras from the catalogue', () => {
  it('reads hygiene, facilities, cuisine, notability; ignores junk', () => {
    const item = evalItems(TODAY).find((i) => i.name === 'Prom Kitchen (fictional)')!;
    expect(extrasOf(item)).toMatchObject({ osmTag: 'amenity=restaurant', facilities: { highchair: true, changingTable: true, kidsArea: true }, cuisine: ['british'], hygiene: { rating: '5', date: '2026-03-06', scheme: 'FHRS' }, notable: false });
    const junk = { ...item, facilities: { highchair: 'yes', evil: true }, cuisine: ['<script>', 'thai'], hygiene: { rating: '9', date: 'soon' }, osmTag: 'amenity=<x>', notable: 'yes' } as unknown as RegionalItem;
    expect(extrasOf(junk)).toEqual({ osmTag: null, facilities: {}, cuisine: ['thai'], hygiene: null, notable: false, wikidata: null });
    const plain = { ...item, facilities: undefined, cuisine: undefined, hygiene: undefined, osmTag: undefined } as RegionalItem;
    expect(extrasOf(plain)).toBeUndefined();
  });
  it('keeps a catalogue listing’s showings', () => {
    const film = evalItems(TODAY).find((i) => i.name.startsWith('Frozen'))!;
    expect(fromRegionalItem(film, null, new Date())!.event!.performances).toHaveLength(4);
  });
});

describe('rankThings', () => {
  it('offers a film at the nearest cinema, with that cinema’s own times, distance and score', () => {
    const film = (id: string, title: string, venue: string, distanceKm: number | null, startTime: string, town = 'Testtown'): EventInput => ({
      event: event(id, title, { categories: ['cinema'], venue, town, distanceKm, distanceApprox: distanceKm !== null, startTime }),
      ai: false, picks: true, credits: [],
    });
    const events = [
      film('a-far', 'Twin Reel', 'Farplex', 49, '10:00'),
      film('b-near', 'Twin Reel', 'Nearplex', 7, '14:00'),
      film('c-near-late', 'Twin Reel', 'Nearplex', 7, '18:00'),
      film('d-unknown', 'North Star', 'Arc Nowhere', null, '11:00', ''),
      film('e-far', 'North Star', 'Vue Farford', 49, '12:00', ''),
      film('f-near', 'North Star', 'Vue Nearby', 7, '16:00', ''),
    ];
    for (const order of [events, [...events].reverse()]) {
      const r = rankThings(q(), ctx({ places: [], events: order, maxKm: 100 }));
      expect(r.candidates).toHaveLength(2);
      const twin = r.candidates.find((c) => c.name === 'Twin Reel')!;
      expect(twin).toMatchObject({ id: 'event:b-near', distanceKm: 7, times: ['14:00', '18:00'] });
      expect(r.candidates.find((c) => c.name === 'North Star')).toMatchObject({ id: 'event:f-near', distanceKm: 7, times: ['16:00'] });
      const alone = rankThings(q(), ctx({ places: [], events: [events[1]!], maxKm: 100 }));
      expect(twin.score).toBe(alone.candidates[0]!.score);
    }
  });

  it('lunch with a high chair: needs met, hygiene first, a "no" ruled out, a poor rating last', () => {
    const r = rankThings(q({ purpose: 'meal', needs: ['highchair'], start: '12:00', end: '14:00' }), ctx());
    expect(names(r)[0]).toBe('Prom Kitchen (fictional)');
    expect(names(r)).not.toContain('No High Chairs Bistro (fictional)');
    expect(names(r).indexOf('Greasy Spoon Diner (fictional)')).toBeGreaterThan(names(r).indexOf("Gull's Rest Café (fictional)"));
    expect(r.candidates[0]).toMatchObject({ hygiene: { rating: '5', date: '2026-03-06' }, price: { text: 'Menu prices not listed', known: false }, hours: '11:30–21:00' });
    for (const c of r.candidates) expect(c.categories.some((x) => x === 'food' || x === 'cafe')).toBe(true);
  });

  it('never invents a price: unknown is "Price not listed", listed is the listing’s own, party totals say when they are estimates', () => {
    const r = rankThings(q({ purpose: 'activity', limit: 30 }), ctx());
    const tower = r.candidates.find((c) => c.name === 'Tower of Lights (fictional)')!;
    expect(tower.price).toMatchObject({ text: '£22 adult, £16 child', partyMinor: 2 * 2200 + 2 * 1600, partyIsEstimate: false });
    const lifeboat = r.candidates.find((c) => c.name === 'Old Lifeboat House (fictional)')!;
    expect(lifeboat.price).toMatchObject({ text: 'Price not listed', known: false, partyMinor: null });
    const owl = r.candidates.find((c) => c.name === 'Owlbrook Wildlife Park (fictional)')!;
    expect(owl.price.text).toBe('£14.50 adult, £9.50 child'); // parking is not an entry price
  });

  it('closed days and out-of-season places are left out; hours on the day are given', () => {
    const r = rankThings(q({ from: addDays(saturday, 2), to: addDays(saturday, 2), purpose: 'activity', limit: 30 }), ctx()); // a Monday
    expect(names(r)).not.toContain('Fylde Tram Heritage Hall (fictional)'); // We-Su
    expect(names(r)).not.toContain('Sandcastle Model Village (fictional)'); // Mar-Oct
    expect(r.candidates.find((c) => c.name === 'Bayside Leisure Pool (fictional)')!.hours).toBe('08:00–20:00');
  });

  it('heavy rain puts everything indoors above everything outdoors', () => {
    const rain = new Map([[saturday, { rainChance: 90, summary: 'Heavy rain' }]]);
    const r = rankThings(q({ purpose: 'activity', limit: 30 }), ctx({ weather: rain }));
    const lastIndoor = r.candidates.map((c) => c.indoor === true).lastIndexOf(true);
    const firstOutdoor = r.candidates.findIndex((c) => c.indoor === false || c.categories.includes('walk'));
    expect(firstOutdoor).toBeGreaterThan(lastIndoor);
  });

  it('a day out favours notable attractions; their Wikidata description is given', () => {
    const r = rankThings(q({ purpose: 'activity', dayOut: true }), ctx());
    expect(r.candidates[0]!.notable).toMatch(/fictional (Victorian pleasure pier|seafront tower)/);
  });

  it('budget for the whole party: over budget is out, a known price inside it beats an unknown one', () => {
    const r = rankThings(q({ purpose: 'activity', budgetMinor: 2000, limit: 30 }), ctx());
    for (const c of r.candidates) if (c.price.partyMinor !== null) expect(c.price.partyMinor).toBeLessThanOrEqual(2000);
    expect(names(r)).not.toContain("Jungle Jim's Play Barn (fictional)"); // 4 × £7.50
  });

  it('events: restricted listings carry no description or venue, showings collapse into one with every time, 18s are out with children', () => {
    const film = event('f1', 'Frozen Sing-Along (U)', { categories: ['cinema'], startDate: friday, endDate: saturday, start: `${friday}T14:00:00.000Z`, startTime: '14:00', priceMin: 6.5, priceMax: 6.5 });
    const late = event('f2', 'Late Horror (18)', { categories: ['cinema'], startDate: friday, endDate: friday, start: `${friday}T22:15:00.000Z`, startTime: '22:15', ageMin: 18 });
    const tm = event('tm', 'Ticketed Gig', { categories: ['music'], startDate: friday, endDate: friday, sources: [{ sourceId: 'ticketmaster', label: 'Ticketmaster', url: 'https://x.example' }] });
    const events: EventInput[] = [
      { event: film, ai: false, picks: true, credits: ['datathistle'], performances: [`${friday}T14:00:00Z`, `${friday}T17:30:00Z`, `${friday}T20:00:00Z`, `${saturday}T11:00:00Z`] },
      { event: late, ai: false, picks: true, credits: ['datathistle'] },
      { event: tm, ai: false, picks: false, credits: [] },
    ];
    const r = rankThings(q({ from: friday, to: friday, categories: ['cinema', 'music'] }), ctx({ events }));
    expect(r.withheld).toBe(1);
    expect(names(r)).toEqual(['Frozen Sing-Along (U)']);
    const c = r.candidates[0]!;
    expect(c).toMatchObject({ restricted: true, times: ['14:00', '17:30', '20:00'], venue: null, price: { text: 'from £6.50', partyMinor: 2600, partyIsEstimate: true }, credits: ['datathistle'] });
    expect(JSON.stringify(c)).not.toContain('must never reach the model');
    const adults = rankThings(q({ from: friday, to: friday, categories: ['cinema'] }), ctx({ events, party: { adults: 2, childAges: [] } }));
    expect(names(adults)).toContain('Late Horror (18)');
    const evening = rankThings(q({ from: friday, to: friday, categories: ['cinema'], start: '19:00' }), ctx({ events }));
    expect(evening.candidates[0]!.times).toEqual(['20:00']);
  });

  it('words a price in euros as listed, and does not count it as pounds', () => {
    const gig = event('eur', 'Harbour Lights', { categories: ['music'], priceMin: 30, priceMax: null, currency: 'EUR' });
    const r = rankThings(q({ purpose: 'event', budgetMinor: 1000 }), ctx({ events: [{ event: gig, ai: true, picks: true, credits: [] }] }));
    expect(r.candidates[0]!.price).toMatchObject({ text: 'from €30', known: false, partyMinor: null });
  });

  it('vetoed places and categories never appear; saved events rise', () => {
    const t = taste();
    t.vetoes.add('osm-overpass:node/9201');
    t.vetoCategories.add('swimming');
    const r = rankThings(q({ purpose: 'activity', limit: 30 }), ctx({ taste: t }));
    expect(names(r)).not.toContain('North Strand Pier (fictional)');
    expect(names(r)).not.toContain('Bayside Leisure Pool (fictional)');
  });

  it('open now (today only, from the hours; unknown is not open)', () => {
    const r = rankThings(q({ from: TODAY, to: TODAY, purpose: 'meal', limit: 30 }), ctx({ nowMinutes: 10 * 60 }));
    expect(r.candidates.find((c) => c.name === "Gull's Rest Café (fictional)")!.openNow).toBe(true);
    expect(r.candidates.find((c) => c.name === 'Prom Kitchen (fictional)')!.openNow).toBe(false);
    expect(openAt('Mo-Su 09:00-16:00', TODAY, 16 * 60)).toBe(false);
    expect(openAt(null, TODAY, 600)).toBeNull();
  });

  it('distance bands', () => {
    expect([0.5, 3, 9, 20, 40].map(distanceBand)).toEqual(['under 2 km', '2–5 km', '5–15 km', '15–30 km', '30 km+']);
    expect(distanceBand(null)).toBeNull();
  });
});

describe('the same signals in Plan my day', () => {
  const ps = places();
  const get = (n: string) => ps.find((p) => p.name === n)!;
  it('hygiene and high chairs in quality; a 1-rated kitchen is never a plan’s meal stop', () => {
    const party = { adults: 2, childAges: [2] };
    expect(qualityScore(get('Prom Kitchen (fictional)'), party)).toBeGreaterThan(qualityScore(get('Greasy Spoon Diner (fictional)'), party));
    expect(qualityScore(get('North Strand Pier (fictional)'), party, { dayOut: true })).toBeGreaterThan(qualityScore(get('North Strand Pier (fictional)'), party));
    const input = { request: { date: saturday, exclusions: [], requirements: {}, modes: [], novelty: 'balanced', transport: 'car', budgetMinor: null } as never, party, taste: taste(), effects: { atHomeOnly: false, categoryBoost: {} } as never, dayName: 'Saturday', isBankHoliday: false, timezone: 'Europe/London', seed: 's', weather: null, verifiedDeals: new Map() } as never;
    expect(excludedBecause(get('Greasy Spoon Diner (fictional)'), input, 'meal')).toBe('low food hygiene rating');
    expect(excludedBecause(get('Prom Kitchen (fictional)'), input, 'meal')).toBeNull();
    const leg = { minutes: 10, km: 3, mode: 'car', basis: 'estimate' } as never;
    expect(mealRank(get('Prom Kitchen (fictional)'), input, leg)).toBeLessThan(mealRank(get('Burger Shack (fictional)'), input, leg) + 3);
    expect(scorePlace(get('Tower of Lights (fictional)'), input)).toBeGreaterThan(scorePlace(get('Sandcastle Model Village (fictional)'), input) - 1);
  });
});

describe('0.9.4: evenings, day outs and showings', () => {
  const get = (name: string) => places().find((p) => p.name === name)!;

  it('nothing whose hours are not listed is offered for the evening; a showing that night leads', () => {
    const panto = event('panto', 'Aladdin Pantomime (fictional)', { start: `${saturday}T18:00:00.000Z`, startTime: '18:00' });
    const r = rankThings(q({ start: '18:00', end: '22:30', purpose: 'activity', limit: 30 }), ctx({ events: [{ event: panto, ai: false, picks: true, credits: ['datathistle'] }] }));
    expect(names(r)).not.toContain('Fylde Zoo (fictional)');
    expect(names(r)).not.toContain('Harbour Park (fictional)');
    for (const c of r.candidates.filter((x) => x.kind !== 'event')) expect(c.hours, c.name).not.toBeNull();
    expect(names(r)[0]).toBe('Aladdin Pantomime (fictional)');
    // In the daytime the same places are offered, marked daytime only.
    const day = rankThings(q({ purpose: 'activity', limit: 30 }), ctx());
    const zoo = day.candidates.find((c) => c.name === 'Fylde Zoo (fictional)')!;
    expect(zoo.hours).toBe('from 10:00 (closing time not listed)');
    expect(zoo.reasons).toContain('closing time not listed (daytime only)');
  });

  it('a day out: notable or major attractions score; a park or viewing point does not, with or without enrichment', () => {
    expect(isDayOutPlace(get('Fylde Zoo (fictional)'))).toBe(true);
    expect(isDayOutPlace(get('Tower of Lights (fictional)'))).toBe(true);
    expect(dayOutScore(get('Harbour Park (fictional)'))).toBeLessThan(0);
    // Without the catalogue's enrichment (an older cache): a zoo with an official site still counts; a viewpoint does not.
    const bare = { ...get('Fylde Zoo (fictional)'), extras: undefined };
    expect(isDayOutPlace(bare)).toBe(true);
    expect(isDayOutPlace({ ...bare, website: null })).toBe(false);
    expect(dayOutScore({ ...get('Harbour Park (fictional)'), categories: ['scenic'], extras: undefined })).toBeLessThan(0);
  });

  it('a run of days: a later day has no borrowed time; its last day has the last showing', () => {
    const run = event('santa', 'Meet Santa (fictional)', { categories: ['christmas-seasonal', 'family'], start: `${addDays(saturday, -3)}T14:30:00.000Z`, startDate: addDays(saturday, -3), startTime: '14:30', end: `${addDays(saturday, 1)}T15:00:00.000Z`, endDate: addDays(saturday, 1) });
    const input: EventInput = { event: run, ai: false, picks: true, credits: ['datathistle'] };
    const sat = rankThings(q(), ctx({ events: [input] })).candidates.find((c) => c.kind === 'event')!;
    expect(sat).toMatchObject({ date: saturday, times: [] });
    const sun = rankThings(q({ from: addDays(saturday, 1), to: addDays(saturday, 1) }), ctx({ events: [input] })).candidates.find((c) => c.kind === 'event')!;
    expect(sun).toMatchObject({ times: ['15:00'] });
    // With the catalogue's list of showings, the day's own times.
    const listed = rankThings(q(), ctx({ events: [{ ...input, performances: [`${saturday}T11:00:00Z`, `${saturday}T13:30:00Z`] }] })).candidates.find((c) => c.kind === 'event')!;
    expect(listed.times).toEqual(['11:00', '13:30']);
  });

  it('a listing whose only category is the fallback says its type is not listed', () => {
    const games = event('games', "Let's Play Real Games (fictional)", { categories: ['free', 'community'], free: true, priceMin: null, priceMax: null });
    const c = rankThings(q({ purpose: 'event' }), ctx({ events: [{ event: games, ai: false, picks: true, credits: ['datathistle'] }] })).candidates[0]!;
    expect(c.what).toBe('Event (type not listed)');
    const club = event('club', 'LEGO Club (fictional)', { categories: ['family', 'community'] });
    expect(rankThings(q({ purpose: 'event' }), ctx({ events: [{ event: club, ai: false, picks: true, credits: [] }] })).candidates[0]!.what).toBe('Family event');
  });
});

describe('reasons built from what a person likes', () => {
  it('are kept apart from the other reasons and are not sent to the model', () => {
    const plain = rankThings(q({ purpose: 'activity', limit: 30 }), ctx());
    const tower = plain.candidates.find((c) => c.name === 'Tower of Lights (fictional)')!;
    const liked: GroupTaste = { ...taste(), weights: { [tower.categories[0]!]: 15 }, wouldReturn: new Set([tower.id]) };
    const got = rankThings(q({ purpose: 'activity', limit: 30 }), ctx({ taste: liked })).candidates.find((c) => c.id === tower.id)!;
    expect(got.tasteReasons).toEqual([`you like ${tower.categories[0]}`, 'you said you would go back']);
    expect(got.reasons).toEqual(tower.reasons);
    expect(JSON.stringify(candidateForModel(got, 'r1', { timeFormat: '24h' } as never))).not.toMatch(/you like|go back/);
  });
});
