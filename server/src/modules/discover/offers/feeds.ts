/**
 * ICS feeds for the offers area, served by the local-events feed route at
 * /ical/discover/<household token>/<key>.ics (same secret token, same revocation):
 *
 *   offers-member-events   exclusive member events (all-day, VALUE=DATE)
 *   offers-expiries        offer end dates for saved, member-only and free-ticket offers (all-day)
 *   offers-ballots         ticket ballot closing dates (all-day)
 *   offers-releases        upcoming ticket releases (timed, TZID=Europe/London)
 *
 * Never codes: an item carries the title, provider, place, terms (codes are scrubbed before storage) and the
 * link. A saving appears only when the household checked the standard price. A withdrawn offer stays in the
 * feed as STATUS:CANCELLED (SEQUENCE up) so subscribed calendars drop it.
 */
import { addDays } from '../../../core/util.js';
import { buildFeed, type FeedItem } from '../feeds/ics.js';
import { hash } from '../text.js';
import { NOT_CHECKED_NOTE, savingCheck } from './saving.js';
import { calendarEntries, type CalendarEntry, type OffersContext } from './service.js';
import type { OfferCalendarItem } from '@homewick/shared';

export const OFFER_FEEDS: { key: string; layer: OfferCalendarItem['layer']; label: string; description: string }[] = [
  { key: 'offers-member-events', layer: 'member-events', label: 'Exclusive member events', description: 'Member-only days and events found by Homewick Discover' },
  { key: 'offers-expiries', layer: 'expiries', label: 'Offer end dates', description: 'When saved, member-only and free-ticket offers end' },
  { key: 'offers-ballots', layer: 'ballots', label: 'Ticket ballot deadlines', description: 'When free-ticket ballots close' },
  { key: 'offers-releases', layer: 'releases', label: 'Upcoming ticket releases', description: 'When member or free tickets go on sale' },
];

const LAYER_FLAG: Record<OfferCalendarItem['layer'], 'memberEvents' | 'expiries' | 'ballots' | 'releases'> = {
  'member-events': 'memberEvents',
  expiries: 'expiries',
  ballots: 'ballots',
  releases: 'releases',
};

function describe(e: CalendarEntry, ctx: OffersContext, origin: string): string {
  const o = e.row;
  const saving = savingCheck(o, ctx.checks, ctx.dayLabel);
  const lines = [
    o.provider ? `From ${o.provider}.` : '',
    o.membershipKey ? 'Members only.' : '',
    o.verification === 'needs-checking' ? 'Needs checking: confirm the details with the provider.' : '',
    saving.status === 'confirmed' || saving.status === 'not-verified' ? saving.note : o.standardPrice !== null || o.percentSaved !== null ? NOT_CHECKED_NOTE : '',
    o.restrictions,
    `In Homewick: ${origin}/discover/offers?offer=${o.id}`,
  ];
  return lines.filter(Boolean).join('\n');
}

export function toFeedItem(e: CalendarEntry, ctx: OffersContext, origin: string): FeedItem {
  const { item, row } = e;
  const timed = item.layer === 'releases' && !!item.at;
  return {
    // One stable UID per offer and layer: the offer's own uid hashed with the layer.
    uid: `${hash(`${row.uid}|${item.layer}`, 24)}@homewick`,
    title: item.title,
    description: describe(e, ctx, origin),
    allDay: !timed,
    start: timed ? item.at! : item.startDate,
    end: timed ? null : item.endDate,
    location: [row.venue, row.town].filter(Boolean).join(', '),
    url: item.url || null,
    categories: ['Offers'],
    status: row.status === 'withdrawn' ? 'cancelled' : 'scheduled',
    sequence: row.sequence,
    created: row.firstSeenAt,
    updated: row.updatedAt,
    geo: row.latitude !== null && row.longitude !== null ? { lat: row.latitude, lon: row.longitude } : null,
  };
}

/** The .ics text for one offers feed. */
export function buildOfferFeed(key: string, ctx: OffersContext, origin: string): string {
  const feed = OFFER_FEEDS.find((f) => f.key === key);
  if (!feed) throw new Error(`Unknown offers feed ${key}`);
  const from = addDays(ctx.today, -7);
  const to = addDays(ctx.today, 400);
  const only = { memberEvents: false, expiries: false, ballots: false, releases: false, [LAYER_FLAG[feed.layer]]: true };
  const entries = calendarEntries(ctx, from, to, only, { withdrawn: true }).slice(0, 2000);
  return buildFeed({
    name: `Homewick: ${feed.label}`,
    description: `${feed.description} (suggestions only, not the family calendar)`,
    timezone: ctx.tz,
    items: entries.map((e) => toFeedItem(e, ctx, origin)),
  });
}
