/**
 * Names shared by the service worker (src/sw.ts) and the page-side PWA helpers.
 * Keep this file free of DOM and worker globals: it is bundled into both.
 */

/** Cache the service worker stashes Web Share Target files in until the app takes them. */
export const SHARE_CACHE = 'hearth-share-target';
/** Synthetic URL prefix for stashed files inside SHARE_CACHE. */
export const SHARE_PREFIX = '/__hearth-shared__/';
export const SHARE_NAME_HEADER = 'X-Hearth-File-Name';
export const SHARE_MODIFIED_HEADER = 'X-Hearth-Last-Modified';
/** Manifest `share_target.action`. */
export const SHARE_TARGET_PATH = '/share-target';
/** Where the app picks shared photos up. */
export const SHARE_LANDING_PATH = '/photos?shared=1';

/** Last-known API responses, so the app opens offline. */
export const API_CACHE = 'hearth-api';
/** Photo renditions. */
export const MEDIA_CACHE = 'hearth-media';

/** Page → worker: activate the waiting worker now. */
export const MSG_SKIP_WAITING = 'SKIP_WAITING';
/** Page → worker: forget cached API responses and photos (someone signed out). */
export const MSG_CLEAR_PRIVATE = 'CLEAR_PRIVATE_CACHES';
/** Worker → page: a notification was tapped; go to `url` without reloading. */
export const MSG_NAVIGATE = 'hearth:navigate';

export interface NavigateMessage {
  type: typeof MSG_NAVIGATE;
  url: string;
  notificationId: string | null;
}

/** What the server sends in a push message (see server/src/modules/notifications). */
export interface PushPayload {
  title: string;
  body: string;
  url: string;
  kind: string;
  id: string;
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
