import fsp from 'node:fs/promises';
import exifr from 'exifr';
import sharp, { type Metadata } from 'sharp';
import { zonedToUtc } from '../../core/util.js';
import { looksLikeImage } from '../attachments/inspect.js';
import { isJpegData, pngExif, tiffForReader } from '../attachments/location.js';
import { heldWhole, overPixelLimit, SHARP_INPUT, TOO_LARGE_REASON } from './limits.js';

/** Longest edge of the display rendition. */
export const DISPLAY_MAX = 1920;
/** Longest edge of the medium copy, made from the display rendition when a smaller screen asks for it. */
export const MEDIUM_MAX = 1280;
/** Shortest edge of the thumbnail (so square grid cells stay sharp)… */
export const THUMB_SHORT_EDGE = 400;
/** …unless that would make the long edge exceed this (panoramas). */
export const THUMB_LONG_EDGE_MAX = 800;

/**
 * What we tell people to use. HEIC is accepted too whenever the installed
 * libvips can decode HEVC (stock sharp builds cannot), so it is not promised here.
 */
export const SUPPORTED_FORMATS_LABEL = 'JPEG, PNG, WebP, GIF or AVIF';
const HEIC_REASON = "is a HEIC photo, which this server can't decode — export it as JPEG and try again";

/** The file is not something we can turn into a photo. `reason` completes the sentence `"<file name>" …`. */
export class UnsupportedImageError extends Error {
  constructor(public reason: string) {
    super(reason);
  }
}

export interface ImportedImage {
  /** Dimensions of the original after EXIF auto-orientation. */
  width: number;
  height: number;
  /** EXIF capture time as a UTC instant, or null when the file carries none. */
  takenAt: string | null;
  /** Whitelisted extension + MIME type of the original, derived from the decoded format. */
  originalExt: string;
  originalMime: string;
}

interface Format {
  ext: string;
  mime: string;
}

/** Map what sharp detected (never the client's filename or Content-Type) to an extension and MIME type. */
function detectFormat(meta: Metadata): Format | null {
  switch (meta.format) {
    case 'jpeg':
      return { ext: 'jpg', mime: 'image/jpeg' };
    case 'png':
      return { ext: 'png', mime: 'image/png' };
    case 'webp':
      return { ext: 'webp', mime: 'image/webp' };
    case 'gif':
      return { ext: 'gif', mime: 'image/gif' };
    case 'heif':
      return meta.compression === 'av1' ? { ext: 'avif', mime: 'image/avif' } : { ext: 'heic', mime: 'image/heic' };
    default:
      return null;
  }
}

/** Thumbnail size: short edge ~400px, long edge capped at 800px, never enlarged. */
export function thumbSize(width: number, height: number): { width: number; height: number } {
  let scale = Math.min(1, THUMB_SHORT_EDGE / Math.min(width, height));
  if (Math.max(width, height) * scale > THUMB_LONG_EDGE_MAX) scale = THUMB_LONG_EDGE_MAX / Math.max(width, height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Turn an EXIF timestamp ("2019:07:14 12:30:05", wall-clock, usually without a
 * zone) into a UTC instant. Uses the EXIF offset tag when the camera wrote one,
 * otherwise assumes the household timezone. Returns null for junk.
 */
export function exifDateToIso(raw: unknown, offset: unknown, tz: string, now: Date = new Date()): string | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString();
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4})[:.\-/](\d{2})[:.\-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(raw.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1, 6).map(Number);
  const s = Math.min(59, Number(m[6] ?? 0));
  if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;

  let ms: number;
  const off = typeof offset === 'string' ? /^([+-])(\d{2}):?(\d{2})$/.exec(offset.trim()) : null;
  if (off) {
    const minutes = (Number(off[2]) * 60 + Number(off[3])) * (off[1] === '-' ? -1 : 1);
    ms = Date.UTC(y, mo - 1, d, h, mi, s) - minutes * 60_000;
  } else {
    const pad = (n: number) => String(n).padStart(2, '0');
    ms = zonedToUtc(tz, `${y}-${pad(mo)}-${pad(d)}`, `${pad(h)}:${pad(mi)}`).getTime() + s * 1000;
  }
  // A camera clock set years ahead would pin the photo to the top of everything.
  if (!Number.isFinite(ms) || ms > now.getTime() + 2 * 86_400_000) return null;
  return new Date(ms).toISOString();
}

/** An EXIF block larger than this is not read for its date: cameras write at most a few tens of kilobytes. */
export const EXIF_BLOCK_MAX = 256 * 1024;

/**
 * Only the pointer to the EXIF directory and these five tags are read, so the work does not grow with what else the block
 * holds. `tiff` must stay unset: set to true, exifr reads every entry of the other directories too.
 */
const EXIF_OPTIONS = {
  ifd0: false,
  exif: { pick: ['DateTimeOriginal', 'CreateDate', 'OffsetTimeOriginal', 'OffsetTimeDigitized', 'OffsetTime'] },
  gps: false,
  interop: false,
  ifd1: false,
  // Keep the raw "YYYY:MM:DD HH:MM:SS" strings: exifr would otherwise revive
  // them in the *server's* local timezone, not the household's.
  reviveValues: false,
  translateValues: false,
  // exifr's types leave out that the first directory can be switched off.
} as object as Parameters<typeof exifr.parse>[1];

/** Read the capture time. Never throws: a photo without a usable EXIF date simply has none. */
async function readTakenAt(file: string, meta: Metadata, tz: string): Promise<string | null> {
  const pick = (tags: Record<string, unknown> | undefined | null): string | null => {
    if (!tags) return null;
    return (
      exifDateToIso(tags.DateTimeOriginal, tags.OffsetTimeOriginal ?? tags.OffsetTime, tz) ??
      exifDateToIso(tags.CreateDate, tags.OffsetTimeDigitized ?? tags.OffsetTime, tz)
    );
  };
  // exifr only ever gets a block that starts with a TIFF header, or JPEG data.
  const fromBlock = async (exif: Buffer | undefined): Promise<string | null> => {
    const block = tiffForReader(exif);
    if (!block || block.length > EXIF_BLOCK_MAX) return null;
    try {
      return pick(await exifr.parse(block, EXIF_OPTIONS));
    } catch {
      return null;
    }
  };
  // sharp hands us the EXIF block for every container it can read (JPEG, PNG, WebP, HEIF/AVIF).
  const found = await fromBlock(meta.exif);
  if (found || (meta.format !== 'jpeg' && meta.format !== 'png')) return found;
  try {
    const data = await fsp.readFile(file);
    // A PNG may keep its EXIF after the picture data, where sharp does not look.
    if (meta.format === 'png') return await fromBlock(pngExif(data));
    return isJpegData(data) ? pick(await exifr.parse(data, EXIF_OPTIONS)) : null;
  } catch {
    return null;
  }
}

/**
 * Probe an uploaded file and, if it is a photo we support, write its thumb and
 * display renditions (EXIF auto-oriented, sRGB, metadata stripped).
 *
 * Throws `UnsupportedImageError` when the file is not an importable image; any
 * renditions it started writing are left for the caller to remove.
 */
export async function importImage(src: string, dest: { thumb: string; display: string }, tz: string): Promise<ImportedImage> {
  // Only the picture formats we accept are ever handed to sharp (it would also open SVG, TIFF and others).
  if (!(await looksLikeImageFile(src))) throw new UnsupportedImageError(`isn't a supported photo format — use ${SUPPORTED_FORMATS_LABEL}`);
  // failOn 'error': phone JPEGs with harmless glitches (which only raise warnings) still import.
  // The pixel limit keeps one huge file from taking all the server's memory.
  const open = () => sharp(src, SHARP_INPUT);

  let meta: Metadata;
  try {
    meta = await open().metadata();
  } catch (err) {
    if (/pixel limit/i.test(String((err as Error | null)?.message))) throw new UnsupportedImageError(TOO_LARGE_REASON);
    if (await looksLikeHeic(src)) throw new UnsupportedImageError(HEIC_REASON);
    throw new UnsupportedImageError(`isn't a photo Homewick can open — use ${SUPPORTED_FORMATS_LABEL}`);
  }
  if (overPixelLimit(meta)) throw new UnsupportedImageError(TOO_LARGE_REASON);
  const format = detectFormat(meta);
  if (!format) throw new UnsupportedImageError(`isn't a supported photo format — use ${SUPPORTED_FORMATS_LABEL}`);

  let width = meta.width ?? 0;
  let height = meta.pageHeight ?? meta.height ?? 0;
  if (width < 1 || height < 1) throw new UnsupportedImageError('could not be read — the file looks damaged');
  // EXIF orientations 5–8 are the quarter turns: the displayed image is the other way up.
  if ((meta.orientation ?? 1) >= 5) [width, height] = [height, width];

  const thumb = thumbSize(width, height);
  try {
    const makeDisplay = () =>
      open()
        .rotate()
        .resize({ width: DISPLAY_MAX, height: DISPLAY_MAX, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 84, effort: 4 })
        .toFile(dest.display);
    const makeThumb = () =>
      open()
        .rotate()
        .resize({ width: thumb.width, height: thumb.height, fit: 'fill' })
        .webp({ quality: 78, effort: 4 })
        .toFile(dest.thumb);
    // A picture that is held whole while it is opened is opened once at a time, not twice over.
    let display;
    if (heldWhole(meta)) {
      display = await makeDisplay();
      await makeThumb();
    } else [display] = await Promise.all([makeDisplay(), makeThumb()]);
    // Trust the pixels we actually decoded over the header if they disagree
    // about which way up the photo is (e.g. HEIF transforms applied by the decoder).
    if (display.width !== display.height && display.width > display.height !== (width > height)) [width, height] = [height, width];
  } catch (err) {
    if (isFilesystemError(err)) throw err;
    if (/pixel limit/i.test(String((err as Error | null)?.message))) throw new UnsupportedImageError(TOO_LARGE_REASON);
    if (format.ext === 'heic') throw new UnsupportedImageError(HEIC_REASON);
    throw new UnsupportedImageError('could not be read — the file looks damaged');
  }

  return {
    width,
    height,
    takenAt: await readTakenAt(src, meta, tz),
    originalExt: format.ext,
    originalMime: format.mime,
  };
}

/** A smaller copy of a display rendition (already upright and without metadata). Never enlarged. */
export function mediumCopy(displayFile: string): Promise<Buffer> {
  return sharp(displayFile, SHARP_INPUT).resize({ width: MEDIUM_MAX, height: MEDIUM_MAX, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82, effort: 2 }).toBuffer();
}

/** ISO-BMFF `ftyp` brands used by HEIC/HEIF stills and bursts. */
const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']);

async function looksLikeImageFile(file: string): Promise<boolean> {
  try {
    const handle = await fsp.open(file, 'r');
    try {
      const head = Buffer.alloc(16);
      const { bytesRead } = await handle.read(head, 0, 16, 0);
      return looksLikeImage(head.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

async function looksLikeHeic(file: string): Promise<boolean> {
  try {
    const handle = await fsp.open(file, 'r');
    try {
      const head = Buffer.alloc(12);
      const { bytesRead } = await handle.read(head, 0, 12, 0);
      return bytesRead === 12 && head.toString('latin1', 4, 8) === 'ftyp' && HEIC_BRANDS.has(head.toString('latin1', 8, 12));
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

/** Disk-full / permission problems are the server's fault, not the photo's. */
function isFilesystemError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (typeof code === 'string' && /^E[A-Z]+$/.test(code)) return true;
  return /\b(ENOSPC|EACCES|EROFS|EMFILE|ENOENT)\b|unable to open for write|No space left/i.test(String((err as Error | null)?.message ?? ''));
}
