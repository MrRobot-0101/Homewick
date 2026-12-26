/**
 * Licensing at read time (core/providers): Discover and Ember show only content whose provider allows it.
 * Made-up events and offers at fictional venues; source ids are the real registry ids so the registry's rules apply.
 * Stored rows are never deleted: they are hidden while the provider is not allowed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@homewick/shared';
import { providerConfig } from '../../../core/config.js';
import { addDays, localDate } from '../../../core/util.js';
import { createTestApp, TEST_PIN, type TestApp } from '../../../test/helpers.js';
import { noInternet } from '../../../test/scenario-kit.js';
import '../../assistant/chat.js';
import type { InjectFn } from '../../assistant/state.js';
import { runTool, type ToolContext } from '../../assistant/tools.js';
import { createOffersIngest } from '../offers/ingest.js';
import { OffersStore } from '../offers/store.js';
import type { SourcedOffer } from '../sources/offers/types.js';
import type { IngestMeta, SourcedEvent } from '../sources/types.js';
import { createEventIngest } from './ingest.js';
import { localEventsOf } from './setup.js';

const TZ = 'Europe/London';
const ev = (id: string, title: string, start: string, more: Partial<SourcedEvent> = {}): SourcedEvent => ({
  sourceEventId: id,
  title,
  allDay: false,
  start,
  end: null,
  venue: 'Larkmoor Town Hall',
  town: 'Larkmoor',
  latitude: 52.2,
  longitude: -1.2,
  currency: 'GBP',
  url: `https://events.example/${id}`,
  tags: [],
  ...more,
});

// Affiliate links must reach the family exactly as the provider gave them.
const AFFILIATE_URL = 'https://tickets.example/jazz-supper?sktag=hw-123&utm_source=homewick';
const AFFILIATE_BOOKING = 'https://tickets.example/book/jazz-supper?sktag=hw-123';
const AWIN_URL = 'https://www.awin1.example/cread.php?awinmid=1&awinaffid=999&p=https%3A%2F%2Fshop.example%2Fspa';

/** Withdrawn provider (Skiddle API): still stored, never shown. */
const SKIDDLE: SourcedEvent[] = [
  ev('sk-radio', 'Radio Days: a Tribute Night', '2027-05-06T19:30:00+01:00', { priceMin: 99, description: 'Skiddle copy of the listing', url: 'https://skiddle.example/radio-days' }),
  ev('sk-comedy', 'Comedy Club Night', '2027-01-15T20:00:00Z', { priceMin: 18, url: 'https://skiddle.example/comedy' }),
];
/** A household-supplied ICS calendar: visible, allowed for AI. */
const ICS: SourcedEvent[] = [
  ev('ics-radio', 'Radio Days: a Tribute Night', '2027-05-06T19:30:00+01:00', { priceMin: 36.08, description: 'From the venue calendar', url: 'https://venue.example/radio-days' }),
  ev('ics-market', 'Makers Market', '2027-03-06', { allDay: true, end: '2027-03-06', free: true, priceMin: 0, tags: ['Markets'], url: 'https://venue.example/makers-market' }),
];
/** Approved Skiddle affiliate feed: shown on Discover (with the affiliate link), never given to Ember. */
const SKIDDLE_FEED: SourcedEvent[] = [ev('skf-jazz', 'Jazz Supper Club', '2027-02-20T19:30:00Z', { priceMin: 30, tags: ['Music'], url: AFFILIATE_URL, bookingUrl: AFFILIATE_BOOKING })];

const offer = (id: string, title: string, more: Partial<SourcedOffer> = {}): SourcedOffer => ({
  sourceOfferId: id,
  title,
  provider: 'A deals site',
  url: `https://deals.example/${id}`,
  kinds: ['day-out', 'member-event'],
  town: 'Larkmoor',
  eventStart: '2027-03-20',
  eventEnd: '2027-03-20',
  verification: 'needs-checking',
  ...more,
});

let t: TestApp;
const today = () => localDate(TZ);
const meta = (sourceId: string, priority: number): IngestMeta => ({
  sourceId,
  label: sourceId,
  priority,
  complete: true,
  notModified: false,
  at: new Date(),
  window: { from: today(), to: addDays(today(), 366), fromUtc: new Date(`${today()}T00:00:00Z`), toUtc: new Date(`${addDays(today(), 367)}T00:00:00Z`) },
});
const inject: InjectFn = async (opts) => {
  const res = await t.app.inject(opts);
  return { statusCode: res.statusCode, body: res.body };
};
const ctxFor = (cookie: string, memberId: string, role: Role): ToolContext => ({
  app: t.app,
  inject,
  headers: { cookie },
  memberId,
  role,
  tz: TZ,
  timeFormat: '24h',
  today: today(),
  cache: new Map(),
});

async function seed() {
  await t.api('PUT', '/api/discover/prefs', { home: { label: 'Larkmoor', latitude: 52.2, longitude: -1.2 } });
  const le = localEventsOf(t.app)!;
  const ingest = createEventIngest({ store: le.service.store, timezone: le.service.tz });
  // Skiddle ranks above the ICS copy, so before licensing it supplied the canonical fields of the shared event.
  ingest.ingest(SKIDDLE, meta('skiddle', 9));
  ingest.ingest(ICS, meta('icsfeeds', 1));
  ingest.ingest(SKIDDLE_FEED, meta('skiddle-feed', 5));
  const offers = createOffersIngest(new OffersStore(t.app.db), () => today());
  offers([offer('ww-spa', 'Wowcher Spa Day for Two')], meta('wowcher', 1));
  offers([offer('aw-spa', 'Awin Pamper Package', { url: AWIN_URL })], meta('awin', 1));
  const own = await t.api('POST', '/api/discover/offers', { title: 'Family swim at the lido', provider: 'Larkmoor Lido', url: 'https://lido.example/family-swim', kinds: ['day-out', 'member-event'], eventStart: '2027-03-20', eventEnd: '2027-03-20', town: 'Larkmoor' });
  expect(own.status).toBe(200);
}

const titles = (rows: { title: string }[]) => rows.map((r) => r.title);

describe('licensing at read time', () => {
  beforeEach(async () => {
    // The made-up listings have fixed dates, the first on 15 January 2027: all of them are still to come here.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00.000Z'));
    noInternet();
    const providers = providerConfig(
      {
        HOMEWICK_PROVIDER_APPROVALS: 'skiddle-affiliate=REF-SK1,awin=REF-AW1',
        HOMEWICK_SKIDDLE_FEED_URLS: 'https://feeds.example/skiddle.xml',
        HOMEWICK_AWIN_API_KEY: 'k',
        HOMEWICK_AWIN_FEED_IDS: '1',
      },
      false,
    );
    t = await createTestApp({ config: { providers } });
    await seed();
  });
  afterEach(async () => {
    await t.close();
    vi.useRealTimers();
  });

  it('hides events from a withdrawn provider but keeps them stored, and shows household ICS events', async () => {
    const page = await t.api('GET', '/api/discover/local?limit=500');
    expect(page.status).toBe(200);
    const shown = titles(page.body.events);
    expect(shown).toEqual(expect.arrayContaining(['Radio Days: a Tribute Night', 'Makers Market', 'Jazz Supper Club']));
    expect(shown).not.toContain('Comedy Club Night');

    const store = localEventsOf(t.app)!.service.store;
    const stored = t.app.db.prepare("SELECT event_id FROM discover_event_links WHERE source_id = 'skiddle'").all() as { event_id: string }[];
    expect(stored).toHaveLength(2);
    const comedy = stored.map((r) => store.get(r.event_id)!).find((e) => e.title === 'Comedy Club Night')!;
    expect(comedy).toBeTruthy();
    expect((await t.api('GET', `/api/discover/local/${comedy.id}`)).status).toBe(404);
    expect((await t.api('PUT', `/api/discover/local/${comedy.id}/saved`, { on: true })).status).toBe(404);

    // The household ICS feed leaves it out too.
    const feeds = await t.api('POST', '/api/discover/feeds/household/rotate', { parentPin: TEST_PIN });
    const url = feeds.body.household.find((f: { key: string }) => f.key === 'local-events').url as string;
    const ics = await t.app.inject({ method: 'GET', url: new URL(url).pathname });
    expect(ics.statusCode).toBe(200);
    expect(ics.body).toContain('Makers Market');
    expect(ics.body).not.toContain('Comedy Club Night');
    expect(ics.body).not.toContain('skiddle.example');
  });

  it('builds a mixed event only from the links whose provider is allowed', async () => {
    const page = await t.api('GET', '/api/discover/local?q=radio');
    const radio = page.body.events.find((e: { title: string }) => e.title === 'Radio Days: a Tribute Night');
    expect(radio).toMatchObject({ url: 'https://venue.example/radio-days', priceMin: 36.08, description: 'From the venue calendar' });
    expect(radio.sources.map((s: { sourceId: string }) => s.sourceId)).toEqual(['icsfeeds']);
    expect(JSON.stringify(radio)).not.toMatch(/skiddle\.example|Skiddle copy/);
    const one = await t.api('GET', `/api/discover/local/${radio.id}`);
    expect(one.body.url).toBe('https://venue.example/radio-days');
    // The stored canonical row still holds the Skiddle-ranked fields: nothing was rewritten or deleted.
    const row = localEventsOf(t.app)!.service.store.get(radio.id)!;
    expect(row.url).toBe('https://skiddle.example/radio-days');
  });

  it('keeps affiliate links exactly as the provider gave them', async () => {
    const page = await t.api('GET', '/api/discover/local?q=jazz');
    const jazz = page.body.events.find((e: { title: string }) => e.title === 'Jazz Supper Club');
    expect(jazz.url).toBe(AFFILIATE_URL);
    expect(jazz.bookingUrl).toBe(AFFILIATE_BOOKING);
    expect(jazz.sources[0]).toMatchObject({ sourceId: 'skiddle-feed', url: AFFILIATE_URL });
    const offers = await t.api('GET', '/api/discover/offers?section=all');
    const awin = offers.body.offers.find((o: { title: string }) => o.title === 'Awin Pamper Package');
    expect(awin.url).toBe(AWIN_URL);
    expect((await t.api('GET', `/api/discover/offers/${awin.id}`)).body.url).toBe(AWIN_URL);
  });

  it('hides offers from a withdrawn provider (list, get, calendar) and always keeps the family’s own', async () => {
    const page = await t.api('GET', '/api/discover/offers?section=all');
    const shown = titles(page.body.offers);
    expect(shown).toEqual(expect.arrayContaining(['Family swim at the lido', 'Awin Pamper Package']));
    expect(shown).not.toContain('Wowcher Spa Day for Two');
    const ww = new OffersStore(t.app.db).bySourceKey('wowcher', 'ww-spa')!;
    expect(ww.status).toBe('active');
    expect((await t.api('GET', `/api/discover/offers/${ww.id}`)).status).toBe(404);
    const cal = await t.api('GET', '/api/discover/offers/calendar?from=2027-03-01&to=2027-03-31');
    expect(cal.status).toBe(200);
    const calText = JSON.stringify(cal.body);
    expect(calText).toContain('Family swim at the lido');
    expect(calText).not.toContain('Wowcher Spa Day');
  });

  it('never gives Ember events or offers whose licence does not allow AI use', async () => {
    const ctx = ctxFor(t.cookie, t.admin.id, 'admin');
    const events = await runTool('find_local_events', {}, ctx);
    expect(events.isError).toBe(false);
    expect(events.content).toContain('Makers Market');
    expect(events.content).toContain('Radio Days');
    expect(events.content).not.toContain('Jazz Supper Club');
    expect(events.content).not.toContain('Comedy Club Night');
    expect(events.content).not.toMatch(/tickets\.example|skiddle\.example/);

    const offers = await runTool('find_offers', { section: 'all', maxDistanceKm: 1000 }, ctx);
    expect(offers.isError).toBe(false);
    expect(offers.content).toContain('Family swim at the lido');
    expect(offers.content).not.toContain('Awin Pamper Package');
    expect(offers.content).not.toContain('Wowcher Spa Day');
    expect(offers.content).not.toContain('awin1.example');

    // Ticketmaster's licence allows no AI use: Ember's nearby-events tool asks nothing and says so.
    const nearby = await runTool('find_nearby_events', { from: today(), to: addDays(today(), 7) }, ctx);
    expect(nearby.isError).toBe(false);
    expect(JSON.parse(nearby.content)).toMatchObject({ count: 0, events: [] });
  });
});
