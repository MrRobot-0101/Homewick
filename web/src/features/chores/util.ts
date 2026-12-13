import { useEffect, useState } from 'react';
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { IsoDate } from '@homewick/shared';

export const iso = (d: Date): IsoDate => format(d, 'yyyy-MM-dd');

/** Today's date, kept fresh across midnight and when the app comes back to the foreground. */
export function useToday(): IsoDate {
  const [today, setToday] = useState(() => iso(new Date()));
  useEffect(() => {
    const check = () => setToday(iso(new Date()));
    const timer = window.setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return today;
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}

export const points = (n: number): string => (n === 1 ? '1 point' : `${n} points`);

/** "Yesterday", or the weekday name for anything further back. */
export function pastDayLabel(date: IsoDate, today: IsoDate): string {
  const diff = differenceInCalendarDays(parseISO(today), parseISO(date));
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return format(parseISO(date), 'EEEE');
}

export { lostRace } from './race';
