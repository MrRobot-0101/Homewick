import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, VehicleDetail, VehicleKeyDate } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { getRuntime } from '../notifications/service.js';
import { addMonths } from './dates.js';
import { vehiclesModule } from './index.js';
import { vehiclesState } from './state.js';

vi.mock('node:dns/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  return { ...original, lookup, default: { ...original, lookup } };
});

// The notifications module reads the real clock, so the dates here are worked out from it.
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const plusDays = (days: number): string => new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

let t: TestApp;
let robin: { member: { id: string }; cookie: string };
let kit: { member: { id: string }; cookie: string };

const as = async <T = any>(cookie: string, method: 'GET' | 'POST', url: string, body?: unknown) => {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
};
// This fixture tests car reminders and any linked renewal, not unrelated seasonal household reminders.
const feed = async (cookie: string) => (await as<AppNotification[]>(cookie, 'GET', '/api/notifications')).body.filter((n) => n.kind === 'vehicle' || n.kind === 'renewal');
const flush = async () => {
  getRuntime(t.app).flush();
  await getRuntime(t.app).idle();
};
const press = (cookie: string, id: string, action = 'done') => as(cookie, 'POST', '/api/notifications/act', { id, action });
const remind = async () => {
  await t.app.registry.sendDueReminders(new Date(`${TODAY}T10:00:00Z`));
  await getRuntime(t.app).idle();
};
const car = async (over: Record<string, unknown>) =>
  (await t.api<VehicleDetail>('POST', '/api/vehicles', { nickname: 'Polestar', registration: 'ab12 cde', make: 'Polestar', model: '2', year: 2023, fuel: 'electric', batteryKwh: 75, ...over })).body;
const dateOf = (v: VehicleDetail, kind: string) => v.keyDates.find((d) => d.kind === kind)!;
const fresh = async (v: VehicleDetail, kind: string) => dateOf((await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body, kind);

beforeEach(async () => {
  t = await createTestApp();
  vehiclesState(t.app).fetch = vi.fn(async () => {
    throw new TypeError('network is off in tests');
  });
  robin = await t.addMember({ name: 'Robin', role: 'adult' });
  kit = await t.addMember({ name: 'Kit', role: 'child' });
});
afterEach(() => t.close());

describe('a reminder for a car date', () => {
  it('has a "done" button for grown-ups on a date that is close, and none for a child', async () => {
    await car({ taxDue: plusDays(3) });
    await remind();
    const [mine] = await feed(robin.cookie);
    expect(mine).toMatchObject({ kind: 'vehicle', actions: ['done'] });
    expect(await feed(kit.cookie)).toEqual([]);
    expect((await press(kit.cookie, mine!.id)).status).toBe(404);
  });

  it('rolls the date once however many times it is pressed', async () => {
    const v = await car({ taxDue: plusDays(3) });
    await remind();
    const [mine] = await feed(robin.cookie);
    const all = await Promise.all([1, 2, 3].map(() => press(robin.cookie, mine!.id)));
    expect(all.map((a) => a.body.result).sort()).toEqual(['already', 'already', 'done']);
    expect((await fresh(v, 'tax')).dueDate).toBe(addMonths(plusDays(3), 12));
  });

  it('is already settled when someone else marked it done in the app', async () => {
    const v = await car({ taxDue: plusDays(3) });
    await remind();
    const [mine] = await feed(robin.cookie);
    await t.api('POST', `/api/vehicles/${v.id}/dates/${dateOf(v, 'tax').id}/done`, { dueDate: plusDays(3) });
    await flush();
    expect((await feed(robin.cookie))[0]!.outcome).toBeDefined();
    expect((await press(robin.cookie, mine!.id)).body.result).toBe('already');
    expect((await fresh(v, 'tax')).dueDate).toBe(addMonths(plusDays(3), 12));
  });

  it('never acts on a date that was changed after it was sent', async () => {
    const v = await car({ taxDue: plusDays(3) });
    await remind();
    const [mine] = await feed(robin.cookie);
    await t.api('PATCH', `/api/vehicles/${v.id}/dates/${dateOf(v, 'tax').id}`, { dueDate: plusDays(20) });
    await flush();
    expect((await feed(robin.cookie))[0]!.outcome).toBe('gone');
    expect((await press(robin.cookie, mine!.id)).body.result).toBe('already');
    expect((await fresh(v, 'tax')).dueDate).toBe(plusDays(20));
  });

  it('has no button for a service, which would switch off the mileage reminder', async () => {
    await car({});
    const v = (await t.api<VehicleDetail[]>('GET', '/api/vehicles')).body[0]!;
    await t.api('POST', `/api/vehicles/${v.id}/dates`, { kind: 'service', dueDate: plusDays(7), repeatMonths: 12 });
    await remind();
    const [mine] = await feed(robin.cookie);
    expect(mine).toBeDefined();
    expect(mine!.actions).toBeUndefined();
    expect((await press(robin.cookie, mine!.id)).status).toBe(409);
  });

  it('never acts on another car, when what the reminder was about has moved', async () => {
    const renewal = await t.api<{ id: string }>('POST', '/api/renewals', { title: 'Car tax', kind: 'car-tax', renewalDate: plusDays(3), remindDaysBefore: [3] });
    expect(renewal.status).toBeLessThan(300);
    const cars = [await car({ nickname: 'Alpha', taxDue: plusDays(3) }), await car({ nickname: 'Beta', registration: 'cd34 efg', taxDue: plusDays(3) })];
    await remind();
    // One car's reminder is kept together with the renewal, under what they share; the other car has its own.
    const aboutOf = (id: string) => (t.app.db.prepare('SELECT about_id FROM notifications WHERE id = ?').get(id) as { about_id: string }).about_id;
    const shared = (await feed(robin.cookie)).filter((n) => aboutOf(n.id).startsWith('subject:'));
    expect(shared).toHaveLength(1);
    const moved = cars.find((c) => shared[0]!.title.includes(c.nickname))!;
    const other = cars.find((c) => c !== moved)!;
    expect((await t.api('DELETE', `/api/renewals/${renewal.body.id}`)).status).toBeLessThan(300);
    await t.api('PATCH', `/api/vehicles/${moved.id}/dates/${dateOf(moved, 'tax').id}`, { dueDate: plusDays(40) });
    await flush();
    expect((await feed(robin.cookie)).find((n) => n.id === shared[0]!.id)!.actions).toBeUndefined();
    expect((await press(robin.cookie, shared[0]!.id)).body.result).not.toBe('done');
    expect((await fresh(other, 'tax')).dueDate).toBe(plusDays(3));
    expect((await fresh(moved, 'tax')).dueDate).toBe(plusDays(40));
  });

  it('has no button until the date is within a month', async () => {
    await car({});
    const v = (await t.api<VehicleDetail[]>('GET', '/api/vehicles')).body[0]!;
    await t.api('POST', `/api/vehicles/${v.id}/dates`, { kind: 'custom', title: 'Valet', dueDate: plusDays(45), repeatMonths: 12, remindDaysBefore: [45] });
    await remind();
    const [mine] = await feed(robin.cookie);
    expect(mine).toBeDefined();
    expect(mine!.actions).toBeUndefined();
  });
});

describe('a mileage reminder for a key date', () => {
  beforeEach(() => {
    vehiclesState(t.app).now = () => new Date('2026-12-07T18:00:00.000Z');
  });

  async function due() {
    const v = await car({});
    await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 12_000, date: '2026-06-01' });
    await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 15_660, date: '2026-12-01' });
    const service = (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${v.id}/dates`, { kind: 'service', dueDate: '2027-06-01', intervalMiles: 16_000, lastDoneMiles: 0, lastDoneDate: '2025-06-01' })).body;
    expect(await vehiclesModule(t.app).jobs.mileageReminders()).toBe(1);
    await getRuntime(t.app).idle();
    return { v, service };
  }

  it('has no button, and ends when the work is done', async () => {
    const { v, service } = await due();
    const [mine] = await feed(robin.cookie);
    expect(mine).toMatchObject({ kind: 'vehicle' });
    expect(mine!.actions).toBeUndefined();
    expect(mine!.outcome).toBeUndefined();
    await t.api('POST', `/api/vehicles/${v.id}/dates/${service.id}/done`, { miles: 15_900 });
    await flush();
    expect((await feed(robin.cookie))[0]!.outcome).toBe('done');
  });

  it('ends when its date is changed or removed, and stays for the child never', async () => {
    const { v, service } = await due();
    expect((await feed(robin.cookie))[0]!.outcome).toBeUndefined();
    await t.api('PATCH', `/api/vehicles/${v.id}/dates/${service.id}`, { dueDate: '2027-09-01' });
    await flush();
    expect((await feed(robin.cookie))[0]!.outcome).toBe('gone');
    expect(await feed(kit.cookie)).toEqual([]);
  });
});
