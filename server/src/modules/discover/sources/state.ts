import type Database from 'better-sqlite3';
import type { DiscoverSourceRun, IsoDateTime } from '@homewick/shared';
import type { Migration } from '../../../core/types.js';

/**
 * Per-source state for the Discover sources framework (see `types.ts`).
 * Migration ids 002–009 belong to the events work; offers uses 010 onwards.
 */
export const sourceMigrations: Migration[] = [
  {
    id: 'discover-002-sources',
    sql: `
      CREATE TABLE discover_sources (
        id                   TEXT PRIMARY KEY,
        enabled              INTEGER,               -- NULL = the adapter's default
        secret               TEXT NOT NULL DEFAULT '',
        config               TEXT NOT NULL DEFAULT '[]',
        cursor               TEXT,
        last_attempt_at      TEXT,
        last_success_at      TEXT,
        last_error_at        TEXT,
        last_error           TEXT,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        backoff_until        TEXT,
        next_run_at          TEXT,
        calls_day            TEXT,
        calls_today          INTEGER NOT NULL DEFAULT 0,
        calls_total          INTEGER NOT NULL DEFAULT 0,
        items_found          INTEGER NOT NULL DEFAULT 0,
        duplicates_removed   INTEGER NOT NULL DEFAULT 0,
        note                 TEXT
      );

      CREATE TABLE discover_source_runs (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id   TEXT NOT NULL,
        started_at  TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        ok          INTEGER NOT NULL,
        trigger     TEXT NOT NULL,
        api_calls   INTEGER NOT NULL DEFAULT 0,
        items       INTEGER NOT NULL DEFAULT 0,
        added       INTEGER NOT NULL DEFAULT 0,
        updated     INTEGER NOT NULL DEFAULT 0,
        cancelled   INTEGER NOT NULL DEFAULT 0,
        duplicates  INTEGER NOT NULL DEFAULT 0,
        not_modified INTEGER NOT NULL DEFAULT 0,
        error       TEXT
      );
      CREATE INDEX discover_source_runs_by_source ON discover_source_runs (source_id, id);
    `,
  },
];

export interface SourceStateRow {
  id: string;
  enabled: boolean | null;
  secret: string;
  config: string[];
  cursor: string | null;
  lastAttemptAt: IsoDateTime | null;
  lastSuccessAt: IsoDateTime | null;
  lastErrorAt: IsoDateTime | null;
  lastError: string | null;
  consecutiveFailures: number;
  backoffUntil: IsoDateTime | null;
  nextRunAt: IsoDateTime | null;
  callsDay: string | null;
  callsToday: number;
  callsTotal: number;
  itemsFound: number;
  duplicatesRemoved: number;
  note: string | null;
}

interface RawRow {
  id: string;
  enabled: number | null;
  secret: string;
  config: string;
  cursor: string | null;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_error_at: string | null;
  last_error: string | null;
  consecutive_failures: number;
  backoff_until: string | null;
  next_run_at: string | null;
  calls_day: string | null;
  calls_today: number;
  calls_total: number;
  items_found: number;
  duplicates_removed: number;
  note: string | null;
}

const toRow = (r: RawRow): SourceStateRow => ({
  id: r.id,
  enabled: r.enabled === null ? null : r.enabled === 1,
  secret: r.secret,
  config: parseLines(r.config),
  cursor: r.cursor,
  lastAttemptAt: r.last_attempt_at,
  lastSuccessAt: r.last_success_at,
  lastErrorAt: r.last_error_at,
  lastError: r.last_error,
  consecutiveFailures: r.consecutive_failures,
  backoffUntil: r.backoff_until,
  nextRunAt: r.next_run_at,
  callsDay: r.calls_day,
  callsToday: r.calls_today,
  callsTotal: r.calls_total,
  itemsFound: r.items_found,
  duplicatesRemoved: r.duplicates_removed,
  note: r.note,
});

const RUNS_KEPT = 20;

function parseLines(text: string): string[] {
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export class SourceStateStore {
  constructor(private readonly db: Database.Database) {}

  get(id: string): SourceStateRow {
    this.db.prepare('INSERT OR IGNORE INTO discover_sources (id) VALUES (?)').run(id);
    return toRow(this.db.prepare('SELECT * FROM discover_sources WHERE id = ?').get(id) as RawRow);
  }

  setEnabled(id: string, enabled: boolean | null): void {
    this.get(id);
    this.db.prepare('UPDATE discover_sources SET enabled = ?, backoff_until = NULL, next_run_at = NULL WHERE id = ?').run(enabled === null ? null : enabled ? 1 : 0, id);
  }

  setSecret(id: string, secret: string): void {
    this.get(id);
    // A new key deserves a fresh try: clear the failure streak and back-off.
    this.db
      .prepare('UPDATE discover_sources SET secret = ?, consecutive_failures = 0, backoff_until = NULL, next_run_at = NULL, cursor = NULL WHERE id = ?')
      .run(secret, id);
  }

  setConfig(id: string, lines: string[]): void {
    this.get(id);
    this.db
      .prepare('UPDATE discover_sources SET config = ?, consecutive_failures = 0, backoff_until = NULL, next_run_at = NULL, cursor = NULL WHERE id = ?')
      .run(JSON.stringify(lines), id);
  }

  /** As if never tried: the next look at what is due reads it, whatever its usual interval. */
  readSoon(id: string): void {
    this.get(id);
    this.db.prepare('UPDATE discover_sources SET last_attempt_at = NULL, next_run_at = NULL, backoff_until = NULL, consecutive_failures = 0 WHERE id = ?').run(id);
  }

  /** Count calls against the household-local day `day` ("YYYY-MM-DD"). */
  addCalls(id: string, day: string, calls: number): void {
    if (calls <= 0) return;
    this.get(id);
    this.db
      .prepare(
        `UPDATE discover_sources
            SET calls_today = CASE WHEN calls_day = @day THEN calls_today + @calls ELSE @calls END,
                calls_day = @day,
                calls_total = calls_total + @calls
          WHERE id = @id`,
      )
      .run({ id, day, calls });
  }

  callsToday(id: string, day: string): number {
    const row = this.get(id);
    return row.callsDay === day ? row.callsToday : 0;
  }

  recordAttempt(id: string, at: IsoDateTime): void {
    this.get(id);
    this.db.prepare('UPDATE discover_sources SET last_attempt_at = ? WHERE id = ?').run(at, id);
  }

  recordSuccess(id: string, s: { at: IsoDateTime; nextRunAt: IsoDateTime; cursor: string | null | undefined; itemsFound: number | null; duplicates: number; note: string | null }): void {
    this.get(id);
    this.db
      .prepare(
        `UPDATE discover_sources
            SET last_success_at = @at, consecutive_failures = 0, backoff_until = NULL, next_run_at = @nextRunAt,
                items_found = COALESCE(@itemsFound, items_found),
                duplicates_removed = duplicates_removed + @duplicates, note = @note
                ${s.cursor === undefined ? '' : ', cursor = @cursor'}
          WHERE id = @id`,
      )
      .run({ id, at: s.at, nextRunAt: s.nextRunAt, itemsFound: s.itemsFound, duplicates: s.duplicates, note: s.note, ...(s.cursor === undefined ? {} : { cursor: s.cursor }) });
  }

  recordFailure(id: string, f: { at: IsoDateTime; error: string; backoffUntil: IsoDateTime }): number {
    this.get(id);
    this.db
      .prepare(
        `UPDATE discover_sources
            SET last_error_at = @at, last_error = @error, consecutive_failures = consecutive_failures + 1,
                backoff_until = @backoffUntil, next_run_at = @backoffUntil
          WHERE id = @id`,
      )
      .run({ id, at: f.at, error: f.error.slice(0, 300), backoffUntil: f.backoffUntil });
    return this.get(id).consecutiveFailures;
  }

  addRun(id: string, run: DiscoverSourceRun): void {
    this.db
      .prepare(
        `INSERT INTO discover_source_runs (source_id, started_at, finished_at, ok, trigger, api_calls, items, added, updated, cancelled, duplicates, not_modified, error)
         VALUES (@id, @startedAt, @finishedAt, @ok, @trigger, @apiCalls, @items, @added, @updated, @cancelled, @duplicatesRemoved, @notModified, @error)`,
      )
      .run({ id, ...run, ok: run.ok ? 1 : 0, notModified: run.notModified ? 1 : 0 });
    this.db
      .prepare(
        `DELETE FROM discover_source_runs WHERE source_id = ? AND id NOT IN
           (SELECT id FROM discover_source_runs WHERE source_id = ? ORDER BY id DESC LIMIT ${RUNS_KEPT})`,
      )
      .run(id, id);
  }

  runs(id: string): DiscoverSourceRun[] {
    const rows = this.db.prepare('SELECT * FROM discover_source_runs WHERE source_id = ? ORDER BY id DESC').all(id) as {
      started_at: string;
      finished_at: string;
      ok: number;
      trigger: string;
      api_calls: number;
      items: number;
      added: number;
      updated: number;
      cancelled: number;
      duplicates: number;
      not_modified: number;
      error: string | null;
    }[];
    return rows.map((r) => ({
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      ok: r.ok === 1,
      trigger: r.trigger,
      apiCalls: r.api_calls,
      items: r.items,
      added: r.added,
      updated: r.updated,
      cancelled: r.cancelled,
      duplicatesRemoved: r.duplicates,
      notModified: r.not_modified === 1,
      error: r.error,
    }));
  }
}
