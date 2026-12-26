import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  ID,
  TravelDocumentInput,
  TravelDocumentView,
  TripBooking,
  TripBookingInput,
  TripBudgetInput,
  TripBudgetView,
  TripCountry,
  TripDetail,
  TripIdea,
  TripIdeaInput,
  TripIdeaPromoteInput,
  TripInput,
  TripNextView,
  TripPackingApplyInput,
  TripPackingItem,
  TripPackingItemInput,
  TripPackingTemplate,
  TripPlanItem,
  TripPlanItemInput,
  TripSpend,
  TripSpendInput,
  TripSummary,
  TripTraveller,
  TripTravellerInput,
} from '@homewick/shared';
import { api } from '../../lib/api';
import { pathId } from '../../lib/apiPath';

/* Every key starts with the 'trips' topic so realtime invalidation reaches it. */
const ALL = ['trips'] as const;
const LIST = ['trips', 'list'] as const;
const NEXT = ['trips', 'next'] as const;
const DOCUMENTS = ['trips', 'documents'] as const;
const detailKey = (id: ID) => ['trips', 'detail', id] as const;
const budgetKey = (id: ID) => ['trips', 'budget', id] as const;

const enc = pathId;
const tripUrl = (id: ID, rest = '') => `/api/trips/${enc(id)}${rest}`;

/* ─────────────────────────────────── Reads ─────────────────────────────────── */

export function useTrips() {
  return useQuery({ queryKey: LIST, queryFn: () => api.get<TripSummary[]>('/api/trips') });
}

export function useNextTrip() {
  return useQuery({ queryKey: NEXT, queryFn: () => api.get<TripNextView>('/api/trips/next') });
}

export function useTrip(id: ID) {
  return useQuery({ queryKey: detailKey(id), queryFn: () => api.get<TripDetail>(tripUrl(id)), retry: false });
}

export function useTripBudget(id: ID, enabled = true) {
  return useQuery({ queryKey: budgetKey(id), queryFn: () => api.get<TripBudgetView>(tripUrl(id, '/budget')), enabled });
}

export function useTravelDocuments() {
  return useQuery({ queryKey: DOCUMENTS, queryFn: () => api.get<TravelDocumentView[]>('/api/trips/documents') });
}

/** Each person's nationality for the passport checks (adults see everyone, children themselves). Never a passport number. */
export function useTravellers() {
  return useQuery({ queryKey: ['trips', 'travellers'], queryFn: () => api.get<TripTraveller[]>('/api/trips/travellers') });
}

/** Countries Homewick knows a passport rule for. They never change while the app is open. */
export function useCountries() {
  return useQuery({ queryKey: ['trips', 'countries'], queryFn: () => api.get<TripCountry[]>('/api/trips/countries'), staleTime: Infinity });
}

export function usePackingTemplates(enabled = true) {
  return useQuery({ queryKey: ['trips', 'packing-templates'], queryFn: () => api.get<TripPackingTemplate[]>('/api/trips/packing-templates'), staleTime: Infinity, enabled });
}

/* ────────────────────────────────── Writes ─────────────────────────────────── */

/** A plain write: run it, then refresh everything about trips. */
function useWrite<TVars, TResult>(fn: (vars: TVars) => Promise<TResult>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: ALL }) });
}

export const useCreateTrip = () => useWrite((input: TripInput) => api.post<TripDetail>('/api/trips', input));
export const useUpdateTrip = () => useWrite(({ id, patch }: { id: ID; patch: Partial<TripInput> }) => api.patch<TripDetail>(tripUrl(id), patch));

/**
 * Delete a trip (the server takes its calendar event with it). The page showing the trip should be
 * left first; its cached copy is dropped here so nothing asks the server for a trip that has gone.
 */
export async function deleteTrip(qc: QueryClient, trip: Pick<TripDetail, 'id'>): Promise<void> {
  try {
    await api.delete(tripUrl(trip.id));
    qc.removeQueries({ queryKey: detailKey(trip.id) });
    qc.removeQueries({ queryKey: budgetKey(trip.id) });
    qc.setQueryData<TripSummary[]>(LIST, (old) => old?.filter((t) => t.id !== trip.id));
  } finally {
    await Promise.all([qc.invalidateQueries({ queryKey: ALL }), qc.invalidateQueries({ queryKey: ['events'] })]);
  }
}

export const useCreateBooking = () => useWrite(({ tripId, input }: { tripId: ID; input: TripBookingInput }) => api.post<TripBooking>(tripUrl(tripId, '/bookings'), input));
export const useUpdateBooking = () =>
  useWrite(({ tripId, id, patch }: { tripId: ID; id: ID; patch: Partial<TripBookingInput> }) => api.patch<TripBooking>(tripUrl(tripId, `/bookings/${enc(id)}`), patch));
export const useDeleteBooking = () => useWrite(({ tripId, id }: { tripId: ID; id: ID }) => api.delete(tripUrl(tripId, `/bookings/${enc(id)}`)));

export const useCreatePlanItem = () => useWrite(({ tripId, input }: { tripId: ID; input: TripPlanItemInput }) => api.post<TripPlanItem>(tripUrl(tripId, '/plan'), input));
export const useUpdatePlanItem = () =>
  useWrite(({ tripId, id, patch }: { tripId: ID; id: ID; patch: Partial<TripPlanItemInput> }) => api.patch<TripPlanItem>(tripUrl(tripId, `/plan/${enc(id)}`), patch));
export const useDeletePlanItem = () => useWrite(({ tripId, id }: { tripId: ID; id: ID }) => api.delete(tripUrl(tripId, `/plan/${enc(id)}`)));

export const useCreateIdea = () => useWrite(({ tripId, input }: { tripId: ID; input: TripIdeaInput }) => api.post<TripIdea>(tripUrl(tripId, '/ideas'), input));
export const useUpdateIdea = () =>
  useWrite(({ tripId, id, patch }: { tripId: ID; id: ID; patch: Partial<TripIdeaInput> }) => api.patch<TripIdea>(tripUrl(tripId, `/ideas/${enc(id)}`), patch));
export const useDeleteIdea = () => useWrite(({ tripId, id }: { tripId: ID; id: ID }) => api.delete(tripUrl(tripId, `/ideas/${enc(id)}`)));
export const usePromoteIdea = () =>
  useWrite(({ tripId, id, input }: { tripId: ID; id: ID; input: TripIdeaPromoteInput }) => api.post<TripPlanItem>(tripUrl(tripId, `/ideas/${enc(id)}/promote`), input));

/** Change the cached trip straight away; hand back the old copy so a failure can put it back. */
async function patchDetail(qc: QueryClient, tripId: ID, change: (trip: TripDetail) => TripDetail): Promise<{ previous: TripDetail | undefined }> {
  await qc.cancelQueries({ queryKey: detailKey(tripId) });
  const previous = qc.getQueryData<TripDetail>(detailKey(tripId));
  if (previous) qc.setQueryData<TripDetail>(detailKey(tripId), change(previous));
  return { previous };
}

/** Hearts fill in the moment they are tapped. */
export function useHeartIdea(meId: ID | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, id, on }: { tripId: ID; id: ID; on: boolean }) => api.post<TripIdea>(tripUrl(tripId, `/ideas/${enc(id)}/heart`), { on }),
    onMutate: ({ tripId, id, on }) =>
      patchDetail(qc, tripId, (trip) => ({
        ...trip,
        ideas: trip.ideas.map((idea) => (idea.id !== id || !meId ? idea : { ...idea, hearts: on ? [...new Set([...idea.hearts, meId])] : idea.hearts.filter((h) => h !== meId) })),
      })),
    onError: (_err, { tripId }, ctx) => {
      if (ctx?.previous) qc.setQueryData(detailKey(tripId), ctx.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ALL }),
  });
}

export const useAddPackingItem = () => useWrite(({ tripId, input }: { tripId: ID; input: TripPackingItemInput }) => api.post<TripPackingItem>(tripUrl(tripId, '/packing'), input));
export const useApplyPacking = () => useWrite(({ tripId, input }: { tripId: ID; input: TripPackingApplyInput }) => api.post<{ added: number }>(tripUrl(tripId, '/packing/apply'), input));
export const useDeletePackingItem = () => useWrite(({ tripId, id }: { tripId: ID; id: ID }) => api.delete(tripUrl(tripId, `/packing/${enc(id)}`)));

/** Ticking something off is instant, and undone if the server says no. */
export function useTickPackingItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, id, packed }: { tripId: ID; id: ID; packed: boolean }) => api.patch<TripPackingItem>(tripUrl(tripId, `/packing/${enc(id)}`), { packed }),
    onMutate: ({ tripId, id, packed }) =>
      patchDetail(qc, tripId, (trip) => {
        const items = trip.packing.items.map((item) => (item.id === id ? { ...item, packed } : item));
        return { ...trip, packing: { ...trip.packing, items, packed: items.filter((i) => i.packed).length } };
      }),
    onError: (_err, { tripId }, ctx) => {
      if (ctx?.previous) qc.setQueryData(detailKey(tripId), ctx.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ALL }),
  });
}

export const useSaveBudget = () => useWrite(({ tripId, input }: { tripId: ID; input: TripBudgetInput }) => api.put<TripBudgetView>(tripUrl(tripId, '/budget'), input));
export const useAddSpend = () => useWrite(({ tripId, input }: { tripId: ID; input: TripSpendInput }) => api.post<TripSpend>(tripUrl(tripId, '/spends'), input));
export const useUpdateSpend = () =>
  useWrite(({ tripId, id, patch }: { tripId: ID; id: ID; patch: TripSpendInput }) => api.patch<TripSpend>(tripUrl(tripId, `/spends/${enc(id)}`), patch));
export const useDeleteSpend = () => useWrite(({ tripId, id }: { tripId: ID; id: ID }) => api.delete(tripUrl(tripId, `/spends/${enc(id)}`)));

export const useCreateDocument = () => useWrite((input: TravelDocumentInput) => api.post<TravelDocumentView>('/api/trips/documents', input));
export const useUpdateDocument = () => useWrite(({ id, patch }: { id: ID; patch: Partial<TravelDocumentInput> }) => api.patch<TravelDocumentView>(`/api/trips/documents/${enc(id)}`, patch));
export const useSetTraveller = () => useWrite(({ memberId, input }: { memberId: ID; input: TripTravellerInput }) => api.put<TripTraveller>(`/api/trips/travellers/${enc(memberId)}`, input));
export const useDeleteDocument = () => useWrite((id: ID) => api.delete(`/api/trips/documents/${enc(id)}`));

/* ─────────────────────────── The family calendar ───────────────────────────── */

/**
 * Put a trip on the family calendar, or take it off. The server makes, moves and deletes the
 * event itself (whoever edits the trip), so all the web does is ask.
 */
export function useTripCalendar() {
  const qc = useQueryClient();
  const done = () => Promise.all([qc.invalidateQueries({ queryKey: ALL }), qc.invalidateQueries({ queryKey: ['events'] })]);
  const add = useMutation({ mutationFn: (tripId: ID) => api.post<TripDetail>(tripUrl(tripId, '/calendar')), onSettled: done });
  const remove = useMutation({ mutationFn: (tripId: ID) => api.delete<TripDetail>(tripUrl(tripId, '/calendar')), onSettled: done });
  return { add, remove };
}
