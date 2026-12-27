/**
 * OpenStreetMap places (the public Overpass API) never run on Homewick Cloud: every query would send the home's
 * coordinates (about 11 m) to a public server. Fail closed: neither the admin's switch nor a stored "on" brings
 * it back. A self-hosted server is unchanged.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { noInternet } from '../../test/scenario-kit.js';
import { createSourceRunner } from '../../modules/discover/sources/runner.js';
import { osmPlaces } from '../../modules/discover/sources/places/osm.js';
import { providerDefinition } from './registry.js';
import { evaluate, type ProviderInputs } from './service.js';

const CLOUD = { installationId: 'hw-test-house', licenceFile: '/nonexistent/licence', statusFile: '/nonexistent/status.json' };
const providers = { commercial: false, contact: 'https://homewick.app/', approvals: {}, openMeteoApiKey: '', awinApiKey: '', awinFeedIds: [], skiddleFeedUrls: [] };
const inputs = (cloud: boolean, on?: boolean): ProviderInputs => ({
  config: { providers, cloud: cloud ? CLOUD : null } as unknown as ProviderInputs['config'],
  controls: new Map(on === undefined ? [] : [['osm-overpass', on]]),
  hasNeed: () => true,
});
const osm = providerDefinition('osm-overpass');

describe('OpenStreetMap places: the rule', () => {
  it('never runs on Homewick Cloud, even switched on, and cannot be switched on there', () => {
    for (const on of [undefined, true, false]) {
      const e = evaluate(osm, inputs(true, on));
      expect(e).toMatchObject({ state: 'not-for-this-deployment', switchable: false });
      expect(e.message).toMatch(/Not available on Homewick Cloud/);
      expect(e.message).toMatch(/regional catalogue/);
    }
  });

  it('is unchanged on a self-hosted server: off until an admin switches it on', () => {
    expect(evaluate(osm, inputs(false)).state).toBe('off-by-default');
    expect(evaluate(osm, inputs(false, true))).toMatchObject({ state: 'active', switchable: true });
    expect(evaluate(osm, inputs(false, false)).state).toBe('off-by-admin');
  });
});

describe('OpenStreetMap places: no request to Overpass', () => {
  let t: TestApp;
  afterEach(async () => {
    vi.restoreAllMocks();
    await t.close();
  });

  const runnerFor = (app: TestApp['app']) => {
    const request = vi.fn(async () => ({ status: 200 as const, text: '{"elements":[]}', finalUrl: 'https://overpass-api.de/api/interpreter', contentType: 'application/json', etag: null, lastModified: null }));
    const runner = createSourceRunner(app, { adapters: () => [osmPlaces], homeContext: () => ({ home: { latitude: 51.4545, longitude: -2.5879, label: 'Bristol' }, radiusKm: 20, areas: [] }), request, sleep: async () => undefined });
    runner.setIngest('places', (items) => ({ found: items.length, added: items.length, updated: 0, unchanged: 0, cancelled: 0, duplicatesRemoved: 0 }));
    return { runner, request };
  };

  it('on Homewick Cloud: stored "on" values are ignored, the admin cannot switch it on, and Overpass is never called', async () => {
    noInternet();
    // A Cloud household (its Cloud licence is not needed for this: the providers rule doesn't look at the edition).
    t = await createTestApp({ edition: 'free', config: { cloud: CLOUD, providers: { ...providers, commercial: true } } });
    // As a household upgraded from a version that allowed it would have them: the provider and the source both "on".
    t.app.db.prepare('INSERT INTO provider_controls (id, enabled, updated_at, updated_by) VALUES (?, 1, ?, NULL)').run('osm-overpass', new Date().toISOString());
    const { runner, request } = runnerFor(t.app);
    runner.setEnabled('osm-places', true);

    expect(t.app.providers.permits('osm-overpass')).toBe(false);
    expect(t.app.providers.sourcePermitted('osm-places')).toBe(false);
    expect(await runner.syncNow('osm-places')).toEqual([expect.objectContaining({ ok: false, skipped: 'not-licensed' })]);
    expect(await runner.tick()).toEqual([]);
    expect(request).not.toHaveBeenCalled();

    // There is no switch for the household, under either name, and no list of providers to read.
    for (const url of ['/api/admin/providers/osm-overpass', '/api/integrations/sources/nearby-places']) {
      expect((await t.api('PATCH', url, url.includes('admin') ? { enabled: true } : { on: true })).status, url).toBe(404);
    }
    expect((await t.api('GET', '/api/admin/providers')).status).toBe(404);
    expect(() => t.app.providers.setEnabled('osm-overpass', true, null)).toThrow();
    const overview = t.app.providers.overview();
    expect(overview.deployment).toBe('cloud');
    expect(overview.providers.find((p: { id: string }) => p.id === 'osm-overpass')).toMatchObject({ state: 'not-for-this-deployment', switchable: false, enabled: false, stateMessage: expect.stringMatching(/Not available on Homewick Cloud/) });
    // What Discover → sources shows (GET /api/discover/admin/sources answers runner.status for each source).
    expect(runner.status(osmPlaces)).toMatchObject({ licensed: false, enabled: false, unavailableHere: true, message: expect.stringMatching(/Not available on Homewick Cloud/) });
  });

  it('self-hosted: an admin can switch it on, and then it asks Overpass', async () => {
    noInternet();
    t = await createTestApp();
    const { runner, request } = runnerFor(t.app);
    expect(await runner.syncNow('osm-places')).toEqual([expect.objectContaining({ ok: false })]);
    expect(request).not.toHaveBeenCalled();

    expect((await t.api('PATCH', '/api/admin/providers/osm-overpass', { enabled: true })).status).toBe(200);
    expect((await t.api('PATCH', '/api/discover/admin/sources/osm-places', { enabled: true })).status).toBe(200);
    const sources = await t.api('GET', '/api/discover/admin/sources');
    expect(sources.body.sources.find((s: { id: string }) => s.id === 'osm-places')).toMatchObject({ licensed: true, unavailableHere: false });
    await runner.syncNow('osm-places');
    expect(request).toHaveBeenCalledTimes(1);
    expect(String((request.mock.calls[0] as unknown as [string])[0])).toMatch(/^https:\/\/overpass-api\.de\/api\/interpreter\?data=/);
  });
});
