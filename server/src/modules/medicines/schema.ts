import type { Migration } from '../../core/types.js';

/**
 * Medicines: new tables only. No existing table is changed, so a household upgrading keeps everything as it was.
 * A person's medicines go when they leave the household (ON DELETE CASCADE): they are that person's health records.
 */
export const medicineMigrations: Migration[] = [
  {
    id: 'medicines-001-init',
    sql: `
      -- One row per person who has (or had) medicine settings. No row = the defaults.
      CREATE TABLE medicines_people (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        -- JSON array: the grown-ups a grown-up has chosen to see and look after their medicines.
        carer_ids TEXT NOT NULL DEFAULT '[]',
        -- A child may log their own doses (a grown-up allows it).
        child_may_log INTEGER NOT NULL DEFAULT 0,
        -- Notifications may name the medicine (off: "Time for Sam's medicine").
        show_names INTEGER NOT NULL DEFAULT 0,
        follow_up_minutes INTEGER NOT NULL DEFAULT 30,
        updated_at TEXT NOT NULL,
        updated_by TEXT
      );

      CREATE TABLE medicines (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        strength TEXT NOT NULL DEFAULT '',
        dose TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '',
        prescriber TEXT NOT NULL DEFAULT '',
        schedule TEXT NOT NULL DEFAULT 'daily',
        times TEXT NOT NULL DEFAULT '[]',
        weekdays TEXT NOT NULL DEFAULT '[]',
        min_hours_between REAL,
        max_per_24h INTEGER,
        start_date TEXT NOT NULL,
        end_date TEXT,
        stock INTEGER,
        low_stock_at INTEGER,
        -- The one "running low" reminder has gone; a refill (or stock set above the line) clears it.
        low_stock_sent INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        created_by TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX medicines_by_member ON medicines (member_id);

      -- Every log is kept. slot: the "HH:mm" of a scheduled dose (its uniqueness key: one log per dose), "n:<id>"
      -- for an as-needed dose, "x:<id>" once a log is undone or replaced, so the dose can be logged again.
      CREATE TABLE medicines_doses (
        id TEXT PRIMARY KEY,
        medicine_id TEXT NOT NULL REFERENCES medicines(id) ON DELETE CASCADE,
        member_id TEXT NOT NULL,
        date TEXT NOT NULL,
        slot TEXT NOT NULL,
        slot_time TEXT,
        status TEXT NOT NULL DEFAULT 'taken',
        taken_at TEXT NOT NULL,
        logged_at TEXT NOT NULL,
        logged_by TEXT,
        note TEXT NOT NULL DEFAULT '',
        override INTEGER NOT NULL DEFAULT 0,
        override_reason TEXT NOT NULL DEFAULT '',
        took_stock INTEGER NOT NULL DEFAULT 0,
        undone_at TEXT,
        undone_by TEXT,
        UNIQUE (medicine_id, date, slot)
      );
      CREATE INDEX medicines_doses_by_medicine ON medicines_doses (medicine_id, taken_at);
      CREATE INDEX medicines_doses_by_date ON medicines_doses (date);
    `,
  },
  {
    // Someone who had medicines as a grown-up and has been made a child: those stay as private as before.
    id: 'medicines-002-kept-private',
    sql: `ALTER TABLE medicines_people ADD COLUMN kept_private INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // A column only: when the person last let every grown-up see what had been private to them.
    id: 'medicines-003-released',
    sql: `ALTER TABLE medicines_people ADD COLUMN released_at TEXT;`,
  },
];
