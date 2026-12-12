/** Our home → meter readings: a reading far above the usual gets "is this right?" (web/src/features/house/readings.ts). */
import { describe, expect, it } from 'vitest';
import { muchHigherThanUsual } from '../../../web/src/features/house/readings';

const r = (date: string, value: number, usage: number | null = null, days: number | null = null) => ({ date, time: '12:00', value, usage, days });
// About 10 kWh a day for a month.
const history = [r('2026-11-01', 45_000), r('2026-11-15', 45_140, 140, 14), r('2026-11-29', 45_311, 171, 14), r('2026-12-01', 45_331, 20, 2)];

describe('meter readings: much higher than usual', () => {
  it('questions an extra digit', () => {
    const high = muchHigherThanUsual(history, 453_310, '2026-12-03', '12:00');
    expect(high).toMatchObject({ used: 407_979, days: 2 });
    expect(high!.usualPerDay).toBeCloseTo(11.03, 1);
  });
  it('leaves normal readings, and a few busy days, alone', () => {
    expect(muchHigherThanUsual(history, 45_360, '2026-12-03', '12:00')).toBeNull();
    expect(muchHigherThanUsual(history, 45_400, '2026-12-03', '12:00')).toBeNull(); // 35 a day for two days: a busy weekend
    expect(muchHigherThanUsual(history, 45_000, '2026-12-03', '12:00')).toBeNull(); // lower: its own question
  });
  it('with little history, questions a reading five times the last one', () => {
    expect(muchHigherThanUsual([r('2026-12-01', 45_331)], 453_310, '2026-12-03', '12:00')).not.toBeNull();
    expect(muchHigherThanUsual([r('2026-12-01', 45_331)], 45_900, '2026-12-03', '12:00')).toBeNull();
    expect(muchHigherThanUsual([], 100, '2026-12-03', '12:00')).toBeNull();
  });
});
