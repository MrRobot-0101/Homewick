/**
 * Live ICS feeds and the local-events routes, with made-up events at a fictional venue:
 *  - RFC 5545 output: TZID + VTIMEZONE across the March and October clock changes, VALUE=DATE all-day
 *    events with exclusive DTEND, multi-day runs, stable UIDs, SEQUENCE, STATUS:CANCELLED;
 *  - permissions: signed out, child, wall display, and revoked or rotated feed links.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, TEST_PIN, type TestApp } from '../../../test/helpers.js';
import { displayCookie, noInternet } from '../../../test/scenario-kit.js';
import { addDays, localDate } from '../../../core/util.js';
import { parseIcs } from '../../calendar/ics.js';
import { createEventIngest } from '../events/ingest.js';
import { localEventsOf } from '../events/setup.js';
import { SYNTHETIC_EVENTS } from '../sources/synthetic-events.js';
import type { SourcedEvent } from '../sources/types.js';
import { buildFeed, type FeedItem } from './ics.js';

const WG = SYNTHETIC_EVENTS;
const RADIO = 'Radio Days: a Tribute Night';
const fromVenue = WG.find((e) => e.title === RADIO)!;
/** The same show as a tourism site lists it: it fills gaps such as the postcode. */
const vbRadio: SourcedEvent = { ...fromVenue, sourceEventId: 'https://whatson.example/radio-days', url: 'https://whatson.example/radio-days', postcode: 'LM1 1AA' };

const item = (over: Partial<FeedItem>): FeedItem => ({
  uid: 'abc@hearth',
  title: 'Event',
  description: '',
  allDay: false,
  start: '2027-03-27T19:30:00.000Z',
  end: null,
  location: 'Town Hall, Larkmoor',
  url: 'https://events.example/whats-on/radio-days',
  categories: ['Live music'],
  status: 'scheduled',
  sequence: 0,
  created: '2026-12-07T10:00:00.000Z',
  updated: '2026-12-07T10:00:00.000Z',
  ...over,
});
const unfold = (ics: string) => ics.replace(/\r\n[ \t]/g, '');
const block = (ics: string, uid: string) => {
  const all = unfold(ics).split('BEGIN:VEVENT').slice(1);
  return all.find((b) => b.includes(`UID:${uid}`))!;
};

describe('ICS output', () => {
  // Dates on both 2027 clock-change weekends (27/28 March, 30/31 October).
  const ics = buildFeed({
    name: 'Local Events',
    description: 'Test',
    timezone: 'Europe/London',
    items: [
      item({ uid: 'gmt@hearth', title: 'House of Fun', start: '2027-03-27T19:30:00.000Z' }),
      item({ uid: 'bst@hearth', title: 'After the clocks go forward', start: '2027-03-28T18:30:00.000Z', end: '2027-03-28T21:00:00.000Z' }),
      item({ uid: 'back@hearth', title: 'After the clocks go back', start: '2027-10-31T19:30:00.000Z' }),
      item({ uid: 'oneday@hearth', title: 'Rock The Gardens', allDay: true, start: '2027-01-29', end: '2027-01-29' }),
      item({ uid: 'run@hearth', title: 'Mrs Doubtfire', allDay: true, start: '2027-08-17', end: '2027-09-05', sequence: 3 }),
      item({ uid: 'gone@hearth', title: RADIO, status: 'cancelled', sequence: 2 }),
      item({ uid: 'later@hearth', title: 'The Reunion', status: 'postponed' }),
    ],
  });

  it('is a calendar the big apps accept: CRLF lines no longer than 75 octets, PRODID, VERSION, name and timezone', () => {
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    for (const line of ics.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(ics).toContain('VERSION:2.0');
    expect(ics).toMatch(/PRODID:/);
    expect(ics).toContain('X-WR-CALNAME:Local Events');
    expect(ics).toContain('X-WR-TIMEZONE:Europe/London');
    expect(unfold(ics)).toMatch(/BEGIN:VTIMEZONE\r\nTZID:Europe\/London[\s\S]*BEGIN:DAYLIGHT[\s\S]*BEGIN:STANDARD|BEGIN:VTIMEZONE\r\nTZID:Europe\/London[\s\S]*BEGIN:STANDARD[\s\S]*BEGIN:DAYLIGHT/);
  });

  it('writes local wall-clock times with TZID on both sides of the clock changes', () => {
    expect(block(ics, 'gmt@hearth')).toContain('DTSTART;TZID=Europe/London:20270327T193000');
    expect(block(ics, 'bst@hearth')).toContain('DTSTART;TZID=Europe/London:20270328T193000');
    expect(block(ics, 'bst@hearth')).toContain('DTEND;TZID=Europe/London:20270328T220000');
    expect(block(ics, 'back@hearth')).toContain('DTSTART;TZID=Europe/London:20271031T193000');
    // No end given: an hour.
    expect(block(ics, 'gmt@hearth')).toContain('DTEND;TZID=Europe/London:20270327T203000');
  });

  it('all-day and multi-day events use VALUE=DATE with an exclusive end', () => {
    expect(block(ics, 'oneday@hearth')).toContain('DTSTART;VALUE=DATE:20270129');
    expect(block(ics, 'oneday@hearth')).toContain('DTEND;VALUE=DATE:20270130');
    expect(block(ics, 'run@hearth')).toContain('DTSTART;VALUE=DATE:20270817');
    expect(block(ics, 'run@hearth')).toContain('DTEND;VALUE=DATE:20270906');
    expect(block(ics, 'run@hearth')).toContain('SEQUENCE:3');
  });

  it('cancelled and postponed events stay in the feed, marked', () => {
    const gone = block(ics, 'gone@hearth');
    expect(gone).toContain('STATUS:CANCELLED');
    expect(gone).toContain('SUMMARY:Cancelled: Radio Days: a Tribute Night');
    expect(gone).toContain('SEQUENCE:2');
    const later = block(ics, 'later@hearth');
    expect(later).toContain('STATUS:TENTATIVE');
    expect(later).toContain('SUMMARY:Postponed: The Reunion');
  });

  it('reads back with the same instants and dates (Homewick’s own ICS parser)', () => {
    const back = parseIcs(ics, 'Europe/London');
    const byUid = new Map(back.map((e) => [e.uid, e]));
    expect(new Date(byUid.get('bst@hearth')!.start).toISOString()).toBe('2027-03-28T18:30:00.000Z');
    expect(new Date(byUid.get('back@hearth')!.start).toISOString()).toBe('2027-10-31T19:30:00.000Z');
    expect(byUid.get('run@hearth')).toMatchObject({ allDay: true, start: '2027-08-17' });
  });
});

/* ───────────────────────── Routes and permissions ───────────────────────── */

describe('local events routes', () => {
  let t: TestApp;
  beforeEach(async () => {
    // The made-up events have fixed dates, the first on 30 December 2026: all of them are still to come here.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00.000Z'));
    noInternet();
    t = await createTestApp();
    // Measure from home, as the family would.
    expect((await t.api('PUT', '/api/discover/prefs', { home: { label: 'Larkmoor', latitude: 52.2, longitude: -1.2 } })).status).toBe(200);
    const le = localEventsOf(t.app)!;
    const ing = createEventIngest({ store: le.service.store, timezone: le.service.tz });
    const today = localDate('Europe/London');
    const window = { from: today, to: addDays(today, 366), fromUtc: new Date(`${today}T00:00:00Z`), toUtc: new Date(`${addDays(today, 367)}T00:00:00Z`) };
    const meta = (sourceId: string, priority: number) => ({ sourceId, label: sourceId, priority, complete: true, notModified: false, at: new Date(), window });
    ing.ingest(WG, meta('townhall', 3));
    ing.ingest([vbRadio], meta('whatson', 1));
  });
  afterEach(async () => {
    await t.close();
    vi.useRealTimers();
  });

  const get = (url: string, cookie?: string) => t.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
  /** Household links are made by an admin with their PIN; reading the page never makes one. */
  const makeLinks = async () => expect((await t.api('POST', '/api/discover/feeds/household/rotate', { parentPin: TEST_PIN })).status).toBe(200);

  it('lists upcoming events, searchable and filterable, with the same show from two sources once', async () => {
    const all = await t.api('GET', '/api/discover/local');
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(WG.length);
    const radio = all.body.events.filter((e: { title: string }) => e.title === RADIO);
    expect(radio).toHaveLength(1);
    expect(radio[0].sources.map((s: { sourceId: string }) => s.sourceId).sort()).toEqual(['townhall', 'whatson']);

    const comedy = await t.api('GET', '/api/discover/local?category=comedy-theatre&q=club');
    expect(comedy.body.events.map((e: { title: string }) => e.title)).toEqual(['Comedy Club Night']);

    // Budget is for the party: two tickets from £36.08 is over £60, under £80.
    const tight = await t.api('GET', '/api/discover/local?q=radio&budget=60&people=2');
    const titles = (r: { body: { events: { title: string }[] } }) => r.body.events.map((e) => e.title);
    expect(titles(tight)).not.toContain(RADIO);
    const ok = await t.api('GET', '/api/discover/local?q=radio&budget=80&people=2');
    expect(titles(ok)).toContain(RADIO);
  });

  it('signed out: nothing', async () => {
    expect((await get('/api/discover/local')).statusCode).toBe(401);
    expect((await get('/api/discover/feeds')).statusCode).toBe(401);
    expect((await get('/api/discover/admin/sources')).statusCode).toBe(401);
  });

  it('a child sees family things, not date-night-only ones, and cannot change household settings or sources', async () => {
    const finn = await t.addMember({ name: 'Finn', role: 'child' });
    const adult = await t.api('GET', '/api/discover/local?category=date-night');
    expect(adult.body.events.length).toBeGreaterThan(0);
    const kid = await get('/api/discover/local?category=date-night', finn.cookie);
    expect(kid.statusCode).toBe(200);
    for (const e of kid.json().events) expect(e.categories).toContain('family');
    expect((await t.app.inject({ method: 'PUT', url: '/api/discover/prefs', headers: { cookie: finn.cookie }, payload: { radiusKm: 5 } })).statusCode).toBe(403);
    expect((await get('/api/discover/admin/sources', finn.cookie)).statusCode).toBe(403);
    // Feed addresses are credentials: admins only (a child never sees one, nor makes one).
    for (const url of ['/api/discover/feeds', '/api/discover/feeds/links']) {
      const res = await get(url, finn.cookie);
      expect(res.statusCode, url).toBe(403);
      expect(res.body).not.toContain('/ical/');
    }
    expect((await t.app.inject({ method: 'POST', url: '/api/discover/feeds/personal', headers: { cookie: finn.cookie }, payload: { parentPin: TEST_PIN } })).statusCode).toBe(403);
  });

  it('the wall display can look, but not save, hide, add or have feeds', async () => {
    const display = await displayCookie(t);
    expect((await get('/api/discover/local', display)).statusCode).toBe(200);
    const id = (await t.api('GET', '/api/discover/local?q=radio')).body.events[0].id;
    expect((await t.app.inject({ method: 'PUT', url: `/api/discover/local/${id}/saved`, headers: { cookie: display }, payload: { on: true } })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'POST', url: `/api/discover/local/${id}/calendar`, headers: { cookie: display }, payload: {} })).statusCode).toBe(403);
    expect((await get('/api/discover/feeds', display)).statusCode).toBe(403);
    const prefs = (await get('/api/discover/prefs', display)).json();
    expect(prefs.home.latitude).toBeNull();
  });

  it('nothing reaches the family calendar until someone adds it; adding twice is refused', async () => {
    const id = (await t.api('GET', '/api/discover/local?q=radio')).body.events[0].id;
    const before = await t.api('GET', '/api/events?from=2027-05-06&to=2027-05-06');
    expect(before.body).toHaveLength(0);
    const added = await t.api('POST', `/api/discover/local/${id}/calendar`, {});
    expect(added.status).toBe(200);
    expect(added.body.calendarEventId).toBeTruthy();
    const after = await t.api('GET', '/api/events?from=2027-05-06&to=2027-05-06');
    expect(after.body.map((e: { title: string }) => e.title)).toEqual([RADIO]);
    expect((await t.api('POST', `/api/discover/local/${id}/calendar`, {})).status).toBe(409);
  });

  it('two adds at once put it on the calendar once', async () => {
    const id = (await t.api('GET', '/api/discover/local?q=radio')).body.events[0].id;
    const both = await Promise.all([t.api('POST', `/api/discover/local/${id}/calendar`, {}), t.api('POST', `/api/discover/local/${id}/calendar`, {})]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const after = await t.api('GET', '/api/events?from=2027-05-06&to=2027-05-06');
    expect(after.body.map((e: { title: string }) => e.title)).toEqual([RADIO]);
  });

  it('saved and hidden are each person’s own', async () => {
    const sam = await t.addMember({ name: 'Sam' });
    const radio = (list: { id: string; title: string }[]) => list.filter((e) => e.title === RADIO);
    const id = radio((await t.api('GET', '/api/discover/local?q=radio')).body.events)[0].id;
    const hid = await t.api('PUT', `/api/discover/local/${id}/hidden`, { on: true });
    expect(hid.status, JSON.stringify(hid.body)).toBe(200);
    expect(radio((await t.api('GET', '/api/discover/local?q=radio')).body.events)).toHaveLength(0);
    expect(radio((await get('/api/discover/local?q=radio', sam.cookie)).json().events)).toHaveLength(1);
    await t.app.inject({ method: 'PUT', url: `/api/discover/local/${id}/saved`, headers: { cookie: sam.cookie }, payload: { on: true } });
    expect((await get('/api/discover/local?saved=true', sam.cookie)).json().events).toHaveLength(1);
    expect((await t.api('GET', '/api/discover/local?saved=true')).body.events).toHaveLength(0);
  });

  it('household and category feeds need the household token; rotating it kills the old links', async () => {
    expect((await t.api('GET', '/api/discover/feeds')).body).toMatchObject({ household: [], extra: [], householdOff: true });
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM discover_feed_tokens').get()).toEqual({ n: 0 });
    await makeLinks();
    const feeds = (await t.api('GET', '/api/discover/feeds')).body;
    const path = (u: string) => u.replace(/^https?:\/\/[^/]+/, '');
    const main = path(feeds.household[0].url);
    const res = await get(main);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/calendar');
    expect(res.body).toContain('X-WR-CALNAME:Local Events');
    expect(unfold(res.body)).toMatch(/SUMMARY:Radio Days: a Tribute Night/);

    const music = path(feeds.categories.find((c: { key: string }) => c.key === 'music').url);
    const musicIcs = unfold((await get(music)).body);
    expect(musicIcs).toMatch(/SUMMARY:Radio Days: a Tribute Night/);
    expect(musicIcs).not.toMatch(/SUMMARY:Comedy Club Night/);

    expect((await get('/ical/discover/not-a-real-token/local-events.ics')).statusCode).toBe(404);
    expect((await t.api('POST', '/api/discover/feeds/household/rotate')).body).toMatchObject({ error: 'parent_pin_required' });
    expect((await get(main)).statusCode).toBe(200);
    await t.api('POST', '/api/discover/feeds/household/rotate', { parentPin: TEST_PIN });
    expect((await get(main)).statusCode).toBe(404);
    const fresh = (await t.api('GET', '/api/discover/feeds')).body;
    expect((await get(path(fresh.household[0].url))).statusCode).toBe(200);

    // Switched off: every household link stops, none is handed out, personal links are untouched.
    const personal = (await t.api('POST', '/api/discover/feeds/personal', { parentPin: TEST_PIN })).body.personal.url;
    expect((await t.api('DELETE', '/api/discover/feeds/household')).body).toMatchObject({ error: 'parent_pin_required' });
    const off = (await t.api('DELETE', '/api/discover/feeds/household', { parentPin: TEST_PIN })).body;
    expect(off).toMatchObject({ household: [], categories: [], extra: [], householdOff: true });
    expect((await get(path(fresh.household[0].url))).statusCode).toBe(404);
    expect((await t.api('GET', '/api/discover/feeds')).body).toMatchObject({ household: [], householdOff: true });
    expect((await get(path(personal))).statusCode).toBe(200);
    const on = (await t.api('POST', '/api/discover/feeds/household/rotate', { parentPin: TEST_PIN })).body;
    expect(on.householdOff).toBeUndefined();
    expect((await get(path(on.household[0].url))).statusCode).toBe(200);
  });

  it('a personal feed follows that person’s choices and stops at once when revoked', async () => {
    expect((await t.api('POST', '/api/discover/feeds/personal')).body).toMatchObject({ error: 'parent_pin_required' });
    const made = (await t.api('POST', '/api/discover/feeds/personal', { parentPin: TEST_PIN })).body;
    const url = made.personal.url.replace(/^https?:\/\/[^/]+/, '');
    await t.api('PUT', '/api/discover/prefs/me', { categories: ['sports-exhibitions'] });
    const ics = unfold((await get(url)).body);
    expect(ics).toMatch(/SUMMARY:Championship Darts Night/);
    expect(ics).not.toMatch(/SUMMARY:Radio Days: a Tribute Night/);
    // The personal token cannot open the household feed.
    expect((await get(url.replace('/me.ics', '/local-events.ics'))).statusCode).toBe(404);
    expect((await t.api('DELETE', '/api/discover/feeds/personal')).body).toMatchObject({ error: 'parent_pin_required' });
    expect((await get(url)).statusCode).toBe(200);
    await t.api('DELETE', '/api/discover/feeds/personal', { parentPin: TEST_PIN });
    expect((await get(url)).statusCode).toBe(404);
  });

  it('replaces the household links when an admin is removed or stops being one, and tells the others', async () => {
    await makeLinks();
    const kim = await t.addMember({ name: 'Kim', role: 'admin' });
    const lee = await t.addMember({ name: 'Lee', role: 'admin' });
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const path = async () => ((await t.api('GET', '/api/discover/feeds')).body.household[0].url as string).replace(/^https?:\/\/[^/]+/, '');
    const theirs = 'K'.repeat(32);
    t.app.db.prepare(`INSERT INTO discover_feed_tokens (token, kind, member_id, created_at) VALUES (?, 'member', ?, ?)`).run(theirs, kim.member.id, new Date().toISOString());

    const first = await path();
    // A grown-up who was never an admin changes nothing.
    expect((await t.api('DELETE', `/api/members/${jo.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect(await path()).toBe(first);

    expect((await t.api('DELETE', `/api/members/${kim.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect((await get(first)).statusCode).toBe(404);
    expect((await get(`/ical/discover/${theirs}/me.ics`)).statusCode).toBe(404);
    const second = await path();
    expect((await get(second)).statusCode).toBe(200);

    expect((await t.api('PATCH', `/api/members/${lee.member.id}`, { role: 'adult', parentPin: TEST_PIN })).status).toBe(200);
    expect((await get(second)).statusCode).toBe(404);
    await vi.waitFor(async () => expect(JSON.stringify((await t.api('GET', '/api/notifications')).body)).toContain('Discover calendar links changed'));

    // Switched off stays off.
    await t.api('DELETE', '/api/discover/feeds/household', { parentPin: TEST_PIN });
    await t.api('PATCH', `/api/members/${lee.member.id}`, { role: 'admin', parentPin: TEST_PIN });
    await t.api('PATCH', `/api/members/${lee.member.id}`, { role: 'adult', parentPin: TEST_PIN });
    expect((await t.api('GET', '/api/discover/feeds')).body.householdOff).toBe(true);
  });

  it('switches off the personal link of someone who stops being an admin', async () => {
    const lee = await t.addMember({ name: 'Lee', role: 'admin' });
    const theirs = 'L'.repeat(32);
    t.app.db.prepare(`INSERT INTO discover_feed_tokens (token, kind, member_id, created_at) VALUES (?, 'member', ?, ?)`).run(theirs, lee.member.id, new Date().toISOString());
    expect((await get(`/ical/discover/${theirs}/me.ics`)).statusCode).toBe(200);
    expect((await t.api('PATCH', `/api/members/${lee.member.id}`, { role: 'adult', parentPin: TEST_PIN })).status).toBe(200);
    expect((await get(`/ical/discover/${theirs}/me.ics`)).statusCode).toBe(404);
  });

  it('with Discover switched off the links answer nothing, and can still be seen and switched off', async () => {
    await makeLinks();
    const made = (await t.api('POST', '/api/discover/feeds/personal', { parentPin: TEST_PIN })).body;
    const path = (u: string) => u.replace(/^https?:\/\/[^/]+/, '');
    const urls = [path(made.household[0].url), path(made.personal.url)];
    await t.api('PATCH', '/api/settings', { disabledModules: ['discover'] });
    for (const url of urls) expect((await get(url)).statusCode).toBe(404);
    expect((await t.api('GET', '/api/discover/feeds/links')).body.household.on).toBe(true);
    expect((await t.api('POST', '/api/discover/feeds/household/rotate', { parentPin: TEST_PIN })).status).toBe(404);
    // Switched back on, they work again; switched off while the area was off, they stay off.
    await t.api('PATCH', '/api/settings', { disabledModules: [] });
    for (const url of urls) expect((await get(url)).statusCode).toBe(200);
    await t.api('PATCH', '/api/settings', { disabledModules: ['discover'] });
    expect((await t.api('DELETE', '/api/discover/feeds/household', { parentPin: TEST_PIN })).status).toBe(200);
    expect((await t.api('DELETE', '/api/discover/feeds/personal', { parentPin: TEST_PIN })).status).toBe(200);
    await t.api('PATCH', '/api/settings', { disabledModules: [] });
    for (const url of urls) expect((await get(url)).statusCode).toBe(404);
  });

  it('a child cannot save, hide or add an adults-only listing', async () => {
    const finn = await t.addMember({ name: 'Finn', role: 'child' });
    const le = localEventsOf(t.app)!;
    const today = localDate('Europe/London');
    createEventIngest({ store: le.service.store, timezone: le.service.tz }).ingest(
      [{ sourceEventId: 'late', title: 'Late Night Revue', url: 'https://events.example/late', allDay: false, start: '2027-02-05T22:00', ageMin: 18 }],
      { sourceId: 'club', label: 'Club', priority: 1, complete: false, notModified: false, at: new Date(), window: { from: today, to: addDays(today, 366), fromUtc: new Date(`${today}T00:00:00Z`), toUtc: new Date(`${addDays(today, 367)}T00:00:00Z`) } },
    );
    const id = (await t.api('GET', '/api/discover/local?q=revue')).body.events[0].id;
    const asFinn = (method: 'PUT' | 'POST', url: string, payload: object) => t.app.inject({ method, url, headers: { cookie: finn.cookie }, payload });
    for (const mark of ['saved', 'hidden']) expect((await asFinn('PUT', `/api/discover/local/${id}/${mark}`, { on: true })).statusCode).toBe(404);
    expect((await asFinn('POST', `/api/discover/local/${id}/calendar`, {})).statusCode).toBe(404);
    expect((await t.api('GET', '/api/events?from=2027-02-05&to=2027-02-05')).body).toEqual([]);
    expect((await t.api('POST', `/api/discover/local/${id}/calendar`, {})).status).toBe(200);
  });

  it('a wall display gets no home name, and distances that do not give the home away', async () => {
    const display = await displayCookie(t);
    await t.api('PUT', '/api/discover/prefs', { home: { label: '1 Made-up Lane', latitude: 52.2123, longitude: -1.2123 } });
    const prefs = (await get('/api/discover/prefs', display)).json();
    expect(prefs.home).toMatchObject({ label: '', latitude: null, longitude: null });
    const near = async () => (await get('/api/discover/local', display)).json().events.map((e: { id: string; distanceKm: number | null }) => [e.id, e.distanceKm]);
    const first = await near();
    // Moving home a little, inside the same grid square, changes nothing a display can see.
    await t.api('PUT', '/api/discover/prefs', { home: { label: 'Larkmoor', latitude: 52.1876, longitude: -1.1877 } });
    expect(await near()).toEqual(first);
  });

  it('does not show a price in euros as pounds, or hold it to a limit in pounds', async () => {
    await makeLinks();
    const le = localEventsOf(t.app)!;
    const today = localDate('Europe/London');
    createEventIngest({ store: le.service.store, timezone: le.service.tz }).ingest(
      [{ sourceEventId: 'eur', title: 'Harbour Lights', url: 'https://events.example/harbour', allDay: false, start: '2027-02-05T19:00', priceMin: 30, currency: 'EUR' }],
      { sourceId: 'quay', label: 'Quay', priority: 1, complete: false, notModified: false, at: new Date(), window: { from: today, to: addDays(today, 366), fromUtc: new Date(`${today}T00:00:00Z`), toUtc: new Date(`${addDays(today, 367)}T00:00:00Z`) } },
    );
    const url = (await t.api('GET', '/api/discover/feeds')).body.household[0].url.replace(/^https?:\/\/[^/]+/, '');
    expect(unfold((await get(url)).body)).toContain('Price: from €30.00');
    await t.api('PUT', '/api/discover/prefs/me', { maxPrice: 40 });
    const mine = (await t.api('POST', '/api/discover/feeds/personal', { parentPin: TEST_PIN })).body.personal.url.replace(/^https?:\/\/[^/]+/, '');
    expect(unfold((await get(mine)).body)).not.toContain('Harbour Lights');
  });

  it('only admins see or change feed links; an admin can switch off anyone’s personal link', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const asJo = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) => t.app.inject({ method, url, headers: { cookie: jo.cookie }, ...(payload ? { payload } : {}) });
    for (const [method, url] of [
      ['GET', '/api/discover/feeds'],
      ['GET', '/api/discover/feeds/links'],
      ['POST', '/api/discover/feeds/personal'],
      ['DELETE', '/api/discover/feeds/personal'],
      ['POST', '/api/discover/feeds/household/rotate'],
      ['DELETE', '/api/discover/feeds/household'],
      ['DELETE', `/api/discover/feeds/personal/${t.admin.id}`],
    ] as const) {
      const res = await asJo(method, url, { parentPin: TEST_PIN });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.body).not.toContain('/ical/');
    }
    // A link Jo made before links were admin-only: the admin sees it (without its address) and switches it off.
    const before = t.app.db.prepare(`INSERT INTO discover_feed_tokens (token, kind, member_id, created_at) VALUES (?, 'member', ?, ?)`);
    const jos = 'J'.repeat(32);
    before.run(jos, jo.member.id, new Date().toISOString());
    expect((await get(`/ical/discover/${jos}/me.ics`)).statusCode).toBe(200);
    const links = (await t.api('GET', '/api/discover/feeds/links')).body;
    expect(links.personal).toEqual([expect.objectContaining({ memberId: jo.member.id, name: 'Jo', mine: false, url: null })]);
    expect(JSON.stringify(links)).not.toContain(jos);
    expect((await t.api('DELETE', `/api/discover/feeds/personal/${jo.member.id}`)).body).toMatchObject({ error: 'parent_pin_required' });
    expect((await t.api('DELETE', `/api/discover/feeds/personal/${jo.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect((await get(`/ical/discover/${jos}/me.ics`)).statusCode).toBe(404);
    expect((await t.api('GET', '/api/discover/feeds/links')).body.personal).toEqual([]);
  });

  it('the calendar layer lists events for a range, never as household events', async () => {
    const layer = await t.api('GET', '/api/discover/layer?from=2027-05-06&to=2027-05-06');
    expect(layer.status).toBe(200);
    expect(layer.body.map((e: { title: string }) => e.title)).toContain(RADIO);
  });
});
