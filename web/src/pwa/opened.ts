/**
 * The notification the app was opened from, if any. Set when a tapped notification brings the app forward (the worker's
 * message) or opens a new window (the id in the address, taken out again here). The bar in features/notifications reads it.
 */
import { useSyncExternalStore } from 'react';
import { isNoticeId, takeNotificationParam } from './notices';

export interface OpenedNotification {
  id: string;
  /** Changes on every tap, so tapping the same notification twice shows its bar again. */
  nonce: number;
}

let current: OpenedNotification | null = null;
let counter = 0;
const listeners = new Set<() => void>();

export function setOpenedNotification(id: string | null | undefined): void {
  const next = isNoticeId(id) ? { id, nonce: ++counter } : null;
  if (!next && !current) return;
  current = next;
  for (const l of listeners) l();
}
export const clearOpenedNotification = (): void => setOpenedNotification(null);

export function useOpenedNotification(): OpenedNotification | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => null,
  );
}

let taken = false;
/** Once, before the app first draws: read `?notification=` and take it out of the address (without adding a history entry). */
export function takeLandingNotification(): void {
  if (taken || typeof window === 'undefined') return;
  taken = true;
  const { id, search } = takeNotificationParam(window.location.search);
  if (search === window.location.search) return;
  window.history.replaceState(window.history.state, '', window.location.pathname + search + window.location.hash);
  setOpenedNotification(id);
}
