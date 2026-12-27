/**
 * Event and offer feed adapters. Ticketmaster needs a key, and the Skiddle affiliate and Awin feeds an agreement,
 * that Homewick does not yet have, so no real answer could be recorded for them: their tests check the request
 * each adapter builds and the mapping of documented or SYNTHETIC fields (marked as such), never a recorded listing.
 */
import { describe, expect, it } from 'vitest';
import { TooMuchRepeating } from '../../../calendar/recurrence.js';
import { buildFeed } from '../../feeds/ics.js';
import { fixtureFetch, testContext } from '../testing.js';
import { icsFeeds, icsToEvents, MAX_ITEMS_PER_FEED, MAX_ITEMS_PER_RUN } from './icsfeeds.js';
import { parseSkiddleFeed, skiddleFeed } from './skiddle-feed.js';
import { awin, buildAwinUrl, offersFromCsv, parseCsv } from '../offers/awin.js';
import { EVENT_SOURCES } from '../registry.js';
import { buildTmUrl, mapTmEvent, ticketmaster } from './ticketmaster.js';

describe('Ticketmaster Discovery API (needs a key: request shape and documented fields only)', () => {
  it('asks for events around home, within the radius and the 12-month window, 200 a page', () => {
    const url = new URL(buildTmUrl(testContext({ key: 'k' }), 2));
    expect(url.origin + url.pathname).toBe('https://app.ticketmaster.com/discovery/v2/events.json');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ latlong: '52.20,-1.20', radius: '40', unit: 'km', size: '200', page: '2', startDateTime: '2026-12-07T00:00:00Z' });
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

  it('takes no more than a page of events from one answer, and then does not call the listing complete', async () => {
    const event = (i: number) => ({ id: `e${i}`, name: `Show ${i}`, url: `https://www.ticketmaster.co.uk/event/e${i}`, dates: { start: { localDate: '2027-03-28' } } });
    const answer = (n: number, totalPages: number) => ({ text: JSON.stringify({ _embedded: { events: Array.from({ length: n }, (_, i) => event(i)) }, page: { totalPages } }) });
    const run = (n: number) => ticketmaster.fetch(testContext({ key: 'k', fetch: fixtureFetch({ 'https://app.ticketmaster.com/': answer(n, 1) }) }));
    expect(await run(200)).toMatchObject({ complete: true, items: { length: 200 } });
    expect(await run(5000)).toMatchObject({ complete: false, items: { length: 200 } });
    // Five pages at most, so a thousand events in a run.
    const full = await ticketmaster.fetch(testContext({ key: 'k', fetch: fixtureFetch({ 'https://app.ticketmaster.com/': answer(5000, 50) }) }));
    expect(full).toMatchObject({ complete: false, items: { length: 1000 } });
  });

  it('says which circle it asked for', async () => {
    const fetch = fixtureFetch({ 'https://app.ticketmaster.com/': JSON.stringify({ page: { totalPages: 1 } }) });
    const home = { latitude: 52.2049, longitude: -1.1951, label: 'Larkmoor' };
    expect((await ticketmaster.fetch(testContext({ key: 'k', home, radiusKm: 39.6, fetch }))).area).toEqual({ latitude: 52.2, longitude: -1.2, radiusKm: 40 });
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

  const entry = (id: number, price: string, dates = '<startdate>2027-02-12</startdate>') =>
    `<event><id>${id}</id><eventname>Show ${id}</eventname><link>https://www.skiddle.com/e/${id}</link>${dates}<entryprice>${price}</entryprice></event>`;

  it('reads the separate prices in the feed’s words', () => {
    const words = ['£5 - £10', '£5-10', 'TBC', 'Free', '10.00', '£8 adv / £10 door'];
    const read = parseSkiddleFeed(`<events>${words.map((w, i) => entry(i, w)).join('')}</events>`).map((e) => [e.priceMin, e.priceMax]);
    expect(read).toEqual([[5, 10], [5, 10], [null, null], [0, 0], [10, 10], [8, 10]]);
  });

  it('keeps a festival that is still going on, and does not call a cut-short feed complete', async () => {
    const url = 'https://www.skiddle.com/affiliates/feed/abc.xml';
    const run = (body: string) => skiddleFeed.fetch(testContext({ config: [url], fetch: fixtureFetch({ [url]: `<events>${body}</events>` }) }));
    const ctx = testContext();
    const day = (offset: number) => new Date(Date.parse(`${ctx.window.from}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    const dates = (from: number, to: number) => `<startdate>${day(from)}</startdate><enddate>${day(to)}</enddate>`;
    const out = await run(entry(1, '£5', dates(-1, 1)) + entry(2, '£5', dates(-3, -2)));
    expect(out.items.map((e) => e.sourceEventId)).toEqual(['1']);
    expect(out.complete).toBe(true);
    expect((await run(Array.from({ length: 2001 }, (_, i) => entry(i, '£5', dates(1, 1))).join(''))).complete).toBe(false);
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

  it('reads a large feed quickly', () => {
    const name = 'a'.repeat(1_000_000);
    const began = performance.now();
    expect(parseSkiddleFeed(`<${name}>${'<b/>'.repeat(40_000)}</${name}>`)).toEqual([]);
    expect(performance.now() - began).toBeLessThan(3000);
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

describe('Community ICS feeds with a very large number of events', () => {
  const calendar = (events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//EN', ...events, 'END:VCALENDAR'].join('\r\n');
  const event = (uid: string, start: string, extra: string[] = []) => ['BEGIN:VEVENT', `UID:${uid}`, `SUMMARY:${uid}`, `DTSTART;VALUE=DATE:${start}`, ...extra, 'END:VEVENT'].join('\r\n');
  // 100 daily series of 60 days each, starting in January and February: 6,000 events.
  const busy = calendar(Array.from({ length: 100 }, (_, i) => event(`daily-${i}`, i < 50 ? '20270101' : '20270201', ['RRULE:FREQ=DAILY'])));
  const small = calendar([event('fair', '20270410')]);
  const url = (n: number) => `https://example.org/${n}.ics`;

  it('keeps the soonest events from one feed', () => {
    const events = icsToEvents(busy, url(1), testContext());
    expect(events).toHaveLength(MAX_ITEMS_PER_FEED);
    // 50 series from January give 2,000 events by 9 February; nothing later than that is needed.
    expect(events.map((e) => e.start).sort().at(-1)! <= '2027-02-09').toBe(true);
    expect(events.filter((e) => e.start === '2027-01-01')).toHaveLength(50);
  });

  it('drops long-past events before counting, so upcoming ones are not lost', () => {
    const past = Array.from({ length: MAX_ITEMS_PER_FEED + 10 }, (_, i) => event(`past-${i}`, '20200101'));
    const events = icsToEvents(calendar([...past, event('fair', '20270410')]), url(1), testContext());
    expect(events.map((e) => e.title)).toEqual(['fair']);
  });

  it('does not call a cut-short collection complete, and limits the whole run', async () => {
    const one = await icsFeeds.fetch(testContext({ config: [url(1)], fetch: fixtureFetch({ [url(1)]: busy }) }));
    expect(one.items).toHaveLength(MAX_ITEMS_PER_FEED);
    expect(one.complete).toBe(false);
    expect(one.note).toContain('too many events');

    const urls = Array.from({ length: 6 }, (_, i) => url(i));
    const all = await icsFeeds.fetch(testContext({ config: urls, fetch: fixtureFetch(Object.fromEntries(urls.map((u) => [u, busy]))) }));
    expect(all.items).toHaveLength(MAX_ITEMS_PER_RUN);
    expect(all.complete).toBe(false);

    const ordinary = await icsFeeds.fetch(testContext({ config: [url(1)], fetch: fixtureFetch({ [url(1)]: small }) }));
    expect(ordinary).toMatchObject({ complete: true, note: '1 feeds' });
  });

  it('stops at a feed whose repeats would take too long to work through, and keeps reading the others', async () => {
    // Nine daily series, each counted from 1900: more than one sync may spend on repeat rules.
    const long = calendar(Array.from({ length: 9 }, (_, i) => event(`since-${i}`, `1900010${1 + i}`, ['RRULE:FREQ=DAILY;COUNT=99999'])));
    expect(() => icsToEvents(long, url(1), testContext())).toThrow(TooMuchRepeating);

    const feeds = { [url(1)]: { text: long, etag: '"v2"' }, [url(2)]: small };
    const saved = [{ sourceEventId: 'kept', title: 'Kept', allDay: true, start: '2027-03-01', url: url(1) }];
    const cursor = JSON.stringify({ v: 1, feeds: { [url(1)]: { etag: '"v1"', lastModified: null, items: saved } } });
    const run = await icsFeeds.fetch(testContext({ config: [url(1), url(2)], cursor, fetch: fixtureFetch(feeds) }));
    expect(run.items.map((e) => e.title)).toEqual(['Kept', 'fair']);
    expect(run).toMatchObject({ complete: false, note: '2 feeds, 1 failed' });
  }, 60_000);

  it('cuts down a longer saved list', async () => {
    const saved = Array.from({ length: MAX_ITEMS_PER_FEED * 3 }, (_, i) => ({ sourceEventId: `s${i}`, title: 'Class', allDay: true, start: '2027-03-01', url: url(1) }));
    const cursor = JSON.stringify({ v: 1, feeds: { [url(1)]: { etag: '"v1"', lastModified: null, items: saved } } });
    const unchanged = await icsFeeds.fetch(testContext({ config: [url(1)], cursor, fetch: fixtureFetch({ [url(1)]: { status: 304 } }) }));
    expect(unchanged.items).toHaveLength(MAX_ITEMS_PER_FEED);
    expect(unchanged.complete).toBe(false);
    // A full list is asked for again in whole, not only if it has changed.
    const seen: { url: string; opts?: { etag?: string | null } }[] = [];
    await icsFeeds.fetch(testContext({ config: [url(1)], cursor: unchanged.cursor!, fetch: fixtureFetch({ [url(1)]: busy }, seen) }));
    expect(seen[0]!.opts?.etag).toBeUndefined();
  });
});

describe('Community ICS feeds with very long ids and texts', () => {
  const url = 'https://feeds.example/long.ics';
  const series = (uid: string, description = 'A class', rule = 'FREQ=DAILY;COUNT=60') =>
    ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//EN', 'BEGIN:VEVENT', `UID:${uid}`, 'DTSTART;VALUE=DATE:20270105', 'SUMMARY:Class', `DESCRIPTION:${description}`, ...(rule ? [`RRULE:${rule}`] : []), 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

  it('keeps what it repeats for every occurrence short, with a different id for each', () => {
    const events = icsToEvents(series('u'.repeat(100_000), `https://feeds.example/${'p'.repeat(3000)} ${'d'.repeat(6000)}`), url, testContext());
    expect(events.length).toBeGreaterThan(10);
    expect(new Set(events.map((e) => e.sourceEventId)).size).toBe(events.length);
    for (const e of events) {
      expect(e.sourceEventId.length).toBeLessThan(300);
      expect(e.description!.length).toBeLessThanOrEqual(4000);
      expect(e.url).toBe('https://feeds.example/');
    }
    // The same feed read again gives the same ids.
    expect(icsToEvents(series('u'.repeat(100_000)), url, testContext()).map((e) => e.sourceEventId)).toEqual(events.map((e) => e.sourceEventId));
  });

  it('tells apart ids that only differ near the end', () => {
    const ids = ['a', 'b'].map((end) => icsToEvents(series(`${'u'.repeat(2000)}${end}`, 'x', ''), url, testContext())[0]!.sourceEventId);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('uses the calendar’s website for saved events without a link', async () => {
    const secret = 'https://feeds.example/private-SECRET/basic.ics';
    const day = testContext().window.to;
    const saved = [{ sourceEventId: 'k:old', title: 'Old', allDay: true, start: day, end: day, url: secret }];
    const cursor = JSON.stringify({ v: 1, feeds: { [secret]: { etag: '"v1"', lastModified: null, items: saved, read: testContext().window.from } } });
    const run = await icsFeeds.fetch(testContext({ config: [secret], cursor, fetch: async () => ({ status: 304, text: '', etag: '"v1"', lastModified: null }) as never }));
    expect(run.items.map((e) => e.url)).toEqual(['https://feeds.example/']);
  });

  it('reads a feed afresh when the saved list holds longer texts than are kept now', async () => {
    const saved = [{ sourceEventId: `k:${'u'.repeat(5000)}`, title: 'Old', allDay: true, start: '2027-03-01', url }];
    const cursor = JSON.stringify({ v: 1, feeds: { [url]: { etag: '"v1"', lastModified: null, items: saved } } });
    const seen: { url: string; opts?: { etag?: string | null } }[] = [];
    const run = await icsFeeds.fetch(testContext({ config: [url], cursor, fetch: fixtureFetch({ [url]: { text: series('short', 'x', ''), etag: '"v2"' } }, seen) }));
    expect(seen[0]!.opts?.etag).toBeUndefined();
    expect(run.items.map((e) => e.title)).toEqual(['Class']);
    expect(run.cursor!.length).toBeLessThan(2000);
  });
});

describe('Community ICS feeds: links, events that run over days, and unchanged feeds', () => {
  const url = 'https://example.org/village.ics';
  const calendar = (...events: string[][]) =>
    ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//EN', ...events.flatMap((lines, i) => ['BEGIN:VEVENT', `UID:v${i}`, `SUMMARY:Event ${i}`, ...lines, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');
  const day = (date: string, now = `${date}T09:00:00Z`) => {
    const to = '2027-12-07';
    return { now: new Date(now), window: { from: date, to, fromUtc: new Date(`${date}T00:00:00Z`), toUtc: new Date(`${to}T23:59:59Z`) } };
  };

  it.each([
    ['<a href="https://example.org/fair">Details</a>', 'https://example.org/fair'],
    ['<a href="https://example.org">Site</a>', 'https://example.org'],
    ['See https://example.org/fair.', 'https://example.org/fair'],
    ['Map (https://example.org/fair).', 'https://example.org/fair'],
    ['https://example.org/wiki/Fair_(village)', 'https://example.org/wiki/Fair_(village)'],
    ['<p>Tickets:<br>https://example.org/book?a=1&amp;b=2&nbsp;now</p>', 'https://example.org/book?a=1&b=2'],
    // No link of its own: the calendar's website.
    ['Nothing to open here: https://', `${new URL(url).origin}/`],
  ])('reads the link from %s', (description, expected) => {
    const [event] = icsToEvents(calendar(['DTSTART;VALUE=DATE:20270410', `DESCRIPTION:${description.replace(/;/g, '\\;')}`]), url, testContext());
    expect(event!.url).toBe(expected);
  });

  it('keeps a repeating event that started yesterday and is still going on', () => {
    // A two-day market each Saturday and Sunday, and a Saturday night that ends early on Sunday.
    const text = calendar(
      ['DTSTART;VALUE=DATE:20261107', 'DTEND;VALUE=DATE:20261109', 'RRULE:FREQ=WEEKLY'],
      ['DTSTART:20261107T220000Z', 'DTEND:20261108T020000Z', 'RRULE:FREQ=WEEKLY'],
    );
    const starts = icsToEvents(text, url, testContext(day('2026-12-13'))).map((e) => e.start);
    expect(starts).toContain('2026-12-12');
    expect(starts).toContain('2026-12-12T22:00:00.000Z');
    expect(starts).not.toContain('2026-12-05');
    expect(starts).not.toContain('2026-12-05T22:00:00.000Z');
  });

  it('reads an unchanged feed afresh after a week, so a repeating event does not run out', async () => {
    const text = calendar(['DTSTART:20261207T180000Z', 'DTEND:20261207T190000Z', 'RRULE:FREQ=DAILY']);
    const seen: { url: string; opts?: { etag?: string | null } }[] = [];
    const answer = fixtureFetch({ [url]: { text, etag: '"v1"' } }, seen);
    const unchanged = fixtureFetch({ [url]: { status: 304 } }, seen);
    const first = await icsFeeds.fetch(testContext({ config: [url], fetch: answer }));
    expect(first.items).toHaveLength(60);
    const soon = await icsFeeds.fetch(testContext({ ...day('2026-12-13'), config: [url], cursor: first.cursor!, fetch: unchanged }));
    expect(seen.at(-1)!.opts?.etag).toBe('"v1"');
    const later = await icsFeeds.fetch(testContext({ ...day('2026-12-14'), config: [url], cursor: soon.cursor!, fetch: answer }));
    expect(seen.at(-1)!.opts?.etag).toBeUndefined();
    expect(later.items.at(-1)!.start).toBe('2027-02-11T18:00:00.000Z');
  });

  it('knows which stored listings belong to the addresses now listed', () => {
    const [mine] = icsToEvents(calendar(['DTSTART;VALUE=DATE:20270410']), url, testContext());
    const keeps = (lines: string[]) => icsFeeds.stillListed!(lines)(mine!.sourceEventId);
    expect(keeps(['webcal://example.org/village.ics'])).toBe(true);
    expect(keeps(['https://example.org/other.ics'])).toBe(false);
    expect(keeps([])).toBe(false);
  });
});
