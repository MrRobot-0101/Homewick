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

/** Homewick Cloud where Home Assistant is offered: the address checks below are what is tested. */
const onCloud = () => Object.assign(t.app.config as object, { cloud: CLOUD, cloudConnections: ['home-assistant'] });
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
    onCloud();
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
    onCloud();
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

  it('refuses a local name as it is written, also where a proxy would be the one to look it up', async () => {
    vi.stubEnv('NODE_USE_ENV_PROXY', '1');
    vi.stubEnv('HTTPS_PROXY', 'http://proxy.example:3128');
    dns.lookup.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }));
    const sent = vi.fn();
    setOutboundTransport(async (...args) => {
      sent(...args);
      return new Response('{}');
    });
    try {
      for (const url of ['https://nas.lan/api/', 'https://homeassistant:8123/api/', 'https://db.internal/api/', 'https://10.0.0.5/api/']) {
        await expect(publicOnlyFetch(url, { headers: { Authorization: 'Bearer x' } }), url).rejects.toThrow(/public address/);
      }
      expect(sent).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('only uses https: an address typed without it gets https, and http is refused before any request', async () => {
    onCloud();
    const sent = vi.fn();
    setOutboundTransport(async (...args) => {
      sent(...args);
      return new Response('{}');
    });
    for (const method of ['POST', 'PUT'] as const) {
      const res = await t.api(method, method === 'POST' ? '/api/smarthome/connection/test' : '/api/smarthome/connection', { url: 'http://ha.example.org:8123', token: 'x' });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('https://');
    }
    await expect(publicOnlyFetch('http://ha.example.org/api/', { headers: { Authorization: 'Bearer x' } })).rejects.toThrow(/https/);
    expect(sent).not.toHaveBeenCalled();

    await t.api('POST', '/api/smarthome/connection/test', { url: 'ha.example.org:8123', token: 'x' });
    expect(sent).toHaveBeenCalled();
    expect((sent.mock.calls[0][0] as URL).href).toBe('https://ha.example.org:8123/api/');
  });

  it('stops using a saved http address, and says how to put it right', async () => {
    onCloud();
    const sent = vi.fn();
    setOutboundTransport(async (...args) => {
      sent(...args);
      return new Response('{}');
    });
    const rt = smarthomeRuntime(t.app);
    rt.store.setAddress('http://ha.example.org:8123');
    rt.store.setToken('tok');
    rt.connect();
    expect(rt.client).toBeNull();
    await rt.tick();
    expect(sent).not.toHaveBeenCalled();
    const status = (await t.api('GET', '/api/smarthome/status')).body as { state: string; connected: boolean; problem: string };
    expect(status).toMatchObject({ state: 'unreachable', connected: false });
    expect(status.problem).toMatch(/https/);

    // The same saved address on a self-hosted server is used as before.
    (t.app.config as { cloud: unknown }).cloud = null;
    rt.connect();
    expect(rt.client).not.toBeNull();
    rt.disconnect();
  });

  it('never follows a redirect and reads Home Assistant by polling only', async () => {
    setOutboundTransport(async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }));
    await expect(publicOnlyFetch('https://ha.example.org/api/', { redirect: 'error' })).rejects.toThrow(/Redirects/);
    onCloud();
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
