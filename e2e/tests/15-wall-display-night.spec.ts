import sharp from 'sharp';
import type { Page } from '@playwright/test';
import { test, expect, type Device } from '../support/fixtures.ts';
import { confirmWithPin, londonToday, madeUpPerson, setUpHousehold, type Person } from '../support/steps.ts';

/** Today at this time in London, whatever the machine's own time zone is. */
function londonAt(time: string): Date {
  const utc = new Date(`${londonToday()}T${time}:00Z`);
  const shown = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(utc);
  const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
  return new Date(utc.getTime() - ((minutes(shown) - minutes(time) + 1440) % 1440) * 60_000);
}

/** The screen shows a code; the admin types it in with their PIN; the board appears. */
async function pair(admin: Page, screen: Page, person: Person) {
  await screen.goto('/');
  await screen.getByRole('button', { name: /Set up as a wall display/ }).click();
  const code = (await screen.locator('.auth__code').innerText()).trim();
  await admin.goto('/settings/devices');
  await admin.getByRole('button', { name: 'Pair a wall display' }).click();
  const dialog = admin.getByRole('dialog', { name: /^Pair a wall display/ });
  await dialog.getByLabel('Code').fill(code);
  await dialog.getByPlaceholder('Kitchen display').fill('Hall display');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await confirmWithPin(admin, /^Pair this wall display/, person.pin, 'Pair');
  await expect(screen.getByRole('heading', { name: /wall display/ })).toBeVisible({ timeout: 30_000 });
}

async function addPhotos({ page }: Device, count: number) {
  const album = await (await page.request.post('/api/albums', { data: { title: 'Seaside' } })).json();
  for (let i = 0; i < count; i++) {
    const buffer = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: { r: 40 * i, g: 120, b: 200 } } }).jpeg().toBuffer();
    const res = await page.request.post(`/api/albums/${album.id}/photos`, { multipart: { photos: { name: `${i}.jpg`, mimeType: 'image/jpeg', buffer } } });
    expect(res.ok()).toBe(true);
  }
}

async function setDisplay({ page }: Device, display: Record<string, unknown>) {
  const res = await page.request.patch('/api/settings', { data: { display } });
  expect(res.ok()).toBe(true);
}

/** Animations still running that will never end by themselves, or are moving a photo. */
const endless = (page: Page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.playState === 'running' && (a.effect?.getTiming().iterations === Infinity || /^wd-kb-/.test((a as CSSAnimation).animationName ?? '')))
      .map((a) => (a as CSSAnimation).animationName),
  );

test('at night a paired display takes the photos down, and brings them back in the morning', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  await addPhotos(admin, 3);
  await setDisplay(admin, { nightStart: '21:00', nightEnd: '21:30' });

  const screen = await newDevice({ portrait: true });
  await screen.page.clock.install({ time: londonAt('20:55') });
  await pair(admin.page, screen.page, person);
  const slide = screen.page.locator('.wd-slide__img').first();
  const today = screen.page.getByText(/Nothing (planned|in the diary)/).first();
  await expect(slide).toBeVisible();
  // Still, unless the household asks for movement, and no larger than the panel needs.
  expect(await endless(screen.page)).toEqual([]);
  await expect(slide).toHaveAttribute('src', /\/medium$/);

  const media: string[] = [];
  screen.page.on('request', (r) => r.url().includes('/media/') && media.push(r.url()));
  await screen.page.clock.fastForward('06:00');
  await expect(screen.page.locator('.wd--night')).toBeVisible();
  await expect(slide).toBeHidden();
  await expect(today).toBeVisible();
  media.length = 0;
  await screen.page.clock.runFor('05:00');
  expect(media).toEqual([]);

  // The night ends: the photos are back, and the board has asked for everything afresh.
  const asked: string[] = [];
  screen.page.on('request', (r) => asked.push(new URL(r.url()).pathname));
  await screen.page.clock.fastForward('26:00');
  await expect(screen.page.locator('.wd--night')).toBeHidden();
  await expect(slide).toBeVisible();
  await expect.poll(() => asked).toEqual(expect.arrayContaining(['/api/events', '/api/photos/slideshow', '/api/settings']));

  // Movement is there for a household that wants it, at once, and reduced motion still wins.
  await setDisplay(admin, { photoMovement: true });
  await expect.poll(() => endless(screen.page)).not.toEqual([]);
  await screen.page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => endless(screen.page)).toEqual([]);
});

test('the night clock keeps urgent bins up, and a touch shows the board for a minute', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const tomorrow = new Date(Date.parse(`${londonToday()}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const bin = await admin.page.request.post('/api/bins', { data: { name: 'Recycling', rrule: 'FREQ=WEEKLY', startDate: tomorrow } });
  expect(bin.ok()).toBe(true);
  await setDisplay(admin, { theme: 'light', nightView: 'clock', nightStart: '21:00', nightEnd: '06:00' });

  const screen = await newDevice({ portrait: true });
  await screen.page.clock.install({ time: londonAt('21:05') });
  await pair(admin.page, screen.page, person);
  const clock = screen.page.locator('.wd-clock__time');
  const bins = screen.page.getByText('Put the bins out tonight');
  const today = screen.page.getByText(/Nothing (planned|in the diary)/).first();
  await expect(bins).toBeVisible();
  await expect(clock).toBeVisible();
  await expect(today).toBeHidden();
  expect(await endless(screen.page)).toEqual([]);
  await expect(screen.page.locator('.wd')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  // Light figures on the black, although the household chose the light theme.
  const lightness = await clock.evaluate((el) => (getComputedStyle(el).color.match(/[\d.]+/g) ?? []).slice(0, 3).reduce((n, v) => n + Number(v), 0) / 3);
  expect(lightness).toBeGreaterThan(150);

  await clock.click();
  await expect(today).toBeVisible();
  await screen.page.clock.fastForward('01:05');
  await expect(today).toBeHidden();
  await expect(bins).toBeVisible();

  // Put out on the board: the wall stops asking, and the night clock has only the time.
  await clock.click();
  await screen.page.getByRole('button', { name: 'Mark the bins as put out' }).click();
  await expect(screen.page.getByRole('button', { name: 'Undo: bins put out' })).toBeVisible();
  await expect(screen.page.getByText('Bins tomorrow')).toBeVisible();
  await expect(bins).toBeHidden();
  await screen.page.clock.fastForward('01:05');
  await expect(today).toBeHidden();
  await expect(clock).toBeVisible();
  await expect(screen.page.locator('.wd-bins')).toHaveCount(0);

  // On a screen that is only for looking at, there is no button that could not work.
  const undone = await admin.page.request.delete(`/api/bins/out?date=${tomorrow}`);
  expect(undone.ok()).toBe(true);
  await expect(bins).toBeVisible();
  const [link] = (await (await admin.page.request.get('/api/auth/display-links')).json()) as { id: string }[];
  const changed = await admin.page.request.patch(`/api/auth/display-links/${link!.id}`, { data: { config: { allowTicks: false } } });
  expect(changed.ok()).toBe(true);
  await expect(screen.page.getByRole('button', { name: 'Mark the bins as put out' })).toHaveCount(0);
  await expect(bins).toBeVisible();
});

test('a night photo change finishes its fade before the old photo goes', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  await addPhotos(admin, 2);
  await setDisplay(admin, { slideshowSeconds: 5, nightStart: '21:00', nightEnd: '06:00' });

  // The preview keeps its photos at night, so the display can be arranged in the evening.
  await admin.page.clock.install({ time: londonAt('22:00') });
  await admin.page.goto('/display');
  await expect(admin.page.locator('.wd--night .wd-slide').first()).toBeVisible();
  const opacity = await admin.page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let both = false;
        new MutationObserver(() => {
          const slides = document.querySelectorAll('.wd-slide');
          if (slides.length > 1) both = true;
          else if (both && slides[0]) resolve(Number(getComputedStyle(slides[0]).opacity));
        }).observe(document.querySelector('.wd-photos')!, { childList: true });
      }),
  );
  expect(opacity).toBe(1);
});

test('a display resting at night still says it has lost the server, finds it again, and has the morning right', async ({ server, gateway, newDevice }) => {
  test.setTimeout(150_000);
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  await setDisplay(admin, { nightView: 'clock', nightStart: '21:00', nightEnd: '22:30' });

  const screen = await newDevice({ portrait: true, through: gateway });
  await screen.page.clock.install({ time: londonAt('21:05') });
  await pair(admin.page, screen.page, person);
  const dot = screen.page.locator('.wd-offline');
  const today = screen.page.getByText(/Nothing (planned|in the diary)/).first();
  await expect(screen.page.locator('.wd--resting')).toBeVisible();
  await expect(dot).toHaveCount(0);

  // An hour of slow checks is not a lost connection.
  await screen.page.clock.fastForward('29:00');
  await screen.page.clock.fastForward('29:00');
  await expect(screen.page.locator('.wd-clock__time')).toHaveText('22:03');
  await expect(dot).toHaveCount(0);

  gateway.become('502');
  await expect(async () => {
    await screen.page.clock.fastForward(15_000);
    await expect(dot).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await expect(screen.page.locator('.wd--resting')).toBeVisible();

  const before = gateway.streams();
  gateway.become('open');
  const res = await admin.page.request.post('/api/events', { data: { title: 'Swimming gala', start: londonToday(), end: londonToday(), allDay: true } });
  expect(res.ok(), await res.text()).toBe(true);
  await expect(async () => {
    await screen.page.clock.fastForward(15_000);
    await expect(dot).toHaveCount(0, { timeout: 1_000 });
    expect(gateway.streams()).toBeGreaterThan(before);
  }).toPass({ timeout: 40_000 });

  // The night ends with the change made in the meantime on the board.
  await expect(today).toBeHidden();
  await screen.page.clock.fastForward('30:00');
  await expect(screen.page.locator('.wd--resting')).toHaveCount(0);
  await expect(screen.page.getByText('Swimming gala').first()).toBeVisible();
});
