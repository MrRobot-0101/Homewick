import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useEffect, type ReactNode } from 'react';

/** A later read that fails leaves the medicines already on screen, and what is being typed. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({
  add: undefined as unknown as () => void,
  editorOpen: false,
  problem: false,
  refused: false,
  cards: 0,
}));
vi.mock('react-router-dom', () => ({ useParams: () => ({ memberId: 'sam' }), Link: () => null }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'anna' } }) }));
vi.mock('../../lib/hooks', () => ({ useMemberMap: () => new Map(), useTimeFormatter: () => () => '' }));
vi.mock('../../ui', () => ({
  Page: (p: { actions?: ReactNode; children: ReactNode }) => [p.actions, p.children],
  Button: (p: { children: ReactNode; onClick?(): void }) => (p.children === 'Add a medicine' && (seen.add = p.onClick!), null),
  Card: ({ children }: { children: ReactNode }) => children,
  EmptyState: (p: { title: string }) => (p.title === 'Nothing to show' && (seen.refused = true), null),
  Avatar: () => null,
  Field: () => null,
  IconButton: () => null,
  LoadingBlock: () => null,
  Modal: () => null,
  SectionTitle: () => null,
  TextInput: () => null,
  toast: () => undefined,
}));
vi.mock('../pets/parts', () => ({ BackLink: () => null, LoadError: () => ((seen.problem = true), null), Pill: () => null }));
vi.mock('./Editor', () => ({
  MedicineEditor: () => {
    useEffect(() => {
      seen.editorOpen = true;
      return () => void (seen.editorOpen = false);
    }, []);
    return null;
  },
}));
vi.mock('./parts', () => ({ limitsText: () => null, MedicineNote: () => null, usePeopleWords: () => ({ isMe: () => false, whose: () => '', nameOf: () => '' }), useScheduleText: () => () => '' }));
vi.mock('./Settings', () => ({ SettingsCard: () => ((seen.cards += 1), null) }));
vi.mock('./doses', () => ({ useLogDose: () => ({}) }));
vi.mock('./TodayList', () => ({ PersonToday: () => ((seen.cards += 1), null) }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { until } from '../../test/page';
import { PersonPage } from './PersonPage';
import { TodayPage } from './TodayPage';

let answer: () => Response;
beforeEach(() => {
  seen.editorOpen = seen.problem = seen.refused = false;
  seen.cards = 0;
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', async () => answer());
});
afterEach(() => vi.unstubAllGlobals());

const noConnection = () => {
  throw new TypeError('Failed to fetch');
};

async function open(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, networkMode: 'always' } } });
  await act(async () => createRoot(page.container()).render(<QueryClientProvider client={client}>{node}</QueryClientProvider>));
  const failed = () => client.getQueryCache().getAll().every((q) => q.state.status === 'error');
  const readAgain = async () => {
    await act(async () => void (await client.refetchQueries()));
    await act(() => new Promise((r) => setTimeout(r, 20)));
  };
  return { readAgain, failed };
}

it('keeps a person’s medicines and the open form when the next read cannot be made', async () => {
  answer = () => Response.json({ memberId: 'sam', canManage: true, medicines: [] });
  const shown = await open(<PersonPage />);
  await until(act, () => seen.cards > 0);
  await act(async () => seen.add());
  expect(seen.editorOpen).toBe(true);

  answer = noConnection;
  await shown.readAgain();
  expect(shown.failed()).toBe(true);
  expect(seen.editorOpen).toBe(true);
  expect(seen.problem).toBe(false);

  // Homewick saying they are no longer shared does take them off the screen.
  answer = () => Response.json({ error: 'not_found', message: 'Not found' }, { status: 404 });
  await shown.readAgain();
  expect(seen.editorOpen).toBe(false);
  expect(seen.refused).toBe(true);
});

it('keeps today’s doses on screen when the next read cannot be made', async () => {
  answer = () => Response.json({ outstanding: 1, people: [{ memberId: 'sam', medicines: [], doses: [] }] });
  const shown = await open(<TodayPage />);
  await until(act, () => seen.cards > 0);

  answer = noConnection;
  await shown.readAgain();
  expect(shown.failed()).toBe(true);
  expect(seen.problem).toBe(false);
});
