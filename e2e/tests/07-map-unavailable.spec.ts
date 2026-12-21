import { test, expect } from '../support/fixtures.ts';
import { londonToday, madeUpPerson, setUpHousehold } from '../support/steps.ts';

test.describe('when the map pictures cannot be fetched', () => {
  // The server asks the map service for the pictures and is refused, as it would be if the service were down.
  test.use({ expectedRefusals: ['tile.openstreetmap.org'] });

  test('an event says the map is unavailable and keeps its address and directions', async ({ server, newDevice }) => {
    const { page } = await newDevice();
    await setUpHousehold(page, server, madeUpPerson());

    // An event with an exact place, saved straight through the API so that no place search is needed.
    // The place is a public landmark, not anyone's home.
    const day = londonToday();
    const made = await page.request.post('/api/events', {
      data: {
        title: 'Museum trip',
        start: `${day}T10:00:00.000Z`,
        end: `${day}T12:00:00.000Z`,
        location: 'Trafalgar Square',
        place: { name: 'Trafalgar Square', address: 'Trafalgar Square, London', lat: 51.508, lon: -0.128, source: 'pin', osmRef: null },
      },
    });
    expect(made.ok(), await made.text()).toBeTruthy();
    const event = await made.json();

    await page.goto(`/calendar?event=${event.id}`);
    const details = page.getByRole('dialog');
    await expect(details.getByText('Museum trip')).toBeVisible();

    // The notice appears by itself once the pictures have failed, and is announced as a status.
    await expect(details.getByRole('status').filter({ hasText: 'Map unavailable' })).toBeVisible({ timeout: 20_000 });

    // What still works is still there: the address, and the ways to get directions.
    await expect(details.getByText('Trafalgar Square, London')).toBeVisible();
    for (const name of ['Google Maps', 'Apple Maps', 'OpenStreetMap']) {
      await expect(details.getByRole('link', { name: new RegExp(name) })).toBeVisible();
    }
  });
});
