import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, Member, Pet, PetAppointment, PetFeed, PetMeal, PetMedication } from '@homewick/shared';

const push = vi.hoisted(() => ({
  sendNotification: vi.fn(async (..._args: unknown[]) => ({ statusCode: 201, body: '', headers: {} })),
  generateVAPIDKeys: vi.fn(() => ({ publicKey: `B${'k'.repeat(86)}`, privateKey: 'p'.repeat(43) })),
}));
vi.mock('web-push', () => ({ default: push, ...push }));

import { createTestApp, type TestApp } from '../../test/helpers.js';
import { getRuntime } from '../notifications/service.js';
import { petsRuntime } from './index.js';

/** Winter, so local time is UTC. A Monday. */
const DAY = '2026-12-21';
const NEXT = '2026-12-22';
const clock = (time: string, day = DAY) => vi.setSystemTime(new Date(`${day}T${time}:00.000Z`));

type Who = { member: Member; cookie: string };
let t: TestApp;
let jamie: Who; // an adult
let pat: Who; // another adult
let kit: Who; // a child
let alex: Who;

async function as<T = any>(cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}
const rt = () => getRuntime(t.app);
const flush = async () => {
  rt().flush();
  await rt().idle();
};
const run = async () => {
  await petsRuntime(t.app).runJobs();
  await rt().idle();
};
const feed = async (who: Who) => (await as<AppNotification[]>(who.cookie, 'GET', '/api/notifications')).body;
const press = (who: Who, id: string, action: string) => as(who.cookie, 'POST', '/api/notifications/act', { id, action });
const aboutOf = (n: AppNotification) => t.app.db.prepare('SELECT about_type, about_id, about_date, about_slot, expires_at FROM notifications WHERE id = ?').get(n.id) as { about_type: string; about_id: string; about_date: string; about_slot: string; expires_at: string | null };
const mine = async (who: Who, title: RegExp | string) => (await feed(who)).filter((n) => (typeof title === 'string' ? n.title === title : title.test(n.title)));
const state = async (who: Who, id: string) => (await feed(who)).find((n) => n.id === id)!;

const pet = async (name: string, over: Record<string, unknown> = {}) => (await as<Pet>(t.cookie, 'POST', '/api/pets', { name, species: 'dog', ...over })).body;
const meal = async (p: Pet, time = '08:00') => (await as<PetMeal>(t.cookie, 'POST', `/api/pets/${p.id}/meals`, { name: 'Breakfast', time })).body;
const medicine = async (p: Pet, over: Record<string, unknown> = {}) => {
  const res = await as<PetMedication>(t.cookie, 'POST', `/api/pets/${p.id}/medications`, { name: 'Pain relief', dose: '1 tablet', schedule: 'daily', times: ['08:00'], startDate: '2026-12-01', ...over });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const feedRows = (mealId: string) => t.app.db.prepare('SELECT * FROM pets_feeds WHERE meal_id = ?').all(mealId) as { date: string; fed_by: string }[];
const doseRows = (medId: string) => t.app.db.prepare(`SELECT * FROM pets_doses WHERE med_id = ? AND status = 'given' ORDER BY given_at`).all(medId) as { id: string; date: string; slot: string; slot_time: string | null; given_by: string; given_at: string }[];

beforeEach(async () => {
  push.sendNotification.mockReset().mockResolvedValue({ statusCode: 201, body: '', headers: {} });
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${DAY}T07:00:00.000Z`) });
  t = await createTestApp();
  alex = { cookie: t.cookie, member: t.admin };
  jamie = await t.addMember({ name: 'Jamie', role: 'adult' });
  pat = await t.addMember({ name: 'Pat', role: 'adult' });
  kit = await t.addMember({ name: 'Kit', role: 'child' });
});
afterEach(async () => {
  vi.useRealTimers();
  await t.close();
});

describe('a meal that has not been marked as fed', () => {
  it('has a Fed button for whoever may tick it, and does it for that day as the person who pressed it', async () => {
    const biscuit = await pet('Biscuit');
    const rex = await pet('Rex', { childrenCan: { feed: false } });
    const m1 = await meal(biscuit);
    const m2 = await meal(rex);
    clock('08:30');
    await run();
    const [adults] = await mine(jamie, /Biscuit been fed/);
    const [kids] = await mine(kit, /Biscuit been fed/);
    const [kidsRex] = await mine(kit, /Rex been fed/);
    const [adultsRex] = await mine(jamie, /Rex been fed/);
    expect(aboutOf(adults!)).toMatchObject({ about_type: 'pet-meal', about_id: m1.id, about_date: DAY, about_slot: null });
    expect(adults!.actions).toEqual(['fed']);
    expect(kids!.actions).toEqual(['fed']);
    expect(adultsRex!.actions).toEqual(['fed']);
    // A child the pet does not allow to tick sees the notice, not the button.
    expect(kidsRex!.actions).toBeUndefined();
    expect(await press(kit, kidsRex!.id, 'fed')).toMatchObject({ status: 409, body: { error: 'no_action' } });
    expect(feedRows(m2.id)).toEqual([]);

    clock('08:40');
    const res = await press(kit, kids!.id, 'fed');
    expect(res.body).toMatchObject({ result: 'done', notification: { outcome: 'done', doneBy: kit.member.id } });
    expect(feedRows(m1.id)).toMatchObject([{ date: DAY, fed_by: kit.member.id }]);
    expect(await state(jamie, adults!.id)).toMatchObject({ outcome: 'done', doneBy: kit.member.id });
    expect(await state(alex, (await mine(alex, /Biscuit been fed/))[0]!.id)).toMatchObject({ outcome: 'done' });
    // Rex's is untouched.
    expect((await state(jamie, adultsRex!.id)).outcome).toBeUndefined();
  });

  it('is ticked once when two people press at the same moment', async () => {
    const m = await meal(await pet('Biscuit'));
    clock('08:30');
    await run();
    const [a] = await mine(jamie, /been fed/);
    const [b] = await mine(pat, /been fed/);
    const both = await Promise.all([press(jamie, a!.id, 'fed'), press(pat, b!.id, 'fed')]);
    expect(both.map((r) => r.body.result).sort()).toEqual(['already', 'done']);
    expect(feedRows(m.id)).toHaveLength(1);
  });

  it('is out of date after midnight, and ticks nothing for the new day', async () => {
    const m = await meal(await pet('Biscuit'));
    clock('08:30');
    await run();
    const [a] = await mine(jamie, /been fed/);
    expect(aboutOf(a!).expires_at).toBe(`${NEXT}T00:00:00.000Z`);
    clock('00:10', NEXT);
    const res = await press(jamie, a!.id, 'fed');
    expect(res).toMatchObject({ status: 409, body: { error: 'out_of_date' } });
    expect(feedRows(m.id)).toEqual([]);
    await flush();
    expect(await state(jamie, a!.id)).toMatchObject({ outcome: 'expired' });
  });

  it('goes when it is ticked in the app, by someone else, or the meal is paused; an undo does not bring it back', async () => {
    const biscuit = await pet('Biscuit');
    const m = await meal(biscuit);
    const m2 = await meal(biscuit, '08:10');
    clock('08:45');
    await run();
    const [a] = await mine(jamie, /been fed/).then((l) => l.filter((n) => n.body.includes('(08:00)')));
    const [b] = await mine(jamie, /been fed/).then((l) => l.filter((n) => n.body.includes('(08:10)')));
    await as(pat.cookie, 'POST', `/api/pets/meals/${m.id}/fed`, {});
    await flush();
    expect(await state(jamie, a!.id)).toMatchObject({ outcome: 'done', doneBy: pat.member.id });
    await as(pat.cookie, 'DELETE', `/api/pets/meals/${m.id}/fed?date=${DAY}`);
    await flush();
    expect(feedRows(m.id)).toEqual([]);
    // The old notification is not a way to tick it again.
    expect((await press(jamie, a!.id, 'fed')).body.result).toBe('already');
    expect(feedRows(m.id)).toEqual([]);

    await as(t.cookie, 'PATCH', `/api/pets/meals/${m2.id}`, { active: false });
    await flush();
    expect(await state(jamie, b!.id)).toMatchObject({ outcome: 'gone' });
  });

  it('reaches a wall display without a button', async () => {
    await meal(await pet('Biscuit'));
    const display = await t.pairDisplay('Kitchen');
    expect((await as(display.cookie, 'POST', '/api/push/subscriptions', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/wall', expirationTime: null, keys: { p256dh: 'p-wall', auth: 'a-wall' } } })).status).toBeLessThan(300);
    await as(jamie.cookie, 'POST', '/api/push/subscriptions', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/jamie', expirationTime: null, keys: { p256dh: 'p-jamie', auth: 'a-jamie' } } });
    clock('08:30');
    await run();
    const by = Object.fromEntries(push.sendNotification.mock.calls.map(([sub, payload]) => [(sub as { endpoint: string }).endpoint.split('/').pop()!, JSON.parse(String(payload)) as { actions?: string[] }]));
    expect(by.jamie!.actions).toEqual(['fed']);
    expect(by.wall).toBeDefined();
    expect(by.wall!.actions).toBeUndefined();
  });
});

describe('a timed dose', () => {
  const setup = async (over: Record<string, unknown> = {}, petOver: Record<string, unknown> = {}) => {
    const biscuit = await pet('Biscuit', petOver);
    const med = await medicine(biscuit, { giverId: jamie.member.id, stock: 10, ...over });
    return { biscuit, med };
  };

  it('has a Given button for that time and day only, and never the next dose', async () => {
    const { med } = await setup({ times: ['08:00', '12:00'] });
    clock('08:05');
    await run();
    const [mineN] = await mine(jamie, /Time for Biscuit's Pain relief/);
    expect(aboutOf(mineN!)).toMatchObject({ about_type: 'pet-dose', about_id: med.id, about_date: DAY, about_slot: '08:00', expires_at: `${NEXT}T00:00:00.000Z` });
    expect(mineN!.actions).toEqual(['given']);
    // Only the usual giver was told.
    expect(await mine(pat, /Time for Biscuit's/)).toEqual([]);

    clock('08:07');
    expect((await press(jamie, mineN!.id, 'given')).body).toMatchObject({ result: 'done', notification: { outcome: 'done', doneBy: jamie.member.id } });
    expect(doseRows(med.id)).toMatchObject([{ date: DAY, slot: '08:00', slot_time: '08:00', given_by: jamie.member.id, given_at: `${DAY}T08:07:00.000Z` }]);
    // Pressing it again, or an old one, does not give the 12:00 dose.
    expect((await press(jamie, mineN!.id, 'given')).body.result).toBe('already');
    expect(doseRows(med.id)).toHaveLength(1);
  });

  it('is replaced by the late notice, which goes to every grown-up; giving it ends both', async () => {
    const { med } = await setup();
    clock('08:05');
    await run();
    clock('09:05');
    await run();
    const due = (await mine(jamie, /Time for Biscuit's/))[0]!;
    const late = (await mine(jamie, /has not been marked/))[0]!;
    expect(due).toMatchObject({ outcome: 'replaced' });
    expect(late.actions).toEqual(['given']);
    expect(aboutOf(late)).toMatchObject({ about_type: 'pet-dose', about_id: med.id, about_slot: '08:00' });
    const [patLate] = await mine(pat, /has not been marked/);
    expect(patLate!.actions).toEqual(['given']);
    expect((await press(pat, patLate!.id, 'given')).body.result).toBe('done');
    expect(await state(jamie, late.id)).toMatchObject({ outcome: 'done', doneBy: pat.member.id });
    expect(doseRows(med.id)).toMatchObject([{ given_by: pat.member.id, given_at: `${DAY}T09:05:00.000Z` }]);
  });

  it('is given once when two grown-ups press at the same moment', async () => {
    const { med } = await setup({ giverId: null });
    clock('08:05');
    await run();
    const [a] = await mine(jamie, /Time for Biscuit's/);
    const [b] = await mine(pat, /Time for Biscuit's/);
    const both = await Promise.all([press(jamie, a!.id, 'given'), press(pat, b!.id, 'given')]);
    expect(both.map((r) => r.body.result).sort()).toEqual(['already', 'done']);
    expect(doseRows(med.id)).toHaveLength(1);
    expect(await mine(kit, /Time for Biscuit's/)).toEqual([]);
  });

  it('is not offered to a child unless a grown-up has named them for this pet', async () => {
    const { med } = await setup({ giverId: kit.member.id }, { childrenCan: { medicate: false } });
    clock('08:05');
    await run();
    const [kids] = await mine(kit, /Time for Biscuit's/);
    expect(kids!.actions).toBeUndefined();
    expect(await press(kit, kids!.id, 'given')).toMatchObject({ status: 409, body: { error: 'no_action' } });
    expect(doseRows(med.id)).toEqual([]);

    await as(t.cookie, 'PATCH', `/api/pets/${(await as<Pet[]>(t.cookie, 'GET', '/api/pets')).body[0]!.id}`, { childrenCan: { medicate: true, medicateIds: [kit.member.id] } });
    expect((await feed(kit)).find((n) => n.id === kids!.id)!.actions).toEqual(['given']);
    expect((await press(kit, kids!.id, 'given')).body.result).toBe('done');
    expect(doseRows(med.id)).toMatchObject([{ given_by: kit.member.id }]);
  });

  it('has no button when the quantity has to be asked for', async () => {
    const { med } = await setup({ maxPerDose: 2, unit: 'tablet' });
    clock('08:05');
    await run();
    const [n] = await mine(jamie, /Time for Biscuit's/);
    expect(n!.actions).toBeUndefined();
    expect((await press(jamie, n!.id, 'given')).status).toBe(409);
    expect(doseRows(med.id)).toEqual([]);
  });

  it('is refused by the vet’s limits, and stays waiting with its button', async () => {
    const { med } = await setup({ times: ['08:00', '08:30'], minHoursBetween: 4 });
    clock('08:00');
    // The first is given in the app at 08:00.
    expect((await as(jamie.cookie, 'POST', `/api/pets/medications/${med.id}/given`, { time: '08:00', date: DAY })).status).toBe(200);
    clock('08:35');
    await run();
    const [n] = await mine(jamie, /Time for Biscuit's/);
    expect(aboutOf(n!)).toMatchObject({ about_slot: '08:30' });
    expect(n!.actions).toEqual(['given']);
    const res = await press(jamie, n!.id, 'given');
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.message).toContain('needs 4 hours between doses');
    expect(doseRows(med.id)).toHaveLength(1);
    await flush();
    expect(await state(jamie, n!.id)).toMatchObject({ actions: ['given'], read: false });
    expect((await state(jamie, n!.id)).outcome).toBeUndefined();
  });

  it('is out of date after midnight, and gives nothing on the new day', async () => {
    const { med } = await setup();
    clock('23:30');
    await as(t.cookie, 'PATCH', `/api/pets/medications/${med.id}`, { times: ['23:00'] });
    await run();
    const [n] = await mine(jamie, /Time for Biscuit's/);
    expect(aboutOf(n!).about_slot).toBe('23:00');
    clock('00:02', NEXT);
    expect(await press(jamie, n!.id, 'given')).toMatchObject({ status: 409, body: { error: 'out_of_date' } });
    expect(doseRows(med.id)).toEqual([]);
  });

  it('does not come back when the dose is taken back, and an old press gives nothing', async () => {
    const { med } = await setup();
    clock('08:05');
    await run();
    const [n] = await mine(jamie, /Time for Biscuit's/);
    const given = await as<PetMedication>(pat.cookie, 'POST', `/api/pets/medications/${med.id}/given`, { time: '08:00', date: DAY });
    await flush();
    expect(await state(jamie, n!.id)).toMatchObject({ outcome: 'done', doneBy: pat.member.id });
    const dose = doseRows(med.id)[0]!;
    expect(given.status).toBe(200);
    expect((await as(pat.cookie, 'DELETE', `/api/pets/doses/${dose.id}`)).status).toBe(200);
    await flush();
    expect((await press(jamie, n!.id, 'given')).body.result).toBe('already');
    expect(doseRows(med.id)).toEqual([]);
  });

  it('goes when the medicine is stopped or its times change', async () => {
    const { med } = await setup({ times: ['08:00', '12:00'] });
    clock('08:05');
    await run();
    const [n] = await mine(jamie, /Time for Biscuit's/);
    await as(t.cookie, 'PATCH', `/api/pets/medications/${med.id}`, { times: ['12:00'] });
    await flush();
    expect(await state(jamie, n!.id)).toMatchObject({ outcome: 'gone' });
  });
});

describe('a dose by the date (flea, worming)', () => {
  const setup = async (over: Record<string, unknown> = {}) => {
    const biscuit = await pet('Biscuit');
    const med = await medicine(biscuit, { name: 'Flea treatment', schedule: 'every-n-days', intervalDays: 30, times: [], startDate: '2026-12-10', giverId: jamie.member.id, ...over });
    return { biscuit, med };
  };

  it('has a Given button that records today, and ends once the due date moves on', async () => {
    const { med } = await setup();
    clock('09:05');
    await run();
    const [n] = await mine(jamie, /is overdue/);
    expect(aboutOf(n!)).toMatchObject({ about_type: 'pet-overdue', about_id: med.id, about_date: '2026-12-10', about_slot: null, expires_at: null });
    expect(n!.actions).toEqual(['given']);
    expect((await press(jamie, n!.id, 'given')).body.result).toBe('done');
    expect(doseRows(med.id)).toMatchObject([{ date: DAY, slot: '', given_by: jamie.member.id }]);
    expect((await press(jamie, n!.id, 'given')).body.result).toBe('already');
    expect(doseRows(med.id)).toHaveLength(1);
  });

  it('goes when someone gives it in the app', async () => {
    const { med } = await setup();
    clock('09:05');
    await run();
    const [n] = await mine(jamie, /is overdue/);
    await as(pat.cookie, 'POST', `/api/pets/medications/${med.id}/given`, {});
    await flush();
    expect(await state(jamie, n!.id)).toMatchObject({ outcome: 'done', doneBy: pat.member.id });
  });

  it('has no button when the amount has to be asked for', async () => {
    await setup({ maxPerDose: 1 });
    clock('09:05');
    await run();
    expect((await mine(jamie, /is overdue/))[0]!.actions).toBeUndefined();
  });
});

describe('walks', () => {
  it('is about the walker’s turn for every dog, has no button, and goes when all are walked', async () => {
    const biscuit = await pet('Biscuit');
    const rex = await pet('Rex');
    for (const p of [biscuit, rex]) await as(t.cookie, 'PUT', `/api/pets/${p.id}/walks/rota`, { entries: [{ weekday: 1, slotId: 'morning', memberId: jamie.member.id }] });
    clock('07:20');
    await run();
    const [n] = await mine(jamie, '🐾 Walk time soon');
    expect(aboutOf(n!)).toMatchObject({ about_type: 'pet-walk', about_id: 'morning', about_date: DAY, about_slot: jamie.member.id, expires_at: `${NEXT}T00:00:00.000Z` });
    expect(n!.actions).toBeUndefined();
    expect((await press(jamie, n!.id, 'done')).status).toBe(409);

    await as(pat.cookie, 'POST', `/api/pets/${biscuit.id}/walks`, { slotId: 'morning', date: DAY });
    await flush();
    expect((await state(jamie, n!.id)).outcome).toBeUndefined();
    await as(pat.cookie, 'POST', `/api/pets/${rex.id}/walks`, { slotId: 'morning', date: DAY });
    await flush();
    expect(await state(jamie, n!.id)).toMatchObject({ outcome: 'done', doneBy: pat.member.id });
  });

  it('goes when the walk is handed to someone else, and the new walker is told about it', async () => {
    const biscuit = await pet('Biscuit');
    await as(t.cookie, 'PUT', `/api/pets/${biscuit.id}/walks/rota`, { entries: [{ weekday: 1, slotId: 'morning', memberId: jamie.member.id }] });
    clock('07:20');
    await run();
    const [n] = await mine(jamie, '🐾 Walk time soon');
    expect((await as(jamie.cookie, 'POST', `/api/pets/${biscuit.id}/walks/swap`, { date: DAY, slotId: 'morning', memberId: pat.member.id })).status).toBe(200);
    await flush();
    expect(await state(jamie, n!.id)).toMatchObject({ outcome: 'gone' });
    const [swap] = await mine(pat, /You're walking Biscuit today/);
    expect(aboutOf(swap!)).toMatchObject({ about_type: 'pet-walk', about_id: 'morning', about_date: DAY, about_slot: pat.member.id });
    expect(swap!.actions).toBeUndefined();
    expect((await swap!.outcome) ?? null).toBeNull();
    await as(pat.cookie, 'POST', `/api/pets/${biscuit.id}/walks`, { slotId: 'morning', date: DAY });
    await flush();
    expect(await state(pat, swap!.id)).toMatchObject({ outcome: 'done', doneBy: pat.member.id });
  });

  it('is out of date at the end of the day', async () => {
    const biscuit = await pet('Biscuit');
    await as(t.cookie, 'PUT', `/api/pets/${biscuit.id}/walks/rota`, { entries: [{ weekday: 1, slotId: 'morning', memberId: jamie.member.id }] });
    clock('07:20');
    await run();
    const [n] = await mine(jamie, '🐾 Walk time soon');
    clock('00:01', NEXT);
    await flush();
    expect(await state(jamie, n!.id)).toMatchObject({ outcome: 'expired' });
  });
});

describe('running low', () => {
  it('has no button, and goes once the stock is back above the line, or the medicine stops', async () => {
    const biscuit = await pet('Biscuit');
    const med = await medicine(biscuit, { stock: 4, lowStockAt: 3 });
    clock('08:00');
    await as(jamie.cookie, 'POST', `/api/pets/medications/${med.id}/given`, { time: '08:00', date: DAY });
    await flush();
    const [n] = await mine(pat, /Running low on Pain relief/);
    expect(aboutOf(n!)).toMatchObject({ about_type: 'pet-stock', about_id: med.id });
    expect(n!.actions).toBeUndefined();
    expect(await mine(kit, /Running low/)).toEqual([]);
    await as(t.cookie, 'PATCH', `/api/pets/medications/${med.id}`, { stock: 20 });
    await flush();
    expect(await state(pat, n!.id)).toMatchObject({ outcome: 'done' });

    const other = await medicine(biscuit, { name: 'Joint chew', times: ['09:00'], stock: 3, lowStockAt: 2 });
    clock('09:00');
    await as(jamie.cookie, 'POST', `/api/pets/medications/${other.id}/given`, { time: '09:00', date: DAY });
    await flush();
    const [m] = await mine(pat, /Running low on Joint chew/);
    await as(t.cookie, 'DELETE', `/api/pets/medications/${other.id}`);
    await flush();
    expect(await state(pat, m!.id)).toMatchObject({ outcome: 'gone' });
  });
});

describe('buttons on the household agenda', () => {
  const remind = async (time: string) => {
    clock(time);
    await t.app.registry.sendDueReminders(new Date(`${DAY}T${time}:00.000Z`));
    await rt().idle();
  };

  it('offers Given for a date-based dose on the day it is due, and records today', async () => {
    const biscuit = await pet('Biscuit');
    const med = await medicine(biscuit, { name: 'Worming tablet', schedule: 'every-n-days', intervalDays: 90, times: [], startDate: DAY, giverId: jamie.member.id });
    await remind('09:00');
    const [n] = await mine(jamie, /Worming tablet/);
    expect(n, JSON.stringify((await feed(jamie)).map((x) => x.title))).toBeDefined();
    expect(n!.actions).toEqual(['given']);
    expect(await mine(kit, /Worming/)).toEqual([]);
    expect((await press(jamie, n!.id, 'given')).body.result).toBe('done');
    expect(doseRows(med.id)).toMatchObject([{ date: DAY, given_by: jamie.member.id }]);
    expect((await press(jamie, n!.id, 'given')).body.result).toBe('already');
    expect(doseRows(med.id)).toHaveLength(1);
  });

  it('offers Done for a vet visit on its day (not the day before, not before a timed visit), as a grown-up only', async () => {
    const biscuit = await pet('Biscuit');
    const visit = (await as<PetAppointment>(t.cookie, 'POST', `/api/pets/${biscuit.id}/appointments`, { date: DAY, time: '15:00', reason: 'Check-up' })).body;
    const tomorrow = (await as<PetAppointment>(t.cookie, 'POST', `/api/pets/${biscuit.id}/appointments`, { date: NEXT, reason: 'Booster' })).body;
    await remind('09:00');
    const all = await mine(jamie, /at the vet/);
    expect(all.length).toBe(2);
    // Neither: one is tomorrow, the other has not happened yet.
    expect(all.every((n) => !n.actions)).toBe(true);
    clock('15:30');
    await flush();
    const later = await mine(jamie, /at the vet/);
    expect(later.map((n) => n.actions)).toContainEqual(['done']);
    const today = later.find((n) => n.actions)!;
    expect(await mine(kit, /at the vet/)).toSatisfy((l: AppNotification[]) => l.every((n) => !n.actions));
    expect((await press(jamie, today.id, 'done')).body.result).toBe('done');
    const done = (id: string) => (t.app.db.prepare('SELECT done FROM pets_appointments WHERE id = ?').get(id) as { done: number }).done;
    expect([done(visit.id), done(tomorrow.id)]).toEqual([1, 0]);
  });
});
