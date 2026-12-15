import type { Offer } from '@homewick/shared';

/** Estimate whole purchases only. A listed price with no unit cannot price a party. */
export function offerCost(o: Pick<Offer, 'free' | 'discountedPrice' | 'pricePer' | 'groupSize'>, people: number): number | null {
  if (o.free) return 0;
  if (o.discountedPrice === null) return null;
  const units = o.pricePer === 'person' ? people : o.pricePer === 'group' && o.groupSize ? Math.ceil(people / o.groupSize) : null;
  return units === null ? null : Math.round(o.discountedPrice * 100) * units / 100;
}
