import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UpdateCheckStatus } from '@homewick/shared';
import { api } from '../../lib/api';
import { toastError } from '../../ui';

/** Under the `settings` topic, so an answer on one device reaches the others. */
const KEY = ['settings', 'update-check'] as const;

/** What was asked for, and what is sent for it. In one place, so Today and Settings promise the same. */
export const UPDATE_CHECK_PRIVACY =
  'Homewick reads one small public file from homewick.app, at most once a day. Nothing about your household is sent. The website sees your internet address, as any website does.';

export function useUpdateCheck(isAdmin: boolean) {
  return useQuery({ queryKey: KEY, queryFn: () => api.get<UpdateCheckStatus>('/api/admin/update-check'), enabled: isAdmin, staleTime: 5 * 60_000 });
}

export function useSetUpdateCheck() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => api.patch<UpdateCheckStatus>('/api/admin/update-check', { enabled }),
    onSuccess: (data) => qc.setQueryData(KEY, data),
    onError: toastError,
  });
}

export function useCloseUpdate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: string) => api.post<UpdateCheckStatus>('/api/admin/update-check/close', { version }),
    onSuccess: (data) => qc.setQueryData(KEY, data),
    onError: toastError,
  });
}
