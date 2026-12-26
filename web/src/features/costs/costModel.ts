/** The form model for a shared cost (a group booking on an event, or a split trip booking), and its API conversions. */
import type { BookingShare, CostSplit, CostSplitInput, GroupBooking, GroupBookingInput, Guest, ID, Member } from '@homewick/shared';
import { customGap, equalShares, parsePounds, toPence, toPounds } from './split';

/** Someone who could be in the split. `key` is "m:<member id>" or "g:<guest id>". */
export interface PersonRef {
  key: string;
  memberId: ID | null;
  guestId: ID | null;
  name: string;
}

export const memberKey = (id: ID) => `m:${id}`;
export const guestKey = (id: ID) => `g:${id}`;
export const memberRef = (m: Pick<Member, 'id' | 'name'>): PersonRef => ({ key: memberKey(m.id), memberId: m.id, guestId: null, name: m.name });
export const guestRef = (g: Pick<Guest, 'id' | 'name'>): PersonRef => ({ key: guestKey(g.id), memberId: null, guestId: g.id, name: g.name });

export interface CostRow extends PersonRef {
  /** Typed amount in pounds (used by "custom"). */
  amount: string;
  paid: boolean;
  /** Added by hand, so it stays when the list of who is going changes. */
  manual: boolean;
}

export interface CostDraft {
  on: boolean;
  /** Typed total in pounds. Trip bookings leave this empty: they use the booking's cost. */
  total: string;
  split: 'equal' | 'custom';
  rows: CostRow[];
  /** People taken off by hand, so they are not added back while they are still "going". */
  removed: string[];
  bookedBy: ID | null;
  dueBy: string;
  /** Read back from a saved split and not yet matched against who is going. */
  asSaved?: boolean;
}

export const emptyCost = (): CostDraft => ({ on: false, total: '', split: 'equal', rows: [], removed: [], bookedBy: null, dueBy: '' });

const amountText = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2));

function rowFromShare(s: BookingShare, i: number): CostRow {
  // A removed guest's share stays as history: it has no id any more, only the name it was saved with.
  const ref = s.memberId
    ? { key: memberKey(s.memberId), memberId: s.memberId, guestId: null }
    : s.guestId
      ? { key: guestKey(s.guestId), memberId: null, guestId: s.guestId }
      : { key: `h:${i}:${s.name}`, memberId: null, guestId: null };
  return { ...ref, name: s.name, amount: amountText(s.amount), paid: s.paid, manual: true };
}

/** Who a share is, as the API takes it: a member, a guest, or (for a removed guest's kept share) just the name. */
const whoInput = (r: { memberId: ID | null; guestId: ID | null; name: string }) =>
  r.memberId ? { memberId: r.memberId } : r.guestId ? { guestId: r.guestId } : { name: r.name };

export function costDraftFrom(c: (CostSplit & { total?: number; bookedBy?: ID | null }) | null): CostDraft {
  if (!c) return emptyCost();
  return {
    on: true,
    total: c.total !== undefined ? amountText(c.total) : '',
    split: c.split,
    rows: c.shares.map(rowFromShare),
    removed: [],
    bookedBy: c.bookedBy ?? null,
    dueBy: c.dueBy ?? '',
    asSaved: true,
  };
}

/**
 * Bring the people in the split in line with who is going: newcomers are added, people who stopped going are dropped
 * (unless they were added by hand), and people taken off by hand stay off. Keeps what was typed for everyone else.
 *
 * The first time for a saved split changes nobody's share or place: whoever is going without one was taken off, and
 * whoever has one without going was added by hand. Call it then only with the whole list of who is going.
 */
export function syncRows(d: CostDraft, going: PersonRef[]): CostDraft {
  const goingKeys = new Set(going.map((p) => p.key));
  if (d.asSaved) {
    const has = new Set(d.rows.map((r) => r.key));
    return { ...d, asSaved: false, rows: d.rows.map((r) => ({ ...r, manual: !goingKeys.has(r.key) })), removed: going.filter((p) => !has.has(p.key)).map((p) => p.key) };
  }
  const byKey = new Map(d.rows.map((r) => [r.key, r]));
  const removed = d.removed.filter((k) => goingKeys.has(k));
  const rows: CostRow[] = [];
  for (const p of going) {
    if (removed.includes(p.key)) continue;
    const had = byKey.get(p.key);
    rows.push(had ? { ...had, name: p.name } : { ...p, amount: '', paid: false, manual: false });
  }
  for (const r of d.rows) if (!goingKeys.has(r.key) && r.manual) rows.push(r);
  const same = rows.length === d.rows.length && rows.every((r, i) => r === d.rows[i] || (r.key === d.rows[i].key && r.name === d.rows[i].name)) && removed.length === d.removed.length;
  return same ? d : { ...d, rows, removed };
}

export function addPerson(d: CostDraft, p: PersonRef): CostDraft {
  if (d.rows.some((r) => r.key === p.key)) return d;
  return { ...d, rows: [...d.rows, { ...p, amount: '', paid: false, manual: true }], removed: d.removed.filter((k) => k !== p.key) };
}

export function removePerson(d: CostDraft, key: string): CostDraft {
  return { ...d, rows: d.rows.filter((r) => r.key !== key), removed: d.removed.includes(key) ? d.removed : [...d.removed, key] };
}

/** What each row comes to, in pence: the equal division, or what was typed. */
export function rowAmounts(d: CostDraft, totalPence: number): number[] {
  if (d.split === 'equal') return equalShares(totalPence, d.rows.length);
  return d.rows.map((r) => {
    const n = parsePounds(r.amount);
    return n === null || Number.isNaN(n) ? 0 : toPence(n);
  });
}

export interface CostCheck {
  /** Total in pence, or null when it is not a usable amount. */
  totalPence: number | null;
  totalError: string | null;
  peopleError: string | null;
  /** Custom only: pence still to share (negative: too much). */
  gap: number | null;
  /** First thing wrong, in words, or null when it can be saved. */
  problem: string | null;
}

export function checkCost(d: CostDraft, totalText: string): CostCheck {
  const t = parsePounds(totalText);
  const totalPence = t === null || Number.isNaN(t) || t < 0.01 || t > 1_000_000 ? null : toPence(t);
  const totalError = totalPence === null ? (t === null ? 'Add the total cost' : 'Use an amount like 480 or 480.50') : null;
  const peopleError = d.rows.length === 0 ? 'Add at least one person' : d.rows.length > 50 ? 'That is too many people (50 at most)' : null;
  let gap: number | null = null;
  let problem = totalError ?? peopleError;
  if (d.split === 'custom' && totalPence !== null) {
    const bad = d.rows.find((r) => Number.isNaN(parsePounds(r.amount) ?? 0));
    gap = customGap(totalPence, rowAmounts(d, totalPence));
    if (!problem && bad) problem = `Check the amount for ${bad.name}`;
    if (!problem && gap !== 0) problem = gap > 0 ? 'The amounts do not add up to the total yet' : 'The amounts add up to more than the total';
  }
  return { totalPence, totalError, peopleError, gap, problem };
}

function sharesInput(d: CostDraft): CostSplitInput['shares'] {
  return d.rows.map((r) => {
    const n = parsePounds(r.amount);
    return {
      ...whoInput(r),
      ...(d.split === 'custom' ? { amount: n === null || Number.isNaN(n) ? 0 : toPounds(toPence(n)) } : {}),
      paid: r.paid,
    };
  });
}

/** For a trip booking: the split of its cost. */
export function costSplitInput(d: CostDraft): CostSplitInput {
  return { split: d.split, shares: sharesInput(d), dueBy: d.dueBy || null };
}

/** For an event: the group booking (the total as typed). */
export function groupBookingInput(d: CostDraft): GroupBookingInput {
  const t = parsePounds(d.total);
  return { ...costSplitInput(d), total: t === null || Number.isNaN(t) ? 0 : toPounds(toPence(t)), bookedBy: d.bookedBy };
}

/** A saved booking as the body to send back with one paid tick changed. */
export function bookingWithPaid(b: GroupBooking, share: number, paid: boolean): GroupBookingInput {
  return { ...splitWithPaid(b, share, paid), total: b.total, bookedBy: b.bookedBy };
}

/** Only the ticked share says whether it is paid: the server keeps the others' answers, newer than this screen's or not. */
export function splitWithPaid(c: CostSplit, share: number, paid: boolean): CostSplitInput {
  return {
    split: c.split,
    dueBy: c.dueBy,
    shares: c.shares.map((s, i) => ({ ...whoInput(s), amount: s.amount, ...(i === share ? { paid } : {}) })),
  };
}
