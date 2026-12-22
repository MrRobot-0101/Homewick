/**
 * Minimal local typings for the Capacitor runtime that the Homewick Android app
 * injects into the page. The web workspace deliberately does NOT depend on any
 * `@capacitor/*` package: inside the app the plugins are reached through
 * `window.Capacitor.Plugins.*`; in an ordinary browser `window.Capacitor` is
 * simply absent and none of this code runs.
 *
 * Only the methods the bridge actually calls are declared.
 */

export interface ListenerHandle {
  remove: () => Promise<void> | void;
}

/** The raw bridge returns the handle directly; `@capacitor/core` wraps it in a promise. Accept both. */
type Listening = ListenerHandle | Promise<ListenerHandle>;

export type PermissionState = 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale';

export interface AppPlugin {
  addListener(event: 'backButton', cb: (e: { canGoBack: boolean }) => void): Listening;
  addListener(event: 'appStateChange', cb: (e: { isActive: boolean }) => void): Listening;
  addListener(event: 'appUrlOpen', cb: (e: { url: string }) => void): Listening;
  minimizeApp(): Promise<void>;
  exitApp(): Promise<void>;
}

export interface LocalNotificationExtra {
  /** Marks a notification as one of ours, so we never touch anything else. */
  homewick?: boolean;
  /** The server's reminder id. */
  rid?: string;
  /** In-app path to open when tapped. */
  url?: string;
  /** Fingerprint of title/body/time/url — a changed reminder is rescheduled. */
  sig?: string;
}

export interface LocalNotificationInput {
  id: number;
  title: string;
  body: string;
  largeBody?: string;
  schedule?: { at: string; allowWhileIdle?: boolean };
  extra?: LocalNotificationExtra;
  channelId?: string;
  smallIcon?: string;
  iconColor?: string;
  autoCancel?: boolean;
  isExactNotification?: boolean;
  /** Which set of buttons to show (see `registerActionTypes`). Android shows only the words; each button opens the app. */
  actionTypeId?: string;
}

export interface LocalNotificationActionType {
  id: string;
  actions: { id: string; title: string }[];
}

export interface StoredLocalNotification {
  id: number;
  title?: string;
  body?: string;
  extra?: LocalNotificationExtra | string | null;
}

export interface LocalNotificationsPlugin {
  checkPermissions(): Promise<{ display: PermissionState }>;
  requestPermissions(): Promise<{ display: PermissionState }>;
  checkExactNotificationSetting?(): Promise<{ exact_alarm: PermissionState }>;
  createChannel?(channel: { id: string; name: string; description?: string; importance?: 1 | 2 | 3 | 4 | 5; visibility?: -1 | 0 | 1; lights?: boolean; vibration?: boolean }): Promise<void>;
  schedule(options: { notifications: LocalNotificationInput[] }): Promise<unknown>;
  getPending(): Promise<{ notifications?: StoredLocalNotification[] }>;
  getAll?(options?: { state?: 'SCHEDULED' | 'TRIGGERED' }): Promise<{ notifications?: StoredLocalNotification[] }>;
  cancel(options: { notifications: { id: number }[] }): Promise<void>;
  /** Older plugin builds lack it: always check. Saved by the plugin, so a notification scheduled earlier still gets its buttons. */
  registerActionTypes?(options: { types: LocalNotificationActionType[] }): Promise<void>;
  /** Take notifications that have already fired off the screen (`cancel` only stops ones that are still waiting). */
  removeDeliveredNotificationsById?(options: { ids: number[] }): Promise<void>;
  removeDeliveredNotifications?(options: { notifications: { id: number }[] }): Promise<void>;
  addListener(
    event: 'localNotificationActionPerformed',
    cb: (action: { actionId?: string; inputValue?: string; notification?: StoredLocalNotification }) => void,
  ): Listening;
}

export interface NativePosition {
  timestamp: number;
  coords: { latitude: number; longitude: number; accuracy: number };
}

export interface NativePositionOptions {
  enableHighAccuracy?: boolean;
  timeout?: number;
  maximumAge?: number;
  minimumUpdateInterval?: number;
  interval?: number;
}

export interface GeolocationPlugin {
  checkPermissions(): Promise<{ location: PermissionState; coarseLocation: PermissionState }>;
  requestPermissions(options?: { permissions: ('location' | 'coarseLocation')[] }): Promise<{ location: PermissionState; coarseLocation: PermissionState }>;
  getCurrentPosition(options?: NativePositionOptions): Promise<NativePosition>;
  /** Raw bridge: returns the watch id synchronously. `@capacitor/core`: a promise of it. */
  watchPosition(options: NativePositionOptions, cb: (position: NativePosition | null, err?: unknown) => void): string | Promise<string>;
  clearWatch(options: { id: string }): Promise<void>;
}

export interface PreferencesPlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}

export interface StatusBarPlugin {
  setStyle(options: { style: 'DARK' | 'LIGHT' | 'DEFAULT' }): Promise<void>;
  setBackgroundColor(options: { color: string }): Promise<void>;
}

/** Core plugin (Capacitor 8+): styles the status bar and the gesture/navigation bar together. */
export interface SystemBarsPlugin {
  setStyle(options: { style: 'DARK' | 'LIGHT' | 'DEFAULT'; bar?: 'StatusBar' | 'NavigationBar' }): Promise<void>;
}

export interface SplashScreenPlugin {
  hide(options?: { fadeOutDuration?: number }): Promise<void>;
}

export interface BrowserPlugin {
  open(options: { url: string; toolbarColor?: string }): Promise<void>;
}

export interface SharePlugin {
  share(options: { title?: string; text?: string; url?: string; dialogTitle?: string }): Promise<unknown>;
}

/** The Homewick app's own tiny plugin (android-app/…/HomewickShellPlugin.java). */
export interface HomewickShellPlugin {
  /** Restart the app's activity so it re-reads the saved server address. */
  restart(options?: { startPath?: string }): Promise<void>;
}

export interface NativePlugins {
  App: AppPlugin;
  LocalNotifications: LocalNotificationsPlugin;
  Geolocation: GeolocationPlugin;
  Preferences: PreferencesPlugin;
  StatusBar: StatusBarPlugin;
  SystemBars: SystemBarsPlugin;
  SplashScreen: SplashScreenPlugin;
  Browser: BrowserPlugin;
  Share: SharePlugin;
  HomewickShell: HomewickShellPlugin;
}

export interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: Partial<NativePlugins>;
}

interface NativeWindow {
  Capacitor?: CapacitorGlobal;
}

export function capacitor(): CapacitorGlobal | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as NativeWindow).Capacitor;
}

/** True only inside the Homewick Android app. */
export function isNative(): boolean {
  try {
    return capacitor()?.isNativePlatform?.() === true;
  } catch {
    return false;
  }
}

/** The plugins that are actually present (any of them may be missing — always check). */
export function plugins(): Partial<NativePlugins> {
  return capacitor()?.Plugins ?? {};
}

/* ───────── Small shared helpers ───────── */

/** Preferences keys shared with the app's connect screen (android-app/www/connect.js) and MainActivity. */
export const PREF = {
  serverUrl: 'homewick.serverUrl',
  pendingConnect: 'homewick.pendingConnect',
  headers: 'homewick.headers',
  headersOrigin: 'homewick.headersOrigin',
  notificationsAsked: 'homewick.notificationsAsked',
  locationAsked: 'homewick.locationAsked',
  /** A button press that could not reach the server yet (see native/reminders.ts). */
  pendingActions: 'homewick.pendingActions',
} as const;

export function warn(what: string, err?: unknown): void {
  try {
    console.warn(`[homewick-native] ${what}`, err ?? '');
  } catch {
    /* no console */
  }
}

/** Run something that must never throw into the web app. */
export function guard(what: string, fn: () => void | Promise<void>): void {
  try {
    const result = fn();
    if (result && typeof (result as Promise<void>).catch === 'function') {
      (result as Promise<void>).catch((err) => warn(what, err));
    }
  } catch (err) {
    warn(what, err);
  }
}

export async function prefGet(key: string): Promise<string | null> {
  try {
    const res = await plugins().Preferences?.get({ key });
    return res?.value ?? null;
  } catch {
    return null;
  }
}

export async function prefSet(key: string, value: string): Promise<void> {
  try {
    await plugins().Preferences?.set({ key, value });
  } catch (err) {
    warn(`could not save ${key}`, err);
  }
}

export async function prefRemove(key: string): Promise<void> {
  try {
    await plugins().Preferences?.remove({ key });
  } catch (err) {
    warn(`could not remove ${key}`, err);
  }
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number };

/**
 * A quiet same-origin GET/POST for the bridge. Unlike `lib/api.ts` it never
 * throws and never fires the app-wide "unauthenticated" event — a background
 * sync must not kick the user to the login screen. `status` 0 = network error.
 */
export async function quietApi<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 20_000): Promise<ApiResult<T>> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
      headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) return { ok: false, status: res.status };
    const text = await res.text();
    return { ok: true, data: (text ? JSON.parse(text) : undefined) as T };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    window.clearTimeout(timer);
  }
}
