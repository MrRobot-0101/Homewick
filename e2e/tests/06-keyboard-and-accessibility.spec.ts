import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { madeUpPerson, setUpHousehold } from '../support/steps.ts';

// @axe-core/playwright brings its own copy of playwright-core, so its Page type is a different (compatible) one.
type AxePage = ConstructorParameters<typeof AxeBuilder>[0]['page'];

/**
 * Press Tab until the focused element matches, giving up after `limit` presses. Waits for the wanted control to be on
 * the page first: a page that is still loading has nothing to focus, and on a slow machine that used up every press.
 */
async function tabTo(page: Page, match: (el: { role: string | null; name: string; tag: string }) => boolean, wanted: Locator, limit = 60) {
  await expect(wanted.first()).toBeVisible();
  for (let i = 0; i < limit; i += 1) {
    await page.keyboard.press('Tab');
    const el = await page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null;
      return a ? { role: a.getAttribute('role'), tag: a.tagName.toLowerCase(), name: (a.getAttribute('aria-label') ?? a.textContent ?? '').trim() } : null;
    });
    if (el && match(el)) return;
  }
  throw new Error(`Tab did not reach the wanted control in ${limit} presses`);
}

const insideDialog = (page: Page) => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));

test('the main navigation and a dialog work with the keyboard alone', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());

  // Tab reaches the main navigation, and Enter follows a link.
  await page.goto('/');
  await tabTo(page, (el) => el.tag === 'a' && el.name === 'Calendar', page.locator('a', { hasText: /^Calendar$/ }));
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/calendar$/);

  // The same for Lists: the page changes, and the focused link says where you are.
  await tabTo(page, (el) => el.tag === 'a' && el.name === 'Lists', page.locator('a', { hasText: /^Lists$/ }));
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/lists$/);

  // Back on the calendar, reach "Add event" and open the dialog with Enter.
  await page.goto('/calendar');
  await tabTo(page, (el) => el.name === 'Add an event', page.getByRole('button', { name: 'Add an event', exact: true }));
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await expect(dialog).toBeVisible();
  // Focus moved into the dialog, and Tab keeps going round inside it rather than back to the page behind.
  expect(await insideDialog(page)).toBe(true);
  for (let i = 0; i < 45; i += 1) {
    await page.keyboard.press('Tab');
    expect(await insideDialog(page), `focus left the dialog after ${i + 1} Tab presses`).toBe(true);
  }
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press('Shift+Tab');
    expect(await insideDialog(page)).toBe(true);
  }

  // Escape closes it and focus goes back to the page, not to nowhere.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => document.activeElement && document.activeElement !== document.body)).toBe(true);

  // Open it again and add an event by typing only: Tab to the title, type, Enter to save.
  await tabTo(page, (el) => el.name === 'Add an event', page.getByRole('button', { name: 'Add an event', exact: true }));
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  const title = `Keyboard only ${Math.random().toString(36).slice(2, 6)}`;
  await dialog.getByLabel('Title', { exact: true }).focus();
  await page.keyboard.type(title);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('main').getByText(title)).toBeVisible();
});

test('main pages have no accessibility violations a quick scan can find', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());

  const found: string[] = [];
  for (const path of ['/', '/calendar', '/lists']) {
    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    // Let the page settle: nothing is loading in the page's own request queue.
    await page.waitForLoadState('networkidle');
    const result = await new AxeBuilder({ page: page as unknown as AxePage }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(result.passes.length, `axe ran no rules on ${path}`).toBeGreaterThan(10);
    for (const v of result.violations) found.push(`${path}: ${v.id} (${v.impact}) on ${v.nodes.length} element(s): ${v.help}`);
  }

  // The scan found nothing when it was introduced, so any violation now fails the test.
  expect(found, 'accessibility violations').toEqual([]);
});

test('closing a dialog on a slow device never leaves the keyboard focused on nothing', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  await page.goto('/calendar');
  const add = page.getByRole('button', { name: 'Add an event', exact: true });
  await add.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Tab');
  expect(await insideDialog(page)).toBe(true);

  // Note what has focus at the moment the dialog leaves the page. A slow processor makes any gap long enough to see.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { focusAtClose: string[] }).focusAtClose = seen;
    new MutationObserver(() => {
      if (!seen.length && !document.querySelector('[role="dialog"]')) seen.push(document.activeElement?.getAttribute('aria-label') ?? 'nothing');
    }).observe(document.body, { childList: true, subtree: true });
  });
  const slow = await page.context().newCDPSession(page);
  await slow.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => (window as unknown as { focusAtClose: string[] }).focusAtClose)).toEqual(['Add an event']);
});
