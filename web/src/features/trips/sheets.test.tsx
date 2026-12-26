import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect, type FormEvent, type ReactNode } from 'react';
import type { TripDetail } from '@homewick/shared';

/** The sheets for ideas and the plan: which days they offer, and what happens around an empty list. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({
  press: {} as Record<string, () => void>,
  inputs: [] as { type?: string; onChange(e: { target: { value: string } }): void }[],
  selects: 0,
  sheets: { open: 0, started: 0 },
  toasts: [] as string[],
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'me' }, isAdult: true }) }));
vi.mock('../../lib/licence', () => ({
  PlusBadge: () => null,
  PlusButton: () => null,
  PlusLock: ({ children }: { children: (locked: boolean) => ReactNode }) => children(false),
  usePlusLocked: () => false,
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => undefined }));
vi.mock('./parts', () => ({ People: () => null, Pill: () => null, DayEntry: () => null }));
vi.mock('../../ui', () => ({
  Modal: ({ children }: { children: ReactNode }) => {
    useEffect(() => {
      seen.sheets.open++;
      seen.sheets.started++;
      return () => void seen.sheets.open--;
    }, []);
    return children;
  },
  Button: (p: { children?: ReactNode; onClick?: () => void }) => ((seen.press[[p.children].flat().filter((c) => typeof c === 'string').join('').trim()] = p.onClick!), null),
  IconButton: () => null,
  EmptyState: ({ action }: { action: ReactNode }) => action,
  Field: ({ children }: { children: ReactNode }) => children,
  TextInput: (p: (typeof seen.inputs)[number]) => (seen.inputs.push(p), null),
  TextArea: () => null,
  Select: () => (seen.selects++, null),
  confirmDialog: async () => true,
  toast: (message: string) => void seen.toasts.push(message),
  toastError: () => undefined,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { until } from '../../test/page';
import { useTrip } from './api';
import { IdeasTab } from './IdeasTab';
import { ItineraryTab } from './ItineraryTab';

const idea = { id: 'i1', title: 'Boat trip', hearts: [], createdAt: '2026-05-01T00:00:00Z', cost: null, plannedDate: null, planItemId: null, url: '', notes: '', createdBy: 'me' };
const day = (date: string, dayNumber: number | null) => ({ date, dayNumber, entries: [] });
const trip = (over: object) => ({ id: 't1', startDate: null, endDate: null, phase: 'idea', localToday: null, ideas: [], itinerary: [], planItems: [], ...over }) as unknown as TripDetail;

let server: TripDetail;
beforeEach(() => {
  seen.press = {};
  seen.inputs = [];
  seen.selects = 0;
  seen.sheets = { open: 0, started: 0 };
  seen.toasts = [];
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
    if (init.method === 'POST') server = { ...server, ideas: [idea] } as unknown as TripDetail;
    return Response.json(server);
  });
});
afterEach(() => vi.unstubAllGlobals());

async function show(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(page.container());
  const render = (next: ReactNode) => act(async () => root.render(<QueryClientProvider client={client}>{next}</QueryClientProvider>));
  await render(node);
  return render;
}
const press = (label: string) => act(async () => seen.press[label]!());

describe('the first idea for a trip', () => {
  it('closes its sheet and says it was added', async () => {
    server = trip({});
    function Page() {
      const q = useTrip('t1');
      return q.data ? <IdeasTab trip={q.data} /> : null;
    }
    await show(<Page />);
    await until(act, () => Boolean(seen.press['Add an idea']));
    await press('Add an idea');
    await act(async () => seen.inputs[0]!.onChange({ target: { value: 'Zoo' } }));
    await act(async () => page.propsOf<{ onSubmit(e: FormEvent): void }>('form').onSubmit({ preventDefault: () => undefined } as FormEvent));
    await until(act, () => seen.toasts.length > 0);
    expect(seen.toasts).toEqual(['Idea added']);
    expect(seen.sheets).toEqual({ open: 0, started: 1 });
  });
});

describe('an empty plan', () => {
  it('opens the sheet from “Add something”, and keeps the same one when the plan gets its first entry', async () => {
    const render = await show(<ItineraryTab trip={trip({})} />);
    await press('Add something');
    expect(seen.sheets).toEqual({ open: 1, started: 1 });
    await render(<ItineraryTab trip={trip({ itinerary: [day('2027-06-03', null)] })} />);
    expect(seen.sheets).toEqual({ open: 1, started: 1 });
  });
});

describe('picking a day', () => {
  const used = [day('2027-06-03', null)];

  it('asks for a date when the plan does not list every day of the trip', async () => {
    for (const over of [{ itinerary: used }, { startDate: '2027-01-01', endDate: '2027-12-31', itinerary: [day('2027-06-03', 154)] }]) {
      for (const [tab, button] of [
        [<IdeasTab trip={trip({ ...over, ideas: [idea] })} />, 'Add to plan'],
        [<ItineraryTab trip={trip(over)} />, 'Add to the plan'],
      ] as const) {
        await show(tab);
        seen.inputs = [];
        await press(button);
        expect(seen.selects, button).toBe(0);
        expect(seen.inputs.some((i) => i.type === 'date'), button).toBe(true);
      }
    }
  });

  it('offers the list when it does', async () => {
    await show(<IdeasTab trip={trip({ startDate: '2027-06-03', endDate: '2027-06-04', itinerary: [day('2027-06-03', 1), day('2027-06-04', 2)], ideas: [idea] })} />);
    seen.inputs = [];
    await press('Add to plan');
    expect(seen.selects).toBeGreaterThan(0);
    expect(seen.inputs.some((i) => i.type === 'date')).toBe(false);
  });
});
