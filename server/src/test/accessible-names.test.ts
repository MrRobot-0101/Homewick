/**
 * Accessible names keep the words people can see (WCAG 2.5.3 "Label in Name").
 *
 * The web app builds `aria-label`s for event bars, list rows and tiles with `labelInName`: the visible text
 * first, in order, then the context a screen reader needs. Speech control ("click School run") and axe-core's
 * label-content-name-mismatch check both rely on the visible words appearing together in the name.
 */
import { describe, expect, it } from 'vitest';
import { labelInName, nameContainsLabel, nameWords } from '@homewick/shared';

describe('labelInName', () => {
  it('starts with the visible text, then adds the context', () => {
    expect(labelInName('School run', '08:30 – 08:55', 'at Ashgrove Primary School')).toBe('School run, 08:30 – 08:55, at Ashgrove Primary School');
    expect(labelInName(['08:30', 'School run'], 'Monday 7 December', '08:30 – 08:55')).toBe('08:30, School run, Monday 7 December, 08:30 – 08:55');
  });

  it('skips empty pieces and extra pieces that only repeat what is visible', () => {
    expect(labelInName(['Bananas', null, undefined, false, '', '  '], 'Bananas', 'edit')).toBe('Bananas, edit');
    expect(labelInName('School run', 'school  RUN', 'Monday 7 December', 'Monday 7 December')).toBe('School run, Monday 7 December');
  });

  it('tidies white space inside the pieces', () => {
    expect(labelInName('  Living\n room ', 'show the room')).toBe('Living room, show the room');
  });

  it('always contains the visible words together and in order', () => {
    const cases: [string[], string[]][] = [
      [['08:30', 'School run'], ['Monday 7 December', '08:30 – 08:55', 'at Ashgrove Primary School']],
      [['17:00 – 17:45', 'Swimming lessons', 'Sports & clubs', 'Larkmoor Leisure Pool', '+1'], ['Tuesday 8 December', 'repeats', 'with Maya and Finn']],
      [['21°', 'Living room', '2 lights on · 45% humidity'], ['show the room']],
      [['On this day, 2025', 'A year ago · Sea mist rolling in'], ['open the album']],
    ];
    for (const [visible, extra] of cases) {
      const name = labelInName(visible, ...extra);
      expect(name.startsWith(visible[0])).toBe(true);
      // As a page shows it: the pieces one after another, with or without punctuation.
      expect(nameContainsLabel(name, visible.join(' '))).toBe(true);
    }
  });
});

describe('nameContainsLabel', () => {
  it('compares words, ignoring case, punctuation and symbols', () => {
    expect(nameWords('08:30 – 08:55, School run!')).toEqual(['08', '30', '08', '55', 'school', 'run']);
    expect(nameContainsLabel('Bananas, 6, edit', 'Bananas 6')).toBe(true);
    expect(nameContainsLabel('School run, Monday 7 December', 'SCHOOL RUN')).toBe(true);
  });

  it('fails a name that hides the visible text, reorders it or splits it up', () => {
    expect(nameContainsLabel('Edit Bananas', 'Bananas 6')).toBe(false);
    expect(nameContainsLabel('School run, Monday 7 December, 08:30', '08:30 School run')).toBe(false);
    expect(nameContainsLabel('Living room: open', '21° Living room')).toBe(false);
  });

  it('passes when there is no visible text to match', () => {
    expect(nameContainsLabel('Close', '')).toBe(true);
    expect(nameContainsLabel('Close', '✕')).toBe(true);
  });
});
