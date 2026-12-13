/**
 * Date nights: the family's list of things to do together, matched to the evenings (and weekend
 * days) when everyone picked has nothing in the calendar. Adults only.
 *
 * "Free" means: no timed event involving any of them overlaps the window (18:00–23:00 for an
 * evening, 10:00–17:00 for a Saturday or Sunday), and none of them is away on an all-day event that
 * spans several days and names them. Other all-day entries (an inset day, a birthday, "School holidays"
 * with nobody named, a subscribed term-dates feed) do not rule the evening out — they are listed with the
 * slot so people can judge. A timed event with nobody named involves everyone.
 *
 * "Add to calendar" is done here, not in the browser, so the idea knows its calendar entry: the entry is
 * made through the calendar's own route as the person asking, and the link is dropped if the entry goes.
 */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { CalendarEvent, DateIdea, DateNearbyEvent, DateNightPlan, DateSlot, DateSuggestion, EventOccurrence, ID, IsoDate, NearbyEvent } from '@homewick/shared';
import { addDays, badRequest, httpError, keyedQueue, localDate, localTime, newId, notFound, nowIso, parse, weekday, zonedToUtc } from '../../core/util.js';
import type { Actor } from '../../core/types.js';
import { daysBetween, isRealDate } from './dates.js';
import { nameOf } from './notes.js';
import { activity, toTrash, type TrashRegistration } from './platform.js';
import { memberViewer, money, occasionsState, safeTimezone, todayFor } from './state.js';

/** Recently deleted: a date idea (grown-ups only, like the ideas themselves). */
export const DATE_TRASH = 'occasions.date-idea';

interface IdeaRow {
  id: string;
  title: string;
  setting: string;
  suits: string;
  rough_cost: number | null;
  notes: string;
  last_done: string | null;
  times_done: number;
  created_by: string | null;
  created_at: string;
  event_id: string | null;
  event_date: string | null;
}

const toIdea = (r: IdeaRow, onCalendar: boolean): DateIdea => ({
  id: r.id,
  title: r.title,
  setting: r.setting === 'home' ? 'home' : 'out',
  suits: r.suits === 'evening' || r.suits === 'day' ? r.suits : 'either',
  roughCost: r.rough_cost,
  notes: r.notes,
  lastDone: r.last_done,
  timesDone: r.times_done,
  createdBy: r.created_by,
  createdAt: r.created_at,
  calendarEventId: onCalendar ? r.event_id : null,
  calendarDate: onCalendar ? r.event_date : null,
});

const isoDate = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
const fields = {
  title: z.string().trim().min(1, 'give it a name').max(120),
  setting: z.enum(['home', 'out']),
  suits: z.enum(['evening', 'day', 'either']),
  roughCost: z.number().finite().min(0, 'cannot be negative').max(100_000).nullable(),
  notes: z.string().trim().max(1000),
  lastDone: isoDate.nullable(),
};
const createSchema = z.object({
  title: fields.title,
  setting: fields.setting.optional(),
  suits: fields.suits.optional(),
  roughCost: fields.roughCost.optional(),
  notes: fields.notes.optional(),
  lastDone: fields.lastDone.optional(),
});
const patchSchema = z.object(fields).partial();
const doneSchema = z.object({ date: isoDate.optional() });
const calendarSchema = z.object({
  date: isoDate,
  start: z.string().min(1).max(40),
  end: z.string().min(1).max(40),
  memberIds: z.array(z.string().min(1)).max(40).optional(),
});

/* ───────────────────────────── Finding free time ───────────────────────────── */

export const EVENING = { from: '18:00', to: '23:00', start: '19:00', end: '22:00' } as const;
export const DAYTIME = { from: '10:00', to: '17:00', start: '10:30', end: '15:30' } as const;

export interface FreeSlot {
  date: IsoDate;
  kind: 'evening' | 'day';
  alsoThatDay: string[];
}

const involves = (o: Pick<EventOccurrence, 'memberIds'>, memberIds: ID[]): boolean => o.memberIds.length === 0 || o.memberIds.some((id) => memberIds.includes(id));

/**
 * Evenings and weekend days in [from, to] when none of `memberIds` has anything on.
 * `skipEveningOn` drops the evening of that day (today, once it is too late to plan one).
 */
export function findFreeSlots(occurrences: EventOccurrence[], memberIds: ID[], from: IsoDate, to: IsoDate, timezone: string, opts: { skipDayOn?: IsoDate; skipEveningOn?: IsoDate } = {}): FreeSlot[] {
  const theirs = occurrences.filter((o) => o.source !== 'birthday' && involves(o, memberIds));
  const timed = theirs.filter((o) => !o.allDay).map((o) => ({ start: Date.parse(o.occurrenceStart), end: Date.parse(o.occurrenceEnd) }));
  const allDay = theirs
    .filter((o) => o.allDay)
    .map((o) => ({ start: o.occurrenceStart.slice(0, 10), end: o.occurrenceEnd.slice(0, 10), title: o.title, named: o.memberIds.some((id) => memberIds.includes(id)) }));
  const birthdays = occurrences.filter((o) => o.source === 'birthday' && involves(o, memberIds));

  const busy = (date: IsoDate, window: { from: string; to: string }): boolean => {
    const a = zonedToUtc(timezone, date, window.from).getTime();
    const b = zonedToUtc(timezone, date, window.to).getTime();
    return timed.some((t) => t.start < b && Math.max(t.end, t.start + 1) > a);
  };

  const out: FreeSlot[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const spanning = allDay.filter((e) => e.start <= date && e.end >= date);
    // One of them away for days (a holiday, a work trip): not a date night. Several days with nobody
    // named ("School holidays") is just something going on — listed below, for them to judge.
    if (spanning.some((e) => e.end > e.start && e.named)) continue;
    const alsoThatDay = [...spanning.map((e) => e.title), ...birthdays.filter((b) => b.occurrenceStart.slice(0, 10) === date).map((b) => b.title)];
    const dow = weekday(date);
    if ((dow === 0 || dow === 6) && date !== opts.skipDayOn && !busy(date, DAYTIME)) out.push({ date, kind: 'day', alsoThatDay });
    if (date !== opts.skipEveningOn && !busy(date, EVENING)) out.push({ date, kind: 'evening', alsoThatDay });
  }
  return out;
}

/**
 * Ideas in the order to suggest them: never done first, then the ones done longest ago.
 * Anything done in the last four weeks goes to the back of the queue.
 */
export function rankIdeas(ideas: DateIdea[], today: IsoDate): DateIdea[] {
  const recent = (i: DateIdea) => i.lastDone !== null && daysBetween(i.lastDone, today) < 28;
  return [...ideas].sort((a, b) => {
    if (recent(a) !== recent(b)) return recent(a) ? 1 : -1;
    if (a.lastDone === null && b.lastDone !== null) return -1;
    if (b.lastDone === null && a.lastDone !== null) return 1;
    if (a.lastDone !== b.lastDone) return (a.lastDone ?? '').localeCompare(b.lastDone ?? '');
    return a.timesDone - b.timesDone || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  });
}

/** Up to `perSlot` ideas for each slot, working round the ranked list so different evenings get different ideas. */
export function suggestIdeas(slots: FreeSlot[], ranked: DateIdea[], perSlot = 2): DateIdea[][] {
  const cursor = { evening: 0, day: 0 };
  return slots.map((slot) => {
    const fits = ranked.filter((i) => i.suits === 'either' || i.suits === slot.kind);
    const picks: DateIdea[] = [];
    for (let n = 0; n < Math.min(perSlot, fits.length); n++) picks.push(fits[(cursor[slot.kind] + n) % fits.length]);
    cursor[slot.kind] += picks.length;
    return picks;
  });
}

/* ─────────────────────────────────── Routes ────────────────────────────────── */

export interface DateIdeaStore {
  ideas(): DateIdea[];
  trashHandlers(): TrashRegistration[];
}

const MAX_SLOTS = 14;

export function registerDateNights(app: FastifyInstance): DateIdeaStore {
  const db = app.db;
  const q = {
    all: db.prepare('SELECT * FROM occasions_date_ideas ORDER BY created_at, rowid'),
    get: db.prepare('SELECT * FROM occasions_date_ideas WHERE id = ?'),
    insert: db.prepare(
      `INSERT INTO occasions_date_ideas (id, title, setting, suits, rough_cost, notes, last_done, times_done, created_by, created_at)
       VALUES (@id, @title, @setting, @suits, @rough_cost, @notes, @last_done, @times_done, @created_by, @created_at)`,
    ),
    update: db.prepare('UPDATE occasions_date_ideas SET title = @title, setting = @setting, suits = @suits, rough_cost = @rough_cost, notes = @notes, last_done = @last_done, times_done = @times_done WHERE id = @id'),
    remove: db.prepare('DELETE FROM occasions_date_ideas WHERE id = ?'),
    setEvent: db.prepare('UPDATE occasions_date_ideas SET event_id = ?, event_date = ? WHERE id = ?'),
    forgetEvent: db.prepare('UPDATE occasions_date_ideas SET event_id = NULL, event_date = NULL WHERE event_id = ?'),
  };

  /** Still on the calendar? (Someone may have deleted the entry there.) */
  const linked = (r: IdeaRow): boolean => r.event_id !== null && (app.services.calendar?.eventExists(r.event_id) ?? false);
  const idea = (r: IdeaRow): DateIdea => toIdea(r, linked(r));
  const ideas = (): DateIdea[] => (q.all.all() as IdeaRow[]).map(idea);

  // Deleted from the calendar: the idea forgets the entry.
  app.services.calendar?.onEventDeleted((eventId) => {
    if (q.forgetEvent.run(eventId).changes) app.bus.publish('occasions');
  });

  /** The calendar's own routes, as the person asking — so its checks, reminders and sync all apply. */
  async function asCaller(req: FastifyRequest, method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) {
    const res = await app.inject({ method, url, headers: { cookie: req.headers.cookie ?? '' }, ...(payload ? { payload } : {}) });
    let body: unknown = null;
    try {
      body = res.json();
    } catch {
      body = null;
    }
    return { status: res.statusCode, body };
  }
  const getRow = (id: ID): IdeaRow => {
    const row = q.get.get(id) as IdeaRow | undefined;
    if (!row) throw notFound('No such date idea');
    return row;
  };
  const adult = { config: { adult: true } } as const;

  /** Date ideas are the grown-ups' own: every line about one is grown-ups only. */
  const record = (action: string, row: IdeaRow, actor: Actor, actorId: ID | null, words: string) =>
    activity(app, { action, recordType: DATE_TRASH, recordId: row.id, summary: `${nameOf(app, actorId)} ${words}`, url: '/occasions/dates', actor, adultOnly: true });

  app.get('/api/occasions/date-ideas', adult, async (): Promise<DateIdea[]> => rankIdeas(ideas(), todayFor(app)));

  app.post('/api/occasions/date-ideas', adult, async (req): Promise<DateIdea> => {
    const input = parse(createSchema, req.body);
    const row: IdeaRow = {
      id: newId(),
      title: input.title,
      setting: input.setting ?? 'out',
      suits: input.suits ?? 'either',
      rough_cost: input.roughCost === undefined || input.roughCost === null ? null : money(input.roughCost),
      notes: input.notes ?? '',
      last_done: input.lastDone ?? null,
      times_done: input.lastDone ? 1 : 0,
      created_by: req.auth?.memberId ?? null,
      created_at: nowIso(),
      event_id: null,
      event_date: null,
    };
    q.insert.run(row);
    record('created', row, req, req.auth?.memberId ?? null, `added a date idea: ${row.title}`);
    app.bus.publish('occasions');
    return idea(row);
  });

  app.patch('/api/occasions/date-ideas/:id', adult, async (req): Promise<DateIdea> => {
    const current = getRow((req.params as { id: string }).id);
    const patch = parse(patchSchema, req.body);
    const lastDone = patch.lastDone === undefined ? current.last_done : patch.lastDone;
    const next: IdeaRow = {
      ...current,
      title: patch.title ?? current.title,
      setting: patch.setting ?? current.setting,
      suits: patch.suits ?? current.suits,
      rough_cost: patch.roughCost === undefined ? current.rough_cost : patch.roughCost === null ? null : money(patch.roughCost),
      notes: patch.notes ?? current.notes,
      last_done: lastDone,
      times_done: lastDone === null ? 0 : Math.max(current.times_done, 1),
    };
    q.update.run(next);
    app.bus.publish('occasions');
    return idea(next);
  });

  app.delete('/api/occasions/date-ideas/:id', adult, async (req): Promise<{ ok: true }> => {
    const row = getRow((req.params as { id: string }).id);
    // The calendar entry stays: it is a plan in its own right by now.
    q.remove.run(row.id);
    toTrash(app, { recordType: DATE_TRASH, recordId: row.id, title: row.title, snapshot: { idea: row }, actor: req, adultOnly: true });
    record('deleted', row, req, req.auth?.memberId ?? null, `deleted a date idea: ${row.title}`);
    app.bus.publish('occasions');
    return { ok: true };
  });

  app.post('/api/occasions/date-ideas/:id/done', adult, async (req): Promise<DateIdea> => {
    const current = getRow((req.params as { id: string }).id);
    const input = parse(doneSchema, req.body ?? {});
    const today = todayFor(app);
    const date = input.date ?? today;
    if (date > today) throw badRequest('date: that has not happened yet');
    const next: IdeaRow = { ...current, last_done: current.last_done && current.last_done > date ? current.last_done : date, times_done: current.times_done + 1 };
    q.update.run(next);
    record('completed', next, req, req.auth?.memberId ?? null, `ticked off a date idea: ${next.title}`);
    app.bus.publish('occasions');
    return idea(next);
  });

  // Two taps at once (or two adults at once) on the same idea take turns, so the second sees the
  // first one's event and moves it rather than leaving a second evening on the calendar.
  const oneAtATime = keyedQueue();

  app.post('/api/occasions/date-ideas/:id/calendar', adult, (req) => oneAtATime((req.params as { id: string }).id, () => putOnCalendar(req)));

  async function putOnCalendar(req: FastifyRequest): Promise<DateIdea> {
    const viewer = memberViewer(req);
    const current = getRow((req.params as { id: string }).id);
    const input = parse(calendarSchema, req.body);
    const start = Date.parse(input.start);
    const end = Date.parse(input.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) throw badRequest('start: expected a date and time');
    if (end <= start) throw badRequest('end: must be after the start');
    if (input.date < todayFor(app)) throw badRequest('date: that day has gone');
    const known = new Set(app.listMembers().map((m) => m.id));
    for (const id of input.memberIds ?? []) if (!known.has(id)) throw badRequest('memberIds: that person is not in this household');
    if (!app.services.calendar) throw httpError(503, 'calendar_unavailable', 'The calendar is not available right now');

    // A nudge the evening before (19:00), or at once if that has already passed.
    const tz = safeTimezone(app.settings.get().timezone);
    const eveningBefore = zonedToUtc(tz, addDays(input.date, -1), '19:00').getTime();
    const minutes = Math.round((start - eveningBefore) / 60_000);
    const entry = {
      title: current.title,
      allDay: false,
      start: input.start,
      end: input.end,
      memberIds: input.memberIds ?? [viewer.memberId],
      reminders: minutes > 0 ? [minutes] : [],
    };
    // Moving it to another evening: the entry itself moves, so a move the calendar refuses changes nothing.
    let res = current.event_id && linked(current) ? await asCaller(req, 'PATCH', `/api/events/${encodeURIComponent(current.event_id)}`, entry) : null;
    // The family calendar is read by the children and the wall display too: the idea's notes stay with the grown-ups.
    if (!res || res.status === 404) res = await asCaller(req, 'POST', '/api/events', { ...entry, description: '' });
    if (res.status !== 200) {
      const body = (res.body ?? {}) as { error?: string; message?: string };
      throw httpError(res.status, body.error ?? 'calendar_refused', body.message ?? 'The calendar would not take it');
    }
    const event = res.body as CalendarEvent;
    q.setEvent.run(event.id, input.date, current.id);
    app.bus.publish('occasions');
    return idea(getRow(current.id));
  }

  app.delete('/api/occasions/date-ideas/:id/calendar', adult, (req) => oneAtATime((req.params as { id: string }).id, () => takeOffCalendar(req)));

  async function takeOffCalendar(req: FastifyRequest): Promise<DateIdea> {
    const current = getRow((req.params as { id: string }).id);
    if (current.event_id) {
      const res = await asCaller(req, 'DELETE', `/api/events/${encodeURIComponent(current.event_id)}`);
      // Already gone from the calendar is fine; anything else (not allowed, say) is passed on.
      if (res.status !== 200 && res.status !== 404) {
        const body = (res.body ?? {}) as { error?: string; message?: string };
        throw httpError(res.status, body.error ?? 'calendar_refused', body.message ?? 'The calendar would not remove it');
      }
      q.forgetEvent.run(current.event_id);
    }
    app.bus.publish('occasions');
    return idea(getRow(current.id));
  }

  /** Things on nearby, when Discover is set up. Never allowed to slow the page down or break it. */
  async function nearby(from: IsoDate, to: IsoDate): Promise<NearbyEvent[]> {
    const discover = app.services.discover;
    if (!discover) return [];
    try {
      const timeout = new Promise<NearbyEvent[]>((resolve) => setTimeout(() => resolve([]), 2500).unref());
      return await Promise.race([discover.nearbyEvents(from, to), timeout]);
    } catch {
      return [];
    }
  }

  app.get('/api/occasions/date-nights', adult, async (req): Promise<DateNightPlan> => {
    memberViewer(req);
    const query = req.query as { memberIds?: string; days?: string };
    const known = new Set(app.listMembers().map((m) => m.id));
    const memberIds = [...new Set((query.memberIds ?? '').split(',').map((s) => s.trim()).filter(Boolean))];
    if (memberIds.length < 2) throw badRequest('memberIds: pick at least two people');
    for (const id of memberIds) if (!known.has(id)) throw badRequest('memberIds: that person is not in this household');
    const days = query.days === undefined ? 28 : Number(query.days);
    if (!Number.isInteger(days) || days < 1 || days > 90) throw badRequest('days: expected a number of days from 1 to 90');

    const tz = safeTimezone(app.settings.get().timezone);
    const now = occasionsState(app).now();
    const today = localDate(tz, now);
    const to = addDays(today, days - 1);
    const clock = localTime(tz, now);

    let occurrences: EventOccurrence[] = [];
    let calendarAvailable = false;
    const events = app.services.events;
    if (events) {
      try {
        occurrences = events.occurrences(today, to);
        calendarAvailable = true;
      } catch (err) {
        app.log.warn({ err }, 'occasions: could not read the calendar for date nights');
      }
    }

    // Too late in the day to plan something for today.
    const free = findFreeSlots(occurrences, memberIds, today, to, tz, { skipDayOn: clock >= '09:00' ? today : undefined, skipEveningOn: clock >= '17:00' ? today : undefined }).slice(0, MAX_SLOTS);
    const picks = suggestIdeas(free, rankIdeas(ideas(), today));
    const around = free.length ? await nearby(today, free[free.length - 1].date) : [];

    const slots: DateSlot[] = free.map((slot, i) => {
      const window = slot.kind === 'evening' ? EVENING : DAYTIME;
      const suggestions: DateSuggestion[] = picks[i].map((idea) => ({ kind: 'idea', idea }));
      const on = around
        .filter((e) => e.date === slot.date)
        .map((e) => ({ e, time: localTime(tz, new Date(e.start)) }))
        .filter(({ time }) => (slot.kind === 'evening' ? time >= '17:00' : time >= '09:00' && time < '17:00'))
        .slice(0, 2);
      for (const { e, time } of on) {
        const event: DateNearbyEvent = { id: e.id, title: e.title, category: e.category, venue: e.venue, time, url: e.url, priceFrom: e.priceFrom };
        suggestions.push({ kind: 'event', event });
      }
      return {
        date: slot.date,
        kind: slot.kind,
        start: zonedToUtc(tz, slot.date, window.start).toISOString(),
        end: zonedToUtc(tz, slot.date, window.end).toISOString(),
        alsoThatDay: slot.alsoThatDay,
        suggestions,
      };
    });

    return { memberIds, from: today, to, calendarAvailable, slots };
  });

  function trashHandlers(): TrashRegistration[] {
    return [
      {
        recordType: DATE_TRASH,
        handler: {
          restore(snapshot, by) {
            const row = (snapshot as { idea?: IdeaRow } | null)?.idea;
            if (!row || typeof row.id !== 'string') throw badRequest('This can’t be put back');
            // Its calendar entry may have gone in the meantime: only a live one is linked again.
            const live = row.event_id !== null && (app.services.calendar?.eventExists(row.event_id) ?? false);
            // Same id: putting it back twice is refused by the database, never doubled.
            q.insert.run({ ...row, created_by: row.created_by && app.listMembers().some((m) => m.id === row.created_by) ? row.created_by : null });
            if (live) q.setEvent.run(row.event_id, row.event_date, row.id);
            record('restored', row, { memberId: by.memberId }, by.memberId, `put back a date idea: ${row.title}`);
            app.bus.publish('occasions');
          },
        },
      },
    ];
  }

  return { ideas, trashHandlers };
}
