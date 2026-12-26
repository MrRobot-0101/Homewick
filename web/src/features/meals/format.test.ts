import { describe, expect, it } from 'vitest';
import { dayAndDate, longDate, niceDate } from './format';

describe('a stored date in the kitchen', () => {
  it('is written in words', () => {
    expect(longDate('2026-12-07')).toBe('7 December 2026');
  });
  it('that does not exist is shown as stored, without stopping the page', () => {
    for (const bad of ['2025-99-99', '2026-11-31']) for (const show of [longDate, niceDate, dayAndDate]) expect(show(bad)).toBe(bad);
  });
});
