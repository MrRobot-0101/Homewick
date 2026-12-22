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
 *        - security configuration: trusted devices, wall displays, open invites and PIN reset links,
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
import type { BackupRestore } from '@homewick/shared';
import { appVersion, backupDbFile, FILE_DIRS, formatBytes, freeBytes, listFiles, SPACE_MARGIN, verifyBackup, type Manifest } from './backup.js';
import { DamagedFile, decryptTo, ENC, readProtectedHeader, readProtection, unlock, type Protection } from './backup-protection.js';
import { DB_FILE_NAME, LEGACY_DB_FILE_NAME } from './datafile.js';
import { findLink, isMountError, OWN_DISK_STEPS, present, RestoreStuck, settle, undoMoves, writeNote, type Moved } from './restore-undo.js';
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

/** Tables copied back from the household as it was before the restore. */
const PRESERVED_TABLES = [
  'licence_state',
  'licence_tokens',
  'display_links',
  'devices',
  'invites',
  'backup_settings',
  'backup_runs',
  'backup_restore_tests',
  'discover_feed_tokens',
  // Wrong-PIN counts: a restore is not a way to get a fresh set of guesses.
  'auth_pin_limits',
] as const;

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
    const manifest = JSON.parse(await fsp.readFile(path.join(backupPath, 'manifest.json'), 'utf8')) as Manifest;
    const link = await findLink(backupPath);
    if (link) return { ok: false, message: `That backup has a link or a special file in it, so it isn't safe to restore: ${link}` };
    const odd = manifest.files.find((f) => !isDataFile(f.path));
    if (odd) return { ok: false, message: `That backup lists a file that isn't a photo or a document, so it isn't safe to restore: ${odd.path}` };

    const copy = new Database(path.join(backupPath, backupDbFile(manifest)), { readonly: true, fileMustExist: true });
    try {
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

/**
 * Once the restored database is open and up to date: copy back from the replaced household what a restore
 * never changes (see the top of this file), sign everyone out, and record the restore. Throws if it cannot,
 * and the caller then reverts.
 */
export function finishRestore(db: Database.Database, applied: AppliedRestore): void {
  const prevDb = path.join(applied.rollback, rollbackDb(applied.rollback));
  if (!present(prevDb)) throw new Error('the previous database is missing from the rollback folder');
  db.prepare('ATTACH DATABASE ? AS prev').run(prevDb);
  db.pragma('foreign_keys = OFF');
  /** People who are in the backup but had since been removed. */
  const returned: string[] = [];
  const keyThen = keyIdIn(db);
  // The key to backups that came with the restored copy is overwritten, not only unlinked (as in saveProtection).
  const secureDelete = db.pragma('secure_delete', { simple: true });
  db.pragma('secure_delete = ON');
  try {
    db.transaction(() => {
      for (const table of PRESERVED_TABLES) {
        const now = columns(db, 'main', table);
        const before = new Set(columns(db, 'prev', table));
        if (!now.length) continue;
        db.exec(`DELETE FROM main.${q(table)}`);
        const shared = now.filter((c) => before.has(c));
        if (shared.length) db.exec(`INSERT INTO main.${q(table)} (${shared.map(q).join(', ')}) SELECT ${shared.map(q).join(', ')} FROM prev.${q(table)}`);
      }
      // Each person's PIN and role as they are now. People removed since the backup come back as they were then.
      const memberCols = new Set(columns(db, 'prev', 'members'));
      for (const col of ['pin_hash', 'pin_status', 'role'].filter((c) => memberCols.has(c))) {
        db.exec(`UPDATE main.members SET ${q(col)} = (SELECT p.${q(col)} FROM prev.members p WHERE p.id = members.id) WHERE id IN (SELECT id FROM prev.members)`);
      }
      // Someone who has been removed from the household since the backup comes back with their records, but not
      // with a way in: their PIN is cleared and an admin is no longer one. An admin sends them a PIN reset link
      // (Settings → Family) if they are to sign in again, or removes them once more.
      returned.push(...(db.prepare('SELECT name FROM main.members WHERE id NOT IN (SELECT id FROM prev.members)').all() as { name: string }[]).map((r) => r.name));
      db.exec(`UPDATE main.members SET pin_hash = NULL, role = CASE WHEN role = 'admin' THEN 'adult' ELSE role END WHERE id NOT IN (SELECT id FROM prev.members)`);
      // The family calendar's private address as it is now: one that was replaced or switched off stays that way.
      if (columns(db, 'main', 'calendar_meta').length) {
        db.exec(`DELETE FROM main.calendar_meta WHERE key = 'ical_token'`);
        if (columns(db, 'prev', 'calendar_meta').length) db.exec(`INSERT INTO main.calendar_meta (key, value) SELECT key, value FROM prev.calendar_meta WHERE key = 'ical_token'`);
      }
      // References to people who are not in the restored household.
      db.exec(`DELETE FROM main.invites WHERE member_id IS NOT NULL AND member_id NOT IN (SELECT id FROM main.members)`);
      db.exec(`UPDATE main.devices SET requested_by = NULL WHERE requested_by IS NOT NULL AND requested_by NOT IN (SELECT id FROM main.members)`);
      db.exec(`UPDATE main.devices SET decided_by = NULL WHERE decided_by IS NOT NULL AND decided_by NOT IN (SELECT id FROM main.members)`);
      if (columns(db, 'main', 'discover_feed_tokens').includes('member_id')) {
        db.exec(`DELETE FROM main.discover_feed_tokens WHERE member_id IS NOT NULL AND member_id NOT IN (SELECT id FROM main.members)`);
      }
      // The household's security choices (child PINs) as they are now.
      const before = db.prepare(`SELECT value FROM prev.settings WHERE key = 'household'`).get() as { value: string } | undefined;
      const after = db.prepare(`SELECT value FROM main.settings WHERE key = 'household'`).get() as { value: string } | undefined;
      if (before && after) {
        try {
          const prevSecurity = (JSON.parse(before.value) as { security?: unknown }).security;
          const next = JSON.parse(after.value) as Record<string, unknown>;
          if (prevSecurity === undefined) delete next.security;
          else next.security = prevSecurity;
          db.prepare(`UPDATE main.settings SET value = ? WHERE key = 'household'`).run(JSON.stringify(next));
        } catch {
          /* unreadable settings: left as restored */
        }
      }
      // Everyone signs in again: no session from before the restore, or from the backup, carries on.
      db.exec('DELETE FROM main.sessions');
    })();
    const broken = ['invites', 'devices', 'display_links', 'sessions'].flatMap((t) => db.prepare("SELECT * FROM pragma_foreign_key_check(?, 'main')").all(t));
    if (broken.length) throw new Error(`${broken.length} broken references after the restore`);
  } finally {
    db.pragma(`secure_delete = ${Number(secureDelete)}`);
    db.pragma('foreign_keys = ON');
    db.prepare('DETACH DATABASE prev').run();
  }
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
      `Restored. Everyone was signed out; PINs, trusted devices, displays, calendar feed addresses and the ${applied.cloud ? 'Homewick Cloud ' : ''}licence were kept as they were.` +
      (applied.cloud ? '' : ` The data it replaced is kept for ${ROLLBACK_KEEP_DAYS} days in ${applied.rollback}.`) +
      (keyNow === keyThen ? '' : keyNow ? ' New backups are still protected with the passphrase in use before the restore.' : ' New backups are still not protected with a passphrase.') +
      (returned.length ? ` ${returned.join(', ')} had been removed since this backup and ${returned.length === 1 ? 'is' : 'are'} back without a PIN: send a PIN reset link from Settings → Family, or remove them again.` : ''),
  });
  fs.rmSync(path.join(restoreRoot(applied.dataDir), 'applying.json'), { force: true });
}
