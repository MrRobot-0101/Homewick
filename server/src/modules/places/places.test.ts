import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setOutboundTransport, type Transport } from '../../core/outbound.js';
import { providerDefinition } from '../../core/providers/registry.js';
import { evaluate, type ProviderInputs } from '../../core/providers/service.js';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { mapsProxy, operatorTiles } from './config.js';
import { demoTile } from './demo.js';
import { LruCache, placeKind, mapPlace, RequestQueue, QueueFullError } from './nominatim.js';
import { countryCode, TILE_WAITING_EACH } from './index.js';

// The sandbox has no resolver: every test host answers with an ordinary public address.
vi.mock('node:dns/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  return { ...original, lookup, default: { ...original, lookup } };
});

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const row = (over: Record<string, unknown> = {}) => ({
  osm_type: 'way',
  osm_id: 24365411,
  lat: '51.1998',
  lon: '-2.2645',
  category: 'leisure',
  type: 'resort',
  name: 'Center Parcs',
  display_name: 'Center Parcs Longleat Forest, Warminster, BA12 7PU, United Kingdom',
  namedetails: { name: 'Center Parcs Longleat Forest' },
  ...over,
});
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

let t: TestApp;
let sent: ReturnType<typeof vi.fn>;
const setTransport = (fn: Transport) => {
  sent = vi.fn(fn);
  setOutboundTransport(sent as unknown as Transport);
};
const urls = () => sent.mock.calls.map((c) => c[0] as URL);

afterEach(async () => {
  setOutboundTransport(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await t?.close();
});

describe('maps settings', () => {
  it('accepts only an exact http://host:port proxy', () => {
    expect(mapsProxy('http://10.0.0.1:3128')).toBe('http://10.0.0.1:3128');
    expect(mapsProxy(' http://gateway:8080/ ')).toBe('http://gateway:8080');
    for (const bad of ['', undefined, 'https://p:1', 'http://p', 'http://u:p@h:1', 'http://h:1/path', 'h:1', 'http://h:1?x=1', 'socks5://h:1']) expect(mapsProxy(bad)).toBeNull();
  });
  it('reads the operator tile service', () => {
    const ok = operatorTiles({ HOMEWICK_MAP_TILE_URL: 'https://tiles.example/{z}/{x}/{y}.png?k=1', HOMEWICK_MAP_TILE_ATTRIBUTION: '© Example|https://example.org/c', HOMEWICK_MAP_MAX_ZOOM: '17' });
    expect(ok).toMatchObject({ host: 'tiles.example', attribution: { text: '© Example', url: 'https://example.org/c' }, maxZoom: 17 });
    expect(operatorTiles({ HOMEWICK_MAP_TILE_URL: 'https://tiles.example/{z}/{x}/{y}.png' })).toMatchObject({ attribution: { text: 'Map data', url: 'https://tiles.example' }, maxZoom: 19 });
    for (const bad of ['http://tiles.example/{z}/{x}/{y}.png', 'https://tiles.example/{z}/{x}.png', 'not a url {z}{x}{y}', '']) expect(operatorTiles({ HOMEWICK_MAP_TILE_URL: bad })).toBeNull();
  });
  it('uses gb for the UK or an unknown country', () => {
    expect([countryCode('GB'), countryCode('UK'), countryCode(''), countryCode(undefined), countryCode('FR'), countryCode('x1')]).toEqual(['gb', 'gb', 'gb', 'gb', 'fr', 'gb']);
  });
});

describe('result mapping', () => {
  it('maps a Nominatim row', () => {
    expect(mapPlace(row())).toEqual({ name: 'Center Parcs Longleat Forest', address: 'Center Parcs Longleat Forest, Warminster, BA12 7PU, United Kingdom', lat: 51.1998, lon: -2.2645, osmRef: 'way/24365411', kind: 'Holiday park' });
  });
  it('falls back to the first part of the address, and drops rows with no position', () => {
    expect(mapPlace(row({ namedetails: undefined, name: '' }))?.name).toBe('Center Parcs Longleat Forest');
    expect(mapPlace(row({ lat: 'x' }))).toBeNull();
    expect(mapPlace(row({ lat: '95' }))).toBeNull();
  });
  it('words the kind', () => {
    expect(placeKind('tourism', 'holiday_park')).toBe('Holiday park');
    expect(placeKind('railway', 'station')).toBe('Train station');
    expect(placeKind('place', 'house')).toBe('House');
    expect(placeKind('building', 'detached')).toBe('House');
    expect(placeKind('amenity', 'fast_food')).toBe('Fast food');
    expect(placeKind('boundary', '')).toBe('');
  });
});

describe('the one-a-second queue', () => {
  it('starts requests a second apart and refuses when too many wait', async () => {
    vi.useFakeTimers();
    const q = new RequestQueue(1_000, 3);
    const starts: number[] = [];
    const job = () => q.run(async () => void starts.push(Date.now()));
    const done = [job(), job(), job()];
    await expect(job()).rejects.toBeInstanceOf(QueueFullError);
    await vi.advanceTimersByTimeAsync(5_000);
    await Promise.all(done);
    expect(starts.length).toBe(3);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(1_000);
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(1_000);
  });
});

describe('one person and the line', () => {
  it('leaves room for others: one person has only a few waiting', async () => {
    vi.useFakeTimers();
    const q = new RequestQueue(1_000, 10, 3);
    const jo = [0, 1, 2].map(() => q.run(async () => 'jo', 'jo'));
    await expect(q.run(async () => 'jo', 'jo')).rejects.toBeInstanceOf(QueueFullError);
    const sam = q.run(async () => 'sam', 'sam');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await Promise.all([...jo, sam])).toEqual(['jo', 'jo', 'jo', 'sam']);
    const again = q.run(async () => 'jo', 'jo');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await again).toBe('jo');
  });
});

describe('the tile cache', () => {
  it('drops the oldest once what it holds is over its size', () => {
    const cache = new LruCache<Buffer>(100, 60_000, 30, (v) => v.length);
    for (const k of ['a', 'b', 'c']) cache.set(k, Buffer.alloc(10));
    cache.set('a', Buffer.alloc(10));
    cache.set('d', Buffer.alloc(10));
    expect(['a', 'b', 'c', 'd'].map((k) => cache.get(k) !== undefined)).toEqual([true, false, true, true]);
    cache.set('e', Buffer.alloc(40));
    expect(cache.size).toBe(0);
  });
});

describe('place search', () => {
  beforeEach(async () => {
    t = await createTestApp();
    setTransport(async () => json([row(), row({ osm_id: 1, namedetails: { name: 'Second' }, category: 'railway', type: 'station' })]));
  });

  it('validates the query', async () => {
    expect((await t.api('GET', '/api/places/search')).status).toBe(400);
    expect((await t.api('GET', '/api/places/search?q=ab')).status).toBe(400);
    expect((await t.api('GET', `/api/places/search?q=${'a'.repeat(201)}`)).status).toBe(400);
    expect((await t.api('GET', '/api/places/search?q=%20%20ab%20%20')).status).toBe(400);
    expect(sent).not.toHaveBeenCalled();
  });

  it('asks Nominatim with the household country and returns mapped results', async () => {
    const res = await t.api('GET', '/api/places/search?q=Center%20Parcs%20Longleat');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0]).toMatchObject({ name: 'Center Parcs Longleat Forest', osmRef: 'way/24365411', kind: 'Holiday park' });
    const u = urls()[0];
    expect(u.origin + u.pathname).toBe('https://nominatim.openstreetmap.org/search');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ q: 'Center Parcs Longleat', format: 'jsonv2', addressdetails: '1', namedetails: '1', limit: '8', 'accept-language': 'en-GB', countrycodes: 'gb' });
    expect((sent.mock.calls[0][1] as { headers: Record<string, string> }).headers['user-agent']).toMatch(/^Homewick\//);
    expect(u.searchParams.get('lat')).toBeNull();
  });

  it('uses the household country, and anywhere=1 drops the filter', async () => {
    await t.api('PATCH', '/api/settings', { country: 'FR' });
    await t.api('GET', '/api/places/search?q=Paris%20Disney');
    expect(urls()[0].searchParams.get('countrycodes')).toBe('fr');
    await t.api('GET', '/api/places/search?q=Paris%20Disney&anywhere=1');
    expect(urls()[1].searchParams.has('countrycodes')).toBe(false);
  });

  it('caches answers (case and spacing aside) and does not ask again', async () => {
    await t.api('GET', '/api/places/search?q=Longleat%20Forest');
    const again = await t.api('GET', '/api/places/search?q=%20longleat%20%20FOREST');
    expect(again.status).toBe(200);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('limits a client to 20 uncached searches a minute', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const search = async (q: string) => {
      const p = t.api('GET', `/api/places/search?q=${q}`);
      for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(1_000);
      return p;
    };
    for (let i = 0; i < 20; i++) expect((await search(`place%20number%20${i}`)).status).toBe(200);
    expect((await search('one%20more%20place')).status).toBe(429);
    // A cached answer is still given.
    expect((await search('place%20number%200')).status).toBe(200);
  }, 30_000);

  it('answers 429 when the queue is full', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    setTransport(async () => {
      await gate;
      return json([]);
    });
    // Several people at once: each may only have a few waiting.
    const people = [t.cookie];
    for (const name of ['Sam', 'Jo', 'Kim', 'Lee']) people.push((await t.addMember({ name, role: 'adult' })).cookie);
    const calls = Array.from({ length: 15 }, (_, i) =>
      t.app.inject({ method: 'GET', url: `/api/places/search?q=slow%20query%20${i}`, headers: { cookie: people[i % 5]! } }).then((r) => ({ status: r.statusCode, body: r.json() })),
    );
    await vi.advanceTimersByTimeAsync(500);
    release();
    for (let i = 0; i < 16; i++) await vi.advanceTimersByTimeAsync(1_000);
    const all = await Promise.all(calls);
    const busy = all.filter((r) => r.status === 429);
    expect(busy.length).toBeGreaterThan(0);
    expect(busy[0].body.message).toBe('Place search is busy, try again in a moment');
    expect(all.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(10);
  }, 30_000);

  it('answers 502 and reports health when Nominatim fails', async () => {
    setTransport(async () => new Response('no', { status: 500 }));
    const res = await t.api('GET', '/api/places/search?q=Center%20Parcs');
    expect(res.status).toBe(502);
    const health = await t.api('GET', '/api/admin/integrations');
    expect(JSON.stringify(health.body)).toContain('"name":"places","label":"Address search (OpenStreetMap)"');
  });

  it('answers 503 provider-off when an admin switches it off', async () => {
    await t.api('PATCH', '/api/admin/providers/osm-nominatim', { enabled: false });
    const res = await t.api('GET', '/api/places/search?q=Center%20Parcs');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'provider-off' });
    expect((await t.api('GET', '/api/places/reverse?lat=51&lon=-2')).status).toBe(503);
    expect(sent).not.toHaveBeenCalled();
    await t.api('PATCH', '/api/admin/providers/osm-tiles', { enabled: false });
    expect((await t.api('GET', '/api/map/status')).body).toMatchObject({ search: false, tiles: false, attribution: [] });
  });

  it('refuses wall displays', async () => {
    const display = await t.pairDisplay();
    for (const url of ['/api/places/search?q=Center%20Parcs', '/api/places/reverse?lat=51&lon=-2', '/api/map/status', '/api/map/tiles/1/0/0.png']) {
      const res = await t.app.inject({ method: 'GET', url, headers: { cookie: display.cookie } });
      expect(res.statusCode, url).toBe(403);
    }
    expect(sent).not.toHaveBeenCalled();
  });
});

describe('reverse look-up', () => {
  beforeEach(async () => {
    t = await createTestApp();
    setTransport(async () => json(row()));
  });
  it('validates the position', async () => {
    for (const q of ['', '?lat=91&lon=0', '?lat=0&lon=181', '?lat=x&lon=1', '?lat=1']) expect((await t.api('GET', `/api/places/reverse${q}`)).status, q).toBe(400);
  });
  it('asks at zoom 18, caches and returns null when nothing is there', async () => {
    const res = await t.api('GET', '/api/places/reverse?lat=51.1998&lon=-2.2645');
    expect(res.body).toMatchObject({ name: 'Center Parcs Longleat Forest', osmRef: 'way/24365411' });
    expect(urls()[0].pathname).toBe('/reverse');
    expect(urls()[0].searchParams.get('zoom')).toBe('18');
    await t.api('GET', '/api/places/reverse?lat=51.1998&lon=-2.2645');
    expect(sent).toHaveBeenCalledTimes(1);
    setTransport(async () => json({ error: 'Unable to geocode' }));
    expect((await t.api('GET', '/api/places/reverse?lat=10&lon=10')).body).toBeNull();
  });
});

describe('map status and tiles', () => {
  const adminOn = (id: string) => t.api('PATCH', `/api/admin/providers/${id}`, { enabled: true });

  it('is on by default with the OpenStreetMap credit, and off once an admin switches the tiles off', async () => {
    t = await createTestApp();
    setTransport(async () => new Response(PNG));
    expect((await t.api('GET', '/api/map/status')).body).toEqual({ search: true, tiles: true, attribution: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }], maxZoom: 19 });
    expect((await t.api('PATCH', '/api/admin/providers/osm-tiles', { enabled: false })).status).toBe(200);
    expect((await t.api('GET', '/api/map/status')).body).toMatchObject({ tiles: false });
    const res = await t.api('GET', '/api/map/tiles/1/0/0.png');
    expect(res.status).toBe(404);
    expect(sent).not.toHaveBeenCalled();
  });

  it('serves, validates and caches OpenStreetMap tiles once switched on', async () => {
    t = await createTestApp();
    expect((await adminOn('osm-tiles')).status).toBe(200);
    setTransport(async () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png', 'cache-control': 'max-age=3600' } }));
    expect((await t.api('GET', '/api/map/status')).body).toMatchObject({ tiles: true, maxZoom: 19 });
    const res = await t.app.inject({ method: 'GET', url: '/api/map/tiles/5/10/12.png', headers: { cookie: t.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe('private, max-age=604800');
    expect(res.rawPayload.equals(PNG)).toBe(true);
    expect(urls()[0].href).toBe('https://tile.openstreetmap.org/5/10/12.png');
    expect((sent.mock.calls[0][1] as { headers: Record<string, string> }).headers['user-agent']).toMatch(/^Homewick\//);
    await t.app.inject({ method: 'GET', url: '/api/map/tiles/5/10/12.png', headers: { cookie: t.cookie } });
    expect(sent).toHaveBeenCalledTimes(1);
    for (const bad of ['20/0/0', '2/4/0', '2/0/4', '-1/0/0', '1/a/0', '1.5/0/0']) expect((await t.api('GET', `/api/map/tiles/${bad}.png`)).status, bad).toBe(400);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('keeps a tile for 7 days even when upstream says less, and re-fetches after', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    t = await createTestApp();
    await adminOn('osm-tiles');
    setTransport(async () => new Response(PNG, { headers: { 'content-type': 'image/png', 'cache-control': 'max-age=60' } }));
    const get = () => t.app.inject({ method: 'GET', url: '/api/map/tiles/3/1/1.png', headers: { cookie: t.cookie } });
    await get();
    vi.setSystemTime(Date.now() + 6 * 86_400_000);
    await get();
    expect(sent).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    await get();
    expect(sent).toHaveBeenCalledTimes(2);
  });

  it('uses at most two upstream tile fetches at once', async () => {
    t = await createTestApp();
    await adminOn('osm-tiles');
    let active = 0;
    let peak = 0;
    setTransport(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 20));
      active--;
      return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    });
    const res = await Promise.all(Array.from({ length: 8 }, (_, i) => t.app.inject({ method: 'GET', url: `/api/map/tiles/4/${i}/0.png`, headers: { cookie: t.cookie } })));
    expect(res.every((r) => r.statusCode === 200)).toBe(true);
    expect(peak).toBe(2);
  });

  it('stops reading a tile as soon as it is too big', async () => {
    t = await createTestApp();
    await adminOn('osm-tiles');
    let sentChunks = 0;
    let cancelled = false;
    setTransport(async () => {
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (sentChunks === 200) return c.close();
          sentChunks++;
          c.enqueue(new Uint8Array(100_000));
        },
        cancel: () => void (cancelled = true),
      });
      return new Response(body, { headers: { 'content-type': 'image/png' } });
    });
    expect((await t.api('GET', '/api/map/tiles/2/1/1.png')).status).toBe(502);
    expect(cancelled).toBe(true);
    expect(sentChunks).toBeLessThan(20);
  });

  it('lets people take turns, and keeps only so many tiles waiting for one person', async () => {
    t = await createTestApp();
    await adminOn('osm-tiles');
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const order: string[] = [];
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => (open = r));
    setTransport(async (url) => {
      order.push(url.pathname);
      await gate;
      return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    });
    const tile = (z: number, x: number, cookie: string) => t.app.inject({ method: 'GET', url: `/api/map/tiles/${z}/${x}/0.png`, headers: { cookie } }).then((r) => r.statusCode);
    const many = Array.from({ length: 2 + TILE_WAITING_EACH + 5 }, (_, i) => tile(8, i, t.cookie));
    await new Promise((r) => setTimeout(r, 300));
    const theirs = tile(9, 0, sam.cookie);
    await new Promise((r) => setTimeout(r, 100));
    open();
    expect(await theirs).toBe(200);
    const all = await Promise.all(many);
    expect(all.filter((s) => s === 429)).toHaveLength(5);
    expect(all.filter((s) => s === 200)).toHaveLength(2 + TILE_WAITING_EACH);
    // The other person's tile is next but one at worst, not behind the whole backlog.
    expect(order.indexOf('/9/0/0.png')).toBeLessThan(5);
  }, 30_000);

  it('answers 502 when the tile service fails', async () => {
    t = await createTestApp();
    await adminOn('osm-tiles');
    setTransport(async () => new Response('x', { status: 503 }));
    expect((await t.api('GET', '/api/map/tiles/2/1/1.png')).status).toBe(502);
  });

  it('uses the operator tile service on any server, with its credit and zoom', async () => {
    vi.stubEnv('HOMEWICK_MAP_TILE_URL', 'https://tiles.example/{z}/{x}/{y}.png?key=abc');
    vi.stubEnv('HOMEWICK_MAP_TILE_ATTRIBUTION', '© Example Maps|https://example.org/credits');
    vi.stubEnv('HOMEWICK_MAP_MAX_ZOOM', '16');
    t = await createTestApp();
    setTransport(async () => new Response(PNG, { headers: { 'content-type': 'image/png' } }));
    expect((await t.api('GET', '/api/map/status')).body).toEqual({
      search: true,
      tiles: true,
      attribution: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }, { text: '© Example Maps', url: 'https://example.org/credits' }],
      maxZoom: 16,
    });
    expect((await t.api('GET', '/api/map/tiles/3/2/1.png')).status).toBe(200);
    expect(urls()[0].href).toBe('https://tiles.example/3/2/1.png?key=abc');
    expect((await t.api('GET', '/api/map/tiles/17/0/0.png')).status).toBe(400);
  });

  it('limits a client to 600 tiles a minute', async () => {
    t = await createTestApp();
    await adminOn('osm-tiles');
    setTransport(async () => new Response(PNG, { headers: { 'content-type': 'image/png' } }));
    let last = 200;
    for (let i = 0; i < 601; i++) last = (await t.app.inject({ method: 'GET', url: '/api/map/tiles/1/0/0.png', headers: { cookie: t.cookie } })).statusCode;
    expect(last).toBe(429);
  }, 30_000);

  it('passes the maps proxy to the outbound request', async () => {
    vi.stubEnv('HOMEWICK_MAPS_PROXY', 'http://10.0.0.1:3128');
    t = await createTestApp();
    setTransport(async () => json([]));
    await t.api('GET', '/api/places/search?q=Center%20Parcs');
    expect((sent.mock.calls[0][1] as { proxy?: string }).proxy).toBe('http://10.0.0.1:3128');
    vi.stubEnv('HOMEWICK_MAPS_PROXY', 'https://nope');
    await t.api('GET', '/api/places/search?q=Another%20place');
    expect((sent.mock.calls[1][1] as { proxy?: string }).proxy).toBeUndefined();
  });
});

describe('providers', () => {
  const providers = { commercial: false, contact: 'x', approvals: {}, openMeteoApiKey: '', awinApiKey: '', awinFeedIds: [], skiddleFeedUrls: [] };
  const inputs = (o: { cloud?: boolean; commercial?: boolean; on?: boolean }): ProviderInputs => ({
    config: { providers: { ...providers, commercial: o.commercial ?? false }, cloud: o.cloud ? { installationId: 'x', licenceFile: '', statusFile: '' } : null } as unknown as ProviderInputs['config'],
    controls: new Map(o.on === undefined ? [] : [['osm-tiles', o.on]]),
    hasNeed: () => true,
  });
  const tilesDef = providerDefinition('osm-tiles');

  it('runs the tiles by default everywhere, with the credit, and an admin can switch them off', () => {
    expect(evaluate(tilesDef, inputs({})).state).toBe('active');
    expect(evaluate(tilesDef, inputs({ commercial: true })).state).toBe('active');
    expect(evaluate(tilesDef, inputs({ cloud: true })).state).toBe('active');
    expect(tilesDef.attribution).toMatchObject({ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' });
    expect(tilesDef.permissions).toMatchObject({ cache: true, commercial: true, cloud: true });
  });
  it('runs place search by default, on Cloud too', () => {
    const def = providerDefinition('osm-nominatim');
    expect(evaluate(def, inputs({})).state).toBe('active');
    expect(evaluate(def, inputs({ cloud: true })).state).toBe('active');
    expect(def.permissions).toMatchObject({ cache: true, cacheMaxMinutes: 1440, commercial: true });
  });
});
