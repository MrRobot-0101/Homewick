/** Categories, events, the occurrence query and the `events` cross-module service. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { mayDeleteEvent, type CalendarEvent, type Category, type EventOccurrence, type EventPlace, type GroupBooking, type ID } from '@homewick/shared';
import { MEMBER_COLORS } from '../../core/auth.js';
import { handleSubject, type SubjectState } from '../../core/notification-subjects.js';
import { FIRST_CALENDAR_DAY, ID_FORM, addDays, badRequest, forbidden, localDate, newId, notFound, nowIso, parse, zonedToUtc } from '../../core/util.js';
import {
  BIRTHDAY_PREFIX,
  birthdayEvent,
  birthdayOccurrences,
  findOccurrence,
  floatOf,
  fromFloatOf,
  isBirthdayId,
  occurrencesOf,
  ruleFloatOf,
  sortOccurrences,
  startFloatOf,
  zoneOf,
} from './occurrences.js';
import { continueRule, countBefore, expand, hasAnyOccurrence, lastOccurrence, moveNamedDay, normaliseRule, shiftUntilTime, truncateBefore, withReadBudget } from './recurrence.js';
import { calendarHooks, type LocalEventChange } from './hooks.js';
import { calendarPlatform } from './platform.js';
import { MAX_TOTAL_PENCE, costSplitSchema, resolveSplit, rowsOf, toPence, toPounds, viewSplit } from '../guests/shares.js';
import { publicEvent, roundCoordinate, type EventRecord, type Store } from './store.js';
import { floatToDate, isValidIsoDate, parseInstant, parseRange, toIso, type Range } from './time.js';

/* ───────────────────────────── Validation ───────────────────────────── */

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Colour must be a hex value like #D9603B');

const categoryInput = z.object({
  name: z.string().trim().min(1).max(40),
  color: hex.optional(),
  icon: z.string().trim().min(1).max(16).optional(),
  sortOrder: z.number().int().min(-100_000).max(100_000).optional(),
});

const placeSchema = z.object({
  name: z.string().trim().min(1, 'Give the place a name').max(200, 'Keep the place name to 200 characters or fewer'),
  address: z.string().trim().max(300, 'Keep the address to 300 characters or fewer').default(''),
  lat: z.number().min(-90, 'Latitude must be between -90 and 90').max(90, 'Latitude must be between -90 and 90'),
  lon: z.number().min(-180, 'Longitude must be between -180 and 180').max(180, 'Longitude must be between -180 and 180'),
  source: z.enum(['search', 'pin']),
  osmRef: z
    .string()
    .regex(/^(node|way|relation)\/\d+$/, 'That map reference is not valid')
    .nullable()
    .default(null),
});

const bookingSchema = costSplitSchema.extend({
  total: z.number().min(0.01, 'The total must be at least £0.01').max(1_000_000, 'The total can be at most £1,000,000'),
  bookedBy: z.string().min(1).max(64).nullable().optional(),
});

const eventShape = {
  title: z.string().trim().min(1, 'Give the event a title').max(200),
  description: z.string().max(5000),
  location: z.string().trim().max(300),
  categoryId: z.string().min(1).nullable(),
  memberIds: z.array(z.string().min(1)).max(100),
  allDay: z.boolean(),
  start: z.string().min(1).max(40),
  end: z.string().min(1).max(40),
  rrule: z.string().max(500).nullable(),
  reminders: z.array(z.number().int().min(0).max(525_600)).max(10),
  albumId: z.string().max(64).regex(ID_FORM, 'That is not an album id').nullable(),
  place: placeSchema.nullable(),
  guestIds: z.array(z.string().min(1).max(64)).max(50, 'You can add up to 50 guests to one event'),
  booking: bookingSchema.nullable(),
};
const eventCreate = z.object({
  title: eventShape.title,
  start: eventShape.start,
  end: eventShape.end,
  description: eventShape.description.optional(),
  location: eventShape.location.optional(),
  categoryId: eventShape.categoryId.optional(),
  memberIds: eventShape.memberIds.optional(),
  allDay: eventShape.allDay.optional(),
  rrule: eventShape.rrule.optional(),
  reminders: eventShape.reminders.optional(),
  albumId: eventShape.albumId.optional(),
  place: eventShape.place.optional(),
  guestIds: eventShape.guestIds.optional(),
  booking: eventShape.booking.optional(),
});
const eventPatch = eventCreate.partial();
type EventPatch = z.infer<typeof eventPatch>;

const scopeQuery = z.object({
  scope: z.enum(['all', 'one', 'following']).optional(),
  occurrenceStart: z.string().min(1).max(40).optional(),
});

const rangeQuery = z.object({
  from: z.string({ error: (iss) => (iss.input === undefined ? 'from is required' : undefined) }).min(1),
  to: z.string({ error: (iss) => (iss.input === undefined ? 'to is required' : undefined) }).min(1),
  memberId: z.string().min(1).optional(),
  categoryId: z.string().min(1).optional(),
});

/** Start/end in canonical form for the event kind, or a 400. */
function checkTimes(allDay: boolean, start: string, end: string): { start: string; end: string } {
  if (allDay) {
    if (!isValidIsoDate(start) || !isValidIsoDate(end)) throw badRequest('All-day events need start and end as dates (YYYY-MM-DD)');
    if (end < start) throw badRequest('The end cannot be before the start');
    return { start, end };
  }
  const startMs = parseInstant(start);
  const endMs = parseInstant(end);
  if (startMs === null || endMs === null) {
    throw badRequest('Timed events need start and end as UTC date-times (e.g. 2026-12-06T18:30:00.000Z)');
  }
  if (endMs < startMs) throw badRequest('The end cannot be before the start');
  return { start: toIso(startMs), end: toIso(endMs) };
}

const uniq = <T>(list: T[]): T[] => [...new Set(list)];

export interface CalendarCore {
  /** All occurrences overlapping a range, sorted; optional member/category filters. */
  occurrences(from: string, to: string, opts?: { memberId?: string; categoryId?: string; clamp?: boolean }): EventOccurrence[];
}

/** The most dates one read of the calendar builds: far more than a very busy family's year. */
export const MAX_OCCURRENCES_PER_READ = 25_000;
/** …and about the most text they may carry between them. */
const MAX_TEXT_PER_READ = 32_000_000;
/** Most "new" and "moved" notifications one child's changes send in an hour; past that, events are saved quietly. Grown-ups are not limited. */
export const ANNOUNCEMENTS_PER_HOUR = 20;

export function registerEvents(app: FastifyInstance, store: Store): CalendarCore {
  const tz = (): string => app.settings.get().timezone;
  const hooks = calendarHooks(app);
  const platform = calendarPlatform(app, store, (changes) => hooks.emit(changes));

  /* ───────────────────────────── Categories ─────────────────────────── */

  app.get('/api/categories', async (): Promise<Category[]> => store.categories());

  app.post('/api/categories', { config: { adult: true } }, async (req): Promise<Category> => {
    const body = parse(categoryInput, req.body);
    const created = store.insertCategory({
      name: body.name,
      color: body.color ?? MEMBER_COLORS[store.categoryCount() % MEMBER_COLORS.length],
      icon: body.icon ?? '📌',
      sortOrder: body.sortOrder,
    });
    app.bus.publish('categories');
    return created;
  });

  app.patch<{ Params: { id: string } }>('/api/categories/:id', { config: { adult: true } }, async (req): Promise<Category> => {
    const current = store.category(req.params.id);
    if (!current) throw notFound('No such category');
    const body = parse(categoryInput.partial(), req.body ?? {});
    const next: Category = {
      id: current.id,
      name: body.name ?? current.name,
      color: body.color ?? current.color,
      icon: body.icon ?? current.icon,
      sortOrder: body.sortOrder ?? current.sortOrder,
    };
    store.updateCategory(next);
    app.bus.publish('categories');
    return next;
  });

  app.delete<{ Params: { id: string } }>('/api/categories/:id', { config: { adult: true } }, async (req) => {
    if (!store.deleteCategory(req.params.id)) throw notFound('No such category');
    // Events and feeds that used it fall back to "no category" (ON DELETE SET NULL).
    app.bus.publish('categories');
    app.bus.publish('events');
    app.bus.publish('feeds');
    return { ok: true };
  });

  /* ─────────────────────────── Shared helpers ───────────────────────── */

  function checkCategory(id: ID | null): ID | null {
    if (id !== null && !store.category(id)) throw badRequest('That category does not exist');
    return id;
  }

  function checkMembers(ids: ID[]): ID[] {
    const known = new Set(app.listMembers().map((m) => m.id));
    const unknown = ids.find((id) => !known.has(id));
    if (unknown !== undefined) throw badRequest('One of the people on this event is not in the family');
    return uniq(ids);
  }

  /** Member ids that still exist (someone removed from the family drops off their events). */
  function liveMembers<T extends { memberIds: ID[] }>(events: T[]): T[] {
    if (events.every((e) => e.memberIds.length === 0)) return events;
    const known = new Set(app.listMembers().map((m) => m.id));
    return events.map((e) => (e.memberIds.every((id) => known.has(id)) ? e : { ...e, memberIds: e.memberIds.filter((id) => known.has(id)) }));
  }
  /** Events are read by the whole family, so a link to a private album is not sent (the photos module's table). */
  function sharedAlbums<T extends { albumId: ID | null }>(events: T[]): T[] {
    if (events.every((e) => e.albumId === null)) return events;
    const secret = new Set((app.db.prepare('SELECT id FROM albums WHERE private = 1').all() as { id: string }[]).map((a) => a.id));
    return events.map((e) => (e.albumId !== null && secret.has(e.albumId) ? { ...e, albumId: null } : e));
  }
  const present = (e: EventRecord): CalendarEvent => sharedAlbums(liveMembers([publicEvent(e)]))[0];

  function checkGuests(ids: ID[]): ID[] {
    const wanted = uniq(ids);
    const known = new Set((app.db.prepare('SELECT id FROM guests').all() as { id: string }[]).map((g) => g.id));
    if (wanted.some((id) => !known.has(id))) throw badRequest('One of the guests on this event is not in your saved guests');
    return wanted;
  }

  const cleanPlace = (p: z.infer<typeof placeSchema>): EventPlace => ({
    name: p.name,
    address: p.address,
    lat: roundCoordinate(p.lat),
    lon: roundCoordinate(p.lon),
    source: p.source,
    osmRef: p.osmRef,
  });

  /** A group booking from a request, with the shares worked out and checked. `previous` keeps paid times as they were. */
  function cleanBooking(input: z.infer<typeof bookingSchema>, previous: GroupBooking | null, now: string): GroupBooking {
    const totalPence = toPence(input.total);
    if (totalPence < 1 || totalPence > MAX_TOTAL_PENCE) throw badRequest('The total must be between £0.01 and £1,000,000');
    const bookedBy = input.bookedBy ?? null;
    if (bookedBy !== null && !app.listMembers().some((m) => m.id === bookedBy)) throw badRequest('The person who booked it is not in the family');
    const stored = resolveSplit(app, input, totalPence, previous ? rowsOf(previous) : [], now);
    return { ...viewSplit(stored, totalPence), total: toPounds(totalPence), bookedBy };
  }

  const cleanReminders = (list: number[]): number[] => uniq(list).sort((a, b) => a - b);

  function cleanRule(rule: string | null | undefined): string | null {
    if (rule === null || rule === undefined || rule.trim() === '') return null;
    return normaliseRule(rule);
  }

  /** A repeat must land on at least one date, or the event would be invisible. */
  function assertRepeats(e: EventRecord): void {
    if (e.rrule && !hasAnyOccurrence(e.rrule, startFloatOf(e, tz()))) throw badRequest('That repeat never lands on a date');
  }

  /**
   * `base` with a patch applied: validates everything, converts times when
   * the event flips between timed and all-day, and keeps a series' excluded
   * dates and UNTIL lined up when its start moves.
   */
  function merge(base: EventRecord, patch: EventPatch, now = nowIso()): EventRecord {
    const household = tz();
    const next: EventRecord = { ...base };
    if (patch.title !== undefined) next.title = patch.title;
    if (patch.description !== undefined) next.description = patch.description;
    if (patch.location !== undefined) next.location = patch.location;
    if (patch.categoryId !== undefined) next.categoryId = checkCategory(patch.categoryId);
    if (patch.memberIds !== undefined) next.memberIds = checkMembers(patch.memberIds);
    if (patch.reminders !== undefined) next.reminders = cleanReminders(patch.reminders);
    if (patch.albumId !== undefined) next.albumId = patch.albumId;
    if (patch.place !== undefined) next.place = patch.place === null ? null : cleanPlace(patch.place);
    if (patch.guestIds !== undefined) next.guestIds = checkGuests(patch.guestIds);
    if (patch.booking !== undefined) next.booking = patch.booking === null ? null : cleanBooking(patch.booking, base.booking, now);

    next.allDay = patch.allDay ?? base.allDay;
    const flipped = next.allDay !== base.allDay;
    if (patch.start !== undefined || patch.end !== undefined) {
      if (flipped && (patch.start === undefined || patch.end === undefined)) {
        throw badRequest('Send both start and end when switching between all-day and timed');
      }
      Object.assign(next, checkTimes(next.allDay, patch.start ?? base.start, patch.end ?? base.end));
    } else if (flipped && next.allDay) {
      // Timed → all-day: the local days it touched (an end at exactly midnight belongs to the day before).
      const zone = zoneOf(base, household);
      const startMs = Date.parse(base.start);
      const endMs = Date.parse(base.end);
      next.start = localDate(zone, new Date(startMs));
      next.end = localDate(zone, new Date(endMs > startMs ? endMs - 1 : endMs));
    } else if (flipped) {
      // All-day → timed: 09:00 on its first day to 10:00 on its last keeps it visible and easy to adjust.
      next.start = zonedToUtc(household, base.start, '09:00').toISOString();
      next.end = zonedToUtc(household, base.end, '10:00').toISOString();
    }
    if (next.allDay) next.tz = null;

    const givenRule = patch.rrule !== undefined ? cleanRule(patch.rrule) : undefined;
    next.rrule = givenRule !== undefined ? givenRule : base.rrule;
    if (!next.rrule) {
      next.exdates = [];
      next.tz = null;
      return next;
    }

    const was = startFloatOf(base, household);
    const is = startFloatOf(next, household);
    const delta = is - was;
    if (delta !== 0 || flipped) {
      if (base.rrule) {
        next.exdates = uniq(base.exdates.map((x) => fromFloatOf(next, ruleFloatOf(base, x, household) + delta, household))).sort();
      }
      // A rule the client did not touch follows the series: the day it names, and an UNTIL's time of day.
      if (givenRule === undefined || givenRule === base.rrule) next.rrule = shiftUntilTime(moveNamedDay(next.rrule, was, is), was, is);
    }
    assertRepeats(next);
    return next;
  }

  const earlier = (allDay: boolean, a: string, b: string): boolean => (allDay ? a < b : Date.parse(a) < Date.parse(b));

  /** Does a series still have at least one occurrence that is not excluded? (Endless series always do.) */
  function hasLiveOccurrence(e: EventRecord): boolean {
    if (!e.rrule) return true;
    const household = tz();
    const startFloat = startFloatOf(e, household);
    const last = lastOccurrence(e.rrule, startFloat, e.countBound);
    if (last === null) return true;
    const excluded = new Set(e.exdates.map((x) => ruleFloatOf(e, x, household)));
    return expand(e.rrule, startFloat, startFloat, last, undefined, e.countBound).some((f) => !excluded.has(f));
  }

  type Occurrence = { start: string; end: string; float: number };
  type Scope =
    /** `from`: "this and following" on a date with no earlier date left, so the series is taken on from there. */
    | { kind: 'all'; from?: Occurrence }
    | { kind: 'one' | 'following'; occurrence: Occurrence };

  /** Work out what a scoped write applies to. One-off events and `scope=all` act on the whole event. */
  function resolveScope(e: EventRecord, query: unknown): Scope {
    const { scope = 'all', occurrenceStart } = parse(scopeQuery, query ?? {});
    if (!e.rrule || scope === 'all') return { kind: 'all' };
    if (!occurrenceStart) throw badRequest('occurrenceStart is required to change one date of a repeating event');
    const household = tz();
    const valid = e.allDay ? isValidIsoDate(occurrenceStart) : parseInstant(occurrenceStart) !== null;
    const occurrence = valid ? findOccurrence(e, occurrenceStart, household) : null;
    if (!occurrence) throw badRequest('That is not one of the dates of this repeating event');
    if (scope === 'following') {
      // "This and following" from the first live date is the whole series.
      const startFloat = startFloatOf(e, household);
      const excluded = new Set(e.exdates.map((x) => ruleFloatOf(e, x, household)));
      const anyBefore = expand(e.rrule, startFloat, startFloat, occurrence.float - 1, undefined, e.countBound).some((f) => !excluded.has(f));
      if (!anyBefore) return occurrence.float > startFloat ? { kind: 'all', from: occurrence } : { kind: 'all' };
    }
    return { kind: scope, occurrence };
  }

  /** A series as it carries on from one of its dates: what has been used of a COUNT, and excluded before it, goes. */
  function startingAt(e: EventRecord, occ: Occurrence): EventRecord {
    const used = countBefore(e.rrule!, startFloatOf(e, tz()), occ.float);
    return { ...e, start: occ.start, end: occ.end, rrule: continueRule(e.rrule!, used), exdates: e.exdates.filter((x) => !earlier(e.allDay, x, occ.start)) };
  }

  /** A local, editable event by id — or the right refusal. */
  function editable(id: string): EventRecord {
    if (isBirthdayId(id)) {
      const member = app.listMembers().find((m) => m.id === id.slice(BIRTHDAY_PREFIX.length));
      if (!member?.birthday) throw notFound('No such event');
      throw forbidden(`Birthdays come from the family list — change ${member.name}'s birthday there`);
    }
    const e = store.event(id);
    if (!e) throw notFound('No such event');
    if (e.source !== 'local') throw forbidden('This event comes from a subscribed calendar and cannot be changed here');
    return e;
  }

  /* ─────────────────────────── Notifications ────────────────────────── */

  function whenText(e: Pick<CalendarEvent, 'allDay' | 'start' | 'end'>): string {
    const settings = app.settings.get();
    const day: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };
    if (e.allDay) {
      const fmt = new Intl.DateTimeFormat('en-GB', { ...day, timeZone: 'UTC' });
      const first = fmt.format(new Date(`${e.start}T00:00:00Z`));
      return e.end === e.start ? first : `${first} – ${fmt.format(new Date(`${e.end}T00:00:00Z`))}`;
    }
    const fmt = new Intl.DateTimeFormat('en-GB', {
      ...day,
      hour: 'numeric',
      minute: '2-digit',
      hour12: settings.timeFormat === '12h',
      timeZone: settings.timezone,
    });
    return fmt.format(new Date(e.start));
  }

  /** When each child's last few notifications about events went out. */
  const announced = new Map<ID, number[]>();
  function mayAnnounce(actorId: ID): boolean {
    if (app.listMembers().find((m) => m.id === actorId)?.role !== 'child') return true;
    const now = Date.now();
    const recent = (announced.get(actorId) ?? []).filter((t) => now - t < 3_600_000);
    const ok = recent.length < ANNOUNCEMENTS_PER_HOUR;
    announced.set(actorId, ok ? [...recent, now] : recent);
    return ok;
  }

  /** Tell the other people on an event that it is new or has moved. Never throws. */
  function announce(kind: 'created' | 'moved', e: CalendarEvent, actorId: ID | null): void {
    try {
      const involvesOthers = e.memberIds.length === 0 || e.memberIds.some((id) => id !== actorId);
      if (!involvesOthers) return;
      // Filling in history: nobody needs a ping about something already over.
      const endMs = e.allDay ? zonedToUtc(tz(), e.end, '23:59').getTime() : Date.parse(e.end);
      if (!e.rrule && endMs < Date.now()) return;
      const notify = app.services.notify;
      if (!notify) return;
      if (actorId && !mayAnnounce(actorId)) return;
      const actor = actorId ? app.listMembers().find((m) => m.id === actorId)?.name : undefined;
      const when = whenText(e);
      const place = e.location ? ` · ${e.location}` : '';
      const day = e.allDay ? e.start : localDate(tz(), new Date(e.start));
      const sent = notify.send({
        kind: 'event',
        title: kind === 'created' ? `New event: ${e.title}` : `Event moved: ${e.title}`,
        body:
          kind === 'created'
            ? `${when}${place}${actor ? ` — added by ${actor}` : ''}`
            : `Now ${when}${place}${actor ? ` — changed by ${actor}` : ''}`,
        url: `/calendar?date=${day}&event=${encodeURIComponent(e.id)}`,
        memberIds: e.memberIds.length > 0 ? e.memberIds : undefined,
        exceptMemberId: actorId,
        dedupeKey: `event-${kind}:${e.id}:${e.start}:${e.end}`,
        about: { type: 'event-news', id: e.id },
      });
      Promise.resolve(sent).catch((err) => app.log.warn({ err }, 'event notification failed'));
    } catch (err) {
      app.log.warn({ err }, 'event notification failed');
    }
  }

  const timeChanged = (a: Pick<CalendarEvent, 'allDay' | 'start' | 'end'>, b: Pick<CalendarEvent, 'allDay' | 'start' | 'end'>): boolean =>
    a.allDay !== b.allDay || a.start !== b.start || a.end !== b.end;

  /* ─────────────────────────────── Queries ──────────────────────────── */

  /**
   * The occurrences of `events` in the range, up to the limits of one read (the rest are left out). Events made in
   * Homewick go first, then those brought in from a file or Google, then subscribed calendars, one-offs before repeats
   * in each, so that a calendar from elsewhere with very many dates does not crowd out the family's own.
   */
  function occurrencesWithin(events: EventRecord[], range: Range, household: string): EventOccurrence[] {
    const rank = (e: EventRecord): number => (e.feedId ? 4 : e.uid ? 2 : 0) + (e.rrule ? 1 : 0);
    const out: EventOccurrence[] = [];
    let text = MAX_TEXT_PER_READ;
    withReadBudget(() => {
      for (const e of [...events].sort((a, b) => rank(a) - rank(b))) {
        const left = MAX_OCCURRENCES_PER_READ - out.length;
        if (left <= 0 || text <= 0) return;
        // Every date is sent with the event's words and excluded dates, so long ones allow fewer.
        const size = e.title.length + e.description.length + e.location.length + e.exdates.length * 27;
        const some = occurrencesOf(e, range, household, Math.min(left, Math.ceil(text / Math.max(1, size))));
        for (const o of some) out.push(o);
        text -= size * some.length;
      }
    });
    return out;
  }

  function occurrences(from: string, to: string, opts: { memberId?: string; categoryId?: string; clamp?: boolean; anyBirthYear?: boolean } = {}): EventOccurrence[] {
    const household = tz();
    const range = parseRange(household, from, to, opts.clamp ?? false);
    const stored = store.eventsInWindow(range.fromMs, range.toMs);
    let list = occurrencesWithin(opts.categoryId ? stored.filter((e) => e.categoryId === opts.categoryId) : stored, range, household);
    const members = app.listMembers();
    if (members.some((m) => m.birthday)) {
      const birthdayCategory = store.birthdayCategoryId();
      if (!opts.categoryId || opts.categoryId === birthdayCategory) list.push(...birthdayOccurrences(members, birthdayCategory, range, opts.anyBirthYear));
    }
    list = sharedAlbums(liveMembers(list));
    // An event with nobody named on it is for the whole family, so it matches any member.
    if (opts.memberId) list = list.filter((o) => o.memberIds.length === 0 || o.memberIds.includes(opts.memberId!));
    return sortOccurrences(list, household);
  }

  /**
   * The wall display never shows event notes, so it is never sent them. A birthday is sent as this year's day, never
   * with the year of birth (a display is told "never birthdays", and the age lives in the notes line that is dropped).
   */
  const forWall = <T extends { description: string; source: string; start: string; end: string; occurrenceStart?: string; occurrenceEnd?: string }>(req: FastifyRequest, e: T): T => {
    if (req.auth?.role !== 'display') return e;
    const out = e.description ? { ...e, description: '' } : e;
    if (e.source !== 'birthday') return out;
    return { ...out, start: e.occurrenceStart ?? e.start, end: e.occurrenceEnd ?? e.end };
  };

  /**
   * What each kind of person may see of an event. Costs are for grown-ups, as trip costs are: children and wall
   * displays are always sent no booking. A wall display is not told who the household's guests are either.
   */
  const forViewer = <T extends Parameters<typeof forWall>[1] & { guestIds: ID[]; booking: GroupBooking | null }>(req: FastifyRequest, e: T): T => {
    const role = req.auth?.role;
    let out = forWall(req, e);
    if (out.booking && role !== 'admin' && role !== 'adult') out = { ...out, booking: null };
    if (role === 'display' && out.guestIds.length > 0) out = { ...out, guestIds: [] };
    return out;
  };

  /** A child may not set up (or take away) a group booking: it is money. */
  const noChildBooking = (req: FastifyRequest): void => {
    if (req.auth?.role === 'child' && req.body && typeof req.body === 'object' && (req.body as { booking?: unknown }).booking !== undefined) {
      throw forbidden('Only a grown-up can set up a group booking');
    }
  };

  app.get('/api/events', async (req): Promise<EventOccurrence[]> => {
    const query = parse(rangeQuery, req.query);
    // A wall display is shown a birthday in every year asked for, so where they begin does not give the year of birth.
    const anyBirthYear = req.auth?.role === 'display';
    return occurrences(query.from, query.to, { memberId: query.memberId, categoryId: query.categoryId, anyBirthYear }).map((o) => forViewer(req, o));
  });

  /** The date a repeat is on next, or its last once it has finished: what to show when no date was asked for. */
  function nextStart(e: EventRecord): string | undefined {
    if (!e.rrule) return undefined;
    const household = tz();
    const today = localDate(household);
    const [next] = occurrencesOf(e, parseRange(household, today, addDays(today, 5 * 365)), household, 1);
    if (next) return next.occurrenceStart;
    const last = lastOccurrence(e.rrule, startFloatOf(e, household), e.countBound);
    if (last === null) return undefined;
    // A few dates at the very end may have been taken out, so look back over the last year or so of them.
    const end = floatToDate(last) < today ? floatToDate(last) : today;
    const from = addDays(end, -400);
    return occurrencesOf(e, parseRange(household, from < FIRST_CALENDAR_DAY ? FIRST_CALENDAR_DAY : from, end), household).at(-1)?.occurrenceStart;
  }

  app.get<{ Params: { id: string } }>('/api/events/:id', async (req): Promise<CalendarEvent & { nextStart?: string }> => {
    const { id } = req.params;
    if (isBirthdayId(id)) {
      const member = app.listMembers().find((m) => m.id === id.slice(BIRTHDAY_PREFIX.length));
      const event = member ? birthdayEvent(member, store.birthdayCategoryId()) : null;
      if (!event) throw notFound('No such event');
      // A display only learns about birthdays through the events it is shown (this year's day, no year of birth).
      if (req.auth?.role === 'display') throw notFound('No such event');
      return event;
    }
    const e = store.event(id);
    if (!e) throw notFound('No such event');
    return { ...forViewer(req, present(e)), nextStart: nextStart(e) };
  });

  /* ─────────────────────────────── Writes ───────────────────────────── */

  app.post('/api/events', async (req): Promise<CalendarEvent> => {
    noChildBooking(req);
    const body = parse(eventCreate, req.body);
    const allDay = body.allDay ?? false;
    const now = nowIso();
    const event: EventRecord = {
      id: newId(),
      title: body.title,
      description: body.description ?? '',
      location: body.location ?? '',
      categoryId: checkCategory(body.categoryId ?? null),
      memberIds: checkMembers(body.memberIds ?? []),
      allDay,
      ...checkTimes(allDay, body.start, body.end),
      rrule: cleanRule(body.rrule),
      exdates: [],
      reminders: cleanReminders(body.reminders ?? []),
      albumId: body.albumId ?? null,
      place: body.place ? cleanPlace(body.place) : null,
      guestIds: checkGuests(body.guestIds ?? []),
      booking: body.booking ? cleanBooking(body.booking, null, now) : null,
      source: 'local',
      feedId: null,
      createdBy: req.auth!.memberId,
      createdAt: now,
      updatedAt: now,
      uid: null,
      tz: null,
      seriesId: null,
      seriesStart: null,
    };
    assertRepeats(event);
    store.saveEvent(event, tz());
    app.bus.publish('events');
    hooks.emit([{ kind: 'saved', event, previous: null }]);
    platform.created(req, event);
    const created = present(event);
    announce('created', created, req.auth!.memberId);
    return forViewer(req, created);
  });

  app.patch<{ Params: { id: string } }>('/api/events/:id', async (req): Promise<CalendarEvent> => {
    const current = editable(req.params.id);
    // The same rule as deleting: children change what they made or what they are named on, never the grown-ups' plans.
    if (!mayDeleteEvent(current, req.auth!)) throw forbidden('Only a grown-up can change this event');
    noChildBooking(req);
    const patch = parse(eventPatch, req.body ?? {});
    const scope = resolveScope(current, req.query);
    const household = tz();
    const actor = req.auth!.memberId;
    const now = nowIso();
    // A series carries on from a time that exists on that day, so that it keeps its hour.
    const onward = scope.kind === 'all' ? scope.from : scope.kind === 'following' ? scope.occurrence : undefined;
    if (onward && !current.allDay && floatOf(current, onward.start, household) !== onward.float) {
      throw badRequest('The clocks go forward that day. To change this and later dates, start from the next date.');
    }

    if (scope.kind === 'all') {
      const base = scope.from ? startingAt(current, scope.from) : current;
      const next = merge(base, patch, now);
      next.updatedAt = now;
      store.saveEvent(next, household);
      app.bus.publish('events');
      hooks.emit([{ kind: 'saved', event: next, previous: current }]);
      platform.updated(req, { ...current, start: base.start, end: base.end }, next);
      const result = present(next);
      if (timeChanged(base, next)) announce('moved', result, actor);
      return forViewer(req, result);
    }

    const occ = scope.occurrence;

    if (scope.kind === 'one') {
      // Take this date out of the series and stand a one-off event in its place.
      const detached = merge(
        // A group booking belongs to the series as a whole, so a single date starts without one unless it is given here.
        { ...current, id: newId(), start: occ.start, end: occ.end, rrule: null, exdates: [], uid: null, tz: null, booking: null },
        { ...patch, rrule: null },
        now,
      );
      // Who made it does not change with the split: that decides what a child may change (the activity log says who did this).
      Object.assign(detached, { seriesId: current.id, seriesStart: occ.start, createdBy: current.createdBy, createdAt: now, updatedAt: now });
      const master: EventRecord = { ...current, exdates: uniq([...current.exdates, occ.start]).sort(), updatedAt: now };
      store.transaction(() => {
        store.saveEvent(master, household);
        store.saveEvent(detached, household);
      });
      app.bus.publish('events');
      hooks.emit([
        { kind: 'saved', event: master, previous: current },
        { kind: 'saved', event: detached, previous: null, parentId: current.id },
      ]);
      platform.updated(req, { ...current, start: occ.start, end: occ.end }, detached, 'one date');
      const result = present(detached);
      if (timeChanged({ allDay: current.allDay, start: occ.start, end: occ.end }, detached)) announce('moved', result, actor);
      return forViewer(req, result);
    }

    // This and following: end the old series the day before, start a new one here.
    const next = merge(
      {
        ...startingAt(current, occ),
        id: newId(),
        uid: null,
        booking: null, // stays with the series it was made for, unless a new one is given here
      },
      patch,
      now,
    );
    Object.assign(next, { seriesId: null, seriesStart: null, createdBy: current.createdBy, createdAt: now, updatedAt: now });
    const master: EventRecord = {
      ...current,
      rrule: truncateBefore(current.rrule!, occ.float),
      exdates: current.exdates.filter((x) => earlier(current.allDay, x, occ.start)),
      updatedAt: now,
    };
    store.transaction(() => {
      store.saveEvent(master, household);
      store.saveEvent(next, household);
      store.moveDetached(current.id, next.id, occ.start);
    });
    app.bus.publish('events');
    hooks.emit([
      { kind: 'saved', event: master, previous: current },
      { kind: 'saved', event: next, previous: null, parentId: current.id },
    ]);
    platform.updated(req, { ...current, start: occ.start, end: occ.end }, next, 'this and later dates');
    const result = present(next);
    if (timeChanged({ allDay: current.allDay, start: occ.start, end: occ.end }, next)) announce('moved', result, actor);
    return forViewer(req, result);
  });

  app.delete<{ Params: { id: string } }>('/api/events/:id', async (req): Promise<{ ok: true; trashId: ID | null }> => {
    const current = editable(req.params.id);
    // Children may delete what they made or what they are on, never the grown-ups' plans or a whole-family event.
    if (!mayDeleteEvent(current, req.auth!)) throw forbidden('Only a grown-up can delete this event');
    const scope = resolveScope(current, req.query);
    const household = tz();
    const now = nowIso();

    const changes: LocalEventChange[] = [];
    let removed: EventRecord[] | null = null;
    /** Changed dates that carry on as events of their own when their series goes. */
    let released: EventRecord[] = [];
    let taken: { which: 'one' | 'following'; from: string; detached: EventRecord[] } | null = null;
    // A group booking is money: a child's delete never takes one away.
    const booked = (e: EventRecord): boolean => req.auth!.role === 'child' && e.booking !== null;
    // A child's delete of a series leaves the changed dates they could not delete one by one.
    const mayNot = (d: EventRecord): boolean => !mayDeleteEvent(d, req.auth!) || booked(d);

    /** Remove the series and its changed dates, except `kept`. False, with nothing done, when one of those needs it. */
    const removeSeries = (kept: EventRecord[]): boolean => {
      if (kept.some((d) => hooks.holdsSeries(d.id))) return false;
      if (booked(current)) throw forbidden('This has a group booking, so only a grown-up can delete it');
      const stay = new Set(kept.map((d) => d.id));
      const gone = store.detached(current.id).filter((d) => !stay.has(d.id));
      removed = gone;
      released = kept;
      changes.push({ kind: 'deleted', event: current }, ...gone.map((event): LocalEventChange => ({ kind: 'deleted', event })));
      for (const d of kept) store.saveEvent({ ...d, seriesId: null, seriesStart: null }, household);
      for (const d of gone) store.deleteEvent(d.id);
      store.deleteEvent(current.id);
      return true;
    };

    /** End the series before `occ`, and remove the changed dates from then on. */
    const endBefore = (occ: Occurrence): void => {
      const master: EventRecord = {
        ...current,
        rrule: truncateBefore(current.rrule!, occ.float),
        exdates: current.exdates.filter((x) => earlier(current.allDay, x, occ.start)),
        updatedAt: now,
      };
      const gone = store.detached(current.id, occ.start).filter((d) => !mayNot(d));
      taken = { which: 'following', from: occ.start, detached: gone };
      changes.push({ kind: 'saved', event: master, previous: current }, ...gone.map((event): LocalEventChange => ({ kind: 'deleted', event })));
      store.saveEvent(master, household);
      for (const d of gone) store.deleteEvent(d.id);
    };

    store.transaction(() => {
      if (scope.kind === 'one') {
        const occ = scope.occurrence;
        const master: EventRecord = { ...current, exdates: uniq([...current.exdates, occ.start]).sort(), updatedAt: now };
        // Removing the last of the series' own dates removes the series. Dates changed on their own stay.
        if (!hasLiveOccurrence(master) && removeSeries(store.detached(current.id))) return;
        taken = { which: 'one', from: occ.start, detached: [] };
        changes.push({ kind: 'saved', event: master, previous: current });
        store.saveEvent(master, household);
      } else if (scope.kind === 'following') {
        endBefore(scope.occurrence);
      } else {
        const chosen = scope.kind === 'all' ? scope.from : undefined;
        const from = chosen?.start;
        const kept = store.detached(current.id).filter((d) => mayNot(d) || (from !== undefined && earlier(current.allDay, d.seriesStart!, from)));
        if (!removeSeries(kept)) {
          endBefore(chosen ?? { start: current.start, end: current.end, float: startFloatOf(current, household) });
          return;
        }
        // The last changed date of a series with none of its own left takes the empty series with it.
        const series = current.seriesId ? store.event(current.seriesId) : null;
        if (series?.rrule && !booked(series) && !hasLiveOccurrence(series) && store.detached(series.id).length === 0) {
          changes.push({ kind: 'deleted', event: series });
          store.deleteEvent(series.id);
        }
      }
    });
    hooks.emit(changes);
    // Set inside the transaction above, which the compiler does not follow.
    const dates = taken as { which: 'one' | 'following'; from: string; detached: EventRecord[] } | null;
    let trashId: ID | null = null;
    if (removed) trashId = platform.deleted(req, current, removed, released);
    else if (dates) trashId = platform.removedDates(req, current, dates.which, dates.from, dates.detached);
    app.bus.publish('events');
    return { ok: true, trashId };
  });

  /* ─────────────────────── Notifications about events ─────────────────────── */

  // "Dentist in 30 minutes": about one occurrence. It goes when that occurrence is no longer at that time or no longer
  // includes this person (the reminder's own end time covers it passing). There is nothing to press.
  handleSubject(app, 'event', {
    topics: ['events'],
    state(about, memberId, cache): SubjectState {
      const start = about.date;
      if (!start) return { open: false, how: 'gone' };
      const allDay = !start.includes('T');
      const when = allDay ? Date.parse(`${start}T12:00:00Z`) : Date.parse(start);
      if (!Number.isFinite(when)) return { open: false, how: 'gone' };
      const day = allDay ? start.slice(0, 10) : localDate(tz(), new Date(when));
      const key = `events:${day}`;
      const list = (cache.get(key) as EventOccurrence[] | undefined) ?? occurrences(day, day, { clamp: true });
      cache.set(key, list);
      const occ = list.find((o) => o.id === about.id && o.occurrenceStart === start);
      if (!occ) return { open: false, how: 'gone' };
      if (occ.memberIds?.length && !occ.memberIds.includes(memberId)) return { open: false, how: 'gone' };
      return { open: true };
    },
  });

  // "New event" and "Event moved": gone once the event is deleted. (A later move is its own news.)
  handleSubject(app, 'event-news', {
    topics: ['events'],
    state(about): SubjectState {
      return store.event(about.id) ? { open: true } : { open: false, how: 'gone' };
    },
  });

  /* ─────────────────────────────── Service ──────────────────────────── */

  app.services.events = {
    // Other areas (Ember, reminders, the day planner) never get costs or the names behind them: only where and when.
    occurrences: (from, to) => occurrences(from, to, { clamp: true }).map((o) => (o.booking || o.guestIds.length > 0 ? { ...o, booking: null, guestIds: [] } : o)),
  };
  app.services.calendar = {
    eventExists: (eventId) => calendarHooks(app).store.event(eventId) !== null,
    onEventDeleted(listener) {
      calendarHooks(app).onLocalChange((changes) => {
        for (const change of changes) if (change.kind === 'deleted') listener(change.event.id);
      });
    },
  };

  return { occurrences };
}
