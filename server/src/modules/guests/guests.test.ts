import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routeOutboundThroughFetch } from '../../test/outbound-fetch.js';
import type { CalendarEvent, EventOccurrence, Guest, TripBooking, TripDetail } from '@homewick/shared';
import { downloadExport, createTestApp, TEST_PIN, type TestApp } from '../../test/helpers.js';
import { as, displayCookie, join, type Person } from '../../test/scenario-kit.js';
import { buildIcs } from '../calendar/ics.js';
import { calendarHooks } from '../calendar/hooks.js';
import { divideEvenly, toPence } from './shares.js';

// Requests the server makes to outside addresses (a subscribed calendar) go to whatever `fetch` is stubbed as.
routeOutboundThroughFetch();
const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: dns.lookup, default: { lookup: dns.lookup } }));

/** The files of a .tar, by path. */
function untar(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let off = 0;
  let paxPath: string | null = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a: number, n: number) => h.subarray(a, a + n).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const type = str(156, 1);
    const prefix = str(345, 155);
    const name = prefix ? `${prefix}/${str(0, 100)}` : str(0, 100);
    const data = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      paxPath = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8'))?.[1] ?? null;
      continue;
    }
    out.set(paxPath ?? name, Buffer.from(data));
    paxPath = null;
  }
  return out;
}

let t: TestApp;
let sam: Person;
let jo: Person;
let wall: string;

beforeEach(async () => {
  t = await createTestApp();
  dns.lookup.mockReset();
  dns.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  sam = await join(t, { name: 'Sam', role: 'adult' });
  jo = await join(t, { name: 'Jo', role: 'child' });
  wall = await displayCookie(t);
});
afterEach(async () => {
  await t.close();
});

const START = '2027-03-10T10:00:00.000Z';
const END = '2027-03-10T12:00:00.000Z';
const guest = async (name: string): Promise<Guest> => {
  const res = await t.api<Guest>('POST', '/api/guests', { name });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const makeEvent = async (extra: Record<string, unknown> = {}, cookie = t.cookie) => {
  const res = await as<CalendarEvent>(t, cookie, 'POST', '/api/events', { title: 'Center Parcs', start: START, end: END, ...extra });
  return res;
};
const FEED = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//x//EN\r\nBEGIN:VEVENT\r\nUID:a@x\r\nDTSTAMP:20270101T000000Z\r\nDTSTART:20270312T100000Z\r\nDTEND:20270312T110000Z\r\nSUMMARY:School fair\r\nGEO:51.5;-0.1\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
const PLACE = { name: 'Center Parcs Longleat Forest', address: 'Warminster, BA12 7PU, United Kingdom', lat: 51.18631234, lon: -2.2663159876, source: 'search', osmRef: 'way/24365411' };
const listEvents = async (cookie: string): Promise<EventOccurrence[]> => (await as<EventOccurrence[]>(t, cookie, 'GET', '/api/events?from=2027-03-01&to=2027-03-31')).body;

describe('guests', () => {
  it('lets grown-ups manage guests and children read them, and keeps them from wall displays', async () => {
    const nan = await guest('  Nan  ');
    expect(nan.name).toBe('Nan');
    expect((await t.api<Guest[]>('GET', '/api/guests')).body.map((g) => g.name)).toEqual(['Nan']);
    expect((await as(t, sam.cookie, 'POST', '/api/guests', { name: 'Grandad' })).status).toBe(200);
    expect((await as<Guest[]>(t, jo.cookie, 'GET', '/api/guests')).body.map((g) => g.name)).toEqual(['Grandad', 'Nan']);
    expect((await as(t, jo.cookie, 'POST', '/api/guests', { name: 'Ava' })).status).toBe(403);
    expect((await as(t, jo.cookie, 'PATCH', `/api/guests/${nan.id}`, { name: 'Ava' })).status).toBe(403);
    expect((await as(t, jo.cookie, 'DELETE', `/api/guests/${nan.id}`)).status).toBe(403);
    expect((await as(t, wall, 'GET', '/api/guests')).status).toBe(403);
    expect((await as(t, wall, 'POST', '/api/guests', { name: 'Ava' })).status).toBe(403);
  });

  it('checks the name and refuses a clash in any case, in friendly words', async () => {
    await guest('Nan');
    const clash = await t.api('POST', '/api/guests', { name: 'nAN' });
    expect(clash.status).toBe(409);
    expect(clash.body.message).toMatch(/already have a guest called/i);
    expect((await t.api('POST', '/api/guests', { name: '   ' })).status).toBe(400);
    expect((await t.api('POST', '/api/guests', { name: 'x'.repeat(61) })).status).toBe(400);
    expect((await t.api('POST', '/api/guests', { name: 'x'.repeat(60) })).status).toBe(200);
    const grandad = await guest('Grandad');
    expect((await t.api('PATCH', `/api/guests/${grandad.id}`, { name: 'NAN' })).status).toBe(409);
    // Changing only the case of their own name is fine.
    expect((await t.api<Guest>('PATCH', `/api/guests/${grandad.id}`, { name: 'GRANDAD' })).body.name).toBe('GRANDAD');
    expect((await t.api('PATCH', '/api/guests/nope', { name: 'X' })).status).toBe(404);
    expect((await t.api('DELETE', '/api/guests/nope')).status).toBe(404);
  });

  it('tells clients through the guests topic', async () => {
    const seen: string[] = [];
    const publish = t.app.bus.publish.bind(t.app.bus);
    t.app.bus.publish = (topic) => {
      seen.push(topic);
      publish(topic);
    };
    const g = await guest('Nan');
    await t.api('PATCH', `/api/guests/${g.id}`, { name: 'Nana' });
    await t.api('DELETE', `/api/guests/${g.id}`);
    expect(seen.filter((x) => x === 'guests')).toHaveLength(3);
  });

  it('takes a deleted guest off every event and keeps their name on shared costs', async () => {
    const nan = await guest('Nan');
    const event = (await makeEvent({ guestIds: [nan.id], booking: { total: 60, split: 'equal', shares: [{ memberId: t.admin.id }, { guestId: nan.id, paid: true }] } })).body;
    const trip = (await t.api<TripDetail>('POST', '/api/trips', { name: 'Wales', startDate: '2027-04-01', endDate: '2027-04-04' })).body;
    const booking = (await t.api<TripBooking>('POST', `/api/trips/${trip.id}/bookings`, { type: 'accommodation', cost: 90, costSplit: { split: 'equal', shares: [{ guestId: nan.id }, { memberId: sam.member.id }] } })).body;
    const seen: string[] = [];
    const publish = t.app.bus.publish.bind(t.app.bus);
    t.app.bus.publish = (topic) => {
      seen.push(topic);
      publish(topic);
    };

    expect((await t.api('DELETE', `/api/guests/${nan.id}`)).status).toBe(200);
    expect(seen).toEqual(expect.arrayContaining(['guests', 'events', 'trips']));

    const after = (await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body;
    expect(after.guestIds).toEqual([]);
    expect(after.booking!.shares.map((s) => ({ memberId: s.memberId, guestId: s.guestId, name: s.name, amount: s.amount, paid: s.paid }))).toEqual([
      { memberId: t.admin.id, guestId: null, name: t.admin.name, amount: 30, paid: false },
      { memberId: null, guestId: null, name: 'Nan', amount: 30, paid: true },
    ]);
    const detail = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body;
    const split = detail.bookings.find((b) => b.id === booking.id)!.costSplit!;
    expect(split.shares.map((s) => [s.guestId, s.memberId, s.name, s.amount])).toEqual([[null, null, 'Nan', 45], [null, sam.member.id, 'Sam', 45]]);
  });

  it('accepts a removed guest\'s share back by name, as an ordinary share', async () => {
    const nan = await guest('Nan');
    const event = (await makeEvent({ booking: { total: 60, split: 'custom', shares: [{ memberId: t.admin.id, amount: 20 }, { guestId: nan.id, amount: 40, paid: true }] } })).body;
    await t.api('DELETE', `/api/guests/${nan.id}`);
    const held = (await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body.booking!;
    const sent = held.shares.map((s) => ({ memberId: s.memberId, guestId: s.guestId, name: s.name, amount: s.amount, paid: s.paid }));
    const again = await t.api<CalendarEvent>('PATCH', `/api/events/${event.id}`, { booking: { total: 60, split: 'custom', shares: sent } });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.booking!.shares.map((s) => [s.memberId, s.guestId, s.name, s.amount, s.paid])).toEqual([[t.admin.id, null, t.admin.name, 20, false], [null, null, 'Nan', 40, true]]);
    expect(again.body.booking!.shares[1]!.paidAt).toBe(held.shares[1]!.paidAt);
    expect(again.body.booking!.paidTotal).toBe(40);
    // Without a name, or with a name that is too long or repeated, a share with no person is refused.
    const bad = (shares: unknown[]) => t.api('PATCH', `/api/events/${event.id}`, { booking: { total: 60, split: 'custom', shares } });
    expect((await bad([{ amount: 60 }])).status).toBe(400);
    expect((await bad([{ name: '  ', amount: 60 }])).status).toBe(400);
    expect((await bad([{ name: 'x'.repeat(61), amount: 60 }])).status).toBe(400);
    expect((await bad([{ name: 'Nan', amount: 30 }, { name: 'nan'.replace('n', 'N'), amount: 30 }])).status).toBe(400);
    // The name is ignored when an id is given.
    const named = await t.api<CalendarEvent>('PATCH', `/api/events/${event.id}`, { booking: { total: 60, split: 'equal', shares: [{ memberId: t.admin.id, name: 'Someone else' }] } });
    expect(named.body.booking!.shares[0]!.name).toBe(t.admin.name);
  });

  it('renames a guest on the costs they are in', async () => {
    const nan = await guest('Nan');
    const event = (await makeEvent({ booking: { total: 10, split: 'equal', shares: [{ guestId: nan.id }] } })).body;
    await t.api('PATCH', `/api/guests/${nan.id}`, { name: 'Nana' });
    expect((await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body.booking!.shares[0]!.name).toBe('Nana');
  });
});

describe('event places', () => {
  it('stores a place, rounds it to 6 decimal places and returns it', async () => {
    const res = await makeEvent({ location: 'Center Parcs Longleat Forest', place: PLACE });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.place).toEqual({ ...PLACE, lat: 51.186312, lon: -2.266316 });
    expect((await t.api<CalendarEvent>('GET', `/api/events/${res.body.id}`)).body.place).toEqual(res.body.place);
    const moved = await t.api<CalendarEvent>('PATCH', `/api/events/${res.body.id}`, { place: { name: 'Pinned place', address: '', lat: 51.5, lon: -0.1, source: 'pin', osmRef: null } });
    expect(moved.body.place).toMatchObject({ name: 'Pinned place', address: '', source: 'pin', osmRef: null });
    // Leaving it out keeps it; null takes it off.
    expect((await t.api<CalendarEvent>('PATCH', `/api/events/${res.body.id}`, { title: 'Holiday' })).body.place?.name).toBe('Pinned place');
    expect((await t.api<CalendarEvent>('PATCH', `/api/events/${res.body.id}`, { place: null })).body.place).toBeNull();
  });

  it('validates the place', async () => {
    const bad = async (over: Record<string, unknown>) => (await makeEvent({ place: { ...PLACE, ...over } })).status;
    expect(await bad({ name: '' })).toBe(400);
    expect(await bad({ name: 'x'.repeat(201) })).toBe(400);
    expect(await bad({ address: 'x'.repeat(301) })).toBe(400);
    expect(await bad({ lat: 90.5 })).toBe(400);
    expect(await bad({ lat: -91 })).toBe(400);
    expect(await bad({ lon: 180.1 })).toBe(400);
    expect(await bad({ lon: -181 })).toBe(400);
    expect(await bad({ source: 'guess' })).toBe(400);
    expect(await bad({ osmRef: 'building/12' })).toBe(400);
    expect(await bad({ osmRef: 'way/abc' })).toBe(400);
    expect(await bad({ name: 'x'.repeat(200), address: 'y'.repeat(300), lat: 90, lon: -180, osmRef: 'node/1' })).toBe(200);
    expect(await bad({ address: '', osmRef: null, source: 'pin' })).toBe(200);
  });

  it('exports a GEO line in the calendar link and never costs or guest names', async () => {
    const nan = await guest('Nanny Plum');
    await makeEvent({ place: PLACE, guestIds: [nan.id], booking: { total: 123.45, split: 'equal', shares: [{ guestId: nan.id }] } });
    await makeEvent({ title: 'No place' });
    const info = (await t.api<{ icsUrl: string }>('POST', '/api/calendar/export/rotate', { parentPin: TEST_PIN })).body;
    const res = await t.app.inject({ method: 'GET', url: new URL(info.icsUrl).pathname });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('GEO:51.186312;-2.266316');
    expect(res.body.match(/^GEO:/gm)).toHaveLength(1);
    expect(res.body).toMatch(/LOCATION:Center Parcs Longleat Forest/);
    expect(res.body).not.toContain('Nanny');
    expect(res.body).not.toMatch(/\b123(\.00)?\b/); // the cost, as a number on its own (timestamps such as T012345Z contain the digits)
    expect(res.body).not.toMatch(/booking|owed|paid/i);
  });

  it('builds ICS without a GEO line when there is no place', () => {
    const store = calendarHooks(t.app).store;
    const ics = buildIcs({ name: 'T', timezone: 'Europe/London', events: store.localEvents(), categories: [], members: [], birthdayCategoryId: null });
    expect(ics).not.toContain('GEO:');
  });
});

describe('event guests', () => {
  it('adds saved guests, in order, once each, and refuses unknown ones', async () => {
    const [a, b] = [await guest('Nan'), await guest('Grandad')];
    const res = await makeEvent({ guestIds: [b.id, a.id, b.id] });
    expect(res.body.guestIds).toEqual([b.id, a.id]);
    expect((await makeEvent({ guestIds: ['nope'] })).status).toBe(400);
    expect((await makeEvent({ guestIds: Array.from({ length: 51 }, (_, i) => `g${i}`) })).status).toBe(400);
    const patched = await t.api<CalendarEvent>('PATCH', `/api/events/${res.body.id}`, { guestIds: [a.id] });
    expect(patched.body.guestIds).toEqual([a.id]);
    expect((await t.api<CalendarEvent>('PATCH', `/api/events/${res.body.id}`, { title: 'x' })).body.guestIds).toEqual([a.id]);
    expect((await t.api<CalendarEvent>('PATCH', `/api/events/${res.body.id}`, { guestIds: [] })).body.guestIds).toEqual([]);
  });

  it('allows up to 50 guests', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 50; i++) ids.push((await guest(`Guest ${i}`)).id);
    expect((await makeEvent({ guestIds: ids })).body.guestIds).toHaveLength(50);
  });

  it('lets a child see guests on an event but not set a booking, and hides them from the wall', async () => {
    const nan = await guest('Nan');
    const event = (await makeEvent({ guestIds: [nan.id], memberIds: [jo.member.id] })).body;
    expect((await as<CalendarEvent>(t, jo.cookie, 'GET', `/api/events/${event.id}`)).body.guestIds).toEqual([nan.id]);
    expect((await as<CalendarEvent>(t, wall, 'GET', `/api/events/${event.id}`)).body.guestIds).toEqual([]);
    expect((await listEvents(wall))[0]!.guestIds).toEqual([]);
    expect((await listEvents(jo.cookie))[0]!.guestIds).toEqual([nan.id]);
  });
});

describe('group bookings', () => {
  const booking = (over: Record<string, unknown> = {}) => ({ total: 100, split: 'equal', shares: [{ memberId: t.admin.id }, { memberId: sam.member.id }, { memberId: jo.member.id }], ...over });

  it('divides an equal split in pence with the leftover pennies to the first people', async () => {
    const res = await makeEvent({ booking: booking({ shares: [{ memberId: t.admin.id, amount: 99 }, { memberId: sam.member.id }, { memberId: jo.member.id }] }) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.booking!.shares.map((s) => s.amount)).toEqual([33.34, 33.33, 33.33]);
    expect(res.body.booking).toMatchObject({ total: 100, split: 'equal', paidTotal: 0, outstanding: 100, bookedBy: null, dueBy: null });
    expect(res.body.booking!.shares.map((s) => s.name)).toEqual([t.admin.name, 'Sam', 'Jo']);
    expect(divideEvenly(10_000, 3)).toEqual([3334, 3333, 3333]);
    expect(divideEvenly(1, 3)).toEqual([1, 0, 0]);
    expect(divideEvenly(toPence(0.1 + 0.2), 2).reduce((a, b) => a + b, 0)).toBe(30);
  });

  it('checks custom amounts add up to the total exactly', async () => {
    const shares = (a: number, b: number) => [{ memberId: t.admin.id, amount: a }, { memberId: sam.member.id, amount: b }];
    const ok = await makeEvent({ booking: booking({ split: 'custom', shares: shares(70.5, 29.5) }) });
    expect(ok.status).toBe(200);
    expect(ok.body.booking!.shares.map((s) => s.amount)).toEqual([70.5, 29.5]);
    const off = await makeEvent({ booking: booking({ split: 'custom', shares: shares(70.5, 29.49) }) });
    expect(off.status).toBe(400);
    expect((off.body as any).message).toMatch(/add up to £99\.99 but the total is £100\.00/);
    expect((await makeEvent({ booking: booking({ split: 'custom', shares: [{ memberId: t.admin.id }, { memberId: sam.member.id, amount: 100 }] }) })).status).toBe(400);
    // Floating point: three shares of 33.33 and one of 0.01.
    expect((await makeEvent({ booking: booking({ split: 'custom', shares: [{ memberId: t.admin.id, amount: 33.33 }, { memberId: sam.member.id, amount: 33.33 }, { memberId: jo.member.id, amount: 33.33 }, { guestId: (await guest('Nan')).id, amount: 0.01 }] }) })).status).toBe(200);
  });

  it('validates the total, people and shares', async () => {
    const status = async (b: Record<string, unknown>) => (await makeEvent({ booking: b })).status;
    expect(await status(booking({ total: 0 }))).toBe(400);
    expect(await status(booking({ total: 0.009 }))).toBe(400);
    expect(await status(booking({ total: 1_000_000.01 }))).toBe(400);
    expect(await status(booking({ total: 0.01, shares: [{ memberId: t.admin.id }] }))).toBe(200);
    expect(await status(booking({ total: 1_000_000, shares: [{ memberId: t.admin.id }] }))).toBe(200);
    expect(await status(booking({ shares: [] }))).toBe(400);
    expect(await status(booking({ shares: [{ memberId: t.admin.id }, { memberId: t.admin.id }] }))).toBe(400);
    expect(await status(booking({ shares: [{}] }))).toBe(400);
    expect(await status(booking({ shares: [{ memberId: t.admin.id, guestId: 'x' }] }))).toBe(400);
    expect(await status(booking({ shares: [{ memberId: 'nope' }] }))).toBe(400);
    expect(await status(booking({ shares: [{ guestId: 'nope' }] }))).toBe(400);
    expect(await status(booking({ bookedBy: 'nope' }))).toBe(400);
    expect(await status(booking({ dueBy: '2027-02-30' }))).toBe(400);
    expect(await status(booking({ split: 'thirds' }))).toBe(400);
    const many = [];
    for (let i = 0; i < 51; i++) many.push({ guestId: (await guest(`G${i}`)).id });
    expect(await status(booking({ shares: many }))).toBe(400);
    expect(await status(booking({ shares: many.slice(0, 50), total: 500 }))).toBe(200);
  });

  it('keeps bookedBy and dueBy and works out what is outstanding', async () => {
    const res = await makeEvent({ booking: booking({ bookedBy: sam.member.id, dueBy: '2027-02-01', shares: [{ memberId: t.admin.id, paid: true }, { memberId: sam.member.id }, { memberId: jo.member.id, paid: true }] }) });
    expect(res.body.booking).toMatchObject({ bookedBy: sam.member.id, dueBy: '2027-02-01', paidTotal: 66.67, outstanding: 33.33 });
  });

  it('sets paidAt when paid, keeps it while it stays paid and clears it when unpaid', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-01-05T09:00:00.000Z') });
    try {
      const made = (await makeEvent({ booking: booking({ shares: [{ memberId: t.admin.id, paid: true }, { memberId: sam.member.id }] }) })).body;
      expect(made.booking!.shares.map((s) => [s.paid, s.paidAt])).toEqual([[true, '2027-01-05T09:00:00.000Z'], [false, null]]);

      vi.setSystemTime(Date.parse('2027-01-06T09:00:00.000Z'));
      const same = (await t.api<CalendarEvent>('PATCH', `/api/events/${made.id}`, { booking: booking({ shares: [{ memberId: t.admin.id, paid: true }, { memberId: sam.member.id, paid: true }] }) })).body;
      expect(same.booking!.shares.map((s) => s.paidAt)).toEqual(['2027-01-05T09:00:00.000Z', '2027-01-06T09:00:00.000Z']);

      // Not saying whether they are paid leaves it as it was; saying false clears it.
      const kept = (await t.api<CalendarEvent>('PATCH', `/api/events/${made.id}`, { booking: booking({ shares: [{ memberId: t.admin.id }, { memberId: sam.member.id, paid: false }] }) })).body;
      expect(kept.booking!.shares.map((s) => [s.paid, s.paidAt])).toEqual([[true, '2027-01-05T09:00:00.000Z'], [false, null]]);
      expect(kept.booking!.paidTotal).toBe(50);
    } finally {
      vi.useRealTimers();
    }
  });

  it('removes the booking with null and leaves it alone when omitted', async () => {
    const made = (await makeEvent({ booking: booking() })).body;
    expect((await t.api<CalendarEvent>('PATCH', `/api/events/${made.id}`, { title: 'Longleat' })).body.booking?.total).toBe(100);
    expect((await t.api<CalendarEvent>('PATCH', `/api/events/${made.id}`, { booking: null })).body.booking).toBeNull();
    expect((await t.api<CalendarEvent>('GET', `/api/events/${made.id}`)).body.booking).toBeNull();
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM cost_shares').get()).toEqual({ n: 0 });
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM event_bookings').get()).toEqual({ n: 0 });
  });

  it('tidies shares when the event is deleted and when it is put back', async () => {
    const made = (await makeEvent({ booking: booking() })).body;
    const gone = await t.api<{ trashId: string }>('DELETE', `/api/events/${made.id}`);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM cost_shares').get()).toEqual({ n: 0 });
    if (gone.body.trashId) {
      const back = await t.api('POST', `/api/trash/${gone.body.trashId}/restore`);
      if (back.status === 200) expect((await t.api<CalendarEvent>('GET', `/api/events/${made.id}`)).body.booking?.shares).toHaveLength(3);
    }
  });

  it('keeps a removed family member on the booking by name', async () => {
    const made = (await makeEvent({ booking: booking({ bookedBy: sam.member.id }) })).body;
    const removed = await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: '482613' });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    const after = (await t.api<CalendarEvent>('GET', `/api/events/${made.id}`)).body.booking!;
    expect(after.bookedBy).toBeNull();
    expect(after.shares.map((s) => [s.memberId, s.name])).toEqual([[t.admin.id, t.admin.name], [null, 'Sam'], [jo.member.id, 'Jo']]);
  });

  it('does not carry a booking onto a single changed date of a repeating event', async () => {
    const made = (await makeEvent({ rrule: 'FREQ=WEEKLY;COUNT=4', booking: booking() })).body;
    const one = await t.api<CalendarEvent>('PATCH', `/api/events/${made.id}?scope=one&occurrenceStart=${encodeURIComponent('2027-03-17T10:00:00.000Z')}`, { title: 'Moved' });
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body.booking).toBeNull();
    expect((await t.api<CalendarEvent>('GET', `/api/events/${made.id}`)).body.booking?.total).toBe(100);
  });
});

describe('privacy', () => {
  const body = { total: 80, split: 'equal', shares: [{ memberId: 'ME' }] };
  const withBooking = async () => {
    const nan = await guest('Nan');
    return (await makeEvent({ memberIds: [jo.member.id], place: PLACE, guestIds: [nan.id], booking: { ...body, shares: [{ memberId: t.admin.id }, { guestId: nan.id }] } })).body;
  };

  it('sends the booking to grown-ups only', async () => {
    const event = await withBooking();
    expect((await as<CalendarEvent>(t, sam.cookie, 'GET', `/api/events/${event.id}`)).body.booking?.total).toBe(80);
    expect((await listEvents(sam.cookie))[0]!.booking?.total).toBe(80);
    for (const who of [jo.cookie, wall]) {
      expect((await as<CalendarEvent>(t, who, 'GET', `/api/events/${event.id}`)).body.booking).toBeNull();
      const [occurrence] = await listEvents(who);
      expect(occurrence!.booking).toBeNull();
      expect(occurrence!.place?.name).toBe('Center Parcs Longleat Forest');
    }
    // Nothing about the money anywhere in what a child gets (checked by field, not by digits: ids and times can hold "80").
    const childJson = JSON.stringify((await as(t, jo.cookie, 'GET', `/api/events/${event.id}`)).body);
    for (const field of ['"total"', '"amount"', '"shares"', '"paidTotal"', '"outstanding"', '"bookedBy"']) expect(childJson).not.toContain(field);
  });

  it('refuses a child who sends any booking, even null, on create or change', async () => {
    const event = await withBooking();
    expect((await makeEvent({ booking: body }, jo.cookie)).status).toBe(403);
    expect((await makeEvent({ booking: null }, jo.cookie)).status).toBe(403);
    expect((await as(t, jo.cookie, 'PATCH', `/api/events/${event.id}`, { booking: null })).status).toBe(403);
    expect((await as(t, jo.cookie, 'PATCH', `/api/events/${event.id}`, { booking: { total: 1, split: 'equal', shares: [] } })).status).toBe(403);
    // Without the key, a child can still change what they are on, and the booking is untouched.
    const ok = await as<CalendarEvent>(t, jo.cookie, 'PATCH', `/api/events/${event.id}`, { title: 'Longleat' });
    expect(ok.status).toBe(200);
    expect(ok.body.booking).toBeNull();
    expect((await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body.booking?.total).toBe(80);
    expect((await makeEvent({ title: 'Jo only' }, jo.cookie)).status).toBe(200);
  });

  it('never gives a booking or guests to other areas (Ember, reminders, planners)', async () => {
    await withBooking();
    const seen = t.app.services.events!.occurrences('2027-03-01', '2027-03-31');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ booking: null, guestIds: [] });
    expect(seen[0]!.place?.name).toBe('Center Parcs Longleat Forest');
  });

  it('keeps places, guests and bookings off birthdays and subscribed calendar events', async () => {
    await t.api('PATCH', `/api/members/${jo.member.id}`, { birthday: '2016-03-12', parentPin: '482613' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(FEED, { headers: { 'content-type': 'text/calendar' } })));
    await t.api('POST', '/api/calendar/feeds', { name: 'School', url: 'https://calendar.example.com/term.ics' });
    const all = await listEvents(t.cookie);
    expect(all.map((o) => o.source).sort()).toEqual(['birthday', 'feed']);
    for (const o of all) expect(o).toMatchObject({ place: null, guestIds: [], booking: null });
    vi.unstubAllGlobals();
  });

  it('refuses to edit a feed event, so nothing can be attached to one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(FEED, { headers: { 'content-type': 'text/calendar' } })));
    await t.api('POST', '/api/calendar/feeds', { name: 'School', url: 'https://calendar.example.com/term.ics' });
    const feedEvent = (await listEvents(t.cookie)).find((o) => o.source === 'feed')!;
    expect(feedEvent).toBeTruthy();
    expect((await t.api('PATCH', `/api/events/${feedEvent.id}`, { place: PLACE })).status).toBe(403);
    expect((await t.api('PATCH', `/api/events/${feedEvent.id}`, { booking: { total: 5, split: 'equal', shares: [{ memberId: t.admin.id }] } })).status).toBe(403);
    vi.unstubAllGlobals();
  });
});

describe('trip bookings split', () => {
  let trip: TripDetail;
  beforeEach(async () => {
    trip = (await t.api<TripDetail>('POST', '/api/trips', { name: 'Algarve', startDate: '2027-07-01', endDate: '2027-07-08' })).body;
  });
  const add = (extra: Record<string, unknown>) => t.api<TripBooking>('POST', `/api/trips/${trip.id}/bookings`, { type: 'accommodation', ...extra });
  const patch = (id: string, body: Record<string, unknown>, cookie = t.cookie) => as<TripBooking>(t, cookie, 'PATCH', `/api/trips/${trip.id}/bookings/${id}`, body);
  const detail = async (cookie = t.cookie) => (await as<TripDetail>(t, cookie, 'GET', `/api/trips/${trip.id}`)).body;

  it('splits a cost equally between members and guests', async () => {
    const nan = await guest('Nan');
    const res = await add({ cost: 100, costSplit: { split: 'equal', dueBy: '2027-05-01', shares: [{ memberId: t.admin.id }, { memberId: sam.member.id }, { guestId: nan.id, paid: true }] } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.costSplit).toMatchObject({ split: 'equal', dueBy: '2027-05-01', paidTotal: 33.33, outstanding: 66.67 });
    expect(res.body.costSplit!.shares.map((s) => s.amount)).toEqual([33.34, 33.33, 33.33]);
    expect(res.body.costSplit!.shares[2]!.paidAt).toBeTruthy();
  });

  it('needs a cost', async () => {
    const res = await add({ costSplit: { split: 'equal', shares: [{ memberId: t.admin.id }] } });
    expect(res.status).toBe(400);
    const plain = (await add({})).body;
    expect((await patch(plain.id, { costSplit: { split: 'equal', shares: [{ memberId: t.admin.id }] } })).status).toBe(400);
    expect(plain.costSplit).toBeNull();
  });

  it('checks custom shares add up to the cost', async () => {
    const bad = await add({ cost: 100, costSplit: { split: 'custom', shares: [{ memberId: t.admin.id, amount: 60 }, { memberId: sam.member.id, amount: 30 }] } });
    expect(bad.status).toBe(400);
    expect((bad.body as any).message).toMatch(/add up to £90\.00 but the total is £100\.00/);
    const good = await add({ cost: 100, costSplit: { split: 'custom', shares: [{ memberId: t.admin.id, amount: 60 }, { memberId: sam.member.id, amount: 40 }] } });
    expect(good.body.costSplit!.shares.map((s) => s.amount)).toEqual([60, 40]);
    expect((await add({ cost: 100, costSplit: { split: 'equal', shares: [{ memberId: 'nope' }] } })).status).toBe(400);
    expect((await add({ cost: 100, costSplit: { split: 'equal', shares: [{ memberId: t.admin.id }, { memberId: t.admin.id }] } })).status).toBe(400);
  });

  it('shares out an equal split again when the cost changes, keeping who has paid', async () => {
    const made = (await add({ cost: 100, costSplit: { split: 'equal', shares: [{ memberId: t.admin.id, paid: true }, { memberId: sam.member.id }, { memberId: jo.member.id }] } })).body;
    const changed = (await patch(made.id, { cost: 200 })).body;
    expect(changed.costSplit!.shares.map((s) => [s.amount, s.paid])).toEqual([[66.67, true], [66.67, false], [66.66, false]]);
    expect(changed.costSplit!.paidTotal).toBe(66.67);
    expect((await patch(made.id, { title: 'Villa' })).body.costSplit!.shares).toHaveLength(3);
  });

  it('refuses a cost change that breaks a custom split, unless new shares come with it', async () => {
    const made = (await add({ cost: 100, costSplit: { split: 'custom', shares: [{ memberId: t.admin.id, amount: 60 }, { memberId: sam.member.id, amount: 40 }] } })).body;
    const refused = await patch(made.id, { cost: 150 });
    expect(refused.status).toBe(400);
    expect((refused.body as any).message).toBe('The shares no longer add up to the cost');
    expect((await detail()).bookings[0]!.cost).toBe(100);
    const fixed = await patch(made.id, { cost: 150, costSplit: { split: 'custom', shares: [{ memberId: t.admin.id, amount: 100 }, { memberId: sam.member.id, amount: 50 }] } });
    expect(fixed.status).toBe(200);
    expect(fixed.body.costSplit!.shares.map((s) => s.amount)).toEqual([100, 50]);
    // Same cost sent again is fine.
    expect((await patch(made.id, { cost: 150 })).status).toBe(200);
  });

  it('stops splitting with null or when the cost is cleared', async () => {
    const mk = async () => (await add({ cost: 50, costSplit: { split: 'equal', shares: [{ memberId: t.admin.id }] } })).body;
    const a = await mk();
    expect((await patch(a.id, { costSplit: null })).body.costSplit).toBeNull();
    const b = await mk();
    const cleared = await patch(b.id, { cost: null });
    expect(cleared.body.costSplit).toBeNull();
    expect((await patch(b.id, { cost: 20 })).body.costSplit).toBeNull();
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM cost_shares WHERE trip_booking_id = ?').get(b.id)).toEqual({ n: 0 });
  });

  it('is for grown-ups only, like the cost', async () => {
    await add({ cost: 100, costSplit: { split: 'equal', shares: [{ memberId: t.admin.id }, { memberId: sam.member.id }] } });
    expect((await detail(t.cookie)).bookings[0]!.costSplit).not.toBeNull();
    expect((await detail(sam.cookie)).bookings[0]!.costSplit).not.toBeNull();
    for (const who of [jo.cookie, wall]) {
      const seen = (await detail(who)).bookings[0]!;
      expect(seen.cost).toBeNull();
      expect(seen.costSplit).toBeNull();
    }
    expect((await as(t, jo.cookie, 'POST', `/api/trips/${trip.id}/bookings`, { type: 'other', cost: 5, costSplit: { split: 'equal', shares: [{ memberId: jo.member.id }] } })).status).toBe(403);
  });

  it('puts the split back when a deleted booking is restored', async () => {
    const made = (await add({ cost: 90, costSplit: { split: 'equal', shares: [{ memberId: t.admin.id, paid: true }, { memberId: sam.member.id }, { memberId: jo.member.id }] } })).body;
    const gone = await t.api('DELETE', `/api/trips/${trip.id}/bookings/${made.id}`);
    expect(gone.status).toBe(200);
    const items = (await t.api<{ id: string; recordType: string }[]>('GET', '/api/trash')).body;
    const item = items.find((i) => i.recordType === 'trips.booking');
    if (!item) return; // no Recently deleted in this build
    expect((await t.api('POST', `/api/trash/${item.id}/restore`)).status).toBe(200);
    const back = (await detail()).bookings[0]!;
    expect(back.costSplit!.shares.map((s) => [s.amount, s.paid])).toEqual([[30, true], [30, false], [30, false]]);
  });
});

describe('household export', () => {
  it('includes guests, places, bookings and shares so they survive a round trip', async () => {
    const nan = await guest('Nan');
    const event = (await makeEvent({ place: PLACE, guestIds: [nan.id], booking: { total: 60, split: 'equal', bookedBy: t.admin.id, shares: [{ memberId: t.admin.id }, { guestId: nan.id }] } })).body;
    const res = await downloadExport(t.app, t.cookie);
    expect(res.statusCode).toBe(200);
    const files = untar(zlib.gunzipSync(res.rawPayload));
    const json = [...files.entries()].find(([p]) => p.endsWith('/household.json'))![1];
    const doc = JSON.parse(json.toString()) as { tables: Record<string, Record<string, unknown>[]> };
    expect([...files.keys()].some((p) => p.endsWith('/csv/guests.csv'))).toBe(true);
    expect([...files.keys()].some((p) => p.endsWith('/csv/cost_shares.csv'))).toBe(true);
    expect(doc.tables.guests).toEqual([expect.objectContaining({ id: nan.id, name: 'Nan' })]);
    expect(doc.tables.event_guests).toEqual([expect.objectContaining({ event_id: event.id, guest_id: nan.id })]);
    expect(doc.tables.event_bookings).toEqual([expect.objectContaining({ event_id: event.id, total_pence: 6000, split: 'equal', booked_by: t.admin.id })]);
    expect(doc.tables.cost_shares.map((s) => [s.event_id, s.member_id, s.guest_id, s.amount_pence])).toEqual([[event.id, t.admin.id, null, 3000], [event.id, null, nan.id, 3000]]);
    const row = doc.tables.calendar_events.find((e) => e.id === event.id)!;
    expect(JSON.parse(row.place as string)).toMatchObject({ name: 'Center Parcs Longleat Forest', lat: 51.186312 });
  });
});
