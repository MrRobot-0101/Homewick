/**
 * Where the answers on screen really came from. The service worker (src/sw.ts) answers a failed or very slow read
 * from the copy it saved earlier, and to the page that looks like any other success. It marks such an answer with
 * the time it was saved; lib/api reports every read here, so a screen that says when it last updated can tell the truth.
 */
import { SAVED_AT_HEADER } from '../pwa/shared';

/** Reads whose latest answer was a saved copy, and when that copy was saved (epoch ms; 0 when not known). */
const copies = new Map<string, number>();
let latest = 0;
const listeners = new Set<(savedAt: number | null) => void>();
/** Reads this page has had an answer to. */
const answered = new Set<string>();
/**
 * What a change in the everyday areas can alter, by the first part of the address after /api/: its own reads and the
 * ones that gather from it. A change anywhere else counts for every read.
 */
const REACHES: Record<string, readonly string[]> = {
  chores: ['chores', 'agenda', 'notifications'],
  lists: ['lists', 'agenda', 'notifications'],
  pets: ['pets', 'agenda', 'notifications', 'events', 'money', 'costs'],
};
const areaOf = (path: string): string => path.split('?')[0]!.split('/')[2] ?? '';

/** When the server last accepted a change from this page, for every read and by area (epoch ms, by this device's clock). */
let changedEverywhere = 0;
const changedIn = new Map<string, number>();

/** The server accepted a change sent to `path`; without one, it may show anywhere. */
export function noteChange(path?: string): void {
  const reach = path === undefined ? undefined : REACHES[areaOf(path)];
  const now = Date.now();
  if (!reach) changedEverywhere = now;
  else for (const area of reach) changedIn.set(area, now);
}

/**
 * Is this saved copy from before a change made here, for a read already answered once? Such a copy is out of date.
 * A read this page has not had yet takes the copy, so a weak signal does not hold up a new page.
 */
export const behindOwnChange = (path: string, savedAt: number | null): boolean => {
  if (savedAt === null || !answered.has(path)) return false;
  const changedAt = Math.max(changedEverywhere, changedIn.get(areaOf(path)) ?? 0);
  return changedAt > 0 && savedAt <= changedAt;
};

/** When a saved copy was saved (epoch ms; 0 when not known), or null when the answer came from the server. */
export function savedAtOf(headers: { get(name: string): string | null }): number | null {
  const value = headers.get(SAVED_AT_HEADER);
  if (value === null) return null;
  const at = Number(value);
  return Number.isFinite(at) && at > 0 ? at : 0;
}

/** A read was answered: by the server (`savedAt` null) or from a copy saved at `savedAt`. */
export function noteAnswer(path: string, savedAt: number | null): void {
  answered.add(path);
  if (savedAt === null) copies.delete(path);
  else copies.set(path, savedAt);
  latest = Math.max(latest, savedAt ?? Date.now());
  listeners.forEach((fn) => fn(savedAt));
}

/** When the copy last shown for this read was saved, or undefined when its latest answer came from the server. */
export const savedCopyTime = (path: string): number | undefined => copies.get(path);

/** When the server last answered a read, as far as this page knows (epoch ms; 0 for never). */
export const latestAnswer = (): number => latest;

/** Hear about every answered read; `savedAt` as for `noteAnswer`. */
export function onAnswer(fn: (savedAt: number | null) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
