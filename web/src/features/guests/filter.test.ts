import { describe, expect, it } from 'vitest';
import type { Guest } from '@homewick/shared';
import { filterGuests, newGuestName, guestOnEnter } from './filter';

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

describe('guestOnEnter', () => {
  const saved = ['Brian', 'Anna', 'Briony'].map((name) => ({ id: name.toLowerCase(), name }) as Guest);

  it('adds a new name as typed, rather than a saved guest whose name contains it', () => {
    expect(guestOnEnter(saved, 'Ian', [], true)).toEqual({ add: 'Ian' });
    expect(guestOnEnter(saved, ' Annie ', [], true)).toEqual({ add: 'Annie' });
  });

  it('adds nobody while a saved name starts with what was typed', () => {
    expect(guestOnEnter(saved, 'Bri', [], true)).toBeNull();
    expect(guestOnEnter(saved, ' ann ', [], true)).toBeNull();
    expect(guestOnEnter(saved, 'Bria', ['brian'], true)).toBeNull();
  });

  it('adds nobody while a later word of a saved name starts with what was typed', () => {
    const family = [g('jean', 'Grandma Jean'), g('jim', 'Grandad  Jim'), g('may', 'Auntie May'), g('sam', 'Sam Van Dyke')];
    for (const text of ['Jean', 'je', 'Jim', 'May', 'Van Dyke']) expect(guestOnEnter(family, text, [], true), text).toBeNull();
    expect(guestOnEnter(family, 'Jean', ['jean'], true)).toBeNull();
    expect(guestOnEnter(family, 'Ean', [], true)).toEqual({ add: 'Ean' });
  });

  it('picks the saved guest of exactly that name, once', () => {
    expect(guestOnEnter(saved, 'anna', [], true)).toEqual({ pick: 'anna' });
    expect(guestOnEnter(saved, 'Anna', ['anna'], true)).toBeNull();
    expect(guestOnEnter(saved, '  ', [], true)).toBeNull();
  });

  it('picks for a child only when one saved guest can be meant', () => {
    expect(guestOnEnter(saved, 'ian', [], false)).toEqual({ pick: 'brian' });
    expect(guestOnEnter(saved, 'bri', [], false)).toBeNull();
    expect(guestOnEnter(saved, 'Zed', [], false)).toBeNull();
  });
});
