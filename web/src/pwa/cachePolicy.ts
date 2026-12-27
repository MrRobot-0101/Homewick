/**
 * What the service worker may keep for offline use. Kept free of worker globals so it can be tested on its own.
 */
import { SAVED_AT_HEADER } from './shared';

/**
 * Never kept: live streams, anything about who is signed in, attached files (large, and often private
 * paperwork), downloads, secret feed addresses, and the admin and security areas.
 *
 * Nor the most private reads, which must not sit in a browser's storage on a phone that may be lost or shared:
 * medicines (health), what was said to Ember and what it remembers, and where people and their saved places are.
 * That includes the reads that gather from those areas: search, Recently deleted, address and area searches, and
 * the smart home, which says who is in. Those pages need a connection. Whether Ember is switched on, and a person's own Ember and sharing switches,
 * ARE kept (`/api/assistant/status`, `/api/assistant/prefs`, `/api/location/prefs`): they hold no conversation and
 * no position, and the app needs them to draw itself offline.
 *
 * Answers only an admin may read are not kept, nor the activity log (sign-ins, devices, who logged a dose), nor the
 * reminders still to come (the Android app must know whether the server still lists them for whoever is signed in).
 *
 * The household's settings and its edition (`/api/settings`, `/api/licence`) ARE kept: every screen and the wall
 * display need them to work offline, and the server never puts a key or a token in either.
 */
export const API_NEVER_CACHED: RegExp[] = [
  /^\/api\/stream(\/|$)/,
  /^\/api\/auth\//,
  /^\/api\/assistant\/(?!(status|prefs)$)/,
  /^\/api\/push\//,
  // One notification, for the bar shown when it is tapped: it says whether it has been dealt with, so it is never out of date.
  /^\/api\/notifications\/item\//,
  /^\/api\/health$/,
  /^\/api\/attachments\/[^/]+\/(file|thumb)$/,
  /^\/api\/medicines(\/|$)/,
  /^\/api\/location(\/(?!prefs$)|$)/,
  /^\/api\/(places|place-reminders)(\/|$)/,
  /^\/api\/(search|trash|geocode)(\/|$)/,
  /^\/api\/smarthome(\/(?!status$)|$)/,
  /^\/api\/discover\/planner\/areas$/,
  // The providers of these places limit how long they may be kept, and the server drops them then.
  /^\/api\/discover\/places(\/|$)/,
  /^\/api\/admin(\/|$)/,
  /^\/api\/activity(\/|$)/,
  // Admins only, and it lists the household's own feed addresses, which may hold a private token.
  /^\/api\/integrations(\/(?!credits$)|$)/,
  /^\/api\/notifications\/upcoming$/,
  /^\/api\/(storage|onboarding)(\/|$)/,
  /^\/api\/discover\/(admin|regional)(\/|$)/,
  /^\/api\/discover\/planner\/children(\/|$)/,
  /^\/api\/licence\/./,
  /^\/api\/security(\/|$)/,
  /^\/api\/calendar\/(export|feeds)(\/|$)/,
  /^\/api\/discover\/feeds(\/|$)/,
  /^\/api\/display\/(links|pair)/,
  /^\/api\/[^?]*\/(export|download|backup|backups)(\/|$)/,
];

export interface CacheableRequest {
  method: string;
  pathname: string;
  /** `request.destination`: '' for fetch and XHR reads, anything else for navigations, downloads, images and so on. */
  destination: string;
  accept?: string | null;
}

/** Whether a same-origin API read may be answered from, and saved to, the offline cache. */
export function apiRequestIsCacheable(req: CacheableRequest): boolean {
  return (
    req.method === 'GET' &&
    req.destination === '' &&
    req.pathname.startsWith('/api/') &&
    !API_NEVER_CACHED.some((re) => re.test(req.pathname)) &&
    !(req.accept ?? '').includes('text/event-stream')
  );
}

/** Whether a response may be stored: complete, and not marked no-store or as a file to save. */
export function responseIsCacheable(status: number, headers: { get(name: string): string | null }): boolean {
  if (status !== 200) return false;
  const cacheControl = (headers.get('cache-control') ?? '').toLowerCase();
  if (/(^|[\s,])(no-store)([\s,=]|$)/.test(cacheControl)) return false;
  if (/attachment/i.test(headers.get('content-disposition') ?? '')) return false;
  return true;
}

/** The form of every error Homewick answers with. */
export function isOwnError(body: unknown): boolean {
  const { error, message } = (body ?? {}) as { error?: unknown; message?: unknown };
  return typeof error === 'string' && typeof message === 'string';
}

const isJson = (headers: { get(name: string): string | null }): boolean => /^application\/json\b/i.test(headers.get('content-type') ?? '');

/**
 * Homewick's own refusal (signed out, no longer theirs, gone). A page from a proxy in front of it, which may answer
 * while the server is restarting, says nothing about what may be seen.
 */
export async function isOwnRefusal(response: Response): Promise<boolean> {
  if (![401, 403, 404].includes(response.status) || !isJson(response.headers)) return false;
  return isOwnError(await response.clone().json().catch(() => null));
}

/**
 * An answer that means any copy kept of this address must go: Homewick refused it, or says this one holds something
 * that is never to be kept.
 */
export async function answerEndsCopy(response: Response): Promise<boolean> {
  if (response.status === 200) return isJson(response.headers) && /(^|[\s,])no-store([\s,=]|$)/.test((response.headers.get('cache-control') ?? '').toLowerCase());
  return isOwnRefusal(response);
}

/**
 * A kept copy that goes when a new version takes over: its address is not one that is kept, or it is the notification
 * list, which is kept again from the next answer that allows it.
 */
export const endsAtUpdate = (pathname: string): boolean => pathname === '/api/notifications' || !apiRequestIsCacheable({ method: 'GET', pathname, destination: '' });

const withSavedAt = (response: Response, at: string): Response => {
  const headers = new Headers(response.headers);
  headers.set(SAVED_AT_HEADER, at);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

/** The copy of an answer to keep: the same answer, marked with when it was saved. */
export const copyToKeep = (response: Response, now: number): Response => withSavedAt(response, String(now));

/** A kept copy, ready to hand to the page. One saved before copies were marked goes by the server's own date. */
export function copyToServe(copy: Response): Response {
  if (copy.headers.has(SAVED_AT_HEADER)) return copy;
  return withSavedAt(copy, String(Date.parse(copy.headers.get('date') ?? '') || 0));
}
