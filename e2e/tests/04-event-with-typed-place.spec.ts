import { test, expect } from '../support/fixtures.ts';
import { londonToday, madeUpPerson, setUpHousehold } from '../support/steps.ts';

test('an event with a place typed as text is shown on the calendar and on its own page', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());

  const title = `Pottery class ${Math.random().toString(36).slice(2, 6)}`;
  const place = 'Riverside Hall, Exampleton';
  const day = londonToday();

  await page.goto('/calendar?new=1');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Title', { exact: true }).fill(title);
  await dialog.getByLabel('Start date').fill(day);
  await dialog.getByLabel('Start time').fill('18:30');
  await dialog.getByLabel('End date').fill(day);
  await dialog.getByLabel('End time').fill('19:30');
  // The place is only typed, not picked on a map, so nothing is looked up.
  await dialog.getByRole('textbox', { name: 'Where' }).fill(place);
  await dialog.getByRole('button', { name: 'Add event' }).click();
  await expect(dialog).toBeHidden();

  // On the calendar, with its time.
  const onCalendar = page.getByRole('main').getByText(title);
  await expect(onCalendar).toBeVisible();
  await expect(page.getByRole('main').getByText('18:30').first()).toBeVisible();

  // Opening it shows the event page with the typed place.
  await onCalendar.click();
  await expect(page).toHaveURL(/[?&]event=/);
  const details = page.getByRole('dialog');
  await expect(details.getByText(title)).toBeVisible();
  await expect(details.getByText(place)).toBeVisible();

  // The same page opens straight from its address after a reload.
  const address = page.url();
  await page.goto(address);
  await expect(page.getByRole('dialog').getByText(title)).toBeVisible();
  await expect(page.getByRole('dialog').getByText(place)).toBeVisible();

  // The server kept the words as typed and recorded no map position for them.
  const id = new URL(address).searchParams.get('event')!;
  const saved = await (await page.request.get(`/api/events/${id}`)).json();
  expect(saved.title).toBe(title);
  expect(saved.location).toBe(place);
  expect(saved.place).toBeNull();
});
