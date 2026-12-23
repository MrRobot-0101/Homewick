import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { madeUpPerson, setUpHousehold } from '../support/steps.ts';

/** Opens the form and waits until it has put the keyboard in the title, or that could happen in the middle of typing. */
async function newEvent(page: Page) {
  await page.goto('/calendar?new=1');
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await expect(dialog.getByLabel('Title', { exact: true })).toBeFocused();
  return dialog;
}

test('a line typed into Quick Add fills in the form, is checked, and is only saved by Add event', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  const posts: string[] = [];
  page.on('request', (r) => r.method() !== 'GET' && posts.push(`${r.method()} ${new URL(r.url()).pathname}`));

  let sendMembers = () => {};
  const held = new Promise<void>((resolve) => (sendMembers = resolve));
  await page.route('**/api/members', async (route) => {
    await held;
    await route.continue();
  });

  const dialog = await newEvent(page);
  const quick = dialog.getByLabel('Quick add: type the event in one line');
  await quick.pressSequentially('Swimming for Morgan every Thursday 4 to 5pm at Mill Lane Pool except half term');
  // The names arrive after the line was typed: it is read again.
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Swimming for Morgan');
  sendMembers();

  const reading = dialog.getByRole('group', { name: 'What was understood' });
  await expect(reading.getByText('every week on Thursday')).toBeVisible();
  await expect(reading.getByText('“except half term” was not understood.')).toBeVisible();

  // Enter goes to what was understood. It does not save.
  await quick.press('Enter');
  await expect(reading).toBeFocused();
  await expect(dialog).toBeVisible();
  expect(posts).toEqual([]);

  // The same is in the normal form.
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Swimming');
  await expect(dialog.getByLabel('Start time')).toHaveValue('16:00');
  await expect(dialog.getByLabel('End time')).toHaveValue('17:00');
  await expect(dialog.getByRole('combobox', { name: /^Repeat/ })).toHaveValue('weekly');
  await expect(dialog.getByRole('button', { name: /Morgan/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByRole('textbox', { name: 'Where' })).toHaveValue('Mill Lane Pool');

  // The part it could not use goes to the notes at a press.
  await reading.getByRole('button', { name: 'Add to notes' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Notes' })).toHaveValue('except half term');

  await dialog.getByRole('button', { name: 'Add event' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('main').getByText('Swimming').first()).toBeVisible();
  expect(posts).toEqual(['POST /api/events']);
});

test('on a phone set to another time zone, a time typed into Quick Add is the time at home', async ({ server, newDevice }) => {
  const { page } = await newDevice({ timezoneId: 'Asia/Tokyo' });
  await setUpHousehold(page, server, madeUpPerson());
  // The household is in London; the phone is in Japan, nine hours ahead in January.
  expect((await page.request.patch('/api/settings', { data: { timezone: 'Europe/London' } })).ok()).toBe(true);

  const dialog = await newEvent(page);
  await dialog.getByLabel('Quick add: type the event in one line').fill('Dentist 14 January 2030 at 9:30am');
  const reading = dialog.getByRole('group', { name: 'What was understood' });
  await expect(reading.getByText('Mon 14 Jan 2030, 09:30')).toBeVisible();
  await expect(reading.getByText(/not on your home’s time \(Europe\/London\)/)).toBeVisible();
  await expect(dialog.getByLabel('Start time')).toHaveValue('18:30');

  const saved = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/events'));
  await dialog.getByRole('button', { name: 'Add event' }).click();
  expect((await (await saved).json()).start).toBe('2030-01-14T09:30:00.000Z');
});

test('a line typed before the time at home is known is moved to it, and other changes are kept', async ({ server, newDevice }) => {
  const { page } = await newDevice({ timezoneId: 'Asia/Tokyo' });
  await setUpHousehold(page, server, madeUpPerson());
  expect((await page.request.patch('/api/settings', { data: { timezone: 'Europe/London' } })).ok()).toBe(true);

  let sendSettings = () => {};
  const held = new Promise<void>((resolve) => (sendSettings = resolve));
  await page.route('**/api/settings', async (route) => {
    await held;
    await route.continue();
  });
  const dialog = await newEvent(page);
  await dialog.getByLabel('Quick add: type the event in one line').fill('Dentist 14 January 2030 at 9:30am');
  await expect(dialog.getByLabel('Start time')).toHaveValue('09:30');
  await dialog.getByLabel('Title', { exact: true }).fill('Dentist, bring forms');
  sendSettings();

  const reading = dialog.getByRole('group', { name: 'What was understood' });
  await expect(dialog.getByLabel('Start time')).toHaveValue('18:30');
  await expect(reading.getByText('Mon 14 Jan 2030, 09:30')).toBeVisible();
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Dentist, bring forms');

  const saved = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/events'));
  await dialog.getByRole('button', { name: 'Add event' }).click();
  expect((await (await saved).json()).start).toBe('2030-01-14T09:30:00.000Z');
});
