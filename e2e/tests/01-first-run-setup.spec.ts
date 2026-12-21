import { test, expect } from '../support/fixtures.ts';
import { madeUpPerson, setUpHousehold, todayGreeting } from '../support/steps.ts';

test('first-run setup of a household ends on a working Today page', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const { page } = await newDevice();

  // A brand new server asks for first-run setup, not for a sign-in.
  await page.goto('/');
  await expect(page.getByLabel('What should we call your household?')).toBeVisible();

  await setUpHousehold(page, server, person);

  // Today works: the household's name is shown, the main navigation is there, and the page is not an error.
  await expect(todayGreeting(page)).toContainText(person.name);
  await expect(page.getByRole('link', { name: 'Calendar' }).first()).toBeVisible();
  await expect(page.getByText(person.household).first()).toBeVisible();

  // The server agrees: set up, and this browser is signed in as the admin who created it.
  const status = await (await page.request.get('/api/auth/status')).json();
  expect(status.setupComplete).toBe(true);
  expect(status.householdName).toBe(person.household);
  expect(status.session.role).toBe('admin');
  expect(status.session.member.name).toBe(person.name);

  // Still signed in after a reload.
  await page.reload();
  await expect(todayGreeting(page)).toBeVisible();
});

test('first-run setup refuses a wrong setup code and creates nothing', async ({ newDevice }) => {
  const { page } = await newDevice();
  await page.goto('/');
  await page.getByLabel('What should we call your household?').fill('Fernbank wrong code');
  await page.getByLabel('Your name').fill('Morgan');
  await page.getByLabel('Choose a PIN').fill('482915');
  await page.getByLabel('Type it again').fill('482915');
  await page.getByLabel('Setup code').fill('not-the-code');
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByRole('button', { name: 'Create our hub' }).click();

  // Still on the setup form, and the server has not been set up.
  await expect(page.getByLabel('What should we call your household?')).toBeVisible();
  const status = await (await page.request.get('/api/auth/status')).json();
  expect(status.setupComplete).toBe(false);
});
