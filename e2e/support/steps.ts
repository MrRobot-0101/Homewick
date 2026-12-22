import { expect, type Page } from '@playwright/test';
import type { TestServer } from './server.ts';

/**
 * The greeting on Today: proof that someone is signed in and the app has loaded. The words change with the time of
 * day ("Hello" in the small hours) and on a birthday, so every form is matched and the tests pass at any hour.
 */
export const todayGreeting = (page: Page) =>
  page.getByRole('heading', { level: 1, name: /^(Hello|Good (morning|afternoon|evening)|Happy birthday)/ });

export interface Person {
  household: string;
  name: string;
  pin: string;
}

/** A household and admin with made-up names; the suffix keeps them unique within a run. */
export function madeUpPerson(): Person {
  const tag = Math.random().toString(36).slice(2, 6);
  return { household: `Fernbank ${tag}`, name: 'Morgan', pin: '482915' };
}

/** First-run setup through the screen: household, admin, PIN, no weather location. Ends on Today. */
export async function setUpHousehold(page: Page, server: TestServer, person: Person) {
  await page.goto('/');
  await page.getByLabel('What should we call your household?').fill(person.household);
  await page.getByLabel('Your name').fill(person.name);
  await page.getByLabel('Choose a PIN').fill(person.pin);
  await page.getByLabel('Type it again').fill(person.pin);
  await page.getByLabel('Setup code').fill(server.setupCode);
  // Skipping means no weather look-up is attempted.
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByRole('button', { name: 'Create our hub' }).click();
  await expect(todayGreeting(page)).toBeVisible();
}

/** Answer the "Your PIN" prompt that confirms a security action, then press its confirm button. */
export async function confirmWithPin(page: Page, dialogName: string | RegExp, pin: string, confirm: string | RegExp) {
  const dialog = page.getByRole('dialog', { name: dialogName });
  await dialog.getByLabel('Your PIN').fill(pin);
  await dialog.getByRole('button', { name: confirm, exact: typeof confirm === 'string' }).click();
  await expect(dialog).toBeHidden();
}

/** The screen asks to be a wall display and shows a code; an admin pairs it with that code and their PIN. Ends on the board. */
export async function pairWallDisplay(admin: Page, screen: Page, pin: string) {
  await screen.goto('/');
  await screen.getByRole('button', { name: /Set up as a wall display/ }).click();
  const code = (await screen.locator('.auth__code').innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

  await admin.goto('/settings/devices');
  await admin.getByRole('button', { name: 'Pair a wall display' }).click();
  const dialog = admin.getByRole('dialog', { name: /^Pair a wall display/ });
  await dialog.getByLabel('Code').fill(code);
  await dialog.getByPlaceholder('Kitchen display').fill('Hall display');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await confirmWithPin(admin, /^Pair this wall display/, pin, 'Pair');

  // The screen moves on by itself and shows the family dashboard. (The pairing page also has "wall display" in its heading.)
  await expect(screen.getByRole('heading', { name: /: wall display$/ })).toBeVisible({ timeout: 30_000 });
  await expect(screen.getByText(/Nothing (planned|in the diary)/).first()).toBeVisible();
}

/** An admin approves the one device that is waiting, from Settings → Trusted devices. */
export async function approveWaitingDevice(admin: Page, pin: string) {
  await admin.goto('/settings/devices');
  await expect(admin.getByText('Waiting for you')).toBeVisible();
  await admin.getByRole('button', { name: 'Approve', exact: true }).click();
  await confirmWithPin(admin, /^Approve /, pin, 'Approve');
  await expect(admin.getByText('Waiting for you')).toBeHidden();
}

/** An admin makes an invite link for someone new and returns it. */
export async function makeInviteLink(admin: Page, pin: string, role: 'Grown-up' | 'Child'): Promise<string> {
  await admin.goto('/settings/family');
  await admin.getByRole('button', { name: /Create an invite/ }).click();
  const dialog = admin.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Someone new' }).click();
  await dialog.getByRole('tab', { name: role }).click();
  await dialog.getByRole('button', { name: 'Create invite' }).click();
  await confirmWithPin(admin, 'Make an invite link?', pin, 'Make the link');
  const link = await admin.getByRole('dialog').getByLabel('Link').inputValue();
  expect(link).toContain('/join?code=');
  return link;
}

/** Today's date in London as YYYY-MM-DD, whatever the machine's own time zone is. */
export function londonToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
