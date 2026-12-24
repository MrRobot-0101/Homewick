import { useMutation, useQueryClient } from '@tanstack/react-query';
import { differenceInCalendarDays, parseISO } from 'date-fns';
import type { BinCollection, ID, IsoDate } from '@homewick/shared';
import { api, qs } from '../../lib/api';

/** Who put the bins out, and when. `by` is null when it was done from the wall display, which has no signed-in person. */
export interface PutOut {
  by: ID | null;
  at: string;
}

/** A collection as the server sends it, with the optional "put out" mark. */
export type Collection = BinCollection & { putOut?: PutOut | null };

/** Only a collection that is today or tomorrow has bins that can be put out: further ahead there is nothing to tick yet. */
export function canPutOut(date: IsoDate, now: Date): boolean {
  const days = differenceInCalendarDays(parseISO(date), now);
  return days === 0 || days === 1;
}

/** "Put out by Sam", or just "Put out" when nobody is known (the wall display, or a person who has since left). */
export function putOutText(putOut: PutOut, nameOf: (id: ID) => string | undefined): string {
  const name = putOut.by ? nameOf(putOut.by) : undefined;
  return name ? `Put out by ${name}` : 'Put out';
}

/** The same list with one date marked (or unmarked), for the optimistic update. Anything that is not a collection list is left alone. */
export function markPutOut<T>(list: T, date: IsoDate, putOut: PutOut | null): T {
  if (!Array.isArray(list)) return list;
  return list.map((c) => (c && typeof c === 'object' && (c as Collection).date === date && Array.isArray((c as Collection).bins) ? { ...c, putOut } : c)) as T;
}

export interface PutOutVars {
  date: IsoDate;
  /** true: mark it put out; false: take the mark back. */
  out: boolean;
}

/**
 * Mark a collection's bins as put out (or take that back), at once on screen, undone if the server says no.
 * `by` is the signed-in person, or null on the wall display. Every cached bins list is updated, since the Today card,
 * the glance row, the calendar and the wall each keep their own.
 */
export function useBinPutOut(by: ID | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ date, out }: PutOutVars) => (out ? api.post('/api/bins/out', { date }) : api.delete(`/api/bins/out${qs({ date })}`)),
    onMutate: async ({ date, out }) => {
      await qc.cancelQueries({ queryKey: ['bins'] });
      const previous = qc.getQueriesData({ queryKey: ['bins'] });
      const mark: PutOut | null = out ? { by, at: new Date().toISOString() } : null;
      qc.setQueriesData({ queryKey: ['bins'] }, (old: unknown) => markPutOut(old, date, mark));
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      for (const [key, data] of ctx?.previous ?? []) qc.setQueryData(key, data);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['bins'] }),
  });
}
