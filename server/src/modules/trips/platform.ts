/**
 * Trips and the household platform: the activity log, "Recently deleted" and household search.
 *
 * - Activity lines never carry money, booking references, contact details or passport facts.
 * - A deleted trip keeps everything that belonged to it (bookings, plan, ideas, packing, budget, spends) in
 *   one snapshot; putting it back re-creates exactly those rows, with the same ids, so nothing is counted
 *   twice. Its calendar event went when it was deleted and is not re-made: the family adds it again if wanted.
 * - Files stay while a trip or booking is in "Recently deleted" and go only when it is purged.
 *
 * Every call is made with `?.`, so the module works with or without the platform services.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ID, SearchHit, SessionRole, Visibility } from '@homewick/shared';
import type { Actor } from '../../core/types.js';
import { whoDid } from '../../core/platform/names.js';
import { badRequest, forbidden, httpError } from '../../core/util.js';
import { loadShares, replaceShares, type ShareRow } from '../guests/shares.js';
import { BOOKING_META, BOOKING_TYPES, TRIP_IDEAS_MAX, bookingTitle, ids, type BookingRow, type IdeaRow, type PackingRow, type PlanRow, type SpendRow, type TripRow, type TripsStore } from './store.js';

export interface TripSnapshot {
  trip: TripRow;
  bookings: BookingRow[];
  plan: PlanRow[];
  ideas: IdeaRow[];
  packing: PackingRow[];
  budget: { trip_id: string; category: string; amount: number }[];
  spends: SpendRow[];
  /** Each booking's split cost, by booking id. */
  shares?: Record<ID, ShareRow[]>;
}
export interface BookingSnapshot {
  booking: BookingRow;
  tripName: string;
  /** Who was to pay what, so putting the booking back puts the split back. */
  shares?: ShareRow[];
}
export interface IdeaSnapshot {
  idea: IdeaRow;
  /** Plan items that had been made from the idea (their link is restored if they are still there). */
  planItemIds: ID[];
  tripName: string;
}

const isAdult = (role: SessionRole) => role === 'admin' || role === 'adult';

/** Refuses another idea on a trip that holds as many as it can, whether it is new or put back. */
export function checkIdeaRoom(db: FastifyInstance['db'], tripId: ID): void {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM trips_ideas WHERE trip_id = ?').get(tripId) as { n: number };
  if (n >= TRIP_IDEAS_MAX) throw badRequest(`This trip has all the ideas it can hold (${TRIP_IDEAS_MAX}). Remove one to add another.`);
}

/** Record a line in the household activity log (a no-op without the platform). `summary` follows the person's name: "added the trip …". */
export function tripsActivity(
  app: FastifyInstance,
  actor: Actor,
  entry: { action: string; recordType: string; recordId: ID | null; summary: string; changes?: { field: string; from: string | null; to: string | null }[]; url?: string | null } & Visibility,
): void {
  try {
    app.services.activity?.record({ module: 'trips', actor, ...entry, summary: `${whoDid(app, actor)} ${entry.summary}` });
  } catch (err) {
    app.log.warn({ err }, 'trips: could not write to the activity log');
  }
}

/** Hand a deleted record to "Recently deleted". Returns false when there is no such service (the caller then tidies files itself). */
export function trashPut(app: FastifyInstance, req: FastifyRequest, item: { recordType: string; recordId: ID; title: string; snapshot: unknown; childrenMayRestore?: boolean } & Visibility): boolean {
  const trash = app.services.trash;
  if (!trash) return false;
  try {
    trash.put({ ...item, actor: req });
    return true;
  } catch (err) {
    app.log.error({ err }, 'trips: could not keep a deleted record');
    return false;
  }
}

export function snapshotTrip(app: FastifyInstance, store: TripsStore, row: TripRow): TripSnapshot {
  const { q } = store;
  const bookings = q.bookings.all(row.id) as BookingRow[];
  return {
    trip: { ...row, calendar_event_id: null },
    bookings,
    shares: Object.fromEntries(bookings.filter((b) => b.split_kind).map((b) => [b.id, loadShares(app.db, { tripBooking: b.id })])),
    plan: q.plan.all(row.id) as PlanRow[],
    ideas: q.ideas.all(row.id) as IdeaRow[],
    packing: q.packing.all(row.id) as PackingRow[],
    budget: app.db.prepare('SELECT trip_id, category, amount FROM trips_budget_lines WHERE trip_id = ?').all(row.id) as TripSnapshot['budget'],
    spends: q.spends.all(row.id) as SpendRow[],
  };
}

/**
 * Register "Recently deleted" handlers and the search provider. Called from register(); tests call it
 * again after putting stand-in platform services on the app.
 */
export function registerTripsPlatform(app: FastifyInstance, store: TripsStore): void {
  const db = app.db;
  const { q } = store;

  /** Columns a table really has, so a snapshot can only ever write those. */
  const columns = new Map<string, Set<string>>();
  const columnsOf = (table: string): Set<string> => {
    let set = columns.get(table);
    if (!set) {
      set = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
      columns.set(table, set);
    }
    return set;
  };
  const insert = (table: string, row: object): void => {
    const known = columnsOf(table);
    const cols = Object.keys(row).filter((c) => known.has(c));
    db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`).run(Object.fromEntries(cols.map((c) => [c, (row as Record<string, unknown>)[c]])));
  };

  const members = () => new Set(app.listMembers().map((m) => m.id));
  const keep = (known: Set<ID>, id: ID | null): ID | null => (id && known.has(id) ? id : null);
  const keepList = (known: Set<ID>, list: string): string => JSON.stringify(ids(list).filter((id) => known.has(id)));
  const tripExists = (id: ID): boolean => q.trip.get(id) !== undefined;
  const changed = () => {
    app.bus.publish('trips');
    app.bus.publish('agenda');
  };

  const trash = app.services.trash;
  trash?.handler('trips.trip', {
    module: 'trips',
    restore(snapshot, by) {
      const s = snapshot as TripSnapshot;
      if (!s?.trip?.id) throw httpError(400, 'validation', 'That trip cannot be put back');
      if (!isAdult(by.role)) throw forbidden('Ask a grown-up to put a trip back');
      if (tripExists(s.trip.id)) throw httpError(409, 'conflict', 'That trip is already back');
      const known = members();
      db.transaction(() => {
        insert('trips', { ...s.trip, calendar_event_id: null, member_ids: keepList(known, s.trip.member_ids), created_by: keep(known, s.trip.created_by) });
        for (const b of s.bookings ?? []) {
          insert('trips_bookings', { ...b, member_ids: keepList(known, b.member_ids) });
          if (b.split_kind && s.shares?.[b.id]) replaceShares(db, { tripBooking: b.id }, s.shares[b.id]!);
        }
        for (const p of s.plan ?? []) insert('trips_plan_items', { ...p, created_by: keep(known, p.created_by) });
        for (const i of s.ideas ?? []) insert('trips_ideas', { ...i, hearts: keepList(known, i.hearts), created_by: keep(known, i.created_by) });
        // A personal packing list of someone who has since left the family stays gone.
        for (const p of s.packing ?? []) {
          if (p.member_id && !known.has(p.member_id)) continue;
          insert('trips_packing', { ...p, packed_by: keep(known, p.packed_by), created_by: keep(known, p.created_by) });
        }
        for (const l of s.budget ?? []) insert('trips_budget_lines', l);
        for (const sp of s.spends ?? []) insert('trips_spends', { ...sp, paid_by: keep(known, sp.paid_by), created_by: keep(known, sp.created_by) });
      })();
      changed();
    },
    purge(snapshot) {
      const s = snapshot as TripSnapshot;
      if (!s?.trip?.id) return;
      app.services.attachments?.removeFor('trips.trip', s.trip.id);
      for (const b of s.bookings ?? []) app.services.attachments?.removeFor('trips.booking', b.id);
    },
  });

  trash?.handler('trips.booking', {
    module: 'trips',
    restore(snapshot, by) {
      const s = snapshot as BookingSnapshot;
      if (!s?.booking?.id) throw httpError(400, 'validation', 'That booking cannot be put back');
      if (!isAdult(by.role)) throw forbidden('Ask a grown-up to put a booking back');
      if (!tripExists(s.booking.trip_id)) throw httpError(409, 'conflict', `Put the trip “${s.tripName}” back first`);
      if (q.booking.get(s.booking.id, s.booking.trip_id)) throw httpError(409, 'conflict', 'That booking is already back');
      db.transaction(() => {
        insert('trips_bookings', { ...s.booking, member_ids: keepList(members(), s.booking.member_ids) });
        if (s.booking.split_kind && s.shares) replaceShares(db, { tripBooking: s.booking.id }, s.shares);
      })();
      changed();
    },
    purge(snapshot) {
      const s = snapshot as BookingSnapshot;
      if (s?.booking?.id) app.services.attachments?.removeFor('trips.booking', s.booking.id);
    },
  });

  trash?.handler('trips.idea', {
    module: 'trips',
    restore(snapshot, by) {
      const s = snapshot as IdeaSnapshot;
      if (!s?.idea?.id) throw httpError(400, 'validation', 'That idea cannot be put back');
      // Children may put back an idea they added themselves; grown-ups any.
      if (!isAdult(by.role) && (!by.memberId || s.idea.created_by !== by.memberId)) throw forbidden('You can only put back ideas you added');
      if (!tripExists(s.idea.trip_id)) throw httpError(409, 'conflict', `Put the trip “${s.tripName}” back first`);
      if (q.idea.get(s.idea.id, s.idea.trip_id)) throw httpError(409, 'conflict', 'That idea is already back');
      checkIdeaRoom(db, s.idea.trip_id);
      const known = members();
      db.transaction(() => {
        insert('trips_ideas', { ...s.idea, hearts: keepList(known, s.idea.hearts), created_by: keep(known, s.idea.created_by) });
        const relink = db.prepare('UPDATE trips_plan_items SET idea_id = ? WHERE id = ? AND trip_id = ? AND idea_id IS NULL');
        for (const planId of s.planItemIds ?? []) relink.run(s.idea.id, planId, s.idea.trip_id);
      })();
      app.bus.publish('trips');
    },
  });

  /* ───────── Search: trips, bookings (never a price or a reference), ideas ───────── */

  app.services.search?.provider('trips', (text, viewer) => {
    const needle = text.trim().toLowerCase();
    if (needle.length < 2) return [];
    const has = (...fields: (string | null | undefined)[]) => fields.some((f) => typeof f === 'string' && f.toLowerCase().includes(needle));
    const trips = q.trips.all() as TripRow[];
    const byId = new Map(trips.map((t) => [t.id, t]));
    const hits: SearchHit[] = [];
    for (const t of trips) {
      if (!has(t.name, t.destination, t.country)) continue;
      hits.push({
        module: 'trips',
        type: 'trip',
        id: t.id,
        title: t.name,
        subtitle: [t.destination, t.country].filter(Boolean).join(', ') || null,
        url: `/trips/${t.id}`,
        date: t.start_date,
      });
    }
    for (const b of q.allBookings.all() as BookingRow[]) {
      const trip = byId.get(b.trip_id);
      if (!trip) continue;
      const title = bookingTitle(b);
      // Searching by booking reference is for grown-ups (a display never sees references).
      const adult = isAdult(viewer.role);
      if (!has(title, b.provider, b.flight_number, adult ? b.reference : null)) continue;
      const type = (BOOKING_TYPES as readonly string[]).includes(b.type) ? (b.type as (typeof BOOKING_TYPES)[number]) : 'other';
      hits.push({ module: 'trips', type: 'booking', id: b.id, title, subtitle: `${BOOKING_META[type].label} · ${trip.name}`, url: `/trips/${trip.id}/bookings`, date: b.start_date });
    }
    for (const t of trips) {
      for (const i of q.ideas.all(t.id) as IdeaRow[]) {
        if (!has(i.title)) continue;
        hits.push({ module: 'trips', type: 'idea', id: i.id, title: i.title, subtitle: `Idea for ${t.name}`, url: `/trips/${t.id}/ideas`, date: null });
      }
    }
    return hits.slice(0, 30);
  });
}
