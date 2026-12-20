/**
 * Guests: people who aren't in the household but come along to things (grandparents, friends). A name only.
 * They are saved once and can then be put on events and into shared costs on events and trip bookings.
 *
 * This module also owns the `cost_shares` table (who pays what), used by the calendar and trips; see shares.ts.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Guest } from '@homewick/shared';
import type { HomewickModule, Migration } from '../../core/types.js';
import { forbidden, httpError, newId, notFound, nowIso, parse } from '../../core/util.js';

export const guestMigrations: Migration[] = [
  {
    id: 'guests-001-init',
    sql: `
      CREATE TABLE guests (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX guests_by_name ON guests (name COLLATE NOCASE);

      -- One person's part of a shared cost, for a calendar event's group booking or a trip booking. Amounts in pence.
      -- A removed member or guest leaves the share behind as history: the id goes, the name stays.
      CREATE TABLE cost_shares (
        id TEXT PRIMARY KEY,
        event_id TEXT REFERENCES calendar_events(id) ON DELETE CASCADE,
        trip_booking_id TEXT REFERENCES trips_bookings(id) ON DELETE CASCADE,
        position INTEGER NOT NULL DEFAULT 0,
        member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
        guest_id TEXT REFERENCES guests(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        amount_pence INTEGER NOT NULL,
        paid INTEGER NOT NULL DEFAULT 0,
        paid_at TEXT,
        CHECK ((event_id IS NULL) <> (trip_booking_id IS NULL))
      );
      CREATE INDEX cost_shares_by_event ON cost_shares (event_id, position);
      CREATE INDEX cost_shares_by_trip_booking ON cost_shares (trip_booking_id, position);
      CREATE INDEX cost_shares_by_member ON cost_shares (member_id);
      CREATE INDEX cost_shares_by_guest ON cost_shares (guest_id);
    `,
  },
];

interface GuestRow {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
}
const toGuest = (r: GuestRow): Guest => ({ id: r.id, name: r.name, createdAt: r.created_at, updatedAt: r.updated_at });

const guestInput = z.object({ name: z.string().trim().min(1, 'Give the guest a name').max(60, 'Keep the name to 60 characters or fewer') });

const taken = (name: string) => httpError(409, 'conflict', `You already have a guest called “${name}”`);

function registerGuests(app: FastifyInstance): void {
  const db = app.db;
  const list = db.prepare('SELECT * FROM guests ORDER BY name COLLATE NOCASE, id');
  const one = db.prepare('SELECT * FROM guests WHERE id = ?');
  const byName = db.prepare('SELECT id FROM guests WHERE name = ? COLLATE NOCASE');
  const insert = db.prepare('INSERT INTO guests (id, name, created_at, updated_at) VALUES (@id, @name, @created_at, @updated_at)');
  const rename = db.prepare('UPDATE guests SET name = ?, updated_at = ? WHERE id = ?');
  const renameShares = db.prepare('UPDATE cost_shares SET name = ? WHERE guest_id = ? RETURNING event_id, trip_booking_id');
  const remove = db.prepare('DELETE FROM guests WHERE id = ?');
  const usedByEvents = db.prepare('SELECT 1 FROM event_guests WHERE guest_id = ? LIMIT 1');
  const usedByShares = db.prepare('SELECT event_id, trip_booking_id FROM cost_shares WHERE guest_id = ?');

  /** Wall displays never see the names of people outside the household. */
  const notDisplay = (role: string | undefined): void => {
    if (role === 'display') throw forbidden('Wall displays can’t see guests');
  };

  app.get('/api/guests', async (req): Promise<Guest[]> => {
    notDisplay(req.auth?.role);
    return (list.all() as GuestRow[]).map(toGuest);
  });

  app.post('/api/guests', { config: { adult: true } }, async (req): Promise<Guest> => {
    const body = parse(guestInput, req.body);
    if (byName.get(body.name)) throw taken(body.name);
    const now = nowIso();
    const row: GuestRow = { id: newId(), name: body.name, created_at: now, updated_at: now };
    insert.run(row);
    app.bus.publish('guests');
    return toGuest(row);
  });

  app.patch<{ Params: { id: string } }>('/api/guests/:id', { config: { adult: true } }, async (req): Promise<Guest> => {
    const current = one.get(req.params.id) as GuestRow | undefined;
    if (!current) throw notFound('No such guest');
    const body = parse(guestInput.partial(), req.body ?? {});
    const name = body.name ?? current.name;
    const clash = byName.get(name) as { id: string } | undefined;
    if (clash && clash.id !== current.id) throw taken(name);
    const updatedAt = nowIso();
    const renamed = db.transaction(() => {
      rename.run(name, updatedAt, current.id);
      // Their shares carry the name too, so costs already split read with the new one.
      return renameShares.all(name, current.id) as { event_id: string | null; trip_booking_id: string | null }[];
    })();
    app.bus.publish('guests');
    if (renamed.some((s) => s.event_id)) app.bus.publish('events');
    if (renamed.some((s) => s.trip_booking_id)) app.bus.publish('trips');
    return toGuest({ ...current, name, updated_at: updatedAt });
  });

  app.delete<{ Params: { id: string } }>('/api/guests/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const current = one.get(req.params.id) as GuestRow | undefined;
    if (!current) throw notFound('No such guest');
    const onEvents = usedByEvents.get(current.id) !== undefined;
    const shares = usedByShares.all(current.id) as { event_id: string | null; trip_booking_id: string | null }[];
    // Their name stays on any shares as history (guest_id goes NULL by the foreign key) and they come off every event (cascade).
    remove.run(current.id);
    app.bus.publish('guests');
    if (onEvents || shares.some((s) => s.event_id)) app.bus.publish('events');
    if (shares.some((s) => s.trip_booking_id)) app.bus.publish('trips');
    return { ok: true };
  });
}

const mod: HomewickModule = {
  name: 'guests',
  migrations: guestMigrations,
  register(app) {
    registerGuests(app);
  },
};

export default mod;
