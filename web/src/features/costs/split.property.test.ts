/**
 * Property tests for the cost split on the screen (costs/split.ts): the same promises as the server's, because what
 * people see while they type has to match what is saved. The seed is fixed; PROPERTY_SEED and PROPERTY_RUNS change it.
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { customGap, equalShares, gapText, parsePounds, toPence, toPounds } from './split';

const seed = Number(process.env.PROPERTY_SEED) || 20260901;
const options = (runs: number) => ({ seed, numRuns: Number(process.env.PROPERTY_RUNS) || runs });

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const pence = fc.integer({ min: 0, max: 100_000_000 });

describe('equalShares', () => {
  it('adds up to the total exactly, never goes negative, and differs by at most one penny', async () => {
    await fc.assert(
      fc.property(pence, fc.integer({ min: 1, max: 60 }), (total, people) => {
        const parts = equalShares(total, people);
        expect(parts).toHaveLength(people);
        expect(sum(parts)).toBe(total);
        expect(parts.every((p) => Number.isInteger(p) && p >= 0)).toBe(true);
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
      }),
      options(300),
    );
  });

  it('gives the leftover pennies to the first people and the same answer every time', async () => {
    await fc.assert(
      fc.property(pence, fc.integer({ min: 1, max: 60 }), (total, people) => {
        const parts = equalShares(total, people);
        for (let i = 1; i < parts.length; i += 1) expect(parts[i]!).toBeLessThanOrEqual(parts[i - 1]!);
        expect(equalShares(total, people)).toEqual(parts);
      }),
      options(200),
    );
  });

  it('shares between nobody gives nothing', () => {
    expect(equalShares(1000, 0)).toEqual([]);
  });
});

describe('custom amounts', () => {
  it('the gap is zero exactly when the amounts add up to the total, and says which way it is out otherwise', async () => {
    await fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 5_000_000 }), { minLength: 1, maxLength: 12 }), fc.integer({ min: -500, max: 500 }), (amounts, off) => {
        const total = Math.max(0, sum(amounts) + off);
        const gap = customGap(total, amounts);
        expect(gap).toBe(total - sum(amounts));
        if (gap === 0) expect(gapText(gap)).toBeNull();
        else expect(gapText(gap)).toMatch(gap > 0 ? /left to share/ : /too much/);
      }),
      options(300),
    );
  });
});

describe('typing money', () => {
  it('an amount typed in pounds and pence becomes exactly those pence, with or without a £ sign and commas', async () => {
    await fc.assert(
      fc.property(pence, fc.boolean(), (p, decorated) => {
        const plain = `${Math.floor(p / 100)}.${String(p % 100).padStart(2, '0')}`;
        const text = decorated ? `£${Math.floor(p / 100).toLocaleString('en-GB')}.${String(p % 100).padStart(2, '0')}` : plain;
        const pounds = parsePounds(text);
        expect(pounds).not.toBeNull();
        expect(toPence(pounds as number)).toBe(p);
        expect(toPence(toPounds(p))).toBe(p);
      }),
      options(400),
    );
  });

  it('refuses a third decimal place and anything that is not a sum of money', () => {
    for (const bad of ['1.234', '1,2,3x', 'abc', '-5', '.', '1..2']) expect(Number.isNaN(parsePounds(bad))).toBe(true);
    expect(parsePounds('')).toBeNull();
  });
});
