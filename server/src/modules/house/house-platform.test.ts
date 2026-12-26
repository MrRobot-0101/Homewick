/**
 * The house changes for production: meter readings with times, sources, duplicates, meter changes and
 * corrections (decision 35); the address on the wall display (37); the mortgage's lender figures kept
 * apart from Homewick's estimate, payments and the overpayment allowance (39); and the platform hooks —
 * Recently deleted, the activity log and search — with who may see what.
 */
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActivityPage, DeletedItem, HouseEmergencyInfo, HouseMeter, HouseMortgageView, HouseSettings, SearchResults } from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN, withoutIdsOrTimes } from '../../test/helpers.js';
import { houseCtx } from './common.js';
import { addressForDisplay } from './contacts.js';
import house from './index.js';
import { allowanceWarning, estimateBalance, type BalanceEstimateInput } from './mortgage-maths.js';

// Monday 7 December 2026, 10:00 in London (GMT).
const NOW = '2026-12-07T10:00:00.000Z';
const TODAY = '2026-12-07';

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
  houseCtx(t.app).now = () => new Date(NOW);
});
afterEach(async () => {
  await t.close();
});

const newMeter = async (body: Record<string, unknown> = { kind: 'electricity' }) => (await t.api<HouseMeter>('POST', '/api/house/meters', body)).body;
const read = (m: HouseMeter, body: Record<string, unknown>) => t.api<HouseMeter & { error?: string; message?: string }>('POST', `/api/house/meters/${m.id}/readings`, body);

/* ─────────────────────────────── Meter readings ─────────────────────────────── */

describe('meter readings (decision 35)', () => {
  it('keeps several readings a day, with the time and where the number came from', async () => {
    const m = await newMeter();
    await read(m, { date: '2026-12-06', time: '08:00', value: 100 });
    await read(m, { date: '2026-12-06', time: '20:30', value: 108, source: 'smart-meter' });
    const third = await read(m, { value: 111, source: 'photo' });
    expect(third.status).toBe(200);
    expect(third.body.readings.map((r) => [r.date, r.time, r.value, r.source, r.usage])).toEqual([
      ['2026-12-07', '10:00', 111, 'photo', 3],
      ['2026-12-06', '20:30', 108, 'smart-meter', 8],
      ['2026-12-06', '08:00', 100, 'manual', null],
    ]);
    // Same-day usage has no days to divide by, so no per-day figure.
    expect(third.body.readings[1]).toMatchObject({ days: 0, perDay: null, createdBy: t.admin.id });
    expect((await read(m, { value: 112, source: 'guess' })).status).toBe(400);
    expect((await read(m, { value: 112, time: '25:00' })).status).toBe(400);
    expect((await read(m, { value: 112, time: '10:30' })).status).toBe(400); // later today: the future
  });

  it('says "already saved" for the same number on the same meter within half an hour, even when sent together', async () => {
    const m = await newMeter();
    const first = await read(m, { value: 500, time: '09:45' });
    expect(first.body.alreadySaved).toBeFalsy();
    const again = await read(m, { value: 500, time: '10:00' });
    expect(again.status).toBe(200);
    expect(again.body.alreadySaved).toBe(true);
    expect(again.body.readings).toHaveLength(1);
    // A different meter, or an hour later, is a reading of its own.
    const other = await newMeter({ kind: 'gas' });
    expect((await read(other, { value: 500, time: '09:45' })).body.readings).toHaveLength(1);
    expect((await read(m, { value: 500, date: '2026-12-06', time: '08:00' })).body.readings).toHaveLength(2);

    // Two phones at once.
    const fresh = await newMeter({ kind: 'water' });
    const [a, b] = await Promise.all([read(fresh, { value: 42 }), read(fresh, { value: 42 })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.alreadySaved, b.body.alreadySaved].filter(Boolean)).toHaveLength(1);
    expect((await t.api<HouseMeter>('GET', `/api/house/meters/${fresh.id}`)).body.readings).toHaveLength(1);
  });

  it('refuses a number that would make the meter run backwards, unless it is a meter change', async () => {
    const m = await newMeter({ kind: 'electricity', serial: 'OLD-1' });
    await read(m, { date: '2026-11-01', value: 9_000 });
    await read(m, { date: '2026-12-01', value: 9_300 });
    // Back-filling a reading between two others must fit between them.
    const tooHigh = await read(m, { date: '2026-11-15', value: 9_500 });
    expect(tooHigh.status).toBe(400);
    expect(tooHigh.body.error).toBe('higher_than_after');
    expect((await read(m, { date: '2026-11-15', value: 9_150 })).status).toBe(200);

    const lower = await read(m, { value: 15 });
    expect(lower.body.error).toBe('lower_than_before');
    expect(lower.body.message).toContain('Tue 1 Dec');

    const changed = await read(m, { value: 15, kind: 'meter-change', newSerial: 'NEW-2' });
    expect(changed.status).toBe(200);
    expect(changed.body.serial).toBe('NEW-2');
    expect(changed.body.latest).toMatchObject({ value: 15, kind: 'meter-change', usage: null });
    // Counting starts again from the new meter (half an hour later).
    houseCtx(t.app).now = () => new Date('2026-12-07T10:30:00.000Z');
    const next = await read(m, { value: 20 });
    expect(next.status).toBe(200);
    expect(next.body.latest).toMatchObject({ value: 20, usage: 5 });
  });

  it('keeps the original when a reading is corrected, marked with who corrected it and when', async () => {
    const adult = await t.addMember({ name: 'Robin', role: 'adult' });
    const m = await newMeter();
    await read(m, { date: '2026-11-01', value: 1_000 });
    const wrong = (await read(m, { date: '2026-12-01', value: 1_900 })).body.latest!;
    const fixed = await as<HouseMeter>(t, adult.cookie, 'PATCH', `/api/house/meters/${m.id}/readings/${wrong.id}`, { value: 1_290 });
    expect(fixed.status).toBe(200);
    expect(fixed.body.readings.map((r) => r.value)).toEqual([1_290, 1_000]);
    expect(fixed.body.latest).toMatchObject({ kind: 'correction', corrects: wrong.id, usage: 290, createdBy: adult.member.id });
    expect(fixed.body.corrected).toEqual([expect.objectContaining({ id: wrong.id, value: 1_900, correctedBy: adult.member.id, correctedAt: expect.any(String), correctedByReading: fixed.body.latest!.id })]);
    // A corrected reading cannot be corrected again; correct the correction instead.
    expect((await t.api('PATCH', `/api/house/meters/${m.id}/readings/${wrong.id}`, { value: 1_280 })).status).toBe(409);
    // A note alone is changed in place, not as a correction.
    const noted = await t.api<HouseMeter>('PATCH', `/api/house/meters/${m.id}/readings/${fixed.body.latest!.id}`, { note: 'From the bill' });
    expect(noted.body.corrected).toHaveLength(1);
    expect(noted.body.latest).toMatchObject({ note: 'From the bill', value: 1_290 });

    // The person who corrected it leaves the family: the history still says it was corrected.
    expect((await t.api('DELETE', `/api/members/${adult.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    const after = (await t.api<HouseMeter>('GET', `/api/house/meters/${m.id}`)).body;
    expect(after.readings.map((r) => r.value)).toEqual([1_290, 1_000]);
    expect(after.corrected).toHaveLength(1);
    expect(after.corrected[0].correctedBy).toBe(adult.member.id);
  });

  it('keeps a corrected reading in its place when other readings share its day and time', async () => {
    const m = await newMeter();
    await read(m, { date: '2026-11-01', value: 9_000 });
    const last = (await read(m, { date: '2026-12-01', value: 9_310 })).body.latest!;
    await read(m, { date: '2026-12-01', value: 15, kind: 'meter-change' });
    const fixed = await t.api<HouseMeter>('PATCH', `/api/house/meters/${m.id}/readings/${last.id}`, { value: 9_350 });
    expect(fixed.body.readings.map((r) => [r.value, r.usage])).toEqual([
      [15, null],
      [9_350, 350],
      [9_000, null],
    ]);
    // And a correction of the correction.
    const again = await t.api<HouseMeter>('PATCH', `/api/house/meters/${m.id}/readings/${fixed.body.readings[1].id}`, { value: 9_340 });
    expect(again.body.readings.map((r) => r.value)).toEqual([15, 9_340, 9_000]);
    const next = await read(m, { date: '2026-12-03', value: 25 });
    expect(next.status).toBe(200);
    expect(next.body.latest).toMatchObject({ value: 25, usage: 10 });
  });

  it('moves old readings over unchanged, at midday, typed in by hand (migration house-010)', () => {
    const db = new Database(':memory:');
    const all = house.migrations!;
    const before = all.filter((m) => m.id !== 'house-010-meter-readings');
    for (const m of before) db.exec(m.sql);
    db.prepare("INSERT INTO house_meters (id, kind, name, serial, supply_number, location, unit, created_at) VALUES ('m1', 'gas', '', '', '', '', 'm³', '2025-01-01T00:00:00.000Z')").run();
    const ins = db.prepare('INSERT INTO house_readings (id, meter_id, date, value, note, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    ins.run('r1', 'm1', '2026-10-01', 500, 'Old', '2026-10-01T09:00:00.000Z');
    ins.run('r2', 'm1', '2026-11-01', 590, '', '2026-11-01T09:00:00.000Z');
    db.exec(all.find((m) => m.id === 'house-010-meter-readings')!.sql);
    expect(db.prepare('SELECT id, date, time, value, note, source, kind, corrects_id FROM house_meter_readings ORDER BY date').all()).toEqual([
      { id: 'r1', date: '2026-10-01', time: '12:00', value: 500, note: 'Old', source: 'manual', kind: 'reading', corrects_id: null },
      { id: 'r2', date: '2026-11-01', time: '12:00', value: 590, note: '', source: 'manual', kind: 'reading', corrects_id: null },
    ]);
    // Nothing is taken away from the old table.
    expect((db.prepare('SELECT COUNT(*) AS n FROM house_readings').get() as { n: number }).n).toBe(2);
    db.close();
  });
});

/* ─────────────────────────── The address on the wall ─────────────────────────── */

describe('the address on the wall display (decision 37)', () => {
  const ADDRESS = 'Flat 2\n12 Acorn Road\nBristol\nbs1 1aa';

  it('shows nothing, the street, the postcode or everything', () => {
    expect(addressForDisplay(ADDRESS, 'hidden')).toBe('');
    expect(addressForDisplay(ADDRESS, 'street')).toBe('Acorn Road');
    expect(addressForDisplay(ADDRESS, 'postcode')).toBe('BS1 1AA');
    expect(addressForDisplay(ADDRESS, 'full')).toBe(ADDRESS);
    expect(addressForDisplay('12 Acorn Road, Bristol BS1 1AA', 'postcode')).toBe('BS1 1AA');
    expect(addressForDisplay('', 'full')).toBe('');
  });

  it('shows only a street, however the address is written, and nothing when it cannot tell', () => {
    for (const [address, street] of [
      ['12 Acorn Road', 'Acorn Road'],
      ['12/14 Acorn Road', 'Acorn Road'],
      ['No. 12 Acorn Road', 'Acorn Road'],
      ['12 Acorn Road Bristol BS1 1AA', 'Acorn Road'],
      ['12A, Acorn Road, Bristol, BS1 1AA', 'Acorn Road'],
      ['Rose Cottage, Acorn Road', 'Acorn Road'],
      ['1st Floor, 12 Acorn Road', 'Acorn Road'],
      ['12 Broadway, Bristol', 'Broadway'],
      ['Rose Cottage, The Green', 'The Green'],
      ['4 Old Farm Lane', 'Old Farm Lane'],
      ['Rose Cottage', ''],
      ['Rose Cottage Acorn Road', ''],
      ['The Old Farm House\nLittle Ham', ''],
      ['Flat 2 12 Acorn Road', ''],
      ['BS1 1AA', ''],
      // “St” at the start of a name is “Saint”, in a street or a town.
      ["7 St Mary's Row, Birmingham", "St Mary's Row"],
      ["3 St John's Hill", "St John's Hill"],
      ["4 St George's Square", "St George's Square"],
      ["5 St James's Place", "St James's Place"],
      ["6 St Peter's Court", "St Peter's Court"],
      ["7 Old St Mary's Row", "Old St Mary's Row"],
      ['12 Broadway, St Albans, AL1 1AA', 'Broadway'],
      ['12 Broadway, Bury St Edmunds', 'Broadway'],
      ['12 High St, St Albans', 'High St'],
      ['12 High St Anytown', 'High St'],
      ['Rose Cottage, High St.', 'High St.'],
      ['4 Oak Court, High Street', 'High Street'],
    ]) {
      expect(addressForDisplay(address, 'street'), address).toBe(street);
    }
  });

  it('gives a grown-up whose PIN is waiting to be checked only what everyone sees', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    await t.api('POST', '/api/house/emergency/places', { label: 'Alarm code', where: '4321' });
    await t.api('POST', '/api/house/emergency/places', { label: 'Outside tap', where: 'By the back door' });
    const places = async () => (await as<HouseEmergencyInfo>(t, jo.cookie, 'GET', '/api/house/emergency')).body.places.map((p) => p.label);
    expect(await places()).toContain('Alarm code');
    t.app.db.prepare("UPDATE members SET pin_status = 'weak' WHERE id = ?").run(jo.member.id);
    expect(await places()).toEqual(['Outside tap']);
    t.app.db.prepare("UPDATE members SET pin_status = 'ok' WHERE id = ?").run(jo.member.id);
    expect(await places()).toContain('Alarm code');
  });

  it('hides it from the display by default; a grown-up can choose what it shows; children still see it all', async () => {
    await t.api('PUT', '/api/house/emergency/address', { address: ADDRESS });
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    const display = await displayCookie(t);
    expect((await t.api<HouseSettings>('GET', '/api/house/settings')).body.displayAddress).toBe('hidden');
    expect((await as<HouseEmergencyInfo>(t, display, 'GET', '/api/house/emergency')).body.address).toBe('');
    expect((await as<HouseEmergencyInfo>(t, kid.cookie, 'GET', '/api/house/emergency')).body.address).toBe(ADDRESS);

    expect((await t.api('PATCH', '/api/house/settings', { displayAddress: 'postcode' })).status).toBe(200);
    expect((await as<HouseEmergencyInfo>(t, display, 'GET', '/api/house/emergency')).body.address).toBe('BS1 1AA');
    await t.api('PATCH', '/api/house/settings', { displayAddress: 'street' });
    expect((await as<HouseEmergencyInfo>(t, display, 'GET', '/api/house/emergency')).body.address).toBe('Acorn Road');
    expect((await t.api('PATCH', '/api/house/settings', { displayAddress: 'everything' })).status).toBe(400);
    // Only grown-ups change it.
    expect((await as(t, kid.cookie, 'PATCH', '/api/house/settings', { displayAddress: 'full' })).status).toBe(403);
    expect((await as(t, display, 'PATCH', '/api/house/settings', { displayAddress: 'full' })).status).toBe(403);
    expect((await as<HouseEmergencyInfo>(t, display, 'GET', '/api/house/emergency')).body.address).toBe('Acorn Road');
  });
});

/* ────────────────────────────────── Mortgage ────────────────────────────────── */

describe('the mortgage: the lender’s figures and Homewick’s estimate (decision 39)', () => {
  const base: BalanceEstimateInput = {
    start: { date: '2026-01-01', balance: 120_000 },
    rate: 6,
    fixedEnds: null,
    followOnRate: null,
    repayment: 'repayment',
    monthlyPayment: 1_000,
    paymentDay: 1,
    termEnds: '2046-01-01',
    payments: [],
    overpayments: [],
    today: '2026-04-15',
  };

  it('compounds monthly: interest is added each month and the payment taken off', () => {
    // Three payments (1 Feb, 1 Mar, 1 Apr) at 0.5% a month.
    let b = 120_000;
    for (let i = 0; i < 3; i++) b = b * 1.005 - 1_000;
    const est = estimateBalance(base)!;
    expect(est.months).toBe(3);
    expect(est.balance).toBeCloseTo(Math.round(b * 100) / 100, 0);
    // Interest-only: the balance stays put.
    expect(estimateBalance({ ...base, repayment: 'interest-only', monthlyPayment: null })!.balance).toBeCloseTo(120_000, 0);
    // A ticked-off payment replaces the assumed one for its month; an overpayment comes off on its day.
    const logged = estimateBalance({ ...base, payments: [{ date: '2026-03-01', amount: 1_500 }], overpayments: [{ date: '2026-02-10', amount: 2_000 }] })!;
    expect(logged.logged).toBe(1);
    expect(logged.overpaid).toBe(2_000);
    expect(logged.balance).toBeLessThan(est.balance - 2_400);
    // After the fix ends, the follow-on rate is used.
    const followOn = estimateBalance({ ...base, fixedEnds: '2026-02-15', followOnRate: 9 })!;
    expect(followOn.balance).toBeGreaterThan(est.balance);
    // Nothing to go on: no estimate rather than a made-up one.
    expect(estimateBalance({ ...base, monthlyPayment: null, termEnds: null })).toBeNull();
  });

  it('warns about the overpayment allowance in plain words', () => {
    expect(allowanceWarning(null, 0, null)).toBeNull();
    expect(allowanceWarning(null, 500, null)).toContain('10%');
    expect(allowanceWarning(10_000, 2_000, 10)).toBeNull();
    expect(allowanceWarning(10_000, 9_200, 10)).toContain('Only £800');
    expect(allowanceWarning(10_000, 10_500, 10)).toMatch(/early repayment charge/i);
  });

  it('keeps statements, regular payments and overpayments apart, defaults the allowance to 10%, and labels the estimate', async () => {
    const part = (
      await t.api<HouseMortgageView>('POST', '/api/house/mortgage/parts', {
        lender: 'Nationwide',
        startDate: '2026-06-01',
        originalLoan: 200_000,
        interestRate: 5,
        rateType: 'fixed',
        monthlyPayment: 1_169.18,
        paymentDay: 1,
        termEnds: '2051-06-01',
      })
    ).body;
    expect(part.overpaymentAllowancePct).toBe(10);
    expect(part.balance).toBe(200_000);
    expect(part.estimatedBalance).toBeLessThan(200_000);
    expect(part.estimateNote).toMatch(/estimate/i);
    const url = `/api/house/mortgage/parts/${part.id}`;

    // Tick off this month's payment twice (a double tap): one payment, at the monthly amount.
    const paid = await t.api<HouseMortgageView>('POST', `${url}/payments`, { date: '2026-12-01' });
    await t.api('POST', `${url}/payments`, { date: '2026-12-01' });
    expect(paid.body.payments).toHaveLength(1);
    expect((await t.api<HouseMortgageView>('GET', url)).body.payments).toEqual([expect.objectContaining({ date: '2026-12-01', amount: 1_169.18 })]);
    expect((await t.api('POST', `${url}/payments`, { date: '2026-12-25' })).status).toBe(400); // the future

    // An overpayment lowers Homewick's estimate, never the lender's figure.
    const over = await t.api<HouseMortgageView>('POST', `${url}/overpayments`, { amount: 19_500, date: '2026-12-02' });
    expect(over.body.balance).toBe(200_000);
    expect(over.body.balances.every((b) => b.source === 'statement')).toBe(true);
    expect(over.body.estimatedBalance!).toBeLessThan(part.estimatedBalance! - 19_000);
    expect(over.body.allowance).toMatchObject({ limit: 20_000, used: 19_500, remaining: 500 });
    expect(over.body.allowance.warning).toContain('Only £500');
    const tooMuch = await t.api<HouseMortgageView>('POST', `${url}/overpayments`, { amount: 1_000, date: TODAY });
    expect(tooMuch.body.allowance.warning).toMatch(/early repayment charge/i);

    // A statement is the lender's figure, with its date.
    const stmt = await t.api<HouseMortgageView>('POST', `${url}/balances`, { date: '2026-12-05', balance: 177_000 });
    expect(stmt.body).toMatchObject({ balance: 177_000, balanceDate: '2026-12-05' });
    expect(stmt.body.estimatedBalanceDate).toBe(TODAY);

    // Still one committed cost with subject "mortgage"; overpayments are not a regular cost.
    const costs = t.app.registry.allCosts().filter((c) => c.module === 'house' && c.subject === 'mortgage');
    expect(costs).toHaveLength(1);
    expect(costs[0]).toMatchObject({ amount: 1_169.18 });
    expect(costs[0].estimated ?? false).toBe(false);
  });

  it('reclassifies the old automatic "after overpayment" balances as estimates, keeping them (migration house-011)', () => {
    const db = new Database(':memory:');
    const all = house.migrations!;
    for (const m of all.filter((m) => m.id !== 'house-011-mortgage-payments')) db.exec(m.sql);
    const cols = (db.prepare("PRAGMA table_info('house_mortgage_balances')").all() as { name: string }[]).map((c) => c.name);
    expect(cols).not.toContain('source');
    db.prepare(
      "INSERT INTO house_mortgages (id, lender, start_date, original_loan, interest_rate, created_at) VALUES ('p1', 'Bank', '2026-01-01', 100000, 5, 'x')",
    ).run();
    db.prepare("INSERT INTO house_mortgage_balances (id, mortgage_id, date, balance, note, created_at) VALUES ('b1', 'p1', '2026-02-01', 99000, '', 'x'), ('b2', 'p1', '2026-03-01', 90000, 'After overpayment', 'x')").run();
    db.exec(all.find((m) => m.id === 'house-011-mortgage-payments')!.sql);
    expect(db.prepare('SELECT id, source FROM house_mortgage_balances ORDER BY id').all()).toEqual([
      { id: 'b1', source: 'statement' },
      { id: 'b2', source: 'estimate' },
    ]);
    db.close();
  });
});

/* ─────────────────────────────── Platform hooks ─────────────────────────────── */

describe('Recently deleted', () => {
  const trash = async () => (await t.api<DeletedItem[]>('GET', '/api/trash')).body.filter((d) => d.module === 'house');
  const restore = (title: string) =>
    trash().then((items) => {
      const item = items.find((i) => i.title.includes(title));
      expect(item, title).toBeTruthy();
      return t.api('POST', `/api/trash/${item!.id}/restore`);
    });

  it('puts back items, rooms, jobs, contacts, utilities, meters, projects and mortgages exactly once', async () => {
    const contact = (await t.api('POST', '/api/house/contacts', { name: 'Dev Patel', trade: 'Gas engineer' })).body;
    const job = (await t.api('POST', '/api/house/jobs', { title: 'Boiler service', nextDue: '2027-01-10', intervalMonths: 12, contactId: contact.id })).body;
    const item = (await t.api('POST', '/api/house/items', { name: 'Washing machine', room: 'Kitchen', price: 499 })).body;
    const util = (await t.api('POST', '/api/house/utilities', { kind: 'water', supplier: 'Bristol Water', cost: 32 })).body;
    const meter = await newMeter({ kind: 'gas', name: 'Garage' });
    await read(meter, { date: '2026-11-01', value: 10 });
    await read(meter, { date: '2026-12-01', value: 20 });
    const project = (await t.api('POST', '/api/house/projects', { name: 'New shelves', room: 'Study' })).body;
    const part = (await t.api('POST', '/api/house/mortgage/parts', { lender: 'Nationwide', startDate: '2026-06-01', originalLoan: 100_000, interestRate: 5, monthlyPayment: 600 })).body;
    await t.api('POST', `/api/house/mortgage/parts/${part.id}/overpayments`, { amount: 1_000, date: '2026-11-02' });
    await t.api('POST', `/api/house/mortgage/parts/${part.id}/payments`, { date: '2026-12-01' });
    const rooms = (await t.api<HouseSettings>('GET', '/api/house/settings')).body.rooms;
    expect(rooms).toContain('Study');

    expect((await t.api('DELETE', `/api/house/contacts/${contact.id}`)).status).toBe(200);
    expect((await t.api('GET', `/api/house/jobs/${job.id}`)).body.contactId).toBeNull();
    for (const url of [`/api/house/jobs/${job.id}`, `/api/house/items/${item.id}`, `/api/house/utilities/${util.id}`, `/api/house/meters/${meter.id}`, `/api/house/projects/${project.id}`, `/api/house/mortgage/parts/${part.id}`]) {
      expect((await t.api('DELETE', url)).status, url).toBe(200);
    }
    expect((await t.api('PATCH', '/api/house/settings', { rooms: rooms.filter((r) => r !== 'Study') })).status).toBe(200);
    expect((await trash()).length).toBe(8);

    // The job first, then its tradesperson: the restored contact links back to it.
    for (const title of ['Boiler service', 'Dev Patel', 'Washing machine', 'Bristol Water', 'Garage', 'New shelves', 'Nationwide', 'Study']) {
      expect((await restore(title)).status, title).toBe(200);
    }
    expect(await trash()).toEqual([]);
    expect((await t.api('GET', `/api/house/jobs/${job.id}`)).body.contactId).toBe(contact.id);
    expect((await t.api('GET', `/api/house/items/${item.id}`)).body.price).toBe(499);
    expect((await t.api<HouseMeter>('GET', `/api/house/meters/${meter.id}`)).body.readings).toHaveLength(2);
    const back = (await t.api<HouseMortgageView>('GET', `/api/house/mortgage/parts/${part.id}`)).body;
    expect(back.overpayments).toHaveLength(1);
    expect(back.payments).toHaveLength(1);
    expect((await t.api<HouseSettings>('GET', '/api/house/settings')).body.rooms.filter((r) => r === 'Study')).toHaveLength(1);
    // Exactly one of each: no doubles in the lists or in Money.
    expect((await t.api<unknown[]>('GET', '/api/house/contacts')).body).toHaveLength(1);
    expect((await t.api<unknown[]>('GET', '/api/house/utilities')).body).toHaveLength(1);
    expect(t.app.registry.allCosts().filter((c) => c.module === 'house' && c.subject === 'mortgage')).toHaveLength(1);

    // Deleting a room again, then adding it back by hand before restoring: the restore says no.
    await t.api('PATCH', '/api/house/settings', { rooms: rooms.filter((r) => r !== 'Study') });
    await t.api('PATCH', '/api/house/settings', { rooms });
    expect((await restore('Study')).status).toBe(409);
  });

  it('is for grown-ups: children and the display cannot see or restore house deletions', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    const display = await displayCookie(t);
    const item = (await t.api('POST', '/api/house/items', { name: 'Piano', room: 'Lounge', price: 3_000 })).body;
    await t.api('DELETE', `/api/house/items/${item.id}`);
    const [deleted] = await trash();
    const kidList = await as<DeletedItem[]>(t, kid.cookie, 'GET', '/api/trash');
    expect(kidList.body.some((d) => d.module === 'house')).toBe(false);
    expect((await as(t, kid.cookie, 'POST', `/api/trash/${deleted.id}/restore`)).status).not.toBe(200);
    expect((await as(t, display, 'GET', '/api/trash')).status).toBe(403);
    expect((await as(t, display, 'POST', `/api/trash/${deleted.id}/restore`)).status).not.toBe(200);
  });
});

describe('the activity log', () => {
  it('records house changes for grown-ups, without the address, numbers or prices', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', '/api/house/emergency/address', { address: '12 Acorn Road, Bristol BS1 1AA' });
    await t.api('POST', '/api/house/emergency/numbers', { label: 'Alarm code', number: '4321' });
    const item = (await t.api('POST', '/api/house/items', { name: 'Telly', room: 'Lounge', price: 899 })).body;
    await t.api('PATCH', `/api/house/items/${item.id}`, { price: 799, room: 'Study' });
    const m = await newMeter();
    await read(m, { value: 1234 });

    const page = (await t.api<ActivityPage>('GET', '/api/activity?module=house')).body;
    // Random ids and the times are left out of what is searched: one can happen to contain "899" or "4321".
    const text = JSON.stringify(page.entries.map(({ id: _id, at: _at, memberId: _m, recordId, url, ...rest }) => ({ ...rest, url: recordId && url ? url.split(recordId).join(':id') : url })));
    expect(page.entries.length).toBeGreaterThanOrEqual(5);
    expect(text).toContain('Telly');
    expect(text).not.toContain('Acorn');
    expect(withoutIdsOrTimes(text)).not.toContain('4321');
    expect(withoutIdsOrTimes(text)).not.toContain('899');
    expect(withoutIdsOrTimes(text)).not.toContain('799');
    const moved = page.entries.find((e) => e.action === 'updated' && e.recordType === 'house.item')!;
    expect(moved.changes).toEqual([{ field: 'Room', from: 'Lounge', to: 'Study' }]);
    // Children see none of it.
    const kidPage = (await as<ActivityPage>(t, kid.cookie, 'GET', '/api/activity')).body;
    expect(kidPage.entries.filter((e) => e.module === 'house')).toEqual([]);
  });
});

describe('search', () => {
  it('finds things, rooms, tradespeople, jobs and emergency labels for grown-ups only, never prices or numbers', async () => {
    const adult = await t.addMember({ name: 'Robin', role: 'adult' });
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('POST', '/api/house/items', { name: 'Boiler', brand: 'Worcester', room: 'Kitchen', price: 2_345 });
    await t.api('POST', '/api/house/contacts', { name: 'Boiler Bob', trade: 'Gas engineer' });
    await t.api('POST', '/api/house/jobs', { title: 'Boiler service', nextDue: '2027-01-11', intervalMonths: 12 });
    await t.api('POST', '/api/house/emergency/places', { label: 'Boiler reset switch', where: 'Behind the fridge' });
    await t.api('POST', '/api/house/emergency/numbers', { label: 'Boiler helpline', number: '0800 123 4567' });

    const hits = (await as<SearchResults>(t, adult.cookie, 'GET', '/api/search?q=boiler')).body.hits.filter((h) => h.module === 'house');
    expect(hits.map((h) => h.type).sort()).toEqual(['contact', 'emergency-number', 'item', 'job', 'place']);
    expect(hits.find((h) => h.type === 'job')!.subtitle).toBe('Upkeep · due Mon 11 Jan');
    const text = JSON.stringify(hits);
    expect(text).not.toContain('2,345');
    expect(withoutIdsOrTimes(text)).not.toContain('2345');
    expect(withoutIdsOrTimes(text)).not.toContain('0800');
    expect(text).not.toContain('fridge');
    const room = (await t.api<SearchResults>('GET', '/api/search?q=kitchen')).body.hits.find((h) => h.type === 'room');
    expect(room).toMatchObject({ title: 'Kitchen', subtitle: 'Room · 1 thing in the inventory' });

    expect((await as<SearchResults>(t, kid.cookie, 'GET', '/api/search?q=boiler')).body.hits.filter((h) => h.module === 'house')).toEqual([]);
    expect((await as(t, await displayCookie(t), 'GET', '/api/search?q=boiler')).status).toBe(403);
  });
});

describe('who may use the new routes', () => {
  it('refuses children, the display and anyone signed out', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    const display = await displayCookie(t);
    const m = await newMeter();
    const r = (await read(m, { value: 5 })).body.latest!;
    const part = (await t.api('POST', '/api/house/mortgage/parts', { lender: 'Bank', startDate: '2026-06-01', originalLoan: 100_000, interestRate: 5, monthlyPayment: 600 })).body;
    const pay = (await t.api<HouseMortgageView>('POST', `/api/house/mortgage/parts/${part.id}/payments`, { date: '2026-12-01' })).body.payments[0];
    const routes: [Method, string, unknown?][] = [
      ['POST', `/api/house/meters/${m.id}/readings`, { value: 9 }],
      ['PATCH', `/api/house/meters/${m.id}/readings/${r.id}`, { value: 6 }],
      ['DELETE', `/api/house/meters/${m.id}/readings/${r.id}`],
      ['POST', `/api/house/mortgage/parts/${part.id}/payments`, { date: '2026-11-01' }],
      ['DELETE', `/api/house/mortgage/parts/${part.id}/payments/${pay.id}`],
      ['PATCH', '/api/house/settings', { displayAddress: 'full' }],
      ['GET', `/api/house/mortgage/parts/${part.id}`],
    ];
    for (const [method, url, body] of routes) {
      expect((await as(t, kid.cookie, method, url, body)).status, `child ${method} ${url}`).toBe(403);
      expect((await as(t, display, method, url, body)).status, `display ${method} ${url}`).toBe(403);
      expect((await as(t, null, method, url, body)).status, `signed out ${method} ${url}`).toBe(401);
    }
    // Nothing changed.
    expect((await t.api<HouseMeter>('GET', `/api/house/meters/${m.id}`)).body.readings.map((x) => x.value)).toEqual([5]);
    expect((await t.api<HouseMortgageView>('GET', `/api/house/mortgage/parts/${part.id}`)).body.payments).toHaveLength(1);
  });
});
