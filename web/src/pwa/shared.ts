/**
 * Names shared by the service worker (src/sw.ts) and the page-side PWA helpers.
 * Keep this file free of DOM and worker globals: it is bundled into both.
 */

/** Cache the service worker stashes Web Share Target files in until the app takes them. */
export const SHARE_CACHE = 'homewick-share-target';
/** Synthetic URL prefix for stashed files inside SHARE_CACHE. */
export const SHARE_PREFIX = '/__homewick-shared__/';
export const SHARE_NAME_HEADER = 'X-Homewick-File-Name';
export const SHARE_MODIFIED_HEADER = 'X-Homewick-Last-Modified';
/** Written by a service worker from before 0.8.7 that has not updated yet. */
export const LEGACY_SHARE_NAME_HEADER = 'X-Hearth-File-Name';
export const LEGACY_SHARE_MODIFIED_HEADER = 'X-Hearth-Last-Modified';
/** Manifest `share_target.action`. */
export const SHARE_TARGET_PATH = '/share-target';
/** Where the app picks shared photos up. */
export const SHARE_LANDING_PATH = '/photos?shared=1';

/** Last-known API responses, so the app opens offline. */
export const API_CACHE = 'homewick-api';
/** On an answer from API_CACHE: when that copy was saved (epoch ms). An answer straight from the server never has it. */
export const SAVED_AT_HEADER = 'X-Homewick-Saved-At';
/** Page → worker, on a read: the kept copy is older than a change made here, so wait longer for the server before using it. */
export const WAIT_FOR_SERVER_HEADER = 'X-Homewick-Wait-For-Server';
/** Photo renditions. */
export const MEDIA_CACHE = 'homewick-media';
/** The caches' names before 0.8.7. They may hold a signed-in person's answers and photos, so they are deleted. */
export const LEGACY_CACHES = ['hearth-api', 'hearth-media', 'hearth-share-target'] as const;

/** Page → worker: activate the waiting worker now. */
export const MSG_SKIP_WAITING = 'SKIP_WAITING';
/** Page → worker: forget cached API responses and photos (someone signed out). */
export const MSG_CLEAR_PRIVATE = 'CLEAR_PRIVATE_CACHES';
/** Page → worker: these notifications are about to be taken down by the page; do not report them as swept away by hand. */
export const MSG_OWN_CLOSE = 'homewick:own-close';
/** Worker → page: a notification was tapped; go to `url` without reloading. */
export const MSG_NAVIGATE = 'homewick:navigate';
/** The same message from a service worker before 0.8.7 that has not updated yet. */
export const LEGACY_MSG_NAVIGATE = 'hearth:navigate';

export interface NavigateMessage {
  type: typeof MSG_NAVIGATE;
  url: string;
  notificationId: string | null;
}

/** VAPID public keys travel as URL-safe base64; `pushManager.subscribe` wants bytes. */
export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
