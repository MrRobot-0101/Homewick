/** How a plan's price is worded for people and for Ember: exact, estimated, not listed, and what a part-known total leaves out. */
import { describe, expect, it } from 'vitest';
import type { PlanCostLine, PlanMoney } from '@homewick/shared';
import { priceWords } from './costs.js';
import { dayShort } from './engine.js';

const line = (label: string, amountMinor: number | null, status: PlanCostLine['status'] = 'confirmed'): PlanCostLine => ({ label, amountMinor, status, basis: '', stopId: null, evidenceUrl: null, checkedAt: null });
const money = (lines: PlanCostLine[]): PlanMoney => ({
  currency: 'GBP', lines, withinBudget: null,
  confirmedMinor: lines.filter((l) => l.status === 'confirmed' || l.status === 'free').reduce((a, l) => a + (l.amountMinor ?? 0), 0),
  estimatedMinor: lines.filter((l) => l.status === 'estimate').reduce((a, l) => a + (l.amountMinor ?? 0), 0),
  unknown: lines.filter((l) => l.amountMinor === null).map((l) => l.label),
});

describe('priceWords', () => {
  it('says "£28 for four" when every figure is listed', () => {
    expect(priceWords(money([line('Aquarium', 2800)]), 4).text).toBe('£28 for four');
  });
  it('says "About £28 for four" when estimates are in it', () => {
    expect(priceWords(money([line('Aquarium', 1800), line('Lunch', 1000, 'estimate')]), 4).text).toBe('About £28 for four');
  });
  it('says "Price not listed" when nothing is known, never £0', () => {
    expect(priceWords(money([line('Parking at Beach car park', null, 'unknown')]), 4).text).toBe('Price not listed');
  });
  it('says what a part-known total leaves out', () => {
    expect(priceWords(money([line('Aquarium', 2800), line('Parking at Beach car park', null, 'unknown'), line('Bus or train fares', null, 'unknown'), line('Cafe', null, 'unknown')]), 4).text)
      .toBe('£28 for four, not counting parking at Beach car park or bus or train fares and 1 more');
  });
  it('a day with only free things is Free', () => {
    expect(priceWords(money([line('Beach', 0, 'free')]), 2).text).toBe('Free');
  });
});

describe('days in the app', () => {
  it('are written "Sat 19 Dec"', () => expect(dayShort('2026-12-19')).toBe('Sat 19 Dec'));
});
