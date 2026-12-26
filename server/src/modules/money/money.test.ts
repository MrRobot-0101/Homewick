import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type {
  ActivityPage,
  AgendaItem,
  CostItem,
  DeletedItem,
  MoneyBudgetMonth,
  MoneyBudgetMonthSummary,
  MoneyCategory,
  MoneyCommitment,
  MoneyCommitmentDetail,
  MoneyContractsView,
  MoneyForecast,
  MoneyIncome,
  MoneyPriceChange,
  MoneySpend,
  MoneySubscriptionsView,
  MoneySummary,
  MoneyUpcomingPayments,
  RegularPayment,
  RenewalView,
  RunningCosts,
  SavingsGoalDetail,
  SharedExpense,
  SharedExpensesView,
} from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { renewalsState } from '../renewals/state.js';
import { renewalCost } from '../renewals/costs.js';
import { finishBudget, type BudgetBase } from './budget.js';
import {
  addDays,
  addMonths,
  addToMonth,
  goalProgress,
  monthEnd,
  monthlyPence,
  nextDayOfMonth,
  nextOccurrence,
  occurrences,
  simplifyDebts,
  splitByWeights,
  splitEqually,
  toPence,
  toPounds,
  yearlyPence,
} from './maths.js';
import { rescheduleFrom, scheduleFrom } from './schemas.js';
import { balancesOf, sharesFor } from './sharing.js';
import { moneyMigrations, moneyState } from './store.js';

/* ──────────────────────────────── Test plumbing ─────────────────────────────── */

// Monday 7 December 2026, midday in London (GMT).
const TODAY = '2026-12-07';

function setClock(t: TestApp, iso: string): void {
  const now = () => new Date(iso);
  moneyState(t.app).now = now;
  renewalsState(t.app).now = now;
}

async function as<T = any>(t: TestApp, cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) {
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

const cost = (over: Partial<CostItem> & Pick<CostItem, 'id' | 'amount'>): CostItem => ({
  module: 'house',
  label: over.id,
  category: 'housing',
  frequency: 'monthly',
  nextDue: null,
  endsOn: null,
  url: '/house',
  estimated: false,
  ...over,
});

/** Register a fake module's costs (the real ones are being built elsewhere). */
function fakeCosts(t: TestApp, module: string, items: CostItem[]): void {
  t.app.registry.costs(module, () => items.map((i) => ({ ...i, module })));
}

const ref = (r: string) => encodeURIComponent(r);

/* ─────────────────────────────────── Pure maths ─────────────────────────────── */

describe('money maths', () => {
  it('keeps pence whole', () => {
    expect(toPence(19.99)).toBe(1999);
    expect(toPence(0.1 + 0.2)).toBe(30);
    expect(toPence(1.005)).toBe(100); // binary 1.005 is just under; either way it is a whole number of pence
    expect(toPounds(1999)).toBe(19.99);
    expect(Number.isInteger(toPence(1234.56))).toBe(true);
  });

  it('normalises every frequency to a month and a year', () => {
    // £10 each time
    expect(yearlyPence(1000, 'weekly')).toBe(52_000);
    expect(monthlyPence(1000, 'weekly')).toBe(4333); // £520 / 12 = £43.33
    expect(yearlyPence(1000, 'fortnightly')).toBe(26_000);
    expect(monthlyPence(1000, 'fortnightly')).toBe(2167); // £21.67
    expect(yearlyPence(1000, 'four-weekly')).toBe(13_000);
    expect(monthlyPence(1000, 'four-weekly')).toBe(1083); // £10.83
    expect(monthlyPence(1000, 'monthly')).toBe(1000);
    expect(yearlyPence(1000, 'monthly')).toBe(12_000);
    expect(monthlyPence(1000, 'quarterly')).toBe(333);
    expect(yearlyPence(1000, 'quarterly')).toBe(4000);
    expect(monthlyPence(1000, 'yearly')).toBe(83);
    expect(yearlyPence(1000, 'yearly')).toBe(1000);
    // A one-off is not a regular cost.
    expect(monthlyPence(1000, 'one-off')).toBe(0);
    expect(yearlyPence(1000, 'one-off')).toBe(0);
  });

  it('adds months with the day springing back after a short month', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2027-02-28', 1, 31)).toBe('2027-03-31');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29'); // leap year
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15'); // across the year end
    expect(addMonths('2027-01-15', -2)).toBe('2026-11-15');
    expect(addToMonth('2026-12', 1)).toBe('2027-01');
    expect(addToMonth('2027-01', -1)).toBe('2026-12');
    expect(monthEnd('2027-02')).toBe('2027-02-28');
    expect(monthEnd('2028-02')).toBe('2028-02-29');
  });

  it('finds the next day-of-month on or after a date', () => {
    expect(nextDayOfMonth(7, TODAY)).toBe('2026-12-07'); // today counts
    expect(nextDayOfMonth(1, TODAY)).toBe('2027-01-01');
    expect(nextDayOfMonth(28, TODAY)).toBe('2026-12-28');
    expect(nextDayOfMonth(31, '2027-02-10')).toBe('2027-02-28'); // clamped
    expect(nextDayOfMonth(30, '2027-02-28')).toBe('2027-02-28');
  });

  describe('schedules', () => {
    it('weekly, fortnightly and four-weekly step in days from the known date, in both directions', () => {
      // Past the years Homewick keeps there is nothing to find, however far off the window is.
      expect(occurrences({ frequency: 'monthly', anchor: '2026-12-09' }, '9999-12-01', '9999-12-31')).toEqual([]);
      expect(occurrences({ frequency: 'weekly', anchor: '2026-12-09' }, '2200-12-20', '9999-12-31')).toHaveLength(2);
      expect(occurrences({ frequency: 'weekly', anchor: '2026-12-09' }, '2026-12-01', '2026-12-31')).toEqual(['2026-12-02', '2026-12-09', '2026-12-16', '2026-12-23', '2026-12-30']);
      expect(occurrences({ frequency: 'fortnightly', anchor: '2026-12-09' }, '2026-12-01', '2027-01-10')).toEqual(['2026-12-09', '2026-12-23', '2027-01-06']);
      expect(occurrences({ frequency: 'four-weekly', anchor: '2026-12-09' }, '2026-11-01', '2027-02-28')).toEqual(['2026-11-11', '2026-12-09', '2027-01-06', '2027-02-03']);
      // Thirteen four-weekly payments in a year, not twelve.
      expect(occurrences({ frequency: 'four-weekly', anchor: '2027-01-01' }, '2027-01-01', '2027-12-30')).toHaveLength(13);
    });

    it('monthly lands on its day, clamped at short months and back again', () => {
      expect(occurrences({ frequency: 'monthly', anchor: '2027-01-31' }, '2027-01-01', '2027-04-30')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
      // A date that was itself clamped still knows its real day.
      expect(occurrences({ frequency: 'monthly', anchor: '2027-02-28', anchorDay: 31 }, '2027-01-01', '2027-03-31')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
      // Boundaries are inclusive.
      expect(occurrences({ frequency: 'monthly', anchor: '2026-12-01' }, '2026-12-01', '2027-01-01')).toEqual(['2026-12-01', '2027-01-01']);
      expect(occurrences({ frequency: 'monthly', anchor: '2026-12-31' }, '2026-12-01', '2026-12-30')).toEqual([]);
    });

    it('quarterly and yearly land in their real months', () => {
      expect(occurrences({ frequency: 'quarterly', anchor: '2027-02-15' }, '2026-12-01', '2027-11-30')).toEqual(['2027-02-15', '2027-05-15', '2027-08-15', '2027-11-15']);
      expect(occurrences({ frequency: 'yearly', anchor: '2027-03-20' }, '2026-12-01', '2028-11-30')).toEqual(['2027-03-20', '2028-03-20']);
      expect(occurrences({ frequency: 'yearly', anchor: '2028-02-29' }, '2029-01-01', '2029-12-31')).toEqual(['2029-02-28']);
    });

    it('a one-off happens once, on its date', () => {
      expect(occurrences({ frequency: 'one-off', anchor: '2027-07-04' }, '2026-12-01', '2027-11-30')).toEqual(['2027-07-04']);
      expect(occurrences({ frequency: 'one-off', anchor: '2027-07-04' }, '2027-08-01', '2027-11-30')).toEqual([]);
    });

    it('stops at the last payment date, and has no dates without a known one', () => {
      expect(occurrences({ frequency: 'monthly', anchor: '2026-12-10', endsOn: '2027-02-10' }, '2026-12-01', '2027-06-30')).toEqual(['2026-12-10', '2027-01-10', '2027-02-10']);
      expect(occurrences({ frequency: 'monthly', anchor: '2026-12-10', endsOn: '2026-11-30' }, '2026-12-01', '2027-06-30')).toEqual([]);
      expect(occurrences({ frequency: 'monthly', anchor: null }, '2026-12-01', '2027-06-30')).toEqual([]);
    });

    it('works out the next payment from an old date', () => {
      expect(nextOccurrence({ frequency: 'monthly', anchor: '2026-03-15' }, TODAY)).toBe('2026-12-15');
      expect(nextOccurrence({ frequency: 'monthly', anchor: '2026-03-07' }, TODAY)).toBe(TODAY);
      expect(nextOccurrence({ frequency: 'weekly', anchor: '2026-01-01' }, TODAY)).toBe('2026-12-10'); // Thursdays
      expect(nextOccurrence({ frequency: 'yearly', anchor: '2025-06-01' }, TODAY)).toBe('2027-06-01');
      expect(nextOccurrence({ frequency: 'one-off', anchor: '2026-06-01' }, TODAY)).toBe('2026-06-01');
      expect(nextOccurrence({ frequency: 'monthly', anchor: '2026-03-15', endsOn: '2026-10-15' }, TODAY)).toBeNull();
    });

    it('turns what was typed into a stored schedule', () => {
      expect(scheduleFrom('monthly', null, 28, TODAY)).toEqual({ anchor: '2026-12-28', day: 28 });
      expect(scheduleFrom('monthly', null, 1, TODAY)).toEqual({ anchor: '2027-01-01', day: 1 });
      expect(scheduleFrom('monthly', '2026-12-15', null, TODAY)).toEqual({ anchor: '2026-12-15', day: 15 });
      expect(scheduleFrom('weekly', '2026-12-11', 11, TODAY)).toEqual({ anchor: '2026-12-11', day: null });
      expect(scheduleFrom('yearly', null, 5, TODAY)).toEqual({ anchor: null, day: 5 }); // which month is not known
      expect(scheduleFrom('monthly', null, null, TODAY)).toEqual({ anchor: null, day: null });
      // Editing just the day moves a monthly payment; a yearly one keeps its month.
      expect(rescheduleFrom({ frequency: 'monthly', anchor: '2026-12-15', day: 15 }, { day: 3 }, TODAY)).toEqual({ anchor: '2027-01-03', day: 3 });
      expect(rescheduleFrom({ frequency: 'yearly', anchor: '2027-03-15', day: 15 }, { day: 20 }, TODAY)).toEqual({ anchor: '2027-03-15', day: 20 });
      expect(rescheduleFrom({ frequency: 'monthly', anchor: '2026-12-15', day: 15 }, {}, TODAY)).toEqual({ anchor: '2026-12-15', day: 15 });
    });
  });

  describe('splitting', () => {
    it('splits equally to the penny, the odd pennies going to the first people', () => {
      expect(splitEqually(1000, 3)).toEqual([334, 333, 333]);
      expect(splitEqually(100, 3)).toEqual([34, 33, 33]);
      expect(splitEqually(1, 2)).toEqual([1, 0]);
      expect(splitEqually(999, 2)).toEqual([500, 499]);
      for (const [total, n] of [
        [12345, 7],
        [1, 3],
        [99999, 4],
      ]) {
        expect(splitEqually(total, n).reduce((a, b) => a + b, 0)).toBe(total);
      }
    });

    it('splits by shares and always adds up', () => {
      expect(splitByWeights(9000, [2, 1])).toEqual([6000, 3000]);
      expect(splitByWeights(1000, [1, 1, 1])).toEqual([334, 333, 333]);
      expect(splitByWeights(1001, [3, 1])).toEqual([751, 250]);
      expect(splitByWeights(500, [0, 1])).toEqual([0, 500]);
      expect(splitByWeights(1000, [0, 0])).toEqual([0, 0]);
    });

    it('checks custom amounts add up', () => {
      expect(sharesFor(5000, 'amounts', [{ memberId: 'a', value: 30 }, { memberId: 'b', value: 20 }])).toEqual([
        { memberId: 'a', pence: 3000 },
        { memberId: 'b', pence: 2000 },
      ]);
      expect(() => sharesFor(5000, 'amounts', [{ memberId: 'a', value: 30 }, { memberId: 'b', value: 19.99 }])).toThrow(/add up to £49.99, not £50.00/);
      expect(() => sharesFor(5000, 'equal', [{ memberId: 'a' }, { memberId: 'a' }])).toThrow(/only appear once/);
      expect(() => sharesFor(5000, 'shares', [{ memberId: 'a', value: 0 }])).toThrow(/at least one person/);
    });
  });

  describe('debt simplification', () => {
    const settles = (balances: Record<string, number>) => {
      const after = { ...balances };
      for (const t of simplifyDebts(balances)) {
        expect(t.pence).toBeGreaterThan(0);
        after[t.from] += t.pence;
        after[t.to] -= t.pence;
      }
      return Object.values(after).every((v) => v === 0);
    };

    it('two people: one repayment', () => {
      expect(simplifyDebts({ alex: 2500, sam: -2500 })).toEqual([{ from: 'sam', to: 'alex', pence: 2500 }]);
    });

    it('nothing owed: no repayments', () => {
      expect(simplifyDebts({ alex: 0, sam: 0 })).toEqual([]);
      expect(simplifyDebts({})).toEqual([]);
    });

    it('a chain collapses: A owes B and B owes C the same becomes A pays C', () => {
      // net: a −10, b 0, c +10
      expect(simplifyDebts({ a: -1000, b: 0, c: 1000 })).toEqual([{ from: 'a', to: 'c', pence: 1000 }]);
    });

    it('never needs more than n − 1 repayments and always settles exactly', () => {
      const cases: Record<string, number>[] = [
        { a: 5000, b: -2000, c: -3000 },
        { a: 4000, b: 1000, c: -2500, d: -2500 },
        { a: 1, b: 1, c: 1, d: -3 },
        { a: 3333, b: 3334, c: -6667 },
        { a: 700, b: -100, c: -200, d: -400, e: 0 },
      ];
      for (const balances of cases) {
        expect(settles(balances)).toBe(true);
        expect(simplifyDebts(balances).length).toBeLessThanOrEqual(Object.keys(balances).length - 1);
      }
    });

    it('matching pairs settle directly', () => {
      expect(simplifyDebts({ a: 3000, b: 2000, c: -3000, d: -2000 })).toEqual([
        { from: 'c', to: 'a', pence: 3000 },
        { from: 'd', to: 'b', pence: 2000 },
      ]);
    });

    it('works out who paid and who owes what', () => {
      const net = balancesOf([
        { paidBy: 'a', pence: 9000, shares: [{ memberId: 'a', pence: 4500 }, { memberId: 'b', pence: 4500 }] },
        { paidBy: 'b', pence: 2000, shares: [{ memberId: 'a', pence: 2000 }] },
      ]);
      expect(net.get('a')).toEqual({ paid: 9000, share: 6500 });
      expect(net.get('b')).toEqual({ paid: 2000, share: 4500 });
    });
  });

  describe('savings goal progress', () => {
    const base = { target: 120_000, startDate: '2026-06-07', targetDate: '2027-06-07', today: TODAY };

    it('says how much a month gets there', () => {
      // 182 days left ≈ 6 months; £900 to go → £150 a month.
      expect(goalProgress({ ...base, saved: 30_000 }).neededPerMonth).toBe(15_000);
      // Five weeks left needs two more monthly payments.
      expect(goalProgress({ ...base, targetDate: '2027-01-11', saved: 100_000 }).neededPerMonth).toBe(10_000);
      // At least one month, even with days to go.
      expect(goalProgress({ ...base, targetDate: '2026-12-10', saved: 100_000 }).neededPerMonth).toBe(20_000);
    });

    it('counts calendar months, so whole months are never counted as one more', () => {
      const need = (today: string, targetDate: string) => goalProgress({ ...base, today, targetDate, saved: 30_000 }).neededPerMonth;
      // £900 to go. Three months that happen to be long are still three; one is still one.
      expect(need('2026-07-01', '2026-10-01')).toBe(30_000);
      expect(need('2026-12-01', '2027-01-01')).toBe(90_000);
      expect(need('2027-01-31', '2027-02-28')).toBe(90_000);
      // A day over is a part month, which rounds up.
      expect(need('2026-07-01', '2026-10-02')).toBe(22_500);
    });

    it('is ahead, on track or behind a steady pace', () => {
      // Half way through the year a steady pace is about half the target (183 of 365 days → £601.64).
      expect(goalProgress({ ...base, saved: 60_000 })).toMatchObject({ status: 'on-track', expectedByNow: 60_164, percent: 50 });
      expect(goalProgress({ ...base, saved: 75_000 }).status).toBe('ahead');
      expect(goalProgress({ ...base, saved: 40_000 }).status).toBe('behind');
      // 5% of the target either side still counts as on track.
      expect(goalProgress({ ...base, saved: 55_000 }).status).toBe('on-track');
      expect(goalProgress({ ...base, saved: 54_000 }).status).toBe('behind');
    });

    it('handles reached, undated and overdue goals', () => {
      expect(goalProgress({ ...base, saved: 120_000 })).toMatchObject({ status: 'reached', percent: 100, remaining: 0, neededPerMonth: null });
      expect(goalProgress({ ...base, saved: 130_000 }).status).toBe('reached');
      expect(goalProgress({ ...base, targetDate: null, saved: 30_000 })).toMatchObject({ status: 'no-date', neededPerMonth: null, percent: 25 });
      expect(goalProgress({ ...base, targetDate: '2026-11-01', saved: 30_000 })).toMatchObject({ status: 'overdue', remaining: 90_000 });
      // 99.9% is not 100%.
      expect(goalProgress({ ...base, saved: 119_990 }).percent).toBe(99);
    });
  });

  it('a budget category uses whichever is larger of the estimate and what was really spent', () => {
    const base: BudgetBase = {
      income: [{ id: 'i', memberId: null, label: 'Pay', pence: 300_000 }],
      categories: [
        { id: 'food', name: 'Food', emoji: '🛒', builtin: true, limit: 60_000, committed: 0, expected: 52_000, items: [] },
        { id: 'housing', name: 'Housing', emoji: '🏠', builtin: true, limit: null, committed: 100_000, expected: 0, items: [] },
        { id: 'pets', name: 'Pets', emoji: '🐾', builtin: true, limit: null, committed: 0, expected: 0, items: [] },
      ],
    };
    const early = finishBudget(base, new Map([['food', 18_000]]), '2026-12', TODAY, true);
    expect(early.categories.find((c) => c.id === 'food')).toMatchObject({ expected: 520, spent: 180, used: 520, left: 80, over: false });
    expect(early.totals).toMatchObject({ income: 3000, used: 1520, left: 1480, budgeted: 600 });
    expect(early.categories.map((c) => c.id)).toEqual(['food', 'housing']); // the unused one is left out
    expect(early.daysLeft).toBe(25); // 7th to 31st inclusive

    const late = finishBudget(base, new Map([['food', 64_000]]), '2026-12', TODAY, true);
    expect(late.categories.find((c) => c.id === 'food')).toMatchObject({ used: 640, left: -40, over: true });
  });
});

describe('money data already stored', () => {
  it('notes the day each stored first date was last saved', () => {
    const db = new Database(':memory:');
    const at = moneyMigrations.findIndex((m) => m.id === 'money-006-start-noted');
    // One of those before it reads the Occasions tables, which are not here.
    for (const m of moneyMigrations.slice(0, at)) if (m.id !== 'money-005-present-budget-names') db.exec(m.sql);
    db.exec(`
      INSERT INTO money_payments (id, name, category, amount_pence, frequency, created_at, updated_at, starts_on)
      VALUES ('a', 'TV licence', 'other', 18000, 'yearly', '2026-01-02T09:00:00.000Z', '2026-12-07T09:00:00.000Z', '2027-12-07'),
             ('b', 'Water', 'other', 3000, 'monthly', '2026-01-02T09:00:00.000Z', '2026-12-07T09:00:00.000Z', NULL);
    `);
    db.exec(moneyMigrations[at]!.sql);
    expect(db.prepare('SELECT id, start_noted FROM money_payments ORDER BY id').all()).toEqual([
      { id: 'a', start_noted: '2026-12-07' },
      { id: 'b', start_noted: null },
    ]);
    db.close();
  });
});

/* ───────────────────────────────── With the server ──────────────────────────── */

describe('money module', () => {
  let t: TestApp;
  beforeEach(async () => {
    // Records are stamped with the wall clock (created_at), so pin it to the test's day too: results must not
    // depend on the date the suite runs. Only Date is faked; timers run normally.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${TODAY}T12:00:00.000Z`));
    t = await createTestApp();
    setClock(t, `${TODAY}T12:00:00.000Z`);
  });
  afterEach(async () => {
    await t.close();
    vi.useRealTimers();
  });

  const payment = async (input: Record<string, unknown>) => {
    const res = await t.api<RegularPayment>('POST', '/api/money/payments', input);
    expect(res.status).toBe(200);
    return res.body;
  };
  const renewal = async (input: Record<string, unknown>) => {
    const res = await t.api<RenewalView>('POST', '/api/renewals', input);
    expect(res.status).toBe(200);
    return res.body;
  };

  describe('privacy', () => {
    it('is for grown-ups only: children and wall displays are refused everything', async () => {
      const kid = await t.addMember({ name: 'Sam', role: 'child' });
      const display = await displayCookie(t);
      const p = await payment({ name: 'Netflix', amount: 10.99, kind: 'subscription' });
      const gets = [
        '/api/money/summary',
        '/api/money/budget',
        '/api/money/budget/months',
        '/api/money/categories',
        '/api/money/incomes',
        '/api/money/payments',
        `/api/money/payments/${p.id}`,
        '/api/money/commitments',
        `/api/money/commitments/detail?ref=${ref(`money:pay-${p.id}`)}`,
        '/api/money/spends',
        '/api/money/upcoming',
        '/api/money/subscriptions',
        '/api/money/contracts',
        '/api/money/expenses',
        '/api/money/goals',
        '/api/money/running-costs',
        '/api/money/forecast',
        '/api/costs',
      ];
      for (const cookie of [kid.cookie, display]) {
        for (const url of gets) expect((await as(t, cookie, 'GET', url)).status, url).toBe(403);
        expect((await as(t, cookie, 'POST', '/api/money/payments', { name: 'x', amount: 1 })).status).toBe(403);
        expect((await as(t, cookie, 'POST', '/api/money/spends', { amount: 1, category: 'food' })).status).toBe(403);
        expect((await as(t, cookie, 'POST', '/api/money/expenses', { description: 'x', amount: 1, paidBy: t.admin.id })).status).toBe(403);
        expect((await as(t, cookie, 'DELETE', `/api/money/payments/${p.id}`)).status).toBe(403);
      }
      // …and nothing of Money's reaches them through the agenda either.
      const agenda = await as<AgendaItem[]>(t, kid.cookie, 'GET', '/api/agenda?from=2026-12-07&to=2027-03-01');
      expect(agenda.status).toBe(200);
      expect(agenda.body.filter((a) => a.module === 'money')).toEqual([]);
      expect((await as<AgendaItem[]>(t, display, 'GET', '/api/agenda?from=2026-12-07&to=2027-03-01')).body.filter((a) => a.module === 'money')).toEqual([]);
    });

    it('needs a session at all', async () => {
      const res = await t.app.inject({ method: 'GET', url: '/api/money/summary' });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('regular payments', () => {
    it('creates with sensible defaults and works out the next date', async () => {
      const p = await payment({ name: 'Council tax', amount: 182, paymentDay: 1, category: 'housing', account: 'Joint account' });
      expect(p).toMatchObject({
        name: 'Council tax',
        kind: 'direct-debit',
        category: 'housing',
        amount: 182,
        frequency: 'monthly',
        paymentDay: 1,
        nextDate: '2027-01-01',
        account: 'Joint account',
        essential: true,
        monthly: 182,
        yearly: 2184,
        archived: false,
        linked: null,
      });
      const sub = await payment({ name: 'Netflix', amount: 10.99, kind: 'subscription', nextDate: '2026-12-20' });
      expect(sub).toMatchObject({ category: 'subscriptions', essential: false, paymentDay: 20, nextDate: '2026-12-20', yearly: 131.88 });

      // The next date keeps rolling as time passes.
      setClock(t, '2027-02-21T12:00:00.000Z');
      const later = await t.api<RegularPayment>('GET', `/api/money/payments/${sub.id}`);
      expect(later.body.nextDate).toBe('2027-03-20');
    });

    it('normalises weekly and four-weekly payments', async () => {
      const weekly = await payment({ name: 'Cleaner', amount: 30, frequency: 'weekly', nextDate: '2026-12-11' });
      expect(weekly).toMatchObject({ monthly: 130, yearly: 1560, paymentDay: null, nextDate: '2026-12-11' });
      const fourWeekly = await payment({ name: 'Gym', amount: 28, frequency: 'four-weekly', nextDate: '2026-12-08' });
      expect(fourWeekly).toMatchObject({ monthly: 30.33, yearly: 364 });
    });

    it('validates what it is given', async () => {
      const bad: [Record<string, unknown>, RegExp][] = [
        [{ amount: 5 }, /name/i],
        [{ name: 'x' }, /amount/i],
        [{ name: 'x', amount: 0 }, /more than £0/],
        [{ name: 'x', amount: -4 }, /more than £0/],
        [{ name: 'x', amount: 5, frequency: 'daily' }, /frequency/],
        [{ name: 'x', amount: 5, paymentDay: 32 }, /1 to 31/],
        [{ name: 'x', amount: 5, nextDate: '2027-02-30' }, /date like/],
        [{ name: 'x', amount: 5, category: 'nope' }, /no such category/],
        [{ name: 'x', amount: 5, cancelUrl: 'javascript:alert(1)' }, /web address/],
        [{ name: 'x', amount: 5, memberIds: ['ghost'] }, /not in this household/],
        [{ name: 'x', amount: 5, frequency: 'one-off' }, /needs its date/],
        [{ name: 'x', amount: 5, linked: { module: 'house', id: 'ghost' } }, /not there any more/],
      ];
      for (const [body, message] of bad) {
        const res = await t.api('POST', '/api/money/payments', body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.message).toMatch(message);
      }
      expect((await t.api('GET', '/api/money/payments/ghost')).status).toBe(404);
      expect((await t.api('PATCH', '/api/money/payments/ghost', { amount: 1 })).status).toBe(404);
    });

    it('edits, archives and deletes; a changed price is kept in the history', async () => {
      const p = await payment({ name: 'Broadband', amount: 32, paymentDay: 14, category: 'utilities' });
      const edited = await t.api<RegularPayment>('PATCH', `/api/money/payments/${p.id}`, { amount: 35.5, notes: 'Went up in the autumn' });
      expect(edited.body).toMatchObject({ amount: 35.5, notes: 'Went up in the autumn', paymentDay: 14 });

      const detail = await t.api<MoneyCommitmentDetail>('GET', `/api/money/commitments/detail?ref=${ref(`money:pay-${p.id}`)}`);
      expect(detail.body.history).toHaveLength(1);
      expect(detail.body.history[0]).toMatchObject({ effectiveDate: TODAY, oldAmount: 32, newAmount: 35.5, difference: 3.5, percent: 10.9, yearlyImpact: 42, upcoming: false, source: 'tracked' });

      // Fixing a typo need not leave a trace.
      await t.api('PATCH', `/api/money/payments/${p.id}`, { amount: 35, keepHistory: false });
      expect((await t.api<MoneyCommitmentDetail>('GET', `/api/money/commitments/detail?ref=${ref(`money:pay-${p.id}`)}`)).body.history).toHaveLength(1);

      await t.api('PATCH', `/api/money/payments/${p.id}`, { archived: true });
      expect((await t.api<RegularPayment[]>('GET', '/api/money/payments')).body).toEqual([]);
      expect((await t.api<RegularPayment[]>('GET', '/api/money/payments?includeArchived=1')).body).toHaveLength(1);
      expect((await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'money')).toEqual([]);

      expect((await t.api('DELETE', `/api/money/payments/${p.id}`)).body).toEqual({ ok: true });
      expect((await t.api('GET', `/api/money/payments/${p.id}`)).status).toBe(404);
    });

    it('reports its payments to the household registry, in pounds', async () => {
      const p = await payment({ name: 'Water', amount: 41.5, paymentDay: 20, category: 'utilities' });
      await t.api('POST', '/api/money/categories', { name: 'Fun', emoji: '🎉' });
      const fun = (await t.api<{ id: string; name: string }[]>('GET', '/api/money/categories')).body.find((c) => c.name === 'Fun')!;
      await payment({ name: 'Climbing wall', amount: 25, category: fun.id, frequency: 'four-weekly', nextDate: '2026-12-09' });
      const costs = (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'money');
      expect(costs).toHaveLength(2);
      expect(costs.find((c) => c.label === 'Water')).toEqual({
        id: `pay-${p.id}`,
        module: 'money',
        label: 'Water',
        category: 'utilities',
        amount: 41.5,
        frequency: 'monthly',
        nextDue: '2026-12-20',
        endsOn: null,
        url: `/money/costs/${ref(`money:pay-${p.id}`)}`,
        estimated: false,
        kind: 'committed',
        subject: null,
        partOf: null,
      });
      // A family-made category is "other" to the rest of Homewick.
      expect(costs.find((c) => c.label === 'Climbing wall')).toMatchObject({ category: 'other', frequency: 'four-weekly', nextDue: '2026-12-09' });
    });
  });

  describe('renewals in the registry', () => {
    it('maps a renewal to a cost by its price period, repeat interval and kind', () => {
      const base = { archived: false, provider: '', title: 'Thing', history: [], createdAt: '2026-01-01T00:00:00Z' } as unknown as RenewalView;
      const of = (over: Partial<RenewalView>) => renewalCost({ ...base, id: 'r1', kind: 'car-insurance', renewalDate: '2027-03-10', repeatMonths: 12, price: 480, pricePeriod: 'year', ...over } as RenewalView, TODAY);

      expect(of({})?.item).toMatchObject({ id: 'r1', module: 'renewals', category: 'insurance', amount: 480, frequency: 'yearly', nextDue: '2027-03-10', url: '/renewals/r1', estimated: false });
      expect(of({ kind: 'broadband', price: 35, pricePeriod: 'month', repeatMonths: 18 })?.item).toMatchObject({ category: 'utilities', amount: 35, frequency: 'monthly', nextDue: null });
      expect(of({ kind: 'subscription', price: 7.99, pricePeriod: 'month', repeatMonths: 1 })?.item).toMatchObject({ category: 'subscriptions', amount: 7.99, frequency: 'monthly', nextDue: '2027-03-10' });
      expect(of({ kind: 'mot', price: 54.85 })?.item).toMatchObject({ category: 'transport', frequency: 'yearly' });
      // A yearly price paid quarterly or monthly.
      expect(of({ repeatMonths: 3 })).toMatchObject({ item: { amount: 120, frequency: 'quarterly', nextDue: '2027-03-10' }, factor: 0.25 });
      expect(of({ repeatMonths: 1 })?.item).toMatchObject({ amount: 40, frequency: 'monthly', nextDue: '2027-03-10' });
      // Twice a year has no frequency of its own: the yearly price, undated and marked as an estimate
      // (readers spread it, so it adds up to the yearly price exactly).
      expect(of({ repeatMonths: 6 })?.item).toMatchObject({ amount: 480, frequency: 'yearly', nextDue: null, estimated: true, kind: 'estimated', subject: 'car-insurance' });
      // Rarer than yearly, or only once: a one-off on its date.
      expect(of({ kind: 'passport', repeatMonths: 120, price: 94.5 })?.item).toMatchObject({ category: 'other', amount: 94.5, frequency: 'one-off', nextDue: '2027-03-10' });
      expect(of({ repeatMonths: null })?.item).toMatchObject({ frequency: 'one-off' });
      // An overdue repeating renewal is assumed to have rolled on.
      expect(of({ renewalDate: '2026-11-20' })?.item.nextDue).toBe('2027-11-20');
      expect(of({ kind: 'subscription', pricePeriod: 'month', repeatMonths: 1, renewalDate: '2026-11-20', price: 5 })?.item.nextDue).toBe('2026-12-20');
      expect(of({ renewalDate: TODAY })?.item.nextDue).toBe(TODAY);
      // Nothing to report without a price, or once archived.
      expect(of({ price: null })).toBeNull();
      expect(of({ price: 0 })).toBeNull();
      expect(of({ archived: true })).toBeNull();
      // The provider is added to the label unless it is already in the title.
      expect(of({ title: 'Car insurance', provider: 'Aviva' })?.item.label).toBe('Car insurance (Aviva)');
      expect(of({ title: 'Aviva car insurance', provider: 'Aviva' })?.item.label).toBe('Aviva car insurance');
    });

    it('reports active priced renewals and the energy estimate, and sets the energy service', async () => {
      expect(t.app.services.energy?.electricityUnitRate()).toBeNull();
      await renewal({ kind: 'car-insurance', title: 'Car insurance', renewalDate: '2027-03-10', price: 480 });
      await renewal({ kind: 'mot', title: 'MOT', renewalDate: '2027-05-01' }); // no price: not a cost
      const archived = await renewal({ kind: 'mobile', title: 'Old phone', renewalDate: '2027-05-01', price: 12, pricePeriod: 'month' });
      await t.api('PATCH', `/api/renewals/${archived.id}`, { archived: true });

      let costs = (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'renewals');
      expect(costs.map((c) => c.label)).toEqual(['Car insurance']);

      const tariff = await t.api('PUT', '/api/energy/tariff', {
        supplier: 'Octopus',
        tariffName: 'Flexible',
        type: 'variable',
        electricityUnitRate: 25,
        electricityStandingCharge: 50,
        gasUnitRate: 6,
        gasStandingCharge: 30,
        annualElectricityKwh: 3000,
        annualGasKwh: 10000,
      });
      expect(tariff.status).toBe(200);
      expect(t.app.services.energy?.electricityUnitRate()).toBe(25);
      expect(t.app.services.energy?.gasUnitRate()).toBe(6);

      // (25p × 3000 + 50p × 365) + (6p × 10000 + 30p × 365) = £932.50 + £709.50 = £1,642 a year → £136.83 a month.
      costs = (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'renewals');
      expect(costs.find((c) => c.id === 'energy-tariff')).toEqual({
        id: 'energy-tariff',
        module: 'renewals',
        label: 'Gas and electricity',
        category: 'utilities',
        amount: 136.83,
        frequency: 'monthly',
        nextDue: null,
        endsOn: null,
        url: '/renewals/energy',
        estimated: true,
        kind: 'estimated',
        subject: 'energy',
        partOf: null,
      });

      // Once the family types in what they really pay for energy, that figure replaces the estimate.
      await renewal({ kind: 'energy', title: 'Energy', renewalDate: '2027-09-01', price: 150, pricePeriod: 'month' });
      costs = (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'renewals');
      expect(costs.map((c) => c.label).sort()).toEqual(['Car insurance', 'Energy']);
    });

    it('counts a renewal once when a regular payment is linked to it', async () => {
      const r = await renewal({ kind: 'broadband', title: 'Broadband', provider: 'BT', renewalDate: '2027-08-01', price: 420, repeatMonths: 12 });
      const before = (await t.api<RunningCosts>('GET', '/api/money/running-costs')).body;
      expect(before.monthlyTotal).toBe(35);

      const p = await payment({ name: 'BT broadband direct debit', amount: 35, paymentDay: 3, category: 'utilities', linked: { module: 'renewals', id: r.id } });
      const after = (await t.api<RunningCosts>('GET', '/api/money/running-costs')).body;
      expect(after.monthlyTotal).toBe(35); // not £70
      expect(after.items.map((i) => i.label)).toEqual(['BT broadband direct debit']);
      expect(after.items[0].linkedTo).toEqual({ ref: `renewals:${r.id}`, label: 'Broadband (BT)', url: `/renewals/${r.id}`, missing: false });
      expect(after.notCounted).toEqual([
        {
          ref: `renewals:${r.id}`,
          label: 'Broadband (BT)',
          reason: 'linked',
          monthly: 35,
          amount: 420,
          frequency: 'yearly',
          url: `/renewals/${r.id}`,
          countedAs: { ref: `money:pay-${p.id}`, label: 'BT broadband direct debit', sourceLabel: 'Money', url: `/money/costs/${ref(`money:pay-${p.id}`)}` },
        },
      ]);
      // The registry itself reports it once too: from the area that owns the bill (Money leaves out the payment standing in for it).
      const costs = (await t.api<CostItem[]>('GET', '/api/costs')).body;
      expect(costs.map((c) => `${c.module}:${c.label}`)).toEqual(['renewals:Broadband (BT)']);
      // The renewal knows who pays for it.
      const detail = (await t.api<MoneyCommitmentDetail>('GET', `/api/money/commitments/detail?ref=${ref(`renewals:${r.id}`)}`)).body;
      expect(detail.paidBy).toEqual({ ref: `money:pay-${p.id}`, label: 'BT broadband direct debit', amount: 35, frequency: 'monthly' });

      // A second payment cannot claim the same renewal.
      const second = await t.api('POST', '/api/money/payments', { name: 'Twin', amount: 1, linked: { module: 'renewals', id: r.id } });
      expect(second.status).toBe(400);
      expect(second.body.message).toMatch(/already linked/);

      // Deleting the renewal unlinks the payment and forgets what Money kept about it.
      await t.api('DELETE', `/api/renewals/${r.id}`);
      expect((await t.api<RegularPayment>('GET', `/api/money/payments/${p.id}`)).body.linked).toBeNull();
      expect((await t.api<RunningCosts>('GET', '/api/money/running-costs')).body.notCounted).toEqual([]);
    });

    it('leaves renewals out when that area is switched off', async () => {
      await renewal({ kind: 'car-insurance', title: 'Car insurance', renewalDate: '2027-03-10', price: 480 });
      await payment({ name: 'Water', amount: 40, category: 'utilities' });
      expect((await t.api<RunningCosts>('GET', '/api/money/running-costs')).body.items).toHaveLength(2);
      await t.api('PATCH', '/api/settings', { disabledModules: ['renewals'] });
      const costs = (await t.api<RunningCosts>('GET', '/api/money/running-costs')).body;
      expect(costs.items.map((i) => i.label)).toEqual(['Water']);
      // And Money itself can be switched off.
      await t.api('PATCH', '/api/settings', { disabledModules: ['renewals', 'money'] });
      expect((await t.api('GET', '/api/money/summary')).status).toBe(404);
      expect((await t.api<CostItem[]>('GET', '/api/costs')).body).toEqual([]);
    });
  });

  describe('the monthly budget', () => {
    it('fills categories from every regular cost, normalised to a month', async () => {
      fakeCosts(t, 'house', [cost({ id: 'mortgage', label: 'Mortgage', amount: 950, nextDue: '2027-01-01' })]);
      fakeCosts(t, 'vehicles', [
        cost({ id: 'tax', label: 'Car tax', category: 'transport', amount: 195, frequency: 'yearly', nextDue: '2027-04-01' }),
        cost({ id: 'finance', label: 'Car finance', category: 'transport', amount: 210 }),
        cost({ id: 'old-loan', label: 'Finished loan', category: 'transport', amount: 99, endsOn: '2026-11-30' }),
      ]);
      fakeCosts(t, 'meals', [cost({ id: 'shop', label: 'Weekly shop', category: 'food', amount: 120, frequency: 'weekly', estimated: true })]);
      fakeCosts(t, 'trips', [
        cost({ id: 'cottage', label: 'Cottage balance', category: 'holidays', amount: 400, frequency: 'one-off', nextDue: '2026-12-20' }),
        cost({ id: 'flights', label: 'Flights', category: 'holidays', amount: 800, frequency: 'one-off', nextDue: '2027-02-10' }),
      ]);
      await payment({ name: 'Council tax', amount: 182, paymentDay: 1, category: 'housing' });
      await t.api('POST', '/api/money/incomes', { label: 'Salary', amount: 2600, memberId: t.admin.id, payDay: 28 });
      await t.api('POST', '/api/money/incomes', { label: 'Child benefit', amount: 102.4, frequency: 'four-weekly', nextDate: '2026-12-14' });
      await t.api('PATCH', '/api/money/categories/food', { monthlyLimit: 600 });
      await t.api('PATCH', '/api/money/categories/transport', { monthlyLimit: 200 });

      const b = (await t.api<MoneyBudgetMonth>('GET', '/api/money/budget')).body;
      expect(b).toMatchObject({ month: '2026-12', isCurrent: true, hasBudget: true, daysLeft: 25 });
      const cat = (id: string) => b.categories.find((c) => c.id === id)!;
      expect(cat('housing')).toMatchObject({ committed: 1132, expected: 0, used: 1132, limit: null, left: null, over: false });
      expect(cat('housing').items.map((i) => [i.label, i.monthly])).toEqual([
        ['Mortgage', 950],
        ['Council tax', 182],
      ]);
      // Yearly car tax is a twelfth each month; the finished loan is gone.
      expect(cat('transport')).toMatchObject({ committed: 226.25, limit: 200, left: -26.25, over: true });
      // The weekly shop is an estimate: £120 × 52 / 12.
      expect(cat('food')).toMatchObject({ committed: 0, expected: 520, used: 520, left: 80 });
      // A one-off counts in the month it falls due — December's cottage, not February's flights.
      expect(cat('holidays')).toMatchObject({ committed: 400 });
      // Income: £2,600 + £102.40 × 13 / 12.
      expect(b.income.map((i) => i.monthly)).toEqual([2600, 110.93]);
      expect(b.totals).toMatchObject({ income: 2710.93, committed: 1758.25, expected: 520, spent: 0, used: 2278.25, left: 432.68, budgeted: 800 });
    });

    it('tracks variable spending with the quick log, and real spending replaces an estimate', async () => {
      fakeCosts(t, 'meals', [cost({ id: 'shop', label: 'Weekly shop', category: 'food', amount: 400, estimated: true })]);
      const fun = (await t.api('POST', '/api/money/categories', { name: 'Fun', emoji: '🎉', monthlyLimit: 100 })).body;
      expect(fun).toMatchObject({ name: 'Fun', builtin: false, monthlyLimit: 100 });
      await t.api('PATCH', '/api/money/categories/food', { monthlyLimit: 450 });

      const spend = async (body: Record<string, unknown>) => {
        const res = await t.api('POST', '/api/money/spends', body);
        expect(res.status).toBe(200);
        return res.body;
      };
      const first = await spend({ amount: 62.4, category: 'food', note: 'Big shop' });
      expect(first).toMatchObject({ date: TODAY, memberId: t.admin.id, amount: 62.4, category: 'food', note: 'Big shop' });
      await spend({ amount: 30, category: fun.id, note: 'Cinema' });
      await spend({ amount: 85, category: fun.id, date: '2026-12-01' });
      await spend({ amount: 19.99, category: fun.id, date: '2026-11-30' }); // last month
      await spend({ amount: 5, category: fun.id, date: '2026-12-31' }); // last day of this month counts

      let b = (await t.api<MoneyBudgetMonth>('GET', '/api/money/budget')).body;
      const cat = (id: string) => b.categories.find((c) => c.id === id)!;
      expect(cat(fun.id)).toMatchObject({ spent: 120, used: 120, left: -20, over: true });
      // Food: the £400 estimate still stands while only £62.40 has really been spent.
      expect(cat('food')).toMatchObject({ expected: 400, spent: 62.4, used: 400, left: 50 });
      expect(b.totals).toMatchObject({ spent: 182.4, used: 520 });

      // Spend past the estimate and the real figure takes over.
      await spend({ amount: 360, category: 'food' });
      b = (await t.api<MoneyBudgetMonth>('GET', '/api/money/budget')).body;
      expect(cat('food')).toMatchObject({ spent: 422.4, used: 422.4, left: 27.6, over: false });

      const list = (await t.api('GET', '/api/money/spends?month=2026-12')).body;
      expect(list).toHaveLength(5);
      expect((await t.api('GET', `/api/money/spends?month=2026-12&category=${fun.id}`)).body).toHaveLength(3);
      expect((await t.api('GET', '/api/money/spends?month=2026-11')).body).toHaveLength(1);

      // Edit and delete.
      const edited = await t.api('PATCH', `/api/money/spends/${first.id}`, { amount: 60 });
      expect(edited.body.amount).toBe(60);
      expect((await t.api('DELETE', `/api/money/spends/${first.id}`)).status).toBe(200);
      expect((await t.api('GET', '/api/money/spends')).body).toHaveLength(4);

      // Validation.
      expect((await t.api('POST', '/api/money/spends', { amount: 0, category: 'food' })).status).toBe(400);
      expect((await t.api('POST', '/api/money/spends', { amount: 5, category: 'nope' })).status).toBe(404);
      expect((await t.api('GET', '/api/money/spends?month=2026-13')).status).toBe(400);
    });

    it('rolls into a new month by itself and lets earlier months be looked back at', async () => {
      fakeCosts(t, 'house', [cost({ id: 'mortgage', label: 'Mortgage', amount: 950 })]);
      await t.api('POST', '/api/money/incomes', { label: 'Salary', amount: 2000 });
      await t.api('PATCH', '/api/money/categories/food', { monthlyLimit: 400 });
      await t.api('POST', '/api/money/spends', { amount: 150, category: 'food' });
      const december = (await t.api<MoneyBudgetMonth>('GET', '/api/money/budget')).body;
      expect(december.totals).toMatchObject({ income: 2000, used: 1100, left: 900 });

      // New Year: the mortgage has gone up and there is a pay rise.
      setClock(t, '2027-01-03T09:00:00.000Z');
      fakeCosts(t, 'house', [cost({ id: 'mortgage', label: 'Mortgage', amount: 1010 })]);
      const salary = (await t.api('GET', '/api/money/incomes')).body[0];
      await t.api('PATCH', `/api/money/incomes/${salary.id}`, { amount: 2100 });

      const january = (await t.api<MoneyBudgetMonth>('GET', '/api/money/budget')).body;
      expect(january).toMatchObject({ month: '2027-01', isCurrent: true, daysLeft: 29 });
      expect(january.totals).toMatchObject({ income: 2100, used: 1010, spent: 0, left: 1090 });

      // December is still there as it stood…
      const back = (await t.api<MoneyBudgetMonth>('GET', '/api/money/budget?month=2026-12')).body;
      expect(back).toMatchObject({ month: '2026-12', isCurrent: false, hasBudget: true, daysLeft: 0 });
      expect(back.totals).toMatchObject({ income: 2000, used: 1100, left: 900 });
      // …and a forgotten receipt can still be added to it.
      await t.api('POST', '/api/money/spends', { amount: 40, category: 'food', date: '2026-12-30' });
      const again = (await t.api<MoneyBudgetMonth>('GET', '/api/money/budget?month=2026-12')).body;
      expect(again.categories.find((c) => c.id === 'food')).toMatchObject({ spent: 190, limit: 400, left: 210 });
      expect(again.totals.left).toBe(860);

      // A month from before Money was used only has its spending.
      await t.api('POST', '/api/money/spends', { amount: 12, category: 'other', date: '2026-10-15' });
      const october = (await t.api<MoneyBudgetMonth>('GET', '/api/money/budget?month=2026-10')).body;
      expect(october).toMatchObject({ hasBudget: false });
      expect(october.totals).toMatchObject({ income: 0, spent: 12 });

      const months = (await t.api<MoneyBudgetMonthSummary[]>('GET', '/api/money/budget/months')).body;
      expect(months.map((m) => [m.month, m.hasBudget, m.left])).toEqual([
        ['2027-01', true, 1090],
        ['2026-12', true, 860],
        ['2026-10', false, -12],
      ]);

      expect((await t.api('GET', '/api/money/budget?month=2027-02')).status).toBe(400); // not started yet
      expect((await t.api('GET', '/api/money/budget?month=december')).status).toBe(400);
      for (const range of ['from=9999-12-01&to=9999-12-31', 'from=1899-12-01&to=1899-12-31', 'from=2027-02-30&to=2027-03-01']) {
        expect((await t.api('GET', `/api/money/calendar?${range}`)).status, range).toBe(400);
      }
    });

    it('looks after categories: built-in ones stay, family ones can be renamed, archived or deleted', async () => {
      const all = (await t.api('GET', '/api/money/categories')).body;
      expect(all).toHaveLength(13);
      expect(all.every((c: { builtin: boolean }) => c.builtin)).toBe(true);
      expect((await t.api('DELETE', '/api/money/categories/food')).status).toBe(400);
      expect((await t.api('PATCH', '/api/money/categories/food', { archived: true })).status).toBe(400);

      const fuel = (await t.api('POST', '/api/money/categories', { name: 'Fuel', emoji: '⛽', monthlyLimit: 120 })).body;
      expect((await t.api('POST', '/api/money/categories', { name: 'fuel' })).status).toBe(400); // already there
      expect((await t.api('PATCH', `/api/money/categories/${fuel.id}`, { name: 'Petrol', monthlyLimit: null })).body).toMatchObject({ name: 'Petrol', monthlyLimit: null });

      // Unused: really deleted.
      const spare = (await t.api('POST', '/api/money/categories', { name: 'Spare' })).body;
      expect((await t.api('DELETE', `/api/money/categories/${spare.id}`)).body).toEqual({ ok: true, archived: false });
      // In use: put away, so old spending keeps its name.
      await t.api('POST', '/api/money/spends', { amount: 50, category: fuel.id });
      expect((await t.api('DELETE', `/api/money/categories/${fuel.id}`)).body).toEqual({ ok: true, archived: true });
      expect((await t.api('GET', '/api/money/categories')).body).toHaveLength(13);
      expect((await t.api('GET', '/api/money/categories?includeArchived=1')).body).toHaveLength(14);
      expect((await t.api('POST', '/api/money/spends', { amount: 5, category: fuel.id })).status).toBe(400);
      const b = (await t.api<MoneyBudgetMonth>('GET', '/api/money/budget')).body;
      expect(b.categories.find((c) => c.id === fuel.id)).toMatchObject({ name: 'Petrol', spent: 50, limit: null });
      // Adding it again brings the old one back.
      expect((await t.api('POST', '/api/money/categories', { name: 'Petrol' })).body.id).toBe(fuel.id);
    });

    it('only grown-ups can have an income', async () => {
      const kid = await t.addMember({ name: 'Sam', role: 'child' });
      const res = await t.api('POST', '/api/money/incomes', { label: 'Pocket money', amount: 5, memberId: kid.member.id });
      expect(res.status).toBe(400);
      const ok = await t.api('POST', '/api/money/incomes', { label: 'Wages', amount: 450, frequency: 'weekly', nextDate: '2026-12-11' });
      expect(ok.body).toMatchObject({ monthly: 1950, nextDate: '2026-12-11', payDay: null, memberId: null });
      expect((await t.api('DELETE', `/api/money/incomes/${ok.body.id}`)).status).toBe(200);
      expect((await t.api('GET', '/api/money/incomes')).body).toEqual([]);
    });
  });

  describe('upcoming payments', () => {
    it('lays out the next weeks with a running total and the biggest days', async () => {
      fakeCosts(t, 'house', [cost({ id: 'mortgage', label: 'Mortgage', amount: 950, nextDue: '2027-01-01' })]);
      fakeCosts(t, 'vehicles', [cost({ id: 'insurance', label: 'Car insurance', category: 'insurance', amount: 480, frequency: 'yearly', nextDue: '2027-01-01' })]);
      fakeCosts(t, 'meals', [cost({ id: 'shop', label: 'Weekly shop', category: 'food', amount: 120, frequency: 'weekly', estimated: true })]); // no date
      await payment({ name: 'Netflix', amount: 10.99, kind: 'subscription', nextDate: '2026-12-10' });
      await payment({ name: 'Cleaner', amount: 30, frequency: 'weekly', nextDate: '2026-12-11' });
      await renewal({ kind: 'tv-licence', title: 'TV licence', renewalDate: '2026-12-28', price: 174.5 });
      await t.api('POST', '/api/money/incomes', { label: 'Salary', amount: 2600, payDay: 28 });

      const u = (await t.api<MoneyUpcomingPayments>('GET', '/api/money/upcoming?days=30')).body;
      expect(u).toMatchObject({ from: TODAY, to: '2027-01-06', days: 30 });
      expect(u.items.map((i) => [i.date, i.label, i.amount, i.runningTotal])).toEqual([
        ['2026-12-10', 'Netflix', 10.99, 10.99],
        ['2026-12-11', 'Cleaner', 30, 40.99],
        ['2026-12-18', 'Cleaner', 30, 70.99],
        ['2026-12-25', 'Cleaner', 30, 100.99],
        ['2026-12-28', 'TV licence', 174.5, 275.49],
        ['2027-01-01', 'Mortgage', 950, 1225.49],
        ['2027-01-01', 'Car insurance', 480, 1705.49],
        ['2027-01-01', 'Cleaner', 30, 1735.49],
      ]);
      expect(u.total).toBe(1735.49);
      expect(u.biggestDays).toEqual([
        { date: '2027-01-01', total: 1460, count: 3 },
        { date: '2026-12-28', total: 174.5, count: 1 },
        { date: '2026-12-11', total: 30, count: 1 },
      ]);
      expect(u.items.find((i) => i.label === 'Mortgage')).toMatchObject({ big: true, sourceLabel: 'Our home', module: 'house', url: '/house' });
      expect(u.items.find((i) => i.label === 'TV licence')).toMatchObject({ big: true, sourceLabel: 'Renewals' }); // yearly
      expect(u.items.find((i) => i.label === 'Netflix')).toMatchObject({ big: false, sourceLabel: 'Money' });
      expect(u.payDays).toEqual([{ date: '2026-12-28', label: 'Salary', amount: 2600, memberId: null }]);
      expect(u.undated).toEqual({ count: 1, monthly: 520 });

      expect((await t.api<MoneyUpcomingPayments>('GET', '/api/money/upcoming')).body.days).toBe(60);
      expect((await t.api('GET', '/api/money/upcoming?days=500')).status).toBe(400);
    });

    it('puts only its rarer payments on the agenda (not routine weekly or monthly ones), reminding about large or yearly ones', async () => {
      await payment({ name: 'Netflix', amount: 10.99, kind: 'subscription', nextDate: '2026-12-10' });
      await payment({ name: 'Council tax', amount: 182, paymentDay: 1, category: 'housing', account: 'Joint account' });
      await payment({ name: 'Pocket money', amount: 5, frequency: 'weekly', nextDate: '2026-12-11', category: 'children' });
      await payment({ name: 'Water', amount: 120, frequency: 'quarterly', nextDate: '2027-01-01', category: 'utilities', account: 'Joint account' });
      await payment({ name: 'Window cleaner', amount: 20, frequency: 'quarterly', nextDate: '2026-12-20', kind: 'card' });
      await payment({ name: 'Magazine', amount: 49, frequency: 'yearly', nextDate: '2027-01-15', kind: 'subscription' });
      fakeCosts(t, 'house', [cost({ id: 'mortgage', label: 'Mortgage', amount: 950, nextDue: '2027-01-01' })]); // the house module reports its own dates

      const agenda = (await t.api<AgendaItem[]>('GET', '/api/agenda?from=2026-12-07&to=2027-01-31')).body.filter((a) => a.module === 'money');
      const payments = agenda.filter((a) => a.id.startsWith('pay-'));
      expect(payments.map((a) => [a.date, a.title, a.remindDaysBefore])).toEqual([
        ['2026-12-20', 'Window cleaner: £20', []],
        ['2027-01-01', 'Water: £120', [3]],
        ['2027-01-15', 'Magazine: £49', [3]],
      ]);
      for (const a of agenda) expect(a).toMatchObject({ adultOnly: true, notifyKind: 'money', hiddenFrom: [], memberIds: [] });
      expect(payments[1].detail).toBe('Direct debit from Joint account');
      // The routine ones are still on the Upcoming page, of course.
      const upcoming = (await t.api<MoneyUpcomingPayments>('GET', '/api/money/upcoming?days=30')).body;
      expect(upcoming.items.map((i) => i.label)).toEqual(expect.arrayContaining(['Netflix', 'Pocket money', 'Council tax']));
      expect(new Set(agenda.map((a) => a.id)).size).toBe(agenda.length); // ids are unique
    });
  });

  describe('subscriptions', () => {
    it('totals them, nudges about ones not looked at for a year, and reminds before a free trial ends', async () => {
      const kid = await t.addMember({ name: 'Sam', role: 'child' });
      const netflix = await payment({ name: 'Netflix', amount: 10.99, kind: 'subscription', nextDate: '2026-12-10', memberIds: [t.admin.id, kid.member.id], cancelUrl: 'https://www.netflix.com/cancelplan' });
      await payment({ name: 'Disney+', amount: 79.9, frequency: 'yearly', kind: 'subscription', nextDate: '2027-04-02', lastReviewed: '2025-11-30' });
      await payment({ name: 'Audiobooks', amount: 7.99, kind: 'subscription', nextDate: '2026-12-21', trialEnds: '2026-12-21' });
      const spotify = await renewal({ kind: 'subscription', title: 'Spotify family', renewalDate: '2026-12-15', price: 17.99, pricePeriod: 'month' });
      await payment({ name: 'Council tax', amount: 182, category: 'housing' }); // not a subscription

      let subs = (await t.api<MoneySubscriptionsView>('GET', '/api/money/subscriptions')).body;
      expect(subs.items.map((i) => i.label)).toEqual(['Disney+', 'Spotify family', 'Netflix', 'Audiobooks']); // the one needing a look first
      // A free trial still running is listed but costs nothing yet: 10.99 + 6.66 + 17.99 (Audiobooks' £7.99 comes later).
      expect(subs.monthlyTotal).toBe(35.64);
      expect(subs.yearlyTotal).toBe(427.66);
      expect(subs.trials).toEqual({ count: 1, monthlyAfter: 7.99 });
      expect(subs.reviewDue).toBe(1);
      expect(subs.items[0]).toMatchObject({ reviewDue: true, lastReviewed: '2025-11-30' });
      expect(subs.items.find((i) => i.label === 'Netflix')).toMatchObject({ memberIds: [t.admin.id, kid.member.id], cancelUrl: 'https://www.netflix.com/cancelplan', reviewDue: false, kind: 'payment' });
      expect(subs.items.find((i) => i.label === 'Spotify family')).toMatchObject({ kind: 'renewal', url: `/renewals/${spotify.id}`, sourceLabel: 'Renewals' });
      expect(subs.items.find((i) => i.label === 'Audiobooks')).toMatchObject({ trialEnds: '2026-12-21' });

      // "Still worth it" — for a payment and for a renewal.
      const disney = subs.items[0];
      const reviewed = await t.api<MoneyCommitment>('POST', `/api/money/commitments/reviewed?ref=${ref(disney.ref)}`);
      expect(reviewed.body).toMatchObject({ lastReviewed: TODAY, reviewDue: false });
      const spotifyReviewed = await t.api<MoneyCommitment>('POST', `/api/money/commitments/reviewed?ref=${ref(`renewals:${spotify.id}`)}`);
      expect(spotifyReviewed.body.lastReviewed).toBe(TODAY);
      expect((await t.api<RegularPayment>('POST', `/api/money/payments/${netflix.id}/reviewed`)).body.lastReviewed).toBe(TODAY);
      subs = (await t.api<MoneySubscriptionsView>('GET', '/api/money/subscriptions')).body;
      expect(subs.reviewDue).toBe(0);

      // A year on, everything is due another look, and the agenda carries the nudge on the day.
      const agenda = (await t.api<AgendaItem[]>('GET', '/api/agenda?from=2026-12-07&to=2027-12-31')).body.filter((a) => a.module === 'money');
      expect(agenda.filter((a) => a.id.startsWith('review-')).map((a) => [a.date, a.title, a.remindDaysBefore])).toContainEqual(['2027-12-07', 'Still worth it? Netflix', [0]]);
      expect(agenda.find((a) => a.id.startsWith('trial-'))).toMatchObject({ date: '2026-12-21', title: 'Free trial ends: Audiobooks', remindDaysBefore: [3, 1] });
      setClock(t, '2027-12-08T12:00:00.000Z');
      expect((await t.api<MoneySubscriptionsView>('GET', '/api/money/subscriptions')).body.reviewDue).toBe(4);
    });

    it('charges nothing while a free trial lasts', async () => {
      await payment({ name: 'Audiobooks', amount: 7.99, kind: 'subscription', nextDate: '2026-12-10', trialEnds: '2027-01-10' });
      const u = (await t.api<MoneyUpcomingPayments>('GET', '/api/money/upcoming?days=60')).body;
      expect(u.items.map((i) => i.date)).toEqual(['2027-01-10']);
      const b = (await t.api<MoneyBudgetMonth>('GET', '/api/money/budget')).body;
      expect(b.totals.used).toBe(0);
      const f = (await t.api<MoneyForecast>('GET', '/api/money/forecast?months=3')).body;
      expect(f.months.map((m) => m.costs)).toEqual([0, 7.99, 7.99]);
    });
  });

  describe('contracts and price rises', () => {
    it('records a known rise, shows the yearly impact, and applies it on the day', async () => {
      const p = await payment({ name: 'Sky broadband', amount: 32, paymentDay: 14, category: 'utilities', contractEnd: '2027-09-30', noticeDays: 30 });
      const r = `money:pay-${p.id}`;

      // "Goes up by 3.9% + £3"-style rises: a percentage…
      const rise = await t.api<MoneyPriceChange>('POST', '/api/money/price-changes', { ref: r, effectiveDate: '2027-04-01', increasePercent: 6.25, note: 'April rise' });
      expect(rise.status).toBe(200);
      expect(rise.body).toMatchObject({ effectiveDate: '2027-04-01', oldAmount: 32, newAmount: 34, difference: 2, percent: 6.3, yearlyImpact: 24, upcoming: true, note: 'April rise' });
      // …and a later one in pounds, on top of the first.
      const second = await t.api<MoneyPriceChange>('POST', '/api/money/price-changes', { ref: r, effectiveDate: '2027-10-01', increaseAmount: 5 });
      expect(second.body).toMatchObject({ oldAmount: 34, newAmount: 39, difference: 5, yearlyImpact: 60 });

      const contracts = (await t.api<MoneyContractsView>('GET', '/api/money/contracts')).body;
      expect(contracts.items).toHaveLength(1);
      expect(contracts.items[0]).toMatchObject({ label: 'Sky broadband', amount: 32, yearly: 384, yearlyAfterRises: 468, contractEnd: '2027-09-30', noticeDays: 30, noticeBy: '2027-08-31', trackable: true });
      expect(contracts.items[0].rises.map((x) => [x.effectiveDate, x.oldAmount, x.newAmount])).toEqual([
        ['2027-04-01', 32, 34],
        ['2027-10-01', 34, 39],
      ]);
      expect(contracts).toMatchObject({ yearlyNow: 384, yearlyAfter: 468, yearlyImpact: 84 });
      expect(contracts.rises.map((x) => x.label)).toEqual(['Sky broadband', 'Sky broadband']);

      // On the agenda: the rise (with a reminder a week before), the notice deadline and the contract end.
      const agenda = (await t.api<AgendaItem[]>('GET', '/api/agenda?from=2026-12-07&to=2027-12-31')).body.filter((a) => a.module === 'money' && !a.id.startsWith('pay-') && !a.id.startsWith('review-'));
      expect(agenda.map((a) => [a.date, a.title, a.remindDaysBefore])).toEqual([
        ['2027-04-01', 'Sky broadband goes up to £34', [7]],
        ['2027-08-31', 'Last day to give notice: Sky broadband', [14, 3]],
        ['2027-09-30', 'Contract ends: Sky broadband', []],
        ['2027-10-01', 'Sky broadband goes up to £39', [7]],
      ]);
      expect(agenda[0].detail).toBe('From £32 a month — about £24 more a year');

      // The forecast uses the new price from its date: 4 payments at £32 (Dec–Mar), 6 at £34, 2 at £39.
      const f = (await t.api<MoneyForecast>('GET', '/api/money/forecast')).body;
      expect(f.months.map((m) => m.costs)).toEqual([32, 32, 32, 32, 34, 34, 34, 34, 34, 34, 39, 39]);
      expect(f.totalCosts).toBe(410);
      expect(f.risesImpact).toBe(26);
      expect(f.months[4].notable).toContainEqual({ ref: r, label: 'Sky broadband', amount: 34, date: '2027-04-01', reason: 'price-change', costKind: 'committed' });

      // The day arrives: the price is simply the new one, and the change has moved into the history.
      setClock(t, '2027-04-01T08:00:00.000Z');
      expect((await t.api<RegularPayment>('GET', `/api/money/payments/${p.id}`)).body.amount).toBe(34);
      const detail = (await t.api<MoneyCommitmentDetail>('GET', `/api/money/commitments/detail?ref=${ref(r)}`)).body;
      expect(detail.history.map((h) => [h.effectiveDate, h.oldAmount, h.newAmount, h.upcoming])).toEqual([['2027-04-01', 32, 34, false]]);
      expect(detail.rises.map((x) => [x.effectiveDate, x.oldAmount, x.newAmount])).toEqual([['2027-10-01', 34, 39]]);
      expect((await t.api<CostItem[]>('GET', '/api/costs')).body.find((c) => c.module === 'money')?.amount).toBe(34);
    });

    it('takes a new price outright, a price cut, and history filled in afterwards', async () => {
      const p = await payment({ name: 'Mobile', amount: 20, category: 'utilities' });
      const r = `money:pay-${p.id}`;
      // It went up last month and nobody noted it: recording it makes £22 the price now.
      const past = await t.api<MoneyPriceChange>('POST', '/api/money/price-changes', { ref: r, effectiveDate: '2026-11-01', newAmount: 22 });
      expect(past.body).toMatchObject({ oldAmount: 20, newAmount: 22, upcoming: false });
      expect((await t.api<RegularPayment>('GET', `/api/money/payments/${p.id}`)).body.amount).toBe(22);
      // Older history, with both prices, leaves today's price alone.
      await t.api('POST', '/api/money/price-changes', { ref: r, effectiveDate: '2025-11-01', oldAmount: 18, newAmount: 20 });
      expect((await t.api<RegularPayment>('GET', `/api/money/payments/${p.id}`)).body.amount).toBe(22);
      // A cut that is coming.
      const cut = await t.api<MoneyPriceChange>('POST', '/api/money/price-changes', { ref: r, effectiveDate: '2027-02-01', increaseAmount: -7 });
      expect(cut.body).toMatchObject({ newAmount: 15, difference: -7, yearlyImpact: -84 });
      // Entering the same date again replaces it rather than stacking.
      await t.api('POST', '/api/money/price-changes', { ref: r, effectiveDate: '2027-02-01', newAmount: 16 });
      const detail = (await t.api<MoneyCommitmentDetail>('GET', `/api/money/commitments/detail?ref=${ref(r)}`)).body;
      expect(detail.rises.map((x) => x.newAmount)).toEqual([16]);
      expect(detail.history.map((h) => [h.effectiveDate, h.oldAmount, h.newAmount])).toEqual([
        ['2026-11-01', 20, 22],
        ['2025-11-01', 18, 20],
      ]);
      // Removing a change.
      expect((await t.api('DELETE', `/api/money/price-changes/${detail.rises[0].id}`)).status).toBe(200);
      expect((await t.api<MoneyCommitmentDetail>('GET', `/api/money/commitments/detail?ref=${ref(r)}`)).body.rises).toEqual([]);

      // Validation.
      const bad: [Record<string, unknown>, RegExp][] = [
        [{ ref: r, effectiveDate: '2027-04-01' }, /just one/],
        [{ ref: r, effectiveDate: '2027-04-01', newAmount: 30, increasePercent: 5 }, /just one/],
        [{ ref: r, effectiveDate: '2027-04-01', increaseAmount: -30 }, /more than £0/],
        [{ ref: r, effectiveDate: '2027-04-01', newAmount: 22 }, /same as the price now/],
        [{ ref: r, effectiveDate: 'April', newAmount: 30 }, /date like/],
      ];
      for (const [body, message] of bad) {
        const res = await t.api('POST', '/api/money/price-changes', body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.message).toMatch(message);
      }
      expect((await t.api('POST', '/api/money/price-changes', { ref: 'money:pay-ghost', effectiveDate: '2027-04-01', newAmount: 3 })).status).toBe(404);
      fakeCosts(t, 'house', [cost({ id: 'mortgage', amount: 950 })]);
      expect((await t.api('POST', '/api/money/price-changes', { ref: 'house:mortgage', effectiveDate: '2027-04-01', newAmount: 990 })).status).toBe(400);
    });

    it('tracks rises on a renewal in its own price, and reuses its "renewed" history', async () => {
      // A yearly price paid monthly: £360 a year = £30 a month.
      const r = await renewal({ kind: 'mobile', title: 'Phone contract', renewalDate: '2026-12-20', price: 360, repeatMonths: 1 });
      const rr = `renewals:${r.id}`;
      // Renewed once already, £24 dearer.
      await t.api('POST', `/api/renewals/${r.id}/renewed`, { price: 384 });

      await t.api('PUT', `/api/money/commitments/prefs?ref=${ref(rr)}`, { essential: false, cancelUrl: 'https://example.com/leave' });
      const rise = await t.api<MoneyPriceChange>('POST', '/api/money/price-changes', { ref: rr, effectiveDate: '2027-04-01', increasePercent: 10 });
      expect(rise.body).toMatchObject({ oldAmount: 384, newAmount: 422.4, yearlyImpact: 38.4 }); // in the renewal's yearly price

      const detail = (await t.api<MoneyCommitmentDetail>('GET', `/api/money/commitments/detail?ref=${ref(rr)}`)).body;
      expect(detail).toMatchObject({ kind: 'renewal', amount: 32, frequency: 'monthly', yearly: 384, yearlyAfterRises: 422.4, essential: false, cancelUrl: 'https://example.com/leave', trackable: true, sourceId: r.id });
      expect(detail.history).toHaveLength(1);
      expect(detail.history[0]).toMatchObject({ source: 'renewed', effectiveDate: '2026-12-20', oldAmount: 360, newAmount: 384, difference: 24, yearlyImpact: 24 });

      // The forecast pays £32 a month until April and £35.20 from then.
      const f = (await t.api<MoneyForecast>('GET', '/api/money/forecast?months=6')).body;
      expect(f.months.map((m) => m.costs)).toEqual([32, 32, 32, 32, 35.2, 35.2]);

      // On the day the renewal's own price is updated, so Renewals shows it too.
      setClock(t, '2027-04-02T08:00:00.000Z');
      await t.api('GET', '/api/money/summary');
      expect((await t.api<RenewalView>('GET', `/api/renewals/${r.id}`)).body.price).toBe(422.4);
    });

    it('keeps a notice period for a renewal and puts the deadline on the agenda', async () => {
      const r = await renewal({ kind: 'broadband', title: 'Broadband', renewalDate: '2027-03-01', price: 30, pricePeriod: 'month', repeatMonths: 18 });
      const rr = `renewals:${r.id}`;
      const saved = await t.api<MoneyCommitment>('PUT', `/api/money/commitments/prefs?ref=${ref(rr)}`, { noticeDays: 30 });
      expect(saved.body).toMatchObject({ contractEnd: '2027-03-01', noticeDays: 30, noticeBy: '2027-01-30' });
      const agenda = (await t.api<AgendaItem[]>('GET', '/api/agenda?from=2026-12-07&to=2027-03-31')).body.filter((a) => a.module === 'money');
      expect(agenda.map((a) => [a.date, a.title, a.remindDaysBefore])).toEqual([['2027-01-30', 'Last day to give notice: Broadband', [14, 3]]]);

      // Money's own things are changed in Money, not through prefs; and only renewals have a notice period here.
      const p = await payment({ name: 'x', amount: 1 });
      expect((await t.api('PUT', `/api/money/commitments/prefs?ref=${ref(`money:pay-${p.id}`)}`, { ignored: true })).status).toBe(400);
      fakeCosts(t, 'house', [cost({ id: 'mortgage', amount: 950 })]);
      expect((await t.api('PUT', `/api/money/commitments/prefs?ref=${ref('house:mortgage')}`, { noticeDays: 30 })).status).toBe(400);
      expect((await t.api('PUT', '/api/money/commitments/prefs?ref=nope:nothing', { ignored: true })).status).toBe(404);
    });
  });

  describe('shared expenses', () => {
    it('keeps running balances and the simplest repayments, and settles up', async () => {
      const sam = (await t.addMember({ name: 'Sam', role: 'adult' })).member;
      const alex = t.admin;
      const add = async (body: Record<string, unknown>) => {
        const res = await t.api<SharedExpense>('POST', '/api/money/expenses', body);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        return res.body;
      };

      // Split equally between the grown-ups by default; the odd penny goes to the first.
      const meal = await add({ description: 'Meal out', amount: 61.25, paidBy: alex.id });
      expect(meal).toMatchObject({ date: TODAY, splitMode: 'equal', repayment: false });
      expect(meal.shares.map((s) => s.amount).sort()).toEqual([30.62, 30.63]);
      expect(meal.shares.reduce((sum, s) => sum + toPence(s.amount), 0)).toBe(6125);

      // Custom amounts, and shares.
      await add({ description: 'Shoes and a jumper', amount: 80, paidBy: sam.id, splitMode: 'amounts', split: [{ memberId: alex.id, value: 55 }, { memberId: sam.id, value: 25 }] });
      await add({ description: 'Petrol', amount: 60, paidBy: alex.id, splitMode: 'shares', split: [{ memberId: alex.id, value: 1 }, { memberId: sam.id, value: 2 }], date: '2026-12-01' });

      let view = (await t.api<SharedExpensesView>('GET', '/api/money/expenses')).body;
      expect(view.expenses.map((e) => e.description)).toEqual(['Shoes and a jumper', 'Meal out', 'Petrol']); // newest first
      expect(view.total).toBe(201.25);
      const bal = (id: string) => view.balances.find((b) => b.memberId === id)!;
      const alexShare = meal.shares.find((s) => s.memberId === alex.id)!.amount;
      // Alex paid 61.25 + 60 = 121.25; Alex's share = (30.62 or 30.63) + 55 + 20.
      expect(bal(alex.id)).toMatchObject({ paid: 121.25, share: toPounds(toPence(alexShare) + 7500) });
      expect(toPence(bal(alex.id).balance) + toPence(bal(sam.id).balance)).toBe(0); // always sums to nothing
      expect(view.repayments).toHaveLength(1);
      expect(view.repayments[0]).toMatchObject({ from: sam.id, to: alex.id });
      const owed = view.repayments[0].amount;
      expect(owed).toBe(bal(alex.id).balance);

      // Part repayment, then the rest.
      const part = await t.api<SharedExpense>('POST', '/api/money/expenses/settle', { from: sam.id, to: alex.id, amount: 5 });
      expect(part.body).toMatchObject({ repayment: true, paidBy: sam.id, description: 'Repayment', shares: [{ memberId: alex.id, amount: 5 }] });
      view = (await t.api<SharedExpensesView>('GET', '/api/money/expenses')).body;
      expect(view.repayments).toEqual([{ from: sam.id, to: alex.id, amount: toPounds(toPence(owed) - 500) }]);
      await t.api('POST', '/api/money/expenses/settle', { from: sam.id, to: alex.id, amount: view.repayments[0].amount });
      view = (await t.api<SharedExpensesView>('GET', '/api/money/expenses')).body;
      expect(view.repayments).toEqual([]);
      expect(view.balances.every((b) => b.balance === 0)).toBe(true);
      expect(view.total).toBe(201.25); // repayments are not spending

      // Editing the amount of an equal split re-splits it; deleting removes it.
      const edited = await t.api<SharedExpense>('PATCH', `/api/money/expenses/${meal.id}`, { amount: 70 });
      expect(edited.body.shares.map((s) => s.amount)).toEqual([35, 35]);
      expect((await t.api('DELETE', `/api/money/expenses/${meal.id}`)).status).toBe(200);
      expect((await t.api<SharedExpensesView>('GET', '/api/money/expenses')).body.expenses.some((e) => e.id === meal.id)).toBe(false);
    });

    it('with three adults finds the fewest repayments', async () => {
      const sam = (await t.addMember({ name: 'Sam', role: 'adult' })).member;
      const gran = (await t.addMember({ name: 'Gran', role: 'adult' })).member;
      // Alex pays £90 for all three; Sam pays £30 for all three.
      await t.api('POST', '/api/money/expenses', { description: 'Shop', amount: 90, paidBy: t.admin.id });
      await t.api('POST', '/api/money/expenses', { description: 'Takeaway', amount: 30, paidBy: sam.id });
      const view = (await t.api<SharedExpensesView>('GET', '/api/money/expenses')).body;
      // Each owes £40 in all: Alex is £50 up, Sam £10 down, Gran £40 down.
      expect(Object.fromEntries(view.balances.map((b) => [b.memberId, b.balance]))).toEqual({ [t.admin.id]: 50, [sam.id]: -10, [gran.id]: -40 });
      expect(view.repayments).toEqual([
        { from: gran.id, to: t.admin.id, amount: 40 },
        { from: sam.id, to: t.admin.id, amount: 10 },
      ]);
    });

    it('validates who and how much', async () => {
      const kid = (await t.addMember({ name: 'Kid', role: 'child' })).member;
      const sam = (await t.addMember({ name: 'Sam', role: 'adult' })).member;
      const bad: [Record<string, unknown>, RegExp][] = [
        [{ description: 'x', amount: 10, paidBy: kid.id }, /grown-ups/],
        [{ description: 'x', amount: 10, paidBy: 'ghost' }, /not in this household/],
        [{ description: 'x', amount: 10, paidBy: sam.id, split: [{ memberId: kid.id }] }, /grown-ups/],
        [{ description: 'x', amount: 10, paidBy: sam.id, splitMode: 'amounts', split: [{ memberId: sam.id, value: 4 }, { memberId: t.admin.id, value: 5 }] }, /add up to £9.00, not £10.00/],
        [{ description: '', amount: 10, paidBy: sam.id }, /what it was for/],
        [{ description: 'x', amount: 0, paidBy: sam.id }, /more than £0/],
        [{ description: 'x', amount: 10, paidBy: sam.id, split: [] }, /at least one person/],
      ];
      for (const [body, message] of bad) {
        const res = await t.api('POST', '/api/money/expenses', body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.message).toMatch(message);
      }
      expect((await t.api('POST', '/api/money/expenses/settle', { from: sam.id, to: sam.id, amount: 5 })).status).toBe(400);
      expect((await t.api('PATCH', '/api/money/expenses/ghost', { amount: 5 })).status).toBe(404);
    });

    it('can still be corrected when someone in it has left the household', async () => {
      const sam = (await t.addMember({ name: 'Sam', role: 'adult' })).member;
      const meal = (await t.api<SharedExpense>('POST', '/api/money/expenses', { description: 'Takeaway', amount: 30, paidBy: sam.id })).body;
      const other = (await t.api<SharedExpense>('POST', '/api/money/expenses', { description: 'Milk', amount: 2, paidBy: t.admin.id, split: [{ memberId: t.admin.id }] })).body;
      expect((await t.api('DELETE', `/api/members/${sam.id}`, { parentPin: TEST_PIN })).status).toBe(200);
      // As the form sends it: the same people, the same payer, a new note.
      const same = { note: 'Friday', paidBy: sam.id, splitMode: 'equal', split: meal.shares.map((s) => ({ memberId: s.memberId })) };
      const saved = await t.api<SharedExpense>('PATCH', `/api/money/expenses/${meal.id}`, same);
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(saved.body).toMatchObject({ note: 'Friday', paidBy: sam.id, shares: meal.shares });
      // Someone who has left still cannot be added to one they were not part of.
      expect((await t.api('PATCH', `/api/money/expenses/${other.id}`, { paidBy: sam.id })).status).toBe(400);
      expect((await t.api('PATCH', `/api/money/expenses/${other.id}`, { split: [{ memberId: sam.id }] })).status).toBe(400);
    });
  });

  describe('savings goals', () => {
    it('tracks contributions, progress and what is needed each month, and celebrates the day it is reached', async () => {
      const created = await t.api<SavingsGoalDetail>('POST', '/api/money/goals', { name: 'Summer holiday', emoji: '🏖️', target: 2400, targetDate: '2027-06-07', startingAmount: 300, monthlyContribution: 200 });
      expect(created.status).toBe(200);
      const g = created.body;
      expect(g).toMatchObject({ name: 'Summer holiday', target: 2400, saved: 300, percent: 12, remaining: 2100, startDate: TODAY, status: 'ahead', neededPerMonth: 350, reachedAt: null, monthlyContribution: 200 });
      expect(g.contributions).toEqual([expect.objectContaining({ amount: 300, note: 'Already saved', date: TODAY })]);

      // The monthly contribution is a savings cost in the budget and the registry.
      const b = (await t.api<MoneyBudgetMonth>('GET', '/api/money/budget')).body;
      expect(b.categories.find((c) => c.id === 'savings')).toMatchObject({ committed: 200 });
      expect((await t.api<CostItem[]>('GET', '/api/costs')).body).toContainEqual(expect.objectContaining({ id: `goal-${g.id}`, module: 'money', category: 'savings', amount: 200, frequency: 'monthly', endsOn: '2027-06-07', url: `/money/goals/${g.id}` }));

      // Three months on with only one more payment: behind.
      setClock(t, '2027-03-07T12:00:00.000Z');
      let d = (await t.api<SavingsGoalDetail>('POST', `/api/money/goals/${g.id}/contributions`, { amount: 200, note: 'January' })).body;
      expect(d).toMatchObject({ saved: 500, status: 'behind', expectedByNow: 1186.81, neededPerMonth: 633.34 }); // 90 of 182 days; £1,900 over 3 months
      expect(d.contributions[0]).toMatchObject({ amount: 200, memberId: t.admin.id, date: '2027-03-07' });
      expect((await t.api<MoneySummary>('GET', '/api/money/summary')).body.alerts.find((a) => a.kind === 'goal-behind')).toMatchObject({ title: '🏖️ Summer holiday is falling behind', url: `/money/goals/${g.id}` });

      // Money can be taken out, but not more than is there.
      expect((await t.api('POST', `/api/money/goals/${g.id}/contributions`, { amount: -600 })).status).toBe(400);
      d = (await t.api<SavingsGoalDetail>('POST', `/api/money/goals/${g.id}/contributions`, { amount: -100, note: 'Boiler repair' })).body;
      expect(d.saved).toBe(400);
      expect((await t.api('POST', `/api/money/goals/${g.id}/contributions`, { amount: 0 })).status).toBe(400);

      // A windfall reaches it: the day is noted, and it stops being a monthly cost.
      d = (await t.api<SavingsGoalDetail>('POST', `/api/money/goals/${g.id}/contributions`, { amount: 2000 })).body;
      expect(d).toMatchObject({ saved: 2400, percent: 100, remaining: 0, status: 'reached', reachedAt: '2027-03-07', neededPerMonth: null });
      expect((await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'money')).toEqual([]);
      expect((await t.api<MoneySummary>('GET', '/api/money/summary')).body).toMatchObject({ saved: 2400 });

      // Removing the windfall un-reaches it.
      d = (await t.api<SavingsGoalDetail>('DELETE', `/api/money/goals/${g.id}/contributions/${d.contributions[0].id}`)).body;
      expect(d).toMatchObject({ saved: 400, status: 'behind', reachedAt: null });

      // Edit, archive, delete.
      d = (await t.api<SavingsGoalDetail>('PATCH', `/api/money/goals/${g.id}`, { target: 400, monthlyContribution: null })).body;
      expect(d).toMatchObject({ status: 'reached', monthlyContribution: null });
      await t.api('PATCH', `/api/money/goals/${g.id}`, { archived: true });
      expect((await t.api('GET', '/api/money/goals')).body).toEqual([]);
      expect((await t.api('GET', '/api/money/goals?includeArchived=1')).body).toHaveLength(1);
      expect((await t.api('DELETE', `/api/money/goals/${g.id}`)).status).toBe(200);
      expect((await t.api('GET', `/api/money/goals/${g.id}`)).status).toBe(404);
    });

    it('validates a goal', async () => {
      expect((await t.api('POST', '/api/money/goals', { name: 'x', target: 0 })).status).toBe(400);
      expect((await t.api('POST', '/api/money/goals', { target: 50 })).status).toBe(400);
      const res = await t.api('POST', '/api/money/goals', { name: 'x', target: 50, startDate: '2027-01-01', targetDate: '2026-12-31' });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/after the start/);
      // A goal with no date just fills up.
      const open = (await t.api<SavingsGoalDetail>('POST', '/api/money/goals', { name: 'Rainy day', target: 1000 })).body;
      expect(open).toMatchObject({ status: 'no-date', neededPerMonth: null, emoji: '🎯', saved: 0 });
    });
  });

  describe('monthly running costs', () => {
    it('groups everything regular by category and by where it comes from', async () => {
      fakeCosts(t, 'house', [cost({ id: 'mortgage', label: 'Mortgage', amount: 950 }), cost({ id: 'boiler', label: 'New boiler', amount: 2400, frequency: 'one-off', nextDue: '2027-02-01' })]);
      fakeCosts(t, 'vehicles', [
        cost({ id: 'insurance', label: 'Car insurance', category: 'insurance', amount: 480, frequency: 'yearly', nextDue: '2027-03-01' }),
        cost({ id: 'charging', label: 'Charging at home', category: 'transport', amount: 38, estimated: true }),
        cost({ id: 'ended', label: 'Old finance', category: 'transport', amount: 200, endsOn: '2026-10-01' }),
      ]);
      fakeCosts(t, 'pets', [cost({ id: 'food', label: 'Dog food', category: 'pets', amount: 12, frequency: 'weekly' })]);
      await payment({ name: 'Netflix', amount: 10.99, kind: 'subscription' });
      await payment({ name: 'Council tax', amount: 182, category: 'housing' });
      await t.api('POST', '/api/money/goals', { name: 'Holiday', target: 1000, monthlyContribution: 100 });

      let rc = (await t.api<RunningCosts>('GET', '/api/money/running-costs')).body;
      expect(rc.items.map((i) => [i.label, i.monthly])).toEqual([
        ['Mortgage', 950],
        ['Council tax', 182],
        ['Saving for Holiday', 100],
        ['Dog food', 52],
        ['Car insurance', 40],
        ['Charging at home', 38],
        ['Netflix', 10.99],
      ]);
      expect(rc.monthlyTotal).toBe(1372.99);
      // The savings goal only has £1,000 left to save, so a year of it is £1,000, not £1,200.
      expect(rc.yearlyTotal).toBe(16_275.88);
      expect(rc.estimatedMonthly).toBe(38);
      expect(rc.committedMonthly).toBe(1334.99);
      expect(rc.plannedMonthly + rc.allowanceMonthly).toBe(0);
      // Housing, insurance, transport and pets are essential by default; a subscription and savings are not.
      expect(rc.essentialMonthly).toBe(1262);
      expect(rc.niceToHaveMonthly).toBe(110.99);
      expect(rc.byCategory.map((c) => [c.category, c.monthly, c.count])).toEqual([
        ['housing', 1132, 2],
        ['savings', 100, 1],
        ['pets', 52, 1],
        ['insurance', 40, 1],
        ['transport', 38, 1],
        ['subscriptions', 10.99, 1],
      ]);
      expect(rc.bySource.map((s) => [s.label, s.monthly, s.count])).toEqual([
        ['Our home', 950, 1],
        ['Money', 292.99, 3],
        ['Vehicles', 78, 2],
        ['Pets', 52, 1],
      ]);
      expect(rc.oneOffs.map((i) => [i.label, i.amount, i.nextDue])).toEqual([['New boiler', 2400, '2027-02-01']]);
      expect(rc.items.find((i) => i.label === 'Mortgage')).toMatchObject({ url: '/house', kind: 'module', estimated: false, essential: true });
      expect(rc.items.find((i) => i.label === 'Charging at home')).toMatchObject({ estimated: true });

      // The family can say a cost is a nice-to-have, or that it should not be counted at all.
      await t.api('PUT', `/api/money/commitments/prefs?ref=${ref('pets:food')}`, { essential: false });
      await t.api('PUT', `/api/money/commitments/prefs?ref=${ref('vehicles:charging')}`, { ignored: true });
      rc = (await t.api<RunningCosts>('GET', '/api/money/running-costs')).body;
      expect(rc.monthlyTotal).toBe(1334.99);
      expect(rc.essentialMonthly).toBe(1172);
      expect(rc.niceToHaveMonthly).toBe(162.99);
      expect(rc.notCounted).toEqual([{ ref: 'vehicles:charging', label: 'Charging at home', reason: 'ignored', monthly: 38, amount: 38, frequency: 'monthly', url: '/house', countedAs: null }]);
      // …and change their mind.
      await t.api('PUT', `/api/money/commitments/prefs?ref=${ref('vehicles:charging')}`, { ignored: false });
      expect((await t.api<RunningCosts>('GET', '/api/money/running-costs')).body.monthlyTotal).toBe(1372.99);
    });
  });

  describe('the twelve-month forecast', () => {
    it('puts costs in their real months: yearly bills, one-offs, loans that end, and price rises', async () => {
      fakeCosts(t, 'house', [cost({ id: 'mortgage', label: 'Mortgage', amount: 900, nextDue: '2027-01-01' })]);
      fakeCosts(t, 'vehicles', [
        cost({ id: 'insurance', label: 'Car insurance', category: 'insurance', amount: 480, frequency: 'yearly', nextDue: '2027-03-10' }),
        // A loan whose last payment is 15 February.
        cost({ id: 'finance', label: 'Car finance', category: 'transport', amount: 200, nextDue: '2026-12-15', endsOn: '2027-02-15' }),
        // No date known: spread evenly until it ends in June.
        cost({ id: 'charging', label: 'Charging', category: 'transport', amount: 30, endsOn: '2027-06-30', estimated: true }),
      ]);
      fakeCosts(t, 'trips', [cost({ id: 'flights', label: 'Flights to Spain', category: 'holidays', amount: 800, frequency: 'one-off', nextDue: '2027-05-20' })]);
      fakeCosts(t, 'meals', [cost({ id: 'shop', label: 'Weekly shop', category: 'food', amount: 100, frequency: 'weekly', nextDue: '2026-12-11', estimated: true })]);
      await t.api('POST', '/api/money/incomes', { label: 'Salary', amount: 3000, payDay: 28 });
      await t.api('POST', '/api/money/incomes', { label: 'Side work', amount: 1200, frequency: 'yearly' }); // undated: spread
      const tv = await payment({ name: 'TV package', amount: 40, paymentDay: 5, category: 'subscriptions' });
      await t.api('POST', '/api/money/price-changes', { ref: `money:pay-${tv.id}`, effectiveDate: '2027-04-01', newAmount: 46 });
      const fun = (await t.api('POST', '/api/money/categories', { name: 'Fun', monthlyLimit: 150 })).body;

      const f = (await t.api<MoneyForecast>('GET', '/api/money/forecast')).body;
      expect(f.months.map((m) => m.month)).toEqual(['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06', '2027-07', '2027-08', '2027-09', '2027-10', '2027-11']);
      const m = (month: string) => f.months.find((x) => x.month === month)!;
      const cat = (month: string, category: string) => m(month).byCategory.find((c) => c.category === category)?.amount ?? 0;

      // The whole of December counts, including what has already gone out this month.
      expect(cat('2026-12', 'housing')).toBe(900);
      // Fridays: 4 in December (4, 11, 18, 25), 5 in January.
      expect(cat('2026-12', 'food')).toBe(400);
      expect(cat('2027-01', 'food')).toBe(500);
      // The loan stops after its last payment.
      expect(['2026-12', '2027-01', '2027-02', '2027-03'].map((x) => cat(x, 'transport'))).toEqual([230, 230, 230, 30]);
      // Undated charging runs to the end of June.
      expect(cat('2027-06', 'transport')).toBe(30);
      expect(cat('2027-07', 'transport')).toBe(0);
      // The yearly insurance lands in March only, the one-off flights in May only.
      expect(f.months.map((x) => x.byCategory.find((c) => c.category === 'insurance')?.amount ?? 0)).toEqual([0, 0, 0, 480, 0, 0, 0, 0, 0, 0, 0, 0]);
      expect(f.months.map((x) => x.byCategory.find((c) => c.category === 'holidays')?.amount ?? 0)).toEqual([0, 0, 0, 0, 0, 800, 0, 0, 0, 0, 0, 0]);
      // The price rise applies from the first payment on or after its date (5 April).
      expect(f.months.map((x) => x.byCategory.find((c) => c.category === 'subscriptions')?.amount ?? 0)).toEqual([40, 40, 40, 40, 46, 46, 46, 46, 46, 46, 46, 46]);
      expect(f.risesImpact).toBe(48);

      // Income: salary on its pay day each month plus a twelfth of the undated yearly work.
      expect(f.months.every((x) => x.income === 3100)).toBe(true);
      // Everyday spending comes from budget limits not already taken by costs.
      expect(f.months.every((x) => x.everyday === 150)).toBe(true);
      expect(m('2027-03')).toMatchObject({ costs: 900 + 400 + 30 + 480 + 40, net: 3100 - 1850 - 150, expensive: true });
      expect(m('2027-05').expensive).toBe(true);
      expect(m('2027-07').expensive).toBe(false);
      expect(f.months.filter((x) => x.expensive).map((x) => x.month)).toEqual(['2027-03', '2027-05']);
      expect(m('2027-03').notable).toContainEqual({ ref: 'vehicles:insurance', label: 'Car insurance', amount: 480, date: '2027-03-10', reason: 'yearly', costKind: 'committed' });
      expect(m('2027-05').notable[0]).toMatchObject({ label: 'Flights to Spain', reason: 'one-off', amount: 800 });
      expect(m('2027-02').notable).toContainEqual({ ref: 'vehicles:finance', label: 'Car finance', amount: 200, date: '2027-02-15', reason: 'ends', costKind: 'committed' });

      // Totals agree with the months, to the penny.
      const sum = (pick: (x: MoneyForecast['months'][number]) => number) => toPounds(f.months.reduce((total, x) => total + toPence(pick(x)), 0));
      expect(f.totalCosts).toBe(sum((x) => x.costs));
      expect(f.totalIncome).toBe(37_200);
      expect(f.totalEveryday).toBe(1800);
      expect(f.totalNet).toBe(toPounds(toPence(f.totalIncome) - toPence(f.totalCosts) - toPence(f.totalEveryday)));
      expect(toPounds(f.byCategory.reduce((total, c) => total + toPence(c.total), 0))).toBe(f.totalCosts);
      expect(f.byCategory[0]).toMatchObject({ category: 'housing', total: 10_800, name: 'Housing' });
      expect(f.byCategory.find((c) => c.category === 'food')?.total).toBe(5200); // 52 Fridays between 1 Dec 2026 and 30 Nov 2027
      expect(fun.id).toBeTruthy();

      expect((await t.api<MoneyForecast>('GET', '/api/money/forecast?months=3')).body.months).toHaveLength(3);
      expect((await t.api('GET', '/api/money/forecast?months=0')).status).toBe(400);
      expect((await t.api('GET', '/api/money/forecast?months=abc')).status).toBe(400);
    });
  });

  describe('the summary', () => {
    it('starts empty and says so', async () => {
      const s = (await t.api<MoneySummary>('GET', '/api/money/summary')).body;
      expect(s).toEqual({
        month: '2026-12',
        income: 0,
        used: 0,
        committed: 0,
        estimated: 0,
        planned: 0,
        allowance: 0,
        spent: 0,
        left: 0,
        saved: 0,
        next7: { total: 0, count: 0 },
        next30: { total: 0, count: 0 },
        nextPayments: [],
        alerts: [],
        setUp: false,
      });
    });

    it('shows this month at a glance, what is about to go out, and what needs attention', async () => {
      fakeCosts(t, 'house', [cost({ id: 'mortgage', label: 'Mortgage', amount: 950, nextDue: '2027-01-01' })]);
      fakeCosts(t, 'meals', [cost({ id: 'shop', label: 'Weekly shop', category: 'food', amount: 100, frequency: 'weekly', estimated: true })]);
      await t.api('POST', '/api/money/incomes', { label: 'Salary', amount: 2800, payDay: 28 });
      const sky = await payment({ name: 'Sky', amount: 45, paymentDay: 10, category: 'utilities', contractEnd: '2027-01-20', noticeDays: 30 });
      await payment({ name: 'Gym', amount: 35, paymentDay: 12, contractEnd: '2027-01-15' });
      await payment({ name: 'Audiobooks', amount: 7.99, kind: 'subscription', nextDate: '2026-12-15', trialEnds: '2026-12-15' });
      await payment({ name: 'Old magazine', amount: 5, kind: 'subscription', lastReviewed: '2025-06-01' });
      await t.api('POST', '/api/money/price-changes', { ref: `money:pay-${sky.id}`, effectiveDate: '2026-12-20', newAmount: 49 });
      const fun = (await t.api('POST', '/api/money/categories', { name: 'Fun', monthlyLimit: 50 })).body;
      await t.api('POST', '/api/money/spends', { amount: 64, category: fun.id });
      await t.api('PATCH', '/api/money/categories/food', { monthlyLimit: 460 });
      await t.api('POST', '/api/money/goals', { name: 'Car fund', target: 500, startDate: '2026-06-01', targetDate: '2027-06-01' });
      // The £433.33 estimate alone is not spending: nothing is "nearly used up" until money really goes out.
      expect((await t.api<MoneySummary>('GET', '/api/money/summary')).body.alerts.some((a) => a.kind === 'nearly-over-budget')).toBe(false);
      await t.api('POST', '/api/money/spends', { amount: 420, category: 'food' });

      const s = (await t.api<MoneySummary>('GET', '/api/money/summary')).body;
      // Committed: 950 + 45 + 35 + 5 firm — the free trial is still running today, so it is not current spending (it is
      // in the upcoming payments and the forecast from the day it is paid for); the £433.33 food estimate apart;
      // used: both, plus the £64 logged in Fun.
      expect(s).toMatchObject({ month: '2026-12', income: 2800, used: 1532.33, committed: 1035, estimated: 433.33, planned: 0, allowance: 0, spent: 484, left: 1267.67, saved: 0, setUp: true });
      expect(s.next7).toEqual({ total: 80, count: 2 }); // Sky on the 10th, gym on the 12th
      expect(s.next30.count).toBe(4);
      expect(s.next30.total).toBe(1037.99);
      expect(s.nextPayments.map((p) => [p.date, p.label, p.amount])).toEqual([
        ['2026-12-10', 'Sky', 45],
        ['2026-12-12', 'Gym', 35],
        ['2026-12-15', 'Audiobooks', 7.99],
        ['2027-01-01', 'Mortgage', 950],
      ]);

      const kinds = s.alerts.map((a) => [a.kind, a.severity]);
      expect(kinds).toEqual([
        ['trial-ending', 'warning'],
        ['price-rise', 'warning'], // the 20th
        ['notice-deadline', 'warning'], // the 21st
        ['over-budget', 'warning'],
        ['contract-ending', 'info'],
        ['goal-behind', 'info'],
        ['nearly-over-budget', 'info'],
        ['review-due', 'info'],
      ]);
      const alert = (kind: string) => s.alerts.find((a) => a.kind === kind)!;
      expect(alert('price-rise')).toMatchObject({ title: 'Sky goes up on 20 December', detail: '£45 → £49 a month · about £48 more a year', date: '2026-12-20' });
      expect(alert('notice-deadline')).toMatchObject({ title: 'Last day to give notice on Sky: 21 December', date: '2026-12-21' });
      expect(alert('contract-ending')).toMatchObject({ title: 'Gym contract ends on 15 January 2027' });
      expect(alert('over-budget')).toMatchObject({ title: 'Fun is over budget', detail: '£64 used of £50 this month — £14 over.' });
      expect(alert('nearly-over-budget')).toMatchObject({ title: 'Food and groceries is nearly used up', detail: '£40 left of £460 with 25 days of the month to go.' });
      expect(alert('trial-ending')).toMatchObject({ title: 'Free trial of Audiobooks ends in 8 days' });
      expect(alert('review-due')).toMatchObject({ title: 'Is Old magazine still worth it?' });
      expect(alert('goal-behind').title).toMatch(/Car fund is falling behind/);
      for (const a of s.alerts) expect(a.url).toMatch(/^\/money\//);
    });

    it('warns when more goes out than comes in', async () => {
      await t.api('POST', '/api/money/incomes', { label: 'Salary', amount: 1000 });
      await payment({ name: 'Rent', amount: 1200, category: 'housing' });
      const s = (await t.api<MoneySummary>('GET', '/api/money/summary')).body;
      expect(s.left).toBe(-200);
      expect(s.alerts.find((a) => a.kind === 'overspent')).toMatchObject({ severity: 'warning', detail: 'Costs and spending come to £1,200 against £1,000 coming in.' });
    });
  });

  describe('a record of who changed what', () => {
    const log = async () => (await t.api<ActivityPage>('GET', '/api/activity?module=money')).body.entries.map((e) => e.summary);

    it('notes a price change recorded and removed', async () => {
      const p = await payment({ name: 'Sky', amount: 45 });
      const change = await t.api<MoneyPriceChange>('POST', '/api/money/price-changes', { ref: `money:pay-${p.id}`, effectiveDate: TODAY, newAmount: 49 });
      expect(change.body.priceUpdated).toBe(true);
      expect(await log()).toContain('Alex recorded a price change for Sky: £49 from 07/12/2026');
      expect((await t.api('DELETE', `/api/money/price-changes/${change.body.id}`)).status).toBe(200);
      expect(await log()).toContain('Alex removed a price change for Sky: £49 from 07/12/2026');
    });

    it('notes a savings entry removed, and Recently deleted puts it back', async () => {
      const goal = (await t.api<SavingsGoalDetail>('POST', '/api/money/goals', { name: 'Holiday', target: 900 })).body;
      const saved = (await t.api<SavingsGoalDetail>('POST', `/api/money/goals/${goal.id}/contributions`, { amount: 40, note: 'Tin' })).body;
      expect((await t.api('DELETE', `/api/money/goals/${goal.id}/contributions/${saved.contributions[0].id}`)).status).toBe(200);
      expect(await log()).toContain('Alex removed a savings entry: £40 put towards Holiday');
      const item = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((i) => i.title === 'Savings entry: £40 put towards Holiday')!;

      // With the goal itself in Recently deleted, that goes back first.
      await t.api('DELETE', `/api/money/goals/${goal.id}`);
      const early = await t.api<{ message: string }>('POST', `/api/trash/${item.id}/restore`);
      expect([early.status, early.body.message]).toEqual([409, 'Put the savings goal back first']);
      const gone = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((i) => i.title === 'Savings goal: Holiday')!;
      await t.api('POST', `/api/trash/${gone.id}/restore`);
      expect((await t.api('POST', `/api/trash/${item.id}/restore`)).status).toBe(200);
      const back = (await t.api<SavingsGoalDetail>('GET', `/api/money/goals/${goal.id}`)).body;
      expect(back).toMatchObject({ saved: 40, contributions: [expect.objectContaining({ amount: 40, note: 'Tin' })] });
    });

    it('says when a back-dated change is history only', async () => {
      const p = await payment({ name: 'Water', amount: 38 });
      await t.api('PATCH', `/api/money/payments/${p.id}`, { amount: 35 });
      const earlier = await t.api<MoneyPriceChange>('POST', '/api/money/price-changes', { ref: `money:pay-${p.id}`, effectiveDate: '2026-12-01', increaseAmount: 3 });
      expect(earlier.body.priceUpdated).toBe(false);
      expect((await t.api<RegularPayment>('GET', `/api/money/payments/${p.id}`)).body.amount).toBe(35);
    });
  });

  describe('the next seven days', () => {
    it('counts today and the six days after it, so a weekly payment is in it once', async () => {
      await payment({ name: 'Cleaner', amount: 50, frequency: 'weekly', nextDate: TODAY });
      const s = (await t.api<MoneySummary>('GET', '/api/money/summary')).body;
      expect(s.next7).toEqual({ total: 50, count: 1 });
    });
  });

  describe('a monthly renewal marked renewed', () => {
    it('keeps a rise recorded for a later month, and drops one for the month just renewed', async () => {
      const r = await renewal({ kind: 'mobile', title: 'Netflix', renewalDate: TODAY, price: 10.99, pricePeriod: 'month', repeatMonths: 1 });
      const rr = `renewals:${r.id}`;
      await t.api('POST', '/api/money/price-changes', { ref: rr, effectiveDate: '2027-04-01', newAmount: 12.99 });
      await t.api('POST', `/api/renewals/${r.id}/renewed`, {});
      const rises = async () => (await t.api<MoneyCommitmentDetail>('GET', `/api/money/commitments/detail?ref=${ref(rr)}`)).body.rises.map((x) => [x.effectiveDate, x.newAmount]);
      expect(await rises()).toEqual([['2027-04-01', 12.99]]);
      // One dated the day the term being renewed starts is settled by the price given.
      await t.api('POST', '/api/money/price-changes', { ref: rr, effectiveDate: '2027-01-07', newAmount: 11.5 });
      await t.api('POST', `/api/renewals/${r.id}/renewed`, { price: 11.25 });
      expect(await rises()).toEqual([['2027-04-01', 12.99]]);
    });
  });

  describe('payments that have ended or not started', () => {
    const view = async <T>(url: string) => (await t.api<T>('GET', url)).body;

    it('leaves them out of what is paid now, on every page that adds it up', async () => {
      await payment({ name: 'Music', amount: 10, kind: 'subscription' });
      const ended = await payment({ name: 'Films', amount: 8.99, kind: 'subscription', paymentDay: 30, endsOn: '2026-11-30' });
      const later = await payment({ name: 'Car finance', amount: 300, kind: 'subscription', nextDate: '2027-03-15' });
      expect(later.startsOn).toBe('2027-03-15');

      const subs = await view<MoneySubscriptionsView>('/api/money/subscriptions');
      expect(subs.items.map((i) => i.label).sort()).toEqual(['Car finance', 'Music']);
      expect(subs).toMatchObject({ monthlyTotal: 10, yearlyTotal: 120, notStarted: { count: 1, monthlyAfter: 300 } });
      const running = await view<RunningCosts>('/api/money/running-costs');
      expect(running.items.map((i) => i.label)).toEqual(['Music']);
      expect(running.monthlyTotal).toBe(10);
      expect(running.notStarted?.map((i) => i.label)).toEqual(['Car finance']);
      const contracts = await view<MoneyContractsView>('/api/money/contracts');
      expect(contracts.items.map((i) => i.ref)).toEqual(expect.arrayContaining([`money:pay-${ended.id}`, `money:pay-${later.id}`]));
      expect(contracts).toMatchObject({ yearlyNow: 120, yearlyAfter: 120 });
    });

    it('asks “still worth it?” of neither', async () => {
      await payment({ name: 'Films', amount: 8.99, kind: 'subscription', paymentDay: 30, endsOn: '2027-06-30' });
      await payment({ name: 'Backup plan', amount: 60, kind: 'subscription', frequency: 'yearly', nextDate: '2029-01-10' });
      // More than a year on: the first has ended and the second has not been taken yet.
      setClock(t, '2028-02-01T12:00:00.000Z');
      expect((await view<MoneySubscriptionsView>('/api/money/subscriptions')).reviewDue).toBe(0);
      expect((await view<MoneySummary>('/api/money/summary')).alerts.filter((a) => a.kind === 'review-due')).toEqual([]);
      expect((await view<AgendaItem[]>('/api/agenda?from=2027-12-01&to=2028-02-29')).filter((a) => a.title.startsWith('Still worth it?'))).toEqual([]);
    });

    it('shows the next date of one whose first is more than a year away', async () => {
      const vpn = await payment({ name: 'VPN', amount: 90, frequency: 'yearly', nextDate: '2028-12-01' });
      expect(vpn.nextDate).toBe('2028-12-01');
      expect((await view<MoneyCommitment[]>('/api/money/commitments'))[0]?.nextDue).toBe('2028-12-01');
    });

    it('keeps the month it starts in when only the day of the month changes', async () => {
      const gym = await payment({ name: 'Gym', amount: 25, nextDate: '2027-03-15' });
      const moved = (await t.api<RegularPayment>('PATCH', `/api/money/payments/${gym.id}`, { paymentDay: 20 })).body;
      expect(moved).toMatchObject({ paymentDay: 20, startsOn: '2027-03-20', nextDate: '2027-03-20' });
      expect((await view<MoneyBudgetMonth>('/api/money/budget')).totals.committed).toBe(0);
      const earlier = (await t.api<RegularPayment>('PATCH', `/api/money/payments/${gym.id}`, { paymentDay: 1 })).body;
      expect(earlier).toMatchObject({ startsOn: '2027-03-01', nextDate: '2027-03-01' });
      // Clearing the first date (sent as "no next date") still makes it an ordinary monthly payment.
      const now = (await t.api<RegularPayment>('PATCH', `/api/money/payments/${gym.id}`, { paymentDay: 20, nextDate: null })).body;
      expect(now).toMatchObject({ startsOn: null, nextDate: '2026-12-20' });
    });

    it('pay from a job that has not started is not counted before its first pay day', async () => {
      const pay = (await t.api<MoneyIncome>('POST', '/api/money/incomes', { label: 'New job', amount: 1000, frequency: 'four-weekly', nextDate: '2027-02-05' })).body;
      expect(pay).toMatchObject({ nextDate: '2027-02-05', startsOn: '2027-02-05' });
      expect((await view<MoneyBudgetMonth>('/api/money/budget')).totals.income).toBe(0);
      expect((await view<MoneyUpcomingPayments>('/api/money/upcoming?days=90')).payDays.map((p) => p.date)).toEqual(['2027-02-05', '2027-03-05']);
      const forecast = await view<MoneyForecast>('/api/money/forecast?months=4');
      expect(forecast.months.map((m) => m.income)).toEqual([0, 0, 1000, 1000]);
      expect((await view<MoneySummary>('/api/money/summary')).setUp).toBe(true);
      // Saving it again as the form does changes nothing; monthly pay keeps its start month on a new pay day.
      const same = (await t.api<MoneyIncome>('PATCH', `/api/money/incomes/${pay.id}`, { label: 'Job', nextDate: '2027-02-05', payDay: null })).body;
      expect(same.startsOn).toBe('2027-02-05');
      const monthly = (await t.api<MoneyIncome>('POST', '/api/money/incomes', { label: 'Pension', amount: 500, nextDate: '2027-04-10' })).body;
      const moved = (await t.api<MoneyIncome>('PATCH', `/api/money/incomes/${monthly.id}`, { payDay: 25, nextDate: null })).body;
      expect(moved).toMatchObject({ startsOn: '2027-04-25', nextDate: '2027-04-25' });
    });

    const budgetNow = async () => (await view<MoneyBudgetMonth>('/api/money/budget')).totals;
    const runningNow = () => view<RunningCosts>('/api/money/running-costs');

    it('counts a yearly bill added the day it was paid', async () => {
      const tv = await payment({ name: 'TV licence', amount: 180, kind: 'subscription', frequency: 'yearly', nextDate: '2027-12-07' });
      // The next date stays the one given; today's is not asked for again.
      expect(tv).toMatchObject({ startsOn: null, nextDate: '2027-12-07' });
      expect((await view<MoneyUpcomingPayments>('/api/money/upcoming?days=30')).items).toEqual([]);
      expect(await runningNow()).toMatchObject({ monthlyTotal: 15, yearlyTotal: 180, notStarted: [] });
      expect(await view<MoneySubscriptionsView>('/api/money/subscriptions')).toMatchObject({ yearlyTotal: 180, notStarted: { count: 0 } });
      expect(await view<MoneyContractsView>('/api/money/contracts')).toMatchObject({ yearlyNow: 180 });
      expect((await budgetNow()).committed).toBe(15);
    });

    it('counts one paid early and moved on, without asking for the date it has been paid for', async () => {
      const tv = await payment({ name: 'TV licence', amount: 180, frequency: 'yearly', nextDate: '2026-12-20' });
      const moved = (await t.api<RegularPayment>('PATCH', `/api/money/payments/${tv.id}`, { nextDate: '2027-12-20' })).body;
      expect(moved).toMatchObject({ startsOn: null, nextDate: '2027-12-20' });
      expect(await runningNow()).toMatchObject({ yearlyTotal: 180, notStarted: [] });
      expect((await budgetNow()).committed).toBe(15);
      expect((await view<MoneyUpcomingPayments>('/api/money/upcoming?days=60')).items).toEqual([]);
    });

    it('counts pay added on pay day, and pay moved on by one period', async () => {
      const added = (await t.api<MoneyIncome>('POST', '/api/money/incomes', { label: 'Job', amount: 1200, frequency: 'four-weekly', nextDate: '2027-01-04' })).body;
      expect(added.startsOn).toBeNull();
      expect((await budgetNow()).income).toBe(1300);
      // Entered on the day, then moved to the next one: today's pay day still shows as today.
      const other = (await t.api<MoneyIncome>('POST', '/api/money/incomes', { label: 'Shifts', amount: 120, frequency: 'four-weekly', nextDate: TODAY })).body;
      const movedOn = (await t.api<MoneyIncome>('PATCH', `/api/money/incomes/${other.id}`, { nextDate: '2027-01-04' })).body;
      expect(movedOn).toMatchObject({ startsOn: null, nextDate: TODAY });
      expect((await budgetNow()).income).toBe(1430);
      // Paid two days early and moved on: still money coming in, with nothing more expected on the old day.
      const early = (await t.api<MoneyIncome>('POST', '/api/money/incomes', { label: 'Tips', amount: 120, frequency: 'four-weekly', nextDate: '2026-12-09' })).body;
      const later = (await t.api<MoneyIncome>('PATCH', `/api/money/incomes/${early.id}`, { nextDate: '2027-01-06' })).body;
      expect(later).toMatchObject({ startsOn: null, nextDate: '2027-01-06' });
      expect((await budgetNow()).income).toBe(1560);
      expect((await view<MoneyUpcomingPayments>('/api/money/upcoming?days=20')).payDays.map((p) => p.label)).toEqual(['Job', 'Shifts']);
    });

    it('keeps one that has not started as not started, however it is edited before it does', async () => {
      const car = await payment({ name: 'Car finance', amount: 300, nextDate: '2027-03-15' });
      // Under five weeks before the new first date: the day of the month moves, and it is still to start.
      setClock(t, '2027-02-05T12:00:00.000Z');
      const moved = (await t.api<RegularPayment>('PATCH', `/api/money/payments/${car.id}`, { paymentDay: 12 })).body;
      expect(moved).toMatchObject({ startsOn: '2027-03-12', nextDate: '2027-03-12' });
      setClock(t, '2027-02-25T12:00:00.000Z');
      const noted = (await t.api<RegularPayment>('PATCH', `/api/money/payments/${car.id}`, { notes: 'Ask about the deposit', amount: 310 })).body;
      expect(noted.startsOn).toBe('2027-03-12');
      expect(await runningNow()).toMatchObject({ monthlyTotal: 0, notStarted: [{ label: 'Car finance' }] });
    });

    it('counts a payment stored as not started the day it was paid, and one deleted and put back', async () => {
      const tv = await payment({ name: 'TV licence', amount: 180, frequency: 'yearly', nextDate: '2027-12-07' });
      // A row with the next date as its first, and no note of the day it was given.
      t.app.db.prepare('UPDATE money_payments SET starts_on = anchor_date, start_noted = NULL WHERE id = ?').run(tv.id);
      expect(await runningNow()).toMatchObject({ yearlyTotal: 180, notStarted: [] });
      expect((await budgetNow()).committed).toBe(15);
      expect((await t.api('DELETE', `/api/money/payments/${tv.id}`)).status).toBe(200);
      const [item] = (await t.api<DeletedItem[]>('GET', '/api/trash')).body;
      expect((await t.api('POST', `/api/trash/${item!.id}/restore`)).status).toBe(200);
      expect(await runningNow()).toMatchObject({ yearlyTotal: 180, notStarted: [] });
    });

    it('a one-off uses up its category’s limit in its own month only', async () => {
      await t.api('PATCH', '/api/money/categories/housing', { monthlyLimit: 250 });
      await payment({ name: 'Repair', amount: 200, frequency: 'one-off', nextDate: '2026-12-20', category: 'housing' });
      await payment({ name: 'Gutter', amount: 100, frequency: 'one-off', nextDate: '2027-02-02', category: 'housing' });
      const f = await view<MoneyForecast>('/api/money/forecast?months=4');
      expect(f.months.map((m) => m.everyday)).toEqual([50, 250, 150, 250]);
      expect(f.totalEveryday).toBe(700);
      expect(f.totalNet).toBe(-1000);
    });

    it('a spend restored after its category was removed goes under “Everything else”', async () => {
      const fun = (await t.api<MoneyCategory>('POST', '/api/money/categories', { name: 'Days out' })).body;
      const spend = (await t.api<MoneySpend>('POST', '/api/money/spends', { amount: 12, category: fun.id })).body;
      await t.api('DELETE', `/api/money/spends/${spend.id}`);
      expect((await t.api('DELETE', `/api/money/categories/${fun.id}`)).body).toMatchObject({ archived: false });
      const item = (await view<DeletedItem[]>('/api/trash')).find((i) => i.module === 'money')!;
      expect((await t.api('POST', `/api/trash/${item.id}/restore`)).status).toBe(200);
      expect((await view<MoneySpend[]>('/api/money/spends'))[0]).toMatchObject({ id: spend.id, category: 'other' });
      expect((await view<MoneyBudgetMonth>('/api/money/budget')).totals.spent).toBe(12);
    });
  });
});

/* ─────────────────── With the real areas (Vehicles, Our home, Meals…) ─────────────────── */

describe('money with the other areas', () => {
  let t: TestApp;
  /** Every area reads the real clock, so Money does too here: dates are worked out from today. */
  let today: string;
  beforeEach(async () => {
    t = await createTestApp();
    setClock(t, new Date().toISOString());
    today = moneyState(t.app).today();
  });
  afterEach(async () => {
    await t.close();
  });

  const ok = async <T = any>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown): Promise<T> => {
    const res = await t.api<T>(method, url, body);
    expect(res.status, `${method} ${url}: ${JSON.stringify(res.body)}`).toBe(200);
    return res.body;
  };
  const detailOf = (r: string) => ok<MoneyCommitmentDetail>('GET', `/api/money/commitments/detail?ref=${ref(r)}`);
  const running = () => ok<RunningCosts>('GET', '/api/money/running-costs');
  const forecast = () => ok<MoneyForecast>('GET', '/api/money/forecast');
  const budget = () => ok<MoneyBudgetMonth>('GET', '/api/money/budget');
  const summary = () => ok<MoneySummary>('GET', '/api/money/summary');
  const category = (b: MoneyBudgetMonth, id: string) => b.categories.find((c) => c.id === id);
  const inRunning = (rc: RunningCosts, subject: string) => rc.items.filter((i) => i.subject === subject);

  async function carInsuranceTwice(price = 600) {
    const due = addMonths(today, 3);
    const v = await ok<{ id: string }>('POST', '/api/vehicles', { nickname: 'Polo', fuel: 'petrol' });
    const d = await ok<{ id: string }>('POST', `/api/vehicles/${v.id}/dates`, { kind: 'insurance', dueDate: due, cost: 600, costPeriod: 'year', provider: 'Admiral' });
    const r = await ok<RenewalView>('POST', '/api/renewals', { kind: 'car-insurance', title: 'Car insurance', provider: 'Admiral', renewalDate: due, price });
    return { due, vehicleRef: `vehicles:date:${d.id}`, renewalRef: `renewals:${r.id}`, renewal: r };
  }

  it('counts car insurance kept in Vehicles and in Renewals once, everywhere, and lets the family say they differ', async () => {
    const { due, vehicleRef, renewalRef } = await carInsuranceTwice();

    let rc = await running();
    expect(inRunning(rc, 'car-insurance').map((i) => [i.ref, i.yearly])).toEqual([[renewalRef, 600]]);
    expect(rc.notCounted.find((n) => n.ref === vehicleRef)).toMatchObject({ reason: 'duplicate', countedAs: { ref: renewalRef, sourceLabel: 'Renewals' } });
    expect(rc.byCategory.find((c) => c.category === 'insurance')?.monthly).toBe(50);
    expect((await forecast()).byCategory.find((c) => c.category === 'insurance')?.total).toBe(600);
    expect(category(await budget(), 'insurance')?.committed).toBe(50);
    const upcoming = await ok<MoneyUpcomingPayments>('GET', '/api/money/upcoming?days=120');
    expect(upcoming.items.filter((i) => i.category === 'insurance').map((i) => [i.ref, i.date, i.amount])).toEqual([[renewalRef, due, 600]]);
    expect((await summary()).alerts.filter((a) => a.kind === 'lookalike')).toEqual([]);

    // The one left out says where it is counted, and the one counted says where else it is.
    const vehicle = await detailOf(vehicleRef);
    expect(vehicle).toMatchObject({ leftOut: 'duplicate', duplicateOf: { ref: renewalRef, sourceLabel: 'Renewals' }, separate: false, subject: 'car-insurance' });
    expect((await detailOf(renewalRef)).alsoIn).toEqual([expect.objectContaining({ ref: vehicleRef, sourceLabel: 'Vehicles' })]);

    // "These are two different bills": both count.
    await ok('PUT', `/api/money/commitments/prefs?ref=${ref(vehicleRef)}`, { separate: true });
    rc = await running();
    expect(inRunning(rc, 'car-insurance').map((i) => i.ref).sort()).toEqual([renewalRef, vehicleRef].sort());
    expect((await detailOf(vehicleRef))).toMatchObject({ leftOut: null, duplicateOf: null, separate: true });
    expect((await forecast()).byCategory.find((c) => c.category === 'insurance')?.total).toBe(1200);
    // …and back again.
    await ok('PUT', `/api/money/commitments/prefs?ref=${ref(vehicleRef)}`, { separate: false });
    expect(inRunning(await running(), 'car-insurance')).toHaveLength(1);
  });

  it('prefers the copy a Money payment is linked to, and never counts the bill twice through a payment', async () => {
    const { vehicleRef, renewalRef } = await carInsuranceTwice();
    const p = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Admiral DD', amount: 50, paymentDay: 3, category: 'insurance', linked: { module: 'vehicles', id: vehicleRef.slice('vehicles:'.length) } });
    const rc = await running();
    // The payment is what is counted; the vehicles copy it stands in for, and the renewal copy of the same bill, are not.
    expect(rc.byCategory.find((c) => c.category === 'insurance')?.monthly).toBe(50);
    expect(rc.notCounted.find((n) => n.ref === vehicleRef)?.reason).toBe('linked');
    expect(rc.notCounted.find((n) => n.ref === renewalRef)).toMatchObject({ reason: 'duplicate', countedAs: { ref: vehicleRef } });
    // The household registry has the bill once: from the area that owns it, never also as Money's payment.
    const costs = await ok<CostItem[]>('GET', '/api/costs');
    expect(costs.filter((c) => c.module === 'money')).toEqual([]);
    expect(costs.filter((c) => c.subject === 'car-insurance').map((c) => c.module).sort()).toEqual(['renewals', 'vehicles']);
    // Once the payment has ended it stands in for nothing: the bill counts again, and the registry lists the payment as itself.
    await ok('PATCH', `/api/money/payments/${p.id}`, { endsOn: addDays(today, -1), nextDate: addDays(today, -10) });
    const after = await running();
    expect(after.notCounted.some((n) => n.reason === 'linked')).toBe(false);
    expect(after.byCategory.find((c) => c.category === 'insurance')?.monthly).toBe(50);
    expect(inRunning(after, 'car-insurance').map((i) => i.ref)).toEqual([renewalRef]);
    expect((await ok<CostItem[]>('GET', '/api/costs')).filter((c) => c.module === 'money').map((c) => c.label)).toEqual(['Admiral DD']);
  });

  it('dates a new car’s first MOT when it is really due, not a year early', async () => {
    const v = await ok<{ id: string }>('POST', '/api/vehicles', { nickname: 'The Niro', fuel: 'electric' });
    await ok('POST', `/api/vehicles/${v.id}/dates`, { kind: 'mot', title: 'First MOT', dueDate: addMonths(today, 14), cost: 54.85, costPeriod: 'year' });
    const f = await forecast();
    expect(f.byCategory.find((c) => c.category === 'transport')?.total ?? 0).toBe(0);
    const item = (await running()).items.find((i) => i.label.includes('Niro'));
    expect(item?.label).toBe('The Niro first MOT');
  });

  it('does not call two insurances "the same bill" just because both are insurance', async () => {
    await ok('POST', '/api/renewals', { kind: 'home-insurance', title: 'Home insurance — buildings and contents', provider: 'Wendleshire Mutual', renewalDate: addMonths(today, 4), price: 25.5, pricePeriod: 'month' });
    await ok('POST', '/api/money/payments', { name: 'Life insurance', kind: 'direct-debit', category: 'insurance', amount: 24.5, frequency: 'monthly', paymentDay: 8 });
    expect((await summary()).alerts.find((a) => a.kind === 'lookalike')).toBeUndefined();
    // The same supplier still is: a payment to Wendleshire Mutual at nearly the same figure.
    await ok('POST', '/api/money/payments', { name: 'Wendleshire Mutual DD', kind: 'direct-debit', category: 'insurance', amount: 26, frequency: 'monthly', paymentDay: 3 });
    expect((await summary()).alerts.find((a) => a.kind === 'lookalike')?.sameCost?.reason).toMatch(/^same supplier/);
  });

  it('counts broadband kept in Our home and in Renewals once, and asks when the prices are far apart', async () => {
    const u = await ok<{ id: string }>('POST', '/api/house/utilities', { kind: 'broadband', supplier: 'BT', cost: 35, costPeriod: 'month', paymentDay: 5 });
    const r = await ok<RenewalView>('POST', '/api/renewals', { kind: 'broadband', title: 'Broadband', provider: 'BT', renewalDate: addMonths(today, 6), price: 35, pricePeriod: 'month' });
    const houseRef = `house:utility:${u.id}`;
    const renewalRef = `renewals:${r.id}`;
    let rc = await running();
    expect(rc.byCategory.find((c) => c.category === 'utilities')?.monthly).toBe(35); // not £70
    expect((await forecast()).byCategory.find((c) => c.category === 'utilities')?.total).toBe(420); // not £840
    expect(category(await budget(), 'utilities')?.committed).toBe(35);

    // A quite different price: maybe not the same bill — both count, and the summary asks.
    await ok('PATCH', `/api/renewals/${r.id}`, { price: 20 });
    rc = await running();
    expect(rc.byCategory.find((c) => c.category === 'utilities')?.monthly).toBe(55);
    let alert = (await summary()).alerts.find((a) => a.kind === 'lookalike');
    // Our home's copy knows the payment day, so it is the one proposed to keep.
    expect(alert).toMatchObject({ title: 'These might be the same bill', severity: 'warning', sameCost: { ref: renewalRef, sameAs: houseRef, reason: 'same supplier, £20.00 vs £35.00 a month' } });
    // One tap: stop counting one of them.
    await ok('PUT', `/api/money/commitments/prefs?ref=${ref(alert!.sameCost!.ref)}`, { sameAs: alert!.sameCost!.sameAs });
    expect((await running()).byCategory.find((c) => c.category === 'utilities')?.monthly).toBe(35);
    expect((await summary()).alerts.find((a) => a.kind === 'lookalike')).toBeUndefined();
    expect(await detailOf(renewalRef)).toMatchObject({ leftOut: 'duplicate', duplicateOf: { ref: houseRef } });

    // The other way out: "these are two different bills".
    await ok('PUT', `/api/money/commitments/prefs?ref=${ref(renewalRef)}`, { separate: true });
    expect((await running()).byCategory.find((c) => c.category === 'utilities')?.monthly).toBe(55);
    alert = (await summary()).alerts.find((a) => a.kind === 'lookalike');
    expect(alert).toBeUndefined();
  });

  it('asks about a payment and another area\'s cost with no bill named, at nearly the same figure', async () => {
    const u = await ok<{ id: string }>('POST', '/api/house/utilities', { kind: 'water', supplier: 'Wessex', cost: 40, costPeriod: 'month' });
    const p = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Water direct debit', amount: 41, paymentDay: 3, category: 'utilities' });
    const alert = (await summary()).alerts.find((a) => a.kind === 'lookalike');
    // Money's own payment is what really leaves the account, so the one offered to stop counting is the other.
    expect(alert?.sameCost).toMatchObject({ ref: `house:utility:${u.id}`, sameAs: `money:pay-${p.id}` });
    // Further apart than 5%: not worth asking.
    await ok('PATCH', `/api/money/payments/${p.id}`, { amount: 45 });
    expect((await summary()).alerts.find((a) => a.kind === 'lookalike')).toBeUndefined();
  });

  it('shows a cost that is part of another as a breakdown line, out of every total', async () => {
    await ok('PUT', '/api/energy/tariff', { supplier: 'Octopus', tariffName: 'Flexible', type: 'variable', electricityUnitRate: 25, electricityStandingCharge: 50, annualElectricityKwh: 3000 });
    const energy = await detailOf('renewals:energy-tariff');
    fakeCosts(t, 'vehicles', [cost({ id: 'charging', label: 'Polo home charging', category: 'transport', amount: 53, estimated: true, kind: 'estimated', partOf: 'renewals:energy-tariff' })]);
    const rc = await running();
    expect(rc.items.map((i) => i.ref)).not.toContain('vehicles:charging');
    expect(rc.monthlyTotal).toBe(energy.monthly);
    expect(rc.notCounted).toEqual([expect.objectContaining({ ref: 'vehicles:charging', reason: 'part', countedAs: expect.objectContaining({ ref: 'renewals:energy-tariff' }) })]);
    expect((await detailOf('renewals:energy-tariff')).parts).toEqual([expect.objectContaining({ ref: 'vehicles:charging', label: 'Polo home charging', monthly: 53 })]);
    expect(await detailOf('vehicles:charging')).toMatchObject({ leftOut: 'part', partOf: { ref: 'renewals:energy-tariff' } });
    expect(category(await budget(), 'transport')).toBeUndefined();
    expect((await forecast()).byCategory.map((c) => c.category)).toEqual(['utilities']);
    // Once the family types in what they pay for energy, the tariff estimate is not reported, so there is
    // nothing it is part of: it counts by itself.
    const bill = await ok<RenewalView>('POST', '/api/renewals', { kind: 'energy', title: 'Energy', renewalDate: addMonths(today, 6), price: 150, pricePeriod: 'month' });
    expect((await running()).items.map((i) => i.ref).sort()).toEqual([`renewals:${bill.id}`, 'vehicles:charging'].sort());
  });

  it('counts real food spending instead of the Meals weekly budget, never on top of it', async () => {
    await ok('PUT', '/api/meals/settings', { weeklyBudget: 120 });
    await ok('PATCH', '/api/money/categories/food', { monthlyLimit: 600 });
    let food = category(await budget(), 'food')!;
    // £120 a week is £520 a month: a spending limit, not a bill.
    expect(food).toMatchObject({ committed: 0, allowance: 520, estimated: 0, expected: 520, spent: 0, used: 520, left: 80, over: false });
    expect(food.items[0]).toMatchObject({ costKind: 'allowance' });
    await ok('POST', '/api/money/spends', { amount: 115, category: 'food', note: 'Tesco' });
    await ok('POST', '/api/money/spends', { amount: 118, category: 'food', note: 'Tesco' });
    food = category(await budget(), 'food')!;
    expect(food).toMatchObject({ allowance: 520, spent: 233, used: 520, left: 80, over: false }); // not £753 used
    expect((await summary()).alerts.filter((a) => a.kind === 'over-budget')).toEqual([]);
    // Spending more than the allowance: what was spent is what was used.
    await ok('POST', '/api/money/spends', { amount: 400, category: 'food' });
    food = category(await budget(), 'food')!;
    expect(food).toMatchObject({ spent: 633, used: 633, left: -33, over: true });
    const s = await summary();
    expect(s).toMatchObject({ allowance: 520, spent: 633, committed: 0 });
    expect(s.used).toBe(633);
  });

  it('keeps bills, estimates, plans and allowances apart in the budget, running costs, forecast and summary', async () => {
    await ok('PUT', '/api/meals/settings', { weeklyBudget: 60 }); // allowance £260 a month
    await ok('POST', '/api/money/payments', { name: 'Rent', amount: 900, paymentDay: 1, category: 'housing' }); // committed
    await ok('PUT', '/api/energy/tariff', { supplier: 'Octopus', tariffName: 'Flexible', type: 'variable', electricityUnitRate: 24, electricityStandingCharge: 0, annualElectricityKwh: 3000 }); // £60 a month, estimated
    const start = addDays(today, 3) <= monthEnd(today.slice(0, 7)) ? addDays(today, 3) : today;
    await ok('POST', '/api/house/projects', { name: 'Paint the hall', status: 'planning', budget: 300, startDate: start }); // planned, one-off

    const b = await budget();
    expect(b.totals).toMatchObject({ committed: 900, estimated: 60, allowance: 260, planned: 300 });
    expect(category(b, 'housing')!.items.find((i) => i.label.startsWith('Paint'))).toMatchObject({ costKind: 'planned', oneOff: true, monthly: 300 });
    const rc = await running();
    expect(rc).toMatchObject({ committedMonthly: 900, estimatedMonthly: 60, allowanceMonthly: 260, plannedMonthly: 0, monthlyTotal: 1220 });
    // A one-off is not a regular cost.
    expect(rc.items.map((i) => i.label)).not.toContain('Paint the hall (home project)');
    expect(rc.oneOffs.map((i) => [i.label, i.costKind])).toEqual([['Paint the hall (home project)', 'planned']]);
    const f = await forecast();
    for (const m of f.months) expect(Math.round((m.committed + m.estimated + m.planned + m.allowance) * 100)).toBe(Math.round(m.costs * 100));
    expect(f.months[0].planned).toBe(300);
    expect(f.months[0].actual).toBe(0);
    expect(f.months[1].actual).toBeNull();
    expect(f.months[2].committed).toBe(900);
    const s = await summary();
    expect(s).toMatchObject({ committed: 900, estimated: 60, allowance: 260, planned: 300, used: 1520 });
  });

  it('reports renewals on the household agenda on their dates, for grown-ups, without a second reminder', async () => {
    const due = addDays(today, 20);
    const r = await ok<RenewalView>('POST', '/api/renewals', { kind: 'car-insurance', title: 'Car insurance', provider: 'Admiral', renewalDate: due, price: 480 });
    await ok('PUT', `/api/money/commitments/prefs?ref=${ref(`renewals:${r.id}`)}`, { noticeDays: 14 });
    const agenda = await ok<AgendaItem[]>('GET', `/api/agenda?from=${today}&to=${addDays(today, 60)}`);
    const onTheDay = agenda.filter((a) => a.date === due);
    expect(onTheDay).toEqual([
      expect.objectContaining({ id: `renewal-${r.id}`, module: 'renewals', title: 'Car insurance renews', adultOnly: true, remindDaysBefore: [], url: `/renewals/${r.id}` }),
    ]);
    // Money adds only what it alone knows (the notice deadline), on its own date.
    expect(agenda.filter((a) => a.module === 'money').map((a) => [a.id, a.date])).toEqual([[`notice-renewals:${r.id}`, addDays(due, -14)]]);
    // Not for children.
    const child = await t.addMember({ name: 'Kid', role: 'child' });
    const theirs = await as<AgendaItem[]>(t, child.cookie, 'GET', `/api/agenda?from=${today}&to=${addDays(today, 60)}`);
    expect(theirs.body.filter((a) => a.module === 'renewals' || a.module === 'money')).toEqual([]);
  });

  it('names the bill on renewals\' agenda items, so the car insurance Vehicles also has on that day is shown once', async () => {
    const due = addDays(today, 20);
    const r = await ok<RenewalView>('POST', '/api/renewals', { kind: 'car-insurance', title: 'Car insurance', provider: 'Admiral', renewalDate: due, price: 480 });
    const other = await ok<RenewalView>('POST', '/api/renewals', { kind: 'other', title: 'Gym', renewalDate: addDays(today, 25), price: 300 });
    let agenda = await ok<AgendaItem[]>('GET', `/api/agenda?from=${today}&to=${addDays(today, 60)}`);
    expect(agenda.find((a) => a.id === `renewal-${r.id}`)).toMatchObject({ subject: 'car-insurance' });
    expect(agenda.find((a) => a.id === `renewal-${other.id}`)).toMatchObject({ subject: null });

    const v = await ok<{ id: string }>('POST', '/api/vehicles', { nickname: 'Polo', fuel: 'petrol' });
    const d = await ok<{ id: string }>('POST', `/api/vehicles/${v.id}/dates`, { kind: 'insurance', dueDate: due, cost: 480, costPeriod: 'year', provider: 'Admiral' });
    agenda = await ok<AgendaItem[]>('GET', `/api/agenda?from=${today}&to=${addDays(today, 60)}`);
    const onTheDay = agenda.filter((a) => a.date === due);
    expect(onTheDay).toEqual([expect.objectContaining({ id: `date:${d.id}`, module: 'vehicles', subject: 'car-insurance', alsoIn: ['renewals'], adultOnly: true })]);
  });

  it('matches the same bill closest-first, one to one: one Renewals MOT and two cars with the same MOT price', async () => {
    const polo = await ok<{ id: string }>('POST', '/api/vehicles', { nickname: 'Polo', fuel: 'petrol' });
    const fiesta = await ok<{ id: string }>('POST', '/api/vehicles', { nickname: 'Fiesta', fuel: 'petrol' });
    const poloDue = addMonths(today, 2);
    const fiestaDue = addMonths(today, 5);
    // The Fiesta is added first, so a "first found" match would pick it.
    const f = await ok<{ id: string }>('POST', `/api/vehicles/${fiesta.id}/dates`, { kind: 'mot', dueDate: fiestaDue, cost: 54.85, costPeriod: 'year', repeatMonths: 12 });
    const p = await ok<{ id: string }>('POST', `/api/vehicles/${polo.id}/dates`, { kind: 'mot', dueDate: poloDue, cost: 54.85, costPeriod: 'year', repeatMonths: 12 });
    const r = await ok<RenewalView>('POST', '/api/renewals', { kind: 'mot', title: 'MOT', renewalDate: poloDue, price: 54.85 });

    const check = async () => {
      const rc = await running();
      const mots = inRunning(rc, 'mot').map((i) => i.ref).sort();
      // The renewal is the Polo's MOT (the one on the same day), counted once (as the renewal); the Fiesta's stays counted.
      expect(mots).toEqual([`renewals:${r.id}`, `vehicles:date:${f.id}`].sort());
      expect(rc.notCounted.map((n) => [n.ref, n.reason, n.countedAs?.ref])).toEqual([[`vehicles:date:${p.id}`, 'duplicate', `renewals:${r.id}`]]);
      expect((await detailOf(`vehicles:date:${f.id}`)).alsoIn ?? []).toEqual([]);
    };
    await check();
    // The same answer every time it is worked out.
    await check();
  });

  it('a yearly price paid monthly adds up to the yearly price', async () => {
    const r = await ok<RenewalView>('POST', '/api/renewals', { kind: 'other', title: 'Club', renewalDate: addDays(today, 10), price: 500, pricePeriod: 'year', repeatMonths: 1 });
    const d = await detailOf(`renewals:${r.id}`);
    expect(d).toMatchObject({ price: 500, priceUnit: 'a year', frequency: 'monthly', yearly: 500 });
    const f = await ok<MoneyForecast>('GET', '/api/money/forecast?months=13');
    // Twelve payments in any twelve months, of £41.67 and £41.66: exactly £500.
    const twelve = f.months.slice(1, 13).reduce((sum, m) => sum + toPence(m.costs), 0);
    expect(twelve).toBe(500_00);
  });

  it('forgets a price change it was waiting to apply once the renewal is renewed or its price is typed in', async () => {
    const r = await ok<RenewalView>('POST', '/api/renewals', { kind: 'car-insurance', title: 'Car insurance', provider: 'Admiral', renewalDate: addDays(today, 20), price: 500 });
    const renewalRef = `renewals:${r.id}`;
    await ok('POST', '/api/money/price-changes', { ref: renewalRef, effectiveDate: addDays(today, 20), newAmount: 640, note: 'renewal quote' });
    expect((await detailOf(renewalRef)).rises).toHaveLength(1);
    await ok('POST', `/api/renewals/${r.id}/renewed`, { provider: 'Aviva', price: 450 });
    expect((await detailOf(renewalRef))).toMatchObject({ amount: 450, rises: [], yearlyAfterRises: 450 });
    // Days later, nothing overwrites what the family really pays.
    setClock(t, `${addDays(today, 25)}T12:00:00.000Z`);
    expect((await ok<RenewalView>('GET', `/api/renewals/${r.id}`)).price).toBe(450);

    // The same when the price is simply edited.
    setClock(t, `${today}T12:00:00.000Z`);
    await ok('POST', '/api/money/price-changes', { ref: renewalRef, effectiveDate: addDays(today, 30), newAmount: 520 });
    await ok('PATCH', `/api/renewals/${r.id}`, { price: 470 });
    expect((await detailOf(renewalRef)).rises).toEqual([]);
    // Editing something else keeps it.
    await ok('POST', '/api/money/price-changes', { ref: renewalRef, effectiveDate: addDays(today, 30), newAmount: 520 });
    await ok('PATCH', `/api/renewals/${r.id}`, { notes: 'Rang them' });
    expect((await detailOf(renewalRef)).rises).toHaveLength(1);
  });

  it('a payment whose linked cost has gone, or whose area is switched off, can still be edited', async () => {
    const u = await ok<{ id: string }>('POST', '/api/house/utilities', { kind: 'water', supplier: 'Wessex', cost: 40, costPeriod: 'month' });
    const water = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Water DD', amount: 40, paymentDay: 3, linked: { module: 'house', id: `utility:${u.id}` } });
    await ok('DELETE', `/api/house/utilities/${u.id}`);
    expect((await detailOf(`money:pay-${water.id}`)).linkedTo).toMatchObject({ missing: true });
    // The form sends the link back as it was: no error, and the link to nothing is dropped.
    const edited = await ok<RegularPayment>('PATCH', `/api/money/payments/${water.id}`, { name: 'Water DD', amount: 42, linked: water.linked });
    expect(edited).toMatchObject({ amount: 42, linked: null });
    // Choosing a link that is not there is still refused.
    expect((await t.api('PATCH', `/api/money/payments/${water.id}`, { linked: { module: 'house', id: `utility:${u.id}` } })).status).toBe(400);

    const v = await ok<{ id: string }>('POST', '/api/vehicles', { nickname: 'Polo', fuel: 'petrol' });
    const d = await ok<{ id: string }>('POST', `/api/vehicles/${v.id}/dates`, { kind: 'insurance', dueDate: addMonths(today, 3), cost: 600, costPeriod: 'year' });
    const car = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Car ins DD', amount: 50, paymentDay: 3, linked: { module: 'vehicles', id: `date:${d.id}` } });
    await ok('PATCH', '/api/settings', { disabledModules: ['vehicles'] });
    const edited2 = await ok<RegularPayment>('PATCH', `/api/money/payments/${car.id}`, { amount: 55, linked: car.linked });
    // Only switched off: the link is kept for when Vehicles comes back.
    expect(edited2).toMatchObject({ amount: 55, linked: { module: 'vehicles', id: `date:${d.id}` } });
    expect((await detailOf(`money:pay-${car.id}`)).linkedTo).toMatchObject({ missing: true });
  });

  it('does not invent payments before a new payment\'s first date', async () => {
    const first = addMonths(today, 3);
    const p = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'New car finance', amount: 300, nextDate: first });
    expect(p).toMatchObject({ nextDate: first, startsOn: first });
    // Three months are 92 days at most, and four are at least 120: only the first payment is in reach, whatever the day.
    const up = await ok<MoneyUpcomingPayments>('GET', '/api/money/upcoming?days=100');
    expect(up.items.map((i) => i.date)).toEqual([first]);
    const f = await ok<MoneyForecast>('GET', '/api/money/forecast?months=5');
    expect(f.months.map((m) => m.costs)).toEqual(f.months.map((m) => (m.month === first.slice(0, 7) || m.month > first.slice(0, 7) ? 300 : 0)));
    // A quarterly one (which does go on the agenda) is not put there before it starts either.
    const water = addMonths(today, 4);
    await ok('POST', '/api/money/payments', { name: 'New water meter', amount: 90, frequency: 'quarterly', nextDate: water });
    const agenda = await ok<AgendaItem[]>('GET', `/api/agenda?from=${today}&to=${water}`);
    expect(agenda.filter((a) => a.module === 'money').map((a) => a.date)).toEqual([water]);
    expect(category(await budget(), 'other')).toBeUndefined();
    // An ordinary next date a month away is not a start: the payment has been going for a while.
    const dd = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Gym', amount: 30, nextDate: addDays(today, 20), frequency: 'monthly' });
    expect(dd.startsOn).toBeNull();
  });

  it('counts an overdue one-off as due now and lists one with no date yet', async () => {
    fakeCosts(t, 'trips', [
      cost({ id: 'booking-a', label: 'Cornwall: cottage balance', category: 'holidays', amount: 900, frequency: 'one-off', nextDue: null }),
      cost({ id: 'booking-b', label: 'Spain: flights balance', category: 'holidays', amount: 700, frequency: 'one-off', nextDue: addDays(today, -20) }),
    ]);
    const rc = await running();
    expect(rc.oneOffs.map((i) => [i.label, i.overdue, i.nextDue])).toEqual([['Spain: flights balance', true, addDays(today, -20)]]);
    expect(rc.undated.map((i) => [i.label, i.amount])).toEqual([['Cornwall: cottage balance', 900]]);
    const holidays = category(await budget(), 'holidays')!;
    expect(holidays.committed).toBe(700);
    expect(holidays.items).toEqual([expect.objectContaining({ label: 'Spain: flights balance', overdue: true, oneOff: true })]);
    const up = await ok<MoneyUpcomingPayments>('GET', '/api/money/upcoming?days=30');
    expect(up.items.map((i) => [i.label, i.date, i.overdue])).toEqual([['Spain: flights balance', today, true]]);
    const f = await forecast();
    expect(f.months[0].costs).toBe(700);
    expect(f.months[0].notable[0]).toMatchObject({ reason: 'overdue', amount: 700 });
  });

  it('remembers the month as it stood at its very end', async () => {
    const lastDay = monthEnd(today.slice(0, 7));
    setClock(t, `${lastDay}T08:00:00.000Z`);
    await ok('POST', '/api/money/payments', { name: 'Rent', amount: 800, paymentDay: 1 });
    expect((await budget()).totals.committed).toBe(800);
    setClock(t, `${lastDay}T15:00:00.000Z`);
    await ok('POST', '/api/money/payments', { name: 'Gym', amount: 40, paymentDay: 2 });
    await ok('POST', '/api/money/incomes', { label: 'Pay', amount: 2000 });
    setClock(t, `${addDays(lastDay, 1)}T09:00:00.000Z`);
    const back = await ok<MoneyBudgetMonth>('GET', `/api/money/budget?month=${lastDay.slice(0, 7)}`);
    expect(back.totals).toMatchObject({ committed: 840, income: 2000 });
  });

  it('caps a savings goal\'s contributions at what is left to save', async () => {
    await ok('POST', '/api/money/goals', { name: 'Sofa', target: 1000, startingAmount: 900, monthlyContribution: 100 });
    expect((await forecast()).totalCosts).toBe(100);
    await ok('POST', '/api/money/goals', { name: 'Bike', target: 1000, startingAmount: 750, monthlyContribution: 100 });
    const f = await forecast();
    expect(f.totalCosts).toBe(350);
    expect(f.months.slice(0, 4).map((m) => m.costs)).toEqual([200, 100, 50, 0]);
  });

  it('tidies up after someone leaves the household, keeping the money history right', async () => {
    const { member: sam } = await t.addMember({ name: 'Sam', role: 'adult' });
    const admin = t.admin.id;
    const pay = await ok<{ id: string }>('POST', '/api/money/incomes', { label: 'Sam’s pay', amount: 1500, memberId: sam.id });
    await ok('POST', '/api/money/spends', { amount: 30, category: 'food', memberId: sam.id });
    const gym = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Gym', amount: 25, memberIds: [sam.id, admin] });
    await ok('POST', '/api/money/expenses', { description: 'Takeaway', amount: 40, paidBy: admin, split: [{ memberId: admin }, { memberId: sam.id }] });
    const goal = await ok<{ id: string }>('POST', '/api/money/goals', { name: 'Holiday', target: 500 });
    await ok('POST', `/api/money/goals/${goal.id}/contributions`, { amount: 50, memberId: sam.id });
    const before = await budget();

    await ok('DELETE', `/api/members/${sam.id}`, { parentPin: TEST_PIN });

    // Nothing current points at them…
    expect((await ok<{ id: string; memberId: string | null }[]>('GET', '/api/money/incomes')).find((i) => i.id === pay.id)?.memberId).toBeNull();
    expect((await ok<{ memberId: string | null }[]>('GET', '/api/money/spends')).map((s) => s.memberId)).toEqual([null]);
    expect((await ok<RegularPayment>('GET', `/api/money/payments/${gym.id}`)).memberIds).toEqual([admin]);
    expect((await ok<SavingsGoalDetail>('GET', `/api/money/goals/${goal.id}`)).contributions.map((c) => c.memberId)).toEqual([null]);
    // …but every figure is as it was.
    expect((await budget()).totals).toEqual(before.totals);
    expect((await ok<SavingsGoalDetail>('GET', `/api/money/goals/${goal.id}`)).saved).toBe(50);
    // What they owe stays on the books until it is settled, and can be settled.
    let shared = await ok<SharedExpensesView>('GET', '/api/money/expenses');
    expect(shared.repayments).toEqual([{ from: sam.id, to: admin, amount: 20 }]);
    await ok('POST', '/api/money/expenses/settle', { from: sam.id, to: admin, amount: 20 });
    shared = await ok<SharedExpensesView>('GET', '/api/money/expenses');
    expect(shared.repayments).toEqual([]);
    expect(shared.balances.map((b) => b.memberId)).toEqual([admin]);
    // A new expense cannot name them.
    expect((await t.api('POST', '/api/money/expenses', { description: 'x', amount: 5, paidBy: sam.id })).status).toBe(400);
  });

  it('refuses a price change on a renewal a payment stands in for, and amounts under a penny', async () => {
    const r = await ok<RenewalView>('POST', '/api/renewals', { kind: 'broadband', title: 'Broadband', renewalDate: addMonths(today, 6), price: 35, pricePeriod: 'month' });
    await ok('POST', '/api/money/payments', { name: 'BT DD', amount: 35, paymentDay: 5, linked: { module: 'renewals', id: r.id } });
    expect((await detailOf(`renewals:${r.id}`)).trackable).toBe(false);
    const pc = await t.api<{ message: string }>('POST', '/api/money/price-changes', { ref: `renewals:${r.id}`, effectiveDate: addMonths(today, 2), newAmount: 39 });
    expect(pc.status).toBe(400);
    expect(pc.body.message).toMatch(/BT DD.*track the new price on that payment/);

    for (const [url, body] of [
      ['/api/money/payments', { name: 'Tiny', amount: 0.004 }],
      ['/api/money/spends', { amount: 0.001, category: 'food' }],
      ['/api/money/goals', { name: 'g', target: 0.004 }],
    ] as const) {
      expect((await t.api('POST', url, body)).status, url).toBe(400);
    }
    const p = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Round', amount: 9.999 });
    expect(p.amount).toBe(10);
    await ok('POST', '/api/money/price-changes', { ref: `money:pay-${p.id}`, effectiveDate: addMonths(today, 1), newAmount: 9_000_000 });
    const tooMuch = await t.api('POST', '/api/money/price-changes', { ref: `money:pay-${p.id}`, effectiveDate: addMonths(today, 2), increaseAmount: 9_000_000 });
    expect(tooMuch.status).toBe(400);
  });
});
