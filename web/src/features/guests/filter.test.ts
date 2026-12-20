import { describe, expect, it } from 'vitest';
import type { Guest } from '@homewick/shared';
import { filterGuests, newGuestName } from './filter';

const g = (id: string, name: string): Guest => ({ id, name, createdAt: '', updatedAt: '' });
const guests = [g('1', 'Nan'), g('2', 'Grandad Jim'), g('3', 'Anna'), g('4', 'The Smiths')];

describe('filterGuests', () => {
  it('lists everyone for a blank box, minus those picked', () => {
    expect(filterGuests(guests, '', ['1']).map((x) => x.id)).toEqual(['2', '3', '4']);
  });
  it('puts names starting with the text first, ignoring case', () => {
    expect(filterGuests(guests, 'AN').map((x) => x.name)).toEqual(['Anna', 'Nan', 'Grandad Jim']);
  });
  it('finds nothing for a stranger', () => {
    expect(filterGuests(guests, 'zed')).toEqual([]);
  });
});

describe('newGuestName', () => {
  it('offers a tidy new name', () => {
    expect(newGuestName(guests, '  Auntie   May ')).toBe('Auntie May');
  });
  it('does not offer an existing name or nothing', () => {
    expect(newGuestName(guests, 'nan')).toBeNull();
    expect(newGuestName(guests, '  ')).toBeNull();
    expect(newGuestName(guests, 'x'.repeat(61))).toBeNull();
  });
});
