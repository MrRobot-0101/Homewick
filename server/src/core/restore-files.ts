/**
 * Self-hosted: `src/cli.ts restore <file or folder>`, the restore steps in docs/BACKUP.md.
 *
 * Takes a .tar.gz of a data folder, a folder holding a copy of one, or one of Homewick's own backup folders.
 * Run it with Homewick stopped. In order:
 *
 *   1. Unpack (or copy) it into a temporary folder inside the data folder, so on the same disk.
 *   2. Check it there: every entry a plain file or folder that stays inside, a Homewick database that passes
 *      SQLite's integrity check and is not from a newer Homewick, and the manifest if there is one.
 *   3. Sign everyone out in that copy. When the current database can be read, copy into it who and what may get in
 *      now (trusted devices, PINs, roles, invites, wall displays and feed addresses), as a restore from Settings does,
 *      and keep switched off what has been switched off. When it can't, unused invites in the copy end and its family
 *      calendar address is replaced. A folder an earlier restore put aside (`before-restore-…` or `restore/rollback-…`)
 *      keeps its own people, PINs and roles.
 *      The database stays as the release that made the backup left it, so that release can still use it. What it has
 *      no place for is kept beside it (CARRIED), and taken in if this release is the next to start on it.
 *   4. Move the current data into `before-restore-<date>-<time>` and the checked copy into its place.
 *
 * A backup protected with a passphrase (core/backup-protection.ts) is decrypted in that temporary folder, between
 * steps 1 and 2, with the passphrase or recovery key the person types. After that it is like any other.
 *
 * Until step 4 the current data is not touched, and step 4 only renames. Nothing is ever deleted except the
 * temporary folder: the person removes `before-restore-…` once they are happy, or restores it to go back.
 * Homewick's own backups inside the data folder stay where they are. If the power goes during step 4, a note beside
 * the data (`.restore-swap.json`) lets the next start of Homewick, or the next restore, put everything back.
 *
 * (Restoring from Settings → Backups: core/restore.ts.)
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyBaseLogger } from 'fastify';
import { appVersion, FILE_DIRS, formatBytes, freeBytes, listFiles, verifyBackup } from './backup.js';
import { NO_LONGER_PROTECTED, wasProtected, DamagedFile, decryptTo, ENC, readProtectedHeader, readProtection, unlock, type BackupKey } from './backup-protection.js';
import { safeguardingMigrations } from '../modules/assistant/safeguarding.js';
import { discoverKeptMigrations } from '../modules/discover/store.js';
import { ownSayMigrations } from '../modules/location/engine.js';
import { medicineMigrations } from '../modules/medicines/schema.js';
import { wishlistOwnSayMigrations } from '../modules/occasions/state.js';
import { authMigrations } from './auth.js';
import { approvingDevices } from './trust.js';
import { DB_FILE_NAME, LEGACY_DB_FILE_NAME } from './datafile.js';
import { runMigrations } from './db.js';
import { ACCESS_TABLES, BACKUP_NAME, keepAccess, keepSinceSetAside, keepSwitchedOff, NOT_ONLY_DATA, restoreRoot, undoInterruptedRestore, unknownSchema, widerScreens } from './restore.js';
import { findLink, isMountError, OWN_DISK_STEPS, present, RestoreStuck, settle, undoMoves, writeNote } from './restore-undo.js';
import { compareVersions, readVersionRecord } from './upgrade.js';

/** Where a restore puts the data it replaces, inside the data folder. */
export const BEFORE_RESTORE = 'before-restore-';
/** The temporary folder's name, and the note of a swap under way: both inside the data folder. */
const STAGING = '.restore-';
const SWAP_NOTE = '.restore-swap.json';
/** Free space to leave: a little, because a restore by hand may be somebody's last way out. */
const MARGIN = 32 * 1024 * 1024;
/** The longest list of files an archive may have: about two million. */
const MAX_LIST = 256 * 1024 * 1024;
/** What a built-in backup holds besides the data itself. Not wanted in a data folder. */
const BACKUP_ONLY = ['manifest.json', 'verified.json', 'README.txt'];

/**
 * A line for the terminal. File names and messages from a backup are shown as text: control characters, and those
 * that reorder or break a line, become "?".
 */
export const forTerminal = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, '?');

/** The restore was refused. The current data has not been changed. */
export class RestoreRefused extends Error {}

export interface FilesRestored {
  /** The folder holding the data that was replaced; null when the data folder was empty. */
  kept: string | null;
  members: number;
  photos: number;
  /** Trusted devices, PINs, roles and the rest of ACCESS_TABLES are as they were just before, not as in the backup. */
  accessKept: boolean;
  /** The source was data an earlier restore put aside: it has its own people, PINs, roles and trusted devices again. */
  wentBack?: boolean;
  /** Things the person should know, though the restore went ahead. */
  warnings: string[];
}

export interface RestoreFilesOptions {
  source: string;
  dataDir: string;
  /** Restore a copy that has a manifest it does not match, going by the database check alone. */
  ignoreManifest?: boolean;
  /** HOMEWICK_ALLOW_DOWNGRADE: accept a database a newer version has used. */
  allowDowngrade?: boolean;
  /**
   * Asks for a protected backup's passphrase or recovery key: up to MAX_TRIES times, `wrong` from the second time on.
   * Null: there is nobody to ask.
   */
  askPassphrase?: (wrong: boolean) => Promise<string | null>;
  /** Asked before restoring a backup that was made protected and is not any more. No answer, or no: it is refused. */
  confirmUnprotected?: () => Promise<boolean>;
}

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
const MAX_TRIES = 3;
const firstLine = (s: string) => s.trim().split('\n')[0]!.slice(0, 200);
const LINK = "That backup has a link or a special file in it, so it isn't safe to restore";
const NO_ROOM = "There isn't room for the backup beside the data that is there now. Free some space and try again.";

/** Refuse before writing anything: a small archive can unpack to more than any disk holds. */
function refuseIfNoRoom(dir: string, bytes: number): void {
  const free = freeBytes(dir);
  if (free !== null && bytes + MARGIN > free) throw new RestoreRefused(`${NO_ROOM} It needs about ${formatBytes(bytes)}, and ${formatBytes(Math.max(0, free - MARGIN))} can be used.`);
}

function tar(args: string[]): string {
  const r = spawnSync('tar', args, { encoding: 'utf8', maxBuffer: MAX_LIST });
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS') throw new RestoreRefused("That file lists far more files than a Homewick backup could hold, so it isn't safe to unpack.");
  if (r.error) throw new RestoreRefused(`The tar program couldn't be started (${r.error.message}).`);
  if (r.status !== 0) {
    if (/no space left/i.test(r.stderr)) throw new RestoreRefused(NO_ROOM);
    throw new RestoreRefused(`That file can't be unpacked: it is damaged, cut short or not a .tar.gz (${firstLine(r.stderr)}).`);
  }
  return r.stdout;
}

/** Put a copy of the backup in `staging`. */
async function unpack(source: string, isDir: boolean, staging: string): Promise<void> {
  if (isDir) {
    refuseIfNoRoom(staging, (await listFiles(source)).reduce((n, f) => n + f.bytes, 0));
    try {
      await fsp.cp(source, staging, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new RestoreRefused(NO_ROOM);
      throw new RestoreRefused(`That folder can't be copied (${(err as Error).message}).`);
    }
    return;
  }
  // Reading the list reads the whole file, so a file that is cut short is found before anything is unpacked.
  // Each line is the kind of entry and its permissions, owner, size, date, name and (for a hard link) target.
  // Owners are listed as numbers, as an owner's name can hold spaces and the size is found by its place in the line.
  let bytes = 0;
  for (const line of tar(['--numeric-owner', '-tvf', source]).split('\n').filter(Boolean)) {
    const entry = line.slice(-120);
    if (!/^[-dh]/.test(line)) throw new RestoreRefused(`${LINK}: ${entry}`);
    if (/ \/|[ /]\.\.(\/|$)/.test(line)) throw new RestoreRefused(`That file has an entry that points outside the backup, so it isn't safe to restore: ${entry}`);
    // GNU tar: "-rw-r--r-- 1000/1000 1234 …". Others: "-rw-r--r--  0 1000 1000 1234 …".
    const size = /^\S+\s+(?:\d+\/\d+|\d+\s+\d+\s+\d+)\s+(\d+)\s/.exec(line)?.[1];
    if (size === undefined) throw new RestoreRefused(`That file's list of what is in it can't be read, so it isn't safe to unpack: ${entry}`);
    bytes += Number(size);
  }
  refuseIfNoRoom(staging, bytes);
  tar(['-xf', source, '-C', staging]);
}

/** The key to a protected backup in `dir`, from the person restoring it. Null when the backup is not protected. */
async function keyFor(dir: string, opts: RestoreFilesOptions): Promise<BackupKey | null> {
  let header;
  try {
    header = await readProtectedHeader(dir);
  } catch (err) {
    throw new RestoreRefused(`That backup is protected with a passphrase, but ${(err as Error).message}.`);
  }
  if (!header) return null;
  for (let i = 0; i < MAX_TRIES; i++) {
    const typed = (await opts.askPassphrase?.(i > 0)) ?? null;
    if (typed === null) {
      if (i > 0) break;
      throw new RestoreRefused('That backup is protected. Its passphrase or its recovery key is needed to restore it.');
    }
    const key = typed.trim() ? await unlock(header, typed).catch((err: Error) => Promise.reject(new RestoreRefused(`${err.message}.`))) : null;
    if (key) return key;
  }
  throw new RestoreRefused("That isn't this backup's passphrase or recovery key. An older backup needs the one that was in use when it was made.");
}

/**
 * Turn a protected backup in `staging` into an ordinary one, a file at a time so it takes little more room than the
 * backup itself. Anything in it that is not encrypted did not come from Homewick, so it goes.
 */
async function decryptAll(staging: string, key: BackupKey, ignoreDamaged: boolean): Promise<string[]> {
  const warnings: string[] = [];
  const files = await listFiles(staging);
  for (const f of files) if (!f.rel.endsWith(ENC)) await fsp.rm(f.abs);
  for (const f of files.filter((x) => x.rel.endsWith(ENC))) {
    const rel = f.rel.slice(0, -ENC.length);
    const to = f.abs.slice(0, -ENC.length);
    try {
      await decryptTo(key, f.abs, to, rel, true);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new RestoreRefused(NO_ROOM);
      if (!(err instanceof DamagedFile)) throw err;
      // With --ignore-manifest a damaged photo or document is left out, as a missing one is in an ordinary backup.
      if (!ignoreDamaged || rel === DB_FILE_NAME) throw new RestoreRefused(`That backup is damaged: ${err.message}. Choose another backup.`);
      await fsp.rm(to, { force: true });
      warnings.push(`${err.message}, so it was left out.`);
    }
    await fsp.rm(f.abs);
  }
  // Without its manifest nobody can tell whether any files are missing.
  if (!ignoreDamaged && !fs.existsSync(path.join(staging, 'manifest.json'))) throw new RestoreRefused('That backup is incomplete: its manifest is missing. Choose another backup.');
  return warnings;
}

/**
 * Which key this database protects its backups with; null for none, undefined when that can't be told. The key itself
 * counts, by its checksum: its id is written in every protected.json, so two settings can share an id and not a key.
 */
function protectionOf(db: Database.Database): string | null | undefined {
  try {
    const p = readProtection(db);
    return p ? `${p.id}:${crypto.createHash('sha256').update(p.key).digest('hex')}` : null;
  } catch {
    return undefined; // a setting that can't be read, which backups report
  }
}

/**
 * The same for the household's data in `dataDir`, before it is replaced. Reading a database can leave files beside it,
 * so it is read through a second name in `staging`, and the data folder is left exactly as it is.
 */
function protectionIn(dataDir: string, staging: string): string | null | undefined {
  const name = [DB_FILE_NAME, LEGACY_DB_FILE_NAME].find((n) => present(path.join(dataDir, n)));
  if (!name) return null;
  const aside = fs.mkdtempSync(path.join(staging, STAGING));
  try {
    for (const end of ['', '-wal']) if (present(path.join(dataDir, `${name}${end}`))) fs.linkSync(path.join(dataDir, `${name}${end}`), path.join(aside, `was${end}`));
    const db = new Database(path.join(aside, 'was'), { readonly: true, fileMustExist: true });
    try {
      return protectionOf(db);
    } finally {
      db.close();
    }
  } catch {
    return undefined; // a damaged database, perhaps why there is a restore
  } finally {
    fs.rmSync(aside, { recursive: true, force: true });
  }
}

/** The key to new backups comes with the restored data. Say so unless it is the one that was in use until now. */
function protectionWarning(before: string | null | undefined, now: string | null | undefined): string | null {
  if (now && now !== before) return 'New backups will use the passphrase and recovery key that were in use when this backup was made. To use another, change it in Settings → Backups.';
  if (now === null && before) return 'This backup is from before backups were protected with a passphrase, so new ones will not be. Set it again in Settings → Backups.';
  return null;
}

/** `protection`: the key the restored data will protect its own backups with, as in protectionOf. */
type Checked = Pick<FilesRestored, 'members' | 'photos' | 'warnings'> & { protection: string | null | undefined };

const UNCHECKED =
  'Trusted devices, family members and PINs are as they were when this backup was made. Check Settings → Trusted devices and Settings → Family: ' +
  'remove any phone, computer or person that should no longer get in, and change any PIN that others may know.';

/**
 * For a copy whose access can't be taken from the household being replaced: links nobody has used yet stop working,
 * and the family calendar gets a new address. Returns what to tell the person about it.
 */
function endOldLinks(db: Database.Database): string {
  const has = (table: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (has('invites')) db.prepare('UPDATE invites SET expires_at = ? WHERE used_at IS NULL').run(new Date(Date.now() - 1000).toISOString());
  const replaced = has('calendar_meta') && db.prepare("UPDATE calendar_meta SET value = ? WHERE key = 'ical_token' AND value != ''").run(crypto.randomBytes(24).toString('base64url')).changes > 0;
  return (
    'Invite and PIN reset links in it that had not been used no longer work.' +
    (replaced ? ' The family calendar has a new address: add it to calendar apps again from Settings → Calendars.' : '') +
    ' Things to do calendar links are as they were then: replace any that others may have in Settings → Private calendar links.'
  );
}

/** Is `source` a folder an earlier restore put the household's data in? By hand (`before-restore-…`) or from Settings. */
const wasPutAside = (source: string): boolean =>
  path.basename(source).startsWith(BEFORE_RESTORE) || (path.basename(source).startsWith('rollback-') && path.basename(path.dirname(source)) === 'restore');

/** A copy of the current database in `aside`, so that the data folder is left exactly as it is; null when there is none. */
function copyCurrent(dataDir: string, aside: string): string | null {
  const name = [DB_FILE_NAME, LEGACY_DB_FILE_NAME].find((n) => present(path.join(dataDir, n)));
  if (!name) return null;
  const was = path.join(aside, 'was');
  for (const end of ['', '-wal', '-journal']) if (present(path.join(dataDir, `${name}${end}`))) fs.copyFileSync(path.join(dataDir, `${name}${end}`), `${was}${end}`);
  return was;
}

type Access = Pick<FilesRestored, 'accessKept' | 'wentBack' | 'warnings'>;

/** The areas' own updates that hold a note of a change between grown-up and child, which keepAccess brings over. */
const NOTE_MIGRATIONS = [...ownSayMigrations, ...safeguardingMigrations, ...discoverKeptMigrations, ...wishlistOwnSayMigrations, ...medicineMigrations];

/**
 * Who and what may get in, in a copy whose sessions are already ended. `update`: a copy that may be brought up to date
 * with the places where areas keep their notes.
 */
function chooseAccess(db: Database.Database, dataDir: string, staging: string, goingBack: boolean, update: boolean): Access {
  let current: string | null = null;
  const unchecked = (why: string) => {
    const warnings = [`${why} ${UNCHECKED} ${endOldLinks(db)}`];
    // Someone here now who is also in the backup keeps what they have switched off.
    if (current) {
      try {
        keepSwitchedOff(db, current);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw err;
        /* the data being replaced can't be read */
      }
    }
    return { accessKept: false, warnings };
  };
  // Read from a copy, so that the data folder is left exactly as it is.
  const aside = fs.mkdtempSync(path.join(staging, STAGING));
  try {
    if (goingBack) {
      try {
        const was = copyCurrent(dataDir, aside);
        if (was) {
          keepSinceSetAside(db, was);
          return { accessKept: false, wentBack: true, warnings: [] };
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new RestoreRefused(NO_ROOM);
        // The data being replaced can't be read: there is nothing to take from it.
      }
      return { accessKept: false, wentBack: true, warnings: [endOldLinks(db)] };
    }
    const was = copyCurrent(dataDir, aside);
    if (!was) return unchecked('There was no household here to compare with.');
    let admins: { id: string }[];
    const replaced = new Database(was, { fileMustExist: true });
    try {
      admins = replaced.prepare("SELECT id FROM members WHERE role = 'admin'").all() as { id: string }[];
    } finally {
      replaced.close();
    }
    current = was;
    if (!admins.length) return unchecked('There was no household here to compare with.');
    const inBackup = db.prepare('SELECT 1 FROM members WHERE id = ?');
    if (!admins.some((a) => inBackup.get(a.id))) return unchecked('None of the admins here now are in this backup.');
    if (update) runMigrations(db, NOTE_MIGRATIONS);
    const { returned, wider } = keepAccess(db, was, ACCESS_TABLES);
    const one = returned.length === 1;
    return {
      accessKept: true,
      warnings: [
        ...(returned.length
          ? [`${returned.join(', ')} ${one ? 'is' : 'are'} in this backup but not in the household just before it, so ${one ? 'is not an admin' : 'are not admins'} and can't sign in until you send a PIN reset link from Settings → Family. You can also remove them again.`]
          : []),
        ...(wider.length ? [widerScreens(wider)] : []),
      ],
    };
  } catch (err) {
    if (err instanceof RestoreRefused) throw err;
    if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new RestoreRefused(NO_ROOM);
    return unchecked("The data being replaced couldn't be read.");
  } finally {
    fs.rmSync(aside, { recursive: true, force: true });
  }
}

/**
 * Before the checked copy goes live: sign everyone out in it and, when the data being replaced can be read, keep who
 * and what may get in as it is there, as a restore from Settings does (keepAccess, core/restore.ts). That needs one
 * of the admins here now to be in the backup: otherwise (a new install, say) nobody might be able to get in at all.
 * Going back to data an earlier restore put aside keeps that data's own.
 */
function keepAccessAsNow(dataDir: string, staging: string, goingBack: boolean): Access {
  const file = path.join(staging, [DB_FILE_NAME, LEGACY_DB_FILE_NAME].find((n) => fs.existsSync(path.join(staging, n)))!);
  const carried = path.join(staging, CARRIED);
  // One that came with a copy of a data folder was for that folder.
  fs.rmSync(carried, { force: true });
  const signOutAndChoose = (name: string, update: boolean): Access => {
    const db = new Database(name, { fileMustExist: true });
    try {
      // An older backup gets today's sign-in tables first, which record who was signed in where, and only then are the
      // sessions ended.
      if (update) runMigrations(db, authMigrations);
      db.exec('DELETE FROM sessions');
      const access = chooseAccess(db, dataDir, staging, goingBack, update);
      if (update && db.prepare("SELECT 1 FROM members WHERE role = 'admin'").get() && !approvingDevices(db).length) {
        access.warnings.push(
          'No family admin has a trusted phone or computer in this data, so nobody may be able to approve one. If so, once Homewick is running, run on the server: ' +
            'node --import tsx src/cli.ts reset-pin "<admin name>" (with Docker: docker compose exec homewick node --import tsx src/cli.ts reset-pin "<admin name>") ' +
            'and open the link within 30 minutes. See "Recovery" in docs/SECURITY.md.',
        );
      }
      return access;
    } finally {
      db.close();
    }
  };

  const before = new Database(file, { fileMustExist: true });
  let older: boolean;
  try {
    const applied = new Set((before.prepare('SELECT id FROM _migrations').all() as { id: string }[]).map((r) => r.id));
    older = [...authMigrations, ...NOTE_MIGRATIONS].some((m) => !applied.has(m.id));
  } finally {
    before.close();
  }
  // Up to date already: the database itself is all there is to work on.
  if (!older) return signOutAndChoose(file, true);

  // Made by an older release: the database takes what it has a place for, and no update. A copy of it is brought up to
  // date and takes everything.
  fs.copyFileSync(file, carried);
  const own = signOutAndChoose(file, false);
  const access = signOutAndChoose(carried, true);
  // The database the older release would use must hold the same people, PINs and devices as the copy.
  if (access.accessKept && !own.accessKept) {
    throw new RestoreRefused('Who may get in now could not be written into that backup, so nothing was restored.');
  }
  const db = new Database(carried, { fileMustExist: true });
  try {
    db.exec('CREATE TABLE restored_as (sha256 TEXT NOT NULL)');
    db.prepare('INSERT INTO restored_as (sha256) VALUES (?)').run(sha256Of(file));
  } finally {
    db.close();
  }
  return access;
}

const sha256Of = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Beside a database restored by hand from an older release's backup: what that release's database has no place for. */
export const CARRIED = 'restore-carry.db';

/**
 * At start, before the database opens: the copy kept by a restore by hand, when the database is byte for byte as the
 * restore left it. Once anything has run on it (the older release, say), what was kept is out of date and is deleted.
 */
export function carriedByRestore(dataDir: string, log: Pick<FastifyBaseLogger, 'warn'>): string | null {
  const carried = path.join(dataDir, CARRIED);
  if (!present(carried)) return null;
  try {
    const name = [DB_FILE_NAME, LEGACY_DB_FILE_NAME].find((n) => present(path.join(dataDir, n)));
    const db = new Database(carried, { readonly: true, fileMustExist: true });
    let restored: string | undefined;
    try {
      restored = (db.prepare('SELECT sha256 FROM restored_as').get() as { sha256: string } | undefined)?.sha256;
    } finally {
      db.close();
    }
    const file = name && path.join(dataDir, name);
    if (file && !((fs.statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0) && restored === sha256Of(file)) return carried;
  } catch (err) {
    log.warn({ err }, "What a restore by hand kept beside the database can't be read");
  }
  fs.rmSync(carried, { force: true });
  return null;
}

/** Once the restored database is up to date: take in what the restore kept beside it. */
export function takeInCarried(db: Database.Database, carried: string): void {
  // The restore by hand has already left out of the database what no display may read.
  keepAccess(db, carried, ACCESS_TABLES, { panelsChecked: true });
  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.rmSync(carried, { force: true });
}

async function check(staging: string, opts: RestoreFilesOptions): Promise<Checked> {
  for (const dir of FILE_DIRS) {
    if (present(path.join(staging, dir)) && !fs.statSync(path.join(staging, dir)).isDirectory()) throw new RestoreRefused(`${dir} in that backup is a file, not a folder, so it isn't a complete Homewick backup.`);
  }
  // A copy made while a restore was under way: finish undoing that one in the copy. A restore that was only asked
  // for back then is not carried out now.
  try {
    undoInterruptedSwap(staging, quiet);
    undoInterruptedRestore(staging, path.join(staging, DB_FILE_NAME), quiet);
  } catch (err) {
    throw new RestoreRefused(`That backup was made while a restore was under way, and can't be used (${(err as Error).message}).`);
  }
  await fsp.rm(path.join(staging, 'restore', 'pending.json'), { force: true });

  const manifest = fs.existsSync(path.join(staging, 'manifest.json'));
  if (manifest && !opts.ignoreManifest) {
    const verified = await verifyBackup(staging);
    if (!verified.ok) {
      throw new RestoreRefused(
        `That backup doesn't match its manifest: ${verified.problems.slice(0, 3).join('; ')}. Choose another backup. ` +
          'If it is a copy of a data folder with an old manifest.json left in it, add --ignore-manifest.',
      );
    }
  }

  const dbName = [DB_FILE_NAME, LEGACY_DB_FILE_NAME].find((n) => fs.existsSync(path.join(staging, n)));
  if (!dbName) throw new RestoreRefused(`There is no ${DB_FILE_NAME} at the top of that backup, so it isn't a complete Homewick backup.`);
  const warnings: string[] = [];
  let members = 0;
  let photos = 0;
  let protection: Checked['protection'];
  try {
    // Opened for writing, though only read: closing it then folds in any -wal copied along with it.
    const db = new Database(path.join(staging, dbName), { fileMustExist: true });
    try {
      const integrity = db.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') throw new RestoreRefused(`The database in that backup is damaged (${String(integrity).slice(0, 120)}).`);
      // Before anything is written to it.
      if (unknownSchema(db).length) throw new RestoreRefused(NOT_ONLY_DATA);
      const has = (table: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
      const count = (table: string) => (has(table) ? (db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n : 0);
      if (!has('_migrations') || !has('members')) throw new RestoreRefused(`${dbName} in that backup isn't a Homewick database.`);
      const made = readVersionRecord(db)?.version;
      if (!opts.allowDowngrade && (compareVersions(made, appVersion()) ?? 0) > 0) {
        throw new RestoreRefused(`That backup is from a newer Homewick (${made}) than this one (${appVersion()}). Update Homewick first.`);
      }
      members = count('members');
      photos = count('photos');
      protection = protectionOf(db);
      // The tables have the same names as the folders.
      for (const dir of FILE_DIRS) {
        const n = count(dir);
        if (n && !fs.existsSync(path.join(staging, dir))) warnings.push(`The backup's database lists ${n} ${dir}, but there is no ${dir} folder in the backup, so they can't be opened.`);
        else if (n) {
          const gone = missingFiles(db, staging, dir);
          if (gone) warnings.push(`${gone} of the ${n} ${dir} the backup's database lists ${gone === 1 ? 'is' : 'are'} not in the backup or ${gone === 1 ? 'is' : 'are'} empty, so ${gone === 1 ? "it can't" : "they can't"} be opened.`);
        }
      }
    } finally {
      db.close();
    }
  } catch (err) {
    if (err instanceof RestoreRefused) throw err;
    throw new RestoreRefused(`The database in that backup can't be opened (${(err as Error).message}).`);
  }

  if (manifest) {
    for (const f of BACKUP_ONLY) await fsp.rm(path.join(staging, f), { force: true });
    // As the server names it from 0.8.7 on; a backup made before then holds hearth.db.
    if (dbName !== DB_FILE_NAME) await fsp.rename(path.join(staging, dbName), path.join(staging, DB_FILE_NAME));
  }
  return { members, photos, warnings, protection };
}

/** How many of the photos or documents the database lists have no file, or an empty one. */
function missingFiles(db: Database.Database, staging: string, dir: (typeof FILE_DIRS)[number]): number {
  let rel: string[];
  try {
    rel = (db.prepare(dir === 'photos' ? "SELECT album_id || '/' || id || '.original.' || original_ext AS f FROM photos" : "SELECT id || '.file' AS f FROM attachments").all() as { f: string }[]).map((r) => r.f);
  } catch {
    return 0; // a database from before these columns
  }
  return rel.filter((f) => !((fs.statSync(path.join(staging, dir, f), { throwIfNoEntry: false })?.size ?? 0) > 0)).length;
}

/**
 * A backup that was made protected and is not any more is only restored when the person says so: the household being
 * replaced knows which backups it protected.
 */
async function askAboutUnprotected(source: string, staging: string, opts: RestoreFilesOptions): Promise<void> {
  const names = [path.basename(source).replace(/\.(tar\.gz|tgz|tar)$/, '')];
  try {
    names.push(String((JSON.parse(fs.readFileSync(path.join(staging, 'manifest.json'), 'utf8')) as { name?: unknown }).name));
  } catch {
    /* no manifest */
  }
  const made = names.filter((n) => BACKUP_NAME.test(n));
  if (!made.length) return;
  const aside = fs.mkdtempSync(path.join(staging, STAGING));
  let was: boolean;
  try {
    const current = copyCurrent(opts.dataDir, aside);
    if (!current) return;
    const db = new Database(current, { fileMustExist: true });
    try {
      was = made.some((n) => wasProtected(db, n));
    } finally {
      db.close();
    }
  } catch {
    return; // the data being replaced can't be read, so it can't say
  } finally {
    fs.rmSync(aside, { recursive: true, force: true });
  }
  if (was && !(await opts.confirmUnprotected?.())) throw new RestoreRefused(NO_LONGER_PROTECTED);
}

/** Left alone in the data folder: Homewick's backups, wherever BACKUP_DIR puts them, and data an earlier restore kept. */
function staysPut(dataDir: string, name: string): boolean {
  if (name === 'backups' || name.startsWith(BEFORE_RESTORE) || BACKUP_NAME.test(name)) return true;
  try {
    return fs.readdirSync(path.join(dataDir, name)).some((n) => BACKUP_NAME.test(n));
  } catch {
    return false; // a file
  }
}

interface SwapNote {
  /** The folder the replaced data goes to, and the temporary folder, by name: both are in the data folder. */
  kept: string;
  staging: string;
  /** What was in the data folder and leaves it, and what takes its place. */
  leaving: string[];
  arriving: string[];
}

const plainName = (n: unknown): n is string => typeof n === 'string' && n !== '' && n !== '.' && n !== '..' && path.basename(n) === n;

/** After a restore by hand that was cut short: put the data it had begun to move back. Throws, changing nothing, when that can't be done. */
export function undoInterruptedSwap(dataDir: string, log: Pick<FastifyBaseLogger, 'warn'>): void {
  const file = path.join(dataDir, SWAP_NOTE);
  if (!present(file)) return;
  let note: SwapNote | null = null;
  try {
    note = JSON.parse(fs.readFileSync(file, 'utf8')) as SwapNote;
  } catch {
    /* refused below */
  }
  const names = [note?.kept, note?.staging, ...(note?.leaving ?? [null]), ...(note?.arriving ?? [null])];
  if (!note || !names.every(plainName) || !note.kept.startsWith(BEFORE_RESTORE) || !note.staging.startsWith(STAGING)) {
    throw new RestoreStuck(
      `A restore stopped part-way and its record, ${file}, can't be read. Homewick has changed nothing and won't start. ` +
        `The data it was replacing is in ${dataDir} or in the newest ${BEFORE_RESTORE} folder there. See "If a restore stops part-way" in docs/BACKUP.md.`,
    );
  }
  log.warn("A restore didn't finish; putting the previous data back.");
  try {
    undoMoves([...new Set([...note.leaving, ...note.arriving])].map((n) => ({ live: path.join(dataDir, n), saved: path.join(dataDir, note.kept, n), had: note.leaving.includes(n) })));
  } catch (err) {
    throw new RestoreStuck(`A restore stopped part-way, and the data it was replacing couldn't be put back from ${note.kept} (${(err as Error).message}). Homewick won't start, because it would look like a new household. Run the restore command again: see "If a restore stops part-way" in docs/BACKUP.md.`);
  }
  settle(dataDir);
  fs.rmSync(file, { force: true });
  try {
    fs.rmSync(path.join(dataDir, note.staging), { recursive: true, force: true });
    fs.rmdirSync(path.join(dataDir, note.kept)); // empty now
  } catch {
    /* the data is back; what is left is only untidy */
  }
}

/** Renames only. Undoes itself if a rename fails, and leaves a note to be undone by if the power goes. */
function swap(dataDir: string, staging: string): string | null {
  const names = fs.readdirSync(dataDir).filter((n) => n !== path.basename(staging) && n !== SWAP_NOTE);
  const staying = new Set(names.filter((n) => staysPut(dataDir, n)));
  const leaving = names.filter((n) => !staying.has(n));
  const arriving = fs.readdirSync(staging).filter((n) => !staying.has(n));
  const base = path.join(dataDir, `${BEFORE_RESTORE}${new Date().toISOString().slice(0, 19).replace('T', '-').replaceAll(':', '')}`);
  let kept = base;
  for (let i = 2; fs.existsSync(kept); i++) kept = `${base}-${i}`;
  const note = path.join(dataDir, SWAP_NOTE);
  const done: [from: string, to: string][] = [];
  const move = (from: string, to: string) => {
    fs.renameSync(from, to);
    done.push([from, to]);
  };
  // The copy is on the disk before anything moves. The note must be readable by Homewick's own user, not only by root.
  settle(dataDir);
  try {
    writeNote(note, { kept: path.basename(kept), staging: path.basename(staging), leaving, arriving } satisfies SwapNote, 0o644);
    if (leaving.length) {
      fs.mkdirSync(kept, { mode: 0o700 });
      ownAs(dataDir, kept);
    }
    for (const n of leaving) move(path.join(dataDir, n), path.join(kept, n));
    for (const n of arriving) move(path.join(staging, n), path.join(dataDir, n));
  } catch (err) {
    for (const [from, to] of done.reverse()) fs.renameSync(to, from);
    if (present(kept)) fs.rmdirSync(kept);
    fs.rmSync(note, { force: true });
    throw new RestoreRefused(`The data folder couldn't be changed (${(err as Error).message}).${isMountError(err) ? ` Part of it is a disk or folder of its own. ${OWN_DISK_STEPS}` : ''}`);
  }
  settle(dataDir);
  fs.rmSync(note, { force: true });
  return leaving.length ? kept : null;
}

/**
 * Run as root (as the documented commands are): give `p` to whoever owns the data folder, so that Homewick itself can
 * undo a restore that is cut short before the files have been given to it.
 */
function ownAs(dataDir: string, p: string): void {
  if (process.getuid?.() !== 0) return;
  const { uid, gid } = fs.statSync(dataDir);
  if (uid === 0) return;
  fs.lchownSync(p, uid, gid);
  if (fs.lstatSync(p).isDirectory()) for (const n of fs.readdirSync(p)) ownAs(dataDir, path.join(p, n));
}

/** Temporary folders left by a restore that was cut short: copies of a backup, taking up room. */
function clearStaleStaging(dataDir: string, source: string): void {
  for (const n of fs.readdirSync(dataDir)) {
    const full = path.join(dataDir, n);
    if (!n.startsWith(STAGING) || n === SWAP_NOTE || !(Date.now() - fs.lstatSync(full).mtimeMs > 3_600_000) || source.startsWith(fs.realpathSync(full))) continue;
    fs.rmSync(full, { recursive: true, force: true });
  }
}

/** Restore `source` into `dataDir`. Throws RestoreRefused, having changed nothing, if it can't be done safely. */
export async function restoreFiles(opts: RestoreFilesOptions): Promise<FilesRestored> {
  const { dataDir } = opts;
  if (!fs.existsSync(dataDir)) throw new RestoreRefused(`There is no data folder at ${dataDir}. Is DATA_DIR right? On a new install, start Homewick once first.`);
  let source: string;
  let st: fs.Stats;
  try {
    source = fs.realpathSync(opts.source);
    st = fs.statSync(source);
  } catch {
    throw new RestoreRefused(`There is no backup at ${opts.source}.`);
  }
  if (!st.isDirectory() && st.size === 0) throw new RestoreRefused(`${opts.source} is empty.`);
  if (st.isDirectory() && `${fs.realpathSync(dataDir)}${path.sep}`.startsWith(`${source}${path.sep}`)) throw new RestoreRefused(`${opts.source} is the data folder itself, or holds it. Name a backup.`);

  // An earlier restore that was cut short is undone first, so that what this one keeps is the household's own data.
  // If that can't be done, this restore may be the way out: everything there is is kept, whatever state it is in.
  const warnings: string[] = [];
  try {
    undoInterruptedSwap(dataDir, quiet);
    if (present(restoreRoot(dataDir))) undoInterruptedRestore(dataDir, path.join(dataDir, DB_FILE_NAME), quiet);
  } catch (err) {
    warnings.push(`An earlier restore had stopped part-way and couldn't be undone (${(err as Error).message}).`);
  }
  clearStaleStaging(dataDir, source);
  let staging: string;
  try {
    staging = fs.mkdtempSync(path.join(dataDir, STAGING));
  } catch (err) {
    throw new RestoreRefused((err as NodeJS.ErrnoException).code === 'ENOSPC' ? NO_ROOM : `The data folder can't be written to (${(err as Error).message}).`);
  }
  try {
    // A folder can be asked about before it is copied: a wrong passphrase is then known at once.
    let key = st.isDirectory() ? await keyFor(source, opts) : null;
    await unpack(source, st.isDirectory(), staging);
    const link = await findLink(staging);
    if (link) throw new RestoreRefused(`${LINK}: ${link}`);
    if (!st.isDirectory()) key = await keyFor(staging, opts);
    const damaged = key ? await decryptAll(staging, key, Boolean(opts.ignoreManifest)) : [];
    if (!key) await askAboutUnprotected(source, staging, opts);
    const { protection, ...found } = await check(staging, opts);
    const changed = protectionWarning(protectionIn(dataDir, staging), protection);
    const access = keepAccessAsNow(dataDir, staging, st.isDirectory() && wasPutAside(source));
    ownAs(dataDir, staging);
    const kept = swap(dataDir, staging);
    return { ...found, kept, accessKept: access.accessKept, wentBack: access.wentBack, warnings: [...warnings, ...damaged, ...found.warnings, ...(changed ? [changed] : []), ...access.warnings] };
  } finally {
    await fsp.rm(staging, { recursive: true, force: true });
  }
}
