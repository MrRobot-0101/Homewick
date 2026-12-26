/**
 * Calendar time maths.
 *
 * Two clocks are in play:
 *  - real instants (UTC milliseconds) — what timed events are stored as;
 *  - "floating" wall-clock time: the local date and time of an instant in some
 *    timezone, re-expressed as if it were UTC. Recurrence is expanded on the
 *    floating clock so a weekly 09:00 event stays at 09:00 on the wall across
 *    daylight-saving changes, then each occurrence is converted back to a real
 *    instant with `zonedToUtc`.
 */
import { MAX_YEAR, MIN_YEAR, addDays, badRequest, isCalendarDay, isRealDay, localDate, tzOffsetMs, zonedToUtc } from '../../core/util.js';

export const MINUTE = 60_000;
export const DAY = 86_400_000;

/** Events outside this window are refused: nothing sensible lives there and it bounds recurrence expansion. */
export { MAX_YEAR, MIN_YEAR };

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** A real calendar day in `YYYY-MM-DD` form (rejects 2026-02-30) within the years Homewick keeps. */
export function isValidIsoDate(s: unknown): s is string {
  return isCalendarDay(s);
}

const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;

/** Milliseconds of an ISO date-time that names its offset ("…Z" or "…+01:00"); null when it is not one. */
export function parseInstant(s: unknown): number | null {
  if (typeof s !== 'string' || !INSTANT_RE.test(s) || !isRealDay(s.slice(0, 10))) return null;
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) return null;
  const year = new Date(ms).getUTCFullYear();
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  return ms;
}

export const toIso = (ms: number): string => new Date(ms).toISOString();

/** UTC-midnight milliseconds of an IsoDate — the floating-clock position of that day. */
export function dayMs(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** IsoDate of a floating-clock position. */
export const floatToDate = (floatMs: number): string => new Date(floatMs).toISOString().slice(0, 10);

export const diffDays = (from: string, to: string): number => Math.round((dayMs(to) - dayMs(from)) / DAY);

/** Real instant → floating wall-clock milliseconds in `tz`. */
export function toFloat(tz: string, utcMs: number): number {
  return utcMs + tzOffsetMs(tz, new Date(utcMs));
}

/** Floating wall-clock milliseconds in `tz` → real instant (DST-safe via `zonedToUtc`). */
export function fromFloat(tz: string, floatMs: number): number {
  const rest = ((floatMs % MINUTE) + MINUTE) % MINUTE;
  const iso = new Date(floatMs - rest).toISOString();
  return zonedToUtc(tz, iso.slice(0, 10), iso.slice(11, 16)).getTime() + rest;
}

/** `YYYYMMDD` of a floating position. */
export function compactDate(floatMs: number): string {
  const d = new Date(floatMs);
  return `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

/** `HHMMSS` of a floating position. */
export function compactTime(floatMs: number): string {
  const d = new Date(floatMs);
  return `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

/** Zone names come from files and feeds too: none is this long, and only so many answers are remembered. */
const MAX_ZONE_NAME = 64;
const ZONES_KEPT = 1000;
const tzValidity = new Map<string, boolean>();
/** True when the runtime knows this IANA zone. */
export function isValidTimezone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > MAX_ZONE_NAME) return false;
  let ok = tzValidity.get(tz);
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: tz });
      ok = true;
    } catch {
      ok = false;
    }
    if (tzValidity.size >= ZONES_KEPT) tzValidity.clear();
    tzValidity.set(tz, ok);
  }
  return ok;
}

/** A queried window, as instants and as household-local days. */
export interface Range {
  /** Inclusive start instant. */
  fromMs: number;
  /** Exclusive end instant (equal to `fromMs` for a point-in-time query). */
  toMs: number;
  /** First and last household-local days the window touches (inclusive). */
  firstDay: string;
  lastDay: string;
}

/** Longest window a single query may expand. */
export const MAX_RANGE_DAYS = 5 * 366;

function parseBound(tz: string, value: unknown, edge: 'from' | 'to'): number {
  if (isValidIsoDate(value)) {
    // A date bound means the whole household-local day: `to` runs to the start of the next day.
    return zonedToUtc(tz, edge === 'from' ? value : addDays(value, 1)).getTime();
  }
  const ms = parseInstant(value);
  if (ms === null) throw badRequest(`"${edge}" must be a date (YYYY-MM-DD) or a UTC date-time`);
  return ms;
}

/**
 * Turn `from`/`to` (IsoDate or IsoDateTime each) into a range. With `clamp`
 * an over-long window is shortened instead of refused (cross-module callers).
 */
export function parseRange(tz: string, from: unknown, to: unknown, clamp = false): Range {
  const fromMs = parseBound(tz, from, 'from');
  let toMs = parseBound(tz, to, 'to');
  if (toMs < fromMs) throw badRequest('"to" must not be before "from"');
  if (toMs - fromMs > MAX_RANGE_DAYS * DAY) {
    if (!clamp) throw badRequest('That is too long a stretch of calendar to load at once (5 years at most)');
    toMs = fromMs + MAX_RANGE_DAYS * DAY;
  }
  return {
    fromMs,
    toMs,
    firstDay: localDate(tz, new Date(fromMs)),
    lastDay: localDate(tz, new Date(toMs > fromMs ? toMs - 1 : fromMs)),
  };
}

/** Does a timed span [start, end] fall inside the window? Zero-length events count at their instant. */
export function overlapsInstants(range: Range, startMs: number, endMs: number): boolean {
  if (range.toMs === range.fromMs) return startMs <= range.fromMs && (endMs > range.fromMs || startMs === range.fromMs);
  if (startMs >= range.toMs) return false;
  return endMs > range.fromMs || (endMs === startMs && startMs >= range.fromMs);
}

/** Does an all-day span (inclusive IsoDates) touch the window's local days? */
export function overlapsDays(range: Range, start: string, end: string): boolean {
  return start <= range.lastDay && end >= range.firstDay;
}
