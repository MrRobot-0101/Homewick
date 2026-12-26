/**
 * Request ids (core/idempotency.ts): a change the offline outbox sends twice is applied once, and
 * requests without an id behave exactly as before.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPLAYED_HEADER, REQUEST_ID_KEEP_DAYS, type Chore, type List, type ListItem, type ListWithItems } from '@homewick/shared';
import { createTestApp, type TestApp } from '../test/helpers.js';
import { KEEP_PER_OWNER, pruneRequestLog } from './idempotency.js';
import { localDate } from './util.js';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
const ID_A = 'req-aaaaaaaaaaaaaaaa';
const ID_B = 'req-bbbbbbbbbbbbbbbb';

describe('request ids', () => {
  let t: TestApp;
  let todo: List;

  beforeEach(async () => {
    t = await createTestApp();
    todo = (await t.api<List[]>('GET', '/api/lists')).body.find((l) => l.type === 'todo')!;
  });
  afterEach(async () => {
    await t.close();
  });

  const send = async (method: Method, url: string, body?: unknown, opts: { id?: string; cookie?: string; legacy?: boolean } = {}) => {
    const headers: Record<string, string> = { cookie: opts.cookie ?? t.cookie };
    if (opts.id) headers[opts.legacy ? 'x-hearth-request-id' : 'x-homewick-request-id'] = opts.id;
    const res = await t.app.inject({ method, url, headers, ...(body !== undefined && { payload: body as object }) });
    let parsed: any;
    try {
      parsed = res.json();
    } catch {
      parsed = res.body;
    }
    return { status: res.statusCode, body: parsed, replayed: res.headers[REPLAYED_HEADER.toLowerCase()] === '1' };
  };
  const items = async () => (await t.api<ListWithItems>('GET', `/api/lists/${todo.id}`)).body.items;

  it('applies a repeated add once and answers the repeat with the first answer', async () => {
    const first = await send('POST', `/api/lists/${todo.id}/items`, { text: 'Post the parcel' }, { id: ID_A });
    expect(first.status).toBe(200);
    expect(first.replayed).toBe(false);
    const again = await send('POST', `/api/lists/${todo.id}/items`, { text: 'Post the parcel' }, { id: ID_A });
    expect(again.status).toBe(200);
    expect(again.replayed).toBe(true);
    expect((again.body as ListItem).id).toBe((first.body as ListItem).id);
    expect((await items()).filter((i) => i.text === 'Post the parcel')).toHaveLength(1);
  });

  it('reads the header under its name from before 0.8.7 too (a change queued by an older web app)', async () => {
    const first = await send('POST', `/api/lists/${todo.id}/items`, { text: 'Queued before the update' }, { id: ID_A, legacy: true });
    expect(first.status).toBe(200);
    const again = await send('POST', `/api/lists/${todo.id}/items`, { text: 'Queued before the update' }, { id: ID_A });
    expect(again.replayed).toBe(true);
    expect((await items()).filter((i) => i.text === 'Queued before the update')).toHaveLength(1);
  });

  it('leaves requests without an id alone, and treats a new id as a new change', async () => {
    await send('POST', `/api/lists/${todo.id}/items`, { text: 'Water plants' });
    await send('POST', `/api/lists/${todo.id}/items`, { text: 'Water plants' });
    await send('POST', `/api/lists/${todo.id}/items`, { text: 'Water plants' }, { id: ID_A });
    await send('POST', `/api/lists/${todo.id}/items`, { text: 'Water plants' }, { id: ID_B });
    expect((await items()).filter((i) => i.text === 'Water plants')).toHaveLength(4);
  });

  it('does not let a replayed tick undo a later change', async () => {
    const item = (await send('POST', `/api/lists/${todo.id}/items`, { text: 'Book dentist' })).body as ListItem;
    const url = `/api/lists/${todo.id}/items/${item.id}`;
    expect((await send('PATCH', url, { done: true }, { id: ID_A })).status).toBe(200);
    await send('PATCH', url, { done: false }, { id: ID_B });
    // The first tick arrives again (say, a retry after a time-out): it is answered, not applied.
    const replay = await send('PATCH', url, { done: true }, { id: ID_A });
    expect(replay.replayed).toBe(true);
    expect((await items()).find((i) => i.id === item.id)!.done).toBe(false);
  });

  it('remembers ticks and un-ticks of chores and DELETE requests too', async () => {
    const chore = (await t.api<Chore>('POST', '/api/chores', { title: 'Feed the fish', startDate: '2026-01-01', rrule: 'FREQ=DAILY' })).body;
    const url = `/api/chores/${chore.id}/complete`;
    const day = localDate('Europe/London'); // only today and a short while back can be ticked
    expect((await send('POST', url, { date: day }, { id: ID_A })).status).toBe(200);
    expect((await send('DELETE', `${url}?date=${day}`, undefined, { id: ID_B })).status).toBe(200);
    const replayTick = await send('POST', url, { date: day }, { id: ID_A });
    expect(replayTick.replayed).toBe(true);
    const schedule = (await t.api('GET', `/api/chores/schedule?from=${day}&to=${day}`)).body as { done: boolean }[];
    expect(schedule[0].done).toBe(false);
    expect((await send('DELETE', `${url}?date=${day}`, undefined, { id: ID_B })).replayed).toBe(true);
  });

  it('refuses an id that was used by someone else or for a different change', async () => {
    const sam = await t.addMember({ name: 'Sam' });
    await send('POST', `/api/lists/${todo.id}/items`, { text: 'Bins out' }, { id: ID_A });
    const other = await send('POST', `/api/lists/${todo.id}/items`, { text: 'Bins out' }, { id: ID_A, cookie: sam.cookie });
    expect(other.status).toBe(422);
    expect(other.body.error).toBe('request_id_reused');
    const elsewhere = await send('PATCH', `/api/lists/${todo.id}`, { name: 'Jobs' }, { id: ID_A });
    expect(elsewhere.status).toBe(422);
    expect((await items()).filter((i) => i.text === 'Bins out')).toHaveLength(1);
  });

  it('does not remember refused requests, so they can be tried again', async () => {
    const missing = await send('POST', '/api/lists/nope/items', { text: 'Milk' }, { id: ID_A });
    expect(missing.status).toBe(404);
    const invalid = await send('POST', `/api/lists/${todo.id}/items`, { text: '' }, { id: ID_B });
    expect(invalid.status).toBe(400);
    const fixed = await send('POST', `/api/lists/${todo.id}/items`, { text: '' }, { id: ID_B });
    expect(fixed.replayed).toBe(false);
  });

  it('never stores answers from addresses the outbox does not use', async () => {
    const first = await send('POST', '/api/chores', { title: 'Water plants', startDate: '2026-01-01', rrule: 'FREQ=WEEKLY' }, { id: ID_A });
    expect(first.status).toBeLessThan(300);
    const again = await send('POST', '/api/chores', { title: 'Water plants', startDate: '2026-01-01', rrule: 'FREQ=WEEKLY' }, { id: ID_A });
    expect(again.replayed).toBe(false);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM request_log').get()).toEqual({ n: 0 });
  });

  it('checks the id is well formed, and ignores it on reads', async () => {
    const bad = await send('POST', `/api/lists/${todo.id}/items`, { text: 'Milk' }, { id: 'short' });
    expect(bad.status).toBe(400);
    expect((await items()).some((i) => i.text === 'Milk')).toBe(false);
    const read = await send('GET', `/api/lists/${todo.id}`, undefined, { id: 'short' });
    expect(read.status).toBe(200);
  });

  it('still asks who is signing in before replaying anything', async () => {
    await send('POST', `/api/lists/${todo.id}/items`, { text: 'Secret santa' }, { id: ID_A });
    const res = await t.app.inject({ method: 'POST', url: `/api/lists/${todo.id}/items`, headers: { 'x-homewick-request-id': ID_A }, payload: { text: 'Secret santa' } });
    expect(res.statusCode).toBe(401);
  });

  it('works for a wall display, scoped to its own session', async () => {
    const cookie = (await t.pairDisplay('Hall')).cookie;
    const item = (await send('POST', `/api/lists/${todo.id}/items`, { text: 'Hoover' })).body as ListItem;
    const url = `/api/lists/${todo.id}/items/${item.id}`;
    expect((await send('PATCH', url, { done: true }, { id: ID_A, cookie })).status).toBe(200);
    expect((await send('PATCH', url, { done: true }, { id: ID_A, cookie })).replayed).toBe(true);
    expect((await send('PATCH', url, { done: true }, { id: ID_A })).status).toBe(422);
  });

  it('keeps only one person’s newest answers, and none for an address longer than the app sends', async () => {
    const list = (await t.api<List>('POST', '/api/lists', { name: 'Shopping', type: 'shopping' })).body;
    const url = `/api/lists/${list.id}/items`;
    const put = t.app.db.prepare("INSERT INTO request_log (id, who, method, url, status, created_at) VALUES (?, ?, 'POST', ?, 200, ?)");
    for (let i = 0; i < KEEP_PER_OWNER + 50; i++) put.run(`old-${String(i).padStart(16, '0')}`, t.admin.id, url, new Date().toISOString());
    put.run('someone-else-0000000', 'another-member', url, new Date().toISOString());
    const send = (path: string, id: string) => t.app.inject({ method: 'POST', url: path, headers: { cookie: t.cookie, 'x-homewick-request-id': id }, payload: { text: 'Milk' } });
    const count = (who: string) => (t.app.db.prepare('SELECT COUNT(*) AS n FROM request_log WHERE who = ?').get(who) as { n: number }).n;

    expect((await send(url, ID_A)).statusCode).toBe(200);
    expect(count(t.admin.id)).toBe(KEEP_PER_OWNER);
    expect(t.app.db.prepare('SELECT 1 FROM request_log WHERE id = ?').get(ID_A)).toBeTruthy();
    expect(count('another-member')).toBe(1);

    expect((await send(`${url}?x=${'y'.repeat(600)}`, ID_B)).statusCode).toBe(200);
    expect(t.app.db.prepare('SELECT 1 FROM request_log WHERE id = ?').get(ID_B)).toBeUndefined();
  });

  it(`forgets ids after ${REQUEST_ID_KEEP_DAYS} days`, async () => {
    await send('POST', `/api/lists/${todo.id}/items`, { text: 'Recycling' }, { id: ID_A });
    const count = () => (t.app.db.prepare('SELECT COUNT(*) AS n FROM request_log').get() as { n: number }).n;
    expect(count()).toBe(1);
    expect(pruneRequestLog(t.app.db, Date.now() + (REQUEST_ID_KEEP_DAYS - 1) * 86_400_000)).toBe(0);
    expect(pruneRequestLog(t.app.db, Date.now() + (REQUEST_ID_KEEP_DAYS + 1) * 86_400_000)).toBe(1);
    expect(count()).toBe(0);
  });
});
