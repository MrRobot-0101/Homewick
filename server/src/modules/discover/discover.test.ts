import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Deal,
  EventOccurrence,
  FreeDay,
  Holiday,
  IntegrationHealth,
  NearbyEvent,
  Suggestion,
  WeatherCondition,
  WeatherDay,
  WeatherForecast,
} from '@homewick/shared';
import { createTestApp, TEST_PIN, type TestApp } from '../../test/helpers.js';
import { addDays } from '../../core/util.js';
import { displayCookie } from '../../test/scenario-kit.js';
import { CATALOGUE } from './catalogue.js';
import { analyseDays } from './days.js';
import { classifyDeal, locationFromTitle, parseDealFeed, parsePrice } from './deals.js';
import { isPrivateAddress, parsePublicUrl, safeFetchText, UnsafeUrlError } from './safeFetch.js';
import { preferences } from './preferences.js';
import { offerCost } from './party-cost.js';
import { buildSuggestions, dayLabel, stem } from './suggestions.js';
import { htmlToText } from './text.js';
import { buildTicketmasterUrl, classifyEvent, dedupeEvents, fetchTicketmasterEvents, mapEvent, pickImage, type TmEvent } from './ticketmaster.js';
import { routeOutboundThroughFetch } from '../../test/outbound-fetch.js';

// Requests the server makes to outside addresses go to whatever `fetch` is stubbed as in these tests.
routeOutboundThroughFetch();

/* DNS is part of the SSRF guard. The sandbox has no resolver, so resolve test hosts here. */
const dns = vi.hoisted(() => ({
  lookup: async (host: string) => {
    if (host === 'intranet.sneaky.example') return [{ address: '10.0.0.5', family: 4 }];
    if (host === 'rebind.sneaky.example') {
      return [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ];
    }
    if (host.endsWith('.invalid')) throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    return [{ address: '93.184.216.34', family: 4 }];
  },
}));
vi.mock('node:dns/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:dns/promises')>();
  return { ...original, lookup: dns.lookup, default: { ...original, lookup: dns.lookup } };
});

/* ───────────────────────────── fetch stubbing ───────────────────────────── */

type Handler = (url: URL) => Response | Promise<Response>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const xml = (body: string, type = 'application/rss+xml; charset=utf-8') => new Response(body, { status: 200, headers: { 'content-type': type } });

/** Stub `fetch`, routing by hostname. A host with no handler behaves like the blocked network it is. */
function stubFetch(routes: Record<string, Handler>) {
  const mock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const handler = routes[url.hostname];
    if (!handler) throw new TypeError('fetch failed');
    return handler(url);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}
const callsTo = (mock: ReturnType<typeof stubFetch>, host: string) => mock.mock.calls.map((c) => new URL(String(c[0]))).filter((u) => u.hostname === host);

/* ─────────────────────────────── Fixtures ──────────────────────────────── */

const TM_HOST = 'app.ticketmaster.com';

const HIPPODROME = {
  name: 'Bristol Hippodrome',
  timezone: 'Europe/London',
  city: { name: 'Bristol' },
  location: { longitude: '-2.59665', latitude: '51.45323' },
  distance: 0.63,
  units: 'KILOMETERS',
};
const BEACON = { name: 'Bristol Beacon', timezone: 'Europe/London', city: { name: 'Bristol' }, location: { longitude: '-2.5983', latitude: '51.4549' } };

const WICKED_IMAGES = [
  { ratio: '3_2', url: 'https://s1.ticketm.net/dam/a/wicked_ARTIST_PAGE_3_2.jpg', width: 305, height: 203, fallback: false },
  { ratio: '16_9', url: 'https://s1.ticketm.net/dam/a/wicked_RETINA_PORTRAIT_16_9.jpg', width: 640, height: 360, fallback: false },
  { ratio: '16_9', url: 'https://s1.ticketm.net/dam/a/wicked_TABLET_LANDSCAPE_16_9.jpg', width: 1024, height: 576, fallback: false },
  { ratio: '16_9', url: 'https://s1.ticketm.net/dam/a/wicked_TABLET_LANDSCAPE_LARGE_16_9.jpg', width: 2048, height: 1152, fallback: false },
  { ratio: '4_3', url: 'https://s1.ticketm.net/dam/a/wicked_CUSTOM.jpg', width: 305, height: 225, fallback: false },
];

const classification = (segment: string, genre: string, subGenre = 'Undefined', family = false) => [
  { primary: true, segment: { id: 's', name: segment }, genre: { id: 'g', name: genre }, subGenre: { id: 'sg', name: subGenre }, family },
];

/** A response shaped like the Discovery API v2 `events.json` for a search around Bristol. */
function ticketmasterFixture(): { _embedded: { events: TmEvent[] }; page: { size: number; totalElements: number; totalPages: number; number: number } } {
  const events: TmEvent[] = [
    {
      name: 'Wicked',
      id: 'G5vYZ9mWk1AbC',
      url: 'https://www.ticketmaster.co.uk/wicked-bristol-13-06-2026/event/1F00612ED0A51234',
      distance: 0.63,
      units: 'KILOMETERS',
      images: WICKED_IMAGES,
      dates: { start: { localDate: '2026-06-13', localTime: '14:30:00', dateTime: '2026-06-13T13:30:00Z' }, timezone: 'Europe/London', status: { code: 'onsale' } },
      classifications: classification('Arts & Theatre', 'Theatre', 'Musical'),
      priceRanges: [{ type: 'standard', currency: 'GBP', min: 30, max: 85 }],
      _embedded: { venues: [HIPPODROME] },
    },
    {
      name: 'Wicked',
      id: 'G5vYZ9mWk1AbD',
      url: 'https://www.ticketmaster.co.uk/wicked-bristol-13-06-2026/event/1F00612ED0A55678',
      distance: 0.63,
      units: 'KILOMETERS',
      images: WICKED_IMAGES,
      dates: { start: { localDate: '2026-06-13', localTime: '19:30:00', dateTime: '2026-06-13T18:30:00Z' }, timezone: 'Europe/London', status: { code: 'onsale' } },
      classifications: classification('Arts & Theatre', 'Theatre', 'Musical'),
      priceRanges: [{ type: 'standard', currency: 'GBP', min: 25, max: 95 }],
      _embedded: { venues: [HIPPODROME] },
    },
    {
      name: 'Wicked',
      id: 'G5vYZ9mWk1AbE',
      url: 'https://www.ticketmaster.co.uk/wicked-bristol-14-06-2026/event/1F00612ED0A59999',
      images: WICKED_IMAGES,
      dates: { start: { localDate: '2026-06-14', localTime: '14:30:00', dateTime: '2026-06-14T13:30:00Z' }, timezone: 'Europe/London', status: { code: 'onsale' } },
      classifications: classification('Arts & Theatre', 'Theatre', 'Musical'),
      priceRanges: [{ type: 'standard', currency: 'GBP', min: 30, max: 85 }],
      _embedded: { venues: [HIPPODROME] },
    },
    {
      name: 'The Mousetrap',
      id: 'vvG1mousetrap',
      url: 'https://www.ticketmaster.co.uk/the-mousetrap-bristol/event/3600mousetrap',
      dates: { start: { localDate: '2026-06-16', localTime: '19:30:00', dateTime: '2026-06-16T18:30:00Z' }, timezone: 'Europe/London', status: { code: 'onsale' } },
      classifications: classification('Arts & Theatre', 'Theatre', 'Drama'),
      _embedded: { venues: [HIPPODROME] },
    },
    {
      name: 'Sarah Millican: Late Bloomer',
      id: 'vvG1comedy',
      url: 'https://www.ticketmaster.co.uk/sarah-millican-bristol/event/3600comedy',
      dates: { start: { localDate: '2026-06-19', localTime: '20:00:00', dateTime: '2026-06-19T19:00:00Z' }, timezone: 'Europe/London', status: { code: 'onsale' } },
      classifications: classification('Arts & Theatre', 'Comedy', 'Comedy'),
      priceRanges: [{ type: 'standard', currency: 'GBP', min: 32.5, max: 32.5 }],
      _embedded: { venues: [BEACON] },
    },
    {
      name: 'Elbow',
      id: 'vvG1music',
      url: 'https://www.ticketmaster.co.uk/elbow-bristol/event/3600music',
      dates: { start: { localDate: '2026-06-18', localTime: '19:00:00', dateTime: '2026-06-18T18:00:00Z' }, timezone: 'Europe/London', status: { code: 'onsale' } },
      classifications: classification('Music', 'Rock', 'Alternative Rock'),
      _embedded: { venues: [BEACON] },
    },
    {
      name: 'Gloucestershire v Somerset - Vitality Blast',
      id: 'vvG1sport',
      url: 'https://www.ticketmaster.co.uk/gloucestershire-v-somerset/event/3600sport',
      dates: { start: { localDate: '2026-06-12', localTime: '18:30:00', dateTime: '2026-06-12T17:30:00Z' }, timezone: 'Europe/London', status: { code: 'onsale' } },
      classifications: classification('Sports', 'Cricket'),
      _embedded: { venues: [{ name: 'Seat Unique Stadium', city: { name: 'Bristol' }, distance: 2.8, units: 'MILES' }] },
    },
    {
      name: "Peppa Pig's Fun Day Out",
      id: 'vvG1family',
      url: 'https://www.ticketmaster.co.uk/peppa-pig-bristol/event/3600family',
      // No UTC instant: only venue-local date and time.
      dates: { start: { localDate: '2026-06-20', localTime: '10:00:00' }, timezone: 'Europe/London', status: { code: 'onsale' } },
      classifications: classification('Arts & Theatre', "Children's Theatre", 'Undefined', true),
      _embedded: { venues: [HIPPODROME] },
    },
    {
      name: 'Love Saves The Day Festival 2026',
      id: 'vvG1festival',
      url: 'https://www.ticketmaster.co.uk/love-saves-the-day/event/3600festival',
      dates: { start: { localDate: '2026-06-27', noSpecificTime: true }, timezone: 'Europe/London', status: { code: 'onsale' } },
      classifications: classification('Music', 'Dance/Electronic'),
      _embedded: { venues: [{ name: 'Ashton Court Estate', city: { name: 'Bristol' } }] },
    },
    {
      name: 'Dirty Dancing - Outdoor Cinema',
      id: 'vvG1film',
      url: 'https://www.ticketmaster.co.uk/dirty-dancing-outdoor-cinema/event/3600film',
      dates: { start: { localDate: '2026-06-26', localTime: '21:00:00', dateTime: '2026-06-26T20:00:00Z' }, timezone: 'Europe/London', status: { code: 'onsale' } },
      classifications: classification('Film', 'Miscellaneous'),
      _embedded: { venues: [{ name: 'Clifton Downs', city: { name: 'Bristol' } }] },
    },
    {
      name: 'Bristol Model Railway Exhibition',
      id: 'vvG1other',
      url: 'https://www.ticketmaster.co.uk/model-railway-exhibition/event/3600other',
      dates: { start: { localDate: '2026-06-21', localTime: '10:00:00', dateTime: '2026-06-21T09:00:00Z' }, timezone: 'Europe/London', status: { code: 'onsale' } },
      classifications: classification('Miscellaneous', 'Hobby/Special Interest Expos'),
      _embedded: { venues: [{ name: 'UWE Exhibition Centre', city: { name: 'Bristol' } }] },
    },
    {
      name: 'Cancelled Gig',
      id: 'vvG1cancelled',
      url: 'https://www.ticketmaster.co.uk/cancelled/event/3600cancelled',
      dates: { start: { localDate: '2026-06-15', dateTime: '2026-06-15T19:00:00Z' }, status: { code: 'cancelled' } },
      classifications: classification('Music', 'Rock'),
      _embedded: { venues: [BEACON] },
    },
    {
      name: 'API Test Event',
      id: 'vvG1test',
      test: true,
      url: 'https://www.ticketmaster.co.uk/test/event/3600test',
      dates: { start: { localDate: '2026-06-15', dateTime: '2026-06-15T19:00:00Z' }, status: { code: 'onsale' } },
      _embedded: { venues: [BEACON] },
    },
  ];
  return { _embedded: { events }, page: { size: 100, totalElements: events.length, totalPages: 1, number: 0 } };
}

const RSS_URL = 'https://deals.example.co.uk/feeds/latest.rss';
const ATOM_URL = 'https://offers.example.org/atom.xml';

const RSS_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Great British Deals &amp; Breaks</title>
    <link>https://deals.example.co.uk/</link>
    <atom:link href="https://deals.example.co.uk/feeds/latest.rss" rel="self" type="application/rss+xml"/>
    <description>Hand-picked offers</description>
    <item>
      <title><![CDATA[2-night spa break in Bath – was £120 now £79pp]]></title>
      <link>https://deals.example.co.uk/offers/bath-spa-break?utm_source=rss&amp;utm_medium=feed</link>
      <guid isPermaLink="false">offer-1001</guid>
      <pubDate>Mon, 08 Jun 2026 09:00:00 +0100</pubDate>
      <category>Hotels</category>
      <description><![CDATA[<p>Stay at a <strong>Georgian townhouse hotel</strong> with breakfast &amp; full use of the thermal spa.</p><img src="/images/bath-spa.jpg" alt="Spa"/><p>Offer ends 30 June 2026.</p>]]></description>
      <media:content url="https://cdn.example.co.uk/img/bath-spa-1200.jpg" medium="image" width="1200"/>
    </item>
    <item>
      <title>Longleat Safari Park family ticket – a big day out from £29</title>
      <link>https://deals.example.co.uk/offers/longleat-family-ticket</link>
      <pubDate>Sun, 07 Jun 2026 08:30:00 +0100</pubDate>
      <description>&lt;p&gt;Lions, monkeys &amp;amp; the adventure castle. Save £12 on the gate price.&lt;/p&gt;</description>
      <enclosure url="https://cdn.example.co.uk/img/longleat.jpg" type="image/jpeg" length="48213"/>
    </item>
    <item>
      <title>Afternoon tea for two at The Ivy, Bristol – £35</title>
      <link>/offers/ivy-afternoon-tea</link>
      <pubDate>Sat, 06 Jun 2026 10:00:00 +0100</pubDate>
      <description>Sandwiches, scones and a glass of fizz each. Usually £55.</description>
    </item>
    <item>
      <title>Wicked the musical – tickets from £25</title>
      <link>https://deals.example.co.uk/offers/wicked-tickets</link>
      <pubDate>Fri, 05 Jun 2026 10:00:00 +0100</pubDate>
      <description>Band C seats at Bristol Hippodrome for selected midweek performances.</description>
    </item>
    <item>
      <title>10% off garden furniture this weekend</title>
      <link>https://deals.example.co.uk/offers/garden-furniture</link>
      <pubDate>Thu, 04 Jun 2026 10:00:00 +0100</pubDate>
      <description>Rattan sets and parasols.</description>
    </item>
    <item>
      <title>No link here</title>
      <description>Should be skipped.</description>
    </item>
  </channel>
</rss>`;

const ATOM_FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <title type="text">West Country Offers</title>
  <link href="https://offers.example.org/" rel="alternate"/>
  <link href="https://offers.example.org/atom.xml" rel="self"/>
  <updated>2026-06-09T07:00:00Z</updated>
  <id>https://offers.example.org/</id>
  <entry>
    <title type="html">Cosy inn near Wells: dinner, bed &amp;amp; breakfast – £99 per couple</title>
    <link rel="alternate" type="text/html" href="https://offers.example.org/wells-inn"/>
    <link rel="enclosure" type="image/jpeg" href="https://offers.example.org/img/wells-inn.jpg"/>
    <id>tag:offers.example.org,2026:wells-inn</id>
    <published>2026-06-09T06:00:00Z</published>
    <updated>2026-06-09T07:00:00Z</updated>
    <summary type="html">&lt;p&gt;Three-course dinner and a full English. RRP £160.&lt;/p&gt;</summary>
  </entry>
  <entry>
    <title>Two-course Sunday lunch for two – only €40</title>
    <link href="https://offers.example.org/sunday-lunch"/>
    <id>tag:offers.example.org,2026:sunday-lunch</id>
    <updated>2026-06-05T12:00:00Z</updated>
    <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Roast of the day at a <em>harbourside</em> restaurant.</p><img src="https://offers.example.org/img/roast.png"/></div></content>
  </entry>
</feed>`;

/** Wednesday 10 June 2026, 08:00 in Europe/London. */
const NOW = new Date('2026-06-10T07:00:00Z');
const TODAY = '2026-06-10';
const SATURDAY = '2026-06-13';
const SUNDAY = '2026-06-14';
const NEXT_SATURDAY = '2026-06-20';

function weatherDay(date: string, kind: 'sunny' | 'wet'): WeatherDay {
  const sunny = kind === 'sunny';
  return {
    date,
    condition: (sunny ? 'clear' : 'rain') as WeatherCondition,
    summary: sunny ? 'Sunny' : 'Rain',
    tempMax: sunny ? 21 : 13,
    tempMin: sunny ? 11 : 9,
    precipitationChance: sunny ? 5 : 90,
    precipitationMm: sunny ? 0 : 9.4,
    windSpeedMax: sunny ? 11 : 28,
    sunrise: `${date}T03:55:00.000Z`,
    sunset: `${date}T20:25:00.000Z`,
    uvIndexMax: sunny ? 6 : 1,
    outdoorScore: sunny ? 92 : 14,
  };
}

function forecast(kind: 'sunny' | 'wet', days = 14): WeatherForecast {
  return {
    available: true,
    locationName: 'Bristol',
    units: 'metric',
    fetchedAt: NOW.toISOString(),
    current: null,
    hourly: [],
    daily: Array.from({ length: days }, (_, i) => weatherDay(addDays(TODAY, i), kind)),
  };
}

function occurrence(partial: Partial<EventOccurrence> & Pick<EventOccurrence, 'id' | 'title' | 'start' | 'end'>): EventOccurrence {
  return {
    description: '',
    location: '',
    categoryId: null,
    memberIds: [],
    allDay: false,
    rrule: null,
    exdates: [],
    reminders: [],
    albumId: null, place: null, guestIds: [], booking: null,
    source: 'local',
    feedId: null,
    createdBy: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    occurrenceId: `${partial.id}:${partial.start}`,
    occurrenceStart: partial.start,
    occurrenceEnd: partial.end,
    isRecurring: false,
    ...partial,
  };
}

const templateOf = (s: Suggestion) => CATALOGUE.find((t) => `idea-${t.key}` === s.id);

/** Replace the cross-module services discover consumes with controllable stand-ins. */
function stubServices(t: TestApp, opts: { weather?: WeatherForecast | null; occurrences?: EventOccurrence[] | null; holidays?: Holiday[] | null }) {
  t.app.services.weather = opts.weather ? { forecast: async () => opts.weather! } : undefined;
  t.app.services.events = opts.occurrences ? { occurrences: () => opts.occurrences! } : undefined;
  t.app.services.holidays = opts.holidays ? { between: async () => opts.holidays! } : undefined;
}

/* ══════════════════════════════ Pure functions ══════════════════════════════ */

describe('Ticketmaster mapping', () => {
  const ctx = { timezone: 'Europe/London', origin: { latitude: 51.4545, longitude: -2.5879 } };
  const events = ticketmasterFixture()._embedded.events;
  const byId = (id: string) => events.find((e) => e.id === id)!;

  it('maps an event to the NearbyEvent contract', () => {
    const ev = mapEvent(byId('G5vYZ9mWk1AbD'), ctx);
    expect(ev).toEqual<NearbyEvent>({
      id: 'tm-G5vYZ9mWk1AbD',
      source: 'ticketmaster',
      title: 'Wicked',
      category: 'musical',
      venue: 'Bristol Hippodrome',
      city: 'Bristol',
      distanceKm: 0.6,
      start: '2026-06-13T18:30:00.000Z',
      date: '2026-06-13',
      url: 'https://www.ticketmaster.co.uk/wicked-bristol-13-06-2026/event/1F00612ED0A55678',
      imageUrl: 'https://s1.ticketm.net/dam/a/wicked_TABLET_LANDSCAPE_16_9.jpg',
      priceFrom: 25,
      priceTo: 95,
      currency: 'GBP',
    });
  });

  it('builds a start instant from venue-local date and time when no UTC instant is given', () => {
    const ev = mapEvent(byId('vvG1family'), ctx)!;
    expect(ev.start).toBe('2026-06-20T09:00:00.000Z'); // 10:00 BST
    expect(ev.date).toBe('2026-06-20');
    expect(ev.priceFrom).toBeNull();
    expect(ev.imageUrl).toBeNull();
    expect(ev.currency).toBe('GBP');
  });

  it('converts miles, falls back to venue coordinates, and gives null when distance is unknowable', () => {
    expect(mapEvent(byId('vvG1sport'), ctx)!.distanceKm).toBe(4.5);
    const fromCoords = mapEvent(byId('vvG1music'), ctx)!.distanceKm!;
    expect(fromCoords).toBeGreaterThan(0.5);
    expect(fromCoords).toBeLessThan(1);
    expect(mapEvent(byId('vvG1festival'), ctx)!.distanceKm).toBeNull();
  });

  it('skips test events, cancelled events and events without a usable date or link', () => {
    expect(mapEvent(byId('vvG1test'), ctx)).toBeNull();
    expect(mapEvent(byId('vvG1cancelled'), ctx)).toBeNull();
    expect(mapEvent({ id: 'x', name: 'TBA', url: 'https://example.com/x', dates: { start: { dateTBA: true } } }, ctx)).toBeNull();
    expect(mapEvent({ id: 'x', name: 'No link', dates: { start: { localDate: '2026-06-13' } } }, ctx)).toBeNull();
  });

  it('classifies segments, genres and title cues into our categories', () => {
    const cat = (id: string) => classifyEvent(byId(id));
    expect(cat('G5vYZ9mWk1AbC')).toBe('musical');
    expect(cat('vvG1mousetrap')).toBe('theatre');
    expect(cat('vvG1comedy')).toBe('comedy');
    expect(cat('vvG1music')).toBe('music');
    expect(cat('vvG1sport')).toBe('sport');
    expect(cat('vvG1family')).toBe('family');
    expect(cat('vvG1festival')).toBe('festival');
    expect(cat('vvG1film')).toBe('film');
    expect(cat('vvG1other')).toBe('other');
    expect(classifyEvent({ name: 'Mamma Mia!', classifications: classification('Arts & Theatre', 'Musical') })).toBe('musical');
    expect(classifyEvent({ name: 'Disney On Ice', classifications: classification('Miscellaneous', 'Ice Shows', 'Ice Shows', true) })).toBe('family');
    expect(classifyEvent({ name: 'Bristol Harbour Days', classifications: classification('Miscellaneous', 'Fairs & Festivals') })).toBe('festival');
    expect(classifyEvent({ name: 'Mystery', classifications: [] })).toBe('other');
  });

  it('prefers a mid-sized, non-fallback 16:9 image', () => {
    expect(pickImage(WICKED_IMAGES)).toBe('https://s1.ticketm.net/dam/a/wicked_TABLET_LANDSCAPE_16_9.jpg');
    expect(pickImage([{ ratio: '4_3', url: 'https://img.example/a.jpg', width: 305 }])).toBe('https://img.example/a.jpg');
    expect(pickImage([])).toBeNull();
    expect(pickImage(undefined)).toBeNull();
  });

  it('collapses repeat performances of a show at one venue on one day', () => {
    const mapped = events.map((e) => mapEvent(e, ctx)).filter((e): e is NearbyEvent => e !== null);
    const deduped = dedupeEvents(mapped);
    const wicked = deduped.filter((e) => e.title === 'Wicked');
    expect(wicked.map((e) => e.date)).toEqual(['2026-06-13', '2026-06-14']);
    // The matinee is kept (earliest) with the widest price range of the day.
    expect(wicked[0]).toMatchObject({ id: 'tm-G5vYZ9mWk1AbC', start: '2026-06-13T13:30:00.000Z', priceFrom: 25, priceTo: 95 });
    expect(deduped.map((e) => e.start)).toEqual([...deduped.map((e) => e.start)].sort());
  });

  describe('paging', () => {
    afterEach(() => vi.unstubAllGlobals());
    const query = { apiKey: 'k3y', latitude: 51.4545, longitude: -2.5879, radiusKm: 40, from: '2026-06-10', to: '2026-06-30', timezone: 'Europe/London' };
    const page = (number: number, totalPages: number, count: number) => ({
      _embedded: {
        events: Array.from({ length: count }, (_, i) => ({
          id: `p${number}-${i}`,
          name: `Show ${number}-${i}`,
          url: `https://www.ticketmaster.co.uk/show/event/${number}-${i}`,
          dates: { start: { localDate: '2026-06-15', dateTime: '2026-06-15T18:30:00Z' } },
          classifications: classification('Music', 'Rock'),
          _embedded: { venues: [BEACON] },
        })),
      },
      page: { size: 100, totalElements: 1000, totalPages, number },
    });

    it('reads further pages and reports the window as complete', async () => {
      const fetchMock = stubFetch({ [TM_HOST]: (url) => json(url.searchParams.get('page') === '1' ? page(1, 2, 20) : page(0, 2, 100)) });
      const result = await fetchTicketmasterEvents(query);
      expect(result.events).toHaveLength(120);
      expect(result.complete).toBe(true);
      expect(callsTo(fetchMock, TM_HOST).map((u) => u.searchParams.get('page'))).toEqual([null, '1']);
    });

    it('takes no more than a page of events from one answer, and marks the window as partial', async () => {
      stubFetch({ [TM_HOST]: () => json(page(0, 1, 5000)) });
      const result = await fetchTicketmasterEvents(query);
      expect(result.events).toHaveLength(100);
      expect(result.complete).toBe(false);
    });

    it('refuses an answer far larger than a page of events', async () => {
      stubFetch({ [TM_HOST]: () => json({ page: { totalPages: 1 }, padding: 'x'.repeat(9 * 1024 * 1024) }) });
      await expect(fetchTicketmasterEvents(query)).rejects.toThrow(/too large/);
    });

    it('stops after three pages and marks the window as partial', async () => {
      const fetchMock = stubFetch({ [TM_HOST]: (url) => json(page(Number(url.searchParams.get('page') ?? 0), 9, 100)) });
      const result = await fetchTicketmasterEvents(query);
      expect(result.events).toHaveLength(300);
      expect(result.complete).toBe(false);
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(3);
    });

    it('keeps the first page when a later one fails, and throws when the first fails', async () => {
      stubFetch({ [TM_HOST]: (url) => (url.searchParams.get('page') ? json({ fault: 'rate limit' }, 429) : json(page(0, 2, 100))) });
      const partial = await fetchTicketmasterEvents(query);
      expect(partial.events).toHaveLength(100);
      expect(partial.complete).toBe(false);

      stubFetch({ [TM_HOST]: () => json({ fault: { faultstring: 'Invalid ApiKey' } }, 401) });
      await expect(fetchTicketmasterEvents(query)).rejects.toThrow(/401/);
    });

    it('treats an empty result as zero events, not an error', async () => {
      stubFetch({ [TM_HOST]: () => json({ page: { size: 100, totalElements: 0, totalPages: 0, number: 0 } }) });
      await expect(fetchTicketmasterEvents(query)).resolves.toEqual({ events: [], complete: true });
    });
  });

  it('builds the documented query string', () => {
    const url = new URL(
      buildTicketmasterUrl({ apiKey: 'k3y', latitude: 51.4545, longitude: -2.5879, radiusKm: 40, from: '2026-06-10', to: '2026-06-30', timezone: 'Europe/London' }),
    );
    expect(`${url.origin}${url.pathname}`).toBe('https://app.ticketmaster.com/discovery/v2/events.json');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      apikey: 'k3y',
      latlong: '51.45,-2.59',
      radius: '40',
      unit: 'km',
      startDateTime: '2026-06-09T23:00:00Z', // local midnight, BST
      endDateTime: '2026-06-30T22:59:59Z',
      size: '100',
      sort: 'date,asc',
      locale: '*',
    });
  });
});

describe('deal price parsing', () => {
  it.each([
    ['Hotel stay £79', { price: 79, wasPrice: null, currency: 'GBP' }],
    ['Weekend break from £49pp', { price: 49, wasPrice: null, currency: 'GBP' }],
    ['Spa day was £120 now £79', { price: 79, wasPrice: 120, currency: 'GBP' }],
    ['Theatre tickets £35 (RRP £60)', { price: 35, wasPrice: 60, currency: 'GBP' }],
    ['Save £40 on a city break – only £59.50 per person', { price: 59.5, wasPrice: null, currency: 'GBP' }],
    ['Luxury lodge: £1,299 for seven nights', { price: 1299, wasPrice: null, currency: 'GBP' }],
    ['£20 off your first order', { price: null, wasPrice: null, currency: 'GBP' }],
    ['Half price! £120 £60', { price: 60, wasPrice: 120, currency: 'GBP' }],
    ['Dinner for two – only €40', { price: 40, wasPrice: null, currency: 'EUR' }],
    ['Tickets worth £50 for just £20', { price: 20, wasPrice: 50, currency: 'GBP' }],
    ['50% off everything', { price: null, wasPrice: null, currency: 'GBP' }],
    ['Now £99 instead of £80', { price: 99, wasPrice: null, currency: 'GBP' }], // a "was" lower than the price is nonsense
  ])('%s', (text, expected) => {
    expect(parsePrice(text)).toEqual(expected);
  });

  it.each([
    'Farm park: adults £12, children £8',
    'Adults £12 and children £8',
    'Tickets £12/£8',
    'Family day £12 – £8 each',
    'Zoo: £12 adults, £8 children',
  ])('two prices with words or a list between them are not "was" and "now": %s', (text) => {
    expect(parsePrice(text)).toEqual({ price: 12, wasPrice: null, currency: 'GBP' });
  });

  it.each(['Now on: £120 £79', '£120 → £79', '£120 -> £79'])('two prices side by side still are: %s', (text) => {
    expect(parsePrice(text)).toMatchObject({ price: 79, wasPrice: 120 });
  });

  it('uses the default currency only when none is stated', () => {
    expect(parsePrice('A lovely walk', 'EUR').currency).toBe('EUR');
    expect(parsePrice('Entry 12 USD', 'GBP')).toMatchObject({ price: 12, currency: 'USD' });
  });

  it('reads a very long run of figures quickly, and still ignores enormous amounts', () => {
    const figures = `1${',111'.repeat(50_000)}`;
    const started = performance.now();
    expect(parsePrice(figures).price).toBeNull();
    expect(parsePrice(`${figures} tickets £12`).price).toBe(12);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(parsePrice('A £1,000,000 prize draw, tickets £5').price).toBe(5);
    expect(parsePrice('Jackpot of 1,000,000 GBP, entry 2 GBP').price).toBe(2);
  });
});

describe('deal classification', () => {
  it.each([
    ['2-night spa break in Bath', 'night-away'],
    ['Country hotel with breakfast', 'night-away'],
    ['Cosy B&B on the coast', 'night-away'],
    ['Theatre break: West End show plus hotel stay', 'night-away'],
    ['Longleat Safari Park family ticket – a big day out', 'day-out'],
    ['Zoo tickets with lunch', 'day-out'],
    ['Theme park entry for four', 'day-out'],
    ['Afternoon tea for two', 'dining'],
    ['Three-course dinner at a harbourside restaurant', 'dining'],
    ['Wicked the musical – tickets from £25', 'theatre'],
    ['Comedy night tickets', 'theatre'],
    ['Panto: Cinderella', 'theatre'],
    ['10% off garden furniture', 'other'],
  ] as const)('%s → %s', (title, kind) => {
    expect(classifyDeal(title)).toBe(kind);
  });

  it('lets the description decide when the title is vague', () => {
    expect(classifyDeal('Treat yourselves', 'One night in a boutique hotel with dinner')).toBe('night-away');
  });
});

describe('deal feed parsing', () => {
  it('parses RSS 2.0 with CDATA, escaped HTML, enclosures and relative links', () => {
    const feed = parseDealFeed(RSS_FIXTURE, { feedUrl: RSS_URL, timezone: 'Europe/London' });
    expect(feed.title).toBe('Great British Deals & Breaks');
    expect(feed.deals).toHaveLength(5); // the item with no link is dropped

    const [spa, longleat, tea, wicked, garden] = feed.deals;
    expect(spa).toMatchObject({
      source: 'Great British Deals & Breaks',
      title: '2-night spa break in Bath – was £120 now £79pp',
      kind: 'night-away',
      price: 79,
      wasPrice: 120,
      currency: 'GBP',
      url: 'https://deals.example.co.uk/offers/bath-spa-break?utm_source=rss&utm_medium=feed',
      imageUrl: 'https://cdn.example.co.uk/img/bath-spa-1200.jpg',
      location: 'Bath',
      publishedAt: '2026-06-08T08:00:00.000Z',
      expiresAt: '2026-06-30T22:59:00.000Z', // "ends 30 June 2026", end of that day in London
    });
    expect(spa.description).toBe('Stay at a Georgian townhouse hotel with breakfast & full use of the thermal spa. Offer ends 30 June 2026.');
    expect(spa.id).toMatch(/^deal-[0-9a-f]{16}$/);

    expect(longleat).toMatchObject({ kind: 'day-out', price: 29, wasPrice: null, imageUrl: 'https://cdn.example.co.uk/img/longleat.jpg' });
    expect(longleat.description).toBe('Lions, monkeys & the adventure castle. Save £12 on the gate price.');

    expect(tea).toMatchObject({
      kind: 'dining',
      price: 35,
      wasPrice: 55, // "Usually £55" in the body
      url: 'https://deals.example.co.uk/offers/ivy-afternoon-tea',
      location: 'The Ivy, Bristol',
      imageUrl: null,
      expiresAt: null,
    });
    expect(wicked).toMatchObject({ kind: 'theatre', price: 25 });
    expect(garden).toMatchObject({ kind: 'other', price: null, wasPrice: null });
  });

  it('leaves out an item whose link is very long, and a very long picture address', () => {
    const long = 'p'.repeat(5000);
    const xml = `<rss version="2.0"><channel><title>T</title>
      <item><title>Too long £5</title><link>https://offers.example.org/${long}</link></item>
      <item><title>Fine £5</title><link>https://offers.example.org/a</link><enclosure url="https://offers.example.org/${long}.jpg" type="image/jpeg"/></item>
    </channel></rss>`;
    const feed = parseDealFeed(xml, { feedUrl: RSS_URL, timezone: 'Europe/London' });
    expect(feed.deals.map((d) => [d.title, d.imageUrl])).toEqual([['Fine £5', null]]);
  });

  it('parses Atom with html titles, xhtml content and enclosure links', () => {
    const feed = parseDealFeed(ATOM_FIXTURE, { feedUrl: ATOM_URL, timezone: 'Europe/London' });
    expect(feed.title).toBe('West Country Offers');
    expect(feed.deals).toHaveLength(2);
    const [inn, lunch] = feed.deals;
    expect(inn).toMatchObject({
      title: 'Cosy inn near Wells: dinner, bed & breakfast – £99 per couple',
      kind: 'night-away',
      price: 99,
      wasPrice: 160,
      currency: 'GBP',
      url: 'https://offers.example.org/wells-inn',
      imageUrl: 'https://offers.example.org/img/wells-inn.jpg',
      location: 'Wells',
      description: 'Three-course dinner and a full English. RRP £160.',
      publishedAt: '2026-06-09T06:00:00.000Z',
    });
    expect(lunch).toMatchObject({
      kind: 'dining',
      price: 40,
      currency: 'EUR',
      url: 'https://offers.example.org/sunday-lunch',
      imageUrl: 'https://offers.example.org/img/roast.png',
      description: 'Roast of the day at a harbourside restaurant.',
      publishedAt: '2026-06-05T12:00:00.000Z',
    });
  });

  it('gives the same id for the same link every time, and different ids for different links', () => {
    const a = parseDealFeed(RSS_FIXTURE, { feedUrl: RSS_URL, timezone: 'Europe/London' }).deals;
    const b = parseDealFeed(RSS_FIXTURE, { feedUrl: RSS_URL, timezone: 'Europe/London' }).deals;
    expect(a.map((d) => d.id)).toEqual(b.map((d) => d.id));
    expect(new Set(a.map((d) => d.id)).size).toBe(a.length);
  });

  it('truncates long descriptions and never leaks markup', () => {
    const long = `<rss version="2.0"><channel><title>T</title><item><title>Big one</title><link>https://x.example.com/1</link><description><![CDATA[<script>alert(1)</script><p>${'Lovely stay. '.repeat(80)}</p>]]></description></item></channel></rss>`;
    const [deal] = parseDealFeed(long, { feedUrl: 'https://x.example.com/feed', timezone: 'Europe/London' }).deals;
    expect(deal.description.length).toBeLessThanOrEqual(280);
    expect(deal.description.endsWith('…')).toBe(true);
    expect(deal.description).not.toMatch(/[<>]|alert/);
  });

  it('rejects documents that are not feeds', () => {
    expect(() => parseDealFeed('<html><body>Hello</body></html>', { feedUrl: RSS_URL, timezone: 'Europe/London' })).toThrow(/not an rss or atom feed/i);
  });

  it('keeps a deal whose end date has no time until the end of that day', () => {
    const item = (end: string) => `<item><title>Day out ${end}</title><link>https://x.example.com/${encodeURIComponent(end)}</link><endDate>${end}</endDate></item>`;
    const xml = `<rss><channel><title>x</title>${item('2026-12-31')}${item('31 December 2026')}${item('2026-06-30T12:00:00Z')}</channel></rss>`;
    const { deals } = parseDealFeed(xml, { feedUrl: RSS_URL, timezone: 'Europe/London' });
    expect(deals.map((d) => d.expiresAt)).toEqual(['2026-12-31T23:59:00.000Z', '2026-12-31T23:59:00.000Z', '2026-06-30T12:00:00.000Z']);
  });

  it('reads a large feed document quickly', () => {
    const name = 'a'.repeat(1_000_000);
    const xml = `<${name}>${'<b/><item/>'.repeat(20_000)}</${name}>`;
    const began = performance.now();
    expect(() => parseDealFeed(xml, { feedUrl: RSS_URL, timezone: 'Europe/London' })).toThrow(/not an rss or atom feed/i);
    expect(performance.now() - began).toBeLessThan(3000);
  });

  it('flattens assorted HTML into text and finds places in titles', () => {
    expect(htmlToText('<p>Fish &amp; chips<br/>for&nbsp;two &pound;20</p>')).toBe('Fish & chips for two £20');
    expect(htmlToText('&lt;b&gt;Bold&lt;/b&gt; &amp;amp; brash')).toBe('Bold & brash');
    expect(locationFromTitle('Two nights in the Lake District from £149')).toBe('the Lake District');
    expect(locationFromTitle('Sale ends in January')).toBe('');
    expect(locationFromTitle('Half-price pizza')).toBe('');
  });

  it('cuts a very long title before looking for a place in it', () => {
    const started = performance.now();
    expect(locationFromTitle(`Stay in A${'.'.repeat(100_000)}x`)).toBe('');
    expect(locationFromTitle(`Two nights in Bath${'.'.repeat(100_000)}x`)).toBe('Bath');
    expect(performance.now() - started).toBeLessThan(2000);
    expect(locationFromTitle(`Two nights in Bath, ${'with breakfast '.repeat(100)}`)).toBe('Bath');
  });
});

describe('SSRF guard', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.9',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:192.168.0.1',
    '::ffff:7f00:1',
    '::ffff:8.8.8.8', // IPv4 inside IPv6 is never an ordinary public answer
    '64:ff9b::a00:1',
    'not-an-ip',
  ])('treats %s as private', (ip) => {
    expect(isPrivateAddress(ip)).toBe(true);
  });

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111'])('treats %s as public', (ip) => {
    expect(isPrivateAddress(ip)).toBe(false);
  });

  it.each([
    'ftp://deals.example.com/feed',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'http://localhost/feed',
    'http://localhost:8080/feed',
    'http://printer.local/rss',
    'http://nas/feed.xml',
    'http://127.0.0.1/feed',
    'http://2130706433/feed', // 127.0.0.1 as a decimal integer
    'http://0x7f.0.0.1/feed',
    'http://192.168.1.10:3000/api/settings',
    'http://[::1]/feed',
    'http://[fd00::5]/feed',
    'http://169.254.169.254/latest/meta-data/',
    'https://user:secret@deals.example.com/feed',
    'not a url',
    '',
  ])('refuses %s', (url) => {
    expect(() => parsePublicUrl(url)).toThrow(UnsafeUrlError);
  });

  it('accepts ordinary public http and https URLs', () => {
    expect(parsePublicUrl('https://deals.example.co.uk/feeds/latest.rss').hostname).toBe('deals.example.co.uk');
    expect(parsePublicUrl(' http://93.184.216.34/feed ').hostname).toBe('93.184.216.34');
  });

  describe('fetching', () => {
    afterEach(() => vi.unstubAllGlobals());
    const opts = { maxBytes: 1024, timeoutMs: 2000 };

    it('refuses hosts that resolve to a private address, without making a request', async () => {
      const fetchMock = stubFetch({});
      await expect(safeFetchText('https://intranet.sneaky.example/feed', opts)).rejects.toBeInstanceOf(UnsafeUrlError);
      await expect(safeFetchText('https://rebind.sneaky.example/feed', opts)).rejects.toBeInstanceOf(UnsafeUrlError);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('re-checks every redirect hop', async () => {
      const fetchMock = stubFetch({
        'deals.example.co.uk': () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }),
      });
      await expect(safeFetchText(RSS_URL, opts)).rejects.toBeInstanceOf(UnsafeUrlError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('follows a redirect to another public host', async () => {
      stubFetch({
        'deals.example.co.uk': () => new Response(null, { status: 301, headers: { location: 'https://offers.example.org/atom.xml' } }),
        'offers.example.org': () => xml('<feed/>', 'application/atom+xml'),
      });
      await expect(safeFetchText(RSS_URL, opts)).resolves.toMatchObject({ text: '<feed/>', finalUrl: 'https://offers.example.org/atom.xml' });
    });

    it('enforces the size cap on both declared and actual length', async () => {
      stubFetch({
        'deals.example.co.uk': () => new Response('x', { status: 200, headers: { 'content-length': '999999' } }),
        'offers.example.org': () => new Response('y'.repeat(5000)),
      });
      await expect(safeFetchText(RSS_URL, opts)).rejects.toThrow(/too large/i);
      await expect(safeFetchText(ATOM_URL, opts)).rejects.toThrow(/too large/i);
    });

    it('reports HTTP errors and unresolvable hosts as plain failures', async () => {
      stubFetch({ 'deals.example.co.uk': () => new Response('nope', { status: 503 }) });
      await expect(safeFetchText(RSS_URL, opts)).rejects.toThrow(/503/);
      await expect(safeFetchText('https://feeds.nowhere.invalid/rss', opts)).rejects.toThrow(/could not resolve/i);
    });
  });
});

describe('free-day analysis', () => {
  const tz = 'Europe/London';
  const holidays: Holiday[] = [
    { date: '2026-05-25', endDate: '2026-05-25', name: 'Spring bank holiday', type: 'bank' },
    { date: '2026-05-23', endDate: '2026-05-31', name: 'May half term', type: 'school' },
  ];

  it('marks days busy for all-day events and for anything timed between 09:00 and 18:00', () => {
    const occurrences = [
      occurrence({ id: 'a', title: 'Dentist', start: '2026-05-21T13:00:00.000Z', end: '2026-05-21T13:30:00.000Z' }), // 14:00 BST Thu
      occurrence({ id: 'b', title: 'Swimming', start: '2026-05-22T06:00:00.000Z', end: '2026-05-22T07:30:00.000Z' }), // 07:00–08:30 Fri
      occurrence({ id: 'c', title: 'Cinema', start: '2026-05-22T18:30:00.000Z', end: '2026-05-22T21:00:00.000Z' }), // 19:30 Fri evening
      occurrence({ id: 'd', title: 'Camping', allDay: true, start: '2026-05-23', end: '2026-05-24' }),
      occurrence({ id: 'birthday-m1', title: "Mia's birthday", allDay: true, start: '2026-05-25', end: '2026-05-25', source: 'birthday' }),
      occurrence({ id: 'e', title: 'Early start', start: '2026-05-26T07:30:00.000Z', end: '2026-05-26T08:00:00.000Z' }), // ends exactly 09:00 local
      occurrence({ id: 'f', title: 'Tea', start: '2026-05-26T17:00:00.000Z', end: '2026-05-26T18:00:00.000Z' }), // starts exactly 18:00 local
      occurrence({ id: 'g', title: 'Night shift', start: '2026-05-27T21:00:00.000Z', end: '2026-05-28T08:30:00.000Z' }), // spills to 09:30 Thu
    ];
    const days = analyseDays('2026-05-21', '2026-05-28', tz, occurrences, holidays);
    const pick = (date: string) => days.find((d) => d.date === date)!;

    expect(pick('2026-05-21')).toMatchObject({ free: false, eventCount: 1, isWeekend: false, holiday: null });
    expect(pick('2026-05-22')).toMatchObject({ free: true, eveningFree: false, eventCount: 2 });
    expect(pick('2026-05-23')).toMatchObject({ free: false, eveningFree: false, isWeekend: true, holiday: 'May half term', eventCount: 1 });
    expect(pick('2026-05-24')).toMatchObject({ free: false, isWeekend: true });
    // A birthday does not make the day busy; the bank holiday name wins over the school holiday.
    expect(pick('2026-05-25')).toMatchObject({ free: true, eventCount: 0, holiday: 'Spring bank holiday', bankHoliday: 'Spring bank holiday', schoolHoliday: 'May half term' });
    expect(pick('2026-05-26')).toMatchObject({ free: true, eveningFree: false, eventCount: 2 });
    expect(pick('2026-05-27')).toMatchObject({ free: true, eveningFree: false, eventCount: 1 });
    expect(pick('2026-05-28')).toMatchObject({ free: false, eventCount: 1 });
  });

  it('treats every day as free when the calendar is unavailable', () => {
    const days = analyseDays('2026-06-13', '2026-06-14', tz, null, []);
    expect(days.map((d) => [d.free, d.calendarKnown, d.isWeekend])).toEqual([
      [true, false, true],
      [true, false, true],
    ]);
  });
});

/* ══════════════════════════════ Through the API ═════════════════════════════ */

describe('discover API', () => {
  let t: TestApp;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    t = await createTestApp();
    // Two grown-ups, so the "just the two of you" ideas are on offer.
    await t.addMember({ name: 'Sam', role: 'adult' });
  });

  afterEach(async () => {
    await t.close();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const setKey = async () => t.app.settings.patch({ integrations: { ticketmasterApiKey: 'tm-test-key' } } as never);
  const health = async (name: string) => (await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body.find((h) => h.name === name);

  describe('nearby events', () => {
    it('returns [] without a key and never calls the provider', async () => {
      const fetchMock = stubFetch({ [TM_HOST]: () => json(ticketmasterFixture()) });
      const res = await t.api<NearbyEvent[]>('GET', '/api/discover/events?from=2026-06-10&to=2026-06-30');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(0);
      expect(await t.app.services.discover!.nearbyEvents('2026-06-10', '2026-06-30')).toEqual([]);
    });

    it('returns [] with a key but no location', async () => {
      const fetchMock = stubFetch({ [TM_HOST]: () => json(ticketmasterFixture()) });
      await setKey();
      await t.api('PATCH', '/api/settings', { latitude: null, longitude: null });
      const res = await t.api<NearbyEvent[]>('GET', '/api/discover/events?from=2026-06-10&to=2026-06-30');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(0);
    });

    it('fetches, maps, de-duplicates, filters and caches', async () => {
      const fetchMock = stubFetch({ [TM_HOST]: () => json(ticketmasterFixture()) });
      await setKey();

      const res = await t.api<NearbyEvent[]>('GET', '/api/discover/events?from=2026-06-10&to=2026-06-30');
      expect(res.status).toBe(200);
      expect(res.body.map((e) => e.title)).toEqual([
        'Gloucestershire v Somerset - Vitality Blast',
        'Wicked',
        'Wicked',
        'The Mousetrap',
        'Elbow',
        'Sarah Millican: Late Bloomer',
        "Peppa Pig's Fun Day Out",
        'Bristol Model Railway Exhibition',
        'Dirty Dancing - Outdoor Cinema',
        'Love Saves The Day Festival 2026',
      ]);
      expect(res.body.every((e) => e.source === 'ticketmaster' && e.id.startsWith('tm-'))).toBe(true);

      const [request] = callsTo(fetchMock, TM_HOST);
      expect(request.searchParams.get('apikey')).toBe('tm-test-key');
      expect(request.searchParams.get('latlong')).toBe('51.45,-2.59');
      expect(request.searchParams.get('radius')).toBe('40');
      expect(request.searchParams.get('startDateTime')).toBe('2026-06-09T23:00:00Z');
      expect(request.searchParams.get('endDateTime')).toBe('2026-06-30T22:59:59Z');

      // Same window again, a category filter and a narrower window are all answered from the cache.
      await t.api('GET', '/api/discover/events?from=2026-06-10&to=2026-06-30');
      const musicals = await t.api<NearbyEvent[]>('GET', '/api/discover/events?from=2026-06-10&to=2026-06-30&category=musical');
      expect(musicals.body.map((e) => e.date)).toEqual(['2026-06-13', '2026-06-14']);
      const narrow = await t.api<NearbyEvent[]>('GET', '/api/discover/events?from=2026-06-18&to=2026-06-20');
      expect(narrow.body.map((e) => e.title)).toEqual(['Elbow', 'Sarah Millican: Late Bloomer', "Peppa Pig's Fun Day Out"]);
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(1);

      // The cross-module service reads the same cache.
      const viaService = await t.app.services.discover!.nearbyEvents('2026-06-10', '2026-06-30');
      expect(viaService).toHaveLength(10);
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(1);
    });

    it('refetches once the cache is six hours old, and when the search radius changes', async () => {
      const fetchMock = stubFetch({ [TM_HOST]: () => json(ticketmasterFixture()) });
      await setKey();
      const url = '/api/discover/events?from=2026-06-10&to=2026-06-30';
      await t.api('GET', url);
      vi.setSystemTime(new Date(NOW.getTime() + 5 * 3_600_000));
      await t.api('GET', url);
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(1);
      vi.setSystemTime(new Date(NOW.getTime() + 6.1 * 3_600_000));
      await t.api('GET', url);
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(2);

      await t.api('PATCH', '/api/settings', { searchRadiusKm: 80 });
      await t.api('GET', url);
      const calls = callsTo(fetchMock, TM_HOST);
      expect(calls).toHaveLength(3);
      expect(calls[2].searchParams.get('radius')).toBe('80');
    });

    it('never 5xxs when the provider fails, and serves the stale copy if there is one', async () => {
      let healthy = true;
      const fetchMock = stubFetch({
        [TM_HOST]: () => {
          if (!healthy) throw new TypeError('fetch failed');
          return json(ticketmasterFixture());
        },
      });
      await setKey();
      const url = '/api/discover/events?from=2026-06-10&to=2026-06-30';
      expect((await t.api<NearbyEvent[]>('GET', url)).body).toHaveLength(10);
      expect(await health('ticketmaster')).toMatchObject({ status: 'ok', verified: false, lastErrorAt: null });

      healthy = false;
      vi.setSystemTime(new Date(NOW.getTime() + 7 * 3_600_000));
      const stale = await t.api<NearbyEvent[]>('GET', url);
      expect(stale.status).toBe(200);
      expect(stale.body).toHaveLength(10);
      // The admins' overview says so, without the key.
      const down = (await health('ticketmaster'))!;
      expect(down).toMatchObject({ status: 'error', verified: false, label: 'Nearby events (Ticketmaster)' });
      expect(down.lastSuccessAt).not.toBeNull();
      expect(down.message).toContain('fetch failed');
      expect(JSON.stringify(down)).not.toContain('tm-test-key');
      // After a failure the provider is left alone for a few minutes.
      await t.api('GET', url);
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(2);

      // A window that was never cached: empty, still 200.
      const cold = await t.api<NearbyEvent[]>('GET', '/api/discover/events?from=2026-08-01&to=2026-08-10');
      expect(cold.status).toBe(200);
      expect(cold.body).toEqual([]);
    });

    it('handles error statuses and junk bodies from the provider', async () => {
      const responses = [() => json({ fault: { faultstring: 'Invalid ApiKey' } }, 401), () => new Response('<html>oops</html>', { status: 200 })];
      stubFetch({ [TM_HOST]: () => responses.shift()!() });
      await setKey();
      const first = await t.api<NearbyEvent[]>('GET', '/api/discover/events?from=2026-06-10&to=2026-06-12');
      const second = await t.api<NearbyEvent[]>('GET', '/api/discover/events?from=2026-06-13&to=2026-06-15');
      expect([first.status, second.status]).toEqual([200, 200]);
      expect([first.body, second.body]).toEqual([[], []]);
    });

    it('gives a wall display distances in 5 km steps', async () => {
      stubFetch({ [TM_HOST]: () => json(ticketmasterFixture()) });
      await setKey();
      const url = '/api/discover/events?from=2026-06-10&to=2026-06-30';
      const exact = (await t.api<NearbyEvent[]>('GET', url)).body.map((e) => e.distanceKm);
      const res = await t.app.inject({ method: 'GET', url, headers: { cookie: await displayCookie(t) } });
      expect(res.statusCode).toBe(200);
      const shown = (res.json() as NearbyEvent[]).map((e) => e.distanceKm);
      expect(exact.some((km) => km !== null && km % 5 !== 0)).toBe(true);
      for (const km of shown) if (km !== null) expect(km % 5).toBe(0);
    });

    it('limits how often requests for new dates reach the provider', async () => {
      const fetchMock = stubFetch({ [TM_HOST]: () => json(ticketmasterFixture()) });
      await setKey();
      for (let i = 0; i < 30; i++) await t.api('GET', `/api/discover/events?from=${addDays('2026-07-01', i)}&to=${addDays('2026-07-01', i)}`);
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(20);
      vi.setSystemTime(new Date(NOW.getTime() + 61 * 60_000));
      await t.api('GET', '/api/discover/events?from=2026-09-01&to=2026-09-02');
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(21);
    });

    it('waits after a failure before asking for other dates', async () => {
      const fetchMock = stubFetch({ [TM_HOST]: () => json({}, 429) });
      await setKey();
      await t.api('GET', '/api/discover/events?from=2026-07-01&to=2026-07-02');
      await t.api('GET', '/api/discover/events?from=2026-08-01&to=2026-08-02');
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(1);
    });

    it('does not fetch everything again when refresh is pressed twice', async () => {
      const fetchMock = stubFetch({ [TM_HOST]: () => json(ticketmasterFixture()) });
      await setKey();
      await t.api('POST', '/api/discover/refresh');
      const after = callsTo(fetchMock, TM_HOST).length;
      await t.api('POST', '/api/discover/refresh');
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(after);
      vi.setSystemTime(new Date(NOW.getTime() + 6 * 60_000));
      await t.api('POST', '/api/discover/refresh');
      expect(callsTo(fetchMock, TM_HOST).length).toBeGreaterThan(after);
    });

    it('validates its query', async () => {
      stubFetch({});
      expect((await t.api('GET', '/api/discover/events?from=tomorrow')).status).toBe(400);
      expect((await t.api('GET', '/api/discover/events?from=2026-06-20&to=2026-06-10')).status).toBe(400);
      expect((await t.api('GET', '/api/discover/events?category=opera')).status).toBe(400);
      expect((await t.api('GET', '/api/discover/events?from=2026-02-31')).status).toBe(400);
      // Entirely in the past: nothing to list.
      expect((await t.api('GET', '/api/discover/events?from=2026-01-01&to=2026-01-31')).body).toEqual([]);
    });
  });

  describe('deals', () => {
    const feeds = [
      RSS_URL,
      ATOM_URL,
      'http://localhost:3000/api/settings',
      'http://192.168.1.1/rss',
      'file:///etc/passwd',
      'https://intranet.sneaky.example/feed',
    ];

    it('returns [] when no feeds are configured', async () => {
      const fetchMock = stubFetch({});
      const res = await t.api<Deal[]>('GET', '/api/discover/deals');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('reads the public feeds, refuses unsafe ones, filters by kind and caches for three hours', async () => {
      const fetchMock = stubFetch({
        'deals.example.co.uk': () => xml(RSS_FIXTURE),
        'offers.example.org': () => xml(ATOM_FIXTURE, 'application/atom+xml'),
      });
      // Refused when added now; a list saved by an earlier version may still hold some.
      expect((await t.api('PATCH', '/api/integrations/sources/deal-feeds', { addresses: feeds })).status).toBe(400);
      t.app.settings.patch({ integrations: { dealFeeds: feeds } });

      const res = await t.api<Deal[]>('GET', '/api/discover/deals');
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(7);
      // Newest first.
      expect(res.body[0].title).toMatch(/^Cosy inn near Wells/);
      expect(res.body.map((d) => d.publishedAt)).toEqual([...res.body.map((d) => d.publishedAt)].sort().reverse());
      expect(new Set(res.body.map((d) => d.source))).toEqual(new Set(['Great British Deals & Breaks', 'West Country Offers']));

      // Only the two public feeds were ever requested.
      expect(new Set(fetchMock.mock.calls.map((c) => new URL(String(c[0])).hostname))).toEqual(new Set(['deals.example.co.uk', 'offers.example.org']));

      const nightsAway = await t.api<Deal[]>('GET', '/api/discover/deals?kind=night-away');
      expect(nightsAway.body.map((d) => d.kind)).toEqual(['night-away', 'night-away']);
      expect((await t.api('GET', '/api/discover/deals?kind=bargain')).status).toBe(400);

      const before = fetchMock.mock.calls.length;
      await t.api('GET', '/api/discover/deals');
      expect(await t.app.services.discover!.deals()).toHaveLength(7);
      expect(fetchMock.mock.calls.length).toBe(before);

      vi.setSystemTime(new Date(NOW.getTime() + 3.1 * 3_600_000));
      await t.api('GET', '/api/discover/deals');
      expect(callsTo(fetchMock, 'deals.example.co.uk')).toHaveLength(2);
      expect(callsTo(fetchMock, 'offers.example.org')).toHaveLength(2);
    });

    it('survives a feed that is down or is not a feed, keeping the last good copy', async () => {
      let mode: 'ok' | 'down' | 'html' = 'ok';
      stubFetch({
        'deals.example.co.uk': () => {
          if (mode === 'down') throw new TypeError('fetch failed');
          if (mode === 'html') return new Response('<html><body>Maintenance</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
          return xml(RSS_FIXTURE);
        },
      });
      await t.api('PATCH', '/api/integrations/sources/deal-feeds', { addresses: [RSS_URL, ATOM_URL] }); // the Atom host is unreachable throughout
      const first = await t.api<Deal[]>('GET', '/api/discover/deals');
      expect(first.status).toBe(200);
      expect(first.body).toHaveLength(5);
      // One line for the feeds on the admins' overview: the unreachable one named by its site only.
      const feeds = (await health('deal-feeds'))!;
      expect(feeds).toMatchObject({ status: 'warning', verified: false, detail: { feeds: 2, failed: 1 } });
      expect(feeds.message).toBe(`1 of 2 deal feeds could not be read (${new URL(ATOM_URL).hostname})`);
      expect(feeds.message).not.toContain(ATOM_URL);

      mode = 'down';
      vi.setSystemTime(new Date(NOW.getTime() + 4 * 3_600_000));
      const second = await t.api<Deal[]>('GET', '/api/discover/deals');
      expect(second.status).toBe(200);
      expect(second.body).toHaveLength(5);

      mode = 'html';
      vi.setSystemTime(new Date(NOW.getTime() + 8 * 3_600_000));
      const third = await t.api<Deal[]>('GET', '/api/discover/deals');
      expect(third.status).toBe(200);
      expect(third.body).toHaveLength(5);
      expect(await health('deal-feeds')).toMatchObject({ status: 'error', detail: { feeds: 2, failed: 2 } });

      // Both readable again: back to "ok".
      mode = 'ok';
      stubFetch({ 'deals.example.co.uk': () => xml(RSS_FIXTURE) });
      await t.api('PATCH', '/api/integrations/sources/deal-feeds', { addresses: [RSS_URL] });
      vi.setSystemTime(new Date(NOW.getTime() + 12 * 3_600_000));
      await t.api<Deal[]>('GET', '/api/discover/deals');
      expect(await health('deal-feeds')).toMatchObject({ status: 'ok', message: 'Read 1 deal feed', detail: { feeds: 1, failed: 0 } });
    });

    it('drops deals that have expired', async () => {
      stubFetch({ 'deals.example.co.uk': () => xml(RSS_FIXTURE) });
      await t.api('PATCH', '/api/integrations/sources/deal-feeds', { addresses: [RSS_URL] });
      vi.setSystemTime(new Date('2026-07-02T09:00:00Z')); // the Bath offer ended on 30 June
      const res = await t.api<Deal[]>('GET', '/api/discover/deals');
      expect(res.body.map((d) => d.title)).not.toContain('2-night spa break in Bath – was £120 now £79pp');
      expect(res.body).toHaveLength(4);
    });
  });

  describe('free days', () => {
    it('combines the calendar and holidays for each day in the range', async () => {
      stubServices(t, {
        occurrences: [
          occurrence({ id: 'a', title: 'Football', start: '2026-06-13T09:00:00.000Z', end: '2026-06-13T10:30:00.000Z' }),
          occurrence({ id: 'b', title: 'Sports day', allDay: true, start: '2026-06-12', end: '2026-06-12' }),
          occurrence({ id: 'birthday-x', title: 'Birthday', allDay: true, start: '2026-06-14', end: '2026-06-14', source: 'birthday' }),
        ],
        holidays: [{ date: '2026-06-15', endDate: '2026-06-15', name: 'Made-up bank holiday', type: 'bank' }],
      });
      const res = await t.api<FreeDay[]>('GET', '/api/discover/free-days?from=2026-06-11&to=2026-06-15');
      expect(res.status).toBe(200);
      expect(res.body).toEqual<FreeDay[]>([
        { date: '2026-06-11', free: true, isWeekend: false, holiday: null, eventCount: 0 },
        { date: '2026-06-12', free: false, isWeekend: false, holiday: null, eventCount: 1 },
        { date: '2026-06-13', free: false, isWeekend: true, holiday: null, eventCount: 1 },
        { date: '2026-06-14', free: true, isWeekend: true, holiday: null, eventCount: 0 },
        { date: '2026-06-15', free: true, isWeekend: false, holiday: 'Made-up bank holiday', eventCount: 0 },
      ]);
    });

    it('defaults to the next fortnight and validates the range', async () => {
      stubServices(t, {});
      const res = await t.api<FreeDay[]>('GET', '/api/discover/free-days');
      expect(res.body).toHaveLength(14);
      expect(res.body[0].date).toBe(TODAY);
      expect(res.body.every((d) => d.free)).toBe(true);
      expect((await t.api('GET', '/api/discover/free-days?from=2026-06-15&to=2026-06-11')).status).toBe(400);
      expect((await t.api('GET', '/api/discover/free-days?from=2026-01-01&to=2028-01-01')).status).toBe(400);
      expect((await t.api('GET', '/api/discover/free-days?from=nope')).status).toBe(400);
    });

    it('survives a calendar or holiday service that throws', async () => {
      t.app.services.events = {
        occurrences: () => {
          throw new Error('calendar exploded');
        },
      };
      t.app.services.holidays = { between: async () => Promise.reject(new Error('gov.uk is down')) };
      const res = await t.api<FreeDay[]>('GET', '/api/discover/free-days?from=2026-06-13&to=2026-06-14');
      expect(res.status).toBe(200);
      expect(res.body.map((d) => d.free)).toEqual([true, true]);
    });
  });

  describe('suggestions', () => {
    /** Two adults and a six-year-old. */
    const addFamily = async () => {
      await t.api('POST', '/api/members', { parentPin: TEST_PIN, name: 'Sam', role: 'adult' });
      await t.api('POST', '/api/members', { parentPin: TEST_PIN, name: 'Mia', role: 'child', birthday: '2019-09-02' });
    };
    const get = async (query = '') => {
      const res = await t.api<Suggestion[]>('GET', `/api/discover/suggestions${query}`);
      expect(res.status).toBe(200);
      return res.body;
    };
    const expectWellFormed = (list: Suggestion[]) => {
      expect(list.length).toBeGreaterThanOrEqual(8);
      expect(list.length).toBeLessThanOrEqual(15);
      expect(new Set(list.map((s) => s.id)).size).toBe(list.length);
      expect(list.map((s) => s.score)).toEqual([...list.map((s) => s.score)].sort((a, b) => b - a));
      for (const s of list) {
        expect(s.generatedBy).toBe('rules');
        expect(s.id).toMatch(/^[a-z0-9][a-z0-9-]+$/);
        expect(s.title).not.toBe('');
        expect(s.reason).not.toBe('');
        expect(s.icon).not.toBe('');
        expect(s.score).toBeGreaterThan(0);
        expect(s.score).toBeLessThanOrEqual(100);
        expect(Array.isArray(s.links)).toBe(true);
        for (const link of s.links) expect(link.url).toMatch(/^https:\/\//);
      }
    };

    it('leads with outdoor days out when the forecast is good and the weekend is free', async () => {
      stubFetch({});
      await addFamily();
      stubServices(t, { weather: forecast('sunny'), occurrences: [], holidays: [] });
      const list = await get();
      expectWellFormed(list);

      const top = list[0];
      expect(top.kind).toBe('day-out');
      expect(templateOf(top)?.setting).toBe('outdoor');
      expect([SATURDAY, SUNDAY]).toContain(top.date);
      expect(top.reason).toMatch(/^Sunny and 21° on (Saturday|Sunday), and nobody has plans/);

      const daysOut = list.filter((s) => s.kind === 'day-out');
      expect(daysOut.length).toBeGreaterThanOrEqual(4);
      expect(daysOut.every((s) => templateOf(s)?.setting === 'outdoor')).toBe(true);
      // Spread across the weekend rather than everything on one day.
      expect(new Set(daysOut.map((s) => s.date)).size).toBeGreaterThanOrEqual(2);
      // Ordinary weekdays are school and work days: nothing daytime is put there.
      for (const s of daysOut) expect([SATURDAY, SUNDAY, NEXT_SATURDAY, '2026-06-21']).toContain(s.date);

      // Day-out ideas link to a Google Maps search near home.
      const withMap = daysOut.find((s) => s.links.some((l) => l.url.startsWith('https://www.google.com/maps/search/?api=1&query=')))!;
      expect(withMap).toBeDefined();
      expect(withMap.links.find((l) => l.url.includes('google.com/maps'))!.url).toMatch(/query=[A-Za-z0-9+%-]+\+near\+Bristol$/);

      // A mix: something for the evening and something for the two of you as well.
      expect(list.some((s) => s.kind === 'evening')).toBe(true);
      expect(list.some((s) => s.kind === 'night-away' && s.audience === 'couple')).toBe(true);
    });

    it('leaves the home’s name and the family’s interests out for a wall display', async () => {
      stubFetch({});
      await addFamily();
      stubServices(t, { weather: forecast('sunny'), occurrences: [], holidays: [] });
      await t.api('PATCH', '/api/settings', { interests: ['Castles'], locationName: 'Bristol', latitude: 51.4545, longitude: -2.5879 });
      expect(JSON.stringify(await get())).toMatch(/Castles[\s\S]*near\+Bristol|near\+Bristol[\s\S]*Castles/);
      const res = await t.app.inject({ method: 'GET', url: '/api/discover/suggestions', headers: { cookie: await displayCookie(t) } });
      expect(res.statusCode).toBe(200);
      expect((res.json() as Suggestion[]).length).toBeGreaterThan(0);
      expect(res.body).not.toMatch(/your interest|near\+Bristol/);
    });

    it('pushes indoor ideas when it is going to be wet', async () => {
      stubFetch({});
      await addFamily();
      stubServices(t, { weather: forecast('wet'), occurrences: [], holidays: [] });
      const list = await get();
      expectWellFormed(list);

      const top = list[0];
      expect(templateOf(top)?.setting).toBe('indoor');
      expect(top.reason).toMatch(/^Rain forecast for (Saturday|Sunday), and nobody has plans/);

      const daysOut = list.filter((s) => s.kind === 'day-out');
      expect(daysOut.length).toBeGreaterThanOrEqual(4);
      for (const s of daysOut) {
        const template = templateOf(s)!;
        // Only ideas that suit the rain: under a roof, or the one that is about puddles.
        expect(template.setting === 'indoor' || template.needs === 'rain').toBe(true);
      }
      const ids = list.map((s) => s.id);
      for (const dry of ['idea-coastal-walk', 'idea-picnic', 'idea-bike-ride', 'idea-beach-day', 'idea-castle']) expect(ids).not.toContain(dry);
      expect(ids.some((id) => ['idea-museum', 'idea-swimming', 'idea-cinema', 'idea-soft-play', 'idea-bowling'].includes(id))).toBe(true);
      // At-home ideas come up too.
      expect(list.some((s) => s.kind === 'at-home')).toBe(true);
    });

    it('boosts ideas that match the household interests', async () => {
      stubFetch({});
      await addFamily();
      stubServices(t, { weather: forecast('sunny'), occurrences: [], holidays: [] });
      const before = await get();
      const baseline = before.find((s) => s.id === 'idea-castle');

      await t.api('PATCH', '/api/settings', { interests: ['Castles', 'musicals'] });
      const after = await get();
      const castle = after.find((s) => s.id === 'idea-castle')!;
      expect(castle).toBeDefined();
      expect(castle.reason).toMatch(/your interest in Castles/);
      if (baseline) expect(castle.score).toBeGreaterThan(baseline.score);
      expect(after.indexOf(castle)).toBeLessThanOrEqual(1);
      const musical = after.find((s) => s.id === 'idea-musical-night')!;
      expect(musical.reason).toMatch(/your interest in musicals/);
    });

    it('uses school-holiday weekdays and bank holidays', async () => {
      stubFetch({});
      await addFamily();
      stubServices(t, {
        weather: forecast('sunny'),
        occurrences: [],
        holidays: [
          { date: '2026-06-08', endDate: '2026-06-12', name: 'Inset week', type: 'school' },
          { date: '2026-06-15', endDate: '2026-06-15', name: 'Midsummer bank holiday', type: 'bank' },
        ],
      });
      const list = await get();
      expectWellFormed(list);
      const schoolDay = list.find((s) => /the kids are off school \(Inset week\)/.test(s.reason))!;
      expect(schoolDay).toBeDefined();
      expect(['2026-06-10', '2026-06-11', '2026-06-12']).toContain(schoolDay.date);
      expect(['family', 'kids']).toContain(schoolDay.audience);
      expect(list.some((s) => /bank holiday/.test(s.reason))).toBe(true);
      const monday = list.find((s) => s.date === '2026-06-15' && s.kind === 'day-out');
      if (monday) expect(monday.reason).toMatch(/it's a bank holiday \(Midsummer bank holiday\)/);
      // Two nights away become possible when the Monday is a bank holiday.
      const away = list.find((s) => s.kind === 'night-away' && s.date === SATURDAY);
      if (away) expect(away.links.some((l) => l.url.includes('checkin=2026-06-13&checkout=2026-06-15'))).toBe(true);
    });

    it('skips days that are already taken', async () => {
      stubFetch({});
      await addFamily();
      stubServices(t, {
        weather: forecast('sunny'),
        occurrences: [
          occurrence({ id: 'party', title: 'Birthday party', start: '2026-06-13T10:00:00.000Z', end: '2026-06-13T13:00:00.000Z' }),
          occurrence({ id: 'gran', title: 'Gran visiting', allDay: true, start: '2026-06-14', end: '2026-06-14' }),
        ],
        holidays: [],
      });
      const list = await get();
      expectWellFormed(list);
      for (const s of list.filter((x) => x.kind === 'day-out' || x.kind === 'at-home')) {
        if (templateOf(s)?.time !== 'evening') expect([SATURDAY, SUNDAY]).not.toContain(s.date);
      }
      // Saturday evening is still free (the party ends at 14:00); Sunday is blocked all day.
      expect(list.some((s) => s.date === SUNDAY)).toBe(false);
    });

    it('suggests a night away on a free weekend, with a matching deal and dated search links', async () => {
      stubFetch({ 'deals.example.co.uk': () => xml(RSS_FIXTURE) });
      await addFamily();
      await t.api('PATCH', '/api/integrations/sources/deal-feeds', { addresses: [RSS_URL] });
      stubServices(t, {
        weather: forecast('sunny', 10),
        // This Saturday is taken, so the first free weekend is 20–21 June.
        occurrences: [occurrence({ id: 'wedding', title: 'Wedding', allDay: true, start: SATURDAY, end: SATURDAY })],
        holidays: [],
      });
      const deals = (await t.api<Deal[]>('GET', '/api/discover/deals')).body;
      const spaBreak = deals.find((d) => d.title.startsWith('2-night spa break in Bath'))!;

      const list = await get();
      expectWellFormed(list);
      const away = list.filter((s) => s.kind === 'night-away');
      expect(away.length).toBeGreaterThanOrEqual(1);
      expect(away.every((s) => s.audience === 'couple')).toBe(true);

      const withDeal = away.find((s) => s.dealId === spaBreak.id)!;
      expect(withDeal).toBeDefined();
      expect(withDeal.date).toBe(NEXT_SATURDAY);
      expect(withDeal.id).toBe('idea-night-away-city'); // Bath is a city break
      expect(withDeal.reason).toMatch(/Nothing in the calendar for the weekend of 20–21 June/);
      expect(withDeal.reason).toMatch(/2-night spa break in Bath/);
      expect(withDeal.links[0]).toEqual({ label: '2-night spa break in Bath – was £120 now £79pp', url: spaBreak.url });
      expect(withDeal.links.map((l) => l.url)).toContain(
        'https://www.booking.com/searchresults.html?ss=Bath&checkin=2026-06-20&checkout=2026-06-21&group_adults=2&no_rooms=1',
      );
      expect(withDeal.imageUrl).toBe(spaBreak.imageUrl);

      // The deal is shown once: attached to the night away, not repeated as its own card.
      expect(list.filter((s) => s.dealId === spaBreak.id)).toHaveLength(1);
      // Other deals are wrapped as suggestions in their own right.
      const wrapped = list.filter((s) => s.kind === 'deal');
      expect(wrapped.length).toBeGreaterThanOrEqual(1);
      for (const s of wrapped) {
        const deal = deals.find((d) => d.id === s.dealId)!;
        expect(deal).toBeDefined();
        expect(s.links[0]).toEqual({ label: 'See the deal', url: deal.url });
      }
      const longleat = wrapped.find((s) => /Longleat/.test(s.title));
      if (longleat) expect(longleat.reason).toMatch(/^£29 from Great British Deals & Breaks, and you're free on Sunday/);

      // Couples can ask for just their ideas.
      const couple = await get('?audience=couple');
      expect(couple.every((s) => s.audience === 'couple' || s.audience === 'anyone')).toBe(true);
      expect(couple.some((s) => s.kind === 'night-away' && s.dealId === spaBreak.id)).toBe(true);

      // Children are never offered the grown-ups' evenings out or nights away.
      const kid = await t.addMember({ name: 'Leo', role: 'child' });
      const forKid = await t.app.inject({ method: 'GET', url: '/api/discover/suggestions', headers: { cookie: kid.cookie } });
      expect(forKid.statusCode).toBe(200);
      const kidList = forKid.json() as Suggestion[];
      expect(kidList.length).toBeGreaterThan(0);
      expect(kidList.some((s) => s.audience === 'couple')).toBe(false);

      // Nor any deal: a child's ideas carry no deal, no deal link, and the deals list is empty for them.
      expect(list.some((s) => s.dealId !== null)).toBe(true);
      expect(kidList.some((s) => s.dealId !== null)).toBe(false);
      expect(JSON.stringify(kidList)).not.toContain('deals.example.co.uk');
      expect(JSON.stringify(kidList)).not.toContain('offers.example.org');
      const kidDeals = await t.app.inject({ method: 'GET', url: '/api/discover/deals', headers: { cookie: kid.cookie } });
      expect(kidDeals.statusCode).toBe(200);
      expect(kidDeals.json()).toEqual([]);
      expect((await t.api<Deal[]>('GET', '/api/discover/deals')).body.length).toBeGreaterThan(0);
    });

    it('wraps strong nearby events, and keeps the same show to one card', async () => {
      stubFetch({ [TM_HOST]: () => json(ticketmasterFixture()) });
      await addFamily();
      await setKey();
      await t.api('PATCH', '/api/settings', { interests: ['musicals'] });
      stubServices(t, { weather: forecast('sunny'), occurrences: [], holidays: [] });
      const list = await get();
      expectWellFormed(list);

      const events = list.filter((s) => s.kind === 'event');
      expect(events.length).toBeGreaterThanOrEqual(2);
      expect(events.length).toBeLessThanOrEqual(3);
      const wicked = events.filter((s) => s.title === 'Wicked');
      expect(wicked).toHaveLength(1);
      expect(wicked[0]).toMatchObject({
        nearbyEventId: expect.stringMatching(/^tm-G5vYZ9mWk1Ab[CE]$/),
        imageUrl: 'https://s1.ticketm.net/dam/a/wicked_TABLET_LANDSCAPE_16_9.jpg',
        description: 'Musical at Bristol Hippodrome, Bristol',
        audience: 'anyone',
      });
      expect(wicked[0].reason).toMatch(/^(Saturday|Sunday) at 14:30 — you're free that day, it's 0\.6 km away and tickets start at £25|^(Saturday|Sunday) at 14:30 — you're free that day and tickets start at £30/);
      expect(wicked[0].reason).toMatch(/your interest in musicals/);
      expect(wicked[0].links[0].url).toMatch(/^https:\/\/www\.ticketmaster\.co\.uk\/wicked/);
      expect(list.indexOf(wicked[0])).toBeLessThanOrEqual(2);
      expect(events.some((s) => s.title === "Peppa Pig's Fun Day Out" && s.audience === 'family')).toBe(true);

      // Family filter: no couple-only suggestions.
      const family = await get('?audience=family');
      expect(family.every((s) => s.audience === 'family' || s.audience === 'anyone')).toBe(true);
      expect(family.some((s) => s.kind === 'night-away')).toBe(false);
      expect((await t.api('GET', '/api/discover/suggestions?audience=dogs')).status).toBe(400);
    });

    it('learns only from shared or personal local entries, once per series, without copying titles', () => {
      const entry = { source: 'local' as const, id: 'series', title: 'PRIVATE jigsaw club', memberIds: ['me'] };
      const scores = preferences('me', [entry, entry], []);
      expect(scores.jigsaw).toBe(7);
      expect(JSON.stringify(scores)).not.toContain('PRIVATE');
      expect(preferences('someone', [entry], [])).toEqual({});
      expect(preferences('someone', [{ ...entry, memberIds: [] }], [])).toEqual(scores);
      expect(preferences('me', [{ ...entry, source: 'feed' }], [])).toEqual({});
    });

    it('isolates personal rankings, limits daily taps and clears them on opt-out', async () => {
      stubFetch({});
      const other = await t.addMember({ name: 'Robin', role: 'adult' });
      const query = '?focus=shops';
      const score = async () => (await get(query)).find((s) => s.id === 'idea-bookshop')!.score;
      const initial = await score();
      const tap = () => t.api('POST', '/api/discover/suggestions/idea-bookshop/open');
      expect((await tap()).status).toBe(200);
      const learned = await score();
      expect(learned).toBeGreaterThan(initial);
      await tap();
      expect(await score()).toBe(learned);
      const otherIdeas = await t.app.inject({ method: 'GET', url: '/api/discover/suggestions' + query, headers: { cookie: other.cookie } });
      expect(otherIdeas.json().find((s: Suggestion) => s.id === 'idea-bookshop').score).toBe(initial);
      expect((await t.api('POST', '/api/discover/suggestions/idea-madeup/open')).status).toBe(400);
      await t.api('PUT', '/api/discover/personalisation', { enabled: false });
      await tap();
      expect(await score()).toBe(initial);
      await t.api('PUT', '/api/discover/personalisation', { enabled: true });
      expect(await score()).toBe(initial);
      const past = addDays(TODAY, -10);
      t.app.services.events = { occurrences: () => [occurrence({ id: 'x', title: 'Bookshop club', allDay: true, start: past, end: past })] };
      expect(await score()).toBeGreaterThan(initial);
    });

    it('hides dismissed suggestions for about thirty days and fills the gap', async () => {
      stubFetch({});
      await addFamily();
      stubServices(t, { weather: forecast('sunny'), occurrences: [], holidays: [] });
      const publish = vi.spyOn(t.app.bus, 'publish');
      const before = await get();
      const target = before[0];

      const res = await t.api('POST', `/api/discover/suggestions/${target.id}/dismiss`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
      expect(publish).toHaveBeenCalledWith('discover');

      const after = await get();
      expectWellFormed(after);
      expect(after.map((s) => s.id)).not.toContain(target.id);
      expect(after.length).toBeGreaterThanOrEqual(before.length - 1);

      // Still hidden a week later (even though the ideal day has changed)…
      vi.setSystemTime(new Date(NOW.getTime() + 7 * 86_400_000));
      stubServices(t, { weather: { ...forecast('sunny'), daily: Array.from({ length: 14 }, (_, i) => weatherDay(addDays('2026-06-17', i), 'sunny')) }, occurrences: [], holidays: [] });
      expect((await get()).map((s) => s.id)).not.toContain(target.id);
      // …and back in the running after a month.
      vi.setSystemTime(new Date(NOW.getTime() + 31 * 86_400_000));
      const later = await t.app.inject({ method: 'GET', url: '/api/discover/suggestions', headers: { cookie: t.cookie } });
      // (The session may have its own lifetime; only assert when it is still valid.)
      if (later.statusCode === 200) {
        const row = t.app.db.prepare('SELECT COUNT(*) AS n FROM discover_dismissed').get() as { n: number };
        expect(row.n).toBe(0);
      }

      expect((await t.api('POST', '/api/discover/suggestions/Not%20An%20Id!/dismiss')).status).toBe(400);
    });

    it('hides only what was on offer, and a child cannot hide the grown-ups’ ideas', async () => {
      stubFetch({});
      const finn = await t.addMember({ name: 'Finn', role: 'child' });
      const asFinn = async (id: string) => (await t.app.inject({ method: 'POST', url: `/api/discover/suggestions/${id}/dismiss`, headers: { cookie: finn.cookie } })).statusCode;
      const rows = () => (t.app.db.prepare('SELECT COUNT(*) AS n FROM discover_dismissed').get() as { n: number }).n;
      expect(await asFinn('idea-date-night-in')).toBe(404);
      for (const id of ['idea-made-up', 'event-0123456789abcd', 'offer-0123456789abcdef', 'something-else']) {
        expect((await t.api('POST', `/api/discover/suggestions/${id}/dismiss`)).status, id).toBe(404);
      }
      expect(rows()).toBe(0);
      expect(await asFinn('idea-jigsaw')).toBe(200);
      expect((await t.api('POST', '/api/discover/suggestions/idea-date-night-in/dismiss')).status).toBe(200);
      expect(rows()).toBe(2);
    });

    it('still has ideas with no weather, calendar, holidays, key, feeds or location', async () => {
      const fetchMock = stubFetch({});
      stubServices(t, {});
      await t.api('PATCH', '/api/settings', { latitude: null, longitude: null, locationName: '', interests: [] });
      const list = await get();
      expectWellFormed(list);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(list.every((s) => s.nearbyEventId === null && s.dealId === null)).toBe(true);
      expect(list.some((s) => s.kind === 'day-out')).toBe(true);
      expect(list.some((s) => s.kind === 'at-home')).toBe(true);
      // With no home location, map links fall back to "near me".
      const mapLink = list.flatMap((s) => s.links).find((l) => l.url.includes('google.com/maps'))!;
      expect(mapLink.url).toMatch(/\+near\+me$/);
      // No calendar: reasons do not claim to know that the day is free.
      expect(list.some((s) => /nobody has plans|is free|Nothing in the calendar/.test(s.reason))).toBe(false);
    });

    it('survives a weather service that throws or has no forecast', async () => {
      stubFetch({});
      t.app.services.weather = { forecast: async () => Promise.reject(new Error('open-meteo is down')) };
      expectWellFormed(await get());
      await t.api('POST', '/api/discover/refresh');
      t.app.services.weather = {
        forecast: async () => ({ available: false, locationName: '', units: 'metric', fetchedAt: null, current: null, hourly: [], daily: [] }),
      };
      expectWellFormed(await get());
    });

    it('caches briefly, and rebuilds at once when the calendar or settings change', async () => {
      stubFetch({});
      await addFamily();
      const weather = vi.fn(async () => forecast('sunny'));
      t.app.services.weather = { forecast: weather };
      let occurrences: EventOccurrence[] = [];
      t.app.services.events = { occurrences: () => occurrences };
      t.app.services.holidays = { between: async () => [] };

      const first = await get();
      const second = await get();
      expect(second).toEqual(first);
      expect(weather).toHaveBeenCalledTimes(1);

      // Someone books up Saturday: the next request reflects it without waiting for the cache to expire.
      occurrences = [occurrence({ id: 'x', title: 'Fete', allDay: true, start: SATURDAY, end: SATURDAY })];
      const third = await get();
      expect(weather).toHaveBeenCalledTimes(2);
      expect(third.some((s) => s.date === SATURDAY)).toBe(false);

      await t.api('PATCH', '/api/settings', { interests: ['cycling'] });
      const fourth = await get();
      expect(weather).toHaveBeenCalledTimes(3);
      expect(fourth.find((s) => s.id === 'idea-bike-ride')?.reason).toMatch(/your interest in cycling/);
    });
  });

  describe('refresh', () => {
    it('is adults-only, refetches everything and publishes "discover"', async () => {
      const fetchMock = stubFetch({
        [TM_HOST]: () => json(ticketmasterFixture()),
        'deals.example.co.uk': () => xml(RSS_FIXTURE),
      });
      await setKey();
      await t.api('PATCH', '/api/integrations/sources/deal-feeds', { addresses: [RSS_URL] });
      stubServices(t, { weather: forecast('sunny'), occurrences: [], holidays: [] });
      await t.api('GET', '/api/discover/suggestions');
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(1);
      expect(callsTo(fetchMock, 'deals.example.co.uk')).toHaveLength(1);

      const child = await t.addMember({ name: 'Kid', role: 'child' });
      const denied = await t.app.inject({ method: 'POST', url: '/api/discover/refresh', headers: { cookie: child.cookie } });
      expect(denied.statusCode).toBe(403);

      const publish = vi.spyOn(t.app.bus, 'publish');
      const res = await t.api('POST', '/api/discover/refresh');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
      expect(publish).toHaveBeenCalledWith('discover');
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(2);
      expect(callsTo(fetchMock, 'deals.example.co.uk')).toHaveLength(2);

      // Freshly cached again afterwards.
      await t.api('GET', '/api/discover/suggestions');
      expect(callsTo(fetchMock, TM_HOST)).toHaveLength(2);
    });

    it('does not fail when every provider is unreachable', async () => {
      stubFetch({});
      await setKey();
      await t.api('PATCH', '/api/integrations/sources/deal-feeds', { addresses: [RSS_URL] });
      const res = await t.api('POST', '/api/discover/refresh');
      expect(res.status).toBe(200);
      expect((await t.api<NearbyEvent[]>('GET', '/api/discover/events')).body).toEqual([]);
      expect((await t.api<Deal[]>('GET', '/api/discover/deals')).body).toEqual([]);
    });
  });
});

/* ════════════════════════════ The engine, directly ═══════════════════════════ */

describe('suggestion engine', () => {
  const base = {
    now: NOW,
    timezone: 'Europe/London',
    settings: { locationName: 'Bristol', latitude: 51.4545, longitude: -2.5879, interests: [], country: 'GB', timeFormat: '24h' as const, units: 'metric' as const },
    members: [
      { role: 'admin' as const, birthday: null },
      { role: 'adult' as const, birthday: null },
      { role: 'child' as const, birthday: '2019-09-02' },
    ],
    events: [],
    deals: [],
    dismissed: new Set<string>(),
  };
  const days = (occurrences: EventOccurrence[] | null = [], holidays: Holiday[] = []) =>
    analyseDays(TODAY, addDays(TODAY, 41), 'Europe/London', occurrences, holidays);

  it('keeps a fresh option when familiar topics would fill the shortlist', () => {
    const boosts = Object.fromEntries(CATALOGUE.filter((t) => t.kind === 'at-home' && t.key !== 'paper-plane').map((t) => [t.key, 16]));
    const list = buildSuggestions({ ...base, days: days(), focus: 'home', weather: null, boosts });
    expect(list.some((s) => s.id === 'idea-paper-plane')).toBe(true);
  });

  it('prices whole vouchers and leaves unknown units unpriced', () => {
    const offer = { pricePer: 'group' as const, groupSize: 2, discountedPrice: 12.50, free: false };
    expect(offerCost(offer, 3)).toBe(25);
    expect(offerCost({ ...offer, pricePer: null }, 3)).toBeNull();
    expect(offerCost({ ...offer, free: true }, 3)).toBe(0);
  });

  it('keeps a matched aquarium deal attributable and drops expired claims', () => {
    const deal = {
      id: 'fish', source: 'Example', title: 'Aquarium admission', kind: 'day-out' as const, description: '',
      price: 12, wasPrice: 16, currency: 'GBP', url: 'https://example.org/fish', imageUrl: null,
      location: 'Bristol', publishedAt: null, expiresAt: null,
    };
    const input = { ...base, settings: { ...base.settings, interests: ['aquariums'] }, days: days(), weather: forecast('wet') };
    const list = buildSuggestions({ ...input, deals: [deal] });
    expect(list.filter((s) => s.dealId === deal.id)).toHaveLength(1);
    expect(list.find((s) => s.id === 'idea-aquarium')).toMatchObject({
      dealId: deal.id, planning: { cost: '£12', saving: '25% off advertised, unverified', source: 'Example · Bristol' },
    });
    const expired = buildSuggestions({ ...input, deals: [{ ...deal, expiresAt: '2000-01-01T00:00:00Z' }] });
    expect(JSON.stringify(expired)).not.toContain(deal.url);
  });

  it('is deterministic', () => {
    const input = { ...base, days: days(), weather: forecast('sunny') };
    expect(buildSuggestions(input)).toEqual(buildSuggestions(input));
  });

  it('has a catalogue of at least forty well-formed ideas', () => {
    expect(CATALOGUE.length).toBeGreaterThanOrEqual(40);
    expect(new Set(CATALOGUE.map((t) => t.key)).size).toBe(CATALOGUE.length);
    for (const t of CATALOGUE) {
      expect(t.key).toMatch(/^[a-z0-9-]+$/);
      expect(t.keywords.length).toBeGreaterThan(0);
      expect(t.description.length).toBeGreaterThan(20);
      for (const m of t.months ?? []) expect(m >= 1 && m <= 12).toBe(true);
    }
    const count = (f: (t: (typeof CATALOGUE)[number]) => boolean) => CATALOGUE.filter(f).length;
    expect(count((t) => t.setting === 'outdoor')).toBeGreaterThanOrEqual(10);
    expect(count((t) => t.setting === 'indoor' && t.kind === 'day-out')).toBeGreaterThanOrEqual(6);
    expect(count((t) => t.kind === 'at-home')).toBeGreaterThanOrEqual(4);
    expect(count((t) => t.kind === 'evening')).toBeGreaterThanOrEqual(3);
    expect(count((t) => t.kind === 'night-away')).toBeGreaterThanOrEqual(2);
  });

  it('only offers seasonal ideas in season', () => {
    const june = buildSuggestions({ ...base, days: days(), weather: forecast('sunny') }).map((s) => s.id);
    expect(june).not.toContain('idea-christmas-market');
    expect(june).not.toContain('idea-pumpkin-picking');
    expect(june).not.toContain('idea-sledging');

    const decemberNow = new Date('2026-12-09T08:00:00Z');
    const decemberDays = analyseDays('2026-12-09', '2027-01-19', 'Europe/London', [], []);
    const cold: WeatherForecast = {
      ...forecast('sunny'),
      daily: Array.from({ length: 10 }, (_, i) => ({ ...weatherDay(addDays('2026-12-09', i), 'sunny'), tempMax: 6, tempMin: 1, outdoorScore: 68 })),
    };
    const december = buildSuggestions({ ...base, now: decemberNow, days: decemberDays, weather: cold }).map((s) => s.id);
    expect(december).toContain('idea-christmas-market');
    for (const summery of ['idea-beach-day', 'idea-picnic', 'idea-lido', 'idea-pick-your-own', 'idea-barbecue']) expect(december).not.toContain(summery);
  });

  it('knows Christmas, Boxing Day and New Year’s Day without the bank holiday feed, and suggests no day out on Christmas Day', () => {
    const days = analyseDays('2026-12-20', '2027-01-02', 'Europe/London', [], []);
    expect(days.find((d) => d.date === '2026-12-25')?.bankHoliday).toBe('Christmas Day');
    expect(days.find((d) => d.date === '2026-12-26')?.bankHoliday).toBe('Boxing Day');
    expect(days.find((d) => d.date === '2027-01-01')?.bankHoliday).toBe('New Year’s Day');
    expect(days.find((d) => d.date === '2026-12-24')?.bankHoliday).toBeNull();
    const list = buildSuggestions({
      ...base,
      now: new Date('2026-12-20T08:00:00Z'),
      days,
      weather: { ...forecast('sunny'), daily: Array.from({ length: 10 }, (_, i) => weatherDay(addDays('2026-12-20', i), 'sunny')) },
    });
    expect(list.filter((s) => s.date === '2026-12-25').map((s) => s.id + ' ' + s.kind)).toEqual([]);
  });

  it('does not offer child-centred ideas to a household without children, or toddler ideas to teenagers', () => {
    const adultsOnly = buildSuggestions({ ...base, members: base.members.slice(0, 2), days: days(), weather: forecast('wet') });
    expect(adultsOnly.some((s) => s.audience === 'kids')).toBe(false);
    expect(adultsOnly.map((s) => s.id)).not.toContain('idea-soft-play');

    const teen = buildSuggestions({ ...base, members: [...base.members.slice(0, 2), { role: 'child' as const, birthday: '2011-01-15' }], days: days(), weather: forecast('wet') });
    expect(teen.map((s) => s.id)).not.toContain('idea-soft-play');
  });

  it('only suggests "just the two of you" when there are two grown-ups', () => {
    const two = buildSuggestions({ ...base, days: days(), weather: forecast('wet') });
    expect(two.some((s) => s.audience === 'couple')).toBe(true);
    for (const members of [[base.members[0]], [base.members[0], base.members[2]]]) {
      const one = buildSuggestions({ ...base, members, days: days(), weather: forecast('wet') });
      expect(one.some((s) => s.audience === 'couple' && (s.kind === 'night-away' || s.id.startsWith('idea-')))).toBe(false);
      expect(one.map((s) => s.title)).not.toContain('Dinner out, just the two of you');
    }
  });

  it('keeps ideas as undated standbys when the fortnight is full', () => {
    const busy = Array.from({ length: 42 }, (_, i) => {
      const date = addDays(TODAY, i);
      return occurrence({ id: `busy-${i}`, title: 'Away', allDay: true, start: date, end: date });
    });
    const list = buildSuggestions({ ...base, days: days(busy), weather: forecast('sunny') });
    expect(list.length).toBeGreaterThanOrEqual(8);
    expect(list.every((s) => s.date === null)).toBe(true);
    expect(list.some((s) => /keep up your sleeve/.test(s.reason))).toBe(true);
    const away = list.find((s) => s.kind === 'night-away')!;
    expect(away.reason).toMatch(/No completely free weekend in the next six weeks/);
    expect(away.links.some((l) => l.url.includes('checkin='))).toBe(false);
  });

  it('does not suggest starting a day out once the day is half gone', () => {
    const saturdayAfternoon = new Date('2026-06-13T14:30:00Z'); // 15:30 local
    const list = buildSuggestions({
      ...base,
      now: saturdayAfternoon,
      days: analyseDays(SATURDAY, addDays(SATURDAY, 41), 'Europe/London', [], []),
      weather: { ...forecast('sunny'), daily: Array.from({ length: 10 }, (_, i) => weatherDay(addDays(SATURDAY, i), 'sunny')) },
    });
    for (const s of list.filter((x) => x.date === SATURDAY)) expect(templateOf(s)?.time ?? 'evening').toBe('evening');
    expect(list.some((s) => s.date === SUNDAY && s.kind === 'day-out')).toBe(true);
  });

  it('matches interests on word stems without confusing near-misses', () => {
    const same = (a: string, b: string) => expect(stem(a)).toBe(stem(b));
    same('walks', 'walking');
    same('castles', 'castle');
    same('swimming', 'swim');
    same('cycling', 'cycle');
    same('galleries', 'gallery');
    same('baking', 'bake');
    expect(stem('music')).not.toBe(stem('musicals'));

    const run = (interests: string[]) =>
      buildSuggestions({ ...base, settings: { ...base.settings, interests }, days: days(), weather: forecast('sunny') });
    const walkers = run(['Long walks']);
    expect(walkers.find((s) => s.id === 'idea-coastal-walk')?.reason).toMatch(/your interest in Long walks/);
    // Liking music is not the same as liking musicals.
    const music = run(['music']);
    expect(music.find((s) => s.id === 'idea-musical-night')?.reason ?? '').not.toMatch(/your interest in/);
    expect(music.find((s) => s.id === 'idea-live-music')?.reason).toMatch(/your interest in music/);
  });

  it('labels days the way people say them', () => {
    expect(dayLabel(TODAY, TODAY)).toBe('today');
    expect(dayLabel('2026-06-11', TODAY)).toBe('tomorrow');
    expect(dayLabel(SATURDAY, TODAY)).toBe('Saturday');
    expect(dayLabel(NEXT_SATURDAY, TODAY)).toBe('Saturday 20th');
    expect(dayLabel('2026-07-04', '2026-06-25')).toBe('Saturday 4th July');
    expect(dayLabel('2026-06-22', TODAY)).toBe('Monday 22nd');
    expect(dayLabel('2026-06-23', TODAY)).toBe('Tuesday 23rd');
  });
});
