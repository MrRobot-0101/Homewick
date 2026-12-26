/** HTTP routes for trips. Views (and the privacy rules inside them) come from store.ts. */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  ID,
  TravelDocumentView,
  TripBooking,
  TripBudgetView,
  TripCountry,
  TripDetail,
  TripIdea,
  TripNextView,
  TripPackingCategory,
  TripPackingItem,
  TripPackingTemplate,
  TripPlanItem,
  TripSpend,
  TripSummary,
  TripTraveller,
} from '@homewick/shared';
import { badRequest, forbidden, httpError, keyedQueue, newId, notFound, nowIso, parse } from '../../core/util.js';
import { costSplitSchema, loadShares, redivide, replaceShares, resolveSplit, sharesTotal, toPence, type StoredSplit } from '../guests/shares.js';
import { countryList, daysBetween, isRealDate, longDate } from './rules.js';
import { checkIdeaRoom, snapshotTrip, trashPut, tripsActivity, type BookingSnapshot } from './platform.js';
import {
  BOOKING_TYPES,
  BUDGET_CATEGORIES,
  DOCUMENT_TYPES,
  PACKING_CATEGORIES,
  TRIP_PACKING_MAX,
  TRIP_STATUSES,
  bookingTitle,
  ids,
  isAdultViewer,
  isTimeZone,
  money,
  type BookingRow,
  type DocRow,
  type IdeaRow,
  type PackingRow,
  type PlanRow,
  type SpendRow,
  type TripRow,
  type TripsStore,
  type Viewer,
} from './store.js';
import { PACKING_TEMPLATES, templateById } from './templates.js';

/* ───────────────────────────────── Validation ──────────────────────────────── */

const isoDate = z.string().refine(isRealDate, 'expected a date like 2027-07-24');
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected a time like 14:30');
const text = (max: number) => z.string().trim().max(max);
const amount = z.number().finite().min(0, 'cannot be negative').max(1_000_000, 'that is too large');
const memberIds = z.array(z.string().min(1)).max(40);

/** A web address: blank, or http(s). "example.com/booking" is accepted and given https://. */
const link = z
  .string()
  .trim()
  .max(600)
  .transform((value, ctx) => {
    if (!value) return '';
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
    try {
      const url = new URL(withScheme);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.toString();
    } catch {
      /* falls through */
    }
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'expected a web address like https://example.com' });
    return z.NEVER;
  });

const tripFields = {
  name: z.string().trim().min(1, 'give the trip a name').max(80),
  destination: text(80),
  country: text(60),
  startDate: isoDate.nullable(),
  endDate: isoDate.nullable(),
  memberIds,
  emoji: z.string().trim().min(1).max(16),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'expected a colour like #2F7F86'),
  notes: text(4000),
  status: z.enum(TRIP_STATUSES),
  timezone: z.string().trim().max(64).refine(isTimeZone, 'expected a time zone like Europe/Madrid').nullable(),
  // Read-only: the server owns the calendar link (POST / DELETE /api/trips/:id/calendar).
  calendarEventId: z.unknown().refine((v) => v === undefined, 'calendarEventId: use "Add to the family calendar" (POST /api/trips/:id/calendar) instead').optional(),
};
const tripCreate = z.object(tripFields).partial().required({ name: true });
const tripPatch = z.object(tripFields).partial();

const bookingFields = {
  type: z.enum(BOOKING_TYPES),
  title: text(120),
  provider: text(80),
  reference: text(60),
  startDate: isoDate.nullable(),
  startTime: clock.nullable(),
  endDate: isoDate.nullable(),
  endTime: clock.nullable(),
  place: text(200),
  fromPlace: text(80),
  toPlace: text(80),
  flightNumber: text(20),
  checkInOpensHours: z.number().int().min(1).max(2160).nullable(),
  memberIds,
  cost: amount.nullable(),
  paid: amount.nullable(),
  balanceDueDate: isoDate.nullable(),
  cancelBy: isoDate.nullable(),
  costSplit: costSplitSchema.nullable(),
  contactPhone: text(40),
  contactUrl: link,
  notes: text(4000),
};
const bookingCreate = z.object(bookingFields).partial().required({ type: true });
const bookingPatch = z.object(bookingFields).partial();

const planFields = {
  date: isoDate,
  time: clock.nullable(),
  title: z.string().trim().min(1, 'say what is happening').max(120),
  place: text(200),
  notes: text(2000),
  url: link,
};
const planCreate = z.object(planFields).partial().required({ date: true, title: true });
const planPatch = z.object(planFields).partial();

const ideaFields = {
  title: z.string().trim().min(1, 'give the idea a name').max(120),
  url: link,
  cost: amount.nullable(),
  notes: text(2000),
};
const ideaCreate = z.object(ideaFields).partial().required({ title: true });
const ideaPatch = z.object(ideaFields).partial();
const heartSchema = z.object({ on: z.boolean().optional() });
const promoteSchema = z.object({ date: isoDate, time: clock.nullable().optional() });

const packingFields = {
  name: z.string().trim().min(1, 'say what to pack').max(80),
  memberId: z.string().min(1).nullable(),
  category: z.enum(PACKING_CATEGORIES),
  quantity: z.number().int().min(1).max(99),
};
const packingCreate = z.object(packingFields).partial().required({ name: true });
const packingPatch = z.object({ ...packingFields, packed: z.boolean() }).partial();
const applySchema = z.object({
  template: z.string().min(1).optional(),
  fromTripId: z.string().min(1).optional(),
  memberIds: memberIds.optional(),
});

const currency = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{3}$/, 'expected a currency code like EUR')
  .transform((c) => c.toUpperCase());
const rate = z.number().finite().positive('must be more than 0').max(1_000_000);
const budgetSchema = z.object({
  lines: z.array(z.object({ category: z.enum(BUDGET_CATEGORIES), planned: amount })).max(12).optional(),
  currency: currency.nullable().optional(),
  rate: rate.nullable().optional(),
});
const spendFields = {
  date: isoDate,
  amount: amount,
  category: z.enum(BUDGET_CATEGORIES),
  paidBy: z.string().min(1).nullable(),
  note: text(200),
  foreignAmount: amount.nullable(),
  foreignCurrency: currency.nullable(),
  rate: rate.nullable(),
};
const spendSchema = z.object(spendFields).partial();

/** A date written with hyphens, such as 12-03-2024 or 2024-03-12: not part of a document number. */
const DATE_IN_FIGURES = /(?<!\d)(?:(?:0?[1-9]|[12]\d|3[01])-(?:0?[1-9]|1[0-2])-(?:19|20)\d\d|(?:19|20)\d\d-(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01]))(?!\d)/g;

/**
 * Homewick never keeps passport (or licence, or visa) numbers. A run of 8 or more digits, or a letter or two
 * followed by 7 or more digits, looks like one: the save is refused with a friendly word rather than stored.
 */
export const looksLikeDocumentNumber = (value: string): boolean => /(^|[^A-Za-z0-9])([A-Za-z]{1,2}\s?)?\d(?:[\s-]?\d){6,}([^A-Za-z0-9]|$)/.test(value.replace(DATE_IN_FIGURES, '/'));
const textWithoutNumbers = (max: number) => text(max).refine((value) => !looksLikeDocumentNumber(value), 'Homewick doesn’t keep passport or document numbers — please leave the number out');

const documentFields = {
  memberId: z.string().min(1),
  type: z.enum(DOCUMENT_TYPES),
  label: textWithoutNumbers(60),
  country: text(60),
  issueDate: isoDate.nullable(),
  expiryDate: isoDate.nullable(),
  notes: textWithoutNumbers(1000),
};
const travellerSchema = z.object({ nationality: z.enum(['british', 'irish', 'eu', 'other']).nullable() });
const documentCreate = z.object(documentFields).partial().required({ memberId: true, type: true });
const documentPatch = z.object(documentFields).partial();

/* ─────────────────────────────────── Routes ────────────────────────────────── */

const viewerOf = (req: FastifyRequest): Viewer => ({ role: req.auth!.role, memberId: req.auth!.memberId });

type TripParams = { id: string };

export function registerTripRoutes(app: FastifyInstance, store: TripsStore): void {
  const db = app.db;
  const { q } = store;

  /** A trip, a booking or a document changed: lists refetch, and so does anything showing the agenda. */
  const changed = (dated = true) => {
    app.bus.publish('trips');
    if (dated) app.bus.publish('agenda');
  };

  function checkMembers(list: ID[], field = 'memberIds'): ID[] {
    const known = new Set(app.listMembers().map((m) => m.id));
    const unique = [...new Set(list)];
    for (const id of unique) if (!known.has(id)) throw badRequest(`${field}: that person is not in this household`);
    return unique;
  }

  /** The signed-in member's id; wall displays have none. */
  function memberOf(req: FastifyRequest): ID {
    const id = req.auth?.memberId;
    if (!id) throw forbidden('Sign in as a family member to do that');
    return id;
  }

  const touch = db.prepare('UPDATE trips SET updated_at = ? WHERE id = ?');

  /** Names for the activity log ("Alex, Sam"), or "nobody yet". */
  const namesOf = (list: ID[]): string => {
    const names = new Map(app.listMembers().map((m) => [m.id, m.name]));
    const found = list.map((id) => names.get(id)).filter((n): n is string => Boolean(n));
    return found.length ? found.join(', ') : 'nobody yet';
  };
  const travellersText = (row: Pick<TripRow, 'everyone' | 'member_ids'>): string => (row.everyone === 1 ? 'the whole family' : namesOf(ids(row.member_ids)));
  const datesText = (row: Pick<TripRow, 'start_date' | 'end_date'>): string | null => (row.start_date ? (row.end_date && row.end_date !== row.start_date ? `${longDate(row.start_date)} – ${longDate(row.end_date)}` : longDate(row.start_date)) : null);
  /** What changed on a trip, in display-safe words (never the notes, which can hold codes). */
  function tripChanges(before: TripRow, after: TripRow): { field: string; from: string | null; to: string | null }[] {
    const out: { field: string; from: string | null; to: string | null }[] = [];
    const add = (field: string, from: string | null, to: string | null) => {
      if ((from ?? '') !== (to ?? '')) out.push({ field, from: from || null, to: to || null });
    };
    add('name', before.name, after.name);
    add('destination', before.destination, after.destination);
    add('country', before.country, after.country);
    add('dates', datesText(before), datesText(after));
    add('status', before.status, after.status);
    add('travellers', travellersText(before), travellersText(after));
    if (before.notes !== after.notes) out.push({ field: 'notes', from: null, to: null });
    return out;
  }

  /* ───────── The family calendar, reached through its own routes as the person asking ───────── */

  /** Call another part of Homewick's API in-process, with the caller's own session (so its rules apply to them). */
  async function asCaller(req: FastifyRequest, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object): Promise<{ status: number; body: any }> {
    const headers: Record<string, string> = {};
    if (typeof req.headers.cookie === 'string') headers.cookie = req.headers.cookie;
    if (typeof req.headers.authorization === 'string') headers.authorization = req.headers.authorization;
    const res = await app.inject({ method, url, headers, ...(payload !== undefined ? { payload } : {}) });
    let body: any = null;
    try {
      body = res.json();
    } catch {
      /* no body */
    }
    return { status: res.statusCode, body };
  }

  const ok = (status: number) => status >= 200 && status < 300;
  // Anything that reads a trip, waits on the calendar and then writes the link takes turns per trip
  // (two grown-ups adding it at once, a move while it is going on): each sees the one before's event.
  const oneAtATime = keyedQueue();
  const setEventLink = db.prepare('UPDATE trips SET calendar_event_id = ? WHERE id = ?');

  /** What the trip's calendar event should say; null when the trip has no dates to show. */
  function eventFor(row: TripRow): { title: string; allDay: true; start: string; end: string; location: string; memberIds: ID[] } | null {
    if (!row.start_date || !row.end_date) return null;
    const known = new Set(app.listMembers().map((m) => m.id));
    return {
      title: `${row.emoji} ${row.name}`.trim(),
      allDay: true,
      start: row.start_date,
      end: row.end_date,
      location: [row.destination, row.country].filter(Boolean).join(', '),
      memberIds: row.everyone === 1 ? [] : ids(row.member_ids).filter((id) => known.has(id)),
    };
  }

  /** Delete the trip's event (an event that has already gone is fine) and forget the link. */
  async function removeEvent(req: FastifyRequest, row: TripRow, strict: boolean): Promise<void> {
    const eventId = row.calendar_event_id;
    if (!eventId) return;
    if (store.liveEventId(row)) {
      const res = await asCaller(req, 'DELETE', `/api/events/${encodeURIComponent(eventId)}`);
      if (!ok(res.status) && res.status !== 404) {
        if (strict) throw httpError(res.status, res.body?.error ?? 'calendar', res.body?.message ?? 'The calendar would not take the event off');
        app.log.warn({ status: res.status, tripId: row.id }, 'trips: could not delete the calendar event');
        return;
      }
    }
    setEventLink.run(null, row.id);
  }

  /** After any change to a trip: move its calendar event to match, or take it off when the dates have gone. */
  async function syncEvent(req: FastifyRequest, before: TripRow, after: TripRow): Promise<void> {
    if (!after.calendar_event_id) return;
    if (!store.liveEventId(after)) {
      setEventLink.run(null, after.id); // deleted from the calendar meanwhile
      return;
    }
    const wanted = eventFor(after);
    if (!wanted) return removeEvent(req, after, false);
    const was = eventFor(before);
    if (was && JSON.stringify(was) === JSON.stringify(wanted)) return;
    const res = await asCaller(req, 'PATCH', `/api/events/${encodeURIComponent(after.calendar_event_id)}`, wanted);
    if (res.status === 404) setEventLink.run(null, after.id);
    else if (!ok(res.status)) app.log.warn({ status: res.status, tripId: after.id }, 'trips: could not move the calendar event');
  }

  /* ───────── Trips ───────── */

  app.get('/api/trips', async (req): Promise<TripSummary[]> => store.summaries(viewerOf(req)));

  app.get('/api/trips/next', async (req): Promise<TripNextView> => store.next(viewerOf(req)));

  app.get('/api/trips/countries', async (): Promise<TripCountry[]> => countryList());

  app.get('/api/trips/packing-templates', async (): Promise<TripPackingTemplate[]> => PACKING_TEMPLATES);

  const insertTrip = db.prepare(
    `INSERT INTO trips (id, name, destination, country, start_date, end_date, member_ids, everyone, emoji, color, notes, status, calendar_event_id, timezone, currency, rate, created_by, created_at, updated_at)
     VALUES (@id, @name, @destination, @country, @start_date, @end_date, @member_ids, @everyone, @emoji, @color, @notes, @status, @calendar_event_id, @timezone, @currency, @rate, @created_by, @created_at, @updated_at)`,
  );
  // The calendar link is not written here: only the calendar helpers above change it.
  const updateTrip = db.prepare(
    `UPDATE trips SET name = @name, destination = @destination, country = @country, start_date = @start_date, end_date = @end_date, member_ids = @member_ids,
       everyone = @everyone, emoji = @emoji, color = @color, notes = @notes, status = @status, timezone = @timezone, currency = @currency, rate = @rate, updated_at = @updated_at
     WHERE id = @id`,
  );

  /** Dates come as a pair: a start with no end is a day trip; an end needs a start. */
  function tripDates(start: string | null, end: string | null): { start_date: string | null; end_date: string | null } {
    if (!start && end) throw badRequest('startDate: say when the trip starts as well as when it ends');
    if (!start) return { start_date: null, end_date: null };
    const last = end ?? start;
    if (last < start) throw badRequest('endDate: the trip cannot end before it starts');
    if (daysBetween(start, last) > 366) throw badRequest('endDate: a trip can be up to a year long');
    return { start_date: start, end_date: last };
  }

  app.post('/api/trips', { config: { adult: true } }, async (req): Promise<TripDetail> => {
    const input = parse(tripCreate, req.body);
    const now = nowIso();
    const dates = tripDates(input.startDate ?? null, input.endDate ?? null);
    const going = checkMembers(input.memberIds ?? []);
    const row: TripRow = {
      id: newId(),
      name: input.name,
      destination: input.destination ?? '',
      country: input.country ?? '',
      ...dates,
      member_ids: JSON.stringify(going),
      everyone: going.length ? 0 : 1,
      emoji: input.emoji ?? '🧳',
      color: input.color ?? '#2F7F86',
      notes: input.notes ?? '',
      // With no dates it can only be an idea for now.
      status: input.status ?? (dates.start_date ? 'planned' : 'idea'),
      calendar_event_id: null,
      timezone: input.timezone ?? null,
      currency: null,
      rate: null,
      created_by: req.auth!.memberId,
      created_at: now,
      updated_at: now,
    };
    insertTrip.run(row);
    tripsActivity(app, req, { action: 'created', recordType: 'trip', recordId: row.id, summary: `added the trip “${row.name}”`, url: `/trips/${row.id}` });
    changed();
    return store.detail(row.id, viewerOf(req));
  });

  app.get('/api/trips/:id', async (req): Promise<TripDetail> => store.detail((req.params as TripParams).id, viewerOf(req)));

  app.patch('/api/trips/:id', { config: { adult: true } }, (req) => oneAtATime((req.params as TripParams).id, () => editTrip(req)));

  async function editTrip(req: FastifyRequest): Promise<TripDetail> {
    const current = store.tripRow((req.params as TripParams).id);
    const patch = parse(tripPatch, req.body);
    let dates = { start_date: current.start_date, end_date: current.end_date };
    if (patch.startDate !== undefined || patch.endDate !== undefined) {
      const start = patch.startDate === undefined ? current.start_date : patch.startDate;
      // Clearing the start clears both; moving the start past the old end with no new end makes a day trip.
      let end = patch.endDate === undefined ? current.end_date : patch.endDate;
      if (!start) end = null;
      else if (patch.endDate === undefined && end !== null && end < start) end = start;
      dates = tripDates(start, end);
    }
    const going = patch.memberIds === undefined ? null : checkMembers(patch.memberIds);
    const next: TripRow = {
      ...current,
      name: patch.name ?? current.name,
      destination: patch.destination ?? current.destination,
      country: patch.country ?? current.country,
      ...dates,
      member_ids: going === null ? current.member_ids : JSON.stringify(going),
      everyone: going === null ? current.everyone : going.length ? 0 : 1,
      emoji: patch.emoji ?? current.emoji,
      color: patch.color ?? current.color,
      notes: patch.notes ?? current.notes,
      status: patch.status ?? current.status,
      timezone: patch.timezone === undefined ? current.timezone : patch.timezone,
      updated_at: nowIso(),
    };
    updateTrip.run(next);
    // Whoever changed it (the web, Ember, anything else), the calendar event follows.
    await syncEvent(req, current, store.tripRow(next.id));
    const changes = tripChanges(current, next);
    if (changes.length) tripsActivity(app, req, { action: 'updated', recordType: 'trip', recordId: next.id, summary: `changed the trip “${next.name}”`, changes, url: `/trips/${next.id}` });
    changed();
    return store.detail(next.id, viewerOf(req));
  }

  const deleteTrip = db.prepare('DELETE FROM trips WHERE id = ?');
  app.delete('/api/trips/:id', { config: { adult: true } }, (req) => oneAtATime((req.params as TripParams).id, () => deleteTripAndEvent(req)));

  async function deleteTripAndEvent(req: FastifyRequest): Promise<{ ok: true }> {
    const row = store.tripRow((req.params as TripParams).id);
    const snapshot = snapshotTrip(app, store, row);
    await removeEvent(req, row, false);
    deleteTrip.run(row.id); // bookings, plan, ideas, packing, budget and spends go with it (ON DELETE CASCADE)
    // Kept in "Recently deleted" (with its files) when the household has it; otherwise its files go now.
    if (!trashPut(app, req, { recordType: 'trips.trip', recordId: row.id, title: row.name, snapshot })) {
      app.services.attachments?.removeFor('trips.trip', row.id);
      for (const b of snapshot.bookings) app.services.attachments?.removeFor('trips.booking', b.id);
    }
    tripsActivity(app, req, { action: 'deleted', recordType: 'trip', recordId: row.id, summary: `deleted the trip “${row.name}”`, url: null });
    changed();
    return { ok: true };
  }

  /** Put the trip on the family calendar: one all-day event across its dates. Doing it twice is harmless. */
  app.post('/api/trips/:id/calendar', { config: { adult: true } }, (req) => oneAtATime((req.params as TripParams).id, () => putOnCalendar(req)));

  async function putOnCalendar(req: FastifyRequest): Promise<TripDetail> {
    const row = store.tripRow((req.params as TripParams).id);
    if (store.liveEventId(row)) return store.detail(row.id, viewerOf(req));
    const wanted = eventFor(row);
    if (!wanted) throw badRequest('Add the dates first, then the trip can go on the calendar');
    // File it under a "Travel" category when the family has one.
    const categories = await asCaller(req, 'GET', '/api/categories');
    const travel = Array.isArray(categories.body) ? (categories.body as { id: ID; name: string }[]).find((c) => c.name.trim().toLowerCase() === 'travel') : undefined;
    const res = await asCaller(req, 'POST', '/api/events', { ...wanted, reminders: [], ...(travel ? { categoryId: travel.id } : {}) });
    if (!ok(res.status) || typeof res.body?.id !== 'string') {
      throw httpError(ok(res.status) ? 500 : res.status, res.body?.error ?? 'calendar', res.body?.message ?? 'The calendar would not take the trip');
    }
    setEventLink.run(res.body.id, row.id);
    tripsActivity(app, req, { action: 'updated', recordType: 'trip', recordId: row.id, summary: `put “${row.name}” on the family calendar`, url: `/trips/${row.id}` });
    changed();
    return store.detail(row.id, viewerOf(req));
  }

  /** Take the trip off the family calendar (deletes its event). */
  app.delete('/api/trips/:id/calendar', { config: { adult: true } }, (req) => oneAtATime((req.params as TripParams).id, () => takeOffCalendar(req)));

  async function takeOffCalendar(req: FastifyRequest): Promise<TripDetail> {
    const row = store.tripRow((req.params as TripParams).id);
    await removeEvent(req, row, true);
    changed();
    return store.detail(row.id, viewerOf(req));
  }

  /* ───────── Bookings ───────── */

  const insertBooking = db.prepare(
    `INSERT INTO trips_bookings (id, trip_id, type, title, provider, reference, start_date, start_time, end_date, end_time, place, from_place, to_place, flight_number,
       checkin_hours, member_ids, cost, paid, balance_due, cancel_by, split_kind, split_due_by, phone, url, notes, created_at, updated_at)
     VALUES (@id, @trip_id, @type, @title, @provider, @reference, @start_date, @start_time, @end_date, @end_time, @place, @from_place, @to_place, @flight_number,
       @checkin_hours, @member_ids, @cost, @paid, @balance_due, @cancel_by, @split_kind, @split_due_by, @phone, @url, @notes, @created_at, @updated_at)`,
  );
  const updateBooking = db.prepare(
    `UPDATE trips_bookings SET type = @type, title = @title, provider = @provider, reference = @reference, start_date = @start_date, start_time = @start_time,
       end_date = @end_date, end_time = @end_time, place = @place, from_place = @from_place, to_place = @to_place, flight_number = @flight_number,
       checkin_hours = @checkin_hours, member_ids = @member_ids, cost = @cost, paid = @paid, balance_due = @balance_due, cancel_by = @cancel_by, split_kind = @split_kind, split_due_by = @split_due_by,
       phone = @phone, url = @url, notes = @notes, updated_at = @updated_at
     WHERE id = @id`,
  );
  const deleteBooking = db.prepare('DELETE FROM trips_bookings WHERE id = ?');

  /**
   * How a booking's cost ends up split after a request, or null for no split. Nothing is stored here: a bad request
   * must fail before anything is written.
   *  - `costSplit` sent: the new split (needs a cost).
   *  - `costSplit: null`, or the cost cleared: no split.
   *  - not sent, cost changed: an "equal" split is divided again; a "custom" one must still add up.
   */
  function nextSplit(current: BookingRow | null, cost: number | null, sent: z.infer<typeof costSplitSchema> | null | undefined, now: string): StoredSplit | null | 'unchanged' {
    if (sent === null) return null;
    if (sent !== undefined) {
      if (cost === null) throw badRequest('Add the cost of the booking before splitting it');
      const before = current ? loadShares(db, { tripBooking: current.id }) : [];
      return resolveSplit(app, sent, toPence(cost), before, now);
    }
    if (!current?.split_kind) return 'unchanged';
    if (cost === null) return null;
    if (cost === current.cost) return 'unchanged';
    const stored: StoredSplit = { split: current.split_kind, dueBy: current.split_due_by, shares: loadShares(db, { tripBooking: current.id }) };
    if (current.split_kind === 'equal') return redivide(stored, toPence(cost));
    if (sharesTotal(stored.shares) !== toPence(cost)) throw badRequest('The shares no longer add up to the cost');
    return 'unchanged';
  }

  function checkBooking(row: BookingRow): BookingRow {
    if (row.end_date && !row.start_date) throw badRequest('startDate: add the start date as well as the end date');
    if (row.start_date && row.end_date && row.end_date < row.start_date) throw badRequest('endDate: this cannot end before it starts');
    if (row.cost !== null && row.paid > row.cost) throw badRequest('paid: the amount paid cannot be more than the total cost');
    return row;
  }

  app.post('/api/trips/:id/bookings', { config: { adult: true } }, async (req): Promise<TripBooking> => {
    const trip = store.tripRow((req.params as TripParams).id);
    const input = parse(bookingCreate, req.body);
    const now = nowIso();
    const row = checkBooking({
      id: newId(),
      trip_id: trip.id,
      type: input.type,
      title: input.title ?? '',
      provider: input.provider ?? '',
      reference: input.reference ?? '',
      start_date: input.startDate ?? null,
      start_time: input.startTime ?? null,
      end_date: input.endDate ?? null,
      end_time: input.endTime ?? null,
      place: input.place ?? '',
      from_place: input.fromPlace ?? '',
      to_place: input.toPlace ?? '',
      flight_number: input.flightNumber ?? '',
      checkin_hours: input.checkInOpensHours ?? null,
      member_ids: JSON.stringify(checkMembers(input.memberIds ?? [])),
      cost: input.cost === undefined || input.cost === null ? null : money(input.cost),
      paid: money(input.paid ?? 0),
      balance_due: input.balanceDueDate ?? null,
      cancel_by: input.cancelBy ?? null,
      split_kind: null,
      split_due_by: null,
      phone: input.contactPhone ?? '',
      url: input.contactUrl ?? '',
      notes: input.notes ?? '',
      created_at: now,
      updated_at: now,
    });
    const split = nextSplit(null, row.cost, input.costSplit, now);
    if (split && split !== 'unchanged') {
      row.split_kind = split.split;
      row.split_due_by = split.dueBy;
    }
    db.transaction(() => {
      insertBooking.run(row);
      if (split && split !== 'unchanged') replaceShares(db, { tripBooking: row.id }, split.shares);
    })();
    touch.run(now, trip.id);
    tripsActivity(app, req, { action: 'created', recordType: 'booking', recordId: row.id, summary: `added the booking “${bookingTitle(row)}” to ${trip.name}`, url: `/trips/${trip.id}/bookings` });
    changed();
    return store.toBooking(row, viewerOf(req));
  });

  app.patch('/api/trips/:id/bookings/:bookingId', { config: { adult: true } }, async (req): Promise<TripBooking> => {
    const { id, bookingId } = req.params as TripParams & { bookingId: string };
    const current = store.bookingRow(id, bookingId);
    const patch = parse(bookingPatch, req.body);
    const pick = <T>(value: T | undefined, old: T): T => (value === undefined ? old : value);
    const next = checkBooking({
      ...current,
      type: patch.type ?? current.type,
      title: patch.title ?? current.title,
      provider: patch.provider ?? current.provider,
      reference: patch.reference ?? current.reference,
      start_date: pick(patch.startDate, current.start_date),
      start_time: pick(patch.startTime, current.start_time),
      end_date: pick(patch.endDate, current.end_date),
      end_time: pick(patch.endTime, current.end_time),
      place: patch.place ?? current.place,
      from_place: patch.fromPlace ?? current.from_place,
      to_place: patch.toPlace ?? current.to_place,
      flight_number: patch.flightNumber ?? current.flight_number,
      checkin_hours: pick(patch.checkInOpensHours, current.checkin_hours),
      member_ids: patch.memberIds === undefined ? current.member_ids : JSON.stringify(checkMembers(patch.memberIds)),
      cost: patch.cost === undefined ? current.cost : patch.cost === null ? null : money(patch.cost),
      paid: patch.paid === undefined ? current.paid : money(patch.paid ?? 0),
      balance_due: pick(patch.balanceDueDate, current.balance_due),
      cancel_by: pick(patch.cancelBy, current.cancel_by),
      phone: patch.contactPhone ?? current.phone,
      url: patch.contactUrl ?? current.url,
      notes: patch.notes ?? current.notes,
      updated_at: nowIso(),
    });
    const split = nextSplit(current, next.cost, patch.costSplit, next.updated_at);
    if (split === null) {
      next.split_kind = null;
      next.split_due_by = null;
    } else if (split !== 'unchanged') {
      next.split_kind = split.split;
      next.split_due_by = split.dueBy;
    }
    db.transaction(() => {
      updateBooking.run(next);
      if (split === null) replaceShares(db, { tripBooking: next.id }, []);
      else if (split !== 'unchanged') replaceShares(db, { tripBooking: next.id }, split.shares);
    })();
    // Which parts changed, without the figures or the reference: money and references are not for everyone.
    const what = (
      [
        ['dates', current.start_date !== next.start_date || current.end_date !== next.end_date || current.start_time !== next.start_time || current.end_time !== next.end_time],
        ['payment', current.cost !== next.cost || current.paid !== next.paid || current.split_kind !== next.split_kind || current.balance_due !== next.balance_due || current.cancel_by !== next.cancel_by],
        ['details', current.title !== next.title || current.provider !== next.provider || current.place !== next.place || current.flight_number !== next.flight_number],
      ] as const
    ).filter(([, yes]) => yes);
    tripsActivity(app, req, {
      action: 'updated',
      recordType: 'booking',
      recordId: next.id,
      summary: `changed the booking “${bookingTitle(next)}”`,
      changes: what.map(([field]) => ({ field, from: null, to: null })),
      url: `/trips/${id}/bookings`,
    });
    changed();
    return store.toBooking(next, viewerOf(req));
  });

  app.delete('/api/trips/:id/bookings/:bookingId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const { id, bookingId } = req.params as TripParams & { bookingId: string };
    const row = store.bookingRow(id, bookingId);
    const trip = store.tripRow(id);
    const shares = row.split_kind ? loadShares(db, { tripBooking: row.id }) : undefined; // read before the booking (and its shares) go
    deleteBooking.run(row.id);
    if (!trashPut(app, req, { recordType: 'trips.booking', recordId: row.id, title: `${bookingTitle(row)} (${trip.name})`, snapshot: { booking: row, tripName: trip.name, shares } satisfies BookingSnapshot, adultOnly: true })) {
      app.services.attachments?.removeFor('trips.booking', row.id);
    }
    tripsActivity(app, req, { action: 'deleted', recordType: 'booking', recordId: row.id, summary: `deleted the booking “${bookingTitle(row)}” from ${trip.name}`, url: `/trips/${id}/bookings` });
    changed();
    return { ok: true };
  });

  /* ───────── Itinerary: added plan items ───────── */

  const insertPlan = db.prepare(
    `INSERT INTO trips_plan_items (id, trip_id, date, time, title, place, notes, url, idea_id, created_by, created_at)
     VALUES (@id, @trip_id, @date, @time, @title, @place, @notes, @url, @idea_id, @created_by, @created_at)`,
  );
  const updatePlan = db.prepare('UPDATE trips_plan_items SET date = @date, time = @time, title = @title, place = @place, notes = @notes, url = @url WHERE id = @id');
  const deletePlan = db.prepare('DELETE FROM trips_plan_items WHERE id = ?');

  app.post('/api/trips/:id/plan', { config: { adult: true } }, async (req): Promise<TripPlanItem> => {
    const trip = store.tripRow((req.params as TripParams).id);
    const input = parse(planCreate, req.body);
    const row: PlanRow = {
      id: newId(),
      trip_id: trip.id,
      date: input.date,
      time: input.time ?? null,
      title: input.title,
      place: input.place ?? '',
      notes: input.notes ?? '',
      url: input.url ?? '',
      idea_id: null,
      created_by: req.auth!.memberId,
      created_at: nowIso(),
    };
    insertPlan.run(row);
    changed(false);
    return store.toPlanItem(row, viewerOf(req));
  });

  app.patch('/api/trips/:id/plan/:itemId', { config: { adult: true } }, async (req): Promise<TripPlanItem> => {
    const { id, itemId } = req.params as TripParams & { itemId: string };
    const current = store.planRow(id, itemId);
    const patch = parse(planPatch, req.body);
    const next: PlanRow = {
      ...current,
      date: patch.date ?? current.date,
      time: patch.time === undefined ? current.time : patch.time,
      title: patch.title ?? current.title,
      place: patch.place ?? current.place,
      notes: patch.notes ?? current.notes,
      url: patch.url ?? current.url,
    };
    updatePlan.run(next);
    changed(false);
    return store.toPlanItem(next, viewerOf(req));
  });

  app.delete('/api/trips/:id/plan/:itemId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const { id, itemId } = req.params as TripParams & { itemId: string };
    deletePlan.run(store.planRow(id, itemId).id);
    changed(false);
    return { ok: true };
  });

  /* ───────── Activity ideas ───────── */

  const insertIdea = db.prepare(
    'INSERT INTO trips_ideas (id, trip_id, title, url, cost, notes, hearts, created_by, created_at) VALUES (@id, @trip_id, @title, @url, @cost, @notes, @hearts, @created_by, @created_at)',
  );
  const updateIdea = db.prepare('UPDATE trips_ideas SET title = @title, url = @url, cost = @cost, notes = @notes, hearts = @hearts WHERE id = @id');
  const deleteIdea = db.prepare('DELETE FROM trips_ideas WHERE id = ?');
  const unlinkIdea = db.prepare('UPDATE trips_plan_items SET idea_id = NULL WHERE idea_id = ?');

  const ideaView = (row: IdeaRow, req: FastifyRequest): TripIdea =>
    store.toIdea(row, q.plan.all(row.trip_id) as PlanRow[], new Map(app.listMembers().map((m) => [m.id, m])), viewerOf(req));

  /** Rough costs are money, and money is for grown-ups. */
  function checkIdeaCost(req: FastifyRequest, cost: number | null | undefined): void {
    if (cost !== undefined && cost !== null && !isAdultViewer(viewerOf(req))) throw forbidden('Only a grown-up can add a cost');
  }

  /** Grown-ups can change any idea; children only the ones they added. */
  function canChangeIdea(req: FastifyRequest, row: IdeaRow): void {
    if (isAdultViewer(viewerOf(req))) return;
    if (row.created_by !== memberOf(req)) throw forbidden('You can only change ideas you added');
  }

  app.post('/api/trips/:id/ideas', async (req): Promise<TripIdea> => {
    const trip = store.tripRow((req.params as TripParams).id);
    const me = memberOf(req);
    const input = parse(ideaCreate, req.body);
    checkIdeaCost(req, input.cost);
    checkIdeaRoom(db, trip.id);
    const row: IdeaRow = {
      id: newId(),
      trip_id: trip.id,
      title: input.title,
      url: input.url ?? '',
      cost: input.cost === undefined || input.cost === null ? null : money(input.cost),
      notes: input.notes ?? '',
      // Whoever suggests it presumably wants to do it.
      hearts: JSON.stringify([me]),
      created_by: me,
      created_at: nowIso(),
    };
    insertIdea.run(row);
    tripsActivity(app, req, { action: 'created', recordType: 'idea', recordId: row.id, summary: `suggested “${row.title}” for ${trip.name}`, url: `/trips/${trip.id}/ideas` });
    changed(false);
    return ideaView(row, req);
  });

  app.patch('/api/trips/:id/ideas/:ideaId', async (req): Promise<TripIdea> => {
    const { id, ideaId } = req.params as TripParams & { ideaId: string };
    const current = store.ideaRow(id, ideaId);
    canChangeIdea(req, current);
    const patch = parse(ideaPatch, req.body);
    checkIdeaCost(req, patch.cost);
    const next: IdeaRow = {
      ...current,
      title: patch.title ?? current.title,
      url: patch.url ?? current.url,
      // A child is not told the cost, so an empty one sent by a child leaves a grown-up's figure as it is.
      cost: patch.cost === undefined || !isAdultViewer(viewerOf(req)) ? current.cost : patch.cost === null ? null : money(patch.cost),
      notes: patch.notes ?? current.notes,
    };
    updateIdea.run(next);
    changed(false);
    return ideaView(next, req);
  });

  app.delete('/api/trips/:id/ideas/:ideaId', async (req): Promise<{ ok: true }> => {
    const { id, ideaId } = req.params as TripParams & { ideaId: string };
    const row = store.ideaRow(id, ideaId);
    canChangeIdea(req, row);
    const trip = store.tripRow(id);
    const planItemIds = (q.plan.all(id) as PlanRow[]).filter((p) => p.idea_id === row.id).map((p) => p.id);
    db.transaction(() => {
      unlinkIdea.run(row.id); // anything already on the itinerary stays there
      deleteIdea.run(row.id);
    })();
    trashPut(app, req, { recordType: 'trips.idea', recordId: row.id, title: `${row.title} (${trip.name})`, snapshot: { idea: row, planItemIds, tripName: trip.name }, childrenMayRestore: true });
    tripsActivity(app, req, { action: 'deleted', recordType: 'idea', recordId: row.id, summary: `took the idea “${row.title}” off ${trip.name}`, url: `/trips/${id}/ideas` });
    changed(false);
    return { ok: true };
  });

  app.post('/api/trips/:id/ideas/:ideaId/heart', async (req): Promise<TripIdea> => {
    const { id, ideaId } = req.params as TripParams & { ideaId: string };
    const row = store.ideaRow(id, ideaId);
    const me = memberOf(req);
    const { on } = parse(heartSchema, req.body ?? {});
    let hearts: ID[] = [];
    try {
      const saved: unknown = JSON.parse(row.hearts);
      if (Array.isArray(saved)) hearts = saved.filter((v): v is string => typeof v === 'string');
    } catch {
      /* start again from none */
    }
    const want = on ?? !hearts.includes(me);
    hearts = want ? [...new Set([...hearts, me])] : hearts.filter((h) => h !== me);
    const next = { ...row, hearts: JSON.stringify(hearts) };
    updateIdea.run(next);
    changed(false);
    return ideaView(next, req);
  });

  /** Put an idea on a day of the itinerary (or move it, if it is already there). */
  app.post('/api/trips/:id/ideas/:ideaId/promote', { config: { adult: true } }, async (req): Promise<TripPlanItem> => {
    const { id, ideaId } = req.params as TripParams & { ideaId: string };
    const idea = store.ideaRow(id, ideaId);
    const input = parse(promoteSchema, req.body);
    const existing = (q.plan.all(id) as PlanRow[]).find((p) => p.idea_id === idea.id);
    let row: PlanRow;
    if (existing) {
      row = { ...existing, date: input.date, time: input.time === undefined ? existing.time : input.time };
      updatePlan.run(row);
    } else {
      row = {
        id: newId(),
        trip_id: id,
        date: input.date,
        time: input.time ?? null,
        title: idea.title,
        place: '',
        notes: idea.notes,
        url: idea.url,
        idea_id: idea.id,
        created_by: req.auth!.memberId,
        created_at: nowIso(),
      };
      insertPlan.run(row);
    }
    changed(false);
    return store.toPlanItem(row, viewerOf(req));
  });

  /* ───────── Packing ───────── */

  const insertPacking = db.prepare(
    `INSERT INTO trips_packing (id, trip_id, member_id, name, category, quantity, packed, packed_by, sort_order, created_by, created_at)
     VALUES (@id, @trip_id, @member_id, @name, @category, @quantity, @packed, @packed_by, @sort_order, @created_by, @created_at)`,
  );
  const updatePacking = db.prepare(
    'UPDATE trips_packing SET member_id = @member_id, name = @name, category = @category, quantity = @quantity, packed = @packed, packed_by = @packed_by WHERE id = @id',
  );
  const deletePacking = db.prepare('DELETE FROM trips_packing WHERE id = ?');
  const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS n FROM trips_packing WHERE trip_id = ?');

  /** Children look after their own list and the shared one; grown-ups can change anyone's. */
  function canPackFor(req: FastifyRequest, memberId: ID | null): void {
    if (isAdultViewer(viewerOf(req))) return;
    if (memberId !== null && memberId !== memberOf(req)) throw forbidden('You can only change your own packing list and the shared one');
  }

  const packingFull = () => badRequest(`This trip’s packing lists are full (${TRIP_PACKING_MAX} things). Remove some to add more.`);

  /** Who is going: everyone when nobody was named, otherwise the named people still in the family. */
  function goingIds(trip: TripRow): ID[] {
    const everyone = app.listMembers().map((m) => m.id);
    return trip.everyone === 1 ? everyone : ids(trip.member_ids).filter((id) => everyone.includes(id));
  }

  app.post('/api/trips/:id/packing', async (req): Promise<TripPackingItem> => {
    const trip = store.tripRow((req.params as TripParams).id);
    const me = memberOf(req);
    const input = parse(packingCreate, req.body);
    const memberId = input.memberId ?? null;
    if (memberId) checkMembers([memberId], 'memberId');
    canPackFor(req, memberId);
    if ((q.packing.all(trip.id) as PackingRow[]).length >= TRIP_PACKING_MAX) throw packingFull();
    const row: PackingRow = {
      id: newId(),
      trip_id: trip.id,
      member_id: memberId,
      name: input.name,
      category: input.category ?? 'other',
      quantity: input.quantity ?? 1,
      packed: 0,
      packed_by: null,
      sort_order: (maxSort.get(trip.id) as { n: number }).n + 1,
      created_by: me,
      created_at: nowIso(),
    };
    insertPacking.run(row);
    changed(false);
    return store.toPackingItem(row);
  });

  app.post('/api/trips/:id/packing/apply', async (req): Promise<{ added: number }> => {
    const trip = store.tripRow((req.params as TripParams).id);
    const me = memberOf(req);
    const adult = isAdultViewer(viewerOf(req));
    const input = parse(applySchema, req.body);
    if (Boolean(input.template) === Boolean(input.fromTripId)) throw badRequest('Choose a template or a trip to copy from');

    // Whose own lists get filled. Children can only fill their own, and never the shared list.
    let targets = input.memberIds ? checkMembers(input.memberIds) : goingIds(trip);
    if (!adult) {
      if (input.memberIds && input.memberIds.some((id) => id !== me)) throw forbidden('You can only start your own packing list');
      targets = [me];
    }

    const wanted: { memberId: ID | null; name: string; category: TripPackingCategory; quantity: number }[] = [];
    if (input.template) {
      const template = templateById(input.template);
      if (!template) throw badRequest('template: no such packing list');
      for (const item of template.items) {
        if (item.scope === 'shared') {
          if (adult) wanted.push({ memberId: null, name: item.name, category: item.category, quantity: item.quantity });
        } else for (const memberId of targets) wanted.push({ memberId, name: item.name, category: item.category, quantity: item.quantity });
      }
    } else {
      const from = store.tripRow(input.fromTripId!);
      if (from.id === trip.id) throw badRequest('fromTripId: choose a different trip to copy from');
      for (const item of (q.packing.all(from.id) as PackingRow[]).map(store.toPackingItem)) {
        if (item.memberId === null ? adult : targets.includes(item.memberId)) wanted.push({ memberId: item.memberId, name: item.name, category: item.category, quantity: item.quantity });
      }
    }

    const key = (memberId: ID | null, name: string) => `${memberId ?? ''}|${name.trim().toLowerCase()}`;
    const existing = q.packing.all(trip.id) as PackingRow[];
    const have = new Set(existing.map((p) => key(p.member_id, p.name)));
    let sort = (maxSort.get(trip.id) as { n: number }).n;
    let added = 0;
    const now = nowIso();
    db.transaction(() => {
      for (const item of wanted) {
        const k = key(item.memberId, item.name);
        if (have.has(k)) continue;
        // All of it or none: the change is undone when the list has no room left.
        if (existing.length + added >= TRIP_PACKING_MAX) throw packingFull();
        have.add(k);
        insertPacking.run({
          id: newId(),
          trip_id: trip.id,
          member_id: item.memberId,
          name: item.name,
          category: item.category,
          quantity: item.quantity,
          packed: 0,
          packed_by: null,
          sort_order: ++sort,
          created_by: me,
          created_at: now,
        });
        added++;
      }
    })();
    if (added) changed(false);
    return { added };
  });

  app.patch('/api/trips/:id/packing/:itemId', async (req): Promise<TripPackingItem> => {
    const { id, itemId } = req.params as TripParams & { itemId: string };
    const current = store.packingRow(id, itemId);
    const me = memberOf(req);
    canPackFor(req, current.member_id);
    const patch = parse(packingPatch, req.body);
    if (patch.memberId !== undefined) {
      if (patch.memberId) checkMembers([patch.memberId], 'memberId');
      canPackFor(req, patch.memberId);
    }
    const packed = patch.packed === undefined ? current.packed : patch.packed ? 1 : 0;
    const next: PackingRow = {
      ...current,
      member_id: patch.memberId === undefined ? current.member_id : patch.memberId,
      name: patch.name ?? current.name,
      category: patch.category ?? current.category,
      quantity: patch.quantity ?? current.quantity,
      packed,
      packed_by: packed === current.packed ? current.packed_by : packed ? me : null,
    };
    updatePacking.run(next);
    changed(false);
    return store.toPackingItem(next);
  });

  app.delete('/api/trips/:id/packing/:itemId', async (req): Promise<{ ok: true }> => {
    const { id, itemId } = req.params as TripParams & { itemId: string };
    const row = store.packingRow(id, itemId);
    memberOf(req);
    canPackFor(req, row.member_id);
    deletePacking.run(row.id);
    changed(false);
    return { ok: true };
  });

  /* ───────── Budget (adults only) ───────── */

  const upsertBudget = db.prepare(
    'INSERT INTO trips_budget_lines (trip_id, category, amount) VALUES (?, ?, ?) ON CONFLICT (trip_id, category) DO UPDATE SET amount = excluded.amount',
  );
  const setCurrency = db.prepare('UPDATE trips SET currency = ?, rate = ? WHERE id = ?');
  const insertSpend = db.prepare(
    `INSERT INTO trips_spends (id, trip_id, date, amount, category, paid_by, note, foreign_amount, foreign_currency, rate, created_by, created_at)
     VALUES (@id, @trip_id, @date, @amount, @category, @paid_by, @note, @foreign_amount, @foreign_currency, @rate, @created_by, @created_at)`,
  );
  const updateSpend = db.prepare(
    `UPDATE trips_spends SET date = @date, amount = @amount, category = @category, paid_by = @paid_by, note = @note,
       foreign_amount = @foreign_amount, foreign_currency = @foreign_currency, rate = @rate WHERE id = @id`,
  );
  const deleteSpend = db.prepare('DELETE FROM trips_spends WHERE id = ?');

  app.get('/api/trips/:id/budget', { config: { adult: true } }, async (req): Promise<TripBudgetView> => store.budgetView(store.tripRow((req.params as TripParams).id)));

  app.put('/api/trips/:id/budget', { config: { adult: true } }, async (req): Promise<TripBudgetView> => {
    const trip = store.tripRow((req.params as TripParams).id);
    const input = parse(budgetSchema, req.body);
    db.transaction(() => {
      for (const line of input.lines ?? []) upsertBudget.run(trip.id, line.category, money(line.planned));
      if (input.currency !== undefined || input.rate !== undefined) {
        const nextCurrency = input.currency === undefined ? trip.currency : input.currency;
        // A rate only means something alongside a currency.
        const nextRate = nextCurrency === null ? null : input.rate === undefined ? trip.rate : input.rate;
        setCurrency.run(nextCurrency, nextRate, trip.id);
      }
    })();
    tripsActivity(app, req, { action: 'updated', recordType: 'budget', recordId: trip.id, summary: `changed the budget for ${trip.name}`, url: `/trips/${trip.id}/budget`, adultOnly: true });
    changed(false);
    return store.budgetView(store.tripRow(trip.id));
  });

  /** Work out the pounds: typed directly, or converted from the local currency at the given rate. */
  function spendAmount(amountGiven: number | undefined, foreign: number | null, perPound: number | null): number {
    const pounds = amountGiven !== undefined ? amountGiven : foreign !== null && perPound !== null ? foreign / perPound : null;
    if (pounds === null) throw badRequest('amount: say how much was spent, in pounds or in the local currency with a rate');
    if (pounds <= 0) throw badRequest('amount: must be more than 0');
    return money(pounds);
  }

  app.post('/api/trips/:id/spends', { config: { adult: true } }, async (req): Promise<TripSpend> => {
    const trip = store.tripRow((req.params as TripParams).id);
    const input = parse(spendSchema, req.body);
    const foreign = input.foreignAmount ?? null;
    const perPound = foreign === null ? null : (input.rate ?? trip.rate);
    if (foreign !== null && input.amount === undefined && perPound === null) throw badRequest('rate: add the exchange rate so Homewick can work out the pounds');
    const paidBy = input.paidBy === undefined ? req.auth!.memberId : input.paidBy;
    if (paidBy) checkMembers([paidBy], 'paidBy');
    const row: SpendRow = {
      id: newId(),
      trip_id: trip.id,
      date: input.date ?? store.today(),
      amount: spendAmount(input.amount, foreign, perPound),
      category: input.category ?? 'spending',
      paid_by: paidBy,
      note: input.note ?? '',
      foreign_amount: foreign === null ? null : money(foreign),
      foreign_currency: foreign === null ? null : (input.foreignCurrency ?? trip.currency),
      rate: foreign === null ? null : perPound,
      created_by: req.auth!.memberId,
      created_at: nowIso(),
    };
    db.transaction(() => {
      insertSpend.run(row);
      // Remember the holiday money for next time.
      if (row.foreign_currency && row.rate) setCurrency.run(row.foreign_currency, row.rate, trip.id);
    })();
    tripsActivity(app, req, { action: 'created', recordType: 'spend', recordId: row.id, summary: `logged holiday spending on ${trip.name}`, url: `/trips/${trip.id}/budget`, adultOnly: true });
    changed(false);
    return store.toSpend(row);
  });

  app.patch('/api/trips/:id/spends/:spendId', { config: { adult: true } }, async (req): Promise<TripSpend> => {
    const { id, spendId } = req.params as TripParams & { spendId: string };
    const current = store.spendRow(id, spendId);
    const patch = parse(spendSchema, req.body);
    const foreign = patch.foreignAmount === undefined ? current.foreign_amount : patch.foreignAmount;
    const perPound = foreign === null ? null : patch.rate === undefined ? current.rate : patch.rate;
    const converted = patch.foreignAmount !== undefined || patch.rate !== undefined;
    if (patch.paidBy) checkMembers([patch.paidBy], 'paidBy');
    // The pounds follow the local amount when that (or the rate) changed and no pounds were given.
    let pounds = current.amount;
    if (patch.amount !== undefined) pounds = spendAmount(patch.amount, null, null);
    else if (converted && foreign !== null && perPound !== null) pounds = spendAmount(undefined, foreign, perPound);
    const next: SpendRow = {
      ...current,
      date: patch.date ?? current.date,
      amount: pounds,
      category: patch.category ?? current.category,
      paid_by: patch.paidBy === undefined ? current.paid_by : patch.paidBy,
      note: patch.note ?? current.note,
      foreign_amount: foreign === null ? null : money(foreign),
      foreign_currency: foreign === null ? null : patch.foreignCurrency === undefined ? current.foreign_currency : patch.foreignCurrency,
      rate: perPound,
    };
    updateSpend.run(next);
    changed(false);
    return store.toSpend(next);
  });

  app.delete('/api/trips/:id/spends/:spendId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const { id, spendId } = req.params as TripParams & { spendId: string };
    deleteSpend.run(store.spendRow(id, spendId).id);
    changed(false);
    return { ok: true };
  });

  /* ───────── Passports and travel documents ───────── */

  const insertDoc = db.prepare(
    `INSERT INTO trips_documents (id, member_id, type, label, country, issue_date, expiry_date, notes, created_at, updated_at)
     VALUES (@id, @member_id, @type, @label, @country, @issue_date, @expiry_date, @notes, @created_at, @updated_at)`,
  );
  const updateDoc = db.prepare(
    `UPDATE trips_documents SET member_id = @member_id, type = @type, label = @label, country = @country, issue_date = @issue_date,
       expiry_date = @expiry_date, notes = @notes, updated_at = @updated_at WHERE id = @id`,
  );
  const deleteDoc = db.prepare('DELETE FROM trips_documents WHERE id = ?');

  /** "Sam’s passport" for the activity log — no dates, no numbers. */
  const documentOwner = (row: DocRow): string => `${namesOf([row.member_id])}’s ${row.type === 'passport' ? 'passport' : row.type === 'ghic' ? 'GHIC' : row.type === 'driving-licence' ? 'driving licence' : row.label || 'travel document'}`;

  function checkDoc(row: DocRow): DocRow {
    checkMembers([row.member_id], 'memberId');
    if (row.issue_date && row.expiry_date && row.expiry_date <= row.issue_date) throw badRequest('expiryDate: the expiry date must be after the issue date');
    return row;
  }

  app.get('/api/trips/documents', async (req): Promise<TravelDocumentView[]> => store.documents(viewerOf(req)));

  app.post('/api/trips/documents', { config: { adult: true } }, async (req): Promise<TravelDocumentView> => {
    const input = parse(documentCreate, req.body);
    const now = nowIso();
    const row = checkDoc({
      id: newId(),
      member_id: input.memberId,
      type: input.type,
      label: input.label ?? '',
      country: input.country ?? (input.type === 'passport' ? 'United Kingdom' : ''),
      issue_date: input.issueDate ?? null,
      expiry_date: input.expiryDate ?? null,
      notes: input.notes ?? '',
      created_at: now,
      updated_at: now,
    });
    insertDoc.run(row);
    tripsActivity(app, req, { action: 'created', recordType: 'document', recordId: row.id, summary: `saved ${documentOwner(row)} details`, url: '/trips/documents', adultOnly: true });
    changed();
    return store.toDocument(row, store.today());
  });

  app.patch('/api/trips/documents/:docId', { config: { adult: true } }, async (req): Promise<TravelDocumentView> => {
    const current = store.docRow((req.params as { docId: string }).docId);
    const patch = parse(documentPatch, req.body);
    const next = checkDoc({
      ...current,
      member_id: patch.memberId ?? current.member_id,
      type: patch.type ?? current.type,
      label: patch.label ?? current.label,
      country: patch.country ?? current.country,
      issue_date: patch.issueDate === undefined ? current.issue_date : patch.issueDate,
      expiry_date: patch.expiryDate === undefined ? current.expiry_date : patch.expiryDate,
      notes: patch.notes ?? current.notes,
      updated_at: nowIso(),
    });
    updateDoc.run(next);
    tripsActivity(app, req, { action: 'updated', recordType: 'document', recordId: next.id, summary: `updated ${documentOwner(next)} details`, url: '/trips/documents', adultOnly: true });
    changed();
    return store.toDocument(next, store.today());
  });

  app.delete('/api/trips/documents/:docId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const row = store.docRow((req.params as { docId: string }).docId);
    deleteDoc.run(row.id);
    tripsActivity(app, req, { action: 'deleted', recordType: 'document', recordId: row.id, summary: `removed ${documentOwner(row)}`, url: '/trips/documents', adultOnly: true });
    changed();
    return { ok: true };
  });

  /* ───────── Travellers: nationality for the passport rules (never a passport number) ───────── */

  app.get('/api/trips/travellers', async (req): Promise<TripTraveller[]> => store.travellerProfiles(viewerOf(req)));

  const upsertTraveller = db.prepare(
    `INSERT INTO trips_travellers (member_id, nationality, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (member_id) DO UPDATE SET nationality = excluded.nationality, updated_at = excluded.updated_at`,
  );
  app.put('/api/trips/travellers/:memberId', { config: { adult: true } }, async (req): Promise<TripTraveller> => {
    const { memberId } = req.params as { memberId: string };
    if (!app.listMembers().some((m) => m.id === memberId)) throw notFound('No such family member');
    const input = parse(travellerSchema, req.body);
    const now = nowIso();
    upsertTraveller.run(memberId, input.nationality, now);
    tripsActivity(app, req, { action: 'updated', recordType: 'traveller', recordId: memberId, summary: `updated ${namesOf([memberId])}’s nationality for passport checks`, url: '/trips/documents', adultOnly: true });
    changed();
    return { memberId, nationality: input.nationality, updatedAt: now };
  });
}
