/**
 * Amounts typed into Money, Our home, Vehicles, Renewals and Discover (web/src/lib/typedNumber.ts):
 * "12,50" is twelve pounds fifty, never £1,250.
 */
import { describe, expect, it } from 'vitest';
import { parseTypedNumber } from '../../../web/src/lib/typedNumber';
import { parseAmount as moneyAmount } from '../../../web/src/features/money/format';
import { parseNum } from '../../../web/src/features/vehicles/format';

describe('typed numbers', () => {
  it('reads a comma before one or two digits as a decimal comma', () => {
    expect(parseTypedNumber('12,50')).toBe(12.5);
    expect(parseTypedNumber('£12,5')).toBe(12.5);
    expect(parseTypedNumber('1.234,56')).toBe(1234.56);
    expect(parseTypedNumber(',99')).toBe(0.99);
    expect(parseTypedNumber('-3,20')).toBe(-3.2);
  });

  it('still reads thousands commas the British way', () => {
    expect(parseTypedNumber('1,250')).toBe(1250);
    expect(parseTypedNumber('£1,249.99')).toBe(1249.99);
    expect(parseTypedNumber('12,345,678')).toBe(12345678);
    expect(parseTypedNumber(' 7.20 ')).toBe(7.2);
    expect(parseTypedNumber('£7.20')).toBe(7.2);
  });

  it('refuses commas that are neither, rather than guessing', () => {
    expect(parseTypedNumber('1,2345')).toBeNaN();
    expect(parseTypedNumber('12,5,0')).toBeNaN();
    expect(parseTypedNumber('1,234,5')).toBeNaN();
    expect(parseTypedNumber('abc')).toBeNaN();
    expect(parseTypedNumber('')).toBeNull();
    expect(parseTypedNumber('  ')).toBeNull();
  });

  it('Money and Vehicles use it', () => {
    expect(moneyAmount('12,50')).toBe(12.5);
    expect(parseNum('12,50')).toBe(12.5);
  });
});
