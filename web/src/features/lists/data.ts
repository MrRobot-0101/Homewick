/**
 * Lists data layer.
 *
 * Every item mutation is optimistic: it is recorded as a pending "op", applied
 * to the `['lists', id]` cache straight away (and the counts mirrored into
 * `['lists']`), then sent to the server. While an op is pending it is re-applied
 * on top of every refetch, so realtime updates from the rest of the family
 * merge in without un-ticking what you just ticked. A failed op is reverted
 * precisely (not by restoring a stale snapshot) and reported with `toastError`.
 *
 * Adding, ticking and editing items go through the outbox (lib/outbox): with no signal they are kept on
 * the phone and sent when it is back, and the screen keeps showing them in the meantime (the outbox lays
 * them over every answer read from the server). Removing items, clearing ticked ones and reordering
 * need a connection and say so.
 *
 * A change belongs to the person who made it, also while it waits its turn here: see `enqueue`.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { CHANGE_OWNER_HEADER, type ID, type List, type ListInput, type ListItem, type ListItemBase, type ListItemInput, type ListItemPatch, type ListWithItems } from '@homewick/shared';
import { api, apiRequest, qs } from '../../lib/api';
import { addLabel, isHeld, isTempId, outbox, TEMP_PREFIX, type Change } from '../../lib/outbox';
import { queryClient as qc } from '../../lib/queryClient';
import { onSessionOwner, sessionOwner, unsentMark } from '../../lib/sessionOwner';
import { toast, toastError } from '../../ui';
import { pathId } from '../../lib/apiPath';

/* ───────── Query keys (all start with the 'lists' topic) ───────── */

export const listsKey = ['lists'] as const;
export const archivedListsKey = ['lists', { archived: true }] as const;
export const listKey = (id: ID) => ['lists', id] as const;

const itemUrl = (listId: ID, itemId?: ID) => `/api/lists/${pathId(listId)}/items${itemId ? `/${pathId(itemId)}` : ''}`;

/* ───────── Pending ops ───────── */

type ItemPatch = Partial<Pick<ListItem, 'text' | 'quantity' | 'section' | 'notes' | 'done' | 'assigneeId' | 'dueDate'>>;

interface OpBase {
  opId: number;
  listId: ID;
}
interface AddOp extends OpBase {
  kind: 'add';
  temp: ListItem;
  /** Item ids that existed when the add was made — anything else by the same author is the server's copy. */
  known: Set<ID>;
}
interface PatchOp extends OpBase {
  kind: 'patch';
  itemId: ID;
  patch: Partial<ListItem>;
  prev: Partial<ListItem>;
}
interface RemoveOp extends OpBase {
  kind: 'remove';
  itemId: ID;
  prev: ListItem | null;
}
interface ReorderOp extends OpBase {
  kind: 'reorder';
  itemIds: ID[];
  prev: Map<ID, number>;
}
interface ClearOp extends OpBase {
  kind: 'clear';
  itemIds: ID[];
  prev: ListItem[];
}
type Op = AddOp | PatchOp | RemoveOp | ReorderOp | ClearOp;

const pending = new Map<ID, Op[]>();
let nextOpId = 1;
/** Temporary ids outlive a reload (a queued add keeps its stand-in), so they must not repeat. */
const newTempId = () => `${TEMP_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

const opsFor = (listId: ID): Op[] => pending.get(listId) ?? [];
export { isTempId };

/** Server id → the temporary id it replaced, so a row keeps its React key (and its place) when the server answers. */
const keyAlias = new Map<ID, ID>();
export const rowKey = (item: Pick<ListItem, 'id'>): string => keyAlias.get(item.id) ?? item.id;
// An item added while offline keeps its row (and place) when the outbox finally sends it.
outbox.onSent((entry, data) => {
  const realId = (data as ListItem | null)?.id;
  if (entry.effect.type === 'list.add' && realId) keyAlias.set(realId, entry.effect.item.id);
});

function withCounts(list: ListWithItems, items: ListItem[]): ListWithItems {
  return { ...list, items, itemCount: items.length, openCount: items.reduce((n, i) => n + (i.done ? 0 : 1), 0) };
}

/** Pure: lay the given pending ops over a list as the server last described it. */
function applyOps(list: ListWithItems, ops: Op[]): ListWithItems {
  if (!ops.length) return list;
  let items = list.items;
  const claimed = new Set<ID>();
  for (const op of ops) {
    switch (op.kind) {
      case 'add': {
        if (items.some((i) => i.id === op.temp.id)) break;
        const real = items.find((i) => !isTempId(i.id) && !op.known.has(i.id) && !claimed.has(i.id) && i.createdBy === op.temp.createdBy);
        if (real) {
          // The server's copy arrived by refetch before our POST returned.
          claimed.add(real.id);
          keyAlias.set(real.id, op.temp.id);
        } else {
          items = [...items, op.temp];
        }
        break;
      }
      case 'patch':
        items = items.map((i) => (i.id === op.itemId ? { ...i, ...op.patch } : i));
        break;
      case 'remove':
        items = items.filter((i) => i.id !== op.itemId);
        break;
      case 'reorder': {
        const pos = new Map(op.itemIds.map((id, n) => [id, n] as const));
        items = items.map((i) => (pos.has(i.id) ? { ...i, sortOrder: pos.get(i.id)! } : i));
        break;
      }
      case 'clear':
        items = items.filter((i) => !op.itemIds.includes(i.id));
        break;
    }
  }
  return withCounts(list, items);
}

/** Undo one op's effect on the cached list (the remaining pending ops are re-applied by the caller). */
function revertOp(list: ListWithItems, op: Op): ListWithItems {
  let items = list.items;
  switch (op.kind) {
    case 'add':
      items = items.filter((i) => i.id !== op.temp.id);
      break;
    case 'patch':
      items = items.map((i) => (i.id === op.itemId ? { ...i, ...op.prev } : i));
      break;
    case 'remove':
      if (op.prev && !items.some((i) => i.id === op.itemId)) items = [...items, op.prev];
      break;
    case 'reorder':
      items = items.map((i) => (op.prev.has(i.id) ? { ...i, sortOrder: op.prev.get(i.id)! } : i));
      break;
    case 'clear':
      items = [...items, ...op.prev.filter((p) => !items.some((i) => i.id === p.id))];
      break;
  }
  return withCounts(list, items);
}

/* ───────── Cache writes ───────── */

function mirrorCounts(list: ListWithItems): void {
  const patch = (old: List[] | undefined) => old?.map((l) => (l.id === list.id && (l.itemCount !== list.itemCount || l.openCount !== list.openCount) ? { ...l, itemCount: list.itemCount, openCount: list.openCount } : l));
  qc.setQueryData<List[]>(listsKey, patch);
  qc.setQueryData<List[]>(archivedListsKey, patch);
}

function writeList(listId: ID, update: (list: ListWithItems) => ListWithItems): void {
  const next = qc.setQueryData<ListWithItems>(listKey(listId), (old) => (old ? update(old) : old));
  if (next) mirrorCounts(next);
}

const currentList = (listId: ID) => qc.getQueryData<ListWithItems>(listKey(listId));

function upsertItem(list: ListWithItems, item: ListItem, replaceId?: ID): ListWithItems {
  let found = false;
  const items: ListItem[] = [];
  for (const i of list.items) {
    if (i.id === item.id || i.id === replaceId) {
      if (!found) items.push(item);
      found = true;
    } else {
      items.push(i);
    }
  }
  if (!found) items.push(item);
  return withCounts(list, items);
}

/* ───────── Op lifecycle ───────── */

function begin(op: Op): void {
  const ops = pending.get(op.listId);
  if (ops) ops.push(op);
  else pending.set(op.listId, [op]);
  writeList(op.listId, (l) => applyOps(l, [op]));
}

function drop(op: Op): Op[] {
  const rest = opsFor(op.listId).filter((o) => o !== op);
  if (rest.length) pending.set(op.listId, rest);
  else pending.delete(op.listId);
  return rest;
}

/**
 * A refetch that is in the air when an op finishes may have been answered before the server saw
 * the change. While the op was pending it would have been laid back on top; now it would not be,
 * so drop that response — `settleSoon` asks again.
 */
function discardInFlight(listId: ID): void {
  void qc.cancelQueries({ queryKey: listKey(listId), exact: true });
  void qc.cancelQueries({ queryKey: listsKey, exact: true });
  void qc.cancelQueries({ queryKey: archivedListsKey, exact: true });
}

/** The server confirmed the op: fold its answer into the cache, keeping later pending ops on top. */
function commit(op: Op, update: (list: ListWithItems) => ListWithItems): void {
  const rest = drop(op);
  discardInFlight(op.listId);
  writeList(op.listId, (l) => applyOps(update(l), rest));
  settleSoon(op.listId);
}

function rollback(op: Op, err: unknown): void {
  const rest = drop(op);
  discardInFlight(op.listId);
  writeList(op.listId, (l) => applyOps(revertOp(l, op), rest));
  // A change kept for review is explained by the outbox's own "wasn't saved" panel.
  if (!isHeld(err)) toastError(err);
  settleSoon(op.listId);
}

/** No signal: the outbox has the change now and keeps it on screen, so this op's job is done. */
function handOver(op: Op): void {
  drop(op);
}

const settleTimers = new Map<ID, ReturnType<typeof setTimeout>>();
/** Once a list has nothing in flight, refetch so the cache is the server's truth again (realtime usually beats us to it). */
function settleSoon(listId: ID): void {
  clearTimeout(settleTimers.get(listId));
  settleTimers.set(
    listId,
    setTimeout(() => {
      settleTimers.delete(listId);
      if (opsFor(listId).length) return;
      void qc.invalidateQueries({ queryKey: listsKey });
    }, 350),
  );
}

// What is laid over the screen is the last person's: somebody else starts from what the server says.
onSessionOwner((_next, previous) => {
  if (previous === null) return;
  pending.clear();
  for (const timer of settleTimers.values()) clearTimeout(timer);
  settleTimers.clear();
});

/** Who a queued change belongs to, and whether that is still who is here. */
interface Maker {
  who: string | null;
  here(): boolean;
}

/** Headers that stop the server applying a change as whoever has signed in since (from another tab, say). */
const asMaker = ({ who }: Maker) => (who ? { headers: { [CHANGE_OWNER_HEADER]: who } } : undefined);

/**
 * Requests for one list go out one at a time, in the order the taps happened. A change still waiting when its maker
 * signs out on purpose is dropped (`gone`), like the rest of their unsent changes.
 */
const chains = new Map<ID, Promise<unknown>>();
function enqueue<T>(listId: ID, gone: T, run: (maker: Maker) => Promise<T>): Promise<T> {
  const who = sessionOwner();
  const mark = unsentMark(who);
  const maker: Maker = { who, here: () => sessionOwner() === who };
  const turn = () => (unsentMark(who) === mark ? run(maker) : Promise.resolve(gone));
  const prev = chains.get(listId) ?? Promise.resolve();
  const next = prev.then(turn, turn);
  chains.set(
    listId,
    next.catch(() => undefined),
  );
  return next;
}

/* ───────── Item mutations ───────── */

/** What a new item looks like until the server has it (a temporary id; shown as "saving"). */
export function listItemStandIn(listId: ID, input: ListItemInput, createdBy: ID | null, sortOrder = Number.MAX_SAFE_INTEGER): ListItem {
  return {
    id: newTempId(),
    listId,
    text: input.text,
    quantity: input.quantity ?? '',
    section: input.section ?? '',
    notes: input.notes ?? '',
    done: input.done ?? false,
    doneBy: null,
    doneAt: null,
    assigneeId: input.assigneeId ?? null,
    dueDate: input.dueDate ?? null,
    sortOrder,
    createdBy,
    createdAt: new Date().toISOString(),
  };
}

/** Adding an item as an outbox change: with no signal it is kept on the device and added later. */
export function listItemAddChange(list: Pick<List, 'id' | 'name'>, standIn: ListItem, input: ListItemInput): Change {
  return {
    method: 'POST',
    path: itemUrl(list.id),
    body: input,
    label: addLabel(list.name, standIn),
    topic: 'lists',
    effect: { type: 'list.add', listId: list.id, listName: list.name, item: standIn },
  };
}

const listNameOf = (listId: ID) => currentList(listId)?.name ?? qc.getQueryData<List[]>(listsKey)?.find((l) => l.id === listId)?.name ?? 'the list';

/**
 * Add an item by text alone; for shopping lists the server parses the quantity and picks the aisle.
 * Returns the row key the new item will keep (see `rowKey`) and a promise for the saved item
 * (null if it failed, or if it is waiting on the phone for a connection).
 */
export function addItem(listId: ID, input: ListItemInput, createdBy: ID | null): { key: string; saved: Promise<ListItem | null> } {
  const list = currentList(listId);
  const temp = listItemStandIn(listId, input, createdBy, (list?.items.reduce((m, i) => Math.max(m, i.sortOrder), -1) ?? -1) + 1);
  const op: AddOp = { kind: 'add', opId: nextOpId++, listId, temp, known: new Set(list?.items.map((i) => i.id)) };
  begin(op);
  const listName = listNameOf(listId);
  const saved = enqueue<ListItem | null>(listId, null, async (maker) => {
    try {
      // If they are no longer signed in, the outbox keeps it for when they are.
      const item = await outbox.send<ListItem>(listItemAddChange({ id: listId, name: listName }, temp, input), maker.who);
      if (!maker.here()) return null;
      if (!item) {
        handOver(op);
        return null;
      }
      keyAlias.set(item.id, temp.id);
      commit(op, (l) => upsertItem(l, item, temp.id));
      return item;
    } catch (err) {
      if (maker.here()) rollback(op, err);
      return null;
    }
  });
  return { key: temp.id, saved };
}

/**
 * Add by text, the way the add bar does. On a shopping list, something already ticked off comes
 * back onto the list rather than gaining a twin, unless it is waiting to be bought already: that
 * one is added to, which the server does. Returns the row key of the affected item.
 */
export function addOrRevive(list: ListWithItems, text: string, me: ID | null, onMerged?: (item: ListItem) => void): string {
  const wanted = text.trim().toLowerCase();
  const same = list.type === 'shopping' ? list.items.filter((i) => i.text.trim().toLowerCase() === wanted) : [];
  const twin = same.some((i) => !i.done) ? undefined : same[0];
  if (twin) {
    void toggleItem(list.id, twin.id, false, me);
    return rowKey(twin);
  }
  const known = new Set(list.items.map((i) => i.id));
  const added = addItem(list.id, { text: text.trim() }, me);
  // The server topped up something already on the list ("6 eggs" onto Eggs) rather than adding it twice.
  if (onMerged) void added.saved.then((item) => item && known.has(item.id) && onMerged(item));
  return added.key;
}

/**
 * Tick (or untick) one item on a screen that keeps its own copy of the list (the wall display, the
 * shopping card on Today), optimistically. `cacheKey` says where that screen keeps the list. Sent through
 * the outbox, so with no signal the tick is kept on the device and sent when it is back.
 */
export function useListItemToggle(cacheKey: (listId: ID) => QueryKey, me: ID | null = null) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: { listId: ID; itemId: ID; done: boolean }) => {
      const list = client.getQueryData<ListWithItems>(cacheKey(v.listId));
      const item = list?.items.find((i) => i.id === v.itemId);
      if (!list || !item) return api.patch<ListItem>(itemUrl(v.listId, v.itemId), { done: v.done });
      return outbox.send<ListItem>(listItemPatchChange(list, item, { done: v.done }, me));
    },
    onMutate: async (v) => {
      const key = cacheKey(v.listId);
      await client.cancelQueries({ queryKey: key });
      const previous = client.getQueryData<ListWithItems>(key);
      client.setQueryData<ListWithItems>(key, (old) =>
        old ? withCounts(old, old.items.map((i) => (i.id === v.itemId ? { ...i, done: v.done, doneBy: v.done ? me : null, doneAt: v.done ? new Date().toISOString() : null } : i))) : old,
      );
      return { previous };
    },
    onError: (_err, v, ctx) => {
      if (ctx?.previous) client.setQueryData(cacheKey(v.listId), ctx.previous);
    },
    onSettled: () => client.invalidateQueries({ queryKey: listsKey }),
  });
}

/** Fields an edit is checked against on the server, so it never overwrites someone else's newer change. */
const CHECKED: (keyof ListItemBase)[] = ['text', 'quantity', 'section', 'notes', 'assigneeId', 'dueDate'];

function patchLabel(listName: string, item: Pick<ListItem, 'text'>, body: ItemPatch): string {
  const fields = Object.keys(body);
  if (fields.length === 1 && body.done !== undefined) return `${body.done ? 'Tick off' : 'Untick'} “${item.text}” on ${listName}`;
  return `Change “${item.text}” on ${listName}`;
}

/**
 * Ticking or editing an item as an outbox change. An edit carries what the edited fields looked like when the
 * person changed them (`base`), so the server keeps someone else's newer version instead of overwriting it.
 */
export function listItemPatchChange(list: Pick<List, 'id' | 'name'>, item: ListItem, body: ItemPatch, me: ID | null, seen: ListItem = item): Change {
  const patch: Partial<ListItem> = { ...body };
  if (body.done !== undefined) {
    patch.doneBy = body.done ? me : null;
    patch.doneAt = body.done ? new Date().toISOString() : null;
  }
  const prev: Partial<ListItem> = {};
  for (const k of Object.keys(patch) as (keyof ListItem)[]) (prev as Record<string, unknown>)[k] = item[k];
  const base: ListItemBase = {};
  for (const k of CHECKED) if (body[k] !== undefined) (base as Record<string, unknown>)[k] = seen[k];
  const request: ListItemPatch = Object.keys(base).length ? { ...body, base } : { ...body };
  return {
    method: 'PATCH',
    path: itemUrl(list.id, item.id),
    body: request,
    label: patchLabel(list.name, item, body),
    topic: 'lists',
    effect: { type: 'list.patch', listId: list.id, listName: list.name, itemId: item.id, patch, prev, item: { ...item, ...patch } },
    mergeKey: `list-item:${item.id}`,
  };
}

/**
 * Tick, untick or edit an item. Resolves false if the change was refused (and has been put back).
 * `seen`: the item as the person saw it when they started editing (an edit sheet keeps it while the list
 * refreshes underneath), so a change someone else made meanwhile is noticed as a conflict.
 */
export function patchItem(listId: ID, itemId: ID, body: ItemPatch, me: ID | null, seen?: ListItem): Promise<boolean> {
  const item = currentList(listId)?.items.find((i) => i.id === itemId);
  const now = item ?? seen ?? ({ id: itemId, listId, text: body.text ?? 'an item' } as ListItem);
  const change = listItemPatchChange({ id: listId, name: listNameOf(listId) }, now, body, me, seen ?? now);
  if (change.effect.type !== 'list.patch') throw new Error('unreachable');
  const { patch, prev } = change.effect;
  const op: PatchOp = { kind: 'patch', opId: nextOpId++, listId, itemId, patch, prev: item ? prev : {} };
  begin(op);
  return enqueue(listId, false, async (maker) => {
    try {
      const saved = await outbox.send<ListItem>(change, maker.who);
      if (!maker.here()) return true;
      if (!saved) {
        handOver(op);
        return true;
      }
      commit(op, (l) => upsertItem(l, saved));
      return true;
    } catch (err) {
      if (maker.here()) rollback(op, err);
      return false;
    }
  });
}

export function toggleItem(listId: ID, itemId: ID, done: boolean, me: ID | null): Promise<boolean> {
  return patchItem(listId, itemId, { done }, me);
}

/** Take a thing off a list. Resolves `false` if it failed, else the Recently deleted id (for Undo), or null. */
export async function removeItem(listId: ID, itemId: ID): Promise<string | null | false> {
  const prev = currentList(listId)?.items.find((i) => i.id === itemId) ?? null;
  if (isTempId(itemId)) {
    // Added on this phone and not confirmed yet: the outbox takes it back, or removes it once the server has it.
    if (!(await outbox.cancelTempAdd(itemId))) {
      // The add is not in the outbox (still waiting its turn, or just saved): try again in a moment.
      void outbox.retry();
      toast('Still saving that item — try again in a moment.');
      return false;
    }
    for (const o of opsFor(listId)) if ((o.kind === 'add' && o.temp.id === itemId) || (o.kind === 'patch' && o.itemId === itemId)) drop(o);
    writeList(listId, (l) => applyOps(withCounts(l, l.items.filter((i) => i.id !== itemId)), opsFor(listId)));
    return null;
  }
  const op: RemoveOp = { kind: 'remove', opId: nextOpId++, listId, itemId, prev };
  begin(op);
  return enqueue<string | null | false>(listId, false, async (maker) => {
    try {
      // Removing needs a connection; anything queued before it goes first.
      await outbox.idle();
      // Never kept for later: with its maker gone, it is not sent.
      if (!maker.here()) return false;
      const res = await apiRequest<{ ok: true; trashId?: string | null }>('DELETE', itemUrl(listId, itemId), undefined, asMaker(maker));
      if (maker.here()) commit(op, (l) => l);
      return res?.trashId ?? null;
    } catch (err) {
      if (maker.here()) rollback(op, err);
      return false;
    }
  });
}

/** `itemIds` is the complete new order of the list. */
export function reorderItems(listId: ID, itemIds: ID[]): Promise<boolean> {
  const prev = new Map((currentList(listId)?.items ?? []).map((i) => [i.id, i.sortOrder] as const));
  const op: ReorderOp = { kind: 'reorder', opId: nextOpId++, listId, itemIds, prev };
  begin(op);
  return enqueue(listId, false, async (maker) => {
    try {
      await outbox.idle();
      if (!maker.here()) return false;
      const fresh = await apiRequest<ListWithItems>('POST', `/api/lists/${pathId(listId)}/reorder`, { itemIds: itemIds.filter((id) => !isTempId(id)) }, asMaker(maker));
      if (maker.here()) commit(op, () => fresh);
      return true;
    } catch (err) {
      if (maker.here()) rollback(op, err);
      return false;
    }
  });
}

export function clearDone(listId: ID): Promise<number | null> {
  const done = (currentList(listId)?.items ?? []).filter((i) => i.done);
  const ids = done.map((i) => i.id);
  const op: ClearOp = { kind: 'clear', opId: nextOpId++, listId, itemIds: ids, prev: done };
  begin(op);
  return enqueue<number | null>(listId, null, async (maker) => {
    try {
      await outbox.idle();
      if (!maker.here()) return null;
      const res = await apiRequest<{ removed: number }>('POST', `/api/lists/${pathId(listId)}/clear-done`, {}, asMaker(maker));
      if (maker.here()) commit(op, (l) => l);
      return res.removed;
    } catch (err) {
      if (maker.here()) rollback(op, err);
      return null;
    }
  });
}

/* ───────── List mutations ───────── */

export async function createList(input: ListInput): Promise<List> {
  const list = await api.post<List>('/api/lists', input);
  qc.setQueryData<List[]>(listsKey, (old) => (old && !old.some((l) => l.id === list.id) ? [...old, list] : old));
  void qc.invalidateQueries({ queryKey: listsKey });
  return list;
}

/** Rename / restyle / archive, optimistically across the overview and detail caches. */
export async function updateList(id: ID, patch: Partial<ListInput>): Promise<boolean> {
  await qc.cancelQueries({ queryKey: listsKey });
  const snap = { active: qc.getQueryData<List[]>(listsKey), archived: qc.getQueryData<List[]>(archivedListsKey), detail: currentList(id) };
  const known = snap.active?.find((l) => l.id === id) ?? snap.archived?.find((l) => l.id === id) ?? snap.detail;
  const apply = (next: Partial<List>) => {
    const merged: List | undefined = known ? { ...summaryOf(known), ...next } : undefined;
    qc.setQueryData<List[]>(listsKey, (old) => {
      if (!old) return old;
      const without = old.filter((l) => l.id !== id);
      const here = old.find((l) => l.id === id);
      const value = here ? { ...here, ...next } : merged;
      return value && !value.archived ? (here ? old.map((l) => (l.id === id ? value : l)) : [...without, value]) : without;
    });
    qc.setQueryData<List[]>(archivedListsKey, (old) => {
      if (!old) return old;
      const here = old.find((l) => l.id === id);
      return here ? old.map((l) => (l.id === id ? { ...l, ...next } : l)) : merged ? [...old, merged] : old;
    });
    qc.setQueryData<ListWithItems>(listKey(id), (old) => (old ? { ...old, ...next } : old));
  };
  const who = sessionOwner();
  apply(patch);
  try {
    const saved = await api.patch<List>(`/api/lists/${pathId(id)}`, patch);
    // Counts come from the item cache, which may be ahead of this response.
    const { itemCount: _i, openCount: _o, ...rest } = saved;
    if (sessionOwner() === who) apply(rest);
    return true;
  } catch (err) {
    // What was on screen before was theirs: not put back for somebody else.
    if (sessionOwner() !== who) return false;
    qc.setQueryData(listsKey, snap.active);
    qc.setQueryData(archivedListsKey, snap.archived);
    if (snap.detail) qc.setQueryData<ListWithItems>(listKey(id), (old) => (old ? { ...old, ...summaryOf(snap.detail!), itemCount: old.itemCount, openCount: old.openCount } : old));
    toastError(err);
    return false;
  } finally {
    void qc.invalidateQueries({ queryKey: listsKey });
  }
}

/** Delete a whole list. Resolves `false` if it failed, else the Recently deleted id (for Undo), or null. */
export async function deleteList(id: ID): Promise<string | null | false> {
  await qc.cancelQueries({ queryKey: listsKey });
  const snap = { active: qc.getQueryData<List[]>(listsKey), archived: qc.getQueryData<List[]>(archivedListsKey) };
  const without = (old: List[] | undefined) => old?.filter((l) => l.id !== id);
  qc.setQueryData<List[]>(listsKey, without);
  qc.setQueryData<List[]>(archivedListsKey, without);
  const who = sessionOwner();
  try {
    const res = await api.delete<{ ok: true; trashId?: string | null }>(`/api/lists/${pathId(id)}`);
    pending.delete(id);
    qc.removeQueries({ queryKey: listKey(id), exact: true });
    return res?.trashId ?? null;
  } catch (err) {
    if (sessionOwner() !== who) return false;
    qc.setQueryData(listsKey, snap.active);
    qc.setQueryData(archivedListsKey, snap.archived);
    toastError(err);
    return false;
  } finally {
    void qc.invalidateQueries({ queryKey: listsKey, exact: true });
    void qc.invalidateQueries({ queryKey: archivedListsKey, exact: true });
  }
}

function summaryOf(l: List): List {
  return { id: l.id, name: l.name, type: l.type, icon: l.icon, color: l.color, sortOrder: l.sortOrder, archived: l.archived, itemCount: l.itemCount, openCount: l.openCount, createdAt: l.createdAt };
}

/* ───────── Queries ───────── */

/** Counts for a list with unsent changes come from its item cache, not from the (older) server summary. */
function overlayCounts(lists: List[]): List[] {
  return lists.map((l) => {
    if (!pending.has(l.id)) return l;
    const detail = currentList(l.id);
    return detail ? { ...l, itemCount: detail.itemCount, openCount: detail.openCount } : l;
  });
}

const fetchList = (id: ID) => api.get<ListWithItems>(`/api/lists/${pathId(id)}`).then((l) => applyOps(l, opsFor(id)));

export function useLists() {
  return useQuery({ queryKey: listsKey, queryFn: () => api.get<List[]>('/api/lists').then(overlayCounts) });
}

export function useArchivedLists(enabled: boolean) {
  return useQuery({
    queryKey: archivedListsKey,
    queryFn: () => api.get<List[]>(`/api/lists${qs({ includeArchived: 1 })}`).then(overlayCounts),
    enabled,
    select: (all) => all.filter((l) => l.archived),
  });
}

export const listQueryOptions = (id: ID) => ({ queryKey: listKey(id), queryFn: () => fetchList(id) });

export function useList(id: ID | undefined) {
  return useQuery({ queryKey: listKey(id ?? ''), queryFn: () => fetchList(id!), enabled: Boolean(id) });
}

export function useSuggestions(listId: ID, q: string) {
  return useQuery({
    queryKey: ['lists', listId, 'suggestions', q] as const,
    queryFn: () => api.get<string[]>(`/api/lists/${pathId(listId)}/suggestions${qs({ q })}`),
    enabled: q.length > 0,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** What this list has held most often, for one-tap re-adding when it is empty. */
export function useFrequentItems(listId: ID, enabled: boolean) {
  return useQuery({
    queryKey: ['lists', listId, 'suggestions', ''] as const,
    queryFn: () => api.get<string[]>(`/api/lists/${pathId(listId)}/suggestions`),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}
