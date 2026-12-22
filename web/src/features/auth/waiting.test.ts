import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ headers: false }));
vi.mock('../../native/accessHeaders', () => ({ accessHeadersActive: () => native.headers }));

import { FIRST_WORD_MS, nextCheck, QUIET_MS, waitForAnswer } from './waiting';

const MIN = 60_000;

class FakeEventSource {
  static last: FakeEventSource;
  static made = 0;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeEventSource.last = this;
    FakeEventSource.made++;
  }
  close(): void {
    this.readyState = 2;
  }
  says(status: string): void {
    this.onmessage?.({ data: JSON.stringify({ status }) });
  }
}

let visible: 'visible' | 'hidden';
let onVisibility: (() => void) | undefined;
const show = async (state: typeof visible) => {
  visible = state;
  onVisibility?.();
  await vi.advanceTimersByTimeAsync(0);
};
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const check = vi.fn(() => Promise.resolve());
let stop: () => void;
const start = (display = false) => (stop = waitForAnswer(check, display));
/** A server from before the connection (or one that is down) refuses it. */
const refuseAll = () => {
  vi.stubGlobal(
    'EventSource',
    class extends FakeEventSource {
      constructor(url: string) {
        super(url);
        setTimeout(() => this.onerror?.(), 0);
      }
    },
  );
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  native.headers = false;
  FakeEventSource.made = 0;
  check.mockReset().mockResolvedValue(undefined);
  visible = 'visible';
  onVisibility = undefined;
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('document', {
    get visibilityState() {
      return visible;
    },
    addEventListener: (_: string, fn: () => void) => (onVisibility = fn),
    removeEventListener: () => (onVisibility = undefined),
  });
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('waiting for a family admin with a live connection', () => {
  it('asks for nothing for ten minutes, then checks the moment it is answered', async () => {
    start();
    expect(FakeEventSource.last.url).toBe('/api/stream/device');
    for (let ms = 0; ms < 10 * MIN; ms += 25_000) {
      FakeEventSource.last.says('pending');
      await pass(25_000);
    }
    expect(check).not.toHaveBeenCalled();
    expect(FakeEventSource.made).toBe(1);
    FakeEventSource.last.says('approved');
    expect(check).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.last.readyState).toBe(2);
  });

  it('checks again a second later if the page is still waiting after the answer', async () => {
    start();
    FakeEventSource.last.says('pending');
    FakeEventSource.last.says('approved');
    await pass(1_000);
    expect(check).toHaveBeenCalledTimes(2);
    // Once the page has moved on, nothing more is sent.
    stop();
    await pass(10 * MIN);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('gives up a connection that says nothing at first, or goes quiet, and asks instead', async () => {
    start();
    await pass(FIRST_WORD_MS + 5_000);
    expect(FakeEventSource.made).toBe(1);
    expect(check).toHaveBeenCalledTimes(1);
    stop();
    check.mockClear();

    start();
    FakeEventSource.last.says('pending');
    const first = FakeEventSource.last;
    await pass(QUIET_MS - 1);
    expect(first.readyState).toBe(0);
    await pass(1 + 5_000);
    expect(first.readyState).toBe(2);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('after a restart of the server it asks within seconds, and gets its connection back', async () => {
    start();
    FakeEventSource.last.says('pending');
    await pass(25_000);
    FakeEventSource.last.onerror?.();
    await pass(4_000);
    expect(check).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.made).toBe(1);
    await pass(5_000);
    expect(FakeEventSource.made).toBe(2);
    FakeEventSource.last.says('pending');
    check.mockClear();
    await pass(50_000);
    expect(check).not.toHaveBeenCalled();
  });

  it('behind a proxy that wants access headers, reads the connection with fetch', () => {
    native.headers = true;
    const fetching = vi.fn(() => new Promise(() => undefined));
    vi.stubGlobal('fetch', fetching);
    start();
    expect(FakeEventSource.made).toBe(0);
    expect(fetching).toHaveBeenCalledWith('/api/stream/device', expect.anything());
  });
});

describe('waiting without one (an older server, or a proxy in the way)', () => {
  beforeEach(refuseAll);

  it('asks quickly at first, then less and less often', async () => {
    start();
    await pass(MIN);
    const firstMinute = check.mock.calls.length;
    expect(firstMinute).toBeGreaterThanOrEqual(13);
    expect(firstMinute).toBeLessThanOrEqual(15);
    await pass(9 * MIN);
    // Ten minutes, the life of a code: it was 150 requests.
    expect(check.mock.calls.length + FakeEventSource.made).toBeLessThan(85);
    await pass(50 * MIN);
    check.mockClear();
    await pass(60 * MIN);
    expect(check.mock.calls.length).toBeLessThanOrEqual(60);
    expect(check.mock.calls.length).toBeGreaterThan(50);
  });

  it('goes on when a check fails', async () => {
    check.mockRejectedValue(new Error('offline'));
    start();
    await pass(20_000);
    expect(check.mock.calls.length).toBeGreaterThan(3);
  });

  it('spreads the checks out: a quarter more or less', () => {
    expect([nextCheck(0, 0), nextCheck(0, 1)]).toEqual([3_000, 5_000]);
    expect([nextCheck(5 * MIN, 0.5), nextCheck(30 * MIN, 0.5), nextCheck(90 * MIN, 0.5)]).toEqual([10_000, 30_000, 60_000]);
  });
});

describe('a page nobody is looking at', () => {
  it('closes its connection, sends nothing, and checks as soon as it is looked at again', async () => {
    start();
    FakeEventSource.last.says('pending');
    await show('hidden');
    expect(FakeEventSource.last.readyState).toBe(2);
    await pass(60 * MIN);
    expect(check).not.toHaveBeenCalled();
    expect(FakeEventSource.made).toBe(1);
    await show('visible');
    expect(check).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.made).toBe(2);
  });

  it('is quiet too when it was opened in the background, or hidden while a check was on its way', async () => {
    visible = 'hidden';
    start();
    await pass(10 * MIN);
    expect(check).not.toHaveBeenCalled();
    let answer = () => {};
    check.mockImplementation(() => new Promise<void>((done) => (answer = done)));
    await show('visible');
    await show('hidden');
    answer();
    await pass(10 * MIN);
    expect(check).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.made).toBe(0);
  });

  it('a wall display listens all the same: some kiosk browsers always say the page is hidden', async () => {
    visible = 'hidden';
    start(true);
    for (let ms = 0; ms < 10 * MIN; ms += 25_000) {
      FakeEventSource.last.says('pending');
      await pass(25_000);
    }
    expect(check).not.toHaveBeenCalled();
    expect(FakeEventSource.made).toBe(1);
    FakeEventSource.last.says('approved');
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('a hidden wall display without a live connection asks as often as one on show', async () => {
    refuseAll();
    visible = 'hidden';
    start(true);
    await pass(MIN);
    expect(check.mock.calls.length).toBeGreaterThanOrEqual(13);
    expect(check.mock.calls.length).toBeLessThanOrEqual(15);
  });
});
