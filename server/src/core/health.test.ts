import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { IntegrationHealth } from '@homewick/shared';
import { createTestApp, type TestApp } from '../test/helpers.js';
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
    // Not set up in settings → shown as off even though it reported.
    expect(find(list, 'homeassistant')?.status).toBe('off');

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

  it('lists configured-but-silent integrations as unknown and unconfigured ones as off', async () => {
    const list = (await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body;
    // The test household has a location, so weather is expected.
    expect(find(list, 'weather')?.status).toBe('unknown');
    expect(find(list, 'anthropic')?.status).toBe('off');
    expect(find(list, 'gcal')?.status).toBe('off');
    t.app.settings.patch({ integrations: { googleClientId: 'client-id-123.apps.googleusercontent.com' } } as never);
    const after = (await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body;
    expect(find(after, 'gcal')?.status).toBe('unknown');
  });

  it('shows an integration of a switched-off area as off', async () => {
    t.app.settings.patch({ integrations: { dvlaApiKey: 'dvla-key-abcdef' } } as never);
    t.app.services.health!.report('dvla', { status: 'ok' });
    expect(find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'dvla')?.status).toBe('ok');
    t.app.settings.patch({ disabledModules: ['vehicles'] });
    expect(find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'dvla')?.status).toBe('off');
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

  it('reports what it can see of requests arriving through the remote-access proxy', async () => {
    (t.app.config as { publicUrl: string }).publicUrl = 'https://hearth.example.net';
    await t.app.inject({ method: 'GET', url: '/api/health', headers: { 'x-forwarded-host': 'hearth.example.net', 'x-forwarded-proto': 'https' } });
    let p = find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'pangolin')!;
    expect(p.status).toBe('ok');
    expect(p.verified).toBe(false);
    expect(p.detail.lastForwardedAt).toBeTruthy();
    await t.app.inject({ method: 'GET', url: '/api/health', headers: { 'x-forwarded-host': 'other.example.net', 'x-forwarded-proto': 'https' } });
    p = find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'pangolin')!;
    expect(p.status).toBe('warning');
    expect(p.message).toContain("doesn't match");
  });

  it('pangolin is listed as off when PUBLIC_URL is not set', async () => {
    const p = find((await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body, 'pangolin')!;
    expect(p.status).toBe('off');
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
