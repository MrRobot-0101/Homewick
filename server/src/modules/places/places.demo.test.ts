import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setOutboundTransport, type Transport } from '../../core/outbound.js';
import { providerDefinition } from '../../core/providers/registry.js';
import { evaluate, type ProviderInputs } from '../../core/providers/service.js';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { mapsProxy, operatorTiles } from './config.js';
import { demoTile } from './demo.js';
import { placeKind, mapPlace, RequestQueue, QueueFullError } from './nominatim.js';
import { countryCode } from './index.js';

// The sandbox has no resolver: every test host answers with an ordinary public address.
vi.mock('node:dns/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  return { ...original, lookup, default: { ...original, lookup } };
});


let t: TestApp;
let sent: ReturnType<typeof vi.fn>;
afterEach(async () => {
  setOutboundTransport(null);
  await t?.close();
});

describe('demo mode', () => {
  it('simulates search, reverse and tiles with no outbound request', async () => {
    t = await createTestApp({ config: { demo: true } });
    sent = vi.fn(async () => {
      throw new Error('demo made an outbound call');
    });
    setOutboundTransport(sent as unknown as Transport);
    const found = await t.api('GET', '/api/places/search?q=center%20parcs');
    expect(found.status).toBe(200);
    expect(found.body.map((p: { name: string }) => p.name)).toContain('Center Parcs Longleat Forest');
    expect((await t.api('GET', '/api/places/search?q=zzzzzz')).body).toEqual([]);
    expect((await t.api('GET', '/api/places/reverse?lat=51.5&lon=-1')).body).toMatchObject({ name: 'Pinned place', address: '', lat: 51.5, lon: -1 });
    expect((await t.api('GET', '/api/map/status')).body).toEqual({ search: true, tiles: true, attribution: [{ text: 'Map preview (demo)', url: '' }], maxZoom: 19 });
    const tile = await t.app.inject({ method: 'GET', url: '/api/map/tiles/6/30/20.png', headers: { cookie: t.cookie } });
    expect(tile.statusCode).toBe(200);
    expect(tile.headers['content-type']).toBe('image/png');
    expect(tile.rawPayload.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(tile.rawPayload.equals(demoTile())).toBe(true);
    expect(sent).not.toHaveBeenCalled();
  });
});

