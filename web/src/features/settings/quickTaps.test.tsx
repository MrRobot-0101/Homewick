import { describe, expect, it, vi } from 'vitest';
import type { DisplaySettings, HouseholdSettings } from '@homewick/shared';

/** Settings → Wall display: two changes in quick succession, with the answer to the first arriving in between. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({
  saved: [] as { display: Partial<DisplaySettings> }[],
  /** Each box and drop-down on screen, by its place, as last drawn. */
  boxes: [] as { checked: boolean; onChange: (on: boolean) => void }[],
  selects: [] as { value: string; onChange: (e: { target: { value: string } }) => void }[],
}));
const lists = vi.hoisted(() => ['a', 'b', 'c'].map((id) => ({ id, name: id, icon: '', openCount: 0, archived: false })));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ setQueryData: () => undefined, invalidateQueries: () => undefined }),
  useQuery: () => ({ data: lists, isLoading: false, isError: false }),
}));
vi.mock('../../lib/hooks', () => ({
  useSettings: () => undefined,
  useSettingsQuery: () => ({ data: undefined }),
  // No answer comes back, so each save is still on its way.
  useUpdateSettings: () => ({ mutate: (patch: { display: Partial<DisplaySettings> }) => seen.saved.push(patch) }),
}));
vi.mock('../../lib/licence', () => ({ PlusNotice: () => null, useFeature: () => ({ access: 'full' }) }));
vi.mock('../display/time', () => ({ useClock: () => '2026-03-02', dayAt: () => '', addDaysIso: () => '2027-03-02' }));
vi.mock('./home/data', () => ({ useHolidays: () => ({ data: [] }) }));
vi.mock('./WallLayouts', () => ({ useDisplayLayouts: () => ({ data: [{ id: 'l1', name: 'Morning' }], isLoading: false, isError: false }) }));
vi.mock('./components', () => ({ AutosaveStatus: () => null, ErrorNote: () => null, Notice: () => null, Panel: ({ children }: { children: unknown }) => children }));
vi.mock('./SettingsSection', () => ({ SettingsSection: ({ children }: { children: unknown }) => children }));
vi.mock('../../ui', async (original) => ({
  ...(await original<object>()),
  Checkbox: (p: (typeof seen.boxes)[number]) => (seen.boxes.push(p), null),
  Field: ({ children }: { children: unknown }) => children,
  Select: (p: (typeof seen.selects)[number]) => (seen.selects.push(p), null),
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { DayLayoutsPanel } from './DayLayouts';
import { PinnedListsPanel } from './DisplaySection';

describe('quick changes on the wall display settings', () => {
  it('keeps every pinned list that was ticked', async () => {
    const root = createRoot(page.container());
    const draw = (pinnedListIds: string[]) => act(async () => root.render(<PinnedListsPanel display={{ pinnedListIds, panels: ['lists'] } as unknown as DisplaySettings} />));
    const tick = (i: number) => act(async () => seen.boxes.slice(-3)[i]!.onChange(true));

    await draw([]);
    await tick(0);
    await tick(1);
    // The answer to the first save: it does not know about the second tick yet.
    await draw(['a']);
    expect(seen.boxes.slice(-3).map((b) => b.checked)).toEqual([true, true, false]);
    await tick(2);
    expect(seen.saved.at(-1)!.display.pinnedListIds).toEqual(['a', 'b', 'c']);
    await act(async () => root.unmount());
  });

  it('keeps every kind of day that was given a layout', async () => {
    const root = createRoot(page.container());
    const saved: Partial<DisplaySettings>[] = [];
    const settings = (dayLayouts: object) => ({ country: 'GB', timezone: 'Europe/London', schoolHolidays: [], display: { dayLayouts } }) as unknown as HouseholdSettings;
    const draw = (dayLayouts: object, state: 'idle' | 'saving') => act(async () => root.render(<DayLayoutsPanel settings={settings(dayLayouts)} save={(d) => saved.push(d)} state={state} />));
    const choose = (i: number) => act(async () => seen.selects.slice(-3)[i]!.onChange({ target: { value: 'l1' } }));

    await draw({}, 'idle');
    await choose(0);
    await draw({}, 'saving');
    await choose(1);
    expect(saved.at(-1)!.dayLayouts).toEqual({ school: 'l1', weekend: 'l1' });
    await act(async () => root.unmount());
  });
});
