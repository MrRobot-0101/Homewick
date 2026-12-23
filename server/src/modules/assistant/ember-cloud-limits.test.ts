/**
 * Homewick Cloud: how often Ember asks, how much it sends, and what it says when a limit is reached
 * (providers/cloud.ts). The gateway here is a stand-in that counts a request's size the way the real one
 * does, in its older form (no sizes, no named limits) and its newer one.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { AssistantStatus, AssistantStreamEvent, EmberAdminState, EmberCloudAllowance } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { takesEffort } from './model.js';
import { EMBER_SYSTEM } from './prompt.js';
import { limitOf } from './providers/cloud.js';
import { assistantState } from './state.js';

const TOKEN = 'hwc-household-credential-0123456789abcdefghijklmnop';
const NOW = Date.parse('2026-12-22T15:00:00Z');
const MONTH = { start: '2026-12-01T00:00:00+00:00', end: '2027-01-01T00:00:00+00:00' };
const DAY = { start: '2026-12-22T00:00:00+00:00', end: '2026-12-23T00:00:00+00:00' };

interface Sent {
  model: string;
  max_tokens: number;
  system: { text: string }[];
  messages: { role: string; content: string | { type: string }[] }[];
  output_config?: { effort: string };
}
type Reply = { status: number; body: unknown } | 'hang up';

const refusal = (status: number, message: string, extra: object = {}): Reply => ({ status, body: { type: 'error', error: { type: 'invalid_request_error', message, ...extra } } });

class Gateway {
  model = 'claude-sonnet-5-5';
  allowance: Record<string, unknown> = { model: this.model, status: 'ok', period: MONTH, household: { unit: 'requests', limit: 2000, used: 100, remaining: 1900 } };
  /** The largest request it takes, in tokens (four characters each here). */
  maxInput = Infinity;
  sent: Sent[] = [];
  asked: string[] = [];
  replies: Reply[] = [];
  /** Content blocks to answer with, in order; when empty, "Hello". */
  answers: unknown[][] = [];
  url = '';
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      this.asked.push(req.url ?? '');
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.url === '/v1/models') return send(200, { data: [{ id: this.model }] });
      if (req.url === '/v1/allowance') return send(200, this.allowance);
      const body = JSON.parse(raw) as Sent;
      this.sent.push(body);
      const reply = this.replies.shift();
      if (reply === 'hang up') return void req.socket.destroy();
      if (reply) return send(reply.status, reply.body);
      const tokens = Math.ceil(raw.length / 4);
      if (tokens > this.maxInput) return send(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Input limit exceeded' } });
      const content = this.answers.shift() ?? [{ type: 'text', text: 'Hello' }];
      const stop = content.some((c) => (c as { type: string }).type === 'tool_use') ? 'tool_use' : 'end_turn';
      send(200, { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: tokens, output_tokens: 5 } });
    });
  });

  async start(port = 0): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(port, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
}

let gw: Gateway;
let t: TestApp;
afterEach(async () => {
  await t.close();
  await new Promise((resolve) => (gw.server.listening ? gw.server.close(resolve) : resolve(null)));
});

async function household(change: (g: Gateway) => void = () => undefined): Promise<void> {
  gw = new Gateway();
  change(gw);
  await gw.start();
  t = await createTestApp({ config: { aiGateway: { url: gw.url, token: TOKEN } } });
  const state = assistantState(t.app);
  state.now = () => new Date(NOW);
  state.providers.setOverride(undefined, async () => undefined);
}

async function ask(message: string, conversationId?: string) {
  const res = await t.app.inject({ method: 'POST', url: '/api/assistant/chat', headers: { cookie: t.cookie }, payload: { message, ...(conversationId ? { conversationId } : {}) } });
  const events = res.body.split('\n\n').filter((f) => f.startsWith('data:')).map((f) => JSON.parse(f.slice(5)) as AssistantStreamEvent);
  let text = '';
  let error: string | null = null;
  let id = '';
  for (const e of events) {
    if (e.type === 'delta') text += e.text;
    if (e.type === 'error') error = e.message;
    if (e.type === 'start') id = e.conversationId;
  }
  return { text, error, id };
}

/** A chat with this many earlier questions and answers of about 1,000 characters each. */
async function longChat(turns: number): Promise<string> {
  const { id } = await ask('Write a poem, number 0');
  const { store } = assistantState(t.app);
  for (let i = 1; i <= turns; i++) {
    store.addMessage(id, 'user', `Question ${i}. ${'please '.repeat(140)}`, []);
    store.addMessage(id, 'assistant', `Answer ${i}. ${'verse '.repeat(160)}`, []);
  }
  gw.sent = [];
  return id;
}
/** Lets a question hold more than the household's default, so that only the gateway's sizes count. */
function roomyHousehold(): void {
  const { ember } = assistantState(t.app);
  const config = ember.config();
  ember.saveConfig({ ...config, limits: { ...config.limits, maxInputTokens: 200_000 } });
}

/** This many events in the week from 22 December, each with this much written about it. */
async function busyWeek(events: number, notes = ''): Promise<void> {
  for (let i = 0; i < events; i++) {
    const day = `2026-12-${22 + (i % 7)}`;
    const made = await t.api('POST', '/api/events', { title: `Swimming ${i}`, start: `${day}T10:00:00.000Z`, end: `${day}T10:30:00.000Z`, allDay: false, description: notes });
    expect(made.status).toBeLessThan(300);
  }
}
const lookUpWeek = (...ids: string[]) => ids.map((id) => ({ type: 'tool_use', id, name: 'get_events', input: { from: '2026-12-22', to: '2026-12-28' } }));
const results = (s: Sent) => (s.messages.at(-1)?.content as { type: string; content: string }[]).filter((c) => c.type === 'tool_result').map((c) => c.content);

const memberStatus = async () => (await t.api<AssistantStatus>('GET', '/api/assistant/status')).body.cloud;
const words = (s: Sent) => s.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).slice(0, 11));

describe('Homewick Cloud: one question is asked once', () => {
  it('does not ask again when the connection drops part-way, because that may have been charged', async () => {
    await household();
    gw.replies = Array.from({ length: 8 }, () => 'hang up' as const);
    expect((await ask('Write a poem')).error).toBe("Ember couldn't reach the AI provider just now. Try again in a moment.");
    expect(gw.sent).toHaveLength(1);
  });

  it('asks once more when the gateway was not there at all, because nothing can have been charged', async () => {
    await household();
    await ask('Write a poem');
    const port = Number(new URL(gw.url).port);
    gw.server.closeAllConnections();
    await new Promise((resolve) => gw.server.close(resolve));
    let waits = 0;
    assistantState(t.app).providers.setOverride(undefined, async () => {
      waits++;
      await gw.start(port); // it is back by the second try
    });
    expect((await ask('Write another poem')).text).toBe('Hello');
    expect(waits).toBe(1);
    expect(gw.sent).toHaveLength(2);
  });

  it('gives up after that one extra try', async () => {
    await household();
    await ask('Write a poem');
    gw.server.closeAllConnections();
    await new Promise((resolve) => gw.server.close(resolve));
    let waits = 0;
    assistantState(t.app).providers.setOverride(undefined, async () => void waits++);
    expect((await ask('Write another poem')).error).toBeTruthy();
    expect(waits).toBe(1);
  });
});

describe('Homewick Cloud: the effort setting', () => {
  it('goes with every request to a model that takes it', async () => {
    await household();
    await ask('Write a poem');
    expect(gw.sent[0].output_config).toEqual({ effort: 'low' });
  });

  it.each(['claude-haiku-4-5', 'claude-cloud-test'])('is left out for %s', async (model) => {
    await household((g) => (g.model = model));
    await ask('Write a poem');
    expect(gw.sent[0].model).toBe(model);
    expect(gw.sent[0]).not.toHaveProperty('output_config');
  });

  it('knows which models take it', () => {
    for (const m of ['claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-opus-4-6', 'claude-opus-5-6', 'claude-haiku-5-5', 'claude-fable-5', 'claude-sonnet-5-5-20260901']) expect(takesEffort(m), m).toBe(true);
    for (const m of ['claude-sonnet-4-5', 'claude-sonnet-4-5-20250929', 'claude-haiku-4-5', 'claude-opus-4-20250514', 'claude-3-5-sonnet-20241022', 'claude-constructor-9', 'gpt-5', '']) expect(takesEffort(m), m).toBe(false);
  });
});

describe('Homewick Cloud: how much is sent', () => {
  /** What one new question needs on its own, in the gateway's tokens. */
  async function fixedSize(): Promise<number> {
    await household();
    await ask('Write a poem');
    const size = Math.ceil(JSON.stringify(gw.sent[0]).length / 4);
    await t.close();
    await new Promise((resolve) => gw.server.close(resolve));
    return size;
  }

  it('leaves out the oldest messages of a long chat when the gateway reports its size limit', async () => {
    const maxInput = (await fixedSize()) + 8_000;
    await household((g) => {
      g.maxInput = maxInput;
      g.allowance.request = { max_input_tokens: maxInput, max_output_tokens: 16_000, max_bytes: 262_144, max_messages: 100 };
    });
    roomyHousehold();
    const id = await longChat(12);
    const { text, error } = await ask('Write one more poem', id);
    expect(error).toBeNull();
    expect(text).toBe('Hello');
    expect(gw.sent).toHaveLength(1);
    const kept = words(gw.sent[0]);
    // The newest are kept, in pairs from something the person said, and the question itself is whole.
    expect(gw.sent[0].messages[0].role).toBe('user');
    expect(kept.at(-1)).toBe('Write one m');
    expect(kept.at(-2)).toBe('Answer 12. ');
    expect(kept.length).toBeGreaterThan(3);
    expect(kept.length).toBeLessThan(20);
    // Ember's instructions, safety rules included, are never shortened.
    expect(gw.sent[0].system[0].text).toBe(EMBER_SYSTEM);
    // Nothing is removed from the saved chat.
    expect(assistantState(t.app).store.recentMessages(id, 100)).toHaveLength(28);
  });

  it('keeps the start of the chat the same through every step of one answer', async () => {
    const maxInput = (await fixedSize()) + 4_000;
    await household((g) => {
      g.maxInput = maxInput;
      g.allowance.request = { max_input_tokens: maxInput };
    });
    const id = await longChat(12);
    gw.answers = [[{ type: 'thinking', thinking: '', signature: 'abc' }, { type: 'tool_use', id: 'toolu_1', name: 'get_lists', input: {} }]];
    expect((await ask('Write me a summary of our lists please', id)).text).toBe('Hello');
    expect(gw.sent).toHaveLength(2);
    const [first, second] = gw.sent;
    expect(first.messages.length).toBeLessThan(20);
    expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);
    expect(second.messages[first.messages.length].content).toMatchObject([{ type: 'thinking', signature: 'abc' }, { type: 'tool_use' }]);
  });

  it('fits a long chat to the household’s own limit when that is the tighter one', async () => {
    await household((g) => (g.allowance.request = { max_input_tokens: 100_000 }));
    const { limits } = assistantState(t.app).ember.config();
    const id = await longChat(12);
    expect((await ask('Write one more poem', id)).text).toBe('Hello');
    expect(limits.maxInputTokens).toBe(24_000);
    expect(gw.sent[0].messages.length).toBeLessThan(20);
    expect(words(gw.sent[0]).at(-1)).toBe('Write one m');
  });

  it('counts bytes too', async () => {
    const fixed = (await fixedSize()) * 4;
    await household((g) => (g.allowance.request = { max_bytes: Math.ceil((fixed + 40_000) / 0.9) }));
    roomyHousehold();
    const id = await longChat(12);
    await ask('Write one more poem', id);
    expect(gw.sent[0].messages.length).toBeLessThan(12);
    expect(gw.sent[0].messages.length).toBeGreaterThan(3);
  });

  it('leaves room for what Ember looks up when the gateway takes little more than the question', async () => {
    const maxInput = (await fixedSize()) + 1_900;
    await household((g) => {
      g.maxInput = maxInput;
      g.allowance.request = { max_input_tokens: maxInput };
    });
    await busyWeek(8);
    const id = await longChat(12);
    // A new chat is answered, so a long one must be too. Only the last question and its answer go with it.
    for (const chat of [undefined, id]) {
      gw.sent = [];
      gw.answers = [lookUpWeek('toolu_1')];
      expect(await ask('Write me a summary of our week please', chat)).toMatchObject({ text: 'Hello', error: null });
      expect(gw.sent).toHaveLength(2);
      expect(results(gw.sent[1])[0]).toContain('"count":8');
      expect(results(gw.sent[1])[0]).not.toContain('cut short');
    }
    expect(words(gw.sent[0])).toEqual(['Question 12', 'Answer 12. ', 'Write me a ']);
  });

  it.each([1, 2])('answers in a long chat after %i look-up(s) of the greatest length, with the default limits', async (lookUps) => {
    await household((g) => {
      g.maxInput = 32_000;
      g.allowance.request = { max_input_tokens: 32_000, max_output_tokens: 16_000, max_bytes: 262_144 };
    });
    await busyWeek(60, 'Bring a towel, goggles and a pound for the locker. The bus goes from the end of the road at quarter past nine.');
    const id = await longChat(12);
    const calls = lookUpWeek('toolu_1', 'toolu_2').slice(0, lookUps);
    for (const chat of [undefined, id]) {
      gw.sent = [];
      gw.answers = [calls];
      expect(await ask('Write me a summary of our week please', chat)).toMatchObject({ text: 'Hello', error: null });
      expect(gw.sent).toHaveLength(2);
    }
    // What was left is used, and Ember is told when a result was cut short. The data markers stay whole.
    const sent = results(gw.sent[1]);
    expect(sent.join('').length).toBeGreaterThan(9_000);
    for (const text of sent) {
      expect(text.startsWith('<<<HOMEWICK_DATA\n{"from"')).toBe(true);
      expect(text.endsWith('… [result cut short — ask for a narrower range]\nHOMEWICK_DATA>>>')).toBe(true);
    }
  });

  it('cuts nothing short that fits', async () => {
    await household((g) => (g.allowance.request = { max_input_tokens: 100_000, max_bytes: 1_000_000 }));
    roomyHousehold();
    await busyWeek(60);
    const id = await longChat(12);
    gw.answers = [lookUpWeek('toolu_1')];
    await ask('Write me a summary of our week please', id);
    expect(gw.sent[0].messages).toHaveLength(19);
    expect(results(gw.sent[1])[0]).not.toContain('cut short');
  });

  it('asks for no longer an answer than the gateway gives', async () => {
    await household((g) => (g.allowance.request = { max_input_tokens: 100_000, max_output_tokens: 900 }));
    const id = await longChat(1);
    await ask('Write one more poem', id);
    expect(gw.sent[0].max_tokens).toBe(900);
  });

  it.each([
    ['does not report sizes', undefined],
    ['reports something else', { max_input_tokens: 'lots', max_bytes: null }],
    ['reports nonsense', 'big'],
  ])('sends the chat as before to a gateway that %s', async (_what, request) => {
    await household((g) => {
      if (request !== undefined) g.allowance.request = request;
    });
    const id = await longChat(5);
    await ask('Write one more poem', id);
    expect(gw.sent[0].messages).toHaveLength(13);
    expect(gw.sent[0].max_tokens).toBe(1_500);
    expect((await t.api<EmberCloudAllowance>('GET', '/api/admin/ember/allowance')).body).toMatchObject({ available: true, remaining: 1900 });
  });

  it('says what to do when the gateway finds a chat too long', async () => {
    await household();
    const id = await longChat(5);
    gw.replies = [refusal(400, 'Input limit exceeded')];
    expect((await ask('Write one more poem', id)).error).toBe('This chat has got too long for Ember to read in one go. Start a new chat and ask again there.');
    expect(gw.sent).toHaveLength(1);
    const provider = (await t.api<EmberAdminState>('GET', '/api/admin/ember')).body.providers[0];
    expect(provider.health.status).toBe('warning');
  });

  it('does not suggest a new chat when this already is one', async () => {
    await household();
    for (const message of ['Input limit exceeded', 'Request size exceeded']) {
      gw.replies = [refusal(400, message)];
      expect((await ask('Write a poem')).error).toMatch(/^That needs more reading than Ember can do in one go\. .* Settings → Ember AI\.$/);
    }
    // Any other 400 is not about size.
    gw.replies = [refusal(400, 'Output limit exceeded')];
    expect((await ask('Write a poem')).error).toBe("Ember couldn't reach the AI provider just now. Try again in a moment.");
  });
});

describe('Homewick Cloud: the daily limit is not called the month’s', () => {
  const daily = { resets_at: DAY.end, scope: 'household' };
  const TODAY = "Today's Ember allowance has been used. It resets at 00:00 on 23 December.";

  it.each([
    ['an older gateway', daily],
    ['a newer gateway', { ...daily, limit: 'daily_requests' }],
  ])('says so in the chat and above the message box, from %s', async (_what, extra) => {
    await household();
    gw.replies = [refusal(429, 'Daily AI allowance reached', extra)];
    expect((await ask('Write a poem')).error).toBe(TODAY);
    expect(gw.sent).toHaveLength(1);
    expect(await memberStatus()).toEqual({ limited: true, message: TODAY });
    // An older gateway's allowance then says "limited" with the month's figures: the date must not become next month's.
    gw.allowance = { ...gw.allowance, status: 'limited' };
    await t.api('GET', '/api/admin/ember/allowance');
    expect(await memberStatus()).toEqual({ limited: true, message: TODAY });
  });

  it('gives the time in the household’s own time zone and clock', async () => {
    await household();
    t.app.settings.patch({ timezone: 'America/New_York', timeFormat: '12h' });
    gw.replies = [refusal(429, 'Daily AI allowance reached', daily)];
    expect((await ask('Write a poem')).error).toBe("Today's Ember allowance has been used. It resets at 7pm on 22 December.");
  });

  it('never gives the month’s end for the daily limit', async () => {
    await household();
    await t.api('GET', '/api/admin/ember/allowance');
    gw.replies = [refusal(429, 'Daily AI allowance reached', { scope: 'household' })];
    expect((await ask('Write a poem')).error).toBe('Daily AI allowance reached.');
  });

  it('still says month for the monthly limits', async () => {
    await household();
    for (const limit of ['monthly_requests', 'monthly_output', 'monthly_spend', undefined]) {
      gw.replies = [refusal(429, 'Monthly AI allowance reached', { scope: 'household', resets_at: MONTH.end, limit })];
      expect((await ask('Write a poem')).error).toBe("This month's Ember allowance has been used. It resets on 1 January.");
    }
  });

  it('reads which limit from the name first, then the message', () => {
    const period = (error: object) => limitOf({ error }).period;
    expect(period({ limit: 'daily_requests', message: 'Used up' })).toBe('day');
    expect(period({ limit: 'monthly_spend' })).toBe('month');
    expect(period({ message: 'Daily AI allowance reached' })).toBe('day');
    expect(period({ message: 'Used up' })).toBeNull();
    expect(period({ limit: 7, message: 7 })).toBeNull();
  });

  it.each([
    ['the day’s figures (newer gateway)', DAY, 0, 'day', TODAY],
    ['the month’s figures, used up', MONTH, 0, 'month', "This month's Ember allowance has been used. It resets on 1 January."],
    ['the month’s figures with some left (older gateway)', MONTH, 1900, null, "Ember's allowance has been used for now."],
  ])('goes by the allowance when that is all there is: %s', async (_what, period, remaining, limitPeriod, message) => {
    await household((g) => (g.allowance = { ...g.allowance, status: 'limited', period, household: { unit: 'requests', limit: 2000, used: 2000 - remaining, remaining } }));
    expect((await t.api<EmberCloudAllowance>('GET', '/api/admin/ember/allowance')).body).toMatchObject({ status: 'limited', limitPeriod });
    expect(await memberStatus()).toEqual({ limited: true, message });
  });
});
