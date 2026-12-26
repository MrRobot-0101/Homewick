/**
 * The genuine-saving check. A saving is "confirmed" (verified) only when it was compared against a standard
 * price Homewick read live from the attraction's own page (prices.ts) in the last 14 days. A price the household
 * typed in or imported from a link or email still gives a saving, but marked "not verified". A provider's own
 * "was" price is never enough: then the saving reads "Needs confirmation – standard price not checked".
 */
import type { OfferSavingCheck } from '@homewick/shared';
import { formatMoney, normaliseKey } from '../text.js';
import { isLiveOrigin, livePage, LIVE_PRICE_MAX_AGE_DAYS } from './prices.js';
import type { OfferRow, PriceCheckRow } from './store.js';

export const NOT_CHECKED_NOTE = 'Needs confirmation – standard price not checked';
export const UNIT_NOT_STATED_NOTE = 'Needs confirmation – the offer does not say whether the price is per person';

const ORIGIN_WORDS: Record<string, string> = {
  household: 'entered by the household',
  link: 'imported from a link',
  email: 'imported from an email',
};

/** Is this a live price read recently enough to verify a saving? */
export function isFreshLive(check: Pick<PriceCheckRow, 'origin' | 'checkedAt'>, now: Date): boolean {
  if (!isLiveOrigin(check.origin)) return false;
  const age = now.getTime() - Date.parse(check.checkedAt);
  return Number.isFinite(age) && age <= LIVE_PRICE_MAX_AGE_DAYS * 86_400_000;
}

/**
 * The price check for an offer: its keywords must all appear in the offer's title, venue or provider. The most
 * specific (most keywords) wins; then a current live price; then the most recent.
 */
export function matchPriceCheck(offer: Pick<OfferRow, 'title' | 'venue' | 'provider'>, checks: PriceCheckRow[], now = new Date()): PriceCheckRow | null {
  const hay = ` ${normaliseKey(`${offer.title} ${offer.venue} ${offer.provider}`)} `;
  const hits = checks.filter((c) => c.keywords.length > 0 && c.keywords.every((k) => hay.includes(` ${normaliseKey(k)} `)));
  hits.sort(
    (a, b) =>
      b.keywords.length - a.keywords.length ||
      Number(isFreshLive(b, now)) - Number(isFreshLive(a, now)) ||
      b.checkedAt.localeCompare(a.checkedAt),
  );
  return hits[0] ?? null;
}

/** Where a price came from, in words. */
function originWords(check: PriceCheckRow): string {
  if (isLiveOrigin(check.origin)) return `read live from ${livePage(check.origin)?.host ?? 'the attraction\'s website'}`;
  return ORIGIN_WORDS[check.origin] ?? `read from ${check.origin}`;
}

/** The offer's price for one person, when it can be known. */
export function perPerson(offer: Pick<OfferRow, 'discountedPrice' | 'pricePer' | 'groupSize' | 'free'>): number | null {
  if (offer.free) return 0;
  if (offer.discountedPrice == null) return null;
  if (offer.pricePer === 'group') return offer.groupSize ? offer.discountedPrice / offer.groupSize : null;
  return offer.pricePer === 'person' ? offer.discountedPrice : null;
}

export function savingCheck(offer: OfferRow, checks: PriceCheckRow[], dayLabel: (iso: string) => string, now = new Date()): OfferSavingCheck {
  const check = matchPriceCheck(offer, checks, now);
  const each = perPerson(offer);
  if (!check || each === null) {
    const note = check && offer.discountedPrice !== null && !offer.pricePer ? UNIT_NOT_STATED_NOTE : NOT_CHECKED_NOTE;
    return { status: 'not-checked', standardPrice: null, standardPriceSource: null, standardPriceUrl: null, checkedAt: null, note };
  }
  const where = originWords(check);
  const base = { standardPrice: check.price, standardPriceSource: `${check.label} (${where})`, standardPriceUrl: check.url || null, checkedAt: check.checkedAt };
  const when = dayLabel(check.checkedAt);
  if (check.price > each) {
    const saving = Math.round((check.price - each) * 100) / 100;
    const pct = Math.round(((check.price - each) / check.price) * 100);
    const sum = `Saves ${formatMoney(saving, offer.currency)} a person (${pct}%) against ${check.label} at ${formatMoney(check.price, offer.currency)}`;
    if (isFreshLive(check, now)) {
      return { status: 'confirmed', ...base, note: `${sum}, ${where}; last checked ${when}.` };
    }
    const why = isLiveOrigin(check.origin)
      ? `the price was last read live on ${when}, more than ${LIVE_PRICE_MAX_AGE_DAYS} days ago`
      : 'this price was not checked live';
    return { status: 'not-verified', ...base, note: `${sum}, ${where} on ${when}. Not verified: ${why}.` };
  }
  return {
    status: 'no-saving',
    ...base,
    note: `No saving: ${check.label} costs ${formatMoney(check.price, offer.currency)} (${where}; last checked ${when}).`,
  };
}
