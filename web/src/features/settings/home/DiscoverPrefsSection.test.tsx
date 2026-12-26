import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** Saving the Discover interests and distance. */

const page = await vi.hoisted(async () => (await import('../../../test/page')).standInPage());

vi.mock('../../../lib/auth', () => ({ useAuth: () => ({ isAdmin: true }) }));
vi.mock('../SettingsSection', () => ({ SettingsSection: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('./parts', () => {
  const Plain = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Panel: Plain, SectionStack: Plain, ReadOnlyNote: Plain, QueryError: () => null };
});
vi.mock('../../../ui', () => ({ Button: () => null, LoadingBlock: () => null, TextInput: () => null, toast: () => undefined, toastError: () => undefined }));

let sent: { body: Record<string, unknown>; answer(): void }[];
let saved: Record<string, unknown>;

beforeEach(() => {
  sent = [];
  saved = { interests: [], searchRadiusKm: 40, units: 'metric', locationName: 'Home' };
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', (_url: string, init: { method: string; body?: string }) => {
    if (init.method === 'GET') return Promise.resolve(Response.json(saved));
    const body = JSON.parse(init.body!) as Record<string, unknown>;
    return new Promise<Response>((resolve) => sent.push({ body, answer: () => resolve(Response.json((saved = { ...saved, ...body }))) }));
  });
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { DiscoverPrefsSection } = await import('./DiscoverPrefsSection');
  const root = createRoot(page.container());
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <DiscoverPrefsSection />
      </QueryClientProvider>,
    );
  });
  const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));
  await settle();
  type Props = { 'aria-label'?: string; onClick?: () => void; onChange?: (e: unknown) => void; type?: string };
  const tap = (label: string) => act(async () => page.allPropsOf<Props>('button').filter((p) => p?.['aria-label'] === label).at(-1)!.onClick!());
  const slide = (km: number) => act(async () => page.propsOf<Props>('input').onChange!({ target: { value: String(km) } }));
  return { act, root, settle, tap, slide };
}

it('keeps every interest tapped while earlier saves are still on their way', async () => {
  const { act, settle, tap } = await open();
  await tap('Add Cinema');
  await tap('Add Walking');
  await act(async () => sent[0]!.answer());
  await settle();
  await tap('Add Swimming');
  await act(async () => sent[1]!.answer());
  await settle();
  expect(sent.at(-1)!.body).toEqual({ interests: ['Cinema', 'Walking', 'Swimming'] });
});

it('saves the distance when the page is left straight after moving the slider', async () => {
  const { act, root, settle, slide } = await open();
  await slide(15);
  expect(sent).toHaveLength(0);
  await act(async () => root.unmount());
  await settle();
  expect(sent.map((s) => s.body)).toEqual([{ searchRadiusKm: 15 }]);
});
