import { addDays } from 'date-fns';
import type { EventOccurrence, ID } from '@homewick/shared';
import { isoDate, occursOn } from './time';

/** "in 25 min", "in 1 hour", "in 1 hr 30 min": how long until something starts. */
export function untilText(minutes: number): string {
  if (minutes <= 1) return 'in 1 min';
  if (minutes < 60) return `in ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (m === 0) return h === 1 ? 'in 1 hour' : `in ${h} hours`;
  return `in ${h} hr ${m} min`;
}

const isMine = (ev: EventOccurrence, meId: ID | undefined) => ev.memberIds.length === 0 || (meId !== undefined && ev.memberIds.includes(meId));

export interface NextUp {
  /** The next timed event that has not started yet (null when only all-day things are on): later today, or (once today's are done) the first one tomorrow. */
  event: EventOccurrence | null;
  /** Today's day, or tomorrow's when today has no timed event left. This is the day the calendar should open on. */
  day: string;
  /** "in 1 hour" for something today, "Tomorrow" for something tomorrow. */
  when: string;
  tomorrow: boolean;
  /** Today's all-day things (not birthdays: the greeting already says those), shown apart from the appointment. */
  allDay: EventOccurrence[];
}

/**
 * What the top of Today says is coming next, for this person (their events and the household's shared ones).
 * Nothing coming up today or tomorrow gives null, so the space is left free.
 */
export function nextUp(events: EventOccurrence[], now: Date, meId: ID | undefined): NextUp | null {
  const today = isoDate(now);
  const tomorrow = isoDate(addDays(now, 1));
  const mine = events.filter((e) => isMine(e, meId));
  const byStart = (a: EventOccurrence, b: EventOccurrence) => a.occurrenceStart.localeCompare(b.occurrenceStart);
  const allDay = mine.filter((e) => e.allDay && e.source !== 'birthday' && occursOn(e, today));
  const later = mine.filter((e) => !e.allDay && occursOn(e, today) && new Date(e.occurrenceStart).getTime() > now.getTime()).sort(byStart)[0];
  if (later) {
    const minutes = Math.max(1, Math.ceil((new Date(later.occurrenceStart).getTime() - now.getTime()) / 60_000));
    return { event: later, day: today, when: untilText(minutes), tomorrow: false, allDay };
  }
  // Only events that begin tomorrow: something carrying on past midnight is not "next".
  const first = mine.filter((e) => !e.allDay && isoDate(new Date(e.occurrenceStart)) === tomorrow).sort(byStart)[0];
  if (first) return { event: first, day: tomorrow, when: 'Tomorrow', tomorrow: true, allDay };
  return allDay.length > 0 ? { event: null, day: today, when: '', tomorrow: false, allDay } : null;
}

/** "Defrost chicken breasts": an item name in the middle of a sentence starts in lower case. */
export const lowerFirst = (name: string): string => name.replace(/^(\p{Lu})(?!\p{Lu})/u, (c) => c.toLowerCase());
