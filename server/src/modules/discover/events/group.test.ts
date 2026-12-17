import { describe, expect, it } from 'vitest';
import type { LocalEvent } from '@homewick/shared';
import { groupShowings, showingKey } from './group.js';

let n = 0;
const ev = (title: string, venue: string, start: string, distanceKm: number | null, more: Partial<LocalEvent> = {}): LocalEvent =>
  ({
    id: `ev${++n}aaaa`,
    title,
    venue,
    town: 'Larkmoor',
    start: `${start}T19:00:00Z`,
    startDate: start,
    endDate: start,
    startTime: '19:00',
    distanceKm,
    distanceApprox: false,
    status: 'scheduled',
    saved: false,
    calendarEventId: null,
    ...more,
  }) as LocalEvent;

describe('showingKey', () => {
  it('drops format and screening tags', () => {
    expect(showingKey('Starfall Rising (2D)')).toBe('starfall rising');
    expect(showingKey('Starfall Rising [IMAX]')).toBe('starfall rising');
    expect(showingKey('Starfall Rising - Subtitled')).toBe('starfall rising');
    expect(showingKey('Starfall Rising (3D, Subtitled)')).toBe('starfall rising');
    expect(showingKey('Starfall Rising: Parent & Baby Screening')).toBe('starfall rising');
  });
  it('keeps titles that only look alike apart', () => {
    expect(showingKey('Starfall Rising: Part Two')).not.toBe(showingKey('Starfall Rising'));
    expect(showingKey('Café Crawl')).toBe('cafe crawl');
  });
});

describe('groupShowings', () => {
  it('folds the same title at several venues into the nearest listing', () => {
    const list = [
      ev('Starfall Rising', 'Larkmoor Picturehouse', '2026-12-18', 12),
      ev('Rhyme Time', 'Larkmoor Library', '2026-12-18', 3),
      ev('Starfall Rising (2D)', 'Fernby Cinema', '2026-12-19', 4),
      ev('Starfall Rising', 'Brackwater Screens', '2026-12-20', null),
    ];
    const out = groupShowings(list);
    expect(out.map((e) => e.title)).toEqual(['Starfall Rising (2D)', 'Rhyme Time']);
    expect(out[0].venue).toBe('Fernby Cinema');
    expect(out[0].alsoAt!.map((s) => s.venue)).toEqual(['Larkmoor Picturehouse', 'Brackwater Screens']);
    expect(out[1].alsoAt).toBeUndefined();
  });
  it('never folds a cancelled listing into one that goes ahead', () => {
    const out = groupShowings([ev('Swan Lake', 'Grand', '2026-12-18', 1, { status: 'cancelled' }), ev('Swan Lake', 'Royal', '2026-12-19', 5)]);
    expect(out).toHaveLength(2);
    expect(out.every((e) => !e.alsoAt)).toBe(true);
  });
});
