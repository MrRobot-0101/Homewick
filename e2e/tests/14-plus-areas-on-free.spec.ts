import { readdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.ts';
import { box, overlap } from '../support/layout.ts';
import type { TestServer } from '../support/server.ts';
import { londonToday, madeUpPerson, setUpHousehold } from '../support/steps.ts';

/** How a button that starts something new is worded. (A saved record's own row opens it to read, which stays possible.) */
const STARTS_SOMETHING = /^(add|new|start|log|set up|set a|compare|switch on|enter level|gift idea|date idea|idea|note|plan a|record one|update|take all|settle up|price is changing)\b/i;
/** Free on every plan (attaching a file), a choice of status, or only a link to another tab. */
const NOT_FORMS = '.attachments, .house-chips, .veh-linkbtn';

/** A date this many days from today, as YYYY-MM-DD. */
function inDays(days: number): string {
  const d = new Date(`${londonToday()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** What a household that had Plus still has on Free. Written straight to its data: Free cannot make these. */
function leftFromPlus(server: TestServer) {
  const file = readdirSync(server.dataDir).find((f) => f.endsWith('.db'))!;
  const db = new Database(path.join(server.dataDir, file));
  try {
    const now = new Date().toISOString();
    db.prepare('INSERT INTO vehicles (id, nickname, fuel, notes, created_at) VALUES (?, ?, ?, ?, ?)').run('veh1', 'The blue one', 'electric', 'Spare key in the drawer', now);
    db.prepare('INSERT INTO vehicles_dates (id, vehicle_id, kind, due_date, repeat_months, cost, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('dat1', 'veh1', 'tax', inDays(21), 12, 195, now);
    db.prepare('INSERT INTO house_jobs (id, title, interval_months, next_due, created_at) VALUES (?, ?, ?, ?, ?)').run('job1', 'Test smoke and CO alarms', 1, inDays(-11), now);
    db.prepare('INSERT INTO house_contacts (id, name, trade, phone, created_at) VALUES (?, ?, ?, ?, ?)').run('con1', 'Bright Sparks', 'Electrician', '01632 960001', now);
    db.prepare('INSERT INTO house_projects (id, name, created_at) VALUES (?, ?, ?)').run('pro1', 'Paint the hall', now);
    db.prepare('INSERT INTO occasions_people (id, name, created_at) VALUES (?, ?, ?)').run('per1', 'Grandma', now);
    const family = ['kid1', 'kid2', 'kid3', 'kid4'];
    for (const id of family) db.prepare("INSERT INTO members (id, name, role, color, avatar, created_at) VALUES (?, ?, 'child', '#2F7F86', '🐻', ?)").run(id, id, now);
    db.prepare('INSERT INTO trips (id, name, start_date, end_date, member_ids, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('tri1', 'The seaside', inDays(30), inDays(33), JSON.stringify(family), now, now);
    db.prepare('INSERT INTO trips_ideas (id, trip_id, title, hearts, created_at) VALUES (?, ?, ?, ?, ?)').run('ide1', 'tri1', 'Crab fishing off the pier', JSON.stringify(family), now);
  } finally {
    db.close();
  }
}

/** A broadband contract with a price. Returns its id. */
async function addRenewal(page: Page): Promise<string> {
  const made = await page.request.post('/api/renewals', { data: { title: 'Broadband', kind: 'broadband', renewalDate: '2031-03-01', price: 30, pricePeriod: 'month' } });
  expect(made.ok(), await made.text()).toBe(true);
  return (await made.json()).id;
}

/** The screens believe what the server reports, so a report of Plus is enough to show them unlocked. */
async function reportPlus(page: Page) {
  await page.route('**/api/licence', async (route) => {
    const answer = await route.fetch();
    const body = await answer.json();
    for (const feature of Object.keys(body.features)) body.features[feature] = 'full';
    await route.fulfill({ response: answer, json: body });
  });
}

/** Buttons in the page that would open an empty form (or send one) and are not greyed out. */
async function openToUse(page: Page): Promise<string[]> {
  const names = await page.locator('main').getByRole('button', { disabled: false }).evaluateAll((all, skip) => all.filter((b) => !b.closest(skip)).map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim()), NOT_FORMS);
  return names.filter((n) => STARTS_SOMETHING.test(n));
}

/** `locked`: a button on the page that must be there, greyed out and marked Plus. Money leaves its buttons out instead. */
const AREAS: Record<string, { at: string; locked?: string }[]> = {
  Vehicles: [
    { at: '/vehicles', locked: 'Add a vehicle' },
    { at: '/vehicles/veh1', locked: 'Add a date' },
    { at: '/vehicles/veh1?tab=charging', locked: 'Log a charge' },
    { at: '/vehicles/veh1?tab=mileage', locked: 'Add' },
    { at: '/vehicles/veh1?tab=finance', locked: 'Add finance details' },
    { at: '/vehicles/veh1?tab=next', locked: 'Set a plan' },
  ],
  'Our home': [
    { at: '/house', locked: 'Add' },
    { at: '/house/inventory', locked: 'Add the first thing' },
    { at: '/house/maintenance', locked: 'Add a job' },
    { at: '/house/mortgage', locked: 'Add mortgage details' },
    { at: '/house/utilities', locked: 'Add' },
    { at: '/house/utilities?tab=meters' },
    { at: '/house/contacts', locked: 'Add' },
    { at: '/house/projects', locked: 'New project' },
    { at: '/house/projects/pro1', locked: 'Add a quote' },
    { at: '/house/moving', locked: 'Start the plan' },
  ],
  'Occasions and Trips': [
    { at: '/occasions', locked: 'Add' },
    { at: '/occasions/gifts', locked: 'Add someone' },
    { at: '/occasions/wishlists', locked: 'Add a wish' },
    { at: '/occasions/dates', locked: 'Date idea' },
    { at: '/occasions/bucket', locked: 'Add an idea' },
    { at: '/trips', locked: 'Plan a trip' },
    { at: '/trips/tri1/ideas', locked: 'Add an idea' },
    { at: '/trips/documents' },
  ],
  Money: [
    { at: '/money' },
    { at: '/money/budget' },
    { at: '/money/costs' },
    { at: '/money/subscriptions' },
    { at: '/money/contracts' },
    { at: '/money/shared' },
    { at: '/money/goals' },
  ],
};

for (const [area, pages] of Object.entries(AREAS)) {
  test(`on Free, ${area} says it needs Plus before anyone fills in a form`, async ({ server, newDevice }) => {
    test.setTimeout(180_000);
    const { page } = await newDevice();
    await setUpHousehold(page, server, madeUpPerson());
    leftFromPlus(server);
    // A bill from Renewals, which is on every plan, is enough to fill the Money pages.
    await addRenewal(page);
    for (const { at, locked } of pages) {
      await page.goto(at);
      // The note at the top of the page, once the plan is known.
      await expect(page.getByRole('note').first(), at).toContainText('Plus');
      await expect(page.locator('main .h-spinner'), at).toHaveCount(0);
      if (locked) {
        const button = page.locator('main').getByRole('button', { name: new RegExp(`^${locked}\\b.*Plus$`) }).first();
        await expect(button, `${at}: “${locked}”`).toBeVisible();
        await expect(button, `${at}: “${locked}”`).toBeDisabled();
      }
      await expect.soft.poll(() => openToUse(page), { message: `${at}: buttons that lead to a form Free cannot save` }).toEqual([]);
    }
  });
}

test('on Free, what is saved can still be opened, and the server still decides', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  leftFromPlus(server);

  // A saved record opens to be read, and its form is marked before anything is typed.
  await page.goto('/house/contacts');
  await page.getByRole('button', { name: /^Bright Sparks/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByLabel('Phone')).toHaveValue('01632 960001');
  await expect(sheet.getByRole('button', { name: /^Save\s+Plus$/ })).toBeDisabled();
  await page.goto('/vehicles/veh1');
  await page.locator('main').getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(sheet.getByRole('button', { name: /^Save\s+Plus$/ })).toBeDisabled();

  // Emergency information, inside Our home, is on every plan and is not marked.
  await page.goto('/house/emergency');
  await page.getByRole('button', { name: 'Add a number' }).click();
  await expect(sheet.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();

  // The household budget's forms, opened from a renewal (which is on every plan), are marked too.
  await page.goto(`/renewals/${await addRenewal(page)}`);
  await expect(page.getByRole('button', { name: /^Price is changing\s+Plus$/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: /^Paid monthly\? Add the payment\s+Plus$/ })).toBeDisabled();

  // A refusal of something with no form is said once, however often it is tried.
  await page.goto('/vehicles/veh1');
  for (let i = 0; i < 2; i++) {
    const refused = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/api/vehicles/veh1'));
    await page.getByRole('button', { name: 'We no longer have it' }).click();
    await refused;
    await expect(page.locator('.h-toast').first()).toContainText('Plus');
  }
  // Time for the second message to appear, but not for the first to fade by itself.
  await page.waitForTimeout(500);
  expect(await page.locator('.h-toast').count()).toBe(1);

  // The buttons are only a courtesy: the server still refuses by itself.
  const direct = await page.request.post('/api/vehicles', { data: { nickname: 'Another' } });
  expect(direct.status()).toBe(403);
  expect((await direct.json()).error).toBe('plus_required');
});

/** Saved records with a button of their own beside them. `due`: how soon, which the button must not cover. */
const ROWS = [
  { at: '/vehicles/veh1', row: '.veh-row', record: 'Road tax', text: '.veh-row__text', due: '21 days', button: 'Taxed', heading: 'Key dates' },
  { at: '/house/maintenance', row: '.house-job', record: 'Test smoke and CO alarms', text: '.house-row__text', due: 'Was due 11 days ago', button: 'Done', heading: 'Overdue' },
  { at: '/occasions/gifts', row: '.occ-row', record: 'Grandma', text: '.occ-row__text', due: null, button: 'Idea', heading: 'People we buy for' },
  // Under the idea, beside the faces of everyone who likes it. Marked on “Add an idea” above the list.
  { at: '/trips/tri1/ideas', row: '.trips-idea', record: 'Crab fishing off the pier', text: '.trips-idea__text', due: null, button: 'Add to plan', heading: null },
];

test('on a phone on Free, a greyed out button leaves the saved record beside it as much room as with Plus', async ({ server, newDevice }) => {
  test.setTimeout(180_000);
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  leftFromPlus(server);

  /** How wide each record's words are, once the button is as it should be on this plan. */
  const measure = async (plus: boolean) => {
    const widths: Record<string, number> = {};
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      for (const { at, row, record, text, due, button, heading } of ROWS) {
        const where = `${at} at ${width} px, ${plus ? 'Plus' : 'Free'}`;
        await page.goto(at);
        const line = page.locator('main').locator(row).filter({ hasText: record });
        const action = line.locator('.h-btn').filter({ hasText: button });
        if (plus) await expect(action, where).toBeEnabled();
        else await expect(action, where).toBeDisabled();
        // Said once, in the section's heading.
        if (heading && !plus) await expect.soft(page.getByRole('region', { name: heading }).locator('.h-section-title'), where).toContainText('Plus');
        const place = await box(action);
        expect.soft(place.x + place.width, `the button is all on the screen: ${where}`).toBeLessThanOrEqual(width);
        widths[`${at} at ${width} px`] = Math.round((await box(line.locator(text))).width);
        if (due) expect.soft(overlap(place, await box(line.getByText(due, { exact: true }))), `the button covers “${due}”: ${where}`).toBe(false);
      }
    }
    return widths;
  };
  const free = await measure(false);
  await reportPlus(page);
  const plus = await measure(true);
  for (const [where, width] of Object.entries(free)) expect.soft(width, `room for the record: ${where}`).toBeGreaterThanOrEqual(plus[where]!);
});

test('with Plus, none of it is greyed out', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  await setUpHousehold(page, server, madeUpPerson());
  await reportPlus(page);
  for (const [at, name] of [
    ['/vehicles', 'Add a vehicle'],
    ['/house/projects', 'New project'],
    ['/house/contacts', 'Add'],
    ['/occasions/gifts', 'Add someone'],
    ['/money/goals', 'New goal'],
  ] as const) {
    await page.goto(at);
    await expect(page.locator('main').getByRole('button', { name, exact: true }).first(), at).toBeEnabled();
    await expect(page.locator('main .lic-badge'), at).toHaveCount(0);
  }
  await page.goto('/vehicles');
  await page.locator('main').getByRole('button', { name: 'Add a vehicle', exact: true }).first().click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Add vehicle', exact: true })).toBeEnabled();
});
