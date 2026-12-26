import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { MemberFoodPrefs, ProposedMeal } from '@homewick/shared';

/** What the kitchen screens send: the preferences sheet and "Plan my week". */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({
  /** Buttons and icon buttons by their words, as last drawn. */
  press: new Map<string, () => void>(),
  words: new Map<string, (v: string[]) => void>(),
  saved: [] as unknown[],
  asked: [] as { only?: { date: string }[] }[],
  prefs: [] as unknown[],
  proposals: [] as unknown[],
}));

vi.mock('../../ui', () => ({
  Button: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (onClick && typeof children === 'string' && seen.press.set(children, onClick), null),
  IconButton: ({ label, onClick }: { label: string; onClick: () => void }) => (seen.press.set(label, onClick), null),
  Modal: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => [children, footer],
  Card: ({ children }: { children: ReactNode }) => children,
  Field: ({ children }: { children: ReactNode }) => children,
  Avatar: () => null,
  EmptyState: () => null,
  LoadingBlock: () => null,
  Page: () => null,
  Select: () => null,
  Switch: () => null,
  TextInput: () => null,
  toast: () => undefined,
  toastError: () => undefined,
}));
vi.mock('./parts', () => ({
  CheckLabel: () => null,
  Group: ({ children }: { children: ReactNode }) => children,
  LABEL_CAVEAT: '',
  MealsTabs: () => null,
  Pill: () => null,
  ToggleChip: () => null,
  Warnings: () => null,
  WordList: ({ placeholder, onChange }: { placeholder: string; onChange: (v: string[]) => void }) => (seen.words.set(placeholder, onChange), null),
}));
vi.mock('./api', () => ({
  useFoodPrefs: () => ({ data: seen.prefs }),
  useRecipes: () => ({ data: [] }),
  useSaveFoodPrefs: () => ({ mutate: (v: unknown) => seen.saved.push(v), isPending: false }),
  useApplyPlan: () => ({ mutate: (v: unknown) => seen.saved.push(v), isPending: false }),
  proposePlan: async (body: (typeof seen.asked)[number]) => (seen.asked.push(body), seen.proposals.shift()),
  useLists: () => ({ data: [] }),
  useMealSettings: () => ({ data: undefined }),
  useSaveMealSettings: () => ({ mutate: () => undefined }),
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ isAdult: true, me: { id: 'a' } }) }));
vi.mock('../../lib/hooks', () => ({ useMembers: () => [{ id: 'a', name: 'Alex' }], useSettings: () => undefined }));
vi.mock('../../shell/areas', () => ({ useModuleEnabled: () => () => false }));
vi.mock('../assistant/DietarySharing', () => ({ DietarySharingSwitch: () => null, useDietarySharing: () => ({ data: undefined }) }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { FoodPeople } from './PeoplePage';
import { PlanWizard } from './PlanWizard';

const tick = () => act(() => new Promise((r) => setTimeout(r, 10)));
beforeEach(() => {
  seen.press.clear();
  seen.saved = [];
  seen.asked = [];
});

describe('the food preferences sheet', () => {
  it('saves only what was changed in it, keeping what someone else added meanwhile', async () => {
    const prefs = (extra: Partial<MemberFoodPrefs>) => [{ memberId: 'a', diets: [], allergies: [], otherAllergies: [], dislikes: [], notes: '', favouriteRecipeIds: [], ...extra }];
    seen.prefs = prefs({ notes: 'Mild' });
    const root = createRoot(page.container());
    await act(async () => root.render(<FoodPeople />));
    await act(async () => seen.press.get('Edit mine')!());
    // Somebody else adds an allergy while the sheet is open.
    seen.prefs = prefs({ notes: 'Mild', allergies: ['peanuts'] });
    await act(async () => root.render(<FoodPeople />));
    await act(async () => seen.words.get('Mushrooms')!(['sprouts']));
    await act(async () => seen.press.get('Save')!());
    expect(seen.saved).toEqual([{ memberId: 'a', input: { dislikes: ['sprouts'] } }]);
    await act(async () => root.unmount());
  });
});

describe('rolling a cook night again', () => {
  it('suggests something for its leftovers night too, and applies both', async () => {
    const meal = (date: string, recipeId: string, extra: Partial<ProposedMeal> = {}) =>
      ({ date, slot: 'dinner', recipeId, title: recipeId, servings: 4, cookId: null, leftoverOf: null, estimatedCost: 3, totalMinutes: null, reason: 'quick', warnings: [], checkLabel: [], ...extra }) as ProposedMeal;
    const proposal = (meals: ProposedMeal[]) => ({ meals, kept: [], notes: [], weeklyBudget: null });
    seen.proposals = [
      proposal([meal('2026-12-09', 'chilli', { servings: 8 }), meal('2026-12-10', 'chilli', { leftoverOf: 'chilli' }), meal('2026-12-11', 'pie')]),
      proposal([meal('2026-12-09', 'soup')]),
      proposal([meal('2026-12-10', 'curry')]),
    ];
    const root = createRoot(page.container());
    await act(async () => root.render(<PlanWizard weekStart="2026-12-07" slots={['dinner']} onClose={() => undefined} />));
    await tick();
    await act(async () => seen.press.get('Suggest something else for Wednesday')!());
    await tick();
    expect(seen.asked.slice(1).map((a) => a.only?.[0]?.date)).toEqual(['2026-12-09', '2026-12-10']);
    await act(async () => seen.press.get('Use this plan')!());
    const applied = seen.saved[0] as { meals: { recipeId: string; leftoverOf: string | null }[] };
    expect(applied.meals.map((m) => [m.recipeId, m.leftoverOf])).toEqual([['soup', null], ['curry', null], ['pie', null]]);
    await act(async () => root.unmount());
  });
});
