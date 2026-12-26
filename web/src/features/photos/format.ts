/** Small formatting helpers shared by the photos screens. */
import { differenceInCalendarYears, format, isValid, parseISO } from 'date-fns';
import type { Album, Photo } from '@homewick/shared';

function parse(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = parseISO(value);
  return isValid(d) ? d : null;
}

/** The year an album is filed under: its own date, else when it was made. */
export function albumYear(album: Pick<Album, 'date' | 'createdAt'>): number {
  return (parse(album.date) ?? parse(album.createdAt) ?? new Date()).getFullYear();
}

/** "14 Aug" for cards that already sit under a year heading. */
export function albumDateShort(album: Pick<Album, 'date'>): string | null {
  const d = parse(album.date);
  return d ? format(d, 'd MMM') : null;
}

/** "Saturday 14 August 2026" for the album page. */
export function albumDateLong(album: Pick<Album, 'date'>): string | null {
  const d = parse(album.date);
  return d ? format(d, 'EEEE d MMMM yyyy') : null;
}

export function photoCountLabel(n: number): string {
  if (n <= 0) return 'No photos yet';
  return n === 1 ? '1 photo' : `${n} photos`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "14 Aug 2026" from a photo's taken (or upload) time. */
export function photoDay(iso: string | null): string | null {
  const d = parse(iso);
  return d ? format(d, 'd MMM yyyy') : null;
}

/** "3 years ago" for the memories strip. */
export function yearsAgoLabel(photo: Pick<Photo, 'takenAt' | 'createdAt' | 'memoryDate' | 'memoryYear'>, now = new Date()): string {
  const d = parse(photo.memoryDate ?? null) ?? parse(photo.takenAt) ?? parse(photo.createdAt);
  if (!d) return 'A while ago';
  const years = photo.memoryYear === undefined ? differenceInCalendarYears(now, d) : now.getFullYear() - photo.memoryYear;
  if (years <= 0) return format(d, 'd MMMM');
  return years === 1 ? 'A year ago' : `${years} years ago`;
}

/** Width ÷ height, guarded against missing dimensions. */
export function aspectOf(photo: Pick<Photo, 'width' | 'height'>): number {
  return photo.width > 0 && photo.height > 0 ? photo.width / photo.height : 1;
}
