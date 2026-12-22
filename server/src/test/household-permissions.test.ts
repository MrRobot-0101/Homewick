/**
 * Scenarios 7 and 8 — permission sweeps over EVERY route the app serves (read from Fastify's route tree,
 * with real ids from a filled-in household), as the wall display and as Finn (7).
 *
 *  7. The wall display reads every GET route: it never gets money, the house's mortgage, bills, contacts or
 *     inventory, vehicles, renewals, gifts, prices, or notes the areas keep from displays. Every write it
 *     tries is refused except the ones marked `displayWritable` (pet feed / walk ticks, chores, list items, bins).
 *  8. Finn: every write route of the grown-ups' areas (Our home, Money, Vehicles, Renewals) is refused, and
 *     so is every read — except the emergency page, which he gets without the grown-ups-only numbers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment } from '@homewick/shared';
import { allRoutes, as, family, fillPath, ok, PDF, plus, today, upload, type Family, type Method } from './scenario-kit.js';

/** Words and figures that only grown-ups may ever see. */
const ADULT_ONLY = [
  'LenderSecret', // mortgage
  '183456', // mortgage balance
  'BroadbandCo', // house bill supplier
  '141.17', // house bill amount
  'Plumber Pete', // tradesperson contact
  'Engagement ring', // house inventory
  '4321.5', // its price
  '0117 496 0001', // alarm company: an adults-only emergency number
  'AB12 SEC', // vehicle registration
  'InsurerSecret', // vehicle insurance provider
  'RenewalSecret', // a renewal
  'PaymentSecret', // money: a regular payment
  'SalarySecret', // money: income
  '3456.78',
  'SpendSecret', // money: a logged spend
  'GoalSecret', // money: savings goal
  '145.67', // a vet visit's cost
  '118.37', // pet insurance price (children may see who the insurer is, not what it costs)
  '987.65', // a trip booking's cost (the booking's title is the family's to see)
  'GiftSecret', // a present (hidden from children)
  '76.54', // its price
];
/** Kept from the wall display, though not from children: the family's notes on an occasion. */
const DISPLAY_ONLY = ['NotesSecret'];

let f: Family;
let ids: Record<string, string>;

beforeEach(async () => {
  f = await family();
  const { t, alex, sam } = f;
  const A = <T = any>(method: Method, url: string, body?: unknown) => ok<T>(t, alex.cookie, method, url, body);
  const id: Record<string, string> = {};

  // Our home
  id.part = (await A('POST', '/api/house/mortgage/parts', { lender: 'LenderSecret', balance: 183456, monthlyPayment: 950 })).parts?.[0]?.id ?? '';
  id.utility = (await A('POST', '/api/house/utilities', { kind: 'broadband', supplier: 'BroadbandCo', cost: 141.17, costPeriod: 'month', contractEnds: plus(20) })).id;
  id.contact = (await A('POST', '/api/house/contacts', { name: 'Plumber Pete', trade: 'Plumber', phone: '07700 900123' })).id;
  id.item = (await A('POST', '/api/house/items', { name: 'Engagement ring', price: 4321.5 })).id;
  id.job = (await A('POST', '/api/house/jobs', { title: 'Boiler check', intervalMonths: 12, typicalCost: 90, nextDue: plus(10) })).id;
  id.meter = (await A('POST', '/api/house/meters', { kind: 'electricity', name: 'Main meter' })).id;
  id.project = (await A('POST', '/api/house/projects', { name: 'Loft', budget: 1500, status: 'planning', startDate: plus(30) })).id;
  const emergency = await A('POST', '/api/house/emergency/numbers', { label: 'Alarm company', number: '0117 496 0001', adultsOnly: true });
  id.number = emergency.numbers.find((n: { label: string }) => n.label === 'Alarm company').id;
  id.houseFile = ((await upload(t, alex.cookie, 'house.item', id.item, { name: 'ring-valuation.pdf', type: 'application/pdf', data: PDF })).body as Attachment[])[0].id;
  // Vehicles
  id.car = (await A('POST', '/api/vehicles', { nickname: 'Focus', registration: 'AB12 SEC', fuel: 'electric' })).id;
  id.date = (await A('POST', `/api/vehicles/${id.car}/dates`, { kind: 'insurance', dueDate: plus(15), repeatMonths: 12, cost: 512, provider: 'InsurerSecret' })).id;
  // Renewals
  id.renewal = (await A('POST', '/api/renewals', { kind: 'other', title: 'RenewalSecret', renewalDate: plus(25), price: 99 })).id;
  // Money
  id.payment = (await A('POST', '/api/money/payments', { name: 'PaymentSecret', amount: 17.99, frequency: 'monthly', paymentDay: 5 })).id;
  id.income = (await A('POST', '/api/money/incomes', { label: 'SalarySecret', amount: 3456.78, payDay: 25 })).id;
  id.spend = (await A('POST', '/api/money/spends', { amount: 23.45, category: 'food', note: 'SpendSecret' })).id;
  id.goal = (await A('POST', '/api/money/goals', { name: 'GoalSecret', target: 2000 })).id;
  // Pets
  id.pet = (await A('POST', '/api/pets', { name: 'Biscuit', species: 'dog' })).id;
  id.policy = (await A('POST', `/api/pets/${id.pet}/insurance`, { provider: 'Petplan', renewalDate: plus(40), price: 118.37, pricePeriod: 'month' })).id;
  id.petMeal = (await A('POST', `/api/pets/${id.pet}/meals`, { name: 'Breakfast', time: '07:30' })).id;
  id.appt = (await A('POST', `/api/pets/${id.pet}/appointments`, { date: plus(8), reason: 'Booster', cost: 145.67 })).id;
  // Trips
  id.trip = (await A('POST', '/api/trips', { name: 'Cornwall', startDate: plus(30), endDate: plus(37), status: 'booked' })).id;
  id.booking = (await A('POST', `/api/trips/${id.trip}/bookings`, { type: 'accommodation', title: 'BookingSecret', cost: 987.65, paid: 100 })).id;
  // Occasions: a present for Sam that no child may see, and notes kept from displays.
  id.gift = (await A('POST', '/api/occasions/gifts', { recipient: { type: 'member', id: sam.member.id }, name: 'GiftSecret', price: 76.54, hideFromChildren: true })).id;
  await A('PATCH', '/api/occasions/christmas', { notes: 'NotesSecret' });
  // Everyday areas
  const lists = await A<{ id: string; name: string }[]>('GET', '/api/lists');
  id.list = lists[0].id;
  id.listItem = (await A('POST', `/api/lists/${id.list}/items`, { text: 'Milk' })).id;
  id.chore = (await A('POST', '/api/chores', { title: 'Feed the fish', rrule: 'FREQ=DAILY' })).id;
  id.event = (await A('POST', '/api/events', { title: 'Swimming', start: `${plus(2)}T16:00:00.000Z`, end: `${plus(2)}T17:00:00.000Z` })).id;
  ids = id;
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await f.t.close();
});

/** Real ids for the route's `:params`, by where they sit in the path. */
function lookup(prefix: string, param: string): string | undefined {
  const p = prefix;
  const table: [RegExp, string, string][] = [
    [/^\/api\/vehicles\/$/, 'id', 'car'],
    [/^\/api\/vehicles\/[^/]+\/dates\/$/, 'dateId', 'date'],
    [/^\/api\/house\/jobs\/$/, 'id', 'job'],
    [/^\/api\/house\/items\/$/, 'id', 'item'],
    [/^\/api\/house\/contacts\/$/, 'id', 'contact'],
    [/^\/api\/house\/utilities\/$/, 'id', 'utility'],
    [/^\/api\/house\/meters\/$/, 'id', 'meter'],
    [/^\/api\/house\/mortgage\/parts\/$/, 'id', 'part'],
    [/^\/api\/house\/projects\/$/, 'id', 'project'],
    [/^\/api\/house\/emergency\/numbers\/$/, 'id', 'number'],
    [/^\/api\/renewals\/$/, 'id', 'renewal'],
    [/^\/api\/money\/payments\/$/, 'id', 'payment'],
    [/^\/api\/money\/incomes\/$/, 'id', 'income'],
    [/^\/api\/money\/spends\/$/, 'id', 'spend'],
    [/^\/api\/money\/goals\/$/, 'id', 'goal'],
    [/^\/api\/pets\/$/, 'id', 'pet'],
    [/^\/api\/pets\/meals\/$/, 'mealId', 'petMeal'],
    [/^\/api\/pets\/appointments\/$/, 'apptId', 'appt'],
    [/^\/api\/pets\/insurance\/$/, 'policyId', 'policy'],
    [/^\/api\/trips\/$/, 'id', 'trip'],
    [/^\/api\/trips\/[^/]+\/bookings\/$/, 'bookingId', 'booking'],
    [/^\/api\/occasions\/gifts\/$/, 'id', 'gift'],
    [/^\/api\/occasions\/$/, 'id', 'christmas'],
    [/^\/api\/lists\/$/, 'id', 'list'],
    [/^\/api\/lists\/[^/]+\/items\/$/, 'itemId', 'listItem'],
    [/^\/api\/chores\/$/, 'id', 'chore'],
    [/^\/api\/events\/$/, 'id', 'event'],
    [/^\/api\/attachments\/$/, 'id', 'houseFile'],
    [/^\/api\/members\/$/, 'id', 'sam'],
  ];
  for (const [re, name, key] of table) {
    if (name === param && re.test(p)) return key === 'christmas' ? 'christmas' : key === 'sam' ? f.sam.member.id : ids[key];
  }
  if (param === 'memberId') return f.sam.member.id;
  return undefined;
}

const SKIP = /^\/api\/(stream|auth\/|gcal\/callback|assistant\/chat)|^\/media\/|^\/ical\//;
const QUERY = () => `from=${today()}&to=${plus(60)}&month=${today().slice(0, 7)}&days=60&hours=720&limit=200&ownerType=house.item&ownerId=${ids.item}`;
const GROWN_UP_AREAS = new Set(['house', 'money', 'vehicles', 'renewals', 'energy', 'costs']);
const areaOf = (path: string) => /^\/api\/([a-z-]+)/.exec(path)?.[1] ?? '';
/** Refused outright, or answered with nothing at all (some list routes give non-adults an empty answer by design). */
const refused = (r: { status: number; body: string }) => r.status === 403 || r.status === 404 || (r.status === 200 && (r.body === '[]' || r.body === 'null' || r.body === ''));

async function readAll(cookie: string) {
  const out: { url: string; path: string; status: number; body: string }[] = [];
  for (const r of allRoutes(f.t.app)) {
    if (r.method !== 'GET' || SKIP.test(r.path)) continue;
    const base = fillPath(r.path, lookup);
    for (const url of [base, `${base}?${QUERY()}`]) {
      const res = await as(f.t, cookie, 'GET', url);
      out.push({ url, path: r.path, status: res.status, body: res.raw });
    }
  }
  return out;
}

describe('scenario 7: the wall display', () => {
  it('reads nothing grown-ups-only from any GET route', async () => {
    const results = await readAll(f.display);
    const leaks = results.flatMap((r) => [...ADULT_ONLY, ...DISPLAY_ONLY].filter((s) => r.body.includes(s)).map((s) => `${r.url} → ${r.status} shows "${s}"`));
    expect(leaks, leaks.join('\n')).toEqual([]);
    const errors = results.filter((r) => r.status >= 500).map((r) => `${r.url} → ${r.status}`);
    expect(errors, errors.join('\n')).toEqual([]);
    // The grown-ups' areas refuse the display outright (the emergency page is for everyone).
    const open = results.filter((r) => GROWN_UP_AREAS.has(areaOf(r.path)) && !refused(r) && !r.path.startsWith('/api/house/emergency'));
    expect(open.map((r) => r.url), open.map((r) => `${r.url}: ${r.body.slice(0, 150)}`).join('\n')).toEqual([]);
    // It did get what the wall needs.
    for (const url of ['/api/agenda', '/api/events', '/api/pets/today', '/api/chores/schedule', '/api/lists', '/api/house/emergency', '/api/weather', '/api/bins/upcoming', '/api/meals/today']) {
      expect(results.some((r) => r.url.startsWith(url) && r.status === 200), url).toBe(true);
    }
  });

  it('every write is refused except pet feed/walk ticks, chores, list items and bins', async () => {
    // What the routes declare displayWritable, and what the wall display is for.
    const allowed = [
      'POST /api/pets/meals/:mealId/fed',
      'DELETE /api/pets/meals/:mealId/fed',
      'POST /api/pets/:id/walks',
      'DELETE /api/pets/walks/:walkId',
      'POST /api/chores/:id/complete',
      'DELETE /api/chores/:id/complete',
      'POST /api/lists/:id/items',
      'PATCH /api/lists/:id/items/:itemId',
      'DELETE /api/lists/:id/items/:itemId',
      // Saying the bins are out, and keeping the wall's own notifications in step.
      'POST /api/bins/out',
      'DELETE /api/bins/out',
      'POST /api/notifications/showing',
      'POST /api/notifications/closed',
      // Also declared displayWritable on purpose: the wall's smart-home controls and its own push subscription.
      'POST /api/smarthome/lights/all-off',
      'POST /api/smarthome/lights/:id',
      'POST /api/smarthome/scenes/:id/activate',
      'POST /api/push/subscriptions',
      'DELETE /api/push/subscriptions',
    ];
    const accepted: string[] = [];
    for (const r of allRoutes(f.t.app)) {
      if (r.method === 'GET' || SKIP.test(r.path)) continue;
      const res = await as(f.t, f.display, r.method, fillPath(r.path, lookup), {});
      if (res.status !== 403) accepted.push(`${r.method} ${r.path} → ${res.status}`);
    }
    const unexpected = accepted.filter((a) => !allowed.some((ok) => a.startsWith(`${ok} →`)));
    expect(unexpected, unexpected.join('\n')).toEqual([]);
  });
});

describe('scenario 8: a child (Finn) and the grown-ups’ areas', () => {
  it('every write route of Our home, Money, Vehicles and Renewals is refused', async () => {
    const wrong: string[] = [];
    let tried = 0;
    for (const r of allRoutes(f.t.app)) {
      if (r.method === 'GET' || !GROWN_UP_AREAS.has(areaOf(r.path))) continue;
      tried++;
      const res = await as(f.t, f.finn.cookie, r.method, fillPath(r.path, lookup), {});
      if (res.status !== 403 && res.status !== 404) wrong.push(`${r.method} ${r.path} → ${res.status} ${res.raw.slice(0, 120)}`);
    }
    expect(tried).toBeGreaterThan(100);
    expect(wrong, wrong.join('\n')).toEqual([]);
    // Nothing changed underneath.
    expect((await ok(f.t, f.alex.cookie, 'GET', `/api/vehicles/${ids.car}`)).nickname).toBe('Focus');
    expect((await ok(f.t, f.alex.cookie, 'GET', '/api/money/payments')).map((p: { name: string }) => p.name)).toEqual(['PaymentSecret']);
  });

  it('every read of those areas is refused, except the emergency page (without the grown-ups-only numbers)', async () => {
    const results = await readAll(f.finn.cookie);
    const open = results.filter((r) => GROWN_UP_AREAS.has(areaOf(r.path)) && !refused(r) && !r.path.startsWith('/api/house/emergency'));
    expect(open.map((r) => `${r.url} → ${r.status}`), open.map((r) => r.body.slice(0, 150)).join('\n')).toEqual([]);
    const emergency = results.find((r) => r.url === '/api/house/emergency');
    expect(emergency?.status).toBe(200);
    expect(emergency?.body).toContain('NHS 111');
    expect(emergency?.body).not.toContain('0117 496 0001');
    // And nothing grown-ups-only turns up anywhere else either.
    const leaks = results.flatMap((r) => ADULT_ONLY.filter((s) => r.body.includes(s)).map((s) => `${r.url} → ${r.status} shows "${s}"`));
    expect(leaks, leaks.join('\n')).toEqual([]);
    expect(results.filter((r) => r.status >= 500).map((r) => r.url)).toEqual([]);
  });
});
