/**
 * Scenarios 2 and 3 — the same bill in two areas is counted once, and Money keeps the kinds of
 * figure apart.
 *
 *  - Car insurance for the Focus is in Vehicles AND Renewals; so is the Focus's MOT.
 *  - The Polestar's MOT costs exactly the same as the Focus's, a fortnight later (it is NOT the renewal).
 *  - Broadband is in Our home AND Renewals; Biscuit's insurance is in Pets AND Renewals.
 *
 * /api/costs reports every copy (by design, with `subject`); Money's totals, budget and forecast must count
 * each bill once; the agenda must show each once on its day; reminders must go out once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgendaItem, AppNotification, CostItem, MoneyForecast, MoneySummary, RunningCosts } from '@homewick/shared';
import { runDailyReminders } from '../modules/renewals/index.js';
import { renewalsState } from '../modules/renewals/state.js';
import { as, family, noonOn, ok, plus, today, type Family } from './scenario-kit.js';

let f: Family;
let focus: string;
let polestar: string;
let biscuit: string;

beforeEach(async () => {
  f = await family();
  const { t, alex } = f;
  const api = (method: 'POST' | 'PUT', url: string, body: unknown) => ok(t, alex.cookie, method, url, body);

  focus = (await api('POST', '/api/vehicles', { nickname: 'Focus', registration: 'FO12 CUS', make: 'Ford', model: 'Focus', year: 2017, fuel: 'petrol' })).id;
  polestar = (await api('POST', '/api/vehicles', { nickname: 'Polestar', registration: 'PO23 LES', make: 'Polestar', model: '2', year: 2023, fuel: 'electric' })).id;
  await api('POST', `/api/vehicles/${focus}/dates`, { kind: 'insurance', dueDate: plus(20), repeatMonths: 12, cost: 540, provider: 'Admiral', remindDaysBefore: [7] });
  await api('POST', `/api/vehicles/${focus}/dates`, { kind: 'mot', dueDate: plus(25), repeatMonths: 12, cost: 54.85, remindDaysBefore: [7] });
  await api('POST', `/api/vehicles/${polestar}/dates`, { kind: 'mot', dueDate: plus(39), repeatMonths: 12, cost: 54.85, remindDaysBefore: [7] });

  await api('POST', '/api/renewals', { kind: 'car-insurance', title: 'Car insurance — Focus', provider: 'Admiral', renewalDate: plus(20), repeatMonths: 12, price: 540, pricePeriod: 'year', remindDaysBefore: [7] });
  await api('POST', '/api/renewals', { kind: 'mot', title: 'MOT — Focus', renewalDate: plus(25), repeatMonths: 12, price: 54.85, pricePeriod: 'year', remindDaysBefore: [7] });
  await api('POST', '/api/renewals', { kind: 'broadband', title: 'Broadband', provider: 'Zen', renewalDate: plus(30), repeatMonths: 12, price: 32, pricePeriod: 'month', remindDaysBefore: [7] });
  await api('POST', '/api/renewals', { kind: 'pet-insurance', title: 'Pet insurance — Biscuit', provider: 'Petplan', renewalDate: plus(35), repeatMonths: 12, price: 18, pricePeriod: 'month', remindDaysBefore: [7] });

  await api('POST', '/api/house/utilities', { kind: 'broadband', supplier: 'Zen', cost: 32, costPeriod: 'month', paymentDay: 3, contractEnds: plus(30) });
  biscuit = (await api('POST', '/api/pets', { name: 'Biscuit', species: 'dog' })).id;
  await api('POST', `/api/pets/${biscuit}/insurance`, { provider: 'Petplan', renewalDate: plus(35), price: 18, pricePeriod: 'month' });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await f.t.close();
});

const subjectsOf = <T extends { subject?: string | null }>(items: T[], subject: string): T[] => items.filter((c) => c.subject === subject);

describe('scenario 2: the same bill in two areas is counted once', () => {
  it('/api/costs reports both copies, each with its subject', async () => {
    const costs = await ok<CostItem[]>(f.t, f.alex.cookie, 'GET', '/api/costs');
    const modulesFor = (subject: string) => subjectsOf(costs, subject).map((c) => c.module).sort();
    expect(modulesFor('car-insurance')).toEqual(['renewals', 'vehicles']);
    expect(modulesFor('broadband')).toEqual(['house', 'renewals']);
    expect(modulesFor('pet-insurance')).toEqual(['pets', 'renewals']);
    expect(modulesFor('mot')).toEqual(['renewals', 'vehicles', 'vehicles']);
  });

  it('Money counts each bill once, and keeps the two cars’ MOTs apart', async () => {
    const rc = await ok<RunningCosts>(f.t, f.alex.cookie, 'GET', '/api/money/running-costs');
    const counted = [...rc.items, ...rc.oneOffs, ...rc.undated];
    for (const subject of ['car-insurance', 'broadband', 'pet-insurance']) {
      expect(subjectsOf(counted, subject).length, subject).toBe(1);
      expect(rc.notCounted.filter((n) => n.reason === 'duplicate' && counted.every((c) => c.ref !== n.ref)).some((n) => n.countedAs && subjectsOf(counted, subject).some((c) => c.ref === n.countedAs!.ref)), subject).toBe(true);
    }
    const mots = subjectsOf(counted, 'mot');
    expect(mots.length).toBe(2);
    // The renewal is the Focus's MOT (same day), never the Polestar's.
    const dropped = rc.notCounted.find((n) => n.reason === 'duplicate' && n.ref.startsWith('renewals:') && /MOT/i.test(n.label));
    const vehicleMots = mots.filter((m) => m.module === 'vehicles');
    if (dropped) {
      expect(dropped.countedAs?.url).toBe(`/vehicles/${focus}`);
      expect(vehicleMots.map((m) => m.url).sort()).toEqual([`/vehicles/${focus}`, `/vehicles/${polestar}`].sort());
    } else {
      // Renewals' copy was kept instead: then the Focus's own MOT must be the one left out.
      const focusMot = rc.notCounted.find((n) => n.reason === 'duplicate' && n.url === `/vehicles/${focus}` && /MOT/i.test(n.label));
      expect(focusMot).toBeTruthy();
      expect(vehicleMots.map((m) => m.url)).toEqual([`/vehicles/${polestar}`]);
    }
    // The bills, each once: insurance 540 + two MOTs + broadband 12×32 + pet insurance 12×18.
    const bills = counted.filter((c) => c.subject).reduce((sum, c) => sum + c.yearly, 0);
    expect(bills).toBeCloseTo(540 + 2 * 54.85 + 12 * 32 + 12 * 18, 0);
    // …and the yearly total is just the counted items added up (the Focus's petrol estimate is the only other one).
    expect(rc.yearlyTotal).toBeCloseTo(rc.items.reduce((sum, c) => sum + c.yearly, 0), 0);
    expect(rc.items.filter((c) => !c.subject).map((c) => c.label)).toEqual(['Focus petrol']);
  });

  it('the forecast and summary come to the same as if each bill were only in its own area', async () => {
    const { t, alex } = f;
    const both = await ok<MoneyForecast>(t, alex.cookie, 'GET', '/api/money/forecast?months=12');
    const summaryBoth = await ok<MoneySummary>(t, alex.cookie, 'GET', '/api/money/summary');
    await ok(t, alex.cookie, 'PATCH', '/api/settings', { disabledModules: ['renewals'] });
    const alone = await ok<MoneyForecast>(t, alex.cookie, 'GET', '/api/money/forecast?months=12');
    const summaryAlone = await ok<MoneySummary>(t, alex.cookie, 'GET', '/api/money/summary');
    expect(both.totalCosts).toBeCloseTo(alone.totalCosts, 2);
    expect(both.months.map((m) => m.committed)).toEqual(alone.months.map((m) => m.committed));
    expect(summaryBoth.committed).toBeCloseTo(summaryAlone.committed, 2);
  });

  // Was a bug (money), now fixed: when the same broadband bill is in Our home (paid on the 3rd) and Renewals (a monthly price
  // with only a renewal date), Money keeps the Renewals copy and drops the house copy as the duplicate — and
  // with it the payment day. The £32 debit due on the 3rd then vanishes from "next 30 days" and the upcoming
  // payments list: GET /api/money/summary next30.total is £32 lower than with Renewals switched off.
  it('the next 30 days are the same whichever area’s copy of a bill is kept', async () => {
    const { t, alex } = f;
    const both = await ok<MoneySummary>(t, alex.cookie, 'GET', '/api/money/summary');
    await ok(t, alex.cookie, 'PATCH', '/api/settings', { disabledModules: ['renewals'] });
    const alone = await ok<MoneySummary>(t, alex.cookie, 'GET', '/api/money/summary');
    expect(both.next30.total).toBeCloseTo(alone.next30.total, 2);
  });

  it('the agenda shows each bill once on its day; the two MOTs stay two', async () => {
    const agenda = await ok<AgendaItem[]>(f.t, f.alex.cookie, 'GET', `/api/agenda?from=${today()}&to=${plus(60)}`);
    const on = (date: string) => agenda.filter((a) => a.date === date && a.module !== 'occasions');
    expect(on(plus(20)).map((a) => a.title), 'car insurance').toHaveLength(1);
    expect(on(plus(20))[0]).toMatchObject({ subject: 'car-insurance', alsoIn: ['renewals'] });
    expect(on(plus(25)).map((a) => a.title), 'Focus MOT').toHaveLength(1);
    expect(on(plus(39)).map((a) => a.title), 'Polestar MOT').toHaveLength(1);
    expect(on(plus(39))[0].title).toMatch(/Polestar/);
    expect(on(plus(30)).map((a) => a.title), 'broadband').toHaveLength(1);
  });

  // Was a bug (pets), now fixed: Biscuit's insurance renewal on the agenda carries no `subject`, so core cannot see it is the
  // renewal Renewals also shows that day: Today and the wall show "Biscuit's insurance renews" AND
  // "Pet insurance — Biscuit renews".
  it('the agenda shows the pet insurance renewal once (Pets + Renewals)', async () => {
    const agenda = await ok<AgendaItem[]>(f.t, f.alex.cookie, 'GET', `/api/agenda?from=${today()}&to=${plus(60)}`);
    const onDay = agenda.filter((a) => a.date === plus(35) && /insurance/i.test(a.title));
    expect(onDay.map((a) => `${a.module}: ${a.title}`)).toHaveLength(1);
  });

  it('core’s reminder run reminds about the car insurance once (Vehicles + Renewals merged)', async () => {
    const sent = await f.t.app.registry.sendDueReminders(noonOn(plus(13)));
    expect(sent).toBeGreaterThan(0);
    const inbox = await ok<AppNotification[]>(f.t, f.alex.cookie, 'GET', '/api/notifications?limit=200');
    const insurance = inbox.filter((n) => /insurance/i.test(`${n.title} ${n.body}`));
    expect(insurance.map((n) => n.title)).toHaveLength(1);
    // Running it again the same day sends nothing new.
    await f.t.app.registry.sendDueReminders(new Date(noonOn(plus(13)).getTime() + 3_600_000));
    expect((await ok<AppNotification[]>(f.t, f.alex.cookie, 'GET', '/api/notifications?limit=200')).length).toBe(inbox.length);
  });

  // Was a bug (renewals / core), now fixed: Renewals sends its own reminders from its daily job and core sends the Vehicles copy
  // of the same bill, so a family with the car insurance in both areas is told twice on the same morning.
  it('one morning, all reminder runs together: the car insurance is mentioned once', async () => {
    const at = noonOn(plus(13));
    renewalsState(f.t.app).now = () => at;
    await f.t.app.registry.sendDueReminders(at);
    await runDailyReminders(f.t.app);
    const inbox = await ok<AppNotification[]>(f.t, f.alex.cookie, 'GET', '/api/notifications?limit=200');
    const insurance = inbox.filter((n) => /car insurance|Focus: insurance|insurance renews/i.test(`${n.title} ${n.body}`));
    expect(insurance.map((n) => `${n.kind}: ${n.title}`)).toHaveLength(1);
  });
});

describe('scenario 3: what sort of figure each cost is', () => {
  it('trip budget is planned, a booked balance committed, occasion budget an allowance, mortgage committed, upkeep estimated', async () => {
    const { t, alex, jo } = f;
    const trip = await ok(t, alex.cookie, 'POST', '/api/trips', { name: 'Cornwall', destination: 'St Ives', country: 'United Kingdom', startDate: plus(70), endDate: plus(77), status: 'booked' });
    await ok(t, alex.cookie, 'PUT', `/api/trips/${trip.id}/budget`, { lines: [{ category: 'spending', planned: 600 }] });
    await ok(t, alex.cookie, 'POST', `/api/trips/${trip.id}/bookings`, { type: 'accommodation', title: 'Cottage', cost: 900, paid: 200, balanceDue: plus(40) });
    await ok(t, alex.cookie, 'PUT', `/api/occasions/birthday-m-${jo.member.id}/budget`, { recipient: { type: 'member', id: jo.member.id }, amount: 80 });
    await ok(t, alex.cookie, 'POST', '/api/house/mortgage/parts', { lender: 'Nationwide', balance: 180_000, monthlyPayment: 950 });
    await ok(t, alex.cookie, 'POST', '/api/house/jobs', { title: 'Window cleaner', intervalMonths: 1, typicalCost: 15, nextDue: plus(9) });
    await ok(t, alex.cookie, 'POST', '/api/house/projects', { name: 'Loft boarding', status: 'planning', budget: 1200, startDate: plus(50) });

    const costs = await ok<CostItem[]>(t, alex.cookie, 'GET', '/api/costs');
    const kindOf = (pred: (c: CostItem) => boolean) => costs.filter(pred).map((c) => c.kind);
    expect(kindOf((c) => c.module === 'trips' && /Cottage/.test(c.label))).toEqual(['committed']);
    expect(kindOf((c) => c.module === 'occasions')).toEqual(['allowance']);
    expect(kindOf((c) => c.subject === 'mortgage')).toEqual(['committed']);
    expect(kindOf((c) => c.module === 'house' && /Window cleaner/.test(c.label))).toEqual(['estimated']);
    expect(kindOf((c) => c.module === 'house' && /Loft/.test(c.label))).toEqual(['planned']);
    // Every cost has a kind, whoever reported it.
    expect(costs.every((c) => ['committed', 'estimated', 'planned', 'allowance'].includes(c.kind!))).toBe(true);

    // Money keeps them apart in every view.
    const rc = await ok<RunningCosts>(t, alex.cookie, 'GET', '/api/money/running-costs');
    const all = [...rc.items, ...rc.oneOffs, ...rc.undated];
    expect(all.find((c) => c.subject === 'mortgage')?.costKind).toBe('committed');
    expect(all.find((c) => /Window cleaner/.test(c.label))?.costKind).toBe('estimated');
    expect(all.find((c) => c.module === 'occasions')?.costKind).toBe('allowance');
    expect(all.find((c) => /Loft/.test(c.label))?.costKind).toBe('planned');
    expect(rc.committedMonthly + rc.estimatedMonthly + rc.plannedMonthly + rc.allowanceMonthly).toBeCloseTo(rc.monthlyTotal, 1);
    expect(rc.estimatedMonthly).toBeGreaterThanOrEqual(15);

    const forecast = await ok<MoneyForecast>(t, alex.cookie, 'GET', '/api/money/forecast?months=12');
    for (const m of forecast.months) {
      expect(m.committed + m.estimated + m.planned + m.allowance, m.month).toBeCloseTo(m.costs, 1);
    }
    const notable = forecast.months.flatMap((m) => m.notable);
    expect(notable.find((n) => /Loft/.test(n.label))?.costKind).toBe('planned');
    expect(notable.find((n) => /Cottage/.test(n.label))?.costKind).toBe('committed');
  });

  // Was a bug (trips), now fixed: the trip's own budget (600 of spending money) is not reported to the household registry at
  // all — only unpaid booking balances are. ARCHITECTURE.md gives "a trip budget" as THE example of a
  // `planned` cost, so Money's forecast never sees the holiday spending money.
  it('a trip budget reaches Money as a planned cost', async () => {
    const { t, alex } = f;
    const trip = await ok(t, alex.cookie, 'POST', '/api/trips', { name: 'Cornwall', startDate: plus(70), endDate: plus(77), status: 'booked' });
    await ok(t, alex.cookie, 'PUT', `/api/trips/${trip.id}/budget`, { lines: [{ category: 'spending', planned: 600 }] });
    const costs = await ok<CostItem[]>(t, alex.cookie, 'GET', '/api/costs');
    expect(costs.filter((c) => c.module === 'trips').map((c) => c.kind)).toContain('planned');
  });

  it('children and the wall display are refused every money figure', async () => {
    for (const cookie of [f.jo.cookie, f.display]) {
      for (const url of ['/api/costs', '/api/money/running-costs', '/api/money/forecast', '/api/money/summary']) {
        expect((await as(f.t, cookie, 'GET', url)).status, url).toBe(403);
      }
    }
  });
});
