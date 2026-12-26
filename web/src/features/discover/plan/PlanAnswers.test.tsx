import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { Plan } from '@homewick/shared';

/** What a person types into a plan: the budget, where from, challenge ticks and their answer about how the day went. */

const page = await vi.hoisted(async () => (await import('../../../test/page')).standInPage());
interface Box { value: string; onChange(e: { target: { value: string } }): void }
const seen = vi.hoisted(() => ({}) as { input: Box; ticked: Box; select: Box | undefined; area: Box; error: unknown; toast: unknown; save: { onClick(): void } });
vi.mock('../../../ui', async (original) => ({
  ...(await original<typeof import('../../../ui')>()),
  Field: ({ children, error }: { children: ReactNode; error?: ReactNode }) => ((seen.error = error), children),
  TextInput: (props: Box & { placeholder?: string }) => ((seen.input = props), props.placeholder === 'Tick something off' && (seen.ticked = props), null),
  TextArea: (props: Box) => ((seen.area = props), null),
  Button: (props: typeof seen.save) => ((seen.save = props), null),
  MemberPicker: () => null,
  Select: (props: Box) => ((seen.select = props), null),
  Checkbox: () => null,
  toastError: (err: unknown) => void (seen.toast = err),
}));
vi.mock('../../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'me' }, isDisplay: false, role: 'adult' }) }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AreaPicker } from './AreaPicker';
import { Challenges } from './PlanHub';
import { BudgetField, ShortForm } from './PlanStart';
import { FeedbackPanel, PlanView } from './PlanView';
import { until } from '../../../test/page';

let sent: unknown[];
beforeEach(() => {
  sent = [];
  seen.error = undefined;
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ id: 'p1' });
  });
});
afterEach(() => vi.unstubAllGlobals());

const render = async (node: ReactNode) => {
  const root = createRoot(page.container());
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
};

describe('the budget box', () => {
  it('takes pence as they are typed, and never turns something unreadable into £0', async () => {
    const kept: (number | null)[] = [];
    await render(<BudgetField value={undefined} onChange={(p) => kept.push(p)} />);
    const type = (value: string) => act(async () => seen.input.onChange({ target: { value } }));
    for (const value of ['1', '12', '12.', '12.5', '12.50']) await type(value);
    expect(seen.input.value).toBe('12.50');
    expect(kept.at(-1)).toBe(1250);
    await type('12,50');
    expect(kept.at(-1)).toBe(1250);
    await type('£12');
    expect(kept.at(-1)).toBe(1200);
    const before = kept.length;
    await type('twelve');
    expect(kept).toHaveLength(before);
    expect(seen.input.value).toBe('twelve');
    expect(seen.error).toBeTruthy();
    await type('');
    expect(kept.at(-1)).toBeNull();
    expect(seen.error).toBeUndefined();
  });
});

describe('changing an answer about the day', () => {
  const plan = {
    id: 'p1', status: 'done',
    myFeedback: { outcome: 'went', verdict: 'would-return', reasons: [], memory: 'Ice creams on the front' },
  } as unknown as Plan;
  const change = () => act(async () => page.propsOf<{ onClick(): void }>('button').onClick());
  const save = () => act(async () => (seen.save.onClick(), await new Promise((r) => setTimeout(r, 20))));

  it('starts from what was saved before, and sends it back', async () => {
    await render(<FeedbackPanel plan={plan} />);
    await change();
    expect(seen.area.value).toBe('Ice creams on the front');
    await save();
    expect(sent).toEqual([{ outcome: 'went', verdict: 'would-return', reasons: [], memory: 'Ice creams on the front' }]);
  });

  it('clears the memory only when the person empties the box', async () => {
    await render(<FeedbackPanel plan={plan} />);
    await change();
    await act(async () => seen.area.onChange({ target: { value: '' } }));
    await save();
    expect(sent).toMatchObject([{ memory: '' }]);
  });
});

describe('where a plan starts from', () => {
  const answer = (areas: () => Response) =>
    vi.stubGlobal('fetch', async (path: string) =>
      path.startsWith('/api/trips') ? Response.json([{ id: 't1', destination: 'Nana’s caravan', phase: 'upcoming' }]) : areas(),
    );
  const pick = async (picked: unknown[]) => {
    seen.select = undefined;
    await render(<AreaPicker label="Starting from" value={null} allowTrips onChange={(o) => picked.push(o)} />);
    await until(act, () => !!seen.select);
    await act(async () => (await seen.select!.onChange({ target: { value: 't1' } })));
  };

  it('says so when a trip’s place is not found, or cannot be looked up', async () => {
    const picked: unknown[] = [];
    answer(() => Response.json([]));
    await pick(picked);
    expect(page.propsOf<{ className: string; children: string }>('p')).toMatchObject({ children: 'No match. Try a nearby town.' });
    seen.toast = undefined;
    answer(() => Response.json({ message: 'Too many searches' }, { status: 429 }));
    await pick(picked);
    expect(seen.toast).toBeTruthy();
    expect(picked).toEqual([]);
  });

  it('sends "back to home" and "usual way" as choices', async () => {
    const sent: unknown[] = [];
    const origin = { kind: 'area' as const, label: 'Truro', latitude: 50.26, longitude: -5.05, tripId: null };
    await render(<ShortForm value={{ origin, transport: 'cycle' }} onChange={(v) => sent.push(v)} />);
    await act(async () => page.propsOf<{ onClick(): void }>('button').onClick());
    await act(async () => seen.select!.onChange({ target: { value: '' } }));
    expect(sent).toMatchObject([{ origin: null }, { transport: null }]);
  });
});

describe('ticking off a challenge', () => {
  it('counts one tap while it is being saved', async () => {
    const forms: object[] = [];
    const make = page.document.createElement as (tag: string) => object;
    page.document.createElement = (tag: string) => {
      const node = make(tag);
      if (tag === 'form') forms.push(node);
      return node;
    };
    const posts: string[] = [];
    vi.stubGlobal('fetch', (path: string, init: RequestInit) => {
      if (init.method === 'POST') return (posts.push(path), new Promise(() => undefined));
      return Promise.resolve(Response.json([{ id: 'c1', title: 'Swim', scope: 'personal', progress: 0, target: 5, rule: '', entries: [], dismissed: false }]));
    });
    await render(<Challenges />);
    await until(act, () => forms.length === 2);
    const tickForm = () => {
      // The form to start a challenge is there first; the tick box comes with the challenges.
      const node = forms[1] as Record<string, unknown>;
      return node[Object.keys(node).find((k) => k.startsWith('__reactProps'))!] as { onSubmit(e: object): void };
    };
    await act(async () => seen.ticked.onChange({ target: { value: 'Swam 25 metres' } }));
    const tap = () => act(async () => (tickForm().onSubmit({ preventDefault: () => undefined }), await new Promise((r) => setTimeout(r, 20))));
    await tap();
    await tap();
    page.document.createElement = make;
    expect(posts).toEqual(['/api/discover/challenges/c1/entries']);
  });
});

describe('a finished mystery day out', () => {
  const stop = { id: 's2', kind: 'activity', title: 'Mystery stop', hidden: true, locked: false, start: '13:00', end: '14:00', checks: [], travelFromPrevious: null, town: null, category: null, details: {} };
  const option = { id: 'o1', title: 'A day', reason: '', leaveAt: '10:00', returnAt: '16:00', stops: [stop], checks: [], uncertainty: [], weather: null, rainyAlternative: null, money: { lines: [], confirmedMinor: 0, estimatedMinor: 0, unknown: [], withinBudget: null } };
  const page = (status: Plan['status']) => {
    const plan = {
      id: 'p1', version: 3, status, ownerId: 'me', sharedWith: [], title: 'Saturday: Mystery day out', assumptions: [], questions: [], options: [option], chosenOptionId: 'o1',
      noFit: null, votes: {}, calendar: { eventId: null, confirmedVersion: null, outOfDate: false }, canUndo: false, sources: [], feedbackOpen: false,
      request: { date: '2026-01-03', modes: ['mystery-day-out'], memberIds: ['me'], guests: { adults: 0, children: 0, childAges: [] }, budgetMinor: null, origin: { kind: 'home', label: 'Home' } },
    } as unknown as Plan;
    const client = new QueryClient();
    client.setQueryData(['discover', 'plan', 'p1'], plan);
    return renderToStaticMarkup(
      <QueryClientProvider client={client}><MemoryRouter initialEntries={['/p1']}><Routes><Route path="/:id" element={<PlanView />} /></Routes></MemoryRouter></QueryClientProvider>,
    );
  };

  it('can still be revealed, with nothing else to change', () => {
    for (const status of ['done', 'cancelled'] as const) {
      expect(page(status)).toContain('Reveal everything');
      expect(page(status)).not.toContain('Swap lunch');
    }
  });
});
