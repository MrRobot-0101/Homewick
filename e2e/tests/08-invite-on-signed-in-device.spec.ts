import { test, expect } from '../support/fixtures.ts';
import { madeUpPerson, makeInviteLink, setUpHousehold, todayGreeting } from '../support/steps.ts';

test('an invite opened on a device that is already signed in asks before signing that person out', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  const admin = madeUpPerson();
  await setUpHousehold(page, server, admin);
  const link = await makeInviteLink(page, admin.pin, 'Grown-up');

  let joinRequests = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/auth/join') joinRequests++;
  });

  // The same browser, still signed in as the admin, opens the invite.
  await page.goto(link);
  const question = page.getByRole('dialog').filter({ hasText: 'signed in as' });
  await expect(question).toBeVisible();
  await expect(question).toContainText(admin.name);

  // Cancel, with the keyboard: nothing is sent, and the admin is still signed in.
  await question.getByRole('button', { name: 'Cancel' }).focus();
  await page.keyboard.press('Enter');
  await expect(question).toBeHidden();
  await expect(todayGreeting(page)).toBeVisible();
  await expect(todayGreeting(page)).toContainText(admin.name);
  expect(joinRequests).toBe(0);

  // The server holds the same line by itself: a join that does not say the person agreed is turned away,
  // and the admin stays signed in.
  const code = new URL(link).searchParams.get('code')!;
  const direct = await page.request.post('/api/auth/join', { data: { code, member: { name: 'Robin' }, pin: '739154' } });
  expect(direct.status()).toBe(409);
  expect((await direct.json()).error).toBe('session_in_use');
  await page.goto('/');
  await expect(todayGreeting(page)).toContainText(admin.name);

  // Continue goes on to the join form.
  await page.goto(link);
  const again = page.getByRole('dialog').filter({ hasText: 'signed in as' });
  await expect(again).toBeVisible();
  await again.getByRole('button', { name: 'Continue' }).click();
  await expect(again).toBeHidden();
  await expect(page).toHaveURL(/\/join/);
  await expect(page.getByLabel('Your name')).toBeVisible();
});
