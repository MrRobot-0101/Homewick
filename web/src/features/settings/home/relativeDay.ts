import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { IsoDate } from '@homewick/shared';

/** "today", "tomorrow", "in 5 days", "in 3 weeks", "yesterday", "4 days ago". */
export function relativeDay(iso: IsoDate, today: IsoDate = format(new Date(), 'yyyy-MM-dd')): string {
  const diff = differenceInCalendarDays(parseISO(iso), parseISO(today));
  if (Number.isNaN(diff)) return '';
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff === -1) return 'yesterday';
  const n = Math.abs(diff);
  // Exact days until a whole number of weeks fits ("in 19 days", "in 3 weeks"), so two dates never share a label.
  const amount = n < 14 ? `${n} days` : n % 7 === 0 && n < 70 ? `${n / 7} weeks` : n < 32 ? `${n} days` : n < 70 ? `about ${Math.round(n / 7)} weeks` : `${Math.round(n / 30.4)} months`;
  return diff > 0 ? `in ${amount}` : `${amount} ago`;
}
