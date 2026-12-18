import { describe, expect, it } from 'vitest';
import { schoolFree, termDay, termRuns } from './demo-calendar.js';
import { addDays, weekday } from './util.js';

describe('the demo calendar\'s term time', () => {
  it('treats Christmas Day, Boxing Day, New Year\'s Day, the summer and given breaks as holidays', () => {
    for (const d of ['2026-12-25', '2026-12-26', '2027-01-01', '2027-08-10']) expect(schoolFree(d)).toBe(true);
    expect(schoolFree('2027-03-02')).toBe(false);
    expect(schoolFree('2027-02-17', [{ start: '2027-02-15', end: '2027-02-19' }])).toBe(true);
  });

  it('puts a one-off school event on a weekday in term, never on Christmas Day (Friday 25 December 2026)', () => {
    const o = termDay('2026-12-18', [], 7, [5]); // the Friday a week away is Christmas Day
    const d = addDays('2026-12-18', o);
    expect(d).toBe('2027-01-08');
    expect(weekday(d)).toBe(5);
  });

  it('splits a weekday routine around the holidays, each run ending the day before one starts', () => {
    const runs = termRuns('2026-12-14', [], [1, 2, 3, 4, 5], 0, 60);
    expect(runs[0]).toEqual({ first: 0, until: '2026-12-19' });
    expect(runs[1]).toEqual({ first: 21, until: null });
    expect(addDays('2026-12-14', 21)).toBe('2027-01-04'); // the first Monday of the new term
  });
});
