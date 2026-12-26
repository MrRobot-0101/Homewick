import { describe, expect, it } from 'vitest';
import type { EventOccurrence, EventPlace, GroupBooking } from '@homewick/shared';
import { draftFromOccurrence, draftToInput, editPayload, newDraft, validateDraft, withAllDay, withStart } from './editorModel';
import { homeWall } from './homeTime';
import { addPerson, syncRows, type PersonRef } from '../costs/costModel';

const place: EventPlace = { name: 'Center Parcs Longleat', address: 'Warminster, BA12 7PU', lat: 51.19, lon: -2.27, source: 'search', osmRef: 'way/1' };
const booking: GroupBooking = {
  total: 480,
  bookedBy: 'mum',
  split: 'equal',
  dueBy: '2027-03-01',
  paidTotal: 120,
  outstanding: 360,
  shares: [
    { memberId: 'mum', guestId: null, name: 'Mum', amount: 240, paid: true, paidAt: null },
    { memberId: null, guestId: 'nan', name: 'Nan', amount: 240, paid: false, paidAt: null },
  ],
};
const occ = (patch: Partial<EventOccurrence> = {}): EventOccurrence => ({
  id: 'e1',
  title: 'Break',
  description: '',
  location: 'Center Parcs Longleat',
  categoryId: null,
  memberIds: ['mum'],
  allDay: true,
  start: '2027-04-01',
  end: '2027-04-04',
  rrule: null,
  exdates: [],
  reminders: [],
  albumId: null,
  place,
  guestIds: ['nan'],
  booking,
  source: 'local',
  feedId: null,
  createdBy: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  occurrenceId: 'e1',
  occurrenceStart: '2027-04-01',
  occurrenceEnd: '2027-04-04',
  isRecurring: false,
  ...patch,
});
const now = new Date('2027-01-01T10:00:00');
const mum: PersonRef = { key: 'm:mum', memberId: 'mum', guestId: null, name: 'Mum' };
const nan: PersonRef = { key: 'g:nan', memberId: null, guestId: 'nan', name: 'Nan' };

describe('draft from an event', () => {
  it('carries the place, guests and group booking', () => {
    const d = draftFromOccurrence(occ(), 'all');
    expect(d.place).toEqual(place);
    expect(d.guestIds).toEqual(['nan']);
    expect(d.cost).toMatchObject({ on: true, total: '480', bookedBy: 'mum', dueBy: '2027-03-01' });
    expect(d.cost.rows.map((r) => [r.name, r.paid])).toEqual([['Mum', true], ['Nan', false]]);
  });
  it('has none of them for a plain event or a child', () => {
    const d = draftFromOccurrence(occ({ place: null, guestIds: [], booking: null }), 'all');
    expect(d.place).toBeNull();
    expect(d.guestIds).toEqual([]);
    expect(d.cost.on).toBe(false);
  });
});

describe('draft to input', () => {
  it('sends the place and guests, and the booking only when there is one', () => {
    const d = draftFromOccurrence(occ(), 'all');
    const input = draftToInput(d);
    expect(input.place).toEqual(place);
    expect(input.guestIds).toEqual(['nan']);
    expect(input.booking).toMatchObject({ total: 480, split: 'equal', bookedBy: 'mum', dueBy: '2027-03-01' });
    expect(input.booking?.shares).toEqual([
      { memberId: 'mum', paid: true },
      { guestId: 'nan', paid: false },
    ]);
    expect('booking' in draftToInput(newDraft({}, now))).toBe(false);
  });
});

describe('edit payload', () => {
  it('sends nothing extra when nothing changed', () => {
    const d = draftFromOccurrence(occ(), 'all');
    expect(Object.keys(editPayload(d, d, 'all', false)).sort()).toEqual(['end', 'start', 'title']);
  });
  it('sends a changed place, guests or booking, and null when they are removed', () => {
    const before = draftFromOccurrence(occ(), 'all');
    const after = { ...before, place: null, guestIds: [], cost: { ...before.cost, on: false } };
    expect(editPayload(before, after, 'all', false)).toMatchObject({ place: null, guestIds: [], booking: null });
  });
  it('sends the booking when a paid tick changes', () => {
    const before = draftFromOccurrence(occ(), 'all');
    const after = { ...before, cost: { ...before.cost, rows: before.cost.rows.map((r) => ({ ...r, paid: true })) } };
    expect(editPayload(before, after, 'all', false).booking?.shares?.every((s) => s.paid)).toBe(true);
  });
  it('sends nothing about a booking for a child who has none', () => {
    const d = draftFromOccurrence(occ({ booking: null }), 'all');
    expect('booking' in editPayload(d, { ...d, title: 'x' }, 'all', false)).toBe(false);
  });
});

describe('validation', () => {
  it('blocks a group booking whose custom amounts do not add up', () => {
    let d = newDraft({ date: '2027-04-01' }, now);
    d = { ...d, title: 'Trip', cost: addPerson(addPerson({ ...d.cost, on: true, total: '100', split: 'custom' }, mum), nan) };
    expect(validateDraft(d).cost).toMatch(/Check|add up/i);
    d = { ...d, cost: { ...d.cost, rows: d.cost.rows.map((r) => ({ ...r, amount: '50' })) } };
    expect(validateDraft(d).cost).toBeUndefined();
  });
  it('needs a total and people', () => {
    const d = newDraft({ date: '2027-04-01' }, now);
    expect(validateDraft({ ...d, title: 't', cost: syncRows({ ...d.cost, on: true }, []) }).cost).toBe('Add the total cost');
  });
});

describe('this and following on a repeat that stops after a number of times', () => {
  const lesson = occ({
    allDay: false,
    start: '2027-03-02T17:00:00.000Z',
    end: '2027-03-02T18:00:00.000Z',
    rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=10',
    exdates: ['2027-03-09T17:00:00.000Z'],
    occurrenceStart: '2027-04-13T16:00:00.000Z', // the seventh lesson, after the clocks have gone forward
    occurrenceEnd: '2027-04-13T17:00:00.000Z',
    isRecurring: true,
    booking: null,
  });

  it('opens with the number that is left, and sends it when the day changes', () => {
    const before = draftFromOccurrence(lesson, 'following', (ms) => homeWall(ms, 'Europe/London'));
    expect(before.repeat.count).toBe('4');
    expect(editPayload(before, before, 'following', true).rrule).toBeUndefined();
    const after = withStart(before, '2027-04-14', before.startTime);
    expect(editPayload(before, after, 'following', true).rrule).toBe('FREQ=WEEKLY;BYDAY=WE;COUNT=4');
  });

  it('keeps the whole number when every date is being edited', () => {
    expect(draftFromOccurrence(lesson, 'all').repeat.count).toBe('10');
  });
});

describe('retyping the start', () => {
  it('keeps the length and the weekly day when the date box is cleared and typed again', () => {
    const trip = { ...newDraft({ date: '2027-04-02', allDay: true }, now), endDate: '2027-04-04' };
    expect(withStart(withStart(trip, '', trip.startTime), '2027-04-09', trip.startTime)).toMatchObject({ startDate: '2027-04-09', endDate: '2027-04-11' });

    const club = newDraft({ date: '2027-04-02', time: '17:00' }, now);
    const weekly = { ...club, endTime: '18:30', repeat: { ...club.repeat, freq: 'weekly' as const, weekdays: [4] } };
    const moved = withStart(withStart(weekly, '', '17:00'), '2027-04-05', '17:00');
    expect(moved).toMatchObject({ endDate: '2027-04-05', endTime: '18:30', repeat: { weekdays: [0] } });
  });

  it('keeps the length when the time box is cleared and typed again', () => {
    const club = newDraft({ date: '2027-04-02', time: '17:00' }, now);
    expect(withStart(withStart(club, club.startDate, ''), club.startDate, '19:00')).toMatchObject({ startTime: '19:00', endTime: '20:00' });
    const both = withStart(withStart(withStart(club, '', ''), '2027-04-09', ''), '2027-04-09', '09:15');
    expect(both).toMatchObject({ endDate: '2027-04-09', endTime: '10:15' });
  });
});

describe('all day', () => {
  it('leaves a timed event that ends at midnight on its one day', () => {
    const late = newDraft({ date: '2027-04-02', time: '23:00' }, now);
    expect(late.endDate).toBe('2027-04-03');
    const allDay = withAllDay(late, true, now);
    expect(allDay.endDate).toBe('2027-04-02');
    expect(withStart(allDay, '2027-04-09', allDay.startTime).endDate).toBe('2027-04-09');
    expect(withAllDay(allDay, false, now)).toMatchObject({ endDate: '2027-04-03', endTime: '00:00' });
  });

  it('switches several days ending at midnight back and forth without losing one', () => {
    const long = { ...newDraft({ date: '2027-04-02', time: '10:00' }, now), endDate: '2027-04-05', endTime: '00:00' };
    const allDay = withAllDay(long, true, now);
    expect(allDay.endDate).toBe('2027-04-04');
    expect(withAllDay(allDay, false, now)).toMatchObject({ endDate: '2027-04-05', endTime: '00:00' });
  });
});
