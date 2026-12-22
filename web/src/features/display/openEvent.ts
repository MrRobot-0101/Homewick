/**
 * Which event is opened up on the board. One at a time, across all panels: opening another closes the first. It closes
 * by itself a minute after the last touch or key press, so the next person to walk past finds the board as usual.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';

export const CLOSE_AFTER_MS = 60_000;

let current: string | null = null;
let timer: number | undefined;
const listeners = new Set<() => void>();

const restart = (): void => {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => setOpenEvent(null), CLOSE_AFTER_MS);
};

const onKey = (e: KeyboardEvent): void => {
  // Escape belongs to a dialog while one is up.
  if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) setOpenEvent(null);
  else restart();
};

export const openEvent = (): string | null => current;

export function setOpenEvent(key: string | null): void {
  window.clearTimeout(timer);
  window.removeEventListener('pointerdown', restart);
  window.removeEventListener('keydown', onKey);
  if (key !== null) {
    restart();
    window.addEventListener('pointerdown', restart, { passive: true });
    window.addEventListener('keydown', onKey);
  }
  if (key === current) return;
  current = key;
  listeners.forEach((l) => l());
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** What is open in this panel, if anything. It closes when the panel leaves the board (the night clock, another layout). */
export function useOpenEvent(panel: string): { open: string | null; toggle: (key: string) => void } {
  const prefix = `${panel}|`;
  const inPanel = useCallback(() => (current?.startsWith(prefix) ? current.slice(prefix.length) : null), [prefix]);
  const open = useSyncExternalStore(subscribe, inPanel);
  useEffect(
    () => () => {
      if (current?.startsWith(prefix)) setOpenEvent(null);
    },
    [prefix],
  );
  const toggle = useCallback((key: string) => setOpenEvent(current === prefix + key ? null : prefix + key), [prefix]);
  return { open, toggle };
}
