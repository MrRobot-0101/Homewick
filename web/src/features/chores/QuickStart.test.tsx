import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

/** Quick start when one of the chores could not be saved. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ sent: [] as string[], add: undefined as unknown as () => Promise<void> }));
vi.mock('./presets', () => ({ CHORE_PRESETS: [{ title: 'Bins', icon: '', points: 1, kind: 'weekly' }, { title: 'Dishes', icon: '', points: 1, kind: 'daily' }] }));
vi.mock('./ChoreCard', () => ({ PointsPill: () => null }));
vi.mock('./api', () => ({
  useCreateChore: () => ({
    // "Dishes" fails the first time.
    mutateAsync: async ({ title }: { title: string }) => {
      seen.sent.push(title);
      if (title === 'Dishes' && seen.sent.filter((t) => t === title).length === 1) throw new Error('no signal');
    },
  }),
}));
vi.mock('../../ui', () => ({
  Button: (p: { children: ReactNode; variant: string; onClick(): Promise<void> }) => (p.variant === 'primary' && (seen.add = p.onClick), null),
  Modal: (p: { footer: ReactNode; children: ReactNode }) => (
    <>
      {p.children}
      {p.footer}
    </>
  ),
  toast: () => undefined,
  toastError: () => undefined,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QuickStart } from './QuickStart';

beforeEach(() => vi.stubGlobal('navigator', { userAgent: 'test' }));
afterEach(() => vi.unstubAllGlobals());

it('sends only the ones that failed when pressed again', async () => {
  await act(async () => createRoot(page.container()).render(<QuickStart existing={[]} today="2026-12-07" onClose={() => undefined} />));
  for (const preset of page.allPropsOf<{ onClick(): void }>('button')) await act(async () => preset.onClick());
  await act(async () => seen.add());
  expect(seen.sent).toEqual(['Bins', 'Dishes']);
  await act(async () => seen.add());
  expect(seen.sent).toEqual(['Bins', 'Dishes', 'Dishes']);
});
