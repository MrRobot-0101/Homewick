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

/** When a saved copy was saved (epoch ms; 0 when not known), or null when the answer came from the server. */
export function savedAtOf(headers: { get(name: string): string | null }): number | null {
  const value = headers.get(SAVED_AT_HEADER);
  if (value === null) return null;
  const at = Number(value);
  return Number.isFinite(at) && at > 0 ? at : 0;
}

/** A read was answered: by the server (`savedAt` null) or from a copy saved at `savedAt`. */
export function noteAnswer(path: string, savedAt: number | null): void {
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
