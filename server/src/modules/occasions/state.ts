/**
 * Shared plumbing for the occasions module: migrations, the clock tests replace,
 * who is asking (the viewer), and small row helpers.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ID, IsoDate, Member, SessionRole } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { forbidden, localDate } from '../../core/util.js';

/**
 * Someone who was a grown-up here and has been made a child keeps their own say over their wishlist (wishlists.ts).
 * On its own, so that a restore by hand can add it to an older backup (core/restore-files.ts).
 */
export const wishlistOwnSayMigrations: Migration[] = [
  {
    id: 'occasions-006-wishlist-own-say',
    sql: `
      CREATE TABLE occasions_wishlist_own_say (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL
      );
    `,
  },
];

export const migrations: Migration[] = [
  {
    id: 'occasions-001-init',
    sql: `
      -- People outside the household the family buys for or remembers.
      CREATE TABLE occasions_people (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        relationship TEXT NOT NULL DEFAULT '',
        birthday TEXT,
        birth_year_known INTEGER NOT NULL DEFAULT 1,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      -- Occasions the family added. Birthdays and Christmas are worked out, not stored.
      CREATE TABLE occasions_items (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        icon TEXT NOT NULL,
        date TEXT NOT NULL,
        year_known INTEGER NOT NULL DEFAULT 1,
        date_rule TEXT NOT NULL DEFAULT 'fixed',
        repeat TEXT NOT NULL DEFAULT 'yearly',
        member_ids TEXT NOT NULL DEFAULT '[]',
        person_ids TEXT NOT NULL DEFAULT '[]',
        remind_days_before TEXT NOT NULL DEFAULT '[]',
        notes TEXT NOT NULL DEFAULT '',
        created_by TEXT,
        created_at TEXT NOT NULL
      );

      -- What the family changed about a built-in occasion (keyed by its worked-out id).
      CREATE TABLE occasions_overrides (
        occasion_id TEXT PRIMARY KEY,
        remind_days_before TEXT,
        notes TEXT,
        hidden INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE occasions_wishlist (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        link TEXT NOT NULL DEFAULT '',
        price REAL,
        want INTEGER NOT NULL DEFAULT 2,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX occasions_wishlist_by_member ON occasions_wishlist (member_id);

      CREATE TABLE occasions_gifts (
        id TEXT PRIMARY KEY,
        occasion_id TEXT,
        year INTEGER,
        recipient_type TEXT NOT NULL,
        recipient_id TEXT NOT NULL,
        name TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        price REAL,
        shop TEXT NOT NULL DEFAULT '',
        link TEXT NOT NULL DEFAULT '',
        buyer_id TEXT,
        status TEXT NOT NULL DEFAULT 'idea',
        hidden_from TEXT NOT NULL DEFAULT '[]',
        hide_from_children INTEGER NOT NULL DEFAULT 0,
        wishlist_item_id TEXT REFERENCES occasions_wishlist(id) ON DELETE SET NULL,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX occasions_gifts_by_occasion ON occasions_gifts (occasion_id, year);
      CREATE INDEX occasions_gifts_by_wish ON occasions_gifts (wishlist_item_id);

      -- recipient_type 'overall' (recipient_id '') is the budget for the whole occasion.
      CREATE TABLE occasions_budgets (
        occasion_id TEXT NOT NULL,
        recipient_type TEXT NOT NULL,
        recipient_id TEXT NOT NULL DEFAULT '',
        amount REAL NOT NULL,
        PRIMARY KEY (occasion_id, recipient_type, recipient_id)
      );

      CREATE TABLE occasions_date_ideas (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        setting TEXT NOT NULL DEFAULT 'out',
        suits TEXT NOT NULL DEFAULT 'either',
        rough_cost REAL,
        notes TEXT NOT NULL DEFAULT '',
        last_done TEXT,
        times_done INTEGER NOT NULL DEFAULT 0,
        created_by TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE occasions_bucket (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'other',
        suggested_by TEXT,
        notes TEXT NOT NULL DEFAULT '',
        target_date TEXT,
        target_season TEXT,
        target_year INTEGER,
        done_on TEXT,
        done_notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE TABLE occasions_bucket_votes (
        bucket_id TEXT NOT NULL REFERENCES occasions_bucket(id) ON DELETE CASCADE,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        PRIMARY KEY (bucket_id, member_id)
      );
    `,
  },
  {
    id: 'occasions-002-budget-years-and-links',
    sql: `
      -- A budget belongs to one year's occasion (Christmas 2026), not to the occasion for ever.
      -- Year 0 means "the coming one": the module works it out when it starts (it needs today's date).
      CREATE TABLE occasions_budgets_v2 (
        occasion_id TEXT NOT NULL,
        year INTEGER NOT NULL,
        recipient_type TEXT NOT NULL,
        recipient_id TEXT NOT NULL DEFAULT '',
        amount REAL NOT NULL,
        PRIMARY KEY (occasion_id, year, recipient_type, recipient_id)
      );
      INSERT INTO occasions_budgets_v2 (occasion_id, year, recipient_type, recipient_id, amount)
        SELECT occasion_id, 0, recipient_type, recipient_id, amount FROM occasions_budgets;
      DROP TABLE occasions_budgets;
      ALTER TABLE occasions_budgets_v2 RENAME TO occasions_budgets;

      -- An occasion with nobody named is about the whole family. One about people who have since
      -- left is about nobody in particular — not suddenly about everyone.
      ALTER TABLE occasions_items ADD COLUMN for_everyone INTEGER NOT NULL DEFAULT 0;
      UPDATE occasions_items SET for_everyone = CASE WHEN member_ids = '[]' AND person_ids = '[]' THEN 1 ELSE 0 END;

      -- A date idea put on the family calendar.
      ALTER TABLE occasions_date_ideas ADD COLUMN event_id TEXT;
      ALTER TABLE occasions_date_ideas ADD COLUMN event_date TEXT;

      -- A date a child picked for a bucket-list item reminds the grown-ups only, until one of them agrees it.
      ALTER TABLE occasions_bucket ADD COLUMN target_confirmed INTEGER NOT NULL DEFAULT 1;
    `,
  },
  {
    id: 'occasions-003-notes-settings-archive',
    sql: `
      -- Notes on an occasion, each with who may read it. Slot 'main' is the note older screens edit as
      -- the occasion's "notes". Existing notes are copied in as grown-ups only (that only ever tightens who
      -- sees them); the old columns are left as they were and no longer read.
      CREATE TABLE occasions_notes (
        id TEXT PRIMARY KEY,
        occasion_id TEXT NOT NULL,
        text TEXT NOT NULL,
        visibility TEXT NOT NULL DEFAULT 'adults',
        about_ids TEXT NOT NULL DEFAULT '[]',
        slot TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX occasions_notes_by_occasion ON occasions_notes (occasion_id);
      INSERT INTO occasions_notes (id, occasion_id, text, visibility, about_ids, slot, created_by, created_at, updated_at)
        SELECT lower(hex(randomblob(7))), occasion_id, notes, 'adults', '[]', 'main', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM occasions_overrides WHERE notes IS NOT NULL AND trim(notes) <> '';
      INSERT INTO occasions_notes (id, occasion_id, text, visibility, about_ids, slot, created_by, created_at, updated_at)
        SELECT lower(hex(randomblob(7))), id, notes, 'adults', '[]', 'main', created_by, created_at, created_at
        FROM occasions_items WHERE trim(notes) <> '';

      -- The area's own settings (the children's price limit for present ideas).
      CREATE TABLE occasions_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      -- Someone who has left the household: the presents planned for them are kept (archived), not deleted.
      -- The name is noted as they leave, so the archive can say whose they were.
      CREATE TABLE occasions_former (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        removed_at TEXT NOT NULL
      );
    `,
  },
  {
    id: 'occasions-004-notes-kept-from',
    sql: `
      -- Members an occasion was about, taken off it since: the notes that were there stay kept from them.
      ALTER TABLE occasions_notes ADD COLUMN kept_from TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    id: 'occasions-005-budget-kept-from',
    sql: `
      -- The same for an overall budget: members taken off the occasion do not come to see it.
      ALTER TABLE occasions_budgets ADD COLUMN kept_from TEXT NOT NULL DEFAULT '[]';
    `,
  },
  ...wishlistOwnSayMigrations,
  {
    // Columns only: who the occasion was about when a note was written or changed, and when an overall budget was
    // set. Only those are kept from someone taken off it. Null = not known.
    id: 'occasions-007-written-while-on',
    sql: `
      ALTER TABLE occasions_notes ADD COLUMN people_then TEXT;
      ALTER TABLE occasions_budgets ADD COLUMN people_then TEXT;
    `,
  },
  {
    // A one-off keeps its presents and budgets under the year of its date. Those of one that was moved are stored under
    // the year it was moved from: they follow it. Several other years, or a present already given, are a history (it used
    // to come round), which stays as it is. So does a budget where the date's year has one already.
    id: 'occasions-008-one-off-years',
    sql: `
      CREATE TEMP TABLE occasions_moved AS
        SELECT o.id AS id, CAST(substr(o.date, 1, 4) AS INTEGER) AS year
        FROM occasions_items o
        JOIN (SELECT occasion_id, year FROM occasions_gifts UNION SELECT occasion_id, year FROM occasions_budgets) x
          ON x.occasion_id = o.id AND x.year <> CAST(substr(o.date, 1, 4) AS INTEGER)
        WHERE o.repeat = 'once'
        AND NOT EXISTS (SELECT 1 FROM occasions_gifts g WHERE g.occasion_id = o.id AND g.status = 'given' AND g.year <> CAST(substr(o.date, 1, 4) AS INTEGER))
        GROUP BY o.id HAVING COUNT(DISTINCT x.year) = 1;
      UPDATE OR IGNORE occasions_budgets SET year = (SELECT m.year FROM occasions_moved m WHERE m.id = occasion_id)
        WHERE occasion_id IN (SELECT id FROM occasions_moved);
      UPDATE occasions_gifts SET year = (SELECT m.year FROM occasions_moved m WHERE m.id = occasion_id)
        WHERE occasion_id IN (SELECT id FROM occasions_moved);
      DROP TABLE occasions_moved;
    `,
  },
];

/** Who is asking. Every answer about presents is worked out for one viewer. */
export interface Viewer {
  role: SessionRole;
  /** Null for wall displays. */
  memberId: ID | null;
  isAdult: boolean;
  isChild: boolean;
  isDisplay: boolean;
}

export function viewerOf(req: FastifyRequest): Viewer {
  return toViewer({ role: req.auth?.role ?? 'display', memberId: req.auth?.memberId ?? null });
}

/** A viewer from a bare role and member id (the attachments guard gets only those). */
export function toViewer(who: { role: SessionRole; memberId: ID | null }): Viewer {
  const { role, memberId } = who;
  return { role, memberId, isAdult: role === 'admin' || role === 'adult', isChild: role === 'child', isDisplay: role === 'display' || !memberId };
}

/** The signed-in member, or a 403 for wall displays. */
export function memberViewer(req: FastifyRequest, message = 'This is not available on a wall display'): Viewer & { memberId: ID } {
  const v = viewerOf(req);
  if (v.isDisplay || !v.memberId) throw forbidden(message);
  return v as Viewer & { memberId: ID };
}

export interface OccasionsState {
  /** The clock, for everything time-dependent. Tests replace it. */
  now: () => Date;
}

const states = new WeakMap<FastifyInstance, OccasionsState>();

export function initState(app: FastifyInstance): OccasionsState {
  const state: OccasionsState = { now: () => new Date() };
  states.set(app, state);
  return state;
}

/** The module's state for an app — throws if the module has not registered on it. */
export function occasionsState(app: FastifyInstance): OccasionsState {
  const state = states.get(app);
  if (!state) throw new Error('occasions module is not registered on this app');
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

/** Household-local today, by the module's clock. */
export function todayFor(app: FastifyInstance): IsoDate {
  return localDate(safeTimezone(app.settings.get().timezone), occasionsState(app).now());
}

export function jsonStrings(text: string | null | undefined): string[] {
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function jsonNumbers(text: string | null | undefined): number[] {
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)) : [];
  } catch {
    return [];
  }
}

export const money = (n: number): number => Math.round(n * 100) / 100;

export const isAdultMember = (m: Member): boolean => m.role === 'admin' || m.role === 'adult';
