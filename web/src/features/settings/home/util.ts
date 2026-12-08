import { addDays, differenceInCalendarDays, format, formatDistanceToNowStrict, isValid, parseISO } from 'date-fns';
import type { IsoDate } from '@hearth/shared';

/** Local calendar day → "2026-12-06". */
export const toIso = (d: Date): IsoDate => format(d, 'yyyy-MM-dd');
export const todayIso = (): IsoDate => toIso(new Date());
export const addDaysIso = (iso: IsoDate, days: number): IsoDate => toIso(addDays(parseISO(iso), days));

export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && isValid(parseISO(value));
}

/** "Thu 10 Dec" — the year is added only when it is not the current one. */
export function fmtDay(iso: IsoDate): string {
  const d = parseISO(iso);
  if (!isValid(d)) return iso;
  return format(d, d.getFullYear() === new Date().getFullYear() ? 'EEE d MMM' : 'EEE d MMM yyyy');
}

/** "Thursday 10 December" (with the year when it is not the current one). */
export function fmtLongDay(iso: IsoDate): string {
  const d = parseISO(iso);
  if (!isValid(d)) return iso;
  return format(d, d.getFullYear() === new Date().getFullYear() ? 'EEEE d MMMM' : 'EEEE d MMMM yyyy');
}

/** "19 Dec – 4 Jan 2027", "15 – 19 Feb 2027", "Fri 2 Apr 2027" for a single day. */
export function fmtRange(start: IsoDate, end: IsoDate): string {
  const a = parseISO(start);
  const b = parseISO(end);
  if (!isValid(a) || !isValid(b)) return `${start} – ${end}`;
  if (start === end) return format(a, 'EEE d MMM yyyy');
  if (a.getFullYear() !== b.getFullYear()) return `${format(a, 'd MMM yyyy')} – ${format(b, 'd MMM yyyy')}`;
  if (a.getMonth() !== b.getMonth()) return `${format(a, 'd MMM')} – ${format(b, 'd MMM yyyy')}`;
  return `${format(a, 'd')} – ${format(b, 'd MMM yyyy')}`;
}

/** Inclusive day count of a date range. */
export const daysInRange = (start: IsoDate, end: IsoDate): number => differenceInCalendarDays(parseISO(end), parseISO(start)) + 1;

/** "today", "tomorrow", "in 5 days", "in 3 weeks", "yesterday", "4 days ago". */
export function relativeDay(iso: IsoDate, today: IsoDate = todayIso()): string {
  const diff = differenceInCalendarDays(parseISO(iso), parseISO(today));
  if (Number.isNaN(diff)) return '';
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff === -1) return 'yesterday';
  const n = Math.abs(diff);
  const amount = n < 14 ? `${n} days` : n < 70 ? `${Math.round(n / 7)} weeks` : `${Math.round(n / 30.4)} months`;
  return diff > 0 ? `in ${amount}` : `${amount} ago`;
}

/** "5 minutes ago" for an instant; null → fallback. */
export function relativeTime(iso: string | null, fallback = 'never'): string {
  if (!iso) return fallback;
  const d = new Date(iso);
  if (!isValid(d)) return fallback;
  if (Math.abs(Date.now() - d.getTime()) < 45_000) return 'just now';
  return formatDistanceToNowStrict(d, { addSuffix: true });
}

export const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Copies text, falling back to a hidden textarea on plain-http home networks where the Clipboard API is unavailable. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** True when a URL points at a home-network-only address that outside services (Google) cannot reach. */
export function isPrivateUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url.replace(/^webcal:/i, 'http:')).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === 'localhost' || host === '[::1]' || host.startsWith('[fe80:') || host.startsWith('[fd') || host.startsWith('[fc')) return true;
  if (/\.(local|lan|home|internal|localdomain)$/.test(host) || host.endsWith('.home.arpa')) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split('.').map(Number);
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return !host.includes('.');
}
