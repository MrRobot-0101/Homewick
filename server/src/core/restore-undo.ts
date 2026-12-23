/**
 * What both ways of restoring share (core/restore.ts from Settings → Backups, core/restore-files.ts by hand), so
 * that a restore which stops at any moment, a power cut included, can always be undone.
 *
 * A restore moves the household's data into a folder of its own, by renaming, and puts the backup in its place.
 * Before the first move it writes a note of what was there to begin with. From that note and what is on the disk
 * it is certain, for every item, whether the household's own copy is still in place, has been moved, or never
 * existed. So nothing is ever deleted unless the household's own copy of it is known to be somewhere else.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/** A restore that stopped part-way cannot be undone by itself. The server must not start: it would look like a new, empty household. */
export class RestoreStuck extends Error {}

/** What moving a folder fails with when it is a disk or folder mounted in the data folder, and what to say then. */
export const isMountError = (err: unknown): boolean => ['EBUSY', 'EXDEV'].includes((err as NodeJS.ErrnoException)?.code ?? '');
export const OWN_DISK_STEPS = 'See "If photos are on a disk of their own" in docs/BACKUP.md for how to restore then.';

/** Is there anything at `p`? A link counts, wherever it leads. Anything but "no" for an answer (no permission, say) throws. */
export function present(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return false;
    throw err;
  }
}

/** One item of the household's data: where it belongs, where a restore keeps it, and whether there was one before the restore. */
export interface Moved {
  live: string;
  saved: string;
  had: boolean;
}

/** Put the data a restore moved aside back in place. Safe to stop anywhere and do again. */
export function undoMoves(items: Moved[]): void {
  // Looked at before anything is touched: a folder that can't be read must not pass for an empty one.
  const now = items.map((i) => ({ ...i, moved: present(i.saved) }));
  for (const { live, saved, had, moved } of now) {
    // Not moved, though there was one: what is in place is the household's own (never moved, or already put back).
    if (!moved && had) continue;
    fs.rmSync(live, { recursive: true, force: true });
    if (moved) fs.renameSync(saved, live);
  }
}

/** Write a small JSON file so that it is whole, or not there at all, after a power cut. */
export function writeNote(file: string, value: unknown, mode = 0o600): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w', mode);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(value, null, 1)}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  try {
    const dir = fs.openSync(path.dirname(file), 'r');
    fs.fsyncSync(dir);
    fs.closeSync(dir);
  } catch {
    /* not every file system lets a folder be synced */
  }
}

/** Ask the system to finish writing everything on this disk: one request, however many photos were copied. Best effort. */
export function settle(dir: string): void {
  spawnSync('sync', ['-f', dir], { stdio: 'ignore' });
}

/** The first thing under `dir` that is not a plain file or folder, or null. Homewick stores nothing else, and a link could lead anywhere. */
export async function findLink(dir: string, rel = ''): Promise<string | null> {
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const name = rel + e.name;
    if (e.isDirectory()) {
      const found = await findLink(path.join(dir, e.name), `${name}/`);
      if (found) return found;
    } else if (!e.isFile()) return name;
  }
  return null;
}
