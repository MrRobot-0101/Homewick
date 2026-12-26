/**
 * Deterministic offer rules: which kinds an offer is, the saving it states, the cost for two.
 * Keywords only, no AI. Every figure is computed from prices the offer itself gives.
 */
import type { OfferKind } from '@homewick/shared';
import { saysFree } from '../text.js';

const RULES: { kind: OfferKind; re: RegExp }[] = [
  { kind: 'ballot', re: /\bballots?\b|\bprize draw\b|\benter (?:the|our) draw\b|\bchance to win\b|\bwin (?:a pair of |two |2 )?tickets\b/i },
  {
    kind: 'ticket-release',
    re: /\btickets? (?:go|goes|going|are|will be) on (?:general )?sale\b|\bon sale (?:from|at|on)\b|\bpre-?sale\b|\bticket release\b|\btickets? released?\b|\bgeneral sale\b|\bpriority tickets?\b/i,
  },
  { kind: 'member-event', re: /\bmember days?\b|\bmembers?[- ]only (?:event|day|night|evening|access|screening)\b|\bexclusive (?:event|day|evening|night) for (?:our )?members\b/i },
  {
    kind: 'free-tickets',
    re: /\bfree (?:tickets?|entry|admission|places?|seats?)\b|\bcomplimentary tickets?\b|\btickets? (?:are |for )?free\b|\bgo free\b|\bfree of charge\b/i,
  },
  {
    kind: 'theme-park',
    re: /\btheme ?park\b|\bpleasure beach\b|\balton towers\b|\bthorpe park\b|\blegoland\b|\bdrayton manor\b|\bchessington\b|\blightwater valley\b|\bgulliver'?s\b|\bpaultons\b|\bwater ?park\b|\bsandcastle\b|\bfun ?park\b|\brides?\b/i,
  },
  {
    kind: 'restaurant',
    re: /\brestaurants?\b|\bdining\b|\bdinner\b|\blunch\b|\bafternoon tea\b|\bsteak\b|\bbrunch\b|\bmeal for\b|\bpizza\b|\bbistro\b|\bgrill\b|\btasting menu\b|\bsunday roast\b|\bcarvery\b|\b\d-course\b|\bcourse meal\b|\btapas\b|\bfood and drink\b/i,
  },
  { kind: 'spa', re: /\bspa\b|\bmassage\b|\bfacials?\b|\bthermal\b|\bpamper\b|\bwellness\b/i },
  {
    kind: 'hotel',
    re: /\bhotels?\b|\bovernight\b|\bnight (?:stay|break)\b|\b\d+[- ]nights?\b|\bmini[- ]break\b|\bgetaway\b|\bb ?& ?b\b|\bglamping\b|\bcruise\b|\bholiday\b|\bcity break\b|\bstays?\b(?! (?:at home|in touch))/i,
  },
  { kind: 'two-for-one', re: /\b(?:2|two)[- ]for[- ](?:1|one)\b|\bbogof\b|\bbuy one,? get one\b|\bsecond (?:ticket|person|adult) (?:free|half price)\b/i },
  { kind: 'last-minute', re: /\blast[- ]min(?:ute)?\b|\bflash (?:sale|deal)\b|\bends (?:today|tonight|tomorrow)\b|\btonight only\b|\bfinal hours\b/i },
  {
    kind: 'seasonal',
    re: /\bchristmas\b|\bfestive\b|\bsanta\b|\bnew year\b|\beaster\b|\bhalloween\b|\bfright nights?\b|\bvalentine'?s?\b|\bmother'?s day\b|\bfather'?s day\b|\bsummer holidays?\b|\bhalf[- ]term\b|\bblack friday\b|\bboxing day\b|\bbonfire\b|\billuminations\b|\bjanuary sale\b/i,
  },
  {
    kind: 'cinema-theatre',
    re: /\bcinemas?\b|\bodeon\b|\bvue\b|\bcineworld\b|\bshowcase cinema\b|\bfilms?\b|\bmovies?\b|\btheatres?\b|\bpantomime\b|\bpanto\b|\bmusicals?\b|\bwest end\b|\bstage show\b|\bopera\b|\bballet\b|\bcomedy (?:club|night|show)\b/i,
  },
  {
    kind: 'day-out',
    re: /\bzoo\b|\baquarium\b|\bsea ?life\b|\bsafari\b|\bmuseum\b|\bcastle\b|\battractions?\b|\bdays? out\b|\bfarm park\b|\btower\b|\bdungeons?\b|\bmadame tussauds\b|\bgo ape\b|\btrampoline\b|\bbowling\b|\bescape rooms?\b|\badventure\b|\bexperience\b|\bgolf\b|\bkarting\b|\bclimbing\b|\bboat trip\b|\bsoft play\b/i,
  },
];

/**
 * "Free cinema tickets", "free preview seats": a word or two between. Not a joining word ("free drink with tickets"),
 * not something else that is free ("free parking"), and not tickets that are only for some.
 */
const FREE_SOMETHING_TICKETS =
  /\bfree (?:(?!(?:with|per|on|for|when|if|and|or|to|of|a|an|the|your|our|every|each|from|by|in|at|than|under|kids?|child|children|babies|infants?|toddlers?|carers?|companion|second|another|extra|additional|parking|booking|delivery|drinks?|popcorn|gift)\b)[a-z][a-z'’-]* ){1,2}(?:tickets?|seats?|places?)\b/gi;

/** "Fee-free", "booking fee free" and the like say what is not charged on top, not that the ticket is free. */
const withoutFeeFree = (text: string): string => text.replace(/(?:[-‐‑]|\b(?:fees?|interest|commission|risk|hassle|stress) )free\b/gi, ' ');

/**
 * Kinds from the offer's words. `free` and a price of 0 add 'free-tickets' only when tickets are involved. A word or
 * two between "free" and "tickets" counts only when the offer has no price above 0.
 */
export function classifyOffer(text: string, opts: { free?: boolean; price?: number | null; hasDiscount?: boolean } = {}): OfferKind[] {
  const kinds = new Set<OfferKind>();
  const plain = withoutFeeFree(text);
  for (const r of RULES) if (r.re.test(r.kind === 'free-tickets' ? plain : text)) kinds.add(r.kind);
  const ticketish = /\btickets?\b|\bentry\b|\badmission\b|\bseats?\b/i.test(text);
  const priced = (opts.price ?? 0) > 0;
  if ((opts.free && ticketish) || (!priced && saysFree(plain, FREE_SOMETHING_TICKETS))) kinds.add('free-tickets');
  if (ticketish && opts.hasDiscount && !kinds.has('free-tickets')) kinds.add('discounted-tickets');
  if (kinds.has('theme-park') || kinds.has('cinema-theatre')) kinds.add('day-out');
  if (kinds.has('cinema-theatre') && kinds.has('day-out') && !/\bday out\b|\bzoo\b|\battraction/i.test(text)) kinds.delete('day-out');
  return [...kinds];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Whole-number percentage saved, from a standard and a discounted price; null when it cannot be worked out. */
export function percentSaved(standard: number | null | undefined, discounted: number | null | undefined): number | null {
  if (standard == null || discounted == null || !(standard > 0) || discounted < 0 || discounted >= standard) return null;
  return Math.round(((standard - discounted) / standard) * 100);
}

/** "for 2", "for two", "for 4 people": how many people one price covers, or null. "For 2 nights" counts no people. */
export function groupSizeFrom(text: string): number | null {
  const m =
    /\bfor (2|two|3|three|4|four|5|five|6|six|up to (?:2|4|6))(?: people| adults| guests| persons)?\b(?!\s*-?\s*(?:nights?|days?|weeks?|months?|years?|hours?|minutes?|courses?|treatments?|sessions?|visits?|games?|rounds?)\b)/i.exec(
      text,
    );
  if (!m) return null;
  const word = m[1]!.toLowerCase().replace('up to ', '');
  const n = ({ two: 2, three: 3, four: 4, five: 5, six: 6 } as Record<string, number>)[word] ?? Number(word);
  return Number.isFinite(n) && n >= 2 ? n : null;
}

/**
 * Whether a price is for each person or for a group. "pp" and "per person" say so outright ("£99pp, rooms for 2");
 * otherwise a group size comes before looser words such as "each".
 */
export function pricePerFrom(text: string, groupSize: number | null): 'person' | 'group' | null {
  if (/(?:\b|(?<=\d))pp\b|\bper person\b/i.test(text)) return 'person';
  if (groupSize) return 'group';
  return /\b(?:each|per ticket|a head)\b/i.test(text) ? 'person' : null;
}

/**
 * Cost for two people: a per-person price doubled, or a price "for 2". Null when the offer's unit is unclear
 * (a family ticket for four does not tell us what two would pay).
 */
export function totalForTwo(price: number | null, pricePer: 'person' | 'group' | null, groupSize: number | null): number | null {
  if (price == null) return null;
  if (price === 0) return 0;
  if (pricePer === 'person') return round2(price * 2);
  if (pricePer === 'group' && groupSize === 2) return round2(price);
  return null;
}

const FREE_OFFER =
  /\bfree (?:tickets?|entry|admission|places?|seats?|event|to attend|of charge|family (?:fun )?(?:day|event))\b|\b(?:tickets?|entry|admission) (?:is |are )?free\b|\bcomplimentary tickets?\b/gi;

/** The words say the thing itself is free: not "buy one get one free", and not only "kids go free". */
export const saysFreeOffer = (text: string): boolean => {
  const plain = withoutFeeFree(text);
  return saysFree(plain, FREE_OFFER) || saysFree(plain, FREE_SOMETHING_TICKETS);
};

/** "25% off", "save 40%", "up to 50% off" → 25 / 40 / 50 (the provider's own stated figure). */
export function statedPercent(text: string): number | null {
  const m = /(?:save|saving|up to|over)?\s*(\d{1,2})\s?% (?:off|discount|saving)\b|\bsave (?:up to |over )?(\d{1,2})\s?%/i.exec(text);
  const n = m ? Number(m[1] ?? m[2]) : NaN;
  return Number.isFinite(n) && n > 0 && n < 100 ? n : null;
}
