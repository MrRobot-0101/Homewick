import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { londonToday, madeUpPerson, pairWallDisplay, setUpHousehold } from '../support/steps.ts';

/** The first Saturday after today in London. */
function nextSaturday(): string {
  const d = new Date(`${londonToday()}T12:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() !== 6);
  return d.toISOString().slice(0, 10);
}

/** Midnight in London at the start of `day`, in milliseconds. */
function londonMidnight(day: string): number {
  const utc = Date.parse(`${day}T00:00:00Z`);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' }).format(utc));
  return utc - hour * 3_600_000;
}

const panel = (page: Page, name: string) => page.locator(`.wd-row--${name}`);

test('a wall display changes to its weekend layout at the household’s midnight, by itself', async ({ server, gateway, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person); // in London

  // Still Friday afternoon on the screen's own clock when Saturday starts in London.
  const screen = await newDevice({ portrait: true, timezoneId: 'America/New_York', through: gateway });
  // The test household is on Free, where the server leaves this out: add what it sends with Plus (server/src/core/day-layouts.test.ts).
  const saturday = nextSaturday();
  await screen.page.route('**/api/settings', async (route) => {
    const answer = await route.fetch();
    const body = await answer.json();
    const view = (name: string, panels: string[]) => ({ layoutId: name, name, panels, panelSizes: {} });
    if (body.display?.layout) body.display.layout = { base: view('household', ['clock', 'today']), schedule: [], days: [{ ...view('Weekend', ['clock', 'upcoming']), dates: [saturday] }] };
    await route.fulfill({ response: answer, json: body });
  });
  const midnight = londonMidnight(saturday);
  await pairWallDisplay(admin.page, screen.page, person.pin);
  await screen.page.clock.install({ time: midnight - 90_000 });
  await screen.page.reload();
  await expect(screen.page.locator('.wd-clock__time')).toHaveText('23:58');
  await expect(panel(screen.page, 'today')).toBeVisible();
  await expect(panel(screen.page, 'upcoming')).toHaveCount(0);

  await screen.context.setOffline(true);
  await screen.page.clock.runFor(60_000);
  await expect(screen.page.locator('.wd-clock__time')).toHaveText('23:59');
  await expect(panel(screen.page, 'today')).toBeVisible();
  await screen.page.clock.runFor(60_000);
  await expect(screen.page.locator('.wd-clock__time')).toHaveText('00:00');
  await expect(panel(screen.page, 'upcoming')).toBeVisible();
  await expect(panel(screen.page, 'today')).toHaveCount(0);
});

test('an admin chooses a layout for school days, and is told when Homewick can’t tell which those are', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const { page } = await newDevice();
  await setUpHousehold(page, server, person);
  const made = await page.request.post('/api/display/layouts', { data: { name: 'School run', panels: ['clock', 'today'] } });
  expect(made.ok(), await made.text()).toBe(true);
  const { id } = await made.json();

  // On Free the choices are there to see, and greyed out.
  await page.goto('/settings/display');
  await expect(page.getByRole('combobox', { name: /^School days/ })).toBeDisabled();
  await expect(page.getByRole('combobox', { name: /^Holidays/ })).toBeDisabled();

  // The screens believe what the server reports, so a report of Plus is enough to show them unlocked.
  await page.route('**/api/licence', async (route) => {
    const answer = await route.fetch();
    const body = await answer.json();
    for (const feature of Object.keys(body.features)) body.features[feature] = 'full';
    await route.fulfill({ response: answer, json: body });
  });
  // This household is on Free, so the server would refuse to save it: note what is sent, and answer as Plus does.
  let dayLayouts: Record<string, string> = {};
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() === 'PATCH') dayLayouts = route.request().postDataJSON().display.dayLayouts;
    const answer = await route.fetch({ method: 'GET', postData: undefined });
    const body = await answer.json();
    await route.fulfill({ response: answer, json: { ...body, display: { ...body.display, dayLayouts } } });
  });
  await page.reload();
  const school = page.getByRole('combobox', { name: /^School days/ });
  await expect(school).toBeEnabled();
  await expect(school).toHaveValue('');
  await school.selectOption({ label: 'School run' });
  await expect(school).toHaveValue(id);
  await expect.poll(() => dayLayouts).toEqual({ school: id });
  await expect(page.getByText('School days are not known yet')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add school holidays' })).toHaveAttribute('href', '/settings/school-holidays');
  await expect(page.getByText('Shown on school days')).toBeVisible();
  await school.selectOption({ label: 'Household default' });
  await expect.poll(() => dayLayouts).toEqual({});
  await expect(page.getByText('School days are not known yet')).toHaveCount(0);
});
