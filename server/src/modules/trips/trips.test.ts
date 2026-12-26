import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgendaItem,
  CostItem,
  DeletedItem,
  TravelDocumentView,
  TripBooking,
  TripBudgetView,
  TripDetail,
  TripIdea,
  TripNextView,
  TripPackingItem,
  TripPackingTemplate,
  TripPlanItem,
  TripSpend,
  TripSummary,
} from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN, withoutIdsOrTimes } from '../../test/helpers.js';
import { sendDocumentWarnings } from './index.js';
import { addMonths, addYears, checkPassport, countryList, daysBetween, documentStatus, isRealDate, ruleForCountry } from './rules.js';
import { hoursBefore, tripsClock } from './store.js';

/* ──────────────────────────────── Test plumbing ─────────────────────────────── */

// Monday 7 December 2026, 10:00 in London (GMT).
const NOW = '2026-12-07T10:00:00.000Z';
const TODAY = '2026-12-07';

const plus = (days: number, from = TODAY): string => {
  const d = new Date(`${from}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
async function as<T = any>(t: TestApp, cookie: string, method: Method, url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T };
}

async function displayCookie(t: TestApp): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

type Sent = { kind: string; title: string; body: string; url: string; memberIds?: string[]; dedupeKey?: string };
function stubNotify(t: TestApp) {
  const send = vi.fn(async (_input: Sent) => undefined);
  t.app.services.notify = { send: send as never };
  return send;
}

const setClock = (t: TestApp, iso: string) => {
  tripsClock(t.app).now = () => new Date(iso);
};

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  setClock(t, NOW);
});
afterEach(async () => {
  await t.close();
});

const addTrip = (input: Record<string, unknown>) => t.api<TripDetail>('POST', '/api/trips', input);
const addBooking = (tripId: string, input: Record<string, unknown>) => t.api<TripBooking>('POST', `/api/trips/${tripId}/bookings`, input);
const addDoc = (input: Record<string, unknown>) => t.api<TravelDocumentView>('POST', '/api/trips/documents', input);

/** A booked week in Portugal starting in 60 days. */
async function portugal(extra: Record<string, unknown> = {}): Promise<TripDetail> {
  const res = await addTrip({ name: 'Algarve', destination: 'Albufeira', country: 'Portugal', startDate: plus(60), endDate: plus(67), status: 'booked', ...extra });
  expect(res.status).toBe(200);
  return res.body;
}

/* ─────────────────────────────── Pure date maths ────────────────────────────── */

describe('date maths', () => {
  it('adds months, clamping to the end of shorter months', () => {
    expect(addMonths('2026-08-31', 6)).toBe('2027-02-28');
    expect(addMonths('2027-08-31', 6)).toBe('2028-02-29'); // leap year
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
    expect(addMonths('2027-03-31', -1)).toBe('2027-02-28');
    expect(addMonths('2027-06-15', -9)).toBe('2026-09-15');
    expect(addMonths('2026-12-31', 0)).toBe('2026-12-31');
  });

  it('adds years, landing 29 February on the 28th in an ordinary year', () => {
    expect(addYears('2016-07-15', 10)).toBe('2026-07-15');
    expect(addYears('2016-02-29', 10)).toBe('2026-02-28');
    expect(addYears('2016-02-29', 4)).toBe('2020-02-29');
  });

  it('counts days across month ends, leap days and clock changes', () => {
    expect(daysBetween('2026-12-07', '2026-12-07')).toBe(0);
    expect(daysBetween('2026-12-07', '2027-01-07')).toBe(31);
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2);
    expect(daysBetween('2027-03-27', '2027-03-29')).toBe(2); // clocks go forward on the 28th
    expect(daysBetween('2027-01-07', '2026-12-07')).toBe(-31);
  });

  it('only accepts real calendar days', () => {
    expect(isRealDate('2027-02-28')).toBe(true);
    expect(isRealDate('2027-02-30')).toBe(false);
    expect(isRealDate('2027-2-3')).toBe(false);
    expect(isRealDate(20270228)).toBe(false);
  });

  it('works out when online check-in opens by wall-clock time', () => {
    expect(hoursBefore('2027-07-24', '06:40', 24)).toEqual({ date: '2027-07-23', time: '06:40' });
    expect(hoursBefore('2027-03-01', '10:00', 48)).toEqual({ date: '2027-02-27', time: '10:00' });
    expect(hoursBefore('2027-07-24', '01:30', 2)).toEqual({ date: '2027-07-23', time: '23:30' });
  });
});

/* ───────────────────────────────── Passport rules ───────────────────────────── */

describe('country rules', () => {
  it('finds the rule set by name, alias and accent', () => {
    expect(ruleForCountry('Portugal').rule).toBe('schengen');
    expect(ruleForCountry('  spain ').rule).toBe('schengen');
    expect(ruleForCountry('Czech Republic').rule).toBe('schengen');
    expect(ruleForCountry('Türkiye')).toMatchObject({ rule: 'validity', country: 'Turkey', validity: { days: 150, from: 'arrival' } });
    expect(ruleForCountry('UAE').rule).toBe('six-months');
    expect(ruleForCountry('USA').rule).toBe('stay');
    expect(ruleForCountry('Scotland').rule).toBe('home');
    expect(ruleForCountry('Ireland').rule).toBe('cta');
  });

  it('knows common islands and regions by the country they are in, and the four UK nations as home', () => {
    const expected: Record<string, string> = {
      Tenerife: 'Spain',
      Lanzarote: 'Spain',
      Fuerteventura: 'Spain',
      'Gran Canaria': 'Spain',
      Majorca: 'Spain',
      Mallorca: 'Spain',
      Menorca: 'Spain',
      Ibiza: 'Spain',
      Crete: 'Greece',
      Corfu: 'Greece',
      Rhodes: 'Greece',
      Kos: 'Greece',
      Zante: 'Greece',
      Zakynthos: 'Greece',
      Santorini: 'Greece',
      Madeira: 'Portugal',
      Algarve: 'Portugal',
      Sardinia: 'Italy',
      Sicily: 'Italy',
      Corsica: 'France',
    };
    for (const [place, country] of Object.entries(expected)) {
      expect(ruleForCountry(place), place).toMatchObject({ known: true, country, rule: 'schengen' });
    }
    for (const home of ['N. Ireland', 'Northern Ireland', 'Scotland', 'Wales', 'England']) {
      expect(ruleForCountry(home), home).toMatchObject({ known: true, country: 'United Kingdom', rule: 'home' });
    }
    expect(ruleForCountry('Gibraltar')).toMatchObject({ known: true, country: 'Gibraltar', rule: 'stay' });
    expect(ruleForCountry('Gibraltar').adviceUrl).toBe('https://www.gov.uk/foreign-travel-advice/gibraltar/entry-requirements');
    for (const six of ['Thailand', 'Israel', 'Egypt']) expect(ruleForCountry(six).rule, six).toBe('six-months');
    expect(ruleForCountry('South Africa')).toMatchObject({ rule: 'validity', validity: { days: 30, from: 'departure' } });
    expect(ruleForCountry('South Africa').note).toMatch(/blank pages/);
    expect(ruleForCountry('New Zealand')).toMatchObject({ rule: 'validity', validity: { months: 3, from: 'departure' } });
  });

  it('does not guess a rule for a place it does not recognise, and has nothing with no country', () => {
    const unknown = ruleForCountry('Narnia');
    expect(unknown).toMatchObject({ rule: null, known: false, country: null, adviceUrl: 'https://www.gov.uk/foreign-travel-advice' });
    expect(unknown.summary).toBe('We couldn’t check this — see the official entry requirements. Homewick has no entry rules for “Narnia” — choose the country it is in.');
    expect(ruleForCountry('').rule).toBeNull();
  });

  it('never states a rule outside the UK, Ireland and Schengen as certain', () => {
    for (const c of countryList()) {
      if (c.rule === 'home' || c.rule === 'cta' || c.rule === 'schengen') continue;
      expect(ruleForCountry(c.name).summary, c.name).toMatch(/check the entry requirements on GOV\.UK before you book/);
    }
  });

  it('links to the gov.uk entry requirements for the country', () => {
    expect(ruleForCountry('France').adviceUrl).toBe('https://www.gov.uk/foreign-travel-advice/france/entry-requirements');
    expect(ruleForCountry('United States').adviceUrl).toBe('https://www.gov.uk/foreign-travel-advice/usa/entry-requirements');
    expect(ruleForCountry('United States').note).toMatch(/ESTA/);
  });

  it('lists the countries it knows A–Z', () => {
    const names = countryList().map((c) => c.name);
    expect(names).toContain('Portugal');
    expect([...names].sort((a, b) => a.localeCompare(b))).toEqual(names);
  });
});

describe('passport checks', () => {
  const trip = { startDate: '2027-07-24', endDate: '2027-08-07' };
  const uk = (issueDate: string | null, expiryDate: string | null) => ({ issuedBy: 'United Kingdom', issueDate, expiryDate });

  it('says so when there is no passport or no expiry date saved', () => {
    expect(checkPassport('schengen', null, trip, 'Sam')).toMatchObject({ level: 'missing', code: 'missing' });
    expect(checkPassport('stay', uk('2020-01-01', null), trip, 'Sam')).toMatchObject({ level: 'missing', code: 'no-expiry' });
  });

  it('flags a passport that runs out before you get home, under every rule', () => {
    for (const rule of ['schengen', 'six-months', 'stay'] as const) {
      expect(checkPassport(rule, uk('2017-08-01', '2027-08-06'), trip, 'Sam')).toMatchObject({ level: 'problem', code: 'expired-before-return' });
    }
    expect(checkPassport('stay', uk('2017-07-01', '2027-07-01'), trip, 'Sam').title).toBe('Sam’s passport runs out before you leave');
    expect(checkPassport('stay', uk('2017-08-01', '2027-08-01'), trip, 'Sam').title).toBe('Sam’s passport runs out before you get home');
  });

  it('Europe: needs three months after the day you leave — to the day', () => {
    // Leaving 7 August 2027, so it must run to 7 November 2027 or later.
    expect(checkPassport('schengen', uk('2018-01-10', '2027-11-06'), trip, 'Sam')).toMatchObject({ level: 'problem', code: 'three-months' });
    expect(checkPassport('schengen', uk('2018-01-10', '2027-11-07'), trip, 'Sam')).toMatchObject({ level: 'ok' });
  });

  it('Europe: three months after leaving on the 30 November lands on the last day of February', () => {
    const winter = { startDate: '2026-11-23', endDate: '2026-11-30' };
    expect(checkPassport('schengen', uk('2018-01-10', '2027-02-27'), winter, 'Sam')).toMatchObject({ code: 'three-months' });
    expect(checkPassport('schengen', uk('2018-01-10', '2027-02-28'), winter, 'Sam')).toMatchObject({ level: 'ok' });
  });

  it('Europe: must have been issued less than ten years before the day you arrive', () => {
    // Arriving 24 July 2027. Issued exactly ten years earlier is too old, even though it has not expired.
    expect(checkPassport('schengen', uk('2017-07-24', '2028-04-24'), trip, 'Sam')).toMatchObject({ level: 'problem', code: 'ten-years' });
    expect(checkPassport('schengen', uk('2017-07-23', '2028-04-23'), trip, 'Sam')).toMatchObject({ level: 'problem', code: 'ten-years' });
    expect(checkPassport('schengen', uk('2017-07-25', '2028-04-25'), trip, 'Sam')).toMatchObject({ level: 'ok' });
  });

  it('Europe: asks for the issue date when it is missing rather than guessing', () => {
    expect(checkPassport('schengen', uk(null, '2029-01-01'), trip, 'Sam')).toMatchObject({ level: 'check', code: 'no-issue-date' });
  });

  it('Europe: the UK-passport rules do not apply to an Irish or other EU passport', () => {
    const irish = { issuedBy: 'Ireland', issueDate: '2017-07-01', expiryDate: '2027-08-20' };
    expect(checkPassport('schengen', irish, trip, 'Niamh')).toMatchObject({ level: 'ok' });
    const french = { issuedBy: 'France', issueDate: null, expiryDate: '2027-08-07' };
    expect(checkPassport('schengen', french, trip, 'Luc')).toMatchObject({ level: 'ok' });
    // …but it still has to last the trip.
    expect(checkPassport('schengen', { ...irish, expiryDate: '2027-08-01' }, trip, 'Niamh')).toMatchObject({ level: 'problem', code: 'expired-before-return' });
  });

  it('six-month countries: a problem only under six months on arrival; a check when it is under six months on the way home', () => {
    // Arrive 24 July 2027: six months on arrival = 24 January 2028; on return (7 August) = 7 February 2028.
    expect(checkPassport('six-months', uk('2018-01-23', '2028-01-23'), trip, 'Sam')).toMatchObject({ level: 'problem', code: 'six-months' });
    expect(checkPassport('six-months', uk('2018-01-24', '2028-01-24'), trip, 'Sam')).toMatchObject({ level: 'check', code: 'six-months-return' });
    expect(checkPassport('six-months', uk('2018-02-06', '2028-02-06'), trip, 'Sam')).toMatchObject({ level: 'check', code: 'six-months-return' });
    expect(checkPassport('six-months', uk('2018-02-07', '2028-02-07'), trip, 'Sam', { country: 'Thailand' })).toMatchObject({ level: 'ok', code: 'usual-rule' });
    // An old issue date does not matter outside Europe.
    expect(checkPassport('six-months', uk('2010-01-01', '2028-06-01'), trip, 'Sam')).toMatchObject({ level: 'ok' });
  });

  it('other set periods: counted from arrival or from departure', () => {
    const turkey = { days: 150, from: 'arrival' as const };
    // 24 July 2027 + 150 days = 21 December 2027.
    expect(checkPassport('validity', uk('2018-01-01', '2027-12-20'), trip, 'Sam', { country: 'Turkey', validity: turkey })).toMatchObject({ level: 'problem', code: 'validity' });
    expect(checkPassport('validity', uk('2018-01-01', '2027-12-21'), trip, 'Sam', { country: 'Turkey', validity: turkey })).toMatchObject({ level: 'ok', code: 'usual-rule' });
    const southAfrica = { days: 30, from: 'departure' as const };
    // 7 August 2027 + 30 days = 6 September 2027.
    expect(checkPassport('validity', uk('2018-01-01', '2027-09-05'), trip, 'Sam', { country: 'South Africa', validity: southAfrica })).toMatchObject({ level: 'problem' });
    expect(checkPassport('validity', uk('2018-01-01', '2027-09-06'), trip, 'Sam', { country: 'South Africa', validity: southAfrica })).toMatchObject({ level: 'ok' });
  });

  it('never says a bare "looks fine" outside Schengen: only that it meets the usual rule, and to check GOV.UK', () => {
    for (const rule of ['six-months', 'stay'] as const) {
      const r = checkPassport(rule, uk('2020-01-01', '2030-01-01'), trip, 'Sam', { country: 'Thailand' });
      expect(r.level).toBe('ok');
      expect(r.title).toBe('Sam’s passport meets the usual rule Homewick knows for Thailand');
      expect(r.detail).toMatch(/Check the entry requirements on GOV\.UK before you book/);
      expect(r.title).not.toMatch(/looks fine/);
    }
  });

  it('a place Homewick does not recognise: never "fine", but still a problem if the passport runs out', () => {
    expect(checkPassport('unknown', uk('2016-09-01', '2030-01-01'), trip, 'Sam', { country: 'Tenerife' })).toMatchObject({
      level: 'check',
      code: 'unknown-country',
      title: 'Sam: we couldn’t check this — see the official entry requirements',
    });
    expect(checkPassport('unknown', uk('2016-09-01', '2027-08-01'), trip, 'Sam', { country: 'Narnia' })).toMatchObject({ level: 'problem', code: 'expired-before-return' });
    expect(checkPassport('unknown', null, trip, 'Sam', { country: 'Narnia' })).toMatchObject({ level: 'missing' });
  });

  it('countries that only need the passport to last the stay: no six-month rule is invented', () => {
    // Back on 7 August 2027: a passport running to that day meets the rule Homewick knows (and says to check GOV.UK).
    const r = checkPassport('stay', uk('2018-01-01', '2027-08-07'), trip, 'Sam', { country: 'United States' });
    expect(r).toMatchObject({ level: 'ok', code: 'usual-rule' });
    expect(`${r.title} ${r.detail}`).not.toMatch(/six months/i);
    expect(checkPassport('stay', uk('2018-01-01', '2028-02-07'), trip, 'Sam')).toMatchObject({ level: 'ok' });
  });

  it('words every warning as something to check, never as a certainty about entry', () => {
    const results = [
      checkPassport('schengen', uk('2018-01-10', '2027-11-06'), trip, 'Sam'),
      checkPassport('schengen', uk('2017-07-24', '2028-04-24'), trip, 'Sam'),
      checkPassport('six-months', uk('2018-02-06', '2028-02-06'), trip, 'Sam'),
      checkPassport('stay', uk('2018-01-01', '2027-09-01'), trip, 'Sam'),
    ];
    for (const r of results) expect(`${r.title} ${r.detail}`).toMatch(/check/i);
    // Plain words for what is wrong and what to do.
    expect(results[0].title).toBe('Sam’s passport runs out too soon for this trip');
    expect(results[0].detail).toMatch(/Renew it before you go/);
    expect(results[1].title).toBe('Sam’s passport is too old for this trip');
  });

  it('grades how long a document has left', () => {
    expect(documentStatus('passport', null, TODAY)).toEqual({ daysLeft: null, status: 'unknown' });
    expect(documentStatus('passport', plus(-1), TODAY)).toEqual({ daysLeft: -1, status: 'expired' });
    expect(documentStatus('passport', plus(200), TODAY).status).toBe('renew-soon');
    expect(documentStatus('passport', plus(400), TODAY).status).toBe('ok');
    expect(documentStatus('ghic', plus(200), TODAY).status).toBe('ok');
    expect(documentStatus('ghic', plus(30), TODAY).status).toBe('renew-soon');
  });
});

/* ──────────────────────────────────── Trips ─────────────────────────────────── */

describe('trips', () => {
  it('creates a trip with sensible defaults and a countdown', async () => {
    const res = await addTrip({ name: 'Algarve', country: 'Portugal', startDate: plus(23), endDate: plus(30) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Algarve', status: 'planned', phase: 'upcoming', daysUntil: 23, nights: 7, dayNumber: null, emoji: '🧳', memberIds: [], bookingCount: 0 });
    expect(res.body.travellerIds).toEqual([t.admin.id]);
    expect(res.body.itinerary).toHaveLength(8);
    expect(res.body.itinerary[0]).toMatchObject({ date: plus(23), dayNumber: 1, entries: [] });
  });

  it('treats a trip with no dates as an idea, and a single date as a day trip', async () => {
    const idea = await addTrip({ name: 'Somewhere warm' });
    expect(idea.body).toMatchObject({ status: 'idea', phase: 'idea', startDate: null, endDate: null, daysUntil: null, nights: null });
    const day = await addTrip({ name: 'Legoland', startDate: plus(10) });
    expect(day.body).toMatchObject({ startDate: plus(10), endDate: plus(10), nights: 0, phase: 'upcoming' });
  });

  it('validates names, dates, colours and people', async () => {
    expect((await addTrip({ name: '  ' })).status).toBe(400);
    expect((await addTrip({ name: 'X', startDate: '2027-02-30' })).status).toBe(400);
    expect((await addTrip({ name: 'X', startDate: plus(10), endDate: plus(9) })).status).toBe(400);
    expect((await addTrip({ name: 'X', endDate: plus(9) })).status).toBe(400);
    expect((await addTrip({ name: 'X', startDate: plus(1), endDate: plus(500) })).status).toBe(400);
    expect((await addTrip({ name: 'X', color: 'red' })).status).toBe(400);
    expect((await addTrip({ name: 'X', memberIds: ['nobody'] })).status).toBe(400);
    expect((await addTrip({ name: 'X', status: 'cancelled' })).status).toBe(400);
  });

  it('knows whether a trip is coming up, happening now or over', async () => {
    const now = await addTrip({ name: 'Now', startDate: plus(-2), endDate: plus(3) });
    expect(now.body).toMatchObject({ phase: 'now', daysUntil: 0, dayNumber: 3, nights: 5 });
    const lastDay = await addTrip({ name: 'Last day', startDate: plus(-5), endDate: TODAY });
    expect(lastDay.body).toMatchObject({ phase: 'now', dayNumber: 6 });
    const past = await addTrip({ name: 'Past', startDate: plus(-10), endDate: plus(-1) });
    expect(past.body).toMatchObject({ phase: 'past', daysUntil: null, dayNumber: null });
    const done = await addTrip({ name: 'Done early', startDate: plus(5), endDate: plus(6), status: 'done' });
    expect(done.body.phase).toBe('past');
    const maybe = await addTrip({ name: 'Maybe', startDate: plus(40), endDate: plus(47), status: 'idea' });
    expect(maybe.body).toMatchObject({ phase: 'idea', daysUntil: null });
  });

  it('uses the household date, not UTC, for the countdown', async () => {
    const trip = await addTrip({ name: 'Summer', startDate: '2027-07-24', endDate: '2027-07-31' });
    // 23:30 UTC on 30 June is already 1 July in London (BST).
    setClock(t, '2027-06-30T23:30:00.000Z');
    const view = await t.api<TripDetail>('GET', `/api/trips/${trip.body.id}`);
    expect(view.body.daysUntil).toBe(23);
  });

  it('lists now, then upcoming soonest first, then ideas, then past trips newest first', async () => {
    await addTrip({ name: 'Past old', startDate: plus(-100), endDate: plus(-95) });
    await addTrip({ name: 'Idea' });
    await addTrip({ name: 'Later', startDate: plus(90), endDate: plus(97) });
    await addTrip({ name: 'Past recent', startDate: plus(-20), endDate: plus(-15) });
    await addTrip({ name: 'Soon', startDate: plus(10), endDate: plus(12) });
    await addTrip({ name: 'Now', startDate: plus(-1), endDate: plus(1) });
    const list = await t.api<TripSummary[]>('GET', '/api/trips');
    expect(list.body.map((x) => x.name)).toEqual(['Now', 'Soon', 'Later', 'Idea', 'Past recent', 'Past old']);
  });

  it('edits a trip, keeps dates as a pair and clears them together', async () => {
    const trip = await portugal();
    const moved = await t.api<TripDetail>('PATCH', `/api/trips/${trip.id}`, { startDate: plus(70) });
    expect(moved.body).toMatchObject({ startDate: plus(70), endDate: plus(70) }); // the old end was before the new start
    const longer = await t.api<TripDetail>('PATCH', `/api/trips/${trip.id}`, { endDate: plus(80), name: 'Algarve again' });
    expect(longer.body).toMatchObject({ name: 'Algarve again', startDate: plus(70), endDate: plus(80), nights: 10 });
    expect((await t.api('PATCH', `/api/trips/${trip.id}`, { endDate: plus(60) })).status).toBe(400);
    const cleared = await t.api<TripDetail>('PATCH', `/api/trips/${trip.id}`, { startDate: null });
    expect(cleared.body).toMatchObject({ startDate: null, endDate: null, phase: 'idea' });
    expect((await t.api('PATCH', '/api/trips/nope', { name: 'x' })).status).toBe(404);
  });

  it('will not take a calendar link from the client: the server owns it', async () => {
    const trip = await portugal();
    expect((await t.api('PATCH', `/api/trips/${trip.id}`, { calendarEventId: 'evt123' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/trips/${trip.id}`, { calendarEventId: null })).status).toBe(400);
    expect((await addTrip({ name: 'X', calendarEventId: 'evt123' })).status).toBe(400);
    expect((await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.calendarEventId).toBeNull();
  });

  it('only lets grown-ups create, change or delete trips', async () => {
    const trip = await portugal();
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    expect((await as(t, child.cookie, 'POST', '/api/trips', { name: 'Disneyland' })).status).toBe(403);
    expect((await as(t, child.cookie, 'PATCH', `/api/trips/${trip.id}`, { name: 'Mine' })).status).toBe(403);
    expect((await as(t, child.cookie, 'DELETE', `/api/trips/${trip.id}`)).status).toBe(403);
    expect((await as(t, child.cookie, 'GET', `/api/trips/${trip.id}`)).status).toBe(200);
    const display = await displayCookie(t);
    expect((await as(t, display, 'GET', '/api/trips')).status).toBe(200);
    expect((await as(t, display, 'POST', '/api/trips', { name: 'Hack' })).status).toBe(403);
  });

  it('deletes a trip with everything on it, including booking files', async () => {
    const trip = await portugal();
    const booking = await addBooking(trip.id, { type: 'flight', cost: 400 });
    await t.api('POST', `/api/trips/${trip.id}/packing`, { name: 'Sun cream' });
    const removeFor = vi.fn(() => 1);
    t.app.services.attachments = { removeFor, count: () => 0 };
    expect((await t.api('DELETE', `/api/trips/${trip.id}`)).status).toBe(200);
    expect((await t.api('GET', `/api/trips/${trip.id}`)).status).toBe(404);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM trips_bookings').get()).toEqual({ n: 0 });
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM trips_packing').get()).toEqual({ n: 0 });
    // The files wait in Recently deleted with the trip, and go only when it is removed for good.
    expect(removeFor).not.toHaveBeenCalled();
    const deleted = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === trip.id)!;
    expect(deleted).toMatchObject({ module: 'trips', recordType: 'trips.trip', title: 'Algarve' });
    expect((await t.api('DELETE', `/api/trash/${deleted.id}`)).status).toBe(200);
    expect(removeFor).toHaveBeenCalledWith('trips.trip', trip.id);
    expect(removeFor).toHaveBeenCalledWith('trips.booking', booking.body.id);
  });

  it('publishes trips and agenda when a trip changes', async () => {
    const publish = vi.spyOn(t.app.bus, 'publish');
    await portugal();
    expect(publish).toHaveBeenCalledWith('trips');
    expect(publish).toHaveBeenCalledWith('agenda');
  });
});

/* ────────────────────────────── GET /api/trips/next ─────────────────────────── */

describe('next trip', () => {
  it('is empty when nothing is planned, and ignores ideas and past trips', async () => {
    await addTrip({ name: 'Idea' });
    await addTrip({ name: 'Maybe', startDate: plus(5), endDate: plus(8), status: 'idea' });
    await addTrip({ name: 'Past', startDate: plus(-10), endDate: plus(-5) });
    const next = await t.api<TripNextView>('GET', '/api/trips/next');
    expect(next.body).toEqual({ today: TODAY, trip: null, todayEntries: [] });
  });

  it('gives the soonest trip with countdown, payments, packing and passport warnings', async () => {
    await addTrip({ name: 'Later', startDate: plus(200), endDate: plus(207) });
    const trip = await portugal();
    await addBooking(trip.id, { type: 'accommodation', provider: 'Villa Sol', cost: 1200, paid: 300, balanceDueDate: plus(20), cancelBy: plus(10) });
    await t.api('POST', `/api/trips/${trip.id}/packing`, { name: 'Sun cream' });
    const item = await t.api<TripPackingItem>('POST', `/api/trips/${trip.id}/packing`, { name: 'Hat', memberId: t.admin.id });
    await t.api('PATCH', `/api/trips/${trip.id}/packing/${item.body.id}`, { packed: true });

    const next = await t.api<TripNextView>('GET', '/api/trips/next');
    expect(next.body.trip).toMatchObject({ id: trip.id, phase: 'upcoming', daysUntil: 60, bookingCount: 1 });
    expect(next.body.trip!.packing).toEqual({ total: 2, packed: 1, mine: { total: 1, packed: 1 } });
    expect(next.body.trip!.deadlines).toEqual([
      { kind: 'cancel', bookingId: expect.any(String), title: 'Villa Sol', amount: null, date: plus(10), daysLeft: 10 },
      { kind: 'balance', bookingId: expect.any(String), title: 'Villa Sol', amount: 900, date: plus(20), daysLeft: 20 },
    ]);
    expect(next.body.trip!.documentWarnings).toEqual([expect.objectContaining({ memberId: t.admin.id, level: 'missing', type: 'passport' })]);
    expect(next.body.trip!.budget).toEqual({ planned: 0, committed: 1200, spent: 0, remaining: -1200 });
    expect(next.body.todayEntries).toEqual([]);
  });

  it('prefers the trip happening now and gives today’s plan', async () => {
    await portugal();
    const now = await addTrip({ name: 'Lakes', country: 'England', startDate: plus(-1), endDate: plus(2) });
    await t.api('POST', `/api/trips/${now.body.id}/plan`, { date: TODAY, time: '10:00', title: 'Boat on Windermere' });
    await t.api('POST', `/api/trips/${now.body.id}/plan`, { date: plus(1), title: 'Walk up Catbells' });
    const next = await t.api<TripNextView>('GET', '/api/trips/next');
    expect(next.body.trip).toMatchObject({ id: now.body.id, phase: 'now', dayNumber: 2 });
    expect(next.body.todayEntries.map((e) => e.title)).toEqual(['Boat on Windermere']);
  });

  it('filters money and passport warnings for the viewer', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const trip = await portugal();
    await addBooking(trip.id, { type: 'flight', cost: 800, paid: 0, balanceDueDate: plus(5) });
    await addDoc({ memberId: t.admin.id, type: 'passport', issueDate: '2019-01-01', expiryDate: '2029-01-01' });

    const forChild = await as<TripNextView>(t, child.cookie, 'GET', '/api/trips/next');
    expect(forChild.body.trip).toMatchObject({ deadlines: [], budget: null });
    // Passport warnings are for adults: a child's Today keeps the countdown and packing only.
    expect(forChild.body.trip!.documentWarnings).toEqual([]);
    // The trip page itself is unchanged: a child still sees their own passport line there.
    const childList = await as<TripSummary[]>(t, child.cookie, 'GET', '/api/trips');
    expect(childList.body[0]!.documentWarnings.map((w) => w.memberId)).toEqual([child.member.id]);

    const forDisplay = await as<TripNextView>(t, await displayCookie(t), 'GET', '/api/trips/next');
    expect(forDisplay.body.trip).toMatchObject({ id: trip.id, daysUntil: 60, deadlines: [], documentWarnings: [], budget: null });
    expect(forDisplay.body.trip!.packing.mine).toBeNull();

    const forAdult = await t.api<TripNextView>('GET', '/api/trips/next');
    expect(forAdult.body.trip!.documentWarnings.map((w) => w.memberId)).toEqual([child.member.id]);
    expect(forAdult.body.trip!.deadlines).toHaveLength(1);
  });
});

/* ─────────────────────────────────── Bookings ───────────────────────────────── */

describe('bookings', () => {
  it('stores a flight with its type-specific details and names it when no title is given', async () => {
    const trip = await portugal();
    const res = await addBooking(trip.id, {
      type: 'flight',
      provider: 'easyJet',
      reference: 'K3XY7P',
      flightNumber: 'EZY8431',
      fromPlace: 'LGW',
      toPlace: 'Faro',
      startDate: plus(60),
      startTime: '06:40',
      endTime: '09:35',
      checkInOpensHours: 720,
      cost: 612.5,
      paid: 612.5,
      contactUrl: 'easyjet.com/manage',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: 'Flight to Faro', reference: 'K3XY7P', cost: 612.5, paid: 612.5, balance: 0, contactUrl: 'https://easyjet.com/manage', checkInOpensHours: 720 });
  });

  it('works out the balance, and never a negative one', async () => {
    const trip = await portugal();
    const villa = await addBooking(trip.id, { type: 'accommodation', provider: 'Villa Sol', cost: 1200, paid: 300.25 });
    expect(villa.body).toMatchObject({ title: 'Villa Sol', balance: 899.75 });
    const noCost = await addBooking(trip.id, { type: 'activity', title: 'Zoomarine' });
    expect(noCost.body).toMatchObject({ cost: null, paid: 0, balance: null });
    const paidOff = await t.api<TripBooking>('PATCH', `/api/trips/${trip.id}/bookings/${villa.body.id}`, { paid: 1200 });
    expect(paidOff.body.balance).toBe(0);
  });

  it('validates types, dates, times, money and links', async () => {
    const trip = await portugal();
    expect((await addBooking(trip.id, { type: 'spaceship' })).status).toBe(400);
    expect((await addBooking(trip.id, {})).status).toBe(400);
    expect((await addBooking(trip.id, { type: 'flight', startDate: plus(61), endDate: plus(60) })).status).toBe(400);
    expect((await addBooking(trip.id, { type: 'flight', endDate: plus(60) })).status).toBe(400);
    expect((await addBooking(trip.id, { type: 'flight', startTime: '25:00' })).status).toBe(400);
    expect((await addBooking(trip.id, { type: 'flight', cost: -5 })).status).toBe(400);
    expect((await addBooking(trip.id, { type: 'flight', cost: 100, paid: 150 })).status).toBe(400);
    expect((await addBooking(trip.id, { type: 'flight', contactUrl: 'javascript:alert(1)' })).status).toBe(400);
    expect((await addBooking(trip.id, { type: 'flight', memberIds: ['nobody'] })).status).toBe(400);
    expect((await addBooking('nope', { type: 'flight' })).status).toBe(404);
  });

  it('will not find a booking through the wrong trip', async () => {
    const a = await portugal();
    const b = await portugal({ name: 'Other' });
    const booking = await addBooking(a.id, { type: 'flight' });
    expect((await t.api('PATCH', `/api/trips/${b.id}/bookings/${booking.body.id}`, { provider: 'x' })).status).toBe(404);
    expect((await t.api('DELETE', `/api/trips/${b.id}/bookings/${booking.body.id}`)).status).toBe(404);
  });

  it('removes a booking and its files', async () => {
    const trip = await portugal();
    const booking = await addBooking(trip.id, { type: 'flight' });
    const removeFor = vi.fn(() => 2);
    t.app.services.attachments = { removeFor, count: () => 0 };
    expect((await t.api('DELETE', `/api/trips/${trip.id}/bookings/${booking.body.id}`)).status).toBe(200);
    expect((await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.bookings).toEqual([]);
    expect(removeFor).not.toHaveBeenCalled();
    const deleted = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === booking.body.id)!;
    expect((await t.api('DELETE', `/api/trash/${deleted.id}`)).status).toBe(200);
    expect(removeFor).toHaveBeenCalledWith('trips.booking', booking.body.id);
  });

  it('hides money from children, and references and contact details from the wall display', async () => {
    const trip = await portugal();
    await addBooking(trip.id, {
      type: 'accommodation',
      provider: 'Villa Sol',
      reference: 'VS-99812',
      cost: 1200,
      paid: 300,
      balanceDueDate: plus(20),
      cancelBy: plus(10),
      contactPhone: '+351 289 000 000',
      contactUrl: 'https://villasol.example/manage',
      notes: 'Key safe 4471',
    });
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const forChild = (await as<TripDetail>(t, child.cookie, 'GET', `/api/trips/${trip.id}`)).body;
    expect(forChild.bookings[0]).toMatchObject({ title: 'Villa Sol', reference: 'VS-99812', cost: null, paid: null, balance: null, balanceDueDate: null, cancelBy: null });
    expect(forChild.deadlines).toEqual([]);
    expect(forChild.budget).toBeNull();
    expect(withoutIdsOrTimes(JSON.stringify(forChild))).not.toContain('1200');

    const forDisplay = (await as<TripDetail>(t, await displayCookie(t), 'GET', `/api/trips/${trip.id}`)).body;
    expect(forDisplay.bookings[0]).toMatchObject({ title: 'Villa Sol', reference: '', contactPhone: '', contactUrl: '', notes: '', cost: null });
    expect(JSON.stringify(forDisplay)).not.toContain('VS-99812');
    expect(withoutIdsOrTimes(JSON.stringify(forDisplay))).not.toContain('4471');

    expect((await as(t, child.cookie, 'POST', `/api/trips/${trip.id}/bookings`, { type: 'flight' })).status).toBe(403);
  });
});

/* ────────────────────────────────── Itinerary ───────────────────────────────── */

describe('itinerary', () => {
  it('puts bookings on their days and sorts each day by time', async () => {
    const trip = await portugal();
    const start = plus(60);
    const end = plus(67);
    await addBooking(trip.id, { type: 'accommodation', provider: 'Villa Sol', startDate: start, startTime: '15:00', endDate: end, endTime: '10:00', place: 'Rua da Praia 4' });
    await addBooking(trip.id, { type: 'flight', flightNumber: 'EZY8431', fromPlace: 'LGW', toPlace: 'Faro', startDate: start, startTime: '06:40', endTime: '09:35' });
    await addBooking(trip.id, { type: 'car-hire', provider: 'Sixt', startDate: start, startTime: '10:30', endDate: end, endTime: '11:00' });
    await addBooking(trip.id, { type: 'insurance', provider: 'Aviva', startDate: start, endDate: end });
    await addBooking(trip.id, { type: 'activity', title: 'Zoomarine', startDate: plus(62) });
    await t.api('POST', `/api/trips/${trip.id}/plan`, { date: plus(62), time: '19:30', title: 'Dinner at O Marinheiro', place: 'Praia da Coelha' });

    const detail = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body;
    expect(detail.itinerary).toHaveLength(8);
    const day1 = detail.itinerary[0];
    expect(day1.dayNumber).toBe(1);
    expect(day1.entries.map((e) => [e.time, e.title])).toEqual([
      ['06:40', 'Flight to Faro'],
      ['10:30', 'Pick up: Sixt car hire'],
      ['15:00', 'Check in: Villa Sol'],
    ]);
    expect(day1.entries[0]).toMatchObject({ kind: 'depart', icon: '✈️', detail: 'EZY8431 · LGW → Faro · arrives 09:35', source: 'booking' });
    expect(day1.entries[2]).toMatchObject({ kind: 'check-in', place: 'Rua da Praia 4' });

    const day3 = detail.itinerary[2];
    // Timed things first, then the ones with no time.
    expect(day3.entries.map((e) => e.title)).toEqual(['Dinner at O Marinheiro', 'Zoomarine']);
    expect(day3.entries[0]).toMatchObject({ source: 'plan', kind: 'plan', place: 'Praia da Coelha' });

    const last = detail.itinerary[7];
    expect(last.entries.map((e) => [e.time, e.title])).toEqual([
      ['10:00', 'Check out: Villa Sol'],
      ['11:00', 'Return: Sixt car hire'],
    ]);
    // Insurance is not something that happens on a day.
    expect(JSON.stringify(detail.itinerary)).not.toContain('Aviva');
  });

  it('shows an overnight flight leaving on one day and arriving on the next', async () => {
    const trip = await addTrip({ name: 'Florida', country: 'USA', startDate: plus(100), endDate: plus(114) });
    await addBooking(trip.body.id, { type: 'flight', toPlace: 'London', fromPlace: 'MCO', startDate: plus(114), startTime: '19:10', endDate: plus(115), endTime: '08:05' });
    const days = (await t.api<TripDetail>('GET', `/api/trips/${trip.body.id}`)).body.itinerary;
    const after = days[days.length - 1];
    expect(after).toMatchObject({ date: plus(115), dayNumber: null });
    expect(after.entries[0]).toMatchObject({ kind: 'arrive', title: 'Arrive in London', time: '08:05' });
  });

  it('adds, edits and removes plan items (grown-ups only)', async () => {
    const trip = await portugal();
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    expect((await as(t, child.cookie, 'POST', `/api/trips/${trip.id}/plan`, { date: plus(61), title: 'Beach' })).status).toBe(403);
    expect((await t.api('POST', `/api/trips/${trip.id}/plan`, { date: plus(61) })).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/plan`, { date: 'tomorrow', title: 'Beach' })).status).toBe(400);
    const item = await t.api<TripPlanItem>('POST', `/api/trips/${trip.id}/plan`, { date: plus(61), title: 'Beach', url: 'https://example.com/beach' });
    expect(item.body).toMatchObject({ date: plus(61), time: null, title: 'Beach', url: 'https://example.com/beach' });
    const edited = await t.api<TripPlanItem>('PATCH', `/api/trips/${trip.id}/plan/${item.body.id}`, { time: '11:00', date: plus(62) });
    expect(edited.body).toMatchObject({ date: plus(62), time: '11:00' });
    expect((await t.api('DELETE', `/api/trips/${trip.id}/plan/${item.body.id}`)).status).toBe(200);
    expect((await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.planItems).toEqual([]);
  });
});

/* ──────────────────────────────── Activity ideas ────────────────────────────── */

describe('ideas', () => {
  it('lets children add ideas and heart them', async () => {
    const trip = await portugal();
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const idea = await as<TripIdea>(t, child.cookie, 'POST', `/api/trips/${trip.id}/ideas`, { title: 'Water park', url: 'slideandsplash.com' });
    expect(idea.status).toBe(200);
    expect(idea.body).toMatchObject({ title: 'Water park', cost: null, hearts: [child.member.id], createdBy: child.member.id, plannedDate: null });

    const hearted = await t.api<TripIdea>('POST', `/api/trips/${trip.id}/ideas/${idea.body.id}/heart`, {});
    expect(hearted.body.hearts).toEqual([child.member.id, t.admin.id]);
    const again = await t.api<TripIdea>('POST', `/api/trips/${trip.id}/ideas/${idea.body.id}/heart`, { on: true });
    expect(again.body.hearts).toHaveLength(2);
    const off = await t.api<TripIdea>('POST', `/api/trips/${trip.id}/ideas/${idea.body.id}/heart`, {});
    expect(off.body.hearts).toEqual([child.member.id]);
  });

  it('lets children change only their own ideas', async () => {
    const trip = await portugal();
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const mine = await as<TripIdea>(t, child.cookie, 'POST', `/api/trips/${trip.id}/ideas`, { title: 'Water park' });
    const theirs = await t.api<TripIdea>('POST', `/api/trips/${trip.id}/ideas`, { title: 'Wine tasting' });
    expect((await as(t, child.cookie, 'PATCH', `/api/trips/${trip.id}/ideas/${mine.body.id}`, { title: 'Big water park' })).status).toBe(200);
    expect((await as(t, child.cookie, 'PATCH', `/api/trips/${trip.id}/ideas/${theirs.body.id}`, { title: 'Boring' })).status).toBe(403);
    expect((await as(t, child.cookie, 'DELETE', `/api/trips/${trip.id}/ideas/${theirs.body.id}`)).status).toBe(403);
    expect((await as(t, child.cookie, 'DELETE', `/api/trips/${trip.id}/ideas/${mine.body.id}`)).status).toBe(200);
    // A grown-up can change any of them.
    expect((await t.api('PATCH', `/api/trips/${trip.id}/ideas/${theirs.body.id}`, { notes: 'Book ahead' })).status).toBe(200);
  });

  it('keeps a grown-up’s cost when a child saves their own idea with an empty one', async () => {
    const trip = await portugal();
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const mine = await as<TripIdea>(t, child.cookie, 'POST', `/api/trips/${trip.id}/ideas`, { title: 'Water park' });
    const url = `/api/trips/${trip.id}/ideas/${mine.body.id}`;
    await t.api('PATCH', url, { cost: 60 });
    expect((await as<TripIdea>(t, child.cookie, 'PATCH', url, { title: 'Big water park', cost: null })).status).toBe(200);
    expect((await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.ideas[0]).toMatchObject({ title: 'Big water park', cost: 60 });
    // A grown-up can still clear it.
    expect((await t.api<TripIdea>('PATCH', url, { cost: null })).body.cost).toBeNull();
  });

  it('holds only so many ideas on a trip, put back ones included', async () => {
    const trip = await portugal();
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const add = t.app.db.prepare("INSERT INTO trips_ideas (id, trip_id, title, url, cost, notes, hearts, created_by, created_at) VALUES (?, ?, 'Idea', '', NULL, '', '[]', NULL, ?)");
    for (let i = 0; i < 299; i++) add.run(`i${i}`, trip.id, NOW);
    const url = `/api/trips/${trip.id}/ideas`;
    const last = await as<TripIdea>(t, child.cookie, 'POST', url, { title: 'The last one' });
    expect(last.status).toBe(200);
    const more = await as(t, child.cookie, 'POST', url, { title: 'One too many' });
    expect(more.status).toBe(400);
    expect(more.body.message).toMatch(/all the ideas it can hold/);
    await as(t, child.cookie, 'DELETE', `${url}/${last.body.id}`);
    expect((await as(t, child.cookie, 'POST', url, { title: 'Another' })).status).toBe(200);
    const [deleted] = (await as<{ id: string }[]>(t, child.cookie, 'GET', '/api/trash')).body;
    expect((await as(t, child.cookie, 'POST', `/api/trash/${deleted!.id}/restore`)).status).toBe(400);
  });

  it('puts an idea on a day of the itinerary, moves it, and survives the idea being deleted', async () => {
    const trip = await portugal();
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const idea = await t.api<TripIdea>('POST', `/api/trips/${trip.id}/ideas`, { title: 'Boat trip to the caves', notes: 'Morning is calmer', url: 'https://example.com/caves' });
    expect((await as(t, child.cookie, 'POST', `/api/trips/${trip.id}/ideas/${idea.body.id}/promote`, { date: plus(63) })).status).toBe(403);

    const item = await t.api<TripPlanItem>('POST', `/api/trips/${trip.id}/ideas/${idea.body.id}/promote`, { date: plus(63), time: '09:30' });
    expect(item.body).toMatchObject({ date: plus(63), time: '09:30', title: 'Boat trip to the caves', notes: 'Morning is calmer', url: 'https://example.com/caves', ideaId: idea.body.id });
    let detail = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body;
    expect(detail.ideas[0]).toMatchObject({ plannedDate: plus(63), planItemId: item.body.id });
    expect(detail.itinerary[3].entries[0]).toMatchObject({ title: 'Boat trip to the caves', icon: '⭐' });

    // Promoting again moves it rather than adding a second copy.
    await t.api('POST', `/api/trips/${trip.id}/ideas/${idea.body.id}/promote`, { date: plus(64) });
    detail = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body;
    expect(detail.planItems).toHaveLength(1);
    expect(detail.planItems[0]).toMatchObject({ date: plus(64), time: '09:30' });

    await t.api('DELETE', `/api/trips/${trip.id}/ideas/${idea.body.id}`);
    detail = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body;
    expect(detail.ideas).toEqual([]);
    expect(detail.planItems[0]).toMatchObject({ title: 'Boat trip to the caves', ideaId: null });
  });

  it('refuses a wall display', async () => {
    const trip = await portugal();
    const idea = await t.api<TripIdea>('POST', `/api/trips/${trip.id}/ideas`, { title: 'Beach' });
    const display = await displayCookie(t);
    expect((await as(t, display, 'POST', `/api/trips/${trip.id}/ideas/${idea.body.id}/heart`, {})).status).toBe(403);
    expect((await as(t, display, 'POST', `/api/trips/${trip.id}/ideas`, { title: 'x' })).status).toBe(403);
  });
});

/* ─────────────────────────────────── Packing ────────────────────────────────── */

describe('packing', () => {
  it('holds only so many things on a trip’s lists, and copies a list whole or not at all', async () => {
    const trip = await portugal();
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const add = t.app.db.prepare("INSERT INTO trips_packing (id, trip_id, member_id, name, category, quantity, packed, packed_by, sort_order, created_by, created_at) VALUES (?, ?, NULL, ?, 'other', 1, 0, NULL, ?, NULL, ?)");
    for (let i = 0; i < 999; i++) add.run(`p${i}`, trip.id, `Thing ${i}`, i, NOW);
    const url = `/api/trips/${trip.id}/packing`;
    const count = () => (t.app.db.prepare('SELECT COUNT(*) AS n FROM trips_packing WHERE trip_id = ?').get(trip.id) as { n: number }).n;
    const copied = await t.api('POST', `${url}/apply`, { template: 'beach' });
    expect(copied.status).toBe(400);
    expect(count()).toBe(999);
    expect((await as(t, child.cookie, 'POST', url, { name: 'Teddy' })).status).toBe(200);
    const more = await as(t, child.cookie, 'POST', url, { name: 'Another teddy' });
    expect(more.status).toBe(400);
    expect(more.body.message).toMatch(/packing lists are full/);
    expect(count()).toBe(1000);
  });

  it('offers the built-in lists', async () => {
    const templates = (await t.api<TripPackingTemplate[]>('GET', '/api/trips/packing-templates')).body;
    expect(templates.map((x) => x.id)).toEqual(['beach', 'city', 'ski', 'camping', 'baby', 'uk-weekend']);
    for (const template of templates) {
      expect(template.items.length).toBeGreaterThan(8);
      const names = template.items.map((i) => `${i.scope}|${i.name.toLowerCase()}`);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it('starts from a template: per-person things for each traveller, shared things once, never twice', async () => {
    const partner = await t.addMember({ name: 'Jo', role: 'adult' });
    await t.addMember({ name: 'Gran', role: 'adult' }); // not going
    const trip = await portugal({ memberIds: [t.admin.id, partner.member.id] });
    const templates = (await t.api<TripPackingTemplate[]>('GET', '/api/trips/packing-templates')).body;
    const beach = templates.find((x) => x.id === 'beach')!;
    const each = beach.items.filter((i) => i.scope === 'each').length;
    const shared = beach.items.filter((i) => i.scope === 'shared').length;

    const first = await t.api<{ added: number }>('POST', `/api/trips/${trip.id}/packing/apply`, { template: 'beach' });
    expect(first.body.added).toBe(each * 2 + shared);
    const second = await t.api<{ added: number }>('POST', `/api/trips/${trip.id}/packing/apply`, { template: 'beach' });
    expect(second.body.added).toBe(0);

    const detail = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body;
    expect(detail.packing.total).toBe(each * 2 + shared);
    expect(detail.packing.packed).toBe(0);
    expect(detail.packing.mine).toEqual({ total: each, packed: 0 });
    expect(new Set(detail.packing.items.map((i) => i.memberId))).toEqual(new Set([t.admin.id, partner.member.id, null]));
    expect(detail.packing.items.find((i) => i.name === 'Passports')).toMatchObject({ memberId: null, category: 'documents' });

    expect((await t.api('POST', `/api/trips/${trip.id}/packing/apply`, { template: 'moon' })).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/packing/apply`, {})).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/packing/apply`, { template: 'beach', fromTripId: 'x' })).status).toBe(400);
  });

  it('copies the list from an earlier trip, unpacked', async () => {
    const old = await addTrip({ name: 'Last year', startDate: plus(-300), endDate: plus(-293) });
    const kept = await t.api<TripPackingItem>('POST', `/api/trips/${old.body.id}/packing`, { name: 'Snorkel', category: 'gear', quantity: 2 });
    await t.api('PATCH', `/api/trips/${old.body.id}/packing/${kept.body.id}`, { packed: true });
    await t.api('POST', `/api/trips/${old.body.id}/packing`, { name: 'Kindle', memberId: t.admin.id, category: 'tech' });

    const trip = await portugal();
    await t.api('POST', `/api/trips/${trip.id}/packing`, { name: 'snorkel' }); // already there, different case
    const copied = await t.api<{ added: number }>('POST', `/api/trips/${trip.id}/packing/apply`, { fromTripId: old.body.id });
    expect(copied.body.added).toBe(1);
    const items = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.packing.items;
    expect(items.find((i) => i.name === 'Kindle')).toMatchObject({ memberId: t.admin.id, category: 'tech', packed: false });
    expect((await t.api('POST', `/api/trips/${trip.id}/packing/apply`, { fromTripId: trip.id })).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/packing/apply`, { fromTripId: 'nope' })).status).toBe(404);
  });

  it('ticks things off and counts what is still to pack', async () => {
    const trip = await portugal();
    const a = await t.api<TripPackingItem>('POST', `/api/trips/${trip.id}/packing`, { name: 'Sun cream', category: 'toiletries' });
    await t.api('POST', `/api/trips/${trip.id}/packing`, { name: 'Passports', category: 'documents' });
    const ticked = await t.api<TripPackingItem>('PATCH', `/api/trips/${trip.id}/packing/${a.body.id}`, { packed: true });
    expect(ticked.body).toMatchObject({ packed: true, packedBy: t.admin.id });
    let summary = (await t.api<TripSummary[]>('GET', '/api/trips')).body[0];
    expect(summary.packing).toMatchObject({ total: 2, packed: 1 });
    const unticked = await t.api<TripPackingItem>('PATCH', `/api/trips/${trip.id}/packing/${a.body.id}`, { packed: false });
    expect(unticked.body).toMatchObject({ packed: false, packedBy: null });
    await t.api('DELETE', `/api/trips/${trip.id}/packing/${a.body.id}`);
    summary = (await t.api<TripSummary[]>('GET', '/api/trips')).body[0];
    expect(summary.packing).toMatchObject({ total: 1, packed: 0 });
  });

  it('lets children look after their own list and the shared one, but nobody else’s', async () => {
    const trip = await portugal();
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const tom = await t.addMember({ name: 'Tom', role: 'child' });
    const shared = await t.api<TripPackingItem>('POST', `/api/trips/${trip.id}/packing`, { name: 'Sun cream' });
    const toms = await t.api<TripPackingItem>('POST', `/api/trips/${trip.id}/packing`, { name: 'Teddy', memberId: tom.member.id });

    const own = await as<TripPackingItem>(t, mia.cookie, 'POST', `/api/trips/${trip.id}/packing`, { name: 'Goggles', memberId: mia.member.id });
    expect(own.status).toBe(200);
    expect((await as(t, mia.cookie, 'PATCH', `/api/trips/${trip.id}/packing/${own.body.id}`, { packed: true })).status).toBe(200);
    expect((await as(t, mia.cookie, 'PATCH', `/api/trips/${trip.id}/packing/${shared.body.id}`, { packed: true })).status).toBe(200);
    expect((await as(t, mia.cookie, 'POST', `/api/trips/${trip.id}/packing`, { name: 'Colouring book' })).status).toBe(200);

    expect((await as(t, mia.cookie, 'PATCH', `/api/trips/${trip.id}/packing/${toms.body.id}`, { packed: true })).status).toBe(403);
    expect((await as(t, mia.cookie, 'DELETE', `/api/trips/${trip.id}/packing/${toms.body.id}`)).status).toBe(403);
    expect((await as(t, mia.cookie, 'POST', `/api/trips/${trip.id}/packing`, { name: 'Frog', memberId: tom.member.id })).status).toBe(403);
    // Nor can she move her own thing onto his list.
    expect((await as(t, mia.cookie, 'PATCH', `/api/trips/${trip.id}/packing/${own.body.id}`, { memberId: tom.member.id })).status).toBe(403);

    // A template started by a child only fills their own list.
    const applied = await as<{ added: number }>(t, mia.cookie, 'POST', `/api/trips/${trip.id}/packing/apply`, { template: 'uk-weekend' });
    expect(applied.status).toBe(200);
    const items = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.packing.items;
    const added = items.filter((i) => i.createdBy === mia.member.id && i.name !== 'Goggles' && i.name !== 'Colouring book');
    expect(added.length).toBe(applied.body.added);
    expect(added.every((i) => i.memberId === mia.member.id)).toBe(true);
    expect((await as(t, mia.cookie, 'POST', `/api/trips/${trip.id}/packing/apply`, { template: 'beach', memberIds: [tom.member.id] })).status).toBe(403);

    // The wall display is read-only.
    expect((await as(t, await displayCookie(t), 'PATCH', `/api/trips/${trip.id}/packing/${shared.body.id}`, { packed: false })).status).toBe(403);
  });

  it('validates packing items', async () => {
    const trip = await portugal();
    expect((await t.api('POST', `/api/trips/${trip.id}/packing`, { name: '' })).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/packing`, { name: 'x', category: 'weapons' })).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/packing`, { name: 'x', quantity: 0 })).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/packing`, { name: 'x', memberId: 'nobody' })).status).toBe(400);
  });
});

/* ──────────────────────────── Passports and documents ───────────────────────── */

describe('travel documents', () => {
  it('lets grown-ups keep passports and other documents, with how long is left', async () => {
    const doc = await addDoc({ memberId: t.admin.id, type: 'passport', issueDate: '2019-03-01', expiryDate: plus(200) });
    expect(doc.status).toBe(200);
    expect(doc.body).toMatchObject({ type: 'passport', country: 'United Kingdom', daysLeft: 200, status: 'renew-soon' });
    const ghic = await addDoc({ memberId: t.admin.id, type: 'ghic', expiryDate: plus(900) });
    expect(ghic.body).toMatchObject({ status: 'ok', country: '' });
    const edited = await t.api<TravelDocumentView>('PATCH', `/api/trips/documents/${doc.body.id}`, { expiryDate: plus(-3) });
    expect(edited.body).toMatchObject({ status: 'expired', daysLeft: -3 });
    expect((await t.api('DELETE', `/api/trips/documents/${ghic.body.id}`)).status).toBe(200);
    expect((await t.api<TravelDocumentView[]>('GET', '/api/trips/documents')).body).toHaveLength(1);
  });

  it('validates documents', async () => {
    expect((await addDoc({ type: 'passport' })).status).toBe(400);
    expect((await addDoc({ memberId: 'nobody', type: 'passport' })).status).toBe(400);
    expect((await addDoc({ memberId: t.admin.id, type: 'library-card' })).status).toBe(400);
    expect((await addDoc({ memberId: t.admin.id, type: 'passport', expiryDate: '2030-13-01' })).status).toBe(400);
    expect((await addDoc({ memberId: t.admin.id, type: 'passport', issueDate: '2030-01-01', expiryDate: '2029-01-01' })).status).toBe(400);
    expect((await t.api('PATCH', '/api/trips/documents/nope', { notes: 'x' })).status).toBe(404);
  });

  it('is managed by grown-ups: children see only their own, displays see none', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    await addDoc({ memberId: t.admin.id, type: 'passport', expiryDate: plus(900) });
    const hers = await addDoc({ memberId: mia.member.id, type: 'passport', expiryDate: plus(700) });

    const forChild = await as<TravelDocumentView[]>(t, mia.cookie, 'GET', '/api/trips/documents');
    expect(forChild.body.map((d) => d.memberId)).toEqual([mia.member.id]);
    expect((await as(t, mia.cookie, 'POST', '/api/trips/documents', { memberId: mia.member.id, type: 'passport' })).status).toBe(403);
    expect((await as(t, mia.cookie, 'PATCH', `/api/trips/documents/${hers.body.id}`, { notes: 'x' })).status).toBe(403);
    expect((await as(t, mia.cookie, 'DELETE', `/api/trips/documents/${hers.body.id}`)).status).toBe(403);
    expect((await as<TravelDocumentView[]>(t, await displayCookie(t), 'GET', '/api/trips/documents')).body).toEqual([]);
  });

  it('checks every traveller’s passport against the trip', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const start = plus(60);
    const end = plus(67);
    const trip = await portugal();
    // Alex: fine. Jo: valid, but under three months after leaving. Mia: nothing saved.
    await addDoc({ memberId: t.admin.id, type: 'passport', issueDate: '2020-05-01', expiryDate: '2030-05-01' });
    await addDoc({ memberId: jo.member.id, type: 'passport', issueDate: addYears(start, -9), expiryDate: plus(30, end) });

    const detail = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body;
    expect(detail.documents.rule).toBe('schengen');
    expect(detail.documents.adviceUrl).toBe('https://www.gov.uk/foreign-travel-advice/portugal/entry-requirements');
    const byMember = Object.fromEntries(detail.documents.checks.map((c) => [c.memberId, c.level]));
    expect(byMember).toEqual({ [t.admin.id]: 'ok', [jo.member.id]: 'problem', [mia.member.id]: 'missing' });
    expect(detail.documentWarnings.map((w) => w.memberId).sort()).toEqual([jo.member.id, mia.member.id].sort());

    // Only the people going are checked.
    await t.api('PATCH', `/api/trips/${trip.id}`, { memberIds: [t.admin.id] });
    const solo = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body;
    expect(solo.documents.checks.map((c) => c.memberId)).toEqual([t.admin.id]);
    expect(solo.documentWarnings).toEqual([]);
  });

  it('uses the best passport when someone has two, and needs no passport at home', async () => {
    const trip = await portugal();
    await addDoc({ memberId: t.admin.id, type: 'passport', issueDate: '2015-01-01', expiryDate: plus(61) });
    await addDoc({ memberId: t.admin.id, type: 'passport', issueDate: '2024-01-01', expiryDate: '2034-01-01' });
    expect((await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.documents.checks[0]).toMatchObject({ level: 'ok', expiryDate: '2034-01-01' });

    const cornwall = await addTrip({ name: 'Cornwall', country: 'England', startDate: plus(20), endDate: plus(27) });
    expect(cornwall.body.documents).toMatchObject({ rule: 'home', checks: [] });
    const dublin = await addTrip({ name: 'Dublin', country: 'Ireland', startDate: plus(20), endDate: plus(22) });
    expect(dublin.body.documents.rule).toBe('cta');
    expect(dublin.body.documents.note).toMatch(/photo ID/);
    expect(dublin.body.documents.checks).toEqual([]);
    const undated = await addTrip({ name: 'Spain some time', country: 'Spain' });
    expect(undated.body.documents).toMatchObject({ rule: null, checks: [] });
  });

  it('mentions a GHIC, licence or visa that runs out mid-trip, as a gentle check', async () => {
    const trip = await portugal();
    await addDoc({ memberId: t.admin.id, type: 'passport', issueDate: '2024-01-01', expiryDate: '2034-01-01' });
    await addDoc({ memberId: t.admin.id, type: 'ghic', expiryDate: plus(62) });
    await addDoc({ memberId: t.admin.id, type: 'driving-licence', expiryDate: plus(62) });
    let checks = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.documents.checks;
    expect(checks.map((c) => [c.type, c.level])).toEqual([
      ['passport', 'ok'],
      ['ghic', 'check'],
    ]);
    // The licence only matters once there is a hire car.
    await addBooking(trip.id, { type: 'car-hire', provider: 'Sixt' });
    checks = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.documents.checks;
    expect(checks.map((c) => c.type)).toEqual(['passport', 'ghic', 'driving-licence']);

    const usa = await addTrip({ name: 'Florida', country: 'United States', startDate: plus(100), endDate: plus(114) });
    await addDoc({ memberId: t.admin.id, type: 'visa', label: 'ESTA', country: 'United States', expiryDate: plus(105) });
    const usaChecks = (await t.api<TripDetail>('GET', `/api/trips/${usa.body.id}`)).body.documents.checks;
    expect(usaChecks.find((c) => c.type === 'visa')).toMatchObject({ level: 'check', title: 'Alex’s ESTA runs out before you get home' });
  });

  it('knows a visa’s country by any of its names', async () => {
    const trip = await addTrip({ name: 'Florida', country: 'United States', startDate: plus(100), endDate: plus(114) });
    await addDoc({ memberId: t.admin.id, type: 'visa', label: 'ESTA', country: 'USA', expiryDate: plus(105) });
    await addDoc({ memberId: t.admin.id, type: 'visa', label: 'eVisa', country: 'India', expiryDate: plus(105) });
    const { checks } = (await t.api<TripDetail>('GET', `/api/trips/${trip.body.id}`)).body.documents;
    expect(checks.filter((c) => c.type === 'visa').map((c) => c.title)).toEqual(['Alex’s ESTA runs out before you get home']);
  });

  it('warns the grown-ups about a passport that would fail on a coming trip, without nagging', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const trip = await portugal();
    await addDoc({ memberId: t.admin.id, type: 'passport', issueDate: '2024-01-01', expiryDate: '2034-01-01' });
    await addDoc({ memberId: jo.member.id, type: 'passport', issueDate: '2024-01-01', expiryDate: '2034-01-01' });
    await addDoc({ memberId: mia.member.id, type: 'passport', issueDate: '2022-02-01', expiryDate: plus(65) });
    // An idea with dates and a far-off trip are left alone.
    await addTrip({ name: 'Maybe Spain', country: 'Spain', startDate: plus(80), endDate: plus(87), status: 'idea' });
    await addTrip({ name: 'Far off', country: 'Spain', startDate: plus(500), endDate: plus(507) });

    const send = stubNotify(t);
    expect(await sendDocumentWarnings(t.app)).toBe(1);
    const first = send.mock.calls[0][0];
    expect(first).toMatchObject({ kind: 'trip', title: '🛂 Mia’s passport runs out before you get home', url: `/trips/${trip.id}` });
    expect(first.body).toContain('Algarve');
    // Grown-ups only — never the child whose passport it is.
    expect([...first.memberIds!].sort()).toEqual([t.admin.id, jo.member.id].sort());
    expect(first.dedupeKey).toBe(`trips:document:${trip.id}:${mia.member.id}:passport:m2026-12`);

    // The key changes monthly while far off, then weekly in the last eight weeks.
    setClock(t, '2027-01-20T10:00:00.000Z');
    await sendDocumentWarnings(t.app);
    const days = daysBetween('2027-01-20', plus(60));
    expect(send.mock.calls[1][0].dedupeKey).toBe(`trips:document:${trip.id}:${mia.member.id}:passport:w${Math.floor(days / 7)}`);
  });

  it('says nothing when every passport is fine, or when there is no notifier', async () => {
    const trip = await portugal();
    await addDoc({ memberId: t.admin.id, type: 'passport', issueDate: '2024-01-01', expiryDate: '2034-01-01' });
    const send = stubNotify(t);
    expect(await sendDocumentWarnings(t.app)).toBe(0);
    expect(send).not.toHaveBeenCalled();
    t.app.services.notify = undefined;
    await t.api('PATCH', `/api/trips/${trip.id}`, { startDate: '2034-02-01', endDate: '2034-02-08' });
    expect(await sendDocumentWarnings(t.app)).toBe(0);
  });
});

/* ──────────────────────────────────── Budget ────────────────────────────────── */

describe('budget', () => {
  it('is for grown-ups only', async () => {
    const trip = await portugal();
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    for (const cookie of [child.cookie, display]) {
      expect((await as(t, cookie, 'GET', `/api/trips/${trip.id}/budget`)).status).toBe(403);
      expect((await as(t, cookie, 'PUT', `/api/trips/${trip.id}/budget`, { lines: [{ category: 'food', planned: 1 }] })).status).toBe(403);
      expect((await as(t, cookie, 'POST', `/api/trips/${trip.id}/spends`, { amount: 5 })).status).toBe(403);
    }
    const spend = await t.api<TripSpend>('POST', `/api/trips/${trip.id}/spends`, { amount: 5 });
    expect((await as(t, child.cookie, 'PATCH', `/api/trips/${trip.id}/spends/${spend.body.id}`, { amount: 1 })).status).toBe(403);
    expect((await as(t, child.cookie, 'DELETE', `/api/trips/${trip.id}/spends/${spend.body.id}`)).status).toBe(403);

    // Nor does any figure leak through the things children can read.
    await t.api('PUT', `/api/trips/${trip.id}/budget`, { lines: [{ category: 'spending', planned: 4321 }] });
    await addBooking(trip.id, { type: 'flight', cost: 987.65, paid: 100 });
    for (const url of ['/api/trips', '/api/trips/next', `/api/trips/${trip.id}`]) {
      for (const cookie of [child.cookie, display]) {
        const text = JSON.stringify((await as(t, cookie, 'GET', url)).body);
        expect(withoutIdsOrTimes(text)).not.toContain('4321');
        expect(text).not.toContain('987.65');
        expect(text).not.toContain('887.65');
      }
    }
    expect((await as(t, child.cookie, 'GET', '/api/costs')).status).toBe(403);
  });

  it('adds up what is planned, committed by bookings and spent, by category', async () => {
    const trip = await portugal();
    await t.api('PUT', `/api/trips/${trip.id}/budget`, {
      lines: [
        { category: 'travel', planned: 900 },
        { category: 'accommodation', planned: 1300 },
        { category: 'food', planned: 500 },
        { category: 'activities', planned: 300 },
        { category: 'spending', planned: 200 },
      ],
    });
    await addBooking(trip.id, { type: 'flight', cost: 612.4, paid: 612.4 });
    await addBooking(trip.id, { type: 'car-hire', cost: 180, paid: 0 });
    await addBooking(trip.id, { type: 'accommodation', cost: 1200, paid: 300 });
    await addBooking(trip.id, { type: 'activity', cost: 96 });
    await addBooking(trip.id, { type: 'insurance', cost: 45.5, paid: 45.5 });
    await t.api('POST', `/api/trips/${trip.id}/spends`, { amount: 42.3, category: 'food', note: 'Lunch' });
    await t.api('POST', `/api/trips/${trip.id}/spends`, { amount: 18.2, category: 'food' });
    await t.api('POST', `/api/trips/${trip.id}/spends`, { amount: 12 });

    const budget = (await t.api<TripBudgetView>('GET', `/api/trips/${trip.id}/budget`)).body;
    expect(budget.lines.map((l) => l.category)).toEqual(['travel', 'accommodation', 'food', 'activities', 'spending', 'other']);
    const line = Object.fromEntries(budget.lines.map((l) => [l.category, l]));
    expect(line.travel).toEqual({ category: 'travel', planned: 900, committed: 792.4, spent: 0, remaining: 107.6 });
    expect(line.accommodation).toMatchObject({ committed: 1200, remaining: 100 });
    expect(line.food).toMatchObject({ planned: 500, committed: 0, spent: 60.5, remaining: 439.5 });
    expect(line.activities).toMatchObject({ committed: 96, remaining: 204 });
    expect(line.spending).toMatchObject({ spent: 12, remaining: 188 });
    expect(line.other).toMatchObject({ planned: 0, committed: 45.5, remaining: -45.5 });
    expect(budget.totals).toEqual({ planned: 3200, committed: 2133.9, spent: 72.5, remaining: 993.6 });
    expect(budget.bookingsPaid).toBe(957.9);
    expect(budget.bookingsOwed).toBe(1176); // 180 + 900 + 96
    // Before the trip: the whole eight days are still to come.
    expect(budget.daysLeft).toBe(8);
    expect(budget.perDay).toBe(124.2);
    expect(budget.spentPerDay).toBeNull();

    // The same totals ride along on the trip itself, for grown-ups.
    expect((await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.budget).toEqual(budget.totals);
  });

  it('keeps categories that were not sent, and rejects nonsense', async () => {
    const trip = await portugal();
    await t.api('PUT', `/api/trips/${trip.id}/budget`, { lines: [{ category: 'food', planned: 500 }] });
    const after = await t.api<TripBudgetView>('PUT', `/api/trips/${trip.id}/budget`, { lines: [{ category: 'travel', planned: 100 }] });
    expect(after.body.totals.planned).toBe(600);
    expect((await t.api('PUT', `/api/trips/${trip.id}/budget`, { lines: [{ category: 'bribes', planned: 5 }] })).status).toBe(400);
    expect((await t.api('PUT', `/api/trips/${trip.id}/budget`, { lines: [{ category: 'food', planned: -5 }] })).status).toBe(400);
    expect((await t.api('PUT', `/api/trips/${trip.id}/budget`, { currency: 'euros' })).status).toBe(400);
    expect((await t.api('PUT', `/api/trips/${trip.id}/budget`, { rate: 0 })).status).toBe(400);
  });

  it('works out per-day figures while away and afterwards', async () => {
    const trip = await addTrip({ name: 'Away now', startDate: plus(-2), endDate: plus(3) }); // day 3 of 6
    await t.api('PUT', `/api/trips/${trip.body.id}/budget`, { lines: [{ category: 'spending', planned: 600 }] });
    await t.api('POST', `/api/trips/${trip.body.id}/spends`, { amount: 90, date: plus(-2) });
    await t.api('POST', `/api/trips/${trip.body.id}/spends`, { amount: 60, date: plus(-1) });
    let budget = (await t.api<TripBudgetView>('GET', `/api/trips/${trip.body.id}/budget`)).body;
    expect(budget).toMatchObject({ daysLeft: 4, perDay: 112.5, spentPerDay: 50 }); // (600 − 150) ÷ 4 ; 150 ÷ 3
    expect(budget.spends.map((s) => s.amount)).toEqual([60, 90]); // newest first

    setClock(t, new Date(`${plus(10)}T10:00:00Z`).toISOString());
    budget = (await t.api<TripBudgetView>('GET', `/api/trips/${trip.body.id}/budget`)).body;
    expect(budget).toMatchObject({ daysLeft: 0, perDay: null, spentPerDay: 25 }); // 150 ÷ 6

    const undated = await addTrip({ name: 'Some time' });
    const none = (await t.api<TripBudgetView>('GET', `/api/trips/${undated.body.id}/budget`)).body;
    expect(none).toMatchObject({ daysLeft: null, perDay: null, spentPerDay: null });
  });

  it('logs spending in the local currency at a typed-in rate, and remembers the rate', async () => {
    const trip = await portugal();
    const euro = await t.api<TripSpend>('POST', `/api/trips/${trip.id}/spends`, { foreignAmount: 58.5, foreignCurrency: 'eur', rate: 1.17, category: 'food', note: 'Dinner' });
    expect(euro.status).toBe(200);
    expect(euro.body).toMatchObject({ amount: 50, foreignAmount: 58.5, foreignCurrency: 'EUR', rate: 1.17, paidBy: t.admin.id, date: TODAY });

    const budget = (await t.api<TripBudgetView>('GET', `/api/trips/${trip.id}/budget`)).body;
    expect(budget).toMatchObject({ currency: 'EUR', rate: 1.17 });

    // Next time only the amount is needed.
    const again = await t.api<TripSpend>('POST', `/api/trips/${trip.id}/spends`, { foreignAmount: 11.7 });
    expect(again.body).toMatchObject({ amount: 10, foreignCurrency: 'EUR', rate: 1.17 });

    // Changing the local amount or the rate re-works the pounds; typing pounds wins.
    const edited = await t.api<TripSpend>('PATCH', `/api/trips/${trip.id}/spends/${euro.body.id}`, { foreignAmount: 117 });
    expect(edited.body.amount).toBe(100);
    const rerated = await t.api<TripSpend>('PATCH', `/api/trips/${trip.id}/spends/${euro.body.id}`, { rate: 1.3 });
    expect(rerated.body.amount).toBe(90);
    const typed = await t.api<TripSpend>('PATCH', `/api/trips/${trip.id}/spends/${euro.body.id}`, { amount: 95, note: 'Dinner and drinks' });
    expect(typed.body).toMatchObject({ amount: 95, foreignAmount: 117, note: 'Dinner and drinks' });
    const plain = await t.api<TripSpend>('PATCH', `/api/trips/${trip.id}/spends/${euro.body.id}`, { foreignAmount: null });
    expect(plain.body).toMatchObject({ amount: 95, foreignAmount: null, foreignCurrency: null, rate: null });
  });

  it('validates spends', async () => {
    const trip = await portugal();
    expect((await t.api('POST', `/api/trips/${trip.id}/spends`, {})).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/spends`, { amount: 0 })).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/spends`, { amount: -4 })).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/spends`, { foreignAmount: 20 })).status).toBe(400); // no rate known yet
    expect((await t.api('POST', `/api/trips/${trip.id}/spends`, { foreignAmount: 20, rate: 0 })).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/spends`, { amount: 5, category: 'bribes' })).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/spends`, { amount: 5, paidBy: 'nobody' })).status).toBe(400);
    expect((await t.api('POST', `/api/trips/${trip.id}/spends`, { amount: 5, date: '2027-02-31' })).status).toBe(400);
    const ok = await t.api<TripSpend>('POST', `/api/trips/${trip.id}/spends`, { amount: 5, paidBy: null });
    expect(ok.body.paidBy).toBeNull();
    expect((await t.api('DELETE', `/api/trips/${trip.id}/spends/${ok.body.id}`)).status).toBe(200);
    expect((await t.api('DELETE', `/api/trips/${trip.id}/spends/${ok.body.id}`)).status).toBe(404);
  });
});

/* ───────────────────────── Household registry: agenda & costs ───────────────── */

describe('agenda', () => {
  const agendaFor = async (cookie: string, from = TODAY, to = plus(400)) => (await as<AgendaItem[]>(t, cookie, 'GET', `/api/agenda?from=${from}&to=${to}`)).body.filter((i) => i.module === 'trips');

  it('reports the trip itself, for everyone, with reminders at 30, 7 and 1 days', async () => {
    const trip = await portugal();
    const items = await agendaFor(t.cookie);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: `trip-${trip.id}`,
      date: plus(60),
      endDate: plus(67),
      title: 'Algarve',
      url: `/trips/${trip.id}`,
      adultOnly: false,
      remindDaysBefore: [30, 7, 1],
      notifyKind: 'trip',
    });
    expect(items[0].detail).toBe('Albufeira, Portugal · 7 nights · Check passports, payments still to make and travel insurance');
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    expect(await agendaFor(child.cookie)).toHaveLength(1);
  });

  it('nudges about packing as the trip gets close', async () => {
    const trip = await addTrip({ name: 'Lakes', destination: 'Keswick', startDate: plus(6), endDate: plus(8) });
    expect((await agendaFor(t.cookie))[0].detail).toBe('Keswick · 2 nights · Time to start a packing list');
    const item = await t.api<TripPackingItem>('POST', `/api/trips/${trip.body.id}/packing`, { name: 'Boots' });
    await t.api('POST', `/api/trips/${trip.body.id}/packing`, { name: 'Map' });
    expect((await agendaFor(t.cookie))[0].detail).toBe('Keswick · 2 nights · Time to pack: 2 things still to go');
    setClock(t, new Date(`${plus(5)}T10:00:00Z`).toISOString());
    await t.api('PATCH', `/api/trips/${trip.body.id}/packing/${item.body.id}`, { packed: true });
    expect((await agendaFor(t.cookie, plus(5)))[0].detail).toBe('Keswick · 2 nights · 1 still to pack — and check in online if you can');
  });

  it('leaves ideas and undated trips off the agenda', async () => {
    await addTrip({ name: 'Somewhere' });
    await addTrip({ name: 'Maybe', startDate: plus(30), endDate: plus(35), status: 'idea' });
    expect(await agendaFor(t.cookie)).toEqual([]);
  });

  it('reports balances due and cancellation deadlines to grown-ups only, with reminders at 14, 3 and 0 days', async () => {
    const trip = await portugal();
    const villa = await addBooking(trip.id, { type: 'accommodation', provider: 'Villa Sol', cost: 1200, paid: 300, balanceDueDate: plus(20), cancelBy: plus(10) });
    const items = await agendaFor(t.cookie);
    const balance = items.find((i) => i.id === `balance-${villa.body.id}`)!;
    expect(balance).toMatchObject({ date: plus(20), title: 'Pay the balance: Villa Sol', detail: '£900 still to pay · Algarve', adultOnly: true, remindDaysBefore: [14, 3, 0], url: `/trips/${trip.id}/bookings` });
    const cancel = items.find((i) => i.id === `cancel-${villa.body.id}`)!;
    expect(cancel).toMatchObject({ date: plus(10), title: 'Last day to cancel: Villa Sol', adultOnly: true, remindDaysBefore: [14, 3, 0] });

    const child = await t.addMember({ name: 'Mia', role: 'child' });
    expect((await agendaFor(child.cookie)).map((i) => i.id)).toEqual([`trip-${trip.id}`]);
    expect((await agendaFor(await displayCookie(t))).map((i) => i.id)).toEqual([`trip-${trip.id}`]);

    // Once it is paid off the balance reminder goes; the cancellation date stays.
    await t.api('PATCH', `/api/trips/${trip.id}/bookings/${villa.body.id}`, { paid: 1200 });
    const after = (await agendaFor(t.cookie)).map((i) => i.id);
    expect(after).not.toContain(`balance-${villa.body.id}`);
    expect(after).toContain(`cancel-${villa.body.id}`);
  });

  it('reports when online check-in opens for a flight', async () => {
    const trip = await portugal();
    const flight = await addBooking(trip.id, { type: 'flight', toPlace: 'Faro', flightNumber: 'EZY8431', reference: 'K3XY7P', startDate: plus(60), startTime: '06:40', checkInOpensHours: 48 });
    const noTime = await addBooking(trip.id, { type: 'flight', toPlace: 'Gatwick', startDate: plus(67), checkInOpensHours: 48 });
    const items = await agendaFor(t.cookie);
    expect(items.find((i) => i.id === `checkin-${flight.body.id}`)).toMatchObject({
      date: plus(58),
      time: '06:40',
      title: 'Online check-in opens: Flight to Faro',
      detail: 'Opens 06:40 local time at the airport · EZY8431 · Ref K3XY7P · Algarve',
      adultOnly: true,
      remindDaysBefore: [0],
    });
    expect(items.find((i) => i.id === `checkin-${noTime.body.id}`)).toBeUndefined();
  });

  it('nudges about a passport nine, six and three months before it expires, and on the day', async () => {
    const doc = await addDoc({ memberId: t.admin.id, type: 'passport', expiryDate: '2027-11-30' });
    const items = await agendaFor(t.cookie, TODAY, '2027-12-31');
    expect(items.map((i) => [i.id, i.date, i.remindDaysBefore])).toEqual([
      [`passport-${doc.body.id}-9m`, '2027-02-28', [0]],
      [`passport-${doc.body.id}-6m`, '2027-05-30', [0]],
      [`passport-${doc.body.id}-3m`, '2027-08-30', [0]],
      [`document-${doc.body.id}-expiry`, '2027-11-30', [30, 0]],
    ]);
    expect(items[0]).toMatchObject({ title: 'Alex’s passport expires in 9 months', adultOnly: true, url: '/trips/documents', icon: '🛂' });
    expect(items[0].detail).toContain('30 November 2027');
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    expect(await agendaFor(child.cookie, TODAY, '2027-12-31')).toEqual([]);

    const ghic = await addDoc({ memberId: t.admin.id, type: 'ghic', expiryDate: '2027-06-01' });
    const more = await agendaFor(t.cookie, '2027-06-01', '2027-06-01');
    expect(more).toEqual([expect.objectContaining({ id: `document-${ghic.body.id}-expiry`, title: 'Alex’s GHIC expires', remindDaysBefore: [60, 14] })]);
  });

  it('sends the reminders through core on the right days, to the right people', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const trip = await portugal({ startDate: plus(30), endDate: plus(37) });
    await addBooking(trip.id, { type: 'accommodation', provider: 'Villa Sol', cost: 1200, paid: 300, balanceDueDate: plus(14) });
    await addDoc({ memberId: mia.member.id, type: 'passport', expiryDate: addMonths(TODAY, 9) });

    const send = stubNotify(t);
    const sent = await t.app.registry.sendDueReminders(new Date(NOW));
    expect(sent).toBeGreaterThanOrEqual(3);
    const mine = send.mock.calls.map((c) => c[0]).filter((n) => n.kind === 'trip');
    const byTitle = Object.fromEntries(mine.map((n) => [n.title, n]));

    const start = byTitle['🧳 Algarve'];
    expect([...start.memberIds!].sort()).toEqual([t.admin.id, jo.member.id, mia.member.id].sort());
    const balance = byTitle['💷 Pay the balance: Villa Sol'];
    expect(balance.body).toBe('In 2 weeks · £900 still to pay · Algarve');
    expect([...balance.memberIds!].sort()).toEqual([t.admin.id, jo.member.id].sort());
    const passport = byTitle['🛂 Mia’s passport expires in 9 months'];
    expect([...passport.memberIds!].sort()).toEqual([t.admin.id, jo.member.id].sort());
  });
});

describe('costs', () => {
  it('reports unpaid balances as one-off holiday costs due on the balance date', async () => {
    const trip = await portugal();
    const villa = await addBooking(trip.id, { type: 'accommodation', provider: 'Villa Sol', cost: 1200, paid: 300, balanceDueDate: plus(20) });
    const car = await addBooking(trip.id, { type: 'car-hire', provider: 'Sixt', cost: 180, startDate: plus(60) });
    await addBooking(trip.id, { type: 'flight', cost: 600, paid: 600 });
    await addBooking(trip.id, { type: 'activity', title: 'No price yet' });

    const costs = (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'trips');
    expect(costs).toEqual([
      {
        id: `booking-${villa.body.id}`,
        module: 'trips',
        label: 'Algarve: Villa Sol balance',
        category: 'holidays',
        amount: 900,
        frequency: 'one-off',
        nextDue: plus(20),
        endsOn: null,
        url: `/trips/${trip.id}/bookings`,
        estimated: false,
        kind: 'committed',
        subject: null,
        partOf: null,
      },
      // No balance date: pay on the day it starts.
      expect.objectContaining({ id: `booking-${car.body.id}`, amount: 180, nextDue: plus(60), kind: 'committed', subject: null }),
    ]);
  });

  it('drops balances on trips that are over', async () => {
    const past = await addTrip({ name: 'Past', startDate: plus(-10), endDate: plus(-3) });
    await addBooking(past.body.id, { type: 'accommodation', cost: 500, paid: 100 });
    const done = await addTrip({ name: 'Done', startDate: plus(5), endDate: plus(6), status: 'done' });
    await addBooking(done.body.id, { type: 'accommodation', cost: 500, paid: 100 });
    expect((await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'trips')).toEqual([]);
  });
});

/* ───────────────────────── Fix pass after the independent review ───────────────────────── */

const agendaOf = async (cookie: string, from = TODAY, to = plus(400)) =>
  (await as<AgendaItem[]>(t, cookie, 'GET', `/api/agenda?from=${from}&to=${to}`)).body.filter((i) => i.module === 'trips');

const BOUNDARY = 'TRIPSBOUNDARY';
async function upload(cookie: string, ownerType: string, ownerId: string, name = 'confirmation.pdf') {
  const payload = Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="ownerType"\r\n\r\n${ownerType}\r\n`),
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="ownerId"\r\n\r\n${ownerId}\r\n`),
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/pdf\r\n\r\n`),
    Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF Total price GBP 1234.56'),
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
  const res = await t.app.inject({ method: 'POST', url: '/api/attachments', headers: { cookie, 'content-type': `multipart/form-data; boundary=${BOUNDARY}` }, payload });
  let body: any;
  try {
    body = res.json();
  } catch {
    body = res.body;
  }
  return { status: res.statusCode, body };
}

describe('files on trips (the real attachments module)', () => {
  it('keeps booking confirmations from children entirely, and lets them look at but not change other trip files', async () => {
    const trip = await portugal();
    const villa = await addBooking(trip.id, { type: 'accommodation', provider: 'Villa Sol', cost: 1234.56 });
    const child = await t.addMember({ name: 'Mia', role: 'child' });

    const confirmation = await upload(t.cookie, 'trips.booking', villa.body.id);
    expect(confirmation.status).toBe(200);
    const fileId = confirmation.body[0].id as string;
    // A child gets either a refusal or an empty list: never the confirmation (files are not shared with children by default).
    const childList = await as<unknown[]>(t, child.cookie, 'GET', `/api/attachments?ownerType=trips.booking&ownerId=${villa.body.id}`);
    expect(childList.status === 403 || (childList.status === 200 && childList.body.length === 0)).toBe(true);
    expect((await as(t, child.cookie, 'GET', `/api/attachments/${fileId}/file`)).status).toBe(403);
    expect((await upload(child.cookie, 'trips.booking', villa.body.id, 'mine.pdf')).status).toBe(403);
    expect((await as(t, child.cookie, 'PATCH', `/api/attachments/${fileId}`, { name: 'x.pdf' })).status).toBe(403);
    expect((await as(t, child.cookie, 'DELETE', `/api/attachments/${fileId}`)).status).toBe(403);

    // Another kind of trip file: readable by a child, but only grown-ups change it.
    const map = await upload(t.cookie, 'trips.trip', trip.id, 'map.pdf');
    expect(map.status).toBe(200);
    const mapId = map.body[0].id as string;
    const listed = await as<unknown[]>(t, child.cookie, 'GET', `/api/attachments?ownerType=trips.trip&ownerId=${trip.id}`);
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(1);
    expect((await as(t, child.cookie, 'GET', `/api/attachments/${mapId}/file`)).status).toBe(200);
    expect((await upload(child.cookie, 'trips.trip', trip.id, 'mine.pdf')).status).toBe(403);
    expect((await as(t, child.cookie, 'PATCH', `/api/attachments/${mapId}`, { name: 'x.pdf' })).status).toBe(403);
    expect((await as(t, child.cookie, 'DELETE', `/api/attachments/${mapId}`)).status).toBe(403);
  });
});

describe('what a wall display and a child see', () => {
  it('blanks trip notes, plan notes and links, and idea notes, links and costs on the wall display', async () => {
    const trip = await addTrip({ name: 'Algarve', country: 'Portugal', startDate: TODAY, endDate: plus(6), status: 'booked', notes: 'key safe code 4417' });
    await t.api('POST', `/api/trips/${trip.body.id}/plan`, { date: TODAY, title: 'Boat trip', notes: 'PLANNOTE', url: 'boats.example' });
    await t.api('POST', `/api/trips/${trip.body.id}/ideas`, { title: 'Water park', cost: 155.55, notes: 'IDEANOTE', url: 'splash.example' });
    const display = await displayCookie(t);

    const seen = await as<TripDetail>(t, display, 'GET', `/api/trips/${trip.body.id}`);
    expect(seen.status).toBe(200);
    expect(seen.body.notes).toBe('');
    expect(seen.body.planItems[0]).toMatchObject({ title: 'Boat trip', notes: '', url: '' });
    const planEntry = seen.body.itinerary.flatMap((d) => d.entries).find((e) => e.source === 'plan')!;
    expect(planEntry).toMatchObject({ notes: '', url: null });
    expect(seen.body.ideas[0]).toMatchObject({ title: 'Water park', notes: '', url: '', cost: null });
    const text = JSON.stringify(seen.body) + JSON.stringify((await as(t, display, 'GET', '/api/trips')).body) + JSON.stringify((await as(t, display, 'GET', '/api/trips/next')).body);
    for (const secret of ['4417', 'PLANNOTE', 'boats.example', 'IDEANOTE', 'splash.example', '155.55']) expect(withoutIdsOrTimes(text)).not.toContain(secret);

    // Grown-ups still see everything.
    const adult = (await t.api<TripDetail>('GET', `/api/trips/${trip.body.id}`)).body;
    expect(adult.notes).toBe('key safe code 4417');
    expect(adult.planItems[0]).toMatchObject({ notes: 'PLANNOTE', url: 'https://boats.example/' });
    expect(adult.ideas[0]).toMatchObject({ notes: 'IDEANOTE', cost: 155.55 });
  });

  it('never shows a child an idea’s rough cost, and will not let a child set one', async () => {
    const trip = await portugal();
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    // A price that cannot turn up by chance in an id or a timestamp (a plain "80" once matched "08:17:33.280Z").
    const priced = await t.api<TripIdea>('POST', `/api/trips/${trip.id}/ideas`, { title: 'Wine tour', cost: 79.37 });
    const detail = await as<TripDetail>(t, child.cookie, 'GET', `/api/trips/${trip.id}`);
    expect(detail.body.ideas.find((i) => i.id === priced.body.id)!.cost).toBeNull();
    expect(JSON.stringify(detail.body.ideas)).not.toContain('79.37');
    const hearted = await as<TripIdea>(t, child.cookie, 'POST', `/api/trips/${trip.id}/ideas/${priced.body.id}/heart`, {});
    expect(hearted.body.cost).toBeNull();

    expect((await as(t, child.cookie, 'POST', `/api/trips/${trip.id}/ideas`, { title: 'Zoo', cost: 40 })).status).toBe(403);
    const mine = await as<TripIdea>(t, child.cookie, 'POST', `/api/trips/${trip.id}/ideas`, { title: 'Zoo', cost: null });
    expect(mine.status).toBe(200);
    expect((await as(t, child.cookie, 'PATCH', `/api/trips/${trip.id}/ideas/${mine.body.id}`, { cost: 40 })).status).toBe(403);
    const renamed = await as<TripIdea>(t, child.cookie, 'PATCH', `/api/trips/${trip.id}/ideas/${mine.body.id}`, { title: 'Big zoo' });
    expect(renamed.status).toBe(200);
    // An adult's price on the child's idea survives the child's edit.
    await t.api('PATCH', `/api/trips/${trip.id}/ideas/${mine.body.id}`, { cost: 45 });
    await as(t, child.cookie, 'PATCH', `/api/trips/${trip.id}/ideas/${mine.body.id}`, { notes: 'Lions!' });
    expect((await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.ideas.find((i) => i.id === mine.body.id)!.cost).toBe(45);
  });
});

describe('passports for places Homewick does or does not recognise', () => {
  it('checks an island against its country’s rules, and never says "fine" for a place it does not know', async () => {
    setClock(t, '2026-06-01T10:00:00Z');
    // Issued more than ten years before arrival: a problem anywhere in Schengen.
    await addDoc({ memberId: t.admin.id, type: 'passport', issueDate: '2016-09-01', expiryDate: '2027-06-01' });
    const dates = { startDate: '2026-09-10', endDate: '2026-09-17', memberIds: [t.admin.id] };

    for (const country of ['Spain', 'Tenerife', 'Majorca']) {
      const trip = (await addTrip({ name: country, country, ...dates })).body;
      expect(trip.documents, country).toMatchObject({ rule: 'schengen', known: true, matchedCountry: 'Spain' });
      expect(trip.documents.checks.map((c) => c.level), country).toEqual(['problem']);
      expect(trip.documentWarnings, country).toHaveLength(1);
    }

    const narnia = (await addTrip({ name: 'Narnia', country: 'Narnia', ...dates })).body;
    expect(narnia.documents).toMatchObject({ rule: null, known: false, matchedCountry: null, ruleSummary: 'We couldn’t check this — see the official entry requirements. Homewick has no entry rules for “Narnia” — choose the country it is in.' });
    expect(narnia.documents.checks).toHaveLength(1);
    expect(narnia.documents.checks[0]).toMatchObject({ level: 'check' });
    expect(narnia.documents.checks[0].title).toMatch(/we couldn’t check this — see the official entry requirements/);
    expect(narnia.documentWarnings).toHaveLength(1);
    expect(JSON.stringify(narnia.documents)).not.toMatch(/looks fine|meets the usual rule/);

    // Without dates it still says it does not know the place.
    const undated = (await addTrip({ name: 'Somewhere', country: 'Narnia' })).body;
    expect(undated.documents).toMatchObject({ rule: null, known: false, ruleSummary: 'We couldn’t check this — see the official entry requirements. Homewick has no entry rules for “Narnia” — choose the country it is in.' });

    // The countries list (the web's pick-list) has Gibraltar.
    expect((await t.api<{ name: string }[]>('GET', '/api/trips/countries')).body.map((c) => c.name)).toContain('Gibraltar');
  });

  it('only warns by notification when a passport is short of six months on arrival, not just on the way home', async () => {
    const send = stubNotify(t);
    // Thailand in 60 days for a week: six months on arrival = plus(60) + 6 months.
    const trip = (await addTrip({ name: 'Thailand', country: 'Thailand', startDate: plus(60), endDate: plus(67), memberIds: [t.admin.id] })).body;
    const arrivalPlus6 = addMonths(plus(60), 6);
    const doc = await addDoc({ memberId: t.admin.id, type: 'passport', expiryDate: arrivalPlus6 });
    let detail = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body;
    expect(detail.documents.checks[0]).toMatchObject({ level: 'check' });
    expect(await sendDocumentWarnings(t.app)).toBe(0);
    expect(send).not.toHaveBeenCalled();

    // One day short on arrival: now a problem, and the grown-ups hear about it.
    await t.api('PATCH', `/api/trips/documents/${doc.body.id}`, { expiryDate: plus(-1, arrivalPlus6) });
    detail = (await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body;
    expect(detail.documents.checks[0]).toMatchObject({ level: 'problem' });
    expect(await sendDocumentWarnings(t.app)).toBe(1);
    expect(send.mock.calls[0][0]).toMatchObject({ kind: 'trip', memberIds: [t.admin.id] });
  });
});

describe('the family calendar link (server-side, through the real calendar routes)', () => {
  const eventsBetween = async (from: string, to: string) => (await t.api<{ id: string; title: string; start: string; end: string; location: string; memberIds: string[]; allDay: boolean; reminders: number[]; categoryId: string | null }[]>('GET', `/api/events?from=${from}&to=${to}`)).body;
  const storedLink = (id: string) => (t.app.db.prepare('SELECT calendar_event_id FROM trips WHERE id = ?').get(id) as { calendar_event_id: string | null }).calendar_event_id;

  it('puts a trip on the calendar as the caller, and takes it off again', async () => {
    // A new household already has a "Travel" category: the event goes in it.
    const travel = { body: (await t.api<{ id: string; name: string }[]>('GET', '/api/categories')).body.find((c) => c.name === 'Travel')! };
    expect(travel.body).toBeTruthy();
    const trip = await portugal({ emoji: '🏖️' });
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    expect((await as(t, child.cookie, 'POST', `/api/trips/${trip.id}/calendar`)).status).toBe(403);

    const added = await t.api<TripDetail>('POST', `/api/trips/${trip.id}/calendar`);
    expect(added.status).toBe(200);
    const eventId = added.body.calendarEventId!;
    expect(eventId).toBeTruthy();
    const [event] = await eventsBetween(plus(59), plus(68));
    expect(event).toMatchObject({ id: eventId, title: '🏖️ Algarve', allDay: true, start: plus(60), end: plus(67), location: 'Albufeira, Portugal', memberIds: [], reminders: [], categoryId: travel.body.id });

    // Twice is harmless.
    expect((await t.api<TripDetail>('POST', `/api/trips/${trip.id}/calendar`)).body.calendarEventId).toBe(eventId);
    expect(await eventsBetween(plus(59), plus(68))).toHaveLength(1);

    // The trip's agenda item points at the event, so screens show it once.
    const agenda = (await t.api<AgendaItem[]>('GET', `/api/agenda?from=${TODAY}&to=${plus(90)}`)).body.find((i) => i.id === `trip-${trip.id}`)!;
    expect(agenda).toMatchObject({ eventId, onCalendar: true });

    const removed = await t.api<TripDetail>('DELETE', `/api/trips/${trip.id}/calendar`);
    expect(removed.status).toBe(200);
    expect(removed.body.calendarEventId).toBeNull();
    expect(await eventsBetween(plus(59), plus(68))).toHaveLength(0);
    expect(storedLink(trip.id)).toBeNull();
    // Taking off a trip that is not on the calendar is fine too.
    expect((await t.api('DELETE', `/api/trips/${trip.id}/calendar`)).status).toBe(200);
  });

  it('needs dates first', async () => {
    const trip = (await addTrip({ name: 'Someday' })).body;
    expect((await t.api('POST', `/api/trips/${trip.id}/calendar`)).status).toBe(400);
  });

  it('moves the event whenever the trip’s name, dates, place, picture or travellers change, by any writer', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const trip = await portugal();
    const eventId = (await t.api<TripDetail>('POST', `/api/trips/${trip.id}/calendar`)).body.calendarEventId!;

    // Jo (a different grown-up) edits through the API directly, not through the web form.
    const edited = await as<TripDetail>(t, jo.cookie, 'PATCH', `/api/trips/${trip.id}`, {
      name: 'Algarve week',
      startDate: plus(70),
      endDate: plus(77),
      destination: 'Lagos',
      emoji: '🌞',
      memberIds: [jo.member.id],
    });
    expect(edited.status).toBe(200);
    expect(edited.body.calendarEventId).toBe(eventId);
    const event = (await t.api('GET', `/api/events/${eventId}`)).body;
    expect(event).toMatchObject({ title: '🌞 Algarve week', start: plus(70), end: plus(77), location: 'Lagos, Portugal', memberIds: [jo.member.id] });

    // Notes alone do not touch the event.
    await t.api('PATCH', `/api/trips/${trip.id}`, { notes: 'Bring the snorkels' });
    expect((await t.api('GET', `/api/events/${eventId}`)).body.title).toBe('🌞 Algarve week');

    // Clearing the dates takes it off the calendar.
    const undated = await t.api<TripDetail>('PATCH', `/api/trips/${trip.id}`, { startDate: null });
    expect(undated.body.calendarEventId).toBeNull();
    expect((await t.api('GET', `/api/events/${eventId}`)).status).toBe(404);
  });

  it('forgets the link when someone deletes the event from the calendar', async () => {
    const trip = await portugal();
    const eventId = (await t.api<TripDetail>('POST', `/api/trips/${trip.id}/calendar`)).body.calendarEventId!;
    expect((await t.api('DELETE', `/api/events/${eventId}`)).status).toBeLessThan(300);
    expect(storedLink(trip.id)).toBeNull();
    expect((await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.calendarEventId).toBeNull();
    // And it can go back on.
    expect((await t.api<TripDetail>('POST', `/api/trips/${trip.id}/calendar`)).body.calendarEventId).toBeTruthy();
  });

  it('treats a link to an event that no longer exists as not linked, and clears it on the next change', async () => {
    const trip = await portugal();
    t.app.db.prepare('UPDATE trips SET calendar_event_id = ? WHERE id = ?').run('ghost-event', trip.id);
    expect((await t.api<TripDetail>('GET', `/api/trips/${trip.id}`)).body.calendarEventId).toBeNull();
    expect((await t.api<TripSummary[]>('GET', '/api/trips')).body[0].calendarEventId).toBeNull();
    const agenda = (await t.api<AgendaItem[]>('GET', `/api/agenda?from=${TODAY}&to=${plus(90)}`)).body.find((i) => i.id === `trip-${trip.id}`)!;
    expect(agenda).toMatchObject({ eventId: null, onCalendar: false });

    expect((await t.api('PATCH', `/api/trips/${trip.id}`, { name: 'Algarve!' })).status).toBe(200);
    expect(storedLink(trip.id)).toBeNull();
    // Putting it on the calendar makes a fresh event rather than trusting the dead link.
    const again = await t.api<TripDetail>('POST', `/api/trips/${trip.id}/calendar`);
    expect(again.body.calendarEventId).not.toBe('ghost-event');
    expect(again.body.calendarEventId).toBeTruthy();
  });

  it('deletes the event when the trip is deleted', async () => {
    const trip = await portugal();
    const eventId = (await t.api<TripDetail>('POST', `/api/trips/${trip.id}/calendar`)).body.calendarEventId!;
    expect((await t.api('DELETE', `/api/trips/${trip.id}`)).status).toBe(200);
    expect((await t.api('GET', `/api/events/${eventId}`)).status).toBe(404);
    expect(await eventsBetween(plus(59), plus(68))).toHaveLength(0);
  });

  it('two grown-ups adding the trip at once make one event, which then moves and comes off as one', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const trip = (await addTrip({ name: 'Lisbon', country: 'Portugal', startDate: '2027-01-10', endDate: '2027-01-10' })).body;
    const [mine, theirs] = await Promise.all([
      t.api<TripDetail>('POST', `/api/trips/${trip.id}/calendar`),
      as<TripDetail>(t, jo.cookie, 'POST', `/api/trips/${trip.id}/calendar`),
    ]);
    expect([mine.status, theirs.status]).toEqual([200, 200]);
    const eventId = mine.body.calendarEventId!;
    expect(eventId).toBeTruthy();
    expect(theirs.body.calendarEventId).toBe(eventId);
    expect((await eventsBetween('2027-01-01', '2027-01-31')).map((e) => e.id)).toEqual([eventId]);

    // Moving the trip from 10 to 11 January moves the one event.
    expect((await t.api('PATCH', `/api/trips/${trip.id}`, { startDate: '2027-01-11', endDate: '2027-01-11' })).status).toBe(200);
    expect(await eventsBetween('2027-01-10', '2027-01-10')).toEqual([]);
    expect((await eventsBetween('2027-01-01', '2027-01-31')).map((e) => [e.id, e.start])).toEqual([[eventId, '2027-01-11']]);

    // Taking it off the calendar leaves nothing behind, on either day.
    expect((await t.api<TripDetail>('DELETE', `/api/trips/${trip.id}/calendar`)).body.calendarEventId).toBeNull();
    expect(await eventsBetween('2027-01-01', '2027-01-31')).toEqual([]);
    expect(storedLink(trip.id)).toBeNull();
  });

  it('a change of dates while the trip is going on the calendar still moves the event', async () => {
    const trip = (await addTrip({ name: 'Lisbon', country: 'Portugal', startDate: '2027-01-10', endDate: '2027-01-10' })).body;
    const [added, moved] = await Promise.all([
      t.api<TripDetail>('POST', `/api/trips/${trip.id}/calendar`),
      t.api<TripDetail>('PATCH', `/api/trips/${trip.id}`, { startDate: '2027-01-11', endDate: '2027-01-11' }),
    ]);
    expect([added.status, moved.status]).toEqual([200, 200]);
    const eventId = added.body.calendarEventId!;
    expect((await eventsBetween('2027-01-01', '2027-01-31')).map((e) => [e.id, e.start])).toEqual([[eventId, '2027-01-11']]);
  });
});

describe('unpaid balances: overdue, undated and ideas', () => {
  const tripCosts = async () => (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'trips');

  it('keeps an overdue balance in Money as due today, and on the agenda with weekly reminders', async () => {
    const trip = await portugal();
    const villa = await addBooking(trip.id, { type: 'accommodation', provider: 'Villa Sol', cost: 1200, paid: 300, balanceDueDate: plus(-3) });
    expect(await tripCosts()).toEqual([expect.objectContaining({ id: `booking-${villa.body.id}`, amount: 900, nextDue: TODAY, kind: 'committed' })]);

    // Became overdue 2 days ago (the day after it was due): the next weekly reminder is in 5 days.
    let agenda = await agendaOf(t.cookie);
    expect(agenda.find((i) => i.id === `balance-${villa.body.id}`)).toBeUndefined();
    expect(agenda.find((i) => i.id === `balance-overdue-${villa.body.id}`)).toMatchObject({ date: plus(5), title: 'Villa Sol: balance overdue', adultOnly: true, remindDaysBefore: [0] });
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    expect((await agendaOf(child.cookie)).some((i) => i.id.startsWith('balance'))).toBe(false);

    // Reminders: on the day it becomes overdue, and a week later — not in between.
    const send = stubNotify(t);
    const remindOn = async (day: string) => {
      setClock(t, `${day}T10:00:00.000Z`);
      send.mockClear();
      await t.app.registry.sendDueReminders(new Date(`${day}T10:00:00.000Z`));
      return send.mock.calls.map((c) => c[0]).filter((s) => s.title.includes('balance overdue'));
    };
    const fresh = await addBooking(trip.id, { type: 'flight', toPlace: 'Faro', cost: 400, balanceDueDate: plus(1) });
    expect(await remindOn(plus(2))).toEqual([expect.objectContaining({ title: '💷 Flight to Faro: balance overdue', memberIds: [t.admin.id] })]);
    expect(await remindOn(plus(5))).toEqual([expect.objectContaining({ title: '💷 Villa Sol: balance overdue' })]);
    expect(await remindOn(plus(6))).toEqual([]);
    expect(await remindOn(plus(9))).toEqual([expect.objectContaining({ title: '💷 Flight to Faro: balance overdue' })]);
    // Paid: gone from the agenda and from Money.
    setClock(t, NOW);
    await t.api('PATCH', `/api/trips/${trip.id}/bookings/${fresh.body.id}`, { paid: 400 });
    agenda = await agendaOf(t.cookie);
    expect(agenda.some((i) => i.id.endsWith(fresh.body.id))).toBe(false);
    expect((await tripCosts()).map((c) => c.id)).toEqual([`booking-${villa.body.id}`]);
  });

  it('reports nothing for idea trips, never a one-off without a date, and marks travel insurance', async () => {
    const idea = (await addTrip({ name: 'Maybe Japan', status: 'idea', startDate: plus(200), endDate: plus(214) })).body;
    await addBooking(idea.id, { type: 'flight', cost: 2500 });
    const undated = (await addTrip({ name: 'Somewhen', status: 'planned' })).body;
    expect(undated.startDate).toBeNull();
    await addBooking(undated.id, { type: 'accommodation', cost: 300 });
    expect(await tripCosts()).toEqual([]);

    // A booking with no dates of its own falls due when the trip starts.
    const trip = await portugal();
    const cover = await addBooking(trip.id, { type: 'insurance', provider: 'Aviva', cost: 89 });
    expect(await tripCosts()).toEqual([expect.objectContaining({ id: `booking-${cover.body.id}`, nextDue: plus(60), kind: 'committed', subject: 'travel-insurance' })]);
    for (const c of await tripCosts()) expect(c.nextDue).not.toBeNull();
  });
});

describe('when someone leaves the family', () => {
  it('takes them off trips, bookings and ideas, and never turns a trip "for Sam" into one for everyone', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const lakes = (await addTrip({ name: 'Lakes', startDate: plus(50), endDate: plus(52), memberIds: [sam.member.id] })).body;
    const both = (await addTrip({ name: 'Paris', country: 'France', startDate: plus(80), endDate: plus(82), memberIds: [sam.member.id, jo.member.id] })).body;
    const kayak = await addBooking(lakes.id, { type: 'activity', title: 'Kayak', memberIds: [sam.member.id, t.admin.id] });
    const idea = await as<TripIdea>(t, sam.cookie, 'POST', `/api/trips/${lakes.id}/ideas`, { title: 'Zoo' });
    await t.api('POST', `/api/trips/${lakes.id}/ideas/${idea.body.id}/heart`, { on: true });

    expect((await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);

    const raw = (table: string, id: string, col: string) => (t.app.db.prepare(`SELECT ${col} AS v FROM ${table} WHERE id = ?`).get(id) as { v: string }).v;
    expect(raw('trips', lakes.id, 'member_ids')).toBe('[]');
    expect(raw('trips', both.id, 'member_ids')).toBe(JSON.stringify([jo.member.id]));
    expect(raw('trips_bookings', kayak.body.id, 'member_ids')).toBe(JSON.stringify([t.admin.id]));
    expect(raw('trips_ideas', idea.body.id, 'hearts')).toBe(JSON.stringify([t.admin.id]));

    const detail = (await t.api<TripDetail>('GET', `/api/trips/${lakes.id}`)).body;
    expect(detail.memberIds).toEqual([]);
    expect(detail.travellerIds).toEqual([]); // nobody, not everyone
    // …and it says so: "No travellers yet" in lists and on the trip.
    expect(detail.unassigned).toBe(true);
    const listed = (await t.api<TripSummary[]>('GET', '/api/trips')).body;
    expect(listed.find((x) => x.id === lakes.id)!.unassigned).toBe(true);
    expect(listed.find((x) => x.id === both.id)!.unassigned).toBe(false);
    expect(detail.bookings[0].memberIds).toEqual([t.admin.id]);
    expect((await t.api<TripDetail>('GET', `/api/trips/${both.id}`)).body.travellerIds).toEqual([jo.member.id]);

    // No trip reminders to the whole household for a trip nobody is going on.
    const item = (await agendaOf(t.cookie, TODAY, plus(100))).find((i) => i.id === `trip-${lakes.id}`)!;
    expect(item).toMatchObject({ memberIds: [], remindDaysBefore: [] });
    const send = stubNotify(t);
    setClock(t, `${plus(20)}T10:00:00.000Z`); // 30 days before the Lakes trip
    await t.app.registry.sendDueReminders(new Date(`${plus(20)}T10:00:00.000Z`));
    expect(send.mock.calls.map((c) => c[0].title).filter((title) => title.includes('Lakes'))).toEqual([]);

    // Naming people again works as before; naming nobody is the whole family.
    const everyone = await t.api<TripDetail>('PATCH', `/api/trips/${lakes.id}`, { memberIds: [] });
    expect(everyone.body.travellerIds.sort()).toEqual([t.admin.id, jo.member.id].sort());
  });
});

describe('when someone joins the family', () => {
  it('puts them on whole-family trips automatically, but not on trips for named people', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const family = (await addTrip({ name: 'Cornwall', startDate: plus(40), endDate: plus(44) })).body;
    const named = (await addTrip({ name: 'Work trip', startDate: plus(50), endDate: plus(51), memberIds: [jo.member.id] })).body;
    expect(family.travellerIds.sort()).toEqual([t.admin.id, jo.member.id].sort());

    const finn = await t.addMember({ name: 'Finn', role: 'child' });

    // The whole-family trip now includes Finn, in the trip, the list and what Finn sees.
    const detail = (await t.api<TripDetail>('GET', `/api/trips/${family.id}`)).body;
    expect(detail.memberIds).toEqual([]);
    expect(detail.travellerIds.sort()).toEqual([t.admin.id, jo.member.id, finn.member.id].sort());
    const listed = (await as<TripSummary[]>(t, finn.cookie, 'GET', '/api/trips')).body;
    expect(listed.find((x) => x.id === family.id)!.travellerIds).toContain(finn.member.id);
    // The trip for named people stays as it was.
    expect((await t.api<TripDetail>('GET', `/api/trips/${named.id}`)).body.travellerIds).toEqual([jo.member.id]);

    // Starting packing lists from a template fills Finn's own list too.
    expect((await t.api('POST', `/api/trips/${family.id}/packing/apply`, { template: 'beach' })).status).toBe(200);
    const items = (await t.api<TripDetail>('GET', `/api/trips/${family.id}`)).body.packing.items;
    expect(items.some((p) => p.memberId === finn.member.id)).toBe(true);
  });
});

describe('time zones', () => {
  it('counts "Day N" and today’s plan by the date where the trip is', async () => {
    // Monday 7 December, 10:00 London. A New York trip from today for four days.
    const ny = (await addTrip({ name: 'NYC', country: 'United States', startDate: TODAY, endDate: plus(3), timezone: 'America/New_York' })).body;
    expect(ny.timezone).toBe('America/New_York');
    await t.api('POST', `/api/trips/${ny.id}/plan`, { date: TODAY, title: 'Top of the Rock' });
    await t.api('POST', `/api/trips/${ny.id}/plan`, { date: plus(1), title: 'Central Park' });

    // 00:01 on the 8th in London is 19:01 on the 7th in New York: still day 1 there.
    setClock(t, '2026-12-08T00:01:00Z');
    let next = (await t.api<TripNextView>('GET', '/api/trips/next')).body;
    expect(next.today).toBe(plus(1));
    expect(next.trip).toMatchObject({ dayNumber: 1, localToday: TODAY });
    expect(next.todayEntries.map((e) => e.title)).toEqual(['Top of the Rock']);

    setClock(t, '2026-12-08T05:01:00Z'); // 00:01 in New York
    next = (await t.api<TripNextView>('GET', '/api/trips/next')).body;
    expect(next.trip).toMatchObject({ dayNumber: 2, localToday: plus(1) });
    expect(next.todayEntries.map((e) => e.title)).toEqual(['Central Park']);

    // Without a zone of its own, the household's is used.
    const home = (await addTrip({ name: 'Cornwall', startDate: TODAY, endDate: plus(3) })).body;
    expect(home.timezone).toBeNull();
    setClock(t, '2026-12-08T00:01:00Z');
    expect((await t.api<TripDetail>('GET', `/api/trips/${home.id}`)).body).toMatchObject({ dayNumber: 2, localToday: plus(1) });
  });

  it('only accepts real time zones', async () => {
    expect((await addTrip({ name: 'X', timezone: 'Mars/Olympus' })).status).toBe(400);
    const trip = (await addTrip({ name: 'X', timezone: 'Europe/Madrid' })).body;
    expect((await t.api<TripDetail>('PATCH', `/api/trips/${trip.id}`, { timezone: null })).body.timezone).toBeNull();
  });
});
