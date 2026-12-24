import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppNotification, HouseJob, MoveView } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { getRuntime } from '../notifications/service.js';
import { addMonths } from './common.js';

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
const feed = async (cookie: string) => (await as<AppNotification[]>(cookie, 'GET', '/api/notifications')).body.filter((n) => n.kind === 'house');
const flush = async () => {
  getRuntime(t.app).flush();
  await getRuntime(t.app).idle();
};
const press = (cookie: string, id: string, action = 'done') => as(cookie, 'POST', '/api/notifications/act', { id, action });
const remind = async () => {
  await t.app.registry.sendDueReminders(new Date(`${TODAY}T10:00:00Z`));
  await getRuntime(t.app).idle();
};
const job = async (over: Record<string, unknown> = {}) =>
  (await t.api<HouseJob>('POST', '/api/house/jobs', { templateKey: 'smoke-alarms', nextDue: plusDays(3), remindDaysBefore: [3], ...over })).body;
const jobNow = async (id: string) => (await t.api<HouseJob[]>('GET', '/api/house/jobs')).body.find((j) => j.id === id)!;

beforeEach(async () => {
  t = await createTestApp();
  robin = await t.addMember({ name: 'Robin', role: 'adult' });
  kit = await t.addMember({ name: 'Kit', role: 'child' });
});
afterEach(() => t.close());

describe('a reminder for an upkeep job', () => {
  it('has a "done" button for grown-ups when it is close, and none for a child', async () => {
    await job();
    await remind();
    const [mine] = await feed(robin.cookie);
    expect(mine).toMatchObject({ actions: ['done'] });
    expect(await feed(kit.cookie)).toEqual([]);
    expect((await press(kit.cookie, mine!.id)).status).toBe(404);
  });

  it('rolls the date on once, however many times it is pressed', async () => {
    const j = await job();
    await remind();
    const [mine] = await feed(robin.cookie);
    const all = await Promise.all([1, 2, 3].map(() => press(robin.cookie, mine!.id)));
    expect(all.map((a) => a.body.result).sort()).toEqual(['already', 'already', 'done']);
    const after = await jobNow(j.id);
    expect(after.history).toHaveLength(1);
    expect(after.nextDue).toBe(addMonths(TODAY, j.intervalMonths!));
  });

  it('is already settled when someone else did it in the app, and never rolls a second time', async () => {
    const j = await job();
    await remind();
    const [mine] = await feed(robin.cookie);
    await t.api('POST', `/api/house/jobs/${j.id}/done`, { cost: 12 });
    const rolled = (await jobNow(j.id)).nextDue;
    await flush();
    expect((await feed(robin.cookie))[0]!.outcome).toBeDefined();
    expect((await press(robin.cookie, mine!.id)).body.result).toBe('already');
    expect((await jobNow(j.id)).nextDue).toBe(rolled);
    expect((await jobNow(j.id)).history).toHaveLength(1);
  });

  it('never acts on a date that was changed after it was sent', async () => {
    const j = await job();
    await remind();
    const [mine] = await feed(robin.cookie);
    await t.api('PATCH', `/api/house/jobs/${j.id}`, { nextDue: plusDays(20) });
    await flush();
    expect((await feed(robin.cookie))[0]!.outcome).toBeDefined();
    expect((await press(robin.cookie, mine!.id)).body.result).toBe('already');
    const after = await jobNow(j.id);
    expect(after.nextDue).toBe(plusDays(20));
    expect(after.history).toHaveLength(0);
  });

  it('rejects a stale date at the shared function, so a second press cannot roll it twice', async () => {
    const j = await job();
    await remind();
    const [mine] = await feed(robin.cookie);
    expect((await press(robin.cookie, mine!.id)).body.result).toBe('done');
    // The notification is over, and the job is a year on: asking again changes nothing.
    expect((await press(robin.cookie, mine!.id)).body.result).toBe('already');
    expect((await jobNow(j.id)).history).toHaveLength(1);
  });

  it('has no button until the job is within a month', async () => {
    await job({ nextDue: plusDays(45), remindDaysBefore: [45] });
    await remind();
    const [mine] = await feed(robin.cookie);
    expect(mine).toBeDefined();
    expect(mine!.actions).toBeUndefined();
  });
});

describe('a reminder for a moving step', () => {
  async function stepDue() {
    const move = (await t.api<MoveView>('POST', '/api/house/moving', { kind: 'buying', offerDate: plusDays(-10), movingDay: plusDays(60), newAddress: '12 Elm Row, Larkmoor' })).body;
    const added = (await t.api<MoveView>('POST', `/api/house/moving/${move.id}/steps`, { title: 'Book the van', dueDate: plusDays(3), remindDaysBefore: [3] })).body;
    return { move, step: added.steps.find((s) => s.title === 'Book the van')! };
  }

  it('has a "done" button for grown-ups only, ticks the step once, and ends for everyone', async () => {
    const { step } = await stepDue();
    await remind();
    const [mine] = await feed(robin.cookie);
    expect(mine).toMatchObject({ actions: ['done'] });
    expect(await feed(kit.cookie)).toEqual([]);
    const all = await Promise.all([1, 2].map(() => press(robin.cookie, mine!.id)));
    expect(all.map((a) => a.body.result).sort()).toEqual(['already', 'done']);
    const after = (await t.api<{ move: MoveView }>('GET', '/api/house/moving')).body.move;
    expect(after.steps.find((s) => s.id === step.id)!.done).toBe(true);
  });

  it('goes when the step is ticked in the app or its date moves, and never acts on the new date', async () => {
    const { move, step } = await stepDue();
    await remind();
    const [mine] = await feed(robin.cookie);
    await t.api('PATCH', `/api/house/moving/${move.id}/steps/${step.id}`, { dueDate: plusDays(25) });
    await flush();
    expect((await feed(robin.cookie))[0]!.outcome).toBeDefined();
    expect((await press(robin.cookie, mine!.id)).body.result).toBe('already');
    const after = (await t.api<{ move: MoveView }>('GET', '/api/house/moving')).body.move;
    expect(after.steps.find((s) => s.id === step.id)).toMatchObject({ done: false, dueDate: plusDays(25) });
  });
});
