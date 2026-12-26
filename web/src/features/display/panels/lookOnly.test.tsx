import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import type { ChoreOccurrence, ListWithItems, PetsToday, SmartHomeSummary } from '@homewick/shared';

/** A wall display set to look only shows things without offering to change them. */

const page = await vi.hoisted(async () => (await import('../../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ lookOnly: true, asked: [] as string[], posted: [] as unknown[] }));
vi.mock('../../../lib/hooks', async (original) => ({
  ...(await original<typeof import('../../../lib/hooks')>()),
  useSettings: () => ({ display: { lookOnly: seen.lookOnly } }),
  useMembers: () => [],
  useTimeFormatter: () => () => '',
}));
vi.mock('@tanstack/react-query', async (original) => ({ ...(await original<typeof import('@tanstack/react-query')>()), useQueryClient: () => ({ invalidateQueries: async () => undefined }) }));
vi.mock('../data', () => ({
  useChoreToggle: () => ({ mutate: () => undefined }),
  useListItemToggle: () => ({ mutate: () => undefined }),
  usePetTick: () => ({ mutate: () => undefined }),
  useDisplaySmartControls: () => ({ data: { status: { connected: true }, lights: [{ id: 'hall', name: 'Hall', on: false, available: true, canControl: true }], scenes: [] } }),
}));
vi.mock('../../auth/StepUpDialog', () => ({ useStepUp: () => ({ dialog: null, run: async (opts: { title: string }) => void seen.asked.push(opts.title) }) }));
vi.mock('../../../lib/api', async (original) => ({ ...(await original<object>()), api: { post: async (...args: unknown[]) => void seen.posted.push(args) } }));
vi.mock('../fit', () => ({
  useFitSteps: () => ({ ref: () => undefined, step: 0 }),
  FitList: ({ items, children }: { items: { id: string }[]; children: (item: never) => ReactNode }) => items.map((i) => <div key={i.id}>{children(i as never)}</div>),
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ChoresPanel } from './Chores';
import { ListsPanel } from './Lists';
import { PetsPanel } from './Pets';
import { HomePanel } from './Home';

const chores = [{ id: 'c', title: 'Tidy room', icon: '🧹', assigneeId: null, done: false }] as unknown as ChoreOccurrence[];
const lists = [{ id: 'l', name: 'Shopping', type: 'shopping', icon: '', items: [{ id: 'i', text: 'Milk', quantity: '', done: false }] }] as unknown as ListWithItems[];
const pets = {
  date: '2026-12-07',
  pets: [],
  feeds: [{ mealId: 'm', date: '2026-12-07', petId: 'p', petName: 'Bramble', petEmoji: '🐕', name: 'Breakfast', time: '07:30', state: 'due', canMark: true }],
  walks: [],
  doses: [{ medicationId: 'd', date: '2026-12-07', time: '08:00', petId: 'p', petName: 'Bramble', petEmoji: '🐕', name: 'Tablet', state: 'due', canMark: true, givenBy: null }],
} as unknown as PetsToday;
const buttons = (node: ReactNode) => [...renderToStaticMarkup(node).matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]*>/g, '').replace(/^🧹/, ''));

beforeEach(() => {
  seen.lookOnly = true;
  seen.asked = [];
  seen.posted = [];
});

describe('chores, lists and pets on a look-only display', () => {
  it('have nothing to press, apart from a dose of medicine, which takes a PIN', () => {
    expect(buttons(<ChoresPanel day="2026-12-07" chores={chores} />)).toEqual([]);
    expect(buttons(<ListsPanel lists={lists} wide={false} />)).toEqual([]);
    expect(buttons(<PetsPanel day="2026-12-07" data={pets} />)).toEqual(['Tablet']);
    expect(renderToStaticMarkup(<ListsPanel lists={lists} wide={false} />)).toContain('Milk');
  });

  it('are pressed as usual on a display that may tick', () => {
    seen.lookOnly = false;
    expect(buttons(<ChoresPanel day="2026-12-07" chores={chores} />)).toEqual(['Tidy room']);
    expect(buttons(<ListsPanel lists={lists} wide={false} />)).toEqual(['Milk']);
    expect(buttons(<PetsPanel day="2026-12-07" data={pets} />)).toHaveLength(2);
  });
});

describe('a light on a look-only display', () => {
  const summary = { connected: true, headline: 'All quiet', open: [], appliances: [], controls: true } as unknown as SmartHomeSummary;
  const tap = async () => {
    await act(async () => createRoot(page.container()).render(<HomePanel summary={summary} />));
    await act(async () => page.propsOf<{ onClick(): void }>('button').onClick());
  };

  it('asks who is there first', async () => {
    await tap();
    expect(seen.asked).toEqual(['Turn on “Hall”']);
    expect(seen.posted).toEqual([]);
  });

  it('switches straight away on a display that may tick', async () => {
    seen.lookOnly = false;
    await tap();
    expect(seen.asked).toEqual([]);
    expect(seen.posted).toEqual([['/api/smarthome/lights/hall', { on: true }]]);
  });
});
