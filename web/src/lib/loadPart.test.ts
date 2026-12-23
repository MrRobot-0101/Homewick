import { describe, expect, it, vi } from 'vitest';
import { loadPart, nextReload, PartNotLoaded, type PartReloads, type PartTools, type ServerSays } from './loadPart';

/** A part that fails to download `failures` times, and a record of what was done about it. */
function setUp({ failures = Infinity, server = 'same version' as ServerSays, reloads = false, styles = [] as boolean[] } = {}) {
  let left = failures;
  const load = vi.fn(async () => {
    if (left-- > 0) throw new TypeError('Failed to fetch dynamically imported module');
    return 'the part';
  });
  const pauses: number[] = [];
  const tools = {
    pause: vi.fn(async (ms: number) => {
      pauses.push(ms);
      // Stands for the page going away, or the test having seen enough.
      if (pauses.length > 20) await new Promise(() => undefined);
    }),
    mendStyles: vi.fn(async () => styles.shift() ?? true),
    askServer: vi.fn(async () => server),
    reload: vi.fn(async () => reloads),
  } satisfies PartTools;
  return { load, tools, pauses };
}
const person = { display: false, asked: false };

describe('a part of the app that is downloaded when it is needed', () => {
  it('is asked for again after a failure, with growing pauses', async () => {
    const { load, tools, pauses } = setUp({ failures: 3 });
    await expect(loadPart(load, person, tools)).resolves.toBe('the part');
    expect(pauses).toEqual([1000, 2000, 4000]);
    expect(tools.reload).toHaveBeenCalledTimes(2);
  });

  it('is not shown without its styles', async () => {
    const { load, tools, pauses } = setUp({ failures: 0, styles: [false, false, true] });
    await expect(loadPart(load, person, tools)).resolves.toBe('the part');
    expect(pauses).toEqual([1000, 2000]);
  });

  it('gives up after a few tries, without a reload, while the server does not answer', async () => {
    const { load, tools } = setUp({ server: 'nothing', reloads: true });
    await expect(loadPart(load, person, tools)).rejects.toEqual(new PartNotLoaded('nothing'));
    expect(load).toHaveBeenCalledTimes(4);
    expect(tools.reload).not.toHaveBeenCalled();
  });

  it('is not given a fresh page for one lost download, but is for a second, as most browsers remember the first', async () => {
    const once = setUp({ failures: 1 });
    await expect(loadPart(once.load, person, once.tools)).resolves.toBe('the part');
    expect(once.tools.reload).not.toHaveBeenCalled();

    const twice = setUp({ failures: 2, reloads: true });
    void loadPart(twice.load, person, twice.tools);
    await vi.waitFor(() => expect(twice.tools.reload.mock.calls).toEqual([['same version', false]]));
    expect(twice.pauses[0]).toBe(1000);
  });

  it('goes on trying, then gives up, when now is not the moment for a fresh page', async () => {
    const { load, tools } = setUp();
    await expect(loadPart(load, person, tools)).rejects.toMatchObject({ server: 'same version' });
    expect(load).toHaveBeenCalledTimes(4);
    expect(tools.reload.mock.calls).toEqual(Array(3).fill(['same version', false]));
  });

  it('goes to the new version at once when it went with the old one', async () => {
    const { load, tools } = setUp({ server: 'new version' });
    await expect(loadPart(load, person, tools)).rejects.toMatchObject({ server: 'new version' });
    expect(load).toHaveBeenCalledTimes(1);
    expect(tools.reload.mock.calls).toEqual([['new version', false]]);
  });

  it('is tried once for each press of the button', async () => {
    const { load, tools } = setUp();
    await expect(loadPart(load, { display: false, asked: true }, tools)).rejects.toBeInstanceOf(PartNotLoaded);
    expect(load).toHaveBeenCalledTimes(1);
    expect(tools.reload.mock.calls).toEqual([['same version', true]]);
  });

  it('is never given up on by a wall display', async () => {
    const { load, tools, pauses } = setUp({ failures: 12, server: 'nothing' });
    await expect(loadPart(load, { display: true, asked: false }, tools)).resolves.toBe('the part');
    expect(pauses.slice(0, 7)).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
  });
});

describe('reloads for a part that does not load', () => {
  const minutes = (n: number) => n * 60_000;
  /** When (in seconds) a page whose part never loads would be reloaded, asking every second. */
  function reloads(display: boolean, forSeconds: number): number[] {
    const at: number[] = [];
    let last: PartReloads | null = null;
    for (let s = 0; s <= forSeconds; s++) {
      const next = nextReload(last, '/lists', s * 1000, display);
      if (next) at.push(s);
      last = next ?? last;
    }
    return at;
  }

  it('come at once, then after pauses that double up to five minutes, on a wall display', () => {
    const at = reloads(true, 1600);
    expect(at.map((s, i) => s - (at[i - 1] ?? 0))).toEqual([0, 5, 10, 20, 40, 80, 160, 300, 300, 300, 300]);
  });

  it('never come twice within a minute while a person is there to press the button', () => {
    expect(reloads(false, 1000).slice(0, 4)).toEqual([0, 60, 120, 180]);
  });

  it('start counting afresh on another page, after ten quiet minutes, or when the clock was put back', () => {
    const last = { page: '/lists', count: 9, at: minutes(100) };
    const next = (now: number, page = '/lists') => nextReload(last, page, minutes(now), true)?.count ?? null;
    expect(next(104)).toBeNull();
    expect(next(106)).toBe(10);
    expect(next(100, '/chores')).toBe(1);
    expect(next(111)).toBe(1);
    expect(next(1)).toBe(1);
  });
});
