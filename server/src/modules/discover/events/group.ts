import type { LocalEvent, LocalEventShowing } from '@homewick/shared';

/**
 * Format and screening tags cinemas and venues add to a title ("(2D)", "[Subtitled]", "- IMAX", "Parent & Baby
 * Screening"). They are dropped before titles are compared, so every showing of a film becomes one card.
 */
const TAG = String.raw`2d|3d|4dx|imax|screenx|dbox|d-box|subtitled|subs|audio described|ad|relaxed|autism friendly|dementia friendly|parent (?:and|&) baby|parent (?:and|&) baby screening|senior screening|silver screen|kids club|uncut|original version|ov|re-?release|\d+(?:th|st|nd|rd)? anniversary|u|pg|12a?|15|18`;
const BRACKETED = new RegExp(String.raw`\s*[([](?:${TAG})(?:\s*[,/]\s*(?:${TAG}))*[)\]]`, 'gi');
const TRAILING = new RegExp(String.raw`(?:\s+[-–—|]|\s*:)\s*(?:${TAG})\s*$`, 'i');
const BRACKETED_TAGS = new RegExp(String.raw`[([]((?:${TAG})(?:\s*[,/]\s*(?:${TAG}))*)[)\]]`, 'gi');
const TRAILING_TAG = new RegExp(String.raw`(?:\s+[-–—|]|\s*:)\s*(${TAG})\s*$`, 'i');

/** The part of a title that identifies "the same thing" at another venue or on another day. */
export function showingKey(title: string): string {
  let t = title.normalize('NFKD').replace(/[̀-ͯ]/g, '');
  t = t.replace(BRACKETED, '');
  for (let i = 0; i < 3 && TRAILING.test(t); i++) t = t.replace(TRAILING, '');
  return t
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** The format or screening tags a title carries ("IMAX", "Subtitled", "Parent & Baby Screening"), or null. */
export function showingFormat(title: string): string | null {
  const found: string[] = [];
  for (const m of title.matchAll(BRACKETED_TAGS)) found.push(m[1].replace(/\s*[,/]\s*/g, ', '));
  let t = title.replace(BRACKETED, '');
  for (let i = 0; i < 3; i++) {
    const m = TRAILING_TAG.exec(t);
    if (!m) break;
    found.push(m[1]);
    t = t.replace(TRAILING, '');
  }
  return found.length ? found.join(', ') : null;
}

type Kind = 'film' | 'stage' | 'class' | 'other';

/** What sort of event this is. Two listings of different kinds are never the same thing, whatever they are called. */
function kindOf(e: LocalEvent): Kind {
  const c = e.categories ?? [];
  if (c.includes('cinema')) return 'film';
  if (c.includes('workshops')) return 'class';
  if (c.includes('music') || c.includes('comedy-theatre')) return 'stage';
  return 'other';
}

// Only films have a strong cross-venue identity in the current feeds.
// A stage title such as "Open Mic" needs both its venue and its discipline.
function identity(e: LocalEvent): string {
  const kind = kindOf(e);
  if (kind === 'film') return kind;
  const venue = e.venue.trim().toLowerCase();
  const town = e.town.trim().toLowerCase();
  if (kind === 'stage') {
    const discipline = e.categories.filter((c) => c === 'music' || c === 'comedy-theatre').sort();
    return JSON.stringify([kind, discipline, venue || e.id, town]);
  }
  return `${kind}|${venue}|${town}`;
}

const near = (e: { distanceKm: number | null }) => (e.distanceKm === null ? Number.POSITIVE_INFINITY : e.distanceKm);

function showing(e: LocalEvent): LocalEventShowing {
  return {
    id: e.id,
    title: e.title,
    format: showingFormat(e.title),
    venue: e.venue,
    town: e.town,
    startDate: e.startDate,
    endDate: e.endDate,
    startTime: e.startTime,
    endTime: e.endTime,
    allDay: e.allDay,
    distanceKm: e.distanceKm,
    distanceApprox: e.distanceApprox,
    free: e.free,
    priceMin: e.priceMin,
    priceMax: e.priceMax,
    currency: e.currency,
    sources: e.sources,
    credits: e.credits ?? [],
    ...(e.publisherCredits ? { publisherCredits: e.publisherCredits } : {}),
    ...(e.times ? { times: e.times } : {}),
    url: e.url,
    bookingUrl: e.bookingUrl,
    status: e.status,
    saved: e.saved,
    calendarEventId: e.calendarEventId,
  };
}

/**
 * One card per film, class or show: the same thing at several venues (or listed once per day) is folded into one
 * lead listing, with the rest under `alsoAt`. Listings only fold when the title and the kind of event agree, and for
 * anything that is not a film or a stage show, the venue too (see `identity`). Cancelled listings stay on their own,
 * so a cancellation is never hidden behind a showing that goes ahead.
 *
 * `lead: 'earliest'` (the by-date list) leads each card with its soonest showing and sorts the cards by that time.
 * `lead: 'nearest'` (the by-category list) leads with the nearest, and a card sits where its first listing was.
 * A film card leads with the nearest cinema's soonest showing in both lists (a cinema whose distance is not known
 * comes after those with one), and in the by-date list sits at that showing's time.
 * Call this before applying any list limit, so the limit cuts the ordered cards.
 */
export function groupShowings(events: LocalEvent[], lead: 'earliest' | 'nearest' = 'nearest'): LocalEvent[] {
  const groups = new Map<string, LocalEvent[]>();
  const order: (string | LocalEvent)[] = [];
  for (const e of events) {
    const title = showingKey(e.title);
    if (!title || e.status === 'cancelled') {
      order.push(e);
      continue;
    }
    const key = `${title}|${identity(e)}`;
    const g = groups.get(key);
    if (g) g.push(e);
    else {
      groups.set(key, [e]);
      order.push(key);
    }
  }
  const byTime = (a: { start?: string; startDate: string; startTime: string | null; venue: string; distanceKm: number | null }, b: typeof a) =>
    a.startDate.localeCompare(b.startDate) || (a.startTime ?? '').localeCompare(b.startTime ?? '') || near(a) - near(b) || a.venue.localeCompare(b.venue);
  const cards = order.map((k) => {
    if (typeof k !== 'string') return k;
    const g = groups.get(k)!;
    if (g.length === 1) return g[0];
    let top = g[0];
    const film = kindOf(top) === 'film';
    const nearestFirst = (a: LocalEvent, b: LocalEvent) => (near(a) === near(b) ? 0 : near(a) - near(b)) || byTime(a, b);
    if (film) {
      for (const e of g) if (nearestFirst(e, top) < 0) top = e;
    } else if (lead === 'earliest') {
      for (const e of g) if (byTime(e, top) < 0) top = e;
    } else {
      // Among equally near listings, the soonest (the input is in date order).
      for (const e of g) if (near(e) < near(top)) top = e;
    }
    const rest = g.filter((e) => e !== top).sort((a, b) => (film || lead === 'nearest' ? nearestFirst(a, b) : byTime(a, b)));
    return { ...top, format: showingFormat(top.title), alsoAt: rest.map(showing) };
  });
  if (lead === 'earliest') cards.sort((a, b) => a.startDate.localeCompare(b.startDate) || (a.startTime ?? '').localeCompare(b.startTime ?? '') || a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
  return cards;
}
