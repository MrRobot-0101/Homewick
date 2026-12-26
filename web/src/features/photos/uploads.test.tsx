import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The photo queue while people come and go on one browser. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
vi.mock('./prepare', () => ({ prepareImage: async (file: File) => ({ file, width: 10, height: 10 }) }));

let requests: { headers: Record<string, string>; answer(): void }[];

beforeEach(() => {
  vi.resetModules();
  requests = [];
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', (_url: string, init: { headers: Record<string, string> }) =>
    new Promise<Response>((resolve) => requests.push({ headers: init.headers, answer: () => resolve(Response.json([{}, {}, {}], { status: 201 })) })),
  );
});
afterEach(() => vi.unstubAllGlobals());

const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const settle = () => new Promise((r) => setTimeout(r, 30));

async function open() {
  const owner = await import('../../lib/sessionOwner');
  const uploads = await import('./uploads');
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const shown: { names: string[] } = { names: [] };
  function Panel() {
    shown.names = uploads.useAlbumUploads('a1').items.map((u) => u.name);
    return null;
  }
  owner.setSessionOwner('anna');
  const root = createRoot(page.container());
  await act(async () => root.render(<Panel />));
  return { owner, uploads, act, shown };
}
const four = ['1.jpg', '2.jpg', '3.jpg', '4.jpg'].map(photo);

it('neither shows nor sends one person’s photos to the next, and sends them when their own person is back', async () => {
  const { owner, uploads, act, shown } = await open();
  await act(async () => {
    uploads.enqueueUploads('a1', four);
    await settle();
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]!.headers['X-Homewick-Change-Owner']).toBe('anna');

  await act(async () => owner.setSessionOwner('ben'));
  expect(shown.names).toEqual([]);
  await act(async () => {
    requests[0]!.answer();
    await settle();
  });
  expect(requests).toHaveLength(1);

  await act(async () => {
    owner.setSessionOwner('anna');
    await settle();
  });
  expect(shown.names).toContain('4.jpg');
  expect(requests).toHaveLength(2);
});

it('drops the photos of a person who signs out', async () => {
  const { owner, uploads, act, shown } = await open();
  await act(async () => {
    uploads.enqueueUploads('a1', four);
    await settle();
  });
  await act(async () => {
    owner.setSessionOwner(null);
    owner.dropUnsent('anna');
    requests[0]!.answer();
    owner.setSessionOwner('anna');
    await settle();
  });
  expect(shown.names).toEqual([]);
  expect(requests).toHaveLength(1);
});

it('tries photos whose answer was lost again under the same id, together, so they are not added twice', async () => {
  const { uploads, act } = await open();
  const sent: { id: string; files: number }[] = [];
  let lost = true;
  vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string>; body: FormData }) => {
    sent.push({ id: init.headers['X-Homewick-Request-Id']!, files: init.body.getAll('photos').length });
    if (lost) throw new TypeError('no connection');
    return Response.json([{}, {}, {}], { status: 201 });
  });
  await act(async () => {
    uploads.enqueueUploads('a1', four.slice(0, 3));
    await settle();
  });
  expect(sent).toHaveLength(1);

  lost = false;
  await act(async () => {
    uploads.retryUpload(1);
    await settle();
  });
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[0]!.id).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
});

it('gives each photo of a refused batch an id of its own', async () => {
  const { uploads, act } = await open();
  const ids: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => {
    ids.push(init.headers['X-Homewick-Request-Id']!);
    return Response.json({ error: 'validation', message: 'No' }, { status: 400 });
  });
  await act(async () => {
    uploads.enqueueUploads('a1', four.slice(0, 3));
    await settle();
  });
  expect(ids).toHaveLength(4);
  expect(new Set(ids).size).toBe(4);
});

it('sends a photo the server left out as a new request when it is tried again', async () => {
  const { uploads, act } = await open();
  const ids: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => {
    ids.push(init.headers['X-Homewick-Request-Id']!);
    return Response.json([{ width: 10, height: 10 }, { width: 10, height: 10 }], { status: 201 });
  });
  await act(async () => {
    uploads.enqueueUploads('a1', four.slice(0, 3));
    await settle();
  });
  await act(async () => {
    uploads.retryFailed('a1');
    await settle();
  });
  expect(ids).toHaveLength(2);
  expect(ids[1]).not.toBe(ids[0]);
});

it('holds a new version of the app back while photos are going up, and not once they have failed', async () => {
  const { uploads, act } = await open();
  const { workInHand } = await import('../../pwa/busy');
  expect(workInHand()).toBe(false);
  await act(async () => {
    uploads.enqueueUploads('a1', four.slice(0, 1));
    await settle();
  });
  expect(workInHand()).toBe(true);
  await act(async () => {
    requests[0]!.answer();
    await settle();
  });
  expect(workInHand()).toBe(false);

  vi.stubGlobal('fetch', async () => Response.json({ error: 'error', message: 'No room' }, { status: 507 }));
  await act(async () => {
    uploads.enqueueUploads('a1', four.slice(0, 1));
    await settle();
  });
  expect(workInHand()).toBe(false);
});
