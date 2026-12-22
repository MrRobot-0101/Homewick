import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { madeUpPerson, todayGreeting } from '../support/steps.ts';

/** The words said under a box, found by the box's label. */
const under = (page: Page, label: string) => page.locator('label.h-field', { hasText: label }).locator('.h-field__error');

test('the first-run form says what is wrong beside the box, and never over the button', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const { page } = await newDevice();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const create = page.getByRole('button', { name: 'Create our hub' });
  const setUp = async () => (await (await page.request.get('/api/auth/status')).json()).setupComplete as boolean;

  // Nothing filled in: every box that needs something says so, and the first of them is ready to type in.
  await create.click();
  await expect(under(page, 'Setup code')).toHaveText(/^Enter the setup code/);
  await expect(under(page, 'What should we call your household?')).toBeVisible();
  await expect(under(page, 'Your name')).toBeVisible();
  await expect(under(page, 'Choose a PIN')).toHaveText('Choose a PIN of at least 6 digits.');
  await expect(page.getByLabel('Setup code')).toBeFocused();

  // A PIN that is too short: the button gives the reason, under the PIN.
  await page.getByLabel('Setup code').fill('not-the-code');
  await page.getByLabel('What should we call your household?').fill(person.household);
  await page.getByLabel('Your name').fill(person.name);
  await page.getByLabel('Choose a PIN').fill('4829');
  await page.getByLabel('Type it again').fill('4829');
  await create.click();
  await expect(under(page, 'Choose a PIN')).toHaveText('Use at least 6 digits.');
  await expect(page.getByLabel('Choose a PIN')).toBeFocused();
  await expect(under(page, 'Setup code')).toHaveCount(0);

  // The two PINs differ.
  await page.getByLabel('Choose a PIN').fill(person.pin);
  await expect(under(page, 'Choose a PIN')).toHaveCount(0);
  await create.click();
  await expect(under(page, 'Type it again')).toHaveText("Those PINs don't match");
  await page.getByLabel('Type it again').fill(person.pin);

  // A wrong code is called wrong, not missing, and is said once, however often it is tried.
  for (let i = 0; i < 2; i++) {
    await create.click();
    await expect(under(page, 'Setup code')).toHaveText(/^That setup code isn’t right/);
    await expect(page.getByLabel('Setup code')).toBeFocused();
  }
  // Counted at once: waiting for none would also pass when a message was there and faded.
  expect(await page.locator('.h-toast').count()).toBe(0);
  expect(await setUp()).toBe(false);

  // A PIN the server will not have is explained under the PIN.
  await page.getByLabel('Setup code').fill(server.setupCode);
  await page.getByLabel('Choose a PIN').fill('123456');
  await page.getByLabel('Type it again').fill('123456');
  await create.click();
  await expect(under(page, 'Choose a PIN')).toHaveText(/too easy to guess/);
  expect(await setUp()).toBe(false);

  // Put right, it goes through, and no old message follows them to Today.
  await page.getByLabel('Choose a PIN').fill(person.pin);
  await page.getByLabel('Type it again').fill(person.pin);
  await create.click();
  await expect(todayGreeting(page)).toBeVisible();
  expect(await page.locator('.h-toast').count()).toBe(0);
});

test('a first-run problem that belongs to no box is said above the button, not over it', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const { page } = await newDevice();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByLabel('Setup code').fill(server.setupCode);
  await page.getByLabel('What should we call your household?').fill(person.household);
  await page.getByLabel('Your name').fill(person.name);
  await page.getByLabel('Choose a PIN').fill(person.pin);
  await page.getByLabel('Type it again').fill(person.pin);
  await page.route('**/api/auth/setup', (route) => route.fulfill({ status: 500, json: { error: 'internal', message: 'Something went wrong on the server' } }));
  const create = page.getByRole('button', { name: 'Create our hub' });
  await create.click();
  const problem = page.getByRole('alert').filter({ hasText: 'Something went wrong on the server' });
  await expect(problem).toBeVisible();
  const said = (await problem.boundingBox())!;
  const button = (await create.boundingBox())!;
  expect(said.y + said.height).toBeLessThanOrEqual(button.y);
  expect(await page.locator('.h-toast').count()).toBe(0);
});
