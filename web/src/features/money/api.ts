import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  ID,
  MoneyBudgetMonth,
  MoneyBudgetMonthSummary,
  MoneyCategory,
  MoneyCategoryInput,
  MoneyCategoryPatch,
  MoneyCommitment,
  MoneyCommitmentDetail,
  MoneyCommitmentPrefsInput,
  MoneyContractsView,
  MoneyForecast,
  MoneyIncome,
  MoneyIncomeInput,
  MoneyMergeEntry,
  MoneyPriceChange,
  MoneyPriceChangeInput,
  MoneySpend,
  MoneySpendInput,
  MoneySubscriptionsView,
  MoneySummary,
  MoneyUpcomingPayments,
  RegularPayment,
  RegularPaymentInput,
  RegularPaymentPatch,
  RunningCosts,
  SavingsGoal,
  SavingsGoalContributionInput,
  SavingsGoalDetail,
  SavingsGoalInput,
  SettleUpInput,
  SharedExpense,
  SharedExpenseInput,
  SharedExpensesView,
} from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { pathId } from '../../lib/apiPath';
import { toast, toastError } from '../../ui';

/*
 * Every key starts with the 'money' topic so realtime invalidation reaches it. Money's figures all
 * lean on each other (a new payment changes the budget, the forecast, the alerts…), so every
 * mutation simply refreshes everything under 'money'.
 */
const ALL = ['money'] as const;
const enc = pathId;

function refresh(qc: QueryClient, alsoRenewals = false) {
  if (alsoRenewals) void qc.invalidateQueries({ queryKey: ['renewals'] });
  void qc.invalidateQueries({ queryKey: ['agenda'] });
  return qc.invalidateQueries({ queryKey: ALL });
}

function useGet<T>(key: readonly unknown[], path: string, enabled = true) {
  return useQuery({ queryKey: ['money', ...key], queryFn: () => api.get<T>(path), enabled });
}
function useChange<I, O>(fn: (input: I) => Promise<O>, alsoRenewals = false) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => refresh(qc, alsoRenewals) });
}

/** A delete whose page is left at once: the message is said here, as the page's own callbacks are dropped with it. */
function useRemove<I>(fn: (input: I) => Promise<unknown>, alsoRenewals = false) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => toast('Deleted'), onError: toastError, onSettled: () => refresh(qc, alsoRenewals) });
}

/* ───────── Reading ───────── */

export const useSummary = (enabled = true) => useGet<MoneySummary>(['summary'], '/api/money/summary', enabled);
export const useBudget = (month?: string) => useGet<MoneyBudgetMonth>(['budget', month ?? 'current'], `/api/money/budget${qs({ month })}`);
export const useBudgetMonths = () => useGet<MoneyBudgetMonthSummary[]>(['budget', 'months'], '/api/money/budget/months');
export const useCategories = (includeArchived = false) => useGet<MoneyCategory[]>(['categories', includeArchived], `/api/money/categories${qs({ includeArchived: includeArchived ? 1 : undefined })}`);
export const useIncomes = () => useGet<MoneyIncome[]>(['incomes'], '/api/money/incomes');
export const useSpends = (month?: string) => useGet<MoneySpend[]>(['spends', month ?? 'current'], `/api/money/spends${qs({ month })}`);
export const usePayments = () => useGet<RegularPayment[]>(['payments'], '/api/money/payments?includeArchived=1');
export const usePayment = (id: ID | null) => useGet<RegularPayment>(['payments', id], `/api/money/payments/${enc(id ?? '')}`, Boolean(id));
export const useCommitments = (enabled = true) => useGet<MoneyCommitment[]>(['commitments'], '/api/money/commitments', enabled);
export const useCommitment = (ref: string | null, enabled = true) =>
  useGet<MoneyCommitmentDetail>(['commitments', ref], `/api/money/commitments/detail${qs({ ref })}`, Boolean(ref) && enabled);
export const useUpcoming = (days: number) => useGet<MoneyUpcomingPayments>(['upcoming', days], `/api/money/upcoming${qs({ days })}`);
export const useSubscriptions = () => useGet<MoneySubscriptionsView>(['subscriptions'], '/api/money/subscriptions');
export const useContracts = () => useGet<MoneyContractsView>(['contracts'], '/api/money/contracts');
export const useExpenses = () => useGet<SharedExpensesView>(['expenses'], '/api/money/expenses');
export const useGoals = (includeArchived = false) => useGet<SavingsGoal[]>(['goals', includeArchived], `/api/money/goals${qs({ includeArchived: includeArchived ? 1 : undefined })}`);
export const useGoal = (id: ID) => useGet<SavingsGoalDetail>(['goals', 'detail', id], `/api/money/goals/${enc(id)}`);
export const useRunningCosts = () => useGet<RunningCosts>(['running-costs'], '/api/money/running-costs');
export const useForecast = (months = 12, enabled = true) => useGet<MoneyForecast>(['forecast', months], `/api/money/forecast${qs({ months })}`, enabled);
/** "Same bill?" decisions, newest first, with who made them and whether each can still be undone. */
export const useMerges = (enabled = true) => useGet<MoneyMergeEntry[]>(['merges'], '/api/money/merges', enabled);

/* ───────── Changing ───────── */

export const useSaveCategory = () =>
  useChange(({ id, input }: { id?: string; input: MoneyCategoryInput | MoneyCategoryPatch }) =>
    id ? api.patch<MoneyCategory>(`/api/money/categories/${enc(id)}`, input) : api.post<MoneyCategory>('/api/money/categories', input),
  );
export const useDeleteCategory = () => useChange((id: string) => api.delete<{ ok: true; archived: boolean }>(`/api/money/categories/${enc(id)}`));

export const useSaveIncome = () =>
  useChange(({ id, input }: { id?: ID; input: MoneyIncomeInput | Partial<MoneyIncomeInput> }) =>
    id ? api.patch<MoneyIncome>(`/api/money/incomes/${enc(id)}`, input) : api.post<MoneyIncome>('/api/money/incomes', input),
  );
export const useDeleteIncome = () => useChange((id: ID) => api.delete(`/api/money/incomes/${enc(id)}`));

export const useSaveSpend = () =>
  useChange(({ id, input }: { id?: ID; input: MoneySpendInput | Partial<MoneySpendInput> }) =>
    id ? api.patch<MoneySpend>(`/api/money/spends/${enc(id)}`, input) : api.post<MoneySpend>('/api/money/spends', input),
  );
export const useDeleteSpend = () => useChange((id: ID) => api.delete(`/api/money/spends/${enc(id)}`));

export const useSavePayment = () =>
  useChange(
    ({ id, input }: { id?: ID; input: RegularPaymentInput | RegularPaymentPatch }) =>
      id ? api.patch<RegularPayment>(`/api/money/payments/${enc(id)}`, input) : api.post<RegularPayment>('/api/money/payments', input),
    true,
  );
export const useDeletePayment = () => useRemove((id: ID) => api.delete(`/api/money/payments/${enc(id)}`), true);

export const useSavePrefs = () => useChange(({ ref, input }: { ref: string; input: MoneyCommitmentPrefsInput }) => api.put<MoneyCommitment>(`/api/money/commitments/prefs${qs({ ref })}`, input));
export const useUndoMerge = () => useChange((id: string) => api.post<MoneyMergeEntry>(`/api/money/merges/${enc(id)}/undo`));
export const useMarkReviewed = () => useChange((ref: string) => api.post<MoneyCommitment>(`/api/money/commitments/reviewed${qs({ ref })}`));

export const useAddPriceChange = () => useChange((input: MoneyPriceChangeInput) => api.post<MoneyPriceChange>('/api/money/price-changes', input), true);
export const useDeletePriceChange = () => useChange((id: ID) => api.delete(`/api/money/price-changes/${enc(id)}`));

export const useSaveExpense = () =>
  useChange(({ id, input }: { id?: ID; input: SharedExpenseInput | Partial<SharedExpenseInput> }) =>
    id ? api.patch<SharedExpense>(`/api/money/expenses/${enc(id)}`, input) : api.post<SharedExpense>('/api/money/expenses', input),
  );
export const useDeleteExpense = () => useChange((id: ID) => api.delete(`/api/money/expenses/${enc(id)}`));
export const useSettleUp = () => useChange((input: SettleUpInput) => api.post<SharedExpense>('/api/money/expenses/settle', input));

export const useSaveGoal = () =>
  useChange(({ id, input }: { id?: ID; input: SavingsGoalInput | Partial<SavingsGoalInput> }) =>
    id ? api.patch<SavingsGoalDetail>(`/api/money/goals/${enc(id)}`, input) : api.post<SavingsGoalDetail>('/api/money/goals', input),
  );
export const useDeleteGoal = () => useRemove((id: ID) => api.delete(`/api/money/goals/${enc(id)}`));
export const useAddContribution = () =>
  useChange(({ goalId, input }: { goalId: ID; input: SavingsGoalContributionInput }) => api.post<SavingsGoalDetail>(`/api/money/goals/${enc(goalId)}/contributions`, input));
export const useDeleteContribution = () =>
  useChange(({ goalId, id }: { goalId: ID; id: ID }) => api.delete<SavingsGoalDetail>(`/api/money/goals/${enc(goalId)}/contributions/${enc(id)}`));
