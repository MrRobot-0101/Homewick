import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** An Ember conversation on screen belongs to one person. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const get = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), api: { get } }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setSessionOwner } from '../../lib/sessionOwner';
import { until } from '../../test/page';
import { useChat } from './useChat';

beforeEach(() => vi.stubGlobal('navigator', { userAgent: 'test' }));
afterEach(() => vi.unstubAllGlobals());

it('is cleared when somebody else signs in without the page leaving the screen', async () => {
  setSessionOwner('anna');
  let mine = true;
  get.mockImplementation(async (url: string) => {
    if (url.endsWith('/pending')) return [];
    if (!mine) throw new Error('That conversation couldn’t be found');
    return { id: 'c1', messages: [{ id: 'm1', conversationId: 'c1', role: 'user', text: 'What did I ask about the surprise?', actions: [], createdAt: '' }] };
  });
  let chat!: ReturnType<typeof useChat>;
  function Page() {
    chat = useChat('c1', () => undefined);
    return null;
  }
  const qc = new QueryClient();
  await act(async () =>
    createRoot(page.container()).render(
      <QueryClientProvider client={qc}>
        <Page />
      </QueryClientProvider>,
    ),
  );
  await until(act, () => chat.messages.length === 1);

  mine = false;
  qc.clear();
  await act(async () => setSessionOwner('ben'));
  expect(chat.messages).toEqual([]);
});
