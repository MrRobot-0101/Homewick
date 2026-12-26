/**
 * The database file's name: homewick.db, formerly hearth.db.
 *
 * New installs create homewick.db. An existing install's hearth.db is copied, never moved, the first time
 * a version with this file starts on it:
 *
 *   1. hearth.db must pass `PRAGMA integrity_check`, and there must be room for the copy.
 *   2. The copy is made with SQLite's online backup API (consistent even with a -wal file beside it) into a
 *      hidden working file, then re-opened and checked: integrity, every table's row count and the list of
 *      applied migrations must match hearth.db.
 *   3. A record of the copy is written (database-migration.json: when, and hearth.db's size, time and
 *      SHA-256 as it was left), then the working file is renamed to homewick.db in one step.
 *
 * hearth.db stays exactly where it was, as the copy's original: going back to an earlier version opens it
 * as before (see "Going back to the previous version" in docs/INSTALL.md).
 *
 * On later starts, with both files present, homewick.db is used only while hearth.db is still the file that
 * was copied. If hearth.db has changed since (an earlier version has been run on it), or there is no record
 * of a copy at all, the server refuses to start and says which file to move aside: it never guesses, so a new
 * or empty homewick.db can never quietly stand in for a household's data.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';

export const DB_FILE_NAME = 'homewick.db';
/** The database's name before version 0.9. Only read, to copy it to DB_FILE_NAME. */
export const LEGACY_DB_FILE_NAME = 'hearth.db';
/** The record of the copy, beside the database. */
export const DB_MIGRATION_RECORD = 'database-migration.json';
const WORKING = `.${DB_FILE_NAME}.copying`;
const SIDE = ['-wal', '-shm', '-journal'];
/** Room to leave on the disk on top of the copy. */
const SPACE_MARGIN = 64 * 1024 * 1024;

export interface DbMigrationRecord {
  from: string;
  to: string;
  copiedAt: string;
  appVersion: string;
  legacy: { bytes: number; mtimeMs: number; sha256: string };
  tables: Record<string, number>;
  migrations: string[];
}

export type DbFileState = 'fresh' | 'current' | 'copied' | 'current-after-copy';

/** Why the server will not open either database file. The message says what to do. */
export class DatabaseFileError extends Error {}

interface Log {
  info(msg: string): void;
  warn(msg: string): void;
}

const exists = (p: string) => fs.existsSync(p);

async function sha256File(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function tableCounts(db: Database.Database): Record<string, number> {
  const out: Record<string, number> = {};
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[];
  for (const { name } of tables) out[name] = (db.prepare(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`).get() as { n: number }).n;
  return out;
}

function appliedMigrations(db: Database.Database): string[] {
  try {
    return (db.prepare('SELECT id FROM _migrations ORDER BY id').all() as { id: string }[]).map((r) => r.id);
  } catch {
    return [];
  }
}

function fsyncPath(p: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(p, 'r');
    fs.fsyncSync(fd);
  } catch {
    /* not every file system lets a folder be synced */
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function readRecord(dataDir: string): DbMigrationRecord | null {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(dataDir, DB_MIGRATION_RECORD), 'utf8')) as DbMigrationRecord;
    return r && r.from === LEGACY_DB_FILE_NAME && r.to === DB_FILE_NAME && typeof r.legacy?.sha256 === 'string' ? r : null;
  } catch {
    return null;
  }
}

/** Is hearth.db still the file that was copied (no -wal with changes in it, same content)? */
async function legacyUnchanged(dataDir: string, record: DbMigrationRecord): Promise<boolean> {
  const legacy = path.join(dataDir, LEGACY_DB_FILE_NAME);
  const wal = `${legacy}-wal`;
  if (exists(wal) && fs.statSync(wal).size > 0) return false;
  const st = fs.statSync(legacy);
  if (st.size !== record.legacy.bytes) return false;
  if (st.mtimeMs === record.legacy.mtimeMs) return true;
  return (await sha256File(legacy)) === record.legacy.sha256;
}

function freeBytes(dir: string): number | null {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

const removeWorking = (dataDir: string) => {
  for (const s of ['', ...SIDE]) fs.rmSync(path.join(dataDir, `${WORKING}${s}`), { force: true });
};

/**
 * Make sure `dataDir/homewick.db` is the household's database before it is opened: nothing to do on a new
 * install or one already using homewick.db; copy hearth.db when only that exists. Throws DatabaseFileError
 * (and changes nothing) when it cannot be sure which file is the household's.
 */
export async function prepareDatabaseFile(dataDir: string, opts: { log: Log; appVersion: string }): Promise<DbFileState> {
  const target = path.join(dataDir, DB_FILE_NAME);
  const legacy = path.join(dataDir, LEGACY_DB_FILE_NAME);
  if (!exists(legacy)) return exists(target) ? 'current' : 'fresh';

  if (exists(target)) {
    const record = readRecord(dataDir);
    if (!record) {
      throw new DatabaseFileError(
        `Both ${DB_FILE_NAME} and ${LEGACY_DB_FILE_NAME} are in ${dataDir}, and there is no record of one being copied from the other, ` +
          `so Homewick can't tell which holds your household. Move the one you don't want out of that folder (keep it somewhere safe) and start Homewick again. ` +
          `See "The database file" in docs/BACKUP.md.`,
      );
    }
    if (!(await legacyUnchanged(dataDir, record))) {
      throw new DatabaseFileError(
        `${LEGACY_DB_FILE_NAME} in ${dataDir} has changed since it was copied to ${DB_FILE_NAME} on ${record.copiedAt.slice(0, 10)} ` +
          `(an earlier version of Homewick has used it since), so Homewick can't tell which file holds the household you want. ` +
          `To carry on from ${LEGACY_DB_FILE_NAME}: move ${DB_FILE_NAME} out of that folder and start again, and it is copied afresh. ` +
          `Everyone is then signed out, and trusted devices, family members, roles and PINs are as ${LEGACY_DB_FILE_NAME} has them, so check them afterwards. ` +
          `To carry on from ${DB_FILE_NAME}: move ${LEGACY_DB_FILE_NAME} out of that folder instead. See "The database file" in docs/BACKUP.md.`,
      );
    }
    return 'current-after-copy';
  }

  // Only hearth.db: copy it. With a record of an earlier copy, everyone is signed out of the new one.
  const again = readRecord(dataDir) !== null;
  removeWorking(dataDir);
  const needed = fs.statSync(legacy).size + (exists(`${legacy}-wal`) ? fs.statSync(`${legacy}-wal`).size : 0);
  const free = freeBytes(dataDir);
  if (free !== null && needed + SPACE_MARGIN > free) {
    throw new DatabaseFileError(
      `Homewick needs to copy ${LEGACY_DB_FILE_NAME} to ${DB_FILE_NAME} in ${dataDir}, but there isn't room: it needs about ${Math.ceil((needed + SPACE_MARGIN) / 1048576)} MB free. Free some space and start again.`,
    );
  }
  const working = path.join(dataDir, WORKING);
  let tables: Record<string, number>;
  let migrations: string[];
  const source = new Database(legacy, { fileMustExist: true });
  try {
    const integrity = source.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') {
      throw new DatabaseFileError(
        `${LEGACY_DB_FILE_NAME} in ${dataDir} failed SQLite's integrity check (${String(integrity).slice(0, 120)}), so it was not copied and nothing was changed. See "If the database fails its check" in docs/BACKUP.md.`,
      );
    }
    tables = tableCounts(source);
    migrations = appliedMigrations(source);
    await source.backup(working);
  } catch (err) {
    removeWorking(dataDir);
    throw err;
  } finally {
    // Closing the last connection folds any -wal into hearth.db, so the file recorded below is the whole database.
    source.close();
  }

  try {
    const copy = new Database(working, { fileMustExist: true });
    try {
      const integrity = copy.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') throw new Error(`the copy failed its integrity check (${String(integrity).slice(0, 120)})`);
      const counts = tableCounts(copy);
      for (const [table, n] of Object.entries(tables)) {
        if (counts[table] !== n) throw new Error(`table ${table} has ${counts[table] ?? 'no'} rows in the copy and ${n} in ${LEGACY_DB_FILE_NAME}`);
      }
      if (Object.keys(counts).length !== Object.keys(tables).length) throw new Error('the copy has different tables');
      if (appliedMigrations(copy).join('\n') !== migrations.join('\n')) throw new Error('the copy has a different list of updates');
      // After the checks, which compare it with hearth.db row for row.
      if (again && 'sessions' in counts) copy.exec('DELETE FROM sessions');
    } finally {
      copy.close();
    }
    for (const s of SIDE) fs.rmSync(`${working}${s}`, { force: true });
    fsyncPath(working);
  } catch (err) {
    removeWorking(dataDir);
    throw new DatabaseFileError(`Copying ${LEGACY_DB_FILE_NAME} to ${DB_FILE_NAME} in ${dataDir} didn't check out, so nothing was changed: ${(err as Error).message}`);
  }

  const st = fs.statSync(legacy);
  const record: DbMigrationRecord = {
    from: LEGACY_DB_FILE_NAME,
    to: DB_FILE_NAME,
    copiedAt: new Date().toISOString(),
    appVersion: opts.appVersion,
    legacy: { bytes: st.size, mtimeMs: st.mtimeMs, sha256: await sha256File(legacy) },
    tables,
    migrations,
  };
  const recordTmp = path.join(dataDir, `.${DB_MIGRATION_RECORD}.tmp`);
  await fsp.writeFile(recordTmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  fsyncPath(recordTmp);
  await fsp.rename(recordTmp, path.join(dataDir, DB_MIGRATION_RECORD));
  await fsp.rename(working, target);
  fsyncPath(dataDir);
  const rows = Object.values(tables).reduce((a, b) => a + b, 0);
  opts.log.warn(
    `Copied ${LEGACY_DB_FILE_NAME} to ${DB_FILE_NAME} in ${dataDir} and checked the copy (${Object.keys(tables).length} tables, ${rows} rows). ` +
      `${LEGACY_DB_FILE_NAME} is kept unchanged for going back to an earlier version.`,
  );
  if (again) {
    opts.log.warn(
      `${LEGACY_DB_FILE_NAME} had been copied before, so everyone was signed out. Trusted devices, family members, roles and PINs are as ${LEGACY_DB_FILE_NAME} has them: ` +
        'check Settings → Trusted devices and Settings → Family, remove any person or device that should no longer get in, and change any PIN that others may know.',
    );
  }
  return 'copied';
}
