import ical, { ICalEventStatus, type ICalDayJsStub, type ICalEventData } from 'ical-generator';
import { addDays, localParts } from '../../../core/util.js';
import { vtimezone } from '../../calendar/ics.js';

/**
 * iCalendar output for Discover feeds (events here; offers reuse `buildFeed`). Built with ical-generator like
 * the household feed, checked against RFC 5545 and the known client quirks:
 *   - every timed event has DTSTART/DTEND with TZID=Europe/London and a VTIMEZONE block (never floating times);
 *   - all-day and multi-day events are VALUE=DATE with an exclusive DTEND;
 *   - UID is stable (`<hash>@hearth`); SEQUENCE increments on every change; DTSTAMP/LAST-MODIFIED = last change;
 *   - STATUS:CANCELLED for cancellations (kept in the feed so subscribed calendars update), TENTATIVE + a
 *     "Postponed:" title for postponed events;
 *   - X-WR-CALNAME / X-WR-CALDESC / X-WR-TIMEZONE, and REFRESH-INTERVAL + X-PUBLISHED-TTL (6 hours) so Apple,
 *     Google and Outlook poll at a sensible rate. Lines are folded at 75 octets and text escaped by the library.
 */

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

class ZonedStamp implements ICalDayJsStub {
  constructor(
    private readonly ms: number,
    private readonly zone: string,
  ) {}
  tz(zone?: string): ICalDayJsStub {
    return zone ? new ZonedStamp(this.ms, zone) : this;
  }
  utc(): ICalDayJsStub {
    return new ZonedStamp(this.ms, 'UTC');
  }
  format(fmt?: string): string {
    const p = localParts(this.zone, new Date(this.ms));
    const date = `${pad(p.year, 4)}${pad(p.month)}${pad(p.day)}`;
    const time = `${pad(p.hour)}${pad(p.minute)}${pad(p.second)}`;
    if (fmt === 'YYYYMMDD') return date;
    if (fmt === 'HHmmss') return time;
    return `${date}T${time}`;
  }
  toDate(): Date {
    return new Date(this.ms);
  }
  isValid(): boolean {
    return !Number.isNaN(this.ms);
  }
  toJSON(): string {
    return new Date(this.ms).toISOString();
  }
}

class DayStamp implements ICalDayJsStub {
  constructor(private readonly date: string) {}
  tz(): ICalDayJsStub {
    return this;
  }
  utc(): ICalDayJsStub {
    return this;
  }
  format(fmt?: string): string {
    const date = this.date.replace(/-/g, '');
    if (fmt === 'YYYYMMDD') return date;
    if (fmt === 'HHmmss') return '000000';
    return `${date}T000000`;
  }
  toDate(): Date {
    return new Date(`${this.date}T00:00:00Z`);
  }
  isValid(): boolean {
    return true;
  }
  toJSON(): string {
    return this.date;
  }
}

export interface FeedItem {
  uid: string;
  title: string;
  description: string;
  allDay: boolean;
  /** All-day: local dates (end inclusive). Timed: UTC instants (end may be null). */
  start: string;
  end: string | null;
  location: string;
  url: string | null;
  categories: string[];
  status: 'scheduled' | 'cancelled' | 'postponed' | 'rescheduled';
  sequence: number;
  created: string;
  updated: string;
  geo?: { lat: number; lon: number } | null;
}

export interface FeedInput {
  name: string;
  description: string;
  timezone: string;
  items: FeedItem[];
  /** Seconds between client refreshes. Default 6 hours. */
  ttlSeconds?: number;
}

const oneLine = (s: string): string => s.replace(/[\r\n]+/g, ' ').trim();

export function buildFeed(input: FeedInput): string {
  const cal = ical({
    name: oneLine(input.name),
    description: oneLine(input.description),
    prodId: { company: 'Homewick', product: 'Discover', language: 'EN' },
    scale: 'GREGORIAN',
    ttl: input.ttlSeconds ?? 6 * 3600,
  });
  cal.timezone({ name: null, generator: (tz) => vtimezone(tz) });
  cal.x([{ key: 'X-WR-TIMEZONE', value: input.timezone }]);
  for (const it of input.items) {
    const status = it.status === 'cancelled' ? ICalEventStatus.CANCELLED : it.status === 'postponed' ? ICalEventStatus.TENTATIVE : ICalEventStatus.CONFIRMED;
    const prefix = it.status === 'cancelled' ? 'Cancelled: ' : it.status === 'postponed' ? 'Postponed: ' : '';
    const updated = new Date(it.updated);
    let when: Pick<ICalEventData, 'start' | 'end' | 'allDay' | 'timezone'>;
    if (it.allDay) {
      const last = it.end && it.end >= it.start ? it.end : it.start;
      when = { allDay: true, start: new DayStamp(it.start), end: new DayStamp(addDays(last, 1)) };
    } else {
      const startMs = Date.parse(it.start);
      // No end given: an hour, so every client shows a block rather than a zero-length line.
      const endMs = it.end ? Math.max(Date.parse(it.end), startMs) : startMs + 3_600_000;
      when = { timezone: input.timezone, start: new ZonedStamp(startMs, input.timezone), end: new ZonedStamp(endMs, input.timezone) };
    }
    const data: ICalEventData = {
      id: it.uid,
      summary: `${prefix}${it.title}`,
      stamp: updated,
      created: new Date(it.created),
      lastModified: updated,
      sequence: Math.max(0, Math.min(2_000_000_000, it.sequence)),
      status,
      ...when,
    };
    if (it.description) data.description = it.description;
    if (it.location) data.location = it.geo ? { title: it.location, geo: it.geo } : it.location;
    if (it.url) data.url = it.url;
    if (it.categories.length) data.categories = it.categories.map((name) => ({ name }));
    cal.createEvent(data);
  }
  return cal.toString();
}
