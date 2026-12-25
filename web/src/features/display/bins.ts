/** Which bin collection to show, and whether someone needs to do something about it. */
import { differenceInCalendarDays, parseISO } from 'date-fns';
import type { BinCollection, IsoDate } from '@homewick/shared';

/** Lorries have usually been by lunchtime; after that, look ahead to the next collection. */
export const COLLECTED_BY_HOUR = 12;
/** From mid-afternoon the day before, "tomorrow" becomes "put them out tonight". */
const PUT_OUT_FROM_HOUR = 16;

export interface NextBins {
  next: BinCollection;
  after: BinCollection | undefined;
  inDays: number;
  /** Collected tomorrow, and still to be put out this evening. */
  tonight: boolean;
  /** They need putting out now. Never once someone has said they are out. */
  urgent: boolean;
}

export function nextBins(collections: BinCollection[], day: IsoDate, hour: number): NextBins | null {
  const upcoming = collections.filter((c) => c.date >= day && c.bins?.length).sort((a, b) => a.date.localeCompare(b.date));
  let index = 0;
  if (upcoming[0]?.date === day && hour >= COLLECTED_BY_HOUR && upcoming.length > 1) index = 1;
  const next = upcoming[index];
  if (!next) return null;
  const inDays = differenceInCalendarDays(parseISO(next.date), parseISO(day));
  const toDo = !next.putOut;
  const tonight = toDo && inDays === 1 && hour >= PUT_OUT_FROM_HOUR;
  return { next, after: upcoming[index + 1], inDays, tonight, urgent: tonight || (toDo && inDays === 0 && hour < COLLECTED_BY_HOUR) };
}
