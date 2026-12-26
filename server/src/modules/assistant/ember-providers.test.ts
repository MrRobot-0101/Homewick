import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import type { EmberProvider } from '@homewick/shared';
import { setOutboundTransport } from '../../core/outbound.js';
import { agreeToEmber, createTestApp, type TestApp } from '../../test/helpers.js';
import { buildApp } from '../../app.js';
import type { LlmClientFactory, LlmMessage } from './model.js';
import { route } from './routing.js';
import { assistantState } from './state.js';
import { checkEndpoint, isHouseholdAddress, scrub } from './providers/endpoint.js';
import { fromAnthropicError } from './providers/anthropic.js';
import { GeminiAdapter } from './providers/gemini.js';
import { OpenAiCompatAdapter, toOpenAiMessages } from './providers/openai-compat.js';
import { ProviderError, type ChatRequest, type ProviderAdapter } from './providers/types.js';
import type { ProviderRow } from './ember-store.js';

const KEY = 'sk-test-abcdefghijklmnop1234';

const request = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  model: 'some-model',
  system: { stable: 'You are Ember.', context: 'Today is Monday.' },
  messages: [{ role: 'user', text: 'Hello' }],
  tools: [{ name: 'get_lists', description: 'Lists', schema: { type: 'object', properties: {} } }],
  maxOutputTokens: 500,
  signal: new AbortController().signal,
  ...over,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sse = (events: unknown[]) =>
  new Response(events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });

function mockFetch(...responses: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal('fetch', fn);
  // Local and custom servers are reached through the guarded outbound request instead.
  setOutboundTransport((url, init) => fn(url.toString(), init));
  return calls;
}

const openai = (over: Partial<ConstructorParameters<typeof OpenAiCompatAdapter>[0]> = {}) =>
  new OpenAiCompatAdapter({ kind: 'openai', location: 'cloud', baseUrl: '', apiKey: KEY, timeoutMs: 5000, ...over });

afterEach(() => {
  vi.unstubAllGlobals();
  setOutboundTransport(null);
});

describe('OpenAI-compatible adapter', () => {
  it('sends a whole request and reads tool calls and usage', async () => {
    const calls = mockFetch(
      json({
        choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_lists', arguments: '{"a":1}' } }] }, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 120, completion_tokens: 8 },
      }),
    );
    const result = await openai().chat(request());
    expect(calls[0].url).toBe('https://api.openai.com/v1/chat/completions');
    expect(calls[0].init.redirect).toBe('error');
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.max_completion_tokens).toBeGreaterThan(0);
    expect(body.max_tokens).toBeUndefined();
    expect(body.messages[0]).toEqual({ role: 'system', content: 'You are Ember.\n\nToday is Monday.' });
    expect(body.tools[0].function.name).toBe('get_lists');
    expect(result).toEqual({ text: '', toolCalls: [{ id: 'c1', name: 'get_lists', input: { a: 1 } }], stop: 'tool_use', usage: { inputTokens: 120, outputTokens: 8 } });
  });

  it('streams text, assembles tool-call fragments and takes usage from the last chunk', async () => {
    mockFetch(
      sse([
        { choices: [{ delta: { content: 'Hi ' } }] },
        { choices: [{ delta: { content: 'there', tool_calls: [{ index: 0, id: 'c9', function: { name: 'get_', arguments: '{"x"' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'lists', arguments: ':2}' } }] }, finish_reason: 'tool_calls' }] },
        { choices: [], usage: { prompt_tokens: 50, completion_tokens: 5 } },
        '[DONE]',
      ]),
    );
    const deltas: string[] = [];
    const result = await openai().chat(request(), (d) => deltas.push(d));
    expect(deltas).toEqual(['Hi ', 'there']);
    expect(result.toolCalls).toEqual([{ id: 'c9', name: 'get_lists', input: { x: 2 } }]);
    expect(result.usage).toEqual({ inputTokens: 50, outputTokens: 5 });
  });

  it('sends no tools to a model the admin marked as without tool calling', async () => {
    const calls = mockFetch(json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
    const result = await openai({ modelCaps: () => ({ tools: false }) }).chat(request());
    expect(JSON.parse(String(calls[0].init.body)).tools).toBeUndefined();
    expect(result.usage).toBeNull(); // not reported: estimated later, never assumed
  });

  it('reads the cost OpenRouter reports', async () => {
    const calls = mockFetch(json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.0004 } }));
    const result = await openai({ kind: 'openrouter' }).chat(request());
    // Other compatible servers keep the older name for the reply limit.
    expect(JSON.parse(String(calls[0].init.body)).max_tokens).toBeGreaterThan(0);
    expect(calls[0].url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(JSON.parse(String(calls[0].init.body)).usage).toEqual({ include: true });
    expect(result.usage?.reportedCostUsd).toBe(0.0004);
  });

  it('maps errors and never repeats the key', async () => {
    mockFetch(json({ error: { message: `Incorrect API key provided: ${KEY}` } }, 401));
    const err = await openai()
      .chat(request())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).code).toBe('auth');
    expect((err as ProviderError).retryable).toBe(false);
    expect(String((err as Error).message)).not.toContain(KEY);

    mockFetch(json({ error: { message: `bad thing for ${KEY}` } }, 400));
    const bad = (await openai()
      .chat(request())
      .catch((e: unknown) => e)) as ProviderError;
    expect(bad.code).toBe('bad_request');
    expect(bad.message).not.toContain(KEY);
    expect(scrub(`token_${'a'.repeat(20)}`, [])).toBe('[key]');
  });

  it('marks busy and server errors as worth a retry', async () => {
    mockFetch(json({}, 429));
    expect(((await openai().chat(request()).catch((e) => e)) as ProviderError).retryable).toBe(true);
    mockFetch(json({}, 503));
    expect(((await openai().chat(request()).catch((e) => e)) as ProviderError).code).toBe('server');
  });

  it('only offers moderation where the provider has it', async () => {
    const groq = openai({ kind: 'groq' });
    await expect(groq.moderate(groq ? 'x' : '', new AbortController().signal)).rejects.toMatchObject({ code: 'unsupported' });
    mockFetch(json({ results: [{ flagged: true, categories: { violence: true, sexual: false } }] }));
    expect(await openai().moderate('text', new AbortController().signal)).toEqual({ flagged: true, categories: ['violence'] });
  });

  it('replays tool results in the OpenAI shape', () => {
    const out = toOpenAiMessages({ stable: 'S', context: 'C' }, [
      { role: 'user', text: 'Q' },
      { role: 'assistant', text: '', toolCalls: [{ id: 't1', name: 'get_lists', input: {} }] },
      { role: 'tool', results: [{ id: 't1', name: 'get_lists', content: 'nope', isError: true }] },
    ]);
    expect(out[2]).toMatchObject({ role: 'assistant', content: null, tool_calls: [{ id: 't1' }] });
    expect(out[3]).toEqual({ role: 'tool', tool_call_id: 't1', content: '{"error":"nope"}' });
  });
});

describe('Local and custom endpoints', () => {
  const local = (baseUrl: string, extra: Partial<ConstructorParameters<typeof OpenAiCompatAdapter>[0]> = {}) =>
    openai({ kind: 'ollama', location: 'local', baseUrl, apiKey: '', ...extra });

  it('talks to a model on the household network', async () => {
    const calls = mockFetch(json({ data: [{ id: 'llama-small' }, { id: 'a-model' }] }));
    expect(await local('http://192.168.1.20:11434/v1').listModels(new AbortController().signal)).toEqual(['a-model', 'llama-small']);
    expect(calls[0].url).toBe('http://192.168.1.20:11434/v1/models');
    expect((calls[0].init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it.each([
    ['a public address', 'http://8.8.8.8/v1'],
    ['cloud metadata', 'http://169.254.169.254/latest'],
    ['a link-local IPv6 address', 'http://[fe80::1]/v1'],
    ['a name that points outside the house', 'http://models.example.test/v1'],
  ])('refuses %s for a local provider, before sending anything', async (_label, url) => {
    const calls = mockFetch();
    const err = (await local(url, { resolve: async () => ['93.184.216.34'] })
      .chat(request())
      .catch((e) => e)) as ProviderError;
    expect(err.code).toBe('unsafe_endpoint');
    expect(calls).toHaveLength(0);
  });

  it('refuses Homewick itself and addresses carrying credentials', async () => {
    await expect(checkEndpoint({ kind: 'ollama', location: 'local', baseUrl: 'http://127.0.0.1:3000/v1', ownPort: 3000 })).rejects.toThrow(/Homewick itself/);
    await expect(checkEndpoint({ kind: 'ollama', location: 'local', baseUrl: 'http://user:pw@192.168.1.2/v1' })).rejects.toThrow(/key box/);
    await expect(checkEndpoint({ kind: 'ollama', location: 'local', baseUrl: 'file:///etc/passwd' })).rejects.toThrow(/http and https/);
  });

  it('needs https and a public address for a custom cloud provider', async () => {
    await expect(checkEndpoint({ kind: 'custom', location: 'cloud', baseUrl: 'http://api.example.test/v1' })).rejects.toThrow(/https/);
    await expect(checkEndpoint({ kind: 'custom', location: 'cloud', baseUrl: 'https://api.example.test/v1', resolve: async () => ['10.0.0.5'] })).rejects.toThrow(
      /public address/,
    );
    await expect(checkEndpoint({ kind: 'custom', location: 'cloud', baseUrl: 'https://api.example.test/v1', resolve: async () => ['93.184.216.34'] })).resolves.toBeInstanceOf(URL);
  });

  it('never lets a catalogue cloud provider be pointed elsewhere', async () => {
    const url = await checkEndpoint({ kind: 'openai', location: 'cloud', baseUrl: 'http://192.168.1.5/v1' });
    expect(url.origin).toBe('https://api.openai.com');
  });

  it('knows which addresses are the household’s', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.0.9', '100.64.1.1', '::1', 'fd00::5']) expect(isHouseholdAddress(ip)).toBe(true);
    for (const ip of ['8.8.8.8', '169.254.169.254', 'fe80::1', '0.0.0.0', '172.32.0.1']) expect(isHouseholdAddress(ip)).toBe(false);
  });
});

describe('Gemini adapter', () => {
  const gemini = () => new GeminiAdapter({ apiKey: KEY, timeoutMs: 5000 });

  it('keeps the key in a header and reads function calls and thinking tokens', async () => {
    const calls = mockFetch(
      json({
        candidates: [{ content: { parts: [{ text: 'Checking.' }, { functionCall: { name: 'get_lists', args: { a: 1 } } }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 6, thoughtsTokenCount: 4 },
      }),
    );
    const result = await gemini().chat(request({ model: 'gemini-test' }));
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent');
    expect(calls[0].url).not.toContain(KEY);
    expect((calls[0].init.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    expect(result.text).toBe('Checking.');
    expect(result.toolCalls).toMatchObject([{ name: 'get_lists', input: { a: 1 } }]);
    expect(result.usage).toEqual({ inputTokens: 40, outputTokens: 10 });
  });

  it('sends a function call back with the signature it came with', async () => {
    const called = { functionCall: { name: 'get_lists', args: {}, id: 'fc1' }, thoughtSignature: 'c2lnbmF0dXJl' };
    const calls = mockFetch(json({ candidates: [{ content: { parts: [called] }, finishReason: 'STOP' }] }), json({ candidates: [{ content: { parts: [{ text: 'Done.' }] }, finishReason: 'STOP' }] }));
    const first = await gemini().chat(request({ model: 'gemini-test' }));
    await gemini().chat(
      request({
        model: 'gemini-test',
        messages: [
          { role: 'user', text: 'Lists?' },
          { role: 'assistant', text: first.text, toolCalls: first.toolCalls, raw: first.raw },
          { role: 'tool', results: [{ id: 'fc1', name: 'get_lists', content: '{}', isError: false }] },
        ],
      }),
    );
    const { contents } = JSON.parse(String(calls[1].init.body));
    expect(contents[1]).toEqual({ role: 'model', parts: [called] });
    expect(contents[2].parts[0].functionResponse.id).toBe('fc1');
  });

  it('refuses a model name that would change the address', async () => {
    const calls = mockFetch();
    await expect(gemini().chat(request({ model: '../files?x=1' }))).rejects.toBeInstanceOf(ProviderError);
    expect(calls).toHaveLength(0);
  });

  it('treats a blocked prompt as a refusal', async () => {
    mockFetch(json({ promptFeedback: { blockReason: 'SAFETY' }, candidates: [] }));
    expect((await gemini().chat(request({ model: 'gemini-test' }))).stop).toBe('refusal');
  });
});

/* ─────────────── The provider service, on a real app ─────────────── */

function scripted(replies: (string | Error)[]): { factory: LlmClientFactory; keys: string[] } {
  const keys: string[] = [];
  const factory: LlmClientFactory = (apiKey) => {
    keys.push(apiKey);
    return {
      stream() {
        const next = replies.shift();
        const listeners: ((d: string) => void)[] = [];
        return {
          onText: (l) => void listeners.push(l),
          async finalMessage() {
            if (!next) throw new Error('script exhausted');
            if (next instanceof Error) throw next;
            for (const l of listeners) l(next);
            return {
              id: 'm',
              type: 'message',
              role: 'assistant',
              model: 'x',
              content: [{ type: 'text', text: next, citations: null }],
              stop_reason: 'end_turn',
              stop_sequence: null,
              usage: { input_tokens: 30, output_tokens: 4, cache_read_input_tokens: 10, cache_creation_input_tokens: 0 },
            } as unknown as LlmMessage;
          },
        };
      },
    };
  };
  return { factory, keys };
}

describe('Provider service', () => {
  let t: TestApp;
  afterEach(async () => {
    await t?.close();
  });

  const add = (over: Partial<ProviderRow>) =>
    assistantState(t.app).ember.insertProvider({
      kind: 'ollama',
      label: 'Box',
      location: 'local',
      baseUrl: 'http://192.168.1.20:11434/v1',
      apiKey: '',
      enabled: true,
      timeoutSeconds: 30,
      requestsPerMinute: 20,
      retries: 1,
      models: [{ id: 'm', label: 'm', inputPricePerMillion: null, outputPricePerMillion: null, tools: true, contextTokens: null }],
      ...over,
    });

  it('never falls back from a local model to a cloud one, and skips cloud when cloud is off', async () => {
    t = await createTestApp();
    const { providers } = assistantState(t.app);
    const local = add({});
    const local2 = add({ label: 'Box 2', baseUrl: 'http://10.0.0.4:1234/v1', kind: 'lmstudio' });
    const cloud = add({ kind: 'openai', location: 'cloud', baseUrl: '', apiKey: KEY, label: 'OpenAI' });
    const off = add({ label: 'Off', enabled: false });
    const ref = (p: ProviderRow) => ({ providerId: p.id, model: 'm' });

    const fromLocal = providers.chain(ref(local), [ref(cloud), ref(off), ref(local2), ref(local)], true);
    expect(fromLocal.map((c) => c.row.label)).toEqual(['Box', 'Box 2']);

    const fromCloud = providers.chain(ref(cloud), [ref(local)], true);
    expect(fromCloud.map((c) => c.row.label)).toEqual(['OpenAI', 'Box']);

    expect(providers.chain(ref(cloud), [ref(local)], false).map((c) => c.row.label)).toEqual(['Box']);
    expect(providers.chain(null, [], true)).toEqual([]);
  });

  it('keeps to local models when the chosen local one is switched off', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    const off = add({ label: 'Off', enabled: false });
    const local = add({});
    const cloud = add({ kind: 'openai', location: 'cloud', baseUrl: '', apiKey: KEY, label: 'OpenAI' });
    const ref = (p: ProviderRow) => ({ providerId: p.id, model: 'm' });
    expect(state.providers.chain(ref(off), [ref(cloud), ref(local)], true).map((c) => c.row.label)).toEqual(['Box']);

    const asked = (advanced: ProviderRow) => {
      const config = state.ember.config();
      const changed = { ...config, routing: { ...config.routing, mode: 'auto' as const, economy: ref(off), advanced: ref(advanced), fallbacks: [] } };
      return route(state.providers, changed, 'Hello', true).calls.map((c) => c.row.label);
    };
    // The other tier answers only when its model is local too.
    expect(asked(cloud)).toEqual([]);
    expect(asked(local)).toEqual(['Box']);
  });

  it('asks a paid service again only when it said it could not take the request', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    const row = add({ kind: 'openai', location: 'cloud', baseUrl: '', apiKey: KEY, label: 'OpenAI', retries: 2 });
    (state.providers as unknown as { deps: { sleep: (ms: number) => Promise<void> } }).deps.sleep = async () => undefined;
    let n = 0;
    const tries = async (error: ProviderError) => {
      n = 0;
      const adapter: ProviderAdapter = {
        kind: 'openai',
        location: 'cloud',
        capabilities: () => ({ tools: true, streaming: true, structuredOutput: false, usage: true, moderation: false, contextTokens: null }),
        async chat() {
          n++;
          throw error;
        },
      };
      await expect(state.providers.call({ row, model: 'm', adapter, capabilities: adapter.capabilities('m') }, request())).rejects.toBe(error);
      return n;
    };
    // The request may have been worked on and charged.
    expect(await tries(new ProviderError('timeout', 'slow'))).toBe(1);
    expect(await tries(new ProviderError('timeout', 'slow', 408))).toBe(1);
    expect(await tries(new ProviderError('server', 'unreadable'))).toBe(1);
    // The connection failed with nothing of the answer: one more try, however many the provider allows.
    expect(await tries(new ProviderError('unreachable', 'Could not reach the provider.'))).toBe(2);
    // The connection dropped part-way through an answer: not again.
    expect(await tries(Object.assign(new ProviderError('unreachable', 'dropped'), { retry: false }))).toBe(1);
    // Turned away, or failed at the provider.
    expect(await tries(new ProviderError('rate_limited', 'busy', 429))).toBe(3);
    expect(await tries(new ProviderError('server', 'oops', 503))).toBe(3);
  });

  it('knows a connection that was never made from an answer that stopped part-way', () => {
    expect(fromAnthropicError(new Anthropic.APIConnectionError({ message: 'getaddrinfo EAI_AGAIN' })).retryable).toBe(true);
    expect(fromAnthropicError(new Error('terminated'))).toMatchObject({ code: 'unreachable', retry: false });
  });

  it('retries a busy provider once, then records its health', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    const row = add({ retries: 1 });
    let n = 0;
    const adapter: ProviderAdapter = {
      kind: 'ollama',
      location: 'local',
      capabilities: () => ({ tools: true, streaming: true, structuredOutput: false, usage: true, moderation: false, contextTokens: null }),
      async chat() {
        n++;
        if (n === 1) throw new ProviderError('server', 'busy');
        return { text: 'ok', toolCalls: [], stop: 'end', usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    const call = { row, model: 'm', adapter, capabilities: adapter.capabilities('m') };
    (state.providers as unknown as { deps: { sleep: (ms: number) => Promise<void> } }).deps.sleep = async () => undefined;
    expect((await state.providers.call(call, request())).text).toBe('ok');
    expect(n).toBe(2);
    expect(state.ember.provider(row.id)!.healthStatus).toBe('ok');

    // Never retried once words have reached the person: they would see them twice.
    n = 0;
    adapter.chat = async (_req, onText) => {
      n++;
      onText?.('Half a sen');
      throw new ProviderError('unreachable', 'dropped');
    };
    await expect(state.providers.call(call, request(), () => undefined)).rejects.toMatchObject({ code: 'unreachable' });
    expect(n).toBe(1);
    expect(state.ember.provider(row.id)!.healthStatus).toBe('error');

    // An unusable key is not retried at all.
    n = 0;
    adapter.chat = async () => {
      n++;
      throw new ProviderError('auth', 'no');
    };
    await expect(state.providers.call(call, request())).rejects.toMatchObject({ code: 'auth' });
    expect(n).toBe(1);
  });

  it('holds each provider to its own requests per minute', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    const row = add({ requestsPerMinute: 2, retries: 0 });
    const adapter: ProviderAdapter = {
      kind: 'ollama',
      location: 'local',
      capabilities: () => ({ tools: true, streaming: true, structuredOutput: false, usage: true, moderation: false, contextTokens: null }),
      chat: async () => ({ text: 'ok', toolCalls: [], stop: 'end', usage: null }),
    };
    const call = { row, model: 'm', adapter, capabilities: adapter.capabilities('m') };
    await state.providers.call(call, request());
    await state.providers.call(call, request());
    await expect(state.providers.call(call, request())).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('runs Anthropic through the same client seam as before, counting cached input', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    const fake = scripted(['Hello from Claude']);
    state.llmFactory = fake.factory;
    const row = add({ kind: 'anthropic', location: 'cloud', baseUrl: '', apiKey: KEY, label: 'Anthropic' });
    const [call] = state.providers.chain({ providerId: row.id, model: 'any-model' }, [], true);
    const deltas: string[] = [];
    const result = await state.providers.call(call, request(), (d) => deltas.push(d));
    expect(result.text).toBe('Hello from Claude');
    expect(deltas.join('')).toBe('Hello from Claude');
    expect(result.usage).toEqual({ inputTokens: 40, outputTokens: 4 });
    expect(fake.keys).toEqual([KEY]);
  });
});

describe('Upgrading to Ember 2.0', () => {
  let t: TestApp | undefined;
  afterEach(async () => {
    await t?.close();
    t = undefined;
  });

  it('starts switched off, and with built-in answers only once an admin has agreed, on a household that never set Ember up', async () => {
    t = await createTestApp({ ember: 'new' });
    const { ember } = assistantState(t.app);
    expect(ember.config().enabled).toBe(false);
    expect(ember.providers()).toEqual([]);
    await agreeToEmber(t.app, t.cookie);
    expect(ember.config().enabled).toBe(true);
    expect(ember.providers()).toEqual([]);
  });

  it('picks up an Anthropic key the server was started with, without copying it, switching Ember on or switching children on', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-test-'));
    const app = await buildApp({ dbFile: ':memory:', disableJobs: true, anthropicApiKey: KEY, dataDir, webDist: path.join(dataDir, 'no-web') });
    try {
      const { ember } = assistantState(app);
      const config = ember.config();
      const [provider] = ember.providers();
      // A new household: the provider is ready, but Ember stays off until an admin agrees (ember-privacy.test.ts
      // covers a household from before Ember 2.0, which keeps Ember on).
      expect(config.enabled).toBe(false);
      expect(ember.consent()).toBeNull();
      expect(provider).toMatchObject({ kind: 'anthropic', location: 'cloud', apiKey: '' });
      expect(config.routing.economy).toEqual({ providerId: provider.id, model: provider.models[0].id });
      expect(config.access.adultsByDefault).toBe(true);
      expect(ember.access('anyone')).toBeNull(); // children need an admin's approval, row by row
    } finally {
      await app.close();
    }
  });
});

describe('Settings → Ember providers (admin API)', () => {
  let t: TestApp;
  afterEach(async () => {
    await t?.close();
  });

  it('is for admins only', async () => {
    t = await createTestApp();
    const adult = await t.addMember({ name: 'Jo' });
    const res = await t.app.inject({ method: 'GET', url: '/api/admin/ember/providers', headers: { cookie: adult.cookie } });
    expect(res.statusCode).toBe(403);
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    expect((await t.app.inject({ method: 'POST', url: '/api/admin/ember/providers', headers: { cookie: child.cookie }, payload: { kind: 'openai', apiKey: KEY } })).statusCode).toBe(403);
  });

  it('saves a key but only ever shows it masked', async () => {
    t = await createTestApp();
    const created = await t.api<EmberProvider>('POST', '/api/admin/ember/providers', {
      kind: 'openai',
      apiKey: KEY,
      models: [{ id: 'model-a', inputPricePerMillion: 0.1, outputPricePerMillion: 0.4 }],
    });
    expect(created.status).toBe(200);
    expect(created.body.apiKey).not.toContain(KEY.slice(0, 10));
    expect(created.body.apiKey.endsWith(KEY.slice(-4))).toBe(true);
    expect(created.body.baseUrl).toBe('');

    // Saving the masked value back keeps the real key.
    const updated = await t.api<EmberProvider>('PUT', `/api/admin/ember/providers/${created.body.id}`, { apiKey: created.body.apiKey, label: 'Work' });
    expect(updated.body.label).toBe('Work');
    expect(assistantState(t.app).ember.provider(created.body.id)!.apiKey).toBe(KEY);
    const list = await t.api<{ providers: EmberProvider[] }>('GET', '/api/admin/ember/providers');
    expect(JSON.stringify(list.body)).not.toContain(KEY);
  });

  it('turns away unsafe addresses and missing keys', async () => {
    t = await createTestApp();
    expect((await t.api('POST', '/api/admin/ember/providers', { kind: 'ollama', baseUrl: 'http://8.8.8.8:11434/v1' })).status).toBe(400);
    expect((await t.api('POST', '/api/admin/ember/providers', { kind: 'ollama', baseUrl: 'http://169.254.169.254/' })).status).toBe(400);
    expect((await t.api('POST', '/api/admin/ember/providers', { kind: 'groq' })).status).toBe(400);
    expect((await t.api('POST', '/api/admin/ember/providers', { kind: 'ollama', baseUrl: 'http://192.168.1.9:11434/v1' })).status).toBe(200);
    expect((await t.api('POST', '/api/admin/ember/providers', { kind: 'openai', apiKey: KEY, location: 'local' })).body).toMatchObject({ location: 'cloud' });
  });

  it('removes a deleted provider from routing', async () => {
    t = await createTestApp();
    const p = await t.api<EmberProvider>('POST', '/api/admin/ember/providers', { kind: 'ollama', baseUrl: 'http://192.168.1.9:11434/v1', models: [{ id: 'm' }] });
    const { ember } = assistantState(t.app);
    const config = ember.config();
    ember.saveConfig({ ...config, routing: { ...config.routing, economy: { providerId: p.body.id, model: 'm' }, fallbacks: [{ providerId: p.body.id, model: 'm' }] } });
    expect((await t.api('DELETE', `/api/admin/ember/providers/${p.body.id}`)).status).toBe(200);
    expect(ember.config().routing).toMatchObject({ economy: null, fallbacks: [] });
    expect(ember.activity().map((a) => a.summary)).toEqual(expect.arrayContaining([expect.stringContaining('Removed provider')]));
  });

  it('tests a connection without leaking the key', async () => {
    t = await createTestApp();
    const p = await t.api<EmberProvider>('POST', '/api/admin/ember/providers', { kind: 'groq', apiKey: KEY });
    mockFetch(json({ error: { message: `invalid key ${KEY}` } }, 401));
    const res = await t.api<{ ok: boolean; message: string; provider: EmberProvider }>('POST', `/api/admin/ember/providers/${p.body.id}/test`);
    expect(res.body.ok).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    expect(res.body.provider.health.status).toBe('error');
  });
});
