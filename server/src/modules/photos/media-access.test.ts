/** Who may fetch a photo file, and how long a browser may keep it. */
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Album, AlbumWithPhotos, Photo } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(() => t.close());

async function addPhoto(albumId: string): Promise<Photo> {
  const data = await sharp({ create: { width: 90, height: 60, channels: 3, background: '#336699' } }).jpeg().toBuffer();
  const boundary = '----media-access';
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="photos"; filename="p.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await t.app.inject({ method: 'POST', url: `/api/albums/${albumId}/photos`, payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, cookie: t.cookie } });
  expect(res.statusCode).toBe(200);
  return ((await t.api<AlbumWithPhotos>('GET', `/api/albums/${albumId}`)).body.photos)[0];
}
const fetchFile = (url: string, cookie: string) => t.app.inject({ method: 'GET', url, headers: { cookie } });

describe('photo files', () => {
  it('are kept by a browser for an hour at most, and a private album’s are always checked first', async () => {
    const open = await addPhoto((await t.api<Album>('POST', '/api/albums', { title: 'Open' })).body.id);
    const hidden = await addPhoto((await t.api<Album>('POST', '/api/albums', { title: 'Mine', private: true })).body.id);
    for (const variant of ['thumbUrl', 'displayUrl'] as const) {
      expect((await fetchFile(open[variant], t.cookie)).headers['cache-control'], `open ${variant}`).toBe('private, max-age=3600');
      expect((await fetchFile(hidden[variant], t.cookie)).headers['cache-control'], `private ${variant}`).toBe('private, no-cache');
    }
    expect((await fetchFile(open.originalUrl, t.cookie)).headers['cache-control']).toBe('private, no-cache');
    expect(`${(await fetchFile(open.thumbUrl, t.cookie)).headers['cache-control']}`).not.toContain('immutable');
  });

  it('follow Photos being switched off and a wall display’s list of areas, as the photo lists do', async () => {
    const photo = await addPhoto((await t.api<Album>('POST', '/api/albums', { title: 'Open' })).body.id);
    const calendarOnly = (await t.pairDisplay('Hall', { areas: ['calendar'] })).cookie;
    const withPhotos = (await t.pairDisplay('Kitchen', { areas: ['photos'] })).cookie;
    const everything = (await t.pairDisplay('Lounge')).cookie;

    expect((await fetchFile('/api/albums', calendarOnly)).statusCode).toBe(403);
    expect((await fetchFile(photo.displayUrl, calendarOnly)).statusCode).toBe(403);
    expect((await fetchFile(photo.displayUrl, withPhotos)).statusCode).toBe(200);
    expect((await fetchFile(photo.displayUrl, everything)).statusCode).toBe(200);

    await t.api('PATCH', '/api/settings', { disabledModules: ['photos'] });
    expect((await fetchFile('/api/albums', t.cookie)).statusCode).toBe(404);
    for (const variant of ['thumbUrl', 'displayUrl', 'originalUrl'] as const) {
      expect((await fetchFile(photo[variant], t.cookie)).statusCode, variant).toBe(404);
      expect((await fetchFile(photo[variant], withPhotos)).statusCode, variant).toBe(404);
    }
    await t.api('PATCH', '/api/settings', { disabledModules: [] });
    expect((await fetchFile(photo.thumbUrl, t.cookie)).statusCode).toBe(200);
  });
});
