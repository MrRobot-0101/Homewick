import { useEffect, useRef } from 'react';

/** Browsers keep a unique key per history entry, so "back" finds the same one the list was left from. */
const entryKey = () => `homewick-discover-scroll:${(window.history.state as { key?: string } | null)?.key ?? 'first'}`;

/** Remember where the list is scrolled to. Call just before leaving for Details. */
export function rememberScroll(): void {
  try {
    sessionStorage.setItem(entryKey(), String(Math.round(window.scrollY)));
  } catch {
    /* private mode or full: losing the place is fine */
  }
}

/**
 * Put the list back where it was when someone returns to it (Back from Details). `ready` turns true once the cards
 * are on screen, so the page is tall enough to scroll to. A fresh visit has nothing stored and starts at the top.
 */
export function useKeepScroll(ready: boolean): void {
  const done = useRef<string | null>(null);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      clearTimeout(t);
      t = setTimeout(rememberScroll, 120);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      clearTimeout(t);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);
  useEffect(() => {
    const key = entryKey();
    if (!ready || done.current === key) return;
    done.current = key;
    let y = 0;
    try {
      y = Number(sessionStorage.getItem(key)) || 0;
    } catch {
      y = 0;
    }
    if (y > 0) requestAnimationFrame(() => window.scrollTo({ top: y }));
  }, [ready]);
}
