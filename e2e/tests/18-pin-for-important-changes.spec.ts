import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures.ts';
import { confirmWithPin, madeUpPerson, pairWallDisplay, setUpHousehold } from '../support/steps.ts';

/** Turning backups off and letting a wall display show more areas ask for the admin's PIN. Everyday changes do not. */

const pinPrompt = (page: Page, title: string) => page.getByRole('dialog', { name: title });

test('turning nightly backups off asks for the PIN; cancelling leaves them on', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const { page } = await newDevice();
  await setUpHousehold(page, server, person);
  await page.goto('/settings/backups');
  const nightly = page.getByRole('switch', { name: 'Back up every night' });
  await expect(nightly).toBeChecked();

  await nightly.click();
  await pinPrompt(page, 'Turn off nightly backups?').getByRole('button', { name: 'Cancel' }).click();
  await expect(nightly).toBeChecked();

  await nightly.click();
  await confirmWithPin(page, 'Turn off nightly backups?', person.pin, 'Turn off');
  await expect(nightly).not.toBeChecked();

  // Back on needs no PIN.
  await nightly.click();
  await expect(nightly).toBeChecked();
  await page.goto('/settings/activity');
  await expect(page.getByText('Turned nightly backups off')).toBeVisible();
});

test('letting a wall display show more areas asks for the PIN; showing fewer does not', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const { page } = await newDevice();
  await setUpHousehold(page, server, person);
  const screen = await newDevice({ portrait: true });
  await pairWallDisplay(page, screen.page, person.pin);

  await page.goto('/settings/display');
  const setUp = page.getByRole('dialog', { name: 'Set up Hall display' });
  const areas = async () => ((await (await page.request.get('/api/auth/display-links')).json()) as { config: { areas: string[] | null } }[])[0]!.config.areas;
  const open = () => page.getByRole('button', { name: 'Set up Hall display' }).click();

  await open();
  await setUp.getByRole('button', { name: 'More options' }).click();
  await setUp.getByRole('switch', { name: 'Every area' }).click();
  // Leave one area out, so the screen shows fewer.
  await setUp.getByRole('button', { name: 'Lists', exact: true }).click();
  await setUp.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(setUp).toBeHidden();
  expect(await areas()).not.toBeNull();

  // The options are already open for a screen with areas of its own.
  await open();
  await setUp.getByRole('switch', { name: 'Every area' }).click();
  await setUp.getByRole('button', { name: 'Save', exact: true }).click();
  // Cancelling keeps the choices on the page and changes nothing.
  await pinPrompt(page, 'Show more on Hall display?').getByRole('button', { name: 'Cancel' }).click();
  await expect(setUp).toBeVisible();
  expect(await areas()).not.toBeNull();
  await setUp.getByRole('button', { name: 'Save', exact: true }).click();
  await confirmWithPin(page, 'Show more on Hall display?', person.pin, 'Save');
  await expect(setUp).toBeHidden();
  expect(await areas()).toBeNull();
});
