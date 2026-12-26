import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FormEvent, ReactNode } from 'react';
import type { Album } from '@homewick/shared';

/** The edit-album form, while the album changes on another screen. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ switches: {} as Record<string, (v: boolean) => void>, title: undefined as unknown as (e: { target: { value: string } }) => void }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'me' }, isAdult: true, isAdmin: false }) }));
vi.mock('../../ui', () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
  Field: ({ children }: { children: ReactNode }) => children,
  TextInput: (p: { type?: string; onChange: typeof seen.title }) => (!p.type && (seen.title = p.onChange), null),
  Switch: (p: { label: string; onChange(v: boolean): void }) => ((seen.switches[p.label] = p.onChange), null),
  TextArea: () => null,
  Select: () => null,
  Button: () => null,
  toast: () => undefined,
  toastError: () => undefined,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AlbumForm } from './AlbumForm';

let saved: unknown[];
beforeEach(() => {
  saved = [];
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (init.method !== 'PATCH') return Response.json([]);
    saved.push(JSON.parse(String(init.body)));
    return Response.json({ id: 'alb1', eventId: null, private: true });
  });
});
afterEach(() => vi.unstubAllGlobals());

const album = (over: Partial<Album> = {}) => ({ id: 'alb1', title: 'Party', description: '', date: '2026-12-01', eventId: null, private: false, keepLocation: false, createdBy: 'me', ...over }) as Album;

async function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(page.container());
  const show = (a: Album) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <AlbumForm open album={a} onClose={() => undefined} />
        </QueryClientProvider>,
      ),
    );
  await show(album());
  const submit = () =>
    act(async () => {
      page.propsOf<{ onSubmit(e: FormEvent): void }>('form').onSubmit({ preventDefault: () => undefined } as FormEvent);
      await new Promise((r) => setTimeout(r, 30));
    });
  return { show, submit };
}

describe('a private album whose owner has left', () => {
  it('has no switch for keeping locations', async () => {
    const form = await open();
    await act(async () => seen.switches['Private album']!(true));
    expect(seen.switches).toHaveProperty('Keep where photos were taken');
    delete seen.switches['Keep where photos were taken'];
    await form.show(album({ private: true, ownerless: true }));
    expect(seen.switches).not.toHaveProperty('Keep where photos were taken');
  });
});

describe('saving an album that was changed on another screen', () => {
  it('sends only what was changed here, so it stays private', async () => {
    const form = await open();
    await act(async () => seen.title({ target: { value: 'Garden party' } }));
    await form.show(album({ private: true, description: 'Written elsewhere' }));
    await form.submit();
    expect(saved).toEqual([{ title: 'Garden party' }]);
  });

  it('still sends the privacy switch when it is changed here', async () => {
    const form = await open();
    await act(async () => seen.switches['Private album']!(true));
    await form.submit();
    expect(saved).toEqual([{ private: true }]);
  });
});
