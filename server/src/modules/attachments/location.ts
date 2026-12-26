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
 * and XMP location fields are blanked with spaces, as is the position of a video saved after the
 * picture (a motion photo). A location in a packed or hex-written PNG text chunk cannot be edited
 * in place, so such a picture is re-encoded. Nothing changes length, so no offsets move and
 * the picture's pixels, orientation, date and camera details are untouched. PNG chunk checksums are
 * recomputed. Afterwards the result is checked again; if any location is still found (an unusual
 * container or directory) the picture is re-encoded by sharp, which keeps no metadata at all.
 *
 * All of this runs while everyone else's requests wait, so it takes time in step with the size of the file, and there
 * are firm limits (below) on how much a picture's metadata can ask for. Past any of them the picture
 * is not edited but re-encoded. exifr, the second opinion, is only ever given JPEG data or a block
 * that starts with a TIFF header.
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

/** Far more than any camera or photo editor writes. */
const LIMITS = {
  /** Places in the file that could start an EXIF block. */
  exifBlocks: 64,
  /** Pointers to a GPS directory, over all the blocks. */
  gpsPointers: 64,
  /** Bytes of GPS values to be cleared, over all the directories. */
  gpsBytes: 256 * 1024,
  /** Size of an EXIF block handed to exifr. */
  readerBytes: 1024 * 1024,
  xmpPackets: 64,
  xmpBytes: 8 * 1024 * 1024,
  /** XMP names containing ":gps". */
  xmpNames: 1000,
};

/** A limit was passed: the picture is re-encoded instead of being looked through. */
class TooMuchMetadata extends Error {}

const within = (value: number, limit: number): void => {
  if (value > limit) throw new TooMuchMetadata();
};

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

/** Where the GPS directories of a TIFF block are (IFD0, then the IFD1 thumbnail directory). */
function gpsDirectories(t: Tiff, tally: { pointers: number }): number[] {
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
        within(++tally.pointers, LIMITS.gpsPointers);
        const gps = u32(t, e + 8);
        if (entryCount(t, gps) !== null) found.push(gps);
      }
    }
    if (!fits(t, ifd + 2 + 12 * n, 4)) break;
    ifd = u32(t, ifd + 2 + 12 * n);
  }
  return found;
}

/** A GPS directory with something in it, and the values its entries keep elsewhere in the file. */
interface GpsDirectory {
  t: Tiff;
  gps: number;
  entries: number;
  values: Range[];
}

function gpsContents(t: Tiff, gps: number, tally: { bytes: number }): GpsDirectory {
  const entries = entryCount(t, gps) ?? 0;
  const values: Range[] = [];
  for (let i = 0; i < entries; i++) {
    const e = gps + 2 + 12 * i;
    const size = (TYPE_SIZE[u16(t, e + 2)] ?? 1) * u32(t, e + 4);
    if (size > 4) {
      const at = u32(t, e + 8);
      if (fits(t, at, size)) {
        tally.bytes += size;
        within(tally.bytes, LIMITS.gpsBytes);
        values.push([t.start + at, t.start + at + size]);
      }
    }
  }
  return { t, gps, entries, values };
}

/** Empty the GPS directories in place. Returns the byte ranges it changed. */
function emptyGps(buf: Buffer, directories: GpsDirectory[]): Range[] {
  const changed: Range[] = [];
  for (const { values } of directories) {
    for (const [from, to] of values) {
      buf.fill(0, from, to);
      changed.push([from, to]);
    }
  }
  for (const { t, gps, entries } of directories) {
    const at = t.start + gps;
    buf.fill(0, at + 2, at + 2 + 12 * entries);
    if (t.le) buf.writeUInt16LE(0, at);
    else buf.writeUInt16BE(0, at);
    changed.push([at, at + 2 + 12 * entries]);
  }
  return changed;
}

/* ───────── PNG chunks ───────── */

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Every whole chunk of a PNG, to the end of the file. Nothing for other pictures. */
function* pngChunks(buf: Buffer): Generator<{ at: number; dataEnd: number }> {
  if (!buf.subarray(0, 8).equals(PNG_SIG)) return;
  let at = 8;
  while (at + 12 <= buf.length) {
    const dataEnd = at + 8 + buf.readUInt32BE(at);
    if (dataEnd + 4 > buf.length) return;
    yield { at, dataEnd };
    at = dataEnd + 4;
  }
}

const PNG_EXIF = Buffer.from('eXIf', 'latin1').readUInt32BE(0);

/** What the first eXIf chunk of a PNG holds. It may come after the picture data, where sharp does not look. */
export function pngExif(buf: Buffer): Buffer | undefined {
  for (const { at, dataEnd } of pngChunks(buf)) if (buf.readUInt32BE(at + 4) === PNG_EXIF) return buf.subarray(at + 8, dataEnd);
  return undefined;
}

/* ───────── EXIF blocks ───────── */

const EXIF_MARK = Buffer.from('Exif\0\0', 'latin1');
/** Bare TIFF headers with the first directory straight after them, as PNG eXIf and WebP EXIF chunks carry them. */
const BARE_TIFF = [Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]), Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08])];

/** Every EXIF/TIFF block in the file. */
function tiffBlocks(buf: Buffer): Tiff[] {
  const starts = new Set<number>();
  const add = (start: number) => {
    starts.add(start);
    within(starts.size, LIMITS.exifBlocks);
  };
  for (let at = buf.indexOf(EXIF_MARK); at !== -1; at = buf.indexOf(EXIF_MARK, at + 1)) add(at + EXIF_MARK.length);
  for (const head of BARE_TIFF) for (let at = buf.indexOf(head); at !== -1; at = buf.indexOf(head, at + 1)) add(at);
  // A PNG may keep its first directory further on, so its eXIf chunks are found by name too.
  for (const { at, dataEnd } of pngChunks(buf)) if (buf.readUInt32BE(at + 4) === PNG_EXIF && dataEnd - at >= 16) add(at + 8);
  const out: Tiff[] = [];
  for (const s of starts) {
    const t = tiffAt(buf, s);
    if (t) out.push(t);
  }
  return out;
}

/**
 * An EXIF block as exifr may be given it: without its "Exif\0\0" marker, and starting with a TIFF
 * header. Anything else is null.
 */
export function tiffForReader(exif: Buffer | undefined): Buffer | null {
  if (!exif) return null;
  const block = exif.subarray(0, 6).equals(EXIF_MARK) ? exif.subarray(6) : exif;
  const head = block.length > 8 ? block.readUInt32BE(0) : 0;
  return head === 0x49492a00 || head === 0x4d4d002a ? block : null;
}

/** True when the bytes start as a JPEG does: the only whole file exifr is given. */
export const isJpegData = (buf: Buffer): boolean => buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;

/* ───────── XMP ───────── */

/** An XMP packet, with its usual wrapper or (second) without it. */
const XMP_ELEMENTS = [
  ['<x:xmpmeta', '</x:xmpmeta>'],
  ['<rdf:RDF', '</rdf:RDF>'],
].map(([open, close]) => ({ open: Buffer.from(open!, 'latin1'), close: Buffer.from(close!, 'latin1') }));
/** The part of `exif:GPSLatitude` that marks a location name, in an attribute or an element. */
const GPS_NAME = /:gps[A-Za-z]*/gi;
const CLOSING_TAG = /<\/([A-Za-z][\w.-]*:gps[A-Za-z]*)\s*>/gi;
const NAME_CHAR = /[\w.-]/;
const ATTR_START = /\s*=\s*(["'])/y;
const QUOTE = /["']/g;

/** The XMP packets, none inside another. */
function xmpPackets(buf: Buffer): Range[] {
  const out: Range[] = [];
  let bytes = 0;
  for (const { open, close } of XMP_ELEMENTS) {
    const taken = [...out];
    let at = buf.indexOf(open);
    while (at !== -1) {
      const around = taken.find(([s, e]) => at >= s && at < e);
      if (around) {
        at = buf.indexOf(open, around[1]);
        continue;
      }
      const found = buf.indexOf(close, at);
      if (found === -1) break;
      const end = found + close.length;
      out.push([at, end]);
      within(out.length, LIMITS.xmpPackets);
      bytes += end - at;
      within(bytes, LIMITS.xmpBytes);
      at = buf.indexOf(open, end);
    }
  }
  return out;
}

/* ───────── Video after the picture ───────── */

/** The MP4 box a phone's camera writes a video's position in: size, "©xyz", length, language, "+51.5-000.1/". */
const MP4_PLACE = Buffer.from([0xa9, 0x78, 0x79, 0x7a]);

/** The written positions of videos in the file (a motion photo keeps one after the picture), as ranges. */
function videoPlaces(buf: Buffer): Range[] {
  const out: Range[] = [];
  for (let at = buf.indexOf(MP4_PLACE); at !== -1; at = buf.indexOf(MP4_PLACE, at + 1)) {
    if (at < 4 || at + 8 > buf.length) continue;
    const size = buf.readUInt32BE(at - 4);
    const length = buf.readUInt16BE(at + 4);
    const from = at + 8;
    if (size > 128 || size < 12 + length || from + length > buf.length) continue;
    if (!/^[+-]\d/.test(buf.toString('latin1', from, from + Math.min(length, 2)))) continue;
    out.push([from, from + length]);
    within(out.length, LIMITS.xmpPackets);
  }
  return out;
}

/* ───────── PNG text that cannot be edited where it is ───────── */

const PNG_TEXT = new Set(['tEXt', 'zTXt', 'iTXt']);

/**
 * The text of a PNG chunk that a search of the file itself cannot read: one that is packed, or one of the
 * "Raw profile type" chunks, which spell an EXIF or XMP block out in hex. Null for any other chunk.
 */
function hiddenText(type: string, data: Buffer, tally: { chunks: number; bytes: number }): Buffer | null {
  const zero = data.indexOf(0);
  if (zero === -1) return null;
  const hex = data.subarray(0, zero).toString('latin1').startsWith('Raw profile type');
  let at = zero + 1;
  let packed = false;
  if (type === 'zTXt') {
    packed = true;
    at += 1;
  } else if (type === 'iTXt') {
    packed = data[at] === 1;
    at += 2;
    // The language and the translated keyword.
    for (let i = 0; i < 2; i++) {
      const next = data.indexOf(0, at);
      if (next === -1) return null;
      at = next + 1;
    }
  }
  if (!packed && !hex) return null;
  within(++tally.chunks, LIMITS.xmpPackets);
  const room = LIMITS.xmpBytes - tally.bytes;
  let text = data.subarray(at);
  if (packed) {
    try {
      text = zlib.inflateSync(text, { maxOutputLength: Math.max(1, room) });
    } catch (err) {
      if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw new TooMuchMetadata();
      return null; // damaged: nobody can read it
    }
  }
  within((tally.bytes += text.length), LIMITS.xmpBytes);
  if (!hex) return text;
  // A new line, the profile's name, its length, then the bytes in hex.
  const written = text.toString('latin1').trimStart().split('\n').slice(2).join('');
  return Buffer.from(written.replace(/\s+/g, ''), 'hex');
}

/** True when such a chunk says where the picture was taken. */
function hiddenPlace(buf: Buffer): boolean {
  const tally = { chunks: 0, bytes: 0 };
  for (const { at, dataEnd } of pngChunks(buf)) {
    const type = buf.toString('latin1', at + 4, at + 8);
    if (!PNG_TEXT.has(type)) continue;
    const text = hiddenText(type, buf.subarray(at + 8, dataEnd), tally);
    if (!text) continue;
    const inside = scan(text);
    if (!inside) throw new TooMuchMetadata();
    if (inside.directories.length || inside.blank.length || inside.hidden) return true;
  }
  return false;
}

/**
 * The location values of one XMP packet that are not blank, as ranges within it:
 * `exif:GPSLatitude="…"` and `<exif:GPSLatitude>…</exif:GPSLatitude>` (which may hold an rdf:Seq).
 * The packet is read in one pass.
 */
function gpsFields(text: string, tally: { names: number }): Range[] {
  const names: { at: number; end: number }[] = [];
  for (const m of text.matchAll(GPS_NAME)) {
    within(++tally.names, LIMITS.xmpNames);
    names.push({ at: m.index, end: m.index + m[0].length });
  }
  if (!names.length) return [];
  const closings = new Map<string, { tags: Range[]; next: number }>();
  for (const m of text.matchAll(CLOSING_TAG)) {
    const name = m[1]!.toLowerCase();
    const known = closings.get(name) ?? { tags: [], next: 0 };
    known.tags.push([m.index, m.index + m[0].length]);
    closings.set(name, known);
  }

  const out: Range[] = [];
  const keep = (from: number, to: number) => {
    if (/\S/.test(text.slice(from, to))) out.push([from, to]);
  };
  let attributeDone = 0;
  let elementDone = 0;
  let gt = -2;
  for (const { at, end } of names) {
    let start = at;
    while (start > 0 && NAME_CHAR.test(text[start - 1]!)) start--;
    if (start === at) continue;

    ATTR_START.lastIndex = end;
    const attr = start >= attributeDone && /(^|[.-])[A-Za-z]/.test(text.slice(start, at)) ? ATTR_START.exec(text) : null;
    if (attr) {
      const from = ATTR_START.lastIndex;
      QUOTE.lastIndex = from;
      const close = QUOTE.exec(text);
      if (close && close[0] === attr[1]) {
        keep(from, close.index);
        attributeDone = close.index + 1;
      }
    }

    if (start - 1 < elementDone || text[start - 1] !== '<' || !/[A-Za-z]/.test(text[start]!)) continue;
    if (text[end] !== '>' && !/\s/.test(text[end] ?? '')) continue;
    // Where the opening tag ends. The last answer is kept and used again.
    if (gt !== -1 && gt < end) gt = text.indexOf('>', end);
    if (gt === -1) continue;
    const closing = closings.get(text.slice(start, end).toLowerCase());
    if (!closing) continue;
    while (closing.next < closing.tags.length && closing.tags[closing.next]![0] <= gt) closing.next++;
    const tag = closing.tags[closing.next];
    if (!tag) continue;
    keep(gt + 1, tag[0]);
    elementDone = tag[1];
  }
  return out;
}

/* ───────── What a picture holds ───────── */

interface Found {
  directories: GpsDirectory[];
  /** Written locations (XMP values, a video's position), as ranges of the whole file. */
  blank: Range[];
  /** There is a location that cannot be edited where it is. */
  hidden: boolean;
}

/** One look through the file. Null when it passes a limit. */
function scan(buf: Buffer): Found | null {
  try {
    const directories: GpsDirectory[] = [];
    const seen = new Set<number>();
    const tally = { pointers: 0, bytes: 0, names: 0 };
    for (const t of tiffBlocks(buf)) {
      for (const gps of gpsDirectories(t, tally)) {
        if (seen.has(t.start + gps)) continue;
        seen.add(t.start + gps);
        const directory = gpsContents(t, gps, tally);
        if (directory.entries > 0) directories.push(directory);
      }
    }
    const blank: Range[] = videoPlaces(buf);
    for (const [s, e] of xmpPackets(buf)) for (const [from, to] of gpsFields(buf.toString('latin1', s, e), tally)) blank.push([s + from, s + to]);
    return { directories, blank, hidden: hiddenPlace(buf) };
  } catch (err) {
    if (err instanceof TooMuchMetadata) return null;
    throw err;
  }
}

/* ───────── PNG checksums ───────── */

function fixPngChecksums(buf: Buffer, changed: Range[]): void {
  // In order and not overlapping, so that they and the chunks are walked through together.
  const merged: Range[] = [];
  for (const [s, e] of [...changed].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  if (!merged.length) return;
  let next = 0;
  for (const { at, dataEnd } of pngChunks(buf)) {
    while (next < merged.length && merged[next]![1] <= at + 4) next++;
    if (next === merged.length) return;
    if (merged[next]![0] < dataEnd) buf.writeUInt32BE(zlib.crc32(buf.subarray(at + 4, dataEnd)) >>> 0, dataEnd);
  }
}

/* ───────── Public ───────── */

type Position = { latitude?: number; longitude?: number } | undefined;

/** What exifr makes of the picture: it reads directories our own look does not, such as ones out of order. */
async function readerFindsLocation(buf: Buffer): Promise<boolean> {
  const named = (found: Position) => Boolean(found && (Number.isFinite(found.latitude) || Number.isFinite(found.longitude)));
  const ask = async (data: Buffer) => named((await exifr.gps(data)) as Position);
  const askBlock = async (exif: Buffer | undefined) => {
    const block = tiffForReader(exif);
    if (!block) return false;
    // Too big to hand over, so not known to be free of a location.
    if (block.length > LIMITS.readerBytes) return true;
    try {
      return await ask(block);
    } catch {
      return false; // nothing readable: our own scan is what counts
    }
  };
  if (isJpegData(buf)) {
    try {
      return await ask(buf);
    } catch {
      // A JPEG exifr cannot walk: ask about the EXIF block sharp pulls out instead.
    }
  } else if (await askBlock(pngExif(buf))) {
    return true;
  }
  try {
    const { exif } = await sharp(buf, SHARP_INPUT_LENIENT).metadata();
    return await askBlock(exif);
  } catch {
    return false; // sharp cannot open it: our own scan is what counts
  }
}

/**
 * Does this picture say where it was taken? Looks at every EXIF block and XMP packet, then asks exifr.
 * A picture past the limits counts as saying so, as it has not been looked through.
 */
export async function hasLocation(buf: Buffer): Promise<boolean> {
  const found = scan(buf);
  if (!found || found.directories.length > 0 || found.blank.length > 0 || found.hidden) return true;
  return readerFindsLocation(buf);
}

const REENCODE: Record<string, { mime: string; ext: string; run: (s: Sharp) => Sharp }> = {
  jpeg: { mime: 'image/jpeg', ext: 'jpg', run: (s) => s.jpeg({ quality: 92, mozjpeg: true }) },
  png: { mime: 'image/png', ext: 'png', run: (s) => s.png() },
  webp: { mime: 'image/webp', ext: 'webp', run: (s) => s.webp({ quality: 92 }) },
  gif: { mime: 'image/gif', ext: 'gif', run: (s) => s.gif() },
};

/** A clean copy of the picture: sharp keeps no metadata unless asked. */
async function reencode(input: Buffer): Promise<LocationFree> {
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

/**
 * The picture without its location. Never changes `input`. Throws only when the location could
 * not be removed at all (the caller must then not send the picture).
 */
export async function withoutLocation(input: Buffer): Promise<LocationFree> {
  const found = scan(input);
  if (found && !found.hidden) {
    if (!found.directories.length && !found.blank.length && !(await readerFindsLocation(input))) return { data: input, changed: false };
    const buf = Buffer.from(input);
    const changed = emptyGps(buf, found.directories);
    for (const [from, to] of found.blank) {
      buf.fill(0x20, from, to);
      changed.push([from, to]);
    }
    fixPngChecksums(buf, changed);
    if (!(await hasLocation(buf))) return { data: buf, changed: true };
  }
  // Too much to look through, or something we could not edit in place.
  return reencode(input);
}
