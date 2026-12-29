/**
 * Photos, production-readiness rules: locations removed from originals (kept only in a private album whose
 * owner chose it), private albums invisible to everyone else by every route and URL, Recently deleted,
 * the storage limit, search, member removal and the clean-up of left-over files.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import exifr from 'exifr';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REPLAYED_HEADER, type Album, type AlbumWithPhotos, type CalendarEvent, type DeletedItem, type Photo, type SearchResults, type StorageUsage } from '@homewick/shared';
import { runMigrations } from '../../core/db.js';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import photos from './index.js';
import { ORPHAN_MIN_AGE_MS, PhotoStorage, sweepPhotoOrphans } from './storage.js';

const EXIF = {
  IFD0: { Make: 'Pixel', Model: 'Pixel 7' },
  IFD2: { DateTimeOriginal: '2023:07:14 12:30:05' },
  IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 27/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '2/1 35/1 0/1' },
};
const gpsJpeg = (color = '#336699') => sharp({ create: { width: 90, height: 60, channels: 3, background: color } }).withExif(EXIF as never).jpeg().toBuffer();

async function gpsOf(buf: Buffer) {
  try {
    return (await exifr.gps(buf)) as { latitude: number; longitude: number } | undefined;
  } catch {
    return undefined;
  }
}

async function upload(t: TestApp, albumId: string, cookie: string, count = 1) {
  const boundary = `----hearth-privacy-${Math.random().toString(36).slice(2)}`;
  const chunks: Buffer[] = [];
  for (let i = 0; i < count; i++) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="photos"; filename="p${i}.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`), await gpsJpeg(), Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  const res = await t.app.inject({ method: 'POST', url: `/api/albums/${albumId}/photos`, payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, cookie } });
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

const as = (t: TestApp, cookie: string | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  t.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload ? { payload } : {}) });

async function displayCookie(t: TestApp): Promise<string> {
  return (await t.pairDisplay('Hall')).cookie;
}

const albumDir = (t: TestApp, id: string) => path.join(t.app.config.dataDir, 'photos', id);

let t: TestApp;
let sam: { member: { id: string }; cookie: string };
let child: { member: { id: string }; cookie: string };
let display: string;
beforeEach(async () => {
  t = await createTestApp();
  sam = await t.addMember({ name: 'Sam', role: 'adult' });
  child = await t.addMember({ name: 'Robin', role: 'child' });
  display = await displayCookie(t);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

describe('photos: locations', () => {
  it('a family album’s originals lose their location; display copies and thumbnails never had any metadata', async () => {
    const album = (await t.api<Album>('POST', '/api/albums', { title: 'Beach' })).body;
    expect(album).toMatchObject({ private: false, keepLocation: false });
    const [photo] = (await upload(t, album.id, t.cookie)).body as Photo[];
    // Stored exactly as it came (the GPS is still in the file on disk).
    const stored = fs.readFileSync(path.join(albumDir(t, album.id), `${photo.id}.original.jpg`));
    expect((await gpsOf(stored))?.latitude).toBeCloseTo(51.45, 1);

    for (const cookie of [t.cookie, sam.cookie, child.cookie, display]) {
      for (const url of [photo.originalUrl, `${photo.originalUrl}?download=1`]) {
        const res = await as(t, cookie, 'GET', url);
        expect(res.statusCode, url).toBe(200);
        expect(res.headers['content-type']).toBe('image/jpeg');
        expect(res.headers['cache-control']).toBe('private, no-cache');
        expect(Number(res.headers['content-length'])).toBe(res.rawPayload.length);
        expect(await gpsOf(res.rawPayload)).toBeUndefined();
        expect((await exifr.parse(res.rawPayload)).Make).toBe('Pixel'); // the rest of the camera details stay
      }
    }
    for (const url of [photo.thumbUrl, photo.displayUrl]) {
      const res = await as(t, t.cookie, 'GET', url);
      expect(await exifr.parse(res.rawPayload).catch(() => undefined), url).toBeFalsy();
    }
  });

  it('keeps the location only in a private album whose owner chose it, and only for them', async () => {
    // Only a private album can keep locations.
    expect((await as(t, sam.cookie, 'POST', '/api/albums', { title: 'X', keepLocation: true })).statusCode).toBe(400);
    const album = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Walks', private: true })).json() as Album;
    expect(album).toMatchObject({ private: true, keepLocation: false });
    const [photo] = (await upload(t, album.id, sam.cookie)).body as Photo[];
    expect(await gpsOf((await as(t, sam.cookie, 'GET', photo.originalUrl)).rawPayload)).toBeUndefined();

    const on = await as(t, sam.cookie, 'PATCH', `/api/albums/${album.id}`, { keepLocation: true });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toMatchObject({ private: true, keepLocation: true });
    expect((await gpsOf((await as(t, sam.cookie, 'GET', photo.originalUrl)).rawPayload))?.latitude).toBeCloseTo(51.45, 1);

    // Sharing the album with the family switches it off again.
    const shared = await as(t, sam.cookie, 'PATCH', `/api/albums/${album.id}`, { private: false });
    expect(shared.json()).toMatchObject({ private: false, keepLocation: false });
    expect(await gpsOf((await as(t, sam.cookie, 'GET', photo.originalUrl)).rawPayload)).toBeUndefined();
    expect((await as(t, sam.cookie, 'PATCH', `/api/albums/${album.id}`, { keepLocation: true })).statusCode).toBe(400);
  });
  it('keeps a location only on photos the album owner added', async () => {
    // Sam made the family album, so Sam may move what is in it into a private one.
    const family = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Family' })).json() as Album;
    const [theirs] = (await upload(t, family.id, t.cookie)).body as Photo[];
    const album = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Mine', private: true, keepLocation: true })).json() as Album;
    const [mine] = (await upload(t, album.id, sam.cookie)).body as Photo[];
    expect((await as(t, sam.cookie, 'PATCH', `/api/photos/${theirs.id}`, { albumId: album.id })).statusCode).toBe(200);

    expect(await gpsOf((await as(t, sam.cookie, 'GET', theirs.originalUrl)).rawPayload)).toBeUndefined();
    expect(await gpsOf((await as(t, sam.cookie, 'GET', `${theirs.originalUrl}?download=1`)).rawPayload)).toBeUndefined();
    // The owner's own photo still keeps it.
    expect((await gpsOf((await as(t, sam.cookie, 'GET', mine.originalUrl)).rawPayload))?.latitude).toBeCloseTo(51.45, 1);

    // The same for a whole family album made private afterwards.
    const trip = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Trip' })).json() as Album;
    const [other] = (await upload(t, trip.id, t.cookie)).body as Photo[];
    expect((await as(t, sam.cookie, 'PATCH', `/api/albums/${trip.id}`, { private: true, keepLocation: true })).statusCode).toBe(200);
    expect(await gpsOf((await as(t, sam.cookie, 'GET', other.originalUrl)).rawPayload)).toBeUndefined();
  });
});

describe('photos: moving a photo into a private album', () => {
  const REFUSAL = 'Only the person who added this photo, or who made the album, can move it to a private album';
  let kim: { member: { id: string }; cookie: string };
  beforeEach(async () => {
    kim = await t.addMember({ name: 'Kim', role: 'adult' });
  });
  const make = async (cookie: string, title: string, extra: object = {}) => (await as(t, cookie, 'POST', '/api/albums', { title, ...extra })).json() as Album;
  const move = (cookie: string, photo: Photo, to: Album, extra: object = {}) => as(t, cookie, 'PATCH', `/api/photos/${photo.id}`, { albumId: to.id, ...extra });
  const row = (id: string) => t.app.db.prepare('SELECT album_id, caption, favorite FROM photos WHERE id = ?').get(id);
  const leave = async (id: string) => expect((await t.api('DELETE', `/api/members/${id}`, { parentPin: TEST_PIN })).status).toBe(200);

  it('is for whoever added it or made the album it is in', async () => {
    const family = await make(sam.cookie, 'Beach');
    const [a, b] = (await upload(t, family.id, kim.cookie, 2)).body as Photo[];
    const other = await t.addMember({ name: 'Jo', role: 'adult' });
    const jos = await make(other.cookie, 'Jo’s', { private: true });
    for (const [cookie, to] of [[other.cookie, jos], [t.cookie, await make(t.cookie, 'Admin’s', { private: true })]] as const) {
      const res = await move(cookie, a, to, { caption: 'Hidden', favorite: true });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ message: REFUSAL });
    }
    // Nothing sent with the move was saved, and the photo stayed with the family.
    expect(row(a.id)).toEqual({ album_id: family.id, caption: '', favorite: 0 });
    expect(fs.readdirSync(albumDir(t, family.id)).some((f) => f.startsWith(a.id))).toBe(true);

    expect((await move(kim.cookie, a, await make(kim.cookie, 'Kim’s', { private: true }))).statusCode).toBe(200);
    expect((await move(sam.cookie, b, await make(sam.cookie, 'Sam’s', { private: true }))).statusCode).toBe(200);
  });

  it('leaves moving between family albums as it was', async () => {
    const family = await make(sam.cookie, 'Beach');
    const garden = await make(sam.cookie, 'Garden');
    const [a] = (await upload(t, family.id, sam.cookie)).body as Photo[];
    expect((await move(kim.cookie, a, garden, { caption: 'Sunny' })).statusCode).toBe(200);
  });

  it('is for the adder or an admin once the album’s maker has left', async () => {
    const family = await make(sam.cookie, 'Beach');
    const [a, b] = (await upload(t, family.id, kim.cookie, 2)).body as Photo[];
    await leave(sam.member.id);
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const refused = await move(jo.cookie, a, await make(jo.cookie, 'Jo’s', { private: true }));
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ message: 'Only the person who added this photo, or an admin, can move it to a private album' });
    expect((await move(kim.cookie, a, await make(kim.cookie, 'Kim’s', { private: true }))).statusCode).toBe(200);
    expect((await move(t.cookie, b, await make(t.cookie, 'Admin’s', { private: true }))).statusCode).toBe(200);
  });

  it('is for the album’s maker once the adder has left', async () => {
    const family = await make(sam.cookie, 'Beach');
    const [a] = (await upload(t, family.id, kim.cookie)).body as Photo[];
    await leave(kim.member.id);
    const mine = await make(t.cookie, 'Admin’s', { private: true });
    expect((await move(t.cookie, a, mine)).statusCode).toBe(403);
    expect((await move(sam.cookie, a, await make(sam.cookie, 'Sam’s', { private: true }))).statusCode).toBe(200);
  });

  it('works from one private album to another for its owner, and for admins once the owner has left', async () => {
    const family = await make(sam.cookie, 'Beach');
    const [theirs] = (await upload(t, family.id, kim.cookie)).body as Photo[];
    const first = await make(sam.cookie, 'First', { private: true });
    const second = await make(sam.cookie, 'Second', { private: true });
    expect((await move(sam.cookie, theirs, first)).statusCode).toBe(200);
    expect((await move(sam.cookie, theirs, second)).statusCode).toBe(200);
    await leave(sam.member.id);
    expect((await move(t.cookie, theirs, await make(t.cookie, 'Admin’s', { private: true }))).statusCode).toBe(200);
  });
});

describe('photos: private albums', () => {
  it('takes no photos from someone made a child while their upload was still arriving', async () => {
    const album = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Mine', private: true })).json() as Album;
    const boundary = '----slow';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="photos"; filename="p.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
      await gpsJpeg(),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const status = await slowUpload(t, `/api/albums/${album.id}/photos`, sam.cookie, payload, `multipart/form-data; boundary=${boundary}`, async () => {
      expect((await t.api('PATCH', `/api/members/${sam.member.id}`, { role: 'child', parentPin: TEST_PIN })).status).toBe(200);
    });
    expect(status).toBe(404);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM photos').get()).toEqual({ n: 0 });
  });

  it('only a grown-up can make one, and only the album’s maker can change its privacy', async () => {
    expect((await as(t, child.cookie, 'POST', '/api/albums', { title: 'Mine', private: true })).statusCode).toBe(403);
    const family = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Family' })).json() as Album;
    expect((await t.api('PATCH', `/api/albums/${family.id}`, { private: true })).status).toBe(403); // an admin can't take Sam's album
    expect((await as(t, sam.cookie, 'PATCH', `/api/albums/${family.id}`, { private: true })).statusCode).toBe(200);
  });

  it('is invisible to everyone else: lists, albums, every media URL, uploads, edits, slideshow, memories and search', async () => {
    const album = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Zanzibar secrets', private: true })).json() as Album;
    const [photo] = (await upload(t, album.id, sam.cookie)).body as Photo[];
    await as(t, sam.cookie, 'PATCH', `/api/photos/${photo.id}`, { caption: 'Zanzibar sunset', favorite: true });
    const family = (await t.api<Album>('POST', '/api/albums', { title: 'Family' })).body;
    const [familyPhoto] = (await upload(t, family.id, t.cookie)).body as Photo[];

    // The owner sees it all.
    expect((await as(t, sam.cookie, 'GET', '/api/albums')).json().map((a: Album) => a.id)).toContain(album.id);
    expect((await as(t, sam.cookie, 'GET', `/api/albums/${album.id}`)).statusCode).toBe(200);

    for (const [who, cookie] of [
      ['admin', t.cookie],
      ['child', child.cookie],
      ['display', display],
    ] as const) {
      expect((await as(t, cookie, 'GET', '/api/albums')).json().map((a: Album) => a.id), who).not.toContain(album.id);
      expect((await as(t, cookie, 'GET', `/api/albums/${album.id}`)).statusCode, who).toBe(404);
      for (const url of [photo.thumbUrl, photo.displayUrl, photo.originalUrl, `${photo.originalUrl}?download=1`]) {
        expect((await as(t, cookie, 'GET', url)).statusCode, `${who} ${url}`).toBe(404);
      }
      const slideshow = (await as(t, cookie, 'GET', '/api/photos/slideshow')).json() as Photo[];
      expect(slideshow.map((p) => p.id), who).not.toContain(photo.id);
      expect(slideshow.map((p) => p.id), who).toContain(familyPhoto.id);
      if (who !== 'display') {
        expect((await as(t, cookie, 'PATCH', `/api/albums/${album.id}`, { title: 'Mine now' })).statusCode, who).toBe(404);
        expect((await as(t, cookie, 'DELETE', `/api/albums/${album.id}`)).statusCode, who).toBe(404);
        expect((await as(t, cookie, 'PATCH', `/api/photos/${photo.id}`, { caption: 'x' })).statusCode, who).toBe(404);
        expect((await as(t, cookie, 'DELETE', `/api/photos/${photo.id}`)).statusCode, who).toBe(404);
        expect((await upload(t, album.id, cookie)).status, who).toBe(404);
        // Nor can someone move their photo into it.
        expect((await as(t, cookie, 'PATCH', `/api/photos/${familyPhoto.id}`, { albumId: album.id })).statusCode, who).toBe(400);
        const hits = ((await as(t, cookie, 'GET', '/api/search?q=Zanzibar')).json() as SearchResults).hits ?? [];
        expect(hits.filter((h) => h.module === 'photos'), who).toEqual([]);
      }
    }
    // The slideshow is the family's: not even the owner's private photos join it.
    expect(((await as(t, sam.cookie, 'GET', '/api/photos/slideshow')).json() as Photo[]).map((p) => p.id)).not.toContain(photo.id);
    // The owner finds both the album and the caption.
    const mine = ((await as(t, sam.cookie, 'GET', '/api/search?q=Zanzibar')).json() as SearchResults).hits.filter((h) => h.module === 'photos');
    expect(mine.map((h) => h.url).sort()).toEqual([`/photos/${album.id}`, `/photos/${album.id}/p/${photo.id}`].sort());
    // Signed out: nothing at all.
    expect((await as(t, null, 'GET', photo.thumbUrl)).statusCode).toBe(401);
  });

  it('memories include a private album’s photos only for its owner', async () => {
    const album = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Private', private: true })).json() as Album;
    const [photo] = (await upload(t, album.id, sam.cookie)).body as Photo[];
    // A year ago today, household time.
    const lastYear = new Date(Date.now() - 365 * 86_400_000).toISOString();
    t.app.db.prepare('UPDATE photos SET taken_at = ? WHERE id = ?').run(lastYear, photo.id);
    expect(((await as(t, sam.cookie, 'GET', '/api/photos/memories')).json() as Photo[]).map((p) => p.id)).toContain(photo.id);
    for (const cookie of [t.cookie, child.cookie, display]) expect(((await as(t, cookie, 'GET', '/api/photos/memories')).json() as Photo[]).map((p) => p.id)).not.toContain(photo.id);
  });

  it('passes to the admins when its owner leaves, with locations removed again', async () => {
    const album = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Sam’s', private: true, keepLocation: true })).json() as Album;
    const [photo] = (await upload(t, album.id, sam.cookie)).body as Photo[];
    expect((await t.api('GET', `/api/albums/${album.id}`)).status).toBe(404);
    expect((await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    const now = await t.api<Album>('GET', `/api/albums/${album.id}`);
    expect(now.status).toBe(200);
    expect(now.body).toMatchObject({ private: true, keepLocation: false, ownerless: true });
    // Nobody would get the location back now, so the switch cannot be turned on.
    const switched = await t.api('PATCH', `/api/albums/${album.id}`, { keepLocation: true });
    expect(switched.status).toBe(400);
    expect(switched.body.message).toMatch(/no owner/);
    expect(await gpsOf((await as(t, t.cookie, 'GET', photo.originalUrl)).rawPayload)).toBeUndefined();
    // Still nobody else's.
    const other = await t.addMember({ name: 'Kim', role: 'adult' });
    expect((await as(t, other.cookie, 'GET', `/api/albums/${album.id}`)).statusCode).toBe(404);
    expect((await as(t, child.cookie, 'GET', photo.thumbUrl)).statusCode).toBe(404);
    // The admins may hand it back to the family.
    expect((await t.api('PATCH', `/api/albums/${album.id}`, { private: false })).status).toBe(200);
    expect((await as(t, other.cookie, 'GET', `/api/albums/${album.id}`)).statusCode).toBe(200);
  });
});

describe('photos: sending the same upload again', () => {
  it('adds the photos once, even when the connection went before the answer arrived', async () => {
    const album = (await t.api<Album>('POST', '/api/albums', { title: 'Beach' })).body;
    const boundary = '----hearth-repeat';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="photos"; filename="p.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
      await gpsJpeg(),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const headers = { cookie: t.cookie, 'content-type': `multipart/form-data; boundary=${boundary}`, 'x-homewick-request-id': 'req-cccccccccccccccc' };
    const url = `/api/albums/${album.id}/photos`;
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = t.app.server.address() as { port: number };
    const lost = http.request({ host: '127.0.0.1', port, method: 'POST', path: url, agent: false, headers: { ...headers, 'content-length': payload.length } });
    lost.on('error', () => undefined);
    // The connection goes once the server has the whole upload, before it has answered.
    t.app.server.once('request', (req: http.IncomingMessage) => req.once('end', () => lost.destroy()));
    lost.end(payload);
    const count = (table: string) => (t.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    await vi.waitFor(() => expect(count('request_log')).toBe(1), { timeout: 10_000 });

    const again = await t.app.inject({ method: 'POST', url, payload, headers });
    expect(again.statusCode).toBeLessThan(300);
    expect(again.headers[REPLAYED_HEADER.toLowerCase()]).toBe('1');
    expect((again.json() as Photo[]).map((p) => p.albumId)).toEqual([album.id]);
    expect(count('photos')).toBe(1);
  });
});

describe('photos: Recently deleted', () => {
  const item = async (cookie: string, recordId: string) => ((await as(t, cookie, 'GET', '/api/trash')).json() as DeletedItem[]).find((i) => i.recordId === recordId);

  it('a deleted photo comes back with its files; purging removes them', async () => {
    const album = (await t.api<Album>('POST', '/api/albums', { title: 'Beach' })).body;
    const [a, b] = (await upload(t, album.id, t.cookie, 2)).body as Photo[];
    expect((await t.api('DELETE', `/api/photos/${a.id}`)).status).toBe(200);
    expect((await as(t, t.cookie, 'GET', a.thumbUrl)).statusCode).toBe(404);
    const deleted = await item(t.cookie, a.id);
    expect(deleted).toMatchObject({ module: 'photos', recordType: 'photos.photo' });
    // A grown-up's photo is for a grown-up to put back.
    expect(await item(child.cookie, a.id)).toBeUndefined();
    expect((await t.api('POST', `/api/trash/${deleted!.id}/restore`)).status).toBe(200);
    expect((await as(t, t.cookie, 'GET', a.originalUrl)).statusCode).toBe(200);
    expect((await t.api<AlbumWithPhotos>('GET', `/api/albums/${album.id}`)).body.photos.map((p) => p.id).sort()).toEqual([a.id, b.id].sort());

    await t.api('DELETE', `/api/photos/${a.id}`);
    const again = await item(t.cookie, a.id);
    expect((await t.api('DELETE', `/api/trash/${again!.id}`)).status).toBe(200);
    expect(fs.readdirSync(albumDir(t, album.id)).filter((f) => f.startsWith(a.id))).toEqual([]);
    expect(fs.readdirSync(albumDir(t, album.id)).filter((f) => f.startsWith(b.id))).toHaveLength(3);
  });

  it('a child puts back the photos and albums they may delete, and no others', async () => {
    const family = (await t.api<Album>('POST', '/api/albums', { title: 'Fair' })).body;
    const [parents] = (await upload(t, family.id, t.cookie)).body as Photo[];
    const [own] = (await upload(t, family.id, child.cookie)).body as Photo[];
    const [removed] = (await upload(t, family.id, child.cookie)).body as Photo[];
    for (const p of [parents, removed]) await t.api('DELETE', `/api/photos/${p.id}`);
    await as(t, child.cookie, 'DELETE', `/api/photos/${own.id}`);
    for (const p of [own, removed]) {
      expect((await as(t, child.cookie, 'POST', `/api/trash/${(await item(child.cookie, p.id))!.id}/restore`)).statusCode).toBe(200);
    }
    expect(await item(child.cookie, parents.id)).toBeUndefined();
    const theirs = (await item(t.cookie, parents.id))!;
    expect((await as(t, child.cookie, 'POST', `/api/trash/${theirs.id}/restore`)).statusCode).not.toBe(200);

    await t.api('DELETE', `/api/albums/${family.id}`);
    expect(await item(child.cookie, family.id)).toBeUndefined();
    const drawings = (await as(t, child.cookie, 'POST', '/api/albums', { title: 'Drawings' })).json() as Album;
    await upload(t, drawings.id, child.cookie);
    await t.api('DELETE', `/api/albums/${drawings.id}`);
    expect((await as(t, child.cookie, 'POST', `/api/trash/${(await item(child.cookie, drawings.id))!.id}/restore`)).statusCode).toBe(200);
  });

  it('a child is refused a photo that was listed for them before, when it is not theirs', async () => {
    const family = (await t.api<Album>('POST', '/api/albums', { title: 'Fair' })).body;
    const [parents] = (await upload(t, family.id, t.cookie)).body as Photo[];
    await t.api('DELETE', `/api/photos/${parents.id}`);
    // An entry marked as one a child may put back.
    t.app.db.prepare('UPDATE platform_trash SET children_may_restore = 1').run();
    const listed = (await item(child.cookie, parents.id))!;
    const refused = await as(t, child.cookie, 'POST', `/api/trash/${listed.id}/restore`);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().message).toMatch(/Ask a grown-up/);
    expect((await t.api<AlbumWithPhotos>('GET', `/api/albums/${family.id}`)).body.photos).toEqual([]);
  });

  it('putting a photo or an album back needs room, like adding it', async () => {
    const album = (await t.api<Album>('POST', '/api/albums', { title: 'Full' })).body;
    const [a] = (await upload(t, album.id, t.cookie)).body as Photo[];
    await t.api('DELETE', `/api/photos/${a.id}`);
    const limit = (bytes: number) => t.app.db.prepare("INSERT OR REPLACE INTO attachments_settings (key, value, updated_at) VALUES ('quota_bytes', ?, ?)").run(String(bytes), new Date().toISOString());
    limit(10);
    const photo = (await item(t.cookie, a.id))!;
    const refused = await t.api('POST', `/api/trash/${photo.id}/restore`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('storage_full');
    expect(await item(t.cookie, a.id)).toBeTruthy();
    limit(10_000_000);
    expect((await t.api('POST', `/api/trash/${photo.id}/restore`)).status).toBe(200);
    await t.api('DELETE', `/api/albums/${album.id}`);
    limit(10);
    const whole = (await item(t.cookie, album.id))!;
    expect((await t.api('POST', `/api/trash/${whole.id}/restore`)).status).toBe(409);
    expect((await t.api('GET', `/api/albums/${album.id}`)).status).toBe(404);
  });

  it('a deleted album put back is named on its event again, unless another album is by then', async () => {
    const event = (await t.api<CalendarEvent>('POST', '/api/events', { title: 'Cornwall', start: '2026-08-01', end: '2026-08-02', allDay: true })).body;
    const named = async () => (await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body.albumId;
    const album = async (input: object) => (await t.api<Album>('POST', '/api/albums', { title: 'Trip', eventId: event.id, ...input })).body;
    const remove = async (id: string) => {
      await t.api('DELETE', `/api/albums/${id}`);
      await t.api('PATCH', `/api/events/${event.id}`, { albumId: null });
    };
    const putBack = async (id: string) => expect((await t.api('POST', `/api/trash/${(await item(t.cookie, id))!.id}/restore`)).status).toBe(200);

    const mine = await album({});
    await t.api('PATCH', `/api/events/${event.id}`, { albumId: mine.id });
    await remove(mine.id);
    await putBack(mine.id);
    expect(await named()).toBe(mine.id);

    await remove(mine.id);
    const other = await album({});
    await t.api('PATCH', `/api/events/${event.id}`, { albumId: other.id });
    await putBack(mine.id);
    expect(await named()).toBe(other.id);

    await t.api('PATCH', `/api/events/${event.id}`, { albumId: null });
    const secret = await album({ private: true });
    await remove(secret.id);
    await putBack(secret.id);
    expect(t.app.db.prepare('SELECT album_id FROM calendar_events WHERE id = ?').get(event.id)).toEqual({ album_id: null });
  });

  it('a deleted album comes back with its photos; a photo of a purged album cannot', async () => {
    const album = (await t.api<Album>('POST', '/api/albums', { title: 'Cornwall' })).body;
    const [a, b] = (await upload(t, album.id, t.cookie, 2)).body as Photo[];
    await t.api('DELETE', `/api/photos/${a.id}`);
    expect((await t.api('DELETE', `/api/albums/${album.id}`)).status).toBe(200);
    expect((await t.api('GET', `/api/albums/${album.id}`)).status).toBe(404);
    expect((await as(t, t.cookie, 'GET', b.displayUrl)).statusCode).toBe(404);
    expect((await t.api<StorageUsage>('GET', '/api/storage')).body.usedBytes).toBe(0);

    const albumItem = await item(t.cookie, album.id);
    expect((await t.api('POST', `/api/trash/${albumItem!.id}/restore`)).status).toBe(200);
    const back = (await t.api<AlbumWithPhotos>('GET', `/api/albums/${album.id}`)).body;
    expect(back.photos.map((p) => p.id)).toEqual([b.id]);
    expect((await as(t, t.cookie, 'GET', b.displayUrl)).statusCode).toBe(200);

    // Delete it again and purge it: the photo deleted earlier keeps its files until its own turn.
    await t.api('DELETE', `/api/albums/${album.id}`);
    const again = await item(t.cookie, album.id);
    expect((await t.api('DELETE', `/api/trash/${again!.id}`)).status).toBe(200);
    expect(fs.readdirSync(albumDir(t, album.id)).sort()).toEqual([`${a.id}.display.webp`, `${a.id}.original.jpg`, `${a.id}.thumb.webp`]);
    const photoItem = await item(t.cookie, a.id);
    const refused = await t.api('POST', `/api/trash/${photoItem!.id}/restore`);
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/Put the album “Cornwall” back first/);
    expect((await t.api('DELETE', `/api/trash/${photoItem!.id}`)).status).toBe(200);
    expect(fs.existsSync(albumDir(t, album.id))).toBe(false);
  });

  it('a private album’s deleted photos stay private in Recently deleted', async () => {
    const album = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Mine', private: true })).json() as Album;
    const [p] = (await upload(t, album.id, sam.cookie)).body as Photo[];
    await as(t, sam.cookie, 'DELETE', `/api/photos/${p.id}`);
    await as(t, sam.cookie, 'DELETE', `/api/albums/${album.id}`);
    expect(await item(sam.cookie, p.id)).toBeTruthy();
    expect(await item(sam.cookie, album.id)).toBeTruthy();
    for (const cookie of [t.cookie, child.cookie]) {
      expect(await item(cookie, p.id)).toBeUndefined();
      expect(await item(cookie, album.id)).toBeUndefined();
    }
  });

  it('a photo deleted from a family album is the owner’s alone once the album is made private', async () => {
    const album = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Walks' })).json() as Album;
    const [p] = (await upload(t, album.id, child.cookie)).body as Photo[];
    await as(t, sam.cookie, 'DELETE', `/api/photos/${p.id}`);
    expect(await item(child.cookie, p.id)).toBeTruthy();
    expect((await as(t, sam.cookie, 'PATCH', `/api/albums/${album.id}`, { private: true })).statusCode).toBe(200);
    for (const cookie of [t.cookie, child.cookie]) expect(await item(cookie, p.id)).toBeUndefined();
    const mine = (await item(sam.cookie, p.id))!;
    expect((await t.api('DELETE', `/api/trash/${mine.id}`)).status).toBe(404);
    expect((await as(t, child.cookie, 'POST', `/api/trash/${mine.id}/restore`)).statusCode).toBe(404);
    expect((await as(t, sam.cookie, 'POST', `/api/trash/${mine.id}/restore`)).statusCode).toBe(200);
    // The line in the activity log is the owner's too.
    expect((await as(t, sam.cookie, 'GET', '/api/activity')).body).toContain('put back');
    expect((await as(t, child.cookie, 'GET', '/api/activity')).body).not.toContain('put back');
  });

  it('a photo deleted from an album that was made private and then deleted stays the owner’s alone', async () => {
    const album = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Walks' })).json() as Album;
    const [p] = (await upload(t, album.id, sam.cookie)).body as Photo[];
    await as(t, sam.cookie, 'DELETE', `/api/photos/${p.id}`);
    expect((await as(t, sam.cookie, 'PATCH', `/api/albums/${album.id}`, { private: true })).statusCode).toBe(200);
    expect((await as(t, sam.cookie, 'DELETE', `/api/albums/${album.id}`)).statusCode).toBe(200);
    const hidden = async () => {
      for (const cookie of [t.cookie, child.cookie]) expect(await item(cookie, p.id)).toBeUndefined();
      expect(await item(sam.cookie, p.id)).toBeTruthy();
    };
    await hidden();
    const mine = (await item(sam.cookie, p.id))!;
    expect((await t.api('DELETE', `/api/trash/${mine.id}`)).status).toBe(404);
    expect((await as(t, child.cookie, 'POST', `/api/trash/${mine.id}/restore`)).statusCode).toBe(404);
    // Still so after the album has been deleted for good.
    const albumItem = (await item(sam.cookie, album.id))!;
    expect((await as(t, sam.cookie, 'DELETE', `/api/trash/${albumItem.id}`)).statusCode).toBe(200);
    await hidden();
  });

  it('photos already waiting when the album’s privacy began to be kept take it from the album’s entry', async () => {
    const album = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Walks' })).json() as Album;
    const [p] = (await upload(t, album.id, sam.cookie)).body as Photo[];
    await as(t, sam.cookie, 'DELETE', `/api/photos/${p.id}`);
    await as(t, sam.cookie, 'PATCH', `/api/albums/${album.id}`, { private: true });
    await as(t, sam.cookie, 'DELETE', `/api/albums/${album.id}`);
    // The tables as they were before, then brought up to date.
    t.app.db.exec("ALTER TABLE photos_held DROP COLUMN private; ALTER TABLE photos_held DROP COLUMN private_to; DELETE FROM _migrations WHERE id = 'photos-003-held-privacy'");
    runMigrations(t.app.db, photos.migrations!);
    for (const cookie of [t.cookie, child.cookie]) expect(await item(cookie, p.id)).toBeUndefined();
    expect(await item(sam.cookie, p.id)).toBeTruthy();
  });

  it('the clean-up removes only old files of photos that are gone', async () => {
    const album = (await t.api<Album>('POST', '/api/albums', { title: 'A' })).body;
    const [live, held] = (await upload(t, album.id, t.cookie, 2)).body as Photo[];
    await t.api('DELETE', `/api/photos/${held.id}`);
    const dir = albumDir(t, album.id);
    const stray = path.join(dir, 'strayAAAAAAAAAA.original.jpg');
    const lostDir = path.join(t.app.config.dataDir, 'photos', 'lostAlbumAAAAA');
    fs.writeFileSync(stray, 'x');
    fs.mkdirSync(lostDir);
    const old = new Date(Date.now() - ORPHAN_MIN_AGE_MS - 60_000);
    for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), old, old);
    const db = t.app.db;
    const photoInUse = db.prepare("SELECT 1 FROM photos WHERE id = ? UNION ALL SELECT 1 FROM photos_held WHERE kind = 'photo' AND id = ?");
    const albumInUse = db.prepare('SELECT 1 FROM albums WHERE id = ? UNION ALL SELECT 1 FROM photos_held WHERE album_id = ? UNION ALL SELECT 1 FROM photos WHERE album_id = ?');
    const removed = await sweepPhotoOrphans(new PhotoStorage(t.app.config.dataDir), {
      photo: (id) => photoInUse.get(id, id) !== undefined,
      album: (id) => albumInUse.get(id, id, id) !== undefined,
    });
    expect(removed).toBe(1);
    expect(fs.existsSync(stray)).toBe(false);
    expect(fs.existsSync(lostDir)).toBe(false);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith(live.id))).toHaveLength(3);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith(held.id))).toHaveLength(3);
  });
});

describe('photos: storage and the activity log', () => {
  const form = async (files: { data: Buffer }[]) => {
    const boundary = '----slow';
    const chunks: Buffer[] = [];
    for (const f of files) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="photos"; filename="p.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`), f.data, Buffer.from('\r\n'));
    chunks.push(Buffer.from(`--${boundary}--\r\n`));
    return { payload: Buffer.concat(chunks), type: `multipart/form-data; boundary=${boundary}` };
  };

  it('stops taking photos in once they hold far more than there is room for', async () => {
    const album = (await t.api<Album>('POST', '/api/albums', { title: 'A' })).body;
    t.app.db.prepare("INSERT INTO attachments_settings (key, value, updated_at) VALUES ('quota_bytes', ?, ?)").run(String(1024 * 1024), new Date().toISOString());
    // Four large photos (real ones, with 30 MB after the picture): the third passes what is allowed to arrive.
    const large = Buffer.concat([await gpsJpeg(), Buffer.alloc(30 * 1024 * 1024)]);
    const { payload, type } = await form([0, 1, 2, 3].map(() => ({ data: large })));
    const written = vi.spyOn(fs, 'createWriteStream');
    const res = await t.app.inject({ method: 'POST', url: `/api/albums/${album.id}/photos`, payload, headers: { 'content-type': type, cookie: t.cookie } });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('storage_full');
    expect(written).toHaveBeenCalledTimes(3);
    expect(fs.readdirSync(path.join(t.app.config.dataDir, 'photos', '.tmp'))).toEqual([]);
    expect(fs.readdirSync(albumDir(t, album.id))).toEqual([]);
    // Nothing is left counted once the request is over.
    expect((await upload(t, album.id, t.cookie)).status).toBe(200);
  });

  it('keeps the line about an upload as private as the album has become meanwhile', async () => {
    const album = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Walks' })).json() as Album;
    const record = vi.spyOn(t.app.services.activity!, 'record');
    const { payload, type } = await form([{ data: await gpsJpeg() }]);
    const status = await slowUpload(t, `/api/albums/${album.id}/photos`, sam.cookie, payload, type, async () => {
      expect((await as(t, sam.cookie, 'PATCH', `/api/albums/${album.id}`, { private: true })).statusCode).toBe(200);
    });
    expect(status).toBe(200);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Sam added a photo to “Walks”', memberIds: [sam.member.id], adultOnly: true }));
  });

  it('writes down a photo moved out of the family’s sight', async () => {
    // Sam made the album, so Sam may move what is in it into a private one.
    const family = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Beach' })).json() as Album;
    const other = (await t.api<Album>('POST', '/api/albums', { title: 'Garden' })).body;
    const [a, b] = (await upload(t, family.id, t.cookie, 2)).body as Photo[];
    const mine = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Mine', private: true })).json() as Album;
    const record = vi.spyOn(t.app.services.activity!, 'record');
    expect((await t.api('PATCH', `/api/photos/${a.id}`, { albumId: other.id })).status).toBe(200);
    expect(record).not.toHaveBeenCalled();
    expect((await as(t, sam.cookie, 'PATCH', `/api/photos/${b.id}`, { albumId: mine.id })).statusCode).toBe(200);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Sam moved a photo from “Beach” into a private album', url: `/photos/${family.id}` }));
    const feed = (await t.api('GET', '/api/activity')).body;
    expect(JSON.stringify(feed)).toContain('into a private album');
    expect(JSON.stringify(feed)).not.toContain(mine.id);
  });

  const lines = async (cookie: string) => ((await as(t, cookie, 'GET', '/api/activity?module=photos')).json() as { entries: { summary: string; url: string | null }[] }).entries;

  it('says an album with other people’s photos is now private, to those who could see it', async () => {
    const family = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Beach' })).json() as Album;
    await upload(t, family.id, t.cookie);
    expect((await as(t, sam.cookie, 'PATCH', `/api/albums/${family.id}`, { private: true, title: 'Later name' })).statusCode).toBe(200);
    await upload(t, family.id, sam.cookie);
    const line = { summary: 'Sam made the album “Beach” private', url: null };
    for (const cookie of [t.cookie, child.cookie, sam.cookie]) {
      expect((await lines(cookie)).filter((e) => e.summary.includes('private'))).toEqual([expect.objectContaining(line)]);
    }
    expect(JSON.stringify(await lines(child.cookie))).not.toContain('Later name');
    // Shared and made private again: the earlier line stays.
    await as(t, sam.cookie, 'PATCH', `/api/albums/${family.id}`, { private: false });
    await as(t, sam.cookie, 'PATCH', `/api/albums/${family.id}`, { private: true });
    expect((await lines(child.cookie)).map((e) => e.summary)).toEqual(['Sam made the album “Later name” private', 'Sam made the album “Beach” private']);
  });

  it('keeps the line about making one’s own photos private to its owner', async () => {
    const own = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Walks' })).json() as Album;
    await upload(t, own.id, sam.cookie);
    await as(t, sam.cookie, 'PATCH', `/api/albums/${own.id}`, { private: true });
    expect(await lines(child.cookie)).toEqual([]);
    expect((await lines(sam.cookie)).map((e) => e.summary)).toContain('Sam made the album “Walks” private');
  });

  it('writes down someone else’s photo moved between family albums', async () => {
    const beach = (await t.api<Album>('POST', '/api/albums', { title: 'Beach' })).body;
    const garden = (await t.api<Album>('POST', '/api/albums', { title: 'Garden' })).body;
    const [theirs] = (await upload(t, beach.id, t.cookie)).body as Photo[];
    const [mine] = (await upload(t, beach.id, sam.cookie)).body as Photo[];
    const moved = async () => (await lines(child.cookie)).filter((e) => e.summary.includes(' moved a photo ')).map((e) => e.summary);
    expect((await as(t, sam.cookie, 'PATCH', `/api/photos/${mine!.id}`, { albumId: garden.id })).statusCode).toBe(200);
    expect(await moved()).toEqual([]);
    expect((await as(t, sam.cookie, 'PATCH', `/api/photos/${theirs!.id}`, { albumId: garden.id })).statusCode).toBe(200);
    expect(await moved()).toEqual(['Sam moved a photo from “Beach” to “Garden”']);
  });

  it('counts every photo’s files, by person, and refuses uploads past the limit', async () => {
    const album = (await t.api<Album>('POST', '/api/albums', { title: 'A' })).body;
    const [p] = (await upload(t, album.id, sam.cookie)).body as Photo[];
    const onDisk = fs.readdirSync(albumDir(t, album.id)).reduce((n, f) => n + fs.statSync(path.join(albumDir(t, album.id), f)).size, 0);
    const usage = (await t.api<StorageUsage>('GET', '/api/storage')).body;
    expect(usage.usedBytes).toBe(onDisk);
    expect(usage.byArea).toEqual([{ key: 'photos', label: 'Photos', bytes: onDisk, files: 1 }]);
    expect(usage.byMember).toEqual([{ key: sam.member.id, label: null, bytes: onDisk, files: 1 }]);
    expect(p.id).toBeTruthy();

    t.app.db.prepare("INSERT INTO attachments_settings (key, value, updated_at) VALUES ('quota_bytes', ?, ?)").run(String(onDisk + 50), new Date().toISOString());
    const refused = await upload(t, album.id, sam.cookie);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('storage_full');
    expect(fs.readdirSync(albumDir(t, album.id))).toHaveLength(3);
    expect((await t.api<AlbumWithPhotos>('GET', `/api/albums/${album.id}`)).body.photos).toHaveLength(1);
  });

  it('an album made private takes the lines already written about it and its photos with it', async () => {
    const album = (await t.api<Album>('POST', '/api/albums', { title: 'Surprise party' })).body;
    const photos = (await upload(t, album.id, t.cookie, 2)).body as Photo[];
    await t.api('DELETE', `/api/photos/${photos[0]!.id}`);
    const log = async (cookie: string) => ((await as(t, cookie, 'GET', '/api/activity?module=photos')).json() as { entries: { summary: string }[] }).entries.map((e) => e.summary);
    expect((await log(child.cookie)).filter((s) => s.includes('Surprise party'))).toHaveLength(3);
    const trashed = (await t.api<{ id: string }[]>('GET', '/api/trash')).body[0]!;
    await t.api('POST', `/api/trash/${trashed.id}/restore`);
    expect(await log(child.cookie)).toHaveLength(4);

    expect((await t.api('PATCH', `/api/albums/${album.id}`, { private: true })).status).toBe(200);
    expect(await log(child.cookie)).toEqual([]);
    expect(await log(sam.cookie)).toEqual([]);
    expect(await log(t.cookie)).toHaveLength(5);
  });

  it('logs albums and uploads for the people who can see them', async () => {
    const record = vi.spyOn(t.app.services.activity!, 'record');
    const family = (await t.api<Album>('POST', '/api/albums', { title: 'Family' })).body;
    await upload(t, family.id, t.cookie, 2);
    const priv = (await as(t, sam.cookie, 'POST', '/api/albums', { title: 'Mine', private: true })).json() as Album;
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ module: 'photos', action: 'created', recordId: family.id, summary: 'Alex made a new album, “Family”' }));
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ module: 'photos', action: 'created', summary: 'Alex added 2 photos to “Family”' }));
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ recordId: priv.id, memberIds: [sam.member.id], adultOnly: true }));
  });
});
