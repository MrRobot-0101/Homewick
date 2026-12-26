import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, List, ListItem } from '@homewick/shared';

const push = vi.hoisted(() => ({
  sendNotification: vi.fn(async (..._args: unknown[]) => ({ statusCode: 201, body: '', headers: {} })),
  generateVAPIDKeys: vi.fn(() => ({ publicKey: `B${'k'.repeat(86)}`, privateKey: 'p'.repeat(43) })),
}));
vi.mock('web-push', () => ({ default: push, ...push }));

import { createTestApp, type TestApp } from '../../test/helpers.js';
import { getRuntime } from '../notifications/service.js';

let t: TestApp;
let todo: List;
let kate: { member: { id: string }; cookie: string };
let sam: { member: { id: string }; cookie: string };

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
const as = async <T = any>(cookie: string, method: Method, url: string, body?: unknown) => {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
};
const feed = async (cookie: string) => (await as<AppNotification[]>(cookie, 'GET', '/api/notifications')).body;
const act = (cookie: string, id: string, action = 'done') => as(cookie, 'POST', '/api/notifications/act', { id, action });
/** Let the areas' news be looked at without waiting for the clock. */
const flush = async () => {
  const rt = getRuntime(t.app);
  rt.flush();
  await rt.idle();
};
const settle = () => getRuntime(t.app).idle();
const give = async (input: Record<string, unknown>) => {
  const res = await as<ListItem>(kate.cookie, 'POST', `/api/lists/${todo.id}/items`, { text: 'Fix the gate', assigneeId: sam.member.id, ...input });
  expect(res.status).toBe(200);
  await settle();
  return res.body;
};

beforeEach(async () => {
  push.sendNotification.mockReset().mockResolvedValue({ statusCode: 201, body: '', headers: {} });
  t = await createTestApp();
  todo = ((await t.api<List[]>('GET', '/api/lists')).body).find((l) => l.type === 'todo')!;
  kate = await t.addMember({ name: 'Kate', role: 'adult' } as never);
  sam = await t.addMember({ name: 'Sam', role: 'adult' } as never);
});
afterEach(() => t.close());

describe('"Kate gave you a job"', () => {
  it('has a done button that ticks the item as the person who pressed it', async () => {
    const item = await give({});
    const [note] = await feed(sam.cookie);
    expect(note!.title).toBe('Kate gave you a job: Fix the gate');
    expect(note!.actions).toEqual(['done']);
    // Nobody else was told.
    expect(await feed(kate.cookie)).toEqual([]);

    expect((await act(sam.cookie, note!.id)).body).toMatchObject({ result: 'done', notification: { outcome: 'done', doneBy: sam.member.id } });
    const after = (await as<{ items: ListItem[] }>(sam.cookie, 'GET', `/api/lists/${todo.id}`)).body.items.find((i) => i.id === item.id)!;
    expect(after).toMatchObject({ done: true, doneBy: sam.member.id });
    // Pressing it again is a success, not a second tick.
    expect((await act(sam.cookie, note!.id)).body).toMatchObject({ result: 'already' });
  });

  it('goes when it is ticked in the app, by anyone', async () => {
    const item = await give({});
    await as(kate.cookie, 'PATCH', `/api/lists/${todo.id}/items/${item.id}`, { done: true });
    await flush();
    expect((await feed(sam.cookie))[0]).toMatchObject({ outcome: 'done', doneBy: kate.member.id });
  });

  it('goes when its list is put away', async () => {
    await give({});
    await as(kate.cookie, 'PATCH', `/api/lists/${todo.id}`, { archived: true });
    await flush();
    expect((await feed(sam.cookie))[0]).toMatchObject({ outcome: 'gone' });
  });

  it('goes when the item is deleted or handed to someone else', async () => {
    const one = await give({ text: 'One' });
    const two = await give({ text: 'Two' });
    await as(kate.cookie, 'DELETE', `/api/lists/${todo.id}/items/${one.id}`);
    await as(kate.cookie, 'PATCH', `/api/lists/${todo.id}/items/${two.id}`, { assigneeId: kate.member.id });
    await flush();
    const mine = await feed(sam.cookie);
    expect(mine.map((n) => n.outcome)).toEqual(['gone', 'gone']);
    // The button of a job that has gone is refused rather than ticking something that is no longer theirs.
    expect((await act(sam.cookie, mine[0]!.id)).body).toMatchObject({ result: 'already' });
    const after = (await as<{ items: ListItem[] }>(sam.cookie, 'GET', `/api/lists/${todo.id}`)).body.items.find((i) => i.id === two.id)!;
    expect(after.done).toBe(false);
  });

  it('tells them again when the job is handed back to them', async () => {
    const item = await give({});
    const url = `/api/lists/${todo.id}/items/${item.id}`;
    await as(kate.cookie, 'PATCH', url, { assigneeId: kate.member.id });
    await flush();
    await as(kate.cookie, 'PATCH', url, { assigneeId: sam.member.id });
    await settle();
    const mine = await feed(sam.cookie);
    expect(mine.map((n) => [n.title, n.outcome])).toEqual([
      ['Kate gave you a job: Fix the gate', undefined],
      ['Kate gave you a job: Fix the gate', 'gone'],
    ]);
  });

  it('stays open when the item is only edited', async () => {
    const item = await give({});
    await as(kate.cookie, 'PATCH', `/api/lists/${todo.id}/items/${item.id}`, { text: 'Fix the back gate', dueDate: '2030-01-01' });
    await flush();
    expect((await feed(sam.cookie))[0]!.outcome).toBeUndefined();
  });

  it('has no button on the news that things were added', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      await as(kate.cookie, 'POST', `/api/lists/${todo.id}/items`, { text: 'Milk' });
      await vi.advanceTimersByTimeAsync(21_000);
    } finally {
      vi.useRealTimers();
    }
    await settle();
    const [news] = await feed(sam.cookie);
    expect(news!.title).toBe('Kate added 1 thing to To-do');
    expect(news!.actions).toBeUndefined();
  });
});

describe('the reminder for a dated job', () => {
  const today = () => new Date().toISOString().slice(0, 10);
  const at = () => new Date(`${today()}T12:00:00Z`);

  it('has a done button for the person it is for, and the same code ticks the item', async () => {
    const item = await give({ text: 'Paint the shed', dueDate: today() });
    await t.app.registry.sendDueReminders(at());
    await settle();
    const reminder = (await feed(sam.cookie)).find((n) => n.title.includes('Paint the shed') && !n.title.includes('gave you'))!;
    expect(reminder.actions).toEqual(['done']);
    expect((await act(sam.cookie, reminder.id)).body).toMatchObject({ result: 'done', notification: { outcome: 'done', doneBy: sam.member.id } });
    const after = (await as<{ items: ListItem[] }>(sam.cookie, 'GET', `/api/lists/${todo.id}`)).body.items.find((i) => i.id === item.id)!;
    expect(after).toMatchObject({ done: true, doneBy: sam.member.id });
    // The "gave you a job" notification for the same item has gone too.
    await flush();
    // Other agenda reminders (such as Christmas) can be sent on the same day.
    const jobNotices = (await feed(sam.cookie)).filter((n) => n.title.includes('Paint the shed'));
    expect(jobNotices).toHaveLength(2);
    expect(jobNotices.map((n) => n.outcome)).toEqual(['done', 'done']);
  });
});
