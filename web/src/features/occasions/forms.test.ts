import { describe, expect, it } from 'vitest';
import { hiddenAfterChoosing } from './GiftEditor';
import { visibilityHint } from './NotesSection';

describe('choosing the occasion of a present', () => {
  it('hides a grown-up’s Christmas present from the children', () => {
    expect(hiddenAfterChoosing('christmas', false, true)).toBe(true);
  });
  it('otherwise leaves the switch as it was', () => {
    expect(hiddenAfterChoosing('birthday-1', false, true)).toBe(false);
    expect(hiddenAfterChoosing('', true, true)).toBe(true);
    expect(hiddenAfterChoosing('christmas', false, false)).toBe(false);
  });
});

describe('who a note says will read it', () => {
  it('does not promise that someone is left out on an occasion for the whole family', () => {
    expect(visibilityHint('adults', true)).not.toContain('never the person');
    expect(visibilityHint('adults', true)).toContain('All but…');
    expect(visibilityHint('adults', false)).toBe('Not children, and never the person it’s about.');
    expect(visibilityHint('everyone', true)).toContain('Including children');
  });
});
