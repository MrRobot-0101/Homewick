import { createElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { DiscoverPrefs } from '@homewick/shared';
import { useSavePrefs } from './data';
import { hideBatch } from './format';

afterEach(() => vi.unstubAllGlobals());

it('limits both hide and undo to the IDs named by the action', () => {
  const items = Array.from({ length: 101 }, (_, i) => ({ id: String(i) }));
  const ids = items.slice(0, 100).map((l) => l.id);
  expect(hideBatch(items.slice(0, 100))).toEqual({ ids, label: 'Hide all 100' });
  expect(hideBatch(items)).toEqual({ ids, label: 'Hide first 100' });
});

it('shows each tapped town at once and saves them one after another', async () => {
  const key = ['discover', 'local', 'prefs'];
  const replies: (() => void)[] = [];
  const sent: string[][] = [];
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
    const { areas } = JSON.parse(String(init.body)) as { areas: string[] };
    sent.push(areas);
    await new Promise<void>((resolve) => replies.push(resolve));
    return new Response(JSON.stringify({ areas }), { status: 200 });
  });
  const client = new QueryClient();
  client.setQueryData(key, { areas: [] });
  let save!: ReturnType<typeof useSavePrefs>;
  function Probe() {
    save = useSavePrefs();
    return null;
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)));
  const shown = () => client.getQueryData<DiscoverPrefs>(key)!.areas;
  // What a chip does: the next list is built from what is on screen.
  const tap = (town: string) => void save.mutateAsync({ areas: [...shown(), town] });

  tap('Larkmoor');
  await vi.waitFor(() => expect(shown()).toEqual(['Larkmoor']));
  tap('Brookfield');
  await vi.waitFor(() => expect(shown()).toEqual(['Larkmoor', 'Brookfield']));
  expect(sent).toEqual([['Larkmoor']]);

  replies[0]!();
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  // The first reply does not undo the second choice.
  expect(shown()).toEqual(['Larkmoor', 'Brookfield']);
  replies[1]!();
  await vi.waitFor(() => expect(client.isMutating()).toBe(0));
  expect(sent[1]).toEqual(['Larkmoor', 'Brookfield']);
  expect(shown()).toEqual(['Larkmoor', 'Brookfield']);
});
