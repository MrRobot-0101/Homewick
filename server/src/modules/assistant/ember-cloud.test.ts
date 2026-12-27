/**
 * Homewick Cloud: managed Ember (providers/cloud.ts).
 *
 * These tests run against a fake gateway: a small HTTP server in this file that follows
 * docs/cloud/ember-gateway-contract.md. They check Homewick's side of the contract only; they are not
 * a test of the real Homewick Cloud AI gateway.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssistantStatus, AssistantStreamEvent, EmberAdminState, EmberCloudAllowance, EmberConfig, EmberProvider } from '@homewick/shared';
import { createTestApp, type TestApp, downloadExport } from '../../test/helpers.js';
import { loadConfig, parseAiGateway } from '../../core/config.js';
import { assistantState } from './state.js';
import { CLOUD_PROVIDER_ID, GATEWAY_CACHE_MS, messageToEvents } from './providers/cloud.js';

const TOKEN = 'hwc-household-credential-0123456789abcdefghijklmnop';
const ANTHROPIC_KEY = 'sk-ant-api03-SELFHOSTEDKEY-abcdefghijkl';

const MODELS = { data: [{ id: 'claude-cloud-test', type: 'model', display_name: 'Cloud test' }, { id: 'claude-other' }], has_more: false };

const ALLOWANCE = {
  model: 'claude-cloud-test',
  status: 'ok',
  period: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' },
  household: { unit: 'tokens', limit: 1_000_000, used: 250_000, remaining: 750_000 },
  // Fields Homewick does not know are ignored.
  plan: 'family',
};

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** A streamed reply with this text, all of it in one chunk. */
  text?: string;
}

/** Server-sent events for one streamed Messages API reply. */
function sseFor(text: string, model: string): string {
  const events: [string, unknown][] = [
    ['message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 42, output_tokens: 1 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

/** A stand-in for the Homewick Cloud AI gateway, as the contract describes it. */
class FakeGateway {
  seen: Seen[] = [];
  models: Reply = { status: 200, body: MODELS };
  allowance: Reply = { status: 200, body: ALLOWANCE };
  /** Replies to POST /v1/messages, in order; when empty, a streamed "Hello from Homewick Cloud". */
  messages: Reply[] = [];
  url = '';
  private server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      this.seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      const path = (req.url ?? '').split('?')[0];
      const ok = req.headers['x-api-key'] === TOKEN;
      let reply: Reply;
      if (!ok) reply = { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } };
      else if (req.method === 'GET' && path === '/v1/models') reply = this.models;
      else if (req.method === 'GET' && path === '/v1/allowance') reply = this.allowance;
      else if (req.method === 'POST' && path === '/v1/messages') reply = this.messages.shift() ?? { status: 200, text: 'Hello from Homewick Cloud' };
      else reply = { status: 404, body: { type: 'error', error: { type: 'not_found_error', message: 'no' } } };
      if (reply.text !== undefined) {
        res.writeHead(200, { 'content-type': 'text/event-stream', ...reply.headers });
        res.end(sseFor(reply.text, JSON.parse(body || '{}').model ?? 'x'));
        return;
      }
      res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
      res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? {}));
    });
  });

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  calls(path: string): Seen[] {
    return this.seen.filter((s) => s.url.split('?')[0] === path);
  }
}

const frames = (body: string): AssistantStreamEvent[] =>
  body
    .split('\n\n')
    .map((f) => f.trim())
    .filter((f) => f.startsWith('data:'))
    .map((f) => JSON.parse(f.slice(5)) as AssistantStreamEvent);

async function chat(t: TestApp, message: string, cookie = t.cookie) {
  const res = await t.app.inject({ method: 'POST', url: '/api/assistant/chat', headers: { cookie }, payload: { message } });
  return { raw: res.body, events: frames(res.body) };
}

const textOf = (events: AssistantStreamEvent[]) =>
  events
    .filter((e): e is Extract<AssistantStreamEvent, { type: 'delta' }> => e.type === 'delta')
    .map((e) => e.text)
    .join('');
const errorOf = (events: AssistantStreamEvent[]) => events.find((e): e is Extract<AssistantStreamEvent, { type: 'error' }> => e.type === 'error')?.message;

/** Everything the app logs from here on, as text. */
function captureLogs(t: TestApp): string[] {
  const lines: string[] = [];
  for (const level of ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const) {
    (t.app.log as unknown as Record<string, unknown>)[level] = (...args: unknown[]) => {
      lines.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };
  }
  return lines;
}

let gw: FakeGateway | undefined;
let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  await gw?.close();
  t = undefined;
  gw = undefined;
  vi.unstubAllEnvs();
});

async function cloudHousehold(): Promise<{ t: TestApp; gw: FakeGateway }> {
  gw = await new FakeGateway().start();
  t = await createTestApp({ config: { aiGateway: { url: gw.url, token: TOKEN } } });
  // Transient-error retries wait for nothing here.
  assistantState(t.app).providers.setOverride(undefined, async () => undefined);
  return { t, gw };
}

describe('Homewick Cloud gateway settings', () => {
  it('is off unless both variables are set, and refuses a half-set or unusable pair', () => {
    expect(parseAiGateway(undefined, undefined)).toBeNull();
    expect(parseAiGateway('  ', '')).toBeNull();
    expect(parseAiGateway('https://ai.homewick.example/gw/', TOKEN)).toEqual({ url: 'https://ai.homewick.example/gw', token: TOKEN });
    const bad: [string | undefined, string | undefined][] = [
      ['https://ai.homewick.example', undefined],
      [undefined, TOKEN],
      ['http://ai.homewick.example', TOKEN],
      ['http://8.8.8.8:18391', TOKEN],
      ['http://169.254.169.254', TOKEN],
      ['http://172.32.0.1:18391', TOKEN],
      ['http://[2001:db8::1]:18391', TOKEN],
      ['ftp://tenant-bridge-gateway', TOKEN],
      ['https://user:pw@ai.homewick.example', TOKEN],
      ['https://ai.homewick.example/?k=1', TOKEN],
      ['not a url', TOKEN],
      ['https://ai.homewick.example', 'too-short'],
      ['https://ai.homewick.example', `${TOKEN} with spaces`],
      ['https://ai.homewick.example', 'x'.repeat(513)],
    ];
    for (const [url, token] of bad) {
      let message = '';
      try {
        parseAiGateway(url, token);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message, `${url} / ${token?.length}`).toMatch(/HOMEWICK_AI_GATEWAY_(URL|TOKEN)/);
      expect(message).not.toContain(TOKEN);
    }
    // Plain http only to a host inside Homewick Cloud's own network, in production too.
    for (const url of ['http://tenant-bridge-gateway:18391', 'http://tenant-bridge-gateway:18391/', 'http://localhost:18391', 'http://127.0.0.1:9999', 'http://10.1.2.3:18391', 'http://172.20.0.5:18391', 'http://192.168.1.4', 'http://[::1]:18391', 'http://[fd00::5]:18391']) {
      expect(parseAiGateway(url, TOKEN)?.url, url).toBe(url.replace(/\/$/, ''));
    }
  });

  it('is read from the environment', () => {
    vi.stubEnv('HOMEWICK_AI_GATEWAY_URL', 'https://ai.homewick.example');
    vi.stubEnv('HOMEWICK_AI_GATEWAY_TOKEN', TOKEN);
    expect(loadConfig().aiGateway).toEqual({ url: 'https://ai.homewick.example', token: TOKEN });
    vi.stubEnv('HOMEWICK_AI_GATEWAY_TOKEN', '');
    expect(() => loadConfig()).toThrow(/must be set together/);
    vi.stubEnv('HOMEWICK_AI_GATEWAY_URL', '');
    expect(loadConfig().aiGateway).toBeNull();
  });
});

describe('Homewick Cloud: managed Ember', () => {
  it('uses the gateway, with the household credential and the model the gateway names', async () => {
    const { t, gw } = await cloudHousehold();
    // A key saved for self-hosting is never used or imported on Homewick Cloud.
    t.app.settings.patch({ integrations: { anthropicApiKey: ANTHROPIC_KEY } });

    const state = (await t.api<EmberAdminState>('GET', '/api/admin/ember')).body;
    expect(state.managed).toBe(true);
    expect(state.catalog).toEqual([]);
    // The one provider is Homewick Cloud's own, and a household is not shown its details or its model.
    expect(state.providers).toEqual([]);
    expect(assistantState(t.app).ember.providers()).toMatchObject([{ id: CLOUD_PROVIDER_ID, kind: 'homewick-cloud', label: 'Homewick Cloud', location: 'cloud', enabled: true }]);
    expect(JSON.stringify(state)).not.toContain('claude-cloud-test');
    expect(state.config.routing).toMatchObject({ economy: { providerId: CLOUD_PROVIDER_ID }, advanced: { providerId: CLOUD_PROVIDER_ID }, fallbacks: [] });
    expect(state.config.limits).toMatchObject({ monthlySpend: null, dailySpend: null });

    const status = (await t.api<AssistantStatus>('GET', '/api/assistant/status')).body;
    expect(status).toMatchObject({ available: true, chat: true, cloudProvider: 'Homewick Cloud', cloud: { limited: false, message: null } });

    const { events } = await chat(t, 'Write a short poem about our cat');
    expect(textOf(events)).toBe('Hello from Homewick Cloud');
    expect(events.at(-1)?.type).toBe('done');

    const [sent] = gw.calls('/v1/messages');
    expect(sent.method).toBe('POST');
    expect(sent.headers['x-api-key']).toBe(TOKEN);
    expect(sent.headers['anthropic-version']).toBe('2023-06-01');
    expect(sent.headers.authorization).toBeUndefined();
    const body = JSON.parse(sent.body);
    expect(body.model).toBe('claude-cloud-test');
    expect(body.stream).toBe(true);
    expect(JSON.stringify(body)).not.toContain(ANTHROPIC_KEY);
    // Only text and client-defined tools: no prompt caching, betas or fallbacks, at the exact path.
    expect(sent.url).toBe('/v1/messages');
    expect(sent.headers['anthropic-beta']).toBeUndefined();
    expect(sent.body).not.toContain('cache_control');
    expect(body.betas).toBeUndefined();
    expect(body.fallbacks).toBeUndefined();
    expect(body.output_config).toBeUndefined();
    expect(body.tools.length).toBeGreaterThan(0);
    for (const tool of body.tools) expect(Object.keys(tool).sort()).toEqual(['description', 'input_schema', 'name']);
    // The model came from the gateway's model list, asked for with the same credential.
    const [models] = gw.calls('/v1/models');
    expect(models.headers['x-api-key']).toBe(TOKEN);
    expect(models.headers['anthropic-version']).toBe('2023-06-01');

    // Counted like any other request, at no cost to the household.
    const usage = assistantState(t.app).ember.usageSince('2000-01-01');
    expect(usage.find((u) => u.status === 'ok')).toMatchObject({ providerId: CLOUD_PROVIDER_ID, providerLabel: 'Homewick Cloud', model: 'claude-cloud-test', estimatedCost: 0, inputTokens: 42, outputTokens: 7 });
    // Nothing for Homewick Cloud is ever written to the providers table.
    expect((t.app.db.prepare('SELECT COUNT(*) AS n FROM ember_providers').get() as { n: number }).n).toBe(0);
  });

  it('uses the gateway’s model for a minute, then asks again', async () => {
    const { t, gw } = await cloudHousehold();
    const state = assistantState(t.app);
    let now = Date.parse('2026-12-09T12:00:00Z');
    state.now = () => new Date(now);
    await chat(t, 'Write a short poem about our cat');
    await chat(t, 'Write a short poem about our dog');
    expect(gw.calls('/v1/models')).toHaveLength(1);
    now += GATEWAY_CACHE_MS + 1;
    gw.models = { status: 200, body: { data: [{ id: 'claude-cloud-next' }] } };
    await chat(t, 'Write a short poem about our fish');
    expect(gw.calls('/v1/models')).toHaveLength(2);
    expect(gw.calls('/v1/messages').map((c) => JSON.parse(c.body).model)).toEqual(['claude-cloud-test', 'claude-cloud-test', 'claude-cloud-next']);
    // When the list cannot be had, the last model named is kept.
    now += GATEWAY_CACHE_MS + 1;
    gw.models = { status: 500, body: {} };
    await chat(t, 'Write a short poem about our hamster');
    expect(JSON.parse(gw.calls('/v1/messages').at(-1)!.body).model).toBe('claude-cloud-next');
  });

  it('never chats before the gateway has named a model', async () => {
    const { t, gw } = await cloudHousehold();
    gw.models = { status: 200, body: { data: [] } };
    const { events } = await chat(t, 'Write a short poem about our cat');
    expect(errorOf(events)).toBeTruthy();
    expect(gw.calls('/v1/messages')).toHaveLength(0);
  });

  it('copes with a whole JSON reply, tool calls included', async () => {
    const { t, gw } = await cloudHousehold();
    const message = (content: unknown[], stop: string) => ({ id: 'msg_j', type: 'message', role: 'assistant', model: 'claude-cloud-test', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 20, output_tokens: 5 } });
    gw.messages = [
      { status: 200, body: message([{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 'toolu_1', name: 'get_lists', input: {} }], 'tool_use') },
      { status: 200, body: message([{ type: 'text', text: 'You have one list.' }], 'end_turn') },
    ];
    const { events } = await chat(t, 'Write me a summary of our lists please');
    expect(textOf(events)).toContain('You have one list.');
    expect(events.at(-1)?.type).toBe('done');
    const second = JSON.parse(gw.calls('/v1/messages')[1].body);
    expect(JSON.stringify(second.messages)).toContain('toolu_1');
    // The conversion on its own.
    expect(messageToEvents(message([{ type: 'text', text: 'Hi' }], 'end_turn'))).toContain('"text_delta"');
  });

  it('tests the connection from the model list, without a chat message', async () => {
    const { t, gw } = await cloudHousehold();
    const state = assistantState(t.app);
    expect(await state.providers.test(state.ember.providers()[0]!)).toMatchObject({ ok: true, models: ['claude-cloud-test'] });
    for (const [method, url] of [['POST', `/api/admin/ember/providers/${CLOUD_PROVIDER_ID}/test`], ['POST', '/api/admin/ember/diagnostics'], ['GET', '/api/admin/ember/providers'], ['GET', `/api/admin/ember/providers/${CLOUD_PROVIDER_ID}/models`]] as const) {
      const res = await t.api(method, url);
      expect(res.status, url).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('claude-cloud-test');
    }
    expect(gw.calls('/v1/messages')).toHaveLength(0);
  });
});

describe('Homewick Cloud: what an admin cannot change', () => {
  it('refuses to add, change or remove providers', async () => {
    const { t } = await cloudHousehold();
    const add = await t.api('POST', '/api/admin/ember/providers', { kind: 'openai', apiKey: ANTHROPIC_KEY });
    expect(add.status).toBe(409);
    expect(add.body).toMatchObject({ error: 'managed_by_cloud' });
    expect((await t.api('POST', '/api/admin/ember/providers', { kind: 'homewick-cloud' })).status).toBe(409);
    for (const body of [{ label: 'Mine' }, { enabled: false }, { apiKey: ANTHROPIC_KEY }, { baseUrl: 'https://evil.example' }, { models: [{ id: 'claude-opus-5-5' }] }, { kind: 'anthropic' }]) {
      const res = await t.api('PUT', `/api/admin/ember/providers/${CLOUD_PROVIDER_ID}`, body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.body).toMatchObject({ error: 'managed_by_cloud' });
    }
    expect((await t.api('DELETE', `/api/admin/ember/providers/${CLOUD_PROVIDER_ID}`)).status).toBe(409);
    expect(assistantState(t.app).ember.providers()).toMatchObject([{ id: CLOUD_PROVIDER_ID, label: 'Homewick Cloud', enabled: true }]);
  });

  it('refuses a different model or spending limit, and keeps every other setting the household’s own', async () => {
    const { t } = await cloudHousehold();
    const { ember } = assistantState(t.app);
    const current = (await t.api<EmberAdminState>('GET', '/api/admin/ember')).body.config;
    const put = (change: (c: EmberConfig) => EmberConfig) => t.api('PUT', '/api/admin/ember/config', change(structuredClone(current)));

    const refused: [string, (c: EmberConfig) => EmberConfig][] = [
      ['another model', (c) => ({ ...c, routing: { ...c.routing, economy: { providerId: CLOUD_PROVIDER_ID, model: 'claude-opus-5-5' } } })],
      ['no model', (c) => ({ ...c, routing: { ...c.routing, advanced: null } })],
      ['another provider', (c) => ({ ...c, routing: { ...c.routing, economy: { providerId: 'elsewhere', model: 'm' } } })],
      ['a fallback', (c) => ({ ...c, routing: { ...c.routing, fallbacks: [{ providerId: CLOUD_PROVIDER_ID, model: c.routing.economy!.model }] } })],
      ['a monthly spending limit', (c) => ({ ...c, limits: { ...c.limits, monthlySpend: 1000 } })],
      ['a daily spending limit', (c) => ({ ...c, limits: { ...c.limits, dailySpend: 0 } })],
    ];
    for (const [what, change] of refused) {
      const res = await put(change);
      expect(res.status, what).toBe(409);
      expect(res.body, what).toMatchObject({ error: 'managed_by_cloud' });
    }

    // Stricter limits and everything else are still the household's.
    const ok = await put((c) => ({ ...c, routing: { ...c.routing, builtInFirst: false }, limits: { ...c.limits, memberDailyMessages: 5, maxOutputTokens: 800 }, tools: { ...c.tools, money: true } }));
    expect(ok.status).toBe(200);
    const saved = ember.config();
    expect(saved.routing.builtInFirst).toBe(false);
    expect(saved.limits.memberDailyMessages).toBe(5);
    expect(saved.tools.money).toBe(true);
    expect(saved.routing.economy?.providerId).toBe(CLOUD_PROVIDER_ID);
    // The stored self-hosted routing and limits were not overwritten with Homewick Cloud's.
    const stored = JSON.parse((t.app.db.prepare("SELECT value FROM ember_settings WHERE key = 'config'").get() as { value: string }).value) as EmberConfig;
    expect(stored.routing.economy).toBeNull();
    expect(stored.limits.monthlySpend).toBeNull();
  });

  it('keeps local message limits as an extra, stricter cap', async () => {
    const { t, gw } = await cloudHousehold();
    const current = (await t.api<EmberAdminState>('GET', '/api/admin/ember')).body.config;
    expect((await t.api('PUT', '/api/admin/ember/config', { ...current, limits: { ...current.limits, memberDailyMessages: 1 } })).status).toBe(200);
    expect(textOf((await chat(t, 'Write a short poem about our cat')).events)).toBe('Hello from Homewick Cloud');
    expect(textOf((await chat(t, 'Write another poem about the dog')).events)).toMatch(/You've used today's AI messages/);
    expect(gw.calls('/v1/messages')).toHaveLength(1);
  });
});

describe('Homewick Cloud: the allowance', () => {
  it('is fetched with the credential, cached for a minute, and only for admins', async () => {
    const { t, gw } = await cloudHousehold();
    const state = assistantState(t.app);
    let now = Date.parse('2026-12-09T12:00:00Z');
    state.now = () => new Date(now);

    const first = await t.api<EmberCloudAllowance>('GET', '/api/admin/ember/allowance');
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      available: true,
      message: null,
      model: null,
      status: 'ok',
      periodStart: '2026-12-01T00:00:00.000Z',
      periodEnd: '2027-01-01T00:00:00.000Z',
      unit: 'tokens',
      limit: 1_000_000,
      used: 250_000,
      remaining: 750_000,
    });
    expect(first.body).not.toHaveProperty('plan');
    await t.api('GET', '/api/admin/ember/allowance');
    now += GATEWAY_CACHE_MS - 1000;
    await t.api('GET', '/api/admin/ember/allowance');
    expect(gw.calls('/v1/allowance')).toHaveLength(1);
    now += 2000;
    gw.allowance = { status: 200, body: { ...ALLOWANCE, household: { ...ALLOWANCE.household, used: 260_000, remaining: 740_000 } } };
    expect((await t.api<EmberCloudAllowance>('GET', '/api/admin/ember/allowance')).body.remaining).toBe(740_000);
    expect(gw.calls('/v1/allowance')).toHaveLength(2);

    const adult = await t.addMember({ name: 'Jo' });
    expect((await t.app.inject({ method: 'GET', url: '/api/admin/ember/allowance', headers: { cookie: adult.cookie } })).statusCode).toBe(403);
  });

  it.each([
    ['not JSON', { status: 200, body: '<html>oops</html>' }],
    ['a missing field', { status: 200, body: { ...ALLOWANCE, household: undefined } }],
    ['an unknown status', { status: 200, body: { ...ALLOWANCE, status: 'maybe' } }],
    ['a bad date', { status: 200, body: { ...ALLOWANCE, period: { start: 'soon', end: 'later' } } }],
    ['a server error', { status: 502, body: { type: 'error', error: { type: 'api_error', message: 'down' } } }],
  ])('says it is unavailable, rather than failing, on %s', async (_what, reply) => {
    const { t, gw } = await cloudHousehold();
    gw.allowance = reply as Reply;
    const res = await t.api<EmberCloudAllowance>('GET', '/api/admin/ember/allowance');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ available: false, message: 'Allowance unavailable right now.', model: null, remaining: null });
    // Chat still works.
    expect(textOf((await chat(t, 'Write a short poem about our cat')).events)).toBe('Hello from Homewick Cloud');
  });

  it('is optional: a gateway without it is managed by Homewick Cloud, with no figures', async () => {
    const { t, gw } = await cloudHousehold();
    for (const status of [404, 405]) {
      assistantState(t.app).cloud!['allowances'].invalidate();
      gw.allowance = { status, body: { type: 'error', error: { type: 'not_found_error', message: 'Not found' } } };
      const res = await t.api<EmberCloudAllowance>('GET', '/api/admin/ember/allowance');
      expect(res.body).toMatchObject({ available: false, message: "Your household's AI allowance is managed by Homewick Cloud.", model: null, remaining: null, periodEnd: null });
    }
    expect((await t.api<AssistantStatus>('GET', '/api/assistant/status')).body.cloud).toEqual({ limited: false, message: null });
    expect(textOf((await chat(t, 'Write a short poem about our cat')).events)).toBe('Hello from Homewick Cloud');
  });

  it('says so when the gateway turns down the credential', async () => {
    const { t, gw } = await cloudHousehold();
    gw.allowance = { status: 403, body: { type: 'error', error: { type: 'permission_error', message: 'suspended' } } };
    const res = await t.api<EmberCloudAllowance>('GET', '/api/admin/ember/allowance');
    expect(res.body).toMatchObject({ available: false, message: "Ember isn't available just now. If it goes on, contact Homewick support." });
  });

  it('tells members when the household allowance is used up', async () => {
    const { t, gw } = await cloudHousehold();
    gw.allowance = { status: 200, body: { ...ALLOWANCE, status: 'limited', household: { ...ALLOWANCE.household, used: 1_000_000, remaining: 0 } } };
    await assistantState(t.app).cloud!.allowance();
    const adult = await t.addMember({ name: 'Jo' });
    const status = (await t.app.inject({ method: 'GET', url: '/api/assistant/status', headers: { cookie: adult.cookie } })).json() as AssistantStatus;
    expect(status.cloud).toEqual({ limited: true, message: "This month's Ember allowance has been used. It resets on 1 January." });
  });
});

describe('Homewick Cloud: limits reached', () => {
  const limit = (scope: 'household' | 'global', resetsAt: string | null = '2027-01-01T00:00:00Z'): Reply => ({
    status: 429,
    body: { type: 'error', error: { type: 'usage_limit_exceeded', message: 'Limit reached for this period.', scope, resets_at: resetsAt } },
  });

  it('says when the household allowance is used up and when it resets, without asking again', async () => {
    const { t, gw } = await cloudHousehold();
    assistantState(t.app).now = () => new Date('2026-12-09T12:00:00Z'); // before the reset: after it, the limit is over
    gw.messages = [limit('household')];
    const { events } = await chat(t, 'Write a short poem about our cat');
    expect(errorOf(events)).toBe("This month's Ember allowance has been used. It resets on 1 January.");
    // Not retried: neither by Ember nor by the SDK.
    expect(gw.calls('/v1/messages')).toHaveLength(1);
    const status = (await t.api<AssistantStatus>('GET', '/api/assistant/status')).body;
    expect(status.cloud).toEqual({ limited: true, message: "This month's Ember allowance has been used. It resets on 1 January." });
    // The provider is marked, and nothing records the gateway's own words.
    const provider = assistantState(t.app).ember.providers()[0]!;
    expect(provider.healthStatus).toBe('warning');
  });

  it('treats any 429 as the allowance used up, reading only what is well formed', async () => {
    const { t, gw } = await cloudHousehold();
    const cases: [Reply, string][] = [
      [{ status: 429, body: '' }, "This month's Ember allowance has been used."],
      [{ status: 429, body: { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } } }, 'slow down.'],
      [{ status: 429, body: { error: { message: 'Your household has used its AI allowance for December.' } } }, 'Your household has used its AI allowance for December.'],
      [{ status: 429, body: { error: { message: 'See <a href="https://x.example">here</a>', resets_at: 'next week' } } }, "This month's Ember allowance has been used."],
      [{ status: 429, body: { error: { message: 'Used up', resets_at: '2027-01-01T00:00:00Z' } } }, "This month's Ember allowance has been used. It resets on 1 January."],
    ];
    for (const [reply, expected] of cases) {
      gw.messages = [reply];
      expect(errorOf((await chat(t, 'Write a short poem about our cat')).events)).toBe(expected);
    }
    expect(gw.calls('/v1/messages')).toHaveLength(cases.length);
  });

  it('uses the allowance period when the gateway gives no reset time', async () => {
    const { t, gw } = await cloudHousehold();
    await t.api('GET', '/api/admin/ember/allowance');
    gw.messages = [limit('household', null)];
    expect(errorOf((await chat(t, 'Write a short poem about our cat')).events)).toBe("This month's Ember allowance has been used. It resets on 1 January.");
  });

  it('says Homewick Cloud is busy when its overall limit is reached', async () => {
    const { t, gw } = await cloudHousehold();
    gw.messages = [limit('global')];
    expect(errorOf((await chat(t, 'Write a short poem about our cat')).events)).toBe('Ember is busy just now. Try again later.');
    expect(gw.calls('/v1/messages')).toHaveLength(1);
    expect((await t.api<AssistantStatus>('GET', '/api/assistant/status')).body.cloud?.limited).toBe(false);
  });

  it.each([401, 403])('explains a turned-down credential (%i)', async (status) => {
    const { t, gw } = await cloudHousehold();
    gw.messages = [{ status, body: { type: 'error', error: { type: status === 401 ? 'authentication_error' : 'permission_error', message: 'Household suspended' } } }];
    const message = errorOf((await chat(t, 'Write a short poem about our cat')).events);
    expect(message).toBe("Ember isn't available just now. If it goes on, a family admin can contact Homewick support.");
    expect(gw.calls('/v1/messages')).toHaveLength(1);
  });

  it.each([500, 502, 503, 529])('asks once when the gateway fails (%i), because each try may be charged', async (status) => {
    const { t, gw } = await cloudHousehold();
    gw.messages = Array.from({ length: 8 }, () => ({ status, headers: { 'retry-after-ms': '1' }, body: { type: 'error', error: { type: 'api_error', message: 'oops' } } }));
    expect(errorOf((await chat(t, 'Write a short poem about our cat')).events)).toBe("Ember can't chat just now. Try again in a moment.");
    expect(gw.calls('/v1/messages')).toHaveLength(1);
    // Asking again is the person's choice, and works.
    gw.messages = [];
    expect(textOf((await chat(t, 'Write a short poem about our cat')).events)).toBe('Hello from Homewick Cloud');
  });
});

describe('Homewick Cloud: the credential never leaves the server', () => {
  it('is in no response, log, database row, export or backup', async () => {
    const { t, gw } = await cloudHousehold();
    const logs = captureLogs(t);
    const adult = await t.addMember({ name: 'Jo' });
    const bodies: string[] = [];
    const get = async (url: string, cookie = t.cookie) => bodies.push((await t.app.inject({ method: 'GET', url, headers: { cookie } })).body);

    // A good chat, then each kind of refusal, and a gateway that echoes the credential back in its error.
    bodies.push((await chat(t, 'Write a short poem about our cat')).raw);
    const failing = (status: number, type: string, message: string): Reply => ({ status, headers: { 'retry-after-ms': '1' }, body: { type: 'error', error: { type, message } } });
    for (const replies of [
      [failing(429, 'usage_limit_exceeded', `limit for ${TOKEN}`)],
      [{ status: 429, body: { type: 'error', error: { type: 'usage_limit_exceeded', message: `busy ${TOKEN}`, scope: 'global', resets_at: null } } }],
      [{ status: 429, body: { error: { message: `Allowance used for ${TOKEN.slice(-12)}` } } }],
      [failing(401, 'authentication_error', `bad key ${TOKEN}`)],
      [failing(400, 'invalid_request_error', `bad request ${TOKEN}`)],
      Array.from({ length: 8 }, () => failing(500, 'api_error', `oops ${TOKEN}`)),
    ] as Reply[][]) {
      gw.messages = [...replies];
      bodies.push((await chat(t, 'Write a short poem about our cat')).raw);
    }
    // A reply that repeats the credential is held back by the output check.
    gw.messages = [{ status: 200, text: `My key is ${TOKEN}` }];
    bodies.push((await chat(t, 'Write a short poem about our dog')).raw);

    gw.allowance = { status: 403, body: { type: 'error', error: { type: 'permission_error', message: `no ${TOKEN}` } } };
    gw.models = { status: 403, body: { type: 'error', error: { type: 'permission_error', message: `no ${TOKEN}` } } };
    assistantState(t.app).cloud!['models'].invalidate();
    for (const url of ['/api/admin/ember', '/api/admin/ember/providers', '/api/admin/ember/allowance', '/api/admin/ember/usage', '/api/admin/ember/activity', '/api/assistant/status', '/api/settings', '/api/admin/integrations', '/api/activity', `/api/admin/ember/providers/${CLOUD_PROVIDER_ID}/models`]) {
      await get(url);
    }
    await get('/api/assistant/status', adult.cookie);
    await get('/api/admin/ember', adult.cookie);
    bodies.push((await t.app.inject({ method: 'POST', url: '/api/admin/ember/diagnostics', headers: { cookie: t.cookie } })).body);
    bodies.push((await t.app.inject({ method: 'POST', url: `/api/admin/ember/providers/${CLOUD_PROVIDER_ID}/test`, headers: { cookie: t.cookie } })).body);
    bodies.push((await t.app.inject({ method: 'PUT', url: `/api/admin/ember/providers/${CLOUD_PROVIDER_ID}`, headers: { cookie: t.cookie }, payload: { label: 'x' } })).body);

    for (const b of bodies) {
      expect(b).not.toContain(TOKEN);
      expect(b).not.toContain(TOKEN.slice(-12));
    }
    expect(gw.calls('/v1/messages').length).toBeGreaterThan(5);
    for (const line of logs) expect(line).not.toContain(TOKEN);

    // The database, an export and a backup.
    const db = t.app.db;
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
    for (const table of tables) expect(JSON.stringify(db.prepare(`SELECT * FROM "${table}"`).all()), table).not.toContain(TOKEN);
    const exported = await downloadExport(t.app, t.cookie);
    expect(exported.statusCode).toBe(200);
    expect(zlib.gunzipSync(exported.rawPayload).toString('latin1')).not.toContain(TOKEN);
    const backup = await t.app.inject({ method: 'POST', url: '/api/admin/backups/run', headers: { cookie: t.cookie } });
    expect(backup.statusCode).toBe(200);
    // The backup runs in the background: wait for it to be verified.
    for (let i = 0; i < 200; i++) {
      const overview = (await t.api<{ running: string | null; lastVerified: unknown }>('GET', '/api/admin/backups')).body;
      if (!overview.running) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect((await t.api<{ lastVerified: unknown }>('GET', '/api/admin/backups')).body.lastVerified).toBeTruthy();
    const files = (fs.readdirSync(t.app.config.dataDir, { recursive: true }) as string[]).map((f) => path.join(t.app.config.dataDir, f)).filter((f) => fs.statSync(f).isFile());
    expect(files.some((f) => f.endsWith('homewick.db'))).toBe(true);
    for (const f of files) expect(fs.readFileSync(f).toString('latin1'), f).not.toContain(TOKEN);
  });
});

describe('Self-hosted Ember is unchanged', () => {
  it('has no managed provider, every provider kind, its own limits and no allowance', async () => {
    t = await createTestApp();
    const state = (await t.api<EmberAdminState>('GET', '/api/admin/ember')).body;
    expect(state.managed).toBe(false);
    expect(state.providers).toEqual([]);
    expect(state.catalog.map((c) => c.kind)).toEqual(['openai', 'anthropic', 'gemini', 'deepseek', 'groq', 'openrouter', 'ollama', 'lmstudio', 'custom']);
    expect(assistantState(t.app).cloud).toBeNull();
    // The managed kind cannot be added by hand.
    expect((await t.api('POST', '/api/admin/ember/providers', { kind: 'homewick-cloud' })).status).toBe(400);
    expect((await t.api('GET', '/api/admin/ember/allowance')).status).toBe(404);
    expect((await t.api<AssistantStatus>('GET', '/api/assistant/status')).body).not.toHaveProperty('cloud');
    // Providers, models and spending limits are the admin's to set.
    const p = await t.api<EmberProvider>('POST', '/api/admin/ember/providers', { kind: 'anthropic', apiKey: ANTHROPIC_KEY, models: [{ id: 'claude-sonnet-5-5', inputPricePerMillion: 3, outputPricePerMillion: 15 }] });
    expect(p.status).toBe(200);
    const config = state.config;
    const ref = { providerId: p.body.id, model: 'claude-sonnet-5-5' };
    const saved = await t.api<EmberConfig>('PUT', '/api/admin/ember/config', { ...config, routing: { ...config.routing, economy: ref, advanced: ref }, limits: { ...config.limits, monthlySpend: 10 } });
    expect(saved.status).toBe(200);
    expect(assistantState(t.app).ember.config()).toMatchObject({ routing: { economy: ref }, limits: { monthlySpend: 10 } });
    expect((await t.api('DELETE', `/api/admin/ember/providers/${p.body.id}`)).status).toBe(200);
  });

  it('ignores the gateway in demo mode, which never talks to the outside world', async () => {
    const { gatewayOf } = await import('./providers/cloud.js');
    expect(gatewayOf({ config: { demo: true, aiGateway: { url: 'https://ai.homewick.example', token: TOKEN } } } as never)).toBeNull();
    expect(gatewayOf({ config: { demo: false, aiGateway: { url: 'https://ai.homewick.example', token: TOKEN } } } as never)).toEqual({ url: 'https://ai.homewick.example', token: TOKEN });
  });
});
