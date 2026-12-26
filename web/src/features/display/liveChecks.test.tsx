import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

// These tests need real hooks and timers but nothing drawn, so a bare stand-in for the page is enough.
// It has to exist before react-query loads, which otherwise takes this for a server and never checks again.
const page = vi.hoisted(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  const listeners = { addEventListener: () => undefined, removeEventListener: () => undefined };
  const document = { ...listeners, nodeType: 9, visibilityState: 'visible', activeElement: null, documentElement: { style: {} } };
  g.window = Object.assign(g.window ?? {}, { ...listeners, document, matchMedia: () => ({ ...listeners, matches: false }), HTMLIFrameElement: class {},
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: number) => clearTimeout(id) });
  g.document = document;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  return { container: { ...listeners, nodeType: 1, tagName: 'DIV', ownerDocument: document, textContent: '' } as unknown as Element };
});
const get = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), api: { get } }));

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { ApiRequestError } from '../../lib/api';
import { queryClient } from '../../lib/queryClient';
import { useRealtime } from '../../lib/realtime';
import { noteAnswer } from '../../lib/freshness';
import { useDisplayBins, useDisplayDinner, useDisplayEvents, useDisplayPets, useDisplayPhotos, useDisplaySettings } from './data';
import { calendarDelay, DisplayCtx } from './kiosk';
import { calendarOverdue } from './night';
import { useMinute } from './time';

const MIN = 60_000;

class FakeEventSource {
  static readonly CLOSED = 2;
  static last: FakeEventSource;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeEventSource.last = this;
  }
  close(): void {
    this.readyState = FakeEventSource.CLOSED;
  }
}

function Board() {
  useRealtime(true);
  useDisplaySettings(true);
  useDisplayBins(true);
  useDisplayPhotos(true);
  useDisplayEvents('2026-06-15', true);
  return null;
}

/** How many times each address has been asked for since the last look. */
function asked() {
  const count = (part: string) => get.mock.calls.filter(([url]) => String(url).includes(part)).length;
  const seen = { settings: count('/api/settings'), bins: count('/api/bins'), photos: count('/api/photos') };
  get.mockClear();
  return seen;
}

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
let root: Root;

async function show(quiet: boolean) {
  const display = { u: 1, mode: 'portrait', night: quiet, quiet, resting: false, host: null } as never;
  const wrap = (children: ReactNode) => (
    <QueryClientProvider client={queryClient}>
      <DisplayCtx.Provider value={display}>{children}</DisplayCtx.Provider>
    </QueryClientProvider>
  );
  root = createRoot(page.container);
  await act(async () => root.render(wrap(<Board />)));
  await act(async () => FakeEventSource.last.onopen?.());
  await pass(MIN);
  expect(asked()).toEqual({ settings: 1, bins: 1, photos: 1 });
}

/** The server refused the stream, so the browser does not try it again by itself. */
const loseLink = () =>
  act(async () => {
    FakeEventSource.last.readyState = FakeEventSource.CLOSED;
    FakeEventSource.last.onerror?.();
  });

beforeAll(() => void vi.stubGlobal('EventSource', FakeEventSource));
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.useFakeTimers();
  get.mockImplementation(async (url: string) => (url === '/api/settings' ? { display: { nightStart: '21:30', nightEnd: '06:30' } } : []));
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  get.mockReset();
  vi.useRealTimers();
});

it('checks what is on screen every few minutes again as soon as the live connection drops at night', async () => {
  vi.setSystemTime(new Date(2026, 5, 15, 23, 0));
  await show(true);
  await pass(20 * MIN);
  expect(asked()).toEqual({ settings: 0, bins: 0, photos: 0 });
  await loseLink();
  await pass(5 * MIN + 1000);
  expect(asked()).toEqual({ settings: 1, bins: 1, photos: 0 }); // no photo is up at night
});

it('goes back to checking the photo list every 5 minutes when the live connection drops by day', async () => {
  vi.setSystemTime(new Date(2026, 5, 15, 12, 0));
  await show(false);
  await pass(2 * MIN);
  asked();
  await loseLink();
  await pass(5 * MIN + 1000);
  expect(asked().photos).toBe(1);
  await act(async () => FakeEventSource.last.onopen?.());
  await pass(1000);
  asked();
  await pass(20 * MIN);
  expect(asked().photos).toBe(0);
});

it('asks for the calendar again soon after a saved copy at night, so one slow answer does not mark the board until the next check', async () => {
  const start = new Date(2026, 5, 15, 23, 0).getTime();
  vi.setSystemTime(start);
  let slow = false;
  const answered: number[] = [];
  get.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/events')) {
      answered.push(Date.now());
      noteAnswer(url, slow ? start : null); // the service worker's copy, saved when the board loaded
      slow = false;
    }
    return url === '/api/settings' ? { display: { nightStart: '21:30', nightEnd: '06:30' } } : [];
  });
  const marked = () => {
    const delayed = calendarDelay(queryClient.getQueryCache().getAll(), false);
    return delayed !== null && calendarOverdue(Date.now() - delayed, true);
  };
  await show(true);
  expect(answered).toHaveLength(1);
  slow = true;
  await pass(30 * MIN);
  expect(answered).toHaveLength(2);
  expect(calendarDelay(queryClient.getQueryCache().getAll(), false)).toBe(start);
  expect(marked()).toBe(false);
  await pass(2 * MIN);
  expect(answered).toHaveLength(3);
  expect(calendarDelay(queryClient.getQueryCache().getAll(), false)).toBeNull();
  await pass(25 * MIN);
  expect(answered).toHaveLength(3); // and back to the slow checks
});

it('keeps the household’s night, not the screen’s, when it slows the checks', async () => {
  // Midnight in Auckland is one in the afternoon in London, whatever zone this machine is in.
  for (const [timezone, night] of [['Pacific/Auckland', true], ['Europe/London', false]] as const) {
    vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
    get.mockImplementation(async (url: string) => (url === '/api/settings' ? { timezone, display: { nightStart: '21:30', nightEnd: '06:30' } } : []));
    await show(night);
    await pass(12 * MIN);
    expect([timezone, asked().settings]).toEqual([timezone, night ? 0 : 2]);
    if (night) {
      await act(async () => root.unmount());
      queryClient.clear();
    }
  }
});

it('tells every part of the board about a new minute, though one of them drew it first', async () => {
  const start = new Date(2026, 5, 15, 22, 29, 50).getTime();
  vi.setSystemTime(start);
  const seen: Record<string, number> = {};
  let redraw = () => undefined as void;
  const Part = ({ name }: { name: string }) => {
    seen[name] = useMinute();
    const [, set] = useState(0);
    if (name === 'busy') redraw = () => set((n) => n + 1);
    return null;
  };
  root = createRoot(page.container);
  await act(async () => root.render([<Part key="a" name="busy" />, <Part key="b" name="still" />]));
  // Just past the minute, before the display's own timer: an answer arrives and one part draws again.
  vi.setSystemTime(start + 10_010);
  await act(async () => redraw());
  await pass(11_000);
  const now = start + 10_000;
  expect(seen).toEqual({ busy: now, still: now });
});

it('never shows yesterday’s dinner or pet feeds as today’s after midnight', async () => {
  vi.setSystemTime(new Date(2026, 5, 15, 23, 59));
  let answering = true;
  get.mockImplementation((url: string) =>
    answering ? Promise.resolve(url === '/api/pets/today' ? { date: '2026-06-15', feeds: [], walks: [] } : { date: '2026-06-15', tonight: null }) : new Promise(() => undefined),
  );
  let shown: unknown[] = [];
  const Meals = ({ day }: { day: string }) => {
    shown = [useDisplayDinner(day, true).data?.date, useDisplayPets(day, true).data?.date];
    return null;
  };
  root = createRoot(page.container);
  const draw = (day: string) => act(async () => root.render(<QueryClientProvider client={queryClient}><Meals day={day} /></QueryClientProvider>));
  await draw('2026-06-15');
  await pass(1000);
  expect(shown).toEqual(['2026-06-15', '2026-06-15']);
  // Midnight with no connection: nothing of yesterday's is carried over.
  answering = false;
  await draw('2026-06-16');
  expect(shown).toEqual([undefined, undefined]);
  // An answer for another day (the server's clock is a moment behind) is not used either.
  await act(async () => queryClient.cancelQueries());
  answering = true;
  await act(async () => void (await queryClient.refetchQueries()));
  await pass(1000);
  expect(shown).toEqual([undefined, undefined]);
});

it('goes on showing the days it has when the day changes with no connection', async () => {
  vi.setSystemTime(new Date(2026, 5, 15, 23, 59));
  let connected = true;
  get.mockImplementation(async () => {
    if (!connected) throw new ApiRequestError(0, 'offline', 'No connection');
    return [{ occurrenceId: 'swimming' }];
  });
  let shown: unknown;
  const Week = ({ day }: { day: string }) => {
    const { data, isError } = useDisplayEvents(day, true);
    shown = [data?.map((e) => e.occurrenceId), isError];
    return null;
  };
  root = createRoot(page.container);
  const draw = (day: string) => act(async () => root.render(<QueryClientProvider client={queryClient}><Week day={day} /></QueryClientProvider>));
  await draw('2026-06-15');
  await pass(1000);
  expect(shown).toEqual([['swimming'], false]);
  connected = false;
  await draw('2026-06-16');
  await pass(30_000);
  expect(shown).toEqual([['swimming'], true]);
  // Back in touch: what the server says now, also when that is nothing.
  get.mockImplementation(async () => []);
  await act(async () => void (await queryClient.refetchQueries()));
  await pass(1000);
  expect(shown).toEqual([[], false]);
});
