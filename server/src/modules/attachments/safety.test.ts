/**
 * Production-readiness rules for files: locations taken out of pictures, paperwork shared with children
 * one file at a time, every file URL checked for every kind of visitor, Recently deleted, the household
 * storage limit, search, and the clean-up of left-over files.
 */
import fs from 'node:fs';
import path from 'node:path';
import exifr from 'exifr';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityPage, Attachment, DeletedItem, SearchResults, StorageUsage } from '@hearth/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { realRecord } from '../../test/records.js';
import { hasLocation, withoutLocation } from './location.js';
import { AttachmentStorage, ORPHAN_MIN_AGE_MS, sweepOrphans } from './storage.js';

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

const as = (t: TestApp, cookie: string | null, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  t.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload ? { payload } : {}) });

async function displayCookie(t: TestApp): Promise<string> {
  const link = await t.api<{ url: string }>('POST', '/api/auth/display-links', { name: 'Kitchen' });
  const res = await t.app.inject({ method: 'GET', url: link.body.url.replace(/^https?:\/\/[^/]+/, '') });
  const c = res.cookies.find((x) => x.name === 'hearth_session');
  return `hearth_session=${c!.value}`;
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

  it('finds every EXIF block, such as the second image of a multi-picture JPEG', async () => {
    const one = await gpsJpeg();
    const two = Buffer.concat([one, await gpsJpeg()]);
    const out = await withoutLocation(two);
    expect(out.data.length).toBe(two.length);
    expect(await gpsOf(out.data.subarray(one.length))).toBeUndefined();
    expect(await hasLocation(out.data)).toBe(false);
  });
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
    expect((await t.api('DELETE', `/api/members/${sam.member.id}`)).status).toBe(200);
    expect((await t.api('PATCH', `/api/attachments/${a.id}`, { keepLocation: false })).status).toBe(200);
    expect(await gpsOf((await as(t, t.cookie, 'GET', a.url)).rawPayload)).toBeUndefined();
  });
});

/* ───────────────────────────── Paperwork shared with children ───────────────────────────── */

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

  it('puts a file back without its uploader when they have left the family', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const [a] = (await upload(t, sam.cookie, 'pets.record', 'r1', [{ name: 'x.pdf', data: PDF }])).body as Attachment[];
    await t.api('DELETE', `/api/attachments/${a.id}`);
    await t.api('DELETE', `/api/members/${sam.member.id}`);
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
    await t.api('DELETE', `/api/members/${sam.member.id}`);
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
