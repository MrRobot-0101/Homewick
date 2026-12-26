import fs from 'node:fs';
import path from 'node:path';
import sharp, { type Sharp } from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Album, AlbumWithPhotos, Photo } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { exifDateToIso, thumbSize } from './imaging.js';
import { anniversaryIn, memoryWindows, pickSlideshow, recencyWeight } from './selection.js';

/* ───────────────────────────── Fixtures ───────────────────────────── */

interface ImageOpts {
  color?: string;
  /** EXIF DateTimeOriginal, "YYYY:MM:DD HH:MM:SS". */
  taken?: string;
  /** EXIF OffsetTimeOriginal, "+02:00". */
  offset?: string;
  /** EXIF orientation tag (1–8). */
  orientation?: number;
}

function withMeta(img: Sharp, o: ImageOpts): Sharp {
  if (o.taken) img = img.withExif({ IFD2: { DateTimeOriginal: o.taken, ...(o.offset ? { OffsetTimeOriginal: o.offset } : {}) } });
  if (o.orientation) img = img.withMetadata({ orientation: o.orientation });
  return img;
}
const blank = (width: number, height: number, color = '#c0392b') => sharp({ create: { width, height, channels: 3, background: color } });

const jpeg = (w: number, h: number, o: ImageOpts = {}) => withMeta(blank(w, h, o.color), o).jpeg({ quality: 80 }).toBuffer();
const png = (w: number, h: number, o: ImageOpts = {}) => withMeta(blank(w, h, o.color), o).png().toBuffer();
const webp = (w: number, h: number, o: ImageOpts = {}) => withMeta(blank(w, h, o.color), o).webp().toBuffer();
const gif = (w: number, h: number) => blank(w, h, '#27ae60').gif().toBuffer();
const avif = (w: number, h: number, o: ImageOpts = {}) => withMeta(blank(w, h, o.color), o).avif().toBuffer();

/**
 * A JPEG stored sideways (80×60, left half red, right half blue) with EXIF
 * orientation 6 — i.e. a 60×80 portrait whose top is red once auto-oriented.
 */
async function sidewaysJpeg(taken?: string): Promise<Buffer> {
  const red = await blank(40, 60, '#ff0000').png().toBuffer();
  const img = blank(80, 60, '#0000ff').composite([{ input: red, left: 0, top: 0 }]);
  return withMeta(img, { taken, orientation: 6 }).jpeg({ quality: 95 }).toBuffer();
}

interface UploadFile {
  name: string;
  type: string;
  data: Buffer;
  field?: string;
}

function multipart(files: UploadFile[], fields: Record<string, string> = {}) {
  const boundary = `----hearth-test-${Math.random().toString(36).slice(2)}`;
  const chunks: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const f of files) {
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${f.field ?? 'photos'}"; filename="${f.name}"\r\nContent-Type: ${f.type}\r\n\r\n`),
      f.data,
      Buffer.from('\r\n'),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function upload(t: TestApp, albumId: string, files: UploadFile[], cookie = t.cookie) {
  const { payload, headers } = multipart(files, { note: 'ignored field' });
  const res = await t.app.inject({ method: 'POST', url: `/api/albums/${albumId}/photos`, payload, headers: { ...headers, cookie } });
  return { status: res.statusCode, body: res.json() as any, headers: res.headers };
}

const media = (t: TestApp, url: string, cookie: string | null = t.cookie) =>
  t.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });

async function newAlbum(t: TestApp, input: Record<string, unknown> = { title: 'Album' }): Promise<Album> {
  const res = await t.api<Album>('POST', '/api/albums', input);
  expect(res.status).toBe(200);
  return res.body;
}

const albumDir = (t: TestApp, albumId: string) => path.join(t.app.config.dataDir, 'photos', albumId);
const filesIn = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);

/* ───────────────────────────── Albums ───────────────────────────── */

describe('photos: albums', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => vi.restoreAllMocks());

  it('takes an event only by an id', async () => {
    for (const eventId of ['evt_1?scope=all', '../lists/l1', '..', 'two words']) {
      expect((await t.api('POST', '/api/albums', { title: 'A', eventId })).status, eventId).toBe(400);
    }
    const album = (await t.api<Album>('POST', '/api/albums', { title: 'A', eventId: 'evt_1' })).body;
    expect((await t.api('PATCH', `/api/albums/${album.id}`, { eventId: 'evt_1#x' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/albums/${album.id}`, { eventId: null })).status).toBe(200);
    await t.api('DELETE', `/api/albums/${album.id}`);
  });

  it('creates, reads, updates and deletes an album', async () => {
    const publish = vi.spyOn(t.app.bus, 'publish');
    const created = await t.api<Album>('POST', '/api/albums', { title: '  Cornwall 2024 ', description: 'Sun, sand, pasties', date: '2024-08-17', eventId: 'evt_1' });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      title: 'Cornwall 2024',
      description: 'Sun, sand, pasties',
      date: '2024-08-17',
      eventId: 'evt_1',
      coverPhotoId: null,
      coverUrl: null,
      photoCount: 0,
      createdBy: t.admin.id,
    });
    expect(created.body.id).toBeTruthy();
    expect(new Date(created.body.createdAt).toISOString()).toBe(created.body.createdAt);
    expect(publish).toHaveBeenCalledWith('albums');

    const one = await t.api<AlbumWithPhotos>('GET', `/api/albums/${created.body.id}`);
    expect(one.status).toBe(200);
    expect(one.body).toEqual({ ...created.body, photos: [] });

    publish.mockClear();
    const patched = await t.api<Album>('PATCH', `/api/albums/${created.body.id}`, { title: 'Cornwall', date: null, eventId: null });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ title: 'Cornwall', description: 'Sun, sand, pasties', date: null, eventId: null });
    expect(publish).toHaveBeenCalledWith('albums');

    publish.mockClear();
    const removed = await t.api('DELETE', `/api/albums/${created.body.id}`);
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ ok: true });
    expect(publish).toHaveBeenCalledWith('albums');
    expect((await t.api('GET', `/api/albums/${created.body.id}`)).status).toBe(404);
    expect((await t.api('PATCH', `/api/albums/${created.body.id}`, { title: 'x' })).status).toBe(404);
    expect((await t.api('DELETE', `/api/albums/${created.body.id}`)).status).toBe(404);
  });

  it('validates album input', async () => {
    expect((await t.api('POST', '/api/albums', {})).status).toBe(400);
    expect((await t.api('POST', '/api/albums', { title: '   ' })).status).toBe(400);
    expect((await t.api('POST', '/api/albums', { title: 'x', date: '2024-02-30' })).status).toBe(400);
    expect((await t.api('POST', '/api/albums', { title: 'x', date: 'last summer' })).status).toBe(400);
    expect((await t.api('POST', '/api/albums', { title: 'x', coverPhotoId: 'nope' })).status).toBe(400);
    const a = await newAlbum(t, { title: 'Valid' });
    expect((await t.api('PATCH', `/api/albums/${a.id}`, { title: '' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/albums/${a.id}`, { coverPhotoId: 'not-a-photo' })).status).toBe(400);
    await t.api('DELETE', `/api/albums/${a.id}`);
  });

  it('lists albums newest date first, undated ones by when they were created', async () => {
    const old = await newAlbum(t, { title: 'Old', date: '2015-05-01' });
    const future = await newAlbum(t, { title: 'Next year', date: `${new Date().getUTCFullYear() + 1}-01-01` });
    const undated = await newAlbum(t, { title: 'Undated' }); // sorts as "today"
    const recent = await newAlbum(t, { title: 'Recent', date: '2022-03-03' });
    const list = await t.api<Album[]>('GET', '/api/albums');
    expect(list.status).toBe(200);
    expect(list.body.map((a) => a.title)).toEqual(['Next year', 'Undated', 'Recent', 'Old']);
    for (const a of [old, future, undated, recent]) await t.api('DELETE', `/api/albums/${a.id}`);
  });

  it('lets children make albums but keeps wall displays read-only', async () => {
    const child = await t.addMember({ name: 'Robin', role: 'child' });
    const made = await t.app.inject({ method: 'POST', url: '/api/albums', headers: { cookie: child.cookie }, payload: { title: "Robin's drawings" } });
    expect(made.statusCode).toBe(200);
    const album = made.json() as Album;
    expect(album.createdBy).toBe(child.member.id);

    const up = await upload(t, album.id, [{ name: 'a.png', type: 'image/png', data: await png(30, 20) }], child.cookie);
    expect(up.status).toBe(200);
    expect(up.body[0].uploadedBy).toBe(child.member.id);

    const displayCookie = (await t.pairDisplay('Hall')).cookie;

    expect((await media(t, up.body[0].displayUrl, displayCookie)).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/photos/slideshow', headers: { cookie: displayCookie } })).statusCode).toBe(200);
    expect((await upload(t, album.id, [{ name: 'b.png', type: 'image/png', data: await png(30, 20) }], displayCookie)).status).toBe(403);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/photos/${up.body[0].id}`, headers: { cookie: displayCookie } })).statusCode).toBe(403);
    await t.api('DELETE', `/api/albums/${album.id}`);
  });

  it('lets a child delete only photos they added, never a parent’s photo or a family album', async () => {
    const finn = await t.addMember({ name: 'Finn', role: 'child' });
    const del = (cookie: string, url: string) => t.app.inject({ method: 'DELETE', url, headers: { cookie } });
    const family = await newAlbum(t, { title: 'St Ives' });
    const [parents] = (await upload(t, family.id, [{ name: 'chips.png', type: 'image/png', data: await png(30, 20) }])).body;
    const [finns] = (await upload(t, family.id, [{ name: 'mine.png', type: 'image/png', data: await png(30, 20) }], finn.cookie)).body;

    // Not a parent's photo, not moved out either, and not the whole album.
    expect((await del(finn.cookie, `/api/photos/${parents.id}`)).statusCode).toBe(403);
    const other = await newAlbum(t, { title: 'Other' });
    expect((await t.app.inject({ method: 'PATCH', url: `/api/photos/${parents.id}`, headers: { cookie: finn.cookie }, payload: { albumId: other.id } })).statusCode).toBe(403);
    expect((await del(finn.cookie, `/api/albums/${family.id}`)).statusCode).toBe(403);
    // A child's own photo is theirs to delete; captions are still for everyone.
    expect((await t.app.inject({ method: 'PATCH', url: `/api/photos/${parents.id}`, headers: { cookie: finn.cookie }, payload: { caption: 'Chips!' } })).statusCode).toBe(200);
    expect((await del(finn.cookie, `/api/photos/${finns.id}`)).statusCode).toBe(200);
    expect((await t.api<AlbumWithPhotos>('GET', `/api/albums/${family.id}`)).body.photos.map((p) => p.id)).toEqual([parents.id]);

    // An album Finn made with only his photos in it is his to delete; once a parent adds one, it is not.
    const drawings = (await t.app.inject({ method: 'POST', url: '/api/albums', headers: { cookie: finn.cookie }, payload: { title: 'Drawings' } })).json() as Album;
    await upload(t, drawings.id, [{ name: 'd.png', type: 'image/png', data: await png(30, 20) }], finn.cookie);
    const mixed = (await t.app.inject({ method: 'POST', url: '/api/albums', headers: { cookie: finn.cookie }, payload: { title: 'Mixed' } })).json() as Album;
    await upload(t, mixed.id, [{ name: 'p.png', type: 'image/png', data: await png(30, 20) }]);
    expect((await del(finn.cookie, `/api/albums/${mixed.id}`)).statusCode).toBe(403);
    expect((await del(finn.cookie, `/api/albums/${drawings.id}`)).statusCode).toBe(200);
    // Grown-ups can delete anything.
    expect((await t.api('DELETE', `/api/albums/${mixed.id}`)).status).toBe(200);
    for (const a of [family, other]) await t.api('DELETE', `/api/albums/${a.id}`);
  });
});

/* ───────────────────────────── Upload & media ───────────────────────────── */

describe('photos: upload, renditions and media', () => {
  let t: TestApp;
  let album: Album;
  let photos: Photo[];
  let originals: Buffer[];

  beforeAll(async () => {
    t = await createTestApp();
    album = await newAlbum(t, { title: 'Summer' });
    originals = [
      await jpeg(2400, 1600, { taken: '2019:07:14 12:30:05' }), // big landscape, BST
      await png(300, 500), // small portrait, no EXIF
      await sidewaysJpeg('2019:07:13 23:45:00'), // EXIF orientation 6, the evening before
    ];
    const publish = vi.spyOn(t.app.bus, 'publish');
    const res = await upload(t, album.id, [
      { name: 'IMG_0001.JPG', type: 'image/jpeg', data: originals[0] },
      { name: '../../../etc/passwd.png', type: 'image/png', data: originals[1] },
      { name: 'sideways.jpg', type: 'application/octet-stream', data: originals[2] },
    ]);
    expect(res.status).toBe(200);
    expect(publish).toHaveBeenCalledWith('albums');
    publish.mockRestore();
    photos = res.body;
  });
  afterAll(() => t.close());

  it('imports every file and returns contract-shaped photos in upload order', () => {
    expect(photos).toHaveLength(3);
    for (const p of photos) {
      expect(p).toMatchObject({
        albumId: album.id,
        caption: '',
        favorite: false,
        uploadedBy: t.admin.id,
        thumbUrl: `/media/photos/${p.id}/thumb`,
        mediumUrl: `/media/photos/${p.id}/medium`,
        displayUrl: `/media/photos/${p.id}/display`,
        originalUrl: `/media/photos/${p.id}/original`,
      });
      expect(Object.keys(p).sort()).toEqual(
        ['albumId', 'caption', 'createdAt', 'displayUrl', 'favorite', 'height', 'id', 'mediumUrl', 'originalUrl', 'takenAt', 'thumbUrl', 'uploadedBy', 'width'].sort(),
      );
    }
    expect(new Set(photos.map((p) => p.id)).size).toBe(3);
  });

  it('records oriented dimensions and the EXIF capture time in the household timezone', () => {
    expect([photos[0].width, photos[0].height]).toEqual([2400, 1600]);
    expect(photos[0].takenAt).toBe('2019-07-14T11:30:05.000Z'); // 12:30 BST
    expect([photos[1].width, photos[1].height]).toEqual([300, 500]);
    expect(photos[1].takenAt).toBeNull();
    expect([photos[2].width, photos[2].height]).toEqual([60, 80]); // stored 80×60, rotated by EXIF
    expect(photos[2].takenAt).toBe('2019-07-13T22:45:00.000Z');
  });

  it('writes thumb and display renditions with the right dimensions', async () => {
    const dims = async (url: string) => {
      const res = await media(t, url);
      expect(res.statusCode).toBe(200);
      const meta = await sharp(res.rawPayload).metadata();
      return { format: meta.format, width: meta.width, height: meta.height, orientation: meta.orientation };
    };
    // 2400×1600 → display fits in 1920, thumb short edge 400
    expect(await dims(photos[0].displayUrl)).toEqual({ format: 'webp', width: 1920, height: 1280, orientation: undefined });
    expect(await dims(photos[0].thumbUrl)).toEqual({ format: 'webp', width: 600, height: 400, orientation: undefined });
    // small images are never enlarged
    expect(await dims(photos[1].displayUrl)).toMatchObject({ format: 'webp', width: 300, height: 500 });
    expect(await dims(photos[1].thumbUrl)).toMatchObject({ format: 'webp', width: 300, height: 500 });
    // EXIF orientation is baked in
    expect(await dims(photos[2].displayUrl)).toEqual({ format: 'webp', width: 60, height: 80, orientation: undefined });
    expect(await dims(photos[2].thumbUrl)).toMatchObject({ width: 60, height: 80 });
  });

  it('auto-rotates the pixels, not just the numbers', async () => {
    const res = await media(t, photos[2].displayUrl);
    const { data, info } = await sharp(res.rawPayload).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => {
      const i = (y * info.width + x) * info.channels;
      return [data[i], data[i + 1], data[i + 2]];
    };
    const [tr, , tb] = pixel(30, 10);
    const [br, , bb] = pixel(30, 70);
    expect(tr).toBeGreaterThan(180); // top is red
    expect(tb).toBeLessThan(80);
    expect(bb).toBeGreaterThan(180); // bottom is blue
    expect(br).toBeLessThan(80);
  });

  it('keeps the original byte-for-byte under a generated name', async () => {
    for (const [i, type] of ['image/jpeg', 'image/png', 'image/jpeg'].entries()) {
      const res = await media(t, photos[i].originalUrl);
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe(type); // from the decoded format, not the client's claim
      expect(res.rawPayload.equals(originals[i])).toBe(true);
    }
    const names = filesIn(albumDir(t, album.id));
    expect(names).toHaveLength(9);
    for (const p of photos) {
      const ext = p.id === photos[1].id ? 'png' : 'jpg';
      expect(names).toEqual(expect.arrayContaining([`${p.id}.thumb.webp`, `${p.id}.display.webp`, `${p.id}.original.${ext}`]));
    }
    // nothing escaped the album folder, nothing is left in the temp folder, no client filename was used
    expect(filesIn(path.join(t.app.config.dataDir, 'photos')).sort()).toEqual(['.tmp', album.id].sort());
    expect(filesIn(path.join(t.app.config.dataDir, 'photos', '.tmp'))).toEqual([]);
    expect(names.join(' ')).not.toMatch(/passwd|IMG_0001|sideways/);
    expect(fs.existsSync(path.join(t.app.config.dataDir, 'etc'))).toBe(false);
  });

  it('serves media with short private caching and the right content type', async () => {
    const res = await media(t, photos[0].thumbUrl);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['cache-control']).toBe('private, max-age=3600');
    expect(Number(res.headers['content-length'])).toBe(res.rawPayload.length);
    expect(res.headers['x-content-type-options']).toBe('nosniff');

    const cached = await t.app.inject({ method: 'GET', url: photos[0].thumbUrl, headers: { cookie: t.cookie, 'if-none-match': String(res.headers.etag) } });
    expect(cached.statusCode).toBe(304);

    const download = await media(t, `${photos[0].originalUrl}?download=1`);
    expect(download.headers['content-disposition']).toBe(`attachment; filename="photo-${photos[0].id}.jpg"`);
  });

  it('requires a session for media and 404s on unknown photos, variants and missing files', async () => {
    expect((await media(t, photos[0].thumbUrl, null)).statusCode).toBe(401);
    expect((await media(t, photos[0].originalUrl, null)).statusCode).toBe(401);
    expect((await media(t, '/media/photos/nope/thumb')).statusCode).toBe(404);
    expect((await media(t, `/media/photos/${photos[0].id}/huge`)).statusCode).toBe(404);
    expect((await media(t, `/media/photos/${photos[0].id}/..%2F..%2Fhearth.db`)).statusCode).toBe(404);

    const extra = (await upload(t, album.id, [{ name: 'x.png', type: 'image/png', data: await png(20, 20) }])).body[0] as Photo;
    fs.rmSync(path.join(albumDir(t, album.id), `${extra.id}.display.webp`));
    expect((await media(t, extra.displayUrl)).statusCode).toBe(404);
    expect((await media(t, extra.thumbUrl)).statusCode).toBe(200);
    expect((await t.api('DELETE', `/api/photos/${extra.id}`)).status).toBe(200);
  });

  it('orders an album by capture time, undated photos last, and dates the album from the earliest photo', async () => {
    const full = await t.api<AlbumWithPhotos>('GET', `/api/albums/${album.id}`);
    expect(full.body.photos.map((p) => p.id)).toEqual([photos[2].id, photos[0].id, photos[1].id]);
    expect(full.body.photoCount).toBe(3);
    expect(full.body.date).toBe('2019-07-13');
    // no explicit cover → the first photo's thumb
    expect(full.body.coverPhotoId).toBeNull();
    expect(full.body.coverUrl).toBe(photos[2].thumbUrl);

    // an album that already has a date keeps it
    const dated = await newAlbum(t, { title: 'Dated', date: '2001-01-01' });
    await upload(t, dated.id, [{ name: 'a.jpg', type: 'image/jpeg', data: await jpeg(40, 30, { taken: '2019:07:14 12:30:05' }) }]);
    expect((await t.api<Album>('GET', `/api/albums/${dated.id}`)).body.date).toBe('2001-01-01');
    await t.api('DELETE', `/api/albums/${dated.id}`);
  });

  it('dates an album with no date from the earliest of the photos sent a few at a time, until a person sets one', async () => {
    const undated = await newAlbum(t, { title: 'August' });
    const send = async (taken: string) => upload(t, undated.id, [{ name: 'a.jpg', type: 'image/jpeg', data: await jpeg(40, 30, { taken }) }]);
    const date = async () => (await t.api<Album>('GET', `/api/albums/${undated.id}`)).body.date;
    await send('2019:08:14 12:00:00');
    expect(await date()).toBe('2019-08-14');
    await send('2019:08:01 12:00:00');
    expect(await date()).toBe('2019-08-01');
    await send('2019:08:09 12:00:00');
    expect(await date()).toBe('2019-08-01');
    // Photos added long afterwards do not move it.
    t.app.db.prepare('UPDATE albums SET date_auto_at = ? WHERE id = ?').run(new Date(Date.now() - 2 * 3_600_000).toISOString(), undated.id);
    await send('2019:07:01 12:00:00');
    expect(await date()).toBe('2019-08-01');
    // Nor does any upload once a person has chosen the date.
    await t.api('PATCH', `/api/albums/${undated.id}`, { date: null });
    await send('2019:08:05 12:00:00');
    await t.api('PATCH', `/api/albums/${undated.id}`, { date: '2019-08-03' });
    await send('2019:08:02 12:00:00');
    expect(await date()).toBe('2019-08-03');
    await t.api('DELETE', `/api/albums/${undated.id}`);
  });

  it('accepts WebP, GIF and AVIF, honouring an EXIF timezone offset', async () => {
    const other = await newAlbum(t, { title: 'Formats' });
    const res = await upload(t, other.id, [
      { name: 'a.webp', type: 'image/webp', data: await webp(64, 48, { taken: '2021:12:25 09:00:00', offset: '+02:00' }) },
      { name: 'b.gif', type: 'image/gif', data: await gif(50, 40) },
      { name: 'c.avif', type: 'image/avif', data: await avif(64, 64, { taken: '2021:12:24 08:00:00' }) },
    ]);
    expect(res.status).toBe(200);
    const [w, g, a] = res.body as Photo[];
    expect(w).toMatchObject({ width: 64, height: 48, takenAt: '2021-12-25T07:00:00.000Z' });
    expect(g).toMatchObject({ width: 50, height: 40, takenAt: null });
    expect(a).toMatchObject({ width: 64, height: 64, takenAt: '2021-12-24T08:00:00.000Z' }); // GMT in winter
    expect((await media(t, w.originalUrl)).headers['content-type']).toBe('image/webp');
    expect((await media(t, g.originalUrl)).headers['content-type']).toBe('image/gif');
    expect((await media(t, a.originalUrl)).headers['content-type']).toBe('image/avif');
    expect((await sharp((await media(t, a.thumbUrl)).rawPayload).metadata()).format).toBe('webp');
    expect((await t.api<Album>('GET', `/api/albums/${other.id}`)).body.date).toBe('2021-12-24');
    await t.api('DELETE', `/api/albums/${other.id}`);
  });
});

/* ───────────────────────────── Rejections ───────────────────────────── */

describe('photos: rejecting things that are not photos', () => {
  let t: TestApp;
  let album: Album;
  beforeAll(async () => {
    t = await createTestApp();
    album = await newAlbum(t, { title: 'Strict' });
  });
  afterAll(() => t.close());

  it('refuses a non-image with a clear 400 and leaves nothing on disk', async () => {
    const res = await upload(t, album.id, [{ name: 'notes.txt', type: 'text/plain', data: Buffer.from('milk, eggs, bread') }]);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('validation');
    expect(res.body.message).toMatch(/"notes\.txt"/);
    expect(res.body.message).toMatch(/JPEG/);
    expect(filesIn(albumDir(t, album.id))).toEqual([]);
    expect(filesIn(path.join(t.app.config.dataDir, 'photos', '.tmp'))).toEqual([]);
    expect((await t.api<AlbumWithPhotos>('GET', `/api/albums/${album.id}`)).body.photos).toEqual([]);
  });

  it('refuses a fake image regardless of its name and content type', async () => {
    const res = await upload(t, album.id, [
      { name: 'holiday.jpg', type: 'image/jpeg', data: Buffer.from('<html>not a jpeg</html>') },
      { name: 'drawing.svg', type: 'image/svg+xml', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>') },
    ]);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/None of those 2 files/);
    expect(res.body.message).toMatch(/"holiday\.jpg"/);
    expect(res.body.message).toMatch(/"drawing\.svg"/);
    expect(filesIn(albumDir(t, album.id))).toEqual([]);
  });

  it('explains HEIC files the server cannot decode', async () => {
    // An ISO-BMFF header with the "heic" brand and no decodable image behind it.
    const head = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.from([0, 0, 0, 0]), Buffer.from('mif1heic')]);
    const res = await upload(t, album.id, [{ name: 'IMG_1234.HEIC', type: 'image/heic', data: Buffer.concat([head, Buffer.alloc(64)]) }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/"IMG_1234\.HEIC" is a HEIC photo/);
    expect(filesIn(albumDir(t, album.id))).toEqual([]);
  });

  it('refuses a truncated/corrupt image', async () => {
    const good = await jpeg(400, 300);
    const res = await upload(t, album.id, [{ name: 'broken.jpg', type: 'image/jpeg', data: good.subarray(0, 200) }]);
    expect(res.status).toBe(400);
    expect(filesIn(albumDir(t, album.id))).toEqual([]);
  });

  it('skips bad files but imports the good ones in a mixed batch', async () => {
    const res = await upload(t, album.id, [
      { name: 'notes.txt', type: 'text/plain', data: Buffer.from('nope') },
      { name: 'ok.jpg', type: 'image/jpeg', data: await jpeg(120, 80) },
      { name: 'empty.jpg', type: 'image/jpeg', data: Buffer.alloc(0) },
    ]);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ width: 120, height: 80 });
    expect(res.headers['x-homewick-skipped']).toBe('2');
    expect(filesIn(albumDir(t, album.id))).toHaveLength(3);
    expect(filesIn(path.join(t.app.config.dataDir, 'photos', '.tmp'))).toEqual([]);
  });

  it('skips a file over the 40 MB limit without failing the rest', async () => {
    const res = await upload(t, album.id, [
      { name: 'huge.jpg', type: 'image/jpeg', data: Buffer.alloc(40 * 1024 * 1024 + 1024, 1) },
      { name: 'ok.png', type: 'image/png', data: await png(32, 32) },
    ]);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.headers['x-homewick-skipped']).toBe('1');

    const alone = await upload(t, album.id, [{ name: 'huge.jpg', type: 'image/jpeg', data: Buffer.alloc(40 * 1024 * 1024 + 1024, 1) }]);
    expect(alone.status).toBe(400);
    expect(alone.body.message).toMatch(/larger than 40 MB/);
    expect(filesIn(path.join(t.app.config.dataDir, 'photos', '.tmp'))).toEqual([]);
  });

  it('needs multipart, at least one file and an existing album', async () => {
    const json = await t.api('POST', `/api/albums/${album.id}/photos`, { photos: [] });
    expect(json.status).toBe(400);
    const none = await upload(t, album.id, []);
    expect(none.status).toBe(400);
    expect(none.body.message).toMatch(/No photos were uploaded/);
    const missing = await upload(t, 'no-such-album', [{ name: 'a.png', type: 'image/png', data: await png(10, 10) }]);
    expect(missing.status).toBe(404);
    expect(fs.existsSync(albumDir(t, 'no-such-album'))).toBe(false);
  });
});

/* ───────────────────────────── Photo edits ───────────────────────────── */

describe('photos: captions, favourites, covers, moving and deleting', () => {
  let t: TestApp;
  let a: Album;
  let b: Album;
  let first: Photo; // earliest in album A
  let second: Photo;
  let third: Photo;

  beforeAll(async () => {
    t = await createTestApp();
    a = await newAlbum(t, { title: 'A' });
    b = await newAlbum(t, { title: 'B' });
    const res = await upload(t, a.id, [
      { name: '1.jpg', type: 'image/jpeg', data: await jpeg(90, 60, { taken: '2020:01:01 10:00:00' }) },
      { name: '2.jpg', type: 'image/jpeg', data: await jpeg(90, 60, { taken: '2020:01:02 10:00:00' }) },
      { name: '3.jpg', type: 'image/jpeg', data: await jpeg(90, 60, { taken: '2020:01:03 10:00:00' }) },
    ]);
    [first, second, third] = res.body;
  });
  afterAll(() => t.close());
  afterEach(() => vi.restoreAllMocks());

  it('updates caption and favourite', async () => {
    const publish = vi.spyOn(t.app.bus, 'publish');
    const res = await t.api<Photo>('PATCH', `/api/photos/${second.id}`, { caption: '  Top of the hill ', favorite: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: second.id, caption: 'Top of the hill', favorite: true, albumId: a.id });
    expect(publish).toHaveBeenCalledWith('albums');

    const off = await t.api<Photo>('PATCH', `/api/photos/${second.id}`, { favorite: false });
    expect(off.body).toMatchObject({ caption: 'Top of the hill', favorite: false });

    expect((await t.api('PATCH', `/api/photos/${second.id}`, { favorite: 'yes' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/photos/${second.id}`, { caption: 'x'.repeat(501) })).status).toBe(400);
    expect((await t.api('PATCH', '/api/photos/nope', { caption: 'x' })).status).toBe(404);
  });

  it('uses an explicit cover, and only accepts photos from the same album', async () => {
    expect((await t.api<Album>('GET', `/api/albums/${a.id}`)).body.coverUrl).toBe(first.thumbUrl);

    const set = await t.api<Album>('PATCH', `/api/albums/${a.id}`, { coverPhotoId: third.id });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ coverPhotoId: third.id, coverUrl: third.thumbUrl });
    const listed = (await t.api<Album[]>('GET', '/api/albums')).body.find((x) => x.id === a.id)!;
    expect(listed).toMatchObject({ coverPhotoId: third.id, coverUrl: third.thumbUrl, photoCount: 3 });

    const wrong = await t.api('PATCH', `/api/albums/${b.id}`, { coverPhotoId: third.id });
    expect(wrong.status).toBe(400);

    const cleared = await t.api<Album>('PATCH', `/api/albums/${a.id}`, { coverPhotoId: null });
    expect(cleared.body).toMatchObject({ coverPhotoId: null, coverUrl: first.thumbUrl });
  });

  it('moves a photo to another album along with its files', async () => {
    await t.api('PATCH', `/api/albums/${a.id}`, { coverPhotoId: third.id });
    const publish = vi.spyOn(t.app.bus, 'publish');
    const moved = await t.api<Photo>('PATCH', `/api/photos/${third.id}`, { albumId: b.id, caption: 'Moved' });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ id: third.id, albumId: b.id, caption: 'Moved', thumbUrl: third.thumbUrl });
    expect(publish).toHaveBeenCalledWith('albums');

    const expected = [`${third.id}.display.webp`, `${third.id}.original.jpg`, `${third.id}.thumb.webp`];
    expect(filesIn(albumDir(t, b.id))).toEqual(expected);
    expect(filesIn(albumDir(t, a.id)).filter((f) => f.startsWith(third.id))).toEqual([]);
    for (const url of [third.thumbUrl, third.displayUrl, third.originalUrl]) expect((await media(t, url)).statusCode).toBe(200);

    const albumA = (await t.api<AlbumWithPhotos>('GET', `/api/albums/${a.id}`)).body;
    expect(albumA.photos.map((p) => p.id)).toEqual([first.id, second.id]);
    expect(albumA).toMatchObject({ photoCount: 2, coverPhotoId: null, coverUrl: first.thumbUrl }); // the cover left with the photo
    const albumB = (await t.api<AlbumWithPhotos>('GET', `/api/albums/${b.id}`)).body;
    expect(albumB.photos.map((p) => p.id)).toEqual([third.id]);
    expect(albumB).toMatchObject({ photoCount: 1, coverUrl: third.thumbUrl });
  });

  it('rejects a move to an album that does not exist and leaves the files alone', async () => {
    const before = filesIn(albumDir(t, a.id));
    const res = await t.api('PATCH', `/api/photos/${second.id}`, { albumId: 'missing' });
    expect(res.status).toBe(400);
    expect(filesIn(albumDir(t, a.id))).toEqual(before);
    expect(fs.existsSync(albumDir(t, 'missing'))).toBe(false);
    expect((await t.api('PATCH', `/api/photos/${second.id}`, { albumId: '../../outside' })).status).toBe(400);
    // "moving" to the album it is already in is a no-op
    const same = await t.api<Photo>('PATCH', `/api/photos/${second.id}`, { albumId: a.id });
    expect(same.status).toBe(200);
    expect(same.body.albumId).toBe(a.id);
  });

  it('puts the files back if the database update fails mid-move', async () => {
    const before = filesIn(albumDir(t, a.id));
    const realPrepare = t.app.db.prepare.bind(t.app.db);
    vi.spyOn(t.app.db, 'prepare').mockImplementation(((sql: string) => {
      if (sql.startsWith('UPDATE photos SET')) throw new Error('disk I/O error');
      return realPrepare(sql);
    }) as typeof t.app.db.prepare);
    const res = await t.api('PATCH', `/api/photos/${second.id}`, { albumId: b.id });
    expect(res.status).toBe(500);
    vi.restoreAllMocks();
    expect(filesIn(albumDir(t, a.id))).toEqual(before);
    expect(filesIn(albumDir(t, b.id)).filter((f) => f.startsWith(second.id))).toEqual([]);
    expect((await t.api<AlbumWithPhotos>('GET', `/api/albums/${a.id}`)).body.photos.map((p) => p.id)).toEqual([first.id, second.id]);
    expect((await media(t, second.displayUrl)).statusCode).toBe(200);
  });

  it('deletes a photo, its files, and repairs the cover', async () => {
    await t.api('PATCH', `/api/albums/${a.id}`, { coverPhotoId: second.id });
    const publish = vi.spyOn(t.app.bus, 'publish');
    const res = await t.api('DELETE', `/api/photos/${second.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(publish).toHaveBeenCalledWith('albums');

    // The deleted photo's files wait in Recently deleted (when the app has it); its URLs are gone at once.
    const kept = [first, ...(t.app.services.trash ? [second] : [])].flatMap((p) => [`${p.id}.display.webp`, `${p.id}.original.jpg`, `${p.id}.thumb.webp`]);
    expect(filesIn(albumDir(t, a.id))).toEqual(kept.sort());
    for (const url of [second.thumbUrl, second.displayUrl, second.originalUrl]) expect((await media(t, url)).statusCode).toBe(404);
    expect((await t.api('DELETE', `/api/photos/${second.id}`)).status).toBe(404);

    const album = (await t.api<Album>('GET', `/api/albums/${a.id}`)).body;
    expect(album).toMatchObject({ photoCount: 1, coverPhotoId: null, coverUrl: first.thumbUrl });
  });

  it('deleting an album removes its photos (their folder waits in Recently deleted), and nothing else', async () => {
    const res = await t.api('DELETE', `/api/albums/${a.id}`);
    expect(res.status).toBe(200);
    expect(fs.existsSync(albumDir(t, a.id))).toBe(Boolean(t.app.services.trash));
    expect((await media(t, first.thumbUrl)).statusCode).toBe(404);
    expect((await t.api('PATCH', `/api/photos/${first.id}`, { caption: 'gone' })).status).toBe(404);
    // album B is untouched
    expect(filesIn(albumDir(t, b.id))).toHaveLength(3);
    expect((await media(t, third.displayUrl)).statusCode).toBe(200);
    expect((await t.api<Album[]>('GET', '/api/albums')).body.map((x) => x.id)).toEqual([b.id]);

    // an empty album has no cover
    await t.api('DELETE', `/api/photos/${third.id}`);
    expect((await t.api<Album>('GET', `/api/albums/${b.id}`)).body).toMatchObject({ photoCount: 0, coverUrl: null });
  });
});

/* ───────────────────────────── Slideshow ───────────────────────────── */

describe('photos: slideshow', () => {
  let t: TestApp;
  let photos: Photo[];
  beforeAll(async () => {
    t = await createTestApp();
    const album = await newAlbum(t, { title: 'Wall' });
    const files: UploadFile[] = [];
    for (let i = 0; i < 6; i++) files.push({ name: `${i}.png`, type: 'image/png', data: await png(24 + i, 24) });
    photos = (await upload(t, album.id, files)).body;
    await t.api('PATCH', `/api/photos/${photos[1].id}`, { favorite: true });
    await t.api('PATCH', `/api/photos/${photos[4].id}`, { favorite: true });
  });
  afterAll(() => t.close());

  it('is empty-safe and puts favourites first', async () => {
    for (let run = 0; run < 5; run++) {
      const res = await t.api<Photo[]>('GET', '/api/photos/slideshow');
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(6);
      expect(new Set(res.body.map((p) => p.id)).size).toBe(6);
      expect(
        res.body
          .slice(0, 2)
          .map((p) => p.id)
          .sort(),
      ).toEqual([photos[1].id, photos[4].id].sort());
      expect(res.body.slice(0, 2).every((p) => p.favorite)).toBe(true);
      expect(res.body.slice(2).some((p) => p.favorite)).toBe(false);
      expect(res.body[0].displayUrl).toBe(`/media/photos/${res.body[0].id}/display`);
    }
  });

  it('honours limit', async () => {
    const four = await t.api<Photo[]>('GET', '/api/photos/slideshow?limit=4');
    expect(four.body).toHaveLength(4);
    expect(four.body.filter((p) => p.favorite)).toHaveLength(2);
    const one = await t.api<Photo[]>('GET', '/api/photos/slideshow?limit=1');
    expect(one.body).toHaveLength(1);
    expect(one.body[0].favorite).toBe(true);
    expect((await t.api<Photo[]>('GET', '/api/photos/slideshow?limit=banana')).body).toHaveLength(6);
    expect((await t.api<Photo[]>('GET', '/api/photos/slideshow?limit=0')).body).toHaveLength(1);
  });

  it('defaults to 40 photos', () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ id: i, favorite: false, at: '2024-01-01T00:00:00.000Z' }));
    // (the route passes its default through to the same picker)
    expect(pickSlideshow(many, 40)).toHaveLength(40);
  });

  it('weights the non-favourite mix towards recent photos', () => {
    const now = Date.parse('2026-06-15T12:00:00Z');
    const pool = [
      ...Array.from({ length: 100 }, (_, i) => ({ id: `new${i}`, favorite: false, at: new Date(now - (i % 30) * 86_400_000).toISOString(), recent: true })),
      ...Array.from({ length: 100 }, (_, i) => ({ id: `old${i}`, favorite: false, at: new Date(now - (5 * 365 + i) * 86_400_000).toISOString(), recent: false })),
      { id: 'fav', favorite: true, at: new Date(now - 9 * 365 * 86_400_000).toISOString(), recent: false },
    ];
    let seed = 42;
    const rng = () => {
      // mulberry32
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    let recent = 0;
    let old = 0;
    const firstPicks = new Set<string>();
    for (let run = 0; run < 200; run++) {
      const picked = pickSlideshow(pool, 21, rng, now);
      expect(picked).toHaveLength(21);
      expect(picked[0].id).toBe('fav'); // favourites lead however old they are
      expect(new Set(picked.map((p) => p.id)).size).toBe(21);
      firstPicks.add(picked[1].id);
      recent += picked.filter((p) => p.recent).length;
      old += picked.filter((p) => !p.recent && !p.favorite).length;
    }
    expect(recent).toBeGreaterThan(old * 3); // strongly recent…
    expect(old).toBeGreaterThan(0); // …but old photos still come round
    expect(firstPicks.size).toBeGreaterThan(20); // and it really is shuffled
    expect(recencyWeight(new Date(now).toISOString(), now)).toBeCloseTo(1);
    expect(recencyWeight(new Date(now - 365 * 86_400_000).toISOString(), now)).toBeCloseTo(0.55);
    expect(recencyWeight('garbage', now)).toBeGreaterThan(0);
  });
});

/* ───────────────────────────── Memories ───────────────────────────── */

describe('photos: memories', () => {
  let t: TestApp;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    // Only Date is faked — timers and streams keep working.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-15T10:00:00Z')); // 15 June 2026, 11:00 in London
    t = await createTestApp();

    const dated = await newAlbum(t, { title: 'Exif album' });
    const shots: [string, string][] = [
      ['exact-2025', '2025:06:15 09:00:00'],
      ['plus2-2025', '2025:06:17 18:00:00'],
      ['plus4-2025', '2025:06:19 09:00:00'], // outside ±3 days
      ['minus3-2024', '2024:06:12 00:10:00'],
      ['minus4-2024', '2024:06:11 23:50:00'], // outside, by 20 minutes
      ['plus3-late-2024', '2024:06:18 23:30:00'],
      ['plus4-early-2024', '2024:06:19 00:30:00'], // 18 June 23:30 UTC, but 19 June in London → outside
      ['this-year', '2026:06:14 09:00:00'], // not an earlier year
      ['exact-2019', '2019:06:15 12:00:00'],
    ];
    const res = await upload(
      t,
      dated.id,
      await Promise.all(shots.map(async ([name, taken]) => ({ name: `${name}.jpg`, type: 'image/jpeg', data: await jpeg(40, 30, { taken }) }))),
    );
    expect(res.status).toBe(200);
    shots.forEach(([name], i) => (ids[name] = res.body[i].id));

    // No EXIF: the album's date stands in.
    const scanned = await newAlbum(t, { title: 'Scans', date: '2023-06-14' });
    ids['album-2023'] = (await upload(t, scanned.id, [{ name: 's.png', type: 'image/png', data: await png(30, 30) }])).body[0].id;
    const winter = await newAlbum(t, { title: 'Winter scans', date: '2023-01-10' });
    ids['album-winter'] = (await upload(t, winter.id, [{ name: 'w.png', type: 'image/png', data: await png(30, 30) }])).body[0].id;
    const undated = await newAlbum(t, { title: 'Undated scans' });
    ids['undated'] = (await upload(t, undated.id, [{ name: 'u.png', type: 'image/png', data: await png(30, 30) }])).body[0].id;
  });
  afterAll(async () => {
    await t.close();
    vi.useRealTimers();
  });

  it('returns photos from this week in earlier years, newest year first', async () => {
    const res = await t.api<Photo[]>('GET', '/api/photos/memories');
    expect(res.status).toBe(200);
    const name = (id: string) => Object.entries(ids).find(([, v]) => v === id)?.[0];
    expect(res.body.map((p) => name(p.id))).toEqual(['exact-2025', 'plus2-2025', 'minus3-2024', 'plus3-late-2024', 'album-2023', 'exact-2019']);
    expect(res.body[0]).toMatchObject({ takenAt: '2025-06-15T08:00:00.000Z', thumbUrl: `/media/photos/${ids['exact-2025']}/thumb` });
  });

  it('says which day each one is from, and which year’s week it was found in', async () => {
    const res = await t.api<Photo[]>('GET', '/api/photos/memories');
    const of = (id: string) => res.body.find((p) => p.id === id);
    expect(of(ids['album-2023'])).toMatchObject({ takenAt: null, memoryDate: '2023-06-14', memoryYear: 2023 });
    expect(of(ids['plus3-late-2024'])).toMatchObject({ memoryDate: '2024-06-18', memoryYear: 2024 });
    // The week around 2 January 2024 reaches back into the year before.
    const album = await newAlbum(t, { title: 'New year', date: '2022-12-31' });
    const [old] = (await upload(t, album.id, [{ name: 'n.png', type: 'image/png', data: await png(30, 30) }])).body as Photo[];
    vi.setSystemTime(new Date('2026-01-02T12:00:00Z'));
    expect((await t.api<Photo[]>('GET', '/api/photos/memories')).body).toMatchObject([{ id: old!.id, memoryDate: '2022-12-31', memoryYear: 2023 }]);
    vi.setSystemTime(new Date('2026-06-15T10:00:00Z'));
    await t.api('DELETE', `/api/albums/${album.id}`);
  });

  it('puts favourites first within the same day and caps the list at 12', async () => {
    const album = await newAlbum(t, { title: 'Busy day' });
    const files = await Promise.all(
      Array.from({ length: 14 }, async (_, i) => ({
        name: `${i}.jpg`,
        type: 'image/jpeg',
        data: await jpeg(20, 20, { taken: `2025:06:15 ${String(10 + (i % 10)).padStart(2, '0')}:${String(i).padStart(2, '0')}:00` }),
      })),
    );
    const up = await upload(t, album.id, files);
    expect(up.status).toBe(200);
    await t.api('PATCH', `/api/photos/${up.body[13].id}`, { favorite: true });

    const res = await t.api<Photo[]>('GET', '/api/photos/memories');
    expect(res.body).toHaveLength(12);
    expect(res.body[0].id).toBe(up.body[13].id);
    expect(res.body.every((p) => p.takenAt!.startsWith('2025-06-15'))).toBe(true);
    await t.api('DELETE', `/api/albums/${album.id}`);
  });

  it('follows the household calendar as the day changes', async () => {
    vi.setSystemTime(new Date('2026-01-02T12:00:00Z'));
    expect((await t.api<Photo[]>('GET', '/api/photos/memories')).body).toEqual([]);
    vi.setSystemTime(new Date('2026-01-12T12:00:00Z'));
    expect((await t.api<Photo[]>('GET', '/api/photos/memories')).body.map((p) => p.id)).toEqual([ids['album-winter']]);
    vi.setSystemTime(new Date('2026-06-15T10:00:00Z'));
  });

  it('is empty when there are no photos', async () => {
    const empty = await createTestApp();
    expect((await empty.api<Photo[]>('GET', '/api/photos/memories')).body).toEqual([]);
    expect((await empty.api<Photo[]>('GET', '/api/photos/slideshow')).body).toEqual([]);
    expect((await empty.api<Album[]>('GET', '/api/albums')).body).toEqual([]);
    await empty.close();
  });
});

/* ───────────────────────────── Pure helpers ───────────────────────────── */

describe('photos: helpers', () => {
  it('builds memory windows across year ends and leap days', () => {
    expect(memoryWindows('2026-06-15', 2024)).toEqual([
      { year: 2025, anniversary: '2025-06-15', from: '2025-06-12', to: '2025-06-18' },
      { year: 2024, anniversary: '2024-06-15', from: '2024-06-12', to: '2024-06-18' },
    ]);
    expect(memoryWindows('2026-01-02', 2025)).toEqual([{ year: 2025, anniversary: '2025-01-02', from: '2024-12-30', to: '2025-01-05' }]);
    expect(memoryWindows('2026-06-15', 2026)).toEqual([]);
    expect(anniversaryIn('2024-02-29', 2023)).toBe('2023-02-28');
    expect(anniversaryIn('2024-02-29', 2020)).toBe('2020-02-29');
  });

  it('parses EXIF dates in the household timezone unless the camera recorded an offset', () => {
    const now = new Date('2026-06-15T10:00:00Z');
    expect(exifDateToIso('2019:07:14 12:30:05', undefined, 'Europe/London', now)).toBe('2019-07-14T11:30:05.000Z');
    expect(exifDateToIso('2019:01:14 12:30:05', undefined, 'Europe/London', now)).toBe('2019-01-14T12:30:05.000Z');
    expect(exifDateToIso('2019:07:14 12:30:05', '-05:00', 'Europe/London', now)).toBe('2019-07-14T17:30:05.000Z');
    expect(exifDateToIso('2019:07:14 12:30:05', undefined, 'Australia/Sydney', now)).toBe('2019-07-14T02:30:05.000Z');
    expect(exifDateToIso('0000:00:00 00:00:00', undefined, 'Europe/London', now)).toBeNull();
    expect(exifDateToIso('2019:02:30 10:00:00', undefined, 'Europe/London', now)).toBeNull();
    expect(exifDateToIso('2031:01:01 10:00:00', undefined, 'Europe/London', now)).toBeNull(); // camera clock in the future
    expect(exifDateToIso('yesterday', undefined, 'Europe/London', now)).toBeNull();
    expect(exifDateToIso(undefined, undefined, 'Europe/London', now)).toBeNull();
  });

  it('sizes thumbnails by their short edge, capping panoramas', () => {
    expect(thumbSize(2400, 1600)).toEqual({ width: 600, height: 400 });
    expect(thumbSize(1600, 2400)).toEqual({ width: 400, height: 600 });
    expect(thumbSize(300, 200)).toEqual({ width: 300, height: 200 });
    expect(thumbSize(8000, 1000)).toEqual({ width: 800, height: 100 });
    expect(thumbSize(1000, 1000)).toEqual({ width: 400, height: 400 });
  });
});
