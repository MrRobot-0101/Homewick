/**
 * Client-side downscaling before upload. Phone cameras produce 12–50 MP files;
 * the server only keeps a ~1920px display rendition plus the original, so we
 * cap the long edge at 3000px and re-encode as JPEG to save mobile data.
 *
 * Anything the browser can't decode on a canvas (HEIC on most Androids, RAW…)
 * is passed through untouched and the server gets to decide. Where the browser
 * CAN decode HEIC (Safari) it is converted to JPEG here, since the server can't.
 * The EXIF block is carried over from the original JPEG so the server can
 * still read when the photo was taken (that powers "On this day").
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

export interface Prepared {
  /** What to send: the original file, or a smaller JPEG made from it. */
  file: File;
  /** Upright pixel size as the browser decoded it; 0 × 0 when it couldn't (HEIC on most Androids, RAW…). */
  width: number;
  height: number;
}

const isHeic = (file: File) => /^image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);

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

    const exif = /^image\/jpe?g$/i.test(file.type) ? await readExifSegment(file).catch(() => null) : null;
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
