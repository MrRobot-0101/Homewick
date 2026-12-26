import { describe, expect, it } from 'vitest';
import type { LocalEvent } from '@homewick/shared';
import { groupShowings, showingFormat, showingKey } from './group.js';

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
    categories: ['cinema'],
    sources: [{ sourceId: 'src', label: 'Source', url: 'https://example.test/x' }],
    credits: [],
    free: false,
    priceMin: null,
    priceMax: null,
    currency: 'GBP',
    allDay: false,
    endTime: null,
    url: 'https://example.test/x',
    bookingUrl: null,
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
  it('keeps unrelated stage nights apart but groups repeat dates at the same venue', () => {
    const out = groupShowings([
      ev('Open Mic', 'Grand', '2026-12-18', 1, { categories: ['music'] }),
      ev('Open Mic', 'Grand', '2026-12-19', 1, { categories: ['music'] }),
      ev('Open Mic', 'Grand', '2026-12-20', 1, { categories: ['comedy-theatre'] }),
      ev('Open Mic', 'Royal', '2026-12-20', 2, { categories: ['music'] }),
    ]);
    expect(out).toHaveLength(3);
    expect(out[0].alsoAt).toHaveLength(1);
  });

  it('folds the same title at several venues into the nearest listing', () => {
    const list = [
      ev('Starfall Rising', 'Larkmoor Picturehouse', '2026-12-18', 12),
      ev('Rhyme Time', 'Larkmoor Library', '2026-12-18', 3, { categories: ['family'] }),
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

  it('keeps a library workshop and a cinema listing with the same title apart', () => {
    const out = groupShowings([
      ev('The Workshop', 'Larkmoor Library', '2026-12-18', 1, { categories: ['workshops', 'community'] }),
      ev('The Workshop', 'Fernby Cinema', '2026-12-18', 4, { categories: ['cinema'] }),
    ]);
    expect(out).toHaveLength(2);
    expect(out.every((e) => !e.alsoAt)).toBe(true);
  });
  it('keeps classes with the same title at different venues apart, but folds a class that repeats at one venue', () => {
    const w = (venue: string, day: string) => ev('Rhyme Time', venue, day, 1, { categories: ['family'] });
    expect(groupShowings([w('Larkmoor Library', '2026-12-18'), w('Fernby Library', '2026-12-18')])).toHaveLength(2);
    const same = groupShowings([w('Larkmoor Library', '2026-12-18'), w('Larkmoor Library', '2026-12-25')]);
    expect(same).toHaveLength(1);
    expect(same[0].alsoAt).toHaveLength(1);
  });
  it('keeps every alternative with its own title, format, time, venue, town, price and source', () => {
    const out = groupShowings([
      ev('North Star (IMAX)', 'Odeon', '2026-12-18', 2, { town: 'Larkmoor', startTime: '18:00', priceMin: 14, sources: [{ sourceId: 'a', label: 'Odeon', url: 'https://odeon.test/ns' }] }),
      ev('North Star (Subtitled)', 'Odeon', '2026-12-19', 3, { town: 'Fernby', startTime: '11:00', priceMin: 7.5, credits: ['datathistle'] }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].alsoAt![0]).toMatchObject({ title: 'North Star (Subtitled)', format: 'Subtitled', startTime: '11:00', venue: 'Odeon', town: 'Fernby', priceMin: 7.5, credits: ['datathistle'] });
    expect(out[0].alsoAt![0].sources).toHaveLength(1);
  });
  it('reads format tags from a title', () => {
    expect(showingFormat('North Star (Subtitled)')).toBe('Subtitled');
    expect(showingFormat('North Star - IMAX')).toBe('IMAX');
    expect(showingFormat('North Star (3D, Subtitled)')).toBe('3D, Subtitled');
    expect(showingFormat('North Star')).toBeNull();
  });

  describe('order', () => {
    // A Saturday 10:00 showing 10 km away, a nearer Sunday 19:00 one, and an unrelated Saturday 14:00 card.
    const list = () => [
      ev('Film A', 'Far Cinema', '2026-12-19', 10, { startTime: '10:00', start: '2026-12-19T10:00:00Z' }),
      ev('Film B', 'Near Cinema', '2026-12-19', 3, { startTime: '14:00', start: '2026-12-19T14:00:00Z' }),
      ev('Film A', 'Near Cinema', '2026-12-20', 2, { startTime: '19:00', start: '2026-12-20T19:00:00Z' }),
    ];
    it('by date: a film leads with the nearest cinema and sits at that showing', () => {
      const out = groupShowings(list(), 'earliest');
      expect(out.map((e) => `${e.title}@${e.startDate} ${e.startTime}`)).toEqual(['Film B@2026-12-19 14:00', 'Film A@2026-12-20 19:00']);
      expect(out[1].alsoAt![0].startDate).toBe('2026-12-19');
    });
    it('by date: anything else leads with its earliest showing', () => {
      const show = (date: string, km: number) => ev('Harbour Play', 'Playhouse', date, km, { categories: ['comedy-theatre'] });
      const [card] = groupShowings([show('2026-12-19', 10), show('2026-12-20', 2)], 'earliest');
      expect(card!.startDate).toBe('2026-12-19');
    });
    it('a cinema with no known distance comes after those with one', () => {
      for (const lead of ['earliest', 'nearest'] as const) {
        const [card] = groupShowings([ev('Film C', 'Somewhere', '2026-12-19', null as never), ev('Film C', 'Far Cinema', '2026-12-20', 49), ev('Film C', 'Near Cinema', '2026-12-22', 7), ev('Film C', 'Near Cinema', '2026-12-21', 7)], lead);
        expect([card!.venue, card!.startDate]).toEqual(['Near Cinema', '2026-12-21']);
        expect(card!.alsoAt!.map((s) => s.venue)).toEqual(['Near Cinema', 'Far Cinema', 'Somewhere']);
      }
    });
    it('by category: the lead stays the nearest showing', () => {
      const out = groupShowings(list(), 'nearest');
      expect(out[0].venue).toBe('Near Cinema');
      expect(out[0].startDate).toBe('2026-12-20');
    });
    it('puts a later card first when its lead is earlier, before any limit', () => {
      const out = groupShowings([ev('Late', 'X', '2026-12-21', 1, { start: '2026-12-21T19:00:00Z' }), ev('Early', 'Y', '2026-12-19', 9, { start: '2026-12-19T09:00:00Z', startTime: '09:00' }), ev('Late', 'Z', '2026-12-18', 9, { start: '2026-12-18T09:00:00Z', startTime: '09:00' })], 'earliest');
      // Both are films: each sits where its nearest showing does.
      expect(out.map((e) => e.title)).toEqual(['Early', 'Late']);
    });
  });
});
