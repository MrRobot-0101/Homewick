/**
 * Shared costs: who pays what for a group booking on an event or a booking on a trip.
 *
 * Money is kept in whole pence so shares always add up to the total exactly; the wire format is pounds.
 * Both the calendar and trips modules use this, so the rules (equal split, custom sums, paid ticks) live in one place.
 */
import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import type { BookingShare, CostSplit, CostSplitInput, ID, IsoDate } from '@homewick/shared';
import { z } from 'zod';
import { badRequest, newId } from '../../core/util.js';
import { isValidIsoDate } from '../calendar/time.js';

export const MAX_SHARES = 50;
export const MAX_TOTAL_PENCE = 100_000_000; // £1,000,000

export const toPence = (pounds: number): number => Math.round(pounds * 100);
export const toPounds = (pence: number): number => pence / 100;

/** A share ready to store. */
export interface ShareRow {
  memberId: ID | null;
  guestId: ID | null;
  name: string;
  amountPence: number;
  paid: boolean;
  paidAt: string | null;
}

/** What a stored split looks like before it is shown. */
export interface StoredSplit {
  split: 'equal' | 'custom';
  dueBy: IsoDate | null;
  shares: ShareRow[];
}

export type ShareOwner = { event: ID } | { tripBooking: ID };

const ownerColumn = (o: ShareOwner): { column: 'event_id' | 'trip_booking_id'; id: ID } =>
  'event' in o ? { column: 'event_id', id: o.event } : { column: 'trip_booking_id', id: o.tripBooking };

interface DbShare {
  member_id: string | null;
  guest_id: string | null;
  name: string;
  amount_pence: number;
  paid: number;
  paid_at: string | null;
}

export function loadShares(db: Database.Database, owner: ShareOwner): ShareRow[] {
  const { column, id } = ownerColumn(owner);
  const rows = db.prepare(`SELECT member_id, guest_id, name, amount_pence, paid, paid_at FROM cost_shares WHERE ${column} = ? ORDER BY position, rowid`).all(id) as DbShare[];
  return rows.map((r) => ({ memberId: r.member_id, guestId: r.guest_id, name: r.name, amountPence: r.amount_pence, paid: r.paid === 1, paidAt: r.paid_at }));
}

/**
 * Replace an owner's shares. A person who no longer exists is stored as a name only (so restoring something from
 * Recently deleted never trips over someone who has since left).
 */
export function replaceShares(db: Database.Database, owner: ShareOwner, shares: ShareRow[]): void {
  const { column, id } = ownerColumn(owner);
  db.prepare(`DELETE FROM cost_shares WHERE ${column} = ?`).run(id);
  const insert = db.prepare(
    `INSERT INTO cost_shares (id, ${column}, position, member_id, guest_id, name, amount_pence, paid, paid_at)
     VALUES (@id, @owner, @position, (SELECT id FROM members WHERE id = @member_id), (SELECT id FROM guests WHERE id = @guest_id), @name, @amount_pence, @paid, @paid_at)`,
  );
  shares.forEach((s, position) => {
    insert.run({ id: newId(), owner: id, position, member_id: s.memberId, guest_id: s.guestId, name: s.name, amount_pence: s.amountPence, paid: s.paid ? 1 : 0, paid_at: s.paid ? s.paidAt : null });
  });
}

export function removeShares(db: Database.Database, owner: ShareOwner): void {
  const { column, id } = ownerColumn(owner);
  db.prepare(`DELETE FROM cost_shares WHERE ${column} = ?`).run(id);
}

/** The public shape of a split, with totals worked out. */
export function viewSplit(stored: StoredSplit, totalPence: number): CostSplit {
  const paidPence = stored.shares.reduce((sum, s) => sum + (s.paid ? s.amountPence : 0), 0);
  return {
    split: stored.split,
    shares: stored.shares.map(
      (s): BookingShare => ({ memberId: s.memberId, guestId: s.guestId, name: s.name, amount: toPounds(s.amountPence), paid: s.paid, paidAt: s.paid ? s.paidAt : null }),
    ),
    dueBy: stored.dueBy,
    paidTotal: toPounds(paidPence),
    outstanding: toPounds(Math.max(0, totalPence - paidPence)),
  };
}

/** A public split back into storable rows (used when an event is put back from Recently deleted or copied). */
export function rowsOf(split: Pick<CostSplit, 'shares'>): ShareRow[] {
  return split.shares.map((s) => ({ memberId: s.memberId, guestId: s.guestId, name: s.name, amountPence: toPence(s.amount), paid: s.paid, paidAt: s.paidAt }));
}

/** Divide a total evenly in pence, the leftover pennies going to the first people. £100 between 3 is 33.34, 33.33, 33.33. */
export function divideEvenly(totalPence: number, people: number): number[] {
  const base = Math.floor(totalPence / people);
  const extra = totalPence - base * people;
  return Array.from({ length: people }, (_, i) => base + (i < extra ? 1 : 0));
}

const key = (s: { memberId: ID | null; guestId: ID | null; name?: string }): string => (s.memberId ? `m:${s.memberId}` : s.guestId ? `g:${s.guestId}` : `n:${s.name ?? ''}`);

const poundsText = (pence: number): string => `£${(pence / 100).toFixed(2)}`;

/**
 * Check a requested split and turn it into rows. `previous` is what was stored before, so a share that was already
 * paid keeps its original paid time and a share that doesn't say whether it is paid keeps its old answer.
 */
export function resolveSplit(app: FastifyInstance, input: CostSplitInput, totalPence: number, previous: ShareRow[], now: string): StoredSplit {
  if (!Array.isArray(input.shares) || input.shares.length < 1) throw badRequest('Add at least one person to share the cost between');
  if (input.shares.length > MAX_SHARES) throw badRequest(`The cost can be shared between at most ${MAX_SHARES} people`);
  const members = new Map(app.listMembers().map((m) => [m.id, m.name]));
  const guests = new Map((app.db.prepare('SELECT id, name FROM guests').all() as { id: string; name: string }[]).map((g) => [g.id, g.name]));
  const before = new Map(previous.map((s) => [key(s), s]));

  const seen = new Set<string>();
  const people = input.shares.map((s) => {
    const memberId = s.memberId ?? null;
    const guestId = s.guestId ?? null;
    if (memberId !== null && guestId !== null) throw badRequest('Each share needs one person: a family member or a saved guest');
    let name: string | undefined;
    if (memberId === null && guestId === null) {
      // A removed person's share, kept as history: no id, just the name it had.
      name = typeof s.name === 'string' ? s.name.trim() : '';
      if (name.length < 1 || name.length > 60) throw badRequest('Each share needs one person: a family member or a saved guest');
    } else {
      name = memberId !== null ? members.get(memberId) : guests.get(guestId!);
    }
    if (name === undefined) throw badRequest(memberId !== null ? 'One of the people in the split is not in the family' : 'One of the guests in the split is not in your saved guests');
    const k = key({ memberId, guestId, name });
    if (seen.has(k)) throw badRequest(`${name} is in the split more than once`);
    seen.add(k);
    return { memberId, guestId, name, input: s };
  });

  let amounts: number[];
  if (input.split === 'equal') {
    amounts = divideEvenly(totalPence, people.length);
  } else {
    amounts = people.map((p) => {
      const a = p.input.amount;
      if (typeof a !== 'number' || !Number.isFinite(a) || a < 0 || a > 1_000_000) throw badRequest(`Give ${p.name} an amount between £0 and £1,000,000`);
      return toPence(a);
    });
    const sum = amounts.reduce((x, y) => x + y, 0);
    if (sum !== totalPence) {
      throw badRequest(`The shares add up to ${poundsText(sum)} but the total is ${poundsText(totalPence)}. Adjust them so they match exactly.`);
    }
  }

  const shares = people.map((p, i): ShareRow => {
    const old = before.get(key(p));
    const paid = p.input.paid === undefined ? (old?.paid ?? false) : p.input.paid === true;
    return { memberId: p.memberId, guestId: p.guestId, name: p.name, amountPence: amounts[i]!, paid, paidAt: paid ? (old?.paid && old.paidAt ? old.paidAt : now) : null };
  });
  return { split: input.split, dueBy: input.dueBy ?? null, shares };
}

/** The same people and paid ticks with the amounts divided again (the total changed on an "equal" split). */
export function redivide(stored: StoredSplit, totalPence: number): StoredSplit {
  const amounts = divideEvenly(totalPence, stored.shares.length);
  return { ...stored, shares: stored.shares.map((s, i) => ({ ...s, amountPence: amounts[i]! })) };
}

export const sharesTotal = (shares: ShareRow[]): number => shares.reduce((sum, s) => sum + s.amountPence, 0);

/** The shape of a requested split, shared by events and trip bookings (counts and sums are checked in `resolveSplit`). */
export const costSplitSchema = z.object({
  split: z.enum(['equal', 'custom']),
  shares: z
    .array(
      z.object({
        memberId: z.string().min(1).max(64).nullable().optional(),
        guestId: z.string().min(1).max(64).nullable().optional(),
        name: z.string().max(200).optional(),
        amount: z.number().finite().optional(),
        paid: z.boolean().optional(),
      }),
    )
    .max(200),
  dueBy: z
    .string()
    .refine(isValidIsoDate, 'Use a date like 2027-01-31')
    .nullable()
    .optional(),
});
