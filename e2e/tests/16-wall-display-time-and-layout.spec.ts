import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { confirmWithPin, londonToday, madeUpPerson, setUpHousehold, type Person } from '../support/steps.ts';

/** Pair `screen` as a wall display, with the code it shows and the admin's PIN. */
async function pairDisplay(screen: Page, admin: Page, person: Person) {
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

/**
 * The space between the date and the coloured dot of the row called "Dentist". The board draws its rows again when the
 * screen changes size, and a row that has just been replaced measures 0. So look the row up afresh each time, and
 * answer once two measurements in a row agree.
 */
async function settledGap(page: Page): Promise<number> {
  const measure = () =>
    page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.wd-up__day')).find((r) => r.textContent?.includes('Dentist'));
      if (!row) return null;
      const text = document.createRange();
      text.selectNodeContents(row.querySelector('.wd-up__label')!);
      return row.querySelector('.wd-up__dot')!.getBoundingClientRect().left - text.getBoundingClientRect().right;
    });
  let last: number | null = null;
  await expect(async () => {
    const before = last;
    last = await measure();
    expect(last).not.toBeNull();
    expect(last).toBe(before);
  }).toPass({ intervals: [150], timeout: 10_000 });
  return last!;
}

test('a screen left on another time zone shows the household’s time, day and night hours', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person); // the household is in London, as this browser is
  const added = await admin.page.request.post('/api/events', {
    headers: { origin: server.url },
    data: { title: 'Dentist', start: '2027-06-23T09:00:00.000Z', end: '2027-06-23T09:30:00.000Z' },
  });
  expect(added.ok()).toBe(true);

  const screen = await newDevice({ portrait: true, timezoneId: 'UTC' });
  await pairDisplay(screen.page, admin.page, person);

  // Half past eleven at night on the screen's own clock is already half past midnight, the next day, in London.
  await screen.page.clock.setFixedTime(new Date('2027-06-15T23:30:00Z'));
  await screen.page.reload();
  await expect(screen.page.locator('.wd-clock__time')).toHaveText('00:30');
  await expect(screen.page.locator('.wd-clock__date')).toHaveText('Wednesday 16 June');
  await expect(screen.page.locator('.wd--night')).toBeVisible();
  const dentist = screen.page.locator('.wd-up__day', { hasText: 'Dentist' });
  await expect(dentist.locator('.wd-up__label')).toHaveText('Wed23');
  await expect(dentist.locator('time')).toHaveText('10:00');

  // 06:45 in London is past the end of the night hours (06:30), though the screen's own clock says 05:45.
  await screen.page.clock.setFixedTime(new Date('2027-06-16T05:45:00Z'));
  await screen.page.reload();
  await expect(screen.page.locator('.wd-clock__time')).toHaveText('06:45');
  await expect(screen.page.locator('.wd--night')).toHaveCount(0);

  // The widest day names keep clear of the coloured dot, on every shape of screen.
  for (const [width, height] of [[1080, 1920], [800, 1280], [1920, 1080], [1280, 800], [390, 844]] as const) {
    await screen.page.setViewportSize({ width, height });
    await expect(dentist).toBeVisible();
    const gap = await settledGap(screen.page);
    expect(gap, `space between the date and the dot at ${width}x${height}`).toBeGreaterThan(2);
  }
});

test('a screen left on another time zone rests and wakes by the household’s night, without a reload', async ({ server, gateway, newDevice }) => {
  test.setTimeout(150_000);
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person); // in London
  const set = await admin.page.request.patch('/api/settings', { data: { display: { nightView: 'clock', nightStart: '21:30', nightEnd: '06:30' } } });
  expect(set.ok(), await set.text()).toBe(true);

  // 06:05 in London; 14:05 the same day on the screen's own clock.
  const morning = new Date(`${londonToday()}T06:05:00Z`);
  const summer = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' }).format(morning) === '07';
  const { page } = await newDevice({ portrait: true, timezoneId: 'Asia/Singapore', through: gateway });
  await page.clock.install({ time: summer ? morning.getTime() - 3_600_000 : morning });
  // The board is there before its calendar is, which on a slow machine can be a while. Without one it could not say how old it is.
  const calendar = Promise.all([/\/api\/events\?/, /\/api\/agenda\?/].map(async (read) => (await page.waitForResponse((r) => read.test(r.url()) && r.ok(), { timeout: 60_000 })).finished()));
  await pairDisplay(page, admin.page, person);
  await calendar;
  const clock = page.locator('.wd-clock__time');
  await expect(page.locator('.wd--resting')).toBeVisible();
  await expect(clock).toHaveText(/^06:0\d$/);

  // The server is away for a while in the night: said at once, in the household's time, and forgotten once it is back.
  const corner = page.locator('.wd-update');
  gateway.become('502');
  await expect(async () => {
    await page.clock.fastForward(15_000);
    await expect(corner).toHaveAccessibleName(/^(Offline|Calendar delayed) · Last updated 06:0\d$/, { timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  gateway.become('open');
  await expect(async () => {
    await page.clock.fastForward(15_000);
    await expect(page.locator('.wd-offline')).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 40_000 });
  await expect(page.locator('.wd--resting')).toBeVisible();

  const asked: string[] = [];
  page.on('request', (r) => asked.push(new URL(r.url()).pathname));
  await page.clock.fastForward('25:00');
  await expect(page.locator('.wd--night')).toHaveCount(0);
  await expect(page.getByText(/Nothing (planned|in the diary)/).first()).toBeVisible();
  await expect.poll(() => asked).toEqual(expect.arrayContaining(['/api/events', '/api/settings']));
});

test('Ember’s briefing on the wall follows a change to the calendar or the bins at once', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const post = (path: string, data: object) => admin.page.request.post(path, { headers: { origin: server.url }, data });
  const { consent } = await (await admin.page.request.get('/api/admin/ember')).json();
  expect((await post('/api/admin/ember/consent', { version: consent.disclaimerVersion, accept: true, enable: true })).ok()).toBe(true);

  const screen = await newDevice({ portrait: true });
  await pairDisplay(screen.page, admin.page, person);
  const briefing = screen.page.getByRole('region', { name: /Ember.s briefing/ });
  await expect(briefing).toBeVisible();
  await expect(briefing).not.toContainText('Piano recital');

  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
  expect((await post('/api/events', { title: 'Piano recital', allDay: true, start: day, end: day })).ok()).toBe(true);
  // The wall's own safety-net check is five minutes away; this has to come from the calendar change.
  await expect(briefing).toContainText('Piano recital');

  // The same goes for the bins, until somebody has put them out.
  const tomorrow = new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  expect((await post('/api/bins', { name: 'Recycling', rrule: 'FREQ=WEEKLY', startDate: tomorrow })).ok()).toBe(true);
  await expect(briefing).toContainText('out tonight');
  expect((await post('/api/bins/out', { date: tomorrow })).ok()).toBe(true);
  await expect(briefing).not.toContainText('out tonight');
  await expect(briefing).toContainText('Piano recital');
});

test('list rows on a small touch screen are big enough for a finger', async ({ server, newDevice }) => {
  const { page } = await newDevice({ touch: true });
  await setUpHousehold(page, server, madeUpPerson());
  const lists: { id: string; type: string }[] = await (await page.request.get('/api/lists')).json();
  const shopping = lists.find((l) => l.type === 'shopping')!; // the list a display shows until others are chosen
  const added = await page.request.post(`/api/lists/${shopping.id}/items`, { headers: { origin: server.url }, data: { text: 'Oat milk' } });
  expect(added.ok()).toBe(true);
  // The wall display's preview, on a tablet stood upright.
  await page.setViewportSize({ width: 800, height: 1280 });
  await page.goto('/display');
  const row = page.getByRole('button', { name: 'Oat milk' });
  await expect(row).toBeVisible();
  expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});
