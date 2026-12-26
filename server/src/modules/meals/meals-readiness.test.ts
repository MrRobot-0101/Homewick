/**
 * Meals: what is known about allergens (a match, labels an adult checked, or not known), the wall
 * display's "Check ingredients before serving", children's suggestions, shopping and Money agreeing,
 * and the household platform (Recently deleted, search, activity, integration health).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityPage, CostItem, DeletedItem, IntegrationHealth, MealsToday, MealWeek, PlannedMeal, PlanningContext, Recipe, SearchResults, ShoppingPlan } from '@homewick/shared';
import { createTestApp, type TestApp, withoutIdsOrTimes } from '../../test/helpers.js';
import { mealsState } from './state.js';

const NOW = '2026-12-07T10:00:00.000Z';
const MON = '2026-12-07';
const day = (offset: number): string => {
  const d = new Date(`${MON}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + offset);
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
  mealsState(t.app).now = () => new Date(NOW);
});
afterEach(async () => {
  await t.close();
});

const ing = (quantity: number | null, unit: string, name: string, extra: Record<string, unknown> = {}) => ({ quantity, unit, name, ...extra });
async function addRecipe(input: Record<string, unknown>): Promise<Recipe> {
  const res = await t.api<Recipe>('POST', '/api/meals/recipes', input);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
async function plan(input: Record<string, unknown>): Promise<PlannedMeal> {
  const res = await t.api<PlannedMeal>('PUT', '/api/meals/plan', input);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
const labels = (id: string, checked: boolean, cookie: string | null = t.cookie) => as<Recipe>(t, cookie, 'POST', `/api/meals/recipes/${id}/labels-checked`, { checked });

/* ───────────────────────────── Allergy information ───────────────────────────── */

describe('what is known about allergens', () => {
  it('tells apart a known match, label-checked ingredients and ingredients nobody could read', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['peanuts'] });
    const satay = await addRecipe({ title: 'Satay noodles', ingredients: [ing(2, 'tbsp', 'peanut butter'), ing(200, 'g', 'rice noodles')] });
    const stew = await addRecipe({ title: 'Beef stew', ingredients: [ing(500, 'g', 'beef'), ing(2, '', 'carrots')] });
    const mystery = await addRecipe({ title: 'Nana’s special' });
    expect([satay.allergyInfo, stew.allergyInfo, mystery.allergyInfo]).toEqual(['listed', 'listed', 'unknown']);

    // (a) a known match stays loud even after an adult says they checked the labels.
    const checkedSatay = (await labels(satay.id, true)).body;
    expect(checkedSatay).toMatchObject({ allergyInfo: 'verified', labelsChecked: { on: MON, by: t.admin.id } });
    const a = await plan({ date: day(1), recipeId: satay.id });
    expect(a.warnings.map((w) => w.kind)).toEqual(['allergy']);
    expect(a.safetyNote).toBe('Check ingredients before serving');

    // (c) nothing to read: "not checked" for someone with an allergy…
    const c = await plan({ date: day(2), recipeId: mystery.id });
    expect(c.warnings.map((w) => w.kind)).toEqual(['unchecked']);
    expect(c).toMatchObject({ allergyInfo: 'unknown', safetyNote: 'Check ingredients before serving' });
    // …(b) until an adult has checked the packet labels themselves.
    await labels(mystery.id, true);
    const b = (await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${day(2)}&to=${day(2)}`)).body[0];
    expect(b).toMatchObject({ allergyInfo: 'verified', warnings: [], safetyNote: null });

    // Listed but labels not checked: no clash found, but still "check before serving" for an allergic family.
    const listed = await plan({ date: day(3), recipeId: stew.id });
    expect(listed).toMatchObject({ allergyInfo: 'listed', warnings: [], safetyNote: 'Check ingredients before serving' });

    // Nothing anywhere says a meal is safe.
    const everything = JSON.stringify([a, b, c, listed, (await t.api('GET', `/api/meals/week?weekStart=${MON}`)).body]);
    expect(everything).not.toMatch(/\bsafe\b|allergy[- ]free|guaranteed/i);
  });

  it('asks again when the recipe changes, and only adults can say the labels were checked', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    const pie = await addRecipe({ title: 'Fish pie', ingredients: [ing(400, 'g', 'fish pie mix')] });
    expect((await labels(pie.id, true, child.cookie)).status).toBe(403);
    expect((await labels(pie.id, true, display)).status).toBe(403);
    expect((await labels(pie.id, true, null)).status).toBe(401);
    expect((await labels('nope', true)).status).toBe(404);
    expect((await labels(pie.id, true)).body.allergyInfo).toBe('verified');

    // Steps or a rating do not undo the check; a new ingredient does.
    expect((await t.api<Recipe>('PATCH', `/api/meals/recipes/${pie.id}`, { steps: ['Bake'], rating: 5 })).body.allergyInfo).toBe('verified');
    const changed = (await t.api<Recipe>('PATCH', `/api/meals/recipes/${pie.id}`, { ingredients: [ing(400, 'g', 'fish pie mix'), ing(50, 'g', 'cheddar')] })).body;
    expect(changed).toMatchObject({ allergyInfo: 'listed', labelsChecked: null });
  });

  it('never lets the planner pick a meal nobody could check for someone with an allergy — unless an adult checked the labels', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['milk'] });
    const mystery = await addRecipe({ title: 'Freezer tray bake' });
    const ctx = async () => (await t.api<PlanningContext>('GET', `/api/meals/planning-context?weekStart=${MON}`)).body.recipes.find((r) => r.id === mystery.id)!;
    expect((await ctx()).unsuitableFor).toEqual([sam.member.id]);
    expect((await ctx()).allergyInfo).toBe('unknown');
    const proposal = (await t.api<{ meals: { recipeId: string | null }[] }>('POST', '/api/meals/plan/propose', { weekStart: MON, seed: 3 })).body;
    expect(proposal.meals.map((m) => m.recipeId)).not.toContain(mystery.id);

    await labels(mystery.id, true);
    expect((await ctx())).toMatchObject({ unsuitableFor: [], allergyInfo: 'verified' });
  });
});

/* ───────────────────────────── The wall display ───────────────────────────── */

describe('the wall display', () => {
  it('shows "Check ingredients before serving" without saying whose allergy, and never a price', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['peanuts'], otherAllergies: ['kiwi'] });
    const satay = await addRecipe({ title: 'Satay noodles', ingredients: [ing(2, 'tbsp', 'peanut butter')], estimatedCost: 7.77 });
    await plan({ date: MON, recipeId: satay.id, cost: 9.99 });
    const display = await displayCookie(t);

    const today = (await as<MealsToday>(t, display, 'GET', '/api/meals/today')).body;
    expect(today.tonight).toMatchObject({ title: 'Satay noodles', safetyNote: 'Check ingredients before serving', warnings: [], cost: null, estimatedCost: null });
    const week = (await as<MealWeek>(t, display, 'GET', `/api/meals/week?weekStart=${MON}`)).body;
    const text = JSON.stringify(today) + JSON.stringify(week);
    // (What a dish contains is about the food; who is allergic is about the person, and stays off the screen.)
    for (const secret of ['allergic', sam.member.id, 'kiwi']) expect(text.toLowerCase()).not.toContain(secret.toLowerCase());
    for (const price of ['7.77', '9.99']) expect(withoutIdsOrTimes(text)).not.toContain(price); // a time such as 02:03:29.990 is not a price
    expect(week.cost).toMatchObject({ estimated: 0, moneyWeekly: null });
  });

  it('shows no note when nobody eating has an allergy', async () => {
    const stew = await addRecipe({ title: 'Beef stew', ingredients: [ing(500, 'g', 'beef')] });
    expect((await plan({ date: MON, recipeId: stew.id })).safetyNote).toBeNull();
  });
});

/* ───────────────────────────── Children’s suggestions ───────────────────────────── */

describe('children suggest; grown-ups decide', () => {
  it('lets a child suggest but not plan, and tells them kindly when an adult says not this time', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const send = vi.fn(async () => undefined);
    t.app.services.notify = { send: send as never };
    const asked = await as<{ id: string }>(t, child.cookie, 'POST', '/api/meals/requests', { title: 'Pancakes' });
    expect(asked.status).toBe(200);
    expect((await as(t, child.cookie, 'PUT', '/api/meals/plan', { date: MON, title: 'Pancakes' })).status).toBe(403);
    expect((await as(t, child.cookie, 'POST', `/api/meals/requests/${asked.body.id}/plan`, { date: MON })).status).toBe(403);
    expect((await as(t, child.cookie, 'POST', `/api/meals/requests/${asked.body.id}/decline`, {})).status).toBe(403);
    expect((await as(t, await displayCookie(t), 'POST', `/api/meals/requests/${asked.body.id}/decline`, {})).status).toBe(403);

    expect((await t.api('POST', `/api/meals/requests/${asked.body.id}/decline`, { message: 'Maybe at the weekend!' })).status).toBe(200);
    expect((await t.api<unknown[]>('GET', '/api/meals/requests')).body).toEqual([]);
    expect((await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${MON}&to=${day(6)}`)).body).toEqual([]);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ title: 'Not this time: Pancakes', body: 'Maybe at the weekend!', memberIds: [child.member.id] }));
    expect((await t.api('POST', `/api/meals/requests/${asked.body.id}/decline`, {})).status).toBe(404);
  });
});

/* ───────────────────────────── Shopping and Money ───────────────────────────── */

describe('shopping and the food figure', () => {
  it('marks an ingredient that clashes with someone eating, and hides that from the wall display', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['milk'] });
    const pasta = await addRecipe({ title: 'Pasta bake', ingredients: [ing(300, 'g', 'pasta'), ing(100, 'g', 'cheddar'), ing(1, 'tbsp', 'parmesan', { optional: true })] });
    await plan({ date: MON, recipeId: pasta.id });
    const lines = (s: ShoppingPlan) => s.sections.flatMap((x) => x.lines);
    const list = (await t.api<ShoppingPlan>('GET', `/api/meals/shopping?from=${MON}&to=${day(6)}`)).body;
    expect(lines(list).find((l) => l.name === 'Cheddar')!.dietNote).toBe('Contains milk — Sam is allergic');
    expect(lines(list).find((l) => l.name === 'Parmesan')).toMatchObject({ suggested: false, dietNote: 'Contains milk — Sam is allergic' });
    expect(lines(list).find((l) => l.name === 'Pasta')!.dietNote).toBeNull();
    const shown = (await as<ShoppingPlan>(t, await displayCookie(t), 'GET', `/api/meals/shopping?from=${MON}&to=${day(6)}`)).body;
    expect(JSON.stringify(shown)).not.toMatch(/allergic/);
  });

  it('shows the same weekly food figure that Money counts', async () => {
    await t.api('PUT', '/api/meals/settings', { weeklyBudget: 123.45 });
    const money = (await t.api<CostItem[]>('GET', '/api/costs')).body.find((c) => c.module === 'meals')!;
    const week = (await t.api<MealWeek>('GET', `/api/meals/week?weekStart=${MON}`)).body;
    expect(week.cost.moneyWeekly).toEqual({ amount: money.amount, estimated: false });
    expect(money.amount).toBe(123.45);
  });

  it('keeps the weekly food budget from children and the wall display in the week view too', async () => {
    await t.api('PUT', '/api/meals/settings', { weeklyBudget: 137 });
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const week = (cookie: string) => as<MealWeek>(t, cookie, 'GET', `/api/meals/week?weekStart=${MON}`);
    for (const cookie of [t.cookie, adult.cookie]) expect((await week(cookie)).body.cost).toMatchObject({ weeklyBudget: 137, moneyWeekly: { amount: 137, estimated: false } });
    for (const cookie of [child.cookie, await displayCookie(t)]) {
      const res = await week(cookie);
      expect(res.body.cost.moneyWeekly ?? null).toBeNull();
      expect(res.body.cost.weeklyBudget).toBeNull();
      expect(withoutIdsOrTimes(JSON.stringify(res.body))).not.toContain('137');
    }
  });
});

/* ───────────────────────────── Recently deleted ───────────────────────────── */

describe('Recently deleted', () => {
  it('puts a recipe back with its planned meals and favourites; files go only when it is removed for good', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const removeFor = vi.fn(() => 1);
    t.app.services.attachments = { removeFor, count: () => 0 };
    const curry = await addRecipe({ title: 'Chickpea curry', ingredients: [ing(1, 'tin', 'chickpeas')] });
    await as(t, child.cookie, 'POST', `/api/meals/recipes/${curry.id}/favourite`, { favourite: true });
    const tue = await plan({ date: day(1), recipeId: curry.id });
    await plan({ date: day(-3), recipeId: curry.id });

    const del = await t.api<{ removedMeals: number }>('DELETE', `/api/meals/recipes/${curry.id}`);
    expect(del.body.removedMeals).toBe(1);
    expect(removeFor).not.toHaveBeenCalled();
    expect((await as<DeletedItem[]>(t, child.cookie, 'GET', '/api/trash')).body).toEqual([]);
    const item = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === curry.id)!;
    expect(item).toMatchObject({ module: 'meals', recordType: 'meals.recipe', title: 'Chickpea curry' });

    // Someone plans something else on Tuesday meanwhile: that stays.
    await plan({ date: day(1), title: 'Takeaway' });
    expect((await t.api('POST', `/api/trash/${item.id}/restore`)).status).toBe(200);
    const back = (await t.api<Recipe>('GET', `/api/meals/recipes/${curry.id}`)).body;
    expect(back).toMatchObject({ title: 'Chickpea curry', favouriteOf: [child.member.id] });
    const tuesday = (await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${day(1)}&to=${day(1)}`)).body;
    expect(tuesday.map((m) => m.title)).toEqual(['Takeaway']);
    expect(tue.id).toBeTruthy();
    // Twice is refused.
    expect((await t.api('POST', `/api/trash/${item.id}/restore`)).status).toBe(404);

    // Deleted again and removed for good: now the files go.
    await t.api('DELETE', `/api/meals/recipes/${curry.id}`);
    const again = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === curry.id)!;
    expect((await t.api('DELETE', `/api/trash/${again.id}`)).status).toBe(200);
    expect(removeFor).toHaveBeenCalledWith('meals.recipe', curry.id);
  });

  it('links earlier days, leftovers and waiting ideas to a recipe again when it is put back', async () => {
    const curry = await addRecipe({ title: 'Chickpea curry', ingredients: [ing(1, 'tin', 'chickpeas')] });
    const cooked = await plan({ date: day(-3), recipeId: curry.id });
    const left = await plan({ date: day(-2), title: 'Leftover curry', leftoverOf: curry.id });
    const changed = await plan({ date: day(-4), recipeId: curry.id });
    await t.api('POST', '/api/meals/requests', { recipeId: curry.id });

    await t.api('DELETE', `/api/meals/recipes/${curry.id}`);
    await plan({ date: day(-4), title: 'Soup' }); // corrected since: stays as it now is
    const item = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === curry.id)!;
    expect((await t.api('POST', `/api/trash/${item.id}/restore`)).status).toBe(200);

    const days = (await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${day(-7)}&to=${MON}`)).body;
    expect(days.find((m) => m.id === cooked.id)!.recipeId).toBe(curry.id);
    expect(days.find((m) => m.id === left.id)!.leftoverOf).toBe(curry.id);
    expect(days.find((m) => m.id === changed.id)).toMatchObject({ title: 'Soup', recipeId: null });
    expect((await t.api<Recipe>('GET', `/api/meals/recipes/${curry.id}`)).body).toMatchObject({ timesCooked: 1, lastCooked: day(-3) });
    expect((await t.api<{ recipeId: string | null }[]>('GET', '/api/meals/requests')).body[0]!.recipeId).toBe(curry.id);
  });

  it('puts back a deleted meal or a cleared week, but never over a meal planned since', async () => {
    const one = await plan({ date: MON, title: 'Soup' });
    await plan({ date: day(1), title: 'Pie' });
    await t.api('DELETE', `/api/meals/plan/${one.id}`);
    const soup = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === one.id)!;
    expect(soup.title).toBe('Soup (dinner on Mon 7 Dec)');
    await plan({ date: MON, title: 'Pizza' });
    const refused = await t.api('POST', `/api/trash/${soup.id}/restore`);
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toMatch(/already has a meal planned/);

    expect((await t.api<{ removed: number }>('POST', '/api/meals/plan/clear', { from: MON, to: day(6) })).body.removed).toBe(2);
    const cleared = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.title.startsWith('2 meals'))!;
    expect(cleared.title).toBe('2 meals (Mon 7 Dec to Sun 13 Dec)');
    expect((await t.api('POST', `/api/trash/${cleared.id}/restore`)).status).toBe(200);
    expect((await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${MON}&to=${day(6)}`)).body.map((m) => m.title)).toEqual(['Pizza', 'Pie']);
  });
});

/* ───────────────────────────── Search, activity, health ───────────────────────────── */

describe('search, the activity log and integration health', () => {
  it('finds recipes and planned meals by name, for the family but not the wall display', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    await addRecipe({ title: 'Lemon drizzle cake', tags: ['baking'], estimatedCost: 4.56 });
    await plan({ date: day(2), title: 'Lemon chicken', cost: 8.88 });
    const hits = (await as<SearchResults>(t, child.cookie, 'GET', '/api/search?q=lemon')).body.hits.filter((h) => h.module === 'meals');
    expect(hits.map((h) => `${h.type}:${h.title}`).sort()).toEqual(['meal:Lemon chicken', 'recipe:Lemon drizzle cake']);
    expect(hits.find((h) => h.type === 'meal')!.subtitle).toBe('Dinner · Wed 9 Dec');
    expect(JSON.stringify(hits)).not.toMatch(/4\.56|8\.88/);
    expect((await as(t, await displayCookie(t), 'GET', '/api/search?q=lemon')).status).toBe(403);
  });

  it('logs changes in plain words with no prices, allergies or diets', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['sesame'] });
    const r = await addRecipe({ title: 'Stir fry', ingredients: [ing(1, 'tbsp', 'sesame oil')], estimatedCost: 6.54 });
    await labels(r.id, true);
    await plan({ date: day(1), recipeId: r.id, cost: 3.21 });
    const log = (await t.api<ActivityPage>('GET', '/api/activity?module=meals')).body.entries.map((e) => e.summary);
    expect(log).toContain('Alex added the recipe “Stir fry”');
    expect(log).toContain('Alex checked the ingredient labels for “Stir fry”');
    expect(log).toContain('Alex planned “Stir fry” for dinner on Tue 8 Dec');
    expect(JSON.stringify(log)).not.toMatch(/6\.54|3\.21|sesame|allerg/i);
  });

  it('reports recipe import to the admin’s integrations, never with the page address', async () => {
    mealsState(t.app).fetchPage = async () => ({ status: 404, contentType: 'text/html', body: '' });
    expect((await t.api('POST', '/api/meals/recipes/import', { url: 'https://recipes.example/secret-path?token=abc' })).status).toBeGreaterThanOrEqual(400);
    const integrations = (await t.api<IntegrationHealth[]>('GET', '/api/admin/integrations')).body;
    const imp = integrations.find((i) => i.name === 'recipe-import')!;
    expect(imp).toMatchObject({ status: 'warning' });
    expect(JSON.stringify(imp)).not.toMatch(/secret-path|token=abc/);
  });
});
