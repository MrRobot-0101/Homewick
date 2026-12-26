/**
 * The web side of the retired Homewick Android app.
 *
 * The app was never published and its source has left this repository (it is in
 * the history, up to 0.9.9). This side stays so that a copy somebody built for
 * themselves keeps working after they update their server.
 *
 * `initNative()` is called once on every start of the web app. In an ordinary
 * browser — including the installed PWA — it does nothing at all. Inside the
 * Android app (a Capacitor shell that loads this very web app from the
 * family's own server) it adds what a WebView cannot do by itself:
 *
 *  - reminders scheduled on the phone itself, so they arrive without Google push;
 *  - location reporting through the phone's location service;
 *  - the Android back button, system bar colours, external links, sharing;
 *  - a way to point the app at a different Homewick server;
 *  - the access headers of a reverse proxy in front of Homewick, on the requests
 *    the app cannot add them to natively (see ./accessHeaders).
 *
 * For other features:
 *  - `homewickNative()` (or `window.homewickNative`) → `HomewickNative | null`; e.g.
 *    Settings → About can offer `homewickNative()?.changeServer()`.
 *  - `window.__homewickNativeLocation === true` means this bridge reports the
 *    location natively; a web reporter may stand down when it sees it.
 *  - `window` receives a cancelable `homewick:native-back` event on every Android
 *    back press; call `preventDefault()` to handle it yourself.
 *
 * Nothing here may ever break the web app: every entry point is guarded.
 */
import { queryClient } from '../lib/queryClient';
import { accessHeaderNames, installAccessHeaders } from './accessHeaders';
import { capacitor, guard, isNative, plugins, warn } from './capacitor';
import { applyLocationPrefs, applyLocationSharing, initLocation, refreshLocationSharing, reportLocationNow } from './location';
import {
  cancelAllReminders,
  lastReminderSyncAt,
  listenForReminderTaps,
  notificationPermission,
  requestNotificationPermission,
  syncReminders,
} from './reminders';
import { changeServer, followTheme, handleBackButton, interceptExternalLinks, listenForDeepLinks, openInApp, polyfillShare, watchReachability } from './shell';
import './native.css';

/** What the Android app exposes to the rest of the web app. */
export interface HomewickNative {
  readonly isNative: true;
  /** 'android' */
  readonly platform: string;
  /**
   * Forget the saved server address and go back to the app's connect screen, where the address and
   * any access headers can be changed (saved headers are kept and shown there). Ask the user to confirm first.
   */
  changeServer(): Promise<void>;
  /**
   * Names of the extra request headers the app sends to this server (for a reverse proxy in front
   * of it) — empty for most families. Names only; the values stay inside the app.
   */
  readonly accessHeaderNames: readonly string[];
  /** Re-read `/api/notifications/upcoming` and reschedule the phone's reminders now. */
  syncReminders(): Promise<void>;
  /** Android's notification permission for this app, without prompting. */
  notificationPermission(): Promise<'granted' | 'denied' | 'prompt'>;
  /** Show Android's notification permission prompt. Resolves true when allowed. */
  requestNotificationPermission(): Promise<boolean>;
}

interface HomewickWindow {
  homewickNative?: HomewickNative;
  __homewickNativeLocation?: boolean;
}

/** The native bridge, or null in a normal browser. */
export function homewickNative(): HomewickNative | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as HomewickWindow).homewickNative ?? null;
}

const SYNC_INTERVAL_MS = 15 * 60_000;
/** Query topics whose changes can add, move or remove a reminder. */
const REMINDER_TOPICS = new Set(['events', 'chores', 'bins', 'notifications', 'settings', 'members']);

let started = false;

function debounced(fn: () => void, ms: number): () => void {
  let timer = 0;
  return () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(fn, ms);
  };
}

/** React to what the web app itself learns: sign-in/out, data changes, the sharing switch. */
function followAppData(): void {
  const resyncSoon = debounced(() => void syncReminders(), 4_000);
  const recheckLocationSoon = debounced(() => void refreshLocationSharing(), 2_000);
  let memberId: string | null | undefined;
  let memberRole: string | undefined;
  let sharing: boolean | undefined;

  queryClient.getQueryCache().subscribe((event) => {
    try {
      if (event.type !== 'updated') return;
      const key = event.query.queryKey;
      const topic = Array.isArray(key) ? key[0] : undefined;
      const action = event.action.type;

      if (topic === 'auth-status' && action === 'success') {
        const data = event.query.state.data as { session?: { role?: string; member?: { id?: string } | null } | null } | undefined;
        const next = data?.session?.member?.id ?? null;
        const role = data?.session?.role;
        if (next === memberId && role === memberRole) return;
        // Straight from one person to another, or to a new role: the old reminders go now, not after the next sync.
        if (memberId && next) void cancelAllReminders();
        memberId = next;
        memberRole = role;
        if (next) {
          resyncSoon();
          recheckLocationSoon();
        } else {
          // Signed out (or a wall display): nothing on this phone should keep reminding or reporting.
          void cancelAllReminders();
          void applyLocationSharing(false);
        }
        return;
      }

      if (topic === 'locations' && Array.isArray(key) && key[1] === 'prefs' && action === 'success') {
        const prefs = event.query.state.data as { sharing?: boolean; pausedUntil?: string | null } | undefined;
        if (typeof prefs?.sharing !== 'boolean') return;
        // false → true while the app is open means the switch in Settings was just turned on.
        const switchedOn = sharing === false && prefs.sharing;
        sharing = prefs.sharing;
        void applyLocationPrefs(prefs, switchedOn);
        return;
      }

      // An invalidation follows every mutation here and every realtime message from the server.
      if (action === 'invalidate' && typeof topic === 'string' && REMINDER_TOPICS.has(topic)) resyncSoon();
    } catch (err) {
      warn('could not follow app data', err);
    }
  });
}

function onForeground(): void {
  if (Date.now() - lastReminderSyncAt() > 60_000) void syncReminders();
  void refreshLocationSharing().then(reportLocationNow);
}

function start(): void {
  const p = plugins();
  const w = window as unknown as HomewickWindow;

  w.homewickNative = {
    isNative: true,
    platform: capacitor()?.getPlatform?.() ?? 'android',
    changeServer: () => changeServer(),
    accessHeaderNames: accessHeaderNames(),
    syncReminders,
    notificationPermission,
    requestNotificationPermission,
  };

  guard('splash', () => {
    requestAnimationFrame(() => {
      p.SplashScreen?.hide().catch(() => undefined);
    });
  });
  guard('theme', followTheme);
  guard('back button', handleBackButton);
  guard('external links', interceptExternalLinks);
  guard('share', polyfillShare);
  guard('deep links', listenForDeepLinks);
  guard('reachability', watchReachability);

  guard('reminders', () => {
    if (!p.LocalNotifications) return;
    listenForReminderTaps(openInApp);
    window.setTimeout(() => void syncReminders(), 2_500);
    window.setInterval(() => {
      if (document.visibilityState === 'visible') void syncReminders();
    }, SYNC_INTERVAL_MS);
  });

  guard('location', () => {
    if (!initLocation()) return;
    w.__homewickNativeLocation = true;
    // Give the page a moment first: if the web reporter is already posting, the native one stays quiet.
    window.setTimeout(() => void refreshLocationSharing(), 6_000);
  });

  guard('app data', followAppData);

  guard('foreground', () => {
    if (p.App) {
      void Promise.resolve(
        p.App.addListener('appStateChange', (state) => {
          if (state?.isActive) guard('foreground sync', onForeground);
        }),
      ).catch((err) => warn('could not listen for app state', err));
    } else {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') guard('foreground sync', onForeground);
      });
    }
  });
}

/** Called once from main.tsx. A no-op everywhere except inside the Homewick Android app. */
export function initNative(): void {
  try {
    if (started || !isNative()) return;
    started = true;
    // First, and synchronously: the app's very first API call must already carry the headers.
    guard('access headers', installAccessHeaders);
    start();
  } catch (err) {
    warn('native bridge failed to start', err);
  }
}
