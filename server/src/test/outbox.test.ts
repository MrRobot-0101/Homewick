/**
 * The web app's offline outbox (web/src/lib/outbox): the rules for queueing, sending in order, reading the
 * server's answers and keeping queued changes on screen. Pure logic, plus a run against a real server so the
 * request ids and conflict answers are exercised end to end.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChoreOccurrence, EditConflict, List, ListItem, ListWithItems, PetFeed } from '@homewick/shared';
import {
  canReapply,
  cancelTempAdd,
  classify,
  enqueue,
  isTick,
  problemText,
  reapplied,
  replay,
  retryDelay,
  waitingText,
  type Effect,
  type OutboxEntry,
  type ReplayIO,
  type SendResult,
} from '../../../web/src/lib/outbox/model';
import { overlayList, overlayLists, overlayResponse, overlaySchedule, overlayFeeds } from '../../../web/src/lib/outbox/overlay';
import { createTestApp, type TestApp } from './helpers.js';

/* ───────────── Builders ───────────── */

let n = 0;
const item = (over: Partial<ListItem> = {}): ListItem => ({
  id: `item-${++n}`,
  listId: 'L',
  text: 'Milk',
  quantity: '',
  section: '',
  notes: '',
  done: false,
  doneBy: null,
  doneAt: null,
  assigneeId: null,
  dueDate: null,
  sortOrder: 0,
  createdBy: 'me',
  createdAt: '2026-12-08T09:00:00.000Z',
  ...over,
});

function entry(effect: Effect, over: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    id: `req-${String(++n).padStart(16, '0')}`,
    seq: 0,
    owner: 'me',
    createdAt: '2026-12-08T09:00:00.000Z',
    method: 'PATCH',
    path: '/api/x',
    label: 'A change',
    topic: 'lists',
    effect,
    state: 'waiting',
    attempts: 0,
    ...over,
  };
}
const tick = (it: ListItem, done = true, over: Partial<OutboxEntry> = {}) =>
  entry(
    { type: 'list.patch', listId: it.listId, listName: 'Shopping', itemId: it.id, patch: { done }, prev: { done: it.done }, item: { ...it, done } },
    { path: `/api/lists/${it.listId}/items/${it.id}`, body: { done }, mergeKey: `list-item:${it.id}`, ...over },
  );
const edit = (it: ListItem, patch: Partial<ListItem>, base: Partial<ListItem>, over: Partial<OutboxEntry> = {}) =>
  entry(
    { type: 'list.patch', listId: it.listId, listName: 'Shopping', itemId: it.id, patch, prev: base, item: { ...it, ...patch } },
    { path: `/api/lists/${it.listId}/items/${it.id}`, body: { ...patch, base }, mergeKey: `list-item:${it.id}`, ...over },
  );
const add = (it: ListItem, over: Partial<OutboxEntry> = {}) =>
  entry({ type: 'list.add', listId: it.listId, listName: 'Shopping', item: it }, { method: 'POST', path: `/api/lists/${it.listId}/items`, body: { text: it.text }, ...over });
const choreTick = (done: boolean, over: Partial<OutboxEntry> = {}) =>
  entry(
    { type: 'chore.tick', choreId: 'C', title: 'Bins', date: '2026-12-08', assigneeId: null, done, doneBy: done ? 'me' : null },
    { topic: 'chores', method: done ? 'POST' : 'DELETE', path: '/api/chores/C/complete', mergeKey: 'chore:C:2026-12-08:', ...over },
  );

const build = (...es: OutboxEntry[]) => es.reduce((q, e) => enqueue(q, e).queue, [] as OutboxEntry[]);

/** An outbox held in memory, sending with `send`. */
function memoryIO(queue: OutboxEntry[], send: (e: OutboxEntry) => Promise<SendResult> | SendResult, owner = 'me') {
  let entries = queue;
  const sent: OutboxEntry[] = [];
  const problems: OutboxEntry[] = [];
  const io: ReplayIO = {
    owner,
    send: async (e) => send(e),
    read: () => entries,
    async save(e) {
      entries = entries.map((x) => (x.id === e.id ? e : x));
    },
    async add(e) {
      entries = [...entries, e];
    },
    async remove(id) {
      entries = entries.filter((x) => x.id !== id);
    },
    async write(q) {
      entries = q;
    },
    sent: (e) => sent.push(e),
    problem: (e) => problems.push(e),
  };
  return { io, sent, problems, entries: () => entries };
}
const ok = (data: unknown = {}): SendResult => ({ ok: true, status: 200, data });
const fail = (status: number, code: string, data?: unknown): SendResult => ({ ok: false, status, code, message: `${code}!`, data });

/* ───────────── Answers ───────────── */

describe('what an answer means', () => {
  const conflict: EditConflict = { recordType: 'list.item', recordId: 'i', fields: [], current: {} };
  it.each([
    [ok({ id: 'x' }), 'sent'],
    [fail(0, 'offline'), 'retry'],
    [fail(503, 'internal'), 'retry'],
    [fail(429, 'slow_down'), 'retry'],
    [fail(409, 'request_in_progress'), 'retry'],
    [fail(401, 'unauthenticated'), 'signed-out'],
    [fail(403, 'pin_required'), 'signed-out'],
    [fail(409, 'edit_conflict', { conflict }), 'conflict'],
    [fail(404, 'not_found'), 'gone'],
    [fail(404, 'module_off'), 'gone'],
    // A 404 that is not Homewick's (a proxy answering while it restarts): without a code, or with words of its own.
    [fail(404, 'error'), 'retry'],
    [fail(404, 'Not Found'), 'retry'],
    [fail(400, 'validation'), 'failed'],
    [fail(403, 'display_look_only'), 'failed'],
    // After Plus ends: kept for review (with the server's explanation), never dropped; it can be sent again once Plus is back.
    [fail(403, 'plus_required'), 'failed'],
    [fail(403, 'display_paused'), 'failed'],
  ] as const)('%o → %s', (result, kind) => {
    expect(classify(result).kind).toBe(kind);
  });

  it('treats ticks as safe to drop when the thing has gone, but not edits or adds', () => {
    const it1 = item();
    expect(isTick(tick(it1))).toBe(true);
    expect(isTick(choreTick(true))).toBe(true);
    expect(isTick(edit(it1, { text: 'Oat milk' }, { text: 'Milk' }))).toBe(false);
    expect(isTick(add(item({ id: 'tmp-1' })))).toBe(false);
  });

  it('says how many in plain words', () => {
    expect(waitingText(1)).toBe('1 change waiting to send');
    expect(waitingText(2)).toBe('2 changes waiting to send');
    expect(problemText(1)).toBe("1 change wasn't saved");
    expect(problemText(3)).toBe("3 changes weren't saved");
  });

  it('waits a little longer after each try that got no answer, up to a minute', () => {
    expect([1, 2, 3, 4, 5, 10].map(retryDelay)).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  });
});

/* ───────────── Joining the queue ───────────── */

describe('queueing', () => {
  it('keeps changes in the order they were made', () => {
    const a = item();
    const b = item({ text: 'Eggs' });
    const q = build(tick(a), tick(b), choreTick(true));
    expect(q.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it('merges a second edit of the same item into the waiting one, keeping the oldest base', () => {
    const it1 = item({ text: 'Milk', quantity: '1' });
    const first = edit(it1, { text: 'Oat milk' }, { text: 'Milk' });
    const other = tick(item({ text: 'Bread' }));
    const second = edit({ ...it1, text: 'Oat milk' }, { text: 'Oat milk, 2 pints', quantity: '2' }, { text: 'Oat milk', quantity: '1' });
    const q = build(first, other, second);
    expect(q).toHaveLength(2);
    expect(q[0].id).toBe(first.id);
    expect(q[0].body).toEqual({ text: 'Oat milk, 2 pints', quantity: '2', base: { text: 'Milk', quantity: '1' } });
    expect(q[0].effect.type === 'list.patch' && q[0].effect.prev).toEqual({ text: 'Milk', quantity: '1' });
  });

  it('keeps only the latest of tick / untick, at the end of the queue', () => {
    const t1 = choreTick(true);
    const other = tick(item());
    const t2 = choreTick(false);
    const q = build(t1, other, t2);
    expect(q.map((e) => e.id)).toEqual([other.id, t2.id]);
  });

  it('never merges into a change that is already on its way', () => {
    const it1 = item();
    const q = build(tick(it1, true, { state: 'sending' }), tick(it1, false));
    expect(q).toHaveLength(2);
  });

  it('does not fold a later change into one that was already tried, which keeps its request id', () => {
    const it1 = item();
    const tried = { ...edit(it1, { text: 'Oat milk' }, { text: 'Milk' }), attempts: 1 };
    const q = build(tried, edit({ ...it1, text: 'Oat milk' }, { quantity: '2' }, { quantity: '' }));
    expect(q).toHaveLength(2);
    expect(q[0].body).toEqual({ text: 'Oat milk', base: { text: 'Milk' } });
    const temp = item({ id: 'tmp-tried' });
    const q2 = build({ ...add(temp), attempts: 1 }, edit(temp, { text: 'Bread' }, { text: 'Milk' }));
    expect(q2).toHaveLength(2);
    expect(q2[0].body).toEqual({ text: 'Milk' });
  });

  it('folds an edit to an item added offline into that add', () => {
    const temp = item({ id: 'tmp-abc', text: 'Bred' });
    const q = build(add(temp), edit(temp, { text: 'Bread', quantity: '2' }, { text: 'Bred', quantity: '' }), tick(temp));
    expect(q).toHaveLength(1);
    expect(q[0].body).toEqual({ text: 'Bread', quantity: '2', done: true });
    expect(q[0].label).toBe('Add “Bread” to Shopping');
  });

  it('takes back an item added offline, with its edits, keeping only one that is already being sent', () => {
    const temp = item({ id: 'tmp-x' });
    const waitingAdd = add(temp);
    const q = [waitingAdd, { ...tick(temp), seq: 2, path: '/api/lists/L/items/tmp-x' }, { ...tick(item()), seq: 3 }];
    const res = cancelTempAdd(q, 'tmp-x')!;
    expect(res.queue).toHaveLength(1);
    const sending = cancelTempAdd([{ ...waitingAdd, state: 'sending' }], 'tmp-x')!;
    expect(sending.queue).toEqual([expect.objectContaining({ id: waitingAdd.id, takenBack: true, label: 'Take “Milk” off Shopping' })]);
  });

  it('drops a taken-back add only while the server cannot have it', async () => {
    const after = async (result: SendResult) => {
      const io = memoryIO(build(add(item({ id: 'tmp-x' }))), () => result);
      await replay(io.io);
      const res = cancelTempAdd(io.entries(), 'tmp-x')!;
      return res.kept ? 'kept' : res.queue.length ? 'left' : 'dropped';
    };
    // No connection, turned away, or a proxy's "not found": it was not saved.
    expect(await after({ ok: false, status: 0, code: 'offline', message: '', neverLeft: true })).toBe('dropped');
    expect(await after(fail(401, 'unauthenticated'))).toBe('dropped');
    expect(await after(fail(404, 'error'))).toBe('dropped');
    // No answer, or a server in trouble: it may have been saved.
    expect(await after(fail(0, 'offline'))).toBe('kept');
    expect(await after(fail(504, 'error'))).toBe('kept');
    expect(await after(fail(409, 'request_in_progress'))).toBe('kept');
  });
});

/* ───────────── Taken back while the server may have it ───────────── */

describe('an item taken back after no clear answer came', () => {
  const temp = item({ id: 'tmp-gone', text: 'Mlik' });
  const takenBack = () => cancelTempAdd([{ ...add(temp), attempts: 1, mayHaveArrived: true }], 'tmp-gone')!.queue;
  const run = async (answer: (e: OutboxEntry) => SendResult) => {
    const asked: string[] = [];
    const io = memoryIO(takenBack(), (e) => (asked.push(`${e.method} ${e.path}`), answer(e)));
    const summary = await replay(io.io);
    return { asked, summary, ...io };
  };

  it('is not shown while it waits', () => {
    const list = { id: 'L', items: [], itemCount: 0, openCount: 0 } as unknown as ListWithItems;
    expect(overlayList(list, takenBack())).toBe(list);
    expect(overlayLists([list], takenBack())[0]).toBe(list);
  });

  it('is sent, then removed again by its real id', async () => {
    const out = await run((e) => (e.method === 'POST' ? ok({ id: 'real', added: true }) : ok()));
    expect(out.asked).toEqual(['POST /api/lists/L/items', 'DELETE /api/lists/L/items/real']);
    expect(out.entries()).toEqual([]);
  });

  it('keeps the removal, hiding the item, until the server has it', async () => {
    const out = await run((e) => (e.method === 'POST' ? ok({ id: 'real', added: true }) : fail(0, 'offline')));
    expect(out.entries().map((e) => [e.method, e.state])).toEqual([['DELETE', 'waiting']]);
    const real = item({ id: 'real', text: 'Mlik' });
    const list = { id: 'L', items: [real], itemCount: 1, openCount: 1 } as unknown as ListWithItems;
    expect(overlayList(list, out.entries())).toMatchObject({ items: [], itemCount: 0, openCount: 0 });
  });

  it('leaves alone an item that was already on the list and was only topped up', async () => {
    const out = await run(() => ok({ id: 'there-before' }));
    expect(out.asked).toEqual(['POST /api/lists/L/items']);
    expect(out.entries()).toEqual([]);
  });

  it('says nothing when the add is turned down, or the item has already gone', async () => {
    const refused = await run(() => fail(400, 'validation'));
    expect([refused.entries(), refused.problems]).toEqual([[], []]);
    const gone = await run((e) => (e.method === 'POST' ? ok({ id: 'real', added: true }) : fail(404, 'not_found')));
    expect([gone.entries(), gone.problems]).toEqual([[], []]);
  });

  it('is still removed when it is taken back while the add is on its way', async () => {
    const asked: string[] = [];
    let entries: () => OutboxEntry[];
    const io = memoryIO(build(add(temp)), async (e) => {
      asked.push(e.method);
      if (e.method === 'POST') await io.io.write(cancelTempAdd(entries(), 'tmp-gone')!.queue);
      return e.method === 'POST' ? ok({ id: 'real', added: true }) : ok();
    });
    entries = io.entries;
    await replay(io.io);
    expect(asked).toEqual(['POST', 'DELETE']);
    expect(io.entries()).toEqual([]);
  });
});

/* ───────────── Sending ───────────── */

describe('replaying the queue', () => {
  it('sends oldest first and stops at the first that gets no answer, keeping the rest in order', async () => {
    const q = build(tick(item()), tick(item()), tick(item()));
    const tried: string[] = [];
    const io = memoryIO(q, (e) => {
      tried.push(e.id);
      return tried.length === 2 ? fail(0, 'offline') : ok();
    });
    const summary = await replay(io.io);
    expect(summary).toMatchObject({ sent: 1, stopped: 'offline' });
    expect(tried).toEqual([q[0].id, q[1].id]);
    expect(io.entries().map((e) => [e.id, e.state, e.attempts])).toEqual([
      [q[1].id, 'waiting', 1],
      [q[2].id, 'waiting', 0],
    ]);
  });

  it('carries on past a conflict, keeping it for the person to review', async () => {
    const it1 = item();
    const conflict: EditConflict = { recordType: 'list.item', recordId: it1.id, fields: [{ field: 'text', base: 'Milk', yours: 'Oat milk', theirs: 'Soya milk' }], current: {} };
    const q = build(edit(it1, { text: 'Oat milk' }, { text: 'Milk' }), tick(item()));
    const io = memoryIO(q, (e) => (e.id === q[0].id ? fail(409, 'edit_conflict', { conflict }) : ok()));
    const summary = await replay(io.io);
    expect(summary).toMatchObject({ sent: 1, problems: 1 });
    expect(io.entries()).toHaveLength(1);
    expect(io.entries()[0]).toMatchObject({ state: 'conflict', conflict });
  });

  it('quietly drops a tick for something that was removed, but keeps an edit to it', async () => {
    const q = build(tick(item()), edit(item(), { notes: 'Big one' }, { notes: '' }));
    const io = memoryIO(q, () => fail(404, 'not_found'));
    const summary = await replay(io.io);
    expect(summary).toMatchObject({ dropped: 1, problems: 1 });
    expect(io.entries().map((e) => e.state)).toEqual(['gone']);
  });

  it('keeps a tick and an add through a "not found" that is not Homewick\'s', async () => {
    const q = build(tick(item()), add(item({ id: 'tmp-1' })));
    const io = memoryIO(q, () => fail(404, 'error'));
    expect(await replay(io.io)).toMatchObject({ sent: 0, dropped: 0, problems: 0, stopped: 'server' });
    expect(io.entries().map((e) => e.state)).toEqual(['waiting', 'waiting']);
  });

  it('points later changes at the real id once an item added offline has been saved', async () => {
    const temp = item({ id: 'tmp-new' });
    // Built by hand: `enqueue` would fold the tick into the waiting add.
    const q = [add(temp, { seq: 1 }), { ...tick(temp), seq: 2 }];
    const paths: string[] = [];
    const io = memoryIO(q, (e) => {
      paths.push(e.path);
      return e.method === 'POST' ? ok({ ...temp, id: 'real-1' }) : ok();
    });
    await replay(io.io);
    expect(paths).toEqual(['/api/lists/L/items', '/api/lists/L/items/real-1']);
    expect(io.entries()).toEqual([]);
  });

  it('does not send a change to an item whose add was refused', async () => {
    const temp = item({ id: 'tmp-z' });
    const q = [add(temp, { seq: 1 }), { ...tick(temp), seq: 2 }];
    const io = memoryIO(q, (e) => (e.method === 'POST' ? fail(404, 'not_found') : ok()));
    await replay(io.io);
    expect(io.entries().map((e) => e.state)).toEqual(['gone', 'failed']);
  });

  it("only sends the signed-in person's changes, and waits when nobody is signed in", async () => {
    const mine = tick(item());
    const theirs = tick(item(), true, { owner: 'sam' });
    const io = memoryIO(build(theirs, mine), () => ok());
    await replay(io.io);
    expect(io.entries().map((e) => e.owner)).toEqual(['sam']);

    const again = memoryIO(build(tick(item()), tick(item())), () => fail(401, 'unauthenticated'));
    expect((await replay(again.io)).stopped).toBe('signed-out');
    expect(again.entries().every((e) => e.state === 'waiting')).toBe(true);
  });

  it('re-applies a conflicting edit without its base, and adds back an item that was removed', () => {
    const it1 = item({ text: 'Milk' });
    const conflicted = { ...edit(it1, { text: 'Oat milk' }, { text: 'Milk' }), state: 'conflict' as const };
    const again = reapplied(conflicted, 'req-new-000000000001', 'now')!;
    expect(again).toMatchObject({ id: 'req-new-000000000001', state: 'waiting', method: 'PATCH', body: { text: 'Oat milk' } });

    const gone = { ...edit(it1, { quantity: '2' }, { quantity: '' }), state: 'gone' as const };
    const back = reapplied(gone, 'req-new-000000000002', 'now')!;
    expect(back).toMatchObject({ method: 'POST', path: '/api/lists/L/items', body: { text: 'Milk', quantity: '2' } });
    expect(back.effect.type).toBe('list.add');

    const lostList = { ...add(item({ id: 'tmp-q' })), state: 'gone' as const };
    expect(canReapply(lostList)).toBe(false);
  });
});

/* ───────────── On screen ───────────── */

describe('showing queued changes', () => {
  const list = (items: ListItem[]): ListWithItems => ({
    id: 'L', name: 'Shopping', type: 'shopping', icon: '🛒', color: '#3E8E5A', sortOrder: 0, archived: false,
    itemCount: items.length, openCount: items.filter((i) => !i.done).length, createdAt: '2026-01-01T00:00:00.000Z', items,
  });

  it('lays queued adds and ticks over a list, with the counts', () => {
    const milk = item({ text: 'Milk' });
    const temp = item({ id: 'tmp-1', text: 'Eggs' });
    const out = overlayList(list([milk]), build(tick(milk), add(temp)));
    expect(out.items.map((i) => [i.text, i.done])).toEqual([['Milk', true], ['Eggs', false]]);
    expect(out).toMatchObject({ itemCount: 2, openCount: 1 });
  });

  it('leaves a list alone when nothing is queued for it, and ignores problems', () => {
    const milk = item();
    const l = list([milk]);
    expect(overlayList(l, [])).toBe(l);
    expect(overlayList(l, [{ ...tick(milk), state: 'conflict' }])).toBe(l);
  });

  it('does not show an add twice once the server has it', () => {
    const real = item({ text: 'Eggs', createdBy: 'me' });
    const temp = item({ id: 'tmp-2', text: 'eggs', createdBy: 'me' });
    expect(overlayList(list([real]), [{ ...add(temp), state: 'sending' }]).items).toHaveLength(1);
  });

  it('keeps the overview counts in step', () => {
    const summary: List = { ...list([]), itemCount: 3, openCount: 2 };
    const milk = item({ done: false });
    const out = overlayLists([summary], build(tick(milk), add(item({ id: 'tmp-3' }))));
    expect(out[0]).toMatchObject({ itemCount: 4, openCount: 2 });
  });

  it('shows queued chore ticks and pet feeds', () => {
    const occ: ChoreOccurrence = { id: 'C:2026-12-08', choreId: 'C', title: 'Bins', icon: '🗑️', points: 1, date: '2026-12-08', assigneeId: null, done: false, doneBy: null, doneAt: null };
    expect(overlaySchedule([occ], build(choreTick(true)))[0]).toMatchObject({ done: true, doneBy: 'me' });
    const feed = { mealId: 'M', date: '2026-12-08', state: 'due', fedBy: null, fedAt: null } as PetFeed;
    const fed = entry({ type: 'pet.fed', mealId: 'M', title: 'Biscuit’s breakfast', date: '2026-12-08', fed: true, fedBy: 'me' }, { topic: 'pets' });
    expect(overlayFeeds([feed], [fed])[0]).toMatchObject({ state: 'fed', fedBy: 'me' });
  });

  it('picks the overlay by address and leaves other answers untouched', () => {
    const milk = item();
    const queued = build(tick(milk));
    expect((overlayResponse('/api/lists/L', list([milk]), queued) as ListWithItems).items[0].done).toBe(true);
    const settings = { x: 1 };
    expect(overlayResponse('/api/settings', settings, queued)).toBe(settings);
    const today = { feeds: [{ mealId: 'M', date: '2026-12-08', state: 'due' }], walks: [] };
    const fed = entry({ type: 'pet.fed', mealId: 'M', title: 'x', date: '2026-12-08', fed: true, fedBy: null }, { topic: 'pets' });
    expect((overlayResponse('/api/pets/today', today, [fed]) as { feeds: PetFeed[] }).feeds[0].state).toBe('fed');
    expect(overlayResponse('/api/chores/schedule?from=2026-12-08&to=2026-12-08', [], queued)).toEqual([]);
  });
});

/* ───────────── Against a real server ───────────── */

describe('replaying against the server', () => {
  let t: TestApp;
  let shopping: List;
  beforeEach(async () => {
    t = await createTestApp();
    shopping = (await t.api<List[]>('GET', '/api/lists')).body.find((l) => l.type === 'shopping')!;
  });
  afterEach(async () => {
    await t.close();
  });

  /** Send like the browser does: the request id in a header. `lose` drops the answer (a time-out after the server got it). */
  const sender = (lose: Set<string> = new Set()) => async (e: OutboxEntry): Promise<SendResult> => {
    const res = await t.app.inject({
      method: e.method,
      url: e.path,
      headers: { cookie: t.cookie, 'x-hearth-request-id': e.id },
      ...(e.method !== 'DELETE' && { payload: (e.body ?? {}) as object }),
    });
    if (lose.delete(e.id)) return { ok: false, status: 0, code: 'offline', message: '' };
    const data = res.body ? res.json() : undefined;
    return res.statusCode < 300 ? { ok: true, status: res.statusCode, data } : { ok: false, status: res.statusCode, code: data?.error, message: data?.message, data };
  };
  const items = async () => (await t.api<ListWithItems>('GET', `/api/lists/${shopping.id}`)).body.items;

  it('adds once even when the first answer was lost, then ticks the new item', async () => {
    const temp = item({ id: 'tmp-offline1', listId: shopping.id, text: 'Teabags' });
    const q = build(add(temp, { path: `/api/lists/${shopping.id}/items` }), { ...tick(temp), path: `/api/lists/${shopping.id}/items/tmp-offline1` });
    // The add is folded together with the tick: one request.
    expect(q).toHaveLength(1);
    const lose = new Set([q[0].id]);
    const io = memoryIO(q, sender(lose));
    expect((await replay(io.io)).stopped).toBe('offline');
    // Back online: the same request id again. The server answers from memory.
    expect((await replay(io.io)).sent).toBe(1);
    const now = (await items()).filter((i) => i.text === 'Teabags');
    expect(now).toHaveLength(1);
    expect(now[0].done).toBe(true);
  });

  it('removes an item taken back after its answer was lost, and keeps one the add only topped up', async () => {
    const path = `/api/lists/${shopping.id}/items`;
    await t.api('POST', path, { text: 'Eggs', quantity: '6' });
    for (const [text, tmp] of [['Mlik', 'tmp-new'], ['Eggs', 'tmp-twin']] as const) {
      const q = build(add(item({ id: tmp, listId: shopping.id, text }), { path }));
      const io = memoryIO(q, sender(new Set([q[0].id])));
      await replay(io.io);
      expect((await items()).map((i) => i.text)).toContain(text);
      const back = memoryIO(cancelTempAdd(io.entries(), tmp)!.queue, sender());
      await replay(back.io);
      expect(back.entries()).toEqual([]);
    }
    expect((await items()).map((i) => i.text)).toEqual(['Eggs']);
  });

  it('sends a change made after a lost answer as its own request, so it is not lost', async () => {
    const saved = (await t.api<ListItem>('POST', `/api/lists/${shopping.id}/items`, { text: 'Milk' })).body;
    const path = `/api/lists/${shopping.id}/items/${saved.id}`;
    const first = edit(saved, { text: 'Oat milk' }, { text: 'Milk' }, { path });
    const io = memoryIO([first], sender(new Set([first.id])));
    // The server renames it, but the answer never arrives: the change waits again with the same request id.
    expect((await replay(io.io)).stopped).toBe('offline');
    // Still offline, the person changes it again.
    const q = enqueue(io.entries(), edit({ ...saved, text: 'Oat milk' }, { text: 'Soya milk' }, { text: 'Oat milk' }, { path })).queue;
    expect(q).toHaveLength(2);
    const back = memoryIO(q, sender());
    await replay(back.io);
    expect(back.entries()).toHaveLength(0);
    expect((await items()).find((i) => i.id === saved.id)!.text).toBe('Soya milk');
  });

  it('keeps the newer change when two people edited the same item, and applies it on purpose when asked', async () => {
    const saved = (await t.api<ListItem>('POST', `/api/lists/${shopping.id}/items`, { text: 'Cheese' })).body;
    // Offline on this phone: change the amount. Meanwhile someone else changes it too.
    const q = build(edit(saved, { quantity: '2' }, { quantity: '' }, { path: `/api/lists/${shopping.id}/items/${saved.id}` }));
    await t.api('PATCH', `/api/lists/${shopping.id}/items/${saved.id}`, { quantity: '500 g' });
    const io = memoryIO(q, sender());
    await replay(io.io);
    const [problem] = io.entries();
    expect(problem.state).toBe('conflict');
    expect(problem.conflict!.fields).toEqual([{ field: 'quantity', base: '', yours: '2', theirs: '500 g' }]);
    expect((await items()).find((i) => i.id === saved.id)!.quantity).toBe('500 g');

    const again = memoryIO([reapplied(problem, 'ob-reapply-00000000001', 'now')!], sender());
    await replay(again.io);
    expect((await items()).find((i) => i.id === saved.id)!.quantity).toBe('2');
  });
});
