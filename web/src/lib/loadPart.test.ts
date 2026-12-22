import { describe, expect, it, vi } from 'vitest';
import { loadPart, PartNotLoaded, type PartTools, type ServerSays } from './loadPart';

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
    expect(tools.reload).not.toHaveBeenCalled();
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

  it('asks for a fresh page once the server answers and it still fails, as in a browser that remembers failures', async () => {
    const { load, tools } = setUp();
    await expect(loadPart(load, person, tools)).rejects.toMatchObject({ server: 'same version' });
    expect(load).toHaveBeenCalledTimes(4);
    expect(tools.reload.mock.calls).toEqual([['same version', false]]);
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
    expect(pauses.slice(0, 5)).toEqual([1000, 2000, 4000, 30_000, 30_000]);
  });
});
