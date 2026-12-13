/**
 * Per-app state for the renewals module: a tiny key/value table (tariff,
 * hand-entered reference, cached supplier prices, job bookkeeping) and the
 * seams tests replace (the clock).
 */
import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import type { ID, RenewalView } from '@homewick/shared';
import type { Migration } from '../../core/types.js';

export const stateMigrations: Migration[] = [
  {
    id: 'renewals-002-state',
    sql: `
      CREATE TABLE renewals_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE renewals_reminder_log (
        key TEXT PRIMARY KEY,
        sent_at TEXT NOT NULL
      );
    `,
  },
];

export interface KeyValue {
  get<T>(key: string): { value: T; updatedAt: string } | null;
  set(key: string, value: unknown, at: string): void;
  remove(key: string): void;
}

export function createKeyValue(db: Database.Database): KeyValue {
  const q = {
    get: db.prepare('SELECT value, updated_at FROM renewals_state WHERE key = ?'),
    set: db.prepare(
      `INSERT INTO renewals_state (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ),
    remove: db.prepare('DELETE FROM renewals_state WHERE key = ?'),
  };
  return {
    get<T>(key: string) {
      const row = q.get.get(key) as { value: string; updated_at: string } | undefined;
      if (!row) return null;
      try {
        return { value: JSON.parse(row.value) as T, updatedAt: row.updated_at };
      } catch {
        return null;
      }
    },
    set: (key, value, at) => void q.set.run(key, JSON.stringify(value), at),
    remove: (key) => void q.remove.run(key),
  };
}

export interface RenewalsState {
  kv: KeyValue;
  /** The clock, for everything time-dependent. Tests replace it. */
  now: () => Date;
  /** Set once the app starts closing: background work must not touch the database after that. */
  closed: boolean;
}

const states = new WeakMap<FastifyInstance, RenewalsState>();

export function initState(app: FastifyInstance): RenewalsState {
  const state: RenewalsState = { kv: createKeyValue(app.db), now: () => new Date(), closed: false };
  states.set(app, state);
  return state;
}

/** The module's state for an app — throws if the module has not registered on it. */
export function renewalsState(app: FastifyInstance): RenewalsState {
  const state = states.get(app);
  if (!state) throw new Error('renewals module is not registered on this app');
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
