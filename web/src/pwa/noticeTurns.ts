/**
 * Showing a notification and reading the list of those on the screen take turns, in the app and its service worker alike:
 * Chromium can leave a notification out of its list for good when the list is read while it is being shown, and then
 * nothing can take it down later. Locks are shared by all of Homewick's pages and its worker in this browser.
 */
const NAME = 'homewick-notifications';
/** Showing is never held up for longer than this, whatever another page is doing. */
export const TURN_MS = 1_500;

export async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return work();
  let started = false;
  const run = () => {
    started = true;
    return work();
  };
  try {
    return await locks.request(NAME, { signal: AbortSignal.timeout(TURN_MS) }, run);
  } catch (err) {
    // The work's own failure is its caller's. Without a turn (none came in time, or locks do not work here) it goes ahead.
    if (started) throw err;
    return run();
  }
}
