import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures.ts';
import { CLOUD_ENV } from '../support/server.ts';
import { approveWaitingDevice, madeUpPerson, makeInviteLink, setUpHousehold, todayGreeting } from '../support/steps.ts';

/** Settings → Integrations: only what this household can connect or choose, for the kind of Homewick it is. */

type AxePage = ConstructorParameters<typeof AxeBuilder>[0]['page'];

/** Words for whoever runs Homewick, which a household should never meet here. */
const INTERNAL = /api key|client (id|secret)|licen[cs]ed|agreement|withdrawn|commercial|HOMEWICK_|\.env|PUBLIC_URL|pangolin|proxy|skiddle|wowcher|awin|overpass|catalogue|blackpool|lancashire/i;

const main = (page: Page) => page.getByRole('main');
const search = (page: Page) => page.getByRole('searchbox', { name: 'Find a setting' });

async function openIntegrations(page: Page) {
  await page.goto('/settings/integrations');
  await expect(page.getByRole('heading', { level: 1, name: 'Integrations' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Privacy and preferences' })).toBeVisible();
}

for (const [where, env] of [['a server of your own', {}], ['Homewick Cloud', CLOUD_ENV]] as const) {
  test.describe(where, () => {
    test.use({ serverEnv: env });

    test('a new household sees no faults, no keys and nothing it cannot use', async ({ server, newDevice }) => {
      const { page } = await newDevice();
      await setUpHousehold(page, server, madeUpPerson());
      await openIntegrations(page);
      await expect(main(page)).not.toContainText(INTERNAL);
      await expect(main(page)).not.toContainText(/problem|needs attention|unavailable|not working/i);
      await expect(main(page).locator('input[type="password"], input[type="text"], input[type="url"]')).toHaveCount(0);
      const axe = await new AxeBuilder({ page: page as unknown as AxePage }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(axe.violations.map((v) => v.id)).toEqual([]);

      // The search finds none of it either, and the diagnostics page leads back.
      for (const words of ['Ticketmaster', 'Google Calendar', 'Data providers', 'client secret', 'Pangolin']) {
        await search(page).fill(words);
        await expect(page.getByRole('list', { name: 'Settings found' }).getByRole('link', { name: / in (Integrations|Calendars)$/ })).toHaveCount(0);
      }
      for (const url of ['/settings/integrations/diagnostics', '/discover/sources']) {
        await page.goto(url);
        await expect(page).toHaveURL(/\/settings\/integrations$/);
      }
      // Asking the server directly says no more than the page.
      const asked = await page.evaluate(async () => Promise.all(['/api/admin/integrations', '/api/admin/providers', '/api/integrations', '/api/settings'].map(async (u) => { const r = await fetch(u); return { u, status: r.status, body: await r.text() }; })));
      expect(asked.map((a) => a.status)).toEqual([404, 404, 200, 200]);
      expect(asked[2]!.body).not.toMatch(INTERNAL);
    });
  });
}

test('a privacy choice is kept, and works from the search on a phone', async ({ server, newDevice }) => {
  const { page } = await newDevice({ touch: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await setUpHousehold(page, server, madeUpPerson());
  await openIntegrations(page);
  await page.getByRole('switch', { name: 'Maps' }).click();
  await expect(page.getByText('Maps switched off')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('switch', { name: 'Maps' })).not.toBeChecked();
  await expect(page.getByRole('switch', { name: 'Weather forecast' })).toBeChecked();
  // Nothing runs off the side of a phone, and there is a way back.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('link', { name: 'Settings', exact: true }).first().click();
  await expect(page).toHaveURL(/\/settings$/);
  await search(page).fill('maps');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('switch', { name: 'Maps' })).toBeFocused();
});

test.describe('with server diagnostics switched on', () => {
  test.use({ serverEnv: { HOMEWICK_DIAGNOSTICS: '1' } });

  test('whoever runs the server finds them on a page of their own', async ({ server, newDevice }) => {
    const { page } = await newDevice();
    await setUpHousehold(page, server, madeUpPerson());
    await openIntegrations(page);
    await expect(main(page)).not.toContainText(INTERNAL);
    await page.getByRole('link', { name: 'Server diagnostics' }).click();
    await expect(page.getByRole('heading', { name: 'Data providers' })).toBeVisible();
    // Withdrawn providers are gone from here too.
    await expect(main(page)).not.toContainText(/wowcher|Skiddle Events API/i);
  });
});

test('a child is not shown it', async ({ server, newDevice }) => {
  const admin = await newDevice();
  const person = madeUpPerson();
  await setUpHousehold(admin.page, server, person);
  const link = await makeInviteLink(admin.page, person.pin, 'Child');
  const child = await newDevice();
  await child.page.goto(link);
  await child.page.getByLabel('Your name').fill('Finn');
  await child.page.getByRole('button', { name: 'Join the family' }).click();
  await expect(child.page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
  await approveWaitingDevice(admin.page, person.pin);
  await expect(todayGreeting(child.page)).toBeVisible({ timeout: 30_000 });
  await child.page.goto('/settings');
  await expect(child.page.getByRole('navigation', { name: 'Settings' })).toBeVisible();
  await expect(child.page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: /^Integrations/ })).toHaveCount(0);
  const status = await child.page.evaluate(async () => (await fetch('/api/integrations')).status);
  expect(status).toBe(403);
});
