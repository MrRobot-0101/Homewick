/**
 * Offers ingest: what an offers source returned → stored offers. Deterministic:
 *   - one row per (source, source offer id), with a stable UID and a SEQUENCE that goes up when anything a
 *     calendar shows changes;
 *   - kinds from the source plus keyword rules; % saved and the cost for two worked out from the prices given;
 *   - offers missing from two complete runs in a row are marked withdrawn; offers past their closing day are
 *     marked expired; nothing is ever invented.
 */
import type { IsoDate, OfferKind } from '@homewick/shared';
import { hash, htmlToText, MAX_URL_LENGTH, truncate } from '../text.js';
import type { IngestMeta, IngestResult } from '../sources/types.js';
import type { SourcedOffer } from '../sources/offers/types.js';
import { classifyOffer, groupSizeFrom, percentSaved } from './classify.js';
import { placeIn } from './places.js';
import { membershipFromText } from './presets.js';
import type { OfferRow, OffersStore } from './store.js';
import { newId } from '../../../core/util.js';

/** Fields a calendar or card shows: a change to any of them bumps SEQUENCE. */
export function contentHash(o: Pick<OfferRow, 'title' | 'url' | 'expiresOn' | 'eventStart' | 'eventEnd' | 'ballotClosesOn' | 'releaseAt' | 'discountedPrice' | 'standardPrice' | 'status' | 'restrictions'>): string {
  return hash(JSON.stringify([o.title, o.url, o.expiresOn, o.eventStart, o.eventEnd, o.ballotClosesOn, o.releaseAt, o.discountedPrice, o.standardPrice, o.status, o.restrictions]));
}

const clean = (s: string | null | undefined, max: number) => truncate(htmlToText(s ?? ''), max);
const money = (n: number | null | undefined): number | null => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null);

/** Normalise one sourced offer into the stored shape (without id/uid/bookkeeping). */
export function normaliseOffer(item: SourcedOffer, sourceId: string): Omit<OfferRow, 'id' | 'uid' | 'sequence' | 'missingRuns' | 'createdBy' | 'firstSeenAt' | 'updatedAt' | 'contentHash' | 'verifiedBy'> {
  const title = clean(item.title, 200);
  const description = clean(item.description, 1500);
  const text = `${title}. ${description} ${(item.tags ?? []).join(' ')}`;
  const standardPrice = money(item.standardPrice);
  const discountedPrice = money(item.discountedPrice);
  const free = item.free === true || discountedPrice === 0;
  const pct = percentSaved(standardPrice, discountedPrice) ?? (typeof item.percentSaved === 'number' && item.percentSaved > 0 && item.percentSaved < 100 ? Math.round(item.percentSaved) : null);
  const kinds = new Set<OfferKind>([...(item.kinds ?? []), ...classifyOffer(text, { free, price: discountedPrice, hasDiscount: pct !== null })]);
  const groupSize = item.groupSize ?? (item.pricePer === 'group' ? groupSizeFrom(text) : null);
  const place = item.town ? { name: item.town } : placeIn(`${title} ${item.venue ?? ''}`);
  return {
    sourceId,
    sourceKey: item.sourceOfferId,
    origin: 'source',
    title,
    description,
    provider: clean(item.provider, 80),
    kinds: [...kinds],
    url: item.url,
    imageUrl: item.imageUrl && item.imageUrl.length <= MAX_URL_LENGTH ? item.imageUrl : null,
    venue: clean(item.venue, 120),
    town: place?.name ?? '',
    latitude: item.latitude ?? null,
    longitude: item.longitude ?? null,
    standardPrice,
    discountedPrice,
    currency: (item.currency ?? 'GBP').toUpperCase().slice(0, 3),
    percentSaved: pct,
    pricePer: item.pricePer ?? null,
    groupSize,
    priceText: item.priceText ? clean(item.priceText, 120) : null,
    free,
    expiresOn: item.expiresOn ?? null,
    bookFrom: item.bookFrom ?? null,
    bookUntil: item.bookUntil ?? null,
    eventStart: item.eventStart ?? null,
    eventEnd: item.eventEnd ?? item.eventStart ?? null,
    ballotClosesOn: item.ballotClosesOn ?? null,
    releaseAt: item.releaseAt ?? null,
    membershipKey: item.membershipKey ?? membershipFromText(text),
    restrictions: clean(item.restrictions, 800),
    verification: item.verification,
    lastVerifiedAt: null,
    status: item.ended ? 'withdrawn' : 'active',
  };
}

/**
 * The day an offer stops being useful: its closing day, else the end of the event it is for, else the day its ballot
 * closes (unless tickets go on sale after that).
 */
export function lastUsefulDay(o: Pick<OfferRow, 'expiresOn' | 'eventEnd' | 'eventStart' | 'ballotClosesOn' | 'bookUntil' | 'releaseAt'>): IsoDate | null {
  const ballot = o.ballotClosesOn && !(o.releaseAt && o.releaseAt.slice(0, 10) > o.ballotClosesOn) ? o.ballotClosesOn : null;
  return o.expiresOn ?? o.eventEnd ?? o.eventStart ?? o.bookUntil ?? ballot;
}

export function createOffersIngest(store: OffersStore, today: () => IsoDate) {
  return function ingest(items: SourcedOffer[], meta: IngestMeta): IngestResult {
    const at = meta.at.toISOString();
    const result: IngestResult = { found: items.length, added: 0, updated: 0, unchanged: 0, cancelled: 0, duplicatesRemoved: 0 };
    if (meta.notModified) {
      for (const o of store.offers('source_id = ? AND status = ?', [meta.sourceId, 'active'])) store.upsertOffer({ ...o, lastVerifiedAt: at });
      result.unchanged = result.found;
      return result;
    }
    const seen = new Set<string>();
    for (let item of items) {
      // A very long id is stored as a digest of itself; an offer with a very long link is not taken in.
      if (item.sourceOfferId.length > 200) item = { ...item, sourceOfferId: hash(item.sourceOfferId, 32) };
      if (!item.title || !item.url || item.url.length > MAX_URL_LENGTH || seen.has(item.sourceOfferId)) {
        if (seen.has(item.sourceOfferId)) result.duplicatesRemoved++;
        continue;
      }
      seen.add(item.sourceOfferId);
      const norm = normaliseOffer(item, meta.sourceId);
      const end = lastUsefulDay(norm);
      if (end && end < today() && norm.status === 'active') norm.status = 'expired';
      const prev = store.bySourceKey(meta.sourceId, item.sourceOfferId);
      const next: OfferRow = {
        ...norm,
        id: prev?.id ?? newId(),
        uid: prev?.uid ?? `${hash(`offer|${meta.sourceId}|${item.sourceOfferId}`, 24)}@homewick`,
        // Last read from its source (for a 'needs-checking' item too: it was still listed then).
        lastVerifiedAt: at,
        verifiedBy: null,
        sequence: prev?.sequence ?? 0,
        missingRuns: 0,
        createdBy: null,
        firstSeenAt: prev?.firstSeenAt ?? at,
        updatedAt: prev?.updatedAt ?? at,
        contentHash: '',
      };
      next.contentHash = contentHash(next);
      if (!prev) {
        result.added++;
        next.updatedAt = at;
      } else if (prev.contentHash !== next.contentHash) {
        result.updated++;
        next.sequence = prev.sequence + 1;
        next.updatedAt = at;
        if (prev.status === 'active' && next.status === 'withdrawn') result.cancelled++;
      } else {
        result.unchanged++;
      }
      store.upsertOffer(next);
    }
    // Offers the source stopped listing: withdrawn after two complete runs in a row (never on a partial run).
    if (meta.complete) {
      for (const o of store.offers('source_id = ? AND status = ?', [meta.sourceId, 'active'])) {
        if (seen.has(o.sourceKey)) continue;
        const missingRuns = o.missingRuns + 1;
        if (missingRuns >= 2) {
          const gone: OfferRow = { ...o, status: 'withdrawn', missingRuns, sequence: o.sequence + 1, updatedAt: at };
          gone.contentHash = contentHash(gone);
          store.upsertOffer(gone);
          result.cancelled++;
        } else {
          store.upsertOffer({ ...o, missingRuns });
        }
      }
    }
    return result;
  };
}

/** Days without being seen at its source after which a source offer counts as withdrawn. */
export const STALE_DAYS = 16;

/** Daily tidy: mark offers past their last day as expired (SEQUENCE up), and drop old ended source offers. */
export function expireOffers(store: OffersStore, today: IsoDate, now: Date): { expired: number; removed: number } {
  let expired = 0;
  const at = now.toISOString();
  const staleBefore = new Date(now.getTime() - STALE_DAYS * 86_400_000).toISOString();
  for (const o of store.offers("status = 'active'")) {
    const end = lastUsefulDay(o);
    // A source offer nobody has seen at its source for STALE_DAYS is treated as gone (sources that only show
    // their first page never report a complete listing, so this is how their offers leave).
    const stale = o.origin === 'source' && !!o.lastVerifiedAt && o.lastVerifiedAt < staleBefore;
    if ((end && end < today) || stale) {
      const next: OfferRow = { ...o, status: stale && !(end && end < today) ? 'withdrawn' : 'expired', sequence: o.sequence + 1, updatedAt: at };
      next.contentHash = contentHash(next);
      store.upsertOffer(next);
      expired++;
    }
  }
  const removed = store.pruneOffers(new Date(now.getTime() - 60 * 86_400_000).toISOString());
  return { expired, removed };
}
