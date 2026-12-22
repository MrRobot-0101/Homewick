/** How often in a row this tab has reloaded because the app's own script did not arrive (see ./index.ts). */
export const START_TRIES_KEY = 'homewick-start-tries';

/** The app is running: the next failure starts counting afresh. */
export function noteStarted(): void {
  try {
    sessionStorage.removeItem(START_TRIES_KEY);
  } catch {
    /* no storage, so nothing was counted */
  }
}
