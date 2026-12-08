import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * On-disk layout (everything under `<dataDir>/attachments`):
 *
 *   <id>.file          the upload, byte for byte (no extension: the type lives in the database)
 *   <id>.thumb.jpg     small preview, images only
 *   .tmp/<id>.upload   uploads being received / checked
 *
 * These paths are stable (backups copy the whole folder). A row in `attachments` names the file;
 * a row in `attachments_held` keeps the bytes of a file waiting in Recently deleted. Anything else
 * older than a day is left over and is removed by the `attachments-orphans` job.
 *
 * Every path segment is an id the server generated. The name a person gave the
 * file never reaches the filesystem.
 */

const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;

export class AttachmentStorage {
  readonly root: string;
  readonly tmpDir: string;

  constructor(dataDir: string) {
    this.root = path.resolve(dataDir, 'attachments');
    this.tmpDir = path.join(this.root, '.tmp');
  }

  /** Defence in depth: whatever we build must stay inside the attachments folder. */
  private inside(p: string): string {
    const resolved = path.resolve(p);
    if (!resolved.startsWith(this.root + path.sep)) throw new Error('Attachment path escapes the attachment store');
    return resolved;
  }

  private id(id: string): string {
    if (!SEGMENT.test(id)) throw new Error('Unsafe id for an attachment path');
    return id;
  }

  file(id: string): string {
    return this.inside(path.join(this.root, `${this.id(id)}.file`));
  }

  thumb(id: string): string {
    return this.inside(path.join(this.root, `${this.id(id)}.thumb.jpg`));
  }

  tmp(id: string): string {
    return this.inside(path.join(this.tmpDir, `${this.id(id)}.upload`));
  }

  async ensureDirs(): Promise<void> {
    await fsp.mkdir(this.tmpDir, { recursive: true });
  }

  /** Uploads interrupted by a crash or restart leave temp files behind; clear them at boot. */
  clearTmpSync(): void {
    try {
      fs.rmSync(this.tmpDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }

  /** Remove an attachment's files. Missing files are fine; never throws. */
  async remove(id: string): Promise<void> {
    await Promise.all([this.file(id), this.thumb(id)].map((f) => fsp.rm(f, { force: true }).catch(() => undefined)));
  }

  /** The same, for callers that cannot wait (the cross-module `removeFor` service is synchronous). */
  removeSync(id: string): void {
    for (const f of [this.file(id), this.thumb(id)]) {
      try {
        fs.rmSync(f, { force: true });
      } catch {
        /* best effort */
      }
    }
  }

  async removeTmp(id: string): Promise<void> {
    await fsp.rm(this.tmp(id), { force: true }).catch(() => undefined);
  }
}

/** Files younger than this are never treated as left over: an upload may be between writing its file and saving its row. */
export const ORPHAN_MIN_AGE_MS = 24 * 60 * 60_000;

/**
 * Remove files under the attachment store that belong to no attachment. `inUse(id)` must say yes for
 * every live attachment AND every one waiting in Recently deleted. Only names this store writes
 * (`<id>.file`, `<id>.thumb.jpg`) are considered; anything else, and anything recent, is left alone.
 * Returns how many files went. Never throws.
 */
export async function sweepOrphans(storage: AttachmentStorage, inUse: (id: string) => boolean, now = Date.now()): Promise<number> {
  let names: string[];
  try {
    names = await fsp.readdir(storage.root);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    const m = /^([A-Za-z0-9_-]{1,64})\.(file|thumb\.jpg)$/.exec(name);
    if (!m) continue;
    const id = m[1];
    try {
      const full = path.join(storage.root, name);
      const stat = await fsp.lstat(full);
      if (!stat.isFile() || now - stat.mtimeMs < ORPHAN_MIN_AGE_MS) continue;
      // Asked at the last moment, file by file: a restore may have just put one back.
      if (inUse(id)) continue;
      await fsp.rm(full, { force: true });
      removed++;
    } catch {
      /* best effort */
    }
  }
  return removed;
}
