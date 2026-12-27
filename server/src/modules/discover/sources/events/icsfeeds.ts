import { parseIcs } from '../../../calendar/ics.js';
import { expand, withRepeatBudget } from '../../../calendar/recurrence.js';
import { fromFloat, toFloat } from '../../../calendar/time.js';
import { addDays } from '../../../../core/util.js';
import { decodeEntities, hash, MAX_URL_LENGTH } from '../../text.js';
import { SourceError, type SourceAdapter, type SourceContext, type SourcedEvent } from '../types.js';

/**
 * Community calendars: public ICS (iCalendar) feeds an admin adds (a village hall, a parkrun, a church, a
 * council's events calendar). Official feeds published for subscribing, so reading them is what they are for.
 * Each feed is fetched with If-None-Match/If-Modified-Since; repeating events are expanded inside the window
 * (at most 60 occurrences a series). RSS is not accepted: RSS items carry a publication date, not an event date.
 */

const MAX_OCCURRENCES = 60;
/** An unchanged feed is read again in full after this many days, so that its repeating events carry on. */
const REREAD_AFTER_DAYS = 7;
/** How far back an occurrence that is still going on may have started, at most. */
const MAX_LEAD_DAYS = 366;
const DAY_MS = 86_400_000;
/** The most events taken from one feed, and from all the feeds in one run. Real calendars hold far fewer. */
export const MAX_ITEMS_PER_FEED = 2000;
export const MAX_ITEMS_PER_RUN = 10_000;
/**
 * The longest id and description kept for an event. Each is copied to every occurrence of a series and saved with the
 * source, so a longer id is replaced by a digest and a longer description is cut.
 */
const MAX_UID_IN_ID = 250;
const MAX_DESCRIPTION = 4000;

interface FeedCursor {
  v: 1;
  /** `read` is the day the feed's text was last worked through. */
  feeds: Record<string, { etag: string | null; lastModified: string | null; items: SourcedEvent[]; read?: string }>;
}

/** Those still going on from before `from`, and then at most MAX_OCCURRENCES more. */
const firstFew = (floats: number[], from: number): number[] => floats.slice(0, floats.filter((f) => f < from).length + MAX_OCCURRENCES);

export const feedAddress = (line: string): string => line.replace(/^webcals?:\/\//i, 'https://');
/** The start of every id from one feed. */
const feedKey = (url: string): string => hash(url, 8);

/**
 * The first web address in a description that may hold HTML: a link's `href` if there is one, else an address in the
 * words, without the punctuation or bracket that ends the sentence. Empty when there is none that can be opened.
 */
function linkIn(description: string): string {
  const text = decodeEntities(description);
  let url = /\bhref\s*=\s*["']?\s*(https?:\/\/[^\s<>"']+)/i.exec(text)?.[1] ?? '';
  if (!url) {
    url = /https?:\/\/[^\s<>"']+/i.exec(text)?.[0] ?? '';
    // A closing bracket belongs to the address only when it has an opening one: ".../Fair_(village)".
    let spare = 0;
    for (const c of url) spare += c === ')' || c === ']' ? 1 : c === '(' || c === '[' ? -1 : 0;
    let end = url.length;
    while (end > 0) {
      const c = url[end - 1]!;
      if ((c === ')' || c === ']') && spare > 0) spare -= 1;
      else if (!'.,;:!?'.includes(c)) break;
      end -= 1;
    }
    url = url.slice(0, end);
  }
  if (!url || url.length > MAX_URL_LENGTH) return '';
  try {
    new URL(url);
    return url;
  } catch {
    return '';
  }
}

/**
 * Cuts an over-long list to the soonest MAX_ITEMS_PER_FEED events that can still fall inside the window (a day's
 * margin covers time zones). A list within the limit is left exactly as it is.
 */
function keepSoonest(list: SourcedEvent[], window: SourceContext['window']): SourcedEvent[] {
  if (list.length <= MAX_ITEMS_PER_FEED) return list;
  const from = addDays(window.from, -1);
  const to = addDays(window.to, 1);
  return list
    .filter((e) => (e.end ?? e.start).slice(0, 10) >= from && e.start.slice(0, 10) <= to)
    .sort((a, b) => a.start.localeCompare(b.start))
    .slice(0, MAX_ITEMS_PER_FEED);
}

/**
 * The events in one feed. Throws TooMuchRepeating when its repeat rules would take more working through than one
 * sync may spend (the same allowance as a subscribed calendar); the feed then counts as one that could not be read.
 */
export function icsToEvents(text: string, feedUrl: string, ctx: Pick<SourceContext, 'timezone' | 'window'>): SourcedEvent[] {
  const events = parseIcs(text, ctx.timezone);
  return withRepeatBudget(() => eventsInWindow(events, feedUrl, ctx));
}

/** The website a feed is on, for events that have no link of their own. */
export const siteOf = (feedUrl: string): string => `${new URL(feedUrl).origin}/`;

function eventsInWindow(events: ReturnType<typeof parseIcs>, feedUrl: string, ctx: Pick<SourceContext, 'timezone' | 'window'>): SourcedEvent[] {
  let out: SourcedEvent[] = [];
  const key = feedKey(feedUrl);
  for (const e of events) {
    const uid = e.uid.length > MAX_UID_IN_ID ? hash(e.uid, 32) : e.uid;
    const base = {
      title: e.title,
      description: e.description.slice(0, MAX_DESCRIPTION) || null,
      venue: e.location ? e.location.split(',')[0] : null,
      address: e.location || null,
      url: linkIn(e.description) || siteOf(feedUrl),
      tags: [] as string[],
    };
    const one = (start: string, end: string, suffix: string) => {
      out.push({ ...base, sourceEventId: `${key}:${uid}${suffix}`, allDay: e.allDay, start, end, timezone: e.tz ?? ctx.timezone });
      // Trimmed as the list grows, so it never holds much more than the limit.
      if (out.length >= 2 * MAX_ITEMS_PER_FEED) out = keepSoonest(out, ctx.window);
    };
    if (!e.rrule) {
      one(e.start, e.end, '');
      continue;
    }
    if (e.allDay) {
      const span = Math.round((Date.parse(`${e.end}T00:00:00Z`) - Date.parse(`${e.start}T00:00:00Z`)) / 86_400_000);
      // One that started before today and is still going on is listed too.
      const lead = Math.min(MAX_LEAD_DAYS, Math.max(0, span));
      const from = Date.parse(`${ctx.window.from}T00:00:00Z`);
      const floats = expand(e.rrule, Date.parse(`${e.start}T00:00:00Z`), from - lead * DAY_MS, Date.parse(`${ctx.window.to}T00:00:00Z`), MAX_OCCURRENCES + lead);
      for (const f of firstFew(floats, from)) {
        const d = new Date(f).toISOString().slice(0, 10);
        if (e.exdates.includes(d)) continue;
        one(d, addDays(d, span), `@${d}`);
      }
    } else {
      const zone = e.tz ?? ctx.timezone;
      const durMs = Date.parse(e.end) - Date.parse(e.start);
      const dtFloat = toFloat(zone, Date.parse(e.start));
      const leadMs = Math.min(MAX_LEAD_DAYS * DAY_MS, Math.max(0, durMs));
      const after = toFloat(zone, ctx.window.fromUtc.getTime() - leadMs);
      const floats = expand(e.rrule, dtFloat, after, toFloat(zone, ctx.window.toUtc.getTime()), MAX_OCCURRENCES + Math.ceil(leadMs / DAY_MS) + 1);
      for (const f of firstFew(floats, toFloat(zone, ctx.window.fromUtc.getTime()))) {
        const startMs = fromFloat(zone, f);
        const iso = new Date(startMs).toISOString();
        if (e.exdates.includes(iso)) continue;
        one(iso, new Date(startMs + Math.max(0, durMs)).toISOString(), `@${iso}`);
      }
    }
  }
  return keepSoonest(out, ctx.window);
}

export const icsFeeds: SourceAdapter<SourcedEvent> = {
  id: 'icsfeeds',
  label: 'Community calendars (ICS)',
  kind: 'events',
  method: 'feed',
  homepage: 'https://datatracker.ietf.org/doc/html/rfc5545',
  terms: 'Public iCalendar feeds published for subscribing. Add only feeds whose owners publish them for public use.',
  configSpec: {
    label: 'Calendar feed addresses',
    help: 'One public .ics address per line (webcal:// works too). Community groups, venues and councils often publish one.',
    placeholder: 'https://example.org/events.ics',
    urls: true,
    maxLines: 20,
    required: true,
  },
  minIntervalMinutes: 360,
  enabledByDefault: true,
  verified: false,
  priority: 0,
  stillListed(config) {
    const keys = new Set(config.map((line) => feedKey(feedAddress(line))));
    return (sourceEventId) => keys.has(sourceEventId.slice(0, sourceEventId.indexOf(':')));
  },
  async fetch(ctx: SourceContext) {
    let cursor: FeedCursor = { v: 1, feeds: {} };
    try {
      const c = ctx.cursor ? (JSON.parse(ctx.cursor) as FeedCursor) : null;
      if (c?.v === 1 && c.feeds) cursor = c;
    } catch {
      /* fresh */
    }
    // A saved list holding longer texts than are kept now is read afresh.
    for (const [url, feed] of Object.entries(cursor.feeds)) {
      if (feed.items.some((i) => i.sourceEventId.length > 300 || (i.description?.length ?? 0) > MAX_DESCRIPTION)) delete cursor.feeds[url];
      // Saved lists the same way: an event without a link of its own gets the calendar's website.
      for (const i of feed.items) if (i.url === url) i.url = siteOf(url);
    }
    const next: FeedCursor = { v: 1, feeds: {} };
    const items: SourcedEvent[] = [];
    let failed = 0;
    let cut = false;
    const take = (list: SourcedEvent[]) => {
      const room = MAX_ITEMS_PER_RUN - items.length;
      // A full list may have had more: the run then does not count as the complete listing.
      if (list.length >= MAX_ITEMS_PER_FEED || list.length > room) cut = true;
      for (const item of list.slice(0, room)) items.push(item);
    };
    for (const raw of ctx.config) {
      const url = feedAddress(raw);
      const prev = cursor.feeds[url];
      // A feed whose list was cut, or was worked out more than a week ago, is read afresh even when unchanged, so that
      // later events move up as earlier ones pass.
      const recent = !!prev?.read && prev.read > addDays(ctx.window.from, -REREAD_AFTER_DAYS);
      const unchanged = prev && recent && prev.items.length < MAX_ITEMS_PER_FEED ? prev : undefined;
      try {
        const res = await ctx.fetch(url, { accept: 'text/calendar, text/plain;q=0.8', etag: unchanged?.etag, lastModified: unchanged?.lastModified });
        const list = res.status === 304 && prev ? keepSoonest(prev.items, ctx.window) : icsToEvents(res.text, url, ctx);
        next.feeds[url] = {
          etag: res.etag ?? (res.status === 304 ? prev?.etag ?? null : null),
          lastModified: res.lastModified ?? (res.status === 304 ? prev?.lastModified ?? null : null),
          items: list,
          read: res.status === 304 && prev ? prev.read : ctx.window.from,
        };
        take(list);
      } catch (err) {
        failed += 1;
        if (prev) {
          const list = keepSoonest(prev.items, ctx.window);
          next.feeds[url] = { ...prev, items: list };
          take(list);
        }
        ctx.log('community feed failed', { reason: err instanceof Error ? err.message : String(err) });
      }
    }
    if (failed && failed === ctx.config.length) throw new SourceError(`None of the ${failed} feeds could be read`);
    const note = `${ctx.config.length} feeds${failed ? `, ${failed} failed` : ''}${cut ? '. There were too many events to collect them all' : ''}`;
    return { items, cursor: JSON.stringify(next), complete: failed === 0 && !cut, note };
  },
};
