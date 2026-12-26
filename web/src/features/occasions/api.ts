import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BucketListInput,
  BucketListItem,
  CalendarEvent,
  DateIdea,
  DateIdeaCalendarInput,
  DateIdeaInput,
  DateNightPlan,
  EventInput,
  FormerMemberArchive,
  GiftBudgetInput,
  GiftIdea,
  GiftIdeaInput,
  ID,
  IsoDate,
  OccasionGiftsView,
  OccasionInput,
  OccasionNote,
  OccasionNoteInput,
  OccasionPatch,
  OccasionsSettings,
  OccasionPerson,
  OccasionPersonInput,
  OccasionView,
  Wishlist,
  WishlistClaimInput,
  WishlistItem,
  WishlistItemInput,
} from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { pathId } from '../../lib/apiPath';

/* Every key starts with the 'occasions' topic so realtime invalidation reaches it. */
const ALL = ['occasions'] as const;
const enc = pathId;

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ALL });
}

/* ───────────────────────────────── Occasions ───────────────────────────────── */

export function useOccasions(opts: { includePast?: boolean; includeHidden?: boolean } = {}) {
  return useQuery({
    queryKey: ['occasions', 'list', Boolean(opts.includePast), Boolean(opts.includeHidden)],
    queryFn: () => api.get<OccasionView[]>(`/api/occasions${qs({ includePast: opts.includePast ? 1 : null, includeHidden: opts.includeHidden ? 1 : null })}`),
  });
}

export function useOccasionGifts(id: ID, year?: number) {
  return useQuery({
    queryKey: ['occasions', 'gifts-for', id, year ?? 'now'],
    queryFn: () => api.get<OccasionGiftsView>(`/api/occasions/${enc(id)}/gifts${qs({ year })}`),
    retry: false,
  });
}

export function useSaveOccasion() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (v: { id?: ID; input: OccasionInput | OccasionPatch }) =>
      v.id ? api.patch<OccasionView>(`/api/occasions/${enc(v.id)}`, v.input) : api.post<OccasionView>('/api/occasions', v.input),
    onSettled: done,
  });
}

export function useDeleteOccasion() {
  const done = useInvalidate();
  // Not awaited: whoever deleted it moves away from its page first, rather than watching that page refetch and find nothing.
  return useMutation({ mutationFn: (id: ID) => api.delete(`/api/occasions/${enc(id)}`), onSettled: () => void done() });
}

export function usePeople() {
  return useQuery({ queryKey: ['occasions', 'people'], queryFn: () => api.get<OccasionPerson[]>('/api/occasions/people') });
}

export function useSavePerson() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (v: { id?: ID; input: OccasionPersonInput | Partial<OccasionPersonInput> }) =>
      v.id ? api.patch<OccasionPerson>(`/api/occasions/people/${enc(v.id)}`, v.input) : api.post<OccasionPerson>('/api/occasions/people', v.input),
    onSettled: done,
  });
}

export function useDeletePerson() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (id: ID) => api.delete(`/api/occasions/people/${enc(id)}`), onSettled: done });
}

/* ─────────────────────────────────── Notes ─────────────────────────────────── */

/** The notes on an occasion the viewer may read (each says who else can). */
export function useOccasionNotes(id: ID, enabled = true) {
  return useQuery({ queryKey: ['occasions', 'notes', id], queryFn: () => api.get<OccasionNote[]>(`/api/occasions/${enc(id)}/notes`), enabled });
}

export function useSaveNote(occasionId: ID) {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (v: { id?: ID; input: OccasionNoteInput | Partial<OccasionNoteInput> }) =>
      v.id ? api.patch<OccasionNote>(`/api/occasions/notes/${enc(v.id)}`, v.input) : api.post<OccasionNote>(`/api/occasions/${enc(occasionId)}/notes`, v.input),
    onSettled: done,
  });
}

export function useDeleteNote() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (id: ID) => api.delete(`/api/occasions/notes/${enc(id)}`), onSettled: done });
}

/* ────────────────────────────────── Settings ───────────────────────────────── */

export function useOccasionsSettings() {
  return useQuery({ queryKey: ['occasions', 'settings'], queryFn: () => api.get<OccasionsSettings>('/api/occasions/settings') });
}

export function useSaveOccasionsSettings() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (input: Partial<OccasionsSettings>) => api.put<OccasionsSettings>('/api/occasions/settings', input), onSettled: done });
}

/* ───────────────────────── Presents kept for people who have left ───────────────────────── */

export function useFormerArchive() {
  return useQuery({ queryKey: ['occasions', 'archive'], queryFn: () => api.get<FormerMemberArchive[]>('/api/occasions/archive') });
}

export function useDeleteArchivedGift() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (giftId: ID) => api.delete(`/api/occasions/archive/gifts/${enc(giftId)}`), onSettled: done });
}

export function usePurgeFormer() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (id: ID) => api.delete<{ removed: number }>(`/api/occasions/archive/${enc(id)}`), onSettled: done });
}

/* ─────────────────────────────── Gifts & budgets ───────────────────────────── */

/** Ideas that are not tied to an occasion yet. */
export function useAnyTimeGifts() {
  return useQuery({ queryKey: ['occasions', 'gifts', 'any-time'], queryFn: () => api.get<GiftIdea[]>('/api/occasions/gifts?occasionId=none') });
}

export function useSaveGift() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (v: { id?: ID; input: GiftIdeaInput | Partial<GiftIdeaInput> }) =>
      v.id ? api.patch<GiftIdea>(`/api/occasions/gifts/${enc(v.id)}`, v.input) : api.post<GiftIdea>('/api/occasions/gifts', v.input),
    onSettled: done,
  });
}

export function useDeleteGift() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (id: ID) => api.delete(`/api/occasions/gifts/${enc(id)}`), onSettled: done });
}

export function useSetBudget(occasionId: ID) {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (input: GiftBudgetInput) => api.put<OccasionGiftsView>(`/api/occasions/${enc(occasionId)}/budget`, input),
    onSettled: done,
  });
}

/* ───────────────────────────────── Wishlists ───────────────────────────────── */

export function useWishlists() {
  return useQuery({ queryKey: ['occasions', 'wishlists'], queryFn: () => api.get<Wishlist[]>('/api/occasions/wishlists') });
}

export function useSaveWish() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (v: { id?: ID; input: WishlistItemInput | Partial<WishlistItemInput> }) =>
      v.id ? api.patch<WishlistItem>(`/api/occasions/wishlists/items/${enc(v.id)}`, v.input) : api.post<WishlistItem>('/api/occasions/wishlists/items', v.input),
    onSettled: done,
  });
}

export function useDeleteWish() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (id: ID) => api.delete(`/api/occasions/wishlists/items/${enc(id)}`), onSettled: done });
}

export function useClaimWish() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (v: { id: ID; input: WishlistClaimInput }) => api.post<GiftIdea>(`/api/occasions/wishlists/items/${enc(v.id)}/claim`, v.input),
    onSettled: done,
  });
}

export function useUnclaimWish() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (id: ID) => api.delete(`/api/occasions/wishlists/items/${enc(id)}/claim`), onSettled: done });
}

/* ──────────────────────────────── Date nights ──────────────────────────────── */

export function useDateIdeas(enabled = true) {
  return useQuery({ queryKey: ['occasions', 'date-ideas'], queryFn: () => api.get<DateIdea[]>('/api/occasions/date-ideas'), enabled });
}

export function useDateNights(memberIds: ID[], days: number) {
  return useQuery({
    // Free evenings depend on the calendar too, but this key must start with our own topic; the page refetches on focus.
    queryKey: ['occasions', 'date-nights', [...memberIds].sort().join(','), days],
    queryFn: () => api.get<DateNightPlan>(`/api/occasions/date-nights${qs({ memberIds: memberIds.join(','), days })}`),
    enabled: memberIds.length >= 2,
    refetchOnMount: 'always',
  });
}

export function useSaveDateIdea() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (v: { id?: ID; input: DateIdeaInput | Partial<DateIdeaInput> }) =>
      v.id ? api.patch<DateIdea>(`/api/occasions/date-ideas/${enc(v.id)}`, v.input) : api.post<DateIdea>('/api/occasions/date-ideas', v.input),
    onSettled: done,
  });
}

export function useDeleteDateIdea() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (id: ID) => api.delete(`/api/occasions/date-ideas/${enc(id)}`), onSettled: done });
}

export function useDateIdeaDone() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (v: { id: ID; date?: IsoDate }) => api.post<DateIdea>(`/api/occasions/date-ideas/${enc(v.id)}/done`, v.date ? { date: v.date } : {}),
    onSettled: done,
  });
}

/** Put a date idea on the family calendar (the server makes the entry, as you, and remembers it on the idea). */
export function useIdeaToCalendar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: ID; input: DateIdeaCalendarInput }) => api.post<DateIdea>(`/api/occasions/date-ideas/${enc(v.id)}/calendar`, v.input),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['occasions', 'date-ideas'] });
      void qc.invalidateQueries({ queryKey: ['events'] });
      void qc.invalidateQueries({ queryKey: ['agenda'] });
    },
  });
}

/** Take a date idea off the calendar again (its calendar entry goes too). */
export function useIdeaOffCalendar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: ID) => api.delete<DateIdea>(`/api/occasions/date-ideas/${enc(id)}/calendar`),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['occasions', 'date-ideas'] });
      void qc.invalidateQueries({ queryKey: ['events'] });
      void qc.invalidateQueries({ queryKey: ['agenda'] });
    },
  });
}

/** "Add to calendar" for things that are not one of your ideas (something on nearby, a plain "date night"): an ordinary event. */
export function useAddToCalendar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: EventInput) => api.post<CalendarEvent>('/api/events', input),
    // The calendar refreshes; the list of free evenings is left alone so the card can stay put and say "Added".
    // (It is fetched afresh the next time the page is opened.)
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['events'] });
      void qc.invalidateQueries({ queryKey: ['agenda'] });
    },
  });
}

/* ──────────────────────────────── Bucket list ──────────────────────────────── */

const BUCKET = ['occasions', 'bucket'] as const;

export function useBucket() {
  return useQuery({ queryKey: BUCKET, queryFn: () => api.get<BucketListItem[]>('/api/occasions/bucket') });
}

export function useSaveBucket() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (v: { id?: ID; input: BucketListInput | Partial<BucketListInput> }) =>
      v.id ? api.patch<BucketListItem>(`/api/occasions/bucket/${enc(v.id)}`, v.input) : api.post<BucketListItem>('/api/occasions/bucket', v.input),
    onSettled: done,
  });
}

export function useDeleteBucket() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (id: ID) => api.delete(`/api/occasions/bucket/${enc(id)}`), onSettled: done });
}

/** A heart, shown straight away and put back if the server says no. */
export function useVoteBucket(meId: ID | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: ID; on: boolean }) => api.post<BucketListItem>(`/api/occasions/bucket/${enc(v.id)}/vote`, { on: v.on }),
    onMutate: async ({ id, on }) => {
      await qc.cancelQueries({ queryKey: BUCKET });
      const previous = qc.getQueryData<BucketListItem[]>(BUCKET);
      qc.setQueryData<BucketListItem[]>(BUCKET, (old) =>
        old?.map((b) => (b.id === id ? { ...b, votedByMe: on, votes: on ? [...b.votes.filter((v) => v !== meId), ...(meId ? [meId] : [])] : b.votes.filter((v) => v !== meId) } : b)),
      );
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) qc.setQueryData(BUCKET, ctx.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: BUCKET }),
  });
}

export function useBucketDone() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: (v: { id: ID; done: boolean; date?: IsoDate; notes?: string }) =>
      v.done ? api.post<BucketListItem>(`/api/occasions/bucket/${enc(v.id)}/done`, { date: v.date, notes: v.notes }) : api.delete<BucketListItem>(`/api/occasions/bucket/${enc(v.id)}/done`),
    onSettled: done,
  });
}
