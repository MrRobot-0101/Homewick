import { describe, expect, it } from 'vitest';
import { sessionEnded } from './auth';

describe('sessionEnded', () => {
  it('is true when the person signed in changes or goes', () => {
    expect(sessionEnded('a', null)).toBe(true);
    expect(sessionEnded('a', 'b')).toBe(true);
  });
  it('is false on first load, when nothing changed, and when someone signs in from signed out', () => {
    expect(sessionEnded(undefined, 'a')).toBe(false);
    expect(sessionEnded('a', 'a')).toBe(false);
    expect(sessionEnded(null, 'a')).toBe(false);
    expect(sessionEnded(null, null)).toBe(false);
  });
});
