/**
 * Backups protected with a passphrase (self-hosted only, off until an admin switches it on in Settings → Backups).
 *
 * What it is for: a backup disk that is lost, stolen or passed on. What it is not: protection from anyone who can
 * use the server itself. The nightly backup, the weekly restoration test and the backup before an update all run
 * with nobody there, so the server keeps the backup key in its own database, beside the data the key protects.
 *
 * The keys:
 *   - The BACKUP KEY is 32 random bytes. It encrypts the files. It is made afresh each time a passphrase is set.
 *   - Two people-sized secrets each open it: the passphrase, and a printed recovery key (160 random bits). For each,
 *     scrypt turns the secret and a random salt into a key that wraps the backup key with AES-256-GCM (a "slot").
 *   - The slots are written into every backup, so a backup needs nothing but itself and one of the two secrets.
 *   - The passphrase and recovery key are never stored. Lose both, and (once the server's own copy of the key is
 *     gone too) nobody can open the backup.
 *
 * A protected backup is a folder like any other, with `protected.json` (ProtectedHeader: not secret, and enough to
 * list and prune it without the key), and every other file encrypted on its own as `<name>.enc`. One file at a time
 * and not one big archive, so an unchanged photo is still hard-linked from the backup before.
 *
 * An encrypted file, version 1 (the STREAM construction, as age uses it):
 *   8 bytes   "HWBKENC" and the version, 1
 *   32 bytes  random salt
 *   chunks    64 KiB of the file each (the last may be shorter), encrypted with AES-256-GCM, tag after each
 * The file's own key is HKDF-SHA256(backup key, salt, "homewick-backup-file-v1:" + its path in the backup), so a
 * file cannot be passed off as another. A chunk's nonce is its number (11 bytes, big-endian) and then 1 for the last
 * chunk, 0 for the others: chunks cannot be reordered, dropped or cut off the end unnoticed. Nothing is handed on
 * from a chunk before its tag is checked, and never more than two chunks are in memory.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { nowIso } from './util.js';

/* ───────────────────────────── The secrets people hold ───────────────────────────── */

/** The same passphrase typed on a phone and on the server's keyboard must give the same key. */
const tidyPassphrase = (s: string) => s.normalize('NFKC').trim();

/** No I, L, O or U, so it can be read off paper (Crockford's base 32). */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RECOVERY_LENGTH = 32;

/** 160 random bits as eight groups of four. */
function newRecoveryKey(): string {
  // 256 is a multiple of 32, so every letter is equally likely.
  const chars = Array.from(crypto.randomBytes(RECOVERY_LENGTH), (b) => ALPHABET[b % 32]).join('');
  return chars.match(/.{4}/g)!.join('-');
}

/** A recovery key as typed from paper: any case, any spacing, O for 0, I or L for 1. Null when it cannot be one. */
function tidyRecoveryKey(s: string): string | null {
  const chars = s.toUpperCase().replace(/[\s\p{Pd}]/gu, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return chars.length === RECOVERY_LENGTH && [...chars].every((c) => ALPHABET.includes(c)) ? chars : null;
}

/* ───────────────────────────── The backup key ───────────────────────────── */

/** OWASP's settings for scrypt in 32 MB of memory: the costlier ones need up to 128 MB, which a small Raspberry Pi may not have free. */
const SCRYPT = { N: 2 ** 15, r: 8, p: 3 };
/** What a backup's own header may ask for: room to grow, but not to exhaust the machine. */
const SCRYPT_MAX_BYTES = 256 * 1024 * 1024;

const b64 = (bytes: number) => z.string().refine((s) => Buffer.from(s, 'base64').length === bytes);
const slotSchema = z.object({
  opens: z.enum(['passphrase', 'recovery']),
  kdf: z.literal('scrypt'),
  N: z.number().int().min(2 ** 14).refine((n) => (n & (n - 1)) === 0),
  r: z.number().int().min(1).max(32),
  p: z.number().int().min(1).max(16),
  salt: b64(16),
  nonce: b64(12),
  /** The backup key, encrypted, with its 16-byte tag. */
  wrapped: b64(48),
});
export type KeySlot = z.infer<typeof slotSchema>;

export interface BackupKey {
  /** Names the key without giving it away, so a backup can be matched to it. */
  id: string;
  key: Buffer;
}

const scrypt = (secret: string, salt: Buffer, { N, r, p }: { N: number; r: number; p: number }) =>
  new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(secret, salt, 32, { N, r, p, maxmem: 128 * N * r + 128 * r * p + 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(out)));
  });

const slotAad = (keyId: string, opens: KeySlot['opens']) => Buffer.from(`homewick-backup-key-v1:${keyId}:${opens}`);

async function makeSlot(k: BackupKey, opens: KeySlot['opens'], secret: string): Promise<KeySlot> {
  const salt = crypto.randomBytes(16);
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', await scrypt(secret, salt, SCRYPT), nonce);
  cipher.setAAD(slotAad(k.id, opens));
  const wrapped = Buffer.concat([cipher.update(k.key), cipher.final(), cipher.getAuthTag()]);
  return { opens, kdf: 'scrypt', ...SCRYPT, salt: salt.toString('base64'), nonce: nonce.toString('base64'), wrapped: wrapped.toString('base64') };
}

async function openSlot(keyId: string, slot: KeySlot, secret: string): Promise<Buffer | null> {
  if (128 * slot.N * slot.r > SCRYPT_MAX_BYTES) throw new Error('This backup asks for more memory than Homewick allows to open it');
  const wrapped = Buffer.from(slot.wrapped, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', await scrypt(secret, Buffer.from(slot.salt, 'base64'), slot), Buffer.from(slot.nonce, 'base64'), { authTagLength: TAG });
  decipher.setAAD(slotAad(keyId, slot.opens));
  decipher.setAuthTag(wrapped.subarray(32));
  try {
    return Buffer.concat([decipher.update(wrapped.subarray(0, 32)), decipher.final()]);
  } catch {
    return null; // the wrong secret
  }
}

/** Open a backup with its passphrase or its recovery key, whichever was typed. Null when it is neither. */
export async function unlock(header: Pick<ProtectedHeader, 'keyId' | 'slots'>, typed: string): Promise<BackupKey | null> {
  const secrets = { passphrase: tidyPassphrase(typed), recovery: tidyRecoveryKey(typed) };
  for (const slot of header.slots) {
    const secret = secrets[slot.opens];
    const key = secret ? await openSlot(header.keyId, slot, secret) : null;
    if (key) return { id: header.keyId, key };
  }
  return null;
}

/* ───────────────────────────── What the server keeps ───────────────────────────── */

/** The `backup_settings` key that holds it. No row: backups are not protected. */
export const PROTECTION_KEY = 'protection';

/** The backup key as the server keeps it, with the slots it writes into each backup. */
export interface Protection extends BackupKey {
  slots: KeySlot[];
  /** When this passphrase was set. */
  since: string;
}

const storedSchema = z.object({ id: z.string().min(1), key: b64(32), slots: z.array(slotSchema).min(1), since: z.string() });

/** Make a new backup key opened by `passphrase` and by the new recovery key, which is returned once and not kept. */
export async function newProtection(passphrase: string): Promise<{ protection: Protection; recoveryKey: string }> {
  const k: BackupKey = { id: crypto.randomBytes(8).toString('hex'), key: crypto.randomBytes(32) };
  const recoveryKey = newRecoveryKey();
  const slots = [await makeSlot(k, 'passphrase', tidyPassphrase(passphrase)), await makeSlot(k, 'recovery', tidyRecoveryKey(recoveryKey)!)];
  return { protection: { ...k, slots, since: nowIso() }, recoveryKey };
}

/**
 * How this household's backups are protected, or null when they are not. Works on a database of any version.
 * Throws when there is a setting it cannot read: writing an unprotected backup instead would be worse than none.
 */
export function readProtection(db: Database.Database): Protection | null {
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'backup_settings'`).get()) return null; // before 0.3
  const row = db.prepare('SELECT value FROM backup_settings WHERE key = ?').get(PROTECTION_KEY) as { value: string } | undefined;
  if (!row) return null;
  try {
    const v = storedSchema.parse(JSON.parse(row.value));
    return { ...v, key: Buffer.from(v.key, 'base64') };
  } catch {
    throw new Error("The backup passphrase setting can't be read. Set the passphrase again in Settings → Backups.");
  }
}

/** Keep `protection` from now on, or switch it off with null. The old key is overwritten in the file, not only unlinked. */
export function saveProtection(db: Database.Database, protection: Protection | null): void {
  const before = db.pragma('secure_delete', { simple: true });
  db.pragma('secure_delete = ON');
  try {
    if (!protection) db.prepare('DELETE FROM backup_settings WHERE key = ?').run(PROTECTION_KEY);
    else {
      db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
        PROTECTION_KEY,
        JSON.stringify({ ...protection, key: protection.key.toString('base64') }),
      );
    }
  } finally {
    db.pragma(`secure_delete = ${Number(before)}`);
  }
}

/* ───────────────────────────── Which backups were protected ───────────────────────────── */

/** The `backup_settings` key with the names of the backups this household has made protected. */
const PROTECTED_NAMES_KEY = 'protected-backups';
const PROTECTED_NAMES_KEEP = 1000;

export function protectedNames(db: Database.Database): string[] {
  try {
    const row = db.prepare('SELECT value FROM backup_settings WHERE key = ?').get(PROTECTED_NAMES_KEY) as { value: string } | undefined;
    const names = JSON.parse(row?.value ?? '[]') as unknown;
    return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : [];
  } catch {
    return []; // no such table (before 0.3), or nothing readable
  }
}

export function noteProtected(db: Database.Database, names: string[]): void {
  const all = [...new Set([...protectedNames(db), ...names])].sort((a, b) => a.slice(-17).localeCompare(b.slice(-17)));
  db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    PROTECTED_NAMES_KEY,
    JSON.stringify(all.slice(-PROTECTED_NAMES_KEEP)),
  );
}

/**
 * Did this household make the backup of this name protected? From the names it noted, and for one made before names
 * were noted, from a run recorded since the passphrase in use now was set.
 */
export function wasProtected(db: Database.Database, name: string): boolean {
  if (protectedNames(db).includes(name)) return true;
  try {
    const since = readProtection(db)?.since;
    return since !== undefined && db.prepare("SELECT 1 FROM backup_runs WHERE name = ? AND state = 'verified' AND started_at >= ?").get(name, since) !== undefined;
  } catch {
    return false;
  }
}

/** What to say before restoring a backup that was made protected and no longer is. */
export const NO_LONGER_PROTECTED =
  'Homewick made this backup protected with a passphrase, but the copy in the backup folder is not protected. ' +
  'It may have been replaced. Restore it only if you know why it changed.';

/* ───────────────────────────── Reading what a backup says ───────────────────────────── */

/** More than protected.json and verified.json ever come to. */
export const SMALL_NOTE_BYTES = 64 * 1024;

/**
 * The text of a file in a backup folder. The backup folder may be a USB disk or a network share, so only an ordinary
 * file of a believable size is read.
 */
export async function readBackupText(file: string, maxBytes: number): Promise<string> {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const refused = () => new Error(`its ${path.basename(file)} isn't a file Homewick wrote`);
  let handle: fsp.FileHandle;
  try {
    // Neither flag exists on Windows. O_NONBLOCK: the open returns at once, whatever kind of file it is.
    handle = await fsp.open(file, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  } catch (err) {
    throw (err as NodeJS.ErrnoException).code === 'ELOOP' ? refused() : err;
  }
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > maxBytes) throw refused();
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

/* ───────────────────────────── The header ───────────────────────────── */

export const PROTECTED_FILE = 'protected.json';
/** Added to the name of every encrypted file. */
export const ENC = '.enc';

/** A date and time as Homewick writes them. Anything else in a backup's folder is not taken for one. */
export const isTimestamp = (s: unknown): s is string => timestamp.safeParse(s).success;
const timestamp = z.iso.datetime({ offset: true });

const headerSchema = z.object({
  format: z.literal('homewick-protected-backup'),
  formatVersion: z.literal(1),
  name: z.string(),
  kind: z.enum(['nightly', 'manual', 'pre-upgrade']),
  label: z.string().optional(),
  createdAt: timestamp,
  appVersion: z.string(),
  totals: z.object({ files: z.number(), bytes: z.number(), copiedBytes: z.number() }),
  keyId: z.string().min(1),
  slots: z.array(slotSchema).min(1).max(4),
  /** SHA-256 of `manifest.json.enc`, as it is on disk. */
  manifestSha256: z.string(),
});
/** `protected.json`: what a protected backup says about itself to anyone. Nothing about the household. */
export type ProtectedHeader = z.infer<typeof headerSchema>;

/** The header of a protected backup; null for an ordinary one. Throws when there is one but it cannot be used. */
export async function readProtectedHeader(dir: string): Promise<ProtectedHeader | null> {
  let text: string;
  try {
    text = await readBackupText(path.join(dir, PROTECTED_FILE), SMALL_NOTE_BYTES);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  let json: Partial<Record<'format' | 'formatVersion', unknown>> | null = null;
  try {
    json = JSON.parse(text) as Partial<Record<'format' | 'formatVersion', unknown>> | null;
  } catch {
    /* refused below */
  }
  const header = headerSchema.safeParse(json);
  if (header.success) return header.data;
  if (json?.format === 'homewick-protected-backup' && Number(json.formatVersion) > 1) throw new Error('it was protected by a newer Homewick than this one, so update Homewick first');
  throw new Error(`its ${PROTECTED_FILE} is damaged`);
}

/**
 * Do the date, kind and names in `protected.json` differ from the manifest inside? The header is readable without the
 * key; the manifest, encrypted with the key, is what counts.
 */
export const headerDiffers = (h: ProtectedHeader, m: { createdAt?: unknown; kind?: unknown; name?: unknown; label?: unknown }): boolean =>
  h.createdAt !== m.createdAt || h.kind !== m.kind || h.name !== m.name || h.label !== m.label;

/* ───────────────────────────── Encrypting files ───────────────────────────── */

const MAGIC = Buffer.from('HWBKENC\x01', 'latin1');
const SALT = 32;
const TAG = 16;
const CHUNK = 64 * 1024;

/** The file is damaged, has been changed, or is not the file it is named as. */
export class DamagedFile extends Error {}

const fileKey = (k: BackupKey, salt: Buffer, rel: string) => Buffer.from(crypto.hkdfSync('sha256', k.key, salt, `homewick-backup-file-v1:${rel}`, 32));

function nonceOf(n: number, last: boolean): Buffer {
  const nonce = Buffer.alloc(12);
  nonce.writeUIntBE(n, 5, 6);
  nonce[11] = last ? 1 : 0;
  return nonce;
}

/** A file in pieces of `size` (the last may be shorter), each with whether it is the last. An empty file is one empty piece. */
async function* pieces(file: fsp.FileHandle, size: number, start: number): AsyncGenerator<{ data: Buffer; last: boolean }> {
  let at = start;
  const read = async () => {
    const buf = Buffer.allocUnsafe(size);
    let n = 0;
    while (n < size) {
      const { bytesRead } = await file.read(buf, n, size - n, at);
      if (!bytesRead) break;
      n += bytesRead;
      at += bytesRead;
    }
    return buf.subarray(0, n);
  };
  let data = await read();
  for (;;) {
    const next = data.length === size ? await read() : Buffer.alloc(0);
    yield { data, last: next.length === 0 };
    if (next.length === 0) return;
    data = next;
  }
}

function sealChunk(key: Buffer, n: number, data: Buffer, last: boolean): Buffer {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonceOf(n, last));
  return Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
}

/** Encrypt the file `from` as `to`, which must not exist. `rel` is its path in the backup, without the `.enc`. */
export async function encryptFile(k: BackupKey, from: string, to: string, rel: string): Promise<void> {
  const src = await fsp.open(from, 'r');
  try {
    const out = await fsp.open(to, 'wx');
    try {
      const salt = crypto.randomBytes(SALT);
      const key = fileKey(k, salt, rel);
      await out.writeFile(Buffer.concat([MAGIC, salt]));
      let n = 0;
      for await (const p of pieces(src, CHUNK, 0)) await out.writeFile(sealChunk(key, n++, p.data, p.last));
    } finally {
      await out.close();
    }
  } finally {
    await src.close();
  }
}

/** The contents of an encrypted file, in pieces, each checked before it is handed over. Throws DamagedFile. */
export async function* decryptFile(k: BackupKey, from: string, rel: string): AsyncGenerator<Buffer> {
  const src = await fsp.open(from, 'r');
  try {
    const head = Buffer.alloc(MAGIC.length + SALT);
    const { bytesRead } = await src.read(head, 0, head.length, 0);
    if (bytesRead < head.length || !head.subarray(0, MAGIC.length).equals(MAGIC)) throw new DamagedFile(`${rel} is not an encrypted file this Homewick knows`);
    const key = fileKey(k, head.subarray(MAGIC.length), rel);
    let n = 0;
    for await (const { data, last } of pieces(src, CHUNK + TAG, head.length)) {
      if (data.length < TAG) throw new DamagedFile(`${rel} is cut short`);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonceOf(n++, last), { authTagLength: TAG });
      decipher.setAuthTag(data.subarray(data.length - TAG));
      const plain = decipher.update(data.subarray(0, data.length - TAG));
      try {
        decipher.final();
      } catch {
        throw new DamagedFile(`${rel} is damaged or has been changed`);
      }
      yield plain;
    }
  } finally {
    await src.close();
  }
}

/**
 * Decrypt a whole file to `to` (which must not exist), and give its size and SHA-256. For its owner only, or, when it is
 * to be `kept`, for whoever may read the encrypted file (HOMEWICK_UMASK), as a copy of an ordinary backup is.
 */
export async function decryptTo(k: BackupKey, from: string, to: string, rel: string, kept = false): Promise<{ bytes: number; sha256: string }> {
  // Opening with the mode, not setting it afterwards, leaves HOMEWICK_UMASK the last word: a share or a USB disk can
  // report every file as readable by everyone. The owner can always read and write it, as the live database must be.
  const out = await fsp.open(to, 'wx', kept ? ((await fsp.stat(from)).mode & 0o666) | 0o600 : 0o600);
  try {
    return await digest(decryptFile(k, from, rel), (chunk) => out.writeFile(chunk));
  } finally {
    await out.close();
  }
}

/** The size and SHA-256 of what an encrypted file holds, without writing it anywhere. */
export const digestEncrypted = (k: BackupKey, from: string, rel: string) => digest(decryptFile(k, from, rel));

async function digest(chunks: AsyncIterable<Buffer>, each?: (chunk: Buffer) => Promise<void>): Promise<{ bytes: number; sha256: string }> {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  for await (const chunk of chunks) {
    hash.update(chunk);
    bytes += chunk.length;
    await each?.(chunk);
  }
  return { bytes, sha256: hash.digest('hex') };
}

/** Decrypt a small file (the manifest) into memory. */
export async function decryptText(k: BackupKey, from: string, rel: string): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of decryptFile(k, from, rel)) parts.push(chunk);
  return Buffer.concat(parts).toString('utf8');
}
