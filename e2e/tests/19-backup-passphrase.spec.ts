import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { confirmWithPin, madeUpPerson, setUpHousehold } from '../support/steps.ts';

const PASSPHRASE = 'copper kettle windy harbour';

const theSwitch = (page: Page) => page.getByRole('switch', { name: /Protect backups with a passphrase/ });

/** Fill in the passphrase dialog and confirm with the PIN. Leaves the recovery key on show, and returns it. */
async function setPassphrase(page: Page, passphrase: string, pin: string, confirm: RegExp, button: string): Promise<string> {
  const dialog = page.getByRole('dialog', { name: /backup.* passphrase/i });
  await dialog.getByLabel(/^Passphrase/).fill(passphrase);
  await dialog.getByLabel(/^Type it again/).fill(passphrase);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await confirmWithPin(page, confirm, pin, button);
  const key = (await page.getByRole('dialog', { name: 'Your recovery key' }).locator('.adm-recovery').innerText()).trim();
  expect(key).toMatch(/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/);
  return key;
}

test('an admin protects backups with a passphrase, keeps the recovery key, changes it and switches it off', async ({ server, newDevice }) => {
  const person = madeUpPerson();
  const { page } = await newDevice();
  await page.setViewportSize({ width: 390, height: 844 });
  await setUpHousehold(page, server, person);
  await page.clock.install(); // the page checks on the backups once a minute
  await page.goto('/settings/backups');
  await expect(theSwitch(page)).not.toBeChecked();

  // A passphrase that is too short, or typed differently the second time, goes no further.
  await theSwitch(page).click();
  const dialog = page.getByRole('dialog', { name: 'Protect backups with a passphrase' });
  await expect(dialog.getByText(/If you lose both, those backups can’t be opened by anyone/)).toBeVisible();
  await dialog.getByLabel(/^Passphrase/).fill('short');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByText(/Use at least 12 characters/)).toBeVisible();
  await dialog.getByLabel(/^Passphrase/).fill(PASSPHRASE);
  await dialog.getByLabel(/^Type it again/).fill(`${PASSPHRASE}s`);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByText('The two are not the same.')).toBeVisible();

  const first = await setPassphrase(page, PASSPHRASE, person.pin, /^Protect backups\?/, 'Protect');

  // It can't be closed by accident, and only the recovery key's own page comes out of the printer.
  const shown = page.getByRole('dialog', { name: 'Your recovery key' });
  await expect(shown.getByRole('button', { name: 'Done' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(shown).toBeVisible();

  // Nor does it go when the page can't check on the backups for a while: the server restarts, or the Wi-Fi drops.
  await page.route('**/api/admin/backups', (route) => route.abort());
  await page.clock.fastForward(61_000);
  await expect(page.getByText("That didn't load")).toBeVisible({ timeout: 30_000 });
  await expect(shown.locator('.adm-recovery')).toHaveText(first);
  await page.unroute('**/api/admin/backups');
  await page.clock.fastForward(61_000);
  await expect(page.getByText("That didn't load")).toBeHidden({ timeout: 30_000 });
  await expect(shown.locator('.adm-recovery')).toHaveText(first);

  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.adm-print__key')).toHaveText(first);
  await expect(page.locator('.adm-print__key')).toBeVisible();
  await expect(page.locator('#root')).toBeHidden();
  await expect(page.locator('.adm-recovery')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });
  await expect(page.locator('.adm-print')).toBeHidden();
  await shown.getByText('I have printed it or written it down').click();
  await shown.getByRole('button', { name: 'Done' }).click();
  await expect(theSwitch(page)).toBeChecked();

  await page.getByRole('button', { name: 'Back up now' }).click();
  await expect(page.getByText('Protected', { exact: true })).toBeVisible({ timeout: 60_000 });
  const overview = await (await page.request.get('/api/admin/backups')).json();
  expect(overview.kept.map((b: { state: string; protection: string }) => [b.state, b.protection])).toEqual([['verified', 'yes']]);

  // A new passphrase brings a new recovery key, and the backup already made is marked.
  await page.getByRole('button', { name: 'Change passphrase' }).click();
  const second = await setPassphrase(page, 'another passphrase entirely', person.pin, /^Change the backup passphrase\?/, 'Change');
  expect(second).not.toBe(first);
  await shown.getByText('I have printed it or written it down').click();
  await shown.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText('Earlier passphrase', { exact: true })).toBeVisible();

  await theSwitch(page).click();
  await confirmWithPin(page, /^Stop protecting backups\?/, person.pin, 'Stop');
  await expect(theSwitch(page)).not.toBeChecked();
  await expect(page.getByText(/1 backup below still needs its passphrase or recovery key/)).toBeVisible();
});

test.describe('restoring from Settings', () => {
  test.use({ restoreInApp: true });

  test('a protected backup asks for its passphrase or recovery key, and a wrong one changes nothing', async ({ server, newDevice }) => {
    const person = madeUpPerson();
    const { page } = await newDevice();
    await page.setViewportSize({ width: 390, height: 844 });
    await setUpHousehold(page, server, person);
    const lists = async () => ((await (await page.request.get('/api/lists')).json()) as { name: string }[]).map((l) => l.name);
    const addList = async (name: string) => expect((await page.request.post('/api/lists', { data: { name, kind: 'todo' } })).ok()).toBe(true);
    await addList('Before the backup');

    await page.goto('/settings/backups');
    await theSwitch(page).click();
    const recoveryKey = await setPassphrase(page, PASSPHRASE, person.pin, /^Protect backups\?/, 'Protect');
    await page.getByText('I have printed it or written it down').click();
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'Back up now' }).click();
    const restore = page.getByRole('button', { name: 'Restore', exact: true });
    await expect(restore).toBeEnabled({ timeout: 60_000 });
    await addList('After the backup');

    await restore.click();
    const open = page.getByRole('dialog', { name: /^Restore the backup from / });
    const typed = open.getByLabel('Passphrase or recovery key');
    await typed.fill('not the right words');
    await open.getByRole('button', { name: 'Continue' }).click();
    await confirmWithPin(page, /^Restore the backup from .*\?$/, person.pin, 'Restore');
    await expect(open.getByText("That isn't this backup's passphrase or recovery key. Nothing has been changed.")).toBeVisible();
    expect(await lists()).toContain('After the backup');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

    // What is typed stays out of the page until it is asked for, and the recovery key opens it too.
    await expect(typed).toHaveAttribute('type', 'password');
    await typed.fill(recoveryKey.toLowerCase());
    await open.getByRole('button', { name: 'Continue' }).click();
    await confirmWithPin(page, /^Restore the backup from .*\?$/, person.pin, 'Restore');
    await expect(page.getByText('Homewick is restarting to restore a backup')).toBeVisible();

    // Everyone signs in again, on the same trusted device and with the same PIN.
    await page.getByRole('button', { name: person.name }).click({ timeout: 60_000 });
    await page.getByLabel('Enter your PIN').fill(person.pin);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByLabel('Enter your PIN')).toBeHidden();
    await page.goto('/settings/backups');
    await expect(page.getByText(/^Restored /)).toBeVisible();
    expect((await lists()).filter((l) => l.endsWith('the backup'))).toEqual(['Before the backup']);
    await expect(theSwitch(page)).toBeChecked();
    await page.goto('/settings/activity');
    await expect(page.getByText(/Restored the backup homewick-backup-/)).toBeVisible();
  });
});
