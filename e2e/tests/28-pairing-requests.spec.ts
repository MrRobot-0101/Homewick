import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { approveWaitingDevice, confirmWithPin, madeUpPerson, pairWallDisplay, setUpHousehold, todayGreeting, type Person } from '../support/steps.ts';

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

test('a phone answered on the screen it was invited from hears at once, and is told if it was turned down', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const lists: number[] = [];
  admin.page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/security/devices') lists.push(Date.now());
  });

  for (const answer of ['Turn down', 'Approve'] as const) {
    const name = answer === 'Approve' ? 'Ines' : 'Leo';
    await admin.page.goto('/settings/family');
    await admin.page.getByRole('button', { name: 'Add a grown-up' }).click();
    await admin.page.getByLabel('Their name').fill(name);
    await admin.page.getByRole('button', { name: 'Add and show their link' }).click();
    await confirmWithPin(admin.page, `Add ${name} to the family?`, person.pin, 'Add');
    const screen = admin.page.getByRole('dialog', { name: `Sign ${name} in` });
    const link = await screen.getByLabel('Link').inputValue();

    const { page } = await newDevice();
    const refused: string[] = [];
    page.on('response', (r) => {
      if (r.status() >= 400) refused.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
    const connected = page.waitForResponse((r) => r.url().endsWith('/api/stream/device'));
    await page.goto(link);
    await page.getByLabel('Choose a PIN').fill('739104');
    await page.getByLabel('Type it again').fill('739104');
    await page.getByRole('button', { name: 'Join the family' }).click();
    await expect(page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
    expect((await connected).status()).toBe(200);
    // The admin's screen hears of it without asking every few seconds.
    await expect(screen.getByRole('status')).toHaveText(`${name} is waiting for you to approve this device.`);
    const checks = statusChecks(page);
    const before = lists.length;
    await page.waitForTimeout(9_000);
    expect(checks).toHaveLength(0);
    expect(refused).toEqual([]);
    expect(lists.length - before).toBeLessThanOrEqual(1);

    await screen.getByRole('button', { name: answer, exact: true }).click();
    const answered = admin.page.waitForResponse((r) => /\/api\/security\/devices\/[^/]+\/(approve|reject)$/.test(r.url()) && r.ok()).then(() => Date.now());
    await confirmWithPin(admin.page, new RegExp(`^${answer} `), person.pin, answer);
    if (answer === 'Approve') {
      await expect(todayGreeting(page)).toBeVisible();
      await expect(admin.page.getByRole('dialog', { name: `${name} is in` })).toBeVisible();
    } else {
      const told = page.getByRole('heading', { name: 'A family admin did not approve this device' });
      await expect(told).toBeVisible();
      await page.waitForTimeout(3_000);
      await expect(told).toBeVisible();
      expect(refused).toEqual([]);
    }
    expect(checks[0]! - (await answered)).toBeLessThan(2_000);
  }
});
