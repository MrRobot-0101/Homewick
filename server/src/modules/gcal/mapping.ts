/**
 * Google event resource ⇄ Homewick event, as pure functions.
 *
 * What crosses: title, description, location, start/end (all-day or timed),
 * the repeat rule and its excluded dates. What does not: category, people,
 * reminders and photo album are Homewick's own and stay in Homewick.
 *
 * Repeats: a Google master event lists `recurrence` lines. Homewick keeps one
 * RRULE (daily / weekly / monthly / yearly) plus excluded dates, so:
 *  - the first RRULE line is used; EXDATE lines become excluded dates;
 *  - RDATE lines and any further RRULE lines are ignored;
 *  - a rule Homewick cannot repeat (hourly, BYHOUR…) leaves the event a one-off
 *    on its first date — and the rule is never written back, so the series
 *    stays intact on the Google side.
 */
import type { EventRecord } from '../calendar/store.js';
import { importRule } from '../calendar/ics.js';
import { hasAnyOccurrence, untilOf, withUntilValue } from '../calendar/recurrence.js';
import { DAY, MAX_YEAR, MIN_YEAR, compactDate, compactTime, dayMs, fromFloat, isValidIsoDate, isValidTimezone, parseInstant, toFloat, toIso } from '../calendar/time.js';
import { addDays } from '../../core/util.js';
import type { GoogleDate, GoogleEvent, GoogleEventBody } from './google.js';

const MAX_TITLE = 200;
const MAX_LOCATION = 300;
const MAX_DESCRIPTION = 5000;
/** The most of a description that is read: room for the markup around the words that are kept. */
const MAX_RAW_DESCRIPTION = 4 * MAX_DESCRIPTION;

/** The fields of a Homewick event that come from Google. */
export interface Draft {
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  start: string;
  end: string;
  rrule: string | null;
  exdates: string[];
  /** Zone a repeating timed event repeats in, when it is not the household's. */
  tz: string | null;
}

export const DRAFT_FIELDS = ['title', 'description', 'location', 'allDay', 'start', 'end', 'rrule', 'exdates', 'tz'] as const;

/** Do two events agree on everything Google can change? */
export const sameContent = (a: Draft, b: Draft): boolean => DRAFT_FIELDS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/**
 * Google lets descriptions carry simple HTML; Homewick shows plain text. A tag never holds another "<", and a run of
 * spaces is looked at from its start only, so that each pattern reads the text once.
 */
export function plainText(value: string): string {
  if (!/<\/?[a-z][^<>]*>|&[a-z#0-9]+;/i.test(value)) return value;
  return value
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|h[1-6]|tr)\s*>/gi, '\n')
    .replace(/<\s*li[^<>]*>/gi, '• ')
    .replace(/<[^<>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
      const code = name[1].toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/(?<![ \t])[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

/** "20261210T100000" / "20261210" → floating milliseconds; null when it is no real date in the years Homewick keeps. */
function compactToFloat(value: string): { float: number; dateOnly: boolean; utc: boolean } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const dateOnly = m[4] === undefined;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const [hour, minute, second] = dateOnly ? [0, 0, 0] : [Number(m[4]), Number(m[5]), Number(m[6])];
  if (!isValidIsoDate(`${m[1]}-${m[2]}-${m[3]}`) || hour > 23 || minute > 59 || second > 60) return null;
  return { float: Date.UTC(year, month - 1, day, hour, minute, second), dateOnly, utc: m[7] === 'Z' };
}

/** The instant a Google date-time stands for (it normally carries an offset; if not, it is wall time in its zone). */
function instantOf(d: GoogleDate | undefined, fallbackZone: string): number | null {
  const value = d?.dateTime;
  if (!value) return null;
  const withOffset = parseInstant(value);
  if (withOffset !== null) return withOffset;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value);
  if (!m) return null;
  const zone = isValidTimezone(d?.timeZone) ? d.timeZone : fallbackZone;
  const ms = fromFloat(zone, Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0)));
  return Number.isNaN(ms) ? null : ms;
}

/** EXDATE lines → excluded occurrence starts in the event's own format. */
function exdatesOf(lines: string[], allDay: boolean, zone: string, startFloat: number): string[] {
  const out = new Set<string>();
  for (const line of lines) {
    if (!/^EXDATE/i.test(line)) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const tzid = /;TZID=([^;:]+)/i.exec(line.slice(0, colon))?.[1];
    const lineZone = isValidTimezone(tzid) ? tzid : zone;
    for (const raw of line.slice(colon + 1).split(',')) {
      const parsed = compactToFloat(raw);
      if (!parsed) continue;
      if (allDay) {
        out.add(new Date(parsed.float).toISOString().slice(0, 10));
      } else if (parsed.dateOnly) {
        // A bare date against a timed series means "the occurrence on that day".
        out.add(toIso(fromFloat(zone, parsed.float + (((startFloat % DAY) + DAY) % DAY))));
      } else {
        out.add(toIso(parsed.utc ? parsed.float : fromFloat(lineZone, parsed.float)));
      }
    }
  }
  return [...out].sort();
}

/**
 * A Google event in Homewick's conventions; null when it cannot be placed on
 * the calendar (no usable start, or a date outside the years Homewick handles).
 */
export function fromGoogle(g: GoogleEvent, householdTz: string): Draft | null {
  const title = (g.summary ?? '').trim().slice(0, MAX_TITLE) || '(No title)';
  const description = plainText((g.description ?? '').slice(0, MAX_RAW_DESCRIPTION)).trim().slice(0, MAX_DESCRIPTION);
  const location = (g.location ?? '').trim().slice(0, MAX_LOCATION);
  const allDay = typeof g.start?.date === 'string' && !g.start?.dateTime;

  let start: string;
  let end: string;
  let zone: string | null = null;
  if (allDay) {
    start = g.start!.date!;
    if (!isValidIsoDate(start)) return null;
    // Google's end date is exclusive; Homewick's is inclusive.
    const last = isValidIsoDate(g.end?.date) ? addDays(g.end.date, -1) : start;
    end = last > start ? last : start;
    if (!isValidIsoDate(end)) return null;
  } else {
    const startMs = instantOf(g.start, householdTz);
    if (startMs === null) return null;
    const endMs = instantOf(g.end, householdTz) ?? startMs;
    start = toIso(startMs);
    end = toIso(Math.max(startMs, endMs));
    zone = isValidTimezone(g.start?.timeZone) ? g.start.timeZone : null;
    const year = new Date(startMs).getUTCFullYear();
    if (year < MIN_YEAR || year > MAX_YEAR || new Date(Math.max(startMs, endMs)).getUTCFullYear() > MAX_YEAR) return null;
  }

  let rrule: string | null = null;
  let exdates: string[] = [];
  let tz: string | null = null;
  const lines = Array.isArray(g.recurrence) ? g.recurrence.filter((l): l is string => typeof l === 'string') : [];
  const ruleLine = lines.find((l) => /^RRULE:/i.test(l));
  if (ruleLine) {
    const eventZone = zone ?? householdTz;
    const startFloat = allDay ? dayMs(start) : toFloat(eventZone, Date.parse(start));
    rrule = importRule(ruleLine.slice(6), allDay, eventZone);
    try {
      // A rule that never lands on a date would make the event invisible: keep it as a one-off instead.
      if (rrule && !hasAnyOccurrence(rrule, startFloat)) rrule = null;
    } catch {
      rrule = null;
    }
    if (rrule) {
      exdates = exdatesOf(lines, allDay, eventZone, startFloat);
      if (!allDay && zone && zone !== householdTz) tz = zone;
    }
  }
  return { title, description, location, allDay, start, end, rrule, exdates, tz };
}

/** Homewick's UNTIL (wall-clock in the event's zone) → RFC 5545's (UTC for timed events, a date for all-day ones). */
function exportRule(rule: string, allDay: boolean, zone: string): string {
  const until = untilOf(rule);
  if (!until) return rule;
  if (allDay) return withUntilValue(rule, compactDate(until.floatMs));
  const utc = fromFloat(zone, until.floatMs);
  return withUntilValue(rule, `${compactDate(utc)}T${compactTime(utc)}Z`);
}

/**
 * The Google-side fields of a Homewick event. `skipExdates` are excluded dates
 * Google already represents as changed or cancelled occurrences of the series
 * (writing them as EXDATE as well would fight with those).
 */
export function toGoogle(e: Pick<EventRecord, 'title' | 'description' | 'location' | 'allDay' | 'start' | 'end' | 'rrule' | 'exdates' | 'tz'>, householdTz: string, skipExdates: ReadonlySet<string> = new Set()): GoogleEventBody {
  const zone = e.tz ?? householdTz;
  let recurrence: string[] | null = null;
  if (e.rrule) {
    recurrence = [`RRULE:${exportRule(e.rrule, e.allDay, zone)}`];
    const excluded = e.exdates.filter((x) => !skipExdates.has(x)).sort();
    if (excluded.length > 0) {
      recurrence.push(
        e.allDay
          ? `EXDATE;VALUE=DATE:${excluded.map((x) => x.replace(/-/g, '')).join(',')}`
          : `EXDATE;TZID=${zone}:${excluded.map((x) => toFloat(zone, Date.parse(x))).map((f) => `${compactDate(f)}T${compactTime(f)}`).join(',')}`,
      );
    }
  }
  return {
    summary: e.title,
    description: e.description,
    location: e.location,
    // The nulls matter in a PATCH: they clear the other form when an event flips between all-day and timed.
    start: e.allDay ? { date: e.start, dateTime: null, timeZone: null } : { dateTime: e.start, timeZone: zone, date: null },
    end: e.allDay ? { date: addDays(e.end, 1), dateTime: null, timeZone: null } : { dateTime: e.end, timeZone: zone, date: null },
    recurrence,
  };
}

/** Canonical text of a body, for "has anything Google cares about changed?". */
export const fingerprint = (body: GoogleEventBody): string => JSON.stringify(body);

/** The fields of `body` that differ from the last agreed state (everything when there is none); null when nothing does. */
export function changedFields(lastAgreed: string | null, body: GoogleEventBody): Partial<GoogleEventBody> | null {
  let last: Partial<Record<keyof GoogleEventBody, unknown>> = {};
  let known = false;
  if (lastAgreed) {
    try {
      last = JSON.parse(lastAgreed) as typeof last;
      known = true;
    } catch {
      /* treat as unknown */
    }
  }
  if (!known) return body;
  const out: Partial<GoogleEventBody> = {};
  for (const key of Object.keys(body) as (keyof GoogleEventBody)[]) {
    if (JSON.stringify(last[key]) !== JSON.stringify(body[key])) Object.assign(out, { [key]: body[key] });
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** A body for creating an event: Google rejects explicit nulls there. */
export function forInsert(body: GoogleEventBody): Record<string, unknown> {
  const strip = (d: GoogleDate): GoogleDate => Object.fromEntries(Object.entries(d).filter(([, v]) => v !== null && v !== undefined));
  const out: Record<string, unknown> = { summary: body.summary, description: body.description, location: body.location, start: strip(body.start), end: strip(body.end) };
  if (body.recurrence) out.recurrence = body.recurrence;
  return out;
}

/**
 * The occurrence of a series that a Google exception replaces, in the
 * series' own start format (IsoDate for all-day, IsoDateTime for timed).
 */
export function originalStartOf(g: GoogleEvent, master: Pick<EventRecord, 'allDay' | 'start' | 'tz'>, householdTz: string): string | null {
  const o = g.originalStartTime;
  if (!o) return null;
  if (master.allDay) {
    const day = o.date ?? o.dateTime?.slice(0, 10);
    return isValidIsoDate(day) ? day : null;
  }
  const zone = master.tz ?? householdTz;
  const ms = instantOf(o, zone);
  if (ms !== null) return toIso(ms);
  if (!isValidIsoDate(o.date)) return null;
  const startFloat = toFloat(zone, Date.parse(master.start));
  return toIso(fromFloat(zone, dayMs(o.date) + (((startFloat % DAY) + DAY) % DAY)));
}
