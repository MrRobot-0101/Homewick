/**
 * Keeps what is on this device's screen in step with Homewick: asks the server which of the notifications still showing
 * have been dealt with, read or replaced, and takes those (and any quiet "done" notes) down. Harmless where it does not work:
 * an iPhone's close may do nothing, a wall display may be refused (403), and without a service worker there is nothing to look at.
 */
import type { NotificationsShowingInput, NotificationsShowingResult } from '@homewick/shared';
import { api } from '../lib/api';
import { MSG_OWN_CLOSE } from './shared';
import { inTurn } from './noticeTurns';
import { SHOWING_PATH, chooseToClose, noticeIdOf, planShowing } from './notices';

let running: Promise<void> | null = null;
let again = false;

async function syncNow(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg || typeof reg.getNotifications !== 'function') return;
  const shown = await inTurn(() => reg.getNotifications());
  const plan = planShowing(shown);
  // Nothing of ours on the screen: no request.
  if (!plan.ids.length && !plan.settled.length) return;
  let close: unknown = [];
  if (plan.ids.length) {
    try {
      const input: NotificationsShowingInput = { ids: plan.ids };
      close = ((await api.post<NotificationsShowingResult>(SHOWING_PATH, input)) ?? { close: [] }).close;
    } catch {
      // Offline, signed out, or a display that may not ask: leave the screen as it is, but still tidy the quiet notes.
      close = [];
    }
  }
  const down = chooseToClose(plan, close);
  if (!down.length) return;
  // Tell the worker these are ours, so it does not report them as swept away by hand.
  const ids = down.map((n) => noticeIdOf(n)).filter((id): id is string => id !== null);
  if (ids.length) reg.active?.postMessage({ type: MSG_OWN_CLOSE, ids });
  for (const n of down) {
    try {
      n.close();
    } catch {
      /* the platform may not let a page close it */
    }
  }
}

/** Runs one at a time; a request made while one is running makes it go round once more. */
export function syncScreen(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        await syncNow().catch(() => undefined);
      } while (again);
    } finally {
      running = null;
    }
  })();
  return running;
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** For the "notifications" topic, which can arrive in bursts. */
export function syncScreenSoon(delayMs = 500): void {
  clearTimeout(timer);
  timer = setTimeout(() => void syncScreen(), delayMs);
}
