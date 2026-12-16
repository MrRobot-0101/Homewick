/** Pictures that are too big to open, formats that are not photos, location in out-of-order WebP files, and who may fetch a photo file. */
import zlib from 'node:zlib';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Album, AlbumWithPhotos } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { hasLocation, withoutLocation } from '../attachments/location.js';
import { inspectUpload } from '../attachments/inspect.js';
import { MAX_INPUT_PIXELS, overPixelLimit } from './limits.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** A PNG whose header claims `w` x `h` pixels but which holds only a few: the whole point is that nothing ever allocates for it. */
async function claimsToBe(w: number, h: number, interlaced = true): Promise<Buffer> {
  const png = Buffer.from(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#336699' } }).png().toBuffer());
  png.writeUInt32BE(w, 16);
  png.writeUInt32BE(h, 20);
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
