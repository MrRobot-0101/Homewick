import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver, type Query } from '@tanstack/react-query';
import { latestAnswer, noteAnswer, savedCopyTime } from '../../lib/freshness';
import { watchConnection, type ConnectionWatch } from './connection';
import { calendarDelay, updateSummary } from './kiosk';
import { autoReload } from './recovery';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('knowing whether Homewick can be reached', () => {
  let up = true;
  let watch: ConnectionWatch;
  const heard: boolean[] = [];
  // A dead connection does not answer at all: the health check gives up after 8 seconds.
  const ask = vi.fn(() => (up ? Promise.resolve(true) : new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8_000))));
  beforeEach(async () => {
    up = true;
    heard.length = 0;
    ask.mockClear();
    watch = watchConnection(ask, (connected) => heard.push(connected));
    await vi.advanceTimersByTimeAsync(100);
  });
  afterEach(() => watch.stop());

  it('notices a silent loss within a minute, and the return soon after', async () => {
    up = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(heard).toEqual([false]);
    up = true;
    await vi.advanceTimersByTimeAsync(25_000);
    expect(heard).toEqual([false, true]);
  });

  it('says nothing of a restart that takes a few seconds, however often it is told to look', async () => {
    up = false;
    for (let i = 0; i < 5; i++) watch.check();
    await vi.advanceTimersByTimeAsync(9_000);
    watch.check();
    up = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(heard).toEqual([]);
  });

  it('asks at once when something looks wrong, and not at all once stopped', async () => {
    ask.mockClear();
    watch.check();
    expect(ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    watch.stop();
    watch.check();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe('how old what is on screen really is', () => {
  const path = '/api/events?from=2026-12-22&to=2026-12-30';
  const query = (key: string[], state: Partial<Query['state']> = {}) =>
    ({ queryKey: key, meta: { path }, isActive: () => true, state: { error: null, fetchFailureReason: null, fetchStatus: 'idle', dataUpdatedAt: 9_000, ...state } }) as never;

  it('counts a saved copy from when it was saved, until the server answers again', () => {
    vi.setSystemTime(5_000);
    noteAnswer('/api/weather', null);
    vi.setSystemTime(9_000);
    noteAnswer(path, 3_000);
    expect(latestAnswer()).toBe(5_000);
    expect(savedCopyTime(path)).toBe(3_000);
    expect(calendarDelay([query(['events', 'display'])], false)).toBe(3_000);
    noteAnswer(path, null);
    expect(latestAnswer()).toBe(9_000);
    expect(calendarDelay([query(['events', 'display'])], false)).toBeNull();
  });

  it('calls the calendar delayed when it fails or the server cannot be reached, and leaves other panels out of it', () => {
    expect(calendarDelay([query(['agenda', 'display'], { error: new Error('no') })], false)).toBe(9_000);
    expect(calendarDelay([query(['events', 'display'])], true)).toBe(9_000);
    expect(calendarDelay([query(['bins', 'display'], { error: new Error('no') })], true)).toBeNull();
  });

  it('leaves out a calendar read that is switched off because no panel needs it', () => {
    const qc = new QueryClient();
    const watch = (key: string[], enabled: boolean) =>
      new QueryObserver(qc, { queryKey: key, queryFn: () => [], enabled, staleTime: Infinity }).subscribe(() => undefined);
    const stops = [watch(['agenda', 'display'], false)];
    expect(calendarDelay(qc.getQueryCache().getAll(), true)).toBeNull();
    qc.setQueryData(['events', 'display'], [], { updatedAt: 9_000 });
    stops.push(watch(['events', 'display'], true));
    expect(calendarDelay(qc.getQueryCache().getAll(), true)).toBe(9_000);
    stops.forEach((stop) => stop());
    qc.clear();
  });

  it('still says when the board was last updated once an outage has run past midnight', () => {
    const before = new Date(2026, 11, 21, 23, 57).getTime();
    const after = new Date(2026, 11, 22, 0, 5).getTime();
    const fmt = () => '23:57';
    expect(updateSummary(before, before, true, fmt, undefined, before + 60_000)).toBe('Calendar delayed · Last updated 23:57');
    expect(updateSummary(0, before, true, fmt, undefined, after)).toBe('Calendar unavailable · Last updated Mon 21 Dec 23:57');
    expect(updateSummary(0, null, true, fmt, undefined, after)).toBe('Calendar unavailable · Waiting for the first update');
    expect(updateSummary(null, before, true, fmt, undefined, before)).toBe('Offline · Last updated 23:57');
    expect(updateSummary(null, before, false, fmt, undefined, before)).toBe('Last updated 23:57');
  });
});

describe('reloading by itself', () => {
  const HOUR = 60 * 60_000;
  let idle = true;
  let healthy = true;
  let waiting = false;
  const reload = vi.fn();
  const activateUpdate = vi.fn(() => waiting);
  let auto: ReturnType<typeof autoReload>;
  beforeEach(() => {
    idle = healthy = true;
    waiting = false;
    reload.mockClear();
    activateUpdate.mockClear();
    auto = autoReload({ idle: () => idle, healthy: async () => healthy, activateUpdate, reload, refreshDelay: 6 * HOUR });
  });
  afterEach(() => auto.stop());

  it('takes a new version within seconds, once it has taken over', async () => {
    waiting = true;
    auto.updateReady();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(activateUpdate).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    auto.versionChanged();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits while someone is using the screen or the server is not healthy', async () => {
    waiting = true;
    idle = false;
    auto.updateReady();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    idle = true;
    healthy = false;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(activateUpdate).not.toHaveBeenCalled();
    healthy = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(activateUpdate).toHaveBeenCalledTimes(1);
    // Touched again between the new version taking over and the reload.
    idle = false;
    auto.versionChanged();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(reload).not.toHaveBeenCalled();
    idle = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('never keeps reloading for a version that will not take over, and still has its routine refresh', async () => {
    waiting = true;
    auto.updateReady();
    await vi.advanceTimersByTimeAsync(5 * HOUR);
    expect(activateUpdate).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(HOUR + 60_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('refreshes as usual when there is no new version', async () => {
    await vi.advanceTimersByTimeAsync(6 * HOUR - 1000);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
