import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

/** Which past days of the week view still offer a tick. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ adult: false, previous: undefined as unknown as () => void, offered: new Set<string>(), offline: false, problem: false }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'sam' }, isAdult: seen.adult }) }));
vi.mock('../../lib/hooks', () => ({ useMembers: () => [], useMemberMap: () => new Map(), useSettings: () => ({ weekStartsOn: 1 }) }));
vi.mock('../../ui', () => ({
  Avatar: () => null,
  Button: () => null,
  IconButton: (p: { label: string; children: ReactNode; onClick(): void }) => (p.label === 'Previous week' && (seen.previous = p.onClick), null),
  LoadingBlock: () => null,
}));
vi.mock('./ChoreCard', () => ({
  Burst: () => null,
  PointsPill: () => null,
  TickButton: (p: { occ: { date: string }; canTick: boolean }) => (p.canTick && seen.offered.add(p.occ.date), null),
}));
vi.mock('./LoadError', () => ({ LoadError: () => ((seen.problem = true), null) }));
vi.mock('./ticker', () => ({ useChoreTicker: () => ({ canTick: () => true, isCelebrating: () => false, toggle: () => undefined, chooser: null }) }));
vi.mock('./api', () => ({
  // One chore left undone on every day asked about.
  useSchedule: (from: string) => ({
    isPending: false,
    isError: seen.offline,
    error: seen.offline ? new Error('Can’t reach Homewick') : null,
    data: Array.from({ length: 7 }, (_, i) => new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10)).map((date) => ({ id: date, choreId: 'c', title: 'Bins', icon: '', points: 1, date, assigneeId: null, done: false })),
  }),
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { WeekView } from './WeekView';

beforeEach(() => vi.stubGlobal('navigator', { userAgent: 'test' }));
afterEach(() => vi.unstubAllGlobals());

async function lastWeek(adult: boolean) {
  seen.adult = adult;
  await act(async () => createRoot(page.container()).render(<WeekView today="2026-12-26" />));
  seen.offered.clear();
  await act(async () => seen.previous());
  return [...seen.offered].sort();
}

it('offers no tick for days too far back to change', async () => {
  expect(await lastWeek(false)).toEqual(['2026-12-19', '2026-12-20']);
  expect(await lastWeek(true)).toHaveLength(7);
});

it('keeps the rota on screen when a later read cannot be made', async () => {
  seen.offline = true;
  expect(await lastWeek(true)).toHaveLength(7);
  expect(seen.problem).toBe(false);
});
