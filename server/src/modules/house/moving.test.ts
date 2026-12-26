/**
 * Moving house mode and quote comparisons: the dated plan, its agenda entries and reminders, the
 * hand-over to "Getting settled", the change-of-address list, quotes over a contract, and privacy
 * (grown-ups only; children and the wall display see only what the family chose to share).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgendaItem, CostItem, HouseChecklistItem, HouseProject, HouseSummary, MoveFamilyView, MoveView, MovingState, SearchResults } from '@homewick/shared';
import { createTestApp, type TestApp, withoutIdsOrTimes } from '../../test/helpers.js';
import { moneyState } from '../money/store.js';
import { renewalsState } from '../renewals/state.js';
import { houseCtx } from './common.js';
import { addDaysTo, anchorDate, stageOf } from './moving.js';
import { compareQuotes, quoteTotals } from './projects.js';

// Monday 7 December 2026, 10:00 in London (GMT).
const NOW = '2026-12-07T10:00:00.000Z';
const TODAY = '2026-12-07';
const plus = (days: number) => addDaysTo(TODAY, days);

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
async function as<T = any>(t: TestApp, cookie: string, method: Method, url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T };
}

async function displayCookie(t: TestApp): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

const moveAgenda = (t: TestApp, from = TODAY, to = plus(200)): AgendaItem[] => t.app.registry.allAgenda(from, to).filter((a) => a.id.startsWith('move-step:'));
const step = (m: MoveView, key: string) => m.steps.find((s) => s.key === key)!;

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  const now = () => new Date(NOW);
  houseCtx(t.app).now = now;
  moneyState(t.app).now = now;
  renewalsState(t.app).now = now;
});
afterEach(async () => {
  await t.close();
});

async function startMove(body: Record<string, unknown> = {}): Promise<MoveView> {
  const res = await t.api<MoveView>('POST', '/api/house/moving', { kind: 'buying', offerDate: plus(-10), movingDay: plus(60), newAddress: '12 Elm Row, Larkmoor', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

/* ───────────────────────────────── Pure helpers ───────────────────────────────── */

describe('quote maths', () => {
  it('adds a regular charge over the contract and averages it per month', () => {
    expect(quoteTotals(1200, null, 'month', null)).toEqual({ termTotal: 1200, averageMonthly: null, termAssumed: false });
    expect(quoteTotals(30, 25, 'month', 24)).toEqual({ termTotal: 630, averageMonthly: 26.25, termAssumed: false });
    expect(quoteTotals(0, 360, 'year', 24)).toEqual({ termTotal: 720, averageMonthly: 30, termAssumed: false });
    // A monthly charge with no contract length is counted for a year, and says so.
    expect(quoteTotals(0, 20, 'month', null)).toEqual({ termTotal: 240, averageMonthly: 20, termAssumed: true });
    expect(quoteTotals(300, null, 'month', 12)).toEqual({ termTotal: 300, averageMonthly: 25, termAssumed: false });
  });

  it('compares one-off prices on the total and contracts on the average a month', () => {
    const q = (id: string, termTotal: number, averageMonthly: number | null, regular: number | null = null, accepted = false) => ({ id, termTotal, averageMonthly, regular, accepted });
    expect(compareQuotes([])).toBeNull();
    expect(compareQuotes([q('a', 1450, null), q('b', 1200, null), q('c', 1600, null, null, true)])).toMatchObject({ basis: 'total', cheapestId: 'b', chosenId: 'c', spread: 400 });
    // £28 a month for 12 months beats £25 a month for 24 months with a £150 set-up fee.
    const fair = compareQuotes([q('long', 750, 31.25, 25), q('short', 336, 28, 28)]);
    expect(fair).toMatchObject({ basis: 'monthly', cheapestId: 'short', chosenId: null, spread: 3.25 });
    // A one-off with no length cannot be averaged: left out, and the note says so.
    const gap = compareQuotes([q('a', 300, 25, 25), q('b', 280, null)]);
    expect(gap).toMatchObject({ basis: 'monthly', cheapestId: 'a', spread: null });
    expect(gap!.note).toMatch(/left out/);
  });

  it('dates the plan from the move', () => {
    const dates = { offerDate: '2026-12-01', exchangeDate: null, movingDay: '2027-02-15' };
    expect(anchorDate('offer', dates)).toBe('2026-12-01');
    expect(anchorDate('exchange', dates)).toBe('2027-02-01'); // two weeks before moving day until it is known
    expect(anchorDate('exchange', { ...dates, exchangeDate: '2027-02-08' })).toBe('2027-02-08');
    expect(anchorDate('moving', { ...dates, movingDay: null })).toBeNull();
    expect(stageOf('2027-02-14', '2027-02-15')).toBe('ready');
    expect(stageOf('2027-02-15', '2027-02-15')).toBe('day');
    expect(stageOf('2027-02-20', '2027-02-15')).toBe('after');
  });
});

/* ───────────────────────────────── The plan ───────────────────────────────── */

describe('moving house mode', () => {
  it('starts a dated plan from offer to settled in, one move at a time', async () => {
    expect((await t.api<MovingState>('GET', '/api/house/moving')).body).toEqual({ move: null, finished: [] });
    const move = await startMove();
    expect(move).toMatchObject({ kind: 'buying', status: 'active', movingDay: plus(60), daysLeft: 60, newAddress: '12 Elm Row, Larkmoor' });
    const keys = move.steps.map((s) => s.key);
    for (const k of ['solicitor', 'survey', 'mortgage-offer', 'exchange', 'buildings-insurance', 'removals', 'moving-day', 'meter-readings', 'council-tax', 'address']) expect(keys).toContain(k);
    expect(step(move, 'solicitor')).toMatchObject({ dueDate: plus(-7), stage: 'legal', quoteJob: 'conveyancing', done: false });
    expect(step(move, 'exchange').dueDate).toBe(plus(46));
    expect(step(move, 'moving-day')).toMatchObject({ dueDate: plus(60), stage: 'day', family: true });
    expect(step(move, 'meter-readings')).toMatchObject({ dueDate: plus(60), checklistId: 'meter-readings', url: '/house/utilities?tab=meters' });
    // Soonest first.
    const dated = move.steps.filter((s) => s.dueDate).map((s) => s.dueDate!);
    expect(dated).toEqual([...dated].sort());
    expect(move.next?.key).toBe('solicitor');

    const again = await t.api('POST', '/api/house/moving', { kind: 'renting' });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('move_exists');
  });

  it('renting gets its own plan, with no exchange', async () => {
    const move = await startMove({ kind: 'renting', exchangeDate: plus(40) });
    expect(move.exchangeDate).toBeNull();
    const keys = move.steps.map((s) => s.key);
    expect(keys).toEqual(expect.arrayContaining(['referencing', 'tenancy', 'deposit', 'notice', 'check-in', 'old-deposit']));
    expect(keys).not.toContain('exchange');
    expect(keys).not.toContain('solicitor');
  });

  it('refuses dates that do not make sense', async () => {
    expect((await t.api('POST', '/api/house/moving', { kind: 'buying', offerDate: plus(10), movingDay: plus(5) })).status).toBe(400);
    expect((await t.api('POST', '/api/house/moving', { kind: 'buying', exchangeDate: plus(20), movingDay: plus(5) })).status).toBe(400);
    expect((await t.api('POST', '/api/house/moving', { kind: 'moving' })).status).toBe(400);
  });

  it('moves the plan when completion slips, but leaves dates set by hand', async () => {
    let move = await startMove();
    const removals = step(move, 'removals');
    move = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}/steps/${removals.id}`, { dueDate: plus(20) })).body;
    expect(step(move, 'removals')).toMatchObject({ dueDate: plus(20), dateFixed: true });

    // Moving the moving-day step moves the move itself, and everything dated from it.
    move = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}/steps/${step(move, 'moving-day').id}`, { dueDate: plus(74) })).body;
    expect(move.movingDay).toBe(plus(74));
    expect(step(move, 'pack').dueDate).toBe(plus(60));
    expect(step(move, 'exchange').dueDate).toBe(plus(60));
    expect(step(move, 'removals').dueDate).toBe(plus(20));
    // Back to the worked-out date.
    move = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}/steps/${removals.id}`, { dueDate: null })).body;
    expect(step(move, 'removals')).toMatchObject({ dueDate: plus(46), dateFixed: false });
    // Exchange known: buildings insurance is dated from it.
    move = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}`, { exchangeDate: plus(50) })).body;
    expect(step(move, 'buildings-insurance').dueDate).toBe(plus(47));
  });

  it('keeps steps of the family’s own, and lets any step be ticked or removed', async () => {
    let move = await startMove();
    move = (await t.api<MoveView>('POST', `/api/house/moving/${move.id}/steps`, { title: 'Book the van for the shed', dueDate: plus(65), family: true })).body;
    const mine = move.steps.find((s) => s.custom)!;
    expect(mine).toMatchObject({ title: 'Book the van for the shed', dueDate: plus(65), stage: 'after', family: true, dateFixed: true, remindDaysBefore: [1] });
    move = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}/steps/${step(move, 'survey').id}`, { done: true, notes: 'Level 2 booked' })).body;
    expect(step(move, 'survey')).toMatchObject({ done: true, notes: 'Level 2 booked' });
    expect(move.progress.done).toBe(1);
    move = (await t.api<MoveView>('DELETE', `/api/house/moving/${move.id}/steps/${mine.id}`)).body;
    expect(move.steps.some((s) => s.custom)).toBe(false);
    expect((await t.api('DELETE', `/api/house/moving/${move.id}/steps/${mine.id}`)).status).toBe(404);
  });

  it('shares ticks with “Getting settled” instead of keeping a second list', async () => {
    // Ticked years ago, in the old home: it does not count for this move.
    t.app.db.prepare("INSERT INTO house_checklist (id, title, custom, done_at, created_at) VALUES ('council-tax', '', 0, '2022-01-01T10:00:00.000Z', '2022-01-01T10:00:00.000Z')").run();
    let move = await startMove();
    expect(step(move, 'council-tax').done).toBe(false);

    move = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}/steps/${step(move, 'meter-readings').id}`, { done: true })).body;
    expect(step(move, 'meter-readings').done).toBe(true);
    const checklist = (await t.api<HouseChecklistItem[]>('GET', '/api/house/checklist')).body;
    expect(checklist.find((c) => c.id === 'meter-readings')!.done).toBe(true);

    // And the other way round.
    await t.api('PATCH', '/api/house/checklist/redirect-post', { done: true });
    move = (await t.api<MovingState>('GET', '/api/house/moving')).body.move!;
    expect(step(move, 'redirect-post').done).toBe(true);
  });

  it('finishes into the “Getting settled” checklist for the new home', async () => {
    await t.api('PATCH', '/api/house/settings', { checklistDismissed: true, movedInOn: '2021-06-01' });
    t.app.db.prepare("INSERT INTO house_checklist (id, title, custom, done_at, created_at) VALUES ('locks', '', 0, '2021-06-03T10:00:00.000Z', '2021-06-03T10:00:00.000Z')").run();
    const move = await startMove({ movingDay: plus(-1), offerDate: plus(-70) });
    await t.api('PATCH', `/api/house/moving/${move.id}/steps/${step(move, 'meter-readings').id}`, { done: true });

    const done = await t.api<MovingState>('POST', `/api/house/moving/${move.id}/finish`, {});
    expect(done.status).toBe(200);
    expect(done.body.move).toBeNull();
    expect(done.body.finished[0]).toMatchObject({ id: move.id, status: 'finished', movedInOn: plus(-1) });

    const settings = (await t.api('GET', '/api/house/settings')).body;
    expect(settings).toMatchObject({ movedInOn: plus(-1), checklistDismissed: false });
    const checklist = (await t.api<HouseChecklistItem[]>('GET', '/api/house/checklist')).body;
    expect(checklist.find((c) => c.id === 'meter-readings')!.done).toBe(true); // done during the move
    expect(checklist.find((c) => c.id === 'locks')!.done).toBe(false); // the old home's
    // A finished move cannot be changed, and a new one can begin.
    expect((await t.api('PATCH', `/api/house/moving/${move.id}`, { notes: 'x' })).status).toBe(409);
    expect(moveAgenda(t, plus(-30), plus(30))).toEqual([]);
    await startMove();
  });

  it('can be switched off and on, and deleted and put back', async () => {
    const move = await startMove();
    expect(moveAgenda(t).length).toBeGreaterThan(5);
    let off = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}`, { active: false })).body;
    expect(off.status).toBe('paused');
    expect(moveAgenda(t)).toEqual([]);
    expect((await t.api<HouseSummary>('GET', '/api/house/summary')).body.moving).toMatchObject({ id: move.id, active: false });
    off = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}`, { active: true })).body;
    expect(off.status).toBe('active');
    expect(moveAgenda(t).length).toBeGreaterThan(5);

    expect((await t.api('DELETE', `/api/house/moving/${move.id}`)).status).toBe(200);
    expect((await t.api<MovingState>('GET', '/api/house/moving')).body.move).toBeNull();
    expect(moveAgenda(t)).toEqual([]);
    const trashed = (await t.api<{ id: string; recordType: string }[]>('GET', '/api/trash')).body.find((d) => d.recordType === 'house.move')!;
    expect((await t.api('POST', `/api/trash/${trashed.id}/restore`)).status).toBe(200);
    const back = (await t.api<MovingState>('GET', '/api/house/moving')).body.move!;
    expect(back.id).toBe(move.id);
    expect(back.steps).toHaveLength(move.steps.length);
  });

  it('keeps every ticked step when the plan is paused, and puts none of it on the overview or agenda while paused', async () => {
    let move = await startMove();
    const survey = step(move, 'survey');
    move = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}/steps/${survey.id}`, { done: true, notes: 'Level 2 booked' })).body;
    const doneBefore = move.steps.filter((s) => s.done).map((s) => s.id);
    expect(doneBefore).toContain(survey.id);

    move = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}`, { active: false })).body;
    expect(move.status).toBe('paused');
    const summary = (await t.api<HouseSummary>('GET', '/api/house/summary')).body;
    expect(summary.attention.some((a) => a.kind === 'moving')).toBe(false);
    expect(summary.moving).toMatchObject({ active: false, done: doneBefore.length });

    // Still there after a fresh read, and after switching back on.
    expect((await t.api<MovingState>('GET', '/api/house/moving')).body.move!.steps.filter((s) => s.done).map((s) => s.id)).toEqual(doneBefore);
    move = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}`, { active: true })).body;
    expect(move.steps.filter((s) => s.done).map((s) => s.id)).toEqual(doneBefore);
    expect(step(move, 'survey').notes).toBe('Level 2 booked');
  });

  it('shows what is late or due this week on the Our home overview', async () => {
    const move = await startMove({ offerDate: plus(-20) });
    const s = (await t.api<HouseSummary>('GET', '/api/house/summary')).body;
    expect(s.moving).toMatchObject({ id: move.id, active: true, movingDay: plus(60), daysLeft: 60, done: 0 });
    const solicitor = s.attention.find((a) => a.id === `move:${step(move, 'solicitor').id}`);
    expect(solicitor).toMatchObject({ kind: 'moving', severity: 'overdue', url: '/house/moving' });
  });

  it('is switched off with Our home', async () => {
    await startMove();
    await t.api('PATCH', '/api/settings', { disabledModules: ['house'] });
    expect((await t.api('GET', '/api/house/moving')).status).toBe(404);
    expect(moveAgenda(t)).toEqual([]);
  });
});

/* ───────────────────────────── Agenda and reminders ───────────────────────────── */

describe('the agenda', () => {
  it('puts every dated step on the agenda with its reminders, for grown-ups only by default', async () => {
    const move = await startMove();
    const items = moveAgenda(t);
    const undated = move.steps.filter((s) => s.dueDate && s.dueDate >= TODAY && !s.done);
    expect(items).toHaveLength(undated.length);
    const day = items.find((i) => i.title === 'Completion and moving day')!;
    expect(day).toMatchObject({ module: 'house', date: plus(60), remindDaysBefore: [7, 1], adultOnly: true, hiddenFrom: [], notifyKind: 'house', detail: 'Moving house' });
    expect(items.every((i) => i.adultOnly)).toBe(true);
    // Nothing on the agenda says where the family is going.
    expect(JSON.stringify(items)).not.toContain('Elm Row');
    // A step that is done drops off.
    await t.api('PATCH', `/api/house/moving/${move.id}/steps/${step(move, 'removals').id}`, { done: true });
    expect(moveAgenda(t).some((i) => i.title === 'Book the removals')).toBe(false);
  });

  it('reminds the right people on the right day', async () => {
    const kid = await t.addMember({ name: 'Mia', role: 'child' });
    const send = vi.fn(async (_input: { title: string; memberIds?: string[] }) => undefined);
    t.app.services.notify = { send: send as never };
    await startMove({ movingDay: plus(7), offerDate: plus(-60), shareWithFamily: true });
    await t.app.registry.sendDueReminders(new Date(NOW));
    const day = send.mock.calls.map((c) => c[0]).find((n) => n.title === '🏡 Completion and moving day')!;
    expect(day).toBeDefined();
    expect(day.memberIds).toEqual(expect.arrayContaining([t.admin.id, kid.member.id]));
    const insurance = send.mock.calls.map((c) => c[0]).find((n) => n.title.includes('Buildings insurance'));
    if (insurance) expect(insurance.memberIds).not.toContain(kid.member.id);
  });

  it('shares only the family steps with children and the wall display, once the family says so', async () => {
    const kid = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    const range = `/api/agenda?from=${TODAY}&to=${plus(90)}`;
    const move = await startMove();
    const moves = (items: AgendaItem[]) => items.filter((i) => i.id.startsWith('move-step:'));
    expect(moves((await as<AgendaItem[]>(t, kid.cookie, 'GET', range)).body)).toEqual([]);
    expect(moves((await as<AgendaItem[]>(t, display, 'GET', range)).body)).toEqual([]);
    expect((await as(t, kid.cookie, 'GET', '/api/house/moving/family')).status).toBe(404);

    await t.api('PATCH', `/api/house/moving/${move.id}`, { shareWithFamily: true });
    for (const cookie of [kid.cookie, display]) {
      const seen = moves((await as<AgendaItem[]>(t, cookie, 'GET', range)).body);
      expect(seen.map((i) => i.title).sort()).toEqual(['Completion and moving day', 'Start packing, room by room']);
      expect(seen.every((i) => i.url === '/house/moving/family')).toBe(true);
      const family = (await as<MoveFamilyView>(t, cookie, 'GET', '/api/house/moving/family')).body;
      expect(family).toMatchObject({ movingDay: plus(60), daysLeft: 60 });
      expect(family.steps.map((s) => s.title)).toEqual(['Start packing, room by room', 'Completion and moving day']);
      const text = JSON.stringify(family);
      expect(text).not.toContain('Elm Row');
      expect(text).not.toContain('£');
      expect(Object.keys(family.steps[0]!).sort()).toEqual(['done', 'dueDate', 'id', 'title']);
    }
    // Grown-ups still see everything.
    expect(moves((await t.api<AgendaItem[]>('GET', range)).body).length).toBeGreaterThan(2);
    // Switched off: nothing for anyone.
    await t.api('PATCH', `/api/house/moving/${move.id}`, { active: false });
    expect((await as(t, kid.cookie, 'GET', '/api/house/moving/family')).status).toBe(404);
  });
});

/* ───────────────────────────────── Quotes ───────────────────────────────── */

describe('quotes for the move', () => {
  async function job(moveId: string, jobKind: string, name: string): Promise<HouseProject> {
    const res = await t.api<HouseProject>('POST', '/api/house/projects', { name, jobKind, moveId, status: 'planning', targetDate: plus(60) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  }

  it('compares quotes side by side over the contract and lets the family choose one', async () => {
    const move = await startMove();
    let broadband = await job(move.id, 'broadband', 'Broadband');
    expect(broadband).toMatchObject({ jobKind: 'broadband', moveId: move.id, comparison: null });
    const add = async (body: Record<string, unknown>) => (broadband = (await t.api<HouseProject>('POST', `/api/house/projects/${broadband.id}/quotes`, body)).body);
    await add({ from: 'Fibre One', amount: 150, regular: 25, termMonths: 24, validUntil: plus(10) });
    await add({ from: 'Speedy Net', amount: 0, regular: 28, regularPeriod: 'month', termMonths: 12 });
    await add({ from: 'Yearly Co', amount: 0, regular: 330, regularPeriod: 'year', termMonths: 12 });
    const by = (from: string) => broadband.quotes.find((q) => q.from === from)!;
    expect(by('Fibre One')).toMatchObject({ termTotal: 750, averageMonthly: 31.25, regular: 25, regularPeriod: 'month', termMonths: 24, validUntil: plus(10) });
    expect(by('Yearly Co')).toMatchObject({ termTotal: 330, averageMonthly: 27.5 });
    expect(broadband.comparison).toMatchObject({ basis: 'monthly', cheapestId: by('Yearly Co').id, chosenId: null, spread: 3.75 });

    // A price that runs out is on the agenda while nothing is chosen.
    const expiry = () => t.app.registry.allAgenda(TODAY, plus(30)).filter((a) => a.id.startsWith('quote-valid:'));
    expect(expiry()).toMatchObject([{ date: plus(10), title: 'Fibre One: price runs out', adultOnly: true, remindDaysBefore: [3] }]);

    broadband = (await t.api<HouseProject>('POST', `/api/house/projects/${broadband.id}/quotes/${by('Speedy Net').id}/choose`)).body;
    expect(broadband.quotes.filter((q) => q.accepted).map((q) => q.from)).toEqual(['Speedy Net']);
    expect(broadband).toMatchObject({ status: 'quoted', comparison: { chosenId: by('Speedy Net').id } });
    broadband = (await t.api<HouseProject>('POST', `/api/house/projects/${broadband.id}/quotes/${by('Fibre One').id}/choose`)).body;
    expect(broadband.quotes.filter((q) => q.accepted).map((q) => q.from)).toEqual(['Fibre One']);
    expect(expiry()).toEqual([]);

    const view = (await t.api<MovingState>('GET', '/api/house/moving')).body.move!;
    expect(view.jobs).toEqual([
      { projectId: broadband.id, name: 'Broadband', jobKind: 'broadband', quotes: 3, basis: 'monthly', cheapest: { from: 'Yearly Co', termTotal: 330, averageMonthly: 27.5 }, chosen: { from: 'Fibre One', termTotal: 750, averageMonthly: 31.25 } },
    ]);
  });

  it('counts only the one-off part of a chosen quote as planned spending, and only for grown-ups', async () => {
    const move = await startMove();
    let removals = await job(move.id, 'removals', 'Removals');
    removals = (await t.api<HouseProject>('POST', `/api/house/projects/${removals.id}/quotes`, { from: 'Larkmoor Removals', amount: 1450 })).body;
    removals = (await t.api<HouseProject>('POST', `/api/house/projects/${removals.id}/quotes`, { from: 'Two Vans', amount: 1200 })).body;
    const cost = (): CostItem | undefined => t.app.registry.allCosts().find((c) => c.id === `project:${removals.id}`);
    expect(cost()).toBeUndefined(); // nothing chosen yet
    await t.api('POST', `/api/house/projects/${removals.id}/quotes/${removals.quotes.find((q) => q.from === 'Two Vans')!.id}/choose`);
    expect(cost()).toMatchObject({ amount: 1200, kind: 'planned', frequency: 'one-off', nextDue: plus(60) });

    let broadband = await job(move.id, 'broadband', 'Broadband');
    broadband = (await t.api<HouseProject>('POST', `/api/house/projects/${broadband.id}/quotes`, { from: 'Fibre One', amount: 0, regular: 25, termMonths: 24 })).body;
    await t.api('POST', `/api/house/projects/${broadband.id}/quotes/${broadband.quotes[0]!.id}/choose`);
    expect(t.app.registry.allCosts().find((c) => c.id === `project:${broadband.id}`)).toBeUndefined();

    // A comparison does not put its own dates on the agenda: the move's steps do that.
    expect(t.app.registry.allAgenda(TODAY, plus(90)).filter((a) => a.id.includes(removals.id))).toEqual([]);

    const kid = await t.addMember({ name: 'Mia', role: 'child' });
    expect((await as(t, kid.cookie, 'GET', '/api/costs')).status).toBe(403);
    expect((await as(t, kid.cookie, 'GET', `/api/house/projects/${removals.id}`)).status).toBe(403);
  });

  it('keeps one winner in a comparison however a quote is chosen, but lets an ordinary project accept several', async () => {
    const move = await startMove();
    let removals = await job(move.id, 'removals', 'Removals');
    const url = `/api/house/projects/${removals.id}/quotes`;
    removals = (await t.api<HouseProject>('POST', url, { from: 'Larkmoor Removals', amount: 1450, accepted: true })).body;
    removals = (await t.api<HouseProject>('POST', url, { from: 'Two Vans', amount: 1200 })).body;
    const twoVans = removals.quotes.find((q) => q.from === 'Two Vans')!;
    removals = (await t.api<HouseProject>('PATCH', `${url}/${twoVans.id}`, { accepted: true })).body;
    expect(removals.quotes.filter((q) => q.accepted).map((q) => q.from)).toEqual(['Two Vans']);
    expect(removals.comparison).toMatchObject({ chosenId: twoVans.id });
    removals = (await t.api<HouseProject>('POST', url, { from: 'Three Vans', amount: 1300, accepted: true })).body;
    expect(removals.quotes.filter((q) => q.accepted).map((q) => q.from)).toEqual(['Three Vans']);
    expect(t.app.registry.allCosts().find((c) => c.id === `project:${removals.id}`)).toMatchObject({ amount: 1300 });

    let kitchen = (await t.api<HouseProject>('POST', '/api/house/projects', { name: 'Kitchen', status: 'planning' })).body;
    kitchen = (await t.api<HouseProject>('POST', `/api/house/projects/${kitchen.id}/quotes`, { from: 'Joiner', amount: 900, accepted: true })).body;
    kitchen = (await t.api<HouseProject>('POST', `/api/house/projects/${kitchen.id}/quotes`, { from: 'Electrician', amount: 400, accepted: true })).body;
    expect(kitchen.quotes.filter((q) => q.accepted)).toHaveLength(2);
  });

  it('moves planned spending with moving day, and keeps quote reminders quiet while the move is switched off', async () => {
    const move = await startMove();
    let removals = await job(move.id, 'removals', 'Removals');
    removals = (await t.api<HouseProject>('POST', `/api/house/projects/${removals.id}/quotes`, { from: 'Two Vans', amount: 1200, accepted: true })).body;
    const handSet = (await t.api<HouseProject>('POST', '/api/house/projects', { name: 'Conveyancing', jobKind: 'conveyancing', moveId: move.id, status: 'planning', targetDate: plus(30) })).body;
    await t.api('PATCH', `/api/house/moving/${move.id}`, { movingDay: plus(75) });
    expect(t.app.registry.allCosts().find((c) => c.id === `project:${removals.id}`)).toMatchObject({ nextDue: plus(75) });
    expect((await t.api<HouseProject>('GET', `/api/house/projects/${handSet.id}`)).body.targetDate).toBe(plus(30));

    let broadband = await job(move.id, 'broadband', 'Broadband');
    broadband = (await t.api<HouseProject>('POST', `/api/house/projects/${broadband.id}/quotes`, { from: 'Fibre One', amount: 150, validUntil: plus(10) })).body;
    const expiry = () => t.app.registry.allAgenda(TODAY, plus(30)).filter((a) => a.id.startsWith('quote-valid:'));
    expect(expiry()).toHaveLength(1);
    await t.api('PATCH', `/api/house/moving/${move.id}`, { active: false });
    expect(expiry()).toEqual([]);
    await t.api('PATCH', `/api/house/moving/${move.id}`, { active: true });
    expect(expiry()).toHaveLength(1);
  });

  it('moves planned spending, and tells Money, when moving day is changed on its step in the plan', async () => {
    let move = await startMove();
    let removals = await job(move.id, 'removals', 'Removals');
    removals = (await t.api<HouseProject>('POST', `/api/house/projects/${removals.id}/quotes`, { from: 'Two Vans', amount: 1200, accepted: true })).body;
    const publish = vi.spyOn(t.app.bus, 'publish');
    const topics = () => publish.mock.calls.map((c) => c[0] as string);
    const due = () => t.app.registry.allCosts().find((c) => c.id === `project:${removals.id}`)?.nextDue;

    move = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}/steps/${step(move, 'moving-day').id}`, { dueDate: plus(75) })).body;
    expect(move.movingDay).toBe(plus(75));
    expect(due()).toBe(plus(75));
    expect(topics()).toContain('money');
    const log = (await t.api<{ entries: { summary: string }[] }>('GET', '/api/activity')).body.entries.map((a) => a.summary);
    expect(log.some((s) => s.includes('changed moving day'))).toBe(true);

    // A later change in "Dates and details" still finds it.
    publish.mockClear();
    await t.api('PATCH', `/api/house/moving/${move.id}`, { movingDay: plus(90) });
    expect(due()).toBe(plus(90));
    expect(topics()).toContain('money');
    // Nothing Money adds up changed: it is not told.
    publish.mockClear();
    await t.api('PATCH', `/api/house/moving/${move.id}`, { notes: 'Ask about the piano' });
    expect(topics()).not.toContain('money');
  });

  it('refuses a move that does not exist and keeps old quotes reading as before', async () => {
    expect((await t.api('POST', '/api/house/projects', { name: 'Removals', jobKind: 'removals', moveId: 'nope' })).status).toBe(400);
    expect((await t.api('POST', '/api/house/projects', { name: 'Removals', jobKind: 'van-hire' })).status).toBe(400);
    const p = (await t.api<HouseProject>('POST', '/api/house/projects', { name: 'Bathroom' })).body;
    const q = (await t.api<HouseProject>('POST', `/api/house/projects/${p.id}/quotes`, { from: 'Mark', amount: 8450 })).body;
    expect(q).toMatchObject({ jobKind: null, moveId: null, comparison: { basis: 'total' } });
    expect(q.quotes[0]).toMatchObject({ amount: 8450, regular: null, termMonths: null, termTotal: 8450, averageMonthly: null, termAssumed: false });
    expect((await t.api('POST', `/api/house/projects/${p.id}/quotes`, { amount: 10, termMonths: 0 })).status).toBe(400);
  });
});

/* ───────────────────────────── Change of address ───────────────────────────── */

describe('the change-of-address list', () => {
  it('is built from the providers in Our home, Renewals and Money, once each', async () => {
    await t.api('POST', '/api/house/utilities', { kind: 'energy', supplier: 'Octopus Energy' });
    await t.api('POST', '/api/house/mortgage/parts', { lender: 'Nationwide' });
    await t.api('POST', '/api/renewals', { kind: 'car-insurance', title: 'Car insurance', renewalDate: plus(90), provider: 'Admiral' });
    await t.api('POST', '/api/renewals', { kind: 'energy', title: 'Energy deal', renewalDate: plus(120), provider: 'octopus  energy' });
    await t.api('POST', '/api/renewals', { kind: 'mot', title: 'MOT', renewalDate: plus(40), provider: 'Kwik Garage' });
    await t.api('POST', '/api/money/payments', { name: 'Larkmoor Leisure gym', amount: 32 });
    await t.api('POST', '/api/money/payments', { name: 'Pocket money', kind: 'standing-order', amount: 5 });
    await t.api('POST', '/api/renewals', { kind: 'other', title: 'TV licence', renewalDate: plus(200), provider: 'TV Licensing' });
    let move = await startMove();
    const names = move.addresses.map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['Octopus Energy', 'Nationwide', 'Admiral', 'Larkmoor Leisure gym', 'DVLA', 'Your bank or building society']));
    expect(names).not.toContain('Kwik Garage');
    // Money the family sends (a standing order) is not someone to tell; a usual suspect already recorded appears once.
    expect(names).not.toContain('Pocket money');
    expect(names.filter((n) => n === 'TV Licensing')).toHaveLength(1);
    expect(move.addresses.find((a) => a.name === 'TV Licensing')!.sources.map((s) => s.area).sort()).toEqual(['renewals', 'suggested']);
    const octopus = move.addresses.find((a) => a.key === 'octopus energy')!;
    expect(octopus.sources.map((s) => s.area).sort()).toEqual(['house', 'renewals']);
    // No amounts, ever. (Links are left out of the check: they carry random record IDs, which can contain "32".)
    const shown = move.addresses.map((a) => ({ ...a, sources: a.sources.map((s) => ({ area: s.area, label: s.label })) }));
    expect(withoutIdsOrTimes(JSON.stringify(shown))).not.toMatch(/£|32|amount/i);

    move = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}/addresses/${encodeURIComponent(octopus.key)}`, { done: true })).body;
    move = (await t.api<MoveView>('PATCH', `/api/house/moving/${move.id}/addresses/${encodeURIComponent('suggested:hmrc')}`, { skipped: true })).body;
    move = (await t.api<MoveView>('POST', `/api/house/moving/${move.id}/addresses`, { name: 'Brownies' })).body;
    expect(move.addresses.find((a) => a.key === 'octopus energy')).toMatchObject({ done: true });
    expect(move.addresses.find((a) => a.key === 'suggested:hmrc')).toMatchObject({ skipped: true, done: false });
    const mine = move.addresses.find((a) => a.custom)!;
    expect(mine).toMatchObject({ name: 'Brownies', sources: [{ area: 'custom' }] });
    expect((await t.api('DELETE', `/api/house/moving/${move.id}/addresses/${encodeURIComponent('octopus energy')}`)).status).toBe(404);
    expect((await t.api('DELETE', `/api/house/moving/${move.id}/addresses/${encodeURIComponent(mine.key)}`)).status).toBe(200);
    expect((await t.api('PATCH', `/api/house/moving/${move.id}/addresses/nobody`, { done: true })).status).toBe(404);

    // Areas that are switched off add nothing.
    await t.api('PATCH', '/api/settings', { disabledModules: ['money', 'renewals'] });
    move = (await t.api<MovingState>('GET', '/api/house/moving')).body.move!;
    expect(move.addresses.map((a) => a.name)).not.toContain('Admiral');
    expect(move.addresses.map((a) => a.name)).not.toContain('Larkmoor Leisure gym');
    expect(move.addresses.find((a) => a.key === 'octopus energy')!.sources.map((s) => s.area)).toEqual(['house']);
  });
});

/* ───────────────────────────────── Privacy ───────────────────────────────── */

describe('privacy', () => {
  it('is for grown-ups: children and the wall display cannot read or change the move', async () => {
    const kid = await t.addMember({ name: 'Mia', role: 'child' });
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const display = await displayCookie(t);
    const move = await startMove({ shareWithFamily: true });
    for (const cookie of [kid.cookie, display]) {
      expect((await as(t, cookie, 'GET', '/api/house/moving')).status).toBe(403);
      expect((await as(t, cookie, 'PATCH', `/api/house/moving/${move.id}`, { active: false })).status).toBe(403);
      expect((await as(t, cookie, 'PATCH', `/api/house/moving/${move.id}/steps/${move.steps[0]!.id}`, { done: true })).status).toBe(403);
      expect((await as(t, cookie, 'POST', `/api/house/moving/${move.id}/finish`, {})).status).toBe(403);
      expect((await as(t, cookie, 'POST', '/api/house/projects', { name: 'x', jobKind: 'removals', moveId: move.id })).status).toBe(403);
    }
    // Any grown-up may.
    expect((await as<MovingState>(t, adult.cookie, 'GET', '/api/house/moving')).body.move?.id).toBe(move.id);
  });

  it('is found by grown-ups in search, never by children or the wall display', async () => {
    const kid = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    const move = await startMove({ shareWithFamily: true });
    const removals = (await t.api<HouseProject>('POST', '/api/house/projects', { name: 'Removals', jobKind: 'removals', moveId: move.id })).body;
    await t.api('POST', `/api/house/projects/${removals.id}/quotes`, { from: 'Larkmoor Removals', amount: 1450 });

    const hits = (await t.api<SearchResults>('GET', '/api/search?q=larkmoor')).body.hits;
    expect(hits.find((h) => h.type === 'quote')).toMatchObject({ module: 'house', title: 'Larkmoor Removals', subtitle: 'Quote · Removals', url: `/house/projects/${removals.id}` });
    expect(withoutIdsOrTimes(JSON.stringify(hits))).not.toContain('1450');
    const steps = (await t.api<SearchResults>('GET', '/api/search?q=packing')).body.hits;
    expect(steps.find((h) => h.type === 'move-step')).toMatchObject({ title: 'Start packing, room by room', url: '/house/moving' });
    expect((await t.api<SearchResults>('GET', '/api/search?q=dvla')).body.hits.find((h) => h.type === 'move-address')).toBeDefined();

    expect((await as<SearchResults>(t, kid.cookie, 'GET', '/api/search?q=packing')).body.hits).toEqual([]);
    expect((await as<SearchResults>(t, kid.cookie, 'GET', '/api/search?q=larkmoor')).body.hits).toEqual([]);
    expect((await as(t, display, 'GET', '/api/search?q=packing')).status).toBe(403);
  });

  it('keeps quote files for grown-ups', async () => {
    const kid = await t.addMember({ name: 'Mia', role: 'child' });
    const move = await startMove();
    const p = (await t.api<HouseProject>('POST', '/api/house/projects', { name: 'Survey', jobKind: 'survey', moveId: move.id })).body;
    const quote = (await t.api<HouseProject>('POST', `/api/house/projects/${p.id}/quotes`, { from: 'RICS Surveyors', amount: 650 })).body.quotes[0]!;
    const b = '----moving';
    const payload = Buffer.concat([
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="ownerType"\r\n\r\nhouse.quote\r\n--${b}\r\nContent-Disposition: form-data; name="ownerId"\r\n\r\n${quote.id}\r\n`),
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="quote.txt"\r\nContent-Type: text/plain\r\n\r\nQuote\r\n--${b}--\r\n`),
    ]);
    const up = await t.app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { 'content-type': `multipart/form-data; boundary=${b}`, cookie: t.cookie } });
    expect(up.statusCode).toBe(200);
    const list = `/api/attachments?ownerType=house.quote&ownerId=${quote.id}`;
    expect((await t.api<unknown[]>('GET', list)).body).toHaveLength(1);
    expect((await as(t, kid.cookie, 'GET', list)).status).toBe(403);
  });
});
