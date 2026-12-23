/**
 * Scenario 4 — records that are also on the family calendar: a trip, a vet visit, a date night.
 *
 * "Add to calendar" makes exactly one event (however often it is pressed); moving the record moves the
 * event; deleting the event on the calendar clears the link (the agenda then shows the record on its own
 * again); deleting the record takes its event with it. While linked, the agenda item says `onCalendar` so
 * Today and the wall display show it once, not twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgendaItem, CalendarEvent, DateIdea, EventOccurrence, PetAppointment, TripDetail } from '@homewick/shared';
import { zonedToUtc } from '../core/util.js';
import { as, family, ok, plus, today, type Family } from './scenario-kit.js';

let f: Family;
beforeEach(async () => {
  f = await family();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await f.t.close();
});

const events = async (title: RegExp): Promise<EventOccurrence[]> =>
  (await ok<EventOccurrence[]>(f.t, f.alex.cookie, 'GET', `/api/events?from=${today()}&to=${plus(120)}`)).filter((e) => title.test(e.title));
const agenda = async (cookie = f.alex.cookie): Promise<AgendaItem[]> => ok<AgendaItem[]>(f.t, cookie, 'GET', `/api/agenda?from=${today()}&to=${plus(120)}`);
const eventExists = async (id: string) => (await as(f.t, f.alex.cookie, 'GET', `/api/events/${id}`)).status === 200;

describe('scenario 4: calendar links', () => {
  it('a trip: one event, moves with the trip, unlinks when deleted on the calendar, goes with the trip', async () => {
    const { t, alex } = f;
    const trip = await ok<TripDetail>(t, alex.cookie, 'POST', '/api/trips', { name: 'Cornwall', destination: 'St Ives', startDate: plus(30), endDate: plus(37), status: 'booked' });
    const added = await ok<TripDetail>(t, alex.cookie, 'POST', `/api/trips/${trip.id}/calendar`);
    const eventId = added.calendarEventId!;
    expect(eventId).toBeTruthy();
    // Twice in a row, and twice at once: still one event.
    expect((await ok<TripDetail>(t, alex.cookie, 'POST', `/api/trips/${trip.id}/calendar`)).calendarEventId).toBe(eventId);
    await Promise.all([as(t, alex.cookie, 'POST', `/api/trips/${trip.id}/calendar`), as(t, f.sam.cookie, 'POST', `/api/trips/${trip.id}/calendar`)]);
    expect((await events(/Cornwall/)).map((e) => e.id)).toEqual([eventId]);

    const linked = (await agenda()).filter((a) => a.module === 'trips' && a.eventId);
    expect(linked.map((a) => [a.eventId, a.onCalendar])).toEqual([[eventId, true]]);

    // Moving the trip moves the event.
    await ok(t, alex.cookie, 'PATCH', `/api/trips/${trip.id}`, { startDate: plus(40), endDate: plus(45) });
    const moved = await ok<CalendarEvent>(t, alex.cookie, 'GET', `/api/events/${eventId}`);
    expect([moved.start.slice(0, 10), moved.end.slice(0, 10)]).toEqual([plus(40), plus(45)]);
    expect((await events(/Cornwall/)).length).toBe(1);

    // Deleted on the calendar: the trip forgets it and the agenda shows the trip on its own.
    await ok(t, alex.cookie, 'DELETE', `/api/events/${eventId}`);
    expect((await ok<TripDetail>(t, alex.cookie, 'GET', `/api/trips/${trip.id}`)).calendarEventId).toBeNull();
    const after = (await agenda()).filter((a) => a.module === 'trips' && a.date === plus(40));
    expect(after.length).toBeGreaterThan(0);
    for (const a of after) expect([a.eventId ?? null, a.onCalendar]).toEqual([null, false]);

    // Back on, then the trip is deleted: its event goes too.
    const again = (await ok<TripDetail>(t, alex.cookie, 'POST', `/api/trips/${trip.id}/calendar`)).calendarEventId!;
    expect(again).not.toBe(eventId);
    await ok(t, alex.cookie, 'DELETE', `/api/trips/${trip.id}`);
    expect(await eventExists(again)).toBe(false);
    expect(await events(/Cornwall/)).toEqual([]);
  });

  it('a vet visit: one event, moves with the visit, unlinks when deleted on the calendar, goes with the visit', async () => {
    const { t, alex } = f;
    const pet = await ok<{ id: string }>(t, alex.cookie, 'POST', '/api/pets', { name: 'Biscuit', species: 'dog', vet: { name: 'Riverside Vets' } });
    const visit = await ok<PetAppointment>(t, alex.cookie, 'POST', `/api/pets/${pet.id}/appointments`, { date: plus(10), time: '09:30', reason: 'Booster' });
    const eventId = (await ok<PetAppointment>(t, alex.cookie, 'POST', `/api/pets/appointments/${visit.id}/calendar`)).eventId!;
    expect(eventId).toBeTruthy();
    expect((await ok<PetAppointment>(t, alex.cookie, 'POST', `/api/pets/appointments/${visit.id}/calendar`)).eventId).toBe(eventId);
    await Promise.all([as(t, alex.cookie, 'POST', `/api/pets/appointments/${visit.id}/calendar`), as(t, f.sam.cookie, 'POST', `/api/pets/appointments/${visit.id}/calendar`)]);
    expect((await events(/Biscuit at the vet/)).map((e) => e.id)).toEqual([eventId]);

    const item = (await agenda()).find((a) => a.module === 'pets' && a.date === plus(10) && /vet|Booster/i.test(`${a.title} ${a.detail}`));
    expect(item).toMatchObject({ eventId, onCalendar: true });

    await ok(t, alex.cookie, 'PATCH', `/api/pets/appointments/${visit.id}`, { date: plus(12), time: '14:00' });
    const moved = await ok<CalendarEvent>(t, alex.cookie, 'GET', `/api/events/${eventId}`);
    expect(moved.start).toBe(zonedToUtc('Europe/London', plus(12), '14:00').toISOString());

    await ok(t, alex.cookie, 'DELETE', `/api/events/${eventId}`);
    const visits = await ok<PetAppointment[]>(t, alex.cookie, 'GET', '/api/pets/appointments');
    expect(visits.find((v) => v.id === visit.id)?.eventId).toBeNull();
    const unlinked = (await agenda()).find((a) => a.module === 'pets' && a.date === plus(12) && /vet|Booster/i.test(`${a.title} ${a.detail}`));
    expect([unlinked?.eventId ?? null, unlinked?.onCalendar]).toEqual([null, false]);

    const again = (await ok<PetAppointment>(t, alex.cookie, 'POST', `/api/pets/appointments/${visit.id}/calendar`)).eventId!;
    await ok(t, alex.cookie, 'DELETE', `/api/pets/appointments/${visit.id}`);
    expect(await eventExists(again)).toBe(false);
  });

  it('a date night: one event per idea, a new date moves that event, unlinks when deleted on the calendar', async () => {
    const { t, alex } = f;
    const idea = await ok<DateIdea>(t, alex.cookie, 'POST', '/api/occasions/date-ideas', { title: 'Pizza and a film', setting: 'home' });
    const slot = (day: number) => ({ date: plus(day), start: `${plus(day)}T19:00:00.000Z`, end: `${plus(day)}T22:00:00.000Z`, memberIds: [alex.member.id, f.sam.member.id] });
    const first = (await ok<DateIdea>(t, alex.cookie, 'POST', `/api/occasions/date-ideas/${idea.id}/calendar`, slot(5))).calendarEventId!;
    expect(first).toBeTruthy();
    // Pressed again for the same evening: still one event.
    await ok(t, alex.cookie, 'POST', `/api/occasions/date-ideas/${idea.id}/calendar`, slot(5));
    expect((await events(/Pizza and a film/)).length).toBe(1);
    // Moved to another evening: the same event moves (so a move the calendar refuses changes nothing).
    const second = (await ok<DateIdea>(t, alex.cookie, 'POST', `/api/occasions/date-ideas/${idea.id}/calendar`, slot(9))).calendarEventId!;
    expect(second).toBe(first);
    expect((await events(/Pizza and a film/)).map((e) => [e.id, e.start.slice(0, 10)])).toEqual([[second, plus(9)]]);

    await ok(t, alex.cookie, 'DELETE', `/api/events/${second}`);
    const ideas = await ok<DateIdea[]>(t, alex.cookie, 'GET', '/api/occasions/date-ideas');
    expect(ideas.find((i) => i.id === idea.id)).toMatchObject({ calendarEventId: null, calendarDate: null });

    // By design (datenights.ts) deleting the IDEA leaves a planned evening on the calendar.
    const third = (await ok<DateIdea>(t, alex.cookie, 'POST', `/api/occasions/date-ideas/${idea.id}/calendar`, slot(12))).calendarEventId!;
    await ok(t, alex.cookie, 'DELETE', `/api/occasions/date-ideas/${idea.id}`);
    expect(await eventExists(third)).toBe(true);
  });

  // Was a bug: two taps at once left two events. Requests for one idea now take turns, so the second moves the first's.
  it('pressed twice at once, a date night still makes one event', async () => {
    const { t, alex } = f;
    const idea = await ok<DateIdea>(t, alex.cookie, 'POST', '/api/occasions/date-ideas', { title: 'Curry night', setting: 'out' });
    const body = { date: plus(6), start: `${plus(6)}T19:00:00.000Z`, end: `${plus(6)}T22:00:00.000Z` };
    await Promise.all([as(t, alex.cookie, 'POST', `/api/occasions/date-ideas/${idea.id}/calendar`, body), as(t, f.sam.cookie, 'POST', `/api/occasions/date-ideas/${idea.id}/calendar`, body)]);
    expect((await events(/Curry night/)).length).toBe(1);
  });

  it('children and the wall display cannot put things on, or take them off, the calendar for an area', async () => {
    const { t, alex, jo, display } = f;
    const trip = await ok<TripDetail>(t, alex.cookie, 'POST', '/api/trips', { name: 'Cornwall', startDate: plus(30), endDate: plus(37) });
    for (const cookie of [jo.cookie, display]) {
      expect((await as(t, cookie, 'POST', `/api/trips/${trip.id}/calendar`)).status).toBe(403);
    }
    await ok(t, alex.cookie, 'POST', `/api/trips/${trip.id}/calendar`);
    for (const cookie of [jo.cookie, display]) {
      expect((await as(t, cookie, 'DELETE', `/api/trips/${trip.id}/calendar`)).status).toBe(403);
    }
    expect((await events(/Cornwall/)).length).toBe(1);
  });
});
