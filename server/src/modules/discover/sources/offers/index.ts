import type { SourceAdapter } from '../types.js';
import { wowcherAdapter } from './wowcher.js';

/**
 * Offer sources (owned by the offers work). Add one line per adapter; each adapter has `kind: 'offers'`.
 * The offers ingest is registered with `runner.setIngest('offers', ingest, storedCount)` in `offers/routes.ts`.
 *
 * Not here, and why (see the research notes in each adapter's `terms`): Groupon (terms forbid robots and the site
 * challenges automated requests), member-only sites (sign-in only), attraction websites (hosts not approved).
 * Those offers come in by email or link import.
 */
export const OFFER_SOURCES: SourceAdapter[] = [wowcherAdapter];
