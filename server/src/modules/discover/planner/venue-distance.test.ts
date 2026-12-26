/**
 * Catalogue listings name a venue and its postcode but no position. Their distance comes from the postcode (a made-up
 * postcode service stands in for postcodes.io), is shown as approximate, and a film card leads with the nearest cinema.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogueEventsStatus, LocalEvent } from '@homewick/shared';
import { addDays, localDate, weekday } from '../../../core/util.js';
import { createTestApp, type TestApp } from '../../../test/helpers.js';
import { MAX_POSTCODES, UNKNOWN_AGAIN_MS, venuePostcodes } from '../events/postcodes.js';
import { BLACKPOOL } from './fixtures.js';
import type { RegionalItem } from './places.js';

const saturday = () => {
  const today = localDate('Europe/London');
  return addDays(today, (6 - weekday(today) + 7) % 7 || 7);
};

/** Made-up postcodes, so many km north of home (null: the service knows no such postcode). */
const PLACES: Record<string, number | null> = { ZZ11AA: 49, ZZ22BB: 7, ZZ33CC: null };

function item(id: string, name: string, venue: string, postcode: string, day: number, categories = ['cinema']): RegionalItem {
  return {
    id: `datathistle:${id}`,
    type: 'event',
    provider: 'datathistle',
    name,
    categories,
    location: { lat: BLACKPOOL.latitude, lon: BLACKPOOL.longitude, accuracy: 'area', town: 'Testtown', postcode },
    evidenceUrl: `https://www.datathistle.com/details/${id}`,
    website: `https://venue.example/${id}`,
    status: 'open',
    rights: { attribution: 'Data Thistle', aiSummaries: false, spokenBriefings: false, cacheMaxMinutes: 1440, redistribution: true },
    start: `${addDays(saturday(), day)}T14:00:00+00:00`,
    end: null,
    allDay: false,
    fee: 'unknown',
    prices: [],
    ageMin: null,
    provenance: [{ provider: 'datathistle', venue }],
  } as unknown as RegionalItem;
}

const items = () => [
  item('far', 'North Star', 'Vue Farford', 'ZZ1 1AA', 0),
  item('unknown', 'North Star', 'Arc Nowhere', 'ZZ3 3CC', 0),
  item('near', 'North Star', 'Vue Nearby', 'ZZ2 2BB', 2),
  item('other', 'South Moon', 'Vue Nearby', 'ZZ2 2BB', 1),
  item('talk', 'Harbour Talk', 'Far Hall', 'ZZ1 1AA', 1, []),
];

/** Made-up postcodes nobody knows, as many as a test wants. */
const many = (n: number) => Array.from({ length: n }, (_, i) => `ZY${Math.floor(i / 260)} ${i % 10}${String.fromCharCode(65 + (Math.floor(i / 10) % 26))}A`);

let asked: string[][] = [];
let extra: RegionalItem[] = [];
let postcodesDown = false;

function stub() {
  asked = [];
  extra = [];
  postcodesDown = false;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.host === 'api.postcodes.io') {
      expect(init?.method).toBe('POST');
      const { postcodes } = JSON.parse(String(init!.body)) as { postcodes: string[] };
      asked.push(postcodes);
      if (postcodesDown) return json({}, 503);
      return json({
        status: 200,
        result: postcodes.map((q) => {
          const km = PLACES[q];
          return { query: q, result: km == null ? null : { postcode: q, latitude: BLACKPOOL.latitude + km / 111.2, longitude: BLACKPOOL.longitude } };
        }),
      });
    }
    if (!url.pathname.includes('/regions/gctf/')) return json({ error: { code: 'unknown_cell', message: 'no' } }, 404);
    const staleAfter = new Date(Date.now() + 86_400_000).toISOString();
    return json({ contract: 'regional-catalogue/1.0', cell: 'gctf', freshness: [{ provider: 'datathistle', staleAfter, status: 'fresh' }], items: [...items(), ...extra], next: null });
  });
}

let t: TestApp;
afterEach(async () => {
  vi.unstubAllGlobals();
  await t.close();
});

async function start(): Promise<void> {
  process.env.HOMEWICK_REGIONAL_URL = 'https://regional.example.test';
  process.env.HOMEWICK_REGIONAL_TOKEN = 'test-regional-token-0123456789abcdefghijklmnop';
  process.env.HOMEWICK_REGIONAL = 'on';
  t = await createTestApp();
  delete process.env.HOMEWICK_REGIONAL_URL;
  delete process.env.HOMEWICK_REGIONAL_TOKEN;
  delete process.env.HOMEWICK_REGIONAL;
  await t.api('PATCH', '/api/settings', { latitude: BLACKPOOL.latitude, longitude: BLACKPOOL.longitude, locationName: 'Blackpool' });
  stub();
}

/** A catalogue check with background work allowed, as on a running server (tests otherwise switch it off). */
async function check(): Promise<void> {
  t.app.config.disableJobs = false;
  expect((await t.api('POST', '/api/discover/catalogue/refresh', { force: true })).status).toBe(200);
  t.app.config.disableJobs = true;
}
const stored = () => t.app.db.prepare('SELECT postcode, latitude FROM discover_postcodes ORDER BY postcode').all() as { postcode: string; latitude: number | null }[];
const found = () => vi.waitFor(() => expect(stored()).toHaveLength(3));
const list = async (query = '') => (await t.api('GET', `/api/discover/local${query}`)).body.events as LocalEvent[];
const card = (events: LocalEvent[], title: string) => events.find((e) => e.title === title)!;

describe('distances from venue postcodes', () => {
  it('asks once, in one request, only for venue postcodes, and shows the distance as approximate', async () => {
    await start();
    await check();
    await found();
    expect(asked).toHaveLength(1);
    expect([...asked[0]!].sort()).toEqual(['ZZ11AA', 'ZZ22BB', 'ZZ33CC']);
    const talk = card(await list(), 'Harbour Talk');
    expect(talk).toMatchObject({ distanceApprox: true, latitude: null, longitude: null });
    expect(talk.distanceKm).toBeCloseTo(49, 0);
    const status = (await t.api<CatalogueEventsStatus>('GET', '/api/discover/catalogue')).body;
    expect(status.credits).toContain('postcodes-io');
    await check();
    expect(asked).toHaveLength(1);
  });

  it('leads a film card with the nearest cinema in both lists, its place by date following that showing', async () => {
    await start();
    await check();
    await found();
    for (const lead of ['nearest', 'earliest']) {
      const film = card(await list(`?group=1&lead=${lead}`), 'North Star');
      expect(film.venue, lead).toBe('Vue Nearby');
      expect(film.distanceKm).toBeCloseTo(7, 0);
      expect(film.alsoAt!.map((s) => s.venue), lead).toEqual(['Vue Farford', 'Arc Nowhere']);
    }
    // North Star is first listed on Saturday, but its nearest showing is after South Moon's.
    const byDate = (await list('?group=1&lead=earliest')).filter((e) => e.categories.includes('cinema'));
    expect(byDate.map((e) => e.title)).toEqual(['South Moon', 'North Star']);
  });

  it('leaves nothing out under the usual radius, and filters by it once a distance is chosen', async () => {
    await start();
    await check();
    await found();
    expect((await list()).map((e) => e.venue)).toContain('Far Hall');
    expect((await list('?maxDistanceKm=10')).map((e) => e.venue)).toEqual(['Vue Nearby', 'Vue Nearby']);
    expect((await t.api('PUT', '/api/discover/prefs', { radiusKm: 25 })).status).toBe(200);
    const chosen = (await list()).map((e) => e.venue);
    expect(chosen).not.toContain('Far Hall');
    expect(chosen).not.toContain('Vue Farford');
    // No known distance: still listed.
    expect(chosen).toContain('Arc Nowhere');
  });

  it('keeps a far listing in what Ember is offered until a journey limit is picked', async () => {
    await start();
    await check();
    await found();
    const ask = async (extra: Record<string, unknown>) => {
      const r = await t.api('POST', '/api/discover/things', { from: saturday(), to: addDays(saturday(), 3), limit: 30, ...extra });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return (r.body.candidates as { name: string }[]).map((c) => c.name);
    };
    expect(await ask({})).toContain('Harbour Talk');
    expect(await ask({ maxTravelMinutes: 20 })).not.toContain('Harbour Talk');
  });

  it('shows listings without a distance when the postcode service is switched off, and sends it nothing', async () => {
    await start();
    expect((await t.api('PATCH', '/api/admin/providers/postcodes-io', { enabled: false })).status).toBe(200);
    await check();
    const events = await list();
    expect(events).toHaveLength(5);
    expect(events.every((e) => e.distanceKm === null)).toBe(true);
    expect(asked).toHaveLength(0);
    expect(stored()).toEqual([]);
  });

  it('waits before asking again after a failure', async () => {
    await start();
    postcodesDown = true;
    await check();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    postcodesDown = false;
    await check();
    expect(asked).toHaveLength(1);
    expect((await list()).every((e) => e.distanceKm === null)).toBe(true);
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000);
    await check();
    later.mockRestore();
    await found();
    expect(asked).toHaveLength(2);
  });

  it('uses an exact position before the postcode', async () => {
    await start();
    const exact = item('exact', 'Stone Garden', 'Exact Hall', 'ZZ1 1AA', 1, []);
    exact.location = { ...exact.location, accuracy: 'exact', lat: BLACKPOOL.latitude + 3 / 111.2 };
    extra = [exact];
    await check();
    await found();
    const e = card(await list(), 'Stone Garden');
    expect(e.distanceApprox).toBe(false);
    expect(e.distanceKm).toBeCloseTo(3, 0);
  });

  it('does not let a household journey limit other than the starting one be passed by an approximate distance', async () => {
    await start();
    await check();
    await found();
    expect((await t.api('PUT', '/api/discover/planner/settings', { defaultMaxTravelMinutes: 20 })).status).toBe(200);
    const r = await t.api('POST', '/api/discover/things', { from: saturday(), to: addDays(saturday(), 3), limit: 30 });
    const offered = (r.body.candidates as { name: string }[]).map((c) => c.name);
    expect(offered).not.toContain('Harbour Talk');
    expect(offered).toContain('South Moon');
  });
});

describe('the remembered venue postcodes', () => {
  const rows = () => (t.app.db.prepare('SELECT COUNT(*) AS n FROM discover_postcodes').get() as { n: number }).n;
  const put = (postcode: string, checkedAt: Date) => t.app.db.prepare('INSERT INTO discover_postcodes (postcode, latitude, longitude, checked_at) VALUES (?, 54, -3, ?)').run(postcode, checkedAt.toISOString());

  it('does not send a Northern Ireland postcode while its own provider is not permitted', async () => {
    await start();
    await venuePostcodes(t.app).locate(['BT1 1AA', 'ZZ2 2BB']);
    expect(asked).toEqual([['ZZ22BB']]);
  });

  it('sends nothing in the demo', async () => {
    t = await createTestApp({ config: { demo: true } });
    stub();
    expect(await venuePostcodes(t.app).locate(['ZZ2 2BB'])).toBe(false);
    expect(asked).toEqual([]);
  });

  it('asks for at most 100 in one request', async () => {
    await start();
    await venuePostcodes(t.app).locate(many(250));
    expect(asked.map((a) => a.length)).toEqual([100, 100, 50]);
  });

  it('asks about an unknown postcode again only after 90 days', async () => {
    await start();
    const postcodes = venuePostcodes(t.app);
    await postcodes.locate(['ZZ3 3CC']);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + UNKNOWN_AGAIN_MS - 86_400_000);
    await postcodes.locate(['ZZ3 3CC']);
    expect(asked).toHaveLength(1);
    clock.mockReturnValue(now + UNKNOWN_AGAIN_MS + 86_400_000);
    await postcodes.locate(['ZZ3 3CC']);
    clock.mockRestore();
    expect(asked).toHaveLength(2);
  });

  it('keeps no more than the limit, dropping the oldest that no listing needs', async () => {
    await start();
    const old = many(MAX_POSTCODES).map((p) => p.replace(' ', ''));
    t.app.db.transaction(() => old.forEach((p, i) => put(p, new Date(Date.UTC(2026, 0, 1) + i * 1000))))();
    await venuePostcodes(t.app).locate([old[0], 'ZZ2 2BB']);
    expect(rows()).toBe(MAX_POSTCODES);
    const kept = (p: string) => !!t.app.db.prepare('SELECT 1 FROM discover_postcodes WHERE postcode = ?').get(p);
    expect([kept(old[0]!), kept(old[1]!), kept('ZZ22BB')]).toEqual([true, false, true]);
  });

  it('deletes Northern Ireland positions after 24 hours, whether or not they are wanted', async () => {
    await start();
    put('BT11AA', new Date(Date.now() - 25 * 3_600_000));
    put('BT22BB', new Date(Date.now() - 3_600_000));
    put('ZZ22BB', new Date(Date.now() - 25 * 3_600_000));
    await venuePostcodes(t.app).locate([]);
    expect(stored().map((r) => r.postcode)).toEqual(['BT22BB', 'ZZ22BB']);
  });
});
