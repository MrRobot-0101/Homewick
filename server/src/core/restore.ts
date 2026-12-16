/**
 * Homewick Cloud: restoring a household from one of its own local backups.
 *
 * Only a managed Cloud household (HOMEWICK_CLOUD=1) has this. A self-hosted household restores by hand
 * (docs/BACKUP.md), exactly as before.
 *
 * A restore cannot swap the database under a running server, so it happens in two halves:
 *
 *   1. Request (POST /api/admin/backups/restore, core/backup.ts): a signed-in admin names a backup from the
 *      backup folder and confirms with their PIN. The backup is verified, checked to be from this version
 *      of Homewick or an older one, and to contain the admin. A `pending.json` marker is written into
 *      `<DATA_DIR>/restore/` and the server exits (code 75), so the host restarts it.
 *   2. Apply (`applyPendingRestore`, at the very start of the next start, before the database opens): the
 *      backup is verified again; the current database and files are MOVED into
 *      `<DATA_DIR>/restore/rollback-<id>/` (kept, never deleted until the next restore or 7 days); the
 *      backup is copied in and its database integrity-checked. Then the server opens it, runs migrations,
 *      and `finishRestore` copies back from the rollback what a restore must never change:
 *        - the Cloud licence and installation identity (licence_state, licence_tokens),
 *        - security configuration: trusted devices, wall displays, open invites and PIN reset links,
 *          everyone's PIN and role (for people in both), the child-PIN rule and feed links,
 *        - the backup log itself,
 *      and signs everyone out. Anything that fails part-way puts the previous data back (now, or at the
 *      next start if the server stopped part-way: `applying.json` marks that).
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
import { appVersion, backupDbFile, FILE_DIRS, verifyBackup, type Manifest } from './backup.js';
import { DB_FILE_NAME, LEGACY_DB_FILE_NAME } from './datafile.js';
import { compareVersions } from './upgrade.js';
import { newId, nowIso } from './util.js';

/** Restores one admin may start in any 24 hours, counted across the household. */
export const RESTORES_PER_DAY = 3;
/** How long the data replaced by a restore is kept (it is also replaced by the next restore). */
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
}
interface Applying extends Pending {
  rollback: string;
  startedAt: string;
}

/* ───────────────────────────── State files ───────────────────────────── */

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function readHistory(dataDir: string): BackupRestore[] {
  const h = readJson<BackupRestore[]>(path.join(restoreRoot(dataDir), 'history.json'));
  return Array.isArray(h) ? h : [];
}

function saveHistory(dataDir: string, entry: BackupRestore): void {
  const list = readHistory(dataDir).filter((e) => e.id !== entry.id);
  list.unshift(entry);
  writeJson(path.join(restoreRoot(dataDir), 'history.json'), list.slice(0, HISTORY_KEEP));
}

export function pendingRestore(dataDir: string): Pending | null {
  return readJson<Pending>(path.join(restoreRoot(dataDir), 'pending.json'));
}

/** Restores requested in the 24 hours before `now`, whatever became of them. */
export function restoresInLastDay(dataDir: string, now: Date = new Date()): number {
  const since = now.getTime() - 24 * 3_600_000;
  return readHistory(dataDir).filter((e) => Date.parse(e.requestedAt) > since).length;
}

/** Record a restore request and leave the marker the next start acts on. */
export function stageRestore(dataDir: string, backupName: string, by: { id: string; name: string }): BackupRestore {
  if (!BACKUP_NAME.test(backupName)) throw new Error('not a backup name');
  const pending: Pending = { id: newId(), backupName, requestedAt: nowIso(), requestedBy: by };
  const entry: BackupRestore = { id: pending.id, backupName, state: 'pending', requestedAt: pending.requestedAt, requestedBy: by.name, finishedAt: null, message: 'Homewick is restarting to restore this backup.' };
  saveHistory(dataDir, entry);
  writeJson(path.join(restoreRoot(dataDir), 'pending.json'), pending);
  return entry;
}

/* ───────────────────────────── Checks ───────────────────────────── */

export interface RestoreCheck {
  ok: boolean;
  /** Plain words, for the admin. */
  message: string;
  manifest?: Manifest;
}

/**
 * Can this backup be restored by this server? It must verify, come from this version of Homewick or an older
 * one (no migration this server does not know) and, when `memberId` is given, contain that person, so whoever
 * restores can still sign in afterwards with the PIN they have now.
 */
export async function checkRestorable(backupPath: string, knownMigrations: Iterable<string>, memberId?: string): Promise<RestoreCheck> {
  const verified = await verifyBackup(backupPath);
  if (!verified.ok) return { ok: false, message: `That backup didn't check out, so it can't be restored: ${verified.problems.slice(0, 3).join('; ')}` };
  let manifest: Manifest;
  try {
    manifest = JSON.parse(await fsp.readFile(path.join(backupPath, 'manifest.json'), 'utf8')) as Manifest;
  } catch {
    return { ok: false, message: "That backup's manifest can't be read." };
  }
  const known = new Set(knownMigrations);
  const unknown = manifest.migrations.filter((id) => !known.has(id));
  if (unknown.length || (compareVersions(manifest.appVersion, appVersion()) ?? 0) > 0) {
    return { ok: false, message: `That backup was made by a newer Homewick (${manifest.appVersion}) than this one (${appVersion()}), so it can't be restored here.` };
  }
  if (memberId) {
    const copy = new Database(path.join(backupPath, backupDbFile(manifest)), { readonly: true, fileMustExist: true });
    try {
      if (!copy.prepare('SELECT 1 FROM members WHERE id = ?').get(memberId)) {
        return { ok: false, message: "You weren't in the household when that backup was made, so you couldn't sign in after restoring it. Ask another admin who was, or choose a newer backup." };
      }
    } finally {
      copy.close();
    }
  }
  return { ok: true, message: 'Ready to restore', manifest };
}

/* ───────────────────────────── Moving files ───────────────────────────── */

async function move(from: string, to: string): Promise<void> {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try {
    await fsp.rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    await fsp.cp(from, to, { recursive: true, errorOnExist: true, force: false });
    await fsp.rm(from, { recursive: true, force: true });
  }
}

const exists = (p: string) => fs.existsSync(p);

/** The household's own data: the database (and its side files) and the photo and document folders. */
function dataPaths(dataDir: string, dbFile: string, savedDb: string = DB_FILE_NAME): { live: string; saved: string }[] {
  return [
    { live: dbFile, saved: savedDb },
    ...DB_SIDE.map((s) => ({ live: `${dbFile}${s}`, saved: `${savedDb}${s}` })),
    ...FILE_DIRS.map((d) => ({ live: path.join(dataDir, d), saved: d })),
  ];
}

async function removeLive(dataDir: string, dbFile: string): Promise<void> {
  for (const p of dataPaths(dataDir, dbFile)) await fsp.rm(p.live, { recursive: true, force: true });
}

/** The database in a rollback folder: homewick.db, or hearth.db when the restore was started before the rename. */
const rollbackDb = (rollback: string): string => (exists(path.join(rollback, LEGACY_DB_FILE_NAME)) && !exists(path.join(rollback, DB_FILE_NAME)) ? LEGACY_DB_FILE_NAME : DB_FILE_NAME);

/** Put the data moved aside back in place. */
async function putBack(dataDir: string, dbFile: string, rollback: string): Promise<void> {
  const savedDb = rollbackDb(rollback);
  await removeLive(dataDir, dbFile);
  for (const p of dataPaths(dataDir, dbFile, savedDb)) {
    const saved = path.join(rollback, p.saved);
    if (exists(saved)) await move(saved, p.live);
  }
}

/** Old rollback folders: only the newest is kept, and only for ROLLBACK_KEEP_DAYS. */
async function clearOldRollbacks(dataDir: string, now = Date.now()): Promise<void> {
  const root = restoreRoot(dataDir);
  const found: { full: string; at: number }[] = [];
  for (const name of await fsp.readdir(root).catch(() => [] as string[])) {
    if (!name.startsWith('rollback-')) continue;
    const st = await fsp.stat(path.join(root, name)).catch(() => null);
    if (st) found.push({ full: path.join(root, name), at: st.mtimeMs });
  }
  found.sort((a, b) => b.at - a.at);
  for (const [i, r] of found.entries()) {
    if (i > 0 || now - r.at > ROLLBACK_KEEP_DAYS * 86_400_000) await fsp.rm(r.full, { recursive: true, force: true }).catch(() => undefined);
  }
}

/* ───────────────────────────── Applying, at start ───────────────────────────── */

export interface AppliedRestore {
  id: string;
  backupName: string;
  requestedAt: string;
  requestedBy: { id: string; name: string };
  rollback: string;
  dataDir: string;
  dbFile: string;
}

export interface ApplyOptions {
  dataDir: string;
  dbFile: string;
  backupDir: string;
  knownMigrations: string[];
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;
}

function finish(dataDir: string, p: Pending, state: BackupRestore['state'], message: string): void {
  saveHistory(dataDir, { id: p.id, backupName: p.backupName, state, requestedAt: p.requestedAt, requestedBy: p.requestedBy.name, finishedAt: nowIso(), message });
}

/**
 * Before the database opens: put things right after a restore that stopped part-way, then carry out a requested
 * restore. Returns what was restored (for `finishRestore` once migrations have run), or null. Never throws for a
 * restore that cannot be done: it is recorded as failed and Homewick starts on the data it had.
 */
export async function applyPendingRestore(opts: ApplyOptions): Promise<AppliedRestore | null> {
  const { dataDir, dbFile, log } = opts;
  const root = restoreRoot(dataDir);
  if (dbFile === ':memory:') return null;

  // A restore that stopped part-way (the server was killed, or the restored copy would not start): go back.
  const interrupted = readJson<Applying>(path.join(root, 'applying.json'));
  if (interrupted) {
    log.warn(`A restore of ${interrupted.backupName} didn't finish; putting the household's previous data back.`);
    await putBack(dataDir, dbFile, interrupted.rollback);
    await fsp.rm(interrupted.rollback, { recursive: true, force: true }).catch(() => undefined);
    fs.rmSync(path.join(root, 'applying.json'), { force: true });
    finish(dataDir, interrupted, 'failed', "The restore didn't finish, so the household was put back as it was before. Nothing was lost.");
  }

  await clearOldRollbacks(dataDir).catch(() => undefined);

  const pending = pendingRestore(dataDir);
  if (!pending) return null;
  fs.rmSync(path.join(root, 'pending.json'), { force: true });

  if (!BACKUP_NAME.test(pending.backupName)) {
    finish(dataDir, pending, 'failed', 'That is not a backup Homewick made.');
    return null;
  }
  const source = path.join(opts.backupDir, pending.backupName);
  const check = await checkRestorable(source, opts.knownMigrations);
  if (!check.ok || !check.manifest) {
    log.warn(`Restore of ${pending.backupName} refused: ${check.message}`);
    finish(dataDir, pending, 'failed', check.message);
    return null;
  }

  // Move the current data aside (kept as the rollback), then copy the backup in.
  const rollback = path.join(root, `rollback-${pending.id}`);
  const applying: Applying = { ...pending, rollback, startedAt: nowIso() };
  writeJson(path.join(root, 'applying.json'), applying);
  try {
    await fsp.mkdir(rollback, { recursive: true });
    for (const p of dataPaths(dataDir, dbFile)) if (exists(p.live)) await move(p.live, path.join(rollback, p.saved));
    await fsp.copyFile(path.join(source, backupDbFile(check.manifest)), dbFile);
    for (const f of check.manifest.files) {
      const [top] = f.path.split('/');
      if (!(FILE_DIRS as readonly string[]).includes(top ?? '') || f.path.split('/').includes('..')) throw new Error(`unexpected file in the backup: ${f.path}`);
      const dest = path.join(dataDir, ...f.path.split('/'));
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.copyFile(path.join(source, ...f.path.split('/')), dest);
    }
    for (const d of FILE_DIRS) await fsp.mkdir(path.join(dataDir, d), { recursive: true });
    const copy = new Database(dbFile, { fileMustExist: true });
    try {
      const integrity = copy.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') throw new Error('the restored database failed its integrity check');
    } finally {
      copy.close();
    }
  } catch (err) {
    log.error({ err }, `Restore of ${pending.backupName} failed; putting the previous data back`);
    await putBack(dataDir, dbFile, rollback);
    await fsp.rm(rollback, { recursive: true, force: true }).catch(() => undefined);
    fs.rmSync(path.join(root, 'applying.json'), { force: true });
    finish(dataDir, pending, 'failed', `The restore couldn't be completed, so the household was put back as it was: ${(err as Error).message.slice(0, 200)}`);
    return null;
  }
  log.info(`Restoring ${pending.backupName}; the previous data is kept in ${rollback}`);
  return { id: pending.id, backupName: pending.backupName, requestedAt: pending.requestedAt, requestedBy: pending.requestedBy, rollback, dataDir, dbFile };
}

/** After a restore that could not be finished (the restored copy would not update or start): put the previous data back. */
export async function revertRestore(applied: AppliedRestore, reason: string): Promise<void> {
  await putBack(applied.dataDir, applied.dbFile, applied.rollback);
  await fsp.rm(applied.rollback, { recursive: true, force: true }).catch(() => undefined);
  fs.rmSync(path.join(restoreRoot(applied.dataDir), 'applying.json'), { force: true });
  finish(applied.dataDir, { ...applied }, 'failed', `The restore couldn't be completed, so the household was put back as it was: ${reason.slice(0, 200)}`);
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
  if (!exists(prevDb)) throw new Error('the previous database is missing from the rollback folder');
  db.prepare('ATTACH DATABASE ? AS prev').run(prevDb);
  db.pragma('foreign_keys = OFF');
  /** People who are in the backup but had since been removed. */
  const returned: string[] = [];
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
    db.pragma('foreign_keys = ON');
    db.prepare('DETACH DATABASE prev').run();
  }
  fs.rmSync(path.join(restoreRoot(applied.dataDir), 'applying.json'), { force: true });
  saveHistory(applied.dataDir, {
    id: applied.id,
    backupName: applied.backupName,
    state: 'restored',
    requestedAt: applied.requestedAt,
    requestedBy: applied.requestedBy.name,
    finishedAt: nowIso(),
    message:
      'Restored. Everyone was signed out; PINs, trusted devices, displays, calendar feed addresses and the Homewick Cloud licence were kept as they were.' +
      (returned.length ? ` ${returned.join(', ')} had been removed since this backup and ${returned.length === 1 ? 'is' : 'are'} back without a PIN: send a PIN reset link from Settings → Family, or remove them again.` : ''),
  });
}
