import { describe, expect, it } from 'vitest';
import type { PlanSummary } from '@homewick/shared';
import { clockLabel, priceLabel, draftToContinue, planDay, planTotalLabel, titleWithoutDay } from './format';

const plan = (id: string, status: PlanSummary['status'], date: string, updatedAt: string): PlanSummary => ({ id, title: id, status, date, ownerId: 'm', sharedWith: [], updatedAt, feedbackDue: false });

const money = (confirmedMinor: number, estimatedMinor: number, unknown: string[], hasLine = true) => ({ currency: 'GBP' as const, confirmedMinor, estimatedMinor, unknown, withinBudget: null, lines: hasLine ? [{ label: 'x', amountMinor: confirmedMinor, status: 'confirmed' as const, basis: '', stopId: null, evidenceUrl: null, checkedAt: null }] : [] });

describe('Plan my day wording', () => {
  it('shows a day that does not exist as it was stored, without stopping the page', () => {
    expect(planDay('2026-11-31')).toBe('2026-11-31');
  });
  it('words prices the way Ember does', () => {
    expect(priceLabel(money(2800, 0, []), 4)).toBe('£28 for four');
    expect(priceLabel(money(1800, 1000, []), 4)).toBe('About £28 for four');
    expect(priceLabel(money(0, 0, ['Parking at Beach'], false), 4)).toBe('Price not listed');
    expect(priceLabel(money(2800, 0, ['Parking at Beach']), 4)).toBe('£28 for four, not counting parking at Beach');
  });
  it('writes days like Sat 19 Dec', () => expect(planDay('2026-12-19')).toBe('Sat 19 Dec'));
  it('honours 12-hour times', () => {
    expect(clockLabel('14:30', '12h')).toBe('2:30 pm');
    expect(clockLabel('00:05', '12h')).toBe('12:05 am');
    expect(clockLabel('14:30', '24h')).toBe('14:30');
  });
  it('drops the weekday from a title', () => expect(titleWithoutDay('Saturday: Aquarium and lunch')).toBe('Aquarium and lunch'));
  it('continues the latest draft that is not in the past, and nothing else', () => {
    const list = [plan('old', 'draft', '2026-12-01', '2026-12-01T10:00'), plan('done', 'confirmed', '2026-12-20', '2026-12-17T10:00'), plan('a', 'draft', '2026-12-19', '2026-12-16T10:00'), plan('b', 'shared', '2026-12-20', '2026-12-17T09:00')];
    expect(draftToContinue(list, '2026-12-18')?.id).toBe('b');
    expect(draftToContinue([list[0]!, list[1]!], '2026-12-18')).toBeNull();
  });
  it('keeps older Ember totals readable', () => {
    expect(planTotalLabel('£28')).toBe('£28 for everyone');
    expect(planTotalLabel('About £28 for four')).toBe('About £28 for four');
    expect(planTotalLabel('Price not listed')).toBe('Price not listed');
  });
});
