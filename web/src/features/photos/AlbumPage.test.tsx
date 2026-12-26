import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

/** Opening a photo by its address when the album on this device is older than the photo. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({
  shown: [] as string[],
  buttons: {} as Record<string, () => void>,
  select: undefined as unknown as (photo: { id: string }) => void,
  pick: undefined as unknown as (album: object, photos: object[], stay: number) => void,
  from: undefined as unknown as { photos: { id: string }[] },
  said: [] as string[],
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'me' }, isAdult: true, isAdmin: false }) }));
vi.mock('../../ui', () => ({ toast: (m: string) => void seen.said.push(m), toastError: () => undefined, Button: () => null, EmptyState: () => null, IconButton: (p: { label: string; onClick(): void }) => ((seen.buttons[p.label] = p.onClick), null), LoadingBlock: () => null, Page: ({ children }: { children: ReactNode }) => children }));
vi.mock('./AlbumForm', () => ({ AlbumForm: () => null }));
vi.mock('./AlbumPicker', () => ({ AlbumPicker: (p: { from: typeof seen.from; onPick: typeof seen.pick }) => ((seen.from = p.from), (seen.pick = p.onPick), null) }));
vi.mock('./Menu', () => ({ Menu: () => null }));
vi.mock('./PhotoGrid', () => ({ PhotoGrid: (p: { onLongPress: typeof seen.select }) => ((seen.select = p.onLongPress), null) }));
vi.mock('./UploadPanel', () => ({ UploadPanel: () => null }));
vi.mock('./uploads', () => ({ enqueueUploads: () => 0 }));
vi.mock('./Lightbox', () => ({ Lightbox: (p: { photoId: string }) => (seen.shown.push(p.photoId), null) }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { until } from '../../test/page';
import { AlbumPage } from './AlbumPage';
import { keys } from './data';

afterEach(() => vi.unstubAllGlobals());

const album = (...ids: string[]) => ({ id: 'a1', title: 'Summer', description: '', date: null, eventId: null, photoCount: ids.length, photos: ids.map((id) => ({ id, albumId: 'a1' })) });

async function openAt(photo: string) {
  seen.shown.length = 0;
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', async () => Response.json(album('old', 'sandcastle')));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  // Looked at a moment ago, before the new photo was added.
  client.setQueryData(keys.detail('a1'), album('old'));
  let path = '';
  function Where() {
    path = useLocation().pathname;
    return null;
  }
  await act(async () =>
    createRoot(page.container()).render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/photos/a1/p/${photo}`]}>
          <Where />
          <Routes>
            <Route path="/photos/:albumId" element={<AlbumPage />} />
            <Route path="/photos/:albumId/p/:photoId" element={<AlbumPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  return () => path;
}

describe('a photo added since the album was last looked at', () => {
  it('opens once the album has been asked for again', async () => {
    const path = await openAt('sandcastle');
    await until(act, () => seen.shown.length > 0);
    expect(path()).toBe('/photos/a1/p/sandcastle');
    expect(seen.shown[0]).toBe('sandcastle');
  });

  it('goes to the album when there is no such photo', async () => {
    const path = await openAt('gone');
    await until(act, () => path() === '/photos/a1');
    expect(seen.shown).toEqual([]);
  });
});

describe('moving several photos into a private album', () => {
  it('moves those that may go and says how many stayed', async () => {
    seen.said.length = 0;
    const moved: string[] = [];
    vi.stubGlobal('navigator', { userAgent: 'test' });
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      if (init.method === 'PATCH') moved.push(path);
      return Response.json(album('mine', 'theirs'));
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    client.setQueryData(keys.detail('a1'), album('mine', 'theirs'));
    await act(async () =>
      createRoot(page.container()).render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/photos/a1']}>
            <Routes>
              <Route path="/photos/:albumId" element={<AlbumPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    );
    await act(async () => seen.select({ id: 'mine' }));
    expect(seen.from.photos.map((p) => p.id)).toEqual(['mine']);
    await act(async () => seen.pick({ id: 'p1', title: 'Secret', private: true }, [{ id: 'mine' }], 1));
    await until(act, () => seen.said.length > 0);
    expect(moved).toEqual(['/api/photos/mine']);
    expect(seen.said).toEqual(['1 photo moved to Secret. 1 photo stayed here']);
  });
});
