/** When an event is, and how long until it starts, in plain words. Pure, so the wording can be tested. */
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { EventOccurrence, IsoDate } from '@homewick/shared';
import { dayAt, occDays, occEnd, occStart } from './time';

const HOUR = 3_600_000;
const longDay = (day: IsoDate): string => format(parseISO(day), 'EEE d MMMM');
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** "in 25 min", "in 1 hr 20 min", "in 5 hrs". */
export function untilText(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) return `in ${mins} min`;
  if (mins >= 240) return `in ${Math.round(mins / 60)} hrs`;
  // Between one and four hours, round to the nearest five minutes.
  const rounded = Math.round(mins / 5) * 5;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (m === 0) return `in ${h} ${h === 1 ? 'hr' : 'hrs'}`;
  return `in ${h} hr ${m} min`;
}

/** "Today", "Tomorrow", "In 3 days". */
export function daysUntilText(day: IsoDate, today: IsoDate): string {
  const days = differenceInCalendarDays(parseISO(day), parseISO(today));
  return days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`;
}

/** "09:00 – 10:30", "All day", or with the days when it runs over more than one. */
export function whenText(ev: EventOccurrence, fmt: (d: Date) => string, timeZone?: string): string {
  const { first, last } = occDays(ev, timeZone);
  if (ev.allDay) return first === last ? 'All day' : `${longDay(first)} – ${longDay(last)}`;
  const start = occStart(ev);
  const end = occEnd(ev);
  if (end.getTime() <= start.getTime()) return fmt(start);
  return first === last ? `${fmt(start)} – ${fmt(end)}` : `${longDay(first)}, ${fmt(start)} – ${longDay(dayAt(end.getTime(), timeZone))}, ${fmt(end)}`;
}

/** "In 25 min", "Tomorrow", "In 3 days", "On now, ends in 40 min", "Finished". */
export function countdownText(ev: EventOccurrence, now: number, timeZone?: string): string {
  const today = dayAt(now, timeZone);
  const { first, last } = occDays(ev, timeZone);
  if (ev.allDay) {
    if (last < today) return 'Finished';
    if (first > today || first === last) return daysUntilText(first, today);
    return last === today ? 'On now, last day' : `On now, until ${longDay(last)}`;
  }
  const start = occStart(ev).getTime();
  // An event with no length counts as a minute long, as in the Today panel.
  const end = Math.max(occEnd(ev).getTime(), start + 60_000);
  if (end <= now) return 'Finished';
  if (start <= now) return end - now < 24 * HOUR ? `On now, ends ${untilText(end - now)}` : `On now, until ${longDay(last)}`;
  // Something early tomorrow is better counted in hours late in the evening.
  return first === today || start - now < 12 * HOUR ? capital(untilText(start - now)) : daysUntilText(first, today);
}
