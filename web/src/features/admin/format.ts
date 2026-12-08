import { differenceInCalendarDays, format, formatDistanceToNowStrict } from 'date-fns';

/** "09:12" */
export const clock = (iso: string): string => format(new Date(iso), 'HH:mm');

/** "09:12", "yesterday at 09:12", "Mon 7 Dec at 09:12" — for "since …" and "last worked …". */
export function whenText(iso: string): string {
  const d = new Date(iso);
  const days = differenceInCalendarDays(new Date(), d);
  if (days === 0) return `${format(d, 'HH:mm')} today`;
  if (days === 1) return `yesterday at ${format(d, 'HH:mm')}`;
  return `${format(d, 'EEE d MMM')} at ${format(d, 'HH:mm')}`;
}

/** "3 hours ago" */
export const ago = (iso: string): string => `${formatDistanceToNowStrict(new Date(iso))} ago`;

export function bytes(n: number): string {
  if (n < 1024) return `${n} bytes`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString('en-GB', { maximumFractionDigits: v >= 100 ? 0 : 1 })} ${units[i]}`;
}
