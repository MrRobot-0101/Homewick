import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AgendaItem,
  CostItem,
  HouseEmergencyInfo,
  HouseInventory,
  HouseItem,
  HouseJob,
  HouseJobTemplate,
  HouseMeter,
  HouseMortgageEstimate,
  HouseMortgageOverview,
  HouseMortgageView,
  HouseProject,
  HouseSummary,
  HouseUtility,
} from '@homewick/shared';
import { createTestApp, type TestApp, withoutIdsOrTimes } from '../../test/helpers.js';
import { addMonths, daysBetween, houseCtx, isRealDate, monthsUntil, nextDayOfMonth, wholeMonthsBetween } from './common.js';
import { looksPrivate } from './contacts.js';
import { ATTACHMENT_TABLES } from './index.js';
import { warrantyStatus } from './inventory.js';
import { jobCost, jobStatus, nextDueAfter, nextFirstOfMonth, yearlyJobCost } from './maintenance.js';
import { TERM_ENDED } from './mortgage.js';
import { allowanceYear, amortise, fixStage, loanToValue, monthlyPayment, payoff } from './mortgage-maths.js';
import { projectMoney } from './projects.js';
import { averagePerDay, meterReadingsWanted, meterReminderDate, withUsage } from './utilities.js';

/* ──────────────────────────────── Test plumbing ─────────────────────────────── */

// Monday 7 December 2026, 10:00 in London (GMT).
const NOW = '2026-12-07T10:00:00.000Z';
const TODAY = '2026-12-07';

const plusDays = (days: number, from = TODAY): string => {
  const d = new Date(`${from}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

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

const agenda = (t: TestApp, from: string, to: string): AgendaItem[] => t.app.registry.allAgenda(from, to).filter((a) => a.module === 'house');
const costs = (t: TestApp): CostItem[] => t.app.registry.allCosts().filter((c) => c.module === 'house');

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  houseCtx(t.app).now = () => new Date(NOW);
});
afterEach(async () => {
  await t.close();
});

/* ───────────────────────────────── Pure maths ───────────────────────────────── */

describe('calendar maths', () => {
  it('rejects dates that are not real', () => {
    expect(isRealDate('2026-02-28')).toBe(true);
    expect(isRealDate('2026-02-30')).toBe(false);
    expect(isRealDate('06/12/2026')).toBe(false);
  });

  it('adds months, clamping to the end of shorter months', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2026-12-07', 12)).toBe('2027-12-07');
    expect(addMonths('2026-03-15', -6)).toBe('2025-09-15');
  });

  it('counts whole months and months-with-a-part-month', () => {
    expect(wholeMonthsBetween('2026-12-07', '2027-06-07')).toBe(6);
    expect(wholeMonthsBetween('2026-12-07', '2027-06-06')).toBe(5);
    expect(wholeMonthsBetween('2026-12-07', '2026-12-01')).toBe(0);
    expect(monthsUntil('2026-12-07', '2051-12-07')).toBe(300);
    expect(monthsUntil('2026-12-07', '2051-12-08')).toBe(301);
    expect(monthsUntil('2026-12-07', '2026-12-07')).toBe(0);
  });

  it('finds the next payment day, clamped to short months', () => {
    expect(nextDayOfMonth('2026-12-07', 7)).toBe('2026-12-07');
    expect(nextDayOfMonth('2026-12-07', 1)).toBe('2027-01-01');
    expect(nextDayOfMonth('2027-02-10', 31)).toBe('2027-02-28');
    expect(daysBetween('2026-12-07', '2027-01-01')).toBe(25);
  });
});

describe('mortgage maths', () => {
  it('works out the standard repayment figure', () => {
    // £200,000 over 25 years at 5%: the textbook answer is £1,169.18 a month.
    expect(monthlyPayment(200_000, 5, 300)).toBeCloseTo(1169.18, 2);
    // £150,000 over 20 years at 4.5% → £948.97
    expect(monthlyPayment(150_000, 4.5, 240)).toBeCloseTo(948.97, 2);
    // No interest: just the loan divided up.
    expect(monthlyPayment(120_000, 0, 240)).toBe(500);
    expect(monthlyPayment(0, 5, 300)).toBe(0);
  });

  it('paying the standard figure clears the loan in exactly the term', () => {
    const payment = monthlyPayment(200_000, 5, 300);
    const result = payoff(200_000, 5, payment)!;
    expect(result.months).toBe(300);
    // Total interest = total paid − loan.
    expect(result.interest).toBeCloseTo(payment * 300 - 200_000, 0);
    expect(amortise(200_000, 5, payment, 300).balance).toBeLessThan(0.01);
  });

  it('amortises part of the way', () => {
    const payment = monthlyPayment(200_000, 5, 300);
    const afterFiveYears = amortise(200_000, 5, payment, 60);
    // Known figure: about £177,160 is still owed after five years.
    expect(afterFiveYears.balance).toBeGreaterThan(177_000);
    expect(afterFiveYears.balance).toBeLessThan(177_300);
    expect(afterFiveYears.interest).toBeCloseTo(payment * 60 - (200_000 - afterFiveYears.balance), 2);
  });

  it('overpaying shortens the term and saves interest', () => {
    const payment = monthlyPayment(200_000, 5, 300);
    const base = payoff(200_000, 5, payment)!;
    const faster = payoff(200_000, 5, payment + 200)!;
    expect(faster.months).toBeLessThan(base.months);
    expect(faster.months).toBeGreaterThan(200);
    expect(base.interest - faster.interest).toBeGreaterThan(30_000);
  });

  it('says so when the payment never clears the loan', () => {
    // Interest alone is £833.33 a month.
    expect(payoff(200_000, 5, 800)).toBeNull();
    expect(payoff(200_000, 5, 833.33)).toBeNull();
    expect(payoff(0, 5, 100)).toEqual({ months: 0, interest: 0 });
  });

  it('loan-to-value', () => {
    expect(loanToValue(180_000, 240_000)).toBe(75);
    expect(loanToValue(199_999, 240_000)).toBe(83.3);
    expect(loanToValue(null, 240_000)).toBeNull();
    expect(loanToValue(180_000, null)).toBeNull();
    expect(loanToValue(180_000, 0)).toBeNull();
  });

  it('stages of a fixed rate', () => {
    expect(fixStage(null, TODAY).stage).toBe('none');
    expect(fixStage(plusDays(400), TODAY)).toEqual({ stage: 'ok', daysLeft: 400 });
    expect(fixStage(plusDays(183), TODAY).stage).toBe('window');
    expect(fixStage(plusDays(61), TODAY).stage).toBe('window');
    expect(fixStage(plusDays(60), TODAY).stage).toBe('soon');
    expect(fixStage(TODAY, TODAY).stage).toBe('soon');
    expect(fixStage(plusDays(-1), TODAY)).toEqual({ stage: 'ended', daysLeft: -1 });
  });

  it('overpayment allowance years', () => {
    expect(allowanceYear('calendar', '2025-06-20', TODAY)).toEqual({ start: '2026-01-01', end: '2026-12-31' });
    expect(allowanceYear('anniversary', '2025-06-20', TODAY)).toEqual({ start: '2026-06-20', end: '2027-06-19' });
    // Anniversary still to come this year.
    expect(allowanceYear('anniversary', '2024-12-20', TODAY)).toEqual({ start: '2025-12-20', end: '2026-12-19' });
    // No start date: fall back to the calendar year.
    expect(allowanceYear('anniversary', null, TODAY)).toEqual({ start: '2026-01-01', end: '2026-12-31' });
  });
});

describe('maintenance date rules', () => {
  it('rolls on from the day the job was actually done', () => {
    expect(nextDueAfter('2026-12-07', 12)).toBe('2027-12-07');
    expect(nextDueAfter('2026-11-30', 3)).toBe('2027-02-28');
    expect(nextDueAfter('2026-12-07', 120)).toBe('2036-12-07');
    expect(nextDueAfter('2026-12-07', null)).toBeNull();
  });

  it('keeps seasonal jobs in their season', () => {
    // Gutters (November) done late, in January: next is this coming November, not next January.
    expect(nextDueAfter('2027-01-20', 12, 11)).toBe('2027-11-01');
    // Done on time in November: next November.
    expect(nextDueAfter('2026-11-14', 12, 11)).toBe('2027-11-01');
    // Done early, in September: still next year's season, not six weeks later.
    expect(nextDueAfter('2026-09-25', 12, 11)).toBe('2027-11-01');
    expect(nextFirstOfMonth('2026-12-07', 3)).toBe('2027-03-01');
    expect(nextFirstOfMonth('2026-03-01', 3)).toBe('2026-03-01');
  });

  it('job status', () => {
    expect(jobStatus(plusDays(-3), false, TODAY)).toEqual({ status: 'overdue', daysLeft: -3 });
    expect(jobStatus(plusDays(30), false, TODAY).status).toBe('soon');
    expect(jobStatus(plusDays(31), false, TODAY).status).toBe('ok');
    expect(jobStatus(null, false, TODAY).status).toBe('unscheduled');
    expect(jobStatus(plusDays(5), true, TODAY).status).toBe('done');
  });

  it('spreads a cost over the year', () => {
    expect(yearlyJobCost(90, 12)).toBe(90);
    expect(yearlyJobCost(200, 120)).toBe(20);
    expect(yearlyJobCost(5, 1)).toBe(60);
    expect(yearlyJobCost(null, 12)).toBe(0);
    expect(yearlyJobCost(90, null)).toBe(0);
  });
});

describe('meter usage maths', () => {
  const reading = (date: string, value: number) => ({ id: date, date, value, note: '' });

  it('works out usage, days and the daily average between readings', () => {
    const out = withUsage([reading('2026-11-01', 1300), reading('2026-10-01', 1000), reading('2026-12-01', 1450)]);
    expect(out.map((r) => r.date)).toEqual(['2026-12-01', '2026-11-01', '2026-10-01']); // newest first
    expect(out[0]).toMatchObject({ usage: 150, days: 30, perDay: 5 });
    expect(out[1]).toMatchObject({ usage: 300, days: 31 });
    expect(out[1].perDay).toBeCloseTo(9.677, 3);
    expect(out[2]).toMatchObject({ usage: null, days: null, perDay: null }); // nothing to compare the first one with
  });

  it('treats a falling number as a new meter, not negative usage', () => {
    const out = withUsage([reading('2026-10-01', 9950), reading('2026-11-01', 20), reading('2026-12-01', 110)]);
    expect(out[0]).toMatchObject({ usage: 90, days: 30, perDay: 3 });
    expect(out[1]).toMatchObject({ usage: null, perDay: null });
    // The average only counts the steps that make sense.
    expect(averagePerDay(out)).toBe(3);
  });

  it('averages over all the days covered, not the average of averages', () => {
    const out = withUsage([reading('2026-09-01', 0), reading('2026-09-11', 100), reading('2026-12-10', 280)]);
    // 280 units over 100 days.
    expect(averagePerDay(out)).toBe(2.8);
    expect(averagePerDay([])).toBeNull();
    expect(averagePerDay(withUsage([reading('2026-09-01', 5)]))).toBeNull();
  });

  it('only looks at the last year of readings', () => {
    const out = withUsage([reading('2024-12-01', 0), reading('2025-06-01', 9000), reading('2026-06-01', 10_000), reading('2026-12-01', 10_366)]);
    // The 2025 step (ending 18 months before the newest reading) is left out: (1000 + 366) / (365 + 183).
    expect(averagePerDay(out)).toBeCloseTo(1366 / 548, 3);
  });
});

describe('project money', () => {
  it('uses accepted quotes when there are any, otherwise the budget', () => {
    expect(projectMoney(5000, [], [1200])).toEqual({ spent: 1200, quoted: 0, remaining: 3800, plannedSpend: 3800 });
    expect(projectMoney(5000, [4200], [1200])).toEqual({ spent: 1200, quoted: 4200, remaining: 3800, plannedSpend: 3000 });
    expect(projectMoney(null, [], [50.5, 49.5])).toEqual({ spent: 100, quoted: 0, remaining: null, plannedSpend: 0 });
    // Overspent: nothing more is "planned", and remaining goes negative so the page can say so.
    expect(projectMoney(1000, [], [1250])).toEqual({ spent: 1250, quoted: 0, remaining: -250, plannedSpend: 0 });
  });
});

describe('warranty status', () => {
  it('flags the last 30 days', () => {
    expect(warrantyStatus(null, TODAY)).toEqual({ status: 'none', daysLeft: null });
    expect(warrantyStatus(plusDays(31), TODAY).status).toBe('active');
    expect(warrantyStatus(plusDays(30), TODAY).status).toBe('ending');
    expect(warrantyStatus(TODAY, TODAY)).toEqual({ status: 'ending', daysLeft: 0 });
    expect(warrantyStatus(plusDays(-1), TODAY).status).toBe('expired');
  });
});

/* ─────────────────────────────── Who can see what ───────────────────────────── */

describe('access: adults only, except the emergency page', () => {
  const ADULT_GETS = [
    '/api/house/summary',
    '/api/house/settings',
    '/api/house/checklist',
    '/api/house/items',
    '/api/house/jobs',
    '/api/house/jobs/templates',
    '/api/house/mortgage',
    '/api/house/utilities',
    '/api/house/meters',
    '/api/house/contacts',
    '/api/house/projects',
  ];

  it('refuses children and the wall display everywhere else', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    for (const url of ADULT_GETS) {
      expect((await t.api('GET', url)).status, `admin ${url}`).toBe(200);
      expect((await as(t, child.cookie, 'GET', url)).status, `child ${url}`).toBe(403);
      expect((await as(t, display, 'GET', url)).status, `display ${url}`).toBe(403);
    }
    // Single records and sums too.
    const item = await t.api<HouseItem>('POST', '/api/house/items', { name: 'Fridge' });
    const part = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', { lender: 'Nationwide', balance: 180_000 });
    for (const cookie of [child.cookie, display]) {
      expect((await as(t, cookie, 'GET', `/api/house/items/${item.body.id}`)).status).toBe(403);
      expect((await as(t, cookie, 'GET', `/api/house/mortgage/parts/${part.body.id}`)).status).toBe(403);
      expect((await as(t, cookie, 'GET', `/api/house/mortgage/parts/${part.body.id}/estimate?rate=5`)).status).toBe(403);
      expect((await as(t, cookie, 'POST', '/api/house/items', { name: 'Sneaky' })).status).toBe(403);
      expect((await as(t, cookie, 'POST', '/api/house/contacts', { name: 'Sneaky' })).status).toBe(403);
      expect((await as(t, cookie, 'PATCH', '/api/house/settings', { rooms: [] })).status).toBe(403);
    }
  });

  it('a second adult can do everything', async () => {
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    expect((await as(t, adult.cookie, 'GET', '/api/house/mortgage')).status).toBe(200);
    expect((await as(t, adult.cookie, 'POST', '/api/house/items', { name: 'Kettle' })).status).toBe(200);
  });

  it('lets children and the display read the emergency page, minus adults-only and blank lines', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);

    const full = await t.api<HouseEmergencyInfo>('GET', '/api/house/emergency');
    expect(full.status).toBe(200);
    // Adults see the starter lines, including the ones still to fill in.
    expect(full.body.numbers.find((n) => n.label === 'Gas emergency')?.number).toBe('0800 111 999');
    expect(full.body.numbers.find((n) => n.label === 'Power cut')?.number).toBe('105');
    expect(full.body.numbers.some((n) => n.number === '')).toBe(true);
    const stopcock = full.body.places.find((p) => p.label === 'Stopcock')!;
    const keys = full.body.places.find((p) => p.label === 'Spare keys')!;
    expect(keys.adultsOnly).toBe(true);

    await t.api('PATCH', `/api/house/emergency/places/${stopcock.id}`, { where: 'Under the kitchen sink, left-hand side' });
    await t.api('PATCH', `/api/house/emergency/places/${keys.id}`, { where: 'With Jo at number 14' });
    await t.api('PUT', '/api/house/emergency/address', { address: '12 Acorn Road, Bristol BS1 1AA' });
    await t.api('POST', '/api/house/emergency/numbers', { label: 'Alarm company', number: '0117 496 0000', adultsOnly: true });

    for (const cookie of [child.cookie, display]) {
      const seen = await as<HouseEmergencyInfo>(t, cookie, 'GET', '/api/house/emergency');
      expect(seen.status).toBe(200);
      // Children see the address (to read out to 999); the wall display, which anyone passing can read, does not.
      expect(seen.body.address).toBe(cookie === display ? '' : '12 Acorn Road, Bristol BS1 1AA');
      expect(seen.body.places.map((p) => p.label)).toEqual(['Stopcock']); // filled in, and not adults-only
      expect(seen.body.places[0].where).toBe('Under the kitchen sink, left-hand side');
      expect(JSON.stringify(seen.body)).not.toContain('number 14');
      expect(seen.body.numbers.every((n) => n.number !== '' && !n.adultsOnly)).toBe(true);
      expect(seen.body.numbers.some((n) => n.label === 'Alarm company')).toBe(false);
      expect(seen.body.numbers.some((n) => n.number === '999')).toBe(true);
      // Reading is all they can do.
      expect((await as(t, cookie, 'PATCH', `/api/house/emergency/places/${stopcock.id}`, { where: 'Nowhere' })).status).toBe(403);
      expect((await as(t, cookie, 'PUT', '/api/house/emergency/address', { address: 'x' })).status).toBe(403);
      expect((await as(t, cookie, 'POST', '/api/house/emergency/numbers', { label: 'x' })).status).toBe(403);
      expect((await as(t, cookie, 'DELETE', `/api/house/emergency/places/${stopcock.id}`)).status).toBe(403);
    }
    // The adult still sees the lot.
    const again = await t.api<HouseEmergencyInfo>('GET', '/api/house/emergency');
    expect(again.body.places.find((p) => p.label === 'Spare keys')?.where).toBe('With Jo at number 14');
    expect(again.body.numbers.some((n) => n.label === 'Alarm company')).toBe(true);
  });

  it('needs a session at all', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/house/emergency' });
    expect(res.statusCode).toBe(401);
  });

  it('stops looking for meter reminders after a few years, whatever end date it is given', async () => {
    await t.api('POST', '/api/house/meters', { kind: 'gas' });
    await t.api('PATCH', '/api/house/settings', { meterReminder: true, meterReminderDay: 1 });
    const began = performance.now();
    const reminders = t.app.registry.allAgenda(TODAY, '9999-99-99').filter((a) => a.id.startsWith('meter-readings:'));
    expect(reminders.length).toBeLessThanOrEqual(36);
    expect(performance.now() - began).toBeLessThan(2000);
  });

  it('keeps house dates off the agenda for children and displays', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    await t.api('POST', '/api/house/jobs', { title: 'Boiler service', nextDue: plusDays(10), intervalMonths: 12 });
    const url = `/api/agenda?from=${TODAY}&to=${plusDays(30)}`;
    const mine = await t.api<AgendaItem[]>('GET', url);
    expect(mine.body.some((a) => a.module === 'house' && a.title === 'Boiler service due')).toBe(true);
    for (const cookie of [child.cookie, display]) {
      const theirs = await as<AgendaItem[]>(t, cookie, 'GET', url);
      expect(theirs.status).toBe(200);
      expect(theirs.body.some((a) => a.module === 'house')).toBe(false);
    }
    expect((await as(t, child.cookie, 'GET', '/api/costs')).status).toBe(403);
  });
});

/* ────────────────────────────── Settings & checklist ────────────────────────── */

describe('settings and the getting-settled checklist', () => {
  it('starts with UK rooms and lets the family edit the list', async () => {
    const s = await t.api('GET', '/api/house/settings');
    expect(s.body.rooms).toContain('Kitchen');
    expect(s.body.rooms).toContain('Downstairs loo');
    expect(s.body).toMatchObject({ meterReminder: true, meterReminderDay: 1, checklistDismissed: false });
    const next = await t.api('PATCH', '/api/house/settings', { rooms: ['Kitchen', 'Snug', 'kitchen', 'Loft'] });
    expect(next.body.rooms).toEqual(['Kitchen', 'Snug', 'Loft']); // duplicates dropped
    expect((await t.api('PATCH', '/api/house/settings', { meterReminderDay: 31 })).status).toBe(400);
  });

  it('adds and removes one room at a time, so two changes made together both stick', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const topics = listen(t);
    await t.api('PATCH', '/api/house/settings', { rooms: ['Kitchen', 'Dining room', 'Hallway'] });
    const both = await Promise.all([t.api('POST', '/api/house/rooms/remove', { name: 'Dining room' }), t.api('POST', '/api/house/rooms/remove', { name: 'Hallway' })]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    await Promise.all([t.api('POST', '/api/house/rooms', { name: 'Snug' }), t.api('POST', '/api/house/rooms', { name: 'Loft' })]);
    await t.api('POST', '/api/house/rooms', { name: 'kitchen' }); // already there
    expect((await t.api('GET', '/api/house/settings')).body.rooms).toEqual(['Kitchen', 'Snug', 'Loft']);
    expect(topics).toContain('house');
    const gone = (await t.api<{ title: string }[]>('GET', '/api/trash')).body.map((i) => i.title);
    expect(gone).toEqual(expect.arrayContaining(['Dining room (room)', 'Hallway (room)']));
    expect((await t.api('POST', '/api/house/rooms', { name: ' ' })).status).toBe(400);
    expect((await as(t, child.cookie, 'POST', '/api/house/rooms/remove', { name: 'Snug' })).status).toBe(403);
  });

  it('renames a room everywhere', async () => {
    const item = await t.api<HouseItem>('POST', '/api/house/items', { name: 'Desk', room: 'Study' });
    const project = await t.api<HouseProject>('POST', '/api/house/projects', { name: 'New shelves', room: 'Study' });
    const s = await t.api('POST', '/api/house/rooms/rename', { from: 'Study', to: 'Office' });
    expect(s.body.rooms).toContain('Office');
    expect(s.body.rooms).not.toContain('Study');
    expect((await t.api<HouseItem>('GET', `/api/house/items/${item.body.id}`)).body.room).toBe('Office');
    expect((await t.api<HouseProject>('GET', `/api/house/projects/${project.body.id}`)).body.room).toBe('Office');
    expect((await t.api('POST', '/api/house/rooms/rename', { from: 'Office', to: 'Kitchen' })).status).toBe(400);
  });

  it('ticks, unticks, adds and removes checklist lines', async () => {
    const list = await t.api('GET', '/api/house/checklist');
    expect(list.body.length).toBeGreaterThan(12);
    expect(list.body.find((c: any) => c.id === 'stopcock')).toMatchObject({ done: false, custom: false, url: '/house/emergency' });

    const ticked = await t.api('PATCH', '/api/house/checklist/stopcock', { done: true });
    expect(ticked.body.done).toBe(true);
    expect(ticked.body.doneAt).toBeTruthy();
    expect((await t.api('PATCH', '/api/house/checklist/stopcock', { done: false })).body.done).toBe(false);
    expect((await t.api('PATCH', '/api/house/checklist/nope', { done: true })).status).toBe(404);

    const mine = await t.api('POST', '/api/house/checklist', { title: 'Measure up for curtains' });
    expect(mine.body.custom).toBe(true);
    await t.api('PATCH', `/api/house/checklist/${mine.body.id}`, { done: true });
    const summary = await t.api<HouseSummary>('GET', '/api/house/summary');
    expect(summary.body.checklist).toEqual({ total: list.body.length + 1, done: 1, dismissed: false });

    expect((await t.api('DELETE', '/api/house/checklist/stopcock')).status).toBe(404); // built-in lines stay
    expect((await t.api('DELETE', `/api/house/checklist/${mine.body.id}`)).status).toBe(200);
    await t.api('PATCH', '/api/house/settings', { checklistDismissed: true });
    expect((await t.api<HouseSummary>('GET', '/api/house/summary')).body.checklist.dismissed).toBe(true);
  });
});

describe('getting settled after a while', () => {
  it('is put away for a family who moved in more than six months ago, and still comes back when asked', async () => {
    const lastMonth = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    await t.api('PATCH', '/api/house/settings', { movedInOn: lastMonth });
    expect((await t.api<HouseSummary>('GET', '/api/house/summary')).body.checklist.dismissed).toBe(false);
    await t.api('PATCH', '/api/house/settings', { movedInOn: '2022-06-01' });
    expect((await t.api<HouseSummary>('GET', '/api/house/summary')).body.checklist.dismissed).toBe(true);
    // Another setting saved afterwards does not change that.
    await t.api('PATCH', '/api/house/settings', { meterReminderDay: 5 });
    expect((await t.api<HouseSummary>('GET', '/api/house/summary')).body.checklist.dismissed).toBe(true);
    await t.api('PATCH', '/api/house/settings', { checklistDismissed: false });
    expect((await t.api<HouseSummary>('GET', '/api/house/summary')).body.checklist.dismissed).toBe(false);
  });
});

describe('warranty dates', () => {
  it('refuses a warranty that ends before the day it was bought', async () => {
    const bad = await t.api('POST', '/api/house/items', { name: 'Fridge', purchaseDate: '2026-11-30', warrantyEnds: '2025-11-30' });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/before the day it was bought/);
    const ok = await t.api<HouseItem>('POST', '/api/house/items', { name: 'Fridge', purchaseDate: '2026-11-30', warrantyEnds: '2028-11-30' });
    expect(ok.status).toBe(200);
    expect((await t.api('PATCH', `/api/house/items/${ok.body.id}`, { warrantyEnds: '2025-11-30' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/house/items/${ok.body.id}`, { purchaseDate: '2029-01-01' })).status).toBe(400);
  });
});

/* ─────────────────────────────────── Inventory ──────────────────────────────── */

describe('inventory', () => {
  it('adds with just a name, and validates the rest', async () => {
    const quick = await t.api<HouseItem>('POST', '/api/house/items', { name: '  Toaster ' });
    expect(quick.status).toBe(200);
    expect(quick.body).toMatchObject({ name: 'Toaster', room: null, category: 'other', price: null, warrantyStatus: 'none' });
    expect((await t.api('POST', '/api/house/items', { name: '' })).status).toBe(400);
    expect((await t.api('POST', '/api/house/items', { name: 'TV', price: -5 })).status).toBe(400);
    expect((await t.api('POST', '/api/house/items', { name: 'TV', warrantyEnds: '2027-02-30' })).status).toBe(400);
    expect((await t.api('POST', '/api/house/items', { name: 'TV', category: 'gadget' })).status).toBe(400);
    expect((await t.api('GET', '/api/house/items/nope')).status).toBe(404);
  });

  it('filters, searches and totals by room', async () => {
    await t.api('POST', '/api/house/items', { name: 'Washing machine', room: 'Utility room', category: 'appliance', brand: 'Bosch', model: 'WGG04409GB', serialNumber: 'FD9912-00417', price: 449 });
    await t.api('POST', '/api/house/items', { name: 'Fridge freezer', room: 'Kitchen', category: 'appliance', brand: 'Samsung', price: 699.99 });
    await t.api('POST', '/api/house/items', { name: 'Television', room: 'Living room', category: 'electronics', brand: 'LG', price: 899 });
    await t.api('POST', '/api/house/items', { name: 'Sofa', room: 'Living room', category: 'furniture', price: 1200 });
    await t.api('POST', '/api/house/items', { name: 'Drill', category: 'tool', brand: 'Bosch' });

    const all = await t.api<HouseInventory>('GET', '/api/house/items');
    expect(all.body.items).toHaveLength(5);
    expect(all.body.totals).toMatchObject({ count: 5, priced: 4, value: 3247.99 });
    expect(all.body.totals.byRoom).toEqual([
      { key: 'Living room', count: 2, value: 2099 },
      { key: 'Kitchen', count: 1, value: 699.99 },
      { key: 'Utility room', count: 1, value: 449 },
      { key: null, count: 1, value: 0 },
    ]);
    expect(all.body.totals.byCategory.find((g) => g.key === 'appliance')).toEqual({ key: 'appliance', count: 2, value: 1148.99 });

    const room = await t.api<HouseInventory>('GET', '/api/house/items?room=Living%20room');
    expect(room.body.items.map((i) => i.name)).toEqual(['Sofa', 'Television']);
    expect(room.body.totals.count).toBe(5); // totals are for the whole house
    expect((await t.api<HouseInventory>('GET', '/api/house/items?room=none')).body.items.map((i) => i.name)).toEqual(['Drill']);
    expect((await t.api<HouseInventory>('GET', '/api/house/items?category=appliance')).body.items).toHaveLength(2);
    expect((await t.api<HouseInventory>('GET', '/api/house/items?q=bosch')).body.items.map((i) => i.name)).toEqual(['Drill', 'Washing machine']);
    expect((await t.api<HouseInventory>('GET', '/api/house/items?q=fd9912')).body.items.map((i) => i.name)).toEqual(['Washing machine']);
    expect((await t.api<HouseInventory>('GET', '/api/house/items?q=wgg04')).body.items).toHaveLength(1);
    expect((await t.api<HouseInventory>('GET', '/api/house/items?q=bosch&category=tool')).body.items.map((i) => i.name)).toEqual(['Drill']);
  });

  it('puts warranty ends on the agenda with reminders 30 days before and on the day', async () => {
    const item = await t.api<HouseItem>('POST', '/api/house/items', { name: 'Dishwasher', brand: 'Miele', retailer: 'John Lewis', warrantyEnds: plusDays(20) });
    expect(item.body).toMatchObject({ warrantyStatus: 'ending', warrantyDaysLeft: 20 });
    const found = agenda(t, TODAY, plusDays(60));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: `warranty:${item.body.id}`, date: plusDays(20), title: 'Dishwasher warranty ends', adultOnly: true, notifyKind: 'house', remindDaysBefore: [30, 0] });
    expect(found[0].detail).toContain('John Lewis');

    const summary = await t.api<HouseSummary>('GET', '/api/house/summary');
    expect(summary.body.attention.map((a) => a.id)).toContain(`warranty:${item.body.id}`);

    await t.api('PATCH', `/api/house/items/${item.body.id}`, { warrantyEnds: null });
    expect(agenda(t, TODAY, plusDays(60))).toHaveLength(0);
    expect((await t.api('DELETE', `/api/house/items/${item.body.id}`)).status).toBe(200);
    expect((await t.api('GET', `/api/house/items/${item.body.id}`)).status).toBe(404);
  });
});

/* ────────────────────────────────── Maintenance ─────────────────────────────── */

describe('maintenance', () => {
  it('switches on a starter job with its interval and reminders', async () => {
    const templates = await t.api<HouseJobTemplate[]>('GET', '/api/house/jobs/templates');
    expect(templates.body.find((x) => x.key === 'boiler-service')).toMatchObject({ intervalMonths: 12, remindDaysBefore: [30, 14, 1], active: false });
    expect(templates.body.find((x) => x.key === 'eicr')?.intervalMonths).toBe(120);
    expect(templates.body.find((x) => x.key === 'smoke-alarms')?.intervalMonths).toBe(1);

    const boiler = await t.api<HouseJob>('POST', '/api/house/jobs', { templateKey: 'boiler-service', lastDone: '2026-03-12' });
    expect(boiler.body).toMatchObject({ title: 'Boiler service', intervalMonths: 12, lastDone: '2026-03-12', nextDue: '2027-03-12', doneBy: 'tradesperson', typicalCost: 90, remindDaysBefore: [30, 14, 1], status: 'ok' });
    // Nobody knows when the alarms were last tested: pencilled in for a fortnight's time.
    const alarms = await t.api<HouseJob>('POST', '/api/house/jobs', { templateKey: 'smoke-alarms' });
    expect(alarms.body.nextDue).toBe(plusDays(14));
    // Seasonal starters wait for their season.
    const gutters = await t.api<HouseJob>('POST', '/api/house/jobs', { templateKey: 'gutters' });
    expect(gutters.body.nextDue).toBe('2027-11-01');

    const after = await t.api<HouseJobTemplate[]>('GET', '/api/house/jobs/templates');
    expect(after.body.filter((x) => x.active).map((x) => x.key).sort()).toEqual(['boiler-service', 'gutters', 'smoke-alarms']);
    expect((await t.api('POST', '/api/house/jobs', { templateKey: 'nope' })).status).toBe(400);
    expect((await t.api('POST', '/api/house/jobs', {})).status).toBe(400);
  });

  it('"done" records history and rolls the next date forward', async () => {
    const plumber = await t.api('POST', '/api/house/contacts', { name: 'Dev Patel', trade: 'Gas engineer' });
    const job = await t.api<HouseJob>('POST', '/api/house/jobs', { templateKey: 'boiler-service', nextDue: plusDays(-5), contactId: plumber.body.id });
    expect(job.body).toMatchObject({ status: 'overdue', daysLeft: -5, contactName: 'Dev Patel' });

    const done = await t.api<HouseJob>('POST', `/api/house/jobs/${job.body.id}/done`, { date: plusDays(-1), cost: 95, who: 'Dev', notes: 'All fine. New seal fitted.' });
    expect(done.status).toBe(200);
    // A year on from the day it was actually done, not from when it was due.
    expect(done.body).toMatchObject({ lastDone: plusDays(-1), nextDue: addMonths(plusDays(-1), 12), status: 'ok', archived: false });
    expect(done.body.history).toHaveLength(1);
    expect(done.body.history[0]).toMatchObject({ date: plusDays(-1), cost: 95, who: 'Dev', contactName: 'Dev Patel', notes: 'All fine. New seal fitted.' });
    // The tradesperson's "last used" follows.
    const contacts = await t.api('GET', '/api/house/contacts');
    expect(contacts.body[0].lastUsed).toBe(plusDays(-1));

    // Filling in an older visit afterwards is history only.
    const older = await t.api<HouseJob>('POST', `/api/house/jobs/${job.body.id}/done`, { date: '2025-11-20', cost: 85 });
    expect(older.body.history.map((h) => h.date)).toEqual([plusDays(-1), '2025-11-20']);
    expect(older.body).toMatchObject({ lastDone: plusDays(-1), nextDue: addMonths(plusDays(-1), 12) });

    // No date = today; the next date can be overridden.
    const again = await t.api<HouseJob>('POST', `/api/house/jobs/${job.body.id}/done`, { nextDue: '2027-10-01' });
    expect(again.body).toMatchObject({ lastDone: TODAY, nextDue: '2027-10-01' });
    expect((await t.api('POST', `/api/house/jobs/${job.body.id}/done`, { date: plusDays(1) })).status).toBe(400);

    // Removing a history line pulls "last done" back.
    const removed = await t.api<HouseJob>('DELETE', `/api/house/jobs/${job.body.id}/history/${again.body.history[0].id}`);
    expect(removed.body.lastDone).toBe(plusDays(-1));
    expect(removed.body.history).toHaveLength(2);
  });

  it('seasonal starters snap back to their season when done', async () => {
    const job = await t.api<HouseJob>('POST', '/api/house/jobs', { templateKey: 'gutters', nextDue: '2026-11-01' });
    expect(job.body.status).toBe('overdue');
    const done = await t.api<HouseJob>('POST', `/api/house/jobs/${job.body.id}/done`, {});
    expect(done.body).toMatchObject({ lastDone: TODAY, nextDue: '2027-11-01' });
  });

  it('a one-off job is put away once done', async () => {
    const job = await t.api<HouseJob>('POST', '/api/house/jobs', { title: 'Fix the dripping tap', nextDue: plusDays(3), typicalCost: 60 });
    expect(job.body).toMatchObject({ intervalMonths: null, status: 'soon', remindDaysBefore: [14, 1] });
    expect(costs(t).find((c) => c.id === `job:${job.body.id}`)).toMatchObject({ frequency: 'one-off', amount: 60, nextDue: plusDays(3), estimated: true });
    const done = await t.api<HouseJob>('POST', `/api/house/jobs/${job.body.id}/done`, { cost: 45 });
    expect(done.body).toMatchObject({ archived: true, status: 'done', nextDue: null, lastDone: TODAY });
    expect(agenda(t, TODAY, plusDays(60))).toHaveLength(0);
    expect(costs(t)).toHaveLength(0);
  });

  it('reports due dates to the agenda and typical costs to the budget', async () => {
    const boiler = await t.api<HouseJob>('POST', '/api/house/jobs', { templateKey: 'boiler-service', nextDue: plusDays(40) });
    await t.api('POST', '/api/house/jobs', { templateKey: 'eicr', nextDue: plusDays(400) });
    await t.api('POST', '/api/house/jobs', { title: 'Window cleaner', intervalMonths: 1, typicalCost: 15, nextDue: plusDays(9), doneBy: 'tradesperson' });
    await t.api('POST', '/api/house/jobs', { templateKey: 'bleed-radiators' }); // no cost: not in the budget

    const items = agenda(t, TODAY, plusDays(60));
    expect(items.map((a) => a.title)).toEqual(['Window cleaner due', 'Boiler service due']);
    expect(items[1]).toMatchObject({ id: `job:${boiler.body.id}`, date: plusDays(40), icon: '🔥', remindDaysBefore: [30, 14, 1], adultOnly: true, notifyKind: 'house' });
    expect(items[1].detail).toContain('£90');

    const c = costs(t);
    expect(c).toHaveLength(3);
    expect(c.every((x) => x.kind === 'estimated' && x.estimated)).toBe(true);
    expect(c.find((x) => x.label === 'Boiler service')).toMatchObject({ amount: 90, frequency: 'yearly', category: 'housing', nextDue: plusDays(40), subject: 'boiler-service' });
    // £200 every ten years, and we know when: the real bill on the real day, not £20 a year.
    expect(c.find((x) => x.label === 'Electrical safety check (EICR)')).toMatchObject({ amount: 200, frequency: 'one-off', nextDue: plusDays(400), subject: null });
    expect(c.find((x) => x.label === 'Window cleaner')).toMatchObject({ amount: 15, frequency: 'monthly', nextDue: plusDays(9), subject: null });
    expect((await t.api<HouseSummary>('GET', '/api/house/summary')).body.yearlyMaintenance).toBe(90 + 20 + 180);
  });

  it('validates and deletes', async () => {
    expect((await t.api('POST', '/api/house/jobs', { title: 'X', intervalMonths: 0 })).status).toBe(400);
    expect((await t.api('POST', '/api/house/jobs', { title: 'X', contactId: 'nobody' })).status).toBe(400);
    const job = await t.api<HouseJob>('POST', '/api/house/jobs', { title: 'Oil the gate', intervalMonths: 6 });
    expect(job.body.status).toBe('unscheduled');
    const patched = await t.api<HouseJob>('PATCH', `/api/house/jobs/${job.body.id}`, { nextDue: plusDays(2), remindDaysBefore: [1, 7, 7] });
    expect(patched.body).toMatchObject({ nextDue: plusDays(2), remindDaysBefore: [7, 1] });
    expect((await t.api('DELETE', `/api/house/jobs/${job.body.id}`)).status).toBe(200);
    expect((await t.api('GET', `/api/house/jobs/${job.body.id}`)).status).toBe(404);
  });
});

/* ─────────────────────────────────── Mortgage ───────────────────────────────── */

describe('mortgage', () => {
  const PART = {
    lender: 'Nationwide',
    accountRef: '1234/567890',
    startDate: '2026-06-01',
    originalLoan: 200_000,
    interestRate: 5,
    rateType: 'fixed',
    fixedEnds: '2028-06-01',
    followOnRate: 7.49,
    monthlyPayment: 1169.18,
    paymentDay: 1,
    termEnds: '2051-06-01',
    overpaymentAllowancePct: 10,
  };

  it('shows loan-to-value, time left on the fix and the balance log', async () => {
    const part = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', PART);
    expect(part.status).toBe(200);
    // With nothing logged yet the balance is the original loan.
    expect(part.body).toMatchObject({ name: 'Mortgage', balance: 200_000, balanceDate: '2026-06-01', fixStage: 'ok', fixDaysLeft: daysBetween(TODAY, '2028-06-01'), termMonthsLeft: 294, allowanceYear: 'anniversary' });

    await t.api('PUT', '/api/house/mortgage/property', { value: 250_000, purchasePrice: 245_000, purchaseDate: '2026-06-01' });
    const logged = await t.api<HouseMortgageView>('POST', `/api/house/mortgage/parts/${part.body.id}/balances`, { date: '2026-12-01', balance: 197_950.4, note: 'From the app' });
    expect(logged.body).toMatchObject({ balance: 197_950.4, balanceDate: '2026-12-01' });
    expect(logged.body.balances).toHaveLength(1);
    expect((await t.api('POST', `/api/house/mortgage/parts/${part.body.id}/balances`, { date: plusDays(1), balance: 1 })).status).toBe(400);

    const overview = await t.api<HouseMortgageOverview>('GET', '/api/house/mortgage');
    expect(overview.body.property).toMatchObject({ value: 250_000, valuedOn: TODAY, purchasePrice: 245_000 });
    // Nothing paid since the lender's figure on 1 December, so Homewick's estimate is the same.
    expect(overview.body.totals).toEqual({ balance: 197_950.4, estimatedBalance: 197_950.4, monthlyPayment: 1169.18, ltv: 79.2, equity: 52_049.6 });
    expect(overview.body.nextFixEnd).toMatchObject({ partId: part.body.id, date: '2028-06-01', stage: 'ok' });
  });

  it('adds up more than one part', async () => {
    await t.api('POST', '/api/house/mortgage/parts', { ...PART, originalLoan: 150_000, monthlyPayment: 900 });
    const second = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', { lender: 'Nationwide', balance: 30_000, monthlyPayment: 250, fixedEnds: plusDays(100), rateType: 'tracker' });
    expect(second.body).toMatchObject({ name: 'Mortgage part 2', balance: 30_000, balanceDate: TODAY, fixStage: 'window', allowanceYear: 'calendar' });
    await t.api('PUT', '/api/house/mortgage/property', { value: 240_000 });
    const overview = await t.api<HouseMortgageOverview>('GET', '/api/house/mortgage');
    // The second part has no rate, so Homewick cannot estimate the total (and does not pretend to).
    expect(overview.body.totals).toEqual({ balance: 180_000, estimatedBalance: null, monthlyPayment: 1150, ltv: 75, equity: 60_000 });
    expect(overview.body.nextFixEnd).toMatchObject({ partId: second.body.id, daysLeft: 100, stage: 'window' });
    const summary = await t.api<HouseSummary>('GET', '/api/house/summary');
    expect(summary.body.mortgage).toMatchObject({ balance: 180_000, monthlyPayment: 1150, ltv: 75, fixDaysLeft: 100, fixStage: 'window' });
    expect(summary.body.attention.find((a) => a.kind === 'mortgage')?.title).toBe('Mortgage deal ends in 3 months');
  });

  it('tracks overpayments against the yearly allowance', async () => {
    const part = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', PART);
    const url = `/api/house/mortgage/parts/${part.body.id}`;
    // Anniversary year from 1 June 2026; 10% of the £200,000 owed at its start.
    expect(part.body.allowance).toEqual({ yearStart: '2026-06-01', yearEnd: '2027-05-31', limit: 20_000, used: 0, remaining: 20_000, warning: null });
    const before = part.body.estimatedBalance!;

    const first = await t.api<HouseMortgageView>('POST', `${url}/overpayments`, { date: '2026-09-15', amount: 5000, note: 'Bonus' });
    expect(first.body.allowance).toMatchObject({ used: 5000, remaining: 15_000, warning: null });
    // The lender's figure is never made up: it stays the loan until a statement is entered. The
    // overpayment comes off Homewick's estimate instead (a bit more than £5,000, as less interest builds up).
    expect(first.body).toMatchObject({ balance: 200_000, balanceDate: '2026-06-01' });
    expect(first.body.balances).toEqual([]);
    expect(before - first.body.estimatedBalance!).toBeGreaterThan(5000);
    expect(before - first.body.estimatedBalance!).toBeLessThan(5100);
    const second = await t.api<HouseMortgageView>('POST', `${url}/overpayments`, { amount: 250.5, adjustBalance: false });
    expect(second.body.allowance).toMatchObject({ used: 5250.5, remaining: 14_749.5 });
    expect(second.body.balance).toBe(200_000);
    expect(second.body.overpayments.map((o) => o.amount)).toEqual([250.5, 5000]);

    // Counted by calendar year instead: the allowance is still 10% of what was owed on 1 January
    // (nothing logged that early, so the earliest figure we hold).
    const calendar = await t.api<HouseMortgageView>('PATCH', url, { allowanceYear: 'calendar' });
    expect(calendar.body.allowance).toMatchObject({ yearStart: '2026-01-01', yearEnd: '2026-12-31', used: 5250.5 });

    expect((await t.api('POST', `${url}/overpayments`, { amount: 0 })).status).toBe(400);
    expect((await t.api('POST', `${url}/overpayments`, { amount: 10, date: plusDays(2) })).status).toBe(400);
    const removed = await t.api<HouseMortgageView>('DELETE', `${url}/overpayments/${second.body.overpayments[0].id}`);
    expect(removed.body.allowance.used).toBe(5000);
  });

  it('estimates the payment at another rate from the day the fix ends', async () => {
    const part = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', { ...PART, startDate: '2026-12-01', fixedEnds: '2028-12-07', termEnds: '2051-12-07' });
    const est = await t.api<HouseMortgageEstimate>('GET', `/api/house/mortgage/parts/${part.body.id}/estimate?rate=6.5`);
    expect(est.status).toBe(200);
    expect(est.body.available).toBe(true);
    const c = est.body.comparison!;
    // Two years of payments first, then 23 years left at the new rate.
    const then = amortise(200_000, 5, 1169.18, 24).balance;
    expect(c).toMatchObject({ rate: 6.5, from: '2028-12-07', monthsLeftThen: 276, currentPayment: 1169.18 });
    expect(c.balanceThen).toBeCloseTo(then, 1);
    expect(c.payment).toBeCloseTo(monthlyPayment(then, 6.5, 276), 1);
    expect(c.payment).toBeGreaterThan(1300);
    expect(c.difference).toBeCloseTo(c.payment - 1169.18, 2);

    // The same rate as now gives (as near as makes no difference) the same payment.
    const same = await t.api<HouseMortgageEstimate>('GET', `/api/house/mortgage/parts/${part.body.id}/estimate?rate=5`);
    expect(Math.abs(same.body.comparison!.difference!)).toBeLessThan(1);
    expect(same.body.overpayment).toBeNull();
  });

  it('estimates what overpaying would save', async () => {
    const part = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', { ...PART, startDate: '2026-12-01', termEnds: '2051-12-07' });
    const est = await t.api<HouseMortgageEstimate>('GET', `/api/house/mortgage/parts/${part.body.id}/estimate?extraMonthly=200`);
    const o = est.body.overpayment!;
    expect(est.body.comparison).toBeNull();
    expect(o.baselineMonths).toBe(300);
    expect(o.months).toBe(payoff(200_000, 5, 1369.18)!.months);
    expect(o.monthsSaved).toBe(300 - o.months);
    expect(o.monthsSaved).toBeGreaterThan(60);
    expect(o.interestSaved).toBeGreaterThan(30_000);
    expect(o.interestSaved).toBeCloseTo(o.baselineInterest - o.interest, 2);
    expect(o.overAllowanceBy).toBe(0); // £2,400 a year against a £20,000 allowance

    const big = await t.api<HouseMortgageEstimate>('GET', `/api/house/mortgage/parts/${part.body.id}/estimate?extraMonthly=100&lumpSum=25000`);
    expect(big.body.overpayment!.overAllowanceBy).toBe(6200);
    expect((await t.api('GET', `/api/house/mortgage/parts/${part.body.id}/estimate?rate=abc`)).status).toBe(400);
    expect((await t.api('GET', `/api/house/mortgage/parts/${part.body.id}/estimate?rate=-1`)).status).toBe(400);
  });

  it('works the payment out when it was not given, and says what is missing', async () => {
    const bare = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', { lender: 'Halifax' });
    const none = await t.api<HouseMortgageEstimate>('GET', `/api/house/mortgage/parts/${bare.body.id}/estimate?rate=5`);
    expect(none.body).toMatchObject({ available: false, comparison: null, overpayment: null });
    expect(none.body.missing).toContain('the balance');

    const part = await t.api<HouseMortgageView>('PATCH', `/api/house/mortgage/parts/${bare.body.id}`, { balance: 200_000, interestRate: 5, termEnds: '2051-12-07' });
    expect(part.body.balance).toBe(200_000);
    const est = await t.api<HouseMortgageEstimate>('GET', `/api/house/mortgage/parts/${bare.body.id}/estimate?rate=5&extraMonthly=100`);
    // No fix date: the comparison starts today, and the current payment is the standard figure.
    expect(est.body.comparison).toMatchObject({ from: TODAY, monthsLeftThen: 300, payment: 1169.18, currentPayment: 1169.18, difference: 0 });
    expect(est.body.overpayment!.baselineMonths).toBe(300);

    // Interest-only: the payment is just the interest, and the term does not matter.
    const io = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', { balance: 120_000, interestRate: 6, repaymentType: 'interest-only' });
    const ioEst = await t.api<HouseMortgageEstimate>('GET', `/api/house/mortgage/parts/${io.body.id}/estimate?rate=4`);
    expect(ioEst.body.comparison).toMatchObject({ payment: 400, currentPayment: 600, difference: -200, balanceThen: 120_000 });
  });

  it('reminds about the fix ending, and puts the payment in the budget', async () => {
    const part = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', { ...PART, fixedEnds: plusDays(200) });
    const items = agenda(t, TODAY, plusDays(365));
    const end = items.find((a) => a.id === `fix-end:${part.body.id}`)!;
    expect(end).toMatchObject({ date: plusDays(200), title: 'Mortgage fixed rate ends', icon: '🏦', adultOnly: true, notifyKind: 'house', remindDaysBefore: [120, 90, 60, 30, 7] });
    expect(end.detail).toContain('most lenders let you lock a rate up to 6 months ahead');
    // The 180-day nudge is its own agenda item (core only looks 120 days ahead for reminders).
    const nudge = items.find((a) => a.id === `fix-window:${part.body.id}`)!;
    expect(nudge).toMatchObject({ date: plusDays(20), title: 'Time to look at new mortgage deals', remindDaysBefore: [0] });

    const c = costs(t);
    expect(c).toEqual([
      {
        id: `mortgage:${part.body.id}`,
        module: 'house',
        label: 'Mortgage — Nationwide',
        category: 'housing',
        amount: 1169.18,
        frequency: 'monthly',
        nextDue: '2027-01-01',
        endsOn: '2051-06-01',
        url: '/house/mortgage',
        estimated: false,
        kind: 'committed',
        subject: 'mortgage',
        partOf: null,
      },
    ]);

    expect((await t.api('DELETE', `/api/house/mortgage/parts/${part.body.id}`)).status).toBe(200);
    expect(costs(t)).toHaveLength(0);
    expect(agenda(t, TODAY, plusDays(365))).toHaveLength(0);
    expect((await t.api<HouseMortgageOverview>('GET', '/api/house/mortgage')).body.parts).toHaveLength(0);
  });

  it('validates', async () => {
    expect((await t.api('POST', '/api/house/mortgage/parts', { interestRate: 120 })).status).toBe(400);
    expect((await t.api('POST', '/api/house/mortgage/parts', { paymentDay: 32 })).status).toBe(400);
    expect((await t.api('POST', '/api/house/mortgage/parts', { rateType: 'magic' })).status).toBe(400);
    expect((await t.api('GET', '/api/house/mortgage/parts/nope')).status).toBe(404);
  });
});

/* ───────────────────────────── Utilities and meters ─────────────────────────── */

describe('utilities', () => {
  it('counts providers in the budget unless switched off', async () => {
    const energy = await t.api<HouseUtility>('POST', '/api/house/utilities', { kind: 'energy', supplier: 'Octopus Energy', cost: 148, paymentDay: 15, paymentMethod: 'direct-debit' });
    expect(energy.body).toMatchObject({ inBudget: true, costPeriod: 'month', monthlyCost: 148, contractDaysLeft: null });
    await t.api('POST', '/api/house/utilities', { kind: 'council-tax', supplier: 'Bristol City Council', cost: 189 });
    await t.api('POST', '/api/house/utilities', { kind: 'home-insurance', supplier: 'Aviva', cost: 312, costPeriod: 'year', inBudget: false }); // already in Renewals
    const tv = await t.api<HouseUtility>('POST', '/api/house/utilities', { kind: 'tv-licence', cost: 174.5, costPeriod: 'year' });
    expect(tv.body.monthlyCost).toBe(14.54);
    await t.api('POST', '/api/house/utilities', { kind: 'water', supplier: 'Wessex Water' }); // no cost yet

    const c = costs(t);
    expect(c.map((x) => [x.label, x.category, x.amount, x.frequency, x.nextDue, x.subject, x.kind])).toEqual([
      ['Gas and electricity — Octopus Energy', 'utilities', 148, 'monthly', '2026-12-15', 'energy', 'committed'],
      ['Council tax — Bristol City Council', 'housing', 189, 'monthly', null, 'council-tax', 'committed'],
      ['TV licence', 'utilities', 174.5, 'yearly', null, 'tv-licence', 'committed'], // under "utilities", as Renewals reports it
    ]);
    const summary = await t.api<HouseSummary>('GET', '/api/house/summary');
    expect(summary.body.monthlyBills).toBe(148 + 189 + 26 + 14.54);

    // Switching it back on counts it, as insurance.
    const list = await t.api<HouseUtility[]>('GET', '/api/house/utilities');
    const insurance = list.body.find((u) => u.kind === 'home-insurance')!;
    await t.api('PATCH', `/api/house/utilities/${insurance.id}`, { inBudget: true });
    expect(costs(t).find((x) => x.category === 'insurance')).toMatchObject({ amount: 312, frequency: 'yearly', subject: 'home-insurance' });
    expect((await t.api('POST', '/api/house/utilities', { kind: 'cable' })).status).toBe(400);
    expect((await t.api('POST', '/api/house/utilities', { supplier: 'X' })).status).toBe(400);
  });

  it('puts contract ends on the agenda and the attention list', async () => {
    const bb = await t.api<HouseUtility>('POST', '/api/house/utilities', { kind: 'broadband', supplier: 'Zen', tariff: 'Full Fibre 300', contractEnds: plusDays(21) });
    expect(bb.body.contractDaysLeft).toBe(21);
    const items = agenda(t, TODAY, plusDays(60));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: `contract:${bb.body.id}`, date: plusDays(21), title: 'Broadband contract ends', remindDaysBefore: [30, 7] });
    expect(items[0].detail).toContain('Zen');
    const summary = await t.api<HouseSummary>('GET', '/api/house/summary');
    expect(summary.body.attention.find((a) => a.id === `contract:${bb.body.id}`)).toMatchObject({ kind: 'utility', severity: 'soon', title: 'Broadband (Zen) contract ends in 3 weeks' });
    expect((await t.api('DELETE', `/api/house/utilities/${bb.body.id}`)).status).toBe(200);
    expect(agenda(t, TODAY, plusDays(60))).toHaveLength(0);
  });
});

describe('meters', () => {
  it('logs readings and shows what was used', async () => {
    const meter = await t.api<HouseMeter>('POST', '/api/house/meters', { kind: 'electricity', serial: 'E12Z034567', supplyNumber: '2000012345678', location: 'Cupboard under the stairs' });
    expect(meter.body).toMatchObject({ unit: 'kWh', readings: [], latest: null, averagePerDay: null, daysSinceReading: null });
    const url = `/api/house/meters/${meter.body.id}/readings`;
    await t.api('POST', url, { date: '2026-10-01', value: 12_000 });
    await t.api('POST', url, { date: '2026-11-01', value: 12_310 });
    const third = await t.api<HouseMeter>('POST', url, { date: '2026-12-01', value: 12_640, note: 'Photo taken' });
    expect(third.body.readings.map((r) => [r.date, r.usage, r.days])).toEqual([
      ['2026-12-01', 330, 30],
      ['2026-11-01', 310, 31],
      ['2026-10-01', null, null],
    ]);
    expect(third.body.latest).toMatchObject({ value: 12_640, perDay: 11 });
    expect(third.body.averagePerDay).toBeCloseTo(640 / 61, 3);
    expect(third.body.daysSinceReading).toBe(6);

    // A lower number on the same day is refused unless it is said to be a correction.
    const lower = await t.api('POST', url, { date: '2026-12-01', time: '18:00', value: 12_610 });
    expect(lower.status).toBe(400);
    expect(lower.body.error).toBe('lower_than_before');
    const fixed = await t.api<HouseMeter>('POST', url, { kind: 'correction', value: 12_610 });
    expect(fixed.body.readings).toHaveLength(3);
    expect(fixed.body.latest).toMatchObject({ date: '2026-12-01', time: '12:00', value: 12_610, usage: 300, kind: 'correction' });
    expect(fixed.body.corrected).toHaveLength(1);
    expect(fixed.body.corrected[0]).toMatchObject({ value: 12_640, note: 'Photo taken', correctedBy: t.admin.id, correctedByReading: fixed.body.latest!.id });

    const edited = await t.api<HouseMeter>('PATCH', `${url}/${fixed.body.readings[1].id}`, { value: 12_300 });
    expect(edited.body.readings.map((r) => r.usage)).toEqual([310, 300, null]);
    expect(edited.body.corrected.map((r) => r.value).sort()).toEqual([12_310, 12_640]);
    expect((await t.api('POST', url, { date: plusDays(1), value: 13_000 })).status).toBe(400);
    expect((await t.api('POST', url, { value: -1 })).status).toBe(400);

    // Taking a correction away puts back the reading it replaced (12,310 on the 1st of November).
    const removed = await t.api<HouseMeter>('DELETE', `${url}/${edited.body.readings[1].id}`);
    expect(removed.body.readings.map((r) => [r.date, r.value, r.usage])).toEqual([
      ['2026-12-01', 12_610, 300],
      ['2026-11-01', 12_310, 310],
      ['2026-10-01', 12_000, null],
    ]);
  });

  it('estimates a daily cost when Renewals knows the tariff', async () => {
    t.app.services.energy = { electricityUnitRate: () => 25, gasUnitRate: () => 6 };
    const elec = await t.api<HouseMeter>('POST', '/api/house/meters', { kind: 'electricity' });
    await t.api('POST', `/api/house/meters/${elec.body.id}/readings`, { date: '2026-11-01', value: 1000 });
    const e = await t.api<HouseMeter>('POST', `/api/house/meters/${elec.body.id}/readings`, { date: '2026-12-01', value: 1300 });
    expect(e.body.estimatedCostPerDay).toBe(2.5); // 10 kWh a day at 25p

    const gas = await t.api<HouseMeter>('POST', '/api/house/meters', { kind: 'gas' });
    expect(gas.body.unit).toBe('m³');
    await t.api('POST', `/api/house/meters/${gas.body.id}/readings`, { date: '2026-11-01', value: 500 });
    const g = await t.api<HouseMeter>('POST', `/api/house/meters/${gas.body.id}/readings`, { date: '2026-12-01', value: 590 });
    expect(g.body.estimatedCostPerDay).toBe(2.02); // 3 m³ × 11.22 kWh × 6p

    const water = await t.api<HouseMeter>('POST', '/api/house/meters', { kind: 'water' });
    expect(water.body.estimatedCostPerDay).toBeNull();
    t.app.services.energy = undefined;
    expect((await t.api<HouseMeter>('GET', `/api/house/meters/${elec.body.id}`)).body.estimatedCostPerDay).toBeNull();
  });

  it('sends a monthly reading reminder only while there are meters to read', async () => {
    expect(agenda(t, TODAY, plusDays(60))).toHaveLength(0); // no meters, no nagging
    const meter = await t.api<HouseMeter>('POST', '/api/house/meters', { kind: 'electricity' });
    await t.api('POST', '/api/house/meters', { kind: 'gas' });
    await t.api('PATCH', '/api/house/settings', { meterReminderDay: 10 });

    let items = agenda(t, TODAY, plusDays(60));
    expect(items.map((a) => [a.id, a.date])).toEqual([
      ['meter-readings:2026-12', '2026-12-10'],
      ['meter-readings:2027-01', '2027-01-10'],
    ]);
    expect(items[0]).toMatchObject({ title: 'Take your meter readings', remindDaysBefore: [0], adultOnly: true });
    expect(items[0].detail).toContain('electricity, gas');
    let summary = await t.api<HouseSummary>('GET', '/api/house/summary');
    expect(summary.body.attention.find((a) => a.kind === 'meter')).toMatchObject({ severity: 'info', title: 'Meter readings are due' });

    // One meter read this month: still a nudge for the other.
    await t.api('POST', `/api/house/meters/${meter.body.id}/readings`, { value: 100 });
    expect(agenda(t, TODAY, plusDays(60))).toHaveLength(2);
    // Both read: December's reminder goes away.
    const all = await t.api<HouseMeter[]>('GET', '/api/house/meters');
    await t.api('POST', `/api/house/meters/${all.body[1].id}/readings`, { value: 50 });
    items = agenda(t, TODAY, plusDays(60));
    expect(items.map((a) => a.id)).toEqual(['meter-readings:2027-01']);
    summary = await t.api<HouseSummary>('GET', '/api/house/summary');
    expect(summary.body.attention.some((a) => a.kind === 'meter')).toBe(false);

    await t.api('PATCH', '/api/house/settings', { meterReminder: false });
    expect(agenda(t, TODAY, plusDays(60))).toHaveLength(0);
    expect((await t.api('DELETE', `/api/house/meters/${meter.body.id}`)).status).toBe(200);
    expect((await t.api<HouseMeter[]>('GET', '/api/house/meters')).body).toHaveLength(1);
  });
});

/* ─────────────────────────────────── Contacts ───────────────────────────────── */

describe('contacts', () => {
  it('keeps tradespeople, and unlinks them cleanly when deleted', async () => {
    const c = await t.api('POST', '/api/house/contacts', { name: 'Aisha Khan', trade: 'Electrician', phone: '07700 900123', rating: 5, wouldUseAgain: true });
    expect(c.body).toMatchObject({ name: 'Aisha Khan', trade: 'Electrician', rating: 5, wouldUseAgain: true, lastUsed: null });
    expect((await t.api('POST', '/api/house/contacts', { name: 'X', rating: 6 })).status).toBe(400);
    expect((await t.api('POST', '/api/house/contacts', { trade: 'Plumber' })).status).toBe(400);

    const job = await t.api<HouseJob>('POST', '/api/house/jobs', { templateKey: 'eicr', contactId: c.body.id });
    await t.api('POST', `/api/house/jobs/${job.body.id}/done`, {});
    const project = await t.api<HouseProject>('POST', '/api/house/projects', { name: 'Rewire the garage' });
    const quoted = await t.api<HouseProject>('POST', `/api/house/projects/${project.body.id}/quotes`, { contactId: c.body.id, amount: 1800 });
    expect(quoted.body.quotes[0]).toMatchObject({ from: 'Aisha Khan', contactId: c.body.id });

    expect((await t.api('DELETE', `/api/house/contacts/${c.body.id}`)).status).toBe(200);
    const after = await t.api<HouseJob>('GET', `/api/house/jobs/${job.body.id}`);
    expect(after.body).toMatchObject({ contactId: null, contactName: null });
    expect(after.body.history[0]).toMatchObject({ contactId: null, contactName: null });
    const p = await t.api<HouseProject>('GET', `/api/house/projects/${project.body.id}`);
    expect(p.body.quotes[0]).toMatchObject({ from: 'Aisha Khan', contactId: null }); // the name stays on the quote
  });
});

/* ─────────────────────────────────── Projects ───────────────────────────────── */

describe('projects', () => {
  it('tracks tasks, quotes and spending against the budget', async () => {
    const created = await t.api<HouseProject>('POST', '/api/house/projects', { name: 'New bathroom', room: 'Bathroom', budget: 6000 });
    expect(created.body).toMatchObject({ status: 'idea', spent: 0, quoted: 0, remaining: 6000, plannedSpend: 6000 });
    const url = `/api/house/projects/${created.body.id}`;

    await t.api('POST', `${url}/tasks`, { title: 'Choose tiles' });
    const tasks = await t.api<HouseProject>('POST', `${url}/tasks`, { title: 'Book the plumber' });
    const ticked = await t.api<HouseProject>('PATCH', `${url}/tasks/${tasks.body.tasks[0].id}`, { done: true });
    expect(ticked.body.tasks.map((x) => [x.title, x.done])).toEqual([
      ['Choose tiles', true],
      ['Book the plumber', false],
    ]);

    await t.api('POST', `${url}/quotes`, { from: 'Bath & Beyond Ltd', amount: 6400, date: '2026-11-20' });
    const q = await t.api<HouseProject>('POST', `${url}/quotes`, { from: 'Avon Bathrooms', amount: 5200 });
    const cheap = q.body.quotes.find((x) => x.from === 'Avon Bathrooms')!;
    const accepted = await t.api<HouseProject>('PATCH', `${url}/quotes/${cheap.id}`, { accepted: true });
    expect(accepted.body).toMatchObject({ quoted: 5200, plannedSpend: 5200, remaining: 6000 });

    await t.api('POST', `${url}/spending`, { amount: 1500, description: 'Deposit', date: '2026-12-01' });
    const spent = await t.api<HouseProject>('POST', `${url}/spending`, { amount: 349.99, description: 'Tiles' });
    expect(spent.body).toMatchObject({ spent: 1849.99, remaining: 4150.01, plannedSpend: 3350.01 });
    expect(spent.body.spending.map((s) => [s.description, s.date])).toEqual([
      ['Tiles', TODAY],
      ['Deposit', '2026-12-01'],
    ]);

    expect((await t.api('POST', `${url}/spending`, { amount: 0 })).status).toBe(400);
    expect((await t.api('POST', `${url}/quotes`, { from: 'No amount' })).status).toBe(400);
    expect((await t.api('PATCH', `${url}/tasks/nope`, { done: true })).status).toBe(404);
    expect((await t.api('PATCH', url, { startDate: '2027-03-01', targetDate: '2027-02-01' })).status).toBe(400);
    expect((await t.api('DELETE', `${url}/tasks/${tasks.body.tasks[1].id}`)).body.tasks).toHaveLength(1);
  });

  it('reports dates and planned spend only for projects that are really happening', async () => {
    const idea = await t.api<HouseProject>('POST', '/api/house/projects', { name: 'Loft conversion', budget: 40_000, targetDate: plusDays(50) });
    expect(agenda(t, TODAY, plusDays(120))).toHaveLength(0);
    expect(costs(t)).toHaveLength(0);

    const planned = await t.api<HouseProject>('PATCH', `/api/house/projects/${idea.body.id}`, { status: 'planning', startDate: plusDays(20) });
    let items = agenda(t, TODAY, plusDays(120));
    expect(items.map((a) => [a.title, a.date, a.remindDaysBefore])).toEqual([
      ['Loft conversion starts', plusDays(20), [7, 1]],
      ['Loft conversion: target finish', plusDays(50), [7]],
    ]);
    expect(costs(t)).toEqual([
      {
        id: `project:${planned.body.id}`,
        module: 'house',
        label: 'Loft conversion (home project)',
        category: 'housing',
        amount: 40_000,
        frequency: 'one-off',
        nextDue: plusDays(20),
        endsOn: null,
        url: `/house/projects/${planned.body.id}`,
        estimated: true,
        kind: 'planned', // money the family means to spend, not a bill
        subject: null,
        partOf: null,
      },
    ]);

    // Under way: the start reminder goes, and what is left moves to the target date.
    await t.api('PATCH', `/api/house/projects/${idea.body.id}`, { status: 'in-progress', startDate: plusDays(-3) });
    await t.api('POST', `/api/house/projects/${idea.body.id}/spending`, { amount: 12_000 });
    items = agenda(t, TODAY, plusDays(120));
    expect(items.map((a) => a.title)).toEqual(['Loft conversion: target finish']);
    expect(costs(t)[0]).toMatchObject({ amount: 28_000, nextDue: plusDays(50) });

    // No date at all: nothing to put in a month.
    const undated = await t.api<HouseProject>('POST', '/api/house/projects', { name: 'Paint the hall', status: 'planning', budget: 200 });
    expect(costs(t).some((c) => c.id === `project:${undated.body.id}`)).toBe(false);

    // Past its target: flagged on the overview, and the cost is counted from today.
    await t.api('PATCH', `/api/house/projects/${idea.body.id}`, { targetDate: plusDays(-1) });
    expect(costs(t)[0].nextDue).toBe(TODAY);
    const summary = await t.api<HouseSummary>('GET', '/api/house/summary');
    expect(summary.body.attention.find((a) => a.kind === 'project')?.title).toBe('Loft conversion is past its target date');
    expect(summary.body.counts.projectsActive).toBe(2);

    await t.api('PATCH', `/api/house/projects/${idea.body.id}`, { status: 'done' });
    expect(costs(t)).toHaveLength(0);
    expect((await t.api('DELETE', `/api/house/projects/${idea.body.id}`)).status).toBe(200);
    expect((await t.api('GET', `/api/house/projects/${idea.body.id}`)).status).toBe(404);
  });
});

/* ─────────────────────────────────── Summary ────────────────────────────────── */

describe('summary', () => {
  it('is calm for a brand-new home', async () => {
    const s = await t.api<HouseSummary>('GET', '/api/house/summary');
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({
      attention: [],
      nextMaintenance: null,
      mortgage: null,
      counts: { items: 0, inventoryValue: 0, jobs: 0, jobsOverdue: 0, utilities: 0, meters: 0, contacts: 0, projectsActive: 0 },
      monthlyBills: 0,
      yearlyMaintenance: 0,
    });
    expect(s.body.checklist.done).toBe(0);
  });

  it('separates what needs attention from what is only coming up', async () => {
    await t.api('POST', '/api/house/jobs', { templateKey: 'boiler-service', nextDue: plusDays(-10) });
    await t.api('POST', '/api/house/jobs', { title: 'Sweep the chimney', intervalMonths: 12, nextDue: plusDays(6) });
    // A deal ending in about five months is inside the six-month window, but it is not urgent.
    const mortgage = await t.api('POST', '/api/house/mortgage/parts', { lender: 'Halifax', balance: 150_000, fixedEnds: plusDays(150) });
    expect(mortgage.status).toBe(200);
    const s = (await t.api<HouseSummary>('GET', '/api/house/summary')).body;
    const horizon = (kind: string, severity?: string) => s.attention.find((a) => a.kind === kind && (!severity || a.severity === severity))?.horizon;
    expect(s.attention.find((a) => a.kind === 'maintenance' && a.severity === 'overdue')!.horizon).toBe('now');
    expect(s.attention.find((a) => a.title === 'Sweep the chimney')!.horizon).toBe('now');
    expect(horizon('mortgage')).toBe('later');
    // Overdue work still comes first.
    expect(s.attention[0].severity).toBe('overdue');
  });

  it('puts the most pressing things first', async () => {
    const overdue = await t.api<HouseJob>('POST', '/api/house/jobs', { templateKey: 'boiler-service', nextDue: plusDays(-10) });
    const soon = await t.api<HouseJob>('POST', '/api/house/jobs', { title: 'Sweep the chimney', intervalMonths: 12, nextDue: plusDays(6) });
    await t.api('POST', '/api/house/jobs', { title: 'Far off', intervalMonths: 12, nextDue: plusDays(200) });
    await t.api('POST', '/api/house/items', { name: 'Oven', price: 500, warrantyEnds: plusDays(12) });
    await t.api('POST', '/api/house/mortgage/parts', { lender: 'Halifax', balance: 150_000, fixedEnds: plusDays(-2) });
    await t.api('POST', '/api/house/meters', { kind: 'water' });

    const s = await t.api<HouseSummary>('GET', '/api/house/summary');
    expect(s.body.attention.map((a) => [a.kind, a.severity])).toEqual([
      ['maintenance', 'overdue'],
      ['mortgage', 'overdue'],
      ['maintenance', 'soon'],
      ['warranty', 'soon'],
      ['meter', 'info'],
    ]);
    expect(s.body.attention[0]).toMatchObject({ id: `job:${overdue.body.id}`, title: 'Boiler service', detail: 'Was due 10 days ago', url: `/house/maintenance?job=${overdue.body.id}` });
    expect(s.body.attention[1].title).toBe('Mortgage fixed rate has ended');
    expect(s.body.attention[2]).toMatchObject({ id: `job:${soon.body.id}`, detail: 'Due in 6 days' });
    expect(s.body.nextMaintenance).toMatchObject({ id: overdue.body.id, daysLeft: -10 });
    expect(s.body.counts).toMatchObject({ items: 1, inventoryValue: 500, jobs: 3, jobsOverdue: 1, meters: 1 });
  });
});

/* ─────────────────────────── After the independent review ─────────────────────────── */

function multipart(fields: [string, string][], name: string, data: Buffer, type: string) {
  const b = `----x${Math.random().toString(36).slice(2)}`;
  const chunks = [
    ...fields.map(([n, v]) => Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`)),
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${b}--\r\n`),
  ];
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${b}` } };
}
async function upload(t: TestApp, ownerType: string, ownerId: string): Promise<number> {
  const { payload, headers } = multipart([['ownerType', ownerType], ['ownerId', ownerId]], 'note.txt', Buffer.from('hello\n'), 'text/plain');
  return (await t.app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { ...headers, cookie: t.cookie } })).statusCode;
}
const rows = (t: TestApp, sql: string, ...args: unknown[]): number => (t.app.db.prepare(sql).get(...args) as { n: number }).n;
const files = (t: TestApp, ownerType: string): number => rows(t, 'SELECT COUNT(*) AS n FROM attachments WHERE owner_type = ?', ownerType);

/** Record what is published on the bus from here on. */
function listen(t: TestApp): string[] {
  const topics: string[] = [];
  const publish = t.app.bus.publish.bind(t.app.bus);
  t.app.bus.publish = ((topic: string, ...rest: unknown[]) => {
    topics.push(topic);
    return (publish as (...a: unknown[]) => unknown)(topic, ...rest);
  }) as typeof t.app.bus.publish;
  return topics;
}

describe('access: every route in the module, as a child and as the wall display', () => {
  /** The module's real route table, read from its source so a new route cannot be forgotten here. */
  function routeTable(): { method: Method; url: string }[] {
    const dir = path.dirname(new URL(import.meta.url).pathname);
    const out: { method: Method; url: string }[] = [];
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      for (const m of fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/app\.(get|post|patch|put|delete)(?:<[^>]*>)?\(\s*'(\/api\/house[^']*)'/g)) {
        out.push({ method: m[1].toUpperCase() as Method, url: m[2] });
      }
    }
    return out;
  }

  it('refuses all of them except reading the emergency page', async () => {
    const table = routeTable();
    expect(table.length).toBeGreaterThan(60);
    expect(table.filter((r) => r.method !== 'GET').length).toBeGreaterThan(40);

    // Real records, so that a route let through by mistake would do something rather than 404.
    const item = (await t.api('POST', '/api/house/items', { name: 'Fridge' })).body;
    const job = (await t.api('POST', '/api/house/jobs', { title: 'Sweep', intervalMonths: 12 })).body;
    const done = (await t.api<HouseJob>('POST', `/api/house/jobs/${job.id}/done`, {})).body.history[0];
    const part = (await t.api('POST', '/api/house/mortgage/parts', { lender: 'Nationwide', balance: 180_000 })).body as HouseMortgageView;
    const over = (await t.api<HouseMortgageView>('POST', `/api/house/mortgage/parts/${part.id}/overpayments`, { amount: 100 })).body;
    const utility = (await t.api('POST', '/api/house/utilities', { kind: 'water' })).body;
    const meter = (await t.api<HouseMeter>('POST', '/api/house/meters', { kind: 'gas' })).body;
    const reading = (await t.api<HouseMeter>('POST', `/api/house/meters/${meter.id}/readings`, { value: 10 })).body.readings[0];
    const contact = (await t.api('POST', '/api/house/contacts', { name: 'Dev' })).body;
    const project = (await t.api<HouseProject>('POST', '/api/house/projects', { name: 'Bathroom' })).body;
    await t.api('POST', `/api/house/projects/${project.id}/tasks`, { title: 'Quotes' });
    await t.api('POST', `/api/house/projects/${project.id}/quotes`, { amount: 100 });
    const full = (await t.api<HouseProject>('POST', `/api/house/projects/${project.id}/spending`, { amount: 5 })).body;
    const info = (await t.api<HouseEmergencyInfo>('GET', '/api/house/emergency')).body;
    const check = (await t.api('POST', '/api/house/checklist', { title: 'Mine' })).body;
    // A move shared with the family: its one open route answers children and the wall display.
    const move = (await t.api('POST', '/api/house/moving', { kind: 'buying', movingDay: plusDays(60), shareWithFamily: true })).body;
    const moveWithLine = (await t.api('POST', `/api/house/moving/${move.id}/addresses`, { name: 'Gym' })).body;

    const fill = (url: string): string => {
      const own: [RegExp, string][] = [
        [/^\/api\/house\/items\/:id/, item.id],
        [/^\/api\/house\/jobs\/:id/, job.id],
        [/^\/api\/house\/mortgage\/parts\/:id/, part.id],
        [/^\/api\/house\/utilities\/:id/, utility.id],
        [/^\/api\/house\/meters\/:id/, meter.id],
        [/^\/api\/house\/contacts\/:id/, contact.id],
        [/^\/api\/house\/projects\/:id/, project.id],
        [/^\/api\/house\/emergency\/numbers\/:id/, info.numbers[0].id],
        [/^\/api\/house\/emergency\/places\/:id/, info.places[0].id],
        [/^\/api\/house\/checklist\/:id/, check.id],
        [/^\/api\/house\/moving\/:id/, move.id],
      ];
      const first = own.find(([re]) => re.test(url));
      let filled = first ? url.replace(':id', first[1]) : url;
      const child: Record<string, string> = {
        ':entryId': url.includes('/jobs/') ? done.id : url.includes('/overpayments/') ? over.overpayments[0].id : over.balances[0].id,
        ':readingId': reading.id,
        ':taskId': full.tasks[0].id,
        ':quoteId': full.quotes[0].id,
        ':spendId': full.spending[0].id,
        ':stepId': move.steps[0].id,
        ':key': encodeURIComponent(moveWithLine.addresses.find((a: { custom: boolean }) => a.custom).key),
      };
      for (const [name, id] of Object.entries(child)) filled = filled.replace(name, id);
      expect(filled, `unfilled parameter in ${url}`).not.toContain(':');
      return filled;
    };

    const kid = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    for (const route of table) {
      const url = fill(route.url);
      const open = route.method === 'GET' && (route.url === '/api/house/emergency' || route.url === '/api/house/moving/family');
      for (const [who, cookie] of [['child', kid.cookie], ['display', display]] as const) {
        const res = await as(t, cookie, route.method, url, route.method === 'GET' || route.method === 'DELETE' ? undefined : {});
        expect(res.status, `${who} ${route.method} ${route.url}`).toBe(open ? 200 : 403);
      }
    }
    // Nothing was changed or removed along the way.
    expect((await t.api<HouseInventory>('GET', '/api/house/items')).body.items).toHaveLength(1);
    expect((await t.api<HouseProject>('GET', `/api/house/projects/${project.id}`)).body).toMatchObject({ tasks: [{}], quotes: [{}], spending: [{}] });
    expect((await t.api<HouseEmergencyInfo>('GET', '/api/house/emergency')).body.numbers).toHaveLength(info.numbers.length);
    expect((await t.api('GET', '/api/house/moving')).body.move).toMatchObject({ id: move.id, status: 'active' });
  });
});

describe('deleting takes everything that hung off the record with it', () => {
  it('rows and files, for every kind of record', async () => {
    const contact = (await t.api('POST', '/api/house/contacts', { name: 'Dev' })).body;
    const item = (await t.api('POST', '/api/house/items', { name: 'Fridge' })).body;
    const job = (await t.api('POST', '/api/house/jobs', { title: 'Sweep', intervalMonths: 12, contactId: contact.id })).body;
    await t.api('POST', `/api/house/jobs/${job.id}/done`, {});
    const part = (await t.api('POST', '/api/house/mortgage/parts', { lender: 'Nationwide', balance: 180_000 })).body;
    await t.api('POST', `/api/house/mortgage/parts/${part.id}/overpayments`, { amount: 100 });
    const utility = (await t.api('POST', '/api/house/utilities', { kind: 'water' })).body;
    const meter = (await t.api<HouseMeter>('POST', '/api/house/meters', { kind: 'gas' })).body;
    const reading = (await t.api<HouseMeter>('POST', `/api/house/meters/${meter.id}/readings`, { value: 10 })).body.readings[0];
    const project = (await t.api<HouseProject>('POST', '/api/house/projects', { name: 'Bathroom' })).body;
    await t.api('POST', `/api/house/projects/${project.id}/tasks`, { title: 'Quotes' });
    await t.api('POST', `/api/house/projects/${project.id}/spending`, { amount: 5 });
    const quote = (await t.api<HouseProject>('POST', `/api/house/projects/${project.id}/quotes`, { amount: 100, contactId: contact.id })).body.quotes[0];
    const move = (await t.api('POST', '/api/house/moving', { kind: 'buying' })).body;

    const owners: [string, string][] = [
      ['house.item', item.id],
      ['house.job', job.id],
      ['house.mortgage', part.id],
      ['house.utility', utility.id],
      ['house.reading', reading.id],
      ['house.project', project.id],
      ['house.quote', quote.id],
      ['house.move', move.id],
    ];
    expect(owners.map(([type]) => type).sort()).toEqual(Object.keys(ATTACHMENT_TABLES).sort());
    for (const [type, id] of owners) expect(await upload(t, type, id), type).toBe(200);
    expect(rows(t, "SELECT COUNT(*) AS n FROM attachments WHERE owner_type LIKE 'house.%'")).toBe(8);

    for (const url of [`items/${item.id}`, `jobs/${job.id}`, `mortgage/parts/${part.id}`, `utilities/${utility.id}`, `meters/${meter.id}`, `projects/${project.id}`, `moving/${move.id}`]) {
      expect((await t.api('DELETE', `/api/house/${url}`)).status, url).toBe(200);
    }
    for (const table of ['house_items', 'house_jobs', 'house_job_history', 'house_mortgages', 'house_mortgage_balances', 'house_mortgage_overpayments', 'house_utilities', 'house_meters', 'house_meter_readings', 'house_projects', 'house_project_tasks', 'house_project_quotes', 'house_project_spending', 'house_moves', 'house_move_steps']) {
      expect(rows(t, `SELECT COUNT(*) AS n FROM ${table}`), table).toBe(0);
    }
    // The files wait in Recently deleted with their records, and go when those are deleted for good.
    expect(rows(t, "SELECT COUNT(*) AS n FROM attachments WHERE owner_type LIKE 'house.%'")).toBe(8);
    const deleted = (await t.api<{ id: string; module: string }[]>('GET', '/api/trash')).body.filter((d) => d.module === 'house');
    expect(deleted).toHaveLength(7);
    for (const d of deleted) expect((await t.api('DELETE', `/api/trash/${d.id}`)).status).toBe(200);
    expect(rows(t, "SELECT COUNT(*) AS n FROM attachments WHERE owner_type LIKE 'house.%'")).toBe(0);
    // The tradesperson they were linked to is untouched.
    expect((await t.api('GET', '/api/house/contacts')).body).toHaveLength(1);
  });

  it('a single reading or quote takes its own files', async () => {
    const meter = (await t.api<HouseMeter>('POST', '/api/house/meters', { kind: 'gas' })).body;
    const reading = (await t.api<HouseMeter>('POST', `/api/house/meters/${meter.id}/readings`, { value: 10 })).body.readings[0];
    const project = (await t.api<HouseProject>('POST', '/api/house/projects', { name: 'Bathroom' })).body;
    const quote = (await t.api<HouseProject>('POST', `/api/house/projects/${project.id}/quotes`, { amount: 100 })).body.quotes[0];
    expect(await upload(t, 'house.reading', reading.id)).toBe(200);
    expect(await upload(t, 'house.quote', quote.id)).toBe(200);
    await t.api('DELETE', `/api/house/meters/${meter.id}/readings/${reading.id}`);
    await t.api('DELETE', `/api/house/projects/${project.id}/quotes/${quote.id}`);
    expect(files(t, 'house.reading') + files(t, 'house.quote')).toBe(0);
  });

  it('files cannot be attached to a house record that does not exist', async () => {
    const item = (await t.api('POST', '/api/house/items', { name: 'Fridge' })).body;
    expect(await upload(t, 'house.item', item.id)).toBe(200);
    expect(await upload(t, 'house.item', 'made-up-id')).not.toBe(200);
    expect(await upload(t, 'house.mortgage', item.id)).not.toBe(200); // right id, wrong kind of record
    expect(await upload(t, 'house.madeup', item.id)).not.toBe(200);
    expect(rows(t, "SELECT COUNT(*) AS n FROM attachments WHERE owner_type LIKE 'house.%'")).toBe(1);
  });
});

describe('what Money is told', () => {
  it('a job spread over the year has no payment date; a rare one with a date is the real bill', () => {
    const job = { id: 'j', title: 'Job', template_key: null, typical_cost: 100 };
    // £100 every six months is £200 a year, but there is no day on which £200 is paid.
    expect(jobCost({ ...job, interval_months: 6, next_due: '2027-02-01' })).toMatchObject({ amount: 200, frequency: 'yearly', nextDue: null, kind: 'estimated', estimated: true });
    expect(jobCost({ ...job, interval_months: 2, next_due: '2027-02-01' })).toMatchObject({ amount: 600, frequency: 'yearly', nextDue: null });
    expect(jobCost({ ...job, interval_months: 1, next_due: '2027-02-01' })).toMatchObject({ amount: 100, frequency: 'monthly', nextDue: '2027-02-01' });
    expect(jobCost({ ...job, interval_months: 3, next_due: '2027-02-01' })).toMatchObject({ amount: 100, frequency: 'quarterly', nextDue: '2027-02-01' });
    expect(jobCost({ ...job, interval_months: 12, next_due: '2027-02-01' })).toMatchObject({ amount: 100, frequency: 'yearly', nextDue: '2027-02-01' });
    expect(jobCost({ ...job, interval_months: 12, next_due: null })).toMatchObject({ amount: 100, frequency: 'yearly', nextDue: null });
    // Every five years: £100 on the day when we know it, otherwise £20 a year with no date.
    expect(jobCost({ ...job, interval_months: 60, next_due: '2029-05-01' })).toMatchObject({ amount: 100, frequency: 'one-off', nextDue: '2029-05-01' });
    expect(jobCost({ ...job, interval_months: 60, next_due: null })).toMatchObject({ amount: 20, frequency: 'yearly', nextDue: null });
    // One-offs count once they have a date; no cost, nothing to report.
    expect(jobCost({ ...job, interval_months: null, next_due: '2027-02-01' })).toMatchObject({ amount: 100, frequency: 'one-off', nextDue: '2027-02-01' });
    expect(jobCost({ ...job, interval_months: null, next_due: null })).toBeNull();
    expect(jobCost({ ...job, typical_cost: null, interval_months: 12, next_due: null })).toBeNull();
    // Only the boiler service is something Renewals might hold too.
    expect(jobCost({ ...job, template_key: 'boiler-service', interval_months: 12, next_due: null })?.subject).toBe('boiler-service');
    expect(jobCost({ ...job, template_key: 'gas-safety', interval_months: 12, next_due: null })?.subject).toBeNull();
  });

  it('a job can be left out of the budget, like a bill', async () => {
    const boiler = await t.api<HouseJob>('POST', '/api/house/jobs', { templateKey: 'boiler-service' });
    expect(boiler.body.inBudget).toBe(true);
    expect(costs(t)).toHaveLength(1);
    const off = await t.api<HouseJob>('PATCH', `/api/house/jobs/${boiler.body.id}`, { inBudget: false }); // the service plan is in Renewals
    expect(off.body.inBudget).toBe(false);
    expect(costs(t)).toHaveLength(0);
    // Still on the agenda, and still in the "about £x a year" figure on the page.
    expect(agenda(t, TODAY, plusDays(30))).toHaveLength(1);
    await t.api('PATCH', `/api/house/jobs/${boiler.body.id}`, { inBudget: true });
    expect(costs(t)).toHaveLength(1);
    expect((await t.api('POST', '/api/house/jobs', { title: 'Sweep', typicalCost: 70, intervalMonths: 12, inBudget: false })).body.inBudget).toBe(false);
  });

  it('every kind of bill says which real-world bill it is', async () => {
    const kinds = ['energy', 'electricity', 'gas', 'water', 'broadband', 'council-tax', 'tv-licence', 'home-insurance', 'phone', 'other'];
    for (const kind of kinds) {
      const made = await t.api<HouseUtility>('POST', '/api/house/utilities', { kind, cost: 10 });
      expect(made.status, kind).toBe(200);
    }
    const subjects = Object.fromEntries((await t.api<HouseUtility[]>('GET', '/api/house/utilities')).body.map((u) => [u.kind, u.subject]));
    expect(subjects).toEqual({
      energy: 'energy',
      electricity: 'energy',
      gas: 'energy',
      water: 'water',
      broadband: 'broadband',
      'council-tax': 'council-tax',
      'tv-licence': 'tv-licence',
      'home-insurance': 'home-insurance',
      phone: 'mobile',
      other: null,
    });
    const c = costs(t);
    expect(c).toHaveLength(kinds.length);
    expect(c.every((x) => x.kind === 'committed' && !x.estimated)).toBe(true);
    expect(c.filter((x) => x.subject === null).map((x) => x.label)).toEqual(['Other bill']);
  });

  it('a yearly bill is due when it renews; a monthly one on its payment day', async () => {
    const insurance = await t.api<HouseUtility>('POST', '/api/house/utilities', { kind: 'home-insurance', cost: 312, costPeriod: 'year', contractEnds: plusDays(90), paymentDay: 5 });
    expect(costs(t)[0]).toMatchObject({ frequency: 'yearly', nextDue: plusDays(90) });
    // A renewal date that has gone by is no use as a next payment.
    await t.api('PATCH', `/api/house/utilities/${insurance.body.id}`, { contractEnds: plusDays(-5) });
    expect(costs(t)[0].nextDue).toBeNull();
    await t.api('PATCH', `/api/house/utilities/${insurance.body.id}`, { contractEnds: null });
    expect(costs(t)[0].nextDue).toBeNull();
    await t.api('PATCH', `/api/house/utilities/${insurance.body.id}`, { costPeriod: 'month', contractEnds: plusDays(90) });
    expect(costs(t)[0]).toMatchObject({ frequency: 'monthly', nextDue: '2027-01-05' });
  });

  it('tells an open Money screen when a figure it adds up changes — and only then', async () => {
    const topics = listen(t);
    // The activity log and Recently deleted have topics of their own; this is about Money.
    const since = (): string[] => topics.splice(0).filter((x) => x !== 'activity' && x !== 'trash');

    const part = (await t.api('POST', '/api/house/mortgage/parts', { lender: 'Nationwide', balance: 180_000, monthlyPayment: 900 })).body;
    expect(since()).toEqual(expect.arrayContaining(['house', 'agenda', 'money']));
    await t.api('POST', `/api/house/mortgage/parts/${part.id}/balances`, { balance: 179_000 });
    expect(since()).toContain('money');
    const utility = (await t.api('POST', '/api/house/utilities', { kind: 'water', cost: 40 })).body;
    expect(since()).toContain('money');
    await t.api('PATCH', `/api/house/utilities/${utility.id}`, { cost: 45 });
    expect(since()).toContain('money');
    await t.api('DELETE', `/api/house/utilities/${utility.id}`);
    expect(since()).toContain('money');
    const job = (await t.api('POST', '/api/house/jobs', { title: 'Sweep', typicalCost: 70, intervalMonths: 12 })).body;
    expect(since()).toContain('money');
    await t.api('POST', `/api/house/jobs/${job.id}/done`, {});
    expect(since()).toContain('money');
    const project = (await t.api('POST', '/api/house/projects', { name: 'Bathroom', status: 'planning', budget: 5000, startDate: plusDays(30) })).body;
    expect(since()).toContain('money');
    await t.api('POST', `/api/house/projects/${project.id}/spending`, { amount: 100 });
    expect(since()).toContain('money');

    // Things Money does not add up leave it alone.
    await t.api('POST', '/api/house/items', { name: 'Fridge', price: 400 });
    await t.api('POST', '/api/house/contacts', { name: 'Dev' });
    await t.api('POST', `/api/house/projects/${project.id}/tasks`, { title: 'Quotes' });
    await t.api('POST', '/api/house/meters', { kind: 'gas' });
    await t.api('POST', '/api/house/emergency/places', { label: 'Outside tap' });
    expect(since()).not.toContain('money');

    // Money switched off: nothing to tell.
    await t.api('PATCH', '/api/settings', { disabledModules: ['money'] });
    since();
    await t.api('PATCH', `/api/house/mortgage/parts/${part.id}`, { monthlyPayment: 950 });
    expect(since()).toEqual(['house', 'agenda']);
  });
});

describe('mortgage edge cases', () => {
  const PART = { lender: 'Nationwide', startDate: '2026-06-01', originalLoan: 200_000, interestRate: 5, monthlyPayment: 1169.18, paymentDay: 1, termEnds: '2051-06-01', overpaymentAllowancePct: 10 };

  it('the allowance year of a mortgage begun on 29 February never loses a day', () => {
    expect(allowanceYear('anniversary', '2024-02-29', '2028-02-28')).toEqual({ start: '2027-02-28', end: '2028-02-28' });
    expect(allowanceYear('anniversary', '2024-02-29', '2028-02-29')).toEqual({ start: '2028-02-29', end: '2029-02-27' });
    expect(allowanceYear('anniversary', '2024-02-29', '2025-02-27')).toEqual({ start: '2024-02-29', end: '2025-02-27' });
    // Every day for nine years sits inside its own year, and each year starts the day after the last one ended.
    let previous = allowanceYear('anniversary', '2024-02-29', '2024-02-29');
    for (let day = '2024-02-29'; day <= '2033-03-01'; day = plusDays(1, day)) {
      const year = allowanceYear('anniversary', '2024-02-29', day);
      expect(day >= year.start && day <= year.end, day).toBe(true);
      if (year.start !== previous.start) expect(year.start, day).toBe(plusDays(1, previous.end));
      previous = year;
    }
    // The same holds for the other awkward start dates.
    for (const start of ['2023-01-31', '2024-12-31', '2025-03-01']) {
      let last = allowanceYear('anniversary', start, start);
      for (let day = start; day <= plusDays(365 * 5, start); day = plusDays(1, day)) {
        const year = allowanceYear('anniversary', start, day);
        expect(day >= year.start && day <= year.end, `${start} ${day}`).toBe(true);
        if (year.start !== last.start) expect(year.start).toBe(plusDays(1, last.end));
        last = year;
      }
    }
  });

  it('an overpayment what-if is measured against what is left of the allowance', async () => {
    const part = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', PART);
    const url = `/api/house/mortgage/parts/${part.body.id}`;
    const fresh = await t.api<HouseMortgageEstimate>('GET', `${url}/estimate?extraMonthly=500`);
    expect(fresh.body.overpayment?.overAllowanceBy).toBe(0); // £6,000 of a £20,000 allowance
    const paid = await t.api<HouseMortgageView>('POST', `${url}/overpayments`, { amount: 15_000, date: '2026-09-15' });
    expect(paid.body.allowance).toMatchObject({ limit: 20_000, used: 15_000, remaining: 5000 });
    const after = await t.api<HouseMortgageEstimate>('GET', `${url}/estimate?extraMonthly=500`);
    expect(after.body.overpayment?.overAllowanceBy).toBe(1000); // £6,000 against the £5,000 still free
    expect((await t.api<HouseMortgageEstimate>('GET', `${url}/estimate?lumpSum=5000`)).body.overpayment?.overAllowanceBy).toBe(0);
  });

  it('past the end of the term with money owed: no made-up sums, and the payment stays in the budget', async () => {
    const part = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', { ...PART, startDate: '2001-06-01', termEnds: plusDays(-30), balance: 12_000 });
    expect(part.body).toMatchObject({ termEnded: true, termMonthsLeft: 0 });
    const url = `/api/house/mortgage/parts/${part.body.id}`;
    const est = await t.api<HouseMortgageEstimate>('GET', `${url}/estimate?rate=6&extraMonthly=100`);
    expect(est.body).toEqual({ available: false, missing: TERM_ENDED, comparison: null, overpayment: null });
    expect(TERM_ENDED).toContain('speak to your lender');
    // Still being paid, with no end date to offer.
    expect(costs(t)).toHaveLength(1);
    expect(costs(t)[0]).toMatchObject({ amount: 1169.18, endsOn: null, nextDue: '2027-01-01', subject: 'mortgage' });
    // Nothing owed any more: it is over.
    const cleared = await t.api<HouseMortgageView>('POST', `${url}/balances`, { balance: 0 });
    expect(cleared.body.termEnded).toBe(false);
    expect(costs(t)).toHaveLength(0);
    // On the last day itself the term has ended too.
    const today = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', { ...PART, termEnds: TODAY, balance: 500 });
    expect(today.body.termEnded).toBe(true);
    expect((await t.api<HouseMortgageEstimate>('GET', `/api/house/mortgage/parts/${today.body.id}/estimate?rate=6`)).body.comparison).toBeNull();
    // A term still running is unaffected.
    const running = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', { ...PART, balance: 190_000 });
    expect(running.body.termEnded).toBe(false);
    expect((await t.api<HouseMortgageEstimate>('GET', `/api/house/mortgage/parts/${running.body.id}/estimate?rate=6`)).body.comparison?.payment).toBeGreaterThan(1000);
  });

  it('no payment is promised after the last one', async () => {
    await t.api('POST', '/api/house/mortgage/parts', { ...PART, termEnds: plusDays(3), balance: 1000 }); // ends on the 10th; paid on the 1st
    expect(costs(t)[0]).toMatchObject({ endsOn: plusDays(3), nextDue: null });
  });

  it('the end of an interest-only term is a bill, not a celebration', async () => {
    const interestOnly = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', { ...PART, name: 'Interest-only part', repaymentType: 'interest-only', termEnds: plusDays(100) });
    const repayment = await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', { ...PART, termEnds: plusDays(200) });
    const items = agenda(t, TODAY, plusDays(365));
    const due = items.find((a) => a.id === `term-end:${interestOnly.body.id}`)!;
    expect(due).toMatchObject({ date: plusDays(100), title: 'Interest-only mortgage term ends — balance due', remindDaysBefore: [120, 30], adultOnly: true, notifyKind: 'house' });
    expect(due.title).not.toContain('paid off');
    expect(due.icon).not.toBe('🎉');
    expect(items.find((a) => a.id === `term-end:${repayment.body.id}`)).toMatchObject({ title: 'Mortgage paid off', icon: '🎉', remindDaysBefore: [] });
  });
});

describe('maintenance: undoing a "done"', () => {
  it('puts a recurring job back to the date it had', async () => {
    const job = await t.api<HouseJob>('POST', '/api/house/jobs', { title: 'Sweep the chimney', intervalMonths: 12, lastDone: '2025-12-20', nextDue: plusDays(5) });
    const done = await t.api<HouseJob>('POST', `/api/house/jobs/${job.body.id}/done`, {});
    expect(done.body).toMatchObject({ lastDone: TODAY, nextDue: '2027-12-07' });
    const undone = await t.api<HouseJob>('DELETE', `/api/house/jobs/${job.body.id}/history/${done.body.history[0].id}`);
    expect(undone.body).toMatchObject({ nextDue: plusDays(5), lastDone: null, status: 'soon', history: [] });
    expect(agenda(t, TODAY, plusDays(30)).map((a) => a.date)).toEqual([plusDays(5)]);
  });

  it('brings a finished one-off back, and an archived job can be reopened by hand', async () => {
    const job = await t.api<HouseJob>('POST', '/api/house/jobs', { title: 'Fix the gate', nextDue: plusDays(3) });
    const done = await t.api<HouseJob>('POST', `/api/house/jobs/${job.body.id}/done`, {});
    expect(done.body).toMatchObject({ archived: true, status: 'done', nextDue: null });
    const undone = await t.api<HouseJob>('DELETE', `/api/house/jobs/${job.body.id}/history/${done.body.history[0].id}`);
    expect(undone.body).toMatchObject({ archived: false, status: 'soon', nextDue: plusDays(3), lastDone: null });

    // Done again, then reopened with the history kept (it needs doing again after all).
    await t.api('POST', `/api/house/jobs/${job.body.id}/done`, {});
    const reopened = await t.api<HouseJob>('PATCH', `/api/house/jobs/${job.body.id}`, { archived: false, nextDue: plusDays(40) });
    expect(reopened.body).toMatchObject({ archived: false, status: 'ok', nextDue: plusDays(40) });
    expect(reopened.body.history).toHaveLength(1);
  });

  it('leaves the dates alone when they have been changed since, or when the line never moved them', async () => {
    const job = await t.api<HouseJob>('POST', '/api/house/jobs', { title: 'Service the boiler', intervalMonths: 12, nextDue: plusDays(5) });
    const url = `/api/house/jobs/${job.body.id}`;
    // An older visit filled in afterwards is history only.
    const latest = await t.api<HouseJob>('POST', `${url}/done`, {});
    const older = await t.api<HouseJob>('POST', `${url}/done`, { date: '2025-11-01' });
    const olderLine = older.body.history.find((h) => h.date === '2025-11-01')!;
    expect((await t.api<HouseJob>('DELETE', `${url}/history/${olderLine.id}`)).body).toMatchObject({ nextDue: '2027-12-07', lastDone: TODAY });
    // The family moved the next date themselves after marking it done: undoing must not overrule them.
    await t.api('PATCH', url, { nextDue: '2027-10-01' });
    const undone = await t.api<HouseJob>('DELETE', `${url}/history/${latest.body.history[0].id}`);
    expect(undone.body).toMatchObject({ nextDue: '2027-10-01', lastDone: null });
    expect((await t.api('DELETE', `${url}/history/${latest.body.history[0].id}`)).status).toBe(404);
  });

  it('undoes only the latest of two', async () => {
    const job = await t.api<HouseJob>('POST', '/api/house/jobs', { title: 'Test the alarms', intervalMonths: 1, nextDue: plusDays(-40) });
    const url = `/api/house/jobs/${job.body.id}`;
    houseCtx(t.app).now = () => new Date('2026-11-07T10:00:00.000Z');
    const first = await t.api<HouseJob>('POST', `${url}/done`, {});
    expect(first.body.nextDue).toBe('2026-12-07');
    houseCtx(t.app).now = () => new Date(NOW);
    const second = await t.api<HouseJob>('POST', `${url}/done`, {});
    expect(second.body.nextDue).toBe('2027-01-07');
    const secondLine = second.body.history.find((h) => h.date === TODAY)!;
    const firstLine = second.body.history.find((h) => h.date === '2026-11-07')!;
    // Removing the earlier line changes nothing but the history.
    expect((await t.api<HouseJob>('DELETE', `${url}/history/${firstLine.id}`)).body).toMatchObject({ nextDue: '2027-01-07', lastDone: TODAY });
    // Removing the latest goes back to what it was before that one.
    expect((await t.api<HouseJob>('DELETE', `${url}/history/${secondLine.id}`)).body).toMatchObject({ nextDue: '2026-12-07', lastDone: null });
  });
});

describe('list routes check their query strings', () => {
  it('a parameter given twice is a bad request, not a crash', async () => {
    await t.api('POST', '/api/house/items', { name: 'Fridge', room: 'Kitchen' });
    expect((await t.api('GET', '/api/house/items?q=a&q=b')).status).toBe(400);
    expect((await t.api('GET', '/api/house/items?room=Kitchen&room=Hall')).status).toBe(400);
    expect((await t.api('GET', '/api/house/items?category=appliance&category=tool')).status).toBe(400);
    expect((await t.api('GET', `/api/house/items?q=${'x'.repeat(500)}`)).status).toBe(400);
    expect((await t.api<HouseInventory>('GET', '/api/house/items?q=fri&room=Kitchen')).body.items).toHaveLength(1);
    const part = (await t.api('POST', '/api/house/mortgage/parts', { lender: 'Nationwide', balance: 180_000, interestRate: 5, termEnds: '2051-06-01' })).body;
    expect((await t.api('GET', `/api/house/mortgage/parts/${part.id}/estimate?rate=5&rate=6`)).status).toBe(400);
    expect((await t.api('GET', `/api/house/mortgage/parts/${part.id}/estimate?extraMonthly=1&extraMonthly=2`)).status).toBe(400);
    expect((await t.api('GET', `/api/house/mortgage/parts/${part.id}/estimate?rate=5`)).status).toBe(200);
  });
});

describe('the monthly meter nudge', () => {
  it('is not wanted once every meter has been read that month or in the ten days before', () => {
    expect(meterReminderDate('2027-01', 1)).toBe('2027-01-01');
    expect(meterReminderDate('2027-02', 31)).toBe('2027-02-28');
    expect(meterReadingsWanted([], '2027-01-01')).toBe(false);
    expect(meterReadingsWanted([[]], '2027-01-01')).toBe(true);
    expect(meterReadingsWanted([['2026-12-30']], '2027-01-01')).toBe(false); // read two days ago
    expect(meterReadingsWanted([['2026-12-22']], '2027-01-01')).toBe(false); // ten days
    expect(meterReadingsWanted([['2026-12-21']], '2027-01-01')).toBe(true); // eleven
    expect(meterReadingsWanted([['2026-12-30'], ['2026-11-30']], '2027-01-01')).toBe(true); // one of two is stale
    expect(meterReadingsWanted([['2027-01-20']], '2027-01-01')).toBe(false); // later the same month
    expect(meterReadingsWanted([['2027-02-02']], '2027-01-28')).toBe(true); // next month does not count
  });

  it('does not appear for months before the meter was here, nor on the 1st after a reading on the 30th', async () => {
    const meter = (await t.api<HouseMeter>('POST', '/api/house/meters', { kind: 'electricity' })).body; // added 7 December
    expect(agenda(t, '2026-09-01', '2027-02-28').map((a) => a.id)).toEqual(['meter-readings:2027-01', 'meter-readings:2027-02']);

    houseCtx(t.app).now = () => new Date('2026-12-30T10:00:00.000Z');
    await t.api('POST', `/api/house/meters/${meter.id}/readings`, { value: 100 });
    expect(agenda(t, '2026-12-30', '2027-02-28').map((a) => a.id)).toEqual(['meter-readings:2027-02']);
    // A second meter that was not read keeps January's nudge alive.
    await t.api('POST', '/api/house/meters', { kind: 'gas' });
    expect(agenda(t, '2026-12-30', '2027-02-28').map((a) => a.id)).toEqual(['meter-readings:2027-01', 'meter-readings:2027-02']);
  });
});

describe('quotes keep the name the family typed', () => {
  it('linking a contact later does not overwrite it', async () => {
    const contact = (await t.api('POST', '/api/house/contacts', { name: 'Dev Patel', company: 'Patel Heating Ltd' })).body;
    const project = (await t.api<HouseProject>('POST', '/api/house/projects', { name: 'Bathroom' })).body;
    const url = `/api/house/projects/${project.id}/quotes`;
    const quoteOf = (p: HouseProject, id: string) => p.quotes.find((q) => q.id === id)!;

    const custom = (await t.api<HouseProject>('POST', url, { from: 'Dev (cash price)', amount: 4000 })).body.quotes[0];
    const linked = await t.api<HouseProject>('PATCH', `${url}/${custom.id}`, { contactId: contact.id });
    expect(quoteOf(linked.body, custom.id)).toMatchObject({ contactId: contact.id, from: 'Dev (cash price)' });
    // Changing something else on a linked quote leaves the name alone too.
    expect(quoteOf((await t.api<HouseProject>('PATCH', `${url}/${custom.id}`, { contactId: contact.id, amount: 3900 })).body, custom.id)).toMatchObject({ from: 'Dev (cash price)', amount: 3900 });
    // Cleared on purpose while linked: the contact's name fills the gap.
    expect(quoteOf((await t.api<HouseProject>('PATCH', `${url}/${custom.id}`, { contactId: contact.id, from: '' })).body, custom.id).from).toBe('Patel Heating Ltd');

    // No name yet: filled from the contact, on create and on a later link.
    const fresh = (await t.api<HouseProject>('POST', url, { contactId: contact.id, amount: 5000 })).body;
    expect(fresh.quotes.find((q) => q.amount === 5000)?.from).toBe('Patel Heating Ltd');
    const blank = (await t.api<HouseProject>('POST', url, { amount: 6000 })).body.quotes.find((q) => q.amount === 6000)!;
    expect(blank.from).toBe('');
    expect(quoteOf((await t.api<HouseProject>('PATCH', `${url}/${blank.id}`, { contactId: contact.id })).body, blank.id).from).toBe('Patel Heating Ltd');
  });
});

describe('emergency lines that sound private', () => {
  it('knows a private-sounding label', () => {
    for (const label of ['Alarm code', 'Burglar alarm', 'Key safe', 'Spare keys', 'Wi-Fi password', 'Safe', 'Bank PIN', 'Garage door code', 'Padlock combination', 'Smoke alarm code', 'Fire safe combination', 'Fire safe', 'Keysafe', 'Key-safe', 'Lockbox', 'Alarm by the fire door']) {
      expect(looksPrivate(label), label).toBe(true);
    }
    for (const label of ['Stopcock', 'Fuse box', 'Smoke alarm', 'Fire alarm panel', 'Carbon monoxide alarm', 'Smoke and CO detectors', 'Fire blanket', 'Outside tap', 'Keyboard', 'Pinboard', 'Neighbour (Sam)', 'Safety valve']) {
      expect(looksPrivate(label), label).toBe(false);
    }
  });

  it('start hidden from children and the display unless the adult says otherwise', async () => {
    const kid = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    await t.api('POST', '/api/house/emergency/places', { label: 'Alarm code', where: '4321' });
    await t.api('POST', '/api/house/emergency/places', { label: 'Outside tap', where: 'By the back door' });
    await t.api('POST', '/api/house/emergency/places', { label: 'Key for the shed', where: 'Hook by the back door', adultsOnly: false }); // the adult chose
    await t.api('POST', '/api/house/emergency/numbers', { label: 'Alarm company (code word needed)', number: '0800 000 000' });
    const mine = await t.api<HouseEmergencyInfo>('POST', '/api/house/emergency/numbers', { label: 'Neighbour (Sam)', number: '07700 900000' });

    const place = (label: string) => mine.body.places.find((p) => p.label === label)!;
    expect(place('Alarm code').adultsOnly).toBe(true);
    expect(place('Outside tap').adultsOnly).toBe(false);
    expect(place('Key for the shed').adultsOnly).toBe(false);
    expect(mine.body.numbers.find((n) => n.label.startsWith('Alarm company'))?.adultsOnly).toBe(true);
    expect(mine.body.numbers.find((n) => n.label === 'Neighbour (Sam)')?.adultsOnly).toBe(false);

    for (const cookie of [kid.cookie, display]) {
      const seen = await as<HouseEmergencyInfo>(t, cookie, 'GET', '/api/house/emergency');
      expect(withoutIdsOrTimes(JSON.stringify(seen.body))).not.toContain('4321');
      expect(seen.body.places.map((p) => p.label)).toEqual(['Outside tap', 'Key for the shed']);
      expect(seen.body.numbers.some((n) => n.label.startsWith('Alarm company'))).toBe(false);
      expect(seen.body.numbers.some((n) => n.label === 'Neighbour (Sam)')).toBe(true);
    }
    // The adult can still open it up, and renaming a line never changes who sees it.
    const alarm = place('Alarm code');
    const opened = await t.api<HouseEmergencyInfo>('PATCH', `/api/house/emergency/places/${alarm.id}`, { adultsOnly: false });
    expect(opened.body.places.find((p) => p.id === alarm.id)?.adultsOnly).toBe(false);
    const tap = place('Outside tap');
    const renamed = await t.api<HouseEmergencyInfo>('PATCH', `/api/house/emergency/places/${tap.id}`, { label: 'Outside tap key' });
    expect(renamed.body.places.find((p) => p.id === tap.id)?.adultsOnly).toBe(false);
  });
});
