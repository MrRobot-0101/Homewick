import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The hook only uses useEffect, so running the effect at once is enough to test it without a page.
const cleanups: (() => void)[] = [];
vi.mock('react', () => ({ useEffect: (effect: () => (() => void) | void) => void cleanups.push(effect() ?? (() => undefined)) }));
const native = vi.hoisted(() => ({ headers: false }));
vi.mock('../native/accessHeaders', () => ({ accessHeadersActive: () => native.headers }));
vi.mock('./outbox', () => ({ outbox: { retry: vi.fn() } }));

import { assistantKeys } from '../features/assistant/data';
import { queryClient } from './queryClient';
import { liveStreamOpen, useRealtime } from './realtime';

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static last: FakeEventSource;
  readyState = FakeEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor() {
    FakeEventSource.last = this;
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
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  });
  afterEach(() => {
    for (const stop of cleanups.splice(0)) stop();
    native.headers = false;
    refetch.mockClear();
    vi.unstubAllGlobals();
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

  it('does the same for the stream that is read with fetch', async () => {
    native.headers = true;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    useRealtime(true);
    await vi.waitFor(() => expect(refetch.mock.calls).toEqual([[{ queryKey: ['auth-status'] }]]));
  });

  it('refreshes the household briefing when the calendar changes, as a wall display is not told about Ember', () => {
    useRealtime(true);
    FakeEventSource.last.onmessage?.({ data: '{"topic":"events"}' });
    expect(refetch.mock.calls).toEqual([[{ queryKey: ['events'] }], [{ queryKey: assistantKeys.briefing('household') }]]);
    refetch.mockClear();
    FakeEventSource.last.onmessage?.({ data: '{"topic":"lists"}' });
    expect(refetch.mock.calls).toEqual([[{ queryKey: ['lists'] }]]);
  });
});
