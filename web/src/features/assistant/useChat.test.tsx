import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** An Ember conversation on screen belongs to one person. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), api: { get, post } }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiRequestError } from '../../lib/api';
import { setSessionOwner } from '../../lib/sessionOwner';
import { until } from '../../test/page';
import { behindOwnChange, noteAnswer } from '../../lib/freshness';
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

it('does not call a confirmed action a failure when only the answer was lost', async () => {
  const card = { id: 'p1', summary: 'Log £40, Groceries', tool: 'log_spending', expiresAt: '2099-01-01T00:00:00.000Z' };
  let open: (typeof card)[] | null = [card];
  get.mockImplementation(async () => {
    if (!open) throw new ApiRequestError(0, 'offline', 'Can’t reach Homewick');
    return open;
  });
  let chat!: ReturnType<typeof useChat>;
  function Page() {
    chat = useChat(null, () => undefined);
    return null;
  }
  await act(async () =>
    createRoot(page.container()).render(
      <QueryClientProvider client={new QueryClient()}>
        <Page />
      </QueryClientProvider>,
    ),
  );
  await until(act, () => chat.cards.length === 1);
  const lost = new ApiRequestError(0, 'offline', 'You’re offline. Nothing was changed.');
  const tap = () => act(async () => chat.confirm('p1'));

  // It never arrived: the card is still open.
  post.mockRejectedValueOnce(lost);
  await tap();
  expect(chat.cards[0]).toMatchObject({ state: 'waiting', message: expect.stringContaining('try again') });

  // It arrived, and the reply was lost.
  open = [];
  post.mockRejectedValueOnce(lost);
  await tap();
  expect(chat.cards[0]).toMatchObject({ state: 'unknown', canCheck: false, message: expect.stringContaining('may already have been done') });

  // Homewick cannot be reached to find out; asking again later settles it.
  open = null;
  post.mockRejectedValueOnce(new ApiRequestError(502, 'error', 'Bad gateway'));
  await tap();
  expect(chat.cards[0]).toMatchObject({ state: 'unknown', canCheck: true });
  open = [card];
  await act(async () => chat.check('p1'));
  expect(chat.cards[0]).toMatchObject({ state: 'waiting' });

  // A real refusal stays one.
  post.mockRejectedValueOnce(new ApiRequestError(410, 'expired', 'That has expired.'));
  await tap();
  expect(chat.cards[0]).toMatchObject({ state: 'failed', message: 'That has expired.' });
});

it('counts what Ember changes in a reply as a change made here', async () => {
  setSessionOwner('anna');
  get.mockResolvedValue([]);
  const events = [
    { type: 'start', conversationId: 'c9', userMessage: { id: 'm1', conversationId: 'c9', role: 'user', text: 'Add milk', actions: [], createdAt: '' } },
    { type: 'action', action: { kind: 'list', label: 'Added milk' } },
    { type: 'done', message: { id: 'm2', conversationId: 'c9', role: 'assistant', text: 'Done.', actions: [], createdAt: '' } },
  ];
  vi.stubGlobal('fetch', async () => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')));
  let chat!: ReturnType<typeof useChat>;
  function Page() {
    chat = useChat(null, () => undefined);
    return null;
  }
  await act(async () =>
    createRoot(page.container()).render(
      <QueryClientProvider client={new QueryClient()}>
        <Page />
      </QueryClientProvider>,
    ),
  );
  // A copy saved just now, after anything the tests above did.
  await new Promise((r) => setTimeout(r, 5));
  const savedAt = Date.now();
  await new Promise((r) => setTimeout(r, 5));
  noteAnswer('/api/lists', null);
  expect(behindOwnChange('/api/lists', savedAt)).toBe(false);
  await act(async () => chat.send('Add milk'));
  await until(act, () => chat.messages.length === 2);
  expect(behindOwnChange('/api/lists', savedAt)).toBe(true);
});
