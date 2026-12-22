/**
 * What a paired display does during its night hours: which panels stay up, and how often it checks the server.
 * Kept free of browser code so it can be tested on its own.
 */
import type { DisplayPanel } from '@homewick/shared';

const MIN = 60_000;

/** While the live connection is up, every change arrives through it and a check is only a safety net. */
export const LIVE_CHECK_MS = 5 * MIN;
export const NIGHT_CHECK_MS = 30 * MIN;

/**
 * How long to wait before asking again for something that should be at most `ms` old. `live`: the live connection is
 * up. `unseen`: nothing on screen uses it at the moment. `retry`: the last answer was missing or an old copy.
 */
export function checkEvery(ms: number, now: { live: boolean; night: boolean; unseen?: boolean; retry?: boolean }): number {
  if (now.unseen) return Math.max(ms, NIGHT_CHECK_MS);
  if (!now.live || now.retry) return ms;
  return Math.max(ms, now.night ? NIGHT_CHECK_MS : LIVE_CHECK_MS);
}

/** How long the calendar may go unread before the board marks it: longer at night, when it is read less often. */
export const calendarOverdue = (unreadMs: number, night: boolean): boolean => unreadMs >= 10 * MIN + (night ? NIGHT_CHECK_MS : 0);

/** Panels that are taken down at night: they only move and load pictures. */
const DAYTIME_ONLY = new Set<DisplayPanel>(['photos', 'suggestions']);

/**
 * The panels to show now, from those that have something to show. During the night hours (`quiet`) the slideshow and
 * the ideas come down. With the night clock (`resting`) only the clock stays, and the bins while they need putting out.
 */
export function panelsForNow(panels: DisplayPanel[], now: { quiet: boolean; resting: boolean; binsUrgent: boolean }): DisplayPanel[] {
  if (now.resting) return now.binsUrgent && panels.includes('bins') ? ['clock', 'bins'] : ['clock'];
  if (!now.quiet) return panels;
  const left = panels.filter((p) => !DAYTIME_ONLY.has(p));
  return left.length ? left : ['clock'];
}
