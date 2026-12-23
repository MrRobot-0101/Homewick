/**
 * A minute-resolution clock shared by the whole wall display.
 *
 * Components subscribe through `useClock(selector)`; the selector returns a
 * primitive (a day string, an hour bucket, a boolean…), so a component only
 * re-renders when *its* slice of the time changes. The big clock re-renders
 * once a minute; the layout root only at day/night/evening boundaries.
 *
 * The wall shows the household's time (Settings → Household), whatever zone the screen itself is set to. Helpers
 * that turn an instant into a day or an hour take that zone; without one they use the screen's own.
 */
import { useSyncExternalStore } from 'react';
import { addDays, format, parseISO } from 'date-fns';
import type { EventOccurrence, IsoDate } from '@homewick/shared';
import { useSettings } from '../../lib/hooks';

const MINUTE = 60_000;
const listeners = new Set<() => void>();
/** The minute the listeners were last told about. */
let current = floorMinute(Date.now());
let timer: number | undefined;

function floorMinute(ms: number): number {
  return ms - (ms % MINUTE);
}

function check(): void {
  const m = floorMinute(Date.now());
  if (m === current) return;
  current = m;
  listeners.forEach((l) => l());
}

function arm(): void {
  window.clearTimeout(timer);
  // Wake just after the next minute boundary so the clock never lags visibly.
  timer = window.setTimeout(() => {
    check();
    arm();
  }, MINUTE - (Date.now() % MINUTE) + 25);
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    arm();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    }
  };
}

/** Leaves `current` alone: when one part happens to draw first in a new minute, the others must still be told of it. */
const snapshot = (): number => floorMinute(Date.now());

/** Subscribe to a primitive derived from the current minute (epoch ms). */
export function useClock<T extends string | number | boolean>(selector: (minuteMs: number) => T): T {
  return useSyncExternalStore(subscribe, () => selector(snapshot()));
}

/** Epoch ms of the current minute; re-renders the caller once a minute. */
export const useMinute = (): number => useClock((m) => m);

/** The household's time zone; undefined (the screen's own zone) until settings arrive, or when it has none. */
export const useZone = (): string | undefined => useSettings()?.timezone || undefined;

/** Today's date for the household; changes at its midnight. */
export function useToday(): IsoDate {
  const zone = useZone();
  return useClock((m) => dayAt(m, zone));
}

/** The household's hour 0–23; changes on the hour. */
export function useHour(): number {
  const zone = useZone();
  return useClock((m) => Math.floor(minutesAt(m, zone) / 60));
}

/* ───────── Instants on the household's clock ───────── */

/** One formatter per zone (they are slow to make). Null for a zone this browser does not know. */
const zoneFormats = new Map<string, Intl.DateTimeFormat | null>();

function zoneFormat(timeZone: string): Intl.DateTimeFormat | null {
  let f = zoneFormats.get(timeZone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-GB', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      });
    } catch {
      f = null;
    }
    zoneFormats.set(timeZone, f);
  }
  return f;
}

/** The date and the minutes since midnight at `ms` in `timeZone`; a missing or unknown zone means the screen's own. */
function wallClock(ms: number, timeZone: string | undefined): { day: IsoDate; minutes: number } {
  const d = new Date(ms);
  const f = timeZone && !Number.isNaN(ms) ? zoneFormat(timeZone) : null;
  if (!f) return { day: isoDay(d), minutes: d.getHours() * 60 + d.getMinutes() };
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const p of f.formatToParts(d)) parts[p.type] = p.value;
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** The calendar day at `ms` in the household's zone. */
export const dayAt = (ms: number, timeZone?: string): IsoDate => wallClock(ms, timeZone).day;

/** Minutes since midnight at `ms` in the household's zone. */
export const minutesAt = (ms: number, timeZone?: string): number => wallClock(ms, timeZone).minutes;

/* ───────── Day helpers ───────── */

export const isoDay = (d: Date): IsoDate => format(d, 'yyyy-MM-dd');
export const addDaysIso = (day: IsoDate, n: number): IsoDate => isoDay(addDays(parseISO(day), n));

/** Start instant of an occurrence (all-day events start at the screen's own midnight: use `occDays` for their days). */
export function occStart(ev: EventOccurrence): Date {
  return ev.allDay ? parseISO(ev.occurrenceStart.slice(0, 10)) : new Date(ev.occurrenceStart);
}

/** End instant of an occurrence (all-day events end at the end of their inclusive last day). */
export function occEnd(ev: EventOccurrence): Date {
  return ev.allDay ? addDays(parseISO(ev.occurrenceEnd.slice(0, 10)), 1) : new Date(ev.occurrenceEnd);
}

/** First and last calendar day an occurrence touches, in the household's zone. */
export function occDays(ev: EventOccurrence, timeZone?: string): { first: IsoDate; last: IsoDate } {
  if (ev.allDay) {
    const first = ev.occurrenceStart.slice(0, 10);
    const last = ev.occurrenceEnd.slice(0, 10);
    return { first, last: last < first ? first : last };
  }
  const start = occStart(ev);
  const end = occEnd(ev);
  const first = dayAt(start.getTime(), timeZone);
  // An event ending exactly at midnight does not belong to the next day.
  const last = end.getTime() > start.getTime() ? dayAt(end.getTime() - 1, timeZone) : first;
  return { first, last: last < first ? first : last };
}

export function occursOn(ev: EventOccurrence, day: IsoDate, timeZone?: string): boolean {
  const { first, last } = occDays(ev, timeZone);
  return first <= day && day <= last;
}

/** True when the occurrence covers the whole of `day` (all-day, or a timed event spanning past both ends). */
export function coversWholeDay(ev: EventOccurrence, day: IsoDate, timeZone?: string): boolean {
  if (ev.allDay) return true;
  const { first, last } = occDays(ev, timeZone);
  return first < day && last > day;
}

/** Sort key within one day: whole-day things first, then by start time. */
export function sortForDay(day: IsoDate, timeZone?: string) {
  return (a: EventOccurrence, b: EventOccurrence): number => {
    const aw = coversWholeDay(a, day, timeZone) ? 0 : 1;
    const bw = coversWholeDay(b, day, timeZone) ? 0 : 1;
    if (aw !== bw) return aw - bw;
    const d = occStart(a).getTime() - occStart(b).getTime();
    return d !== 0 ? d : a.title.localeCompare(b.title);
  };
}

/** "HH:mm" → minutes since midnight, or null when malformed. */
export function parseHm(value: string | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value ?? '');
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h > 23 || min > 59 ? null : h * 60 + min;
}

/** Is `minuteMs` inside the nightly window (household time)? Handles windows that wrap past midnight. */
export function isNightAt(minuteMs: number, nightStart: string | undefined, nightEnd: string | undefined, timeZone?: string): boolean {
  const start = parseHm(nightStart);
  const end = parseHm(nightEnd);
  if (start === null || end === null || start === end) return false;
  const now = minutesAt(minuteMs, timeZone);
  return start < end ? now >= start && now < end : now >= start || now < end;
}
