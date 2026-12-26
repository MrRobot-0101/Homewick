import { onlineManager, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./outbox', () => ({ outbox: { retry: vi.fn() } }));

import { queryClient } from './queryClient';
import { refresh } from './realtime';

/** A watched query whose answers are given by hand, each saying what the server knew when it was asked. */
function watched() {
  let known = 'before';
  const answers: (() => void)[] = [];
  const observer = new QueryObserver(queryClient, {
    queryKey: ['events', 'a week'],
    queryFn: () => {
      const then = known;
      return new Promise<string>((resolve) => answers.push(() => resolve(then)));
    },
    staleTime: Infinity,
  });
  const stop = observer.subscribe(() => undefined);
  return { answers, stop, shown: () => observer.getCurrentResult().data, change: () => (known = 'after') };
}

describe('something changed', () => {
  afterEach(() => queryClient.clear());

  it('while the first read was on its way: it is read once more, however many changes there were', async () => {
    const q = watched();
    q.change();
    refresh(['events']);
    refresh(['events']);
    refresh(['events']);
    expect(q.answers).toHaveLength(1);
    q.answers[0]!();
    await vi.waitFor(() => expect(q.answers).toHaveLength(2));
    q.answers[1]!();
    await vi.waitFor(() => expect(q.shown()).toBe('after'));
    await new Promise((done) => setTimeout(done, 20));
    expect(q.answers).toHaveLength(2);
    q.stop();
  });

  it('after the first read: it is read again at once, and only once', async () => {
    const q = watched();
    q.answers[0]!();
    await vi.waitFor(() => expect(q.shown()).toBe('before'));
    q.change();
    refresh(['events']);
    expect(q.answers).toHaveLength(2);
    q.answers[1]!();
    await vi.waitFor(() => expect(q.shown()).toBe('after'));
    expect(q.answers).toHaveLength(2);
    q.stop();
  });

  it('somewhere else: nothing is read again', async () => {
    const q = watched();
    refresh(['lists']);
    q.answers[0]!();
    await vi.waitFor(() => expect(q.shown()).toBe('before'));
    expect(q.answers).toHaveLength(1);
    q.stop();
  });
});

describe('with no connection', () => {
  afterEach(() => {
    onlineManager.setOnline(true);
    queryClient.unmount();
    queryClient.clear();
  });

  it('a page is still asked for, so a saved copy can answer it, and is read again when the connection returns', async () => {
    queryClient.mount();
    onlineManager.setOnline(false);
    const read = vi.fn(async () => 'the copy');
    const observer = new QueryObserver(queryClient, { queryKey: ['lists', 'shopping'], queryFn: read, staleTime: 0 });
    const stop = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe('the copy'));
    expect(read).toHaveBeenCalledTimes(1);

    onlineManager.setOnline(true);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    stop();
  });
});
