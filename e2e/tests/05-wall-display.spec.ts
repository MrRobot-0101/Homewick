import { test, expect } from '../support/fixtures.ts';
import { confirmWithPin, madeUpPerson, setUpHousehold } from '../support/steps.ts';

test('a paired wall display loads and stays up across a reload', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);

  // The screen asks to be a wall display and shows a code.
  const screen = await newDevice({ portrait: true });
  await screen.page.goto('/');
  await screen.page.getByRole('button', { name: /Set up as a wall display/ }).click();
  const code = (await screen.page.locator('.auth__code').innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

  // An admin pairs it with that code and their PIN.
  await admin.page.goto('/settings/devices');
  await admin.page.getByRole('button', { name: 'Pair a wall display' }).click();
  const dialog = admin.page.getByRole('dialog', { name: /^Pair a wall display/ });
  await dialog.getByLabel('Code').fill(code);
  await dialog.getByPlaceholder('Kitchen display').fill('Hall display');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await confirmWithPin(admin.page, /^Pair this wall display/, person.pin, 'Pair');

  // The screen moves on by itself and shows the family dashboard.
  const wall = screen.page.getByRole('heading', { name: /wall display/ });
  await expect(wall).toBeVisible({ timeout: 30_000 });
  await expect(screen.page.getByText(/Nothing (planned|in the diary)/).first()).toBeVisible();
  const status = await (await screen.page.request.get('/api/auth/status')).json();
  expect(status.session.role).toBe('display');

  // Across a reload it is still the wall display, with no sign-in or approval step in between.
  await screen.page.reload();
  await expect(wall).toBeVisible();
  await expect(screen.page.getByRole('button', { name: /Set up as a wall display/ })).toBeHidden();

  // And again after leaving and coming back to its address.
  await screen.page.goto('/display');
  await expect(wall).toBeVisible();
  const after = await (await screen.page.request.get('/api/auth/status')).json();
  expect(after.session.role).toBe('display');
});
