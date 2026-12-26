/** The event editor's form model: defaults, conversion to and from the API shapes, validation and reminders. */
import { addDays, addMinutes, differenceInCalendarDays, differenceInMinutes, isValid } from 'date-fns';
import type { EventInput, EventOccurrence, EventPlace, GroupBookingInput, ID } from '@homewick/shared';
import { checkCost, costDraftFrom, emptyCost, groupBookingInput, type CostDraft } from '../costs/costModel';
import { atTime, dayKey, isDayString, isTimeString, parseDay, timeKey, type Scope, type TimeFormatter } from './dates';
import type { QuickAddResult, QuickRepeat } from './quickAdd';
import { buildRRule, datesBeforeOccurrence, noRepeat, parseRepeat, rruleWeekday, type RepeatState } from './recurrence';

export interface Draft {
  title: string;
  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  repeat: RepeatState;
  categoryId: ID | null;
  memberIds: ID[];
  location: string;
  /** The exact place picked on the map, if any. */
  place: EventPlace | null;
  /** Saved guests coming who are not in the household. */
  guestIds: ID[];
  /** The group booking (who pays what). Off unless the event is one; only grown-ups ever turn it on. */
  cost: CostDraft;
  reminders: number[];
  description: string;
  /** The start as last known in full, kept while the date or time box is empty. */
  lastStart?: { date: string; time: string };
}

export interface NewEventInit {
  date?: string;
  time?: string;
  allDay?: boolean;
}

export type DraftErrors = Partial<Record<'title' | 'start' | 'end' | 'until' | 'count' | 'cost', string>>;

/* ───────── Reminders ─────────
 * Timed events: minutes before the start.
 * All-day events: minutes before 09:00 on the day (so 900 = 6pm the evening before, 10080 = 9am a week before). */

export const DEFAULT_TIMED_REMINDERS = [30];
export const DEFAULT_ALLDAY_REMINDERS = [900];
const TIMED_CHOICES = [0, 10, 30, 60, 1440];
const ALLDAY_CHOICES = [0, 900, 10080];

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;

export function reminderLabel(minutes: number, allDay: boolean, fmt: TimeFormatter): string {
  if (!allDay) {
    if (minutes <= 0) return 'At the start';
    if (minutes % 10080 === 0) return `${plural(minutes / 10080, 'week')} before`;
    if (minutes % 1440 === 0) return `${plural(minutes / 1440, 'day')} before`;
    if (minutes % 60 === 0) return `${plural(minutes / 60, 'hour')} before`;
    return `${minutes} min before`;
  }
  // Minutes are counted back from 09:00 on the day itself.
  const offset = 9 * 60 - minutes;
  const daysBefore = -Math.floor(offset / 1440);
  const minuteOfDay = ((offset % 1440) + 1440) % 1440;
  const clock = new Date(2024, 0, 1, Math.floor(minuteOfDay / 60), minuteOfDay % 60);
  const at = fmt(clock).replace(/:00(?=\s?[ap]m)/i, '').trim();
  if (daysBefore <= 0) return `On the day, ${at}`;
  if (daysBefore === 1) return minuteOfDay >= 17 * 60 ? `Evening before, ${at}` : `Day before, ${at}`;
  if (daysBefore % 7 === 0) return `${daysBefore === 7 ? 'A week' : plural(daysBefore / 7, 'week')} before`;
  return `${plural(daysBefore, 'day')} before, ${at}`;
}

/** The chips to offer: the standard choices plus anything unusual already on the event. */
export function reminderChoices(allDay: boolean, current: number[]): number[] {
  const base = allDay ? ALLDAY_CHOICES : TIMED_CHOICES;
  return [...new Set([...base, ...current])].sort((a, b) => a - b);
}

/* ───────── Drafts ───────── */

/** A sensible start for a new timed event: the next full hour today, 09:00 on any other day. */
function defaultStartTime(date: string, now: Date): string {
  if (date !== dayKey(now)) return '09:00';
  const hour = Math.min(23, now.getHours() + 1);
  return `${String(hour).padStart(2, '0')}:00`;
}

function plusMinutes(date: string, time: string, minutes: number): { date: string; time: string } {
  const end = addMinutes(atTime(date, time), minutes);
  return { date: dayKey(end), time: timeKey(end) };
}

export function newDraft(init: NewEventInit, now: Date): Draft {
  const startDate = isDayString(init.date) ? init.date : dayKey(now);
  const startTime = isTimeString(init.time) ? init.time : defaultStartTime(startDate, now);
  const end = plusMinutes(startDate, startTime, 60);
  const allDay = Boolean(init.allDay);
  return {
    title: '',
    allDay,
    startDate,
    startTime,
    endDate: allDay ? startDate : end.date,
    endTime: end.time,
    repeat: noRepeat(),
    categoryId: null,
    memberIds: [],
    location: '',
    place: null,
    guestIds: [],
    cost: emptyCost(),
    reminders: allDay ? [...DEFAULT_ALLDAY_REMINDERS] : [...DEFAULT_TIMED_REMINDERS],
    description: '',
  };
}

/** An instant as a day and time on the household's clock (without one, this device's). */
type ToHome = (ms: number) => { day: string; time: string };
const deviceClock: ToHome = (ms) => ({ day: dayKey(new Date(ms)), time: timeKey(new Date(ms)) });

/** For "this and following", a repeat that stops after a number of times starts from the number that is left. */
function repeatLeft(repeat: RepeatState, occ: EventOccurrence, toHome: ToHome): RepeatState {
  if (repeat.ends !== 'count' || !occ.rrule) return repeat;
  const wall = (value: string): Date => {
    if (occ.allDay) return new Date(`${value.slice(0, 10)}T00:00:00Z`);
    const { day, time } = toHome(Date.parse(value));
    return new Date(`${day}T${time}:00Z`);
  };
  const left = Number(repeat.count) - datesBeforeOccurrence(occ.rrule, wall(occ.start), wall(occ.occurrenceStart));
  return { ...repeat, count: String(Math.max(1, left)) };
}

/**
 * The draft for editing an occurrence. Editing the whole series starts from the series' own
 * start; editing one occurrence (or this and following) starts from that occurrence.
 * `toHome` reads the household's clock, which repeats follow.
 */
export function draftFromOccurrence(occ: EventOccurrence, scope: Scope, toHome: ToHome = deviceClock): Draft {
  const whole = !occ.isRecurring || scope === 'all';
  const startRaw = whole ? occ.start : occ.occurrenceStart;
  const endRaw = whole ? occ.end : occ.occurrenceEnd;
  let startDate: string;
  let endDate: string;
  let startTime = '09:00';
  let endTime = '10:00';
  if (occ.allDay) {
    startDate = startRaw.slice(0, 10);
    endDate = endRaw.slice(0, 10);
    if (endDate < startDate) endDate = startDate;
  } else {
    const s = new Date(startRaw);
    let e = new Date(endRaw);
    if (!isValid(e) || e < s) e = s;
    startDate = dayKey(s);
    startTime = timeKey(s);
    endDate = dayKey(e);
    endTime = timeKey(e);
  }
  const repeat = scope === 'one' && occ.isRecurring ? noRepeat() : parseRepeat(occ.rrule, startDate);
  return {
    title: occ.title,
    allDay: occ.allDay,
    startDate,
    startTime,
    endDate,
    endTime,
    repeat: scope === 'following' && occ.isRecurring ? repeatLeft(repeat, occ, toHome) : repeat,
    categoryId: occ.categoryId,
    memberIds: [...occ.memberIds],
    location: occ.location,
    place: occ.place ? { ...occ.place } : null,
    guestIds: [...(occ.guestIds ?? [])],
    cost: costDraftFrom(occ.booking ?? null),
    reminders: [...occ.reminders],
    description: occ.description,
  };
}

/* ───────── Edits that keep the form coherent ───────── */

/** Move the start, carrying the end along so the length stays the same. */
export function withStart(d: Draft, startDate: string, startTime: string): Draft {
  // The start as last known in full: while a box is empty, the length and weekday are still worked out from it.
  const was = {
    date: isDayString(d.startDate) ? d.startDate : (d.lastStart?.date ?? ''),
    time: isTimeString(d.startTime) ? d.startTime : (d.lastStart?.time ?? ''),
  };
  if (!isDayString(startDate)) return { ...d, startDate, startTime, lastStart: was };
  let next: Draft;
  if (d.allDay || !isTimeString(startTime) || !isTimeString(was.time) || !isTimeString(d.endTime)) {
    const span = isDayString(was.date) && isDayString(d.endDate) ? Math.max(0, differenceInCalendarDays(parseDay(d.endDate), parseDay(was.date))) : 0;
    next = { ...d, startDate, startTime, endDate: dayKey(addDays(parseDay(startDate), span)), lastStart: { date: startDate, time: was.time } };
  } else {
    const length = isDayString(was.date) && isDayString(d.endDate) ? differenceInMinutes(atTime(d.endDate, d.endTime), atTime(was.date, was.time)) : 60;
    const end = plusMinutes(startDate, startTime, length >= 0 ? length : 60);
    next = { ...d, startDate, startTime, endDate: end.date, endTime: end.time };
  }
  // A weekly rule that simply followed the old day follows the new one.
  const r = d.repeat;
  if ((r.freq === 'weekly' || r.freq === 'fortnightly') && isDayString(was.date) && r.weekdays.length === 1 && r.weekdays[0] === rruleWeekday(parseDay(was.date))) {
    next.repeat = { ...r, weekdays: [rruleWeekday(parseDay(startDate))] };
  }
  return next;
}

export function withAllDay(d: Draft, allDay: boolean, now: Date): Draft {
  if (allDay === d.allDay) return d;
  const reminders = d.reminders.length ? (allDay ? [...DEFAULT_ALLDAY_REMINDERS] : [...DEFAULT_TIMED_REMINDERS]) : [];
  const lastDays = isDayString(d.startDate) && isDayString(d.endDate);
  if (allDay) {
    // An end at midnight belongs to the day before.
    const midnight = d.endTime === '00:00' && lastDays && d.endDate > d.startDate;
    return { ...d, allDay, reminders, endDate: midnight ? dayKey(addDays(parseDay(d.endDate), -1)) : d.endDate };
  }
  const startTime = isTimeString(d.startTime) ? d.startTime : defaultStartTime(d.startDate, now);
  const end = plusMinutes(d.startDate, startTime, 60);
  const sameDay = d.endDate === d.startDate;
  // Several whole days ending "at midnight" run to the midnight that ends the last of them.
  const endDate = sameDay ? end.date : d.endTime === '00:00' && lastDays && d.endDate > d.startDate ? dayKey(addDays(parseDay(d.endDate), 1)) : d.endDate;
  return { ...d, allDay, reminders, startTime, endDate, endTime: sameDay ? end.time : isTimeString(d.endTime) ? d.endTime : end.time };
}

export interface QuickAddOptions {
  /** What the line said before this change. People and places are only touched when the line says something new about them. */
  previous?: QuickAddResult | null;
  /** Turns a time at home into this device's time, which is what the form holds. Without it the two are the same. */
  toDevice?: (wall: { day: string; time: string }) => { day: string; time: string };
}

/** Apply what quick add understood; anything it did not mention falls back to `fallback` (the form before typing). */
export function withQuickAdd(d: Draft, parsed: QuickAddResult, fallback: Draft, { previous, toDevice = (wall) => wall }: QuickAddOptions = {}): Draft {
  let next: Draft = { ...d, title: parsed.title };
  const date = parsed.date ?? fallback.startDate;
  const span = Math.max(0, differenceInCalendarDays(parseDay(fallback.endDate), parseDay(fallback.startDate)));
  if (parsed.allDay || (!parsed.time && fallback.allDay)) {
    next = { ...next, allDay: true, startDate: date, endDate: parsed.endDate ?? dayKey(addDays(parseDay(date), fallback.allDay ? span : 0)) };
  } else if (parsed.time) {
    const start = toDevice({ day: date, time: parsed.time });
    let end = plusMinutes(start.day, start.time, 60);
    if (parsed.endTime) {
      const endDay = parsed.endDate ?? (parsed.endTime > parsed.time ? date : dayKey(addDays(parseDay(date), 1)));
      const wall = toDevice({ day: endDay, time: parsed.endTime });
      end = { date: wall.day, time: wall.time };
    }
    next = { ...next, allDay: false, startDate: start.day, startTime: start.time, endDate: end.date, endTime: end.time };
  } else {
    const length = differenceInMinutes(atTime(fallback.endDate, fallback.endTime), atTime(fallback.startDate, fallback.startTime));
    const end = plusMinutes(date, fallback.startTime, length > 0 ? length : 60);
    next = { ...next, allDay: false, startDate: date, startTime: fallback.startTime, endDate: end.date, endTime: end.time };
  }
  if (next.allDay !== d.allDay && d.reminders.length) next.reminders = next.allDay ? [...DEFAULT_ALLDAY_REMINDERS] : [...DEFAULT_TIMED_REMINDERS];
  next.repeat = parsed.repeat ? quickRepeat(parsed.repeat, date, fallback.repeat, parsed.until, parsed.count) : fallback.repeat;
  if (!same([parsed.memberIds, parsed.everyone], [previous?.memberIds ?? [], previous?.everyone ?? false])) {
    next.memberIds = parsed.memberIds.length || parsed.everyone ? [...parsed.memberIds] : [...fallback.memberIds];
  }
  if (parsed.location !== (previous?.location ?? '')) {
    next.location = parsed.location || fallback.location;
    // A spot picked on the map belongs to the place that was there before.
    next.place = parsed.location ? null : fallback.place;
  }
  return next;
}

/**
 * The time zone at home became known after a line was put into the form: move the times that came from the line.
 * Times changed by hand since then are left alone, and so is everything else in the form.
 */
export function withZoneChange(d: Draft, parsed: QuickAddResult, fallback: Draft, before: QuickAddOptions['toDevice'], after: QuickAddOptions['toDevice']): Draft {
  const when = ({ allDay, startDate, startTime, endDate, endTime }: Draft) => ({ allDay, startDate, startTime, endDate, endTime });
  const filled = (toDevice: QuickAddOptions['toDevice']) => when(withQuickAdd(d, parsed, fallback, { previous: parsed, toDevice }));
  return parsed.time && same(when(d), filled(before)) ? { ...d, ...filled(after) } : d;
}

/** The editor's repeat for what quick add understood ("every Monday" → weekly on Monday). `date` is the first day, at home. */
function quickRepeat(r: QuickRepeat, date: string, base: RepeatState, until: string | null, count: number | null): RepeatState {
  const day = r.weekday ?? (isDayString(date) ? rruleWeekday(parseDay(date)) : 0);
  const weekdays = r.freq === 'weekdays' ? [0, 1, 2, 3, 4] : r.freq === 'weekly' || r.freq === 'fortnightly' ? (r.weekdays ?? [day]) : [];
  // An end that was typed beats whatever the form had; otherwise the form's own choice stays.
  if (until) return { ...noRepeat(), ends: 'until', until, count: base.count, freq: r.freq, weekdays };
  if (count) return { ...noRepeat(), ends: 'count', until: base.until, count: String(count), freq: r.freq, weekdays };
  return { ...noRepeat(), ends: base.ends, until: base.until, count: base.count, freq: r.freq, weekdays };
}

/* ───────── Validation & conversion ───────── */

export function validateDraft(d: Draft): DraftErrors {
  const errors: DraftErrors = {};
  if (!d.title.trim()) errors.title = 'Give the event a name';
  const startOk = isDayString(d.startDate) && (d.allDay || isTimeString(d.startTime));
  const endOk = isDayString(d.endDate) && (d.allDay || isTimeString(d.endTime));
  if (!startOk) errors.start = d.allDay ? 'Choose a start date' : 'Choose a start date and time';
  if (!endOk) errors.end = d.allDay ? 'Choose an end date' : 'Choose an end date and time';
  if (startOk && endOk) {
    if (d.allDay ? d.endDate < d.startDate : atTime(d.endDate, d.endTime) < atTime(d.startDate, d.startTime)) errors.end = 'This ends before it starts';
  }
  if (d.repeat.freq !== 'none' && d.repeat.freq !== 'custom') {
    if (d.repeat.ends === 'until') {
      if (!isDayString(d.repeat.until)) errors.until = 'Choose the last date';
      else if (startOk && d.repeat.until < d.startDate) errors.until = 'This is before the first event';
    }
    if (d.repeat.ends === 'count') {
      const n = Number(d.repeat.count);
      if (!Number.isInteger(n) || n < 1) errors.count = 'Enter how many times';
      else if (n > 730) errors.count = 'That is a lot — 730 at most';
    }
  }
  if (d.cost.on) {
    const problem = checkCost(d.cost, d.cost.total).problem;
    if (problem) errors.cost = problem;
  }
  return errors;
}

/** What the API gets for a new event: everything, with the group booking only when there is one. */
export type EventPayload = Required<Omit<EventInput, 'albumId' | 'booking'>> & { booking?: GroupBookingInput };

/** The full API payload for a (valid) draft. Timed values are UTC instants; all-day values are plain dates with an inclusive end. */
export function draftToInput(d: Draft): EventPayload {
  return {
    title: d.title.trim(),
    description: d.description.trim(),
    location: d.location.trim(),
    place: d.place,
    guestIds: d.guestIds,
    ...(d.cost.on ? { booking: groupBookingInput(d.cost) } : {}),
    categoryId: d.categoryId,
    memberIds: d.memberIds,
    allDay: d.allDay,
    start: d.allDay ? d.startDate : atTime(d.startDate, d.startTime).toISOString(),
    end: d.allDay ? d.endDate : atTime(d.endDate, d.endTime).toISOString(),
    rrule: buildRRule(d.repeat, d.startDate),
    reminders: [...d.reminders].sort((a, b) => a - b),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The PATCH body for an edit: title, start and end always; other fields only when changed.
 * The repeat rule is never sent when changing a single occurrence, and only when it was
 * actually edited otherwise — so the server keeps handling counts and end dates of a split series.
 */
export function editPayload(initial: Draft, edited: Draft, scope: Scope, recurring: boolean): Partial<EventInput> {
  const before = draftToInput(initial);
  const after = draftToInput(edited);
  const out: Partial<EventInput> = { title: after.title, start: after.start, end: after.end };
  if (after.allDay !== before.allDay) out.allDay = after.allDay;
  if (after.description !== before.description) out.description = after.description;
  if (after.location !== before.location) out.location = after.location;
  if (after.categoryId !== before.categoryId) out.categoryId = after.categoryId;
  if (!same(after.memberIds, before.memberIds)) out.memberIds = after.memberIds;
  if (!same(after.place, before.place)) out.place = after.place;
  if (!same(after.guestIds, before.guestIds)) out.guestIds = after.guestIds;
  // A group booking is switched off with null; a child's form never has one, so nothing is sent for them.
  if (!same(after.booking ?? null, before.booking ?? null)) out.booking = after.booking ?? null;
  if (!same(after.reminders, before.reminders)) out.reminders = after.reminders;
  const singleOccurrence = recurring && scope === 'one';
  if (!singleOccurrence && after.rrule !== before.rrule) out.rrule = after.rrule;
  return out;
}
