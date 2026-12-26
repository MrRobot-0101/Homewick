import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { MealSettings } from '@homewick/shared';

/** Saving from the kitchen screens when a second press or change comes before the first has finished. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ hints: [] as unknown[], type: undefined as unknown as (e: { target: { value: string } }) => void, save: undefined as unknown as () => void }));
vi.mock('../../ui', () => ({
  Modal: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => [children, footer],
  Field: ({ children, hint }: { children: ReactNode; hint?: ReactNode }) => (hint && seen.hints.push(hint), children),
  TextArea: (p: { placeholder?: string; onChange: typeof seen.type }) => ((seen.type ??= p.onChange), null),
  Button: (p: { variant?: string; onClick(): void }) => (p.variant === 'primary' && (seen.save = p.onClick), null),
  Chip: () => null,
  IconButton: () => null,
  Select: () => null,
  Switch: () => null,
  TextInput: () => null,
  toast: () => undefined,
  toastError: () => undefined,
}));
vi.mock('./parts', () => ({ CheckLabel: () => null, LABEL_CAVEAT: '', Pill: () => null, Stars: () => null, Stepper: () => null, WordList: () => null }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MutationObserver, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { mealSettingsSave } from './api';
import { PriceModal } from './PriceModal';
import { RecipeEditor } from './RecipeEditor';

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
let sent: { path: string; body: Record<string, unknown> }[];
beforeEach(() => {
  sent = [];
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json([]);
    sent.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    await wait(5);
    if (path.endsWith('parse-ingredients')) return Response.json([{ name: 'flour', quantity: 200, unit: 'g' }]);
    return Response.json({ id: 'r1', title: 'Pancakes', contains: [], detected: [], checked: true });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('saving a new recipe with lines still in the box', () => {
  it('makes one recipe, however often Save is pressed', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const root = createRoot(page.container());
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <RecipeEditor open onClose={() => undefined} initial={{ title: 'Pancakes' }} />
        </QueryClientProvider>,
      ),
    );
    await act(async () => seen.type({ target: { value: '200g flour' } }));
    await act(async () => {
      seen.save();
      seen.save();
      await wait(100);
    });
    expect(sent.filter((s) => s.path === '/api/meals/recipes')).toHaveLength(1);
    await act(async () => root.unmount());
  });
});

describe('saving a price for a pack or a bunch', () => {
  it('says what such a price is used for', async () => {
    const root = createRoot(page.container());
    for (const unit of ['pack', 'bunch']) {
      await act(async () =>
        root.render(
          <QueryClientProvider client={new QueryClient()}>
            <PriceModal target={{ name: 'bacon', unit }} onClose={() => undefined} />
          </QueryClientProvider>,
        ),
      );
    }
    expect(seen.hints).toContainEqual(expect.stringMatching(/asks for packs\. For other amounts.*rough guide/));
    expect(seen.hints).toContainEqual(expect.stringContaining('asks for bunches.'));
    await act(async () => root.unmount());
  });
});

describe('switching two meals on, one straight after the other', () => {
  it('makes the second change from the first, and sends them in turn', async () => {
    const client = new QueryClient();
    const key = ['meals', 'settings'];
    client.setQueryData(key, { slots: ['dinner'] } as MealSettings);
    const saver = new MutationObserver(client, mealSettingsSave(client));
    // As the switch does it: the list on screen, with one more.
    const switchOn = (slot: 'breakfast' | 'lunch') => saver.mutate({ slots: [...client.getQueryData<MealSettings>(key)!.slots, slot] });
    const first = switchOn('breakfast');
    await wait(1);
    const second = switchOn('lunch');
    await Promise.all([first, second]);
    expect(sent.map((s) => s.body.slots)).toEqual([['dinner', 'breakfast'], ['dinner', 'breakfast', 'lunch']]);
  });
});
