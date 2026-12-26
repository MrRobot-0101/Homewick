import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Album } from '@homewick/shared';
import { ApiRequestError } from '../../lib/api';
import { isAccessDenied, useAlbum, useCreateAlbum, useDeleteAlbum, useUpdateAlbum } from './data';

afterEach(() => vi.unstubAllGlobals());

/** Run a hook once, as a page would, and hand back what it gave. */
function hook<T>(use: () => T): { value: T; client: QueryClient } {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let value!: T;
  function Probe() {
    value = use();
    return null;
  }
  renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Probe />
    </QueryClientProvider>,
  );
  return { value, client };
}

/** A server that answers with `reply`, noting what it was asked. */
function server(reply: (method: string, path: string, body: unknown) => unknown): string[] {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    asked.push(`${init.method} ${path}${init.method === 'GET' || !body ? '' : ` ${JSON.stringify(body)}`}`);
    return new Response(JSON.stringify(reply(String(init.method), path, body) ?? { ok: true }), { status: 200 });
  });
  return asked;
}

const album = (over: Partial<Album> = {}) => ({ id: 'alb1', title: 'Party', eventId: 'ev1', private: false, ...over }) as Album;

describe('an album and its calendar event', () => {
  it('names a shared album on its event, and never a private one', async () => {
    for (const secret of [false, true]) {
      const asked = server((method, path) => (path === '/api/albums' ? album({ private: secret }) : {}));
      await hook(useCreateAlbum).value.mutateAsync({ title: 'Party', eventId: 'ev1', private: secret });
      expect(asked.filter((a) => a.includes('/api/events'))).toEqual(secret ? [] : ['PATCH /api/events/ev1 {"albumId":"alb1"}']);
    }
  });
  it('takes the name off the event when the album is made private, leaving another album’s alone', async () => {
    for (const [named, expected] of [['alb1', ['GET /api/events/ev1', 'PATCH /api/events/ev1 {"albumId":null}']], ['other', ['GET /api/events/ev1']]] as const) {
      const asked = server((method, path) => (path.startsWith('/api/albums') ? album({ private: true }) : { id: 'ev1', albumId: named }));
      await hook(useUpdateAlbum).value.mutateAsync({ album: album(), patch: { private: true } });
      expect(asked.filter((a) => a.includes('/api/events'))).toEqual(expected);
    }
  });
  it('goes by how the album is now when it was made private on another screen', async () => {
    const asked = server((method, path) => (path.startsWith('/api/albums') ? album({ private: true, eventId: 'ev2' }) : { id: 'ev1', albumId: null }));
    await hook(useUpdateAlbum).value.mutateAsync({ album: album(), patch: { eventId: 'ev2' } });
    expect(asked.filter((a) => a.startsWith('PATCH /api/events'))).toEqual([]);
  });
  it('leaves another album’s name on the event when a private album is deleted or moved', async () => {
    for (const named of ['alb1', 'party']) {
      const asked = server((method, path) => (path.startsWith('/api/albums') ? album({ eventId: 'ev2' }) : { id: 'ev1', albumId: named }));
      await hook(useDeleteAlbum).value.mutateAsync(album({ private: true }));
      await hook(useUpdateAlbum).value.mutateAsync({ album: album({ private: true }), patch: { private: false, eventId: 'ev2' } });
      const cleared = asked.filter((a) => a === 'PATCH /api/events/ev1 {"albumId":null}');
      expect(cleared).toHaveLength(named === 'alb1' ? 2 : 0);
    }
  });
  it('names it again when it is shared once more', async () => {
    const asked = server((method, path) => (path.startsWith('/api/albums') ? album() : {}));
    await hook(useUpdateAlbum).value.mutateAsync({ album: album({ private: true }), patch: { private: false } });
    expect(asked).toContain('PATCH /api/events/ev1 {"albumId":"alb1"}');
  });
});

describe('the album page', () => {
  it('asks for an album only by an id, and shows only the album asked for', async () => {
    const asked = server(() => album({ id: 'other' }));
    for (const id of ['../attachments/abc/file', 'alb1']) {
      const { client } = hook(() => useAlbum(id));
      await expect(client.getQueryCache().getAll()[0]!.fetch()).rejects.toThrow('Not found');
    }
    expect(asked).toEqual(['GET /api/albums/_', 'GET /api/albums/alb1']);
  });
  it('sends a delete only to an album', async () => {
    const asked = server(() => ({ ok: true }));
    await hook(useDeleteAlbum).value.mutateAsync(album({ id: '../events/ev9', eventId: null }));
    expect(asked).toEqual(['DELETE /api/albums/_']);
  });
});

describe('an album that is refused', () => {
  it('counts only when the refusal is Homewick’s own, not a proxy’s page', () => {
    for (const status of [403, 404]) {
      expect(isAccessDenied(new ApiRequestError(status, 'not_found', 'No such album', { error: 'not_found', message: 'No such album' }))).toBe(true);
      expect(isAccessDenied(new ApiRequestError(status, 'error', `Request failed (${status})`))).toBe(false);
    }
  });
});
