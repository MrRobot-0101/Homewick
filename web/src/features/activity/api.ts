import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { differenceInCalendarDays, format, formatDistanceToNowStrict } from 'date-fns';
import type { ActivityPage, ID, PlatformRetention } from '@homewick/shared';
import { api, qs } from '../../lib/api';

export interface ActivityFilters {
  module: string | null;
  memberId: ID | null;
}

/** The household activity log, newest first, a page at a time. */
export function useActivity(filters: ActivityFilters, enabled = true) {
  return useInfiniteQuery({
    queryKey: ['activity', filters.module, filters.memberId],
    queryFn: ({ pageParam }) => api.get<ActivityPage>(`/api/activity${qs({ limit: 30, module: filters.module, memberId: filters.memberId, before: pageParam })}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
}

/** How long history is kept (grown-ups can read it; admins change it). Refreshed with Recently deleted. */
export function useRetention(enabled = true) {
  return useQuery({ queryKey: ['trash', 'retention'], queryFn: () => api.get<PlatformRetention>('/api/platform/retention'), enabled, staleTime: 60_000 });
}

export function useUpdateRetention() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<PlatformRetention>) => api.put<PlatformRetention>('/api/platform/retention', patch),
    onSuccess: (data) => {
      qc.setQueryData(['trash', 'retention'], data);
      qc.invalidateQueries({ queryKey: ['trash'] });
      qc.invalidateQueries({ queryKey: ['activity'] });
    },
  });
}

/** "just now", "2 hours ago", "yesterday", then "Mon 7 Dec" (with the year once it is not this year). */
export function whenAgo(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const secs = (now.getTime() - d.getTime()) / 1000;
  if (secs < 60) return 'just now';
  const days = differenceInCalendarDays(now, d);
  if (days === 0) return formatDistanceToNowStrict(d, { addSuffix: true });
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return format(d, d.getFullYear() === now.getFullYear() ? 'EEE d MMM' : 'EEE d MMM yyyy');
}

/** "Mon 7 Dec" (with the year once it is not this year). */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  return format(d, d.getFullYear() === now.getFullYear() ? 'EEE d MMM' : 'EEE d MMM yyyy');
}
