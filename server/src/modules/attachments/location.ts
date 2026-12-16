import zlib from 'node:zlib';
import exifr from 'exifr';
import sharp, { type Sharp } from 'sharp';
import { SHARP_INPUT_LENIENT } from '../photos/limits.js';

/**
 * Taking a picture's location out on its way to someone, without touching the stored file.
 *
 * Phones write where a photo was taken into its EXIF "GPS" block (and sometimes into XMP as text).
 * Homewick keeps every upload exactly as it came in and removes the location whenever a picture is
 * served, unless the person who owns it chose to keep it (a private album's setting, or the
 * uploader of an attachment). Renditions made by sharp (thumbnails, display copies, converted HEIC)
 * never carry metadata in the first place.
 *
 * How: every EXIF block in the file (JPEG APP1 and the extra images of a multi-picture JPEG, PNG
 * eXIf, WebP EXIF, the Exif item of HEIC/AVIF) is a little TIFF structure. Its GPS directory is
 * emptied in place — entries and their values overwritten with zeros, the entry count set to 0 —
 * and XMP location fields are blanked with spaces. Nothing changes length, so no offsets move and
 * the picture's pixels, orientation, date and camera details are untouched. PNG chunk checksums are
 * recomputed. Afterwards the result is checked again; if any location is still found (an unusual
 * container, compressed XMP) the picture is re-encoded by sharp, which keeps no metadata at all.
 */

export interface LocationFree {
  data: Buffer;
  /** False when there was no location to remove: `data` is the input. */
  changed: boolean;
  /** Set when the picture had to be re-encoded and its type changed (a HEIC original becomes a JPEG). */
  mime?: string;
  ext?: string;
}

const GPS_TAG = 0x8825;
const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 };
const MAX_ENTRIES = 512;

type Range = [number, number];

interface Tiff {
  buf: Buffer;
  start: number;
  le: boolean;
}

const u16 = (t: Tiff, off: number) => (t.le ? t.buf.readUInt16LE(t.start + off) : t.buf.readUInt16BE(t.start + off));
const u32 = (t: Tiff, off: number) => (t.le ? t.buf.readUInt32LE(t.start + off) : t.buf.readUInt32BE(t.start + off));
const fits = (t: Tiff, off: number, len: number) => off >= 8 && t.start + off + len <= t.buf.length;

function tiffAt(buf: Buffer, start: number): Tiff | null {
  if (start < 0 || start + 8 > buf.length) return null;
  const a = buf[start];
  const b = buf[start + 1];
  let le: boolean;
  if (a === 0x49 && b === 0x49) le = true;
  else if (a === 0x4d && b === 0x4d) le = false;
  else return null;
  const t: Tiff = { buf, start, le };
  return u16(t, 2) === 42 ? t : null;
}

/** A directory's entry count, when the directory is plausible and lies inside the buffer. */
function entryCount(t: Tiff, ifd: number): number | null {
  if (!fits(t, ifd, 2)) return null;
  const n = u16(t, ifd);
  if (n > MAX_ENTRIES || !fits(t, ifd, 2 + 12 * n)) return null;
  // Entries are sorted by tag and use known types: a cheap test that this really is a directory.
  let last = -1;
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + 12 * i;
    const tag = u16(t, e);
    if (tag < last || !TYPE_SIZE[u16(t, e + 2)]) return null;
    last = tag;
  }
  return n;
}

/** Where the GPS directory of a TIFF block is, if it has one (IFD0, then the IFD1 thumbnail directory). */
function gpsDirectories(t: Tiff): number[] {
  const found: number[] = [];
  let ifd = u32(t, 4);
  const seen = new Set<number>();
  for (let hop = 0; hop < 4 && ifd !== 0 && !seen.has(ifd); hop++) {
    seen.add(ifd);
    const n = entryCount(t, ifd);
    if (n === null) break;
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + 12 * i;
      if (u16(t, e) === GPS_TAG) {
        const gps = u32(t, e + 8);
        if (entryCount(t, gps) !== null) found.push(gps);
      }
    }
    if (!fits(t, ifd + 2 + 12 * n, 4)) break;
    ifd = u32(t, ifd + 2 + 12 * n);
  }
  return found;
}

/** Empty one GPS directory in place. Returns the byte ranges it changed. */
function emptyGps(t: Tiff, gps: number): Range[] {
  const n = entryCount(t, gps) ?? 0;
  if (n === 0) return [];
  const changed: Range[] = [];
  for (let i = 0; i < n; i++) {
    const e = gps + 2 + 12 * i;
    const size = (TYPE_SIZE[u16(t, e + 2)] ?? 1) * u32(t, e + 4);
    if (size > 4) {
      const at = u32(t, e + 8);
      if (fits(t, at, size)) {
        t.buf.fill(0, t.start + at, t.start + at + size);
        changed.push([t.start + at, t.start + at + size]);
      }
    }
  }
  t.buf.fill(0, t.start + gps + 2, t.start + gps + 2 + 12 * n);
  if (t.le) t.buf.writeUInt16LE(0, t.start + gps);
  else t.buf.writeUInt16BE(0, t.start + gps);
  changed.push([t.start + gps, t.start + gps + 2 + 12 * n]);
  return changed;
}

const EXIF_MARK = Buffer.from('Exif\0\0', 'latin1');
/** Bare TIFF headers with the first directory straight after them, as PNG eXIf and WebP EXIF chunks carry them. */
const BARE_TIFF = [Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]), Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08])];

/** Every EXIF/TIFF block in the file. */
function tiffBlocks(buf: Buffer): Tiff[] {
  const starts = new Set<number>();
  for (let at = buf.indexOf(EXIF_MARK); at !== -1; at = buf.indexOf(EXIF_MARK, at + 1)) starts.add(at + EXIF_MARK.length);
  for (const head of BARE_TIFF) for (let at = buf.indexOf(head); at !== -1; at = buf.indexOf(head, at + 1)) starts.add(at);
  const out: Tiff[] = [];
  for (const s of starts) {
    const t = tiffAt(buf, s);
    if (t) out.push(t);
  }
  return out;
}

/* ───────── XMP ───────── */

const XMP_OPEN = Buffer.from('<x:xmpmeta', 'latin1');
const XMP_CLOSE = Buffer.from('</x:xmpmeta>', 'latin1');
/** `exif:GPSLatitude="…"`, `drone-dji:GpsLongitude='…'` */
const GPS_ATTR = /\b[A-Za-z][\w.-]*:gps[A-Za-z]*\s*=\s*(["'])([^"']*)\1/gi;
/** `<exif:GPSLatitude>…</exif:GPSLatitude>` (may hold an rdf:Seq) */
const GPS_ELEMENT = /<([A-Za-z][\w.-]*:gps[A-Za-z]*)(?:\s[^>]*)?>([\s\S]*?)<\/\1\s*>/gi;

function xmpPackets(buf: Buffer): Range[] {
  const out: Range[] = [];
  for (let at = buf.indexOf(XMP_OPEN); at !== -1; at = buf.indexOf(XMP_OPEN, at + 1)) {
    const end = buf.indexOf(XMP_CLOSE, at);
    if (end === -1) break;
    out.push([at, end + XMP_CLOSE.length]);
  }
  return out;
}

/** Blank the location fields of every XMP packet with spaces (same length). */
function blankXmp(buf: Buffer): Range[] {
  const changed: Range[] = [];
  for (const [s, e] of xmpPackets(buf)) {
    const text = buf.toString('latin1', s, e);
    const blank = (from: number, len: number) => {
      if (len <= 0) return;
      if (/^\s*$/.test(buf.toString('latin1', s + from, s + from + len))) return;
      buf.fill(0x20, s + from, s + from + len);
      changed.push([s + from, s + from + len]);
    };
    for (const m of text.matchAll(GPS_ATTR)) blank(m.index! + m[0].length - 1 - m[2].length, m[2].length);
    for (const m of text.matchAll(GPS_ELEMENT)) blank(m.index! + m[0].indexOf('>') + 1, m[2].length);
  }
  return changed;
}

function xmpHasLocation(buf: Buffer): boolean {
  for (const [s, e] of xmpPackets(buf)) {
    const text = buf.toString('latin1', s, e);
    for (const m of text.matchAll(GPS_ATTR)) if (m[2].trim()) return true;
    for (const m of text.matchAll(GPS_ELEMENT)) if (m[2].trim()) return true;
  }
  return false;
}

/* ───────── PNG checksums ───────── */

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function fixPngChecksums(buf: Buffer, changed: Range[]): void {
  if (!buf.subarray(0, 8).equals(PNG_SIG)) return;
  let at = 8;
  while (at + 12 <= buf.length) {
    const len = buf.readUInt32BE(at);
    const dataEnd = at + 8 + len;
    if (dataEnd + 4 > buf.length) return;
    if (changed.some(([s, e]) => s < dataEnd && e > at + 4)) buf.writeUInt32BE(zlib.crc32(buf.subarray(at + 4, dataEnd)) >>> 0, dataEnd);
    at = dataEnd + 4;
  }
}

/* ───────── Public ───────── */

/** Does this picture say where it was taken? Looks at every EXIF block and XMP packet, then asks exifr. */
export async function hasLocation(buf: Buffer): Promise<boolean> {
  for (const t of tiffBlocks(buf)) for (const gps of gpsDirectories(t)) if ((entryCount(t, gps) ?? 0) > 0) return true;
  if (xmpHasLocation(buf)) return true;
  const named = (found: { latitude?: number; longitude?: number } | undefined) => Boolean(found && (Number.isFinite(found.latitude) || Number.isFinite(found.longitude)));
  try {
    if (named((await exifr.gps(buf)) as { latitude?: number; longitude?: number } | undefined)) return true;
  } catch {
    // exifr cannot open every container (WebP, for one): ask it about the EXIF block sharp pulls out instead, which also
    // catches a directory our own scan could not walk because its entries are out of order.
    try {
      const { exif } = await sharp(buf, SHARP_INPUT_LENIENT).metadata();
      if (exif && exif.length > 8) {
        const block = exif.subarray(0, 6).toString('latin1') === 'Exif\0\0' ? exif.subarray(6) : exif;
        if (named((await exifr.gps(block)) as { latitude?: number; longitude?: number } | undefined)) return true;
      }
    } catch {
      /* nothing readable: our own scan above is what counts */
    }
  }
  return false;
}

const REENCODE: Record<string, { mime: string; ext: string; run: (s: Sharp) => Sharp }> = {
  jpeg: { mime: 'image/jpeg', ext: 'jpg', run: (s) => s.jpeg({ quality: 92, mozjpeg: true }) },
  png: { mime: 'image/png', ext: 'png', run: (s) => s.png() },
  webp: { mime: 'image/webp', ext: 'webp', run: (s) => s.webp({ quality: 92 }) },
  gif: { mime: 'image/gif', ext: 'gif', run: (s) => s.gif() },
};

/**
 * The picture without its location. Never changes `input`. Throws only when the location could
 * not be removed at all (the caller must then not send the picture).
 */
export async function withoutLocation(input: Buffer): Promise<LocationFree> {
  if (!(await hasLocation(input))) return { data: input, changed: false };
  const buf = Buffer.from(input);
  const changed: Range[] = [];
  for (const t of tiffBlocks(buf)) for (const gps of gpsDirectories(t)) changed.push(...emptyGps(t, gps));
  changed.push(...blankXmp(buf));
  fixPngChecksums(buf, changed);
  if (!(await hasLocation(buf))) return { data: buf, changed: true };

  // Something we could not edit in place: make a clean copy instead (sharp keeps no metadata unless asked).
  const meta = await sharp(input, SHARP_INPUT_LENIENT).metadata();
  const animated = (meta.pages ?? 1) > 1;
  const format = meta.format && REENCODE[meta.format] ? meta.format : meta.format === 'heif' && meta.compression === 'av1' ? 'avif' : 'jpeg';
  if (format === 'avif') {
    const data = await sharp(input, SHARP_INPUT_LENIENT).rotate().avif({ quality: 70 }).toBuffer();
    return { data, changed: true, mime: 'image/avif', ext: 'avif' };
  }
  const r = REENCODE[format] ?? REENCODE.jpeg;
  const data = await r.run(sharp(input, { ...SHARP_INPUT_LENIENT, animated }).rotate()).toBuffer();
  if (await hasLocation(data)) throw new Error('The location could not be removed from this picture');
  return { data, changed: true, mime: r.mime, ext: r.ext };
}
