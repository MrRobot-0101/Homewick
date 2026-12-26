import type Database from 'better-sqlite3';
import type { LocalEventCategory, LocalEventStatus } from '@homewick/shared';
import type { Migration } from '../../../core/types.js';
import type { NormalEvent } from './normalise.js';

export const eventMigrations: Migration[] = [
  {
    id: 'discover-003-local-events',
    sql: `
      -- One row per real-world event after cross-source de-duplication.
      CREATE TABLE discover_events (
        id            TEXT PRIMARY KEY,
        uid           TEXT NOT NULL UNIQUE,
        title         TEXT NOT NULL,
        description   TEXT NOT NULL DEFAULT '',
        all_day       INTEGER NOT NULL,
        start_utc     TEXT NOT NULL,
        end_utc       TEXT,
        start_date    TEXT NOT NULL,
        end_date      TEXT NOT NULL,
        start_time    TEXT,
        end_time      TEXT,
        venue         TEXT NOT NULL DEFAULT '',
        address       TEXT NOT NULL DEFAULT '',
        town          TEXT NOT NULL DEFAULT '',
        postcode      TEXT NOT NULL DEFAULT '',
        latitude      REAL,
        longitude     REAL,
        categories    TEXT NOT NULL DEFAULT '[]',
        free          INTEGER NOT NULL DEFAULT 0,
        date_night    INTEGER NOT NULL DEFAULT 0,
        price_min     REAL,
        price_max     REAL,
        currency      TEXT NOT NULL DEFAULT 'GBP',
        price_text    TEXT,
        url           TEXT NOT NULL,
        booking_url   TEXT,
        image_url     TEXT,
        status        TEXT NOT NULL DEFAULT 'scheduled',
        status_note   TEXT,
        sequence      INTEGER NOT NULL DEFAULT 0,
        content_hash  TEXT NOT NULL DEFAULT '',
        first_seen_at TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      CREATE INDEX discover_events_dates ON discover_events (start_date, end_date);

      -- Where each event came from: one row per source listing, pointing at its canonical event.
      CREATE TABLE discover_event_links (
        source_id       TEXT NOT NULL,
        source_event_id TEXT NOT NULL,
        event_id        TEXT NOT NULL REFERENCES discover_events(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
        label           TEXT NOT NULL,
        priority        INTEGER NOT NULL DEFAULT 0,
        data            TEXT NOT NULL,
        data_hash       TEXT NOT NULL,
        first_seen_at   TEXT NOT NULL,
        last_seen_at    TEXT NOT NULL,
        missing_runs    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (source_id, source_event_id)
      );
      CREATE INDEX discover_event_links_event ON discover_event_links (event_id);

      -- Saved / hidden, per person (member id; displays cannot mark).
      CREATE TABLE discover_event_marks (
        event_id  TEXT NOT NULL REFERENCES discover_events(id) ON DELETE CASCADE,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        mark      TEXT NOT NULL,
        at        TEXT NOT NULL,
        PRIMARY KEY (event_id, member_id, mark)
      );

      -- Household calendar events made from a discovered event ("Add to calendar").
      CREATE TABLE discover_event_calendar (
        event_id          TEXT NOT NULL,
        calendar_event_id TEXT NOT NULL PRIMARY KEY,
        added_by          TEXT,
        added_at          TEXT NOT NULL
      );
      CREATE INDEX discover_event_calendar_event ON discover_event_calendar (event_id);

      -- Discover settings: 'household', or 'member:<id>' for one person's feed choices.
      CREATE TABLE discover_prefs (
        scope TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      -- Secret tokens for the ICS feeds. kind 'household' (shared feeds) or 'member' (personalised).
      CREATE TABLE discover_feed_tokens (
        token      TEXT PRIMARY KEY,
        kind       TEXT NOT NULL,
        member_id  TEXT REFERENCES members(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        revoked_at TEXT,
        last_used_at TEXT
      );
      CREATE INDEX discover_feed_tokens_member ON discover_feed_tokens (kind, member_id);
    `,
  },
  {
    // Asks for one pass over the events already stored (ingest.ts, splitPerformances), which removes the row.
    id: 'discover-014-separate-performances',
    sql: `INSERT OR IGNORE INTO discover_prefs (scope, value) VALUES ('performances-split', '"pending"');`,
  },
  {
    // Venue positions looked up by postcode (postcodes.ts). No position: there is no such postcode.
    id: 'discover-015-venue-postcodes',
    sql: `
      CREATE TABLE discover_postcodes (
        postcode   TEXT PRIMARY KEY,
        latitude   REAL,
        longitude  REAL,
        checked_at TEXT NOT NULL
      );
    `,
  },
  {
    // Saved and hidden marks of a catalogue listing that has left the list, until its day has passed: they apply
    // again when the same listing comes back. Only the listing's id and date are kept, nothing of what it said.
    id: 'discover-016-kept-marks',
    sql: `
      CREATE TABLE discover_kept_marks (
        source_id       TEXT NOT NULL,
        source_event_id TEXT NOT NULL,
        member_id       TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        mark            TEXT NOT NULL,
        at              TEXT NOT NULL,
        until_date      TEXT NOT NULL,
        PRIMARY KEY (source_id, source_event_id, member_id, mark)
      );
    `,
  },
];

export interface EventRow {
  id: string;
  uid: string;
  title: string;
  description: string;
  allDay: boolean;
  startUtc: string;
  endUtc: string | null;
  startDate: string;
  endDate: string;
  startTime: string | null;
  endTime: string | null;
  venue: string;
  address: string;
  town: string;
  postcode: string;
  latitude: number | null;
  longitude: number | null;
  categories: LocalEventCategory[];
  free: boolean;
  dateNight: boolean;
  priceMin: number | null;
  priceMax: number | null;
  currency: string;
  priceText: string | null;
  url: string;
  bookingUrl: string | null;
  imageUrl: string | null;
  status: LocalEventStatus;
  statusNote: string | null;
  sequence: number;
  contentHash: string;
  firstSeenAt: string;
  updatedAt: string;
}

export interface LinkRow {
  sourceId: string;
  sourceEventId: string;
  eventId: string;
  label: string;
  priority: number;
  data: NormalEvent;
  dataHash: string;
  firstSeenAt: string;
  lastSeenAt: string;
  missingRuns: number;
}

type Raw = Record<string, unknown>;

const parseJson = <T>(text: unknown, fallback: T): T => {
  try {
    return typeof text === 'string' ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
};

export const toEvent = (r: Raw): EventRow => ({
  id: r.id as string,
  uid: r.uid as string,
  title: r.title as string,
  description: r.description as string,
  allDay: r.all_day === 1,
  startUtc: r.start_utc as string,
  endUtc: (r.end_utc as string | null) ?? null,
  startDate: r.start_date as string,
  endDate: r.end_date as string,
  startTime: (r.start_time as string | null) ?? null,
  endTime: (r.end_time as string | null) ?? null,
  venue: r.venue as string,
  address: r.address as string,
  town: r.town as string,
  postcode: r.postcode as string,
  latitude: (r.latitude as number | null) ?? null,
  longitude: (r.longitude as number | null) ?? null,
  categories: parseJson<LocalEventCategory[]>(r.categories, []),
  free: r.free === 1,
  dateNight: r.date_night === 1,
  priceMin: (r.price_min as number | null) ?? null,
  priceMax: (r.price_max as number | null) ?? null,
  currency: r.currency as string,
  priceText: (r.price_text as string | null) ?? null,
  url: r.url as string,
  bookingUrl: (r.booking_url as string | null) ?? null,
  imageUrl: (r.image_url as string | null) ?? null,
  status: r.status as LocalEventStatus,
  statusNote: (r.status_note as string | null) ?? null,
  sequence: r.sequence as number,
  contentHash: r.content_hash as string,
  firstSeenAt: r.first_seen_at as string,
  updatedAt: r.updated_at as string,
});

const toLink = (r: Raw): LinkRow => ({
  sourceId: r.source_id as string,
  sourceEventId: r.source_event_id as string,
  eventId: r.event_id as string,
  label: r.label as string,
  priority: r.priority as number,
  data: parseJson<NormalEvent>(r.data, {} as NormalEvent),
  dataHash: r.data_hash as string,
  firstSeenAt: r.first_seen_at as string,
  lastSeenAt: r.last_seen_at as string,
  missingRuns: r.missing_runs as number,
});

export class EventStore {
  /** Goes up whenever an event is saved or removed, so a run that paused can tell whether anything changed. */
  revision = 0;

  constructor(readonly db: Database.Database) {}

  /* ── Events ── */

  get(id: string): EventRow | null {
    const r = this.db.prepare('SELECT * FROM discover_events WHERE id = ?').get(id) as Raw | undefined;
    return r ? toEvent(r) : null;
  }

  /** Events overlapping [from, to] (local dates). */
  between(from: string, to: string): EventRow[] {
    return (this.db.prepare('SELECT * FROM discover_events WHERE end_date >= ? AND start_date <= ? ORDER BY start_utc, title').all(from, to) as Raw[]).map(toEvent);
  }

  /** Possible duplicates for a source's new listings: events it does not already list, in date order. */
  notListedBy(sourceId: string): EventRow[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM discover_events e
            WHERE NOT EXISTS (SELECT 1 FROM discover_event_links l WHERE l.event_id = e.id AND l.source_id = ?)
            ORDER BY start_utc, title`,
        )
        .all(sourceId) as Raw[]
    ).map(toEvent);
  }

  save(e: EventRow): void {
    this.revision += 1;
    this.db
      .prepare(
        `INSERT INTO discover_events (id, uid, title, description, all_day, start_utc, end_utc, start_date, end_date, start_time, end_time,
           venue, address, town, postcode, latitude, longitude, categories, free, date_night, price_min, price_max, currency, price_text,
           url, booking_url, image_url, status, status_note, sequence, content_hash, first_seen_at, updated_at)
         VALUES (@id, @uid, @title, @description, @allDay, @startUtc, @endUtc, @startDate, @endDate, @startTime, @endTime,
           @venue, @address, @town, @postcode, @latitude, @longitude, @categories, @free, @dateNight, @priceMin, @priceMax, @currency, @priceText,
           @url, @bookingUrl, @imageUrl, @status, @statusNote, @sequence, @contentHash, @firstSeenAt, @updatedAt)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title, description = excluded.description, all_day = excluded.all_day, start_utc = excluded.start_utc,
           end_utc = excluded.end_utc, start_date = excluded.start_date, end_date = excluded.end_date, start_time = excluded.start_time,
           end_time = excluded.end_time, venue = excluded.venue, address = excluded.address, town = excluded.town, postcode = excluded.postcode,
           latitude = excluded.latitude, longitude = excluded.longitude, categories = excluded.categories, free = excluded.free,
           date_night = excluded.date_night, price_min = excluded.price_min, price_max = excluded.price_max, currency = excluded.currency,
           price_text = excluded.price_text, url = excluded.url, booking_url = excluded.booking_url, image_url = excluded.image_url,
           status = excluded.status, status_note = excluded.status_note, sequence = excluded.sequence, content_hash = excluded.content_hash,
           updated_at = excluded.updated_at`,
      )
      .run({
        ...e,
        allDay: e.allDay ? 1 : 0,
        free: e.free ? 1 : 0,
        dateNight: e.dateNight ? 1 : 0,
        categories: JSON.stringify(e.categories),
      });
  }

  delete(id: string): void {
    this.revision += 1;
    this.db.prepare('DELETE FROM discover_events WHERE id = ?').run(id);
  }

  /** Remember the marks on an event that is about to go with this listing, until `until` (a local date). */
  keepMarks(sourceId: string, sourceEventId: string, eventId: string, until: string): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO discover_kept_marks (source_id, source_event_id, member_id, mark, at, until_date)
         SELECT ?, ?, member_id, mark, at, ? FROM discover_event_marks WHERE event_id = ?`,
      )
      .run(sourceId, sourceEventId, until, eventId);
  }

  /** A listing is back: its remembered marks go on the event it is now part of. */
  restoreMarks(sourceId: string, sourceEventId: string, eventId: string): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO discover_event_marks (event_id, member_id, mark, at)
         SELECT ?, member_id, mark, at FROM discover_kept_marks WHERE source_id = ? AND source_event_id = ?`,
      )
      .run(eventId, sourceId, sourceEventId);
    this.db.prepare('DELETE FROM discover_kept_marks WHERE source_id = ? AND source_event_id = ?').run(sourceId, sourceEventId);
  }

  /** Remove events that ended before `date` (and their links, marks; calendar links are kept as history). */
  deleteEndedBefore(date: string): number {
    this.revision += 1;
    this.db.prepare('DELETE FROM discover_kept_marks WHERE until_date < ?').run(date);
    return this.db.prepare('DELETE FROM discover_events WHERE end_date < ?').run(date).changes;
  }

  countUpcoming(today: string): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM discover_events WHERE end_date >= ? AND status <> 'cancelled'`).get(today) as { n: number }).n;
  }

  countStoredForSource(sourceId: string, today: string): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM discover_event_links l JOIN discover_events e ON e.id = l.event_id
            WHERE l.source_id = ? AND e.end_date >= ? AND l.missing_runs < 2`,
        )
        .get(sourceId, today) as { n: number }
    ).n;
  }

  /* ── Links ── */

  link(sourceId: string, sourceEventId: string): LinkRow | null {
    const r = this.db.prepare('SELECT * FROM discover_event_links WHERE source_id = ? AND source_event_id = ?').get(sourceId, sourceEventId) as Raw | undefined;
    return r ? toLink(r) : null;
  }

  links(eventId: string): LinkRow[] {
    return (this.db.prepare('SELECT * FROM discover_event_links WHERE event_id = ? ORDER BY priority DESC, first_seen_at').all(eventId) as Raw[]).map(toLink);
  }

  linksForSource(sourceId: string): LinkRow[] {
    return (this.db.prepare('SELECT * FROM discover_event_links WHERE source_id = ?').all(sourceId) as Raw[]).map(toLink);
  }

  saveLink(l: Omit<LinkRow, 'data'> & { data: NormalEvent }): void {
    this.db
      .prepare(
        `INSERT INTO discover_event_links (source_id, source_event_id, event_id, label, priority, data, data_hash, first_seen_at, last_seen_at, missing_runs)
         VALUES (@sourceId, @sourceEventId, @eventId, @label, @priority, @data, @dataHash, @firstSeenAt, @lastSeenAt, @missingRuns)
         ON CONFLICT(source_id, source_event_id) DO UPDATE SET
           event_id = excluded.event_id, label = excluded.label, priority = excluded.priority, data = excluded.data,
           data_hash = excluded.data_hash, last_seen_at = excluded.last_seen_at, missing_runs = excluded.missing_runs`,
      )
      .run({ ...l, data: JSON.stringify(l.data) });
  }

  /** Source ids with stored listings that start with `prefix` (the catalogue's, 'catalogue-'). */
  sourceIdsWithPrefix(prefix: string): string[] {
    return (this.db.prepare("SELECT DISTINCT source_id FROM discover_event_links WHERE substr(source_id, 1, ?) = ?").all(prefix.length, prefix) as { source_id: string }[]).map((r) => r.source_id);
  }

  setMissing(sourceId: string, sourceEventId: string, missingRuns: number): void {
    this.db.prepare('UPDATE discover_event_links SET missing_runs = ? WHERE source_id = ? AND source_event_id = ?').run(missingRuns, sourceId, sourceEventId);
  }

  deleteLink(sourceId: string, sourceEventId: string): void {
    this.db.prepare('DELETE FROM discover_event_links WHERE source_id = ? AND source_event_id = ?').run(sourceId, sourceEventId);
  }

  /* ── Marks ── */

  marks(memberId: string | null): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    if (!memberId) return out;
    for (const r of this.db.prepare('SELECT event_id, mark FROM discover_event_marks WHERE member_id = ?').all(memberId) as { event_id: string; mark: string }[]) {
      if (!out.has(r.event_id)) out.set(r.event_id, new Set());
      out.get(r.event_id)!.add(r.mark);
    }
    return out;
  }

  setMark(eventId: string, memberId: string, mark: 'saved' | 'hidden', on: boolean, at: string): void {
    if (on) this.db.prepare('INSERT OR IGNORE INTO discover_event_marks (event_id, member_id, mark, at) VALUES (?, ?, ?, ?)').run(eventId, memberId, mark, at);
    else this.db.prepare('DELETE FROM discover_event_marks WHERE event_id = ? AND member_id = ? AND mark = ?').run(eventId, memberId, mark);
  }

  /* ── Calendar links ── */

  calendarLinks(): Map<string, string> {
    const out = new Map<string, string>();
    for (const r of this.db.prepare('SELECT event_id, calendar_event_id FROM discover_event_calendar ORDER BY added_at').all() as { event_id: string; calendar_event_id: string }[]) {
      out.set(r.event_id, r.calendar_event_id);
    }
    return out;
  }

  addCalendarLink(eventId: string, calendarEventId: string, by: string | null, at: string): void {
    this.db.prepare('INSERT OR REPLACE INTO discover_event_calendar (event_id, calendar_event_id, added_by, added_at) VALUES (?, ?, ?, ?)').run(eventId, calendarEventId, by, at);
  }

  removeCalendarLink(calendarEventId: string): void {
    this.db.prepare('DELETE FROM discover_event_calendar WHERE calendar_event_id = ?').run(calendarEventId);
  }

  /* ── Prefs ── */

  prefs<T>(scope: string): T | null {
    const r = this.db.prepare('SELECT value FROM discover_prefs WHERE scope = ?').get(scope) as { value: string } | undefined;
    return r ? parseJson<T | null>(r.value, null) : null;
  }

  savePrefs(scope: string, value: unknown): void {
    this.db.prepare('INSERT INTO discover_prefs (scope, value) VALUES (?, ?) ON CONFLICT(scope) DO UPDATE SET value = excluded.value').run(scope, JSON.stringify(value));
  }
}
