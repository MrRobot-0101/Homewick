import { afterEach, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { AlbumWithPhotos } from '@homewick/shared';
import { MEDIA_CACHE } from '../../pwa/shared';
import { forgetAlbum } from './data';

afterEach(() => vi.unstubAllGlobals());

it('drops every size of a photo kept on this device when its album can no longer be seen', async () => {
  const sizes = ['thumb', 'medium', 'display'].map((size) => `/media/photos/p1/${size}`);
  const other = '/media/photos/p2/medium';
  const kept = new Set([...sizes, other]);
  vi.stubGlobal('caches', {
    has: async (name: string) => name === MEDIA_CACHE,
    open: async () => ({ delete: async (url: string) => kept.delete(url) }),
  });
  const [thumbUrl, mediumUrl, displayUrl] = sizes;
  forgetAlbum(new QueryClient(), { id: 'a1', coverUrl: thumbUrl, photos: [{ id: 'p1', albumId: 'a1', thumbUrl, mediumUrl, displayUrl }] } as unknown as AlbumWithPhotos);
  await vi.waitFor(() => expect([...kept]).toEqual([other]));
});
