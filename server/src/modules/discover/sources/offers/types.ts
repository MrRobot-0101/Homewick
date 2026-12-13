/**
 * The offers item: one offer as an offers source describes it (`SourceAdapter<SourcedOffer>`, `kind: 'offers'`).
 * Leave a field out when the source does not state it. Prices are what the provider says; the genuine-saving
 * check (offers/saving.ts) decides separately whether a saving is confirmed.
 */
import type { IsoDate, OfferKind } from '@homewick/shared';
import type { SourceAdapter } from '../types.js';

export interface SourcedOffer {
  /** Stable id within the source (their deal id, or the page URL). */
  sourceOfferId: string;
  title: string;
  description?: string | null;
  /** Who is offering it ("Wowcher", "a discount club"). */
  provider: string;
  /** Booking or redemption link on the provider's own site. */
  url: string;
  /** Only when the source's terms allow showing it. */
  imageUrl?: string | null;
  /** Kinds the source states outright; keyword rules add the rest. */
  kinds?: OfferKind[];
  /** The source's own labels (category, type) for the keyword rules. */
  tags?: string[];
  /** The provider's own "was" / standard price. */
  standardPrice?: number | null;
  discountedPrice?: number | null;
  currency?: string | null;
  /** As the provider states it, when it gives no prices to work it out from. */
  percentSaved?: number | null;
  pricePer?: 'person' | 'group' | null;
  groupSize?: number | null;
  priceText?: string | null;
  free?: boolean | null;
  expiresOn?: IsoDate | null;
  bookFrom?: IsoDate | null;
  bookUntil?: IsoDate | null;
  eventStart?: IsoDate | null;
  eventEnd?: IsoDate | null;
  ballotClosesOn?: IsoDate | null;
  /** UTC instant ("2026-12-12T10:00:00.000Z"). */
  releaseAt?: string | null;
  /** A membership preset key ('blue-light-card') when the offer is for members only. */
  membershipKey?: string | null;
  restrictions?: string | null;
  venue?: string | null;
  town?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /**
   * 'verified' when the details (price, dates) were read from the provider's own listing; 'needs-checking'
   * when the source does not show them (e.g. a member-only amount).
   */
  verification: 'verified' | 'needs-checking';
  /** The source says it has sold out or ended. */
  ended?: boolean;
}

export type OfferSourceAdapter = SourceAdapter<SourcedOffer> & { kind: 'offers' };
