import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { londonToday, madeUpPerson, pairWallDisplay, setUpHousehold } from '../support/steps.ts';

test('a paired wall display loads and stays up across a reload', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);

  const screen = await newDevice({ portrait: true });
  await pairWallDisplay(admin.page, screen.page, person.pin);
  const wall = screen.page.getByRole('heading', { name: /: wall display$/ });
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

const londonTime = (at: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit' }).format(at);

/** Wait until the installed app answers from its service worker with saved copies, as it does from the second visit on. */
async function settleServiceWorker(page: Page) {
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 30_000 });
  await page.reload();
  await page.waitForFunction(async () => Boolean(await caches.match('/api/settings')), undefined, { timeout: 30_000 });
  await expect(page.getByText(/Nothing (planned|in the diary)/).first()).toBeVisible();
}

test('a tap in the top-left corner shows when the display last updated, and does not touch full screen', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const { page } = await newDevice({ portrait: true, touch: true });
  await pairWallDisplay(admin.page, page, person.pin);
  const corner = page.getByRole('button', { name: /^Last updated \d\d:\d\d$/ });
  const fullScreen = page.getByRole('button', { name: 'Full screen' });

  for (const size of [{ width: 1080, height: 1920 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(size);
    // Untouched for a few seconds, as a display on a wall is: one tap is enough.
    await expect(page.locator('.wd[data-idle="1"]')).toBeAttached();
    const a = (await corner.boundingBox())!;
    const b = (await fullScreen.boundingBox())!;
    expect(Math.min(a.width, a.height)).toBeGreaterThanOrEqual(44);
    expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, 'the two targets overlap').toBe(true);
    await page.touchscreen.tap(a.x + a.width / 2, a.y + a.height / 2);
    await expect(page.locator('.wd-notice')).toHaveText(/^Last updated \d\d:\d\d$/);
    expect(await page.evaluate(() => document.fullscreenElement === null)).toBe(true);
    await expect(page.locator('.wd-notice')).toBeHidden();
  }
});

test('a wall display gets its live link back after a gateway error', async ({ server, gateway, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const { page } = await newDevice({ portrait: true, through: gateway });
  await pairWallDisplay(admin.page, page, person.pin);
  await expect.poll(() => gateway.streams()).toBeGreaterThan(0);

  // The stream is dropped, and the display's next try is answered with 502, as when Homewick restarts behind a proxy.
  const refused = page.waitForResponse((r) => r.url().endsWith('/api/stream') && r.status() === 502);
  gateway.become('502');
  await refused;
  const before = gateway.streams();
  gateway.become('open');
  await expect.poll(() => gateway.streams(), { timeout: 20_000 }).toBeGreaterThan(before);

  // A change made elsewhere is on the wall at once again. (Without the live link it would take up to two minutes.)
  const res = await admin.page.request.post('/api/events', {
    data: { title: 'Swimming gala', start: londonToday(), end: londonToday(), allDay: true },
  });
  expect(res.ok(), await res.text()).toBe(true);
  await expect(page.getByText('Swimming gala').first()).toBeVisible();
});

test('a wall display that loses the server says so within about a minute, with the true time of its last update', async ({ server, gateway, newDevice }) => {
  test.setTimeout(300_000);
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const { page } = await newDevice({ portrait: true, through: gateway, serviceWorker: true });
  await pairWallDisplay(admin.page, page, person.pin);
  const pairedAt = Date.now();
  await settleServiceWorker(page);
  // The calendar is read in two parts, the events and the dated reminders. The connection is only cut once both are in:
  // a wall that never had one of them says "Calendar unavailable", as it should.
  await page.waitForFunction(() => {
    const read = performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname);
    return read.includes('/api/events') && read.includes('/api/agenda');
  });
  const corner = page.locator('.wd-update');
  const dot = page.locator('.wd-offline');
  await expect(corner).toHaveAccessibleName(/^Last updated \d\d:\d\d$/);
  await expect(dot).toHaveCount(0);

  // The connection dies without a word: nothing fails, it is only silent.
  const cutAt = Date.now();
  const truth = new Set<string>();
  for (let at = pairedAt; at < cutAt; at += 1000) truth.add(londonTime(at));
  truth.add(londonTime(cutAt));
  gateway.become('silent');
  await expect(dot).toBeVisible({ timeout: 65_000 });
  const saidWhen = async () => /^Calendar delayed · Last updated (?:.* )?(\d\d:\d\d)$/.exec((await corner.getAttribute('aria-label')) ?? '')?.[1];
  expect(truth).toContain(await saidWhen());
  await expect(page.getByRole('status').filter({ hasText: /^Offline, showing the last update\. Calendar delayed/ })).toBeAttached();

  // Minutes later, and after a reload that has only saved copies to show, it still gives the old time.
  gateway.become('cut');
  await expect.poll(() => truth.has(londonTime(Date.now())), { timeout: 70_000 }).toBe(false);
  await page.reload();
  await expect(page.getByText(/Nothing (planned|in the diary)/).first()).toBeVisible();
  await expect(dot).toBeVisible({ timeout: 30_000 });
  // The saved copies arrive one by one, and until the last of them is there it says the calendar is unavailable.
  await expect(corner).toHaveAccessibleName(/^Calendar delayed/, { timeout: 30_000 });
  expect(truth).toContain(await saidWhen());

  // And it recovers by itself.
  gateway.become('open');
  await expect(dot).toHaveCount(0, { timeout: 40_000 });
  await expect(corner).toHaveAccessibleName(/^Last updated \d\d:\d\d$/);
  expect(truth).not.toContain((await corner.getAttribute('aria-label'))!.slice(-5));
});

test('a wall display without "Coming up" still gives its last update when an outage runs past midnight', async ({ server, gateway, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const res = await admin.page.request.patch('/api/settings', { data: { display: { panels: ['clock', 'today'] } } });
  expect(res.ok(), await res.text()).toBe(true);

  const { page } = await newDevice({ portrait: true, through: gateway });
  // Late in the evening: 22:50 in winter, 23:50 in summer.
  await page.clock.install({ time: new Date(`${londonToday()}T22:50:00Z`) });
  await pairWallDisplay(admin.page, page, person.pin);
  const corner = page.locator('.wd-update');
  await expect(corner).toHaveAccessibleName(/^Last updated \d\d:\d\d$/);
  await expect(page.getByText(/Nothing (planned|in the diary)/).first()).toBeVisible();

  gateway.become('502');
  await expect(async () => {
    await page.clock.fastForward(15_000);
    await expect(corner).toHaveAccessibleName(/^Calendar delayed · Last updated \d\d:\d\d$/, { timeout: 1_000 });
  }).toPass({ timeout: 30_000 });

  await page.clock.fastForward('01:20:00');
  await expect(corner).toHaveAccessibleName(/^Calendar unavailable · Last updated \w{3} \d+ \w{3} 2[23]:5\d$/);
});

test('a wall display takes a new version by itself soon after Homewick restarts', async ({ server, gateway, newDevice }) => {
  test.setTimeout(150_000);
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const { page } = await newDevice({ portrait: true, through: gateway, serviceWorker: true });
  await pairWallDisplay(admin.page, page, person.pin);
  await settleServiceWorker(page);
  await page.evaluate(() => void ((window as { oldPage?: boolean }).oldPage = true));

  gateway.newVersion();
  gateway.become('502');
  await page.waitForTimeout(4_000);
  gateway.become('open');
  await page.waitForFunction(() => !(window as { oldPage?: boolean }).oldPage && document.querySelector('.wd') !== null, undefined, { timeout: 60_000 });
  // The new version is in charge, with nothing left waiting.
  const versions = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return { waiting: reg?.waiting !== null, active: reg?.active?.state };
  });
  expect(versions).toEqual({ waiting: false, active: 'activated' });
});
