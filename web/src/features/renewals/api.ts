import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { EnergyComparison, EnergyReference, EnergyTariff, EnergyTariffInput, ID, IsoDate, RenewalInput, RenewalView, RenewedInput } from '@homewick/shared';
import { api } from '../../lib/api';
import { toast, toastError } from '../../ui';
import { pathId } from '../../lib/apiPath';

/* Every key starts with the 'renewals' topic so realtime invalidation reaches it. */
const ALL = ['renewals'] as const;
const LIST = ['renewals', 'list'] as const;
const detailKey = (id: ID) => ['renewals', 'detail', id] as const;
const TARIFF = ['renewals', 'energy', 'tariff'] as const;
const COMPARISON = ['renewals', 'energy', 'comparison'] as const;

/** Every renewal, archived ones included (the list splits them itself). Soonest first. */
export function useRenewals(enabled = true) {
  return useQuery({
    queryKey: LIST,
    queryFn: () => api.get<RenewalView[]>('/api/renewals?includeArchived=1'),
    enabled,
  });
}

export function useRenewal(id: ID) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: detailKey(id),
    queryFn: () => api.get<RenewalView>(`/api/renewals/${pathId(id)}`),
    // Show what the list already knows while the fresh copy loads.
    placeholderData: () => qc.getQueryData<RenewalView[]>(LIST)?.find((r) => r.id === id),
  });
}

export function useCreateRenewal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: RenewalInput) => api.post<RenewalView>('/api/renewals', input),
    onSettled: () => qc.invalidateQueries({ queryKey: ALL }),
  });
}

/** Patch a renewal. Optimistic for the cheap, obvious changes (archive / restore); rolls back on failure. */
export function useUpdateRenewal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: ID; patch: Partial<RenewalInput> }) => api.patch<RenewalView>(`/api/renewals/${pathId(id)}`, patch),
    onMutate: async ({ id, patch }) => {
      if (patch.archived === undefined) return { previous: undefined };
      await qc.cancelQueries({ queryKey: LIST });
      const previous = qc.getQueryData<RenewalView[]>(LIST);
      qc.setQueryData<RenewalView[]>(LIST, (old) => old?.map((r) => (r.id === id ? { ...r, archived: patch.archived! } : r)));
      return { previous };
    },
    onSuccess: (renewal) => qc.setQueryData(detailKey(renewal.id), renewal),
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) qc.setQueryData(LIST, ctx.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ALL }),
  });
}

export function useDeleteRenewal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: ID) => api.delete(`/api/renewals/${pathId(id)}`),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: LIST });
      const previous = qc.getQueryData<RenewalView[]>(LIST);
      qc.setQueryData<RenewalView[]>(LIST, (old) => old?.filter((r) => r.id !== id));
      return { previous };
    },
    // Said here, not by the caller: its page has usually gone by the time the answer comes.
    onSuccess: () => toast('Deleted'),
    onError: (err, _id, ctx) => {
      if (ctx?.previous) qc.setQueryData(LIST, ctx.previous);
      toastError(err);
    },
    onSettled: (_data, _err, id) => {
      qc.removeQueries({ queryKey: detailKey(id) });
      return qc.invalidateQueries({ queryKey: LIST });
    },
  });
}

export function useMarkRenewed() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: ID; input: RenewedInput }) => api.post<RenewalView>(`/api/renewals/${pathId(id)}/renewed`, input),
    onSuccess: (renewal) => {
      qc.setQueryData(detailKey(renewal.id), renewal);
      qc.setQueryData<RenewalView[]>(LIST, (old) => old?.map((r) => (r.id === renewal.id ? renewal : r)));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ALL }),
  });
}

/* ─────────────────────────────────── Energy ─────────────────────────────────── */

export function useEnergyTariff() {
  return useQuery({ queryKey: TARIFF, queryFn: () => api.get<EnergyTariff | null>('/api/energy/tariff') });
}

export function useEnergyComparison(enabled = true) {
  return useQuery({ queryKey: COMPARISON, queryFn: () => api.get<EnergyComparison>('/api/energy/comparison'), enabled });
}

export function useSaveTariff() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: EnergyTariffInput) => api.put<EnergyTariff>('/api/energy/tariff', input),
    onSuccess: (tariff) => qc.setQueryData(TARIFF, tariff),
    onSettled: () => qc.invalidateQueries({ queryKey: ['renewals', 'energy'] }),
  });
}

/** Ask the server to fetch supplier prices again. Fails soft there, so this only errors when Homewick itself is unreachable. */
export function useRefreshComparison() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<EnergyComparison>('/api/energy/comparison/refresh'),
    onSuccess: (comparison) => qc.setQueryData(COMPARISON, comparison),
    onError: toastError,
  });
}

/** Body of PUT /api/energy/references/manual. */
export interface ManualReferenceInput {
  name: string;
  electricityUnitRate: number;
  electricityStandingCharge: number;
  gasUnitRate: number | null;
  gasStandingCharge: number | null;
  asOf?: IsoDate | null;
  url?: string | null;
  /** True when these are the current Ofgem price-cap figures rather than a supplier's quote. */
  isPriceCap?: boolean;
  /** Price-cap figures: the first day of the quarter they are for. */
  periodFrom?: IsoDate | null;
}

export function useSaveManualReference() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ManualReferenceInput) => api.put<EnergyReference>('/api/energy/references/manual', input),
    onSettled: () => qc.invalidateQueries({ queryKey: ['renewals', 'energy'] }),
  });
}

export function useDeleteManualReference() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.delete('/api/energy/references/manual'),
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: COMPARISON });
      const previous = qc.getQueryData<EnergyComparison>(COMPARISON);
      qc.setQueryData<EnergyComparison>(COMPARISON, (old) => (old ? { ...old, references: old.references.filter((r) => r.id !== 'manual') } : old));
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) qc.setQueryData(COMPARISON, ctx.previous);
      toastError(err);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['renewals', 'energy'] }),
  });
}
