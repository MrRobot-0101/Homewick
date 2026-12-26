import { describe, expect, it } from 'vitest';
import type { MedicineLog } from '@homewick/shared';
import { doseChoices, logBody, takenInstant } from './doses';

const log = (time: string, status: MedicineLog['status'], date = '2026-12-07') => ({ date, time, status }) as MedicineLog;
const times = ['08:00', '14:00', '20:00'];

describe('which dose is being ticked off', () => {
  it('starts on the first one due with nothing logged, and leaves out those taken today', () => {
    expect(doseChoices({ times, recentLogs: [] }, '2026-12-07', '15:00')).toEqual({ times, first: '08:00' });
    expect(doseChoices({ times, recentLogs: [log('08:00', 'taken'), log('14:00', 'undone'), log('20:00', 'taken', '2026-12-06')] }, '2026-12-07', '15:00')).toEqual({ times: ['14:00', '20:00'], first: '14:00' });
    // A skipped one can still be taken after all, but is not the one offered first.
    expect(doseChoices({ times, recentLogs: [log('08:00', 'skipped')] }, '2026-12-07', '09:00')).toEqual({ times, first: '14:00' });
  });
});

describe('logging a dose', () => {
  it('says which day’s list a scheduled dose was on', () => {
    expect(logBody({ schedule: 'daily', time: '20:00', date: '2026-12-07' })).toEqual({ time: '20:00', date: '2026-12-07' });
    expect(logBody({ schedule: 'daily', date: '2026-12-07' }, { time: '08:00', status: 'skipped' })).toEqual({ date: '2026-12-07', time: '08:00', status: 'skipped' });
    // An as-needed dose is taken now, whenever the list was made.
    expect(logBody({ schedule: 'as-needed', date: '2026-12-07' })).toEqual({});
  });

  it('reads a time as the clock at home shows it, wherever the phone is', () => {
    // 23:30 in London on 7 December, already the 8th in Madrid.
    const now = Date.parse('2026-12-07T23:30:00Z');
    expect(takenInstant('23:30', now, 'Europe/London').toISOString()).toBe('2026-12-07T23:30:00.000Z');
    expect(takenInstant('08:00', now, 'America/New_York').toISOString()).toBe('2026-12-07T13:00:00.000Z');
    // The night the clocks go back, 01:30 comes twice: once both have passed, the later one is meant.
    expect(takenInstant('01:30', Date.parse('2026-10-25T01:40:00Z'), 'Europe/London').toISOString()).toBe('2026-10-25T01:30:00.000Z');
    expect(takenInstant('01:30', Date.parse('2026-10-25T00:40:00Z'), 'Europe/London').toISOString()).toBe('2026-10-25T00:30:00.000Z');
  });
});
