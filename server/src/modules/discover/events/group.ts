import type { LocalEvent, LocalEventShowing } from '@homewick/shared';

/**
 * Format and screening tags cinemas and venues add to a title ("(2D)", "[Subtitled]", "- IMAX", "Parent & Baby
 * Screening"). They are dropped before titles are compared, so every showing of a film becomes one card.
 */
const TAG = String.raw`2d|3d|4dx|imax|screenx|dbox|d-box|subtitled|subs|audio described|ad|relaxed|autism friendly|dementia friendly|parent (?:and|&) baby|parent (?:and|&) baby screening|senior screening|silver screen|kids club|uncut|original version|ov|re-?release|\d+(?:th|st|nd|rd)? anniversary|u|pg|12a?|15|18`;
const BRACKETED = new RegExp(String.raw`\s*[([](?:${TAG})(?:\s*[,/]\s*(?:${TAG}))*[)\]]`, 'gi');
const TRAILING = new RegExp(String.raw`(?:\s+[-–—|]|\s*:)\s*(?:${TAG})\s*$`, 'i');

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

const near = (e: LocalEvent) => (e.distanceKm === null ? Number.POSITIVE_INFINITY : e.distanceKm);

function showing(e: LocalEvent): LocalEventShowing {
  return {
    id: e.id,
    venue: e.venue,
    town: e.town,
    startDate: e.startDate,
    endDate: e.endDate,
    startTime: e.startTime,
    distanceKm: e.distanceKm,
    distanceApprox: e.distanceApprox,
    status: e.status,
    saved: e.saved,
    calendarEventId: e.calendarEventId,
  };
}

/**
 * One card per title: the same film, class or show at several venues (or listed once per day) is folded into its
 * nearest listing, with the rest under `alsoAt`. The list keeps its order: a group sits where its first listing was.
 * Cancelled listings stay on their own, so a cancellation is never hidden behind a showing that goes ahead.
 */
export function groupShowings(events: LocalEvent[]): LocalEvent[] {
  const groups = new Map<string, LocalEvent[]>();
  const order: (string | LocalEvent)[] = [];
  for (const e of events) {
    const key = showingKey(e.title);
    if (!key || e.status === 'cancelled') {
      order.push(e);
      continue;
    }
    const g = groups.get(key);
    if (g) g.push(e);
    else {
      groups.set(key, [e]);
      order.push(key);
    }
  }
  return order.map((k) => {
    if (typeof k !== 'string') return k;
    const g = groups.get(k)!;
    if (g.length === 1) return g[0];
    // The card shows the nearest listing; among equally near ones, the soonest (the input is in date order).
    let lead = g[0];
    for (const e of g) if (near(e) < near(lead)) lead = e;
    const rest = g
      .filter((e) => e !== lead)
      .sort((a, b) => near(a) - near(b) || a.start.localeCompare(b.start) || a.venue.localeCompare(b.venue));
    return { ...lead, alsoAt: rest.map(showing) };
  });
}
