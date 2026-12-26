import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The page an invite or PIN reset link opens, when the link cannot be checked just now. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ code: 'abc123', get: vi.fn(), forget: vi.fn(), buttons: [] as string[], press: {} as Record<string, () => void>, logout: vi.fn(), said: vi.fn() }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => undefined }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: null, refresh: async () => undefined, logout: seen.logout, status: { householdName: 'The Pines', device: {} } }) }));
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), api: { get: seen.get } }));
vi.mock('../../lib/joinCode', () => ({ readJoinCode: () => seen.code, forgetJoinCode: seen.forget }));
vi.mock('../demo', () => ({ DemoBadge: () => null, SimulatedTag: () => null }));
vi.mock('../weatherLocation/LocationPicker', () => ({ LocationPicker: () => null }));
vi.mock('../../ui', () => ({
  Avatar: () => null,
  Button: ({ children, onClick }: { children: string; onClick?: () => void }) => (seen.buttons.push(children), onClick && (seen.press[children] = onClick), null),
  ColorPicker: () => null,
  EmojiPicker: () => null,
  Field: () => null,
  LoadingBlock: () => null,
  Logo: () => null,
  TextInput: () => null,
  confirmDialog: async () => false,
  toast: () => undefined,
  toastError: seen.said,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiRequestError } from '../../lib/api';
import { until } from '../../test/page';
import { JoinPage, PinUpdatePage, SetPinPage } from './AuthPages';

const invite = { householdName: 'The Pines', kind: 'invite', pin: 'optional', childPinsRequired: false, member: null, newRole: 'child' };
const title = () => (page.document.body ? page.propsOf<{ children: string }>('h1').children : '');

beforeEach(() => {
  seen.code = 'abc123';
  seen.buttons.length = 0;
  seen.get.mockReset();
  seen.forget.mockReset();
});
afterEach(() => vi.clearAllTimers());

async function open() {
  const client = new QueryClient();
  const root = createRoot(page.container());
  seen.buttons.length = 0;
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <JoinPage />
      </QueryClientProvider>,
    ),
  );
  await until(act, () => seen.buttons.length > 0);
  return { client, root };
}

describe('an invite link that cannot be checked', () => {
  it.each([
    ['there is no signal', new TypeError('Failed to fetch')],
    ['Homewick is restarting', new ApiRequestError(502, 'error', 'Bad gateway')],
    ['there have been too many requests', new ApiRequestError(429, 'too_many_requests', 'Slow down')],
  ])('is kept and can be tried again when %s', async (_what, error) => {
    seen.get.mockRejectedValue(error);
    const { root } = await open();
    expect(title()).toBe('Can’t reach Homewick');
    expect(seen.buttons).toContain('Try again');
    expect(seen.forget).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it.each([
    ['invite_expired', 'This link has expired'],
    ['invite_used', 'This link has already been used'],
  ])('says so when the server answers %s', async (code, said) => {
    seen.get.mockRejectedValue(new ApiRequestError(410, code, 'Gone'));
    const { root } = await open();
    expect(title()).toBe(said);
    expect(seen.buttons).not.toContain('Try again');
    await act(async () => root.unmount());
  });

  it('keeps the form when a later check fails', async () => {
    seen.get.mockResolvedValue(invite);
    const { client, root } = await open();
    expect(title()).toBe('Join The Pines');
    seen.get.mockRejectedValue(new TypeError('Failed to fetch'));
    await act(() => client.refetchQueries());
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(title()).toBe('Join The Pines');
    await act(async () => root.unmount());
  });

  it('asks for the link to be opened again after a reload has lost the code', async () => {
    seen.code = '';
    const { root } = await open();
    expect(title()).toBe('Open your link again');
    expect(seen.get).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });
});

describe('“Sign out instead” when Homewick cannot be reached', () => {
  it.each([
    ['Set your PIN', SetPinPage],
    ['Please update your PIN', PinUpdatePage],
  ])('says so on “%s”', async (_title, Page) => {
    const offline = new ApiRequestError(0, 'offline', 'You’re offline. Nothing was changed.');
    seen.logout.mockReset().mockRejectedValue(offline);
    seen.said.mockReset();
    const root = createRoot(page.container());
    await act(async () => root.render(<Page />));
    await act(async () => seen.press['Sign out instead']!());
    expect(seen.said).toHaveBeenCalledWith(offline);
    await act(async () => root.unmount());
  });
});
