/// <reference lib="webworker" />
/**
 * Homewick service worker.
 *
 * - Precaches the app shell so Homewick opens instantly and offline.
 * - Keeps the last-known API answers and photo renditions (both network first, so who may see what is checked
 *   whenever there is a connection) so an offline phone still shows the family's day.
 * - Shows push notifications and routes taps back into the app.
 * - Receives photos from the Android share sheet (Web Share Target).
 */
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NetworkFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import {
  API_CACHE,
  MEDIA_CACHE,
  LEGACY_CACHES,
  MSG_CLEAR_PRIVATE,
  MSG_NAVIGATE,
  MSG_OWN_CLOSE,
  MSG_SKIP_WAITING,
  SHARE_CACHE,
  SHARE_LANDING_PATH,
  SHARE_MODIFIED_HEADER,
  SHARE_NAME_HEADER,
  SHARE_PREFIX,
  SHARE_TARGET_PATH,
  WAIT_FOR_SERVER_HEADER,
  urlBase64ToUint8Array,
  type NavigateMessage,
} from './pwa/shared';
import { answerEndsCopy, apiRequestIsCacheable, copyToKeep, copyToServe, endsAtUpdate, responseIsCacheable } from './pwa/cachePolicy';
import { reconcileAlbumCopies } from './pwa/albumCopies';
import { inTurn } from './pwa/noticeTurns';

import {
  ACT_TIMEOUT_MS,
  ActionGuard,
  CLOSED_PATH,
  OwnClosures,
  READ_PATH,
  WHO_PATH,
  WHO_TIMEOUT_MS,
  closeEverything,
  closedByHand,
  handleClick,
  handlePush,
  isNoticeId,
  maxActionsFrom,
  noticeIdOf,
  resolveTarget,
  withNotificationParam,
  type ClickPorts,
  type PushPorts,
  type ShownNotice,
} from './pwa/notices';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<{ url: string; revision: string | null }> };

/* ───────────────────────────── App shell ───────────────────────────── */

/**
 * A page asks for the new version just as it is opening something, so with requests on their way to the old worker. If one
 * of them reaches the old worker while the browser is stopping it, Chrome before 161 starts it again and forgets that it
 * was to stop: the new worker is then held back for half a minute or more, up to five minutes
 * (https://crrev.com/c/8827133). Asking again does not help, so let those requests go by first. Requests that go on for longer
 * can still meet it; the page then moves when the browser lets go.
 */
const TAKE_OVER_AFTER_MS = 1000;

// A new worker waits until the page asks (see pwa/index.ts) so a running app is never swapped mid-use;
// once active it takes over open pages straight away.
clientsClaim();
self.addEventListener('message', (event) => {
  const type = (event.data as { type?: string } | null)?.type;
  if (type === MSG_SKIP_WAITING) event.waitUntil(new Promise((done) => setTimeout(done, TAKE_OVER_AFTER_MS)).then(() => self.skipWaiting()));
  if (type === MSG_CLEAR_PRIVATE) {
    event.waitUntil(clearPrivateCaches());
    // What is still on the lock screen was for whoever has just gone.
    if ((event.data as { notifications?: unknown }).notifications === true) event.waitUntil(sweepNotifications());
  }
  // The page is about to take these down itself: do not report them as swept away by hand.
  if (type === MSG_OWN_CLOSE) {
    const ids = (event.data as { ids?: unknown }).ids;
    if (Array.isArray(ids)) for (const id of ids) if (isNoticeId(id)) ownClosures.mark(id);
  }
});
// Caches made under their names from before 0.8.7 are not used any more: delete them, with what they hold.
// So are kept copies of addresses that are not kept, and the kept notification list.
self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([...LEGACY_CACHES.map((name) => caches.delete(name)), dropNoLongerKept()]));
});

async function dropNoLongerKept(): Promise<void> {
  const cache = await caches.open(API_CACHE);
  for (const request of await cache.keys()) {
    if (endsAtUpdate(new URL(request.url).pathname)) await cache.delete(request);
  }
}

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// Single-page app: every in-app address is served the cached shell — but never the API,
// media, or calendar-feed paths, which must always reach the server.
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    denylist: [/^\/api\//, /^\/media\//, /^\/ical\//],
  }),
);

/* ───────────────────────────── Runtime caching ───────────────────────────── */

/** Only real, complete answers that are not marked no-store or as a download are worth keeping. */
const okOnly = {
  cacheWillUpdate: async ({ response }: { response: Response }) => (responseIsCacheable(response.status, response.headers) ? response : null),
};

/** Marks answers that come from the cache with when they were saved, so the page can tell them from the server's. */
const markCopies = {
  cacheWillUpdate: async ({ response }: { response: Response }) => copyToKeep(response, Date.now()),
  cachedResponseWillBeUsed: async ({ cachedResponse }: { cachedResponse?: Response }) => (cachedResponse ? copyToServe(cachedResponse) : null),
};

/** Goes up each time what was kept is cleared: an answer asked for before that belongs to the person before. */
let generation = 0;

const sameSession = {
  handlerWillStart: async ({ state }: { state?: Record<string, unknown> }) => {
    if (state) state.generation = generation;
  },
  cacheWillUpdate: async ({ response, state }: { response: Response; state?: Record<string, unknown> }) => (state?.generation === generation ? response : null),
  // Cleared while it was being written.
  cacheDidUpdate: async ({ cacheName, request, state }: { cacheName: string; request: Request; state?: Record<string, unknown> }) => {
    if (state?.generation !== generation) await (await caches.open(cacheName)).delete(request);
  },
};

/** Before an API answer is kept: drop the copies it shows must go. */
const tidyCopies = {
  fetchDidSucceed: async ({ request, response }: { request: Request; response: Response }) => {
    try {
      const answers = await caches.open(API_CACHE);
      await reconcileAlbumCopies(request.url, response.clone(), answers, {
        delete: async (url) => (await caches.open(MEDIA_CACHE)).delete(url),
        clear: () => caches.delete(MEDIA_CACHE),
      });
      if (await answerEndsCopy(response)) await answers.delete(request.url);
    } catch {
      /* storage unavailable: the answer still goes to the page */
    }
    return response;
  },
};

/** A photo refused (made private, deleted, signed out) goes from the device; a server in trouble counts as no connection. */
const checkedPhotos = {
  fetchDidSucceed: async ({ request, response }: { request: Request; response: Response }) => {
    if (response.status >= 500) throw new Error('The server is not answering');
    if (await answerEndsCopy(response)) await (await caches.open(MEDIA_CACHE)).delete(request.url).catch(() => false);
    return response;
  },
};

const apiRead = ({ url, request, sameOrigin }: { url: URL; request: Request; sameOrigin: boolean }): boolean =>
  sameOrigin && apiRequestIsCacheable({ method: request.method, pathname: url.pathname, destination: request.destination, accept: request.headers.get('accept') });
const apiPlugins = [tidyCopies, sameSession, okOnly, markCopies, new ExpirationPlugin({ maxEntries: 200, maxAgeSeconds: 14 * 24 * 60 * 60, purgeOnQuotaError: true })];

// The page knows the kept copy is out of date (see lib/api): the server is given longer before the copy is used.
registerRoute((args) => apiRead(args) && args.request.headers.has(WAIT_FOR_SERVER_HEADER), new NetworkFirst({ cacheName: API_CACHE, networkTimeoutSeconds: 12, plugins: apiPlugins }));
registerRoute(apiRead, new NetworkFirst({ cacheName: API_CACHE, networkTimeoutSeconds: 4, plugins: apiPlugins }));

// Photo thumbnails and display-size renditions never change once written, but who may see them can, so the server is
// asked first (the browser's own cache answers while the server lets it) and the copy is for when there is no
// connection. Originals are large and rarely viewed: not kept.
registerRoute(
  ({ url, request, sameOrigin }) =>
    sameOrigin && request.method === 'GET' && url.pathname.startsWith('/media/') && !url.pathname.endsWith('/original') && !request.headers.has('range'),
  new NetworkFirst({
    cacheName: MEDIA_CACHE,
    networkTimeoutSeconds: 4,
    plugins: [checkedPhotos, sameSession, okOnly, new ExpirationPlugin({ maxEntries: 400, maxAgeSeconds: 60 * 24 * 60 * 60, purgeOnQuotaError: true })],
  }),
);

/** Cached answers belong to whoever was signed in; drop them when that changes. */
async function clearPrivateCaches(): Promise<void> {
  generation++;
  await Promise.all([API_CACHE, MEDIA_CACHE, SHARE_CACHE, ...LEGACY_CACHES].map((name) => caches.delete(name)));
}

/** Goes up each time everything shown is taken down: what was on its way to the screen before then stays off it. */
let swept = 0;

function sweepNotifications(): Promise<void> {
  swept++;
  return closeEverything(pushPorts);
}

registerRoute(
  ({ url, sameOrigin }) => sameOrigin && /^\/api\/auth\/(login|logout|join|setup|device\/start-ticket)$/.test(url.pathname),
  async ({ request }) => {
    const response = await fetch(request);
    if (response.ok) {
      await clearPrivateCaches().catch(() => undefined);
      // What is on the lock screen was meant for whoever used this browser before.
      await sweepNotifications().catch(() => undefined);
    }
    return response;
  },
  'POST',
);

/* ───────────────────────────── Push notifications ───────────────────────────── */

const ownClosures = new OwnClosures();

/** A notification the browser holds, as the logic in pwa/notices.ts sees it. Closing it is remembered as ours. */
function wrap(n: Notification): ShownNotice {
  return {
    tag: n.tag,
    data: n.data,
    close: () => {
      ownClosures.mark(noticeIdOf(n));
      n.close();
    },
  };
}

const supportsNotifications = typeof Notification !== 'undefined';
const maxActions = (): number => maxActionsFrom(supportsNotifications ? (Notification as unknown as { maxActions?: number }).maxActions : undefined, supportsNotifications);

const pushPorts: PushPorts = {
  get maxActions() {
    return maxActions();
  },
  show: (title, options) => inTurn(() => self.registration.showNotification(title, options as NotificationOptions)),
  list: async () => (await inTurn(() => self.registration.getNotifications())).map(wrap),
  windowVisible: async () => (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).some((c) => c.visibilityState === 'visible'),
  setBadge: async (count) => {
    const nav = self.navigator as WorkerNavigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (count > 0) await nav.setAppBadge?.(count);
    else await nav.clearAppBadge?.();
  },
  whoIsHere: async () => {
    const res = await fetch(WHO_PATH, { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(WHO_TIMEOUT_MS) });
    // Only Homewick's own answer counts: a proxy's page or error says nothing about who is signed in.
    if (!res.ok) return undefined;
    const answer = (await res.json()) as { who?: unknown };
    return answer.who === null || typeof answer.who === 'string' ? answer.who : undefined;
  },
  sweeps: () => swept,
  sessionGone: async () => {
    await clearPrivateCaches().catch(() => undefined);
    await sweepNotifications();
  },
};

self.addEventListener('push', (event) => {
  let raw: unknown = {};
  if (event.data) {
    try {
      raw = event.data.json();
    } catch {
      raw = { body: event.data.text() };
    }
  }
  event.waitUntil(handlePush(raw, pushPorts));
});

const actionGuard = new ActionGuard();

self.addEventListener('notificationclick', (event) => {
  const note = event.notification;
  const since = swept;
  const ports: ClickPorts = {
    maxActions: maxActions(),
    post: async (path, body) => {
      const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ACT_TIMEOUT_MS) });
      const answer = (await res.json().catch(() => null)) as { error?: unknown; notification?: { outcome?: unknown } } | null;
      const word = (v: unknown) => (typeof v === 'string' ? v : null);
      return { status: res.status, code: word(answer?.error), outcome: word(answer?.notification?.outcome) };
    },
    close: () => {
      ownClosures.mark(noticeIdOf(note));
      note.close();
    },
    // Not after everything has been taken down (someone signed out while the press was on its way).
    show: async (title, options) => {
      if (swept === since) await inTurn(() => self.registration.showNotification(title, options as NotificationOptions));
    },
    open: openFromNotification,
  };
  event.waitUntil(handleClick({ action: event.action, title: note.title, data: note.data }, ports, actionGuard));
});

// Swept away by hand: tell the server, so it does not chase it on this device. Best effort.
self.addEventListener('notificationclose', (event) => {
  const id = closedByHand(event.notification.data, ownClosures);
  if (!id) return;
  event.waitUntil(
    fetch(CLOSED_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [id] }) }).catch(() => undefined),
  );
});

async function openFromNotification(rawUrl: string, notificationId: string | null): Promise<void> {
  const { path, href } = resolveTarget(rawUrl, self.location.origin);

  const markRead = notificationId
    ? fetch(READ_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [notificationId] }),
      }).catch(() => undefined)
    : Promise.resolve(undefined);

  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const existing = windows.find((c) => c.focused) ?? windows.find((c) => c.visibilityState === 'visible') ?? windows[0];
  if (existing) {
    let client: WindowClient = existing;
    try {
      client = (await existing.focus()) ?? existing;
    } catch {
      /* focusing can be refused; still tell the page where to go */
    }
    // The page routes in place (no reload, nothing half-typed is lost). The id lets it show the notification's buttons.
    const message: NavigateMessage = { type: MSG_NAVIGATE, url: path, notificationId };
    client.postMessage(message);
  } else {
    // A new window has no one to message: the id travels in the address, and the page takes it out again.
    await self.clients.openWindow(withNotificationParam(href, notificationId));
  }
  await markRead;
}

// The browser replaced this device's push subscription: tell the server about the new one.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const old = event.oldSubscription;
        let next = event.newSubscription ?? (await self.registration.pushManager.getSubscription());
        if (!next) {
          const res = await fetch('/api/push/key', { credentials: 'same-origin' });
          if (!res.ok) return;
          const { publicKey } = (await res.json()) as { publicKey: string };
          next = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
        }
        await fetch('/api/push/subscriptions', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subscription: next.toJSON() }),
        });
        if (old && old.endpoint !== next.endpoint) {
          await fetch('/api/push/subscriptions', {
            method: 'DELETE',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ endpoint: old.endpoint }),
          });
        }
      } catch {
        /* The app re-syncs the subscription next time it is opened. */
      }
    })(),
  );
});

/* ───────────────────────────── Web Share Target ───────────────────────────── */

// Android's share sheet POSTs the chosen photos here. They are parked in a cache
// and the app is opened on the photos page, which collects them (pwa/takeSharedFiles).
registerRoute(
  ({ url, sameOrigin }) => sameOrigin && url.pathname === SHARE_TARGET_PATH,
  async ({ request }) => {
    // The OS share sheet sends no site context and no referring page. A post from another site is not taken.
    const site = request.headers.get('sec-fetch-site');
    const fromElsewhere = /^https?:/i.test(request.referrer) && new URL(request.referrer).origin !== self.location.origin;
    if (site === 'cross-site' || site === 'same-site' || fromElsewhere) return Response.redirect(SHARE_LANDING_PATH.split('?')[0], 303);
    try {
      const form = await request.formData();
      const files = form.getAll('photos').filter((v): v is File => v instanceof File && v.size > 0 && v.type.startsWith('image/'));
      await caches.delete(SHARE_CACHE); // an older, never-collected share must not resurface
      if (files.length) {
        const cache = await caches.open(SHARE_CACHE);
        const batch = Date.now();
        await Promise.all(
          files.map((file, i) =>
            cache.put(
              `${SHARE_PREFIX}${batch}-${String(i).padStart(4, '0')}`,
              new Response(file, {
                headers: {
                  'Content-Type': file.type || 'application/octet-stream',
                  'Content-Length': String(file.size),
                  [SHARE_NAME_HEADER]: encodeURIComponent(file.name || `shared-${i + 1}`),
                  [SHARE_MODIFIED_HEADER]: String(file.lastModified || batch),
                },
              }),
            ),
          ),
        );
      }
    } catch {
      /* Nothing usable was shared; still land on the photos page. */
    }
    return Response.redirect(SHARE_LANDING_PATH, 303);
  },
  'POST',
);
