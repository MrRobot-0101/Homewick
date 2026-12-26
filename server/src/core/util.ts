import { nanoid } from 'nanoid';
import type { FastifyRequest } from 'fastify';
import type { ZodTypeAny, z } from 'zod';

export const newId = (): string => nanoid(14);
export const nowIso = (): string => new Date().toISOString();
/** A Homewick id: letters, numbers and `- _ . : ~`, and never "." or "..", so it is one part of a path as it stands. */
export const ID_FORM = /^(?!\.{1,2}$)[A-Za-z0-9_.:~-]+$/;

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    /** Extra fields for the error body, next to `error` and `message` (e.g. `conflict` on a 409 edit_conflict). */
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
/** Throw from any route: `throw httpError(404, 'not_found', 'No such list')`. */
export const httpError = (status: number, code: string, message: string) => new HttpError(status, code, message);
export const notFound = (what = 'Not found') => new HttpError(404, 'not_found', what);
export const badRequest = (message: string) => new HttpError(400, 'validation', message);
export const forbidden = (message = 'Not allowed') => new HttpError(403, 'forbidden', message);

/** Parse with zod; failures become a 400 ApiError via the global error handler. */
export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  return schema.parse(data);
}

/** Absolute origin for links handed to users (invites, ICS feeds). */
export function originOf(req: FastifyRequest): string {
  const configured = req.server.config.publicUrl;
  if (configured) return configured;
  return `${req.protocol}://${req.host}`;
}

/**
 * Whether a cookie set on this request should be Secure: the request came over HTTPS (as Homewick sees it, which
 * needs a trusted proxy to say so), or it is for the household's public HTTPS address (PUBLIC_URL), which is
 * only ever reached over HTTPS, so the cookie stays Secure even when the proxy in front is not listed.
 * Opening Homewick by its LAN address over plain HTTP still works.
 */
export function secureCookie(req: FastifyRequest): boolean {
  if (req.protocol === 'https') return true;
  const configured = req.server.config.publicUrl;
  if (!configured.startsWith('https://')) return false;
  try {
    return new URL(configured).host.toLowerCase() === String(req.headers.host ?? '').toLowerCase();
  } catch {
    return false;
  }
}

/* ───────────── Timezone helpers (household-local calendar maths) ───────────── */

/** One formatter for each zone, however it is spelt (names are matched without regard to case). Bounded. */
const dtfCache = new Map<string, Intl.DateTimeFormat>();
const DTF_CACHE_MAX = 1_000;
function dtf(tz: string): Intl.DateTimeFormat {
  const key = tz.toLowerCase();
  let f = dtfCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    if (dtfCache.size >= DTF_CACHE_MAX) dtfCache.clear();
    dtfCache.set(key, f);
  }
  return f;
}

let knownZones: Set<string> | null = null;

/**
 * True for an IANA time zone name this server knows: one Intl lists, or an alias it accepts but does not list
 * (Asia/Kolkata, UTC). An offset such as "+01:00" is not a zone name.
 */
export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(tz)) return false;
  knownZones ??= new Set(Intl.supportedValuesOf('timeZone'));
  if (knownZones.has(tz)) return true;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** What a time zone field says when it is given something else. */
export const TIME_ZONE_MESSAGE = 'expected a time zone like Europe/London';

export interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** Wall-clock parts of an instant in a timezone. */
export function localParts(tz: string, at: Date = new Date()): LocalParts {
  const out: Record<string, number> = {};
  for (const p of dtf(tz).formatToParts(at)) if (p.type !== 'literal') out[p.type] = Number(p.value);
  return { year: out.year, month: out.month, day: out.day, hour: out.hour, minute: out.minute, second: out.second };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "YYYY-MM-DD" of an instant in a timezone. */
export function localDate(tz: string, at: Date = new Date()): string {
  const p = localParts(tz, at);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** "HH:mm" of an instant in a timezone. */
export function localTime(tz: string, at: Date = new Date()): string {
  const p = localParts(tz, at);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/**
 * Offsets, remembered per time zone and quarter hour. Asking Intl is slow (it formats a date each time) and calendar
 * work asks thousands of times a minute; a zone's offset only ever changes on a quarter-hour boundary (every zone in
 * use today is a whole number of quarter hours from UTC and changes its clocks on the hour or half hour).
 */
const QUARTER_HOUR = 15 * 60_000;
const offsetCache = new Map<string, number>();
const OFFSET_CACHE_MAX = 20_000;

/** Offset (ms) to add to UTC to get wall-clock time in tz at the given instant. */
export function tzOffsetMs(tz: string, at: Date): number {
  const t = at.getTime();
  if (!Number.isFinite(t)) return 0;
  const bucket = Math.floor(t / QUARTER_HOUR);
  const key = `${tz}|${bucket}`;
  const known = offsetCache.get(key);
  if (known !== undefined) return known;
  const start = new Date(bucket * QUARTER_HOUR);
  const p = localParts(tz, start);
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - start.getTime();
  if (offsetCache.size >= OFFSET_CACHE_MAX) offsetCache.clear();
  offsetCache.set(key, offset);
  return offset;
}

/** The UTC instant of a wall-clock date ("YYYY-MM-DD") and time ("HH:mm") in tz. DST-safe. */
export function zonedToUtc(tz: string, date: string, time = '00:00'): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let ts = guess - tzOffsetMs(tz, new Date(guess));
  const again = guess - tzOffsetMs(tz, new Date(ts));
  if (again !== ts) ts = again;
  return new Date(ts);
}

/** Add days to an IsoDate (pure calendar arithmetic). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday for an IsoDate. */
export function weekday(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export const isIsoDate = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** The years Homewick keeps a calendar for. Dates outside them are refused: nothing sensible lives there. */
export const MIN_YEAR = 1900;
export const MAX_YEAR = 2200;
export const FIRST_CALENDAR_DAY = `${MIN_YEAR}-01-01`;
export const LAST_CALENDAR_DAY = `${MAX_YEAR}-12-31`;

/** "YYYY-MM-DD" that is a day which exists (there is no 30 February). */
export function isRealDay(s: string): boolean {
  if (!isIsoDate(s)) return false;
  const t = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s;
}

/** A real day from `first` to `last` (both inclusive): the years Homewick keeps, unless a narrower stretch is given. */
export const isCalendarDay = (s: unknown, first = FIRST_CALENDAR_DAY, last = LAST_CALENDAR_DAY): s is string =>
  typeof s === 'string' && isRealDay(s) && s >= first && s <= last;

/** Rows sorted into piles by whose they are, each pile in the order the rows came. Asking for one that is not there gives an empty list. */
export function byOwner<T>(rows: T[], ownerOf: (row: T) => string): (owner: string) => T[] {
  const piles = new Map<string, T[]>();
  for (const row of rows) {
    const owner = ownerOf(row);
    const pile = piles.get(owner);
    if (pile) pile.push(row);
    else piles.set(owner, [row]);
  }
  return (owner) => piles.get(owner) ?? [];
}

/**
 * Work on the same key takes turns, in the order it arrived (one failing does not stop the next).
 * Use it around anything that reads a record, waits on another route, then writes the record back —
 * two taps at once (or two people at once) then see each other's result instead of both acting.
 */
export function keyedQueue(): <T>(key: string, work: () => Promise<T>) => Promise<T> {
  const queues = new Map<string, Promise<unknown>>();
  return <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const before = queues.get(key) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(work);
    const tail = mine.catch(() => undefined);
    queues.set(key, tail);
    void tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    return mine;
  };
}
