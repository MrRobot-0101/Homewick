import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { SmartAccess, SmartHomeSetup, SmartHomeStatus } from '@homewick/shared';

/** Quick changes on the smart home set-up and access pages. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
type Box = { checked: boolean; disabled?: boolean; onChange(on: boolean): void };
type Pick = { value: string; disabled?: boolean; onChange(e: { target: { value: string } }): void };
const seen = vi.hoisted(() => ({ selects: {} as Record<string, unknown>, boxes: {} as Record<string, unknown>, label: '' }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => undefined }));
vi.mock('../../ui', async (original) => ({
  ...(await original<typeof import('../../ui')>()),
  Card: ({ children }: { children: ReactNode }) => children,
  Field: ({ label, children }: { label: string; children: ReactNode }) => ((seen.label = label), children),
  Select: (p: object) => ((seen.selects[seen.label] = p), null),
  Checkbox: (p: { label: { props: { children: ReactNode[] } } }) => ((seen.boxes[String(p.label.props.children[0])] = p), null),
  Button: () => null,
  toast: () => undefined,
  toastError: () => undefined,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PermissionsCard as AccessPermissions } from './Access';
import { ConnectStep, HistoryCard, PermissionsCard } from './Setup';
import { setSessionOwner } from '../../lib/sessionOwner';
import { useLightCommand, usePatchThing } from './api';

let sent: unknown[];
beforeEach(() => {
  sent = [];
  vi.stubGlobal('navigator', { userAgent: 'test' });
  // Nothing is answered: these are about what happens while a change is on its way.
  vi.stubGlobal('fetch', (_path: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Promise(() => undefined);
  });
});
afterEach(() => vi.unstubAllGlobals());

const render = (node: ReactNode) => act(async () => createRoot(page.container()).render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
const select = (label: string) => seen.selects[label] as Pick;
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));
const permissions = { children: 'lights', display: 'lights_scenes' } as const;

describe('who may control things', () => {
  for (const [name, node] of [
    ['the set-up page', <PermissionsCard key="s" setup={{ permissions } as unknown as SmartHomeSetup} />],
    ['the access page', <AccessPermissions key="a" access={{ permissions } as unknown as SmartAccess} />],
  ] as const) {
    it(`sends only the one changed, and waits before the next, on ${name}`, async () => {
      await render(node);
      await act(async () => select('Children may control').onChange({ target: { value: 'none' } }));
      await settle();
      expect(sent).toEqual([{ children: 'none' }]);
      expect(select('Children may control')).toMatchObject({ value: 'none', disabled: true });
      expect(select('Wall displays may').disabled).toBe(true);
    });
  }
});

describe('how long readings are kept', () => {
  it('takes one change at a time, so a second tick keeps the first', async () => {
    const setup = { history: { hours: 48, longerDays: 30, longer: ['a'] }, historyCandidates: ['a', 'b', 'c'].map((id) => ({ id, name: id })) };
    await render(<HistoryCard setup={setup as unknown as SmartHomeSetup} />);
    const box = (name: string) => seen.boxes[name] as Box;
    await act(async () => box('b').onChange(true));
    await settle();
    expect(sent).toEqual([{ hours: 48, longerDays: 30, longer: ['a', 'b'] }]);
    expect(box('b')).toMatchObject({ checked: true, disabled: true });
    expect(box('c').disabled).toBe(true);
  });
});

describe('a change that fails after someone else has signed in', () => {
  const view = { lights: [{ id: 'hall', name: 'Hall', on: false, brightness: null, dimmable: false }] };
  const setup = { rooms: [], unassigned: [{ id: 'hall', included: false }] };

  for (const [name, key, value, useChange, vars] of [
    ['dashboard', ['smarthome', 'view'], view, useLightCommand, { id: 'hall', command: { on: true } }],
    ['set-up page', ['smarthome', 'setup'], setup, usePatchThing, { id: 'hall', patch: { included: true } }],
  ] as const) {
    it(`does not put the last person’s ${name} back`, async () => {
      let answer: (res: Response) => void = () => undefined;
      vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (answer = resolve)));
      setSessionOwner('anna');
      const client = new QueryClient();
      client.setQueryData(key, value);
      let change: (v: never) => void = () => undefined;
      function Tap() {
        change = useChange().mutate as (v: never) => void;
        return null;
      }
      await act(async () => createRoot(page.container()).render(<QueryClientProvider client={client}><Tap /></QueryClientProvider>));
      await act(async () => change(vars as never));
      await settle();
      setSessionOwner(null);
      client.clear();
      setSessionOwner('ben');
      await act(async () => answer(Response.json({ error: 'refused', message: 'Home Assistant could not do that' }, { status: 502 })));
      await settle();
      expect(client.getQueryData(key)).toBeUndefined();
      setSessionOwner(null);
    });
  }
});

describe('the warning about the saved address', () => {
  const status = { configured: true, connected: true, houseName: null, problem: null, address: 'http://ha.example.org:8123' };
  const html = (extra: object) =>
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <ConnectStep status={{ ...status, ...extra } as unknown as SmartHomeStatus} onConnected={() => undefined} />
      </QueryClientProvider>,
    );

  it('shows the server’s words on the connect step, and nothing when there are none', () => {
    expect(html({ addressWarning: 'Use the https:// address instead.' })).toContain('Use the https:// address instead.');
    expect(html({})).not.toContain('sh-banner');
  });
});

describe('an address typed without http or https', () => {
  type Input = { name?: string; value: string; placeholder?: string; onChange(e: { target: { value: string } }): void };
  const input = (name: string) => page.allPropsOf<Input>('input').filter((p) => p.name === name).at(-1)!;
  const type = (name: string, value: string) => act(async () => input(name).onChange({ target: { value } }));
  const saved = { configured: true, connected: true, houseName: null, problem: null, address: 'https://ha.example.org' };

  it('counts as the saved https one', async () => {
    await render(<ConnectStep status={saved as unknown as SmartHomeStatus} onConnected={() => undefined} />);
    await type('ha-address', 'ha.example.org');
    expect(input('ha-token').placeholder).toContain('(saved)');
    await type('ha-address', 'other.example.org');
    expect(input('ha-token').placeholder).toBe('Paste the token here');
  });

  it('is shown as the server saved it once connected', async () => {
    vi.stubGlobal('fetch', async () => Response.json(saved));
    await render(<ConnectStep status={{ configured: false, connected: false } as unknown as SmartHomeStatus} onConnected={() => undefined} />);
    await type('ha-address', 'ha.example.org');
    await type('ha-token', 'made-up-token');
    await act(async () => void page.propsOf<{ onSubmit(e: unknown): void }>('form').onSubmit({ preventDefault: () => undefined }));
    await settle();
    expect(input('ha-address').value).toBe('https://ha.example.org');
  });
});
