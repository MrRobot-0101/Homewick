/**
 * Ember's replies as they are written: grown-ups see checked sentences as they arrive; children, wall displays and
 * unknown roles never see part of a reply; and an open reply stops when the person it is for changes.
 *
 * Over real connections: Homewick listens on a free port, and the AI provider is a small server in this file that
 * sends its answer piece by piece, when the test says so.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantStreamEvent, ChatMessage, ID } from '@homewick/shared';
import { createTestApp, TEST_PIN, type TestApp } from '../../test/helpers.js';
import { AUDIENCE_CHANGED } from './chat.js';
import { assistantState, type AssistantState } from './state.js';

/** One request to the provider, answered as the test goes along. */
interface Call {
  body: { stream: boolean; tools?: { function: { name: string } }[] };
  /** Send some of the answer. */
  write(text: string): void;
  tool(name: string, args: unknown): void;
  end(): void;
  /** Answer in one piece instead. */
  json(status: number, body: unknown, label?: string): void;
  /** Homewick hung up before the answer was finished. */
  hungUp: boolean;
}

class Provider {
  calls: Call[] = [];
  /** What a streamed answer is labelled as; some servers get this wrong. */
  label = 'text/event-stream';
  private server = http.createServer((req, res) => {
    let text = '';
    req.on('data', (d) => (text += d));
    req.on('end', () => {
      const event = (o: unknown) => {
        if (!res.headersSent) res.writeHead(200, { 'content-type': this.label });
        res.write(`data: ${JSON.stringify(o)}\n\n`);
      };
      const call: Call = {
        body: JSON.parse(text),
        write: (content) => event({ choices: [{ delta: { content } }] }),
        tool: (name, args) => event({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] }),
        end: () => void res.end('data: [DONE]\n\n'),
        json: (status, body, label = 'application/json') => void res.writeHead(status, { 'content-type': label }).end(JSON.stringify(body)),
        hungUp: false,
      };
      res.on('close', () => (call.hungUp = !res.writableFinished));
      this.calls.push(call);
    });
  });
  async start(): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }
  /** The nth request (from 0), once it has come. */
  async call(n = 0): Promise<Call> {
    await vi.waitFor(() => expect(this.calls.length).toBeGreaterThan(n), 5_000);
    return this.calls[n]!;
  }
  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

/** A chat request as a browser makes it, with everything received so far. */
interface Reply {
  status: number;
  raw: string;
  ended: boolean;
  events: AssistantStreamEvent[];
  shown: string;
  /** Leave, as the Stop button and a closed page do. */
  leave(): void;
  over(): Promise<void>;
}

let t: TestApp;
let state: AssistantState;
let provider: Provider;
let base: string;

beforeEach(async () => {
  t = await createTestApp();
  state = assistantState(t.app);
  provider = new Provider();
  const port = await provider.start();
  const p = state.ember.insertProvider({
    kind: 'custom',
    label: 'Local',
    location: 'local',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: '',
    enabled: true,
    timeoutSeconds: 30,
    requestsPerMinute: 100,
    retries: 0,
    models: [{ id: 'm', label: 'm', inputPricePerMillion: null, outputPricePerMillion: null, tools: true, contextTokens: null }],
  });
  const c = state.ember.config();
  state.ember.saveConfig({ ...c, routing: { ...c.routing, economy: { providerId: p.id, model: 'm' } } });
  base = await t.app.listen({ port: 0, host: '127.0.0.1' });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await provider.stop();
  t.app.server.closeAllConnections();
  await t.close();
});

async function ask(cookie: string, message = 'Tell me about hedgehogs'): Promise<Reply> {
  const ac = new AbortController();
  const res = await fetch(`${base}/api/assistant/chat`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ message }), signal: ac.signal });
  const decoder = new TextDecoder();
  const reply: Reply = {
    status: res.status,
    raw: '',
    ended: false,
    get events() {
      return reply.raw.split('\n\n').filter((f) => f.startsWith('data: ')).map((f) => JSON.parse(f.slice(6)) as AssistantStreamEvent);
    },
    get shown() {
      return reply.events.map((e) => (e.type === 'delta' ? e.text : '')).join('');
    },
    leave: () => ac.abort(),
    over: () => vi.waitFor(() => expect(reply.ended).toBe(true), 5_000),
  };
  void (async () => {
    try {
      for await (const chunk of res.body!) reply.raw += decoder.decode(chunk, { stream: true });
    } catch {
      /* left */
    }
    reply.ended = true;
  })();
  return reply;
}

const until = (check: () => void) => vi.waitFor(check, 5_000);
/** Long enough for anything already sent to have arrived. */
const settle = () => new Promise((r) => setTimeout(r, 150));
const types = (r: Reply) => r.events.map((e) => e.type);
const doneOf = (r: Reply): ChatMessage | undefined => r.events.flatMap((e) => (e.type === 'done' ? [e.message] : []))[0];
/** What the server keeps of the last answer, whoever may read it. */
const kept = (memberId: ID): string[] => {
  const c = state.store.listConversations(memberId)[0];
  return c ? state.store.recentMessages(c.id, 50).filter((m) => m.role === 'assistant').map((m) => m.text) : [];
};
const approve = (memberId: ID) =>
  state.ember.setAccess({ memberId, enabled: true, dailyMessages: null, groups: null, localOnly: false, approvedBy: t.admin.id, approvedAt: new Date().toISOString() });
const setRole = async (memberId: ID, role: string) => expect((await t.api('PATCH', `/api/members/${memberId}`, { role, parentPin: TEST_PIN })).status).toBe(200);

describe('A grown-up', () => {
  it('sees each sentence while the rest is still being written', async () => {
    const reply = await ask(t.cookie);
    const call = await provider.call();
    expect(call.body.stream).toBe(true);
    call.write('Hedgehogs are nocturnal. They eat bee');
    await until(() => expect(reply.shown).toBe('Hedgehogs are nocturnal.'));
    expect(reply.ended).toBe(false);
    call.write('tles.');
    call.end();
    await reply.over();
    expect(reply.shown).toBe('Hedgehogs are nocturnal. They eat beetles.');
    expect(doneOf(reply)?.text).toBe(reply.shown);
  });

  it('never sees half a key, however long the passage before it', async () => {
    const reply = await ask(t.cookie);
    const call = await provider.call();
    call.write(`${'word '.repeat(78)}sk-proj-abcdef`);
    call.write('ghijklmnopqrstuvwx and more');
    call.end();
    await reply.over();
    expect(reply.shown).toContain('word word');
    expect(reply.raw).not.toContain('sk-proj');
    expect(reply.shown).toContain('I started to write something');
  });

  it('gets the whole answer at once from a model that will not stream', async () => {
    const whole = { choices: [{ message: { content: 'They hibernate.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3 } };
    const refusing = await ask(t.cookie);
    (await provider.call(0)).json(400, { error: { message: 'Your organization must be verified to stream this model.' } });
    const again = await provider.call(1);
    expect(again.body.stream).toBe(false);
    again.json(200, whole);
    await refusing.over();
    expect(types(refusing)).toEqual(['start', 'delta', 'done']);
    expect(refusing.shown).toBe('They hibernate.');

    // Another takes the request and answers in one piece.
    const ignoring = await ask(t.cookie);
    (await provider.call(2)).json(200, whole);
    await ignoring.over();
    expect(ignoring.shown).toBe('They hibernate.');

    // Any other refusal is not asked again.
    const refused = await ask(t.cookie);
    (await provider.call(3)).json(400, { error: { message: 'context too long' } });
    await refused.over();
    expect(types(refused)).toEqual(['start', 'error']);
    expect(provider.calls).toHaveLength(4);
  });

  it('can tell a stream from a whole answer whatever the provider labels it as', async () => {
    provider.label = 'application/json';
    const reply = await ask(t.cookie);
    const call = await provider.call(0);
    call.write('Hello there. How');
    await until(() => expect(reply.shown).toBe('Hello there.')); // still as it is written
    call.write(' are you?');
    call.end();
    await reply.over();
    expect(doneOf(reply)?.text).toBe('Hello there. How are you?');

    const whole = await ask(t.cookie);
    (await provider.call(1)).json(200, { choices: [{ message: { content: 'All at once.' }, finish_reason: 'stop' }] }, 'text/event-stream');
    await whole.over();
    expect(whole.shown).toBe('All at once.');
  });
});

describe('Nobody else sees part of a reply', () => {
  it('a child sees nothing until the last word is written and checked, look-ups included', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    approve(kid.member.id);
    const reply = await ask(kid.cookie);
    const first = await provider.call(0);
    first.write('Let me look. One moment.\n');
    first.tool('get_events', { from: '2026-12-22', to: '2026-12-22' });
    first.end();
    const second = await provider.call(1);
    second.write('There is nothing on today. ');
    await settle();
    expect(types(reply)).toEqual(['start', 'tool']);
    expect(reply.raw).not.toMatch(/look\. One|nothing on/);
    second.write('Enjoy it.');
    second.end();
    await reply.over();
    expect(types(reply)).toEqual(['start', 'tool', 'delta', 'done']);
    expect(reply.shown).toBe('Let me look. One moment.\n\n\nThere is nothing on today. Enjoy it.');
  });

  it('a child sees none of a reply that turns unsafe, not even what came before a look-up', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    approve(kid.member.id);
    const reply = await ask(kid.cookie);
    const first = await provider.call(0);
    first.write('Here is the beginning.');
    first.tool('get_events', { from: '2026-12-22', to: '2026-12-22' });
    first.end();
    const second = await provider.call(1);
    second.write('Here is an explicit sex scene.');
    second.end();
    await reply.over();
    expect(reply.raw).not.toMatch(/beginning|explicit/);
    expect(kept(kid.member.id).join()).not.toMatch(/beginning|explicit/);
    expect(reply.shown).toMatch(/^I started to write something/);
  });

  const RUDE = 'Here is an explicit sex scene';

  it('a child sees what Ember did only with the reply, and never in words that fail the check', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    approve(kid.member.id);
    const reply = await ask(kid.cookie);
    const first = await provider.call(0);
    first.tool('add_list_items', { list: 'Shopping', items: [{ text: RUDE }] });
    first.end();
    const second = await provider.call(1);
    second.tool('add_list_items', { list: 'Shopping', items: [{ text: 'Milk' }] });
    second.end();
    const third = await provider.call(2);
    third.write('I have ');
    await settle();
    expect(types(reply)).toEqual(['start', 'tool', 'tool']);
    third.write('added them.');
    third.end();
    await reply.over();
    expect(types(reply)).toEqual(['start', 'tool', 'tool', 'delta', 'action', 'action', 'done']);
    expect(doneOf(reply)?.actions.map((a) => a.label)).toEqual(['Updated a list', 'Added Milk to Shopping']);
    expect(reply.raw).not.toContain('explicit');
    const { conversationId } = doneOf(reply)!;
    expect(JSON.stringify(state.store.recentMessages(conversationId, 50))).not.toContain('explicit');
  });

  it('a child still hears what was done when the reply fails or is stopped by the check', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    approve(kid.member.id);
    for (const [n, finish] of [(c: Call) => c.json(500, {}), (c: Call) => (c.write(RUDE), c.end())].entries()) {
      const reply = await ask(kid.cookie);
      const first = await provider.call(2 * n);
      first.tool('add_list_items', { list: 'Shopping', items: [{ text: 'Milk' }] });
      first.end();
      finish(await provider.call(2 * n + 1));
      await reply.over();
      expect(types(reply).filter((x) => x === 'action')).toHaveLength(1);
      expect(doneOf(reply)?.actions.map((a) => a.label)).toEqual(['Added Milk to Shopping']);
      expect(reply.raw).not.toContain('explicit');
    }
  });

  it('a child is asked to confirm only with the reply, and only in words that pass the check', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    approve(kid.member.id);
    // A card is offered only for something that can be ticked off.
    const pet = (await t.api<{ id: string }>('POST', '/api/pets', { name: 'Biscuit', species: 'dog' })).body;
    expect((await t.api('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', dose: '1 tablet', times: ['08:00'] })).status).toBe(200);
    const reply = await ask(kid.cookie);
    const first = await provider.call(0);
    // The medicine is found by name inside these words. A card shows only words that pass the output check.
    first.tool('mark_pet_care', { what: 'medicine', which: `${RUDE} Metacam` });
    first.end();
    const second = await provider.call(1);
    second.tool('mark_pet_care', { what: 'medicine', which: 'Metacam' });
    second.end();
    const third = await provider.call(2);
    third.write('Tap Confirm. ');
    await settle();
    expect(types(reply)).toEqual(['start']);
    third.end();
    await reply.over();
    expect(types(reply)).toEqual(['start', 'delta', 'confirm', 'done']);
    expect(reply.raw).not.toContain('explicit');
    const waiting = state.ember.openPending(kid.member.id, new Date().toISOString());
    expect(waiting.map((p) => p.summary)).toEqual(['Tick off a medicine for the pet. Metacam. The 08:00 dose']);
  });

  it('a grown-up sees what Ember did as it happens, in full', async () => {
    const reply = await ask(t.cookie);
    const first = await provider.call(0);
    first.tool('add_list_items', { list: 'Shopping', items: [{ text: 'Milk' }] });
    first.end();
    const second = await provider.call(1);
    await until(() => expect(types(reply)).toEqual(['start', 'tool', 'action']));
    expect(reply.raw).toContain('Added Milk to Shopping');
    second.write('Done.');
    second.end();
    await reply.over();
  });

  it('a role this version does not know is treated as a child: off until approved, then never streamed to', async () => {
    const odd = await t.addMember({ name: 'Robin', role: 'adult' });
    const real = t.app.getMember;
    vi.spyOn(t.app, 'getMember').mockImplementation((id) => {
      const m = real(id);
      return m && id === odd.member.id ? { ...m, role: 'lodger' as never } : m;
    });
    const refused = await ask(odd.cookie);
    await refused.over();
    expect(refused.status).toBe(403);
    expect(provider.calls).toHaveLength(0);

    approve(odd.member.id);
    const reply = await ask(odd.cookie);
    const call = await provider.call();
    expect(call.body.tools?.map((x) => x.function.name)).not.toContain('get_money');
    call.write('First sentence. Second sentence. ');
    await settle();
    expect(types(reply)).toEqual(['start']);
    call.end();
    await reply.over();
    expect(types(reply)).toEqual(['start', 'delta', 'done']);
  });

  it('a wall display is refused before anything is asked or sent', async () => {
    const screen = await t.pairDisplay('Hall');
    const reply = await ask(screen.cookie);
    await reply.over();
    expect(reply.status).toBe(403);
    expect(reply.events).toEqual([]);
    expect(provider.calls).toHaveLength(0);
  });
});

describe('When the person changes while a reply is being written', () => {
  /** Alex's partner is reading a reply; its first sentence is on the screen. */
  async function reading() {
    const jo = await t.addMember({ name: 'Jo' });
    const reply = await ask(jo.cookie);
    const call = await provider.call();
    call.write('The first sentence. ');
    await until(() => expect(reply.shown).toContain('The first sentence.'));
    return { jo, reply, call };
  }
  /** The reply is over, told the page to clear what it showed, and nothing of it was kept or sent after. */
  async function stopped({ jo, reply, call }: Awaited<ReturnType<typeof reading>>) {
    call.write('A grown-up secret. And another. ');
    await reply.over();
    expect(reply.events.at(-1)).toEqual({ type: 'error', message: AUDIENCE_CHANGED, discard: true });
    expect(types(reply)).not.toContain('done');
    expect(reply.raw).not.toContain('secret');
    await until(() => expect(call.hungUp).toBe(true)); // and the provider was told to stop
    await settle();
    expect(kept(jo.member.id)).toEqual([]);
  }

  it('stops when a grown-up becomes a child, even one approved for Ember', async () => {
    const r = await reading();
    approve(r.jo.member.id);
    await setRole(r.jo.member.id, 'child');
    await stopped(r);
  });

  it('stops when they are signed out', async () => {
    const r = await reading();
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: r.jo.cookie } })).statusCode).toBe(200);
    await stopped(r);
  });

  it('stops when they are removed from the family', async () => {
    const r = await reading();
    expect((await t.api('DELETE', `/api/members/${r.jo.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    await stopped(r);
  });

  it('stops when Ember is switched off', async () => {
    const r = await reading();
    state.ember.saveConfig({ ...state.ember.config(), enabled: false });
    await stopped(r);
  });

  it('stops without waiting for the model’s next words', async () => {
    state.chatPulseMs = 30;
    const r = await reading();
    await setRole(r.jo.member.id, 'child');
    await r.reply.over();
    expect(r.reply.events.at(-1)).toMatchObject({ type: 'error', discard: true });
    await until(() => expect(r.call.hungUp).toBe(true));
  });

  it('keeps nothing when they leave before the change was noticed', async () => {
    state.chatPulseMs = 60_000;
    const r = await reading();
    approve(r.jo.member.id);
    await setRole(r.jo.member.id, 'child');
    r.reply.leave();
    await until(() => expect(r.call.hungUp).toBe(true));
    await settle();
    expect(kept(r.jo.member.id)).toEqual([]);
  });

  it('keeps nothing when the provider fails before the change was noticed, but owns up to what was done', async () => {
    state.chatPulseMs = 60_000;
    const r = await reading();
    r.call.tool('add_list_items', { list: 'Shopping', items: [{ text: 'A secret present' }] });
    r.call.end();
    const next = await provider.call(1);
    await until(() => expect(types(r.reply)).toContain('action'));
    await setRole(r.jo.member.id, 'child');
    next.json(500, {});
    await r.reply.over();
    expect(r.reply.events.at(-1)).toEqual({ type: 'error', message: AUDIENCE_CHANGED, discard: true });
    const c = state.store.listConversations(r.jo.member.id)[0]!;
    const answers = state.store.recentMessages(c.id, 50).filter((m) => m.role === 'assistant');
    expect(answers.map((m) => m.text)).toEqual(['I made those changes, but hit a problem before I could finish my reply.']);
    expect(answers[0]!.actions.map((a) => a.label)).toEqual(['Updated a list']);
  });

  it('runs no tool the model asks for afterwards', async () => {
    const r = await reading();
    await setRole(r.jo.member.id, 'child');
    r.call.tool('add_list_items', { list: 'Shopping', items: ['Milk'] });
    r.call.end();
    await r.reply.over();
    await settle();
    expect(types(r.reply)).toEqual(['start', 'delta', 'error']);
    expect(provider.calls).toHaveLength(1);
  });

  it('gives a child who becomes a grown-up nothing of the reply written for a child', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    approve(kid.member.id);
    const reply = await ask(kid.cookie);
    const call = await provider.call();
    call.write('For a child. ');
    await setRole(kid.member.id, 'adult');
    call.end();
    await reply.over();
    expect(types(reply)).toEqual(['start', 'error']);
  });
});

describe('Stop, lost connections and proxies', () => {
  it('stops the provider when the person leaves, keeps only what was shown, and does not blame the provider', async () => {
    const reply = await ask(t.cookie);
    const call = await provider.call();
    call.write('The first sentence. Half of the sec');
    await until(() => expect(reply.shown).toBe('The first sentence.'));
    reply.leave();
    await until(() => expect(call.hungUp).toBe(true));
    await until(() => expect(kept(t.admin.id)).toEqual(['The first sentence.']));
    expect(state.ember.providers()[0]).not.toMatchObject({ healthStatus: 'error' });
    // Ready for the next question.
    const next = await ask(t.cookie);
    const again = await provider.call(1);
    again.write('Yes.');
    again.end();
    await next.over();
    expect(next.shown).toBe('Yes.');
  });

  it('shows signs of life while the model thinks, which say nothing, and asks proxies not to hold the reply back', async () => {
    state.chatPulseMs = 20;
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    approve(kid.member.id);
    const reply = await ask(kid.cookie);
    const call = await provider.call();
    call.write('Something not checked yet. ');
    await until(() => expect(reply.raw.match(/^: ping$/gm)?.length).toBeGreaterThan(2));
    expect(types(reply)).toEqual(['start']);
    call.end();
    await reply.over();
    const pings = reply.raw.length;
    await settle();
    expect(reply.raw.length).toBe(pings);

    const res = await t.app.inject({ method: 'POST', url: '/api/assistant/chat', headers: { cookie: t.cookie }, payload: { message: "what's on today?" } });
    expect(res.headers).toMatchObject({ 'x-accel-buffering': 'no', 'cache-control': 'no-cache, no-transform' });
  });
});
