/** Pictures that are too big to open, formats that are not photos, location in out-of-order WebP files, and who may fetch a photo file. */
import zlib from 'node:zlib';
import sharp from 'sharp';
import exifr from 'exifr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Album, AlbumWithPhotos } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { hasLocation, withoutLocation } from '../attachments/location.js';
import { inspectUpload } from '../attachments/inspect.js';
import { EXIF_BLOCK_MAX, importImage } from './imaging.js';
import { MAX_INPUT_PIXELS, overPixelLimit } from './limits.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// exifr, watched, so the tests can see what it is given.
vi.mock('exifr', async (importOriginal) => {
  const real = ((await importOriginal()) as { default: Record<string, (...args: unknown[]) => unknown> }).default;
  return { default: { ...real, gps: vi.fn(real.gps), parse: vi.fn(real.parse) } };
});

/** A PNG whose header claims `w` x `h` pixels but which holds only a few: the whole point is that nothing ever allocates for it. */
async function claimsToBe(w: number, h: number, interlaced = true, bits = 8): Promise<Buffer> {
  const png = Buffer.from(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#336699' } }).png().toBuffer());
  png.writeUInt32BE(w, 16);
  png.writeUInt32BE(h, 20);
  png[24] = bits;
  png[28] = interlaced ? 1 : 0;
  png.writeUInt32BE(zlib.crc32(png.subarray(12, 29)) >>> 0, 29);
  return png;
}

function multipart(files: { name: string; type: string; data: Buffer }[]) {
  const boundary = `----limits-${Math.random().toString(36).slice(2)}`;
  const chunks: Buffer[] = [];
  for (const f of files) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="photos"; filename="${f.name}"\r\nContent-Type: ${f.type}\r\n\r\n`), f.data, Buffer.from('\r\n'));
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

describe('the largest picture Homewick opens', () => {
  let t: TestApp;
  let album: Album;
  beforeEach(async () => {
    t = await createTestApp();
    album = (await t.api<Album>('POST', '/api/albums', { title: 'Big' })).body;
  });
  afterEach(() => t.close());

  const post = async (files: { name: string; type: string; data: Buffer }[]) => {
    const { payload, headers } = multipart(files);
    const res = await t.app.inject({ method: 'POST', url: `/api/albums/${album.id}/photos`, payload, headers: { ...headers, cookie: t.cookie } });
    return { status: res.statusCode, body: res.json() as any };
  };

  it('knows the limit: a 48 megapixel phone photo fits, a bigger one does not', () => {
    expect(overPixelLimit({ width: 8000, height: 6000 })).toBe(false);
    expect(overPixelLimit({ width: 16383, height: 16383 })).toBe(true);
    expect(MAX_INPUT_PIXELS).toBeGreaterThanOrEqual(48_000_000);
  });

  it('counts the bytes of a picture that has to be held whole: interlaced, or turned as it is opened', () => {
    const wide = { width: 6000, height: 5000, channels: 4, depth: 'ushort' } as const;
    expect(overPixelLimit({ ...wide, isProgressive: true })).toBe(true);
    expect(overPixelLimit({ ...wide, orientation: 6 })).toBe(true);
    expect(overPixelLimit(wide)).toBe(false);
    // At 8 bits the whole 50 megapixels still fits, and so does a smaller 16-bit one.
    expect(overPixelLimit({ width: 10000, height: 5000, channels: 4, depth: 'uchar', isProgressive: true })).toBe(false);
    expect(overPixelLimit({ width: 4000, height: 3000, channels: 4, depth: 'ushort', isProgressive: true })).toBe(false);
  });

  it('refuses a large interlaced 16-bit picture before reading its pixels', async () => {
    const res = await post([{ name: 'deep.png', type: 'image/png', data: await claimsToBe(7000, 6000, true, 16) }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/"deep\.png" is too large to open/);
  });

  it('refuses a photo that claims to be far too large, before reading its pixels, with a plain message', async () => {
    const res = await post([{ name: 'huge.png', type: 'image/png', data: await claimsToBe(16383, 16383) }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/"huge\.png" is too large to open/);
    expect(res.body.message).toMatch(/50 megapixels/);
    expect((await t.api<AlbumWithPhotos>('GET', `/api/albums/${album.id}`)).body.photos).toEqual([]);
  });

  it('still takes an ordinary large photo', async () => {
    const data = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#aa3322' } }).jpeg({ quality: 40 }).toBuffer();
    const res = await post([{ name: 'big.jpg', type: 'image/jpeg', data }]);
    expect(res.status).toBe(200);
    expect(res.body.photos?.length ?? res.body.added?.length ?? 1).toBeGreaterThan(0);
  });

  it('refuses a file attachment picture that is too large, too', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-limits-'));
    const src = path.join(dir, 'huge.png');
    fs.writeFileSync(src, await claimsToBe(20000, 20000));
    await expect(inspectUpload(src, 'huge.png', 'image/png', path.join(dir, 'thumb.jpg'))).rejects.toMatchObject({ reason: expect.stringMatching(/is too large to open/) });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('does not hand formats that are not photos to the image library', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    const tiff = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).tiff().toBuffer();
    const res = await post([
      { name: 'drawing.svg', type: 'image/svg+xml', data: svg },
      { name: 'scan.tif', type: 'image/tiff', data: tiff },
    ]);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/"drawing\.svg" isn't a supported photo format/);
    expect(res.body.message).toMatch(/"scan\.tif" isn't a supported photo format/);
  });
});

describe('location in WebP pictures', () => {
  const exif = { IFD0: { Make: 'TestCam', Software: 'x' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '0/1 7/1 0/1' } };
  const base = () => sharp({ create: { width: 64, height: 48, channels: 3, background: '#335577' } }).withExif(exif as never);

  /** Swap the first two entries of the first EXIF directory, so tags are no longer in ascending order (editors do write these). */
  function outOfOrder(buf: Buffer): Buffer {
    const out = Buffer.from(buf);
    let start = -1;
    for (const head of [Buffer.from([0x49, 0x49, 0x2a, 0x00]), Buffer.from([0x4d, 0x4d, 0x00, 0x2a])]) {
      const at = out.indexOf(head);
      if (at !== -1) start = at;
    }
    const little = out[start] === 0x49;
    const ifd = little ? out.readUInt32LE(start + 4) : out.readUInt32BE(start + 4);
    const first = start + ifd + 2;
    const swap = Buffer.from(out.subarray(first, first + 12));
    out.copy(out, first, first + 12, first + 24);
    swap.copy(out, first + 12);
    return out;
  }

  it('finds and removes the location even when the picture’s EXIF directory is out of order', async () => {
    const plain = await base().webp().toBuffer();
    expect(await hasLocation(plain)).toBe(true);
    const odd = outOfOrder(plain);
    expect(await hasLocation(odd)).toBe(true);
    const clean = await withoutLocation(odd);
    expect(clean.changed).toBe(true);
    expect(await hasLocation(clean.data)).toBe(false);
    const meta = await sharp(clean.data).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.exif).toBeUndefined();
  });

  it('leaves a WebP with no location alone', async () => {
    const plain = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#fff' } }).webp().toBuffer();
    expect(await hasLocation(plain)).toBe(false);
    expect((await withoutLocation(plain)).changed).toBe(false);
  });
});

describe('the date a photo was taken', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-dates-'));
  });
  afterEach(() => {
    vi.mocked(exifr.parse).mockReset();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const dated = () => sharp({ create: { width: 32, height: 24, channels: 3, background: '#557733' } }).withExif({ IFD2: { DateTimeOriginal: '2023:07:14 12:30:05' } } as never);
  const takenAt = async (data: Buffer) => {
    const src = path.join(dir, 'photo');
    fs.writeFileSync(src, data);
    return (await importImage(src, { thumb: path.join(dir, 'thumb.webp'), display: path.join(dir, 'display.webp') }, 'Europe/London')).takenAt;
  };

  /** The same PNG with its EXIF chunk moved after the picture data, as some editors write it. */
  function exifLast(png: Buffer): Buffer {
    const at = png.indexOf('eXIf', 0, 'latin1') - 4;
    const end = png.indexOf('IEND', 0, 'latin1') - 4;
    const chunk = png.subarray(at, at + 12 + png.readUInt32BE(at));
    return Buffer.concat([png.subarray(0, at), png.subarray(at + chunk.length, end), chunk, png.subarray(end)]);
  }

  it('is read from JPEG, WebP, PNG and AVIF photos', async () => {
    const png = await dated().png().toBuffer();
    for (const data of [await dated().jpeg().toBuffer(), await dated().webp().toBuffer(), png, exifLast(png), await dated().avif().toBuffer()]) {
      expect(await takenAt(data)).toBe('2023-07-14T11:30:05.000Z');
    }
  });

  it('gives exifr nothing for an AVIF with no date, or a WebP whose EXIF chunk is not EXIF', async () => {
    const seen: unknown[] = [];
    vi.mocked(exifr.parse).mockImplementation(async (input: unknown) => {
      seen.push(input);
      return undefined as never;
    });
    const plain = () => sharp({ create: { width: 32, height: 24, channels: 3, background: '#000' } });
    // The EXIF chunk of this WebP starts the way a PNG does.
    const webp = await dated().webp().toBuffer();
    const at = webp.indexOf('EXIF', 12, 'latin1');
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(webp, at + 8 + (webp.toString('latin1', at + 8, at + 12) === 'Exif' ? 6 : 0));
    for (const data of [await plain().avif().toBuffer(), webp]) expect(await takenAt(data)).toBeNull();
    expect(seen).toEqual([]);
  });

  it('asks exifr only about JPEG data and blocks that start with a TIFF header', async () => {
    const seen: unknown[] = [];
    vi.mocked(exifr.parse).mockImplementation(async (input: unknown) => {
      seen.push(input);
      return undefined as never;
    });
    // A JPEG whose EXIF block is laid out like the start of a HEIC file.
    const box = Buffer.alloc(48);
    box.writeUInt32BE(20, 0);
    box.write('ftypheic', 4, 'latin1');
    box.write('heic', 16, 'latin1');
    box.write('free', 24, 'latin1');
    const head = Buffer.from([0xff, 0xe1, 0, box.length + 8, 0x45, 0x78, 0x69, 0x66, 0, 0]);
    const jpeg = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#000' } }).jpeg().toBuffer();
    const png = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#000' } }).png().toBuffer();
    const webp = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#000' } }).webp().toBuffer();
    for (const data of [Buffer.concat([jpeg.subarray(0, 2), head, box, jpeg.subarray(2)]), png, webp]) expect(await takenAt(data)).toBeNull();
    expect(seen.length).toBeGreaterThan(0);
    for (const input of seen) {
      expect(Buffer.isBuffer(input)).toBe(true);
      expect(['ffd8ffe1', 'ffd8ffe0', 'ffd8ffdb', '49492a00', '4d4d002a']).toContain((input as Buffer).subarray(0, 4).toString('hex'));
    }
    // With the real thing again, the same photo simply has no date.
    vi.mocked(exifr.parse).mockReset();
    expect(await takenAt(Buffer.concat([jpeg.subarray(0, 2), head, box, jpeg.subarray(2)]))).toBeNull();
  });

  /**
   * A TIFF block whose first directory has `count` entries, each with its own tag and all naming one `size` byte text,
   * followed by the pointer to an EXIF directory that holds the date.
   */
  function manyEntries(count: number, size: number): Buffer {
    const ifd0 = 8;
    const exifIfd = ifd0 + 2 + (count + 1) * 12 + 4;
    const date = exifIfd + 2 + 12 + 4;
    const shared = date + 20;
    const block = Buffer.alloc(shared + size, 'a');
    block.fill(0, 0, shared);
    block.write('II', 0, 'latin1');
    block.writeUInt16LE(42, 2);
    block.writeUInt32LE(ifd0, 4);
    const entry = (at: number, tag: number, type: number, values: number, value: number) => {
      block.writeUInt16LE(tag, at);
      block.writeUInt16LE(type, at + 2);
      block.writeUInt32LE(values, at + 4);
      block.writeUInt32LE(value, at + 8);
    };
    block.writeUInt16LE(count + 1, ifd0);
    for (let i = 0; i < count; i++) entry(ifd0 + 2 + i * 12, 0x1000 + i, 2, size, shared);
    entry(ifd0 + 2 + count * 12, 0x8769, 4, 1, exifIfd);
    block.writeUInt16LE(1, exifIfd);
    entry(exifIfd + 2, 0x9003, 2, 20, date);
    block.write('2023:07:14 12:30:05\0', date, 'latin1');
    return block;
  }

  /** A WebP picture carrying `block` as its EXIF chunk. */
  async function webpWith(block: Buffer): Promise<Buffer> {
    const plain = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#224466' } }).withExif({ IFD0: { Make: 'x' } }).webp().toBuffer();
    const at = plain.indexOf('EXIF', 12, 'latin1');
    const size = plain.readUInt32LE(at + 4);
    const chunk = Buffer.alloc(8 + block.length + (block.length % 2));
    chunk.write('EXIF', 0, 'latin1');
    chunk.writeUInt32LE(block.length, 4);
    block.copy(chunk, 8);
    const out = Buffer.concat([plain.subarray(0, at), chunk, plain.subarray(at + 8 + size + (size % 2))]);
    out.writeUInt32LE(out.length - 8, 4);
    return out;
  }

  it('reads only the date from a block with very many other entries', async () => {
    const found: unknown[] = [];
    const real = vi.mocked(exifr.parse).getMockImplementation()!;
    vi.mocked(exifr.parse).mockImplementation(async (...args) => {
      const out = await real(...args);
      found.push(out);
      return out;
    });
    expect(await takenAt(await webpWith(manyEntries(2000, 32 * 1024)))).toBe('2023-07-14T11:30:05.000Z');
    // Nothing from the other 2,000 entries was read out.
    expect(found).toEqual([{ DateTimeOriginal: '2023:07:14 12:30:05' }]);
  });

  it('does not read a block larger than any camera writes', async () => {
    const seen: unknown[] = [];
    vi.mocked(exifr.parse).mockImplementation(async (input: unknown) => {
      seen.push(input);
      return undefined as never;
    });
    expect(await takenAt(await webpWith(manyEntries(1, EXIF_BLOCK_MAX)))).toBeNull();
    expect(seen).toEqual([]);
  });
});

describe('text sent beside photos', () => {
  it('is limited in number, and nothing is kept', async () => {
    const t = await createTestApp();
    try {
      const album = (await t.api<Album>('POST', '/api/albums', { title: 'A' })).body;
      const picture = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#fff' } }).jpeg().toBuffer();
      const { payload, headers } = multipart([{ name: 'a.jpg', type: 'image/jpeg', data: picture }]);
      const boundary = headers['content-type'].split('boundary=')[1]!;
      const extra = Array.from({ length: 30 }, (_, i) => `--${boundary}\r\nContent-Disposition: form-data; name="n${i}"\r\n\r\nx\r\n`).join('');
      const res = await t.app.inject({ method: 'POST', url: `/api/albums/${album.id}/photos`, payload: Buffer.concat([Buffer.from(extra), payload]), headers: { ...headers, cookie: t.cookie } });
      expect(res.statusCode).toBe(413);
      expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM photos').get()).toEqual({ n: 0 });
    } finally {
      await t.close();
    }
  });
});
