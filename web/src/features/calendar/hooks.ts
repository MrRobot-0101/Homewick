/** Small local hooks for the calendar feature. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject, type TouchEvent } from 'react';
import type { EventOccurrence, ID } from '@homewick/shared';
import { isView, type CalView } from './dates';

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}

/** The current time, refreshed on an interval (and when the tab becomes visible again). */
export function useNow(intervalMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const id = window.setInterval(tick, intervalMs);
    const onVisible = () => document.visibilityState === 'visible' && tick();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [intervalMs]);
  return now;
}

/* ───────── Remembered view ───────── */

const VIEW_KEY = 'homewick-calendar-view';

export function useStoredView(): [CalView, (v: CalView) => void] {
  const [view, setView] = useState<CalView>(() => {
    try {
      const v = localStorage.getItem(VIEW_KEY);
      return isView(v) ? v : 'month';
    } catch {
      return 'month';
    }
  });
  const store = useCallback((v: CalView) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private mode: not remembered, no harm */
    }
  }, []);
  return [view, store];
}

/* ───────── Filters (remembered per device) ───────── */

const FILTER_KEY = 'homewick-calendar-filters';

interface StoredFilters {
  members: ID[];
  categories: ID[];
}

export interface CalendarFilters extends StoredFilters {
  active: boolean;
  toggleMember(id: ID): void;
  toggleCategory(id: ID): void;
  clear(): void;
  /** Whole-family events (no members) always pass the member filter. */
  matches(ev: Pick<EventOccurrence, 'memberIds' | 'categoryId'>): boolean;
}

function readFilters(): StoredFilters {
  try {
    const raw = JSON.parse(localStorage.getItem(FILTER_KEY) ?? 'null') as Partial<StoredFilters> | null;
    const ids = (v: unknown): ID[] => (Array.isArray(v) ? v.filter((x): x is ID => typeof x === 'string') : []);
    return { members: ids(raw?.members), categories: ids(raw?.categories) };
  } catch {
    return { members: [], categories: [] };
  }
}

/**
 * Member + category filters. `knownMembers`/`knownCategories` (once loaded) are used to ignore
 * remembered ids that no longer exist, so a deleted category can never hide the whole calendar.
 */
export function useFilters(knownMembers: ID[] | null, knownCategories: ID[] | null): CalendarFilters {
  const [stored, setStored] = useState<StoredFilters>(readFilters);

  const update = useCallback((fn: (f: StoredFilters) => StoredFilters) => {
    setStored((prev) => {
      const next = fn(prev);
      try {
        localStorage.setItem(FILTER_KEY, JSON.stringify(next));
      } catch {
        /* not remembered */
      }
      return next;
    });
  }, []);

  const members = useMemo(() => (knownMembers ? stored.members.filter((id) => knownMembers.includes(id)) : stored.members), [stored.members, knownMembers]);
  const categories = useMemo(() => (knownCategories ? stored.categories.filter((id) => knownCategories.includes(id)) : stored.categories), [stored.categories, knownCategories]);

  return useMemo(() => {
    const toggle = (list: ID[], id: ID) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
    return {
      members,
      categories,
      active: members.length > 0 || categories.length > 0,
      toggleMember: (id) => update((f) => ({ ...f, members: toggle(f.members, id) })),
      toggleCategory: (id) => update((f) => ({ ...f, categories: toggle(f.categories, id) })),
      clear: () => update(() => ({ members: [], categories: [] })),
      matches: (ev) => {
        if (members.length && ev.memberIds.length && !ev.memberIds.some((id) => members.includes(id))) return false;
        if (categories.length && !(ev.categoryId && categories.includes(ev.categoryId))) return false;
        return true;
      },
    };
  }, [members, categories, update]);
}

/* ───────── Touch: swipe between periods ───────── */

export function useSwipe(onSwipe: (dir: 1 | -1) => void) {
  const start = useRef<{ x: number; y: number; t: number } | null>(null);
  const onTouchStart = useCallback((e: TouchEvent) => {
    if (e.touches.length !== 1) {
      start.current = null;
      return;
    }
    const t = e.touches[0];
    start.current = { x: t.clientX, y: t.clientY, t: Date.now() };
  }, []);
  const onTouchEnd = useCallback(
    (e: TouchEvent) => {
      const from = start.current;
      start.current = null;
      if (!from || e.changedTouches.length !== 1) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - from.x;
      const dy = t.clientY - from.y;
      if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.8 || Date.now() - from.t > 800) return;
      onSwipe(dx < 0 ? 1 : -1);
    },
    [onSwipe],
  );
  const onTouchCancel = useCallback(() => {
    start.current = null;
  }, []);
  return { onTouchStart, onTouchEnd, onTouchCancel };
}

/* ───────── Layout: fill the rest of the viewport ───────── */

/**
 * Sizes `ref` to reach the bottom of the viewport (above the phone tab bar), so grids scroll
 * inside themselves instead of scrolling the page. Re-measures when the window or anything
 * above the element changes size.
 */
export function useFillHeight(ref: RefObject<HTMLElement>, enabled: boolean, minHeight: number): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!enabled) {
      el.style.height = '';
      return;
    }
    const update = () => {
      const top = el.getBoundingClientRect().top + window.scrollY;
      const nav = document.querySelector<HTMLElement>('.shell__bottomnav');
      const navHeight = nav && getComputedStyle(nav).display !== 'none' ? nav.getBoundingClientRect().height : 0;
      const page = el.closest<HTMLElement>('.h-page');
      const pad = page ? Number.parseFloat(getComputedStyle(page).paddingBottom) || 0 : 0;
      const height = Math.max(minHeight, Math.floor(window.innerHeight - top - navHeight - pad));
      if (el.style.height !== `${height}px`) el.style.height = `${height}px`;
    };
    update();
    window.addEventListener('resize', update);
    const ro = new ResizeObserver(update);
    let sib = el.previousElementSibling;
    while (sib) {
      ro.observe(sib);
      sib = sib.previousElementSibling;
    }
    return () => {
      window.removeEventListener('resize', update);
      ro.disconnect();
      el.style.height = '';
    };
  }, [ref, enabled, minHeight]);
}

/* ───────── Modal accessibility: keep Tab inside, give focus back afterwards ───────── */

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The control that opened the current chain of sheets. */
let opener: HTMLElement | null = null;

/**
 * The shared Modal moves focus into the dialog; this adds what a calendar full of sheets needs on top:
 * Tab cycles within the open dialog, and focus returns to whatever opened it when it closes.
 */
export function useModalFocus(open: boolean): void {
  // Note what had focus as the dialog opens — during render, before the Modal moves focus into itself.
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && !active.closest('.h-modal')) opener = active;
  }
  wasOpen.current = open;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const dialogs = document.querySelectorAll<HTMLElement>('.h-modal');
      const dialog = dialogs[dialogs.length - 1];
      if (!dialog) return;
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => n.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!dialog.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && (active === first || active === dialog)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      // Once the last sheet has gone, hand focus back (sheets often chain: details → edit → save).
      window.setTimeout(() => {
        if (document.querySelector('.h-modal')) return;
        if (opener?.isConnected) opener.focus({ preventScroll: true });
        opener = null;
      }, 0);
    };
  }, [open]);
}
