import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ApplyPlanInput,
  ApplyPlanResult,
  CopyWeekInput,
  DietWarning,
  FoodPrefsInput,
  ID,
  InventoryInput,
  InventoryItem,
  IsoDate,
  List,
  ListItemInput,
  MealRequest,
  MealRequestInput,
  MealSettings,
  MealSlot,
  MealSuggestions,
  MealWeek,
  MemberFoodPrefs,
  MoveMealInput,
  PlannedMeal,
  PlannedMealInput,
  PlanProposal,
  PriceEntry,
  PriceInput,
  ProposePlanInput,
  Recipe,
  RecipeFlags,
  RecipeFlagsInput,
  RecipeImportResult,
  RecipeIngredient,
  RecipeInput,
  RecipeSummary,
  ShoppingPlan,
  StarterRecipe,
  StorageSuggestion,
  StorePlace,
  UseItUp,
} from '@hearth/shared';
import { api, qs } from '../../lib/api';
import { outbox } from '../../lib/outbox';
import { listItemAddChange, listItemStandIn } from '../lists/data';

/* Every key starts with the 'meals' topic so realtime invalidation reaches it. */
const ALL = ['meals'] as const;
const enc = encodeURIComponent;

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ALL });
}

/** A mutation that refreshes everything under 'meals' when it settles. */
function useMealsMutation<TInput, TResult>(fn: (input: TInput) => Promise<TResult>) {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: fn, onSettled: invalidate });
}

/* ───────── Settings & preferences ───────── */

export const useMealSettings = () => useQuery({ queryKey: ['meals', 'settings'], queryFn: () => api.get<MealSettings>('/api/meals/settings') });
export const useSaveMealSettings = () => useMealsMutation((patch: Partial<MealSettings>) => api.put<MealSettings>('/api/meals/settings', patch));

export const useFoodPrefs = (enabled = true) => useQuery({ queryKey: ['meals', 'preferences'], queryFn: () => api.get<MemberFoodPrefs[]>('/api/meals/preferences'), enabled });
export const useSaveFoodPrefs = () => useMealsMutation(({ memberId, input }: { memberId: ID; input: FoodPrefsInput }) => api.put<MemberFoodPrefs>(`/api/meals/preferences/${enc(memberId)}`, input));

/* ───────── Recipes ───────── */

export const useRecipes = () => useQuery({ queryKey: ['meals', 'recipes'], queryFn: () => api.get<RecipeSummary[]>('/api/meals/recipes') });
export const useRecipe = (id: ID | undefined) => useQuery({ queryKey: ['meals', 'recipe', id], queryFn: () => api.get<Recipe>(`/api/meals/recipes/${enc(id!)}`), enabled: !!id });
/** recipe id → why it does not suit someone in the family. */
export const useSuitability = () => useQuery({ queryKey: ['meals', 'suitability'], queryFn: () => api.get<Record<ID, DietWarning[]>>('/api/meals/suitability') });
export const useStarterRecipes = (enabled = true) => useQuery({ queryKey: ['meals', 'starters'], queryFn: () => api.get<StarterRecipe[]>('/api/meals/starter-recipes'), enabled });

export const useCreateRecipe = () => useMealsMutation((input: RecipeInput) => api.post<Recipe>('/api/meals/recipes', input));
export const useUpdateRecipe = () => useMealsMutation(({ id, patch }: { id: ID; patch: Partial<RecipeInput> }) => api.patch<Recipe>(`/api/meals/recipes/${enc(id)}`, patch));
export const useDeleteRecipe = () => useMealsMutation((id: ID) => api.delete<{ ok: true; removedMeals: number }>(`/api/meals/recipes/${enc(id)}`));
export const useMyFavourite = () => useMealsMutation(({ id, favourite }: { id: ID; favourite: boolean }) => api.post<Recipe>(`/api/meals/recipes/${enc(id)}/favourite`, { favourite }));
/** An adult says they checked the packet labels (or takes that back). */
export const useLabelsChecked = () => useMealsMutation(({ id, checked }: { id: ID; checked: boolean }) => api.post<Recipe>(`/api/meals/recipes/${enc(id)}/labels-checked`, { checked }));
export const useMarkCooked = () => useMealsMutation((id: ID) => api.post<Recipe>(`/api/meals/recipes/${enc(id)}/cooked`, {}));
export const useAddStarters = () => useMealsMutation((keys?: string[]) => api.post<Recipe[]>('/api/meals/starter-recipes/add', keys ? { keys } : {}));
export const importRecipe = (url: string) => api.post<RecipeImportResult>('/api/meals/recipes/import', { url });
export const parseIngredients = (lines: string[]) => api.post<RecipeIngredient[]>('/api/meals/recipes/parse-ingredients', { lines });

/** What a recipe being edited contains — read exactly as a save reads it (title, names, notes, corrections). */
export function useDetectedFlags(input: RecipeFlagsInput, enabled: boolean) {
  return useQuery({
    queryKey: ['meals', 'flags', JSON.stringify(input)],
    queryFn: () => api.post<RecipeFlags>('/api/meals/recipes/flags', input),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

/* ───────── The plan ───────── */

export const useWeek = (weekStart: IsoDate) => useQuery({ queryKey: ['meals', 'week', weekStart], queryFn: () => api.get<MealWeek>(`/api/meals/week${qs({ weekStart })}`), placeholderData: keepPreviousData });
export const useSetMeal = () => useMealsMutation((input: PlannedMealInput) => api.put<PlannedMeal>('/api/meals/plan', input));
export const useUpdateMeal = () => useMealsMutation(({ id, patch }: { id: ID; patch: Partial<PlannedMealInput> }) => api.patch<PlannedMeal>(`/api/meals/plan/${enc(id)}`, patch));
export const useDeleteMeal = () => useMealsMutation((id: ID) => api.delete(`/api/meals/plan/${enc(id)}`));
export const useMoveMeal = () => useMealsMutation((input: MoveMealInput) => api.post<PlannedMeal[]>('/api/meals/plan/move', input));
export const useCopyWeek = () => useMealsMutation((input: CopyWeekInput) => api.post<{ copied: number }>('/api/meals/plan/copy-week', input));
export const useClearWeek = () => useMealsMutation((input: { from: IsoDate; to: IsoDate }) => api.post<{ removed: number }>('/api/meals/plan/clear', input));
export const useApplyPlan = () => useMealsMutation((input: ApplyPlanInput) => api.post<ApplyPlanResult>('/api/meals/plan/apply', input));
export const proposePlan = (input: ProposePlanInput) => api.post<PlanProposal>('/api/meals/plan/propose', input);

export const useAddRequest = () => useMealsMutation((input: MealRequestInput) => api.post<MealRequest>('/api/meals/requests', input));
export const useDeleteRequest = () => useMealsMutation((id: ID) => api.delete(`/api/meals/requests/${enc(id)}`));
/** "Not this time": the request goes and the person who asked is told kindly. The plan is not touched. */
export const useDeclineRequest = () => useMealsMutation(({ id, message }: { id: ID; message?: string }) => api.post<{ ok: true }>(`/api/meals/requests/${enc(id)}/decline`, message ? { message } : {}));
export const useDismissNotice = () => useMealsMutation((id: ID) => api.post<{ ok: true }>(`/api/meals/notices/${enc(id)}/dismiss`, {}));
export const usePlanRequest = () => useMealsMutation(({ id, date, slot }: { id: ID; date: IsoDate; slot: MealSlot }) => api.post<PlannedMeal>(`/api/meals/requests/${enc(id)}/plan`, { date, slot }));

export const useSuggestions = () => useQuery({ queryKey: ['meals', 'suggestions'], queryFn: () => api.get<MealSuggestions>('/api/meals/suggestions') });

/* ───────── Inventory ───────── */

export const useInventory = () => useQuery({ queryKey: ['meals', 'inventory'], queryFn: () => api.get<InventoryItem[]>('/api/meals/inventory') });
export const useUseItUp = () => useQuery({ queryKey: ['meals', 'use-it-up'], queryFn: () => api.get<UseItUp>('/api/meals/use-it-up') });
export const useAddItem = () => useMealsMutation((input: InventoryInput) => api.post<InventoryItem>('/api/meals/inventory', input));
export const useUpdateItem = () => useMealsMutation(({ id, patch }: { id: ID; patch: Partial<InventoryInput> }) => api.patch<InventoryItem>(`/api/meals/inventory/${enc(id)}`, patch));
export const useDeleteItem = () => useMealsMutation((id: ID) => api.delete(`/api/meals/inventory/${enc(id)}`));
export const useUseItem = () => useMealsMutation(({ id, amount }: { id: ID; amount?: number }) => api.post<{ item: InventoryItem | null }>(`/api/meals/inventory/${enc(id)}/use`, amount === undefined ? {} : { amount }));
export const useMoveItem = () => useMealsMutation(({ id, place }: { id: ID; place: StorePlace }) => api.post<InventoryItem>(`/api/meals/inventory/${enc(id)}/move`, { place }));

export function useDateSuggestion(name: string, place: StorePlace, enabled: boolean) {
  return useQuery({
    queryKey: ['meals', 'suggest-date', place, name.trim().toLowerCase()],
    queryFn: () => api.get<StorageSuggestion | null>(`/api/meals/inventory/suggest-date${qs({ name: name.trim(), place })}`),
    enabled: enabled && name.trim().length > 1,
    staleTime: 5 * 60_000,
  });
}

/* ───────── Shopping & prices ───────── */

export const useShopping = (from: IsoDate, to: IsoDate) => useQuery({ queryKey: ['meals', 'shopping', from, to], queryFn: () => api.get<ShoppingPlan>(`/api/meals/shopping${qs({ from, to })}`), placeholderData: keepPreviousData });
export const usePrices = (enabled = true) => useQuery({ queryKey: ['meals', 'prices'], queryFn: () => api.get<PriceEntry[]>('/api/meals/prices'), enabled });
export const useSavePrice = () => useMealsMutation((input: PriceInput) => api.put<PriceEntry>('/api/meals/prices', input));

/* The family's ordinary lists: shopping goes there through the lists API, so it behaves like anything else on a list. */
export const useLists = (enabled = true) => useQuery({ queryKey: ['lists'], queryFn: () => api.get<List[]>('/api/lists'), enabled });

/** Add lines to one of the family's lists, one at a time so the list's own merging ("already on the list") applies. Returns how many went on. */
export function useSendToList() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ listId, items }: { listId: ID; items: ListItemInput[] }) => {
      let added = 0;
      const list = { id: listId, name: qc.getQueryData<List[]>(['lists'])?.find((l) => l.id === listId)?.name ?? 'the list' };
      try {
        for (const item of items) {
          // With no signal each line is kept on the device and added when it is back (lib/outbox).
          await outbox.send(listItemAddChange(list, listItemStandIn(listId, item, null), item));
          added++;
        }
      } catch (err) {
        // Say how far it got rather than pretending nothing happened.
        if (added > 0) throw new Error(`Only ${added} of ${items.length} items were added — ${err instanceof Error ? err.message : 'something went wrong'}`);
        throw err;
      }
      return added;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['lists'] }),
  });
}
