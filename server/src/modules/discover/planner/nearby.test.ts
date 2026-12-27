/** "Places near you": the route over the places the server holds, and the rules behind it. Every place is made up. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NearbyPlacesPage, Plan } from '@homewick/shared';
import { addDays, localDate } from '../../../core/util.js';
import { createTestApp, type TestApp } from '../../../test/helpers.js';
import { pauseDemoGuard } from '../../../core/demo-guard.js';
import { createEventIngest } from '../events/ingest.js';
import { localEventsOf } from '../events/setup.js';
import type { PlannerPlace } from './model.js';
import { groupOf, mayHaveFilms, nearbyPage, onePerPlace, openingNow, type FilmVenue } from './nearby.js';
import { merge } from './places-merge.js';
import { fromRegionalItem, type RegionalItem } from './places.js';
import { placeWhat } from './things.js';
import { osmItem, osmPlaces } from '../sources/places/osm.js';

const HOME = { latitude: 51.4545, longitude: -2.5879 };

/** A made-up place `km` north of home. */
function item(id: string, name: string, km: number, categories: string[], more: Partial<RegionalItem> = {}): RegionalItem {
  return {
    id: `osm-overpass:node/${id}`,
    type: 'place',
    provider: 'osm-overpass',
    name,
    categories,
    location: { lat: HOME.latitude + km / 111.2, lon: HOME.longitude + 0.001, accuracy: 'exact', town: 'Testtown' },
    evidenceUrl: null,
    lastCheckedAt: new Date().toISOString(),
    status: 'open',
    rights: { attribution: '© OpenStreetMap contributors, ODbL 1.0', aiSummaries: true, spokenBriefings: true, cacheMaxMinutes: 10_080, redistribution: true },
    ...more,
  };
}
const place = (...a: Parameters<typeof item>): PlannerPlace => fromRegionalItem(item(...a), null, new Date())!;

describe('the one group a place is shown under', () => {
  it('follows what it is', () => {
    const of = (categories: string[], osmTag?: string) => groupOf(place('1', 'X', 1, categories, osmTag ? { osmTag } : {}));
    expect(of(['cinema', 'rainy-day'])).toBe('cinema-theatre');
    expect(of(['museum', 'cafe'])).toBe('museums');
    expect(of(['park'], 'tourism=theme_park')).toBe('museums');
    expect(of(['beach', 'walk'])).toBe('outdoors');
    expect(of(['swimming', 'rainy-day'])).toBe('sport');
    expect(of(['family'], 'leisure=indoor_play')).toBe('indoor-fun');
    expect(of(['cafe', 'food'])).toBe('food');
    expect(of(['farm', 'food'])).toBe('shops');
    expect(of(['farm', 'animals'])).toBe('museums');
    expect(of(['community'])).toBe('clubs');
  });
  it('goes by the tags of the household’s own source: what a place is now comes before the age of its building', () => {
    const of = (tags: Record<string, string>) => {
      const p = fromRegionalItem(osmItem({ type: 'node', id: 1, lat: HOME.latitude, lon: HOME.longitude, tags: { name: 'X', ...tags } }, new Date().toISOString())!, null, new Date())!;
      return [groupOf(p), placeWhat(p)];
    };
    expect(of({ tourism: 'theme_park' })).toEqual(['museums', 'Theme park']);
    expect(of({ tourism: 'attraction' })).toEqual(['museums', 'Attraction']);
    expect(of({ amenity: 'cafe', historic: 'building' })).toEqual(['food', 'Café']);
    expect(of({ leisure: 'park', historic: 'manor' })).toEqual(['outdoors', 'Park']);
    expect(of({ historic: 'castle' })).toEqual(['museums', 'Historic site']);
    // Rows held from before the tag was kept.
    expect(groupOf(place('1', 'X', 1, ['cafe', 'food', 'heritage']))).toBe('food');
    expect(groupOf(place('1', 'X', 1, ['park', 'heritage']))).toBe('outdoors');
  });
});

describe('opening today', () => {
  const at = (openingHours: string | null, hhmm: string, holiday = false, date = '2026-06-10') => {
    const [h, m] = hhmm.split(':').map(Number);
    return openingNow({ openingHours, seasonalMonths: null }, date, h! * 60 + m!, (d) => holiday && d === date);
  };
  it('says open, closing time, opens later, closed', () => {
    expect(at('Mo-Su 10:00-16:00', '11:00')).toEqual({ state: 'open', closes: '16:00' });
    expect(at('Mo-Su 10:00-12:00,12:00-17:00', '11:00')).toEqual({ state: 'open', closes: '17:00' });
    expect(at('Mo-Su 10:00-16:00', '09:00')).toEqual({ state: 'opens-later', opens: '10:00' });
    expect(at('Mo-Su 10:00-16:00', '16:00')).toEqual({ state: 'closed-now' });
    expect(at('Mo-Tu 10:00-16:00', '11:00')).toEqual({ state: 'closed-today' });
    expect(at('24/7', '03:00')).toEqual({ state: 'open', closes: null });
  });
  it('says nothing when the hours cannot be read for certain', () => {
    expect(at(null, '11:00')).toBeNull();
    expect(at('by appointment', '11:00')).toBeNull();
    expect(at('Mo-Su 10:00-16:00 "summer only"', '11:00')).toBeNull();
    expect(at('10:00+', '11:00')).toBeNull();
    expect(at('Mo-Su 10:00-16:00', '11:00', true)).toBeNull();
    // Last night's opening may still be running.
    expect(at('Mo-Su 18:00-02:00', '01:00')).toBeNull();
    expect(at('Mo-Su 20:00-08:00', '07:00')).toBeNull();
    // 2026-06-13 is a Saturday.
    expect(at('Fr 22:00-07:00', '06:30', false, '2026-06-13')).toBeNull();
  });
  it('speaks again once last night’s opening has closed', () => {
    expect(at('Mo-Su 20:00-08:00', '09:00')).toEqual({ state: 'opens-later', opens: '20:00' });
    expect(at('Fr 22:00-07:00', '07:00', false, '2026-06-13')).toEqual({ state: 'closed-today' });
  });
});

describe('one entry per place', () => {
  it('merges two sources holding the same place: OpenStreetMap leads and borrows what it lacks', () => {
    const plain = place('1', 'Regal', 1, ['cinema']);
    const full = { ...place('2', 'The Regal Cinema', 1.1, ['cinema'], { website: 'https://regal.example', openingHours: 'Mo-Su 10:00-22:00' }), provider: 'fixture' };
    expect(onePerPlace([plain, full])).toMatchObject([{ id: plain.id, name: 'Regal', website: 'https://regal.example', openingHours: 'Mo-Su 10:00-22:00' }]);
  });
  it('keeps different places, and places of another sort with the same name', () => {
    const list = [place('1', 'Larkmoor Museum', 1, ['museum']), place('2', 'Larkmoor Park', 1, ['park']), place('3', 'Larkmoor Museum', 5, ['museum'])];
    expect(onePerPlace(list)).toHaveLength(3);
  });
  it('merges the same name at the same spot when two records class it differently', () => {
    const castle = [place('1', 'Larkmoor Castle', 1, ['heritage']), place('2', 'Larkmoor Castle', 1, ['scenic'])];
    const zoo = [place('3', 'Larkmoor Zoo', 3, ['animals']), place('4', 'Larkmoor Zoo', 3, ['park'])];
    expect(onePerPlace([...castle, ...zoo])).toHaveLength(2);
    expect(onePerPlace([castle[0]!, { ...castle[1]!, provider: 'fixture', status: 'closed' }])).toEqual([]);
    // A café inside, named after the place, is its own entry; so is another sort of place a street away.
    expect(onePerPlace([place('1', 'Larkmoor Museum', 1, ['museum']), place('2', 'Larkmoor Museum', 1, ['cafe'])])).toHaveLength(2);
    expect(onePerPlace([place('1', 'Larkmoor Hall', 1, ['museum']), place('2', 'Larkmoor Hall', 1.2, ['park'])])).toHaveLength(2);
  });
  it('puts a crowded area together quickly', () => {
    const like = place('1', 'Alpha', 1, ['museum']);
    // Twenty thousand places within a mile or two, no two with a word in common.
    const many = Array.from({ length: 20_000 }, (_, i) => ({ ...like, id: `osm-overpass:node/${i}`, name: `Alpha${i} Beta${i}`, latitude: HOME.latitude + (i % 200) * 0.0001, longitude: HOME.longitude + Math.floor(i / 200) * 0.0002 }));
    const began = performance.now();
    expect(merge(many)).toHaveLength(20_000);
    expect(performance.now() - began).toBeLessThan(4000);
  });
  it('keeps two branches of a café or takeaway apart, each with its own hours', () => {
    const branch = (id: string, km: number, hours: string, categories = ['cafe', 'food']) => place(id, 'Marram Bakes', km, categories, { openingHours: hours });
    const list = onePerPlace([branch('1', 1, 'Mo-Su 09:00-17:00'), branch('2', 1.25, 'Mo-Su 06:00-23:00')]);
    expect(list.map((p) => [p.id, p.openingHours])).toEqual([['osm-overpass:node/1', 'Mo-Su 09:00-17:00'], ['osm-overpass:node/2', 'Mo-Su 06:00-23:00']]);
    // One shop drawn twice is still one, and so is one that two sources put a street apart.
    expect(onePerPlace([branch('1', 1, 'Mo-Su 09:00-17:00'), branch('2', 1.02, 'Mo-Su 09:00-17:00')])).toHaveLength(1);
    expect(onePerPlace([branch('1', 1, 'Mo-Su 09:00-17:00'), { ...branch('2', 1.25, 'Mo-Su 09:00-17:00'), id: 'overture:b', provider: 'overture' }])).toHaveLength(1);
    // The second source's record of the far branch does not join the near one.
    const both = [branch('1', 1, 'Mo-Su 09:00-17:00'), { ...branch('2', 1, 'x'), id: 'overture:a', provider: 'overture' }, { ...branch('3', 1.25, 'x'), id: 'overture:b', provider: 'overture' }];
    expect(onePerPlace(both)).toHaveLength(2);
  });
  it('leaves out a closed place, also when only one source says it is closed', () => {
    const closed = { ...place('2', 'Old Baths', 1, ['swimming'], { status: 'closed' }), provider: 'fixture' };
    expect(onePerPlace([place('1', 'Old Baths', 1, ['swimming'], { website: 'https://b.example' }), closed])).toEqual([]);
    expect(onePerPlace([{ ...closed, provider: 'osm-overpass' }])).toEqual([]);
  });
});

describe('is a cinema one that already has films listed?', () => {
  const cinema = place('1', 'Regal Cinema', 2, ['cinema'], { location: { lat: HOME.latitude + 2 / 111.2, lon: HOME.longitude, accuracy: 'exact', town: 'Testtown', postcode: 'ZZ1 1AA' } });
  const venue = (more: Partial<FilmVenue>): FilmVenue => ({ venue: 'Palace', town: 'Otherby', address: '', postcode: '', latitude: null, longitude: null, ...more });
  const north = (km: number) => ({ latitude: HOME.latitude + km / 111.2, longitude: HOME.longitude });
  it('matches by postcode, position, or name and town', () => {
    expect(mayHaveFilms(cinema, venue({ postcode: 'zz11aa' }))).toBe(true);
    expect(mayHaveFilms(cinema, venue(north(2.2)))).toBe(true);
    expect(mayHaveFilms(cinema, venue({ venue: 'The Regal', town: 'Testtown' }))).toBe(true);
    expect(mayHaveFilms(cinema, venue({ venue: 'Regal', ...north(3) }))).toBe(true);
  });
  it('takes a doubt as a match, and lets another cinema through', () => {
    expect(mayHaveFilms(cinema, venue({ town: 'Testtown' }))).toBe(true);
    expect(mayHaveFilms(cinema, venue(north(9)))).toBe(false);
    expect(mayHaveFilms(cinema, venue({ venue: 'Palace', town: 'Otherby' }))).toBe(false);
    // The same name and town, with the two positions 2 km apart.
    expect(mayHaveFilms(cinema, venue({ venue: 'Regal Cinema', town: 'Testtown', ...north(4) }))).toBe(true);
    // A listing that says nothing to tell it by.
    expect(mayHaveFilms(cinema, venue({ venue: '', town: '' }))).toBe(true);
    expect(mayHaveFilms(cinema, venue({ venue: 'The Cinema', town: '' }))).toBe(true);
    const joined = { ...cinema, name: 'CineWorld', town: null, postcode: undefined };
    expect(mayHaveFilms(joined, venue({ venue: 'Cine World', town: 'Nowhereby' }))).toBe(true);
  });
});

describe('GET /api/discover/places', () => {
  let t: TestApp;
  const get = async (query = '', cookie = t.cookie) => {
    const res = await t.app.inject({ method: 'GET', url: `/api/discover/places${query}`, headers: { cookie } });
    return { status: res.statusCode, body: res.json() as NearbyPlacesPage & { error?: string } };
  };
  const hold = (...items: RegionalItem[]) => {
    const put = t.app.db.prepare("INSERT OR REPLACE INTO planner_places (id, provider, cell, body, fetched_at, expires_at) VALUES (?, ?, 'local', ?, ?, ?)");
    for (const i of items) put.run(i.id, i.provider, JSON.stringify(i), new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString());
    // The same answers on whatever day the tests run: no saved bank holidays.
    t.app.db.prepare('DELETE FROM home_bank_holidays').run();
  };
  const names = (p: NearbyPlacesPage) => p.places.map((x) => x.name);

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t.close());

  it('says no places source is switched on, then that places are being collected', async () => {
    expect((await get()).body).toMatchObject({ status: 'off', total: 0, cloud: false });
    expect((await t.api('PATCH', '/api/admin/providers/osm-overpass', { enabled: true })).status).toBe(200);
    expect((await t.api('PATCH', '/api/discover/admin/sources/osm-places', { enabled: true })).status).toBe(200);
    expect((await get()).body.status).toBe('not-yet');
  });

  it('says when the source could not be reached and there is nothing to show', async () => {
    const source = (success: string | null, failures: number) =>
      t.app.db.prepare("UPDATE discover_sources SET last_success_at = ?, consecutive_failures = ? WHERE id = 'osm-places'").run(success, failures);
    source(null, 6);
    expect((await get()).body.status).toBe('failing');
    source(new Date(Date.now() - 9 * 86_400_000).toISOString(), 6);
    expect((await get()).body.status).toBe('failing');
    source(new Date().toISOString(), 0);
    expect((await get()).body.status).toBe('ok');
    source(null, 0);
  });

  it('is never kept by a browser or the app', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/discover/places', headers: { cookie: t.cookie } });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('gives the best for you now first, with reasons, and nearest first when asked', async () => {
    hold(item('1', 'Near Statue', 0.5, ['heritage']), item('2', 'Larkmoor Park', 2.5, ['park'], { website: 'https://park.example', notable: true }));
    const best = (await get()).body;
    expect(best.goodFor).toMatch(/^(today|tomorrow)$/);
    expect(names(best)).toEqual(['Larkmoor Park', 'Near Statue']);
    expect(best.places[0]!.recommended).toBe(true);
    expect(best.places[0]!.reasons).toContain('Well known');
    expect(best.places[0]!.credits).toEqual([{ text: '© OpenStreetMap contributors, ODbL 1.0', url: 'https://www.openstreetmap.org/copyright' }]);
    expect(names((await get('?sort=near')).body)).toEqual(['Near Statue', 'Larkmoor Park']);
    expect((await get('?sort=random')).status).toBe(400);
    t.app.db.prepare('DELETE FROM planner_places').run();
  });

  it('plans for tomorrow morning from six in the evening', async () => {
    const day = addDays(localDate('Europe/London'), 1);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const [utc, goodFor, reason] of [['12:00', 'today', 'Open now'], ['19:30', 'tomorrow', 'Open at 10:00']] as const) {
        vi.setSystemTime(new Date(`${day}T${utc}:00Z`));
        hold(item('1', 'All Day Museum', 1, ['museum'], { openingHours: 'Mo-Su 00:00-24:00' }));
        const body = (await get()).body;
        expect(body.goodFor).toBe(goodFor);
        expect(body.places[0]!.reasons).toContain(reason);
      }
    } finally {
      vi.useRealTimers();
      t.app.db.prepare('DELETE FROM planner_places').run();
    }
  });

  it('says to check where there is a charge to get in and no hours, and goes by today in nearest first', async () => {
    const day = addDays(localDate('Europe/London'), 1);
    const weekdayName = (d: string) => ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'][new Date(`${d}T12:00:00Z`).getUTCDay()]!;
    const planned = async (query = '') => Object.fromEntries((await get(query)).body.places.map((p) => [p.name, p.plannedHours]));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(`${day}T19:30:00Z`));
      hold(
        item('1', 'Walled Garden', 1, ['park'], { osmTag: 'leisure=garden', fee: 'paid' }),
        item('2', 'Open Garden', 1.2, ['park'], { osmTag: 'leisure=garden', fee: 'free' }),
        item('3', 'Tomorrow Museum', 1.4, ['museum'], { openingHours: `${weekdayName(addDays(day, 1))} 10:00-16:00` }),
      );
      expect(await planned()).toEqual({ 'Walled Garden': 'unlisted', 'Open Garden': 'open-air', 'Tomorrow Museum': 'open' });
      expect(await planned('?sort=near')).toEqual({ 'Walled Garden': 'unlisted', 'Open Garden': 'open-air', 'Tomorrow Museum': 'closed' });
    } finally {
      vi.useRealTimers();
      t.app.db.prepare('DELETE FROM planner_places').run();
    }
  });

  it('hides a place for the person asking only, and Undo puts back what they had marked', async () => {
    const other = await t.addMember({ name: 'Sam', role: 'adult' });
    // The same park from two sources is one entry, with both credited.
    hold(
      item('1', 'Marram Park', 1, ['park']),
      { ...item('2', 'Marram Park', 1.05, ['park'], { rights: { ...item('2', 'x', 1, []).rights, attribution: 'Contains OS data (Open Government Licence v3.0)' } }), id: 'os-greenspace:abc', provider: 'os-greenspace' },
    );
    const entry = (await get()).body.places[0]!;
    expect(entry).toMatchObject({ id: 'osm-overpass:node/1', source: 'OpenStreetMap, OS Open Greenspace' });
    expect(entry.credits).toHaveLength(2);
    const marks = () => t.app.db.prepare('SELECT place_id, mark FROM planner_place_marks ORDER BY place_id').all();
    const { id: me } = t.app.db.prepare("SELECT id FROM members WHERE role = 'admin'").get() as { id: string };
    t.app.db.prepare("INSERT INTO planner_place_marks (member_id, place_id, mark, created_at) VALUES (?, 'osm-overpass:node/1', 'return', ?)").run(me, new Date().toISOString());
    const mark = (body: unknown, cookie = t.cookie) => t.app.inject({ method: 'POST', url: '/api/discover/places/mark', headers: { cookie }, payload: body as object });
    expect((await mark({ placeId: entry.id, mark: 'never' })).json()).toEqual({ hidden: true });
    // Twice does no harm.
    expect((await mark({ placeId: entry.id, mark: 'never' })).statusCode).toBe(200);
    expect(marks()).toEqual([{ place_id: 'os-greenspace:abc', mark: 'never' }, { place_id: 'osm-overpass:node/1', mark: 'never' }]);
    expect(names((await get()).body)).toEqual([]);
    expect(names((await get('?sort=near')).body)).toEqual([]);
    expect(names((await get('', other.cookie)).body)).toEqual(['Marram Park']);
    expect((await mark({ placeId: entry.id, mark: null })).json()).toEqual({ hidden: false });
    expect(marks()).toEqual([{ place_id: 'osm-overpass:node/1', mark: 'return' }]);
    expect(names((await get()).body)).toEqual(['Marram Park']);
    expect((await mark({ placeId: 'osm-overpass:node/999', mark: 'never' })).statusCode).toBe(404);
    expect((await mark({ placeId: entry.id, mark: 'return' })).statusCode).toBe(400);
    const display = await t.pairDisplay('Landing');
    expect((await mark({ placeId: entry.id, mark: 'never' }, display.cookie)).statusCode).toBe(403);
    t.app.db.prepare('DELETE FROM planner_place_marks').run();
    t.app.db.prepare('DELETE FROM planner_places').run();
  });

  /** A museum held by two sources, the second lending it a website. */
  const twoSources = () =>
    hold(item('7', 'Anvil Museum', 1, ['museum', 'rainy-day']), {
      ...item('8', 'Anvil Museum', 1.02, ['museum', 'rainy-day'], { rights: { ...item('8', 'x', 1, []).rights, attribution: 'Made-up Maps, CDLA-Permissive-2.0' } }),
      id: 'overture:abc',
      provider: 'overture',
      website: 'https://anvil.example.org/',
    });
  const BOTH = ['© OpenStreetMap contributors, ODbL 1.0', 'Made-up Maps, CDLA-Permissive-2.0'];

  it('credits every source of a place in Ember’s list and in a plan', async () => {
    twoSources();
    const day = addDays(localDate('Europe/London'), 7);
    const things = await t.api('POST', '/api/discover/things', { from: day, to: day, limit: 30 });
    const museum = (things.body.candidates as { name: string; url: string; source: string; credits: string[]; attribution: string }[]).find((c) => c.name === 'Anvil Museum')!;
    expect(museum).toMatchObject({ url: 'https://anvil.example.org/', source: 'OpenStreetMap, Overture Maps', attribution: BOTH.join(' · ') });
    expect(museum.credits).toEqual(BOTH);
    const plan = (await t.api('POST', '/api/discover/plans/preview', { request: { date: day } })).body as Plan;
    // The day asked for, not today: late in the day there is no time left for a museum.
    expect(plan.request.date).toBe(day);
    const stop = plan.options.flatMap((o) => o.stops).find((s) => s.placeId === 'osm-overpass:node/7')!;
    expect(stop.details).toMatchObject({ website: 'https://anvil.example.org/', source: 'OpenStreetMap, Overture Maps', attribution: BOTH.join(' · ') });
    expect(plan.sources.map((s) => s.attribution)).toEqual(expect.arrayContaining(BOTH));
    t.app.db.prepare('DELETE FROM planner_places').run();
  });

  it('lets a later answer about an outing take back “Not for us” for every record of the place', async () => {
    twoSources();
    const today = localDate('Europe/London');
    const saved = (await t.api('POST', '/api/discover/plans', { request: { date: addDays(today, 7) } })).body as Plan;
    const option = saved.options.find((o) => o.stops.some((s) => s.placeId === 'osm-overpass:node/7'))!;
    t.app.db.prepare("UPDATE planner_plans SET status = 'confirmed', plan_date = ?, request = json_set(request, '$.date', ?), confirmed_option = ?, confirmed_version = version WHERE id = ?").run(today, today, JSON.stringify(option), saved.id);
    const marks = () => t.app.db.prepare('SELECT place_id, mark FROM planner_place_marks ORDER BY place_id').all();
    const answer = async (verdict: string) => expect((await t.api('POST', `/api/discover/plans/${saved.id}/feedback`, { outcome: 'went', verdict })).status).toBe(200);
    const notForUs = async () => expect((await t.api('POST', '/api/discover/places/mark', { placeId: 'osm-overpass:node/7', mark: 'never' })).status).toBe(200);

    await notForUs();
    expect(names((await get()).body)).toEqual([]);
    await answer('would-return');
    expect(marks()).toEqual([{ place_id: 'osm-overpass:node/7', mark: 'return' }]);
    expect(names((await get()).body)).toEqual(['Anvil Museum']);
    await answer('never-suggest-again');
    expect(marks()).toEqual([{ place_id: 'osm-overpass:node/7', mark: 'never' }, { place_id: 'overture:abc', mark: 'never' }]);
    await answer('liked-it');
    expect(names((await get()).body)).toEqual(['Anvil Museum']);
    t.app.db.prepare('DELETE FROM planner_place_marks').run();
    t.app.db.prepare('DELETE FROM planner_places').run();
  });

  it('says for each place whether its hours on the day being planned are known', () => {
    const held = [
      item('1', 'Daily Museum', 1, ['museum'], { openingHours: 'Mo-Su 09:00-17:00' }),
      item('2', 'Shut Museum', 2, ['museum'], { openingHours: 'Mo-Su off' }),
      item('3', 'Noted Museum', 3, ['museum'], { openingHours: 'Mo-Su 09:00-17:00 "ring first"' }),
      item('4', 'Quiet Museum', 4, ['museum']),
    ].map((i) => fromRegionalItem(i, null, new Date())!);
    const planned = (bankHoliday: boolean) => {
      const ctx = {
        origin: HOME, today: '2027-05-05', minutes: 18 * 60 + 30, bankHoliday: (d: string) => bankHoliday && d === '2027-05-06', transport: 'car' as const, child: false, filmVenues: [],
        best: { day: '2027-05-06', goodFor: 'tomorrow' as const, month: 5, minutes: 600, weekday: true, schoolHoliday: false, bankHoliday, rain: null, sunset: null, ages: [] },
      };
      return Object.fromEntries(nearbyPage(merge(held), { q: 'museum', limit: 10, offset: 0 }, ctx).places.map((p) => [p.name, p.plannedHours]));
    };
    expect(planned(false)).toEqual({ 'Daily Museum': 'open', 'Shut Museum': 'closed', 'Noted Museum': 'unsure', 'Quiet Museum': 'unlisted' });
    expect(planned(true)).toMatchObject({ 'Daily Museum': 'holiday', 'Quiet Museum': 'unlisted' });
  });

  it('asks for hours to be checked only where there is a door to find shut', () => {
    const held = [
      item('1', 'Marram Park', 1, ['park']),
      item('2', 'Marram Sands', 2, ['beach']),
      item('3', 'Marram Swings', 3, ['playground']),
      item('4', 'Marram Path', 4, ['walk']),
      item('5', 'Marram Point', 5, ['scenic'], { osmTag: 'tourism=viewpoint' }),
      item('6', 'Marram Pier', 6, ['scenic'], { osmTag: 'man_made=pier' }),
      item('7', 'Marram Museum', 7, ['museum']),
      item('8', 'Marram Baths', 8, ['swimming']),
      item('9', 'Marram Winter Garden', 9, ['park'], { indoor: true }),
      item('10', 'Marram Gardens', 10, ['park'], { openingHours: 'Mo-Su 09:00-17:00' }),
    ].map((i) => fromRegionalItem(i, null, new Date())!);
    const ctx = {
      origin: HOME, today: '2027-05-05', minutes: 600, bankHoliday: (d: string) => d === '2027-05-05', transport: 'car' as const, child: false, filmVenues: [],
      best: { day: '2027-05-05', goodFor: 'today' as const, month: 5, minutes: 600, weekday: true, schoolHoliday: false, bankHoliday: true, rain: null, sunset: null, ages: [] },
    };
    const got = Object.fromEntries(nearbyPage(merge(held), { sort: 'near', limit: 20, offset: 0 }, ctx).places.map((p) => [p.name, p.plannedHours]));
    expect(got).toEqual({
      'Marram Park': 'open-air', 'Marram Sands': 'open-air', 'Marram Swings': 'open-air', 'Marram Path': 'open-air', 'Marram Point': 'open-air',
      'Marram Pier': 'unlisted', 'Marram Museum': 'unlisted', 'Marram Baths': 'unlisted', 'Marram Winter Garden': 'unlisted',
      // Hours that are listed are still checked against the day.
      'Marram Gardens': 'holiday',
    });
  });

  it('lists nearest first, in pages, with what is known and no positions', async () => {
    hold(
      item('1', 'Far Museum', 30, ['museum']),
      item('2', 'Near Park', 1, ['park'], { indoor: false, fee: 'free', dogs: 'leashed', wheelchair: 'yes' }),
      item('3', 'Middle Café', 3, ['cafe', 'food'], { indoor: true, website: 'http://plain.example', facilities: { highchair: true }, hygiene: { rating: '5', date: '2026-03-06' } }),
      item('4', 'Regal Cinema', 5, ['cinema'], { website: 'https://regal.example' }),
      item('5', 'Shut Gallery', 2, ['gallery'], { status: 'temporarily-closed' }),
      item('6', 'Too Far Zoo', 90, ['animals']),
    );
    const { body } = await get('?sort=near&limit=3');
    expect(body).toMatchObject({ status: 'ok', total: 4, offset: 0 });
    expect(names(body)).toEqual(['Near Park', 'Middle Café', 'Regal Cinema']);
    expect(names((await get('?sort=near&limit=3&offset=3')).body)).toEqual(['Far Museum']);
    expect(body.places[0]).toMatchObject({ distanceKm: 1, price: 'free', indoor: false, dogs: 'leashed', wheelchair: 'yes', group: 'outdoors', kind: 'Park', opening: null, attribution: '© OpenStreetMap contributors, ODbL 1.0' });
    expect(body.places[1]).toMatchObject({ website: null, facilities: ['High chairs'], hygiene: { rating: '5', date: '2026-03-06', credit: 'Food hygiene rating: Food Standards Agency (Open Government Licence)' } });
    expect(body.places[1]!.mapUrl).toMatch(/^https:\/\/www\.google\.com\/maps\//);
    expect(JSON.stringify(body)).not.toContain(String(HOME.longitude));
    expect(JSON.stringify(body)).not.toMatch(/"(latitude|longitude)"/);
  });

  it('filters by group, words, distance, free, indoor and open now', async () => {
    expect(names((await get('?group=food')).body)).toEqual(['Middle Café']);
    expect(names((await get('?q=testtown+museum')).body)).toEqual(['Far Museum']);
    expect(names((await get('?sort=near&maxDistanceKm=4')).body)).toEqual(['Near Park', 'Middle Café']);
    expect(names((await get('?free=1')).body)).toEqual(['Near Park']);
    expect(names((await get('?indoor=1')).body)).toEqual(['Middle Café']);
    expect((await get('?openNow=1')).body.total).toBe(0);
    hold(item('7', 'All Night Garage Museum', 4, ['museum'], { openingHours: '24/7' }));
    expect(names((await get('?openNow=1')).body)).toEqual(['All Night Garage Museum']);
    expect((await get('?group=nonsense')).status).toBe(400);
  });

  it('reads "PH off" for bank holidays, not for the family’s school holidays', async () => {
    hold(item('20', 'Holiday Museum', 6, ['museum'], { openingHours: 'Mo-Su 00:00-24:00; PH off' }));
    const today = localDate('Europe/London');
    expect((await t.api('PATCH', '/api/settings', { schoolHolidays: [{ name: 'Winter break', start: addDays(today, -3), end: addDays(today, 3) }] })).status).toBe(200);
    expect((await get('?q=holiday+museum')).body.places[0]!.opening).toMatchObject({ state: 'open' });
    await t.api('PATCH', '/api/settings', { schoolHolidays: [] });
    t.app.db.prepare('DELETE FROM planner_places WHERE id = ?').run('osm-overpass:node/20');
  });

  it('lists only cinemas with no film listed', async () => {
    hold(item('8', 'Palace Picture House', 12, ['cinema'], { location: { lat: HOME.latitude + 12 / 111.2, lon: HOME.longitude, accuracy: 'exact', town: 'Otherby' } }));
    expect(names((await get('?sort=near&noFilms=1')).body)).toEqual(['Regal Cinema', 'Palace Picture House']);
    const le = localEventsOf(t.app)!;
    const today = localDate('Europe/London');
    const date = addDays(today, 3);
    createEventIngest({ store: le.service.store, timezone: le.service.tz }).ingest(
      [{ sourceEventId: 'film-1', title: 'North Star', allDay: false, start: `${date}T19:00:00Z`, end: null, venue: 'Regal Cinema', town: 'Testtown', currency: 'GBP', url: 'https://events.example/film-1', tags: ['cinema'] }],
      { sourceId: 'icsfeeds', label: 'Town calendar', priority: 1, complete: false, notModified: false, at: new Date(), window: { from: today, to: addDays(today, 366), fromUtc: new Date(`${today}T00:00:00Z`), toUtc: new Date(`${addDays(today, 367)}T00:00:00Z`) } },
    );
    expect(names((await get('?noFilms=1')).body)).toEqual(['Palace Picture House']);
  });

  it('lists what the person asking has hidden, and shows each again', async () => {
    const other = await t.addMember({ name: 'Jordan', role: 'adult' });
    const child = await t.addMember({ name: 'Kit', role: 'child' });
    const hidden = async (cookie = t.cookie) => (await t.app.inject({ method: 'GET', url: '/api/discover/places/hidden', headers: { cookie } })).json() as { id: string; name: string; source: string; credits: unknown[] }[];
    const mark = async (placeId: string, m: 'never' | null, cookie = t.cookie) =>
      expect((await t.app.inject({ method: 'POST', url: '/api/discover/places/mark', headers: { cookie }, payload: { placeId, mark: m } })).statusCode).toBe(200);
    expect(await hidden()).toEqual([]);
    // One park from two sources, a lounge for adults, and a museum that will run out.
    hold(
      item('50', 'Hidden Park', 1, ['park']),
      { ...item('51', 'Hidden Park', 1.05, ['park']), id: 'os-greenspace:hp', provider: 'os-greenspace' },
      item('52', 'Grown-up Lounge', 2, ['cafe'], { ageMin: 18 }),
      item('53', 'Brief Museum', 3, ['museum']),
    );
    for (const id of ['osm-overpass:node/50', 'osm-overpass:node/52', 'osm-overpass:node/53']) await mark(id, 'never');
    const list = await hidden();
    expect(list.map((p) => p.name)).toEqual(['Brief Museum', 'Grown-up Lounge', 'Hidden Park']);
    expect(list[2]).toMatchObject({ id: 'osm-overpass:node/50', source: 'OpenStreetMap, OS Open Greenspace' });
    expect(list[2]!.credits.length).toBeGreaterThan(0);
    expect(await hidden(other.cookie)).toEqual([]);
    await mark('osm-overpass:node/52', 'never', child.cookie);
    expect(await hidden(child.cookie)).toEqual([]);
    // What is no longer held is left out, and comes back if it is held again.
    t.app.db.prepare("UPDATE planner_places SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = 'osm-overpass:node/53'").run();
    expect((await hidden()).map((p) => p.name)).toEqual(['Grown-up Lounge', 'Hidden Park']);
    hold(item('53', 'Brief Museum', 3, ['museum']));
    expect(await hidden()).toHaveLength(3);
    await mark('osm-overpass:node/50', null);
    expect((await hidden()).map((p) => p.name)).toEqual(['Brief Museum', 'Grown-up Lounge']);
    expect(names((await get()).body)).toContain('Hidden Park');
    const display = await t.pairDisplay('Study');
    expect((await t.app.inject({ method: 'GET', url: '/api/discover/places/hidden', headers: { cookie: display.cookie } })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/api/discover/places/hidden' })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/discover/places/hidden', headers: { cookie: t.cookie } })).headers['cache-control']).toBe('no-store');
    t.app.db.prepare('DELETE FROM planner_place_marks').run();
    t.app.db.prepare("DELETE FROM planner_places WHERE id IN ('osm-overpass:node/50', 'os-greenspace:hp', 'osm-overpass:node/52', 'osm-overpass:node/53')").run();
  });

  it('names as sources only those whose information is held, to anyone signed in', async () => {
    const sources = async (cookie = t.cookie) => (await t.app.inject({ method: 'GET', url: '/api/discover/credits', headers: { cookie } })).json() as { sources: string[]; catalogue: boolean };
    const display = await t.pairDisplay('Porch');
    const others = (await t.app.db.prepare("SELECT * FROM planner_places").all()) as Record<string, unknown>[];
    t.app.db.prepare('DELETE FROM planner_places').run();
    // The household's own source is switched on, with nothing held yet.
    expect(await sources()).toEqual({ sources: ['osm'], catalogue: false });
    hold(item('40', 'Credit Cafe', 1, ['cafe'], { hygiene: { rating: '5', date: '2026-03-06' } }));
    expect(await sources(display.cookie)).toEqual({ sources: ['osm', 'food-hygiene'], catalogue: false });
    // Other sources are named as soon as something of theirs is held, and no longer once it has run out.
    hold({ ...item('41', 'Credit Green', 1, ['park']), id: 'os-greenspace:g', provider: 'os-greenspace' }, { ...item('42', 'Credit Bowl', 1, ['sport']), id: 'overture:b', provider: 'overture' });
    expect((await sources()).sources).toEqual(['osm', 'os-greenspace', 'overture', 'food-hygiene']);
    t.app.db.prepare("UPDATE planner_places SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    expect((await sources()).sources).toEqual(['osm']);
    expect((await t.app.inject({ method: 'GET', url: '/api/discover/credits' })).statusCode).toBe(401);
    t.app.db.prepare('DELETE FROM planner_places').run();
    const put = t.app.db.prepare('INSERT INTO planner_places (id, provider, cell, body, fetched_at, expires_at, lat, lon, type) VALUES (@id, @provider, @cell, @body, @fetched_at, @expires_at, @lat, @lon, @type)');
    for (const row of others) put.run(row);
  });

  it('is for members: children too, without adults-only places, and never a wall display', async () => {
    hold(item('9', 'Late Lounge', 1, ['cafe'], { ageMin: 18 }));
    const child = await t.addMember({ name: 'Robin', role: 'child' });
    expect(names((await get('', child.cookie)).body)).not.toContain('Late Lounge');
    expect(names((await get()).body)).toContain('Late Lounge');
    const display = await t.pairDisplay('Hall');
    expect((await get('', display.cookie)).status).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/api/discover/places' })).statusCode).toBe(401);
  });

  it('is off with Discover, and hides what the switched-off source held', async () => {
    await t.api('PATCH', '/api/settings', { disabledModules: ['discover'] });
    expect((await get()).body.error).toBe('module_off');
    await t.api('PATCH', '/api/settings', { disabledModules: [] });
    await t.api('PATCH', '/api/admin/providers/osm-overpass', { enabled: false });
    expect((await get()).body).toMatchObject({ status: 'off', total: 0 });
  });

  it('asks for a home position first', async () => {
    await t.api('PATCH', '/api/settings', { latitude: null, longitude: null });
    expect((await get()).body.status).toBe('no-home');
  });
});

describe('places on Homewick Free and in the demo', () => {
  it('gives none on Homewick Free', async () => {
    const free = await createTestApp({ edition: 'free' });
    const res = await free.app.inject({ method: 'GET', url: '/api/discover/places', headers: { cookie: free.cookie } });
    expect(res.json()).toMatchObject({ status: 'free-plan', places: [], total: 0 });
    await free.close();
  });
  it('shows the sample places in the demo, and nothing to a wall display', async () => {
    const demo = await createTestApp({ config: { demo: true } });
    const res = (await demo.app.inject({ method: 'GET', url: '/api/discover/places?maxDistanceKm=200', headers: { cookie: demo.cookie } })).json() as NearbyPlacesPage;
    expect(res.status).toBe('ok');
    expect(res.total).toBeGreaterThan(0);
    expect(res.places).toContainEqual(expect.objectContaining({ name: 'Bayside Leisure Pool (fictional)', source: 'Sample data' }));
    const resume = pauseDemoGuard(demo.app);
    const display = (await demo.pairDisplay('Hall')).cookie;
    resume();
    expect((await demo.app.inject({ method: 'GET', url: '/api/discover/places', headers: { cookie: display } })).statusCode).toBe(403);
    await demo.close();
  });
});

/* ───────── The household's own OpenStreetMap source ───────── */

interface Element {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat: number;
  lon: number;
  tags: Record<string, string>;
}

/**
 * A stand-in for Overpass: the parts of its language the question uses. An output lists points before outlines, then
 * goes by id, and is cut at its limit.
 */
function overpass(query: string, world: Element[]) {
  const sets = new Map<string, Element[]>();
  const elements: unknown[] = [];
  const order = { node: 0, way: 1, relation: 2 };
  const statement = /\(\.(\w+); - \.(\w+);\)->\.(\w+);|\(((?:nwr[^;]*;)+)\)(?:->\.(\w+))?;|(?:\.(\w+) )?out (?:(count)|center tags (\d+));/g;
  for (const [, from, without, into, selects, name, output, count, limit] of query.matchAll(statement)) {
    if (from) sets.set(into!, sets.get(from)!.filter((e) => !sets.get(without!)!.includes(e)));
    else if (selects) {
      const wanted = [...selects.matchAll(/nwr\["(\w+)"(~|=)"([^"]+)"\]\["name"\]\(around:(\d+),([-\d.]+),([-\d.]+)\)/g)];
      sets.set(name ?? '_', world.filter((e) => wanted.some(([, key, op, value, m, lat, lon]) =>
        e.tags[key!] !== undefined && (op === '=' ? e.tags[key!] === value : new RegExp(value!).test(e.tags[key!]!)) &&
        Math.hypot((e.lat - Number(lat)) * 111_200, (e.lon - Number(lon)) * 111_200 * Math.cos((e.lat * Math.PI) / 180)) <= Number(m))));
    } else {
      const set = sets.get(output ?? '_')!;
      if (count) elements.push({ type: 'count', id: 0, tags: { total: String(set.length) } });
      else elements.push(...[...set].sort((a, b) => order[a.type] - order[b.type] || a.id - b.id).slice(0, Number(limit)));
    }
  }
  return elements;
}

describe('places from the household’s own OpenStreetMap source', () => {
  let next = 0;
  const some = (n: number, type: Element['type'], km: number, tags: Record<string, string>): Element[] =>
    Array.from({ length: n }, () => ({ type, id: ++next, lat: HOME.latitude + km / 111.2, lon: HOME.longitude, tags: { name: `Spot ${next}`, ...tags } }));
  const ask = async (world: Element[], more: object = {}) =>
    osmPlaces.fetch({
      home: HOME,
      radiusKm: 40,
      now: new Date(),
      fetch: async (url: string) => ({ status: 200, text: JSON.stringify({ elements: overpass(new URL(url).searchParams.get('data')!, world), ...more }) }),
    } as never);

  it('keeps parks and play areas, which are mostly outlines, among any number of points', async () => {
    const world = [
      ...some(3000, 'node', 12, { amenity: 'cafe' }),
      ...some(2000, 'node', 12, { historic: 'memorial' }),
      ...some(5, 'way', 20, { leisure: 'park' }),
      ...some(5, 'way', 1, { leisure: 'playground' }),
      ...some(2, 'relation', 3, { natural: 'beach' }),
    ];
    const got = await ask(world);
    const groups = got.items.map((i) => i.categories[0]);
    expect([groups.filter((c) => c === 'park').length, groups.filter((c) => c === 'playground').length, groups.filter((c) => c === 'beach').length]).toEqual([5, 5, 2]);
    expect(got.complete).toBe(false);
  });

  it('takes what is near before what is further off', async () => {
    const far = some(2000, 'node', 30, { amenity: 'restaurant' });
    const near = some(3, 'way', 1, { amenity: 'restaurant' });
    const ids = (await ask([...far, ...near])).items.map((i) => i.id);
    for (const e of near) expect(ids).toContain(`osm-overpass:way/${e.id}`);
  });

  it('asks for restaurants, pubs, takeaways and indoor play, and knows a whole answer from part of one', async () => {
    const world = [
      ...some(1, 'node', 1, { amenity: 'restaurant' }),
      ...some(1, 'node', 1, { amenity: 'pub' }),
      ...some(1, 'node', 1, { amenity: 'fast_food' }),
      ...some(1, 'node', 9, { leisure: 'indoor_play' }),
      ...some(1, 'node', 9, { leisure: 'bowling_alley' }),
      ...some(1, 'node', 1, { amenity: 'pub', food: 'no' }),
    ];
    const got = await ask(world);
    const now = new Date();
    expect(got.items.map((i) => placeWhat(fromRegionalItem(i, null, now)!)).sort()).toEqual(['Bowling', 'Indoor play', 'Pub', 'Restaurant', 'Takeaway']);
    expect(got.complete).toBe(true);
    // Overpass gives up part-way with a note, and what it sent is not the whole list.
    expect((await ask(world, { remark: 'runtime error: Query timed out' })).complete).toBe(false);
  });
});
