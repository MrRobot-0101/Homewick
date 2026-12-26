import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Ticking a dose off from a list that has been open since another day. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ answer: false, asked: [] as { title: string; body: string; confirmLabel: string }[], sent: [] as unknown[], press: undefined as undefined | (() => void), list: undefined as unknown }));

vi.mock('../../ui', () => ({
  Button: (p: { onClick?: () => void }) => ((seen.press = p.onClick), null),
  Field: () => null,
  IconButton: () => null,
  MemberPicker: () => null,
  Modal: () => null,
  SegmentedControl: () => null,
  TextArea: () => null,
  TextInput: () => null,
  confirmDialog: async (o: (typeof seen.asked)[number]) => (seen.asked.push(o), seen.answer),
  toast: () => undefined,
  toastError: () => undefined,
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ isAdult: true, isDisplay: false, me: { id: 'a' } }) }));
vi.mock('../../lib/hooks', () => ({ useSettings: () => ({ timezone: 'Europe/London', display: {} }), useTimeFormatter: () => () => '', useMemberMap: () => new Map(), useMembers: () => [] }));
vi.mock('./api', () => ({
  petsApi: { markGiven: (_id: string, body: unknown) => void seen.sent.push(body) },
  usePetsAction: () => ({ mutate: (go: () => void) => go(), isPending: false }),
  usePetsToday: () => ({ data: seen.list }),
  useFeedTick: () => ({ mutate: () => undefined }),
}));
vi.mock('../home/parts', () => ({ HomeCard: ({ children }: { children: unknown }) => children }));
vi.mock('../display/data', () => ({ usePetTick: () => ({ mutate: () => undefined, isPending: false }) }));
vi.mock('../display/fit', () => ({ useFitSteps: () => ({ ref: null, step: 0 }) }));
vi.mock('../display/kiosk', () => ({ showNotice: () => undefined }));
vi.mock('../display/panels/Panel', () => ({ Face: () => null, Panel: ({ children }: { children: unknown }) => children }));
vi.mock('../auth/StepUpDialog', () => ({
  useStepUp: () => ({ dialog: null, run: async (_o: unknown, go: (client: unknown) => unknown) => go({ post: async (_path: string, body: unknown) => (seen.sent.push(body), {}) }) }),
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PetsPanel } from '../display/panels/Pets';
import { PetsCard } from '../home/PetsCard';
import { useGiveDose, type GiveTarget } from './doses';
import { plusDays, todayIso } from './format';

const dose: GiveTarget = { medicationId: 'm1', name: 'Tablet', petName: 'Rex', time: '00:00', unit: '', doseQuantity: 1, askQuantity: false };

async function tick(date: string) {
  let give!: (target: GiveTarget) => void | Promise<void>;
  function Screen() {
    give = useGiveDose().give;
    return null;
  }
  const root = createRoot(page.container());
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Screen />
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    await give({ ...dose, date });
    await new Promise((r) => setTimeout(r, 10));
  });
  await act(async () => root.unmount());
}

describe('a dose on a list from another day', () => {
  beforeEach(() => {
    seen.answer = false;
    seen.asked = [];
    seen.sent = [];
  });
  const today = todayIso('Europe/London');

  it('is asked about first, and nothing is recorded after "No"', async () => {
    await tick(plusDays(today, -1));
    expect(seen.asked).toMatchObject([{ body: expect.stringContaining('Did Rex have Tablet yesterday at 00:00?'), confirmLabel: 'Yes, yesterday' }]);
    expect(seen.sent).toEqual([]);
  });

  it('is recorded for its own day after "Yes"', async () => {
    seen.answer = true;
    await tick(plusDays(today, -1));
    expect(seen.sent).toEqual([{ time: '00:00', date: plusDays(today, -1) }]);
  });

  it('is not asked about on today’s list', async () => {
    await tick(today);
    expect(seen.asked).toEqual([]);
    expect(seen.sent).toEqual([{ time: '00:00', date: today }]);
  });
});

describe('the home card left open since yesterday', () => {
  it('asks before it ticks yesterday’s dose', async () => {
    const yesterday = plusDays(todayIso('Europe/London'), -1);
    const row = { medicationId: 'm1', petName: 'Rex', petEmoji: '', name: 'Tablet', time: '00:00', date: yesterday, dose: '', instructions: '', state: 'due', canMark: true };
    seen.list = { date: yesterday, feeds: [], walks: [], doses: [row], appointments: [] };
    seen.answer = false;
    seen.asked = [];
    seen.sent = [];
    const root = createRoot(page.container());
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <PetsCard now={new Date()} />
        </QueryClientProvider>,
      ),
    );
    await act(async () => seen.press!());
    expect(seen.asked).toHaveLength(1);
    expect(seen.sent).toEqual([]);
    seen.answer = true;
    await act(async () => seen.press!());
    expect(seen.sent).toEqual([{ time: '00:00', date: yesterday }]);
    await act(async () => root.unmount());
  });
});

describe('the wall screen left showing yesterday', () => {
  it('asks before it takes a PIN for yesterday’s dose', async () => {
    const yesterday = plusDays(todayIso('Europe/London'), -1);
    const row = { medicationId: 'm1', petId: 'p1', petName: 'Rex', petEmoji: '', name: 'Tablet', time: '00:00', date: yesterday, state: 'due', canMark: true, givenBy: null, giverIds: [] };
    seen.answer = false;
    seen.asked = [];
    seen.sent = [];
    const root = createRoot(page.container());
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <PetsPanel day={yesterday} data={{ pets: [], feeds: [], walks: [], doses: [row] } as never} />
        </QueryClientProvider>,
      ),
    );
    const tap = () => act(async () => page.propsOf<{ onClick: () => void }>('button').onClick());
    await tap();
    expect(seen.asked).toHaveLength(1);
    expect(seen.sent).toEqual([]);
    seen.answer = true;
    await tap();
    expect(seen.sent).toEqual([{ time: '00:00', date: yesterday }]);
    await act(async () => root.unmount());
  });
});
