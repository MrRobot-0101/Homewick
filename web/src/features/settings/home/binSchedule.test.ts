import { describe, expect, it } from 'vitest';
import { upcomingDates } from '../../chores/recurrence';
import { binMoved, collectionDates, scheduledDates } from './binSchedule';

describe('repeat rules worked out in the browser', () => {
  it('give up at once on a bin or chore rule that can never match', () => {
    const before = performance.now();
    const never = 'FREQ=DAILY;INTERVAL=7;BYDAY=SU';
    for (let bin = 0; bin < 4; bin++) {
      expect(scheduledDates({ rrule: never, startDate: '2026-12-07' }, '2026-12-07', 4)).toEqual([]);
      upcomingDates(never, '2026-12-07', '2026-12-07', 4);
    }
    // A daily rule that began in the year 100.
    for (let bin = 0; bin < 2; bin++) scheduledDates({ rrule: 'FREQ=DAILY', startDate: '0100-01-01' }, '2026-12-07', 4);
    expect(performance.now() - before).toBeLessThan(10_000);
  });
  it('still give the coming collections', () => {
    expect(scheduledDates({ rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: '2020-01-02' }, '2026-12-01', 3)).toEqual(['2026-12-10', '2026-12-24', '2027-01-07']);
    expect(collectionDates({ rrule: 'FREQ=WEEKLY;BYDAY=TH', startDate: '2026-01-01', knownDates: ['2026-12-03'] }, '2026-12-01', 3)).toEqual(['2026-12-03', '2026-12-10', '2026-12-17']);
    expect(upcomingDates('FREQ=DAILY', '2016-01-01', '2026-01-01', 2).map((d) => d.date)).toEqual(['2026-01-01', '2026-01-02']);
    expect(upcomingDates('FREQ=DAILY', '2016-01-01', '2026-01-01', 1)[0]!.index).toBe(3653);
  });
});

describe('which bins on a day were moved', () => {
  const bins = [
    { id: 'r', name: 'Recycling', color: '#000000', icon: '', moved: true },
    { id: 'f', name: 'Food waste', color: '#000000', icon: '' },
  ];

  it('is told bin by bin', () => {
    const day = { date: '2026-12-09', bins, moved: true };
    expect([binMoved(day, 'r'), binMoved(day, 'f')]).toEqual([true, false]);
  });

  it('goes by the day when an older server marks no bin', () => {
    const day = { date: '2026-12-09', bins: bins.map(({ moved: _moved, ...b }) => b), moved: true };
    expect(binMoved(day, 'f')).toBe(true);
    expect(binMoved({ ...day, moved: false }, 'f')).toBe(false);
  });
});
