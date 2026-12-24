/**
 * When snow, petals or leaves may drift by. Kept free of browser code so it can be tested on its own.
 *
 * There is no timer here: the display's one minute clock says when a minute begins, and the pieces are only on the
 * page during the minutes that have movement. The rest of the time nothing on the board is animated.
 */
export const DRIFT_EVERY_MINUTES = 5;
/** Never more pieces than this, whatever the size of the screen. */
export const DRIFT_PIECES = 10;

export interface MovementNow {
  /** The household, or this display, asked for it. */
  wanted: boolean;
  reducedMotion: boolean;
  /** The page is in a background tab, or the screen is off. */
  hidden: boolean;
  night: boolean;
  /** Offline, or showing a calendar that is out of date. */
  stale: boolean;
}
export const mayMove = (now: MovementNow): boolean => now.wanted && !now.reducedMotion && !now.hidden && !now.night && !now.stale;

/** The minute (epoch) that has movement, or 0. A preview has some every minute, so nobody has to wait to see it. */
export function driftMinute(minuteMs: number, preview: boolean): number {
  const minute = Math.floor(minuteMs / 60_000);
  return preview || minute % DRIFT_EVERY_MINUTES === 0 ? minute : 0;
}
