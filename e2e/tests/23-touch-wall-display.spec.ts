import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { test, expect, type Device } from '../support/fixtures.ts';
import { londonToday, madeUpPerson, pairWallDisplay, setUpHousehold } from '../support/steps.ts';

type AxePage = ConstructorParameters<typeof AxeBuilder>[0]['page'];

/** The wall display's usual shapes, and a small tablet on its side. */
const SCREENS = [[1080, 1920], [800, 1280], [1280, 800], [1024, 600]] as const;

/** `days` after today, at this time by a London clock, as the server stores it. */
function londonAt(time: string, days = 0): string {
  const day = new Date(Date.parse(`${londonToday()}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const guess = new Date(`${day}T${time}:00Z`);
  const shown = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(guess);
  return new Date(guess.getTime() - (shown === time ? 0 : 3_600_000)).toISOString();
}

async function post({ page }: Device, path: string, data: object) {
  const res = await page.request.post(path, { data });
  expect(res.ok(), await res.text()).toBe(true);
  return res.json();
}

/** Only the test's own events on the board, whatever the day: near Christmas, bank holidays and occasions are there as well. */
async function onlyOwnEvents(page: Page) {
  for (const list of [/\/api\/holidays\?/, /\/api\/agenda\?/]) await page.route(list, (route) => route.fulfill({ json: [] }));
}

const size = async (l: Locator) => (await l.boundingBox())!;

/** The shorter side of what a finger has to hit: the row, or its whole list where the board is too full for tall rows. */
const target = (l: Locator) =>
  l.evaluate((el) => {
    const { width, height } = (el.closest('.is-snug') ?? el).getBoundingClientRect();
    return Math.min(width, height);
  });

/** Wholly on the screen, and not cut off by the panel it is in. */
async function inFull(page: Page, l: Locator) {
  await expect(async () => {
    const cut = await l.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const panel = el.closest('.wd-panel__body, .h-modal__body')!.getBoundingClientRect();
      return Math.max(r.bottom - panel.bottom, panel.top - r.top, r.right - panel.right, r.bottom - window.innerHeight);
    });
    expect(cut).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 5_000 });
}

const problems = async (page: Page, within: string) =>
  (await new AxeBuilder({ page: page as unknown as AxePage }).include(within).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`);

test('tapping an event on the wall opens it in place, without its notes, and it closes by itself', async ({ server, newDevice }) => {
  test.setTimeout(150_000);
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const { page } = await newDevice({ portrait: true, touch: true });
  await onlyOwnEvents(page);
  await page.clock.install({ time: new Date(londonAt('13:00')) });
  await pairWallDisplay(admin.page, page, person.pin);

  const [me] = await (await admin.page.request.get('/api/members')).json();
  await post(admin, '/api/events', { title: 'Dentist', location: 'High Street Surgery', description: 'Ask about the brace', memberIds: [me.id], start: londonAt('14:00'), end: londonAt('15:30') });
  await post(admin, '/api/events', { title: 'Swimming gala', location: 'Riverside pool', description: 'Bring the brace', start: londonAt('10:00', 3), end: londonAt('12:00', 3) });
  for (const title of ['Bake sale', 'Piano', 'Football', 'Chess club']) await post(admin, '/api/events', { title, start: londonAt('16:00', 3), end: londonAt('17:00', 3) });
  await post(admin, '/api/events', { title: 'School trip', location: 'City museum', allDay: true, start: londonToday(), end: londonToday() });

  const dentist = page.getByRole('button', { name: 'More about Dentist' });
  const comingUp = page.locator('.wd-panel--upcoming');
  const day = comingUp.getByRole('button', { name: /^More about \w+day \d+ \w+$/ });
  const gala = comingUp.getByRole('button', { name: 'More about Swimming gala' });
  const piano = comingUp.getByRole('button', { name: 'More about Piano' });
  const trip = page.getByRole('button', { name: 'More about School trip' });
  const about = page.locator('.wd-about');

  for (const [width, height] of SCREENS) {
    await page.setViewportSize({ width, height });
    await expect(dentist).toBeVisible();
    for (const l of [dentist, day, trip]) expect(await target(l), `target at ${width}x${height}`).toBeGreaterThanOrEqual(48);
    await dentist.tap();
    await expect(dentist).toHaveAttribute('aria-expanded', 'true');
    await expect(about).toHaveText(/When: 14:00 – 15:30 · In (1 hr|5\d min).*Where: High Street Surgery.*Who: Morgan/);
    await inFull(page, about);
    // Only one is open at a time. In Coming up the event under the finger opens, with the rest of its day to choose from.
    await comingUp.getByText('Bake sale').tap({ force: true });
    await expect(dentist).toHaveAttribute('aria-expanded', 'false');
    await expect(day).toHaveAttribute('aria-expanded', 'true');
    await expect(about).toHaveText(/When: 16:00 – 17:00 · In 3 days.*Who: Whole family/);
    await inFull(page, about);
    await gala.tap();
    await expect(about).toHaveText(/When: 10:00 – 12:00 · In 3 days.*Where: Riverside pool.*Who: Whole family/);
    await inFull(page, about);
    for (const target of [day, gala, comingUp.getByRole('button', { name: 'More about Bake sale' })]) {
      const { width: w, height: h } = await size(target);
      expect(Math.min(w, h), `opened day at ${width}x${height}`).toBeGreaterThanOrEqual(48);
    }
    await gala.tap();
    await expect(about).toHaveCount(0);
    await expect(day).toHaveAttribute('aria-expanded', 'false');
  }

  // Closed, the day had no room for this one.
  await page.setViewportSize({ width: 1080, height: 1920 });
  await expect(comingUp.getByText('Piano')).toHaveCount(0);
  await day.tap();
  await piano.tap();
  await expect(piano).toHaveAttribute('aria-expanded', 'true');
  await trip.tap();
  await expect(about).toHaveCount(1);
  await expect(about).toHaveText(/When: All day · Today.*City museum/);
  expect(await problems(page, '.wd')).toEqual([]);
  await page.clock.fastForward(50_000);
  await expect(about).toHaveCount(1);
  await page.clock.fastForward(11_000);
  await expect(about).toHaveCount(0);

  // The keyboard: open, close, and stay where you were.
  await dentist.focus();
  await page.keyboard.press('Enter');
  await expect(about).toBeVisible();
  await expect(dentist).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(about).toHaveCount(0);
  await day.focus();
  await page.keyboard.press('Enter');
  await expect(about).toBeVisible();
  await expect(day).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(about).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(about).toHaveCount(0);
  await expect(day).toBeFocused();
  await trip.focus();
  await page.keyboard.press('Space');
  await expect(about).toBeVisible();
  await expect(trip).toBeFocused();

  // Nothing moves for someone who asked for less movement.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await dentist.tap();
  expect(await about.evaluate((el) => parseFloat(getComputedStyle(el).animationDuration))).toBeLessThan(0.01);
  await expect(page.getByText(/brace/)).toHaveCount(0);

  // A grown-up's preview is sent the notes, and must not show them either.
  await admin.page.setViewportSize({ width: 1080, height: 1920 });
  await admin.page.clock.install({ time: new Date(londonAt('13:00')) });
  await admin.page.goto('/display');
  await admin.page.getByRole('button', { name: 'More about Dentist' }).click();
  await expect(admin.page.locator('.wd-about')).toContainText('High Street Surgery');
  await expect(admin.page.getByText(/brace/)).toHaveCount(0);
});

/** Every event line on the resting board, and what it says it left out. */
const board = (page: Page) =>
  page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.wd-chip__text, .wd-ev, .wd-up__label, .wd-up__ev, .wd-more')).filter((el) => el.closest('.wd-panel--today, .wd-panel--upcoming')).map((el) => el.innerText.replace(/\s+/g, ' ')));

test('a full board shows the same events with touch as without, and a tapped one is never cut off', async ({ server, newDevice }) => {
  test.setTimeout(240_000);
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const [me] = await (await admin.page.request.get('/api/members')).json();
  const add = (title: string, start: string, end: string, days = 0, more: object = {}) => post(admin, '/api/events', { title, start: londonAt(start, days), end: londonAt(end, days), ...more });
  const allDay = (title: string, more: object = {}) => post(admin, '/api/events', { title, allDay: true, start: londonToday(), end: londonToday(), ...more });
  const longTitle = 'Orthodontist appointment and a fitting for the new brace with Doctor Featherstonehaugh';
  const longPlace = 'The Old Riverside Community Health Centre, Upper Floor, 1428 Great Western Road, Little Wittering by the Water';

  // The same display in two browsers: only one has touch.
  const plain = await newDevice({ portrait: true });
  const touch = await newDevice({ portrait: true, touch: true });
  for (const screen of [plain, touch]) await onlyOwnEvents(screen.page);
  for (const { page } of [plain, touch]) await page.clock.install({ time: new Date(londonAt('07:30')) });
  await pairWallDisplay(admin.page, touch.page, person.pin);
  await plain.context.addCookies(await touch.context.cookies());
  await plain.page.goto('/display');

  await add('School run', '08:15', '08:45');
  await add('Standup', '09:30', '09:45');
  await add('Lunch with Sam', '12:30', '13:15');
  await add(longTitle, '14:30', '15:30', 0, { location: longPlace, memberIds: [me.id] });
  await add('Piano', '17:30', '18:00');
  await add('Parents evening', '19:00', '20:00');
  await allDay('Bin day');
  for (let days = 1; days <= 7; days++) {
    await add(`Swimming ${days}`, '10:00', '11:00', days);
    if (days % 2) await add(`Football ${days}`, '16:00', '17:00', days);
  }

  const sizes = [...SCREENS, [1366, 768], [1180, 820]] as const;
  const same = async (when: string, expected: number) => {
    for (const [width, height] of sizes) {
      for (const { page } of [plain, touch]) {
        await page.setViewportSize({ width, height });
        await expect(page.locator('.wd-panel--today .wd-chip')).toHaveCount(expected);
      }
      // Both boards settle in their own time after a change of size.
      await expect(async () => {
        const without = await board(plain.page);
        expect(without.length).toBeGreaterThan(6);
        expect(await board(touch.page), `${when} at ${width}x${height}`).toEqual(without);
      }).toPass({ timeout: 15_000 });
    }
  };
  await same('early', 1);

  // Four all-day things make two rows.
  await allDay('Grandma and Grandad are staying');
  await allDay('Wear something yellow for school');
  await allDay('Recycling week and garden waste', { location: longPlace, memberIds: [me.id] });
  for (const { page } of [plain, touch]) await page.clock.setSystemTime(new Date(londonAt('13:00')));
  for (const { page } of [plain, touch]) await page.reload();
  await same('at lunch', 4);

  const { page } = touch;
  const today = page.locator('.wd-panel--today');
  const list = today.locator('.wd-today');
  const about = page.locator('.wd-about');
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    for (const title of [longTitle, 'Recycling week and garden waste']) {
      await today.getByRole('button', { name: `More about ${title}` }).tap();
      await expect(about).toHaveText(/When: .*Where: The Old Riverside.*Who: Morgan/);
      await inFull(page, about);
      expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight), `${title} at ${width}x${height}`).toBeLessThanOrEqual(1);
      // Whatever can be tapped while something is open is large enough for a finger.
      for (const target of await today.getByRole('button').all()) {
        const { width: w, height: h } = await size(target);
        expect(Math.min(w, h), `beside ${title} at ${width}x${height}`).toBeGreaterThanOrEqual(48);
      }
      await page.keyboard.press('Escape');
      await expect(about).toHaveCount(0);
    }
  }

  // Too full for finger-sized rows: the list is one large target, and a tap between two rows opens the nearest.
  await page.setViewportSize({ width: 1024, height: 600 });
  await expect(list).toHaveClass(/is-snug/);
  const box = await size(list);
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(48);
  const row = await size(today.getByRole('button', { name: `More about ${longTitle}` }));
  await page.touchscreen.tap(row.x + 40, row.y - 1);
  await expect(about).toHaveCount(1);
});

test('a PIN can be typed on a large number pad at a touch wall display, or on a real keyboard', async ({ server, newDevice }) => {
  test.setTimeout(150_000);
  const person = { ...madeUpPerson(), pin: '482915730264' };
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const child = await post(admin, '/api/members', { name: 'Robin', role: 'child', pin: '5803', parentPin: person.pin });
  const pet = await post(admin, '/api/pets', { name: 'Biscuit', species: 'dog', childrenCan: { medicate: true, medicateIds: [child.id] } });
  for (const name of ['Metacam', 'Drontal']) await post(admin, `/api/pets/${pet.id}/medications`, { name, times: ['00:00'] });
  expect((await admin.page.request.patch('/api/settings', { data: { display: { panels: ['clock', 'today', 'pets'] } } })).ok()).toBe(true);

  const { page } = await newDevice({ portrait: true, touch: true });
  await onlyOwnEvents(page);
  await pairWallDisplay(admin.page, page, person.pin);
  const given = async () => (await (await admin.page.request.get(`/api/pets/${pet.id}`)).json()).dosesToday.filter((d: { state: string }) => d.state === 'given').length;
  const ask = async (medicine: string, who: string) => {
    await page.getByRole('button', { name: new RegExp(`${medicine}.*asks for a PIN`) }).tap();
    await dialog.getByRole('button', { name: who }).tap();
  };
  const dialog = page.getByRole('dialog', { name: /^Give Biscuit/ });
  const pad = dialog.getByRole('group', { name: 'Number pad' });
  const box = dialog.getByLabel(/enter your PIN/);
  const confirm = dialog.getByRole('button', { name: 'Confirm' });
  const key = (name: string) => pad.getByRole('button', { name, exact: true });
  const tap = async (digits: string) => {
    for (const d of digits) await key(d).tap();
  };

  // A child's four digits, the last one put right.
  await ask('Metacam', 'Robin');
  // The box shows dots, and the tablet's own keyboard stays down.
  await expect(box).toHaveAttribute('type', 'password');
  await expect(box).toHaveAttribute('inputmode', 'none');
  await tap('580');
  await expect(confirm).toBeDisabled();
  await tap('9');
  await key('Delete the last digit').tap();
  await tap('3');
  await expect(box).toHaveValue('5803');
  await expect(pad.getByRole('status')).toHaveText('4 digits entered');
  expect(await problems(page, '.h-modal')).toEqual([]);
  await confirm.tap();
  await expect(dialog).toBeHidden();
  await expect.poll(given).toBe(1);

  // Turning the screen puts the board up afresh, so ask again at each size.
  for (const [width, height] of SCREENS) {
    await page.setViewportSize({ width, height });
    await ask('Drontal', person.name);
    for (const k of await pad.getByRole('button').all()) {
      const { width: w, height: h } = await size(k);
      expect(Math.min(w, h), `key at ${width}x${height}`).toBeGreaterThanOrEqual(48);
    }
    await inFull(page, pad);
    await inFull(page, confirm);
    await box.fill(person.pin);
    expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth), `twelve dots at ${width}x${height}`).toBeLessThanOrEqual(0);
    await dialog.getByRole('button', { name: 'Close' }).tap();
  }

  // A grown-up's twelve digits, and no more than twelve.
  await ask('Drontal', person.name);
  await tap(`${person.pin}7`);
  await expect(box).toHaveValue(person.pin);
  await key('Clear').tap();
  await expect(box).toHaveValue('');

  // A real keyboard types into the box, also after the pad was used, after a wrong PIN, and from a key of the pad.
  await tap('4829');
  await page.keyboard.type('15');
  await confirm.tap();
  await expect(dialog.getByText('That PIN is not right')).toBeVisible();
  await page.keyboard.type('482');
  await key('5').focus();
  await page.keyboard.type('9');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('915730264');
  await expect(box).toHaveValue(person.pin);
  await key('Clear').focus();
  await page.keyboard.press('Enter');
  await expect(box).toHaveValue('');

  // Four more wrong ones, and the pause is what it always was: the right PIN is turned away too.
  for (let i = 0; i < 4; i++) {
    await tap('111111');
    await confirm.tap();
    await expect(box).toHaveValue('');
  }
  await expect(dialog.getByText(/^Too many wrong PINs/)).toBeVisible();
  await tap(person.pin);
  await page.keyboard.press('Enter');
  await expect(box).toHaveValue('');
  await expect(dialog.getByText(/^Too many wrong PINs/)).toBeVisible();
  expect(await given()).toBe(1);
});

test('a wall display without touch keeps the plain PIN box', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const pet = await post(admin, '/api/pets', { name: 'Biscuit', species: 'dog' });
  await post(admin, `/api/pets/${pet.id}/medications`, { name: 'Metacam', times: ['00:00'] });
  expect((await admin.page.request.patch('/api/settings', { data: { display: { panels: ['clock', 'today', 'pets'] } } })).ok()).toBe(true);
  const { page } = await newDevice({ portrait: true });
  await pairWallDisplay(admin.page, page, person.pin);
  await page.getByRole('button', { name: /Metacam.*asks for a PIN/ }).click();
  const dialog = page.getByRole('dialog', { name: /^Give Biscuit/ });
  await dialog.getByRole('button', { name: person.name }).click();
  await expect(dialog.getByLabel(/enter your PIN/)).toHaveAttribute('inputmode', 'numeric');
  await expect(dialog.getByRole('group', { name: 'Number pad' })).toHaveCount(0);
});

test('when the kind of day changes the layout at midnight, an open event and an open PIN box close with it', async ({ server, newDevice }) => {
  test.setTimeout(120_000);
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const pet = await post(admin, '/api/pets', { name: 'Biscuit', species: 'dog' });
  await post(admin, `/api/pets/${pet.id}/medications`, { name: 'Metacam', times: ['00:00'] });
  await post(admin, '/api/events', { title: 'Swimming gala', location: 'Riverside pool', start: londonAt('10:00', 3), end: londonAt('12:00', 3) });

  // The test household is on Free, where the server leaves layouts for kinds of day out: add what it sends with Plus.
  const { page } = await newDevice({ portrait: true, touch: true });
  await onlyOwnEvents(page);
  const tomorrow = new Date(Date.parse(`${londonToday()}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  await page.route('**/api/settings', async (route) => {
    const answer = await route.fetch();
    const body = await answer.json();
    const view = (name: string, panels: string[]) => ({ layoutId: name, name, panels, panelSizes: {} });
    if (body.display?.layout) body.display.layout = { base: view('household', ['clock', 'today', 'pets']), schedule: [], days: [{ ...view('Weekend', ['clock', 'upcoming']), dates: [tomorrow] }] };
    await route.fulfill({ response: answer, json: body });
  });
  await admin.page.request.patch('/api/settings', { data: { display: { panels: ['clock', 'today', 'pets', 'upcoming'] } } });
  await pairWallDisplay(admin.page, page, person.pin);
  await page.clock.install({ time: new Date(Date.parse(londonAt('00:00', 1)) - 30_000) });
  await page.reload();
  const time = page.locator('.wd-clock__time');
  await expect(time).toHaveText('23:59');

  // Half a PIN is in when the pets leave the board: the box goes too, and nothing is given.
  const medicine = page.getByRole('button', { name: /Metacam.*asks for a PIN/ });
  await medicine.tap();
  const dialog = page.getByRole('dialog', { name: /^Give Biscuit/ });
  await dialog.getByRole('button', { name: person.name }).tap();
  await dialog.getByRole('button', { name: '4', exact: true }).tap();
  await expect(dialog.getByLabel(/enter your PIN/)).toHaveValue('4');
  await page.clock.runFor(35_000);
  await expect(time).toHaveText('00:00');
  await expect(page.locator('.wd-panel--upcoming')).toBeVisible();
  await expect(medicine).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  expect((await (await admin.page.request.get(`/api/pets/${pet.id}`)).json()).dosesToday.filter((d: { state: string }) => d.state === 'given')).toEqual([]);

  // The new board answers a finger, and the event opened on it closes with it at the next midnight, well inside its minute.
  const day = page.locator('.wd-panel--upcoming').getByRole('button', { name: /^More about \w+day \d+ \w+$/ });
  const about = page.locator('.wd-about');
  await page.clock.fastForward(Date.parse(londonAt('00:00', 2)) - 30_000 - (await page.evaluate(() => Date.now())));
  await expect(time).toHaveText('23:59');
  await day.tap();
  await expect(about).toContainText('Riverside pool');
  await page.clock.runFor(35_000);
  await expect(time).toHaveText('00:00');
  await expect(page.locator('.wd-panel--today')).toBeVisible();
  await expect(about).toHaveCount(0);
});
