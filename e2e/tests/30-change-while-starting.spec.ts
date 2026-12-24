import { expect, test } from '../support/fixtures.ts';
import { londonToday, madeUpPerson, setUpHousehold } from '../support/steps.ts';

/** `held` is the request that is slow to be answered while the event is added. */
for (const held of ['its first read of the calendar', 'its live connection']) {
  test(`a wall display shows an event added while it was starting and still waiting for ${held}`, async ({ server, newDevice }) => {
    const admin = await newDevice();
    await setUpHousehold(admin.page, server, madeUpPerson());
    const { page, context } = await newDevice();
    await context.addCookies(await admin.context.cookies());

    let reached!: () => void;
    const waiting = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    const slow = held === 'its live connection' ? /\/api\/stream$/ : /\/api\/events\?/;
    await page.route(slow, async (route) => {
      if (!first) return route.fallback();
      first = false;
      if (held === 'its live connection') {
        reached();
        await released;
        return route.continue();
      }
      // The server answers from before the event was added; the answer is slow to arrive.
      const response = await route.fetch();
      reached();
      await released;
      await route.fulfill({ response });
    });

    const calendarRead = held === 'its live connection' ? page.waitForResponse(/\/api\/events\?/) : null;
    await page.goto('/display');
    await waiting;
    await calendarRead;
    // The other one is ready.
    await page.waitForTimeout(1_000);
    const day = londonToday();
    const added = await admin.page.request.post('/api/events', { data: { title: 'Late addition', allDay: true, start: day, end: day } });
    expect(added.ok(), await added.text()).toBe(true);
    await page.waitForTimeout(500);
    release();
    await expect(page.getByText('Late addition').first()).toBeVisible({ timeout: 10_000 });
  });
}
