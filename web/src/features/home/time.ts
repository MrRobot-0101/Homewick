import { useEffect, useState } from 'react';
import { addDays, format, parseISO } from 'date-fns';
import type { EventOccurrence, IsoDate } from '@homewick/shared';

/** A calendar day as the contract's IsoDate ("2026-12-06"), in the browser's (= household) timezone. */
export const isoDate = (d: Date): IsoDate => format(d, 'yyyy-MM-dd');

/**
 * The current time, refreshed on the minute and whenever the tab becomes
 * visible again — so "Good morning", the "now" marker and today's date roll
 * over on their own when the app is left open.
 */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        setNow(new Date());
        schedule();
      }, 60_000 - (Date.now() % 60_000) + 25);
    };
    schedule();
    const onVisible = () => {
      if (document.visibilityState === 'visible') setNow(new Date());
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return now;
}

/** Does this occurrence touch the given local day? All-day ends are inclusive; timed ends are exclusive. */
export function occursOn(ev: EventOccurrence, day: IsoDate): boolean {
  if (ev.allDay) return ev.occurrenceStart.slice(0, 10) <= day && day <= ev.occurrenceEnd.slice(0, 10);
  const dayStart = parseISO(day).getTime();
  const dayEnd = addDays(parseISO(day), 1).getTime();
  const start = new Date(ev.occurrenceStart).getTime();
  const end = new Date(ev.occurrenceEnd).getTime();
  if (Number.isNaN(start)) return false;
  if (!(end > start)) return start >= dayStart && start < dayEnd;
  return start < dayEnd && end > dayStart;
}

/** "tomorrow", "on Thursday" (within a week) or "on Thursday 17 December". */
export function relativeDay(date: IsoDate, daysAway: number): string {
  if (daysAway <= 0) return 'today';
  if (daysAway === 1) return 'tomorrow';
  const d = parseISO(date);
  return daysAway < 7 ? `on ${format(d, 'EEEE')}` : `on ${format(d, 'EEEE d MMMM')}`;
}
