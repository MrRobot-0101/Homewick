import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** A saved copy must not put back what a change made here has replaced. */

let asked: (string | undefined)[];
/** When the copy the next plain read gets was saved. */
let savedAt: number;

beforeEach(() => {
  vi.resetModules();
  asked = [];
  savedAt = Date.now() - 60_000;
  vi.stubGlobal('fetch', async (_url: string, init: { method: string; headers: Record<string, string> }) => {
    if (init.method !== 'GET') return Response.json({ ok: true });
    const wait = init.headers['X-Homewick-Wait-For-Server'];
    asked.push(wait);
    if (wait) return Response.json(['from the server']);
    return Response.json(['from the copy'], { headers: { 'X-Homewick-Saved-At': String(savedAt) } });
  });
});
afterEach(() => vi.unstubAllGlobals());

it('waits for the server when the copy is older than a change accepted here', async () => {
  const { api } = await import('./api');
  expect(await api.get('/api/lists')).toEqual(['from the copy']);
  await api.patch('/api/lists/l1/items/i1', { done: true });
  expect(await api.get('/api/lists')).toEqual(['from the server']);
  expect(asked).toEqual([undefined, undefined, '1']);
});

it('takes the copy for a page not read yet, after background reports, and when it was saved after the change', async () => {
  const { api } = await import('./api');
  await api.post('/api/lists/l1/items', { text: 'Milk' });
  expect(await api.get('/api/events')).toEqual(['from the copy']);
  await api.post('/api/location', {});
  savedAt = Date.now() + 1_000;
  expect(await api.get('/api/events')).toEqual(['from the copy']);
  expect(asked).toEqual([undefined, undefined]);
});

it('does not wait for the server over a change that cannot show in that read', async () => {
  const { api } = await import('./api');
  await api.get('/api/lists');
  await api.get('/api/agenda');
  await api.post('/api/chores/c1/complete', { date: '2026-12-26' });
  asked = [];
  expect(await api.get('/api/lists')).toEqual(['from the copy']);
  expect(await api.get('/api/agenda')).toEqual(['from the server']);
  // A change elsewhere may show anywhere.
  await api.patch('/api/settings', {});
  expect(await api.get('/api/lists')).toEqual(['from the server']);
});

it('takes only Homewick’s own “no” as a reason to take an answer off the screen', async () => {
  const { ApiRequestError, readFailed } = await import('./api');
  const after = (status: number, code: string, ...held: unknown[]) => readFailed({ isError: true, data: held.length ? held[0] : [], error: new ApiRequestError(status, code, '') });
  expect(after(0, 'offline')).toBe(false);
  expect(after(500, 'internal')).toBe(false);
  expect(after(404, 'error')).toBe(false); // a proxy's own page
  expect(after(403, 'forbidden')).toBe(true);
  expect(after(404, 'not_found')).toBe(true);
  expect(after(0, 'offline', undefined)).toBe(true);
});
