import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityPage, AgendaItem, ChargePlan, ChargingSetup, CostItem, DeletedItem, DvlaLookup, FuelEntry, IntegrationHealth, SearchResults, VehicleDetail, VehicleKeyDate, VehicleSummary } from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { zonedToUtc } from '../../core/util.js';
import { buildSegments, cheapestWindow, costOf, costPerMile, costPhrase, efficiencyFromLoss, energyNeeded, nextReadyBy, offPeakIntervals, planCharge, typicalHomeRate, type PlanInput, type Tariff } from './charging.js';
import { dvlaCooldownMs } from './dvla-guard.js';
import { averagePrices, feedRetryAfterMs, parseFeed, pencePerLitre, safeFeedUrl } from './fuelprices.js';
import { firstMotYears, looksLikeNiRegistration, motRules, typeFromApproval } from './mot.js';
import { fuelFromFillUps } from './registry.js';
import { addMonths, isRealDate, monthsUntil } from './dates.js';
import { DVLA_URL, fuelFrom, lookupVehicle, normaliseRegistration } from './dvla.js';
import { allowance, equity, paymentDates, pcpOptions, schedule } from './finance.js';
import { vehiclesModule } from './index.js';
import { agileStale, dvlaRetryAfterMs } from './jobs.js';
import { dateReaching, milesAt, milesBetween, projectAt, rate, stats, tidy } from './mileage.js';
import { fetchAgileRates, findAgileProduct, OCTOPUS_API } from './octopus.js';
import { vehiclesState } from './state.js';
import { readChargingState } from './store.js';
import { setOutboundTransport } from '../../core/outbound.js';

// The sandbox has no resolver: every test host answers with an ordinary public address.
vi.mock('node:dns/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  return { ...original, lookup, default: { ...original, lookup } };
});
afterEach(() => setOutboundTransport(null));

/* ──────────────────────────────── Test plumbing ─────────────────────────────── */

const TZ = 'Europe/London';
// Monday 7 December 2026, 18:00 in London (GMT).
const NOW = '2026-12-07T18:00:00.000Z';
const TODAY = '2026-12-07';
const HOUR = 3_600_000;
const at = (iso: string): number => Date.parse(iso);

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

type Sent = { kind: string; title: string; body: string; url: string; memberIds?: string[]; dedupeKey?: string };
function stubNotify(t: TestApp) {
  const send = vi.fn(async (_input: Sent) => undefined);
  t.app.services.notify = { send: send as never };
  return send;
}

const setClock = (t: TestApp, iso: string) => {
  vehiclesState(t.app).now = () => new Date(iso);
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const POLESTAR = { nickname: 'Polestar', registration: 'ab12 cde', make: 'Polestar', model: '2', year: 2023, fuel: 'electric', batteryKwh: 75 };
const addVehicle = (t: TestApp, over: Record<string, unknown> = {}) => t.api<VehicleDetail>('POST', '/api/vehicles', { ...POLESTAR, ...over });

const overnight = (over: Partial<Tariff> = {}): Tariff => ({ mode: 'overnight', standardRate: 28, offPeakStart: '00:30', offPeakEnd: '05:30', offPeakRate: 7, agile: [], ...over });

/** Half-hourly prices from `from` for `count` half hours; `price(i)` gives each one. */
const halfHours = (from: string, count: number, price: (i: number) => number) =>
  Array.from({ length: count }, (_, i) => ({ from: at(from) + i * 1_800_000, to: at(from) + (i + 1) * 1_800_000, rate: price(i) }));

/* ─────────────────────────────── Cheapest window ────────────────────────────── */

describe('charging maths', () => {
  it('works out the energy from the wall, allowing for charging losses', () => {
    // 20% → 80% of 75 kWh is 45 kWh in the battery, 50 kWh from the wall.
    expect(energyNeeded(75, 20, 80)).toBeCloseTo(50, 6);
    expect(energyNeeded(75, 90, 80)).toBe(0);
    expect(costPerMile(27, 3)).toBe(10);
  });

  it('finds an overnight window that crosses midnight', () => {
    const now = at('2026-12-07T18:00:00Z');
    const deadline = at('2026-12-08T07:00:00Z');
    const segments = buildSegments(overnight({ offPeakStart: '23:30', offPeakEnd: '05:30' }), TZ, now, deadline)!;
    expect(segments.map((s) => s.rate)).toEqual([28, 7, 28]);
    expect(new Date(segments[1].start).toISOString()).toBe('2026-12-07T23:30:00.000Z');
    expect(new Date(segments[1].end).toISOString()).toBe('2026-12-08T05:30:00.000Z');
    // 3 hours at 7 kW = 21 kWh at 7p = £1.47, starting as the cheap rate begins.
    const best = cheapestWindow(segments, 7, 3, now, deadline)!;
    expect(new Date(best.start).toISOString()).toBe('2026-12-07T23:30:00.000Z');
    expect(new Date(best.end).toISOString()).toBe('2026-12-08T02:30:00.000Z');
    expect(best.cost).toBeCloseTo(1.47, 6);
    expect(best.late).toBe(false);
    // Starting straight away would be all at the day rate.
    expect(costOf(segments, 7, now, now + 3 * HOUR).cost).toBeCloseTo(5.88, 6);
  });

  it('when the charge is longer than the cheap window, it wraps the window around the cheap hours', () => {
    const now = at('2026-12-07T18:00:00Z');
    const deadline = at('2026-12-08T07:00:00Z');
    const segments = buildSegments(overnight(), TZ, now, deadline)!;
    // 6 hours needed, 5 cheap hours (00:30–05:30): one hour has to be at the day rate.
    const best = cheapestWindow(segments, 7, 6, now, deadline)!;
    expect(best.cost).toBeCloseTo((5 * 7 * 7 + 1 * 7 * 28) / 100, 6);
    expect(best.start).toBeLessThanOrEqual(at('2026-12-08T00:30:00Z'));
    expect(best.end).toBeGreaterThanOrEqual(at('2026-12-08T05:30:00Z'));
    expect(best.end).toBeLessThanOrEqual(deadline);
  });

  it('an off-peak window in the small hours is found when it is already past midnight', () => {
    const now = at('2026-12-08T01:10:00Z');
    const deadline = nextReadyBy(TZ, now, '07:00');
    expect(new Date(deadline).toISOString()).toBe('2026-12-08T07:00:00.000Z');
    const segments = buildSegments(overnight(), TZ, now, deadline)!;
    expect(segments[0].rate).toBe(7);
    const best = cheapestWindow(segments, 7, 2, now, deadline)!;
    expect(best.start).toBe(now);
  });

  it('the night the clocks go forward has an hour less of cheap rate', () => {
    // Sunday 29 March 2026: 01:00 GMT becomes 02:00 BST, so 00:30–05:30 lasts four real hours.
    const now = at('2026-03-28T20:00:00Z');
    const deadline = nextReadyBy(TZ, now, '07:00');
    expect(new Date(deadline).toISOString()).toBe('2026-03-29T06:00:00.000Z'); // 07:00 BST
    const cheap = offPeakIntervals(TZ, '00:30', '05:30', now, deadline);
    expect(cheap).toHaveLength(1);
    expect((cheap[0].end - cheap[0].start) / HOUR).toBe(4);
    const segments = buildSegments(overnight(), TZ, now, deadline)!;
    // 4.5 hours cannot all be cheap: 4 hours at 7p and half an hour at 28p.
    const best = cheapestWindow(segments, 7, 4.5, now, deadline)!;
    expect(best.cost).toBeCloseTo((4 * 7 * 7 + 0.5 * 7 * 28) / 100, 6);

    const plan = planCharge(planInput({ now, tariff: overnight(), currentPercent: 60, batteryKwh: 63, chargerKw: 7 })); // 14 kWh from the wall = 2 hours
    expect(plan.window?.startLabel).toBe('00:30');
    // Two hours after 00:30 GMT is 02:30 GMT, which the clock calls 03:30 BST.
    expect(plan.window?.endLabel).toBe('03:30');
    expect(plan.window?.cost).toBeCloseTo(0.98, 2);
  });

  it('the night the clocks go back has an hour more of cheap rate', () => {
    // Sunday 25 October 2026: 02:00 BST becomes 01:00 GMT, so 00:30–05:30 lasts six real hours.
    const now = at('2026-10-24T19:00:00Z');
    const deadline = nextReadyBy(TZ, now, '07:00');
    expect(new Date(deadline).toISOString()).toBe('2026-10-25T07:00:00.000Z'); // 07:00 GMT
    const cheap = offPeakIntervals(TZ, '00:30', '05:30', now, deadline);
    expect((cheap[0].end - cheap[0].start) / HOUR).toBe(6);
    expect(new Date(cheap[0].start).toISOString()).toBe('2026-10-24T23:30:00.000Z'); // 00:30 BST
    const segments = buildSegments(overnight(), TZ, now, deadline)!;
    const best = cheapestWindow(segments, 7, 5.5, now, deadline)!;
    expect(best.cost).toBeCloseTo((5.5 * 7 * 7) / 100, 6); // all of it cheap
  });

  it('picks the cheapest run of half-hourly prices, not just the cheapest half hour', () => {
    const from = '2026-12-07T18:00:00Z';
    // Expensive evening, a single very cheap half hour at 21:00, a solid cheap block 01:00–04:00.
    const rates = halfHours(from, 26, (i) => (i === 6 ? 1 : i >= 14 && i < 20 ? 8 : 30));
    const tariff: Tariff = { mode: 'agile', standardRate: 28, offPeakStart: '00:30', offPeakEnd: '05:30', offPeakRate: null, agile: rates };
    const now = at(from);
    const deadline = at('2026-12-08T07:00:00Z');
    const segments = buildSegments(tariff, TZ, now, deadline)!;
    expect(segments.every((s) => !s.estimated)).toBe(true);
    const best = cheapestWindow(segments, 7.4, 3, now, deadline)!;
    expect(new Date(best.start).toISOString()).toBe('2026-12-08T01:00:00.000Z');
    expect(best.cost).toBeCloseTo((3 * 7.4 * 8) / 100, 6);
    // A charge that does not fill whole half hours may straddle slot edges: 1h15 is best as 01:00–02:15 (ties go to the earliest).
    const short = cheapestWindow(segments, 7.4, 1.25, now, deadline)!;
    expect(new Date(short.start).toISOString()).toBe('2026-12-08T01:00:00.000Z');
  });

  it('handles negative half-hourly prices and stands in for prices not published yet', () => {
    const from = '2026-12-07T18:00:00Z';
    const rates = halfHours(from, 10, (i) => (i === 4 || i === 5 ? -2 : 20)); // known to 23:00 only
    const tariff: Tariff = { mode: 'agile', standardRate: 25, offPeakStart: '00:30', offPeakEnd: '05:30', offPeakRate: null, agile: rates };
    const now = at(from);
    const deadline = at('2026-12-08T07:00:00Z');
    const segments = buildSegments(tariff, TZ, now, deadline)!;
    const last = segments[segments.length - 1];
    expect(last).toMatchObject({ rate: 25, estimated: true });
    expect(new Date(last.start).toISOString()).toBe('2026-12-07T23:00:00.000Z');
    const best = cheapestWindow(segments, 7, 1, now, deadline)!;
    expect(new Date(best.start).toISOString()).toBe('2026-12-07T20:00:00.000Z');
    expect(best.cost).toBeCloseTo(-0.14, 6); // paid to charge
    expect(best.estimated).toBe(false);
  });

  it('says so when it cannot finish in time, and has nothing to say without a price', () => {
    const now = at('2026-12-08T03:00:00Z');
    const deadline = at('2026-12-08T07:00:00Z');
    const segments = buildSegments(overnight(), TZ, now, deadline + 3 * HOUR)!;
    const late = cheapestWindow(segments, 7, 6, now, deadline)!;
    expect(late.late).toBe(true);
    expect(late.start).toBe(now);
    expect(late.end).toBe(now + 6 * HOUR);
    expect(buildSegments({ ...overnight(), mode: 'standard', standardRate: null }, TZ, now, deadline)).toBeNull();
    expect(cheapestWindow([], 7, 2, now, deadline)).toBeNull();
  });

  it('gives one typical home rate per kind of tariff', () => {
    expect(typicalHomeRate({ ...overnight(), mode: 'standard' })).toBe(28);
    expect(typicalHomeRate(overnight())).toBe(7);
    const agile = halfHours('2026-12-07T00:00:00Z', 48, (i) => (i < 8 ? 5 : 30));
    expect(typicalHomeRate({ ...overnight(), mode: 'agile', agile })).toBe(5);
  });
});

function planInput(over: Partial<PlanInput> = {}): PlanInput {
  return {
    vehicleId: 'v1',
    name: 'Polestar',
    plugIn: true,
    batteryKwh: 75,
    chargerKw: 7.4,
    currentPercent: 40,
    targetPercent: 80,
    readyBy: '07:00',
    charging: 'not-charging',
    tariff: overnight(),
    tz: TZ,
    now: at(NOW),
    ...over,
  };
}

describe('tonight’s plan', () => {
  it('says when to plug in, what it costs and what it saves', () => {
    // 40% → 80% of 75 kWh = 30 kWh in the battery, 33.3 kWh from the wall, 4.5 hours at 7.4 kW.
    const plan = planCharge(planInput());
    expect(plan.status).toBe('plan');
    expect(plan.energyKwh).toBe(33.3);
    expect(plan.hours).toBeCloseTo(4.5, 1);
    expect(plan.window).toMatchObject({ startLabel: '00:30', endLabel: '05:00', cost: 2.33, averageRate: 7 });
    expect(plan.costNow).toBe(9.33);
    expect(plan.saving).toBe(7);
    expect(plan.headline).toBe('Plug in tonight. Cheapest: 00:30–05:00, about £2.33');
    expect(plan.detail).toContain('saves about £7.00');
    expect(plan.flatRate).toBe(false);
    expect(plan.finishesLate).toBe(false);
  });

  it('on a flat rate there is no best time', () => {
    const plan = planCharge(planInput({ tariff: { ...overnight(), mode: 'standard', standardRate: 27 } }));
    expect(plan.flatRate).toBe(true);
    expect(plan.saving).toBe(0);
    expect(plan.window?.cost).toBe(9);
    expect(plan.headline).toBe('Plug in whenever suits — about 4h 30m and £9.00 to reach 80%');
  });

  it('covers the other answers: no need, not known, no price, not a plug-in', () => {
    expect(planCharge(planInput({ currentPercent: 85 })).status).toBe('no-need');
    const typical = planCharge(planInput({ currentPercent: null }));
    expect(typical.status).toBe('typical');
    expect(typical.detail).toContain('typical top-up (30% to 80%');
    const unpriced = planCharge(planInput({ tariff: { ...overnight(), mode: 'standard', standardRate: null } }));
    expect(unpriced.status).toBe('no-prices');
    expect(unpriced.hours).toBeCloseTo(4.5, 1);
    expect(planCharge(planInput({ plugIn: false })).status).toBe('not-plug-in');
    expect(planCharge(planInput({ batteryKwh: null })).status).toBe('not-plug-in');
  });

  it('starts now when the night is nearly over, and means tomorrow when the ready-by time is minutes away', () => {
    const late = planCharge(planInput({ now: at('2026-12-08T04:00:00Z') }));
    expect(late.finishesLate).toBe(true);
    expect(late.headline).toMatch(/^Plug in now/);
    const morning = planCharge(planInput({ now: at('2026-12-08T06:50:00Z') }));
    expect(morning.readyBy).toBe('2026-12-09T07:00:00.000Z');
    expect(morning.finishesLate).toBe(false);
    expect(morning.window?.startLabel).toBe('00:30');
  });

  it('reads Home Assistant charging and plug sensors', () => {
    expect(readChargingState('Charging')).toBe('charging');
    expect(readChargingState('not_charging')).toBe('not-charging');
    expect(readChargingState('Disconnected')).toBe('not-charging');
    expect(readChargingState('Scheduled')).toBe('plugged-in');
    expect(readChargingState('Done')).toBe('plugged-in');
    expect(readChargingState('unavailable')).toBe('unknown');
    expect(readChargingState('on', 'binary_sensor.polestar_charger_connected')).toBe('plugged-in');
    expect(readChargingState('on', 'binary_sensor.polestar_charging')).toBe('charging');
    expect(readChargingState('off', 'binary_sensor.polestar_charger_connected')).toBe('not-charging');
  });
});

/* ─────────────────────────────────── Finance ────────────────────────────────── */

describe('charging: fixes after review', () => {
  it('says the plan is provisional whenever any price before the deadline is a stand-in, even if the window itself is all published', () => {
    // 15:00: prices are out until 23:00 only. 18:00–23:00 is cheap, so the best window sits wholly in published prices —
    // but the real overnight prices, once out, could beat it.
    const from = '2026-12-07T15:00:00Z';
    const rates = halfHours(from, 16, (i) => (i >= 6 ? 5 : 30));
    const tariff: Tariff = { mode: 'agile', standardRate: 25, offPeakStart: '00:30', offPeakEnd: '05:30', offPeakRate: null, agile: rates };
    const plan = planCharge(planInput({ now: at(from), tariff }));
    expect(plan.window).toMatchObject({ startLabel: '18:00', endLabel: '22:30' });
    expect(plan.pricesEstimated).toBe(true);
    expect(plan.headline).toBe('Plug in tonight. Cheapest: 18:00–22:30, about £1.67 so far — prices for later tonight are not out yet');
    expect(plan.detail).toContain('are not out yet');

    // Every price up to the deadline published: nothing provisional.
    const full = halfHours(from, 32, (i) => (i >= 6 && i < 16 ? 5 : 30));
    const sure = planCharge(planInput({ now: at(from), tariff: { ...tariff, agile: full } }));
    expect(sure.pricesEstimated).toBe(false);
    expect(sure.headline).toBe('Plug in tonight. Cheapest: 18:00–22:30, about £1.67');
  });

  it('negative prices read as being paid, never as "£-0.17"', () => {
    expect(costPhrase(1.84)).toBe('about £1.84');
    expect(costPhrase(0)).toBe('about £0.00');
    expect(costPhrase(-0.001)).toBe('about £0.00');
    expect(costPhrase(-0.42)).toBe("you'd be paid about 42p");
    expect(costPhrase(-1.5)).toBe("you'd be paid about £1.50");

    // 78% → 80%: a few minutes in the half hour at −10p.
    const rates = halfHours(NOW, 26, (i) => (i === 4 || i === 5 ? -10 : 20));
    const tariff: Tariff = { mode: 'agile', standardRate: 25, offPeakStart: '00:30', offPeakEnd: '05:30', offPeakRate: null, agile: rates };
    const plan = planCharge(planInput({ currentPercent: 78, tariff }));
    expect(plan.window?.startLabel).toBe('20:00');
    expect(plan.window!.cost).toBeLessThan(0);
    expect(plan.headline).toContain("you'd be paid about 17p");
    expect(plan.headline).not.toMatch(/£-|−£/);
    // A night of negative prices is not what a home charge usually costs.
    expect(typicalHomeRate({ ...tariff, agile: halfHours(NOW, 16, () => -3) })).toBe(0);
  });

  it('half-hourly prices on the night the clocks go back: an extra hour, and the labels follow the clock', () => {
    // Saturday 24 October 2026, 18:00 BST. 02:00 BST becomes 01:00 GMT overnight, so 18:00 → 07:00 is 14 real hours.
    const from = '2026-10-24T17:00:00Z';
    const now = at(from);
    const deadline = nextReadyBy(TZ, now, '07:00');
    expect(new Date(deadline).toISOString()).toBe('2026-10-25T07:00:00.000Z');
    // Octopus publishes in real (UTC) half hours: 28 of them. Cheap 00:00–03:00 UTC, which spans the repeated hour.
    const rates = halfHours(from, 28, (i) => (i >= 14 && i < 20 ? 4 : 30));
    const tariff: Tariff = { mode: 'agile', standardRate: 25, offPeakStart: '00:30', offPeakEnd: '05:30', offPeakRate: null, agile: rates };
    const segments = buildSegments(tariff, TZ, now, deadline)!;
    expect(segments.every((s) => !s.estimated)).toBe(true);
    expect((segments[segments.length - 1].end - segments[0].start) / HOUR).toBe(14);
    const best = cheapestWindow(segments, 7.4, 3, now, deadline)!;
    expect(new Date(best.start).toISOString()).toBe('2026-10-25T00:00:00.000Z');
    expect(best.cost).toBeCloseTo((3 * 7.4 * 4) / 100, 6);
    // 3 real hours, but on the clock 01:00 BST to 03:00 GMT.
    const plan = planCharge(planInput({ now, tariff, batteryKwh: 66.6, currentPercent: 50, targetPercent: 80 })); // 22.2 kWh = 3 hours
    expect(plan.window?.startLabel).toBe('01:00');
    expect(plan.window?.endLabel).toBe('03:00');
    expect(plan.window!.cost).toBeCloseTo(0.89, 2);
    expect(plan.pricesEstimated).toBe(false);
  });

  it('half-hourly prices on the night the clocks go forward: an hour less, and the labels follow the clock', () => {
    // Saturday 28 March 2026, 17:00 GMT. Ready by 07:00 BST = 06:00 UTC: 13 real hours.
    const from = '2026-03-28T17:00:00Z';
    const now = at(from);
    const deadline = nextReadyBy(TZ, now, '07:00');
    expect(new Date(deadline).toISOString()).toBe('2026-03-29T06:00:00.000Z');
    const rates = halfHours(from, 26, (i) => (i >= 14 && i < 20 ? 4 : 30)); // cheap 00:00–03:00 UTC
    const tariff: Tariff = { mode: 'agile', standardRate: 25, offPeakStart: '00:30', offPeakEnd: '05:30', offPeakRate: null, agile: rates };
    const segments = buildSegments(tariff, TZ, now, deadline)!;
    expect((segments[segments.length - 1].end - segments[0].start) / HOUR).toBe(13);
    const plan = planCharge(planInput({ now, tariff, batteryKwh: 66.6, currentPercent: 50, targetPercent: 80 }));
    // 00:00 GMT to 03:00 UTC, which the clock calls 04:00 BST.
    expect(plan.window?.startLabel).toBe('00:00');
    expect(plan.window?.endLabel).toBe('04:00');
    expect(plan.window!.cost).toBeCloseTo(0.89, 2);
  });
});

describe('finance schedules', () => {
  it('lays out monthly payments from the first payment day after the start', () => {
    expect(paymentDates('2024-03-15', 3, 15)).toEqual(['2024-04-15', '2024-05-15', '2024-06-15']);
    expect(paymentDates('2024-03-15', 2, 28)).toEqual(['2024-03-28', '2024-04-28']);
    expect(paymentDates('2024-03-15', 2, 1)).toEqual(['2024-04-01', '2024-05-01']);
    // The 31st becomes the month's last day, and goes back to the 31st afterwards.
    expect(paymentDates('2025-12-31', 4, 31)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    expect(paymentDates('2024-01-31', 2, 31)).toEqual(['2024-02-29', '2024-03-31']); // leap year
  });

  it('counts payments made and what is left', () => {
    const pcp = { type: 'pcp' as const, startDate: '2024-03-15', termMonths: 48, monthlyPayment: 449.5, paymentDay: 15, deposit: 5000, balloon: 18500 };
    const s = schedule(pcp, TODAY);
    // First payment 15 April 2024; by 7 December 2026 that is April 2024 … November 2026 = 32 payments.
    expect(s.paymentsMade).toBe(32);
    expect(s.paymentsRemaining).toBe(16);
    expect(s.nextPaymentDate).toBe('2026-12-15');
    expect(s.endDate).toBe('2028-03-15');
    expect(s.paidSoFar).toBe(5000 + 32 * 449.5);
    expect(s.remainingToPay).toBe(16 * 449.5);
    expect(s.totalPayable).toBe(5000 + 48 * 449.5 + 18500);
    // A payment due today counts as made.
    expect(schedule(pcp, '2026-12-15').paymentsMade).toBe(33);
    // Before it starts and after it ends.
    expect(schedule(pcp, '2024-03-01')).toMatchObject({ paymentsMade: 0, paymentsRemaining: 48, nextPaymentDate: '2024-04-15' });
    expect(schedule(pcp, '2029-01-01')).toMatchObject({ paymentsMade: 48, paymentsRemaining: 0, nextPaymentDate: null });
    // HP has no balloon in the total.
    expect(schedule({ ...pcp, type: 'hp' }, TODAY).totalPayable).toBe(5000 + 48 * 449.5);
  });

  it('holds the mileage allowance against where the odometer is heading', () => {
    const f = { startDate: '2024-03-15', termMonths: 48, annualMileage: 8000, excessPencePerMile: 14.4, startMiles: 10 };
    const a = allowance(f, '2028-03-15', '2026-03-15', 36_010)!;
    expect(a.allowedAtEnd).toBe(32_010);
    expect(a.allowedByNow).toBeCloseTo(16_010, -2); // half way through
    expect(a.excessMiles).toBe(4000);
    expect(a.excessCharge).toBe(576);
    expect(allowance(f, '2028-03-15', TODAY, 30_000)).toMatchObject({ excessMiles: 0, excessCharge: 0 });
    expect(allowance(f, '2028-03-15', TODAY, null)).toMatchObject({ projectedAtEnd: null, excessMiles: null, excessCharge: null });
    expect(allowance({ ...f, annualMileage: null }, '2028-03-15', TODAY, 30_000)).toBeNull();
  });

  it('explains the three PCP choices, with equity when there is a valuation', () => {
    expect(equity(21_000, 18_500)).toBe(2500);
    expect(equity(null, 18_500)).toBeNull();
    const options = pcpOptions(18_500, 21_000, null);
    expect(options.map((o) => o.key)).toEqual(['keep', 'hand-back', 'part-exchange']);
    expect(options[0].body).toContain('£18,500');
    expect(options[2].body).toContain('£2,500');
    const under = pcpOptions(18_500, 16_000, { allowedAtEnd: 32_000, allowedByNow: 20_000, projectedAtEnd: 36_000, excessMiles: 4000, excessCharge: 576 });
    expect(under[0].body).toContain('£2,500 more than the car is worth');
    expect(under[1].body).toContain('£576');
    expect(under[2].body).toContain('nothing left over');
  });
});

/* ─────────────────────────────────── Mileage ────────────────────────────────── */

describe('mileage', () => {
  const readings = tidy([
    { date: '2026-06-01', miles: 12_000 },
    { date: '2026-12-01', miles: 15_660 }, // 183 days later: 20 miles a day
    { date: '2026-09-01', miles: 13_840 }, // 92 days at 20 a day
  ]);

  it('projects from the recent rate', () => {
    expect(rate(readings)).toMatchObject({ perDay: 20, spanDays: 183 });
    expect(projectAt(readings, '2026-12-31')).toBe(15_660 + 30 * 20);
    expect(dateReaching(readings, 16_000)).toBe('2026-12-18');
    expect(dateReaching(readings, 15_000)).toBe('2026-12-01'); // already passed
    expect(rate([{ date: '2026-06-01', miles: 12_000 }])).toBeNull();
    expect(projectAt([{ date: '2026-06-01', miles: 12_000 }], '2027-01-01')).toBeNull();
  });

  it('uses only the last year of readings for the rate', () => {
    const long = tidy([{ date: '2023-01-01', miles: 0 }, { date: '2026-01-01', miles: 60_000 }, { date: '2026-12-01', miles: 63_340 }]);
    expect(rate(long)?.perDay).toBe(10); // 3,340 miles in 334 days — not the 60,000 of the years before
  });

  it('spreads miles over the months between readings', () => {
    expect(milesAt(readings, '2026-07-01')).toBe(12_600);
    expect(milesBetween(readings, '2026-07-01', '2026-08-01')).toBe(620);
    expect(milesBetween(readings, '2026-01-01', '2026-02-01')).toBeNull(); // before the first reading
    const s = stats(readings, TODAY);
    expect(s.latest).toEqual({ date: '2026-12-01', miles: 15_660 });
    expect(s.projectedAnnual).toBe(7300);
    expect(s.estimatedNow).toBe(15_780);
    expect(s.months).toHaveLength(12);
    expect(s.months[0]).toEqual({ month: '2026-01', miles: null });
    expect(s.months.find((m) => m.month === '2026-07')?.miles).toBe(620);
    expect(s.months[11]).toEqual({ month: '2026-12', miles: null }); // nothing recorded inside December yet
    expect(s.years).toEqual([{ year: 2026, miles: 3660 }]);
  });

  it('keeps the dates honest', () => {
    expect(isRealDate('2026-02-30')).toBe(false);
    expect(isRealDate('2028-02-29')).toBe(true);
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(monthsUntil('2026-12-07', '2028-03-15')).toBe(16);
    expect(monthsUntil('2026-12-07', '2026-12-01')).toBe(0);
  });
});

/* ────────────────────────────────── DVLA client ─────────────────────────────── */

describe('DVLA client', () => {
  const DVLA_OK = {
    registrationNumber: 'AB12CDE',
    taxStatus: 'Taxed',
    taxDueDate: '2027-03-01',
    motStatus: 'Valid',
    motExpiryDate: '2027-06-14',
    make: 'POLESTAR',
    colour: 'GREY',
    fuelType: 'ELECTRICITY',
    yearOfManufacture: 2023,
    monthOfFirstRegistration: '2023-06',
  };

  it('asks the documented way and maps the answer', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => json(DVLA_OK));
    const found = await lookupVehicle(fetch, 'secret-key', 'ab12 cde');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(DVLA_URL);
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>)['x-api-key']).toBe('secret-key');
    expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(init?.body as string)).toEqual({ registrationNumber: 'AB12CDE' });
    expect(found).toEqual({
      ok: true,
      registration: 'AB12CDE',
      make: 'Polestar',
      colour: 'Grey',
      fuel: 'electric',
      year: 2023,
      taxStatus: 'Taxed',
      taxDueDate: '2027-03-01',
      motStatus: 'Valid',
      motExpiryDate: '2027-06-14',
      firstRegistered: '2023-06',
      firstMotEstimate: null,
      typeApproval: null,
      vehicleType: null,
    });
  });

  it('estimates the first MOT for a car too new to have had one', async () => {
    const fetch = vi.fn(async () => json({ ...DVLA_OK, motStatus: 'No details held by DVLA', motExpiryDate: undefined, monthOfFirstRegistration: '2025-09' }));
    const found = await lookupVehicle(fetch, 'k', 'AB12CDE');
    expect(found).toMatchObject({ ok: true, motExpiryDate: null, firstMotEstimate: '2028-09-01' });
  });

  it('turns every failure into a plain reason and never throws', async () => {
    const reason = async (res: () => Promise<Response>, reg = 'AB12CDE', key = 'k') => {
      const out = await lookupVehicle(vi.fn(res), key, reg);
      return out.ok ? 'ok' : out.reason;
    };
    expect(await reason(async () => json({ errors: [] }, 400))).toBe('bad-registration');
    expect(await reason(async () => json({ errors: [] }, 404))).toBe('not-found');
    expect(await reason(async () => json({ message: 'Forbidden' }, 403))).toBe('key-rejected');
    expect(await reason(async () => json({}, 429))).toBe('busy');
    expect(await reason(async () => json({}, 503))).toBe('unavailable');
    expect(await reason(async () => new Response('<html>', { status: 200 }))).toBe('unavailable');
    expect(await reason(async () => { throw new TypeError('fetch failed'); })).toBe('unavailable');
    // Nothing is sent without a key or for something that is not a registration.
    const fetch = vi.fn(async () => json(DVLA_OK));
    expect((await lookupVehicle(fetch, '', 'AB12CDE')).ok).toBe(false);
    expect(await lookupVehicle(fetch, 'k', '!!')).toMatchObject({ ok: false, reason: 'bad-registration' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('tidies registrations and fuel names', () => {
    expect(normaliseRegistration(' ab12-cde ')).toBe('AB12CDE');
    expect(fuelFrom('HYBRID ELECTRIC')).toBe('hybrid');
    expect(fuelFrom('ELECTRICITY')).toBe('electric');
    expect(fuelFrom('DIESEL')).toBe('diesel');
    expect(fuelFrom('STEAM')).toBeNull();
  });
});

/* ───────────────────────────────── Octopus client ───────────────────────────── */

const AGILE_PRODUCTS = {
  next: null,
  results: [
    { code: 'VAR-22-11-01', direction: 'IMPORT', brand: 'OCTOPUS_ENERGY', available_from: '2023-03-28T10:35:00+01:00', available_to: null },
    { code: 'AGILE-OUTGOING-19-05-13', direction: 'EXPORT', brand: 'OCTOPUS_ENERGY', available_from: '2019-05-13T00:00:00+01:00', available_to: null },
    { code: 'AGILE-22-08-31', direction: 'IMPORT', brand: 'OCTOPUS_ENERGY', available_from: '2022-08-31T00:00:00+01:00', available_to: '2024-10-01T00:00:00+01:00' },
    { code: 'AGILE-24-10-01', direction: 'IMPORT', brand: 'OCTOPUS_ENERGY', available_from: '2024-10-01T00:00:00+01:00', available_to: null },
  ],
};

/** A pretend Octopus: the product list, and half-hourly prices from 18:00 on 7 Dec for 58 half hours (to 23:00 on the 8th). Cheap 01:00–04:00. */
function octopusFetch(opts: { fail?: boolean; count?: number } = {}) {
  return vi.fn(async (url: string, _init?: RequestInit) => {
    if (opts.fail) throw new TypeError('fetch failed');
    if (url.startsWith(`${OCTOPUS_API}/products/?`)) return json(AGILE_PRODUCTS);
    if (url.includes('/standard-unit-rates/')) {
      const rates = halfHours('2026-12-07T18:00:00Z', opts.count ?? 58, (i) => (i >= 14 && i < 20 ? 9.45 : 31.5));
      // Octopus lists the newest first.
      const results = rates.reverse().map((r) => ({ value_exc_vat: r.rate / 1.05, value_inc_vat: r.rate, valid_from: new Date(r.from).toISOString(), valid_to: new Date(r.to).toISOString(), payment_method: null }));
      return json({ count: results.length, next: null, previous: null, results });
    }
    return json({ detail: 'Not found.' }, 404);
  });
}

describe('Octopus Agile client', () => {
  it('finds the Agile import product on sale now', async () => {
    const fetch = octopusFetch();
    expect(await findAgileProduct(fetch, new Date(NOW))).toBe('AGILE-24-10-01');
    await expect(findAgileProduct(vi.fn(async () => json({ results: [AGILE_PRODUCTS.results[0]] })), new Date(NOW))).rejects.toThrow();
  });

  it('fetches a region’s half-hourly prices, oldest first', async () => {
    const fetch = octopusFetch();
    const rates = await fetchAgileRates(fetch, 'AGILE-24-10-01', 'L', new Date('2026-12-07T18:00:00Z'), new Date('2026-12-09T00:00:00Z'));
    const url = new URL(fetch.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('https://api.octopus.energy/v1/products/AGILE-24-10-01/electricity-tariffs/E-1R-AGILE-24-10-01-L/standard-unit-rates/');
    expect(url.searchParams.get('period_from')).toBe('2026-12-07T18:00:00.000Z');
    expect(url.searchParams.get('period_to')).toBe('2026-12-09T00:00:00.000Z');
    expect(rates).toHaveLength(58);
    expect(rates[0]).toEqual({ from: at('2026-12-07T18:00:00Z'), to: at('2026-12-07T18:30:00Z'), rate: 31.5 });
    expect(rates[14].rate).toBe(9.45);
    await expect(fetchAgileRates(fetch, 'AGILE-24-10-01', 'Z', new Date(), new Date())).rejects.toThrow();
  });

  it('follows pages, but only on the Octopus API', async () => {
    const page = (n: number, next: string | null) => json({ next, results: [{ value_inc_vat: n, valid_from: `2026-12-07T1${n}:00:00Z`, valid_to: `2026-12-07T1${n}:30:00Z` }] });
    const fetch = vi.fn(async (url: string) => (url.includes('page=2') ? page(2, 'https://evil.example/steal') : page(1, `${OCTOPUS_API}/products/X/electricity-tariffs/E-1R-X-A/standard-unit-rates/?page=2`)));
    const rates = await fetchAgileRates(fetch, 'X', 'A', new Date(), new Date());
    expect(rates.map((r) => r.rate)).toEqual([1, 2]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('knows when the cached prices want fetching again', () => {
    const rates = halfHours('2026-12-07T00:00:00Z', 46, () => 20); // known to 23:00 today
    const cache = { product: 'AGILE-24-10-01', region: 'L', fetchedAt: '2026-12-07T12:00:00Z', attemptedAt: '2026-12-07T12:00:00Z', problem: null, rates };
    expect(agileStale(cache, 'L', new Date('2026-12-07T15:00:00Z'), TZ)).toBe(false);
    expect(agileStale(cache, 'L', new Date('2026-12-07T16:05:00Z'), TZ)).toBe(true); // tomorrow's prices are out
    expect(agileStale(cache, 'A', new Date('2026-12-07T15:00:00Z'), TZ)).toBe(true); // a different region
    expect(agileStale({ ...cache, attemptedAt: '2026-12-07T16:00:00Z' }, 'L', new Date('2026-12-07T16:05:00Z'), TZ)).toBe(false); // tried a moment ago
    const full = { ...cache, fetchedAt: '2026-12-07T16:05:00Z', attemptedAt: '2026-12-07T16:05:00Z', rates: halfHours('2026-12-07T00:00:00Z', 94, () => 20) };
    expect(agileStale(full, 'L', new Date('2026-12-07T19:00:00Z'), TZ)).toBe(false);
    expect(agileStale(full, 'L', new Date('2026-12-07T23:00:00Z'), TZ)).toBe(true); // more than six hours old
  });
});

/* ──────────────────────────────────── Routes ────────────────────────────────── */

describe('vehicles API', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
    setClock(t, NOW);
    // Nothing in these tests may reach the real network.
    vehiclesState(t.app).fetch = vi.fn(async () => {
      throw new TypeError('network is off in tests');
    });
  });
  afterEach(async () => {
    await t.close();
    vi.unstubAllGlobals();
  });

  it('creates an electric car with sensible defaults, edits and deletes it', async () => {
    const empty = await t.api<VehicleSummary[]>('GET', '/api/vehicles');
    expect(empty.body).toEqual([]);

    const made = await addVehicle(t, { driverIds: [t.admin.id], motDue: '2027-06-14', taxDue: '2027-03-01' });
    expect(made.status).toBe(200);
    const v = made.body;
    expect(v).toMatchObject({ nickname: 'Polestar', registration: 'AB12CDE', fuel: 'electric', batteryKwh: 75, milesPerKwh: 3.5, chargerKw: 7.4, targetPercent: 80, readyBy: '07:00', archived: false });
    expect(v.driverIds).toEqual([t.admin.id]);
    expect(v.keyDates.map((d) => [d.kind, d.title, d.dueDate, d.remindDaysBefore])).toEqual([
      ['tax', 'Road tax', '2027-03-01', [14, 3]],
      ['mot', 'MOT', '2027-06-14', [30, 14, 3]],
    ]);
    expect(v.battery).toMatchObject({ source: 'none', percent: null, homeAssistant: 'not-set-up', charging: 'unknown' });

    const edited = await t.api<VehicleDetail>('PATCH', `/api/vehicles/${v.id}`, { nickname: 'The Polestar', colour: 'Grey', targetPercent: 90, currentValue: 21000 });
    expect(edited.body).toMatchObject({ nickname: 'The Polestar', colour: 'Grey', targetPercent: 90, currentValue: 21000, valuedOn: TODAY, batteryKwh: 75 });

    const list = await t.api<VehicleSummary[]>('GET', '/api/vehicles');
    expect(list.body).toHaveLength(1);
    expect(list.body[0].nextDates.map((d) => d.kind)).toEqual(['tax', 'mot']);

    // Archived (sold) cars drop off the list and the summary unless asked for.
    await t.api('PATCH', `/api/vehicles/${v.id}`, { archived: true });
    expect((await t.api<VehicleSummary[]>('GET', '/api/vehicles')).body).toHaveLength(0);
    expect((await t.api<VehicleSummary[]>('GET', '/api/vehicles?includeArchived=1')).body).toHaveLength(1);
    expect((await t.api<VehicleSummary[]>('GET', '/api/vehicles/summary')).body).toHaveLength(0);

    expect((await t.api('DELETE', `/api/vehicles/${v.id}`)).status).toBe(200);
    expect((await t.api('GET', `/api/vehicles/${v.id}`)).status).toBe(404);
    const left = t.app.db.prepare('SELECT COUNT(*) AS n FROM vehicles_dates').get() as { n: number };
    expect(left.n).toBe(0);
  });

  it('a petrol car has no battery figures or charging plan', async () => {
    const v = (await addVehicle(t, { nickname: 'Fiesta', fuel: 'petrol', batteryKwh: 50, mpg: 48 })).body;
    expect(v).toMatchObject({ batteryKwh: null, milesPerKwh: null, chargerKw: null, mpg: 48, battery: null, tonight: null, charging: null });
    expect((await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 50 })).status).toBe(400);
  });

  it('refuses bad input with a plain message', async () => {
    const bad = async (body: Record<string, unknown>) => (await t.api('POST', '/api/vehicles', body)).status;
    expect(await bad({})).toBe(400);
    expect(await bad({ nickname: '  ' })).toBe(400);
    expect(await bad({ nickname: 'Car', fuel: 'steam' })).toBe(400);
    expect(await bad({ nickname: 'Car', batteryKwh: -5 })).toBe(400);
    expect(await bad({ nickname: 'Car', targetPercent: 150 })).toBe(400);
    expect(await bad({ nickname: 'Car', readyBy: '7am' })).toBe(400);
    expect(await bad({ nickname: 'Car', driverIds: ['nobody'] })).toBe(400);
    expect(await bad({ nickname: 'Car', motDue: '2027-02-30' })).toBe(400);
    const sensors = await t.api<{ message: string }>('POST', '/api/vehicles', { nickname: 'Car', sensors: { battery: 'Polestar Battery' } });
    expect(sensors.status).toBe(400);
    expect(sensors.body.message).toContain('sensor.polestar_battery');
  });

  it('is for adults only: children and displays are refused, the lists included', async () => {
    const v = (await addVehicle(t)).body;
    await t.api('PUT', `/api/vehicles/${v.id}/finance`, { type: 'pcp', startDate: '2024-03-15', termMonths: 48, monthlyPayment: 449.5 });
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    const display = await displayCookie(t);

    for (const cookie of [child.cookie, display]) {
      expect((await as(t, cookie, 'GET', '/api/vehicles')).status).toBe(403);
      expect((await as(t, cookie, 'GET', '/api/vehicles/summary')).status).toBe(403);
      expect((await as(t, cookie, 'GET', `/api/vehicles/${v.id}`)).status).toBe(403);
      expect((await as(t, cookie, 'GET', `/api/vehicles/${v.id}/plan`)).status).toBe(403);
      expect((await as(t, cookie, 'GET', '/api/vehicles/charging/setup')).status).toBe(403);
      expect((await as(t, cookie, 'GET', '/api/vehicles/charging/prices')).status).toBe(403);
      expect((await as(t, cookie, 'GET', '/api/vehicles/dvla/status')).status).toBe(403);
      expect((await as(t, cookie, 'POST', '/api/vehicles', { nickname: 'Mine' })).status).toBe(403);
      expect((await as(t, cookie, 'PATCH', `/api/vehicles/${v.id}`, { nickname: 'Mine' })).status).toBe(403);
      expect((await as(t, cookie, 'DELETE', `/api/vehicles/${v.id}`)).status).toBe(403);
      expect((await as(t, cookie, 'POST', `/api/vehicles/${v.id}/odometer`, { miles: 5 })).status).toBe(403);
      expect((await as(t, cookie, 'PUT', `/api/vehicles/${v.id}/battery`, { percent: 50 })).status).toBe(403);
      expect((await as(t, cookie, 'PUT', '/api/vehicles/charging/setup', { standardRate: 1 })).status).toBe(403);
      expect((await as(t, cookie, 'POST', '/api/vehicles/dvla/lookup', { registration: 'AB12CDE' })).status).toBe(403);
      expect((await as(t, cookie, 'PUT', '/api/vehicles/dvla/key', { apiKey: 'abcdefghijk' })).status).toBe(403);
      // Nothing about the car reaches them through the shared agenda or costs either.
      expect((await as<AgendaItem[]>(t, cookie, 'GET', `/api/agenda?from=${TODAY}&to=2028-12-31`)).body.filter((a) => a.module === 'vehicles')).toEqual([]);
      expect((await as(t, cookie, 'GET', '/api/costs')).status).toBe(403);
    }

    // Another adult sees and can change everything except the DVLA key.
    expect((await as<VehicleSummary[]>(t, adult.cookie, 'GET', '/api/vehicles')).body).toHaveLength(1);
    expect((await as(t, adult.cookie, 'POST', `/api/vehicles/${v.id}/odometer`, { miles: 5 })).status).toBe(200);
    expect((await as(t, adult.cookie, 'PUT', '/api/vehicles/dvla/key', { apiKey: 'abcdefghijk' })).status).toBe(403);
    expect((await as(t, adult.cookie, 'DELETE', '/api/vehicles/dvla/key')).status).toBe(403);
  });

  /* ───────────── Key dates ───────────── */

  it('key dates: defaults by kind, status, and marking done rolls them on', async () => {
    const v = (await addVehicle(t)).body;
    const base = `/api/vehicles/${v.id}/dates`;
    const insurance = (await t.api<VehicleKeyDate>('POST', base, { kind: 'insurance', dueDate: plusDays(20), provider: 'Admiral', policyNumber: 'P123', cost: 480 })).body;
    expect(insurance).toMatchObject({ title: 'Insurance', repeatMonths: 12, remindDaysBefore: [30, 14, 3], daysLeft: 20, status: 'due-soon', costPeriod: 'year' });
    const tax = (await t.api<VehicleKeyDate>('POST', base, { kind: 'tax', dueDate: plusDays(-2), cost: 195 })).body;
    expect(tax).toMatchObject({ status: 'overdue', daysLeft: -2, remindDaysBefore: [14, 3] });
    const warranty = (await t.api<VehicleKeyDate>('POST', base, { kind: 'battery-warranty', dueDate: '2031-06-01' })).body;
    expect(warranty).toMatchObject({ title: 'Battery warranty', repeatMonths: null, status: 'ok' });
    expect((await t.api('POST', base, { kind: 'custom', dueDate: plusDays(5) })).status).toBe(400); // needs a title
    const custom = (await t.api<VehicleKeyDate>('POST', base, { kind: 'custom', title: 'Tyres checked', dueDate: plusDays(5) })).body;
    expect(custom.title).toBe('Tyres checked');
    expect((await t.api('POST', base, { kind: 'mot', dueDate: 'soon' })).status).toBe(400);
    expect((await t.api('POST', '/api/vehicles/nope/dates', { kind: 'mot' })).status).toBe(404);

    // Renewed early: the anniversary is kept.
    const renewed = (await t.api<VehicleKeyDate>('POST', `${base}/${insurance.id}/done`, { cost: 455.5, provider: 'Direct Line' })).body;
    expect(renewed).toMatchObject({ dueDate: addMonths(plusDays(20), 12), cost: 455.5, lastDoneDate: TODAY, status: 'ok', provider: 'Direct Line' });
    // Paid late: it still moves on to next year's date.
    const taxed = (await t.api<VehicleKeyDate>('POST', `${base}/${tax.id}/done`, {})).body;
    expect(taxed.dueDate).toBe(addMonths(plusDays(-2), 12));
    // A one-off needs to be told what comes next.
    expect((await t.api('POST', `${base}/${warranty.id}/done`, {})).status).toBe(400);
    expect((await t.api('POST', `${base}/${insurance.id}/done`, { nextDate: TODAY })).status).toBe(400);
    expect((await t.api('POST', `${base}/${insurance.id}/done`, { doneOn: plusDays(3) })).status).toBe(400);

    const patched = (await t.api<VehicleKeyDate>('PATCH', `${base}/${custom.id}`, { dueDate: plusDays(90), notes: 'Front pair' })).body;
    expect(patched).toMatchObject({ dueDate: plusDays(90), notes: 'Front pair', status: 'ok' });
    expect((await t.api('DELETE', `${base}/${custom.id}`)).status).toBe(200);
    expect((await t.api('DELETE', `${base}/${custom.id}`)).status).toBe(404);
    // A date belongs to its own vehicle.
    const other = (await addVehicle(t, { nickname: 'Other' })).body;
    expect((await t.api('PATCH', `/api/vehicles/${other.id}/dates/${insurance.id}`, { notes: 'x' })).status).toBe(404);
  });

  it('servicing falls due by date or by mileage, whichever comes first', async () => {
    const v = (await addVehicle(t)).body;
    await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 12_000, date: '2026-06-01' });
    await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 15_660, date: '2026-12-01' }); // 20 miles a day
    const service = (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${v.id}/dates`, { kind: 'service', dueDate: '2027-06-01', intervalMiles: 18_000, lastDoneMiles: 0, lastDoneDate: '2025-06-01' })).body;
    // 18,000 − 15,780 (today's estimate) = 2,220 miles to go; at 20 a day that is 117 days after the last reading.
    expect(service).toMatchObject({ dueMiles: 18_000, milesLeft: 2220, dateByMiles: '2027-03-28', effectiveDate: '2027-03-28', dueDate: '2027-06-01', status: 'ok' });

    const agenda = (await t.api<AgendaItem[]>('GET', `/api/agenda?from=${TODAY}&to=2027-12-31`)).body.filter((a) => a.module === 'vehicles');
    expect(agenda).toHaveLength(1);
    // Due by mileage, so its date moves with every reading: this module sends its reminders itself
    // (once per stage), and core is told not to (see "mileage reminders" below).
    expect(agenda[0]).toMatchObject({ id: `date:${service.id}`, date: '2027-03-28', title: 'Polestar: service due', remindDaysBefore: [], adultOnly: true, notifyKind: 'vehicle', url: `/vehicles/${v.id}` });
    expect(service.remindDaysBefore).toEqual([30, 7]);
    expect(agenda[0].detail).toContain('18,000 miles');

    // Done: logged in the history, the odometer noted, the next one counted from the day and the mileage.
    const done = (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${v.id}/dates/${service.id}/done`, { miles: 15_800, cost: 289, garage: 'Polestar Bristol', work: 'Annual service, cabin filter' })).body;
    expect(done).toMatchObject({ dueDate: '2027-12-07', lastDoneDate: TODAY, lastDoneMiles: 15_800, dueMiles: 33_800, cost: 289 });
    const after = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    expect(after.services).toHaveLength(1);
    expect(after.services[0]).toMatchObject({ date: TODAY, miles: 15_800, garage: 'Polestar Bristol', work: 'Annual service, cabin filter', cost: 289 });
    expect(after.odometer[0]).toMatchObject({ date: TODAY, miles: 15_800, note: 'Service' });

    // Already past the mileage: overdue whatever the date says.
    await t.api('PATCH', `/api/vehicles/${v.id}/dates/${service.id}`, { lastDoneMiles: 0, intervalMiles: 10_000 });
    const overdue = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.keyDates.find((d) => d.id === service.id)!;
    expect(overdue.status).toBe('overdue');
    expect(overdue.milesLeft).toBeLessThan(0);
  });

  it('keeps a service history that can be edited and removed', async () => {
    const v = (await addVehicle(t)).body;
    const made = await t.api('POST', `/api/vehicles/${v.id}/services`, { date: '2026-05-01', miles: 11_000, garage: 'Kwik Fit', work: 'Two front tyres', cost: 310 });
    expect(made.body).toMatchObject({ date: '2026-05-01', miles: 11_000, cost: 310 });
    expect((await t.api('POST', `/api/vehicles/${v.id}/services`, { date: plusDays(1) })).status).toBe(400);
    expect((await t.api('POST', `/api/vehicles/${v.id}/services`, { garage: 'x' })).status).toBe(400);
    const patched = await t.api('PATCH', `/api/vehicles/${v.id}/services/${made.body.id}`, { cost: 299.99, work: 'Two front tyres, tracking' });
    expect(patched.body).toMatchObject({ cost: 299.99, work: 'Two front tyres, tracking', garage: 'Kwik Fit' });
    // Its mileage went into the mileage log.
    expect((await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.odometer).toHaveLength(1);
    const removeFor = vi.fn(() => 0);
    t.app.services.attachments = { removeFor, count: () => 0 };
    expect((await t.api('DELETE', `/api/vehicles/${v.id}/services/${made.body.id}`)).status).toBe(200);
    // Kept in Recently deleted: its receipts stay until it is finally removed.
    expect(removeFor).not.toHaveBeenCalled();
    const trashed = (await t.api<{ id: string; recordType: string }[]>('GET', '/api/trash')).body.find((i) => i.recordType === 'vehicles.service')!;
    expect((await t.api('DELETE', `/api/trash/${trashed.id}`)).status).toBe(200);
    expect(removeFor).toHaveBeenCalledWith('vehicles.service', made.body.id);
    await t.api('DELETE', `/api/vehicles/${v.id}`);
    expect(removeFor).not.toHaveBeenCalledWith('vehicles.vehicle', v.id);
    const car = (await t.api<{ id: string; recordType: string }[]>('GET', '/api/trash')).body.find((i) => i.recordType === 'vehicles.vehicle')!;
    await t.api('DELETE', `/api/trash/${car.id}`);
    expect(removeFor).toHaveBeenCalledWith('vehicles.vehicle', v.id);
  });

  /* ───────────── Mileage ───────────── */

  it('odometer readings never go backwards', async () => {
    const v = (await addVehicle(t)).body;
    const url = `/api/vehicles/${v.id}/odometer`;
    expect((await t.api('POST', url, { miles: 12_000, date: '2026-06-01' })).status).toBe(200);
    expect((await t.api('POST', url, { miles: 15_660, date: '2026-12-01', note: 'After the Cornwall trip' })).status).toBe(200);
    const lower = await t.api<{ message: string }>('POST', url, { miles: 15_000 });
    expect(lower.status).toBe(400);
    expect(lower.body.message).toContain('15,660 miles recorded on 1 December 2026');
    const higher = await t.api<{ message: string }>('POST', url, { miles: 16_000, date: '2026-09-01' });
    expect(higher.status).toBe(400);
    expect(higher.body.message).toContain('recorded later');
    expect((await t.api('POST', url, { miles: 13_840, date: '2026-09-01' })).status).toBe(200);
    expect((await t.api('POST', url, { miles: 20_000, date: plusDays(1) })).status).toBe(400); // no future readings
    expect((await t.api('POST', url, { miles: 12.5 })).status).toBe(400);
    expect((await t.api('POST', url, { miles: -1 })).status).toBe(400);
    // A second reading on the same day corrects the first.
    const corrected = await t.api('POST', url, { miles: 15_700, date: '2026-12-01' });
    expect(corrected.status).toBe(200);

    const d = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    expect(d.odometer.map((r) => r.miles)).toEqual([15_700, 13_840, 12_000]);
    expect(d.odometer[0].note).toBe('After the Cornwall trip');
    expect(d.mileage.latest).toEqual({ date: '2026-12-01', miles: 15_700 });
    expect(d.mileage.projectedAnnual).toBe(7380);
    expect((await t.api<VehicleSummary[]>('GET', '/api/vehicles/summary')).body[0].mileage).toEqual({ latestMiles: 15_700, latestDate: '2026-12-01', projectedAnnual: 7380 });

    expect((await t.api('DELETE', `${url}/${d.odometer[0].id}`)).status).toBe(200);
    expect((await t.api('DELETE', `${url}/${d.odometer[0].id}`)).status).toBe(404);
  });

  it('a reading far above the last one gets an "is this right?", like a lower one', async () => {
    const v = (await addVehicle(t)).body;
    const url = `/api/vehicles/${v.id}/odometer`;
    await t.api('POST', url, { miles: 18_768, date: '2026-12-01' });
    // An extra digit: 168,912 miles in 6 days.
    const typo = await t.api<{ error: string; message: string }>('POST', url, { miles: 187_680 });
    expect(typo.status).toBe(409);
    expect(typo.body.error).toBe('check_reading');
    expect(typo.body.message).toContain('168,912 miles since 1 December 2026');
    expect((await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.odometer).toHaveLength(1);
    // A long trip is fine; and the family can say a big jump is right.
    expect((await t.api('POST', url, { miles: 19_500 })).status).toBe(200);
    expect((await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 40_000, confirmed: true })).status).toBe(200);
  });

  it('a charge bigger than the battery gets an "is this right?"', async () => {
    const v = (await addVehicle(t, { batteryKwh: 64.8 })).body;
    const url = `/api/vehicles/${v.id}/charges`;
    const big = await t.api<{ error: string; message: string }>('POST', url, { kwh: 500 });
    expect(big.status).toBe(409);
    expect(big.body).toMatchObject({ error: 'check_charge' });
    expect(big.body.message).toContain('64.8 kWh');
    const ok = await t.api<{ id: string }>('POST', url, { kwh: 60 });
    expect(ok.status).toBe(200);
    expect((await t.api('PATCH', `${url}/${ok.body.id}`, { kwh: 300 })).status).toBe(409);
    expect((await t.api('PATCH', `${url}/${ok.body.id}`, { kwh: 90, confirmed: true })).status).toBe(200);
  });

  /* ───────────── Finance ───────────── */

  const PCP = { type: 'pcp', lender: 'Polestar Financial Services', agreementNumber: 'PF-1', startDate: '2024-03-15', termMonths: 48, monthlyPayment: 449.5, paymentDay: 15, deposit: 5000, apr: 6.9, balloon: 18_500, annualMileage: 8000, excessPencePerMile: 14.4 };

  it('PCP: schedule, mileage allowance, equity, costs and reminders', async () => {
    const v = (await addVehicle(t)).body;
    await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 12_000, date: '2026-06-01' });
    await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 15_660, date: '2026-12-01' }); // 20 a day
    const saved = await t.api<VehicleDetail>('PUT', `/api/vehicles/${v.id}/finance`, PCP);
    expect(saved.status).toBe(200);
    const f = saved.body.finance!;
    expect(f).toMatchObject({ type: 'pcp', paymentsMade: 32, paymentsRemaining: 16, nextPaymentDate: '2026-12-15', endDate: '2028-03-15', remainingToPay: 7192, totalPayable: 45_076, equity: null });
    // 470 days from the last reading to the end at 20 a day: 15,660 + 9,400 = 25,060 against 32,000 allowed.
    expect(f.mileage).toMatchObject({ allowedAtEnd: 32_000, projectedAtEnd: 25_060, excessMiles: 0, excessCharge: 0 });
    expect(f.options.map((o) => o.key)).toEqual(['keep', 'hand-back', 'part-exchange']);
    expect(saved.body.replacement).toMatchObject({ targetDate: '2028-03-15', dateFromFinance: true, monthsLeft: 16 });

    // A valuation gives an equity estimate.
    const valued = (await t.api<VehicleDetail>('PATCH', `/api/vehicles/${v.id}`, { currentValue: 21_000 })).body;
    expect(valued.finance?.equity).toBe(2500);
    expect(valued.finance?.options[2].body).toContain('£2,500');

    // Driving more: over the allowance.
    await t.api('PUT', `/api/vehicles/${v.id}/finance`, { ...PCP, annualMileage: 5000 });
    const over = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.finance!.mileage!;
    expect(over).toMatchObject({ allowedAtEnd: 20_000, excessMiles: 5060, excessCharge: 728.64 });
    await t.api('PUT', `/api/vehicles/${v.id}/finance`, PCP);

    const costs = (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'vehicles');
    expect(costs.find((c) => c.id === `finance:${v.id}`)).toMatchObject({ label: 'Polestar PCP payment', category: 'transport', amount: 449.5, frequency: 'monthly', nextDue: '2026-12-15', endsOn: '2028-03-15', estimated: false });
    expect(costs.find((c) => c.id === `balloon:${v.id}`)).toMatchObject({ amount: 18_500, frequency: 'one-off', nextDue: '2028-03-15' });

    const agenda = (await t.api<AgendaItem[]>('GET', '/api/agenda?from=2027-06-01&to=2028-12-31')).body.filter((a) => a.module === 'vehicles');
    const end = agenda.find((a) => a.id === `finance-end:${v.id}`)!;
    expect(end).toMatchObject({ date: '2028-03-15', title: 'Polestar: PCP ends', remindDaysBefore: [90, 30, 7], adultOnly: true });
    expect(end.detail).toContain('final payment £18,500');
    expect(end.detail).toContain('hand it back');
    expect(end.detail).toContain('£2,500 equity');
    // The six-month heads-up is its own dated item (core reminders only look 120 days ahead).
    expect(agenda.find((a) => a.id === `finance-decide:${v.id}`)).toMatchObject({ date: '2027-09-17', remindDaysBefore: [0] });

    const summary = (await t.api<VehicleSummary[]>('GET', '/api/vehicles/summary')).body[0];
    expect(summary.finance).toEqual({ type: 'pcp', lender: 'Polestar Financial Services', monthlyPayment: 449.5, paymentsRemaining: 16, nextPaymentDate: '2026-12-15', endDate: '2028-03-15', daysToEnd: 464, balloon: 18_500 });

    const gone = await t.api<VehicleDetail>('DELETE', `/api/vehicles/${v.id}/finance`);
    expect(gone.body.finance).toBeNull();
    expect((await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'vehicles')).toEqual([]);
  });

  it('core sends the PCP reminders to the adults only', async () => {
    const send = stubNotify(t);
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const v = (await addVehicle(t)).body;
    // Ends 2026-12-15 + … choose a term so the end is exactly 30 days from "today" on the real clock used by core.
    const today = new Date().toISOString().slice(0, 10);
    const start = addMonths(plusDays(30, today), -12);
    await t.api('PUT', `/api/vehicles/${v.id}/finance`, { ...PCP, startDate: start, termMonths: 12, paymentDay: Number(start.slice(8, 10)) });
    vehiclesState(t.app).now = () => new Date(); // core uses the real clock
    const sent = await t.app.registry.sendDueReminders(new Date(`${today}T12:00:00Z`));
    const mine = send.mock.calls.map((c) => c[0]).filter((n) => n.kind === 'vehicle');
    if (plusDays(30, today).slice(8, 10) === start.slice(8, 10)) {
      expect(sent).toBeGreaterThanOrEqual(1);
      expect(mine).toHaveLength(1);
      expect(mine[0].title).toContain('Polestar: PCP ends');
      expect(mine[0].memberIds).toEqual([t.admin.id]);
      expect(mine[0].memberIds).not.toContain(child.member.id);
    }
  });

  it('validates finance and handles HP and leases', async () => {
    const v = (await addVehicle(t)).body;
    const url = `/api/vehicles/${v.id}/finance`;
    expect((await t.api('PUT', url, { ...PCP, termMonths: 0 })).status).toBe(400);
    expect((await t.api('PUT', url, { ...PCP, monthlyPayment: 0 })).status).toBe(400);
    expect((await t.api('PUT', url, { ...PCP, type: 'gift' })).status).toBe(400);
    expect((await t.api('PUT', url, { ...PCP, startDate: '15/03/2024' })).status).toBe(400);
    expect((await t.api('PUT', url, { ...PCP, paymentDay: 32 })).status).toBe(400);

    const lease = (await t.api<VehicleDetail>('PUT', url, { type: 'lease', startDate: '2025-01-10', termMonths: 36, monthlyPayment: 399 })).body;
    expect(lease.finance).toMatchObject({ type: 'lease', paymentDay: 10, endDate: '2028-01-10', options: [], equity: null, mileage: null });
    const agenda = (await t.api<AgendaItem[]>('GET', '/api/agenda?from=2027-12-01&to=2028-02-01')).body.filter((a) => a.module === 'vehicles');
    expect(agenda).toHaveLength(1);
    expect(agenda[0]).toMatchObject({ title: 'Polestar: lease ends', remindDaysBefore: [90, 30, 7] });
    const costs = (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'vehicles');
    expect(costs.map((c) => c.label)).toEqual(['Polestar lease payment']);
  });

  /* ───────────── Costs from key dates ───────────── */

  it('reports insurance, tax, breakdown and servicing as costs in the right categories', async () => {
    const v = (await addVehicle(t)).body;
    const base = `/api/vehicles/${v.id}/dates`;
    await t.api('POST', base, { kind: 'insurance', dueDate: '2027-04-01', cost: 41.5, costPeriod: 'month' });
    await t.api('POST', base, { kind: 'tax', dueDate: '2027-03-01', cost: 195 });
    await t.api('POST', base, { kind: 'breakdown', dueDate: '2027-05-01', cost: 89 });
    await t.api('POST', base, { kind: 'service', dueDate: '2027-06-01', cost: 300, repeatMonths: 24 });
    await t.api('POST', base, { kind: 'mot', dueDate: '2027-06-14' }); // no cost: not reported
    const costs = (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'vehicles');
    const by = (label: string) => costs.find((c) => c.label === label);
    expect(costs).toHaveLength(4);
    expect(by('Polestar insurance')).toMatchObject({ category: 'insurance', amount: 41.5, frequency: 'monthly', estimated: false });
    expect(by('Polestar road tax')).toMatchObject({ category: 'transport', amount: 195, frequency: 'yearly', nextDue: '2027-03-01' });
    expect(by('Polestar breakdown cover')).toMatchObject({ category: 'insurance', amount: 89, frequency: 'yearly' });
    // £300 every two years is £300 on the day, not £150 every year.
    expect(by('Polestar service')).toMatchObject({ category: 'transport', amount: 300, frequency: 'one-off', nextDue: '2027-06-01', estimated: false });
    // A sold car costs nothing and reminds about nothing.
    await t.api('PATCH', `/api/vehicles/${v.id}`, { archived: true });
    expect((await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'vehicles')).toEqual([]);
    expect((await t.api<AgendaItem[]>('GET', `/api/agenda?from=${TODAY}&to=2028-01-01`)).body.filter((a) => a.module === 'vehicles')).toEqual([]);
  });

  /* ───────────── Replacement planning ───────────── */

  it('plans the replacement: date, savings target, shortlist and running costs', async () => {
    t.app.services.energy = { electricityUnitRate: () => 27, gasUnitRate: () => null };
    const v = (await addVehicle(t, { milesPerKwh: 3 })).body;
    await t.api('PUT', `/api/vehicles/${v.id}/finance`, PCP);
    await t.api('POST', `/api/vehicles/${v.id}/dates`, { kind: 'tax', dueDate: '2027-03-01', cost: 195 });
    await t.api('POST', `/api/vehicles/${v.id}/dates`, { kind: 'insurance', dueDate: '2027-04-01', cost: 40, costPeriod: 'month' });

    const planned = (await t.api<VehicleDetail>('PUT', `/api/vehicles/${v.id}/replacement`, { budget: 6000, savedSoFar: 1200, notes: 'Something with a bigger boot' })).body;
    // 16 months to the end of the PCP; £4,800 to find = £300 a month.
    expect(planned.replacement).toMatchObject({ targetDate: '2028-03-15', dateFromFinance: true, monthsLeft: 16, stillToSave: 4800, monthlySaving: 300, notes: 'Something with a bigger boot' });
    // 8,000 miles a year (the PCP allowance) at 27p ÷ 3 miles per kWh ÷ 0.9 = 10p a mile.
    expect(planned.replacement.current).toEqual({ annualMiles: 8000, financePerYear: 5394, energyPerYear: 800, taxPerYear: 195, insurancePerYear: 480, totalPerYear: 6869 });

    const own = (await t.api<VehicleDetail>('PUT', `/api/vehicles/${v.id}/replacement`, { replaceOn: '2027-06-07' })).body;
    expect(own.replacement).toMatchObject({ targetDate: '2027-06-07', dateFromFinance: false, monthsLeft: 6, monthlySaving: 800 });

    const base = `/api/vehicles/${v.id}/candidates`;
    const ev = await t.api('POST', base, { name: 'Kia EV6', link: 'https://www.kia.com/uk/new-cars/ev6/', price: 45_000, rangeMiles: 328, monthlyFinance: 499, milesPerKwh: 3.6, taxPerYear: 195, insurancePerYear: 620, pros: 'Fast charging', cons: 'Firm ride' });
    expect(ev.status).toBe(200);
    // 8,000 × (27 ÷ 3.6 ÷ 0.9 = 8.33p) = £666.40
    expect(ev.body.running).toEqual({ annualMiles: 8000, financePerYear: 5988, energyPerYear: 666.4, taxPerYear: 195, insurancePerYear: 620, totalPerYear: 7469.4 });
    expect(ev.body.differencePerYear).toBe(600.4);
    const petrol = await t.api('POST', base, { name: 'Skoda Octavia', fuel: 'petrol', mpg: 50, monthlyFinance: 350 });
    // 8,000 ÷ 50 mpg × 4.546 litres × 140p = £1,018.30
    expect(petrol.body.running.energyPerYear).toBe(1018.3);
    expect(petrol.body.running.taxPerYear).toBeNull();
    expect((await t.api('POST', base, { name: '' })).status).toBe(400);
    expect((await t.api('POST', base, { name: 'Dodgy', link: 'javascript:alert(1)' })).status).toBe(400);

    const patched = await t.api('PATCH', `${base}/${petrol.body.id}`, { taxPerYear: 195, notes: 'Estate' });
    expect(patched.body).toMatchObject({ taxPerYear: 195, notes: 'Estate', mpg: 50 });
    expect((await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.candidates.map((c) => c.name)).toEqual(['Kia EV6', 'Skoda Octavia']);
    expect((await t.api('DELETE', `${base}/${ev.body.id}`)).status).toBe(200);
    expect((await t.api('DELETE', `${base}/${ev.body.id}`)).status).toBe(404);
  });

  /* ───────────── Battery ───────────── */

  it('remembers a battery level typed in by hand, with the time', async () => {
    t.app.services.energy = { electricityUnitRate: () => 27, gasUnitRate: () => null };
    const v = (await addVehicle(t)).body;
    const set = (await t.api<VehicleDetail>('PUT', `/api/vehicles/${v.id}/battery`, { percent: 40, charging: 'not-charging' })).body;
    expect(set.battery).toMatchObject({ source: 'manual', percent: 40, charging: 'not-charging', updatedAt: NOW, stale: false, rangeEstimated: true, homeAssistant: 'not-set-up' });
    expect(set.battery?.rangeMiles).toBe(105); // 40% of 75 kWh at 3.5 miles per kWh
    // 30 kWh into the battery = 33.3 from the wall, 4.5 hours at 7.4 kW, £9 at 27p.
    expect(set.battery?.toTarget).toEqual({ targetPercent: 80, energyKwh: 33.3, hours: 4.5, cost: 9 });
    expect(set.tonight).toMatchObject({ status: 'plan', currentPercent: 40, flatRate: true });
    expect((await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 140 })).status).toBe(400);

    // Two days on, the figure is too old to plan with.
    setClock(t, '2026-12-09T18:00:00.000Z');
    const later = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    expect(later.battery).toMatchObject({ percent: 40, stale: true, charging: 'unknown' });
    expect(later.tonight?.status).toBe('typical');

    const cleared = (await t.api<VehicleDetail>('PUT', `/api/vehicles/${v.id}/battery`, { percent: null })).body;
    expect(cleared.battery).toMatchObject({ source: 'none', percent: null });
  });

  it('reads the battery from Home Assistant when it is there, and copes kindly when it is not', async () => {
    const sensors = { battery: 'sensor.polestar_battery_charge_level', charging: 'sensor.polestar_charging_status', range: 'sensor.polestar_range', chargerPower: 'sensor.wallbox_power' };
    const v = (await addVehicle(t, { sensors })).body;
    expect(v.sensors).toEqual(sensors);
    // No smart-home module at all.
    expect(v.battery).toMatchObject({ source: 'none', homeAssistant: 'not-connected', percent: null });

    // Set up but not answering: fall back to the hand-typed level.
    t.app.services.smarthome = { connected: () => false, state: () => null };
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 55 });
    expect((await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.battery).toMatchObject({ source: 'manual', percent: 55, homeAssistant: 'not-connected' });

    // Connected, but the sensors are unknown to it.
    t.app.services.smarthome = { connected: () => true, state: () => null };
    expect((await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.battery).toMatchObject({ source: 'manual', percent: 55, homeAssistant: 'no-reading' });

    // A module that throws must not break the page.
    t.app.services.smarthome = { connected: () => true, state: () => { throw new Error('boom'); } };
    expect((await t.api('GET', `/api/vehicles/${v.id}`)).status).toBe(200);

    const states: Record<string, { state: string; attributes: Record<string, unknown>; lastChanged: string | null }> = {
      [sensors.battery]: { state: '62', attributes: { unit_of_measurement: '%' }, lastChanged: '2026-12-07T17:40:00.000Z' },
      [sensors.charging]: { state: 'Charging', attributes: {}, lastChanged: null },
      [sensors.range]: { state: '250', attributes: { unit_of_measurement: 'km' }, lastChanged: null },
      [sensors.chargerPower]: { state: '7200', attributes: { unit_of_measurement: 'W' }, lastChanged: null },
    };
    t.app.services.smarthome = { connected: () => true, state: (id) => states[id] ?? null };
    const live = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    expect(live.battery).toMatchObject({ source: 'home-assistant', percent: 62, charging: 'charging', rangeMiles: 155, rangeEstimated: false, chargerPowerKw: 7.2, updatedAt: '2026-12-07T17:40:00.000Z', homeAssistant: 'ok', stale: false });
    // 18% of 75 kWh = 13.5 kWh, 15 from the wall, at the charger's live 7.2 kW.
    expect(live.battery?.toTarget).toMatchObject({ energyKwh: 15, hours: 2.08, cost: null });
    expect((await t.api<VehicleSummary[]>('GET', '/api/vehicles/summary')).body[0].battery?.percent).toBe(62);

    // "unavailable" is not a level.
    states[sensors.battery] = { state: 'unavailable', attributes: {}, lastChanged: null };
    expect((await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.battery).toMatchObject({ source: 'manual', percent: 55, charging: 'charging' });
  });

  /* ───────────── Electricity set-up, plan, charging log ───────────── */

  it('electricity for charging: defaults to the household tariff, then an overnight rate', async () => {
    const first = (await t.api<ChargingSetup>('GET', '/api/vehicles/charging/setup')).body;
    expect(first).toMatchObject({ mode: 'standard', standardRate: null, householdRate: null, effectiveStandardRate: null, ready: false, eveningNotify: false });
    expect(first.regions).toHaveLength(14);
    expect(first.regions.find((r) => r.code === 'L')?.name).toBe('South West England');

    t.app.services.energy = { electricityUnitRate: () => 26.35, gasUnitRate: () => null };
    expect((await t.api<ChargingSetup>('GET', '/api/vehicles/charging/setup')).body).toMatchObject({ householdRate: 26.35, effectiveStandardRate: 26.35, ready: true });

    const url = '/api/vehicles/charging/setup';
    expect((await t.api('PUT', url, { standardRate: -1 })).status).toBe(400);
    expect((await t.api('PUT', url, { offPeakStart: '25:00' })).status).toBe(400);
    expect((await t.api('PUT', url, { mode: 'agile' })).status).toBe(400); // needs a region
    expect((await t.api('PUT', url, { mode: 'agile', agileRegion: 'Z' })).status).toBe(400);
    expect((await t.api('PUT', url, { mode: 'overnight', offPeakStart: '01:00', offPeakEnd: '01:00' })).status).toBe(400);

    const saved = (await t.api<ChargingSetup>('PUT', url, { mode: 'overnight', standardRate: 28, offPeakStart: '23:30', offPeakEnd: '05:30', offPeakRate: 7 })).body;
    expect(saved).toMatchObject({ mode: 'overnight', standardRate: 28, effectiveStandardRate: 28, offPeakRate: 7, ready: true });

    const v = (await addVehicle(t)).body;
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 40 });
    const d = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    expect(d.tonight).toMatchObject({ status: 'plan', headline: 'Plug in tonight. Cheapest: 23:30–04:00, about £2.33', saving: 7 });
    // 7p ÷ 3.5 miles per kWh ÷ 0.9 = 2.22p a mile; an unknown mileage falls back to the UK average of 142 miles a week.
    expect(d.charging).toMatchObject({ homeRate: 7, costPerMile: 2.22, weeklyMiles: 142, weeklyCost: 3.15, averageMonthlyHomeCost: null });

    // A "what if" without saving anything.
    const whatIf = (await t.api<ChargePlan>('GET', `/api/vehicles/${v.id}/plan?current=10&target=100&readyBy=06:00`)).body;
    expect(whatIf).toMatchObject({ status: 'plan', currentPercent: 10, targetPercent: 100, energyKwh: 75, readyBy: '2026-12-08T06:00:00.000Z' });
    expect(whatIf.hours).toBeCloseTo(10.14, 1);
    expect(whatIf.window).toMatchObject({ startLabel: '19:21', endLabel: '05:30' }); // 10 hours cannot all be cheap: it takes every cheap hour and ends with them
    expect((await t.api('GET', `/api/vehicles/${v.id}/plan?current=150`)).status).toBe(400);
    expect((await t.api('GET', `/api/vehicles/${v.id}/plan?readyBy=noon`)).status).toBe(400);

    const prices = (await t.api<{ from: string; to: string; rate: number }[]>('GET', '/api/vehicles/charging/prices')).body;
    expect(prices[0]).toMatchObject({ from: '2026-12-07T18:00:00.000Z', to: '2026-12-07T23:30:00.000Z', rate: 28 });
    expect(prices[1]).toMatchObject({ to: '2026-12-08T05:30:00.000Z', rate: 7 });
    expect(prices[prices.length - 1].to).toBe('2026-12-09T00:00:00.000Z');
  });

  it('half-hourly prices from Octopus: fetched, cached, used for the plan, and kept when a refresh fails', async () => {
    const fetch = octopusFetch();
    vehiclesState(t.app).fetch = fetch;
    const v = (await addVehicle(t)).body;
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 40 });
    await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'agile', agileRegion: 'L', standardRate: 30 });
    const setup = (await t.api<ChargingSetup>('POST', '/api/vehicles/charging/refresh')).body;
    expect(setup.agile).toMatchObject({ product: 'AGILE-24-10-01', fetchedAt: NOW, knownUntil: '2026-12-08T23:00:00.000Z', problem: null });
    expect(setup.ready).toBe(true);
    const rateCalls = fetch.mock.calls.filter((c) => c[0].includes('standard-unit-rates'));
    expect(rateCalls.length).toBeGreaterThanOrEqual(1);
    expect(rateCalls[0][0]).toContain('/electricity-tariffs/E-1R-AGILE-24-10-01-L/standard-unit-rates/');
    expect(new URL(rateCalls[0][0]).searchParams.get('period_to')).toBe('2026-12-09T00:00:00.000Z');

    // 4.5 hours; the cheap block is 01:00–04:00, so the best window wraps around it.
    const plan = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.tonight!;
    expect(plan.status).toBe('plan');
    expect(plan.pricesEstimated).toBe(false);
    expect(plan.window?.cost).toBeCloseTo((3 * 7.4 * 9.45 + 1.5046 * 7.4 * 31.5) / 100, 1);
    expect(at(plan.window!.start)).toBeLessThanOrEqual(at('2026-12-08T01:00:00Z'));
    expect(at(plan.window!.end)).toBeGreaterThanOrEqual(at('2026-12-08T04:00:00Z'));
    expect(plan.saving).toBeGreaterThan(4);
    expect(plan.headline).toMatch(/^Plug in tonight\. Cheapest: \d\d:\d\d–\d\d:\d\d, about £\d+\.\d\d$/);

    // Reading pages does not hammer Octopus: the cache is fresh.
    const before = fetch.mock.calls.length;
    await t.api('GET', '/api/vehicles');
    await t.api('GET', '/api/vehicles/charging/prices');
    await vehiclesModule(t.app).jobs.refreshAgile();
    expect(fetch.mock.calls.length).toBe(before);

    // Octopus goes away: the last prices carry on, with a plain note, and nothing fails.
    vehiclesState(t.app).fetch = octopusFetch({ fail: true });
    setClock(t, '2026-12-07T18:02:00.000Z'); // asked by hand again after a minute
    const failed = await t.api<ChargingSetup>('POST', '/api/vehicles/charging/refresh');
    expect(failed.status).toBe(200);
    expect(failed.body.agile.problem).toContain('last ones');
    expect(failed.body.agile.knownUntil).toBe('2026-12-08T23:00:00.000Z');
    expect((await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.tonight?.status).toBe('plan');

    // A different region starts again from nothing rather than using the wrong prices.
    await t.api('PUT', '/api/vehicles/charging/setup', { agileRegion: 'A' });
    await vehiclesModule(t.app).jobs.refreshAgile(true);
    const other = (await t.api<ChargingSetup>('GET', '/api/vehicles/charging/setup')).body;
    expect(other.agile).toMatchObject({ knownUntil: null, product: null });
    expect(other.agile.problem).toContain("Couldn't fetch");
    // With no half-hourly prices the standard rate stands in, and the plan says so.
    const standIn = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.tonight!;
    expect(standIn).toMatchObject({ status: 'plan', pricesEstimated: true, flatRate: true });
  });

  it('keeps a charging log with monthly totals and an average for the budget', async () => {
    await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'overnight', standardRate: 28, offPeakRate: 7 });
    const v = (await addVehicle(t)).body;
    const url = `/api/vehicles/${v.id}/charges`;
    const home = await t.api('POST', url, { kwh: 40, date: '2026-11-03' });
    expect(home.body).toMatchObject({ kwh: 40, cost: 2.8, costEstimated: true, location: 'home' }); // priced at the overnight rate
    await t.api('POST', url, { kwh: 30, date: '2026-11-20', cost: 2.4 });
    await t.api('POST', url, { kwh: 35, date: '2026-11-14', cost: 27.65, location: 'public', note: 'Gridserve, Exeter' });
    await t.api('POST', url, { kwh: 50, date: '2026-10-09', cost: 3.5 });
    await t.api('POST', url, { kwh: 20, date: '2026-12-02', cost: 1.4 });
    const unpriced = await t.api('POST', url, { kwh: 22, date: '2026-12-05', location: 'public' });
    expect(unpriced.body).toMatchObject({ cost: null, costEstimated: false });
    expect((await t.api('POST', url, { kwh: 0 })).status).toBe(400);
    expect((await t.api('POST', url, { kwh: 10, date: plusDays(2) })).status).toBe(400);

    const d = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    expect(d.charges.map((c) => c.date)).toEqual(['2026-12-05', '2026-12-02', '2026-11-20', '2026-11-14', '2026-11-03', '2026-10-09']);
    expect(d.charging?.months).toEqual([
      { month: '2026-12', sessions: 2, kwh: 42, cost: 1.4, homeCost: 1.4, publicCost: 0 },
      { month: '2026-11', sessions: 3, kwh: 105, cost: 32.85, homeCost: 5.2, publicCost: 27.65 },
      { month: '2026-10', sessions: 1, kwh: 50, cost: 3.5, homeCost: 3.5, publicCost: 0 },
    ]);
    // October and November are the whole months on record: (£3.50 + £5.20) ÷ 2.
    expect(d.charging).toMatchObject({ averageMonthlyHomeCost: 4.35, averageFromLog: true });
    const cost = (await t.api<CostItem[]>('GET', '/api/costs')).body.find((c) => c.id === `charging:${v.id}`);
    expect(cost).toMatchObject({ label: 'Polestar home charging', category: 'transport', amount: 4.35, frequency: 'monthly', estimated: true });

    // Changing the kWh re-prices an estimate, but leaves a typed-in cost alone.
    expect((await t.api('PATCH', `${url}/${home.body.id}`, { kwh: 50 })).body).toMatchObject({ kwh: 50, cost: 3.5, costEstimated: true });
    const typed = d.charges.find((c) => c.date === '2026-11-20')!;
    expect((await t.api('PATCH', `${url}/${typed.id}`, { kwh: 31 })).body).toMatchObject({ kwh: 31, cost: 2.4, costEstimated: false });
    expect((await t.api('DELETE', `${url}/${typed.id}`)).status).toBe(200);
    expect((await t.api('DELETE', `${url}/${typed.id}`)).status).toBe(404);
  });

  it('with no charging log, the budget figure comes from the mileage', async () => {
    t.app.services.energy = { electricityUnitRate: () => 27, gasUnitRate: () => null };
    const v = (await addVehicle(t, { milesPerKwh: 3 })).body;
    // Nothing to go on yet: no estimate rather than a made-up one.
    expect((await t.api<CostItem[]>('GET', '/api/costs')).body.find((c) => c.id === `charging:${v.id}`)).toBeUndefined();
    await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 12_000, date: '2026-06-01' });
    await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 15_660, date: '2026-12-01' });
    const d = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    // 7,300 miles a year at 10p a mile = £730 a year.
    expect(d.charging).toMatchObject({ costPerMile: 10, weeklyMiles: 140, weeklyCost: 14, averageMonthlyHomeCost: 60.83, averageFromLog: false });
  });

  /* ───────────── DVLA ───────────── */

  const DVLA_ANSWER = { registrationNumber: 'AB12CDE', taxStatus: 'Taxed', taxDueDate: '2027-03-01', motStatus: 'Valid', motExpiryDate: '2027-06-14', make: 'POLESTAR', colour: 'GREY', fuelType: 'ELECTRICITY', yearOfManufacture: 2023, monthOfFirstRegistration: '2023-06' };

  it('the DVLA key is saved by an admin, never shown again, and everything works without it', async () => {
    expect((await t.api('GET', '/api/vehicles/dvla/status')).body).toEqual({ configured: false });
    const none = await t.api<DvlaLookup>('POST', '/api/vehicles/dvla/lookup', { registration: 'AB12CDE' });
    expect(none.status).toBe(200);
    expect(none.body).toMatchObject({ ok: false, reason: 'no-key' });

    expect((await t.api('PUT', '/api/vehicles/dvla/key', { apiKey: 'short' })).status).toBe(400);
    const saved = await t.api('PUT', '/api/vehicles/dvla/key', { apiKey: 'dvla-secret-key-123' });
    expect(saved.body).toEqual({ configured: true });
    expect(JSON.stringify(saved.body)).not.toContain('dvla-secret');
    expect(t.app.settings.get().integrations.dvlaApiKey).toBe('dvla-secret-key-123');
    // Another adult sees only that it is set up.
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    expect((await as(t, adult.cookie, 'GET', '/api/vehicles/dvla/status')).body).toEqual({ configured: true });
    expect((await as(t, adult.cookie, 'GET', '/api/settings')).body.integrations.dvlaApiKey).toBe('');

    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => json(DVLA_ANSWER));
    vehiclesState(t.app).fetch = fetch;
    const found = await as<DvlaLookup>(t, adult.cookie, 'POST', '/api/vehicles/dvla/lookup', { registration: 'ab12 cde' });
    expect(found.body).toMatchObject({ ok: true, make: 'Polestar', colour: 'Grey', fuel: 'electric', year: 2023, taxDueDate: '2027-03-01', motExpiryDate: '2027-06-14' });
    expect((fetch.mock.calls[0][1]?.headers as Record<string, string>)['x-api-key']).toBe('dvla-secret-key-123');

    expect((await t.api('DELETE', '/api/vehicles/dvla/key')).body).toEqual({ configured: false });
    expect(t.app.settings.get().integrations.dvlaApiKey).toBe('');
  });

  it('a DVLA refresh fills in the car and its tax and MOT dates', async () => {
    await t.api('PUT', '/api/vehicles/dvla/key', { apiKey: 'dvla-secret-key-123' });
    const answer = { ...DVLA_ANSWER };
    const fetch = vi.fn(async () => json(answer));
    vehiclesState(t.app).fetch = fetch;
    const v = (await addVehicle(t, { make: '', colour: '', year: null })).body;

    const refreshed = (await t.api<VehicleDetail>('POST', `/api/vehicles/${v.id}/dvla/refresh`)).body;
    expect(refreshed).toMatchObject({ make: 'Polestar', colour: 'Grey', year: 2023 });
    expect(refreshed.dvla).toEqual({ taxStatus: 'Taxed', taxDueDate: '2027-03-01', motStatus: 'Valid', motExpiryDate: '2027-06-14', firstRegistered: '2023-06', checkedAt: NOW, typeApproval: null });
    expect(refreshed.keyDates.map((d) => [d.kind, d.dueDate, d.source])).toEqual([
      ['tax', '2027-03-01', 'dvla'],
      ['mot', '2027-06-14', 'dvla'],
    ]);

    // Taxed for another year: the date moves on; nothing is duplicated; what the family typed in stays.
    await t.api('PATCH', `/api/vehicles/${v.id}`, { make: 'Polestar (ours)' });
    await t.api('PATCH', `/api/vehicles/${v.id}/dates/${refreshed.keyDates[0].id}`, { cost: 195 });
    answer.taxDueDate = '2028-03-01';
    const again = (await t.api<VehicleDetail>('POST', `/api/vehicles/${v.id}/dvla/refresh`)).body;
    expect(again.make).toBe('Polestar (ours)');
    expect(again.keyDates).toHaveLength(2);
    expect(again.keyDates.find((d) => d.kind === 'tax')).toMatchObject({ dueDate: '2028-03-01', cost: 195 });

    // DVLA lagging behind a renewal the family has already recorded does not drag the date back into the past.
    await t.api('PATCH', `/api/vehicles/${v.id}/dates/${again.keyDates.find((d) => d.kind === 'mot')!.id}`, { dueDate: '2027-12-01' });
    answer.motExpiryDate = '2026-12-01';
    const lag = (await t.api<VehicleDetail>('POST', `/api/vehicles/${v.id}/dvla/refresh`)).body;
    expect(lag.keyDates.find((d) => d.kind === 'mot')).toMatchObject({ dueDate: '2027-12-01', source: 'manual' });
    expect(lag.dvla?.motExpiryDate).toBe('2026-12-01');

    // Failures come back as a reason, and change nothing.
    vehiclesState(t.app).fetch = vi.fn(async () => json({}, 404));
    const missing = await t.api<{ error: string; message: string }>('POST', `/api/vehicles/${v.id}/dvla/refresh`);
    expect(missing.status).toBe(422);
    expect(missing.body.error).toBe('dvla_not_found');
    vehiclesState(t.app).fetch = vi.fn(async () => { throw new TypeError('down'); });
    expect((await t.api('POST', `/api/vehicles/${v.id}/dvla/refresh`)).status).toBe(422);
    expect((await t.api('GET', `/api/vehicles/${v.id}`)).status).toBe(200);
    const noReg = (await addVehicle(t, { nickname: 'Trailer', registration: '' })).body;
    expect((await t.api('POST', `/api/vehicles/${noReg.id}/dvla/refresh`)).status).toBe(422);
  });

  it('a brand-new car gets an estimated first MOT, and the weekly check only asks when it is due', async () => {
    await t.api('PUT', '/api/vehicles/dvla/key', { apiKey: 'dvla-secret-key-123' });
    const fetch = vi.fn(async () => json({ ...DVLA_ANSWER, motStatus: 'No details held by DVLA', motExpiryDate: undefined, monthOfFirstRegistration: '2025-09' }));
    vehiclesState(t.app).fetch = fetch;
    const v = (await addVehicle(t)).body;
    await addVehicle(t, { nickname: 'Trailer', registration: '' });
    const { jobs } = vehiclesModule(t.app);

    expect(await jobs.refreshDvlaAll()).toBe(1); // only the one with a registration
    expect(fetch).toHaveBeenCalledTimes(1);
    const d = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    const mot = d.keyDates.find((k) => k.kind === 'mot')!;
    // DVLA has no MOT date yet: the first one is worked out from the month of first registration, and says so.
    expect(mot).toMatchObject({ dueDate: '2028-09-01', source: 'calculated' });
    expect(mot.notes).toContain('worked out');
    expect(d.mot).toMatchObject({ basis: 'calculated', basisLabel: 'Worked out from first registration', dueDate: '2028-09-01' });

    expect(await jobs.refreshDvlaAll()).toBe(0); // checked moments ago
    setClock(t, '2026-12-13T18:00:00.000Z');
    expect(await jobs.refreshDvlaAll()).toBe(0); // six days: not yet
    setClock(t, '2026-12-14T18:30:00.000Z');
    expect(await jobs.refreshDvlaAll()).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);

    // DVLA being down never throws out of the job.
    setClock(t, '2026-12-22T18:30:00.000Z');
    vehiclesState(t.app).fetch = vi.fn(async () => { throw new TypeError('down'); });
    expect(await jobs.refreshDvlaAll()).toBe(0);
    // Without a key nothing is asked at all.
    await t.api('DELETE', '/api/vehicles/dvla/key');
    const quiet = vi.fn(async () => json(DVLA_ANSWER));
    vehiclesState(t.app).fetch = quiet;
    expect(await jobs.refreshDvlaAll()).toBe(0);
    expect(quiet).not.toHaveBeenCalled();
  });

  /* ───────────── Evening message ───────────── */

  it('sends tonight’s cheapest window once, in the evening, to the adults', async () => {
    const send = stubNotify(t);
    await t.addMember({ name: 'Sam', role: 'child' });
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const v = (await addVehicle(t)).body;
    await addVehicle(t, { nickname: 'Fiesta', fuel: 'petrol' });
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 40 });
    const { jobs } = vehiclesModule(t.app);

    // Switched off by default.
    expect(await jobs.eveningRun()).toBe(0);
    await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'overnight', standardRate: 28, offPeakRate: 7, eveningNotify: true, eveningNotifyTime: '18:30' });
    expect(await jobs.eveningRun()).toBe(0); // 18:00: too early

    setClock(t, '2026-12-07T18:35:00.000Z');
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 40 });
    expect(await jobs.eveningRun()).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    const sent = send.mock.calls[0][0];
    expect(sent).toMatchObject({ kind: 'vehicle', title: '🔌 Polestar: Plug in tonight. Cheapest: 00:30–05:00, about £2.33', url: `/vehicles/${v.id}?tab=charging`, dedupeKey: `vehicles:evening:${v.id}:2026-12-07` });
    expect(sent.body).toContain('saves about £7.00');
    expect([...sent.memberIds!].sort()).toEqual([t.admin.id, jo.member.id].sort());

    expect(await jobs.eveningRun()).toBe(0); // once a day
    setClock(t, '2026-12-08T19:00:00.000Z');
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 85 });
    expect(await jobs.eveningRun()).toBe(0); // already above the target: nothing to say
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('nudges when the battery is low and the car is not plugged in (Home Assistant only)', async () => {
    const send = stubNotify(t);
    const sensors = { battery: 'sensor.polestar_battery', charging: 'binary_sensor.polestar_charger_connected' };
    const v = (await addVehicle(t, { sensors })).body;
    const states: Record<string, { state: string; attributes: Record<string, unknown>; lastChanged: string | null }> = {
      [sensors.battery]: { state: '22', attributes: {}, lastChanged: null },
      [sensors.charging]: { state: 'off', attributes: {}, lastChanged: null },
    };
    t.app.services.smarthome = { connected: () => true, state: (id) => states[id] ?? null };
    await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'overnight', standardRate: 28, offPeakRate: 7, lowBatteryNudge: true, lowBatteryPercent: 30, eveningNotifyTime: '18:00' });
    const { jobs } = vehiclesModule(t.app);

    expect(await jobs.eveningRun()).toBe(1);
    expect(send.mock.calls[0][0]).toMatchObject({ title: '🔋 Polestar is at 22% and not plugged in', dedupeKey: `vehicles:low:${v.id}:2026-12-07` });
    // 22% → 80% is six and a half hours: all five cheap hours, and the rest just before them.
    expect(send.mock.calls[0][0].body).toBe('Cheapest time to charge: 22:58–05:30, about £5.76.');

    // Plugged in the next evening: no nudge (and the evening message is off).
    setClock(t, '2026-12-08T18:10:00.000Z');
    states[sensors.charging] = { state: 'on', attributes: {}, lastChanged: null };
    expect(await jobs.eveningRun()).toBe(0);
    // A hand-typed level never triggers the nudge.
    setClock(t, '2026-12-09T18:10:00.000Z');
    t.app.services.smarthome = undefined;
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 10, charging: 'not-charging' });
    expect(await jobs.eveningRun()).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  /* ───────────── Summary ───────────── */

  it('the summary has what Today and Ember need for each vehicle', async () => {
    await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'overnight', standardRate: 28, offPeakRate: 7 });
    const v = (await addVehicle(t, { motDue: '2027-06-14', taxDue: plusDays(10) })).body;
    await t.api('POST', `/api/vehicles/${v.id}/dates`, { kind: 'insurance', dueDate: plusDays(45), provider: 'Admiral' });
    await t.api('POST', `/api/vehicles/${v.id}/dates`, { kind: 'warranty', dueDate: '2029-06-01' });
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 40 });
    await t.api('PUT', `/api/vehicles/${v.id}/finance`, PCP);
    await addVehicle(t, { nickname: 'Fiesta', fuel: 'petrol', registration: 'XY70 ZZZ' });

    const summary = (await t.api<VehicleSummary[]>('GET', '/api/vehicles/summary')).body;
    expect(summary.map((s) => s.nickname)).toEqual(['Polestar', 'Fiesta']);
    const [ev, petrol] = summary;
    expect(ev.nextDates.map((d) => [d.kind, d.daysLeft, d.status])).toEqual([
      ['tax', 10, 'due-soon'],
      ['insurance', 45, 'ok'],
      ['mot', 189, 'ok'],
    ]);
    expect(ev.battery).toMatchObject({ percent: 40, source: 'manual' });
    expect(ev.tonight?.headline).toBe('Plug in tonight. Cheapest: 00:30–05:00, about £2.33');
    expect(ev.finance).toMatchObject({ type: 'pcp', monthlyPayment: 449.5, paymentsRemaining: 16 });
    expect(petrol).toMatchObject({ registration: 'XY70ZZZ', battery: null, tonight: null, finance: null, mileage: null, nextDates: [] });
  });
});

/* ───────────────────────────── Fixes after review ───────────────────────────── */

describe('vehicles API: fixes after review', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
    setClock(t, NOW);
    vehiclesState(t.app).fetch = vi.fn(async () => {
      throw new TypeError('network is off in tests');
    });
  });
  afterEach(async () => {
    await t.close();
  });

  const DVLA = { registrationNumber: 'AB12CDE', taxStatus: 'Taxed', taxDueDate: '2027-03-01', motStatus: 'Valid', motExpiryDate: '2027-06-14', make: 'POLESTAR', colour: 'GREY', fuelType: 'ELECTRICITY', yearOfManufacture: 2023, monthOfFirstRegistration: '2023-06' };
  const keyDate = async (vehicleId: string, kind: string) => (await t.api<VehicleDetail>('GET', `/api/vehicles/${vehicleId}`)).body.keyDates.filter((d) => d.kind === kind);

  it('signed-out callers are turned away', async () => {
    const v = (await addVehicle(t)).body;
    const out = async (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
      (await t.app.inject({ method, url, ...(body !== undefined ? { payload: body as object } : {}) })).statusCode;
    expect(await out('GET', '/api/vehicles')).toBe(401);
    expect(await out('GET', '/api/vehicles/summary')).toBe(401);
    expect(await out('GET', `/api/vehicles/${v.id}`)).toBe(401);
    expect(await out('POST', '/api/vehicles', { nickname: 'x' })).toBe(401);
    expect(await out('PATCH', `/api/vehicles/${v.id}`, { sensors: { battery: 'sensor.x' } })).toBe(401);
    expect(await out('DELETE', `/api/vehicles/${v.id}`)).toBe(401);
    expect(await out('POST', `/api/vehicles/${v.id}/dates`, { kind: 'mot', dueDate: '2027-01-01' })).toBe(401);
    expect(await out('PUT', '/api/vehicles/dvla/key', { apiKey: 'abcdefghijkl' })).toBe(401);
    expect(await out('GET', '/api/vehicles/charging/prices')).toBe(401);
    expect(await out('GET', `/api/vehicles/${v.id}/plan`)).toBe(401);
    expect((await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.nickname).toBe('Polestar');
  });

  it('only an admin chooses the Home Assistant sensors, and only sensors can be chosen', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const sensors = { battery: 'sensor.polestar_battery', charging: 'binary_sensor.polestar_plugged_in', range: '', chargerPower: '' };
    const v = (await addVehicle(t, { sensors })).body;
    expect(v.sensors).toEqual(sensors);
    const url = `/api/vehicles/${v.id}`;

    // Another adult cannot point them anywhere else…
    const refused = await as(t, jo.cookie, 'PATCH', url, { nickname: 'Polly', sensors: { battery: 'sensor.dads_phone_battery' } });
    expect(refused.status).toBe(403);
    expect((await t.api<VehicleDetail>('GET', url)).body).toMatchObject({ nickname: 'Polestar', sensors });
    expect((await as(t, jo.cookie, 'POST', '/api/vehicles', { nickname: 'Van', fuel: 'electric', sensors: { battery: 'sensor.van_battery' } })).status).toBe(403);
    // …but can edit everything else, including sending the sensors back unchanged.
    expect((await as<VehicleDetail>(t, jo.cookie, 'PATCH', url, { nickname: 'Polly' })).body).toMatchObject({ nickname: 'Polly', sensors });
    expect((await as<VehicleDetail>(t, jo.cookie, 'PATCH', url, { notes: 'Grey', sensors })).body).toMatchObject({ notes: 'Grey', sensors });
    expect((await as(t, jo.cookie, 'POST', '/api/vehicles', { nickname: 'Van', fuel: 'electric' })).status).toBe(200);

    // An admin can change them, but only to sensors.
    for (const bad of ['person.mum', 'lock.front_door', 'camera.drive', 'device_tracker.phone', '../etc', 'Sensor.X-1']) {
      expect((await t.api('PATCH', url, { sensors: { battery: bad } })).status, bad).toBe(400);
    }
    expect((await t.api<VehicleDetail>('PATCH', url, { sensors: { range: 'sensor.polestar_range' } })).body.sensors.range).toBe('sensor.polestar_range');

    // A name saved before the rule existed is never read.
    t.app.db.prepare('UPDATE vehicles SET sensor_battery = ? WHERE id = ?').run('person.mum', v.id);
    const asked: string[] = [];
    t.app.services.smarthome = { connected: () => true, state: (id) => (asked.push(id), { state: '41', attributes: {}, lastChanged: null }) };
    await t.api('GET', url);
    expect(asked).not.toContain('person.mum');
    expect(asked).toContain('binary_sensor.polestar_plugged_in');
  });

  it('costs say what bill they are, which are estimates or plans, and that home charging is part of the electricity bill', async () => {
    await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'overnight', standardRate: 28, offPeakRate: 7 });
    const v = (await addVehicle(t)).body;
    const base = `/api/vehicles/${v.id}/dates`;
    await t.api('POST', base, { kind: 'insurance', dueDate: '2027-04-01', cost: 612 });
    await t.api('POST', base, { kind: 'tax', dueDate: '2027-03-01', cost: 195 });
    await t.api('POST', base, { kind: 'mot', dueDate: '2027-06-14', cost: 54.85 });
    await t.api('POST', base, { kind: 'breakdown', dueDate: '2027-05-01', cost: 89 });
    await t.api('POST', base, { kind: 'service', dueDate: '2027-06-01', cost: 300 });
    await t.api('PUT', `/api/vehicles/${v.id}/finance`, { type: 'pcp', startDate: '2024-03-15', termMonths: 48, monthlyPayment: 449.5, balloon: 18_500 });
    await t.api('POST', `/api/vehicles/${v.id}/charges`, { kwh: 40, date: '2026-11-03' });
    await t.api('POST', `/api/vehicles/${v.id}/charges`, { kwh: 50, date: '2026-10-09' });

    const mine = async () => (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'vehicles');
    let costs = await mine();
    const subjectOf = (label: string) => costs.find((c) => c.label === label)?.subject;
    expect(subjectOf('Polestar insurance')).toBe('car-insurance');
    expect(subjectOf('Polestar road tax')).toBe('car-tax');
    expect(subjectOf('Polestar MOT')).toBe('mot');
    expect(subjectOf('Polestar breakdown cover')).toBe('breakdown-cover');
    expect(subjectOf('Polestar service')).toBeNull();
    expect(costs.find((c) => c.id === `balloon:${v.id}`)).toMatchObject({ kind: 'planned', amount: 18_500 });
    expect(costs.find((c) => c.id === `finance:${v.id}`)).toMatchObject({ kind: 'committed' });
    // No electricity bill being counted: home charging counts on its own.
    expect(costs.find((c) => c.id === `charging:${v.id}`)).toMatchObject({ kind: 'estimated', estimated: true, partOf: null });
    expect(costs.find((c) => c.id.startsWith('fuel:'))).toBeUndefined(); // electric: no fuel

    // With the household's electricity bill reported, home charging is shown as part of it.
    t.app.registry.costs('renewals', () => [
      { id: 'energy-tariff', module: 'renewals', label: 'Electricity', category: 'utilities', amount: 120, frequency: 'monthly', nextDue: null, endsOn: null, url: '/renewals/energy', estimated: true, kind: 'estimated', subject: 'energy' },
    ]);
    costs = await mine();
    expect(costs.find((c) => c.id === `charging:${v.id}`)?.partOf).toBe('renewals:energy-tariff');

    // A petrol car is not free to run: a rough monthly fuel figure from its mileage and mpg.
    const fiesta = (await addVehicle(t, { nickname: 'Fiesta', fuel: 'petrol', registration: '', mpg: 50 })).body;
    await t.api('POST', `/api/vehicles/${fiesta.id}/odometer`, { miles: 20_000, date: '2025-12-07' });
    await t.api('POST', `/api/vehicles/${fiesta.id}/odometer`, { miles: 26_000, date: '2026-12-07' });
    const fuel = (await mine()).find((c) => c.id === `fuel:${fiesta.id}`)!;
    expect(fuel).toMatchObject({ label: 'Fiesta petrol', category: 'transport', frequency: 'monthly', kind: 'estimated', estimated: true });
    // 6,000 miles at 50 mpg = 120 gallons = 545.5 litres a year, at the default 140p a litre: £763.70 a year.
    expect(fuel.amount).toBeCloseTo(763.7 / 12, 1);
    // A car with no mpg of its own gets a typical figure rather than nothing.
    await t.api('PATCH', `/api/vehicles/${fiesta.id}`, { mpg: null });
    expect((await mine()).find((c) => c.id === `fuel:${fiesta.id}`)!.amount).toBeCloseTo((6000 / 40) * 4.546 * 1.4 / 12, 1);
  });

  it('DVLA lagging behind a renewal just marked done does not bring the old date back', async () => {
    await t.api('PUT', '/api/vehicles/dvla/key', { apiKey: 'dvla-secret-key-123' });
    const v = (await addVehicle(t, { taxDue: '2026-12-10', motDue: '2026-12-20' })).body;
    const tax = v.keyDates.find((d) => d.kind === 'tax')!;
    const mot = v.keyDates.find((d) => d.kind === 'mot')!;
    expect((await t.api<VehicleKeyDate>('POST', `/api/vehicles/${v.id}/dates/${tax.id}/done`, { cost: 195 })).body.dueDate).toBe('2027-12-10');
    expect((await t.api<VehicleKeyDate>('POST', `/api/vehicles/${v.id}/dates/${mot.id}/done`, {})).body.dueDate).toBe('2027-12-20');

    // DVLA still shows last year's (future) dates.
    const answer = { ...DVLA, taxDueDate: '2026-12-10', motExpiryDate: '2026-12-20' };
    vehiclesState(t.app).fetch = vi.fn(async () => json(answer));
    const { jobs } = vehiclesModule(t.app);
    expect(await jobs.refreshDvlaAll()).toBe(1);
    expect((await keyDate(v.id, 'tax'))[0]).toMatchObject({ dueDate: '2027-12-10', status: 'ok' });
    expect((await keyDate(v.id, 'mot'))[0]).toMatchObject({ dueDate: '2027-12-20', status: 'ok' });
    // Asking by hand: the same.
    expect((await t.api('POST', `/api/vehicles/${v.id}/dvla/refresh`)).status).toBe(200);
    expect((await keyDate(v.id, 'tax'))[0].dueDate).toBe('2027-12-10');
    // So no reminder goes out for the old date.
    const send = stubNotify(t);
    await t.app.registry.sendDueReminders(new Date('2026-12-07T10:00:00Z'));
    expect(send.mock.calls.filter((c) => c[0].kind === 'vehicle')).toEqual([]);

    // Once DVLA has caught up, a genuine correction from it still wins.
    answer.taxDueDate = '2027-11-01';
    await t.api('POST', `/api/vehicles/${v.id}/dvla/refresh`);
    expect((await keyDate(v.id, 'tax'))[0].dueDate).toBe('2027-11-01');
  });

  it('a tax or MOT date the family deleted is not put back by the weekly check, only when they ask', async () => {
    await t.api('PUT', '/api/vehicles/dvla/key', { apiKey: 'dvla-secret-key-123' });
    vehiclesState(t.app).fetch = vi.fn(async () => json(DVLA));
    const { jobs } = vehiclesModule(t.app);
    const v = (await addVehicle(t, { taxDue: '2027-03-01' })).body;
    const tax = v.keyDates.find((d) => d.kind === 'tax')!;
    expect((await t.api('DELETE', `/api/vehicles/${v.id}/dates/${tax.id}`)).status).toBe(200);

    expect(await jobs.refreshDvlaAll()).toBe(1);
    expect(await keyDate(v.id, 'tax')).toEqual([]);
    expect(await keyDate(v.id, 'mot')).toHaveLength(1); // never deleted, so DVLA fills it in
    setClock(t, '2026-12-15T18:00:00.000Z');
    expect(await jobs.refreshDvlaAll()).toBe(1);
    expect(await keyDate(v.id, 'tax')).toEqual([]);

    // "Refresh from DVLA" by hand brings it back.
    await t.api('POST', `/api/vehicles/${v.id}/dvla/refresh`);
    const back = await keyDate(v.id, 'tax');
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ dueDate: '2027-03-01', source: 'dvla' });

    // Deleted again, then added by hand: the weekly check keeps it up to date again.
    await t.api('DELETE', `/api/vehicles/${v.id}/dates/${back[0].id}`);
    await t.api('POST', `/api/vehicles/${v.id}/dates`, { kind: 'tax', dueDate: '2027-02-01' });
    setClock(t, '2026-12-23T18:00:00.000Z');
    expect(await jobs.refreshDvlaAll()).toBe(1);
    expect((await keyDate(v.id, 'tax')).map((d) => d.dueDate)).toEqual(['2027-03-01']);
  });

  it('"done" tapped twice on the same screen rolls the date on once', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const v = (await addVehicle(t, { motDue: '2026-12-20' })).body;
    const mot = v.keyDates[0];
    const url = `/api/vehicles/${v.id}/dates/${mot.id}/done`;
    const first = await t.api<VehicleKeyDate>('POST', url, { dueDate: '2026-12-20', cost: 54.85 });
    expect(first.body.dueDate).toBe('2027-12-20');
    const second = await as<{ error: string; message: string }>(t, jo.cookie, 'POST', url, { dueDate: '2026-12-20', cost: 54.85 });
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('already_done');
    const after = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    expect(after.keyDates[0].dueDate).toBe('2027-12-20');
    expect(after.services).toHaveLength(1);
    // With the fresh date it works again (and without one, as before).
    expect((await as(t, jo.cookie, 'POST', url, { dueDate: '2027-12-20' })).status).toBe(200);
    expect((await t.api('POST', url, { dueDate: 'soon' })).status).toBe(400);
  });

  it('the end of a PCP is still on the agenda on the day itself', async () => {
    const v = (await addVehicle(t)).body;
    await t.api('PUT', `/api/vehicles/${v.id}/finance`, { type: 'pcp', startDate: '2024-03-15', termMonths: 48, monthlyPayment: 449.5, paymentDay: 15, balloon: 18_500 });
    const on = async (day: string) => (await t.api<AgendaItem[]>('GET', `/api/agenda?from=${day}&to=${day}`)).body.filter((a) => a.module === 'vehicles').map((a) => a.id);
    setClock(t, '2028-03-14T12:00:00.000Z');
    expect(await on('2028-03-15')).toEqual([`finance-end:${v.id}`]);
    setClock(t, '2028-03-15T12:00:00.000Z');
    expect(await on('2028-03-15')).toEqual([`finance-end:${v.id}`]);
    setClock(t, '2028-03-16T12:00:00.000Z');
    expect(await on('2028-03-15')).toEqual([]);
  });

  it('mileage reminders: each stage goes once, however the projected date moves', async () => {
    const send = stubNotify(t);
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    const { jobs } = vehiclesModule(t.app);
    const v = (await addVehicle(t)).body;
    await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 12_000, date: '2026-06-01' });
    await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 15_660, date: '2026-12-01' }); // 20 a day
    // Due at 16,000 miles: 17 days after the last reading, so 11 days from today.
    const service = (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${v.id}/dates`, { kind: 'service', dueDate: '2027-06-01', intervalMiles: 16_000, lastDoneMiles: 0, lastDoneDate: '2025-06-01' })).body;
    expect(service).toMatchObject({ effectiveDate: '2026-12-18', daysLeft: 11, remindDaysBefore: [30, 7] });
    const agendaItem = async () => (await t.api<AgendaItem[]>('GET', `/api/agenda?from=${TODAY}&to=2027-12-31`)).body.find((a) => a.module === 'vehicles')!;
    expect(await agendaItem()).toMatchObject({ id: `date:${service.id}`, remindDaysBefore: [] });
    const mineSent = () => send.mock.calls.map((c) => c[0]).filter((n) => n.kind === 'vehicle');

    // Inside 30 days: the 30-day reminder, once.
    expect(await jobs.mileageReminders()).toBe(1);
    expect(mineSent()[0]).toMatchObject({ title: '🛠️ Polestar: service due', url: `/vehicles/${v.id}` });
    expect(mineSent()[0].body).toContain('16,000 miles');
    expect(mineSent()[0].memberIds).toEqual([t.admin.id]);
    expect(mineSent()[0].memberIds).not.toContain(kid.member.id);
    expect(await jobs.mileageReminders()).toBe(0);

    // A slower week moves the date on a few days: still the same stage, nothing new.
    setClock(t, '2026-12-08T18:00:00.000Z');
    await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 15_700 });
    const moved = (await agendaItem()).date;
    expect(moved > '2026-12-18').toBe(true);
    expect(await agendaItem()).toMatchObject({ id: `date:${service.id}` }); // same id whatever the date
    expect(await jobs.mileageReminders()).toBe(0);

    // A week out: the 7-day reminder, once — and core never sends one of its own for this date.
    setClock(t, '2026-12-17T18:00:00.000Z');
    expect(await jobs.mileageReminders()).toBe(1);
    expect(await jobs.mileageReminders()).toBe(0);
    for (const day of ['2026-12-07', '2026-12-11', '2026-12-17', '2026-12-18']) await t.app.registry.sendDueReminders(new Date(`${day}T10:00:00Z`));
    expect(mineSent()).toHaveLength(2);
    expect(new Set(mineSent().map((n) => n.dedupeKey)).size).toBe(2);

    // Done: the next time round starts afresh.
    setClock(t, '2026-12-18T18:00:00.000Z');
    await t.api('POST', `/api/vehicles/${v.id}/dates/${service.id}/done`, { miles: 15_900 });
    expect((await t.api('PATCH', `/api/vehicles/${v.id}/dates/${service.id}`, { intervalMiles: 500 })).status).toBe(200); // next due at 16,400: within a month
    expect(await jobs.mileageReminders()).toBe(1);
    expect(mineSent()).toHaveLength(3);

    // Before 08:30, nothing (the same as the household's other reminders).
    setClock(t, '2026-12-19T07:00:00.000Z');
    expect((await t.api('PATCH', `/api/vehicles/${v.id}/dates/${service.id}`, { intervalMiles: 520 })).status).toBe(200);
    expect(await jobs.mileageReminders()).toBe(0);
    setClock(t, '2026-12-19T09:00:00.000Z');
    expect(await jobs.mileageReminders()).toBe(1);
  });

  it('a DVLA look-up that keeps failing backs off (a day, two, four, then weekly) until the registration or key changes', async () => {
    expect(dvlaRetryAfterMs(1)).toBe(24 * HOUR);
    expect(dvlaRetryAfterMs(2)).toBe(2 * 24 * HOUR);
    expect(dvlaRetryAfterMs(3)).toBe(4 * 24 * HOUR);
    expect(dvlaRetryAfterMs(4)).toBe(7 * 24 * HOUR);
    await t.api('PUT', '/api/vehicles/dvla/key', { apiKey: 'dvla-secret-key-123' });
    const fetch = vi.fn(async () => json({}, 404));
    vehiclesState(t.app).fetch = fetch;
    const { jobs } = vehiclesModule(t.app);
    const v = (await addVehicle(t)).body;
    const runAt = async (iso: string) => {
      setClock(t, iso);
      await jobs.refreshDvlaAll();
      return fetch.mock.calls.length;
    };

    expect(await runAt('2026-12-07T18:00:00.000Z')).toBe(1);
    expect(await runAt('2026-12-08T00:00:00.000Z')).toBe(1); // six hours later: left alone
    expect(await runAt('2026-12-08T18:00:00.000Z')).toBe(2); // a day: once more
    expect(await runAt('2026-12-09T18:00:00.000Z')).toBe(2); // then two days
    expect(await runAt('2026-12-10T18:00:00.000Z')).toBe(3);
    expect(await runAt('2026-12-13T18:00:00.000Z')).toBe(3); // then four
    expect(await runAt('2026-12-14T18:00:00.000Z')).toBe(4);
    expect(await runAt('2026-12-20T18:00:00.000Z')).toBe(4); // four failures: weekly from now on
    expect(await runAt('2026-12-21T18:00:00.000Z')).toBe(5);

    // A corrected registration is asked about straight away…
    await t.api('PATCH', `/api/vehicles/${v.id}`, { registration: 'AB12 CDF' });
    expect(await runAt('2026-12-21T18:10:00.000Z')).toBe(6);
    expect(await runAt('2026-12-21T20:00:00.000Z')).toBe(6);
    // …and so is the car after a new key.
    await t.api('PUT', '/api/vehicles/dvla/key', { apiKey: 'dvla-another-key-456' });
    expect(await runAt('2026-12-21T20:10:00.000Z')).toBe(7);

    // When it works again, the slate is wiped.
    fetch.mockImplementation(async () => json(DVLA));
    expect(await runAt('2026-12-22T20:10:00.000Z')).toBe(8);
    expect((await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.dvla?.taxDueDate).toBe('2027-03-01');
  });

  it('"plug in tonight" is only sent about a battery level Homewick actually knows', async () => {
    const send = stubNotify(t);
    const { jobs } = vehiclesModule(t.app);
    const v = (await addVehicle(t)).body;
    await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'overnight', standardRate: 28, offPeakRate: 7, eveningNotify: true, eveningNotifyTime: '18:30' });

    // Never typed in: the plan is a typical top-up, which is no reason to message anyone.
    setClock(t, '2026-12-07T18:35:00.000Z');
    expect(await jobs.eveningRun()).toBe(0);
    // Typed in two and a half days ago: too old.
    setClock(t, '2026-12-05T08:00:00.000Z');
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 40 });
    setClock(t, '2026-12-08T18:35:00.000Z');
    expect(await jobs.eveningRun()).toBe(0);
    // Typed in this afternoon: worth saying.
    setClock(t, '2026-12-09T15:00:00.000Z');
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 40 });
    setClock(t, '2026-12-09T18:35:00.000Z');
    expect(await jobs.eveningRun()).toBe(1);
    expect(send.mock.calls[0][0]).toMatchObject({ dedupeKey: `vehicles:evening:${v.id}:2026-12-09` });

    // Read live from Home Assistant: worth saying too.
    await t.api('PATCH', `/api/vehicles/${v.id}`, { sensors: { battery: 'sensor.polestar_battery' } });
    t.app.services.smarthome = { connected: () => true, state: (id) => (id === 'sensor.polestar_battery' ? { state: '35', attributes: {}, lastChanged: null } : null) };
    setClock(t, '2026-12-10T18:35:00.000Z');
    expect(await jobs.eveningRun()).toBe(1);
    expect(send).toHaveBeenCalledTimes(2);
  });
});


/* ─────────────────────── Production readiness: rules and estimates ─────────────────────── */

describe('MOT rules', () => {
  const v = (over: Partial<Parameters<typeof motRules>[0]> = {}) => ({ jurisdiction: 'gb' as const, vehicleType: 'car' as const, firstRegistered: '2024-03-14', year: 2024, ...over });

  it('Great Britain: cars, motorbikes, light vans and motorhomes at three years; Northern Ireland: cars and motorbikes at four', () => {
    expect(firstMotYears('gb', 'car')).toBe(3);
    expect(firstMotYears('gb', 'van')).toBe(3);
    expect(firstMotYears('gb', 'motorcycle')).toBe(3);
    expect(firstMotYears('gb', 'motorhome')).toBe(3);
    expect(firstMotYears('gb', 'other')).toBeNull();
    expect(firstMotYears('ni', 'car')).toBe(4);
    expect(firstMotYears('ni', 'motorcycle')).toBe(4);
    expect(firstMotYears('ni', 'van')).toBeNull(); // different rules: Homewick does not guess
    expect(motRules(v(), TODAY)).toMatchObject({ firstMotDue: '2027-03-14', historic: false, checkGuidance: false });
    expect(motRules(v({ jurisdiction: 'ni' }), TODAY)).toMatchObject({ firstMotDue: '2028-03-14' });
    expect(motRules(v({ jurisdiction: 'ni' }), TODAY).guidance[0].url).toContain('nidirect.gov.uk');
    expect(motRules(v(), TODAY).guidance[0].url).toBe('https://www.gov.uk/getting-an-mot');
  });

  it('says "check the guidance" rather than guess, and treats 40-year-old vehicles as possibly exempt', () => {
    expect(motRules(v({ jurisdiction: 'ni', vehicleType: 'van' }), TODAY)).toMatchObject({ firstMotDue: null, checkGuidance: true });
    expect(motRules(v({ vehicleType: 'other' }), TODAY)).toMatchObject({ firstMotDue: null, checkGuidance: true });
    const old = motRules(v({ firstRegistered: '1985-05-01', year: 1985 }), TODAY);
    expect(old).toMatchObject({ historic: true, firstMotDue: null, checkGuidance: true });
    expect(old.rule).toContain('may not need an MOT');
    expect(old.guidance.map((g) => g.url)).toContain('https://www.gov.uk/historic-vehicles');
    // Only the year known: judged from the end of that year, never early.
    expect(motRules(v({ firstRegistered: null, year: 1986 }), TODAY).historic).toBe(false);
    expect(motRules(v({ firstRegistered: null, year: 1985 }), TODAY).historic).toBe(true);
    // Only the month known: the earliest it could be, and it says so.
    const month = motRules(v({ firstRegistered: '2024-03' }), TODAY);
    expect(month.firstMotDue).toBe('2027-03-01');
    expect(month.rule).toContain('Only the month');
    // Nothing to go on: no date, and it asks for the V5C date.
    expect(motRules(v({ firstRegistered: null, year: null }), TODAY)).toMatchObject({ firstMotDue: null, checkGuidance: false });
  });

  it('reads the vehicle type from DVLA and spots Northern Ireland registrations', () => {
    expect(typeFromApproval('M1')).toBe('car');
    expect(typeFromApproval('n1')).toBe('van');
    expect(typeFromApproval('L3e')).toBe('motorcycle');
    expect(typeFromApproval('N2')).toBe('other');
    expect(typeFromApproval(undefined)).toBeNull();
    expect(looksLikeNiRegistration('ABZ1234')).toBe(true);
    expect(looksLikeNiRegistration('IAZ123')).toBe(true);
    expect(looksLikeNiRegistration('AB12CDE')).toBe(false);
  });
});

describe('estimates you can change', () => {
  it('a dearer peak window is avoided, and charging losses are configurable', () => {
    const now = at('2026-12-07T12:00:00.000Z');
    const deadline = at('2026-12-08T07:00:00.000Z');
    const segs = buildSegments(overnight({ peakStart: '16:00', peakEnd: '19:00', peakRate: 40 }), TZ, now, deadline)!;
    const peak = segs.find((s) => s.rate === 40)!;
    expect(new Date(peak.start).toISOString()).toBe('2026-12-07T16:00:00.000Z');
    expect(new Date(peak.end).toISOString()).toBe('2026-12-07T19:00:00.000Z');
    expect(segs.filter((s) => s.rate === 28).length).toBeGreaterThan(0);
    // Without a peak price the day is all one rate, as before.
    expect(buildSegments(overnight(), TZ, now, deadline)!.some((s) => s.rate === 40)).toBe(false);

    expect(efficiencyFromLoss(10)).toBeCloseTo(0.9);
    expect(efficiencyFromLoss(0)).toBe(1);
    expect(efficiencyFromLoss(90)).toBe(0.5); // clamped: never silly
    expect(energyNeeded(75, 20, 80, efficiencyFromLoss(20))).toBeGreaterThan(energyNeeded(75, 20, 80, efficiencyFromLoss(5)));
  });

  it('fuel from fill-ups only once there are enough of them', () => {
    const row = (date: string, cost: number) => ({ id: date, vehicle_id: 'v', date, cost, litres: null, note: '', created_at: '' });
    expect(fuelFromFillUps([row('2026-11-01', 60), row('2026-12-01', 60)], TODAY)).toBeNull();
    expect(fuelFromFillUps([row('2026-11-20', 60), row('2026-11-27', 60), row('2026-12-04', 60)], TODAY)).toBeNull(); // too close together
    const yearly = fuelFromFillUps([row('2026-09-07', 60), row('2026-10-07', 60), row('2026-11-07', 60), row('2026-12-07', 60)], TODAY)!;
    // Three months of driving took the three fills after the first: £180 in 91 days.
    expect(yearly).toBeCloseTo((180 * 365.25) / 91, 2);
  });
});

describe('forecourt fuel prices', () => {
  it('reads the published feed shape, in pence, pounds or tenths', () => {
    expect(pencePerLitre(142.9)).toBe(142.9);
    expect(pencePerLitre(1.429)).toBe(142.9);
    expect(pencePerLitre(1429)).toBe(142.9);
    expect(pencePerLitre('n/a')).toBeNull();
    expect(pencePerLitre(9999)).toBeNull();
    const sites = parseFeed({
      last_updated: '07/12/2026 09:00:00',
      stations: [
        { site_id: '1', brand: 'A', postcode: 'SW1A 1AA', location: { latitude: 51.5, longitude: -0.14 }, prices: { E10: 140.9, B7: 148.9 } },
        { site_id: '2', brand: 'A', location: { latitude: '51.51', longitude: '-0.13' }, prices: { E5: 155.9 } },
        { site_id: '3', brand: 'A', location: {}, prices: {} }, // nothing usable: skipped
        'rubbish',
      ],
    });
    expect(sites).toEqual([
      { id: 'A:1', lat: 51.5, lon: -0.14, petrol: 140.9, diesel: 148.9 },
      { id: 'A:2', lat: 51.51, lon: -0.13, petrol: 155.9, diesel: null },
    ]);
    expect(parseFeed('not json at all')).toEqual([]);
    expect(parseFeed({ stations: 'nope' })).toEqual([]);
  });

  it('averages near home when enough stations are close, else across the country', () => {
    const site = (id: string, lat: number, petrol: number) => ({ id, lat, lon: 0, petrol, diesel: null });
    const sites = [site('a', 51.0, 140), site('b', 51.01, 142), site('c', 51.02, 144), site('far', 55, 170)];
    expect(averagePrices(sites, { lat: 51, lon: 0 }, 10)).toEqual({ petrol: 142, diesel: null, stations: 3, area: 'near-home' });
    expect(averagePrices(sites, { lat: 40, lon: 0 }, 10)).toMatchObject({ area: 'national', stations: 4 });
    expect(averagePrices(sites, null, 10)).toMatchObject({ area: 'national' });
    expect(averagePrices([], null, 10)).toBeNull();
  });

  it('only fetches safe https addresses on the open internet', () => {
    expect(safeFeedUrl('https://www.example-fuel.co.uk/prices.json')).toBe(true);
    for (const bad of ['http://www.example.co.uk/p.json', 'https://localhost/p.json', 'https://192.168.1.10/p.json', 'https://router.lan/p.json', 'https://user:pw@example.com/p.json', 'https://[::1]/p.json', 'file:///etc/passwd', 'nonsense']) {
      expect(safeFeedUrl(bad), bad).toBe(false);
    }
  });

  it('backs off: an hour, doubling, at most a day (DVLA: a minute, doubling, at most six hours)', () => {
    expect(feedRetryAfterMs(1)).toBe(HOUR);
    expect(feedRetryAfterMs(2)).toBe(2 * HOUR);
    expect(feedRetryAfterMs(10)).toBe(24 * HOUR);
    expect(dvlaCooldownMs(1)).toBe(60_000);
    expect(dvlaCooldownMs(3)).toBe(4 * 60_000);
    expect(dvlaCooldownMs(30)).toBe(6 * HOUR);
  });
});

describe('vehicles API: production readiness', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
    setClock(t, NOW);
    vehiclesState(t.app).fetch = vi.fn(async () => {
      throw new TypeError('network is off in tests');
    });
  });
  afterEach(async () => {
    await t.close();
  });

  const DVLA = { registrationNumber: 'AB12CDE', taxStatus: 'Taxed', taxDueDate: '2027-03-01', motStatus: 'Valid', motExpiryDate: '2027-06-14', make: 'POLESTAR', colour: 'GREY', fuelType: 'ELECTRICITY', yearOfManufacture: 2023, monthOfFirstRegistration: '2023-06' };
  const health = async (name: string) => (await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body.find((h) => h.name === name);
  const trashOf = async (cookie?: string) => (cookie ? (await as<DeletedItem[]>(t, cookie, 'GET', '/api/trash')).body : (await t.api<DeletedItem[]>('GET', '/api/trash')).body).filter((i) => i.module === 'vehicles');

  it('works out the first MOT from the first registration, and DVLA’s date (or yours) wins', async () => {
    const v = (await addVehicle(t, { registration: '', firstRegistered: '2024-06-14' })).body;
    expect(v.vehicleType).toBe('car');
    expect(v.jurisdiction).toBe('gb');
    expect(v.mot).toMatchObject({ basis: 'calculated', basisLabel: 'Worked out from first registration', dueDate: '2027-06-14', firstMotDue: '2027-06-14' });
    expect(v.keyDates.find((d) => d.kind === 'mot')).toMatchObject({ dueDate: '2027-06-14', source: 'calculated' });

    // A corrected first registration moves the worked-out date with it…
    const moved = (await t.api<VehicleDetail>('PATCH', `/api/vehicles/${v.id}`, { firstRegistered: '2024-08-01' })).body;
    expect(moved.keyDates.filter((d) => d.kind === 'mot')).toEqual([expect.objectContaining({ dueDate: '2027-08-01', source: 'calculated' })]);
    // …but a date the family typed in is theirs, and stays.
    const mot = moved.keyDates.find((d) => d.kind === 'mot')!;
    await t.api('PATCH', `/api/vehicles/${v.id}/dates/${mot.id}`, { dueDate: '2027-07-20' });
    const mine = (await t.api<VehicleDetail>('PATCH', `/api/vehicles/${v.id}`, { firstRegistered: '2024-09-01' })).body;
    expect(mine.keyDates.filter((d) => d.kind === 'mot')).toEqual([expect.objectContaining({ dueDate: '2027-07-20', source: 'manual' })]);
    expect(mine.mot).toMatchObject({ basis: 'manual', basisLabel: 'Entered by you' });

    // Northern Ireland: four years, picked up from the registration.
    const ni = (await addVehicle(t, { nickname: 'Belfast car', registration: 'ABZ 1234', firstRegistered: '2024-06-14' })).body;
    expect(ni.jurisdiction).toBe('ni');
    expect(ni.mot).toMatchObject({ basis: 'calculated', dueDate: '2028-06-14' });
    // A future first registration, or nonsense, is refused.
    expect((await t.api('POST', '/api/vehicles', { nickname: 'x', firstRegistered: '2027-01-01' })).status).toBe(400);
    expect((await t.api('POST', '/api/vehicles', { nickname: 'x', firstRegistered: 'June' })).status).toBe(400);
    // A historic vehicle gets no date, and is pointed at the guidance.
    const classic = (await addVehicle(t, { nickname: 'Classic', registration: '', fuel: 'petrol', firstRegistered: '1979-04-01', year: 1979 })).body;
    expect(classic.keyDates.filter((d) => d.kind === 'mot')).toEqual([]);
    expect(classic.mot).toMatchObject({ basis: 'none', historic: true, checkGuidance: true });

    // DVLA's MOT date beats a worked-out one.
    await t.api('PUT', '/api/vehicles/dvla/key', { apiKey: 'dvla-secret-key-123' });
    vehiclesState(t.app).fetch = vi.fn(async () => json(DVLA));
    const withReg = (await addVehicle(t, { nickname: 'Polestar 2', firstRegistered: '2024-06-01' })).body;
    expect(withReg.mot.basis).toBe('calculated');
    const checked = (await t.api<VehicleDetail>('POST', `/api/vehicles/${withReg.id}/dvla/refresh`)).body;
    expect(checked.keyDates.filter((d) => d.kind === 'mot')).toEqual([expect.objectContaining({ dueDate: '2027-06-14', source: 'dvla' })]);
    expect(checked.mot).toMatchObject({ basis: 'dvla', basisLabel: 'From DVLA' });
  });

  it('DVLA: one look-up per car a day for adults (admins may always ask), answers cached, busy means back off, health reported without the key', async () => {
    await t.api('PUT', '/api/vehicles/dvla/key', { apiKey: 'dvla-secret-key-123' });
    const fetch = vi.fn(async () => json(DVLA));
    vehiclesState(t.app).fetch = fetch;
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const v = (await addVehicle(t, { make: '' })).body;

    // The add-a-car look-up and the check straight after ask DVLA once between them.
    expect((await as<DvlaLookup>(t, jo.cookie, 'POST', '/api/vehicles/dvla/lookup', { registration: 'AB12CDE' })).body).toMatchObject({ ok: true });
    const first = await as<VehicleDetail>(t, jo.cookie, 'POST', `/api/vehicles/${v.id}/dvla/refresh`);
    expect(first.status).toBe(200);
    expect(first.body.make).toBe('Polestar');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(first.body.dvlaCheck).toMatchObject({ lastSuccessAt: NOW, problem: null, stale: false });
    expect(first.body.dvlaCheck.nextManualCheckAt).not.toBeNull();

    // Asking again by hand the same day: refused for an adult, with when they can.
    const again = await as<{ error: string; message: string }>(t, jo.cookie, 'POST', `/api/vehicles/${v.id}/dvla/refresh`);
    expect(again.status).toBe(429);
    expect(again.body.error).toBe('dvla_recently_checked');
    // An admin may ask now, and gets a fresh answer.
    expect((await t.api('POST', `/api/vehicles/${v.id}/dvla/refresh`)).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    // A day later the adult may ask again.
    setClock(t, '2026-12-08T18:01:00.000Z');
    expect((await as(t, jo.cookie, 'POST', `/api/vehicles/${v.id}/dvla/refresh`)).status).toBe(200);

    const ok = await health('dvla');
    expect(ok).toMatchObject({ status: 'ok', verified: false });
    expect(JSON.stringify(ok)).not.toContain('dvla-secret');

    // DVLA busy: everyone backs off for a while, and the failure is shown with the old answer kept.
    vehiclesState(t.app).fetch = vi.fn(async () => json({ message: 'Too many requests' }, 429));
    setClock(t, '2026-12-09T18:02:00.000Z');
    const busy = await t.api<{ error: string }>('POST', `/api/vehicles/${v.id}/dvla/refresh`);
    expect(busy.status).toBe(422);
    expect(busy.body.error).toBe('dvla_busy');
    const busyAgain = vi.fn(async () => json(DVLA));
    vehiclesState(t.app).fetch = busyAgain;
    expect((await t.api('POST', `/api/vehicles/${v.id}/dvla/refresh`)).status).toBe(422);
    expect(busyAgain).not.toHaveBeenCalled(); // still resting
    const after = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    expect(after.dvla?.taxDueDate).toBe('2027-03-01'); // the last good answer stays
    expect(after.dvlaCheck.problem).toBeTruthy();
    expect(after.dvlaCheck.stale).toBe(true);
    const warn = await health('dvla');
    expect(warn?.status).toBe('warning');
    expect(JSON.stringify(warn)).not.toContain('dvla-secret');
    setClock(t, '2026-12-09T18:04:00.000Z');
    expect((await t.api('POST', `/api/vehicles/${v.id}/dvla/refresh`)).status).toBe(200);
    expect(busyAgain).toHaveBeenCalledTimes(1);

    // Children and displays cannot ask at all.
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    expect((await as(t, child.cookie, 'POST', `/api/vehicles/${v.id}/dvla/refresh`)).status).toBe(403);
    expect((await as(t, await displayCookie(t), 'POST', '/api/vehicles/dvla/lookup', { registration: 'AB12CDE' })).status).toBe(403);
  });

  it('electricity: the household tariff is used unless you choose your own; charger and losses are settings', async () => {
    const url = '/api/vehicles/charging/setup';
    t.app.services.energy = { electricityUnitRate: () => 26.35 } as never;
    const first = (await t.api<ChargingSetup>('GET', url)).body;
    expect(first).toMatchObject({ rateSource: 'household', effectiveStandardRate: 26.35, homeChargerKw: 7.4, chargingLossPercent: 10, peakRate: null });
    // Choose your own, then back to the household's: the typed price is kept but not used.
    expect((await t.api<ChargingSetup>('PUT', url, { rateSource: 'own', standardRate: 30 })).body.effectiveStandardRate).toBe(30);
    expect((await t.api<ChargingSetup>('PUT', url, { rateSource: 'household' })).body).toMatchObject({ effectiveStandardRate: 26.35, standardRate: 30 });
    // Without a household tariff, your own is the fall-back.
    t.app.services.energy = undefined;
    expect((await t.api<ChargingSetup>('GET', url)).body.effectiveStandardRate).toBe(30);

    // Peak window: needs two different times.
    expect((await t.api('PUT', url, { mode: 'overnight', offPeakRate: 7, peakRate: 40, peakStart: '16:00', peakEnd: '16:00' })).status).toBe(400);
    expect((await t.api<ChargingSetup>('PUT', url, { mode: 'overnight', offPeakRate: 7, peakRate: 40, peakStart: '16:00', peakEnd: '19:00' })).body).toMatchObject({ peakRate: 40, ready: true });

    // The home charger is the starting figure for a new car; losses change the cost of a charge.
    await t.api('PUT', url, { homeChargerKw: 11 });
    const v = (await addVehicle(t)).body;
    expect(v.chargerKw).toBe(11);
    expect(v.assumptions.chargerKw).toMatchObject({ value: 11 });
    expect(v.assumptions.chargingLossPercent).toMatchObject({ value: 10, source: 'default' }); // the household's figure, never changed
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 20 });
    const before = (await t.api<ChargePlan>('GET', `/api/vehicles/${v.id}/plan`)).body;
    const lossy = (await t.api<VehicleDetail>('PATCH', `/api/vehicles/${v.id}`, { chargingLossPercent: 25 })).body;
    expect(lossy.assumptions.chargingLossPercent).toMatchObject({ value: 25, source: 'vehicle' });
    const after = (await t.api<ChargePlan>('GET', `/api/vehicles/${v.id}/plan`)).body;
    expect(after.energyKwh).toBeGreaterThan(before.energyKwh);

    // Miles a year: the car's own figure beats the mileage log.
    const miles = (await t.api<VehicleDetail>('PATCH', `/api/vehicles/${v.id}`, { annualMiles: 12_000 })).body;
    expect(miles.assumptions.annualMiles).toMatchObject({ value: 12_000, source: 'vehicle' });
    expect((await t.api('PATCH', `/api/vehicles/${v.id}`, { annualMiles: 5 })).status).toBe(400);
    expect((await t.api('PUT', url, { chargingLossPercent: 60 })).status).toBe(400);
    // Only grown-ups change any of it.
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    expect((await as(t, child.cookie, 'PUT', url, { homeChargerKw: 3 })).status).toBe(403);
  });

  it('charging advice says when the battery level is old or missing', async () => {
    await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'overnight', standardRate: 28, offPeakRate: 7 });
    const v = (await addVehicle(t)).body;
    const missing = (await t.api<ChargePlan>('GET', `/api/vehicles/${v.id}/plan`)).body;
    expect(missing.reading).toBe('missing');
    expect(missing.readingNote).toContain('not known');
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 30 });
    expect((await t.api<ChargePlan>('GET', `/api/vehicles/${v.id}/plan`)).body).toMatchObject({ reading: 'recent', readingNote: null });
    setClock(t, '2026-12-12T18:00:00.000Z');
    const stale = (await t.api<ChargePlan>('GET', `/api/vehicles/${v.id}/plan`)).body;
    expect(stale.reading).toBe('stale');
    expect(stale.readingNote).toContain('too old');
  });

  it('forecourt prices: admins only, fetched once a day, backing off, never breaking a page', async () => {
    const feedUrl = 'https://fuel.example-retailer.co.uk/fuel_prices_data.json';
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const body = { enabled: true, urls: [feedUrl] };
    expect((await as(t, jo.cookie, 'PUT', '/api/vehicles/charging/fuel-feed', body)).status).toBe(403);
    expect((await as(t, child.cookie, 'PUT', '/api/vehicles/charging/fuel-feed', body)).status).toBe(403);
    expect((await as(t, jo.cookie, 'POST', '/api/vehicles/charging/fuel-feed/refresh')).status).toBe(403);
    expect((await t.api('PUT', '/api/vehicles/charging/fuel-feed', { enabled: true, urls: ['http://192.168.1.2/prices.json'] })).status).toBe(400);
    expect((await t.api('PUT', '/api/vehicles/charging/fuel-feed', { enabled: true, urls: [] })).status).toBe(400);

    // Not yet checked: the UI says so; nothing has been fetched.
    const fetch = vi.fn(async (_url: string) => json({ stations: [1, 2, 3, 4].map((i) => ({ site_id: String(i), brand: 'X', location: { latitude: 51 + i / 100, longitude: 0 }, prices: { E10: 140 + i, B7: 150 + i } })) }));
    vehiclesState(t.app).fetch = fetch as never;
    // Forecourt feeds go through the guarded outbound request; here it hands what it would send to the stand-in above.
    setOutboundTransport((url, init) => vehiclesState(t.app).fetch(url.toString(), init as never));
    const on = (await t.api<ChargingSetup>('PUT', '/api/vehicles/charging/fuel-feed', body)).body;
    expect(on.fuelFeed).toMatchObject({ enabled: true, urls: [feedUrl], verified: false });
    const { jobs } = vehiclesModule(t.app);
    await jobs.refreshFuelPrices();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(feedUrl);

    // Prices arrive; with "forecourt prices" chosen, they are used, with when they were fetched.
    await t.api('PUT', '/api/vehicles/charging/setup', { fuelPriceMode: 'feed' });
    const asJo = (await as<ChargingSetup>(t, jo.cookie, 'GET', '/api/vehicles/charging/setup')).body;
    expect(asJo.fuelFeed.urls).toEqual([]); // the addresses are an admin's business
    expect(asJo.fuelPrices.petrol).toMatchObject({ pence: 142.5, source: 'feed', updatedAt: NOW });
    expect(asJo.fuelPrices.diesel).toMatchObject({ pence: 152.5, source: 'feed' });
    expect(await health('fuel-prices')).toMatchObject({ status: 'ok', verified: false });

    // Fetched once a day, however often pages ask.
    await jobs.refreshFuelPrices();
    expect(fetch).toHaveBeenCalledTimes(1);

    // The next day the feeds are down: prices are kept a while, the failure is reported, and Homewick backs off.
    setClock(t, '2026-12-08T18:30:00.000Z');
    vehiclesState(t.app).fetch = vi.fn(async () => json({}, 503));
    await jobs.refreshFuelPrices();
    const down = (await t.api<ChargingSetup>('GET', '/api/vehicles/charging/setup')).body;
    expect(down.fuelFeed.problem).toBeTruthy();
    expect(down.fuelFeed.nextTryAt).toBe('2026-12-08T19:30:00.000Z');
    expect(down.fuelPrices.petrol.source).toBe('feed'); // the day-old average is still good enough
    expect((await health('fuel-prices'))?.status).toBe('error');
    const quiet = vi.fn(async () => json({}));
    vehiclesState(t.app).fetch = quiet;
    await jobs.refreshFuelPrices();
    expect(quiet).not.toHaveBeenCalled(); // backing off
    // Much later, with the feeds still down, your own prices are used again.
    setClock(t, '2026-12-11T18:30:00.000Z');
    vehiclesState(t.app).fetch = vi.fn(async () => {
      throw new TypeError('down');
    });
    const later = await t.api<ChargingSetup>('GET', '/api/vehicles/charging/setup');
    expect(later.status).toBe(200);
    expect(later.body.fuelPrices.petrol.source).toBe('default');

    // A price typed in is remembered with when.
    const typed = (await t.api<ChargingSetup>('PUT', '/api/vehicles/charging/setup', { fuelPriceMode: 'manual', petrolPence: 139.9 })).body;
    expect(typed.fuelPrices.petrol).toMatchObject({ pence: 139.9, source: 'manual', updatedAt: '2026-12-11T18:30:00.000Z' });
    // Switching off reports it as off.
    await t.api('PUT', '/api/vehicles/charging/fuel-feed', { enabled: false });
    expect((await health('fuel-prices'))?.status).toBe('off');
  });

  it('fill-ups are what was actually spent; estimated home charges are not', async () => {
    const car = (await addVehicle(t, { nickname: 'Fiesta', fuel: 'petrol', mpg: 50, registration: '' })).body;
    const base = `/api/vehicles/${car.id}/fuel`;
    const fill = (await t.api<FuelEntry>('POST', base, { cost: 62.4, litres: 45, date: '2026-11-20' })).body;
    expect(fill).toMatchObject({ cost: 62.4, litres: 45, pencePerLitre: 138.7 });
    expect((await t.api('POST', base, { cost: 0 })).status).toBe(400);
    expect((await t.api('POST', base, { cost: 50, date: plusDays(1) })).status).toBe(400);
    expect((await t.api<FuelEntry>('PATCH', `${base}/${fill.id}`, { cost: 60 })).body.cost).toBe(60);
    await t.api('POST', `/api/vehicles/${car.id}/services`, { date: '2026-10-01', work: 'Service', cost: 180 });

    const ev = (await addVehicle(t)).body;
    await t.api('PUT', '/api/vehicles/charging/setup', { standardRate: 25 });
    await t.api('POST', `/api/vehicles/${ev.id}/charges`, { kwh: 40, date: '2026-12-01' }); // costed by Homewick: an estimate
    await t.api('POST', `/api/vehicles/${ev.id}/charges`, { kwh: 30, date: '2026-12-02', cost: 12, location: 'public' });

    const fiesta = (await t.api<VehicleDetail>('GET', `/api/vehicles/${car.id}`)).body;
    expect(fiesta.fuelLog).toHaveLength(1);
    expect(fiesta.spending).toMatchObject({ fuel: 60, servicing: 180, charging: 0, total: 240, entries: 2 });
    expect(fiesta.assumptions.fuelPence).toMatchObject({ value: 140, source: 'default' });
    const polestar = (await t.api<VehicleDetail>('GET', `/api/vehicles/${ev.id}`)).body;
    expect(polestar.spending).toMatchObject({ charging: 12, total: 12, entries: 1 });

    // Money: finance is committed; fuel says when it comes from real fill-ups.
    for (const [date, cost] of [['2026-09-07', 60], ['2026-10-07', 60], ['2026-12-05', 60]] as const) await t.api('POST', base, { cost, date });
    const costs = (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'vehicles');
    expect(costs.find((c) => c.id === `fuel:${car.id}`)).toMatchObject({ label: 'Fiesta petrol (from fill-ups)', kind: 'estimated' });
    await t.api('PUT', `/api/vehicles/${ev.id}/finance`, { type: 'pcp', startDate: '2024-03-15', termMonths: 48, monthlyPayment: 449.5 });
    expect((await t.api<CostItem[]>('GET', '/api/costs')).body.find((c) => c.id === `finance:${ev.id}`)).toMatchObject({ kind: 'committed', subject: 'car-finance' });

    // Grown-ups only.
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const display = await displayCookie(t);
    for (const cookie of [child.cookie, display]) {
      expect((await as(t, cookie, 'POST', base, { cost: 10 })).status).toBe(403);
      expect((await as(t, cookie, 'DELETE', `${base}/${fill.id}`)).status).toBe(403);
    }
    // Another car's fill-up cannot be reached through this one.
    expect((await t.api('DELETE', `/api/vehicles/${ev.id}/fuel/${fill.id}`)).status).toBe(404);
  });

  it('deleted cars and log entries go to Recently deleted and come back once, children never see them', async () => {
    const v = (await addVehicle(t, { firstRegistered: '2024-06-14' })).body;
    await t.api('POST', `/api/vehicles/${v.id}/odometer`, { miles: 5000, date: '2026-11-01' });
    await t.api('POST', `/api/vehicles/${v.id}/services`, { date: '2026-10-01', work: 'Tyres', cost: 300 });
    await t.api('POST', `/api/vehicles/${v.id}/charges`, { kwh: 30, date: '2026-12-02', cost: 12 });
    await t.api('PUT', `/api/vehicles/${v.id}/finance`, { type: 'pcp', startDate: '2024-03-15', termMonths: 48, monthlyPayment: 449.5 });
    const charge = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.charges[0];

    // A charge: deleted, put back once; restoring twice does not count the money twice.
    await t.api('DELETE', `/api/vehicles/${v.id}/charges/${charge.id}`);
    const item = (await trashOf()).find((i) => i.recordType === 'vehicles.charge')!;
    expect(item.title).toContain('Polestar');
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    expect(await trashOf(child.cookie)).toEqual([]);
    expect((await as(t, child.cookie, 'POST', `/api/trash/${item.id}/restore`)).status).toBe(404);
    const [a, b] = await Promise.all([t.api('POST', `/api/trash/${item.id}/restore`), t.api('POST', `/api/trash/${item.id}/restore`)]);
    expect([a.status, b.status].sort()).toEqual([200, 404]);
    expect((await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body.spending).toMatchObject({ charging: 12, entries: 2 });

    // The whole car, with everything hanging off it.
    await t.api('DELETE', `/api/vehicles/${v.id}`);
    expect((await t.api('GET', `/api/vehicles/${v.id}`)).status).toBe(404);
    const car = (await trashOf()).find((i) => i.recordType === 'vehicles.vehicle')!;
    expect(car).toMatchObject({ title: 'Polestar', recordId: v.id });
    expect((await t.api('POST', `/api/trash/${car.id}/restore`)).status).toBe(200);
    const back = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    expect(back.odometer).toHaveLength(1);
    expect(back.services).toHaveLength(1);
    expect(back.charges).toHaveLength(1);
    expect(back.finance?.monthlyPayment).toBe(449.5);
    expect(back.keyDates.filter((d) => d.kind === 'mot')).toHaveLength(1);

    // An entry whose car has gone cannot come back on its own.
    await t.api('DELETE', `/api/vehicles/${v.id}/odometer/${back.odometer[0].id}`);
    await t.api('DELETE', `/api/vehicles/${v.id}`);
    const reading = (await trashOf()).find((i) => i.recordType === 'vehicles.odometer')!;
    const orphan = await t.api<{ error: string }>('POST', `/api/trash/${reading.id}/restore`);
    expect(orphan.status).toBe(409);
    expect((await trashOf()).some((i) => i.id === reading.id)).toBe(true); // still there to try again
  });

  it('search finds cars by name and registration for grown-ups only; the activity log is grown-ups only', async () => {
    const v = (await addVehicle(t)).body;
    await t.api('PATCH', `/api/vehicles/${v.id}`, { colour: 'Grey' });
    const hits = async (q: string, cookie?: string) => (cookie ? (await as<SearchResults>(t, cookie, 'GET', `/api/search?q=${encodeURIComponent(q)}`)).body : (await t.api<SearchResults>('GET', `/api/search?q=${encodeURIComponent(q)}`)).body).hits.filter((h) => h.module === 'vehicles');
    expect(await hits('polestar')).toEqual([expect.objectContaining({ id: v.id, title: 'Polestar', url: `/vehicles/${v.id}` })]);
    expect(await hits('ab12 cde')).toHaveLength(1);
    expect(await hits('AB12')).toHaveLength(1);
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    expect(await hits('polestar', child.cookie)).toEqual([]);

    const log = (await t.api<ActivityPage>('GET', '/api/activity?module=vehicles')).body.entries;
    expect(log.map((e) => e.action)).toEqual(expect.arrayContaining(['created', 'updated']));
    expect(log.find((e) => e.action === 'updated')?.changes).toEqual([{ field: 'Colour', from: null, to: 'Grey' }]);
    const childLog = (await as<ActivityPage>(t, child.cookie, 'GET', '/api/activity?module=vehicles')).body;
    expect(childLog.entries ?? []).toEqual([]);
  });

  it('someone leaving the household stops being a driver; the car stays', async () => {
    const finn = await t.addMember({ name: 'Finn', role: 'adult' });
    const v = (await addVehicle(t, { driverIds: [finn.member.id] })).body;
    expect(v.driverIds).toEqual([finn.member.id]);
    expect((await t.api('DELETE', `/api/members/${finn.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    const after = (await t.api<VehicleDetail>('GET', `/api/vehicles/${v.id}`)).body;
    expect(after.driverIds).toEqual([]);
    expect(after.nickname).toBe('Polestar');
  });
});

/* ─────────────────── Costs, the mileage log and outside services ─────────────── */

describe('vehicles: costs, mileage and outside services', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
    setClock(t, NOW);
    vehiclesState(t.app).fetch = vi.fn(async () => {
      throw new TypeError('network is off in tests');
    });
  });
  afterEach(async () => {
    await t.close();
    vi.unstubAllGlobals();
  });

  const costs = async () => (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'vehicles');
  const get = async (id: string) => (await t.api<VehicleDetail>('GET', `/api/vehicles/${id}`)).body;
  const reading = (id: string, date: string, miles: number) => t.api('POST', `/api/vehicles/${id}/odometer`, { date, miles });
  const serviceDate = async (id: string, over: Record<string, unknown> = {}) =>
    (await t.api<VehicleKeyDate>('POST', `/api/vehicles/${id}/dates`, { kind: 'service', dueDate: '2027-06-01', intervalMiles: 10_000, lastDoneMiles: 5_000, lastDoneDate: '2026-01-01', ...over })).body;

  it('puts no date on a cost that is spread over the year, and pays a two-yearly one on its day', async () => {
    const v = (await addVehicle(t)).body;
    await t.api('POST', `/api/vehicles/${v.id}/dates`, { kind: 'breakdown', dueDate: '2027-03-01', cost: 240, repeatMonths: 24 });
    await t.api('POST', `/api/vehicles/${v.id}/dates`, { kind: 'custom', title: 'Tyres', dueDate: '2027-02-01', cost: 100, repeatMonths: 6 });
    const all = await costs();
    expect(all.find((c) => c.label === 'Polestar breakdown cover')).toMatchObject({ amount: 240, frequency: 'one-off', nextDue: '2027-03-01' });
    expect(all.find((c) => c.label === 'Polestar tyres')).toMatchObject({ amount: 200, frequency: 'yearly', nextDue: null });
  });

  it('tells an open Money page when something it adds up for a car changes', async () => {
    const v = (await addVehicle(t, { fuel: 'petrol' })).body;
    const publish = vi.spyOn(t.app.bus, 'publish');
    const told = async (change: () => Promise<{ status: number }>) => {
      publish.mockClear();
      expect((await change()).status).toBe(200);
      return publish.mock.calls.some((c) => (c[0] as string) === 'money');
    };
    expect(await told(() => t.api('POST', `/api/vehicles/${v.id}/dates`, { kind: 'insurance', dueDate: '2027-04-01', cost: 400 }))).toBe(true);
    expect(await told(() => t.api('POST', `/api/vehicles/${v.id}/fuel`, { cost: 60 }))).toBe(true);
    expect(await told(() => t.api('PUT', `/api/vehicles/${v.id}/finance`, { type: 'hp', startDate: '2026-01-15', termMonths: 48, monthlyPayment: 200 }))).toBe(true);
    expect(await told(() => t.api('PATCH', `/api/vehicles/${v.id}`, { archived: true }))).toBe(true);
    expect(await told(() => t.api('PUT', `/api/vehicles/${v.id}/replacement`, { budget: 9000 }))).toBe(false);
  });

  it('keeps an estimated charge at the rate it was worked out at', async () => {
    await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'overnight', standardRate: 28, offPeakRate: 7 });
    const v = (await addVehicle(t)).body;
    const url = `/api/vehicles/${v.id}/charges`;
    const made = (await t.api('POST', url, { kwh: 40, date: '2026-11-03' })).body;
    await t.api('PUT', '/api/vehicles/charging/setup', { offPeakRate: 15 });
    // The web app sends the empty cost box along with a new note.
    expect((await t.api('PATCH', `${url}/${made.id}`, { kwh: 40, cost: null, location: 'home', note: 'Overnight' })).body).toMatchObject({ cost: 2.8, costEstimated: true });
    expect((await t.api('PATCH', `${url}/${made.id}`, { kwh: 50, cost: null })).body).toMatchObject({ cost: 3.5, costEstimated: true });
    expect((await t.api('PATCH', `${url}/${made.id}`, { cost: 5 })).body).toMatchObject({ cost: 5, costEstimated: false });
  });

  it('counts a typical fuel figure in the replacement comparison when mpg is blank', async () => {
    const v = (await addVehicle(t, { fuel: 'petrol' })).body;
    await t.api('POST', `/api/vehicles/${v.id}/candidates`, { name: 'Another petrol car', fuel: 'petrol' });
    const d = await get(v.id);
    expect(d.replacement.current.energyPerYear).toBeGreaterThan(500);
    expect(d.candidates[0].running.energyPerYear).toBe(d.replacement.current.energyPerYear);
  });

  it('does not take a few days of readings for a year’s habit', async () => {
    const v = (await addVehicle(t, { fuel: 'petrol', mpg: 40 })).body;
    await t.api('PUT', `/api/vehicles/${v.id}/finance`, { type: 'pcp', startDate: '2026-01-15', termMonths: 48, monthlyPayment: 300, annualMileage: 10_000, excessPencePerMile: 9, startMiles: 1_000 });
    await reading(v.id, '2026-12-04', 2_000);
    await reading(v.id, '2026-12-07', 2_600); // a weekend away: 200 miles a day
    const d = await get(v.id);
    expect(d.assumptions.annualMiles).toMatchObject({ value: 10_000, source: 'finance' });
    expect(d.finance!.mileage!.projectedAtEnd).toBeLessThan(45_000);
    // 10,000 miles a year is 27 a day: 4,000 miles to go is months away, not three weeks.
    const service = await serviceDate(v.id, { lastDoneMiles: 0, intervalMiles: 6_600 });
    expect(service.milesLeft).toBe(4_000);
    expect(service.dateByMiles! > '2027-04-01').toBe(true);
    // Reached on the log itself: due, however rough the rate.
    const due = await serviceDate(v.id, { lastDoneMiles: 0, intervalMiles: 2_500 });
    expect(due.status).toBe('overdue');
  });

  it('keeps the mileage reminder when a service is marked done with no odometer figure', async () => {
    const v = (await addVehicle(t)).body;
    await reading(v.id, '2026-06-01', 12_000);
    await reading(v.id, '2026-12-01', 15_660); // 20 a day
    const service = await serviceDate(v.id);
    const done = await t.api<VehicleKeyDate>('POST', `/api/vehicles/${v.id}/dates/${service.id}/done`, {});
    expect(done.body).toMatchObject({ lastDoneMiles: 15_780, dueMiles: 25_780 });
    const after = await get(v.id);
    expect(after.odometer).toHaveLength(2); // an estimate is not a reading
    expect(after.services[0].miles).toBeNull();

    // Nothing to estimate from: ask.
    const other = (await addVehicle(t, { nickname: 'Other' })).body;
    const theirs = await serviceDate(other.id);
    const asked = await t.api<{ message: string }>('POST', `/api/vehicles/${other.id}/dates/${theirs.id}/done`, {});
    expect(asked.status).toBe(400);
    expect(asked.body.message).toContain('odometer');
  });

  it('asks about a far higher mileage on a service too, and corrects the log with the service', async () => {
    const v = (await addVehicle(t)).body;
    await reading(v.id, '2026-11-01', 11_500);
    const service = await serviceDate(v.id);
    const url = `/api/vehicles/${v.id}/services`;
    const done = `/api/vehicles/${v.id}/dates/${service.id}/done`;

    const asked = await t.api<{ error: string }>('POST', url, { date: '2026-12-01', miles: 120_000 });
    expect([asked.status, asked.body.error]).toEqual([409, 'check_reading']);
    const askedDone = await t.api<{ error: string }>('POST', done, { miles: 120_000 });
    expect([askedDone.status, askedDone.body.error]).toEqual([422, 'check_reading']); // not 409: that means "already done"
    expect((await get(v.id)).services).toHaveLength(0);

    expect((await t.api('POST', done, { miles: 120_000, confirmed: true })).status).toBe(200);
    const entry = (await get(v.id)).services[0];
    expect((await t.api('PATCH', `${url}/${entry.id}`, { miles: 12_000 })).status).toBe(200);
    const after = await get(v.id);
    expect(after.odometer.map((r) => [r.date, r.miles])).toEqual([
      [TODAY, 12_000],
      ['2026-11-01', 11_500],
    ]);
    expect(after.keyDates.find((d) => d.id === service.id)).toMatchObject({ lastDoneMiles: 12_000, dueMiles: 22_000 });
    expect((await reading(v.id, TODAY, 12_150)).status).toBe(200);
  });

  it('says when a service’s mileage did not fit the log', async () => {
    const v = (await addVehicle(t)).body;
    await reading(v.id, '2026-11-01', 11_500);
    const low = await t.api<{ readingNotLogged?: boolean }>('POST', `/api/vehicles/${v.id}/services`, { date: '2026-12-01', miles: 1_200 });
    expect(low.body.readingNotLogged).toBe(true);
    const fine = await t.api<{ id: string; readingNotLogged?: boolean }>('POST', `/api/vehicles/${v.id}/services`, { date: '2026-12-02', miles: 11_900 });
    expect(fine.body.readingNotLogged).toBeUndefined();
    // A new date takes the reading with it.
    await t.api('PATCH', `/api/vehicles/${v.id}/services/${fine.body.id}`, { date: '2026-12-03' });
    expect((await get(v.id)).odometer.map((r) => [r.date, r.miles])).toEqual([
      ['2026-12-03', 11_900],
      ['2026-11-01', 11_500],
    ]);
  });

  describe('a changed registration on a car that was looked up', () => {
    const ROVER = { make: 'ROVER', colour: 'RED', yearOfManufacture: 2009, monthOfFirstRegistration: '2009-05', taxDueDate: '2027-03-01', motExpiryDate: '2027-06-14' };
    const lookedUp = async (): Promise<VehicleDetail> => {
      await t.api('PUT', '/api/vehicles/dvla/key', { apiKey: 'dvla-test-key' });
      vehiclesState(t.app).fetch = vi.fn(async () => json(ROVER));
      const v = (await addVehicle(t, { make: '', year: null, motDue: '2027-06-14' })).body;
      await t.api('POST', `/api/vehicles/${v.id}/dvla/refresh`);
      const found = await get(v.id);
      expect(found).toMatchObject({ make: 'Rover', colour: 'Red', year: 2009, firstRegistered: '2009-05' });
      await t.api('PATCH', `/api/vehicles/${v.id}/dates/${found.keyDates.find((d) => d.kind === 'tax')!.id}`, { cost: 195 });
      return get(v.id);
    };
    const dates = (v: VehicleDetail) => v.keyDates.map((d) => [d.kind, d.dueDate, d.cost]).sort();
    const change = async (id: string, patch: object) => (await t.api<VehicleDetail>('PATCH', `/api/vehicles/${id}`, patch)).body;
    const check = (id: string) => t.api<VehicleDetail & { message?: string }>('POST', `/api/vehicles/${id}/dvla/refresh`);
    const lines = async () => JSON.stringify((await t.api('GET', '/api/activity')).body);

    it('keeps everything for a private plate on the same car, and while DVLA cannot say', async () => {
      const v = await lookedUp();
      const before = dates(v);
      const changed = await change(v.id, { registration: 'CD34 EFG' });
      expect(changed).toMatchObject({ make: 'Rover', colour: 'Red', year: 2009, firstRegistered: '2009-05', dvla: null });
      expect(dates(changed)).toEqual(before);

      vehiclesState(t.app).fetch = vi.fn(async () => json({ errors: [] }, 404));
      const failed = await check(v.id);
      expect([failed.status, failed.body.message]).toEqual([422, expect.stringContaining('no vehicle')]);
      expect(dates(await get(v.id))).toEqual(before);

      vehiclesState(t.app).fetch = vi.fn(async () => json(ROVER));
      setClock(t, '2026-12-09T10:00:00.000Z');
      const same = await check(v.id);
      expect(same.body.dvlaCleared).toBeUndefined();
      expect(same.body).toMatchObject({ make: 'Rover', colour: 'Red', year: 2009, firstRegistered: '2009-05' });
      expect(dates(same.body)).toEqual(before);
    });

    it('clears the old car’s details and dates once DVLA shows a different one, and says so', async () => {
      const v = await lookedUp();
      // Corrected twice before DVLA answers: still compared with the car the details came from.
      await change(v.id, { registration: 'CD34 EFF' });
      await change(v.id, { registration: 'CD34 EFG', colour: 'Blue' });
      vehiclesState(t.app).fetch = vi.fn(async () => json({ make: 'FIAT', colour: 'WHITE', yearOfManufacture: 2020, monthOfFirstRegistration: '2020-02', taxDueDate: '2027-09-01' }));
      const other = await check(v.id);
      expect(other.body).toMatchObject({ make: 'Fiat', colour: 'Blue', year: 2020, firstRegistered: '2020-02' });
      // The old MOT date has gone; the cost the family typed stays on the tax date.
      expect(dates(other.body)).toEqual([['tax', '2027-09-01', 195]]);
      expect(other.body.dvlaCleared).toBe('DVLA shows a different car under the new registration, so the old car’s details, tax date and MOT date were cleared.');
      expect(await lines()).toContain('DVLA shows a different car');
    });

    it('does the same when it is the weekly check that gets the answer', async () => {
      const v = await lookedUp();
      await change(v.id, { registration: 'CD34 EFG' });
      vehiclesState(t.app).fetch = vi.fn(async () => json({ ...ROVER, monthOfFirstRegistration: '2011-01', motExpiryDate: undefined, taxDueDate: undefined }));
      expect(await vehiclesModule(t.app).jobs.refreshDvlaAll()).toBe(1);
      expect((await get(v.id)).keyDates.map((d) => [d.kind, d.dueDate])).toEqual([['tax', null]]);
      expect(await lines()).toContain('DVLA shows a different car');
    });
  });

  it('counts only real look-ups towards the DVLA limit, and its own limit is not the car’s failure', async () => {
    await t.api('PUT', '/api/vehicles/dvla/key', { apiKey: 'dvla-test-key' });
    const fetch = vi.fn(async () => json({ make: 'ROVER' }));
    vehiclesState(t.app).fetch = fetch;
    const lookup = (registration: string) => t.api<DvlaLookup & { ownLimit?: boolean }>('POST', '/api/vehicles/dvla/lookup', { registration });
    for (let i = 0; i < 25; i++) expect((await lookup('1')).body).toMatchObject({ ok: false, reason: 'bad-registration' });
    for (let i = 0; i < 20; i++) expect((await lookup(`AB12C${String.fromCharCode(65 + i)}`)).body.ok).toBe(true);
    expect((await lookup('ZZ99ZZZ')).body).toMatchObject({ ok: false, reason: 'busy', ownLimit: true });

    const v = (await addVehicle(t)).body;
    const { jobs } = vehiclesModule(t.app);
    expect(await jobs.refreshDvlaAll()).toBe(0);
    expect((await get(v.id)).dvlaCheck.problem).toBeNull();
    setClock(t, '2026-12-07T19:05:00.000Z');
    expect(await jobs.refreshDvlaAll()).toBe(1); // no days of backing off
  });

  it('gives up on a reply far bigger than the answer asked for', async () => {
    const padding = 'x'.repeat(200_000);
    expect(await lookupVehicle(async () => json({ make: 'ROVER', padding }), 'key', 'AB12CDE')).toMatchObject({ ok: false, reason: 'unavailable' });
    const huge = async () => json({ results: [], padding: 'x'.repeat(1_200_000) });
    await expect(fetchAgileRates(huge, 'X', 'A', new Date(NOW), new Date(NOW))).rejects.toThrow('too big');
    const sliced = async () => json({ results: halfHours('2026-12-07T00:00:00Z', 500, () => 20).map((r) => ({ value_inc_vat: r.rate, valid_from: new Date(r.from).toISOString(), valid_to: new Date(r.to).toISOString() })) });
    await expect(fetchAgileRates(sliced, 'X', 'A', new Date(NOW), new Date(NOW))).rejects.toThrow('Too many prices');
  });

  it('reads a local name the same with or without a dot on the end', () => {
    for (const url of ['https://localhost./prices', 'https://printer.local./prices', 'https://host.internal./prices', 'https://nas.home.arpa/prices', 'https://router.lan./prices']) expect(safeFeedUrl(url), url).toBe(false);
    expect(safeFeedUrl('https://fuel.example.com./prices')).toBe(true);
  });

  it('fetches half-hourly prices by hand no more than once a minute', async () => {
    const fetch = octopusFetch();
    vehiclesState(t.app).fetch = fetch;
    await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'agile', agileRegion: 'L' });
    await t.api('POST', '/api/vehicles/charging/refresh');
    const calls = fetch.mock.calls.length;
    for (let i = 0; i < 5; i++) expect((await t.api('POST', '/api/vehicles/charging/refresh')).status).toBe(200);
    expect(fetch.mock.calls.length).toBe(calls);
    setClock(t, '2026-12-07T18:01:00.000Z');
    await t.api('POST', '/api/vehicles/charging/refresh');
    expect(fetch.mock.calls.length).toBeGreaterThan(calls);
  });

  it('still sends an evening message set for just before midnight', async () => {
    const send = stubNotify(t);
    await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'overnight', standardRate: 28, offPeakRate: 7, eveningNotify: true, eveningNotifyTime: '23:55' });
    const v = (await addVehicle(t)).body;
    setClock(t, '2026-12-07T23:53:00.000Z'); // the last check of the day
    await t.api('PUT', `/api/vehicles/${v.id}/battery`, { percent: 40 });
    expect(await vehiclesModule(t.app).jobs.eveningRun()).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('fetches and uses no half-hourly prices on Homewick Free', async () => {
    const fetch = octopusFetch();
    vehiclesState(t.app).fetch = fetch;
    await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'agile', agileRegion: 'L', standardRate: 30 });
    const v = (await addVehicle(t)).body;
    await t.api('POST', '/api/vehicles/charging/refresh');
    expect((await get(v.id)).charging?.homeRate).toBe(14.96); // the cheapest four hours
    vi.spyOn(t.app.entitlements, 'has').mockReturnValue(false);
    const calls = fetch.mock.calls.length;
    setClock(t, '2026-12-08T17:00:00.000Z');
    expect((await get(v.id)).charging?.homeRate).toBe(30);
    await vehiclesModule(t.app).jobs.refreshAgile();
    expect(fetch.mock.calls.length).toBe(calls);
  });
});
