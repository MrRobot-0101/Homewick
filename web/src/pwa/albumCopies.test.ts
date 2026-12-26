import { afterEach, describe, expect, it, vi } from 'vitest';
import { reconcileAlbumCopies } from './albumCopies';
import { checkAlbumCopies } from './index';

afterEach(() => vi.unstubAllGlobals());

const at = (path: string) => `https://homewick.example${path}`;
const photo = (id: string) => ({ id, thumbUrl: `/media/photos/${id}/thumb`, mediumUrl: `/media/photos/${id}/medium`, displayUrl: `/media/photos/${id}/display` });
const sizes = (id: string) => ['thumb', 'medium', 'display'].map((s) => at(`/media/photos/${id}/${s}`));

/** A device that has looked at two albums. */
function device() {
  const answers = new Map<string, unknown>([
    [at('/api/albums'), [{ id: 'beach', photoCount: 2 }, { id: 'party', photoCount: 1 }]],
    [at('/api/albums/beach'), { id: 'beach', photos: [photo('b1'), photo('b2')] }],
    [at('/api/albums/party'), { id: 'party', photos: [photo('p1')] }],
    [at('/api/photos/memories'), [{ ...photo('p1'), albumId: 'party' }]],
    [at('/api/lists'), []],
  ]);
  const photos = new Set(['b1', 'b2', 'p1'].flatMap(sizes));
  return {
    photos,
    paths: () => [...answers.keys()].map((u) => new URL(u).pathname).sort(),
    async hears(path: string, body: unknown, status = 200) {
      await reconcileAlbumCopies(
        at(path),
        Response.json(body, { status }),
        {
          keys: async () => [...answers.keys()].map((url) => ({ url })),
          match: async (url) => (answers.has(url) ? Response.json(answers.get(url)) : undefined),
          delete: async (url) => answers.delete(url),
        },
        { delete: async (url) => photos.delete(url), clear: async () => photos.clear() },
      );
    },
  };
}

describe('offline copies of albums', () => {
  it('go when an album is no longer in the list, whether or not its page was open', async () => {
    const d = device();
    await d.hears('/api/albums', [{ id: 'beach', photoCount: 2 }]);
    expect(d.photos.size).toBe(0);
    expect(d.paths()).toEqual(['/api/albums', '/api/albums/beach', '/api/lists']);
  });

  it('go when an album is refused', async () => {
    for (const status of [403, 404]) {
      const d = device();
      await d.hears('/api/albums/party', { error: 'not_found', message: 'No such album' }, status);
      expect(d.photos.size).toBe(0);
      expect(d.paths()).not.toContain('/api/albums/party');
      expect(d.paths()).not.toContain('/api/photos/memories');
    }
  });

  it('stay when the refusal is a proxy’s page', async () => {
    const d = device();
    for (const path of ['/api/albums', '/api/albums/party', '/api/photos/memories']) {
      for (const status of [403, 404]) await d.hears(path, 'no such page', status);
    }
    expect(d.photos.size).toBe(9);
    expect(d.paths()).toHaveLength(5);
  });

  it('lose the photos no longer among the memories', async () => {
    const d = device();
    await d.hears('/api/photos/memories', []);
    expect([...d.photos].sort()).toEqual([...sizes('b1'), ...sizes('b2')].sort());
  });

  it('are checked when this device has only seen photos among the memories or in the slideshow', async () => {
    for (const path of ['/api/photos/memories', '/api/photos/slideshow?limit=60', '/api/lists']) {
      const asked: string[] = [];
      vi.stubGlobal('caches', { has: async () => true, open: async () => ({ keys: async () => [{ url: at(path) }] }) });
      vi.stubGlobal('fetch', async (url: string) => {
        asked.push(url);
        return Response.json([]);
      });
      await checkAlbumCopies();
      expect(asked, path).toEqual(path === '/api/lists' ? [] : ['/api/albums']);
    }
  });

  it('lose the photos that have been taken out of an album', async () => {
    const d = device();
    await d.hears('/api/albums/beach', { id: 'beach', photos: [photo('b2')] });
    expect([...d.photos].sort()).toEqual([...sizes('b2'), ...sizes('p1')].sort());
  });

  it('go for an album that holds fewer photos than when it was looked at', async () => {
    const d = device();
    await d.hears('/api/albums', [{ id: 'beach', photoCount: 1 }, { id: 'party', photoCount: 1 }]);
    expect([...d.photos].sort()).toEqual(sizes('p1').sort());
    expect(d.paths()).not.toContain('/api/albums/beach');
  });

  it('stay when nothing has gone, or the server is in trouble', async () => {
    const d = device();
    await d.hears('/api/albums', [{ id: 'beach', photoCount: 2 }, { id: 'party', photoCount: 3 }, { id: 'new', photoCount: 0 }]);
    await d.hears('/api/albums', { error: 'error' }, 500);
    await d.hears('/api/lists', [], 404);
    expect(d.photos.size).toBe(9);
    expect(d.paths()).toHaveLength(5);
  });
});
