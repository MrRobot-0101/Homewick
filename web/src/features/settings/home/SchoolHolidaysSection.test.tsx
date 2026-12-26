import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SchoolHoliday } from '@homewick/shared';

/** Changing a school holiday while the list changes underneath. */

const page = await vi.hoisted(async () => (await import('../../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ toasts: [] as string[] }));

vi.mock('react-router-dom', () => ({ Link: () => null }));
vi.mock('../../../lib/auth', () => ({ useAuth: () => ({ isAdmin: true }) }));
vi.mock('../SettingsSection', () => ({ SettingsSection: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('./parts', () => {
  const Plain = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Panel: Plain, SectionStack: Plain, ReadOnlyNote: Plain, Meta: Plain, DateBadge: () => null, QueryError: () => null };
});
vi.mock('../../../ui', () => {
  const Plain = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Modal: Plain,
    Field: Plain,
    Button: () => null,
    EmptyState: () => null,
    LoadingBlock: () => null,
    TextInput: () => null,
    confirmDialog: async () => true,
    toast: (message: string) => void seen.toasts.push(message),
    toastError: () => undefined,
  };
});

const october: SchoolHoliday = { name: 'October half term', start: '2099-10-25', end: '2099-10-29' };
const february: SchoolHoliday = { name: 'February half term', start: '2099-02-15', end: '2099-02-19' };
const easter: SchoolHoliday = { name: 'Easter holidays', start: '2099-04-03', end: '2099-04-17' };

let sent: SchoolHoliday[][];
let answer: number;

beforeEach(() => {
  sent = [];
  answer = 200;
  seen.toasts = [];
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', async (url: string, init: { method: string; body?: string }) => {
    if (url.startsWith('/api/holidays')) return Response.json([]);
    if (init.method === 'GET') return Response.json({ schoolHolidays: [easter, october] });
    const body = JSON.parse(init.body!) as { schoolHolidays: SchoolHoliday[] };
    sent.push(body.schoolHolidays);
    return Response.json(answer === 200 ? body : { error: 'error', message: 'Not saved' }, { status: answer });
  });
});
afterEach(() => vi.unstubAllGlobals());

async function openEaster() {
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { SchoolHolidaysSection } = await import('./SchoolHolidaysSection');
  const qc = new QueryClient();
  await act(async () => {
    createRoot(page.container()).render(
      <QueryClientProvider client={qc}>
        <SchoolHolidaysSection />
      </QueryClientProvider>,
    );
  });
  const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));
  await settle();
  type Props = { 'aria-label'?: string; onClick?: () => void; onSubmit?: (e: unknown) => void };
  await act(async () => page.allPropsOf<Props>('button').filter((p) => p?.['aria-label'] === 'Edit Easter holidays').at(-1)!.onClick!());
  const save = async () => {
    await act(async () => page.propsOf<Props>('form').onSubmit!({ preventDefault: () => undefined }));
    await settle();
  };
  return { act, qc, settle, save };
}

it('changes the holiday that was opened, wherever it is in the list by then', async () => {
  const { act, qc, settle, save } = await openEaster();
  // Someone else adds one that sorts before it.
  await act(async () => void qc.setQueryData(['settings'], { schoolHolidays: [february, easter, october] }));
  await settle();
  await save();
  expect(sent.at(-1)).toEqual([february, easter, october]);
});

it('keeps the dialog when the save fails, and says so when the holiday has gone', async () => {
  const { act, qc, settle, save } = await openEaster();
  answer = 500;
  await save();
  answer = 200;
  await act(async () => void qc.setQueryData(['settings'], { schoolHolidays: [october] }));
  await settle();
  // The dialog is still there to press Save in.
  await save();
  expect(seen.toasts.at(-1)).toContain('changed or removed');
  expect(sent).toHaveLength(1);
});
