import { describe, expect, it } from 'vitest';
import { nextPhoto, photoSource } from './slideshow';

const ids = (n: number, prefix = 'p') => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}` }));

/** Runs the slideshow for a number of photos, asking `listAt` for the list as it stands at each step. */
function run(steps: number, listAt: (step: number) => { id: string }[]): string[] {
  const shown = new Set<string>();
  const seen: string[] = [];
  for (let i = 0; i < steps; i++) {
    const next = nextPhoto(listAt(i), shown, seen.at(-1) ?? null)!;
    if (next.restart) shown.clear();
    shown.add(next.photo.id);
    seen.push(next.photo.id);
  }
  return seen;
}

describe('the order of the slideshow', () => {
  it('shows every photo once before any comes round again', () => {
    const list = ids(10);
    const seen = run(20, () => list);
    expect(new Set(seen.slice(0, 10)).size).toBe(10);
    expect(new Set(seen.slice(10)).size).toBe(10);
  });

  it('still does when the list arrives in a new order part of the way through', () => {
    const list = ids(60);
    // A different order every 15 photos (five minutes at 20 seconds each), as the display used to be sent.
    const seen = run(60, (i) => [...list.slice((i / 15) | 0), ...list.slice(0, (i / 15) | 0)].sort((a, b) => ((Number(a.id.slice(1)) * (7 + ((i / 15) | 0))) % 61) - ((Number(b.id.slice(1)) * (7 + ((i / 15) | 0))) % 61)));
    expect(new Set(seen).size).toBe(60);
  });

  it('picks up a photo added part of the way through, and drops one that has gone', () => {
    const before = ids(6);
    const after = [...ids(5), { id: 'new' }];
    const seen = run(6, (i) => (i < 3 ? before : after));
    expect(seen).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'new']);
  });

  it('never repeats a photo straight away, copes with one, and with none', () => {
    const shown = new Set(['p0', 'p1']);
    expect(nextPhoto(ids(2), shown, 'p0')).toEqual({ photo: { id: 'p1' }, restart: true });
    expect(nextPhoto(ids(1), new Set(['p0']), 'p0')).toEqual({ photo: { id: 'p0' }, restart: true });
    expect(nextPhoto([], shown, 'p0')).toBeNull();
  });
});

describe('the size of photo to load', () => {
  const photo = { width: 4032, height: 3024, mediumUrl: '/medium', displayUrl: '/display' };

  it('loads the medium copy where it is sharp enough, and the large one where it is not', () => {
    expect(photoSource(photo, { width: 1000, height: 620 }, false)).toBe('/medium');
    expect(photoSource(photo, { width: 1920, height: 1080 }, false)).toBe('/display');
    // The same frame on a screen with twice the pixels.
    expect(photoSource(photo, { width: 2000, height: 1240 }, false)).toBe('/display');
  });

  it('goes by the size the photo is drawn at, not the size of the frame', () => {
    const tall = { ...photo, width: 3024, height: 4032 };
    const frame = { width: 1400, height: 900 };
    expect(photoSource(tall, frame, true)).toBe('/medium'); // shown whole: 900 high
    expect(photoSource(tall, frame, false)).toBe('/display'); // cropped to fill: 1867 high
  });

  it('uses the large copy when the server has no medium one, the photo is small, or the frame is not known yet', () => {
    expect(photoSource({ ...photo, mediumUrl: undefined }, { width: 500, height: 400 }, false)).toBe('/display');
    expect(photoSource({ ...photo, width: 1200, height: 900 }, { width: 500, height: 400 }, false)).toBe('/display');
    expect(photoSource(photo, { width: 0, height: 0 }, false)).toBe('/display');
  });
});
