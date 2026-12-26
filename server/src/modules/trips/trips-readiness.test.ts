/**
 * Trips: passport checks by nationality and destination, "No travellers yet", no passport numbers,
 * and the household platform (Recently deleted, search, activity) — through the real routes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActivityPage, CostItem, DeletedItem, SearchResults, TripDetail, TripIdea, TripTraveller } from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN, withoutIdsOrTimes } from '../../test/helpers.js';
import { checkPassport, COULD_NOT_CHECK, groupOfCountry, RULES_REVIEWED, ruleForCountry } from './rules.js';
import { tripsClock } from './store.js';

const NOW = '2026-12-07T10:00:00.000Z';
const TODAY = '2026-12-07';
const plus = (days: number): string => {
  const d = new Date(`${TODAY}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
async function as<T = any>(t: TestApp, cookie: string | null, method: Method, url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(body !== undefined ? { payload: body as object } : {}) });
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

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  tripsClock(t.app).now = () => new Date(NOW);
});
afterEach(async () => {
  await t.close();
});

const addTrip = (input: Record<string, unknown>) => t.api<TripDetail>('POST', '/api/trips', input);
const addDoc = (input: Record<string, unknown>) => t.api('POST', '/api/trips/documents', input);
const trip = { startDate: '2027-07-24', endDate: '2027-08-07' };
const passport = (issuedBy: string, issueDate: string | null, expiryDate: string | null) => ({ issuedBy, issueDate, expiryDate });

/* ───────────────────────────── Passport rules ───────────────────────────── */

describe('passport checks by nationality', () => {
  it('reads the passport’s country as British, Irish, EU or other, and says nothing when it is blank', () => {
    expect(groupOfCountry('United Kingdom')).toBe('british');
    expect(groupOfCountry('UK')).toBe('british');
    expect(groupOfCountry('Ireland')).toBe('irish');
    expect(groupOfCountry('France')).toBe('eu');
    expect(groupOfCountry('Canada')).toBe('other');
    expect(groupOfCountry('')).toBeNull();
  });

  it('never applies the British rules to someone else: an advisory, not a verdict', () => {
    const canadian = checkPassport('schengen', passport('Canada', '2015-01-01', '2027-08-10'), trip, 'Luc', { nationality: 'other' });
    expect(canadian.level).toBe('check');
    expect(canadian.title).toBe(`Luc: ${COULD_NOT_CHECK.charAt(0).toLowerCase()}${COULD_NOT_CHECK.slice(1)}`);
    expect(`${canadian.title} ${canadian.detail}`).not.toMatch(/looks fine|ten years|3 months/i);
    // …though a passport that runs out before you are home is still a problem for anyone.
    expect(checkPassport('six-months', passport('Canada', null, '2027-08-01'), trip, 'Luc', { nationality: 'other' })).toMatchObject({ level: 'problem', code: 'expired-before-return' });
  });

  it('lets Irish and EU citizens travel in Europe without the British three-month and ten-year rules', () => {
    expect(checkPassport('schengen', passport('Ireland', '2015-01-01', '2027-08-10'), trip, 'Niamh', { nationality: 'irish', others: { irish: 'free', eu: 'free' } })).toMatchObject({ level: 'ok' });
    // Outside the table for them (Thailand): we could not check it.
    expect(checkPassport('six-months', passport('Ireland', null, '2027-09-01'), trip, 'Niamh', { nationality: 'irish' })).toMatchObject({ level: 'check', code: 'not-in-table' });
  });

  it('says it could not check when the nationality saved and the passport disagree, or neither says', () => {
    expect(checkPassport('schengen', passport('United Kingdom', '2020-01-01', '2030-01-01'), trip, 'Sam', { nationality: 'irish' })).toMatchObject({ level: 'check', code: 'nationality-mismatch' });
    expect(checkPassport('schengen', passport('', '2020-01-01', '2030-01-01'), trip, 'Sam', { nationality: null })).toMatchObject({ level: 'check', code: 'no-nationality' });
    // A saved nationality fills the gap when the passport does not say.
    expect(checkPassport('schengen', passport('', '2020-01-01', '2030-01-01'), trip, 'Sam', { nationality: 'british' })).toMatchObject({ level: 'ok' });
  });

  it('needs no passport check for British or Irish travellers within the Common Travel Area', () => {
    expect(checkPassport('cta', null, trip, 'Sam', { nationality: 'british' })).toMatchObject({ code: 'not-needed' });
    expect(checkPassport('cta', passport('Ireland', null, null), trip, 'Niamh', { nationality: 'irish' })).toMatchObject({ code: 'not-needed' });
  });

  it('does not present a six-month rule as universal, and links to GOV.UK for every country', () => {
    expect(ruleForCountry('United States').summary).not.toMatch(/six months|6 months/i);
    expect(ruleForCountry('Portugal').summary).toMatch(/British passports/);
    expect(ruleForCountry('Thailand').adviceUrl).toMatch(/^https:\/\/www\.gov\.uk\/foreign-travel-advice\/thailand\/entry-requirements$/);
  });
});

describe('the passport report on a trip', () => {
  it('shows when the rules were reviewed and where they come from', async () => {
    const res = await addTrip({ name: 'Lisbon', country: 'Portugal', startDate: plus(60), endDate: plus(65) });
    expect(res.body.documents).toMatchObject({ rulesReviewed: RULES_REVIEWED, rulesSource: expect.stringMatching(/GOV\.UK/) });
  });

  it('uses each traveller’s saved nationality, and adults alone can change it', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    const display = await displayCookie(t);
    await addDoc({ memberId: child.member.id, type: 'passport', country: 'Ireland', issueDate: '2015-01-01', expiryDate: plus(80) });
    const lisbon = (await addTrip({ name: 'Lisbon', country: 'Portugal', startDate: plus(60), endDate: plus(65), memberIds: [child.member.id] })).body;
    // An Irish passport issued 11 years ago is fine in Portugal: no British ten-year rule.
    expect(lisbon.documents.checks.filter((c) => c.memberId === child.member.id && c.level !== 'ok')).toEqual([]);

    // Saying she is British (with an Irish passport) gives an advisory, not a verdict.
    expect((await as(t, child.cookie, 'PUT', `/api/trips/travellers/${child.member.id}`, { nationality: 'british' })).status).toBe(403);
    expect((await as(t, display, 'PUT', `/api/trips/travellers/${child.member.id}`, { nationality: 'british' })).status).toBe(403);
    expect((await as(t, null, 'PUT', `/api/trips/travellers/${child.member.id}`, { nationality: 'british' })).status).toBe(401);
    expect((await as(t, adult.cookie, 'PUT', `/api/trips/travellers/${child.member.id}`, { nationality: 'british' })).status).toBe(200);
    const after = (await t.api<TripDetail>('GET', `/api/trips/${lisbon.id}`)).body;
    expect(after.documents.checks.find((c) => c.memberId === child.member.id)).toMatchObject({ level: 'check', title: expect.stringMatching(/couldn’t check this/) });

    // Who sees the nationality list.
    const all = (await t.api<TripTraveller[]>('GET', '/api/trips/travellers')).body;
    expect(all).toHaveLength(3); // every member, saved or not
    expect(all).toContainEqual(expect.objectContaining({ memberId: child.member.id, nationality: 'british' }));
    expect((await as<TripTraveller[]>(t, child.cookie, 'GET', '/api/trips/travellers')).body.map((x) => x.memberId)).toEqual([child.member.id]);
    expect((await as<TripTraveller[]>(t, adult.cookie, 'GET', '/api/trips/travellers')).body).toHaveLength(3);
    expect((await as<TripTraveller[]>(t, display, 'GET', '/api/trips/travellers')).body).toEqual([]);
    expect((await as(t, null, 'GET', '/api/trips/travellers')).status).toBe(401);

    // Not a member, not a nationality.
    expect((await t.api('PUT', '/api/trips/travellers/nobody', { nationality: 'british' })).status).toBe(404);
    expect((await t.api('PUT', `/api/trips/travellers/${child.member.id}`, { nationality: 'martian' })).status).toBe(400);
    // Cleared again.
    expect((await t.api('PUT', `/api/trips/travellers/${child.member.id}`, { nationality: null })).status).toBe(200);
  });

  it('never keeps a passport or document number, wherever it is typed', async () => {
    const base = { memberId: t.admin.id, type: 'passport', expiryDate: plus(900) };
    for (const notes of ['Number 123456789', 'no. 12 345 678 9', 'GB 1234567']) {
      const res = await addDoc({ ...base, notes });
      expect(res.status, notes).toBe(400);
      expect(JSON.stringify(res.body)).toMatch(/doesn’t keep passport or document numbers/);
    }
    expect((await addDoc({ ...base, label: 'Passport 5551234567' })).status).toBe(400);
    // Ordinary notes (with a short number or a date) are fine.
    expect((await addDoc({ ...base, notes: 'In the blue folder, drawer 2 (renewed 2024)' })).status).toBe(200);
    for (const notes of ['Renewed 12-03-2024', 'Valid 2024-03-12 to 2034-03-11', 'Sent off 1-3-2024']) {
      expect((await addDoc({ ...base, notes })).status, notes).toBe(200);
    }
    // A number with a date beside it, or one that only looks a little like a date, is still left out.
    for (const notes of ['No. 555123456, renewed 12-03-2024', '55 51 23 45 67', '5551-23-4567', '12-34-567890']) {
      expect((await addDoc({ ...base, notes })).status, notes).toBe(400);
    }
    const stored = JSON.stringify(t.app.db.prepare('SELECT * FROM trips_documents').all());
    expect(stored).not.toMatch(/123456789|5551234567/);
  });
});

/* ───────────────────────────── Recently deleted ─────────────────────────── */

describe('a deleted trip in Recently deleted', () => {
  async function fullTrip() {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const res = await addTrip({ name: 'Algarve', country: 'Portugal', startDate: plus(60), endDate: plus(67), status: 'booked' });
    const id = res.body.id;
    await t.api('POST', `/api/trips/${id}/bookings`, { type: 'accommodation', provider: 'Villa Sol', reference: 'VS-99812', cost: 1200, paid: 300, balanceDueDate: plus(20) });
    await t.api('POST', `/api/trips/${id}/plan`, { date: plus(61), title: 'Beach day' });
    await as(t, child.cookie, 'POST', `/api/trips/${id}/ideas`, { title: 'Water park' });
    await t.api('POST', `/api/trips/${id}/packing`, { name: 'Sun cream' });
    await t.api('PUT', `/api/trips/${id}/budget`, { lines: [{ category: 'food', planned: 400 }] });
    await t.api('POST', `/api/trips/${id}/spends`, { amount: 25, category: 'food' });
    expect((await t.api('POST', `/api/trips/${id}/calendar`)).status).toBe(200);
    return { id, child };
  }
  const tripCosts = async () => (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'trips');
  const strip = (d: TripDetail) => ({ ...d, calendarEventId: null, documents: null, updatedAt: null, countdown: null });

  it('comes back whole, with no money counted twice and no second calendar event', async () => {
    const { id, child } = await fullTrip();
    const before = (await t.api<TripDetail>('GET', `/api/trips/${id}`)).body;
    const costsBefore = await tripCosts();
    expect(costsBefore.length).toBeGreaterThan(0);

    expect((await t.api('DELETE', `/api/trips/${id}`)).status).toBe(200);
    expect(await tripCosts()).toEqual([]);
    // Children cannot see (or put back) a deleted trip: it carried prices.
    expect((await as<DeletedItem[]>(t, child.cookie, 'GET', '/api/trash')).body.find((d) => d.recordId === id)).toBeUndefined();
    const item = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === id)!;
    expect((await as(t, child.cookie, 'POST', `/api/trash/${item.id}/restore`)).status).toBe(404);

    expect((await t.api('POST', `/api/trash/${item.id}/restore`)).status).toBe(200);
    const after = (await t.api<TripDetail>('GET', `/api/trips/${id}`)).body;
    expect(strip(after)).toEqual(strip(before));
    expect(after.calendarEventId).toBeNull(); // the old event went with the trip; not re-made behind your back
    expect(await tripCosts()).toEqual(costsBefore);
    const events = (await t.api<unknown[]>('GET', `/api/events?from=${plus(55)}&to=${plus(70)}`)).body;
    expect(events).toHaveLength(0);
    // Back on the calendar once, when asked.
    await t.api('POST', `/api/trips/${id}/calendar`);
    expect((await t.api<unknown[]>('GET', `/api/events?from=${plus(55)}&to=${plus(70)}`)).body).toHaveLength(1);

    // Twice is refused: it is no longer in Recently deleted.
    expect((await t.api('POST', `/api/trash/${item.id}/restore`)).status).toBe(404);
  });

  it('keeps a booking until its trip is back, and only grown-ups see deleted bookings', async () => {
    const { id, child } = await fullTrip();
    const booking = (await t.api<TripDetail>('GET', `/api/trips/${id}`)).body.bookings[0];
    expect((await t.api('DELETE', `/api/trips/${id}/bookings/${booking.id}`)).status).toBe(200);
    expect((await as<DeletedItem[]>(t, child.cookie, 'GET', '/api/trash')).body).toEqual([]);
    const bookingItem = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === booking.id)!;
    expect(JSON.stringify(bookingItem)).not.toMatch(/1200|VS-99812/);

    expect((await t.api('DELETE', `/api/trips/${id}`)).status).toBe(200);
    const restoreBooking = await t.api('POST', `/api/trash/${bookingItem.id}/restore`);
    expect(restoreBooking.status).toBe(409);
    expect(JSON.stringify(restoreBooking.body)).toMatch(/Put the trip “Algarve” back first/);

    const tripItem = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === id)!;
    expect((await t.api('POST', `/api/trash/${tripItem.id}/restore`)).status).toBe(200);
    expect((await t.api('POST', `/api/trash/${bookingItem.id}/restore`)).status).toBe(200);
    expect((await t.api<TripDetail>('GET', `/api/trips/${id}`)).body.bookings.map((b) => b.id)).toEqual([booking.id]);
  });

  it('lets a child put back an idea they took off, but not someone else’s', async () => {
    const { id, child } = await fullTrip();
    const other = await t.addMember({ name: 'Ben', role: 'child' });
    const idea = (await t.api<TripDetail>('GET', `/api/trips/${id}`)).body.ideas[0];
    expect((await as(t, child.cookie, 'DELETE', `/api/trips/${id}/ideas/${idea.id}`)).status).toBe(200);
    const item = (await as<DeletedItem[]>(t, child.cookie, 'GET', '/api/trash')).body.find((d) => d.recordId === idea.id)!;
    expect(item).toBeTruthy();
    expect((await as(t, other.cookie, 'POST', `/api/trash/${item.id}/restore`)).status).toBe(403);
    expect((await as(t, child.cookie, 'POST', `/api/trash/${item.id}/restore`)).status).toBe(200);
    expect((await as<TripDetail>(t, child.cookie, 'GET', `/api/trips/${id}`)).body.ideas.map((i: TripIdea) => i.title)).toEqual(['Water park']);
  });

  it('a removed traveller does not come back with the trip', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const res = await addTrip({ name: 'Lakes', startDate: plus(50), endDate: plus(52), memberIds: [sam.member.id, t.admin.id] });
    await t.api('DELETE', `/api/trips/${res.body.id}`);
    await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN });
    const item = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === res.body.id)!;
    expect((await t.api('POST', `/api/trash/${item.id}/restore`)).status).toBe(200);
    expect((await t.api<TripDetail>('GET', `/api/trips/${res.body.id}`)).body.memberIds).toEqual([t.admin.id]);
  });
});

/* ───────────────────────────── Search and activity ──────────────────────── */

describe('household search and the activity log', () => {
  it('finds trips, bookings and ideas — never a price, and references only for grown-ups', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const res = await addTrip({ name: 'Algarve', country: 'Portugal', startDate: plus(60), endDate: plus(67) });
    await t.api('POST', `/api/trips/${res.body.id}/bookings`, { type: 'accommodation', provider: 'Villa Sol', reference: 'VSREF991', cost: 1234.56 });
    await t.api('POST', `/api/trips/${res.body.id}/ideas`, { title: 'Algarve zoo', cost: 79.37 });

    const search = async (cookie: string | null, q: string) => as<SearchResults>(t, cookie, 'GET', `/api/search?q=${encodeURIComponent(q)}`);
    const adultHits = (await search(t.cookie, 'algarve')).body.hits.filter((h) => h.module === 'trips');
    expect(adultHits.map((h) => h.type).sort()).toEqual(['idea', 'trip']);
    expect((await search(t.cookie, 'villa sol')).body.hits.find((h) => h.type === 'booking')).toBeTruthy();
    expect((await search(t.cookie, 'VSREF991')).body.hits.filter((h) => h.module === 'trips')).toHaveLength(1);

    expect((await search(child.cookie, 'VSREF991')).body.hits.filter((h) => h.module === 'trips')).toEqual([]);
    const childText = JSON.stringify((await search(child.cookie, 'villa')).body) + JSON.stringify((await search(child.cookie, 'algarve')).body);
    expect(childText).toMatch(/Villa Sol/);
    for (const secret of ['1234.56', '1,234', '79.37', 'VSREF991']) expect(childText).not.toContain(secret);
    expect((await search(await displayCookie(t), 'algarve')).status).toBe(403);
  });

  it('logs changes in plain words, keeping money and passports to the grown-ups and never logging figures', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const res = await addTrip({ name: 'Algarve', country: 'Portugal', startDate: plus(60), endDate: plus(67) });
    await t.api('PATCH', `/api/trips/${res.body.id}`, { name: 'Algarve week', notes: 'key safe 4417' });
    await t.api('POST', `/api/trips/${res.body.id}/bookings`, { type: 'flight', provider: 'TAP', reference: 'TPX123', cost: 640.5 });
    await t.api('PUT', `/api/trips/${res.body.id}/budget`, { lines: [{ category: 'food', planned: 455 }] });
    await addDoc({ memberId: child.member.id, type: 'passport', expiryDate: plus(900) });

    const adultLog = (await t.api<ActivityPage>('GET', '/api/activity?module=trips')).body.entries;
    const summaries = adultLog.map((e) => e.summary);
    expect(summaries).toContain('Alex added the trip “Algarve”');
    expect(summaries).toContain('Alex changed the trip “Algarve week”');
    expect(summaries.some((s) => /changed the budget/.test(s))).toBe(true);
    expect(summaries.some((s) => /Mia’s passport/.test(s))).toBe(true);
    const everything = JSON.stringify(adultLog);
    for (const secret of ['4417', '640.5', '455', 'TPX123']) expect(withoutIdsOrTimes(everything)).not.toContain(secret);

    const childLog = (await as<ActivityPage>(t, child.cookie, 'GET', '/api/activity?module=trips')).body.entries.map((e) => e.summary);
    expect(childLog).toContain('Alex added the trip “Algarve”');
    expect(childLog.some((s) => /budget|passport/.test(s))).toBe(false);
  });
});
