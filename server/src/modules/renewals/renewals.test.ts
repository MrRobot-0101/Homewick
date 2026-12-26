import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnergyComparison, EnergyReference, EnergyTariff, RenewalKind, RenewalView } from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { addMonths, daysBetween, defaultReminders, isRealDate, reminderText, rollForward, stageFor, tipFor } from './advice.js';
import { KINDS, PRICE_CAP_PERIODS, RENEWAL_KINDS, TYPICAL_USAGE } from './data.js';
import { annualCost, compareEnergy, fuelCost, priceCapFor, type ReferenceSource } from './energy.js';
import { runDailyReminders } from './index.js';
import { dueReminder, energyAlert } from './jobs.js';
import { fetchSupplierTariffs, lookupRegion, mapProduct, pickProducts, postcodeParts } from './octopus.js';
import { renewalsState } from './state.js';
vi.mock('node:dns/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  return { ...original, lookup, default: { ...original, lookup } };
});
import { routeOutboundThroughFetch } from '../../test/outbound-fetch.js';

// Requests the server makes to outside addresses go to whatever `fetch` is stubbed as in these tests.
routeOutboundThroughFetch();

/* ──────────────────────────────── Test plumbing ─────────────────────────────── */

// Sunday 6 December 2026, 10:00 in London (GMT).
const NOW = new Date('2026-12-06T10:00:00.000Z');
const TODAY = '2026-12-06';

const plusDays = (days: number, from = TODAY): string => {
  const d = new Date(`${from}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

async function as<T = any>(t: TestApp, cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) {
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

type Sent = { kind: string; pref?: string; title: string; body: string; url: string; memberIds?: string[]; dedupeKey?: string };

function stubNotify(t: TestApp) {
  const send = vi.fn(async (_input: Sent) => undefined);
  t.app.services.notify = { send: send as never };
  return send;
}

const setClock = (t: TestApp, iso: string) => {
  renewalsState(t.app).now = () => new Date(iso);
};

const add = (t: TestApp, input: Record<string, unknown>) => t.api<RenewalView>('POST', '/api/renewals', input);

/* ─────────────────────────────── Octopus fixtures ───────────────────────────── */

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const product = (over: Record<string, unknown>) => ({
  code: 'VAR-22-11-01',
  direction: 'IMPORT',
  full_name: 'Flexible Octopus',
  display_name: 'Flexible Octopus',
  description: '',
  is_variable: true,
  is_green: false,
  is_tracker: false,
  is_prepay: false,
  is_business: false,
  is_restricted: false,
  term: null,
  available_from: '2023-03-28T10:35:00+01:00',
  available_to: null,
  brand: 'OCTOPUS_ENERGY',
  ...over,
});

const PRODUCTS = [
  product({}),
  product({ code: 'OE-FIX-12M-26-11-20', display_name: 'Octopus 12M Fixed', full_name: 'Octopus 12M Fixed November 2026 v1', is_variable: false, term: 12, available_from: '2026-11-20T00:00:00Z' }),
  // An older fix that is no longer on sale, a loyalty variant, and things that are not comparable.
  product({ code: 'OE-FIX-12M-26-08-01', display_name: 'Octopus 12M Fixed', is_variable: false, term: 12, available_from: '2026-08-01T00:00:00Z', available_to: '2026-11-20T00:00:00Z' }),
  product({ code: 'OE-LOYAL-FIX-12M-26-11-25', display_name: 'Loyal Octopus 12M Fixed', is_variable: false, term: 12, available_from: '2026-11-25T00:00:00Z' }),
  product({ code: 'AGILE-24-10-01', display_name: 'Agile Octopus', available_from: '2024-10-01T00:00:00Z' }),
  product({ code: 'GO-VAR-22-10-14', display_name: 'Octopus Go', available_from: '2022-10-14T00:00:00Z' }),
  product({ code: 'SILVER-25-04-15', display_name: 'Octopus Tracker', is_tracker: true }),
  product({ code: 'OUTGOING-VAR-24-10-26', display_name: 'Outgoing Octopus', direction: 'EXPORT' }),
  product({ code: 'BUS-12M-FIXED', display_name: 'Business 12M Fixed', is_variable: false, term: 12, is_business: true }),
  product({ code: 'VAR-BB-23-04-01', display_name: 'Flexible Octopus', brand: 'BULB' }),
];

const rates = (unit: number, standing: number) => ({
  direct_debit_monthly: {
    code: 'E-1R-XXX',
    standard_unit_rate_exc_vat: unit / 1.05,
    standard_unit_rate_inc_vat: unit,
    standing_charge_exc_vat: standing / 1.05,
    standing_charge_inc_vat: standing,
    online_discount_inc_vat: 0,
    dual_fuel_discount_inc_vat: 0,
    exit_fees_inc_vat: 0,
  },
});

const DETAILS: Record<string, unknown> = {
  'VAR-22-11-01': {
    code: 'VAR-22-11-01',
    display_name: 'Flexible Octopus',
    single_register_electricity_tariffs: { _C: rates(26.1, 49.2), _L: rates(27.459, 60.3) },
    single_register_gas_tariffs: { _C: rates(6.4, 33.1), _L: rates(6.52, 34.0) },
  },
  'OE-FIX-12M-26-11-20': {
    code: 'OE-FIX-12M-26-11-20',
    display_name: 'Octopus 12M Fixed',
    single_register_electricity_tariffs: { _C: rates(24.0, 48.0), _L: rates(24.9, 58.5) },
    single_register_gas_tariffs: { _C: rates(5.9, 32.0), _L: rates(6.05, 33.2) },
  },
};

/** Stub `fetch` with an Octopus-shaped API. Returns the mock so tests can count and inspect calls. */
function stubOctopus(opts: { gsp?: Record<string, string[]>; fail?: boolean; details?: Record<string, unknown> } = {}) {
  const mock = vi.fn(async (input: string | URL | Request) => {
    if (opts.fail) throw new TypeError('fetch failed');
    const url = new URL(String(input));
    if (url.hostname !== 'api.octopus.energy') throw new TypeError('fetch failed');
    if (url.pathname === '/v1/industry/grid-supply-points/') {
      const groups = opts.gsp?.[url.searchParams.get('postcode') ?? ''] ?? [];
      return json({ count: groups.length, next: null, previous: null, results: groups.map((group_id) => ({ group_id })) });
    }
    if (url.pathname === '/v1/products/') return json({ count: PRODUCTS.length, next: null, previous: null, results: PRODUCTS });
    const code = /^\/v1\/products\/([^/]+)\/$/.exec(url.pathname)?.[1];
    const detail = code ? (opts.details ?? DETAILS)[code] : undefined;
    return detail ? json(detail) : json({ detail: 'Not found.' }, 404);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

const paths = (mock: ReturnType<typeof stubOctopus>) => mock.mock.calls.map((c) => new URL(String(c[0]))).map((u) => `${u.pathname}${u.search}`);

/* ─────────────────────────────────── Tests ──────────────────────────────────── */

describe('renewals module', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
    setClock(t, NOW.toISOString());
    // Nothing in these tests may reach the real network.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await t.close();
  });

  describe('renewals CRUD', () => {
    it('creates, lists soonest first, reads, updates and deletes', async () => {
      const topics: string[] = [];
      const publish = t.app.bus.publish.bind(t.app.bus);
      t.app.bus.publish = (topic) => {
        topics.push(topic);
        publish(topic);
      };

      const mot = await add(t, { kind: 'mot', title: 'MOT — Ford Focus', renewalDate: plusDays(60) });
      const car = await add(t, {
        kind: 'car-insurance',
        title: 'Car insurance — Ford Focus',
        provider: 'Admiral',
        renewalDate: plusDays(23),
        price: 412.5,
        autoRenews: true,
        notes: 'Policy P123, £250 excess',
      });
      expect(car.status).toBe(200);
      expect(car.body).toMatchObject({
        kind: 'car-insurance',
        title: 'Car insurance — Ford Focus',
        provider: 'Admiral',
        renewalDate: plusDays(23),
        repeatMonths: 12,
        price: 412.5,
        pricePeriod: 'year',
        currency: 'GBP',
        autoRenews: true,
        remindDaysBefore: [28, 14, 3],
        memberIds: [],
        notes: 'Policy P123, £250 excess',
        archived: false,
        daysLeft: 23,
        stage: 'shop-around',
        history: [],
      });
      expect(car.body.tip).toMatch(/three to four weeks/);
      expect(car.body.compareLinks.length).toBeGreaterThanOrEqual(3);
      for (const link of car.body.compareLinks) expect(link.url).toMatch(/^https:\/\//);

      const list = await t.api<RenewalView[]>('GET', '/api/renewals');
      expect(list.body.map((r) => r.id)).toEqual([car.body.id, mot.body.id]);

      const one = await t.api<RenewalView>('GET', `/api/renewals/${car.body.id}`);
      expect(one.body).toEqual(car.body);

      const patched = await t.api<RenewalView>('PATCH', `/api/renewals/${car.body.id}`, { provider: 'Aviva', price: null, renewalDate: plusDays(90), remindDaysBefore: [7, 28, 7] });
      expect(patched.body).toMatchObject({ provider: 'Aviva', price: null, daysLeft: 90, stage: 'ok', remindDaysBefore: [28, 7], title: 'Car insurance — Ford Focus' });
      expect((await t.api<RenewalView[]>('GET', '/api/renewals')).body.map((r) => r.id)).toEqual([mot.body.id, car.body.id]);

      // Archived items leave the list unless asked for.
      await t.api('PATCH', `/api/renewals/${mot.body.id}`, { archived: true });
      expect((await t.api<RenewalView[]>('GET', '/api/renewals')).body.map((r) => r.id)).toEqual([car.body.id]);
      expect((await t.api<RenewalView[]>('GET', '/api/renewals?includeArchived=1')).body.map((r) => r.id)).toEqual([car.body.id, mot.body.id]);

      expect((await t.api('DELETE', `/api/renewals/${car.body.id}`)).body).toEqual({ ok: true });
      expect((await t.api('GET', `/api/renewals/${car.body.id}`)).status).toBe(404);
      expect((await t.api('PATCH', '/api/renewals/nope', { title: 'x' })).status).toBe(404);
      expect((await t.api('DELETE', '/api/renewals/nope')).status).toBe(404);

      // Every mutation told the clients.
      expect(topics.filter((x) => x === 'renewals')).toHaveLength(5);
    });

    it('validates input', async () => {
      const bad = async (input: Record<string, unknown>) => (await add(t, { kind: 'other', title: 'Thing', renewalDate: plusDays(10), ...input })).status;
      expect(await bad({ kind: 'yacht-insurance' })).toBe(400);
      expect(await bad({ title: '   ' })).toBe(400);
      expect(await bad({ renewalDate: '2027-02-30' })).toBe(400);
      expect(await bad({ renewalDate: 'next week' })).toBe(400);
      expect(await bad({ repeatMonths: 0 })).toBe(400);
      expect(await bad({ repeatMonths: 1.5 })).toBe(400);
      expect(await bad({ price: -1 })).toBe(400);
      expect(await bad({ pricePeriod: 'week' })).toBe(400);
      expect(await bad({ remindDaysBefore: [0] })).toBe(400);
      expect(await bad({ remindDaysBefore: [400] })).toBe(400);
      expect(await bad({ memberIds: ['nobody'] })).toBe(400);
      expect(await bad({})).toBe(200);
      const missing = await t.api('POST', '/api/renewals', { kind: 'other', title: 'No date' });
      expect(missing.status).toBe(400);
      expect(missing.body.error).toBe('validation');
    });

    it('is for grown-ups only: children and displays are refused the list and everything else', async () => {
      const robin = await t.addMember({ name: 'Robin', role: 'adult' });
      const kid = await t.addMember({ name: 'Sam', role: 'child' });
      const display = await displayCookie(t);
      const created = await as<RenewalView>(t, robin.cookie, 'POST', '/api/renewals', { kind: 'broadband', title: 'Broadband', renewalDate: plusDays(20), memberIds: [robin.member.id] });
      expect(created.status).toBe(200);
      expect(created.body.memberIds).toEqual([robin.member.id]);
      await t.api('PUT', '/api/energy/tariff', { supplier: 'E.ON Next', electricityUnitRate: 27, electricityStandingCharge: 55 });

      // A child cannot be put in charge of a bill.
      expect((await add(t, { kind: 'other', title: 'x', renewalDate: plusDays(5), memberIds: [kid.member.id] })).status).toBe(400);

      for (const cookie of [kid.cookie, display]) {
        // Refused outright, like every other grown-up route (it used to answer an empty list).
        const list = await as(t, cookie, 'GET', '/api/renewals?includeArchived=1');
        expect(list.status).toBe(403);
        expect(JSON.stringify(list.body)).not.toContain('Broadband');
        // Energy is grown-ups only too: refused, never an empty answer (the web never asks as a child).
        const tariff = await as(t, cookie, 'GET', '/api/energy/tariff');
        expect(tariff.status).toBe(403);
        expect(JSON.stringify(tariff.body)).not.toContain('E.ON');
        expect((await as(t, cookie, 'GET', '/api/energy/references')).status).toBe(403);
        expect((await as(t, cookie, 'GET', '/api/energy/price-cap')).status).toBe(403);

        expect((await as(t, cookie, 'GET', `/api/renewals/${created.body.id}`)).status).toBe(403);
        expect((await as(t, cookie, 'POST', '/api/renewals', { kind: 'other', title: 'x', renewalDate: plusDays(5) })).status).toBe(403);
        expect((await as(t, cookie, 'PATCH', `/api/renewals/${created.body.id}`, { title: 'y' })).status).toBe(403);
        expect((await as(t, cookie, 'DELETE', `/api/renewals/${created.body.id}`)).status).toBe(403);
        expect((await as(t, cookie, 'POST', `/api/renewals/${created.body.id}/renewed`, {})).status).toBe(403);
        expect((await as(t, cookie, 'PUT', '/api/energy/tariff', { supplier: 'x' })).status).toBe(403);
        expect((await as(t, cookie, 'GET', '/api/energy/comparison')).status).toBe(403);
        expect((await as(t, cookie, 'POST', '/api/energy/comparison/refresh')).status).toBe(403);
        expect((await as(t, cookie, 'PUT', '/api/energy/references/manual', { name: 'x', electricityUnitRate: 20, electricityStandingCharge: 50 })).status).toBe(403);
        expect((await as(t, cookie, 'DELETE', '/api/energy/references/manual')).status).toBe(403);
      }
      expect((await t.api('GET', `/api/renewals/${created.body.id}`)).body.title).toBe('Broadband');
      expect((await t.app.inject({ method: 'GET', url: '/api/renewals' })).statusCode).toBe(401);

      // Someone who leaves the household stops being listed as looking after it.
      await t.api('DELETE', `/api/members/${robin.member.id}`, { parentPin: TEST_PIN });
      expect((await t.api<RenewalView>('GET', `/api/renewals/${created.body.id}`)).body.memberIds).toEqual([]);
    });
  });

  describe('stages, tips and days left', () => {
    it('opens the shop-around window per kind, then due soon, then overdue', () => {
      const windows: [RenewalKind, number][] = [
        ['car-insurance', 28],
        ['home-insurance', 28],
        ['energy', 49],
        ['broadband', 30],
        ['mobile', 30],
        ['mot', 30],
        ['pet-insurance', 21],
        ['tv-licence', 21],
        ['other', 21],
      ];
      for (const [kind, opens] of windows) {
        expect(stageFor(kind, opens + 1), kind).toBe('ok');
        expect(stageFor(kind, opens), kind).toBe('shop-around');
        expect(stageFor(kind, 8), kind).toBe('shop-around');
        expect(stageFor(kind, 7), kind).toBe('due-soon');
        expect(stageFor(kind, 0), kind).toBe('due-soon');
        expect(stageFor(kind, -1), kind).toBe('overdue');
      }
      for (const kind of RENEWAL_KINDS) expect(KINDS[kind].shopFromDays).toBeGreaterThan(7);
    });

    it('gives every kind a plain tip at every stage, and honest links', () => {
      for (const kind of RENEWAL_KINDS) {
        for (const stage of ['ok', 'shop-around', 'due-soon', 'overdue'] as const) {
          for (const autoRenews of [true, false]) {
            const tip = tipFor(kind, stage, { autoRenews });
            expect(tip.length, `${kind}/${stage}`).toBeGreaterThan(30);
            // Homewick never claims to have found a price itself.
            expect(tip).not.toMatch(/we found|hearth found|cheapest quote is/i);
          }
        }
        for (const link of KINDS[kind].links) expect(link.url, kind).toMatch(/^https:\/\/[a-z0-9.-]+\//);
      }
      expect(tipFor('car-insurance', 'due-soon', { autoRenews: true })).toMatch(/renew by itself/);
      expect(tipFor('car-insurance', 'due-soon', { autoRenews: false })).toMatch(/uninsured/);
      // Past its date, something that renews by itself has most likely renewed: no "check you are still covered".
      expect(tipFor('breakdown-cover', 'overdue', { autoRenews: true })).toMatch(/most likely renewed already/);
      expect(tipFor('breakdown-cover', 'overdue', { autoRenews: true })).not.toMatch(/still covered/);
      expect(tipFor('breakdown-cover', 'overdue', { autoRenews: false })).toMatch(/still covered/);
      expect(tipFor('mot', 'ok', { autoRenews: false })).toMatch(/month \(minus a day\)/);
      expect(tipFor('energy', 'shop-around', { autoRenews: false })).toMatch(/without exit fees/);
      expect(KINDS.mot.links.map((l) => l.url)).toContain('https://www.gov.uk/check-mot-status');
      expect(KINDS['car-tax'].links[0].url).toBe('https://www.gov.uk/vehicle-tax');
      expect(KINDS.passport.links[0].url).toContain('gov.uk');
      expect(KINDS['tv-licence'].links[0].url).toContain('tvlicensing.co.uk');
    });

    it('computes days left and the stage from the household-local day', async () => {
      const cases: [number, RenewalView['stage']][] = [
        [60, 'ok'],
        [29, 'ok'],
        [28, 'shop-around'],
        [8, 'shop-around'],
        [7, 'due-soon'],
        [0, 'due-soon'],
        [-1, 'overdue'],
        [-40, 'overdue'],
      ];
      for (const [days, stage] of cases) {
        const r = await add(t, { kind: 'home-insurance', title: `Home ${days}`, renewalDate: plusDays(days) });
        expect(r.body.daysLeft, `${days}`).toBe(days);
        expect(r.body.stage, `${days}`).toBe(stage);
        expect(r.body.tip).toBe(tipFor('home-insurance', stage, { autoRenews: false }));
      }
      const energy = await add(t, { kind: 'energy', title: 'Energy deal ends', renewalDate: plusDays(45) });
      expect(energy.body.stage).toBe('shop-around');
      expect(energy.body.compareLinks.map((l) => l.label).join(' ')).toMatch(/Ofgem/);

      // 23:30 UTC on 30 June is already 1 July in London (BST).
      const july = await add(t, { kind: 'other', title: 'Summer thing', renewalDate: '2027-07-01' });
      setClock(t, '2027-06-30T22:30:00.000Z');
      expect((await t.api<RenewalView>('GET', `/api/renewals/${july.body.id}`)).body.daysLeft).toBe(1);
      setClock(t, '2027-06-30T23:30:00.000Z');
      expect((await t.api<RenewalView>('GET', `/api/renewals/${july.body.id}`)).body).toMatchObject({ daysLeft: 0, stage: 'due-soon' });
    });

    it('sets sensible default reminders for each kind', async () => {
      expect(defaultReminders('car-insurance')).toEqual([28, 14, 3]);
      expect(defaultReminders('home-insurance')).toEqual([28, 14, 3]);
      expect(defaultReminders('energy')).toEqual([49, 28, 7]);
      expect(defaultReminders('mot')).toEqual([30, 7]);
      expect(defaultReminders('broadband')).toEqual([30, 14, 3]);
      expect(defaultReminders('other')).toEqual([14, 3]);
      expect(defaultReminders('car-tax')).toEqual([14, 3]);
      for (const kind of RENEWAL_KINDS) {
        const created = await add(t, { kind, title: kind, renewalDate: plusDays(100) });
        expect(created.body.remindDaysBefore, kind).toEqual(defaultReminders(kind));
        expect(created.body.remindDaysBefore.length, kind).toBeGreaterThan(0);
      }
      // The first reminder lands inside (or at the start of) the shop-around window for the kinds where timing matters.
      for (const kind of ['car-insurance', 'home-insurance', 'energy', 'broadband', 'mobile', 'mot'] as const) {
        expect(defaultReminders(kind)[0]).toBe(KINDS[kind].shopFromDays);
      }
      // An explicit choice wins, including "no reminders".
      const quiet = await add(t, { kind: 'mot', title: 'Quiet', renewalDate: plusDays(100), remindDaysBefore: [] });
      expect(quiet.body.remindDaysBefore).toEqual([]);
      // Repeat defaults: yearly, except monthly subscriptions and ten-year passports.
      const kinds = (await t.api<RenewalView[]>('GET', '/api/renewals')).body;
      expect(kinds.find((r) => r.kind === 'subscription')!.repeatMonths).toBe(1);
      expect(kinds.find((r) => r.kind === 'passport')!.repeatMonths).toBe(120);
      expect(kinds.find((r) => r.kind === 'energy')!.repeatMonths).toBe(12);
    });
  });

  describe('marking as renewed', () => {
    it('does calendar-month arithmetic, clamping month ends', () => {
      expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
      expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
      expect(addMonths('2026-02-28', 1, 31)).toBe('2026-03-31');
      expect(addMonths('2028-02-29', 12)).toBe('2029-02-28');
      expect(addMonths('2026-11-30', 3)).toBe('2027-02-28');
      expect(addMonths('2026-12-15', 12)).toBe('2027-12-15');
      expect(addMonths('2026-08-31', 6)).toBe('2027-02-28');
      expect(addMonths('2026-05-31', 1)).toBe('2026-06-30');
      expect(rollForward('2026-09-10', 1, 10, '2026-12-06')).toBe('2026-12-10');
      expect(rollForward('2026-09-06', 1, 6, '2026-12-06')).toBe('2027-01-06');
      expect(daysBetween('2026-12-06', '2027-01-06')).toBe(31);
      expect(isRealDate('2028-02-29')).toBe(true);
      expect(isRealDate('2027-02-29')).toBe(false);
    });

    it('records history with the saving, updates provider and price, and rolls a year on', async () => {
      const car = await add(t, { kind: 'car-insurance', title: 'Car insurance', provider: 'Admiral', renewalDate: plusDays(5), price: 450 });
      const renewed = await t.api<RenewalView>('POST', `/api/renewals/${car.body.id}/renewed`, { provider: 'Aviva', price: 412 });
      expect(renewed.status).toBe(200);
      expect(renewed.body).toMatchObject({ provider: 'Aviva', price: 412, renewalDate: addMonths(plusDays(5), 12), archived: false, stage: 'ok' });
      expect(renewed.body.history).toHaveLength(1);
      expect(renewed.body.history[0]).toMatchObject({ date: plusDays(5), provider: 'Aviva', price: 412, saving: 38 });

      // A year later it went up; then once with no price given, which claims no saving either way.
      setClock(t, '2027-12-09T10:00:00.000Z');
      const dearer = await t.api<RenewalView>('POST', `/api/renewals/${car.body.id}/renewed`, { price: 440.5 });
      expect(dearer.body.history[0]).toMatchObject({ date: '2027-12-11', provider: 'Aviva', price: 440.5, saving: -28.5 });
      expect(dearer.body.renewalDate).toBe('2028-12-11');
      const silent = await t.api<RenewalView>('POST', `/api/renewals/${car.body.id}/renewed`, {});
      expect(silent.body.history[0]).toMatchObject({ date: '2028-12-11', provider: 'Aviva', price: 440.5, saving: null });
      expect(silent.body.history.map((h) => h.date)).toEqual(['2028-12-11', '2027-12-11', '2026-12-11']);
      expect(silent.body.price).toBe(440.5);

      // No previous price → nothing to compare with.
      const mot = await add(t, { kind: 'mot', title: 'MOT', renewalDate: '2027-12-10' });
      const done = await t.api<RenewalView>('POST', `/api/renewals/${mot.body.id}/renewed`, { price: 54.85, provider: 'Kwik Fit' });
      expect(done.body.history[0]).toMatchObject({ price: 54.85, saving: null, provider: 'Kwik Fit' });
      expect(done.body.price).toBe(54.85);
    });

    it('keeps the real day of the month across short months', async () => {
      setClock(t, '2026-01-20T10:00:00.000Z');
      const sub = await add(t, { kind: 'subscription', title: 'Film club', renewalDate: '2026-01-31', repeatMonths: 1, price: 9.99, pricePeriod: 'month' });
      const dates: string[] = [];
      for (const now of ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']) {
        setClock(t, `${now}T10:00:00.000Z`);
        dates.push((await t.api<RenewalView>('POST', `/api/renewals/${sub.body.id}/renewed`, { price: 9.99 })).body.renewalDate);
      }
      expect(dates).toEqual(['2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']);

      // A leap-day policy comes back to 29 February when there is one.
      const leap = await add(t, { kind: 'home-insurance', title: 'Home', renewalDate: '2028-02-29' });
      setClock(t, '2028-02-20T10:00:00.000Z');
      expect((await t.api<RenewalView>('POST', `/api/renewals/${leap.body.id}/renewed`, {})).body.renewalDate).toBe('2029-02-28');
      setClock(t, '2031-02-20T10:00:00.000Z');
      const again = await t.api<RenewalView>('POST', `/api/renewals/${leap.body.id}/renewed`, {});
      // Three years overdue: it skips straight to the next date still ahead.
      expect(again.body.renewalDate).toBe('2031-02-28');
      setClock(t, '2031-03-01T10:00:00.000Z');
      expect((await t.api<RenewalView>('POST', `/api/renewals/${leap.body.id}/renewed`, {})).body.renewalDate).toBe('2032-02-29');
    });

    it('archives a one-off, and honours an explicit next date', async () => {
      const passport = await add(t, { kind: 'passport', title: "Sam's passport", renewalDate: plusDays(40), repeatMonths: null, price: 61.5 });
      const done = await t.api<RenewalView>('POST', `/api/renewals/${passport.body.id}/renewed`, { price: 64 });
      expect(done.body).toMatchObject({ archived: true, renewalDate: plusDays(40), price: 64 });
      expect(done.body.history[0]).toMatchObject({ saving: -2.5 });
      expect((await t.api<RenewalView[]>('GET', '/api/renewals')).body).toEqual([]);
      // Archived things are finished with until someone restores them.
      expect((await t.api('POST', `/api/renewals/${passport.body.id}/renewed`, {})).status).toBe(400);

      const oneOff = await add(t, { kind: 'broadband', title: 'Broadband', renewalDate: plusDays(10), repeatMonths: null });
      const moved = await t.api<RenewalView>('POST', `/api/renewals/${oneOff.body.id}/renewed`, { nextRenewalDate: '2028-06-17', provider: 'Zen' });
      expect(moved.body).toMatchObject({ archived: false, renewalDate: '2028-06-17', provider: 'Zen' });
      expect((await t.api('POST', `/api/renewals/${oneOff.body.id}/renewed`, { nextRenewalDate: '2028-06-17' })).status).toBe(400);
      expect((await t.api('POST', `/api/renewals/${oneOff.body.id}/renewed`, { nextRenewalDate: 'soon' })).status).toBe(400);
      expect((await t.api('POST', '/api/renewals/nope/renewed', {})).status).toBe(404);
    });

    it('says when the term had already been marked, so nothing was saved', async () => {
      const car = (await add(t, { kind: 'car-insurance', title: 'Car insurance', renewalDate: plusDays(5), price: 450 })).body;
      const first = await t.api<RenewalView>('POST', `/api/renewals/${car.id}/renewed`, { renewing: car.renewalDate });
      expect(first.body.alreadyRenewed).toBeUndefined();
      const second = await t.api<RenewalView>('POST', `/api/renewals/${car.id}/renewed`, { renewing: car.renewalDate, price: 512 });
      expect(second.body).toMatchObject({ alreadyRenewed: true, price: 450, renewalDate: first.body.renewalDate });
    });

    it('moves the same date on in Vehicles on Free too, so no reminder is left behind', async () => {
      const due = plusDays(5);
      const v = (await t.api<{ id: string }>('POST', '/api/vehicles', { nickname: 'Polo', fuel: 'petrol' })).body;
      await t.api('POST', `/api/vehicles/${v.id}/dates`, { kind: 'insurance', dueDate: due, cost: 450, costPeriod: 'year' });
      const car = (await add(t, { kind: 'car-insurance', title: 'Car insurance', renewalDate: due, price: 450 })).body;
      const inVehicles = async () => (await t.api<{ keyDates: { dueDate: string; cost: number }[] }>('GET', `/api/vehicles/${v.id}`)).body.keyDates.map((d) => [d.dueDate, d.cost]);
      t.app.entitlements.removeLicences();
      expect((await t.api('POST', `/api/renewals/${car.id}/renewed`, { price: 500 })).status).toBe(200);
      const [[next]] = await inVehicles();
      expect(next > due).toBe(true);
    });
  });

  describe('energy maths', () => {
    const tariff = (over: Partial<EnergyTariff> = {}): EnergyTariff => ({
      supplier: 'E.ON Next',
      tariffName: 'Next Flex',
      type: 'variable',
      fixedUntil: null,
      electricityUnitRate: 30,
      electricityStandingCharge: 60,
      gasUnitRate: 7,
      gasStandingCharge: 30,
      annualElectricityKwh: 3000,
      annualGasKwh: 10000,
      exitFee: 0,
      updatedAt: null,
      ...over,
    });
    const source = (over: Partial<ReferenceSource>): ReferenceSource => ({
      id: 'ref',
      name: 'Reference',
      source: 'supplier',
      electricityUnitRate: 28,
      electricityStandingCharge: 55,
      gasUnitRate: 6.5,
      gasStandingCharge: 31,
      asOf: TODAY,
      url: null,
      ...over,
    });
    const run = (t0: EnergyTariff | null, sources: ReferenceSource[], today = TODAY) => compareEnergy({ tariff: t0, sources, today, checkedAt: null });

    it('prices a year as unit rate × kWh + standing charge × 365, per fuel', () => {
      expect(fuelCost(30, 60, 3000)).toBeCloseTo(900 + 219, 6);
      const rates = { electricityUnitRate: 30, electricityStandingCharge: 60, gasUnitRate: 7, gasStandingCharge: 30 };
      expect(annualCost(rates, { electricityKwh: 3000, gasKwh: 10000 }, true)).toBe(1928.5); // 1119 + 700 + 109.5
      expect(annualCost(rates, { electricityKwh: 3000, gasKwh: 10000 }, false)).toBe(1119);
      expect(annualCost({ ...rates, gasUnitRate: null, gasStandingCharge: null }, { electricityKwh: 3000, gasKwh: 10000 }, true)).toBe(1119);

      // The bundled cap rows reproduce Ofgem's headline typical-household figures.
      const usage = { electricityKwh: TYPICAL_USAGE.electricityKwh, gasKwh: TYPICAL_USAGE.gasKwh };
      expect(Math.round(annualCost(PRICE_CAP_PERIODS.find((p) => p.label === 'Jan–Mar 2026')!, usage, true))).toBe(1758);
      expect(Math.round(annualCost(PRICE_CAP_PERIODS.find((p) => p.label === 'Oct–Dec 2025')!, usage, true))).toBe(1755);
    });

    it('compares both fuels with the household usage', () => {
      const c = run(tariff(), [source({})]);
      expect(c.available).toBe(true);
      expect(c.currentAnnualCost).toBe(1928.5);
      // 28×3000/100 + 55×3.65 = 1040.75; 6.5×10000/100 + 31×3.65 = 763.15
      expect(c.references[0].annualCost).toBe(1803.9);
      expect(c.references[0].saving).toBe(124.6);
      expect(c.verdict).toBe('switch');
      expect(c.message).toContain('£125 a year cheaper');
      expect(c.message).toContain('your usage');
      expect(c.compareLinks.length).toBeGreaterThan(2);
    });

    it('falls back to typical usage, and to electricity only when there is no gas', () => {
      const typical = run(tariff({ annualElectricityKwh: null, annualGasKwh: null }), [source({})]);
      // 30×2700/100 + 219 = 1029; 7×11500/100 + 109.5 = 914.5
      expect(typical.currentAnnualCost).toBe(1943.5);
      expect(typical.message).toContain('typical usage');

      const electricOnly = run(tariff({ gasUnitRate: null, gasStandingCharge: null }), [source({})]);
      expect(electricOnly.currentAnnualCost).toBe(1119);
      // The reference's gas prices are ignored: like for like.
      expect(electricOnly.references[0].annualCost).toBe(1040.75);
      expect(electricOnly.references[0].saving).toBe(78.25);

      // A reference with no gas price is compared on electricity, the gas half of the bill staying as it is.
      const noGasRef = run(tariff(), [source({ gasUnitRate: null, gasStandingCharge: null })]);
      expect(noGasRef.references[0].annualCost).toBe(1850.25); // 1040.75 + 809.5
      expect(noGasRef.references[0].saving).toBe(78.25);
    });

    it('takes exit fees off the saving — except in the last 49 days of a fix', () => {
      const fixedFar = run(tariff({ type: 'fixed', fixedUntil: plusDays(200), exitFee: 100 }), [source({})]);
      expect(fixedFar.references[0].saving).toBe(24.6);
      expect(fixedFar.verdict).toBe('stay');

      const fixedNear = run(tariff({ type: 'fixed', fixedUntil: plusDays(49), exitFee: 100 }), [source({})]);
      expect(fixedNear.references[0].saving).toBe(124.6);
      expect(fixedNear.verdict).toBe('switch');

      const justOutside = run(tariff({ type: 'fixed', fixedUntil: plusDays(50), exitFee: 100 }), [source({})]);
      expect(justOutside.references[0].saving).toBe(24.6);

      const big = run(tariff({ type: 'fixed', fixedUntil: plusDays(200), exitFee: 60 }), [source({})]);
      expect(big.verdict).toBe('switch'); // 64.60 after fees
      expect(big.message).toContain('after £60 in exit fees');
    });

    it('draws the verdict lines where it says it does', () => {
      const cap = (over: Partial<ReferenceSource> = {}) => source({ id: 'price-cap', name: 'Ofgem price cap (Test)', source: 'price-cap', ...over });
      // A supplier reference has to beat the tariff by MORE than £50 after fees.
      const electricity = (unit: number) => source({ electricityUnitRate: unit, electricityStandingCharge: 60, gasUnitRate: 7, gasStandingCharge: 30 });
      expect(run(tariff(), [electricity(28.3)]).references[0].saving).toBe(51);
      expect(run(tariff(), [electricity(28.3)]).verdict).toBe('switch');
      expect(run(tariff(), [electricity(28.34)]).references[0].saving).toBe(49.8);
      expect(run(tariff(), [electricity(28.34)]).verdict).toBe('stay');
      const exactly50 = run(tariff({ annualElectricityKwh: 5000 }), [electricity(29)]);
      expect(exactly50.references[0].saving).toBe(50);
      expect(exactly50.verdict).toBe('stay');

      // A hand-entered quote counts like a supplier's.
      expect(run(tariff(), [source({ id: 'manual', source: 'manual', name: 'Quote from EDF' })]).message).toContain('Quote from EDF would cost about £125 a year less');

      // The price cap undercutting the tariff is a reason to check, never to "switch".
      const capOnly = run(tariff(), [cap()]);
      expect(capOnly.verdict).toBe('check');
      expect(capOnly.message).toContain('£125 a year more than the Ofgem price cap');
      // …and a cap that is dearer overall is no reason to do anything.
      expect(run(tariff(), [cap({ electricityUnitRate: 33 })]).verdict).toBe('stay');

      // A fix ending within 49 days is a reason to check, even when nothing is cheaper.
      const dear = cap({ electricityUnitRate: 40 });
      expect(run(tariff({ type: 'fixed', fixedUntil: plusDays(49) }), [dear]).verdict).toBe('check');
      expect(run(tariff({ type: 'fixed', fixedUntil: plusDays(49) }), [dear]).message).toContain('ends in 49 days');
      expect(run(tariff({ type: 'fixed', fixedUntil: plusDays(50) }), [dear]).verdict).toBe('stay');
      expect(run(tariff({ type: 'fixed', fixedUntil: plusDays(-3) }), [dear]).message).toContain('fixed deal ended on');
      expect(run(tariff({ type: 'fixed', fixedUntil: plusDays(-3) }), [dear]).verdict).toBe('check');

      const stay = run(tariff(), [dear, electricity(31)]);
      expect(stay.verdict).toBe('stay');
      expect(stay.message).toContain('not the whole market');
      expect(stay.references.every((r) => r.saving < 0)).toBe(true);

      // No tariff yet: nothing to judge, but the references still show what a typical home would pay.
      const none = run(null, [cap()]);
      expect(none).toMatchObject({ available: false, currentAnnualCost: null, verdict: 'stay' });
      expect(none.references[0].saving).toBe(0);
      expect(none.references[0].annualCost).toBe(annualCost(cap(), { electricityKwh: 2700, gasKwh: 11500 }, true));
      expect(run(tariff({ electricityUnitRate: null, electricityStandingCharge: null }), [cap()]).available).toBe(false);
    });

    it('picks the cap period in force and flags bundled figures that are out of date', () => {
      expect(priceCapFor('2026-02-10')).toMatchObject({ period: { label: 'Jan–Mar 2026' }, stale: false });
      expect(priceCapFor('2025-11-10')).toMatchObject({ period: { label: 'Oct–Dec 2025' }, stale: false });
      // Out of date from the day after the period ends.
      expect(priceCapFor('2026-03-31')).toMatchObject({ period: { label: 'Jan–Mar 2026' }, stale: false });
      expect(priceCapFor('2026-04-01')).toMatchObject({ period: { label: 'Jan–Mar 2026' }, stale: true });
      expect(priceCapFor(TODAY)!.stale).toBe(true);
      expect(priceCapFor('2026-06-01', [])).toBeNull();

      const stale = run(tariff(), [source({ id: 'price-cap', name: 'Ofgem price cap (Jan–Mar 2026)', source: 'price-cap', staleSince: 'Jan–Mar 2026' })]);
      expect(stale.message).toContain('Jan–Mar 2026 and are out of date');
      expect(stale.message).toContain('last price cap Homewick knows about');
    });
  });

  describe('energy over HTTP', () => {
    const BILL = {
      supplier: 'E.ON Next',
      tariffName: 'Next Flex',
      type: 'variable',
      electricityUnitRate: 30,
      electricityStandingCharge: 60,
      gasUnitRate: 7,
      gasStandingCharge: 30,
      annualElectricityKwh: 3000,
      annualGasKwh: 10000,
    };

    it('stores the single household tariff, merging and validating', async () => {
      expect((await t.api('GET', '/api/energy/tariff')).body).toBeNull();
      const empty = await t.api<EnergyComparison>('GET', '/api/energy/comparison');
      expect(empty.body).toMatchObject({ available: false, tariff: null, verdict: 'stay', checkedAt: null });
      expect(empty.body.references.map((r) => r.source)).toEqual(['price-cap']);
      expect(empty.body.compareLinks.length).toBeGreaterThan(2);

      const saved = await t.api<EnergyTariff>('PUT', '/api/energy/tariff', BILL);
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ ...BILL, fixedUntil: null, exitFee: 0 });
      expect(saved.body.updatedAt).toBe(NOW.toISOString());

      // A later partial save keeps the rest.
      const fixed = await t.api<EnergyTariff>('PUT', '/api/energy/tariff', { type: 'fixed', fixedUntil: '2027-09-30', exitFee: 75 });
      expect(fixed.body).toMatchObject({ supplier: 'E.ON Next', electricityUnitRate: 30, type: 'fixed', fixedUntil: '2027-09-30', exitFee: 75 });
      // Going back to variable drops the end date.
      expect((await t.api<EnergyTariff>('PUT', '/api/energy/tariff', { type: 'variable' })).body.fixedUntil).toBeNull();
      // No gas at home.
      const noGas = await t.api<EnergyTariff>('PUT', '/api/energy/tariff', { gasUnitRate: null, gasStandingCharge: null });
      expect(noGas.body).toMatchObject({ gasUnitRate: null, gasStandingCharge: null });

      const bad = async (input: Record<string, unknown>) => (await t.api('PUT', '/api/energy/tariff', input)).status;
      expect(await bad({ electricityUnitRate: 0.27 })).toBe(400); // pounds, not pence
      expect(await bad({ electricityStandingCharge: 0.6 })).toBe(400);
      expect(await bad({ electricityUnitRate: -3 })).toBe(400);
      expect(await bad({ gasUnitRate: 6.2 })).toBe(400); // half a pair
      expect(await bad({ electricityUnitRate: null })).toBe(400);
      expect(await bad({ fixedUntil: '2027-13-01', type: 'fixed' })).toBe(400);
      expect(await bad({ type: 'tracker' })).toBe(400);
      expect(await bad({ exitFee: -5 })).toBe(400);
      expect(await bad({ annualElectricityKwh: 0 })).toBe(400);
      expect((await t.api<EnergyTariff>('GET', '/api/energy/tariff')).body).toMatchObject({ electricityUnitRate: 30, gasUnitRate: null });
    });

    it('compares against the bundled price cap and says when it is out of date', async () => {
      await t.api('PUT', '/api/energy/tariff', BILL);
      const c = (await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body;
      expect(c.available).toBe(true);
      expect(c.currentAnnualCost).toBe(1928.5);
      expect(c.references).toHaveLength(1);
      const cap = c.references[0];
      expect(cap).toMatchObject({
        id: 'price-cap',
        name: 'Ofgem price cap (Jan–Mar 2026)',
        source: 'price-cap',
        electricityUnitRate: 27.69,
        electricityStandingCharge: 54.75,
        gasUnitRate: 5.93,
        gasStandingCharge: 35.09,
        asOf: '2026-01-01',
        url: 'https://www.ofgem.gov.uk/energy-price-cap',
      });
      // 27.69×30 + 54.75×3.65 + 5.93×100 + 35.09×3.65
      expect(cap.annualCost).toBe(1751.62);
      expect(cap.saving).toBe(176.88);
      expect(c.verdict).toBe('check');
      expect(c.message).toContain('out of date');
      expect(c.message).toContain('Ofgem');

      // While the cap period is current, no such warning.
      setClock(t, '2026-02-10T10:00:00.000Z');
      expect((await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body.message).not.toContain('out of date');

      // The cap covers Great Britain only.
      t.app.settings.patch({ bankHolidayRegion: 'northern-ireland' });
      const ni = (await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body;
      expect(ni.references).toEqual([]);
      expect(ni.verdict).toBe('stay');
      expect(ni.message).toContain('Great Britain only');
    });

    it('takes a hand-entered reference: a quote, or the current cap figures', async () => {
      await t.api('PUT', '/api/energy/tariff', BILL);
      const quote = await t.api<EnergyReference>('PUT', '/api/energy/references/manual', {
        name: 'EDF quote, 12 month fix',
        electricityUnitRate: 25.5,
        electricityStandingCharge: 50,
        gasUnitRate: 6,
        gasStandingCharge: 30,
        url: 'https://www.edfenergy.com/quote/abc',
      });
      expect(quote.status).toBe(200);
      // 25.5×30 + 50×3.65 + 6×100 + 30×3.65 = 765 + 182.5 + 600 + 109.5
      expect(quote.body).toMatchObject({ id: 'manual', source: 'manual', name: 'EDF quote, 12 month fix', annualCost: 1657, saving: 271.5, asOf: TODAY, url: 'https://www.edfenergy.com/quote/abc' });

      const c = (await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body;
      expect(c.references.map((r) => r.id)).toEqual(['price-cap', 'manual']);
      expect(c.verdict).toBe('switch');
      expect(c.message).toContain('EDF quote, 12 month fix would cost about £272 a year less');
      expect((await t.api<EnergyReference[]>('GET', '/api/energy/references')).body).toEqual(c.references);

      // Typing in the current cap replaces the bundled (stale) one, and is treated as the cap: "check", not "switch".
      const cap = await t.api<EnergyReference>('PUT', '/api/energy/references/manual', {
        name: 'Ofgem price cap (Oct–Dec 2026)',
        electricityUnitRate: 26,
        electricityStandingCharge: 52,
        gasUnitRate: 6.1,
        gasStandingCharge: 33,
        asOf: '2026-10-01',
        isPriceCap: true,
      });
      expect(cap.body).toMatchObject({ id: 'manual', source: 'price-cap', asOf: '2026-10-01', url: 'https://www.ofgem.gov.uk/energy-price-cap' });
      const withCap = (await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body;
      expect(withCap.references.map((r) => r.name)).toEqual(['Ofgem price cap (Oct–Dec 2026)']);
      expect(withCap.verdict).toBe('check');
      expect(withCap.message).not.toContain('out of date');

      const bad = async (input: Record<string, unknown>) =>
        (await t.api('PUT', '/api/energy/references/manual', { name: 'Q', electricityUnitRate: 25, electricityStandingCharge: 50, ...input })).status;
      expect(await bad({ name: '' })).toBe(400);
      expect(await bad({ electricityUnitRate: 0.25 })).toBe(400);
      expect(await bad({ gasUnitRate: 6 })).toBe(400);
      expect(await bad({ url: 'javascript:alert(1)' })).toBe(400);
      expect(await bad({})).toBe(200);

      expect((await t.api('DELETE', '/api/energy/references/manual')).body).toEqual({ ok: true });
      expect((await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body.references.map((r) => r.id)).toEqual(['price-cap']);
    });
  });

  describe('supplier tariffs (Octopus public API)', () => {
    it('recognises postcodes and only sends as much as it needs to', async () => {
      expect(postcodeParts('bs1 4dj')).toEqual({ outward: 'BS1', full: 'BS1 4DJ' });
      expect(postcodeParts('SW1A1AA')).toEqual({ outward: 'SW1A', full: 'SW1A 1AA' });
      expect(postcodeParts('M1')).toEqual({ outward: 'M1', full: null });
      expect(postcodeParts('')).toBeNull();
      expect(postcodeParts('90210')).toBeNull();

      const mock = stubOctopus({ gsp: { BS1: ['_L'], TD15: ['_F', '_N'], 'TD15 1AB': ['_N'] } });
      expect(await lookupRegion('BS1 4DJ')).toBe('_L');
      expect(paths(mock)).toEqual(['/v1/industry/grid-supply-points/?postcode=BS1']);
      // An outward code that straddles two regions needs the whole postcode.
      expect(await lookupRegion('td15 1ab')).toBe('_N');
      expect(paths(mock).slice(1)).toEqual(['/v1/industry/grid-supply-points/?postcode=TD15', '/v1/industry/grid-supply-points/?postcode=TD15+1AB'].map((p) => p.replace('+', '%20')));
      // An outward code with no region at all ends there: the whole postcode is not sent.
      const before = mock.mock.calls.length;
      expect(await lookupRegion('ZZ9 9ZZ')).toBeNull();
      expect(paths(mock).slice(before)).toEqual(['/v1/industry/grid-supply-points/?postcode=ZZ9']);
      expect(await lookupRegion('not a postcode')).toBeNull();
    });

    it('picks the standard variable tariff and the current 12-month fix', () => {
      const { variable, fixed } = pickProducts(PRODUCTS, NOW);
      expect(variable?.code).toBe('VAR-22-11-01');
      expect(fixed?.code).toBe('OE-FIX-12M-26-11-20');
      expect(pickProducts([], NOW)).toEqual({ variable: null, fixed: null });
      expect(pickProducts([null, 'x', { code: 5 }], NOW)).toEqual({ variable: null, fixed: null });
      // Before the new fix went on sale, the older one was the pick.
      expect(pickProducts(PRODUCTS, new Date('2026-09-01T00:00:00Z')).fixed?.code).toBe('OE-FIX-12M-26-08-01');
    });

    it('maps a product to the region\'s direct-debit rates including VAT', async () => {
      const meta = { code: 'VAR-22-11-01', displayName: 'Flexible Octopus', isVariable: true };
      expect(mapProduct(DETAILS['VAR-22-11-01'], meta, '_L')).toEqual({
        id: 'octopus-variable',
        name: 'Flexible Octopus',
        productCode: 'VAR-22-11-01',
        fixed: false,
        electricityUnitRate: 27.46,
        electricityStandingCharge: 60.3,
        gasUnitRate: 6.52,
        gasStandingCharge: 34,
      });
      // No gas tariff for the product, or for the region: electricity only.
      expect(mapProduct({ single_register_electricity_tariffs: { _L: rates(25, 50) } }, meta, '_L')).toMatchObject({ gasUnitRate: null, gasStandingCharge: null });
      // Wrong region, wrong payment method, nonsense values → nothing.
      expect(mapProduct(DETAILS['VAR-22-11-01'], meta, '_P')).toBeNull();
      expect(mapProduct({ single_register_electricity_tariffs: { _L: { varying: rates(25, 50).direct_debit_monthly } } }, meta, '_L')).toBeNull();
      expect(mapProduct({ single_register_electricity_tariffs: { _L: rates(Number.NaN, 50) } }, meta, '_L')).toBeNull();
      expect(mapProduct({ single_register_electricity_tariffs: { _L: rates(2500, 50) } }, meta, '_L')).toBeNull();
      expect(mapProduct('<html>', meta, '_L')).toBeNull();

      stubOctopus();
      const snapshot = await fetchSupplierTariffs('_L', NOW);
      expect(snapshot?.region).toBe('_L');
      expect(snapshot?.tariffs.map((x) => [x.id, x.name, x.electricityUnitRate, x.gasUnitRate])).toEqual([
        ['octopus-variable', 'Flexible Octopus', 27.46, 6.52],
        ['octopus-fixed-12m', 'Octopus 12M Fixed', 24.9, 6.05],
      ]);
      // An unknown region falls back to the default one rather than failing.
      expect((await fetchSupplierTariffs('_Z', NOW))?.region).toBe('_C');
    });

    it('fails soft: network down, bad JSON or a missing product never throw', async () => {
      stubOctopus({ fail: true });
      expect(await fetchSupplierTariffs('_L', NOW)).toBeNull();

      vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502 })));
      expect(await fetchSupplierTariffs('_L', NOW)).toBeNull();
      vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })));
      expect(await fetchSupplierTariffs('_L', NOW)).toBeNull();
      vi.stubGlobal('fetch', vi.fn(async () => json({ results: 'nope' })));
      expect(await fetchSupplierTariffs('_L', NOW)).toBeNull();

      // One product's detail missing: the other still comes through.
      stubOctopus({ details: { 'VAR-22-11-01': DETAILS['VAR-22-11-01'] } });
      expect((await fetchSupplierTariffs('_L', NOW))?.tariffs.map((x) => x.id)).toEqual(['octopus-variable']);
    });

    it('reads only answers of a sensible size from the API itself, and cuts a very long name', async () => {
      const mock = stubOctopus({ details: { ...DETAILS, 'VAR-22-11-01': { ...(DETAILS['VAR-22-11-01'] as object), display_name: `Flexible Octopus ${'x'.repeat(500)}` } } });
      const snapshot = await fetchSupplierTariffs('_L', NOW);
      expect(snapshot!.tariffs[0].name).toHaveLength(80);
      for (const call of mock.mock.calls) expect((call as unknown[])[1]).toMatchObject({ redirect: 'error' });

      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ results: PRODUCTS, padding: 'x'.repeat(6 * 1024 * 1024) }), { status: 200 })));
      expect(await fetchSupplierTariffs('_L', NOW)).toBeNull();
    });

    it('adds supplier references on refresh, for the household region, and caches them for a day', async () => {
      t.app.settings.patch({ postcode: 'BS1 4DJ' });
      await t.api('PUT', '/api/energy/tariff', { electricityUnitRate: 30, electricityStandingCharge: 60, gasUnitRate: 7, gasStandingCharge: 30, annualElectricityKwh: 3000, annualGasKwh: 10000 });

      // Network down: the comparison still answers, without supplier figures.
      setClock(t, '2026-12-06T09:45:00.000Z');
      const offline = await t.api<EnergyComparison>('POST', '/api/energy/comparison/refresh');
      expect(offline.status).toBe(200);
      expect(offline.body.references.map((r) => r.source)).toEqual(['price-cap']);
      expect(offline.body.checkedAt).toBeNull();

      const mock = stubOctopus({ gsp: { BS1: ['_L'] } });
      // A failed fetch is left alone for a minute.
      await t.api('POST', '/api/energy/comparison/refresh');
      expect(mock).not.toHaveBeenCalled();
      setClock(t, NOW.toISOString());
      const fresh = await t.api<EnergyComparison>('POST', '/api/energy/comparison/refresh');
      expect(fresh.body.references.map((r) => [r.id, r.source])).toEqual([
        ['price-cap', 'price-cap'],
        ['octopus-variable', 'supplier'],
        ['octopus-fixed-12m', 'supplier'],
      ]);
      const fix = fresh.body.references[2];
      // South West (_L) prices: 24.9×30 + 58.5×3.65 + 6.05×100 + 33.2×3.65
      expect(fix).toMatchObject({ name: 'Octopus 12M Fixed', electricityUnitRate: 24.9, electricityStandingCharge: 58.5, gasUnitRate: 6.05, gasStandingCharge: 33.2, annualCost: 1686.71, saving: 241.79, asOf: TODAY });
      expect(fix.url).toMatch(/^https:\/\/octopus\.energy\//);
      expect(fresh.body.verdict).toBe('switch');
      expect(fresh.body.message).toContain('Octopus 12M Fixed is about £242 a year cheaper');
      expect(fresh.body.checkedAt).toBe(NOW.toISOString());
      expect(paths(mock)).toEqual([
        '/v1/industry/grid-supply-points/?postcode=BS1',
        '/v1/products/?is_business=false&is_prepay=false&page_size=100',
        '/v1/products/VAR-22-11-01/',
        '/v1/products/OE-FIX-12M-26-11-20/',
      ]);

      // Cached: reads never fetch, and a refresh straight afterwards does not either.
      const calls = mock.mock.calls.length;
      expect((await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body.references).toHaveLength(3);
      await t.api('POST', '/api/energy/comparison/refresh');
      expect(mock.mock.calls.length).toBe(calls);

      // Twenty minutes on, an explicit refresh fetches prices again — but the region is remembered.
      setClock(t, '2026-12-06T10:20:00.000Z');
      await t.api('POST', '/api/energy/comparison/refresh');
      expect(paths(mock).slice(calls)).toEqual(['/v1/products/?is_business=false&is_prepay=false&page_size=100', '/v1/products/VAR-22-11-01/', '/v1/products/OE-FIX-12M-26-11-20/']);

      // The network going away later leaves yesterday's prices in place…
      stubOctopus({ fail: true });
      setClock(t, '2026-12-07T12:00:00.000Z');
      const stale = await t.api<EnergyComparison>('POST', '/api/energy/comparison/refresh');
      expect(stale.body.references).toHaveLength(3);
      expect(stale.body.references[2].asOf).toBe(TODAY);
      // …but not for ever: after a week they are dropped rather than passed off as current.
      setClock(t, '2026-12-14T12:00:00.000Z');
      expect((await t.api<EnergyComparison>('GET', '/api/energy/comparison')).body.references.map((r) => r.source)).toEqual(['price-cap']);
    });

    it('lets the button try again a minute after a failed fetch', async () => {
      await t.api('PUT', '/api/energy/tariff', { electricityUnitRate: 30, electricityStandingCharge: 60 });
      stubOctopus({ fail: true });
      setClock(t, '2026-12-06T09:45:00.000Z');
      await t.api('POST', '/api/energy/comparison/refresh');
      stubOctopus();
      setClock(t, '2026-12-06T09:47:00.000Z');
      const c = await t.api<EnergyComparison>('POST', '/api/energy/comparison/refresh');
      expect(c.body.references.map((r) => r.source)).toContain('supplier');
    });

    it('uses the default region when the household has no postcode', async () => {
      await t.api('PUT', '/api/energy/tariff', { electricityUnitRate: 30, electricityStandingCharge: 60 });
      const mock = stubOctopus();
      const c = await t.api<EnergyComparison>('POST', '/api/energy/comparison/refresh');
      expect(paths(mock)[0]).toContain('/v1/products/');
      // London (_C) electricity, compared on electricity alone because the household has no gas.
      expect(c.body.references.find((r) => r.id === 'octopus-variable')).toMatchObject({ electricityUnitRate: 26.1, annualCost: 884.28 });
    });
  });

  describe('daily reminders', () => {
    it('decides which reminder is due', () => {
      const r = (daysLeft: number, remindDaysBefore = [28, 14, 3]) => dueReminder({ daysLeft, remindDaysBefore });
      expect(r(29)).toBeNull();
      expect(r(28)).toEqual({ slot: 't28', daysLeft: 28 });
      expect(r(27)).toEqual({ slot: 't28', daysLeft: 27 }); // a day late is still worth saying
      expect(r(26)).toEqual({ slot: 't28', daysLeft: 26 });
      expect(r(25)).toBeNull();
      expect(r(14)).toEqual({ slot: 't14', daysLeft: 14 });
      expect(r(3)).toEqual({ slot: 't3', daysLeft: 3 });
      expect(r(0)).toEqual({ slot: 'day', daysLeft: 0 });
      expect(r(-1)).toBeNull();
      expect(r(-3)).toEqual({ slot: 'overdue', daysLeft: -3 });
      expect(r(-5)).toEqual({ slot: 'overdue', daysLeft: -5 });
      expect(r(-6)).toBeNull();
      expect(r(10, [])).toBeNull();
      expect(r(0, [])).toEqual({ slot: 'day', daysLeft: 0 });
    });

    it('words reminders helpfully', () => {
      const car = { kind: 'car-insurance' as const, title: 'Car insurance', provider: 'Admiral', autoRenews: true };
      expect(reminderText(car, 28).title).toBe('Car insurance renews in 28 days — the best time to compare quotes is now');
      expect(reminderText(car, 3).title).toBe('Car insurance renews in 3 days');
      expect(reminderText(car, 1).title).toBe('Car insurance renews tomorrow');
      expect(reminderText(car, 0).title).toBe('Car insurance renews today');
      expect(reminderText(car, 0).body).toContain('renew by itself (Admiral)');
      expect(reminderText(car, -3).title).toBe('Car insurance: date passed 3 days ago');
      expect(reminderText({ kind: 'mot', title: 'MOT — Ford Focus', provider: '', autoRenews: false }, 30).title).toBe(
        'MOT — Ford Focus runs out in 30 days — you can book it now and keep the same renewal date',
      );
      expect(reminderText({ kind: 'energy', title: 'Energy deal', provider: '', autoRenews: false }, 49).title).toContain('ends in 49 days — you can now switch without exit fees');
    });

    it('sends each threshold once, on its day, to the right grown-ups — and never to children', async () => {
      const send = stubNotify(t);
      const robin = await t.addMember({ name: 'Robin', role: 'adult' });
      await t.addMember({ name: 'Sam', role: 'child' });
      const adults = [t.admin.id, robin.member.id];

      const car = (await add(t, { kind: 'car-insurance', title: 'Car insurance', provider: 'Admiral', renewalDate: plusDays(28), autoRenews: true })).body;
      const mot = (await add(t, { kind: 'mot', title: 'MOT', renewalDate: plusDays(40), memberIds: [robin.member.id] })).body;
      await add(t, { kind: 'broadband', title: 'Archived broadband', renewalDate: plusDays(14), archived: true });

      // Too early in the day: nothing happens, and it will try again later.
      setClock(t, '2026-12-06T08:59:00.000Z');
      expect(await runDailyReminders(t.app)).toEqual({ ran: false, sent: 0 });
      expect(send).not.toHaveBeenCalled();

      setClock(t, '2026-12-06T09:00:00.000Z');
      expect(await runDailyReminders(t.app)).toEqual({ ran: true, sent: 1 });
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0]).toEqual({
        kind: 'renewal',
        pref: 'renewalReminders',
        title: 'Car insurance renews in 28 days — the best time to compare quotes is now',
        body: tipFor('car-insurance', 'shop-around', { autoRenews: true }),
        url: `/renewals/${car.id}`,
        memberIds: adults,
        dedupeKey: `renewal:${car.id}:${car.renewalDate}:t28`,
        about: { type: 'renewal', id: car.id, date: car.renewalDate },
      });

      // The rest of the day's ticks do nothing.
      for (const time of ['09:15', '13:00', '23:45']) {
        setClock(t, `2026-12-06T${time}:00.000Z`);
        expect(await runDailyReminders(t.app)).toEqual({ ran: false, sent: 0 });
      }
      expect(send).toHaveBeenCalledTimes(1);

      // Walk the next 45 days, one 09:30 run a day.
      const log: string[] = [];
      for (let day = 1; day <= 45; day++) {
        setClock(t, `${plusDays(day)}T09:30:00.000Z`);
        const before = send.mock.calls.length;
        await runDailyReminders(t.app);
        await runDailyReminders(t.app);
        for (const call of send.mock.calls.slice(before)) log.push(`+${day} ${call[0].title}`);
      }
      expect(log).toEqual([
        '+10 MOT runs out in 30 days — you can book it now and keep the same renewal date',
        '+14 Car insurance renews in 14 days — the best time to compare quotes is now',
        '+25 Car insurance renews in 3 days',
        '+28 Car insurance renews today',
        '+31 Car insurance: date passed 3 days ago',
        '+33 MOT runs out in 7 days',
        '+40 MOT runs out today',
        '+43 MOT: date passed 3 days ago',
      ]);
      // Robin looks after the MOT, so only Robin hears about it.
      const motCalls = send.mock.calls.map((c) => c[0]).filter((c) => c.url === `/renewals/${mot.id}`);
      expect(motCalls).toHaveLength(4);
      for (const call of motCalls) expect(call.memberIds).toEqual([robin.member.id]);
      // Nobody under 18 is ever on the list, and every send is tagged for the right preference.
      for (const [call] of send.mock.calls) {
        expect(call.memberIds!.every((id) => adults.includes(id))).toBe(true);
        expect(call).toMatchObject({ kind: 'renewal', pref: 'renewalReminders' });
      }
      expect(new Set(send.mock.calls.map((c) => c[0].dedupeKey)).size).toBe(send.mock.calls.length);
    });

    it('starts afresh after a renewal, catches up a missed day, and survives notify being absent', async () => {
      const send = stubNotify(t);
      const car = (await add(t, { kind: 'car-insurance', title: 'Car insurance', renewalDate: plusDays(14) })).body;
      setClock(t, `${TODAY}T10:00:00.000Z`);
      expect((await runDailyReminders(t.app)).sent).toBe(1);

      // The server was off on the 3-day mark; it speaks up the day after.
      setClock(t, `${plusDays(12)}T10:00:00.000Z`);
      expect((await runDailyReminders(t.app)).sent).toBe(1);
      expect(send.mock.calls[1][0].title).toBe('Car insurance renews in 2 days');
      setClock(t, `${plusDays(13)}T10:00:00.000Z`);
      expect((await runDailyReminders(t.app)).sent).toBe(0);

      // Marked as renewed: next year's reminders are new ones.
      await t.api('POST', `/api/renewals/${car.id}/renewed`, { price: 400 });
      const nextDate = addMonths(plusDays(14), 12);
      setClock(t, `${plusDays(-28, nextDate)}T10:00:00.000Z`);
      expect((await runDailyReminders(t.app)).sent).toBe(1);
      expect(send.mock.calls[2][0].dedupeKey).toBe(`renewal:${car.id}:${nextDate}:t28`);

      // Without the notifications module nothing is sent — and nothing is marked as sent either.
      t.app.services.notify = undefined;
      setClock(t, `${plusDays(-14, nextDate)}T10:00:00.000Z`);
      expect(await runDailyReminders(t.app)).toEqual({ ran: true, sent: 0 });
      const again = stubNotify(t);
      setClock(t, `${plusDays(-13, nextDate)}T10:00:00.000Z`);
      expect((await runDailyReminders(t.app)).sent).toBe(1);
      expect(again.mock.calls[0][0].title).toBe('Car insurance renews in 13 days — the best time to compare quotes is now');

      // A notify that throws does not stop the job from finishing its day.
      t.app.services.notify = { send: vi.fn(async () => { throw new Error('push down'); }) as never };
      setClock(t, `${plusDays(-3, nextDate)}T10:00:00.000Z`);
      expect(await runDailyReminders(t.app)).toEqual({ ran: true, sent: 0 });
    });

    it('really delivers through the notifications module to adults who want them', async () => {
      const robin = await t.addMember({ name: 'Robin', role: 'adult' });
      const kid = await t.addMember({ name: 'Sam', role: 'child' });
      await as(t, robin.cookie, 'PUT', '/api/notifications/prefs', { renewalReminders: false });
      await add(t, { kind: 'home-insurance', title: 'Home insurance', renewalDate: plusDays(28) });
      expect(await runDailyReminders(t.app)).toEqual({ ran: true, sent: 1 });

      const mine = await t.api<{ kind: string; title: string; url: string }[]>('GET', '/api/notifications');
      expect(mine.body.filter((n) => n.kind === 'renewal').map((n) => n.title)).toEqual(['Home insurance renews in 28 days — the best time to compare quotes is now']);
      expect(mine.body[0].url).toMatch(/^\/renewals\//);
      expect((await as<unknown[]>(t, robin.cookie, 'GET', '/api/notifications')).body).toEqual([]);
      expect((await as<unknown[]>(t, kid.cookie, 'GET', '/api/notifications')).body).toEqual([]);
    });

    it('tells adults once when the energy verdict turns to "check" or "switch"', async () => {
      const send = stubNotify(t);
      const robin = await t.addMember({ name: 'Robin', role: 'adult' });
      await t.addMember({ name: 'Sam', role: 'child' });
      // Start in February 2026, while the bundled cap is current. A tariff at the cap → nothing to say.
      const day = (date: string) => setClock(t, `${date}T09:30:00.000Z`);
      day('2026-02-02');
      await t.api('PUT', '/api/energy/tariff', { electricityUnitRate: 27.69, electricityStandingCharge: 54.75, gasUnitRate: 5.93, gasStandingCharge: 35.09 });
      expect(await runDailyReminders(t.app)).toEqual({ ran: true, sent: 0 });

      // A quote that saves well over £50 arrives.
      await t.api('PUT', '/api/energy/references/manual', { name: 'EDF quote', electricityUnitRate: 24, electricityStandingCharge: 50, gasUnitRate: 5.5, gasStandingCharge: 33 });
      day('2026-02-03');
      expect((await runDailyReminders(t.app)).sent).toBe(1);
      const alert = send.mock.calls[0][0];
      // 27.69→24 on 2,700 kWh, 54.75→50 a day, 5.93→5.5 on 11,500 kWh, 35.09→33 a day ≈ £174
      expect(alert).toMatchObject({ kind: 'renewal', pref: 'renewalReminders', title: 'Energy: you could save about £174 a year', url: '/renewals/energy', dedupeKey: 'energy:switch:2026-02' });
      expect(alert.body).toContain('EDF quote would cost about £174 a year less');
      expect(alert.memberIds).toEqual([t.admin.id, robin.member.id]);

      // Same verdict the next day: silence.
      day('2026-02-04');
      expect((await runDailyReminders(t.app)).sent).toBe(0);

      // The quote goes, then comes back within the month: still only the one alert.
      await t.api('DELETE', '/api/energy/references/manual');
      day('2026-02-05');
      expect((await runDailyReminders(t.app)).sent).toBe(0);
      await t.api('PUT', '/api/energy/references/manual', { name: 'EDF quote', electricityUnitRate: 24, electricityStandingCharge: 50, gasUnitRate: 5.5, gasStandingCharge: 33 });
      day('2026-02-06');
      expect((await runDailyReminders(t.app)).sent).toBe(0);
      await t.api('DELETE', '/api/energy/references/manual');
      day('2026-02-07');
      expect((await runDailyReminders(t.app)).sent).toBe(0);
      expect(send).toHaveBeenCalledTimes(1);

      // A fix entering its last 49 days is a "check".
      await t.api('PUT', '/api/energy/tariff', { type: 'fixed', fixedUntil: '2026-03-31' });
      day('2026-02-10');
      expect((await runDailyReminders(t.app)).sent).toBe(1); // 10 February is exactly 49 days before 31 March
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1][0]).toMatchObject({ title: 'Energy: worth checking your tariff', dedupeKey: 'energy:check:2026-02' });
    });

    it('builds alert wording only for verdicts worth interrupting someone for', () => {
      const base: EnergyComparison = { available: true, tariff: null, currentAnnualCost: 1000, references: [], verdict: 'stay', message: 'm', compareLinks: [], checkedAt: null };
      expect(energyAlert(base)).toBeNull();
      expect(energyAlert({ ...base, verdict: 'switch', available: false })).toBeNull();
      expect(energyAlert({ ...base, verdict: 'check' })).toEqual({ title: 'Energy: worth checking your tariff', body: 'm' });
    });
  });

  describe('cross-module service', () => {
    it('lists what is coming up, optionally for one grown-up', async () => {
      const robin = await t.addMember({ name: 'Robin', role: 'adult' });
      const mine = (await add(t, { kind: 'mot', title: 'MOT', renewalDate: plusDays(12), memberIds: [t.admin.id] })).body;
      const shared = (await add(t, { kind: 'car-insurance', title: 'Car insurance', renewalDate: plusDays(25) })).body;
      const overdue = (await add(t, { kind: 'tv-licence', title: 'TV licence', renewalDate: plusDays(-2), memberIds: [robin.member.id] })).body;
      await add(t, { kind: 'home-insurance', title: 'Home insurance', renewalDate: plusDays(31) });

      const service = t.app.services.renewals!;
      expect(service.upcoming(30).map((r) => r.id)).toEqual([overdue.id, mine.id, shared.id]);
      expect(service.upcoming(30, t.admin.id).map((r) => r.id)).toEqual([mine.id, shared.id]);
      expect(service.upcoming(30, robin.member.id).map((r) => r.id)).toEqual([overdue.id, shared.id]);
      expect(service.upcoming(7).map((r) => r.id)).toEqual([overdue.id]);
    });
  });
});
