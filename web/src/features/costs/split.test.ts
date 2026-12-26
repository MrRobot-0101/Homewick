import { describe, expect, it } from 'vitest';
import { customGap, equalShares, gapText, paidSummary, parsePounds, poundsShort, poundsText, toPence } from './split';

describe('equalShares', () => {
  it('gives leftover pennies to the first people', () => {
    expect(equalShares(10000, 3)).toEqual([3334, 3333, 3333]);
    expect(equalShares(10001, 3)).toEqual([3334, 3334, 3333]);
  });
  it('divides evenly when it can', () => {
    expect(equalShares(48000, 4)).toEqual([12000, 12000, 12000, 12000]);
  });
  it('always adds back up to the total', () => {
    for (const n of [1, 2, 3, 7, 11]) expect(equalShares(12345, n).reduce((a, b) => a + b, 0)).toBe(12345);
  });
  it('handles nobody', () => {
    expect(equalShares(100, 0)).toEqual([]);
  });
});

describe('parsePounds', () => {
  it('reads typed amounts', () => {
    expect(parsePounds('1,200.50')).toBe(1200.5);
    expect(parsePounds('£45')).toBe(45);
    expect(parsePounds('.5')).toBe(0.5);
  });
  it('is null when blank and NaN when wrong', () => {
    expect(parsePounds('  ')).toBeNull();
    expect(parsePounds('abc')).toBeNaN();
    expect(parsePounds('1.234')).toBeNaN();
    expect(parsePounds('-3')).toBeNaN();
  });

  it('reads a comma before the pence as a decimal point', () => {
    expect(parsePounds('12,50')).toBe(12.5);
    expect(parsePounds('1.234,56')).toBe(1234.56);
    expect(parsePounds('1,200')).toBe(1200);
    expect(parsePounds('12,5,0')).toBeNaN();
  });
});

describe('pence helpers', () => {
  it('rounds pounds to pence without drift', () => {
    expect(toPence(0.1 + 0.2)).toBe(30);
    expect(toPence(19.99)).toBe(1999);
  });
  it('formats money', () => {
    expect(poundsText(3334)).toBe('£33.34');
    expect(poundsShort(12000)).toBe('£120');
    expect(poundsShort(12050)).toBe('£120.50');
  });
  it('says how far a custom split is out', () => {
    expect(customGap(10000, [4000, 4000])).toBe(2000);
    expect(gapText(2000)).toBe('£20.00 left to share');
    expect(gapText(-500)).toBe('£5.00 too much');
    expect(gapText(0)).toBeNull();
  });
  it('summarises what has been paid', () => {
    expect(paidSummary(12000, 48000)).toBe('£120 of £480 paid · £360 to go');
    expect(paidSummary(48000, 48000)).toBe('All £480 paid');
  });
});
