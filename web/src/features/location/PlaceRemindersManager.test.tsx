import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { PlaceReminder } from '@homewick/shared';

/** Changing a place reminder. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ buttons: {} as Record<string, () => void>, toasts: [] as string[] }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'anna' }, isAdult: true }) }));
vi.mock('../../lib/hooks', () => ({ useMembers: () => [], useMemberMap: () => new Map() }));
vi.mock('../../lib/licence', () => ({
  PlusButton: (p: { children: ReactNode; onClick(): void }) => ((seen.buttons[String(p.children)] = p.onClick), null),
  PlusNotice: () => null,
}));
vi.mock('../../ui', () => ({
  Button: () => null,
  Chip: () => null,
  EmptyState: () => null,
  Field: () => null,
  IconButton: (p: { label: string; onClick(): void }) => ((seen.buttons[p.label] = p.onClick), null),
  LoadingBlock: () => null,
  Modal: ({ footer }: { footer: ReactNode }) => footer,
  SegmentedControl: () => null,
  Select: () => null,
  Switch: () => null,
  TextInput: () => null,
  confirmDialog: async () => false,
  toast: (message: string) => void seen.toasts.push(message),
  toastError: () => undefined,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setSessionOwner } from '../../lib/sessionOwner';
import { until } from '../../test/page';
import { PlaceRemindersManager } from './PlaceRemindersManager';
import { keys, useUpdatePlaceReminder } from './data';

const reminder = (patch: Partial<PlaceReminder>) =>
  ({ id: 'r', memberId: 'anna', placeId: 'town', trigger: 'arrive', text: 'Return the books', listId: null, repeat: false, active: false, lastFiredAt: '2026-12-01T10:00:00.000Z', ...patch }) as PlaceReminder;

let sent: Record<string, unknown>[];
let answer: (res: Response) => void;
beforeEach(() => {
  sent = [];
  seen.toasts.length = 0;
  setSessionOwner('anna');
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', (_path: string, init: RequestInit) => {
    if (init.method === 'GET') return Promise.resolve(Response.json([]));
    sent.push(JSON.parse(String(init.body)));
    return new Promise<Response>((resolve) => (answer = resolve));
  });
});

async function saveAsItStands(r: PlaceReminder) {
  // What is set here stays as it is while the page is open.
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(keys.reminders, [r]);
  client.setQueryData(keys.places, [{ id: 'town', name: 'Town', icon: '' }]);
  client.setQueryData(keys.lists, []);
  await act(async () => createRoot(page.container()).render(<QueryClientProvider client={client}><PlaceRemindersManager /></QueryClientProvider>));
  await act(async () => seen.buttons['Edit reminder: Return the books']!());
  await act(async () => seen.buttons.Save!());
  await act(async () => answer(Response.json(r)));
  await until(act, () => seen.toasts.length > 0);
}

describe('saving a place reminder', () => {
  it('switches a used one-time reminder on again, and says so', async () => {
    await saveAsItStands(reminder({}));
    expect(sent).toMatchObject([{ active: true }]);
    expect(seen.toasts).toEqual(['Reminder updated and switched on again']);
  });

  it('leaves one that was switched off by hand, or that repeats, as it is', async () => {
    for (const r of [reminder({ lastFiredAt: null }), reminder({ repeat: true })]) {
      sent.length = 0;
      seen.toasts.length = 0;
      await saveAsItStands(r);
      expect(sent[0]).not.toHaveProperty('active');
      expect(seen.toasts).toEqual(['Reminder updated']);
    }
  });

  it('does not put the last person’s list back when it fails after someone else has signed in', async () => {
    const client = new QueryClient();
    client.setQueryData(keys.reminders, [reminder({})]);
    let change: ReturnType<typeof useUpdatePlaceReminder>['mutate'] = () => undefined;
    function Tap() {
      change = useUpdatePlaceReminder().mutate;
      return null;
    }
    await act(async () => createRoot(page.container()).render(<QueryClientProvider client={client}><Tap /></QueryClientProvider>));
    await act(async () => change({ id: 'r', patch: { active: true } }));
    await until(act, () => sent.length > 0);
    setSessionOwner(null);
    client.clear();
    setSessionOwner('ben');
    await act(async () => answer(Response.json({ error: 'refused', message: 'No' }, { status: 500 })));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(client.getQueryData(keys.reminders)).toBeUndefined();
  });
});
