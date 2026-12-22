import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { madeUpPerson, makeInviteLink, pairWallDisplay, setUpHousehold, todayGreeting } from '../support/steps.ts';

// @axe-core/playwright brings its own copy of playwright-core, so its Page type is a different (compatible) one.
type AxePage = ConstructorParameters<typeof AxeBuilder>[0]['page'];

const checklist = (page: Page) => page.locator('.onb-list');
const settled = (page: Page) => page.getByRole('list', { name: 'Done or skipped' });

/** Today, from the server, once the checklist question has been answered. */
async function openToday(page: Page) {
  const asked = page.waitForResponse((r) => r.url().endsWith('/api/onboarding') && r.ok());
  await page.goto('/');
  await asked;
  await expect(todayGreeting(page)).toBeVisible();
}

test('a new household works through the checklist, leaves it and comes back, and it closes by itself', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const { page } = await newDevice();
  await page.setViewportSize({ width: 390, height: 844 });
  await setUpHousehold(page, server, person);

  const list = checklist(page);
  await expect(list.getByRole('heading', { name: 'Finish setting up' })).toBeVisible();
  await expect(list).toContainText('0 of 6 done');
  // It fits a phone, and has nothing an accessibility scan objects to.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const scan = await new AxeBuilder({ page: page as unknown as AxePage }).include('.onb-list').analyze();
  expect(scan.violations.map((v) => v.id)).toEqual([]);

  // Skipping is remembered.
  await list.getByRole('button', { name: 'Skip Bin days' }).click();
  await expect(settled(page)).toContainText('Bin days, skipped');
  await expect(list.getByRole('heading', { name: 'Finish setting up' })).toBeFocused();
  await openToday(page);
  await expect(settled(page)).toContainText('Bin days, skipped');
  await expect(list.getByRole('button', { name: 'Skip Bin days' })).toHaveCount(0);

  // Doing something ticks it off: nobody has to say so.
  await list.getByRole('link', { name: /^Invite your family/ }).click();
  await expect(page).toHaveURL(/\/settings\/family$/);
  await makeInviteLink(page, person.pin, 'Grown-up');
  await openToday(page);
  await expect(settled(page)).toContainText('Invite your family, done');
  const screen = await newDevice({ portrait: true });
  await pairWallDisplay(page, screen.page, person.pin);
  await expect(screen.page.locator('.onb-list')).toHaveCount(0);
  await openToday(page);
  await expect(settled(page)).toContainText('Wall display, done');
  await expect(list).toContainText('2 of 6 done');

  // The last three skipped: it goes, and stays away.
  for (const name of ['Home and weather', 'Homewick on your phone', 'Notifications']) {
    await list.getByRole('button', { name: `Skip ${name}` }).click();
    await expect(list.getByRole('button', { name: `Skip ${name}` })).toHaveCount(0);
  }
  await expect(list).toHaveCount(0);
  await openToday(page);
  await expect(list).toHaveCount(0);
});

test('hiding the checklist hides it for good, and the full guide stays in Settings', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  await checklist(page).getByRole('button', { name: 'Hide this' }).click();
  await expect(checklist(page)).toHaveCount(0);
  await openToday(page);
  await expect(checklist(page)).toHaveCount(0);
  await page.goto('/settings/setup');
  await expect(page.getByText(/^Step 1 of/)).toBeVisible();
});

test('on plain http the checklist says why it matters, and hiding it leaves the warning about the address', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await page.setViewportSize({ width: 390, height: 844 });
  // What a browser answers at an http address that is not this computer's own.
  await page.addInitScript(() => Object.defineProperty(window, 'isSecureContext', { value: false }));
  await setUpHousehold(page, server, madeUpPerson());
  const list = checklist(page);
  await expect(list).toContainText('Others on your network could read PINs and sign-ins');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await list.getByRole('button', { name: 'Hide this' }).click();
  await expect(list).toHaveCount(0);
  await expect(page.locator('.app-nudge')).toContainText("This address isn't secure (http)");
});

test('opening Homewick as an installed app on a phone ticks that off', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await page.addInitScript(() => {
    // What an installed app on a phone answers.
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query) => (query === '(display-mode: standalone)' || query === '(pointer: coarse)' ? real('all') : real(query));
  });
  await setUpHousehold(page, server, madeUpPerson());
  await expect(settled(page)).toContainText('Homewick on your phone, done');
  await expect(checklist(page)).toContainText('1 of 6 done');
});
