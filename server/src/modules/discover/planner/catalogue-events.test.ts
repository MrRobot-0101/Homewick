/**
 * The Cloud regional catalogue's events in Discover's Events list (0.9.2), end to end against a stand-in catalogue
 * (NOT the real Cloud service): shown only when switched on, rights respected (cache time, AI, calendar feeds,
 * credit), the existing card actions, children's rules, categories, and the plain "no home position" answer.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CatalogueEventsStatus, LocalEvent } from '@homewick/shared';
import { addDays, localDate, weekday } from '../../../core/util.js';
import { createTestApp, TEST_PIN, type TestApp } from '../../../test/helpers.js';
import { categorise } from '../events/model.js';
import { EventStore } from '../events/store.js';
import { catalogueEvent } from './catalogue-events.js';
import { BLACKPOOL } from './fixtures.js';
import type { RegionalItem } from './places.js';

const TOKEN = 'test-regional-token-0123456789abcdefghijklmnop';
const DT_RIGHTS = { attribution: 'Event listings by Data Thistle (datathistle.com)', aiSummaries: false, spokenBriefings: false, cacheMaxMinutes: 1440, redistribution: true };

const saturday = () => {
  const today = localDate('Europe/London');
  return addDays(today, (6 - weekday(today) + 7) % 7 || 7);
};

function dt(id: string, name: string, extra: Partial<RegionalItem> = {}): RegionalItem {
  const sat = saturday();
  return {
    id: `datathistle:${id}/pl-${id}`,
    type: 'event',
    provider: 'datathistle',
    name,
    categories: [],
    location: { lat: 53.82, lon: -3.03, accuracy: 'area', town: 'Blackpool', postcode: 'FY1 1AA' },
    evidenceUrl: `https://www.datathistle.com/details/${id}`,
    website: `https://venue.example/${id}`,
    lastCheckedAt: new Date().toISOString(),
    status: 'open',
    rights: DT_RIGHTS,
    start: `${sat}T10:30:00+00:00`,
    end: null,
    allDay: false,
    fee: 'unknown',
    prices: [],
    ageMin: null,
    placeId: `datathistle-place:pl-${id}`,
    provenance: [{ provider: 'datathistle', venue: 'Central Library', updateUrl: 'https://www.datathistle.com/update/event-listing/' }],
    ...extra,
  } as RegionalItem;
}

function items(): RegionalItem[] {
  const sat = saturday();
  return [
    dt('1', 'Frozen (U)', { categories: ['cinema'], start: `${sat}T14:00:00+00:00`, end: `${addDays(sat, 4)}T19:00:00+00:00`, provenance: [{ venue: 'Odeon Blackpool' }] }),
    dt('2', 'Toddler Rhyme Time', { fee: 'free', prices: [{ amountMinor: 0, currency: 'GBP', basis: 'person', evidence: 'provider', checkedAt: null } as never] }),
    dt('3', 'Comedy Late', { categories: ['theatre'], ageMin: 18, fee: 'paid', start: `${sat}T20:00:00+00:00`, prices: [{ amountMinor: 1250, currency: 'GBP', basis: 'adult', evidence: 'provider', checkedAt: null } as never] }),
    dt('4', 'Knit and Natter'),
    dt('5', "Let's play Scrabble"),
    // A second catalogue provider whose items may not leave the server (no redistribution): never in a calendar feed.
    { ...dt('6', 'Lantern Walk'), id: 'otherprov:lantern-6', provider: 'otherprov', rights: { ...DT_RIGHTS, attribution: null, aiSummaries: true, spokenBriefings: true, redistribution: false } },
  ];
}

function stub(serve: () => RegionalItem[]) {
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = String(input);
    if (!url.startsWith('https://regional.example.test/')) return new Response('{}', { status: 404 });
    const cell = /regions\/([0-9a-z]{4})\/bundle/.exec(url)![1]!;
    if (cell !== 'gctf') return new Response(JSON.stringify({ error: { code: 'unknown_cell', message: 'no' } }), { status: 404 });
    const staleAfter = new Date(Date.now() + 86_400_000).toISOString();
    return new Response(
      JSON.stringify({ contract: 'regional-catalogue/1.0', cell, freshness: [{ provider: 'datathistle', staleAfter, status: 'fresh' }], items: serve(), next: null }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  });
}

async function appWith(mode: 'on' | 'shadow' | null): Promise<TestApp> {
  if (mode) {
    process.env.HOMEWICK_REGIONAL_URL = 'https://regional.example.test';
    process.env.HOMEWICK_REGIONAL_TOKEN = TOKEN;
    process.env.HOMEWICK_REGIONAL = mode;
  }
  const t = await createTestApp();
  delete process.env.HOMEWICK_REGIONAL_URL;
  delete process.env.HOMEWICK_REGIONAL_TOKEN;
  delete process.env.HOMEWICK_REGIONAL;
  await t.api('PATCH', '/api/settings', { latitude: BLACKPOOL.latitude, longitude: BLACKPOOL.longitude, locationName: 'Blackpool' });
  return t;
}

const byTitle = (events: LocalEvent[], title: string) => events.find((e) => e.title === title);

describe('catalogue items as Discover listings', () => {
  it('keeps the venue and town, never treats an area position as the venue, and keeps prices, age and links', () => {
    const e = catalogueEvent(items()[2]!)!;
    expect(e).toMatchObject({ sourceEventId: 'datathistle:3/pl-3', title: 'Comedy Late', venue: 'Central Library', town: 'Blackpool', postcode: 'FY1 1AA', latitude: null, longitude: null });
    expect(e).toMatchObject({ url: 'https://venue.example/3', bookingUrl: 'https://www.datathistle.com/details/3', priceMin: 12.5, priceMax: 12.5, free: false, ageMin: 18, tags: ['theatre'] });
    expect(catalogueEvent({ ...items()[0]!, location: { lat: 53.8, lon: -3.05, accuracy: 'exact', town: 'Blackpool' } })).toMatchObject({ latitude: 53.8, longitude: -3.05 });
  });
  it('drops what is not a usable event: places, no date, no https link', () => {
    expect(catalogueEvent({ ...items()[0]!, type: 'place' })).toBeNull();
    expect(catalogueEvent({ ...items()[0]!, start: undefined })).toBeNull();
    expect(catalogueEvent({ ...items()[0]!, website: 'http://x.example', evidenceUrl: null })).toBeNull();
  });
});

describe('a listing that cannot be used as it stands', () => {
  it('does not stop the others: an end with no day after it is left off, and an unknown category is passed over', async () => {
    const t = await appWith('on');
    const odd = dt('7', 'Open Ended Display', { allDay: true, start: saturday(), end: '9999-12-31', categories: ['constructor'], status: 'constructor' as never });
    stub(() => [odd, ...items()]);
    expect((await t.api('POST', '/api/discover/catalogue/refresh', { force: true })).status).toBe(200);
    const events = (await t.api('GET', '/api/discover/local')).body.events as LocalEvent[];
    expect(byTitle(events, 'Open Ended Display')).toMatchObject({ endDate: saturday(), status: 'scheduled' });
    expect(byTitle(events, 'Lantern Walk')).toBeTruthy();
    vi.unstubAllGlobals();
    await t.close();
  });
});

describe('categories for listings that carry none (the same rules as the catalogue)', () => {
  const cats = (title: string, tags: string[] = []) => categorise({ title, tags, allDay: false, startTime: '10:00' }).categories;
  it.each([
    ['Story time', 'family'],
    ['Baby bounce and rhyme', 'family'],
    ['Toddler Rhyme Time', 'family'],
    ['LEGO Club', 'family'],
    ['Knit and Natter', 'workshops'],
    ['Knit and Natter', 'community'],
    ["Let's play Scrabble", 'community'],
    ['Christmas Quiz', 'community'],
    ['Conversational German', 'workshops'],
    ['Walking group', 'community'],
  ])('%s → %s', (title, cat) => {
    expect(cats(title)).toContain(cat);
  });
  it('a film is cinema only, whatever its title says', () => {
    expect(cats('Frozen sing-along family Christmas', ['cinema'])).toEqual(['cinema']);
    expect(cats('The Nutcracker (Royal Ballet live)', ['film'])).toEqual(['cinema']);
  });
});

describe('Discover on Homewick Cloud with the catalogue switched on', () => {
  let t: TestApp;
  let serve = items;
  beforeAll(async () => {
    t = await appWith('on');
    stub(() => serve());
    const r = await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await t.close();
  });

  it('says it is active, how many listings it added and whose credit to show', async () => {
    const s = (await t.api<CatalogueEventsStatus>('GET', '/api/discover/catalogue')).body;
    expect(s).toMatchObject({ active: true, hasHome: true, locationName: 'Blackpool', events: 6, credits: ['datathistle'] });
    expect(s.lastSuccessAt).not.toBeNull();
  });

  it('lists them in the Events list with the usual details, categories, age and the Data Thistle credit', async () => {
    const list = (await t.api('GET', '/api/discover/local')).body.events as LocalEvent[];
    const film = byTitle(list, 'Frozen (U)')!;
    expect(film.categories).toEqual(['cinema']);
    expect(film).toMatchObject({ venue: 'Odeon Blackpool', town: 'Blackpool', url: 'https://venue.example/1', distanceKm: null, credits: ['datathistle'] });
    expect(film.sources).toEqual([{ sourceId: 'catalogue-datathistle', label: 'Data Thistle', url: 'https://venue.example/1' }]);
    expect(film.endDate).toBe(addDays(saturday(), 4));
    expect(byTitle(list, 'Toddler Rhyme Time')).toMatchObject({ free: true });
    expect(byTitle(list, 'Toddler Rhyme Time')!.categories).toContain('family');
    expect(byTitle(list, 'Knit and Natter')!.categories).toContain('workshops');
    expect(byTitle(list, 'Comedy Late')).toMatchObject({ ageMin: 18, priceMin: 12.5 });
    expect(byTitle(list, 'Lantern Walk')).toMatchObject({ credits: [] });
    expect((await t.api('GET', '/api/discover/local?category=cinema')).body.events.map((e: LocalEvent) => e.title)).toEqual(['Frozen (U)']);
  });

  it('a child is not shown what the listing says is for adults only', async () => {
    const kid = await t.addMember({ name: 'Mia', role: 'child' });
    const res = await t.app.inject({ method: 'GET', url: '/api/discover/local', headers: { cookie: kid.cookie } });
    const titles = (res.json().events as LocalEvent[]).map((e) => e.title);
    expect(titles).toContain('Toddler Rhyme Time');
    expect(titles).not.toContain('Comedy Late');
  });

  it('saving and adding to the calendar work as for any other listing', async () => {
    const id = byTitle((await t.api('GET', '/api/discover/local')).body.events, 'Knit and Natter')!.id;
    expect((await t.api('PUT', `/api/discover/local/${id}/saved`, { on: true })).body).toMatchObject({ saved: true });
    const added = await t.api('POST', `/api/discover/local/${id}/calendar`, {});
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.calendarEventId).toBeTruthy();
  });

  it('never gives Data Thistle listings to Ember or a spoken briefing; the other provider allows it', () => {
    expect(t.app.providers.sourceAllowsAi('catalogue-datathistle')).toBe(false);
    expect(t.app.providers.sourceAllowsSpoken('catalogue-datathistle')).toBe(false);
    expect(t.app.providers.sourceAllowsAi('catalogue-otherprov')).toBe(true);
  });

  it('puts in calendar feeds only listings whose provider allows them to leave the server', async () => {
    const feeds = (await t.api('POST', '/api/discover/feeds/household/rotate', { parentPin: TEST_PIN })).body;
    const path = (feeds.household[0].url as string).replace(/^https?:\/\/[^/]+/, '');
    const ics = (await t.app.inject({ method: 'GET', url: path })).body.replace(/\r\n[ \t]/g, '');
    expect(ics).toContain('SUMMARY:Toddler Rhyme Time');
    expect(ics).not.toContain('Lantern Walk');
  });

  it('keeps nothing past the provider’s cache time: an expired listing leaves Discover at the next check', async () => {
    t.app.db.prepare("UPDATE planner_places SET expires_at = '2000-01-01T00:00:00Z' WHERE id LIKE '%datathistle:5/%'").run();
    await t.api('POST', '/api/discover/catalogue/refresh', {});
    const titles = ((await t.api('GET', '/api/discover/local')).body.events as LocalEvent[]).map((e) => e.title);
    expect(titles).not.toContain("Let's play Scrabble");
    expect(titles).toContain('Knit and Natter');
  });

  it('follows the catalogue: a listing it no longer sends goes after a refresh', async () => {
    serve = () => items().filter((i) => i.name !== 'Toddler Rhyme Time');
    await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
    const titles = ((await t.api('GET', '/api/discover/local')).body.events as LocalEvent[]).map((e) => e.title);
    expect(titles).not.toContain('Toddler Rhyme Time');
    expect(titles).toContain('Frozen (U)');
    serve = items;
  });

  it('only an admin can force a refresh', async () => {
    const sam = await t.addMember({ name: 'Sam' });
    const r = await t.app.inject({ method: 'POST', url: '/api/discover/catalogue/refresh', headers: { cookie: sam.cookie }, payload: { force: true } });
    expect(r.statusCode).toBe(403);
    const ok = await t.app.inject({ method: 'POST', url: '/api/discover/catalogue/refresh', headers: { cookie: sam.cookie }, payload: {} });
    expect(ok.statusCode).toBe(200);
  });

  it('keeps who saved or hid a listing while it is away, for when it comes back', async () => {
    const find = async (title: string, query = '') => byTitle((await t.api('GET', `/api/discover/local${query}`)).body.events, title);
    const kept = () => (t.app.db.prepare('SELECT COUNT(*) AS n FROM discover_kept_marks').get() as { n: number }).n;
    const away = async () => {
      serve = () => items().filter((i) => i.name !== 'Knit and Natter' && i.name !== 'Lantern Walk');
      await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
    };
    const back = async () => {
      serve = items;
      await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
    };
    await back();
    await t.api('PUT', `/api/discover/local/${(await find('Knit and Natter'))!.id}/saved`, { on: true });
    await t.api('PUT', `/api/discover/local/${(await find('Lantern Walk'))!.id}/hidden`, { on: true });
    await away();
    expect(await find('Knit and Natter', '?saved=true')).toBeUndefined();
    await back();
    expect(await find('Knit and Natter', '?saved=true')).toMatchObject({ saved: true });
    expect(await find('Lantern Walk')).toBeUndefined();
    expect(await find('Lantern Walk', '?includeHidden=true')).toMatchObject({ hidden: true });
    expect(kept()).toBe(0);
    // Once the listing's day has passed there is nothing left to remember.
    await away();
    expect(kept()).toBeGreaterThan(0);
    new EventStore(t.app.db).deleteEndedBefore(addDays(saturday(), 10));
    expect(kept()).toBe(0);
    await back();
  });

  it('a location name with no coordinates is said plainly, and nothing is listed', async () => {
    await t.api('PATCH', '/api/settings', { latitude: null, longitude: null, locationName: 'Blackpool' });
    await t.api('POST', '/api/discover/catalogue/refresh', {});
    const s = (await t.api<CatalogueEventsStatus>('GET', '/api/discover/catalogue')).body;
    expect(s).toMatchObject({ active: true, hasHome: false, locationName: 'Blackpool', events: 0 });
  });
});

describe('shadow mode and self-hosted servers', () => {
  afterAll(() => vi.unstubAllGlobals());

  it('shadow mode fetches but never shows', async () => {
    const t = await appWith('shadow');
    stub(items);
    try {
      await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
      expect((t.app.db.prepare('SELECT COUNT(*) AS n FROM planner_places').get() as { n: number }).n).toBeGreaterThan(0);
      expect((await t.api('GET', '/api/discover/catalogue')).body).toMatchObject({ active: false, events: 0 });
      expect((await t.api('GET', '/api/discover/local')).body.events).toEqual([]);
    } finally {
      await t.close();
    }
  });

  it('a self-hosted server has no catalogue and asks nothing of it', async () => {
    const t = await appWith(null);
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      calls.push(String(input));
      return new Response('{}', { status: 404 });
    });
    try {
      expect((await t.api('POST', '/api/discover/catalogue/refresh', {})).body).toMatchObject({ active: false, events: 0 });
      expect(calls.filter((c) => c.includes('/v1/regions/'))).toEqual([]);
    } finally {
      await t.close();
    }
  });
});

describe('category choices saved before 0.9.2', () => {
  it('count the new Cinema and Workshops categories as chosen until saved again', async () => {
    const t = await appWith(null);
    try {
      t.app.db.prepare("INSERT OR REPLACE INTO discover_prefs (scope, value) VALUES ('household', ?)").run(JSON.stringify({ categories: ['music', 'community'] }));
      expect((await t.api('GET', '/api/discover/prefs')).body.categories).toEqual(['music', 'community', 'cinema', 'workshops']);
      await t.api('PUT', '/api/discover/prefs', { categories: ['music'] });
      expect((await t.api('GET', '/api/discover/prefs')).body.categories).toEqual(['music']);
      t.app.db.prepare("INSERT OR REPLACE INTO discover_prefs (scope, value) VALUES ('member:' || ?, ?)").run(t.admin.id, JSON.stringify({ categories: ['family'] }));
      expect((await t.api('GET', '/api/discover/prefs/me')).body.categories).toEqual(['family', 'cinema', 'workshops']);
    } finally {
      await t.close();
    }
  });
});
