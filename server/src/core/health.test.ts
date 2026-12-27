import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntegrationHealth } from '@homewick/shared';
import { cloudHousehold, createTestApp, type TestApp } from '../test/helpers.js';
import { displayCookie } from '../test/scenario-kit.js';
import { scrubSecrets } from './health.js';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

const find = (list: IntegrationHealth[], name: string) => list.find((h) => h.name === name);

describe('integration health', () => {
  it('records state transitions with last success and last error', async () => {
    const health = t.app.services.health!;
    health.report('homeassistant', { status: 'ok', message: 'Connected', verified: false });
    let list = (await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body;
    // Not set up → not listed, even though it reported.
    expect(find(list, 'homeassistant')).toBeUndefined();

    t.app.settings.patch({ integrations: { homeAssistantUrl: 'http://ha.local:8123' } } as never);
    list = (await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body;
    const ok = find(list, 'homeassistant')!;
    expect(ok.status).toBe('ok');
    expect(ok.lastSuccessAt).toBeTruthy();
    expect(ok.lastErrorAt).toBeNull();
    expect(ok.verified).toBe(false);

    health.report('homeassistant', { status: 'error', message: "Home Assistant didn't answer" });
    list = (await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body;
    const bad = find(list, 'homeassistant')!;
    expect(bad.status).toBe('error');
    expect(bad.lastErrorAt).toBeTruthy();
    expect(bad.lastSuccessAt).toBe(ok.lastSuccessAt);
    expect(bad.message).toBe("Home Assistant didn't answer");
    // Problems sort first.
    expect(list[0]!.name).toBe('homeassistant');

    health.report('homeassistant', { status: 'ok', ok: true, verified: true });
    const back = find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'homeassistant')!;
    expect(back.status).toBe('ok');
    expect(back.lastErrorAt).toBe(bad.lastErrorAt);
    expect(back.verified).toBe(true);
    expect(back.detail.lastProblem).toBe("Home Assistant didn't answer");
  });

  it('lists configured-but-silent integrations as unknown, and unconfigured ones not at all', async () => {
    const list = (await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body;
    // The test household has a location, so weather is expected.
    expect(find(list, 'weather')?.status).toBe('unknown');
    for (const name of ['anthropic', 'gcal', 'dvla', 'homeassistant', 'push', 'council-bins', 'pangolin']) expect(find(list, name), name).toBeUndefined();
    t.app.settings.patch({ integrations: { googleClientId: 'client-id-123.apps.googleusercontent.com', googleClientSecret: 'secret-123' } } as never);
    const after = (await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body;
    expect(find(after, 'gcal')?.status).toBe('unknown');
  });

  it('leaves out an integration of a switched-off area', async () => {
    t.app.settings.patch({ integrations: { dvlaApiKey: 'dvla-key-abcdef' } } as never);
    t.app.services.health!.report('dvla', { status: 'ok' });
    expect(find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'dvla')?.status).toBe('ok');
    t.app.settings.patch({ disabledModules: ['vehicles'] });
    expect(find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'dvla')).toBeUndefined();
  });

  it('never lists what is withdrawn, removed or not in use, whatever the table still says about it', async () => {
    const at = '2026-10-01T06:00:00.000Z';
    const add = t.app.db.prepare("INSERT INTO integration_health (name, label, status, message, last_error_at, last_error_message, last_report_at) VALUES (?, ?, 'error', 'HTTP 503', ?, 'HTTP 503', ?)");
    const old = ['discover-skiddle', 'discover-wowcher', 'discover-price-a-zoo', 'discover-a-theatre', 'discover-icsfeeds', 'discover-skiddle-feed', 'discover-osm-places', 'regional-catalogue', 'recipe-import', 'discover-link-import', 'deal-feeds', 'ticketmaster', 'constructor'];
    for (const name of old) add.run(name, name, at, at);
    const names = (await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body.map((h) => h.name);
    for (const name of old) expect(names).not.toContain(name);
    // The record itself is kept.
    expect((t.app.db.prepare('SELECT COUNT(*) AS n FROM integration_health').get() as { n: number }).n).toBeGreaterThanOrEqual(old.length);
  });

  it('is only there where whoever runs the server switched diagnostics on, and never on Homewick Cloud', async () => {
    for (const config of [{ diagnostics: false }, cloudHousehold({ diagnostics: true }), { diagnostics: true, demo: true }]) {
      const other = await createTestApp({ config, ...(config.demo || 'cloud' in config ? { edition: 'free' as const } : {}) });
      try {
        for (const url of ['/api/admin/integrations', '/api/admin/providers', '/api/discover/admin/sources']) {
          const res = await other.api('GET', url);
          expect([403, 404], `${JSON.stringify(config)} ${url}`).toContain(res.status);
          expect(JSON.stringify(res.body)).not.toMatch(/HOMEWICK_|licen[cs]ed|Overpass/);
        }
      } finally {
        await other.close();
      }
    }
  });

  it('never stores or returns credentials', async () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJoZWFydGgifQ.c2lnbmF0dXJl';
    t.app.settings.patch({ integrations: { homeAssistantUrl: 'http://ha.local:8123', homeAssistantToken: token, anthropicApiKey: 'sk-ant-api03-SECRETSECRET' } } as never);
    const health = t.app.services.health!;
    health.report('homeassistant', {
      status: 'error',
      message: `Request to http://ha.local:8123/api/states?token=${token} failed (Authorization: Bearer ${token})`,
      detail: { token, apiKey: 'abc123456', url: 'http://user:hunter22@ha.local:8123', code: 401, password: 'x' },
    });
    health.report('anthropic', { status: 'error', message: 'Bad key sk-ant-api03-SECRETSECRET rejected', detail: { body: '{"api_key":"sk-ant-api03-SECRETSECRET"}' } });
    const res = await t.api('GET', '/api/admin/integrations');
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain(token);
    expect(raw).not.toContain('SECRETSECRET');
    expect(raw).not.toContain('hunter22');
    expect(raw).not.toContain('abc123456');
    const dbRaw = JSON.stringify(t.app.db.prepare('SELECT * FROM integration_health').all());
    expect(dbRaw).not.toContain(token);
    expect(dbRaw).not.toContain('SECRETSECRET');
    expect(dbRaw).not.toContain('hunter22');
    const ha = find(res.body as IntegrationHealth[], 'homeassistant')!;
    expect(ha.detail.code).toBe(401);
    expect(ha.detail.token).toBeUndefined();
    expect(ha.detail.password).toBeUndefined();
  });

  it('scrubs common secret shapes', () => {
    expect(scrubSecrets('GET /x?key=abcdef123&q=1')).toBe('GET /x?key=••••&q=1');
    expect(scrubSecrets('Bearer abcdefghijkl')).toBe('Bearer ••••');
    expect(scrubSecrets('client_secret=GOCSPX-abc')).toContain('client_secret=••••');
    expect(scrubSecrets('my own value 98765432', ['98765432'])).toBe('my own value ••••');
  });

  it('scrubs the key shapes that used to slip through', () => {
    const cases = [
      'failed with AIzaSyA1234567890abcdefghijklmnopqrstuvw',
      'gsk_abcdefghijklmnop1234',
      'sk_live_abcdefghijkl',
      'refresh 1//0gabcdefghijklmnopqrstuvwxyz',
      'GET /datafeed/download/apikey/abcdefgh12345678/feed.xml',
      'GET /calendar/private-abcdef123456789/basic.ics',
      'x-api-key: abcdef123456',
      'Authorization: Token abcdef123456',
      "{'password': 'hunter2'}",
      'password: hunter2',
      'https://abcdefghijkl@example.com/x',
      'GET /x?access_key=abcdef123&appid=zzz999',
    ];
    const secrets = ['AIzaSyA1234567890abcdefghijklmnopqrstuvw', 'gsk_abcdefghijklmnop1234', 'sk_live_abcdefghijkl', '1//0gabcdefghijklmnopqrstuvwxyz', 'abcdefgh12345678', 'private-abcdef123456789', 'abcdef123456', 'hunter2', 'abcdefghijkl', 'abcdef123&', 'zzz999'];
    for (const c of cases) {
      const out = scrubSecrets(c);
      for (const secret of secrets) expect(out, c).not.toContain(secret);
    }
  });

  it('counts Ember as set up when the provider keeps its own Anthropic key, and shows what went wrong', async () => {
    const anthropic = async () => find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'anthropic');
    t.app.db
      .prepare("INSERT INTO ember_providers (id, kind, label, location, base_url, api_key, created_at, updated_at) VALUES ('own','anthropic','Anthropic','cloud','','sk-ant-api03-ownkey','2026-01-01','2026-01-01')")
      .run();
    expect((await anthropic())?.status).toBe('unknown');
    t.app.services.health!.report('anthropic', { status: 'error', ok: false, message: 'The Anthropic API key was turned down. Check it in Settings → Ember AI.' });
    expect(await anthropic()).toMatchObject({ status: 'error', message: expect.stringContaining('turned down') });
    t.app.db.prepare("UPDATE ember_providers SET enabled = 0 WHERE id = 'own'").run();
    expect(await anthropic()).toBeUndefined();
  });

  it('scrubs keys stored by Ember, Home Assistant, Google and Discover sources', async () => {
    const providerKey = 'providerkey-AAAA1111';
    const haToken = 'ha-token-BBBB2222';
    const googleToken = 'refresh-CCCC3333';
    const sourceKey = 'sourcekey-DDDD4444';
    t.app.db
      .prepare("INSERT INTO ember_providers (id, kind, label, location, base_url, api_key, created_at, updated_at) VALUES ('p1','custom','x','cloud','',?,'2026-01-01','2026-01-01')")
      .run(providerKey);
    t.app.db.prepare("INSERT OR REPLACE INTO smarthome_kv (key, value, updated_at) VALUES ('token', ?, '2026-01-01')").run(JSON.stringify(haToken));
    t.app.db.prepare("INSERT INTO gcal_accounts (id, member_id, refresh_token, created_at) VALUES ('g1', ?, ?, '2026-01-01')").run(t.app.listMembers()[0].id, googleToken);
    t.app.db.prepare("INSERT OR REPLACE INTO discover_sources (id, secret) VALUES ('s1', ?)").run(sourceKey);
    t.app.services.health!.report('probe', { status: 'error', ok: false, message: `bad ${providerKey} ${haToken} ${sourceKey} ${googleToken}` });
    const dbRaw = JSON.stringify(t.app.db.prepare('SELECT * FROM integration_health').all());
    for (const v of [providerKey, haToken, sourceKey, googleToken]) expect(dbRaw).not.toContain(v);
  });

  it('is admin-only', async () => {
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const child = await t.addMember({ name: 'Kid', role: 'child' });
    for (const cookie of [adult.cookie, child.cookie]) {
      const res = await t.app.inject({ method: 'GET', url: '/api/admin/integrations', headers: { cookie } });
      expect(res.statusCode).toBe(403);
    }
    const anon = await t.app.inject({ method: 'GET', url: '/api/admin/integrations' });
    expect(anon.statusCode).toBe(401);
    const display = await displayCookie(t);
    expect((await t.app.inject({ method: 'GET', url: '/api/admin/integrations', headers: { cookie: display } })).statusCode).toBe(403);
  });

  it('never throws into the caller, even for nonsense', () => {
    const health = t.app.services.health!;
    expect(() => health.report('', { status: 'ok' })).not.toThrow();
    expect(() => health.report('x', { status: 'bogus' as never, detail: { nested: { a: 1 } as never } })).not.toThrow();
  });

  /** Move the clock past the minute in which no second write is made. */
  const aMinuteLater = () => {
    const later = Date.now() + 61_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
  };
  afterEach(() => vi.restoreAllMocks());

  it('reports what it can see of requests arriving through the remote-access proxy', async () => {
    (t.app.config as { publicUrl: string }).publicUrl = 'https://hearth.example.net';
    await t.app.inject({ method: 'GET', url: '/api/health', headers: { 'x-forwarded-host': 'hearth.example.net', 'x-forwarded-proto': 'https' } });
    let p = find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'pangolin')!;
    expect(p.status).toBe('ok');
    expect(p.verified).toBe(false);
    expect(p.detail.lastForwardedAt).toBeTruthy();
    aMinuteLater();
    await t.app.inject({ method: 'GET', url: '/api/health', headers: { 'x-forwarded-host': 'other.example.net', 'x-forwarded-proto': 'https' } });
    p = find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'pangolin')!;
    expect(p.status).toBe('warning');
    expect(p.message).toContain("doesn't match");
  });

  it('reads the protocol the nearest proxy added, the last entry, as for the host', async () => {
    (t.app.config as { publicUrl: string }).publicUrl = 'https://hearth.example.net';
    const seen = async (proto: string) => {
      await t.app.inject({ method: 'GET', url: '/api/health', headers: { 'x-forwarded-host': 'hearth.example.net', 'x-forwarded-proto': proto } });
      return find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'pangolin')!.status;
    };
    expect(await seen('http, https')).toBe('ok');
    aMinuteLater();
    expect(await seen('https, http')).toBe('warning');
  });

  it('writes what it sees through the proxy at most once a minute', async () => {
    (t.app.config as { publicUrl: string }).publicUrl = 'https://hearth.example.net';
    const seen = async (host: string, proto = 'https') => {
      await t.app.inject({ method: 'GET', url: '/api/health', headers: { 'x-forwarded-host': host, 'x-forwarded-proto': proto } });
      return find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'pangolin')!.message;
    };
    const first = await seen('a1.example.net');
    expect(first).toContain('a1.example.net');
    for (const [host, proto] of [['a2.example.net', 'https'], ['a3.example.net', 'http'], ['hearth.example.net', 'https'], ['hearth.example.net', 'x4']]) {
      expect(await seen(host!, proto)).toBe(first);
    }
    aMinuteLater();
    expect(await seen('a5.example.net')).toContain('a5.example.net');
  });

  it('remote access is not listed when PUBLIC_URL is not set', async () => {
    expect(find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'pangolin')).toBeUndefined();
  });
});

describe('areas report their outside services', () => {
  it('weather: a failed forecast fetch is reported as an error', async () => {
    const { vi } = await import('vitest');
    vi.stubGlobal('fetch', async () => new Response('nope', { status: 503 }));
    try {
      await t.api('GET', '/api/weather');
      const w = find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'weather')!;
      expect(w.status).toBe('error');
      expect(w.message).toContain('HTTP 503');
      expect(w.verified).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('anthropic: key rejections and outages are reported without the key', async () => {
    const Anthropic = (await import('@anthropic-ai/sdk')).default;
    const { trackHealth } = await import('../modules/assistant/model.js');
    t.app.settings.patch({ integrations: { anthropicApiKey: 'sk-ant-api03-supersecretvalue' } } as never);
    await expect(trackHealth(t.app, Promise.reject(new Anthropic.AuthenticationError(401, { error: { message: 'invalid x-api-key sk-ant-api03-supersecretvalue' } }, 'invalid x-api-key sk-ant-api03-supersecretvalue', new Headers())))).rejects.toThrow();
    let a = find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'anthropic')!;
    expect(a.status).toBe('error');
    expect(a.message).toContain('turned down');
    expect(JSON.stringify(a)).not.toContain('supersecret');
    await trackHealth(t.app, Promise.resolve(1));
    a = find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'anthropic')!;
    expect(a.status).toBe('ok');
    expect(a.lastErrorAt).toBeTruthy();
    // A chat the person closed is not a failure of the service.
    const ctl = new AbortController();
    ctl.abort();
    await expect(trackHealth(t.app, Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), ctl.signal)).rejects.toThrow();
    expect(find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'anthropic')!.status).toBe('ok');
  });
});
