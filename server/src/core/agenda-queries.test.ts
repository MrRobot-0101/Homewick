/**
 * The dated-items list (/api/agenda) is read by every wall display, every few minutes, often on a Raspberry Pi.
 * It must read each table a set number of times however much the household has saved, and say exactly what it
 * said when it read them again for every occasion: `agenda-queries.expected.json` was recorded from that code.
 */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../test/helpers.js';
import { addDays } from './util.js';

const TODAY = '2026-12-10';
const AT = '2026-01-05T09:00:00.000Z';
const day = (n: number) => addDays(TODAY, n);

let t: TestApp;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T12:00:00.000Z`) });
  t = await createTestApp();
});
afterEach(async () => {
  vi.useRealTimers();
  await t.close();
});

function insert(app: FastifyInstance, table: string, row: Record<string, unknown>): void {
  const cols = Object.keys(row);
  app.db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`).run(row);
}

/** One more of everything that puts dates or costs on the list. Fixed ids, so the answer can be compared word for word. */
function addSet(app: FastifyInstance, n: number): void {
  const add = (table: string, row: Record<string, unknown>) => insert(app, table, row);
  const person = `person-${n}`;
  add('occasions_people', { id: person, name: `Cousin ${n}`, birthday: `1990-12-${11 + n}`, created_at: AT });
  add('occasions_items', { id: `party-${n}`, kind: 'custom', title: `Party ${n}`, icon: '🎉', date: `2020-12-${12 + n}`, for_everyone: 1, remind_days_before: '[7,1]', created_at: AT });
  const gift = { year: 2026, recipient_type: 'person', recipient_id: person, created_at: AT, updated_at: AT };
  add('occasions_gifts', { ...gift, id: `g-idea-${n}`, occasion_id: `birthday-p-${person}`, name: 'Scarf', status: 'idea' });
  add('occasions_gifts', { ...gift, id: `g-bought-${n}`, occasion_id: 'christmas', name: 'Puzzle', price: 7.5 + n, status: 'bought' });
  add('occasions_budgets', { occasion_id: `birthday-p-${person}`, year: 2026, recipient_type: 'person', recipient_id: person, amount: 20 + n });
  add('occasions_budgets', { occasion_id: `party-${n}`, year: 2026, recipient_type: 'overall', recipient_id: '', amount: 60 + n });

  const car = `car-${n}`;
  add('vehicles', { id: car, nickname: `Car ${n}`, fuel: n % 2 ? 'electric' : 'petrol', archived: n === 3 ? 1 : 0, created_at: AT });
  add('vehicles_dates', { id: `mot-${n}`, vehicle_id: car, kind: 'mot', due_date: day(20 + n), repeat_months: 12, cost: 50 + n, remind_days_before: '[30,14]', created_at: AT });
  add('vehicles_dates', { id: `service-${n}`, vehicle_id: car, kind: 'service', interval_miles: 15_000, last_done_miles: 10_000, cost: 180, remind_days_before: '[7]', created_at: AT });
  add('vehicles_finance', { vehicle_id: car, type: n % 2 ? 'pcp' : 'loan', start_date: '2024-01-15', term_months: 36, monthly_payment: 200 + n, payment_day: 15, balloon: n % 2 ? 6000 : null, updated_at: AT });
  for (const [i, miles] of [10_000, 13_500, 18_000].entries()) add('vehicles_odometer', { id: `odo-${n}-${i}`, vehicle_id: car, date: `2026-0${3 + i * 3}-01`, miles: miles + n * 100, created_at: AT });
  for (const month of ['07', '09', '11']) add('vehicles_fuel', { id: `fuel-${n}-${month}`, vehicle_id: car, date: `2026-${month}-04`, cost: 55.25 + n, created_at: AT });
  for (const month of ['09', '10', '11']) add('vehicles_charges', { id: `charge-${n}-${month}`, vehicle_id: car, date: `2026-${month}-04`, kwh: 30, cost: 8 + n, created_at: AT });

  const trip = `trip-${n}`;
  const stamps = { created_at: AT, updated_at: AT };
  add('trips', { id: trip, name: `Trip ${n}`, start_date: day(3 + n), end_date: day(6 + n), status: n === 4 ? 'done' : 'planned', everyone: 1, ...stamps });
  add('trips_bookings', { id: `hotel-${n}`, trip_id: trip, type: 'hotel', title: 'Inn', start_date: day(3 + n), cost: 300, paid: 100, balance_due: day(1), cancel_by: day(2), ...stamps });
  // The later of two on the same day was saved first: the order they are read in is by time.
  add('trips_bookings', { id: `late-${n}`, trip_id: trip, type: 'activity', title: 'Zoo', start_date: day(4 + n), start_time: '15:00', cost: 40.1, paid: 0, ...stamps });
  add('trips_bookings', { id: `early-${n}`, trip_id: trip, type: 'activity', title: 'Zoo', start_date: day(4 + n), start_time: '09:00', cost: 20.2, paid: 0, ...stamps });
  add('trips_budget_lines', { trip_id: trip, category: 'food', amount: 900 + n });
  add('trips_spends', { id: `spend-${n}`, trip_id: trip, date: day(-1), amount: 12.4, category: 'food', created_at: AT });
  add('trips_packing', { id: `pack-${n}`, trip_id: trip, name: 'Socks', created_at: AT });

  const pet = `pet-${n}`;
  add('pets', { id: pet, name: `Pet ${n}`, archived: n === 2 ? 1 : 0, created_at: AT });
  add('pets_records', { id: `jab-old-${n}`, pet_id: pet, kind: 'vaccination', name: 'Booster', date_given: '2025-12-20', next_due: day(9), created_at: AT });
  add('pets_records', { id: `jab-new-${n}`, pet_id: pet, kind: 'vaccination', name: 'Booster', date_given: '2026-01-20', next_due: day(40 + n), created_at: AT });

  add('house_meters', { id: `meter-${n}`, kind: n % 2 ? 'electricity' : 'gas', unit: n % 2 ? 'kWh' : 'm³', created_at: AT });
  for (const [i, value] of [1000, 1300].entries()) add('house_meter_readings', { id: `read-${n}-${i}`, meter_id: `meter-${n}`, date: `2026-1${i}-01`, value, created_at: AT });
}

/** The people and the awkward cases: presents and budgets that are private, orphaned, or for a birthday that has gone. */
function addHousehold(app: FastifyInstance): void {
  const add = (table: string, row: Record<string, unknown>) => insert(app, table, row);
  add('members', { id: 'm-beth', name: 'Beth', color: '#336699', avatar: '🦊', role: 'adult', birthday: '1985-12-18', created_at: '2027-01-01T00:00:01.000Z' });
  add('members', { id: 'm-carl', name: 'Carl', color: '#993366', avatar: '🐻', role: 'adult', birthday: null, created_at: '2027-01-01T00:00:02.000Z' });
  add('members', { id: 'm-dot', name: 'Dot', color: '#339966', avatar: '🐸', role: 'child', birthday: '2017-12-22', created_at: '2027-01-01T00:00:03.000Z' });
  add('occasions_people', { id: 'person-lost', name: 'Great Aunt', birthday: null, created_at: AT });
  add('occasions_items', { id: 'wedding', kind: 'anniversary', title: 'Beth and Carl', icon: '💍', date: '2012-12-20', member_ids: '["m-beth","m-carl"]', remind_days_before: '[7]', created_at: AT });
  add('occasions_overrides', { occasion_id: 'christmas', remind_days_before: '[30,3]' });

  const gift = (id: string, row: Record<string, unknown>) => add('occasions_gifts', { id, year: 2026, recipient_type: 'member', name: id, status: 'idea', created_at: AT, updated_at: AT, ...row });
  gift('dot-idea', { occasion_id: 'christmas', recipient_id: 'm-dot', hide_from_children: 1 });
  gift('dot-bought', { occasion_id: 'christmas', recipient_id: 'm-dot', price: 30, status: 'bought' });
  gift('dot-secret', { occasion_id: 'christmas', recipient_id: 'm-dot', price: 11, status: 'wrapped', hidden_from: '["m-carl"]' });
  gift('beth-idea', { occasion_id: 'birthday-m-m-beth', recipient_id: 'm-beth', buyer_id: 'm-carl', hidden_from: '["m-dot"]' });
  gift('beth-bought', { occasion_id: 'christmas', recipient_id: 'm-beth', price: 25, status: 'bought' });
  gift('carl-bought', { occasion_id: 'christmas', recipient_id: 'm-carl', price: 15, status: 'given' });
  gift('couple', { occasion_id: 'wedding', recipient_id: 'm-beth', price: 12, status: 'bought' });
  gift('gone', { occasion_id: 'christmas', recipient_id: 'm-left', price: 99, status: 'bought' });
  gift('lost', { occasion_id: 'birthday-p-person-lost', recipient_type: 'person', recipient_id: 'person-lost' });

  // Saved in the reverse of the order they are reported in.
  const budget = (occasion_id: string, recipient_type: string, recipient_id: string, amount: number) => add('occasions_budgets', { occasion_id, year: 2026, recipient_type, recipient_id, amount });
  budget('wedding', 'overall', '', 100);
  budget('christmas', 'member', 'm-dot', 80);
  budget('christmas', 'member', 'm-carl', 70);
  budget('christmas', 'member', 'm-beth', 90);
  budget('birthday-m-m-dot', 'member', 'm-dot', 45);
  budget('birthday-m-m-beth', 'member', 'm-beth', 65);
  budget('birthday-p-person-lost', 'person', 'person-lost', 10);

  add('renewals', { id: 'boiler', kind: 'other', title: 'Boiler cover', renewal_date: day(25), anchor_day: 4, repeat_months: 12, price: 140, created_at: AT });
  add('renewals_state', { key: 'energy.tariff', value: JSON.stringify({ electricityUnitRate: 25.4, gasUnitRate: 6.3 }), updated_at: AT });
}

/** Every statement run while `work` runs, by its SQL. */
function queriesDuring(app: FastifyInstance, work: () => void): Map<string, number> {
  const seen = new Map<string, number>();
  const proto = Object.getPrototypeOf(app.db.prepare('SELECT 1')) as Record<string, (...args: unknown[]) => unknown>;
  const spies = (['get', 'all', 'iterate', 'run'] as const).map((method) => {
    const original = proto[method];
    return vi.spyOn(proto, method).mockImplementation(function (this: { source: string }, ...args: unknown[]) {
      seen.set(this.source, (seen.get(this.source) ?? 0) + 1);
      return original.apply(this, args);
    });
  });
  try {
    work();
  } finally {
    for (const s of spies) s.mockRestore();
  }
  return seen;
}
const total = (seen: Map<string, number>) => [...seen.values()].reduce((a, b) => a + b, 0);
const readsOf = (seen: Map<string, number>, table: string) => total(new Map([...seen].filter(([sql]) => new RegExp(`FROM ${table}\\b`).test(sql))));

describe('the household dated-items list', () => {
  it('says exactly what it said before it was made quicker, for everyone who asks', async () => {
    addHousehold(t.app);
    for (let n = 1; n <= 4; n++) addSet(t.app, n);
    const lines = (list: unknown[]) => list.map((item) => JSON.parse(JSON.stringify(item).replaceAll(t.admin.id, 'admin')));
    const { registry } = t.app;
    const answer = {
      everything: lines(registry.allAgenda(TODAY, day(400))),
      costs: lines(registry.allCosts()),
      display: lines(registry.allAgenda(TODAY, day(30), { role: 'display', memberId: null })).map((i) => i.id),
      adult: lines(registry.allAgenda(TODAY, day(30), { role: 'adult', memberId: 'm-beth' })).map((i) => i.id),
      child: lines(registry.allAgenda(TODAY, day(30), { role: 'child', memberId: 'm-dot' })).map((i) => i.id),
    };
    // The awkward cases really are in there.
    expect(answer.costs.filter((c) => c.privateTo).length).toBeGreaterThan(3);
    expect(answer.adult.some((id) => id.startsWith('to-buy:birthday-m-m-beth'))).toBe(false);
    expect(answer.display.some((id) => id.startsWith('to-buy:'))).toBe(false);
    const text = Object.entries(answer).map(([k, v]) => `${JSON.stringify(k)}: [\n${v.map((i) => JSON.stringify(i)).join(',\n')}\n]`);
    await expect(`{\n${text.join(',\n')}\n}\n`).toMatchFileSnapshot('./agenda-queries.expected.json');
  }, 30_000);

  it('asks the database the same number of questions however much is saved', () => {
    addHousehold(t.app);
    for (let n = 1; n <= 2; n++) addSet(t.app, n);
    const ask = () => void t.app.registry.allAgenda(TODAY, day(7), { role: 'display', memberId: null });
    ask(); // tidies the birthday that has gone, once
    const few = queriesDuring(t.app, ask);
    for (let n = 3; n <= 12; n++) addSet(t.app, n);
    const many = queriesDuring(t.app, ask);

    // Once for the occasions themselves, once more for what they cost (Money reads every area's costs).
    for (const table of ['occasions_people', 'occasions_gifts', 'occasions_budgets', 'occasions_items']) expect(readsOf(many, table), table).toBeLessThanOrEqual(2);
    expect([...many].filter(([sql, n]) => n > (few.get(sql) ?? 0))).toEqual([]);
    expect(total(many)).toBeLessThanOrEqual(90);
  }, 30_000);
});
