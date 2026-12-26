import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '@homewick/shared';
import { expandEvent } from './recurrence';

const event = (rrule: string, start = '2026-12-07'): CalendarEvent =>
  ({ id: 'ev1', title: 'Swimming', allDay: true, start, end: start, rrule, exdates: [], memberIds: [] }) as unknown as CalendarEvent;

describe('painting a repeating event before the server answers', () => {
  it('gives up at once on a rule that can never match', () => {
    const before = performance.now();
    // Every seventh day from a Monday is a Monday, never a Sunday.
    for (const rule of ['FREQ=DAILY;INTERVAL=7;BYDAY=SU', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30']) {
      for (let range = 0; range < 4; range++) expect(expandEvent(event(rule), '2026-12-01', '2026-12-31')).toEqual([]);
    }
    expect(performance.now() - before).toBeLessThan(8000);
  });
  it('still shows a series that began years ago', () => {
    expect(expandEvent(event('FREQ=DAILY', '2000-01-01'), '2026-12-01', '2026-12-07')).toHaveLength(7);
    expect(expandEvent(event('FREQ=WEEKLY;BYDAY=MO', '2001-01-01'), '2026-12-01', '2026-12-31').map((o) => o.occurrenceStart)).toEqual(['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']);
    expect(expandEvent(event('FREQ=YEARLY', '1950-12-25'), '2026-12-01', '2026-12-31')).toHaveLength(1);
    expect(expandEvent(event('FREQ=MONTHLY;BYDAY=2TU;COUNT=40', '2025-01-14'), '2026-12-01', '2026-12-31').map((o) => o.occurrenceStart)).toEqual(['2026-12-08']);
  });
});
