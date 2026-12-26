import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  ID,
  IsoDate,
  Pet,
  PetAppointment,
  PetAppointmentInput,
  PetCost,
  PetCostInput,
  PetDoseCorrectionInput,
  PetDoseInput,
  PetDoseVoidInput,
  PetFeed,
  PetHealthNote,
  PetHealthNoteInput,
  PetInput,
  PetInsurance,
  PetInsuranceInput,
  PetMarkInput,
  PetMeal,
  PetMealInput,
  PetMedication,
  PetMedicationInput,
  PetProfile,
  PetRecord,
  PetRecordInput,
  PetWalkDue,
  PetWalkInput,
  PetWalkRotaEntry,
  PetWalkRotaInput,
  PetWalkSlot,
  PetWalkSlotsInput,
  PetWalkSwapInput,
  PetWalkWeek,
  PetWeight,
  PetWeightInput,
  PetsToday,
} from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { isHeld, outbox, type Change } from '../../lib/outbox';
import { toastError } from '../../ui';
import { pathId } from '../../lib/apiPath';

/* Every key starts with the 'pets' topic so realtime invalidation reaches it. */
const ALL = ['pets'] as const;
const TODAY = ['pets', 'today'] as const;
const profileKey = (id: ID) => ['pets', 'profile', id] as const;

const e = pathId;

/** Plain fetchers. Components call the writes through `usePetsAction()`. */
export const petsApi = {
  createPet: (input: PetInput) => api.post<Pet>('/api/pets', input),
  updatePet: (id: ID, patch: Partial<PetInput>) => api.patch<Pet>(`/api/pets/${e(id)}`, patch),
  deletePet: (id: ID) => api.delete(`/api/pets/${e(id)}`),

  createMeal: (petId: ID, input: PetMealInput) => api.post<PetMeal>(`/api/pets/${e(petId)}/meals`, input),
  updateMeal: (id: ID, patch: Partial<PetMealInput>) => api.patch<PetMeal>(`/api/pets/meals/${e(id)}`, patch),
  deleteMeal: (id: ID) => api.delete(`/api/pets/meals/${e(id)}`),
  markFed: (mealId: ID, input: PetMarkInput = {}) => api.post<PetFeed>(`/api/pets/meals/${e(mealId)}/fed`, input),
  undoFed: (mealId: ID, date?: IsoDate) => api.delete<PetFeed>(`/api/pets/meals/${e(mealId)}/fed${qs({ date })}`),

  createMedication: (petId: ID, input: PetMedicationInput) => api.post<PetMedication>(`/api/pets/${e(petId)}/medications`, input),
  updateMedication: (id: ID, patch: Partial<PetMedicationInput>) => api.patch<PetMedication>(`/api/pets/medications/${e(id)}`, patch),
  deleteMedication: (id: ID) => api.delete(`/api/pets/medications/${e(id)}`),
  markGiven: (medId: ID, input: PetDoseInput = {}) => api.post<PetMedication>(`/api/pets/medications/${e(medId)}/given`, input),
  undoGiven: (doseId: ID) => api.delete<PetMedication>(`/api/pets/doses/${e(doseId)}`),
  /** Grown-ups: strike a recorded dose off (it stays on the log) or correct it. */
  voidDose: (doseId: ID, input: PetDoseVoidInput) => api.post<PetMedication>(`/api/pets/doses/${e(doseId)}/void`, input),
  correctDose: (doseId: ID, input: PetDoseCorrectionInput) => api.post<PetMedication>(`/api/pets/doses/${e(doseId)}/correct`, input),

  createAppointment: (petId: ID, input: PetAppointmentInput) => api.post<PetAppointment>(`/api/pets/${e(petId)}/appointments`, input),
  updateAppointment: (id: ID, patch: Partial<PetAppointmentInput>) => api.patch<PetAppointment>(`/api/pets/appointments/${e(id)}`, patch),
  deleteAppointment: (id: ID) => api.delete(`/api/pets/appointments/${e(id)}`),
  /** "Add to calendar" / "Take off the calendar": the server makes, moves and removes the event. */
  addToCalendar: (id: ID) => api.post<PetAppointment>(`/api/pets/appointments/${e(id)}/calendar`, {}),
  removeFromCalendar: (id: ID) => api.delete<PetAppointment>(`/api/pets/appointments/${e(id)}/calendar`),

  createRecord: (petId: ID, input: PetRecordInput) => api.post<PetRecord>(`/api/pets/${e(petId)}/records`, input),
  updateRecord: (id: ID, patch: Partial<PetRecordInput>) => api.patch<PetRecord>(`/api/pets/records/${e(id)}`, patch),
  deleteRecord: (id: ID) => api.delete(`/api/pets/records/${e(id)}`),

  createInsurance: (petId: ID, input: PetInsuranceInput) => api.post<PetInsurance>(`/api/pets/${e(petId)}/insurance`, input),
  updateInsurance: (id: ID, patch: Partial<PetInsuranceInput>) => api.patch<PetInsurance>(`/api/pets/insurance/${e(id)}`, patch),
  deleteInsurance: (id: ID) => api.delete(`/api/pets/insurance/${e(id)}`),

  createCost: (petId: ID, input: PetCostInput) => api.post<PetCost>(`/api/pets/${e(petId)}/costs`, input),
  updateCost: (id: ID, patch: Partial<PetCostInput>) => api.patch<PetCost>(`/api/pets/costs/${e(id)}`, patch),
  deleteCost: (id: ID) => api.delete(`/api/pets/costs/${e(id)}`),

  createWeight: (petId: ID, input: PetWeightInput) => api.post<PetWeight>(`/api/pets/${e(petId)}/weights`, input),
  deleteWeight: (id: ID) => api.delete(`/api/pets/weights/${e(id)}`),
  createHealthNote: (petId: ID, input: PetHealthNoteInput) => api.post<PetHealthNote>(`/api/pets/${e(petId)}/health`, input),
  updateHealthNote: (id: ID, patch: Partial<PetHealthNoteInput>) => api.patch<PetHealthNote>(`/api/pets/health/${e(id)}`, patch),
  deleteHealthNote: (id: ID) => api.delete(`/api/pets/health/${e(id)}`),

  saveSlots: (input: PetWalkSlotsInput) => api.put<PetWalkSlot[]>('/api/pets/walks/slots', input),
  setRota: (petId: ID, input: PetWalkRotaInput) => api.put<PetWalkRotaEntry[]>(`/api/pets/${e(petId)}/walks/rota`, input),
  swapWalk: (petId: ID, input: PetWalkSwapInput) => api.post<PetWalkDue>(`/api/pets/${e(petId)}/walks/swap`, input),
  markWalked: (petId: ID, input: PetWalkInput = {}) => api.post<PetWalkDue>(`/api/pets/${e(petId)}/walks`, input),
  updateWalk: (walkId: ID, patch: { minutes?: number | null; note?: string }) => api.patch<PetWalkDue>(`/api/pets/walks/${e(walkId)}`, patch),
  undoWalked: (walkId: ID) => api.delete(`/api/pets/walks/${e(walkId)}`),
};

/* ─────────────────────────────────── Reads ─────────────────────────────────── */

export function usePets(includeArchived = false) {
  return useQuery({ queryKey: ['pets', 'list', includeArchived], queryFn: () => api.get<Pet[]>(`/api/pets${qs({ includeArchived: includeArchived ? 1 : undefined })}`) });
}

/** Today's feeds, doses and walks for every pet. Refetched every minute so "due" and "late" keep up with the clock. */
export function usePetsToday() {
  return useQuery({ queryKey: TODAY, queryFn: () => api.get<PetsToday>('/api/pets/today'), refetchInterval: 60_000 });
}

export function usePetProfile(id: ID) {
  return useQuery({ queryKey: profileKey(id), queryFn: () => api.get<PetProfile>(`/api/pets/${e(id)}`), refetchInterval: 60_000 });
}

export function useWalkWeek(start: IsoDate) {
  return useQuery({ queryKey: ['pets', 'walks', 'week', start], queryFn: () => api.get<PetWalkWeek>(`/api/pets/walks/week${qs({ start })}`), placeholderData: (prev) => prev });
}

/* ─────────────────────────────────── Writes ────────────────────────────────── */

/**
 * Run any of the `petsApi` writes: `const act = usePetsAction(); act.mutate(() => petsApi.deleteMeal(id), { onSuccess })`.
 * Errors are shown as a toast; every pets query is refreshed afterwards.
 */
export function usePetsAction() {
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
    <T,>(run: () => Promise<T>, opts?: { onSuccess?: (data: T) => void }): void => {
      setPending((n) => n + 1);
      run()
        .then((data) => opts?.onSuccess?.(data), toastError)
        .finally(() => {
          if (mounted.current) setPending((n) => n - 1);
          void qc.invalidateQueries({ queryKey: ALL });
        });
    },
    [qc],
  );
  return { mutate, isPending: pending > 0 };
}

/** Swap one feed in every cached view that holds it (today and any open profile). */
function patchFeed(qc: QueryClient, mealId: ID, date: IsoDate, change: (f: PetFeed) => PetFeed): void {
  const apply = (list: PetFeed[]) => list.map((f) => (f.mealId === mealId && f.date === date ? change(f) : f));
  qc.setQueriesData<PetsToday>({ queryKey: TODAY }, (old) => (old ? { ...old, feeds: apply(old.feeds) } : old));
  qc.setQueriesData<PetProfile>({ queryKey: ['pets', 'profile'] }, (old) => (old ? { ...old, feedsToday: apply(old.feedsToday) } : old));
}

/**
 * "Fed" (or taking it back) as an outbox change: with no signal it is kept on the device and sent later. The
 * day always travels with it, so a breakfast ticked offline at 7am still counts for that day when it arrives.
 * `memberId` says who fed (left out = whoever is signed in); `fedBy` is what to show in the meantime.
 */
export function fedChange(feed: PetFeed, fed: boolean, opts: { memberId?: ID | null; fedBy: ID | null }): Change {
  const path = `/api/pets/meals/${e(feed.mealId)}/fed`;
  const meal = `${feed.petName}’s ${feed.name.toLowerCase()}`;
  return {
    method: fed ? 'POST' : 'DELETE',
    path: fed ? path : `${path}${qs({ date: feed.date })}`,
    body: fed ? ({ date: feed.date, ...(opts.memberId !== undefined && opts.memberId !== null ? { memberId: opts.memberId } : {}) } satisfies PetMarkInput) : undefined,
    label: fed ? `Mark ${meal} as fed` : `Take back “fed” for ${meal}`,
    topic: 'pets',
    effect: { type: 'pet.fed', mealId: feed.mealId, title: meal, date: feed.date, fed, fedBy: fed ? opts.fedBy : null },
    mergeKey: `pet-fed:${feed.mealId}:${feed.date}`,
  };
}

/** "Fed" / undo, shown straight away and put right if the server says otherwise. */
export function useFeedTick(meId: ID | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ feed, fed, memberId }: { feed: PetFeed; fed: boolean; memberId?: ID | null }) =>
      outbox.send<PetFeed>(fedChange(feed, fed, { memberId, fedBy: memberId === undefined ? meId : memberId })),
    onMutate: async ({ feed, fed, memberId }) => {
      await qc.cancelQueries({ queryKey: ALL });
      patchFeed(qc, feed.mealId, feed.date, (f) =>
        fed ? { ...f, state: 'fed', fedBy: memberId === undefined ? meId : memberId, fedAt: new Date().toISOString(), canMark: true } : { ...f, state: 'due', fedBy: null, fedAt: null },
      );
    },
    onSuccess: (feed) => feed && patchFeed(qc, feed.mealId, feed.date, () => feed),
    onError: (err) => !isHeld(err) && toastError(err),
    onSettled: () => qc.invalidateQueries({ queryKey: ALL }),
  });
}
