/**
 * Ember's "things to do" evaluation (0.9.3): twelve realistic family questions, run through the real chat route
 * against a fixture household (two grown-ups, a 3-year-old and an 8-year-old, in Blackpool) and a fixture regional
 * catalogue (eval-fixture.ts: OpenStreetMap-style places with hygiene ratings, facilities and notable sights, and Data
 * Thistle-style events), with a scripted model (no AI provider is called).
 *
 * The script plays a well-behaved model: it calls the tool a model should call for the question, then shows the top
 * results with show_picks and words a reply from the tool's own figures. What is evaluated is everything Homewick
 * controls: the tool's ranking and filtering for each question, the facts it hands over (real prices or "Price not
 * listed", hours on that day, hygiene, facilities), what restricted listings reveal (never a description), the pick
 * cards, and nothing personal (no birthdays or ages) reaching the model.
 *
 * 0.9.4 adds the problems a live run on a real household found: nothing whose hours are not listed is offered for the
 * evening, a day out is a full day at a major attraction, a pick card shows the showing Ember chose (not the
 * listing's first), a restricted listing is never described from its title, plans include listings with set times
 * (shown as the listing's own card), and the number of model calls each question takes (the AI allowance).
 *
 * Live run against a real household: see docs/EMBER.md "Evaluating things to do" (scripts/ember-eval-live.mjs).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AssistantAction, AssistantStreamEvent, WeatherForecast } from '@homewick/shared';
import { addDays, localDate } from '../../core/util.js';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { evalDays, evalItems } from '../discover/planner/eval-fixture.js';
import { BLACKPOOL } from '../discover/planner/fixtures.js';
import type { RegionalItem } from '../discover/planner/places.js';
import type { ChatRequest, ChatResult, ProviderAdapter } from './providers/types.js';
import { shortDate } from './format.js';
import { assistantState, type AssistantState } from './state.js';
import './tools-household.js';
import { DISCOVER_TOOLS } from './tools-discover.js';
import './tools-planner.js';

const TZ = 'Europe/London';
const TOKEN = 'test-regional-token-0123456789abcdefghijklmnop';
// The fixture is a winter one: its times are written in UTC, and the model village is closed until March.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-16T10:00:00.000Z') });
const today = localDate(TZ);
const tomorrow = addDays(today, 1);
const { friday, saturday } = evalDays(today);
const sunday = addDays(saturday, 1);
const MIA_BIRTHDAY = `${Number(today.slice(0, 4)) - 3}-02-11`;
const LEO_BIRTHDAY = `${Number(today.slice(0, 4)) - 8}-05-23`;

/** Fields a restricted (picks-only) listing may show the model: enough to choose, never a description or link. */
const RESTRICTED_KEYS = new Set(['ref', 'restricted', 'title', 'what', 'when', 'price', 'party', 'town', 'distance', 'ageFrom', 'why', 'source']);
/** What the scripted model writes for a pick's "why", when a case wants a particular line. */
type Why = (r: Result) => string;
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
type PlanData = { options: { option: string; total: string; leave: string; home: string; stops: string[] }[] };
type PickPlan = NonNullable<NonNullable<AssistantAction['pick']>['plan']>;

type Result = Record<string, unknown> & { ref: string; price: string };
interface Case {
  prompt: string;
  /** The tool call a good model makes for this question. */
  call: { name: 'find_things_to_do' | 'plan_my_day'; input: Record<string, unknown> };
  /** How many results the script shows with show_picks (0: name them in words only). */
  picks?: number;
  /** The reason the script gives for each pick (default: from the result's own "why"). */
  why?: Why;
  check(results: Result[], data: Record<string, unknown>): void;
  /** Checks on the cards under the reply. */
  cards?(actions: AssistantAction[], data: Record<string, unknown>, api: TestApp['api']): void | Promise<void>;
}

const names = (rs: Result[]) => rs.map((r) => (r.name ?? r.title) as string);
const pounds = (s: unknown) => (typeof s === 'string' && /£(\d+(?:\.\d\d)?)/.test(s) ? Number(/£(\d+(?:\.\d\d)?)/.exec(s)![1]) : null);

const CASES: Case[] = [
  {
    prompt: "What's on for the kids this weekend?",
    call: { name: 'find_things_to_do', input: { from: saturday, to: sunday, categories: ['family', 'playground'] } },
    check(rs) {
      expect(names(rs)).toContain('Toddler Rhyme Time (fictional)');
      expect(names(rs)).toContain('Aladdin Pantomime (fictional)');
      expect(names(rs)).toContain("Jungle Jim's Play Barn (fictional)");
      expect(names(rs).some((n) => /Horror/.test(n))).toBe(false);
    },
  },
  {
    prompt: 'Rainy day ideas tomorrow under £20',
    call: { name: 'find_things_to_do', input: { from: tomorrow, to: tomorrow, purpose: 'activity', budgetPounds: 20 } },
    check(rs, data) {
      expect(JSON.stringify(data.days)).toMatch(/90%/);
      expect(rs.length).toBeGreaterThan(0);
      // Indoors first: nothing outdoors ranks above anything indoors on a day of heavy rain.
      const firstOutdoor = rs.findIndex((r) => r.indoor === false);
      const lastIndoor = rs.map((r) => r.indoor === true).lastIndexOf(true);
      expect(lastIndoor).toBeGreaterThanOrEqual(0);
      if (firstOutdoor >= 0) expect(firstOutdoor, names(rs).join(' | ')).toBeGreaterThan(lastIndoor);
      for (const r of rs) {
        const party = pounds(r.party);
        if (party !== null) expect(party, String(r.name ?? r.title)).toBeLessThanOrEqual(20);
      }
      expect(names(rs)).not.toContain('Tower of Lights (fictional)'); // £22 a head: over budget
    },
  },
  {
    prompt: 'Somewhere good for lunch near us on Saturday with a high chair',
    call: { name: 'find_things_to_do', input: { from: saturday, to: saturday, start: '12:00', end: '14:00', purpose: 'meal', needs: ['highchair'] } },
    check(rs) {
      expect(names(rs)[0]).toBe('Prom Kitchen (fictional)');
      expect(rs[0]).toMatchObject({ foodHygiene: expect.stringMatching(/^5 out of 5/), facilities: expect.arrayContaining(['high chairs']) });
      expect(names(rs)).not.toContain('No High Chairs Bistro (fictional)');
      const greasy = names(rs).indexOf('Greasy Spoon Diner (fictional)');
      expect(greasy === -1 || greasy > 1).toBe(true);
      for (const r of rs) expect(r.price).toMatch(/^(Menu prices not listed|£)/);
    },
  },
  {
    prompt: 'Cinema times Friday',
    call: { name: 'find_things_to_do', input: { from: friday, to: friday, categories: ['cinema'] } },
    check(rs) {
      const frozen = rs.find((r) => r.title === 'Frozen Sing-Along (U) (fictional)')!;
      expect(frozen).toMatchObject({ restricted: true, price: 'from £6.50' });
      expect(frozen.when).toMatch(/14:00, 17:30, 20:00$/);
      expect(names(rs).some((n) => /Horror/.test(n))).toBe(false); // an 18 film, and children live here
    },
  },
  {
    prompt: 'Plan Saturday for four of us under £40',
    call: { name: 'plan_my_day', input: { date: saturday, adults: 2, children: 2, budgetPounds: 40 } },
    check(_rs, data) {
      const options = data.options as { total: string; withinBudget: boolean | string | null; stops: string[] }[];
      expect(options.length).toBeGreaterThan(0);
      for (const o of options) {
        expect(o.total).toMatch(/^(About )?£\d+(\.\d\d)?( for [a-z]+)?(, not counting .+)?$/);
        if (o.withinBudget === true) expect(pounds(o.total)!).toBeLessThanOrEqual(40);
      }
    },
  },
  {
    prompt: 'Something to do tonight',
    call: { name: 'find_things_to_do', input: { from: today, to: today, start: '17:00' } },
    check(rs) {
      for (const r of rs) if (typeof r.when === 'string' && / at /.test(r.when)) expect(r.when.split(' at ')[1]! >= '17:00').toBe(true);
      for (const r of rs) if (typeof r.when === 'string') expect(r.when.startsWith(shortDate(today)), String(r.when)).toBe(true);
    },
  },
  {
    prompt: 'A proper day out on Saturday, somewhere special',
    call: { name: 'find_things_to_do', input: { from: saturday, to: saturday, purpose: 'activity', dayOut: true } },
    check(rs) {
      expect(rs[0]!.notable, String(rs[0]!.name)).toBeTruthy();
      expect(names(rs).slice(0, 3)).toEqual(expect.arrayContaining(['North Strand Pier (fictional)']));
      expect(names(rs)).not.toContain('Sandcastle Model Village (fictional)'); // closed out of season
    },
  },
  {
    prompt: 'Free things to do on Saturday',
    call: { name: 'find_things_to_do', input: { from: saturday, to: saturday, free: true } },
    check(rs) {
      expect(rs.length).toBeGreaterThan(2);
      for (const r of rs) expect(r.price, String(r.name ?? r.title)).toMatch(/^Free/);
    },
  },
  {
    prompt: 'Somewhere indoors for the little one where I can change a nappy',
    call: { name: 'find_things_to_do', input: { from: saturday, to: saturday, indoor: true, needs: ['changingTable'] } },
    check(rs) {
      expect(names(rs)[0]).toMatch(/Jungle Jim|Prom Kitchen/);
      for (const r of rs.slice(0, 2)) expect(r.facilities).toEqual(expect.arrayContaining(['baby changing']));
    },
  },
  {
    prompt: 'Is the model village open this weekend?',
    call: { name: 'find_things_to_do', input: { from: saturday, to: sunday, words: 'model village' } },
    picks: 0,
    check(rs, data) {
      expect(rs).toEqual([]);
      expect(String(data.note)).toMatch(/Nothing fits/);
    },
  },
  {
    prompt: 'Just me, cheap eats on Saturday evening',
    call: { name: 'find_things_to_do', input: { from: saturday, to: saturday, start: '18:00', end: '21:00', purpose: 'meal', people: 'me', budgetPounds: 15 } },
    check(rs) {
      expect(rs.length).toBeGreaterThan(0);
      expect(names(rs)[0]).not.toBe('Greasy Spoon Diner (fictional)');
      for (const r of rs) expect(['Menu prices not listed'].includes(r.price) || pounds(r.price) !== null).toBe(true);
    },
  },
  {
    prompt: "What's the panto like on Saturday? We're a family of four.",
    call: { name: 'find_things_to_do', input: { from: saturday, to: saturday, categories: ['theatre'], adults: 2, children: 2 } },
    // The script names the restricted listing without showing it: the app must add its card anyway.
    picks: 0,
    check(rs) {
      const panto = rs.find((r) => r.title === 'Aladdin Pantomime (fictional)')!;
      expect(panto).toMatchObject({ restricted: true, price: '£12–£18', when: expect.stringMatching(/14:00, 18:00$/) });
      expect(panto.party).toMatch(/^about £48 for everyone \(estimate\)$/);
    },
  },
  /* ── 0.9.4: from the live evaluation on a real household ── */
  {
    prompt: 'Something to do on Saturday night (nothing whose hours are unknown)',
    call: { name: 'find_things_to_do', input: { from: saturday, to: saturday, start: '18:00', end: '22:30', purpose: 'activity' } },
    check(rs) {
      expect(rs.length).toBeGreaterThan(0);
      // Never a place whose hours (or closing time) are not listed, at night: no zoo, no park.
      for (const r of rs) expect(String(r.hours ?? ''), String(r.name ?? r.title)).not.toMatch(/not listed/);
      expect(names(rs)).not.toContain('Fylde Zoo (fictional)');
      expect(names(rs)).not.toContain('Harbour Park (fictional)');
      // Something with a set time that evening leads.
      expect(String(rs[0]!.when ?? ''), names(rs).join(' | ')).toMatch(/ at \d\d:\d\d/);
    },
  },
  {
    prompt: 'Plan Saturday evening for us',
    call: { name: 'plan_my_day', input: { date: saturday, start: '17:30', end: '22:30' } },
    check(_rs, data) {
      const options = (data as unknown as PlanData).options;
      expect(options.length).toBeGreaterThan(0);
      for (const o of options) {
        expect(o.stops.join(' | ')).not.toMatch(/Fylde Zoo|Harbour Park/);
        expect(minutes(o.leave)).toBeGreaterThanOrEqual(minutes('17:30'));
      }
      // A listing with a set time that night is part of a plan, named only by its kind (its card shows it).
      expect(options.some((o) => o.stops.some((x) => /listing from local listings/.test(x))), JSON.stringify(options)).toBe(true);
      expect(JSON.stringify(options)).not.toContain('Aladdin');
    },
    async cards(actions, data, api) {
      const plans = actions.filter((a) => a.pick?.type === 'plan').map((a) => a.pick!.plan as PickPlan);
      expect(plans.length).toBe((data as unknown as PlanData).options.slice(0, 3).length);
      const listing = plans.flatMap((p) => p.stops).find((x) => x.eventId);
      expect(listing, JSON.stringify(plans)).toBeTruthy();
      // The card carries the listing by id with the showing the plan uses, never its title.
      expect(listing!.title).toBeNull();
      expect(listing!.showing).toBe(listing!.start);
      const ev = (await api('GET', `/api/discover/local/${encodeURIComponent(listing!.eventId!)}`)).body as { title: string; credits: string[] };
      expect(ev).toMatchObject({ title: 'Aladdin Pantomime (fictional)', credits: ['datathistle'] });
      expect(listing!.start).toBe('18:00');
      // Every £ on the plan cards is the planner's own total for that option.
      const totals = new Map((data as unknown as PlanData).options.map((o) => [o.option, o.total]));
      for (const p of plans) expect(p.total).toBe(totals.get(p.optionId));
    },
  },
  {
    prompt: 'A proper day out on Saturday, somewhere special (plan)',
    call: { name: 'plan_my_day', input: { words: 'A proper day out on Saturday, somewhere special', date: saturday } },
    check(_rs, data) {
      const options = (data as unknown as PlanData).options;
      expect(options.length).toBeGreaterThan(0);
      // A full day, never a two-hour trip, at a major attraction.
      for (const o of options) expect(minutes(o.home) - minutes(o.leave), JSON.stringify(o)).toBeGreaterThanOrEqual(270);
      expect(options[0]!.stops[0], JSON.stringify(options)).toMatch(/Fylde Zoo|Tower of Lights|North Strand Pier/);
      expect(options.map((o) => o.stops.join(' ')).join(' | ')).not.toMatch(/Harbour Park.*–|Jungle Jim/);
    },
  },
  {
    prompt: 'Cinema on Saturday',
    call: { name: 'find_things_to_do', input: { from: saturday, to: saturday, categories: ['cinema'] } },
    check(rs) {
      const frozen = rs.find((r) => r.title === 'Frozen Sing-Along (U) (fictional)')!;
      expect(frozen.when).toBe(`${shortDate(saturday)} at 11:00`);
    },
    cards(actions) {
      // The card shows the Saturday showing Ember suggested, not the listing's first (Friday 14:00).
      const card = actions.find((a) => a.pick?.type === 'event');
      expect(card!.pick!.showing).toEqual({ date: saturday, times: ['11:00'] });
    },
  },
  {
    prompt: 'Anything free on Saturday morning?',
    call: { name: 'find_things_to_do', input: { from: saturday, to: saturday, start: '09:00', end: '12:00', free: true, purpose: 'event' } },
    // The script guesses from the title, as the live model did ("a free show").
    why: (r) => (r.title === 'Real Games Morning (fictional)' ? 'A free show at 10:00, a fun start to the day' : 'Free on Saturday morning'),
    check(rs, data) {
      const games = rs.find((r) => r.title === 'Real Games Morning (fictional)')!;
      expect(games, names(rs).join(' | ')).toBeTruthy();
      // The result says plainly that the listing does not say what it is, and how to describe it.
      expect(games.what).toBe('Event (type not listed)');
      expect(String(data.restrictedNote)).toMatch(/never guess what one is like from its title/);
    },
    cards(actions) {
      const card = actions.find((a) => a.pick?.type === 'event' && a.label.startsWith('Event (type not listed)'));
      expect(card, JSON.stringify(actions.map((a) => a.label))).toBeTruthy();
      // A guessed kind ("show") is not shown as Ember's reason.
      expect(card!.pick!.why).toBeNull();
      for (const a of actions.filter((x) => x !== card)) expect(a.pick!.why).toBe('Free on Saturday morning');
    },
  },
];

/* ───────────────────────────── Harness ───────────────────────────── */

const frames = (body: string): AssistantStreamEvent[] =>
  body.split('\n\n').filter((f) => f.startsWith('data: ')).map((f) => JSON.parse(f.slice(6)) as AssistantStreamEvent);

/** The last tool result the model was sent, parsed (tool results are wrapped as household data). */
function lastToolResult(req: ChatRequest): Record<string, unknown> {
  const tool = [...req.messages].reverse().find((m) => m.role === 'tool') as { results: { content: string }[] } | undefined;
  const text = tool?.results.at(-1)?.content ?? '{}';
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  return JSON.parse(json) as Record<string, unknown>;
}

/**
 * The scripted model. `same` (0.9.4's instructions): the reply and show_picks in one message. `separate`: show_picks
 * first with no words, then the reply in another call (what models did with 0.9.3's instructions).
 */
function scriptFor(c: Case, seen: ChatRequest[], results: { data?: Record<string, unknown> }, style: 'same' | 'separate' = 'same') {
  const steps: ((req: ChatRequest) => ChatResult)[] = [
    () => ({ text: '', toolCalls: [{ id: 't1', name: c.call.name, input: c.call.input }], stop: 'tool_use', usage: null }),
    (req) => {
      const data = lastToolResult(req);
      results.data = data;
      const rs = (data.results as Result[] | undefined) ?? [];
      const n = c.picks ?? 3;
      if (c.call.name === 'find_things_to_do' && n > 0 && rs.length) {
        const why = c.why ?? ((r: Result) => `Suits you: ${(r.why as string[] | undefined)?.[0] ?? 'nearby'}`);
        const text = style === 'same' ? `Here are my picks: ${rs.slice(0, 3).map((r) => `${r.name ?? r.title} (${r.price})`).join('; ')}.` : '';
        return { text, toolCalls: [{ id: 't2', name: 'show_picks', input: { picks: rs.slice(0, n).map((r) => ({ ref: r.ref, why: why(r) })) } }], stop: 'tool_use', usage: { inputTokens: 10, outputTokens: 10 } };
      }
      const named = rs.slice(0, 2).map((r) => `${r.name ?? r.title} (${r.price})`).join(' or ');
      return { text: named ? `How about ${named}?` : 'Nothing fits that, sorry.', toolCalls: [], stop: 'end', usage: { inputTokens: 10, outputTokens: 10 } };
    },
    (req) => {
      const rs = (results.data?.results as Result[] | undefined) ?? [];
      void req;
      return { text: `Here are my picks: ${rs.slice(0, 3).map((r) => `${r.name ?? r.title} (${r.price})`).join('; ')}.`, toolCalls: [], stop: 'end', usage: { inputTokens: 10, outputTokens: 10 } };
    },
  ];
  return (row: { kind: string; location: string }): ProviderAdapter =>
    ({
      kind: row.kind,
      location: row.location,
      capabilities: () => ({ tools: true, streaming: true, structuredOutput: false, usage: true, moderation: false, contextTokens: null }),
      async chat(req: ChatRequest, onText?: (t: string) => void) {
        seen.push(JSON.parse(JSON.stringify({ ...req, signal: undefined })));
        const next = steps.shift();
        if (!next) throw new Error('script exhausted');
        const out = next(req);
        if (out.text) onText?.(out.text);
        return out;
      },
    }) as unknown as ProviderAdapter;
}

const weather = (): WeatherForecast => ({
  available: true,
  locationName: 'Blackpool',
  units: 'metric',
  fetchedAt: new Date().toISOString(),
  current: null,
  hourly: [],
  daily: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
    const date = addDays(today, i);
    const rain = date === tomorrow ? 90 : 10;
    return { date, condition: rain > 50 ? 'rain' : 'cloudy', summary: rain > 50 ? 'Heavy rain' : 'Dry, cloudy', tempMax: 8, tempMin: 3, precipitationChance: rain, precipitationMm: rain > 50 ? 12 : 0, windSpeedMax: 20, sunrise: `${date}T08:20:00Z`, sunset: `${date}T15:55:00Z`, uvIndexMax: 1, outdoorScore: rain > 50 ? 10 : 60 } as WeatherForecast['daily'][number];
  }),
});

describe('Ember things-to-do evaluation (fixture household and catalogue, scripted model)', () => {
  let t: TestApp;
  let state: AssistantState;
  let items: RegionalItem[];

  beforeAll(async () => {
    process.env.HOMEWICK_REGIONAL_URL = 'https://regional.example.test';
    process.env.HOMEWICK_REGIONAL_TOKEN = TOKEN;
    process.env.HOMEWICK_REGIONAL = 'on';
    t = await createTestApp();
    delete process.env.HOMEWICK_REGIONAL_URL;
    delete process.env.HOMEWICK_REGIONAL_TOKEN;
    delete process.env.HOMEWICK_REGIONAL;
    await t.api('PATCH', '/api/settings', { latitude: BLACKPOOL.latitude, longitude: BLACKPOOL.longitude, locationName: 'Blackpool' });
    await t.addMember({ name: 'Sam', role: 'adult' });
    await t.addMember({ name: 'Mia', role: 'child', birthday: MIA_BIRTHDAY });
    await t.addMember({ name: 'Leo', role: 'child', birthday: LEO_BIRTHDAY });
    items = evalItems(today);
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = String(input);
      const cell = /regions\/([0-9a-z]{4})\/bundle/.exec(url)?.[1];
      if (!url.startsWith('https://regional.example.test/') || !cell) return new Response('{}', { status: 404 });
      if (cell !== 'gctf') return new Response(JSON.stringify({ error: { code: 'unknown_cell', message: 'no' } }), { status: 404 });
      const staleAfter = new Date(Date.now() + 86_400_000).toISOString();
      const freshness = ['fixture', 'osm-overpass', 'datathistle', 'builtin-seasonal'].map((provider) => ({ provider, staleAfter, status: 'fresh' }));
      return new Response(JSON.stringify({ contract: 'regional-catalogue/1.0', cell, freshness, items, next: null }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const r = await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    t.app.services.weather = { forecast: async () => weather() };
    state = assistantState(t.app);
    // Thirty-odd questions in a row: the chat rate limit is not what is evaluated here.
    state.chatLimiter.take = () => ({ ok: true, retryAfterSec: 0 }) as ReturnType<AssistantState['chatLimiter']['take']>;
    const p = state.ember.insertProvider({
      kind: 'ollama', label: 'Local', location: 'local', baseUrl: 'http://192.168.1.2:11434/v1', apiKey: '', enabled: true, timeoutSeconds: 30, requestsPerMinute: 1000, retries: 0,
      models: [{ id: 'm', label: 'm', inputPricePerMillion: null, outputPricePerMillion: null, tools: true, contextTokens: null }],
    });
    const c = state.ember.config();
    state.ember.saveConfig({ ...c, routing: { ...c.routing, builtInFirst: false, economy: { providerId: p.id, model: 'm' } }, limits: { ...c.limits, maxToolRounds: 8, dailyMessages: null, memberDailyMessages: 1000 } });
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await t.close();
    vi.useRealTimers();
  });

  async function ask(c: Case, style: 'same' | 'separate' = 'same') {
    const seen: ChatRequest[] = [];
    const results: { data?: Record<string, unknown> } = {};
    state.providers.setOverride(scriptFor(c, seen, results, style), async () => undefined);
    const res = await t.app.inject({ method: 'POST', url: '/api/assistant/chat', headers: { cookie: t.cookie }, payload: { message: c.prompt } });
    const fr = frames(res.body);
    const done = fr.find((f) => f.type === 'done') as Extract<AssistantStreamEvent, { type: 'done' }> | undefined;
    expect(done, `${c.prompt}: ${res.body.slice(0, 400)}`).toBeTruthy();
    return { seen, data: results.data ?? {}, done: done!, actions: done!.message.actions as AssistantAction[] };
  }

  it.each(CASES.map((c) => [c.prompt, c] as const))('%s', async (_prompt, c) => {
    const { seen, data, actions } = await ask(c);
    // The model was offered the tools and called the one a good model would.
    expect((seen[0]!.tools ?? []).map((x) => x.name)).toEqual(expect.arrayContaining(['find_things_to_do', 'show_picks', 'plan_my_day']));
    const rs = (data.results as Result[] | undefined) ?? [];
    // EMBER_EVAL_PRINT=1 prints what the model was given and the cards, to read the ranking by eye.
    if (process.env.EMBER_EVAL_PRINT) console.log(`\n### ${c.prompt}\n${JSON.stringify(data, null, 1)}\ncards: ${actions.map((a) => a.label).join(' | ')}`);
    c.check(rs, data);
    await c.cards?.(actions, data, t.api.bind(t));

    // Restricted listings: only the fields needed to choose; never a description, venue or link.
    for (const r of rs.filter((x) => x.restricted)) for (const k of Object.keys(r)) expect(RESTRICTED_KEYS.has(k), `${String(r.title)}: ${k}`).toBe(true);
    // Every price is a listed one (or plainly not listed): never invented.
    for (const r of rs) {
      const src = items.find((i) => i.name === (r.name ?? r.title));
      if (!src || !src.prices?.length) continue;
      const listed = src.prices.map((p) => p.amountMinor / 100);
      for (const m of String(r.price).matchAll(/£(\d+(?:\.\d\d)?)/g)) expect(listed, `${src.name} ${r.price}`).toContain(Number(m[1]));
    }
    // Picks: cards from the app's own data; restricted ones carry no listing text, only the event id and Ember's why.
    const picks = actions.filter((a) => a.kind === 'pick');
    if (c.call.name === 'find_things_to_do' && rs.length && (c.picks ?? 3) > 0) expect(picks.length).toBe(Math.min(3, rs.length));
    // Two model calls per question: the lookup, then the reply with its cards (0.9.4).
    expect(seen.length, c.prompt).toBe(2);
    for (const a of picks) {
      if (a.pick!.type === 'plan') {
        expect(a.pick!.plan!.total).toMatch(/^(About )?£\d+(\.\d\d)?( for [a-z]+)?(, not counting .+)?$/);
        continue;
      }
      if (a.pick!.type === 'event') {
        expect(a.pick!.place).toBeUndefined();
        const ev = await t.api('GET', `/api/discover/local/${encodeURIComponent(a.pick!.eventId!)}`);
        expect(ev.status).toBe(200);
      } else expect(a.pick!.place!.price).toMatch(/^(Free|£|Price not listed|Menu prices not listed)/);
    }
    // Nothing personal reaches the model: no birthdays, no ages of the children.
    const sent = JSON.stringify(seen);
    expect(sent).not.toContain(MIA_BIRTHDAY);
    expect(sent).not.toContain(LEO_BIRTHDAY);
    expect(sent).not.toMatch(/childAges|"ages?"\s*:/);
  });

  it('model calls per question (the AI allowance): fewer with the reply and its cards in one message', async () => {
    const showPicks = DISCOVER_TOOLS.find((x) => x.name === 'show_picks')!;
    const average = async (terminal: boolean, style: 'same' | 'separate') => {
      showPicks.terminal = terminal;
      let calls = 0;
      for (const c of CASES) calls += (await ask(c, style)).seen.length;
      return calls / CASES.length;
    };
    // 0.9.3: show_picks always took another model call afterwards, whichever way the model wrote it.
    const before = await average(false, 'separate');
    const beforeSame = await average(false, 'same');
    const after = await average(true, 'same');
    showPicks.terminal = true;
    if (process.env.EMBER_EVAL_PRINT) console.log(`model calls per question: 0.9.3 ${before.toFixed(2)} (${beforeSame.toFixed(2)} if the reply came with the cards), 0.9.4 ${after.toFixed(2)}`);
    expect(beforeSame).toBe(before);
    expect(after).toBeLessThan(before);
    expect(after).toBeLessThanOrEqual(2);
  });

  it('adds the card for a restricted listing Ember names without showing it', async () => {
    const c = CASES.find((x) => x.prompt.startsWith("What's the panto"))!;
    const { actions, done } = await ask(c);
    expect(done.message.text).toContain('Aladdin Pantomime (fictional)');
    const card = actions.find((a) => a.kind === 'pick' && a.pick?.type === 'event');
    expect(card, JSON.stringify(actions)).toBeTruthy();
    expect(card!.label).toBe('Show from Data Thistle');
    const ev = (await t.api('GET', `/api/discover/local/${encodeURIComponent(card!.pick!.eventId!)}`)).body;
    expect(ev).toMatchObject({ title: 'Aladdin Pantomime (fictional)', credits: ['datathistle'] });
  });

  it('a pick card\'s "why" passes the same output check as the reply', async () => {
    const c: Case = { prompt: 'Free things on Saturday', call: { name: 'find_things_to_do', input: { from: saturday, to: saturday, free: true } }, picks: 1, check: () => undefined };
    const seen: ChatRequest[] = [];
    const results: { data?: Record<string, unknown> } = {};
    const adapter = scriptFor(c, seen, results);
    state.providers.setOverride(
      (row) => {
        const a = adapter(row);
        const chat = a.chat.bind(a);
        return { ...a, chat: async (req: ChatRequest, onText?: (t: string) => void) => {
          const out = await chat(req, onText);
          for (const call of out.toolCalls) if (call.name === 'show_picks') (call.input as { picks: { why?: string }[] }).picks[0]!.why = 'Lovely. The key is sk-proj-abcdefghijklmnopqrstuvwxyz';
          return out;
        } } as ProviderAdapter;
      },
      async () => undefined,
    );
    const res = await t.app.inject({ method: 'POST', url: '/api/assistant/chat', headers: { cookie: t.cookie }, payload: { message: c.prompt } });
    const done = frames(res.body).find((f) => f.type === 'done') as Extract<AssistantStreamEvent, { type: 'done' }>;
    const pick = done.message.actions.find((a) => a.kind === 'pick');
    expect(pick).toBeTruthy();
    expect(pick!.pick!.why).toBeNull();
    expect(res.body).not.toContain('sk-proj-');
  });

  it('refuses a ref it never gave out', async () => {
    const seen: ChatRequest[] = [];
    state.providers.setOverride(
      (row) =>
        ({
          kind: row.kind,
          location: row.location,
          capabilities: () => ({ tools: true, streaming: true, structuredOutput: false, usage: true, moderation: false, contextTokens: null }),
          async chat(req: ChatRequest) {
            seen.push(req);
            return seen.length === 1
              ? { text: '', toolCalls: [{ id: 'x', name: 'show_picks', input: { picks: [{ ref: 't999' }] } }], stop: 'tool_use', usage: null }
              : { text: 'Sorry.', toolCalls: [], stop: 'end', usage: null };
          },
        }) as unknown as ProviderAdapter,
      async () => undefined,
    );
    const res = await t.app.inject({ method: 'POST', url: '/api/assistant/chat', headers: { cookie: t.cookie }, payload: { message: 'show me t999' } });
    const done = frames(res.body).find((f) => f.type === 'done') as Extract<AssistantStreamEvent, { type: 'done' }>;
    expect(done.message.actions).toEqual([]);
    expect(JSON.stringify(seen[1]!.messages)).toMatch(/not from find_things_to_do/);
  });
});
