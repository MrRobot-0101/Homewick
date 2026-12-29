/**
 * Built-in backups, their verification, retention and restoration tests.
 *
 * A backup is a folder `BACKUP_DIR/homewick-backup-YYYY-MM-DD-HHMMSS/` holding:
 *   homewick.db      a consistent copy made with SQLite's online backup API (no -wal/-shm needed)
 *   photos/          every photo file (originals and renditions)
 *   attachments/     every attached document
 *   manifest.json    app version, applied migrations, row count per table, size + SHA-256 of every file
 *   verified.json    written only after the copy was re-opened and checked against the manifest
 *   README.txt       how to restore it (docs/BACKUP.md has the full steps)
 *
 * Why a folder and not an archive: restoring is a plain copy (the same layout as the data folder), and a
 * photo that has not changed since the previous backup is hard-linked to that backup's copy rather than
 * copied again, so seven nightly copies of a large photo library cost little more than one.
 *
 * A backup only counts as successful once it is VERIFIED: the copy is opened, `PRAGMA integrity_check`
 * must say ok, every table's row count must match the manifest and every file's checksum must match.
 * A failed backup's folder is removed so it can never be mistaken for a good one.
 *
 * Backups made before the rename are `hearth-backup-…` folders holding `hearth.db` (manifest format `hearth-backup`).
 * They are listed, verified, kept, restored and tested exactly like new ones; only new backups get the new names.
 *
 * Restoration test: copy the latest verified backup's database into a temporary folder, start a whole
 * Homewick on it (which runs every migration), check its integrity and contents, then throw it away.
 * Weekly after the nightly backup, and on demand.
 *
 * Before an update: when a newer version starts on this household's data, core/upgrade.ts makes a
 * `pre-upgrade` backup with `makeVerifiedBackup` before any migration runs. Retention keeps the newest
 * PRE_UPGRADE_KEEP of those apart from the nightly and weekly copies, so going back stays possible.
 *
 * Configuration: BACKUP_DIR (default `${DATA_DIR}/backups`), BACKUP_ENABLED (default 1), BACKUP_TIME
 * (default 02:30 household time), BACKUP_KEEP_NIGHTLY (7), BACKUP_KEEP_WEEKLY (4). The admin can change
 * all but the folder in Settings → Backups; those choices are kept in `backup_settings`.
 *
 * Homewick Cloud (HOMEWICK_CLOUD=1) runs them differently, and only there:
 *   - a backup every day after BACKUP_TIME (the host staggers it), kept for CLOUD_KEEP_DAYS days; the admin
 *     cannot switch them off or change how long they are kept;
 *   - HOMEWICK_BACKUP_QUOTA_BYTES is the household's backup allowance, apart from its data allowance: the
 *     oldest backups are removed to make room, but never the newest verified one, nor the newest verified one of
 *     today or of either of the two days before (household dates). A backup that would not fit without removing one
 *     of those is not made, and nothing is removed; so is one for a household whose data alone is larger than the
 *     allowance. Admins are told when backups start going before the keeping rule would have removed them, and when
 *     those kept take more than the allowance. The backup made before an update is made whatever the allowance;
 *   - at most CLOUD_MANUAL_PER_DAY backups by hand in any 24 hours;
 *   - an admin can restore one of these local backups, confirmed with their PIN (core/restore.ts). A self-hosted
 *     household can too, once its owner has set HOMEWICK_RESTORE_IN_APP=1; otherwise the page shows the commands.
 * Copies kept off-site are the host's business, on its own schedule: nothing here uploads or downloads.
 *
 * Self-hosted, an admin can protect backups with a passphrase (core/backup-protection.ts has the format and the
 * keys). Such a folder holds `protected.json` instead of a readable manifest, and every other file as `<name>.enc`.
 * Everything above still holds: the server keeps the key, so nobody has to be there. No readable copy of the
 * database is ever written to the backup folder: it is made, and checked, in a working folder beside the data.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import Database from 'better-sqlite3';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { backupPassphraseProblem, type BackupKind, type BackupOverview, type BackupProtectionSet, type BackupRestore, type BackupRun, type BackupSettings, type HomeRestore, type ManagedBackups, type RestoreTest } from '@homewick/shared';
import type { Config } from './config.js';
import type { Migration } from './types.js';
import { handleSubject } from './notification-subjects.js';
import { addDays, badRequest, httpError, localDate, localTime, newId, nowIso, parse } from './util.js';
import { BACKUP_NAME, checkRestorable, clearOldRollbacks, openProtected, pendingRestore, readHistory, RESTART_EXIT_CODE, RESTORES_PER_DAY, restoresInLastDay, ROLLBACK_KEEP_DAYS, stageRestore } from './restore.js';
import { DB_FILE_NAME, LEGACY_DB_FILE_NAME } from './datafile.js';
import {
  NO_LONGER_PROTECTED,
  noteProtected,
  wasProtected,
  DamagedFile,
  decryptText,
  decryptTo,
  digestEncrypted,
  ENC,
  encryptFile,
  newProtection,
  PROTECTED_FILE,
  readBackupText,
  SMALL_NOTE_BYTES,
  readProtectedHeader,
  readProtection,
  saveProtection,
  type BackupKey,
  type ProtectedHeader,
  type Protection,
  isTimestamp,
} from './backup-protection.js';

export const backupMigrations: Migration[] = [
  {
    id: 'backup-001-init',
    sql: `
      CREATE TABLE backup_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE backup_runs (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        state TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        name TEXT,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        file_count INTEGER NOT NULL DEFAULT 0,
        message TEXT
      );
      CREATE TABLE backup_restore_tests (
        id TEXT PRIMARY KEY,
        backup_name TEXT NOT NULL,
        state TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        message TEXT
      );
    `,
  },
];

/** Folders of the data directory that hold the household's files. */
export const FILE_DIRS = ['photos', 'attachments'] as const;
export const BACKUP_PREFIX = 'homewick-backup-';
/** Backups made before the rename. */
export const LEGACY_BACKUP_PREFIX = 'hearth-backup-';
const BACKUP_PREFIXES = [BACKUP_PREFIX, LEGACY_BACKUP_PREFIX];
const MANIFEST = 'manifest.json';
const VERIFIED = 'verified.json';
const DB_FILE = DB_FILE_NAME;
/** A manifest names every photo and document, at about 150 bytes each: this is room for some 400,000. */
export const MANIFEST_BYTES = 64 * 1024 * 1024;
const BACKUP_FORMATS = ['homewick-backup', 'hearth-backup'];

/** A backup's database file, as its manifest names it: homewick.db, or hearth.db in a backup made before the rename. */
export function backupDbFile(manifest: Pick<Manifest, 'database'>): string {
  const name = manifest.database?.path;
  if (name !== DB_FILE_NAME && name !== LEGACY_DB_FILE_NAME) throw new Error('the manifest names an unexpected database file');
  return name;
}

export const isBackupManifest = (m: { format?: unknown } | null | undefined): boolean => BACKUP_FORMATS.includes(String(m?.format));

const wholeNumber = (n: unknown): boolean => Number.isSafeInteger(n) && (n as number) >= 0;
const isListed = (f: ManifestFile | null | undefined): boolean => typeof f?.path === 'string' && typeof f.sha256 === 'string' && wholeNumber(f.bytes);
/** Everything the rest of this file relies on is there. A manifest that was damaged or edited may still be valid JSON. */
const isWholeManifest = (m: Manifest | null): boolean =>
  isBackupManifest(m) &&
  isTimestamp(m!.createdAt) &&
  (m!.label === undefined || typeof m!.label === 'string') &&
  typeof m!.appVersion === 'string' &&
  Array.isArray(m!.migrations) &&
  isListed(m!.database) &&
  Array.isArray(m!.files) &&
  m!.files.every(isListed) &&
  Object.values(m!.tables ?? { missing: null }).every(wholeNumber) &&
  wholeNumber(m!.totals?.files) &&
  wholeNumber(m!.totals?.bytes);
/** Backups made before an update that retention always keeps, newest first. */
export const PRE_UPGRADE_KEEP = 2;
/** Homewick Cloud: days of daily backups kept, and backups by hand allowed in any 24 hours. */
export const CLOUD_KEEP_DAYS = 7;
export const CLOUD_MANUAL_PER_DAY = 3;
/** Homewick Cloud: making room never removes the newest verified backup of today or of the days before, this many in all. */
export const CLOUD_PROTECTED_DAYS = 3;
const NO_ROOM =
  'No backup was made. Backups from the last three days are kept, and the backup allowance has no room for another. Deleting photos you don’t need, then deleting them for good in Recently deleted, helps within a few days. Or contact Homewick Cloud support.';
/** Free space to leave on the backup disk, on top of what the backup needs. */
export const SPACE_MARGIN = 256 * 1024 * 1024;

export interface ManifestFile {
  path: string;
  bytes: number;
  sha256: string;
}

export interface Manifest {
  /** 'hearth-backup' in backups made before the rename. */
  format: 'homewick-backup' | 'hearth-backup';
  formatVersion: 1;
  name: string;
  kind: BackupKind;
  /** What it is for, when it is not an ordinary backup: "Before updating to 0.5". */
  label?: string;
  createdAt: string;
  appVersion: string;
  migrations: string[];
  database: ManifestFile;
  tables: Record<string, number>;
  files: ManifestFile[];
  totals: { files: number; bytes: number; copiedBytes: number };
}

const here = path.dirname(fileURLToPath(import.meta.url));

/** Where backups are written: BACKUP_DIR, or `backups` inside the data folder. */
export function backupDirFor(dataDir: string, explicit?: string): string {
  return path.resolve(explicit ?? (process.env.BACKUP_DIR?.trim() || path.join(dataDir, 'backups')));
}

/** A backup folder's date and time part, in household time: 2026-12-07-023112. */
export function backupStamp(tz: string, now: Date = new Date()): string {
  return `${localDate(tz, now)}-${localTime(tz, now).replace(':', '')}${String(now.getUTCSeconds()).padStart(2, '0')}`;
}

export function appVersion(): string {
  for (const p of [path.resolve(here, '../../../package.json'), path.resolve(here, '../../package.json')]) {
    try {
      const v = (JSON.parse(fs.readFileSync(p, 'utf8')) as { version?: string }).version;
      if (v) return v;
    } catch {
      /* try the next */
    }
  }
  return 'unknown';
}

/* ───────────────────────────── Files and checksums ───────────────────────────── */

/** Every file's place on disk, from its path in the manifest. */
const inside = (dir: string, rel: string) => path.join(dir, ...rel.split('/'));

export async function sha256File(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const s = fs.createReadStream(file);
    s.on('data', (chunk) => hash.update(chunk));
    s.on('error', reject);
    s.on('end', () => resolve());
  });
  return hash.digest('hex');
}

/** Every regular file under `root` (relative paths with forward slashes). Symlinks are not followed. */
export async function listFiles(root: string, prefix = ''): Promise<{ rel: string; abs: string; bytes: number }[]> {
  const out: { rel: string; abs: string; bytes: number }[] = [];
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const abs = path.join(root, e.name);
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(abs, rel)));
    else if (e.isFile()) out.push({ rel, abs, bytes: (await fsp.stat(abs)).size });
  }
  return out;
}

function tableCounts(db: Database.Database): Record<string, number> {
  const out: Record<string, number> = {};
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[];
  for (const { name } of tables) {
    out[name] = (db.prepare(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`).get() as { n: number }).n;
  }
  return out;
}

export function freeBytes(dir: string): number | null {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

function sameDisk(a: string, b: string): boolean | null {
  try {
    return fs.statSync(a).dev === fs.statSync(b).dev;
  } catch {
    return null;
  }
}

const README = `Homewick backup
=============

This folder is a complete, verified copy of a Homewick household, made by Homewick itself.

  homewick.db     the database (everything except the photo and document files)
  photos/         the photos
  attachments/    the attached documents (only if anyone has attached a file)
  manifest.json   the Homewick version, the database migrations, and a checksum of every file
  verified.json   when Homewick checked this copy against the manifest

To restore: stop Homewick, give this folder to its restore command, and start Homewick again. The command
checks this copy before it changes anything and keeps the data it replaces. The exact commands are in
docs/BACKUP.md, "Restoring a built-in backup".

It holds your family's information and the keys entered in Settings. Keep it as safe as Homewick itself.
`;

const PROTECTED_README = `Homewick backup, protected with a passphrase
============================================

This folder is a complete, verified copy of a Homewick household, made by Homewick itself. It is encrypted:
nobody can read it without its passphrase or its recovery key. Homewick cannot recover either of them.

  protected.json      when it was made, its size, and what is needed to open it with the passphrase
  homewick.db.enc     the database, encrypted
  photos/             the photos, encrypted one by one
  attachments/        the attached documents, encrypted one by one (only if anyone has attached a file)
  manifest.json.enc   the Homewick version, the database migrations, and a checksum of every file, encrypted
  verified.json       when Homewick checked this copy against the manifest

To restore: stop Homewick, give this folder to its restore command, type the passphrase or the recovery key when
it asks, and start Homewick again. The command checks this copy before it changes anything and keeps the data it
replaces. The exact commands are in docs/BACKUP.md, "Restoring a built-in backup".
`;

/* ───────────────────────────── The working folder ───────────────────────────── */

const WORK_PREFIX = '.backup-work-';

/**
 * Run `fn` with a private folder inside `parent` for a readable copy of a protected backup's database, and remove
 * it afterwards. One left behind by a server that was cut off goes too: only one backup job runs at a time.
 */
async function withWorkFolder<T>(parent: string, fn: (work: string) => Promise<T>): Promise<T> {
  clearWorkFolders(parent);
  const work = await fsp.mkdtemp(path.join(parent, WORK_PREFIX)); // 0700
  try {
    return await fn(work);
  } finally {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

function clearWorkFolders(parent: string): void {
  try {
    for (const name of fs.readdirSync(parent)) if (name.startsWith(WORK_PREFIX)) fs.rmSync(path.join(parent, name), { recursive: true, force: true });
  } catch {
    /* no folder yet, or not ours to remove */
  }
}

/* ───────────────────────────── Making a backup ───────────────────────────── */

export interface BackupOptions {
  db: Database.Database;
  dataDir: string;
  backupDir: string;
  kind: BackupKind;
  /** Household-local date and time for the folder name. */
  localStamp: string;
  /** Copy every file, even ones unchanged since the previous backup. */
  noLinks?: boolean;
  /** Written into the manifest and shown in the backups list: "Before updating to 0.5". */
  label?: string;
  /** Encrypt it (core/backup-protection.ts). Null or left out: an ordinary backup. */
  protection?: Protection | null;
}

/** The manifest of the newest verified backup kept the same way (same key, or not protected), to hard-link unchanged files from. */
async function previousManifest(backupDir: string, protection: Protection | null): Promise<{ dir: string; files: Map<string, ManifestFile> } | null> {
  const list = await scanBackups(backupDir);
  const prev = list.find((b) => b.verifiedAt && b.keyId === (protection?.id ?? null));
  if (!prev) return null;
  const dir = path.join(backupDir, prev.name);
  try {
    const { files } = protection ? await readManifest(dir, protection) : prev.manifest;
    return { dir, files: new Map(files.map((f) => [f.path, f])) };
  } catch {
    return null; // damaged since: copy everything
  }
}

/** A backup's manifest. A protected backup needs its key. Throws when it can't be read. */
async function readManifest(dir: string, key: BackupKey | null): Promise<Manifest> {
  const file = path.join(dir, MANIFEST);
  const manifest = JSON.parse(key ? await decryptText(key, `${file}${ENC}`, MANIFEST) : await readBackupText(file, MANIFEST_BYTES)) as Manifest;
  if (!isWholeManifest(manifest)) throw new Error('not a Homewick backup');
  return manifest;
}

/**
 * Places held for Plan my day are copies of public listings, fetched again after a restore: left out of the copy, which
 * is smaller for it and never keeps a listing longer than its source allows. The household's own place source is set
 * to fetch again at once. The space is given back (VACUUM).
 */
function emptyPlaceCache(db: Database.Database): void {
  try {
    const gone = db.prepare('DELETE FROM planner_places').run().changes;
    db.prepare('DELETE FROM planner_regional').run();
    if (!gone) return;
    db.prepare("UPDATE discover_sources SET last_attempt_at = NULL, last_success_at = NULL, next_run_at = NULL WHERE id = 'osm-places'").run();
    db.exec('VACUUM');
  } catch {
    /* a database from before the planner */
  }
}

/** Write a backup into a hidden working folder, then move it into place. Returns its manifest. Throws with a plain message. */
export async function createBackup(opts: BackupOptions): Promise<Manifest> {
  // A protected backup's database is copied and checked beside the data, and only its encrypted copy is written to
  // the backup folder: a deleted file can often be read back from a lost disk.
  return opts.protection ? withWorkFolder(opts.dataDir, (scratch) => writeBackup(opts, scratch)) : writeBackup(opts, null);
}

async function writeBackup(opts: BackupOptions, scratch: string | null): Promise<Manifest> {
  const { db, dataDir, backupDir, kind } = opts;
  const protection = opts.protection ?? null;
  await fsp.mkdir(backupDir, { recursive: true });
  let name = `${BACKUP_PREFIX}${opts.localStamp}`;
  for (let i = 2; fs.existsSync(path.join(backupDir, name)); i++) name = `${BACKUP_PREFIX}${opts.localStamp}-${i}`;
  const work = path.join(backupDir, `.partial-${name}`);
  await fsp.rm(work, { recursive: true, force: true });
  await fsp.mkdir(work, { recursive: true });

  try {
    // 1. What will be copied, and is there room?
    const prev = opts.noLinks ? null : await previousManifest(backupDir, protection);
    const listSources = async () => (await Promise.all(FILE_DIRS.map((dir) => listFiles(path.join(dataDir, dir), dir)))).flat();
    let sources = await listSources();
    let dbBytes = 0;
    try {
      dbBytes = fs.statSync(path.join(dataDir, DB_FILE)).size;
      dbBytes += fs.existsSync(path.join(dataDir, `${DB_FILE}-wal`)) ? fs.statSync(path.join(dataDir, `${DB_FILE}-wal`)).size : 0;
    } catch {
      /* in-memory database (tests) */
    }
    const newBytes = sources.filter((f) => prev?.files.get(f.rel)?.bytes !== f.bytes).reduce((n, f) => n + f.bytes, 0);
    const free = freeBytes(backupDir);
    if (free !== null && dbBytes + newBytes + SPACE_MARGIN > free) {
      throw new Error(
        `Not enough free space in the backup folder: it needs about ${formatBytes(dbBytes + newBytes)} and only ${formatBytes(Math.max(0, free - SPACE_MARGIN))} can be used.`,
      );
    }

    const dataFree = scratch ? freeBytes(dataDir) : null;
    if (dataFree !== null && dbBytes + SPACE_MARGIN > dataFree) {
      throw new Error(`Not enough free space in the data folder: a protected backup first copies the database there, which needs about ${formatBytes(dbBytes)}.`);
    }

    // 2. The database, through SQLite's backup API (safe while Homewick keeps writing).
    const dbCopy = path.join(scratch ?? work, DB_FILE);
    await db.backup(dbCopy);
    // Listed again, now the database is copied: a photo or document is on disk before its row is written, so every one
    // the copy knows of is in this list, including any added while the copy was being made.
    sources = await listSources();
    // The copy inherits write-ahead mode, which would make every reader create -wal/-shm files beside it.
    // A plain rollback-journal file is self-contained; Homewick switches it back to WAL when it opens it.
    const plain = new Database(dbCopy);
    try {
      plain.pragma('journal_mode = DELETE');
      // The copy was taken while this very backup was logged as "running". Left in, a household restored from
      // it would start by reporting "Homewick stopped before this backup finished". The log entry belongs to the
      // live household, not to the copy.
      try {
        plain.prepare(`DELETE FROM backup_runs WHERE state = 'running'`).run();
      } catch {
        /* no backup log in this database */
      }
      // Where people are now is not part of the household's records: backups are kept for weeks, and switching sharing
      // off removes the position. Overwritten, not only unlinked.
      try {
        plain.pragma('secure_delete = ON');
        plain.prepare('DELETE FROM location_last').run();
      } catch {
        /* a database from before locations */
      }
      emptyPlaceCache(plain);
    } finally {
      plain.close();
    }
    const copy = new Database(dbCopy, { readonly: true });
    let tables: Record<string, number>;
    let migrations: string[];
    try {
      tables = tableCounts(copy);
      migrations = (copy.prepare('SELECT id FROM _migrations ORDER BY applied_at, id').all() as { id: string }[]).map((r) => r.id);
    } finally {
      copy.close();
    }
    const database: ManifestFile = { path: DB_FILE, bytes: fs.statSync(dbCopy).size, sha256: await sha256File(dbCopy) };
    if (protection) {
      await encryptFile(protection, dbCopy, path.join(work, `${DB_FILE}${ENC}`), DB_FILE);
      await fsp.rm(dbCopy);
    }

    // 3. Photos and attachments: hard-link from the previous backup when unchanged, otherwise copy.
    const files: ManifestFile[] = [];
    let copiedBytes = 0;
    const suffix = protection ? ENC : '';
    for (const f of sources) {
      const dest = `${inside(work, f.rel)}${suffix}`;
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      let sha: string;
      try {
        sha = await sha256File(f.abs);
      } catch {
        continue; // deleted while we were working: it was not part of the household any more
      }
      const before = prev?.files.get(f.rel);
      let linked = false;
      if (prev && before && before.sha256 === sha && before.bytes === f.bytes) {
        try {
          await fsp.link(`${inside(prev.dir, f.rel)}${suffix}`, dest);
          linked = true;
        } catch {
          /* different disk or the old copy is gone: copy instead */
        }
      }
      if (!linked) {
        if (protection) await encryptFile(protection, f.abs, dest, f.rel);
        else await fsp.copyFile(f.abs, dest);
        copiedBytes += f.bytes;
      }
      files.push({ path: f.rel, bytes: f.bytes, sha256: sha });
    }

    const manifest: Manifest = {
      format: 'homewick-backup',
      formatVersion: 1,
      name,
      kind,
      ...(opts.label ? { label: opts.label } : {}),
      createdAt: nowIso(),
      appVersion: appVersion(),
      migrations,
      database,
      tables,
      files,
      totals: { files: files.length, bytes: database.bytes + files.reduce((n, f) => n + f.bytes, 0), copiedBytes: copiedBytes + database.bytes },
    };
    const text = `${JSON.stringify(manifest, null, 1)}\n`;
    if (protection) {
      const sealed = path.join(work, `${MANIFEST}${ENC}`);
      await fsp.writeFile(path.join(scratch!, MANIFEST), text);
      await encryptFile(protection, path.join(scratch!, MANIFEST), sealed, MANIFEST);
      const header: ProtectedHeader = {
        format: 'homewick-protected-backup',
        formatVersion: 1,
        name,
        kind,
        ...(opts.label ? { label: opts.label } : {}),
        createdAt: manifest.createdAt,
        appVersion: manifest.appVersion,
        totals: manifest.totals,
        keyId: protection.id,
        slots: protection.slots,
        manifestSha256: await sha256File(sealed),
      };
      await fsp.writeFile(path.join(work, PROTECTED_FILE), `${JSON.stringify(header, null, 1)}\n`);
    } else await fsp.writeFile(path.join(work, MANIFEST), text);
    await fsp.writeFile(path.join(work, 'README.txt'), protection ? PROTECTED_README : README);
    await fsp.rename(work, path.join(backupDir, name));
    return manifest;
  } catch (err) {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

/* ───────────────────────────── Verifying ───────────────────────────── */

export interface VerifyResult {
  ok: boolean;
  problems: string[];
  checked: { tables: number; rows: number; files: number; bytes: number };
}

const CHECK_WORKER = `
  const { parentPort, workerData } = require('node:worker_threads');
  const Database = require(workerData.sqlite);
  const db = new Database(workerData.file, { readonly: true, fileMustExist: true });
  const found = db.pragma('integrity_check', { simple: true });
  db.close();
  parentPort.postMessage(String(found));
`;

/**
 * SQLite's full check of a database file: "ok", or the first thing wrong with it. Unlike `quick_check` it also
 * compares every index with its table, which takes seconds for a large household, so it runs on a thread of its
 * own while the server carries on. Throws when the file cannot be opened as a database.
 */
async function integrityCheck(file: string): Promise<string> {
  try {
    return await new Promise<string>((resolve, reject) => {
      const workerData = { file, sqlite: createRequire(import.meta.url).resolve('better-sqlite3') };
      const worker = new Worker(CHECK_WORKER, { eval: true, execArgv: [], workerData });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('the check stopped before it finished')));
    });
  } catch {
    // No thread to be had must not make a good backup look bad: check it here instead (an unreadable file fails again).
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      return String(db.pragma('integrity_check', { simple: true }));
    } finally {
      db.close();
    }
  }
}

/** The key that opens a protected backup, and where a readable copy of its database may be put while it is checked. */
export interface OpenWith {
  key: BackupKey;
  workIn: string;
}

/** Re-open a backup and check it against its manifest. A protected backup needs `open`. Never throws. */
export async function verifyBackup(dir: string, open: OpenWith | null = null): Promise<VerifyResult> {
  const cannot = (why: string): VerifyResult => ({ ok: false, problems: [why], checked: { tables: 0, rows: 0, files: 0, bytes: 0 } });
  let header: ProtectedHeader | null;
  try {
    header = await readProtectedHeader(dir);
  } catch (err) {
    return cannot((err as Error).message);
  }
  if (!header) return verifyOpened(dir, null, null);
  if (open?.key.id !== header.keyId) return cannot('it is protected, and needs its passphrase or recovery key');
  try {
    return await withWorkFolder(open.workIn, (work) => verifyOpened(dir, open.key, work));
  } catch (err) {
    return cannot(`it couldn't be checked (${(err as Error).message.slice(0, 120)})`);
  }
}

async function verifyOpened(dir: string, key: BackupKey | null, work: string | null): Promise<VerifyResult> {
  const problems: string[] = [];
  const checked = { tables: 0, rows: 0, files: 0, bytes: 0 };
  let manifest: Manifest;
  try {
    manifest = await readManifest(dir, key);
  } catch {
    return { ok: false, problems: ['The manifest is missing or unreadable'], checked };
  }

  // Only ordinary files are opened: what is in the folder is looked at first.
  const ordinary = async (file: string) => {
    const st = await fsp.stat(file);
    if (!st.isFile()) throw new Error('not an ordinary file');
    return st;
  };

  // Database: checksum, integrity, row counts.
  try {
    let dbPath = path.join(dir, backupDbFile(manifest));
    await ordinary(key ? `${dbPath}${ENC}` : dbPath);
    let sha: string;
    let size: number;
    if (key) {
      const readable = path.join(work!, DB_FILE);
      ({ sha256: sha, bytes: size } = await decryptTo(key, `${dbPath}${ENC}`, readable, backupDbFile(manifest)));
      dbPath = readable;
    } else {
      sha = await sha256File(dbPath);
      size = fs.statSync(dbPath).size;
    }
    if (sha !== manifest.database.sha256 || size !== manifest.database.bytes) problems.push("The database copy doesn't match its checksum");
    const integrity = await integrityCheck(dbPath);
    if (integrity !== 'ok') problems.push(`The database copy failed its integrity check (${integrity.slice(0, 120)})`);
    const copy = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      const counts = tableCounts(copy);
      for (const [table, n] of Object.entries(manifest.tables)) {
        checked.tables++;
        checked.rows += n;
        if (counts[table] === undefined) problems.push(`Table ${table} is missing from the copy`);
        else if (counts[table] !== n) problems.push(`Table ${table} has ${counts[table]} rows, the manifest says ${n}`);
      }
    } finally {
      copy.close();
    }
  } catch (err) {
    problems.push(`The database copy can't be opened (${(err as Error).message.slice(0, 120)})`);
  }

  // Files: present, right size, right checksum.
  const damaged = (err: unknown) => {
    if (err instanceof DamagedFile) return null;
    throw err;
  };
  for (const f of manifest.files) {
    const abs = inside(dir, f.path);
    if (!abs.startsWith(dir + path.sep)) {
      problems.push(`Unexpected path in manifest: ${f.path}`);
      continue;
    }
    try {
      const st = await ordinary(key ? `${abs}${ENC}` : abs);
      if (!key && st.size !== f.bytes) problems.push(`${f.path} is the wrong size`);
      else if ((key ? await digestEncrypted(key, `${abs}${ENC}`, f.path).then((d) => d.sha256, damaged) : await sha256File(abs)) !== f.sha256) problems.push(`${f.path} doesn't match its checksum`);
      checked.files++;
      checked.bytes += f.bytes;
    } catch {
      problems.push(`${f.path} is missing`);
    }
  }
  return { ok: problems.length === 0, problems, checked };
}

export interface VerifiedBackup {
  manifest: Manifest;
  checked: VerifyResult['checked'];
  /** Plain words: what was checked. */
  message: string;
}

/**
 * Make a backup and verify it; once more copying every file afresh if the first copy did not check out (perhaps
 * a file shared with the previous backup was damaged). Only a verified backup is kept, marked by verified.json.
 * Throws with a plain message when no verified backup could be made; nothing half-made is left behind.
 */
export async function makeVerifiedBackup(opts: BackupOptions): Promise<VerifiedBackup> {
  let manifest = await createBackup(opts);
  let folder = path.join(opts.backupDir, manifest.name);
  const open = opts.protection ? { key: opts.protection, workIn: opts.dataDir } : null;
  let check = await verifyBackup(folder, open);
  if (!check.ok) {
    await fsp.rm(folder, { recursive: true, force: true });
    manifest = await createBackup({ ...opts, noLinks: true });
    folder = path.join(opts.backupDir, manifest.name);
    check = await verifyBackup(folder, open);
  }
  if (!check.ok) {
    await fsp.rm(folder, { recursive: true, force: true });
    throw new Error(`The copy didn't check out, so it was removed: ${check.problems.slice(0, 3).join('; ')}`);
  }
  // Says which copy was checked. A protected backup gives nothing away about what is in it, not even a checksum.
  const verified = opts.protection
    ? { verifiedAt: nowIso(), sha256: (await readProtectedHeader(folder))!.manifestSha256 }
    : { verifiedAt: nowIso(), sha256: manifest.database.sha256, checked: check.checked };
  await fsp.writeFile(path.join(folder, VERIFIED), `${JSON.stringify(verified, null, 1)}\n`);
  // So that a copy of it that is no longer protected is asked about before it is restored.
  if (opts.protection) noteProtected(opts.db, [manifest.name]);
  return {
    manifest,
    checked: check.checked,
    message: `Checked: the database passed its integrity check, ${check.checked.tables} tables and ${check.checked.files} files matched the manifest.`,
  };
}

/* ───────────────────────────── What is on disk ───────────────────────────── */

export interface OnDiskBackup {
  name: string;
  /** Of a protected backup, only what its header says: no tables, migrations or files (`readManifest` has those). */
  manifest: Manifest;
  verifiedAt: string | null;
  /** The key a protected backup was made with; null for an ordinary one. */
  keyId: string | null;
}

/** What a protected backup says about itself, in the shape of a manifest. */
const headerAsManifest = (h: ProtectedHeader): Manifest => ({
  format: 'homewick-backup',
  formatVersion: 1,
  name: h.name,
  kind: h.kind,
  ...(h.label ? { label: h.label } : {}),
  createdAt: h.createdAt,
  appVersion: h.appVersion,
  migrations: [],
  database: { path: DB_FILE, bytes: 0, sha256: '' },
  tables: {},
  files: [],
  totals: h.totals,
});

/** Backups in the folder, newest first. Only folders Homewick made (a name it gives + manifest) are listed. */
export async function scanBackups(backupDir: string): Promise<OnDiskBackup[]> {
  let names: string[];
  try {
    names = (await fsp.readdir(backupDir, { withFileTypes: true })).filter((e) => e.isDirectory() && BACKUP_NAME.test(e.name)).map((e) => e.name);
  } catch {
    return [];
  }
  const out: OnDiskBackup[] = [];
  for (const name of names) {
    try {
      const header = await readProtectedHeader(path.join(backupDir, name));
      const manifest = header ? headerAsManifest(header) : await readManifest(path.join(backupDir, name), null);
      let verifiedAt: string | null = null;
      try {
        const v = JSON.parse(await readBackupText(path.join(backupDir, name, VERIFIED), SMALL_NOTE_BYTES)) as { verifiedAt?: string; sha256?: string };
        if (isTimestamp(v.verifiedAt) && v.sha256 === (header ? header.manifestSha256 : manifest.database.sha256)) verifiedAt = v.verifiedAt;
      } catch {
        /* not verified */
      }
      out.push({ name, manifest, verifiedAt, keyId: header?.keyId ?? null });
    } catch {
      /* not one of ours, or half-written */
    }
  }
  return out.sort((a, b) => b.manifest.createdAt.localeCompare(a.manifest.createdAt));
}

/* ───────────────────────────── Retention ───────────────────────────── */

/** Monday of the ISO week an IsoDate falls in: one key per week. */
function weekKey(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const dow = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay(); // 0 = Sunday
  return addDays(date, -((dow + 6) % 7));
}

/**
 * Which verified backups to keep: the newest of each of the last `keepNightly` days that have one (and that
 * day's first, so a backup made by hand never replaces the one made earlier that day), and
 * the newest of each of the last `keepWeekly` weeks. The newest verified backup is always kept, and so are
 * the newest PRE_UPGRADE_KEEP backups made before an update (they do not take a day's or a week's place:
 * they are what going back to the previous version restores). Unverified backups are never "kept" (they
 * are removed when they fail).
 */
export function planRetention(
  backups: { name: string; createdAt: string; verified: boolean; kind?: BackupKind }[],
  keepNightly: number,
  keepWeekly: number,
  tz: string,
): { keep: Set<string>; weekly: Set<string> } {
  const verified = backups.filter((b) => b.verified).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const keep = new Set<string>();
  const weekly = new Set<string>();
  const days = new Set<string>();
  const weeks = new Set<string>();
  for (const b of verified.filter((v) => v.kind === 'pre-upgrade').slice(0, PRE_UPGRADE_KEEP)) keep.add(b.name);
  for (const b of verified) {
    if (b.kind === 'pre-upgrade') continue;
    const day = localDate(tz, new Date(b.createdAt));
    if (!days.has(day) && days.size < keepNightly) {
      days.add(day);
      keep.add(b.name);
    }
    const week = weekKey(day);
    if (!weeks.has(week) && weeks.size < keepWeekly) {
      weeks.add(week);
      keep.add(b.name);
      weekly.add(b.name);
    }
  }
  // A backup made with "Back up now" never pushes out that day's earlier copy (last night's, say, made before a
  // mistake): each kept day keeps its first backup as well as its newest.
  const firstOfDay = new Map<string, string>();
  for (const b of verified) if (b.kind !== 'pre-upgrade') firstOfDay.set(localDate(tz, new Date(b.createdAt)), b.name);
  for (const day of days) keep.add(firstOfDay.get(day)!);
  if (verified[0]) keep.add(verified[0].name);
  return { keep, weekly };
}

/* ───────────────────────────── When ───────────────────────────── */

/** How long after its time a night's backup is still made when that time was late in the day and was missed. */
const LATE_HOURS = 12;

/**
 * The date whose nightly backup is due at `at`, or null. From `time` on it is today's. Before then it is still
 * yesterday's for LATE_HOURS after its time: the job runs every few minutes, so 23:59 is often first seen tomorrow.
 */
export function dueNight(time: string, tz: string, at: Date): string | null {
  const today = localDate(tz, at);
  const now = localTime(tz, at);
  if (now >= time) return today;
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  return 24 * 60 - minutes(time) + minutes(now) <= LATE_HOURS * 60 ? addDays(today, -1) : null;
}

/* ───────────────────────────── Restoration test ───────────────────────────── */

export interface RestoreResult {
  ok: boolean;
  message: string;
}

const RESTORE_PREFIX = 'homewick-restore-test-';
/** Left by a version from before the rename; cleared the same way. */
const LEGACY_RESTORE_PREFIX = 'hearth-restore-test-';

/**
 * A restoration test that was cut short (Homewick stopped or crashed part-way) leaves a copy of the
 * household's database in the temporary folder. Remove any over an hour old: a test never takes that long.
 */
async function clearStaleRestoreFolders(root: string): Promise<void> {
  const names = await fsp.readdir(root).catch(() => [] as string[]);
  for (const name of names.filter((n) => n.startsWith(RESTORE_PREFIX) || n.startsWith(LEGACY_RESTORE_PREFIX))) {
    const full = path.join(root, name);
    const st = await fsp.stat(full).catch(() => null);
    if (st?.isDirectory() && Date.now() - st.mtimeMs > 3_600_000) await fsp.rm(full, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Restore a backup into a temporary folder, start Homewick on it (running the migrations), and check it.
 * `tempRoot` is where that folder is made: the system's temporary folder unless told otherwise. A protected backup
 * needs its key.
 */
export async function restoreTest(backupPath: string, tempRoot: string = os.tmpdir(), key: BackupKey | null = null): Promise<RestoreResult> {
  await clearStaleRestoreFolders(tempRoot);
  const tmp = await fsp.mkdtemp(path.join(tempRoot, RESTORE_PREFIX));
  try {
    const verified = await verifyBackup(backupPath, key && { key, workIn: tmp });
    if (!verified.ok) return { ok: false, message: `The backup didn't check out: ${verified.problems.slice(0, 3).join('; ')}` };
    const manifest = await readManifest(backupPath, key);
    const dbName = backupDbFile(manifest);
    if (key) await decryptTo(key, path.join(backupPath, `${dbName}${ENC}`), path.join(tmp, DB_FILE), dbName);
    else await fsp.copyFile(path.join(backupPath, dbName), path.join(tmp, DB_FILE));
    // Imported here, not at the top: app.ts imports this file.
    const { buildApp } = await import('../app.js');
    let restored: FastifyInstance;
    try {
      // demo: false — the copy is only checked, never served. (On a demo server the network guard is already
      // in place for the whole process, and the demo folder rules would refuse this temporary folder.)
      // upgradeCheck: false — the throwaway copy needs no backup of its own before its migrations run, and a
      // backup made by an older version must still be tested.
      restored = await buildApp({ dataDir: tmp, dbFile: path.join(tmp, DB_FILE), disableJobs: true, webDist: path.join(tmp, 'no-web'), publicUrl: '', demo: false, upgradeCheck: false });
    } catch (err) {
      return { ok: false, message: `Homewick couldn't start on the restored copy: ${(err as Error).message.slice(0, 200)}` };
    }
    try {
      const problems: string[] = [];
      const integrity = restored.db.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') problems.push('the restored database failed its integrity check');
      const counts = tableCounts(restored.db);
      for (const [table, n] of Object.entries(manifest.tables)) {
        if (counts[table] === undefined) problems.push(`table ${table} is missing`);
        else if (counts[table]! < n) problems.push(`table ${table} lost rows (${counts[table]} of ${n})`);
      }
      const members = counts.members ?? 0;
      if (members === 0) problems.push('there are no family members in it');
      const applied = (restored.db.prepare('SELECT id FROM _migrations').all() as { id: string }[]).map((r) => r.id);
      const newer = applied.filter((id) => !manifest.migrations.includes(id)).length;
      const health = await restored.inject({ method: 'GET', url: '/api/health' });
      if (health.statusCode !== 200) problems.push("the restored Homewick didn't answer");
      if (problems.length) return { ok: false, message: `Restored, but ${problems.slice(0, 4).join('; ')}` };
      const rows = Object.values(manifest.tables).reduce((a, b) => a + b, 0);
      return {
        ok: true,
        message: `Restored ${manifest.name} into a test folder: Homewick started on it${newer ? ` and applied ${newer} newer database update${newer === 1 ? '' : 's'}` : ''}, the database passed its integrity check, ${rows.toLocaleString('en-GB')} rows and ${manifest.files.length.toLocaleString('en-GB')} files matched.`,
      };
    } finally {
      await restored.close().catch(() => undefined);
    }
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

/* ───────────────────────────── Wiring ───────────────────────────── */

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} bytes`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

const intFrom = (v: string | undefined, fallback: number, max: number, min = 1) => {
  if (v === undefined || v.trim() === '') return fallback;
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

export function backupDefaults(env: NodeJS.ProcessEnv = process.env): BackupSettings {
  const time = (env.BACKUP_TIME ?? '').trim();
  return {
    enabled: (env.BACKUP_ENABLED ?? '1').trim() !== '0',
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : '02:30',
    keepNightly: intFrom(env.BACKUP_KEEP_NIGHTLY, 7, 60),
    // 0 is allowed here, as in Settings → Backups: no weekly copies, only the nightly ones.
    keepWeekly: intFrom(env.BACKUP_KEEP_WEEKLY, 4, 52, 0),
  };
}

const settingsSchema = z
  .object({
    enabled: z.boolean(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected a time like 02:30'),
    keepNightly: z.number().int().min(1).max(60),
    keepWeekly: z.number().int().min(0).max(52),
  })
  .partial()
  .strict();
/** What the settings route takes: the settings, and the admin's PIN when backups are turned off or fewer are kept. */
const settingsInput = settingsSchema.extend({ parentPin: z.string().max(12).optional() });

interface RunRow {
  id: string;
  kind: BackupKind;
  state: BackupRun['state'];
  started_at: string;
  finished_at: string | null;
  name: string | null;
  size_bytes: number;
  file_count: number;
  message: string | null;
}
interface TestRow {
  id: string;
  backup_name: string;
  state: RestoreTest['state'];
  started_at: string;
  finished_at: string | null;
  message: string | null;
}

export interface BackupControl {
  dir: string;
  settings(): BackupSettings;
  run(kind: BackupKind): Promise<BackupRun>;
  restoreTest(): Promise<RestoreTest | null>;
  prune(): Promise<string[]>;
  overview(): Promise<BackupOverview>;
  /** The scheduler's tick: clear away what old restores replaced, back up when due, then a weekly restoration test. Exposed for tests. */
  tick(now?: Date): Promise<void>;
  /** Where restoration tests unpack: null = the system's temporary folder. Tests give each household its own. */
  tempRoot: string | null;
  /** Stop, so that Homewick is started again and the restore is carried out. Tests replace it. */
  restart: () => void;
  /** Homewick Cloud: the backup allowance in bytes, or null. */
  quotaBytes: number | null;
  /** Protect new backups with this passphrase. Gives the new recovery key, which is not kept. */
  protect(passphrase: string): Promise<string>;
  unprotect(): void;
}

/** HOMEWICK_BACKUP_QUOTA_BYTES: a whole number of bytes, at least 1 MB. Anything else means no allowance set. */
export function quotaFrom(v: string | undefined): number | null {
  const n = Number((v ?? '').trim());
  return (v ?? '').trim() && Number.isSafeInteger(n) && n >= 1024 * 1024 ? n : null;
}

/** Whether an admin can restore from Settings → Backups. Never on the demo, where everyone knows the PINs. */
export function restoresInApp(config: Pick<Config, 'cloud' | 'demo' | 'restoreInApp'>): boolean {
  return config.cloud ? Boolean(config.cloud.restore) : config.restoreInApp && !config.demo;
}

/** For `sh`: as it is when it is plain, otherwise in single quotes. */
const sh = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);

const inAContainer = (): boolean => ['/.dockerenv', '/run/.containerenv'].some((f) => fs.existsSync(f));
/** The account Homewick runs as. */
function ownUser(): string {
  try {
    return os.userInfo().username;
  } catch {
    return 'homewick'; // an account without a name
  }
}

/**
 * The commands that restore a backup on this server, as in docs/BACKUP.md, with its own folders and `{backup}` where
 * the backup's name goes. In a container they are for Docker Compose, run beside compose.yaml.
 */
export function restoreCommand(backupDir: string, dataDir: string, container = inAContainer(), user = ownUser()): string {
  const restore = `src/cli.ts restore ${sh(backupDir)}/{backup}`;
  if (container) {
    const inside = `node --import tsx ${restore} && chown -R node:node ${sh(dataDir)}`;
    return ['docker compose stop homewick', 'docker compose run --rm --no-deps --user root homewick \\', `  sh -c '${inside.replaceAll("'", `'\\''`)}'`, 'docker compose start homewick'].join('\n');
  }
  const service = user === 'hearth' ? 'hearth' : 'homewick'; // installed before the rename
  return [
    `sudo systemctl stop ${service}`,
    `cd ${sh(path.resolve(here, '../..'))}`,
    `sudo env DATA_DIR=${sh(dataDir)} node --import tsx ${restore}`,
    `sudo chown -R ${sh(user)}: ${sh(dataDir)}`,
    `sudo systemctl start ${service}`,
  ].join('\n');
}

const controls = new WeakMap<FastifyInstance, BackupControl>();
export const backupControl = (app: FastifyInstance): BackupControl => {
  const c = controls.get(app);
  if (!c) throw new Error('backups are not registered on this app');
  return c;
};

/** On Homewick Cloud the household gets a plain message; the reason goes to the server's log. */
const CLOUD_BACKUP_FAILED = 'The last backup didn’t finish. Homewick will try again tonight. If it happens again, contact Homewick support.';
/** A full allowance is the household's to know about, and to do something about; any other reason is for the server's log. */
const cloudReason = (message: string | null): string => {
  if (!message) return CLOUD_BACKUP_FAILED;
  if (NO_ROOM.startsWith(message)) return NO_ROOM;
  return message.includes(OVER_ALLOWANCE) ? message : CLOUD_BACKUP_FAILED;
};
const OVER_ALLOWANCE = 'is larger than its backup allowance';
const CLOUD_TEST_FAILED = 'The last check of a backup didn’t finish. Homewick will check again.';

export function registerBackup(app: FastifyInstance, opts: { dir?: string } = {}): BackupControl {
  const dir = backupDirFor(app.config.dataDir, opts.dir);
  const cloud = !!app.config.cloud;
  // Restoring from Settings stops Homewick: only offered where whoever runs it has said it is started again.
  const restoreOn = restoresInApp(app.config);
  const defaults = backupDefaults();
  // Homewick Cloud: a daily backup kept for a week, at the time the host chose. Not the admin's to change.
  const managedSettings: BackupSettings = { enabled: true, time: defaults.time, keepNightly: CLOUD_KEEP_DAYS, keepWeekly: 0 };
  const db = app.db;
  const q = {
    getSetting: db.prepare('SELECT value FROM backup_settings WHERE key = ?'),
    setSetting: db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    insertRun: db.prepare('INSERT INTO backup_runs (id, kind, state, started_at) VALUES (?, ?, ?, ?)'),
    finishRun: db.prepare('UPDATE backup_runs SET state = ?, finished_at = ?, name = ?, size_bytes = ?, file_count = ?, message = ? WHERE id = ?'),
    lastRun: db.prepare('SELECT * FROM backup_runs ORDER BY started_at DESC LIMIT 1'),
    runsSince: db.prepare('SELECT * FROM backup_runs WHERE started_at >= ? ORDER BY started_at DESC'),
    runById: db.prepare('SELECT * FROM backup_runs WHERE id = ?'),
    runByName: db.prepare('SELECT * FROM backup_runs WHERE name = ? ORDER BY started_at DESC LIMIT 1'),
    insertTest: db.prepare('INSERT INTO backup_restore_tests (id, backup_name, state, started_at) VALUES (?, ?, ?, ?)'),
    finishTest: db.prepare('UPDATE backup_restore_tests SET state = ?, finished_at = ?, message = ? WHERE id = ?'),
    lastTest: db.prepare('SELECT * FROM backup_restore_tests ORDER BY started_at DESC LIMIT 1'),
    lastRunDone: db.prepare(`SELECT state FROM backup_runs WHERE state != 'running' ORDER BY started_at DESC LIMIT 1`),
    lastTestDone: db.prepare(`SELECT state FROM backup_restore_tests WHERE state != 'running' ORDER BY started_at DESC LIMIT 1`),
    lastPassedTest: db.prepare(`SELECT * FROM backup_restore_tests WHERE state = 'passed' ORDER BY started_at DESC LIMIT 1`),
    manualSince: db.prepare(`SELECT COUNT(*) AS n FROM backup_runs WHERE kind = 'manual' AND started_at >= ?`),
    applied: db.prepare('SELECT id FROM _migrations'),
  };
  // A server stopped half-way through leaves "running" rows: they did not finish. It may also leave a readable copy
  // of the database that it was about to encrypt.
  clearWorkFolders(app.config.dataDir);
  db.prepare(`UPDATE backup_runs SET state = 'failed', finished_at = ?, message = 'Homewick stopped before this backup finished' WHERE state = 'running'`).run(nowIso());
  db.prepare(`UPDATE backup_restore_tests SET state = 'failed', finished_at = ?, message = 'Homewick stopped before this test finished' WHERE state = 'running'`).run(nowIso());

  function settings(): BackupSettings {
    if (cloud) return managedSettings;
    const row = q.getSetting.get('settings') as { value: string } | undefined;
    if (!row) return defaults;
    try {
      return { ...defaults, ...(settingsSchema.parse(JSON.parse(row.value)) as Partial<BackupSettings>) };
    } catch {
      return defaults;
    }
  }

  /** How new backups are protected. Homewick Cloud looks after its own copies, and restores them without a passphrase. */
  const protection = (): Protection | null => (cloud ? null : readProtection(db));
  /** For showing: a setting that can't be read counts as on, and each backup fails and says why. */
  const protectionNow = (): { on: boolean; since: string | null; keyId: string | null } => {
    try {
      const p = protection();
      return { on: p !== null, since: p?.since ?? null, keyId: p?.id ?? null };
    } catch {
      return { on: true, since: null, keyId: null };
    }
  };
  /** The newest verified backup this server can open: not one protected with an earlier passphrase. */
  const newestToTest = async (): Promise<OnDiskBackup | undefined> => {
    const { keyId } = protectionNow();
    // Nor a plain copy of a backup that was made protected: that is only restored when somebody says so.
    return (await scanBackups(dir)).find((b) => b.verifiedAt && (b.keyId === null ? !wasProtected(db, b.name) : b.keyId === keyId));
  };

  const tz = () => app.settings.get().timezone || 'Europe/London';
  let running: 'backup' | 'restore-test' | 'restore' | null = null;
  const restorePending = () => (cloud || restoreOn) && pendingRestore(app.config.dataDir) !== null;
  const busy = () => (running ?? (restorePending() ? 'restore' : null));
  const busyMessage = (what: string) => {
    const b = busy();
    return b === 'restore' ? 'Homewick is restarting to restore a backup' : b === 'backup' ? `A backup is running; ${what}` : `A restoration test is running; ${what}`;
  };
  let sizeCache: { at: number; bytes: number } | null = null;

  const toRun = (r: RunRow, onDisk: boolean, weekly: boolean): BackupRun => ({
    id: r.id,
    kind: r.kind,
    state: r.state,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    name: r.name,
    sizeBytes: r.size_bytes,
    fileCount: r.file_count,
    message: r.message,
    onDisk,
    weekly,
  });
  const toTest = (r: TestRow): RestoreTest => ({ id: r.id, backupName: r.backup_name, state: r.state, startedAt: r.started_at, finishedAt: r.finished_at, message: r.message });

  /**
   * The two "didn't work" notices end by themselves: the backup one at the next backup that verified, the restoration one
   * at the next test that passed. There is no button; fixing it means looking at Settings > Backups.
   */
  handleSubject(app, 'backup', {
    topics: ['settings'],
    state(about, memberId) {
      if (app.listMembers().find((m) => m.id === memberId)?.role !== 'admin') return { open: false, how: 'gone' };
      if (about.id !== 'nightly' && about.id !== 'restore-test') return { open: true };
      const last = (about.id === 'nightly' ? q.lastRunDone.get() : q.lastTestDone.get()) as { state: string } | undefined;
      // Nothing finished yet (or a failure is the latest word) means it is still wrong.
      return last && (last.state === 'verified' || last.state === 'passed') ? { open: false, how: 'done' } : { open: true };
    },
  });

  function alertAdmins(title: string, body: string, key: string, about?: 'nightly' | 'restore-test', exceptMemberId: string | null = null): void {
    try {
      const admins = app
        .listMembers()
        .filter((m) => m.role === 'admin')
        .map((m) => m.id);
      if (!admins.length) return;
      void Promise.resolve(app.services.notify?.send({ kind: 'system', title, body, url: '/settings/backups', memberIds: admins, exceptMemberId, dedupeKey: key, ...(about ? { about: { type: 'backup', id: about } } : {}) })).catch(() => undefined);
    } catch {
      /* never let a notification break a backup */
    }
  }

  /** The backups on disk that the household's own keeping rule keeps, whatever room they take. */
  function keptByRule(onDisk: OnDiskBackup[]): Set<string> {
    const s = settings();
    const { keep } = planRetention(
      onDisk.map((b) => ({ name: b.name, createdAt: b.manifest.createdAt, verified: !!b.verifiedAt, kind: b.manifest.kind })),
      s.keepNightly,
      s.keepWeekly,
      tz(),
    );
    if (cloud) {
      // Seven days, not seven backups: anything older goes, except the newest verified backup.
      const cutoff = new Date(Date.now() - CLOUD_KEEP_DAYS * 86_400_000).toISOString();
      const newest = onDisk.find((b) => b.verifiedAt)?.name;
      for (const b of onDisk) if (b.name !== newest && b.manifest.createdAt < cutoff) keep.delete(b.name);
    }
    return keep;
  }

  /** `just`: the backup made a moment ago, which stays whatever dates the other folders give. */
  async function prune(just?: string): Promise<string[]> {
    const onDisk = await scanBackups(dir);
    const keep = keptByRule(onDisk);
    if (just) keep.add(just);
    // With an allowance on Homewick Cloud, what making room keeps stays here too.
    if (cloud && control.quotaBytes !== null) for (const name of recentDays(onDisk)) keep.add(name);
    const removed: string[] = [];
    for (const b of onDisk) {
      if (keep.has(b.name)) continue;
      // Never remove the only copy of anything: keep unverified folders only until a newer verified one exists.
      if (!b.verifiedAt && !onDisk.some((o) => o.verifiedAt && o.manifest.createdAt > b.manifest.createdAt)) continue;
      await fsp.rm(path.join(dir, b.name), { recursive: true, force: true });
      removed.push(b.name);
    }
    // Leftovers of a backup interrupted by a restart.
    try {
      for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
        if (e.isDirectory() && BACKUP_PREFIXES.some((p) => e.name.startsWith(`.partial-${p}`)) && running !== 'backup') {
          await fsp.rm(path.join(dir, e.name), { recursive: true, force: true });
        }
      }
    } catch {
      /* no folder yet */
    }
    sizeCache = null;
    return removed;
  }

  async function run(kind: BackupKind): Promise<BackupRun> {
    // The demo household is made up and resets itself: nothing of it is ever kept.
    if (app.config.demo) throw httpError(403, 'demo', 'The demo keeps no backups.');
    if (busy()) throw httpError(409, 'busy', running === 'backup' ? 'A backup is already running' : busyMessage('try again when it finishes'));
    running = 'backup';
    const id = newId();
    const started = nowIso();
    q.insertRun.run(id, kind, 'running', started);
    let state: BackupRun['state'] = 'failed';
    let name: string | null = null;
    let size = 0;
    let count = 0;
    let message: string;
    try {
      if (control.quotaBytes !== null) await makeRoom(control.quotaBytes);
      const made = await makeVerifiedBackup({ db, dataDir: app.config.dataDir, backupDir: dir, kind, localStamp: backupStamp(tz()), protection: protection() });
      state = 'verified';
      name = made.manifest.name;
      size = made.manifest.totals.bytes;
      count = made.manifest.totals.files;
      message = made.message;
    } catch (err) {
      message = (err as Error).message?.slice(0, 300) || 'The backup failed';
      app.log.error({ err }, 'backup failed');
    } finally {
      running = null;
    }
    q.finishRun.run(state, nowIso(), name, size, count, message, id);
    if (state === 'verified') {
      await prune(name!).catch((err) => app.log.warn({ err }, 'backup retention failed'));
      if (control.quotaBytes !== null) await fitQuota(control.quotaBytes, name!).catch((err) => app.log.warn({ err }, 'backup allowance check failed'));
      // The nightly run has no route to announce it; this lets a "didn't work" notice end now, not at the five-minute check.
      app.bus.publish('settings');
    } else {
      alertAdmins(kind === 'nightly' ? "Last night's backup didn't work" : "A backup didn't work", cloud ? cloudReason(message) : `${message} Open Settings → Backups to see what's wrong.`, `backup-failed:${localDate(tz())}`, 'nightly');
    }
    return toRun(q.runById.get(id) as RunRow, state === 'verified', false);
  }

  async function runRestoreTest(): Promise<RestoreTest | null> {
    if (busy()) throw httpError(409, 'busy', running === 'restore-test' ? 'A restoration test is already running' : busyMessage('try again when it finishes'));
    // Claimed before the first await, so that one test runs at a time.
    running = 'restore-test';
    let latest: OnDiskBackup | undefined;
    try {
      latest = await newestToTest();
    } finally {
      if (!latest) running = null;
    }
    if (!latest) return null;
    const id = newId();
    q.insertTest.run(id, latest.name, 'running', nowIso());
    let result: RestoreResult;
    try {
      result = await restoreTest(path.join(dir, latest.name), control.tempRoot ?? os.tmpdir(), latest.keyId ? protection() : null);
    } catch (err) {
      result = { ok: false, message: `The restoration test couldn't run: ${(err as Error).message.slice(0, 200)}` };
    } finally {
      running = null;
    }
    q.finishTest.run(result.ok ? 'passed' : 'failed', nowIso(), result.message, id);
    if (result.ok) app.bus.publish('settings');
    else {
      app.log.warn({ backup: latest.name, reason: result.message }, 'restoration test failed');
      alertAdmins("A backup couldn't be restored", cloud ? CLOUD_TEST_FAILED : `${result.message} Open Settings → Backups.`, `restore-test-failed:${localDate(tz())}`, 'restore-test');
    }
    return toTest(q.lastTest.get() as TestRow);
  }

  /** Each file in a backup's folder, by the disk's own number for it: a photo hard-linked between backups is one file. */
  async function filesIn(name: string): Promise<Map<string, number>> {
    const found = new Map<string, number>();
    for (const f of await listFiles(path.join(dir, name))) {
      try {
        const st = await fsp.stat(f.abs);
        found.set(`${st.dev}:${st.ino}`, st.size);
      } catch {
        /* gone meanwhile */
      }
    }
    return found;
  }

  async function diskBytes(fresh = false): Promise<number> {
    if (!fresh && sizeCache && Date.now() - sizeCache.at < 5 * 60_000) return sizeCache.bytes;
    const seen = new Map<string, number>();
    for (const b of await scanBackups(dir)) for (const [file, size] of await filesIn(b.name)) seen.set(file, size);
    const total = [...seen.values()].reduce((n, size) => n + size, 0);
    sizeCache = { at: Date.now(), bytes: total };
    return total;
  }

  /** What a new backup will add on disk: the database and every file not unchanged since the newest verified backup. */
  async function newBackupBytes(): Promise<number> {
    const prev = (await scanBackups(dir)).find((b) => b.verifiedAt);
    const before = new Map((prev?.manifest.files ?? []).map((f) => [f.path, f.bytes]));
    // The copy is the database's pages, whatever is still in its write-ahead log.
    let bytes = Number(db.pragma('page_count', { simple: true })) * Number(db.pragma('page_size', { simple: true }));
    for (const d of FILE_DIRS) for (const f of await listFiles(path.join(app.config.dataDir, d), d)) if (before.get(f.rel) !== f.bytes) bytes += f.bytes;
    return bytes;
  }

  /** The newest verified backup of today and of each of the days before, by household date. */
  function recentDays(onDisk: OnDiskBackup[]): Set<string> {
    const zone = tz();
    const today = localDate(zone);
    const days = new Set(Array.from({ length: CLOUD_PROTECTED_DAYS }, (_, i) => addDays(today, -i)));
    const found = new Set<string>();
    // Newest first, so the first one met on a day is that day's newest.
    for (const b of onDisk) if (b.verifiedAt && days.delete(localDate(zone, new Date(b.manifest.createdAt)))) found.add(b.name);
    return found;
  }

  /**
   * Remove the oldest backups until `extra` more bytes would fit the allowance. Never the newest verified one, `just`,
   * or one of the last days'. With `extra`, a backup is about to be made: when it can't fit beside those, this throws
   * before anything is removed. Returns whether it now fits.
   */
  async function shrinkTo(quota: number, extra: number, just?: string): Promise<boolean> {
    const onDisk = await scanBackups(dir);
    // What the folder takes, and what it would take without some of the backups: a file goes only with its last backup.
    const files = new Map<string, Map<string, number>>();
    const links = new Map<string, number>();
    let used = 0;
    const put = (name: string) => {
      for (const [file, size] of files.get(name)!) {
        const n = links.get(file) ?? 0;
        if (n === 0) used += size;
        links.set(file, n + 1);
      }
    };
    const take = (name: string) => {
      for (const [file, size] of files.get(name)!) {
        const n = links.get(file)! - 1;
        if (n === 0) used -= size;
        links.set(file, n);
      }
    };
    for (const b of onDisk) {
      files.set(b.name, await filesIn(b.name));
      put(b.name);
    }
    const fits = () => used + extra <= quota;
    if (fits()) return true;

    const recent = recentDays(onDisk);
    const newest = onDisk.find((b) => b.verifiedAt)?.name;
    const oldestFirst = onDisk.filter((b) => b.name !== newest && b.name !== just && !recent.has(b.name)).reverse();
    // Ordinary backups go before the ones made ahead of an update.
    const removable = [...oldestFirst.filter((b) => b.manifest.kind !== 'pre-upgrade'), ...oldestFirst.filter((b) => b.manifest.kind === 'pre-upgrade')];

    // Settled before anything is deleted. With no backup from the last days there is nothing to refuse for: the new
    // one is made, and the one before it goes once the new one has verified.
    if (extra > 0 && recent.size > 0) {
      for (const b of removable) take(b.name);
      if (!fits()) throw new Error(NO_ROOM);
      for (const b of removable) put(b.name);
    }
    const gone: string[] = [];
    for (const b of removable) {
      if (fits()) break;
      take(b.name);
      gone.push(b.name);
    }
    // Some share nearly all their files, so removing them freed little: each that still fits beside the rest stays.
    const removed = [...gone].reverse().filter((name) => {
      put(name);
      if (fits()) return false;
      take(name);
      return true;
    });
    const due = keptByRule(onDisk);
    for (const name of removed) {
      await fsp.rm(path.join(dir, name), { recursive: true, force: true });
      app.log.info(`Removed backup ${name} to stay within the backup allowance`);
    }
    if (removed.some((name) => due.has(name))) noteRemovedEarly();
    return fits();
  }

  /**
   * Admins are told when backups start going early, not every night that they do: again only after a week
   * with none removed early.
   */
  function noteRemovedEarly(): void {
    const today = localDate(tz());
    const last = (q.getSetting.get('removed-early-on') as { value: string } | undefined)?.value;
    q.setSetting.run('removed-early-on', today);
    if (last && addDays(last, CLOUD_KEEP_DAYS) >= today) return;
    alertAdmins(
      'An older backup was removed early',
      `To stay within the backup allowance, a backup was removed before its ${CLOUD_KEEP_DAYS} days were up. The newest from each of the last three days is kept.`,
      `backup-removed-early:${today}`,
    );
  }

  async function makeRoom(quota: number): Promise<void> {
    const need = await newBackupBytes();
    // Even with no other backup kept it would not fit: say so, and leave the backups there are.
    if (need > quota) {
      throw new Error(`The household's data (${formatBytes(need)}) ${OVER_ALLOWANCE} (${formatBytes(quota)}), so no backup was made. Contact Homewick Cloud support.`);
    }
    await shrinkTo(quota, need);
    sizeCache = null;
  }

  /** After a backup: it may have come out larger than expected, or the one before it may be free to go now. */
  async function fitQuota(quota: number, just: string): Promise<void> {
    const fits = await shrinkTo(quota, 0, just);
    sizeCache = null;
    if (fits) return;
    app.log.warn('The backups that are always kept take more than the backup allowance');
    alertAdmins(
      'Backups are over the allowance',
      'Your newest backups take more than the backup allowance. They have been kept. Delete photos you don’t need, then delete them for good in Recently deleted, or contact Homewick Cloud support.',
      `backup-over-allowance:${localDate(tz())}`,
    );
  }

  function restoreInfo(): Omit<HomeRestore, 'keepDays' | 'command'> {
    const history = readHistory(app.config.dataDir);
    const pending = pendingRestore(app.config.dataDir);
    return {
      restoreAvailable: restoreOn,
      restoresPerDay: RESTORES_PER_DAY,
      restoresUsed: restoresInLastDay(app.config.dataDir),
      pendingRestore: pending ? (history.find((h) => h.id === pending.id) ?? null) : null,
      lastRestore: history[0] ?? null,
    };
  }

  function homeRestore(): HomeRestore | null {
    if (cloud || app.config.demo) return null;
    return { ...restoreInfo(), keepDays: ROLLBACK_KEEP_DAYS, command: restoreCommand(dir, app.config.dataDir) };
  }

  function managedInfo(): ManagedBackups | null {
    if (!cloud) return null;
    const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
    return {
      quotaBytes: control.quotaBytes,
      keepDays: CLOUD_KEEP_DAYS,
      manualPerDay: CLOUD_MANUAL_PER_DAY,
      manualUsed: (q.manualSince.get(since) as { n: number }).n,
      ...restoreInfo(),
    };
  }

  async function overview(): Promise<BackupOverview> {
    const s = settings();
    const onDisk = await scanBackups(dir);
    const { weekly } = planRetention(
      onDisk.map((b) => ({ name: b.name, createdAt: b.manifest.createdAt, verified: !!b.verifiedAt, kind: b.manifest.kind })),
      s.keepNightly,
      s.keepWeekly,
      tz(),
    );
    const protect = protectionNow();
    const kept: BackupRun[] = onDisk.map((b) => {
      const row = q.runByName.get(b.name) as RunRow | undefined;
      return {
        id: row?.id ?? b.name,
        kind: b.manifest.kind,
        state: b.verifiedAt ? 'verified' : 'failed',
        startedAt: row?.started_at ?? b.manifest.createdAt,
        finishedAt: b.verifiedAt ?? row?.finished_at ?? null,
        name: b.name,
        sizeBytes: b.manifest.totals.bytes,
        fileCount: b.manifest.totals.files,
        message: b.verifiedAt ? (row?.message ?? 'Checked against its manifest') : 'Not verified, so not counted as a backup',
        onDisk: true,
        weekly: weekly.has(b.name),
        label: b.manifest.label ?? null,
        protection: b.keyId === null ? 'no' : b.keyId === protect.keyId ? 'yes' : 'earlier',
      };
    });
    const lastVerified = kept.find((k) => k.state === 'verified') ?? null;
    const lastRow = q.lastRun.get() as RunRow | undefined;
    const lastAttempt = lastRow ? toRun(lastRow, onDisk.some((b) => b.name === lastRow.name), weekly.has(lastRow.name ?? '')) : null;
    const lastTestRow = q.lastTest.get() as TestRow | undefined;
    const lastPassedRow = q.lastPassedTest.get() as TestRow | undefined;

    const now = Date.now();
    const hours = (iso: string | null | undefined) => (iso ? (now - Date.parse(iso)) / 3_600_000 : Infinity);
    let health: BackupOverview['health'];
    let healthMessage: string;
    if (!s.enabled && !lastVerified) {
      health = 'off';
      healthMessage = "Homewick's own backups are switched off. It can't check backups made another way.";
    } else if (lastAttempt?.state === 'failed' && (!lastVerified || lastAttempt.startedAt > lastVerified.startedAt)) {
      health = 'error';
      healthMessage = cloud ? cloudReason(lastAttempt.message) : `The last backup didn't work: ${lastAttempt.message ?? 'no reason given'}`;
    } else if (!lastVerified) {
      health = 'error';
      healthMessage = s.enabled ? `No verified backup yet. The first one runs after ${s.time} tonight, or start one now.` : 'No verified backup.';
    } else if (s.enabled && hours(lastVerified.finishedAt) > 36) {
      health = 'warning';
      healthMessage = 'The newest verified backup is more than a day and a half old.';
    } else if (!lastPassedRow || hours(lastPassedRow.finished_at) > 8 * 24) {
      health = 'warning';
      healthMessage = lastTestRow?.state === 'failed' ? (cloud ? CLOUD_TEST_FAILED : `The last restoration test failed: ${lastTestRow.message}`) : 'No restoration test has passed in the last week.';
    } else if (lastTestRow?.state === 'failed') {
      health = 'warning';
      healthMessage = cloud ? CLOUD_TEST_FAILED : `The last restoration test failed: ${lastTestRow.message}`;
    } else {
      health = 'ok';
      healthMessage = s.enabled ? 'Backed up and checked.' : "Backed up and checked, but nightly backups are switched off.";
    }

    const photos = await listFiles(path.join(app.config.dataDir, 'photos'));
    const attachments = await listFiles(path.join(app.config.dataDir, 'attachments'));
    const sum = (l: { bytes: number }[]) => l.reduce((n, f) => n + f.bytes, 0);
    await fsp.mkdir(dir, { recursive: true }).catch(() => undefined);
    return {
      settings: s,
      // Where they are kept and how full that disk is: only on a server of your own.
      folder: cloud ? '' : dir,
      sameDiskAsData: cloud ? false : sameDisk(dir, app.config.dataDir),
      freeBytes: cloud ? null : freeBytes(dir),
      health,
      healthMessage,
      lastVerified,
      lastAttempt: cloud && lastAttempt?.state === 'failed' ? { ...lastAttempt, message: cloudReason(lastAttempt.message) } : lastAttempt,
      lastRestoreTest: lastTestRow ? { ...toTest(lastTestRow), ...(cloud ? { message: '' } : {}) } : null,
      lastPassedRestoreTest: lastPassedRow ? { ...toTest(lastPassedRow), ...(cloud ? { message: '' } : {}) } : null,
      running: busy(),
      kept,
      totalBytes: await diskBytes(),
      included: [
        { what: 'The database', detail: 'Everything you have entered, every setting and every sign-in' },
        { what: 'Photos', detail: `${photos.length.toLocaleString('en-GB')} files, ${formatBytes(sum(photos))}` },
        { what: 'Attached documents', detail: `${attachments.length.toLocaleString('en-GB')} files, ${formatBytes(sum(attachments))}` },
        { what: 'Version and database updates', detail: `Homewick ${appVersion()} and the list of database updates applied` },
        { what: 'A manifest', detail: 'Size and checksum of every file' },
      ],
      managed: managedInfo(),
      homeRestore: homeRestore(),
      protection: cloud ? null : { on: protect.on, since: protect.since },
    };
  }

  async function protect(passphrase: string): Promise<string> {
    const made = await newProtection(passphrase);
    saveProtection(db, made.protection);
    return made.recoveryKey;
  }

  async function tick(at: Date = new Date()): Promise<void> {
    // First, whether or not backups are on: a home server can run for months without a restart.
    if (!busy()) await clearOldRollbacks(app.config.dataDir, Boolean(cloud), at.getTime()).catch((err) => app.log.warn({ err }, "Data replaced by an old restore couldn't be deleted"));
    const s = settings();
    if (!s.enabled || busy()) return;
    // A newly provisioned Cloud home can wait for its first admin for days. An empty copy
    // cannot pass the member check and would consume the nightly slot before setup.
    // Keep checking any installation with a backup history, even if its members disappear.
    if (cloud && !q.lastRun.get() && !db.prepare('SELECT 1 FROM members LIMIT 1').get()) return;
    const zone = tz();
    const due = dueNight(s.time, zone, at);
    if (due === null) return;
    // The runs for that night: on its date from the set time on, or before the set time on the day after.
    const runs = (q.runsSince.all(new Date(at.getTime() - 26 * 3_600_000).toISOString()) as RunRow[]).filter((r) => {
      const started = new Date(r.started_at);
      return r.kind === 'nightly' && localDate(zone, started) === (localTime(zone, started) >= s.time ? due : addDays(due, 1));
    });
    const done = runs.some((r) => r.state === 'verified' || r.state === 'running');
    const failures = runs.filter((r) => r.state === 'failed');
    const retryDue = failures.length < 3 && (!failures[0] || at.getTime() - Date.parse(failures[0].started_at) > 2 * 3_600_000);
    if (!done && retryDue) await run('nightly');
    const lastTest = q.lastTest.get() as TestRow | undefined;
    if (!busy() && (!lastTest || at.getTime() - Date.parse(lastTest.started_at) > 7 * 24 * 3_600_000)) {
      await runRestoreTest();
    }
  }

  const control: BackupControl = {
    dir,
    settings,
    run,
    restoreTest: runRestoreTest,
    prune,
    overview,
    tick,
    tempRoot: null,
    // The restart policy (Docker, systemd) starts Homewick again; the restore is carried out before the database opens.
    restart: () => {
      app.log.warn('Restarting to restore a backup');
      const stop = () => process.exit(RESTART_EXIT_CODE);
      // As in index.ts: a phone's open event stream or a slow download is not waited for for ever.
      setTimeout(stop, 5_000);
      void app.close().finally(stop);
    },
    quotaBytes: cloud ? quotaFrom(process.env.HOMEWICK_BACKUP_QUOTA_BYTES) : null,
    protect,
    unprotect: () => saveProtection(db, null),
  };
  if (cloud && control.quotaBytes === null) app.log.warn('HOMEWICK_BACKUP_QUOTA_BYTES is not set: backups are kept for 7 days with no allowance');
  controls.set(app, control);

  app.scheduler.every('backup-nightly', 10 * 60_000, () => (app.config.demo ? undefined : tick()), { runAtStart: false });

  app.get('/api/admin/backups', { config: { admin: true } }, async (): Promise<BackupOverview> => overview());

  /** A line in the activity log, for admins. Never a passphrase, recovery key or PIN. */
  const recordChange = (req: FastifyRequest, action: string, summary: string) =>
    app.services.activity?.record({ module: 'admin', action, recordType: 'household', recordId: null, summary, url: '/settings/backups', actor: req, adminOnly: true });

  app.put('/api/admin/backups/settings', { config: { admin: true } }, async (req): Promise<BackupOverview> => {
    if (cloud) throw httpError(409, 'managed_by_cloud', 'Homewick Cloud makes a backup every day and keeps each for 7 days. This can’t be changed here.');
    const { parentPin, ...patch } = parse(settingsInput, req.body ?? {});
    const before = settings();
    const next = { ...before, ...patch };
    const turnedOff = before.enabled && !next.enabled;
    const fewer = next.keepNightly < before.keepNightly || next.keepWeekly < before.keepWeekly;
    // Turning backups off leaves the household unprotected, and keeping fewer deletes older ones, so both take the
    // admin's PIN. Nothing else here does.
    const who = turnedOff || fewer ? app.homewickAuth.confirmParent(req, parentPin) : null;
    q.setSetting.run('settings', JSON.stringify(next));
    app.bus.publish('settings');
    if (before.enabled !== next.enabled) recordChange(req, next.enabled ? 'backups-on' : 'backups-off', next.enabled ? 'Turned nightly backups on' : 'Turned nightly backups off');
    if (who && turnedOff) alertAdmins('Nightly backups were turned off', `${who.name} turned them off. Homewick makes no new nightly backups until an admin turns them on again.`, `backups-off-${newId()}`, undefined, who.id);
    if (who && fewer) {
      const copies = (n: number, kind: string) => `${n} ${kind} ${n === 1 ? 'copy' : 'copies'}`;
      const kept = `${copies(next.keepNightly, 'nightly')} and ${copies(next.keepWeekly, 'weekly')}`;
      recordChange(req, 'backups-fewer-kept', `Set Homewick to keep fewer backups: ${kept}`);
      alertAdmins('Fewer backups are now kept', `${who.name} set Homewick to keep ${kept}. Older backups are deleted after the next backup.`, `backups-fewer-${newId()}`, undefined, who.id);
    }
    return overview();
  });

  const protectBody = z.object({ passphrase: z.string().max(1000), parentPin: z.unknown().optional() }).strict();
  const protectedByCloud = () => httpError(409, 'managed_by_cloud', 'Homewick Cloud looks after this household’s backups, so there is no passphrase to set here.');

  /** Protect new backups with a passphrase, or change it: a new key each time. Backups already made stay as they are. */
  app.post('/api/admin/backups/protection', { config: { admin: true } }, async (req): Promise<BackupProtectionSet> => {
    if (cloud) throw protectedByCloud();
    const input = parse(protectBody, req.body ?? {});
    const problem = backupPassphraseProblem(input.passphrase);
    if (problem) throw badRequest(problem);
    const who = app.homewickAuth.confirmParent(req, input.parentPin);
    const changing = protectionNow().on;
    const recoveryKey = await protect(input.passphrase);
    recordChange(req, changing ? 'backup-passphrase-changed' : 'backup-passphrase-on', changing ? 'Changed the passphrase that protects backups' : 'Started protecting backups with a passphrase');
    app.log.info(`${who.name} set the passphrase that protects backups`);
    app.bus.publish('settings');
    return { recoveryKey, overview: await overview() };
  });

  app.post('/api/admin/backups/protection/off', { config: { admin: true } }, async (req): Promise<BackupOverview> => {
    if (cloud) throw protectedByCloud();
    const who = app.homewickAuth.confirmParent(req, parse(z.object({ parentPin: z.unknown().optional() }).strict(), req.body ?? {}).parentPin);
    const was = protectionNow().on;
    control.unprotect();
    if (was) recordChange(req, 'backup-passphrase-off', 'Stopped protecting backups with a passphrase');
    app.log.info(`${who.name} stopped protecting backups with a passphrase`);
    app.bus.publish('settings');
    return overview();
  });

  /** Start a backup now. Answers straight away; the page watches `running`. */
  app.post('/api/admin/backups/run', { config: { admin: true } }, async (): Promise<BackupOverview> => {
    if (busy()) throw httpError(409, 'busy', busy() === 'restore' ? busyMessage('') : 'Something is already running; try again when it finishes');
    if (cloud && (q.manualSince.get(new Date(Date.now() - 24 * 3_600_000).toISOString()) as { n: number }).n >= CLOUD_MANUAL_PER_DAY) {
      throw httpError(429, 'rate_limited', `You can start ${CLOUD_MANUAL_PER_DAY} backups by hand in a day. Homewick Cloud also makes one every night.`);
    }
    void run('manual')
      .then(() => app.bus.publish('settings'))
      .catch((err) => app.log.error({ err }, 'manual backup failed'));
    return overview();
  });

  app.post('/api/admin/backups/restore-test', { config: { admin: true } }, async (): Promise<BackupOverview> => {
    if (busy()) throw httpError(409, 'busy', busy() === 'restore' ? busyMessage('') : 'Something is already running; try again when it finishes');
    if (!(await newestToTest())) {
      const some = (await scanBackups(dir)).some((b) => b.verifiedAt);
      throw badRequest(some ? 'The backups here are protected with an earlier passphrase, so Homewick can’t test them. Make a backup first.' : 'There is no verified backup to test yet. Make a backup first.');
    }
    // Looked at again: another request may have started something while this one was reading the folder.
    if (busy()) throw httpError(409, 'busy', busy() === 'restore' ? busyMessage('') : 'Something is already running; try again when it finishes');
    void runRestoreTest()
      .then(() => app.bus.publish('settings'))
      .catch((err) => app.log.error({ err }, 'restoration test failed'));
    return overview();
  });

  if (restoreOn) registerRestore();
  else if (cloud) {
    // The host has not switched restoring on (HOMEWICK_CLOUD_RESTORE=1): nothing is staged and nothing restarts.
    app.post('/api/admin/backups/restore', { config: { admin: true } }, async () => {
      throw httpError(409, 'restore_unavailable', 'Restoring from Settings isn’t switched on for this household yet. Contact Homewick Cloud support to restore a backup.');
    });
  }

  /**
   * Restore one of this household's local backups. Admin only (never a wall display), confirmed
   * with the admin's PIN; one at a time and RESTORES_PER_DAY in any 24 hours. Names a backup in the backup
   * folder, nothing else: no path, no upload, nothing off-site. Answers, then restarts to carry it out.
   */
  function registerRestore(): void {
    const body = z.object({ name: z.string().max(80), parentPin: z.unknown().optional(), passphrase: z.string().max(1000).optional(), unprotected: z.boolean().optional() }).strict();
    app.post('/api/admin/backups/restore', { config: { admin: true } }, async (req): Promise<{ restore: BackupRestore }> => {
      const input = parse(body, req.body ?? {});
      if (busy()) throw httpError(409, 'busy', busy() === 'restore' ? 'A restore is already under way' : busyMessage('try again when it finishes'));
      if (restoresInLastDay(app.config.dataDir) >= RESTORES_PER_DAY) {
        throw httpError(429, 'rate_limited', `A household can restore ${RESTORES_PER_DAY} times in a day. Try again tomorrow, or ${cloud ? 'contact Homewick Cloud support' : 'restore it on the server: see docs/BACKUP.md'}.`);
      }
      const who = app.homewickAuth.confirmParent(req, input.parentPin);
      if (!BACKUP_NAME.test(input.name)) throw badRequest('Choose one of the backups listed in Settings → Backups.');
      // Claimed before the first await, so nothing else starts while the folder is being read.
      running = 'restore';
      let folder: string | null = null;
      try {
        const found = (await scanBackups(dir)).find((b) => b.name === input.name);
        if (!found?.verifiedAt) throw httpError(404, 'not_found', 'That backup isn’t in Settings → Backups any more. Choose another.');
        if (found.keyId && !input.passphrase?.trim()) throw httpError(400, 'passphrase_required', 'This backup is protected. Type its passphrase or its recovery key.');
        if (!found.keyId && input.unprotected !== true && wasProtected(db, input.name)) throw httpError(409, 'was_protected', NO_LONGER_PROTECTED);
        const known = (q.applied.all() as { id: string }[]).map((r) => r.id);
        const backup = path.join(dir, input.name);
        // A protected backup is decrypted now, beside the household's data, while there is somebody to type the passphrase.
        const opened = await openProtected(backup, app.config.dataDir, input.passphrase);
        if (opened && !opened.ok) throw opened.wrong ? httpError(403, 'wrong_passphrase', opened.message) : httpError(409, 'not_restorable', opened.message);
        folder = opened?.folder ?? null;
        const check = await checkRestorable(folder ?? backup, known, app.config.dataDir, who.id, folder !== null);
        if (!check.ok) throw httpError(409, 'not_restorable', check.message);
        if (restorePending()) throw httpError(409, 'busy', 'A restore is already under way');
        // Checking a backup takes a while: the admin's session, device and role are looked up again before staging.
        app.homewickAuth.checkStillAllowed(req);
        const restore = stageRestore(app.config.dataDir, input.name, who, folder);
        folder = null; // the next start's now
        // Stays in the data as it is now, which a restore that fails puts back. One that works is recorded in the restored data (app.ts).
        recordChange(req, 'restore-asked', `Asked to restore the backup ${input.name}`);
        app.log.warn(`${who.name} asked to restore ${input.name}; restarting to carry it out`);
        setTimeout(() => control.restart(), 500);
        return { restore };
      } finally {
        running = null;
        if (folder) await fsp.rm(folder, { recursive: true, force: true }).catch((err) => app.log.warn({ err }, "The decrypted copy of a backup couldn't be deleted"));
      }
    });
  }

  return control;
}
