import type { SourceAdapter } from './types.js';
import { icsFeeds } from './events/icsfeeds.js';
import { skiddle } from './events/skiddle.js';
import { ticketmaster } from './events/ticketmaster.js';
import { OFFER_SOURCES } from './offers/index.js';

/**
 * Every Discover source, in the order they run. Adding a source = one file + one line here
 * (events) or in `offers/index.ts` (offers). See `types.ts`.
 */
export const EVENT_SOURCES: SourceAdapter[] = [ticketmaster, skiddle, icsFeeds] as SourceAdapter[];

export function allSources(): SourceAdapter[] {
  return [...EVENT_SOURCES, ...OFFER_SOURCES];
}
