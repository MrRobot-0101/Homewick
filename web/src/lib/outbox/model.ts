/**
 * The outbox's rules, with no browser in sight (so they can be tested on their own, see
 * server/src/test/outbox.test.ts): what a queued change looks like, how a new change joins the
 * queue, how the queue is sent in order, and what each answer from the server means.
 *
 * The browser side (IndexedDB, timers, React) is in `./index.ts`; the overlays that keep queued
 * changes showing on screen are in `./overlay.ts`.
 */
import type { EditConflict, ID, IsoDate, ListItem, Topic } from '@homewick/shared';
import { pathId } from '../apiPath';

/* ───────────────────────────── Shapes ───────────────────────────── */

/** What a queued change does, in terms the screens understand (used to show it before it is sent). */
export type Effect =
  /** A new item. `item` is the stand-in shown until the server answers; its id is a temporary one. */
  | { type: 'list.add'; listId: ID; listName: string; item: ListItem }
  /** Ticking or editing an item. `item` is the item as it will look afterwards; `prev` the changed fields before. */
  | { type: 'list.patch'; listId: ID; listName: string; itemId: ID; patch: Partial<ListItem>; prev: Partial<ListItem>; item: ListItem }
  /** Removing an item that was taken back after it may already have been saved (see `cancelTempAdd`). */
  | { type: 'list.remove'; listId: ID; listName: string; itemId: ID; done: boolean }
  | { type: 'chore.tick'; choreId: ID; title: string; date: IsoDate; assigneeId: ID | null; done: boolean; doneBy: ID | null }
  | { type: 'pet.fed'; mealId: ID; title: string; date: IsoDate; fed: boolean; fedBy: ID | null };

/**
 * waiting: not sent yet (or sent and no answer came back) · sending: on its way now ·
 * conflict: someone else changed the same thing first, theirs was kept · gone: what it changes was removed ·
 * failed: the server said no for another reason.
 */
export type EntryState = 'waiting' | 'sending' | 'conflict' | 'gone' | 'failed';
export const PROBLEM_STATES: readonly EntryState[] = ['conflict', 'gone', 'failed'];

export type WriteMethod = 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface OutboxEntry {
  /** The request id (`X-Homewick-Request-Id`): the same for every attempt, so the server applies it once. */
  id: string;
  /** Order of sending. */
  seq: number;
  /** Whose change this is: a member id, or `display:<id>` for a wall display. Only the owner's changes are sent. */
  owner: string;
  createdAt: string;
  method: WriteMethod;
  path: string;
  body?: unknown;
  /** Plain words for the person: "Tick off “Milk” on Shopping". */
  label: string;
  /** The live-update topic whose screens should refresh once this is sent. */
  topic: Topic;
  effect: Effect;
  /** Changes with the same key replace (or, for edits, merge into) a waiting one rather than queueing twice. */
  mergeKey?: string;
  state: EntryState;
  attempts: number;
  /** A try got no clear answer, so the server may have it already. */
  mayHaveArrived?: boolean;
  /** An added item taken back while the server may have it: it is still sent, then removed again, and not shown. */
  takenBack?: boolean;
  /** For problems: what the server said, in plain words. */
  message?: string;
  conflict?: EditConflict;
}

/** What came back from one attempt. `status` 0 means no answer at all (no connection, or it timed out). */
export type SendResult =
  | { ok: true; status: number; data: unknown }
  /** `neverLeft`: there was no connection when the try was made, so the server cannot have it. */
  | { ok: false; status: number; code: string; message: string; data?: unknown; neverLeft?: boolean };

export type Outcome =
  | { kind: 'sent'; data: unknown }
  /** Try again later: offline, server trouble, or the same change is being handled right now. */
  | { kind: 'retry'; reason: 'offline' | 'server' | 'busy' }
  /** Nobody is signed in (or a PIN must be set): wait, keep everything. */
  | { kind: 'signed-out' }
  | { kind: 'conflict'; message: string; conflict: EditConflict }
  | { kind: 'gone'; message: string }
  | { kind: 'failed'; message: string };

/** Ids of items that exist only on this device so far. */
export const TEMP_PREFIX = 'tmp-';
export const isTempId = (id: string): boolean => id.startsWith(TEMP_PREFIX);

/* ───────────────────────────── Answers ───────────────────────────── */

/** Codes look like `not_found`; `error` stands for an answer that had none (see lib/api). */
const isHomewickCode = (code: unknown): boolean => typeof code === 'string' && code !== 'error' && /^[a-z_]+$/.test(code);

/** Whether a try that ended like this may still have been saved by the server. */
const mayHaveArrived = (r: SendResult): boolean => !r.ok && !r.neverLeft && (r.status === 0 || r.status === 408 || r.status >= 500 || r.code === 'request_in_progress');

/** What one answer from the server means for a queued change. */
export function classify(result: SendResult): Outcome {
  if (result.ok) return { kind: 'sent', data: result.data };
  const { status, code, message } = result;
  if (status === 0) return { kind: 'retry', reason: 'offline' };
  if (status === 401 || code === 'pin_required') return { kind: 'signed-out' };
  if (status === 409 && code === 'request_in_progress') return { kind: 'retry', reason: 'busy' };
  if (status === 409 && code === 'edit_conflict') {
    const conflict = (result.data as { conflict?: EditConflict } | undefined)?.conflict;
    if (conflict) return { kind: 'conflict', message, conflict };
  }
  // Homewick's own "not found" carries one of its codes. A proxy in front of it can answer 404 while Homewick restarts.
  if (status === 404) return isHomewickCode(code) ? { kind: 'gone', message } : { kind: 'retry', reason: 'server' };
  if (status === 408 || status === 429 || status >= 500) return { kind: 'retry', reason: 'server' };
  return { kind: 'failed', message };
}

/** Ticks only say "this is done": if the thing is gone, the tick no longer matters and is quietly dropped. */
export const isTick = (e: OutboxEntry): boolean =>
  e.effect.type === 'chore.tick' || e.effect.type === 'pet.fed' || (e.effect.type === 'list.patch' && Object.keys(e.effect.patch).every((k) => k === 'done' || k === 'doneBy' || k === 'doneAt'));

/* ───────────────────────────── Joining the queue ───────────────────────────── */

const isWaiting = (e: OutboxEntry) => e.state === 'waiting';
const withoutBase = (body: unknown): Record<string, unknown> => {
  const { base: _base, ...rest } = (body ?? {}) as Record<string, unknown>;
  return rest;
};

export interface EnqueueResult {
  queue: OutboxEntry[];
  /** The entry that now carries the change (the new one, or the waiting one it was folded into). */
  carrier: OutboxEntry;
  /** Entries that were replaced. */
  removed: string[];
}

/**
 * Add a change to the queue.
 * - An edit to an item that is itself still waiting to be added is folded into that add.
 * - A change with the same `mergeKey` as a waiting one merges into it (edits: field by field, keeping
 *   the oldest `base` so a conflict is still noticed) or replaces it (ticks: only the latest matters).
 * - Anything else goes on the end.
 * Only entries that have never been sent take part: a sent one keeps its request id, so the server would answer
 * a later copy with the first answer and the folded-in change would be lost. A change after it is sent after it.
 */
export function enqueue(queue: OutboxEntry[], entry: OutboxEntry): EnqueueResult {
  const fx = entry.effect;
  if (fx.type === 'list.patch' && isTempId(fx.itemId)) {
    const add = queue.find((e) => isWaiting(e) && e.attempts === 0 && e.owner === entry.owner && e.effect.type === 'list.add' && e.effect.item.id === fx.itemId);
    if (add && add.effect.type === 'list.add') {
      const carrier: OutboxEntry = {
        ...add,
        body: { ...(add.body as object), ...withoutBase(entry.body) },
        effect: { ...add.effect, item: { ...add.effect.item, ...fx.patch } },
        label: addLabel(add.effect.listName, { ...add.effect.item, ...fx.patch }),
      };
      return { queue: queue.map((e) => (e.id === add.id ? carrier : e)), carrier, removed: [] };
    }
  }

  const twin = entry.mergeKey ? queue.find((e) => isWaiting(e) && e.attempts === 0 && e.owner === entry.owner && e.mergeKey === entry.mergeKey) : undefined;
  if (twin && twin.method === 'PATCH' && entry.method === 'PATCH' && twin.effect.type === 'list.patch' && fx.type === 'list.patch') {
    const oldBody = (twin.body ?? {}) as Record<string, unknown>;
    const newBody = (entry.body ?? {}) as Record<string, unknown>;
    const base = { ...((newBody.base as object) ?? {}), ...((oldBody.base as object) ?? {}) };
    const body: Record<string, unknown> = { ...withoutBase(oldBody), ...withoutBase(newBody) };
    if (Object.keys(base).length) body.base = base;
    const carrier: OutboxEntry = {
      ...twin,
      body,
      label: entry.label,
      effect: { ...fx, patch: { ...twin.effect.patch, ...fx.patch }, prev: { ...fx.prev, ...twin.effect.prev } },
    };
    return { queue: queue.map((e) => (e.id === twin.id ? carrier : e)), carrier, removed: [] };
  }

  const rest = twin ? queue.filter((e) => e.id !== twin.id) : queue;
  const seq = queue.reduce((m, e) => Math.max(m, e.seq), 0) + 1;
  const carrier = { ...entry, seq };
  return { queue: [...rest, carrier], carrier, removed: twin ? [twin.id] : [] };
}

/**
 * Take back an item that was added on this device, with any edits waiting for it. One the server cannot have is
 * simply dropped. One that is on its way, or was sent and no clear answer came back, is marked as taken back: it is
 * still sent (with the same request id, so it is added at most once) and removed again once its real id is known.
 * `kept` is that marked add. Null when no add for it is waiting here.
 */
export function cancelTempAdd(queue: OutboxEntry[], tempId: ID): { queue: OutboxEntry[]; removed: string[]; kept?: OutboxEntry } | null {
  const add = queue.find((e) => e.effect.type === 'list.add' && e.effect.item.id === tempId);
  if (!add || add.effect.type !== 'list.add') return null;
  const later = queue.filter((e) => e !== add && e.path.includes(tempId)).map((e) => e.id);
  if (add.state === 'sending' || (add.state === 'waiting' && add.mayHaveArrived)) {
    const kept: OutboxEntry = { ...add, takenBack: true, label: `Take ${quote(add.effect.item.text)} off ${add.effect.listName}` };
    return { queue: queue.filter((e) => !later.includes(e.id)).map((e) => (e === add ? kept : e)), removed: later, kept };
  }
  const removed = [add.id, ...later];
  return { queue: queue.filter((e) => !removed.includes(e.id)), removed };
}

/** The change that removes an item which was taken back, now that the server has given it `realId`. */
function removalOf(add: OutboxEntry, fx: Extract<Effect, { type: 'list.add' }>, realId: ID): OutboxEntry {
  return {
    id: `${add.id}-remove`,
    seq: add.seq,
    owner: add.owner,
    createdAt: add.createdAt,
    method: 'DELETE',
    path: `${add.path}/${pathId(realId)}`,
    label: add.label,
    topic: add.topic,
    effect: { type: 'list.remove', listId: fx.listId, listName: fx.listName, itemId: realId, done: fx.item.done },
    state: 'waiting',
    attempts: 0,
  };
}

/** Once the server has given a new item its real id, point every later change at it. */
export function replaceTempId(queue: OutboxEntry[], tempId: ID, realId: ID): OutboxEntry[] {
  const swap = (s: string) => s.split(tempId).join(realId);
  return queue.map((e) => {
    if (!e.path.includes(tempId) && !(e.effect.type === 'list.patch' && e.effect.itemId === tempId)) return e;
    const effect = e.effect.type === 'list.patch' && e.effect.itemId === tempId ? { ...e.effect, itemId: realId, item: { ...e.effect.item, id: realId } } : e.effect;
    return { ...e, path: swap(e.path), effect, mergeKey: e.mergeKey && swap(e.mergeKey) };
  });
}

/* ───────────────────────────── Sending ───────────────────────────── */

export interface ReplayIO {
  /** Whose changes may be sent now (the signed-in member or display). */
  owner: string;
  send(entry: OutboxEntry): Promise<SendResult>;
  /** Write an entry's new state through to storage. */
  save(entry: OutboxEntry): Promise<void>;
  /** Keep a change that follows from one just sent. */
  add(entry: OutboxEntry): Promise<void>;
  remove(id: string): Promise<void>;
  /** The current queue (it may change while a request is in the air). */
  read(): OutboxEntry[];
  /** Replace the queue (after a temporary id became a real one). */
  write(queue: OutboxEntry[]): Promise<void>;
  sent?(entry: OutboxEntry, data: unknown): void;
  problem?(entry: OutboxEntry): void;
}

export interface ReplaySummary {
  sent: number;
  dropped: number;
  problems: number;
  /** Why sending stopped before the end, if it did. */
  stopped?: 'offline' | 'server' | 'busy' | 'signed-out';
}

/**
 * Send the owner's waiting changes one at a time, oldest first. Stops at the first one that cannot be
 * sent yet (keeping it and everything after it, in order); a change the server turns down is kept aside
 * for the person to look at, and the rest carry on.
 */
export async function replay(io: ReplayIO): Promise<ReplaySummary> {
  const summary: ReplaySummary = { sent: 0, dropped: 0, problems: 0 };
  const done = new Set<string>();
  for (;;) {
    const next = io
      .read()
      .filter((e) => e.owner === io.owner && e.state === 'waiting' && !done.has(e.id))
      .sort((a, b) => a.seq - b.seq)[0];
    if (!next) return summary;
    done.add(next.id);

    // A change to an item that was added here first: wait for (or give up with) the add.
    const temp = next.path.split('/').find(isTempId);
    if (temp) {
      const add = io.read().find((e) => e.effect.type === 'list.add' && e.effect.item.id === temp);
      if (add && (add.state === 'waiting' || add.state === 'sending')) return summary;
      const failed: OutboxEntry = { ...next, state: 'failed', message: 'It depended on an earlier change that wasn’t saved.' };
      await io.save(failed);
      summary.problems++;
      io.problem?.(failed);
      continue;
    }

    const sending: OutboxEntry = { ...next, state: 'sending', attempts: next.attempts + 1 };
    await io.save(sending);
    let outcome: Outcome;
    let unclear: boolean;
    try {
      const result = await io.send(sending);
      outcome = classify(result);
      unclear = mayHaveArrived(result);
    } catch {
      outcome = { kind: 'retry', reason: 'offline' };
      unclear = true;
    }

    // As it stands now: it may have been taken back while it was on its way.
    const latest = io.read().find((e) => e.id === sending.id);
    const current = latest ?? sending;

    switch (outcome.kind) {
      case 'sent': {
        const answer = outcome.data as { id?: unknown; added?: unknown } | null | undefined;
        const realId = answer?.id;
        // Taken back: remove it again, but only when it made a new item. One that topped up an item already there stays.
        if (latest?.takenBack && sending.effect.type === 'list.add' && typeof realId === 'string' && answer?.added === true) {
          await io.add(removalOf(latest, sending.effect, realId));
        }
        await io.remove(sending.id);
        summary.sent++;
        if (sending.effect.type === 'list.add' && typeof realId === 'string') {
          await io.write(replaceTempId(io.read(), sending.effect.item.id, realId));
        }
        io.sent?.(current, outcome.data);
        break;
      }
      case 'retry':
      case 'signed-out': {
        const maybe = unclear || current.mayHaveArrived;
        // Taken back, and the server cannot have it: there is nothing more to send.
        if (current.takenBack && !maybe) await io.remove(sending.id);
        else await io.save({ ...current, state: 'waiting', ...(maybe ? { mayHaveArrived: true } : {}) });
        summary.stopped = outcome.kind === 'retry' ? outcome.reason : 'signed-out';
        return summary;
      }
      case 'gone':
        // Removing something that has already gone is done.
        if (isTick(sending) || sending.effect.type === 'list.remove') {
          await io.remove(sending.id);
          summary.dropped++;
          io.sent?.(sending, null);
          break;
        }
      // falls through: an edit or an add to something that has gone is worth telling the person about
      case 'conflict':
      case 'failed': {
        // Refused after it was taken back: there is nothing to tell anyone.
        if (current.takenBack) {
          await io.remove(sending.id);
          summary.dropped++;
          io.sent?.(current, null);
          break;
        }
        const problem: OutboxEntry = {
          ...sending,
          state: outcome.kind === 'conflict' ? 'conflict' : outcome.kind === 'gone' ? 'gone' : 'failed',
          message: outcome.message,
          conflict: outcome.kind === 'conflict' ? outcome.conflict : undefined,
        };
        await io.save(problem);
        summary.problems++;
        io.problem?.(problem);
        break;
      }
    }
  }
}

/** How long to wait before the next try after `failures` attempts in a row that got no answer: 5 s, doubling, at most a minute. */
export function retryDelay(failures: number): number {
  return Math.min(60_000, 5_000 * 2 ** Math.max(0, failures - 1));
}

/* ───────────────────────────── Putting things right ───────────────────────────── */

/** Whether "use mine" / "add it back" / "try again" makes sense for a problem. */
export function canReapply(e: OutboxEntry): boolean {
  if (e.state === 'conflict' || e.state === 'failed') return true;
  if (e.state === 'gone') return e.effect.type === 'list.patch';
  return false;
}

/**
 * The change to send when the person chooses their own version after all: a conflicting edit goes again
 * without its base (so it applies over the other change), an edit to an item that was removed adds it
 * back, and anything else is simply tried again. Always with a new request id.
 */
export function reapplied(e: OutboxEntry, id: string, now: string): OutboxEntry | null {
  if (!canReapply(e)) return null;
  const fresh = { ...e, id, createdAt: now, state: 'waiting' as const, attempts: 0, mayHaveArrived: undefined, message: undefined, conflict: undefined, mergeKey: undefined };
  if (e.state === 'conflict') return { ...fresh, body: withoutBase(e.body) };
  if (e.state === 'gone' && e.effect.type === 'list.patch') {
    const it = e.effect.item;
    const item: ListItem = { ...it, id: `${TEMP_PREFIX}${id}` };
    return {
      ...fresh,
      method: 'POST',
      path: `/api/lists/${pathId(e.effect.listId)}/items`,
      body: { text: it.text, quantity: it.quantity, section: it.section, notes: it.notes, done: it.done, assigneeId: it.assigneeId, dueDate: it.dueDate },
      label: addLabel(e.effect.listName, it),
      effect: { type: 'list.add', listId: e.effect.listId, listName: e.effect.listName, item },
    };
  }
  return fresh;
}

/* ───────────────────────────── Words ───────────────────────────── */

const quote = (s: string) => `“${s}”`;

export function addLabel(listName: string, item: Pick<ListItem, 'text'>): string {
  return `Add ${quote(item.text)} to ${listName}`;
}

/** "1 change waiting to send" / "3 changes waiting to send". */
export function waitingText(n: number): string {
  return `${n} ${n === 1 ? 'change' : 'changes'} waiting to send`;
}

/** "1 change wasn't saved" / "2 changes weren't saved". */
export function problemText(n: number): string {
  return n === 1 ? "1 change wasn't saved" : `${n} changes weren't saved`;
}

/** Why a problem happened, in plain words. */
export function problemReason(e: OutboxEntry): string {
  if (e.state === 'conflict') return 'Someone else changed it first. Their version was kept.';
  if (e.state === 'gone') {
    return e.effect.type === 'list.add'
      ? 'That list was removed.'
      : 'Someone else removed it first.';
  }
  return e.message || 'Couldn’t save this change.';
}
