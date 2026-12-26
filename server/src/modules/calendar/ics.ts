/**
 * iCalendar in and out.
 *
 * In: `parseIcs` turns .ics text (a subscribed feed or an uploaded file) into
 * plain event drafts using node-ical.
 * Out: `buildIcs` renders local events with ical-generator for the household's
 * public subscription URL.
 */
import crypto from 'node:crypto';
import nodeIcal from 'node-ical';
import ical, { ICalAlarmType, type ICalDayJsStub, type ICalEventData } from 'ical-generator';
import type { Category, ID, Member } from '@homewick/shared';
import { addDays, localParts, tzOffsetMs } from '../../core/util.js';
import { birthdayEvent } from './occurrences.js';
import { normaliseRule, untilOf, withUntilValue } from './recurrence.js';
import type { EventRecord } from './store.js';
import { DAY, MAX_YEAR, MIN_YEAR, MINUTE, compactDate, compactTime, dayMs, floatToDate, fromFloat, isValidTimezone, toFloat, toIso } from './time.js';

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/* ═══════════════════════════════ Parsing ═══════════════════════════════ */

/** An event read from an .ics source, already in Homewick's conventions. */
export interface IcsEvent {
  /** Stable identity within its source (UID, plus the RECURRENCE-ID for an overridden occurrence). */
  uid: string;
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  start: string;
  end: string;
  rrule: string | null;
  exdates: string[];
  /** Zone a recurring timed event repeats in, when it is not the household's. */
  tz: string | null;
  /** Minutes before start, from VALARMs (Homewick convention for all-day events). */
  reminders: number[];
}

export const MAX_ICS_EVENTS = 5000;
/** Most excluded dates one repeating event keeps (the latest ones): every read of the calendar carries them all. */
export const MAX_EXDATES = 3000;
/** Every birthday in the household's own feed repeats from this year (a leap year), not from the year of birth. */
const BIRTHDAY_FROM_YEAR = 2000;
const MAX_TITLE = 200;
const MAX_LOCATION = 300;
const MAX_DESCRIPTION = 5000;
/** A UID longer than this is kept as a digest of itself, which still matches when the same calendar is read again. */
export const MAX_UID_LENGTH = 500;
const keptUid = (uid: string): string => (uid.length > MAX_UID_LENGTH ? `long-uid-${crypto.createHash('sha256').update(uid).digest('hex')}` : uid);

/** A UID is one line of text: line breaks and other control characters are taken out. */
const uidText = (uid: string): string => uid.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '');

/** Answers each spelling of a zone once with the zone's own name (null when there is no such zone). */
function zoneNames(): (zone: unknown) => string | null {
  const known = new Map<unknown, string | null>();
  return (zone) => {
    let name = known.get(zone);
    if (name === undefined) {
      name = isValidTimezone(zone) ? new Intl.DateTimeFormat('en-GB', { timeZone: zone }).resolvedOptions().timeZone : null;
      known.set(zone, name);
    }
    return name;
  };
}

type ParsedDate = Date & { tz?: string; dateOnly?: boolean };
interface ParsedEvent {
  type?: string;
  uid?: unknown;
  summary?: unknown;
  description?: unknown;
  location?: unknown;
  status?: unknown;
  start?: ParsedDate;
  end?: ParsedDate;
  datetype?: string;
  rrule?: { toString(): string };
  exdate?: Record<string, ParsedDate>;
  recurrenceid?: ParsedDate;
  recurrences?: Record<string, ParsedEvent>;
  alarms?: { trigger?: unknown }[];
  tzid?: unknown;
}

/** node-ical hands back either a plain string or `{ params, val }` when the property had parameters. */
function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'val' in value && typeof (value as { val: unknown }).val === 'string') {
    return (value as { val: string }).val;
  }
  return '';
}

const isDate = (d: unknown): d is ParsedDate => d instanceof Date && !Number.isNaN(d.getTime());

/**
 * node-ical builds DATE values (and date-times it cannot place) from the
 * server's local clock, so the calendar day / wall time it meant is read back
 * with the local getters — this is undoing the library, not asking what day it is.
 */
const localYmd = (d: Date): string => `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localWallFloat = (d: Date): number =>
  Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());

/** Raw RRULE values by UID (masters only): node-ical's parsed rule loses whether UNTIL was a date or a UTC time. */
function scanRawRules(source: string): Map<string, string> {
  const rules = new Map<string, string>();
  const lines = source.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  let inEvent = false;
  let uid = '';
  let rule = '';
  let override = false;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      inEvent = true;
      uid = '';
      rule = '';
      override = false;
    } else if (line === 'END:VEVENT') {
      if (inEvent && uid && rule && !override) rules.set(uid, rule);
      inEvent = false;
    } else if (inEvent) {
      if (/^UID[;:]/i.test(line)) uid = line.slice(line.indexOf(':') + 1).trim();
      else if (/^RRULE:/i.test(line)) rule = line.slice(6).trim();
      else if (/^RECURRENCE-ID[;:]/i.test(line)) override = true;
    }
  }
  return rules;
}

/** "-PT15M" / "-P1D" / "PT0S" → signed minutes relative to the start (negative = before). Null for anything else. */
function triggerMinutes(trigger: unknown): number | null {
  if (trigger && typeof trigger === 'object' && 'params' in trigger) {
    const params = JSON.stringify((trigger as { params: unknown }).params ?? '');
    if (/RELATED"?[:=]"?END|DATE-TIME/i.test(params)) return null;
  }
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(text(trigger).trim());
  if (!m) return null;
  const minutes = Number(m[2] ?? 0) * 10080 + Number(m[3] ?? 0) * 1440 + Number(m[4] ?? 0) * 60 + Number(m[5] ?? 0) + Math.round(Number(m[6] ?? 0) / 60);
  return m[1] === '-' ? -minutes : minutes;
}

function remindersOf(e: ParsedEvent, allDay: boolean): number[] {
  const out = new Set<number>();
  for (const alarm of e.alarms ?? []) {
    const offset = triggerMinutes(alarm?.trigger);
    if (offset === null) continue;
    // All-day reminders count back from 09:00 on the day; the alarm counts from midnight.
    const before = allDay ? 540 - offset : -offset;
    if (before >= 0 && before <= 43_200) out.add(before);
  }
  return [...out].sort((a, b) => a - b).slice(0, 5);
}

/**
 * Parse .ics text. Throws an Error with a message fit to show a person when
 * the text is not a calendar at all; individual unusable events are skipped.
 */
export function parseIcs(source: string, householdTz: string): IcsEvent[] {
  if (!/BEGIN:VCALENDAR/i.test(source)) throw new Error('That does not look like a calendar (.ics) file');
  let parsed: Record<string, ParsedEvent>;
  try {
    parsed = nodeIcal.sync.parseICS(source) as unknown as Record<string, ParsedEvent>;
  } catch (err) {
    throw new Error(`The calendar could not be read: ${err instanceof Error ? err.message : 'invalid data'}`);
  }
  const components = Object.values(parsed).filter((c): c is ParsedEvent => Boolean(c) && typeof c === 'object');
  const rawRules = scanRawRules(source);

  // Date-times with no zone are placed by node-ical in the file's first VTIMEZONE when it has one.
  const firstZone = components.find((c) => c.type === 'VTIMEZONE');
  const zoneId = firstZone ? (Array.isArray(firstZone.tzid) ? firstZone.tzid[firstZone.tzid.length - 1] : firstZone.tzid) : null;
  const properZone = zoneNames();
  const fileZone = properZone(zoneId);
  const homeZone = properZone(householdTz);

  /** The zone node-ical resolved a date-time in, or null when it fell back to the server clock. */
  const zoneUsed = (d: ParsedDate): string | null => {
    if (d.tz) return properZone(d.tz);
    return fileZone;
  };
  /** The real instant a parsed date-time stands for. */
  const instant = (d: ParsedDate): number => (zoneUsed(d) ? d.getTime() : fromFloat(householdTz, localWallFloat(d)));

  const out: IcsEvent[] = [];
  const seen = new Set<string>();

  const convert = (e: ParsedEvent, overrideOf: string | null): IcsEvent | null => {
    if (!isDate(e.start)) return null;
    if (text(e.status).toUpperCase() === 'CANCELLED') return null;
    const allDay = e.datetype === 'date' || e.start.dateOnly === true;
    const title = text(e.summary).trim().slice(0, MAX_TITLE) || '(No title)';
    const description = text(e.description).trim().slice(0, MAX_DESCRIPTION);
    const location = text(e.location).trim().slice(0, MAX_LOCATION);

    let start: string;
    let end: string;
    let zone: string | null = null;
    if (allDay) {
      start = localYmd(e.start);
      // DTEND is exclusive for all-day events; Homewick's end is inclusive.
      const lastDay = isDate(e.end) ? addDays(localYmd(e.end), -1) : start;
      end = lastDay > start ? lastDay : start;
    } else {
      const startMs = instant(e.start);
      const endMs = isDate(e.end) ? Math.max(startMs, instant(e.end)) : startMs;
      start = toIso(startMs);
      end = toIso(endMs);
      zone = zoneUsed(e.start);
    }
    const year = Number(start.slice(0, 4));
    if (year < MIN_YEAR || year > MAX_YEAR || Number(end.slice(0, 4)) > MAX_YEAR) return null;

    const baseUid = text(e.uid).trim();
    let rrule: string | null = null;
    let exdates: string[] = [];
    let tz: string | null = null;

    if (!overrideOf && e.rrule) {
      const eventZone = zone ?? householdTz;
      const startFloat = allDay ? dayMs(start) : toFloat(eventZone, Date.parse(start));
      rrule = importRule(rawRules.get(baseUid) ?? ruleLine(e.rrule), allDay, eventZone);
      if (rrule) {
        if (!allDay && zone && zone !== homeZone) tz = zone;
        /** An excluded/overridden occurrence, in the event's own start format. */
        const exclusion = (d: ParsedDate): string => {
          if (allDay) return d.dateOnly || !zoneUsed(d) ? localYmd(d) : floatToDate(toFloat(householdTz, d.getTime()));
          // A bare date against a timed series means "the occurrence on that day".
          if (d.dateOnly) return toIso(fromFloat(eventZone, dayMs(localYmd(d)) + (((startFloat % DAY) + DAY) % DAY)));
          return toIso(instant(d));
        };
        const excluded = new Set<string>();
        for (const d of Object.values(e.exdate ?? {})) if (isDate(d)) excluded.add(exclusion(d));
        for (const o of Object.values(e.recurrences ?? {})) if (isDate(o?.recurrenceid)) excluded.add(exclusion(o.recurrenceid));
        const dated = [...excluded].filter((x) => Number(x.slice(0, 4)) >= MIN_YEAR && Number(x.slice(0, 4)) <= MAX_YEAR);
        exdates = dated.sort().slice(-MAX_EXDATES);
      }
    }

    // An event with no UID of its own gets one from its contents. The "hearth-" prefix is kept: these are stored,
    // so a file re-imported later matches what it brought in before instead of adding everything twice.
    const uid =
      (keptUid(uidText(baseUid)) || `hearth-${crypto.createHash('sha1').update(`${title}|${start}|${end}`).digest('hex').slice(0, 20)}`) +
      (overrideOf ? `#${overrideOf}` : '');
    return { uid, title, description, location, allDay, start, end, rrule, exdates, tz, reminders: remindersOf(e, allDay) };
  };

  const push = (ev: IcsEvent | null) => {
    if (!ev || seen.has(ev.uid) || out.length >= MAX_ICS_EVENTS) return;
    seen.add(ev.uid);
    out.push(ev);
  };

  for (const e of components) {
    if (e.type !== 'VEVENT') continue;
    // An override whose series is missing from the file stands alone as a one-off.
    const orphan = isDate(e.recurrenceid) && !e.rrule;
    push(convert(e, orphan ? toIso(e.recurrenceid!.getTime()) : null));
    for (const o of Object.values(e.recurrences ?? {})) {
      if (!o || !isDate(o.recurrenceid)) continue;
      push(convert(o, toIso(o.recurrenceid.getTime())));
    }
  }
  return out;
}

/** The "RRULE:" line out of an rrule object's string form. */
function ruleLine(rule: { toString(): string }): string {
  const line = rule
    .toString()
    .split(/\r?\n/)
    .find((l) => l.startsWith('RRULE:'));
  return line ? line.slice(6) : '';
}

/**
 * A feed's RRULE in Homewick's convention: UNTIL becomes household-style wall
 * time (RFC 5545 gives it in UTC for timed events). Null when the rule is not
 * one Homewick can repeat — the event is then kept as a one-off.
 */
export function importRule(raw: string, allDay: boolean, zone: string): string | null {
  if (!raw) return null;
  try {
    const cleaned = raw
      .split(';')
      .filter((p) => p && !/^(DTSTART|TZID)\b/i.test(p))
      .join(';');
    const m = /(?:^|;)UNTIL=(\d{8})(?:T(\d{6})(Z)?)?(?=;|$)/i.exec(cleaned);
    let rule = cleaned;
    if (m) {
      let value = m[1];
      if (!allDay && m[2]) {
        const [y, mo, d] = [Number(m[1].slice(0, 4)), Number(m[1].slice(4, 6)), Number(m[1].slice(6, 8))];
        const [hh, mi, ss] = [Number(m[2].slice(0, 2)), Number(m[2].slice(2, 4)), Number(m[2].slice(4, 6))];
        const stamp = Date.UTC(y, mo - 1, d, hh, mi, ss);
        const float = m[3] ? toFloat(zone, stamp) : stamp;
        value = `${compactDate(float)}T${compactTime(float)}Z`;
      }
      rule = cleaned.replace(/(^|;)UNTIL=[^;]*/i, `$1UNTIL=${value}`);
    }
    return normaliseRule(rule);
  } catch {
    return null;
  }
}

/* ═══════════════════════════════ Building ══════════════════════════════ */

/**
 * A date-time for ical-generator that prints exactly the wall-clock we mean,
 * whatever timezone the server itself runs in (ical-generator would otherwise
 * format native Dates with the server's local clock).
 */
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

/** A calendar day for ical-generator that no timezone conversion can move. */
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
    return new Date(dayMs(this.date));
  }
  isValid(): boolean {
    return true;
  }
  toJSON(): string {
    return this.date;
  }
}

const UTC_ZONES = new Set(['UTC', 'Etc/UTC', 'Etc/GMT', 'GMT', 'Etc/UCT', 'UCT', 'Etc/Zulu', 'Zulu']);

const offsetText = (ms: number): string => {
  const total = Math.round(Math.abs(ms) / MINUTE);
  return `${ms < 0 ? '-' : '+'}${pad(Math.floor(total / 60))}${pad(total % 60)}`;
};

interface Transition {
  /** Wall-clock (floating) moment the change happens, on the clock in force before it. */
  wall: number;
  before: number;
  after: number;
}

/** Offset changes of a zone within one calendar year (UTC), found by bisection. */
function transitionsIn(tz: string, year: number): Transition[] {
  const out: Transition[] = [];
  const end = Date.UTC(year + 1, 0, 1);
  let t = Date.UTC(year, 0, 1);
  let offset = tzOffsetMs(tz, new Date(t));
  while (t < end) {
    const next = Math.min(t + DAY, end);
    const nextOffset = tzOffsetMs(tz, new Date(next));
    if (nextOffset !== offset) {
      let lo = t;
      let hi = next;
      while (hi - lo > 1000) {
        const mid = Math.floor((lo + hi) / 2000) * 1000;
        if (tzOffsetMs(tz, new Date(mid)) === offset) lo = mid;
        else hi = mid;
      }
      out.push({ wall: hi + offset, before: offset, after: nextOffset });
      offset = nextOffset;
    }
    t = next;
  }
  return out;
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const daysInMonth = (year: number, month0: number): number => new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();

/** "Nth weekday of the month" position of a transition: n = 1..4, or -1 for "last". */
function position(wall: number): { month0: number; weekday: number; nth: number; last: boolean; time: number } {
  const d = new Date(wall);
  const day = d.getUTCDate();
  return {
    month0: d.getUTCMonth(),
    weekday: d.getUTCDay(),
    nth: Math.ceil(day / 7),
    last: day + 7 > daysInMonth(d.getUTCFullYear(), d.getUTCMonth()),
    time: wall - Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), day),
  };
}

const vtimezoneCache = new Map<string, string | null>();

/**
 * A VTIMEZONE block for an IANA zone, derived from the runtime's own timezone
 * data: either a fixed offset or a yearly pair of "nth weekday of month"
 * rules. Null when the zone's changes do not follow such a rule — calendar
 * clients then fall back to the TZID name, which they all recognise.
 */
export function vtimezone(tz: string, now: Date = new Date()): string | null {
  const year = now.getUTCFullYear();
  const key = `${tz}|${year}`;
  const cached = vtimezoneCache.get(key);
  if (cached !== undefined) return cached;

  const build = (): string | null => {
    if (!isValidTimezone(tz)) return null;
    const years = [year, year + 1, year + 2, year + 3, year + 4].map((y) => transitionsIn(tz, y));
    const lines = ['BEGIN:VTIMEZONE', `TZID:${tz}`];
    if (years.every((t) => t.length === 0)) {
      const offset = offsetText(tzOffsetMs(tz, now));
      lines.push('BEGIN:STANDARD', 'DTSTART:19700101T000000', `TZOFFSETFROM:${offset}`, `TZOFFSETTO:${offset}`, 'END:STANDARD');
    } else {
      if (!years.every((t) => t.length === 2)) return null;
      for (const index of [0, 1]) {
        const samples = years.map((t) => position(t[index].wall));
        const first = samples[0];
        const consistent = samples.every((s) => s.month0 === first.month0 && s.weekday === first.weekday && s.time === first.time);
        const sameOffsets = years.every((t) => t[index].before === years[0][index].before && t[index].after === years[0][index].after);
        if (!consistent || !sameOffsets) return null;
        const last = samples.every((s) => s.last);
        if (!last && !samples.every((s) => s.nth === first.nth)) return null;
        const nth = last ? -1 : first.nth;
        // Anchor the rule on its first occurrence in 1970, as published VTIMEZONEs do.
        const dim = daysInMonth(1970, first.month0);
        const matches: number[] = [];
        for (let day = 1; day <= dim; day++) if (new Date(Date.UTC(1970, first.month0, day)).getUTCDay() === first.weekday) matches.push(day);
        const anchorDay = nth === -1 ? matches[matches.length - 1] : matches[nth - 1];
        if (anchorDay === undefined) return null;
        const anchor = Date.UTC(1970, first.month0, anchorDay) + first.time;
        const { before, after } = years[0][index];
        const kind = after > before ? 'DAYLIGHT' : 'STANDARD';
        lines.push(
          `BEGIN:${kind}`,
          `DTSTART:${compactDate(anchor)}T${compactTime(anchor)}`,
          `TZOFFSETFROM:${offsetText(before)}`,
          `TZOFFSETTO:${offsetText(after)}`,
          `RRULE:FREQ=YEARLY;BYMONTH=${first.month0 + 1};BYDAY=${nth}${WEEKDAYS[first.weekday]}`,
          `END:${kind}`,
        );
      }
    }
    lines.push('END:VTIMEZONE');
    return lines.join('\r\n');
  };

  const block = build();
  vtimezoneCache.set(key, block);
  return block;
}

/** Text safe for an unescaped single-line property (ical-generator does not escape the calendar name). */
const oneLine = (s: string): string => s.replace(/[\r\n]+/g, ' ').replace(/[\\;,]/g, (c) => `\\${c}`).trim();

export interface IcsExportInput {
  name: string;
  timezone: string;
  events: EventRecord[];
  categories: Category[];
  members: Member[];
  birthdayCategoryId: ID | null;
}

/** RRULE and EXDATE lines for an event, in strict RFC 5545 form. */
function recurrenceLines(e: Pick<EventRecord, 'allDay' | 'rrule' | 'exdates'>, zone: string | null): string | null {
  if (!e.rrule) return null;
  let rule = e.rrule;
  const until = untilOf(rule);
  if (until) {
    // Stored UNTILs are wall-clock; the file wants a DATE for all-day events and UTC otherwise.
    const utc = fromFloat(zone ?? 'UTC', until.floatMs);
    rule = withUntilValue(rule, e.allDay ? compactDate(until.floatMs) : `${compactDate(utc)}T${compactTime(utc)}Z`);
  }
  const lines = [`RRULE:${rule}`];
  const exdates = [...e.exdates].sort();
  if (exdates.length > 0) {
    if (e.allDay) {
      lines.push(`EXDATE;VALUE=DATE:${exdates.map((d) => d.replace(/-/g, '')).join(',')}`);
    } else if (zone) {
      const walls = exdates.map((x) => toFloat(zone, Date.parse(x))).map((f) => `${compactDate(f)}T${compactTime(f)}`);
      lines.push(`EXDATE;TZID=${zone}:${walls.join(',')}`);
    } else {
      lines.push(`EXDATE:${exdates.map((x) => Date.parse(x)).map((ms) => `${compactDate(ms)}T${compactTime(ms)}Z`).join(',')}`);
    }
  }
  return lines.join('\n');
}

/** The household's local events (and birthdays) as an iCalendar document. */
export function buildIcs(input: IcsExportInput): string {
  const cal = ical({
    name: oneLine(input.name) || 'Homewick',
    prodId: { company: 'Homewick', product: 'Family Hub', language: 'EN' },
    scale: 'GREGORIAN',
    ttl: 3600,
  });
  // No calendar-wide zone (ical-generator would then stop writing UTC stamps); just VTIMEZONE blocks for the zones events use.
  cal.timezone({ name: null, generator: (tz) => vtimezone(tz) });
  cal.x([{ key: 'X-WR-TIMEZONE', value: input.timezone }]);

  const categoryNames = new Map(input.categories.map((c) => [c.id, c.name]));

  const properZone = zoneNames();
  const add = (e: EventRecord): void => {
    const zoneName = properZone(e.tz ?? input.timezone) ?? input.timezone;
    const zone = UTC_ZONES.has(zoneName) ? null : zoneName;
    const created = new Date(e.createdAt);
    const updated = new Date(e.updatedAt);
    const data: ICalEventData = {
      id: uidText(e.uid ?? '') || `${e.id}@homewick`,
      summary: e.title,
      stamp: updated,
      created,
      lastModified: updated,
      sequence: Math.max(0, Math.min(2_000_000_000, Math.floor((updated.getTime() - created.getTime()) / 1000))),
      ...(e.allDay
        ? { allDay: true, start: new DayStamp(e.start), end: new DayStamp(addDays(e.end, 1)) } // DTEND is exclusive
        : { timezone: zone, start: new ZonedStamp(Date.parse(e.start), zone ?? 'UTC'), end: new ZonedStamp(Date.parse(e.end), zone ?? 'UTC') }),
    };
    const repeating = recurrenceLines(e, e.allDay ? null : zone);
    if (repeating) data.repeating = repeating;
    if (e.description) data.description = e.description;
    if (e.location) data.location = e.location;
    // Where it is on the map. Only the point: no costs, and never who is coming.
    if (e.place) data.location = { title: e.location || e.place.name, geo: { lat: e.place.lat, lon: e.place.lon } };
    const category = e.categoryId ? categoryNames.get(e.categoryId) : undefined;
    if (category) data.categories = [{ name: category }];
    if (e.reminders.length > 0) {
      data.alarms = e.reminders.map((minutes) => ({
        type: ICalAlarmType.display,
        // Seconds before the start; all-day reminders are measured back from 09:00 on the day.
        trigger: (e.allDay ? minutes - 540 : minutes) * 60,
        description: e.title,
      }));
    }
    cal.createEvent(data);
  };

  for (const e of input.events) add(e);

  for (const member of input.members) {
    const b = birthdayEvent(member, input.birthdayCategoryId);
    if (!b) continue;
    // The feed gives the day and month only, not the year of birth.
    const leapDay = b.start.endsWith('-02-29');
    const start = `${BIRTHDAY_FROM_YEAR}${b.start.slice(4)}`;
    add({
      ...b,
      start,
      end: start,
      // "Last day of February" keeps a 29 February birthday on the 28th in ordinary years.
      rrule: leapDay ? 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1' : 'FREQ=YEARLY',
      uid: `${b.id}@homewick`,
      tz: null,
      seriesId: null,
      seriesStart: null,
    });
  }

  return cal.toString() + '\r\n';
}
