import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Bin, BinCollection, BinOverride, CouncilListItem, CouncilStatusPlus, Holiday, HouseholdSettings, IsoDate, SettingsPatch } from '@homewick/shared';
import { api, qs } from '../../../lib/api';
import { useEntitled } from '../../../lib/licence';
import { useUpdateSettings } from '../../../lib/hooks';
import { toastError } from '../../../ui';

/* Query keys always start with the Topic they depend on so realtime invalidation reaches them. */
export const BINS_KEY = ['bins', 'list'] as const;
export const UPCOMING_DAYS = 60;
export const UPCOMING_KEY = ['bins', 'upcoming', UPCOMING_DAYS] as const;
export const OVERRIDES_KEY = ['bins', 'overrides'] as const;

export const useBins = () => useQuery({ queryKey: BINS_KEY, queryFn: () => api.get<Bin[]>('/api/bins') });
export const useUpcomingCollections = () => useQuery({ queryKey: UPCOMING_KEY, queryFn: () => api.get<BinCollection[]>(`/api/bins/upcoming${qs({ days: UPCOMING_DAYS })}`) });
export const useBinOverrides = () => useQuery({ queryKey: OVERRIDES_KEY, queryFn: () => api.get<BinOverride[]>('/api/bins/overrides') });

/* Bin days from the council. Both keys start with the `bins` topic: a fetch on the server refreshes them like any other bin change. */
export const COUNCIL_KEY = ['bins', 'council', 'status'] as const;
export const COUNCIL_LIST_KEY = ['bins', 'council', 'list'] as const;
/** Council look-ups are part of Plus: the status is only asked for when the household has them. */
export function useCouncilStatus() {
  const enabled = useEntitled('bins.councilIntegration');
  return useQuery({ queryKey: COUNCIL_KEY, queryFn: () => api.get<CouncilStatusPlus>('/api/bins/council'), enabled });
}
/** The councils for the picker (a few hundred entries): only fetched while the set-up screen is open. */
export const useCouncilList = (enabled: boolean) => useQuery({ queryKey: COUNCIL_LIST_KEY, queryFn: () => api.get<CouncilListItem[]>('/api/bins/council/councils'), enabled, staleTime: 60 * 60_000 });

/** Bank + school holidays overlapping a range (the caller filters by type). */
export const useHolidays = (from: IsoDate, to: IsoDate) =>
  useQuery({ queryKey: ['holidays', from, to], queryFn: () => api.get<Holiday[]>(`/api/holidays${qs({ from, to })}`), staleTime: 60 * 60_000 });

export const REGION_LABELS: Record<'england-and-wales' | 'scotland' | 'northern-ireland', string> = {
  'england-and-wales': 'England and Wales',
  scotland: 'Scotland',
  'northern-ireland': 'Northern Ireland',
};

/** Same key and fetcher as `useSettings()` in lib/hooks, but with the loading/error state exposed. */
export const useSettingsQuery = () => useQuery({ queryKey: ['settings'], queryFn: () => api.get<HouseholdSettings>('/api/settings'), staleTime: 5 * 60_000 });

type FlatSettingsPatch = Pick<SettingsPatch, 'schoolHolidays' | 'interests' | 'searchRadiusKm'>;

/**
 * Saves household settings through `useUpdateSettings()` while showing the
 * change straight away; puts the old value back (and says why) if the save fails. With a `queue`, saves go one at a time.
 */
export function useOptimisticSettings(queue?: string) {
  const qc = useQueryClient();
  const update = useUpdateSettings(queue);
  const patch = (changes: FlatSettingsPatch, opts: { onSuccess?: () => void; onError?: () => void } = {}) => {
    const previous = qc.getQueryData<HouseholdSettings>(['settings']);
    if (previous) qc.setQueryData<HouseholdSettings>(['settings'], { ...previous, ...changes });
    // Promise handlers (rather than per-call mutate callbacks) so every save is accounted for, even when several overlap.
    update.mutateAsync(changes).then(
      () => {
        if ('schoolHolidays' in changes) qc.invalidateQueries({ queryKey: ['holidays'] });
        if ('interests' in changes || 'searchRadiusKm' in changes) qc.invalidateQueries({ queryKey: ['discover'] });
        opts.onSuccess?.();
      },
      (err: unknown) => {
        if (previous) qc.setQueryData(['settings'], previous);
        qc.invalidateQueries({ queryKey: ['settings'] });
        toastError(err);
        opts.onError?.();
      },
    );
  };
  return { patch, isPending: update.isPending };
}
