/**
 * The outbox: everyday changes made without a connection are kept on this device and sent when it is back.
 *
 * Features call `outbox.send(change)` instead of `api.post/patch/delete` for the few changes that are
 * safe to keep for later (ticking and adding list items, editing an item, ticking chores, "fed"). The
 * change is written to IndexedDB first and then sent, oldest first, each with its own request id
 * (`X-Homewick-Request-Id`) so a repeat after a time-out is never applied twice. `send` resolves with the
 * server's answer when it went straight through, or `null` when it is waiting for the connection (the
 * screen keeps showing it: see ./overlay.ts). A change the server refuses straight away rejects as
 * before; one refused after waiting (someone else changed it first, it was removed, …) is kept aside
 * for the person to look at (`useOutbox().problems`, shown by shell/OutboxStatus.tsx).
 *
 * Everything else (money, PINs, sign-in, devices, settings, uploads, deleting things) is never queued:
 * it fails at once with "This needs a connection".
 *
 * A change belongs to the person who made it: only they are shown it, and it is only sent while they are signed in.
 */
import { useSyncExternalStore } from 'react';
import { CHANGE_OWNER_HEADER, REQUEST_ID_HEADER, SIGNED_IN_CHANGED, type Topic } from '@homewick/shared';
import { apiRequest, ApiRequestError, setResponseOverlay } from '../api';
import { queryClient } from '../queryClient';
import {
  PROBLEM_STATES,
  cancelTempAdd as cancelTempAddIn,
  enqueue,
  reapplied,
  replay,
  retryDelay,
  type Effect,
  type OutboxEntry,
  type ReplayIO,
  type SendResult,
  type WriteMethod,
} from './model';
import { overlayResponse } from './overlay';
import { isKept, loadEntries, removeEntries, saveEntries, updateEntries } from './storage';

export type { Effect, OutboxEntry } from './model';
export { addLabel, isTempId, TEMP_PREFIX, problemReason, problemText, waitingText, canReapply } from './model';

/** A change for the outbox. */
export interface Change {
  method: WriteMethod;
  path: string;
  body?: unknown;
  /** Plain words: "Tick off “Milk” on Shopping". */
  label: string;
  topic: Topic;
  effect: Effect;
  mergeKey?: string;
}

/** Thrown by `send` when the change was refused after all but is kept for the person to review (a conflict, or it was removed). */
export class HeldChangeError extends ApiRequestError {
  readonly held = true;
}
export const isHeld = (err: unknown): err is HeldChangeError => err instanceof HeldChangeError;

export interface OutboxSnapshot {
  /** Changes not yet sent (waiting or on their way). */
  waiting: number;
  /** Something is being sent right now. */
  sending: boolean;
  /** Changes the server would not take, waiting for the person to decide. Oldest first. */
  problems: OutboxEntry[];
  /** What the browser says about the connection. */
  online: boolean;
}

const SEND_TIMEOUT_MS = 15_000;
const BUSY_RETRY_MS = 2_000;

let entries: OutboxEntry[] = [];
let owner: string | null = null;
let loading: Promise<void> | null = null;
let flushing: Promise<void> | null = null;
let again = false;
/** The pass in progress stopped only because the person signed in changed: start afresh for whoever is now. */
let restart = false;
let failures = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const waiters = new Map<string, { resolve(data: unknown): void; reject(err: unknown): void }>();
const sentListeners = new Set<(entry: OutboxEntry, data: unknown) => void>();
const listeners = new Set<() => void>();
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('homewick-outbox') : null;

const isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false);
const mine = () => entries.filter((e) => e.owner === owner);

let snapshot: OutboxSnapshot = { waiting: 0, sending: false, problems: [], online: isOnline() };
function emit(): void {
  const own = mine();
  const waiting = own.filter((e) => e.state === 'waiting' || e.state === 'sending').length;
  const sending = own.some((e) => e.state === 'sending');
  const problems = own.filter((e) => PROBLEM_STATES.includes(e.state)).sort((a, b) => a.seq - b.seq);
  const online = isOnline();
  const same =
    waiting === snapshot.waiting &&
    sending === snapshot.sending &&
    online === snapshot.online &&
    problems.length === snapshot.problems.length &&
    problems.every((p, i) => p === snapshot.problems[i]);
  if (same) return;
  snapshot = { waiting, sending, problems, online };
  listeners.forEach((fn) => fn());
}

/** A request id: 22 random letters and digits (works on plain-http home servers too, unlike randomUUID). */
function newRequestId(): string {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(22);
  try {
    crypto.getRandomValues(bytes);
  } catch {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return `ob-${Array.from(bytes, (b) => abc[b % abc.length]).join('')}`;
}

/* ───────────────────────────── Storage ───────────────────────────── */

function ensureLoaded(): Promise<void> {
  if (!loading) {
    loading = loadEntries().then((stored) => {
      // Anything that was on its way when the app closed is simply waiting again (same id: it cannot apply twice).
      entries = stored.map((e) => (e.state === 'sending' ? { ...e, state: 'waiting' } : e));
      emit();
      refreshScreens(entries.map((e) => e.topic));
    });
  }
  return loading;
}

async function put(list: OutboxEntry[], removed: string[] = []): Promise<void> {
  await Promise.all([list.length ? saveEntries(list) : undefined, removeEntries(removed)]);
  channel?.postMessage('changed');
}

/** New states for changes already kept: never brings back one that has been discarded. */
async function update(list: OutboxEntry[]): Promise<void> {
  await updateEntries(list);
  channel?.postMessage('changed');
}

channel?.addEventListener('message', () => {
  // Another tab changed the outbox: read it again (unless this tab is in the middle of sending).
  if (flushing) return;
  void loadEntries().then((stored) => {
    entries = stored;
    emit();
  });
});

/* ───────────────────────────── Sending ───────────────────────────── */

/** Not to be sent now: it waits, exactly as when nobody is signed in. */
const HELD_BACK: SendResult = { ok: false, status: 401, code: SIGNED_IN_CHANGED, message: '' };

async function sendOne(entry: OutboxEntry): Promise<SendResult> {
  // Signing out, or someone else signing in, can happen while the queue is being sent.
  const stillKept = await isKept(entry.id);
  if (!stillKept) entries = entries.filter((e) => e.id !== entry.id);
  if (!stillKept || entry.owner !== owner) {
    restart = true;
    return HELD_BACK;
  }
  try {
    const data = await apiRequest<unknown>(entry.method, entry.path, entry.method === 'DELETE' ? undefined : (entry.body ?? {}), {
      headers: { [REQUEST_ID_HEADER]: entry.id, [CHANGE_OWNER_HEADER]: entry.owner },
      timeoutMs: SEND_TIMEOUT_MS,
    });
    return { ok: true, status: 200, data };
  } catch (err) {
    // Somebody else has signed in from another tab: find out who.
    if (err instanceof ApiRequestError && err.code === SIGNED_IN_CHANGED) void queryClient.invalidateQueries({ queryKey: ['auth-status'] });
    if (err instanceof ApiRequestError) return { ok: false, status: err.status, code: err.code, message: err.message, data: err.data };
    return { ok: false, status: 0, code: 'offline', message: '' };
  }
}

function refreshScreens(topics: Topic[]): void {
  for (const topic of new Set(topics)) void queryClient.invalidateQueries({ queryKey: [topic] });
}

function flush(): Promise<void> {
  if (flushing) {
    again = true;
    return flushing;
  }
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  flushing = (async () => {
    await ensureLoaded();
    const touched: Topic[] = [];
    let stopped: string | undefined;
    do {
      again = false;
      restart = false;
      if (!owner) break;
      const io: ReplayIO = {
        owner,
        send: sendOne,
        read: () => entries,
        async save(e) {
          // Gone means discarded while it was being sent: leave it gone.
          if (!entries.some((x) => x.id === e.id)) return;
          entries = entries.map((x) => (x.id === e.id ? e : x));
          emit();
          await update([e]);
        },
        async remove(id) {
          entries = entries.filter((x) => x.id !== id);
          emit();
          await put([], [id]);
        },
        async write(queue) {
          const changed = queue.filter((q) => !entries.includes(q));
          entries = queue;
          emit();
          await update(changed);
        },
        sent(e, data) {
          touched.push(e.topic);
          sentListeners.forEach((fn) => fn(e, data));
          const w = waiters.get(e.id);
          waiters.delete(e.id);
          w?.resolve(data ?? null);
        },
        problem(e) {
          touched.push(e.topic);
          const w = waiters.get(e.id);
          if (!w) return;
          waiters.delete(e.id);
          if (e.state === 'failed') {
            // Refused straight away while online: behave as before (the screen puts it back and says why).
            entries = entries.filter((x) => x.id !== e.id);
            void put([], [e.id]);
            w.reject(new ApiRequestError(400, 'refused', e.message || 'That change could not be saved'));
          } else {
            w.reject(new HeldChangeError(409, e.state, e.message || 'That change could not be saved'));
          }
        },
      };
      const summary = await replay(io);
      stopped = summary.stopped;
    } while (again && (!stopped || restart));

    // Whatever is still waiting will go later; the screens keep showing it. (One discarded elsewhere is done with.)
    for (const [id, w] of [...waiters]) {
      const e = entries.find((x) => x.id === id);
      if (!e || e.state === 'waiting' || e.state === 'sending') {
        waiters.delete(id);
        w.resolve(null);
      }
    }
    if (stopped === 'offline' || stopped === 'server' || stopped === 'busy') {
      failures++;
      retryTimer = setTimeout(() => void flush(), stopped === 'busy' ? BUSY_RETRY_MS : retryDelay(failures));
    } else if (!stopped) {
      failures = 0;
    }
    refreshScreens(touched);
  })().finally(() => {
    flushing = null;
    emit();
  });
  return flushing;
}

/* ───────────────────────────── Public ───────────────────────────── */

setResponseOverlay((path, data) => overlayResponse(path, data, mine()));

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    failures = 0;
    emit();
    void flush();
  });
  window.addEventListener('offline', emit);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void flush();
  });
}

export const outbox = {
  /**
   * Send a change, or keep it for later if there is no connection. Resolves with the server's answer, or
   * `null` when the change is waiting to be sent. Rejects with `ApiRequestError` when the server refuses it
   * straight away (put the screen back as before), or `HeldChangeError` when it is kept for review.
   */
  async send<T>(change: Change, madeBy?: string | null): Promise<T | null> {
    await ensureLoaded();
    const who = madeBy ?? owner;
    if (!who) return apiRequest<T>(change.method, change.path, change.method === 'DELETE' ? undefined : (change.body ?? {}));
    const entry: OutboxEntry = { ...change, id: newRequestId(), seq: 0, owner: who, createdAt: new Date().toISOString(), state: 'waiting', attempts: 0 };
    const { queue, carrier, removed } = enqueue(entries, entry);
    entries = queue;
    emit();
    await put([carrier], removed);
    for (const id of removed) {
      waiters.get(id)?.resolve(null);
      waiters.delete(id);
    }
    if (carrier.id !== entry.id || who !== owner) {
      // Folded into a change that is already waiting, or kept for someone who is no longer signed in.
      void flush();
      return null;
    }
    const answer = new Promise<T | null>((resolve, reject) => waiters.set(entry.id, { resolve: (d) => resolve(d as T | null), reject }));
    void flush();
    return answer;
  },

  /** Try to send everything now (the "Send now" button, the live stream reconnecting). */
  retry(): Promise<void> {
    failures = 0;
    return flush();
  },

  /** Who is signed in on this device: only their changes are shown and sent. */
  setOwner(next: string | null): void {
    if (next === owner) return;
    owner = next;
    emit();
    if (next) void flush();
  },

  /** Signing out: this person's unsent changes go (the sign-out screen warns about them first). */
  async discardOwner(who: string): Promise<void> {
    await ensureLoaded();
    // What another tab has added may be on the device without this one having read it.
    const gone = [...(await loadEntries()), ...entries].filter((e) => e.owner === who).map((e) => e.id);
    entries = entries.filter((e) => e.owner !== who);
    for (const id of gone) {
      waiters.get(id)?.resolve(null);
      waiters.delete(id);
    }
    emit();
    await put([], [...new Set(gone)]);
  },

  /** This browser is no longer trusted: everyone's changes go. Returns how many there were. */
  async discardAll(): Promise<number> {
    await ensureLoaded();
    const gone = [...new Set([...(await loadEntries()), ...entries].map((e) => e.id))];
    entries = [];
    for (const w of waiters.values()) w.resolve(null);
    waiters.clear();
    emit();
    await put([], gone);
    return gone.length;
  },

  /** Let a problem go: the server's version stays. */
  async discard(id: string): Promise<void> {
    const e = entries.find((x) => x.id === id);
    entries = entries.filter((x) => x.id !== id);
    emit();
    await put([], [id]);
    if (e) refreshScreens([e.topic]);
  },

  /** Apply this person's version after all (or add a removed item back, or try a refused change again). */
  async reapply(id: string): Promise<void> {
    const e = entries.find((x) => x.id === id);
    if (!e) return;
    const next = reapplied(e, newRequestId(), new Date().toISOString());
    if (!next) return;
    const { queue, carrier } = enqueue(
      entries.filter((x) => x.id !== id),
      next,
    );
    entries = queue;
    emit();
    await put([carrier], [id]);
    failures = 0;
    void flush();
  },

  /** Take back an item added on this device that has not been sent yet. False when it is already on its way. */
  async cancelTempAdd(tempId: string): Promise<boolean> {
    await ensureLoaded();
    const res = cancelTempAddIn(entries, tempId);
    if (!res) return false;
    entries = res.queue;
    emit();
    for (const id of res.removed) {
      waiters.get(id)?.resolve(null);
      waiters.delete(id);
    }
    await put([], res.removed);
    return true;
  },

  /** Resolves once nothing is being sent (or after `maxMs`), so a change that cannot be queued goes after the queued ones. */
  async idle(maxMs = 10_000): Promise<void> {
    if (!flushing) return;
    await Promise.race([flushing, new Promise((r) => setTimeout(r, maxMs))]);
  },

  /** Hear about each change once the server has it (e.g. to learn a new item's real id). */
  onSent(fn: (entry: OutboxEntry, data: unknown) => void): () => void {
    sentListeners.add(fn);
    return () => sentListeners.delete(fn);
  },

  snapshot: (): OutboxSnapshot => snapshot,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

/** What the outbox holds for the signed-in person: re-renders when it changes. */
export function useOutbox(): OutboxSnapshot {
  return useSyncExternalStore(outbox.subscribe, outbox.snapshot, outbox.snapshot);
}
