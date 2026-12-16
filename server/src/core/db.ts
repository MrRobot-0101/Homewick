import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Config } from './config.js';
import type { Migration } from './types.js';

export function openDb(config: Config): Database.Database {
  if (config.dbFile !== ':memory:') fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
  const db = new Database(config.dbFile);
  db.pragma('journal_mode = WAL');
  // With WAL, NORMAL syncs at checkpoints rather than on every commit: the database cannot be corrupted by a power
  // cut (the last moments of changes may be lost), and an SD card is written far less often.
  db.pragma('synchronous = NORMAL');
  // One big transaction (a restore, a large import) must not leave a large write-ahead file behind for good.
  db.pragma('journal_size_limit = 67108864');
  // Another process (the command line, a backup) holding the database briefly makes a write wait, not fail.
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`);
  return db;
}

export function runMigrations(db: Database.Database, migrations: Migration[]): void {
  const applied = new Set(db.prepare('SELECT id FROM _migrations').all().map((r) => (r as { id: string }).id));
  const mark = db.prepare('INSERT INTO _migrations (id, applied_at) VALUES (?, ?)');
  for (const m of migrations) {
    if (applied.has(m.id)) continue;
    db.transaction(() => {
      db.exec(m.sql);
      mark.run(m.id, new Date().toISOString());
    })();
  }
}

/**
 * Keep the query planner's statistics up to date (it only looks at tables that changed a lot, so it is cheap).
 * Run after migrations at start, once a day, and before closing.
 */
export function optimiseDb(db: Database.Database, atStart = false): void {
  try {
    db.pragma(atStart ? 'optimize = 0x10002' : 'optimize');
  } catch {
    /* a read-only or closing database: nothing to do */
  }
}
