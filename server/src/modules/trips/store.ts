/**
 * Trips storage and the views built from it: summaries with countdowns, the day-by-day
 * itinerary, passport checks, budgets, and what the module reports to the household
 * registry (agenda + costs). Routes live in routes.ts.
 *
 * Privacy is applied here, where the views are built: money is nulled out for children
 * and displays, and displays never get booking references or contact details.
 */
import type { FastifyInstance } from 'fastify';
import type {
  AgendaItem,
  CostItem,
  ID,
  IsoDate,
  Member,
  SessionRole,
  TravelDocumentType,
  TravelDocumentView,
  TravellerNationality,
  Trip,
  TripBooking,
  TripBookingType,
  TripBudgetCategory,
  TripBudgetLine,
  TripBudgetTotals,
  TripBudgetView,
  TripDay,
  TripDayEntry,
  TripDeadline,
  TripDetail,
  TripDocumentCheck,
  TripDocumentReport,
  TripIdea,
  TripNextView,
  TripPackingCategory,
  TripPackingItem,
  TripPackingProgress,
  TripPhase,
  TripPlanItem,
  TripSpend,
  TripStatus,
  TripSummary,
  TripTraveller,
} from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { addDays, byOwner, localDate, notFound } from '../../core/util.js';
import { loadShares, toPence, viewSplit } from '../guests/shares.js';
import { addMonths, checkPassport, daysBetween, documentStatus, longDate, PASSPORT_NUDGE_MONTHS, ruleForCountry, RULES_REVIEWED, RULES_SOURCE } from './rules.js';

/** A real IANA time zone name this server understands. */
export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const tripsMigrations: Migration[] = [
  {
    id: 'trips-001-init',
    sql: `
      CREATE TABLE trips (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        destination TEXT NOT NULL DEFAULT '',
        country TEXT NOT NULL DEFAULT '',
        start_date TEXT,
        end_date TEXT,
        member_ids TEXT NOT NULL DEFAULT '[]',
        emoji TEXT NOT NULL DEFAULT '🧳',
        color TEXT NOT NULL DEFAULT '#2F7F86',
        notes TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'planned',
        calendar_event_id TEXT,
        -- Holiday currency and the last rate used (foreign units per £1), remembered for the "spent" form.
        currency TEXT,
        rate REAL,
        created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX trips_by_start ON trips (start_date);

      CREATE TABLE trips_bookings (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL DEFAULT '',
        reference TEXT NOT NULL DEFAULT '',
        start_date TEXT,
        start_time TEXT,
        end_date TEXT,
        end_time TEXT,
        place TEXT NOT NULL DEFAULT '',
        from_place TEXT NOT NULL DEFAULT '',
        to_place TEXT NOT NULL DEFAULT '',
        flight_number TEXT NOT NULL DEFAULT '',
        checkin_hours INTEGER,
        member_ids TEXT NOT NULL DEFAULT '[]',
        cost REAL,
        paid REAL NOT NULL DEFAULT 0,
        balance_due TEXT,
        cancel_by TEXT,
        phone TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX trips_bookings_by_trip ON trips_bookings (trip_id, start_date);

      CREATE TABLE trips_plan_items (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        time TEXT,
        title TEXT NOT NULL,
        place TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        idea_id TEXT,
        created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX trips_plan_by_trip ON trips_plan_items (trip_id, date);

      CREATE TABLE trips_ideas (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        url TEXT NOT NULL DEFAULT '',
        cost REAL,
        notes TEXT NOT NULL DEFAULT '',
        hearts TEXT NOT NULL DEFAULT '[]',
        created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX trips_ideas_by_trip ON trips_ideas (trip_id);

      CREATE TABLE trips_packing (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        -- NULL = the shared family list.
        member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'other',
        quantity INTEGER NOT NULL DEFAULT 1,
        packed INTEGER NOT NULL DEFAULT 0,
        packed_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX trips_packing_by_trip ON trips_packing (trip_id);

      CREATE TABLE trips_documents (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        country TEXT NOT NULL DEFAULT '',
        issue_date TEXT,
        expiry_date TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX trips_documents_by_member ON trips_documents (member_id);

      CREATE TABLE trips_budget_lines (
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        amount REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (trip_id, category)
      );

      CREATE TABLE trips_spends (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        amount REAL NOT NULL,
        category TEXT NOT NULL DEFAULT 'spending',
        paid_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        note TEXT NOT NULL DEFAULT '',
        foreign_amount REAL,
        foreign_currency TEXT,
        rate REAL,
        created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX trips_spends_by_trip ON trips_spends (trip_id, date);
    `,
  },
  {
    id: 'trips-002-travellers-and-zone',
    sql: `
      -- 1 = nobody was named, so the whole family is going. 0 = only the people in member_ids
      -- (which can become nobody, if all of them are later removed from the family).
      ALTER TABLE trips ADD COLUMN everyone INTEGER NOT NULL DEFAULT 1;
      UPDATE trips SET everyone = CASE WHEN member_ids = '[]' THEN 1 ELSE 0 END;
      -- IANA time zone where the trip happens; NULL = the household's.
      ALTER TABLE trips ADD COLUMN timezone TEXT;
    `,
  },
  {
    // A traveller's nationality, for passport rules (British, Irish, EU / EEA / Swiss, or another). Optional;
    // never a passport number. New table: nothing existing changes.
    id: 'trips-003-travellers',
    sql: `
      CREATE TABLE trips_travellers (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        nationality TEXT,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    // A booking's cost can be split between people (members and saved guests). The shares themselves live in
    // cost_shares (guests module, in pence); these say how it is split and when it is due.
    id: 'trips-004-cost-split',
    sql: `
      ALTER TABLE trips_bookings ADD COLUMN split_kind TEXT;
      ALTER TABLE trips_bookings ADD COLUMN split_due_by TEXT;
    `,
  },
];

/* ─────────────────────────────────── Rows ──────────────────────────────────── */

export interface TripRow {
  id: string;
  name: string;
  destination: string;
  country: string;
  start_date: string | null;
  end_date: string | null;
  member_ids: string;
  emoji: string;
  color: string;
  notes: string;
  status: string;
  calendar_event_id: string | null;
  /** 1 = the whole family (nobody named). */
  everyone: number;
  timezone: string | null;
  currency: string | null;
  rate: number | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}
export interface BookingRow {
  id: string;
  trip_id: string;
  type: string;
  title: string;
  provider: string;
  reference: string;
  start_date: string | null;
  start_time: string | null;
  end_date: string | null;
  end_time: string | null;
  place: string;
  from_place: string;
  to_place: string;
  flight_number: string;
  checkin_hours: number | null;
  member_ids: string;
  cost: number | null;
  paid: number;
  balance_due: string | null;
  cancel_by: string | null;
  /** How the cost is split between people ('equal' / 'custom'), or null when it is not. The shares are in cost_shares. */
  split_kind: 'equal' | 'custom' | null;
  split_due_by: string | null;
  phone: string;
  url: string;
  notes: string;
  created_at: string;
  updated_at: string;
}
export interface PlanRow {
  id: string;
  trip_id: string;
  date: string;
  time: string | null;
  title: string;
  place: string;
  notes: string;
  url: string;
  idea_id: string | null;
  created_by: string | null;
  created_at: string;
}
export interface IdeaRow {
  id: string;
  trip_id: string;
  title: string;
  url: string;
  cost: number | null;
  notes: string;
  hearts: string;
  created_by: string | null;
  created_at: string;
}
export interface PackingRow {
  id: string;
  trip_id: string;
  member_id: string | null;
  name: string;
  category: string;
  quantity: number;
  packed: number;
  packed_by: string | null;
  sort_order: number;
  created_by: string | null;
  created_at: string;
}
export interface DocRow {
  id: string;
  member_id: string;
  type: string;
  label: string;
  country: string;
  issue_date: string | null;
  expiry_date: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
}
export interface SpendRow {
  id: string;
  trip_id: string;
  date: string;
  amount: number;
  category: string;
  paid_by: string | null;
  note: string;
  foreign_amount: number | null;
  foreign_currency: string | null;
  rate: number | null;
  created_by: string | null;
  created_at: string;
}

/* ───────────────────────────────── Constants ───────────────────────────────── */

export const TRIP_STATUSES = ['idea', 'planned', 'booked', 'done'] as const satisfies readonly TripStatus[];
export const BOOKING_TYPES = ['flight', 'accommodation', 'car-hire', 'train', 'ferry', 'transfer', 'activity', 'insurance', 'other'] as const satisfies readonly TripBookingType[];
export const BUDGET_CATEGORIES = ['travel', 'accommodation', 'food', 'activities', 'spending', 'other'] as const satisfies readonly TripBudgetCategory[];
export const PACKING_CATEGORIES = ['documents', 'clothes', 'toiletries', 'health', 'tech', 'kids', 'gear', 'food', 'other'] as const satisfies readonly TripPackingCategory[];
export const DOCUMENT_TYPES = ['passport', 'ghic', 'driving-licence', 'visa', 'other'] as const satisfies readonly TravelDocumentType[];

export const BOOKING_META: Record<TripBookingType, { icon: string; label: string; budget: TripBudgetCategory }> = {
  flight: { icon: '✈️', label: 'Flight', budget: 'travel' },
  accommodation: { icon: '🏨', label: 'Somewhere to stay', budget: 'accommodation' },
  'car-hire': { icon: '🚗', label: 'Car hire', budget: 'travel' },
  train: { icon: '🚆', label: 'Train', budget: 'travel' },
  ferry: { icon: '⛴️', label: 'Ferry', budget: 'travel' },
  transfer: { icon: '🚐', label: 'Transfer or parking', budget: 'travel' },
  activity: { icon: '🎟️', label: 'Activity', budget: 'activities' },
  insurance: { icon: '🛡️', label: 'Travel insurance', budget: 'other' },
  other: { icon: '📌', label: 'Booking', budget: 'other' },
};

const DOCUMENT_NAMES: Record<TravelDocumentType, string> = { passport: 'passport', ghic: 'GHIC', 'driving-licence': 'driving licence', visa: 'visa', other: 'document' };

/** The longest stretch of days laid out in an itinerary; longer trips only list the days that have something on. */
const MAX_ITINERARY_DAYS = 120;
/** The most activity ideas, and the most things on the packing lists, that one trip can hold. */
export const TRIP_IDEAS_MAX = 300;
export const TRIP_PACKING_MAX = 1000;

/* ────────────────────────────────── Helpers ────────────────────────────────── */

export interface Viewer {
  role: SessionRole;
  memberId: ID | null;
}
export const isAdultViewer = (v: Viewer): boolean => v.role === 'admin' || v.role === 'adult';
/** Used for what the module itself needs to know (reminders, costs): sees everything. */
const HOUSEHOLD: Viewer = { role: 'admin', memberId: null };

export const money = (n: number): number => Math.round(n * 100) / 100;

export function ids(text: string): ID[] {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

const oneOf = <T extends string>(list: readonly T[], value: string, fallback: T): T => ((list as readonly string[]).includes(value) ? (value as T) : fallback);

const possessive = (name: string): string => `${name}’s`;

export function bookingTitle(b: Pick<BookingRow, 'type' | 'title' | 'provider' | 'to_place'>): string {
  if (b.title.trim()) return b.title.trim();
  const type = oneOf(BOOKING_TYPES, b.type, 'other');
  const label = BOOKING_META[type].label;
  switch (type) {
    case 'flight':
    case 'train':
    case 'ferry':
      return b.to_place ? `${label} to ${b.to_place}` : b.provider ? `${b.provider} ${label.toLowerCase()}` : label;
    case 'car-hire':
      return b.provider ? `${b.provider} car hire` : label;
    case 'insurance':
      return b.provider ? `${b.provider} travel insurance` : label;
    default:
      return b.provider || label;
  }
}

const balanceOf = (b: Pick<BookingRow, 'cost' | 'paid'>): number => (b.cost === null ? 0 : Math.max(0, money(b.cost - b.paid)));

/** Wall-clock arithmetic: the date and time `hours` before a local date and time. */
export function hoursBefore(date: IsoDate, time: string, hours: number): { date: IsoDate; time: string } {
  const at = new Date(Date.parse(`${date}T${time}:00Z`) - hours * 3_600_000).toISOString();
  return { date: at.slice(0, 10), time: at.slice(11, 16) };
}

/* ───────────────────────────────── The clock ───────────────────────────────── */

const clocks = new WeakMap<FastifyInstance, { now: () => Date }>();
/** The module's clock; tests replace `now`. */
export function tripsClock(app: FastifyInstance): { now: () => Date } {
  let clock = clocks.get(app);
  if (!clock) {
    clock = { now: () => new Date() };
    clocks.set(app, clock);
  }
  return clock;
}

/* ─────────────────────────────────── Store ─────────────────────────────────── */

/** Everything looked up once per request and shared between the trips in it. */
interface Ctx {
  now: Date;
  today: IsoDate;
  members: Member[];
  memberById: Map<ID, Member>;
  docsByMember: Map<ID, DocRow[]>;
  /** Saved nationalities (members with none are missing). */
  nationalities: Map<ID, TravellerNationality>;
}

export type TripsStore = ReturnType<typeof createTripsStore>;

export function createTripsStore(app: FastifyInstance) {
  const db = app.db;
  const clock = tripsClock(app);
  const q = {
    trips: db.prepare('SELECT * FROM trips ORDER BY start_date IS NULL, start_date, created_at, rowid'),
    trip: db.prepare('SELECT * FROM trips WHERE id = ?'),
    bookings: db.prepare('SELECT * FROM trips_bookings WHERE trip_id = ? ORDER BY start_date IS NULL, start_date, start_time IS NULL, start_time, created_at, rowid'),
    allBookings: db.prepare('SELECT * FROM trips_bookings ORDER BY start_date IS NULL, start_date, created_at, rowid'),
    // The same lists as for one trip, for several at once (their ids as a JSON list).
    bookingsOf: db.prepare('SELECT * FROM trips_bookings WHERE trip_id IN (SELECT value FROM json_each(?)) ORDER BY start_date IS NULL, start_date, start_time IS NULL, start_time, created_at, rowid'),
    packingOf: db.prepare('SELECT * FROM trips_packing WHERE trip_id IN (SELECT value FROM json_each(?)) ORDER BY sort_order, created_at, rowid'),
    spendsOf: db.prepare('SELECT * FROM trips_spends WHERE trip_id IN (SELECT value FROM json_each(?)) ORDER BY date DESC, created_at DESC, rowid DESC'),
    budgetLinesOf: db.prepare('SELECT trip_id, category, amount FROM trips_budget_lines WHERE trip_id IN (SELECT value FROM json_each(?))'),
    booking: db.prepare('SELECT * FROM trips_bookings WHERE id = ? AND trip_id = ?'),
    plan: db.prepare('SELECT * FROM trips_plan_items WHERE trip_id = ? ORDER BY date, time IS NULL, time, created_at, rowid'),
    planItem: db.prepare('SELECT * FROM trips_plan_items WHERE id = ? AND trip_id = ?'),
    ideas: db.prepare('SELECT * FROM trips_ideas WHERE trip_id = ? ORDER BY created_at, rowid'),
    idea: db.prepare('SELECT * FROM trips_ideas WHERE id = ? AND trip_id = ?'),
    packing: db.prepare('SELECT * FROM trips_packing WHERE trip_id = ? ORDER BY sort_order, created_at, rowid'),
    packingItem: db.prepare('SELECT * FROM trips_packing WHERE id = ? AND trip_id = ?'),
    docs: db.prepare('SELECT * FROM trips_documents ORDER BY created_at, rowid'),
    doc: db.prepare('SELECT * FROM trips_documents WHERE id = ?'),
    budgetLines: db.prepare('SELECT category, amount FROM trips_budget_lines WHERE trip_id = ?'),
    spends: db.prepare('SELECT * FROM trips_spends WHERE trip_id = ? ORDER BY date DESC, created_at DESC, rowid DESC'),
    spend: db.prepare('SELECT * FROM trips_spends WHERE id = ? AND trip_id = ?'),
    travellers: db.prepare('SELECT member_id, nationality, updated_at FROM trips_travellers'),
  };

  const NATIONALITIES = ['british', 'irish', 'eu', 'other'] as const satisfies readonly TravellerNationality[];
  /** Every saved nationality, by member. */
  function nationalities(): Map<ID, TravellerNationality> {
    const out = new Map<ID, TravellerNationality>();
    for (const r of q.travellers.all() as { member_id: string; nationality: string | null }[]) {
      if (r.nationality && (NATIONALITIES as readonly string[]).includes(r.nationality)) out.set(r.member_id, r.nationality as TravellerNationality);
    }
    return out;
  }

  /** The travellers' saved nationalities as the viewer may see them (adults: everyone; children: themselves; displays: nobody). */
  function travellerProfiles(viewer: Viewer): TripTraveller[] {
    if (viewer.role === 'display') return [];
    const rows = new Map((q.travellers.all() as { member_id: string; nationality: string | null; updated_at: string }[]).map((r) => [r.member_id, r]));
    return app
      .listMembers()
      .filter((m) => isAdultViewer(viewer) || m.id === viewer.memberId)
      .map((m) => {
        const r = rows.get(m.id);
        const nationality = r?.nationality && (NATIONALITIES as readonly string[]).includes(r.nationality) ? (r.nationality as TravellerNationality) : null;
        return { memberId: m.id, nationality, updatedAt: r?.updated_at ?? null };
      });
  }

  const householdZone = (): string => {
    const tz = app.settings.get().timezone;
    return isTimeZone(tz) ? tz : 'Europe/London';
  };
  const today = (): IsoDate => localDate(householdZone(), clock.now());

  /** Today's date where a trip happens (its own time zone, else the household's). */
  const tripToday = (row: Pick<TripRow, 'timezone'>, now: Date = clock.now()): IsoDate => localDate(isTimeZone(row.timezone) ? row.timezone : householdZone(), now);

  function context(): Ctx {
    const members = app.listMembers();
    const docsByMember = new Map<ID, DocRow[]>();
    for (const d of q.docs.all() as DocRow[]) {
      const list = docsByMember.get(d.member_id);
      if (list) list.push(d);
      else docsByMember.set(d.member_id, [d]);
    }
    const now = clock.now();
    return { now, today: localDate(householdZone(), now), members, memberById: new Map(members.map((m) => [m.id, m])), docsByMember, nationalities: nationalities() };
  }

  /** The trip's calendar event, while it is still on the calendar. */
  const liveEventId = (row: Pick<TripRow, 'calendar_event_id'>): ID | null => {
    const id = row.calendar_event_id;
    if (!id) return null;
    try {
      return app.services.calendar?.eventExists(id) ? id : null;
    } catch {
      return null;
    }
  };

  /* ───────── Row → contract ───────── */

  const tripRow = (id: string): TripRow => {
    const row = q.trip.get(id) as TripRow | undefined;
    if (!row) throw notFound('No such trip');
    return row;
  };
  const bookingRow = (tripId: string, id: string): BookingRow => {
    const row = q.booking.get(id, tripId) as BookingRow | undefined;
    if (!row) throw notFound('No such booking');
    return row;
  };
  const planRow = (tripId: string, id: string): PlanRow => {
    const row = q.planItem.get(id, tripId) as PlanRow | undefined;
    if (!row) throw notFound('That is no longer on the plan');
    return row;
  };
  const ideaRow = (tripId: string, id: string): IdeaRow => {
    const row = q.idea.get(id, tripId) as IdeaRow | undefined;
    if (!row) throw notFound('No such idea');
    return row;
  };
  const packingRow = (tripId: string, id: string): PackingRow => {
    const row = q.packingItem.get(id, tripId) as PackingRow | undefined;
    if (!row) throw notFound('That is no longer on the packing list');
    return row;
  };
  const docRow = (id: string): DocRow => {
    const row = q.doc.get(id) as DocRow | undefined;
    if (!row) throw notFound('No such document');
    return row;
  };
  const spendRow = (tripId: string, id: string): SpendRow => {
    const row = q.spend.get(id, tripId) as SpendRow | undefined;
    if (!row) throw notFound('No such spend');
    return row;
  };

  const toTrip = (row: TripRow, known: Map<ID, Member>, viewer: Viewer): Trip => ({
    id: row.id,
    name: row.name,
    destination: row.destination,
    country: row.country,
    startDate: row.start_date,
    endDate: row.end_date,
    memberIds: ids(row.member_ids).filter((id) => known.has(id)),
    emoji: row.emoji,
    color: row.color,
    // Trip notes can hold key-safe codes and the like: not for the kitchen wall.
    notes: viewer.role === 'display' ? '' : row.notes,
    status: oneOf(TRIP_STATUSES, row.status, 'planned'),
    calendarEventId: liveEventId(row),
    timezone: isTimeZone(row.timezone) ? row.timezone : null,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

  function toBooking(row: BookingRow, viewer: Viewer, known?: Set<ID>): TripBooking {
    const adult = isAdultViewer(viewer);
    const display = viewer.role === 'display';
    const live = known ?? new Set(app.listMembers().map((m) => m.id));
    return {
      id: row.id,
      tripId: row.trip_id,
      type: oneOf(BOOKING_TYPES, row.type, 'other'),
      title: bookingTitle(row),
      provider: row.provider,
      reference: display ? '' : row.reference,
      startDate: row.start_date,
      startTime: row.start_time,
      endDate: row.end_date,
      endTime: row.end_time,
      place: row.place,
      fromPlace: row.from_place,
      toPlace: row.to_place,
      flightNumber: row.flight_number,
      checkInOpensHours: row.checkin_hours,
      memberIds: ids(row.member_ids).filter((id) => live.has(id)),
      cost: adult ? row.cost : null,
      paid: adult ? row.paid : null,
      balance: adult && row.cost !== null ? balanceOf(row) : null,
      balanceDueDate: adult ? row.balance_due : null,
      costSplit: adult && row.cost !== null && row.split_kind ? viewSplit({ split: row.split_kind === 'custom' ? 'custom' : 'equal', dueBy: row.split_due_by, shares: loadShares(app.db, { tripBooking: row.id }) }, toPence(row.cost)) : null,
      cancelBy: adult ? row.cancel_by : null,
      contactPhone: display ? '' : row.phone,
      contactUrl: display ? '' : row.url,
      notes: display ? '' : row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  const toPlanItem = (row: PlanRow, viewer: Viewer): TripPlanItem => ({
    id: row.id,
    tripId: row.trip_id,
    date: row.date,
    time: row.time,
    title: row.title,
    place: row.place,
    notes: viewer.role === 'display' ? '' : row.notes,
    url: viewer.role === 'display' ? '' : row.url,
    ideaId: row.idea_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
  });

  function toIdea(row: IdeaRow, plan: PlanRow[], known: Map<ID, Member>, viewer: Viewer): TripIdea {
    const planned = plan.find((p) => p.idea_id === row.id);
    const display = viewer.role === 'display';
    return {
      id: row.id,
      tripId: row.trip_id,
      title: row.title,
      url: display ? '' : row.url,
      // Money is for grown-ups, even a rough guess.
      cost: isAdultViewer(viewer) ? row.cost : null,
      notes: display ? '' : row.notes,
      hearts: ids(row.hearts).filter((id) => known.has(id)),
      plannedDate: planned?.date ?? null,
      planItemId: planned?.id ?? null,
      createdBy: row.created_by,
      createdAt: row.created_at,
    };
  }

  const toPackingItem = (row: PackingRow): TripPackingItem => ({
    id: row.id,
    tripId: row.trip_id,
    memberId: row.member_id,
    name: row.name,
    category: oneOf(PACKING_CATEGORIES, row.category, 'other'),
    quantity: row.quantity,
    packed: row.packed === 1,
    packedBy: row.packed_by,
    sortOrder: row.sort_order,
    createdBy: row.created_by,
    createdAt: row.created_at,
  });

  function toDocument(row: DocRow, on: IsoDate): TravelDocumentView {
    const type = oneOf(DOCUMENT_TYPES, row.type, 'other');
    return {
      id: row.id,
      memberId: row.member_id,
      type,
      label: row.label,
      country: row.country,
      issueDate: row.issue_date,
      expiryDate: row.expiry_date,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...documentStatus(type, row.expiry_date, on),
    };
  }

  const toSpend = (row: SpendRow): TripSpend => ({
    id: row.id,
    tripId: row.trip_id,
    date: row.date,
    amount: row.amount,
    category: oneOf(BUDGET_CATEGORIES, row.category, 'other'),
    paidBy: row.paid_by,
    note: row.note,
    foreignAmount: row.foreign_amount,
    foreignCurrency: row.foreign_currency,
    rate: row.rate,
    createdAt: row.created_at,
  });

  /* ───────── Derived: where the trip is in time ───────── */

  /**
   * Where a trip is in time. The phase and countdown go by the household's date; once away,
   * "Day N" goes by the date where the trip is (a New York trip does not flip to day 2 at 7pm).
   */
  function timing(row: TripRow, on: IsoDate, now: Date = clock.now()): Pick<TripSummary, 'phase' | 'daysUntil' | 'nights' | 'dayNumber' | 'localToday'> {
    const nights = row.start_date && row.end_date ? daysBetween(row.start_date, row.end_date) : null;
    let phase: TripPhase;
    if (row.status === 'done' || (row.end_date !== null && row.end_date < on)) phase = 'past';
    else if (row.status === 'idea' || !row.start_date || !row.end_date) phase = 'idea';
    else phase = row.start_date <= on ? 'now' : 'upcoming';
    let localToday: IsoDate | null = null;
    let dayNumber: number | null = null;
    if (phase === 'now') {
      localToday = tripToday(row, now);
      // Keep within the trip: the two dates differ by a day at most.
      const clamped = localToday < row.start_date! ? row.start_date! : localToday > row.end_date! ? row.end_date! : localToday;
      dayNumber = daysBetween(row.start_date!, clamped) + 1;
    }
    return {
      phase,
      nights,
      daysUntil: phase === 'upcoming' ? daysBetween(on, row.start_date!) : phase === 'now' ? 0 : null,
      dayNumber,
      localToday,
    };
  }

  /** Who is going: everyone when nobody was named; otherwise the named people still in the family (maybe nobody). */
  const travellers = (row: TripRow, ctx: Pick<Ctx, 'members' | 'memberById'>): Member[] => {
    if (row.everyone === 1) return ctx.members;
    return ids(row.member_ids)
      .filter((id) => ctx.memberById.has(id))
      .map((id) => ctx.memberById.get(id)!);
  };

  /* ───────── Derived: passports and documents ───────── */

  /** The passport that lasts longest, when someone has more than one saved. */
  const bestPassport = (docs: DocRow[]): DocRow | null =>
    docs.filter((d) => d.type === 'passport').sort((a, b) => (b.expiry_date ?? '').localeCompare(a.expiry_date ?? ''))[0] ?? null;

  /** The same country by any of its names ("USA", "United States"); by the words alone when neither is one we know. */
  const sameCountry = (a: string, b: string): boolean => {
    const [first, second] = [ruleForCountry(a).country, ruleForCountry(b).country];
    if (first || second) return first === second;
    return a.trim() !== '' && a.trim().toLowerCase() === b.trim().toLowerCase();
  };

  function documentReport(row: TripRow, bookings: BookingRow[], ctx: Ctx, viewer: Viewer): TripDocumentReport {
    const country = ruleForCountry(row.country);
    const unknown = row.country.trim() !== '' && !country.known;
    const base = { ruleSummary: country.summary, note: country.note, adviceUrl: country.adviceUrl, known: !unknown, matchedCountry: country.country, rulesReviewed: RULES_REVIEWED, rulesSource: RULES_SOURCE };
    if (!row.start_date || !row.end_date) {
      const summary = unknown ? country.summary : country.rule ? `${country.summary} Add the dates to check everyone’s passport.` : 'Add the country and dates to check passports for this trip.';
      return { ...base, rule: null, ruleSummary: summary, checks: [] };
    }
    if (!country.rule && !unknown) return { ...base, rule: null, checks: [] };

    const trip = { startDate: row.start_date, endDate: row.end_date };
    const hiringCar = bookings.some((b) => b.type === 'car-hire');
    const checks: TripDocumentCheck[] = [];

    for (const member of travellers(row, ctx)) {
      const docs = ctx.docsByMember.get(member.id) ?? [];
      if (country.rule !== 'home') {
        const passport = bestPassport(docs);
        const result = checkPassport(
          country.rule ?? 'unknown',
          passport ? { issuedBy: passport.country, issueDate: passport.issue_date, expiryDate: passport.expiry_date } : null,
          trip,
          member.name,
          { country: country.country ?? row.country.trim(), validity: country.validity, nationality: ctx.nationalities.get(member.id) ?? null, others: country.others },
        );
        // British and Irish citizens need no passport in the Common Travel Area: nothing to say.
        if (result.code !== 'not-needed') {
          checks.push({ memberId: member.id, type: 'passport', level: result.level, title: result.title, detail: result.detail, documentId: passport?.id ?? null, expiryDate: passport?.expiry_date ?? null });
        }
      }
      // The optional extras: only ever a gentle "check", and only when the document is saved and runs out in time to matter.
      for (const doc of docs) {
        if (!doc.expiry_date || doc.expiry_date >= trip.endDate) continue;
        const type = oneOf(DOCUMENT_TYPES, doc.type, 'other');
        let detail: string | null = null;
        if (type === 'ghic' && country.rule === 'schengen') detail = 'A GHIC gets you state healthcare in Europe. It is free to renew on the NHS website — allow a couple of weeks for the new card.';
        else if (type === 'driving-licence' && hiringCar) detail = 'This trip has car hire on it, and the hire desk will want a licence that is in date.';
        else if (type === 'visa' && sameCountry(doc.country, row.country)) detail = 'It is saved for this country and will not cover the whole trip — check whether you need a new one.';
        if (!detail) continue;
        const what = type === 'visa' && doc.label ? doc.label : DOCUMENT_NAMES[type];
        checks.push({
          memberId: member.id,
          type,
          level: 'check',
          title: `${possessive(member.name)} ${what} runs out before you get home`,
          detail: `It expires on ${longDate(doc.expiry_date)}. ${detail}`,
          documentId: doc.id,
          expiryDate: doc.expiry_date,
        });
      }
    }

    const visible = isAdultViewer(viewer) ? checks : viewer.memberId ? checks.filter((c) => c.memberId === viewer.memberId) : [];
    return { ...base, rule: country.rule, checks: visible };
  }

  /* ───────── Derived: money ───────── */

  function deadlines(bookings: BookingRow[], on: IsoDate): TripDeadline[] {
    const out: TripDeadline[] = [];
    for (const b of bookings) {
      const balance = balanceOf(b);
      if (balance > 0) out.push({ kind: 'balance', bookingId: b.id, title: bookingTitle(b), amount: balance, date: b.balance_due, daysLeft: b.balance_due ? daysBetween(on, b.balance_due) : null });
      if (b.cancel_by && b.cancel_by >= on) out.push({ kind: 'cancel', bookingId: b.id, title: bookingTitle(b), amount: null, date: b.cancel_by, daysLeft: daysBetween(on, b.cancel_by) });
    }
    return out.sort((a, b) => (a.date === null ? 1 : 0) - (b.date === null ? 1 : 0) || (a.date ?? '').localeCompare(b.date ?? '') || a.title.localeCompare(b.title));
  }

  type PlannedRow = { category: string; amount: number };
  function budgetLines(row: TripRow, bookings: BookingRow[], spends: SpendRow[], plan = q.budgetLines.all(row.id) as PlannedRow[]): { lines: TripBudgetLine[]; totals: TripBudgetTotals } {
    const planned = new Map<string, number>();
    for (const l of plan) planned.set(l.category, l.amount);
    const lines = BUDGET_CATEGORIES.map((category): TripBudgetLine => {
      const committed = money(bookings.filter((b) => BOOKING_META[oneOf(BOOKING_TYPES, b.type, 'other')].budget === category).reduce((sum, b) => sum + (b.cost ?? 0), 0));
      const spent = money(spends.filter((s) => oneOf(BUDGET_CATEGORIES, s.category, 'other') === category).reduce((sum, s) => sum + s.amount, 0));
      const plannedAmount = money(planned.get(category) ?? 0);
      return { category, planned: plannedAmount, committed, spent, remaining: money(plannedAmount - committed - spent) };
    });
    const sum = (pick: (l: TripBudgetLine) => number) => money(lines.reduce((total, l) => total + pick(l), 0));
    const totals = { planned: sum((l) => l.planned), committed: sum((l) => l.committed), spent: sum((l) => l.spent), remaining: 0 };
    totals.remaining = money(totals.planned - totals.committed - totals.spent);
    return { lines, totals };
  }

  function budgetView(row: TripRow): TripBudgetView {
    const on = today();
    const bookings = q.bookings.all(row.id) as BookingRow[];
    const spends = q.spends.all(row.id) as SpendRow[];
    const { lines, totals } = budgetLines(row, bookings, spends);

    let daysLeft: number | null = null;
    let spentPerDay: number | null = null;
    if (row.start_date && row.end_date) {
      const length = daysBetween(row.start_date, row.end_date) + 1;
      if (on < row.start_date) daysLeft = length;
      else if (on > row.end_date) daysLeft = 0;
      else daysLeft = daysBetween(on, row.end_date) + 1;
      if (on >= row.start_date) {
        const elapsed = Math.min(length, daysBetween(row.start_date, on) + 1);
        spentPerDay = money(totals.spent / elapsed);
      }
    }
    return {
      tripId: row.id,
      lines,
      totals,
      bookingsPaid: money(bookings.reduce((sum, b) => sum + b.paid, 0)),
      bookingsOwed: money(bookings.reduce((sum, b) => sum + balanceOf(b), 0)),
      daysLeft,
      perDay: daysLeft && totals.planned > 0 ? money(totals.remaining / daysLeft) : null,
      spentPerDay,
      currency: row.currency,
      rate: row.rate,
      spends: spends.map(toSpend),
    };
  }

  /* ───────── Derived: the itinerary ───────── */

  function bookingEntries(b: BookingRow, viewer: Viewer): { date: IsoDate; entry: TripDayEntry }[] {
    if (!b.start_date) return [];
    const type = oneOf(BOOKING_TYPES, b.type, 'other');
    if (type === 'insurance') return [];
    const title = bookingTitle(b);
    const { icon } = BOOKING_META[type];
    const display = viewer.role === 'display';
    const make = (suffix: string, kind: TripDayEntry['kind'], date: IsoDate, time: string | null, text: string, detail: (string | null | false)[]) => ({
      date,
      entry: {
        key: `booking-${b.id}-${suffix}`,
        source: 'booking' as const,
        kind,
        bookingId: b.id,
        bookingType: type,
        planItemId: null,
        time,
        icon,
        title: text,
        detail: detail.filter(Boolean).join(' · ') || null,
        place: b.place,
        url: display ? null : b.url || null,
        notes: '',
      },
    });
    const route = b.from_place && b.to_place ? `${b.from_place} → ${b.to_place}` : b.from_place ? `From ${b.from_place}` : null;
    const laterEnd = b.end_date !== null && b.end_date !== b.start_date;

    switch (type) {
      case 'flight':
      case 'train':
      case 'ferry': {
        const out = [make('start', 'depart', b.start_date, b.start_time, title, [b.flight_number, route, !laterEnd && b.end_time ? `arrives ${b.end_time}` : null, b.provider !== title && b.provider])];
        if (laterEnd) out.push(make('end', 'arrive', b.end_date!, b.end_time, b.to_place ? `Arrive in ${b.to_place}` : `${title} arrives`, [b.flight_number, route]));
        return out;
      }
      case 'accommodation': {
        const out = [make('start', 'check-in', b.start_date, b.start_time, `Check in: ${title}`, [])];
        if (b.end_date) out.push(make('end', 'check-out', b.end_date, b.end_time, `Check out: ${title}`, []));
        return out;
      }
      case 'car-hire': {
        const out = [make('start', 'pick-up', b.start_date, b.start_time, `Pick up: ${title}`, [])];
        if (b.end_date) out.push(make('end', 'drop-off', b.end_date, b.end_time, `Return: ${title}`, []));
        return out;
      }
      case 'transfer': {
        const out = [make('start', 'starts', b.start_date, b.start_time, title, [route, b.provider !== title && b.provider])];
        if (laterEnd) out.push(make('end', 'ends', b.end_date!, b.end_time, `${title} (return)`, []));
        return out;
      }
      default:
        return [make('start', 'starts', b.start_date, b.start_time, title, [b.provider !== title && b.provider, !laterEnd && b.end_time ? `until ${b.end_time}` : null])];
    }
  }

  const planEntry = (p: PlanRow, viewer: Viewer): TripDayEntry => ({
    key: `plan-${p.id}`,
    source: 'plan',
    kind: 'plan',
    bookingId: null,
    bookingType: null,
    planItemId: p.id,
    time: p.time,
    icon: p.idea_id ? '⭐' : '📍',
    title: p.title,
    detail: null,
    place: p.place,
    url: viewer.role === 'display' ? null : p.url || null,
    notes: viewer.role === 'display' ? '' : p.notes,
  });

  const byTime = (a: TripDayEntry, b: TripDayEntry): number => (a.time === null ? 1 : 0) - (b.time === null ? 1 : 0) || (a.time ?? '').localeCompare(b.time ?? '') || a.key.localeCompare(b.key);

  function itinerary(row: TripRow, bookings: BookingRow[], plan: PlanRow[], viewer: Viewer): TripDay[] {
    const days = new Map<IsoDate, TripDayEntry[]>();
    const push = (date: IsoDate, entry: TripDayEntry) => {
      const list = days.get(date);
      if (list) list.push(entry);
      else days.set(date, [entry]);
    };
    for (const b of bookings) for (const { date, entry } of bookingEntries(b, viewer)) push(date, entry);
    for (const p of plan) push(p.date, planEntry(p, viewer));
    if (row.start_date && row.end_date && daysBetween(row.start_date, row.end_date) < MAX_ITINERARY_DAYS) {
      for (let d = row.start_date; d <= row.end_date; d = addDays(d, 1)) if (!days.has(d)) days.set(d, []);
    }
    return [...days.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, entries]) => ({
        date,
        dayNumber: row.start_date && row.end_date && date >= row.start_date && date <= row.end_date ? daysBetween(row.start_date, date) + 1 : null,
        entries: entries.sort(byTime),
      }));
  }

  /* ───────── Summary, detail, next ───────── */

  function packingProgress(items: PackingRow[], viewer: Viewer): TripPackingProgress {
    const mine = viewer.memberId ? items.filter((i) => i.member_id === viewer.memberId) : [];
    return {
      total: items.length,
      packed: items.filter((i) => i.packed === 1).length,
      mine: mine.length ? { total: mine.length, packed: mine.filter((i) => i.packed === 1).length } : null,
    };
  }

  function summarise(row: TripRow, viewer: Viewer, ctx: Ctx, loaded?: { bookings: BookingRow[]; packing: PackingRow[] }): TripSummary {
    const bookings = loaded?.bookings ?? (q.bookings.all(row.id) as BookingRow[]);
    const packing = loaded?.packing ?? (q.packing.all(row.id) as PackingRow[]);
    const when = timing(row, ctx.today, ctx.now);
    const adult = isAdultViewer(viewer);
    const live = when.phase === 'upcoming' || when.phase === 'now';
    return {
      ...toTrip(row, ctx.memberById, viewer),
      ...when,
      travellerIds: travellers(row, ctx).map((m) => m.id),
      unassigned: row.everyone !== 1 && travellers(row, ctx).length === 0,
      bookingCount: bookings.length,
      packing: packingProgress(packing, viewer),
      deadlines: adult && when.phase !== 'past' ? deadlines(bookings, ctx.today) : [],
      documentWarnings: live ? documentReport(row, bookings, ctx, viewer).checks.filter((c) => c.level !== 'ok') : [],
      budget: adult ? budgetLines(row, bookings, q.spends.all(row.id) as SpendRow[]).totals : null,
    };
  }

  const PHASE_ORDER: Record<TripPhase, number> = { now: 0, upcoming: 1, idea: 2, past: 3 };

  /** Every trip: the one happening now, then upcoming (soonest first), ideas, and past trips (most recent first). */
  function summaries(viewer: Viewer): TripSummary[] {
    const ctx = context();
    return (q.trips.all() as TripRow[])
      .map((row) => summarise(row, viewer, ctx))
      .sort((a, b) => {
        if (a.phase !== b.phase) return PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase];
        if (a.phase === 'past') return (b.startDate ?? '').localeCompare(a.startDate ?? '');
        if (a.phase === 'idea') return (a.startDate ?? '9999').localeCompare(b.startDate ?? '9999') || b.createdAt.localeCompare(a.createdAt);
        return (a.startDate ?? '').localeCompare(b.startDate ?? '');
      });
  }

  function detail(id: string, viewer: Viewer): TripDetail {
    const row = tripRow(id);
    const ctx = context();
    const bookings = q.bookings.all(row.id) as BookingRow[];
    const plan = q.plan.all(row.id) as PlanRow[];
    const packing = q.packing.all(row.id) as PackingRow[];
    const summary = summarise(row, viewer, ctx, { bookings, packing });
    return {
      ...summary,
      bookings: bookings.map((b) => toBooking(b, viewer, new Set(ctx.memberById.keys()))),
      itinerary: itinerary(row, bookings, plan, viewer),
      planItems: plan.map((p) => toPlanItem(p, viewer)),
      ideas: (q.ideas.all(row.id) as IdeaRow[]).map((i) => toIdea(i, plan, ctx.memberById, viewer)),
      packing: { ...summary.packing, items: packing.map(toPackingItem) },
      documents: documentReport(row, bookings, ctx, viewer),
    };
  }

  function next(viewer: Viewer): TripNextView {
    const ctx = context();
    const rows = (q.trips.all() as TripRow[]).map((row) => ({ row, when: timing(row, ctx.today, ctx.now) }));
    const pick =
      rows.filter((r) => r.when.phase === 'now').sort((a, b) => (a.row.end_date ?? '').localeCompare(b.row.end_date ?? ''))[0] ??
      rows.filter((r) => r.when.phase === 'upcoming').sort((a, b) => (a.row.start_date ?? '').localeCompare(b.row.start_date ?? ''))[0];
    if (!pick) return { today: ctx.today, trip: null, todayEntries: [] };
    const bookings = q.bookings.all(pick.row.id) as BookingRow[];
    const packing = q.packing.all(pick.row.id) as PackingRow[];
    const todayEntries =
      pick.when.phase === 'now'
        ? (itinerary(pick.row, bookings, q.plan.all(pick.row.id) as PlanRow[], viewer).find((d) => d.date === pick.when.localToday)?.entries ?? [])
        : [];
    const trip = summarise(pick.row, viewer, ctx, { bookings, packing });
    // Passport and paperwork nags are for the responsible adult: Today shows a child the countdown and their packing, not admin.
    return { today: ctx.today, trip: isAdultViewer(viewer) ? trip : { ...trip, documentWarnings: [] }, todayEntries };
  }

  function documents(viewer: Viewer): TravelDocumentView[] {
    if (viewer.role === 'display') return [];
    const on = today();
    const known = new Set(app.listMembers().map((m) => m.id));
    return (q.docs.all() as DocRow[])
      .filter((d) => known.has(d.member_id) && (isAdultViewer(viewer) || d.member_id === viewer.memberId))
      .map((d) => toDocument(d, on));
  }

  /* ───────── What the household registry hears ───────── */

  /** What to nudge about, depending on how close the trip is. */
  function tripNudge(row: TripRow, daysUntil: number | null, packing: PackingRow[]): string {
    const where = [row.destination, row.country].filter(Boolean).join(', ');
    const nights = row.start_date && row.end_date ? daysBetween(row.start_date, row.end_date) : 0;
    const length = nights > 0 ? `${nights} ${nights === 1 ? 'night' : 'nights'}` : 'Day trip';
    const toPack = packing.filter((p) => p.packed === 0).length;
    let nudge: string;
    if (daysUntil === null || daysUntil < 0) nudge = '';
    else if (daysUntil <= 1) nudge = toPack ? `${toPack} still to pack — and check in online if you can` : 'Check in online and charge everything';
    else if (daysUntil <= 10) nudge = toPack ? `Time to pack: ${toPack} ${toPack === 1 ? 'thing' : 'things'} still to go` : packing.length ? 'All packed — nice work' : 'Time to start a packing list';
    else nudge = 'Check passports, payments still to make and travel insurance';
    return [where, length, nudge].filter(Boolean).join(' · ');
  }

  function agenda(from: IsoDate, to: IsoDate): AgendaItem[] {
    const on = today();
    const members = new Map(app.listMembers().map((m) => [m.id, m]));
    const out: AgendaItem[] = [];
    const base = { module: 'trips', endDate: null, time: null, memberIds: [] as ID[], hiddenFrom: [] as ID[], notifyKind: 'trip' as const };

    const bookingsByTrip = new Map<ID, BookingRow[]>();
    for (const b of q.allBookings.all() as BookingRow[]) {
      const list = bookingsByTrip.get(b.trip_id);
      if (list) list.push(b);
      else bookingsByTrip.set(b.trip_id, [b]);
    }

    const memberCtx = { members: [...members.values()], memberById: members };
    const trips = q.trips.all() as TripRow[];
    /** Close enough to say how the packing is going. */
    const packingTime = (row: TripRow): boolean => row.start_date !== null && daysBetween(on, row.start_date) >= 0 && daysBetween(on, row.start_date) <= 10;
    const packing = byOwner(q.packingOf.all(JSON.stringify(trips.filter(packingTime).map((r) => r.id))) as PackingRow[], (p) => p.trip_id);
    for (const row of trips) {
      const going = travellers(row, memberCtx).map((m) => m.id);
      // Every named traveller has left the family: keep the trip on the agenda, but remind nobody.
      const nobody = row.everyone !== 1 && going.length === 0;
      const over = row.status === 'done' || (row.end_date !== null && row.end_date < on);
      if (row.start_date && row.end_date && row.status !== 'idea') {
        const daysUntil = daysBetween(on, row.start_date);
        out.push({
          ...base,
          id: `trip-${row.id}`,
          date: row.start_date,
          endDate: row.end_date,
          title: row.name,
          detail: tripNudge(row, over ? null : daysUntil, packing(row.id)) || null,
          icon: row.emoji || '🧳',
          url: `/trips/${row.id}`,
          memberIds: row.everyone === 1 ? [] : going,
          adultOnly: false,
          remindDaysBefore: nobody ? [] : [30, 7, 1],
          eventId: row.calendar_event_id,
        });
      }
      if (over) continue;
      for (const b of bookingsByTrip.get(row.id) ?? []) {
        const title = bookingTitle(b);
        const balance = balanceOf(b);
        if (b.balance_due && balance > 0) {
          const amount = `£${balance.toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(balance) ? 0 : 2, maximumFractionDigits: 2 })}`;
          if (b.balance_due >= on) {
            out.push({
              ...base,
              id: `balance-${b.id}`,
              date: b.balance_due,
              title: `Pay the balance: ${title}`,
              detail: `${amount} still to pay · ${row.name}`,
              icon: '💷',
              url: `/trips/${row.id}/bookings`,
              adultOnly: true,
              remindDaysBefore: [14, 3, 0],
            });
          } else {
            // Overdue and still unpaid: stay on the agenda, with a reminder on the day it became
            // overdue and every week after (the item sits on the next of those days).
            const overdueFrom = addDays(b.balance_due, 1);
            const weeks = Math.max(0, Math.ceil(daysBetween(overdueFrom, on) / 7));
            out.push({
              ...base,
              id: `balance-overdue-${b.id}`,
              date: addDays(overdueFrom, weeks * 7),
              title: `${title}: balance overdue`,
              detail: `${amount} was due on ${longDate(b.balance_due)} · ${row.name}`,
              icon: '💷',
              url: `/trips/${row.id}/bookings`,
              adultOnly: true,
              remindDaysBefore: [0],
            });
          }
        }
        if (b.cancel_by) {
          out.push({
            ...base,
            id: `cancel-${b.id}`,
            date: b.cancel_by,
            title: `Last day to cancel: ${title}`,
            detail: `After this you may lose money if plans change · ${row.name}`,
            icon: '⏳',
            url: `/trips/${row.id}/bookings`,
            adultOnly: true,
            remindDaysBefore: [14, 3, 0],
          });
        }
        if (b.type === 'flight' && b.checkin_hours && b.start_date && b.start_time) {
          // Wall-clock arithmetic on the flight's own local date and time: no zone conversion. The
          // time is "local time at the airport"; core still sends the reminder in the morning at home.
          const opens = hoursBefore(b.start_date, b.start_time, b.checkin_hours);
          out.push({
            ...base,
            id: `checkin-${b.id}`,
            date: opens.date,
            time: opens.time,
            title: `Online check-in opens: ${title}`,
            detail: [`Opens ${opens.time} local time at the airport`, b.flight_number, b.reference ? `Ref ${b.reference}` : null, row.name].filter(Boolean).join(' · '),
            icon: '🎫',
            url: `/trips/${row.id}/bookings`,
            adultOnly: true,
            remindDaysBefore: [0],
          });
        }
      }
    }

    // Passports and other documents: adults only, well ahead (renewing takes weeks and many trips need months to spare).
    for (const d of q.docs.all() as DocRow[]) {
      const member = members.get(d.member_id);
      if (!member || !d.expiry_date) continue;
      const type = oneOf(DOCUMENT_TYPES, d.type, 'other');
      const what = `${possessive(member.name)} ${type === 'visa' || type === 'other' ? d.label || DOCUMENT_NAMES[type] : DOCUMENT_NAMES[type]}`;
      const doc = { ...base, icon: type === 'passport' ? '🛂' : '🪪', url: '/trips/documents', adultOnly: true };
      if (type === 'passport') {
        for (const months of PASSPORT_NUDGE_MONTHS) {
          out.push({
            ...doc,
            id: `passport-${d.id}-${months}m`,
            date: addMonths(d.expiry_date, -months),
            title: `${what} expires in ${months} months`,
            detail: `On ${longDate(d.expiry_date)}. Renewing takes a few weeks, and lots of countries want months to spare.`,
            remindDaysBefore: [0],
          });
        }
      }
      out.push({
        ...doc,
        id: `document-${d.id}-expiry`,
        date: d.expiry_date,
        title: `${what} expires`,
        detail: type === 'passport' ? 'It cannot be used for travel after today.' : null,
        remindDaysBefore: type === 'passport' ? [30, 0] : [60, 14],
      });
    }

    return out.filter((item) => (item.endDate ?? item.date) >= from && item.date <= to);
  }

  /**
   * Unpaid balances on booked or planned trips that are not over yet. An overdue balance is due
   * today (Money only counts what is still to come); one with no date falls due when the booking
   * or trip starts, and one with no date at all is not reported (a one-off needs a date).
   */
  function costs(): CostItem[] {
    const on = today();
    const out: CostItem[] = [];
    const trips = (q.trips.all() as TripRow[]).filter((row) => row.status !== 'done' && row.status !== 'idea' && (row.end_date === null || row.end_date >= on));
    const ids = JSON.stringify(trips.map((row) => row.id));
    const bookingsOf = byOwner(q.bookingsOf.all(ids) as BookingRow[], (b) => b.trip_id);
    const spendsOf = byOwner(q.spendsOf.all(ids) as SpendRow[], (s) => s.trip_id);
    const plannedOf = byOwner(q.budgetLinesOf.all(ids) as (PlannedRow & { trip_id: ID })[], (l) => l.trip_id);
    for (const row of trips) {
      const bookings = bookingsOf(row.id);
      for (const b of bookings) {
        const balance = balanceOf(b);
        if (balance <= 0) continue;
        const due = b.balance_due ? (b.balance_due < on ? on : b.balance_due) : (b.start_date ?? row.start_date);
        if (!due) continue;
        out.push({
          id: `booking-${b.id}`,
          module: 'trips',
          label: `${row.name}: ${bookingTitle(b)} balance`,
          category: 'holidays',
          amount: balance,
          frequency: 'one-off',
          nextDue: due,
          endsOn: null,
          url: `/trips/${row.id}/bookings`,
          estimated: false,
          kind: 'committed',
          subject: b.type === 'insurance' ? 'travel-insurance' : null,
        });
      }
      // The rest of the budget — what is set aside beyond the bookings and what has already been spent —
      // is planned spending, due when the trip starts (or now, while it is on). Booking balances are
      // reported above, so they are not counted again here.
      const { totals } = budgetLines(row, bookings, spendsOf(row.id), plannedOf(row.id));
      const due = row.start_date ? (row.start_date < on ? on : row.start_date) : null;
      if (totals.remaining > 0 && due) {
        out.push({
          id: `budget-${row.id}`,
          module: 'trips',
          label: `${row.name}: spending money and the rest of the budget`,
          category: 'holidays',
          amount: totals.remaining,
          frequency: 'one-off',
          nextDue: due,
          endsOn: null,
          url: `/trips/${row.id}/budget`,
          estimated: false,
          kind: 'planned',
        });
      }
    }
    return out.sort((a, b) => (a.nextDue ?? '9999').localeCompare(b.nextDue ?? '9999') || a.label.localeCompare(b.label));
  }

  /**
   * Passport problems on trips in the next year, for the warning job: one line per traveller
   * whose passport would very likely be refused, with a key that repeats monthly, then weekly
   * in the last eight weeks, until it is sorted.
   */
  function documentProblems(): { tripId: ID; tripName: string; check: TripDocumentCheck; dedupeKey: string }[] {
    const ctx = context();
    const out: { tripId: ID; tripName: string; check: TripDocumentCheck; dedupeKey: string }[] = [];
    for (const row of q.trips.all() as TripRow[]) {
      const when = timing(row, ctx.today, ctx.now);
      if ((when.phase !== 'upcoming' && when.phase !== 'now') || (when.daysUntil ?? 0) > 365) continue;
      const days = when.daysUntil ?? 0;
      const bucket = days > 56 ? `m${ctx.today.slice(0, 7)}` : `w${Math.floor(days / 7)}`;
      for (const check of documentReport(row, q.bookings.all(row.id) as BookingRow[], ctx, HOUSEHOLD).checks) {
        if (check.level !== 'problem') continue;
        out.push({ tripId: row.id, tripName: row.name, check, dedupeKey: `trips:document:${row.id}:${check.memberId}:${check.type}:${bucket}` });
      }
    }
    return out;
  }

  /**
   * Someone has left the family: take them off every trip, booking and idea. A trip that named
   * only people who have now gone is left with nobody named — never turned into "everyone".
   */
  const tripMembers = db.prepare('SELECT id, member_ids FROM trips');
  const setTripMembers = db.prepare('UPDATE trips SET member_ids = ? WHERE id = ?');
  const bookingMembers = db.prepare('SELECT id, member_ids FROM trips_bookings');
  const setBookingMembers = db.prepare('UPDATE trips_bookings SET member_ids = ? WHERE id = ?');
  const ideaHearts = db.prepare('SELECT id, hearts FROM trips_ideas');
  const setIdeaHearts = db.prepare('UPDATE trips_ideas SET hearts = ? WHERE id = ?');
  function forgetMembers(): boolean {
    const known = new Set(app.listMembers().map((m) => m.id));
    let changed = false;
    const sweep = (rows: { id: string; list: string }[], save: (list: string, id: string) => void) => {
      for (const r of rows) {
        const before = ids(r.list);
        const after = before.filter((id) => known.has(id));
        if (after.length !== before.length) {
          save(JSON.stringify(after), r.id);
          changed = true;
        }
      }
    };
    db.transaction(() => {
      sweep((tripMembers.all() as { id: string; member_ids: string }[]).map((r) => ({ id: r.id, list: r.member_ids })), (l, id) => setTripMembers.run(l, id));
      sweep((bookingMembers.all() as { id: string; member_ids: string }[]).map((r) => ({ id: r.id, list: r.member_ids })), (l, id) => setBookingMembers.run(l, id));
      sweep((ideaHearts.all() as { id: string; hearts: string }[]).map((r) => ({ id: r.id, list: r.hearts })), (l, id) => setIdeaHearts.run(l, id));
    })();
    return changed;
  }

  const dropEventLink = db.prepare('UPDATE trips SET calendar_event_id = NULL WHERE calendar_event_id = ?');
  /** The calendar event has gone: forget it. Returns whether any trip was linked to it. */
  const forgetEvent = (eventId: ID): boolean => dropEventLink.run(eventId).changes > 0;

  return {
    q,
    today,
    tripToday,
    liveEventId,
    forgetMembers,
    forgetEvent,
    tripRow,
    bookingRow,
    planRow,
    ideaRow,
    packingRow,
    docRow,
    spendRow,
    toBooking,
    toPlanItem,
    toIdea,
    toPackingItem,
    toDocument,
    toSpend,
    summaries,
    detail,
    next,
    documents,
    travellerProfiles,
    budgetView,
    agenda,
    costs,
    documentProblems,
  };
}
