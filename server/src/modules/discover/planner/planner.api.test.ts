/**
 * Plan my day over HTTP, end to end: the £60 Saturday through the regional catalogue client (against a stand-in
 * that serves the contract's fixture, NOT the real Cloud service), saving, sharing, voting, confirming to the
 * calendar exactly once, feedback, learning controls, privacy and failure handling.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Plan, PlanConfirmPreview, PlanEditResult, TasteProfile } from '@homewick/shared';
import { addDays, localDate, weekday, zonedToUtc } from '../../../core/util.js';
import { createTestApp, type TestApp } from '../../../test/helpers.js';
import { createEventIngest } from '../events/ingest.js';
import { localEventsOf } from '../events/setup.js';
import { BLACKPOOL, fixtureBundle } from './fixtures.js';

const TOKEN = 'test-regional-token-0123456789abcdefghijklmnop';
let t: TestApp;
let calls: { url: string; headers: Record<string, string> }[] = [];
let regionalDown = false;
let uplinkBusy = false;
/** An answer used instead of the bundle, for one test at a time. */
let answer: (() => Response) | null = null;

const nextSaturday = () => {
  const today = localDate('Europe/London');
  const d = (6 - weekday(today) + 7) % 7 || 7;
  return addDays(today, d);
};

/** The contract fixture, moved to the coming Saturday so the test does not depend on today's date. */
function bundleFor(cell: string) {
  const b = fixtureBundle();
  const sat = nextSaturday();
  for (const f of b.freshness) f.staleAfter = new Date(Date.now() + 7 * 86_400_000).toISOString();
  for (const i of b.items) {
    if (i.type === 'event' && i.start) {
      i.start = `${sat}T13:00:00Z`;
      i.end = `${sat}T13:45:00Z`;
    }
  }
  return { ...b, cell };
}

function stubRegional() {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    if (url.startsWith('https://regional.example.test/')) {
      calls.push({ url, headers });
      if (answer) return answer();
      if (uplinkBusy) return new Response(JSON.stringify({ error: 'Uplink busy; retry shortly' }), { status: 503, headers: { 'retry-after': '1' } });
      if (regionalDown) return new Response(JSON.stringify({ error: { code: 'unavailable', message: 'down' } }), { status: 503 });
      const cell = /regions\/([0-9a-z]{4})\/bundle/.exec(url)![1]!;
      if (cell !== 'gctf') return new Response(JSON.stringify({ error: { code: 'unknown_cell', message: 'no' } }), { status: 404 });
      return new Response(JSON.stringify(bundleFor(cell)), { status: 200, headers: { etag: '"v1"', 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  });
}

beforeAll(async () => {
  process.env.HOMEWICK_REGIONAL_URL = 'https://regional.example.test';
  process.env.HOMEWICK_REGIONAL_TOKEN = TOKEN;
  process.env.HOMEWICK_REGIONAL = 'on';
  t = await createTestApp();
  delete process.env.HOMEWICK_REGIONAL_URL;
  delete process.env.HOMEWICK_REGIONAL_TOKEN;
  delete process.env.HOMEWICK_REGIONAL;
  await t.api('PATCH', '/api/settings', { latitude: BLACKPOOL.latitude, longitude: BLACKPOOL.longitude, locationName: 'Blackpool' });
  stubRegional();
  const r = await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
  expect(r.status).toBe(200);
  expect((t.app.db.prepare('SELECT COUNT(*) AS n FROM planner_places').get() as { n: number }).n).toBeGreaterThan(10);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await t.close();
});
afterEach(() => {
  regionalDown = false;
  uplinkBusy = false;
  answer = null;
});

const FLAGSHIP = 'Next Saturday, two of us, £60 all in, no more than 45 minutes each way. Something different, and we need to be home by five.';

describe('the regional catalogue client', () => {
  it('sends only a coarse cell, dates and kinds, with the contract header and the credential', () => {
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      const u = new URL(c.url);
      expect(u.pathname).toMatch(/^\/v1\/regions\/[0-9b-hjkmnp-z]{4}\/bundle$/);
      expect([...u.searchParams.keys()].sort()).toEqual(['from', 'kinds', 'limit', 'to']);
      expect(c.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(c.headers['homewick-contract']).toBe('regional-catalogue/1.1');
      expect(u.searchParams.get('limit')).toBe('500');
      expect(c.url).not.toMatch(/53\.82|-3\.04|Alex|member/i);
    }
  });

  it('waits only as long as a relay asks when it is briefly busy (Retry-After)', async () => {
    t.app.db.prepare('UPDATE planner_regional SET next_try_at = NULL').run();
    uplinkBusy = true;
    await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
    const row = t.app.db.prepare("SELECT next_try_at, last_error FROM planner_regional WHERE cell = 'gctf'").get() as { next_try_at: string; last_error: string };
    expect(row.last_error).toBe('unavailable');
    expect(Date.parse(row.next_try_at) - Date.now()).toBeLessThanOrEqual(61_000);
  });

  it('asks "has it changed?" only while what it holds stays valid until the next check', async () => {
    const asked = async (keptUntilHours: number | null) => {
      if (keptUntilHours !== null) t.app.db.prepare("UPDATE planner_regional SET expires_at = ? WHERE cell = 'gctf'").run(new Date(Date.now() + keptUntilHours * 3_600_000).toISOString());
      calls = [];
      await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
      return calls.find((c) => c.url.includes('/gctf/'))!.headers['if-none-match'];
    };
    await asked(null);
    // The sample listings may be kept for a day: with all of it to run, a "no change" answer is enough.
    expect(await asked(null)).toBe('"v1"');
    expect(await asked(3)).toBeUndefined();
    expect(await asked(12)).toBe('"v1"');
  });

  const state = () => t.app.db.prepare("SELECT next_try_at, last_error FROM planner_regional WHERE cell = 'gctf'").get() as { next_try_at: string; last_error: string };

  it('waits six hours at most, whatever a refusal asks for', async () => {
    for (const retryAfterSeconds of [1e9, 1e300]) {
      answer = () => new Response(JSON.stringify({ error: { code: 'rate_limited', retryAfterSeconds } }), { status: 429 });
      await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
      expect(state().last_error).toBe('rate_limited');
      expect(Date.parse(state().next_try_at) - Date.now()).toBeLessThanOrEqual(6 * 3_600_000);
    }
    answer = () => new Response(JSON.stringify({ error: { code: 'constructor' } }), { status: 500 });
    await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
    expect(state().last_error).toBe('unavailable');
  });

  it('stops reading an answer that is too long', async () => {
    for (const status of [200, 500]) {
      let most = 0;
      // 1 MB at a time, 40 MB in each answer, with no length given.
      answer = () => {
        let sent = 0;
        return new Response(new ReadableStream({ pull(c) { most = Math.max(most, ++sent); if (sent > 40) c.close(); else c.enqueue(new Uint8Array(1024 * 1024).fill(32)); } }), { status });
      };
      await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
      expect(state().last_error).toBe('unavailable');
      expect(most).toBeLessThan(10);
    }
  });

  it('keeps planning when one stored item cannot be read', async () => {
    const item = { ...fixtureBundle().items[0]!, id: 'test:odd', location: { lat: 53.82, lon: -3.04, accuracy: 'exact', town: 42 } };
    t.app.db.prepare("INSERT INTO planner_places (id, provider, cell, body, fetched_at, expires_at) VALUES ('r:gctf:test:odd', 'fixture', 'gctf', ?, ?, ?)").run(JSON.stringify(item), new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString());
    try {
      expect((await t.api('POST', '/api/discover/plans/preview', { text: FLAGSHIP })).status).toBe(200);
      expect((await t.api('POST', '/api/discover/things', { from: nextSaturday(), to: nextSaturday() })).status).toBe(200);
    } finally {
      t.app.db.prepare("DELETE FROM planner_places WHERE id = 'r:gctf:test:odd'").run();
    }
  });

  it('keeps planning on local data when the service is down', async () => {
    regionalDown = true;
    await t.api('POST', '/api/discover/catalogue/refresh', { force: true });
    expect(state().last_error).toMatch(/^unavailable/);
    const p = (await t.api('POST', '/api/discover/plans/preview', { text: FLAGSHIP })).body as Plan;
    expect(p.options.length).toBeGreaterThan(0); // the cached bundle is still within its permitted cache time
  });
});

describe('the £60 Saturday', () => {
  let plan: Plan;

  it('reads the request, shows its assumptions and offers up to three plans', async () => {
    const r = await t.api('POST', '/api/discover/plans/preview', { text: FLAGSHIP });
    expect(r.status).toBe(200);
    plan = r.body;
    expect(plan.request).toMatchObject({ date: nextSaturday(), budgetMinor: 6000, maxTravelMinutes: 45, novelty: 'new' });
    expect(plan.request.window.end).toBe('17:00');
    expect(plan.assumptions.find((a) => a.key === 'budget')).toMatchObject({ value: '£60 all in', source: 'you' });
    expect(plan.assumptions.find((a) => a.key === 'origin')!.value).toMatch(/Blackpool/);
    expect(plan.options.length).toBeGreaterThan(0);
    expect(plan.options.length).toBeLessThanOrEqual(3);
    for (const o of plan.options) {
      expect(o.reason).toMatch(/home by 5 pm/);
      expect(o.money.confirmedMinor + o.money.estimatedMinor).toBeLessThanOrEqual(6000);
      expect(o.returnAt <= '17:00').toBe(true);
    }
    expect(plan.sources.map((s) => s.id)).toContain('fixture');
  });

  it('plans from a sentence with values the form would not take, as if they had not been said', async () => {
    for (const text of ['on 1 january 2020, 2020-01-01', '31 april', '£99999 to spend, up to 50 hours each way', 'home by 8am', 'until 24']) {
      const r = await t.api('POST', '/api/discover/plans/preview', { text });
      expect(r.status, text).toBe(200);
      const p = r.body as Plan;
      expect(p.request.date >= localDate('Europe/London'), text).toBe(true);
      expect(p.request.budgetMinor, text).toBeNull();
      expect(p.request.maxTravelMinutes! <= 240, text).toBe(true);
    }
  });

  it('saves a private draft, shares it, and votes do not lose edits', async () => {
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP })).body as Plan;
    expect(saved.status).toBe('draft');
    const kate = await t.addMember({ name: 'Kate', role: 'adult' });
    // Kate cannot see a private draft.
    expect((await t.app.inject({ method: 'GET', url: `/api/discover/plans/${saved.id}`, headers: { cookie: kate.cookie } })).statusCode).toBe(404);
    const shared = (await t.api('POST', `/api/discover/plans/${saved.id}/share`, { version: saved.version, memberIds: [kate.member.id] })).body as Plan;
    expect(shared.status).toBe('shared');
    const option = shared.options[0]!;
    // Kate votes while the owner edits: both survive.
    const [vote, edit] = await Promise.all([
      t.app.inject({ method: 'POST', url: `/api/discover/plans/${saved.id}/vote`, headers: { cookie: kate.cookie }, payload: { optionId: option.id, vote: 'yes' } }),
      t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'lock', version: shared.version, optionId: option.id, stopId: option.stops[0]!.id }),
    ]);
    expect(vote.statusCode).toBe(200);
    expect(edit.status).toBe(200);
    const after = (await t.api('GET', `/api/discover/plans/${saved.id}`)).body as Plan;
    expect(after.options[0]!.stops[0]!.locked).toBe(true);
    expect(after.votes[option.id]).toMatchObject({ yes: 1, of: 2, mine: null });
    // A stale edit is refused rather than overwriting.
    expect((await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'unlock', version: shared.version, optionId: option.id, stopId: option.stops[0]!.id })).status).toBe(409);
    // Revoking sharing hides it again and drops the vote.
    await t.api('POST', `/api/discover/plans/${saved.id}/share`, { version: after.version, memberIds: [] });
    expect((await t.app.inject({ method: 'GET', url: `/api/discover/plans/${saved.id}`, headers: { cookie: kate.cookie } })).statusCode).toBe(404);
    expect(((await t.api('GET', `/api/discover/plans/${saved.id}`)).body as Plan).votes[option.id]!.yes).toBe(0);
  });

  it('swaps one thing, keeps undo, and explains when nothing else fits', async () => {
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP })).body as Plan;
    const option = saved.options.find((o) => o.stops.some((s) => s.kind === 'meal')) ?? saved.options[0]!;
    const r = (await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'swap-lunch', version: saved.version, optionId: option.id })).body as PlanEditResult;
    expect(r.message.length).toBeGreaterThan(5);
    if (r.changed) {
      expect(r.plan.canUndo).toBe(true);
      const undone = (await t.api('POST', `/api/discover/plans/${saved.id}/undo`, { version: r.plan.version })).body as Plan;
      expect(undone.options).toEqual(saved.options);
    } else expect(r.plan.version).toBe(saved.version);
  });

  it('confirms to the calendar exactly once, however many retries', async () => {
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP })).body as Plan;
    const option = saved.options[0]!;
    const preview = (await t.api('POST', `/api/discover/plans/${saved.id}/confirm/preview`, { version: saved.version, optionId: option.id })).body as PlanConfirmPreview;
    expect(preview.entry.title).toBe(option.title);
    expect(preview.entry.description).toMatch(/Planned with Homewick \(ref /);
    const body = { version: saved.version, optionId: option.id, confirmKey: preview.confirmKey, acceptWarnings: true };
    const [a, b] = await Promise.all([t.api('POST', `/api/discover/plans/${saved.id}/confirm`, body), t.api('POST', `/api/discover/plans/${saved.id}/confirm`, body)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const third = await t.api('POST', `/api/discover/plans/${saved.id}/confirm`, body);
    expect(third.status).toBe(200);
    const confirmed = a.body as Plan;
    expect(confirmed.status).toBe('confirmed');
    const date = saved.request.date;
    const events = (await t.api('GET', `/api/events?from=${date}&to=${addDays(date, 1)}`)).body as { id: string; title: string; description: string }[];
    const ours = events.filter((e) => e.description.includes(preview.confirmKey.slice(0, 8)));
    expect(ours).toHaveLength(1);
    // Leave the calendar as it was: later tests plan the same Saturday and would plan round this entry.
    expect((await t.api('DELETE', `/api/events/${ours[0]!.id}`)).status).toBe(200);
  });

  it('keeps the last confirmed plan when the calendar write fails', async () => {
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP })).body as Plan;
    const option = saved.options[0]!;
    const preview = (await t.api('POST', `/api/discover/plans/${saved.id}/confirm/preview`, { version: saved.version, optionId: option.id })).body as PlanConfirmPreview;
    const real = t.app.services.calendar;
    t.app.services.calendar = undefined;
    const r = await t.api('POST', `/api/discover/plans/${saved.id}/confirm`, { version: saved.version, optionId: option.id, confirmKey: preview.confirmKey, acceptWarnings: true });
    t.app.services.calendar = real;
    expect(r.status).toBe(503);
    expect(((await t.api('GET', `/api/discover/plans/${saved.id}`)).body as Plan).status).toBe('draft');
  });
});

describe('who sees what', () => {
  it('gives a wall display nothing personal', async () => {
    const display = (await t.pairDisplay('Kitchen')).cookie;
    for (const url of ['/api/discover/plans', '/api/discover/taste', '/api/discover/proactive', '/api/discover/challenges']) {
      expect((await t.app.inject({ method: 'GET', url, headers: { cookie: display } })).statusCode).toBe(403);
    }
  });

  it('lets a child plan and vote but not confirm, and keeps grown-up modes from children', async () => {
    const child = await t.addMember({ name: 'Maya', role: 'child', birthday: '2016-05-01' });
    const ask = (payload: unknown, url = '/api/discover/plans') => t.app.inject({ method: 'POST', url, headers: { cookie: child.cookie }, payload: payload as object });
    expect((await ask({ request: { modes: ['date-night'] } })).statusCode).toBe(403);
    const p = (await ask({ text: 'next saturday afternoon' })).json() as Plan;
    if (p.options[0]) expect((await ask({ version: p.version, optionId: p.options[0].id }, `/api/discover/plans/${p.id}/confirm/preview`)).statusCode).toBe(403);
    const modes = (await t.app.inject({ method: 'GET', url: '/api/discover/planner', headers: { cookie: child.cookie } })).json().modes as { mode: string }[];
    expect(modes.map((m) => m.mode)).not.toContain('date-night');
  });
});

describe('plans for other people and hidden parts of a plan', () => {
  it('only plans with the person asking in the party, so nobody reads another member’s profile through the ideas', async () => {
    const pat = await t.addMember({ name: 'Pat', role: 'adult' });
    const child = await t.addMember({ name: 'Ned', role: 'child', birthday: '2016-05-01' });
    await t.app.inject({ method: 'PUT', url: '/api/discover/taste', headers: { cookie: pat.cookie }, payload: { interests: ['heritage', 'trams'] } });
    const ask = (cookie: string, memberIds: string[], url = '/api/discover/plans/preview') =>
      t.app.inject({ method: 'POST', url, headers: { cookie }, payload: { request: { date: nextSaturday(), window: { start: '10:00', end: '17:00' }, memberIds } } });
    expect((await ask(child.cookie, [pat.member.id])).statusCode).toBe(403);
    expect((await ask(child.cookie, [pat.member.id], '/api/discover/plans')).statusCode).toBe(403);
    expect((await ask(child.cookie, [child.member.id])).statusCode).toBe(200);
    // Together they plan fine, and the child's plan never says Pat enjoys anything.
    const together = (await ask(child.cookie, [child.member.id, pat.member.id])).json() as Plan;
    for (const o of together.options) expect(o.reason).not.toMatch(/heritage|tram/i);
  });

  it('keeps a plan from a child once it has become grown-ups only', async () => {
    const child = await t.addMember({ name: 'Rae', role: 'child', birthday: '2016-05-01' });
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP })).body as Plan;
    const shared = (await t.api('POST', `/api/discover/plans/${saved.id}/share`, { version: saved.version, memberIds: [child.member.id] })).body as Plan;
    expect((await t.app.inject({ method: 'GET', url: `/api/discover/plans/${saved.id}`, headers: { cookie: child.cookie } })).statusCode).toBe(200);
    const edited = await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'request', version: shared.version, request: { modes: ['date-night'] } });
    expect(edited.status).toBe(200);
    expect((edited.body as PlanEditResult).plan.sharedWith).not.toContain(child.member.id);
    expect((await t.app.inject({ method: 'GET', url: `/api/discover/plans/${saved.id}`, headers: { cookie: child.cookie } })).statusCode).toBe(404);
    // Even if the share list still held the child, they would not see it.
    t.app.db.prepare('UPDATE planner_plans SET shared_with = ? WHERE id = ?').run(JSON.stringify([child.member.id]), saved.id);
    expect((await t.app.inject({ method: 'GET', url: `/api/discover/plans/${saved.id}`, headers: { cookie: child.cookie } })).statusCode).toBe(404);
    const listed = (await t.app.inject({ method: 'GET', url: '/api/discover/plans', headers: { cookie: child.cookie } })).json() as { id: string }[];
    expect(listed.map((x) => x.id)).not.toContain(saved.id);
  });

  it('hides a mystery stop in the last confirmed copy too', async () => {
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP, request: { modes: ['mystery-day-out'] } })).body as Plan;
    // Tie-breaks follow a seed that includes the (random) member ids, so the first option is sometimes a single stop with
    // nothing to hide. Confirm whichever option has a hidden stop.
    const at = saved.options.findIndex((o) => o.stops.some((s) => s.hidden));
    expect(at, 'the plan has a hidden stop').toBeGreaterThanOrEqual(0);
    t.app.db.prepare("UPDATE planner_plans SET status = 'confirmed', confirmed_option = json_extract(body, ?) WHERE id = ?").run(`$.options[${at}]`, saved.id);
    const raw = t.app.db.prepare('SELECT confirmed_option FROM planner_plans WHERE id = ?').get(saved.id) as { confirmed_option: string };
    const realTitle = (JSON.parse(raw.confirmed_option) as { stops: { hidden: boolean; title: string }[] }).stops.find((s) => s.hidden)!.title;
    const got = (await t.api('GET', `/api/discover/plans/${saved.id}`)).body as Plan;
    expect(JSON.stringify(got.lastConfirmed)).not.toContain(realTitle);
    expect(JSON.stringify(got.options)).not.toContain(realTitle);
    expect(got.lastConfirmed!.stops.find((s) => s.hidden)!.title).toBe('Mystery stop');
  });

  it('keeps the surprise out of the plan’s title, the list and the answers to changes', async () => {
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP, request: { modes: ['mystery-day-out'] } })).body as Plan;
    const option = saved.options.find((o) => o.stops.some((s) => s.hidden))!;
    const stored = JSON.parse((t.app.db.prepare('SELECT body FROM planner_plans WHERE id = ?').get(saved.id) as { body: string }).body) as { options: { id: string; stops: { id: string; hidden: boolean; kind: string; title: string }[] }[] };
    const secret = stored.options.find((o) => o.id === option.id)!.stops.find((s) => s.hidden && s.kind !== 'home')!;
    const chose = (await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'choose', version: saved.version, optionId: option.id })).body as PlanEditResult;
    expect(chose.plan.title).toContain('Mystery day out');
    expect(chose.message).not.toContain(secret.title);
    const locked = (await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'lock', version: chose.plan.version, optionId: option.id, stopId: secret.id })).body as PlanEditResult;
    expect(locked.message).toBe('the mystery stop is kept whatever else changes.');
    const listed = (await t.api('GET', '/api/discover/plans')).body as { id: string; title: string }[];
    expect(listed.find((p) => p.id === saved.id)!.title).toContain('Mystery day out');
    // A grown-up reveals it, and the title is the real one again.
    const shown = (await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'reveal', version: locked.plan.version })).body as PlanEditResult;
    expect(shown.plan.title).not.toContain('Mystery');
  });
});

describe('a mystery plan that is changed and confirmed before anyone reveals it', () => {
  type Stops = { id: string; hidden: boolean; kind: string; title: string }[];
  const storedStops = (planId: string, optionId: string): Stops =>
    (JSON.parse((t.app.db.prepare('SELECT body FROM planner_plans WHERE id = ?').get(planId) as { body: string }).body) as { options: { id: string; stops: Stops }[] }).options.find((o) => o.id === optionId)!.stops;
  const edit = async (id: string, payload: object) => (await t.api('POST', `/api/discover/plans/${id}/edit`, payload)).body as PlanEditResult;
  /** Surprises are the stops after the first: their names, from what the household server holds. */
  const surprises = (stops: Stops) => stops.filter((s) => s.hidden && s.kind !== 'home').map((s) => s.title);
  const expectSecret = (value: unknown, names: string[]) => {
    for (const name of names) expect(JSON.stringify(value), name).not.toContain(name);
  };

  async function mystery(request: object = { modes: ['mystery-day-out'] }) {
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP, request })).body as Plan;
    const option = saved.options.find((o) => o.stops.filter((s) => s.kind !== 'home').length > 1)!;
    expect(option, 'an option with more than one stop').toBeTruthy();
    return { saved, option, names: surprises(storedStops(saved.id, option.id)) };
  }

  /** Make a change that rebuilds the day from its stops. */
  async function change(plan: Plan, optionId: string): Promise<PlanEditResult> {
    for (const kind of ['less-walking', 'cheaper', 'bring-the-dog', 'rain']) {
      const r = await edit(plan.id, { kind, version: plan.version, optionId });
      if (r.changed) return r;
    }
    throw new Error('no change could be made to the plan');
  }

  const eventWith = async (date: string, ref: string) =>
    ((await t.api('GET', `/api/events?from=${date}&to=${addDays(date, 1)}`)).body as { id: string; title: string; description: string; location: string }[]).find((e) => e.description.includes(ref))!;

  async function confirm(planId: string, version: number, optionId: string) {
    const preview = (await t.api('POST', `/api/discover/plans/${planId}/confirm/preview`, { version, optionId })).body as PlanConfirmPreview;
    const confirmed = await t.api('POST', `/api/discover/plans/${planId}/confirm`, { version, optionId, confirmKey: preview.confirmKey, acceptWarnings: true });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    return { preview, confirmed: confirmed.body as Plan, event: await eventWith((confirmed.body as Plan).request.date, preview.confirmKey.slice(0, 8)) };
  }

  it('keeps the surprise after a change, a new request and a confirm', async () => {
    const child = await t.addMember({ name: 'Cleo', role: 'child', birthday: '2016-05-01' });
    const { saved, option, names } = await mystery();
    const shared = (await t.api('POST', `/api/discover/plans/${saved.id}/share`, { version: saved.version, memberIds: [child.member.id] })).body as Plan;
    const asChild = async () => (await t.app.inject({ method: 'GET', url: `/api/discover/plans/${saved.id}`, headers: { cookie: child.cookie } })).json() as Plan;
    const view = (p: Plan) => ({ title: p.title, option: p.options.find((o) => o.id === option.id) ?? null, lastConfirmed: p.lastConfirmed });

    const changed = await change(shared, option.id);
    expect(storedStops(saved.id, option.id).slice(1).filter((s) => s.kind !== 'home').every((s) => s.hidden)).toBe(true);
    const all = [...names, ...surprises(storedStops(saved.id, option.id))];
    expectSecret([changed.message, view(changed.plan)], all);
    expect(changed.plan.title).toContain('Mystery day out');

    const { preview, confirmed, event } = await confirm(saved.id, changed.plan.version, option.id);
    expect(preview.entry.title).toBe('Plans');
    expect(event).toMatchObject({ title: 'Plans', location: '' });
    expectSecret([preview, event, view(confirmed), view(await asChild())], all);
    expect(confirmed.lastConfirmed!.stops.some((s) => s.hidden)).toBe(true);
    expect((await asChild()).title).toContain('Mystery day out');
    const listed = (await t.app.inject({ method: 'GET', url: '/api/discover/plans', headers: { cookie: child.cookie } })).json() as { id: string; title: string }[];
    expect(listed.find((p) => p.id === saved.id)!.title).toContain('Mystery day out');

    // A child asking for something else does not take the mystery off, or reveal it.
    const asked = (await t.app.inject({ method: 'POST', url: `/api/discover/plans/${saved.id}/edit`, headers: { cookie: child.cookie }, payload: { kind: 'request', version: confirmed.version, request: { modes: [], memberIds: confirmed.request.memberIds.concat(child.member.id) } } })).json() as PlanEditResult;
    expect(asked.plan.request.modes).toContain('mystery-day-out');
    for (const o of asked.plan.options) for (const s of o.stops.slice(1)) if (s.kind !== 'home') expect(s.title).toBe('Mystery stop');
    // Leave the Saturday free for the tests that follow.
    await t.api('DELETE', `/api/events/${event.id}`);
  });

  it('can still be revealed by a grown-up once it is done or cancelled', async () => {
    const child = await t.addMember({ name: 'Arlo', role: 'child', birthday: '2016-05-01' });
    for (const [outcome, status] of [['went', 'done'], ['cancelled', 'cancelled']] as const) {
      const { saved, option, names } = await mystery();
      const at = saved.options.findIndex((o) => o.id === option.id);
      const today = localDate('Europe/London');
      t.app.db.prepare("UPDATE planner_plans SET status = 'confirmed', plan_date = ?, request = json_set(request, '$.date', ?), body = json_set(body, '$.chosenOptionId', ?), confirmed_option = json_extract(body, ?), confirmed_version = version, shared_with = ? WHERE id = ?")
        .run(today, today, option.id, `$.options[${at}]`, JSON.stringify([child.member.id]), saved.id);
      const finished = (await t.api('POST', `/api/discover/plans/${saved.id}/feedback`, { outcome })).body as Plan;
      expect(finished.status).toBe(status);
      expectSecret(finished.options, names);
      const reveal = (cookie: string) => t.app.inject({ method: 'POST', url: `/api/discover/plans/${saved.id}/edit`, headers: { cookie }, payload: { kind: 'reveal', version: finished.version } });
      expect((await reveal(child.cookie)).statusCode).toBe(403);
      const res = await reveal(t.cookie);
      expect(res.statusCode, res.body).toBe(200);
      const shown = (res.json() as PlanEditResult).plan;
      expect(shown.status).toBe(status);
      expect(shown.title).not.toContain('Mystery');
      expect(shown.calendar.outOfDate).toBe(false);
      for (const name of names) expect(JSON.stringify(shown.options)).toContain(name);
      // Nothing else about a finished plan changes.
      expect((await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'choose', version: shown.version, optionId: option.id })).status).toBe(409);
    }
  });

  it('keeps a stop secret once it has moved to the front', async () => {
    const { saved, option } = await mystery();
    const front = option.stops.find((s) => s.kind !== 'home')!;
    const name = storedStops(saved.id, option.id).find((s) => s.id === front.id)!.title;
    // As after the stop that used to lead the day has been taken out: a surprise now comes first.
    const at = saved.options.findIndex((o) => o.id === option.id);
    const index = option.stops.findIndex((s) => s.id === front.id);
    t.app.db.prepare("UPDATE planner_plans SET body = json_set(body, ?, json('true')) WHERE id = ?").run(`$.options[${at}].stops[${index}].hidden`, saved.id);
    const changed = await change(saved, option.id);
    expect(storedStops(saved.id, option.id).find((s) => s.id === front.id)?.hidden).toBe(true);
    expectSecret([changed.message, changed.plan.options.find((o) => o.id === option.id)], [name]);
  });

  it('does not show the stored title when the chosen option has no surprise left in it', async () => {
    const { saved } = await mystery();
    const body = JSON.parse((t.app.db.prepare('SELECT body FROM planner_plans WHERE id = ?').get(saved.id) as { body: string }).body) as { options: { stops: unknown[] }[] };
    for (const o of body.options) o.stops = o.stops.slice(0, 1);
    t.app.db.prepare("UPDATE planner_plans SET body = ?, title = 'Saturday: The Secret Place' WHERE id = ?").run(JSON.stringify(body), saved.id);
    const got = (await t.api('GET', `/api/discover/plans/${saved.id}`)).body as Plan;
    expect(got.title).toContain('Mystery day out');
    expect(((await t.api('GET', '/api/discover/plans')).body as { id: string; title: string }[]).find((p) => p.id === saved.id)!.title).toContain('Mystery day out');
  });

  it('treats a plan made into a mystery as private, and only a grown-up can undo that', async () => {
    const child = await t.addMember({ name: 'Bea', role: 'child', birthday: '2016-05-01' });
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP })).body as Plan;
    const shared = (await t.api('POST', `/api/discover/plans/${saved.id}/share`, { version: saved.version, memberIds: [child.member.id] })).body as Plan;
    const r = await edit(saved.id, { kind: 'request', version: shared.version, request: { modes: ['mystery-day-out'] } });
    const option = r.plan.options[0]!;
    const names = surprises(storedStops(saved.id, option.id));
    expectSecret([r.plan.title, r.plan.options[0]], names);
    expect((t.app.db.prepare('SELECT private FROM planner_plans WHERE id = ?').get(saved.id) as { private: number }).private).toBe(1);

    const { preview, event } = await confirm(saved.id, r.plan.version, option.id);
    expect(preview.entry).toMatchObject({ title: 'Plans', location: '' });
    expect(preview.entry.description).toMatch(/^Planned with Homewick \(ref /);
    expect(event.title).toBe('Plans');
    await t.api('DELETE', `/api/events/${event.id}`);

    // Back past the confirm, then past the change that made it a mystery: the second step is for grown-ups.
    const now = (await t.api('GET', `/api/discover/plans/${saved.id}`)).body as Plan;
    const once = (await t.api('POST', `/api/discover/plans/${saved.id}/undo`, { version: now.version })).body as Plan;
    const undo = () => t.app.inject({ method: 'POST', url: `/api/discover/plans/${saved.id}/undo`, headers: { cookie: child.cookie }, payload: { version: once.version } });
    expect(once.request.modes).toContain('mystery-day-out');
    expect((await undo()).statusCode).toBe(403);
    expect((await t.api('POST', `/api/discover/plans/${saved.id}/undo`, { version: once.version })).status).toBe(200);
  });
});

describe('after the outing', () => {
  it('does not count a cancelled outing as a dislike, and learns why a plan missed', async () => {
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP })).body as Plan;
    // Feedback is only for plans that were on the calendar and whose day has come.
    expect((await t.api('POST', `/api/discover/plans/${saved.id}/feedback`, { outcome: 'went' })).status).toBe(409);
    t.app.db.prepare("UPDATE planner_plans SET status = 'confirmed', plan_date = ?, confirmed_option = body WHERE id = ?").run(localDate('Europe/London'), saved.id);
    t.app.db.prepare('UPDATE planner_plans SET request = json_set(request, \'$.date\', ?), confirmed_option = json_extract(body, \'$.options[0]\') WHERE id = ?').run(localDate('Europe/London'), saved.id);
    const before = (await t.api('GET', '/api/discover/taste')).body as TasteProfile;
    await t.api('POST', `/api/discover/plans/${saved.id}/feedback`, { outcome: 'cancelled' });
    const afterCancel = (await t.api('GET', '/api/discover/taste')).body as TasteProfile;
    expect(afterCancel.inferred).toEqual(before.inferred);
    await t.api('POST', `/api/discover/plans/${saved.id}/feedback`, { outcome: 'went', verdict: 'not-for-us', reasons: ['too-expensive'] });
    const priced = (await t.api('GET', '/api/discover/taste')).body as TasteProfile;
    // Too expensive changes price fit, not the topic: no topic became negative or disappeared because of it.
    for (const topic of before.inferred) expect(priced.inferred.find((x) => x.topic === topic.topic)).toBeTruthy();
  });
});

describe('what Ember knows about me', () => {
  it('learning off records nothing; clearing stops the same history coming back', async () => {
    await t.api('PUT', '/api/discover/taste', { explicit: { interests: ['wildlife'] }, onboarded: true });
    let p = (await t.api('GET', '/api/discover/taste')).body as TasteProfile;
    expect(p.explicit.interests).toEqual(['wildlife']);
    // An old calendar entry teaches a topic…
    const past = addDays(localDate('Europe/London'), -10);
    await t.api('POST', '/api/events', { title: 'Museum trip', allDay: true, start: past, end: past });
    p = (await t.api('GET', '/api/discover/taste')).body as TasteProfile;
    const learnedMuseum = p.inferred.some((x) => x.from.includes('calendar'));
    // …and after clearing, that same entry cannot rebuild it.
    await t.api('POST', '/api/discover/taste/action', { action: 'reset' });
    p = (await t.api('GET', '/api/discover/taste')).body as TasteProfile;
    expect(p.resetAt).not.toBeNull();
    expect(p.inferred.filter((x) => x.from.includes('calendar'))).toEqual([]);
    expect(p.explicit.interests).toEqual(['wildlife']); // explicit choices stay
    void learnedMuseum;
    await t.api('POST', '/api/discover/taste/action', { action: 'learning-off' });
    await t.api('POST', '/api/discover/taste/saved', { categories: ['museum'] });
    p = (await t.api('GET', '/api/discover/taste')).body as TasteProfile;
    expect(p.learning).toBe(false);
    expect(p.inferred).toEqual([]);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM planner_signals WHERE member_id = ?').get(t.admin.id)).toEqual({ n: 0 });
    await t.api('POST', '/api/discover/taste/action', { action: 'learning-on' });
  });

  it('refuses membership numbers', async () => {
    expect((await t.api('PUT', '/api/discover/taste', { explicit: { memberships: ['National Trust 12345678'] } })).status).toBe(400);
    expect((await t.api('PUT', '/api/discover/taste', { explicit: { memberships: ['National Trust'] } })).status).toBe(200);
  });
});

describe('challenges', () => {
  it('counts only confirmed outings and manual ticks, with dismiss and undo', async () => {
    const c = (await t.api('POST', '/api/discover/challenges', { template: 'ten-free-outings' })).body;
    expect(c).toMatchObject({ target: 10, progress: 0, scope: 'household' });
    const ticked = (await t.api('POST', `/api/discover/challenges/${c.id}/entries`, { title: 'Beach walk' })).body;
    expect(ticked.progress).toBe(1);
    expect((await t.api('POST', `/api/discover/challenges/${c.id}/entries`, { title: 'No such day', date: '2025-11-31' })).status).toBe(400);
    const hidden = (await t.api('PATCH', `/api/discover/challenges/${c.id}`, { dismissed: true })).body;
    expect(hidden.dismissed).toBe(true);
    expect((await t.api('PATCH', `/api/discover/challenges/${c.id}`, { dismissed: false })).body.dismissed).toBe(false);
  });
});

describe('when someone leaves', () => {
  it('removes their plans, votes, signals and profile', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    await t.app.inject({ method: 'POST', url: '/api/discover/plans', headers: { cookie: sam.cookie }, payload: { text: FLAGSHIP } });
    await t.app.inject({ method: 'PUT', url: '/api/discover/taste', headers: { cookie: sam.cookie }, payload: { explicit: { interests: ['art'] } } });
    t.app.db.prepare('DELETE FROM members WHERE id = ?').run(sam.member.id);
    for (const table of ['planner_plans', 'planner_taste', 'planner_signals', 'planner_votes']) {
      const col = table === 'planner_plans' ? 'owner_id' : 'member_id';
      expect(t.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`).get(sam.member.id)).toEqual({ n: 0 });
    }
  });
});

describe('where from', () => {
  it('refuses a trip base the person cannot see, and plans fairly for two areas', async () => {
    const bad = await t.api('POST', '/api/discover/plans/preview', { text: FLAGSHIP, request: { origin: { kind: 'trip', label: 'Somewhere', latitude: 53.8, longitude: -3.0, tripId: 'nosuchtrip' } } });
    expect(bad.status).toBe(400);
    const lytham = { kind: 'area' as const, label: 'Lytham', latitude: 53.74, longitude: -2.96, tripId: null };
    const p = (await t.api('POST', '/api/discover/plans/preview', { text: FLAGSHIP, request: { meetArea: lytham, modes: ['meet-halfway'] } })).body as Plan;
    expect(p.request.meetArea).toMatchObject({ label: 'Lytham' });
    for (const o of p.options) expect(o.stops[0]!.travelFromPrevious!.minutes).toBeLessThanOrEqual(45);
  });
});

describe('ten free outings', () => {
  it('counts a day with no entry fees even when lunch and parking cost something', async () => {
    const today = localDate('Europe/London');
    const c = (await t.api('POST', '/api/discover/challenges', { template: 'ten-free-outings', startDate: addDays(today, -30) })).body as { id: string };
    const p = (await t.api('POST', '/api/discover/plans', { text: 'Next Sunday, two of us, somewhere with no entry fees, with lunch', request: { modes: ['free-days-out'] } })).body as Plan;
    expect(p.options.length).toBeGreaterThan(0);
    const o = p.options[0]!;
    expect(o.stops.filter((s) => s.kind === 'activity').every((s) => o.money.lines.filter((l) => l.stopId === s.id && !l.label.startsWith('Parking at ')).every((l) => l.amountMinor === 0))).toBe(true);
    const past = addDays(today, -3);
    t.app.db.prepare("UPDATE planner_plans SET status = 'confirmed', plan_date = ?, request = json_set(request, '$.date', ?), confirmed_option = json_extract(body, '$.options[0]') WHERE id = ?").run(past, past, p.id);
    await t.api('POST', `/api/discover/plans/${p.id}/feedback`, { outcome: 'went' });
    const after = ((await t.api('GET', '/api/discover/challenges')).body as { id: string; progress: number }[]).find((x) => x.id === c.id)!;
    expect(after.progress).toBe(1);
  });
});

describe('challenges and private outings', () => {
  type Ch = { id: string; progress: number; entries: { title: string; date: string }[]; canManage?: boolean };
  const as = (cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => t.app.inject({ method, url, headers: { cookie }, payload: payload as never });
  const mine = async (cookie: string, id: string) => { const r = await as(cookie, 'GET', '/api/discover/challenges'); if (r.statusCode !== 200) throw new Error(r.body); return (r.json() as Ch[]).find((c) => c.id === id); };

  async function confirmedPlan(owner: string, opts: { sharedWith: string[]; private: boolean; modes?: string[] }) {
    const p = (await as(owner, 'POST', '/api/discover/plans', { text: 'Next Sunday, two of us, somewhere with no entry fees, with lunch', request: { modes: opts.modes ?? ['free-days-out'] } })).json() as Plan;
    const past = addDays(localDate('Europe/London'), -2);
    t.app.db.prepare("UPDATE planner_plans SET status = 'confirmed', plan_date = ?, private = ?, shared_with = ?, request = json_set(request, '$.date', ?), confirmed_option = json_extract(body, '$.options[0]') WHERE id = ?").run(past, opts.private ? 1 : 0, JSON.stringify(opts.sharedWith), past, p.id);
    return { id: p.id, title: p.options[0]!.title };
  }
  const feedback = (cookie: string, id: string, outcome: 'went' | 'didnt-go') => as(cookie, 'POST', `/api/discover/plans/${id}/feedback`, { outcome });

  it('keeps a private outing out of a household challenge, whoever is looking, and still counts it', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    const display = await t.pairDisplay('Privacy hall');
    const c = (await t.api('POST', '/api/discover/challenges', { template: 'custom', scope: 'household', title: 'Family goals', startDate: addDays(localDate('Europe/London'), -30) })).body as Ch;
    const plan = await confirmedPlan(sam.cookie, { sharedWith: [], private: true });
    expect((await feedback(sam.cookie, plan.id, 'went')).statusCode).toBe(200);
    for (const cookie of [sam.cookie, kit.cookie]) {
      const seen = (await mine(cookie, c.id))!;
      expect(seen.progress).toBe(1);
      expect(seen.entries[0]!.title).toBe('An outing');
      expect(JSON.stringify(seen)).not.toContain(plan.title);
    }
    expect((await as(kit.cookie, 'GET', `/api/discover/plans/${plan.id}`)).statusCode).toBe(404);
    expect((await as(display.cookie, 'GET', '/api/discover/challenges')).statusCode).toBe(403);
    expect((await as(kit.cookie, 'GET', '/api/discover/plans')).body).not.toContain(plan.title);
  });

  it('shows the title only when everyone who sees the challenge can see the plan', async () => {
    const sam = await t.addMember({ name: 'Sam2', role: 'adult' });
    const kit = await t.addMember({ name: 'Kit2', role: 'child' });
    const everyone = t.app.listMembers().map((m) => m.id);
    const c = (await t.api('POST', '/api/discover/challenges', { template: 'custom', scope: 'household', title: 'Open goals', startDate: addDays(localDate('Europe/London'), -30) })).body as Ch;
    const shared = await confirmedPlan(sam.cookie, { sharedWith: everyone.filter((m) => m !== sam.member.id), private: false });
    await feedback(sam.cookie, shared.id, 'went');
    const narrow = await confirmedPlan(sam.cookie, { sharedWith: [], private: false });
    await feedback(sam.cookie, narrow.id, 'went');
    const titles = (await mine(kit.cookie, c.id))!.entries.map((e) => e.title);
    expect(titles).toContain(shared.title);
    expect(titles.filter((x) => x === 'An outing')).toHaveLength(1);

    const share = t.app.db.prepare('UPDATE planner_plans SET shared_with = ? WHERE id = ?');
    share.run('[]', shared.id);
    for (const cookie of [kit.cookie, sam.cookie]) {
      const seen = (await mine(cookie, c.id))!;
      expect(seen.progress).toBe(2);
      expect(seen.entries.map((e) => e.title)).toEqual(['An outing', 'An outing']);
    }
    share.run(JSON.stringify(everyone.filter((id) => id !== sam.member.id)), shared.id);
    expect((await mine(kit.cookie, c.id))!.entries.map((e) => e.title)).toContain(shared.title);
    const newChild = await t.addMember({ name: 'Jo', role: 'child' });
    expect((await mine(newChild.cookie, c.id))!.entries.map((e) => e.title)).not.toContain(shared.title);
    share.run(JSON.stringify([...everyone, newChild.member.id]), shared.id);
    t.app.db.prepare('DELETE FROM planner_plans WHERE id = ?').run(shared.id);
    expect((await mine(sam.cookie, c.id))!.entries.map((e) => e.title)).not.toContain(shared.title);
  });

  it('counts the final outcome once: went, didn\'t go, went, and two people marking the same trip', async () => {
    const a = await t.addMember({ name: 'Anouk', role: 'adult' });
    const b = await t.addMember({ name: 'Ben', role: 'adult' });
    const c = (await t.api('POST', '/api/discover/challenges', { template: 'custom', scope: 'household', title: 'Flip goals', startDate: addDays(localDate('Europe/London'), -30) })).body as Ch;
    const plan = await confirmedPlan(a.cookie, { sharedWith: [b.member.id], private: false });
    await feedback(a.cookie, plan.id, 'went');
    expect((await mine(a.cookie, c.id))!.progress).toBe(1);
    await feedback(a.cookie, plan.id, 'didnt-go');
    expect((await mine(a.cookie, c.id))!.progress).toBe(0);
    await feedback(a.cookie, plan.id, 'went');
    expect((await mine(a.cookie, c.id))!.progress).toBe(1);
    await feedback(b.cookie, plan.id, 'went'); // a second person on the same trip does not count it twice
    expect((await mine(a.cookie, c.id))!.progress).toBe(1);
    await feedback(a.cookie, plan.id, 'didnt-go'); // Ben still went, so it stands
    expect((await mine(a.cookie, c.id))!.progress).toBe(1);
    await feedback(b.cookie, plan.id, 'didnt-go');
    expect((await mine(a.cookie, c.id))!.progress).toBe(0);
  });

  it('keeps date nights for grown-ups and stops a child hiding or undoing household challenges', async () => {
    const kit = await t.addMember({ name: 'Kit3', role: 'child' });
    const sam = await t.addMember({ name: 'Sam3', role: 'adult' });
    const dates = (await as(sam.cookie, 'POST', '/api/discover/challenges', { template: 'twelve-dates' })).json() as Ch;
    expect(await mine(sam.cookie, dates.id)).toBeTruthy();
    expect(await mine(kit.cookie, dates.id)).toBeUndefined();
    expect((await as(kit.cookie, 'PATCH', `/api/discover/challenges/${dates.id}`, { dismissed: true })).statusCode).toBe(404);
    const fam = (await as(sam.cookie, 'POST', '/api/discover/challenges', { template: 'ten-free-outings' })).json() as Ch;
    const seen = (await mine(kit.cookie, fam.id))!;
    expect(seen.canManage).toBe(false);
    expect((await mine(sam.cookie, fam.id))!.canManage).toBe(true);
    expect((await as(kit.cookie, 'PATCH', `/api/discover/challenges/${fam.id}`, { dismissed: true })).statusCode).toBe(403);
    expect((await as(kit.cookie, 'PATCH', `/api/discover/challenges/${fam.id}`, { dismissed: false })).statusCode).toBe(403);
    expect((await as(kit.cookie, 'POST', `/api/discover/challenges/${fam.id}/entries`, { title: 'Beach walk' })).statusCode).toBe(200); // contributing is still allowed
  });
});

describe('a day with things on the calendar', () => {
  /** A Saturday well ahead, so entries here touch no other test. */
  const saturdayIn = (weeks: number) => addDays(nextSaturday(), 7 * weeks);
  const at = (date: string, time: string) => zonedToUtc('Europe/London', date, time).toISOString();
  const entry = async (title: string, allDay: boolean, start: string, end: string) => {
    const r = await t.api('POST', '/api/events', { title, allDay, start, end, memberIds: [t.admin.id] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return (r.body as { id: string }).id;
  };
  const preview = async (request: object) => (await t.api('POST', '/api/discover/plans/preview', { request })).body as Plan;
  const timeLine = (p: Plan) => p.assumptions.find((a) => a.key === 'window')!;

  it('plans in the longest free stretch, not only before the first entry', async () => {
    const date = saturdayIn(20);
    await entry('Dentist', false, at(date, '10:00'), at(date, '10:30'));
    const p = await preview({ date });
    expect(p.request.window).toEqual({ start: '11:00', end: '18:00' });
    expect(timeLine(p).source).toBe('calendar');
  });

  it('counts a trip that began the day before, and does not call an all-day entry free', async () => {
    const date = saturdayIn(21);
    await entry('Camping', false, at(addDays(date, -1), '17:00'), at(addDays(date, 1), '14:00'));
    const away = await preview({ date });
    expect(away.request.window).toEqual({ start: '09:30', end: '18:00' });
    expect(timeLine(away).value).toContain('your calendar is busy');
    expect((await preview({ date: addDays(date, 1) })).request.window).toEqual({ start: '14:30', end: '18:00' });
    const holiday = saturdayIn(22);
    await entry('Holiday in Wales', true, addDays(holiday, -1), addDays(holiday, 2));
    const p = await preview({ date: holiday });
    expect(p.request.window).toEqual({ start: '09:30', end: '18:00' });
    expect(timeLine(p).value).toContain('all day');
  });

  it('starts again from the hours asked for when the day changes', async () => {
    const date = saturdayIn(23);
    await entry('Swimming', false, at(date, '14:00'), at(date, '15:00'));
    const saved = (await t.api('POST', '/api/discover/plans', { request: { date } })).body as Plan;
    expect(saved.request.window.end).toBe('13:30');
    // The change form sends the whole request back with the one thing changed.
    const moved = (await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'request', version: saved.version, request: { ...saved.request, text: undefined, date: addDays(date, 1) } })).body as PlanEditResult;
    expect(moved.plan.request.window).toEqual({ start: '09:30', end: '18:00' });
    expect(timeLine(moved.plan).source).toBe('default');
    expect(moved.plan.assumptions.find((a) => a.key === 'budget')!.source).toBe('default');
    // A plan with no record of the hours asked for: its shortened hours are not carried to another day.
    const first = JSON.parse((t.app.db.prepare('SELECT body FROM planner_plans WHERE id = ?').get(saved.id) as { body: string }).body) as object;
    const old = (await t.api('POST', '/api/discover/plans', { request: { date } })).body as Plan;
    t.app.db.prepare("UPDATE planner_plans SET body = json_remove(body, '$.wanted') WHERE id = ?").run(old.id);
    const oldMoved = (await t.api('POST', `/api/discover/plans/${old.id}/edit`, { kind: 'request', version: old.version, request: { date: addDays(date, 1) } })).body as PlanEditResult;
    expect(oldMoved.plan.request.window).toEqual({ start: '09:30', end: '18:00' });
    expect(first).toHaveProperty('wanted');
    // And back again, by the day alone: the hours asked for, shortened for that day.
    const back = (await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'request', version: moved.plan.version, request: { date } })).body as PlanEditResult;
    expect(back.plan.request.window).toEqual({ start: '09:30', end: '13:30' });
  });

  it('plans a Plan B as if the outing it stands in for were not there', async () => {
    const date = saturdayIn(24);
    const saved = (await t.api('POST', '/api/discover/plans', { request: { date, window: { start: '10:00', end: '16:00' } } })).body as Plan;
    const option = saved.options[0]!;
    const check = (await t.api('POST', `/api/discover/plans/${saved.id}/confirm/preview`, { version: saved.version, optionId: option.id })).body as PlanConfirmPreview;
    const confirmed = (await t.api('POST', `/api/discover/plans/${saved.id}/confirm`, { version: saved.version, optionId: option.id, confirmKey: check.confirmKey, acceptWarnings: true })).body as Plan;
    expect(confirmed.status).toBe('confirmed');
    expect((await preview({ date, modes: ['plan-b'] })).request.window).toEqual({ start: '09:30', end: '18:00' });
    // Changing the confirmed plan does not plan round its own entry either.
    const changed = (await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'request', version: confirmed.version, request: { budgetMinor: 20000 } })).body as PlanEditResult;
    expect(changed.plan.request.window).toEqual({ start: '10:00', end: '16:00' });
    await t.api('DELETE', `/api/events/${confirmed.calendar.eventId}`);
  });

  it('drops a suggestion once its day has gone', async () => {
    t.app.db.prepare('DELETE FROM planner_proactive').run();
    await t.api('PUT', '/api/discover/proactive/settings', { quietStart: '00:00', quietEnd: '00:00', frequency: 'weekly' });
    const gone = addDays(localDate('Europe/London'), -1);
    t.app.db.prepare('INSERT INTO planner_proactive (id, member_id, kind, dedupe_key, title, reason, request, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('old-one', t.admin.id, 'weekend', `wk:${gone}`, 'Saturday looks free', 'Test', JSON.stringify({ date: gone }), new Date().toISOString());
    expect((await t.api('GET', '/api/discover/proactive')).body).toBeNull();
    const shown = await t.api('POST', '/api/discover/proactive/old-one', { action: 'show' });
    expect(shown.status).toBe(200);
    expect(shown.body).toEqual({ request: null });
  });
});

describe('stay-at-home plans and changes to a saved plan', () => {
  const edit = async (id: string, payload: object) => (await t.api('POST', `/api/discover/plans/${id}/edit`, payload)) as { status: number; body: PlanEditResult };

  it('puts a stay-at-home plan on the calendar and changes it', async () => {
    const date = addDays(nextSaturday(), 7 * 25);
    const saved = (await t.api('POST', '/api/discover/plans', { request: { date, modes: ['stay-at-home'] } })).body as Plan;
    // An indoor idea, so the lock can stand through "What if it rains?" (a garden idea would not).
    const option = saved.options.find((o) => o.stops[0]!.details.indoor)!;
    const locked = await edit(saved.id, { kind: 'lock', version: saved.version, optionId: option.id, stopId: option.stops[0]!.id });
    const again = await edit(saved.id, { kind: 'request', version: locked.body.plan.version, optionId: option.id, request: { budgetMinor: 1000 } });
    expect(again.status).toBe(200);
    expect(again.body.plan.options[0]!.stops[0]).toMatchObject({ placeId: option.stops[0]!.placeId, locked: true });
    let plan = again.body.plan;
    for (const kind of ['less-walking', 'bring-the-dog', 'rain', 'swap-stop']) {
      const first = plan.options[0]!;
      if (kind === 'swap-stop') plan = (await edit(saved.id, { kind: 'unlock', version: plan.version, optionId: first.id, stopId: first.stops[0]!.id })).body.plan;
      const r = await edit(saved.id, { kind, version: plan.version, optionId: first.id, stopId: first.stops[0]!.id });
      expect(r.status, kind).toBe(200);
      expect(r.body.changed, kind).toBe(true);
      plan = r.body.plan;
    }
    const chosen = plan.options[0]!;
    expect(plan.title).toContain(chosen.title);
    expect(chosen.stops).toHaveLength(1);
    const check = await t.api('POST', `/api/discover/plans/${saved.id}/confirm/preview`, { version: plan.version, optionId: chosen.id });
    expect(check.status, JSON.stringify(check.body)).toBe(200);
    const confirmed = await t.api('POST', `/api/discover/plans/${saved.id}/confirm`, { version: plan.version, optionId: chosen.id, confirmKey: (check.body as PlanConfirmPreview).confirmKey, acceptWarnings: true });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    await t.api('DELETE', `/api/events/${(confirmed.body as Plan).calendar.eventId}`);
  });

  it('renames the plan and says why afresh when the main stop is swapped', async () => {
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP })).body as Plan;
    const option = saved.options[0]!;
    const main = option.stops.find((s) => s.kind === 'activity')!;
    t.app.db.prepare("UPDATE planner_plans SET body = json_set(body, '$.options[0].reason', 'About the old place.') WHERE id = ?").run(saved.id);
    const r = await edit(saved.id, { kind: 'swap-stop', version: saved.version, optionId: option.id, stopId: main.id });
    expect(r.body.changed, r.body.message).toBe(true);
    const after = r.body.plan.options[0]!;
    expect(after.title).not.toBe(option.title);
    expect(r.body.plan.title).toContain(after.title);
    expect(after.reason).not.toBe('About the old place.');
    expect(typeof after.reasonFromTaste).toBe('boolean');
  });

  it('does not keep a locked stop that no longer meets a need, and says so', async () => {
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP })).body as Plan;
    const option = saved.options[0]!;
    const main = option.stops.find((s) => s.kind === 'activity')!;
    const locked = await edit(saved.id, { kind: 'lock', version: saved.version, optionId: option.id, stopId: main.id });
    const r = await edit(saved.id, { kind: 'request', version: locked.body.plan.version, request: { exclusions: [main.placeId!] } });
    expect(r.status).toBe(200);
    for (const o of r.body.plan.options) expect(o.stops.map((s) => s.placeId)).not.toContain(main.placeId);
    expect(r.body.message).toContain(`${main.title} is locked but no longer fits`);
  });

  it('shows a revealed mystery plan’s stops in full to a grown-up', async () => {
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP, request: { modes: ['mystery-day-out'] } })).body as Plan;
    expect(saved.options.some((o) => o.stops.some((s) => s.hidden))).toBe(true);
    const r = await edit(saved.id, { kind: 'reveal', version: saved.version });
    for (const o of r.body.plan.options) expect(o.stops.filter((s) => s.hidden)).toEqual([]);
    // What the server keeps is unchanged, so a child it is shared with still has the surprise.
    expect((t.app.db.prepare('SELECT body FROM planner_plans WHERE id = ?').get(saved.id) as { body: string }).body).toContain('"hidden":true');
  });

  it('says it has no listings for a far-off area, rather than that nothing fits', async () => {
    const origin = { kind: 'area', label: 'Truro', latitude: 50.26, longitude: -5.05, tripId: null };
    const p = (await t.api('POST', '/api/discover/plans/preview', { text: FLAGSHIP, request: { origin } })).body as Plan;
    expect(p.options).toEqual([]);
    expect(p.noFit!.reason).toBe('Homewick has no listings around Truro yet, so it cannot suggest places there.');
    expect(p.noFit!.suggestions).toEqual([]);
  });

  it('brings the household’s children along with "the two of us and the kids"', async () => {
    const child = await t.addMember({ name: 'Bruno', role: 'child', birthday: '2018-05-01' });
    const p = (await t.api('POST', '/api/discover/plans/preview', { text: 'Saturday, the two of us and the kids' })).body as Plan;
    expect(p.request.memberIds).toContain(child.member.id);
    expect(p.request.memberIds).toContain(t.admin.id);
    expect(p.request.guests).toMatchObject({ adults: 1, children: 0 });
  });
});

describe('how the day went, when more than one person answers', () => {
  /** A shared plan that is on the calendar for today. */
  let people = 0;
  async function outing() {
    const other = await t.addMember({ name: `Jess ${String.fromCharCode(65 + people++)}`, role: 'adult' });
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP, request: { memberIds: [t.admin.id, other.member.id] } })).body as Plan;
    await t.api('POST', `/api/discover/plans/${saved.id}/share`, { version: saved.version, memberIds: [other.member.id] });
    const today = localDate('Europe/London');
    t.app.db.prepare("UPDATE planner_plans SET status = 'confirmed', plan_date = ?, request = json_set(request, '$.date', ?), confirmed_option = json_extract(body, '$.options[0]'), confirmed_version = version WHERE id = ?").run(today, today, saved.id);
    const theirs = async <T>(method: 'GET' | 'POST', url: string, payload?: object) => (await t.app.inject({ method, url, headers: { cookie: other.cookie }, payload })).json() as T;
    const mine = async () => (await t.api('GET', `/api/discover/plans/${saved.id}`)).body as Plan;
    const answer = async (payload: object) => (await t.api('POST', `/api/discover/plans/${saved.id}/feedback`, payload)).body as Plan;
    return { id: saved.id, other, theirs, mine, answer };
  }
  type Summary = { id: string; status: string; feedbackDue: boolean };

  it('shows each person their own answer, still asks the others, and follows changed answers', async () => {
    const o = await outing();
    let p = await o.answer({ outcome: 'went' });
    expect(p).toMatchObject({ status: 'done', myFeedback: { outcome: 'went' }, feedbackOpen: true });
    expect(p.calendar.outOfDate).toBe(false);
    expect((await o.theirs<Plan>('GET', `/api/discover/plans/${o.id}`)).myFeedback).toBeNull();
    expect((await o.theirs<Summary[]>('GET', '/api/discover/plans')).find((x) => x.id === o.id)!.feedbackDue).toBe(true);
    p = await o.answer({ outcome: 'didnt-go' });
    expect(p).toMatchObject({ status: 'confirmed', myFeedback: { outcome: 'didnt-go' } });
    expect(p.calendar.outOfDate).toBe(false);
    // "It was cancelled" tapped by mistake can be put right.
    p = await o.answer({ outcome: 'cancelled' });
    expect(p).toMatchObject({ status: 'cancelled', feedbackOpen: true });
    expect((await o.answer({ outcome: 'went' })).status).toBe('done');
  });

  it('asks about a finished outing for a fortnight after its day, and an unanswered one for longer', async () => {
    const o = await outing();
    const due = async (daysAgo: number) => {
      const day = addDays(localDate('Europe/London'), -daysAgo);
      t.app.db.prepare("UPDATE planner_plans SET plan_date = ?, request = json_set(request, '$.date', ?) WHERE id = ?").run(day, day, o.id);
      return (await o.theirs<Summary[]>('GET', '/api/discover/plans')).find((x) => x.id === o.id)!.feedbackDue;
    };
    expect(await due(60)).toBe(true);
    await o.answer({ outcome: 'went' });
    expect(await due(14)).toBe(true);
    expect(await due(15)).toBe(false);
  });

  it('keeps a plan cancelled with its button cancelled', async () => {
    const o = await outing();
    const stopped = (await t.api('POST', `/api/discover/plans/${o.id}/cancel`, { removeFromCalendar: false })).body as Plan;
    expect(stopped).toMatchObject({ status: 'cancelled', feedbackOpen: false });
    expect((await o.answer({ outcome: 'cancelled' })).status).toBe('cancelled');
    expect(await o.answer({ outcome: 'didnt-go' })).toMatchObject({ status: 'cancelled', feedbackOpen: false });
  });

  it('keeps the memory, verdict and place mark when an answer leaves them out, and clears what is emptied', async () => {
    const o = await outing();
    await o.answer({ outcome: 'went', verdict: 'would-return', memory: 'Ice creams on the front' });
    const marks = () => (t.app.db.prepare('SELECT mark FROM planner_place_marks WHERE member_id = ?').all(t.admin.id) as { mark: string }[]).map((m) => m.mark);
    expect(marks()).toContain('return');
    const kept = await o.answer({ outcome: 'went' });
    expect(kept.myFeedback).toMatchObject({ verdict: 'would-return', memory: 'Ice creams on the front' });
    expect(marks()).toContain('return');
    const cleared = await o.answer({ outcome: 'went', verdict: null, memory: '' });
    expect(cleared.myFeedback).toMatchObject({ verdict: null, memory: '' });
  });
});

describe('small limits and counts', () => {
  it('stops adding ticks and challenges once there are very many', async () => {
    const c = (await t.api('POST', '/api/discover/challenges', { template: 'milestones' })).body as { id: string };
    const add = t.app.db.prepare("INSERT INTO planner_challenge_entries (id, challenge_id, title, date, source, plan_id, town, created_at) VALUES (?, ?, 'Tick', '2026-01-01', 'manual', NULL, NULL, '2026-01-01')");
    for (let i = 0; i < 300; i++) add.run(`tick-${i}`, c.id);
    expect((await t.api('POST', `/api/discover/challenges/${c.id}/entries`, { title: 'One more' })).status).toBe(409);
    const more = t.app.db.prepare("INSERT INTO planner_challenges (id, template, title, scope, owner_id, target, start_date, end_date, dismissed, completed_at, created_at) VALUES (?, 'custom', 'Spare', 'personal', ?, 5, '2026-01-01', NULL, 1, NULL, '2026-01-01')");
    for (let i = 0; i < 100; i++) more.run(`spare-${i}`, t.admin.id);
    expect((await t.api('POST', '/api/discover/challenges', { template: 'custom' })).status).toBe(409);
    t.app.db.prepare("DELETE FROM planner_challenges WHERE id LIKE 'spare-%' OR id = ?").run(c.id);
  });

  it('counts a town once however many private outings go there', async () => {
    const today = localDate('Europe/London');
    const c = (await t.api('POST', '/api/discover/challenges', { template: 'explore-your-county', startDate: addDays(today, -30) })).body as { id: string };
    await t.addMember({ name: 'Lorna', role: 'adult' });
    const first = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP })).body as Plan;
    for (const id of [first.id, ((await t.api('POST', '/api/discover/plans', { text: FLAGSHIP })).body as Plan).id]) {
      // The same outing twice, neither shared with anyone.
      t.app.db.prepare("UPDATE planner_plans SET status = 'confirmed', plan_date = ?, request = json_set(request, '$.date', ?), confirmed_option = (SELECT json_extract(body, '$.options[0]') FROM planner_plans WHERE id = ?) WHERE id = ?").run(today, today, first.id, id);
      await t.api('POST', `/api/discover/plans/${id}/feedback`, { outcome: 'went' });
    }
    const after = ((await t.api('GET', '/api/discover/challenges')).body as { id: string; progress: number }[]).find((x) => x.id === c.id)!;
    expect(after.progress).toBe(1);
    expect(t.app.db.prepare('SELECT town FROM planner_challenge_entries WHERE challenge_id = ?').all(c.id)).toEqual([{ town: null }]);
  });

  it('does not ask again once "Keep 45 minutes" has been chosen', async () => {
    const saved = (await t.api('POST', '/api/discover/plans', { request: { date: nextSaturday(), modes: ['worth-the-drive'] } })).body as Plan;
    const question = saved.questions.find((q) => q.key === 'travel')!;
    const keep = question.options[1]!;
    const answered = (await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'request', version: saved.version, request: keep.patch })).body as PlanEditResult;
    expect(answered.plan.questions.filter((q) => q.key === 'travel')).toEqual([]);
    expect(answered.plan.request.maxTravelMinutes).toBe(saved.request.maxTravelMinutes);
    // It stays answered through later changes.
    const later = (await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'request', version: answered.plan.version, request: { budgetMinor: 9000 } })).body as PlanEditResult;
    expect(later.plan.questions.filter((q) => q.key === 'travel')).toEqual([]);
  });

  it('keeps a locked stop locked when the plan goes on the calendar', async () => {
    const date = addDays(nextSaturday(), 7 * 30);
    const saved = (await t.api('POST', '/api/discover/plans', { request: { date, window: { start: '10:00', end: '16:00' } } })).body as Plan;
    const option = saved.options[0]!;
    const locked = (await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'lock', version: saved.version, optionId: option.id, stopId: option.stops[0]!.id })).body as PlanEditResult;
    const check = (await t.api('POST', `/api/discover/plans/${saved.id}/confirm/preview`, { version: locked.plan.version, optionId: option.id })).body as PlanConfirmPreview;
    const confirmed = (await t.api('POST', `/api/discover/plans/${saved.id}/confirm`, { version: locked.plan.version, optionId: option.id, confirmKey: check.confirmKey, acceptWarnings: true })).body as Plan;
    expect(confirmed.options[0]!.stops[0]!.locked).toBe(true);
    expect(confirmed.lastConfirmed!.stops[0]!.locked).toBe(true);
    await t.api('DELETE', `/api/events/${confirmed.calendar.eventId}`);
  });
});

describe('who is going', () => {
  const day = { date: nextSaturday(), window: { start: '10:00', end: '17:00' } };
  const post = (cookie: string, url: string, payload: object) => t.app.inject({ method: 'POST', url, headers: { cookie }, payload });

  it('asks for someone to be picked rather than plan for nobody', async () => {
    const none = await t.api('POST', '/api/discover/plans', { request: { ...day, memberIds: [] } });
    expect(none.status).toBe(400);
    expect(none.body.message).toBe('Pick who is going');
    const saved = (await t.api('POST', '/api/discover/plans', { request: day })).body as Plan;
    expect((await t.api('POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'request', version: saved.version, request: { ...saved.request, memberIds: [] } })).status).toBe(400);
    // Guests on their own are a party.
    expect((await t.api('POST', '/api/discover/plans/preview', { request: { ...day, memberIds: [], guests: { adults: 2, children: 0, childAges: [] } } })).status).toBe(200);
  });

  it('always counts a child who is planning', async () => {
    const child = await t.addMember({ name: 'Ada', role: 'child', birthday: '2016-05-01' });
    const guests = { adults: 2, children: 0, childAges: [] };
    expect((await post(child.cookie, '/api/discover/plans/preview', { request: { ...day, memberIds: [], guests } })).statusCode).toBe(403);
    expect((await post(child.cookie, '/api/discover/plans', { request: { ...day, memberIds: [] } })).statusCode).toBe(403);
    const things = await post(child.cookie, '/api/discover/things', { from: day.date, to: day.date, adults: 2, children: 0 });
    expect(things.json().party).toEqual({ adults: 2, children: 1 });
  });

  it('never offers a child a place for adults only, on a plan they are not going on', async () => {
    const child = await t.addMember({ name: 'Otto', role: 'child', birthday: '2016-05-01' });
    const saved = (await t.api('POST', '/api/discover/plans', freeDay(24))).body as Plan;
    const shared = (await t.api('POST', `/api/discover/plans/${saved.id}/share`, { version: saved.version, memberIds: [child.member.id] })).body as Plan;
    const option = shared.options[0]!;
    const stop = option.stops.find((s) => s.kind === 'activity')!;
    const item = { id: 'test:late-bar', type: 'place', provider: 'fixture', name: 'Grown-ups Gallery', categories: ['gallery'], location: { lat: stop.latitude, lon: stop.longitude, accuracy: 'exact', town: 'Blackpool' }, status: 'open', ageMin: 18, fee: 'free', indoor: true, rights: { cacheMaxMinutes: 1440 }, lastCheckedAt: new Date().toISOString(), openingHours: 'Mo-Su 09:00-22:00' };
    t.app.db.prepare("INSERT INTO planner_places (id, provider, cell, body, fetched_at, expires_at) VALUES ('r:gctf:test:late-bar', 'fixture', 'gctf', ?, ?, ?)").run(JSON.stringify(item), new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString());
    const swap = { kind: 'swap-stop', version: shared.version, optionId: option.id, stopId: stop.id, placeId: item.id };
    const theirs = (await post(child.cookie, `/api/discover/plans/${saved.id}/edit`, swap)).json() as PlanEditResult;
    expect(theirs).toMatchObject({ changed: false, message: 'That place is not available.' });
    expect(((await t.api('POST', `/api/discover/plans/${saved.id}/edit`, swap)).body as PlanEditResult).message).not.toBe('That place is not available.');
    t.app.db.prepare("DELETE FROM planner_places WHERE id = 'r:gctf:test:late-bar'").run();
  });
});

describe('needs from a profile and needs that were said', () => {
  const needs = (p: Plan) => p.assumptions.find((a) => a.key === 'requirements');

  it('marks which were said, through later changes too', async () => {
    const jo = await t.addMember({ name: 'Josie', role: 'adult' });
    await t.app.inject({ method: 'PUT', url: '/api/discover/taste', headers: { cookie: jo.cookie }, payload: { explicit: { accessNeeds: ['step-free'] } } });
    const call = async (url: string, payload: object) => (await t.app.inject({ method: 'POST', url, headers: { cookie: jo.cookie }, payload })).json();
    let p = (await call('/api/discover/plans', { request: { date: nextSaturday() } })) as Plan;
    expect(needs(p)).toEqual({ key: 'requirements', label: 'Needs', value: 'step-free', source: 'profile' });
    // The change form sends the whole request back: only what differs from it has been said.
    p = ((await call(`/api/discover/plans/${p.id}/edit`, { kind: 'request', version: p.version, request: { ...p.request, requirements: { ...p.request.requirements, dog: true } } })) as PlanEditResult).plan;
    expect(needs(p)).toMatchObject({ value: 'with the dog, step-free', source: 'you', said: 'with the dog' });
    p = ((await call(`/api/discover/plans/${p.id}/edit`, { kind: 'request', version: p.version, request: { ...p.request, budgetMinor: 9000 } })) as PlanEditResult).plan;
    expect(needs(p)).toMatchObject({ source: 'you', said: 'with the dog' });
  });
});

/** A day of its own, weeks ahead, so nothing another test put on the calendar is in the way. */
const freeDay = (weeks: number) => ({ request: { date: addDays(nextSaturday(), weeks * 7), window: { start: '10:00', end: '18:00' } } });

describe('a calendar entry and later changes', () => {
  let weeks = 8;
  async function onCalendar() {
    const saved = (await t.api('POST', '/api/discover/plans', freeDay((weeks += 2)))).body as Plan;
    const option = saved.options[0]!;
    const preview = (await t.api('POST', `/api/discover/plans/${saved.id}/confirm/preview`, { version: saved.version, optionId: option.id })).body as PlanConfirmPreview;
    const p = (await t.api('POST', `/api/discover/plans/${saved.id}/confirm`, { version: saved.version, optionId: option.id, confirmKey: preview.confirmKey, acceptWarnings: true })).body as Plan;
    return { p, option: p.options.find((o) => o.id === option.id)! };
  }
  const change = async (p: Plan, payload: object) => ((await t.api('POST', `/api/discover/plans/${p.id}/edit`, { version: p.version, ...payload })).body as PlanEditResult).plan;

  it('says the calendar is behind only when the entry would differ', async () => {
    const kim = await t.addMember({ name: 'Kim', role: 'adult' });
    const start = await onCalendar();
    let p = (await t.api('POST', `/api/discover/plans/${start.p.id}/share`, { version: start.p.version, memberIds: [kim.member.id] })).body as Plan;
    expect(p.calendar.outOfDate).toBe(false);
    p = await change(p, { kind: 'lock', optionId: start.option.id, stopId: start.option.stops[0]!.id });
    expect(p.calendar.outOfDate).toBe(false);
    p = await change(p, { kind: 'request', request: { ...p.request, date: addDays(p.request.date, 7) } });
    expect(p.calendar.outOfDate).toBe(true);
  });

  it('is in step again once a change is undone or put back', async () => {
    const start = await onCalendar();
    const undo = async (p: Plan) => (await t.api('POST', `/api/discover/plans/${p.id}/undo`, { version: p.version })).body as Plan;
    const moved = (p: Plan) => change(p, { kind: 'request', request: { ...p.request, date: addDays(p.request.date, 7) } });
    let p = await moved(start.p);
    expect(p.calendar.outOfDate).toBe(true);
    p = await undo(p);
    expect(p.calendar.outOfDate).toBe(false);
    const other = p.options.find((o) => o.id !== start.option.id)!;
    p = await change(p, { kind: 'choose', optionId: other.id });
    expect(p.calendar.outOfDate).toBe(true);
    p = await change(p, { kind: 'choose', optionId: start.option.id });
    expect(p.calendar.outOfDate).toBe(false);
    // Made a surprise since: the entry still names the stops, so it is behind even after going back.
    p = await change(p, { kind: 'request', request: { modes: ['mystery-day-out'] } });
    p = await undo(p);
    expect(p.request.modes).not.toContain('mystery-day-out');
    expect(p.calendar.outOfDate).toBe(true);
  });

  it('shows a child the calendar copy only while it is still the plan', async () => {
    const child = await t.addMember({ name: 'Hal', role: 'child', birthday: '2016-05-01' });
    const start = await onCalendar();
    let p = (await t.api('POST', `/api/discover/plans/${start.p.id}/share`, { version: start.p.version, memberIds: [child.member.id] })).body as Plan;
    const theirs = async () => (await t.app.inject({ method: 'GET', url: `/api/discover/plans/${p.id}`, headers: { cookie: child.cookie } })).json() as Plan;
    expect((await theirs()).lastConfirmed).not.toBeNull();
    p = await change(p, { kind: 'request', request: { ...p.request, date: addDays(p.request.date, 7) } });
    expect((await theirs()).lastConfirmed).toBeNull();
    expect(p.lastConfirmed).not.toBeNull();
  });
});

describe('undo', () => {
  const undo = (p: Plan, cookie = t.cookie) => t.app.inject({ method: 'POST', url: `/api/discover/plans/${p.id}/undo`, headers: { cookie }, payload: { version: p.version } });

  it('goes back past sharing to the last change to the plan', async () => {
    const pia = await t.addMember({ name: 'Pia', role: 'adult' });
    const saved = (await t.api('POST', '/api/discover/plans', freeDay(20))).body as Plan;
    const share = async (p: Plan) => (await t.api('POST', `/api/discover/plans/${p.id}/share`, { version: p.version, memberIds: [pia.member.id] })).body as Plan;
    let p = await share(saved);
    expect(p.canUndo).toBe(false);
    expect((await undo(p)).statusCode).toBe(409);
    const option = p.options[0]!;
    p = ((await t.api('POST', `/api/discover/plans/${p.id}/edit`, { kind: 'lock', version: p.version, optionId: option.id, stopId: option.stops[0]!.id })).body as PlanEditResult).plan;
    p = await share(p);
    expect(p.canUndo).toBe(true);
    const back = (await undo(p)).json() as Plan;
    expect(back.options[0]!.stops[0]!.locked).toBe(false);
    expect(back.sharedWith).toEqual([pia.member.id]);
    expect(back.canUndo).toBe(false);
  });

  it('does not take a child back to a grown-ups-only version', async () => {
    const child = await t.addMember({ name: 'Gus', role: 'child', birthday: '2016-05-01' });
    let p = (await t.api('POST', '/api/discover/plans', { request: { date: nextSaturday(), modes: ['date-night'] } })).body as Plan;
    p = ((await t.api('POST', `/api/discover/plans/${p.id}/edit`, { kind: 'request', version: p.version, request: { ...p.request, modes: [] } })).body as PlanEditResult).plan;
    p = (await t.api('POST', `/api/discover/plans/${p.id}/share`, { version: p.version, memberIds: [child.member.id] })).body as Plan;
    expect((await undo(p, child.cookie)).statusCode).toBe(403);
    expect((await undo(p)).statusCode).toBe(200);
  });
});

describe('what a shared plan keeps back', () => {
  const stored = (id: string) => JSON.parse((t.app.db.prepare('SELECT body FROM planner_plans WHERE id = ?').get(id) as { body: string }).body) as Pick<Plan, 'options' | 'noFit'>;
  const put = (id: string, body: unknown) => t.app.db.prepare('UPDATE planner_plans SET body = ? WHERE id = ?').run(JSON.stringify(body), id);

  it('does not name a show on at a hidden stop, or say what kind of place it is', async () => {
    const saved = (await t.api('POST', '/api/discover/plans', { request: { ...freeDay(22).request, modes: ['mystery-day-out'] } })).body as Plan;
    const b = stored(saved.id);
    const option = b.options.find((o) => o.stops.some((s) => s.hidden))!;
    const secret = option.stops.find((s) => s.hidden)!;
    const line = 'Lantern Circus at 14:00: check the time on the day';
    secret.checks.unshift(line);
    option.checks.unshift(line);
    option.uncertainty.push('This visit misses Lantern Circus at 14:00');
    put(saved.id, b);
    const got = ((await t.api('GET', `/api/discover/plans/${saved.id}`)).body as Plan).options.find((o) => o.id === option.id)!;
    expect(JSON.stringify(got)).not.toContain('Lantern Circus');
    expect(got.stops.find((s) => s.id === secret.id)!.category).toBeNull();
  });

  it('leaves date ideas out of the fallbacks a child sees', async () => {
    const child = await t.addMember({ name: 'Eli', role: 'child', birthday: '2016-05-01' });
    const saved = (await t.api('POST', '/api/discover/plans', { text: FLAGSHIP })).body as Plan;
    await t.api('POST', `/api/discover/plans/${saved.id}/share`, { version: saved.version, memberIds: [child.member.id] });
    const noFit = { reason: 'Nothing fits.', suggestions: [], fallbacks: [{ kind: 'saved', title: 'Moonlit supper', note: 'Your date ideas: check details yourself' }, { kind: 'saved', title: 'See the lights', note: 'Your bucket list: check details yourself' }] };
    put(saved.id, { ...stored(saved.id), noFit });
    const theirs = (await t.app.inject({ method: 'GET', url: `/api/discover/plans/${saved.id}`, headers: { cookie: child.cookie } })).json() as Plan;
    expect(theirs.noFit!.fallbacks.map((f) => f.title)).toEqual(['See the lights']);
    expect(((await t.api('GET', `/api/discover/plans/${saved.id}`)).body as Plan).noFit!.fallbacks).toHaveLength(2);
  });
});

/** Puts one listing on the household's Events list, near home. */
function listing(app: TestApp, id: string, title: string, date: string, more: object = {}) {
  const le = localEventsOf(app.app)!;
  const at = new Date();
  const today = localDate('Europe/London');
  createEventIngest({ store: le.service.store, timezone: le.service.tz }).ingest(
    [{ sourceEventId: id, title, allDay: false, start: `${date}T13:00:00Z`, end: `${date}T14:00:00Z`, venue: 'Town Hall', town: 'Blackpool', latitude: BLACKPOOL.latitude, longitude: BLACKPOOL.longitude, currency: 'GBP', url: `https://events.example/${id}`, tags: [], ...more }],
    { sourceId: 'icsfeeds', label: 'Town calendar', priority: 1, complete: false, notModified: false, at, window: { from: today, to: addDays(today, 366), fromUtc: new Date(`${today}T00:00:00Z`), toUtc: new Date(`${addDays(today, 367)}T00:00:00Z`) } },
  );
  return (app.app.db.prepare('SELECT event_id FROM discover_event_links WHERE source_event_id = ?').get(id) as { event_id: string }).event_id;
}
const alwaysAwake = { quietStart: '00:00', quietEnd: '00:00' };

describe('suggestions for a child', () => {
  it('never name a listing that Discover keeps from children', async () => {
    const child = await t.addMember({ name: 'Uma', role: 'child', birthday: '2016-05-01' });
    await t.api('PUT', `/api/discover/planner/children/${child.member.id}`, { learning: true });
    const soon = addDays(localDate('Europe/London'), 1);
    const id = listing(t, 'late-show', 'Late Night Comedy', soon, { ageMin: 18 });
    const mine = (method: 'GET' | 'PUT', url: string, payload?: object) => t.app.inject({ method, url, headers: { cookie: child.cookie }, payload });
    await mine('PUT', '/api/discover/proactive/settings', alwaysAwake);
    // Saved while the listing had no age limit.
    t.app.db.prepare("INSERT INTO discover_event_marks (member_id, event_id, mark, at) VALUES (?, ?, 'saved', ?)").run(child.member.id, id, new Date().toISOString());
    expect((await mine('GET', '/api/discover/proactive')).body).not.toContain('Late Night Comedy');
    // One already stored is not shown either.
    t.app.db.prepare('DELETE FROM planner_proactive WHERE member_id = ?').run(child.member.id);
    t.app.db.prepare("INSERT INTO planner_proactive (id, member_id, kind, dedupe_key, title, reason, request, created_at) VALUES ('old1', ?, 'saved-expiring', ?, 'Last chance: Late Night Comedy', '', '{}', ?)").run(child.member.id, `se:${id}`, new Date().toISOString());
    expect((await mine('GET', '/api/discover/proactive')).body).not.toContain('Late Night Comedy');
  });
});

describe('local listings without Plus', () => {
  it('are left out of plans, things to do and suggestions', async () => {
    const free = await createTestApp({ edition: 'free' });
    try {
      await free.api('PATCH', '/api/settings', { latitude: BLACKPOOL.latitude, longitude: BLACKPOOL.longitude, locationName: 'Blackpool' });
      const id = listing(free, 'fair', 'Harbour Craft Fair', nextSaturday());
      listing(free, 'soon', 'Pier Puppet Show', addDays(localDate('Europe/London'), 1));
      const soon = free.app.db.prepare("SELECT event_id FROM discover_event_links WHERE source_event_id = 'soon'").get() as { event_id: string };
      for (const e of [id, soon.event_id]) free.app.db.prepare("INSERT INTO discover_event_marks (member_id, event_id, mark, at) VALUES (?, ?, 'saved', ?)").run(free.admin.id, e, new Date().toISOString());
      const plan = await free.api('POST', '/api/discover/plans/preview', { request: { date: nextSaturday(), window: { start: '10:00', end: '17:00' } } });
      expect(plan.status).toBe(200);
      expect(JSON.stringify(plan.body)).not.toContain('Harbour Craft Fair');
      const things = await free.api('POST', '/api/discover/things', { from: nextSaturday(), to: nextSaturday() });
      expect(things.status).toBe(200);
      expect(JSON.stringify(things.body)).not.toContain('Harbour Craft Fair');
      await free.api('PUT', '/api/discover/proactive/settings', alwaysAwake);
      expect(JSON.stringify((await free.api('GET', '/api/discover/proactive')).body)).not.toContain('Pier Puppet Show');
    } finally {
      await free.close();
    }
  });
});

describe('area search', () => {
  it('has the same allowance as the other place searches', async () => {
    const ray = await t.addMember({ name: 'Ray', role: 'adult' });
    const search = async (n: number) => (await t.app.inject({ method: 'GET', url: `/api/discover/planner/areas?q=town${n}`, headers: { cookie: ray.cookie } })).statusCode;
    for (let n = 0; n < 30; n++) expect(await search(n)).toBe(200);
    expect(await search(30)).toBe(429);
  });
});

const planOf = async (id: string) => (await t.api('GET', `/api/discover/plans/${id}`)).body as Plan;
const eventsWith = async (date: string, ref: string) =>
  ((await t.api('GET', `/api/events?from=${date}&to=${addDays(date, 1)}`)).body as { id: string; description: string }[]).filter((e) => e.description.includes(`(ref ${ref})`));
const previewOf = async (p: Plan) => (await t.api('POST', `/api/discover/plans/${p.id}/confirm/preview`, { version: p.version, optionId: p.options[0]!.id })).body as PlanConfirmPreview;
const confirmWith = (p: Plan, confirmKey: string) => t.api('POST', `/api/discover/plans/${p.id}/confirm`, { version: p.version, optionId: p.options[0]!.id, confirmKey, acceptWarnings: true });

describe('putting a plan on the calendar', () => {
  const stored = (id: string, column: 'body' | 'confirmed_option' = 'body') =>
    JSON.parse((t.app.db.prepare(`SELECT ${column} AS v FROM planner_plans WHERE id = ?`).get(id) as { v: string }).v) as { options: Plan['options'] } & Plan['options'][number];
  const mix = () => JSON.parse((t.app.db.prepare("SELECT value FROM planner_settings WHERE key = 'mix'").get() as { value: string } | undefined)?.value ?? '{}') as Record<string, number>;

  it('previews the times it will add, and counts the outing as the kind it was suggested as', async () => {
    let p = (await t.api('POST', '/api/discover/plans', freeDay(30))).body as Plan;
    const b = stored(p.id);
    const real = b.options[0]!.leaveAt;
    b.options[0]!.leaveAt = '06:05';
    b.options[0]!.novelty = 'familiar';
    t.app.db.prepare('UPDATE planner_plans SET body = ? WHERE id = ?').run(JSON.stringify(b), p.id);
    p = await planOf(p.id);
    const preview = await previewOf(p);
    expect(preview.problems.map((x) => x.message).join(' ')).toContain(`Times have moved: leave ${real}`);
    expect(new Date(preview.entry.start).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })).toBe(real);
    const before = mix().familiar ?? 0;
    const done = (await confirmWith(p, preview.confirmKey)).body as Plan;
    expect(done.status).toBe('confirmed');
    expect(stored(p.id, 'confirmed_option').novelty).toBe('familiar');
    expect(mix().familiar).toBe(before + 1);
    await t.api('DELETE', `/api/events/${done.calendar.eventId}`);
  });

  it('keeps the kind of outing when a change leaves the main stop as it was', async () => {
    const p = (await t.api('POST', '/api/discover/plans', freeDay(31))).body as Plan;
    // A short outing may have no lunch: one of the others does.
    const at = p.options.findIndex((o) => o.stops.some((x) => x.kind === 'meal'));
    const option = p.options[at]!;
    t.app.db.prepare("UPDATE planner_plans SET body = json_set(body, ?, 'familiar') WHERE id = ?").run(`$.options[${at}].novelty`, p.id);
    const r = (await t.api('POST', `/api/discover/plans/${p.id}/edit`, { kind: 'swap-lunch', version: p.version, optionId: option.id })).body as PlanEditResult;
    expect(r.changed, r.message).toBe(true);
    expect(r.plan.options[at]!.novelty).toBe('familiar');
  });

  it('makes one entry, which the plan knows about, when someone changes the plan at the same moment', async () => {
    const p = (await t.api('POST', '/api/discover/plans', freeDay(32))).body as Plan;
    const preview = await previewOf(p);
    const option = p.options[0]!;
    const [confirmed, changed] = await Promise.all([
      confirmWith(p, preview.confirmKey),
      t.api('POST', `/api/discover/plans/${p.id}/edit`, { kind: 'lock', version: p.version, optionId: option.id, stopId: option.stops[0]!.id }),
    ]);
    // Whichever goes first, the other is told the plan has moved on.
    expect([confirmed.status, changed.status].sort()).toEqual([200, 409]);
    const events = await eventsWith(p.request.date, preview.confirmKey.slice(0, 8));
    expect(events.map((e) => e.id)).toEqual(confirmed.status === 200 ? [(await planOf(p.id)).calendar.eventId] : []);
    for (const e of events) await t.api('DELETE', `/api/events/${e.id}`);
  });

  it('leaves a cancelled plan cancelled', async () => {
    const p = (await t.api('POST', '/api/discover/plans', freeDay(33))).body as Plan;
    const early = await previewOf(p);
    const stopped = (await t.api('POST', `/api/discover/plans/${p.id}/cancel`, { removeFromCalendar: false })).body as Plan;
    const option = stopped.options[0]!;
    for (const r of [
      await t.api('POST', `/api/discover/plans/${p.id}/confirm/preview`, { version: stopped.version, optionId: option.id }),
      await confirmWith(stopped, early.confirmKey),
      await t.api('POST', `/api/discover/plans/${p.id}/undo`, { version: stopped.version }),
    ]) expect(r.body).toMatchObject({ error: 'plan_closed' });
    expect((await planOf(p.id)).status).toBe('cancelled');
    expect(await eventsWith(p.request.date, early.confirmKey.slice(0, 8))).toEqual([]);
  });
});

describe('who a plan stays open to', () => {
  const send = (cookie: string, method: 'GET' | 'POST', url: string, payload?: object) => t.app.inject({ method, url, headers: { cookie }, payload });

  it('does not turn a child’s own plan into a grown-ups-only one', async () => {
    const child = await t.addMember({ name: 'Ivy', role: 'child', birthday: '2016-05-01' });
    const grownUp = await t.addMember({ name: 'Noor', role: 'adult' });
    const saved = (await send(child.cookie, 'POST', '/api/discover/plans', freeDay(34))).json() as Plan;
    const shared = (await send(child.cookie, 'POST', `/api/discover/plans/${saved.id}/share`, { version: saved.version, memberIds: [grownUp.member.id] })).json() as Plan;
    const r = await send(grownUp.cookie, 'POST', `/api/discover/plans/${saved.id}/edit`, { kind: 'request', version: shared.version, request: { modes: ['date-night'] } });
    expect(r.statusCode).toBe(400);
    expect((await send(child.cookie, 'GET', `/api/discover/plans/${saved.id}`)).statusCode).toBe(200);
    const challenge = (await send(child.cookie, 'POST', '/api/discover/challenges', { template: 'custom', scope: 'personal' })).json() as { id: string };
    t.app.db.prepare("INSERT INTO planner_challenge_entries (id, challenge_id, title, date, source, plan_id, town, created_at) VALUES ('ivy-1', ?, 'Supper out', '2026-01-01', 'plan', ?, NULL, '2026-01-01')").run(challenge.id, saved.id);
    const ticked = async () => ((await send(child.cookie, 'GET', '/api/discover/challenges')).json() as { id: string; entries: { title: string }[] }[]).find((c) => c.id === challenge.id)!.entries.map((e) => e.title);
    expect(await ticked()).toEqual(['Supper out']);
    // One that already is grown-ups only is not shown to the child who owns it.
    t.app.db.prepare("UPDATE planner_plans SET request = json_set(request, '$.modes', json('[\"date-night\"]')) WHERE id = ?").run(saved.id);
    expect((await send(child.cookie, 'GET', `/api/discover/plans/${saved.id}`)).statusCode).toBe(404);
    expect((await send(grownUp.cookie, 'GET', `/api/discover/plans/${saved.id}`)).statusCode).toBe(200);
    expect(await ticked()).toEqual(['An outing']);
  });

  it('is closed as cancelled by its owner or an admin, not by someone else saying so', async () => {
    const owner = await t.addMember({ name: 'Oli', role: 'adult' });
    const child = await t.addMember({ name: 'Pip', role: 'child', birthday: '2016-05-01' });
    const saved = (await send(owner.cookie, 'POST', '/api/discover/plans', freeDay(35))).json() as Plan;
    await send(owner.cookie, 'POST', `/api/discover/plans/${saved.id}/share`, { version: saved.version, memberIds: [child.member.id] });
    const today = localDate('Europe/London');
    t.app.db.prepare("UPDATE planner_plans SET status = 'confirmed', plan_date = ?, request = json_set(request, '$.date', ?), confirmed_option = json_extract(body, '$.options[0]') WHERE id = ?").run(today, today, saved.id);
    const say = async (cookie: string) => (await send(cookie, 'POST', `/api/discover/plans/${saved.id}/feedback`, { outcome: 'cancelled' })).json() as Plan;
    expect(await say(child.cookie)).toMatchObject({ status: 'confirmed', myFeedback: { outcome: 'cancelled' } });
    expect((await say(owner.cookie)).status).toBe('cancelled');
  });

  it('is still listed however many newer plans other people have', async () => {
    const lee = await t.addMember({ name: 'Wren', role: 'adult' });
    const mo = await t.addMember({ name: 'Morwen', role: 'adult' });
    const saved = (await send(lee.cookie, 'POST', '/api/discover/plans', freeDay(36))).json() as Plan;
    const copy = t.app.db.prepare(`INSERT INTO planner_plans (id, owner_id, status, title, plan_date, version, request, body, shared_with, private, created_at, updated_at)
      SELECT ?, ?, 'draft', title, plan_date, 1, request, body, '[]', 0, created_at, '2099-01-01T00:00:00.000Z' FROM planner_plans WHERE id = ?`);
    for (let i = 0; i < 200; i++) copy.run(`crowd-${i}`, mo.member.id, saved.id);
    const listed = (await send(lee.cookie, 'GET', '/api/discover/plans')).json() as { id: string }[];
    expect(listed.map((x) => x.id)).toEqual([saved.id]);
    t.app.db.prepare("DELETE FROM planner_plans WHERE id LIKE 'crowd-%'").run();
  });
});

describe('what is learned, and whose it is', () => {
  const send = (cookie: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => t.app.inject({ method, url, headers: { cookie }, payload });
  const act = (cookie: string, payload: object) => send(cookie, 'POST', '/api/discover/taste/action', payload);
  const topics = async (cookie: string) => ((await send(cookie, 'GET', '/api/discover/taste')).json() as TasteProfile).inferred.map((x) => x.topic);

  it('does not learn a forgotten topic again from what was opened or added before', async () => {
    const ana = await t.addMember({ name: 'Delia', role: 'adult' });
    const id = ana.member.id;
    const today = localDate('Europe/London');
    const event = (await t.api('POST', '/api/events', { title: 'Museum trip', allDay: true, start: addDays(today, -10), end: addDays(today, -10), memberIds: [id] })).body as { id: string };
    // Every entry so far was added before the day the topic is forgotten.
    t.app.db.prepare('UPDATE calendar_events SET created_at = ?').run(`${addDays(today, -10)}T12:00:00.000Z`);
    t.app.db.prepare('INSERT INTO discover_idea_taps VALUES (?, ?, ?)').run(id, 'museum', addDays(today, -3));
    expect(await topics(ana.cookie)).toContain('museum');
    await act(ana.cookie, { action: 'forget', topic: 'museum' });
    // Forgotten yesterday; today the old entry is edited.
    t.app.db.prepare("UPDATE planner_taste_topics SET forgotten_at = ? WHERE member_id = ? AND topic = 'museum'").run(`${addDays(today, -1)}T12:00:00.000Z`, id);
    expect((await t.api('PATCH', `/api/events/${event.id}`, { location: 'Town' })).status).toBe(200);
    expect(await topics(ana.cookie)).not.toContain('museum');
    // Opening it again is new.
    t.app.db.prepare('INSERT INTO discover_idea_taps VALUES (?, ?, ?)').run(id, 'museum', today);
    expect(await topics(ana.cookie)).toContain('museum');
    await t.api('DELETE', `/api/events/${event.id}`);
  });

  it('uses what a child said about a place for "Been there before", with learning off', async () => {
    const child = await t.addMember({ name: 'Remy', role: 'child', birthday: '2016-05-01' });
    const day = freeDay(41);
    const saved = (await send(child.cookie, 'POST', '/api/discover/plans', day)).json() as Plan;
    const today = localDate('Europe/London');
    t.app.db.prepare("UPDATE planner_plans SET status = 'confirmed', plan_date = ?, request = json_set(request, '$.date', ?), confirmed_option = json_extract(body, '$.options[0]') WHERE id = ?").run(today, today, saved.id);
    const been = async () => (await send(child.cookie, 'POST', '/api/discover/plans/preview', { request: { ...day.request, modes: ['been-there-before'] } })).json() as Plan;
    expect((await been()).options).toEqual([]);
    await send(child.cookie, 'POST', `/api/discover/plans/${saved.id}/feedback`, { outcome: 'went', verdict: 'would-return' });
    const main = saved.options[0]!.stops.find((s) => s.kind === 'activity')!.placeId;
    expect((await been()).options.map((o) => o.stops.find((s) => s.kind === 'activity')!.placeId)).toEqual([main]);
  });

  it('keeps only what is said about a place while learning is off, and does not rank by it', async () => {
    const kit = await t.addMember({ name: 'Kit W', role: 'adult' });
    const saved = (await send(kit.cookie, 'POST', '/api/discover/plans', freeDay(37))).json() as Plan;
    const today = localDate('Europe/London');
    t.app.db.prepare("UPDATE planner_plans SET status = 'confirmed', plan_date = ?, request = json_set(request, '$.date', ?), confirmed_option = json_extract(body, '$.options[0]') WHERE id = ?").run(today, today, saved.id);
    const say = (verdict: string) => send(kit.cookie, 'POST', `/api/discover/plans/${saved.id}/feedback`, { outcome: 'went', verdict });
    const marks = () => (t.app.db.prepare('SELECT mark FROM planner_place_marks WHERE member_id = ?').all(kit.member.id) as { mark: string }[]).map((m) => m.mark);
    const goBack = async () => {
      const r = (await send(kit.cookie, 'POST', '/api/discover/things', { from: today, to: addDays(today, 13), limit: 30 })).json() as { candidates: { tasteReasons: string[] }[] };
      return r.candidates.filter((c) => c.tasteReasons.includes('you said you would go back')).length;
    };
    await say('would-return');
    expect(marks()).toEqual(['return']);
    expect(await goBack()).toBeGreaterThan(0);
    await act(kit.cookie, { action: 'learning-off' });
    expect(await goBack()).toBe(0);
    const been = async () => ((await send(kit.cookie, 'POST', '/api/discover/plans/preview', { request: { ...freeDay(37).request, modes: ['been-there-before'] } })).json() as Plan).options.length;
    expect(await been()).toBe(1); // asked for, so their own mark is used
    await say('never-suggest-again');
    expect(marks()).toEqual(['never']);
    await say('liked-it'); // changed their mind: the "never" goes, and going alone records nothing
    expect(marks()).toEqual([]);
    await say('been-before');
    expect(marks()).toEqual(['been']);
    await say('would-return');
    expect(marks()).toEqual(['return']);
    expect(await goBack()).toBe(0);
  });

  it('does not say "you enjoy" to someone who is not going', async () => {
    const sol = await t.addMember({ name: 'Sol', role: 'adult' });
    await send(sol.cookie, 'PUT', '/api/discover/taste', { explicit: { interests: ['wildlife', 'walks', 'history', 'museums', 'art', 'beach', 'parks', 'food', 'theatre', 'farms', 'markets', 'swimming', 'views', 'woodland'] } });
    const p = (await t.api('POST', '/api/discover/plans/preview', { request: { ...freeDay(38).request, memberIds: [sol.member.id] } })).body as Plan;
    expect(p.options.length).toBeGreaterThan(0);
    for (const o of p.options) {
      expect(o.reason).not.toMatch(/enjoy/);
      expect(o.reasonFromTaste).toBe(false);
    }
    const theirs = (await send(sol.cookie, 'POST', '/api/discover/plans/preview', { request: { ...freeDay(38).request, memberIds: [sol.member.id] } })).json() as Plan;
    expect(theirs.options.some((o) => /enjoy/.test(o.reason))).toBe(true);
  });
});

describe('going back to the usual start and way of getting there', () => {
  const change = async (p: Plan, request: object) => ((await t.api('POST', `/api/discover/plans/${p.id}/edit`, { kind: 'request', version: p.version, request })).body as PlanEditResult).plan;

  it('takes null as home and the usual transport', async () => {
    const origin = { kind: 'area', label: 'Truro', latitude: 50.26, longitude: -5.05, tripId: null };
    let p = (await t.api('POST', '/api/discover/plans', { request: { ...freeDay(39).request, origin, transport: 'cycle' } })).body as Plan;
    expect(p.request).toMatchObject({ origin: { label: 'Truro' }, transport: 'cycle' });
    p = await change(p, { origin: null, transport: null });
    expect(p.request).toMatchObject({ origin: { kind: 'home', label: 'Blackpool' }, transport: 'car' });
    expect(p.assumptions.find((a) => a.key === 'origin')!.source).toBe('settings');
    expect(p.assumptions.find((a) => a.key === 'transport')!.source).toBe('default');
  });

  it('looks home up again for a plan saved before home was set', async () => {
    let p = (await t.api('POST', '/api/discover/plans', freeDay(40))).body as Plan;
    t.app.db.prepare("UPDATE planner_plans SET request = json_set(request, '$.origin', json(?)) WHERE id = ?").run(JSON.stringify({ kind: 'area', label: 'Not set', latitude: 0, longitude: 0, tripId: null }), p.id);
    p = await change(p, { budgetMinor: 9000 });
    expect(p.request.origin.label).toBe('Blackpool');
  });
});
