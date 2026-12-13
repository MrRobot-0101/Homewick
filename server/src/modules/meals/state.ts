/**
 * Per-app state for the meals module: a tiny key/value table (settings, job bookkeeping) and
 * the seams tests replace (the clock, the page fetcher, the random seed).
 */
import type { FastifyInstance } from 'fastify';
import type { IsoDate, MealSettings, MealSlot } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { localDate, nowIso } from '../../core/util.js';
import type { PageFetcher } from './importer.js';

export const stateMigrations: Migration[] = [
  {
    id: 'meals-001-state',
    sql: `
      CREATE TABLE meals_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
];

export interface MealsState {
  /** The clock, for everything time-dependent. Tests replace it. */
  now: () => Date;
  /** Fetches a web page for the recipe importer. Tests replace it; the default refuses private addresses. */
  fetchPage: PageFetcher | null;
  /** Seed used by "Plan my week" when the caller gives none. Tests set it; otherwise it comes from the clock. */
  seed: (() => number) | null;
  get<T>(key: string): T | null;
  set(key: string, value: unknown): void;
  /** Household-local today. */
  today(): IsoDate;
  timezone(): string;
  settings(): MealSettings;
  saveSettings(next: MealSettings): void;
}

const states = new WeakMap<FastifyInstance, MealsState>();

export const DEFAULT_SETTINGS: MealSettings = {
  slots: ['dinner'],
  weeklyBudget: null,
  defaultServings: null,
  defrostNudge: true,
  defrostTime: '07:30',
  tonightReminder: true,
  tonightReminderTime: '16:00',
  shoppingListId: null,
  shoppingDay: null,
};

/** 0 = Sunday … 6 = Saturday, or null for "no set day" (anything else saved is read as no set day). */
export const asShoppingDay = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 6 ? v : null);

export const SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner'];
export const slotOrder = (slot: MealSlot): number => SLOTS.indexOf(slot);

function safeTimezone(tz: unknown): string {
  if (typeof tz !== 'string' || !tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

export function initState(app: FastifyInstance): MealsState {
  const q = {
    get: app.db.prepare('SELECT value FROM meals_state WHERE key = ?'),
    set: app.db.prepare(
      `INSERT INTO meals_state (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ),
  };
  const state: MealsState = {
    now: () => new Date(),
    fetchPage: null,
    seed: null,
    get<T>(key: string): T | null {
      const row = q.get.get(key) as { value: string } | undefined;
      if (!row) return null;
      try {
        return JSON.parse(row.value) as T;
      } catch {
        return null;
      }
    },
    set(key, value) {
      q.set.run(key, JSON.stringify(value), nowIso());
    },
    timezone: () => safeTimezone(app.settings.get().timezone),
    today: () => localDate(state.timezone(), state.now()),
    settings() {
      const saved = state.get<Partial<MealSettings>>('settings') ?? {};
      const merged = { ...DEFAULT_SETTINGS, ...saved };
      const slots = SLOTS.filter((s) => s === 'dinner' || (Array.isArray(merged.slots) && merged.slots.includes(s)));
      return { ...merged, slots, shoppingDay: asShoppingDay(merged.shoppingDay) };
    },
    saveSettings(next) {
      state.set('settings', next);
    },
  };
  states.set(app, state);
  return state;
}

/** The module's state for an app — throws if the module has not registered on it. */
export function mealsState(app: FastifyInstance): MealsState {
  const state = states.get(app);
  if (!state) throw new Error('meals module is not registered on this app');
  return state;
}
