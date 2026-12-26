import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** What the add bar makes of a typed line and of a tapped suggestion. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const added = vi.hoisted(() => [] as string[]);
vi.mock('./data', () => ({
  addOrRevive: (_list: unknown, text: string) => (added.push(text), text),
  useSuggestions: () => ({ data: ['Cheese, grated'], isPlaceholderData: false }),
}));
vi.mock('../../ui', () => ({ toast: () => undefined }));

import { act, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import type { ListWithItems } from '@homewick/shared';
import { until } from '../../test/page';
import { AddBar } from './AddBar';

beforeEach(() => vi.stubGlobal('navigator', { userAgent: 'test' }));
afterEach(() => vi.unstubAllGlobals());

const list = { id: 'l1', name: 'Shopping', type: 'shopping', items: [] } as unknown as ListWithItems;
type Input = { onFocus(): void; onChange(e: unknown): void };
const input = () => page.propsOf<Input>('input');
const type = (value: string) => act(async () => input().onChange({ target: { value } }));

it('adds a tapped suggestion as one thing, and splits only what was typed', async () => {
  await act(async () => createRoot(page.container()).render(<AddBar list={list} meId="anna" onAdded={() => undefined} />));
  await act(async () => input().onFocus());
  await type('chee');
  await until(act, () => page.allPropsOf('li').length > 0);
  await act(async () => page.propsOf<{ onClick(): void }>('li').onClick());
  expect(added).toEqual(['Cheese, grated']);

  await type('milk, bread');
  await act(async () => page.propsOf<{ onSubmit(e: FormEvent): void }>('form').onSubmit({ preventDefault: () => undefined } as FormEvent));
  expect(added).toEqual(['Cheese, grated', 'milk', 'bread']);
});
