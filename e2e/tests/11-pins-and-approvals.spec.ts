import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { confirmWithPin, madeUpPerson, setUpHousehold, todayGreeting, type Person } from '../support/steps.ts';

const PHONE = { width: 390, height: 844 };
/** Settings shows its menu beside the page from about 900 px, so the page itself is narrow again at these widths. */
const MENU_BESIDE = [900, 1024];

const box = async (l: Locator) => (await l.boundingBox())!;
const fitsAcross = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'the page scrolls sideways').toBeLessThanOrEqual(0);

/** With the menu beside the page, a row's words keep a readable width and its buttons stay inside it. */
async function rowFitsBesideMenu(page: Page, row: Locator) {
  for (const width of MENU_BESIDE) {
    await page.setViewportSize({ width, height: 900 });
    await expect(row).toBeVisible();
    expect((await box(row.locator('.set-row__main'))).width, `width of the words at ${width} px`).toBeGreaterThan(200);
    expect((await box(row)).height, `height of the row at ${width} px`).toBeLessThan(400);
    await fitsAcross(page);
  }
}

/** The screen asks to be a wall display; returns the code it shows. */
async function showDisplayCode(screen: Page): Promise<string> {
  await screen.goto('/');
  await screen.getByRole('button', { name: /Set up as a wall display/ }).click();
  return (await screen.locator('.auth__code').innerText()).trim();
}

/** Only a working display is headed like this. The screens before pairing also say "wall display", but not the household. */
const wallHeading = (screen: Page, person: Person) => screen.getByRole('heading', { name: `${person.household}: wall display`, exact: true });

/** Pair a screen as a new display, from Settings → Trusted devices. Leaves the admin on that page. */
async function pairNewDisplay(admin: Page, screen: Page, name: string, person: Person) {
  const code = await showDisplayCode(screen);
  await admin.goto('/settings/devices');
  await admin.getByRole('button', { name: 'Pair a wall display' }).click();
  const dialog = admin.getByRole('dialog', { name: /^Pair a wall display/ });
  await dialog.getByLabel('Code').fill(code);
  await dialog.getByPlaceholder('Kitchen display').fill(name);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await confirmWithPin(admin, /^Pair this wall display/, person.pin, 'Pair');
  await expect(wallHeading(screen, person)).toBeVisible({ timeout: 30_000 });
}

test('someone with a 12-digit PIN can give a pet its medicine at the wall display', async ({ server, newDevice }) => {
  const person = { ...madeUpPerson(), pin: '482915730264' };
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const pet = await (await admin.page.request.post('/api/pets', { data: { name: 'Biscuit', species: 'dog' } })).json();
  const added = await admin.page.request.post(`/api/pets/${pet.id}/medications`, { data: { name: 'Metacam', times: ['00:00'] } });
  expect(added.ok()).toBe(true);
  // The Pets panel is one to switch on.
  const on = await admin.page.request.patch('/api/settings', { data: { display: { panels: ['clock', 'pets'] } } });
  expect(on.ok()).toBe(true);

  const screen = await newDevice({ portrait: true });
  await pairNewDisplay(admin.page, screen.page, 'Hall display', person);

  await screen.page.getByRole('button', { name: /Metacam.*asks for a PIN/ }).click();
  const dialog = screen.page.getByRole('dialog', { name: /Metacam/ });
  await dialog.getByRole('button', { name: person.name }).click();
  const pin = dialog.getByLabel(`${person.name}, enter your PIN`);

  // Nothing on the wall says how long this person's PIN is: the box is the same for everyone.
  await expect(pin).toHaveAttribute('placeholder', '• • • •');

  // A wrong PIN is still refused, and the right one is needed in full.
  await pin.fill(person.pin.slice(0, 8));
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog.getByText('That PIN is not right')).toBeVisible();
  await pin.pressSequentially(person.pin);
  await expect(pin).toHaveValue(person.pin);
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toBeHidden();

  await expect.poll(async () => (await (await admin.page.request.get(`/api/pets/${pet.id}`)).json()).dosesToday[0].state).toBe('given');
});

test('the request to join is easy to read and answer on a phone', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);

  const phone = await newDevice();
  await phone.page.goto('/');
  await phone.page.getByRole('button', { name: /Ask with my name and PIN/ }).click();
  await phone.page.getByLabel('Your name').fill(person.name);
  await phone.page.getByLabel('Your PIN').fill(person.pin);
  await phone.page.getByRole('button', { name: 'Ask a family admin' }).click();
  await expect(phone.page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();

  await admin.page.setViewportSize(PHONE);
  await admin.page.goto('/settings/devices');
  const view = await (await admin.page.request.get('/api/security/devices')).json();
  const card = admin.page.getByRole('listitem').filter({ has: admin.page.getByRole('button', { name: 'Approve', exact: true }) });
  // Who it is for comes first, and which device it is stays in view.
  await expect(card).toContainText(`New device for ${person.name}`);
  await expect(card.getByText(view.requests[0].device, { exact: true })).toBeVisible();

  const text = await box(card.locator('.set-row__main'));
  const no = await box(card.getByRole('button', { name: 'Turn down', exact: true }));
  const yes = await box(card.getByRole('button', { name: 'Approve', exact: true }));
  // The words get most of the width, with the two buttons side by side underneath.
  expect(text.width).toBeGreaterThan(200);
  expect(no.y).toBeGreaterThanOrEqual(text.y + text.height);
  expect(Math.abs(yes.y - no.y)).toBeLessThan(2);
  expect(yes.x).toBeGreaterThan(no.x + no.width);
  expect(yes.height).toBeGreaterThanOrEqual(44);
  expect((await box(card)).height).toBeLessThan(300);
  await fitsAcross(admin.page);
  await rowFitsBesideMenu(admin.page, card);

  await admin.page.getByRole('button', { name: 'Approve', exact: true }).click();
  await confirmWithPin(admin.page, /^Approve /, person.pin, 'Approve');
  await expect(todayGreeting(phone.page)).toBeVisible({ timeout: 30_000 });
});

test('on Free, a new screen can take the place of one that was removed', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  // As long as a display's name can be, so nothing on the way may depend on a short one.
  const name = 'Kitchen tablet by the back garden door 2';
  expect(name).toHaveLength(40);
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const old = await newDevice({ portrait: true });
  await pairNewDisplay(admin.page, old.page, name, person);
  const [before] = await (await admin.page.request.get('/api/auth/display-links')).json();

  // The old tablet broke: remove it in Trusted devices.
  await admin.page.goto('/settings/devices');
  await admin.page.getByRole('button', { name: `Remove ${name}` }).click();
  await confirmWithPin(admin.page, `Remove ${name}?`, person.pin, 'Remove');

  // Pairing its replacement offers the place it left, not only Plus. This is done on a phone.
  await admin.page.setViewportSize(PHONE);
  const fresh = await newDevice({ portrait: true });
  const code = await showDisplayCode(fresh.page);
  await admin.page.getByRole('button', { name: 'Pair a wall display' }).click();
  await expect(admin.page.getByText('Replacing a screen is free')).toBeVisible();
  await expect(admin.page.getByText(`the name and set-up of “${name}”`)).toBeVisible();
  const replace = admin.page.getByRole('button', { name: 'Pair a replacement' });
  for (const width of [320, PHONE.width]) {
    await admin.page.setViewportSize({ width, height: PHONE.height });
    expect(await replace.evaluate((b) => b.scrollWidth - b.clientWidth), `the button's words are cut off at ${width} px`).toBeLessThanOrEqual(0);
  }
  await replace.click();
  const dialog = admin.page.getByRole('dialog', { name: `Pair a screen as “${name}”` });
  await dialog.getByLabel('Code').fill(code);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await confirmWithPin(admin.page, /^Pair this wall display/, person.pin, 'Pair');
  await expect(wallHeading(fresh.page, person)).toBeVisible({ timeout: 30_000 });

  // It took over the same display, so the household still has one and nothing is paused.
  const after = await (await admin.page.request.get('/api/auth/display-links')).json();
  expect(after.map((l: { id: string }) => l.id)).toEqual([before.id]);

  // The limit itself has not moved: a second, separate display is still refused by the server.
  const second = await newDevice({ portrait: true });
  const refused = await admin.page.request.post('/api/security/devices/pair', {
    data: { code: await showDisplayCode(second.page), parentPin: person.pin, kind: 'display', name: 'Hall' },
  });
  expect([refused.status(), (await refused.json()).error]).toEqual([403, 'plus_required']);

  // The same thing is a labelled button beside the display, and the row still fits a phone and a small laptop.
  await admin.page.goto('/settings/display');
  const pairNew = admin.page.getByRole('button', { name: `Pair new screen as ${name}` });
  await expect(pairNew).toHaveText('Pair new screen');
  await fitsAcross(admin.page);
  await rowFitsBesideMenu(admin.page, admin.page.getByRole('listitem').filter({ has: pairNew }));
});

test('pairing and set-up say what a wall display can really do', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const screen = await newDevice({ portrait: true });
  const code = await showDisplayCode(screen.page);

  await admin.page.goto('/settings/display');
  await admin.page.getByRole('button', { name: 'Pair a wall display' }).click();
  const dialog = admin.page.getByRole('dialog', { name: /^Pair a wall display/ });
  await dialog.getByLabel('Code').fill(code);
  await dialog.getByPlaceholder('Kitchen display').fill('Hall');
  await expect(dialog.getByRole('radio', { name: /^Kitchen or living room/ })).toBeChecked();
  await dialog.getByRole('button', { name: 'Continue' }).click();
  const confirm = admin.page.getByRole('dialog', { name: /^Pair this wall display/ });
  await expect(confirm).toContainText('Anyone near it can see: Calendar, Lists, Chores');
  await expect(confirm).toContainText('It never shows money or people’s medicines.');
  await expect(confirm).toContainText('Photos');
  await expect(confirm).not.toContainText(/Money,|Vehicles|Renewals|Medicines,|Trips|Our home/);
  await confirmWithPin(admin.page, /^Pair this wall display/, person.pin, 'Pair');

  // The list says where it is and what it can see.
  const row = admin.page.getByRole('listitem').filter({ hasText: 'Hall' });
  await expect(row).toContainText('Kitchen or living room');
  await expect(row).toContainText(/Can see: Calendar, Lists, Chores.*Photos/);
  await expect(row).not.toContainText('Trips');

  await admin.page.getByRole('button', { name: 'Set up Hall' }).click();
  const setUp = admin.page.getByRole('dialog', { name: 'Set up Hall' });
  await setUp.getByRole('button', { name: 'More options' }).click();
  await expect(setUp.getByText('A pet’s medicine and light scenes. Never money or people’s medicines.')).toBeVisible();
  await expect(setUp.getByText(/Medicines, money and restricted controls/)).toHaveCount(0);
  // Areas a display is always refused are not offered as something it may show.
  await setUp.getByRole('radio', { name: /^Private room/ }).click();
  await expect(setUp).toContainText(/It can see: .*Trips.*Our home \(emergency page\)/);
  await setUp.getByRole('radio', { name: 'Choose the areas myself' }).click();
  await expect(setUp.getByRole('button', { name: 'Lists', exact: true })).toBeVisible();
  for (const never of ['Money', 'Vehicles', 'Renewals', 'Medicines']) await expect(setUp.getByRole('button', { name: never, exact: true })).toHaveCount(0);
  await setUp.getByRole('radio', { name: /^Hallway/ }).click();
  await setUp.getByRole('button', { name: 'Save' }).click();
  await expect(row).toContainText('Hallway');
});
