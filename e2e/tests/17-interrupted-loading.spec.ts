import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { londonToday, madeUpPerson, pairWallDisplay, setUpHousehold, todayGreeting } from '../support/steps.ts';

// Most browsers remember that a part failed and never ask for it again until the page is reloaded; the newest do not
// (web/src/lib/loadPart.ts). So these tests say what a person sees, which is the same in both: whether the page was
// reloaded on the way matters only where something typed could be lost, or where it could go round and round.

/** Drop the connection for the first `times` downloads of a file, as a change of network does. Counts every try. */
async function drop(page: Page, file: RegExp, times: number) {
  const seen = { tries: 0, left: times };
  await page.route(file, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    seen.tries += 1;
    return seen.left-- > 0 ? route.abort('connectionreset') : route.fallback();
  });
  return seen;
}

/** The app's own script or stylesheet, which the page itself names (some parts have a name like theirs). */
async function ownFile(url: string, ending: 'js' | 'css'): Promise<RegExp> {
  const name = new RegExp(`/assets/index-[\\w-]{8}\\.${ending}`).exec(await (await fetch(url)).text())![0];
  return new RegExp(`${name.replaceAll('.', '\\.')}$`);
}
/** The part of the app that holds one area. */
const part = (name: string, ending = 'js') => new RegExp(`/assets/${name}-[\\w-]{8}\\.${ending}$`);

const loads = (page: Page) => page.evaluate(() => performance.timeOrigin);
/** Counts how often the page is loaded from now on. */
function countLoads(page: Page) {
  const seen = { times: 0 };
  page.on('domcontentloaded', () => void (seen.times += 1));
  return seen;
}
const setupForm = (page: Page) => page.getByLabel('What should we call your household?');
const openLists = (page: Page) => page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Lists' }).click();
const lists = (page: Page) => page.getByRole('main').getByRole('heading', { level: 1, name: /Lists/ });
const sorry = (page: Page) => page.getByRole('alert').filter({ hasText: 'This page did not load' });

test('the app opens by itself after its script failed to download once', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  const script = await drop(page, await ownFile(server.url, 'js'), 1);
  await page.goto('/');
  await expect(setupForm(page)).toBeVisible({ timeout: 20_000 });
  expect(script.tries).toBe(2);
  // The next failure starts counting afresh.
  expect(await page.evaluate(() => sessionStorage.getItem('homewick-start-tries'))).toBeNull();
});

/** The small script that starts the app again, named first and last in the page. */
const boot = part('boot');

test('the app opens by itself after a change of network lost everything it was fetching', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  const files = [await drop(page, boot, 1), await drop(page, await ownFile(server.url, 'js'), 1), await drop(page, await ownFile(server.url, 'css'), 1)];
  await page.goto('/');
  await expect(setupForm(page)).toBeVisible({ timeout: 20_000 });
  expect(files.map((f) => f.left < 0)).toEqual([true, true, true]);
  // One reload, not one for each copy of the small script.
  expect(files[1]!.tries).toBe(2);
  expect(await page.evaluate(() => sessionStorage.getItem('homewick-start-tries'))).toBeNull();
});

test('an app that did start is never reloaded, whichever copy of the small script arrived', async ({ newDevice }) => {
  const { page } = await newDevice();
  await drop(page, boot, 1);
  await page.goto('/');
  await setupForm(page).fill('The Testers');
  const loaded = await loads(page);
  await page.waitForTimeout(5_000);
  expect(await loads(page)).toBe(loaded);
  await expect(setupForm(page)).toHaveValue('The Testers');
});

test('while its script keeps failing the page says so, and reloads less and less often', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  const script = await drop(page, await ownFile(server.url, 'js'), 1000);
  await page.goto('/');
  // After 2, then 5, then 15 seconds, and so on.
  await page.waitForTimeout(15_000);
  expect(script.tries).toBe(3);
  await expect(page.getByText(/^Homewick has not opened yet/)).toBeVisible();
  script.left = 0;
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect(setupForm(page)).toBeVisible();
});

test('a page waits for the server to come back before it reloads', async ({ gateway, newDevice }) => {
  const { page } = await newDevice({ through: gateway });
  const own = await ownFile(gateway.url, 'js');
  const script = await drop(page, own, 1);
  // The server goes away once the small script is there: without that, only the "Try again" link is left.
  const helper = page.waitForEvent('requestfinished', (request) => boot.test(request.url()));
  await page.route(own, async (route) => {
    if (script.tries === 0) {
      await helper;
      gateway.become('502');
    }
    await route.fallback();
  });
  await page.goto('/');
  await page.waitForTimeout(6_000);
  expect(script.tries).toBe(1);
  gateway.become('open');
  await expect(setupForm(page)).toBeVisible({ timeout: 25_000 });
});

test('the app gets its colours and layout after its stylesheet failed to download once', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  const styles = await drop(page, await ownFile(server.url, 'css'), 1);
  await page.goto('/');
  await expect(setupForm(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--radius-md'))).not.toBe('');
  expect(styles.tries).toBe(2);
});

test('a page of the app opens by itself, with its styles, after both failed to download once', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  const script = await drop(page, part('lists'), 1);
  const styles = await drop(page, part('lists', 'css'), 1);
  const reloads = countLoads(page);
  await openLists(page);
  await expect(lists(page)).toBeVisible();
  expect(reloads.times).toBeLessThanOrEqual(1);
  expect(script.tries).toBeGreaterThan(1);
  expect(styles.tries).toBeGreaterThan(1);
  expect(await page.evaluate(() => Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href*="/lists-"]')).map((l) => l.sheet!.cssRules.length > 0))).toEqual([true]);
});

test('two pages that each failed to download once, one soon after the other, both open by themselves', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  await drop(page, part('lists'), 1);
  await drop(page, part('chores'), 1);
  await openLists(page);
  await expect(lists(page)).toBeVisible();
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Chores' }).click();
  await expect(page.getByRole('main').getByRole('heading', { level: 1, name: /Chores/ })).toBeVisible();
});

test('a page that will not load is given one fresh start, then says so with a button that works', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  const script = await drop(page, part('lists'), 1000);
  const reloads = countLoads(page);
  await openLists(page);
  await expect(sorry(page)).toBeVisible({ timeout: 40_000 });
  // The server answered, so the browser itself might have been remembering the failure: one reload, and no more.
  expect(reloads.times).toBe(1);
  const { tries } = script;
  await page.waitForTimeout(5_000);
  expect(script.tries).toBe(tries);
  expect(reloads.times).toBe(1);
  // The rest of the app still works, and coming back tries again: it ends in the same message, not in more reloads.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Today' }).click();
  await expect(sorry(page)).toBeHidden();
  await openLists(page);
  await expect(sorry(page)).toBeVisible({ timeout: 40_000 });
  expect(reloads.times).toBeLessThanOrEqual(2);

  script.left = 0;
  await sorry(page).getByRole('button', { name: 'Try again' }).click();
  await expect(lists(page)).toBeVisible();
});

test('a page that will not load never reloads while somebody is typing', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  await page.goto('/settings/profile');
  const box = page.getByLabel('Name', { exact: true });
  await expect(box).toBeVisible();
  // They go on typing in the page they are leaving until its successor fails.
  let typing!: () => void;
  const typed = new Promise<void>((done) => (typing = done));
  await page.route(part('lists'), async (route) => {
    await typed;
    await route.abort('connectionreset');
  });
  const reloads = countLoads(page);
  await openLists(page);
  await box.fill('Morgana');
  typing();
  await page.waitForTimeout(4_000);
  await expect(box).toHaveValue('Morgana');
  await expect(sorry(page)).toBeVisible({ timeout: 20_000 });
  expect(reloads.times).toBe(0);
});

test('a page opens in a browser that remembers the failure until the page is reloaded', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  // As Safari does: every try fails, whatever the network does, until the page is loaded afresh.
  const script = await drop(page, part('lists'), 1000);
  await page.route(/\/lists$/, (route) => {
    if (route.request().isNavigationRequest()) script.left = 0;
    return route.fallback();
  });
  const loaded = await loads(page);
  await openLists(page);
  await expect(lists(page)).toBeVisible({ timeout: 40_000 });
  expect(await loads(page)).toBeGreaterThan(loaded);
});

test('a page that went with the old version opens in the new one', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  // Homewick was updated: the files this page knows are gone, until it is loaded again.
  const own = await ownFile(server.url, 'js');
  const gone = async (file: RegExp) => page.route(file, (route) => (updated ? route.fallback() : route.fulfill({ status: 404, json: { error: 'not_found', message: 'Not found' } })));
  let updated = false;
  await gone(own);
  await gone(part('lists'));
  await page.route(/\/lists$/, (route) => {
    if (route.request().isNavigationRequest()) updated = true;
    return route.fallback();
  });
  const at = Date.now();
  await openLists(page);
  await expect(lists(page)).toBeVisible();
  expect(updated).toBe(true);
  // At once: a file that is gone does not come back.
  expect(Date.now() - at).toBeLessThan(8_000);
});

for (const [how, takesOverAfterMs, failsFirst] of [['', 0, false], [', also when that takes a slow device 12 seconds', 12_000, false], [', also when the first request for that fails', 0, true]] as const) test(`an installed app whose copy of a page was lost moves to the new version${how}`, async ({ server, gateway, newDevice }) => {
  test.setTimeout(150_000);
  const { page } = await newDevice({ through: gateway, serviceWorker: true });
  await setUpHousehold(page, { ...server, url: gateway.url }, madeUpPerson());
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 30_000 });
  await page.reload();
  await expect(todayGreeting(page)).toBeVisible();
  const own = await ownFile(gateway.url, 'js');
  const lost = await page.evaluate(async () => {
    let n = 0;
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const key of await cache.keys()) if (/\/assets\/lists-[^/]*\.js/.test(key.url) && (await cache.delete(key))) n += 1;
    }
    return n;
  });
  expect(lost).toBe(1);
  // The browser keeps a copy of its own as well.
  await (await page.context().newCDPSession(page)).send('Network.clearBrowserCache');
  // The browser looks for a new worker itself soon after a page is loaded, and that must not be what helps here.
  if (failsFirst) await expect.poll(() => gateway.workerRequests(), { timeout: 20_000 }).toBeGreaterThan(1);
  gateway.newVersion(new RegExp(`${own.source}|${part('lists').source}`), takesOverAfterMs, failsFirst);
  const loaded = await loads(page);
  await openLists(page);
  await expect(lists(page)).toBeVisible({ timeout: 40_000 });
  expect(await loads(page)).toBeGreaterThan(loaded);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.waiting)).toBeNull();
});

test('a new version takes over although the page is asking for other things just as it asks for that', async ({ server, gateway, newDevice }) => {
  const { page } = await newDevice({ through: gateway, serviceWorker: true });
  await setUpHousehold(page, { ...server, url: gateway.url }, madeUpPerson());
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 30_000 });
  // Whether a request meets the old worker just as it stops is chance, so several new versions, one after another. (Chrome 161
  // no longer minds: from there on this passes without the wait in web/src/sw.ts too.)
  for (let version = 1; version <= 3; version++) {
    gateway.newVersion(undefined, version);
    const tookOver = await page.evaluate(async () => {
      const reg = (await navigator.serviceWorker.getRegistration())!;
      // Asked again each second: a check the browser had already begun can find nothing.
      for (let n = 0; !reg.waiting; n++) {
        if (n % 20 === 0) await reg.update();
        await new Promise((done) => setTimeout(done, 50));
      }
      const next = reg.waiting;
      next.postMessage({ type: 'SKIP_WAITING' });
      for (const until = Date.now() + 300; Date.now() < until; await new Promise((done) => setTimeout(done, 5))) void fetch('/api/health').catch(() => undefined);
      // This very worker is active and controls the page: one that was thrown away is not waiting any more either.
      const inCharge = () => next.state === 'activated' && reg.active === next && navigator.serviceWorker.controller === next;
      for (const until = Date.now() + 10_000; !inCharge() && Date.now() < until; ) await new Promise((done) => setTimeout(done, 50));
      return { state: next.state, active: reg.active === next, controlsPage: navigator.serviceWorker.controller === next, waiting: reg.waiting !== null };
    });
    expect(tookOver, `version ${version}`).toEqual({ state: 'activated', active: true, controlsPage: true, waiting: false });
  }
});

test.describe('a map inside a page', () => {
  // Once the map does load, the server asks the map service for its pictures and is refused.
  test.use({ expectedRefusals: ['tile.openstreetmap.org'] });

  test('that will not load leaves everything around it alone', async ({ server, newDevice }) => {
    const { page } = await newDevice();
    await setUpHousehold(page, server, madeUpPerson());
    const day = londonToday();
    const made = await page.request.post('/api/events', {
      data: {
        title: 'Museum trip',
        start: `${day}T10:00:00.000Z`,
        end: `${day}T12:00:00.000Z`,
        location: 'Trafalgar Square',
        place: { name: 'Trafalgar Square', address: 'Trafalgar Square, London', lat: 51.508, lon: -0.128, source: 'pin', osmRef: null },
      },
    });
    const map = await drop(page, part('PlaceMap'), 1000);
    await page.goto(`/calendar?event=${(await made.json()).id}`);
    const loaded = await loads(page);
    const details = page.getByRole('dialog');
    await expect(details.getByText('The map did not load')).toBeVisible({ timeout: 30_000 });
    const button = details.getByRole('button', { name: 'Try again' });
    await button.click();
    await expect(button).toBeDisabled();
    await expect(button).toBeEnabled({ timeout: 20_000 });
    // That try has failed too, and still only the map is missing.
    await expect(details.getByText('The map did not load')).toBeVisible();
    await expect(details.getByText('Trafalgar Square, London')).toBeVisible();
    map.left = 0;
    // The message says what to do in either kind of browser: try again and, if that does not help, reload the page.
    await expect(details.getByText(/^If trying again does not help, reload the page/)).toBeVisible();
    await button.click();
    const canvas = details.locator('.place-map__canvas');
    const helped = await canvas.waitFor({ timeout: 5_000 }).then(() => true, () => false);
    expect(await loads(page)).toBe(loaded);
    if (!helped) await page.reload();
    await expect(canvas).toBeVisible();
    await expect(details.getByText('The map did not load')).toBeHidden();
    await expect(details.getByRole('status').filter({ hasText: 'Map unavailable' })).toBeVisible({ timeout: 20_000 });
  });
});

test('a map that will not load loses nothing that is being typed', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  await drop(page, part('PlaceMap'), 1000);
  await page.goto('/calendar?new=1');
  await page.getByLabel('Title').fill('Picnic');
  const reloads = countLoads(page);
  await page.getByRole('button', { name: 'Find on map' }).click();
  const picker = page.getByRole('dialog', { name: 'Find on map' });
  await picker.getByRole('button', { name: 'Or drop a pin on the map' }).click();
  await expect(picker.getByText('The map did not load')).toBeVisible({ timeout: 30_000 });
  await picker.getByRole('button', { name: 'Try again' }).click();
  await page.waitForTimeout(3_000);
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel('Title')).toHaveValue('Picnic');
  expect(reloads.times).toBe(0);
});

test('a wall display keeps trying for its board, less and less often, and never shows an error', async ({ server, newDevice }) => {
  test.setTimeout(180_000);
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const { page } = await newDevice({ portrait: true });
  await pairWallDisplay(admin.page, page, person.pin);
  // The board is reloaded, as it is every few hours, and its part does not arrive for the next 40 seconds.
  const script = await drop(page, part('display'), 1000);
  const reloads = countLoads(page);
  const since = Date.now();
  await page.reload();
  const alerts: string[] = [];
  const wall = page.getByRole('heading', { name: /: wall display$/ });
  await expect(async () => {
    if (Date.now() - since > 40_000) script.left = 0;
    alerts.push(...(await page.getByRole('alert').allInnerTexts()));
    await expect(wall).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 110_000 });
  expect(script.left).toBeLessThanOrEqual(0);
  expect(alerts).toEqual([]);
  // The first is the reload above. The server answered all along, and still the page was not reloaded round and round.
  expect(reloads.times).toBeGreaterThan(2);
  expect(reloads.times).toBeLessThanOrEqual(6);
});
