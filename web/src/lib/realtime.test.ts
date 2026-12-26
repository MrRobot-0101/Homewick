import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The hook only uses useEffect, so running the effect at once is enough to test it without a page.
const cleanups: (() => void)[] = [];
vi.mock('react', () => ({ useEffect: (effect: () => (() => void) | void) => void cleanups.push(effect() ?? (() => undefined)) }));
const native = vi.hoisted(() => ({ headers: false }));
vi.mock('../native/accessHeaders', () => ({ accessHeadersActive: () => native.headers }));
vi.mock('./outbox', () => ({ outbox: { retry: vi.fn() } }));

import { assistantKeys } from '../features/assistant/data';
import { queryClient } from './queryClient';
import { liveStreamOpen, onLiveStreamChange, renewLiveStream, streamRetryDelay, useRealtime } from './realtime';

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static last: FakeEventSource;
  static made = 0;
  readyState = FakeEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor() {
    FakeEventSource.last = this;
    FakeEventSource.made++;
  }
  close(): void {
    this.readyState = FakeEventSource.CLOSED;
  }
  becomes(state: number): void {
    this.readyState = state;
    (state === FakeEventSource.OPEN ? this.onopen : this.onerror)?.();
  }
}

describe('when the live stream ends', () => {
  const refetch = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
  beforeEach(() => {
    FakeEventSource.made = 0;
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  });
  afterEach(() => {
    for (const stop of cleanups.splice(0)) stop();
    native.headers = false;
    refetch.mockClear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reads the albums list again when albums change and this device keeps copies of one', async () => {
    const asked = vi.fn(async (_url: string) => Response.json([]));
    vi.stubGlobal('fetch', asked);
    vi.stubGlobal('caches', { has: async () => true, open: async () => ({ keys: async () => [{ url: 'https://homewick.example/api/albums/a1' }] }) });
    useRealtime(true);
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    FakeEventSource.last.onmessage!({ data: JSON.stringify({ topic: 'albums' }) });
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
    expect(asked.mock.calls.map(([url]) => url)).toEqual(['/api/albums', '/api/albums']);
  });

  it('checks who is signed in once the server refuses it, but not while it is only reconnecting', () => {
    useRealtime(true);
    const stream = FakeEventSource.last;
    stream.becomes(FakeEventSource.OPEN);
    stream.becomes(FakeEventSource.CONNECTING);
    expect(liveStreamOpen()).toBe(false);
    expect(refetch).not.toHaveBeenCalled();
    stream.becomes(FakeEventSource.CLOSED);
    expect(refetch.mock.calls).toEqual([[{ queryKey: ['auth-status'] }]]);
  });

  it('asks again by itself after a gateway error ends it, and refreshes everything once it is back', () => {
    vi.useFakeTimers();
    useRealtime(true);
    FakeEventSource.last.becomes(FakeEventSource.OPEN);
    FakeEventSource.last.becomes(FakeEventSource.CLOSED);
    refetch.mockClear();
    vi.advanceTimersByTime(4_000);
    expect(FakeEventSource.made).toBe(1);
    vi.advanceTimersByTime(4_000);
    expect(FakeEventSource.made).toBe(2);
    FakeEventSource.last.becomes(FakeEventSource.CLOSED); // still not back: wait longer
    vi.advanceTimersByTime(9_000);
    expect(FakeEventSource.made).toBe(2);
    vi.advanceTimersByTime(7_000);
    expect(FakeEventSource.made).toBe(3);
    refetch.mockClear();
    FakeEventSource.last.becomes(FakeEventSource.OPEN);
    expect(liveStreamOpen()).toBe(true);
    expect(refetch.mock.calls).toEqual([[]]);
  });

  it('stops asking once the page has let go of it', () => {
    vi.useFakeTimers();
    useRealtime(true);
    FakeEventSource.last.becomes(FakeEventSource.CLOSED);
    for (const stop of cleanups.splice(0)) stop();
    vi.advanceTimersByTime(600_000);
    expect(FakeEventSource.made).toBe(1);
  });

  it('waits longer each time, up to a few minutes, and not the same for every screen', () => {
    expect([0, 1, 2, 10].map((n) => streamRetryDelay(n, 0))).toEqual([5_000, 10_000, 20_000, 120_000]);
    expect(streamRetryDelay(10, 1)).toBe(180_000);
  });

  it('tells listeners only when it connects or drops', () => {
    const heard: boolean[] = [];
    const off = onLiveStreamChange(() => heard.push(liveStreamOpen()));
    useRealtime(true);
    FakeEventSource.last.becomes(FakeEventSource.OPEN);
    FakeEventSource.last.becomes(FakeEventSource.CONNECTING);
    FakeEventSource.last.becomes(FakeEventSource.CONNECTING);
    FakeEventSource.last.becomes(FakeEventSource.OPEN);
    off();
    expect(heard).toEqual([true, false, true]);
  });

  it('is replaced after a lost connection, even if it still looks open, unless it has connected since', () => {
    vi.useFakeTimers();
    useRealtime(true);
    FakeEventSource.last.becomes(FakeEventSource.OPEN);
    vi.advanceTimersByTime(1000);
    const lostAt = Date.now();
    vi.advanceTimersByTime(1000);
    const dead = FakeEventSource.last;
    renewLiveStream(lostAt);
    expect(dead.readyState).toBe(FakeEventSource.CLOSED);
    expect(FakeEventSource.made).toBe(2);
    FakeEventSource.last.becomes(FakeEventSource.OPEN);
    expect(refetch.mock.calls).toEqual([[]]); // what the dead stream missed
    renewLiveStream(lostAt);
    expect(FakeEventSource.made).toBe(2);
  });

  it('does the same for the stream that is read with fetch', async () => {
    native.headers = true;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    useRealtime(true);
    await vi.waitFor(() => expect(refetch.mock.calls).toEqual([[{ queryKey: ['auth-status'] }]]));
  });

  it('refreshes the household briefing when the calendar or the bins change, as a wall display is not told about Ember', () => {
    useRealtime(true);
    FakeEventSource.last.onmessage?.({ data: '{"topic":"events"}' });
    expect(refetch.mock.calls).toEqual([[{ queryKey: ['events'] }], [{ queryKey: assistantKeys.briefing('household') }]]);
    refetch.mockClear();
    // It also says to put the bins out, until someone has.
    FakeEventSource.last.onmessage?.({ data: '{"topic":"bins"}' });
    expect(refetch.mock.calls).toEqual([[{ queryKey: ['bins'] }], [{ queryKey: assistantKeys.briefing('household') }]]);
    refetch.mockClear();
    FakeEventSource.last.onmessage?.({ data: '{"topic":"lists"}' });
    expect(refetch.mock.calls).toEqual([[{ queryKey: ['lists'] }]]);
  });
});
