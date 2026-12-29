/**
 * Ember sends less, and is off until an admin agrees (0.9.1).
 *
 *  - What reaches an AI provider: the outgoing requests are captured, from the scripted model (a self-hosted
 *    Anthropic provider) and from a stand-in Homewick Cloud gateway, and searched for what must never be in them:
 *    a date of birth, the household name, allergies and diets while they are not shared, addresses.
 *  - The gate: no model is called for chat, briefings, moderation or planning in chat until an admin has agreed.
 *  - Upgrading: a Homewick Cloud household is switched off until an admin agrees; a self-hosted household that
 *    added its own provider carries on and is shown the note.
 *  - The guided setup's optional Ember step.
 *  - Allergies and diets: only for the grown-ups with their own yes, never a child's, never a yes an admin gives
 *    for others, and never the household-wide yes of early 0.9.1 builds.
 *
 * Every name, date and address here is made up.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EMBER_DIETARY_CONSENT_VERSION,
  EMBER_DISCLAIMER_VERSION,
  EMBER_PRIVACY_URL,
  emberDietaryConsent,
  emberDisclaimer,
  type AssistantStatus,
  type AssistantStreamEvent,
  type Briefing,
  type EmberAdminState,
  type EmberConfig,
  type EmberDietaryConsent,
  type EmberDietaryState,
  type Member,
  type OnboardingState,
  type Recipe,
} from '@homewick/shared';
import { agreeToDietary, agreeToEmber, createTestApp, TEST_PIN, type TestApp } from '../../test/helpers.js';
import './chat.js';
import { HOUSEHOLD_OFF } from './access.js';
import { CONSENT_MESSAGE, dietaryConsentCounts, dietarySharers, hasConsent } from './consent.js';
import { runTick } from './jobs.js';
import { ageOn, birthdaySoon, DIETARY_NOT_SHARED, dietaryPartlyShared, personFacts, plainDislike, plainLine } from './minimise.js';
import type { LlmClientFactory, LlmMessage, LlmRequest } from './model.js';
import { buildContext } from './prompt.js';
import { ProviderError } from './providers/index.js';
import { assistantState, type AssistantState } from './state.js';
import { runTool, type ToolContext } from './tools.js';
import { upgradeEmber } from './upgrade.js';

/** Sunday 6 December 2026, 14:30 in London. */
const NOW = new Date('2026-12-06T14:30:00Z');
const TODAY = '2026-12-06';
const HOUSEHOLD = 'Test Family';
const KEY = 'sk-ant-test-0123456789abcdefghij';
const MODEL = 'claude-test-model';
const TOKEN = 'hwc-household-credential-0123456789abcdefghijklmnop';

/* ───────────────────────────── A scripted model that keeps what it was sent ───────────────────────────── */

interface Turn {
  text?: string;
  tools?: { name: string; input: unknown }[];
}

function fakeModel(script: Turn[]) {
  const requests: LlmRequest[] = [];
  let seq = 0;
  const factory: LlmClientFactory = () => ({
    stream(request) {
      requests.push(JSON.parse(JSON.stringify(request)) as LlmRequest);
      const turn = script.shift() ?? { text: 'Done.' };
      const listeners: ((delta: string) => void)[] = [];
      return {
        onText: (listener) => void listeners.push(listener),
        async finalMessage() {
          await Promise.resolve();
          if (turn.text) for (const l of listeners) l(turn.text);
          const content: unknown[] = [];
          if (turn.text) content.push({ type: 'text', text: turn.text, citations: null });
          for (const tool of turn.tools ?? []) content.push({ type: 'tool_use', id: `toolu_${++seq}`, name: tool.name, input: tool.input });
          return {
            id: `msg_${requests.length}`,
            type: 'message',
            role: 'assistant',
            model: request.model,
            content,
            stop_reason: turn.tools?.length ? 'tool_use' : 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 10 },
          } as unknown as LlmMessage;
        },
      };
    },
  });
  return { factory, requests, sent: () => JSON.stringify(requests) };
}

/** A stand-in for the Homewick Cloud AI gateway that keeps every request body. Replies are whole JSON messages. */
class FakeGateway {
  bodies: string[] = [];
  replies: unknown[][] = [];
  url = '';
  private server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0];
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (req.headers['x-api-key'] !== TOKEN) return json(401, { type: 'error', error: { type: 'authentication_error', message: 'no' } });
      if (req.method === 'GET' && path === '/v1/models') return json(200, { data: [{ id: MODEL }], has_more: false });
      if (req.method === 'POST' && path === '/v1/messages') {
        this.bodies.push(body);
        const content = this.replies.shift() ?? [{ type: 'text', text: 'Hello from Homewick Cloud.' }];
        const tools = content.some((c) => (c as { type: string }).type === 'tool_use');
        return json(200, { id: 'msg_1', type: 'message', role: 'assistant', model: MODEL, content, stop_reason: tools ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 5, output_tokens: 5 } });
      }
      return json(404, { type: 'error', error: { type: 'not_found_error', message: 'no' } });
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
}

/* ───────────────────────────────────── Plumbing ───────────────────────────────────── */

let t: TestApp | undefined;
let gw: FakeGateway | undefined;
afterEach(async () => {
  await t?.close();
  await gw?.close();
  t = undefined;
  gw = undefined;
});

const frames = (body: string): AssistantStreamEvent[] =>
  body
    .split('\n\n')
    .map((f) => f.trim())
    .filter((f) => f.startsWith('data:'))
    .map((f) => JSON.parse(f.slice(5)) as AssistantStreamEvent);

async function chat(app: TestApp, message: string, cookie = app.cookie) {
  const res = await app.app.inject({ method: 'POST', url: '/api/assistant/chat', headers: { cookie }, payload: { message } });
  const events = res.statusCode === 200 ? frames(res.body) : [];
  const text = events
    .filter((e): e is Extract<AssistantStreamEvent, { type: 'delta' }> => e.type === 'delta')
    .map((e) => e.text)
    .join('');
  return { status: res.statusCode, events, text, raw: res.body };
}

/** A self-hosted Anthropic provider (the scripted model answers for it), chosen for every message. */
function addProvider(state: AssistantState, script: Turn[] = []) {
  const model = fakeModel(script);
  state.llmFactory = model.factory;
  const row = state.ember.insertProvider({
    kind: 'anthropic',
    label: 'Anthropic',
    location: 'cloud',
    baseUrl: '',
    apiKey: KEY,
    enabled: true,
    timeoutSeconds: 30,
    requestsPerMinute: 60,
    retries: 0,
    models: [{ id: MODEL, label: MODEL, inputPricePerMillion: null, outputPricePerMillion: null, tools: true, contextTokens: null }],
  });
  const config = state.ember.config();
  // Every message goes to the model here: the built-in answers would hide what a model is sent.
  state.ember.saveConfig({ ...config, routing: { ...config.routing, builtInFirst: false, economy: { providerId: row.id, model: MODEL }, advanced: { providerId: row.id, model: MODEL } } });
  return model;
}

/** Bea (a grown-up) and Sam (a child, 9 on Thursday): birthdays, allergies, a diet, saved places and the home address. */
async function family(app: TestApp) {
  const patched = await app.api<Member>('PATCH', `/api/members/${app.admin.id}`, { birthday: '1985-03-14' });
  expect(patched.status).toBe(200);
  const bea = await app.addMember({ name: 'Bea', role: 'adult', birthday: '1987-12-09' });
  const sam = await app.addMember({ name: 'Sam', role: 'child', birthday: '2017-12-10' });
  const ok = async (method: 'POST' | 'PUT', url: string, body: unknown) => {
    const res = await app.api(method, url, body);
    expect(res.status, `${method} ${url}: ${JSON.stringify(res.body)}`).toBe(200);
    return res.body;
  };
  await ok('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['peanuts'], otherAllergies: ['kiwi fruit'], dislikes: ['mushrooms', 'gluten makes him ill'] });
  await ok('PUT', `/api/meals/preferences/${bea.member.id}`, { diets: ['vegetarian'] });
  const ing = (quantity: number, unit: string, name: string) => ({ quantity, unit, name });
  const satay = (await ok('POST', '/api/meals/recipes', { title: 'Satay noodles', ingredients: [ing(2, 'tbsp', 'peanut butter'), ing(200, 'g', 'rice noodles')] })) as Recipe;
  const soup = (await ok('POST', '/api/meals/recipes', { title: 'Tomato soup', ingredients: [ing(4, '', 'tomatoes'), ing(1, '', 'onion')] })) as Recipe;
  await ok('PUT', '/api/house/emergency/address', { address: '12 Acorn Road, Bristol BS1 1AA' });
  await ok('POST', '/api/places', { name: 'School', kind: 'school', address: '4 Larch Lane, Bristol BS2 2BB', latitude: 51.46, longitude: -2.59 });
  return { bea, sam, satay, soup };
}

const ctxFor = (app: TestApp, who: { id: string; role: Member['role']; cookie: string }): ToolContext => ({
  app: app.app,
  inject: async (opts) => {
    const res = await app.app.inject(opts);
    return { statusCode: res.statusCode, body: res.body };
  },
  headers: { cookie: who.cookie },
  memberId: who.id,
  role: who.role,
  tz: 'Europe/London',
  timeFormat: '24h',
  today: TODAY,
  cache: new Map(),
});

async function tool(app: TestApp, name: string, input: Record<string, unknown> = {}, who?: { id: string; role: Member['role']; cookie: string }) {
  const out = await runTool(name, input, ctxFor(app, who ?? { id: app.admin.id, role: 'admin', cookie: app.cookie }));
  expect(out.isError, `${name}: ${out.content}`).toBe(false);
  return { content: out.content, data: JSON.parse(out.content) as any, actions: out.actions };
}

/** Things that must never be in a request to a provider for this family, whatever is switched on. */
const NEVER = [HOUSEHOLD, '1985-03-14', '1987-12-09', '2017-12-10', '1985', '1987', '2017', 'Acorn Road', 'BS1 1AA', 'Larch Lane', 'BS2 2BB', TEST_PIN];
/** And these while nobody has agreed to share their allergies and diets. */
const HEALTH = ['peanut', 'kiwi', 'vegetarian', 'gluten', 'allergic', 'doesNotSuit'];

function expectNone(sent: string, words: string[]) {
  for (const w of words) expect(sent, `a provider was sent "${w}"`).not.toContain(w);
}

/** A household as 0.9.1 left it: Ember's settings saved with the old default (on), and no record of this check. */
function asBefore092(app: TestApp, change: (c: EmberConfig) => EmberConfig = (c) => c) {
  const state = assistantState(app.app);
  state.ember.saveConfig(change({ ...state.ember.config(), enabled: true }));
  app.app.db.prepare("DELETE FROM ember_settings WHERE key IN ('consentChecked', 'consent', 'dietaryConsent')").run();
  return state;
}

/* ───────────────────────────────────── Sending less ───────────────────────────────────── */

describe('what is said about a person', () => {
  it('works out an age in whole years, and nothing for a date it cannot read', () => {
    expect(ageOn('2017-12-10', TODAY)).toBe(8);
    expect(ageOn('2017-12-06', TODAY)).toBe(9);
    expect(ageOn('2017-12-07', TODAY)).toBe(8);
    expect(ageOn('2026-12-06', TODAY)).toBe(0);
    expect(ageOn('2027-01-01', TODAY)).toBeNull();
    expect(ageOn(null, TODAY)).toBeNull();
    expect(ageOn('not a date', TODAY)).toBeNull();
  });

  it('names a birthday by day and month only, and only inside the days the prompt lists', () => {
    expect(birthdaySoon('2017-12-10', TODAY)).toBe('10 December');
    expect(birthdaySoon('1985-12-06', TODAY)).toBe('6 December');
    expect(birthdaySoon('1985-12-20', TODAY)).toBe('20 December');
    expect(birthdaySoon('1985-12-21', TODAY)).toBeNull();
    expect(birthdaySoon('1985-12-05', TODAY)).toBeNull();
    // Across the new year, and a 29 February birthday in an ordinary year.
    expect(birthdaySoon('2010-01-02', '2026-12-28')).toBe('2 January');
    expect(birthdaySoon('2016-02-29', '2027-02-20')).toBe('28 February');
    expect(birthdaySoon('2016-02-29', '2028-02-20')).toBe('29 February');
    expect(birthdaySoon(null, TODAY)).toBeNull();
  });

  it('gives a child an age and a grown-up none', () => {
    expect(personFacts({ role: 'child', birthday: '2017-12-10' }, TODAY)).toEqual({ age: 8, birthdayOn: '10 December' });
    expect(personFacts({ role: 'child', birthday: '2015-06-01' }, TODAY)).toEqual({ age: 11 });
    expect(personFacts({ role: 'adult', birthday: '1987-12-09' }, TODAY)).toEqual({ birthdayOn: '9 December' });
    expect(personFacts({ role: 'admin', birthday: '1985-03-14' }, TODAY)).toEqual({});
    expect(personFacts({ role: 'child', birthday: null }, TODAY)).toEqual({});
  });

  it('keeps a plain dislike and drops one that reads like a health note', () => {
    expect(plainDislike('mushrooms')).toBe(true);
    expect(plainDislike('anything too spicy')).toBe(true);
    expect(plainDislike('gluten makes him ill')).toBe(false);
    expect(plainDislike('No nuts: allergy')).toBe(false);
    expect(plainDislike('vegetarian on weekdays')).toBe(false);
    expect(plainDislike('no nuts')).toBe(false);
    expect(plainDislike('Peanuts')).toBe(false);
    expect(plainDislike('coconut')).toBe(true);
    // The planner's own lines may name a food in the cupboard.
    expect(plainLine('uses the peanut butter')).toBe(true);
  });

  it('omits postcodes from the home location even when no town is available', async () => {
    t = await createTestApp();
    const members = t.app.listMembers();
    for (const [locationName, expected] of [
      ['BS1 4DJ, Bristol', 'Bristol'], ['bs14dj', 'not set'], ['BS1', 'not set'],
      ['London SW1A 1AA', 'London'], ['GIR 0AA', 'not set'], ['Bristol', 'Bristol'],
    ]) {
      const settings = { ...t.app.settings.get(), locationName };
      const result = buildContext({ settings, members, me: members[0], now: NOW });
      expect(result.split('\n')).toContain('Home location: ' + expected);
      expect(settings.locationName).toBe(locationName);
    }
  });

  it('builds the prompt without the household name, a date of birth or anything about allergies', async () => {
    t = await createTestApp();
    await family(t);
    const members = t.app.listMembers();
    const context = buildContext({ settings: t.app.settings.get(), members, me: members[0], now: NOW });
    expectNone(context, [...NEVER, ...HEALTH]);
    expect(context).not.toMatch(/Household:/);
    expect(context).toContain('Home location: Bristol');
    expect(context).toContain('- Alex (grown-up, admin) — the person you are talking to');
    expect(context).toContain('- Bea (grown-up, birthday on 9 December)');
    expect(context).toContain('- Sam (child, age 8, birthday on 10 December)');
    expect(context).toContain('Allergies and diets: not shared with you.');
    expect(context).toContain('check the ingredients');
    // Shared: the prompt says where they come from, and still holds none of them.
    const shared = buildContext({ settings: t.app.settings.get(), members, me: members[0], now: NOW, shareDietary: true });
    expect(shared).toContain('only for the people who agreed to share theirs');
    expectNone(shared, [...NEVER, ...HEALTH]);
  });
});

describe('what reaches a provider', () => {
  it('chat with a self-hosted provider: no date of birth, household name, address or allergy in any request', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    state.now = () => NOW;
    const { soup } = await family(t);
    const locationName = 'BS1 4DJ, Bristol';
    expect((await t.api('PATCH', '/api/settings', { locationName })).status).toBe(200);
    expect(t.app.settings.get().locationName).toBe(locationName);
    expect((await t.api('PUT', '/api/meals/plan', { date: TODAY, recipeId: soup.id })).status).toBe(200);
    const model = addProvider(state, [
      { tools: [{ name: 'get_family', input: {} }, { name: 'get_meal_planning_context', input: {} }, { name: 'get_meals', input: {} }, { name: 'get_meals', input: { view: 'use_it_up' } }] },
      { tools: [{ name: 'list_places', input: {} }, { name: 'get_emergency_info', input: {} }, { name: 'get_occasions', input: { days: 30 } }, { name: 'get_coming_up', input: {} }, { name: 'get_events', input: { from: TODAY, to: '2026-12-20' } }] },
      { text: 'Here you go.' },
    ]);

    const reply = await chat(t, 'Who is in the family, what could we cook this week and where is school?');
    expect(reply.text).toContain('Here you go.');
    expect(model.requests).toHaveLength(3);
    const sent = model.sent();
    expectNone(sent, [...NEVER, ...HEALTH]);
    expect(sent).not.toMatch(/BS1\s*4DJ/i);
    // Birthdays are listed without ages.
    expect(sent).not.toMatch(/turns \d/i);
    // What Ember does get: names, roles, a child's age, the town, a birthday's day, and that dietary needs are not shared.
    const system = (model.requests[0].system as { text: string }[])[1].text;
    expect(system).toContain('- Sam (child, age 8, birthday on 10 December)');
    expect(system).toContain('Home location: Bristol');
    const results = JSON.stringify(model.requests[2].messages);
    expect(results).toContain('Tomato soup');
    expect(results).toContain('Allergies and diets are not shared with you');
    expect(results).toContain('School');
    expect(results).toContain('In an emergency page');
    // The recipe that does not suit Sam is not offered at all, so nothing says whom it does not suit.
    expect(results).not.toContain('Satay noodles');
    expect(results).toContain('mushrooms');
  });

  it('chat on Homewick Cloud: the same holds for what goes to the gateway', async () => {
    gw = await new FakeGateway().start();
    t = await createTestApp({ config: { aiGateway: { url: gw.url, token: TOKEN } } });
    const state = assistantState(t.app);
    state.now = () => NOW;
    state.providers.setOverride(undefined, async () => undefined);
    const config = state.ember.config();
    state.ember.saveConfig({ ...config, routing: { ...config.routing, builtInFirst: false } });
    await family(t);
    gw.replies = [
      [
        { type: 'tool_use', id: 'toolu_1', name: 'get_family', input: {} },
        { type: 'tool_use', id: 'toolu_2', name: 'get_meal_planning_context', input: {} },
        { type: 'tool_use', id: 'toolu_3', name: 'list_places', input: {} },
        { type: 'tool_use', id: 'toolu_4', name: 'get_emergency_info', input: {} },
      ],
      [{ type: 'text', text: 'All found.' }],
    ];

    const reply = await chat(t, 'Tell me about the family and what we could cook.');
    expect(reply.text).toContain('All found.');
    expect(gw.bodies).toHaveLength(2);
    const sent = gw.bodies.join('\n');
    expectNone(sent, [...NEVER, ...HEALTH]);
    expect(sent).toContain('Sam (child, age 8, birthday on 10 December)');
    expect(sent).toContain('Allergies and diets are not shared with you');
  });

  it('an AI-written briefing leaves the household name out', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    state.now = () => NOW;
    await family(t);
    const model = addProvider(state, [{ text: 'HEADLINE: A quiet Sunday.\n\nNothing much on today, so enjoy the afternoon together.' }]);
    state.ember.saveConfig({ ...state.ember.config(), briefings: { aiWritten: true } });

    const briefing = await t.api<Briefing>('POST', '/api/assistant/briefing/generate', { kind: 'weekly' });
    expect(briefing.body.generatedBy).toBe('ai');
    expect(model.requests).toHaveLength(1);
    expectNone(model.sent(), [...NEVER, ...HEALTH]);
    // The week's birthdays are there by this year's day only.
    expect(model.sent()).toContain('birthday');
    expect(model.sent()).not.toMatch(/turns \d/i);
  });

  it('an AI-written briefing gets the plain headline between the data markers too', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    state.now = () => NOW;
    await t.api('POST', '/api/events', { title: 'Marmalade tasting', start: '2026-12-06T18:00:00.000Z', end: '2026-12-06T19:00:00.000Z', allDay: false });
    const model = addProvider(state, [{ text: 'HEADLINE: A quiet Sunday.\n\nNothing much on today, so enjoy the afternoon together.' }]);
    state.ember.saveConfig({ ...state.ember.config(), briefings: { aiWritten: true } });

    await t.api('POST', '/api/assistant/briefing/generate', { kind: 'morning' });
    const content = model.requests[0].messages[0].content!;
    const sent = typeof content === 'string' ? content : content.map((c) => ('text' in c ? c.text : '')).join('');
    expect(sent).toContain('Marmalade tasting');
    expect(sent.replace(/<<<HOMEWICK_DATA\n[\s\S]*?\nHOMEWICK_DATA>>>/g, '')).not.toContain('Marmalade');
  });

  it('allergies and diets are sent only for the people who agreed, from the next request, and only in the meal tools’ results', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    state.now = () => NOW;
    const { bea, sam } = await family(t);
    // Bea agrees for herself. Nobody has agreed for Sam.
    await agreeToDietary(t.app, bea.cookie, bea.member.id);
    const plan = { tools: [{ name: 'get_meal_planning_context', input: {} }] };
    const model = addProvider(state, [plan, { text: 'Planned.' }, plan, { text: 'Planned.' }]);

    await chat(t, 'What could we cook this week?');
    expect(model.requests).toHaveLength(2);
    // Never in the prompt, nor before a meal tool was used.
    expectNone(JSON.stringify(model.requests[0]), HEALTH);
    expectNone(JSON.stringify(model.requests[1].system), HEALTH);
    const first = JSON.stringify(model.requests[1].messages);
    expect(first).toContain('vegetarian');
    // Sam's allergies, his health-like dislike, and the recipe that does not suit him: none of it.
    expectNone(first, ['peanut', 'kiwi', 'gluten', 'allergic', 'doesNotSuit', 'Satay']);
    expect(first).toContain('mushrooms');

    // Nobody can agree for Sam, a child: not the admin, not Bea, not Sam. The next request still has none of his.
    for (const cookie of [t.cookie, bea.cookie, sam.cookie]) {
      const res = await t.app.inject({ method: 'POST', url: `/api/assistant/dietary-sharing/${sam.member.id}`, headers: { cookie }, payload: { version: EMBER_DIETARY_CONSENT_VERSION, accept: true } });
      expect(res.statusCode).toBe(403);
    }
    await chat(t, 'And what about next week?');
    expect(model.requests).toHaveLength(4);
    expectNone(JSON.stringify(model.requests[2]), HEALTH);
    expectNone(JSON.stringify(model.requests[3].system), HEALTH);
    const second = JSON.stringify(model.requests[3].messages.at(-1));
    expect(second).toContain('vegetarian');
    expectNone(second, ['peanut', 'kiwi', 'gluten', 'allergic', 'doesNotSuit', 'Satay']);
    expectNone(model.sent(), NEVER);
  });
});

describe('replies written from records that are no longer open', () => {
  async function talk(app: TestApp, message: string, conversationId?: string) {
    const res = await app.app.inject({ method: 'POST', url: '/api/assistant/chat', headers: { cookie: app.cookie }, payload: { message, ...(conversationId ? { conversationId } : {}) } });
    const start = frames(res.body).find((e) => e.type === 'start') as Extract<AssistantStreamEvent, { type: 'start' }>;
    return start.conversationId;
  }
  const replies = (request: LlmRequest) => JSON.stringify(request.messages.filter((m) => m.role === 'assistant'));
  const context = { tools: [{ name: 'get_meal_planning_context', input: {} }] };

  it('are not sent again once someone stops sharing their allergies and diets, or a tool is switched off', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    state.now = () => NOW;
    const { bea } = await family(t);
    await agreeToDietary(t.app, bea.cookie, bea.member.id);
    const model = addProvider(state, [context, { text: 'Bea is vegetarian, so tomato soup.' }, { text: 'Yes, vegetarian it is.' }]);
    const id = await talk(t, 'What could we cook this week?');
    await talk(t, 'Thanks, say that again?', id);
    expect(replies(model.requests.at(-1)!)).toContain('tomato soup');

    expect((await t.app.inject({ method: 'DELETE', url: `/api/assistant/dietary-sharing/${bea.member.id}`, headers: { cookie: bea.cookie } })).statusCode).toBe(200);
    await talk(t, 'And next week?', id);
    // The reply that used the meal tool, and the one that repeated it.
    expect(replies(model.requests.at(-1)!)).not.toContain('vegetarian');
    expect(replies(model.requests.at(-1)!)).toContain('I answered that from');

    // A reply with no note of what it was written from is held back as well.
    t.app.db.prepare("UPDATE assistant_messages SET drew = NULL, bare = 0, created_at = '2026-01-01T00:00:00.000Z' WHERE role = 'assistant'").run();
    await talk(t, 'Anything else?', id);
    expect(replies(model.requests.at(-1)!)).not.toContain('vegetarian');
  });

  it('are left out once an admin switches off what they were written from', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    state.now = () => NOW;
    await family(t);
    const model = addProvider(state, [{ tools: [{ name: 'get_meals', input: {} }] }, { text: 'Satay noodles on Friday.' }]);
    const id = await talk(t, 'What are we eating?');
    await talk(t, 'Lovely', id);
    expect(replies(model.requests.at(-1)!)).toContain('Satay');
    const config = state.ember.config();
    state.ember.saveConfig({ ...config, tools: { ...config.tools, disabled: ['get_meals'] } });
    await talk(t, 'And Saturday?', id);
    expect(replies(model.requests.at(-1)!)).not.toContain('Satay');
  });

  it('are described in the privacy note’s line about briefings', () => {
    const line = emberDisclaimer('self-hosted').sections[0].points.at(-1)!;
    for (const word of ['holidays', 'birthdays', 'list items', 'bills and renewals', 'ideas']) expect(line).toContain(word);
  });
});

describe('tool results', () => {
  it('say who is who without a date of birth, and places, the home and cars without addresses or registrations', async () => {
    t = await createTestApp();
    assistantState(t.app).now = () => NOW;
    const { sam } = await family(t);
    expect((await t.api('POST', '/api/vehicles', { nickname: 'Polestar', make: 'Polestar', model: '2', fuel: 'electric', registration: 'AB12CDE' })).status).toBe(200);

    const people = await tool(t, 'get_family');
    expect(people.data.members).toEqual([
      { name: 'Alex', role: 'admin', you: true },
      { name: 'Bea', role: 'adult', birthdayOn: '9 December' },
      { name: 'Sam', role: 'child', age: 8, birthdayOn: '10 December' },
    ]);
    const places = await tool(t, 'list_places');
    expect(places.data.places).toEqual([
      { name: 'Home', kind: 'home' },
      { name: 'School', kind: 'school' },
    ]);
    const emergency = await tool(t, 'get_emergency_info', {}, { id: sam.member.id, role: 'child', cookie: sam.cookie });
    expectNone(emergency.content, NEVER);
    expect(emergency.actions[0].url).toBe('/house/emergency');
    const cars = await tool(t, 'get_vehicles');
    expect(cars.content).toContain('Polestar');
    expect(cars.content).not.toContain('AB12CDE');
    // Birthdays as occasions and on the agenda: the day, never "Turning 9".
    const occasions = await tool(t, 'get_occasions', { days: 366 });
    expect(occasions.content).toContain('Sam');
    expect(occasions.content).not.toMatch(/Turning \d/);
    const comingUp = await tool(t, 'get_coming_up', { from: TODAY, to: '2026-12-31' });
    expect(comingUp.content).not.toMatch(/Turning \d/);
    for (const r of [people, places, occasions, comingUp, cars]) expectNone(r.content, NEVER);
  });

  it('list birthdays in the calendar without the age they bring', async () => {
    t = await createTestApp();
    assistantState(t.app).now = () => NOW;
    await family(t);
    // The calendar itself does say it, to the family.
    expect(JSON.stringify((await t.api('GET', `/api/events?from=${TODAY}&to=2026-12-20`)).body)).toContain('Sam turns 9');
    const events = await tool(t, 'get_events', { from: TODAY, to: '2026-12-20' });
    expect(events.content).toContain("Sam's birthday");
    expect(events.content).not.toMatch(/turns \d/i);
    expectNone(events.content, NEVER);
  });

  it('keep the emergency page’s grown-ups-only lines out, and say there is more on the page', async () => {
    t = await createTestApp();
    const { sam } = await family(t);
    const sheet = (await t.api('GET', '/api/house/emergency')).body as { places: { id: string; label: string }[] };
    const child = { id: sam.member.id, role: 'child' as const, cookie: sam.cookie };
    const stopcock = sheet.places.find((p) => p.label === 'Stopcock')!;
    await t.api('PATCH', `/api/house/emergency/places/${stopcock.id}`, { where: 'Under the sink' });
    const before = await tool(t, 'get_emergency_info');
    expect(before.data.more).toBeUndefined();

    const keys = sheet.places.find((p) => p.label === 'Spare keys')!;
    await t.api('PATCH', `/api/house/emergency/places/${keys.id}`, { where: 'In the blue flowerpot' });
    await t.api('POST', '/api/house/emergency/numbers', { label: 'Alarm code', number: '8264' });
    for (const who of [undefined, child]) {
      const out = await tool(t, 'get_emergency_info', {}, who);
      expectNone(out.content, ['blue flowerpot', '8264', 'Spare keys', 'Alarm code']);
      expect(out.content).toContain('Under the sink');
      expect(out.actions[0].url).toBe('/house/emergency');
      // A child does not see those lines on the page either, so is not told of them.
      if (who) expect(out.data.more).toBeUndefined();
      else expect(out.data.more).toContain('In an emergency page');
    }
  });

  it('meal tools send no meal or request note while someone in the family has not agreed', async () => {
    t = await createTestApp();
    const { soup } = await family(t);
    const today = new Date().toISOString().slice(0, 10);
    expect((await t.api('PUT', '/api/meals/plan', { date: today, recipeId: soup.id, note: 'No nuts for Sam' })).status).toBe(200);
    expect((await t.api('POST', '/api/meals/requests', { title: 'Curry', note: 'Sam cannot have cashews' })).status).toBe(200);
    for (const name of ['get_meals', 'get_meal_planning_context']) {
      const sent = await tool(t, name);
      expectNone(sent.content, ['No nuts', 'cashews']);
      expect(sent.content, name).toContain('Curry');
    }
  });

  it('meal tools leave out allergies, diets and the warnings about them for everyone who has not agreed', async () => {
    t = await createTestApp();
    const { satay, bea } = await family(t);
    const today = new Date().toISOString().slice(0, 10);
    // A meal planned by hand on the Meals page, where the warning is shown to the family.
    const planned = await t.api('PUT', '/api/meals/plan', { date: today, recipeId: satay.id });
    expect(planned.status).toBe(200);
    expect(JSON.stringify(planned.body)).toContain('peanut');

    const context = await tool(t, 'get_meal_planning_context');
    expectNone(context.content, HEALTH);
    expect(context.data.dietaryNeeds).toBe(DIETARY_NOT_SHARED);
    expect(context.data.allergyRule).toBeUndefined();
    const sam = context.data.eaters.find((e: { name: string }) => e.name === 'Sam');
    expect(sam).toEqual({ name: 'Sam', child: true, dislikes: ['mushrooms'] });
    expect(context.data.recipes.map((r: { recipe: string }) => r.recipe)).toEqual(['Tomato soup']);

    const week = await tool(t, 'get_meals', { weekStart: today });
    expect(week.data.meals[0].meal).toBe('Satay noodles');
    expect(week.data.meals[0].warnings).toBeUndefined();
    expect(week.data.meals[0].allergyCheck).toBeUndefined();
    expect(week.data.dietaryNeeds).toBe(DIETARY_NOT_SHARED);
    expectNone(week.content, ['peanuts', 'kiwi', 'vegetarian', 'allergic', 'Sam']);

    // Ember asks for a meal that clashes: Homewick's own check still refuses it, and does not say why to Ember.
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const plan = await tool(t, 'plan_meals', { meals: [{ date: tomorrow, recipe: 'Satay noodles' }, { date: tomorrow, slot: 'lunch', recipe: 'Tomato soup' }] });
    expect(plan.data.planned.map((m: { meal: string }) => m.meal)).toEqual(['Tomato soup']);
    expect(plan.data.leftOut).toHaveLength(1);
    expect(plan.data.leftOut[0].why).toContain('Meals page');
    expect(plan.data.dietaryNeeds).toBe(DIETARY_NOT_SHARED);
    expectNone(plan.content, ['peanuts', 'kiwi', 'vegetarian', 'allergic', 'Sam']);

    // An admin's yes for themselves says nothing about anyone else.
    await agreeToDietary(t.app, t.cookie, t.admin.id);
    const adminOnly = await tool(t, 'get_meal_planning_context');
    expectNone(adminOnly.content, HEALTH);
    expect(adminOnly.data.dietaryNeeds).toBe(dietaryPartlyShared(['Alex']));

    // Bea agrees for herself: the same tools say her diet, and still nothing of Sam's, a child.
    await agreeToDietary(t.app, bea.cookie, bea.member.id);
    const shared = await tool(t, 'get_meal_planning_context');
    expect(shared.data.eaters.find((e: { name: string }) => e.name === 'Bea').diets).toEqual(['vegetarian']);
    expect(shared.data.eaters.find((e: { name: string }) => e.name === 'Sam')).toEqual({ name: 'Sam', child: true, dislikes: ['mushrooms'] });
    expect(shared.data.allergyRule).toContain('Never tell anyone a meal is safe');
    expect(shared.data.dietaryNeeds).toBe(dietaryPartlyShared(['Alex', 'Bea']));
    // The recipe that does not suit Sam is still not offered at all.
    expect(shared.data.recipes.map((r: { recipe: string }) => r.recipe)).toEqual(['Tomato soup']);
    expectNone(shared.content, ['peanut', 'kiwi', 'gluten', 'allergic', 'doesNotSuit']);
    const sharedWeek = await tool(t, 'get_meals', { weekStart: today });
    expect(sharedWeek.data.meals[0].warnings).toBeUndefined();
    expect(sharedWeek.data.meals[0].allergyCheck).toBeUndefined();
    expectNone(sharedWeek.content, ['peanut', 'kiwi', 'allergic']);
  });
});

/* ───────────────────────────────────── Saying where messages go ───────────────────────────────────── */

describe('the notice about where messages go', () => {
  it('names the company when only the longer or planning messages go to it, and says when nothing may', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    addProvider(state);
    const cloud = state.ember.provider(state.ember.config().routing.economy!.providerId)!;
    const local = state.ember.insertProvider({ ...cloud, kind: 'ollama', label: 'Ollama', location: 'local', baseUrl: 'http://127.0.0.1:11434', apiKey: '' });
    const config = state.ember.config();
    state.ember.saveConfig({ ...config, routing: { ...config.routing, mode: 'auto', economy: { providerId: local.id, model: MODEL }, advanced: { providerId: cloud.id, model: MODEL }, fallbacks: [] } });
    const status = async () => (await t!.api<AssistantStatus>('GET', '/api/assistant/status')).body;
    expect(await status()).toMatchObject({ chat: true, cloudProvider: 'Anthropic' });
    expect((await status()).localOnly).toBeUndefined();

    state.ember.setPersonal(t.admin.id, { ...state.ember.personal(t.admin.id), localOnly: true });
    expect(await status()).toMatchObject({ chat: true, cloudProvider: null, localOnly: true });
  });
});

/* ───────────────────────────────────── Off until an admin agrees ───────────────────────────────────── */

describe('a new household', () => {
  it('has Ember off for everyone until an admin agrees, and records who agreed, when and to which version', async () => {
    t = await createTestApp({ ember: 'new' });
    const state = assistantState(t.app);
    const model = addProvider(state);
    const bea = await t.addMember({ name: 'Bea', role: 'adult' });

    const before = await t.api<EmberAdminState>('GET', '/api/admin/ember');
    expect(before.body.config.enabled).toBe(false);
    // The household gate is on, but it shares nobody's allergies and diets: that is each person's own yes.
    expect(before.body.config.privacy.dietaryOptIn).toBe(true);
    expect(dietarySharers(t.app, state.ember).size).toBe(0);
    expect(before.body.consent).toMatchObject({ disclaimerVersion: EMBER_DISCLAIMER_VERSION, hosting: 'self-hosted', record: null, needed: true, notice: false });
    for (const cookie of [t.cookie, bea.cookie]) {
      const status = (await t.app.inject({ method: 'GET', url: '/api/assistant/status', headers: { cookie } })).json() as AssistantStatus;
      expect(status).toMatchObject({ available: false, chat: false, enabled: false, reason: HOUSEHOLD_OFF });
      expect((await chat(t, 'Plan our Saturday', cookie)).status).toBe(403);
    }

    // The switch alone is refused: Ember is switched on by agreeing.
    const forced = await t.api('PUT', '/api/admin/ember/config', { ...before.body.config, enabled: true });
    expect(forced.status).toBe(409);
    expect(forced.body.error).toBe('consent_required');
    expect(state.ember.config().enabled).toBe(false);
    // Not without the tick, not to an old version of the note, and not by someone who is not an admin.
    expect((await t.api('POST', '/api/admin/ember/consent', { version: EMBER_DISCLAIMER_VERSION, accept: false, enable: true })).status).toBe(400);
    expect((await t.api('POST', '/api/admin/ember/consent', { version: '2020-01', accept: true, enable: true })).status).toBe(409);
    const notAdmin = await t.app.inject({ method: 'POST', url: '/api/admin/ember/consent', headers: { cookie: bea.cookie }, payload: { version: EMBER_DISCLAIMER_VERSION, accept: true, enable: true } });
    expect(notAdmin.statusCode).toBe(403);
    expect(hasConsent(state.ember)).toBe(false);
    expect(model.requests).toHaveLength(0);

    const agreed = await t.api<EmberAdminState['consent']>('POST', '/api/admin/ember/consent', { version: EMBER_DISCLAIMER_VERSION, accept: true, enable: true });
    expect(agreed.status).toBe(200);
    expect(agreed.body).toMatchObject({ needed: false, notice: false, record: { kind: 'accepted', version: EMBER_DISCLAIMER_VERSION, hosting: 'self-hosted', memberId: t.admin.id, memberName: 'Alex' } });
    expect(Date.parse(agreed.body.record!.at)).toBeGreaterThan(Date.now() - 60_000);
    expect(state.ember.config().enabled).toBe(true);
    expect(state.ember.activity().map((a) => a.summary)).toEqual(expect.arrayContaining([`Agreed to Ember’s privacy note (version ${EMBER_DISCLAIMER_VERSION})`, 'Switched Ember on for the household']));

    const reply = await chat(t, 'Plan our Saturday', bea.cookie);
    expect(reply.status).toBe(200);
    expect(model.requests).toHaveLength(1);

    // Switched off again at any time, and on again without a new record being needed by the server.
    const config = (await t.api<EmberAdminState>('GET', '/api/admin/ember')).body.config;
    expect((await t.api('PUT', '/api/admin/ember/config', { ...config, enabled: false })).status).toBe(200);
    expect((await chat(t, 'Hello again', bea.cookie)).status).toBe(403);
    expect((await t.api('PUT', '/api/admin/ember/config', { ...config, enabled: true })).status).toBe(200);
  });

  it('keeps allergies and diets behind each person’s own yes, which needs Ember agreed to first', async () => {
    t = await createTestApp({ ember: 'new' });
    const state = assistantState(t.app);
    const dietary = { version: EMBER_DIETARY_CONSENT_VERSION, accept: true };
    // Not before Ember itself has been agreed to.
    expect((await t.api('POST', `/api/assistant/dietary-sharing/${t.admin.id}`, dietary)).status).toBe(409);
    // The admin route of early 0.9.1 builds is gone.
    expect((await t.api('POST', '/api/admin/ember/consent/dietary', dietary)).status).toBe(404);
    await agreeToEmber(t.app, t.cookie);
    // A settings page from early 0.9.1 still sends the old switch: it is accepted and means nothing.
    const config = (await t.api<EmberAdminState>('GET', '/api/admin/ember')).body.config;
    expect((await t.api('PUT', '/api/admin/ember/config', { ...config, privacy: { ...config.privacy, shareDietary: true } })).status).toBe(200);
    expect(state.ember.config().privacy).not.toHaveProperty('shareDietary');
    expect(dietarySharers(t.app, state.ember).size).toBe(0);
  });
});

/* ───────────────────────────────────── Allergies and diets: each person’s own yes ───────────────────────────────────── */

describe('allergies and diets: each person’s own yes', () => {
  const give = (cookie: string, memberId: string, extra: Record<string, unknown> = {}) =>
    t!.app.inject({ method: 'POST', url: `/api/assistant/dietary-sharing/${memberId}`, headers: { cookie }, payload: { version: EMBER_DIETARY_CONSENT_VERSION, accept: true, ...extra } });
  const stop = (cookie: string, memberId: string) => t!.app.inject({ method: 'DELETE', url: `/api/assistant/dietary-sharing/${memberId}`, headers: { cookie } });
  const view = async (cookie: string) => (await t!.app.inject({ method: 'GET', url: '/api/assistant/dietary-sharing', headers: { cookie } })).json() as EmberDietaryState;
  const sharers = () => [...dietarySharers(t!.app, assistantState(t!.app).ember)].sort();
  const log = () => assistantState(t!.app).ember.activity().map((a) => a.summary).join('\n');

  it('an admin cannot agree for another grown-up, and a child cannot agree at all', async () => {
    t = await createTestApp();
    const { bea, sam } = await family(t);
    const state = assistantState(t.app);
    // The admin, for Bea: not even with the parent or guardian tick.
    expect((await give(t.cookie, bea.member.id)).statusCode).toBe(403);
    expect((await give(t.cookie, bea.member.id, { guardian: true })).statusCode).toBe(403);
    // Bea, for the admin.
    expect((await give(bea.cookie, t.admin.id)).statusCode).toBe(403);
    // Sam, for himself, with or without the tick.
    expect((await give(sam.cookie, sam.member.id)).statusCode).toBe(403);
    expect((await give(sam.cookie, sam.member.id, { guardian: true })).statusCode).toBe(403);
    // Nor can the admin stop a yes that is Bea's to give.
    expect((await stop(t.cookie, bea.member.id)).statusCode).toBe(403);
    expect(state.ember.dietaryConsents()).toEqual({});
    expect(sharers()).toEqual([]);
    expectNone((await tool(t, 'get_meal_planning_context')).content, HEALTH);
  });

  it('a grown-up agrees for themselves, with what they agreed to recorded', async () => {
    t = await createTestApp();
    const { bea, sam } = await family(t);
    const state = assistantState(t.app);
    expect((await give(bea.cookie, bea.member.id, { accept: false })).statusCode).toBe(400);
    expect((await give(bea.cookie, bea.member.id, { version: '2026-12' })).statusCode).toBe(409);
    const res = await give(bea.cookie, bea.member.id);
    expect(res.statusCode).toBe(200);
    const record = state.ember.dietaryConsents()[bea.member.id];
    expect(record).toMatchObject({ memberId: bea.member.id, basis: 'self', givenBy: bea.member.id, givenByName: 'Bea', version: EMBER_DIETARY_CONSENT_VERSION, hosting: 'self-hosted', withdrawnAt: null });
    expect(Date.parse(record.at)).toBeGreaterThan(Date.now() - 60_000);
    expect(sharers()).toEqual([bea.member.id]);
    expect(log()).toContain(`Bea agreed to share their own allergies and diets with Ember (version ${EMBER_DIETARY_CONSENT_VERSION})`);

    // Bea sees herself and the children; the admin sees that Bea shares, but not her record; Sam sees only himself.
    const hers = await view(bea.cookie);
    expect(hers.people.map((p) => p.name)).toEqual(['Bea', 'Sam']);
    expect(hers.people[0]).toMatchObject({ sharing: true, canGive: true, canWithdraw: true, record: { basis: 'self' } });
    expect(hers.people[1]).toMatchObject({ sharing: false, canGive: false, canWithdraw: false, record: null });
    const admins = await view(t.cookie);
    expect(admins.people.find((p) => p.name === 'Bea')).toMatchObject({ sharing: true, record: null, canGive: false, canWithdraw: false });
    const his = await view(sam.cookie);
    expect(his.people).toEqual([expect.objectContaining({ name: 'Sam', sharing: false, canGive: false })]);
  });

  it('a child’s allergies and diets are never shared, whatever records exist', async () => {
    t = await createTestApp();
    const { bea, sam } = await family(t);
    const state = assistantState(t.app);
    // Nobody can agree for Sam: not Bea, not the admin, not with a "parent or guardian" field, not Sam himself.
    for (const cookie of [bea.cookie, t.cookie, sam.cookie]) {
      expect((await give(cookie, sam.member.id)).statusCode).toBe(403);
      expect((await give(cookie, sam.member.id, { guardian: true })).statusCode).toBe(403);
    }
    expect(state.ember.dietaryConsents()).toEqual({});
    // Records written by anything else (an early build, a restored backup, a hand edit) are ignored for a child:
    // a parent's yes, and a yes in his own name.
    const base = { version: EMBER_DIETARY_CONSENT_VERSION, hosting: 'self-hosted' as const, at: '2026-12-10T10:00:00.000Z', withdrawnAt: null, withdrawnBy: null, withdrawnByName: null };
    for (const record of [
      { ...base, memberId: sam.member.id, basis: 'parent-or-guardian', givenBy: bea.member.id, givenByName: 'Bea' },
      { ...base, memberId: sam.member.id, basis: 'self', givenBy: sam.member.id, givenByName: 'Sam' },
    ]) {
      state.ember.putJson('dietaryConsents', { [sam.member.id]: record });
      expect(dietaryConsentCounts(t.app, sam.member, record as unknown as EmberDietaryConsent)).toBe(false);
      expect(sharers()).toEqual([]);
      const context = await tool(t, 'get_meal_planning_context');
      expectNone(context.content, HEALTH);
      expect(context.data.eaters.find((e: { name: string }) => e.name === 'Sam')).toEqual({ name: 'Sam', child: true, dislikes: ['mushrooms'] });
      expect((await view(bea.cookie)).people.find((p) => p.name === 'Sam')).toMatchObject({ sharing: false, canGive: false });
    }
    // Even with every grown-up sharing, the household is not "everyone": a note nobody can tie to a person stays out.
    await agreeToDietary(t.app, t.cookie, t.admin.id);
    await agreeToDietary(t.app, bea.cookie, bea.member.id);
    expect(sharers()).toEqual([t.admin.id, bea.member.id].sort());
    expectNone((await tool(t, 'get_meal_planning_context')).content, ['peanut', 'kiwi', 'gluten', 'allergic', 'doesNotSuit']);
  });

  it('withdrawing stops sharing from the next request, and the household switch only ever takes it away', async () => {
    t = await createTestApp();
    const state = assistantState(t.app);
    state.now = () => NOW;
    const { bea, sam } = await family(t);
    await agreeToDietary(t.app, bea.cookie, bea.member.id);
    const plan = { tools: [{ name: 'get_meal_planning_context', input: {} }] };
    const model = addProvider(state, [plan, { text: 'One.' }, plan, { text: 'Two.' }, plan, { text: 'Three.' }]);
    const lastResult = (i: number) => JSON.stringify(model.requests[i].messages.at(-1));

    await chat(t, 'What could we cook this week?');
    expect(lastResult(1)).toContain('vegetarian');

    // Only Bea can stop hers (not the admin, not Sam): one tap, nothing to confirm.
    expect((await stop(t.cookie, bea.member.id)).statusCode).toBe(403);
    expect((await stop(sam.cookie, bea.member.id)).statusCode).toBe(403);
    expect((await stop(bea.cookie, bea.member.id)).statusCode).toBe(200);
    expect(state.ember.dietaryConsents()[bea.member.id]).toMatchObject({ withdrawnBy: bea.member.id, withdrawnByName: 'Bea' });
    expect(Date.parse(state.ember.dietaryConsents()[bea.member.id].withdrawnAt!)).toBeGreaterThan(Date.now() - 60_000);
    expect(log()).toContain('Bea stopped sharing their allergies and diets with Ember');
    expect(sharers()).toEqual([]);
    await chat(t, 'And next week?');
    expectNone(lastResult(3), HEALTH);
    expect(lastResult(3)).toContain('not shared');

    // Bea agrees again; then the admin switches the household gate off: nobody's are sent, and nobody can agree.
    await agreeToDietary(t.app, bea.cookie, bea.member.id);
    const config = state.ember.config();
    expect((await t.api('PUT', '/api/admin/ember/config', { ...config, privacy: { ...config.privacy, dietaryOptIn: false } })).status).toBe(200);
    expect(log()).toContain('Stopped sharing allergies and diets with Ember for everyone in the household');
    expect(sharers()).toEqual([]);
    const refused = await give(t.cookie, t.admin.id);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe('dietary_off');
    await chat(t, 'And the week after?');
    expectNone(lastResult(5), HEALTH);
    // Back on: each person's own yes counts again, and nobody else's appears.
    expect((await t.api('PUT', '/api/admin/ember/config', { ...config, privacy: { ...config.privacy, dietaryOptIn: true } })).status).toBe(200);
    expect(sharers()).toEqual([bea.member.id]);
  });

  it('a household-wide yes from an early 0.9.1 build is not turned into anyone’s own', async () => {
    t = await createTestApp();
    const { bea } = await family(t);
    const state = assistantState(t.app);
    // As main after PR #18 left it: the switch on, one yes from the admin for everyone, and this check not yet run.
    state.ember.putJson('dietaryConsent', { version: '2026-12', hosting: 'self-hosted', memberId: t.admin.id, memberName: 'Alex', at: '2026-12-10T10:00:00.000Z' });
    state.ember.putJson('config', { ...state.ember.config(), privacy: { ...state.ember.config().privacy, shareDietary: true } });
    // And a per-person record to the old wording, as no build ever wrote: it would not count either.
    const old: EmberDietaryConsent = { memberId: bea.member.id, basis: 'self', givenBy: bea.member.id, givenByName: 'Bea', version: '2026-12', hosting: 'self-hosted', at: '2026-12-10T10:00:00.000Z', withdrawnAt: null, withdrawnBy: null, withdrawnByName: null };
    state.ember.saveDietaryConsent(old);
    t.app.db.prepare("DELETE FROM ember_settings WHERE key = 'dietaryPerPersonChecked'").run();

    upgradeEmber(t.app, state.ember);
    expect(state.ember.getJson('dietaryConsent')).toBeNull();
    expect(state.ember.getJson<EmberConfig>('config')!.privacy).not.toHaveProperty('shareDietary');
    expect(sharers()).toEqual([]);
    const said = 'the household-wide agreement (given by Alex on 2026-12-10) was not carried over. Nobody’s are shared until each grown-up agrees for themselves.';
    expect(log()).toContain(said);
    const context = await tool(t, 'get_meal_planning_context');
    expectNone(context.content, HEALTH);
    expect(context.data.dietaryNeeds).toBe(DIETARY_NOT_SHARED);
    // Once only.
    upgradeEmber(t.app, state.ember);
    expect(log().split(said).length).toBe(2);
    // Each person can then agree as usual.
    await agreeToDietary(t.app, bea.cookie, bea.member.id);
    expect(sharers()).toEqual([bea.member.id]);
  });
});

describe('no model is called before an admin has agreed', () => {
  /** Ember switched on and a provider chosen, as could only happen in data from before 0.9.1: but nobody has agreed. */
  async function onWithoutConsent() {
    t = await createTestApp({ ember: 'new' });
    const state = assistantState(t.app);
    state.now = () => NOW;
    const model = addProvider(state);
    state.ember.saveConfig({
      ...state.ember.config(),
      enabled: true,
      briefings: { aiWritten: true },
      privacy: { ...state.ember.config().privacy, allowCloud: true },
      safeguarding: { providerModeration: true, moderationProviderId: state.ember.providers()[0].id, requireModerationForChildren: false },
    });
    expect(hasConsent(state.ember)).toBe(false);
    return { t, state, model };
  }

  it('chat answers from Homewick itself or says an admin needs to agree, and planning in chat waits too', async () => {
    const { t, state, model } = await onWithoutConsent();
    let moderated = 0;
    const adapter = state.providers.adapter(state.ember.providers()[0]);
    adapter.moderate = async () => {
      moderated += 1;
      return { flagged: false, categories: [] };
    };
    state.providers.setOverride(() => adapter);

    const status = (await t.api<AssistantStatus>('GET', '/api/assistant/status')).body;
    expect(status).toMatchObject({ available: true, chat: false, enabled: false, consentNeeded: true, cloudProvider: null });
    for (const message of ['Plan our Saturday: two of us, £60, home by five', 'Write me a poem about our week and compare it with last week?']) {
      const reply = await chat(t, message);
      expect(reply.status).toBe(200);
      expect(reply.text).toBe(CONSENT_MESSAGE);
    }
    expect(model.requests).toHaveLength(0);
    expect(moderated).toBe(0);
    // However it is asked for, no model is usable, and a call built some other way is refused.
    const ref = state.ember.config().routing.economy!;
    expect(state.providers.usable(ref, true)).toBeNull();
    expect(state.providers.chain(ref, [ref], true)).toEqual([]);
    const call = { row: state.ember.providers()[0], model: MODEL, adapter, capabilities: adapter.capabilities(MODEL) };
    await expect(state.providers.call(call, { model: MODEL, system: { stable: 'x', context: 'y' }, messages: [{ role: 'user', text: 'hello' }], maxOutputTokens: 100, signal: AbortSignal.timeout(5_000) })).rejects.toBeInstanceOf(ProviderError);
    expect(model.requests).toHaveLength(0);

    // Once an admin agrees, the same message goes to the model.
    await agreeToEmber(t.app, t.cookie);
    await chat(t, 'Write me a poem about our week and compare it with last week?');
    expect(model.requests).toHaveLength(1);
    expect(moderated).toBe(1);
  });

  it('briefings are written by rules, on request and from the scheduler', async () => {
    const { t, state, model } = await onWithoutConsent();
    const asked = await t.api<Briefing>('POST', '/api/assistant/briefing/generate', { kind: 'morning' });
    expect(asked.status).toBe(200);
    expect(asked.body.generatedBy).toBe('rules');
    const household = await t.api<Briefing>('POST', '/api/assistant/briefing/generate', { kind: 'morning', scope: 'household' });
    expect(household.body.generatedBy).toBe('rules');

    // 07:15 on a Sunday: the household briefing and each person's morning one are due.
    state.store.setPrefs(t.admin.id, { ...state.store.getPrefs(t.admin.id), morningBriefing: true, morningTime: '07:15' });
    const tick = await runTick(t.app, state, new Date('2026-12-06T07:15:00Z'));
    expect(tick.briefings.length).toBeGreaterThan(0);
    expect(tick.briefings.every((b) => b.generatedBy === 'rules')).toBe(true);
    expect(model.requests).toHaveLength(0);

    await agreeToEmber(t.app, t.cookie);
    state.ember.cacheClear();
    await t.api<Briefing>('POST', '/api/assistant/briefing/generate', { kind: 'evening' });
    expect(model.requests).toHaveLength(1);
  });

  it('with Ember off, the scheduler writes nothing at all', async () => {
    t = await createTestApp({ ember: 'new' });
    const state = assistantState(t.app);
    const model = addProvider(state);
    state.store.setPrefs(t.admin.id, { ...state.store.getPrefs(t.admin.id), morningBriefing: true, morningTime: '07:15' });
    const tick = await runTick(t.app, state, new Date('2026-12-06T07:15:00Z'));
    expect(tick).toEqual({ briefings: [], nudges: 0 });
    expect(model.requests).toHaveLength(0);
  });
});

/* ───────────────────────────────────── Upgrading ───────────────────────────────────── */

describe('upgrading a household from before 0.9.1', () => {
  it('Homewick Cloud: Ember is switched off until an admin agrees, and nothing is deleted', async () => {
    gw = await new FakeGateway().start();
    t = await createTestApp({ ember: 'new', config: { aiGateway: { url: gw.url, token: TOKEN } } });
    const bea = await t.addMember({ name: 'Bea', role: 'adult' });
    const state = asBefore092(t);
    state.providers.setOverride(undefined, async () => undefined);
    // A chat kept from before, and AI-written briefings switched on.
    state.ember.saveConfig({ ...state.ember.config(), briefings: { aiWritten: true } });
    const kept = state.store.createConversation(bea.member.id, 'Old chat', 'About Saturday');
    state.store.addMessage(kept.id, 'user', 'What is on on Saturday?');

    // The first request after the update (the app asks for Ember's status as it opens).
    const status = (await t.app.inject({ method: 'GET', url: '/api/assistant/status', headers: { cookie: bea.cookie } })).json() as AssistantStatus;
    expect(status).toMatchObject({ available: false, enabled: false, reason: HOUSEHOLD_OFF });
    expect(state.ember.config().enabled).toBe(false);
    expect(state.ember.consent()).toBeNull();
    expect((await chat(t, 'Plan our Saturday', bea.cookie)).status).toBe(403);
    expect((await runTick(t.app, state, new Date('2026-12-06T07:15:00Z'))).briefings).toEqual([]);
    expect(gw.bodies).toHaveLength(0);
    // Nothing deleted: the chat is still there, under its retention period, and the log says what happened.
    expect(state.store.messages(kept.id)).toHaveLength(1);
    expect(state.ember.config().privacy.retentionDays).toBe(90);
    expect(state.ember.activity().map((a) => a.summary).join('\n')).toContain('switched off until an admin reads and agrees');
    const admin = (await t.api<EmberAdminState>('GET', '/api/admin/ember')).body;
    expect(admin.consent).toMatchObject({ hosting: 'cloud', needed: true, record: null });

    // An admin agrees: Ember is back, and the gateway is used again.
    await agreeToEmber(t.app, t.cookie);
    expect(state.ember.consent()).toMatchObject({ kind: 'accepted', hosting: 'cloud', memberId: t.admin.id });
    const reply = await chat(t, 'Write a poem about our week, and compare it with last week?', bea.cookie);
    expect(reply.text).toContain('Hello from Homewick Cloud.');
    expect(gw.bodies).toHaveLength(1);
    // The check runs once: switching Ember off and on later is the admin's own business.
    upgradeEmber(t.app, state.ember);
    expect(state.ember.config().enabled).toBe(true);
  });

  it('self-hosted with its own provider: Ember carries on, and admins are shown the note until one has read it', async () => {
    t = await createTestApp({ ember: 'new' });
    const state0 = assistantState(t.app);
    const model = addProvider(state0, [{ text: 'Still here.' }]);
    const state = asBefore092(t);
    upgradeEmber(t.app, state.ember);

    expect(state.ember.config().enabled).toBe(true);
    expect(state.ember.consent()).toMatchObject({ kind: 'existing-setup', memberId: null, hosting: 'self-hosted' });
    // Nobody's allergies and diets are sent: that needs each person's own yes.
    expect(dietarySharers(t.app, state.ember).size).toBe(0);
    const reply = await chat(t, 'Write a poem about our week, and compare it with last week?');
    expect(reply.text).toContain('Still here.');
    expect(model.requests).toHaveLength(1);
    const admin = (await t.api<EmberAdminState>('GET', '/api/admin/ember')).body;
    expect(admin.consent).toMatchObject({ needed: false, notice: true, record: { kind: 'existing-setup' } });

    // The admin reads it once: recorded in their name, and the notice goes.
    const read = await t.api<EmberAdminState['consent']>('POST', '/api/admin/ember/consent', { version: EMBER_DISCLAIMER_VERSION, accept: true });
    expect(read.body).toMatchObject({ needed: false, notice: false, record: { kind: 'accepted', memberId: t.admin.id } });
    expect(state.ember.config().enabled).toBe(true);
  });

  it('self-hosted with no provider: nothing changes, and a provider added later waits for an admin to agree', async () => {
    t = await createTestApp({ ember: 'new' });
    const state = asBefore092(t);
    upgradeEmber(t.app, state.ember);
    expect(state.ember.config().enabled).toBe(true);
    expect(state.ember.consent()).toBeNull();
    // Built-in answers carry on: they use no model.
    const builtIn = await chat(t, "What's on today?");
    expect(builtIn.status).toBe(200);
    expect(builtIn.text).not.toBe(CONSENT_MESSAGE);

    const model = addProvider(state);
    upgradeEmber(t.app, state.ember);
    expect(state.ember.consent()).toBeNull();
    expect((await chat(t, 'Write a poem about our week, and compare it with last week?')).text).toBe(CONSENT_MESSAGE);
    expect(model.requests).toHaveLength(0);
    expect((await t.api<EmberAdminState>('GET', '/api/admin/ember')).body.consent.needed).toBe(true);
  });

  it('a household from before Ember 2.0 with its own Anthropic key keeps Ember on, with the note to read', async () => {
    t = await createTestApp({ ember: 'new' });
    const state = assistantState(t.app);
    // As that household's data was: people, a key in Settings → Integrations, and no Ember settings at all.
    t.app.db.prepare('DELETE FROM ember_settings').run();
    t.app.settings.patch({ integrations: { anthropicApiKey: KEY } });
    upgradeEmber(t.app, state.ember);
    expect(state.ember.config().enabled).toBe(true);
    expect(state.ember.providers()).toHaveLength(1);
    expect(state.ember.consent()).toMatchObject({ kind: 'existing-setup' });
  });

  it('a yes given on a family’s own server does not carry over to Homewick Cloud', async () => {
    gw = await new FakeGateway().start();
    t = await createTestApp({ ember: 'new', config: { aiGateway: { url: gw.url, token: TOKEN } } });
    const state = assistantState(t.app);
    // As restored from a self-hosted backup: Ember on, and the admin's own allergies shared, agreed to there.
    state.ember.saveConsent({ kind: 'accepted', version: EMBER_DISCLAIMER_VERSION, hosting: 'self-hosted', memberId: t.admin.id, memberName: 'Alex', at: '2026-12-01T10:00:00.000Z' });
    const mine: EmberDietaryConsent = { memberId: t.admin.id, basis: 'self', givenBy: t.admin.id, givenByName: 'Alex', version: EMBER_DIETARY_CONSENT_VERSION, hosting: 'self-hosted', at: '2026-12-01T10:00:00.000Z', withdrawnAt: null, withdrawnBy: null, withdrawnByName: null };
    state.ember.saveDietaryConsent(mine);
    state.ember.saveConfig({ ...state.ember.config(), enabled: true });

    upgradeEmber(t.app, state.ember);
    expect(state.ember.consent()).toBeNull();
    expect(state.ember.config()).toMatchObject({ enabled: false });
    // The yes to share allergies named the other kind of server: it does not count here, even once Ember is agreed to again.
    expect(dietaryConsentCounts(t.app, { id: t.admin.id, role: 'admin' }, mine)).toBe(false);
    expect((await chat(t, 'Plan our Saturday')).status).toBe(403);
    expect(gw.bodies).toHaveLength(0);
    await agreeToEmber(t.app, t.cookie);
    expect(dietarySharers(t.app, state.ember).size).toBe(0);
  });
});

/* ───────────────────────────────────── Setup and the note itself ───────────────────────────────────── */

describe('guided setup', () => {
  it('has an optional Ember step that is off until an admin agrees, and can be skipped', async () => {
    t = await createTestApp({ ember: 'new' });
    const state = assistantState(t.app);
    const guide = (await t.api<OnboardingState>('GET', '/api/onboarding')).body;
    const ids = guide.steps.map((s) => s.id);
    expect(ids).toContain('ember');
    expect(ids.indexOf('ember')).toBe(ids.indexOf('integrations') - 1);
    expect(guide.steps.find((s) => s.id === 'ember')).toEqual({ id: 'ember', state: 'todo', hasData: false });

    // Skipped, or even marked done: Ember stays off, because only agreeing switches it on.
    const skipped = (await t.api<OnboardingState>('PUT', '/api/onboarding', { step: 'ember', state: 'skipped' })).body;
    expect(skipped.steps.find((s) => s.id === 'ember')).toMatchObject({ state: 'skipped', hasData: false });
    await t.api('PUT', '/api/onboarding', { step: 'ember', state: 'done' });
    expect(state.ember.config().enabled).toBe(false);
    expect(hasConsent(state.ember)).toBe(false);

    // Switched on from the step, through the same route as Settings.
    await agreeToEmber(t.app, t.cookie);
    const after = (await t.api<OnboardingState>('GET', '/api/onboarding')).body;
    expect(after.steps.find((s) => s.id === 'ember')).toMatchObject({ hasData: true });
    expect(state.ember.config().enabled).toBe(true);
  });
});

describe('the privacy note', () => {
  const textOf = (hosting: 'cloud' | 'self-hosted') => {
    const d = emberDisclaimer(hosting);
    return [d.title, d.intro, ...d.sections.flatMap((s) => [s.heading, ...s.points]), d.privacyLine, d.privacyUrl, d.confirm].join('\n');
  };

  it('says where things go for this kind of server, and links to the privacy notice', () => {
    const cloud = textOf('cloud');
    expect(cloud).toContain('Anthropic, in the United States, through the Homewick Cloud AI gateway');
    expect(cloud).not.toContain('Ollama');
    const own = textOf('self-hosted');
    expect(own).toContain('the AI provider an admin adds in Settings → Ember AI');
    expect(own).toContain('does not leave your home');
    expect(own).not.toContain('Anthropic');
    for (const text of [cloud, own]) {
      expect(text).toContain(EMBER_PRIVACY_URL);
      expect(EMBER_PRIVACY_URL).toBe('https://homewick.app/privacy/');
      for (const said of ['medicines', 'dates of birth', 'PINs', 'Photos', 'Allergies and diets', 'Money area', 'approves each child', 'read children’s chats', 'Conversation retention', 'switch Ember off at any time']) {
        expect(text, said).toContain(said);
      }
      // No promises about what a provider does with it: that is for the privacy notice and the provider's terms.
      expect(text).not.toMatch(/never (used|trained)|not (used|trained|stored|kept) (by|for)|delete[sd]? (it )?after|zero retention/i);
    }
    expect(emberDisclaimer('cloud').version).toBe(EMBER_DISCLAIMER_VERSION);
    expect(EMBER_DISCLAIMER_VERSION).toMatch(/^\d{4}-\d{2}(\.\d+)?$/);
  });

  it('asks each grown-up for an explicit yes to sharing allergies and diets: what, with whom, why, optional, how to stop', () => {
    const mine = emberDietaryConsent('cloud');
    const text = mine.points.join(' ');
    expect(mine.version).toBe(EMBER_DIETARY_CONSENT_VERSION);
    expect(EMBER_DIETARY_CONSENT_VERSION).not.toBe('2026-12');
    for (const said of ['allergies and diets', 'health information', 'Anthropic, in the United States', 'suggest meals', 'warn about your allergies', 'optional', 'off until you switch it on', 'To stop', 'An admin cannot agree for you', 'Children’s allergies and diets are never shared']) {
      expect(text, said).toContain(said);
    }
    expect(mine.confirm).toBe('I agree to share my allergies and diets with Ember’s AI provider');
    const own = emberDietaryConsent('self-hosted').points.join(' ');
    expect(own).toContain('the AI provider an admin has set up');
    expect(own).not.toContain('Anthropic');
    // The main note no longer says an admin decides.
    expect(textOf('cloud')).toContain('unless a grown-up agrees to share their own');
    expect(textOf('cloud')).toContain('children’s are never shared');
  });
});
