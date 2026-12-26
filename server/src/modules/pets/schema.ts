import type { Migration } from '../../core/types.js';

export const petMigrations: Migration[] = [
  {
    id: 'pets-001-init',
    sql: `
      CREATE TABLE pets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        species TEXT NOT NULL DEFAULT 'other',
        breed TEXT NOT NULL DEFAULT '',
        date_of_birth TEXT,
        sex TEXT NOT NULL DEFAULT 'unknown',
        neutered INTEGER,
        markings TEXT NOT NULL DEFAULT '',
        emoji TEXT NOT NULL DEFAULT '🐾',
        color TEXT NOT NULL DEFAULT '#C2912B',
        microchip TEXT NOT NULL DEFAULT '',
        vet_name TEXT NOT NULL DEFAULT '',
        vet_phone TEXT NOT NULL DEFAULT '',
        vet_address TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        walks INTEGER NOT NULL DEFAULT 0,
        child_feed INTEGER NOT NULL DEFAULT 1,
        child_walk INTEGER NOT NULL DEFAULT 1,
        child_medicate INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE pets_meals (
        id TEXT PRIMARY KEY,
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        time TEXT NOT NULL,
        food TEXT NOT NULL DEFAULT '',
        amount TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE INDEX pets_meals_by_pet ON pets_meals (pet_id, time);

      -- One row per meal per day: the UNIQUE constraint is what stops a double feed.
      CREATE TABLE pets_feeds (
        id TEXT PRIMARY KEY,
        meal_id TEXT NOT NULL REFERENCES pets_meals(id) ON DELETE CASCADE,
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        fed_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        fed_at TEXT NOT NULL,
        via_display INTEGER NOT NULL DEFAULT 0,
        UNIQUE (meal_id, date)
      );
      CREATE INDEX pets_feeds_by_date ON pets_feeds (date);

      CREATE TABLE pets_meds (
        id TEXT PRIMARY KEY,
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        dose TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '',
        schedule TEXT NOT NULL DEFAULT 'daily',
        times TEXT NOT NULL DEFAULT '[]',
        interval_days INTEGER,
        interval_months INTEGER,
        start_date TEXT NOT NULL,
        end_date TEXT,
        giver_id TEXT REFERENCES members(id) ON DELETE SET NULL,
        stock INTEGER,
        low_stock_at INTEGER,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE INDEX pets_meds_by_pet ON pets_meds (pet_id);

      -- slot: the "HH:mm" of a daily medicine, '' for a date-based dose, a timestamp for an as-needed one.
      CREATE TABLE pets_doses (
        id TEXT PRIMARY KEY,
        med_id TEXT NOT NULL REFERENCES pets_meds(id) ON DELETE CASCADE,
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        slot TEXT NOT NULL DEFAULT '',
        given_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        given_at TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        UNIQUE (med_id, date, slot)
      );
      CREATE INDEX pets_doses_by_date ON pets_doses (date);

      CREATE TABLE pets_appointments (
        id TEXT PRIMARY KEY,
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        time TEXT,
        reason TEXT NOT NULL DEFAULT '',
        vet TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        done INTEGER NOT NULL DEFAULT 0,
        outcome TEXT NOT NULL DEFAULT '',
        cost REAL,
        follow_up_date TEXT,
        event_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX pets_appointments_by_date ON pets_appointments (date);

      CREATE TABLE pets_records (
        id TEXT PRIMARY KEY,
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        kind TEXT NOT NULL DEFAULT 'vaccination',
        name TEXT NOT NULL,
        date_given TEXT NOT NULL,
        next_due TEXT,
        vet TEXT NOT NULL DEFAULT '',
        batch TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX pets_records_by_pet ON pets_records (pet_id, date_given);

      CREATE TABLE pets_insurance (
        id TEXT PRIMARY KEY,
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        policy_number TEXT NOT NULL DEFAULT '',
        renewal_date TEXT,
        price REAL,
        price_period TEXT NOT NULL DEFAULT 'year',
        excess REAL,
        claims_phone TEXT NOT NULL DEFAULT '',
        cover TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE pets_costs (
        id TEXT PRIMARY KEY,
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        kind TEXT NOT NULL DEFAULT 'other',
        label TEXT NOT NULL,
        amount REAL NOT NULL,
        frequency TEXT NOT NULL DEFAULT 'monthly',
        next_due TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE pets_weights (
        id TEXT PRIMARY KEY,
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        kg REAL NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX pets_weights_by_pet ON pets_weights (pet_id, date);

      CREATE TABLE pets_health (
        id TEXT PRIMARY KEY,
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'other',
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX pets_health_by_pet ON pets_health (pet_id, date);

      CREATE TABLE pets_walk_slots (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        time TEXT NOT NULL
      );
      INSERT INTO pets_walk_slots (id, name, time) VALUES
        ('morning', 'Morning', '07:30'),
        ('lunch', 'Lunchtime', '12:30'),
        ('evening', 'Evening', '17:30');

      CREATE TABLE pets_walk_rota (
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        weekday INTEGER NOT NULL,
        slot_id TEXT NOT NULL REFERENCES pets_walk_slots(id) ON DELETE CASCADE,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        PRIMARY KEY (pet_id, weekday, slot_id)
      );

      -- "Dad is doing Tuesday evening instead": one walk on one day handed to someone else.
      CREATE TABLE pets_walk_swaps (
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        slot_id TEXT NOT NULL REFERENCES pets_walk_slots(id) ON DELETE CASCADE,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        PRIMARY KEY (pet_id, date, slot_id)
      );

      CREATE TABLE pets_walks (
        id TEXT PRIMARY KEY,
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        slot_id TEXT REFERENCES pets_walk_slots(id) ON DELETE SET NULL,
        walked_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        walked_at TEXT NOT NULL,
        minutes INTEGER,
        note TEXT NOT NULL DEFAULT '',
        via_display INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX pets_walks_by_pet ON pets_walks (pet_id, date);
      CREATE UNIQUE INDEX pets_walks_one_per_slot ON pets_walks (pet_id, date, slot_id) WHERE slot_id IS NOT NULL;
    `,
  },
  {
    // Fix pass after review:
    //  - an appointment can be booked as the follow-up of an earlier one;
    //  - as-needed medicine can carry the label's limits (a gap between doses, at most N a day);
    //  - a dose remembers whether it took one from the box, so undoing it only puts back what it took;
    //  - a rota cell or a swap outlives the member it named (it shows as "Nobody yet" instead of vanishing).
    id: 'pets-002-follow-ups-limits-rota',
    sql: `
      ALTER TABLE pets_appointments ADD COLUMN follow_up_of TEXT REFERENCES pets_appointments(id) ON DELETE SET NULL;
      ALTER TABLE pets_meds ADD COLUMN max_per_day INTEGER;
      ALTER TABLE pets_meds ADD COLUMN min_hours_between REAL;
      ALTER TABLE pets_doses ADD COLUMN took_stock INTEGER NOT NULL DEFAULT 0;
      UPDATE pets_doses SET took_stock = 1 WHERE med_id IN (SELECT id FROM pets_meds WHERE stock IS NOT NULL);

      CREATE TABLE pets_walk_rota_next (
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        weekday INTEGER NOT NULL,
        slot_id TEXT NOT NULL REFERENCES pets_walk_slots(id) ON DELETE CASCADE,
        member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
        PRIMARY KEY (pet_id, weekday, slot_id)
      );
      INSERT INTO pets_walk_rota_next (pet_id, weekday, slot_id, member_id) SELECT pet_id, weekday, slot_id, member_id FROM pets_walk_rota;
      DROP TABLE pets_walk_rota;
      ALTER TABLE pets_walk_rota_next RENAME TO pets_walk_rota;

      CREATE TABLE pets_walk_swaps_next (
        pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        slot_id TEXT NOT NULL REFERENCES pets_walk_slots(id) ON DELETE CASCADE,
        member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
        PRIMARY KEY (pet_id, date, slot_id)
      );
      INSERT INTO pets_walk_swaps_next (pet_id, date, slot_id, member_id) SELECT pet_id, date, slot_id, member_id FROM pets_walk_swaps;
      DROP TABLE pets_walk_swaps;
      ALTER TABLE pets_walk_swaps_next RENAME TO pets_walk_swaps;
    `,
  },
  {
    // Production readiness (medicine safety, audit, member removal):
    //  - every medicine can carry the vet's limits: a unit, the usual quantity, the most per dose and a rolling
    //    "at most N in H hours" (copied from the old as-needed "at most N a day", which stays as it was);
    //  - a dose records how much, when it was really given and when it was logged, and is never deleted:
    //    a grown-up voids or corrects it with a reason. `slot` stays the uniqueness key of a scheduled dose
    //    (one record per medicine, day and time); a voided, corrected or knowingly extra dose moves to a key of
    //    its own, and `slot_time` keeps the "HH:mm" it was for;
    //  - `given_by_member` (no foreign key) remembers who gave a dose after they leave, so it reads "Former member";
    //  - `medicate_ids`: the children a grown-up has allowed by name to record a pet's medicine. Pets that already
    //    let children do it keep allowing the children in the family today.
    // Only columns are added and filled in: nothing is dropped or deleted.
    id: 'pets-003-medicine-safety',
    sql: `
      ALTER TABLE pets_meds ADD COLUMN unit TEXT NOT NULL DEFAULT '';
      ALTER TABLE pets_meds ADD COLUMN dose_quantity REAL;
      ALTER TABLE pets_meds ADD COLUMN max_per_dose REAL;
      ALTER TABLE pets_meds ADD COLUMN max_doses INTEGER;
      ALTER TABLE pets_meds ADD COLUMN max_doses_hours REAL;
      UPDATE pets_meds SET max_doses = max_per_day, max_doses_hours = 24 WHERE max_per_day IS NOT NULL;

      ALTER TABLE pets_doses ADD COLUMN slot_time TEXT;
      ALTER TABLE pets_doses ADD COLUMN quantity REAL;
      ALTER TABLE pets_doses ADD COLUMN recorded_at TEXT;
      ALTER TABLE pets_doses ADD COLUMN given_by_member TEXT;
      ALTER TABLE pets_doses ADD COLUMN status TEXT NOT NULL DEFAULT 'given';
      ALTER TABLE pets_doses ADD COLUMN override INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE pets_doses ADD COLUMN corrects TEXT;
      ALTER TABLE pets_doses ADD COLUMN replaced_by TEXT;
      ALTER TABLE pets_doses ADD COLUMN changed_at TEXT;
      ALTER TABLE pets_doses ADD COLUMN changed_by TEXT;
      ALTER TABLE pets_doses ADD COLUMN change_reason TEXT NOT NULL DEFAULT '';
      UPDATE pets_doses SET slot_time = slot WHERE slot GLOB '[0-2][0-9]:[0-5][0-9]';
      UPDATE pets_doses SET recorded_at = given_at, given_by_member = given_by;
      CREATE INDEX pets_doses_by_med ON pets_doses (med_id, given_at);

      ALTER TABLE pets ADD COLUMN medicate_ids TEXT NOT NULL DEFAULT '[]';
      UPDATE pets SET medicate_ids = (SELECT json_group_array(id) FROM members WHERE role = 'child') WHERE child_medicate = 1;
    `,
  },
  {
    // "When was this last given?" answered from the index, not from every dose ever recorded.
    id: 'pets-004-last-dose-index',
    sql: `CREATE INDEX IF NOT EXISTS pets_doses_last ON pets_doses (med_id, status, date);`,
  },
  {
    // Who recorded a dose (not always who gave it), and whether a child put themselves down for a swapped walk.
    // Columns only: doses already stored have no recorder, and stored swaps count as arranged for them.
    id: 'pets-005-who-recorded',
    sql: `
      ALTER TABLE pets_doses ADD COLUMN recorded_by TEXT;
      ALTER TABLE pets_walk_swaps ADD COLUMN taken_on INTEGER NOT NULL DEFAULT 0;
    `,
  },
];
