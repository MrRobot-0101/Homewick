import type Database from 'better-sqlite3';
import type { Deal, ID, IsoDate, IsoDateTime, NearbyEvent } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { sourceMigrations } from './sources/state.js';
import { eventMigrations } from './events/store.js';
import { offersMigrations } from './offers/store.js';
import { plannerMigrations } from './planner/store.js';

/**
 * When someone was last made a child: what was learned about them as a grown-up, before then, is theirs to clear
 * (preferences.ts). On its own, so that a restore by hand can add it to an older backup (core/restore-files.ts).
 */
export const discoverKeptMigrations: Migration[] = [
  {
    id: 'discover-013-kept-private',
    sql: `
      CREATE TABLE discover_kept_private (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        until TEXT NOT NULL
      );
    `,
  },
];

export const discoverMigrations: Migration[] = [
  {
    id: 'discover-001-init',
    sql: `
      CREATE TABLE discover_event_cache (
        cache_key   TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        from_date   TEXT NOT NULL,
        to_date     TEXT NOT NULL,
        complete    INTEGER NOT NULL DEFAULT 1,
        fetched_at  TEXT NOT NULL,
        payload     TEXT NOT NULL
      );
      CREATE INDEX discover_event_cache_window ON discover_event_cache (fingerprint, from_date, to_date);

      CREATE TABLE discover_feed_cache (
        url          TEXT PRIMARY KEY,
        source       TEXT NOT NULL DEFAULT '',
        fetched_at   TEXT,
        attempted_at TEXT NOT NULL,
        error        TEXT,
        payload      TEXT NOT NULL DEFAULT '[]'
      );

      CREATE TABLE discover_dismissed (
        suggestion_id TEXT PRIMARY KEY,
        dismissed_by  TEXT,
        dismissed_at  TEXT NOT NULL
      );
    `,
  },
  // Sources framework (002). Events work uses 003–009; offers work uses 010 onwards.
  ...sourceMigrations,
  ...eventMigrations,
  ...offersMigrations,
  {
    id: 'discover-011-idea-preferences',
    sql: `
      CREATE TABLE discover_idea_taps (
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        idea TEXT NOT NULL,
        day TEXT NOT NULL,
        PRIMARY KEY (member_id, idea, day)
      );
      CREATE TABLE discover_opt_out (member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE);
    `,
  },
  ...plannerMigrations,
  {
    // 0.9.1: nothing is learned about a child unless an admin turns it on for that child. Until now learning was
    // on for everyone, so what was learned about each child is removed here, once: Discover taps, the planner's
    // signals and topics, place marks (never "never suggest again": that is a choice, not a guess) and waiting
    // suggestions. A marker stops the same old calendar entries rebuilding it if an admin turns learning on later.
    // What a child told Ember themselves (planner_taste.explicit) is kept. Grown-ups are not touched.
    id: 'discover-012-child-learning',
    sql: `
      CREATE TABLE discover_child_learning (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        enabled_by TEXT,
        enabled_at TEXT NOT NULL
      );
      DELETE FROM discover_idea_taps WHERE member_id IN (SELECT id FROM members WHERE role = 'child');
      DELETE FROM planner_signals WHERE member_id IN (SELECT id FROM members WHERE role = 'child');
      DELETE FROM planner_taste_topics WHERE member_id IN (SELECT id FROM members WHERE role = 'child');
      DELETE FROM planner_place_marks WHERE mark <> 'never' AND member_id IN (SELECT id FROM members WHERE role = 'child');
      DELETE FROM planner_proactive WHERE member_id IN (SELECT id FROM members WHERE role = 'child');
      INSERT OR IGNORE INTO planner_taste (member_id, updated_at)
        SELECT id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM members WHERE role = 'child';
      UPDATE planner_taste SET reset_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE member_id IN (SELECT id FROM members WHERE role = 'child');
    `,
  },
  ...discoverKeptMigrations,
];

export interface EventWindow {
  cacheKey: string;
  from: IsoDate;
  to: IsoDate;
  complete: boolean;
  fetchedAt: IsoDateTime;
  events: NearbyEvent[];
}

export interface FeedRow {
  url: string;
  source: string;
  /** Last successful fetch. */
  fetchedAt: IsoDateTime | null;
  /** Last attempt, successful or not. */
  attemptedAt: IsoDateTime;
  error: string | null;
  deals: Deal[];
}

function parseJsonArray<T>(text: string): T[] {
  try {
    const value = JSON.parse(text) as unknown;
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

/** All of the discover module's persistence: provider caches and dismissed suggestions. */
export class DiscoverStore {
  constructor(private readonly db: Database.Database) {}

  /* ── Nearby-event windows ── */

  /**
   * The most recently fetched cached window that can answer [from, to] for
   * this provider fingerprint: the exact window, or a complete one covering it.
   */
  findEventWindow(fingerprint: string, from: IsoDate, to: IsoDate): EventWindow | null {
    const row = this.db
      .prepare(
        `SELECT cache_key, from_date, to_date, complete, fetched_at, payload
           FROM discover_event_cache
          WHERE fingerprint = ? AND from_date <= ? AND to_date >= ?
            AND (complete = 1 OR (from_date = ? AND to_date = ?))
          ORDER BY fetched_at DESC
          LIMIT 1`,
      )
      .get(fingerprint, from, to, from, to) as
      | { cache_key: string; from_date: string; to_date: string; complete: number; fetched_at: string; payload: string }
      | undefined;
    if (!row) return null;
    return {
      cacheKey: row.cache_key,
      from: row.from_date,
      to: row.to_date,
      complete: row.complete === 1,
      fetchedAt: row.fetched_at,
      events: parseJsonArray<NearbyEvent>(row.payload),
    };
  }

  /** The stored payload for exactly this window, as JSON text (for change detection). */
  eventPayload(cacheKey: string): string | null {
    const row = this.db.prepare('SELECT payload FROM discover_event_cache WHERE cache_key = ?').get(cacheKey) as { payload: string } | undefined;
    return row?.payload ?? null;
  }

  saveEventWindow(w: { cacheKey: string; fingerprint: string; from: IsoDate; to: IsoDate; complete: boolean; fetchedAt: IsoDateTime; payload: string }): void {
    this.db
      .prepare(
        `INSERT INTO discover_event_cache (cache_key, fingerprint, from_date, to_date, complete, fetched_at, payload)
         VALUES (@cacheKey, @fingerprint, @from, @to, @complete, @fetchedAt, @payload)
         ON CONFLICT(cache_key) DO UPDATE SET
           fingerprint = excluded.fingerprint, from_date = excluded.from_date, to_date = excluded.to_date,
           complete = excluded.complete, fetched_at = excluded.fetched_at, payload = excluded.payload`,
      )
      .run({ ...w, complete: w.complete ? 1 : 0 });
  }

  /** Drop every cached window except the one given (kept as a fallback while it is refetched). */
  clearEventWindows(exceptCacheKey: string | null): void {
    if (exceptCacheKey) this.db.prepare('DELETE FROM discover_event_cache WHERE cache_key <> ?').run(exceptCacheKey);
    else this.db.prepare('DELETE FROM discover_event_cache').run();
  }

  pruneEventWindows(fetchedBefore: IsoDateTime): void {
    this.db.prepare('DELETE FROM discover_event_cache WHERE fetched_at < ?').run(fetchedBefore);
  }

  /* ── Deal feeds ── */

  getFeed(url: string): FeedRow | null {
    const row = this.db.prepare('SELECT url, source, fetched_at, attempted_at, error, payload FROM discover_feed_cache WHERE url = ?').get(url) as
      | { url: string; source: string; fetched_at: string | null; attempted_at: string; error: string | null; payload: string }
      | undefined;
    if (!row) return null;
    return {
      url: row.url,
      source: row.source,
      fetchedAt: row.fetched_at,
      attemptedAt: row.attempted_at,
      error: row.error,
      deals: parseJsonArray<Deal>(row.payload),
    };
  }

  feedPayload(url: string): string | null {
    const row = this.db.prepare('SELECT payload FROM discover_feed_cache WHERE url = ? AND fetched_at IS NOT NULL').get(url) as
      | { payload: string }
      | undefined;
    return row?.payload ?? null;
  }

  saveFeedSuccess(url: string, source: string, at: IsoDateTime, payload: string): void {
    this.db
      .prepare(
        `INSERT INTO discover_feed_cache (url, source, fetched_at, attempted_at, error, payload)
         VALUES (?, ?, ?, ?, NULL, ?)
         ON CONFLICT(url) DO UPDATE SET
           source = excluded.source, fetched_at = excluded.fetched_at, attempted_at = excluded.attempted_at,
           error = NULL, payload = excluded.payload`,
      )
      .run(url, source, at, at, payload);
  }

  /**
   * Record a failed attempt. What was fetched successfully before is kept as a
   * fallback, unless `wipe` is set (the URL itself was refused as unsafe).
   */
  saveFeedFailure(url: string, at: IsoDateTime, error: string, wipe = false): void {
    this.db
      .prepare(
        `INSERT INTO discover_feed_cache (url, source, fetched_at, attempted_at, error, payload)
         VALUES (?, '', NULL, ?, ?, '[]')
         ON CONFLICT(url) DO UPDATE SET attempted_at = excluded.attempted_at, error = excluded.error`,
      )
      .run(url, at, error.slice(0, 300));
    if (wipe) this.db.prepare(`UPDATE discover_feed_cache SET fetched_at = NULL, payload = '[]' WHERE url = ?`).run(url);
  }

  /** Forget feeds that are no longer configured. */
  pruneFeeds(keepUrls: string[]): void {
    const rows = this.db.prepare('SELECT url FROM discover_feed_cache').all() as { url: string }[];
    const keep = new Set(keepUrls);
    const remove = this.db.prepare('DELETE FROM discover_feed_cache WHERE url = ?');
    for (const row of rows) if (!keep.has(row.url)) remove.run(row.url);
  }

  /* ── Dismissed suggestions ── */

  /** Ids dismissed since `since`; older dismissals are deleted so ideas come back round. */
  dismissedIds(since: IsoDateTime): Set<string> {
    this.db.prepare('DELETE FROM discover_dismissed WHERE dismissed_at < ?').run(since);
    const rows = this.db.prepare('SELECT suggestion_id FROM discover_dismissed').all() as { suggestion_id: string }[];
    return new Set(rows.map((r) => r.suggestion_id));
  }

  dismiss(suggestionId: string, memberId: ID | null, at: IsoDateTime): void {
    this.db
      .prepare(
        `INSERT INTO discover_dismissed (suggestion_id, dismissed_by, dismissed_at) VALUES (?, ?, ?)
         ON CONFLICT(suggestion_id) DO UPDATE SET dismissed_by = excluded.dismissed_by, dismissed_at = excluded.dismissed_at`,
      )
      .run(suggestionId, memberId, at);
  }
}
