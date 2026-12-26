import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { Album, Photo } from '@homewick/shared';

/** Where photos being moved can go: a private album takes only those the person added, or any from an album they made. */

const who = vi.hoisted(() => ({ isAdult: true, isAdmin: false }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'me' }, ...who }) }));
vi.mock('../../ui', () => ({ Button: () => null, LoadingBlock: () => null, Modal: ({ children }: { children: ReactNode }) => children }));

import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AlbumPicker } from './AlbumPicker';
import { keys } from './data';

const album = (id: string, title: string, over: Partial<Album> = {}) => ({ id, title, date: null, createdAt: '2026-01-01T00:00:00Z', photoCount: 0, coverUrl: null, private: false, createdBy: 'them', ...over }) as Album;
const photo = (id: string, uploadedBy: string | null) => ({ id, uploadedBy }) as Photo;

function shown(from: Album, photos: Photo[]) {
  const client = new QueryClient();
  client.setQueryData(keys.list, [from, album('g', 'Garden'), album('s', 'Secret', { private: true, createdBy: 'me' })]);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AlbumPicker open onClose={() => undefined} title="Move" excludeId={from.id} from={{ album: from, photos }} onPick={() => undefined} />
    </QueryClientProvider>,
  ).replaceAll('&#x27;', "'");
}

describe('choosing where photos move to', () => {
  it('offers private albums for a photo you added, and for any photo in an album you made', () => {
    for (const html of [shown(album('a', 'Beach'), [photo('1', 'me')]), shown(album('a', 'Beach', { createdBy: 'me' }), [photo('1', 'them')])]) {
      expect(html).toContain('Secret');
      expect(html).not.toContain('private album');
    }
  });

  it('leaves private albums out otherwise, and says why', () => {
    const html = shown(album('a', 'Beach'), [photo('1', 'them')]);
    expect(html).toContain('Garden');
    expect(html).not.toContain('Secret');
    expect(html).toContain("Private albums aren't shown. Only the person who added this photo, or who made the album, can move it to a private album.");
  });

  it('says how many of several cannot go into a private album', () => {
    const html = shown(album('a', 'Beach'), [photo('1', 'me'), photo('2', 'them'), photo('3', null)]);
    expect(html).toContain('Secret');
    expect(html).toContain("2 of these photos can't go into a private album");
  });

  it('leaves it to an admin once the maker of the album has left', () => {
    const gone = album('a', 'Beach', { createdBy: null });
    expect(shown(gone, [photo('1', 'them')])).toContain('or an admin, can move it');
    who.isAdmin = true;
    expect(shown(gone, [photo('1', 'them')])).toContain('Secret');
    who.isAdmin = false;
  });
});
