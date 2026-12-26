import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';

/** A look that could not be saved does not stay on show. */

type Callbacks = { onSuccess?: (r?: unknown) => void; onError?: (err: unknown) => void };
type Save = { onMutate: (v: unknown) => unknown; onError: (err: unknown, v: unknown, ctx: unknown) => void };
const seen = vi.hoisted(() => ({ levels: { member: { palette: null, scheme: 'light' }, household: { palette: 'classic', scheme: 'light' } } as Record<string, unknown>, member: undefined as unknown, household: [] as unknown[], choose: undefined as undefined | ((v: string) => void), scope: undefined as undefined | ((v: string) => void) }));

vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ getQueryData: () => undefined, setQueryData: () => undefined, invalidateQueries: () => undefined }),
  useMutation: (options: unknown) => ((seen.member = options), { mutate: () => undefined, isPending: false }),
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'alex' }, isAdmin: true }) }));
vi.mock('../../lib/hooks', () => ({ useUpdateSettings: () => ({ mutate: (v: unknown, c: Callbacks) => seen.household.push({ v, c }) }) }));
vi.mock('../../lib/theme', () => ({
  INSTALL_DEFAULT: { palette: 'classic', scheme: 'system' },
  prefsQueryKey: () => ['prefs'],
  setDeviceChoice: () => undefined,
  setServerAppearance: (next: Record<string, unknown>) => Object.assign(seen.levels, next),
  getAppearance: () => seen.levels,
  useAppearance: () => ({ ...seen.levels, device: { palette: null, scheme: null }, palette: 'classic', scheme: 'light', paletteFrom: 'household', schemeFrom: 'member' }),
}));
vi.mock('../../ui', () => ({
  Button: () => null,
  toastError: () => undefined,
  SegmentedControl: ({ options, onChange }: { options: { value: string }[]; onChange: (v: string) => void }) => {
    if (options[0]!.value === 'system') seen.choose = onChange;
    else seen.scope = onChange;
    return null;
  },
}));
vi.mock('./SettingsSection', () => ({ SettingsSection: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('./components', () => ({ FormGroup: ({ children }: { children: ReactNode }) => <>{children}</>, Panel: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('./PalettePicker', () => ({ PalettePicker: () => null }));

import { renderToStaticMarkup } from 'react-dom/server';
import { AppearanceSection } from './AppearanceSection';

it('puts my own look back when it could not be saved', () => {
  renderToStaticMarkup(<AppearanceSection />);
  const save = seen.member as Save;
  const tried = { palette: null, scheme: 'dark' };
  const ctx = save.onMutate(tried);
  expect(seen.levels.member).toEqual(tried);
  save.onError(new Error('offline'), tried, ctx);
  expect(seen.levels.member).toEqual({ palette: null, scheme: 'light' });
});
