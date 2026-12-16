import fsp from 'node:fs/promises';
import sharp, { type Metadata } from 'sharp';
import { overPixelLimit, SHARP_INPUT, TOO_LARGE_REASON } from '../photos/limits.js';
import { extensionOf } from './names.js';

/**
 * Working out what an uploaded file really is. The answer comes from the bytes
 * (plus, for the container formats that all look alike inside, the extension) and
 * never from the Content-Type the client claimed. Only the kinds listed here are
 * kept; everything else is turned away with a plain explanation.
 */

export interface FileKind {
  /** What the file is served as. */
  mime: string;
  /** Extensions a file of this kind may carry; the first is added when a name has none of them. */
  exts: readonly string[];
  /** Pictures get a thumbnail and a preview. */
  image: boolean;
  /** May be shown in a browser tab (pictures and PDFs). Everything else is always a download. */
  inline: boolean;
}

const kind = (mime: string, exts: string[], flags: { image?: boolean; inline?: boolean } = {}): FileKind => ({
  mime,
  exts,
  image: flags.image ?? false,
  inline: flags.inline ?? false,
});

const JPEG = kind('image/jpeg', ['jpg', 'jpeg', 'jfif'], { image: true, inline: true });
const PNG = kind('image/png', ['png'], { image: true, inline: true });
const WEBP = kind('image/webp', ['webp'], { image: true, inline: true });
const GIF = kind('image/gif', ['gif'], { image: true, inline: true });
const AVIF = kind('image/avif', ['avif'], { image: true, inline: true });
const PDF = kind('application/pdf', ['pdf'], { inline: true });
const TEXT = kind('text/plain', ['txt', 'text', 'md', 'log']);
const CSV = kind('text/csv', ['csv']);
const RTF = kind('application/rtf', ['rtf']);
/** Zip-based documents (Office 2007+, OpenDocument): told apart by extension. */
const ZIP_DOCS: FileKind[] = [
  kind('application/vnd.openxmlformats-officedocument.wordprocessingml.document', ['docx']),
  kind('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ['xlsx']),
  kind('application/vnd.openxmlformats-officedocument.presentationml.presentation', ['pptx']),
  kind('application/vnd.oasis.opendocument.text', ['odt']),
  kind('application/vnd.oasis.opendocument.spreadsheet', ['ods']),
  kind('application/vnd.oasis.opendocument.presentation', ['odp']),
];
/** Old binary Office documents: likewise. */
const OLE_DOCS: FileKind[] = [kind('application/msword', ['doc']), kind('application/vnd.ms-excel', ['xls']), kind('application/vnd.ms-powerpoint', ['ppt'])];

const ALL_KINDS: FileKind[] = [JPEG, PNG, WEBP, GIF, AVIF, PDF, TEXT, CSV, RTF, ...ZIP_DOCS, ...OLE_DOCS];
const BY_MIME = new Map(ALL_KINDS.map((k) => [k.mime, k]));

/** The kind a stored attachment was filed under; undefined for anything we would not have kept. */
export const kindForMime = (mime: string): FileKind | undefined => BY_MIME.get(mime);

export const ALLOWED_LABEL = 'photos, PDFs, text files and office documents';
const NOT_ALLOWED = `can't be added — Homewick keeps ${ALLOWED_LABEL}`;
const DAMAGED = 'could not be read — the file looks damaged';
const HEIC_REASON = "is a HEIC photo, which this server can't open — save it as a JPEG and try again";

/** The file is not something we keep. `reason` completes the sentence `"<file name>" …`. */
export class UnsupportedFileError extends Error {
  constructor(public reason: string) {
    super(reason);
  }
}

/** Longest edge of a thumbnail. */
export const THUMB_MAX = 480;
/** How much of a text file is checked for being text. */
const TEXT_PROBE_BYTES = 256 * 1024;

export interface Inspected {
  kind: FileKind;
  /** True when a thumbnail was written. */
  hasThumb: boolean;
  /** A HEIC photo: keep the JPEG made by `convertToJpeg` instead of the upload, so every browser can show it. */
  needsJpeg: boolean;
}

const starts = (head: Buffer, bytes: number[] | string, at = 0): boolean => {
  const want = typeof bytes === 'string' ? Buffer.from(bytes, 'latin1') : Buffer.from(bytes);
  return head.length >= at + want.length && head.subarray(at, at + want.length).equals(want);
};

/** ISO-BMFF `ftyp` brands used by HEIC/HEIF and AVIF stills. */
const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1', 'avif', 'avis']);

export function looksLikeImage(head: Buffer): boolean {
  if (starts(head, [0xff, 0xd8, 0xff])) return true;
  if (starts(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return true;
  if (starts(head, 'GIF87a') || starts(head, 'GIF89a')) return true;
  if (starts(head, 'RIFF') && starts(head, 'WEBP', 8)) return true;
  return starts(head, 'ftyp', 4) && HEIF_BRANDS.has(head.toString('latin1', 8, 12));
}

async function readHead(file: string, bytes: number): Promise<Buffer> {
  const handle = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Plain text: no NUL bytes (which rules out every binary format and UTF-16) and valid UTF-8 or Latin-1-ish bytes. */
function looksLikeText(sample: Buffer): boolean {
  if (sample.includes(0)) return false;
  let control = 0;
  for (const b of sample) if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1b)) control++;
  return control <= sample.length / 100;
}

/** Disk-full / permission problems are the server's fault, not the file's. */
function isFilesystemError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (typeof code === 'string' && /^E[A-Z]+$/.test(code)) return true;
  return /\b(ENOSPC|EACCES|EROFS|EMFILE|ENOENT)\b|unable to open for write|No space left/i.test(String((err as Error | null)?.message ?? ''));
}

const open = (src: string) => sharp(src, SHARP_INPUT);

const overLimit = (err: unknown): boolean => /pixel limit/i.test(String((err as Error | null)?.message));

/** Small JPEG preview: turned the right way up (EXIF), transparency on white, never enlarged. */
export async function writeThumb(src: string, dest: string): Promise<void> {
  await open(src)
    .rotate()
    .resize({ width: THUMB_MAX, height: THUMB_MAX, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 78, mozjpeg: true })
    .toFile(dest);
}

/** Full-size JPEG copy of a picture, turned the right way up. Returns its size in bytes. */
export async function convertToJpeg(src: string, dest: string): Promise<number> {
  const info = await open(src).rotate().flatten({ background: '#ffffff' }).jpeg({ quality: 90, mozjpeg: true }).toFile(dest);
  return info.size;
}

async function inspectImage(src: string, thumbDest: string): Promise<Inspected> {
  let meta: Metadata;
  try {
    meta = await open(src).metadata();
  } catch (err) {
    if (overLimit(err)) throw new UnsupportedFileError(TOO_LARGE_REASON);
    const head = await readHead(src, 12);
    const brand = head.toString('latin1', 8, 12);
    if (starts(head, 'ftyp', 4) && !brand.startsWith('avi')) throw new UnsupportedFileError(HEIC_REASON);
    throw new UnsupportedFileError(DAMAGED);
  }
  let found: FileKind | null = null;
  let heic = false;
  switch (meta.format) {
    case 'jpeg':
      found = JPEG;
      break;
    case 'png':
      found = PNG;
      break;
    case 'webp':
      found = WEBP;
      break;
    case 'gif':
      found = GIF;
      break;
    case 'heif':
      if (meta.compression === 'av1') found = AVIF;
      else {
        found = JPEG;
        heic = true;
      }
      break;
    default:
      break;
  }
  if (!found) throw new UnsupportedFileError(NOT_ALLOWED);
  if (overPixelLimit(meta)) throw new UnsupportedFileError(TOO_LARGE_REASON);
  if ((meta.width ?? 0) < 1 || (meta.height ?? 0) < 1) throw new UnsupportedFileError(DAMAGED);
  try {
    await writeThumb(src, thumbDest);
  } catch (err) {
    if (isFilesystemError(err)) throw err;
    if (overLimit(err)) throw new UnsupportedFileError(TOO_LARGE_REASON);
    throw new UnsupportedFileError(heic ? HEIC_REASON : DAMAGED);
  }
  return { kind: found, hasThumb: true, needsJpeg: heic };
}

const MACROS = "has macros, which Homewick doesn't keep — save it as an ordinary document and try again";

/**
 * Office 2007+ files carry a `[Content_Types].xml` part, OpenDocument files start with a `mimetype`
 * entry naming their type. Anything else is just an archive with a borrowed name, and archives are
 * not kept. Macro projects are refused too (a .docx should never have one).
 */
async function checkZipDocument(src: string, doc: FileKind): Promise<void> {
  const bytes = await fsp.readFile(src);
  if (doc.mime.startsWith('application/vnd.oasis.opendocument')) {
    // The first entry is "mimetype", stored uncompressed, holding the document's type.
    const nameLen = bytes.length >= 30 ? bytes.readUInt16LE(26) : 0;
    const extraLen = bytes.length >= 30 ? bytes.readUInt16LE(28) : 0;
    const name = bytes.toString('latin1', 30, 30 + nameLen);
    const body = bytes.toString('latin1', 30 + nameLen + extraLen, 30 + nameLen + extraLen + 80);
    if (name !== 'mimetype' || !body.startsWith('application/vnd.oasis.opendocument')) throw new UnsupportedFileError(NOT_ALLOWED);
  } else if (!bytes.includes('[Content_Types].xml', 0, 'latin1')) {
    throw new UnsupportedFileError(NOT_ALLOWED);
  }
  if (bytes.includes('vbaProject.bin', 0, 'latin1')) throw new UnsupportedFileError(MACROS);
}

/**
 * Decide what an upload is and, for a picture, write its thumbnail to `thumbDest`.
 * Throws `UnsupportedFileError` for anything we do not keep; a thumbnail it started
 * writing is left for the caller to remove.
 */
export async function inspectUpload(src: string, filename: string, declaredMime: string, thumbDest: string): Promise<Inspected> {
  const head = await readHead(src, 1024);
  if (head.length === 0) throw new UnsupportedFileError('is empty');
  if (looksLikeImage(head)) return inspectImage(src, thumbDest);

  const plain = (found: FileKind): Inspected => ({ kind: found, hasThumb: false, needsJpeg: false });
  const ext = extensionOf(filename);

  // Acrobat accepts the marker anywhere in the first kilobyte, so some scanners put a few bytes before it.
  if (head.includes('%PDF-')) return plain(PDF);
  if (starts(head, '{\\rtf')) return plain(RTF);
  if (starts(head, [0x50, 0x4b, 0x03, 0x04])) {
    const doc = ZIP_DOCS.find((k) => k.exts.includes(ext));
    if (!doc) throw new UnsupportedFileError(NOT_ALLOWED);
    // A zip with a document's name is not a document: look for the parts every real one has.
    await checkZipDocument(src, doc);
    return plain(doc);
  }
  if (starts(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    const doc = OLE_DOCS.find((k) => k.exts.includes(ext));
    if (doc) return plain(doc);
    throw new UnsupportedFileError(NOT_ALLOWED);
  }

  // Text is recognised by its extension only: web pages, SVG drawings and scripts are text too, and are not wanted.
  const text = [TEXT, CSV].find((k) => k.exts.includes(ext)) ?? (!ext && /^text\/plain\b/i.test(declaredMime) ? TEXT : null);
  if (text) {
    if (!looksLikeText(await readHead(src, TEXT_PROBE_BYTES))) throw new UnsupportedFileError("doesn't look like a text file");
    return plain(text);
  }
  throw new UnsupportedFileError(NOT_ALLOWED);
}
