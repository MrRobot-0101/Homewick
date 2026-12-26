/** Tables, row mapping and queries for Google Calendar sync. */
import type Database from 'better-sqlite3';
import type { GoogleSyncDirection, ID } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { newId, nowIso } from '../../core/util.js';

export const migrations: Migration[] = [
  {
    id: 'gcal-001-init',
    sql: `
      -- One Google account per family member. Tokens stay in this table: never sent to a client, never logged.
      CREATE TABLE gcal_accounts (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL UNIQUE REFERENCES members(id) ON DELETE CASCADE,
        email TEXT NOT NULL DEFAULT '',
        refresh_token TEXT NOT NULL,
        access_token TEXT,
        access_expires_at INTEGER NOT NULL DEFAULT 0,
        needs_reconnect INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL
      );

      -- "Connect" attempts in flight: a random single-use value Google hands back to the callback.
      CREATE TABLE gcal_oauth_states (
        state TEXT PRIMARY KEY,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        return_to TEXT NOT NULL DEFAULT 'web',
        expires_at INTEGER NOT NULL
      );

      -- A Google calendar kept in step with Hearth.
      CREATE TABLE gcal_links (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES gcal_accounts(id) ON DELETE CASCADE,
        google_calendar_id TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        access_role TEXT NOT NULL DEFAULT 'reader',
        category_id TEXT REFERENCES calendar_categories(id) ON DELETE SET NULL,
        member_ids TEXT NOT NULL DEFAULT '[]',
        direction TEXT NOT NULL DEFAULT 'two-way',
        push_target INTEGER NOT NULL DEFAULT 0,
        push_family INTEGER NOT NULL DEFAULT 0,
        sync_token TEXT,
        last_synced_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (account_id, google_calendar_id)
      );

      -- Which Hearth event is which Google event. One Hearth event can be tied to several Google
      -- events (a family event sent to both parents' calendars); a Google event to one Hearth event.
      CREATE TABLE gcal_event_links (
        id TEXT PRIMARY KEY,
        -- The Hearth event. For a cancelled-occurrence marker (cancelled = 1): the series it belongs to.
        event_id TEXT NOT NULL,
        link_id TEXT NOT NULL REFERENCES gcal_links(id) ON DELETE CASCADE,
        account_id TEXT NOT NULL,
        google_calendar_id TEXT NOT NULL,
        google_event_id TEXT NOT NULL,
        ical_uid TEXT,
        -- NULL until Google has confirmed the event exists (a Hearth event not yet sent).
        etag TEXT,
        google_updated TEXT,
        -- 'google' = the event arrived from Google; 'hearth' = Hearth created the Google copy.
        origin TEXT NOT NULL,
        -- 1 = the same Google event seen again through another calendar or account: followed, never written to.
        mirror INTEGER NOT NULL DEFAULT 0,
        -- 1 = Hearth put the event on this calendar because of who it is for ("new Hearth events go here"),
        -- so it leaves the calendar again if that person comes off the event.
        by_rule INTEGER NOT NULL DEFAULT 0,
        -- For one occurrence of a repeating Google event: the series' Google id and the occurrence it replaces.
        recurring_event_id TEXT,
        original_start TEXT,
        cancelled INTEGER NOT NULL DEFAULT 0,
        -- The Google-side fields (JSON) as last agreed with Google; a push sends only what differs.
        synced TEXT,
        -- A change made in Hearth still to be sent: 'upsert' | 'delete'.
        pending TEXT,
        pending_since TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (link_id, google_event_id)
      );
      CREATE INDEX gcal_event_links_event ON gcal_event_links (event_id);
      CREATE INDEX gcal_event_links_google ON gcal_event_links (google_calendar_id, google_event_id);
      CREATE INDEX gcal_event_links_uid ON gcal_event_links (ical_uid);
      CREATE INDEX gcal_event_links_pending ON gcal_event_links (pending, next_attempt_at);
    `,
  },
  {
    // Sending to Google becomes a separate switch, off unless someone turns it on (existing connections
    // included: until now Homewick wrote to Google without being asked). Plus how far back and ahead the
    // first import reaches, and a record of edits that clashed so people can see what happened.
    id: 'gcal-002-import-and-send-switch',
    sql: `
      ALTER TABLE gcal_accounts ADD COLUMN send_to_google INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE gcal_accounts ADD COLUMN import_past_months INTEGER NOT NULL DEFAULT 3;
      ALTER TABLE gcal_accounts ADD COLUMN import_future_months INTEGER NOT NULL DEFAULT 12;

      -- The same event changed (or deleted) in Hearth and in Google before they caught up, and which side was kept.
      CREATE TABLE gcal_conflicts (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES gcal_accounts(id) ON DELETE CASCADE,
        event_id TEXT,
        title TEXT NOT NULL,
        kept TEXT NOT NULL,
        kind TEXT NOT NULL,
        at TEXT NOT NULL,
        dismissed INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX gcal_conflicts_account ON gcal_conflicts (account_id, dismissed, at);
    `,
  },
  {
    // What a Google-linked event was tied to when someone deleted it in Homewick, so that putting it back from
    // "Recently deleted" ties it up again instead of the next sync bringing in a second copy.
    id: 'gcal-003-deleted-event-memory',
    sql: `
      CREATE TABLE gcal_deleted_links (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        link_id TEXT NOT NULL REFERENCES gcal_links(id) ON DELETE CASCADE,
        google_event_id TEXT NOT NULL,
        -- 1 = Google's copy has been deleted too (Hearth sent the deletion, or Google already had).
        google_gone INTEGER NOT NULL DEFAULT 0,
        -- The event link as it was (JSON).
        link_row TEXT NOT NULL,
        deleted_at TEXT NOT NULL
      );
      CREATE INDEX gcal_deleted_links_event ON gcal_deleted_links (event_id);
      CREATE INDEX gcal_deleted_links_google ON gcal_deleted_links (link_id, google_event_id);
    `,
  },
  {
    // A calendar with too much repeating to work through is tried once a day, not every few minutes.
    id: 'gcal-004-retry-later',
    sql: `ALTER TABLE gcal_links ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // Which Google calendar each event was tied to before its tie went (disconnected, unticked, the member removed),
    // so that connecting that calendar again finds it. A new tie for an event that had none starts the memory afresh.
    // Followed copies and cancelled dates are not ties of the event's own.
    id: 'gcal-005-past-ties',
    sql: `
      CREATE TABLE gcal_past_ties (
        event_id TEXT NOT NULL,
        google_calendar_id TEXT NOT NULL,
        PRIMARY KEY (event_id, google_calendar_id)
      );
      CREATE TRIGGER gcal_past_ties_kept AFTER DELETE ON gcal_event_links WHEN OLD.cancelled = 0 AND OLD.mirror = 0
      BEGIN
        INSERT OR IGNORE INTO gcal_past_ties (event_id, google_calendar_id) VALUES (OLD.event_id, OLD.google_calendar_id);
      END;
      CREATE TRIGGER gcal_past_ties_renewed AFTER INSERT ON gcal_event_links
      WHEN NEW.cancelled = 0 AND NEW.mirror = 0
        AND NOT EXISTS (SELECT 1 FROM gcal_event_links WHERE event_id = NEW.event_id AND id <> NEW.id AND cancelled = 0 AND mirror = 0)
      BEGIN
        DELETE FROM gcal_past_ties WHERE event_id = NEW.event_id;
      END;
    `,
  },
  {
    // An event left with followed copies only (the person whose calendar it came through was removed): the first copy
    // takes over, and its calendar is listed from the start again. Only events that carry the Google event's own UID.
    id: 'gcal-005-followed-copies-take-over',
    sql: `
      CREATE TEMP TABLE gcal_heirs AS
        SELECT m.id, m.link_id FROM gcal_event_links m
        JOIN calendar_events e ON e.id = m.event_id AND e.uid = m.ical_uid
        WHERE m.mirror = 1 AND m.cancelled = 0
          AND m.id = (SELECT f.id FROM gcal_event_links f WHERE f.event_id = m.event_id AND f.cancelled = 0 ORDER BY f.mirror, f.created_at, f.id LIMIT 1);
      UPDATE gcal_links SET sync_token = NULL WHERE id IN (SELECT link_id FROM gcal_heirs);
      UPDATE gcal_event_links SET mirror = 0, etag = '', google_updated = NULL WHERE id IN (SELECT id FROM gcal_heirs);
      DROP TABLE gcal_heirs;
    `,
  },
  {
    // A followed copy that has just taken over is read from Google once, as its calendar may not report it again.
    id: 'gcal-006-read-again',
    sql: `CREATE TABLE gcal_read_again (event_link_id TEXT PRIMARY KEY REFERENCES gcal_event_links(id) ON DELETE CASCADE);`,
  },
];

/** How long Homewick remembers a deleted event's Google ties (longer than the longest "Recently deleted" setting). */
export const DELETED_MEMORY_DAYS = 400;

/** Defaults and limits for how much of a Google calendar the first import brings in. */
export const IMPORT_PAST_DEFAULT = 3;
export const IMPORT_FUTURE_DEFAULT = 12;
export const IMPORT_PAST_MAX = 24;
export const IMPORT_FUTURE_MAX = 36;
/** Conflicts kept per account (older ones are dropped). */
const CONFLICTS_KEPT = 50;

/* ─────────────────────────────── Shapes ─────────────────────────────── */

export interface Account {
  id: ID;
  memberId: ID;
  email: string;
  refreshToken: string;
  accessToken: string | null;
  /** Epoch milliseconds. */
  accessExpiresAt: number;
  needsReconnect: boolean;
  lastError: string | null;
  createdAt: string;
  /** "Also send Homewick changes to Google": off unless the member turns it on. */
  sendToGoogle: boolean;
  importPastMonths: number;
  importFutureMonths: number;
}

export interface Conflict {
  id: ID;
  accountId: ID;
  eventId: ID | null;
  title: string;
  kept: 'google' | 'hearth';
  kind: 'changed' | 'deleted';
  at: string;
}

export interface OAuthState {
  state: string;
  memberId: ID;
  sessionId: string;
  redirectUri: string;
  /** Where in Homewick to come back to: Settings → Calendars (the default) or the setup guide. */
  page?: 'setup';
  expiresAt: number;
}

export interface Link {
  id: ID;
  accountId: ID;
  googleCalendarId: string;
  name: string;
  accessRole: string;
  categoryId: ID | null;
  memberIds: ID[];
  direction: GoogleSyncDirection;
  pushTarget: boolean;
  pushFamily: boolean;
  syncToken: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export type Pending = 'upsert' | 'delete';

/** A deleted event's tie to Google, kept so a restore re-ties it (see gcal-003). */
export interface DeletedLink {
  id: ID;
  eventId: ID;
  linkId: ID;
  googleEventId: string;
  googleGone: boolean;
  link: EventLink;
  deletedAt: string;
}

export interface EventLink {
  id: ID;
  eventId: ID;
  linkId: ID;
  accountId: ID;
  googleCalendarId: string;
  googleEventId: string;
  icalUid: string | null;
  etag: string | null;
  googleUpdated: string | null;
  origin: 'google' | 'hearth';
  mirror: boolean;
  byRule: boolean;
  recurringEventId: string | null;
  originalStart: string | null;
  cancelled: boolean;
  synced: string | null;
  pending: Pending | null;
  pendingSince: string | null;
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
  createdAt: string;
}

interface AccountRow {
  id: string;
  member_id: string;
  email: string;
  refresh_token: string;
  access_token: string | null;
  access_expires_at: number;
  needs_reconnect: number;
  last_error: string | null;
  created_at: string;
  send_to_google: number;
  import_past_months: number;
  import_future_months: number;
}
const toAccount = (r: AccountRow): Account => ({
  id: r.id,
  memberId: r.member_id,
  email: r.email,
  refreshToken: r.refresh_token,
  accessToken: r.access_token,
  accessExpiresAt: r.access_expires_at,
  needsReconnect: r.needs_reconnect === 1,
  lastError: r.last_error,
  createdAt: r.created_at,
  sendToGoogle: r.send_to_google === 1,
  importPastMonths: r.import_past_months,
  importFutureMonths: r.import_future_months,
});

interface ConflictRow {
  id: string;
  account_id: string;
  event_id: string | null;
  title: string;
  kept: string;
  kind: string;
  at: string;
}
const toConflict = (r: ConflictRow): Conflict => ({
  id: r.id,
  accountId: r.account_id,
  eventId: r.event_id,
  title: r.title,
  kept: r.kept === 'hearth' ? 'hearth' : 'google',
  kind: r.kind === 'deleted' ? 'deleted' : 'changed',
  at: r.at,
});

interface StateRow {
  state: string;
  member_id: string;
  session_id: string;
  redirect_uri: string;
  return_to: string;
  expires_at: number;
}

interface LinkRow {
  id: string;
  account_id: string;
  google_calendar_id: string;
  name: string;
  access_role: string;
  category_id: string | null;
  member_ids: string;
  direction: string;
  push_target: number;
  push_family: number;
  sync_token: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
}
function stringArray(text: string): string[] {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
const toLink = (r: LinkRow): Link => ({
  id: r.id,
  accountId: r.account_id,
  googleCalendarId: r.google_calendar_id,
  name: r.name,
  accessRole: r.access_role,
  categoryId: r.category_id,
  memberIds: stringArray(r.member_ids),
  direction: r.direction === 'import-only' ? 'import-only' : 'two-way',
  pushTarget: r.push_target === 1,
  pushFamily: r.push_family === 1,
  syncToken: r.sync_token,
  lastSyncedAt: r.last_synced_at,
  lastError: r.last_error,
  createdAt: r.created_at,
});

interface EventLinkRow {
  id: string;
  event_id: string;
  link_id: string;
  account_id: string;
  google_calendar_id: string;
  google_event_id: string;
  ical_uid: string | null;
  etag: string | null;
  google_updated: string | null;
  origin: string;
  mirror: number;
  by_rule: number;
  recurring_event_id: string | null;
  original_start: string | null;
  cancelled: number;
  synced: string | null;
  pending: string | null;
  pending_since: string | null;
  attempts: number;
  next_attempt_at: number;
  last_error: string | null;
  created_at: string;
}
const toEventLink = (r: EventLinkRow): EventLink => ({
  id: r.id,
  eventId: r.event_id,
  linkId: r.link_id,
  accountId: r.account_id,
  googleCalendarId: r.google_calendar_id,
  googleEventId: r.google_event_id,
  icalUid: r.ical_uid,
  etag: r.etag,
  googleUpdated: r.google_updated,
  origin: r.origin === 'hearth' ? 'hearth' : 'google',
  mirror: r.mirror === 1,
  byRule: r.by_rule === 1,
  recurringEventId: r.recurring_event_id,
  originalStart: r.original_start,
  cancelled: r.cancelled === 1,
  synced: r.synced,
  pending: r.pending === 'upsert' || r.pending === 'delete' ? r.pending : null,
  pendingSince: r.pending_since,
  attempts: r.attempts,
  nextAttemptAt: r.next_attempt_at,
  lastError: r.last_error,
  createdAt: r.created_at,
});

/* ──────────────────────────────── Store ─────────────────────────────── */

export type GcalStore = ReturnType<typeof createGcalStore>;

export function createGcalStore(db: Database.Database) {
  const q = {
    accounts: db.prepare('SELECT * FROM gcal_accounts ORDER BY created_at, id'),
    account: db.prepare('SELECT * FROM gcal_accounts WHERE id = ?'),
    accountByMember: db.prepare('SELECT * FROM gcal_accounts WHERE member_id = ?'),
    accountCount: db.prepare('SELECT COUNT(*) AS n FROM gcal_accounts'),
    upsertAccount: db.prepare(`
      INSERT INTO gcal_accounts (id, member_id, email, refresh_token, access_token, access_expires_at, needs_reconnect, last_error, created_at)
      VALUES (@id, @member_id, @email, @refresh_token, @access_token, @access_expires_at, 0, NULL, @created_at)
      ON CONFLICT(member_id) DO UPDATE SET
        email = excluded.email, refresh_token = excluded.refresh_token, access_token = excluded.access_token,
        access_expires_at = excluded.access_expires_at, needs_reconnect = 0, last_error = NULL
    `),
    setAccess: db.prepare('UPDATE gcal_accounts SET access_token = ?, access_expires_at = ?, last_error = NULL WHERE id = ?'),
    setRefresh: db.prepare('UPDATE gcal_accounts SET refresh_token = ? WHERE id = ?'),
    setNeedsReconnect: db.prepare('UPDATE gcal_accounts SET needs_reconnect = 1, access_token = NULL, access_expires_at = 0, last_error = ? WHERE id = ?'),
    setAccountError: db.prepare('UPDATE gcal_accounts SET last_error = ? WHERE id = ?'),
    deleteAccount: db.prepare('DELETE FROM gcal_accounts WHERE id = ?'),
    setOptions: db.prepare('UPDATE gcal_accounts SET send_to_google = @send_to_google, import_past_months = @import_past_months, import_future_months = @import_future_months WHERE id = @id'),

    insertConflict: db.prepare('INSERT INTO gcal_conflicts (id, account_id, event_id, title, kept, kind, at) VALUES (@id, @account_id, @event_id, @title, @kept, @kind, @at)'),
    conflictsOf: db.prepare('SELECT * FROM gcal_conflicts WHERE account_id = ? AND dismissed = 0 ORDER BY at DESC, rowid DESC LIMIT ?'),
    dismissConflict: db.prepare('UPDATE gcal_conflicts SET dismissed = 1 WHERE account_id = ? AND id = ?'),
    dismissAllConflicts: db.prepare('UPDATE gcal_conflicts SET dismissed = 1 WHERE account_id = ?'),
    pruneConflicts: db.prepare('DELETE FROM gcal_conflicts WHERE account_id = ? AND id NOT IN (SELECT id FROM gcal_conflicts WHERE account_id = ? ORDER BY at DESC, rowid DESC LIMIT ?)'),

    insertState: db.prepare(
      'INSERT INTO gcal_oauth_states (state, member_id, session_id, redirect_uri, return_to, expires_at) VALUES (@state, @member_id, @session_id, @redirect_uri, @return_to, @expires_at)',
    ),
    state: db.prepare('SELECT * FROM gcal_oauth_states WHERE state = ?'),
    deleteState: db.prepare('DELETE FROM gcal_oauth_states WHERE state = ?'),
    deleteStatesBefore: db.prepare('DELETE FROM gcal_oauth_states WHERE expires_at < ?'),
    deleteStatesOf: db.prepare('DELETE FROM gcal_oauth_states WHERE member_id = ?'),

    links: db.prepare('SELECT * FROM gcal_links ORDER BY created_at, id'),
    linksOf: db.prepare('SELECT * FROM gcal_links WHERE account_id = ? ORDER BY name COLLATE NOCASE, created_at, id'),
    link: db.prepare('SELECT * FROM gcal_links WHERE id = ?'),
    pushTargets: db.prepare(`SELECT * FROM gcal_links WHERE push_target = 1 AND direction = 'two-way' ORDER BY created_at, id`),
    insertLink: db.prepare(`
      INSERT INTO gcal_links (id, account_id, google_calendar_id, name, access_role, category_id, member_ids, direction, push_target, push_family, created_at)
      VALUES (@id, @account_id, @google_calendar_id, @name, @access_role, @category_id, @member_ids, @direction, @push_target, @push_family, @created_at)
    `),
    updateLink: db.prepare(`
      UPDATE gcal_links SET name = @name, access_role = @access_role, category_id = @category_id, member_ids = @member_ids,
        direction = @direction, push_target = @push_target, push_family = @push_family WHERE id = @id
    `),
    setSyncToken: db.prepare('UPDATE gcal_links SET sync_token = ? WHERE id = ?'),
    linkSynced: db.prepare('UPDATE gcal_links SET sync_token = ?, last_synced_at = ?, last_error = NULL WHERE id = ?'),
    linkFailed: db.prepare('UPDATE gcal_links SET last_error = ? WHERE id = ?'),
    retryAt: db.prepare('SELECT retry_at FROM gcal_links WHERE id = ?'),
    setRetryAt: db.prepare('UPDATE gcal_links SET retry_at = ? WHERE id = ?'),
    deleteLink: db.prepare('DELETE FROM gcal_links WHERE id = ?'),
    linkEventCount: db.prepare('SELECT COUNT(*) AS n FROM gcal_event_links WHERE link_id = ? AND cancelled = 0'),

    eventLink: db.prepare('SELECT * FROM gcal_event_links WHERE id = ?'),
    eventLinkByGoogle: db.prepare('SELECT * FROM gcal_event_links WHERE link_id = ? AND google_event_id = ?'),
    eventLinksOfEvent: db.prepare('SELECT * FROM gcal_event_links WHERE event_id = ? ORDER BY created_at, id'),
    eventLinksOfLink: db.prepare('SELECT * FROM gcal_event_links WHERE link_id = ? ORDER BY created_at, id'),
    eventLinksAnywhere: db.prepare('SELECT * FROM gcal_event_links WHERE google_calendar_id = ? AND google_event_id = ? ORDER BY mirror, created_at, id'),
    eventLinksByUid: db.prepare('SELECT * FROM gcal_event_links WHERE ical_uid = ? AND cancelled = 0 ORDER BY mirror, created_at, id'),
    instancesOf: db.prepare('SELECT * FROM gcal_event_links WHERE link_id = ? AND recurring_event_id = ? ORDER BY created_at, id'),
    // Nothing can be sent for an account that needs connecting again: connecting starts a sync.
    due: db.prepare(
      'SELECT * FROM gcal_event_links WHERE pending IS NOT NULL AND next_attempt_at <= ? AND account_id NOT IN (SELECT id FROM gcal_accounts WHERE needs_reconnect = 1) ORDER BY pending_since, created_at, id LIMIT 200',
    ),
    nextDue: db.prepare('SELECT MIN(next_attempt_at) AS at FROM gcal_event_links WHERE pending IS NOT NULL AND account_id NOT IN (SELECT id FROM gcal_accounts WHERE needs_reconnect = 1)'),
    pendingCountOf: db.prepare('SELECT COUNT(*) AS n FROM gcal_event_links WHERE pending IS NOT NULL AND account_id = ?'),
    toReadAgain: db.prepare('SELECT l.* FROM gcal_event_links l JOIN gcal_read_again r ON r.event_link_id = l.id ORDER BY l.created_at, l.id'),
    readAgain: db.prepare('INSERT OR IGNORE INTO gcal_read_again (event_link_id) VALUES (?)'),
    readDone: db.prepare('DELETE FROM gcal_read_again WHERE event_link_id = ?'),
    pastTie: db.prepare('SELECT 1 FROM gcal_past_ties WHERE event_id = ? AND google_calendar_id = ?'),
    insertEventLink: db.prepare(`
      INSERT INTO gcal_event_links (
        id, event_id, link_id, account_id, google_calendar_id, google_event_id, ical_uid, etag, google_updated, origin, mirror, by_rule,
        recurring_event_id, original_start, cancelled, synced, pending, pending_since, attempts, next_attempt_at, last_error, created_at
      ) VALUES (
        @id, @event_id, @link_id, @account_id, @google_calendar_id, @google_event_id, @ical_uid, @etag, @google_updated, @origin, @mirror, @by_rule,
        @recurring_event_id, @original_start, @cancelled, @synced, @pending, @pending_since, @attempts, @next_attempt_at, @last_error, @created_at
      )
    `),
    updateEventLink: db.prepare(`
      UPDATE gcal_event_links SET
        event_id = @event_id, ical_uid = @ical_uid, etag = @etag, google_updated = @google_updated, origin = @origin, mirror = @mirror, by_rule = @by_rule,
        recurring_event_id = @recurring_event_id, original_start = @original_start, cancelled = @cancelled, synced = @synced,
        pending = @pending, pending_since = @pending_since, attempts = @attempts, next_attempt_at = @next_attempt_at, last_error = @last_error
      WHERE id = @id
    `),
    deleteEventLink: db.prepare('DELETE FROM gcal_event_links WHERE id = ?'),
    deleteEventLinksOfEvent: db.prepare('DELETE FROM gcal_event_links WHERE event_id = ?'),
    rememberDeleted: db.prepare(
      'INSERT OR REPLACE INTO gcal_deleted_links (id, event_id, link_id, google_event_id, google_gone, link_row, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    deletedOfEvent: db.prepare('SELECT * FROM gcal_deleted_links WHERE event_id = ? ORDER BY deleted_at, id'),
    deletedByGoogle: db.prepare('SELECT * FROM gcal_deleted_links WHERE link_id = ? AND google_event_id = ? LIMIT 1'),
    deletedGone: db.prepare('UPDATE gcal_deleted_links SET google_gone = 1 WHERE id = ?'),
    dropDeleted: db.prepare('DELETE FROM gcal_deleted_links WHERE id = ?'),
    pruneDeleted: db.prepare('DELETE FROM gcal_deleted_links WHERE deleted_at < ?'),
  };

  type DeletedRow = { id: string; event_id: string; link_id: string; google_event_id: string; google_gone: number; link_row: string; deleted_at: string };
  const toDeleted = (r: DeletedRow): DeletedLink => ({
    id: r.id,
    eventId: r.event_id,
    linkId: r.link_id,
    googleEventId: r.google_event_id,
    googleGone: r.google_gone === 1,
    link: JSON.parse(r.link_row) as EventLink,
    deletedAt: r.deleted_at,
  });

  const eventLinkParams = (m: EventLink) => ({
    id: m.id,
    event_id: m.eventId,
    link_id: m.linkId,
    account_id: m.accountId,
    google_calendar_id: m.googleCalendarId,
    google_event_id: m.googleEventId,
    ical_uid: m.icalUid,
    etag: m.etag,
    google_updated: m.googleUpdated,
    origin: m.origin,
    mirror: m.mirror ? 1 : 0,
    by_rule: m.byRule ? 1 : 0,
    recurring_event_id: m.recurringEventId,
    original_start: m.originalStart,
    cancelled: m.cancelled ? 1 : 0,
    synced: m.synced,
    pending: m.pending,
    pending_since: m.pendingSince,
    attempts: m.attempts,
    next_attempt_at: m.nextAttemptAt,
    last_error: m.lastError,
    created_at: m.createdAt,
  });

  const linkParams = (l: Link) => ({
    id: l.id,
    account_id: l.accountId,
    google_calendar_id: l.googleCalendarId,
    name: l.name,
    access_role: l.accessRole,
    category_id: l.categoryId,
    member_ids: JSON.stringify(l.memberIds),
    direction: l.direction,
    push_target: l.pushTarget ? 1 : 0,
    push_family: l.pushFamily ? 1 : 0,
    created_at: l.createdAt,
  });

  return {
    transaction: <T>(fn: () => T): T => db.transaction(fn)(),

    /* Accounts */
    accounts: (): Account[] => (q.accounts.all() as AccountRow[]).map(toAccount),
    hasAccounts: (): boolean => (q.accountCount.get() as { n: number }).n > 0,
    account(id: ID): Account | null {
      const row = q.account.get(id) as AccountRow | undefined;
      return row ? toAccount(row) : null;
    },
    accountOf(memberId: ID): Account | null {
      const row = q.accountByMember.get(memberId) as AccountRow | undefined;
      return row ? toAccount(row) : null;
    },
    /** Create the member's account, or replace its tokens when they connect again. */
    saveAccount(input: { memberId: ID; email: string; refreshToken: string; accessToken: string | null; accessExpiresAt: number }): Account {
      q.upsertAccount.run({
        id: newId(),
        member_id: input.memberId,
        email: input.email,
        refresh_token: input.refreshToken,
        access_token: input.accessToken,
        access_expires_at: input.accessExpiresAt,
        created_at: nowIso(),
      });
      return toAccount(q.accountByMember.get(input.memberId) as AccountRow);
    },
    setAccess: (id: ID, token: string, expiresAt: number): void => {
      q.setAccess.run(token, expiresAt, id);
    },
    setRefresh: (id: ID, token: string): void => {
      q.setRefresh.run(token, id);
    },
    setNeedsReconnect: (id: ID, message: string): void => {
      q.setNeedsReconnect.run(message, id);
    },
    setAccountError: (id: ID, message: string | null): void => {
      q.setAccountError.run(message, id);
    },
    deleteAccount: (id: ID): boolean => q.deleteAccount.run(id).changes > 0,
    setOptions(id: ID, o: Pick<Account, 'sendToGoogle' | 'importPastMonths' | 'importFutureMonths'>): void {
      q.setOptions.run({ id, send_to_google: o.sendToGoogle ? 1 : 0, import_past_months: o.importPastMonths, import_future_months: o.importFutureMonths });
    },

    /* Conflicts */
    addConflict(c: Omit<Conflict, 'id' | 'at'> & { at: string }): void {
      q.insertConflict.run({ id: newId(), account_id: c.accountId, event_id: c.eventId, title: c.title.slice(0, 200), kept: c.kept, kind: c.kind, at: c.at });
      q.pruneConflicts.run(c.accountId, c.accountId, CONFLICTS_KEPT);
    },
    conflictsOf: (accountId: ID, limit = 20): Conflict[] => (q.conflictsOf.all(accountId, limit) as ConflictRow[]).map(toConflict),
    dismissConflicts(accountId: ID, ids?: ID[]): void {
      if (!ids) q.dismissAllConflicts.run(accountId);
      else for (const id of ids) q.dismissConflict.run(accountId, id);
    },

    /* Connect attempts */
    insertState(s: OAuthState): void {
      q.insertState.run({ state: s.state, member_id: s.memberId, session_id: s.sessionId, redirect_uri: s.redirectUri, return_to: s.page === 'setup' ? 'web:setup' : 'web', expires_at: s.expiresAt });
    },
    /** Read and remove a state in one step: each one can be used exactly once. */
    takeState(state: string): OAuthState | null {
      return db.transaction((): OAuthState | null => {
        const row = q.state.get(state) as StateRow | undefined;
        if (!row) return null;
        q.deleteState.run(state);
        return {
          state: row.state,
          memberId: row.member_id,
          sessionId: row.session_id,
          redirectUri: row.redirect_uri,
          // The column holds "web", with ":setup" added when the setup guide started it (no schema change).
          ...(row.return_to.split(':')[1] === 'setup' ? { page: 'setup' as const } : {}),
          expiresAt: row.expires_at,
        };
      })();
    },
    pruneStates: (nowMs: number): void => {
      q.deleteStatesBefore.run(nowMs);
    },
    deleteStatesOf: (memberId: ID): void => {
      q.deleteStatesOf.run(memberId);
    },

    /* Linked calendars */
    links: (): Link[] => (q.links.all() as LinkRow[]).map(toLink),
    linksOf: (accountId: ID): Link[] => (q.linksOf.all(accountId) as LinkRow[]).map(toLink),
    link(id: ID): Link | null {
      const row = q.link.get(id) as LinkRow | undefined;
      return row ? toLink(row) : null;
    },
    /** Calendars that take new Homewick events (always two-way). */
    pushTargets: (): Link[] => (q.pushTargets.all() as LinkRow[]).map(toLink),
    insertLink(input: Omit<Link, 'id' | 'syncToken' | 'lastSyncedAt' | 'lastError' | 'createdAt'>): Link {
      const link: Link = { ...input, id: newId(), syncToken: null, lastSyncedAt: null, lastError: null, createdAt: nowIso() };
      q.insertLink.run(linkParams(link));
      return link;
    },
    updateLink: (l: Link): void => {
      q.updateLink.run(linkParams(l));
    },
    setSyncToken: (id: ID, token: string | null): void => {
      q.setSyncToken.run(token, id);
    },
    linkSynced: (id: ID, syncToken: string | null, at: string): void => {
      q.linkSynced.run(syncToken, at, id);
    },
    linkFailed: (id: ID, message: string): void => {
      q.linkFailed.run(message, id);
    },
    /** When the background sync may next try this calendar (0 = whenever it likes). */
    retryAt: (id: ID): number => (q.retryAt.get(id) as { retry_at: number } | undefined)?.retry_at ?? 0,
    setRetryAt: (id: ID, at: number): void => {
      q.setRetryAt.run(at, id);
    },
    deleteLink: (id: ID): boolean => q.deleteLink.run(id).changes > 0,
    linkEventCount: (id: ID): number => (q.linkEventCount.get(id) as { n: number }).n,

    /* Event ↔ Google event */
    eventLink(id: ID): EventLink | null {
      const row = q.eventLink.get(id) as EventLinkRow | undefined;
      return row ? toEventLink(row) : null;
    },
    eventLinkByGoogle(linkId: ID, googleEventId: string): EventLink | null {
      const row = q.eventLinkByGoogle.get(linkId, googleEventId) as EventLinkRow | undefined;
      return row ? toEventLink(row) : null;
    },
    /** Every row for a Homewick event, cancelled-occurrence markers included. */
    eventLinksOfEvent: (eventId: ID): EventLink[] => (q.eventLinksOfEvent.all(eventId) as EventLinkRow[]).map(toEventLink),
    eventLinksOfLink: (linkId: ID): EventLink[] => (q.eventLinksOfLink.all(linkId) as EventLinkRow[]).map(toEventLink),
    /** The same Google event (calendar id + event id) seen through any linked calendar; the one written to comes first. */
    eventLinksAnywhere: (googleCalendarId: string, googleEventId: string): EventLink[] =>
      (q.eventLinksAnywhere.all(googleCalendarId, googleEventId) as EventLinkRow[]).map(toEventLink),
    eventLinksByUid: (icalUid: string): EventLink[] => (q.eventLinksByUid.all(icalUid) as EventLinkRow[]).map(toEventLink),
    /** Rows for single occurrences (changed or cancelled) of a repeating Google event. */
    instancesOf: (linkId: ID, recurringEventId: string): EventLink[] => (q.instancesOf.all(linkId, recurringEventId) as EventLinkRow[]).map(toEventLink),
    /** Rows that have taken over and are still to be read from Google (see gcal-006). */
    toReadAgain: (): EventLink[] => (q.toReadAgain.all() as EventLinkRow[]).map(toEventLink),
    readAgain: (id: ID): void => {
      q.readAgain.run(id);
    },
    /** False when the row was not waiting to be read (another round has read it since). */
    readDone: (id: ID): boolean => q.readDone.run(id).changes > 0,
    /** Changes waiting to be sent whose (re)try time has come. */
    due: (nowMs: number): EventLink[] => (q.due.all(nowMs) as EventLinkRow[]).map(toEventLink),
    /** When the next waiting change may be (re)tried; null when nothing is waiting. */
    nextDueAt(): number | null {
      return (q.nextDue.get() as { at: number | null }).at;
    },
    pendingCountOf: (accountId: ID): number => (q.pendingCountOf.get(accountId) as { n: number }).n,
    insertEventLink(input: Partial<EventLink> & Pick<EventLink, 'eventId' | 'linkId' | 'accountId' | 'googleCalendarId' | 'googleEventId' | 'origin'>): EventLink {
      const row: EventLink = {
        id: newId(),
        icalUid: null,
        etag: null,
        googleUpdated: null,
        mirror: false,
        byRule: false,
        recurringEventId: null,
        originalStart: null,
        cancelled: false,
        synced: null,
        pending: null,
        pendingSince: null,
        attempts: 0,
        nextAttemptAt: 0,
        lastError: null,
        createdAt: nowIso(),
        ...input,
      };
      q.insertEventLink.run(eventLinkParams(row));
      return row;
    },
    updateEventLink: (m: EventLink): void => {
      q.updateEventLink.run(eventLinkParams(m));
    },
    deleteEventLink: (id: ID): void => {
      q.deleteEventLink.run(id);
    },
    /** Was this event tied to this Google calendar when it last lost its ties? */
    wasTiedTo: (eventId: ID, googleCalendarId: string): boolean => q.pastTie.get(eventId, googleCalendarId) !== undefined,
    deleteEventLinksOfEvent: (eventId: ID): void => {
      q.deleteEventLinksOfEvent.run(eventId);
    },
    /** The event was deleted in Homewick: move its tie to Google aside (out of syncing) until it is restored or forgotten. */
    rememberDeleted(m: EventLink, googleGone: boolean, at: string): void {
      q.deleteEventLink.run(m.id);
      const kept: EventLink = { ...m, pending: null, pendingSince: null, attempts: 0, nextAttemptAt: 0, lastError: null };
      q.rememberDeleted.run(m.id, m.eventId, m.linkId, m.googleEventId, googleGone ? 1 : 0, JSON.stringify(kept), at);
    },
    deletedOfEvent: (eventId: ID): DeletedLink[] => (q.deletedOfEvent.all(eventId) as DeletedRow[]).map(toDeleted),
    deletedByGoogle(linkId: ID, googleEventId: string): DeletedLink | null {
      const row = q.deletedByGoogle.get(linkId, googleEventId) as DeletedRow | undefined;
      return row ? toDeleted(row) : null;
    },
    markDeletedGone: (id: ID): void => {
      q.deletedGone.run(id);
    },
    dropDeleted: (id: ID): void => {
      q.dropDeleted.run(id);
    },
    pruneDeleted: (beforeIso: string): void => {
      q.pruneDeleted.run(beforeIso);
    },
  };
}
