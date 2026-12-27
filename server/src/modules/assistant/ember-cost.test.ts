import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AssistantStreamEvent, EmberConfig } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { matchIntent, normaliseQuestion } from './builtin.js';
import { pricingFor } from './budget.js';
import type { ProviderRow } from './ember-store.js';
import { wantsAdvanced } from './routing.js';
import { assistantState, type AssistantState } from './state.js';
import { answerLimit } from './providers/openai-compat.js';
import { ProviderError, type ChatRequest, type ChatResult, type ProviderAdapter } from './providers/types.js';

const frames = (body: string): AssistantStreamEvent[] =>
  body
    .split('\n\n')
    .filter((f) => f.startsWith('data: '))
    .map((f) => JSON.parse(f.slice(6)) as AssistantStreamEvent);

async function chat(t: TestApp, message: string, cookie = t.cookie) {
  const res = await t.app.inject({ method: 'POST', url: '/api/assistant/chat', headers: { cookie }, payload: { message } });
  const events = frames(res.body);
  const done = events.at(-1) as Extract<AssistantStreamEvent, { type: 'done' }> | Extract<AssistantStreamEvent, { type: 'error' }>;
  return { events, text: done?.type === 'done' ? done.message.text : done?.type === 'error' ? done.message : '' };
}

type Script = (req: ChatRequest, row: ProviderRow) => ChatResult | Error;

/** Every provider answers from `script`; `calls` records who was asked. */
function fakeProviders(state: AssistantState, script: Script) {
  const calls: { label: string; model: string; req: ChatRequest }[] = [];
  state.providers.setOverride(
    (row): ProviderAdapter => ({
      kind: row.kind,
      location: row.location,
      capabilities: () => ({ tools: true, streaming: true, structuredOutput: false, usage: true, moderation: false, contextTokens: null }),
      async chat(req, onText) {
        calls.push({ label: row.label, model: req.model, req });
        const out = script(req, row);
        if (out instanceof Error) throw out;
        if (out.text) onText?.(out.text);
        return out;
      },
    }),
    async () => undefined,
  );
  return calls;
}

const answer = (text: string, usage: ChatResult['usage'] = { inputTokens: 1000, outputTokens: 100 }): ChatResult => ({ text, toolCalls: [], stop: 'end', usage });

function provider(state: AssistantState, over: Partial<ProviderRow> = {}): ProviderRow {
  return state.ember.insertProvider({
    kind: 'openai',
    label: 'Cloud',
    location: 'cloud',
    baseUrl: '',
    apiKey: 'sk-test-key-123456789',
    enabled: true,
    timeoutSeconds: 30,
    requestsPerMinute: 100,
    retries: 0,
    models: [
      { id: 'small', label: 'small', inputPricePerMillion: 0.5, outputPricePerMillion: 2, tools: true, contextTokens: null },
      { id: 'big', label: 'big', inputPricePerMillion: 5, outputPricePerMillion: 20, tools: true, contextTokens: null },
    ],
    ...over,
  });
}

function configure(state: AssistantState, change: (c: EmberConfig) => void): EmberConfig {
  const c = structuredClone(state.ember.config());
  change(c);
  return state.ember.saveConfig(c);
}

describe('Built-in answers', () => {
  it('match only short, plain questions', () => {
    for (const q of ["What's on today?", 'Hey Ember, what is on tomorrow', 'shopping list please', "What's the weather like?", 'When is bin day?', 'help'])
      expect(matchIntent(q), q).not.toBeNull();
    for (const q of ["What's on today at the cinema near us?", 'Plan meals for the week', 'Add milk to the shopping list', 'Is it going to rain on Saturday for the BBQ?', 'x'.repeat(90)])
      expect(matchIntent(q), q).toBeNull();
    expect(normaliseQuestion('  OK Ember — What’s on TODAY?? ')).toBe("what's on today");
  });

  it('answer from Homewick without calling any model, even with Ember switched off', async () => {
    const t = await createTestApp();
    try {
      const state = assistantState(t.app);
      const calls = fakeProviders(state, () => answer('should not be used'));
      await t.api('POST', '/api/lists/shopping/items', { text: 'Milk' }).catch(() => undefined);
      const res = await chat(t, "What's on the shopping list?");
      expect(res.events.map((e) => e.type)).toEqual(['start', 'delta', 'done']);
      expect(res.text).toMatch(/Shopping list/);
      expect(calls).toHaveLength(0);
      expect(state.ember.usageSince('2000-01-01').map((u) => u.status)).toEqual(['builtin']);

      const other = await chat(t, 'Write a poem about our cat');
      expect(other.text).toContain("isn't set up");
      expect(calls).toHaveLength(0);
    } finally {
      await t.close();
    }
  });
});

describe('Routing', () => {
  let t: TestApp;
  let state: AssistantState;
  beforeEach(async () => {
    t = await createTestApp();
    state = assistantState(t.app);
  });
  afterEach(() => t.close());

  it('keeps the advanced model for questions worth it', async () => {
    expect(wantsAdvanced('Is swimming on Tuesday?')).toBe(false);
    expect(wantsAdvanced('Can you plan our meals for next week around football?')).toBe(true);
    expect(wantsAdvanced('Who is free Saturday? And can Gran come?')).toBe(true);

    const p = provider(state);
    configure(state, (c) => {
      c.enabled = true;
      c.routing.economy = { providerId: p.id, model: 'small' };
      c.routing.advanced = { providerId: p.id, model: 'big' };
    });
    const calls = fakeProviders(state, () => answer('Sure.'));
    await chat(t, 'Is swimming on Tuesday?');
    await chat(t, 'Plan a day out for Saturday');
    expect(calls.map((c) => c.model)).toEqual(['small', 'big']);
    expect(state.ember.usageSince('2000-01-01').map((u) => u.tier)).toEqual(['economy', 'advanced']);

    configure(state, (c) => (c.routing.mode = 'economy'));
    await chat(t, 'Plan a day out for Sunday');
    expect(calls.at(-1)!.model).toBe('small');
  });

  it('falls back only to the models an admin listed, and never from local to cloud', async () => {
    const local = provider(state, { kind: 'ollama', label: 'Local', location: 'local', baseUrl: 'http://192.168.1.2:11434/v1', apiKey: '' });
    const cloud = provider(state, { label: 'Cloud' });
    configure(state, (c) => {
      c.enabled = true;
      c.routing.economy = { providerId: local.id, model: 'small' };
      c.routing.fallbacks = [{ providerId: cloud.id, model: 'small' }];
    });
    const calls = fakeProviders(state, (_req, row) => (row.label === 'Local' ? new ProviderError('unreachable', 'down') : answer('From the cloud')));
    const res = await chat(t, 'Is swimming on Tuesday?');
    expect(calls.map((c) => c.label)).toEqual(['Local']);
    expect(res.text).toContain("Ember can't chat just now");

    // From a cloud model, the listed fallback is used when the first one fails before saying anything.
    const backup = provider(state, { label: 'Backup' });
    configure(state, (c) => {
      c.routing.economy = { providerId: cloud.id, model: 'small' };
      c.routing.fallbacks = [{ providerId: backup.id, model: 'small' }];
    });
    const calls2 = fakeProviders(state, (_req, row) => (row.label === 'Cloud' ? new ProviderError('server', 'oops') : answer('From the backup')));
    const res2 = await chat(t, 'Is swimming on Wednesday?');
    expect(calls2.map((c) => c.label)).toEqual(['Cloud', 'Backup']);
    expect(res2.text).toBe('From the backup');
    expect(state.ember.usageSince('2000-01-01').slice(-2).map((u) => [u.status, u.tier])).toEqual([
      ['failed', 'economy'],
      ['ok', 'fallback'],
    ]);
  });

  it('uses no cloud model when cloud processing is off', async () => {
    const cloud = provider(state);
    configure(state, (c) => {
      c.enabled = true;
      c.privacy.allowCloud = false;
      c.routing.economy = { providerId: cloud.id, model: 'small' };
    });
    const calls = fakeProviders(state, () => answer('no'));
    const res = await chat(t, 'Is swimming on Tuesday?');
    expect(calls).toHaveLength(0);
    expect(res.text).toContain("no AI model Ember is allowed");
  });
});

describe('Spending and limits', () => {
  let t: TestApp;
  let state: AssistantState;
  let p: ProviderRow;
  beforeEach(async () => {
    t = await createTestApp();
    state = assistantState(t.app);
    p = provider(state);
    configure(state, (c) => {
      c.enabled = true;
      c.routing.economy = { providerId: p.id, model: 'small' };
    });
  });
  afterEach(() => t.close());

  it('gives OpenAI’s thinking models room to think on top of the reply, and counts it against the limits', async () => {
    const asked = async (model: string) => {
      const priced = provider(state, { label: model, models: [{ id: model, label: model, inputPricePerMillion: 0, outputPricePerMillion: 1000, tools: true, contextTokens: null }] });
      configure(state, (c) => (c.routing.economy = { providerId: priced.id, model }));
      // Cut off with no word of the answer: the most it could have written is counted.
      const calls = fakeProviders(state, () => new ProviderError('timeout', 'slow'));
      await chat(t, 'Is swimming on Tuesday?');
      return [calls[0].req.maxOutputTokens, state.ember.usageSince('2000-01-01').at(-1)!.outputTokens];
    };
    for (const model of ['o4-mini', 'gpt-5', 'gpt-5.1-mini']) expect(await asked(model), model).toEqual([5_500, 5_500]);
    for (const model of ['gpt-4o', 'gpt-5-chat-latest', 'small']) expect(await asked(model), model).toEqual([1_500, 1_500]);
    // Only OpenAI itself, and a limit that is already generous is left as it is.
    expect(answerLimit('openrouter', 'o4-mini', 1_500)).toBe(1_500);
    expect(answerLimit('openai', 'o4-mini', 40_000)).toBe(40_000);
  });

  const call = () => state.providers.chain({ providerId: p.id, model: 'small' }, [], true)[0];
  const req = (maxOutputTokens = 1000): ChatRequest => ({
    model: 'small',
    system: { stable: 'x'.repeat(3500), context: '' },
    messages: [{ role: 'user', text: 'hello' }],
    maxOutputTokens,
    signal: new AbortController().signal,
  });

  it('reserves the worst case atomically, so parallel requests cannot pass a cap together', () => {
    // Worst case per call: ~1003 input tokens at 0.5/M + 1000 output at 2/M ≈ 0.0025
    const config = configure(state, (c) => (c.limits.dailySpend = 0.006));
    const results = Array.from({ length: 5 }, () => state.budget.reserve({ config, memberId: t.admin.id, kind: 'chat', tier: 'economy', call: call(), request: req() }));
    expect(results.map((r) => r.ok)).toEqual([true, true, false, false, false]);
    expect(results[2]).toMatchObject({ code: 'budget' });

    // Settling at the real (smaller) cost frees room again.
    for (const r of results.slice(0, 2)) if (r.ok) state.budget.settle(r.reservation, { ok: true, usage: { inputTokens: 100, outputTokens: 10 }, outputText: '', config });
    const again = state.budget.reserve({ config, memberId: t.admin.id, kind: 'chat', tier: 'economy', call: call(), request: req() });
    if (!again.ok) throw new Error('expected room after settling');
    expect(state.ember.activity().some((a) => a.kind === 'budget')).toBe(false);
    // Spending past the warning level (80%) leaves one note in the activity history.
    state.budget.settle(again.reservation, { ok: true, usage: { inputTokens: 2000, outputTokens: 2000 }, outputText: '', config });
    expect(state.ember.activity().filter((a) => a.kind === 'budget')).toHaveLength(1);
  });

  it('refuses a cloud model without a price while a cap is set, and records the estimate otherwise', () => {
    state.ember.updateProvider(p.id, { models: [{ id: 'small', label: 'small', inputPricePerMillion: null, outputPricePerMillion: null, tools: true, contextTokens: null }] });
    expect(pricingFor(call()).known).toBe(false);
    let config = configure(state, (c) => (c.limits.monthlySpend = 10));
    expect(state.budget.reserve({ config, memberId: null, kind: 'chat', tier: 'economy', call: call(), request: req() })).toMatchObject({ ok: false, code: 'price' });

    config = configure(state, (c) => (c.limits.monthlySpend = null));
    const ok = state.budget.reserve({ config, memberId: null, kind: 'chat', tier: 'economy', call: call(), request: req() });
    expect(ok.ok).toBe(true);
    const local = provider(state, { kind: 'ollama', location: 'local', baseUrl: 'http://10.0.0.2:11434/v1', apiKey: '', models: [{ id: 'm', label: 'm', inputPricePerMillion: null, outputPricePerMillion: null, tools: true, contextTokens: null }] });
    expect(pricingFor({ row: local, model: 'm' })).toEqual({ inputPerMillion: 0, outputPerMillion: 0, known: true });
  });

  it('keeps reported and estimated usage apart, and takes a reported price only in its own currency', () => {
    let config = state.ember.config();
    const a = state.budget.reserve({ config, memberId: null, kind: 'chat', tier: 'economy', call: call(), request: req() });
    const b = state.budget.reserve({ config, memberId: null, kind: 'chat', tier: 'economy', call: call(), request: req() });
    if (!a.ok || !b.ok) throw new Error('reserve failed');
    state.budget.settle(a.reservation, { ok: true, usage: { inputTokens: 2_000_000, outputTokens: 0, reportedCostUsd: 3 }, outputText: '', config });
    state.budget.settle(b.reservation, { ok: true, usage: null, outputText: 'x'.repeat(350), config });
    const [ra, rb] = state.ember.usageSince('2000-01-01');
    expect(ra).toMatchObject({ usageReported: true, inputTokens: 2_000_000, estimatedCost: 1, reportedCost: null });
    expect(rb).toMatchObject({ usageReported: false, outputTokens: 100 });

    config = configure(state, (c) => (c.currency = 'USD'));
    const c = state.budget.reserve({ config, memberId: null, kind: 'chat', tier: 'economy', call: call(), request: req() });
    if (!c.ok) throw new Error('reserve failed');
    state.budget.settle(c.reservation, { ok: true, usage: { inputTokens: 10, outputTokens: 1, reportedCostUsd: 0.25 }, outputText: '', config });
    expect(state.ember.usageSince('2000-01-01').at(-1)!.reportedCost).toBe(0.25);
  });

  it('uses its own estimate when a provider reports figures no call could have', () => {
    const config = configure(state, (c) => (c.currency = 'USD'));
    for (const usage of [
      { inputTokens: -5_000_000_000, outputTokens: 10 },
      { inputTokens: 10, outputTokens: -1 },
      { inputTokens: 1e15, outputTokens: 10 },
    ]) {
      const r = state.budget.reserve({ config, memberId: null, kind: 'chat-round', tier: 'economy', call: call(), request: req() });
      if (!r.ok) throw new Error('reserve failed');
      state.budget.settle(r.reservation, { ok: true, usage: { ...usage, reportedCostUsd: -100 }, outputText: 'x'.repeat(350), config });
      expect(state.ember.usageSince('2000-01-01').at(-1)).toMatchObject({ usageReported: false, outputTokens: 100, reportedCost: null });
    }
    expect(state.ember.committed({ month: state.ember.usageSince('2000-01-01')[0].month })).toBeGreaterThan(0);
    const r = state.budget.reserve({ config, memberId: null, kind: 'chat-round', tier: 'economy', call: call(), request: req() });
    if (!r.ok) throw new Error('reserve failed');
    state.budget.settle(r.reservation, { ok: true, usage: { inputTokens: 10, outputTokens: 1, reportedCostUsd: -3 }, outputText: '', config });
    expect(state.ember.usageSince('2000-01-01').at(-1)).toMatchObject({ usageReported: true, reportedCost: null });
  });

  it('holds each person to their daily messages, without calling the model', async () => {
    configure(state, (c) => (c.limits.memberDailyMessages = 1));
    const calls = fakeProviders(state, () => answer('Hi!'));
    expect((await chat(t, 'Is swimming on Tuesday?')).text).toBe('Hi!');
    const second = await chat(t, 'Is swimming on Wednesday?');
    expect(second.text).toContain("today's AI messages");
    expect(calls).toHaveLength(1);
    // Built-in answers are free and still work.
    expect((await chat(t, 'help')).text).toContain('quick questions');
  });

  it('turns away a request larger than the input-token limit', async () => {
    configure(state, (c) => (c.limits.maxInputTokens = 1000));
    const calls = fakeProviders(state, () => answer('Hi!'));
    const res = await chat(t, 'Is swimming on Tuesday?');
    expect(res.text).toContain('more reading');
    expect(calls).toHaveLength(0);
  });

  it('sends the household’s output-token limit and caps the tool rounds', async () => {
    configure(state, (c) => {
      c.limits.maxOutputTokens = 700;
      c.limits.maxToolRounds = 2;
    });
    const calls = fakeProviders(state, () => ({ text: '', toolCalls: [{ id: `c${Math.random()}`, name: 'get_family', input: {} }], stop: 'tool_use', usage: null }));
    await chat(t, 'Who is in the family?');
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.req.maxOutputTokens === 700)).toBe(true);
    const kinds = state.ember.usageSince('2000-01-01').map((u) => u.kind);
    expect(kinds).toEqual(['chat', 'chat-round', 'chat-round']);
  });
});

describe('Message counts, costs and changes part-way', () => {
  let t: TestApp;
  let state: AssistantState;
  let p: ProviderRow;
  beforeEach(async () => {
    t = await createTestApp();
    state = assistantState(t.app);
    p = provider(state);
    configure(state, (c) => {
      c.enabled = true;
      c.routing.economy = { providerId: p.id, model: 'small' };
    });
  });
  afterEach(() => t.close());

  const rows = () => state.ember.usageSince('2000-01-01');

  it('counts a message answered by a fallback model once', async () => {
    const backup = provider(state, { label: 'Backup' });
    configure(state, (c) => {
      c.routing.fallbacks = [{ providerId: backup.id, model: 'small' }];
      c.limits.memberDailyMessages = 2;
    });
    fakeProviders(state, (_req, row) => (row.label === 'Cloud' ? new ProviderError('server', 'oops') : answer('From the backup')));
    expect((await chat(t, 'Is swimming on Tuesday?')).text).toBe('From the backup');
    expect((await chat(t, 'Is swimming on Wednesday?')).text).toBe('From the backup');
    expect(rows().filter((u) => u.kind === 'chat')).toHaveLength(2);
  });

  it('counts the message allowances again as each message takes its place', () => {
    const config = configure(state, (c) => (c.limits.memberDailyMessages = 40));
    const call = state.providers.chain({ providerId: p.id, model: 'small' }, [], true)[0];
    const request: ChatRequest = { model: 'small', system: { stable: '', context: '' }, messages: [{ role: 'user', text: 'hi' }], maxOutputTokens: 100, signal: new AbortController().signal };
    const take = (memberDaily: number | null) => state.budget.reserve({ config, memberId: t.admin.id, memberDaily, kind: 'chat', tier: 'economy', call, request });
    expect(take(2).ok).toBe(true);
    expect(take(2).ok).toBe(true);
    expect(take(2)).toMatchObject({ ok: false, code: 'member_messages' });
    const household = configure(state, (c) => (c.limits.dailyMessages = 2));
    expect(state.budget.reserve({ config: household, memberId: t.admin.id, memberDaily: 9, kind: 'chat', tier: 'economy', call, request })).toMatchObject({ ok: false, code: 'messages' });
    // Later rounds of a message already counted are not stopped by it.
    expect(state.budget.reserve({ config: household, memberId: t.admin.id, memberDaily: 2, kind: 'chat-round', tier: 'economy', call, request }).ok).toBe(true);
  });

  it('counts the most a model could have written when it is cut off, and only the request when it was never heard', async () => {
    configure(state, (c) => (c.limits.maxOutputTokens = 900));
    fakeProviders(state, () => new ProviderError('timeout', 'Too slow.'));
    await chat(t, 'Is swimming on Tuesday?');
    expect(rows().at(-1)).toMatchObject({ status: 'failed', outputTokens: 900, usageReported: false });
    fakeProviders(state, () => new ProviderError('auth', 'No.'));
    await chat(t, 'Is swimming on Wednesday?');
    expect(rows().at(-1)).toMatchObject({ status: 'failed', outputTokens: 0 });
  });

  const useFamilyTool = (): ChatResult => ({ text: '', toolCalls: [{ id: 'c1', name: 'get_family', input: {} }], stop: 'tool_use', usage: null });

  it.each([
    ['the provider is removed', () => void state.ember.deleteProvider(p.id)],
    ['its key is replaced', () => void state.ember.updateProvider(p.id, { apiKey: 'sk-another-key-123456789' })],
    ['cloud AI is switched off', () => void configure(state, (c) => (c.privacy.allowCloud = false))],
    ['the person chooses local AI only', () => void state.ember.setPersonal(t.admin.id, { ...state.ember.personal(t.admin.id), localOnly: true })],
  ])('sends nothing more once %s', async (_name, change) => {
    const calls = fakeProviders(state, () => {
      change();
      return useFamilyTool();
    });
    const res = await chat(t, 'Who is in the family?');
    expect(calls).toHaveLength(1);
    expect(res.text).toContain('settings have changed');
  });

  it('refuses a tool switched off while the reply is being written', async () => {
    let n = 0;
    const calls = fakeProviders(state, () => {
      if (n++) return answer('Done.');
      configure(state, (c) => (c.tools.disabled = ['get_family']));
      return useFamilyTool();
    });
    await chat(t, 'Who is in the family?');
    expect(JSON.stringify(calls[1].req.messages.at(-1))).toContain('switched that off');
  });
});
