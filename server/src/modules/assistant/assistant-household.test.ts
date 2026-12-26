/**
 * Ember's household-area tools (tools-household.ts), run against the REAL modules: every tool calls
 * Homewick's own routes as the person asking, so these tests also prove that privacy and permissions
 * come from the same code that serves the app.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmberToolGroup, ListWithItems, PlannedMeal, Recipe, Role, SmartHomeView } from '@homewick/shared';
import { addDays, localDate, localTime, zonedToUtc } from '../../core/util.js';
import { agreeToDietary, createTestApp, type TestApp } from '../../test/helpers.js';
import { startFakeHomeAssistant } from '../smarthome/fake/server.js';
import { smarthomeRuntime } from '../smarthome/index.js';
// chat.ts adds the household tools to Ember's tool list when it loads, exactly as in the running server.
import './chat.js';
import { proposeAction } from './confirm.js';
import type { LlmClientFactory, LlmMessage, LlmRequest } from './model.js';
import { assistantState, type InjectFn } from './state.js';
import { HOUSEHOLD_TOOLS } from './tools-household.js';
import { runTool, toolsFor, type ToolContext } from './tools.js';

const TZ = 'Europe/London';
// The tests compare what the tools say about "today" with this file's own "today". Start the clock at midday (it
// still runs), so a run that happens to cross midnight can't put the two on different days.
vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${localDate(TZ, new Date())}T12:00:00Z`), shouldAdvanceTime: true });
afterAll(() => vi.useRealTimers());
const today = localDate(TZ, new Date());
const plus = (days: number) => addDays(today, days);

/* ───────────────────────────────── Plumbing ───────────────────────────────── */

interface Person {
  id: string;
  name: string;
  role: Role;
  cookie: string;
}

let t: TestApp;
let alex: Person;
let bea: Person;
let sam: Person;

const inject: InjectFn = async (opts) => {
  const res = await t.app.inject(opts);
  return { statusCode: res.statusCode, body: res.body };
};

/** The context Ember's chat route builds for this person. */
const ctxFor = (who: Person): ToolContext => ({
  app: t.app,
  inject,
  headers: { cookie: who.cookie },
  memberId: who.id,
  role: who.role,
  tz: TZ,
  timeFormat: '24h',
  today,
  cache: new Map(),
});

/** Every household tool that has worked at least once in this file. */
const worked = new Set<string>();

async function use(who: Person | ToolContext, name: string, input: Record<string, unknown> = {}) {
  const ctx = 'app' in who ? who : ctxFor(who);
  const out = await runTool(name, input, ctx);
  return { ...out, data: JSON.parse(out.content.replace(/… \[result cut short.*$/, '')) as any };
}

async function ok(who: Person | ToolContext, name: string, input: Record<string, unknown> = {}) {
  const res = await use(who, name, input);
  expect(res.isError, `${name}: ${res.content}`).toBe(false);
  worked.add(name);
  return res;
}

async function as<T = any>(who: Person, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie: who.cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(200);
  return res.json() as T;
}

const names = (who: Pick<ToolContext, 'app' | 'role'>) => toolsFor(who).map((tool) => tool.name);

beforeEach(async () => {
  t = await createTestApp();
  alex = { id: t.admin.id, name: 'Alex', role: 'admin', cookie: t.cookie };
  const b = await t.addMember({ name: 'Bea', role: 'adult' });
  const s = await t.addMember({ name: 'Sam', role: 'child' });
  bea = { id: b.member.id, name: 'Bea', role: 'adult', cookie: b.cookie };
  sam = { id: s.member.id, name: 'Sam', role: 'child', cookie: s.cookie };
  // These tests cover the meal tools with the grown-ups' allergies and diets shared: Alex and Bea each agree for
  // themselves. A child's are never shared. Nobody sharing (the default) is in ember-privacy.test.ts.
  await agreeToDietary(t.app, alex.cookie, alex.id);
  await agreeToDietary(t.app, bea.cookie, bea.id);
});

afterEach(async () => {
  await t.close();
});


/* ─────────────────────────── Who is offered what ─────────────────────────── */

const GROWN_UPS_ONLY = [
  'get_meal_planning_context',
  'plan_meals',
  'get_trip_budget',
  'get_date_night_ideas',
  'get_home_summary',
  'mark_home_job_done',
  'find_home_item',
  'log_meter_reading',
  'get_mortgage',
  'get_moving_plan',
  'get_money',
  'log_spending',
  'get_vehicles',
  'update_vehicle',
];

describe('the tool list depends on who is asking and what is switched on', () => {
  it('offers grown-ups everything, and children everything but the grown-ups’ tools', () => {
    const all = names({ app: t.app, role: 'adult' });
    for (const tool of HOUSEHOLD_TOOLS) expect(all).toContain(tool.name);
    // The built-in tools are still there, in front.
    expect(all.indexOf('get_events')).toBeLessThan(all.indexOf('get_coming_up'));

    const child = names({ app: t.app, role: 'child' });
    for (const name of GROWN_UPS_ONLY) expect(child).not.toContain(name);
    for (const name of ['get_coming_up', 'get_meals', 'add_meal_request', 'get_pets', 'mark_pet_care', 'get_trip', 'add_to_trip', 'get_occasions', 'get_gift_ideas', 'get_bucket_list', 'get_emergency_info', 'get_smart_home', 'control_lights']) {
      expect(child).toContain(name);
    }
    // Renewals were grown-ups-only before; they still are.
    expect(child).not.toContain('get_renewals');
  });

  it('leaves out a switched-off area’s tools, and refuses them if asked anyway', async () => {
    await as(alex, 'PATCH', '/api/settings', { disabledModules: ['money', 'pets'] });
    const offered = names({ app: t.app, role: 'admin' });
    for (const name of ['get_money', 'log_spending', 'get_pets', 'mark_pet_care']) expect(offered).not.toContain(name);
    expect(offered).toContain('get_vehicles');
    expect(offered).toContain('get_coming_up');

    const refused = await use(alex, 'get_money');
    expect(refused.isError).toBe(true);
    expect(refused.data.error).toContain('Money is switched off');

    await as(alex, 'PATCH', '/api/settings', { disabledModules: [] });
    expect(names({ app: t.app, role: 'admin' })).toContain('get_money');
  });

  it('sends the model only this person’s tools, through the real chat route', async () => {
    t.app.config.anthropicApiKey = '';
    t.app.settings.patch({ integrations: { anthropicApiKey: 'sk-ant-test' } });
    const requests: LlmRequest[] = [];
    const factory: LlmClientFactory = () => ({
      stream(request) {
        requests.push(JSON.parse(JSON.stringify(request)) as LlmRequest);
        return {
          onText: () => undefined,
          finalMessage: async () =>
            ({
              id: 'msg',
              type: 'message',
              role: 'assistant',
              model: request.model,
              content: [{ type: 'text', text: 'Hello!', citations: null }],
              stop_reason: 'end_turn',
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            }) as unknown as LlmMessage,
        };
      },
    });
    assistantState(t.app).llmFactory = factory;
    // Ember 2.0: children need an admin's approval; money and smart home need switching on for Ember.
    const ember = assistantState(t.app).ember;
    ember.setAccess({ memberId: sam.id, enabled: true, dailyMessages: null, groups: null, localOnly: false, approvedBy: alex.id, approvedAt: new Date().toISOString() });
    const config = ember.config();
    ember.saveConfig({ ...config, tools: { ...config.tools, money: true, smarthome: true } });
    const offered = async (who: Person) => {
      const res = await t.app.inject({ method: 'POST', url: '/api/assistant/chat', headers: { cookie: who.cookie }, payload: { message: 'Hi' } });
      expect(res.statusCode).toBe(200);
      return (requests.at(-1)!.tools ?? []).map((tool) => (tool as { name: string }).name);
    };

    const forAlex = await offered(alex);
    expect(forAlex).toContain('get_money');
    expect(forAlex).toContain('control_lights');
    const forSam = await offered(sam);
    for (const name of GROWN_UPS_ONLY) expect(forSam).not.toContain(name);
    expect(forSam).toContain('get_emergency_info');

    await as(alex, 'PATCH', '/api/settings', { disabledModules: ['smarthome'] });
    const switchedOff = await offered(alex);
    expect(switchedOff).not.toContain('control_lights');
    expect(switchedOff).not.toContain('get_smart_home');
    const context = (requests.at(-1)!.system as { text: string }[])[1].text;
    expect(context).toContain('Switched off in this household');
    expect(context).toContain('Smart home');
  });

  it('a child cannot use money, vehicle or home tools — even if the role were misreported, the routes say no', async () => {
    await as(alex, 'POST', '/api/money/incomes', { label: 'Salary', amount: 2600, memberId: alex.id, payDay: 28 });
    await as(alex, 'POST', '/api/vehicles', { nickname: 'Polestar', make: 'Polestar', model: '2', fuel: 'electric', batteryKwh: 75 });
    await as(alex, 'POST', '/api/house/jobs', { title: 'Boiler service', nextDue: plus(10), intervalMonths: 12 });

    for (const [name, input] of [
      ['get_money', {}],
      ['log_spending', { amount: 5, category: 'Food' }],
      ['get_vehicles', {}],
      ['update_vehicle', { miles: 100 }],
      ['get_home_summary', {}],
      ['mark_home_job_done', { job: 'Boiler service' }],
      ['get_mortgage', {}],
    ] as const) {
      const asked = await use(sam, name, input);
      expect(asked.isError, name).toBe(true);
      expect(asked.data.error).toContain('grown-ups');
    }

    // Pretend the tool list was wrong: the child's own session still decides.
    const sneaky = { ...ctxFor(sam), role: 'adult' as Role };
    for (const name of ['get_money', 'get_home_summary', 'mark_home_job_done', 'get_mortgage', 'find_home_item']) {
      const asked = await use(sneaky, name, name === 'mark_home_job_done' ? { job: 'Boiler' } : name === 'find_home_item' ? { search: 'boiler' } : {});
      expect(asked.isError, name).toBe(true);
      expect(asked.content).not.toContain('2,600');
    }
    // Vehicles refuse a child (the routes answer 403), so there is nothing to see or change.
    const cars = await use(sneaky, 'get_vehicles');
    expect(cars.isError).toBe(true);
    expect(cars.data.error).toContain('grown-ups');
    expect(cars.data.vehicles).toBeUndefined();
    expect(cars.content).not.toContain('Polestar');
    expect((await use(sneaky, 'update_vehicle', { miles: 100 })).isError).toBe(true);
    // But the emergency page is for everyone.
    const emergency = await ok(sam, 'get_emergency_info');
    expect(emergency.data.inDanger).toBe('Ring 999.');
  });
});

/* ─────────────────────────────────── Meals ─────────────────────────────────── */

describe('meals', () => {
  const ing = (quantity: number, unit: string, name: string) => ({ quantity, unit, name });

  async function kitchen() {
    // Bea's allergy: she has agreed to share hers. A child's are never shared with Ember (ember-privacy.test.ts).
    await as(alex, 'PUT', `/api/meals/preferences/${bea.id}`, { allergies: ['peanuts'] });
    const satay = await as<Recipe>(alex, 'POST', '/api/meals/recipes', { title: 'Satay noodles', ingredients: [ing(2, 'tbsp', 'peanut butter'), ing(200, 'g', 'rice noodles')] });
    const soup = await as<Recipe>(alex, 'POST', '/api/meals/recipes', { title: 'Tomato soup', ingredients: [ing(4, '', 'tomatoes'), ing(1, '', 'onion')] });
    const pasta = await as<Recipe>(alex, 'POST', '/api/meals/recipes', { title: 'Pasta bake', ingredients: [ing(500, 'g', 'pasta'), ing(200, 'g', 'cheddar')] });
    return { satay, soup, pasta };
  }

  it('plans a week end to end: an allergy clash is left out and reported, never planned', async () => {
    await kitchen();
    const res = await ok(alex, 'plan_meals', {
      meals: [
        { date: plus(1), recipe: 'Tomato soup', cook: 'Bea' },
        { date: plus(2), recipe: 'Satay noodles', eaters: ['Alex', 'Bea'] },
        { date: plus(3), recipe: 'pasta bake' },
        { date: plus(4), title: 'Takeaway', eaters: ['Alex', 'Bea'] },
        { date: plus(5), title: 'Out at the pub', eaters: ['Alex'] },
      ],
    });
    expect(res.data.planned.map((m: { meal: string }) => m.meal)).toEqual(['Tomato soup', 'Pasta bake', 'Out at the pub']);
    expect(res.data.planned[0].cook).toBe('Bea');
    const leftOut = res.data.leftOut as { date: string; meal: string; why: string; note?: string }[];
    expect(leftOut.map((m) => m.meal)).toEqual(['Satay noodles', 'Takeaway']);
    expect(leftOut[0]).toMatchObject({ date: plus(2) });
    expect(leftOut[0].why).toContain('peanuts');
    expect(leftOut[0].why).toContain('Bea');
    // Free text cannot be checked against Bea's allergy, so it is not planned for her either — and Ember says why.
    expect(leftOut[1].why).toMatch(/can’t check it for Bea’s allergies/);
    expect(leftOut[1].note).toContain('Meals page');
    expect(res.data.tell).toContain('left out');
    expect(res.actions).toHaveLength(1);
    expect(res.actions[0].label).toContain('Planned 3 meals');

    // Nothing that clashes was written.
    const plan = await as<PlannedMeal[]>(alex, 'GET', `/api/meals/plan?from=${plus(1)}&to=${plus(6)}`);
    expect(plan.map((m) => m.title).sort()).toEqual(['Out at the pub', 'Pasta bake', 'Tomato soup']);
    expect(plan.every((m) => m.warnings.every((w) => w.kind !== 'allergy'))).toBe(true);
    expect(plan.some((m) => m.title.startsWith('Satay'))).toBe(false);

    // Changing one meal replaces it.
    const swap = await ok(alex, 'plan_meals', { meals: [{ date: plus(4), recipe: 'Pasta bake' }], replace: true });
    expect(swap.actions[0].label).toContain('Planned Pasta bake');

    // A typo fails before anything is written.
    const typo = await use(alex, 'plan_meals', { meals: [{ date: plus(5), recipe: 'Lasagne' }] });
    expect(typo.isError).toBe(true);
    expect(typo.data.error).toContain('No saved recipe matches');
  });

  it('lets the built-in planner fill a week without ever planning a clash', async () => {
    await kitchen();
    const res = await ok(alex, 'plan_meals', { weekStart: plus(7) });
    const plan = await as<PlannedMeal[]>(alex, 'GET', `/api/meals/plan?from=${plus(7)}&to=${plus(13)}`);
    expect(plan.every((m) => m.warnings.every((w) => w.kind !== 'allergy'))).toBe(true);
    expect(plan.some((m) => m.title === 'Satay noodles' && m.eaterIds.length === 0)).toBe(false);
    if (res.data.planned.length) expect(res.actions).toHaveLength(1);
  });

  it('reads the week, tonight and what to use up; takes requests; shops for the plan', async () => {
    const { soup } = await kitchen();
    await as(alex, 'PUT', '/api/meals/plan', { date: today, recipeId: soup.id });
    await as(alex, 'PUT', '/api/meals/plan', { date: plus(1), title: 'Fish fingers' });
    await as(alex, 'POST', '/api/meals/inventory', { name: 'Milk', place: 'fridge', expiresOn: plus(1) });

    const week = await ok(alex, 'get_meals', { weekStart: today });
    expect(week.data.meals.map((m: { meal: string }) => m.meal)).toEqual(['Tomato soup', 'Fish fingers']);
    const tonight = await ok(sam, 'get_meals', { view: 'today' });
    expect(tonight.data.tonight.meal).toBe('Tomato soup');
    expect(tonight.data.tomorrow).toBe('Fish fingers');
    const useUp = await ok(alex, 'get_meals', { view: 'use_it_up' });
    expect(JSON.stringify(useUp.data.needsUsing)).toContain('Milk');

    const context = await ok(alex, 'get_meal_planning_context', { weekStart: plus(7) });
    const beaEats = context.data.eaters.find((e: { name: string }) => e.name === 'Bea');
    expect(beaEats.allergies).toEqual(['peanuts']);
    expect(context.data.recipes.find((r: { recipe: string }) => r.recipe === 'Satay noodles').doesNotSuit).toEqual(['Bea']);

    const asked = await ok(sam, 'add_meal_request', { meal: 'Pizza', note: 'Friday please' });
    expect(asked.actions[0].label).toBe('Asked for Pizza');
    expect((await as<{ title: string }[]>(alex, 'GET', '/api/meals/requests')).map((r) => r.title)).toContain('Pizza');

    const preview = await ok(alex, 'add_meal_shopping', { from: today, to: plus(1), preview: true });
    expect(preview.data.added).toContain('preview');
    expect(JSON.stringify(preview.data.toBuy).toLowerCase()).toContain('tomato');
    const shop = await ok(alex, 'add_meal_shopping', { from: today, to: plus(1) });
    expect(shop.data.list).toBe('Shopping');
    expect(shop.actions[0].kind).toBe('list');
    const listId = shop.actions[0].url.split('/').pop()!;
    const list = await as<ListWithItems>(alex, 'GET', `/api/lists/${listId}`);
    const onList = list.items.map((i) => i.text.toLowerCase()).join(' | ');
    expect(onList).toContain('tomato');
    expect(onList).toContain('onion');
    // A second run adds nothing twice.
    const again = await ok(alex, 'add_meal_shopping', { from: today, to: plus(1) });
    expect(again.data.added).toEqual([]);
    expect(again.data.alreadyOnTheList.length).toBeGreaterThan(0);
  });
});

/* ─────────────────────────────────── Pets ──────────────────────────────────── */

describe('pets', () => {
  it('reads today’s care and what is coming up, and ticks things off as the person asking', async () => {
    const pet = await as<{ id: string }>(alex, 'POST', '/api/pets', { name: 'Biscuit', species: 'dog' });
    await as(alex, 'POST', `/api/pets/${pet.id}/meals`, { name: 'Breakfast', time: '07:30', food: 'Kibble', amount: '1 scoop' });
    await as(alex, 'POST', `/api/pets/${pet.id}/meals`, { name: 'Tea', time: '17:00' });
    await as(alex, 'POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', dose: '1 tablet', times: ['08:00'] });
    await as(alex, 'POST', `/api/pets/${pet.id}/appointments`, { date: plus(3), reason: 'Ear check' });
    await as(alex, 'POST', `/api/pets/${pet.id}/records`, { name: 'Booster', dateGiven: plus(-300), nextDue: plus(40) });

    const care = await ok(sam, 'get_pets');
    expect(care.data.meals.map((m: { meal: string }) => m.meal)).toEqual(['Breakfast', 'Tea']);
    expect(care.data.medicines[0].medicine).toBe('Metacam');
    expect(care.data.vetAppointments[0]).toMatchObject({ pet: 'Biscuit', date: plus(3), reason: 'Ear check' });
    expect(care.data.vaccinationsAndTreatmentsDue.map((d: { what: string }) => d.what)).toContain('Booster');

    const fed = await ok(sam, 'mark_pet_care', { what: 'fed', which: 'breakfast' });
    expect(fed.data).toMatchObject({ pet: 'Biscuit', meal: 'Breakfast', fedBy: 'Sam' });
    expect(fed.actions[0].label).toBe("Marked Biscuit's breakfast as fed");
    const twice = await ok(alex, 'mark_pet_care', { what: 'fed', which: 'Breakfast' });
    expect(twice.data.note).toContain('already ticked off by Sam');
    expect(twice.actions ?? []).toEqual([]);

    const walked = await ok(alex, 'mark_pet_care', { what: 'walked', minutes: 30, member: 'Bea' });
    expect(walked.actions[0].label).toContain('(by Bea)');

    // Medicines are not for children by default — the pets module says no, and Ember passes it on.
    const kidMeds = await use(sam, 'mark_pet_care', { what: 'medicine' });
    expect(kidMeds.isError).toBe(true);
    const meds = await ok(alex, 'mark_pet_care', { what: 'medicine' });
    expect(meds.data.medicine).toBe('Metacam');
    expect(meds.actions[0].label).toBe("Marked Biscuit's Metacam as given");
  });
});

describe('pets, when something earlier was not ticked', () => {
  const minutesAgo = (n: number) => localTime(TZ, new Date(Date.now() - n * 60_000));

  it('ticks the meal and the dose that are due now, and the card for a medicine names the dose', async () => {
    const pet = await as<{ id: string }>(alex, 'POST', '/api/pets', { name: 'Biscuit', species: 'dog' });
    const due = minutesAgo(5);
    await as(alex, 'POST', `/api/pets/${pet.id}/meals`, { name: 'Breakfast', time: minutesAgo(300) });
    await as(alex, 'POST', `/api/pets/${pet.id}/meals`, { name: 'Tea', time: due });
    await as(alex, 'POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', dose: '1 tablet', times: [minutesAgo(300), due, minutesAgo(-300)] });

    expect((await ok(alex, 'mark_pet_care', { what: 'fed' })).data.meal).toBe('Tea');
    // With nothing due, the latest one that is late.
    await as(alex, 'POST', `/api/pets/${pet.id}/meals`, { name: 'Lunch', time: minutesAgo(120) });
    expect((await ok(alex, 'mark_pet_care', { what: 'fed' })).data.meal).toBe('Lunch');

    const ctx = ctxFor(alex);
    const state = assistantState(t.app);
    const card = await proposeAction(state, ctx, null, 'mark_pet_care', { what: 'medicine', which: 'Metacam' }, () => true);
    expect(card!.summary).toContain(`The ${due} dose`);
    // As Confirm does: what the card notes apart from the input is not part of it.
    const { _basis, ...stored } = state.ember.pending(card!.id, alex.id)!.input as Record<string, unknown>;
    expect(stored.time).toBe(due);
    await ok({ ...ctx, confirmed: true }, 'mark_pet_care', stored);
    const doses = (await ok(alex, 'get_pets')).data.medicines as { time: string; state: string }[];
    expect(doses.filter((d) => d.state === 'given').map((d) => d.time)).toEqual([due]);

    const wrong = await use(ctx, 'mark_pet_care', { what: 'medicine', which: 'Metacam', time: '00:01' });
    expect(wrong.isError).toBe(true);
  });

  it('ticks the dose named on a card for the day of the card when it is confirmed after midnight', async () => {
    const pet = await as<{ id: string }>(alex, 'POST', '/api/pets', { name: 'Biscuit', species: 'dog' });
    await as(alex, 'POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', dose: '1 tablet', times: ['08:00', '22:00'] });
    await as(alex, 'POST', `/api/pets/${pet.id}/medications`, { name: 'Flea drops', schedule: 'monthly', startDate: today });
    const noon = new Date();
    try {
      vi.setSystemTime(zonedToUtc(TZ, today, '23:55'));
      const propose = (which: string) => proposeAction(assistantState(t.app), ctxFor(alex), null, 'mark_pet_care', { what: 'medicine', which }, () => true);
      const cards = [(await propose('Metacam'))!, (await propose('Flea drops'))!];
      expect(cards[0].summary).toContain('The 22:00 dose');
      vi.setSystemTime(zonedToUtc(TZ, plus(1), '00:03'));
      for (const card of cards) expect(await as(alex, 'POST', `/api/assistant/pending/${card.id}/confirm`)).toMatchObject({ ok: true });
      const given = t.app.db.prepare("SELECT date, slot_time AS time FROM pets_doses WHERE status = 'given' ORDER BY slot_time IS NULL, slot_time").all();
      expect(given).toEqual([
        { date: today, time: '22:00' },
        { date: today, time: null },
      ]);
    } finally {
      vi.setSystemTime(noon);
    }
  });

  it('keeps the day and time of a meter reading that is being corrected', async () => {
    const meter = await as<{ id: string }>(alex, 'POST', '/api/house/meters', { kind: 'electricity' });
    await as(alex, 'POST', `/api/house/meters/${meter.id}/readings`, { value: 12345, date: plus(-7), time: '09:15' });
    const fix = async (value: number, more: Record<string, unknown>) => {
      const card = await proposeAction(assistantState(t.app), ctxFor(alex), null, 'log_meter_reading', { meter: 'electricity', value, kind: 'correction', ...more }, () => true);
      expect(await as(alex, 'POST', `/api/assistant/pending/${card!.id}/confirm`)).toMatchObject({ ok: true });
      return (await as<{ id: string; latest: { value: number; date: string; time: string } }[]>(alex, 'GET', '/api/house/meters'))[0].latest;
    };
    expect(await fix(12435, {})).toMatchObject({ value: 12435, date: plus(-7), time: '09:15' });
    // The day said again changes nothing about the time.
    expect(await fix(12453, { date: plus(-7) })).toMatchObject({ value: 12453, date: plus(-7), time: '09:15' });
  });

  it('keeps the day a card was made for dates that were left out, however late it is confirmed', async () => {
    const state = assistantState(t.app);
    const then = '2026-01-31';
    const ctx = { ...ctxFor(alex), today: then };
    const stored = async (tool: string, input: Record<string, unknown>) => {
      const card = await proposeAction(state, ctx, null, tool, input, () => true);
      return state.ember.pending(card!.id, alex.id)!.input as Record<string, unknown>;
    };
    const categories = await as<{ name: string }[]>(alex, 'GET', '/api/money/categories');
    const spend = await stored('log_spending', { amount: 40, category: categories[0].name });
    expect(spend.date).toBe(then);
    expect((await ok({ ...ctxFor(alex), confirmed: true }, 'log_spending', spend)).data.date).toBe(then);

    expect(await stored('mark_home_job_done', { job: 'Gutters' })).toMatchObject({ date: then });
    expect(await stored('log_meter_reading', { meter: 'gas', value: 5 })).toMatchObject({ date: then, time: expect.stringMatching(/^\d{2}:\d{2}$/) });
    expect(await stored('update_vehicle', { done: 'mot' })).toMatchObject({ doneOn: then });
    expect(await stored('update_vehicle', { batteryPercent: 40 })).not.toHaveProperty('doneOn');
    expect(await stored('plan_meals', {})).toHaveProperty('weekStart');
    expect(await stored('plan_meals', { meals: [{ date: then, title: 'Takeaway' }] })).not.toHaveProperty('weekStart');
    expect(await stored('log_spending', { amount: 1, category: categories[0].name, date: '2026-01-02' })).toMatchObject({ date: '2026-01-02' });
  });
});

describe('a card to mark something as done', () => {
  const card = async (tool: string, input: Record<string, unknown>) => (await proposeAction(assistantState(t.app), ctxFor(alex), null, tool, input, () => true))!.id;
  const confirm = async (id: string) => as<{ ok: boolean; message: string }>(alex, 'POST', `/api/assistant/pending/${id}/confirm`);

  it('does not renew again what someone renewed while it waited', async () => {
    const made = await as<{ id: string }>(alex, 'POST', '/api/renewals', { kind: 'car-insurance', title: 'Scooter insurance', renewalDate: plus(10) });
    const dateNow = async () => (await as<{ id: string; renewalDate: string }[]>(alex, 'GET', '/api/renewals')).find((r) => r.id === made.id)!.renewalDate;
    const waiting = await card('mark_renewed', { renewal: 'scooter insurance' });
    await as(alex, 'POST', `/api/renewals/${made.id}/renewed`, {});
    const once = await dateNow();
    const late = await confirm(waiting);
    expect(late.ok).toBe(false);
    expect(late.message).toContain('may already be renewed');
    expect(await dateNow()).toBe(once);
    // A card made since then is for the new term, and goes through.
    expect((await confirm(await card('mark_renewed', { renewal: 'scooter insurance' }))).ok).toBe(true);
    expect((await dateNow()) > once).toBe(true);
  });

  it('does not mark a car’s date as done again when someone did while it waited', async () => {
    const car = await as<{ id: string }>(alex, 'POST', '/api/vehicles', { nickname: 'Runabout', make: 'Fiat', model: 'Panda', fuel: 'petrol' });
    await as(alex, 'POST', `/api/vehicles/${car.id}/dates`, { kind: 'mot', dueDate: plus(12) });
    const mot = async () => (await as<{ keyDates: { id: string; kind: string; dueDate: string }[] }>(alex, 'GET', `/api/vehicles/${car.id}`)).keyDates.find((d) => d.kind === 'mot')!;
    const waiting = await card('update_vehicle', { vehicle: 'Runabout', done: 'mot' });
    await as(alex, 'POST', `/api/vehicles/${car.id}/dates/${(await mot()).id}/done`, {});
    const once = (await mot()).dueDate;
    const late = await confirm(waiting);
    expect(late.ok).toBe(false);
    expect(late.message).toContain('may already be marked as done');
    expect((await mot()).dueDate).toBe(once);
    expect((await confirm(await card('update_vehicle', { vehicle: 'Runabout', done: 'mot' }))).ok).toBe(true);
    expect((await mot()).dueDate > once).toBe(true);
    await as(alex, 'DELETE', `/api/vehicles/${car.id}`);
  });
});

/* ─────────────────────────────────── Trips ─────────────────────────────────── */

describe('trips', () => {
  it('shows the next trip, adds packing and ideas, and keeps the money for grown-ups', async () => {
    const trip = await as<{ id: string }>(alex, 'POST', '/api/trips', {
      name: 'Algarve',
      destination: 'Albufeira',
      country: 'Portugal',
      startDate: plus(30),
      endDate: plus(37),
      status: 'booked',
      travellerIds: [alex.id, bea.id, sam.id],
    });
    await as(alex, 'PUT', `/api/trips/${trip.id}/budget`, { lines: [{ category: 'food', planned: 500 }] });
    await as(alex, 'POST', `/api/trips/${trip.id}/spends`, { amount: 142.3, category: 'food', note: 'Snacks for the flight' });

    const next = await ok(sam, 'get_trip');
    expect(next.data).toMatchObject({ trip: 'Algarve', where: 'Albufeira, Portugal', countdown: '30 sleeps to go' });
    expect(next.data.toSortOut).toContain('No packing list yet');

    const packing = await ok(sam, 'add_to_trip', { kind: 'packing', name: 'Teddy', for: 'me' });
    expect(packing.actions[0].label).toBe('Added Teddy to your packing list for Algarve');
    const idea = await ok(sam, 'add_to_trip', { trip: 'Portugal', kind: 'idea', name: 'Boat trip to the caves' });
    expect(idea.actions[0].label).toContain('Boat trip to the caves');
    const plan = await ok(alex, 'get_trip', { trip: 'algarve' });
    expect(plan.data.ideas.map((i: { idea: string }) => i.idea)).toEqual(['Boat trip to the caves']);
    expect(plan.data.packing.stillToPack).toEqual(['Teddy (Sam)']);

    const money = await ok(alex, 'get_trip_budget');
    expect(money.data.totals).toMatchObject({ budget: '£500', spent: '£142.30' });
    expect(money.data.recentSpending[0].note).toBe('Snacks for the flight');
    expect((await use(sam, 'get_trip_budget')).isError).toBe(true);
    const sneaky = await use({ ...ctxFor(sam), role: 'adult' }, 'get_trip_budget');
    expect(sneaky.isError).toBe(true);
    expect(sneaky.content).not.toContain('142.30');
  });
});

/* ───────────────────────── Occasions and gift secrecy ──────────────────────── */

describe('occasions and presents', () => {
  const SECRET = 'Lego space station';

  async function party() {
    const occasion = await as<{ id: string }>(alex, 'POST', '/api/occasions', { kind: 'custom', title: "Bea's party", date: plus(5), repeat: 'once', memberIds: [bea.id] });
    const saved = await ok(alex, 'add_gift_idea', { for: 'Bea', name: SECRET, occasion: "Bea's party", price: 89.99, shop: 'Smyths' });
    expect(saved.data.hiddenFrom).toContain('Bea');
    expect(saved.actions[0].label).toBe(`Saved a gift idea for Bea: ${SECRET}`);
    // Bea's own wishlist, with something Alex has quietly claimed.
    await as(bea, 'POST', '/api/occasions/wishlists/items', { title: 'Noise-cancelling headphones', price: 120 });
    const wishlist = await as<{ items: { id: string; title: string }[] }>(bea, 'GET', `/api/occasions/wishlists/${bea.id}`);
    const headphones = wishlist.items.find((i) => i.title === 'Noise-cancelling headphones')!;
    await t.app.inject({ method: 'POST', url: `/api/occasions/wishlists/items/${headphones.id}/claim`, headers: { cookie: alex.cookie }, payload: { occasionId: occasion.id } });
    return occasion;
  }

  it('the person a present is for learns nothing about it from any tool; another grown-up sees it', async () => {
    await party();

    // Alex (not the recipient) sees it everywhere it belongs.
    const ideas = await ok(alex, 'get_gift_ideas', { for: 'Bea' });
    const lego = ideas.data.giftIdeas.find((g: { gift: string }) => g.gift === SECRET);
    expect(lego).toMatchObject({ price: '£89.99', shop: 'Smyths', occasion: expect.stringContaining("Bea's party") });
    expect(ideas.data.theirWishlist[0].someoneIsGettingIt).toEqual(['Alex']);
    expect((await ok(alex, 'get_gift_ideas', { search: 'Lego' })).data.count).toBeGreaterThan(0);
    expect((await ok(alex, 'get_gift_ideas', { occasion: "Bea's party" })).content).toContain(SECRET);
    const alexSoon = await ok(alex, 'get_coming_up');
    expect(alexSoon.content).toMatch(/presents? still to buy for Bea/);
    const alexOccasions = await ok(alex, 'get_occasions');
    // Found by name, never by position: a built-in occasion (Christmas, say) can fall before the party.
    const partyRow = alexOccasions.data.occasions.find((o: { occasion: string }) => o.occasion === "Bea's party");
    expect(partyRow.presents.ideas).toBe(2); // the Lego, and the headphones Alex claimed from Bea's wishlist

    // Bea, asking every way she can, gets nothing about it.
    const asBea = [
      await ok(bea, 'get_gift_ideas', { for: 'me' }),
      await ok(bea, 'get_gift_ideas', { for: 'Bea' }),
      await ok(bea, 'get_gift_ideas', { occasion: "Bea's party" }),
      await ok(bea, 'get_gift_ideas', {}),
      await ok(bea, 'get_gift_ideas', { search: 'Lego' }),
      await ok(bea, 'get_gift_ideas', { search: 'space station' }),
      await ok(bea, 'get_gift_ideas', { search: 'Smyths' }),
      await ok(bea, 'get_occasions'),
      await ok(bea, 'get_coming_up'),
      await ok(bea, 'get_coming_up', { from: today, to: plus(60) }),
    ];
    for (const res of asBea) {
      // (A search result repeats the words searched for; everything else is what Homewick found.)
      const shown = JSON.stringify({ ...res.data, search: undefined });
      expect(shown).not.toContain('Lego');
      expect(shown).not.toContain('space station');
      expect(shown).not.toContain('Smyths');
      expect(shown).not.toContain('89.99');
      expect(shown).not.toContain('still to buy');
      // …and she cannot tell her headphones have been claimed.
      expect(shown).not.toContain('someoneIsGettingIt');
    }
    const own = asBea[0].data;
    expect(own.note).toContain('kept secret');
    expect(own.giftIdeas).toBeUndefined();
    expect(own.yourWishlist.map((w: { wants: string }) => w.wants)).toEqual(['Noise-cancelling headphones']);
    expect(asBea[4].data.count).toBe(0);
    // Present counts leave out anything that may be for her.
    for (const o of asBea[7].data.occasions as { presents?: { ideas: number } }[]) expect(o.presents?.ideas ?? 0).toBe(0);

    // Bea cannot add a present for herself either.
    expect((await use(bea, 'add_gift_idea', { for: 'me', name: 'Something' })).isError).toBe(true);
  });

  it('hides a present from the children when asked to; date nights are for grown-ups; everyone sees the bucket list', async () => {
    await as(alex, 'POST', '/api/occasions', { kind: 'custom', title: 'Christmas Day', date: plus(18), repeat: 'once' });
    await ok(alex, 'add_gift_idea', { for: 'Bea', name: 'Fancy pen', hideFromChildren: true, hideFrom: [] });
    expect((await ok(sam, 'get_gift_ideas', { for: 'Bea' })).content).not.toContain('Fancy pen');
    expect((await ok(alex, 'get_gift_ideas', { for: 'Bea' })).content).toContain('Fancy pen');

    await as(alex, 'POST', '/api/occasions/date-ideas', { title: 'Curry and a film', setting: 'home', roughCost: 25 });
    const dates = await ok(alex, 'get_date_night_ideas', { with: ['Bea'], days: 14 });
    expect(dates.data.for.sort()).toEqual(['Alex', 'Bea']);
    expect(dates.data.freeTimes.length).toBeGreaterThan(0);
    expect((await use(sam, 'get_date_night_ideas')).isError).toBe(true);

    await as(sam, 'POST', '/api/occasions/bucket', { title: 'See the northern lights' });
    const bucket = await ok(sam, 'get_bucket_list');
    expect(bucket.data.toDo[0]).toMatchObject({ what: 'See the northern lights', suggestedBy: 'Sam' });
  });
});

/* ───────────────────────────────── Our home ────────────────────────────────── */

describe('our home', () => {
  it('reads what needs attention, marks a job done, finds an appliance, logs a meter and does a mortgage what-if', async () => {
    await as(alex, 'POST', '/api/house/jobs', { title: 'Boiler service', nextDue: plus(10), intervalMonths: 12, typicalCost: 90 });
    await as(alex, 'POST', '/api/house/items', { name: 'Washing machine', brand: 'Bosch', model: 'Serie 6', serialNumber: 'SN-99812', room: 'Kitchen', warrantyEnds: plus(100), price: 499 });
    const meter = await as<{ id: string }>(alex, 'POST', '/api/house/meters', { kind: 'electricity' });
    await as(alex, 'POST', `/api/house/meters/${meter.id}/readings`, { date: plus(-30), value: 1000 });
    await as(alex, 'POST', '/api/house/mortgage/parts', {
      lender: 'Nationwide',
      startDate: '2026-06-01',
      originalLoan: 200_000,
      interestRate: 5,
      rateType: 'fixed',
      fixedEnds: '2028-06-01',
      followOnRate: 7.49,
      monthlyPayment: 1169.18,
      paymentDay: 1,
      termEnds: '2051-06-01',
      overpaymentAllowancePct: 10,
    });
    await as(alex, 'PUT', '/api/house/emergency/address', { address: '12 Acorn Road, Bristol BS1 1AA' });

    const summary = await ok(bea, 'get_home_summary');
    expect(summary.data.maintenance.dueOrOverdue.map((j: { job: string }) => j.job)).toContain('Boiler service');
    expect(summary.data.mortgage.lender).toBe('Nationwide');

    const done = await ok(alex, 'mark_home_job_done', { job: 'boiler', cost: 85, who: 'British Gas' });
    expect(done.data.cost).toBe('£85');
    expect(done.data.nextDue > plus(300)).toBe(true);
    expect(done.actions[0].label).toContain('Marked Boiler service as done');

    const found = await ok(alex, 'find_home_item', { search: 'washing machine' });
    expect(found.data.items[0]).toMatchObject({ item: 'Washing machine', brand: 'Bosch', serialNumber: 'SN-99812', price: '£499' });
    expect(found.data.items[0].warranty.ends).toBe(plus(100));
    expect((await ok(alex, 'find_home_item', { search: 'piano' })).data.found).toBe(0);

    const reading = await ok(alex, 'log_meter_reading', { meter: 'electricity', value: 1300 });
    expect(reading.data.reading).toBe('1300 kWh');
    expect(reading.data.usedSinceLastReading).toContain('300');
    expect(reading.actions[0].label).toContain('1300');
    // Said twice: saved once. Lower than before: refused until the person says the meter was changed.
    expect((await ok(alex, 'log_meter_reading', { meter: 'electricity', value: 1300 })).data.alreadySaved).toBe(true);
    const lower = await use(alex, 'log_meter_reading', { meter: 'electricity', value: 12 });
    expect(lower.isError).toBe(true);
    expect(lower.data.error).toContain('lower than the reading before it');
    expect((await ok(alex, 'log_meter_reading', { meter: 'electricity', value: 12, kind: 'meter-change', newSerial: 'NEW-1' })).data.meterChanged).toContain('new meter');

    const mortgage = await ok(alex, 'get_mortgage', { newRate: 4.5, extraMonthly: 100 });
    expect(mortgage.data.mortgages[0]).toMatchObject({ lender: 'Nationwide', rate: '5% fixed', lendersBalance: '£200,000', lendersBalanceAsOf: '2026-06-01' });
    expect(mortgage.data.mortgages[0].homewickEstimate).toMatch(/^£1\d\d,\d{3}/);
    expect(mortgage.data.mortgages[0].estimateNote).toContain("not the lender's figure");
    expect(mortgage.data.whatIf.caveat).toContain('Rough estimates');
    expect(mortgage.data.whatIf.payingExtra.interestSaved).toMatch(/^£/);

    const emergency = await ok(sam, 'get_emergency_info');
    // The address itself stays in Homewick: Ember points at the page, and the reply links to it.
    expect(emergency.content).not.toContain('Acorn Road');
    expect(emergency.content).not.toContain('BS1 1AA');
    expect(emergency.data.address).toContain('In an emergency page');
    expect(emergency.actions).toEqual([{ kind: 'link', label: 'Open In an emergency', url: '/house/emergency' }]);
    expect(emergency.data.numbers.some((n: { number: string }) => n.number === '999')).toBe(true);
  });
});

/* ─────────────────────────────────── Money ─────────────────────────────────── */

describe('money', () => {
  it('reads the month, what is due, the budget, the forecast and goals; logs spending and says exactly what it logged', async () => {
    await as(alex, 'POST', '/api/money/incomes', { label: 'Salary', amount: 2600, memberId: alex.id, payDay: 28 });
    await as(alex, 'POST', '/api/money/payments', { name: 'Council tax', amount: 180 });
    await as(alex, 'POST', '/api/money/goals', { name: 'Holiday fund', target: 2000, startingAmount: 500 });
    const categories = await as<{ id: string; name: string }[]>(alex, 'GET', '/api/money/categories');
    expect(categories.length).toBeGreaterThan(0);
    const category = categories[0];

    const summary = await ok(alex, 'get_money');
    expect(summary.data.moneyIn).toBe('£2,600');
    expect((await ok(alex, 'get_money', { view: 'due_soon', days: 40 })).data.total).toMatch(/^£/);
    expect((await ok(alex, 'get_money', { view: 'budget' })).data.month).toBe(today.slice(0, 7));
    expect((await ok(alex, 'get_money', { view: 'forecast' })).data.months).toHaveLength(12);
    const goals = await ok(alex, 'get_money', { view: 'goals' });
    expect(goals.data.goals[0]).toMatchObject({ goal: 'Holiday fund', target: '£2,000', saved: '£500' });
    expect((await use(alex, 'get_money', { view: 'budget', month: 'December' })).isError).toBe(true);

    const spent = await ok(bea, 'log_spending', { amount: 23.4, category: category.name, note: 'Big shop' });
    expect(spent.data).toMatchObject({ logged: '£23.40', category: category.name, date: today });
    expect(spent.actions[0].label).toBe(`Logged £23.40 spent on ${category.name}`);
    const spends = await as<{ amount: number; note: string; memberId: string | null }[]>(alex, 'GET', '/api/money/spends');
    expect(spends.find((s) => s.note === 'Big shop')).toMatchObject({ amount: 23.4 });

    const unknown = await use(alex, 'log_spending', { amount: 5, category: 'Yachts' });
    expect(unknown.isError).toBe(true);
    expect(unknown.data.error).toContain('No budget category matches');
  });
});

/* ───────────────────────────────── Vehicles ────────────────────────────────── */

describe('vehicles', () => {
  it('reads the cars, tries a charge what-if without saving, and records battery, mileage and an MOT', async () => {
    const car = await as<{ id: string }>(alex, 'POST', '/api/vehicles', { nickname: 'Polestar', registration: 'AB12 CDE', make: 'Polestar', model: '2', year: 2023, fuel: 'electric', batteryKwh: 75 });
    await as(alex, 'POST', `/api/vehicles/${car.id}/dates`, { kind: 'mot', dueDate: plus(20) });

    const cars = await ok(bea, 'get_vehicles');
    expect(cars.data.vehicles[0]).toMatchObject({ name: 'Polestar', fuel: 'electric' });
    expect(cars.data.vehicles[0].nextDates[0]).toMatchObject({ what: 'MOT', date: plus(20) });

    const whatIf = await ok(bea, 'get_vehicles', { chargeFrom: 30, chargeTo: 80, readyBy: '07:00' });
    expect(whatIf.data.whatIf.saved).toContain('Nothing was changed');
    expect(whatIf.data.whatIf.to).toBe('80%');

    const updated = await ok(alex, 'update_vehicle', { vehicle: 'ab12', batteryPercent: 40, charging: 'plugged-in', miles: 12_345, done: 'mot', cost: 54.85 });
    expect(updated.data.recorded.battery.percent).toBe(40);
    expect(updated.data.recorded.mileage.miles).toBe(12_345);
    expect(updated.data.recorded.done).toMatchObject({ what: 'MOT', cost: '£54.85' });
    expect(updated.data.recorded.done.nextDue > plus(300)).toBe(true);
    expect(updated.actions.map((a) => a.label)).toEqual([`Set Polestar's battery to 40%`, 'Logged 12,345 miles for Polestar', expect.stringContaining("Marked Polestar's MOT as done")]);

    const noTax = await use(alex, 'update_vehicle', { done: 'tax' });
    expect(noTax.isError).toBe(true);
    expect(noTax.data.error).toContain('no road tax date');
  });
});

/* ──────────────────────────────── Smart home ───────────────────────────────── */

describe('smart home', () => {
  const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.super-secret-long-lived-token.c2lnbmF0dXJl';

  async function connect() {
    const ha = await startFakeHomeAssistant({ token: TOKEN });
    const rt = smarthomeRuntime(t.app);
    rt.seams.pollMs = 120;
    rt.seams.backoffMs = [80];
    rt.seams.publishMs = 150;
    rt.seams.registryGraceMs = 400;
    const res = await t.app.inject({ method: 'PUT', url: '/api/smarthome/connection', headers: { cookie: alex.cookie }, payload: { url: ha.url, token: TOKEN } });
    expect(res.statusCode, res.body).toBe(200);
    await as(alex, 'POST', '/api/smarthome/setup/done');
    // Scenes are left out until an admin includes them.
    const setup = await as<{ rooms: { things: { id: string; name: string }[] }[]; unassigned: { id: string; name: string }[] }>(alex, 'GET', '/api/smarthome/setup');
    const movie = [...setup.rooms.flatMap((r) => r.things), ...setup.unassigned].find((x) => x.name === 'Movie night')!;
    await as(alex, 'PATCH', `/api/smarthome/things/${movie.id}`, { included: true });
    return ha;
  }

  it('reads the house and switches lights, scenes and heating by the names the family sees', async () => {
    const ha = await connect();
    try {
      const view = await ok(alex, 'get_smart_home');
      expect(view.data.available).toBe(true);
      expect(view.data.lights.map((l: { name: string }) => l.name)).toContain('Hallway light');
      expect(view.data.scenes).toContain('Movie night');
      expect(view.content).not.toMatch(/\b(light|switch|climate|scene|script|sensor)\.[a-z0-9_]+/);

      ha.calls.length = 0;
      const on = await ok(alex, 'control_lights', { light: 'Hallway light', brightness: 40 });
      expect(on.data.changed).toEqual(['Hallway light: on at 40%']);
      expect(on.actions[0].label).toBe('Set Hallway light to 40%');
      expect(ha.calls.at(-1)).toMatchObject({ domain: 'light', service: 'turn_on', data: { entity_id: 'light.hallway', brightness_pct: 40 } });

      const off = await ok(alex, 'control_lights', { room: 'Kitchen', allOff: true });
      expect(off.data.where).toBe('in Kitchen');
      expect(off.data.lightsTurnedOff).toBeGreaterThan(0);

      // Never a guess, never a Home Assistant identifier.
      const raw = await use(alex, 'control_lights', { light: 'light.hallway', on: true });
      expect(raw.isError).toBe(true);
      expect(raw.data.error).toContain('not a Home Assistant identifier');
      const vague = await use(alex, 'control_lights', { light: 'light', on: true });
      expect(vague.isError).toBe(true);
      const none = await use(alex, 'control_lights', { on: true });
      expect(none.isError).toBe(true);

      const scene = await ok(alex, 'run_scene', { scene: 'Movie night' });
      expect(scene.actions[0].label).toBe('Ran Movie night');
      expect(ha.calls.at(-1)).toMatchObject({ domain: 'scene', service: 'turn_on', data: { entity_id: 'scene.movie_night' } });

      const heat = await ok(bea, 'set_heating', { zone: 'Living room', target: 21 });
      expect(heat.data.changed).toEqual(['Living room heating: target 21°C']);
      expect(ha.calls.at(-1)).toMatchObject({ domain: 'climate', service: 'set_temperature', data: { entity_id: 'climate.living_room', temperature: 21 } });
      const water = await ok(bea, 'set_heating', { hotWater: false });
      expect(water.actions[0].label).toBe('Turned hot water off');
      const tooHot = await use(bea, 'set_heating', { zone: 'Living room', target: 99 });
      expect(tooHot.isError).toBe(true);
    } finally {
      await ha.stop();
    }
  });

  it('does not call the house closed while a sensor has no signal', async () => {
    const ha = await connect();
    try {
      for (const id of ['binary_sensor.kitchen_window', 'binary_sensor.back_door']) ha.set(id, id.endsWith('door') ? 'unavailable' : 'off');
      await vi.waitFor(async () => {
        const view = await ok(alex, 'get_smart_home');
        expect(view.data.open).toEqual([]);
        expect(view.data.noSignal).toEqual(['Back door']);
        expect(view.data.doorsAndWindows).toBeUndefined();
      }, { timeout: 5000 });
    } finally {
      await ha.stop();
    }
  });

  it('follows the household’s setting for what children may control', async () => {
    const ha = await connect();
    try {
      // A child's allow-list starts empty: until a grown-up chooses something for Sam, not even a lamp.
      ha.calls.length = 0;
      const before = await use(sam, 'control_lights', { light: 'Reading lamp', on: true });
      expect(before.isError).toBe(true);
      expect((await use(sam, 'run_scene', { scene: 'Movie night' })).isError).toBe(true);
      expect(ha.calls).toEqual([]);
      // Children only ever control what a grown-up chose for them: give Sam the lamp, the living-room heating and a scene.
      const access = await as<{ choices: { id: string; name: string }[] }>(alex, 'GET', '/api/smarthome/access');
      const pick = access.choices.filter((c) => ['Reading lamp', 'Living room', 'Movie night'].includes(c.name)).map((c) => c.id);
      await as(alex, 'PUT', `/api/smarthome/access/members/${sam.id}`, { thingIds: pick });
      // The household default for children is lights only: the lamp they were given, not the heating.
      expect((await ok(sam, 'control_lights', { light: 'Reading lamp', on: true })).isError).toBe(false);
      const heat = await use(sam, 'set_heating', { zone: 'Living room', target: 25 });
      expect(heat.isError).toBe(true);
      expect(heat.data.error).toContain('Not allowed');
      const sneakyHeat = await use({ ...ctxFor(sam), role: 'adult' }, 'set_heating', { zone: 'Living room', target: 25 });
      expect(sneakyHeat.isError).toBe(true);

      await as(alex, 'PUT', '/api/smarthome/setup/permissions', { children: 'lights_heating', display: 'view' });
      expect((await use(sam, 'set_heating', { zone: 'Living room', target: 20 })).isError).toBe(false);

      await as(alex, 'PUT', '/api/smarthome/setup/permissions', { children: 'none', display: 'view' });
      ha.calls.length = 0;
      const lights = await use(sam, 'control_lights', { light: 'Reading lamp', on: false });
      expect(lights.isError).toBe(true);
      expect((await use(sam, 'control_lights', { allOff: true })).isError).toBe(true);
      expect((await use(sam, 'run_scene', { scene: 'Movie night' })).isError).toBe(true);
      expect(ha.calls).toEqual([]);
      const seen = (await as<SmartHomeView>(sam, 'GET', '/api/smarthome')).can;
      expect(seen.lights).toBe(false);
    } finally {
      await ha.stop();
    }
  });

  it('says so plainly when the smart home is not set up', async () => {
    const view = await ok(alex, 'get_smart_home');
    expect(view.data).toMatchObject({ available: false });
    const lights = await use(alex, 'control_lights', { light: 'Hallway light', on: true });
    expect(lights.isError).toBe(true);
    expect(lights.data.error).toContain('not set up');
  });
});

describe('moving house', () => {
  it('reads the moving plan and the quotes through the same routes, for grown-ups only', async () => {
    expect((await ok(alex, 'get_moving_plan')).data).toMatchObject({ moving: false });
    const move = await as<{ id: string }>(alex, 'POST', '/api/house/moving', { kind: 'buying', offerDate: plus(-20), movingDay: plus(40) });
    const job = await as<{ id: string }>(alex, 'POST', '/api/house/projects', { name: 'Removals', jobKind: 'removals', moveId: move.id });
    await as(alex, 'POST', `/api/house/projects/${job.id}/quotes`, { from: 'Two Vans', amount: 1200 });
    await as(alex, 'POST', `/api/house/projects/${job.id}/quotes`, { from: 'Larkmoor Removals', amount: 1450 });
    const plan = (await ok(bea, 'get_moving_plan')).data;
    expect(plan).toMatchObject({ moving: true, kind: 'buying', movingDay: { date: plus(40) } });
    expect(plan.late.map((s: { step: string }) => s.step)).toContain('Choose a solicitor or conveyancer');
    expect(plan.quotes).toEqual([{ job: 'Removals', quotes: 2, comparedOn: 'total price', cheapest: { from: 'Two Vans', total: '£1,200' }, chosen: 'not chosen yet' }]);
    expect(names(ctxFor(sam))).not.toContain('get_moving_plan');
    expect((await use(sam, 'get_moving_plan')).isError).toBe(true);
  });
});

/* ───────────────────────────── Whole household ─────────────────────────────── */

describe('coming up', () => {
  it('lists dated things from every area, in plain words, for the person asking', async () => {
    const pet = await as<{ id: string }>(alex, 'POST', '/api/pets', { name: 'Biscuit', species: 'dog' });
    await as(alex, 'POST', `/api/pets/${pet.id}/appointments`, { date: plus(2), reason: 'Jabs' });
    await as(alex, 'POST', '/api/occasions', { kind: 'custom', title: 'School play', date: plus(4), repeat: 'once' });
    const soon = await ok(sam, 'get_coming_up');
    expect(soon.data.from).toBe(today);
    expect(soon.data.to).toBe(plus(14));
    const areas = soon.data.items.map((i: { area: string }) => i.area);
    expect(areas).toContain('Pets');
    expect(areas).toContain('Occasions and gifts');
    expect(soon.data.items.find((i: { what: string }) => i.what === 'School play')).toMatchObject({ date: plus(4) });
    expect(JSON.stringify(soon.data)).not.toMatch(/"(id|memberIds|url)"/);
    expect((await use(sam, 'get_coming_up', { from: plus(3), to: plus(1) })).isError).toBe(true);
  });
});

/* Runs last (tests in a file run in order): every household tool has worked at least once above. */
describe('Ember’s switches for an area', () => {
  /** Bea's context as the chat route builds it, with Ember's switches as given. */
  const asBea = (money: boolean, groups: EmberToolGroup[] | null = null, more: { smarthome?: boolean; disabled?: string[] } = {}): ToolContext => {
    const config = assistantState(t.app).ember.config();
    return { ...ctxFor(bea), policy: { child: false, groups, config: { ...config, tools: { ...config.tools, money, ...more } } } };
  };

  it('leave that area’s lines out of what is coming up', async () => {
    await as(alex, 'POST', '/api/money/payments', { name: 'Window cleaner plan', amount: 180, frequency: 'yearly', nextDate: plus(5) });
    expect((await ok(asBea(true), 'get_coming_up', { to: plus(30) })).content).toContain('Window cleaner plan');
    await as(alex, 'POST', '/api/vehicles', { nickname: 'Polestar', make: 'Polestar', model: '2', fuel: 'electric' });
    // A car insurance bill both Money and Renewals have: one line, which must not go when Money is switched off.
    const bill = (module: string, title: string, date: string) => ({
      id: title, module, date, endDate: null, time: null, title, detail: null, icon: '', url: '/', memberIds: [], adultOnly: true, hiddenFrom: [], remindDaysBefore: [], notifyKind: 'renewal' as const, subject: module === 'vehicles' ? null : 'car-insurance',
    });
    t.app.registry.agenda('renewals', () => [bill('renewals', 'Car insurance renews', plus(7))]);
    t.app.registry.agenda('money', () => [bill('money', 'Window cleaner plan: £180', plus(5)), bill('money', 'Car cover: £400', plus(7))]);
    t.app.registry.agenda('vehicles', () => [bill('vehicles', 'Polestar: MOT due', plus(6))]);

    const open = (await ok(asBea(true), 'get_coming_up', { to: plus(30) })).content;
    for (const words of ['Window cleaner plan', 'Polestar']) expect(open).toContain(words);
    const noMoney = (await ok(asBea(false), 'get_coming_up', { to: plus(30) })).content;
    for (const words of ['Window cleaner plan', 'Car cover', '£', '"Money"']) expect(noMoney).not.toContain(words);
    for (const words of ['Polestar', 'Car insurance renews']) expect(noMoney).toContain(words);
    const calendarOnly = (await ok(asBea(true, ['calendar']), 'get_coming_up', { to: plus(30) })).data;
    expect(calendarOnly.items).toEqual([]);
  });

  it('leave calendar titles out of other areas’ answers when the calendar is off for someone', async () => {
    await as(alex, 'POST', '/api/events', { title: 'Choir practice', start: `${plus(1)}T18:00:00.000Z`, end: `${plus(1)}T20:00:00.000Z`, allDay: false });
    await as(alex, 'POST', '/api/events', { title: 'Village fete', start: plus(2), end: plus(2), allDay: true });
    const tools = [
      ['get_meal_planning_context', { weekStart: plus(1) }, 'Choir practice'],
      ['get_date_night_ideas', { days: 14 }, 'Village fete'],
    ] as const;
    for (const [name, input, title] of tools) {
      expect((await ok(asBea(false), name, input)).content, name).toContain(title);
      expect((await ok(asBea(false, ['meals', 'occasions']), name, input)).content, name).not.toContain(title);
      // Reading the calendar switched off for Ember as a whole counts too.
      expect((await ok(asBea(false, null, { disabled: ['get_events'] }), name, input)).content, name).not.toContain(title);
    }
  });

  it('add nothing to a list for someone whose Lists are switched off', async () => {
    const day = plus(25);
    await as(alex, 'POST', '/api/meals/recipes', { title: 'Leek soup', ingredients: [{ quantity: 2, unit: '', name: 'leeks' }] });
    await ok(alex, 'plan_meals', { meals: [{ date: day, recipe: 'Leek soup' }] });
    const onLists = async () => {
      const lists = await as<{ id: string }[]>(alex, 'GET', '/api/lists');
      return JSON.stringify(await Promise.all(lists.map((l) => as(alex, 'GET', `/api/lists/${l.id}`))));
    };
    const closed = await ok(asBea(false, ['meals']), 'add_meal_shopping', { from: day, to: day });
    expect(closed.data).toMatchObject({ ok: false, added: 'nothing' });
    expect(closed.content.toLowerCase()).toContain('leeks');
    expect(closed.data.list).toBeUndefined();
    expect((await onLists()).toLowerCase()).not.toContain('leeks');
    await ok(asBea(false, ['meals', 'lists']), 'add_meal_shopping', { from: day, to: day });
    expect((await onLists()).toLowerCase()).toContain('leeks');
  });

  it('give Ember nearby listings for a date night only where it may look for events and the listings’ terms allow it', async () => {
    const before = t.app.services.discover;
    t.app.services.discover = {
      nearbyEvents: async () =>
        Array.from({ length: 14 }, (_, i) => ({ id: `e${i}`, title: 'Jazz night', category: 'music', venue: 'The Hall', date: plus(i), start: `${plus(i)}T19:30:00.000Z`, url: 'https://example.org/jazz', priceFrom: null })) as never,
      deals: async () => [],
    };
    const terms = vi.spyOn(t.app.providers, 'sourceAllowsAi');
    const seen = async (ctx: ToolContext) => (await ok(ctx, 'get_date_night_ideas', { days: 14 })).content;
    try {
      // As the app ships, the listings' terms do not allow it.
      expect(await seen(asBea(false))).not.toContain('Jazz night');
      terms.mockReturnValue(true);
      expect(await seen(asBea(false))).toContain('Jazz night');
      expect(await seen(asBea(false, ['occasions', 'calendar']))).not.toContain('Jazz night');
      expect(await seen(asBea(false, null, { disabled: ['find_nearby_events'] }))).not.toContain('Jazz night');
    } finally {
      terms.mockRestore();
      t.app.services.discover = before;
    }
  });

  it('keep the planner’s reasons that name an evening’s event to when the calendar is on', async () => {
    const ing = (name: string) => ({ quantity: 1, unit: '', name });
    await as(alex, 'POST', '/api/meals/recipes', { title: 'Beans on toast', tags: ['quick'], ingredients: [ing('tin of beans'), ing('loaf')] });
    const day = plus(8);
    await as(alex, 'POST', '/api/events', { title: 'Choir practice', start: `${day}T18:00:00.000Z`, end: `${day}T20:00:00.000Z`, allDay: false });
    const plan = async (disabled: string[]) => (await ok({ ...asBea(false, null, { disabled }), confirmed: true }, 'plan_meals', { weekStart: day, replace: true })).content;
    expect(await plan([])).toContain('Choir practice');
    expect(await plan(['get_events'])).not.toContain('Choir practice');
  });

  /** A mortgage whose fixed rate ends soon. */
  const mortgage = () =>
    as(alex, 'POST', '/api/house/mortgage/parts', {
      lender: 'Elm Building Society',
      startDate: plus(-500),
      originalLoan: 200_000,
      interestRate: 5,
      rateType: 'fixed',
      fixedEnds: plus(20),
      followOnRate: 7.49,
      monthlyPayment: 1169.18,
      paymentDay: 1,
      termEnds: plus(9000),
    });

  it('name no Money payee or mortgage lender in the moving plan while Money is off', async () => {
    const move = await as<{ id: string }>(alex, 'POST', '/api/house/moving', { kind: 'buying', offerDate: plus(-20), movingDay: plus(40) });
    expect(move.id).toBeTruthy();
    await as(alex, 'POST', '/api/money/payments', { name: 'Larkmoor Gym', amount: 30, frequency: 'monthly', nextDate: plus(5) });
    await as(alex, 'POST', '/api/renewals', { title: 'Broadband', kind: 'broadband', provider: 'Acorn Fibre', renewalDate: plus(25), repeatMonths: 12 });
    await mortgage();

    const open = (await ok(asBea(true), 'get_moving_plan')).data.stillToTellAboutTheAddress;
    expect(open).toEqual(expect.arrayContaining(['Larkmoor Gym', 'Acorn Fibre', 'Elm Building Society']));
    const noMoney = (await ok(asBea(false), 'get_moving_plan')).data.stillToTellAboutTheAddress;
    expect(noMoney).toContain('Acorn Fibre');
    expect(noMoney).not.toContain('Larkmoor Gym');
    expect(noMoney).not.toContain('Elm Building Society');
    const homeOnly = (await ok(asBea(true, ['home']), 'get_moving_plan')).data.stillToTellAboutTheAddress;
    for (const name of ['Larkmoor Gym', 'Acorn Fibre', 'Elm Building Society']) expect(homeOnly).not.toContain(name);
  });

  it('give no mortgage lines from the home tools while Money is off', async () => {
    await mortgage();
    for (const [name, input] of [['get_home_summary', {}], ['get_coming_up', { to: plus(30) }]] as const) {
      const told = (await ok(asBea(true), name, input)).content;
      for (const words of ['Mortgage fixed rate', 'Elm Building Society']) expect(told, name).toContain(words);
      const kept = (await ok(asBea(false), name, input)).content;
      for (const words of ['Mortgage fixed rate', 'Elm Building Society', '1,169', '£200']) expect(kept, name).not.toContain(words);
    }
    expect((await ok(asBea(false), 'get_home_summary')).data.mortgage).toContain('Money is switched off');
  });

  it('send nothing read from the car’s Home Assistant sensors while the smart home is off', async () => {
    const car = await as<{ id: string }>(alex, 'POST', '/api/vehicles', { nickname: 'Polestar', make: 'Polestar', model: '2', fuel: 'electric', batteryKwh: 75 });
    const sensors = { battery: 'sensor.polestar_battery', charging: 'sensor.polestar_plug', range: 'sensor.polestar_range' };
    await as(alex, 'PATCH', `/api/vehicles/${car.id}`, { sensors });
    await as(alex, 'PUT', '/api/vehicles/charging/setup', { standardRate: 25 });
    const readings: Record<string, string> = { 'sensor.polestar_battery': '37', 'sensor.polestar_plug': 'charging', 'sensor.polestar_range': '123' };
    t.app.services.smarthome = { connected: () => true, state: (id) => (readings[id] ? { state: readings[id], attributes: {}, lastChanged: null } : null) };
    const off = () => asBea(false);
    const on = () => asBea(false, null, { smarthome: true });

    const live = (await ok(on(), 'get_vehicles')).data.vehicles[0];
    expect(live.battery).toMatchObject({ percent: 37, rangeMiles: 123, charging: 'charging', from: 'the car, live' });
    expect(live.chargingTonight.headline).toContain('Charging now');

    const kept = await ok(off(), 'get_vehicles');
    expect(kept.data.vehicles[0]).not.toHaveProperty('battery');
    expect(kept.data.vehicles[0]).not.toHaveProperty('chargingTonight');
    expect(kept.data.vehicles[0].liveReadings).toContain('Smart home is switched off');
    for (const words of ['37', '123', 'Charging now']) expect(kept.content).not.toContain(words);
    // A what-if needs the level from the person, and then says nothing about the plug.
    expect((await ok(off(), 'get_vehicles', { chargeTo: 90 })).data.whatIf).toHaveProperty('needs');
    const whatIf = await ok(off(), 'get_vehicles', { chargeFrom: 50, chargeTo: 90 });
    expect(whatIf.data.whatIf).toMatchObject({ from: '50%', to: '90%' });
    for (const words of ['123', 'Charging now', 'Plugged in']) expect(whatIf.content).not.toContain(words);
    const typed = await ok({ ...off(), confirmed: true }, 'update_vehicle', { batteryPercent: 45 });
    expect(typed.data.recorded).toEqual({ battery: { percent: 45 } });

    // A level typed in still goes, without the plug and range the car reports.
    delete readings['sensor.polestar_battery'];
    const manual = (await ok(off(), 'get_vehicles')).data.vehicles[0];
    expect(manual.battery).toMatchObject({ percent: 45, charging: 'unknown', from: 'typed in by hand' });
    expect(manual.battery.rangeMiles).not.toBe(123);
    expect(manual.chargingTonight.from).toBe('45%');
    expect(manual.chargingTonight).not.toHaveProperty('headline');
  });

  it('list birthdays from today on', async () => {
    await as(alex, 'PATCH', `/api/members/${bea.id}`, { birthday: '1987-06-15' });
    for (const name of ['get_coming_up', 'get_events']) {
      const past = await ok(asBea(false), name, { from: '1987-01-01', to: '1987-12-31' });
      expect(past.content, name).not.toContain('birthday');
      const ahead = await ok(asBea(false), name, { from: today, to: plus(380) });
      expect(ahead.content, name).toContain("Bea's birthday");
    }
    // Birthdays cannot be changed here.
    const { events } = (await ok(asBea(false), 'get_events', { from: today, to: plus(380) })).data;
    const { id } = events.find((e: { title: string }) => e.title.includes("Bea's birthday"));
    const change = await use({ ...asBea(false), confirmed: true }, 'update_event', { eventId: id, end: '1980-01-01' });
    expect(change.data.error).toBe('Birthdays come from the family list and cannot be changed here.');
  });

  it('give what is coming up without flight booking references', async () => {
    const trip = await as<{ id: string }>(alex, 'POST', '/api/trips', { name: 'Algarve', startDate: plus(10), endDate: plus(17), status: 'booked', travellerIds: [alex.id] });
    await as(alex, 'POST', `/api/trips/${trip.id}/bookings`, { type: 'flight', title: 'Flight to Faro', reference: 'QX7PLM', flightNumber: 'ZZ123', startDate: plus(10), startTime: '10:00', checkInOpensHours: 48 });
    const soon = await ok(asBea(false), 'get_coming_up', { to: plus(20) });
    expect(soon.content).toContain('Online check-in opens');
    expect(soon.content).toContain('ZZ123');
    expect(soon.content).not.toContain('QX7PLM');
  });
});

describe('coverage', () => {
  it('has made at least one working call to every household tool', () => {
    expect(HOUSEHOLD_TOOLS.map((tool) => tool.name).filter((name) => !worked.has(name))).toEqual([]);
  });
});
