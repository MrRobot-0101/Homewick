/**
 * Shared plumbing for the house module: calendar maths (pure, tested), zod building blocks,
 * tiny insert/update helpers, the key/value table and the per-app context (database, clock).
 */
import { z } from 'zod';
import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import type { AgendaItem, IsoDate } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import type { FastifyRequest } from 'fastify';
import { localDate, localTime, parse } from '../../core/util.js';

/* ───────────────────────────────── Calendar maths ───────────────────────────── */

const parts = (date: IsoDate): [number, number, number] => {
  const [y, m, d] = date.split('-').map(Number);
  return [y, m, d];
};
const pad = (n: number) => String(n).padStart(2, '0');

/** "YYYY-MM-DD" that is also a real calendar day (rejects 2026-02-30). */
export function isRealDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = parts(value);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  const ms = (date: IsoDate) => {
    const [y, m, d] = parts(date);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((ms(to) - ms(from)) / 86_400_000);
}

/** Add calendar months, clamping to the end of a shorter month (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const [y, m, d] = parts(date);
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (((index % 12) + 12) % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(Math.min(d, lastDay))}`;
}

/** Complete calendar months from `from` to `to` (0 when `to` is not after `from`). */
export function wholeMonthsBetween(from: IsoDate, to: IsoDate): number {
  if (to <= from) return 0;
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  const months = (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
  return Math.max(0, months);
}

/** Months from `from` to `to`, counting a part month as one (how many monthly payments are left). */
export function monthsUntil(from: IsoDate, to: IsoDate): number {
  if (to <= from) return 0;
  const whole = wholeMonthsBetween(from, to);
  return addMonths(from, whole) < to ? whole + 1 : whole;
}

/** The next date on or after `today` that falls on `day` of the month (clamped to shorter months). */
export function nextDayOfMonth(today: IsoDate, day: number): IsoDate {
  const [y, m] = parts(today);
  const inMonth = (year: number, month: number): IsoDate => {
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${year}-${pad(month)}-${pad(Math.min(day, last))}`;
  };
  const thisMonth = inMonth(y, m);
  if (thisMonth >= today) return thisMonth;
  return m === 12 ? inMonth(y + 1, 1) : inMonth(y, m + 1);
}

/** Pounds rounded to pence. */
export const money = (n: number): number => Math.round(n * 100) / 100;

/** "7 December 2026". */
export function longDate(date: IsoDate): string {
  const [y, m, d] = parts(date);
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** "£1,250" / "£89.50". */
export function pounds(amount: number): string {
  const whole = Number.isInteger(money(amount));
  return `£${money(amount).toLocaleString('en-GB', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}

/* ────────────────────────────────── Validation ──────────────────────────────── */

export const zDate = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
export const zText = (max: number) => z.string().trim().max(max);
export const zName = (max = 120) => z.string().trim().min(1, 'give it a name').max(max);
export const zMoney = z.number().finite().min(0, 'cannot be negative').max(100_000_000);
export const zDayOfMonth = z.number().int().min(1).max(31);
export const zPercent = z.number().finite().min(0, 'cannot be negative').max(100);
export const zReminders = z.array(z.number().int().min(0).max(120)).max(8);

/** Reminder days, unique and largest first. */
export const tidyReminders = (days: number[]): number[] => [...new Set(days)].sort((a, b) => b - a);

export function jsonNumbers(text: string): number[] {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0) : [];
  } catch {
    return [];
  }
}

/* ─────────────────────────────────── Storage ────────────────────────────────── */

type Cell = string | number | null;

/**
 * Turn a (validated) contract object into column values. `map` is contract key → column name and is
 * always written in code, never taken from a request. Keys that are `undefined` are left out, so the
 * same helper serves create (after defaults) and patch. Booleans become 0/1.
 */
export function toColumns(input: Record<string, unknown>, map: Record<string, string>): Record<string, Cell> {
  const out: Record<string, Cell> = {};
  for (const [key, column] of Object.entries(map)) {
    const v = input[key];
    if (v === undefined) continue;
    out[column] = typeof v === 'boolean' ? (v ? 1 : 0) : (v as Cell);
  }
  return out;
}

export function insertRow(db: Database.Database, table: string, row: Record<string, Cell>): void {
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`).run(row);
}

export function updateRow(db: Database.Database, table: string, id: string, cols: Record<string, Cell>): void {
  const names = Object.keys(cols);
  if (!names.length) return;
  db.prepare(`UPDATE ${table} SET ${names.map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`).run({ ...cols, id });
}

export const commonMigrations: Migration[] = [
  {
    id: 'house-001-kv',
    sql: `CREATE TABLE house_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  },
];

/* ─────────────────────────────────── Context ────────────────────────────────── */

export interface HouseCtx {
  app: FastifyInstance;
  db: Database.Database;
  /** The clock. Tests replace it. */
  now: () => Date;
  /** Household-local today. */
  today(): IsoDate;
  /** Household-local time of day now, "HH:mm". */
  time(): string;
  /** The household timezone (a usable IANA name). */
  tz(): string;
  kvGet<T>(key: string): T | null;
  kvSet(key: string, value: unknown): void;
  /** Tell an open Money screen that a figure it adds up (mortgage, bill, job, project) has changed. */
  costsChanged(): void;
}

const contexts = new WeakMap<FastifyInstance, HouseCtx>();

export function createCtx(app: FastifyInstance): HouseCtx {
  const get = app.db.prepare('SELECT value FROM house_kv WHERE key = ?');
  const set = app.db.prepare('INSERT INTO house_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const ctx: HouseCtx = {
    app,
    db: app.db,
    now: () => new Date(),
    tz() {
      const tz = app.settings.get().timezone;
      try {
        new Intl.DateTimeFormat('en-GB', { timeZone: tz });
        return tz;
      } catch {
        return 'Europe/London';
      }
    },
    today() {
      return localDate(ctx.tz(), ctx.now());
    },
    time() {
      return localTime(ctx.tz(), ctx.now());
    },
    kvGet<T>(key: string): T | null {
      const row = get.get(key) as { value: string } | undefined;
      if (!row) return null;
      try {
        return JSON.parse(row.value) as T;
      } catch {
        return null;
      }
    },
    kvSet: (key, value) => void set.run(key, JSON.stringify(value)),
    costsChanged() {
      if (app.moduleEnabled('money')) app.bus.publish('money');
    },
  };
  contexts.set(app, ctx);
  return ctx;
}

/** The module's context for an app (tests use it to move the clock). */
export function houseCtx(app: FastifyInstance): HouseCtx {
  const ctx = contexts.get(app);
  if (!ctx) throw new Error('house module is not registered on this app');
  return ctx;
}

/* ─────────────────────────────────── Agenda ─────────────────────────────────── */

/** An adults-only agenda item from the house module, with the fields that never vary filled in. */
export function agendaItem(item: Pick<AgendaItem, 'id' | 'date' | 'title' | 'icon' | 'url'> & Partial<AgendaItem>): AgendaItem {
  return {
    module: 'house',
    endDate: null,
    time: null,
    detail: null,
    memberIds: [],
    adultOnly: true,
    hiddenFrom: [],
    remindDaysBefore: [],
    notifyKind: 'house',
    ...item,
  };
}

export const inRange = (date: IsoDate | null, from: IsoDate, to: IsoDate): date is IsoDate => date !== null && date >= from && date <= to;

/** Route config for everything that is for grown-ups only. */
export const ADULT = { config: { adult: true } } as const;

/**
 * The query string of a list route, checked: each named parameter at most once and a sensible
 * length (`?q=a&q=b` arrives as an array, which is a bad request rather than a crash).
 */
export function parseQuery<K extends string>(query: unknown, names: readonly K[], max = 200): Partial<Record<K, string>> {
  const once = z.string({ error: (iss) => (iss.input === undefined ? undefined : 'give it once, not several times') }).max(max).optional();
  const shape = Object.fromEntries(names.map((n) => [n, once])) as Record<K, typeof once>;
  return parse(z.object(shape), query ?? {}) as Partial<Record<K, string>>;
}

/** The signed-in member making a request (null for a wall display or Homewick itself). */
export const memberOf = (req: FastifyRequest): string | null => req.auth?.memberId ?? null;

export const idParam = (req: { params: unknown }, name = 'id'): string => String((req.params as Record<string, string>)[name] ?? '');

/** Whether this member is a grown-up, for the buttons on notifications (the routes check the request's own role). */
export const isGrownUp = (ctx: Pick<HouseCtx, 'app'>, memberId: string): boolean => {
  const role = ctx.app.listMembers().find((m) => m.id === memberId)?.role;
  return role === 'admin' || role === 'adult';
};
/** How close a date has to be before a notification offers to mark it done. */
export const NEAR_DAYS = 30;
