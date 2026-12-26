/**
 * Ember's local-events tool with made-up events from a fictional venue.
 * Suggestions only: the tool reads, never adds or books.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@homewick/shared';
import { addDays, localDate } from '../../core/util.js';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { noInternet } from '../../test/scenario-kit.js';
import { createEventIngest } from '../discover/events/ingest.js';
import { localEventsOf } from '../discover/events/setup.js';
import { SYNTHETIC_EVENTS } from '../discover/sources/synthetic-events.js';
import './chat.js';
import type { InjectFn } from './state.js';
import { runTool, toolsFor, type ToolContext } from './tools.js';

const WG = SYNTHETIC_EVENTS;

const TZ = 'Europe/London';
let t: TestApp;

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
  today: localDate(TZ),
  cache: new Map(),
});
async function use(ctx: ToolContext, input: Record<string, unknown>) {
  const out = await runTool('find_local_events', input, ctx);
  return { ...out, data: JSON.parse(out.content.replace(/… \[result cut short.*$/, '')) };
}

describe('Ember: find_local_events', () => {
  beforeEach(async () => {
    // The made-up events have fixed dates, the first on 30 December 2026: all of them are still to come here.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00.000Z'));
    noInternet();
    t = await createTestApp();
    await t.api('PUT', '/api/discover/prefs', { home: { label: 'Larkmoor', latitude: 52.2, longitude: -1.2 } });
    const le = localEventsOf(t.app)!;
    const today = localDate(TZ);
    createEventIngest({ store: le.service.store, timezone: le.service.tz }).ingest(WG, {
      sourceId: 'larkmoor-hall',
      label: 'Larkmoor Town Hall',
      priority: 3,
      complete: true,
      notModified: false,
      at: new Date(),
      window: { from: today, to: addDays(today, 366), fromUtc: new Date(`${today}T00:00:00Z`), toUtc: new Date(`${addDays(today, 367)}T00:00:00Z`) },
    });
  });
  afterEach(async () => {
    await t.close();
    vi.useRealTimers();
  });

  it('keeps at-home ideas separate from nearby searches for the same household', async () => {
    const ctx = ctxFor(t.cookie, t.admin.id, 'admin');
    const ideas = async (focus: string) => JSON.parse((await runTool('get_suggestions', { focus }, ctx)).content).suggestions;
    const home = await ideas('home');
    expect(home).toContainEqual(expect.objectContaining({ title: 'Do a jigsaw', planning: expect.objectContaining({ cost: 'Free with your own puzzle' }) }));
    expect(home.every((s: { kind: string }) => s.kind === 'at-home')).toBe(true);
    const shops = await ideas('shops');
    expect(shops).toHaveLength(8);
    expect(shops.every((s: { link: string }) => s.link.includes('/maps/search/'))).toBe(true);
  });

  it('is offered with the Discover area', () => {
    expect(toolsFor({ app: t.app, role: 'adult' }).map((x) => x.name)).toContain('find_local_events');
  });

  it('finds events by words, budget and category, with source, link and price', async () => {
    const ctx = ctxFor(t.cookie, t.admin.id, 'admin');
    const r = await use(ctx, { search: 'radio', budget: 80, people: 2, category: 'music' });
    expect(r.isError).toBe(false);
    const radio = r.data.events.find((e: { title: string }) => e.title === 'Radio Days: a Tribute Night');
    expect(radio).toMatchObject({ date: '2027-05-06', source: 'Larkmoor Town Hall', url: expect.stringContaining('events.example') });
    expect(radio).toMatchObject({ people: 2, estimatedPartyFrom: '£72.16', availability: 'Check with venue' });
    expect(radio.price).toMatch(/^£36\.08/);
    // Suggestions only: links to the Discover page, never "added" or "booked".
    for (const a of r.actions) expect(a.kind).toBe('link');
    const cheap = await use(ctx, { search: 'radio', budget: 60, people: 2 });
    expect(cheap.data.events.map((e: { title: string }) => e.title)).not.toContain('Radio Days: a Tribute Night');
  });

  it('says whether the family calendar is free on each day, and can keep only free days', async () => {
    const ctx = ctxFor(t.cookie, t.admin.id, 'admin');
    // Something already on the family calendar on New Year's Eve afternoon.
    expect((await t.api('POST', '/api/events', { title: 'Grandma visiting', allDay: true, start: '2026-12-31', end: '2026-12-31' })).status).toBe(200);
    const r = await use(ctx, { from: '2026-12-30', to: '2026-12-31' });
    const nye = r.data.events.filter((e: { date: string }) => e.date === '2026-12-31');
    expect(nye.length).toBeGreaterThan(0);
    for (const e of nye) expect(e.familyCalendarFree).toBe(false);
    const free = await use(ctx, { from: '2026-12-30', to: '2026-12-31', onlyFreeDays: true });
    expect(free.data.events.every((e: { date: string }) => e.date !== '2026-12-31')).toBe(true);
  });

  it('keeps an exhibition that is already running, and looks at the calendar on a day it is on', async () => {
    const ctx = ctxFor(t.cookie, t.admin.id, 'admin');
    const today = localDate(TZ);
    createEventIngest({ store: localEventsOf(t.app)!.service.store, timezone: () => TZ }).ingest(
      [{ sourceEventId: 'quilts', title: 'Quilt Exhibition', url: 'https://events.example/quilts', allDay: true, start: '2026-11-20', end: '2027-01-10' }],
      { sourceId: 'larkmoor-museum', label: 'Larkmoor Museum', priority: 3, complete: false, notModified: false, at: new Date(), window: { from: today, to: addDays(today, 366), fromUtc: new Date(`${today}T00:00:00Z`), toUtc: new Date(`${addDays(today, 367)}T00:00:00Z`) } },
    );
    // Something on the first day of the asked range only.
    await t.api('POST', '/api/events', { title: 'Grandma visiting', allDay: true, start: '2027-01-02', end: '2027-01-02' });
    const r = await use(ctx, { from: '2027-01-02', to: '2027-01-03', search: 'quilt', onlyFreeDays: true });
    expect(r.data.events).toHaveLength(1);
    expect(r.data.events[0]).toMatchObject({ title: 'Quilt Exhibition', date: '2026-11-20', familyCalendarFree: true, familyCalendarDay: '2027-01-03' });
  });

  it('keeps reasons built from what the family likes away from the AI provider', async () => {
    const { candidateForModel } = await import('./tools-discover.js');
    const c = { id: 'p1', kind: 'place', restricted: false, name: 'Larkmoor Zoo', what: 'Zoo', categories: ['zoo'], date: null, times: [], allDay: false, hours: null, openNow: null, price: { text: 'Free', known: true, free: true, fromMinor: 0, partyMinor: 0, partyIsEstimate: false }, distanceKm: null, distanceApprox: false, distanceBand: null, travelMinutes: null, town: null, venue: null, indoor: null, ageMin: null, hygiene: null, facilities: [], notable: null, saved: false, reasons: ['free'], tasteReasons: ['you like zoo', 'you said you would go back'], source: 'Made-up map', attribution: null, credits: [], url: null, score: 1 } as const;
    for (const restricted of [false, true]) {
      const seen = candidateForModel({ ...c, restricted } as never, 't1', ctxFor(t.cookie, t.admin.id, 'admin'));
      expect(seen.why).toEqual(['free']);
      expect(JSON.stringify(seen)).not.toContain('go back');
    }
  });

  it('a child is not offered date-night-only events', async () => {
    const finn = await t.addMember({ name: 'Finn', role: 'child' });
    const r = await use(ctxFor(finn.cookie, finn.member.id, 'child'), { category: 'date-night' });
    expect(r.isError).toBe(false);
    for (const e of r.data.events) expect(e.categories).toContain('family');
  });
});

describe('0.9.4: what Ember may say about a picks-only listing', () => {
  it('a kind of event the listing does not say is a guess (its own category or title can say it)', async () => {
    const { guessedKind } = await import('./tools-discover.js');
    const listing = { name: "Let's Play Real Games", categories: ['community'], restricted: true };
    expect(guessedKind('A free show at 10:00 in Poulton', listing)).toBe('show');
    expect(guessedKind('A free film for the kids', listing)).toBe('film');
    expect(guessedKind('Free, on Saturday at 10:00, close to home', listing)).toBeNull();
    expect(guessedKind('A panto on Saturday', { name: 'Treasure Island', categories: ['comedy-theatre', 'theatre'], restricted: true })).toBeNull();
    expect(guessedKind('Card making at 10:00', { name: 'Card Making', categories: ['community'], restricted: true })).toBeNull();
    // Listings whose source allows AI summaries are not restricted: Ember may describe them from their details.
    expect(guessedKind('A free show', { ...listing, restricted: false })).toBeNull();
  });
});
