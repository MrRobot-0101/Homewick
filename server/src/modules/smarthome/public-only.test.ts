import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { setOutboundTransport } from '../../core/outbound.js';
import { assertPublicHaAddress, haFetch, publicOnlyFetch } from './public-only.js';
import { smarthomeRuntime } from './index.js';
import { startFakeHomeAssistant, type FakeHomeAssistant } from './fake/server.js';

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:dns/promises')>();
  return { ...original, lookup: dns.lookup, default: { ...original, lookup: dns.lookup } };
});

const CLOUD = { installationId: 'house-1', licenceFile: '/nowhere/licence', statusFile: '/nowhere/status.json' };

let t: TestApp;
let ha: FakeHomeAssistant | null = null;
beforeEach(async () => {
  dns.lookup.mockReset();
  dns.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  t = await createTestApp();
});
afterEach(async () => {
  setOutboundTransport(null);
  await ha?.stop();
  ha = null;
  await t.close();
});

describe('Home Assistant on Homewick Cloud', () => {
  it('does not change a self-hosted server: a home network address is the point', async () => {
    ha = await startFakeHomeAssistant({ token: 'tok' });
    const res = await t.api('POST', '/api/smarthome/connection/test', { url: ha.url, token: 'tok' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(haFetch(t.app as never, {})).toBeUndefined();
  });

  it('refuses addresses that are not public, before any request is made', async () => {
    (t.app.config as { cloud: unknown }).cloud = CLOUD;
    const sent = vi.fn();
    setOutboundTransport(async (...args) => {
      sent(...args);
      return new Response('{}');
    });
    for (const url of ['http://127.0.0.1:8123', 'http://10.0.0.5:8123', 'http://169.254.169.254', 'http://[::1]:8123', 'http://[fd00::5]:8123', 'http://[64:ff9b::a9fe:a9fe]', 'http://homeassistant.local:8123', 'http://homeassistant:8123', 'http://192.168.1.20:8123', 'http://100.64.1.1']) {
      const test = await t.api('POST', '/api/smarthome/connection/test', { url, token: 'x' });
      expect(test.status, url).toBe(400);
      expect((await t.api('PUT', '/api/smarthome/connection', { url, token: 'x' })).status, url).toBe(400);
    }
    expect(sent).not.toHaveBeenCalled();
    expect(() => assertPublicHaAddress('https://example.org')).not.toThrow();
  });

  it('checks what a public-looking name resolves to, on every request', async () => {
    (t.app.config as { cloud: unknown }).cloud = CLOUD;
    const sent = vi.fn();
    setOutboundTransport(async (...args) => {
      sent(...args);
      return new Response('{}');
    });
    dns.lookup.mockResolvedValue([{ address: '10.0.0.9', family: 4 }]);
    const res = await t.api('POST', '/api/smarthome/connection/test', { url: 'https://ha.example.org', token: 'x' });
    expect(res.body).toMatchObject({ ok: false });
    expect(sent).not.toHaveBeenCalled();
    // The same name pointing at a public address is fine, and the request goes to that address.
    dns.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    const ok = await publicOnlyFetch('https://ha.example.org/api/', { headers: { Authorization: 'Bearer x' }, redirect: 'error' });
    expect(ok.status).toBe(200);
    expect(sent).toHaveBeenCalledTimes(1);
    expect((sent.mock.calls[0][2] as { address: string }[])[0].address).toBe('93.184.216.34');
    expect((sent.mock.calls[0][1] as { headers: Record<string, string> }).headers.authorization).toBe('Bearer x');
  });

  it('never follows a redirect and reads Home Assistant by polling only', async () => {
    setOutboundTransport(async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }));
    await expect(publicOnlyFetch('https://ha.example.org/api/', { redirect: 'error' })).rejects.toThrow(/Redirects/);
    (t.app.config as { cloud: unknown }).cloud = CLOUD;
    expect(haFetch(t.app as never, {})).toBe(publicOnlyFetch);
    // A test's own fetch still wins, so the seam keeps working.
    const own = vi.fn() as never;
    expect(haFetch(t.app as never, { fetchImpl: own })).toBe(own);
    const rt = smarthomeRuntime(t.app);
    rt.store.setAddress('https://ha.example.org');
    rt.store.setToken('tok');
    rt.connect();
    expect((rt.client as unknown as { socketFactory: unknown }).socketFactory).toBeNull();
    rt.disconnect();
  });
});
