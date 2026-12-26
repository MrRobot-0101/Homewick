import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ID,
  Medicine,
  MedicineInput,
  MedicineLogInput,
  MedicinePerson,
  MedicineSettingsInput,
  MedicinesOverview,
  MedicinesToday,
} from '@homewick/shared';
import { api } from '../../lib/api';
import { toastError } from '../../ui';
import { pathId } from '../../lib/apiPath';

/* Every key starts with the 'medicines' topic so realtime invalidation reaches it. */
const ALL = ['medicines'] as const;
const e = pathId;

/** Plain fetchers. Components call the writes through `useMedicinesAction()` (or `useLogDose()` for doses). */
export const medicinesApi = {
  create: (memberId: ID, input: MedicineInput) => api.post<Medicine>(`/api/medicines/people/${e(memberId)}/medicines`, input),
  update: (id: ID, patch: Partial<MedicineInput>) => api.patch<Medicine>(`/api/medicines/${e(id)}`, patch),
  remove: (id: ID) => api.delete(`/api/medicines/${e(id)}`),
  log: (id: ID, input: MedicineLogInput) => api.post<Medicine>(`/api/medicines/${e(id)}/log`, input),
  undo: (logId: ID) => api.post<Medicine>(`/api/medicines/logs/${e(logId)}/undo`, {}),
  refill: (id: ID, add: number) => api.post<Medicine>(`/api/medicines/${e(id)}/refill`, { add }),
  saveSettings: (memberId: ID, input: MedicineSettingsInput) => api.put<MedicinePerson>(`/api/medicines/people/${e(memberId)}/settings`, input),
  exportUrl: (memberId: ID) => `/api/medicines/export?memberId=${e(memberId)}`,
};

/** Today's doses for everyone the viewer may see. Refetched every minute so "due" and "late" keep up with the clock. */
export function useMedicinesToday(enabled = true) {
  return useQuery({ queryKey: ['medicines', 'today'], queryFn: () => api.get<MedicinesToday>('/api/medicines/today'), refetchInterval: 60_000, enabled });
}

/** Everyone whose medicines the viewer may see, with each medicine and its recent log. */
export function useMedicinesOverview() {
  return useQuery({ queryKey: ['medicines', 'overview'], queryFn: () => api.get<MedicinesOverview>('/api/medicines'), refetchInterval: 60_000 });
}

export function useMedicinePerson(memberId: ID) {
  return useQuery({ queryKey: ['medicines', 'person', memberId], queryFn: () => api.get<MedicinePerson>(`/api/medicines/people/${e(memberId)}`), retry: false });
}

/**
 * Run any of the `medicinesApi` writes: `act.mutate(() => medicinesApi.remove(id), { onSuccess })`.
 * Errors are shown as a toast; every medicines query is refreshed afterwards.
 */
export function useMedicinesAction() {
  const qc = useQueryClient();
  const [pending, setPending] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const mutate = useCallback(
    <T,>(run: () => Promise<T>, opts?: { onSuccess?: (data: T) => void; onError?: (err: unknown) => boolean | void }): void => {
      setPending((n) => n + 1);
      run()
        .then(
          (data) => opts?.onSuccess?.(data),
          (err) => {
            // onError returns true when it has dealt with the error itself.
            if (!opts?.onError?.(err)) toastError(err);
          },
        )
        .finally(() => {
          if (mounted.current) setPending((n) => n - 1);
          void qc.invalidateQueries({ queryKey: ALL });
        });
    },
    [qc],
  );
  return { mutate, isPending: pending > 0 };
}
