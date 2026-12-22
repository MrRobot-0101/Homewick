/// <reference lib="webworker" />
/**
 * Homewick service worker.
 *
 * - Precaches the app shell so Homewick opens instantly and offline.
 * - Keeps the last-known API answers (network first) and photo renditions
 *   (cache first) so an offline phone still shows the family's day.
 * - Shows push notifications and routes taps back into the app.
 * - Receives photos from the Android share sheet (Web Share Target).
 */
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import {
  API_CACHE,
  MEDIA_CACHE,
  LEGACY_CACHES,
  MSG_CLEAR_PRIVATE,
  MSG_NAVIGATE,
  MSG_SKIP_WAITING,
  SHARE_CACHE,
  SHARE_LANDING_PATH,
  SHARE_MODIFIED_HEADER,
  SHARE_NAME_HEADER,
  SHARE_PREFIX,
  SHARE_TARGET_PATH,
  urlBase64ToUint8Array,
  type NavigateMessage,
  type PushPayload,
} from './pwa/shared';
import { apiRequestIsCacheable, copyToKeep, copyToServe, responseIsCacheable } from './pwa/cachePolicy';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<{ url: string; revision: string | null }> };

/* ───────────────────────────── App shell ───────────────────────────── */

// A new worker waits until the page asks (see pwa/index.ts) so a running app is never swapped mid-use;
// once active it takes over open pages straight away.
clientsClaim();
self.addEventListener('message', (event) => {
  const type = (event.data as { type?: string } | null)?.type;
  if (type === MSG_SKIP_WAITING) void self.skipWaiting();
  if (type === MSG_CLEAR_PRIVATE) event.waitUntil(clearPrivateCaches());
});
// Caches made under their names from before 0.8.7 are not used any more: delete them, with what they hold.
self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all(LEGACY_CACHES.map((name) => caches.delete(name))));
});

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

registerRoute(
  ({ url, request, sameOrigin }) =>
    sameOrigin && apiRequestIsCacheable({ method: request.method, pathname: url.pathname, destination: request.destination, accept: request.headers.get('accept') }),
  new NetworkFirst({
    cacheName: API_CACHE,
    networkTimeoutSeconds: 4,
    plugins: [okOnly, markCopies, new ExpirationPlugin({ maxEntries: 200, maxAgeSeconds: 14 * 24 * 60 * 60, purgeOnQuotaError: true })],
  }),
);

// Photo thumbnails and display-size renditions never change once written. Originals are large and rarely viewed: not kept.
registerRoute(
  ({ url, request, sameOrigin }) =>
    sameOrigin && request.method === 'GET' && url.pathname.startsWith('/media/') && !url.pathname.endsWith('/original') && !request.headers.has('range'),
  new CacheFirst({
    cacheName: MEDIA_CACHE,
    plugins: [okOnly, new ExpirationPlugin({ maxEntries: 400, maxAgeSeconds: 60 * 24 * 60 * 60, purgeOnQuotaError: true })],
  }),
);

/** Cached answers belong to whoever was signed in; drop them when that changes. */
async function clearPrivateCaches(): Promise<void> {
  await Promise.all([API_CACHE, MEDIA_CACHE, SHARE_CACHE, ...LEGACY_CACHES].map((name) => caches.delete(name)));
}

registerRoute(
  ({ url, sameOrigin }) => sameOrigin && /^\/api\/auth\/(login|logout|join|setup)$/.test(url.pathname),
  async ({ request }) => {
    const response = await fetch(request);
    if (response.ok) await clearPrivateCaches().catch(() => undefined);
    return response;
  },
  'POST',
);

/* ───────────────────────────── Push notifications ───────────────────────────── */

interface NotificationData {
  url: string;
  id: string | null;
  kind: string;
}

self.addEventListener('push', (event) => {
  let payload: Partial<PushPayload> = {};
  if (event.data) {
    try {
      payload = event.data.json() as Partial<PushPayload>;
    } catch {
      payload = { body: event.data.text() };
    }
  }
  const data: NotificationData = { url: payload.url || '/', id: payload.id ?? null, kind: payload.kind ?? 'system' };
  event.waitUntil(
    self.registration.showNotification(payload.title || 'Homewick', {
      body: payload.body ?? '',
      // Full-bleed tile: Android crops the large icon to a circle, which the rounded home-screen tile does not survive well.
      icon: '/icons/notification-192.png',
      badge: '/icons/badge-96.png',
      // One system notification per Homewick notification: a re-delivery replaces rather than stacks.
      tag: data.id ? `homewick-${data.id}` : undefined,
      lang: 'en-GB',
      data,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification.data ?? {}) as Partial<NotificationData>;
  event.waitUntil(openFromNotification(data.url ?? '/', data.id ?? null));
});

async function openFromNotification(rawUrl: string, notificationId: string | null): Promise<void> {
  // Only ever open our own pages, whatever the payload says.
  let target = new URL('/', self.location.origin);
  try {
    const candidate = new URL(rawUrl, self.location.origin);
    if (candidate.origin === self.location.origin) target = candidate;
  } catch {
    /* keep the home page */
  }
  const path = target.pathname + target.search + target.hash;

  const markRead = notificationId
    ? fetch('/api/notifications/read', {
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
    // The page routes in place (no reload, nothing half-typed is lost).
    const message: NavigateMessage = { type: MSG_NAVIGATE, url: path, notificationId };
    client.postMessage(message);
  } else {
    await self.clients.openWindow(target.href);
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
    // The OS share sheet sends no site context; a form posted from a web page does. Ignore those.
    const site = request.headers.get('sec-fetch-site');
    if (site === 'cross-site' || site === 'same-site') return Response.redirect(SHARE_LANDING_PATH.split('?')[0], 303);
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
