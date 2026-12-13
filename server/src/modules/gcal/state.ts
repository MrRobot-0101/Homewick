/** Per-app state for Google Calendar sync: the store, the engine and the injectable outside world. */
import type { FastifyInstance } from 'fastify';
import type { FetchFn } from './google.js';
import type { GcalStore } from './store.js';
import type { Engine } from './sync.js';

export interface GcalState {
  store: GcalStore;
  engine: Engine;
  /** How Homewick reaches Google. Tests swap in a scripted fake. */
  fetch: FetchFn;
  /** The clock (epoch milliseconds), for token expiry, state expiry and retry timing. */
  now: () => number;
}

const states = new WeakMap<FastifyInstance, GcalState>();

export function initState(app: FastifyInstance, state: GcalState): GcalState {
  states.set(app, state);
  return state;
}

/** The module's state for an app (tests use it to script Google and move the clock). */
export function gcalState(app: FastifyInstance): GcalState {
  const state = states.get(app);
  if (!state) throw new Error('The gcal module is not registered on this app');
  return state;
}
