/**
 * A small in-process hook for modules that mirror the calendar somewhere else
 * (Google Calendar sync): they are told about every change a person makes to
 * a local event through the HTTP routes, after it has been committed, and get
 * the calendar's own store to write changes that arrive from outside.
 *
 * Writes made straight through `store` are NOT announced — that is what keeps
 * a change that came from outside from being sent straight back out.
 */
import type { FastifyInstance } from 'fastify';
import type { ID } from '@homewick/shared';
import { createStore, type EventRecord, type Store } from './store.js';

export type LocalEventChange =
  | {
      kind: 'saved';
      event: EventRecord;
      /** The stored event before this change; null when it was just created. */
      previous: EventRecord | null;
      /** For an event split off a repeating series ("just this one" / "this and following"): the series it came from. */
      parentId?: ID;
    }
  | { kind: 'deleted'; event: EventRecord };

export type LocalChangeListener = (changes: LocalEventChange[]) => void;

export interface CalendarHooks {
  /** The calendar module's tables and queries. */
  readonly store: Store;
  /** Be told about edits made through the event routes. Returns a function that stops listening. */
  onLocalChange(listener: LocalChangeListener): () => void;
  /** Called by the event routes after a commit. A failing listener is logged, never thrown. */
  emit(changes: LocalEventChange[]): void;
  /** Say which changed dates live on somewhere else only while their series does. */
  holdSeries(needs: (detachedId: ID) => boolean): void;
  /** Does this changed date need its series to be kept, even with no dates of its own left? */
  holdsSeries(detachedId: ID): boolean;
}

const registry = new WeakMap<FastifyInstance, CalendarHooks>();

/** The hooks for this app (created on first use, so registration order does not matter). */
export function calendarHooks(app: FastifyInstance): CalendarHooks {
  let hooks = registry.get(app);
  if (!hooks) {
    const listeners = new Set<LocalChangeListener>();
    const holders: ((detachedId: ID) => boolean)[] = [];
    hooks = {
      store: createStore(app.db),
      onLocalChange(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      holdSeries: (needs) => void holders.push(needs),
      holdsSeries: (detachedId) => holders.some((needs) => needs(detachedId)),
      emit(changes) {
        if (changes.length === 0) return;
        for (const listener of listeners) {
          try {
            listener(changes);
          } catch (err) {
            app.log.warn({ err }, 'calendar change listener failed');
          }
        }
      },
    };
    registry.set(app, hooks);
  }
  return hooks;
}
