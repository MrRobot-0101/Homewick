import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HouseholdSettings } from '@homewick/shared';

/** The household form while someone else changes the household. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ type: undefined as undefined | ((e: unknown) => void) }));

vi.mock('../../lib/auth', () => ({ useAuth: () => ({ isAdmin: true, refresh: async () => undefined }) }));
vi.mock('../weatherLocation/LocationPicker', () => ({ LocationPicker: () => null }));
vi.mock('./SettingsSection', () => ({ SettingsSection: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('../../ui', () => {
  const Plain = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Field: Plain,
    Button: () => null,
    IconButton: () => null,
    LoadingBlock: () => null,
    SegmentedControl: () => null,
    Select: () => null,
    TextInput: (p: { value: string; maxLength: number; onChange: (e: unknown) => void }) => {
      if (p.maxLength === 60) seen.type = p.onChange;
      return null;
    },
    toast: () => undefined,
    toastError: () => undefined,
  };
});
vi.mock('./components', async (original) => {
  const Plain = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const real = await original<typeof import('./components')>();
  return { useDraft: real.useDraft, useReportUnsaved: () => undefined, Panel: Plain, FormGroup: Plain, SaveRow: () => null, AdminOnlyNotice: () => null, ErrorNote: () => null };
});

const before = { householdName: 'Oak House', postcode: '', timezone: 'Europe/London', units: 'metric', timeFormat: '24h', weekStartsOn: 1, bankHolidayRegion: 'england-and-wales', locationName: '', latitude: null, longitude: null } as unknown as HouseholdSettings;
let sent: unknown[];

beforeEach(() => {
  sent = [];
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', async (_url: string, init: { method: string; body?: string }) => {
    if (init.method === 'GET') return Response.json(before);
    sent.push(JSON.parse(init.body!));
    return Response.json(before);
  });
});
afterEach(() => vi.unstubAllGlobals());

it('saves a new name without putting back the time format someone else changed meanwhile', async () => {
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { HouseholdSection } = await import('./HouseholdSection');
  const qc = new QueryClient();
  await act(async () => {
    createRoot(page.container()).render(
      <QueryClientProvider client={qc}>
        <HouseholdSection />
      </QueryClientProvider>,
    );
  });
  const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));
  await settle();
  await act(async () => seen.type!({ target: { value: 'Elm House' } }));
  await act(async () => void qc.setQueryData(['settings'], { ...before, timeFormat: '12h' }));
  await settle();
  await act(async () => page.propsOf<{ onSubmit: (e: unknown) => void }>('form').onSubmit({ preventDefault: () => undefined }));
  await settle();
  expect(sent).toEqual([{ householdName: 'Elm House' }]);
});
