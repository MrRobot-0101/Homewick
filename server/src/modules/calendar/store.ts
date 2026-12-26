/** Tables, row mapping and queries for the calendar module. */
import type Database from 'better-sqlite3';
import type { CalendarEvent, CalendarFeed, Category, EventPlace, GroupBooking, ID } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { newId, nowIso } from '../../core/util.js';
import { loadShares, removeShares, replaceShares, rowsOf, toPence, toPounds, viewSplit } from '../guests/shares.js';
import { MAX_WALKED_LENGTH, countBound, lastOccurrence, needsCountBound, withRepeatBudget, type CountBound } from './recurrence.js';
import { DAY, dayMs, toFloat } from './time.js';

export const BIRTHDAYS_CATEGORY_ID = 'cat-birthdays';

export const migrations: Migration[] = [
  {
    id: 'calendar-001-init',
    sql: `
      CREATE TABLE calendar_categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        icon TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO calendar_categories (id, name, color, icon, sort_order) VALUES
        ('cat-family', 'Family', '#D9603B', '🏡', 0),
        ('cat-school', 'School', '#4A6FC4', '🎒', 1),
        ('cat-work', 'Work', '#5F6B7A', '💼', 2),
        ('cat-health', 'Health', '#3E8E5A', '🩺', 3),
        ('cat-sports', 'Sports & clubs', '#2F7F86', '⚽', 4),
        ('cat-social', 'Social', '#C74B7A', '🎉', 5),
        ('cat-travel', 'Travel', '#8A5CB8', '✈️', 6),
        ('${BIRTHDAYS_CATEGORY_ID}', 'Birthdays', '#C2912B', '🎂', 7),
        ('cat-home', 'Home', '#7A6A58', '🔧', 8);

      CREATE TABLE calendar_feeds (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        category_id TEXT REFERENCES calendar_categories(id) ON DELETE SET NULL,
        member_ids TEXT NOT NULL DEFAULT '[]',
        last_synced_at TEXT,
        last_error TEXT,
        event_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE calendar_events (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        location TEXT NOT NULL DEFAULT '',
        category_id TEXT REFERENCES calendar_categories(id) ON DELETE SET NULL,
        member_ids TEXT NOT NULL DEFAULT '[]',
        all_day INTEGER NOT NULL DEFAULT 0,
        start_at TEXT NOT NULL,
        end_at TEXT NOT NULL,
        -- Coarse bounds for range queries: the first start and the last possible end (see boundsOf).
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        rrule TEXT,
        exdates TEXT NOT NULL DEFAULT '[]',
        reminders TEXT NOT NULL DEFAULT '[]',
        album_id TEXT,
        source TEXT NOT NULL DEFAULT 'local',
        feed_id TEXT REFERENCES calendar_feeds(id) ON DELETE CASCADE,
        -- UID from an imported/subscribed calendar, for idempotent re-imports.
        uid TEXT,
        -- IANA zone a recurring imported event repeats in; NULL = the household timezone.
        tz TEXT,
        -- For an occurrence detached from a series: the series it came from and the occurrence it replaces.
        series_id TEXT,
        series_start TEXT,
        created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX calendar_events_window ON calendar_events (start_ms, end_ms);
      CREATE INDEX calendar_events_feed ON calendar_events (feed_id);
      CREATE INDEX calendar_events_uid ON calendar_events (uid);
      CREATE INDEX calendar_events_series ON calendar_events (series_id);

      CREATE TABLE calendar_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `,
  },
  {
    // A date range is found from its end: past events (most of a calendar after a few years) are skipped at once,
    // not read and set aside on every request.
    id: 'calendar-002-range-index',
    sql: `CREATE INDEX IF NOT EXISTS calendar_events_end ON calendar_events (end_ms, start_ms);`,
  },
  {
    // Exact places, saved guests and group bookings. A place is kept as JSON on the event; guests are a join table;
    // a booking is its own row with its shares in cost_shares (pence). Removing an event, guest or member tidies these.
    id: 'calendar-003-places-guests-bookings',
    sql: `
      ALTER TABLE calendar_events ADD COLUMN place TEXT;

      CREATE TABLE event_guests (
        event_id TEXT NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
        guest_id TEXT NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
        position INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (event_id, guest_id)
      );
      CREATE INDEX event_guests_by_guest ON event_guests (guest_id);

      CREATE TABLE event_bookings (
        event_id TEXT PRIMARY KEY REFERENCES calendar_events(id) ON DELETE CASCADE,
        total_pence INTEGER NOT NULL,
        split TEXT NOT NULL,
        booked_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        due_by TEXT
      );
    `,
  },
  {
    // Who is named on an event only because it is also on a calendar of theirs: being named that way does not let a
    // child change or delete it.
    id: 'calendar-004-see-only-people',
    sql: `ALTER TABLE calendar_events ADD COLUMN see_only_ids TEXT NOT NULL DEFAULT '[]';`,
  },
  {
    // Where a repeat that stops after a number of times ends, worked out once: the first date it was worked out from
    // (-1 = nothing kept, do not try again) and the last date (NULL = it never gets to the number), both on the floating
    // clock. NULL in count_from = not worked out yet.
    id: 'calendar-005-count-ends',
    sql: `
      ALTER TABLE calendar_events ADD COLUMN count_from INTEGER;
      ALTER TABLE calendar_events ADD COLUMN count_last INTEGER;
    `,
  },
];

/** `count_from` of a repeat there is nothing to keep for. */
const NOTHING_KEPT = -1;
/** The household time zone the kept ends were worked out in. */
const COUNT_ZONE_KEY = 'count_ends_zone';
/** Roughly how long one step of working out old rows runs before it gives others a turn. */
const FILL_STEP_MS = 50;

/* ───────────────────────────── Categories ───────────────────────────── */

interface CategoryRow {
  id: string;
  name: string;
  color: string;
  icon: string;
  sort_order: number;
}
const toCategory = (r: CategoryRow): Category => ({ id: r.id, name: r.name, color: r.color, icon: r.icon, sortOrder: r.sort_order });

/* ─────────────────────────────── Events ─────────────────────────────── */

/** A stored event: the public shape plus module-internal bookkeeping. */
export interface EventRecord extends CalendarEvent {
  uid: string | null;
  tz: string | null;
  seriesId: ID | null;
  seriesStart: string | null;
  /** Where the repeat's COUNT ends, when that has been worked out (never sent to anyone). */
  countBound?: CountBound;
}

interface EventRow {
  id: string;
  title: string;
  description: string;
  location: string;
  category_id: string | null;
  member_ids: string;
  all_day: number;
  start_at: string;
  end_at: string;
  start_ms: number;
  end_ms: number;
  rrule: string | null;
  exdates: string;
  reminders: string;
  album_id: string | null;
  source: 'local' | 'feed';
  feed_id: string | null;
  uid: string | null;
  tz: string | null;
  series_id: string | null;
  series_start: string | null;
  place: string | null;
  see_only_ids: string;
  count_from: number | null;
  count_last: number | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

function jsonArray<T>(text: string, keep: (v: unknown) => v is T): T[] {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter(keep) : [];
  } catch {
    return [];
  }
}
const isString = (v: unknown): v is string => typeof v === 'string';
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A stored place, or null if what is stored is not a place (it is checked again on the way out). */
function parsePlace(text: string | null): EventPlace | null {
  if (!text) return null;
  try {
    const p = JSON.parse(text) as Partial<EventPlace>;
    if (typeof p.name !== 'string' || typeof p.address !== 'string' || !isNumber(p.lat) || !isNumber(p.lon)) return null;
    return { name: p.name, address: p.address, lat: p.lat, lon: p.lon, source: p.source === 'pin' ? 'pin' : 'search', osmRef: typeof p.osmRef === 'string' ? p.osmRef : null };
  } catch {
    return null;
  }
}

/** The field is left off altogether when nobody is named that way. */
const seeOnly = (ids: ID[] | undefined): { seeOnlyIds?: ID[] } => (ids?.length ? { seeOnlyIds: ids } : {});

/** The row's own fields; guests and the booking are filled in by the store (see `hydrate`). */
const toRecord = (r: EventRow): EventRecord => ({
  id: r.id,
  ...(r.rrule && r.count_from !== null && r.count_from !== NOTHING_KEPT ? { countBound: { rule: r.rrule, from: r.count_from, last: r.count_last } } : {}),
  title: r.title,
  description: r.description,
  location: r.location,
  categoryId: r.category_id,
  memberIds: jsonArray(r.member_ids, isString),
  ...seeOnly(jsonArray(r.see_only_ids, isString)),
  allDay: r.all_day === 1,
  start: r.start_at,
  end: r.end_at,
  rrule: r.rrule,
  exdates: jsonArray(r.exdates, isString),
  reminders: jsonArray(r.reminders, isNumber),
  albumId: r.album_id,
  place: parsePlace(r.place),
  guestIds: [],
  booking: null,
  source: r.source,
  feedId: r.feed_id,
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  uid: r.uid,
  tz: r.tz,
  seriesId: r.series_id,
  seriesStart: r.series_start,
});

/** Strip internals: exactly the `CalendarEvent` wire shape. */
export function publicEvent(e: EventRecord): CalendarEvent {
  return {
    id: e.id,
    title: e.title,
    description: e.description,
    location: e.location,
    categoryId: e.categoryId,
    memberIds: e.memberIds,
    ...seeOnly(e.seeOnlyIds),
    allDay: e.allDay,
    start: e.start,
    end: e.end,
    rrule: e.rrule,
    exdates: e.exdates,
    reminders: e.reminders,
    albumId: e.albumId,
    place: e.place,
    guestIds: e.guestIds,
    booking: e.booking,
    source: e.source,
    feedId: e.feedId,
    createdBy: e.createdBy,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}

/** What a place is kept as: 6 decimal places is about 10 cm. */
export const roundCoordinate = (n: number): number => Math.round(n * 1e6) / 1e6;

/** Stand-in for "never ends" in the `end_ms` column. */
const FOREVER = 8_640_000_000_000_000;
/** Slack for the gap between floating and real time (zone offsets) when prefiltering in SQL. */
const SLACK = 2 * DAY;

/**
 * Coarse [start, end] of everything an event can ever occupy, used only to
 * prefilter range queries in SQL (exact overlap is decided after expansion).
 */
function boundsOf(
  e: Pick<EventRecord, 'allDay' | 'start' | 'end' | 'rrule' | 'tz'>,
  householdTz: string,
): { startMs: number; endMs: number; countFrom: number | null; countLast: number | null } {
  const startMs = e.allDay ? dayMs(e.start) : Date.parse(e.start);
  const endMs = e.allDay ? dayMs(e.end) + DAY : Date.parse(e.end);
  if (!e.rrule) return { startMs, endMs, countFrom: null, countLast: null };
  const zone = e.tz ?? householdTz;
  const startFloat = e.allDay ? startMs : toFloat(zone, startMs);
  const count = countBound(e.rrule, startFloat);
  const last = lastOccurrence(e.rrule, startFloat, count ?? undefined);
  return {
    startMs,
    endMs: last === null ? FOREVER : Math.max(endMs, last + (endMs - startMs)) + SLACK,
    countFrom: count ? count.from : needsCountBound(e.rrule) ? NOTHING_KEPT : null,
    countLast: count ? count.last : null,
  };
}

/* ──────────────────────────────── Feeds ─────────────────────────────── */

interface FeedRow {
  id: string;
  name: string;
  url: string;
  category_id: string | null;
  member_ids: string;
  last_synced_at: string | null;
  last_error: string | null;
  event_count: number;
  created_at: string;
}
const toFeed = (r: FeedRow): CalendarFeed => ({
  id: r.id,
  name: r.name,
  url: r.url,
  categoryId: r.category_id,
  memberIds: jsonArray(r.member_ids, isString),
  lastSyncedAt: r.last_synced_at,
  lastError: r.last_error,
  eventCount: r.event_count,
});

/* ──────────────────────────────── Store ─────────────────────────────── */

export type Store = ReturnType<typeof createStore>;

export function createStore(db: Database.Database) {
  const q = {
    categories: db.prepare('SELECT * FROM calendar_categories ORDER BY sort_order, name COLLATE NOCASE'),
    category: db.prepare('SELECT * FROM calendar_categories WHERE id = ?'),
    insertCategory: db.prepare('INSERT INTO calendar_categories (id, name, color, icon, sort_order) VALUES (@id, @name, @color, @icon, @sort_order)'),
    updateCategory: db.prepare('UPDATE calendar_categories SET name = @name, color = @color, icon = @icon, sort_order = @sort_order WHERE id = @id'),
    deleteCategory: db.prepare('DELETE FROM calendar_categories WHERE id = ?'),
    maxCategoryOrder: db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS n, COUNT(*) AS c FROM calendar_categories'),
    birthdayCategory: db.prepare(
      `SELECT id FROM calendar_categories WHERE id = ? OR lower(name) IN ('birthdays', 'birthday') ORDER BY (id = ?) DESC LIMIT 1`,
    ),

    event: db.prepare('SELECT * FROM calendar_events WHERE id = ?'),
    eventsInWindow: db.prepare('SELECT * FROM calendar_events WHERE start_ms < ? AND end_ms > ?'),
    localEvents: db.prepare(`SELECT * FROM calendar_events WHERE source = 'local' ORDER BY start_ms, id`),
    localByUid: db.prepare(`SELECT * FROM calendar_events WHERE source = 'local' AND uid = ? ORDER BY created_at LIMIT 1`),
    localsByUid: db.prepare(`SELECT * FROM calendar_events WHERE source = 'local' AND uid = ? ORDER BY created_at, id LIMIT 20`),
    feedEvents: db.prepare('SELECT * FROM calendar_events WHERE feed_id = ?'),
    upsertEvent: db.prepare(`
      INSERT INTO calendar_events (
        id, title, description, location, category_id, member_ids, all_day, start_at, end_at, start_ms, end_ms,
        rrule, exdates, reminders, album_id, place, source, feed_id, uid, tz, series_id, series_start, created_by, created_at, updated_at, see_only_ids,
        count_from, count_last
      ) VALUES (
        @id, @title, @description, @location, @category_id, @member_ids, @all_day, @start_at, @end_at, @start_ms, @end_ms,
        @rrule, @exdates, @reminders, @album_id, @place, @source, @feed_id, @uid, @tz, @series_id, @series_start, (SELECT id FROM members WHERE id = @created_by), @created_at, @updated_at, @see_only_ids,
        @count_from, @count_last
      )
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, description = excluded.description, location = excluded.location,
        category_id = excluded.category_id, member_ids = excluded.member_ids, all_day = excluded.all_day,
        start_at = excluded.start_at, end_at = excluded.end_at, start_ms = excluded.start_ms, end_ms = excluded.end_ms,
        rrule = excluded.rrule, exdates = excluded.exdates, reminders = excluded.reminders, album_id = excluded.album_id, place = excluded.place,
        source = excluded.source, feed_id = excluded.feed_id, uid = excluded.uid, tz = excluded.tz,
        series_id = excluded.series_id, series_start = excluded.series_start, updated_at = excluded.updated_at, see_only_ids = excluded.see_only_ids,
        count_from = excluded.count_from, count_last = excluded.count_last
    `),
    countToWorkOut: db.prepare(`SELECT * FROM calendar_events WHERE count_from IS NULL AND rrule IS NOT NULL AND (instr(rrule, 'COUNT=') > 0 OR length(rrule) > ?) LIMIT 100`),
    keepCountEnd: db.prepare('UPDATE calendar_events SET end_ms = ?, count_from = ?, count_last = ? WHERE id = ?'),
    skipCountEnd: db.prepare('UPDATE calendar_events SET count_from = ? WHERE id = ?'),
    forgetCountEnds: db.prepare('UPDATE calendar_events SET count_from = NULL, count_last = NULL WHERE count_from IS NOT NULL'),
    deleteEvent: db.prepare('DELETE FROM calendar_events WHERE id = ?'),
    setCreator: db.prepare('UPDATE calendar_events SET created_by = (SELECT id FROM members WHERE id = ?) WHERE id = ?'),
    guestsOf: db.prepare('SELECT guest_id FROM event_guests WHERE event_id = ? ORDER BY position'),
    clearGuests: db.prepare('DELETE FROM event_guests WHERE event_id = ?'),
    addGuest: db.prepare('INSERT OR IGNORE INTO event_guests (event_id, guest_id, position) SELECT ?, id, ? FROM guests WHERE id = ?'),
    bookingOf: db.prepare('SELECT * FROM event_bookings WHERE event_id = ?'),
    upsertBooking: db.prepare(
      `INSERT INTO event_bookings (event_id, total_pence, split, booked_by, due_by) VALUES (@event_id, @total_pence, @split, (SELECT id FROM members WHERE id = @booked_by), @due_by)
       ON CONFLICT(event_id) DO UPDATE SET total_pence = excluded.total_pence, split = excluded.split, booked_by = excluded.booked_by, due_by = excluded.due_by`,
    ),
    deleteBooking: db.prepare('DELETE FROM event_bookings WHERE event_id = ?'),
    detached: db.prepare('SELECT * FROM calendar_events WHERE series_id = ? ORDER BY series_start, id'),
    detachedFrom: db.prepare('SELECT * FROM calendar_events WHERE series_id = ? AND series_start >= ? ORDER BY series_start, id'),
    deleteDetached: db.prepare('DELETE FROM calendar_events WHERE series_id = ?'),
    deleteDetachedFrom: db.prepare('DELETE FROM calendar_events WHERE series_id = ? AND series_start >= ?'),
    moveDetachedFrom: db.prepare('UPDATE calendar_events SET series_id = ? WHERE series_id = ? AND series_start >= ?'),
    retagFeedEvents: db.prepare('UPDATE calendar_events SET category_id = ?, member_ids = ? WHERE feed_id = ?'),

    feeds: db.prepare('SELECT * FROM calendar_feeds ORDER BY name COLLATE NOCASE, created_at'),
    feed: db.prepare('SELECT * FROM calendar_feeds WHERE id = ?'),
    insertFeed: db.prepare(
      'INSERT INTO calendar_feeds (id, name, url, category_id, member_ids, created_at) VALUES (@id, @name, @url, @category_id, @member_ids, @created_at)',
    ),
    updateFeed: db.prepare('UPDATE calendar_feeds SET name = @name, url = @url, category_id = @category_id, member_ids = @member_ids WHERE id = @id'),
    feedSynced: db.prepare('UPDATE calendar_feeds SET last_synced_at = ?, last_error = NULL, event_count = ? WHERE id = ?'),
    feedFailed: db.prepare('UPDATE calendar_feeds SET last_error = ? WHERE id = ?'),
    deleteFeed: db.prepare('DELETE FROM calendar_feeds WHERE id = ?'),

    meta: db.prepare('SELECT value FROM calendar_meta WHERE key = ?'),
    setMeta: db.prepare('INSERT INTO calendar_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    clearMeta: db.prepare('DELETE FROM calendar_meta WHERE key = ?'),
  };

  /**
   * A stored row as a record, with its guests and group booking. A subscribed calendar's events have none; those from
   * Google keep theirs while they are read-only.
   */
  function hydrate(row: EventRow): EventRecord {
    const e = toRecord(row);
    if (e.feedId !== null) return e;
    e.guestIds = (q.guestsOf.all(e.id) as { guest_id: string }[]).map((g) => g.guest_id);
    const b = q.bookingOf.get(e.id) as { total_pence: number; split: string; booked_by: string | null; due_by: string | null } | undefined;
    if (b) {
      const split = viewSplit({ split: b.split === 'custom' ? 'custom' : 'equal', dueBy: b.due_by, shares: loadShares(db, { event: e.id }) }, b.total_pence);
      const booking: GroupBooking = { ...split, total: toPounds(b.total_pence), bookedBy: b.booked_by };
      e.booking = booking;
    }
    return e;
  }

  return {
    transaction: <T>(fn: () => T): T => db.transaction(fn)(),

    /* Categories */
    categories: (): Category[] => (q.categories.all() as CategoryRow[]).map(toCategory),
    category(id: ID): Category | null {
      const row = q.category.get(id) as CategoryRow | undefined;
      return row ? toCategory(row) : null;
    },
    insertCategory(c: Omit<Category, 'id' | 'sortOrder'> & { sortOrder?: number }): Category {
      const { n } = q.maxCategoryOrder.get() as { n: number };
      const row: CategoryRow = { id: newId(), name: c.name, color: c.color, icon: c.icon, sort_order: c.sortOrder ?? n + 1 };
      q.insertCategory.run(row);
      return toCategory(row);
    },
    categoryCount: (): number => (q.maxCategoryOrder.get() as { c: number }).c,
    updateCategory(c: Category): void {
      q.updateCategory.run({ id: c.id, name: c.name, color: c.color, icon: c.icon, sort_order: c.sortOrder });
    },
    deleteCategory: (id: ID): boolean => q.deleteCategory.run(id).changes > 0,
    /** The category birthdays are filed under, when the household still has one. */
    birthdayCategoryId(): ID | null {
      const row = q.birthdayCategory.get(BIRTHDAYS_CATEGORY_ID, BIRTHDAYS_CATEGORY_ID) as { id: string } | undefined;
      return row?.id ?? null;
    },

    /* Events */
    event(id: ID): EventRecord | null {
      const row = q.event.get(id) as EventRow | undefined;
      return row ? hydrate(row) : null;
    },
    /** Every event that could have an occurrence in [fromMs, toMs) — a superset; callers expand and filter. */
    eventsInWindow: (fromMs: number, toMs: number): EventRecord[] =>
      (q.eventsInWindow.all(toMs + SLACK, fromMs - SLACK) as EventRow[]).map(hydrate),
    localEvents: (): EventRecord[] => (q.localEvents.all() as EventRow[]).map(hydrate),
    localByUid(uid: string): EventRecord | null {
      const row = q.localByUid.get(uid) as EventRow | undefined;
      return row ? hydrate(row) : null;
    },
    /** The local events sharing a calendar UID, oldest first (the first few). */
    localsByUid: (uid: string): EventRecord[] => (q.localsByUid.all(uid) as EventRow[]).map(hydrate),
    feedEvents: (feedId: ID): EventRecord[] => (q.feedEvents.all(feedId) as EventRow[]).map(hydrate),
    /** Who an event counts as made by, for the one case where that passes to somebody else. */
    setCreator(id: ID, memberId: ID): void {
      q.setCreator.run(memberId, id);
    },
    /** Insert, or overwrite the row with the same id (created_at/created_by of an existing row are kept). */
    saveEvent(e: EventRecord, householdTz: string): void {
      const { startMs, endMs, countFrom, countLast } = boundsOf(e, householdTz);
      q.upsertEvent.run({
        id: e.id,
        title: e.title,
        description: e.description,
        location: e.location,
        category_id: e.categoryId,
        member_ids: JSON.stringify(e.memberIds),
        // Only ever people who are still named on the event.
        see_only_ids: JSON.stringify((e.seeOnlyIds ?? []).filter((id) => e.memberIds.includes(id))),
        all_day: e.allDay ? 1 : 0,
        start_at: e.start,
        end_at: e.end,
        start_ms: startMs,
        end_ms: endMs,
        rrule: e.rrule,
        exdates: JSON.stringify(e.exdates),
        reminders: JSON.stringify(e.reminders),
        album_id: e.albumId,
        place: e.place ? JSON.stringify(e.place) : null,
        source: e.source === 'feed' ? 'feed' : 'local',
        feed_id: e.feedId,
        uid: e.uid,
        tz: e.tz,
        series_id: e.seriesId,
        series_start: e.seriesStart,
        created_by: e.createdBy,
        created_at: e.createdAt,
        updated_at: e.updatedAt,
        count_from: countFrom,
        count_last: countLast,
      });
      if (e.source === 'feed') return;
      // Guests and the booking go with the event. Anyone who has since been removed is left out rather than failing the save.
      q.clearGuests.run(e.id);
      e.guestIds.forEach((guestId, position) => q.addGuest.run(e.id, position, guestId));
      if (e.booking) {
        const b = e.booking;
        q.upsertBooking.run({ event_id: e.id, total_pence: toPence(b.total), split: b.split, booked_by: b.bookedBy, due_by: b.dueBy });
        replaceShares(db, { event: e.id }, rowsOf(b));
      } else {
        q.deleteBooking.run(e.id);
        removeShares(db, { event: e.id });
      }
    },
    deleteEvent: (id: ID): boolean => q.deleteEvent.run(id).changes > 0,
    /**
     * Work out and keep where repeats end, for rows saved before that was kept (and again when the household's time zone
     * changes), for about `forMs`. Each row has one import's repeat budget; a row past it is left as it is. True while
     * there are more rows to do.
     */
    workOutCountEnds(householdTz: string, forMs = FILL_STEP_MS): boolean {
      const zone = (q.meta.get(COUNT_ZONE_KEY) as { value: string } | undefined)?.value;
      if (zone !== householdTz) {
        if (zone !== undefined) q.forgetCountEnds.run();
        q.setMeta.run(COUNT_ZONE_KEY, householdTz);
      }
      const began = Date.now();
      const rows = q.countToWorkOut.all(MAX_WALKED_LENGTH) as EventRow[];
      for (const row of rows) {
        let bounds: ReturnType<typeof boundsOf> | null = null;
        try {
          bounds = withRepeatBudget(() => boundsOf(toRecord(row), householdTz));
        } catch {
          // A rule that cannot be worked through keeps its old bounds, and reads of it stay within the read budget.
        }
        if (bounds) q.keepCountEnd.run(bounds.endMs, bounds.countFrom ?? NOTHING_KEPT, bounds.countLast, row.id);
        else q.skipCountEnd.run(NOTHING_KEPT, row.id);
        if (Date.now() - began >= forMs) return true;
      }
      return rows.length > 0;
    },
    /** Occurrences that were detached from a series (all of them, or those from `fromStart` on). */
    detached(seriesId: ID, fromStart?: string): EventRecord[] {
      const rows = fromStart === undefined ? q.detached.all(seriesId) : q.detachedFrom.all(seriesId, fromStart);
      return (rows as EventRow[]).map(hydrate);
    },
    /** Remove occurrences that were detached from a series (all of them, or those from `fromStart` on). */
    deleteDetached(seriesId: ID, fromStart?: string): void {
      if (fromStart === undefined) q.deleteDetached.run(seriesId);
      else q.deleteDetachedFrom.run(seriesId, fromStart);
    },
    moveDetached: (fromSeriesId: ID, toSeriesId: ID, fromStart: string): void => {
      q.moveDetachedFrom.run(toSeriesId, fromSeriesId, fromStart);
    },
    retagFeedEvents: (feedId: ID, categoryId: ID | null, memberIds: ID[]): void => {
      q.retagFeedEvents.run(categoryId, JSON.stringify(memberIds), feedId);
    },

    /* Feeds */
    feeds: (): CalendarFeed[] => (q.feeds.all() as FeedRow[]).map(toFeed),
    feed(id: ID): CalendarFeed | null {
      const row = q.feed.get(id) as FeedRow | undefined;
      return row ? toFeed(row) : null;
    },
    insertFeed(f: Pick<CalendarFeed, 'name' | 'url' | 'categoryId' | 'memberIds'>): CalendarFeed {
      const row = { id: newId(), name: f.name, url: f.url, category_id: f.categoryId, member_ids: JSON.stringify(f.memberIds), created_at: nowIso() };
      q.insertFeed.run(row);
      return toFeed(q.feed.get(row.id) as FeedRow);
    },
    updateFeed(f: CalendarFeed): void {
      q.updateFeed.run({ id: f.id, name: f.name, url: f.url, category_id: f.categoryId, member_ids: JSON.stringify(f.memberIds) });
    },
    feedSynced: (id: ID, eventCount: number): void => {
      q.feedSynced.run(nowIso(), eventCount, id);
    },
    feedFailed: (id: ID, message: string): void => {
      q.feedFailed.run(message, id);
    },
    deleteFeed: (id: ID): boolean => q.deleteFeed.run(id).changes > 0,

    /* Meta */
    meta(key: string): string | null {
      const row = q.meta.get(key) as { value: string } | undefined;
      return row?.value ?? null;
    },
    setMeta: (key: string, value: string): void => {
      q.setMeta.run(key, value);
    },
    clearMeta: (key: string): void => {
      q.clearMeta.run(key);
    },
  };
}
