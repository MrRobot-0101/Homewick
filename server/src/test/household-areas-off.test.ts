/**
 * Scenario 5 — switching an area off (Settings → Areas, `PATCH /api/settings { disabledModules }`).
 *
 * The area's routes refuse, its agenda items and costs leave /api/agenda and /api/costs (and so Today, the
 * wall display, Money and Ember), its background jobs stop, and turning it back on brings every record
 * back exactly as it was.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgendaItem, CostItem, Member } from '@homewick/shared';
import { buildApp } from '../app.js';
import { renewalsState } from '../modules/renewals/state.js';
import { as, family, noInternet, noonOn, ok, plus, today, type Family } from './scenario-kit.js';
import { cookieFrom, TEST_PIN } from './helpers.js';

// These fill, close and open every area, which can pass the usual 5 seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const AREAS = ['pets', 'vehicles', 'trips', 'house', 'renewals', 'occasions'] as const;

/** One record (with a date and a cost) in each area, and the area's main list route. */
async function fillAreas(f: Family) {
  const { t, alex } = f;
  const api = (method: 'POST' | 'PUT', url: string, body: unknown) => ok(t, alex.cookie, method, url, body);
  const pet = await api('POST', '/api/pets', { name: 'Biscuit', species: 'dog' });
  await api('POST', `/api/pets/${pet.id}/appointments`, { date: plus(10), reason: 'Booster', cost: 45 });
  await api('POST', `/api/pets/${pet.id}/insurance`, { provider: 'Petplan', renewalDate: plus(35), price: 18, pricePeriod: 'month' });
  const car = await api('POST', '/api/vehicles', { nickname: 'Focus', registration: 'FO12 CUS', fuel: 'electric' });
  await api('POST', `/api/vehicles/${car.id}/dates`, { kind: 'mot', dueDate: plus(12), repeatMonths: 12, cost: 54.85 });
  const trip = await api('POST', '/api/trips', { name: 'Cornwall', startDate: plus(30), endDate: plus(37), status: 'booked' });
  await api('POST', `/api/trips/${trip.id}/bookings`, { type: 'accommodation', title: 'Cottage', cost: 900, paid: 200, balanceDue: plus(20) });
  await api('POST', '/api/house/jobs', { title: 'Gutters', intervalMonths: 12, typicalCost: 80, nextDue: plus(14) });
  await api('POST', '/api/renewals', { kind: 'home-insurance', title: 'Home insurance', renewalDate: plus(40), repeatMonths: 12, price: 310 });
  await api('PUT', `/api/occasions/birthday-m-${f.jo.member.id}/budget`, { recipient: { type: 'member', id: f.jo.member.id }, amount: 80 });
  return { pet: pet.id, car: car.id, trip: trip.id };
}

const MAIN: Record<(typeof AREAS)[number], string[]> = {
  pets: ['/api/pets', '/api/pets/today', '/api/pets/appointments'],
  vehicles: ['/api/vehicles', '/api/vehicles/summary'],
  trips: ['/api/trips', '/api/trips/next'],
  house: ['/api/house/summary', '/api/house/jobs', '/api/house/emergency'],
  renewals: ['/api/renewals', '/api/energy/tariff'],
  occasions: ['/api/occasions', '/api/occasions/gifts'],
};

describe('scenario 5: switching areas off and on again', () => {
  let f: Family;
  afterEach(async () => {
    vi.unstubAllGlobals();
    await f?.t.close();
  });

  it('routes refuse, agenda and costs drop the area, Ember stops offering it, and it all comes back untouched', async () => {
    f = await family();
    const { t, alex } = f;
    await fillAreas(f);
    const range = `/api/agenda?from=${today()}&to=${plus(60)}`;
    const snapshot = async () => {
      const out: Record<string, unknown> = {};
      for (const urls of Object.values(MAIN)) for (const url of urls) out[url] = (await ok(t, alex.cookie, 'GET', url)) as unknown;
      out.agenda = await ok(t, alex.cookie, 'GET', range);
      out.costs = await ok(t, alex.cookie, 'GET', '/api/costs');
      return JSON.parse(JSON.stringify(out));
    };
    const before = await snapshot();
    const modulesIn = async (url: string) => new Set((await ok<(AgendaItem | CostItem)[]>(t, alex.cookie, 'GET', url)).map((i) => i.module));
    for (const area of AREAS.filter((a) => a !== 'occasions')) {
      expect((await modulesIn(range)).has(area), `${area} agenda before`).toBe(true);
      expect((await modulesIn('/api/costs')).has(area), `${area} costs before`).toBe(true);
    }

    const off = await ok<{ disabledModules: string[] }>(t, alex.cookie, 'PATCH', '/api/settings', { disabledModules: [...AREAS] });
    expect(off.disabledModules.sort()).toEqual([...AREAS].sort());

    for (const [area, urls] of Object.entries(MAIN)) {
      for (const url of urls) {
        for (const cookie of [alex.cookie, f.sam.cookie, f.jo.cookie, f.display]) {
          const res = await as(t, cookie, 'GET', url);
          // Grown-ups are told the area is off; for others a grown-ups-only route may refuse first (403).
          if (cookie === alex.cookie || cookie === f.sam.cookie) {
            expect(res.status, `${area} ${url}`).toBe(404);
            expect(res.body.error).toBe('module_off');
          } else expect([403, 404], `${area} ${url}`).toContain(res.status);
        }
      }
    }
    // Writes too, with or without a body.
    expect((await as(t, alex.cookie, 'POST', '/api/pets', { name: 'Rex', species: 'dog' })).status).toBe(404);
    expect((await as(t, alex.cookie, 'POST', '/api/vehicles', { nickname: 'Van' })).status).toBe(404);
    expect((await as(t, alex.cookie, 'POST', '/api/house/jobs', { title: 'x' })).status).toBe(404);
    expect((await as(t, alex.cookie, 'POST', '/api/renewals', { kind: 'other', title: 'x', renewalDate: plus(1) })).status).toBe(404);

    for (const url of [range, '/api/costs']) {
      const left = await modulesIn(url);
      for (const area of AREAS) expect(left.has(area), `${area} still in ${url}`).toBe(false);
    }
    // Money's views follow, since they read the registry.
    const forecast = JSON.stringify(await ok(t, alex.cookie, 'GET', '/api/money/running-costs'));
    for (const word of ['Cottage', 'Gutters', 'Home insurance', 'Petplan', 'Focus MOT', 'Presents']) expect(forecast, word).not.toContain(word);
    // The wall display's own data routes (Today panel, pets panel) do not break.
    expect((await as(t, f.display, 'GET', range)).status).toBe(200);
    // The core reminder run has nothing from these areas to send.
    const sent: { url: string }[] = [];
    t.app.services.notify = { send: vi.fn(async (n: { url: string }) => void sent.push(n)) as never };
    await t.app.registry.sendDueReminders(noonOn(plus(3)));
    await t.app.registry.sendDueReminders(noonOn(plus(5)));
    expect(sent.filter((n) => /^\/(pets|vehicles|trips|house|renewals)/.test(n.url))).toEqual([]);

    // Ember no longer offers the areas' tools.
    const { toolsFor } = await import('../modules/assistant/tools.js');
    await import('../modules/assistant/chat.js');
    const names = toolsFor({ app: t.app, role: 'admin' } as never).map((tool) => tool.name);
    for (const tool of ['get_pets', 'get_vehicles', 'get_trip', 'get_home_summary']) expect(names, tool).not.toContain(tool);

    await ok(t, alex.cookie, 'PATCH', '/api/settings', { disabledModules: [] });
    expect(await snapshot()).toEqual(before);
  });

  it('a switched-off area’s background jobs do not run (and run again once it is back on)', async () => {
    noInternet();
    vi.useFakeTimers({ toFake: ['setInterval'] });
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-areas-off-'));
    const app = await buildApp({ dbFile: ':memory:', dataDir, disableJobs: false, webDist: path.join(dataDir, 'no-web') });
    try {
      const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { householdName: 'Test', member: { name: 'Alex', pin: TEST_PIN }, locationName: 'Bristol', latitude: 51.45, longitude: -2.59, timezone: 'Europe/London' } });
      const cookie = cookieFrom(setup);
      const admin = (setup.json() as { member: Member }).member;
      const call = (method: 'POST' | 'PATCH', url: string, payload: object) => app.inject({ method, url, headers: { cookie }, payload });
      // A renewal whose 7-day reminder is due today, after the 09:00 daily run time.
      await call('POST', '/api/renewals', { kind: 'car-insurance', title: 'Car insurance', renewalDate: plus(7), repeatMonths: 12, price: 400, remindDaysBefore: [7], memberIds: [admin.id] });
      const at = new Date(`${today()}T10:00:00Z`);
      renewalsState(app).now = () => at;
      const sent: { kind: string; title: string }[] = [];
      app.services.notify = { send: vi.fn(async (n: { kind: string; title: string }) => void sent.push(n)) as never };

      expect((await call('PATCH', '/api/settings', { disabledModules: ['renewals'] })).statusCode).toBe(200);
      await vi.advanceTimersByTimeAsync(31 * 60_000);
      expect(sent.filter((n) => n.kind === 'renewal')).toEqual([]);

      expect((await call('PATCH', '/api/settings', { disabledModules: [] })).statusCode).toBe(200);
      await vi.advanceTimersByTimeAsync(16 * 60_000);
      expect(sent.filter((n) => n.kind === 'renewal').map((n) => n.title)).toEqual([expect.stringMatching(/Car insurance/)]);
    } finally {
      vi.useRealTimers();
      await app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
      f = undefined as never;
    }
  });
});
