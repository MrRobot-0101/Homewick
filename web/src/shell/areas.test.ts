import { describe, expect, it } from 'vitest';
import { AREAS, forPerson } from './areas';

describe('menu labels', () => {
  const house = AREAS.find((a) => a.to === '/house')!;

  it('calls Our home "Emergency help" for a child, who opens only the emergency page there', () => {
    expect(forPerson(house, false, false).label).toBe('Emergency help');
  });

  it('keeps "Our home" for grown-ups and the wall display, and leaves other areas alone', () => {
    expect(forPerson(house, true, false).label).toBe('Our home');
    expect(forPerson(house, false, true).label).toBe('Our home');
    const chores = AREAS.find((a) => a.to === '/chores')!;
    expect(forPerson(chores, false, false)).toBe(chores);
  });
});
