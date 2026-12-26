import { describe, expect, it } from 'vitest';
import { parseMoney } from './format';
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

describe('the price of a present', () => {
  it('reads a comma before the pence as a decimal point', () => {
    expect(parseMoney('12,50')).toBe(12.5);
    expect(parseMoney('£1,250')).toBe(1250);
    expect(parseMoney(' 24.99 ')).toBe(24.99);
    expect(parseMoney('')).toBeNull();
    for (const bad of ['-5', '1.234', 'about 10', '12,5,0']) expect(parseMoney(bad), bad).toBeUndefined();
  });
});

describe('who a note says will read it', () => {
  it('does not promise that someone is left out on an occasion for the whole family', () => {
    expect(visibilityHint('adults', true)).not.toContain('never the person');
    expect(visibilityHint('adults', true)).toContain('All but…');
    expect(visibilityHint('adults', false)).toBe('Not children, and never the person it’s about.');
    expect(visibilityHint('everyone', true)).toContain('Including children');
  });
  it('does not promise that the person an occasion is about will see it', () => {
    expect(visibilityHint('everyone', false, 1)).toBe('Including children, but not the person it’s about.');
    expect(visibilityHint('everyone', false, 2)).toContain('not the people');
    expect(visibilityHint('everyone', false, 0)).toBe('Including children.');
    expect(visibilityHint('everyone', true, 0)).toBe('Including children.');
  });
});
