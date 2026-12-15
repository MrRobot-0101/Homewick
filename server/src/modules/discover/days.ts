import type { FastifyInstance } from 'fastify';
import type { EventOccurrence, FreeDay, Holiday, IsoDate } from '@homewick/shared';
import { addDays, localDate, weekday, zonedToUtc } from '../../core/util.js';

/** A `FreeDay` plus the extra detail the suggestion engine wants. */
export interface DayInfo extends FreeDay {
  /** Nothing timed between 18:00 and 23:00 and no all-day events. */
  eveningFree: boolean;
  bankHoliday: string | null;
  schoolHoliday: string | null;
  /** False when the calendar module is unavailable, in which case every day reads as free. */
  calendarKnown: boolean;
}

export const toFreeDay = (d: DayInfo): FreeDay => ({
  date: d.date,
  free: d.free,
  isWeekend: d.isWeekend,
  holiday: d.holiday,
  eventCount: d.eventCount,
});

export function datesBetween(from: IsoDate, to: IsoDate): IsoDate[] {
  const out: IsoDate[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

interface DayWindow {
  dayStart: number;
  dayEnd: number;
  workStart: number;
  workEnd: number;
  eveningEnd: number;
}

const overlaps = (aStart: number, aEnd: number, bStart: number, bEnd: number) => aStart < bEnd && aEnd > bStart;

/**
 * Work out, for each household-local day in [from, to], whether the family is
 * free: no all-day events (birthdays do not count) and nothing timed between
 * 09:00 and 18:00 local time.
 */
export function analyseDays(
  from: IsoDate,
  to: IsoDate,
  timezone: string,
  occurrences: EventOccurrence[] | null,
  holidays: Holiday[],
): DayInfo[] {
  const dates = datesBetween(from, to);
  const index = new Map<IsoDate, number>(dates.map((d, i) => [d, i]));
  const windows: DayWindow[] = dates.map((d) => ({
    dayStart: zonedToUtc(timezone, d, '00:00').getTime(),
    dayEnd: zonedToUtc(timezone, addDays(d, 1), '00:00').getTime(),
    workStart: zonedToUtc(timezone, d, '09:00').getTime(),
    workEnd: zonedToUtc(timezone, d, '18:00').getTime(),
    eveningEnd: zonedToUtc(timezone, d, '23:00').getTime(),
  }));
  const count = dates.map(() => 0);
  const allDay = dates.map(() => false);
  const dayBusy = dates.map(() => false);
  const eveningBusy = dates.map(() => false);

  for (const occ of occurrences ?? []) {
    if (occ.source === 'birthday') continue;
    if (occ.allDay) {
      const start = String(occ.occurrenceStart).slice(0, 10);
      const rawEnd = String(occ.occurrenceEnd).slice(0, 10);
      const end = rawEnd >= start ? rawEnd : start;
      for (let d = start < from ? from : start; d <= end && d <= to; d = addDays(d, 1)) {
        const i = index.get(d);
        if (i === undefined) continue;
        count[i] += 1;
        allDay[i] = true;
      }
      continue;
    }
    const startMs = new Date(occ.occurrenceStart).getTime();
    let endMs = new Date(occ.occurrenceEnd).getTime();
    if (Number.isNaN(startMs)) continue;
    if (Number.isNaN(endMs) || endMs <= startMs) endMs = startMs + 60_000; // zero-length events still occupy their minute
    const firstDay = localDate(timezone, new Date(startMs));
    const lastDay = localDate(timezone, new Date(endMs - 1));
    for (let d = firstDay < from ? from : firstDay; d <= lastDay && d <= to; d = addDays(d, 1)) {
      const i = index.get(d);
      if (i === undefined) continue;
      const w = windows[i];
      if (!overlaps(startMs, endMs, w.dayStart, w.dayEnd)) continue;
      count[i] += 1;
      if (overlaps(startMs, endMs, w.workStart, w.workEnd)) dayBusy[i] = true;
      if (overlaps(startMs, endMs, w.workEnd, w.eveningEnd)) eveningBusy[i] = true;
    }
  }

  return dates.map((date, i) => {
    const covering = holidays.filter((h) => h.date <= date && (h.endDate || h.date) >= date);
    // With no bank holidays to hand (no network yet, or the feed failed), the three every UK nation shares still count.
    const bank = covering.find((h) => h.type === 'bank')?.name ?? FIXED_BANK_HOLIDAYS[date.slice(5)] ?? null;
    const school = covering.find((h) => h.type === 'school')?.name ?? null;
    const dow = weekday(date);
    return {
      date,
      free: !allDay[i] && !dayBusy[i],
      eveningFree: !allDay[i] && !eveningBusy[i],
      isWeekend: dow === 0 || dow === 6,
      holiday: bank ?? school,
      eventCount: count[i],
      bankHoliday: bank,
      schoolHoliday: school,
      calendarKnown: occurrences !== null,
    };
  });
}

/** Fallback names for the bank holidays every part of the UK has on a fixed date (by month-day). */
const FIXED_BANK_HOLIDAYS: Record<string, string> = { '12-25': 'Christmas Day', '12-26': 'Boxing Day', '01-01': 'New Year’s Day' };

/** Gather calendar occurrences and holidays through the cross-module services (both optional) and analyse the range. */
export async function computeDays(app: FastifyInstance, from: IsoDate, to: IsoDate, learn?: (events: EventOccurrence[]) => void): Promise<DayInfo[]> {
  const timezone = app.settings.get().timezone;
  let occurrences: EventOccurrence[] | null = null;
  try {
    const events = app.services.events;
    if (events) occurrences = events.occurrences(learn ? addDays(from, -45) : from, to);
  } catch (err) {
    app.log.warn({ err }, 'discover: could not read calendar occurrences');
  }
  learn?.(Array.isArray(occurrences) ? occurrences : []);
  let holidays: Holiday[] = [];
  try {
    holidays = (await app.services.holidays?.between(from, to)) ?? [];
  } catch (err) {
    app.log.warn({ err }, 'discover: could not read holidays');
  }
  return analyseDays(from, to, timezone, Array.isArray(occurrences) ? occurrences : null, Array.isArray(holidays) ? holidays : []);
}
