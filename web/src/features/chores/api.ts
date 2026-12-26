import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Chore, ChoreInput, ChoreOccurrence, ID, IsoDate, LeaderboardEntry } from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { isHeld, outbox, type Change } from '../../lib/outbox';
import { useMemberMap } from '../../lib/hooks';
import { toast, toastError } from '../../ui';
import { lostRace } from './util';
import { pathId } from '../../lib/apiPath';

export { lostRace };

/* Every key starts with the 'chores' topic so realtime invalidation reaches it. */
const SCHEDULE = ['chores', 'schedule'] as const;
const LIST = ['chores', 'list'] as const;

export function useSchedule(from: IsoDate, to: IsoDate) {
  return useQuery({
    queryKey: [...SCHEDULE, from, to],
    queryFn: () => api.get<ChoreOccurrence[]>(`/api/chores/schedule${qs({ from, to })}`),
  });
}

export function useChoreList() {
  return useQuery({ queryKey: LIST, queryFn: () => api.get<Chore[]>('/api/chores') });
}

/** Points per member for chores due in [from, to]. Leave both out for all time. */
export function useLeaderboard(from?: IsoDate, to?: IsoDate) {
  return useQuery({
    queryKey: ['chores', 'leaderboard', from ?? null, to ?? null],
    queryFn: () => api.get<LeaderboardEntry[]>(`/api/chores/leaderboard${qs({ from, to })}`),
  });
}

export interface ToggleVars {
  occ: ChoreOccurrence;
  done: boolean;
  /** Who did it, when ticking on someone else's behalf. Omitted = the signed-in member. */
  memberId?: ID;
  /** The signed-in member, used for the optimistic `doneBy`. */
  actorId: ID | null;
}

/**
 * Ticking an occurrence off (or taking the tick back) as an outbox change: with no signal it is kept on the
 * device and sent later. The assignee says which person's turn this is (a fixed chore shared by several people
 * has one tick each); `memberId` is who did it, when ticking on someone else's behalf.
 */
export function choreTickChange(occ: ChoreOccurrence, done: boolean, opts: { memberId?: ID | null; doneBy: ID | null }): Change {
  const base = `/api/chores/${pathId(occ.choreId)}/complete`;
  const assigneeId = occ.assigneeId ?? undefined;
  return {
    method: done ? 'POST' : 'DELETE',
    path: done ? base : `${base}${qs({ date: occ.date, assigneeId })}`,
    body: done ? { date: occ.date, ...(assigneeId ? { assigneeId } : {}), ...(opts.memberId ? { memberId: opts.memberId } : {}) } : undefined,
    label: `${done ? 'Tick off' : 'Untick'} “${occ.title}”`,
    topic: 'chores',
    effect: { type: 'chore.tick', choreId: occ.choreId, title: occ.title, date: occ.date, assigneeId: occ.assigneeId, done, doneBy: done ? opts.doneBy : null },
    mergeKey: `chore:${occ.choreId}:${occ.date}:${occ.assigneeId ?? ''}`,
  };
}

/** Tick or un-tick one occurrence. Optimistic across every cached schedule range; rolls back on failure; kept for later when offline. */
export function useToggleComplete() {
  const qc = useQueryClient();
  const members = useMemberMap();
  return useMutation({
    mutationFn: ({ occ, done, memberId, actorId }: ToggleVars) =>
      outbox.send<ChoreOccurrence>(choreTickChange(occ, done, { memberId, doneBy: memberId ?? actorId })),
    onMutate: async ({ occ, done, memberId, actorId }) => {
      await qc.cancelQueries({ queryKey: SCHEDULE });
      const snapshot = qc.getQueriesData<ChoreOccurrence[]>({ queryKey: SCHEDULE });
      const doneAt = done ? new Date().toISOString() : null;
      qc.setQueriesData<ChoreOccurrence[]>({ queryKey: SCHEDULE }, (old) =>
        old?.map((o) => (o.id === occ.id ? { ...o, done, doneBy: done ? (memberId ?? actorId) : null, doneAt } : o)),
      );
      return { snapshot };
    },
    onSuccess: (result, { done, memberId, actorId }) => {
      const lost = lostRace(result, done, memberId ?? actorId ?? null, members);
      if (lost) toast(lost);
    },
    onError: (err, _vars, ctx) => {
      ctx?.snapshot.forEach(([key, data]) => qc.setQueryData(key, data));
      if (!isHeld(err)) toastError(err);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['chores'] }),
  });
}

export function useCreateChore() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ChoreInput) => api.post<Chore>('/api/chores', input),
    onSuccess: (chore) => {
      qc.setQueryData<Chore[]>(LIST, (old) => (old && !old.some((c) => c.id === chore.id) ? [...old, chore] : old));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['chores'] }),
  });
}

/** Patch a chore. Optimistic (used for the instant active toggle as well as the editor); rolls back on failure. */
export function useUpdateChore() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: ID; patch: Partial<ChoreInput> }) => api.patch<Chore>(`/api/chores/${pathId(id)}`, patch),
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: LIST });
      const previous = qc.getQueryData<Chore[]>(LIST);
      qc.setQueryData<Chore[]>(LIST, (old) => old?.map((c) => (c.id === id ? { ...c, ...patch } : c)));
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) qc.setQueryData(LIST, ctx.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['chores'] }),
  });
}

export function useDeleteChore() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: ID) => api.delete(`/api/chores/${pathId(id)}`),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: LIST });
      const previous = qc.getQueryData<Chore[]>(LIST);
      qc.setQueryData<Chore[]>(LIST, (old) => old?.filter((c) => c.id !== id));
      return { previous };
    },
    onError: (err, _id, ctx) => {
      if (ctx?.previous) qc.setQueryData(LIST, ctx.previous);
      toastError(err);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['chores'] }),
  });
}
