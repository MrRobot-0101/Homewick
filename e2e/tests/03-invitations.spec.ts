import { test, expect } from '../support/fixtures.ts';
import { approveWaitingDevice, madeUpPerson, makeInviteLink, setUpHousehold, todayGreeting } from '../support/steps.ts';

// An admin invites someone new, chooses whether they join as a grown-up or a child, the person opens the link on
// their own device, and the admin approves that device. What the person can then do depends on the role chosen.
const cases = [
  { label: 'Grown-up' as const, role: 'adult', name: 'Ines', pin: '739104' },
  { label: 'Child' as const, role: 'child', name: 'Robin', pin: '' },
];

for (const c of cases) {
  test(`inviting a ${c.label.toLowerCase()} lands them with the ${c.role} role`, async ({ server, newDevice }) => {
    const admin = await newDevice();
    const person = madeUpPerson();
    await setUpHousehold(admin.page, server, person);

    const link = await makeInviteLink(admin.page, person.pin, c.label);

    // The new person opens the link on their own device and joins.
    const joiner = await newDevice();
    await joiner.page.goto(link);
    await joiner.page.getByLabel('Your name').fill(c.name);
    if (c.pin) {
      await joiner.page.getByLabel('Choose a PIN').fill(c.pin);
      await joiner.page.getByLabel('Type it again').fill(c.pin);
    }
    await joiner.page.getByRole('button', { name: 'Join the family' }).click();
    await expect(joiner.page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();

    // Joining never lets the device in by itself: an admin approves it.
    await approveWaitingDevice(admin.page, person.pin);
    await expect(todayGreeting(joiner.page)).toBeVisible({ timeout: 30_000 });

    // They are signed in with the role the admin chose, not one they picked.
    const status = await (await joiner.page.request.get('/api/auth/status')).json();
    expect(status.session.role).toBe(c.role);
    expect(status.session.member.name).toBe(c.name);
    // A grown-up must have a PIN; a child need not.
    expect(status.session.member.hasPin).toBe(c.role === 'adult');

    // The role shows in the household's member list too.
    const members = await (await admin.page.request.get('/api/members')).json();
    expect(members.find((m: { name: string }) => m.name === c.name).role).toBe(c.role);

    // Neither can do what only a family admin can: make another invite.
    const refused = await joiner.page.request.post('/api/auth/invites', { data: { role: 'child' } });
    expect(refused.status()).toBe(403);
    // An admin-only page does not open for them as it does for the admin.
    const settingsAccess = await joiner.page.request.get('/api/security/devices');
    expect(settingsAccess.status()).toBe(403);
    const adminAccess = await admin.page.request.get('/api/security/devices');
    expect(adminAccess.ok()).toBe(true);
  });
}

test('an invite link works once', async ({ server, newDevice }) => {
  const admin = await newDevice();
  const person = madeUpPerson();
  await setUpHousehold(admin.page, server, person);
  const link = await makeInviteLink(admin.page, person.pin, 'Child');

  const first = await newDevice();
  await first.page.goto(link);
  await first.page.getByLabel('Your name').fill('Robin');
  await first.page.getByRole('button', { name: 'Join the family' }).click();
  await expect(first.page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();

  // The same link on another device is refused, and no second person is made.
  const second = await newDevice();
  const code = new URL(link).searchParams.get('code')!;
  const again = await second.page.request.get(`/api/auth/invites/${code}`);
  expect(again.status()).toBe(410);
  await second.page.goto(link);
  await expect(second.page.getByLabel('Your name')).toBeHidden();
});

test('an invite link opens however slowly its details arrive', async ({ server, newDevice }) => {
  const admin = await newDevice();
  const person = madeUpPerson();
  await setUpHousehold(admin.page, server, person);
  const link = await makeInviteLink(admin.page, person.pin, 'Child');
  const { page } = await newDevice();
  const refused: string[] = [];
  page.on('response', (r) => void (r.status() === 401 && refused.push(new URL(r.url()).pathname)));
  // Everything else the page asks for is answered first.
  await page.route(/\/api\/auth\/invites\//, async (route) => {
    await page.waitForTimeout(2_000);
    await route.fallback();
  });
  await page.goto(link);
  await expect(page.getByLabel('Your name')).toBeVisible();
  // Nor does it ask for anything that only somebody signed in may see.
  expect(refused).toEqual([]);
});
