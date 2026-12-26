import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import type { DisplayLink } from '@homewick/shared';

type Mutation = { mutationFn: () => Promise<unknown> };
const seen = vi.hoisted(() => ({ mutations: [] as unknown[], patch: vi.fn() }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({}),
  useQuery: () => ({ data: undefined }),
  useMutation: (options: unknown) => (seen.mutations.push(options), { mutate: () => undefined, isPending: false }),
}));
vi.mock('../../lib/hooks', () => ({ useSettings: () => undefined, useSettingsQuery: () => ({ data: undefined }), useUpdateSettings: () => ({}) }));
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), api: { patch: seen.patch } }));
vi.mock('../../shell/areas', async (original) => ({ ...(await original<object>()), useModuleEnabled: () => () => true }));
vi.mock('../auth/ParentPin', () => ({ withParentPinIfAsked: (_o: unknown, run: () => unknown) => run() }));
vi.mock('../../ui', async (original) => ({ ...(await original<object>()), Modal: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('./DayLayouts', async (original) => ({ ...(await original<object>()), LayoutChoice: () => null }));
vi.mock('./PalettePicker', () => ({ PalettePicker: () => null }));
vi.mock('./SeasonalPanel', async (original) => ({ ...(await original<object>()), SeasonModeSelect: () => null, SeasonMovementSwitch: () => null }));

import { renderToStaticMarkup } from 'react-dom/server';
import { changedSetup, DisplayConfigDialog } from './DisplaySection';

const link = { id: 'd1', name: 'Hall', config: { panels: null, layoutId: null, pinnedListIds: null, areas: null, place: 'hallway', allowTicks: true, allowStepUp: true, palette: null, theme: null } } as unknown as DisplayLink;

it('saving sends only what was changed since the dialog opened', async () => {
  renderToStaticMarkup(<DisplayConfigDialog link={link} household={[]} onClose={() => undefined} />);
  await (seen.mutations.at(-1) as Mutation).mutationFn();
  // Nothing was touched, so nothing set meanwhile elsewhere is put back.
  expect(seen.patch).toHaveBeenCalledWith('/api/auth/display-links/d1', {});
});

it('sends a changed switch on its own, and areas with place', () => {
  const opened = { areas: null, place: 'hallway' as const, allowTicks: true, allowStepUp: true };
  expect(changedSetup(opened, { ...opened, allowStepUp: false })).toEqual({ allowStepUp: false });
  expect(changedSetup(opened, { ...opened, areas: ['chores'], place: null })).toEqual({ areas: ['chores'], place: null });
});
