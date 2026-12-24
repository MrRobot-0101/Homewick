/**
 * When snow, petals or leaves may drift by. Kept free of browser code so it can be tested on its own.
 *
 * There is no timer here: the display's one minute clock says when a minute begins, and the pieces are only on the
 * page during the minutes that have movement. The rest of the time nothing on the board is animated.
 */
export const DRIFT_EVERY_MINUTES = 5;
/** Never more pieces than this, whatever the size of the screen. */
export const DRIFT_PIECES = 10;
/**
 * How often the pieces move on, a second. A browser redraws the board for every move, and by itself would do that 60
 * times a second, which a small computer notices. At this speed a step is a pixel or two.
 */
export const DRIFT_STEPS_A_SECOND = 15;

/**
 * When each piece starts, how long it takes and where it falls. Spread by hand-picked steps rather than at random, so
 * every screen and every screenshot looks the same. Whole seconds, and an even number of them for the two halves of the
 * fall, so that all the pieces step at the same moments and share one redraw. All are gone within 50 seconds.
 */
export const DRIFT = Array.from({ length: DRIFT_PIECES }, (_, i) => {
  const seconds = 26 + ((i * 7) % 5) * 2;
  return { left: (i * 37 + 6) % 98, size: 0.7 + ((i * 3) % 4) * 0.2, delay: (i * 23) % 10, seconds, stepsEachHalf: (seconds / 2) * DRIFT_STEPS_A_SECOND };
});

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
