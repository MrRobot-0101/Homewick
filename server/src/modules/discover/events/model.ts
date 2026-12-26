import type { DiscoverAreaInfo, LocalEventCategory, LocalEventStatus } from '@homewick/shared';
import { haversineKm } from '../ticketmaster.js';
import { decodeEntities, saysFree } from '../text.js';

/**
 * Deterministic rules for local events: areas, categories from keywords, cancellation
 * markers in titles, title normalisation and similarity for cross-source de-duplication. No AI anywhere.
 */

/* ───────────────────────────────── Areas ──────────────────────────────── */

/**
 * Town centres (approximate, from public map data) used for "near home" distances when a source gives a
 * town but no coordinates, and for the preferred-areas picker. None are built in: distances come from the
 * household's own location and each event's coordinates.
 */
export const AREAS: DiscoverAreaInfo[] = [];

/** Names people use for an area, mapped to the towns above. */
const AREA_ALIASES: Record<string, string[]> = {};

const plain = (s: string): string =>
  decodeEntities(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** The known town an address or town string is in (longest match wins), or null. */
export function findTown(...texts: (string | null | undefined)[]): DiscoverAreaInfo | null {
  const hay = ` ${texts.filter(Boolean).map((t) => plain(t!)).join(' ')} `;
  if (!hay.trim()) return null;
  let best: DiscoverAreaInfo | null = null;
  for (const area of AREAS) {
    const name = plain(area.name);
    if (hay.includes(` ${name} `) && (!best || name.length > plain(best.name).length)) best = area;
  }
  if (!best) {
    for (const [alias, towns] of Object.entries(AREA_ALIASES)) {
      if (hay.includes(` ${alias} `)) return AREAS.find((a) => a.name === towns[0]) ?? null;
    }
  }
  return best;
}

/** Expand a preferred area (an alias or a group) to town names. */
export function expandArea(area: string): string[] {
  const key = plain(area);
  if (AREA_ALIASES[key]) return AREA_ALIASES[key];
  // A whole group, as the settings page offers them.
  const group = AREAS.filter((a) => a.group === area.trim());
  if (group.length) return group.map((a) => a.name);
  const town = AREAS.find((a) => plain(a.name) === key);
  return town ? [town.name] : [area.trim()];
}

/** Does an event's town/address fall in any of the preferred areas? Empty list = yes. */
export function inAreas(areas: string[], ...texts: (string | null | undefined)[]): boolean {
  if (!areas.length) return true;
  const hay = ` ${texts.filter(Boolean).map((t) => plain(t!)).join(' ')} `;
  return areas.some((a) => expandArea(a).some((town) => hay.includes(` ${plain(town)} `)));
}

export function distanceFrom(
  home: { latitude: number; longitude: number } | null,
  at: { latitude: number | null; longitude: number | null; town?: string | null; address?: string | null },
  /** The position of the venue's postcode, used (as approximate) when the listing gives none of its own. */
  postcode: { latitude: number; longitude: number } | null = null,
): { km: number | null; approx: boolean } {
  if (!home) return { km: null, approx: false };
  if (typeof at.latitude === 'number' && typeof at.longitude === 'number' && Number.isFinite(at.latitude) && Number.isFinite(at.longitude)) {
    return { km: Math.round(haversineKm(home.latitude, home.longitude, at.latitude, at.longitude) * 10) / 10, approx: false };
  }
  if (postcode) return { km: Math.round(haversineKm(home.latitude, home.longitude, postcode.latitude, postcode.longitude) * 10) / 10, approx: true };
  const town = findTown(at.town, at.address);
  if (!town) return { km: null, approx: false };
  return { km: Math.round(haversineKm(home.latitude, home.longitude, town.latitude, town.longitude) * 10) / 10, approx: true };
}

/*
 * Wall displays never get the home location. Distances shown to them are measured from a point snapped to a grid
 * of about 5 km, or (where only the distance is held) rounded up to 5 km steps.
 */
export const coarsePoint = <T extends { latitude: number; longitude: number }>(p: T | null): T | null =>
  p && { ...p, latitude: Math.round(p.latitude * 20) / 20, longitude: Math.round(p.longitude * 20) / 20 };
export const coarseKm = (km: number | null): number | null => (km === null ? null : Math.max(5, Math.ceil(km / 5) * 5));

/* ─────────────────────────────── Categories ───────────────────────────── */

export const CATEGORY_LABELS: Record<LocalEventCategory, string> = {
  'food-drink': 'Food and drink festivals',
  'markets-crafts': 'Markets and craft fairs',
  music: 'Concerts and live music',
  'comedy-theatre': 'Comedy and theatre',
  'car-shows': 'Car shows',
  'fireworks-illuminations': 'Fireworks and illuminations',
  'christmas-seasonal': 'Christmas and seasonal',
  'festivals-carnivals': 'Festivals and carnivals',
  outdoor: 'Outdoor activities',
  family: 'Family days out',
  'sports-exhibitions': 'Sports and exhibitions',
  community: 'Community events',
  cinema: 'Cinema',
  workshops: 'Workshops and classes',
  free: 'Free events',
  'date-night': 'Date-night activities',
};

export const ALL_CATEGORIES = Object.keys(CATEGORY_LABELS) as LocalEventCategory[];

type Rule = { cat: LocalEventCategory; title?: RegExp; text?: RegExp; tag?: RegExp };

/** `title` matches the title only (strong); `text` matches title + description; `tag` matches source labels. */
const RULES: Rule[] = [
  {
    cat: 'food-drink',
    title: /\b(food|drink|beer|ale|gin|wine|cider|prosecco|feast|tasting|brunch|afternoon tea|dining|diner|supper|chocolate|cheese|street food|bbq|cocktails?|whisky|rum|lunch|banquet|foodie|bake|baking)\b/i,
    text: /\b(food festival|drink festival|beer festival|gin festival|food and drink|street food|farmers'? market|tasting menu|afternoon tea)\b/i,
    tag: /\b(food|drink|dining|bar\s*\/?\s*pub|barpub)\b/i,
  },
  {
    cat: 'markets-crafts',
    title: /\b(markets?|craft|crafts|makers|artisan|car boot|flea|bazaar|vintage fair|christmas fair|fayre|antiques? fair|record fair)\b/i,
    tag: /\b(markets?|craft)\b/i,
  },
  {
    cat: 'music',
    title: /\b(concerts?|live music|gig|band|orchestra|philharmonic|symphon\w*|choir|tribute|dj|singer|jazz|blues|rock|folk|opera|music|songbook|unplugged|acoustic|elvis|abba|beatles|queen|motown|soul|disco|rave|ballads?|quartet|recital|carols?|by candlelight)\b/i,
    tag: /\b(live|concerts?|music|gigs?|club|clubbing|dance music|opera)\b/i,
  },
  {
    cat: 'comedy-theatre',
    title: /\b(comedy|comedian|stand[- ]?up|theatre|play|musical|panto|pantomime|ballet|drama|magic|magician|cabaret|improv|sketch|an audience with|an evening with|in conversation|podcast live|live on stage)\b/i,
    tag: /\b(theatre|comedy|musicals?|pantomimes?|panto|shows?|dance|ballet|drama|arts|magic|culture events)\b/i,
  },
  { cat: 'car-shows', title: /\b(car show|classic cars?|motor show|motoring|supercars?|motorcycles?|bike show|steam rally|vehicle rally|tractors?|auto ?jumble|cars and coffee|vintage vehicles?|motorsport)\b/i },
  {
    cat: 'fireworks-illuminations',
    title: /\b(fireworks?|bonfire|illuminations?|light show|lightpool|lights? switch[- ]on|lantern parade|light trail|festival of light)\b/i,
    tag: /\b(illuminations|fireworks)\b/i,
  },
  {
    cat: 'christmas-seasonal',
    title: /\b(christmas|xmas|santa|festive|grotto|carols?|nativity|panto|pantomime|new year|hogmanay|easter|halloween|spooky|valentine'?s?|mother'?s day|father'?s day|winter wonderland|grinch|nutcracker|elves|elf|reindeer|snow ?man|yuletide|advent)\b/i,
    tag: /\b(christmas|seasonal|halloween|easter|pantomime)\b/i,
  },
  { cat: 'festivals-carnivals', title: /\b(festival|fest|carnival|gala|parade|fiesta|fete|f[eê]te|mela|pride)\b/i, tag: /\b(festivals?|fest)\b/i },
  {
    cat: 'outdoor',
    title: /\b(walks?|walking|hike|trail|outdoors?|nature|wildlife|wetland|birds?|birdwatching|cycle|cycling|bike ride|park ?run|guided walk|reserve|beach|garden tour|forest|woodland|bushcraft|kayak|paddle|ramble|stargazing)\b/i,
    tag: /\b(outdoors?|nature|walking)\b/i,
  },
  {
    cat: 'family',
    title: /\b(family|families|kids|children'?s?|toddlers?|baby|babies|junior|half[- ]term|puppets?|story ?time|storytelling|meet (santa|father christmas)|grotto|soft play|little ones|tots|teddy|dinosaurs?|fairy|princess|superhero|panto|pantomime|lego|messy play|rhyme ?time|bounce and rhyme|baby bounce|stay and play|under[- ]?(5|fives)s?|sensory play)\b/i,
    tag: /\b(family|kids|children|toddlers?|babies|baby)\b/i,
  },
  {
    cat: 'sports-exhibitions',
    title: /\b(sport|football|rugby|cricket|darts|boxing|wrestling|snooker|golf|racing|race|marathon|10k|5k|match|vs\.?|v\.|exhibition|expo|gallery|convention|comic con|wedding fair|trade show|museum|tournament|championships?|cup final)\b/i,
    tag: /\b(sport|sports|exhib|exhibitions?|fairs|heritage|museum)\b/i,
  },
  {
    cat: 'community',
    title: /\b(community|charity|fundrais\w*|volunteer\w*|library|coffee morning|quiz|bingo|talk|lecture|workshop|club|class|clinic|open day|heritage open|memorial|remembrance|church|village|scouts?|guides|gang show|natter|scrabble|chess|board games?|book club|reading group|walking group|social group|meet[- ]?up|drop[- ]in|repair caf[eé])\b/i,
    tag: /\b(community|charity|workshop|heritage|history|volunteer\w*)\b/i,
  },
  {
    // The same rules as the Cloud regional catalogue's (regional_providers.py), for listings that carry no category.
    cat: 'workshops',
    title: /\b(workshops?|class(es)?|courses?|lessons?|tutorials?|masterclass(es)?|knit(ting)?|crochet|sewing|quilting|pottery|life drawing|watercolou?r|calligraphy|coding|code club|conversational (french|german|spanish|italian|welsh|japanese|mandarin|portuguese)|language caf[eé]|(french|german|spanish|italian|welsh|british sign language|bsl) (for beginners|class|conversation)|for beginners|learn to)\b/i,
    tag: /\b(workshops?|class(es)?|courses?|craft(s)?|learning)\b/i,
  },
  {
    // Films: their own category. Only clear signs (a tag, or the word in the title), never a guess from a description.
    cat: 'cinema',
    title: /\b(cinema|film screening|movie night|film club|event cinema|nt live|met opera live|royal opera house live)\b/i,
    tag: /\b(cinema|films?|movies?|event cinema)\b/i,
  },
];

const FREE_TEXT = /\b(free (entry|admission|event|to attend|of charge)|admission (is )?free|entry (is )?free|no charge|free for all|free family)\b/gi;
/** Words that show somebody pays: "pay at the gate", "Adults £8". */
const SOMEONE_PAYS = /\bpay (?:at|on) the (?:gate|door)\b|\badults?\b[^.!?£]{0,20}£\s?[1-9]/i;
const NOT_FREE_HINT = /\b(free parking|free gift|free drink|free programme)\b/i;
const DATE_NIGHT_TEXT = /\b(date night|couples?|valentine'?s?|candle ?lit|romantic|wine tasting|cocktail|supper club|dinner (show|and show)|murder mystery dinner|jazz night)\b/i;
const NOT_DATE_NIGHT = /\b(kids|children|toddlers?|baby|family|schools?|junior|half[- ]term)\b/i;

export interface CategoriseInput {
  title: string;
  description?: string | null;
  tags?: string[];
  venue?: string | null;
  free?: boolean | null;
  priceMin?: number | null;
  priceMax?: number | null;
  allDay: boolean;
  /** Local "HH:mm" or null. */
  startTime: string | null;
}

export interface Categorised {
  categories: LocalEventCategory[];
  free: boolean;
  dateNight: boolean;
}

/** The categories (from REQUEST §3) for an event, by keywords and venue type. Always at least one. */
export function categorise(e: CategoriseInput): Categorised {
  const title = decodeEntities(e.title);
  const text = `${title} ${decodeEntities(e.description ?? '').slice(0, 1500)}`;
  const tags = (e.tags ?? []).map((t) => decodeEntities(t)).join(' | ');
  const venue = e.venue ?? '';
  const cats = new Set<LocalEventCategory>();
  for (const r of RULES) {
    if ((r.title && r.title.test(title)) || (r.text && r.text.test(text)) || (r.tag && tags && r.tag.test(tags))) cats.add(r.cat);
  }
  // Venue type: a theatre or concert hall with nothing else known is comedy/theatre or music.
  if (!cats.size && /\b(theatre|playhouse|opera house|pavilion|grand)\b/i.test(venue)) cats.add('comedy-theatre');
  if (!cats.size && /\b(arena|stadium|ground)\b/i.test(venue)) cats.add('sports-exhibitions');
  if (!cats.size && /\b(museum|gallery)\b/i.test(venue)) cats.add('sports-exhibitions');

  // A film is a film: never also theatre, family or music because of words in its title (as the catalogue does).
  if (cats.has('cinema')) {
    for (const c of [...cats]) if (c !== 'cinema') cats.delete(c);
  }

  const priced = typeof e.priceMin === 'number' || typeof e.priceMax === 'number';
  const free =
    e.free === true ||
    (priced && (e.priceMax ?? e.priceMin) === 0) ||
    (!priced && e.free !== false && saysFree(text, FREE_TEXT, true) && !SOMEONE_PAYS.test(text) && !NOT_FREE_HINT.test(title));
  if (free) cats.add('free');

  const evening = !e.allDay && e.startTime !== null && e.startTime >= '17:30';
  const grownUp = !cats.has('family') && !NOT_DATE_NIGHT.test(`${title} ${tags}`);
  const dateNight =
    grownUp && (DATE_NIGHT_TEXT.test(text) || (evening && (cats.has('comedy-theatre') || cats.has('music') || cats.has('food-drink'))));
  if (dateNight) cats.add('date-night');

  const topical = [...cats].filter((c) => c !== 'free' && c !== 'date-night');
  if (!topical.length) cats.add('community');
  return { categories: ALL_CATEGORIES.filter((c) => cats.has(c)), free, dateNight };
}

/**
 * The listing's only category is the "community" given to a listing no rule matched (0.9.4): its categories say
 * nothing about what kind of event it is, so Ember is told the type is not listed rather than "Community event".
 */
export function onlyFallbackCategory(e: { title: string; description?: string | null; categories: LocalEventCategory[] }): boolean {
  const topical = e.categories.filter((c) => c !== 'free' && c !== 'date-night');
  if (topical.length !== 1 || topical[0] !== 'community') return false;
  const rule = RULES.find((r) => r.cat === 'community')!;
  const title = decodeEntities(e.title);
  return !(rule.title?.test(title) || rule.text?.test(`${title} ${decodeEntities(e.description ?? '')}`));
}

/* ───────────────────────── Status from the title ───────────────────────── */

const CANCELLED_MARK = /^\s*(\*+\s*)?(cancelled|canceled)\b[\s:\-–—!*)]*|\[(cancelled|canceled)\]|\((cancelled|canceled)\)|\s[-–—]\s*(cancelled|canceled)\s*$|\bevent (is )?cancelled\b/i;
const POSTPONED_MARK = /^\s*(\*+\s*)?postponed\b[\s:\-–—!*)]*|\[postponed\]|\(postponed\)|\s[-–—]\s*postponed\s*$|\b(new date(?!\s+nights?\b)|rescheduled)\b/i;

/** Status words in a title ("CANCELLED - …", "… (Postponed)"), and the title without them. */
export function statusFromTitle(title: string): { status: LocalEventStatus | null; title: string } {
  if (CANCELLED_MARK.test(title)) return { status: 'cancelled', title: cleanStatusWords(title) };
  if (POSTPONED_MARK.test(title)) {
    const rescheduled = /\b(new date(?!\s+nights?\b)|rescheduled)\b/i.test(title);
    return { status: rescheduled ? 'rescheduled' : 'postponed', title: cleanStatusWords(title) };
  }
  return { status: null, title };
}

function cleanStatusWords(title: string): string {
  return title
    .replace(/\[(cancelled|canceled|postponed)\]|\((cancelled|canceled|postponed)\)/gi, '')
    .replace(/^\s*(\*+\s*)?(cancelled|canceled|postponed)\b[\s:\-–—!*)]*/i, '')
    .replace(/\s[-–—]\s*(cancelled|canceled|postponed)\s*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * "Beauty & The Beast - A Christmas Panto! - Lowther Pavilion & Gardens" → drop the trailing venue that
 * some listings add to every title (only when most of its words are in the venue's own name).
 */
export function stripVenueSuffix(title: string, venue: string | null | undefined): string {
  if (!venue) return title;
  const parts = title.split(/\s[-–—|]\s/);
  if (parts.length < 2) return title;
  const tail = plain(parts[parts.length - 1]).split(' ').filter((w) => w.length > 1);
  const v = new Set(plain(venue).split(' '));
  const hits = tail.filter((w) => v.has(w)).length;
  return tail.length && hits >= Math.max(1, Math.ceil(tail.length * 0.6)) ? parts.slice(0, -1).join(' - ').trim() : title;
}

/* ───────────────────────────── De-duplication ─────────────────────────── */

const STOPWORDS = new Set(['the', 'a', 'an', 'and', 'of', 'at', 'in', 'on', 'with', 'live', 'tour', 'presents', 'present', 'show', 'event', 'featuring', 'feat', 'ft', 'uk', 'by', 'for', 'to', 'tickets', 'night']);

/** Lowercase words of a title without years, punctuation, the venue name or filler words. */
export function titleTokens(title: string, venue?: string | null): string[] {
  let t = decodeEntities(title);
  // "Cinderella - Dukes Theatre and Cinema": drop a trailing " - <venue>".
  if (venue) {
    const v = plain(venue);
    const parts = t.split(/\s[-–—|]\s/);
    if (parts.length > 1 && v && plain(parts[parts.length - 1]).split(' ').filter((w) => v.includes(w)).length >= Math.min(2, plain(parts[parts.length - 1]).split(' ').length)) {
      t = parts.slice(0, -1).join(' ');
    }
  }
  return plain(t)
    .replace(/\b(19|20)\d{2}\b/g, ' ')
    .split(' ')
    .filter((w) => w && !STOPWORDS.has(w));
}

/** Dice coefficient of two token sets, 0..1. */
export function titleSimilarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  let common = 0;
  for (const w of sa) if (sb.has(w)) common += 1;
  const dice = (2 * common) / (sa.size + sb.size);
  // "Jack and the Beanstalk" vs "Jack and the Beanstalk Pantomime": one fully inside the other.
  const contained = common >= 2 && (common === sa.size || common === sb.size) ? 0.85 : 0;
  return Math.max(dice, contained);
}

/** Same place: venue names share a meaningful word, or (failing that) the same known town. */
export function samePlace(
  a: { venue: string; town: string; address: string; postcode: string },
  b: { venue: string; town: string; address: string; postcode: string },
): boolean {
  const pa = a.postcode.replace(/\s/g, '').toUpperCase();
  const pb = b.postcode.replace(/\s/g, '').toUpperCase();
  if (pa && pb) return pa === pb;
  const generic = new Set(['the', 'theatre', 'hall', 'centre', 'center', 'house', 'and', 'of', 'club', 'park']);
  const wa = new Set(plain(a.venue).split(' ').filter((w) => w.length > 2 && !generic.has(w)));
  const wb = plain(b.venue).split(' ').filter((w) => w.length > 2 && !generic.has(w));
  if (wa.size && wb.some((w) => wa.has(w))) return true;
  const ta = findTown(a.town, a.address, a.venue);
  const tb = findTown(b.town, b.address, b.venue);
  // Same town and one side has no distinctive venue name to compare.
  return Boolean(ta && tb && ta.name === tb.name && (!wa.size || !wb.length));
}

export const DUPLICATE_THRESHOLD = 0.8;
