import { parseIcs } from '../../../calendar/ics.js';
import { expand, withRepeatBudget } from '../../../calendar/recurrence.js';
import { fromFloat, toFloat } from '../../../calendar/time.js';
import { addDays } from '../../../../core/util.js';
import { hash, MAX_URL_LENGTH } from '../../text.js';
import { SourceError, type SourceAdapter, type SourceContext, type SourcedEvent } from '../types.js';

/**
 * Community calendars: public ICS (iCalendar) feeds an admin adds (a village hall, a parkrun, a church, a
 * council's events calendar). Official feeds published for subscribing, so reading them is what they are for.
 * Each feed is fetched with If-None-Match/If-Modified-Since; repeating events are expanded inside the window
 * (at most 60 occurrences a series). RSS is not accepted: RSS items carry a publication date, not an event date.
 */

const MAX_OCCURRENCES = 60;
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
  feeds: Record<string, { etag: string | null; lastModified: string | null; items: SourcedEvent[] }>;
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

function eventsInWindow(events: ReturnType<typeof parseIcs>, feedUrl: string, ctx: Pick<SourceContext, 'timezone' | 'window'>): SourcedEvent[] {
  let out: SourcedEvent[] = [];
  const key = hash(feedUrl, 8);
  for (const e of events) {
    const uid = e.uid.length > MAX_UID_IN_ID ? hash(e.uid, 32) : e.uid;
    const link = e.description.match(/https?:\/\/\S+/)?.[0] ?? '';
    const base = {
      title: e.title,
      description: e.description.slice(0, MAX_DESCRIPTION) || null,
      venue: e.location ? e.location.split(',')[0] : null,
      address: e.location || null,
      url: link && link.length <= MAX_URL_LENGTH ? link : feedUrl,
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
      const floats = expand(e.rrule, Date.parse(`${e.start}T00:00:00Z`), Date.parse(`${ctx.window.from}T00:00:00Z`), Date.parse(`${ctx.window.to}T00:00:00Z`), MAX_OCCURRENCES);
      for (const f of floats) {
        const d = new Date(f).toISOString().slice(0, 10);
        if (e.exdates.includes(d)) continue;
        one(d, addDays(d, span), `@${d}`);
      }
    } else {
      const zone = e.tz ?? ctx.timezone;
      const durMs = Date.parse(e.end) - Date.parse(e.start);
      const dtFloat = toFloat(zone, Date.parse(e.start));
      const floats = expand(e.rrule, dtFloat, toFloat(zone, ctx.window.fromUtc.getTime()), toFloat(zone, ctx.window.toUtc.getTime()), MAX_OCCURRENCES);
      for (const f of floats) {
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
      const url = raw.replace(/^webcals?:\/\//i, 'https://');
      const prev = cursor.feeds[url];
      // A feed whose list was cut is read afresh even when unchanged, so later events move up as earlier ones pass.
      const unchanged = prev && prev.items.length < MAX_ITEMS_PER_FEED ? prev : undefined;
      try {
        const res = await ctx.fetch(url, { accept: 'text/calendar, text/plain;q=0.8', etag: unchanged?.etag, lastModified: unchanged?.lastModified });
        const list = res.status === 304 && prev ? keepSoonest(prev.items, ctx.window) : icsToEvents(res.text, url, ctx);
        next.feeds[url] = { etag: res.etag ?? (res.status === 304 ? prev?.etag ?? null : null), lastModified: res.lastModified ?? (res.status === 304 ? prev?.lastModified ?? null : null), items: list };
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
