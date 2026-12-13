/**
 * Event and offer feed adapters. Ticketmaster needs a key, and the Skiddle affiliate and Awin feeds an agreement,
 * that Homewick does not yet have, so no real answer could be recorded for them: their tests check the request
 * each adapter builds and the mapping of documented or SYNTHETIC fields (marked as such), never a recorded listing.
 */
import { describe, expect, it } from 'vitest';
import { buildFeed } from '../../feeds/ics.js';
import { fixtureFetch, testContext } from '../testing.js';
import { icsFeeds, icsToEvents } from './icsfeeds.js';
import { parseSkiddleFeed, skiddleFeed } from './skiddle-feed.js';
import { awin, buildAwinUrl, offersFromCsv, parseCsv } from '../offers/awin.js';
import { EVENT_SOURCES } from '../registry.js';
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

describe('Skiddle affiliate XML feeds (SYNTHETIC feed: the real format is behind the affiliate sign-in)', () => {
  const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<events>
  <event>
    <id>9001</id>
    <eventname>Example &amp; Co Live</eventname>
    <link>https://www.skiddle.com/whats-on/Larkmoor/Example-Co/9001/?sktag=12345</link>
    <startdate>2027-02-12T20:00:00+00:00</startdate>
    <cancelled>0</cancelled>
    <entryprice>£12.50</entryprice>
    <imageurl>https://images.example/x.jpg</imageurl>
    <venue><name>The Hall</name><town>Larkmoor</town><postcode>LM1 1AA</postcode><latitude>52.21</latitude><longitude>-1.21</longitude></venue>
  </event>
  <event>
    <id>9002</id>
    <eventname>Cancelled Night</eventname>
    <link>https://www.skiddle.com/whats-on/Larkmoor/x/9002/?sktag=12345</link>
    <startdate>2027-03-01</startdate>
    <cancelled>1</cancelled>
  </event>
  <event><id>9003</id><eventname>No link</eventname><startdate>2027-03-01</startdate></event>
</events>`;

  it('replaces the withdrawn Skiddle API adapter', () => {
    expect(EVENT_SOURCES.map((a) => a.id)).toEqual(['ticketmaster', 'skiddle-feed', 'icsfeeds']);
    expect(skiddleFeed.needsKey).toBeUndefined();
    expect(skiddleFeed.configSpec).toBeUndefined(); // set by the operator, never on the household admin page
    expect(skiddleFeed.verified).toBe(false);
  });

  it('keeps the affiliate link exactly, copies no image, and reads cancellations', () => {
    const [a, b, ...rest] = parseSkiddleFeed(FEED);
    expect(rest).toHaveLength(0);
    expect(a).toMatchObject({ sourceEventId: '9001', title: 'Example & Co Live', town: 'Larkmoor', postcode: 'LM1 1AA', priceMin: 12.5, imageUrl: null, status: 'scheduled' });
    expect(a!.url).toBe('https://www.skiddle.com/whats-on/Larkmoor/Example-Co/9001/?sktag=12345');
    expect(a!.bookingUrl).toBe(a!.url);
    expect(b).toMatchObject({ allDay: true, start: '2027-03-01', status: 'cancelled' });
  });

  it('reads only the operator’s feed addresses', async () => {
    const seen: { url: string }[] = [];
    const url = 'https://www.skiddle.com/affiliates/feed/abc.xml';
    const out = await skiddleFeed.fetch(testContext({ config: [url], fetch: fixtureFetch({ [url]: FEED }, seen) }));
    expect(seen.map((s) => s.url)).toEqual([url]);
    expect(out.items).toHaveLength(2);
    await expect(skiddleFeed.fetch(testContext())).rejects.toThrow(/No Skiddle feed addresses/);
  });

  it('finds no events in something that is not an event feed', () => {
    expect(parseSkiddleFeed('not xml at all')).toEqual([]);
  });
});

describe('Awin product feeds (SYNTHETIC CSV: columns as documented by Awin Create-a-Feed)', () => {
  const CSV = [
    'aw_deep_link,product_name,aw_product_id,merchant_name,merchant_id,search_price,rrp_price,store_price,currency,description,merchant_category,category_name,valid_from,valid_to,in_stock,is_for_sale',
    '"https://www.awin1.com/pclick.php?p=111&a=999&m=42",Spa Day for Two,111,Example Spas,42,79.00,120.00,,GBP,"Day pass, lunch, ""treatment""",Spa,Experiences,2026-12-01,2027-01-31,1,1',
    'https://www.awin1.com/pclick.php?p=112&a=999&m=42,Sold out thing,112,Example Spas,42,10,,,GBP,,,,,,0,1',
    'http://insecure.example/x,Plain HTTP,113,Example,42,10,,,GBP,,,,,,1,1',
  ].join('\r\n');

  it('builds the documented download address with the key and an approved feed id', () => {
    const u = buildAwinUrl('KEY123', '4567');
    expect(u.startsWith('https://productdata.awin.com/datafeed/download/apikey/KEY123/')).toBe(true);
    expect(u).toContain('/fid/4567/');
    expect(u).toContain('/format/csv/');
  });

  it('parses quoted CSV and keeps the tracked deep link exactly', () => {
    expect(parseCsv('a,"b,c","d ""e"""\n1,2,3')).toEqual([['a', 'b,c', 'd "e"'], ['1', '2', '3']]);
    const offers = offersFromCsv(CSV);
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({ sourceOfferId: '111', provider: 'Example Spas', discountedPrice: 79, standardPrice: 120, expiresOn: '2027-01-31', imageUrl: null, kinds: ['spa'] });
    expect(offers[0]!.url).toBe('https://www.awin1.com/pclick.php?p=111&a=999&m=42');
  });

  it('is set by the operator only and never leaks the key in an error', async () => {
    expect(awin.configSpec).toBeUndefined();
    expect(awin.needsKey).toBeUndefined();
    const failing = async (): Promise<never> => {
      throw new Error('connect ECONNREFUSED https://productdata.awin.com/datafeed/download/apikey/SECRETKEY/fid/1/');
    };
    const err = await awin.fetch(testContext({ key: 'SECRETKEY', config: ['1'], fetch: failing })).catch((e: Error) => e);
    expect(String((err as Error).message)).not.toContain('SECRETKEY');
  });
});

describe('Community ICS feeds', () => {
  // Input: Homewick's own ICS output for five made-up events (a genuine RFC 5545 calendar).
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
