/**
 * The sources scheduler: who is due, the six-hour interval, back-off after failures, HTTP 429, the daily
 * quota, keys, interrupted runs, the admin routes (admins only, keys never returned) and call counting.
 * The adapters here are test doubles that return made-up events.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../../test/helpers.js';
import { noInternet } from '../../../test/scenario-kit.js';
import { HttpStatusError } from '../safeFetch.js';
import { createSourceRunner, TICK_MINUTES } from './runner.js';
import { SYNTHETIC_EVENTS } from './synthetic-events.js';
import { SourceError, type SourceAdapter, type SourceContext, type SourcedEvent } from './types.js';

const REAL = SYNTHETIC_EVENTS;

const MIN = 60_000;
const START = new Date('2026-12-07T10:00:00Z');

function double(over: Partial<SourceAdapter<SourcedEvent>> & { behave?: (ctx: SourceContext) => Promise<unknown> }): SourceAdapter<SourcedEvent> & { calls: number } {
  const a = {
    id: 'test-source',
    label: 'Test source',
    kind: 'events' as const,
    method: 'api' as const,
    homepage: 'https://example.org/',
    terms: 'test',
    minIntervalMinutes: 360,
    enabledByDefault: true,
    verified: false,
    calls: 0,
    async fetch(ctx: SourceContext) {
      a.calls += 1;
      await ctx.fetch('https://example.org/events');
      if (over.behave) await over.behave(ctx);
      return { items: REAL.slice(0, 10), complete: true };
    },
    ...over,
  };
  return a;
}

describe('sources runner', () => {
  let t: TestApp;
  beforeEach(async () => {
    noInternet();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    t = await createTestApp();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await t.close();
  });

  const make = (adapters: SourceAdapter[]) => {
    const request = vi.fn(async () => ({ status: 200 as const, text: '[]', finalUrl: 'https://example.org/events', contentType: 'application/json', etag: null, lastModified: null }));
    const runner = createSourceRunner(t.app, { adapters: () => adapters, homeContext: () => ({ home: { latitude: 52.2, longitude: -1.2, label: 'Larkmoor' }, radiusKm: 40, areas: [] }), request, sleep: async () => undefined });
    const ingested: number[] = [];
    runner.setIngest('events', (items) => {
      ingested.push(items.length);
      return { found: items.length, added: items.length, updated: 0, unchanged: 0, cancelled: 0, duplicatesRemoved: 0 };
    });
    return { runner, request, ingested };
  };

  it('takes away what a removed address brought: when the lines are saved and at each run', async () => {
    const source = double({ configSpec: { label: 'Feeds', help: 'x', urls: true }, stillListed: (config) => (id) => config.includes(id) });
    const { runner } = make([source]);
    const removed: string[][] = [];
    runner.setRemover('events', (sourceId, keep) => removed.push([sourceId, ...['a', 'b'].filter((id) => !keep(id))]));
    runner.setConfig('test-source', ['a']);
    expect(removed).toEqual([['test-source', 'b']]);
    removed.length = 0;
    await runner.tick();
    expect(removed.length).toBeGreaterThan(0);
    expect(removed.every((r) => r.join() === 'test-source,b')).toBe(true);
  });

  it('runs a new source at once, then not again until six hours have passed', async () => {
    const a = double({});
    const { runner, ingested } = make([a]);
    expect((await runner.tick())[0]).toMatchObject({ sourceId: 'test-source', ok: true });
    expect(ingested).toEqual([10]);
    vi.setSystemTime(new Date(START.getTime() + 5 * 60 * MIN));
    expect(await runner.tick()).toHaveLength(0);
    vi.setSystemTime(new Date(START.getTime() + 6 * 60 * MIN + 1000));
    expect(await runner.tick()).toHaveLength(1);
    expect(a.calls).toBe(2);
    const row = runner.state.get('test-source');
    expect(row.callsTotal).toBe(2);
    expect(runner.state.runs('test-source')).toHaveLength(2);
  });

  it('backs off after failures: 15, 30, 60 minutes… never longer than the interval', async () => {
    const a = double({
      behave: async () => {
        throw new Error('boom');
      },
    });
    const { runner } = make([a]);
    await runner.tick();
    let row = runner.state.get('test-source');
    expect(row.consecutiveFailures).toBe(1);
    expect(new Date(row.backoffUntil!).getTime() - START.getTime()).toBe(15 * MIN);
    vi.setSystemTime(new Date(START.getTime() + 10 * MIN));
    expect(await runner.tick()).toHaveLength(0);
    vi.setSystemTime(new Date(START.getTime() + 16 * MIN));
    await runner.tick();
    row = runner.state.get('test-source');
    expect(row.consecutiveFailures).toBe(2);
    expect(new Date(row.backoffUntil!).getTime() - (START.getTime() + 16 * MIN)).toBe(30 * MIN);
    expect(row.lastError).toBe('boom');
  });

  it('a 429 waits as long as the source asks (or six hours)', async () => {
    const a = double({
      behave: async () => {
        throw new HttpStatusError(429, '7200');
      },
    });
    const { runner } = make([a]);
    await runner.tick();
    const row = runner.state.get('test-source');
    expect(new Date(row.backoffUntil!).getTime() - START.getTime()).toBe(120 * MIN);
    expect(row.lastError).toMatch(/slow down/);
  });

  it('a source’s own "try again later" is respected', async () => {
    const a = double({
      behave: async () => {
        throw new SourceError('listing empty', 60);
      },
    });
    const { runner } = make([a]);
    await runner.tick();
    expect(new Date(runner.state.get('test-source').backoffUntil!).getTime() - START.getTime()).toBe(60 * MIN);
  });

  it('stops at 90% of a daily quota', async () => {
    const a = double({ dailyCallLimit: 10, minIntervalMinutes: 0 });
    const { runner } = make([a]);
    runner.state.addCalls('test-source', '2026-12-07', 9);
    expect((await runner.syncNow('test-source'))[0]).toMatchObject({ ok: false, skipped: 'quota' });
    expect(a.calls).toBe(0);
  });

  it('a source that needs a key does not run without one, and says why when asked to', async () => {
    const a = double({ needsKey: { setting: 'testSourceKey', label: 'a Test key', help: 'Get one.' } });
    const { runner } = make([a]);
    expect(await runner.tick()).toEqual([]);
    expect((await runner.syncNow('test-source'))[0]).toMatchObject({ skipped: 'no-key' });
    expect(a.calls).toBe(0);
    runner.setKey('test-source', 'secret-key-1234567890');
    expect(runner.status(a).keyMask).not.toContain('secret');
    expect((await runner.syncNow('test-source'))[0].ok).toBe(true);
  });

  it('"Sync now" keeps the interval and back-off of a source on the operator’s account', async () => {
    let status = 0;
    const a = double({
      operator: () => ({ lines: ['feed'] }),
      behave: async () => {
        if (status) throw new HttpStatusError(status, '7200');
      },
    });
    const { runner } = make([a]);
    const sync = async (minutes: number) => {
      vi.setSystemTime(new Date(START.getTime() + minutes * MIN));
      return (await runner.syncNow('test-source'))[0]!;
    };
    expect((await sync(0)).ok).toBe(true);
    expect((await sync(60)).skipped).toBe('too-soon');
    status = 429;
    expect((await sync(361)).ok).toBe(false);
    expect((await sync(400)).skipped).toBe('too-soon');
    status = 0;
    expect((await sync(482)).ok).toBe(true);
  });

  it('waits a day at most however long the answer asks, and a fault in one source does not stop the next', async () => {
    const slow = double({
      behave: async () => {
        throw new HttpStatusError(429, '1e300');
      },
    });
    const later = double({ id: 'later-source', label: 'Later source' });
    const { runner } = make([slow, later]);
    expect((await runner.tick()).map((o) => o.ok)).toEqual([false, true]);
    expect(new Date(runner.state.get('test-source').backoffUntil!).getTime() - START.getTime()).toBe(24 * 60 * MIN);

    const broken = double({ id: 'broken-source', minIntervalMinutes: 0 });
    Object.defineProperty(broken, 'configSpec', {
      get: () => {
        throw new Error('broken');
      },
    });
    const after = double({ id: 'after-source' });
    const second = make([broken, after]).runner;
    expect((await second.syncNow()).map((o) => o.ok)).toEqual([false, true]);
  });

  it('manual sync is allowed every five minutes at most', async () => {
    const a = double({});
    const { runner } = make([a]);
    await runner.syncNow('test-source');
    vi.setSystemTime(new Date(START.getTime() + 2 * MIN));
    expect((await runner.syncNow('test-source'))[0].skipped).toBe('too-soon');
    vi.setSystemTime(new Date(START.getTime() + 6 * MIN));
    expect((await runner.syncNow('test-source'))[0].ok).toBe(true);
  });

  it('a run cut short by a restart is retried after one tick, not six hours', async () => {
    const a = double({});
    const { runner } = make([a]);
    runner.state.recordAttempt('test-source', START.toISOString());
    vi.setSystemTime(new Date(START.getTime() + (TICK_MINUTES - 1) * MIN));
    expect(await runner.tick()).toHaveLength(0);
    vi.setSystemTime(new Date(START.getTime() + (TICK_MINUTES + 1) * MIN));
    expect((await runner.tick())[0].ok).toBe(true);
  });

  it('waits for an ingest that takes its time, and never runs a source twice at once', async () => {
    const a = double({});
    const { runner } = make([a]);
    let inside = 0;
    let most = 0;
    let fail = false;
    runner.setIngest('events', async (items) => {
      most = Math.max(most, ++inside);
      for (let i = 0; i < 3; i++) await new Promise<void>((r) => setImmediate(r));
      inside -= 1;
      if (fail) throw new Error('could not be stored');
      return { found: items.length, added: items.length, updated: 0, unchanged: 0, cancelled: 0, duplicatesRemoved: 0 };
    });
    const [first, second] = await Promise.all([runner.syncNow('test-source'), runner.syncNow('test-source')]);
    expect(first[0]).toMatchObject({ ok: true, result: { added: 10 } });
    expect(second[0]!.skipped).toBe('too-soon');
    expect(most).toBe(1);

    fail = true;
    vi.setSystemTime(new Date(START.getTime() + 6 * MIN));
    expect((await runner.syncNow('test-source'))[0]).toMatchObject({ ok: false, error: 'could not be stored' });
    expect(runner.isRunning('test-source')).toBe(false);
  });

  it('switched off: never runs', async () => {
    const a = double({});
    const { runner } = make([a]);
    runner.setEnabled('test-source', false);
    expect(await runner.tick()).toHaveLength(0);
    expect(a.calls).toBe(0);
  });
});

describe('admin source routes', () => {
  let t: TestApp;
  beforeEach(async () => {
    noInternet();
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  it('lists every source with health, verification and usage; AI calls are 0', async () => {
    const res = await t.api('GET', '/api/discover/admin/sources');
    expect(res.status).toBe(200);
    expect(res.body.aiCalls).toBe(0);
    expect(res.body.syncIntervalMinutes).toBe(360);
    const ids = res.body.sources.map((s: { id: string }) => s.id);
    expect(ids).toEqual(['ticketmaster', 'skiddle-feed', 'icsfeeds', 'awin', 'osm-places']);
    // Withdrawn: the Skiddle Events API and the Wowcher website reader are gone from the list.
    expect(ids).not.toContain('skiddle');
    expect(ids).not.toContain('wowcher');
    // Licensed feeds stay off until the operator records the agreement; the admin page says why.
    const skiddle = res.body.sources.find((s: { id: string }) => s.id === 'skiddle-feed');
    expect(skiddle).toMatchObject({ licensed: false, enabled: false, ready: false, providerId: 'skiddle-affiliate', status: 'off' });
    expect(skiddle.message).toMatch(/agreement/);
    expect(res.body.sources.find((s: { id: string }) => s.id === 'awin')).toMatchObject({ licensed: false, enabled: false });
    expect(res.body.sources.find((s: { id: string }) => s.id === 'icsfeeds')).toMatchObject({ licensed: true });
  });

  it('an admin cannot switch on a source whose provider is not licensed here', async () => {
    const res = await t.api('PATCH', '/api/discover/admin/sources/awin', { enabled: true });
    expect(res.status).toBe(409);
    expect((await t.api('POST', '/api/discover/admin/sources/awin/sync')).body).toMatchObject({ licensed: false, apiCallsToday: 0 });
  });

  it('keys live in Settings or on the server; config lines must be public web addresses', async () => {
    expect((await t.api('PATCH', '/api/discover/admin/sources/ticketmaster', { key: 'abcdefghijklmnop1234' })).status).toBe(400);
    expect((await t.api('PATCH', '/api/discover/admin/sources/awin', { key: 'abcdefghijklmnop1234' })).status).toBe(400);

    expect((await t.api('PATCH', '/api/discover/admin/sources/icsfeeds', { config: ['http://127.0.0.1/x.ics'] })).status).toBe(400);
    const ok = await t.api('PATCH', '/api/discover/admin/sources/icsfeeds', { config: ['https://example.org/events.ics'] });
    expect(ok.body.config).toEqual(['https://example.org/events.ics']);
    const subscribed = await t.api('PATCH', '/api/discover/admin/sources/icsfeeds', { config: ['webcal://example.org/events.ics', 'https://example.org/events.ics', 'WEBCALS://example.org/other.ics'] });
    expect(subscribed.body.config).toEqual(['https://example.org/events.ics', 'https://example.org/other.ics']);
  });

  it('only admins', async () => {
    const sam = await t.addMember({ name: 'Sam' });
    for (const [method, url] of [
      ['GET', '/api/discover/admin/sources'],
      ['PATCH', '/api/discover/admin/sources/skiddle-feed'],
      ['POST', '/api/discover/admin/sources/skiddle-feed/sync'],
      ['POST', '/api/discover/admin/sync'],
    ] as const) {
      const r = await t.app.inject({ method, url, headers: { cookie: sam.cookie }, payload: method === 'GET' ? undefined : {} });
      expect(r.statusCode, url).toBe(403);
    }
  });
});
