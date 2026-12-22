import type { Locator } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { londonToday, madeUpPerson, setUpHousehold } from '../support/steps.ts';

const box = async (what: Locator) => {
  const b = await what.boundingBox();
  expect(b, `${what} is on the page`).not.toBeNull();
  return b!;
};
const overlap = (a: Awaited<ReturnType<typeof box>>, b: Awaited<ReturnType<typeof box>>) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('the allergy reminder on the meal plan covers neither the meal nor the cook', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());

  // Someone eating has an allergy, and nobody has checked the labels of a meal that does not clash with it.
  const status = await (await page.request.get('/api/auth/status')).json();
  const me = status.session.member.id as string;
  expect((await page.request.put(`/api/meals/preferences/${me}`, { data: { allergies: ['peanuts'] } })).ok()).toBe(true);
  const title = 'One-tray chicken and roast vegetables';
  const recipe = await page.request.post('/api/meals/recipes', { data: { title, servings: 2, ingredients: [{ name: 'carrots', quantity: 4 }, { name: 'potatoes', quantity: 6 }], steps: ['Roast it all.'] } });
  expect(recipe.ok(), await recipe.text()).toBe(true);
  const planned = await page.request.put('/api/meals/plan', { data: { date: londonToday(), slot: 'dinner', recipeId: (await recipe.json()).id, cookId: me, eaterIds: [me] } });
  expect(planned.ok(), await planned.text()).toBe(true);
  expect((await planned.json()).safetyNote).toBeTruthy();

  // A small phone, a phone, a tablet and a computer.
  for (const width of [320, 390, 820, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/meals');
    const reminder = page.getByRole('button', { name: 'Check labels' });
    await expect(reminder).toBeVisible();
    const badge = await box(reminder);
    expect(overlap(badge, await box(page.locator('.meals-slot__title', { hasText: title }))), `the name at ${width} px`).toBe(false);
    expect(overlap(badge, await box(page.locator('.meals-slot__cook'))), `the cook at ${width} px`).toBe(false);

    // It still works: tapping it says what to do, all of it on the screen, and does not open the meal.
    await reminder.click();
    const words = page.locator('.meals-tip__pop');
    await expect(words).toHaveText(/check/i);
    const said = await box(words);
    expect(said.x).toBeGreaterThanOrEqual(0);
    expect(said.x + said.width).toBeLessThanOrEqual(width);
    await expect(page.getByRole('dialog')).toBeHidden();
  }
});
