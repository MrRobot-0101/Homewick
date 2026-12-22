import { describe, expect, it } from 'vitest';
import type { EventOccurrence, ListWithItems } from '@homewick/shared';
import { countDay, dueTomorrow, splitText, todayMeta, tomorrowOrder } from './counts';

let n = 0;
function ev(over: Partial<EventOccurrence>): EventOccurrence {
  n += 1;
  return {
    id: `e${n}`, title: `Event ${n}`, description: '', location: '', categoryId: null, memberIds: [], allDay: false,
    start: '2026-12-18T09:00:00', end: '2026-12-18T10:00:00', rrule: null, exdates: [], reminders: [], albumId: null,
    source: 'local', feedId: null, createdBy: null, createdAt: '', updatedAt: '',
    occurrenceId: `e${n}:x`, occurrenceStart: '2026-12-18T09:00:00', occurrenceEnd: '2026-12-18T10:00:00', isRecurring: false,
    ...over,
  } as EventOccurrence;
}
const timed = (h: number, day = '2026-12-18') => ev({ occurrenceStart: `${day}T${String(h).padStart(2, '0')}:00:00`, occurrenceEnd: `${day}T${String(h).padStart(2, '0')}:45:00` });
const allDay = (title = 'Bin bags', day = '2026-12-18') => ev({ title, allDay: true, occurrenceStart: day, occurrenceEnd: day });

describe('countDay', () => {
  const day = '2026-12-18';
  const events = [timed(9), timed(12), timed(15), allDay(), ev({ source: 'birthday', allDay: true, occurrenceStart: day, occurrenceEnd: day }), timed(10, '2026-12-19')];
  it('splits timed and all-day, leaving birthdays and other days out', () => {
    const c = countDay(events, day, () => false);
    expect(c).toEqual({ timed: 3, allDay: 1, remaining: 3 });
  });
  it('counts what is still to come', () => {
    const cutoff = new Date('2026-12-18T13:00:00').getTime();
    const c = countDay(events, day, (e) => new Date(e.occurrenceEnd).getTime() <= cutoff);
    expect(c.remaining).toBe(1);
  });
});

describe('todayMeta', () => {
  it('shows the split', () => {
    expect(splitText(3, 1)).toBe('3 timed · 1 all day');
    expect(todayMeta({ timed: 3, allDay: 1, remaining: 3 }, 0)).toBe('3 timed · 1 all day');
    expect(todayMeta({ timed: 3, allDay: 0, remaining: 3 }, 0)).toBe('3 things on');
    expect(todayMeta({ timed: 1, allDay: 0, remaining: 1 }, 0)).toBe('');
  });
  it('keeps the all-day reminders after the timed events finish and never says all done', () => {
    const text = todayMeta({ timed: 3, allDay: 1, remaining: 0 }, 0);
    expect(text).toBe('No more timed events · 1 all day');
    expect(text.toLowerCase()).not.toContain('all done');
    expect(todayMeta({ timed: 2, allDay: 0, remaining: 0 }, 2)).toBe('2 earlier · No more timed events');
  });
  it('says what is still to come', () => {
    expect(todayMeta({ timed: 3, allDay: 1, remaining: 2 }, 1)).toBe('1 earlier · 2 to come · 1 all day');
    expect(todayMeta({ timed: 0, allDay: 2, remaining: 0 }, 0)).toBe('2 all day');
  });
});

describe('evening selection', () => {
  const tomorrow = '2026-12-19';
  it('puts the first appointment ahead of all-day things, then the rest in time order', () => {
    const late = timed(14, tomorrow);
    const first = timed(8, tomorrow);
    const out = tomorrowOrder([allDay('A', tomorrow), late, allDay('B', tomorrow), first, timed(9, '2026-12-20')], tomorrow);
    expect(out[0]).toBe(first);
    expect(out.slice(1).map((e) => e.allDay)).toEqual([true, true, false]);
    expect(out).toHaveLength(4);
  });
  it('lists open items due tomorrow only, from the lists passed in', () => {
    const item = (text: string, dueDate: string | null, done = false) => ({ text, dueDate, done }) as never;
    const lists = [
      { archived: false, items: [item('PE kit', tomorrow), item('Milk', null), item('Form', tomorrow, true), item('Reading book', '2026-12-20')] },
      { archived: true, items: [item('Old', tomorrow)] },
    ] as unknown as ListWithItems[];
    expect(dueTomorrow(lists, tomorrow)).toEqual(['PE kit']);
  });
});

describe('last update', () => {
  it('is worded plainly, with the day when it was not today', async () => {
    const { lastUpdateText } = await import('./kiosk');
    expect(lastUpdateText(null, () => '')).toBe('Waiting for the first update');
    expect(lastUpdateText(5000, () => ' 14:32 ', undefined, 6000)).toBe('Last updated 14:32');
    const monday = new Date(2026, 11, 21, 23, 50).getTime();
    expect(lastUpdateText(monday, () => '23:50', undefined, monday + 20 * 60_000)).toBe('Last updated Mon 21 Dec 23:50');
    // The household's day decides, not the screen's: 11:30 and 12:30 UTC are either side of midnight in Auckland, and the same day in London.
    const noon = Date.parse('2026-06-15T11:30:00Z');
    expect(lastUpdateText(noon, () => '23:30', 'Pacific/Auckland', noon + 60 * 60_000)).toBe('Last updated Mon 15 Jun 23:30');
    expect(lastUpdateText(noon, () => '12:30', 'Europe/London', noon + 60 * 60_000)).toBe('Last updated 12:30');
  });
});
