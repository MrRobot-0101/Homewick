/**
 * One bill kept in two areas — car insurance and MOT in Vehicles and in Renewals, the boiler service
 * in Our home and in Renewals: renewing it in one place moves the other on too (core/same-bill.ts).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { HouseJob, RenewalView, VehicleDetail, VehicleKeyDate } from '@homewick/shared';
import { createTestApp, type TestApp } from './helpers.js';

const day = (offset: number): string => {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const nextYear = (date: string): string => `${Number(date.slice(0, 4)) + 1}${date.slice(4)}`;

let t: TestApp;
afterEach(async () => t?.close());

async function car(nickname: string): Promise<VehicleDetail> {
  return (await t.api<VehicleDetail>('POST', '/api/vehicles', { nickname, registration: nickname === 'Octavia' ? 'AB12CDE' : 'XY65ZZZ', make: 'Skoda', model: 'Octavia', year: 2019, fuel: 'petrol' })).body;
}

describe('the same bill in two areas', () => {
  it('car insurance renewed in Vehicles moves the Renewals copy on, with the new price', async () => {
    t = await createTestApp({ edition: 'plus' });
    const v = await car('Octavia');
    const due = day(24);
    const ins = (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${v.id}/dates`, { kind: 'insurance', dueDate: due, cost: 486 })).body;
    const renewal = (await t.api<RenewalView>('POST', '/api/renewals', { kind: 'car-insurance', title: 'Car insurance — the Octavia', provider: 'Larkmoor Mutual', renewalDate: due, repeatMonths: 12, price: 486 })).body;

    expect((await t.api('POST', `/api/vehicles/${v.id}/dates/${ins.id}/done`, { cost: 520 })).status).toBe(200);
    const after = (await t.api<RenewalView>('GET', `/api/renewals/${renewal.id}`)).body;
    expect(after).toMatchObject({ renewalDate: nextYear(due), price: 520 });
    expect(after.history[0]).toMatchObject({ date: due });
    // Money now has one £520 a year, due next year — not £486 next month.
    const costs = (await t.api<{ label: string; nextDue: string | null; amount: number }[]>('GET', '/api/costs')).body.filter((c) => /insurance/i.test(c.label));
    expect(costs.every((c) => c.nextDue === null || c.nextDue === nextYear(due))).toBe(true);
  });

  it('an MOT renewed in Renewals moves the car’s MOT date on', async () => {
    t = await createTestApp({ edition: 'plus' });
    const v = await car('Octavia');
    const due = day(52);
    const mot = (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${v.id}/dates`, { kind: 'mot', dueDate: due, cost: 54.85 })).body;
    const renewal = (await t.api<RenewalView>('POST', '/api/renewals', { kind: 'mot', title: 'MOT — the Octavia', renewalDate: due, repeatMonths: 12, price: 54.85 })).body;
    expect((await t.api('POST', `/api/renewals/${renewal.id}/renewed`, { price: 50 })).status).toBe(200);
    const detail = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    expect(detail.keyDates.find((d) => d.id === mot.id)).toMatchObject({ dueDate: nextYear(due), cost: 50 });
  });

  it('two cars: only the one named in the renewal follows; a different bill never does', async () => {
    t = await createTestApp({ edition: 'plus' });
    const a = await car('Octavia');
    const b = await car('Niro');
    const due = day(30);
    const insA = (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${a.id}/dates`, { kind: 'insurance', dueDate: due, cost: 400 })).body;
    const insB = (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${b.id}/dates`, { kind: 'insurance', dueDate: due, cost: 300 })).body;
    const home = (await t.api<RenewalView>('POST', '/api/renewals', { kind: 'home-insurance', title: 'Home insurance', renewalDate: due, repeatMonths: 12, price: 250 })).body;
    const niro = (await t.api<RenewalView>('POST', '/api/renewals', { kind: 'car-insurance', title: 'Niro insurance', renewalDate: due, repeatMonths: 12, price: 300 })).body;
    await t.api('POST', `/api/renewals/${niro.id}/renewed`, {});
    const dates = async (id: string, dateId: string) => (await t.api<VehicleDetail>('GET', `/api/vehicles/${id}`)).body.keyDates.find((d) => d.id === dateId)!.dueDate;
    expect(await dates(b.id, insB.id)).toBe(nextYear(due));
    expect(await dates(a.id, insA.id)).toBe(due);
    expect((await t.api<RenewalView>('GET', `/api/renewals/${home.id}`)).body.renewalDate).toBe(due);
  });

  it('a renewal for one car leaves the other car’s date alone when that is the only one in Vehicles', async () => {
    t = await createTestApp({ edition: 'plus' });
    const a = await car('Octavia');
    await car('Niro');
    const niroDue = day(20);
    const octaviaDue = day(37);
    const insA = (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${a.id}/dates`, { kind: 'insurance', dueDate: octaviaDue, cost: 400 })).body;
    const niro = (await t.api<RenewalView>('POST', '/api/renewals', { kind: 'car-insurance', title: 'Niro insurance', renewalDate: niroDue, repeatMonths: 12, price: 300 })).body;
    await t.api('POST', `/api/renewals/${niro.id}/renewed`, { price: 320 });
    const kept = (await t.api<VehicleDetail>('GET', `/api/vehicles/${a.id}`)).body.keyDates.find((d) => d.id === insA.id);
    expect(kept).toMatchObject({ dueDate: octaviaDue, cost: 400 });
  });

  it('a car’s date stays put when another renewal is nearer to it', async () => {
    t = await createTestApp({ edition: 'plus' });
    const a = await car('Octavia');
    const due = day(20);
    const carDue = day(37);
    const ins = (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${a.id}/dates`, { kind: 'insurance', dueDate: carDue, cost: 400 })).body;
    const first = (await t.api<RenewalView>('POST', '/api/renewals', { kind: 'car-insurance', title: 'Van insurance', renewalDate: due, repeatMonths: 12, price: 300 })).body;
    await t.api('POST', '/api/renewals', { kind: 'car-insurance', title: 'Car insurance', renewalDate: carDue, repeatMonths: 12, price: 400 });
    await t.api('POST', `/api/renewals/${first.id}/renewed`, {});
    const kept = (await t.api<VehicleDetail>('GET', `/api/vehicles/${a.id}`)).body.keyDates.find((d) => d.id === ins.id);
    expect(kept).toMatchObject({ dueDate: carDue });
  });

  it('a date done in Vehicles leaves the other car’s renewal alone', async () => {
    t = await createTestApp({ edition: 'plus' });
    const a = await car('Octavia');
    await car('Niro');
    const due = day(20);
    const mot = (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${a.id}/dates`, { kind: 'mot', dueDate: due, cost: 55 })).body;
    const niroDue = day(30);
    const niro = (await t.api<RenewalView>('POST', '/api/renewals', { kind: 'mot', title: 'MOT — the Niro', renewalDate: niroDue, repeatMonths: 12, price: 50 })).body;
    expect((await t.api('POST', `/api/vehicles/${a.id}/dates/${mot.id}/done`, { cost: 60 })).status).toBe(200);
    expect((await t.api<RenewalView>('GET', `/api/renewals/${niro.id}`)).body).toMatchObject({ renewalDate: niroDue, price: 50 });
  });

  it('one car: a renewal a few days out from the car’s date still moves it on', async () => {
    t = await createTestApp({ edition: 'plus' });
    const a = await car('Octavia');
    const due = day(20);
    const ins = (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${a.id}/dates`, { kind: 'insurance', dueDate: day(24), cost: 400 })).body;
    const renewal = (await t.api<RenewalView>('POST', '/api/renewals', { kind: 'car-insurance', title: 'Car insurance', renewalDate: due, repeatMonths: 12, price: 400 })).body;
    await t.api('POST', `/api/renewals/${renewal.id}/renewed`, {});
    const moved = (await t.api<VehicleDetail>('GET', `/api/vehicles/${a.id}`)).body.keyDates.find((d) => d.id === ins.id);
    expect(moved).toMatchObject({ dueDate: nextYear(due) });
  });

  it('the boiler service done in Our home moves the Renewals copy on, and the other way round', async () => {
    t = await createTestApp({ edition: 'plus' });
    const due = day(17);
    const job = (await t.api<HouseJob>('POST', '/api/house/jobs', { templateKey: 'boiler-service', nextDue: due, intervalMonths: 12, typicalCost: 90 })).body;
    const renewal = (await t.api<RenewalView>('POST', '/api/renewals', { kind: 'boiler-service', title: 'Boiler service', renewalDate: due, repeatMonths: 12, price: 90 })).body;
    const done = (await t.api<HouseJob>('POST', `/api/house/jobs/${job.id}/done`, { cost: 95 })).body;
    expect(done.nextDue).not.toBe(due);
    const followed = (await t.api<RenewalView>('GET', `/api/renewals/${renewal.id}`)).body;
    expect(followed).toMatchObject({ renewalDate: done.nextDue, price: 95 });
    // Renewed in Renewals: the job moves on to the same date.
    const again = (await t.api<RenewalView>('POST', `/api/renewals/${renewal.id}/renewed`, {})).body;
    const jobAfter = (await t.api<HouseJob>('GET', `/api/house/jobs/${job.id}`)).body;
    expect(jobAfter.nextDue).toBe(again.renewalDate);
  });
});
