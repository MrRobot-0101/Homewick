import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MapUnavailable } from './MapUnavailable';
import { createTileWatch } from './tileWatch';

/** A watch driven by a fake clock, so each test decides exactly when the settling time ends. */
function watch() {
  let pending: (() => void) | null = null;
  const changes: boolean[] = [];
  const w = createTileWatch({
    onChange: (v) => changes.push(v),
    setTimer: (fn) => ((pending = fn), 1),
    clearTimer: () => (pending = null),
  });
  return { w, changes, settle: () => { const fn = pending; pending = null; fn?.(); } };
}

describe('noticing that map tiles are not arriving', () => {
  it('stays quiet when every tile loads', () => {
    const t = watch();
    for (let i = 0; i < 6; i++) t.w.loaded();
    t.settle();
    expect(t.changes).toEqual([]);
  });

  it('ignores one bad tile among good ones', () => {
    const t = watch();
    t.w.failed();
    for (let i = 0; i < 5; i++) t.w.loaded();
    t.settle();
    expect(t.changes).toEqual([]);
    expect(t.w.unavailable()).toBe(false);
  });

  it('ignores a couple of failures, because that could be a bad corner of the map', () => {
    const t = watch();
    t.w.failed();
    t.w.failed();
    t.settle();
    expect(t.changes).toEqual([]);
  });

  it('does not decide before the settling time ends', () => {
    const t = watch();
    for (let i = 0; i < 6; i++) t.w.failed();
    expect(t.changes).toEqual([]);
  });

  it('reports unavailable when several tiles fail and none load', () => {
    const t = watch();
    for (let i = 0; i < 6; i++) t.w.failed();
    t.settle();
    expect(t.changes).toEqual([true]);
    expect(t.w.unavailable()).toBe(true);
  });

  it('recovers by itself as soon as a tile loads', () => {
    const t = watch();
    for (let i = 0; i < 4; i++) t.w.failed();
    t.settle();
    t.w.loaded();
    expect(t.changes).toEqual([true, false]);
    expect(t.w.unavailable()).toBe(false);
  });

  it('starts counting afresh after a settled window', () => {
    const t = watch();
    t.w.failed();
    t.w.loaded();
    t.settle();
    for (let i = 0; i < 3; i++) t.w.failed();
    t.settle();
    expect(t.changes).toEqual([true]);
  });

  it('notices the tiles stopping after the map had already loaded', () => {
    const t = watch();
    for (let i = 0; i < 12; i++) t.w.loaded();
    // The service goes away while someone moves the map: every tile asked for now fails.
    for (let i = 0; i < 4; i++) t.w.failed();
    t.settle();
    expect(t.changes).toEqual([true]);
    expect(t.w.unavailable()).toBe(true);
  });

  it('still ignores a failure when other tiles load during the settling time', () => {
    const t = watch();
    for (let i = 0; i < 12; i++) t.w.loaded();
    for (let i = 0; i < 3; i++) t.w.failed();
    t.w.loaded();
    t.settle();
    expect(t.changes).toEqual([]);
  });

  it('notices failures that arrive a few at a time, well apart', () => {
    const t = watch();
    // A slow map service: two tiles give up, and the next two only some seconds later.
    t.w.failed();
    t.w.failed();
    t.settle();
    expect(t.changes).toEqual([]);
    t.w.failed();
    t.w.failed();
    t.settle();
    expect(t.changes).toEqual([true]);
  });

  it('starts the run of failures again when a tile loads in between', () => {
    const t = watch();
    t.w.failed();
    t.w.failed();
    t.settle();
    t.w.loaded();
    t.w.failed();
    t.w.failed();
    t.settle();
    expect(t.changes).toEqual([]);
  });

  it('does nothing after it is stopped', () => {
    const t = watch();
    for (let i = 0; i < 4; i++) t.w.failed();
    t.w.stop();
    t.settle();
    expect(t.changes).toEqual([]);
  });
});

describe('the map unavailable notice', () => {
  it('says so calmly, with what still works, and is announced politely', () => {
    const html = renderToStaticMarkup(<MapUnavailable note="The address above and the directions below still work." />);
    expect(html).toContain('Map unavailable');
    expect(html).toContain('The address above and the directions below still work.');
    expect(html).toContain('role="status"');
    expect(html.replace(/<svg.*<\/svg>/, '')).not.toMatch(/error|failed|\b[45]\d\d\b/i);
  });
});
