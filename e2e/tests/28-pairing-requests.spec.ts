import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { approveWaitingDevice, madeUpPerson, pairWallDisplay, setUpHousehold, todayGreeting, type Person } from '../support/steps.ts';

/** When this page asked how its request stands. */
function statusChecks(page: Page): number[] {
  const at: number[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/auth/status') at.push(Date.now());
  });
  return at;
}

async function askWithPin(page: Page, person: Person) {
  await page.goto('/');
  await page.getByRole('button', { name: /Ask with my name and PIN/ }).click();
  await page.getByLabel('Your name').fill(person.name);
  await page.getByLabel('Your PIN').fill(person.pin);
  await page.getByRole('button', { name: 'Ask a family admin' }).click();
  await expect(page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
}

/** When the admin's approval had been given. */
async function approvedAt(admin: Page, pin: string): Promise<number> {
  const answered = admin.waitForResponse((r) => /\/api\/security\/devices\/[^/]+\/approve$/.test(r.url()) && r.ok()).then(() => Date.now());
  await approveWaitingDevice(admin, pin);
  return answered;
}

test('a waiting device does not keep asking, and moves on as soon as it is approved', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);

  const { page } = await newDevice();
  const refused: string[] = [];
  page.on('response', (r) => {
    if (r.status() >= 400) refused.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  const connected = page.waitForResponse((r) => r.url().endsWith('/api/stream/device'));
  await askWithPin(page, person);
  expect((await connected).status()).toBe(200);
  const checks = statusChecks(page);
  // Long enough for the three checks an earlier version made in this time.
  await page.waitForTimeout(13_000);
  expect(checks).toHaveLength(0);
  // Nor does it ask for anything it may not have.
  expect(refused).toEqual([]);

  const approved = await approvedAt(admin.page, person.pin);
  await expect(todayGreeting(page)).toBeVisible();
  expect(checks[0]! - approved).toBeLessThan(2_000);
});

test('a waiting page nobody is looking at sends nothing, and catches up when it is opened again', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);

  const { page } = await newDevice();
  await askWithPin(page, person);
  const look = (state: 'visible' | 'hidden') =>
    page.evaluate((s) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    }, state);
  await look('hidden');
  const checks = statusChecks(page);
  await approveWaitingDevice(admin.page, person.pin);
  await page.waitForTimeout(6_000);
  expect(checks).toHaveLength(0);
  await expect(page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();

  await look('visible');
  await expect(todayGreeting(page)).toBeVisible();
});

test('a wall display whose browser always says the page is hidden moves on as soon as it is paired', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);

  const screen = await newDevice({ portrait: true });
  // As some kiosk browsers do.
  await screen.page.addInitScript(() => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }));
  const paired = admin.page.waitForResponse((r) => r.url().endsWith('/api/security/devices/pair') && r.ok()).then(() => Date.now());
  const checks = statusChecks(screen.page);
  await pairWallDisplay(admin.page, screen.page, person.pin);
  const at = await paired;
  // The last checks before the pairing belong to the screen opening and asking for its code.
  const noticed = checks.find((t) => t >= at - 500);
  expect(noticed! - at).toBeLessThan(2_000);
});

test('with a server from before the live connection, a wall display still pairs by asking now and then', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);

  const screen = await newDevice({ portrait: true });
  let refused = 0;
  // What such a server answers to an address it does not know, before sign-in.
  await screen.page.route('**/api/stream/device', (route) => {
    refused++;
    return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"unauthenticated","message":"Please sign in"}' });
  });
  await pairWallDisplay(admin.page, screen.page, person.pin);
  expect(refused).toBeGreaterThan(0);
});
