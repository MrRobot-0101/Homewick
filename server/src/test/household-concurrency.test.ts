/**
 * Scenario 9 — two grown-ups at once.
 *
 * Alex and Sam edit the same record within the same moment. Last write wins is the rule; what we check is
 * that nothing ELSE is lost (a PATCH of one field never undoes another person's change to a different
 * field), and say plainly where a whole list is replaced. Two "done" taps on the same thing must only count
 * once: Vehicles refuses the second with 409 when it carries the due date the screen showed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HouseJob, RenewalView, TripDetail, VehicleKeyDate } from '@homewick/shared';
import { as, family, ok, plus, today, type Family } from './scenario-kit.js';

/** The same day a year later (none of these dates is 29 February). */
const addMonths = (date: string, months: 12): string => `${Number(date.slice(0, 4)) + months / 12}${date.slice(4)}`;

let f: Family;
beforeEach(async () => {
  f = await family();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await f.t.close();
});

describe('scenario 9: two grown-ups at once', () => {
  it('a trip: different fields changed at the same moment are both kept', async () => {
    const { t, alex, sam } = f;
    const trip = await ok<TripDetail>(t, alex.cookie, 'POST', '/api/trips', { name: 'Cornwall', startDate: plus(30), endDate: plus(37) });
    await ok(t, alex.cookie, 'POST', `/api/trips/${trip.id}/calendar`);
    const [a, b] = await Promise.all([
      as(t, alex.cookie, 'PATCH', `/api/trips/${trip.id}`, { name: 'Cornwall (St Ives)', startDate: plus(31) }),
      as(t, sam.cookie, 'PATCH', `/api/trips/${trip.id}`, { notes: 'Book the surf lesson' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const after = await ok<TripDetail>(t, alex.cookie, 'GET', `/api/trips/${trip.id}`);
    expect({ name: after.name, startDate: after.startDate, notes: after.notes }).toEqual({ name: 'Cornwall (St Ives)', startDate: plus(31), notes: 'Book the surf lesson' });
    // The calendar event followed the dates.
    const event = await ok(t, alex.cookie, 'GET', `/api/events/${after.calendarEventId}`);
    expect(event.start.slice(0, 10)).toBe(plus(31));
  });

  it('a trip’s travellers are one list: two people adding someone at once — the last write replaces the list', async () => {
    const { t, alex, sam, jo, finn } = f;
    const trip = await ok<TripDetail>(t, alex.cookie, 'POST', '/api/trips', { name: 'Cornwall', startDate: plus(30), endDate: plus(37), memberIds: [alex.member.id, sam.member.id] });
    await Promise.all([
      as(t, alex.cookie, 'PATCH', `/api/trips/${trip.id}`, { memberIds: [alex.member.id, sam.member.id, jo.member.id] }),
      as(t, sam.cookie, 'PATCH', `/api/trips/${trip.id}`, { memberIds: [alex.member.id, sam.member.id, finn.member.id] }),
    ]);
    const after = await ok<TripDetail>(t, alex.cookie, 'GET', `/api/trips/${trip.id}`);
    // Expected under "last write wins": one of the two additions is lost (there is no add/remove operation).
    expect(after.memberIds.sort()).toEqual([alex.member.id, sam.member.id, finn.member.id].sort());
    expect(after.memberIds).not.toContain(jo.member.id);
  });

  it('a house job: different fields changed at the same moment are both kept', async () => {
    const { t, alex, sam } = f;
    const job = await ok<HouseJob>(t, alex.cookie, 'POST', '/api/house/jobs', { title: 'Gutters', intervalMonths: 12, nextDue: plus(10), typicalCost: 80 });
    await Promise.all([
      as(t, alex.cookie, 'PATCH', `/api/house/jobs/${job.id}`, { title: 'Clear the gutters' }),
      as(t, sam.cookie, 'PATCH', `/api/house/jobs/${job.id}`, { notes: 'Ladder is in the shed' }),
    ]);
    const after = await ok<HouseJob>(t, alex.cookie, 'GET', `/api/house/jobs/${job.id}`);
    expect({ title: after.title, notes: after.notes, typicalCost: after.typicalCost }).toEqual({ title: 'Clear the gutters', notes: 'Ladder is in the shed', typicalCost: 80 });
  });

  it('the Focus’s MOT marked done by both at once (with the due date on screen): only one counts, the other gets 409', async () => {
    const { t, alex, sam } = f;
    const car = await ok(t, alex.cookie, 'POST', '/api/vehicles', { nickname: 'Focus', registration: 'FO12 CUS', fuel: 'petrol' });
    const mot = await ok<VehicleKeyDate>(t, alex.cookie, 'POST', `/api/vehicles/${car.id}/dates`, { kind: 'mot', dueDate: plus(5), repeatMonths: 12, cost: 54.85 });
    const [a, b] = await Promise.all([
      as(t, alex.cookie, 'POST', `/api/vehicles/${car.id}/dates/${mot.id}/done`, { dueDate: plus(5), cost: 54.85 }),
      as(t, sam.cookie, 'POST', `/api/vehicles/${car.id}/dates/${mot.id}/done`, { dueDate: plus(5), cost: 54.85 }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const detail = await ok(t, alex.cookie, 'GET', `/api/vehicles/${car.id}`);
    const after = (detail.keyDates as VehicleKeyDate[]).find((d) => d.id === mot.id)!;
    expect(after.dueDate).toBe(addMonths(plus(5), 12));
    // A late tap that still carries the old due date is refused too.
    expect((await as(t, sam.cookie, 'POST', `/api/vehicles/${car.id}/dates/${mot.id}/done`, { dueDate: plus(5) })).status).toBe(409);
    // The guard is opt-in: a "done" without the due date on screen (Ember's tool, an old client) rolls it on again.
    const blind = await as<VehicleKeyDate>(t, sam.cookie, 'POST', `/api/vehicles/${car.id}/dates/${mot.id}/done`, {});
    expect(blind.status).toBe(200);
    expect(blind.body.dueDate).toBe(addMonths(addMonths(plus(5), 12), 12));
  });

  // Was a bug: two taps at once logged the same visit twice. The same visit within two minutes is now logged once.
  it('a house job marked done by both at once is logged once', async () => {
    const { t, alex, sam } = f;
    const job = await ok<HouseJob>(t, alex.cookie, 'POST', '/api/house/jobs', { title: 'Boiler service', intervalMonths: 12, nextDue: plus(3) });
    await Promise.all([
      as(t, alex.cookie, 'POST', `/api/house/jobs/${job.id}/done`, { cost: 95 }),
      as(t, sam.cookie, 'POST', `/api/house/jobs/${job.id}/done`, { cost: 95 }),
    ]);
    const after = await ok<HouseJob>(t, alex.cookie, 'GET', `/api/house/jobs/${job.id}`);
    expect(after.nextDue).toBe(addMonths(today(), 12)); // the dates are right either way…
    expect(after.history).toHaveLength(1); // …but the visit is logged twice
  });

  // Was a bug: two taps rolled the renewal on two years. The app now says which term it is renewing
  // (`renewing`), and a second tap for a term already rolled on changes nothing. Opt-in, like Vehicles' dueDate.
  it('a renewal marked renewed by both at once rolls on one year', async () => {
    const { t, alex, sam } = f;
    const r = await ok<RenewalView>(t, alex.cookie, 'POST', '/api/renewals', { kind: 'home-insurance', title: 'Home insurance', renewalDate: plus(5), repeatMonths: 12, price: 310 });
    await Promise.all([as(t, alex.cookie, 'POST', `/api/renewals/${r.id}/renewed`, { price: 320, renewing: plus(5) }), as(t, sam.cookie, 'POST', `/api/renewals/${r.id}/renewed`, { price: 320, renewing: plus(5) })]);
    const after = await ok<RenewalView>(t, alex.cookie, 'GET', `/api/renewals/${r.id}`);
    expect(after.renewalDate).toBe(addMonths(plus(5), 12));
    expect(after.history).toHaveLength(1);
  });

  it('a pet’s breakfast ticked by the wall display and a phone at once is fed once', async () => {
    const { t, alex, display } = f;
    const pet = await ok(t, alex.cookie, 'POST', '/api/pets', { name: 'Biscuit', species: 'dog' });
    const meal = await ok(t, alex.cookie, 'POST', `/api/pets/${pet.id}/meals`, { name: 'Breakfast', time: '07:30' });
    const [a, b] = await Promise.all([as(t, display, 'POST', `/api/pets/meals/${meal.id}/fed`, {}), as(t, alex.cookie, 'POST', `/api/pets/meals/${meal.id}/fed`, {})]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const feeding = JSON.stringify(await ok(t, alex.cookie, 'GET', '/api/pets/feeding'));
    const todayFeeds = (await ok(t, alex.cookie, 'GET', '/api/pets/today')) as { feeds?: { fed?: boolean }[] };
    expect(feeding.length).toBeGreaterThan(2);
    expect(JSON.stringify(todayFeeds).match(/"fedAt":"/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });
});
