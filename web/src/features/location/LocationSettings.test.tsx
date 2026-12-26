import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { LocationPrefs } from '@homewick/shared';

/** Turning sharing on, and choosing who sees it, when answers are slow. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({
  share: undefined as unknown as (on: boolean) => Promise<void>,
  chips: {} as Record<string, { selected?: boolean; onClick(): void }>,
  buttons: {} as Record<string, () => void>,
  position: [] as ((pos: unknown) => void)[],
  toasts: [] as string[],
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'anna' }, isAdmin: false }) }));
vi.mock('../../lib/hooks', () => ({
  useMembers: () => ['anna', 'bea', 'cal', 'dee'].map((id) => ({ id, name: id, color: '' })),
  useMemberMap: () => new Map(),
}));
vi.mock('./device', async (original) => ({
  ...(await original<typeof import('./device')>()),
  currentPosition: () => new Promise((resolve) => seen.position.push(resolve)),
  useDevicePermission: () => 'granted',
  isNativeShell: () => false,
}));
vi.mock('react-router-dom', () => ({ Link: () => null }));
vi.mock('../../ui', () => ({
  Avatar: () => null,
  Button: (p: { children: ReactNode; onClick(): void }) => ((seen.buttons[String(p.children)] = p.onClick), null),
  Chip: (p: { children: string; selected?: boolean; onClick(): void }) => ((seen.chips[p.children] = p), null),
  Field: () => null,
  LoadingBlock: () => null,
  SegmentedControl: () => null,
  Select: () => null,
  Switch: (p: { label: string; onChange(on: boolean): Promise<void> }) => (p.label === 'Share my location' && (seen.share = p.onChange), null),
  toast: (message: string) => void seen.toasts.push(message),
  toastError: () => undefined,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setSessionOwner } from '../../lib/sessionOwner';
import { until } from '../../test/page';
import { SharingPanel } from './LocationSettings';
import { DEFAULT_PREFS, keys } from './data';

let sent: { path: string; body: Record<string, unknown> }[];
/** Answers to changes of the settings are held until a test lets them go. */
let waiting: (() => void)[];
let stored: LocationPrefs;
/** What the server answers a position with. */
let kept: (body: Record<string, unknown>) => unknown;

beforeEach(() => {
  sent = [];
  waiting = [];
  seen.position.length = 0;
  seen.toasts.length = 0;
  kept = () => null;
  setSessionOwner('anna');
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json(path === '/api/location/prefs' ? stored : []);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    sent.push({ path, body });
    if (path === '/api/location') return Response.json({ location: kept(body) });
    const chosen = body.chosen as { id: string; on: boolean } | undefined;
    if (chosen) stored = { ...stored, shareWithMemberIds: stored.shareWithMemberIds!.filter((id) => id !== chosen.id).concat(chosen.on ? [chosen.id] : []) };
    const answer = stored;
    await new Promise<void>((resolve) => waiting.push(resolve));
    return Response.json(answer);
  });
});
afterEach(() => vi.unstubAllGlobals());

async function open(prefs: Partial<LocationPrefs> = {}) {
  stored = { ...DEFAULT_PREFS, ...prefs };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(keys.prefs, stored);
  await act(async () =>
    createRoot(page.container()).render(
      <QueryClientProvider client={client}>
        <SharingPanel />
      </QueryClientProvider>,
    ),
  );
  const chosen = () => client.getQueryData<LocationPrefs>(keys.prefs)!.shareWithMemberIds;
  return { chosen };
}
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));
const answer = async () => {
  await until(act, () => waiting.length > 0);
  waiting.shift()!();
  await settle();
};
const here = { coords: { latitude: 51.5, longitude: -2.5, accuracy: 10 }, timestamp: Date.now() };
const found = (pos = here) => act(async () => (seen.position.shift()!(pos), await new Promise((r) => setTimeout(r, 20))));

describe('“Share my location” while the device is still working out where it is', () => {
  it('turns sharing on for the person who tapped it', async () => {
    await open();
    await act(async () => void seen.share(true));
    await found();
    await answer();
    expect(sent).toEqual([
      { path: '/api/location/prefs', body: { sharing: true, forMember: 'anna' } },
      { path: '/api/location', body: expect.objectContaining({ latitude: 51.5, forMember: 'anna' }) },
    ]);
  });

  it('does nothing once they have signed out and someone else is here', async () => {
    await open();
    await act(async () => void seen.share(true));
    await act(async () => setSessionOwner(null));
    await act(async () => setSessionOwner('bea'));
    await found();
    expect(sent).toEqual([]);
  });

  it('sends no position for “Update now” after someone else has signed in', async () => {
    await open({ sharing: true, state: 'on' });
    await act(async () => void seen.buttons['Update now']!());
    await act(async () => setSessionOwner('bea'));
    await found();
    expect(sent).toEqual([]);
  });
});

describe('a position the server would not keep', () => {
  const rough = { ...here, coords: { ...here.coords, accuracy: 5_000 } };

  it('is not sent or called updated when the device only knows roughly where it is', async () => {
    await open({ sharing: true, state: 'on' });
    await act(async () => void seen.buttons['Update now']!());
    await found(rough);
    expect(sent).toEqual([]);
    expect(seen.toasts).toEqual([expect.stringContaining('Turn on precise location')]);
  });

  it('says so when sharing is switched on with a rough position', async () => {
    await open();
    await act(async () => void seen.share(true));
    await found(rough);
    await answer();
    expect(sent.map((s) => s.path)).toEqual(['/api/location/prefs']);
    expect(seen.toasts).toEqual([expect.stringMatching(/^Sharing is on\. .*was not saved/)]);
  });

  it('is not called updated when the server kept nothing', async () => {
    await open({ sharing: true, state: 'on' });
    await act(async () => void seen.buttons['Update now']!());
    await found();
    expect(seen.toasts).toEqual(['Your position was not saved. Try again in a moment.']);
  });

  const update = async (answer: (body: Record<string, unknown>) => unknown) => {
    kept = answer;
    await open({ sharing: true, state: 'on' });
    await act(async () => void seen.buttons['Update now']!());
    await found();
    return seen.toasts;
  };
  const at = (body: Record<string, unknown>, plusMs: number) => new Date(Date.parse(body.recordedAt as string) + plusMs).toISOString();

  it('is not called updated when the server kept a later one instead', async () => {
    expect(await update((b) => ({ latitude: 51.4, longitude: -2.4, recordedAt: at(b, 180_000) }))).toEqual(['Your position was not saved. Try again in a moment.']);
  });

  it('is not called updated when the server answered with an earlier one', async () => {
    expect(await update((b) => ({ latitude: 51.4, longitude: -2.4, recordedAt: at(b, -3_600_000) }))).toEqual(['Your position was not saved. Try again in a moment.']);
  });

  it('is called updated when the server kept it', async () => {
    expect(await update((b) => ({ latitude: b.latitude, longitude: b.longitude, recordedAt: b.recordedAt }))).toEqual(['Location updated']);
  });

  it('is called updated when the server brought a time ahead of its own back to it', async () => {
    expect(await update((b) => ({ latitude: b.latitude, longitude: b.longitude, recordedAt: at(b, -300_000) }))).toEqual(['Location updated']);
  });
});

describe('quick taps on the chosen people', () => {
  it('send one person at a time, in order, and never bring one back', async () => {
    const panel = await open({ sharing: true, state: 'on', shareWith: 'chosen', shareWithMemberIds: ['bea', 'cal', 'dee'] });
    await act(async () => seen.chips.bea!.onClick());
    await settle();
    await act(async () => seen.chips.cal!.onClick());
    await settle();
    expect(sent.map((s) => s.body.chosen)).toEqual([{ id: 'bea', on: false }]);
    expect(panel.chosen()).toEqual(['dee']);
    await answer();
    // The first answer still lists cal: it does not put cal back on the screen.
    expect(panel.chosen()).toEqual(['dee']);
    await act(async () => seen.chips.dee!.onClick());
    await answer();
    await answer();
    expect(sent.map((s) => s.body)).toEqual(['bea', 'cal', 'dee'].map((id) => ({ shareWith: 'chosen', chosen: { id, on: false }, forMember: 'anna' })));
    expect(panel.chosen()).toEqual([]);
  });
});
