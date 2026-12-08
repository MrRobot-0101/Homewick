import { parseIcs } from '../../../calendar/ics.js';
import { expand } from '../../../calendar/recurrence.js';
import { fromFloat, toFloat } from '../../../calendar/time.js';
import { addDays } from '../../../../core/util.js';
import { hash } from '../../text.js';
import { SourceError, type SourceAdapter, type SourceContext, type SourcedEvent } from '../types.js';

/**
 * Community calendars: public ICS (iCalendar) feeds an admin adds (a village hall, a parkrun, a church, a
 * council's events calendar). Official feeds published for subscribing, so reading them is what they are for.
 * Each feed is fetched with If-None-Match/If-Modified-Since; repeating events are expanded inside the window
 * (at most 60 occurrences a series). RSS is not accepted: RSS items carry a publication date, not an event date.
 */

const MAX_OCCURRENCES = 60;

interface FeedCursor {
  v: 1;
  feeds: Record<string, { etag: string | null; lastModified: string | null; items: SourcedEvent[] }>;
}

export function icsToEvents(text: string, feedUrl: string, ctx: Pick<SourceContext, 'timezone' | 'window'>): SourcedEvent[] {
  const events = parseIcs(text, ctx.timezone);
  const out: SourcedEvent[] = [];
  const key = hash(feedUrl, 8);
  for (const e of events) {
    const base = {
      title: e.title,
      description: e.description || null,
      venue: e.location ? e.location.split(',')[0] : null,
      address: e.location || null,
      url: /^https?:\/\//.test(e.description.match(/https?:\/\/\S+/)?.[0] ?? '') ? e.description.match(/https?:\/\/\S+/)![0] : feedUrl,
      tags: [] as string[],
    };
    const one = (start: string, end: string, suffix: string) =>
      out.push({ ...base, sourceEventId: `${key}:${e.uid}${suffix}`, allDay: e.allDay, start, end, timezone: e.tz ?? ctx.timezone });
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
  return out;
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
    const next: FeedCursor = { v: 1, feeds: {} };
    const items: SourcedEvent[] = [];
    let failed = 0;
    for (const raw of ctx.config) {
      const url = raw.replace(/^webcals?:\/\//i, 'https://');
      const prev = cursor.feeds[url];
      try {
        const res = await ctx.fetch(url, { accept: 'text/calendar, text/plain;q=0.8', etag: prev?.etag, lastModified: prev?.lastModified });
        const list = res.status === 304 && prev ? prev.items : icsToEvents(res.text, url, ctx);
        next.feeds[url] = { etag: res.etag ?? (res.status === 304 ? prev?.etag ?? null : null), lastModified: res.lastModified ?? (res.status === 304 ? prev?.lastModified ?? null : null), items: list };
        items.push(...list);
      } catch (err) {
        failed += 1;
        if (prev) {
          next.feeds[url] = prev;
          items.push(...prev.items);
        }
        ctx.log('community feed failed', { reason: err instanceof Error ? err.message : String(err) });
      }
    }
    if (failed && failed === ctx.config.length) throw new SourceError(`None of the ${failed} feeds could be read`);
    return { items, cursor: JSON.stringify(next), complete: failed === 0, note: `${ctx.config.length} feeds${failed ? `, ${failed} failed` : ''}` };
  },
};
