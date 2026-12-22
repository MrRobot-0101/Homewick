/**
 * Self-hosted: `src/cli.ts restore <file or folder>`, the restore steps in docs/BACKUP.md.
 *
 * Takes a .tar.gz of a data folder, a folder holding a copy of one, or one of Homewick's own backup folders.
 * Run it with Homewick stopped. In order:
 *
 *   1. Unpack (or copy) it into a temporary folder inside the data folder, so on the same disk.
 *   2. Check it there: every entry a plain file or folder that stays inside, a Homewick database that passes
 *      SQLite's integrity check and is not from a newer Homewick, and the manifest if there is one.
 *   3. Move the current data into `before-restore-<date>-<time>` and the checked copy into its place.
 *
 * A backup protected with a passphrase (core/backup-protection.ts) is decrypted in that temporary folder, between
 * steps 1 and 2, with the passphrase or recovery key the person types. After that it is like any other.
 *
 * Until step 3 the current data is not touched, and step 3 only renames. Nothing is ever deleted except the
 * temporary folder: the person removes `before-restore-…` once they are happy, or restores it to go back.
 * Homewick's own backups inside the data folder stay where they are. If the power goes during step 3, a note beside
 * the data (`.restore-swap.json`) lets the next start of Homewick, or the next restore, put everything back.
 *
 * (Restoring from Settings → Backups: core/restore.ts.)
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyBaseLogger } from 'fastify';
import { appVersion, FILE_DIRS, formatBytes, freeBytes, listFiles, verifyBackup } from './backup.js';
import { DamagedFile, decryptTo, ENC, readProtectedHeader, readProtection, unlock, type BackupKey } from './backup-protection.js';
import { DB_FILE_NAME, LEGACY_DB_FILE_NAME } from './datafile.js';
import { BACKUP_NAME, restoreRoot, undoInterruptedRestore } from './restore.js';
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

/** The restore was refused. The current data has not been changed. */
export class RestoreRefused extends Error {}

export interface FilesRestored {
  /** The folder holding the data that was replaced; null when the data folder was empty. */
  kept: string | null;
  members: number;
  photos: number;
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
  let bytes = 0;
  for (const line of tar(['-tvf', source]).split('\n').filter(Boolean)) {
    const entry = line.slice(-120);
    if (!/^[-dh]/.test(line)) throw new RestoreRefused(`${LINK}: ${entry}`);
    if (/ \/|[ /]\.\.(\/|$)/.test(line)) throw new RestoreRefused(`That file has an entry that points outside the backup, so it isn't safe to restore: ${entry}`);
    // GNU tar: "-rw-r--r-- owner/group 1234 …". Others: "-rw-r--r--  0 owner group 1234 …".
    bytes += Number(/^\S+\s+(?:\S+\/\S+|\d+\s+\S+\s+\S+)\s+(\d+)\s/.exec(line)?.[1] ?? 0);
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

/** Which key this database protects its backups with; null for none, undefined when that can't be told. */
function protectionOf(db: Database.Database): string | null | undefined {
  try {
    return readProtection(db)?.id ?? null;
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
    const { protection, ...found } = await check(staging, opts);
    const changed = protectionWarning(protectionIn(dataDir, staging), protection);
    ownAs(dataDir, staging);
    const kept = swap(dataDir, staging);
    return { ...found, kept, warnings: [...warnings, ...damaged, ...found.warnings, ...(changed ? [changed] : [])] };
  } finally {
    await fsp.rm(staging, { recursive: true, force: true });
  }
}
