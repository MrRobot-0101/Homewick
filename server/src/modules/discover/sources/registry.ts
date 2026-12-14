import type { SourceAdapter } from './types.js';
import { icsFeeds } from './events/icsfeeds.js';
import { skiddleFeed } from './events/skiddle-feed.js';
import { ticketmaster } from './events/ticketmaster.js';
import { OFFER_SOURCES } from './offers/index.js';
import { osmPlaces } from './places/osm.js';

/**
 * Every Discover source, in the order they run. Adding a source = one file + one line here
 * (events) or in `offers/index.ts` (offers). See `types.ts`.
 */
/*
 * Withdrawn 2026-12-12 and removed: the Skiddle Events API adapter ('skiddle'; replaced by the affiliate feeds)
 * and the Wowcher website reader ('wowcher'). Their stored listings stay in the database, hidden (core/providers).
 */
export const EVENT_SOURCES: SourceAdapter[] = [ticketmaster, skiddleFeed, icsFeeds] as SourceAdapter[];

/** Permanent places for Plan my day (0.9.0). */
export const PLACE_SOURCES: SourceAdapter[] = [osmPlaces] as SourceAdapter[];

export function allSources(): SourceAdapter[] {
  return [...EVENT_SOURCES, ...OFFER_SOURCES, ...PLACE_SOURCES];
}
