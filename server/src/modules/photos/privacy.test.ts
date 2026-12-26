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
import type { Album, AlbumWithPhotos, DeletedItem, Photo, SearchResults, StorageUsage } from '@homewick/shared';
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
    const family = (await t.api<Album>('POST', '/api/albums', { title: 'Family' })).body;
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
    expect(now.body).toMatchObject({ private: true, keepLocation: false });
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

describe('photos: Recently deleted', () => {
  const item = async (cookie: string, recordId: string) => ((await as(t, cookie, 'GET', '/api/trash')).json() as DeletedItem[]).find((i) => i.recordId === recordId);

  it('a deleted photo comes back with its files; purging removes them', async () => {
    const album = (await t.api<Album>('POST', '/api/albums', { title: 'Beach' })).body;
    const [a, b] = (await upload(t, album.id, t.cookie, 2)).body as Photo[];
    expect((await t.api('DELETE', `/api/photos/${a.id}`)).status).toBe(200);
    expect((await as(t, t.cookie, 'GET', a.thumbUrl)).statusCode).toBe(404);
    const deleted = await item(t.cookie, a.id);
    expect(deleted).toMatchObject({ module: 'photos', recordType: 'photos.photo' });
    // Children may put back family photos (they may delete them too); never another's private ones.
    expect(await item(child.cookie, a.id)).toBeTruthy();
    expect((await t.api('POST', `/api/trash/${deleted!.id}/restore`)).status).toBe(200);
    expect((await as(t, t.cookie, 'GET', a.originalUrl)).statusCode).toBe(200);
    expect((await t.api<AlbumWithPhotos>('GET', `/api/albums/${album.id}`)).body.photos.map((p) => p.id).sort()).toEqual([a.id, b.id].sort());

    await t.api('DELETE', `/api/photos/${a.id}`);
    const again = await item(t.cookie, a.id);
    expect((await t.api('DELETE', `/api/trash/${again!.id}`)).status).toBe(200);
    expect(fs.readdirSync(albumDir(t, album.id)).filter((f) => f.startsWith(a.id))).toEqual([]);
    expect(fs.readdirSync(albumDir(t, album.id)).filter((f) => f.startsWith(b.id))).toHaveLength(3);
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
    const [p] = (await upload(t, album.id, sam.cookie)).body as Photo[];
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
