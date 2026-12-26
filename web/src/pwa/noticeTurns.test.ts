import { afterEach, expect, it, vi } from 'vitest';
import { inTurn, TURN_MS } from './noticeTurns';

/** The part of the browser's locks used here: one holder at a time, in the order asked. */
function locks() {
  let last: Promise<unknown> = Promise.resolve();
  return {
    request: <T>(_name: string, _options: object, work: () => Promise<T>): Promise<T> => {
      const turn = last.then(work);
      last = turn.catch(() => undefined);
      return turn;
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

it('reads the list only once a notification is up', async () => {
  vi.stubGlobal('navigator', { locks: locks() });
  const order: string[] = [];
  const show = inTurn(async () => {
    order.push('showing');
    await new Promise((r) => setTimeout(r, 20));
    order.push('shown');
  });
  const list = inTurn(async () => void order.push('listed'));
  await Promise.all([show, list]);
  expect(order).toEqual(['showing', 'shown', 'listed']);
});

it('shows it all the same when no turn comes in time, when locks refuse, and where there are none', async () => {
  vi.stubGlobal('navigator', { locks: { request: (_n: string, { signal }: { signal: AbortSignal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) } });
  const at = Date.now();
  expect(await inTurn(async () => 'shown')).toBe('shown');
  expect(Date.now() - at).toBeGreaterThanOrEqual(TURN_MS - 50);
  vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new DOMException('No', 'SecurityError')) } });
  expect(await inTurn(async () => 'shown')).toBe('shown');
  vi.stubGlobal('navigator', {});
  expect(await inTurn(async () => 'shown')).toBe('shown');
});

it('passes on a refusal of the browser to show it, without asking twice', async () => {
  vi.stubGlobal('navigator', { locks: locks() });
  const show = vi.fn(async () => Promise.reject(new TypeError('No permission')));
  await expect(inTurn(show)).rejects.toThrow('No permission');
  expect(show).toHaveBeenCalledTimes(1);
});
