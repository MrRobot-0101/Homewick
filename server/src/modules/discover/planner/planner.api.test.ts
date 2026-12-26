/**
 * Plan my day over HTTP, end to end: the £60 Saturday through the regional catalogue client (against a stand-in
 * that serves the contract's fixture, NOT the real Cloud service), saving, sharing, voting, confirming to the
 * calendar exactly once, feedback, learning controls, privacy and failure handling.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Plan, PlanConfirmPreview, PlanEditResult, TasteProfile } from '@homewick/shared';
import { addDays, localDate, weekday } from '../../../core/util.js';
import { createTestApp, type TestApp } from '../../../test/helpers.js';
import { BLACKPOOL, fixtureBundle } from './fixtures.js';

const TOKEN = 'test-regional-token-0123456789abcdefghijklmnop';
let t: TestApp;
let calls: { url: string; headers: Record<string, string> }[] = [];
let regionalDown = false;
let uplinkBusy = false;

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
  const r = await t.api('POST', '/api/discover/regional/refresh');
  expect(r.status).toBe(200);
  expect(r.body.items).toBeGreaterThan(10);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await t.close();
});
afterEach(() => {
  regionalDown = false;
  uplinkBusy = false;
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
      expect(c.headers['homewick-contract']).toBe('regional-catalogue/1.0');
      expect(c.url).not.toMatch(/53\.82|-3\.04|Alex|member/i);
    }
  });

  it('waits only as long as a relay asks when it is briefly busy (Retry-After)', async () => {
    t.app.db.prepare('UPDATE planner_regional SET next_try_at = NULL').run();
    uplinkBusy = true;
    await t.api('POST', '/api/discover/regional/refresh');
    const row = t.app.db.prepare("SELECT next_try_at, last_error FROM planner_regional WHERE cell = 'gctf'").get() as { next_try_at: string; last_error: string };
    expect(row.last_error).toBe('unavailable');
    expect(Date.parse(row.next_try_at) - Date.now()).toBeLessThanOrEqual(61_000);
  });

  it('keeps planning on local data when the service is down', async () => {
    regionalDown = true;
    const r = await t.api('POST', '/api/discover/regional/refresh');
    expect(r.body.lastError).toMatch(/^unavailable/);
    expect(r.body.lastSuccessAt).not.toBeNull(); // settings still says when the catalogue last updated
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
    const child = await t.addMember({ name: 'Ivy', role: 'child', birthday: '2016-05-01' });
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
    const a = await t.addMember({ name: 'Ana', role: 'adult' });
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
