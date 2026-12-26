import { expect, type BrowserContext, type CDPSession, type Page } from '@playwright/test';
import type { TestServer } from './server.ts';

/** A notification as the browser holds it, read in the service worker with registration.getNotifications(). */
export interface OnScreen {
  title: string;
  body: string;
  tag: string;
  silent: boolean | null;
  actions: { action: string; title: string }[];
  data: { id?: string; actions?: string[]; settled?: boolean; url?: string };
}

/** What the server sends to a phone for one stored notification (server/src/modules/notifications/service.ts). */
export interface Payload {
  title: string;
  body: string;
  url: string;
  kind: string;
  id: string;
  actions?: string[];
  clear?: string[];
  clearOnly?: true;
  unread?: number;
}

/** What the server stored for the signed-in person, as GET /api/notifications gives it. */
export interface Stored {
  id: string;
  kind: string;
  title: string;
  body: string;
  url: string;
  read: boolean;
  actions?: string[];
  outcome?: string;
  doneBy?: string;
}

export const storedNotifications = async (page: Page): Promise<Stored[]> => (await page.request.get('/api/notifications')).json();

/** The push message the server would have sent for this stored notification. Nothing in it is invented by the test. */
export function payloadFor(row: Stored, unread = 1): Payload {
  return { title: row.title, body: row.body, url: row.url, kind: row.kind, id: row.id, ...(row.actions?.length ? { actions: row.actions } : {}), unread };
}

/** The same shape the server uses to take notifications down (clearPayload in the same file). */
export const clearingPayload = (row: Stored, unread: number): Payload => ({
  title: row.outcome === 'done' ? 'Done' : 'No longer needed',
  body: row.title,
  url: row.url,
  kind: row.kind,
  id: row.id,
  clear: [row.id],
  clearOnly: true,
  unread,
});

/** The parts of the worker's own scope used below (the test project is not compiled with the worker types). */
interface WorkerScope {
  registration: { getNotifications(): Promise<{ title: string; body: string; tag: string; silent: boolean | null; data: { id?: string } | null; actions?: { action: string; title: string }[] }[]> };
  dispatchEvent(event: unknown): boolean;
  /** How many pushes the worker has finished with (counted from the first one delivered here). */
  pushesHandled?: number;
}
declare const PushEvent: { prototype: { waitUntil(work: Promise<unknown>): void } };
declare const NotificationEvent: new (type: string, init: { notification: unknown; action: string }) => unknown;

export interface PushDevice {
  /** Sends one push message to the service worker, as the browser would hand it over, and waits until the worker has finished with it. */
  deliver(payload: Payload): Promise<void>;
  /** What is on screen now, newest last. */
  onScreen(): Promise<OnScreen[]>;
  /** Runs the worker's own click handler as if the person pressed `action` ('' for a tap) on the notification with this id. */
  press(id: string, action: string): Promise<void>;
}

/**
 * Real push without a push service: the page is signed in and has registered the real service worker; messages are handed to
 * it with the DevTools protocol (ServiceWorker.deliverPushMessage), and what it showed is read back from the worker with
 * registration.getNotifications(). pushManager.subscribe is never called, because it needs the browser maker's server.
 */
export async function pushDevice(context: BrowserContext, page: Page, server: TestServer): Promise<PushDevice> {
  const cdp: CDPSession = await context.newCDPSession(page);
  let registrationId = '';
  cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    const mine = registrations.find((r: { scopeURL: string }) => r.scopeURL.startsWith(server.url));
    if (mine) registrationId = mine.registrationId;
  });
  await cdp.send('ServiceWorker.enable');
  // The app registers the worker once it has loaded; wait until it is the active one.
  await page.evaluate(async () => void (await navigator.serviceWorker.ready));
  await expect.poll(() => registrationId, { message: 'the service worker was never registered' }).not.toBe('');

  const worker = async () => {
    await expect.poll(() => context.serviceWorkers().length).toBeGreaterThan(0);
    return context.serviceWorkers().at(-1)!;
  };
  // A worker the browser has stopped (they idle out) is woken by the next push; a handle to the old one then fails once.
  const inWorker = async <T>(fn: (arg: unknown) => T | Promise<T>, arg?: unknown): Promise<T> => {
    let last: unknown;
    for (let i = 0; i < 20; i++) {
      try {
        return (await (await worker()).evaluate(fn as never, arg as never)) as T;
      } catch (err) {
        last = err;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    throw last;
  };

  // Chromium can drop a notification when the list is read while it is being shown, so nothing is read until the worker's
  // own work on the push (what it hands to waitUntil) has finished.
  const countPushes = (): number => {
    const scope = self as unknown as WorkerScope;
    if (scope.pushesHandled === undefined) {
      scope.pushesHandled = 0;
      const waitUntil = PushEvent.prototype.waitUntil;
      PushEvent.prototype.waitUntil = function (work) {
        waitUntil.call(this, work);
        const done = () => void (scope.pushesHandled! += 1);
        void work.then(done, done);
      };
    }
    return scope.pushesHandled;
  };

  return {
    async deliver(payload) {
      const before = await inWorker(countPushes);
      await cdp.send('ServiceWorker.deliverPushMessage', { origin: server.url, registrationId, data: JSON.stringify(payload) });
      await expect.poll(() => inWorker(countPushes), { message: 'the service worker never finished with the push' }).toBeGreaterThan(before);
    },
    async onScreen() {
      return inWorker(
        async () => {
          const list = await (self as unknown as WorkerScope).registration.getNotifications();
          return list.map((n) => ({
            title: n.title,
            body: n.body,
            tag: n.tag,
            silent: n.silent,
            actions: (n.actions ?? []).map((a) => ({ action: a.action, title: a.title })),
            data: n.data ?? {},
          }));
        },
      );
    },
    async press(id, action) {
      await inWorker(
        async (arg) => {
          const { id, action } = arg as { id: string; action: string };
          const scope = self as unknown as WorkerScope;
          const note = (await scope.registration.getNotifications()).find((n) => n.data?.id === id);
          if (!note) throw new Error(`No notification ${id} on screen to press`);
          // A real NotificationEvent, handed to the worker's own listener. The browser refuses waitUntil on an event it did not
          // start, which only shows up as an error in the worker: the handler's work has begun by then.
          scope.dispatchEvent(new NotificationEvent('notificationclick', { notification: note, action }));
        },
        { id, action },
      );
    },
  };
}
