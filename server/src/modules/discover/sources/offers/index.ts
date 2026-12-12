import type { SourceAdapter } from '../types.js';
import { awin } from './awin.js';

/**
 * Offer sources (owned by the offers work). Add one line per adapter; each adapter has `kind: 'offers'`.
 * The offers ingest is registered with `runner.setIngest('offers', ingest, storedCount)` in `offers/routes.ts`.
 *
 * Only licensed feeds belong here (core/providers): the Awin product feeds of advertisers the operator has been
 * approved for. Not here, and why: Wowcher (website reading withdrawn 2026-12-12: its terms allow personal,
 * non-commercial extracts only), Groupon (terms forbid robots), member-only sites (sign-in only), attraction
 * websites (no licence). Those offers come in by email, by hand, or as a shared link saved as typed.
 */
export const OFFER_SOURCES: SourceAdapter[] = [awin];
