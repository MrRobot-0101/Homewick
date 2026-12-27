import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalEvent, LocalEventPage, NearbyPlacesPage } from '@homewick/shared';
import { addDays, localDate, weekday, zonedToUtc } from '../../../core/util.js';
import { createTestApp, TEST_PIN, type TestApp } from '../../../test/helpers.js';
import { sessionEvents } from './catalogue-events.js';
import { BLACKPOOL } from './fixtures.js';
import { hasMark, isVetoed, type PlannerPlace } from './model.js';
import { fromRegionalItem, type RegionalItem } from './places.js';
import { cellDue, placeCache } from './regional.js';
import { plannerMigrations, plannerStore } from './store.js';
import { qualityScore } from './things.js';

/** How many records each putting-together was given, and how often an order was worked out. */
const work = vi.hoisted(() => ({ merged: [] as number[], ranked: 0 }));
vi.mock('./places-merge.js', async (original) => {
  const real = await original<typeof import('./places-merge.js')>();
  return { ...real, merge: (p: PlannerPlace[]) => (work.merged.push(p.length), real.merge(p)), combining: (p: PlannerPlace[]) => (work.merged.push(p.length), real.combining(p)) };
});
vi.mock('./places-rank.js', async (original) => {
  const real = await original<typeof import('./places-rank.js')>();
  return { ...real, rank: (...a: Parameters<typeof real.rank>) => (work.ranked++, real.rank(...a)) };
});

const now = Date.parse('2026-12-15T12:00:00Z');
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const ahead = (min: number) => new Date(now + min * 60_000).toISOString();

describe('when an area is due a catalogue fetch', () => {
  it('fetches an area never asked for straight away', () => {
    expect(cellDue(undefined, now)).toBe(true);
  });
  it('waits out a "not ready, try in 15 minutes" and retries as soon as it has passed', () => {
    expect(cellDue({ fetched_at: null, last_error: 'unavailable', next_try_at: ahead(5) }, now)).toBe(false);
    expect(cellDue({ fetched_at: null, last_error: 'unavailable', next_try_at: ago(1) }, now)).toBe(true);
  });
  it('refreshes a good area every 6 hours, not every 15 minutes', () => {
    expect(cellDue({ fetched_at: ago(30), last_error: null, next_try_at: null }, now)).toBe(false);
    expect(cellDue({ fetched_at: ago(6 * 60), last_error: null, next_try_at: null }, now)).toBe(true);
  });
});

describe('a long list of held places', () => {
  it('is put together giving way to other work, once for everyone asking, with the same answer', async () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE members (id TEXT PRIMARY KEY)');
    for (const m of plannerMigrations) db.exec(m.sql);
    const one = sample().items.find((i) => i.name === 'Neptune Bowl')!;
    const put = db.prepare("INSERT INTO planner_places (id, provider, cell, body, fetched_at, expires_at) VALUES (?, ?, 'local', ?, ?, ?)");
    db.transaction(() => {
      for (let i = 0; i < 9000; i++) {
        const item = { ...one, id: `overture:many-${i}`, name: `Alley ${i}`, location: { ...one.location, lat: BLACKPOOL.latitude + (i % 300) * 0.001, lon: BLACKPOOL.longitude + Math.floor(i / 300) * 0.002 } };
        put.run(item.id, item.provider, JSON.stringify(item), new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString());
      }
    })();
    const app = { db, log: console, config: { demo: false }, providers: { sourceVisible: () => true }, bus: { publish: () => undefined } };
    const cache = placeCache(app as never, plannerStore(db));
    let turns = 0;
    let finished = false;
    const turn = () => void (finished || (turns++, setImmediate(turn)));
    setImmediate(turn);
    const [first, second] = await Promise.all([cache.spotsNearSoon(BLACKPOOL, 100), cache.spotsNearSoon(BLACKPOOL, 100)]);
    finished = true;
    expect(turns).toBeGreaterThan(5);
    expect(second).toBe(first);
    expect(cache.spotsNear(BLACKPOOL, 100)).toBe(first);
    expect(first).toHaveLength(9000);
    db.close();
  });
});

describe('the events held for the Events list', () => {
  it('are read without reading the places', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE members (id TEXT PRIMARY KEY)');
    for (const m of plannerMigrations) db.exec(m.sql);
    const put = db.prepare("INSERT INTO planner_places (id, provider, cell, body, fetched_at, expires_at, type) VALUES (?, 'x', 'gctf', ?, ?, ?, ?)");
    const hold = (id: string, type: string | null, said = type ?? 'event') => put.run(id, JSON.stringify({ id, type: said }), new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString(), type);
    for (let i = 0; i < 50; i++) hold(`x:place-${i}`, 'place');
    hold('x:event-1', 'event');
    hold('x:held-before', null);
    vi.stubEnv('HOMEWICK_REGIONAL_URL', 'https://regional.example.test');
    vi.stubEnv('HOMEWICK_REGIONAL_TOKEN', 'test-regional-token-0123456789abcdefghijklmnop');
    vi.stubEnv('HOMEWICK_REGIONAL', 'on');
    const app = { db, log: console, config: { demo: false }, providers: { sourceVisible: () => true }, bus: { publish: () => undefined } };
    const cache = placeCache(app as never, plannerStore(db));
    vi.unstubAllEnvs();
    const read = vi.spyOn(JSON, 'parse');
    const got = cache.eventItems(new Set(['gctf']));
    const times = read.mock.calls.length;
    read.mockRestore();
    expect(got.map((i) => i.id).sort()).toEqual(['x:event-1', 'x:held-before']);
    expect(times).toBe(2);
    db.close();
  });
});

/* ───────── Contract 1.1, against a stand-in catalogue with made-up places ───────── */

const sample = () => JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'regional-1.1.json'), 'utf8')) as { freshness: { provider: string; staleAfter: string; status: string }[]; items: RegionalItem[] };
const today = () => localDate('Europe/London');
/** The next Saturday after today. */
const saturday = () => addDays(today(), (6 - weekday(today()) + 7) % 7 || 7);
const at = (date: string, time: string) => zonedToUtc('Europe/London', date, time).toISOString();

/** The sample bundle with its dates brought up to date: the swim is on Saturday and Sunday. */
function bundle() {
  const b = sample();
  const sat = saturday();
  for (const f of b.freshness) f.staleAfter = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const swim = b.items.find((i) => i.type === 'event')!;
  swim.performances = [at(sat, '12:45'), at(sat, '14:00'), at(addDays(sat, 1), '10:45')];
  swim.start = swim.performances[0] as string;
  swim.end = swim.performances[2] as string;
  return b;
}

let t: TestApp;
let calls: { contract: string; url: URL }[] = [];
/** What the stand-in does for one request. */
let answer: (contract: string, url: URL) => Response;

const body = (contract: string, cell: string, items: RegionalItem[], next: string | null = null, freshness = bundle().freshness) =>
  new Response(JSON.stringify({ contract, cell, generatedAt: new Date().toISOString(), freshness, items, next }), { status: 200, headers: { 'content-type': 'application/json' } });
const served = (contract: string, url: URL): Response => {
  const cell = /regions\/([0-9a-z]{4})\/bundle/.exec(url.pathname)![1]!;
  if (cell !== 'gctf') return new Response(JSON.stringify({ error: { code: 'unknown_cell' } }), { status: 404 });
  return body(contract, cell, bundle().items);
};
const only10 = (contract: string, url: URL) => (contract.endsWith('1.1') ? new Response(JSON.stringify({ error: { code: 'contract_unsupported' } }), { status: 406 }) : served(contract, url));

const places = async (query = '') => (await t.api<NearbyPlacesPage>('GET', `/api/discover/places${query}`)).body.places;
const events = async (query = '') => (await t.api<LocalEventPage>('GET', `/api/discover/local${query}`)).body;
const refresh = async () => {
  calls = [];
  t.app.db.prepare('UPDATE planner_regional SET etag = NULL, next_try_at = NULL').run();
  expect((await t.api('POST', '/api/discover/catalogue/refresh', { force: true })).status).toBe(200);
};
const inCell = () => calls.filter((c) => c.url.pathname.includes('/gctf/'));

describe('the catalogue under contract 1.1', () => {
  beforeAll(async () => {
    vi.stubEnv('HOMEWICK_REGIONAL_URL', 'https://regional.example.test');
    vi.stubEnv('HOMEWICK_REGIONAL_TOKEN', 'test-regional-token-0123456789abcdefghijklmnop');
    vi.stubEnv('HOMEWICK_REGIONAL', 'on');
    t = await createTestApp();
    vi.unstubAllEnvs();
    await t.api('PATCH', '/api/settings', { latitude: BLACKPOOL.latitude, longitude: BLACKPOOL.longitude, locationName: 'Blackpool' });
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host !== 'regional.example.test') return new Response('{}', { status: 404 });
      const contract = (init!.headers as Record<string, string>)['homewick-contract']!;
      calls.push({ contract, url });
      return answer(contract, url);
    });
  });
  beforeEach(() => {
    answer = served;
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await t.close();
  });

  it('is asked for 500 at a time, and its new facts reach the page', async () => {
    await refresh();
    expect(inCell().map((c) => [c.contract, c.url.searchParams.get('limit')])).toEqual([['regional-catalogue/1.1', '500']]);
    const list = await places();
    expect(list.find((p) => p.name === 'Neptune Bowl')).toMatchObject({ kind: 'Bowling', group: 'indoor-fun' });
    expect(list.find((p) => p.name === 'Neptune Bowl')!.credits[0]!.url).toBe('https://cdla.dev/permissive-2-0/');
    // A name we gave it is browsed, under its own source's credit.
    expect(list.find((p) => p.name === 'Play area')!.credits[0]!.text).toContain('Contains OS data');
    // A session is a listing, not a place.
    expect(list.map((p) => p.name)).not.toContain('Family Swim');
  });

  it('asks 1.0 at once where 1.1 is not spoken, and 1.1 again at the next refresh', async () => {
    answer = only10;
    await refresh();
    expect(inCell().map((c) => [c.contract, c.url.searchParams.get('limit')])).toEqual([['regional-catalogue/1.1', '500'], ['regional-catalogue/1.0', '250']]);
    expect((t.app.db.prepare("SELECT last_error FROM planner_regional WHERE cell = 'gctf'").get() as { last_error: string | null }).last_error).toBeNull();
    expect((await places()).length).toBeGreaterThan(0);
    answer = served;
    await refresh();
    expect(inCell().map((c) => c.contract)).toEqual(['regional-catalogue/1.1']);
  });

  it('reads eight pages at most', async () => {
    const one = bundle().items[4]!;
    answer = (contract, url) => {
      if (!url.pathname.includes('/gctf/')) return served(contract, url);
      const page = Number(url.searchParams.get('cursor') ?? 0);
      return body(contract, 'gctf', Array.from({ length: 500 }, (_, i) => ({ ...one, id: `osm-overpass:node/${page * 500 + i}`, name: `Place ${page * 500 + i}` })), String(page + 1));
    };
    await refresh();
    expect(inCell()).toHaveLength(8);
    expect((t.app.db.prepare("SELECT COUNT(*) AS n FROM planner_places WHERE cell = 'gctf'").get() as { n: number }).n).toBe(4000);
    answer = served;
    await refresh();
  });

  it('keeps nothing from a provider it says has expired, and passes over fields it does not know', async () => {
    answer = (contract, url) => {
      if (!url.pathname.includes('/gctf/')) return served(contract, url);
      const b = bundle();
      return body(contract, 'gctf', b.items.map((i) => ({ ...i, somethingNew: { x: 1 } })), null, b.freshness.map((f) => (f.provider === 'overture' ? { ...f, status: 'expired' } : f)));
    };
    await refresh();
    const names = (await places()).map((p) => p.name);
    expect(names).toContain('Big Bean');
    expect(names).not.toContain('Neptune Bowl');
    answer = served;
    await refresh();
  });

  it('keeps the merged list in memory until something held changes', () => {
    const cache = placeCache(t.app, plannerStore(t.app.db));
    // This copy of the client is not switched on: the household's own rows are what it may show.
    const first = cache.spotsNear(BLACKPOOL, 40);
    expect(cache.spotsNear(BLACKPOOL, 40)).toBe(first);
    t.app.db.prepare("DELETE FROM planner_places WHERE id LIKE '%node/900000002'").run();
    expect(cache.spotsNear(BLACKPOOL, 40)).not.toBe(first);
  });

  it('puts places together and in order once for a page, the next page and “Not for us”', async () => {
    const one = bundle().items.find((i) => i.name === 'Neptune Bowl')!;
    // Sixty places strung out northwards, about 700 m apart.
    const spread = Array.from({ length: 60 }, (_, i) => ({ ...one, id: `overture:spread-${i}`, name: `Alley ${i}`, location: { ...one.location!, lat: BLACKPOOL.latitude + i * 0.0063, lon: BLACKPOOL.longitude } }));
    answer = (contract, url) => (url.pathname.includes('/gctf/') ? body(contract, 'gctf', spread) : served(contract, url));
    await refresh();
    work.merged = [];
    work.ranked = 0;
    const first = (await t.api<NearbyPlacesPage>('GET', '/api/discover/places?limit=10')).body;
    const next = (await t.api<NearbyPlacesPage>('GET', '/api/discover/places?limit=10&offset=10')).body;
    expect(next.total).toBe(first.total);
    expect(next.places[0]!.id).not.toBe(first.places[0]!.id);
    expect([work.merged.length, work.ranked]).toEqual([1, 1]);
    const place = first.places[0]!;
    expect((await t.api('POST', '/api/discover/places/mark', { placeId: place.id, mark: 'never' })).status).toBe(200);
    // Only the neighbours are put together to find the entry.
    expect(work.merged).toHaveLength(2);
    expect(work.merged[1]).toBeLessThan(10);
    expect((await places('?limit=10')).map((p) => p.id)).not.toContain(place.id);
    expect([work.merged.length, work.ranked]).toEqual([2, 2]);
    await t.api('POST', '/api/discover/places/mark', { placeId: place.id, mark: null });
    answer = served;
    await refresh();
  });

  it('lists sessions by day, only when asked for, each with its publisher', async () => {
    await refresh();
    const all = await events();
    expect(all.events.map((e) => e.title)).not.toContain('Family Swim');
    expect(all.sessions).toBe(2);
    const sessions = (await events('?sessions=only')).events;
    const sat = saturday();
    expect(sessions.map((e) => [e.startDate, e.startTime, e.times])).toEqual([[sat, '12:45', ['12:45', '14:00']], [addDays(sat, 1), '10:45', ['10:45']]]);
    const credit = { name: 'Saltmere Leisure', url: 'https://data.example.org/OpenActive/', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/' };
    expect(sessions[0]).toMatchObject({ session: true, publisherCredits: [credit] });
    // One card for the two days, each day still crediting its publisher.
    const grouped = (await events('?sessions=only&group=true')).events;
    expect(grouped).toHaveLength(1);
    expect(grouped[0]!.alsoAt![0]!.publisherCredits).toEqual([credit]);
    expect((await t.api<LocalEvent>('GET', `/api/discover/local/${sessions[0]!.id}`)).body.publisherCredits).toEqual([credit]);
    // Nothing on the days between.
    for (const d of [addDays(sat, -1), addDays(sat, 2)]) expect((await events(`?sessions=only&from=${d}&to=${d}`)).events).toEqual([]);
  });

  it('keeps sessions out of calendar feeds unless saved, and credits the publisher in one', async () => {
    const feeds = (await t.api('POST', '/api/discover/feeds/household/rotate', { parentPin: TEST_PIN })).body;
    const path0 = (feeds.household[0].url as string).replace(/^https?:\/\/[^/]+/, '');
    const read = async (p: string) => (await t.app.inject({ method: 'GET', url: p })).body.replace(/\r\n[ \t]/g, '');
    expect(await read(path0)).not.toContain('Family Swim');
    const id = (await events('?sessions=only')).events[0]!.id;
    await t.api('PUT', `/api/discover/local/${id}/saved`, { on: true });
    const mine = (await t.api('POST', '/api/discover/feeds/personal', { parentPin: TEST_PIN })).body;
    const ics = await read((mine.personal.url as string).replace(/^https?:\/\/[^/]+/, ''));
    expect(ics).toContain('SUMMARY:Family Swim');
    expect(ics).toContain('Source: Saltmere Leisure');
    expect((await events('?saved=true')).events.map((e) => e.title)).toContain('Family Swim');
  });

  /** The sample's swim under another name, at these times. */
  const session = (id: string, name: string, times: string[], more: Partial<RegionalItem> = {}): RegionalItem => ({
    ...bundle().items.find((i) => i.type === 'event')!,
    id: `openactive:${id}`, name, start: times[0]!, end: times[times.length - 1]!, performances: times, ...more,
  });
  const serveSessions = (items: RegionalItem[]) => {
    answer = (contract, url) => (url.pathname.includes('/gctf/') ? body(contract, 'gctf', items) : served(contract, url));
  };

  it('keeps a class for adults only out of the family list', async () => {
    const sat = saturday();
    serveSessions([session('a', 'Family Swim', [at(sat, '10:00')]), session('b', 'Family Litter Pick', [at(sat, '09:00')], { ageMin: 18 })]);
    await refresh();
    expect((await events('?sessions=only&category=family')).events.map((e) => e.title)).toEqual(['Family Swim']);
    expect((await events('?sessions=only')).events.map((e) => e.title)).toContain('Family Litter Pick');
    answer = served;
    await refresh();
  });

  it('leaves out the times that have passed today, so that a later day leads', async () => {
    // Tomorrow afternoon: the server's clock only moves on.
    const day = addDays(today(), 1);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(at(day, '13:00')));
      serveSessions([
        session('done', 'Early Stretch', [at(day, '09:00')]),
        session('part', 'Lane Swim', [at(day, '12:00'), at(day, '17:00')]),
        session('again', 'Morning Dance', [at(day, '10:00'), at(addDays(day, 1), '10:00')]),
      ]);
      await refresh();
      const list = (await events('?sessions=only&group=true&lead=earliest')).events;
      expect(list.map((e) => [e.title, e.startDate, e.startTime, e.times])).toEqual([
        ['Lane Swim', day, '17:00', ['17:00']],
        ['Morning Dance', addDays(day, 1), '10:00', ['10:00']],
      ]);
      // Today's showing of it has gone altogether.
      expect(list[1]!.alsoAt).toBeUndefined();
    } finally {
      vi.useRealTimers();
      answer = served;
      await refresh();
    }
  });

  it('gives sessions to Ember’s list and never to a plan', async () => {
    const sat = saturday();
    const things = await t.api('POST', '/api/discover/things', { from: sat, to: sat, limit: 30 });
    expect(things.status, JSON.stringify(things.body)).toBe(200);
    const swim = (things.body.candidates as { name: string; times: string[] }[]).find((c) => c.name === 'Family Swim');
    expect(swim?.times).toEqual(['12:45', '14:00']);
    const plan = await t.api('POST', '/api/discover/plans/preview', { request: { date: sat } });
    expect(plan.status, JSON.stringify(plan.body)).toBe(200);
    // The Saturday the session is on.
    expect(plan.body.request.date).toBe(sat);
    expect(JSON.stringify(plan.body)).not.toContain('Family Swim');
  });
});

describe('a session item as listings', () => {
  const item = (times: string[], more: Partial<RegionalItem> = {}): RegionalItem => ({ ...bundle().items.find((i) => i.type === 'event')!, performances: times, start: times[0], ...more });

  it('goes by the household’s own days and clock, across the change of the clocks', () => {
    const got = sessionEvents(item(['2027-03-27T09:00:00Z', '2027-03-28T09:00:00Z']), '2027-03-22', 'Europe/London');
    expect(got.map((e) => [e.sourceEventId.split('@')[1], e.times])).toEqual([['2027-03-27', ['09:00']], ['2027-03-28', ['10:00']]]);
  });
  it('lists the next fourteen days only, and says the ages', () => {
    const got = sessionEvents(item(['2027-03-21T09:00:00Z', '2027-03-23T09:00:00Z', '2027-04-10T09:00:00Z'], { ageMin: 4, ageMax: 11 }), '2027-03-22', 'Europe/London');
    expect(got).toHaveLength(1);
    expect(got[0]!.description).toBe('For ages 4 to 11. Check and book with the venue.');
  });
  it('says nothing about a top age when there is none to speak of', () => {
    const said = (more: Partial<RegionalItem>) => sessionEvents(item(['2027-03-23T09:00:00Z'], more), '2027-03-22', 'Europe/London')[0]!.description;
    expect(said({ ageMin: null, ageMax: 110 })).toBe('Check and book with the venue.');
    expect(said({ ageMin: 0, ageMax: 100 })).toBe('Check and book with the venue.');
    expect(said({ ageMin: 18, ageMax: 120 })).toBe('For ages 18 and over. Check and book with the venue.');
    expect(said({ ageMin: null, ageMax: 99 })).toBe('For ages up to 99. Check and book with the venue.');
  });
  it('is not listed without its publisher to credit', () => {
    expect(sessionEvents(item(['2027-03-23T09:00:00Z'], { credit: null }), '2027-03-22', 'Europe/London')).toEqual([]);
    expect(sessionEvents(item(['2027-03-23T09:00:00Z'], { credit: { name: 'X', url: 'http://x.example.org' } }), '2027-03-22', 'Europe/London')).toEqual([]);
  });
});

describe('the facts contract 1.1 adds', () => {
  const place = (more: object) => fromRegionalItem({ ...bundle().items.find((i) => i.name === 'Neptune Bowl')!, ...more }, null, new Date())!;

  it('are kept only in the shape agreed', () => {
    expect(place({ unnamed: true, areaHa: 0.12, chain: true })).toMatchObject({ placeKind: 'active', label: 'Bowling', unnamed: true, areaHa: 0.12, chain: true });
    const odd = place({ placeKind: 'castle', label: 7, unnamed: 'yes', areaHa: -1, chain: 'no' });
    for (const k of ['placeKind', 'label', 'unnamed', 'areaHa', 'chain'] as const) expect(odd[k]).toBeUndefined();
  });
  it('a chain ranks a little lower and two sources a little higher', () => {
    const p = place({});
    const party = { adults: 2, childAges: [] };
    expect(qualityScore({ ...p, chain: true }, party) - qualityScore(p, party)).toBe(-6);
    expect(qualityScore({ ...p, providers: ['osm-overpass', 'overture'] }, party) - qualityScore(p, party)).toBe(3);
  });
  it('a mark counts under the id of any record put together', () => {
    const p = { id: 'a:1', ids: ['a:1', 'b:2'], categories: [] } as unknown as PlannerPlace;
    expect(hasMark(new Set(['b:2']), p)).toBe(true);
    expect(isVetoed(p, { vetoes: new Set(['b:2']), vetoCategories: new Set() })).toBe(true);
    expect(isVetoed(p, { vetoes: new Set(['c:3']), vetoCategories: new Set() })).toBe(false);
  });
});

describe('places held before positions were kept beside them', () => {
  it('get their positions, stay held, and the area is asked about again', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = OFF');
    db.exec(plannerMigrations[0]!.sql!);
    db.prepare("INSERT INTO planner_places VALUES ('r:gctf:a:1', 'a', 'gctf', ?, 'x', 'y'), ('r:gctf:a:2', 'a', 'gctf', 'not json', 'x', 'y')").run(JSON.stringify({ type: 'place', location: { lat: 53.8, lon: -3.04 } }));
    db.prepare("INSERT INTO planner_regional (cell, etag) VALUES ('gctf', '\"v1\"')").run();
    db.exec(plannerMigrations.find((m) => m.id === 'planner-003-place-positions')!.sql!);
    expect(db.prepare('SELECT lat, lon, type FROM planner_places ORDER BY id').all()).toEqual([{ lat: 53.8, lon: -3.04, type: 'place' }, { lat: null, lon: null, type: null }]);
    expect(db.prepare('SELECT etag, next_try_at FROM planner_regional').get()).toEqual({ etag: null, next_try_at: '1970-01-01T00:00:00.000Z' });
    db.close();
  });
});
