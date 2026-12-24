import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppNotification, RenewalView } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { getRuntime } from '../notifications/service.js';
import { runDailyReminders } from './index.js';
import { renewalsState } from './state.js';

// Sunday 6 December 2026, 10:00 in London (GMT).
const TODAY = '2026-12-06';
const plusDays = (days: number): string => new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

let t: TestApp;
let robin: { member: { id: string }; cookie: string };
let kit: { member: { id: string }; cookie: string };

const as = async <T = any>(cookie: string, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
};
const feed = async (cookie: string) => (await as<AppNotification[]>(cookie, 'GET', '/api/notifications')).body;
const flush = async () => {
  getRuntime(t.app).flush();
  await getRuntime(t.app).idle();
};
const add = async (input: Record<string, unknown>) => (await t.api<RenewalView>('POST', '/api/renewals', { kind: 'broadband', title: 'Broadband', ...input })).body;
const remind = async () => {
  renewalsState(t.app).now = () => new Date(`${TODAY}T10:00:00.000Z`);
  await runDailyReminders(t.app);
  await getRuntime(t.app).idle();
};
const renewal = async (id: string) => (await t.api<RenewalView>('GET', `/api/renewals/${id}`)).body;

beforeEach(async () => {
  t = await createTestApp();
  robin = await t.addMember({ name: 'Robin', role: 'adult' });
  kit = await t.addMember({ name: 'Kit', role: 'child' });
});
afterEach(() => t.close());

describe('a renewal countdown notice', () => {
  it('has a "renewed" button for grown-ups once it is within a month, and none for a child', async () => {
    const r = await add({ renewalDate: plusDays(7), remindDaysBefore: [7] });
    await remind();
    const [mine] = await feed(robin.cookie);
    expect(mine).toMatchObject({ kind: 'renewal', actions: ['renewed'] });
    expect(await feed(kit.cookie)).toEqual([]);
    // A child cannot press someone else's notice either.
    expect((await as(kit.cookie, 'POST', '/api/notifications/act', { id: mine!.id, action: 'renewed' })).status).toBe(404);
    expect((await renewal(r.id)).renewalDate).toBe(r.renewalDate);
  });

  it('offers no button while the date is more than a month away', async () => {
    await add({ renewalDate: plusDays(45), remindDaysBefore: [45] });
    await remind();
    const [mine] = await feed(robin.cookie);
    expect(mine).toBeDefined();
    expect(mine!.actions).toBeUndefined();
  });

  it('rolls the date once, however many times it is pressed', async () => {
    const r = await add({ renewalDate: plusDays(7), remindDaysBefore: [7] });
    await remind();
    const [mine] = await feed(robin.cookie);
    const all = await Promise.all([1, 2, 3].map(() => as(robin.cookie, 'POST', '/api/notifications/act', { id: mine!.id, action: 'renewed' })));
    expect(all.map((a) => a.body.result).sort()).toEqual(['already', 'already', 'done']);
    const after = await renewal(r.id);
    expect(after.renewalDate).toBe(plusDays(7 + 365));
    expect(after.history).toHaveLength(1);
    expect((await feed(t.cookie))[0]).toMatchObject({ outcome: 'done' });
  });

  it('is already settled when someone else renewed it in the app', async () => {
    const r = await add({ renewalDate: plusDays(7), remindDaysBefore: [7] });
    await remind();
    const [mine] = await feed(robin.cookie);
    await t.api('POST', `/api/renewals/${r.id}/renewed`, { renewing: r.renewalDate });
    await flush();
    expect((await feed(robin.cookie))[0]!.outcome).toBe('gone');
    const res = await as(robin.cookie, 'POST', '/api/notifications/act', { id: mine!.id, action: 'renewed' });
    expect(res.body.result).toBe('already');
    expect((await renewal(r.id)).history).toHaveLength(1);
  });

  it('goes quietly when the date is changed or the renewal is archived or deleted, and never acts on the new date', async () => {
    const changed = await add({ renewalDate: plusDays(7), remindDaysBefore: [7] });
    const archived = await add({ title: 'Phone', kind: 'mobile', renewalDate: plusDays(7), remindDaysBefore: [7] });
    const deleted = await add({ title: 'TV', kind: 'subscription', renewalDate: plusDays(7), remindDaysBefore: [7] });
    await remind();
    expect(await feed(robin.cookie)).toHaveLength(3);
    await t.api('PATCH', `/api/renewals/${changed.id}`, { renewalDate: plusDays(20) });
    await t.api('PATCH', `/api/renewals/${archived.id}`, { archived: true });
    await t.api('DELETE', `/api/renewals/${deleted.id}`);
    await flush();
    const ended = await feed(robin.cookie);
    expect(ended.map((n) => n.outcome)).toEqual(['gone', 'gone', 'gone']);
    const stale = ended.find((n) => n.title.startsWith('Broadband'))!;
    expect((await as(robin.cookie, 'POST', '/api/notifications/act', { id: stale.id, action: 'renewed' })).body.result).toBe('already');
    expect((await renewal(changed.id)).renewalDate).toBe(plusDays(20));
  });

  it('is replaced by the later stage of the same renewal', async () => {
    await add({ renewalDate: plusDays(7), remindDaysBefore: [14, 7] });
    renewalsState(t.app).now = () => new Date(`${TODAY}T10:00:00.000Z`);
    await t.app.services.notify!.send({ kind: 'renewal', title: 'Broadband renews in 14 days', body: '', url: '/renewals', memberIds: [robin.member.id], about: { type: 'renewal', id: (await t.api<RenewalView[]>('GET', '/api/renewals')).body[0]!.id, date: plusDays(7) } });
    await remind();
    const live = (await feed(robin.cookie)).filter((n) => !n.outcome);
    expect(live).toHaveLength(1);
    expect(live[0]!.title).not.toBe('Broadband renews in 14 days');
  });
});
