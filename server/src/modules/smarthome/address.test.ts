import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SmartHomeStatus } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { HTTPS_NEEDED, whereIs } from './address.js';
import { smarthomeRuntime } from './index.js';

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:dns/promises')>();
  return { ...original, lookup: dns.lookup, default: { ...original, lookup: dns.lookup } };
});

/** Made-up names: what each one "looks up" to. A name not listed cannot be looked up. */
const NAMES: Record<string, string[]> = {
  'ha.example.org': ['93.184.216.34'],
  'split.example.org': ['192.168.1.20', 'fd00::20'],
  'both.example.org': ['192.168.1.20', '2606:4700::1111'],
};

let t: TestApp;
let asked: string[];
beforeEach(async () => {
  dns.lookup.mockReset();
  dns.lookup.mockImplementation(async (host: string) => {
    const found = NAMES[host];
    if (!found) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
    return found.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  });
  t = await createTestApp();
  // Nothing leaves the machine: every request to Home Assistant is answered here.
  asked = [];
  smarthomeRuntime(t.app).seams.fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    asked.push(url);
    return new Response(url.endsWith('/api/states') ? '[]' : JSON.stringify({ message: 'API running.' }), { status: 200 });
  }) as typeof fetch;
  smarthomeRuntime(t.app).seams.socketFactory = null;
  smarthomeRuntime(t.app).seams.registryGraceMs = 0;
});
afterEach(async () => {
  await t.close();
});

const status = async () => (await t.api<SmartHomeStatus>('GET', '/api/smarthome/status')).body;
/** A connection saved before, as it sits in the database. */
function saved(url: string) {
  const rt = smarthomeRuntime(t.app);
  rt.store.setAddress(url);
  rt.store.setToken('tok');
}

describe('which addresses are on the home network', () => {
  it('counts private, loopback, link-local and Tailscale addresses, and home names, without looking anything up', async () => {
    for (const host of ['127.0.0.1', '10.0.0.5', '172.16.4.4', '192.168.1.20', '169.254.3.3', '100.64.0.1', '100.127.255.254', '[::1]', '[fd12::5]', '[fe80::5]', '[::ffff:192.168.1.20]', 'homeassistant', 'localhost', 'ha.local', 'ha.lan', 'ha.home', 'ha.home.arpa', 'ha.internal', 'ha.localdomain', 'ha.tail1234.ts.net']) {
      expect(await whereIs(`http://${host}:8123`), host).toBe('home');
    }
    for (const host of ['93.184.216.34', '100.128.0.1', '[2606:4700::1111]', '[::ffff:93.184.216.34]']) {
      expect(await whereIs(`http://${host}:8123`), host).toBe('public');
    }
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  it('looks other names up', async () => {
    expect(await whereIs('http://ha.example.org')).toBe('public');
    expect(await whereIs('http://split.example.org')).toBe('home');
    expect(await whereIs('http://both.example.org')).toBe('home');
    expect(await whereIs('http://nowhere.example.org')).toBe('unknown');
  });
});

describe('connecting or changing the address', () => {
  it('refuses http for an address on the internet, before anything is sent', async () => {
    for (const url of ['http://ha.example.org:8123', 'http://93.184.216.34:8123']) {
      for (const [method, path] of [['POST', '/api/smarthome/connection/test'], ['PUT', '/api/smarthome/connection']] as const) {
        const res = await t.api(method, path, { url, token: 'tok' });
        expect(res.status, url).toBe(400);
        expect(JSON.stringify(res.body), url).toContain(HTTPS_NEEDED);
      }
    }
    expect(asked).toEqual([]);
    expect(smarthomeRuntime(t.app).store.address()).toBe('');
  });

  it('keeps http for the home network, and for a name that cannot be looked up', async () => {
    for (const url of ['http://192.168.1.20:8123', 'http://homeassistant:8123', 'http://split.example.org:8123', 'http://both.example.org:8123', 'http://nowhere.example.org:8123']) {
      const res = await t.api<SmartHomeStatus>('PUT', '/api/smarthome/connection', { url, token: 'tok' });
      expect(res.status, url).toBe(200);
      expect(res.body.address, url).toBe(url);
      expect(res.body.addressWarning, url).toBeUndefined();
    }
  });

  it('gives a name on the internet https when it was typed without it, and a home name http as before', async () => {
    for (const [typed, used] of [
      ['ha.example.org', 'https://ha.example.org'],
      ['ha.example.org:8123', 'https://ha.example.org:8123'],
      ['homeassistant.local:8123', 'http://homeassistant.local:8123'],
      ['split.example.org:8123', 'http://split.example.org:8123'],
      ['both.example.org:8123', 'http://both.example.org:8123'],
      ['nowhere.example.org:8123', 'http://nowhere.example.org:8123'],
    ]) {
      asked = [];
      const res = await t.api('POST', '/api/smarthome/connection/test', { url: typed, token: 'tok' });
      expect(res.status, typed).toBe(200);
      expect(asked[0], typed).toBe(`${used}/api/`);
    }
  });

  it('keeps a saved http address working, with a new token too, and tells admins what to do', async () => {
    saved('http://ha.example.org:8123');
    // The name is looked up in the background the first time.
    await vi.waitFor(async () => expect((await status()).addressWarning).toMatch(/https:\/\/ address/));
    const before = await status();
    for (const url of ['http://ha.example.org:8123', 'ha.example.org:8123']) {
      const res = await t.api<SmartHomeStatus>('PUT', '/api/smarthome/connection', { url, token: 'new-token' });
      expect(res.status, url).toBe(200);
      expect(res.body.address, url).toBe('http://ha.example.org:8123');
      expect(res.body.addressWarning, url).toBeDefined();
    }
    expect(smarthomeRuntime(t.app).store.token()).toBe('new-token');
    expect((await t.api('PUT', '/api/smarthome/connection', { url: 'http://ha.example.org:8123' })).status).toBe(200);
    // Another address on the internet is a change, so it has to be https.
    expect((await t.api('PUT', '/api/smarthome/connection', { url: 'http://93.184.216.34', token: 'tok' })).status).toBe(400);
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const theirs = await t.app.inject({ method: 'GET', url: '/api/smarthome/status', headers: { cookie: sam.cookie } });
    expect(theirs.json().addressWarning).toBeUndefined();
    // Sent with the set-up and the dashboard too, and looked up once.
    expect((await t.api('GET', '/api/smarthome/setup')).body).toMatchObject({ status: { addressWarning: before.addressWarning } });
    expect((await t.api('GET', '/api/smarthome')).body).toMatchObject({ status: { addressWarning: before.addressWarning } });
  });

  it('does not hold a page up for the lookup, and says when the warning has arrived', async () => {
    let answer!: (found: { address: string; family: number }[]) => void;
    dns.lookup.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    saved('http://ha.example.org:8123');
    const started = performance.now();
    for (const path of ['/api/smarthome', '/api/smarthome/status', '/api/smarthome/setup']) expect((await t.api('GET', path)).status).toBe(200);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect((await status()).addressWarning).toBeUndefined();
    const published = smarthomeRuntime(t.app).published;
    answer([{ address: '93.184.216.34', family: 4 }]);
    await vi.waitFor(() => expect(smarthomeRuntime(t.app).published).toBeGreaterThan(published));
    expect((await status()).addressWarning).toBeDefined();
  });

  it('says https was tried when a name typed without it cannot be reached', async () => {
    smarthomeRuntime(t.app).seams.fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    for (const [method, path] of [['POST', '/api/smarthome/connection/test'], ['PUT', '/api/smarthome/connection']] as const) {
      const res = await t.api(method, path, { url: 'ha.example.org:8123', token: 'tok' });
      expect(JSON.stringify(res.body), path).toContain('tried https://ha.example.org:8123');
      const home = await t.api(method, path, { url: '192.168.1.20:8123', token: 'tok' });
      expect(JSON.stringify(home.body), path).not.toContain('tried ');
    }
  });

  it('takes a saved https address typed again without the https as the same one', async () => {
    saved('https://split.example.org');
    const res = await t.api<SmartHomeStatus>('PUT', '/api/smarthome/connection', { url: 'split.example.org' });
    expect(res.status).toBe(200);
    expect(res.body.address).toBe('https://split.example.org');
  });

  it('gives a home address typed without the scheme http again when a token comes with it', async () => {
    for (const host of ['192.168.1.20:8123', 'homeassistant.local:8123', 'split.example.org:8123']) {
      for (const [method, path] of [['POST', '/api/smarthome/connection/test'], ['PUT', '/api/smarthome/connection']] as const) {
        saved(`https://${host}`);
        asked = [];
        const res = await t.api(method, path, { url: host, token: 'tok' });
        expect(res.status, host).toBe(200);
        expect(asked[0], host).toBe(`http://${host}/api/`);
      }
      expect(smarthomeRuntime(t.app).store.address(), host).toBe(`http://${host}`);
    }
    // A saved https address on the internet, or one that cannot be looked up just now, stays https.
    for (const host of ['ha.example.org', 'nowhere.example.org']) {
      saved(`https://${host}`);
      asked = [];
      expect((await t.api('POST', '/api/smarthome/connection/test', { url: host, token: 'tok' })).status).toBe(200);
      expect(asked[0], host).toBe(`https://${host}/api/`);
    }
  });

  it('does not call a home address one on the internet when its saved https one cannot be reached', async () => {
    saved('https://192.168.1.20:8123');
    smarthomeRuntime(t.app).seams.fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const res = await t.api('POST', '/api/smarthome/connection/test', { url: '192.168.1.20:8123' });
    expect(JSON.stringify(res.body)).toContain('tried https://192.168.1.20:8123');
    expect(JSON.stringify(res.body)).toContain('paste the access token again');
    expect(JSON.stringify(res.body)).not.toContain('on the internet');
  });

  it('has no warning for a saved home address or an https one', async () => {
    for (const url of ['http://192.168.1.20:8123', 'http://ha.tail1234.ts.net:8123', 'https://ha.example.org']) {
      saved(url);
      expect((await status()).addressWarning, url).toBeUndefined();
    }
  });

  it('applies the same rule to details typed into the household settings', async () => {
    const res = await t.api('PATCH', '/api/settings', { integrations: { homeAssistantUrl: 'http://ha.example.org:8123', homeAssistantToken: 'tok' } });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(HTTPS_NEEDED);
    expect(t.app.settings.get().integrations.homeAssistantToken).toBe('');
    expect((await t.api('PATCH', '/api/settings', { integrations: { homeAssistantUrl: 'ha.example.org', homeAssistantToken: 'tok' } })).status).toBe(200);
    expect(t.app.settings.get().integrations.homeAssistantUrl).toBe('https://ha.example.org');
  });
});
