import { describe, expect, it } from 'vitest';
import type { AgendaItem, EventOccurrence } from '@homewick/shared';
import { agendaExtras } from './agenda';
import { countDay, tomorrowOrder } from './counts';
import { coversWholeDay, dayAt, isNightAt, minutesAt, occDays, occursOn } from './time';

// Two zones far apart: whatever zone the machine running these is in, at least one of them is not its own.
const LONDON = 'Europe/London';
const AUCKLAND = 'Pacific/Auckland';
const at = (iso: string) => Date.parse(iso);

const timed = (start: string, end: string, title = 'Event') =>
  ({ id: title, title, allDay: false, source: 'local', occurrenceId: title, occurrenceStart: start, occurrenceEnd: end }) as EventOccurrence;
const allDay = (day: string) =>
  ({ id: 'a', title: 'All day', allDay: true, source: 'local', occurrenceId: 'a', occurrenceStart: day, occurrenceEnd: day }) as EventOccurrence;

describe('the time on the wall is the household’s', () => {
  it('reads the date and time in the zone given, summer and winter', () => {
    expect([dayAt(at('2027-06-15T23:30:00Z'), LONDON), minutesAt(at('2027-06-15T23:30:00Z'), LONDON)]).toEqual(['2027-06-16', 30]);
    expect([dayAt(at('2027-01-15T23:30:00Z'), LONDON), minutesAt(at('2027-01-15T23:30:00Z'), LONDON)]).toEqual(['2027-01-15', 23 * 60 + 30]);
    expect([dayAt(at('2027-06-15T12:00:00Z'), AUCKLAND), minutesAt(at('2027-06-15T12:00:00Z'), AUCKLAND)]).toEqual(['2027-06-16', 0]);
  });

  it('uses the screen’s own clock when the household has no zone, or one the browser does not know', () => {
    const local = new Date(2027, 5, 15, 23, 30).getTime();
    for (const zone of [undefined, '', 'Not/AZone']) {
      expect([dayAt(local, zone), minutesAt(local, zone)]).toEqual(['2027-06-15', 23 * 60 + 30]);
      expect(isNightAt(local, '21:30', '06:30', zone)).toBe(true);
    }
  });

  it('dims by the household’s hours', () => {
    const night = (iso: string, zone: string) => isNightAt(at(iso), '21:30', '06:30', zone);
    expect(night('2027-06-15T20:29:00Z', LONDON)).toBe(false);
    expect(night('2027-06-15T20:30:00Z', LONDON)).toBe(true);
    expect(night('2027-06-16T05:29:00Z', LONDON)).toBe(true);
    expect(night('2027-06-16T05:30:00Z', LONDON)).toBe(false);
    expect(night('2027-06-15T12:00:00Z', AUCKLAND)).toBe(true);
  });

  it('puts an event on the household’s day', () => {
    // Half past midnight on the 16th in London is still the 15th in UTC, and the middle of the 16th in Auckland.
    const late = timed('2027-06-15T23:30:00Z', '2027-06-16T00:30:00Z', 'Late flight');
    expect(occDays(late, LONDON)).toEqual({ first: '2027-06-16', last: '2027-06-16' });
    expect(occursOn(late, '2027-06-15', LONDON)).toBe(false);
    expect(tomorrowOrder([late], '2027-06-16', LONDON)).toEqual([late]);
    expect(countDay([late], '2027-06-16', () => false, LONDON)).toEqual({ timed: 1, allDay: 0, remaining: 1 });
    // Ending at the household's midnight, it does not touch the next day.
    expect(occDays(timed('2027-06-15T21:00:00Z', '2027-06-15T23:00:00Z'), LONDON).last).toBe('2027-06-15');
    // All-day events are dates, the same in every zone.
    expect(occDays(allDay('2027-06-16'), AUCKLAND)).toEqual({ first: '2027-06-16', last: '2027-06-16' });
    // Whole of the 16th in London, with something of the 15th and 17th.
    expect(coversWholeDay(timed('2027-06-15T22:30:00Z', '2027-06-16T23:30:00Z'), '2027-06-16', LONDON)).toBe(true);
  });

  it('spots a thing already typed into the calendar on the household’s day', () => {
    const vet = { module: 'pets', id: 'v1', date: '2027-06-16', title: 'Vet for Biscuit', adultOnly: false, hiddenFrom: [] } as unknown as AgendaItem;
    const typed = timed('2027-06-15T23:20:00Z', '2027-06-15T23:50:00Z', 'Vet for Biscuit'); // all of it on the 15th in UTC
    expect(agendaExtras([vet], [typed], [], '2027-06-15', '2027-06-20', LONDON).size).toBe(0);
  });
});
