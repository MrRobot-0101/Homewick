import { test, expect } from '../support/fixtures.ts';
import { approveWaitingDevice, madeUpPerson, setUpHousehold, todayGreeting } from '../support/steps.ts';

test('a new device asks to be let in and a family admin approves it', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const admin = await newDevice();
  await setUpHousehold(admin.page, server, person);

  // A second browser profile is a device the household has never seen: it cannot get in by itself.
  const phone = await newDevice();
  await phone.page.goto('/');
  await expect(todayGreeting(phone.page)).toBeHidden();
  await phone.page.getByRole('button', { name: /Ask with my name and PIN/ }).click();
  await phone.page.getByLabel('Your name').fill(person.name);
  await phone.page.getByLabel('Your PIN').fill(person.pin);
  await phone.page.getByRole('button', { name: 'Ask a family admin' }).click();
  await expect(phone.page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
  // While it waits it has no session.
  const waiting = await (await phone.page.request.get('/api/auth/status')).json();
  expect(waiting.session).toBeFalsy();
  expect(waiting.device.status).toBe('pending');

  // The admin approves it with their PIN.
  await approveWaitingDevice(admin.page, person.pin);

  // The waiting device notices (it checks every few seconds) and is signed in as that person.
  await expect(todayGreeting(phone.page)).toBeVisible({ timeout: 30_000 });
  const after = await (await phone.page.request.get('/api/auth/status')).json();
  expect(after.device.status).toBe('approved');
  expect(after.session.member.name).toBe(person.name);

  // The household now lists two trusted devices.
  const view = await (await admin.page.request.get('/api/security/devices')).json();
  expect(view.devices.filter((d: { status: string }) => d.status === 'approved')).toHaveLength(2);
  expect(view.requests).toHaveLength(0);
});

test('a device turned down never gets in', async ({ server, newDevice }) => {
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

  await admin.page.goto('/settings/devices');
  await admin.page.getByRole('button', { name: 'Turn down', exact: true }).click();
  const dialog = admin.page.getByRole('dialog', { name: /^Turn down / });
  await dialog.getByLabel('Your PIN').fill(person.pin);
  await dialog.getByRole('button', { name: 'Turn down', exact: true }).click();
  await expect(dialog).toBeHidden();

  // The server says so once, to the page itself, which goes on showing it.
  const turnedDown = phone.page.getByRole('heading', { name: 'A family admin did not approve this device' });
  await expect(turnedDown).toBeVisible();
  await phone.page.waitForTimeout(2_000);
  await expect(turnedDown).toBeVisible();
  const status = await (await phone.page.request.get('/api/auth/status')).json();
  expect(status.session).toBeFalsy();
});
