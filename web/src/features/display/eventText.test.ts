import { describe, expect, it } from 'vitest';
import type { EventOccurrence } from '@homewick/shared';
import { countdownText, whenText } from './eventText';

const LONDON = 'Europe/London';
const fmt = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: LONDON, hour: '2-digit', minute: '2-digit' }).format(d);
const ev = (occurrenceStart: string, occurrenceEnd: string) =>
  ({ occurrenceStart, occurrenceEnd, allDay: occurrenceStart.length === 10 }) as EventOccurrence;
/** Midday in London on Tuesday 16 June 2026. */
const noon = Date.parse('2026-06-16T11:00:00Z');

describe('when an event is', () => {
  it.each([
    ['2026-06-16T13:00:00Z', '2026-06-16T14:30:00Z', '14:00 – 15:30'],
    ['2026-06-16T13:00:00Z', '2026-06-16T13:00:00Z', '14:00'],
    // Ends exactly at midnight: still one day.
    ['2026-06-16T21:00:00Z', '2026-06-16T23:00:00Z', '22:00 – 00:00'],
    ['2026-06-16T17:00:00Z', '2026-06-18T09:00:00Z', 'Tue 16 June, 18:00 – Thu 18 June, 10:00'],
    ['2026-06-17', '2026-06-17', 'All day'],
    ['2026-06-17', '2026-06-19', 'Wed 17 June – Fri 19 June'],
  ])('%s to %s is "%s"', (start, end, text) => expect(whenText(ev(start, end), fmt, LONDON)).toBe(text));
});

describe('the countdown', () => {
  it.each([
    ['2026-06-16T11:25:00Z', '2026-06-16T12:00:00Z', 'In 25 min'],
    ['2026-06-16T13:15:00Z', '2026-06-16T14:00:00Z', 'In 2 hr 15 min'],
    ['2026-06-16T10:00:00Z', '2026-06-16T11:40:00Z', 'On now, ends in 40 min'],
    ['2026-06-16T10:00:00Z', '2026-06-19T10:00:00Z', 'On now, until Fri 19 June'],
    ['2026-06-16T09:00:00Z', '2026-06-16T10:00:00Z', 'Finished'],
    // 00:30 the next day in London, although 23:30 on the 16th in UTC.
    ['2026-06-16T23:30:00Z', '2026-06-17T00:00:00Z', 'Tomorrow'],
    ['2026-06-19T09:00:00Z', '2026-06-19T10:00:00Z', 'In 3 days'],
    ['2026-06-16', '2026-06-16', 'Today'],
    ['2026-06-17', '2026-06-17', 'Tomorrow'],
    ['2026-06-15', '2026-06-18', 'On now, until Thu 18 June'],
    ['2026-06-15', '2026-06-16', 'On now, last day'],
  ])('%s to %s is "%s"', (start, end, text) => expect(countdownText(ev(start, end), noon, LONDON)).toBe(text));

  it('counts something early tomorrow in hours late in the evening', () => {
    const late = Date.parse('2026-06-16T21:00:00Z');
    expect(countdownText(ev('2026-06-17T05:00:00Z', '2026-06-17T06:00:00Z'), late, LONDON)).toBe('In 8 hrs');
  });
});
