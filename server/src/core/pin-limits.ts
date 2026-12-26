import type Database from 'better-sqlite3';
import type { Migration } from './types.js';

/**
 * Wrong-PIN limits: how often a PIN may be guessed, and when guessing is blocked.
 * ==============================================================================
 *
 * A PIN is short, so what protects it is how few guesses anyone gets. Three counts are kept for every wrong PIN:
 *
 *   - **this person on this device** (`here`): 5 misses in 15 minutes pause that person on that device for a
 *     minute, doubling each time up to an hour. 20 misses in a day block their PIN on that device for a day.
 *     A child at the wall display, or with a tablet, can therefore not pause a parent on the parent's own phone.
 *   - **this person on every device** (`person`): 15 misses in 15 minutes, on whatever devices, pause that person
 *     everywhere for 5 minutes, doubling up to an hour: wrong PINs spread over several devices count together. A device
 *     counts towards this only until its own first pause, so one device alone never pauses anyone everywhere.
 *   - **this device, whoever it tries** (`device`): 15 misses in 15 minutes pause all PIN entry on that device
 *     for 5 minutes, doubling up to a day.
 *
 * A right PIN clears the run of misses but not how far the pauses have grown, and not the day's count: signing in
 * in between does not buy a guesser a fresh start. Both are forgotten after a day with no misses. Everything is kept
 * in the database, so a restart forgets nothing.
 *
 * Asking to join from a device nobody has approved has its own, separate limits (core/trust.ts).
 */
export const pinLimitMigrations: Migration[] = [
  {
    id: 'core-auth-005-pin-limits',
    sql: `CREATE TABLE auth_pin_limits (
      key TEXT PRIMARY KEY,
      fails INTEGER NOT NULL DEFAULT 0,
      first_at INTEGER NOT NULL DEFAULT 0,
      last_at INTEGER NOT NULL DEFAULT 0,
      level INTEGER NOT NULL DEFAULT 0,
      lock_until INTEGER NOT NULL DEFAULT 0,
      day_fails INTEGER NOT NULL DEFAULT 0,
      day_start INTEGER NOT NULL DEFAULT 0,
      blocked_until INTEGER NOT NULL DEFAULT 0
    );`,
  },
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface PinRule {
  /** This many misses within `windowMs` pause the key… */
  limit: number;
  windowMs: number;
  /** …for this long, doubling with each further pause up to `maxLockMs`. */
  baseLockMs: number;
  maxLockMs: number;
  /** This many misses in a day block the key for `blockMs` (absent: no block). */
  dayLimit?: number;
  blockMs?: number;
}

export const PIN_RULES_HERE: PinRule = { limit: 5, windowMs: 15 * MINUTE, baseLockMs: MINUTE, maxLockMs: HOUR, dayLimit: 20, blockMs: DAY };
export const PIN_RULES_PERSON: PinRule = { limit: 15, windowMs: 15 * MINUTE, baseLockMs: 5 * MINUTE, maxLockMs: HOUR };
export const PIN_RULES_DEVICE: PinRule = { limit: 15, windowMs: 15 * MINUTE, baseLockMs: 5 * MINUTE, maxLockMs: DAY };

interface Row {
  key: string;
  fails: number;
  first_at: number;
  last_at: number;
  level: number;
  lock_until: number;
  day_fails: number;
  day_start: number;
  blocked_until: number;
}

export interface PinWait {
  /** Milliseconds until the key may try again (0: may try now). */
  ms: number;
  /** The wait is a day-long block, not a short pause. */
  blocked: boolean;
}

export class PinLimits {
  private readonly get: Database.Statement;
  private readonly put: Database.Statement;
  private lastPrune = 0;

  constructor(
    private readonly db: Database.Database,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.get = db.prepare('SELECT * FROM auth_pin_limits WHERE key = ?');
    this.put = db.prepare(
      `INSERT INTO auth_pin_limits (key, fails, first_at, last_at, level, lock_until, day_fails, day_start, blocked_until)
       VALUES (@key, @fails, @first_at, @last_at, @level, @lock_until, @day_fails, @day_start, @blocked_until)
       ON CONFLICT(key) DO UPDATE SET fails = excluded.fails, first_at = excluded.first_at, last_at = excluded.last_at, level = excluded.level,
         lock_until = excluded.lock_until, day_fails = excluded.day_fails, day_start = excluded.day_start, blocked_until = excluded.blocked_until`,
    );
  }

  private row(key: string): Row | undefined {
    return this.get.get(key) as Row | undefined;
  }

  /** How long the key must wait before another try. */
  waitFor(key: string): PinWait {
    const r = this.row(key);
    if (!r) return { ms: 0, blocked: false };
    const now = this.now();
    const block = Math.max(0, r.blocked_until - now);
    const lock = Math.max(0, r.lock_until - now);
    return block >= lock ? { ms: block, blocked: block > 0 } : { ms: lock, blocked: false };
  }

  /** Wrong tries left before the key is paused. */
  triesLeft(key: string, rule: PinRule): number {
    const r = this.row(key);
    const now = this.now();
    if (!r || now - r.last_at > DAY || now - r.first_at > rule.windowMs) return rule.limit;
    return Math.max(0, rule.limit - r.fails);
  }

  /** Record a miss. Says how long the key is now paused or blocked for, if this miss did that. */
  fail(key: string, rule: PinRule): PinWait {
    const now = this.now();
    let r = this.row(key);
    // A day with no misses forgets everything about the key.
    if (r && now - r.last_at > DAY && r.blocked_until <= now && r.lock_until <= now) r = undefined;
    r ??= { key, fails: 0, first_at: now, last_at: now, level: 0, lock_until: 0, day_fails: 0, day_start: now, blocked_until: 0 };
    if (now - r.first_at > rule.windowMs) {
      r.fails = 0;
      r.first_at = now;
    }
    if (now - r.day_start > DAY) {
      r.day_fails = 0;
      r.day_start = now;
    }
    r.fails += 1;
    r.day_fails += 1;
    r.last_at = now;
    let wait: PinWait = { ms: 0, blocked: false };
    if (r.fails >= rule.limit) {
      const lock = Math.min(rule.baseLockMs * 2 ** r.level, rule.maxLockMs);
      r.lock_until = now + lock;
      r.level += 1;
      r.fails = 0;
      r.first_at = now;
      wait = { ms: lock, blocked: false };
    }
    if (rule.dayLimit && rule.blockMs && r.day_fails >= rule.dayLimit) {
      r.blocked_until = now + rule.blockMs;
      r.day_fails = 0;
      r.day_start = now;
      wait = { ms: rule.blockMs, blocked: true };
    }
    this.put.run(r);
    if (now - this.lastPrune > HOUR) this.prune();
    return wait;
  }

  /** A right PIN: the run of misses ends. How far the pauses have grown, and the day's count, stay. */
  succeed(key: string): void {
    const r = this.row(key);
    if (!r || r.fails === 0) return;
    this.put.run({ ...r, fails: 0 });
  }

  /** How many times the key has been paused since it was last quiet for a day. */
  level(key: string): number {
    return this.row(key)?.level ?? 0;
  }

  /** Forget everything about one person (their PIN was reset or replaced by someone entitled to). */
  clearPerson(memberId: string): void {
    this.db.prepare("DELETE FROM auth_pin_limits WHERE key = ? OR key LIKE ? ESCAPE '\\'").run(personKey(memberId), `${personKey(memberId).replace(/[\\%_]/g, (c) => `\\${c}`)}|%`);
  }

  private prune(): void {
    const now = this.now();
    this.lastPrune = now;
    this.db.prepare('DELETE FROM auth_pin_limits WHERE last_at < ? AND lock_until < ? AND blocked_until < ?').run(now - DAY, now, now);
  }
}

export const personKey = (memberId: string): string => `m:${memberId}`;
export const hereKey = (memberId: string, deviceId: string): string => `m:${memberId}|d:${deviceId}`;
export const deviceKey = (deviceId: string): string => `d:${deviceId}`;
