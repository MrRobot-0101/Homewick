/**
 * Kiosk behaviour for an always-on wall panel: theme, wake lock, idle cursor,
 * burn-in protection, self-reload, offline detection, fullscreen.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { useQueryClient, type Query } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { ApiRequestError } from '../../lib/api';
import type { PaletteId } from '@homewick/shared';
import { pinAppearance } from '../../lib/theme';
import type { DisplayMode } from './layout';
import { dayAt } from './time';
import { latestAnswer, onAnswer, savedCopyTime } from '../../lib/freshness';
import { liveStreamOpen, onLiveStreamChange, renewLiveStream } from '../../lib/realtime';
import { activateWaitingUpdate, checkForUpdate, onUpdateReady } from '../../pwa';
import { watchConnection } from './connection';
import { autoReload, displayServerHealthy, displayRefreshDelay } from './recovery';

/* ───────── Shared context ───────── */

export type { DisplayMode } from './layout';

export interface DisplayContext {
  /** One layout unit in CSS px — mirrors the `--u` custom property (for components that need pixel sizes). */
  u: number;
  mode: DisplayMode;
  night: boolean;
  /** A paired display in its night hours: no slideshow or ideas, and fewer checks. A preview shows the whole board at any hour. */
  quiet: boolean;
  /** The night clock is up: only a dim clock on black (and the bins, while they need putting out). */
  resting: boolean;
  /** Element overlays (the "who did it?" chooser) are portalled into, so they inherit the display's type scale. */
  host: HTMLElement | null;
}

export const DisplayCtx = createContext<DisplayContext>({ u: 10, mode: 'portrait', night: false, quiet: false, resting: false, host: null });
export const useDisplay = (): DisplayContext => useContext(DisplayCtx);

/* ───────── Viewport → mode + unit ───────── */

export interface Viewport {
  mode: DisplayMode;
  u: number;
}

/** Height of the "Preview — exit" bar, mirrored by `--chrome` in CSS. */
export const PREVIEW_BAR_PX = 44;

function measure(chrome: number): Viewport {
  const w = window.innerWidth;
  const h = window.innerHeight - chrome;
  if (Math.min(w, h) < 520) return { mode: 'compact', u: Math.min(9, Math.max(5.5, w / 60)) };
  if (w / h < 1.05) return { mode: 'portrait', u: Math.min(w / 108, h / 180) };
  return { mode: 'landscape', u: Math.min(w / 192, h / 104) };
}

/** Keeps the layout mode and unit in step with the window. The formulas match the `--u` rules in display.css. */
export function useViewport(chrome: number): Viewport {
  const [vp, setVp] = useState(() => measure(chrome));
  useEffect(() => {
    const on = () =>
      setVp((prev) => {
        const next = measure(chrome);
        return prev.mode === next.mode && Math.abs(prev.u - next.u) < 0.01 ? prev : next;
      });
    on();
    window.addEventListener('resize', on);
    window.addEventListener('orientationchange', on);
    return () => {
      window.removeEventListener('resize', on);
      window.removeEventListener('orientationchange', on);
    };
  }, [chrome]);
  return vp;
}

/* ───────── Theme ───────── */

/**
 * Puts the display's own palette and light/dark on <html> while mounted (whatever this device or a
 * member would choose), and hands the device's own look back on unmount. `persist` caches it for the
 * next reload: true on a real wall display, false for an admin's preview.
 */
export function useDisplayTheme(look: { palette: PaletteId; theme: 'light' | 'dark' } | null, persist: boolean): void {
  const palette = look?.palette;
  const theme = look?.theme;
  useEffect(() => {
    if (!palette || !theme) return; // settings not loaded yet: leave whatever is showing
    pinAppearance({ palette, scheme: theme, persist });
  }, [palette, theme, persist]);

  useEffect(() => () => pinAppearance(null), []);
}

/* ───────── Screen wake lock ───────── */

export function useWakeLock(): void {
  useEffect(() => {
    if (!('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let pending = false;
    let dead = false;

    const acquire = async () => {
      if (dead || pending || lock || document.visibilityState !== 'visible') return;
      pending = true;
      try {
        const sentinel = await navigator.wakeLock.request('screen');
        if (dead) {
          void sentinel.release().catch(() => undefined);
          return;
        }
        lock = sentinel;
        sentinel.addEventListener('release', () => {
          if (lock === sentinel) lock = null;
        });
      } catch {
        /* denied (battery saver, no gesture yet) — retried on the next touch or visibility change */
      } finally {
        pending = false;
      }
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') void acquire();
    };
    const onTouch = () => void acquire();

    void acquire();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pointerdown', onTouch);
    return () => {
      dead = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pointerdown', onTouch);
      void lock?.release().catch(() => undefined);
      lock = null;
    };
  }, []);
}

/* ───────── Idle: hide the cursor and the corner controls ───────── */

/**
 * Marks the root element `data-idle="1"` after `ms` without input. Done on the
 * DOM directly so pointer movement never re-renders the display.
 */
export function useIdle(ref: RefObject<HTMLElement>, ms = 5000): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer: number | undefined;
    let lastMove = 0;
    const wake = () => {
      if (el.dataset.idle !== '0') el.dataset.idle = '0';
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        el.dataset.idle = '1';
      }, ms);
    };
    const onMove = () => {
      // pointermove fires at frame rate; restarting the timer a few times a second is plenty.
      const t = performance.now();
      if (t - lastMove < 250) return;
      lastMove = t;
      wake();
    };
    wake();
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', wake, { passive: true });
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
      delete el.dataset.idle;
    };
  }, [ref, ms]);
}

/* ───────── Waking the night clock ───────── */

/**
 * `woken` is true for `ms` after a touch or a key press while `active` (the night clock is up). `wake` belongs on the
 * root element's onClick: it answers the finished tap, not its start, so the board only comes up under the finger once
 * there is nothing left of the tap to land on it.
 */
export function useWoken(active: boolean, ms = 60_000): { woken: boolean; wake: () => void } {
  const [woken, setWoken] = useState(false);
  const timer = useRef<number>();
  const wake = useCallback(() => {
    if (!active) return;
    setWoken(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setWoken(false), ms);
  }, [active, ms]);
  useEffect(() => {
    if (!active) return;
    window.addEventListener('keydown', wake);
    return () => {
      window.removeEventListener('keydown', wake);
      window.clearTimeout(timer.current);
      setWoken(false);
    };
  }, [active, wake]);
  return { woken: active && woken, wake };
}

/* ───────── Burn-in protection ───────── */

const SHIFTS: [number, number][] = [
  [0, 0],
  [2, 1],
  [3, -1],
  [1, -2],
  [-1, -1],
  [-3, 1],
  [-2, 2],
  [0, 1],
];

/** Nudges the whole composition by a few pixels every few minutes so static edges never sit on the same pixels. */
export function usePixelShift(ref: RefObject<HTMLElement>, everyMs = 4 * 60_000): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let i = 0;
    const id = window.setInterval(() => {
      i = (i + 1) % SHIFTS.length;
      const [x, y] = SHIFTS[i]!;
      el.style.setProperty('--shift-x', `${x}px`);
      el.style.setProperty('--shift-y', `${y}px`);
    }, everyMs);
    return () => {
      window.clearInterval(id);
      el.style.removeProperty('--shift-x');
      el.style.removeProperty('--shift-y');
    };
  }, [ref, everyMs]);
}

/* ───────── Self-reload ───────── */

/** Refresh a real kiosk when it is idle and the server is healthy. A React error
 * boundary handles rendering errors; a browser/OS watchdog is still needed if
 * JavaScript or the renderer stops running altogether.
 */
export function useAutoReload(enabled: boolean, root: RefObject<HTMLElement>): void {
  useEffect(() => {
    if (!enabled) return;
    const sw = 'serviceWorker' in navigator ? navigator.serviceWorker : undefined;
    let hadController = Boolean(sw?.controller);
    const auto = autoReload({
      idle: () => root.current?.dataset.idle === '1' && !document.querySelector('.h-modal, .wd-overlays:not(:empty), [role="dialog"], .wd-about'),
      healthy: displayServerHealthy,
      activateUpdate: activateWaitingUpdate,
      reload: () => window.location.reload(),
      refreshDelay: displayRefreshDelay(new Date(), Math.random() * 10 * 60_000),
    });
    // First installation claiming the page isn't an update. Subsequent changes
    // use the same guarded refresh path, rather than interrupting a touch.
    const onControllerChange = () => {
      if (!hadController) { hadController = true; return; }
      auto.versionChanged();
    };
    sw?.addEventListener('controllerchange', onControllerChange);
    const offUpdate = onUpdateReady(auto.updateReady);
    // Homewick restarts to update, which drops the live stream: once it is back is the moment to look for a new version.
    const offStream = onLiveStreamChange(() => {
      if (liveStreamOpen()) checkForUpdate();
    });
    return () => {
      auto.stop();
      sw?.removeEventListener('controllerchange', onControllerChange);
      offUpdate();
      offStream();
    };
  }, [enabled, root]);
}

/* ───────── Offline detection ───────── */

function isConnectivityError(err: unknown): boolean {
  return err instanceof ApiRequestError ? err.status === 0 || err.status >= 502 : err instanceof TypeError;
}

/** Whether the server answers (see ./connection). When it comes back, so does the live stream. */
function useServerReachable(): boolean {
  const [reachable, setReachable] = useState(true);
  useEffect(() => {
    let lostAt = 0;
    const watch = watchConnection(displayServerHealthy, (connected) => {
      setReachable(connected);
      if (connected) renewLiveStream(lostAt);
      else lostAt = Date.now();
    });
    // Signs that something changed. A saved copy means the server failed or was very slow.
    const offStream = onLiveStreamChange(watch.check);
    const offAnswers = onAnswer((savedAt) => {
      if (savedAt !== null) watch.check();
    });
    window.addEventListener('online', watch.check);
    return () => {
      watch.stop();
      offStream();
      offAnswers();
      window.removeEventListener('online', watch.check);
    };
  }, []);
  return reachable;
}

/** True while the browser is offline, the server does not answer, or any query on screen is failing to reach it. */
export function useOffline(): boolean {
  const reachable = useServerReachable();
  const qc = useQueryClient();
  const subscribe = useCallback(
    (notify: () => void) => {
      const unsub = qc.getQueryCache().subscribe(notify);
      window.addEventListener('online', notify);
      window.addEventListener('offline', notify);
      return () => {
        unsub();
        window.removeEventListener('online', notify);
        window.removeEventListener('offline', notify);
      };
    },
    [qc],
  );
  const get = useCallback(() => {
    if (navigator.onLine === false) return true;
    return qc
      .getQueryCache()
      .getAll()
      .some((q) => q.getObserversCount() > 0 && (isConnectivityError(q.state.error) || isConnectivityError(q.state.fetchFailureReason)));
  }, [qc]);
  const failing = useSyncExternalStore(subscribe, get);
  return failing || !reachable;
}

/** "Last updated 14:32" ("Last updated Mon 21 Dec 14:32" when that was not today), or "Waiting for the first update" before anything has loaded. `timeZone` is the household's. */
export function lastUpdateText(at: number | null, fmt: (d: Date) => string, timeZone?: string, now = Date.now()): string {
  if (at === null) return 'Waiting for the first update';
  const on = dayAt(at, timeZone);
  const day = on === dayAt(now, timeZone) ? '' : `${format(parseISO(on), 'EEE d MMM')} `;
  return `Last updated ${day}${fmt(new Date(at)).trim()}`;
}

/**
 * What the corner of the display says. `delayed` is `calendarDelay`: 0 when nothing of the calendar has loaded, as after
 * midnight without the server (each day is read afresh). The board has still been updated before, so that time is given.
 */
export function updateSummary(delayed: number | null, lastUpdate: number | null, offline: boolean, fmt: (d: Date) => string, timeZone?: string, now = Date.now()): string {
  if (delayed) return `Calendar delayed · ${lastUpdateText(delayed, fmt, timeZone, now)}`;
  const state = delayed === 0 ? 'Calendar unavailable · ' : offline ? 'Offline · ' : '';
  return `${state}${lastUpdateText(lastUpdate, fmt, timeZone, now)}`;
}

const savedCopyOf = (q: Pick<Query, 'meta'>, copyTime: typeof savedCopyTime): number | undefined => (typeof q.meta?.path === 'string' ? copyTime(q.meta.path) : undefined);

/** Whether the last try at a read went wrong: it failed, could not be sent, or was answered with a saved copy. */
export const readFailed = (q: CalendarRead, copyTime = savedCopyTime): boolean =>
  savedCopyOf(q, copyTime) !== undefined || Boolean(q.state.error || q.state.fetchFailureReason) || q.state.fetchStatus === 'paused';

/**
 * Since when a calendar read is out of date, or null while it is not: its last answer came from a saved copy, or it failed.
 * Reads that no panel on this layout needs are switched off, and do not count.
 */
export function calendarDelay(queries: readonly CalendarQuery[], offline: boolean, copyTime = savedCopyTime): number | null {
  let oldest: number | null = null;
  for (const q of queries) {
    const [area, view] = q.queryKey;
    if (view !== 'display' || (area !== 'events' && area !== 'agenda') || !q.isActive()) continue;
    if (offline || readFailed(q, copyTime)) oldest = Math.min(oldest ?? Infinity, savedCopyOf(q, copyTime) ?? q.state.dataUpdatedAt);
  }
  return oldest;
}
export type CalendarRead = Pick<Query, 'meta'> & { state: Pick<Query['state'], 'error' | 'fetchFailureReason' | 'fetchStatus' | 'dataUpdatedAt'> };
type CalendarQuery = CalendarRead & Pick<Query, 'queryKey' | 'isActive'>;

// A fresh weather response must never disguise a failed calendar refresh.
export function useCalendarDelay(offline: boolean): number | null {
  const qc = useQueryClient();
  const subscribe = useCallback((notify: () => void) => qc.getQueryCache().subscribe(notify), [qc]);
  const get = useCallback(() => calendarDelay(qc.getQueryCache().getAll(), offline), [qc, offline]);
  return useSyncExternalStore(subscribe, get);
}

/** When the server last answered a read (epoch ms, to the minute), or null. A saved copy counts from when it was saved. */
export function useLastUpdate(): number | null {
  const v = useSyncExternalStore(onAnswer, () => latestAnswer() - (latestAnswer() % 60_000));
  return v > 0 ? v : null;
}

/* ───────── Fullscreen ───────── */

export function useFullscreen(): { supported: boolean; active: boolean; toggle: () => void } {
  const supported = typeof document !== 'undefined' && Boolean(document.fullscreenEnabled);
  const [active, setActive] = useState(() => Boolean(document.fullscreenElement));
  useEffect(() => {
    const on = () => setActive(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const toggle = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => undefined);
  }, []);
  return { supported, active, toggle };
}

/* ───────── Quiet notices (the display's own, wall-sized toast) ───────── */

let noticeText: string | null = null;
let noticeTimer: number | undefined;
const noticeListeners = new Set<() => void>();

/** Show a short, calm message at the foot of the display for a few seconds. */
export function showNotice(text: string, ms = 4500): void {
  noticeText = text;
  noticeListeners.forEach((l) => l());
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    noticeText = null;
    noticeListeners.forEach((l) => l());
  }, ms);
}

export function useNotice(): string | null {
  return useSyncExternalStore(
    (l) => {
      noticeListeners.add(l);
      return () => noticeListeners.delete(l);
    },
    () => noticeText,
  );
}
