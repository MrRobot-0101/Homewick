import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** Today left open overnight. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useMealsToday, useNextTrip } from './areas';

let asked: string[];
beforeEach(() => {
  asked = [];
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', async (path: string) => (asked.push(path), Response.json({})));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Cards() {
  useMealsToday();
  useNextTrip();
  return null;
}

it('asks again for tonight’s dinner and the next trip without being told to', async () => {
  const client = new QueryClient();
  const root = createRoot(page.container());
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Cards />
      </QueryClientProvider>,
    ),
  );
  await act(async () => void (await vi.advanceTimersByTimeAsync(5 * 60_000 + 100)));
  expect(asked.filter((p) => p === '/api/meals/today')).toHaveLength(2);
  expect(asked.filter((p) => p === '/api/trips/next')).toHaveLength(2);
  await act(async () => root.unmount());
  client.clear();
});
