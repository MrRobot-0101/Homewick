/**
 * Following a command up when Home Assistant did not answer in time.
 *
 * Home Assistant only answers a service call once the device has. A slow device (a Zigbee lock,
 * a boiler, "all off" over twenty bulbs) makes the call time out even though the instruction went
 * out — or it may not have got through at all. Homewick never calls that a success: the command is
 * "Confirmation pending" and Homewick watches the device's real state (changes as they arrive, and a
 * fresh read every few seconds) until it either shows the change ('confirmed') or the window runs
 * out: 'unsuccessful' when the device is answering but did not change, 'unknown' when it (or Home
 * Assistant) went quiet. Nothing is ever sent again from here: a retry is the caller's decision
 * (only lights may retry, once, in `runtime.call`).
 *
 * Followed in memory, with a small note of what is still pending kept in the database: if Homewick
 * restarts before a command is confirmed, it comes back as "Homewick couldn't confirm" (outcome
 * 'unknown') rather than silently vanishing. Nothing is ever sent again after a restart.
 */
import type { ID, SmartCommandStatus, SmartConfirmation } from '@homewick/shared';
import { newId } from '../../core/util.js';
import type { HaState } from './ha.js';
import { isAvailable } from './read.js';

export interface Expectation {
  thingId: ID;
  entityId: string;
  /** What the family calls it. */
  name: string;
  /** True once Home Assistant shows the change. */
  met(s: HaState | null): boolean;
  /** For "Hallway light did not turn on": "turn on", "change to 20°". */
  what: string;
}

export interface Tracked {
  id: ID;
  /** The sessions that asked (two people pressing the same thing at once share one command). */
  sessions: Set<string>;
  expect: Expectation[];
  sentAt: number;
  deadline: number;
  outcome: SmartConfirmation;
  message: string;
  settledAt: number | null;
}

/** What is kept of a pending command across a restart: no functions, nothing secret. */
export interface SavedCommand {
  id: ID;
  sessions: string[];
  sentAt: number;
  expect: Pick<Expectation, 'thingId' | 'entityId' | 'name' | 'what'>[];
}

export interface TrackerDeps {
  now(): number;
  state(entityId: string): HaState | null;
  connected(): boolean;
  /** Read one state again from Home Assistant (best effort). */
  refresh(entityId: string): Promise<unknown>;
  /** A command settled (or its pending state changed): tell the browsers. */
  changed(): void;
  /** Called once when a command settles. */
  settled?(t: Tracked): void;
  windowMs(): number;
  /** How often to read pending states again. */
  refreshMs(): number;
  /** The commands still pending when Homewick last stopped (read once, at start). */
  loadPending?(): SavedCommand[];
  /** Keep the list of pending commands (empty when none). */
  savePending?(list: SavedCommand[]): void;
}

/** How long a settled command can still be asked about. */
const KEEP_MS = 10 * 60_000;
/** How long a failed or unknown outcome is shown on the device itself. */
const SHOW_MS = 2 * 60_000;

const names = (list: Expectation[]): string => {
  const n = [...new Set(list.map((e) => e.name))];
  if (n.length <= 1) return n[0] ?? 'It';
  return n.length > 3 ? `${n.slice(0, 2).join(', ')} and ${n.length - 2} more` : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
};

export function createTracker(deps: TrackerDeps) {
  const all = new Map<ID, Tracked>();
  let timer: NodeJS.Timeout | null = null;
  let lastRefresh = 0;
  let refreshing = false;

  /** Note what is still pending, so a restart can own up to it. */
  function persist(): void {
    if (!deps.savePending) return;
    const list: SavedCommand[] = [...all.values()]
      .filter((t) => t.outcome === 'pending')
      .map((t) => ({ id: t.id, sessions: [...t.sessions], sentAt: t.sentAt, expect: t.expect.map(({ thingId, entityId, name, what }) => ({ thingId, entityId, name, what })) }));
    try {
      deps.savePending(list);
    } catch {
      /* keeping the note is best effort */
    }
  }

  function settle(t: Tracked, outcome: SmartConfirmation, message: string): void {
    if (t.outcome !== 'pending') return;
    t.outcome = outcome;
    t.message = message;
    t.settledAt = deps.now();
    persist();
    try {
      deps.settled?.(t);
    } catch {
      /* a listener's problem is not the command's */
    }
  }

  // Commands that were still pending when Homewick stopped: it can no longer tell whether they worked.
  const restarted = (() => {
    try {
      return deps.loadPending?.() ?? [];
    } catch {
      return [];
    }
  })();
  if (restarted.length) {
    const now = deps.now();
    for (const s of restarted) {
      if (!s || typeof s.id !== 'string' || !Array.isArray(s.expect) || !s.expect.length) continue;
      const expect: Expectation[] = s.expect.map((e) => ({ ...e, met: () => false }));
      const what = expect.length === 1 ? expect[0].what : 'what was asked';
      all.set(s.id, {
        id: s.id,
        sessions: new Set(Array.isArray(s.sessions) ? s.sessions : []),
        expect,
        sentAt: typeof s.sentAt === 'number' ? s.sentAt : now,
        deadline: now,
        outcome: 'unknown',
        message: `Homewick restarted before it could confirm whether ${names(expect)} did ${what}. Check it before trying again.`,
        settledAt: now,
      });
    }
    persist();
  }

  function evaluate(t: Tracked, now: number): boolean {
    if (t.outcome !== 'pending') return false;
    const missing = t.expect.filter((e) => !e.met(deps.state(e.entityId)));
    if (!missing.length) {
      settle(t, 'confirmed', t.expect.length === 1 ? `${t.expect[0].name}: done.` : 'All done.');
      return true;
    }
    if (now < t.deadline) return false;
    const quiet = !deps.connected() || missing.some((e) => !isAvailable(deps.state(e.entityId)));
    if (quiet) {
      settle(t, 'unknown', `Homewick could not tell whether ${names(missing)} did ${missing.length === 1 ? missing[0].what : 'what was asked'}. Check it before trying again.`);
    } else {
      settle(t, 'unsuccessful', `${names(missing)} did not ${missing.length === 1 ? missing[0].what : 'change'}.`);
    }
    return true;
  }

  function sweep(): void {
    const now = deps.now();
    let changed = false;
    for (const t of all.values()) {
      if (evaluate(t, now)) changed = true;
      if (t.settledAt !== null && now - t.settledAt > KEEP_MS) all.delete(t.id);
    }
    if (changed) deps.changed();
    const pending = [...all.values()].filter((t) => t.outcome === 'pending');
    if (!pending.length) {
      if (timer) clearInterval(timer);
      timer = null;
      return;
    }
    // Ask Home Assistant directly every few seconds as well: a change can be missed, and without the
    // live connection nothing else would tell us for twenty seconds.
    if (!refreshing && now - lastRefresh >= deps.refreshMs() && deps.connected()) {
      lastRefresh = now;
      refreshing = true;
      const ids = [...new Set(pending.flatMap((t) => t.expect.map((e) => e.entityId)))].slice(0, 25);
      void Promise.all(ids.map((id) => deps.refresh(id).catch(() => undefined))).finally(() => {
        refreshing = false;
      });
    }
  }

  function ensureTimer(): void {
    if (timer) return;
    timer = setInterval(sweep, 500);
    timer.unref();
  }

  return {
    /** Start following a command that went out but was not answered in time. */
    follow(sessionId: string, expect: Expectation[]): Tracked {
      const now = deps.now();
      const t: Tracked = { id: newId(), sessions: new Set([sessionId]), expect, sentAt: now, deadline: now + deps.windowMs(), outcome: 'pending', message: 'Confirmation pending.', settledAt: null };
      all.set(t.id, t);
      // The change may already be showing.
      evaluate(t, now);
      if (t.outcome === 'pending') persist();
      ensureTimer();
      return t;
    },

    /** Someone else asked for exactly the same thing at the same moment: they may follow it too. */
    share(id: ID, sessionId: string): void {
      const t = all.get(id);
      if (!t) return;
      t.sessions.add(sessionId);
      if (t.outcome === 'pending') persist();
    },

    /** Look again now (a state just changed). */
    check(): void {
      if ([...all.values()].some((t) => t.outcome === 'pending')) sweep();
    },

    /** A new command for these things: earlier pending ones for them can no longer be judged. */
    supersede(thingIds: ID[]): void {
      const ids = new Set(thingIds);
      for (const t of all.values()) {
        if (t.outcome !== 'pending' || !t.expect.some((e) => ids.has(e.thingId))) continue;
        settle(t, 'unknown', `${names(t.expect)} was changed again before Homewick could confirm this.`);
      }
    },

    status(id: ID, sessionId: string): SmartCommandStatus | null {
      const t = all.get(id);
      if (!t || !t.sessions.has(sessionId)) return null;
      // Whoever asks may be the first to notice it settled: other screens still say "pending".
      if (evaluate(t, deps.now())) deps.changed();
      return { id: t.id, outcome: t.outcome, message: t.message, settledAt: t.settledAt === null ? null : new Date(t.settledAt).toISOString() };
    },

    /** What to show on a device: pending, or a recent failure. Null when there is nothing to say. */
    latestFor(thingId: ID): SmartConfirmation | null {
      const now = deps.now();
      let latest: Tracked | null = null;
      for (const t of all.values()) {
        if (!t.expect.some((e) => e.thingId === thingId)) continue;
        if (!latest || t.sentAt >= latest.sentAt) latest = t;
      }
      if (!latest) return null;
      if (latest.outcome === 'pending') return 'pending';
      if (latest.outcome === 'confirmed' || latest.settledAt === null || now - latest.settledAt > SHOW_MS) return null;
      return latest.outcome;
    },

    pending(): Tracked[] {
      return [...all.values()].filter((t) => t.outcome === 'pending');
    },

    close(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export type Tracker = ReturnType<typeof createTracker>;
