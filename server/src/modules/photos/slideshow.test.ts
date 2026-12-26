import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Album, HouseholdSettings, Photo } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { pickSlideshow, seededDraw, SLIDESHOW_BLOCK_MS } from './selection.js';
import { MEDIUM_WAITING_EACH } from './index.js';

async function upload(t: TestApp, albumId: string, images: Buffer[]): Promise<Photo[]> {
  const boundary = 'slideshow-test';
  const parts = images.flatMap((data, i) => [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="photos"; filename="${i}.png"\r\nContent-Type: image/png\r\n\r\n`),
    data,
    Buffer.from('\r\n'),
  ]);
  const res = await t.app.inject({
    method: 'POST',
    url: `/api/albums/${albumId}/photos`,
    headers: { cookie: t.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)]),
  });
  expect(res.statusCode).toBe(200);
  return res.json() as Photo[];
}
const png = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#336699' } }).png().toBuffer();
const ids = (photos: Photo[]) => photos.map((p) => p.id);

describe('photos: the slideshow keeps its order', () => {
  let t: TestApp;
  let album: Album;
  let photos: Photo[];
  const list = async () => ids((await t.api<Photo[]>('GET', '/api/photos/slideshow?limit=200')).body);

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-15T12:30:00Z'));
    t = await createTestApp();
    album = (await t.api<Album>('POST', '/api/albums', { title: 'Wall' })).body;
    photos = await upload(t, album.id, await Promise.all(Array.from({ length: 12 }, (_, i) => png(20 + i, 20))));
  });
  afterAll(async () => {
    vi.useRealTimers();
    await t.close();
  });

  it('gives the same photos in the same order when asked again within six hours, then a new order', async () => {
    const first = await list();
    expect([...first].sort()).toEqual(ids(photos).sort());
    vi.setSystemTime(new Date('2026-06-15T17:55:00Z'));
    expect(await list()).toEqual(first);
    vi.setSystemTime(new Date('2026-06-15T18:05:00Z'));
    const later = await list();
    expect(later).not.toEqual(first);
    expect([...later].sort()).toEqual([...first].sort());
  });

  it('leaves the other photos in place when one is added or deleted', async () => {
    const before = await list();
    const [added] = await upload(t, album.id, [await png(50, 20)]);
    const withNew = await list();
    expect(withNew).toContain(added!.id);
    expect(withNew.filter((id) => id !== added!.id)).toEqual(before);
    await t.api('DELETE', `/api/photos/${before[3]}`);
    expect(await list()).toEqual(withNew.filter((id) => id !== before[3]));
  });

  it('leaves a photo out as soon as its album is made private', async () => {
    const secret = (await t.api<Album>('POST', '/api/albums', { title: 'Surprise' })).body;
    const [photo] = await upload(t, secret.id, [await png(60, 20)]);
    expect(await list()).toContain(photo!.id);
    await t.api('PATCH', `/api/albums/${secret.id}`, { private: true });
    expect(await list()).not.toContain(photo!.id);
  });

  it('gives every photo a fair chance from one block of hours to the next', () => {
    const pool = Array.from({ length: 300 }, (_, i) => ({ id: `photo-${i}`, favorite: false, at: '2026-06-01T00:00:00.000Z' }));
    const seen = new Set<string>();
    for (let block = 0; block < 12; block++) for (const p of pickSlideshow(pool, 100, (x) => seededDraw(`|${block}|${x.id}`), block * SLIDESHOW_BLOCK_MS)) seen.add(p.id);
    expect(seen.size).toBeGreaterThan(280); // a third at a time: twelve draws leave out about 2 of 300 by chance
  });
});

describe('photos: the medium copy', () => {
  let t: TestApp;
  let big: Photo;
  let small: Photo;
  const get = (url: string, headers: Record<string, string> = { cookie: t.cookie }) => t.app.inject({ method: 'GET', url, headers });

  beforeAll(async () => {
    t = await createTestApp();
    const album = (await t.api<Album>('POST', '/api/albums', { title: 'Sizes' })).body;
    [big, small] = (await upload(t, album.id, [await png(2400, 1600), await png(800, 600)])) as [Photo, Photo];
  });
  afterAll(() => t.close());

  it('is 1280 pixels at its longest, never enlarged, and leaves no extra file behind', async () => {
    const res = await get(big.mediumUrl!);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(Number(res.headers['content-length'])).toBe(res.rawPayload.length);
    expect(await sharp(res.rawPayload).metadata()).toMatchObject({ format: 'webp', width: 1280, height: 853 });
    expect(await sharp((await get(small.mediumUrl!)).rawPayload).metadata()).toMatchObject({ width: 800, height: 600 });
    expect(fs.readdirSync(path.join(t.app.config.dataDir, 'photos', big.albumId)).filter((f) => f.startsWith(big.id))).toHaveLength(3);
  });

  it('sends the display copy as it is when too many medium copies are already waiting', async () => {
    const asked = MEDIUM_WAITING_EACH + 10;
    const all = await Promise.all(Array.from({ length: asked }, () => get(big.mediumUrl!)));
    expect(all.every((r) => r.statusCode === 200)).toBe(true);
    const widths = await Promise.all(all.map(async (r) => (await sharp(r.rawPayload).metadata()).width));
    expect(widths.filter((w) => w === 1920).length).toBeGreaterThan(0);
    expect(widths.filter((w) => w === 1280).length).toBeGreaterThanOrEqual(MEDIUM_WAITING_EACH);
    // Once the line is clear, the medium copy is made again.
    expect(await sharp((await get(big.mediumUrl!)).rawPayload).metadata()).toMatchObject({ width: 1280 });
  });

  it('is kept by the browser, and guarded like the other sizes', async () => {
    const res = await get(big.mediumUrl!);
    expect(res.headers['cache-control']).toBe('private, max-age=3600');
    expect((await get(big.mediumUrl!, { cookie: t.cookie, 'if-none-match': String(res.headers.etag) })).statusCode).toBe(304);
    expect((await get(big.mediumUrl!, {})).statusCode).toBe(401);
    const child = await t.addMember({ name: 'Finn', role: 'child' });
    await t.api('PATCH', `/api/albums/${big.albumId}`, { private: true });
    expect((await get(big.mediumUrl!, { cookie: child.cookie })).statusCode).toBe(404);
    expect((await get(big.mediumUrl!)).headers['cache-control']).toBe('private, no-cache');
  });
});

describe('wall display settings for photos and the night', () => {
  it('has photo movement off and the board on at night until someone changes them, also for older households', async () => {
    const t = await createTestApp();
    const stored = JSON.parse((t.app.db.prepare("SELECT value FROM settings WHERE key = 'household'").get() as { value: string }).value) as { display?: Record<string, unknown> };
    stored.display = { theme: 'dark', nightStart: '22:00', nightEnd: '06:00', slideshowSeconds: 15, panels: ['clock', 'photos'], pinnedListIds: [], nightView: 'something newer' };
    t.app.db.prepare("UPDATE settings SET value = ? WHERE key = 'household'").run(JSON.stringify(stored));
    // Any saved change makes the server read the stored document again.
    const read = (await t.api<HouseholdSettings>('PATCH', '/api/settings', { display: { slideshowSeconds: 16 } })).body.display;
    expect(read).toMatchObject({ photoMovement: false, nightView: 'board', nightStart: '22:00', slideshowSeconds: 16 });

    const saved = (await t.api<HouseholdSettings>('PATCH', '/api/settings', { display: { photoMovement: true, nightView: 'clock' } })).body.display;
    expect(saved).toMatchObject({ photoMovement: true, nightView: 'clock', nightStart: '22:00' });
    expect((await t.api('PATCH', '/api/settings', { display: { photoMovement: 'yes' } })).status).toBe(400);
    expect((await t.api('PATCH', '/api/settings', { display: { nightView: 'off' } })).status).toBe(400);
    // An app from before these settings saves the form without them: they stay as they were.
    expect((await t.api<HouseholdSettings>('PATCH', '/api/settings', { display: { theme: 'light' } })).body.display).toMatchObject({ photoMovement: true, nightView: 'clock' });
    await t.close();
  });
});
