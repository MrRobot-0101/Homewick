import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Photos shared to Homewick from another app are offered only to whoever was signed in when they were read. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const reads = vi.hoisted(() => [] as ((files: File[]) => void)[]);
vi.mock('../../pwa', async (original) => ({ ...(await original<typeof import('../../pwa')>()), takeSharedFiles: () => new Promise<File[]>((resolve) => reads.push(resolve)) }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { setSessionOwner } from '../../lib/sessionOwner';
import { useSharedFiles } from './AlbumsPage';

beforeEach(() => {
  reads.length = 0;
  vi.stubGlobal('navigator', { userAgent: 'test' });
  setSessionOwner('anna');
});
afterEach(() => vi.unstubAllGlobals());

const photo = () => new File(['x'], 'beach.jpg', { type: 'image/jpeg' });

async function openPage() {
  let files: File[] = [];
  function Probe() {
    [files] = useSharedFiles();
    return null;
  }
  const root = createRoot(page.container());
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/photos?shared=1']}>
        <Probe />
      </MemoryRouter>,
    ),
  );
  return { files: () => files.map((f) => f.name), leave: () => act(async () => root.unmount()) };
}
const arrive = (files: File[]) => act(async () => reads.at(-1)!(files));

describe('shared photos', () => {
  it('are still there for the same person who left the page while they were being read', async () => {
    await (await openPage()).leave();
    await arrive([photo()]);
    const again = await openPage();
    await act(async () => undefined);
    expect(again.files()).toEqual(['beach.jpg']);
    await again.leave();
  });

  it('are not kept for the next person', async () => {
    await (await openPage()).leave();
    await arrive([photo()]);
    await act(async () => setSessionOwner(null));
    await act(async () => setSessionOwner('ben'));
    const next = await openPage();
    await act(async () => undefined);
    expect(next.files()).toEqual([]);
    await arrive([]);
    expect(next.files()).toEqual([]);
    await next.leave();
  });

  it('leave the screen when somebody else signs in', async () => {
    const open = await openPage();
    await arrive([photo()]);
    expect(open.files()).toEqual(['beach.jpg']);
    await act(async () => setSessionOwner('ben'));
    expect(open.files()).toEqual([]);
    await open.leave();
  });
});
