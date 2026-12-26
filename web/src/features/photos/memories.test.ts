import { describe, expect, it } from 'vitest';
import type { Photo } from '@homewick/shared';
import { describe as homeCaption } from '../home/PhotoMemory';
import { yearsAgoLabel } from './format';

/** A photo that came with no camera date, put in the app long after the day it shows. */
const scan = (memoryDate: string, memoryYear: number) => ({ takenAt: null, createdAt: '2026-03-02T10:00:00.000Z', memoryDate, memoryYear }) as Photo;

describe('how long ago a memory was', () => {
  const now = new Date(2026, 7, 14, 12);

  it('goes by the day the server found it under, not the day it was added', () => {
    expect(yearsAgoLabel(scan('2023-08-14', 2023), now)).toBe('3 years ago');
    expect(homeCaption(scan('2023-08-14', 2023), now)).toEqual({ title: 'On this day, 2023', ago: '3 years ago' });
    expect(homeCaption(scan('2023-08-12', 2023), now)).toEqual({ title: 'This week in 2023', ago: '3 years ago' });
  });

  it('counts from the year whose week it was found in, across a new year', () => {
    const january = new Date(2027, 0, 2, 12);
    expect(yearsAgoLabel(scan('2024-12-31', 2025), january)).toBe('2 years ago');
    expect(homeCaption(scan('2024-12-31', 2025), january)).toEqual({ title: 'This week in 2024', ago: '2 years ago' });
  });

  it('still works with a server that does not say', () => {
    expect(yearsAgoLabel({ takenAt: '2024-08-14T09:00:00.000Z', createdAt: '2026-03-02T10:00:00.000Z' }, now)).toBe('2 years ago');
  });
});
