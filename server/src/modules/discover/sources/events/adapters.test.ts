/**
 * Event source adapters. Ticketmaster and Skiddle need keys Hearth does not have, so no real answer could be recorded for them:
 * their tests check the request each adapter builds and the mapping of the documented response fields
 * (marked as such below), never invented event listings.
 */
import { describe, expect, it } from 'vitest';
import { buildFeed } from '../../feeds/ics.js';
import { fixtureFetch, testContext } from '../testing.js';
import { icsFeeds, icsToEvents } from './icsfeeds.js';
import { buildSkiddleUrl, mapSkiddleEvent, skiddle } from './skiddle.js';
import { buildTmUrl, mapTmEvent, ticketmaster } from './ticketmaster.js';

describe('Ticketmaster Discovery API (needs a key: request shape and documented fields only)', () => {
  it('asks for events around home, within the radius and the 12-month window, 200 a page', () => {
    const url = new URL(buildTmUrl(testContext({ key: 'k' }), 2));
    expect(url.origin + url.pathname).toBe('https://app.ticketmaster.com/discovery/v2/events.json');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ latlong: '52.2000,-1.2000', radius: '40', unit: 'km', size: '200', page: '2', startDateTime: '2026-12-07T00:00:00Z' });
    expect(url.searchParams.get('endDateTime')).toBe('2027-12-07T23:59:59Z');
  });

  it('maps the documented fields, status and price range (documented response shape, not a recorded listing)', () => {
    const e = mapTmEvent({
      id: 'doc-1',
      name: 'Example',
      url: 'https://www.ticketmaster.co.uk/event/doc-1',
      dates: { start: { localDate: '2027-03-28', localTime: '19:30:00', dateTime: '2027-03-28T18:30:00Z' }, timezone: 'Europe/London', status: { code: 'postponed' } },
      priceRanges: [{ type: 'standard', currency: 'GBP', min: 25, max: 45 }],
      _embedded: { venues: [{ name: 'Venue', city: { name: 'Larkmoor' }, location: { latitude: '52.2', longitude: '-1.2' } }] },
    } as Parameters<typeof mapTmEvent>[0])!;
    expect(e).toMatchObject({ start: '2027-03-28T18:30:00Z', status: 'postponed', priceMin: 25, priceMax: 45, town: 'Larkmoor', latitude: 52.2 });
    expect(mapTmEvent({ id: 'x', name: 'x', url: 'https://x', test: true } as Parameters<typeof mapTmEvent>[0])).toBeNull();
  });

  it('is not verified live and needs a key before it runs', () => {
    expect(ticketmaster.verified).toBe(false);
    expect(ticketmaster.needsKey?.setting).toBe('ticketmasterApiKey');
  });
});

describe('Skiddle API (needs a key: request shape and documented fields only)', () => {
  it('searches by latitude/longitude with the radius in miles and the window dates', () => {
    const url = new URL(buildSkiddleUrl(testContext({ key: 'k' }), 100));
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ latitude: '52.2000', longitude: '-1.2000', radius: '25', minDate: '2026-12-07', maxDate: '2027-12-07', limit: '100', offset: '100' });
  });

  it('maps the documented fields (documented response shape, not a recorded listing)', () => {
    const e = mapSkiddleEvent({ id: '1', eventname: 'Example &amp; Co', link: 'https://www.skiddle.com/e/1', startdate: '2027-02-12T20:00:00+00:00', cancelled: '1', entryprice: '£12.50', EventCode: 'LIVE', venue: { name: 'V', town: 'Larkmoor', latitude: '52.21', longitude: '-1.21' } })!;
    expect(e).toMatchObject({ title: 'Example & Co', status: 'cancelled', priceMin: 12.5, town: 'Larkmoor', tags: ['Live music'] });
    expect(skiddle.verified).toBe(false);
  });
});

describe('Community ICS feeds', () => {
  // Input: Hearth's own ICS output for five made-up events (a genuine RFC 5545 calendar).
  const real = [
    { title: 'Larkmoor Spring Fair', url: 'https://events.example/spring-fair', allDay: true, start: '2027-04-10', end: '2027-04-11' },
    { title: 'Brass Band in the Park', url: 'https://events.example/brass-band', allDay: false, start: '2027-05-06T18:30', end: null },
    { title: 'Family Film Night', url: 'https://events.example/film-night', allDay: false, start: '2027-02-12T19:00:00Z', end: null },
    { title: 'Makers Market', url: 'https://events.example/makers-market', allDay: true, start: '2027-03-06', end: null },
    { title: 'Riverside Fun Run', url: 'https://events.example/fun-run', allDay: false, start: '2027-06-20T09:00', end: null },
  ];
  const ics = buildFeed({
    name: 'Test',
    description: 'Round trip',
    timezone: 'Europe/London',
    items: [
      ...real.map((e, i) => ({
        uid: `ev-${i}@hearth`,
        title: e!.title,
        description: `Details: ${e!.url}`,
        allDay: e!.allDay,
        start: e!.allDay ? e!.start.slice(0, 10) : new Date(e!.start.length > 16 ? e!.start : `${e!.start}:00Z`).toISOString(),
        end: e!.allDay ? (e!.end ?? e!.start).slice(0, 10) : null,
        location: 'Town Hall, Larkmoor',
        url: e!.url,
        categories: [],
        status: 'scheduled' as const,
        sequence: 0,
        created: '2026-12-07T10:00:00Z',
        updated: '2026-12-07T10:00:00Z',
      })),
      { uid: 'one-day@hearth', title: 'One day', description: '', allDay: true, start: '2027-03-27', end: '2027-03-27', location: '', url: null, categories: [], status: 'scheduled', sequence: 0, created: '2026-12-07T10:00:00Z', updated: '2026-12-07T10:00:00Z' },
    ],
  });

  it('reads events back with stable ids, all-day dates inclusive', () => {
    const ctx = testContext();
    const events = icsToEvents(ics, 'https://example.org/calendar.ics', ctx);
    expect(events).toHaveLength(6);
    expect(new Set(events.map((e) => e.sourceEventId)).size).toBe(6);
    const day = events.find((e) => e.title === 'One day')!;
    expect(day.allDay).toBe(true);
    expect(day.start).toBe('2027-03-27');
    // A one-day all-day event must not grow into two days.
    expect((day.end ?? day.start).slice(0, 10)).toBe('2027-03-27');
    expect(events.find((e) => e.title === real[0]!.title)!.url).toBe(real[0]!.url);
  });

  it('uses conditional requests and keeps the last items when a feed has not changed', async () => {
    const url = 'https://example.org/calendar.ics';
    const first = await icsFeeds.fetch(testContext({ config: [url], fetch: fixtureFetch({ [url]: { text: ics, etag: '"v1"', contentType: 'text/calendar' } }) }));
    expect(first.items).toHaveLength(6);
    const seen: { url: string; opts?: { etag?: string | null } }[] = [];
    const second = await icsFeeds.fetch(testContext({ config: [url], cursor: first.cursor!, fetch: fixtureFetch({ [url]: { status: 304 } }, seen) }));
    expect(seen[0].opts?.etag).toBe('"v1"');
    expect(second.items).toHaveLength(6);
    expect(JSON.parse(second.cursor!).feeds[url].etag).toBe('"v1"');
  });
});
