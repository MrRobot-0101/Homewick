import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

/** "Mark all read" that fails after the person has signed out. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ buttons: {} as Record<string, () => void>, errors: 0 }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => undefined }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'anna' } }) }));
vi.mock('../../lib/hooks', () => ({ useMemberMap: () => new Map() }));
vi.mock('../../pwa', () => ({ setAppBadge: () => undefined, syncPushSubscription: async () => undefined }));
vi.mock('../../ui', () => ({
  Button: (p: { children: ReactNode; onClick(): void }) => ((seen.buttons[String(p.children)] = p.onClick), null),
  EmptyState: () => null,
  IconButton: () => null,
  LoadingBlock: () => null,
  Modal: (p: { footer: ReactNode }) => p.footer,
  toast: () => undefined,
  toastError: () => void (seen.errors += 1),
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setSessionOwner } from '../../lib/sessionOwner';
import { until } from '../../test/page';
import { notificationKeys } from './data';
import { NotificationBell } from './NotificationBell';

let fail: (() => void) | undefined;
beforeEach(() => {
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json({ count: 1 });
    await new Promise<void>((resolve) => (fail = resolve));
    return Response.json({ error: 'unauthenticated', message: 'Please sign in' }, { status: 401 });
  });
});
afterEach(() => vi.unstubAllGlobals());

it('does not put the last person’s notifications back once they have gone', async () => {
  setSessionOwner('anna');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(notificationKeys.unread, { count: 1 });
  client.setQueryData(notificationKeys.feed, [{ id: 'n1', title: 'Anna’s news', read: false }]);
  await act(async () =>
    createRoot(page.container()).render(
      <QueryClientProvider client={client}>
        <NotificationBell />
      </QueryClientProvider>,
    ),
  );
  await act(async () => seen.buttons['Mark all read']!());
  await until(act, () => fail !== undefined);

  await act(async () => {
    setSessionOwner(null);
    client.clear();
  });
  await act(async () => fail!());
  await until(act, () => client.isMutating() === 0);
  expect(client.getQueryData(notificationKeys.feed)).toBeUndefined();
});
