/**
 * Who is using this browser now, for the things that live outside React and so outlast a sign-out: upload queues,
 * list changes waiting their turn, an open confirm dialog, remembered form choices. lib/auth.tsx keeps it up to date.
 *
 * The owner is a member's id, `display:<id>` for a wall display, or null when nobody is signed in.
 */

/** localStorage keys for what a form remembers from last time. They go when the session ends. */
export const LAST_ACCOUNT_KEY = 'homewick-money-last-account';
export const LAST_CATEGORY_KEY = 'homewick-money-last-category';

let current: string | null = null;
const listeners = new Set<(next: string | null, previous: string | null) => void>();
const droppers = new Set<(who: string | null) => void>();
const drops = new Map<string | null, number>();

export const sessionOwner = (): string | null => current;

export function setSessionOwner(next: string | null): void {
  if (next === current) return;
  const previous = current;
  current = next;
  for (const fn of listeners) fn(next, previous);
}

export function onSessionOwner(fn: (next: string | null, previous: string | null) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** `who` signed out on purpose, so their unsent work goes. Null: this browser is no longer trusted, so everyone's does. */
export function dropUnsent(who: string | null): void {
  drops.set(who, (drops.get(who) ?? 0) + 1);
  for (const fn of droppers) fn(who);
}

export function onDropUnsent(fn: (who: string | null) => void): () => void {
  droppers.add(fn);
  return () => void droppers.delete(fn);
}

/** Note this when work is queued for `who`: if it reads differently later, the work has been dropped since. */
export const unsentMark = (who: string | null): string => `${drops.get(null) ?? 0}:${who === null ? 0 : (drops.get(who) ?? 0)}`;

/** Taken when a request starts: reads true while the same session is still in this browser, so a late answer is not acted on for whoever comes next. */
export function sameSession(): () => boolean {
  const who = current;
  const mark = unsentMark(who);
  return () => current === who && unsentMark(who) === mark;
}

export function forgetRememberedChoices(): void {
  try {
    localStorage.removeItem(LAST_ACCOUNT_KEY);
    localStorage.removeItem(LAST_CATEGORY_KEY);
  } catch {
    /* storage unavailable: nothing was remembered */
  }
}
