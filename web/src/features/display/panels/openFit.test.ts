import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { EventOccurrence } from '@homewick/shared';
import { makeRoom } from './Today';
import { UpcomingPanel, densityOpen, keepRead } from './Upcoming';

vi.mock('../../../lib/hooks', async (original) => ({
  ...(await original<typeof import('../../../lib/hooks')>()),
  useSettings: () => undefined,
  useCategories: () => [],
  useTimeFormatter: () => (d: Date) => d.toISOString().slice(11, 16),
}));
vi.mock('../openEvent', () => ({ useOpenEvent: () => ({ open: null, toggle: () => undefined }) }));

describe('Coming up with something that runs overnight', () => {
  it('shows when it ends on the second day, before that day’s other things', () => {
    const event = (id: string, title: string, start: string, end: string) =>
      ({ id, title, start, end, occurrenceId: id, occurrenceStart: start, occurrenceEnd: end, allDay: false, location: '', categoryId: null, memberIds: [] }) as unknown as EventOccurrence;
    const events = [event('dawn', 'Early swim', '2026-12-13T07:00:00.000Z', '2026-12-13T08:00:00.000Z'), event('night', 'Night shift', '2026-12-12T22:00:00.000Z', '2026-12-13T06:00:00.000Z')];
    const html = renderToStaticMarkup(createElement(UpcomingPanel, { day: '2026-12-11', events, calendarLoaded: true, agenda: [], holidays: [], wide: false }));
    const lines = [...html.matchAll(/<time>(.*?)<\/time><span class="wd-up__title">(.*?)<\/span>/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(lines).toEqual(['22:00 Night shift', 'until 06:00 Night shift', '07:00 Early swim']);
  });
});

describe('making room in Today', () => {
  const full = [
    { t: 'event', key: 'swim' },
    { t: 'event', key: 'lunch' },
    { t: 'heading', key: 'fri' },
    { t: 'tomorrow', key: 'dentist' },
    { t: 'tomorrow', key: 'party' },
  ];
  const keys = (shown: number[], open: string | null, trim = 0) => makeRoom(shown.map((i) => full[i]!), full, trim, open).map((i) => i.key);

  it('keeps the opened event, under its heading, in its own place', () => {
    expect(keys([0], 'party')).toEqual(['swim', 'fri', 'party']);
    expect(keys([1], 'swim')).toEqual(['swim', 'lunch']);
  });
  it('changes nothing when it is already there, or nothing is open', () => {
    expect(keys([0, 1], 'lunch')).toEqual(['swim', 'lunch']);
    expect(keys([0], null)).toEqual(['swim']);
    expect(keys([0], 'gone')).toEqual(['swim']);
  });
  it('trims from the end, and never ends on a heading', () => {
    expect(keys([0, 1, 2, 3, 4], null, 1)).toEqual(['swim', 'lunch', 'fri', 'dentist']);
    expect(keys([0, 1, 2, 3, 4], null, 2)).toEqual(['swim', 'lunch']);
    expect(keys([0, 1, 2, 3, 4], null, 9)).toEqual(['swim']);
  });
  it('lets the all-day things go first while one is open, then trims from the far end', () => {
    const day = [{ t: 'chips', key: 'chips' }, ...['a', 'b', 'c', 'd', 'e'].map((key) => ({ t: 'event', key }))];
    const left = (trim: number) => makeRoom(day, day, trim, 'd').map((i) => i.key).join(' ');
    expect([0, 1, 2, 3, 4, 5, 9].map(left)).toEqual(['chips a b c d e', 'a b c d e', 'b c d e', 'c d e', 'c d', 'd', 'd']);
  });
});

describe('making room in Coming up', () => {
  const day = (date: string, n: number) => ({ date, events: Array.from({ length: n }) });
  const days = [day('17', 2), day('18', 0), day('19', 5), day('20', 1), day('21', 4)];
  const busy = days.filter((d) => d.events.length);
  const at = (open: string, step: number) => {
    const { rows, caps, dropped } = densityOpen(days, busy, days.find((d) => d.date === open)!, step);
    return { rows: rows.map((r) => `${r.date}:${caps.get(r.date)}`).join(' '), dropped };
  };

  it('shows all of the opened day, and the others give way from the far end', () => {
    expect(at('19', 0)).toEqual({ rows: '17:2 18:0 19:5 20:1 21:3', dropped: 0 });
    expect(at('19', 1).rows).toBe('17:2 19:5 20:1 21:3');
    expect(at('19', 2).rows).toBe('17:1 19:5 20:1 21:1');
    expect(at('19', 3)).toEqual({ rows: '17:1 19:5 20:1', dropped: 1 });
    expect(at('21', 4)).toEqual({ rows: '17:1 21:4', dropped: 2 });
  });
  it('never cuts the event being read', () => {
    const events = ['a', 'b', 'c', 'd'].map((key) => ({ key }));
    const left = (cap: number) => keepRead(events, cap, 'c').map((e) => e.key).join('');
    expect([4, 3, 2, 1].map(left)).toEqual(['abcd', 'abc', 'ac', 'c']);
  });
  it('cuts the opened day itself only once it is alone, and never to nothing', () => {
    expect(at('19', 5)).toEqual({ rows: '19:5', dropped: 3 });
    expect(at('19', 7).rows).toBe('19:3');
    expect(at('19', 40).rows).toBe('19:1');
  });
});
