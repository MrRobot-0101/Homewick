/**
 * Property tests for splitting money between people, in whole pence: the parts always add up to the total, nobody gets
 * a negative share, equal sharers differ by at most a penny, the same input gives the same answer, and custom amounts
 * must add up to the total. See server/src/test/property.ts for the seed.
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { property } from '../../test/property.js';
import { instalment, splitByWeights, splitEqually, toPence, toPounds } from './maths.js';
import { sharesFor } from './sharing.js';

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const pence = fc.integer({ min: 0, max: 100_000_000 });
const people = fc.integer({ min: 1, max: 40 });
const weights = fc.array(fc.integer({ min: 0, max: 1000 }), { minLength: 1, maxLength: 20 }).filter((w) => sum(w) > 0);

describe('splitEqually', () => {
  it('adds up to the total exactly, with no negative share', async () => {
    await fc.assert(
      fc.property(pence, people, (total, n) => {
        const parts = splitEqually(total, n);
        expect(parts).toHaveLength(n);
        expect(sum(parts)).toBe(total);
        expect(parts.every((p) => Number.isInteger(p) && p >= 0)).toBe(true);
      }),
      property(300),
    );
  });

  it('gives any two people amounts at most one penny apart, the extra pennies going to the first people', async () => {
    await fc.assert(
      fc.property(pence, people, (total, n) => {
        const parts = splitEqually(total, n);
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
        // Non-increasing: once someone has the smaller amount, so does everyone after them.
        for (let i = 1; i < parts.length; i += 1) expect(parts[i]!).toBeLessThanOrEqual(parts[i - 1]!);
      }),
      property(300),
    );
  });

  it('is stable: the same input gives the same answer, and does not change its input', async () => {
    await fc.assert(
      fc.property(pence, people, (total, n) => {
        expect(splitEqually(total, n)).toEqual(splitEqually(total, n));
      }),
      property(100),
    );
  });
});

describe('splitByWeights', () => {
  it('adds up to the total exactly and never gives a negative share', async () => {
    await fc.assert(
      fc.property(pence, weights, (total, w) => {
        const parts = splitByWeights(total, w);
        expect(parts).toHaveLength(w.length);
        expect(sum(parts)).toBe(total);
        expect(parts.every((p) => Number.isInteger(p) && p >= 0)).toBe(true);
      }),
      property(300),
    );
  });

  it('keeps every share within one penny of its exact proportion, and gives nothing to a zero weight', async () => {
    await fc.assert(
      fc.property(pence, weights, (total, w) => {
        const parts = splitByWeights(total, w);
        const all = sum(w);
        w.forEach((weight, i) => {
          expect(Math.abs(parts[i]! - (total * weight) / all)).toBeLessThan(1 + 1e-6);
          if (weight === 0) expect(parts[i]).toBe(0);
        });
      }),
      property(300),
    );
  });

  it('gives equal weights amounts at most one penny apart, whatever else is in the split', async () => {
    await fc.assert(
      fc.property(pence, weights, (total, w) => {
        const parts = splitByWeights(total, w);
        for (let i = 0; i < w.length; i += 1) {
          for (let j = i + 1; j < w.length; j += 1) {
            if (w[i] === w[j]) expect(Math.abs(parts[i]! - parts[j]!)).toBeLessThanOrEqual(1);
          }
        }
      }),
      property(300),
    );
  });

  it('shares nothing out when there is no weight to share by', async () => {
    expect(splitByWeights(1000, [])).toEqual([]);
    expect(splitByWeights(1000, [0, 0, 0])).toEqual([0, 0, 0]);
  });
});

describe('instalment', () => {
  it('whole-penny instalments add up to the total and differ by at most a penny', async () => {
    await fc.assert(
      fc.property(pence, fc.integer({ min: 1, max: 60 }), (total, count) => {
        const parts = Array.from({ length: count }, (_, i) => instalment(total, count, i));
        expect(sum(parts)).toBe(total);
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
        expect(parts.every((p) => p >= 0)).toBe(true);
      }),
      property(200),
    );
  });
});

describe('pounds and pence', () => {
  it('turning whole pence into pounds and back loses nothing', async () => {
    await fc.assert(
      fc.property(pence, (p) => {
        expect(toPence(toPounds(p))).toBe(p);
      }),
      property(500),
    );
  });
});

describe('sharesFor (an expense shared between family members)', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `member-${i}`);

  it('an equal split gives everyone a share and adds up to the total', async () => {
    await fc.assert(
      fc.property(pence, people, (total, n) => {
        const shares = sharesFor(total, 'equal', ids(n).map((memberId) => ({ memberId })));
        expect(sum(shares.map((s) => s.pence))).toBe(total);
        expect(shares.every((s) => s.pence >= 0)).toBe(true);
        const amounts = shares.map((s) => s.pence);
        expect(Math.max(...amounts) - Math.min(...amounts)).toBeLessThanOrEqual(1);
      }),
      property(200),
    );
  });

  it('a split by shares adds up to the total and never goes negative', async () => {
    await fc.assert(
      fc.property(pence, weights, (total, w) => {
        const shares = sharesFor(total, 'shares', w.map((value, i) => ({ memberId: `member-${i}`, value })));
        expect(sum(shares.map((s) => s.pence))).toBe(total);
        expect(shares.every((s) => s.pence > 0)).toBe(true);
      }),
      property(200),
    );
  });

  it('custom amounts are accepted when they add up to the total, and refused otherwise', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 5_000_000 }), { minLength: 1, maxLength: 12 }),
        fc.integer({ min: -3, max: 3 }),
        (parts, off) => {
          const total = sum(parts);
          const split = parts.map((p, i) => ({ memberId: `member-${i}`, value: toPounds(p) }));
          // Asked to share total + off between the same amounts.
          const asked = Math.max(0, total + off);
          if (asked === total) {
            const shares = sharesFor(total, 'amounts', split);
            expect(sum(shares.map((s) => s.pence))).toBe(total);
            expect(shares.every((s) => s.pence > 0)).toBe(true);
          } else {
            expect(() => sharesFor(asked, 'amounts', split)).toThrow(/add up/);
          }
        },
      ),
      property(300),
    );
  });

  it('refuses the same person twice', async () => {
    expect(() => sharesFor(1000, 'equal', [{ memberId: 'a' }, { memberId: 'a' }])).toThrow(/only appear once/);
  });
});
