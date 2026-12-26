import { describe, expect, it } from 'vitest';
import type { ProposedMeal } from '@homewick/shared';
import { amountText, changedPrefs, dayAndDate, lastShoppingDay, longDate, niceDate, prefsForm, withoutMeal } from './format';

describe('a stored date in the kitchen', () => {
  it('is written in words', () => {
    expect(longDate('2026-12-07')).toBe('7 December 2026');
  });
  it('that does not exist is shown as stored, without stopping the page', () => {
    for (const bad of ['2025-99-99', '2026-11-31']) for (const show of [longDate, niceDate, dayAndDate]) expect(show(bad)).toBe(bad);
  });
});

describe('saving food preferences', () => {
  const opened = prefsForm(undefined);

  it('sends only what was changed, and keeps what someone else added meanwhile', () => {
    const latest = { ...opened, allergies: ['peanuts' as const], dislikes: ['sprouts'] };
    expect(changedPrefs(opened, { ...opened, dislikes: ['mushrooms'] }, latest)).toEqual({ dislikes: ['sprouts', 'mushrooms'] });
    expect(changedPrefs(opened, { ...opened, allergies: ['milk'] }, latest)).toEqual({ allergies: ['peanuts', 'milk'] });
    expect(changedPrefs(opened, opened, latest)).toEqual({});
  });

  it('takes away only what was unticked', () => {
    const was = { ...opened, allergies: ['milk' as const, 'egg' as const], notes: 'Mild' };
    expect(changedPrefs(was, { ...was, allergies: ['egg'], notes: '' }, { ...was, allergies: ['milk', 'egg', 'peanuts'] })).toEqual({ allergies: ['egg', 'peanuts'], notes: '' });
  });
});

describe('changing a proposed week', () => {
  const meal = (date: string, extra: Partial<ProposedMeal>): ProposedMeal =>
    ({ date, slot: 'dinner', recipeId: null, title: 'Meal', servings: 4, leftoverOf: null, estimatedCost: 3, reason: 'quick', ...extra }) as ProposedMeal;
  const cook = meal('2026-12-09', { recipeId: 'chilli', servings: 8, estimatedCost: 9.5, reason: 'not had lately; cook double so Thursday is leftovers' });
  const left = meal('2026-12-10', { leftoverOf: 'chilli', estimatedCost: null });
  const other = meal('2026-12-11', { recipeId: 'pie' });

  it('drops the leftovers night with the night that cooks it', () => {
    expect(withoutMeal([cook, left, other], cook)).toEqual([other]);
  });

  it('cooks for one evening again when the leftovers night goes', () => {
    expect(withoutMeal([cook, left, other], left)).toEqual([{ ...cook, servings: 4, estimatedCost: 4.75, reason: 'not had lately' }, other]);
    expect(withoutMeal([cook, left, other], other)).toEqual([cook, left]);
  });
});

describe('amounts and dates for the shopping', () => {
  it('puts bags, boxes, rashers and the rest in the plural', () => {
    expect(['bag', 'bottle', 'box', 'rasher', 'tub', 'dash'].map((u) => amountText(2, u))).toEqual(['2 bags', '2 bottles', '2 boxes', '2 rashers', '2 tubs', '2 dashes']);
    expect([amountText(1, 'bag'), amountText(2, 'tbsp'), amountText(2, 'g')]).toEqual(['1 bag', '2 tbsp', '2 g']);
  });

  it('asks for a month of shopping at the most', () => {
    expect(lastShoppingDay('2026-12-07')).toBe('2027-01-07');
  });
});
