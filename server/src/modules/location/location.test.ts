import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChildLocationSharing, EventOccurrence, GeocodeResult, LocationPrefs, MemberLocation, Place, PlaceReminder, TravelEstimate } from '@homewick/shared';
import type { Services } from '../../core/types.js';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { LOOKUPS_PER_RUN, createLocationEngine } from './engine.js';
import { estimateTravel, exitMarginM, geocodeCandidates, haversineM, matchPlaceByName, resolvePlace } from './geo.js';
import { destinationKey, leaveKey, planLeaveNow, type LeaveMember, type ResolvedDestination } from './leave.js';

/** The test household's home (see createTestApp). */
const HOME = { latitude: 51.4545, longitude: -2.5879 };
const M_PER_DEG_LAT = 111_195.08;
/** A point `metres` due north of home. */
const north = (metres: number) => ({ latitude: HOME.latitude + metres / M_PER_DEG_LAT, longitude: HOME.longitude });

const T0 = new Date('2026-12-06T16:30:00.000Z');
const minutes = (n: number) => n * 60_000;
const hours = (n: number) => n * 3_600_000;

type NotifyInput = Parameters<NonNullable<Services['notify']>['send']>[0];

let t: TestApp;
let sent: NotifyInput[];

const call = async <T = any>(cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) => {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T };
};

const optIn = (cookie: string, prefs: Partial<LocationPrefs> = {}) => call<LocationPrefs>(cookie, 'PUT', '/api/location/prefs', { sharing: true, ...prefs });
/** A child's sharing is turned on for them by an admin (0.9.1); then they choose the rest themselves. */
const optInChild = async (child: { cookie: string; member: { id: string } }, prefs: Partial<LocationPrefs> = {}) => {
  const allowed = await t.api('PUT', `/api/location/children/${child.member.id}`, { sharing: true });
  if (allowed.status !== 200) throw new Error(`could not turn on sharing for the child: ${JSON.stringify(allowed.body)}`);
  return call<LocationPrefs>(child.cookie, 'PUT', '/api/location/prefs', prefs);
};
const report = (cookie: string, point: { latitude: number; longitude: number }, extra: object = {}) =>
  call<{ location: MemberLocation | null }>(cookie, 'POST', '/api/location', { ...point, accuracyM: 20, ...extra });
const family = (cookie: string) => call<MemberLocation[]>(cookie, 'GET', '/api/location/family');
const storedPositions = () => (t.app.db.prepare('SELECT COUNT(*) AS n FROM location_last').get() as { n: number }).n;

async function displayCookie(): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

function occurrence(over: Partial<EventOccurrence> & { id: string; start: string }): EventOccurrence {
  const end = over.end ?? new Date(Date.parse(over.start) + hours(1)).toISOString();
  return {
    title: 'Football',
    description: '',
    location: 'Leisure centre',
    categoryId: null,
    memberIds: [],
    allDay: false,
    end,
    rrule: null,
    exdates: [],
    reminders: [],
    albumId: null, place: null, guestIds: [], booking: null,
    source: 'local',
    feedId: null,
    createdBy: null,
    createdAt: T0.toISOString(),
    updatedAt: T0.toISOString(),
    occurrenceId: `${over.id}:${over.start}`,
    occurrenceStart: over.start,
    occurrenceEnd: end,
    isRecurring: false,
    ...over,
  };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  t = await createTestApp();
  sent = [];
  t.app.services.notify = {
    send: async (input) => {
      sent.push(input);
    },
  };
});

afterEach(async () => {
  await t.close();
  vi.useRealTimers();
});

describe('opt-in', () => {
  it('is off by default and discards anything it is sent', async () => {
    const prefs = await t.api<LocationPrefs>('GET', '/api/location/prefs');
    expect(prefs.body).toMatchObject({ sharing: false, visibleToFamily: true, travelMode: 'drive', state: 'off', recipients: [], showOnDisplay: false, keptForHours: 24 });

    const res = await report(t.cookie, north(10));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ location: null });
    expect(storedPositions()).toBe(0);
    expect((await family(t.cookie)).body).toEqual([]);
    expect(t.app.services.location!.lastKnown(t.admin.id)).toBeNull();
  });

  it('stores only the last position once opted in, and deletes it on opt-out', async () => {
    expect((await optIn(t.cookie, { travelMode: 'cycle' })).body).toMatchObject({ sharing: true, visibleToFamily: true, travelMode: 'cycle', state: 'on' });

    const first = await report(t.cookie, north(5_000));
    expect(first.body.location).toMatchObject({ memberId: t.admin.id, placeId: null, label: 'Out and about', latitude: north(5_000).latitude });
    vi.setSystemTime(T0.getTime() + minutes(3));
    await report(t.cookie, north(6_000));
    expect(storedPositions()).toBe(1); // overwritten, no history
    expect(t.app.services.location!.lastKnown(t.admin.id)).toMatchObject({ latitude: north(6_000).latitude });

    // Partial update keeps the rest.
    const off = await call<LocationPrefs>(t.cookie, 'PUT', '/api/location/prefs', { sharing: false });
    expect(off.body).toMatchObject({ sharing: false, visibleToFamily: true, travelMode: 'cycle', state: 'off' });
    expect(storedPositions()).toBe(0);
    expect((await family(t.cookie)).body).toEqual([]);
    expect(t.app.services.location!.lastKnown(t.admin.id)).toBeNull();

    // Opting back in does not bring the old position back.
    await optIn(t.cookie);
    expect((await family(t.cookie)).body).toEqual([]);
  });

  it('ignores hopelessly vague, stale and out-of-order fixes', async () => {
    await optIn(t.cookie);
    expect((await report(t.cookie, north(5_000), { accuracyM: 2_000 })).body.location).toBeNull();
    expect((await report(t.cookie, north(5_000), { recordedAt: new Date(T0.getTime() - minutes(40)).toISOString() })).body.location).toBeNull();
    expect(storedPositions()).toBe(0);

    const good = await report(t.cookie, north(5_000), { recordedAt: new Date(T0.getTime() - minutes(1)).toISOString() });
    expect(good.body.location?.recordedAt).toBe(new Date(T0.getTime() - minutes(1)).toISOString());

    // Older than what we already hold: the stored position stays.
    const older = await report(t.cookie, north(9_000), { recordedAt: new Date(T0.getTime() - minutes(5)).toISOString() });
    expect(older.body.location?.latitude).toBe(north(5_000).latitude);

    // A phone clock running fast is clamped to now rather than trusted.
    const future = await report(t.cookie, north(7_000), { recordedAt: new Date(T0.getTime() + hours(2)).toISOString() });
    expect(future.body.location?.recordedAt).toBe(T0.toISOString());

    expect((await call(t.cookie, 'POST', '/api/location', { latitude: 123, longitude: 0 })).status).toBe(400);
  });
});

describe('places', () => {
  it('seeds Home from the household location once, and never resurrects it', async () => {
    const places = await t.api<Place[]>('GET', '/api/places');
    expect(places.body).toHaveLength(1);
    expect(places.body[0]).toMatchObject({ name: 'Home', kind: 'home', icon: '🏠', latitude: HOME.latitude, longitude: HOME.longitude, radiusM: 150 });
    expect((await t.api<Place[]>('GET', '/api/places')).body).toHaveLength(1);

    expect((await t.api('DELETE', `/api/places/${places.body[0].id}`)).body).toEqual({ ok: true });
    expect((await t.api<Place[]>('GET', '/api/places')).body).toEqual([]);
  });

  it('lets adults create, edit and delete places with sensible defaults; children cannot', async () => {
    const adult = await t.addMember({ name: 'Blake', role: 'adult' });
    const child = await t.addMember({ name: 'Sam', role: 'child' });

    const created = await call<Place>(adult.cookie, 'POST', '/api/places', { name: ' School ', kind: 'school', ...north(2_000) });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ name: 'School', kind: 'school', icon: '🏫', address: '', radiusM: 150 });

    const patched = await call<Place>(adult.cookie, 'PATCH', `/api/places/${created.body.id}`, { radiusM: 300, icon: '🎒' });
    expect(patched.body).toMatchObject({ name: 'School', radiusM: 300, icon: '🎒' });

    expect((await call(adult.cookie, 'POST', '/api/places', { name: 'Nowhere', latitude: 95, longitude: 0 })).status).toBe(400);
    expect((await call(adult.cookie, 'PATCH', '/api/places/nope', { name: 'x' })).status).toBe(404);

    expect((await call(child.cookie, 'POST', '/api/places', { name: 'Den', ...north(100) })).status).toBe(403);
    expect((await call(child.cookie, 'PATCH', `/api/places/${created.body.id}`, { name: 'Prison' })).status).toBe(403);
    expect((await call(child.cookie, 'DELETE', `/api/places/${created.body.id}`)).status).toBe(403);
    expect((await call<Place[]>(child.cookie, 'GET', '/api/places')).body.map((p) => p.name)).toEqual(['Home', 'School']);

    expect((await call(adult.cookie, 'DELETE', `/api/places/${created.body.id}`)).status).toBe(200);
    expect((await call<Place[]>(adult.cookie, 'GET', '/api/places')).body.map((p) => p.name)).toEqual(['Home']);

    const display = await displayCookie();
    expect((await call(display, 'GET', '/api/places')).body).toEqual([]);
    expect((await call(display, 'POST', '/api/places', { name: 'Hack', ...north(1) })).status).toBe(403);
  });

  it('relabels stored positions when a place is added or removed', async () => {
    await optIn(t.cookie);
    await report(t.cookie, north(2_010));
    expect((await family(t.cookie)).body[0].label).toBe('Near Home (2.0 km)');
    const school = await t.api<Place>('POST', '/api/places', { name: 'School', kind: 'school', ...north(2_000) });
    expect((await family(t.cookie)).body[0]).toMatchObject({ label: 'At School', placeId: school.body.id });
    await t.api('DELETE', `/api/places/${school.body.id}`);
    expect((await family(t.cookie)).body[0]).toMatchObject({ label: 'Near Home (2.0 km)', placeId: null });
    expect(sent).toEqual([]); // nobody moved, so nothing fires
  });
});

describe('geofences', () => {
  it('has hysteresis so jitter at the boundary does not flap', async () => {
    await optIn(t.cookie);
    const step = async (metres: number, extra: object = {}) => {
      vi.setSystemTime(Date.now() + minutes(1));
      return (await report(t.cookie, north(metres), extra)).body.location!;
    };

    expect((await step(900)).label).toBe('Near Home (0.9 km)');
    expect((await step(170)).placeId).toBeNull(); // outside the 150 m radius: not yet arrived
    const inside = await step(120);
    expect(inside.label).toBe('At Home');
    expect(inside.placeId).not.toBeNull();
    expect((await step(170)).label).toBe('At Home'); // jitter just past the edge
    expect((await step(195)).label).toBe('At Home');
    expect((await step(140)).label).toBe('At Home');
    expect((await step(320, { accuracyM: 300 })).label).toBe('At Home'); // too vague to say they have left
    expect((await step(320)).label).toBe('Near Home (0.3 km)'); // clearly outside now
    expect((await step(170)).label).toBe('Near Home (0.2 km)'); // and jitter does not bring them back
    expect((await step(100, { accuracyM: 900 })).placeId).toBeNull(); // nor does a very vague fix
    expect((await step(8_000)).label).toBe('Out and about');
  });

  it('resolvePlace picks the nearest of overlapping places and hands over between them', () => {
    const a = { id: 'a', ...north(0), radiusM: 150 };
    const b = { id: 'b', ...north(200), radiusM: 150 };
    expect(resolvePlace(north(60), [a, b], null)?.id).toBe('a');
    expect(resolvePlace(north(140), [a, b], null)?.id).toBe('b');
    expect(resolvePlace(north(140), [a, b], 'a')?.id).toBe('a'); // still inside a: stay
    expect(resolvePlace(north(180), [a, b], 'a')?.id).toBe('b'); // only in a's margin, squarely inside b
    expect(resolvePlace(north(-190), [a, b], 'a')?.id).toBe('a');
    expect(resolvePlace(north(-260), [a, b], 'a')).toBeNull();
    expect(exitMarginM(150, 20)).toBe(50);
    expect(exitMarginM(1_000, 20)).toBe(250);
    expect(Math.round(haversineM(north(0), north(1_000)))).toBe(1_000);
  });

  it('uses miles for imperial households', async () => {
    await t.api('PATCH', '/api/settings', { units: 'imperial' });
    await optIn(t.cookie);
    expect((await report(t.cookie, north(1_609))).body.location?.label).toBe('Near Home (1.0 mi)');
  });
});

describe('place reminders', () => {
  let home: Place;
  let shop: Place;
  const reminder = (cookie: string, body: object) => call<PlaceReminder>(cookie, 'POST', '/api/place-reminders', body);
  const reminders = async (cookie = t.cookie) => (await call<PlaceReminder[]>(cookie, 'GET', '/api/place-reminders')).body;
  const move = async (cookie: string, point: { latitude: number; longitude: number }, gapMin = 5) => {
    vi.setSystemTime(Date.now() + minutes(gapMin));
    return report(cookie, point);
  };
  const SHOP = north(3_000);
  const AWAY = north(1_500);

  beforeEach(async () => {
    home = (await t.api<Place[]>('GET', '/api/places')).body[0];
    shop = (await t.api<Place>('POST', '/api/places', { name: 'Tesco', kind: 'shop', ...SHOP })).body;
    await optIn(t.cookie);
  });

  it('fires a one-shot arrive reminder once, then switches it off', async () => {
    const r = await reminder(t.cookie, { placeId: shop.id, trigger: 'arrive', text: 'Buy stamps' });
    expect(r.body).toMatchObject({ memberId: t.admin.id, repeat: false, active: true, lastFiredAt: null, listId: null, createdBy: t.admin.id });

    await move(t.cookie, SHOP); // first ever fix: a starting point, not an arrival
    expect(sent).toHaveLength(0);
    await move(t.cookie, AWAY);
    await move(t.cookie, SHOP);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'system', title: '🛒 Buy stamps', body: "You've arrived at Tesco.", url: '/', memberIds: [t.admin.id], pref: 'placeReminders' });
    expect(sent[0].dedupeKey).toContain(r.body.id);

    const after = (await reminders())[0];
    expect(after.active).toBe(false);
    expect(after.lastFiredAt).toBe(new Date().toISOString());

    await move(t.cookie, AWAY);
    await move(t.cookie, SHOP);
    expect(sent).toHaveLength(1);
  });

  it('fires leave reminders, links a list, and does not fire for other members', async () => {
    t.app.services.lists = { all: () => [{ id: 'list1', name: 'Shopping' } as never] };
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    await optIn(blake.cookie);

    await reminder(t.cookie, { placeId: home.id, trigger: 'leave', text: 'Take the recycling out' });
    const withList = await reminder(t.cookie, { placeId: shop.id, trigger: 'arrive', text: 'Shopping time', listId: 'list1' });
    expect(withList.body.listId).toBe('list1');
    expect((await reminder(t.cookie, { placeId: shop.id, trigger: 'arrive', text: 'x', listId: 'gone' })).status).toBe(400);

    // Blake comes and goes: Alex's reminders stay quiet.
    await move(blake.cookie, HOME);
    await move(blake.cookie, AWAY);
    await move(blake.cookie, SHOP);
    expect(sent).toHaveLength(0);

    await move(t.cookie, HOME);
    await move(t.cookie, north(170)); // boundary jitter is not leaving
    expect(sent).toHaveLength(0);
    await move(t.cookie, AWAY);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'system', title: '🏠 Take the recycling out', body: "You've left Home.", url: '/', memberIds: [t.admin.id] });

    await move(t.cookie, SHOP);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ kind: 'list', title: '🛒 Shopping time', body: "You've arrived at Tesco — tap to open Shopping.", url: '/lists/list1', memberIds: [t.admin.id], pref: 'placeReminders' });
  });

  it('skips a leave reminder when we lost sight of them for hours, keeping it for next time', async () => {
    await reminder(t.cookie, { placeId: home.id, trigger: 'leave', text: 'Lock the back door' });
    await move(t.cookie, HOME);
    await move(t.cookie, AWAY, 5 * 60);
    expect(sent).toHaveLength(0);
    expect((await reminders())[0].active).toBe(true);
    await move(t.cookie, HOME);
    await move(t.cookie, AWAY);
    expect(sent).toHaveLength(1);
  });

  it('rate-limits repeating reminders to once every six hours', async () => {
    await reminder(t.cookie, { placeId: shop.id, trigger: 'arrive', text: 'Use the loyalty card', repeat: true });
    await move(t.cookie, AWAY);
    await move(t.cookie, SHOP);
    expect(sent).toHaveLength(1);
    const firstFired = (await reminders())[0];
    expect(firstFired).toMatchObject({ active: true, repeat: true });
    expect(firstFired.lastFiredAt).toBe(new Date().toISOString());

    await move(t.cookie, AWAY, 60);
    await move(t.cookie, SHOP, 60);
    expect(sent).toHaveLength(1); // two hours later: still resting

    await move(t.cookie, AWAY, 4 * 60);
    await move(t.cookie, SHOP, 10);
    expect(sent).toHaveLength(2); // over six hours since it last fired
    expect(sent[0].dedupeKey).not.toBe(sent[1].dedupeKey);

    // Switched off: silent.
    await call(t.cookie, 'PATCH', `/api/place-reminders/${firstFired.id}`, { active: false });
    await move(t.cookie, AWAY, 7 * 60);
    await move(t.cookie, SHOP, 10);
    expect(sent).toHaveLength(2);
  });

  it('does not let a reminder aimed at someone else show where they are when they share with nobody', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const pat = await t.addMember({ name: 'Pat', role: 'adult' });
    await optIn(blake.cookie, { shareWith: 'nobody' });
    const aimed = (await reminder(t.cookie, { memberId: blake.member.id, placeId: shop.id, trigger: 'arrive', text: 'milk', repeat: true })).body;
    const once = (await reminder(t.cookie, { memberId: blake.member.id, placeId: shop.id, trigger: 'arrive', text: 'stamps' })).body;
    const own = (await reminder(blake.cookie, { placeId: shop.id, trigger: 'arrive', text: 'my own' })).body;
    const seen = async (cookie: string, id: string) => (await reminders(cookie)).find((r) => r.id === id)!;

    await move(blake.cookie, AWAY);
    await move(blake.cookie, SHOP);
    // Blake's own reminder works; the ones other people set for them do not fire, and say nothing about the visit.
    expect(sent.map((n) => n.title)).toEqual(['🛒 my own']);
    expect(await seen(t.cookie, aimed.id)).toMatchObject({ lastFiredAt: null, active: true });
    expect(await seen(t.cookie, once.id)).toMatchObject({ lastFiredAt: null, active: true });
    expect(await seen(pat.cookie, aimed.id)).toMatchObject({ lastFiredAt: null, active: true });
    expect((await family(t.cookie)).body).toEqual([]);

    // Once Blake lets the grown-ups see them, the reminders fire; the person who set one sees it did, other grown-ups do not.
    await optIn(blake.cookie, { shareWith: 'adults' });
    await move(blake.cookie, AWAY, 7 * 60);
    await move(blake.cookie, SHOP, 10);
    expect(sent.map((n) => n.title).sort()).toEqual(['🛒 milk', '🛒 my own', '🛒 stamps']);
    expect(await seen(t.cookie, aimed.id)).toMatchObject({ lastFiredAt: new Date().toISOString() });
    expect(await seen(t.cookie, once.id)).toMatchObject({ active: false });
    expect(await seen(blake.cookie, once.id)).toMatchObject({ active: false });
    expect(await seen(pat.cookie, aimed.id)).toMatchObject({ lastFiredAt: null, active: true });
    expect(await seen(pat.cookie, once.id)).toMatchObject({ lastFiredAt: null, active: true });
    expect((await call<PlaceReminder>(t.cookie, 'PATCH', `/api/place-reminders/${aimed.id}`, { text: 'milk and eggs' })).body.lastFiredAt).not.toBeNull();
    expect((await call<PlaceReminder>(pat.cookie, 'PATCH', `/api/place-reminders/${aimed.id}`, { text: 'oat milk' })).body.lastFiredAt).toBeNull();

    // And when they stop sharing, the history is hidden from the person who set it as well.
    await optIn(blake.cookie, { shareWith: 'nobody' });
    expect(await seen(t.cookie, aimed.id)).toMatchObject({ lastFiredAt: null });
    expect(await seen(blake.cookie, aimed.id)).toMatchObject({ lastFiredAt: expect.any(String) });
  });

  it('moving or re-watching a reminder says nothing about when the person it was for got there', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const pat = await t.addMember({ name: 'Pat', role: 'adult' });
    await optIn(blake.cookie, { shareWith: 'nobody' });
    const set = async (text: string, repeat = false) => (await reminder(blake.cookie, { placeId: shop.id, trigger: 'arrive', text, repeat })).body;
    const moved = await set('moved', true);
    const repeated = await set('repeated');
    const toggled = await set('toggled');
    const replaced = await set('replaced');
    const waiting = (await reminder(blake.cookie, { placeId: home.id, trigger: 'arrive', text: 'waiting' })).body;
    await move(blake.cookie, AWAY);
    await move(blake.cookie, SHOP);
    expect(sent).toHaveLength(4);

    const patch = async (id: string, body: object) => (await call<PlaceReminder>(pat.cookie, 'PATCH', `/api/place-reminders/${id}`, body)).body;
    // Given to someone else: the old time does not come with it.
    expect(await patch(moved.id, { memberId: pat.member.id })).toMatchObject({ memberId: pat.member.id, lastFiredAt: null, active: true });
    // Every other change answers the same for a used-up reminder as for one still waiting.
    for (const body of [{ repeat: true }, { active: false }, { active: true }, { placeId: home.id }, { trigger: 'leave' }]) {
      const used = (await reminder(blake.cookie, { placeId: shop.id, trigger: 'arrive', text: 'used' })).body;
      await move(blake.cookie, AWAY, 7 * 60);
      await move(blake.cookie, SHOP, 10);
      const fresh = (await reminder(blake.cookie, { placeId: shop.id, trigger: 'arrive', text: 'fresh' })).body;
      const a = await patch(used.id, body);
      const b = await patch(fresh.id, body);
      expect({ active: a.active, lastFiredAt: a.lastFiredAt }, JSON.stringify(body)).toEqual({ active: b.active, lastFiredAt: b.lastFiredAt });
    }
    expect((await patch(repeated.id, { repeat: true })).active).toBe(true);
    expect((await patch(toggled.id, { active: false })).active).toBe(false);
    expect((await patch(replaced.id, { placeId: home.id })).active).toBe(true);
    expect((await patch(waiting.id, { text: 'still waiting' })).active).toBe(true);
    // A change of words alone keeps the record for the person it belongs to.
    const worded = (await reminder(blake.cookie, { placeId: shop.id, trigger: 'arrive', text: 'worded' })).body;
    await move(blake.cookie, AWAY, 7 * 60);
    await move(blake.cookie, SHOP, 10);
    await patch(worded.id, { text: 'new words', placeId: shop.id, trigger: 'arrive', repeat: false });
    expect((await reminders(blake.cookie)).find((r) => r.id === worded.id)).toMatchObject({ active: false, lastFiredAt: expect.any(String) });
  });

  it('sends an "anyone" reminder only for people who share their location with whoever set it', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    await optIn(blake.cookie, { shareWith: 'nobody' });
    const r = (await reminder(t.cookie, { memberId: null, placeId: shop.id, trigger: 'arrive', text: 'Pick up the parcel' })).body;
    await move(blake.cookie, AWAY);
    await move(blake.cookie, SHOP);
    expect(sent).toHaveLength(0);
    expect((await reminders()).find((x) => x.id === r.id)).toMatchObject({ lastFiredAt: null, active: true });
    await optIn(blake.cookie, { shareWith: 'adults' });
    await move(blake.cookie, AWAY);
    await move(blake.cookie, SHOP);
    expect(sent).toHaveLength(1);
    expect((await reminders()).find((x) => x.id === r.id)!.lastFiredAt).not.toBeNull();
  });

  it('sends an "anyone" reminder to whoever gets there first', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    await optIn(blake.cookie);
    const r = await reminder(t.cookie, { memberId: null, placeId: shop.id, trigger: 'arrive', text: 'Pick up the parcel' });
    expect(r.body.memberId).toBeNull();

    await move(t.cookie, AWAY);
    await move(blake.cookie, AWAY);
    await move(blake.cookie, SHOP);
    expect(sent).toHaveLength(1);
    expect(sent[0].memberIds).toEqual([blake.member.id]);

    await move(t.cookie, SHOP);
    expect(sent).toHaveLength(1); // already done by Blake
    expect((await reminders())[0].active).toBe(false);
  });

  it('keeps reminders waiting when notifications are unavailable', async () => {
    await reminder(t.cookie, { placeId: shop.id, trigger: 'arrive', text: 'Buy stamps' });
    t.app.services.notify = undefined;
    await move(t.cookie, AWAY);
    await move(t.cookie, SHOP);
    expect((await reminders())[0]).toMatchObject({ active: true, lastFiredAt: null });
  });

  it('lets members manage their own reminders and adults manage any', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const kit = await t.addMember({ name: 'Kit', role: 'child' });

    const own = await reminder(sam.cookie, { placeId: home.id, trigger: 'arrive', text: 'Feed the cat', repeat: true });
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ memberId: sam.member.id, createdBy: sam.member.id, repeat: true });

    // Children: only for themselves.
    expect((await reminder(sam.cookie, { memberId: kit.member.id, placeId: home.id, trigger: 'arrive', text: 'Tidy my room' })).status).toBe(403);
    expect((await reminder(sam.cookie, { memberId: null, placeId: home.id, trigger: 'arrive', text: 'Give Sam sweets' })).status).toBe(403);
    expect((await reminder(sam.cookie, { placeId: 'nope', trigger: 'arrive', text: 'x' })).status).toBe(404);
    expect((await reminder(sam.cookie, { placeId: home.id, trigger: 'sometimes', text: 'x' })).status).toBe(400);

    const forKit = await reminder(blake.cookie, { memberId: kit.member.id, placeId: home.id, trigger: 'leave', text: 'PE kit' });
    const forAnyone = await reminder(blake.cookie, { memberId: null, placeId: shop.id, trigger: 'arrive', text: 'Milk' });
    expect(forKit.body).toMatchObject({ memberId: kit.member.id, createdBy: blake.member.id });

    // Children see their own and the "anyone" ones; adults see everything.
    expect((await reminders(sam.cookie)).map((r) => r.text).sort()).toEqual(['Feed the cat', 'Milk']);
    expect((await reminders(kit.cookie)).map((r) => r.text).sort()).toEqual(['Milk', 'PE kit']);
    expect(await reminders(blake.cookie)).toHaveLength(3);

    expect((await call(sam.cookie, 'PATCH', `/api/place-reminders/${forKit.body.id}`, { text: 'Nothing' })).status).toBe(403);
    expect((await call(sam.cookie, 'DELETE', `/api/place-reminders/${forKit.body.id}`)).status).toBe(403);
    expect((await call(sam.cookie, 'DELETE', `/api/place-reminders/${forAnyone.body.id}`)).status).toBe(403);
    expect((await call(sam.cookie, 'PATCH', `/api/place-reminders/${own.body.id}`, { memberId: kit.member.id })).status).toBe(403);

    const edited = await call<PlaceReminder>(sam.cookie, 'PATCH', `/api/place-reminders/${own.body.id}`, { text: 'Feed the cat and the fish', active: false });
    expect(edited.body).toMatchObject({ text: 'Feed the cat and the fish', active: false, repeat: true, memberId: sam.member.id });

    // Adults (not just admins) can manage anyone's.
    const moved = await call<PlaceReminder>(blake.cookie, 'PATCH', `/api/place-reminders/${own.body.id}`, { memberId: kit.member.id, trigger: 'leave' });
    expect(moved.body).toMatchObject({ memberId: kit.member.id, trigger: 'leave' });
    expect((await call(blake.cookie, 'DELETE', `/api/place-reminders/${forKit.body.id}`)).body).toEqual({ ok: true });
    expect((await call(blake.cookie, 'DELETE', `/api/place-reminders/${forKit.body.id}`)).status).toBe(404);

    // Deleting a place takes its reminders with it.
    await t.api('DELETE', `/api/places/${shop.id}`);
    expect((await reminders(blake.cookie)).map((r) => r.text)).toEqual(['Feed the cat and the fish']);

    const display = await displayCookie();
    expect((await call(display, 'GET', '/api/place-reminders')).body).toEqual([]);
    expect((await reminder(display, { placeId: home.id, trigger: 'arrive', text: 'x' })).status).toBe(403);
    expect((await call(display, 'POST', '/api/location', north(1))).status).toBe(403);
    expect((await call(display, 'PUT', '/api/location/prefs', { sharing: true })).status).toBe(403);
    expect((await call(display, 'GET', '/api/location/prefs')).body).toEqual({ sharing: false, visibleToFamily: true, travelMode: 'drive' });
  });
});

describe('GET /api/location/family privacy', () => {
  it('shows coordinates to the member and to adults, labels only to children and displays', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    const display = await displayCookie();
    await t.api('POST', '/api/places', { name: 'School', kind: 'school', ...north(2_000) });

    await optIn(t.cookie, { shareWith: 'everyone', showOnDisplay: true }); // Alex: visible, and on the wall display
    await optIn(blake.cookie, { visibleToFamily: false }); // Blake: sharing, but private
    await optInChild(sam, { shareWith: 'everyone', showOnDisplay: true }); // Sam: visible, and on the wall display
    // Kit never opted in.
    await report(t.cookie, north(20));
    await report(blake.cookie, north(700));
    await report(sam.cookie, north(2_030));
    expect((await report(kit.cookie, north(50))).body.location).toBeNull();

    const byMember = (list: MemberLocation[]) => Object.fromEntries(list.map((l) => [l.memberId, l]));

    // Admin: sees Sam with coordinates, not private Blake, not Kit.
    const asAdmin = (await family(t.cookie)).body;
    expect(asAdmin.map((l) => l.memberId)).toEqual([t.admin.id, sam.member.id]);
    expect(byMember(asAdmin)[sam.member.id]).toMatchObject({ label: 'At School', latitude: north(2_030).latitude, longitude: HOME.longitude });
    expect(byMember(asAdmin)[t.admin.id]).toMatchObject({ label: 'At Home', latitude: north(20).latitude });

    // Blake (adult, private): sees themself in full, plus the visible two with coordinates.
    const asBlake = byMember((await family(blake.cookie)).body);
    expect(Object.keys(asBlake).sort()).toEqual([t.admin.id, blake.member.id, sam.member.id].sort());
    expect(asBlake[blake.member.id]).toMatchObject({ label: 'Near Home (0.7 km)', latitude: north(700).latitude });
    expect(asBlake[t.admin.id].latitude).not.toBeNull();

    // Sam (child): own coordinates, labels only for others, no private Blake.
    const asSam = byMember((await family(sam.cookie)).body);
    expect(Object.keys(asSam).sort()).toEqual([t.admin.id, sam.member.id].sort());
    expect(asSam[sam.member.id].latitude).toBe(north(2_030).latitude);
    expect(asSam[t.admin.id]).toMatchObject({ label: 'At Home', latitude: null, longitude: null });
    expect(asSam[t.admin.id].placeId).not.toBeNull();

    // Kit (child, not sharing): labels only.
    const asKit = (await family(kit.cookie)).body;
    expect(asKit.map((l) => l.memberId)).toEqual([t.admin.id, sam.member.id]);
    expect(asKit.every((l) => l.latitude === null && l.longitude === null)).toBe(true);

    // Wall display: only a coarse "At home" / "Out" for those who chose it — never the place or a position.
    const onDisplay = (await family(display)).body;
    expect(onDisplay.map((l) => [l.memberId, l.label, l.placeId, l.latitude, l.longitude])).toEqual([
      [t.admin.id, 'At home', null, null, null],
      [sam.member.id, 'Out', null, null, null],
    ]);

    // Hiding from the family takes effect at once.
    await call(sam.cookie, 'PUT', '/api/location/prefs', { visibleToFamily: false });
    expect((await family(t.cookie)).body.map((l) => l.memberId)).toEqual([t.admin.id]);
    expect((await family(sam.cookie)).body.map((l) => l.memberId).sort()).toEqual([t.admin.id, sam.member.id].sort());
  });

  it('omits positions older than twelve hours', async () => {
    await optIn(t.cookie);
    await report(t.cookie, north(20));
    vi.setSystemTime(T0.getTime() + hours(11));
    expect((await family(t.cookie)).body).toHaveLength(1);
    vi.setSystemTime(T0.getTime() + hours(13));
    expect((await family(t.cookie)).body).toEqual([]);
    expect(t.app.services.location!.lastKnown(t.admin.id)).toBeNull();
  });
});

describe('travel estimates', () => {
  it('estimates by mode from distance alone', () => {
    // 10 km as the crow flies ≈ 13.5 km travelled.
    expect(estimateTravel(10, 'drive')).toEqual({ distanceKm: 13.5, minutes: 26 }); // 8 km @30 + 5.5 km @55 + 4 parking
    expect(estimateTravel(10, 'walk')).toEqual({ distanceKm: 13.5, minutes: 169 });
    expect(estimateTravel(10, 'cycle')).toEqual({ distanceKm: 13.5, minutes: 56 });
    expect(estimateTravel(10, 'transit')).toEqual({ distanceKm: 13.5, minutes: 45 });
    expect(estimateTravel(2, 'drive')).toEqual({ distanceKm: 2.7, minutes: 9 });
    expect(estimateTravel(100, 'drive').minutes).toBe(122); // 16 + 34.9 + 67.1 + 4
    // Longer journeys never come out quicker.
    let last = 0;
    for (let km = 0.5; km < 120; km += 0.5) {
      const m = estimateTravel(km, 'drive').minutes;
      expect(m).toBeGreaterThanOrEqual(last);
      last = m;
    }
  });

  it('matches saved places by name and builds sensible geocoder queries', () => {
    const places = [
      { name: 'Home', address: '1 Homewick Lane' },
      { name: 'School', address: '' },
      { name: 'Tesco Eastville', address: '' },
      { name: 'Swimming pool', address: '' },
    ];
    expect(matchPlaceByName('school', places)?.name).toBe('School');
    expect(matchPlaceByName('1 Homewick Lane', places)?.name).toBe('Home');
    expect(matchPlaceByName('School field (bring boots)', places)?.name).toBe('School');
    expect(matchPlaceByName('Tesco', places)?.name).toBe('Tesco Eastville');
    expect(matchPlaceByName('Preschool', places)).toBeNull();
    expect(matchPlaceByName('  ', places)).toBeNull();

    expect(geocodeCandidates('Hippodrome, St Augustines Parade, Bristol bs1 4uz')).toEqual([
      { query: 'BS1 4UZ', precise: true },
      { query: 'Hippodrome, St Augustines Parade, Bristol bs1 4uz', precise: true },
      { query: 'Bristol', precise: false },
      { query: 'St Augustines Parade', precise: false },
    ]);
    expect(geocodeCandidates('Bath')).toEqual([{ query: 'Bath', precise: true }]);
  });

  describe('GET /api/location/travel', () => {
    const start = new Date(T0.getTime() + hours(2)).toISOString();
    let searches: string[];
    let results: Record<string, GeocodeResult[]>;
    let events: EventOccurrence[];
    const travel = (cookie: string, eventId: string, occurrenceStart?: string) =>
      call<TravelEstimate>(cookie, 'GET', `/api/location/travel?eventId=${eventId}${occurrenceStart ? `&occurrenceStart=${encodeURIComponent(occurrenceStart)}` : ''}`);

    beforeEach(() => {
      searches = [];
      results = {};
      events = [
        occurrence({ id: 'ev-centre', start, location: 'Leisure centre' }),
        occurrence({ id: 'ev-school', start, location: 'School hall', title: 'Parents evening' }),
        occurrence({ id: 'ev-none', start, location: '' }),
        occurrence({ id: 'ev-mystery', start, location: 'Somewhere secret' }),
        occurrence({ id: 'ev-town', start, location: 'The Old Barn, Smalltown' }),
        occurrence({ id: 'ev-allday', start: '2026-12-07', end: '2026-12-07', allDay: true, location: 'Leisure centre' }),
      ];
      t.app.services.events = {
        occurrences: (from, to) =>
          events.filter((e) => (e.allDay ? e.occurrenceStart >= from.slice(0, 10) && e.occurrenceStart <= to.slice(0, 10) : Date.parse(e.occurrenceEnd) >= Date.parse(from) && Date.parse(e.occurrenceStart) <= Date.parse(to))),
      };
      t.app.services.geocode = {
        search: async (query) => {
          searches.push(query);
          return results[query] ?? [];
        },
      };
      results['Leisure centre'] = [
        { name: 'Leisure Centre, Farawayshire', latitude: 57, longitude: -3 },
        { name: 'Leisure Centre, Bristol', ...north(10_000) },
      ];
    });

    it('is unavailable until the caller shares a position', async () => {
      expect((await travel(t.cookie, 'ev-centre', start)).body).toEqual({ available: false, distanceKm: null, minutes: null, mode: 'drive', leaveAt: null });
      await optIn(t.cookie, { travelMode: 'cycle' });
      expect((await travel(t.cookie, 'ev-centre', start)).body).toEqual({ available: false, distanceKm: null, minutes: null, mode: 'cycle', leaveAt: null });
      expect((await call(t.cookie, 'GET', '/api/location/travel')).status).toBe(400);
      expect(searches).toEqual([]);
    });

    it('geocodes the event location (nearest match to home), caches it, and estimates for each mode', async () => {
      await optIn(t.cookie);
      await report(t.cookie, HOME);

      const drive = (await travel(t.cookie, 'ev-centre', start)).body;
      expect(drive).toEqual({
        available: true,
        distanceKm: 13.5,
        minutes: 26,
        mode: 'drive',
        leaveAt: new Date(Date.parse(start) - minutes(26 + 5)).toISOString(),
      });

      for (const [mode, mins] of [['walk', 169], ['cycle', 56], ['transit', 45]] as const) {
        await call(t.cookie, 'PUT', '/api/location/prefs', { travelMode: mode });
        const est = (await travel(t.cookie, 'ev-centre', start)).body;
        expect(est).toMatchObject({ available: true, distanceKm: 13.5, minutes: mins, mode });
        expect(est.leaveAt).toBe(new Date(Date.parse(start) - minutes(mins + 5)).toISOString());
      }
      expect(searches).toEqual(['Leisure centre']); // one lookup, then our own cache

      // Without occurrenceStart: the next occurrence. All-day events have no leave time.
      expect((await travel(t.cookie, 'ev-centre')).body).toMatchObject({ available: true, minutes: 45 });
      expect((await travel(t.cookie, 'ev-allday', '2026-12-07')).body).toMatchObject({ available: true, minutes: 45, leaveAt: null });

      // The service other modules use agrees.
      expect(await t.app.services.location!.travelMinutes(t.admin.id, 'Leisure centre')).toBe(45);
      expect(await t.app.services.location!.travelMinutes(t.admin.id, 'Somewhere secret')).toBeNull();
    });

    it('prefers a saved place whose name matches, without geocoding', async () => {
      await t.api('POST', '/api/places', { name: 'School', kind: 'school', ...north(2_000) });
      await optIn(t.cookie);
      await report(t.cookie, HOME);
      expect((await travel(t.cookie, 'ev-school', start)).body).toMatchObject({ available: true, distanceKm: 2.7, minutes: 9, mode: 'drive' });
      expect(searches).toEqual([]);

      // Already there: nothing to travel.
      vi.setSystemTime(T0.getTime() + minutes(2));
      await report(t.cookie, north(1_990));
      expect((await travel(t.cookie, 'ev-school', start)).body).toMatchObject({ available: true, distanceKm: 0, minutes: 0 });
    });

    it('is unavailable when anything is unknown, and remembers failed lookups', async () => {
      await optIn(t.cookie);
      await report(t.cookie, HOME);
      const unknown = { available: false, distanceKm: null, minutes: null, mode: 'drive', leaveAt: null };

      expect((await travel(t.cookie, 'ev-none', start)).body).toEqual(unknown); // no location
      expect((await travel(t.cookie, 'ev-missing', start)).body).toEqual(unknown); // no such event
      expect((await travel(t.cookie, 'ev-centre', new Date(Date.parse(start) + hours(5)).toISOString())).body).toEqual(unknown); // no such occurrence
      expect(searches).toEqual([]);

      expect((await travel(t.cookie, 'ev-mystery', start)).body).toEqual(unknown);
      expect((await travel(t.cookie, 'ev-mystery', start)).body).toEqual(unknown);
      expect(searches).toEqual(['Somewhere secret']); // the miss was cached

      // Only the town could be found and it is on the doorstep: too vague to time.
      results['Smalltown'] = [{ name: 'Smalltown', ...north(2_500) }];
      expect((await travel(t.cookie, 'ev-town', start)).body).toEqual(unknown);
      // …but fine for a proper journey.
      vi.setSystemTime(T0.getTime() + minutes(2));
      await report(t.cookie, north(-20_000));
      expect((await travel(t.cookie, 'ev-town', start)).body).toMatchObject({ available: true, distanceKm: 30.4 });

      // A geocoder that throws never breaks the request.
      t.app.services.geocode = { search: async () => Promise.reject(new Error('offline')) };
      events.push(occurrence({ id: 'ev-new', start, location: 'Brand new place' }));
      const res = await travel(t.cookie, 'ev-new', start);
      expect(res.status).toBe(200);
      expect(res.body).toEqual(unknown);

      // No calendar service, or a display: unavailable rather than an error.
      t.app.services.events = undefined;
      expect((await travel(t.cookie, 'ev-centre', start)).body).toEqual(unknown);
      expect((await travel(await displayCookie(), 'ev-centre', start)).body).toEqual(unknown);
    });
  });
});

describe('time to leave', () => {
  const start = new Date(T0.getTime() + hours(1)); // 17:30 London
  const centre: ResolvedDestination = { name: 'Leisure centre', ...north(10_000), placeId: null, radiusM: null, precise: true };
  const alex: LeaveMember = { memberId: 'alex', ...HOME, placeId: 'home', mode: 'drive' };
  // 26 min by car → leave 31 minutes before the start.
  const leaveAt = start.getTime() - minutes(31);
  const plan = (now: number, over: Partial<Parameters<typeof planLeaveNow>[0]> = {}) =>
    planLeaveNow({
      now: new Date(now),
      members: [alex],
      occurrences: [occurrence({ id: 'ev1', start: start.toISOString() })],
      destinations: new Map([[destinationKey('Leisure centre'), centre]]),
      alreadySent: new Set(),
      ...over,
    });

  it('plans a nudge only around the moment to set off (pure, fixed clock)', () => {
    expect(plan(leaveAt - minutes(20))).toEqual([]);
    expect(plan(leaveAt - minutes(1))).toEqual([]);
    const due = plan(leaveAt);
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({
      key: leaveKey('alex', `ev1:${start.toISOString()}`),
      memberId: 'alex',
      eventId: 'ev1',
      title: 'Football',
      minutes: 26,
      distanceKm: 13.5,
      mode: 'drive',
      leaveAt: new Date(leaveAt).toISOString(),
    });
    expect(plan(leaveAt - 20_000)).toHaveLength(1); // the minute tick may land a few seconds early
    expect(plan(leaveAt + minutes(8))).toHaveLength(1); // position turned up late: still worth saying
    expect(plan(leaveAt + minutes(11))).toEqual([]); // too late to be useful
    expect(plan(leaveAt, { alreadySent: new Set([due[0].key]) })).toEqual([]);
  });

  it('skips people who are not involved, already there, close by, or whose destination is unknown', () => {
    const ev = (over: Partial<EventOccurrence>) => [occurrence({ id: 'ev1', start: start.toISOString(), ...over })];
    expect(plan(leaveAt, { occurrences: ev({ memberIds: ['someone-else'] }) })).toEqual([]);
    expect(plan(leaveAt, { occurrences: ev({ memberIds: ['alex', 'someone-else'] }) })).toHaveLength(1);
    expect(plan(leaveAt, { occurrences: ev({ location: '  ' }) })).toEqual([]);
    expect(plan(leaveAt, { occurrences: ev({ allDay: true, start: '2026-12-06', occurrenceStart: '2026-12-06' }) })).toEqual([]);
    expect(plan(leaveAt, { destinations: new Map([[destinationKey('Leisure centre'), null]]) })).toEqual([]);
    expect(plan(leaveAt, { destinations: new Map() })).toEqual([]);

    // Already at the destination (by place, or simply standing next to it).
    for (const there of [{ ...alex, ...north(9_950), placeId: null }, { ...alex, placeId: 'centre' }]) {
      for (let m = 0; m <= 60; m += 1) {
        expect(plan(start.getTime() - minutes(m), { members: [there], destinations: new Map([[destinationKey('Leisure centre'), { ...centre, placeId: 'centre' }]]) })).toEqual([]);
      }
    }
    // A two-minute stroll never needs a nudge.
    const stroller = { ...alex, ...north(9_850), placeId: null, mode: 'walk' as const };
    for (let m = 0; m <= 60; m += 1) expect(plan(start.getTime() - minutes(m), { members: [stroller] })).toEqual([]);

    // Each member gets their own timing: the walker should have left long ago, the cyclist leaves earlier than the driver.
    const cyclist = { ...alex, memberId: 'blake', mode: 'cycle' as const };
    expect(plan(leaveAt, { members: [alex, cyclist] }).map((n) => n.memberId)).toEqual(['alex']);
    expect(plan(start.getTime() - minutes(61), { members: [alex, cyclist] }).map((n) => [n.memberId, n.minutes])).toEqual([['blake', 56]]);
    // Events more than three hours off are not considered yet.
    const walker = { ...alex, mode: 'walk' as const }; // 169 min → leave 174 min before
    expect(plan(start.getTime() - minutes(174), { members: [walker] })).toHaveLength(1);
    expect(plan(start.getTime() - minutes(181), { members: [{ ...walker, ...north(-500) }] })).toEqual([]);
  });

  it('the job notifies each sharing member exactly once, at the right time', async () => {
    const engine = createLocationEngine(t.app);
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('POST', '/api/places', { name: 'Leisure centre', ...north(10_000) });
    const searches: string[] = [];
    t.app.services.geocode = {
      search: async (query) => {
        searches.push(query);
        return [];
      },
    };
    t.app.services.events = {
      occurrences: (from, to) =>
        [
          occurrence({ id: 'ev1', start: start.toISOString(), memberIds: [t.admin.id, sam.member.id] }),
          occurrence({ id: 'ev2', start: start.toISOString(), title: 'Mystery tour', location: 'Somewhere secret' }),
        ].filter((e) => Date.parse(e.occurrenceEnd) >= Date.parse(from) && Date.parse(e.occurrenceStart) <= Date.parse(to)),
    };

    await optIn(t.cookie); // Alex: at home, driving
    await report(t.cookie, HOME);
    await optIn(blake.cookie); // Blake: sharing but not involved
    await report(blake.cookie, HOME);
    await report(sam.cookie, HOME); // Sam: involved but never opted in

    const ticks: number[] = [];
    for (let now = T0.getTime(); now <= start.getTime() + minutes(5); now += minutes(1)) {
      vi.setSystemTime(now);
      const nudges = await engine.runLeaveNow(new Date(now));
      if (nudges.length) ticks.push(now);
    }

    expect(ticks).toEqual([leaveAt]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      kind: 'event',
      title: 'Time to leave for Football',
      body: 'About 26 min by car — it starts at 17:30.',
      url: '/calendar?date=2026-12-06',
      memberIds: [t.admin.id],
      pref: 'leaveNowReminders',
      dedupeKey: leaveKey(t.admin.id, `ev1:${start.toISOString()}`),
      // Nothing left to leave for once it has begun, so the notice goes by itself then.
      expiresAt: start.toISOString(),
    });
    expect(searches).toEqual(['Somewhere secret']); // the unknown place was looked up once, not every minute
  });

  it('does not nudge someone already at the destination, and copes without calendar or notifications', async () => {
    const engine = createLocationEngine(t.app);
    const centrePlace = (await t.api<Place>('POST', '/api/places', { name: 'Leisure centre', ...north(10_000) })).body;
    t.app.services.events = { occurrences: () => [occurrence({ id: 'ev1', start: start.toISOString() })] };
    await optIn(t.cookie, { travelMode: 'transit' });
    await report(t.cookie, north(10_020));
    expect((await family(t.cookie)).body[0].placeId).toBe(centrePlace.id);
    for (let now = T0.getTime(); now < start.getTime(); now += minutes(1)) expect(await engine.runLeaveNow(new Date(now))).toEqual([]);

    // Back home, on the bus: 45 min → leave 50 minutes before.
    vi.setSystemTime(T0.getTime() + minutes(1));
    await report(t.cookie, HOME);
    const due = new Date(start.getTime() - minutes(50));
    t.app.services.notify = undefined;
    expect(await engine.runLeaveNow(due)).toEqual([]);
    t.app.services.notify = { send: async (input) => void sent.push(input) };
    t.app.services.events = undefined;
    expect(await engine.runLeaveNow(due)).toEqual([]);
    t.app.services.events = { occurrences: () => [occurrence({ id: 'ev1', start: start.toISOString() })] };
    await t.api('PATCH', '/api/settings', { timeFormat: '12h' });
    expect(await engine.runLeaveNow(due)).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({ body: 'About 45 min by public transport — it starts at 5:30 pm.', pref: 'leaveNowReminders' });
    expect(await engine.runLeaveNow(new Date(due.getTime() + minutes(1)))).toEqual([]);
  });
});

/* ───────────── Safeguards: who receives it, pausing, retention, no covert tracking ───────────── */

describe('nobody can switch on another grown-up’s sharing; a child’s is the parents’ decision', () => {
  it('a child’s sharing is off, the child cannot turn it on, and only an admin can', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const finn = await t.addMember({ name: 'Finn', role: 'child' });
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    const url = `/api/location/children/${finn.member.id}`;

    // Off to begin with, and the child cannot turn it on (alone or along with other changes).
    expect((await call<LocationPrefs>(finn.cookie, 'GET', '/api/location/prefs')).body).toMatchObject({ sharing: false, state: 'off', needsParent: true });
    expect((await optIn(finn.cookie)).status).toBe(403);
    expect((await optIn(finn.cookie, { shareWith: 'everyone' })).status).toBe(403);
    expect((await call(finn.cookie, 'PUT', '/api/location/prefs', { visibleToFamily: true })).status).toBe(200);
    expect((await call<LocationPrefs>(finn.cookie, 'GET', '/api/location/prefs')).body.sharing).toBe(false);
    expect((await report(finn.cookie, north(10))).body.location).toBeNull();
    expect(storedPositions()).toBe(0);

    // Not another child, not a grown-up who is not an admin, not a wall display: only an admin. And only for a child.
    expect((await call(kit.cookie, 'PUT', url, { sharing: true })).status).toBe(403);
    expect((await call(finn.cookie, 'PUT', url, { sharing: true })).status).toBe(403);
    expect((await call(blake.cookie, 'PUT', url, { sharing: true })).status).toBe(403);
    expect((await call(blake.cookie, 'GET', '/api/location/children')).status).toBe(403);
    expect((await call(await displayCookie(), 'PUT', url, { sharing: true })).status).toBe(403);
    expect((await t.api('PUT', `/api/location/children/${blake.member.id}`, { sharing: true })).status).toBe(400);
    expect((await t.api('PUT', `/api/location/children/${t.admin.id}`, { sharing: true })).status).toBe(400);
    expect((await t.api('PUT', '/api/location/children/nobody', { sharing: true })).status).toBe(404);
    expect((await t.api('PUT', url, { sharing: true, shareWith: 'everyone' })).status).toBe(400);
    expect((await call<LocationPrefs>(blake.cookie, 'GET', '/api/location/prefs')).body.sharing).toBe(false);
    expect((await call<LocationPrefs>(finn.cookie, 'GET', '/api/location/prefs')).body.sharing).toBe(false);

    // The admin turns it on: the child is told, shares with the grown-ups only, and it shows in the list.
    sent = [];
    const on = await t.api<ChildLocationSharing[]>('PUT', url, { sharing: true });
    expect(on.status).toBe(200);
    expect(on.body).toEqual([
      { memberId: finn.member.id, name: 'Finn', sharing: true, state: 'on', shareWith: 'adults' },
      { memberId: kit.member.id, name: 'Kit', sharing: false, state: 'off', shareWith: 'adults' },
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'system', title: 'Location sharing is on', memberIds: [finn.member.id], url: '/settings/location' });
    expect(sent[0]!.body).toBe('Alex turned on location sharing for you. You can turn it off in Settings → Location.');
    const mine = (await call<LocationPrefs>(finn.cookie, 'GET', '/api/location/prefs')).body;
    expect(mine).toMatchObject({ sharing: true, state: 'on', shareWith: 'adults' });
    expect(mine.needsParent).toBeUndefined();
    expect(mine.recipients!.map((r) => r.memberId).sort()).toEqual([t.admin.id, blake.member.id].sort());
    expect((await report(finn.cookie, north(10))).body.location).not.toBeNull();
    // Turning on what is already on changes nothing and tells nobody again.
    await t.api('PUT', url, { sharing: true });
    expect(sent).toHaveLength(1);

    // The child can pause and resume, choose who receives it, and turn it off. Off deletes the position at once.
    expect((await call<LocationPrefs>(finn.cookie, 'PUT', '/api/location/prefs', { pauseMinutes: 60 })).body.state).toBe('paused');
    expect((await call<LocationPrefs>(finn.cookie, 'PUT', '/api/location/prefs', { pauseMinutes: 0 })).body.state).toBe('on');
    expect((await call<LocationPrefs>(finn.cookie, 'PUT', '/api/location/prefs', { shareWith: 'nobody' })).body.shareWith).toBe('nobody');
    await report(finn.cookie, north(10));
    expect(storedPositions()).toBe(1);
    expect((await call<LocationPrefs>(finn.cookie, 'PUT', '/api/location/prefs', { sharing: false })).body).toMatchObject({ sharing: false, state: 'off', needsParent: true });
    expect(storedPositions()).toBe(0);
    // Having turned it off, the child cannot turn it back on: that is the admin's decision again.
    expect((await optIn(finn.cookie)).status).toBe(403);

    // An admin can turn it off too, and the child is told.
    await t.api('PUT', url, { sharing: true });
    await report(finn.cookie, north(10));
    sent = [];
    const off = await t.api<ChildLocationSharing[]>('PUT', url, { sharing: false });
    expect(off.body.find((c) => c.memberId === finn.member.id)).toMatchObject({ sharing: false, state: 'off' });
    expect(sent[0]).toMatchObject({ title: 'Location sharing is off', memberIds: [finn.member.id] });
    expect(storedPositions()).toBe(0);
  });

  it('has no way for an admin to change anyone’s prefs through the prefs route, and the child stays off', async () => {
    const finn = await t.addMember({ name: 'Finn', role: 'child' });
    const display = await displayCookie();
    // The prefs route only ever changes the caller's own prefs; naming someone else is refused outright.
    expect((await call(t.cookie, 'PUT', '/api/location/prefs', { sharing: true, memberId: finn.member.id })).status).toBe(400);
    expect((await call(t.cookie, 'PATCH', `/api/members/${finn.member.id}`, { sharing: true })).status).not.toBe(500);
    expect((await call(display, 'PUT', '/api/location/prefs', { sharing: true })).status).toBe(403);
    expect((await t.app.inject({ method: 'PUT', url: '/api/location/prefs', payload: { sharing: true } })).statusCode).toBe(401);
    expect((await call<LocationPrefs>(finn.cookie, 'GET', '/api/location/prefs')).body).toMatchObject({ sharing: false, state: 'off' });
    expect((await report(finn.cookie, north(10))).body.location).toBeNull();
    expect(storedPositions()).toBe(0);
    // The admin's own prefs did not change either (the refused call saved nothing).
    expect((await t.api<LocationPrefs>('GET', '/api/location/prefs')).body.sharing).toBe(false);
  });
});

describe('who receives it', () => {
  it('everyone / the grown-ups / chosen people / nobody, with the list the person sees', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    await optIn(t.cookie, { shareWith: 'everyone' });
    await report(t.cookie, north(5_000));
    const sees = async (cookie: string) => (await family(cookie)).body.find((l) => l.memberId === t.admin.id) ?? null;

    // Everyone: grown-ups see the position, children only the label.
    let prefs = (await t.api<LocationPrefs>('GET', '/api/location/prefs')).body;
    expect(prefs.recipients).toEqual([
      { memberId: blake.member.id, sees: 'map' },
      { memberId: sam.member.id, sees: 'place' },
      { memberId: kit.member.id, sees: 'place' },
    ]);
    expect((await sees(blake.cookie))?.latitude).toBe(north(5_000).latitude);
    expect(await sees(sam.cookie)).toMatchObject({ label: 'Out and about', latitude: null, longitude: null });

    // The grown-ups only.
    prefs = (await call<LocationPrefs>(t.cookie, 'PUT', '/api/location/prefs', { shareWith: 'adults' })).body;
    expect(prefs.recipients).toEqual([{ memberId: blake.member.id, sees: 'map' }]);
    expect(await sees(blake.cookie)).not.toBeNull();
    expect(await sees(sam.cookie)).toBeNull();

    // Chosen people: one child, nobody else.
    prefs = (await call<LocationPrefs>(t.cookie, 'PUT', '/api/location/prefs', { shareWith: 'chosen', shareWithMemberIds: [sam.member.id, t.admin.id] })).body;
    expect(prefs.shareWithMemberIds).toEqual([sam.member.id]); // never "yourself"
    expect(prefs.recipients).toEqual([{ memberId: sam.member.id, sees: 'place' }]);
    expect(await sees(blake.cookie)).toBeNull();
    expect(await sees(kit.cookie)).toBeNull();
    expect(await sees(sam.cookie)).toMatchObject({ latitude: null });
    expect((await call(t.cookie, 'PUT', '/api/location/prefs', { shareWithMemberIds: ['nobody-here'] })).status).toBe(400);

    // Nobody: only for my own reminders. I still see myself.
    prefs = (await call<LocationPrefs>(t.cookie, 'PUT', '/api/location/prefs', { shareWith: 'nobody' })).body;
    expect(prefs).toMatchObject({ recipients: [], visibleToFamily: false });
    expect(await sees(sam.cookie)).toBeNull();
    expect(await sees(blake.cookie)).toBeNull();
    expect((await sees(t.cookie))?.latitude).toBe(north(5_000).latitude);
  });

  it('lets a child hide their own location', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await optInChild(sam);
    await report(sam.cookie, north(20));
    expect((await family(t.cookie)).body.map((l) => l.memberId)).toEqual([sam.member.id]);
    expect((await call(sam.cookie, 'PUT', '/api/location/prefs', { shareWith: 'nobody' })).status).toBe(200);
    expect((await family(t.cookie)).body).toEqual([]);
  });

  it('keeps the wall display to "At home" / "Out", and only for people who share with everyone and chose it', async () => {
    const display = await displayCookie();
    await optIn(t.cookie, { showOnDisplay: true, shareWith: 'adults' });
    await report(t.cookie, north(20));
    expect((await family(display)).body).toEqual([]);
    await call(t.cookie, 'PUT', '/api/location/prefs', { shareWith: 'everyone' });
    expect((await family(display)).body).toMatchObject([{ memberId: t.admin.id, label: 'At home', placeId: null, latitude: null, longitude: null }]);
    await call(t.cookie, 'PUT', '/api/location/prefs', { showOnDisplay: false });
    expect((await family(display)).body).toEqual([]);
    // The display never reads anyone's prefs or the household settings.
    expect((await call<LocationPrefs>(display, 'GET', '/api/location/prefs')).body).toMatchObject({ sharing: false });
    expect((await call(display, 'GET', '/api/location/settings')).status).toBe(403);
  });

  it('takes a removed member off everyone’s chosen people', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await optIn(t.cookie, { shareWith: 'chosen', shareWithMemberIds: [blake.member.id, sam.member.id] });
    await optIn(blake.cookie);
    await report(blake.cookie, north(10));
    expect((await t.api('DELETE', `/api/members/${blake.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect((await t.api<LocationPrefs>('GET', '/api/location/prefs')).body.shareWithMemberIds).toEqual([sam.member.id]);
    expect(storedPositions()).toBe(0); // Blake's own position went with them
    expect((t.app.db.prepare('SELECT share_with_member_ids AS ids FROM location_prefs WHERE member_id = ?').get(t.admin.id) as { ids: string }).ids).toBe(JSON.stringify([sam.member.id]));
  });
});

describe('one person at a time, and only for whoever tapped', () => {
  it('adds or takes off one chosen person, so an older list never brings someone back', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await optIn(t.cookie, { shareWith: 'chosen', shareWithMemberIds: [blake.member.id, sam.member.id] });
    const pick = (id: string, on: boolean) => call<LocationPrefs>(t.cookie, 'PUT', '/api/location/prefs', { shareWith: 'chosen', chosen: { id, on } });
    expect((await pick(blake.member.id, false)).body.shareWithMemberIds).toEqual([sam.member.id]);
    expect((await pick(sam.member.id, false)).body.shareWithMemberIds).toEqual([]);
    expect((await pick(sam.member.id, true)).body.shareWithMemberIds).toEqual([sam.member.id]);
    expect((await pick(t.admin.id, true)).body.shareWithMemberIds).toEqual([sam.member.id]); // never "yourself"
    expect((await pick('nobody-here', true)).status).toBe(400);
  });

  it('turns down a change or a position sent for someone who is no longer the one signed in', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const refused = await call(blake.cookie, 'PUT', '/api/location/prefs', { sharing: true, forMember: t.admin.id });
    expect(refused.status).toBe(409);
    expect((await call<LocationPrefs>(blake.cookie, 'GET', '/api/location/prefs')).body.sharing).toBe(false);
    expect((await call(blake.cookie, 'PUT', '/api/location/prefs', { sharing: true, forMember: blake.member.id })).status).toBe(200);
    expect((await report(blake.cookie, north(10), { forMember: t.admin.id })).status).toBe(409);
    expect(storedPositions()).toBe(0);
    expect((await report(blake.cookie, north(10), { forMember: blake.member.id })).status).toBe(200);
    expect(storedPositions()).toBe(1);
  });
});

describe('who receives it, for someone who has not chosen', () => {
  it('is the grown-ups only: a child never sees it, nor does the wall display', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const display = await displayCookie();
    // Before switching on, the choice already says grown-ups.
    expect((await t.api<LocationPrefs>('GET', '/api/location/prefs')).body).toMatchObject({ sharing: false, shareWith: 'adults' });
    const prefs = (await optIn(t.cookie, { showOnDisplay: true })).body;
    expect(prefs).toMatchObject({ shareWith: 'adults', recipients: [{ memberId: blake.member.id, sees: 'map' }] });
    await report(t.cookie, north(5_000));
    expect((await family(blake.cookie)).body.map((l) => l.memberId)).toEqual([t.admin.id]);
    expect((await family(sam.cookie)).body).toEqual([]);
    expect((await family(display)).body).toEqual([]);
    // A child starting to share is seen by the grown-ups only too.
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    expect((await optInChild(kit)).body.recipients!.map((r) => r.memberId).sort()).toEqual([t.admin.id, blake.member.id].sort());
  });

  it('leaves everyone who already chose (sharing now or not) exactly as they were', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    // Saved by an earlier version, when "everyone" was the starting choice: Alex shares, Blake used to.
    const save = t.app.db.prepare(
      `INSERT INTO location_prefs (member_id, sharing, visible_to_family, travel_mode, share_with, share_with_member_ids, show_on_display, paused_until, updated_at)
       VALUES (?, ?, 1, 'drive', 'everyone', '[]', ?, NULL, ?)`,
    );
    save.run(t.admin.id, 1, 1, T0.toISOString());
    save.run(blake.member.id, 0, 0, T0.toISOString());
    expect((await t.api<LocationPrefs>('GET', '/api/location/prefs')).body).toMatchObject({ sharing: true, shareWith: 'everyone', showOnDisplay: true });
    await report(t.cookie, north(20));
    expect((await family(sam.cookie)).body).toMatchObject([{ memberId: t.admin.id, label: 'At Home', latitude: null }]);
    expect((await family(await displayCookie())).body).toMatchObject([{ memberId: t.admin.id, label: 'At home' }]);
    // Blake switches back on: still everyone, as he left it.
    expect((await optIn(blake.cookie)).body.shareWith).toBe('everyone');
  });
});

describe('pausing', () => {
  it('stops sharing for a while, deleting the position, then carries on by itself', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    await optIn(t.cookie);
    await report(t.cookie, north(5_000));
    const paused = (await call<LocationPrefs>(t.cookie, 'PUT', '/api/location/prefs', { pauseMinutes: 60 })).body;
    expect(paused).toMatchObject({ sharing: true, state: 'paused', recipients: [], pausedUntil: new Date(T0.getTime() + hours(1)).toISOString() });
    expect(storedPositions()).toBe(0);
    expect((await report(t.cookie, north(6_000))).body.location).toBeNull();
    expect((await family(blake.cookie)).body).toEqual([]);
    expect(t.app.services.location!.lastKnown(t.admin.id)).toBeNull();

    vi.setSystemTime(T0.getTime() + minutes(61));
    expect((await t.api<LocationPrefs>('GET', '/api/location/prefs')).body).toMatchObject({ state: 'on', pausedUntil: null });
    expect((await report(t.cookie, north(6_000))).body.location).not.toBeNull();
    expect((await family(blake.cookie)).body).toHaveLength(1);

    // Resume early with 0; switching off clears any pause.
    await call(t.cookie, 'PUT', '/api/location/prefs', { pauseMinutes: 30 });
    expect((await call<LocationPrefs>(t.cookie, 'PUT', '/api/location/prefs', { pauseMinutes: 0 })).body.state).toBe('on');
    await call(t.cookie, 'PUT', '/api/location/prefs', { pauseMinutes: 30 });
    expect((await call<LocationPrefs>(t.cookie, 'PUT', '/api/location/prefs', { sharing: false })).body).toMatchObject({ state: 'off', pausedUntil: null });
    expect((await call(t.cookie, 'PUT', '/api/location/prefs', { pauseMinutes: 60 * 24 * 8 })).status).toBe(400);
  });
});

describe('retention', () => {
  it('keeps a position for 24 hours by default, and for as long as an admin chooses', async () => {
    await optIn(t.cookie);
    await report(t.cookie, north(20));
    expect((await t.api('GET', '/api/location/settings')).body).toEqual({ retentionHours: 24 });

    // A position the household no longer keeps is deleted by the job, even if nobody looks.
    vi.setSystemTime(T0.getTime() + hours(25));
    const engine = createLocationEngine(t.app);
    expect(engine.prune()).toBe(1);
    expect(storedPositions()).toBe(0);

    // An admin shortens it: older positions go at once, and are not shown in the meantime.
    vi.setSystemTime(T0.getTime() + hours(26));
    await report(t.cookie, north(20));
    vi.setSystemTime(T0.getTime() + hours(29));
    expect((await family(t.cookie)).body).toHaveLength(1);
    const res = await t.api('PUT', '/api/location/settings', { retentionHours: 2 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ retentionHours: 2 });
    expect(storedPositions()).toBe(0);
    expect((await t.api<LocationPrefs>('GET', '/api/location/prefs')).body.keptForHours).toBe(2);
  });

  it('only admins choose it, within 1 hour and 7 days', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const display = await displayCookie();
    expect((await call(blake.cookie, 'PUT', '/api/location/settings', { retentionHours: 2 })).status).toBe(403);
    expect((await call(sam.cookie, 'PUT', '/api/location/settings', { retentionHours: 2 })).status).toBe(403);
    expect((await call(display, 'PUT', '/api/location/settings', { retentionHours: 2 })).status).toBe(403);
    for (const retentionHours of [0, 169, 1.5]) expect((await t.api('PUT', '/api/location/settings', { retentionHours })).status).toBe(400);
    expect((await call(sam.cookie, 'GET', '/api/location/settings')).body).toEqual({ retentionHours: 24 });
  });
});

describe('the activity log and search', () => {
  it('records sharing switched on and who receives it, never where anyone is, and only for those involved', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await optIn(blake.cookie, { shareWith: 'adults' });
    await report(blake.cookie, north(2_345));
    await call(blake.cookie, 'PUT', '/api/location/prefs', { pauseMinutes: 60 });
    await call(blake.cookie, 'PUT', '/api/location/prefs', { sharing: false });

    const log = await t.api<{ entries: { summary: string; module: string; changes: unknown }[] }>('GET', '/api/activity?module=location');
    if (log.status === 404) return; // the activity log is not in this checkout
    const summaries = log.body.entries.map((e) => e.summary);
    expect(summaries).toContain('Blake turned on location sharing with the grown-ups');
    expect(summaries).toContain('Blake turned off location sharing');
    expect(summaries.some((s) => s.startsWith('Blake paused location sharing until'))).toBe(true);
    const raw = JSON.stringify(log.body);
    expect(raw).not.toContain(String(north(2_345).latitude).slice(0, 7));
    expect(raw).not.toMatch(/latitude|longitude|Out and about/);
    // Sam was never told (not someone Blake shares with).
    expect((await call<{ entries: unknown[] }>(sam.cookie, 'GET', '/api/activity?module=location')).body.entries).toEqual([]);
  });

  it('never puts anyone’s location into search', async () => {
    await t.api('POST', '/api/places', { name: 'Grandma', kind: 'other', ...north(3_000) });
    await optIn(t.cookie);
    await report(t.cookie, north(3_000));
    const res = await t.api<{ hits: { module: string }[] }>('GET', '/api/search?q=Grandma');
    if (res.status === 404) return;
    expect(JSON.stringify(res.body)).not.toMatch(/At Grandma|latitude/);
    expect((res.body.hits ?? []).filter((h) => h.module === 'location')).toEqual([]);
  });
});

describe('moving between grown-up and child', () => {
  const setRole = async (id: string, role: 'adult' | 'child' | 'admin') => {
    const res = await t.api('PATCH', `/api/members/${id}`, { role, parentPin: TEST_PIN });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const prefs = async (cookie: string) => (await call<LocationPrefs>(cookie, 'GET', '/api/location/prefs')).body;
  const asChild = async (id: string) => (await t.api<ChildLocationSharing[]>('GET', '/api/location/children')).body.find((c) => c.memberId === id)!;

  it('switches sharing off, deletes the position, and leaves a former grown-up to decide for themselves', async () => {
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    await optIn(blake.cookie);
    await report(blake.cookie, north(10));
    expect(storedPositions()).toBe(1);
    sent = [];

    await setRole(blake.member.id, 'child');
    expect(storedPositions()).toBe(0);
    expect(await prefs(blake.cookie)).toMatchObject({ sharing: false, state: 'off' });
    expect((await prefs(blake.cookie)).needsParent).toBeUndefined();
    expect(sent.map((n) => [n.title, n.memberIds])).toContainEqual(['Location sharing is off', [blake.member.id]]);
    expect(await asChild(blake.member.id)).toMatchObject({ sharing: false, ownSay: true });
    const url = `/api/location/children/${blake.member.id}`;
    expect((await t.api('PUT', url, { sharing: true })).status).toBe(403);
    expect((await prefs(blake.cookie)).sharing).toBe(false);

    // They can turn it on themselves; an admin may still turn it off, but not back on.
    expect((await optIn(blake.cookie)).status).toBe(200);
    expect((await t.api('PUT', url, { sharing: true })).status).toBe(200);
    expect((await t.api('PUT', url, { sharing: false })).status).toBe(200);
    expect((await t.api('PUT', url, { sharing: true })).status).toBe(403);

    // A grown-up again: off again, and the usual grown-up rule.
    await optIn(blake.cookie);
    await report(blake.cookie, north(10));
    await setRole(blake.member.id, 'adult');
    expect(await prefs(blake.cookie)).toMatchObject({ sharing: false, state: 'off' });
    expect(storedPositions()).toBe(0);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM location_own_say').get()).toEqual({ n: 0 });
  });

  it('leaves a parent to switch it on for a child who was only a grown-up by mistake', async () => {
    const added = (await t.api<{ id: string }>('POST', '/api/members', { name: 'Finn', role: 'adult', parentPin: TEST_PIN })).body.id;
    await setRole(added, 'child');
    // With a PIN, so the sign-in carries on through the changes of role.
    const kit = await t.addMember({ name: 'Kit', role: 'child', pin: '2468' });
    await setRole(kit.member.id, 'adult');
    await setRole(kit.member.id, 'child');
    for (const id of [added, kit.member.id]) {
      expect((await asChild(id)).ownSay).toBeUndefined();
      expect((await t.api('PUT', `/api/location/children/${id}`, { sharing: true })).status).toBe(200);
    }
    // The child still cannot switch it on for themself.
    expect((await optIn(kit.cookie, { sharing: false })).status).toBe(200);
    expect((await optIn(kit.cookie)).status).toBe(403);
  });

  it('leaves it to a child who grew up here and signed in as a grown-up', async () => {
    const kit = await t.addMember({ name: 'Kit', role: 'child', pin: '739164' });
    await setRole(kit.member.id, 'adult');
    expect((await call(t.deviceCookie, 'POST', '/api/auth/login', { memberId: kit.member.id, pin: '739164' })).status).toBe(200);
    await setRole(kit.member.id, 'child');
    expect((await asChild(kit.member.id)).ownSay).toBe(true);
    expect((await t.api('PUT', `/api/location/children/${kit.member.id}`, { sharing: true })).status).toBe(403);
  });

  it('tells the admins when a change of role switches sharing off, and a child that a parent can turn it on again', async () => {
    const finn = await t.addMember({ name: 'Finn', role: 'child', pin: '2468' });
    await optInChild(finn);
    sent = [];
    await setRole(finn.member.id, 'adult');
    const told = () => sent.filter((n) => n.title === 'Location sharing is off').map((n) => [n.memberIds, n.body]);
    expect(told()).toContainEqual([[t.admin.id], 'Finn’s role in the family changed, so their location sharing was switched off.']);
    // Sharing again (put in place directly: as a grown-up he would first have to confirm his PIN, and so become one).
    t.app.db.prepare('UPDATE location_prefs SET sharing = 1 WHERE member_id = ?').run(finn.member.id);
    sent = [];
    await setRole(finn.member.id, 'child');
    expect(told()).toEqual([
      [[finn.member.id], 'Your role in the family changed, so location sharing was switched off. A parent or guardian can turn it on again.'],
      [[t.admin.id], 'Finn’s role in the family changed, so their location sharing was switched off. You can turn it on again in Settings → Location.'],
    ]);
    // Nothing is said when nothing was being shared.
    sent = [];
    await setRole(finn.member.id, 'adult');
    expect(told()).toEqual([]);
  });

  it('treats a child who was never a grown-up as before, and a change between grown-up and admin changes nothing', async () => {
    // With a PIN, so the sign-in carries on through the change of role.
    const finn = await t.addMember({ name: 'Finn', role: 'child', pin: '2468' });
    const blake = await t.addMember({ name: 'Blake', role: 'adult' });
    expect((await asChild(finn.member.id)).ownSay).toBeUndefined();
    await optInChild(finn);
    await report(finn.cookie, north(10));
    await setRole(finn.member.id, 'adult');
    expect((await prefs(finn.cookie)).sharing).toBe(false);
    expect(storedPositions()).toBe(0);

    await optIn(blake.cookie);
    await report(blake.cookie, north(10));
    await setRole(blake.member.id, 'admin');
    expect((await prefs(blake.cookie)).sharing).toBe(true);
    expect(storedPositions()).toBe(1);
  });
});

describe('a child is told the place, never the distance', () => {
  it('says "Near Home" to a child and keeps the distance for grown-ups', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await optIn(t.cookie, { shareWith: 'everyone' });
    await report(t.cookie, north(800));
    expect((await family(t.cookie)).body[0].label).toBe('Near Home (0.8 km)');
    expect((await family(sam.cookie)).body[0]).toMatchObject({ label: 'Near Home', latitude: null, longitude: null });
  });
});

describe('looking up where events are', () => {
  const LOOK = new Date(T0.getTime() + hours(2)).toISOString();
  const later = (n: number) => new Date(T0.getTime() + minutes(n));
  type Status = 'ok' | 'no-match' | 'invalid' | 'timeout' | 'offline';
  let asked: string[];
  let answers: Record<string, Status>;

  /** A place search that answers, or fails to, per query. */
  function fakeSearch() {
    const lookup = async (query: string) => {
      asked.push(query);
      const status = answers[query] ?? 'no-match';
      const results = status === 'ok' ? [{ name: query, ...north(10_000) }] : [];
      return { status, results, kind: null, message: '' };
    };
    t.app.services.geocode = { lookup, search: async (query) => (await lookup(query)).results };
  }
  const cached = () => (t.app.db.prepare('SELECT query, found, precise FROM location_geocode_cache ORDER BY query').all() as { query: string; found: number; precise: number }[]);

  beforeEach(() => {
    asked = [];
    answers = {};
    fakeSearch();
  });

  it('does not remember an outage as "not found"', async () => {
    const engine = createLocationEngine(t.app);
    answers['Hippodrome'] = 'offline';
    expect(await engine.resolveDestination('Hippodrome', T0)).toBeNull();
    expect(cached()).toEqual([]);
    // Not asked again straight away, but soon.
    await engine.resolveDestination('Hippodrome', later(1));
    expect(asked).toEqual(['Hippodrome']);
    answers['Hippodrome'] = 'ok';
    expect(await engine.resolveDestination('Hippodrome', later(6))).toMatchObject({ precise: true });
    expect(cached()).toEqual([{ query: 'hippodrome', found: 1, precise: 1 }]);
  });

  it('uses a town for now, and asks again, when the closer look-up got no answer', async () => {
    const engine = createLocationEngine(t.app);
    const text = 'Hippodrome, BS1 4UZ, Smalltown';
    answers['BS1 4UZ'] = 'timeout';
    answers['Smalltown'] = 'ok';
    expect(await engine.resolveDestination(text, T0)).toMatchObject({ name: 'Smalltown', precise: false });
    expect(cached()).toEqual([]);
    answers['BS1 4UZ'] = 'ok';
    expect(await engine.resolveDestination(text, later(6))).toMatchObject({ name: 'BS1 4UZ', precise: true });
  });

  it('looks a town-only answer up again after a day', async () => {
    const engine = createLocationEngine(t.app);
    answers['Smalltown'] = 'ok';
    await engine.resolveDestination('The Old Barn, Smalltown', T0);
    expect(cached()).toEqual([{ query: 'the old barn smalltown', found: 1, precise: 0 }]);
    asked.length = 0;
    await engine.resolveDestination('The Old Barn, Smalltown', later(23 * 60));
    expect(asked).toEqual([]);
    await engine.resolveDestination('The Old Barn, Smalltown', later(25 * 60));
    expect(asked).not.toEqual([]);
  });

  it('looks up only a few new places each minute, the family’s own events first', async () => {
    const engine = createLocationEngine(t.app);
    const feed = Array.from({ length: 30 }, (_, i) => occurrence({ id: `feed${i}`, start: LOOK, location: `Feed venue ${i}`, source: 'feed' as EventOccurrence['source'] }));
    const own = occurrence({ id: 'own', start: new Date(T0.getTime() + hours(2.5)).toISOString(), location: 'Our venue' });
    t.app.services.events = { occurrences: () => [...feed, own] };
    await optIn(t.cookie);
    await report(t.cookie, HOME);

    await engine.runLeaveNow(T0);
    expect(asked).toHaveLength(LOOKUPS_PER_RUN);
    expect(asked[0]).toBe('Our venue');
    await engine.runLeaveNow(later(1));
    expect(asked).toHaveLength(2 * LOOKUPS_PER_RUN);
    expect(new Set(asked).size).toBe(2 * LOOKUPS_PER_RUN);
  });

  it('forgets out-of-date look-ups', async () => {
    const engine = createLocationEngine(t.app);
    answers['Found venue'] = 'ok';
    await engine.resolveDestination('Found venue', T0);
    await engine.resolveDestination('Nowhere at all', T0);
    engine.pruneLookups(later(4 * 60));
    expect(cached().map((r) => r.query)).toEqual(['found venue']);
    engine.pruneLookups(later(91 * 24 * 60));
    expect(cached()).toEqual([]);
  });
});
