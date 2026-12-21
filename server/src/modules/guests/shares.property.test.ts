/**
 * Property tests for the cost split on events and trip bookings (guests/shares.ts): an equal split adds up to the
 * total exactly and shares the leftover pennies fairly, and custom amounts must add up to the total.
 */
import * as fc from 'fast-check';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { property } from '../../test/property.js';
import { divideEvenly, redivide, resolveSplit, sharesTotal, type ShareRow, type StoredSplit } from './shares.js';

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const pence = fc.integer({ min: 0, max: 100_000_000 });
const count = fc.integer({ min: 1, max: 50 });

/** Just enough of the app for resolveSplit: some family members and no saved guests. */
function appWith(memberIds: string[]): FastifyInstance {
  return {
    listMembers: () => memberIds.map((id) => ({ id, name: `Person ${id}` })),
    db: { prepare: () => ({ all: () => [] }) },
  } as unknown as FastifyInstance;
}
const memberIds = (n: number) => Array.from({ length: n }, (_, i) => `m${i}`);

describe('divideEvenly', () => {
  it('adds up to the total exactly, never goes negative, and differs by at most one penny', async () => {
    await fc.assert(
      fc.property(pence, count, (total, n) => {
        const parts = divideEvenly(total, n);
        expect(parts).toHaveLength(n);
        expect(sum(parts)).toBe(total);
        expect(parts.every((p) => Number.isInteger(p) && p >= 0)).toBe(true);
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
      }),
      property(300),
    );
  });

  it('gives the leftover pennies to the first people, and gives the same answer every time', async () => {
    await fc.assert(
      fc.property(pence, count, (total, n) => {
        const parts = divideEvenly(total, n);
        for (let i = 1; i < n; i += 1) expect(parts[i]!).toBeLessThanOrEqual(parts[i - 1]!);
        expect(divideEvenly(total, n)).toEqual(parts);
      }),
      property(200),
    );
  });
});

describe('resolveSplit', () => {
  const now = '2026-06-01T10:00:00.000Z';

  it('an equal split of any total between any number of family members adds up exactly', async () => {
    await fc.assert(
      fc.property(pence, count, (total, n) => {
        const ids = memberIds(n);
        const stored = resolveSplit(appWith(ids), { split: 'equal', shares: ids.map((memberId) => ({ memberId })) }, total, [], now);
        expect(sharesTotal(stored.shares)).toBe(total);
        expect(stored.shares.every((s) => s.amountPence >= 0)).toBe(true);
      }),
      property(150),
    );
  });

  it('custom amounts are accepted when they add up to the total and refused when they do not', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 5_000_000 }), { minLength: 1, maxLength: 12 }),
        fc.integer({ min: -3, max: 3 }),
        (parts, off) => {
          const ids = memberIds(parts.length);
          const shares = ids.map((memberId, i) => ({ memberId, amount: parts[i]! / 100 }));
          const total = sum(parts);
          const asked = Math.max(0, total + off);
          const run = () => resolveSplit(appWith(ids), { split: 'custom', shares }, asked, [], now);
          if (asked === total) expect(sharesTotal(run().shares)).toBe(total);
          else expect(run).toThrow(/add up/);
        },
      ),
      property(300),
    );
  });

  it('refuses a negative custom amount even when the amounts happen to add up', async () => {
    const ids = memberIds(2);
    const run = () => resolveSplit(appWith(ids), { split: 'custom', shares: [{ memberId: 'm0', amount: -5 }, { memberId: 'm1', amount: 15 }] }, 1000, [], now);
    expect(run).toThrow();
  });

  it('refuses the same person twice and an empty split', async () => {
    expect(() => resolveSplit(appWith(['m0']), { split: 'equal', shares: [{ memberId: 'm0' }, { memberId: 'm0' }] }, 1000, [], now)).toThrow(/more than once/);
    expect(() => resolveSplit(appWith(['m0']), { split: 'equal', shares: [] }, 1000, [], now)).toThrow();
  });
});

describe('redivide (the total changed on an equal split)', () => {
  it('keeps the same people and paid ticks, and the new amounts add up to the new total', async () => {
    await fc.assert(
      fc.property(pence, pence, count, fc.array(fc.boolean(), { minLength: 50, maxLength: 50 }), (before, after, n, paidFlags) => {
        const first = divideEvenly(before, n);
        const shares: ShareRow[] = first.map((amountPence, i) => ({ memberId: `m${i}`, guestId: null, name: `Person ${i}`, amountPence, paid: paidFlags[i]!, paidAt: paidFlags[i]! ? '2026-06-01T09:00:00.000Z' : null }));
        const stored: StoredSplit = { split: 'equal', dueBy: null, shares };
        const next = redivide(stored, after);
        expect(sharesTotal(next.shares)).toBe(after);
        expect(next.shares.map((s) => [s.memberId, s.paid])).toEqual(shares.map((s) => [s.memberId, s.paid]));
        expect(next.shares.map((s) => s.amountPence)).toEqual(divideEvenly(after, n));
      }),
      property(150),
    );
  });
});
