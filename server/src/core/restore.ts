/**
 * Restoring a household from one of its own local backups, from Settings → Backups.
 *
 * Homewick Cloud has this where the host switched it on (HOMEWICK_CLOUD_RESTORE=1). A self-hosted household has it
 * when its owner says that Homewick is started again whenever it stops (HOMEWICK_RESTORE_IN_APP=1, set in
 * compose.yaml and deploy/homewick.service beside the restart policy). Without that it restores by hand
 * (core/restore-files.ts, docs/BACKUP.md), and Settings → Backups shows the commands.
 *
 * A restore cannot swap the database under a running server, so it happens in two halves:
 *
 *   1. Request (POST /api/admin/backups/restore, core/backup.ts): a signed-in admin names a backup from the
 *      backup folder and confirms with their PIN. The backup is verified, checked to be from this version
 *      of Homewick or an older one, and to contain the admin. A `pending.json` marker is written into
 *      `<DATA_DIR>/restore/` and the server exits (code 75), so the host restarts it.
 *      A backup protected with a passphrase needs that, or its recovery key, now: nobody is there at the next start.
 *      It is decrypted into `<DATA_DIR>/restore/opened-<id>/`, beside the household's own data and never on the
 *      backup disk, and from there on is an ordinary backup. The marker names that folder. Neither what was typed nor
 *      the key is ever written down. The folder goes once the restore has worked or failed, at the next start.
 *   2. Apply (`applyPendingRestore`, at the very start of the next start, before the database opens): the
 *      backup is verified again; the current database and files are MOVED into
 *      `<DATA_DIR>/restore/rollback-<id>/` (kept for 7 days; on Homewick Cloud only until the next restore); the
 *      backup is copied in and its database integrity-checked. Then the server opens it, runs migrations,
 *      and `finishRestore` copies back from the rollback what a restore must never change:
 *        - the Cloud licence and installation identity (licence_state, licence_tokens),
 *        - security configuration: trusted devices, wall displays and what they may read (a screen that would read more
 *          keeps its present layout, or is named in the result), open invites and PIN reset links,
 *          everyone's PIN and role (for people in both), the child-PIN rule and feed links,
 *        - the backup log itself, and whether and with which passphrase new backups are protected,
 *      and signs everyone out. Anything that fails part-way puts the previous data back (now, or at the
 *      next start if the server stopped part-way: `applying.json` marks that, and lists what was there before
 *      the first move, so the household's own files are never taken for the backup's: core/restore-undo.ts).
 *
 * Restore requests and their outcomes are kept in `<DATA_DIR>/restore/history.json`, outside the database,
 * so restoring an old copy does not reset the rate limit or forget a restore happened.
 *
 * Nothing here talks to Backblaze or any other off-site store: customers restore local backups only. The
 * host copies nightly backups off-site on its own schedule (docs/cloud/integration.md, "Backups").
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyBaseLogger } from 'fastify';
import { areasForPlace, planPanels, widgetForPanel, type BackupRestore, type DisplayDeviceConfig, type DisplayLayout, type DisplaySettings, type EmberConfig, type EmberSafetySettings, type HouseholdSettings, type ModuleKey, type SmartPermissions } from '@homewick/shared';
import { mergeConfig } from '../modules/assistant/ember-store.js';
import { migrations as gcalMigrations } from '../modules/gcal/store.js';
import { DEFAULT_PERMISSIONS } from '../modules/smarthome/store.js';
import { appVersion, backupDbFile, FILE_DIRS, formatBytes, freeBytes, listFiles, MANIFEST_BYTES, SPACE_MARGIN, verifyBackup, type Manifest } from './backup.js';
import { DamagedFile, decryptTo, ENC, headerDiffers, noteProtected, protectedNames, readBackupText, readProtectedHeader, readProtection, unlock, type Protection } from './backup-protection.js';
import { DB_FILE_NAME, LEGACY_DB_FILE_NAME } from './datafile.js';
import { cleanDisplayConfig, widensAreas } from './devices.js';
import { layoutPlan } from './layouts.js';
import { MODULE_KEYS } from './modules.js';
import { findLink, isMountError, OWN_DISK_STEPS, present, RestoreStuck, settle, undoMoves, writeNote, type Moved } from './restore-undo.js';
import { cleanDayLayouts, cleanDisplayPanels, cleanSchedule } from './settings.js';
import { compareVersions } from './upgrade.js';
import { newId, nowIso } from './util.js';

/** Restores one admin may start in any 24 hours, counted across the household. */
export const RESTORES_PER_DAY = 3;
/** How long the data replaced by a restore is kept (on Homewick Cloud the next restore also replaces it). */
export const ROLLBACK_KEEP_DAYS = 7;
/** The exit code that asks the host to start Homewick again to finish a restore. */
export const RESTART_EXIT_CODE = 75;
/** Folder names Homewick gives backups. Nothing else is accepted as a restore source. */
export const BACKUP_NAME = /^(homewick|hearth)-backup-\d{4}-\d{2}-\d{2}-\d{6}(-\d{1,3})?$/;

const HISTORY_KEEP = 50;
const DB_SIDE = ['-wal', '-shm', '-journal'];

/** Tables that say who and what may get in. Every restore keeps them as they are now (also core/restore-files.ts, by hand). */
export const ACCESS_TABLES = [
  'display_links',
  'devices',
  'auth_device_members',
  'invites',
  'discover_feed_tokens',
  // Wrong-PIN counts: a restore is not a way to get a fresh set of guesses.
  'auth_pin_limits',
] as const;

/** Stored where a PIN's hash would be, so that no PIN is right until a new one is set. */
const NO_PIN_MATCHES = 'none';

/** Tables copied back from the household as it was before the restore. */
const PRESERVED_TABLES = ['licence_state', 'licence_tokens', 'backup_settings', 'backup_runs', 'backup_restore_tests', ...ACCESS_TABLES] as const;

export const restoreRoot = (dataDir: string) => path.join(dataDir, 'restore');

interface Pending {
  id: string;
  backupName: string;
  requestedAt: string;
  requestedBy: { id: string; name: string };
  /** A protected backup: the folder in `restore/` that holds it decrypted. */
  opened?: string;
}
interface Applying extends Pending {
  rollback: string;
  startedAt: string;
  /** What there was before the first move, by its name in the rollback folder. Missing in one written by 0.9.11 or earlier. */
  had?: string[];
}

/* ───────────────────────────── State files ───────────────────────────── */

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function readHistory(dataDir: string): BackupRestore[] {
  const h = readJson<BackupRestore[]>(path.join(restoreRoot(dataDir), 'history.json'));
  return Array.isArray(h) ? h : [];
}

function saveHistory(dataDir: string, entry: BackupRestore): void {
  const list = readHistory(dataDir).filter((e) => e.id !== entry.id);
  list.unshift(entry);
  writeNote(path.join(restoreRoot(dataDir), 'history.json'), list.slice(0, HISTORY_KEEP));
}

export function pendingRestore(dataDir: string): Pending | null {
  const p = readJson<Pending>(path.join(restoreRoot(dataDir), 'pending.json'));
  return typeof p?.id === 'string' && typeof p.backupName === 'string' && typeof p.requestedBy?.name === 'string' ? p : null;
}

/** Restores requested in the 24 hours before `now`, whatever became of them. */
export function restoresInLastDay(dataDir: string, now: Date = new Date()): number {
  const since = now.getTime() - 24 * 3_600_000;
  return readHistory(dataDir).filter((e) => Date.parse(e.requestedAt) > since).length;
}

/** Record a restore request and leave the marker the next start acts on. `opened`: from openProtected. */
export function stageRestore(dataDir: string, backupName: string, by: { id: string; name: string }, opened: string | null = null): BackupRestore {
  if (!BACKUP_NAME.test(backupName)) throw new Error('not a backup name');
  const pending: Pending = { id: newId(), backupName, requestedAt: nowIso(), requestedBy: { id: by.id, name: by.name }, ...(opened && { opened: path.basename(opened) }) };
  const entry: BackupRestore = { id: pending.id, backupName, state: 'pending', requestedAt: pending.requestedAt, requestedBy: by.name, finishedAt: null, message: 'Homewick is restarting to restore this backup.' };
  saveHistory(dataDir, entry);
  writeNote(path.join(restoreRoot(dataDir), 'pending.json'), pending);
  return entry;
}

/* ───────────────────────────── Checks ───────────────────────────── */

export interface RestoreCheck {
  ok: boolean;
  /** Plain words, for the admin. */
  message: string;
  manifest?: Manifest;
}

const OPENED = 'opened-';

export type Opened = { ok: true; folder: string } | { ok: false; wrong?: boolean; message: string };

/**
 * Decrypt a protected backup into a folder of its own in `<DATA_DIR>/restore/`, with its passphrase or recovery key.
 * Null for an ordinary backup. When it can't be done nothing is left behind.
 */
export async function openProtected(backupPath: string, dataDir: string, typed: string | undefined): Promise<Opened | null> {
  let folder: string | null = null;
  try {
    const header = await readProtectedHeader(backupPath);
    if (!header) return null;
    const link = await findLink(backupPath);
    if (link) return { ok: false, message: `That backup has a link or a special file in it, so it isn't safe to restore: ${link}` };
    const key = typed?.trim() ? await unlock(header, typed) : null;
    if (!key) return { ok: false, wrong: true, message: "That isn't this backup's passphrase or recovery key. Nothing has been changed." };
    const files = (await listFiles(backupPath)).filter((f) => f.rel.endsWith(ENC));
    const room = await noRoom(dataDir, files.reduce((n, f) => n + f.bytes, 0));
    if (room) return { ok: false, message: room };

    folder = path.join(restoreRoot(dataDir), `${OPENED}${newId()}`);
    await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
    for (const f of files) {
      const rel = f.rel.slice(0, -ENC.length);
      if (rel !== DB_FILE_NAME && rel !== 'manifest.json' && !isDataFile(rel)) continue; // not one of Homewick's
      const to = path.join(folder, ...rel.split('/'));
      await fsp.mkdir(path.dirname(to), { recursive: true });
      await decryptTo(key, f.abs, to, rel, true); // the folder itself is private
    }
    // Settings → Backups listed it by what the header says, so that has to be what is inside.
    const manifest = JSON.parse(await readBackupText(path.join(folder, 'manifest.json'), MANIFEST_BYTES)) as Manifest;
    if (headerDiffers(header, manifest)) {
      await fsp.rm(folder, { recursive: true, force: true });
      return { ok: false, message: "That backup's date or type doesn't match what is inside it, so it may have been changed. Choose another backup." };
    }
    return { ok: true, folder };
  } catch (err) {
    if (folder) await fsp.rm(folder, { recursive: true, force: true });
    if (err instanceof DamagedFile) return { ok: false, message: `That backup is damaged, so it can't be restored: ${err.message}. Choose another backup.` };
    return { ok: false, message: `That backup can't be restored: ${why(err)}` };
  }
}

/** Decrypted copies of backups that no restore is waiting for. */
function clearOpened(dataDir: string): void {
  const root = restoreRoot(dataDir);
  if (!present(root)) return;
  for (const name of fs.readdirSync(root)) if (name.startsWith(OPENED)) fs.rmSync(path.join(root, name), { recursive: true, force: true });
}

/** What to say when `need` bytes do not fit beside the data there is now; null when they do. */
async function noRoom(dataDir: string, need: number): Promise<string | null> {
  const free = freeBytes(dataDir);
  if (free === null || need + SPACE_MARGIN <= free) return null;
  const kept = (await Promise.all((await rollbacks(dataDir)).map((r) => listFiles(r.full)))).flat().reduce((n, f) => n + f.bytes, 0);
  return (
    `There isn't room to restore that backup beside the data that is there now: it needs about ${formatBytes(need)} and only ${formatBytes(Math.max(0, free - SPACE_MARGIN))} can be used.` +
    (kept ? ` Data replaced by earlier restores takes up ${formatBytes(kept)}. It is in the restore folder inside the data folder, and is deleted after ${ROLLBACK_KEEP_DAYS} days.` : '')
  );
}

/**
 * A restored database holds tables and indexes, and whatever else the migrations themselves make, word for word.
 * These are the names of anything more. A test checks that a new household's database has none.
 */
export function unknownSchema(db: Database.Database): string[] {
  const rows = db
    .prepare(
      `SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND sql != ''
         AND NOT (type = 'table' AND sql LIKE 'CREATE TABLE %')
         AND NOT (type = 'index' AND (sql LIKE 'CREATE INDEX %' OR sql LIKE 'CREATE UNIQUE INDEX %'))`,
    )
    .all() as { name: string; sql: string }[];
  return rows.filter((r) => !gcalMigrations.some((m) => m.sql.includes(r.sql))).map((r) => r.name);
}

export const NOT_ONLY_DATA = "That backup's database holds something Homewick never puts there, so it isn't safe to restore.";

/**
 * Can this backup be restored by this server? It must verify, hold nothing but plain files where Homewick keeps
 * them, come from this version of Homewick or an older one (no migration this server does not know), fit on the disk
 * beside the data there is now (`dataDir`), which must be all on one disk, and, when `memberId` is given, contain that person, so whoever restores
 * can still sign in afterwards with the PIN they have now. `opened`: it is a decrypted copy, which has its room already.
 */
export async function checkRestorable(backupPath: string, knownMigrations: Iterable<string>, dataDir: string, memberId?: string, opened = false): Promise<RestoreCheck> {
  const apart = FILE_DIRS.find((d) => onOwnDisk(dataDir, d));
  if (apart) return { ok: false, message: `The ${apart} folder is on a disk of its own, so a backup can't be restored from here. ${OWN_DISK_STEPS}` };
  const verified = await verifyBackup(backupPath);
  if (!verified.ok) return { ok: false, message: `That backup didn't check out, so it can't be restored: ${verified.problems.slice(0, 3).join('; ')}` };
  try {
    const manifest = JSON.parse(await readBackupText(path.join(backupPath, 'manifest.json'), MANIFEST_BYTES)) as Manifest;
    const link = await findLink(backupPath);
    if (link) return { ok: false, message: `That backup has a link or a special file in it, so it isn't safe to restore: ${link}` };
    const odd = manifest.files.find((f) => !isDataFile(f.path));
    if (odd) return { ok: false, message: `That backup lists a file that isn't a photo or a document, so it isn't safe to restore: ${odd.path}` };

    const copy = new Database(path.join(backupPath, backupDbFile(manifest)), { readonly: true, fileMustExist: true });
    try {
      if (unknownSchema(copy).length) return { ok: false, message: NOT_ONLY_DATA };
      // What the database itself says counts, not only what the manifest says about it.
      const known = new Set(knownMigrations);
      const applied = (copy.prepare('SELECT id FROM _migrations').all() as { id: string }[]).map((r) => r.id);
      const unknown = [...manifest.migrations, ...applied].filter((id) => !known.has(id));
      if (unknown.length || (compareVersions(manifest.appVersion, appVersion()) ?? 0) > 0) {
        return { ok: false, message: `That backup was made by a newer Homewick (${manifest.appVersion}) than this one (${appVersion()}), so it can't be restored here.` };
      }
      if (memberId && !copy.prepare('SELECT 1 FROM members WHERE id = ?').get(memberId)) {
        return { ok: false, message: "You weren't in the household when that backup was made, so you couldn't sign in after restoring it. Ask another admin who was, or choose a newer backup." };
      }
    } finally {
      copy.close();
    }

    const room = opened ? null : await noRoom(dataDir, manifest.database.bytes + manifest.files.reduce((n, f) => n + f.bytes, 0));
    if (room) return { ok: false, message: room };
    return { ok: true, message: 'Ready to restore', manifest };
  } catch (err) {
    return { ok: false, message: `That backup can't be read (${(err as Error).message.slice(0, 120)}).` };
  }
}

/**
 * Is this folder of the household's on another disk than the data folder: mounted there, or a link to one? Then it
 * can't be moved aside and back by renaming. (One mounted from the same disk is only found when moving it fails.)
 */
const onOwnDisk = (dataDir: string, dir: string): boolean =>
  present(path.join(dataDir, dir)) && fs.statSync(path.join(dataDir, dir), { throwIfNoEntry: false })?.dev !== fs.statSync(dataDir).dev;

/** A file inside one of the household's own folders, written plainly: no "..", nothing absolute. */
const isDataFile = (rel: string): boolean => {
  const parts = rel.split('/');
  return parts.length > 1 && (FILE_DIRS as readonly string[]).includes(parts[0]!) && parts.every((p) => p !== '' && p !== '.' && p !== '..');
};

/* ───────────────────────────── Moving files ───────────────────────────── */

/** The household's own data: the database (and its side files) and the photo and document folders. */
function dataPaths(dataDir: string, dbFile: string, savedDb: string = DB_FILE_NAME): { live: string; name: string }[] {
  return [
    { live: dbFile, name: savedDb },
    ...DB_SIDE.map((s) => ({ live: `${dbFile}${s}`, name: `${savedDb}${s}` })),
    ...FILE_DIRS.map((d) => ({ live: path.join(dataDir, d), name: d })),
  ];
}

/** The database in a rollback folder: homewick.db, or hearth.db when the restore was started before the rename. */
const rollbackDb = (rollback: string): string => (present(path.join(rollback, LEGACY_DB_FILE_NAME)) && !present(path.join(rollback, DB_FILE_NAME)) ? LEGACY_DB_FILE_NAME : DB_FILE_NAME);

/** Put the data moved aside back in place. Throws RestoreStuck, leaving everything where it is, if the database is nowhere to be found. */
function putBack(dataDir: string, dbFile: string, rollback: string, had?: string[]): void {
  const items: Moved[] = dataPaths(dataDir, dbFile, rollbackDb(rollback)).map((p) => ({ live: p.live, saved: path.join(rollback, p.name), had: true }));
  if (had) for (const i of items) i.had = had.includes(path.basename(i.saved));
  // Started by 0.9.11 or earlier, which kept no list. It copied the backup in only once everything was moved, so
  // with a database in both places, what is not in the rollback folder was not there before.
  else if (present(items[0]!.saved) && present(dbFile)) for (const i of items) i.had = present(i.saved);
  if (items[0]!.had && !present(items[0]!.saved) && !present(dbFile)) {
    throw new RestoreStuck(
      `A restore stopped part-way and the household's database is in neither ${dataDir} nor ${rollback}. Homewick has changed nothing and won't start, ` +
        'because it would look like a new household. Restore a backup by hand: see "Restoring a built-in backup" in docs/BACKUP.md.',
    );
  }
  undoMoves(items);
}

/** The folders of data that restores replaced, newest first. */
async function rollbacks(dataDir: string): Promise<{ full: string; at: number }[]> {
  const root = restoreRoot(dataDir);
  const found: { full: string; at: number }[] = [];
  for (const name of await fsp.readdir(root).catch(() => [] as string[])) {
    if (!name.startsWith('rollback-')) continue;
    const st = await fsp.stat(path.join(root, name)).catch(() => null);
    if (st) found.push({ full: path.join(root, name), at: st.mtimeMs });
  }
  return found.sort((a, b) => b.at - a.at);
}

/**
 * Old rollback folders: kept for ROLLBACK_KEEP_DAYS and, on Homewick Cloud (`newestOnly`), only the newest. Done at
 * start and every few minutes (core/backup.ts), never while a restore is asked for or under way.
 */
export async function clearOldRollbacks(dataDir: string, newestOnly: boolean, now = Date.now()): Promise<void> {
  for (const [i, r] of (await rollbacks(dataDir)).entries()) {
    if ((newestOnly && i > 0) || now - r.at > ROLLBACK_KEEP_DAYS * 86_400_000) await fsp.rm(r.full, { recursive: true, force: true }).catch(() => undefined);
  }
}

/* ───────────────────────────── Applying, at start ───────────────────────────── */

export interface AppliedRestore {
  id: string;
  backupName: string;
  requestedAt: string;
  requestedBy: { id: string; name: string };
  rollback: string;
  had: string[];
  dataDir: string;
  dbFile: string;
  cloud: boolean;
}

type Log = Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;

export interface ApplyOptions {
  dataDir: string;
  dbFile: string;
  backupDir: string;
  knownMigrations: string[];
  /** A Homewick Cloud household: only the newest rollback is kept, and messages are worded for it. */
  cloud: boolean;
  /** Whether this server restores from Settings → Backups. If not, a request left behind is dropped. */
  enabled: boolean;
  log: Log;
}

/** Record what became of a restore. A disk too full to write it down must not keep Homewick from starting. */
function finish(dataDir: string, p: Pending, state: BackupRestore['state'], message: string, log: Log): void {
  try {
    saveHistory(dataDir, { id: p.id, backupName: p.backupName, state, requestedAt: p.requestedAt, requestedBy: p.requestedBy.name, finishedAt: nowIso(), message });
  } catch (err) {
    log.error({ err }, `The outcome of a restore couldn't be recorded: ${message}`);
  }
}

/** Why a restore failed, in plain words where they are known. */
function why(err: unknown): string {
  const { code, message } = err as NodeJS.ErrnoException;
  if (code === 'ENOSPC') return 'the disk is full.';
  if (isMountError(err)) return `part of the data folder is a disk or folder of its own. ${OWN_DISK_STEPS}`;
  return message.slice(0, 200);
}

/**
 * The very first thing at start, on every server and whatever its settings: after a restore that stopped part-way
 * (a power cut, or the restored copy would not start), put the household's previous data back. Until that is done
 * the data folder can look empty. Throws, changing nothing, when it can't be sure where the household's data is.
 */
export function undoInterruptedRestore(dataDir: string, dbFile: string, log: Log): void {
  const root = restoreRoot(dataDir);
  const note = path.join(root, 'applying.json');
  if (dbFile === ':memory:' || !present(note)) return;
  const interrupted = readJson<Applying>(note);
  const folder = path.basename(String(interrupted?.rollback ?? ''));
  if (!interrupted || !/^rollback-[\w-]+$/.test(folder)) {
    throw new RestoreStuck(
      `A restore stopped part-way and its record, ${note}, can't be read. Homewick has changed nothing and won't start. ` +
        `The household's own data is in ${dataDir} or in a rollback folder in ${root}. See "If a restore stops part-way" in docs/BACKUP.md.`,
    );
  }
  log.warn(`A restore of ${interrupted.backupName} didn't finish; putting the household's previous data back.`);
  // By its name, not its full path: the data folder may have been moved since.
  const rollback = path.join(root, folder);
  putBack(dataDir, dbFile, rollback, interrupted.had);
  closeRestore(dataDir, rollback);
  finish(dataDir, interrupted, 'failed', "The restore didn't finish, so the household was put back as it was before. Nothing was lost.", log);
}

/** The previous data is back in place: the empty rollback folder and the note that a restore is under way go. */
function closeRestore(dataDir: string, rollback: string): void {
  settle(dataDir);
  fs.rmSync(path.join(restoreRoot(dataDir), 'applying.json'), { force: true });
  try {
    fs.rmSync(rollback, { recursive: true, force: true });
  } catch {
    /* tidied up with the old ones later */
  }
}

/**
 * Before the database opens: carry out a requested restore. Returns what was restored (for `finishRestore` once
 * migrations have run), or null. A restore that cannot be done is recorded as failed and Homewick starts on the data
 * it had; it only throws when that data could not be put back, and then the next start tries again.
 */
export async function applyPendingRestore(opts: ApplyOptions): Promise<AppliedRestore | null> {
  if (opts.dbFile === ':memory:') return null;
  try {
    return await applyRestore(opts);
  } finally {
    try {
      clearOpened(opts.dataDir);
    } catch (err) {
      opts.log.warn({ err }, "The decrypted copy of a backup couldn't be deleted; Homewick tries again when it next starts");
    }
  }
}

async function applyRestore(opts: ApplyOptions): Promise<AppliedRestore | null> {
  const { dataDir, dbFile, log } = opts;
  const root = restoreRoot(dataDir);

  await clearOldRollbacks(dataDir, opts.cloud).catch(() => undefined);

  const pending = pendingRestore(dataDir);
  if (!pending) {
    // The request is taken away before the backup is checked, so that it can't keep Homewick from starting. If the
    // power went during that check, or the request can't be read, nothing had been moved: say so.
    for (const e of readHistory(dataDir).filter((r) => r.state === 'pending')) {
      try {
        saveHistory(dataDir, { ...e, state: 'failed', finishedAt: nowIso(), message: 'Homewick stopped before the restore began, so nothing was changed. You can try again.' });
      } catch (err) {
        log.error({ err }, "The outcome of a restore couldn't be recorded");
      }
    }
    return null;
  }
  fs.rmSync(path.join(root, 'pending.json'), { force: true });

  if (!opts.enabled) {
    finish(dataDir, pending, 'failed', "Restoring from Settings → Backups isn't switched on for this server.", log);
    return null;
  }
  if (!BACKUP_NAME.test(pending.backupName)) {
    finish(dataDir, pending, 'failed', 'That is not a backup Homewick made.', log);
    return null;
  }
  const opened = pending.opened !== undefined;
  if (opened && !/^opened-[\w-]+$/.test(String(pending.opened))) {
    finish(dataDir, pending, 'failed', "The request to restore can't be read, so nothing was changed. You can try again.", log);
    return null;
  }
  const source = opened ? path.join(root, pending.opened!) : path.join(opts.backupDir, pending.backupName);
  const check = await checkRestorable(source, opts.knownMigrations, dataDir, undefined, opened);
  if (!check.ok || !check.manifest) {
    log.warn(`Restore of ${pending.backupName} refused: ${check.message}`);
    finish(dataDir, pending, 'failed', check.message, log);
    return null;
  }

  // Move the current data aside (kept as the rollback), then copy the backup in. A decrypted copy is only wanted once, and
  // is on this disk already, so it is moved in.
  const bring = opened ? fsp.rename : fsp.copyFile;
  const rollback = path.join(root, `rollback-${pending.id}`);
  const paths = dataPaths(dataDir, dbFile).filter((p) => present(p.live));
  const had = paths.map((p) => p.name);
  const applying: Applying = { ...pending, rollback, startedAt: nowIso(), had };
  writeNote(path.join(root, 'applying.json'), applying);
  try {
    // Renames only: each item is always whole, in one place or the other.
    fs.mkdirSync(rollback, { recursive: true, mode: 0o700 });
    for (const p of paths) fs.renameSync(p.live, path.join(rollback, p.name));
    await bring(path.join(source, backupDbFile(check.manifest)), dbFile);
    for (const f of check.manifest.files) {
      const dest = path.join(dataDir, ...f.path.split('/'));
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await bring(path.join(source, ...f.path.split('/')), dest);
    }
    for (const d of FILE_DIRS) await fsp.mkdir(path.join(dataDir, d), { recursive: true });
    const copy = new Database(dbFile, { fileMustExist: true });
    try {
      const integrity = copy.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') throw new Error('the restored database failed its integrity check');
      // Looked at again in the copy that will be opened, before anything is written to it.
      if (unknownSchema(copy).length) throw new Error(NOT_ONLY_DATA);
    } finally {
      copy.close();
    }
    settle(dataDir);
  } catch (err) {
    log.error({ err }, `Restore of ${pending.backupName} failed; putting the previous data back`);
    putBack(dataDir, dbFile, rollback, had);
    closeRestore(dataDir, rollback);
    finish(dataDir, pending, 'failed', `The restore couldn't be completed, so the household was put back as it was: ${why(err)}`, log);
    return null;
  }
  log.info(`Restoring ${pending.backupName}; the previous data is kept in ${rollback}`);
  return { id: pending.id, backupName: pending.backupName, requestedAt: pending.requestedAt, requestedBy: pending.requestedBy, rollback, had, dataDir, dbFile, cloud: opts.cloud };
}

/** After a restore that could not be finished (the restored copy would not update or start): put the previous data back. */
export function revertRestore(applied: AppliedRestore, reason: string, log: Log): void {
  putBack(applied.dataDir, applied.dbFile, applied.rollback, applied.had);
  closeRestore(applied.dataDir, applied.rollback);
  finish(applied.dataDir, applied, 'failed', `The restore couldn't be completed, so the household was put back as it was: ${reason.slice(0, 200)}`, log);
}

/**
 * How the household's backups were protected until this restore, which is how they go on being protected. For the backup
 * that is made before an older restored database is updated: that database still has the setting from when it was backed up.
 */
export function protectionBefore(applied: AppliedRestore): Protection | null {
  const db = new Database(path.join(applied.rollback, rollbackDb(applied.rollback)), { fileMustExist: true });
  try {
    return readProtection(db);
  } finally {
    db.close();
  }
}

/** The id of the key this database protects backups with. A setting that can't be read is as good as none here. */
function keyIdIn(db: Database.Database): string | null {
  try {
    return readProtection(db)?.id ?? null;
  } catch {
    return null;
  }
}

const columns = (db: Database.Database, schema: 'main' | 'prev', table: string): string[] =>
  (db.prepare(`SELECT name FROM pragma_table_info(?, ?)`).all(table, schema) as { name: string }[]).map((c) => c.name);

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Someone whose role is a child's on one side of a restore and a grown-up's on the other. `child`: a child now. */
interface Switched {
  id: string;
  child: number;
  /** In the backup: whether they had a PIN or were signed in. */
  used: number;
}

/** Where areas note that someone was a grown-up before being made a child: the table and its date. */
const CHILD_NOTES = [
  ['location_own_say', 'created_at'],
  ['assistant_kept_private', 'until'],
  ['discover_kept_private', 'until'],
  ['occasions_wishlist_own_say', 'created_at'],
] as const;

/**
 * Roles are as they are now, so what a change between grown-up and child closed stays closed in the restored data:
 * each area's note of it comes over as it is now. Someone who is a child now but a grown-up in the backup gets a
 * grown-up's own say only if they are a former grown-up (core/auth.ts). Where the household being replaced has no
 * history of them at all, that is decided from the backup: a grown-up with a PIN or signed in there. Within
 * keepAccess, with `prev` attached.
 */
function keepRoleChanges(db: Database.Database, switched: Switched[]): void {
  const has = (schema: 'main' | 'prev', table: string) => columns(db, schema, table).length > 0;
  const now = nowIso();
  const made = switched.filter((s) => s.child).map((s) => s.id);
  // A database a restore by hand leaves as an older release made it has no history of roles.
  const history = columns(db, 'main', 'members').includes('grown_up_since') ? db.prepare('SELECT was_grown_up_at AS was, grown_up_since AS since FROM main.members WHERE id = ?') : null;
  const former = switched
    .filter((s) => {
      if (!s.child) return false;
      const h = (history?.get(s.id) ?? { was: null, since: null }) as { was: string | null; since: string | null };
      return h.was !== null || (h.since === null && s.used === 1);
    })
    .map((s) => s.id);
  /** Nobody who was a child here before being a grown-up: everything made before now is from that time. */
  const always = columns(db, 'main', 'member_grown_up_times').length ? db.prepare("SELECT 1 FROM main.member_grown_up_times WHERE member_id = ? AND since = ''") : null;
  const fromStart = (id: string): boolean => ((history?.get(id) as { since: string | null } | undefined)?.since ?? null) === null || always?.get(id) !== undefined;

  // Location sharing agreed under another role does not come back, nor does the position.
  const stop = new Set(switched.map((s) => s.id));
  if (has('main', 'location_own_say') && has('prev', 'location_own_say')) {
    const since = db.prepare('SELECT member_id AS id FROM prev.location_own_say WHERE member_id IN (SELECT id FROM main.members) AND member_id NOT IN (SELECT member_id FROM main.location_own_say)').all();
    for (const r of since as { id: string }[]) stop.add(r.id);
  }
  // The times each person was a grown-up: those of the household being replaced join those of the backup.
  if (has('main', 'member_grown_up_times') && has('prev', 'member_grown_up_times')) {
    const since = db.prepare('SELECT member_id AS id FROM (SELECT member_id, since, until FROM prev.member_grown_up_times EXCEPT SELECT member_id, since, until FROM main.member_grown_up_times) WHERE member_id IN (SELECT id FROM main.members)').all();
    for (const r of since as { id: string }[]) stop.add(r.id);
    db.exec('INSERT OR IGNORE INTO main.member_grown_up_times (member_id, since, until) SELECT member_id, since, until FROM prev.member_grown_up_times WHERE member_id IN (SELECT id FROM main.members)');
  }
  for (const id of stop) {
    if (has('main', 'location_prefs')) db.prepare('UPDATE main.location_prefs SET sharing = 0 WHERE member_id = ?').run(id);
    if (has('main', 'location_last')) db.prepare('DELETE FROM main.location_last WHERE member_id = ?').run(id);
  }

  for (const [table, date] of CHILD_NOTES) {
    if (!has('main', table)) continue;
    if (has('prev', table)) db.exec(`INSERT OR REPLACE INTO main.${table} (member_id, ${date}) SELECT member_id, ${date} FROM prev.${table} WHERE member_id IN (SELECT id FROM main.members)`);
    const add = db.prepare(`INSERT OR IGNORE INTO main.${table} (member_id, ${date}) VALUES (?, ?)`);
    // Chats and what was learned from before a change are kept back only for someone who was a grown-up from the start
    // (otherwise the grown-up times say what is); the rest are a former grown-up's own say.
    const ids = table === 'discover_kept_private' ? made.filter(fromStart) : table === 'assistant_kept_private' ? former.filter(fromStart) : former;
    for (const id of ids) add.run(id, now);
  }

  // Medicines kept private: those that are now, and a grown-up's in the backup for a former grown-up.
  if (columns(db, 'main', 'medicines_people').includes('kept_private')) {
    const theirs = db.prepare('SELECT 1 FROM main.medicines WHERE member_id = ?');
    const ids = new Set(former.filter((id) => fromStart(id) && theirs.get(id)));
    if (columns(db, 'prev', 'medicines_people').includes('kept_private')) {
      const kept = db.prepare('SELECT member_id AS id FROM prev.medicines_people WHERE kept_private = 1 AND member_id IN (SELECT id FROM main.members)').all();
      for (const r of kept as { id: string }[]) ids.add(r.id);
    }
    const keep = db.prepare('INSERT INTO main.medicines_people (member_id, kept_private, updated_at) VALUES (?, 1, ?) ON CONFLICT(member_id) DO UPDATE SET kept_private = 1');
    for (const id of ids) keep.run(id, now);
  }

  // Smart home: who keeps their own say over which Home Assistant person they are (a list under one key).
  if (has('main', 'smarthome_kv')) {
    const list = (schema: 'main' | 'prev'): string[] => {
      if (!has(schema, 'smarthome_kv')) return [];
      const row = db.prepare(`SELECT value FROM ${schema}.smarthome_kv WHERE key = 'formerGrownUps'`).get() as { value: string } | undefined;
      try {
        const ids = JSON.parse(row?.value ?? '[]') as unknown;
        return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
      } catch {
        return [];
      }
    };
    const ids = [...new Set([...list('main'), ...list('prev'), ...former])];
    if (ids.length) {
      db.prepare("INSERT INTO main.smarthome_kv (key, value, updated_at) VALUES ('formerGrownUps', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(
        JSON.stringify(ids),
        now,
      );
    }
  }
}

const parsed = <T>(value: string | undefined, otherwise: T): T => {
  try {
    return (JSON.parse(value ?? 'null') as T | null) ?? otherwise;
  } catch {
    return otherwise;
  }
};

/** Someone who is in the restored data and in the household it replaces, with their role there. */
interface Here {
  id: string;
  role: string;
}

/** The table is in both, with this column if one is named. */
const inBoth = (db: Database.Database, table: string, column?: string): boolean =>
  (['main', 'prev'] as const).every((s) => {
    const all = columns(db, s, table);
    return column ? all.includes(column) : all.length > 0;
  });

/**
 * Smart home: a child or a wall display is given nothing it does not have now, and what children and displays may do
 * at all is never more than it is now.
 */
function keepSmartHomeLimits(db: Database.Database, here: Here[]): void {
  // With nobody in both, the other household's choices say nothing about this one's.
  if (!here.length) return;
  if (inBoth(db, 'smarthome_access')) {
    const narrow = (which: string, ...args: string[]) =>
      db
        .prepare(
          `DELETE FROM main.smarthome_access WHERE ${which} AND NOT EXISTS
             (SELECT 1 FROM prev.smarthome_access p WHERE p.subject = smarthome_access.subject AND p.thing_id = smarthome_access.thing_id)`,
        )
        .run(...args);
    for (const { id } of here) narrow('subject = ?', `member:${id}`);
    narrow("subject LIKE 'display:%'");
  }
  if (!inBoth(db, 'smarthome_kv')) return;
  const read = (schema: 'main' | 'prev'): SmartPermissions => {
    const row = db.prepare(`SELECT value FROM ${schema}.smarthome_kv WHERE key = 'permissions'`).get() as { value: string } | undefined;
    return { ...DEFAULT_PERMISSIONS(), ...parsed<Partial<SmartPermissions>>(row?.value, {}) };
  };
  /** The one of two that allows less, by its place in `order` (least first). */
  const less = <T>(order: readonly T[], a: T, b: T): T => (order.indexOf(a) <= order.indexOf(b) ? a : b);
  const then = read('main');
  const now = read('prev');
  const next: SmartPermissions = { children: less(['none', 'lights', 'lights_heating'], then.children, now.children), display: less(['view', 'lights_scenes'], then.display, now.display) };
  if (next.children === then.children && next.display === then.display) return;
  db.prepare("INSERT INTO main.smarthome_kv (key, value, updated_at) VALUES ('permissions', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(
    JSON.stringify(next),
    nowIso(),
  );
}

interface EmberAccessNow {
  enabled: number;
  groups: string | null;
  local_only: number;
}

/**
 * Ember: who it has been switched off for, and what it has been kept from, stays so: each person's access and limits,
 * the household's switches and safety settings, and AI services removed or switched off.
 */
function keepEmberLimits(db: Database.Database, here: Here[]): void {
  // A child uses Ember only with a parent's approval.
  if (inBoth(db, 'ember_member_access', 'approved_by')) {
    const approved = db.prepare('SELECT 1 FROM prev.ember_member_access WHERE member_id = ? AND enabled = 1 AND approved_by IS NOT NULL');
    for (const { id, role } of here) {
      if (role === 'child' && !approved.get(id)) db.prepare('UPDATE main.ember_member_access SET enabled = 0, approved_by = NULL, approved_at = NULL WHERE member_id = ?').run(id);
    }
  }
  if (inBoth(db, 'ember_member_access', 'local_only')) {
    const read = (schema: 'main' | 'prev', id: string) => db.prepare(`SELECT enabled, groups, local_only FROM ${schema}.ember_member_access WHERE member_id = ?`).get(id) as EmberAccessNow | undefined;
    for (const { id, role } of here) {
      const now = read('prev', id);
      if (!now || (now.enabled && !now.local_only && now.groups === null)) continue;
      const then = read('main', id);
      if (!then) {
        db.prepare('INSERT INTO main.ember_member_access (member_id, enabled, groups, local_only, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, now.enabled && role !== 'child' ? 1 : 0, now.groups, now.local_only, nowIso());
        continue;
      }
      if (!now.enabled) db.prepare('UPDATE main.ember_member_access SET enabled = 0, approved_by = NULL, approved_at = NULL WHERE member_id = ?').run(id);
      if (now.local_only) db.prepare('UPDATE main.ember_member_access SET local_only = 1 WHERE member_id = ?').run(id);
      if (now.groups !== null) {
        const allowed = parsed<string[]>(now.groups, []);
        const groups = then.groups === null ? allowed : parsed<string[]>(then.groups, []).filter((g) => allowed.includes(g));
        db.prepare('UPDATE main.ember_member_access SET groups = ? WHERE member_id = ?').run(JSON.stringify(groups), id);
      }
    }
  }
  // With nobody in both, the other household's choices say nothing about this one's.
  if (!here.length) return;
  // An AI service that is not switched on now is not switched on by a restore.
  if (inBoth(db, 'ember_providers')) db.exec('UPDATE main.ember_providers SET enabled = 0 WHERE id NOT IN (SELECT id FROM prev.ember_providers WHERE enabled = 1)');
  if (inBoth(db, 'ember_rules')) db.exec('INSERT OR IGNORE INTO main.ember_rules (id, kind, scope, text, created_by, created_at) SELECT id, kind, scope, text, created_by, created_at FROM prev.ember_rules');
  if (!inBoth(db, 'ember_settings')) return;
  const value = (schema: 'main' | 'prev', key: string) => (db.prepare(`SELECT value FROM ${schema}.ember_settings WHERE key = ?`).get(key) as { value: string } | undefined)?.value;
  const put = db.prepare('INSERT INTO main.ember_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

  // Extra safety restrictions added since stay.
  const safety = parsed<Partial<EmberSafetySettings> | null>(value('prev', 'safety'), null);
  if (safety) {
    const then = parsed<Partial<EmberSafetySettings>>(value('main', 'safety'), {});
    const both = (key: keyof EmberSafetySettings) => [...new Set([...(then[key] ?? []), ...(safety[key] ?? [])])];
    put.run('safety', JSON.stringify({ ...then, childRestricted: both('childRestricted'), householdRestricted: both('householdRestricted') }));
  }

  const current = parsed<Partial<EmberConfig> | null>(value('prev', 'config'), null);
  const restored = parsed<Partial<EmberConfig> | null>(value('main', 'config'), null);
  if (!current || !restored) return;
  const now = mergeConfig(current);
  const then = mergeConfig(restored);
  const next: EmberConfig = {
    ...then,
    enabled: then.enabled && now.enabled,
    access: { ...then.access, adultsByDefault: then.access.adultsByDefault && now.access.adultsByDefault },
    privacy: {
      ...then.privacy,
      allowCloud: then.privacy.allowCloud && now.privacy.allowCloud,
      memory: then.privacy.memory && now.privacy.memory,
      dietaryOptIn: then.privacy.dietaryOptIn && now.privacy.dietaryOptIn,
    },
    tools: { money: then.tools.money && now.tools.money, smarthome: then.tools.smarthome && now.tools.smarthome, disabled: [...new Set([...then.tools.disabled, ...now.tools.disabled])] },
    safeguarding: {
      providerModeration: then.safeguarding.providerModeration || now.safeguarding.providerModeration,
      moderationProviderId: now.safeguarding.providerModeration ? now.safeguarding.moderationProviderId : then.safeguarding.moderationProviderId,
      requireModerationForChildren: then.safeguarding.requireModerationForChildren || now.safeguarding.requireModerationForChildren,
    },
  };
  if (JSON.stringify(next) !== JSON.stringify(then)) put.run('config', JSON.stringify(next));
}

interface GoogleAccountRow {
  id: string;
  member_id: string;
  email: string;
  refresh_token: string;
  access_token: string | null;
  access_expires_at: number;
  needs_reconnect: number;
  send_to_google?: number;
}
interface GoogleLinkRow {
  id: string;
  google_calendar_id: string;
  direction: string;
  push_target: number;
  push_family: number;
}

/**
 * Google Calendar: a connection that has been disconnected or moved to another account since waits to be connected
 * again, and nothing is brought in or sent until then. A connection to the same account carries on as it is now:
 * its tokens, sending to Google only if that is still on, and only the calendars still chosen.
 */
function keepGoogleChoices(db: Database.Database, here: Here[]): void {
  if (!here.length || !inBoth(db, 'gcal_accounts') || !inBoth(db, 'gcal_links')) return;
  const sends = inBoth(db, 'gcal_accounts', 'send_to_google');
  let unticked = false;
  for (const a of db.prepare('SELECT * FROM main.gcal_accounts').all() as GoogleAccountRow[]) {
    const now = db.prepare('SELECT * FROM prev.gcal_accounts WHERE member_id = ?').get(a.member_id) as GoogleAccountRow | undefined;
    if (!now || (a.email && now.email && a.email.toLowerCase() !== now.email.toLowerCase())) {
      db.prepare("UPDATE main.gcal_accounts SET refresh_token = '', access_token = NULL, access_expires_at = 0, needs_reconnect = 1 WHERE id = ?").run(a.id);
      if (sends) db.prepare('UPDATE main.gcal_accounts SET send_to_google = 0 WHERE id = ?').run(a.id);
      continue;
    }
    db.prepare('UPDATE main.gcal_accounts SET refresh_token = ?, access_token = ?, access_expires_at = ?, needs_reconnect = ? WHERE id = ?').run(
      now.refresh_token,
      now.access_token,
      now.access_expires_at,
      now.needs_reconnect,
      a.id,
    );
    if (sends && now.send_to_google !== 1) db.prepare('UPDATE main.gcal_accounts SET send_to_google = 0 WHERE id = ?').run(a.id);
    const chosen = new Map((db.prepare('SELECT * FROM prev.gcal_links WHERE account_id = ?').all(now.id) as GoogleLinkRow[]).map((l) => [l.google_calendar_id, l]));
    for (const link of db.prepare('SELECT * FROM main.gcal_links WHERE account_id = ?').all(a.id) as GoogleLinkRow[]) {
      const as = chosen.get(link.google_calendar_id);
      if (as) {
        db.prepare('UPDATE main.gcal_links SET direction = ?, push_target = ?, push_family = ? WHERE id = ?').run(
          as.direction === 'import-only' ? as.direction : link.direction,
          Math.min(link.push_target, as.push_target),
          Math.min(link.push_family, as.push_family),
          link.id,
        );
        continue;
      }
      for (const table of ['gcal_event_links', 'gcal_deleted_links']) if (columns(db, 'main', table).length) db.prepare(`DELETE FROM main.${table} WHERE link_id = ?`).run(link.id);
      db.prepare('DELETE FROM main.gcal_links WHERE id = ?').run(link.id);
      unticked = true;
    }
  }
  // As when a calendar is unticked: the events that came from it stay, as ordinary events.
  if (unticked) db.exec("UPDATE main.calendar_events SET source = 'local' WHERE source = 'feed' AND feed_id IS NULL AND id NOT IN (SELECT event_id FROM main.gcal_event_links)");
}

/**
 * What has been switched off or withdrawn stays so: for each person who is in both, location sharing, showing whether
 * they are home, consents and what a child or a wall display may use are never more on in the restored data than they
 * are now. Who receives a location is as it is now. People who are not here now stay as in the backup. Within a
 * transaction, with `prev` attached.
 */
function keepWithdrawals(db: Database.Database): void {
  const has = (table: string, column?: string) => inBoth(db, table, column);
  const here = db.prepare('SELECT m.id, p.role FROM main.members m JOIN prev.members p ON p.id = m.id').all() as Here[];
  keepSmartHomeLimits(db, here);
  keepEmberLimits(db, here);
  keepGoogleChoices(db, here);

  // A file taken back from the children stays taken back.
  if (has('attachments', 'children_can_see')) db.exec('UPDATE main.attachments SET children_can_see = 0 WHERE id IN (SELECT id FROM prev.attachments WHERE children_can_see = 0)');
  // A child's say in their own medicines, and names in medicine reminders.
  for (const column of ['child_may_log', 'show_names']) {
    if (!has('medicines_people', column)) continue;
    for (const { id } of here) {
      if (!db.prepare(`SELECT 1 FROM prev.medicines_people WHERE member_id = ? AND ${column} = 1`).get(id)) db.prepare(`UPDATE main.medicines_people SET ${column} = 0 WHERE member_id = ?`).run(id);
    }
  }

  if (has('location_prefs')) {
    const mine = columns(db, 'main', 'location_prefs');
    const audience = ['share_with', 'share_with_member_ids', 'show_on_display', 'visible_to_family', 'paused_until'];
    const before = db.prepare('SELECT * FROM prev.location_prefs WHERE member_id = ?');
    const position = columns(db, 'prev', 'location_last').length ? db.prepare('SELECT 1 FROM prev.location_last WHERE member_id = ?') : null;
    for (const { id } of here) {
      const p = before.get(id) as Record<string, unknown> | undefined;
      const on = p?.sharing === 1;
      if (!on) db.prepare('UPDATE main.location_prefs SET sharing = 0 WHERE member_id = ?').run(id);
      if (p) {
        for (const col of audience.filter((c) => c in p && mine.includes(c))) db.prepare(`UPDATE main.location_prefs SET ${q(col)} = ? WHERE member_id = ?`).run(p[col], id);
        // A database without the choice of who receives it knows only "the family" or nobody.
        if ('share_with' in p && !mine.includes('share_with') && p.share_with !== 'everyone') db.prepare('UPDATE main.location_prefs SET visible_to_family = 0 WHERE member_id = ?').run(id);
      }
      if (columns(db, 'main', 'location_last').length && !(on && position?.get(id))) db.prepare('DELETE FROM main.location_last WHERE member_id = ?').run(id);
    }
  }

  // Opt-ins with a row for each person who has said yes.
  for (const table of ['smarthome_presence_shown', 'discover_child_learning']) {
    if (!has(table)) continue;
    for (const { id } of here) {
      if (!db.prepare(`SELECT 1 FROM prev.${table} WHERE member_id = ?`).get(id)) db.prepare(`DELETE FROM main.${table} WHERE member_id = ?`).run(id);
    }
  }

  // Whoever looks after someone's medicines now: a carer taken off since does not come back.
  if (has('medicines_people', 'carer_ids')) {
    const carers = (schema: 'main' | 'prev', id: string): string[] => {
      const ids = parsed<unknown>((db.prepare(`SELECT carer_ids AS ids FROM ${schema}.medicines_people WHERE member_id = ?`).get(id) as { ids: string } | undefined)?.ids, []);
      return Array.isArray(ids) ? ids.filter((c): c is string => typeof c === 'string') : [];
    };
    for (const { id } of here) {
      const then = carers('main', id);
      const now = new Set(carers('prev', id));
      if (then.some((c) => !now.has(c))) db.prepare('UPDATE main.medicines_people SET carer_ids = ? WHERE member_id = ?').run(JSON.stringify(then.filter((c) => now.has(c))), id);
    }
  }

  // The admin's agreement to Ember's privacy note, and each grown-up's own yes to sharing allergies and diets. With
  // nobody in both, the other household has nothing to say about this one's.
  if (here.length && has('ember_settings')) {
    const value = (schema: 'main' | 'prev', key: string) => (db.prepare(`SELECT value FROM ${schema}.ember_settings WHERE key = ?`).get(key) as { value: string } | undefined)?.value;
    const put = db.prepare('INSERT INTO main.ember_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    if (!parsed(value('prev', 'consent'), null)) {
      db.prepare("DELETE FROM main.ember_settings WHERE key = 'consent'").run();
      // So that an old backup is not taken for a household that has never been asked.
      const asked = value('prev', 'consentChecked');
      if (asked !== undefined) put.run('consentChecked', asked);
    }
    type Records = Record<string, { withdrawnAt?: string | null }>;
    const now = parsed<Records>(value('prev', 'dietaryConsents'), {});
    const then = parsed<Records>(value('main', 'dietaryConsents'), {});
    for (const { id } of here) {
      if (now[id] && !now[id].withdrawnAt) continue;
      if (now[id]) then[id] = now[id];
      else delete then[id];
    }
    if (value('main', 'dietaryConsents') !== undefined || Object.keys(then).length) put.run('dietaryConsents', JSON.stringify(then));
  }
}

/** The names of backups made protected, in the household being replaced and in the restored one, are all kept. */
function keepProtectedNames(db: Database.Database): void {
  if (!columns(db, 'main', 'backup_settings').length || !columns(db, 'prev', 'backup_settings').length) return;
  const row = db.prepare("SELECT value FROM prev.backup_settings WHERE key = 'protected-backups'").get() as { value: string } | undefined;
  const names = parsed<string[]>(row?.value, []);
  if (names.length || protectedNames(db).length) noteProtected(db, names);
}

/**
 * Wall displays stay as they are now, while layouts, panels, sizes and times are those of the restored data. A screen
 * whose place is set also reads the areas of its panels, so a panel of an area that no kept display may read now is
 * left out. A screen that would still read more than it does now keeps the layout it is pinned to, as that is now.
 * Returns the names of the screens that would read more all the same. With no displays, nothing is changed. Within
 * keepAccess, with `prev` attached.
 */
function keepDisplayAreas(db: Database.Database): string[] {
  if (!columns(db, 'prev', 'display_links').length) return [];
  const displays = db.prepare('SELECT * FROM prev.display_links').all() as { name: string; config?: string }[];
  if (!displays.length) return [];
  const household = (schema: 'main' | 'prev') => {
    const row = db.prepare(`SELECT value FROM ${schema}.settings WHERE key = 'household'`).get() as { value: string } | undefined;
    return parsed<{ display?: Partial<DisplaySettings> } | null>(row?.value, null);
  };
  /** The areas a display with this configuration reads in that household; null for every area. */
  const areasIn = (schema: 'main' | 'prev', config: DisplayDeviceConfig) => {
    if (!config.place) return config.areas;
    const display = household(schema)?.display ?? {};
    const settings = { display: { panels: cleanDisplayPanels(display.panels), schedule: cleanSchedule(display.schedule), dayLayouts: cleanDayLayouts(display.dayLayouts) } } as HouseholdSettings;
    const layouts = columns(db, schema, 'display_layouts').length
      ? (db.prepare(`SELECT id, panels FROM ${schema}.display_layouts`).all() as { id: string; panels: string }[]).map((l) => ({ id: l.id, panels: cleanDisplayPanels(parsed(l.panels, [])) }) as DisplayLayout)
      : [];
    return areasForPlace(config.place, planPanels(layoutPlan(config, settings, layouts, MODULE_KEYS)));
  };
  const screens = displays.map((d) => {
    const config = cleanDisplayConfig(parsed(d.config, {}));
    return { name: d.name, config, areas: areasIn('prev', config) };
  });
  // Unless one of them reads every area.
  if (screens.every((s) => s.areas)) {
    const readable = new Set<ModuleKey>(screens.flatMap((s) => s.areas ?? []));
    const mayShow = (panel: string) => {
      const area = widgetForPanel(panel)?.module;
      return !area || readable.has(area);
    };
    const restored = household('main');
    if (restored) {
      const panels = cleanDisplayPanels(restored.display?.panels);
      if (!panels.every(mayShow)) {
        db.prepare("UPDATE main.settings SET value = ? WHERE key = 'household'").run(JSON.stringify({ ...restored, display: { ...restored.display, panels: panels.filter(mayShow) } }));
      }
    }
    if (columns(db, 'main', 'display_layouts').length) {
      const write = db.prepare('UPDATE main.display_layouts SET panels = ? WHERE id = ?');
      for (const l of db.prepare('SELECT id, panels FROM main.display_layouts').all() as { id: string; panels: string }[]) {
        const panels = cleanDisplayPanels(parsed(l.panels, []));
        if (!panels.every(mayShow)) write.run(JSON.stringify(panels.filter(mayShow)), l.id);
      }
    }
  }
  const readsMore = (s: (typeof screens)[number]) => widensAreas(s.areas, areasIn('main', s.config));
  const now = columns(db, 'prev', 'display_layouts');
  const shared = columns(db, 'main', 'display_layouts').filter((c) => now.includes(c)).map(q).join(', ');
  if (shared) {
    const keep = db.prepare(`INSERT OR REPLACE INTO main.display_layouts (${shared}) SELECT ${shared} FROM prev.display_layouts WHERE id = ?`);
    for (const s of screens) if (s.config.layoutId && readsMore(s)) keep.run(s.config.layoutId);
  }
  // Looked at again once every layout is in place: screens can share one.
  return screens.filter(readsMore).map((s) => s.name);
}

/** Run `work` on `db` with the household it replaces attached as `prev`, all of it or, when it throws, none of it. */
function withPrevious<T>(db: Database.Database, prevDb: string, work: () => T): T {
  db.prepare('ATTACH DATABASE ? AS prev').run(prevDb);
  db.pragma('foreign_keys = OFF');
  try {
    return db.transaction(work)();
  } finally {
    db.pragma('foreign_keys = ON');
    db.prepare('DETACH DATABASE prev').run();
  }
}

/** Only what has been switched off or withdrawn since (and the protected backups), where nothing else is taken over. */
export function keepSwitchedOff(db: Database.Database, prevDb: string): void {
  withPrevious(db, prevDb, () => {
    keepWithdrawals(db);
    keepProtectedNames(db);
  });
}

/**
 * Going back, by hand, to data an earlier restore put aside: it keeps its own people, PINs, roles and trusted devices.
 * What has been taken away since stays away: removed devices, used or ended invite links, a calendar address or feed
 * link that was replaced, and what was switched off.
 */
export function keepSinceSetAside(db: Database.Database, prevDb: string): void {
  const now = nowIso();
  withPrevious(db, prevDb, () => {
    const both = (table: string) => columns(db, 'main', table).length > 0 && columns(db, 'prev', table).length > 0;
    if (both('devices')) db.exec("UPDATE main.devices SET status = 'revoked', token_hash = NULL, request_hash = NULL, pair_code_hash = NULL WHERE id IN (SELECT id FROM prev.devices WHERE status = 'revoked')");
    if (both('invites')) {
      db.prepare('UPDATE main.invites SET expires_at = ? WHERE used_at IS NULL AND expires_at >= ? AND code NOT IN (SELECT code FROM prev.invites WHERE used_at IS NULL AND expires_at >= ?)').run(new Date(Date.now() - 1000).toISOString(), now, now);
    }
    if (both('calendar_meta')) {
      db.exec(`DELETE FROM main.calendar_meta WHERE key = 'ical_token'`);
      db.exec(`INSERT INTO main.calendar_meta (key, value) SELECT key, value FROM prev.calendar_meta WHERE key = 'ical_token'`);
    }
    if (both('discover_feed_tokens')) {
      const shared = columns(db, 'main', 'discover_feed_tokens').filter((c) => columns(db, 'prev', 'discover_feed_tokens').includes(c)).map(q).join(', ');
      db.exec('DELETE FROM main.discover_feed_tokens');
      db.exec(`INSERT INTO main.discover_feed_tokens (${shared}) SELECT ${shared} FROM prev.discover_feed_tokens WHERE member_id IS NULL OR member_id IN (SELECT id FROM main.members)`);
    }
    keepWithdrawals(db);
    keepProtectedNames(db);
  });
}

/**
 * Copy into `db`, a restored database, who and what may get in as it is in `prevDb`, the household being replaced:
 * `tables`, everyone's PIN and role (and what a change of role closed), calendar feed addresses and the child-PIN
 * rule. With wall displays, keep what they may read as keepDisplayAreas does (not asked for where `panelsChecked`, as
 * that has been done). Sign everyone out. All of it or, when it throws, none of it. Returns the names of people in
 * `db` who are not in `prevDb` (removed since), and of the screens that can show more than before.
 */
export function keepAccess(db: Database.Database, prevDb: string, tables: readonly string[], { panelsChecked = false } = {}): { returned: string[]; wider: string[] } {
  db.prepare('ATTACH DATABASE ? AS prev').run(prevDb);
  db.pragma('foreign_keys = OFF');
  /** People who are in the backup but had since been removed. */
  const returned: string[] = [];
  let wider: string[] = [];
  // The key to backups that came with the restored copy is overwritten, not only unlinked (as in saveProtection).
  const secureDelete = db.pragma('secure_delete', { simple: true });
  db.pragma('secure_delete = ON');
  try {
    db.transaction(() => {
      for (const table of tables) {
        const now = columns(db, 'main', table);
        const before = new Set(columns(db, 'prev', table));
        // A household from before this table existed has nothing to say about it.
        if (!now.length || !before.size) continue;
        db.exec(`DELETE FROM main.${q(table)}`);
        const shared = now.filter((c) => before.has(c));
        if (shared.length) db.exec(`INSERT INTO main.${q(table)} (${shared.map(q).join(', ')}) SELECT ${shared.map(q).join(', ')} FROM prev.${q(table)}`);
      }
      // Each person's PIN and role as they are now. People removed since the backup come back as they were then.
      const memberCols = new Set(columns(db, 'prev', 'members'));
      // Who is a child now and was a grown-up in the backup, or the other way round: read before roles change.
      const switched = memberCols.has('role')
        ? (db
            .prepare(
              `SELECT m.id, p.role = 'child' AS child, m.pin_hash IS NOT NULL${columns(db, 'main', 'sessions').length ? ' OR EXISTS (SELECT 1 FROM main.sessions s WHERE s.member_id = m.id)' : ''} AS used
               FROM main.members m JOIN prev.members p ON p.id = m.id WHERE (m.role = 'child') <> (p.role = 'child')`,
            )
            .all() as Switched[])
        : [];
      for (const col of ['pin_hash', 'pin_status', 'role', 'was_grown_up_at', 'grown_up_since', 'used_as_grown_up_at'].filter((c) => memberCols.has(c) && columns(db, 'main', 'members').includes(c))) {
        db.exec(`UPDATE main.members SET ${q(col)} = (SELECT p.${q(col)} FROM prev.members p WHERE p.id = members.id) WHERE id IN (SELECT id FROM prev.members)`);
      }
      // Someone who has been removed from the household since the backup comes back with their records, but not
      // with a way in: their PIN is cleared and an admin is no longer one. An admin sends them a PIN reset link
      // (Settings → Family) if they are to sign in again, or removes them once more. A child may sign in without a
      // PIN, so a child gets one that nothing matches instead (pins.ts).
      returned.push(...(db.prepare('SELECT name FROM main.members WHERE id NOT IN (SELECT id FROM prev.members)').all() as { name: string }[]).map((r) => r.name));
      db.exec(`UPDATE main.members SET pin_hash = CASE WHEN role = 'child' THEN '${NO_PIN_MATCHES}' END, role = CASE WHEN role = 'admin' THEN 'adult' ELSE role END WHERE id NOT IN (SELECT id FROM prev.members)`);
      keepRoleChanges(db, switched);
      keepWithdrawals(db);
      keepProtectedNames(db);
      // The family calendar's private address as it is now: one that was replaced or switched off stays that way.
      if (columns(db, 'main', 'calendar_meta').length) {
        db.exec(`DELETE FROM main.calendar_meta WHERE key = 'ical_token'`);
        if (columns(db, 'prev', 'calendar_meta').length) db.exec(`INSERT INTO main.calendar_meta (key, value) SELECT key, value FROM prev.calendar_meta WHERE key = 'ical_token'`);
      }
      // References to people who are not in the restored household.
      db.exec(`DELETE FROM main.invites WHERE member_id IS NOT NULL AND member_id NOT IN (SELECT id FROM main.members)`);
      for (const col of ['requested_by', 'decided_by', 'joined_member_id'].filter((c) => columns(db, 'main', 'devices').includes(c))) {
        db.exec(`UPDATE main.devices SET ${q(col)} = NULL WHERE ${q(col)} IS NOT NULL AND ${q(col)} NOT IN (SELECT id FROM main.members)`);
      }
      if (columns(db, 'main', 'auth_device_members').includes('member_id')) {
        db.exec(`DELETE FROM main.auth_device_members WHERE member_id NOT IN (SELECT id FROM main.members) OR device_id NOT IN (SELECT id FROM main.devices)`);
      }
      if (columns(db, 'main', 'discover_feed_tokens').includes('member_id')) {
        db.exec(`DELETE FROM main.discover_feed_tokens WHERE member_id IS NOT NULL AND member_id NOT IN (SELECT id FROM main.members)`);
      }
      // The household's security choices (child PINs) as they are now.
      const before = db.prepare(`SELECT value FROM prev.settings WHERE key = 'household'`).get() as { value: string } | undefined;
      const after = db.prepare(`SELECT value FROM main.settings WHERE key = 'household'`).get() as { value: string } | undefined;
      if (before && after) {
        try {
          const prev = JSON.parse(before.value) as { security?: unknown };
          const next = JSON.parse(after.value) as Record<string, unknown>;
          if (prev.security === undefined) delete next.security;
          else next.security = prev.security;
          db.prepare(`UPDATE main.settings SET value = ? WHERE key = 'household'`).run(JSON.stringify(next));
        } catch {
          /* unreadable settings: left as restored */
        }
      }
      if (tables.includes('display_links') && !panelsChecked) wider = keepDisplayAreas(db);
      // Everyone signs in again: no session from before the restore, or from the backup, carries on.
      db.exec('DELETE FROM main.sessions');
      const broken = ['invites', 'devices', 'auth_device_members', 'display_links', 'sessions'].filter((t) => columns(db, 'main', t).length).flatMap((t) => db.prepare("SELECT * FROM pragma_foreign_key_check(?, 'main')").all(t));
      if (broken.length) throw new Error(`${broken.length} broken references after the restore`);
    })();
  } finally {
    db.pragma(`secure_delete = ${Number(secureDelete)}`);
    db.pragma('foreign_keys = ON');
    db.prepare('DETACH DATABASE prev').run();
  }
  return { returned, wider };
}

/** For the person who restored: the wall displays that can now show more than they could. */
export const widerScreens = (names: readonly string[]): string =>
  names.length === 1
    ? `The wall display "${names[0]}" can now show more than it could before the restore. Check what is on it in Settings → Wall display.`
    : `The wall displays ${names.map((n) => `"${n}"`).join(', ')} can now show more than they could before the restore. Check what is on them in Settings → Wall display.`;

/**
 * Once the restored database is open and up to date: copy back from the replaced household what a restore
 * never changes (see the top of this file), sign everyone out, and record the restore. Throws if it cannot,
 * and the caller then reverts.
 */
export function finishRestore(db: Database.Database, applied: AppliedRestore): void {
  const prevDb = path.join(applied.rollback, rollbackDb(applied.rollback));
  if (!present(prevDb)) throw new Error('the previous database is missing from the rollback folder');
  const keyThen = keyIdIn(db);
  const { returned, wider } = keepAccess(db, prevDb, PRESERVED_TABLES);
  // On the disk before the note goes: after a power cut there is either a finished restore or one to undo, never the
  // backup's own sign-ins, PINs and trusted devices.
  db.pragma('wal_checkpoint(TRUNCATE)');
  const keyNow = keyIdIn(db);
  saveHistory(applied.dataDir, {
    id: applied.id,
    backupName: applied.backupName,
    state: 'restored',
    requestedAt: applied.requestedAt,
    requestedBy: applied.requestedBy.name,
    finishedAt: nowIso(),
    message:
      `Restored. Everyone was signed out; PINs, trusted devices, displays, calendar feed addresses and the ${applied.cloud ? 'Homewick Cloud ' : ''}licence were kept as they were. ` +
      'Sharing and consents that had been switched off stay off.' +
      (applied.cloud ? '' : ` The data it replaced is kept for ${ROLLBACK_KEEP_DAYS} days in ${applied.rollback}.`) +
      (keyNow === keyThen ? '' : keyNow ? ' New backups are still protected with the passphrase in use before the restore.' : ' New backups are still not protected with a passphrase.') +
      (returned.length ? ` ${returned.join(', ')} had been removed since this backup and ${returned.length === 1 ? 'is' : 'are'} back, but can't sign in until you send a PIN reset link from Settings → Family. You can also remove them again.` : '') +
      (wider.length ? ` ${widerScreens(wider)}` : ''),
  });
  fs.rmSync(path.join(restoreRoot(applied.dataDir), 'applying.json'), { force: true });
}
