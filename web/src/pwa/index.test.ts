import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** When a new version of the app may take the page over. */

const page = await vi.hoisted(async () => (await import('../test/page')).standInPage());

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('PROD', true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('waits while there is work only this page holds, then takes over when the app is put away', async () => {
  const posted: unknown[] = [];
  const waiting = { state: 'installed', addEventListener: () => undefined, postMessage: (m: unknown) => posted.push(m) };
  const registration = { waiting, installing: null, addEventListener: () => undefined, update: async () => undefined };
  const workers = Object.assign(new EventTarget(), { controller: {}, register: async () => registration });
  vi.stubGlobal('navigator', { onLine: true, userAgent: 'test', serviceWorker: workers });
  Object.assign(page.document, { readyState: 'complete' });
  let sending = true;
  const { holdUpdatesWhile } = await import('./busy');
  holdUpdatesWhile(() => sending);
  const { registerServiceWorker } = await import('./index');
  const putAway = () => {
    Object.assign(page.document, { visibilityState: 'hidden' });
    (page.document as unknown as EventTarget).dispatchEvent(new Event('visibilitychange'));
  };

  registerServiceWorker();
  await new Promise((r) => setTimeout(r, 10));
  putAway();
  expect(posted).toEqual([]);

  sending = false;
  putAway();
  expect(posted).toEqual([{ type: 'SKIP_WAITING' }]);
});

it('asks for the new version once it has registered, when a part was missing before then', async () => {
  let updates = 0;
  let reloads = 0;
  const registration = { waiting: null, installing: null, addEventListener: () => undefined, update: async () => void (updates += 1) };
  const workers = Object.assign(new EventTarget(), { controller: {}, register: async () => registration });
  vi.stubGlobal('navigator', { onLine: true, userAgent: 'test', serviceWorker: workers });
  Object.assign(page.document, { readyState: 'loading', visibilityState: 'visible' });
  Object.assign(page.window.location, { reload: () => void (reloads += 1) });
  const { registerServiceWorker, moveToNewVersion } = await import('./index');

  registerServiceWorker();
  moveToNewVersion();
  // No plain reload at this point.
  expect(reloads).toBe(0);

  vi.useFakeTimers();
  page.window.dispatchEvent(new Event('load'));
  await vi.advanceTimersByTimeAsync(10);
  expect(updates).toBe(1);
  expect(reloads).toBe(0);
  vi.useRealTimers();
});
