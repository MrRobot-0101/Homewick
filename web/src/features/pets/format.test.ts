import { afterEach, describe, expect, it, vi } from 'vitest';
import { changedOnly, dayOf, doseSlot, lastDayFor, numberFrom } from './format';

describe('numbers typed into a box', () => {
  it('reads a decimal comma as a decimal, and commas between thousands as thousands', () => {
    expect(['0,5', '4,2', '2,5', '12,50', '0,125'].map(numberFrom)).toEqual([0.5, 4.2, 2.5, 12.5, 0.125]);
    expect(['1,250', '£1,250.50', ' 8 ', '1.5'].map(numberFrom)).toEqual([1250, 1250.5, 8, 1.5]);
    expect(['', 'two', '1,2,5'].map(numberFrom)).toEqual([null, null, null]);
  });
});

describe('saving an edit form', () => {
  it('sends only what was changed, so a stock that moved meanwhile is left alone', () => {
    const opened = { name: 'Inhaler', instructions: '', stock: 10, times: ['08:00'], endDate: null as string | null };
    expect(changedOnly({ ...opened, times: ['08:00'], instructions: 'With food' }, opened)).toEqual({ instructions: 'With food' });
    expect(changedOnly({ ...opened, stock: 38, endDate: '2026-12-30' }, opened)).toEqual({ stock: 38, endDate: '2026-12-30' });
  });
});

describe('ticking a pet’s dose', () => {
  it('says which day a timed dose was for; a treatment with a due date only is given today', () => {
    expect(doseSlot({ time: '20:00', date: '2026-12-07' })).toEqual({ time: '20:00', date: '2026-12-07' });
    expect(doseSlot({ time: null, date: '2026-12-01' })).toEqual({});
  });
});

describe('the day a dose was corrected', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('is the day on the clock shown beside it, not the day in Greenwich', () => {
    vi.stubEnv('TZ', 'Europe/London');
    expect(dayOf('2026-07-14T23:20:00.000Z')).toBe('2026-07-15');
    expect(dayOf('2026-12-14T23:20:00.000Z')).toBe('2026-12-14');
  });
});

describe('changing how often a medicine is given', () => {
  it('drops a last day already gone when it becomes "only when needed", and keeps one to come', () => {
    expect(lastDayFor('as-needed', '2026-05-10', '2026-06-01')).toBe('');
    expect(lastDayFor('as-needed', '2026-06-20', '2026-06-01')).toBe('2026-06-20');
    expect(lastDayFor('daily', '2026-05-10', '2026-06-01')).toBe('2026-05-10');
  });
});
