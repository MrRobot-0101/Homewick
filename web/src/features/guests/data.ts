import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Guest, GuestInput, ID } from '@homewick/shared';
import { api } from '../../lib/api';
import { pathId } from '../../lib/apiPath';

/** The household's saved guests. The first key is the realtime topic "guests". */
const guestsQuery = { queryKey: ['guests'], queryFn: () => api.get<Guest[]>('/api/guests'), staleTime: 5 * 60_000 };

export function useGuests(): Guest[] {
  return useQuery(guestsQuery).data ?? [];
}

/** False until the guests have arrived, while `useGuests` still answers with nobody. */
export function useGuestsLoaded(): boolean {
  return useQuery(guestsQuery).data !== undefined;
}

export function useGuestMap(): Map<ID, Guest> {
  const guests = useGuests();
  return useMemo(() => new Map(guests.map((g) => [g.id, g])), [guests]);
}

/** Add, rename and remove guests. Removing or renaming touches events and trips too, so they refresh. */
export function useGuestMutations() {
  const qc = useQueryClient();
  const settle = () => {
    void qc.invalidateQueries({ queryKey: ['guests'] });
    void qc.invalidateQueries({ queryKey: ['events'] });
    void qc.invalidateQueries({ queryKey: ['trips'] });
  };
  const create = useMutation({ mutationFn: (input: GuestInput) => api.post<Guest>('/api/guests', input), onSuccess: settle });
  const rename = useMutation({ mutationFn: ({ id, name }: { id: ID; name: string }) => api.patch<Guest>(`/api/guests/${pathId(id)}`, { name }), onSuccess: settle });
  const remove = useMutation({ mutationFn: (id: ID) => api.delete(`/api/guests/${pathId(id)}`), onSuccess: settle });
  return { create, rename, remove };
}
