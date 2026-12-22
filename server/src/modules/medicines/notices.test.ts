import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, Medicine, Member } from '@homewick/shared';

const push = vi.hoisted(() => ({
  sendNotification: vi.fn(async (..._args: unknown[]) => ({ statusCode: 201, body: '', headers: {} })),
  generateVAPIDKeys: vi.fn(() => ({ publicKey: `B${'k'.repeat(86)}`, privateKey: 'p'.repeat(43) })),
}));
vi.mock('web-push', () => ({ default: push, ...push }));

import { createTestApp, type TestApp } from '../../test/helpers.js';
import { subjectHandler } from '../../core/notification-subjects.js';
import { getRuntime } from '../notifications/service.js';
import { medicinesRuntime } from './index.js';

/** Winter, so local time is UTC. A Monday. */
const DAY = '2026-12-21';
const NEXT = '2026-12-22';
const clock = (time: string, day = DAY) => vi.setSystemTime(new Date(`${day}T${time}:00.000Z`));

type Who = { member: Member; cookie: string };
let t: TestApp;
let jamie: Who; // an adult
let pat: Who; // another adult, Jamie's carer
let sam: Who; // a child
let alex: { cookie: string; member: Member };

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
  await medicinesRuntime(t.app).runJobs();
  await rt().idle();
};
const feed = async (who: Who | { cookie: string }) => (await as<AppNotification[]>(who.cookie, 'GET', '/api/notifications')).body;
const press = (who: Who, id: string, action = 'taken') => as(who.cookie, 'POST', '/api/notifications/act', { id, action });
const add = async (who: Who, forWhom: Member, input: Record<string, unknown>) => {
  const res = await as<Medicine>(who.cookie, 'POST', `/api/medicines/people/${forWhom.id}/medicines`, { schedule: 'daily', times: ['08:00'], startDate: '2026-12-01', ...input });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const doses = (medicineId: string) => t.app.db.prepare(`SELECT * FROM medicines_doses WHERE medicine_id = ? AND status IN ('taken', 'skipped')`).all(medicineId) as { date: string; slot: string; status: string; logged_by: string; taken_at: string }[];
const stockOf = (id: string) => (t.app.db.prepare('SELECT stock FROM medicines WHERE id = ?').get(id) as { stock: number | null }).stock;
const aboutOf = (n: AppNotification) => t.app.db.prepare('SELECT about_type, about_id, about_date, about_slot FROM notifications WHERE id = ?').get(n.id) as { about_type: string; about_id: string; about_date: string; about_slot: string };
const titled = (list: AppNotification[], title: string) => list.filter((n) => n.title === title);

beforeEach(async () => {
  push.sendNotification.mockReset().mockResolvedValue({ statusCode: 201, body: '', headers: {} });
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${DAY}T07:00:00.000Z`) });
  t = await createTestApp();
  alex = { cookie: t.cookie, member: t.admin };
  jamie = await t.addMember({ name: 'Jamie', role: 'adult' });
  pat = await t.addMember({ name: 'Pat', role: 'adult' });
  sam = await t.addMember({ name: 'Sam', role: 'child' });
  await as(jamie.cookie, 'PUT', `/api/medicines/people/${jamie.member.id}/settings`, { carerIds: [pat.member.id] });
});
afterEach(async () => {
  vi.useRealTimers();
  await t.close();
});

describe('a reminder for one medicine', () => {
  it('has a Taken button that logs exactly that dose, as the person who pressed it, and ends for everyone', async () => {
    const med = await add(jamie, jamie.member, { name: 'Sertraline', stock: 10 });
    clock('08:00');
    await run();
    const [mine] = titled(await feed(jamie), "Time for Jamie's medicine");
    const [theirs] = titled(await feed(pat), "Time for Jamie's medicine");
    expect(aboutOf(mine!)).toEqual({ about_type: 'medicine-dose', about_id: med.id, about_date: DAY, about_slot: '08:00' });
    expect(mine!.actions).toEqual(['taken']);
    expect(theirs!.actions).toEqual(['taken']);

    clock('08:03');
    const res = await press(pat, theirs!.id);
    expect(res.body).toMatchObject({ result: 'done', notification: { outcome: 'done', doneBy: pat.member.id } });
    expect(doses(med.id)).toMatchObject([{ date: DAY, slot: '08:00', status: 'taken', logged_by: pat.member.id, taken_at: `${DAY}T08:03:00.000Z` }]);
    expect(stockOf(med.id)).toBe(9);
    // Jamie's own copy goes too, and pressing it changes nothing.
    expect((await feed(jamie)).find((n) => n.id === mine!.id)).toMatchObject({ outcome: 'done', doneBy: pat.member.id });
    expect((await press(jamie, mine!.id)).body.result).toBe('already');
    expect(doses(med.id)).toHaveLength(1);
    expect(stockOf(med.id)).toBe(9);
  });

  it('is logged once when two carers press at the same moment', async () => {
    const med = await add(jamie, jamie.member, { name: 'Sertraline', stock: 10 });
    clock('08:00');
    await run();
    const [mine] = titled(await feed(jamie), "Time for Jamie's medicine");
    const [theirs] = titled(await feed(pat), "Time for Jamie's medicine");
    const both = await Promise.all([press(jamie, mine!.id), press(pat, theirs!.id)]);
    expect(both.map((r) => r.body.result).sort()).toEqual(['already', 'done']);
    expect(doses(med.id)).toHaveLength(1);
    expect(stockOf(med.id)).toBe(9);
  });

  it('is out of date after midnight, and nothing is logged for the new day', async () => {
    const med = await add(jamie, jamie.member, { name: 'Sertraline' });
    clock('08:00');
    await run();
    const [mine] = titled(await feed(jamie), "Time for Jamie's medicine");
    clock('00:05', NEXT);
    const res = await press(jamie, mine!.id);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('out_of_date');
    expect(doses(med.id)).toEqual([]);
    await flush();
    expect((await feed(jamie)).find((n) => n.id === mine!.id)).toMatchObject({ outcome: 'expired' });
  });

  it('never logs a stored day that is not today, even if the notification machinery were bypassed', async () => {
    const med = await add(jamie, jamie.member, { name: 'Sertraline' });
    clock('08:10', NEXT);
    const req = { auth: { role: 'adult', memberId: jamie.member.id, sessionId: 's' } } as never;
    const handler = subjectHandler(t.app, 'medicine-dose')!;
    await expect(Promise.resolve(handler.act!(req, { type: 'medicine-dose', id: med.id, date: DAY, slot: '08:00' }, 'taken'))).rejects.toMatchObject({ code: 'out_of_date' });
    expect(doses(med.id)).toEqual([]);
    // The same person on the right day is fine.
    await handler.act!(req, { type: 'medicine-dose', id: med.id, date: NEXT, slot: '08:00' }, 'taken');
    expect(doses(med.id)).toMatchObject([{ date: NEXT, slot: '08:00' }]);
  });

  it('loses its button, and refuses a late press, once a second medicine is due at the same time', async () => {
    const a = await add(jamie, jamie.member, { name: 'Sertraline', stock: 10 });
    clock('08:00');
    await run();
    const [mine] = titled(await feed(jamie), "Time for Jamie's medicine");
    expect(mine!.actions).toEqual(['taken']);
    const b = await add(jamie, jamie.member, { name: 'Vitamin D', stock: 10 });
    await flush();
    const now = (await feed(jamie)).find((n) => n.id === mine!.id)!;
    expect(now.actions).toBeUndefined();
    expect(now.outcome).toBeUndefined();
    const res = await press(jamie, mine!.id);
    expect(res).toMatchObject({ status: 409, body: { error: 'no_action' } });
    expect(doses(a.id)).toEqual([]);
    expect(doses(b.id)).toEqual([]);
  });

  it('is replaced by the follow-up, which keeps the button; the earlier one ends as replaced', async () => {
    const med = await add(jamie, jamie.member, { name: 'Sertraline' });
    clock('08:00');
    await run();
    clock('08:30');
    await run();
    const list = await feed(jamie);
    const due = titled(list, "Time for Jamie's medicine")[0]!;
    const late = titled(list, "A medicine hasn't been logged yet")[0]!;
    expect(due).toMatchObject({ outcome: 'replaced' });
    expect(due.actions).toBeUndefined();
    expect(late.actions).toEqual(['taken']);
    expect(aboutOf(late)).toEqual(aboutOf(due));
    expect((await press(jamie, late.id)).body.result).toBe('done');
    expect(doses(med.id)).toHaveLength(1);
  });

  it('still ends properly when the follow-up is about something else because a second medicine joined', async () => {
    const a = await add(jamie, jamie.member, { name: 'Sertraline' });
    clock('08:00');
    await run();
    const b = await add(jamie, jamie.member, { name: 'Vitamin D' });
    clock('08:30');
    await run();
    const list = await feed(jamie);
    const due = titled(list, "Time for Jamie's medicine")[0]!;
    const late = titled(list, "A medicine hasn't been logged yet")[0]!;
    expect(aboutOf(due).about_type).toBe('medicine-dose');
    expect(aboutOf(late).about_type).toBe('medicine-slot');
    expect(due.outcome).toBeUndefined();
    expect(late.actions).toBeUndefined();
    // The first is logged in the app: the first notice ends, the follow-up (about both) is still waiting for the second.
    expect((await as(jamie.cookie, 'POST', `/api/medicines/${a.id}/log`, { time: '08:00' })).status).toBe(200);
    await flush();
    let now = await feed(jamie);
    expect(now.find((n) => n.id === due.id)).toMatchObject({ outcome: 'done', doneBy: jamie.member.id });
    expect(now.find((n) => n.id === late.id)!.outcome).toBeUndefined();
    expect((await as(jamie.cookie, 'POST', `/api/medicines/${b.id}/log`, { time: '08:00' })).status).toBe(200);
    await flush();
    now = await feed(jamie);
    expect(now.find((n) => n.id === late.id)).toMatchObject({ outcome: 'done', doneBy: jamie.member.id });
  });

  it('stays gone when the dose is undone and an old notification is pressed', async () => {
    const med = await add(jamie, jamie.member, { name: 'Sertraline', stock: 10 });
    clock('08:00');
    await run();
    const [mine] = titled(await feed(jamie), "Time for Jamie's medicine");
    const logged = await as<Medicine>(jamie.cookie, 'POST', `/api/medicines/${med.id}/log`, { time: '08:00' });
    await flush();
    expect((await feed(jamie)).find((n) => n.id === mine!.id)).toMatchObject({ outcome: 'done' });
    clock('08:05');
    expect((await as(jamie.cookie, 'POST', `/api/medicines/logs/${logged.body.recentLogs[0]!.id}/undo`)).status).toBe(200);
    await flush();
    expect(doses(med.id)).toEqual([]);
    // The notification that ended is not a way to log the dose again, and nothing is recorded by pressing it: it opens the app.
    expect((await press(jamie, mine!.id)).status).toBe(409);
    expect(doses(med.id)).toEqual([]);
    expect(stockOf(med.id)).toBe(10);
  });

  it('logs nothing and goes when the medicine stops being taken today before the press', async () => {
    const med = await add(jamie, jamie.member, { name: 'Sertraline' });
    clock('08:00');
    await run();
    const [mine] = titled(await feed(jamie), "Time for Jamie's medicine");
    // Moved to Wednesdays only, without the notice hearing of it yet: not a day it is taken.
    t.app.db.prepare('UPDATE medicines SET weekdays = ? WHERE id = ?').run(JSON.stringify([3]), med.id);
    expect((await press(jamie, mine!.id)).body.result).toBe('already');
    expect(doses(med.id)).toEqual([]);
    await flush();
    expect((await feed(jamie)).find((n) => n.id === mine!.id)).toMatchObject({ outcome: 'gone' });
  });
});

describe('who gets the button', () => {
  it('is not offered to a child who may not log, and is once a grown-up allows it', async () => {
    const med = await add(jamie, sam.member, { name: 'Montelukast', times: ['19:00'] });
    clock('19:00');
    await run();
    const kids = titled(await feed(sam), "Time for Sam's medicine");
    const adults = titled(await feed(pat), "Time for Sam's medicine");
    expect(kids[0]!.actions).toBeUndefined();
    expect(adults[0]!.actions).toEqual(['taken']);
    expect(await press(sam, kids[0]!.id)).toMatchObject({ status: 409, body: { error: 'no_action' } });
    expect(doses(med.id)).toEqual([]);

    await as(jamie.cookie, 'PUT', `/api/medicines/people/${sam.member.id}/settings`, { childMayLog: true });
    const [allowed] = titled(await feed(sam), "Time for Sam's medicine");
    expect(allowed!.actions).toEqual(['taken']);
    expect((await press(sam, allowed!.id)).body.result).toBe('done');
    expect(doses(med.id)).toMatchObject([{ logged_by: sam.member.id }]);
  });

  it('is not offered to a carer who is not a grown-up in the family any more', async () => {
    await add(jamie, jamie.member, { name: 'Sertraline' });
    clock('08:00');
    await run();
    const [theirs] = titled(await feed(pat), "Time for Jamie's medicine");
    await as(jamie.cookie, 'PUT', `/api/medicines/people/${jamie.member.id}/settings`, { carerIds: [] });
    await flush();
    expect((await feed(pat)).find((n) => n.id === theirs!.id)).toMatchObject({ outcome: 'gone' });
    // Pressing what has gone does nothing at all.
    expect((await press(pat, theirs!.id)).body.result).toBe('already');
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM medicines_doses').get()).toEqual({ n: 0 });
  });
});

describe('a reminder for several medicines at one time', () => {
  it('has no button, and ends only when every one is logged', async () => {
    const a = await add(jamie, jamie.member, { name: 'Sertraline' });
    const b = await add(jamie, jamie.member, { name: 'Vitamin D' });
    clock('08:00');
    await run();
    const [mine] = titled(await feed(jamie), "Time for Jamie's medicine");
    expect(aboutOf(mine!)).toEqual({ about_type: 'medicine-slot', about_id: jamie.member.id, about_date: DAY, about_slot: '08:00' });
    expect(mine!.actions).toBeUndefined();
    expect((await press(jamie, mine!.id)).status).toBe(409);

    await as(jamie.cookie, 'POST', `/api/medicines/${a.id}/log`, { time: '08:00', status: 'skipped' });
    await flush();
    expect((await feed(jamie)).find((n) => n.id === mine!.id)!.outcome).toBeUndefined();
    await as(jamie.cookie, 'POST', `/api/medicines/${b.id}/log`, { time: '08:00' });
    await flush();
    expect((await feed(jamie)).find((n) => n.id === mine!.id)).toMatchObject({ outcome: 'done', doneBy: jamie.member.id });
  });

  it('goes when the medicines are paused or deleted', async () => {
    const a = await add(jamie, jamie.member, { name: 'Sertraline' });
    const b = await add(jamie, jamie.member, { name: 'Vitamin D' });
    clock('08:00');
    await run();
    const [mine] = titled(await feed(jamie), "Time for Jamie's medicine");
    await as(jamie.cookie, 'PATCH', `/api/medicines/${a.id}`, { active: false });
    await flush();
    expect((await feed(jamie)).find((n) => n.id === mine!.id)!.outcome).toBeUndefined();
    await as(jamie.cookie, 'DELETE', `/api/medicines/${b.id}`);
    await flush();
    expect((await feed(jamie)).find((n) => n.id === mine!.id)).toMatchObject({ outcome: 'gone' });
  });
});

describe('names', () => {
  it('keeps the name off the notification, its push and its button when the person has not allowed it', async () => {
    await add(jamie, jamie.member, { name: 'Sertraline' });
    await as(jamie.cookie, 'POST', '/api/push/subscriptions', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/jamie', expirationTime: null, keys: { p256dh: 'p-jamie', auth: 'a-jamie' } } });
    clock('08:00');
    await run();
    const list = await feed(jamie);
    expect(JSON.stringify(list)).not.toContain('Sertraline');
    expect(list[0]!.actions).toEqual(['taken']);
    const sent = push.sendNotification.mock.calls.map(([, payload]) => String(payload));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.join('')).not.toContain('Sertraline');
    expect(JSON.parse(sent[0]!).actions).toEqual(['taken']);
  });
});

describe('running low', () => {
  const low = async () => {
    const med = await add(jamie, jamie.member, { name: 'Sertraline', stock: 4, lowStockAt: 3 });
    clock('08:00');
    await as(jamie.cookie, 'POST', `/api/medicines/${med.id}/log`, { time: '08:00' });
    await flush();
    const [n] = titled(await feed(jamie), 'A medicine is running low');
    return { med, n: n! };
  };

  it('has no button and goes once the stock is back above the line', async () => {
    const { med, n } = await low();
    expect(aboutOf(n)).toMatchObject({ about_type: 'medicine-stock', about_id: med.id });
    expect(n.actions).toBeUndefined();
    expect((await press(jamie, n.id, 'done')).status).toBe(409);
    await as(jamie.cookie, 'POST', `/api/medicines/${med.id}/refill`, { add: 2 });
    await flush();
    expect((await feed(jamie)).find((x) => x.id === n.id)).toMatchObject({ outcome: 'done' });
  });

  it('goes when the medicine is paused, and when it is deleted', async () => {
    const one = await low();
    await as(jamie.cookie, 'PATCH', `/api/medicines/${one.med.id}`, { active: false });
    await flush();
    expect((await feed(jamie)).find((x) => x.id === one.n.id)).toMatchObject({ outcome: 'gone' });

    const med = await add(jamie, jamie.member, { name: 'Vitamin D', times: ['09:00'], stock: 3, lowStockAt: 3 });
    clock('09:00');
    await as(jamie.cookie, 'POST', `/api/medicines/${med.id}/log`, { time: '09:00' });
    await flush();
    const two = titled(await feed(jamie), 'A medicine is running low').find((x) => aboutOf(x).about_id === med.id)!;
    await as(jamie.cookie, 'DELETE', `/api/medicines/${med.id}`);
    await flush();
    expect((await feed(jamie)).find((x) => x.id === two.id)).toMatchObject({ outcome: 'gone' });
  });
});
