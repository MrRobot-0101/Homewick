/** Seasonal artwork on the wall display: behind everything, gone when it should be, and still unless asked. */
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import sharp from 'sharp';
import { fakeWeather, fillHousehold, londonAt, setDisplay } from '../support/season-home.ts';
import { test, expect } from '../support/fixtures.ts';
import { londonToday, madeUpPerson, pairWallDisplay, setUpHousehold } from '../support/steps.ts';

type AxePage = ConstructorParameters<typeof AxeBuilder>[0]['page'];
const season = (page: Page) => page.locator('.wd-season');
const pieces = (page: Page) => page.locator('.wd-drift > i');
const moving = (page: Page) => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && /^wd-drift/.test((a as CSSAnimation).animationName ?? '')).length);
/**
 * To the start of a minute that has movement (one in five), whatever the time now. A jump, as when a screen wakes up:
 * played through at speed, the seconds the display gives the server to answer are over before it can, so the display
 * thinks it is offline, and then nothing falls.
 */
const toDrift = async (page: Page) => page.clock.fastForward(await page.evaluate(() => (5 - (Math.floor(Date.now() / 60_000) % 5)) * 60_000 - (Date.now() % 60_000) + 1_500));

/** The biggest difference in any colour of any pixel, 0 to 255. A repaint can round a few pixels the other way, by one. */
async function furthestApart(a: Buffer, b: Buffer): Promise<number> {
  const [x, y] = await Promise.all([a, b].map((png) => sharp(png).removeAlpha().raw().toBuffer()));
  expect(x!.length).toBe(y!.length);
  return x!.reduce((most, v, i) => Math.max(most, Math.abs(v - y![i]!)), 0);
}

test('off, the board is exactly as it was, and a theme changes nothing on or inside a panel', async ({ server, newDevice }) => {
  test.setTimeout(150_000);
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  await setDisplay(admin.page, { nightStart: '03:00', nightEnd: '03:01', slideshowSeconds: 3600, theme: 'light' });
  const { page } = await newDevice({ portrait: true });
  await page.clock.install({ time: londonAt('10:42') });
  await fakeWeather(page);
  await pairWallDisplay(admin.page, page, person.pin);
  await fillHousehold(admin.page);
  await expect(page.locator('.wd-slide__img').first()).toBeVisible();
  await expect(page.getByText('Washing-up liquid')).toBeVisible();
  await expect(season(page)).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' }); // so that no fade is caught half way
  await page.clock.pauseAt(londonAt('10:50'));
  await expect(page.locator('.wd-clock__time')).toHaveText('10:50');
  const boxes = () => page.evaluate(() => Array.from(document.querySelectorAll('.wd-panel, .wd-clock, .wd-update')).map((el) => JSON.stringify(el.getBoundingClientRect())));
  // The clock stands still for the pictures, so a change needs a moment of it to arrive.
  const arrives = (what: Locator, count: number) =>
    expect(async () => {
      await page.clock.runFor(500);
      await expect(what).toHaveCount(count, { timeout: 500 });
    }).toPass({ timeout: 15_000 });
  // The photo without its rounded corners, where the board shows.
  const frame = (await page.locator('.wd-panel--photos').boundingBox())!;
  const clip = { x: Math.ceil(frame.x) + 40, y: Math.ceil(frame.y) + 40, width: Math.floor(frame.width) - 80, height: Math.floor(frame.height) - 80 };
  const photo = () => page.screenshot({ clip });
  await expect(page.locator('.wd-slide')).toHaveCSS('opacity', '1'); // the photo's own fade
  const [board, before, picture] = [await page.screenshot(), await boxes(), await photo()];

  for (const mode of ['christmas', 'summer', 'st-davids']) {
    await setDisplay(admin.page, { seasonal: { mode } });
    await arrives(page.locator(`[data-season="${mode}"]`), 1);
    expect(await boxes()).toEqual(before);
    expect((await photo()).equals(picture)).toBe(true);
    // Nothing on the board is under the artwork, anywhere.
    const hit = await page.evaluate(() => {
      const found: string[] = [];
      for (let x = 4; x < innerWidth; x += 24) for (let y = 4; y < innerHeight; y += 24) if (document.elementFromPoint(x, y)?.closest('.wd-season')) found.push(`${x},${y}`);
      return found;
    });
    expect(hit).toEqual([]);
  }
  await setDisplay(admin.page, { seasonal: { mode: 'off' } });
  await arrives(season(page), 0);
  expect(await furthestApart(await page.screenshot(), board)).toBeLessThanOrEqual(1);
});

test('automatic changes at the household’s midnight, also with the server away, and goes when the season is over', async ({ server, gateway, newDevice }) => {
  test.setTimeout(150_000);
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  await setDisplay(admin.page, { seasonal: { mode: 'automatic' }, nightStart: '03:00', nightEnd: '03:01' });
  // A screen set to another time zone still goes by the household's.
  const { page } = await newDevice({ portrait: true, through: gateway, timezoneId: 'America/New_York' });
  await page.clock.install({ time: londonAt('23:57', '2027-01-05') });
  await pairWallDisplay(admin.page, page, person.pin);
  await expect(page.locator('[data-season="christmas"]')).toBeVisible();
  gateway.become('502');
  await page.clock.runFor('02:00');
  await expect(page.locator('[data-season="christmas"]')).toBeVisible();
  await page.clock.runFor('02:00');
  await expect(page.locator('[data-season="winter"]')).toBeVisible();
  await expect(season(page)).toHaveCount(1);
  gateway.become('open');

  await page.clock.setSystemTime(londonAt('23:59', '2027-01-31'));
  await page.clock.runFor('02:00');
  await expect(season(page)).toHaveCount(0);

  // Halloween, unless the family does not keep it: then it is autumn.
  await page.clock.setSystemTime(londonAt('12:00', '2027-10-31'));
  await page.clock.runFor('02:00');
  await expect(page.locator('[data-season="halloween"]')).toBeVisible();
  await setDisplay(admin.page, { seasonal: { themes: ['autumn', 'winter'] } });
  await expect(page.locator('[data-season="autumn"]')).toBeVisible();
});

test('snow only falls when asked, briefly, and never at night, offline, out of sight or with reduced motion', async ({ server, gateway, newDevice }) => {
  test.setTimeout(180_000);
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  await setDisplay(admin.page, { seasonal: { mode: 'christmas' }, nightStart: '21:00', nightEnd: '06:00' });
  const { page } = await newDevice({ portrait: true, through: gateway });
  await page.clock.install({ time: londonAt('14:01') });
  await pairWallDisplay(admin.page, page, person.pin);
  await expect(season(page)).toBeVisible();
  await toDrift(page);
  await expect(pieces(page)).toHaveCount(0);

  await setDisplay(admin.page, { seasonal: { movement: true } });
  await toDrift(page);
  await expect(pieces(page)).toHaveCount(10);
  await expect.poll(() => moving(page)).toBe(10);
  const size = () => page.evaluate(() => document.querySelectorAll('.wd-season *').length);
  const most = await size();
  // The next minute they are off the page, not just out of sight.
  await page.clock.fastForward('01:00');
  await expect(page.locator('.wd-offline')).toHaveCount(0);
  await expect(pieces(page)).toHaveCount(0);

  // Hour after hour and theme after theme, there is never more than one lot.
  for (const mode of ['winter', 'easter', 'autumn', 'christmas', 'halloween', 'christmas']) {
    await setDisplay(admin.page, { seasonal: { mode } });
    await expect(page.locator(`[data-season="${mode}"]`)).toBeVisible();
    await toDrift(page);
    await expect(pieces(page)).toHaveCount(10);
    await expect(season(page)).toHaveCount(1);
  }
  expect(await size()).toBe(most);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(pieces(page)).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(pieces(page)).toHaveCount(10);

  const hide = (hidden: boolean) =>
    page.evaluate((h) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await hide(true);
  await expect(pieces(page)).toHaveCount(0);
  await hide(false);
  await expect(pieces(page)).toHaveCount(10);

  // Offline: the red dot shows and the snow is gone; the artwork stays. Back again: so is the snow.
  gateway.become('502');
  await expect(async () => {
    await page.clock.fastForward(15_000);
    await expect(page.locator('.wd-offline')).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await toDrift(page);
  await expect(pieces(page)).toHaveCount(0);
  await expect(season(page)).toBeVisible();
  gateway.become('open');
  await expect(async () => {
    await page.clock.fastForward(15_000);
    await expect(page.locator('.wd-offline')).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 40_000 });
  await toDrift(page);
  await expect(pieces(page)).toHaveCount(10);

  // Night: the dimmed board keeps its artwork, still. The night clock is a clock on black.
  await page.clock.setSystemTime(londonAt('21:03'));
  await page.clock.fastForward('01:00');
  await expect(page.locator('.wd--night')).toBeVisible();
  await toDrift(page);
  await expect(page.locator('.wd-offline')).toHaveCount(0);
  await expect(pieces(page)).toHaveCount(0);
  await expect(season(page)).toBeVisible();
  await setDisplay(admin.page, { nightView: 'clock' });
  await expect(page.locator('.wd--resting')).toBeVisible();
  await expect(season(page)).toHaveCount(0);
  await expect(page.locator('.wd')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
});

test('touch works as before with a theme up, and movement waits while somebody is using the screen', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  await setDisplay(admin.page, { seasonal: { mode: 'winter', movement: true }, nightStart: '03:00', nightEnd: '03:01' });
  const second = await admin.page.request.post('/api/members', { data: { name: 'Robin', role: 'child', color: '#3e8e5a', parentPin: person.pin } });
  expect(second.ok(), await second.text()).toBe(true);
  const chore = await admin.page.request.post('/api/chores', { data: { title: 'Lay the table', rrule: 'FREQ=DAILY', startDate: londonToday() } });
  expect(chore.ok()).toBe(true);
  const { page } = await newDevice({ portrait: true, touch: true });
  await page.clock.install({ time: londonAt('14:01') });
  await pairWallDisplay(admin.page, page, person.pin);
  await toDrift(page);
  await expect(pieces(page)).toHaveCount(10);
  await page.locator('.wd-chore', { hasText: 'Lay the table' }).tap();
  const who = page.getByRole('dialog', { name: 'Who did it?' });
  await expect(who).toBeVisible();
  await expect.poll(() => moving(page)).toBe(0);
  const serious = await new AxeBuilder({ page: page as unknown as AxePage }).include('.wd').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(serious.violations.map((v) => v.id)).toEqual([]);
  await who.getByRole('button', { name: person.name }).tap();
  await expect(who).toBeHidden();
  await expect(page.locator('.wd-chore.is-done', { hasText: 'Lay the table' })).toBeVisible();
});

test('an admin chooses it in Settings, for the household and for one screen', async ({ server, newDevice }) => {
  test.setTimeout(150_000);
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const screen = await newDevice({ portrait: true });
  await screen.page.clock.install({ time: londonAt('12:00', '2027-10-31') });
  await pairWallDisplay(admin.page, screen.page, person.pin);
  const page = admin.page;
  await page.goto('/settings/display');
  const artwork = page.getByRole('combobox', { name: 'Seasonal artwork' });
  await expect(artwork).toHaveValue('off');
  await expect(page.getByRole('checkbox', { name: /^Christmas/ })).toHaveCount(0);
  await artwork.selectOption('automatic');
  await expect(screen.page.locator('[data-season="halloween"]')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /^Christmas 1 December to 5 January/ })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: /^St David’s Day 1 March/ })).not.toBeChecked();
  await page.locator('label', { has: page.getByRole('checkbox', { name: /^Halloween/ }) }).click();
  await expect(screen.page.locator('[data-season="autumn"]')).toBeVisible();
  const axe = await new AxeBuilder({ page: page as unknown as AxePage }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);

  // Boxes ticked one after another, with the first answer back before the second.
  const box = (name: RegExp) => page.getByRole('checkbox', { name });
  const tick = (name: RegExp) => page.locator('label', { has: box(name) }).click();
  let saves = 0;
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() === 'PATCH' && ++saves === 2) await held;
    await route.continue();
  });
  const first = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/api/settings'));
  await tick(/^Spring/);
  await tick(/^Summer/);
  await first;
  await expect(box(/^Spring/)).not.toBeChecked();
  await expect(box(/^Summer/)).not.toBeChecked();
  await tick(/^Easter/);
  release();
  await expect(page.getByText('Saved', { exact: true }).first()).toBeVisible();
  await page.unroute('**/api/settings');
  await page.reload();
  for (const name of [/^Spring/, /^Summer/, /^Easter/, /^Halloween/]) await expect(box(name)).not.toBeChecked();
  await expect(box(/^Autumn/)).toBeChecked();

  // One screen by date while the household has it off: the list of what to show is still there.
  await page.getByRole('button', { name: 'Set up Hall display' }).click();
  await page.getByRole('dialog').getByText('Same seasonal appearance as the other displays').click();
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Seasonal artwork' })).toHaveValue('automatic');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await artwork.selectOption('off');
  await expect(box(/^Autumn/)).toBeChecked();
  await expect(screen.page.locator('[data-season="autumn"]')).toBeVisible();

  // One screen without it.
  await page.getByRole('button', { name: 'Set up Hall display' }).click();
  const dialog = page.getByRole('dialog', { name: 'Set up Hall display' });
  await dialog.getByRole('combobox', { name: 'Seasonal artwork' }).selectOption('off');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(season(screen.page)).toHaveCount(0);

  // The preview shows any theme, whatever the date and the setting.
  await page.goto('/display?season=bonfire');
  await expect(page.locator('[data-season="bonfire"]')).toBeVisible();
  // On a phone the board scrolls and the artwork stays.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.wd--compact > .wd-season')).toHaveCount(1);
  await expect(season(page)).toHaveCount(1);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/display?season=nonsense');
  await expect(page.locator('.wd-clock').first()).toBeVisible();
  await expect(season(page)).toHaveCount(0);
});
