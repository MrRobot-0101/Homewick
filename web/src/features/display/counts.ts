/**
 * What the Today panel says about the day, as pure functions so the wording and the counting can be tested.
 *
 * The count is of the events this display is actually shown (the server already decides what a display may
 * see), split into timed and all-day, so the total beside "Today" always agrees with the list under it and
 * with the household briefing, which counts the same way (server/src/modules/assistant/briefing.ts).
 * Birthdays are left out of the count: the clock announces them and the briefing names them separately.
 */
import type { EventOccurrence, IsoDate, ListWithItems } from '@homewick/shared';
import { coversWholeDay, occStart, occursOn, sortForDay } from './time';

export interface DayCounts {
  /** Events with a start time that fall on the day (a multi-day event covering the whole day is all-day). */
  timed: number;
  /** All-day things, and events spanning the whole day. */
  allDay: number;
  /** Timed events that have not finished yet (now or still to come). */
  remaining: number;
}

/** Count what the display shows for `day` in the household's zone. `isDone` says whether a timed event has finished. */
export function countDay(events: EventOccurrence[], day: IsoDate, isDone: (ev: EventOccurrence) => boolean, timeZone?: string): DayCounts {
  let timed = 0;
  let allDay = 0;
  let remaining = 0;
  for (const ev of events) {
    if (ev.source === 'birthday' || !occursOn(ev, day, timeZone)) continue;
    if (coversWholeDay(ev, day, timeZone)) {
      allDay += 1;
      continue;
    }
    timed += 1;
    if (!isDone(ev)) remaining += 1;
  }
  return { timed, allDay, remaining };
}

/** "3 timed · 1 all day". Either part is left out when it is zero; empty when there is nothing. */
export function splitText(timed: number, allDay: number): string {
  const parts: string[] = [];
  if (timed > 0) parts.push(`${timed} timed`);
  if (allDay > 0) parts.push(`${allDay} all day`);
  return parts.join(' · ');
}

/**
 * The line beside the "Today" heading. `folded` is how many finished events the panel has tucked away to make room.
 * All-day reminders stay in the line once the timed events are over, and the evening never claims the day is done
 * while one is still showing.
 */
export function todayMeta({ timed, allDay, remaining }: DayCounts, folded: number): string {
  const parts: string[] = [];
  if (folded > 0) parts.push(`${folded} earlier`);
  if (timed > 0 && remaining === 0) {
    parts.push('No more timed events');
    if (allDay > 0) parts.push(`${allDay} all day`);
  } else if (remaining > 0 && (remaining < timed || folded > 0)) {
    parts.push(`${remaining} to come`);
    if (allDay > 0) parts.push(`${allDay} all day`);
  } else if (timed > 0 && allDay > 0) {
    parts.push(splitText(timed, allDay));
  } else if (timed > 1) {
    parts.push(`${timed} things on`);
  } else if (allDay > 0) {
    parts.push(`${allDay} all day`);
  }
  const text = parts.join(' · ');
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

/**
 * Tomorrow's events for the evening layout: the first appointment leads (ahead of all-day reminders), so a long
 * list never pushes it off the screen, then the all-day things, then the rest in time order.
 */
export function tomorrowOrder(events: EventOccurrence[], tomorrow: IsoDate, timeZone?: string): EventOccurrence[] {
  const sorted = events.filter((e) => occursOn(e, tomorrow, timeZone)).sort(sortForDay(tomorrow, timeZone));
  const timed = sorted.filter((e) => !coversWholeDay(e, tomorrow, timeZone)).sort((a, b) => occStart(a).getTime() - occStart(b).getTime());
  const whole = sorted.filter((e) => coversWholeDay(e, tomorrow, timeZone));
  const [first, ...rest] = timed;
  return first ? [first, ...whole, ...rest] : whole;
}

/**
 * Open items on the lists this display shows that are due tomorrow (school kit, a form to sign, something to
 * pack), by name. Only pinned lists are passed in, so nothing the display is not allowed to show gets in.
 */
export function dueTomorrow(lists: ListWithItems[], tomorrow: IsoDate, max = 4): string[] {
  const out: string[] = [];
  for (const list of lists) {
    if (list.archived) continue;
    for (const item of list.items ?? []) {
      if (!item.done && item.dueDate === tomorrow && item.text.trim()) out.push(item.text.trim());
    }
  }
  return out.slice(0, max);
}
