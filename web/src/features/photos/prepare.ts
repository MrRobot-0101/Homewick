/**
 * Client-side downscaling before upload. Phone cameras produce 12–50 MP files;
 * the server only keeps a ~1920px display rendition plus the original, so we
 * cap the long edge at 3000px and re-encode as JPEG to save mobile data.
 *
 * Anything the browser can't decode on a canvas (HEIC on most Androids, RAW…)
 * is passed through untouched and the server gets to decide. Where the browser
 * CAN decode HEIC (Safari) it is converted to JPEG here, since the server can't.
 * The EXIF block is carried over from the original (JPEG, HEIC, PNG or WebP)
 * so the server can still read when the photo was taken (that powers "On this day").
 */

const MAX_EDGE = 3000;
const JPEG_QUALITY = 0.88;
/** Formats we never touch: animations and vectors would be flattened. */
const PASS_THROUGH = /^image\/(gif|svg\+xml|apng)$/i;

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('undecodable'));
    img.src = url;
  });
}

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
}

function jpegName(name: string): string {
  const base = name.replace(/\.[^./\\]+$/, '');
  return `${base || 'photo'}.jpg`;
}

/**
 * Pull the EXIF APP1 segment out of a JPEG (marker + length + payload), with
 * its Orientation tag reset to "upright" — the canvas has already applied the
 * rotation, so leaving the tag would make the server rotate a second time.
 */
export async function readExifSegment(file: Blob): Promise<Blob | null> {
  const buf = new Uint8Array(await file.slice(0, 512 * 1024).arrayBuffer());
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let o = 2;
  while (o + 4 <= buf.length) {
    if (buf[o] !== 0xff) return null;
    const marker = buf[o + 1];
    if (marker === 0xda || marker === 0xd9) return null; // image data starts — no EXIF before it
    const len = (buf[o + 2] << 8) | buf[o + 3];
    if (len < 2) return null;
    const isExif = marker === 0xe1 && len >= 8 && buf[o + 4] === 0x45 && buf[o + 5] === 0x78 && buf[o + 6] === 0x69 && buf[o + 7] === 0x66 && buf[o + 8] === 0 && buf[o + 9] === 0;
    if (isExif) {
      if (o + 2 + len > buf.length) return null; // truncated by our 512 KB window
      const segment = buf.slice(o, o + 2 + len);
      resetOrientation(segment);
      return new Blob([segment]);
    }
    o += 2 + len;
  }
  return null;
}

/** Set IFD0 Orientation (0x0112) to 1 inside an APP1 EXIF segment, in place. */
function resetOrientation(seg: Uint8Array): void {
  const tiff = 10; // FFE1 + length (4) + "Exif\0\0" (6)
  if (seg.length < tiff + 8) return;
  const little = seg[tiff] === 0x49 && seg[tiff + 1] === 0x49;
  const big = seg[tiff] === 0x4d && seg[tiff + 1] === 0x4d;
  if (!little && !big) return;
  const u16 = (p: number) => (little ? seg[p] | (seg[p + 1] << 8) : (seg[p] << 8) | seg[p + 1]);
  const u32 = (p: number) => (little ? (seg[p] | (seg[p + 1] << 8) | (seg[p + 2] << 16) | (seg[p + 3] << 24)) >>> 0 : ((seg[p] << 24) | (seg[p + 1] << 16) | (seg[p + 2] << 8) | seg[p + 3]) >>> 0);
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > seg.length) return;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > seg.length) return;
    if (u16(entry) === 0x0112) {
      const value = entry + 8;
      if (little) {
        seg[value] = 1;
        seg[value + 1] = 0;
      } else {
        seg[value] = 0;
        seg[value + 1] = 1;
      }
      return;
    }
  }
}

/* EXIF in the other formats. Each reader returns the TIFF block, which `asSegment` wraps for a JPEG. */

const ascii = (buf: Uint8Array, at: number, length = 4): string => String.fromCharCode(...buf.subarray(at, at + length));

/** A big-endian number of `length` bytes (0 to 8). */
function uint(buf: Uint8Array, at: number, length: number): number {
  let n = 0;
  for (let i = 0; i < length; i++) n = n * 256 + (buf[at + i] ?? 0);
  return n;
}

/** The boxes of a HEIC file between two points: each one's kind, where its contents start and where it ends. */
function* boxes(buf: Uint8Array, from: number, to: number): Generator<{ type: string; body: number; end: number }> {
  let at = from;
  while (at + 8 <= to) {
    let size = uint(buf, at, 4);
    let head = 8;
    if (size === 1) {
      size = uint(buf, at + 8, 8);
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) return;
    yield { type: ascii(buf, at + 4), body: at + head, end: at + size };
    at += size;
  }
}

const boxNamed = (buf: Uint8Array, from: number, to: number, type: string) => {
  for (const box of boxes(buf, from, to)) if (box.type === type) return box;
  return null;
};

/** A HEIC file keeps EXIF as an item of its own: `iinf` says which one it is, `iloc` where its bytes are. */
function heicExif(buf: Uint8Array): Uint8Array | null {
  const meta = boxNamed(buf, 0, buf.length, 'meta');
  if (!meta) return null;
  const iinf = boxNamed(buf, meta.body + 4, meta.end, 'iinf');
  const iloc = boxNamed(buf, meta.body + 4, meta.end, 'iloc');
  if (!iinf || !iloc) return null;

  let exifId: number | null = null;
  for (const infe of boxes(buf, iinf.body + (buf[iinf.body] === 0 ? 6 : 8), iinf.end)) {
    const version = buf[infe.body];
    if (infe.type !== 'infe' || (version !== 2 && version !== 3)) continue;
    const idBytes = version === 2 ? 2 : 4;
    if (ascii(buf, infe.body + 4 + idBytes + 2) === 'Exif') exifId = uint(buf, infe.body + 4, idBytes);
  }
  if (exifId === null) return null;

  const version = buf[iloc.body];
  const offsetBytes = buf[iloc.body + 4] >> 4;
  const lengthBytes = buf[iloc.body + 4] & 15;
  const baseBytes = buf[iloc.body + 5] >> 4;
  const indexBytes = version === 0 ? 0 : buf[iloc.body + 5] & 15;
  const idBytes = version < 2 ? 2 : 4;
  let at = iloc.body + 6;
  const next = (length: number) => {
    at += length;
    return uint(buf, at - length, length);
  };
  for (let item = next(idBytes); item > 0 && at < iloc.end; item--) {
    const id = next(idBytes);
    const method = version === 0 ? 0 : next(2) & 15;
    next(2); // which file: this one
    const base = next(baseBytes);
    const extents = next(2);
    const first = { offset: 0, length: 0 };
    for (let i = 0; i < extents && at < iloc.end; i++) {
      next(indexBytes);
      const offset = next(offsetBytes);
      const length = next(lengthBytes);
      if (i === 0) Object.assign(first, { offset, length });
    }
    // Only the usual layout: one stretch of the file.
    if (id !== exifId) continue;
    const start = base + first.offset;
    if (method !== 0 || extents !== 1 || first.length < 4 || start + first.length > buf.length) return null;
    // Four bytes first say how far on the TIFF header is.
    return buf.subarray(start + 4 + uint(buf, start, 4), start + first.length);
  }
  return null;
}

function pngExif(buf: Uint8Array): Uint8Array | null {
  for (let at = 8; at + 12 <= buf.length; at += 12 + uint(buf, at, 4)) {
    if (ascii(buf, at + 4) === 'eXIf') return buf.subarray(at + 8, at + 8 + uint(buf, at, 4));
  }
  return null;
}

function webpExif(buf: Uint8Array): Uint8Array | null {
  if (ascii(buf, 0) !== 'RIFF' || ascii(buf, 8) !== 'WEBP') return null;
  for (let at = 12; at + 8 <= buf.length; ) {
    const size = buf[at + 4] + buf[at + 5] * 0x100 + buf[at + 6] * 0x10000 + buf[at + 7] * 0x1000000;
    if (ascii(buf, at) === 'EXIF') return buf.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size % 2);
  }
  return null;
}

/** The TIFF block as a JPEG APP1 segment, upright. Null when it is not one, or too big for a segment. */
function asSegment(found: Uint8Array | null): Blob | null {
  if (!found) return null;
  const tiff = ascii(found, 0, 6) === 'Exif\0\0' ? found.subarray(6) : found;
  const header = ascii(tiff, 0);
  const length = tiff.length + 8;
  if (tiff.length < 8 || (header !== 'II*\0' && header !== 'MM\0*') || length > 0xffff) return null;
  const segment = new Uint8Array(2 + length);
  segment.set([0xff, 0xe1, length >> 8, length & 0xff, 0x45, 0x78, 0x69, 0x66, 0, 0]);
  segment.set(tiff, 10);
  resetOrientation(segment);
  return new Blob([segment]);
}

export interface Prepared {
  /** What to send: the original file, or a smaller JPEG made from it. */
  file: File;
  /** Upright pixel size as the browser decoded it; 0 × 0 when it couldn't (HEIC on most Androids, RAW…). */
  width: number;
  height: number;
}

const isHeic = (file: File) => /^image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);

/** The original's EXIF, ready to splice into the JPEG made from it. */
async function exifOf(file: File): Promise<Blob | null> {
  if (/^image\/jpe?g$/i.test(file.type)) return readExifSegment(file);
  const read = isHeic(file) ? heicExif : /^image\/png$/i.test(file.type) ? pngExif : /^image\/webp$/i.test(file.type) ? webpExif : null;
  return read ? asSegment(read(new Uint8Array(await file.arrayBuffer()))) : null;
}

/**
 * Returns a smaller JPEG when the image is larger than 3000px on its long
 * edge; otherwise (or on any failure) the original file, untouched. HEIC is
 * always converted when this browser can decode it, because the server can't.
 */
export async function prepareImage(file: File): Promise<Prepared> {
  const untouched: Prepared = { file, width: 0, height: 0 };
  if (PASS_THROUGH.test(file.type)) return untouched;
  const url = URL.createObjectURL(file);
  let canvas: HTMLCanvasElement | null = null;
  try {
    const img = await loadImage(url);
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const longEdge = Math.max(w, h);
    if (!longEdge) return untouched;
    const original: Prepared = { file, width: w, height: h };
    const mustConvert = isHeic(file);
    if (longEdge <= MAX_EDGE && !mustConvert) return original;

    const scale = Math.min(1, MAX_EDGE / longEdge);
    canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return original;
    // JPEG has no alpha: put transparent PNG/WebP pixels on white rather than black.
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const blob = await canvasToJpeg(canvas);
    if (!blob || blob.size < 1024) return original;
    if (blob.size >= file.size && !mustConvert) return original;

    const exif = await exifOf(file).catch(() => null);
    // A JPEG segment length is 16-bit, so the block always fits; splice it straight after the SOI marker.
    const parts: BlobPart[] = exif ? [blob.slice(0, 2), exif, blob.slice(2)] : [blob];
    const smaller = new File(parts, jpegName(file.name), { type: 'image/jpeg', lastModified: file.lastModified });
    return { file: smaller, width: canvas.width, height: canvas.height };
  } catch {
    return untouched;
  } finally {
    URL.revokeObjectURL(url);
    if (canvas) {
      // Release the backing store promptly — phones run out of canvas memory quickly.
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}
