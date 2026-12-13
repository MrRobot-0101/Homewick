/**
 * The shopping day: which meals one shop covers, the setting itself, and putting the shopping on a list
 * without adding anything twice.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { List, ListItem, ListWithItems, MealSettings, Recipe, ShoppingAddResult, ShoppingPlan } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { shopWindow } from './shopping.js';
import { mealsState } from './state.js';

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

let t: TestApp;
const setClock = (iso: string) => {
  mealsState(t.app).now = () => new Date(iso);
};

beforeEach(async () => {
  t = await createTestApp();
  // Wednesday 9 December 2026, 10:00 in London.
  setClock('2026-12-09T10:00:00.000Z');
});
afterEach(async () => {
  await t.close();
});

const SUN = 0;
const WED = 3;
const SAT = 6;

/* ──────────────────────────────── Which meals a shop covers ─────────────────────────────── */

describe('the shop on the shopping day', () => {
  it('starts on the next shopping day (today when today is the day) and runs to the day before the one after, for every weekday', () => {
    // Wednesday 9 December 2026.
    const today = '2026-12-09';
    const expected: Record<number, string> = {
      0: '2026-12-13', // Sunday
      1: '2026-12-14', // Monday
      2: '2026-12-15', // Tuesday
      3: '2026-12-09', // Wednesday: today
      4: '2026-12-10', // Thursday
      5: '2026-12-11', // Friday
      6: '2026-12-12', // Saturday
    };
    for (let d = 0; d <= 6; d++) {
      const from = expected[d];
      const shop = shopWindow(today, d, 'this');
      expect(shop.from, `day ${d}`).toBe(from);
      expect(shop.trip).toEqual({ which: 'this', day: from, isToday: d === WED });
      // Seven days: up to the day before the following shop.
      const to = new Date(`${from}T00:00:00Z`);
      to.setUTCDate(to.getUTCDate() + 6);
      expect(shop.to, `day ${d}`).toBe(to.toISOString().slice(0, 10));
      expect(new Date(`${shop.to}T00:00:00Z`).getUTCDay(), 'ends the day before the shopping day').toBe((d + 6) % 7);

      // The following shop starts where this one ends.
      const next = shopWindow(today, d, 'next');
      const after = new Date(`${shop.to}T00:00:00Z`);
      after.setUTCDate(after.getUTCDate() + 1);
      expect(next.from).toBe(after.toISOString().slice(0, 10));
      expect(next.trip).toEqual({ which: 'next', day: next.from, isToday: false });
    }
  });

  it('crosses month and year ends, and leap days', () => {
    // Tuesday 29 December 2026, shopping on Saturdays.
    expect(shopWindow('2026-12-29', SAT, 'this')).toMatchObject({ from: '2027-01-02', to: '2027-01-08' });
    expect(shopWindow('2026-12-29', SAT, 'next')).toMatchObject({ from: '2027-01-09', to: '2027-01-15' });
    // Saturday 26 December 2026 is a shopping day: this shop runs into the new year.
    expect(shopWindow('2026-12-26', SAT, 'this')).toMatchObject({ from: '2026-12-26', to: '2027-01-01', trip: { isToday: true } });
    // Thursday 31 December 2026, shopping on Fridays: the next shop is New Year's Day.
    expect(shopWindow('2026-12-31', 5, 'this')).toMatchObject({ from: '2027-01-01', to: '2027-01-07' });
    // End of a 30-day month.
    expect(shopWindow('2026-11-28', 1, 'this')).toMatchObject({ from: '2026-11-30', to: '2026-12-06' });
    // February in a leap year: Saturday 26 February 2028 → Friday 3 March, through the 29th.
    expect(shopWindow('2028-02-24', SAT, 'this')).toMatchObject({ from: '2028-02-26', to: '2028-03-03' });
    // And in an ordinary year: Saturday 27 February 2027 → Friday 5 March.
    expect(shopWindow('2027-02-24', SAT, 'this')).toMatchObject({ from: '2027-02-27', to: '2027-03-05' });
  });

  it('is the same seven days in the weeks the clocks change, and uses the household’s own date late at night', async () => {
    await t.api('PUT', '/api/meals/settings', { shoppingDay: SUN });
    // 00:30 on Sunday 25 October 2026 in London (still summer time: 23:30 UTC on the Saturday). The clocks go back at 02:00.
    setClock('2026-10-24T23:30:00.000Z');
    let s = (await t.api<ShoppingPlan>('GET', '/api/meals/shopping?shop=this')).body;
    expect(s).toMatchObject({ from: '2026-10-25', to: '2026-10-31', shop: { which: 'this', day: '2026-10-25', isToday: true } });
    s = (await t.api<ShoppingPlan>('GET', '/api/meals/shopping?shop=next')).body;
    expect(s).toMatchObject({ from: '2026-11-01', to: '2026-11-07' });

    // Spring: the clocks go forward at 01:00 on Sunday 28 March 2027. 23:30 on Saturday 27 March is still Saturday.
    await t.api('PUT', '/api/meals/settings', { shoppingDay: SAT });
    setClock('2027-03-27T23:30:00.000Z');
    s = (await t.api<ShoppingPlan>('GET', '/api/meals/shopping?shop=this')).body;
    expect(s).toMatchObject({ from: '2027-03-27', to: '2027-04-02', shop: { isToday: true } });
    // Half an hour later it is Sunday in London (00:30 GMT, before the change), so the next shop is a week away.
    setClock('2027-03-28T00:30:00.000Z');
    s = (await t.api<ShoppingPlan>('GET', '/api/meals/shopping?shop=this')).body;
    expect(s).toMatchObject({ from: '2027-04-03', to: '2027-04-09', shop: { isToday: false } });
    // The pure calculation agrees, with no clock involved.
    expect(shopWindow('2026-10-25', SUN, 'this')).toMatchObject({ from: '2026-10-25', to: '2026-10-31' });
    expect(shopWindow('2027-03-28', SAT, 'this')).toMatchObject({ from: '2027-04-03', to: '2027-04-09' });
  });

  it('covers exactly the meals planned from the shopping day to the day before the next one', async () => {
    const recipe = (await t.api<Recipe>('POST', '/api/meals/recipes', { title: 'Omelette', servings: 2, ingredients: [{ quantity: 4, unit: '', name: 'eggs' }] })).body;
    // Shopping on Saturdays; today is Wednesday 9 December, so this shop is Saturday 12 to Friday 18 December.
    for (const date of ['2026-12-11', '2026-12-12', '2026-12-15', '2026-12-18', '2026-12-19']) {
      expect((await t.api('PUT', '/api/meals/plan', { date, recipeId: recipe.id, servings: 2 })).status).toBe(200);
    }
    await t.api('PUT', '/api/meals/settings', { shoppingDay: SAT });
    const s = (await t.api<ShoppingPlan>('GET', '/api/meals/shopping?shop=this')).body;
    expect(s).toMatchObject({ from: '2026-12-12', to: '2026-12-18', mealCount: 3, shop: { which: 'this', day: '2026-12-12', isToday: false } });
    expect(s.sections.flatMap((x) => x.lines).map((l) => [l.name, l.buyText])).toEqual([['Eggs', '12']]);
    const next = (await t.api<ShoppingPlan>('GET', '/api/meals/shopping?shop=next')).body;
    expect(next).toMatchObject({ from: '2026-12-19', to: '2026-12-25', mealCount: 1, shop: { which: 'next' } });

    // A free date range still works as before, and says it is not a shop on the shopping day.
    const free = (await t.api<ShoppingPlan>('GET', '/api/meals/shopping?from=2026-12-09&to=2026-12-11')).body;
    expect(free).toMatchObject({ from: '2026-12-09', to: '2026-12-11', mealCount: 1, shop: null });
    const plain = (await t.api<ShoppingPlan>('GET', '/api/meals/shopping')).body;
    expect(plain).toMatchObject({ from: '2026-12-09', to: '2026-12-15', shop: null });
  });

  it('refuses a shop when no shopping day is set, and anything but this or next', async () => {
    const none = await t.api('GET', '/api/meals/shopping?shop=this');
    expect(none.status).toBe(400);
    expect(none.body.message).toMatch(/No shopping day is set/);
    await t.api('PUT', '/api/meals/settings', { shoppingDay: SAT });
    expect((await t.api('GET', '/api/meals/shopping?shop=after')).status).toBe(400);
    expect((await t.api('GET', '/api/meals/shopping?shop=')).status).toBe(400);
    expect((await t.api('GET', '/api/meals/shopping?shop=this')).status).toBe(200);
  });
});

/* ──────────────────────────────── The setting ─────────────────────────────── */

describe('the shopping day setting', () => {
  it('is no set day until chosen, keeps the other settings, and goes back to no set day', async () => {
    expect((await t.api<MealSettings>('GET', '/api/meals/settings')).body.shoppingDay).toBeNull();
    await t.api('PUT', '/api/meals/settings', { weeklyBudget: 90, defrostTime: '08:00' });
    const saved = await t.api<MealSettings>('PUT', '/api/meals/settings', { shoppingDay: SAT });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ shoppingDay: SAT, weeklyBudget: 90, defrostTime: '08:00' });
    expect((await t.api<MealSettings>('GET', '/api/meals/settings')).body.shoppingDay).toBe(SAT);
    // Sunday is 0, not "nothing".
    expect((await t.api<MealSettings>('PUT', '/api/meals/settings', { shoppingDay: SUN })).body.shoppingDay).toBe(SUN);
    // Changing something else leaves it alone.
    expect((await t.api<MealSettings>('PUT', '/api/meals/settings', { weeklyBudget: 100 })).body.shoppingDay).toBe(SUN);
    expect((await t.api<MealSettings>('PUT', '/api/meals/settings', { shoppingDay: null })).body.shoppingDay).toBeNull();
    expect((await t.api<MealSettings>('GET', '/api/meals/settings')).body).toMatchObject({ shoppingDay: null, weeklyBudget: 100 });
  });

  it('accepts only a day of the week', async () => {
    await t.api('PUT', '/api/meals/settings', { shoppingDay: 2 });
    for (const bad of [7, -1, 2.5, '6', 'saturday', true, 1e9]) {
      expect((await t.api('PUT', '/api/meals/settings', { shoppingDay: bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await t.api<MealSettings>('GET', '/api/meals/settings')).body.shoppingDay).toBe(2);
  });

  it('reads a bad saved value as no set day', async () => {
    const state = mealsState(t.app);
    state.set('settings', { ...state.settings(), shoppingDay: 9 });
    expect((await t.api<MealSettings>('GET', '/api/meals/settings')).body.shoppingDay).toBeNull();
    state.set('settings', { ...state.settings(), shoppingDay: 'Saturday' });
    expect((await t.api<MealSettings>('GET', '/api/meals/settings')).body.shoppingDay).toBeNull();
  });

  it('is changed by grown-ups only; children and wall displays can see it', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    const tom = await t.addMember({ name: 'Tom', role: 'adult' });
    const display = (await t.pairDisplay('Kitchen')).cookie;
    expect((await as(t, kid.cookie, 'PUT', '/api/meals/settings', { shoppingDay: SAT })).status).toBe(403);
    expect((await as(t, display, 'PUT', '/api/meals/settings', { shoppingDay: SAT })).status).toBe(403);
    expect((await t.app.inject({ method: 'PUT', url: '/api/meals/settings', payload: { shoppingDay: SAT } })).statusCode).toBe(401);
    expect((await t.api<MealSettings>('GET', '/api/meals/settings')).body.shoppingDay).toBeNull();

    expect((await as<MealSettings>(t, tom.cookie, 'PUT', '/api/meals/settings', { shoppingDay: SAT })).body.shoppingDay).toBe(SAT);
    expect((await as<MealSettings>(t, kid.cookie, 'GET', '/api/meals/settings')).body.shoppingDay).toBe(SAT);
    expect((await as<MealSettings>(t, display, 'GET', '/api/meals/settings')).body.shoppingDay).toBe(SAT);
    expect((await as<ShoppingPlan>(t, kid.cookie, 'GET', '/api/meals/shopping?shop=this')).body).toMatchObject({ from: '2026-12-12', to: '2026-12-18' });
  });
});

/* ──────────────────────────────── Adding to the list ─────────────────────────────── */

describe('adding the shopping to a list', () => {
  async function makeList(name: string, type: 'shopping' | 'todo' = 'shopping'): Promise<List> {
    const res = await t.api<List>('POST', '/api/lists', { name, type });
    expect(res.status).toBe(200);
    return res.body;
  }
  /** Every new household starts with a list called Shopping. */
  async function theList(): Promise<List> {
    const found = (await t.api<List[]>('GET', '/api/lists')).body.filter((l) => l.type === 'shopping');
    expect(found.map((l) => l.name)).toEqual(['Shopping']);
    return found[0];
  }
  async function addItem(listId: string, text: string, quantity = '', done = false): Promise<ListItem> {
    const res = await t.api<ListItem>('POST', `/api/lists/${listId}/items`, { text, ...(quantity ? { quantity } : {}), ...(done ? { done } : {}) });
    expect(res.status).toBe(200);
    return res.body;
  }
  const openItems = async (listId: string) =>
    (await t.api<ListWithItems>('GET', `/api/lists/${listId}`)).body.items
      .filter((i) => !i.done)
      .map((i) => `${i.text} ${i.quantity}`.trim())
      .sort();
  const add = (body: unknown, cookie?: string) => (cookie ? as<ShoppingAddResult>(t, cookie, 'POST', '/api/meals/shopping/add', body) : t.api<ShoppingAddResult>('POST', '/api/meals/shopping/add', body));

  const shop = [
    { text: 'Eggs', quantity: '12', section: 'Dairy & eggs', notes: 'For Omelette' },
    { text: 'Milk', quantity: '1 pint' },
    { text: 'Onions', quantity: '2' },
    { text: 'Chopped tomatoes', quantity: '4 tins' },
    { text: 'Chopped tomatoes', quantity: '200 g' },
  ];

  it('leaves off what is already on the list and not ticked off, and adds nothing twice when pressed again', async () => {
    const list = await theList();
    await addItem(list.id, 'egg', '6'); // already on it (singular, lower case: the same thing to the list)
    await addItem(list.id, 'Milk', '', true); // bought already: ticked off, so it goes on again

    const first = await add({ items: shop });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toEqual({ listId: list.id, listName: 'Shopping', added: 4, alreadyOn: 1, alreadyOnNames: ['Eggs'] });
    // The eggs keep their own amount; both lots of tomatoes went on and the list put them together.
    expect(await openItems(list.id)).toEqual(['Chopped tomatoes 4 tins + 200 g', 'Milk 1 pint', 'Onions 2', 'egg 6']);

    const again = await add({ items: shop });
    expect(again.body).toMatchObject({ added: 0, alreadyOn: 5 });
    expect(await openItems(list.id)).toEqual(['Chopped tomatoes 4 tins + 200 g', 'Milk 1 pint', 'Onions 2', 'egg 6']);

    // Once something is ticked off at the shop, the next shop adds it again.
    const items = (await t.api<ListWithItems>('GET', `/api/lists/${list.id}`)).body.items;
    const onions = items.find((i) => i.text === 'Onions')!;
    await t.api('PATCH', `/api/lists/${list.id}/items/${onions.id}`, { done: true });
    expect((await add({ items: shop })).body).toMatchObject({ added: 1, alreadyOn: 4 });
  });

  it('adds nothing twice when two taps (or two phones) arrive together', async () => {
    const list = await theList();
    const [a, b] = await Promise.all([add({ items: shop }), add({ items: shop })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.added + b.body.added).toBe(5);
    expect(a.body.alreadyOn + b.body.alreadyOn).toBe(5);
    expect(await openItems(list.id)).toEqual(['Chopped tomatoes 4 tins + 200 g', 'Eggs 12', 'Milk 1 pint', 'Onions 2']);
  });

  it('a quantity written into the name is matched the way the list matches it', async () => {
    const list = await theList();
    await addItem(list.id, '2 lemons');
    expect((await add({ items: [{ text: 'Lemon', quantity: '1' }, { text: '3 limes' }] })).body).toMatchObject({ added: 1, alreadyOn: 1 });
    expect((await add({ items: [{ text: 'Limes', quantity: '2' }] })).body).toMatchObject({ added: 0, alreadyOn: 1 });
    expect(await openItems(list.id)).toEqual(['lemons 2', 'limes 3']);
  });

  it('goes to the list chosen in the meal settings, else the family’s first shopping list, or the one asked for', async () => {
    const first = await theList();
    const todo = await makeList('Jobs', 'todo');
    const big = await makeList('Big shop');
    expect((await add({ items: [{ text: 'Bread' }] })).body).toMatchObject({ listId: first.id, listName: 'Shopping', added: 1 });
    await t.api('PUT', '/api/meals/settings', { shoppingListId: big.id });
    expect((await add({ items: [{ text: 'Bread' }] })).body).toMatchObject({ listId: big.id, listName: 'Big shop', added: 1 });
    expect((await add({ listId: todo.id, items: [{ text: 'Bread' }] })).body).toMatchObject({ listId: todo.id, added: 1 });
    // The chosen list archived: back to the first shopping list (which has its bread already).
    await t.api('PATCH', `/api/lists/${big.id}`, { archived: true });
    expect((await add({ items: [{ text: 'Bread' }] })).body).toMatchObject({ listId: first.id, added: 0, alreadyOn: 1 });
    // Asking for an archived list, or one that does not exist, is refused.
    expect((await add({ listId: big.id, items: [{ text: 'Bread' }] })).status).toBe(400);
    expect((await add({ listId: 'nope', items: [{ text: 'Bread' }] })).status).toBe(404);
  });

  it('says plainly when there is no shopping list, or Lists are switched off', async () => {
    const list = await theList();
    await t.api('PATCH', `/api/lists/${list.id}`, { archived: true });
    const none = await add({ items: [{ text: 'Bread' }] });
    expect(none.status).toBe(409);
    expect((none.body as unknown as { message: string }).message).toBe('There is no shopping list yet. Make one in Lists first.');
    await t.api('PATCH', `/api/lists/${list.id}`, { archived: false });
    await t.api('PATCH', '/api/settings', { disabledModules: ['lists'] });
    const off = await add({ listId: list.id, items: [{ text: 'Bread' }] });
    expect(off.status).toBe(404);
    expect((off.body as unknown as { error: string }).error).toBe('module_off');
  });

  it('checks what it is sent', async () => {
    for (const bad of [{}, { items: [] }, { items: [{ text: '' }] }, { items: [{ text: 'x'.repeat(201) }] }, { items: [{ text: 'Eggs', quantity: 'x'.repeat(41) }] }, { items: 'eggs' }, { items: Array.from({ length: 301 }, () => ({ text: 'Eggs' })) }]) {
      expect((await add(bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
  });

  it('is for anyone in the family, including children; not for wall displays or anyone signed out', async () => {
    const list = await theList();
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    const display = (await t.pairDisplay('Kitchen')).cookie;
    expect((await add({ items: [{ text: 'Bread' }] }, kid.cookie)).body).toMatchObject({ added: 1 });
    expect((await add({ items: [{ text: 'Milk' }] }, display)).status).toBe(403);
    expect((await t.app.inject({ method: 'POST', url: '/api/meals/shopping/add', payload: { items: [{ text: 'Milk' }] } })).statusCode).toBe(401);
    expect(await openItems(list.id)).toEqual(['Bread']);
  });
});
