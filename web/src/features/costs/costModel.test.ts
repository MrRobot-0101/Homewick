import { describe, expect, it } from 'vitest';
import type { GroupBooking } from '@homewick/shared';
import { addPerson, bookingWithPaid, checkCost, costDraftFrom, emptyCost, groupBookingInput, removePerson, rowAmounts, syncRows, type PersonRef } from './costModel';

const mum: PersonRef = { key: 'm:mum', memberId: 'mum', guestId: null, name: 'Mum' };
const sam: PersonRef = { key: 'm:sam', memberId: 'sam', guestId: null, name: 'Sam' };
const nan: PersonRef = { key: 'g:nan', memberId: null, guestId: 'nan', name: 'Nan' };

const on = (people: PersonRef[], patch = {}) => syncRows({ ...emptyCost(), on: true, total: '100', ...patch }, people);

describe('syncRows', () => {
  it('starts with everyone going', () => {
    expect(on([mum, sam, nan]).rows.map((r) => r.key)).toEqual(['m:mum', 'm:sam', 'g:nan']);
  });
  it('keeps what was typed and follows who is going', () => {
    let d = on([mum, sam]);
    d = { ...d, rows: d.rows.map((r) => (r.key === 'm:mum' ? { ...r, amount: '40', paid: true } : r)) };
    d = syncRows(d, [mum, nan]);
    expect(d.rows.map((r) => r.key)).toEqual(['m:mum', 'g:nan']);
    expect(d.rows[0]).toMatchObject({ amount: '40', paid: true });
  });
  it('does not add back someone taken off, until they stop going', () => {
    let d = removePerson(on([mum, sam]), 'm:sam');
    expect(syncRows(d, [mum, sam]).rows.map((r) => r.key)).toEqual(['m:mum']);
    d = syncRows(d, [mum]);
    expect(d.removed).toEqual([]);
  });
  it('keeps people added by hand', () => {
    const d = addPerson(on([mum]), nan);
    expect(syncRows(d, [mum, sam]).rows.map((r) => r.key)).toEqual(['m:mum', 'm:sam', 'g:nan']);
  });
});

describe('a saved split opened again', () => {
  const share = (memberId: string, name: string, paid = false) => ({ memberId, guestId: null, name, amount: 50, paid, paidAt: null });
  const saved = (shares: ReturnType<typeof share>[]) => costDraftFrom({ split: 'equal', dueBy: null, shares, paidTotal: 0, outstanding: 100 });

  it('does not put back someone who was taken off', () => {
    const d = syncRows(saved([share('mum', 'Mum', true), share('sam', 'Sam')]), [mum, sam, nan]);
    expect(d.rows.map((r) => [r.key, r.amount, r.paid])).toEqual([['m:mum', '50', true], ['m:sam', '50', false]]);
    expect(syncRows(d, [mum, sam, nan])).toBe(d);
    // Taken out of who is going and put back in: a share again.
    expect(syncRows(syncRows(d, [mum, sam]), [mum, sam, nan]).rows.map((r) => r.key)).toEqual(['m:mum', 'm:sam', 'g:nan']);
  });
  it('keeps the order it was saved in, so the odd penny stays where it was', () => {
    const d = syncRows(saved([share('sam', 'Sam'), share('mum', 'Mum')]), [mum, sam]);
    expect(d.rows.map((r) => r.key)).toEqual(['m:sam', 'm:mum']);
  });
  it('drops someone who stops going, and keeps someone who had a share without going', () => {
    const d = syncRows(saved([share('mum', 'Mum'), share('sam', 'Sam'), share('dad', 'Dad')]), [mum, sam]);
    expect(syncRows(d, [mum]).rows.map((r) => r.key)).toEqual(['m:mum', 'm:dad']);
  });
});

describe('checkCost', () => {
  it('wants a total and a person', () => {
    expect(checkCost(on([mum]), '').problem).toBe('Add the total cost');
    expect(checkCost(on([]), '50').problem).toBe('Add at least one person');
    expect(checkCost(on([mum, sam]), '50').problem).toBeNull();
  });
  it('blocks a custom split that does not add up', () => {
    let d = on([mum, sam], { split: 'custom' });
    d = { ...d, rows: d.rows.map((r, i) => ({ ...r, amount: i === 0 ? '60' : '30' })) };
    const c = checkCost(d, '100');
    expect(c.gap).toBe(1000);
    expect(c.problem).toMatch(/do not add up/);
    d = { ...d, rows: d.rows.map((r, i) => ({ ...r, amount: i === 0 ? '60' : '45' })) };
    expect(checkCost(d, '100').gap).toBe(-500);
    d = { ...d, rows: d.rows.map((r, i) => ({ ...r, amount: i === 0 ? '60' : '40' })) };
    expect(checkCost(d, '100').problem).toBeNull();
  });
  it('previews equal amounts with pennies to the first', () => {
    expect(rowAmounts(on([mum, sam, nan]), 10000)).toEqual([3334, 3333, 3333]);
  });
});

describe('API conversions', () => {
  it('builds a group booking input', () => {
    const d = { ...on([mum, nan]), total: '480.5', bookedBy: 'mum', dueBy: '2027-03-01' };
    expect(groupBookingInput(d)).toEqual({
      split: 'equal',
      shares: [
        { memberId: 'mum', paid: false },
        { guestId: 'nan', paid: false },
      ],
      dueBy: '2027-03-01',
      total: 480.5,
      bookedBy: 'mum',
    });
  });
  it('sends amounts for custom', () => {
    const d = on([mum], { split: 'custom' });
    d.rows[0].amount = '100';
    expect(groupBookingInput(d).shares[0]).toEqual({ memberId: 'mum', amount: 100, paid: false });
  });
  it('reads a saved booking back and ticks one share', () => {
    const b: GroupBooking = {
      total: 100,
      bookedBy: 'mum',
      split: 'equal',
      dueBy: null,
      paidTotal: 0,
      outstanding: 100,
      shares: [
        { memberId: 'mum', guestId: null, name: 'Mum', amount: 50, paid: false, paidAt: null },
        { memberId: null, guestId: 'nan', name: 'Nan', amount: 50, paid: false, paidAt: null },
      ],
    };
    const d = costDraftFrom(b);
    expect(d).toMatchObject({ on: true, total: '100', bookedBy: 'mum' });
    expect(d.rows.map((r) => r.amount)).toEqual(['50', '50']);
    expect(bookingWithPaid(b, 1, true)?.shares[1]).toEqual({ guestId: 'nan', amount: 50, paid: true });
    // The other shares say nothing about being paid, so a tick made elsewhere meanwhile is kept by the server.
    expect(bookingWithPaid({ ...b, shares: [...b.shares, { memberId: null, guestId: null, name: 'Old', amount: 0, paid: false, paidAt: null }] }, 0, true).shares[2]).toEqual({ name: 'Old', amount: 0 });
    expect(bookingWithPaid(b, 1, false).shares).toEqual([{ memberId: 'mum', amount: 50 }, { guestId: 'nan', amount: 50, paid: false }]);
  });
});

describe('a removed guest’s kept share', () => {
  it('round-trips by name, and a paid tick can still be changed', async () => {
    const { costDraftFrom, groupBookingInput, bookingWithPaid } = await import('./costModel');
    const booking = {
      total: 90, bookedBy: null, split: 'custom' as const, dueBy: null, paidTotal: 30, outstanding: 60,
      shares: [
        { memberId: 'm1', guestId: null, name: 'Sarah', amount: 30, paid: true, paidAt: '2026-12-01T10:00:00.000Z' },
        { memberId: null, guestId: null, name: 'Old friend', amount: 60, paid: false, paidAt: null },
      ],
    };
    const d = costDraftFrom(booking);
    expect(d.rows.map((r) => r.name)).toEqual(['Sarah', 'Old friend']);
    expect(groupBookingInput(d).shares[1]).toEqual({ name: 'Old friend', amount: 60, paid: false });
    expect(bookingWithPaid(booking, 1, true).shares[1]).toEqual({ name: 'Old friend', amount: 60, paid: true });
  });
});
