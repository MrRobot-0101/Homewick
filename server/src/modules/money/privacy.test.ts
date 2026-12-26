/**
 * Money: presents kept private, refunds, rounding, month ends, totals agreeing, free trials, "same bill?"
 * suggestions with undo, Recently deleted, search, the calendar's Bills layer and people leaving.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { baseFor } from './budget.js';
import type {
  ActivityPage,
  CostItem,
  DeletedItem,
  MoneyBudgetMonth,
  MoneyCalendarItem,
  MoneyCommitment,
  MoneyForecast,
  MoneyMergeEntry,
  MoneySpend,
  MoneySubscriptionsView,
  MoneySummary,
  MoneyUpcomingPayments,
  RegularPayment,
  RenewalView,
  SavingsGoalDetail,
  SearchResults,
  SharedExpense,
  SharedExpensesView,
} from '@homewick/shared';
import { runMigrations } from '../../core/db.js';
import { createTestApp, type TestApp, TEST_PIN, withoutIdsOrTimes } from '../../test/helpers.js';
import { renewalsState } from '../renewals/state.js';
import { splitEqually } from './maths.js';
import { moneyMigrations, moneyState } from './store.js';
import { occasionsState } from '../occasions/state.js';

const TODAY = '2026-12-07';

async function as<T = any>(t: TestApp, cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T, text: res.body };
}

async function displayCookie(t: TestApp): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

describe('money: privacy, refunds, duplicates, deleting and people leaving', () => {
  let t: TestApp;
  let sam: { member: { id: string }; cookie: string };
  let finn: { member: { id: string }; cookie: string };

  beforeEach(async () => {
    t = await createTestApp();
    const now = () => new Date(`${TODAY}T12:00:00.000Z`);
    moneyState(t.app).now = now;
    renewalsState(t.app).now = now;
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
    finn = await t.addMember({ name: 'Finn', role: 'child' });
  });
  afterEach(async () => {
    await t.close();
  });

  const ok = async <T = any>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown, cookie = t.cookie): Promise<T> => {
    const res = await as<T>(t, cookie, method, url, body);
    expect(res.status, `${method} ${url}: ${res.text}`).toBe(200);
    return res.body;
  };
  const gifts = (b: MoneyBudgetMonth) => b.categories.find((c) => c.id === 'gifts')!;

  describe('present spending', () => {
    it('made private later, leaves the earlier activity lines to the people who may still see it', async () => {
      const spend = await ok<MoneySpend>('POST', '/api/money/spends', { amount: 41.25, category: 'gifts', note: 'Scarf', private: false });
      const expense = await ok<SharedExpense>('POST', '/api/money/expenses', { description: 'Concert tickets', amount: 62, paidBy: t.admin.id, split: [{ memberId: t.admin.id }] });
      const lines = async (cookie: string) => (await ok<ActivityPage>('GET', '/api/activity?module=money', undefined, cookie)).entries.filter((e) => e.recordId === spend.id || e.recordId === expense.id);
      expect(await lines(sam.cookie)).toHaveLength(2);

      await ok('PATCH', `/api/money/spends/${spend.id}`, { private: true });
      await ok('PATCH', `/api/money/expenses/${expense.id}`, { private: true });
      expect(await lines(sam.cookie)).toEqual([]);
      expect((await lines(t.cookie)).map((e) => e.summary).join(' | ')).toContain('Concert tickets');
      expect(await lines(t.cookie)).toHaveLength(4);
    });

    it('is private to whoever logged it; other grown-ups see one combined “Presents” line and the same totals', async () => {
      const spend = await ok<MoneySpend>('POST', '/api/money/spends', { amount: 87.65, category: 'gifts', note: 'Lego Titanic from Smyths' });
      expect(spend).toMatchObject({ private: true, note: 'Lego Titanic from Smyths' });
      await ok('POST', '/api/money/spends', { amount: 12.5, category: 'food', note: 'Bread and milk' });

      // Alex (who logged it) sees it in full.
      const mine = await ok<MoneySpend[]>('GET', '/api/money/spends');
      expect(mine.map((s) => s.note).sort()).toEqual(['Bread and milk', 'Lego Titanic from Smyths']);

      // Sam sees the food, and one combined line for presents: no note, person, single price or date.
      const theirs = await ok<MoneySpend[]>('GET', '/api/money/spends', undefined, sam.cookie);
      expect(theirs.find((s) => s.category === 'food')?.note).toBe('Bread and milk');
      const combined = theirs.find((s) => s.category === 'gifts')!;
      expect(combined).toMatchObject({ amount: 87.65, note: '', memberId: null, combined: 1, editable: false, private: true });
      expect(JSON.stringify(theirs)).not.toContain('Titanic');
      expect(JSON.stringify(theirs)).not.toContain(spend.id);

      // Totals are the same for both.
      const a = await ok<MoneyBudgetMonth>('GET', '/api/money/budget');
      const s = await ok<MoneyBudgetMonth>('GET', '/api/money/budget', undefined, sam.cookie);
      expect(s.totals).toEqual(a.totals);
      expect(gifts(s).spent).toBe(87.65);
      expect((await ok<MoneySummary>('GET', '/api/money/summary', undefined, sam.cookie)).spent).toBe((await ok<MoneySummary>('GET', '/api/money/summary')).spent);

      // Sam cannot open, change or delete it — exactly as if it did not exist.
      for (const [method, body] of [['PATCH', { amount: 1 }], ['DELETE', undefined]] as const) {
        const res = await as(t, sam.cookie, method, `/api/money/spends/${spend.id}`, body);
        const missing = await as(t, sam.cookie, method, '/api/money/spends/nope', body);
        expect(res.status).toBe(404);
        expect(res.body).toEqual(missing.body);
      }
      expect((await as(t, sam.cookie, 'PATCH', `/api/money/spends/presents-2026-12`, { amount: 1 })).status).toBe(404);

      // The activity log: Alex's line says "presents"; Sam's log has nothing about it.
      const alexLog = await ok<ActivityPage>('GET', '/api/activity?module=money');
      expect(alexLog.entries.some((e) => e.summary.includes('£87.65 on presents'))).toBe(true);
      expect(JSON.stringify(alexLog)).not.toContain('Titanic');
      const samLog = await as(t, sam.cookie, 'GET', '/api/activity?module=money');
      expect(samLog.text).not.toContain('87.65');
      expect(samLog.text).not.toContain('Titanic');

      // Children, the wall display and the signed out get nothing at all.
      const display = await displayCookie(t);
      for (const cookie of [finn.cookie, display]) {
        expect((await as(t, cookie, 'GET', '/api/money/spends')).status).toBe(403);
        expect((await as(t, cookie, 'PATCH', `/api/money/spends/${spend.id}`, { amount: 1 })).status).toBe(403);
      }
      expect((await t.app.inject({ method: 'GET', url: '/api/money/spends' })).statusCode).toBe(401);
    });

    it('can be made shared by whoever logged it (and only them); other categories cannot be private', async () => {
      const spend = await ok<MoneySpend>('POST', '/api/money/spends', { amount: 20, category: 'gifts', note: 'Card' });
      expect((await as(t, t.cookie, 'POST', '/api/money/spends', { amount: 20, category: 'food', private: true })).status).toBe(400);
      await ok('PATCH', `/api/money/spends/${spend.id}`, { private: false });
      const seen = await ok<MoneySpend[]>('GET', '/api/money/spends', undefined, sam.cookie);
      expect(seen.find((s) => s.id === spend.id)?.note).toBe('Card');
      // Now Sam can see it, but cannot make it private again on Alex's behalf.
      expect((await as(t, sam.cookie, 'PATCH', `/api/money/spends/${spend.id}`, { private: true })).status).toBe(400);
      // A shared present spend logged by Sam stays visible to Alex.
      const open = await ok<MoneySpend>('POST', '/api/money/spends', { amount: 5, category: 'gifts', note: 'Wrapping paper', private: false }, sam.cookie);
      expect((await ok<MoneySpend[]>('GET', '/api/money/spends')).find((s) => s.id === open.id)?.note).toBe('Wrapping paper');
    });

    it('a present another area keeps private reaches other grown-ups only inside “Presents”, with the same totals', async () => {
      const alex = t.admin.id;
      t.app.registry.costs('occasions', (): CostItem[] => [
        {
          id: 'gift-bike',
          module: 'occasions',
          label: 'Bike for Jo',
          category: 'gifts',
          amount: 120,
          frequency: 'one-off',
          nextDue: '2026-12-20',
          endsOn: null,
          url: '/occasions/gifts/bike',
          estimated: false,
          kind: 'planned',
          privateTo: { memberIds: [alex] },
        },
      ]);
      const urls = [
        '/api/money/budget',
        '/api/money/upcoming?days=60',
        '/api/money/commitments',
        '/api/money/running-costs',
        '/api/money/forecast',
        '/api/money/summary',
        '/api/money/calendar?from=2026-12-01&to=2027-01-31',
        '/api/money/merges',
      ];
      for (const url of urls) {
        const res = await as(t, sam.cookie, 'GET', url);
        expect(res.status, url).toBe(200);
        expect(res.text, url).not.toContain('Bike');
        expect(res.text, url).not.toContain('gift-bike');
      }
      // Alex sees it by name.
      expect(JSON.stringify(await ok('GET', '/api/money/budget'))).toContain('Bike for Jo');
      // Sam sees one "Presents" figure of the same size.
      const samBudget = await ok<MoneyBudgetMonth>('GET', '/api/money/budget', undefined, sam.cookie);
      expect(gifts(samBudget).items.map((i) => [i.label, i.monthly])).toEqual([['Presents', 120]]);
      const alexBudget = await ok<MoneyBudgetMonth>('GET', '/api/money/budget');
      expect(samBudget.totals).toEqual(alexBudget.totals);
      const up = await ok<MoneyUpcomingPayments>('GET', '/api/money/upcoming?days=60', undefined, sam.cookie);
      expect(up.items.find((i) => i.label === 'Presents')?.amount).toBe(120);
      expect(up.total).toBe((await ok<MoneyUpcomingPayments>('GET', '/api/money/upcoming?days=60')).total);
      const cal = await ok<MoneyCalendarItem[]>('GET', '/api/money/calendar?from=2026-12-01&to=2026-12-31', undefined, sam.cookie);
      expect(cal.find((c) => c.date === '2026-12-20')).toMatchObject({ label: 'Presents', amount: 120 });
      // Opening it directly is the same as opening something that is not there.
      expect((await as(t, sam.cookie, 'GET', `/api/money/commitments/detail?ref=${encodeURIComponent('occasions:gift-bike')}`)).status).toBe(404);
      expect((await as(t, sam.cookie, 'PUT', `/api/money/commitments/prefs?ref=${encodeURIComponent('occasions:gift-bike')}`, { essential: true })).status).toBe(404);
      expect((await ok<MoneyForecast>('GET', '/api/money/forecast', undefined, sam.cookie)).totalCosts).toBe((await ok<MoneyForecast>('GET', '/api/money/forecast')).totalCosts);
    });

    it('for the person a surprise is for: its plan is left out, and money committed to it is “Private spending”, never “Presents”', async () => {
      const alex = t.admin.id;
      const kim = await t.addMember({ name: 'Kim', role: 'adult' });
      const secret = { memberIds: [alex], hiddenFrom: [sam.member.id] };
      t.app.registry.costs('occasions', (): CostItem[] => [
        { id: 'pot-sam', module: 'occasions', label: 'Presents for Sam', category: 'gifts', amount: 120, frequency: 'one-off', nextDue: '2026-12-20', endsOn: null, url: '/occasions', estimated: false, kind: 'allowance', privateTo: secret },
        { id: 'deposit-sam', module: 'occasions', label: 'Balloon flight deposit', category: 'gifts', amount: 45.5, frequency: 'one-off', nextDue: '2026-12-18', endsOn: null, url: '/occasions', estimated: false, kind: 'committed', privateTo: secret },
      ]);
      const budget = (cookie: string) => ok<MoneyBudgetMonth>('GET', '/api/money/budget', undefined, cookie);
      const [a, k, s] = [await budget(t.cookie), await budget(kim.cookie), await budget(sam.cookie)];

      // Alex sees both by name; Kim (who is not in on it) one pooled "Presents" figure; totals agree.
      expect(gifts(a).items.map((i) => i.label).sort()).toEqual(['Balloon flight deposit', 'Presents for Sam']);
      expect(gifts(k).items.map((i) => [i.label, i.monthly])).toEqual([['Presents', 165.5]]);
      expect(k.totals).toEqual(a.totals);

      // Sam: no "Presents" line and nothing in the presents category; the deposit counts under "Everything else".
      expect(s.categories.find((c) => c.id === 'gifts')?.items ?? []).toEqual([]);
      const other = s.categories.find((c) => c.id === 'other')!;
      expect(other.items.map((i) => [i.label, i.monthly, i.costKind])).toEqual([['Private spending', 45.5, 'committed']]);
      expect(s.totals.committed).toBe(a.totals.committed);
      expect(Math.round((a.totals.allowance - s.totals.allowance) * 100)).toBe(12000);
      expect(Math.round((a.totals.used - s.totals.used) * 100)).toBe(12000);

      const urls = ['/api/money/budget', '/api/money/upcoming?days=60', '/api/money/commitments', '/api/money/running-costs', '/api/money/forecast', '/api/money/summary', '/api/money/calendar?from=2026-12-01&to=2027-01-31', '/api/costs'];
      for (const url of urls) {
        const res = await as(t, sam.cookie, 'GET', url);
        expect(res.status, url).toBe(200);
        for (const word of ['Balloon', 'Presents for Sam', 'pot-sam', 'deposit-sam', '"Presents"', '120', '165.5']) expect(withoutIdsOrTimes(res.text), `${url}: ${word}`).not.toContain(word);
      }
      const up = await ok<MoneyUpcomingPayments>('GET', '/api/money/upcoming?days=60', undefined, sam.cookie);
      expect(up.items.filter((i) => i.ref.startsWith('private:')).map((i) => [i.label, i.amount, i.category])).toEqual([['Private spending', 45.5, 'other']]);
      const cal = await ok<MoneyCalendarItem[]>('GET', '/api/money/calendar?from=2026-12-01&to=2026-12-31', undefined, sam.cookie);
      expect(cal.filter((c) => c.ref.startsWith('private:')).map((c) => [c.date, c.label, c.amount])).toEqual([['2026-12-18', 'Private spending', 45.5]]);
      const commitments = await ok<MoneyCommitment[]>('GET', '/api/money/commitments', undefined, sam.cookie);
      expect(commitments.filter((c) => c.ref.startsWith('private:')).map((c) => [c.label, c.category])).toEqual([['Private spending', 'other']]);
      const costs = await ok<CostItem[]>('GET', '/api/costs', undefined, sam.cookie);
      expect(costs.filter((c) => c.id.startsWith('private-')).map((c) => [c.label, c.category, c.amount])).toEqual([['Private spending', 'other', 45.5]]);

      // The forecast: the same for Kim as for Alex; Sam's only without the £120 plan.
      const forecast = async (cookie: string) => (await ok<MoneyForecast>('GET', '/api/money/forecast', undefined, cookie)).totalCosts;
      expect(await forecast(kim.cookie)).toBe(await forecast(t.cookie));
      expect(Math.round(((await forecast(t.cookie)) - (await forecast(sam.cookie))) * 100)).toBe(12000);
    });
  });

  describe('a cost kept private is not there for anyone who may not see it', () => {
    const HIDDEN = 'occasions:pot-sam';
    const NOWHERE = 'occasions:no-such-pot';
    let kim: { member: { id: string }; cookie: string };

    beforeEach(async () => {
      kim = await t.addMember({ name: 'Kim', role: 'adult' });
      const privateTo = { memberIds: [t.admin.id], hiddenFrom: [sam.member.id] };
      t.app.registry.costs('occasions', (): CostItem[] => [
        { id: 'pot-sam', module: 'occasions', label: 'Balloon pot', category: 'gifts', amount: 120, frequency: 'one-off', nextDue: '2026-12-20', endsOn: null, url: '/occasions', estimated: false, kind: 'allowance', privateTo },
      ]);
    });

    const payment = (name: string, cookie: string, extra: object = {}) => ok<RegularPayment>('POST', '/api/money/payments', { name, amount: 12, kind: 'subscription', nextDate: '2026-12-10', ...extra }, cookie);

    it('answers every route that takes its ref exactly as for a cost that does not exist', async () => {
      // Sam is who it is kept from; Kim is simply not one of those who may see it.
      for (const who of [sam, kim]) {
        const mine = await payment(`Films ${who.member.id}`, who.cookie);
        const attempts: ((ref: string) => ['GET' | 'POST' | 'PUT' | 'PATCH', string, unknown?])[] = [
          (ref) => ['POST', `/api/money/commitments/reviewed?ref=${encodeURIComponent(ref)}`],
          (ref) => ['GET', `/api/money/commitments/detail?ref=${encodeURIComponent(ref)}`],
          (ref) => ['PUT', `/api/money/commitments/prefs?ref=${encodeURIComponent(ref)}`, { essential: true }],
          (ref) => ['PUT', `/api/money/commitments/prefs?ref=${encodeURIComponent(`money:pay-${mine.id}`)}`, { sameAs: ref }],
          (ref) => ['POST', '/api/money/price-changes', { ref, effectiveDate: TODAY, newAmount: 5 }],
          (ref) => ['POST', '/api/money/payments', { name: 'Stand-in', amount: 1, linked: { module: 'occasions', id: ref.slice('occasions:'.length) } }],
          (ref) => ['PATCH', `/api/money/payments/${mine.id}`, { linked: { module: 'occasions', id: ref.slice('occasions:'.length) } }],
        ];
        for (const attempt of attempts) {
          const [method, url, body] = attempt(HIDDEN);
          const [, otherUrl, otherBody] = attempt(NOWHERE);
          const hidden = await as(t, who.cookie, method, url, body);
          const nothing = await as(t, who.cookie, method, otherUrl, otherBody);
          expect([400, 404], `${method} ${url}: ${hidden.text}`).toContain(hidden.status);
          expect([hidden.status, hidden.text], `${method} ${url}`).toEqual([nothing.status, nothing.text]);
        }
      }
      // Nothing was stored against it, and whoever may see it still can use those routes.
      const reviewed = await ok<MoneyCommitment>('POST', `/api/money/commitments/reviewed?ref=${encodeURIComponent(HIDDEN)}`);
      expect(reviewed).toMatchObject({ label: 'Balloon pot', amount: 120, lastReviewed: TODAY });
    });

    it('is not named by a cost counted as the same bill, nor by the decision about it', async () => {
      const films = await payment('Films', t.cookie);
      const games = await payment('Games', t.cookie, { nextDate: '2026-12-24' });
      const ref = `money:pay-${films.id}`;
      // Alex, who may see them all, counts the private one as one subscription, and another subscription as the private one.
      await ok('PUT', `/api/money/commitments/prefs?ref=${encodeURIComponent(HIDDEN)}`, { sameAs: ref });
      await ok('PUT', `/api/money/commitments/prefs?ref=${encodeURIComponent(`money:pay-${games.id}`)}`, { sameAs: HIDDEN });
      for (const url of ['/api/money/subscriptions', '/api/money/contracts']) expect(JSON.stringify(await ok('GET', url)), url).toContain('Balloon pot');
      const decisions = await ok<MoneyMergeEntry[]>('GET', '/api/money/merges');
      expect(decisions).toHaveLength(2);

      for (const who of [sam, kim]) {
        const urls = [
          '/api/money/commitments',
          `/api/money/commitments/detail?ref=${encodeURIComponent(ref)}`,
          `/api/money/commitments/detail?ref=${encodeURIComponent(`money:pay-${games.id}`)}`,
          '/api/money/running-costs',
          '/api/money/subscriptions',
          '/api/money/contracts',
          '/api/money/merges',
          '/api/activity?limit=200',
        ];
        for (const url of urls) {
          const res = await as(t, who.cookie, 'GET', url);
          expect(res.status, url).toBe(200);
          expect(res.text, url).not.toContain('Balloon');
          expect(res.text, url).not.toContain('pot-sam');
        }
        const nothing = await as(t, who.cookie, 'POST', '/api/money/merges/no-such-decision/undo');
        for (const decision of decisions) {
          const undo = await as(t, who.cookie, 'POST', `/api/money/merges/${decision.id}/undo`);
          expect([undo.status, undo.text]).toEqual([404, nothing.text]);
        }
      }
      // Alex can still undo them.
      for (const decision of decisions) await ok('POST', `/api/money/merges/${decision.id}/undo`);
      expect((await as(t, sam.cookie, 'GET', '/api/activity?limit=200')).text).not.toContain('Balloon');
    });
  });

  describe('a payment linked to a cost kept private', () => {
    const HIDDEN = 'occasions:pot-sam';
    const pot: CostItem = { id: 'pot-sam', module: 'occasions', label: 'Balloon pot', category: 'gifts', amount: 120, frequency: 'one-off', nextDue: '2026-12-20', endsOn: null, url: '/occasions', estimated: false, kind: 'allowance' };
    let reported = true;

    beforeEach(() => {
      reported = true;
      t.app.registry.costs('occasions', (): CostItem[] => (reported ? [{ ...pot, privateTo: { memberIds: [t.admin.id], hiddenFrom: [sam.member.id] } }] : []));
    });

    it('does not point at it for anyone who may not see it, and their edits leave the link alone', async () => {
      const p = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Savings transfer', amount: 40, paymentDay: 10, linked: { module: 'occasions', id: 'pot-sam' } });
      expect(p.linked).toEqual({ module: 'occasions', id: 'pot-sam' });
      expect((await ok<MoneyCommitment>('GET', `/api/money/commitments/detail?ref=${encodeURIComponent(`money:pay-${p.id}`)}`)).linkedTo).toMatchObject({ ref: HIDDEN, label: 'Balloon pot' });

      const theirs = [
        '/api/money/payments',
        `/api/money/payments/${p.id}`,
        '/api/money/commitments',
        `/api/money/commitments/detail?ref=${encodeURIComponent(`money:pay-${p.id}`)}`,
        '/api/money/running-costs',
        '/api/money/subscriptions',
        '/api/money/contracts',
      ];
      // While it is reported, and after it has gone from the list (a budget all spent).
      for (const there of [true, false]) {
        reported = there;
        for (const url of theirs) expect((await as(t, sam.cookie, 'GET', url)).text, url).not.toContain('pot-sam');
      }
      reported = true;

      // The form sends "not linked" back, as it was given: the link stays, and the reply still does not name it.
      const saved = await ok<RegularPayment>('PATCH', `/api/money/payments/${p.id}`, { name: 'Transfer', linked: null }, sam.cookie);
      expect(saved.linked).toBeNull();
      expect((await ok<RegularPayment>('POST', `/api/money/payments/${p.id}/reviewed`, undefined, sam.cookie)).linked).toBeNull();
      expect((await ok<RegularPayment>('GET', `/api/money/payments/${p.id}`)).linked).toEqual({ module: 'occasions', id: 'pot-sam' });
      // Naming it is answered as for a cost that does not exist.
      const named = await as(t, sam.cookie, 'PATCH', `/api/money/payments/${p.id}`, { linked: { module: 'occasions', id: 'pot-sam' } });
      const nowhere = await as(t, sam.cookie, 'PATCH', `/api/money/payments/${p.id}`, { linked: { module: 'occasions', id: 'no-such-pot' } });
      expect([named.status, named.text]).toEqual([nowhere.status, nowhere.text]);
      // Someone who may see it can still take the link away.
      expect((await ok<RegularPayment>('PATCH', `/api/money/payments/${p.id}`, { linked: null })).linked).toBeNull();
    });

    it('keeps decisions about it unlisted once it is no longer reported', async () => {
      const films = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Films', amount: 12, kind: 'subscription', paymentDay: 10 });
      await ok('PUT', `/api/money/commitments/prefs?ref=${encodeURIComponent(`money:pay-${films.id}`)}`, { sameAs: HIDDEN });
      const [decision] = await ok<MoneyMergeEntry[]>('GET', '/api/money/merges');
      reported = false;
      expect((await as(t, sam.cookie, 'GET', '/api/money/merges')).text).not.toContain('Balloon');
      expect((await as(t, sam.cookie, 'POST', `/api/money/merges/${decision!.id}/undo`)).status).toBe(404);
    });
  });

  describe('links and choices made under a present budget line’s numbered name', () => {
    it('move to the name after the budget at the update, and a second run changes nothing', async () => {
      occasionsState(t.app).now = moneyState(t.app).now;
      const jo = await t.addMember({ name: 'Jo', role: 'adult' });
      const member = (id: string) => ({ type: 'member', id });
      // Christmas: two grown-ups' own lines (numbered by member id), a child's (never numbered) and the family's pot.
      for (const id of [sam.member.id, jo.member.id, finn.member.id]) await ok('PUT', '/api/occasions/christmas/budget', { recipient: member(id), amount: 40 });
      await ok('PUT', '/api/occasions/christmas/budget', { recipient: null, amount: 300 });
      // A day about Sam and Finn: the pot is kept from Sam, so it has a line of its own, numbered after Jo's.
      const day = await ok<{ id: string }>('POST', '/api/occasions', { kind: 'custom', title: 'Prize day', date: '2026-12-20', memberIds: [sam.member.id, finn.member.id] });
      await ok('PUT', `/api/occasions/${day.id}/budget`, { recipient: member(jo.member.id), amount: 25 });
      await ok('PUT', `/api/occasions/${day.id}/budget`, { recipient: null, amount: 90 });

      const own = (id: string) => `budget:christmas:2026:m-${id}`;
      const pot = `budget:${day.id}:2026:o`;
      const payment = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Saving for Jo', amount: 40, paymentDay: 10, linked: { module: 'occasions', id: own(jo.member.id) } });
      const other = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Present jar', amount: 15, paymentDay: 12 });
      const prefs = (ref: string, body: object) => ok('PUT', `/api/money/commitments/prefs?ref=${encodeURIComponent(ref)}`, body);
      await prefs(`occasions:${own(sam.member.id)}`, { ignored: true });
      await prefs(`occasions:${pot}`, { sameAs: `money:pay-${other.id}` });
      await prefs(`money:pay-${other.id}`, { separate: true });
      await ok('POST', '/api/money/payments', { name: 'Jo’s prize', amount: 25, paymentDay: 14, linked: { module: 'occasions', id: `budget:${day.id}:2026:m-${jo.member.id}` } });

      const held = () => ({
        links: t.app.db.prepare("SELECT id, linked_id FROM money_payments WHERE linked_module = 'occasions' ORDER BY id").all(),
        prefs: t.app.db.prepare('SELECT ref, ignored, same_as FROM money_cost_prefs ORDER BY ref').all(),
        log: t.app.db.prepare('SELECT ref, other_ref, before_same_as FROM money_merge_log ORDER BY id').all(),
      });
      const named = held();

      // The same household as it was stored before the update: the lines by their numbers.
      const [first, second] = [sam.member.id, jo.member.id].sort();
      const numbered: [string, string][] = [
        [own(first!), 'budget:christmas:2026:m0'],
        [own(second!), 'budget:christmas:2026:m1'],
        [`budget:${day.id}:2026:m-${jo.member.id}`, `budget:${day.id}:2026:m0`],
        [pot, `budget:${day.id}:2026:o1`],
      ];
      for (const [name, was] of numbered) {
        t.app.db.prepare('UPDATE money_payments SET linked_id = ? WHERE linked_id = ?').run(was, name);
        for (const [table, column] of [['money_cost_prefs', 'ref'], ['money_cost_prefs', 'same_as'], ['money_merge_log', 'ref'], ['money_merge_log', 'other_ref'], ['money_merge_log', 'before_same_as']]) {
          t.app.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(`occasions:${was}`, `occasions:${name}`);
        }
      }
      expect(held()).not.toEqual(named);

      const update = () => {
        t.app.db.prepare("DELETE FROM _migrations WHERE id = 'money-005-present-budget-names'").run();
        runMigrations(t.app.db, moneyMigrations);
      };
      update();
      expect(held()).toEqual(named);
      const list = await ok<MoneyCommitment[]>('GET', '/api/money/commitments');
      expect(list.find((c) => c.ref === `occasions:${own(jo.member.id)}`)?.leftOut).toBe('linked');
      expect((await ok<{ paidBy: { ref: string } }>('GET', `/api/money/commitments/detail?ref=${encodeURIComponent(`occasions:${own(jo.member.id)}`)}`)).paidBy.ref).toBe(`money:pay-${payment.id}`);
      update();
      expect(held()).toEqual(named);
    });

    it('has nothing to do in a household with no present budgets', () => {
      t.app.db.prepare("DELETE FROM _migrations WHERE id = 'money-005-present-budget-names'").run();
      expect(() => runMigrations(t.app.db, moneyMigrations)).not.toThrow();
    });
  });

  describe('refunds and rounding', () => {
    it('a refund reduces what was spent, never below nothing; a £0 entry is refused', async () => {
      await ok('POST', '/api/money/spends', { amount: 50, category: 'food' });
      const refund = await ok<MoneySpend>('POST', '/api/money/spends', { amount: -20, category: 'food', note: 'Returned' });
      expect(refund.amount).toBe(-20);
      let food = (await ok<MoneyBudgetMonth>('GET', '/api/money/budget')).categories.find((c) => c.id === 'food')!;
      expect(food.spent).toBe(30);
      // A refund on its own (for something bought last month) does not make the month's spending negative.
      await ok('POST', '/api/money/spends', { amount: -15, category: 'transport' });
      const budget = await ok<MoneyBudgetMonth>('GET', '/api/money/budget');
      expect(budget.categories.find((c) => c.id === 'transport')?.spent ?? 0).toBe(0);
      food = budget.categories.find((c) => c.id === 'food')!;
      expect(food.spent).toBe(30);
      expect(budget.totals.spent).toBe(30);
      expect((await as(t, t.cookie, 'POST', '/api/money/spends', { amount: 0, category: 'food' })).status).toBe(400);
    });

    it('£10 shared three ways is £3.34, £3.33 and £3.33 — never a penny lost or made up', async () => {
      expect(splitEqually(1000, 3).sort((a, b) => b - a)).toEqual([334, 333, 333]);
      const kim = await t.addMember({ name: 'Kim', role: 'adult' });
      const e = await ok<SharedExpense>('POST', '/api/money/expenses', {
        description: 'Pizza',
        amount: 10,
        paidBy: t.admin.id,
        split: [{ memberId: t.admin.id }, { memberId: sam.member.id }, { memberId: kim.member.id }],
      });
      const shares = e.shares.map((s) => s.amount).sort((a, b) => b - a);
      expect(shares).toEqual([3.34, 3.33, 3.33]);
      expect(Math.round(shares.reduce((a, b) => a + b, 0) * 100)).toBe(1000);
    });
  });

  describe('dates and totals', () => {
    it('a bill on the 31st is paid on the last day of shorter months, including 29 February in a leap year', async () => {
      await ok('POST', '/api/money/payments', { name: 'Rent', amount: 900, paymentDay: 31, category: 'housing' });
      const cal = await ok<MoneyCalendarItem[]>('GET', '/api/money/calendar?from=2027-01-01&to=2027-05-31');
      expect(cal.filter((c) => c.label === 'Rent').map((c) => c.date)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
      const leap = await ok<MoneyCalendarItem[]>('GET', '/api/money/calendar?from=2028-02-01&to=2028-03-31');
      expect(leap.filter((c) => c.label === 'Rent').map((c) => c.date)).toEqual(['2028-02-29', '2028-03-31']);
      expect(leap.every((c) => c.routine)).toBe(true);
    });

    it('a yearly bill comes once a year, on its date, and is spread across the budget', async () => {
      await ok('POST', '/api/money/payments', { name: 'TV licence', amount: 174.5, frequency: 'yearly', nextDate: '2027-03-01', category: 'utilities' });
      const cal = [
        ...(await ok<MoneyCalendarItem[]>('GET', '/api/money/calendar?from=2026-12-01&to=2027-12-31')),
        ...(await ok<MoneyCalendarItem[]>('GET', '/api/money/calendar?from=2028-01-01&to=2028-03-31')),
      ];
      expect(cal.filter((c) => c.label === 'TV licence').map((c) => [c.date, c.amount, c.routine])).toEqual([
        ['2027-03-01', 174.5, false],
        ['2028-03-01', 174.5, false],
      ]);
      // The budget spreads it (£14.54 a month); the forecast puts all of it in March.
      const budget = await ok<MoneyBudgetMonth>('GET', '/api/money/budget');
      expect(budget.totals.committed).toBe(14.54);
      const f = await ok<MoneyForecast>('GET', '/api/money/forecast');
      expect(f.months.find((m) => m.month === '2027-03')!.committed).toBe(174.5);
      expect(f.months.find((m) => m.month === '2027-02')!.committed).toBe(0);
    });

    it('for a month of monthly bills, /api/costs, the summary, the budget and the forecast all agree', async () => {
      await ok('POST', '/api/money/payments', { name: 'Council tax', amount: 182.33, paymentDay: 1, category: 'housing' });
      await ok('POST', '/api/money/payments', { name: 'Phone', amount: 19.99, paymentDay: 15, category: 'utilities' });
      await ok('POST', '/api/money/payments', { name: 'Gym', amount: 31.01, paymentDay: 28, category: 'other' });
      const expected = 233.33;
      const costs = await ok<CostItem[]>('GET', '/api/costs');
      expect(Math.round(costs.filter((c) => c.module === 'money').reduce((s, c) => s + c.amount * 100, 0)) / 100).toBe(expected);
      expect((await ok<MoneySummary>('GET', '/api/money/summary')).committed).toBe(expected);
      expect((await ok<MoneyBudgetMonth>('GET', '/api/money/budget')).totals.committed).toBe(expected);
      expect((await ok<MoneyForecast>('GET', '/api/money/forecast')).months.find((m) => m.month === '2027-01')!.committed).toBe(expected);
    });

    it('a free trial is not spending yet: it joins the forecast from the day it turns into a paid plan', async () => {
      await ok('POST', '/api/money/payments', { name: 'StreamBox', amount: 7.99, kind: 'subscription', paymentDay: 20, trialEnds: '2027-01-15', category: 'subscriptions' });
      const budget = await ok<MoneyBudgetMonth>('GET', '/api/money/budget');
      expect(budget.totals.committed).toBe(0);
      expect((await ok<MoneySummary>('GET', '/api/money/summary')).committed).toBe(0);
      const subs = await ok<MoneySubscriptionsView>('GET', '/api/money/subscriptions');
      expect(subs.monthlyTotal).toBe(0);
      expect(subs.trials).toEqual({ count: 1, monthlyAfter: 7.99 });
      expect(subs.items.find((i) => i.label === 'StreamBox')?.inTrial).toBe(true);
      const f = await ok<MoneyForecast>('GET', '/api/money/forecast');
      expect(f.months.find((m) => m.month === '2026-12')!.committed).toBe(0);
      expect(f.months.find((m) => m.month === '2027-01')!.committed).toBe(7.99);
      // /api/costs gives the first paid date, not one inside the trial.
      const item = (await ok<CostItem[]>('GET', '/api/costs')).find((c) => c.label === 'StreamBox')!;
      expect(item.nextDue! >= '2027-01-15').toBe(true);
    });
  });

  describe('“same bill?” suggestions', () => {
    it('suggests two Money payments that look like one bill, with the reason; counting once is undoable and audited', async () => {
      const a = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Netflix', amount: 10.99, kind: 'subscription', paymentDay: 3, category: 'subscriptions' });
      const b = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'NETFLIX.COM', amount: 10.99, kind: 'subscription', paymentDay: 3, category: 'subscriptions' });
      let summary = await ok<MoneySummary>('GET', '/api/money/summary');
      const alert = summary.alerts.find((x) => x.kind === 'lookalike')!;
      expect(alert.title).toBe('These might be the same bill');
      expect(alert.sameCost!.reason).toMatch(/same (name|supplier)/);
      expect(alert.sameCost!.reason).toMatch(/both on the 3rd/);
      // Nothing is merged until someone says so.
      expect(summary.committed).toBe(21.98);

      await ok('PUT', `/api/money/commitments/prefs?ref=${encodeURIComponent(alert.sameCost!.ref)}`, { sameAs: alert.sameCost!.sameAs }, sam.cookie);
      summary = await ok<MoneySummary>('GET', '/api/money/summary');
      expect(summary.committed).toBe(10.99);
      expect(summary.alerts.some((x) => x.kind === 'lookalike')).toBe(false);
      // Both payments are still there: the one not counted points at the one that is.
      expect((await ok<RegularPayment[]>('GET', '/api/money/payments')).map((p) => p.id).sort()).toEqual([a.id, b.id].sort());

      let merges = await ok<MoneyMergeEntry[]>('GET', '/api/money/merges');
      expect(merges).toHaveLength(1);
      expect(merges[0]).toMatchObject({ action: 'merged', memberId: sam.member.id, canUndo: true, undoneAt: null });
      const log = await ok<ActivityPage>('GET', '/api/activity?module=money');
      expect(log.entries.some((e) => e.action === 'merged' && e.memberId === sam.member.id)).toBe(true);

      // Undo: both count again, and the history says who undid it and when.
      await ok('POST', `/api/money/merges/${merges[0]!.id}/undo`);
      expect((await ok<MoneySummary>('GET', '/api/money/summary')).committed).toBe(21.98);
      merges = await ok<MoneyMergeEntry[]>('GET', '/api/money/merges');
      expect(merges[0]).toMatchObject({ undoneBy: t.admin.id, canUndo: false });
      expect(merges[0]!.undoneAt).toBeTruthy();
      expect((await as(t, t.cookie, 'POST', `/api/money/merges/${merges[0]!.id}/undo`)).status).toBe(400);
      // Children and the wall display cannot see or undo decisions.
      const display = await displayCookie(t);
      for (const cookie of [finn.cookie, display]) {
        expect((await as(t, cookie, 'GET', '/api/money/merges')).status).toBe(403);
        expect((await as(t, cookie, 'POST', `/api/money/merges/${merges[0]!.id}/undo`)).status).toBe(403);
      }
    });

    it('does not suggest bills that only share a category, and never merges on its own', async () => {
      await ok('POST', '/api/money/payments', { name: 'Spotify', amount: 11.99, kind: 'subscription', paymentDay: 9, category: 'subscriptions' });
      await ok('POST', '/api/money/payments', { name: 'Disney+', amount: 4.99, kind: 'subscription', paymentDay: 22, category: 'subscriptions' });
      const summary = await ok<MoneySummary>('GET', '/api/money/summary');
      expect(summary.alerts.some((x) => x.kind === 'lookalike')).toBe(false);
      expect(summary.committed).toBe(16.98);
    });
  });

  describe('Recently deleted', () => {
    const trashed = async (cookie = t.cookie) => ok<DeletedItem[]>('GET', '/api/trash', undefined, cookie);

    it('a deleted spend comes back exactly once, and a private one only for whoever logged it', async () => {
      const food = await ok<MoneySpend>('POST', '/api/money/spends', { amount: 42.1, category: 'food', note: 'Big shop' });
      const gift = await ok<MoneySpend>('POST', '/api/money/spends', { amount: 30, category: 'gifts', note: 'Scarf for Sam' });
      const before = (await ok<MoneyBudgetMonth>('GET', '/api/money/budget')).totals;
      await ok('DELETE', `/api/money/spends/${food.id}`);
      await ok('DELETE', `/api/money/spends/${gift.id}`);
      expect((await ok<MoneyBudgetMonth>('GET', '/api/money/budget')).totals.spent).toBe(0);

      // Sam never sees the present in Recently deleted.
      const samTrash = await as(t, sam.cookie, 'GET', '/api/trash');
      expect(samTrash.text).not.toContain('Scarf');
      expect(samTrash.text).not.toContain(gift.id);
      expect((await as(t, finn.cookie, 'GET', '/api/trash')).text).not.toContain('Big shop');

      const items = (await trashed()).filter((i) => i.module === 'money');
      expect(items).toHaveLength(2);
      for (const item of items) await ok('POST', `/api/trash/${item.id}/restore`);
      expect((await ok<MoneyBudgetMonth>('GET', '/api/money/budget')).totals).toEqual(before);
      // A second restore (a double tap) puts nothing back twice.
      for (const item of items) expect((await as(t, t.cookie, 'POST', `/api/trash/${item.id}/restore`)).status).not.toBe(200);
      expect((await ok<MoneySpend[]>('GET', '/api/money/spends')).map((s) => s.id).sort()).toEqual([food.id, gift.id].sort());
      expect((await ok<MoneyBudgetMonth>('GET', '/api/money/budget')).totals).toEqual(before);
      // …and it is still private after coming back.
      expect((await ok<MoneySpend[]>('GET', '/api/money/spends', undefined, sam.cookie)).find((s) => s.category === 'gifts')).toMatchObject({ combined: 1, note: '' });
    });

    it('a payment comes back with its price history; a goal with its contributions', async () => {
      const p = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Broadband', amount: 30, paymentDay: 5, category: 'utilities' });
      await ok('POST', '/api/money/price-changes', { ref: `money:pay-${p.id}`, effectiveDate: '2027-04-01', newAmount: 33 });
      const goal = await ok<SavingsGoalDetail>('POST', '/api/money/goals', { name: 'Holiday', target: 1000 });
      await ok('POST', `/api/money/goals/${goal.id}/contributions`, { amount: 125.5 });
      const before = await ok<MoneyForecast>('GET', '/api/money/forecast');

      await ok('DELETE', `/api/money/payments/${p.id}`);
      await ok('DELETE', `/api/money/goals/${goal.id}`);
      expect((await as(t, t.cookie, 'GET', `/api/money/payments/${p.id}`)).status).toBe(404);
      for (const item of (await trashed()).filter((i) => i.module === 'money')) await ok('POST', `/api/trash/${item.id}/restore`);

      expect((await ok<RegularPayment>('GET', `/api/money/payments/${p.id}`)).amount).toBe(30);
      expect((await ok<SavingsGoalDetail>('GET', `/api/money/goals/${goal.id}`)).saved).toBe(125.5);
      expect(await ok<MoneyForecast>('GET', '/api/money/forecast')).toEqual(before);
    });

    it('a renewal comes back linked to its payment again, and the bill is still counted once', async () => {
      const r = await ok<RenewalView>('POST', '/api/renewals', { kind: 'broadband', title: 'Broadband', renewalDate: '2027-06-01', price: 35, pricePeriod: 'month', repeatMonths: 12 });
      const p = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'BT DD', amount: 35, paymentDay: 5, category: 'utilities', linked: { module: 'renewals', id: r.id } });
      const before = (await ok<MoneySummary>('GET', '/api/money/summary')).committed;
      expect(before).toBe(35);

      await ok('DELETE', `/api/renewals/${r.id}`);
      expect((await ok<RegularPayment>('GET', `/api/money/payments/${p.id}`)).linked).toBeNull();
      const item = (await trashed()).find((i) => i.module === 'renewals')!;
      await ok('POST', `/api/trash/${item.id}/restore`);

      expect((await ok<RegularPayment>('GET', `/api/money/payments/${p.id}`)).linked).toMatchObject({ module: 'renewals', id: r.id });
      expect((await ok<MoneySummary>('GET', '/api/money/summary')).committed).toBe(before);
      expect((await ok<RenewalView[]>('GET', '/api/renewals')).map((x) => x.id)).toEqual([r.id]);
    });
  });

  describe('search, the calendar layer and renewals', () => {
    it('finds bills and renewals for grown-ups only', async () => {
      await ok('POST', '/api/money/payments', { name: 'Octopus Energy', amount: 120, paymentDay: 12, category: 'utilities' });
      await ok('POST', '/api/renewals', { kind: 'home-insurance', title: 'Octopus home insurance', renewalDate: '2027-03-01', price: 240 });
      const adult = await ok<SearchResults>('GET', '/api/search?q=Octopus', undefined, sam.cookie);
      expect(adult.hits.map((h) => h.module).sort()).toEqual(expect.arrayContaining(['money', 'renewals']));
      const kid = await ok<SearchResults>('GET', '/api/search?q=Octopus', undefined, finn.cookie);
      expect(kid.hits.filter((h) => h.module === 'money' || h.module === 'renewals')).toEqual([]);
    });

    it('the Bills layer is for grown-ups, and checks its dates', async () => {
      await ok('POST', '/api/money/payments', { name: 'Water', amount: 38, paymentDay: 10, category: 'utilities' });
      const cal = await ok<MoneyCalendarItem[]>('GET', '/api/money/calendar?from=2026-12-01&to=2026-12-31', undefined, sam.cookie);
      expect(cal).toEqual([expect.objectContaining({ date: '2026-12-10', label: 'Water', amount: 38, routine: true, costKind: 'committed' })]);
      const display = await displayCookie(t);
      for (const cookie of [finn.cookie, display]) expect((await as(t, cookie, 'GET', '/api/money/calendar')).status).toBe(403);
      expect((await t.app.inject({ method: 'GET', url: '/api/money/calendar' })).statusCode).toBe(401);
      expect((await as(t, t.cookie, 'GET', '/api/money/calendar?from=2026-12-31&to=2026-12-01')).status).toBe(400);
      expect((await as(t, t.cookie, 'GET', '/api/money/calendar?from=2026-01-01&to=2028-01-01')).status).toBe(400);
      expect((await as(t, t.cookie, 'GET', '/api/money/calendar?from=nonsense')).status).toBe(400);
    });

    it('renewals are refused to children and the wall display; a saving is worked out to the penny', async () => {
      const r = await ok<RenewalView>('POST', '/api/renewals', { kind: 'car-insurance', title: 'Car insurance', renewalDate: '2027-01-10', price: 540.1, repeatMonths: 12 });
      const display = await displayCookie(t);
      for (const cookie of [finn.cookie, display]) {
        const res = await as(t, cookie, 'GET', '/api/renewals');
        expect(res.status).toBe(403);
        expect(res.text).not.toContain('Car insurance');
        expect((await as(t, cookie, 'GET', `/api/renewals/${r.id}`)).status).toBe(403);
      }
      const renewed = await ok<RenewalView>('POST', `/api/renewals/${r.id}/renewed`, { price: 499.99 });
      expect(renewed.history[0]!.saving).toBe(40.11);
    });
  });

  describe('someone leaving', () => {
    it('keeps what they logged in every total, with their name gone', async () => {
      await ok('POST', '/api/money/spends', { amount: 64.2, category: 'gifts', note: 'Watch for Alex' }, sam.cookie);
      await ok('POST', '/api/money/spends', { amount: 18.4, category: 'food', note: 'Lunch' }, sam.cookie);
      const p = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'Gym', amount: 25, paymentDay: 2 }, sam.cookie);
      const q = await ok<RegularPayment>('POST', '/api/money/payments', { name: 'GYM LTD', amount: 25, paymentDay: 2 });
      await ok('PUT', `/api/money/commitments/prefs?ref=${encodeURIComponent(`money:pay-${q.id}`)}`, { sameAs: `money:pay-${p.id}` }, sam.cookie);
      await ok('POST', '/api/money/expenses', { description: 'Taxi', amount: 30, paidBy: sam.member.id, split: [{ memberId: sam.member.id }, { memberId: t.admin.id }], private: true }, sam.cookie);
      const before = await ok<MoneyBudgetMonth>('GET', '/api/money/budget');
      const beforeShared = await ok<SharedExpensesView>('GET', '/api/money/expenses');

      await ok('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN });

      const after = await ok<MoneyBudgetMonth>('GET', '/api/money/budget');
      expect(after.totals).toEqual(before.totals);
      expect(gifts(after).spent).toBe(64.2);
      const spends = await ok<MoneySpend[]>('GET', '/api/money/spends');
      expect(spends.every((s) => s.memberId === null)).toBe(true);
      // Sam's private present stays private (nobody else ever saw it), still counted.
      expect(JSON.stringify(spends)).not.toContain('Watch');
      expect(spends.find((s) => s.category === 'gifts')).toMatchObject({ combined: 1, amount: 64.2 });
      // The food note is family history and stays.
      expect(spends.find((s) => s.category === 'food')?.note).toBe('Lunch');
      // Who decided "same bill" is now nobody; the decision stands.
      expect((await ok<MoneyMergeEntry[]>('GET', '/api/money/merges'))[0]).toMatchObject({ memberId: null, action: 'merged' });
      expect((await ok<MoneySummary>('GET', '/api/money/summary')).committed).toBe(25);
      // Balances still add up, and the private taxi is still counted for both sides.
      const shared = await ok<SharedExpensesView>('GET', '/api/money/expenses');
      expect(shared.repayments).toEqual(beforeShared.repayments);
      expect((await ok<MoneyCommitment[]>('GET', '/api/money/commitments')).filter((c) => c.label.toLowerCase().includes('gym'))).toHaveLength(2);
    });
  });

  it('a private shared expense is listed only for the people in it, but counted in everyone’s balances', async () => {
    const kim = await t.addMember({ name: 'Kim', role: 'adult' });
    const e = await ok<SharedExpense>('POST', '/api/money/expenses', {
      description: 'Surprise party deposit',
      amount: 60,
      paidBy: t.admin.id,
      split: [{ memberId: t.admin.id }, { memberId: sam.member.id }],
      private: true,
    });
    const kimView = await as<SharedExpensesView>(t, kim.cookie, 'GET', '/api/money/expenses');
    expect(kimView.text).not.toContain('Surprise');
    expect(kimView.body.privateCount).toBe(1);
    expect(kimView.body.repayments).toEqual([{ from: sam.member.id, to: t.admin.id, amount: 30 }]);
    expect((await as(t, kim.cookie, 'PATCH', `/api/money/expenses/${e.id}`, { description: 'x' })).status).toBe(404);
    expect((await as(t, kim.cookie, 'DELETE', `/api/money/expenses/${e.id}`)).status).toBe(404);
    expect((await ok<SharedExpensesView>('GET', '/api/money/expenses', undefined, sam.cookie)).expenses.map((x) => x.description)).toEqual(['Surprise party deposit']);
    expect((await as(t, kim.cookie, 'GET', '/api/activity?module=money')).text).not.toContain('Surprise');
  });
});

describe('a saved month with one cost listed for different grown-ups', () => {
  const item = (pence: number, memberIds: string[], hiddenFrom: string[]) => ({ ref: 'occasions:budget:1', label: 'Presents', pence, estimated: false, kind: 'allowance' as const, url: '/', privateTo: { memberIds, hiddenFrom } });
  const base = {
    income: [],
    categories: [{ id: 'gifts', name: 'Gifts', emoji: '🎁', builtin: true, limit: null, committed: 0, planned: 0, allowance: 9000, estimated: 0, expected: 9000, items: [item(5000, ['a'], ['b']), item(4000, ['b'], ['a'])] }],
  };

  it('counts it once for a grown-up who has none of their own, and their own figure for the others', () => {
    for (const [viewer, pence] of [['a', 5000], ['b', 4000], ['joined-since', 5000]] as const) {
      const seen = baseFor(base, viewer).categories[0]!;
      expect([viewer, seen.allowance, seen.expected]).toEqual([viewer, pence, pence]);
    }
  });
});
