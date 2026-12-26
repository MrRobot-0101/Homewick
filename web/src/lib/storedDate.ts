import { format, isValid, parseISO } from 'date-fns';

/**
 * A stored date in words. One that is not a real day is shown as it was stored, and the page still draws.
 */
export function formatStored(date: string, pattern: string): string {
  const day = parseISO(date);
  return isValid(day) ? format(day, pattern) : date;
}
