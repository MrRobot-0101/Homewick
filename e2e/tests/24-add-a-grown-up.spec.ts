import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect, type Device } from '../support/fixtures.ts';
import { confirmWithPin, madeUpPerson, setUpHousehold, todayGreeting, type Person } from '../support/steps.ts';

const PHONE = { width: 390, height: 844 };
const PIN = '739104';

/** From Settings → Family to the screen with Ines's link on it. Returns the link. */
async function addGrownUp(admin: Page, person: Person): Promise<string> {
  await admin.goto('/settings/family');
  await admin.getByRole('button', { name: 'Add a grown-up' }).click();
  await admin.getByRole('dialog', { name: 'Add a grown-up' }).getByLabel('Their name').fill('Ines');
  await admin.getByRole('button', { name: 'Add and show their link' }).click();
  await confirmWithPin(admin, 'Add Ines to the family?', person.pin, 'Add');
  const screen = admin.getByRole('dialog', { name: 'Sign Ines in' });
  await expect(screen.getByRole('img', { name: /QR code/ })).toBeVisible();
  await expect(screen.getByRole('status')).toHaveText('Waiting for Ines to open the link…');
  return screen.getByLabel('Link').inputValue();
}

/** Ines opens the link on her own phone and chooses her PIN. */
async function openLink(phone: Device, link: string, pin: string, choose = 'Choose a PIN', send = 'Join the family') {
  await phone.page.goto(link);
  await phone.page.getByLabel(choose).fill(pin);
  await phone.page.getByLabel('Type it again').fill(pin);
  await phone.page.getByRole('button', { name: send }).click();
  await expect(phone.page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
}

test('a grown-up is added, followed and approved from one screen', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  await admin.page.setViewportSize(PHONE);
  const link = await addGrownUp(admin.page, person);
  const screen = admin.page.getByRole('dialog', { name: 'Sign Ines in' });
  await expect(screen.getByRole('heading', { name: 'What happens next' })).toBeVisible();
  expect(await admin.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  // @axe-core/playwright brings its own copy of playwright-core, so its Page type is a different (compatible) one.
  const scan = await new AxeBuilder({ page: admin.page as never }).include('.h-modal').analyze();
  expect(scan.violations.map((v) => v.id)).toEqual([]);

  const phone = await newDevice();
  await openLink(phone, link, PIN);

  // The admin's screen says so by itself, with which device it is. The link is spent, so it goes away.
  await expect(screen.getByRole('status')).toHaveText('Ines is waiting for you to approve this device.');
  await expect(screen.getByText('New device for Ines')).toBeVisible();
  await expect(screen.getByLabel('Link')).toBeHidden();

  // Nothing is let in until the admin gives their PIN again: not by choosing Approve, and not with a wrong PIN.
  await screen.getByRole('button', { name: 'Approve', exact: true }).click();
  const ask = admin.page.getByRole('dialog', { name: /^Approve / });
  await ask.getByLabel('Your PIN').fill('111222');
  await ask.getByRole('button', { name: 'Approve' }).click();
  await expect(ask.getByText(/not right/)).toBeVisible();
  expect((await (await phone.page.request.get('/api/auth/status')).json()).device.status).toBe('pending');
  await confirmWithPin(admin.page, /^Approve /, person.pin, 'Approve');

  await expect(todayGreeting(phone.page)).toBeVisible({ timeout: 30_000 });
  await expect(admin.page.getByRole('dialog', { name: 'Ines is in' }).getByRole('status')).toHaveText('Ines is signed in and using Homewick.', { timeout: 15_000 });
  const { session } = await (await phone.page.request.get('/api/auth/status')).json();
  expect(session.role).toBe('adult');
  expect(session.member).toMatchObject({ name: 'Ines', hasPin: true });

  await admin.page.getByRole('button', { name: 'Done' }).click();
  await expect(admin.page.getByRole('dialog')).toBeHidden();

  // Adding the same name again offers their link rather than a second Ines.
  await admin.page.getByRole('button', { name: 'Add a grown-up' }).click();
  await admin.page.getByLabel('Their name').fill('ines');
  await expect(admin.page.getByText('Ines is already in the family')).toBeVisible();
});

test('turning the wrong phone down lets the right person choose a new PIN', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);
  const link = await addGrownUp(admin.page, person);

  const stranger = await newDevice();
  await openLink(stranger, link, PIN);
  const screen = admin.page.getByRole('dialog', { name: 'Sign Ines in' });
  await screen.getByRole('button', { name: 'Turn down' }).click();
  await confirmWithPin(admin.page, /^Turn down /, person.pin, 'Turn down');
  await expect(screen.getByRole('status')).toContainText('That device was turned down.');
  await expect(stranger.page.getByRole('heading', { name: 'Waiting for approval' })).toBeHidden({ timeout: 15_000 });
  expect((await (await stranger.page.request.get('/api/auth/status')).json()).session).toBeNull();

  await screen.getByRole('button', { name: 'Make a new link' }).click();
  await confirmWithPin(admin.page, 'Make a new link for Ines?', person.pin, 'Make the link');
  await expect(screen.getByRole('status')).toHaveText('Waiting for Ines to open the link…');
  const second = await screen.getByLabel('Link').inputValue();
  expect(second).not.toBe(link);

  // The stranger's PIN is not asked for, and no longer works once Ines has chosen hers.
  const phone = await newDevice();
  await openLink(phone, second, '860317', 'New PIN', 'Save my new PIN');
  const old = await stranger.page.request.post('/api/auth/device/request', { data: { via: 'sign-in', name: 'Ines', pin: PIN } });
  expect(old.status()).toBe(401);
  await screen.getByRole('button', { name: 'Approve', exact: true }).click();
  await confirmWithPin(admin.page, /^Approve /, person.pin, 'Approve');
  await expect(todayGreeting(phone.page)).toBeVisible({ timeout: 30_000 });
  await expect(admin.page.getByRole('dialog', { name: 'Ines is in' })).toBeVisible({ timeout: 15_000 });
});

// Some proxies hold back or drop the live stream. The admin's page then learns only what it asks for.
for (const ending of ['turned down', 'cancelled'] as const) {
  test(`without live updates, a new link after a request is ${ending} still has the right person choose a new PIN`, async ({ server, newDevice }) => {
    const person = madeUpPerson();
    const admin = await newDevice();
    await admin.page.route('**/api/stream', (route) => route.abort());
    await setUpHousehold(admin.page, server, person);
    const link = await addGrownUp(admin.page, person);

    const stranger = await newDevice();
    await openLink(stranger, link, PIN);
    const screen = admin.page.getByRole('dialog', { name: 'Sign Ines in' });
    await expect(screen.getByRole('status')).toHaveText('Ines is waiting for you to approve this device.');
    if (ending === 'turned down') {
      await screen.getByRole('button', { name: 'Turn down' }).click();
      await confirmWithPin(admin.page, /^Turn down /, person.pin, 'Turn down');
      await expect(screen.getByRole('status')).toContainText('That device was turned down.');
    } else {
      await stranger.page.getByRole('button', { name: 'Cancel the request' }).click();
      await expect(screen.getByRole('status')).toContainText('That request is no longer waiting.');
    }

    await screen.getByRole('button', { name: 'Make a new link' }).click();
    await confirmWithPin(admin.page, 'Make a new link for Ines?', person.pin, 'Make the link');
    await expect(screen.getByRole('status')).toHaveText('Waiting for Ines to open the link…');
    const phone = await newDevice();
    await phone.page.goto(await screen.getByLabel('Link').inputValue());
    await expect(phone.page.getByLabel('New PIN')).toBeVisible();
  });
}

test('without live updates, a phone turned down after the link screen was closed leaves a PIN reset link to send', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await admin.page.route('**/api/stream', (route) => route.abort());
  await setUpHousehold(admin.page, server, person);
  const link = await addGrownUp(admin.page, person);
  await admin.page.getByRole('dialog', { name: 'Sign Ines in' }).getByRole('button', { name: 'Close' }).last().click();
  // Within the app, as people move about it: loading the page again would fetch everything afresh.
  await admin.page.getByRole('link', { name: /Trusted devices/ }).first().click();
  const stranger = await newDevice();
  await openLink(stranger, link, PIN);
  await admin.page.getByRole('button', { name: 'Turn down' }).click({ timeout: 25_000 });
  await confirmWithPin(admin.page, /^Turn down /, person.pin, 'Turn down');

  await admin.page.getByRole('link', { name: /^Family/ }).first().click();
  await admin.page.getByRole('button', { name: 'Edit Ines' }).click();
  await expect(admin.page.getByRole('button', { name: 'Send a PIN reset link' })).toBeVisible();
});
