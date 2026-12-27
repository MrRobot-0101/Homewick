import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { SEARCH_INDEX } from '../../web/src/features/settings/searchIndex.ts';
import { expect, test } from '../support/fixtures.ts';
import { madeUpPerson, setUpHousehold } from '../support/steps.ts';

/** The search box in Settings: finding a setting, and landing on it, with a keyboard, on a phone and with no connection. */

// @axe-core/playwright brings its own copy of playwright-core, so its Page type is a different (compatible) one.
type AxePage = ConstructorParameters<typeof AxeBuilder>[0]['page'];

const box = (page: Page) => page.getByRole('searchbox', { name: 'Find a setting' });
const results = (page: Page) => page.getByRole('list', { name: 'Settings found' }).getByRole('link');
const marked = (page: Page) => page.locator('[data-found]');
const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const by = el.getAttribute('aria-labelledby');
    return el.getAttribute('aria-label') ?? (by ? document.getElementById(by)?.textContent?.trim() : el.textContent?.trim());
  });

async function expectNoViolations(page: Page) {
  const result = await new AxeBuilder({ page: page as unknown as AxePage }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map((v) => `${v.id} on ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);
}

test('with the keyboard: type an everyday word, choose a result, and land on the setting', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  await page.goto('/settings/profile');

  await box(page).focus();
  await page.keyboard.type('dark');
  await expect(results(page).first()).toHaveAccessibleName('Light or dark in Appearance');
  await expect(page.getByRole('status').filter({ hasText: /^\d+ settings found$/ })).toBeAttached();
  await expectNoViolations(page);

  // Down to the second result and back up to the first; Enter opens it.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(results(page).nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/settings\/appearance$/);
  await expect(marked(page)).toHaveAccessibleName('Light or dark');
  await expect(marked(page)).toBeInViewport();
  expect(await focused(page)).toBe('Light or dark');
  await expectNoViolations(page);
  // Marked for a moment only.
  await expect(marked(page)).toHaveCount(0);

  // Enter in the box opens the best match. A switch gets the focus itself, ready to change.
  await box(page).fill('photo movement');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/settings\/display$/);
  await expect(page.getByRole('switch', { name: 'Gentle photo movement' })).toBeFocused();
  await expect(marked(page)).toBeInViewport();

  // Escape empties the box and brings the menu back.
  await box(page).focus();
  await page.keyboard.press('Escape');
  await expect(box(page)).toHaveValue('');
  await expect(box(page)).toBeFocused();
  await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: /^Bin days/ })).toBeVisible();

  await box(page).fill('zebra');
  await expect(page.getByText('Nothing found for “zebra”.')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'No settings found' })).toBeAttached();
});

for (const from of ['the box', 'a result']) {
  test(`holding Enter in ${from} opens the setting but does not press its switch`, async ({ server, newDevice }) => {
    const { page } = await newDevice();
    await setUpHousehold(page, server, madeUpPerson());
    const saved: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PUT' && r.url().endsWith('/api/notifications/prefs')) saved.push(r.postData() ?? '');
    });
    await page.goto('/settings/profile');
    const trips = page.getByRole('switch', { name: 'Trips', exact: true });
    await box(page).fill('trips');
    await expect(results(page).first()).toHaveAccessibleName('Trips in Notifications');
    await (from === 'the box' ? box(page) : results(page).first()).focus();

    // Playwright sends the second and later "down" of a key as repeats, as a keyboard does while the key is held.
    await page.keyboard.down('Enter');
    // Once with a repeat while the page is still opening (it must not call off the jump), once only after landing.
    if (from === 'a result') await page.keyboard.down('Enter');
    await expect(trips).toBeFocused();
    for (let i = 0; i < 3; i += 1) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    // Time for a change to have been saved.
    await page.waitForTimeout(500);
    expect(saved).toEqual([]);
    await expect(trips).toHaveAttribute('aria-checked', 'true');

    // Once the key has been let go, Enter presses the switch as usual.
    await page.keyboard.press('Enter');
    await expect(trips).toHaveAttribute('aria-checked', 'false');
    await expect.poll(() => saved.length).toBe(1);
  });
}

test('on a phone: a result opens its page at the setting, and Back returns to the results', async ({ server, newDevice }) => {
  const { page } = await newDevice({ touch: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await setUpHousehold(page, server, madeUpPerson());
  await page.goto('/settings');

  await box(page).fill('PIN');
  await expect(results(page).first()).toHaveAccessibleName('PIN in Me');
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page is wider than the screen').toBeLessThanOrEqual(390);
  await expectNoViolations(page);
  await results(page).first().tap();
  await expect(page).toHaveURL(/\/settings\/profile$/);
  await expect(marked(page)).toHaveAccessibleName('PIN');
  await expect(marked(page)).toBeInViewport({ ratio: 0.9 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.goBack();
  await expect(box(page)).toHaveValue('PIN');
  await results(page).first().tap();
  await expect(marked(page)).toHaveAccessibleName('PIN');

  // Going forward to it again later leaves the page where the person had it.
  await page.goBack();
  await page.goForward();
  await expect(page.getByRole('heading', { level: 1, name: 'Me' })).toBeVisible();
  await expect(marked(page)).toHaveCount(0);

  // A setting folded away under "More options" is opened out.
  await page.goBack();
  await box(page).fill('location history');
  await results(page).first().tap();
  await expect(page.getByLabel("Keep each person's latest position for at most")).toBeInViewport();
});

test('a grown-up who is not an admin is not offered admin settings', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  // The screens go by what the server says about who is signed in.
  await page.route('**/api/auth/status', async (route) => {
    const status = await (await route.fetch()).json();
    status.session.role = status.session.member.role = 'adult';
    await route.fulfill({ json: status });
  });
  await page.goto('/settings/profile');
  await box(page).fill('backup');
  await expect(results(page)).toHaveCount(1);
  await expect(results(page)).toHaveAccessibleName(/^About Homewick/);
  await box(page).fill('timezone');
  await expect(page.getByText('Some settings are only for a family admin')).toBeVisible();
});

test('without a connection the search still works, on the app’s saved copies', async ({ server, gateway, newDevice }) => {
  const { page } = await newDevice({ through: gateway, serviceWorker: true });
  await setUpHousehold(page, server, madeUpPerson());
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  // Once with a connection, so the app has what it needs saved.
  await page.goto('/settings/profile');
  await box(page).fill('week starts');
  await expect(results(page).filter({ hasText: 'Week starts on' })).toBeVisible();
  await page.waitForLoadState('networkidle').catch(() => undefined);

  gateway.become('cut');
  await page.reload();
  await box(page).fill('week starts');
  await expect(results(page).filter({ hasText: 'Week starts on' })).toBeVisible();
  await box(page).fill('dark mode');
  await page.keyboard.press('Enter');
  await expect(marked(page)).toHaveAccessibleName('Light or dark');
});

test('every setting in the list is where the search says it is', async ({ server, newDevice }) => {
  test.setTimeout(240_000);
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  // With Ember on, and with Plus (the screens believe what the server reports), so that nothing is left out.
  const { consent } = await (await page.request.get('/api/admin/ember')).json();
  const on = await page.request.post('/api/admin/ember/consent', { data: { version: consent.disclaimerVersion, accept: true, enable: true } });
  expect(on.ok(), await on.text()).toBe(true);
  await page.route('**/api/licence', async (route) => {
    const licence = await (await route.fetch()).json();
    for (const feature of Object.keys(licence.features)) licence.features[feature] = 'full';
    await route.fulfill({ json: licence });
  });
  /** Not on the page of a brand new, self-hosted household: each needs something set up first. */
  const NEEDS_MORE = ['Children’s location sharing', 'Backups kept', 'One-off changes (like bank holidays)'];
  // What needs a plan, a key on the server or something connected is not on offer here, so the search leaves it out (search.test.ts).
  const view = await (await page.request.get('/api/integrations')).json();
  const offered = new Set(['calendar-links', 'pictures', ...[...view.connections, ...view.sources, ...view.lookups].map((x: { id: string }) => x.id)]);
  const missing: string[] = [];
  let looked = 0;
  for (const [slug, { settings }] of Object.entries(SEARCH_INDEX)) {
    for (const s of settings) {
      if (s.hosting === 'cloud' || s.at === null || NEEDS_MORE.includes(s.title) || (s.offer && !offered.has(s.offer))) continue;
      if (looked === 0) await page.goto('/settings/profile');
      await box(page).fill(s.title);
      const hit = results(page).and(page.locator(`[href="/settings/${slug}"]`)).filter({ has: page.getByText(s.title, { exact: true }) });
      if ((await hit.count()) !== 1) {
        missing.push(`${slug}: ${s.title} (${await hit.count()} results)`);
        continue;
      }
      await hit.click();
      looked += 1;
      const labels = typeof s.at === 'object' ? s.at : [s.at ?? s.title];
      const landed = () => marked(page).evaluateAll((all) => all.map((el) => `${el.getAttribute('aria-label') ?? ''} ${el.textContent}`));
      const there = expect.poll(async () => (await landed()).some((t) => labels.some((l) => t.includes(l))), { timeout: 9_000 }).toBe(true);
      await there.catch(() => missing.push(`${slug}: ${s.title} (not on the page)`));
    }
  }
  expect(looked).toBeGreaterThan(60);
  expect(missing).toEqual([]);
});
