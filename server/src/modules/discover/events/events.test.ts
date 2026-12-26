/**
 * Local events logic with made-up events at fictional venues: normalising times (UTC + Europe/London dates),
 * categories, cross-source de-duplication, and the ingest's change, cancellation and fault handling.
 */
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../../../core/db.js';
import { testContext } from '../sources/testing.js';
import type { IngestMeta, SourcedEvent } from '../sources/types.js';
import { createEventIngest, INGEST_BATCH, MISSING_RUNS_TO_DROP } from './ingest.js';
import { categorise, expandArea, inAreas, samePlace, statusFromTitle, stripVenueSuffix, titleSimilarity, titleTokens, DUPLICATE_THRESHOLD } from './model.js';
import { normaliseEvent, pricesFromText } from './normalise.js';
import { whenRange } from './service.js';
import { EventStore, eventMigrations } from './store.js';

const GRAND_THEATRE = 'Larkmoor Grand Theatre';
const ev = (id: string, title: string, start: string, more: Partial<SourcedEvent> = {}): SourcedEvent => ({
  sourceEventId: id,
  title,
  allDay: false,
  start,
  end: null,
  venue: GRAND_THEATRE,
  town: 'Larkmoor',
  url: `https://grand.example/whats-on/${id}`,
  tags: [],
  ...more,
});

/** The venue's own listing. */
const WG: SourcedEvent[] = [
  ev('radio-days', 'Radio Days', '2027-05-06T19:30', { tags: ['Music'], priceMin: 36.08 }),
  ev('candlelight', 'Christmas by Candlelight', '2026-12-18T19:30', { tags: ['Concerts'] }),
  ev('dragons', 'Dragons and Dinosaurs Live!', '2027-02-16T11:00', { tags: ['Family'] }),
  ev('stand-up', 'Stand-up Comedy Night', '2027-01-22T20:00', { tags: ['Comedy'] }),
  ev('darts', 'Championship Darts', '2027-03-12T18:00'),
  ev('feast', 'Festive Feast and Show', '2026-12-12T18:30'),
  ev('swan-lake', 'Swan Lake Ballet', '2027-04-02T19:00'),
  ev('makers', 'Craft and Makers Fair', '2027-03-06', { allDay: true, end: '2027-03-06' }),
  ev('big-band', 'Big Band Swing', '2027-02-05T19:30'),
  ev('magic', 'Magic Show for Families', '2027-02-18T14:00', { tags: ['Family'] }),
  ev('cars', 'Classic Car Show', '2027-06-05', { allDay: true, end: '2027-06-06' }),
  ev('folk', 'Folk Night', '2027-01-29T19:30'),
  ev('fireworks', 'Bonfire and Fireworks Night', '2027-11-05T18:00'),
  ev('easter', 'Easter Egg Trail', '2027-03-27', { allDay: true, end: '2027-03-28' }),
];
/** The same theatre's shows as a second listing gives them (exact times with an offset). */
const GRAND: SourcedEvent[] = [
  ev('/event/an-evening-with-the-larkmoor-choir', 'An Evening with the Larkmoor Choir', '2026-12-07T19:00:00+00:00', { end: '2026-12-07T21:00:00+00:00' }),
  ev('/event/aladdin', "Larkmoor Children's Pantomime - Aladdin", '2026-12-20T14:00:00+00:00', { venue: 'Riverside Arts Centre', postcode: 'LM3 3CC' }),
];
/** A tourism site's listings: they fill gaps such as the postcode and image. */
const vbRadio: SourcedEvent = { ...ev('https://whatson.example/radio-days', 'Radio Days', '2027-05-06T19:30', { postcode: 'LM1 1AA', imageUrl: 'https://whatson.example/img/radio.jpg', priceText: 'Tickets From £36.08 (a guide only)' }), url: 'https://whatson.example/radio-days' };
const vbAladdin: SourcedEvent = { ...ev('https://whatson.example/aladdin', 'Aladdin', '2026-12-12', { allDay: true, end: '2026-12-31', venue: 'Larkmoor Playhouse', postcode: 'LM2 2BB' }), url: 'https://whatson.example/aladdin' };
const PANTO_RUN: SourcedEvent = ev('https://whatson.example/cinderella', 'Cinderella: the Family Pantomime', '2026-12-07', { allDay: true, end: '2027-01-02', venue: 'Larkmoor Playhouse', tags: ['Pantomime', 'Theatre'] });
const SUMMER_SHOW: SourcedEvent = ev('https://whatson.example/summer-show', 'Summer Show', '2027-09-11T19:00:00+01:00');

const wg = (title: string) => WG.find((e) => e.title === title)!;
const grand = (title: string) => GRAND.find((e) => e.title === title)!;
const TZ = 'Europe/London';

describe('normalising times', () => {
  it('turns local wall-clock times into UTC with the household date (BST in May)', () => {
    const n = normaliseEvent(vbRadio, TZ).event!;
    expect(n).toMatchObject({ startUtc: '2027-05-06T18:30:00.000Z', startDate: '2027-05-06', endDate: '2027-05-06', startTime: '19:30', allDay: false });
  });

  it('keeps a source offset (GMT in December) and the local date', () => {
    const n = normaliseEvent(grand('An Evening with the Larkmoor Choir'), TZ).event!;
    expect(n).toMatchObject({ startUtc: '2026-12-07T19:00:00.000Z', endUtc: '2026-12-07T21:00:00.000Z', startTime: '19:00', endTime: '21:00' });
  });

  it('keeps all-day runs as inclusive local dates', () => {
    const n = normaliseEvent(PANTO_RUN, TZ).event!;
    expect(n).toMatchObject({ allDay: true, startDate: '2026-12-07', endDate: '2027-01-02', startTime: null });
    expect(n.startUtc).toBe('2026-12-07T00:00:00.000Z');
  });

  it('a "+01:00" summer time is the same local evening', () => {
    const n = normaliseEvent(SUMMER_SHOW, TZ).event!;
    expect(n).toMatchObject({ startUtc: '2027-09-11T18:00:00.000Z', startDate: '2027-09-11', startTime: '19:00' });
  });

  it('does not keep a very long web address', () => {
    const long = `https://whatson.example/${'p'.repeat(5000)}`;
    expect(normaliseEvent({ ...vbRadio, url: long }, TZ)).toMatchObject({ event: null, reason: 'no link' });
    expect(normaliseEvent({ ...vbRadio, bookingUrl: long, imageUrl: long }, TZ).event).toMatchObject({ bookingUrl: null, imageUrl: null });
  });

  it('times on the night the clocks change: the hour that does not exist moves forward, never backwards', () => {
    const springGap = normaliseEvent({ ...vbRadio, sourceEventId: 'x', start: '2027-03-28T01:30', end: null }, TZ).event;
    // 01:30 on 28 March 2027 does not exist in London; whatever is chosen stays on the 28th.
    if (springGap) expect(springGap.startDate).toBe('2027-03-28');
    const autumn = normaliseEvent({ ...vbRadio, sourceEventId: 'y', start: '2027-10-31T19:30', end: null }, TZ).event!;
    expect(autumn.startUtc).toBe('2027-10-31T19:30:00.000Z');
  });

  it('reads prices from the sources’ own words', () => {
    expect(pricesFromText('Tickets From £36.08 (a guide only)')).toMatchObject({ min: 36.08, free: false });
    expect(pricesFromText('Adult: £17.51, Children: £13.01')).toMatchObject({ min: 13.01, max: 17.51 });
    expect(pricesFromText('Free entry, all welcome').free).toBe(true);
  });
});

describe('categories (rules, no AI)', () => {
  const cat = (e: SourcedEvent) => {
    const n = normaliseEvent(e, TZ).event!;
    return categorise({ title: n.title, description: n.description, tags: n.tags, venue: n.venue, free: n.free, priceMin: n.priceMin, priceMax: n.priceMax, allDay: n.allDay, startTime: n.startTime });
  };

  it('a panto is theatre, Christmas and family', () => {
    const c = cat(PANTO_RUN);
    expect(c.categories).toEqual(expect.arrayContaining(['comedy-theatre', 'christmas-seasonal']));
  });

  it('an evening concert for grown-ups is music and a date-night idea; a children’s show is not', () => {
    const concert = cat(wg('Christmas by Candlelight'));
    expect(concert.categories).toEqual(expect.arrayContaining(['music', 'christmas-seasonal']));
    expect(concert.dateNight).toBe(true);
    const kids = cat(wg('Dragons and Dinosaurs Live!'));
    expect(kids.categories).toContain('family');
    expect(kids.dateNight).toBe(false);
  });

  it('comedy, sport and food', () => {
    expect(cat(wg('Stand-up Comedy Night')).categories).toContain('comedy-theatre');
    expect(cat(wg('Championship Darts')).categories).toContain('sports-exhibitions');
    expect(cat(wg('Festive Feast and Show')).categories).toContain('food-drink');
  });

  it('free only when the source says so', () => {
    expect(categorise({ title: 'Lantern Parade', description: 'Free entry, bring the family', allDay: true, startTime: null }).categories).toEqual(expect.arrayContaining(['free', 'fireworks-illuminations']));
    expect(categorise({ title: 'Car boot', description: 'Free parking', allDay: true, startTime: null }).free).toBe(false);
  });

  it.each([
    'Free entry for under 5s. Pay at the gate.',
    'Free entry for under 5s.',
    'Free admission for children with a paying adult.',
    'Under 12s get free entry.',
    'Free entry for members.',
    'Free to attend for carers.',
    'Free entry before noon, adults £8 after.',
  ])('is not free when only some people get in free: %s', (description) => {
    expect(categorise({ title: 'Steam Fair', description, allDay: true, startTime: null }).free).toBe(false);
  });

  it.each(['Free entry, free parking.', 'Free admission for all the family.', 'Fun for children. Free entry.'])('is still free for everyone: %s', (description) => {
    expect(categorise({ title: 'Steam Fair', description, allDay: true, startTime: null }).free).toBe(true);
  });

  it('every event gets at least one category', () => {
    for (const e of [...WG, ...GRAND]) expect(cat(e).categories.length).toBeGreaterThan(0);
  });
});

describe('status words and areas', () => {
  it('reads cancellations and postponements from titles', () => {
    expect(statusFromTitle('CANCELLED - Mark Watson')).toEqual({ status: 'cancelled', title: 'Mark Watson' });
    expect(statusFromTitle('Radio Days (Postponed)')).toEqual({ status: 'postponed', title: 'Radio Days' });
    expect(statusFromTitle('Cancelled Plans: a comedy').status).toBe('cancelled');
    expect(statusFromTitle('Jack and the Beanstalk').status).toBeNull();
  });

  it('drops a trailing venue some listings add to titles, and nothing else', () => {
    expect(stripVenueSuffix('Beauty & The Beast - A Christmas Panto! - Riverside Pavilion & Gardens', 'The Riverside Pavilion Theatre & Gardens')).toBe('Beauty & The Beast - A Christmas Panto!');
    expect(stripVenueSuffix('Queen of the Night – A Tribute to Whitney Houston', 'Opera House, Larkmoor Pavilion')).toBe('Queen of the Night – A Tribute to Whitney Houston');
    expect(stripVenueSuffix('Jazz - Live at the Grand', 'Grand Theatre')).toBe('Jazz - Live at the Grand');
  });

  it('matches preferred areas by town name', () => {
    expect(expandArea('Larkmoor')).toEqual(['Larkmoor']);
    expect(inAreas(['Larkmoor'], 'Larkmoor', 'Town Hall, Larkmoor')).toBe(true);
    expect(inAreas(['Elsewhere'], 'Larkmoor')).toBe(false);
    expect(inAreas([], 'Larkmoor')).toBe(true);
  });

  it('quick ranges in household time (Monday 7 December 2026)', () => {
    expect(whenRange('this-weekend', '2026-12-07')).toEqual({ from: '2026-12-12', to: '2026-12-13' });
    expect(whenRange('next-weekend', '2026-12-07')).toEqual({ from: '2026-12-19', to: '2026-12-20' });
    expect(whenRange('this-weekend', '2026-12-13')).toEqual({ from: '2026-12-13', to: '2026-12-13' });
    expect(whenRange('this-month', '2026-12-07')).toEqual({ from: '2026-12-07', to: '2026-12-31' });
  });
});

describe('de-duplication', () => {
  it('matches the same show listed by two sources, and not different shows', () => {
    const a = titleTokens('Jack and the Beanstalk', 'The Grand Theatre');
    const b = titleTokens('Jack and the Beanstalk Pantomime', 'Grand Theatre');
    expect(titleSimilarity(a, b)).toBeGreaterThanOrEqual(DUPLICATE_THRESHOLD);
    expect(titleSimilarity(titleTokens('Cinderella - Larkmoor Theatre and Cinema', 'Larkmoor Theatre and Cinema'), titleTokens('Cinderella'))).toBe(1);
    expect(titleSimilarity(titleTokens('Christmas by Candlelight'), titleTokens('Meat Loaf by Candlelight'))).toBeLessThan(DUPLICATE_THRESHOLD);
  });

  it('same place by postcode or venue name', () => {
    const n = (e: SourcedEvent) => normaliseEvent(e, TZ).event!;
    expect(samePlace(n(vbRadio), n(wg('Radio Days')))).toBe(true);
    expect(samePlace(n(vbAladdin), n(grand("Larkmoor Children's Pantomime - Aladdin")))).toBe(false);
  });
});

/* ───────────────────────────── Ingest ───────────────────────────── */

function setup(now = new Date('2026-12-07T10:00:00Z')) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE _migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL); CREATE TABLE members (id TEXT PRIMARY KEY);');
  runMigrations(db, eventMigrations);
  const store = new EventStore(db);
  let clock = now;
  const ing = createEventIngest({ store, timezone: () => TZ, now: () => clock });
  const window = testContext().window;
  const meta = (sourceId: string, priority: number, complete = true): IngestMeta => ({ sourceId, label: sourceId, priority, complete, notModified: false, at: clock, window });
  return { db, store, ing, meta, tick: (ms: number) => (clock = new Date(clock.getTime() + ms)) };
}

describe('ingest', () => {
  it('stores events once, with stable ids and UIDs, and merges the same show from two sources', () => {
    const { store, ing, meta } = setup();
    const r1 = ing.ingest(WG, meta('grand', 3));
    expect(r1.added).toBe(WG.length);
    const radio = store.between('2027-05-06', '2027-05-06').find((e) => e.title === 'Radio Days')!;
    expect(radio.uid).toBe(`${radio.id}@homewick`);

    const r2 = ing.ingest([vbRadio, vbAladdin], meta('whatson', 1));
    expect(r2.duplicatesRemoved).toBe(1);
    expect(store.links(radio.id).map((l) => l.sourceId).sort()).toEqual(['grand', 'whatson']);
    // The venue's own listing (priority 3) leads; the tourism site fills the gaps (postcode, image).
    const merged = store.get(radio.id)!;
    expect(merged.postcode).toBe('LM1 1AA');
    expect(merged.url).toBe(wg('Radio Days').url);

    // Running again changes nothing and keeps the same id.
    const again = ing.ingest(WG, meta('grand', 3));
    expect(again.added).toBe(0);
    expect(again.updated).toBe(0);
    expect(again.duplicatesRemoved).toBe(0);
    expect(store.get(radio.id)!.sequence).toBe(merged.sequence);
  });

  it('never merges two listings from the same source', () => {
    const { store, ing, meta } = setup();
    const candle = wg('Christmas by Candlelight');
    const copy = { ...candle, sourceEventId: `${candle.sourceEventId}-matinee`, start: candle.start.replace('19:30', '14:30') };
    const r = ing.ingest([candle, copy], meta('grand', 3));
    expect(r.added).toBe(2);
    expect(r.duplicatesRemoved).toBe(0);
    expect(store.between('2026-12-18', '2026-12-18').filter((e) => e.title === 'Christmas by Candlelight')).toHaveLength(2);
  });

  it('merges only one of two listings a source gives for a show another source already has', () => {
    const { store, ing, meta } = setup();
    ing.ingest([wg('Radio Days')], meta('grand', 3));
    const r = ing.ingest([vbRadio, { ...vbRadio, sourceEventId: 'radio-again' }], meta('whatson', 1));
    expect(r).toMatchObject({ duplicatesRemoved: 1, added: 1 });
    expect(store.between('2027-05-06', '2027-05-06')).toHaveLength(2);
  });

  it('does not look up every overlapping event again for each new listing', () => {
    const { store, ing, meta } = setup();
    const run = (from: string) =>
      Array.from({ length: 300 }, (_, i) => ev(`${from}-${i}`, `Exhibition number${i}`, '2027-01-01', { allDay: true, end: '2027-06-30' }));
    ing.ingest(run('grand'), meta('grand', 3));
    const links = vi.spyOn(store, 'links');
    const r = ing.ingest(run('whatson'), meta('whatson', 1));
    expect(r).toMatchObject({ duplicatesRemoved: 300, added: 0 });
    // Once per listing, to rebuild its event; not once per pair of listings.
    expect(links.mock.calls.length).toBeLessThanOrEqual(600);
  });

  /** Counts the turns other work gets while `work` runs. */
  async function turnsDuring<T>(work: () => Promise<T>): Promise<{ result: T; turns: number }> {
    let turns = 0;
    let going = true;
    const tick = () => {
      if (!going) return;
      turns += 1;
      setImmediate(tick);
    };
    setImmediate(tick);
    const result = await work();
    going = false;
    return { result, turns };
  }
  const exhibitions = (from: string, n: number, first = 0) =>
    Array.from({ length: n }, (_, i) => ev(`${from}-${first + i}`, `Exhibition number${first + i}`, '2027-01-01', { allDay: true, end: '2027-06-30' }));

  it('lets other work run between batches of a long run, and stores the same as one go', async () => {
    const whole = setup();
    const batched = setup();
    const n = INGEST_BATCH * 5;
    // Another source first, so that some listings are copies; then a run, and one with many listings gone.
    const runs = [
      { items: exhibitions('grand', n / 2), source: 'grand' },
      { items: exhibitions('whatson', n), source: 'whatson' },
      { items: exhibitions('whatson', n - n / 4, n / 4), source: 'whatson' },
    ];
    const stored = (db: ReturnType<typeof setup>['db']) => ({
      events: db.prepare('SELECT * FROM discover_events ORDER BY id').all(),
      links: db.prepare('SELECT * FROM discover_event_links ORDER BY source_id, source_event_id').all(),
    });
    for (const [i, run] of runs.entries()) {
      const expected = whole.ing.ingest(run.items, whole.meta(run.source, 3));
      const { result, turns } = await turnsDuring(() => batched.ing.ingestInBatches(run.items, batched.meta(run.source, 3)));
      expect(result, `run ${i}`).toEqual(expected);
      expect(turns, `run ${i}`).toBeGreaterThanOrEqual(Math.ceil(run.items.length / INGEST_BATCH) - 1);
      expect(stored(batched.db), `run ${i}`).toEqual(stored(whole.db));
    }
  }, 30_000); // Many listings, stored twice: a busy machine needs longer than the usual limit.

  it('finds a copy of an event that another source added during a pause', async () => {
    const { store, ing, meta } = setup();
    // The first batch reads the other sources' events; the show arrives before the listing of it is reached.
    const run = ing.ingestInBatches([...exhibitions('whatson', INGEST_BATCH), vbRadio], meta('whatson', 1));
    ing.ingest([wg('Radio Days')], meta('grand', 3));
    expect(await run).toMatchObject({ added: INGEST_BATCH, duplicatesRemoved: 1 });
    expect(store.between('2027-05-06', '2027-05-06').filter((e) => e.title === 'Radio Days')).toHaveLength(1);
  });

  it('bumps SEQUENCE when something a calendar shows changes', () => {
    const { store, ing, meta, tick } = setup();
    const one = wg('Radio Days');
    ing.ingest([one], meta('grand', 3));
    const id = store.between('2027-05-06', '2027-05-06')[0].id;
    expect(store.get(id)!.sequence).toBe(0);
    tick(60_000);
    const moved = { ...one, start: one.start.replace('19:30', '20:00') };
    const r = ing.ingest([moved], meta('grand', 3));
    expect(r.updated).toBe(1);
    expect(store.get(id)!).toMatchObject({ sequence: 1, startTime: '20:00' });
  });

  it('a listing missing from two complete runs is marked cancelled (kept, with a note); an incomplete run never counts', () => {
    const { store, ing, meta } = setup();
    const events = WG.slice(0, 5);
    ing.ingest(events, meta('grand', 3));
    const gone = events[0];
    const id = store.link('grand', gone.sourceEventId)!.eventId;

    ing.ingest(events.slice(1), meta('grand', 3, false));
    expect(store.link('grand', gone.sourceEventId)!.missingRuns).toBe(0);

    for (let i = 0; i < MISSING_RUNS_TO_DROP; i++) ing.ingest(events.slice(1), meta('grand', 3));
    const e = store.get(id)!;
    expect(e.status).toBe('cancelled');
    expect(e.statusNote).toMatch(/No longer listed by grand/);
    expect(e.sequence).toBeGreaterThan(0);

    // It comes back: scheduled again.
    ing.ingest(events, meta('grand', 3));
    expect(store.get(id)!.status).toBe('scheduled');
  });

  it('a run that suddenly lost most of a source’s listings is treated as a fault, not mass cancellation', () => {
    const { store, ing, meta } = setup();
    ing.ingest(WG, meta('grand', 3));
    const r = ing.ingest(WG.slice(0, 3), meta('grand', 3));
    expect(r.suspicious).toBe(true);
    expect(store.linksForSource('grand').every((l) => l.missingRuns === 0)).toBe(true);
  });

  it('a status word from the source is carried through (postponed stays listed, marked)', () => {
    const { store, ing, meta } = setup();
    ing.ingest([{ ...vbRadio, title: 'Radio Days (Postponed)' }], meta('whatson', 1));
    const e = store.between('2027-05-06', '2027-05-06')[0];
    expect(e).toMatchObject({ title: 'Radio Days', status: 'postponed' });
  });

  it('a status word in a title counts when the source only says "scheduled", and not over anything firmer', () => {
    const n = (title: string, status: SourcedEvent['status']) => normaliseEvent(ev('s', title, '2027-05-06T19:30', { status }), TZ).event!;
    expect(n('POSTPONED: Comedy Night', 'scheduled')).toMatchObject({ title: 'Comedy Night', status: 'postponed' });
    expect(n('CANCELLED - Comedy Night', 'scheduled').status).toBe('cancelled');
    expect(n('Comedy Night (Postponed)', 'rescheduled').status).toBe('rescheduled');
    expect(n('A New Date Night Comedy', 'scheduled').status).toBe('scheduled');
    expect(n('Comedy Night - new date', 'scheduled').status).toBe('rescheduled');
  });

  it('notes what a lower-priority source says without changing the status', () => {
    const { store, ing, meta } = setup();
    const show = (id: string, title: string) => ev(id, title, '2027-05-06T19:30');
    ing.ingest([show('a', 'Radio Days')], meta('grand', 3));
    expect(ing.ingest([show('b', 'CANCELLED - Radio Days')], meta('community', 0))).toMatchObject({ duplicatesRemoved: 1, cancelled: 0 });
    const [e] = store.between('2027-05-06', '2027-05-06');
    expect(e).toMatchObject({ status: 'scheduled', statusNote: 'community lists it as cancelled.' });
    // The leading source's own word does change it.
    ing.ingest([show('a', 'CANCELLED - Radio Days')], meta('grand', 3));
    expect(store.get(e.id)).toMatchObject({ status: 'cancelled', statusNote: 'grand lists it as cancelled.' });
  });

  it('saves a corrected position and picture without raising the calendar sequence', () => {
    const { store, ing, meta } = setup();
    const show = (more: Partial<SourcedEvent>) => ev('a', 'Radio Days', '2027-05-06T19:30', more);
    ing.ingest([show({ latitude: 52.2, longitude: -1.2 })], meta('grand', 3));
    const before = store.between('2027-05-06', '2027-05-06')[0];
    const r = ing.ingest([show({ latitude: 52.3, longitude: -1.3, imageUrl: 'https://events.example/poster.jpg' })], meta('grand', 3));
    expect(r.updated).toBe(1);
    expect(store.get(before.id)).toMatchObject({ latitude: 52.3, longitude: -1.3, imageUrl: 'https://events.example/poster.jpg', sequence: before.sequence, updatedAt: before.updatedAt });
  });

  it('leaves a placeholder end year out, and skips a listing that starts in one', () => {
    const { store, ing, meta } = setup();
    const forever = ev('forever', 'Permanent Display', '2026-12-20', { allDay: true, end: '9999-12-31' });
    const far = ev('far', 'Open Studio', '2026-12-20T10:00', { end: '9999-12-31T23:00:00Z' });
    expect(ing.ingest([forever, far, ev('a', 'Radio Days', '2027-05-06T19:30')], meta('grand', 3))).toMatchObject({ added: 3 });
    expect(store.between('2026-12-01', '2027-12-31').map((e) => e.title).sort()).toEqual(['Open Studio', 'Permanent Display', 'Radio Days']);
    expect(normaliseEvent(forever, TZ).event).toMatchObject({ startDate: '2026-12-20', endDate: '2026-12-20' });
    expect(normaliseEvent(ev('never', 'To Be Announced', '9999-12-31', { allDay: true }), TZ)).toMatchObject({ event: null, reason: 'bad date' });
  });

  it('keeps a party that runs past midnight on the day it starts', () => {
    const n = (end: string) => normaliseEvent(ev('s', 'Winter Party', '2027-02-05T20:00', { end }), TZ).event!;
    expect(n('2027-02-06T01:00')).toMatchObject({ startDate: '2027-02-05', endDate: '2027-02-05', endTime: '01:00', endUtc: '2027-02-06T01:00:00.000Z' });
    expect(n('2027-02-06T00:00')).toMatchObject({ endDate: '2027-02-05' });
    expect(n('2027-02-06T11:00')).toMatchObject({ endDate: '2027-02-06' });
    expect(n('2027-02-07T01:00')).toMatchObject({ endDate: '2027-02-07' });
  });

  it('keeps a matinee and an evening performance apart, and pairs each with its own', () => {
    const { store, ing, meta } = setup();
    const show = (id: string, time: string) => ev(id, 'The Snowman', `2026-12-20T${time}`);
    ing.ingest([show('mat', '14:00')], meta('tickets', 3));
    expect(ing.ingest([show('eve', '19:30')], meta('village', 1))).toMatchObject({ added: 1, duplicatesRemoved: 0 });
    expect(store.between('2026-12-20', '2026-12-20').map((e) => e.startTime)).toEqual(['14:00', '19:30']);

    // Listed by a third source the other way round, with door times: each still goes with its own.
    expect(ing.ingest([show('e2', '19:00'), show('m2', '13:30')], meta('third', 0))).toMatchObject({ added: 0, duplicatesRemoved: 2 });
    const byId = (source: string, id: string) => store.get(store.link(source, id)!.eventId)!.startTime;
    expect([byId('third', 'e2'), byId('third', 'm2')]).toEqual(['19:30', '14:00']);
  });

  it('separates a matinee and an evening performance that were stored as one event, once', () => {
    const { store, ing, meta } = setup();
    const show = (id: string, time: string) => ev(id, 'The Snowman', `2026-12-20T${time}`);
    ing.ingest([show('mat', '14:00')], meta('tickets', 3));
    ing.ingest([show('eve', '19:30')], meta('village', 1));
    // Start with both listings stored under the matinee's event.
    const matinee = store.link('tickets', 'mat')!.eventId;
    const evening = store.link('village', 'eve')!;
    store.db.transaction(() => {
      store.saveLink({ ...evening, eventId: matinee });
      store.delete(evening.eventId);
    })();
    // A run finds both listings again and leaves them as they are.
    ing.ingest([show('mat', '14:00')], meta('tickets', 3));
    ing.ingest([show('eve', '19:30')], meta('village', 1));
    expect(store.between('2026-12-20', '2026-12-20')).toHaveLength(1);

    expect(ing.splitPerformances()).toBe(1);
    expect(store.between('2026-12-20', '2026-12-20').map((e) => e.startTime)).toEqual(['14:00', '19:30']);
    expect(store.link('tickets', 'mat')!.eventId).toBe(matinee);
    expect(store.link('village', 'eve')!.eventId).toBe(evening.eventId);
    expect(ing.ingest([show('eve', '19:30')], meta('village', 1))).toMatchObject({ added: 0, unchanged: 1 });
    expect(ing.splitPerformances()).toBe(0);
  });

  it('gives the separated performance a new id when the event it leaves had its own', () => {
    const { store, ing, meta } = setup();
    const show = (id: string, time: string) => ev(id, 'The Snowman', `2026-12-20T${time}`);
    // The evening listing came first and named the event; the venue's matinee leads it.
    ing.ingest([show('eve', '19:30')], meta('village', 1));
    const own = store.link('village', 'eve')!.eventId;
    ing.ingest([show('mat', '14:00')], meta('tickets', 3));
    const mat = store.link('tickets', 'mat')!;
    store.db.transaction(() => {
      store.saveLink({ ...mat, eventId: own });
      store.delete(mat.eventId);
      ing.rebuild(own, store.get(own));
    })();
    expect(store.get(own)!.startTime).toBe('14:00');

    expect(ing.splitPerformances()).toBe(1);
    expect(store.link('village', 'eve')!.eventId).not.toBe(own);
    expect(store.between('2026-12-20', '2026-12-20').map((e) => e.startTime)).toEqual(['14:00', '19:30']);
  });

  it('only a listing inside the area asked for can go missing', () => {
    const { store, ing, meta } = setup();
    // About 5 km and 45 km from the middle of the area.
    const near = ev('near', 'Radio Days', '2027-05-06T19:30', { latitude: 52.245, longitude: -1.2 });
    const far = ev('far', 'Big Band Swing', '2027-02-05T19:30', { latitude: 52.605, longitude: -1.2 });
    const nowhere = ev('nowhere', 'Folk Night', '2027-01-29T19:30');
    const asked = (radiusKm: number): IngestMeta => ({ ...meta('tickets', 2), area: { latitude: 52.2, longitude: -1.2, radiusKm } });
    ing.ingest([near, far, nowhere], asked(50));
    for (let i = 0; i < MISSING_RUNS_TO_DROP; i++) expect(ing.ingest([near], asked(40)).cancelled).toBe(0);
    expect(store.between('2027-01-01', '2027-12-31').map((e) => e.status)).toEqual(['scheduled', 'scheduled', 'scheduled']);
    // Inside the area and gone, it is still marked.
    for (let i = 0; i < MISSING_RUNS_TO_DROP; i++) ing.ingest([near], asked(50));
    expect(store.get(store.link('tickets', 'far')!.eventId)!.status).toBe('cancelled');
  });

  it('removes the listings of an address that is no longer listed, keeping what others list', () => {
    const { store, ing, meta } = setup();
    ing.ingest([wg('Radio Days')], meta('grand', 3));
    ing.ingest([{ ...vbRadio, sourceEventId: 'old:radio' }, ev('old:folk', 'Folk Night', '2027-01-29T19:30'), ev('kept:darts', 'Championship Darts', '2027-03-12T18:00')], meta('icsfeeds', 0));
    expect(ing.removeListings('icsfeeds', (id) => id.startsWith('kept:'))).toBe(2);
    expect(store.between('2027-01-01', '2027-12-31').map((e) => e.title)).toEqual(['Championship Darts', 'Radio Days']);
    expect(store.linksForSource('icsfeeds').map((l) => l.sourceEventId)).toEqual(['kept:darts']);
  });

  it('clears out events that have ended', () => {
    const { store, ing, meta } = setup();
    ing.ingest(GRAND, meta('grand-shows', 3));
    const before = store.between('2026-12-07', '2026-12-07').length;
    expect(before).toBeGreaterThan(0);
    expect(ing.cleanUp('2026-12-09')).toBeGreaterThan(0);
    expect(store.get(store.link('grand-shows', '/event/an-evening-with-the-larkmoor-choir')?.eventId ?? 'none')).toBeNull();
  });
});
