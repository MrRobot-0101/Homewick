/**
 * Page-side PWA helpers: service-worker registration and updates, push
 * subscription, the install prompt, and files handed over by the share sheet.
 * The worker itself is src/sw.ts.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { api } from '../lib/api';
import {
  API_CACHE,
  MEDIA_CACHE,
  LEGACY_CACHES,
  LEGACY_MSG_NAVIGATE,
  MSG_CLEAR_PRIVATE,
  MSG_NAVIGATE,
  MSG_SKIP_WAITING,
  SHARE_CACHE,
  LEGACY_SHARE_MODIFIED_HEADER,
  LEGACY_SHARE_NAME_HEADER,
  SHARE_MODIFIED_HEADER,
  SHARE_NAME_HEADER,
  SHARE_PREFIX,
  urlBase64ToUint8Array,
  type NavigateMessage,
} from './shared';
import { PHOTO_LISTS } from './albumCopies';
import { workInHand } from './busy';
import { setOpenedNotification } from './opened';

const hasServiceWorker = (): boolean => typeof navigator !== 'undefined' && 'serviceWorker' in navigator;

/* ───────────────────────── Service worker: register + update ───────────────────────── */

let registrationStarted = false;
let registrationFailed = false;
let currentRegistration: ServiceWorkerRegistration | null = null;
/** A newer worker is installed and waiting, or has already taken over this (now stale) page. */
let reloadPending = false;
let activating = false;
/** This page cannot go on without the new version (see `moveToNewVersion`). */
let updateNeeded = false;
let lastUpdateCheck = 0;
const updateListeners = new Set<() => void>();

const UPDATE_CHECK_INTERVAL_MS = 60 * 60_000;
const UPDATE_CHECK_ON_RETURN_MS = 15 * 60_000;

/** Something is in hand (files going up, an open sheet, a field with focus): not the moment to reload. */
export function userIsBusy(): boolean {
  if (workInHand() || document.querySelector('.h-modal')) return true;
  const el = document.activeElement;
  if (!el || el === document.body) return false;
  return el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit'].includes(el.type)) || (el as HTMLElement).isContentEditable;
}

/**
 * Move this page onto the newest version: wake the waiting worker (the page
 * reloads when it takes control), or reload straight away if it already has.
 */
function applyUpdate(): void {
  // Files on their way up go with the page, even on one that cannot go on: the next chance comes once they are up.
  if (!reloadPending || workInHand()) return;
  const waiting = currentRegistration?.waiting;
  if (waiting) {
    if (activating) return;
    activating = true;
    waiting.postMessage({ type: MSG_SKIP_WAITING });
    // If the worker never takes over (it was discarded), allow another attempt later.
    window.setTimeout(() => {
      activating = false;
    }, 10_000);
  } else {
    window.location.reload();
  }
}

function markUpdateReady(): void {
  reloadPending = true;
  // Nobody is looking, or this version no longer works: update now. Otherwise wait for the next navigation or for the app to be put away.
  if ((updateNeeded || document.visibilityState === 'hidden') && !userIsBusy()) applyUpdate();
  updateListeners.forEach((fn) => fn());
}

/** Hear when a new version is installed and waiting (at once if one already is). For the wall display, which is never hidden and never changes page. */
export function onUpdateReady(fn: () => void): () => void {
  updateListeners.add(fn);
  if (reloadPending) fn();
  return () => void updateListeners.delete(fn);
}

/** Let a waiting new version take over; false when none is waiting. The caller reloads the page once it has (`controllerchange`). */
export function activateWaitingUpdate(): boolean {
  const waiting = currentRegistration?.waiting;
  if (!waiting) return false;
  waiting.postMessage({ type: MSG_SKIP_WAITING });
  return true;
}

/**
 * The server has a newer version, and a file this page needs went with the old one: reload onto the new version. With a
 * service worker a plain reload would bring the old version back, so the new one is fetched and takes over first.
 */
export function moveToNewVersion(): void {
  if (!registrationStarted || registrationFailed || !navigator.serviceWorker.controller) return window.location.reload();
  updateNeeded = true;
  // The page has only just opened and is still registering: the move to the new version carries on from here.
  if (!currentRegistration) return;
  if (reloadPending) applyUpdate();
  else fetchNewVersion(0);
}

/** One request is not always enough: it can fail, or be joined to a check the browser had already begun, which then finds nothing. */
const ASK_AGAIN_MS = [3000, 5000, 8000];
let askAgain: number | undefined;

function fetchNewVersion(asked: number): void {
  window.clearTimeout(askAgain);
  if (reloadPending) return;
  // One that is being installed will say so itself.
  if (!currentRegistration?.installing) checkForUpdate();
  const pause = ASK_AGAIN_MS[asked];
  if (pause) askAgain = window.setTimeout(() => fetchNewVersion(asked + 1), pause);
}

/** Run `fn` after the app moves to a different page (in-app navigation or back/forward). */
function onRouteChange(fn: () => void): void {
  const originalPush = window.history.pushState.bind(window.history);
  window.history.pushState = (...args: Parameters<History['pushState']>) => {
    const before = window.location.pathname;
    originalPush(...args);
    if (window.location.pathname !== before) window.setTimeout(fn, 0);
  };
  window.addEventListener('popstate', () => window.setTimeout(fn, 0));
}

function watchForUpdates(reg: ServiceWorkerRegistration): void {
  const sw = navigator.serviceWorker;
  const track = (worker: ServiceWorker | null) => {
    if (!worker) return;
    const check = () => {
      // "installed" with an existing controller means an update (not the very first install).
      if (worker.state === 'installed' && sw.controller) markUpdateReady();
    };
    worker.addEventListener('statechange', check);
    check();
  };
  track(reg.waiting);
  track(reg.installing);
  reg.addEventListener('updatefound', () => track(reg.installing));

  // A new worker took control: of this page because it asked, or because another tab did.
  let hadController = Boolean(sw.controller);
  sw.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true; // first install claiming the page: nothing to reload
      return;
    }
    reloadPending = true;
    // `activating` lasts ten seconds. A slow device can need longer, and a page that cannot go on without the new version
    // still has to move to it then.
    // Another tab, or something begun since this page asked (a file picked, a form opened), can leave work in hand here: it is finished first.
    if ((activating || updateNeeded || document.visibilityState === 'hidden') && !userIsBusy()) window.location.reload();
  });

  onRouteChange(() => {
    if (reloadPending && !userIsBusy()) applyUpdate();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (reloadPending && !userIsBusy()) applyUpdate();
    } else if (Date.now() - lastUpdateCheck > UPDATE_CHECK_ON_RETURN_MS) {
      checkForUpdate();
    }
  });
  window.setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);
}

/** Ask the server whether there is a new version. */
export function checkForUpdate(): void {
  lastUpdateCheck = Date.now();
  if (navigator.onLine === false) return;
  currentRegistration?.update().catch(() => undefined);
}

/** A notification was tapped while the app was open: route in place, without a reload. */
function navigateInApp(url: string): void {
  let target: URL;
  try {
    target = new URL(url, window.location.origin);
  } catch {
    return;
  }
  if (target.origin !== window.location.origin) return;
  const next = target.pathname + target.search + target.hash;
  const current = window.location.pathname + window.location.search + window.location.hash;
  if (next !== current) {
    // React Router (BrowserRouter) follows the History API: push, then announce it the way back/forward would.
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx: typeof idx === 'number' ? idx + 1 : 0 }, '', next);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }
}

/** Register the service worker (production builds only). Safe to call more than once. */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !hasServiceWorker() || registrationStarted) return;
  registrationStarted = true;
  const startedWith = navigator.serviceWorker.controller;

  navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as Partial<NavigateMessage> | null;
    if ((data?.type === MSG_NAVIGATE || (data?.type as string | undefined) === LEGACY_MSG_NAVIGATE) && typeof data?.url === 'string') {
      navigateInApp(data.url);
      // A worker from before notification buttons sends an id too (and nothing else new); either way an unknown id is ignored.
      setOpenedNotification(data.notificationId);
    }
  });

  const register = async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      currentRegistration = reg;
      lastUpdateCheck = Date.now();
      watchForUpdates(reg);
      // A part of the page was wanted before this was done. If a newer worker has taken over meanwhile, a reload will do.
      if (updateNeeded) {
        if (navigator.serviceWorker.controller !== startedWith) window.location.reload();
        else moveToNewVersion();
      }
    } catch (err) {
      console.warn('Homewick: service worker registration failed', err);
      registrationFailed = true;
      if (updateNeeded) window.location.reload();
    }
  };
  // After load, so the first paint never competes with precaching.
  if (document.readyState === 'complete') void register();
  else window.addEventListener('load', () => void register(), { once: true });
}

/**
 * Forget cached API answers and photos on this device (e.g. before handing a phone to someone else). With
 * `notifications`, what is still shown on the screen is taken down too.
 */
export async function clearOfflineData(opts: { notifications?: boolean } = {}): Promise<void> {
  // From the page as well as by the worker: it works before a worker has taken over.
  if (typeof caches !== 'undefined') await Promise.all([API_CACHE, MEDIA_CACHE, SHARE_CACHE, ...LEGACY_CACHES].map((name) => caches.delete(name).catch(() => false)));
  if (!hasServiceWorker()) return;
  const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  reg?.active?.postMessage({ type: MSG_CLEAR_PRIVATE, ...(opts.notifications ? { notifications: true } : {}) });
}

/**
 * Albums may have changed: if this device keeps copies of any, read the list again, so the service worker can drop
 * those of an album that has been deleted or made private, even with no album on screen.
 */
export async function checkAlbumCopies(): Promise<void> {
  try {
    if (typeof caches === 'undefined' || !(await caches.has(API_CACHE))) return;
    const kept = await (await caches.open(API_CACHE)).keys();
    const namesPhotos = (path: string) => path.startsWith('/api/albums') || PHOTO_LISTS.includes(path);
    if (kept.some((r) => namesPhotos(new URL(r.url).pathname))) await api.get('/api/albums');
  } catch {
    /* offline, or storage unavailable: asked again next time */
  }
}

/** Drop this device's offline copies of these addresses (e.g. an album that has just been made private). */
export async function forgetOfflineCopies(urls: string[]): Promise<void> {
  if (typeof caches === 'undefined' || !urls.length) return;
  try {
    for (const name of [API_CACHE, MEDIA_CACHE, ...LEGACY_CACHES]) {
      if (!(await caches.has(name))) continue;
      const cache = await caches.open(name);
      await Promise.all(urls.map((url) => cache.delete(url)));
    }
  } catch {
    /* Storage is unavailable here (private browsing, for one): nothing was kept to forget. */
  }
}

/* ───────────────────────────── Web Share Target ───────────────────────────── */

let takingShared: Promise<File[]> | null = null;

async function readSharedFiles(): Promise<File[]> {
  if (typeof caches === 'undefined') return [];
  try {
    if (!(await caches.has(SHARE_CACHE))) return [];
    const cache = await caches.open(SHARE_CACHE);
    const requests = (await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith(SHARE_PREFIX)).sort((a, b) => a.url.localeCompare(b.url));
    const files: File[] = [];
    for (const request of requests) {
      const response = await cache.match(request);
      if (!response) continue;
      const blob = await response.blob();
      const type = response.headers.get('Content-Type') || blob.type || 'application/octet-stream';
      let name = `shared-${files.length + 1}`;
      try {
        name = decodeURIComponent(response.headers.get(SHARE_NAME_HEADER) ?? response.headers.get(LEGACY_SHARE_NAME_HEADER) ?? '') || name;
      } catch {
        /* keep the fallback name */
      }
      const lastModified = Number(response.headers.get(SHARE_MODIFIED_HEADER) ?? response.headers.get(LEGACY_SHARE_MODIFIED_HEADER)) || Date.now();
      files.push(new File([blob], name, { type, lastModified }));
    }
    await caches.delete(SHARE_CACHE);
    return files;
  } catch {
    return [];
  }
}

/**
 * Files handed over by the Android share sheet (Web Share Target). Resolves []
 * when there are none; clears them once taken. Calls that overlap share one
 * result, so a double-invoked effect cannot lose the files.
 */
export function takeSharedFiles(): Promise<File[]> {
  if (!takingShared) {
    takingShared = readSharedFiles().finally(() => {
      takingShared = null;
    });
  }
  return takingShared;
}

/* ───────────────────────────── Install prompt ───────────────────────────── */

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

/** True when Homewick is running as an installed app (home-screen icon) rather than in a browser tab. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: minimal-ui)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** iPhone / iPad (including iPadOS pretending to be a Mac). */
export function isIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iphone|ipad|ipod/i.test(navigator.userAgent) || (/macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

interface InstallState {
  /** The browser has offered an install prompt we can show on demand. */
  canInstall: boolean;
  /** Already running as an installed app. */
  installed: boolean;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installState: InstallState = { canInstall: false, installed: isStandalone() };
const installListeners = new Set<() => void>();
const setInstallState = (next: InstallState) => {
  installState = next;
  installListeners.forEach((fn) => fn());
};

if (typeof window !== 'undefined') {
  // Fires early (often before React mounts), so it is captured at module load.
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); // we show our own button instead of the browser's banner
    deferredPrompt = event as BeforeInstallPromptEvent;
    setInstallState({ canInstall: true, installed: false });
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    setInstallState({ canInstall: false, installed: true });
  });
}

const subscribeInstall = (fn: () => void) => {
  installListeners.add(fn);
  return () => installListeners.delete(fn);
};

/** Show the browser's install dialog. Resolves with what the person chose, or "unavailable". */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = deferredPrompt;
  if (!event) return 'unavailable';
  deferredPrompt = null; // a prompt event can only be used once
  setInstallState({ canInstall: false, installed: installState.installed });
  try {
    await event.prompt();
    const { outcome } = await event.userChoice;
    return outcome;
  } catch {
    return 'unavailable';
  }
}

/** `const { canInstall, installed, promptInstall } = useInstallPrompt()` — drives an "Install Homewick" button. */
export function useInstallPrompt(): InstallState & { promptInstall: typeof promptInstall } {
  const state = useSyncExternalStore(
    subscribeInstall,
    () => installState,
    () => installState,
  );
  const prompt = useCallback(() => promptInstall(), []);
  return { ...state, promptInstall: prompt };
}

/* ───────────────────────────── Push ───────────────────────────── */

export type PushUnsupportedReason =
  /** Not https (or localhost): browsers only allow push on secure pages. */
  | 'insecure'
  /** iPhone/iPad in Safari: push only works once Homewick is added to the Home Screen. */
  | 'ios-needs-install'
  /** A development build, where no service worker is registered. */
  | 'no-service-worker'
  | 'unsupported';

export type PushSupport = { supported: true } | { supported: false; reason: PushUnsupportedReason };

/** Can this browser receive push notifications at all? */
export function pushSupport(): PushSupport {
  if (typeof window === 'undefined') return { supported: false, reason: 'unsupported' };
  if (!window.isSecureContext) return { supported: false, reason: 'insecure' };
  if (!hasServiceWorker() || !('PushManager' in window) || !('Notification' in window)) {
    return { supported: false, reason: isIos() && !isStandalone() ? 'ios-needs-install' : 'unsupported' };
  }
  if (!import.meta.env.PROD) return { supported: false, reason: 'no-service-worker' };
  return { supported: true };
}

export const isPushSupported = (): boolean => pushSupport().supported;

export interface PushStatus {
  supported: boolean;
  reason: PushUnsupportedReason | null;
  /** "default" = not asked yet, "denied" = blocked in the browser. */
  permission: NotificationPermission;
  /** This device currently has a push subscription. */
  subscribed: boolean;
}

/** Thrown by `subscribeToPush` with a message that is fine to show as-is. */
export class PushError extends Error {
  constructor(
    public code: 'unsupported' | 'denied' | 'dismissed' | 'not-ready' | 'failed',
    message: string,
  ) {
    super(message);
  }
}

/** The active registration, waiting briefly for a worker that is still installing. */
async function activeRegistration(timeoutMs = 8_000): Promise<ServiceWorkerRegistration | null> {
  if (!hasServiceWorker()) return null;
  const existing = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  if (existing?.active) return existing;
  if (!existing && !registrationStarted) return null;
  return Promise.race([
    navigator.serviceWorker.ready.then((r) => r as ServiceWorkerRegistration | null),
    new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs)),
  ]);
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return true; // some browsers do not expose it; assume it is ours
  const bytes = new Uint8Array(a);
  return bytes.length === b.length && bytes.every((v, i) => v === b[i]);
}

async function serverKey(): Promise<Uint8Array<ArrayBuffer>> {
  const { publicKey } = await api.get<{ publicKey: string }>('/api/push/key');
  return urlBase64ToUint8Array(publicKey);
}

const saveSubscription = (sub: PushSubscription) => api.post<{ ok: true }>('/api/push/subscriptions', { subscription: sub.toJSON() });

async function forgetSubscription(endpoint: string): Promise<void> {
  // DELETE with a JSON body, per the API contract (lib/api's delete() takes no body).
  await fetch('/api/push/subscriptions', {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint }),
  }).catch(() => undefined);
}

/** Where this device stands: supported? allowed? subscribed? */
export async function getPushStatus(): Promise<PushStatus> {
  const support = pushSupport();
  const permission: NotificationPermission = typeof Notification !== 'undefined' ? Notification.permission : 'default';
  if (!support.supported) return { supported: false, reason: support.reason, permission, subscribed: false };
  let subscribed = false;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    subscribed = permission === 'granted' && Boolean(await reg?.pushManager.getSubscription());
  } catch {
    subscribed = false;
  }
  return { supported: true, reason: null, permission, subscribed };
}

/**
 * Turn push on for this device: ask permission (must be called from a tap),
 * subscribe with the server's key and register the subscription for the
 * signed-in member. Throws `PushError` with a human message.
 */
export async function subscribeToPush(): Promise<void> {
  const support = pushSupport();
  if (!support.supported) throw new PushError('unsupported', 'This browser can’t show notifications.');

  let permission = Notification.permission;
  if (permission === 'default') permission = await Notification.requestPermission();
  if (permission === 'denied') throw new PushError('denied', 'Notifications are blocked in this browser.');
  if (permission !== 'granted') throw new PushError('dismissed', 'Notifications weren’t allowed.');

  const reg = await activeRegistration();
  if (!reg) throw new PushError('not-ready', 'Still getting ready. Try again in a moment.');

  try {
    const key = await serverKey();
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub.options.applicationServerKey, key)) {
      // Subscribed against an older server key (the server was reset): start again.
      await sub.unsubscribe().catch(() => undefined);
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await saveSubscription(sub);
  } catch (err) {
    if (err instanceof PushError) throw err;
    const offline = err instanceof Error && 'status' in err && (err as { status: number }).status === 0;
    throw new PushError('failed', offline ? "Can't reach Homewick — check your connection" : 'Couldn’t turn notifications on. Try again.');
  }
}

/** This device's push address, when it has one. */
export async function currentPushEndpoint(): Promise<string | null> {
  if (!hasServiceWorker()) return null;
  const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  const sub = await reg?.pushManager.getSubscription().catch(() => null);
  return sub?.endpoint ?? null;
}

/**
 * Start this device's push subscription again from scratch: used when the server says its record is missing, the
 * push service has dropped it, or it was made with an older key. Permission is already granted, so nothing prompts.
 */
export async function renewPushSubscription(): Promise<void> {
  const reg = await activeRegistration();
  if (!reg) throw new PushError('not-ready', 'Still getting ready. Try again in a moment.');
  const old = await reg.pushManager.getSubscription().catch(() => null);
  if (old) {
    await forgetSubscription(old.endpoint).catch(() => undefined);
    await old.unsubscribe().catch(() => undefined);
  }
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: await serverKey() });
  await saveSubscription(sub);
}

/** Who runs the push service at this address, in words. */
export function pushServiceName(endpoint: string | null): string {
  let host = '';
  try {
    host = endpoint ? new URL(endpoint).hostname : '';
  } catch {
    /* unknown */
  }
  if (host.endsWith('googleapis.com')) return 'Google’s notification service';
  if (host.endsWith('apple.com')) return 'Apple’s notification service';
  if (host.endsWith('mozilla.com')) return 'Firefox’s notification service';
  if (host.endsWith('windows.com')) return 'Microsoft’s notification service';
  return 'the phone’s notification service';
}

/** Turn push off for this device (other devices are unaffected). */
export async function unsubscribeFromPush(): Promise<void> {
  if (!hasServiceWorker()) return;
  const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  const sub = await reg?.pushManager.getSubscription().catch(() => null);
  if (!sub) return;
  await forgetSubscription(sub.endpoint);
  await sub.unsubscribe().catch(() => undefined);
}

/**
 * Keep the server's record of this device current: called when someone is
 * signed in, so an existing subscription follows whoever uses the device now,
 * and is renewed if the server's key changed. Never prompts, never throws.
 */
export async function syncPushSubscription(): Promise<void> {
  try {
    if (!pushSupport().supported || Notification.permission !== 'granted') return;
    const reg = await activeRegistration();
    let sub = await reg?.pushManager.getSubscription();
    if (!reg || !sub) return;
    const key = await serverKey();
    if (!sameKey(sub.options.applicationServerKey, key)) {
      const stale = sub.endpoint;
      await sub.unsubscribe().catch(() => undefined);
      await forgetSubscription(stale);
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }
    await saveSubscription(sub);
  } catch {
    /* best effort; the settings page shows the real state */
  }
}

/** Mirror the unread count on the home-screen icon where the platform supports it. */
export function setAppBadge(count: number): void {
  const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  try {
    if (count > 0) void nav.setAppBadge?.(count)?.catch(() => undefined);
    else void nav.clearAppBadge?.()?.catch(() => undefined);
  } catch {
    /* Badging API not available */
  }
}
