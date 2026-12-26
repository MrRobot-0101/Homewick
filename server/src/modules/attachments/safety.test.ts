/**
 * Production-readiness rules for files: locations taken out of pictures, paperwork shared with children
 * one file at a time, every file URL checked for every kind of visitor, Recently deleted, the household
 * storage limit, search, and the clean-up of left-over files.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import exifr from 'exifr';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityPage, Attachment, DeletedItem, SearchResults, StorageUsage } from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { realRecord } from '../../test/records.js';
import { hasLocation, withoutLocation } from './location.js';
import { AttachmentStorage, ORPHAN_MIN_AGE_MS, sweepOrphans } from './storage.js';

// exifr, watched, so the tests can see what it is given.
vi.mock('exifr', async (importOriginal) => {
  const real = ((await importOriginal()) as { default: Record<string, (...args: unknown[]) => unknown> }).default;
  return { default: { ...real, gps: vi.fn(real.gps), parse: vi.fn(real.parse) } };
});

/* ───────────────────────────── Fixtures ───────────────────────────── */

const EXIF = {
  IFD0: { Make: 'Pixel', Model: 'Pixel 7' },
  IFD2: { DateTimeOriginal: '2023:07:14 12:30:05' },
  IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 27/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '2/1 35/1 0/1' },
};
const located = (w = 64, h = 48) => sharp({ create: { width: w, height: h, channels: 3, background: '#336699' } }).withExif(EXIF as never);
const gpsJpeg = () => located().jpeg().toBuffer();
const gpsPng = () => located().png().toBuffer();
const gpsWebp = () => located().webp().toBuffer();
const plainPng = () => sharp({ create: { width: 40, height: 30, channels: 3, background: '#c0392b' } }).png().toBuffer();
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n', 'latin1');
const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="51,27.0N" exif:GPSLongitude="2,35.0W"><exif:GPSAltitude>12/1</exif:GPSAltitude></rdf:Description></rdf:RDF></x:xmpmeta>`;

async function gpsOf(buf: Buffer): Promise<{ latitude: number; longitude: number } | undefined> {
  try {
    return (await exifr.gps(buf)) as { latitude: number; longitude: number } | undefined;
  } catch {
    return undefined;
  }
}

function multipart(fields: [string, string][], files: { name: string; type?: string; data: Buffer }[]) {
  const boundary = `----hearth-safety-${Math.random().toString(36).slice(2)}`;
  const chunks = [
    ...fields.map(([n, v]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`)),
    ...files.flatMap((f) => [
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${f.name}"\r\nContent-Type: ${f.type ?? 'application/octet-stream'}\r\n\r\n`),
      f.data,
      Buffer.from('\r\n'),
    ]),
    Buffer.from(`--${boundary}--\r\n`),
  ];
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function upload(t: TestApp, cookie: string, ownerType: string, ownerId: string, files: { name: string; type?: string; data: Buffer }[]) {
  const { payload, headers } = multipart(
    [
      ['ownerType', ownerType],
      ['ownerId', ownerId],
    ],
    files,
  );
  const res = await t.app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { ...headers, cookie } });
  return { status: res.statusCode, body: res.json() as any };
}

/** An upload that is still arriving while `meanwhile` happens: the first byte goes, then the rest. */
async function slowUpload(t: TestApp, url: string, cookie: string, payload: Buffer, type: string, meanwhile: () => Promise<unknown>) {
  if (!t.app.server.listening) await t.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = t.app.server.address() as { port: number };
  const arrived = new Promise<void>((resolve) => t.app.server.once('request', () => setTimeout(resolve, 50)));
  const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: url, agent: false, headers: { cookie, 'content-type': type, 'content-length': payload.length } });
  const status = new Promise<number>((resolve, reject) => {
    req.on('error', reject);
    req.on('response', (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode!));
    });
  });
  req.write(payload.subarray(0, 1));
  await arrived;
  await meanwhile();
  req.end(payload.subarray(1));
  return status;
}

const as = (t: TestApp, cookie: string | null, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  t.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload ? { payload } : {}) });

async function displayCookie(t: TestApp): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

/** The records these tests hang files on. Areas only take files for records that exist, so they are made for real. */
function withRecords(t: TestApp): TestApp {
  for (const id of ['r1', 'r2', 'r3', 'p1', 'vax']) realRecord(t.app, 'pets.record', id);
  realRecord(t.app, 'pets.appointment', 'secret');
  realRecord(t.app, 'trips.booking', 'b1');
  return t;
}

const storeDir = (t: TestApp) => path.join(t.app.config.dataDir, 'attachments');
const onDisk = (t: TestApp, id: string) => fs.existsSync(path.join(storeDir(t), `${id}.file`));
const setQuota = (t: TestApp, bytes: number | null) => {
  t.app.db.prepare("DELETE FROM attachments_settings WHERE key = 'quota_bytes'").run();
  if (bytes !== null) t.app.db.prepare("INSERT INTO attachments_settings (key, value, updated_at) VALUES ('quota_bytes', ?, ?)").run(String(bytes), new Date().toISOString());
};

/* ───────────────────────────── Locations ───────────────────────────── */

describe('files: taking the location out of pictures (unit)', () => {
  it('empties the GPS block of JPEG, PNG and WebP in place, keeping everything else', async () => {
    for (const make of [gpsJpeg, gpsPng, gpsWebp]) {
      const input = await make();
      const before = Buffer.from(input);
      expect(await hasLocation(input)).toBe(true);
      const out = await withoutLocation(input);
      expect(out.changed).toBe(true);
      expect(out.mime).toBeUndefined(); // edited in place, not re-encoded
      expect(out.data.length).toBe(input.length);
      expect(input.equals(before)).toBe(true); // the caller's buffer is untouched
      expect(await hasLocation(out.data)).toBe(false);
      expect(await gpsOf(out.data)).toBeUndefined();
      // Still a picture that decodes fully (PNG checksums repaired), the same size.
      const decoded = await sharp(out.data, { failOn: 'error' }).raw().toBuffer({ resolveWithObject: true });
      expect([decoded.info.width, decoded.info.height]).toEqual([64, 48]);
    }
    // The camera and the date stay (JPEG and PNG, which exifr reads).
    const kept = await exifr.parse((await withoutLocation(await gpsJpeg())).data, { gps: true });
    expect(kept).toMatchObject({ Make: 'Pixel', Model: 'Pixel 7' });
    expect(kept.DateTimeOriginal).toBeTruthy();
    expect(kept.latitude).toBeUndefined();
  });

  it('leaves a picture with no location exactly as it was', async () => {
    const input = await plainPng();
    const out = await withoutLocation(input);
    expect(out.changed).toBe(false);
    expect(out.data).toBe(input);
  });

  it('blanks location fields in XMP, attribute and element forms, without changing the length', async () => {
    const jpeg = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#000' } }).jpeg().toBuffer();
    // An XMP packet appended after the image: what matters is that it is found wherever it is.
    const input = Buffer.concat([jpeg, Buffer.from(XMP, 'latin1')]);
    expect(await hasLocation(input)).toBe(true);
    const out = await withoutLocation(input);
    expect(out.data.length).toBe(input.length);
    const text = out.data.toString('latin1');
    expect(text).not.toMatch(/51,27/);
    expect(text).not.toMatch(/2,35/);
    expect(text).not.toMatch(/12\/1/);
    expect(text).toContain('exif:GPSLatitude="'); // still well-formed: the attribute is there, blank
    expect(await hasLocation(out.data)).toBe(false);
  });

  it('blanks XMP location fields in a packet without the usual wrapper', async () => {
    const jpeg = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#000' } }).jpeg().toBuffer();
    const bare = XMP.slice(XMP.indexOf('<rdf:RDF'), XMP.indexOf('</x:xmpmeta>'));
    const input = Buffer.concat([jpeg, Buffer.from(bare, 'latin1')]);
    expect(await hasLocation(input)).toBe(true);
    const out = await withoutLocation(input);
    expect(out.data.length).toBe(input.length);
    expect(out.data.toString('latin1')).not.toMatch(/51,27|2,35/);
    expect(await hasLocation(out.data)).toBe(false);
  });

  it('re-encodes a PNG whose location is in packed or hex-written text', async () => {
    const png = await plainPng();
    const end = png.indexOf('IEND', 0, 'latin1') - 4;
    const withChunk = (type: string, data: Buffer) => Buffer.concat([png.subarray(0, end), pngChunk(type, data), png.subarray(end)]);
    const packed = withChunk('iTXt', Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\x01\0\0\0', 'latin1'), zlib.deflateSync(Buffer.from(XMP, 'latin1'))]));
    const hex = Buffer.from(XMP, 'latin1').toString('hex').replace(/.{72}/g, '$&\n');
    const written = withChunk('zTXt', Buffer.concat([Buffer.from('Raw profile type xmp\0\0', 'latin1'), zlib.deflateSync(Buffer.from(`\nxmp\n    ${XMP.length}\n${hex}\n`, 'latin1'))]));
    for (const input of [packed, written]) {
      expect(await hasLocation(input)).toBe(true);
      const out = await withoutLocation(input);
      expect(out.changed).toBe(true);
      expect(out.data.includes('iTXt') || out.data.includes('zTXt')).toBe(false);
      await sharp(out.data, { failOn: 'error' }).raw().toBuffer();
    }
    // Packed text that says nothing about a place is left alone.
    const harmless = withChunk('zTXt', Buffer.concat([Buffer.from('Comment\0\0', 'latin1'), zlib.deflateSync(Buffer.from('A day out'))]));
    expect((await withoutLocation(harmless)).data).toBe(harmless);
  });

  it('blanks the position written in the video of a motion photo, keeping the video', async () => {
    const jpeg = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#000' } }).jpeg().toBuffer();
    const box = (type: string, data: Buffer) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(data.length + 8, 0);
      head.write(type, 4, 'latin1');
      return Buffer.concat([head, data]);
    };
    const place = '+51.4500-002.5800/';
    const video = Buffer.concat([box('ftyp', Buffer.from('isommp42', 'latin1')), box('moov', box('udta', box('\xa9xyz', Buffer.concat([Buffer.from([0, place.length, 0x15, 0xc7]), Buffer.from(place, 'latin1')]))))]);
    const input = Buffer.concat([jpeg, video]);
    expect(await hasLocation(input)).toBe(true);
    const out = await withoutLocation(input);
    expect(out.data.length).toBe(input.length);
    expect(out.data.includes(place)).toBe(false);
    expect(out.data.includes('ftypisommp42')).toBe(true);
    expect(await hasLocation(out.data)).toBe(false);
  });

  it('finds every EXIF block, such as the second image of a multi-picture JPEG', async () => {
    const one = await gpsJpeg();
    const two = Buffer.concat([one, await gpsJpeg()]);
    const out = await withoutLocation(two);
    expect(out.data.length).toBe(two.length);
    expect(await gpsOf(out.data.subarray(one.length))).toBeUndefined();
    expect(await hasLocation(out.data)).toBe(false);
  });
});

/* ───────────────────────── Unusual and oversized metadata ───────────────────────── */

const plainJpeg = () => sharp({ create: { width: 40, height: 30, channels: 3, background: '#2e7d32' } }).jpeg().toBuffer();

/** A JPEG with one more APP1 "Exif" segment, straight after its first two bytes. */
const withApp1 = (jpeg: Buffer, block: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), block]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
};

/** A block laid out like the start of a HEIC file. */
const notTiff = (): Buffer => {
  const box = Buffer.alloc(48);
  box.writeUInt32BE(20, 0);
  box.write('ftypheic', 4, 'latin1');
  box.write('heic', 16, 'latin1');
  box.write('free', 24, 'latin1');
  return box;
};

const pngChunk = (type: string, data: Buffer): Buffer => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
  return out;
};

/** A WebP whose EXIF chunk holds `block`. */
async function webpWith(block: Buffer): Promise<Buffer> {
  const webp = await gpsWebp();
  const at = webp.indexOf('EXIF', 12, 'latin1');
  const length = Buffer.alloc(4);
  length.writeUInt32LE(block.length);
  const rest = webp.subarray(at + 8 + webp.readUInt32LE(at + 4) + (webp.readUInt32LE(at + 4) % 2));
  const out = Buffer.concat([webp.subarray(0, at + 4), length, block, Buffer.alloc(block.length % 2), rest]);
  out.writeUInt32LE(out.length - 8, 4);
  return out;
}

/** A little-endian TIFF block whose GPS directory has `entries` values, every one of them the same `size` bytes. */
function sharedValues(pointers: number, entries: number, size: number): Buffer {
  const gps = 8 + 2 + 12 * pointers + 4;
  const data = gps + 2 + 12 * entries + 4;
  const out = Buffer.alloc(data + size, 1);
  out.write('II*\0', 0, 'latin1');
  out.writeUInt32LE(8, 4);
  const directory = (at: number, count: number, tag: (i: number) => number, type: number, length: number, value: number) => {
    out.writeUInt16LE(count, at);
    for (let i = 0; i < count; i++) {
      const e = at + 2 + 12 * i;
      out.writeUInt16LE(tag(i), e);
      out.writeUInt16LE(type, e + 2);
      out.writeUInt32LE(length, e + 4);
      out.writeUInt32LE(value, e + 8);
    }
    out.writeUInt32LE(0, at + 2 + 12 * count);
  };
  directory(8, pointers, () => 0x8825, 4, 1, gps);
  directory(gps, entries, (i) => i, 7, size, data);
  return out;
}

const packet = (inner: string) => `<x:xmpmeta xmlns:x="adobe:ns:meta/">${inner}</x:xmpmeta>`;

async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const from = performance.now();
  const value = await work();
  return { value, ms: performance.now() - from };
}

/** Re-encoded: a picture that still opens, the same size, with nothing added to it left over. */
async function expectCleanCopy(out: Buffer, format: string) {
  const meta = await sharp(out).metadata();
  expect([meta.format, meta.width, meta.height]).toEqual([format, 40, 30]);
  expect(meta.exif).toBeUndefined();
  expect(meta.xmp).toBeUndefined();
  expect(await hasLocation(out)).toBe(false);
}

describe('files: pictures with unusual or oversized metadata', () => {
  afterEach(() => void vi.mocked(exifr.gps).mockReset());

  it('asks exifr only about JPEG data and blocks that start with a TIFF header', async () => {
    const seen: Buffer[] = [];
    vi.mocked(exifr.gps).mockImplementation(async (input: unknown) => {
      seen.push(input as Buffer);
      return undefined as never;
    });
    const plain = await plainPng();
    // A PNG with an extra chunk after its end.
    const profile = pngChunk('iCCP', Buffer.concat([Buffer.from('p\0\0', 'latin1'), zlib.deflateSync(Buffer.alloc(1024 * 1024))]));
    const avif = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#000' } }).withExif(EXIF as never).avif().toBuffer();
    for (const input of [Buffer.concat([plain, profile]), await gpsPng(), await webpWith(notTiff()), avif, withApp1(await plainJpeg(), notTiff())]) {
      await hasLocation(input);
    }
    expect(seen.length).toBeGreaterThan(0);
    for (const data of seen) expect(['ffd8ffe1', 'ffd8ffe0', 'ffd8ffdb', '49492a00', '4d4d002a']).toContain(data.subarray(0, 4).toString('hex'));
  });

  it('takes the location out of a PNG that keeps its EXIF after the picture data', async () => {
    const png = await gpsPng();
    const at = png.indexOf('eXIf', 0, 'latin1') - 4;
    const length = png.readUInt32BE(at);
    // The first directory eight bytes further on than usual, which only shows by reading the chunk.
    const tiff = png.subarray(at + 8, at + 8 + length);
    const moved = Buffer.concat([tiff.subarray(0, 8), Buffer.alloc(8), tiff.subarray(8)]);
    expect(tiff.subarray(0, 2).toString()).toBe('II'); // sharp writes the little-endian form
    const shift = (off: number) => moved.writeUInt32LE(moved.readUInt32LE(off) + 8, off);
    const walk = (ifd: number) => {
      for (let i = 0; i < moved.readUInt16LE(ifd); i++) {
        const e = ifd + 2 + 12 * i;
        const [tag, type, count] = [moved.readUInt16LE(e), moved.readUInt16LE(e + 2), moved.readUInt32LE(e + 4)];
        const size = ([0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4][type] ?? 1) * count;
        if (tag === 0x8769 || tag === 0x8825) {
          shift(e + 8);
          walk(moved.readUInt32LE(e + 8));
        } else if (size > 4) shift(e + 8);
      }
    };
    shift(4);
    walk(moved.readUInt32LE(4));
    const end = png.indexOf('IEND', 0, 'latin1') - 4;
    const input = Buffer.concat([png.subarray(0, at), png.subarray(at + 12 + length, end), pngChunk('eXIf', moved), png.subarray(end)]);
    expect(await hasLocation(input)).toBe(true);
    const out = await withoutLocation(input);
    expect(out.data.length).toBe(input.length);
    expect(await hasLocation(out.data)).toBe(false);
    await sharp(out.data, { failOn: 'error' }).raw().toBuffer();
  });

  it('re-encodes rather than search a very large number of unfinished XMP tags', async () => {
    const input = Buffer.concat([await plainJpeg(), Buffer.from(packet('<a:gps>'.repeat(40_000)), 'latin1')]);
    const { value: out, ms } = await timed(() => withoutLocation(input));
    expect(ms).toBeLessThan(3000);
    expect(out.data.length).toBeLessThan(10_000);
    await expectCleanCopy(out.data, 'jpeg');
  }, 60_000);

  it('reads a large XMP packet of unfinished tags in one pass', async () => {
    const inner = `${'<x:xmpmeta '.repeat(2000)}${'<a:gps>'.repeat(900)}${'<a:gps '.repeat(90)}${' '.repeat(4 * 1024 * 1024)}`;
    const input = Buffer.concat([await plainJpeg(), Buffer.from(packet(inner), 'latin1')]);
    const { value: out, ms } = await timed(() => withoutLocation(input));
    expect(out.changed).toBe(false);
    expect(ms).toBeLessThan(2000);
  }, 60_000);

  it('blanks the same XMP fields however they are written', async () => {
    const inner = `<e:GPSLatitude>\n <rdf:Seq><rdf:li>51,1N</rdf:li></rdf:Seq>\n</E:gpslatitude ><e:GPSLongitude lang="x">2,2W</e:GPSLongitude><d-j.i:GpsLongitude = 'here'/><e:GPSSpeed></e:GPSSpeed>`;
    const input = Buffer.concat([await plainJpeg(), Buffer.from(packet(inner), 'latin1')]);
    const out = await withoutLocation(input);
    expect(out.data.length).toBe(input.length);
    const text = out.data.toString('latin1');
    expect(text).not.toMatch(/51,1N|2,2W|here/);
    expect(text).toContain("d-j.i:GpsLongitude = '    '");
    expect(await hasLocation(out.data)).toBe(false);
  });

  it('re-encodes when GPS values ask for more clearing than any camera writes', async () => {
    for (const [pointers, entries, size] of [
      [1, 512, 8 * 1024 * 1024], // every value the same eight megabytes
      [512, 4, 16], // one directory named over and over
    ] as const) {
      const input = Buffer.concat([await plainJpeg(), Buffer.from('Exif\0\0', 'latin1'), sharedValues(pointers, entries, size)]);
      const { value: out, ms } = await timed(() => withoutLocation(input));
      expect(ms).toBeLessThan(3000);
      expect(out.data.length).toBeLessThan(100_000);
      await expectCleanCopy(out.data, 'jpeg');
    }
  }, 60_000);

  it('re-encodes a picture with far more EXIF blocks or XMP packets than a camera writes', async () => {
    const block = `Exif\0\0${sharedValues(1, 1, 8).toString('latin1')}`;
    for (const extra of [block.repeat(100), packet('<a:gpsX>1</a:gpsX>').repeat(100)]) {
      const out = await withoutLocation(Buffer.concat([await plainJpeg(), Buffer.from(extra, 'latin1')]));
      expect(out.data.length).toBeLessThan(2000); // nothing of what followed the picture is left
      await expectCleanCopy(out.data, 'jpeg');
    }
  });

  it('repairs PNG checksums in one pass, however many chunks and fields there are', async () => {
    const fields = Buffer.from(packet(`<d ${'a:gps="1" '.repeat(990)}/>`), 'latin1');
    const empty = Buffer.alloc(12 * 1_000_000, pngChunk('teSt', Buffer.alloc(0)));
    const png = await plainPng();
    const end = png.indexOf('IEND', 0, 'latin1') - 4;
    const input = Buffer.concat([png.subarray(0, end), pngChunk('iTXt', fields), png.subarray(end), empty]);
    const { value: out, ms } = await timed(() => withoutLocation(input));
    expect(ms).toBeLessThan(3000);
    expect(out.data.length).toBe(input.length);
    expect(out.data.includes('a:gps="1"')).toBe(false);
    await sharp(out.data, { failOn: 'error' }).raw().toBuffer();
  }, 60_000);
});

describe('files: attachments leave without their location', () => {
  let t: TestApp;
  let sam: { member: { id: string }; cookie: string };
  beforeAll(async () => {
    t = withRecords(await createTestApp());
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
  });
  afterAll(() => t.close());

  it('strips GPS when opened and downloaded, keeps the stored file as it came, and the preview has no metadata', async () => {
    const original = await gpsJpeg();
    const [a] = (await upload(t, t.cookie, 'pets.record', 'r1', [{ name: 'beach.jpg', type: 'image/jpeg', data: original }])).body as Attachment[];
    expect(a.keepLocation).toBe(false);
    // The file on disk is exactly what was uploaded.
    expect(fs.readFileSync(path.join(storeDir(t), `${a.id}.file`)).equals(original)).toBe(true);

    for (const url of [a.url, `${a.url}?download=1`]) {
      const res = await as(t, t.cookie, 'GET', url);
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('image/jpeg');
      expect(Number(res.headers['content-length'])).toBe(res.rawPayload.length);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-disposition']).toMatch(/^(inline|attachment); filename="beach.jpg"/);
      expect(await gpsOf(res.rawPayload)).toBeUndefined();
      expect(await hasLocation(res.rawPayload)).toBe(false);
      expect((await exifr.parse(res.rawPayload)).Make).toBe('Pixel');
    }
    const thumb = await as(t, t.cookie, 'GET', a.thumbUrl!);
    expect(await exifr.parse(thumb.rawPayload).catch(() => undefined)).toBeFalsy();
  });

  it('keeps the location only when the person who added the picture chooses to', async () => {
    const [a] = (await upload(t, sam.cookie, 'pets.record', 'r2', [{ name: 'walk.jpg', type: 'image/jpeg', data: await gpsJpeg() }])).body as Attachment[];
    const stripped = await as(t, sam.cookie, 'GET', a.url);
    // Someone else (even an admin) cannot make that choice for them.
    expect((await t.api('PATCH', `/api/attachments/${a.id}`, { keepLocation: true })).status).toBe(403);
    const on = await as(t, sam.cookie, 'PATCH', `/api/attachments/${a.id}`, { keepLocation: true });
    expect(on.statusCode).toBe(200);
    expect(on.json().keepLocation).toBe(true);
    const kept = await as(t, t.cookie, 'GET', a.url);
    expect((await gpsOf(kept.rawPayload))?.latitude).toBeCloseTo(51.45, 1);
    // A browser holding the stripped copy is told it has changed.
    expect(kept.headers.etag).not.toBe(stripped.headers.etag);
    const recheck = await t.app.inject({ method: 'GET', url: a.url, headers: { cookie: t.cookie, 'if-none-match': String(stripped.headers.etag) } });
    expect(recheck.statusCode).toBe(200);

    // Only pictures have a location.
    const [pdf] = (await upload(t, sam.cookie, 'pets.record', 'r2', [{ name: 'x.pdf', data: PDF }])).body as Attachment[];
    expect((await as(t, sam.cookie, 'PATCH', `/api/attachments/${pdf.id}`, { keepLocation: true })).statusCode).toBe(400);

    // When Sam leaves, the choice passes to the admins.
    expect((await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect((await t.api('PATCH', `/api/attachments/${a.id}`, { keepLocation: false })).status).toBe(200);
    expect(await gpsOf((await as(t, t.cookie, 'GET', a.url)).rawPayload)).toBeUndefined();
  });
});

/* ───────────────────────────── Paperwork shared with children ───────────────────────────── */

describe('files: an upload is checked again once it has all arrived', () => {
  let t: TestApp;
  afterEach(() => t.close());

  it('keeps nothing for someone made a child, or signed out, while it was arriving', async () => {
    t = withRecords(await createTestApp());
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const { payload, headers } = multipart(
      [
        ['ownerType', 'trips.booking'],
        ['ownerId', 'b1'],
      ],
      [{ name: 'boarding-pass.pdf', data: PDF }],
    );
    const send = (cookie: string, meanwhile: () => Promise<unknown>) => slowUpload(t, '/api/attachments', cookie, payload, headers['content-type'], meanwhile);
    const rows = () => t.app.db.prepare('SELECT COUNT(*) AS n FROM attachments').get();

    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    expect(await send(jo.cookie, async () => void t.app.db.prepare('DELETE FROM sessions WHERE member_id = ?').run(jo.member.id))).toBe(401);
    expect(rows()).toEqual({ n: 0 });
    expect(await send(sam.cookie, async () => void (await t.api('PATCH', `/api/members/${sam.member.id}`, { role: 'child', parentPin: TEST_PIN })))).toBe(403);
    expect(rows()).toEqual({ n: 0 });
  });
});

describe('files: an upload is checked again once the files are ready to save', () => {
  let t: TestApp;
  afterEach(() => {
    vi.restoreAllMocks();
    return t.close();
  });

  /** Runs `meanwhile` while the server is filing the upload away, after the whole request has arrived. */
  const during = (meanwhile: () => void) => {
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementationOnce(async (from, to) => {
      meanwhile();
      return rename(from, to);
    });
  };

  it('keeps nothing when the person is signed out, or the record goes, in the meantime', async () => {
    t = withRecords(await createTestApp());
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const rows = () => t.app.db.prepare('SELECT COUNT(*) AS n FROM attachments').get();
    const file = [{ name: 'vet.pdf', data: PDF }];

    during(() => void t.app.db.prepare('DELETE FROM sessions WHERE member_id = ?').run(sam.member.id));
    expect((await upload(t, sam.cookie, 'pets.record', 'r1', file)).status).toBe(401);
    expect(rows()).toEqual({ n: 0 });

    during(() => void t.app.db.prepare("DELETE FROM pets_records WHERE id = 'r2'").run());
    expect((await upload(t, t.cookie, 'pets.record', 'r2', file)).status).toBe(404);
    expect(rows()).toEqual({ n: 0 });
    expect(fs.readdirSync(storeDir(t)).filter((f) => f !== '.tmp')).toEqual([]);
  });
});

describe('files: booking, vet and insurance paperwork', () => {
  let t: TestApp;
  let adult: string;
  let child: string;
  let display: string;
  let ticket: Attachment;
  let invoice: Attachment;
  beforeAll(async () => {
    t = withRecords(await createTestApp());
    adult = (await t.addMember({ name: 'Sam', role: 'adult' })).cookie;
    child = (await t.addMember({ name: 'Robin', role: 'child' })).cookie;
    display = await displayCookie(t);
    ticket = (await upload(t, t.cookie, 'trips.booking', 'b1', [{ name: 'boarding-pass.pdf', data: PDF }])).body[0];
    invoice = (await upload(t, t.cookie, 'trips.booking', 'b1', [{ name: 'invoice.png', type: 'image/png', data: await plainPng() }])).body[0];
  });
  afterAll(() => t.close());

  it('are adults-only by default: a child sees none of them, by any URL', async () => {
    expect(ticket.childrenCanSee).toBe(false);
    const list = await as(t, child, 'GET', '/api/attachments?ownerType=trips.booking&ownerId=b1');
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual([]);
    expect((await as(t, child, 'GET', '/api/attachments/counts?ownerType=trips.booking')).json()).toEqual({});
    for (const url of [`/api/attachments/${invoice.id}`, invoice.url, `${invoice.url}?download=1`, invoice.thumbUrl!]) {
      expect((await as(t, child, 'GET', url)).statusCode, url).toBe(403);
    }
  });

  it('a grown-up can let the children see one safe file; it is logged, and only that file opens', async () => {
    const record = vi.spyOn(t.app.services.activity!, 'record');
    // A child cannot open it themselves.
    expect((await as(t, child, 'PATCH', `/api/attachments/${ticket.id}`, { childrenCanSee: true })).statusCode).toBe(403);
    const shared = await as(t, adult, 'PATCH', `/api/attachments/${ticket.id}`, { childrenCanSee: true });
    expect(shared.statusCode).toBe(200);
    expect(shared.json().childrenCanSee).toBe(true);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ action: 'shared', recordId: ticket.id, adultOnly: true, summary: expect.stringContaining('let the children see') }));
    record.mockRestore();

    const list = (await as(t, child, 'GET', '/api/attachments?ownerType=trips.booking&ownerId=b1')).json() as Attachment[];
    expect(list.map((a) => a.id)).toEqual([ticket.id]);
    expect((await as(t, child, 'GET', '/api/attachments/counts?ownerType=trips.booking')).json()).toEqual({ b1: 1 });
    expect((await as(t, child, 'GET', ticket.url)).statusCode).toBe(200);
    expect((await as(t, child, 'GET', `/api/attachments/${ticket.id}`)).statusCode).toBe(200);
    expect((await as(t, child, 'GET', invoice.url)).statusCode).toBe(403);
    // Still read-only for them, and still nothing for the wall display.
    expect((await as(t, child, 'PATCH', `/api/attachments/${ticket.id}`, { name: 'mine' })).statusCode).toBe(403);
    expect((await as(t, child, 'DELETE', `/api/attachments/${ticket.id}`)).statusCode).toBe(403);
    expect((await upload(t, child, 'trips.booking', 'b1', [{ name: 'x.pdf', data: PDF }])).status).toBe(403);
    expect((await as(t, display, 'GET', ticket.url)).statusCode).toBe(403);

    // The grown-ups' log says who did it; children never see the line.
    const adultLog = (await as(t, adult, 'GET', '/api/activity')).json() as ActivityPage;
    expect(adultLog.entries.some((e) => e.action === 'shared' && e.recordId === ticket.id)).toBe(true);
    const childLog = (await as(t, child, 'GET', '/api/activity')).json() as ActivityPage;
    expect(childLog.entries.some((e) => e.recordId === ticket.id || e.recordId === invoice.id)).toBe(false);

    // And it can be taken back.
    expect((await as(t, adult, 'PATCH', `/api/attachments/${ticket.id}`, { childrenCanSee: false })).statusCode).toBe(200);
    expect((await as(t, child, 'GET', ticket.url)).statusCode).toBe(403);
  });

  it('a file taken back from the children takes its activity lines with it', async () => {
    const [form] = (await upload(t, t.cookie, 'trips.booking', 'b1', [{ name: 'form.pdf', data: PDF }])).body as Attachment[];
    const lines = async (cookie: string) => ((await as(t, cookie, 'GET', '/api/activity?module=attachments')).json() as ActivityPage).entries.filter((e) => e.recordId === form!.id);
    await as(t, adult, 'PATCH', `/api/attachments/${form!.id}`, { childrenCanSee: true });
    await as(t, adult, 'PATCH', `/api/attachments/${form!.id}`, { name: 'school-form.pdf' });
    expect((await lines(child)).map((e) => e.summary)).toEqual([expect.stringContaining('school-form.pdf')]);

    await as(t, adult, 'PATCH', `/api/attachments/${form!.id}`, { childrenCanSee: false });
    expect(await lines(child)).toEqual([]);
    expect(await lines(adult)).toHaveLength(4);
  });

  it('only paperwork has the switch, and the record’s own guard still wins', async () => {
    const [pet] = (await upload(t, t.cookie, 'pets.record', 'p1', [{ name: 'card.pdf', data: PDF }])).body as Attachment[];
    expect((await t.api('PATCH', `/api/attachments/${pet.id}`, { childrenCanSee: true })).status).toBe(400);
    for (const ownerType of ['house.item', 'money.bill']) {
      // (Our home only takes files for its own records, so a made-up id is refused before the switch.)
      const up = await upload(t, t.cookie, ownerType, 'x1', [{ name: 'x.pdf', data: PDF }]);
      if (up.status === 200) expect((await t.api('PATCH', `/api/attachments/${up.body[0].id}`, { childrenCanSee: true })).status).toBe(400);
    }
    // A vet visit the guard hides from children: sharing the file does not open it.
    t.app.services.attachments!.guard!('pets.appointment', (_type, ownerId, viewer) => !(ownerId === 'secret' && viewer.role === 'child'));
    const [vet] = (await upload(t, t.cookie, 'pets.appointment', 'secret', [{ name: 'vet.pdf', data: PDF }])).body as Attachment[];
    expect((await t.api('PATCH', `/api/attachments/${vet.id}`, { childrenCanSee: true })).status).toBe(200);
    expect((await as(t, child, 'GET', vet.url)).statusCode).toBe(404);
    expect((await as(t, child, 'GET', '/api/attachments?ownerType=pets.appointment&ownerId=secret')).statusCode).toBe(404);
  });
});

/* ───────────────────────────── Every URL form, every visitor ───────────────────────────── */

describe('files: no file is reachable just by knowing its URL', () => {
  let t: TestApp;
  let sam: string;
  let child: string;
  let display: string;
  beforeAll(async () => {
    t = withRecords(await createTestApp());
    sam = (await t.addMember({ name: 'Sam', role: 'adult' })).cookie;
    child = (await t.addMember({ name: 'Robin', role: 'child' })).cookie;
    display = await displayCookie(t);
  });
  afterAll(() => t.close());

  it('checks the session, the role, the record guard and the area on every form of every URL', async () => {
    const houseItem = (await t.api<{ id: string }>('POST', '/api/house/items', { name: 'Boiler' })).body.id;
    const grownUp = (await upload(t, t.cookie, 'house.item', houseItem, [{ name: 'warranty.png', type: 'image/png', data: await plainPng() }])).body[0] as Attachment;
    const family = (await upload(t, t.cookie, 'pets.record', 'vax', [{ name: 'jabs.png', type: 'image/png', data: await plainPng() }])).body[0] as Attachment;
    t.app.services.attachments!.guard!('demo.surprise', (_type, _id, viewer) => viewer.role === 'admin');
    const surprise = (await upload(t, t.cookie, 'demo.surprise', 's1', [{ name: 'receipt.png', type: 'image/png', data: await plainPng() }])).body[0] as Attachment;

    const forms = (a: Attachment) => [`/api/attachments/${a.id}`, a.url, `${a.url}?download=1`, `${a.url}?download=0`, a.thumbUrl!];
    for (const a of [grownUp, family, surprise]) for (const url of forms(a)) expect((await as(t, null, 'GET', url)).statusCode, `signed out ${url}`).toBe(401);
    for (const url of forms(grownUp)) {
      expect((await as(t, child, 'GET', url)).statusCode, url).toBe(403);
      expect((await as(t, display, 'GET', url)).statusCode, url).toBe(403);
      expect((await as(t, sam, 'GET', url)).statusCode, url).toBe(200);
    }
    for (const url of forms(family)) {
      expect((await as(t, child, 'GET', url)).statusCode, url).toBe(200);
      expect((await as(t, display, 'GET', url)).statusCode, url).toBe(403);
    }
    for (const url of forms(surprise)) {
      expect((await as(t, sam, 'GET', url)).statusCode, `other adult ${url}`).toBe(404);
      expect((await as(t, child, 'GET', url)).statusCode, url).toBe(404);
      expect((await as(t, t.cookie, 'GET', url)).statusCode, url).toBe(200);
    }
    // A record taken away by its area takes its files with it, even by direct URL.
    await t.api('PATCH', '/api/settings', { disabledModules: ['pets'] });
    for (const url of forms(family)) expect((await as(t, t.cookie, 'GET', url)).statusCode, url).toBe(404);
    await t.api('PATCH', '/api/settings', { disabledModules: [] });
  });
});

/* ───────────────────────────── Recently deleted ───────────────────────────── */

describe('files: Recently deleted', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = withRecords(await createTestApp());
  });
  afterEach(() => t.close());

  const trashItem = async (cookie: string, recordId: string) => ((await as(t, cookie, 'GET', '/api/trash')).json() as DeletedItem[]).find((i) => i.recordId === recordId);

  it('a deleted file can be put back, with its bytes; purging removes them', async () => {
    expect(t.app.services.trash).toBeTruthy();
    const [a] = (await upload(t, t.cookie, 'pets.record', 'r1', [{ name: 'jabs.png', type: 'image/png', data: await plainPng() }])).body as Attachment[];
    expect((await t.api('DELETE', `/api/attachments/${a.id}`)).status).toBe(200);
    expect((await as(t, t.cookie, 'GET', a.url)).statusCode).toBe(404);
    expect(onDisk(t, a.id)).toBe(true);
    expect((await t.api<StorageUsage>('GET', '/api/storage')).body).toMatchObject({ usedBytes: 0, deletedBytes: a.size });

    const item = await trashItem(t.cookie, a.id);
    expect(item).toMatchObject({ module: 'attachments', recordType: 'attachments.file', title: 'jabs.png' });
    expect((await t.api('POST', `/api/trash/${item!.id}/restore`)).status).toBe(200);
    const back = await as(t, t.cookie, 'GET', a.url);
    expect(back.statusCode).toBe(200);
    expect((await t.api<Attachment[]>('GET', '/api/attachments?ownerType=pets.record&ownerId=r1')).body.map((x) => x.id)).toEqual([a.id]);
    expect((await t.api<StorageUsage>('GET', '/api/storage')).body).toMatchObject({ usedBytes: a.size, deletedBytes: 0 });

    await t.api('DELETE', `/api/attachments/${a.id}`);
    const again = await trashItem(t.cookie, a.id);
    expect((await t.api('DELETE', `/api/trash/${again!.id}`)).status).toBe(200);
    expect(onDisk(t, a.id)).toBe(false);
    expect(fs.existsSync(path.join(storeDir(t), `${a.id}.thumb.jpg`))).toBe(false);
  });

  it('keeps grown-ups’ paperwork and guarded files out of other people’s Recently deleted', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const child = await t.addMember({ name: 'Robin', role: 'child' });
    t.app.services.attachments!.guard!('demo.surprise', (_type, _id, viewer) => viewer.memberId !== sam.member.id);
    const [secret] = (await upload(t, t.cookie, 'demo.surprise', 's1', [{ name: 'present.pdf', data: PDF }])).body as Attachment[];
    const [booking] = (await upload(t, t.cookie, 'trips.booking', 'b1', [{ name: 'booking.pdf', data: PDF }])).body as Attachment[];
    await t.api('DELETE', `/api/attachments/${secret.id}`);
    await t.api('DELETE', `/api/attachments/${booking.id}`);
    expect(await trashItem(t.cookie, secret.id)).toBeTruthy();
    expect(await trashItem(sam.cookie, secret.id)).toBeUndefined();
    expect(await trashItem(sam.cookie, booking.id)).toBeTruthy();
    expect(await trashItem(child.cookie, booking.id)).toBeUndefined();
    expect(await trashItem(child.cookie, secret.id)).toBeUndefined();
  });

  it('keeps a file from someone its record has been closed to since it was deleted', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    let shared = true;
    t.app.services.attachments!.guard!('demo.surprise', (_type, _id, viewer) => shared || viewer.memberId !== sam.member.id);
    const [a] = (await upload(t, t.cookie, 'demo.surprise', 's1', [{ name: 'receipt.pdf', data: PDF }])).body as Attachment[];
    await t.api('DELETE', `/api/attachments/${a.id}`);
    expect(await trashItem(sam.cookie, a.id)).toBeTruthy();
    shared = false;
    expect(await trashItem(sam.cookie, a.id)).toBeUndefined();
    expect(await trashItem(t.cookie, a.id)).toBeTruthy();
  });

  it('lets a child put back only a file on a record whose files they may change', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const theirs = (await as(t, sam.cookie, 'POST', '/api/occasions/bucket', { title: 'Build a den' })).json() as { id: string };
    const other = (await t.api<{ id: string }>('POST', '/api/occasions/bucket', { title: 'See the sea' })).body;
    const restore = async (owner: string) => {
      const [a] = (await upload(t, t.cookie, 'occasions.bucket', owner, [{ name: 'day.pdf', data: PDF }])).body as Attachment[];
      expect((await t.api('DELETE', `/api/attachments/${a.id}`)).status).toBe(200);
      const item = await trashItem(t.cookie, a.id);
      const res = await as(t, sam.cookie, 'POST', `/api/trash/${item!.id}/restore`);
      return { status: res.statusCode, waiting: Boolean(await trashItem(t.cookie, a.id)) };
    };
    expect(await restore(other.id)).toEqual({ status: 403, waiting: true });
    expect(await restore(theirs.id)).toEqual({ status: 200, waiting: false });
  });

  it('puts a file back only when the household’s own limit has room for it', async () => {
    const big = Buffer.concat([PDF, Buffer.alloc(4000, 0x20)]);
    setQuota(t, big.length + 100);
    const [a] = (await upload(t, t.cookie, 'pets.record', 'r1', [{ name: 'first.pdf', data: big }])).body as Attachment[];
    await t.api('DELETE', `/api/attachments/${a.id}`);
    const [b] = (await upload(t, t.cookie, 'pets.record', 'r1', [{ name: 'second.pdf', data: big }])).body as Attachment[];
    const item = await trashItem(t.cookie, a.id);
    const full = await t.api<{ error: string }>('POST', `/api/trash/${item!.id}/restore`);
    expect([full.status, full.body.error]).toEqual([409, 'storage_full']);
    expect(await trashItem(t.cookie, a.id)).toBeTruthy();
    await t.api('DELETE', `/api/attachments/${b.id}`);
    expect((await t.api('POST', `/api/trash/${item!.id}/restore`)).status).toBe(200);
  });

  it('puts a file back without its uploader when they have left the family', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const [a] = (await upload(t, sam.cookie, 'pets.record', 'r1', [{ name: 'x.pdf', data: PDF }])).body as Attachment[];
    await t.api('DELETE', `/api/attachments/${a.id}`);
    await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN });
    const item = await trashItem(t.cookie, a.id);
    expect((await t.api('POST', `/api/trash/${item!.id}/restore`)).status).toBe(200);
    expect((await t.api<Attachment>('GET', `/api/attachments/${a.id}`)).body.uploadedBy).toBeNull();
  });

  it('the clean-up removes only old files that belong to nothing', async () => {
    const [live] = (await upload(t, t.cookie, 'pets.record', 'r1', [{ name: 'live.png', type: 'image/png', data: await plainPng() }])).body as Attachment[];
    const [held] = (await upload(t, t.cookie, 'pets.record', 'r1', [{ name: 'held.pdf', data: PDF }])).body as Attachment[];
    await t.api('DELETE', `/api/attachments/${held.id}`);
    const dir = storeDir(t);
    const stray = path.join(dir, 'strayAAAAAAAAAA.file');
    const fresh = path.join(dir, 'freshAAAAAAAAAA.file');
    const foreign = path.join(dir, 'notes.txt');
    for (const f of [stray, fresh, foreign]) fs.writeFileSync(f, 'x');
    const old = new Date(Date.now() - ORPHAN_MIN_AGE_MS - 60_000);
    for (const f of [stray, foreign, path.join(dir, `${live.id}.file`), path.join(dir, `${live.id}.thumb.jpg`), path.join(dir, `${held.id}.file`)]) fs.utimesSync(f, old, old);

    const inUse = t.app.db.prepare('SELECT 1 FROM attachments WHERE id = ? UNION ALL SELECT 1 FROM attachments_held WHERE id = ?');
    const removed = await sweepOrphans(new AttachmentStorage(t.app.config.dataDir), (id) => inUse.get(id, id) !== undefined);
    expect(removed).toBe(1);
    expect(fs.existsSync(stray)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true); // too new: may be an upload in progress
    expect(fs.existsSync(foreign)).toBe(true); // not a name the store writes
    expect(onDisk(t, live.id)).toBe(true);
    expect(onDisk(t, held.id)).toBe(true); // waiting in Recently deleted
  });
});

/* ───────────────────────────── Storage limit ───────────────────────────── */

describe('files: household storage', () => {
  let t: TestApp;
  let sam: { member: { id: string }; cookie: string };
  let child: string;
  let display: string;
  beforeEach(async () => {
    t = withRecords(await createTestApp());
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
    child = (await t.addMember({ name: 'Robin', role: 'child' })).cookie;
    display = await displayCookie(t);
  });
  afterEach(() => t.close());

  it('only admins see usage and set the limit; the default is no limit', async () => {
    for (const cookie of [sam.cookie, child, display]) {
      expect((await as(t, cookie, 'GET', '/api/storage')).statusCode).toBe(403);
      expect((await as(t, cookie, 'PUT', '/api/storage/quota', { quotaBytes: 10 * 1024 ** 3 })).statusCode).toBe(403);
    }
    expect((await as(t, null, 'GET', '/api/storage')).statusCode).toBe(401);
    const usage = (await t.api<StorageUsage>('GET', '/api/storage')).body;
    expect(usage).toMatchObject({ quotaBytes: null, usedBytes: 0, fraction: null, warning: false, full: false, maxFileBytes: 40 * 1024 * 1024 });

    expect((await t.api('PUT', '/api/storage/quota', { quotaBytes: 1000 })).status).toBe(400);
    expect((await t.api('PUT', '/api/storage/quota', { quotaBytes: 'lots' })).status).toBe(400);
    const set = await t.api<StorageUsage>('PUT', '/api/storage/quota', { quotaBytes: 5 * 1024 ** 3 });
    expect(set.status).toBe(200);
    expect(set.body.quotaBytes).toBe(5 * 1024 ** 3);
    expect((await t.api<StorageUsage>('PUT', '/api/storage/quota', { quotaBytes: null })).body.quotaBytes).toBeNull();
  });

  it('reports usage by area and by person', async () => {
    const pic = await plainPng();
    await upload(t, t.cookie, 'pets.record', 'r1', [{ name: 'a.png', type: 'image/png', data: pic }]);
    await upload(t, sam.cookie, 'trips.booking', 'b1', [{ name: 'b.pdf', data: PDF }]);
    await upload(t, sam.cookie, 'pets.record', 'r2', [{ name: 'c.pdf', data: PDF }]);
    const u = (await t.api<StorageUsage>('GET', '/api/storage')).body;
    expect(u.usedBytes).toBe(pic.length + 2 * PDF.length);
    expect(u.byArea).toEqual(
      expect.arrayContaining([
        { key: 'pets', label: 'Pets', bytes: pic.length + PDF.length, files: 2 },
        { key: 'trips', label: 'Trips', bytes: PDF.length, files: 1 },
      ]),
    );
    expect(u.byMember).toEqual(
      expect.arrayContaining([
        { key: t.admin.id, label: null, bytes: pic.length, files: 1 },
        { key: sam.member.id, label: null, bytes: 2 * PDF.length, files: 2 },
      ]),
    );
    // Someone who has left still counts, as "someone who has left".
    await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN });
    expect((await t.api<StorageUsage>('GET', '/api/storage')).body.byMember).toEqual(expect.arrayContaining([{ key: null, label: null, bytes: 2 * PDF.length, files: 2 }]));
  });

  it('refuses an upload that would pass the limit, with a friendly message, and leaves nothing behind', async () => {
    const pic = await plainPng();
    setQuota(t, pic.length + 10);
    expect((await upload(t, t.cookie, 'pets.record', 'r1', [{ name: 'a.png', type: 'image/png', data: pic }])).status).toBe(200);
    const refused = await upload(t, sam.cookie, 'pets.record', 'r1', [{ name: 'b.pdf', data: PDF }]);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: 'storage_full' });
    expect(refused.body.message).toMatch(/Settings → Storage/);
    expect(refused.body.message).not.toMatch(/undefined|NaN/);
    expect((await t.api<Attachment[]>('GET', '/api/attachments?ownerType=pets.record&ownerId=r1')).body).toHaveLength(1);
    expect(fs.readdirSync(storeDir(t)).filter((f) => f !== '.tmp')).toHaveLength(2); // the first picture and its preview
    expect(fs.readdirSync(path.join(storeDir(t), '.tmp'))).toEqual([]);
    // Deleting frees the room at once.
    const [first] = (await t.api<Attachment[]>('GET', '/api/attachments?ownerType=pets.record&ownerId=r1')).body;
    await t.api('DELETE', `/api/attachments/${first.id}`);
    expect((await upload(t, sam.cookie, 'pets.record', 'r1', [{ name: 'b.pdf', data: PDF }])).status).toBe(200);
  });

  it('two uploads at the same moment cannot both squeeze into the last of the room', async () => {
    const big = Buffer.concat([PDF, Buffer.alloc(4000, 0x20)]);
    setQuota(t, big.length + 100);
    const results = await Promise.all([1, 2, 3].map((i) => upload(t, t.cookie, 'pets.record', `r${i}`, [{ name: `${i}.pdf`, data: big }])));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await t.api<StorageUsage>('GET', '/api/storage')).body.usedBytes).toBe(big.length);
  });

  it('warns the admins once at 90% of the limit', async () => {
    const send = vi.fn(async () => undefined);
    t.app.services.notify = { send };
    const pic = await plainPng();
    setQuota(t, Math.ceil(pic.length / 0.95));
    await upload(t, sam.cookie, 'pets.record', 'r1', [{ name: 'a.png', type: 'image/png', data: pic }]);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ kind: 'system', memberIds: [t.admin.id], url: '/settings/storage', dedupeKey: expect.stringMatching(/^storage-warning-/) }));
    const u = (await t.api<StorageUsage>('GET', '/api/storage')).body;
    expect(u.warning).toBe(true);
    expect(u.full).toBe(false);
  });
});

/* ───────────────────────────── A private expense’s files ───────────────────────────── */

describe('files on a private expense', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('are never named to a grown-up who joins the household later', async () => {
    const made = await t.api<{ id: string }>('POST', '/api/money/expenses', { description: 'Ring', amount: 40, paidBy: t.admin.id, split: [{ memberId: t.admin.id }], private: true });
    expect(made.status).toBe(200);
    const [kept] = (await upload(t, t.cookie, 'money.expense', made.body.id, [{ name: 'quartz-kept.pdf', data: PDF }])).body as Attachment[];
    const [gone] = (await upload(t, t.cookie, 'money.expense', made.body.id, [{ name: 'quartz-gone.pdf', data: PDF }])).body as Attachment[];
    expect((await as(t, t.cookie, 'DELETE', `/api/attachments/${gone.id}`)).statusCode).toBe(200);

    const jo = (await t.addMember({ name: 'Jo', role: 'adult' })).cookie;
    const seen = async (cookie: string) => (await as(t, cookie, 'GET', '/api/activity')).body + (await as(t, cookie, 'GET', '/api/trash')).body;
    expect(await seen(jo)).not.toContain('quartz');
    const [item] = ((await as(t, t.cookie, 'GET', '/api/trash')).json() as DeletedItem[]).filter((d) => d.recordId === gone.id);
    expect(item.title).toBe('quartz-gone.pdf');
    expect((await as(t, jo, 'DELETE', `/api/trash/${item.id}`)).statusCode).toBe(404);
    expect((await as(t, jo, 'GET', kept.url)).statusCode).toBe(404);

    // One saved without its people is asked about when it is read.
    t.app.db.prepare('UPDATE platform_trash SET member_ids = ? WHERE record_id = ?').run('[]', gone.id);
    expect((await as(t, jo, 'GET', '/api/trash')).body).not.toContain('quartz');
    expect((await as(t, jo, 'POST', `/api/trash/${item.id}/restore`)).statusCode).toBe(404);
    expect((await as(t, t.cookie, 'POST', `/api/trash/${item.id}/restore`)).statusCode).toBe(200);
  });
});

/* ───────────────────────────── Search ───────────────────────────── */

describe('files: search', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = withRecords(await createTestApp());
  });
  afterAll(() => t.close());

  it('finds file names and labels, only for people who may open them', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const child = await t.addMember({ name: 'Robin', role: 'child' });
    const display = await displayCookie(t);
    t.app.services.attachments!.guard!('demo.surprise', (_type, _id, viewer) => viewer.memberId !== sam.member.id);
    const [jabs] = (await upload(t, t.cookie, 'pets.record', 'r1', [{ name: 'zebra-jabs.pdf', data: PDF }])).body as Attachment[];
    const [booking] = (await upload(t, t.cookie, 'trips.booking', 'b1', [{ name: 'zebra-booking.pdf', data: PDF }])).body as Attachment[];
    const [secret] = (await upload(t, t.cookie, 'demo.surprise', 's1', [{ name: 'zebra-present.pdf', data: PDF }])).body as Attachment[];
    const find = async (cookie: string) => {
      const res = await as(t, cookie, 'GET', '/api/search?q=zebra');
      return res.statusCode === 200 ? ((res.json() as SearchResults).hits ?? []).filter((h) => h.module === 'attachments').map((h) => h.id).sort() : [];
    };
    expect(await find(t.cookie)).toEqual([jabs.id, booking.id, secret.id].sort());
    expect(await find(sam.cookie)).toEqual([jabs.id, booking.id].sort());
    expect(await find(child.cookie)).toEqual([jabs.id]);
    expect(await find(display)).toEqual([]);
    const hit = ((await t.api<SearchResults>('GET', '/api/search?q=zebra-jabs')).body.hits ?? []).find((h) => h.id === jabs.id);
    expect(hit?.url).toBe(`/files/${jabs.id}`);
    // Shared with the children: now Robin finds it too.
    await t.api('PATCH', `/api/attachments/${booking.id}`, { childrenCanSee: true });
    expect(await find(child.cookie)).toEqual([jabs.id, booking.id].sort());
  });
});
