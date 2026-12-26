/**
 * Per-app state for the vehicles module: a small key/value table (the electricity set-up, cached
 * half-hourly prices, job bookkeeping) and the seams tests replace (the clock and `fetch`).
 */
import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import type { Migration } from '../../core/types.js';
import type { FetchLike } from './octopus.js';

export const stateMigrations: Migration[] = [
  {
    id: 'vehicles-002-state',
    sql: `
      CREATE TABLE vehicles_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
];

export interface KeyValue {
  get<T>(key: string): T | null;
  set(key: string, value: unknown): void;
  remove(key: string): void;
}

function createKeyValue(db: Database.Database, now: () => Date): KeyValue {
  const q = {
    get: db.prepare('SELECT value FROM vehicles_state WHERE key = ?'),
    set: db.prepare(
      `INSERT INTO vehicles_state (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ),
    remove: db.prepare('DELETE FROM vehicles_state WHERE key = ?'),
  };
  return {
    get<T>(key: string) {
      const row = q.get.get(key) as { value: string } | undefined;
      if (!row) return null;
      try {
        return JSON.parse(row.value) as T;
      } catch {
        return null;
      }
    },
    set: (key, value) => void q.set.run(key, JSON.stringify(value), now().toISOString()),
    remove: (key) => void q.remove.run(key),
  };
}

/** Where per-vehicle bookkeeping lives in the key/value table. */
export const stateKeys = {
  /** Kinds ("tax", "mot") the family deleted, so the weekly DVLA check does not put them back. */
  dismissed: (vehicleId: string): string => `dvla.dismissed.${vehicleId}`,
  /** The last DVLA look-up that did not work, for backing off. */
  dvlaAttempt: (vehicleId: string): string => `dvla.attempt.${vehicleId}`,
  /** When DVLA was last asked about a vehicle (worked or not), for the once-a-day limit. */
  dvlaAsked: (vehicleId: string): string => `dvla.asked.${vehicleId}`,
  /** A DVLA answer kept for a day, by registration and key fingerprint. */
  dvlaCache: (registration: string): string => `dvla.cache.${registration}`,
  /** What had been looked up when the registration changed, until a look-up says whether it is the same car. */
  dvlaFormer: (vehicleId: string): string => `dvla.former.${vehicleId}`,
  /** Which reminders have gone out for a key date that falls due by mileage. */
  reminded: (dateId: string): string => `remind.${dateId}`,
};

export interface VehiclesState {
  kv: KeyValue;
  /** The clock, for everything time-dependent. Tests replace it. */
  now: () => Date;
  /** Outbound HTTP. Defaults to the global `fetch`, looked up at call time. Tests replace it. */
  fetch: FetchLike;
  /** Set once the app starts closing: background work must not touch the database after that. */
  closed: boolean;
}

const states = new WeakMap<FastifyInstance, VehiclesState>();

export function initState(app: FastifyInstance): VehiclesState {
  const state: VehiclesState = {
    kv: undefined as unknown as KeyValue,
    now: () => new Date(),
    fetch: (input, init) => globalThis.fetch(input, init),
    closed: false,
  };
  state.kv = createKeyValue(app.db, () => state.now());
  states.set(app, state);
  app.addHook('onClose', async () => {
    state.closed = true;
  });
  return state;
}

/** The module's state for an app — throws if the module has not registered on it. */
export function vehiclesState(app: FastifyInstance): VehiclesState {
  const state = states.get(app);
  if (!state) throw new Error('vehicles module is not registered on this app');
  return state;
}

/** The household timezone, or UTC when the stored value is not a usable IANA name. */
export function safeTimezone(tz: unknown): string {
  if (typeof tz !== 'string' || !tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}
