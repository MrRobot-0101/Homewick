import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '../support/fixtures.ts';
import { approveWaitingDevice, londonToday, madeUpPerson, setUpHousehold, todayGreeting, type Person } from '../support/steps.ts';
import { clearingPayload, payloadFor, pushDevice, storedNotifications, type PushDevice, type Stored } from '../support/push.ts';
import type { Device } from '../support/fixtures.ts';
import type { TestServer } from '../support/server.ts';

// Real push messages, handed to the real service worker of a real Chromium. The chore and its reminder come from the
// app's own code (the chores route, and the server's own reminder run at 16:00 for today).
test.use({ reminders: true, channel: 'chromium' });

const CHORE = 'Water the plants';

interface Scene {
  person: Person;
  admin: Device;
  push: PushDevice;
  choreId: string;
  reminder: Stored;
}

/** A household with one chore for its admin, the server's 16:00 reminder for it, and the admin's browser ready to be sent pushes. */
async function scene(server: TestServer, newDevice: (o?: { serviceWorkers?: boolean; notifications?: boolean }) => Promise<Device>): Promise<Scene> {
  const person = madeUpPerson();
  const admin = await newDevice({ serviceWorkers: true, notifications: true });
  await setUpHousehold(admin.page, server, person);
  const status = await (await admin.page.request.get('/api/auth/status')).json();
  const made = await admin.page.request.post('/api/chores', { data: { title: CHORE, assigneeIds: [status.session.member.id] } });
  expect(made.ok()).toBe(true);
  const choreId: string = (await made.json()).id;

  expect(await server.sendChoreReminders()).toBeGreaterThan(0);
  const reminder = (await storedNotifications(admin.page)).find((n) => n.kind === 'chore');
  expect(reminder, 'the server stored a chore reminder').toBeTruthy();
  expect(reminder!.actions).toEqual(['done']);

  const push = await pushDevice(admin.context, admin.page, server);
  return { person, admin, push, choreId, reminder: reminder! };
}

const today = (): string => londonToday();

/** The id of the one chore, from the app's own list. */
const choreIdOf = async (device: Device): Promise<string> => {
  const list = (await (await device.page.request.get('/api/chores')).json()) as { id: string; title: string }[];
  return list.find((c) => c.title === CHORE)!.id;
};

/** The reminder as the server now holds it, once it has noticed the chore is done (it looks within a second or so). */
async function endedReminder(device: Device, id: string): Promise<Stored> {
  let row: Stored | undefined;
  await expect
    .poll(async () => ((row = (await storedNotifications(device.page)).find((n) => n.id === id))?.outcome), { message: 'the server never ended the reminder' })
    .toBe('done');
  return row!;
}

const choreIsDone = async (page: Device['page']): Promise<boolean> => {
  const day = today();
  const list = (await (await page.request.get(`/api/chores/schedule?from=${day}&to=${day}`)).json()) as { title: string; done: boolean }[];
  return list.find((c) => c.title === CHORE)?.done ?? false;
};

test('a chore reminder arrives with a Done button, and pressing it ticks the chore and takes the notification down', async ({ server, newDevice }) => {
  const { admin, push, reminder } = await scene(server, newDevice);
  // The app is closed: only the worker is there to answer.
  await admin.page.goto('about:blank');

  await push.deliver(payloadFor(reminder));
  await expect.poll(() => push.onScreen()).toHaveLength(1);
  const [shown] = await push.onScreen();
  expect(shown!.title).toBe(reminder.title);
  expect(shown!.actions).toEqual([{ action: 'done', title: 'Done' }]);

  await push.press(reminder.id, 'done');
  await expect.poll(() => push.onScreen()).toHaveLength(0);
  expect(await choreIsDone(admin.page)).toBe(true);
  const after = (await storedNotifications(admin.page)).find((n) => n.id === reminder.id);
  expect(after!.outcome).toBe('done');
});

test('a chore ticked in the app, without touching its notification, takes the notification down by itself', async ({ server, newDevice }) => {
  const { admin, push, reminder } = await scene(server, newDevice);
  await admin.page.goto('/chores');
  await push.deliver(payloadFor(reminder));
  await expect.poll(() => push.onScreen()).toHaveLength(1);

  await admin.page.getByRole('button', { name: `Mark ${CHORE} as done` }).click();
  await expect(admin.page.getByRole('button', { name: new RegExp(`${CHORE}: done`) })).toBeVisible();

  // Nobody pressed the notification: the page asked the server which of its notifications were dealt with, and took them down.
  await expect.poll(() => push.onScreen()).toHaveLength(0);
});

test('a chore ticked on another device takes the notification down on a device that has the app open', async ({ server, newDevice }) => {
  const { admin, person, push, reminder } = await scene(server, newDevice);
  await admin.page.goto('/');
  await push.deliver(payloadFor(reminder));
  await expect.poll(() => push.onScreen()).toHaveLength(1);

  // The same person's phone: a second device, let in by an admin.
  const phone = await newDevice();
  await phone.page.goto('/');
  await phone.page.getByRole('button', { name: /Ask with my name and PIN/ }).click();
  await phone.page.getByLabel('Your name').fill(person.name);
  await phone.page.getByLabel('Your PIN').fill(person.pin);
  await phone.page.getByRole('button', { name: 'Ask a family admin' }).click();
  await expect(phone.page.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
  // Approving is done on the first device, so that device leaves the page it was on.
  await approveWaitingDevice(admin.page, person.pin);
  await expect(todayGreeting(phone.page)).toBeVisible({ timeout: 30_000 });
  await admin.page.goto('/');
  await expect.poll(() => push.onScreen()).toHaveLength(1);

  await phone.page.goto('/chores');
  await phone.page.getByRole('button', { name: `Mark ${CHORE} as done` }).click();
  await expect(phone.page.getByRole('button', { name: new RegExp(`${CHORE}: done`) })).toBeVisible();

  await expect.poll(() => push.onScreen()).toHaveLength(0);
});

test('a clearing push with the app closed: it just goes when another notification is showing', async ({ server, newDevice }) => {
  const { admin, push, reminder } = await scene(server, newDevice);
  // Another real notification of this person's: the server's own test message (it has nobody to push to, it only stores it).
  expect((await admin.page.request.post('/api/notifications/test', { data: {} })).ok()).toBe(true);
  const other = (await storedNotifications(admin.page)).find((n) => n.kind === 'system')!;
  expect(other).toBeTruthy();
  await admin.page.goto('about:blank');

  await push.deliver(payloadFor(reminder, 2));
  await expect.poll(() => push.onScreen()).toHaveLength(1);
  await push.deliver(payloadFor(other, 2));
  await expect.poll(() => push.onScreen()).toHaveLength(2);

  expect((await admin.page.request.post(`/api/chores/${await choreIdOf(admin)}/complete`, { data: { date: today() } })).ok()).toBe(true);
  const ended = await endedReminder(admin, reminder.id);
  await push.deliver(clearingPayload(ended, 1));

  await expect.poll(async () => (await push.onScreen()).map((n) => n.data.id)).toEqual([other.id]);
  // The one that stays is the real thing, not a quiet note.
  expect((await push.onScreen())[0]!.data.settled).toBeUndefined();
});

test('a clearing push with the app closed: as the only notification it becomes one quiet note, which goes when the app is opened', async ({ server, newDevice }) => {
  const { admin, push, reminder } = await scene(server, newDevice);
  await admin.page.goto('about:blank');
  await push.deliver(payloadFor(reminder));
  await expect.poll(() => push.onScreen()).toHaveLength(1);

  expect((await admin.page.request.post(`/api/chores/${await choreIdOf(admin)}/complete`, { data: { date: today() } })).ok()).toBe(true);
  const ended = await endedReminder(admin, reminder.id);
  await push.deliver(clearingPayload(ended, 0));

  // Something has to stay on screen (a browser would otherwise show a message of its own): one quiet note, no buttons, same place.
  await expect.poll(async () => (await push.onScreen())[0]?.data.settled).toBe(true);
  const [note] = await push.onScreen();
  expect(await push.onScreen()).toHaveLength(1);
  expect(note!.tag).toBe(`homewick-${reminder.id}`);
  expect(note!.silent).toBe(true);
  expect(note!.actions).toEqual([]);
  expect(note!.title).toMatch(/^Done/);

  // Opening the app takes it down.
  await admin.page.goto('/');
  await expect(todayGreeting(admin.page)).toBeVisible();
  await expect.poll(() => push.onScreen()).toHaveLength(0);
});

test('opening from a tap on the notification shows the bar with Done, and Done in the bar ticks the chore', async ({ server, newDevice }) => {
  const { admin, push, reminder } = await scene(server, newDevice);
  // Already on the page the notification leads to (see the next test for coming from another page).
  await admin.page.goto('/chores');
  await push.deliver(payloadFor(reminder));
  await expect.poll(() => push.onScreen()).toHaveLength(1);

  // A tap on the notification itself (no button), as on a phone that shows no buttons.
  await push.press(reminder.id, '');
  const bar = admin.page.getByRole('region', { name: 'Notification' });
  await expect(bar.getByText(reminder.title)).toBeVisible();
  await expect(admin.page).toHaveURL(/\/chores/);
  await expect.poll(() => push.onScreen()).toHaveLength(0);

  await bar.getByRole('button', { name: 'Done' }).click();
  await expect(bar).toBeHidden();
  await expect.poll(() => choreIsDone(admin.page)).toBe(true);
});

// The address changes at once but the page follows only when it has loaded; the bar must survive that move.
test('opening from a tap while the app is on another page still shows the bar with Done', async ({ server, newDevice }) => {
  const { admin, push, reminder } = await scene(server, newDevice);
  await admin.page.goto('/calendar');
  await push.deliver(payloadFor(reminder));
  await expect.poll(() => push.onScreen()).toHaveLength(1);

  await push.press(reminder.id, '');
  await expect(admin.page).toHaveURL(/\/chores/);
  const bar = admin.page.getByRole('region', { name: 'Notification' });
  await expect(bar.getByText(reminder.title)).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Done' })).toBeVisible();
});

type AxePage = ConstructorParameters<typeof AxeBuilder>[0]['page'];

test('the bell keeps your place after Done, and a settled notification is still easy to read', async ({ server, newDevice }) => {
  const { admin, reminder } = await scene(server, newDevice);
  const { page } = admin;
  await page.goto('/chores');
  await page.getByRole('button', { name: /^Notifications/ }).click();
  const bell = page.getByRole('dialog');
  await bell.getByRole('button', { name: `Done: ${reminder.title}` }).click();
  await expect(bell.getByText('Done by you')).toBeVisible();
  // The button that was pressed has gone; the keyboard is still on that notification, not back at the top of the page.
  await expect(bell.getByRole('button', { name: new RegExp(reminder.title) })).toBeFocused();
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    // Colours fade from one theme to the other, so ask again until they have settled.
    await expect
      .poll(async () => {
        const scan = await new AxeBuilder({ page: page as unknown as AxePage }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        expect(scan.passes.length).toBeGreaterThan(5);
        return scan.violations.map((v) => `${v.id} on ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
      }, { message: `accessibility violations in the bell (${colorScheme})` })
      .toEqual([]);
  }
});
