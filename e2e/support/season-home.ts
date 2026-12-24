/** A made-up household with a full wall display: everything the seasonal artwork has to sit behind. */
import sharp from 'sharp';
import type { Page } from '@playwright/test';
import { expect } from './fixtures.ts';
import { londonToday } from './steps.ts';

export const dayFrom = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** This time today by a London clock. */
export function londonAt(time: string, date = londonToday()): Date {
  const utc = new Date(`${date}T${time}:00Z`);
  const shown = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(utc);
  return new Date(utc.getTime() - (shown === time ? 0 : 3_600_000));
}

export async function setDisplay(page: Page, display: Record<string, unknown>) {
  const res = await page.request.patch('/api/settings', { data: { display } });
  expect(res.ok(), await res.text()).toBe(true);
}

async function post(page: Page, path: string, data: object) {
  const res = await page.request.post(path, { data });
  expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
  return res.json();
}

export async function fillHousehold(page: Page) {
  const today = londonToday();
  for (const [title, day, from, to] of [['Swimming lesson', 0, '16:00', '16:45'], ['Dentist', 0, '18:10', '18:40'], ['Grandma to tea', 1, '17:00', '19:00'], ['Football training', 2, '10:00', '11:30'], ['Library books due', 3, '09:00', '09:30']] as const) {
    await post(page, '/api/events', { title, start: londonAt(from, dayFrom(today, day)).toISOString(), end: londonAt(to, dayFrom(today, day)).toISOString(), allDay: false });
  }
  await post(page, '/api/bins', { name: 'Recycling', rrule: 'FREQ=WEEKLY', startDate: dayFrom(today, 1) });
  const list = await post(page, '/api/lists', { name: 'Shopping', kind: 'shopping' });
  for (const text of ['Milk', 'Bread', 'Apples', 'Porridge oats', 'Washing-up liquid']) await post(page, `/api/lists/${list.id}/items`, { text });
  for (const title of ['Feed the fish', 'Lay the table', 'Water the plants']) await post(page, '/api/chores', { title, rrule: 'FREQ=DAILY', startDate: today });
  await setDisplay(page, { pinnedListIds: [list.id] });
  const album = await post(page, '/api/albums', { title: 'Seaside' });
  for (const [i, [sky, sea]] of [['#9ec9e8', '#2f6f8f'], ['#f0c79a', '#5a7f6a']].entries()) {
    const art = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1100"><rect width="1600" height="1100" fill="${sky}"/><circle cx="1200" cy="260" r="110" fill="#fff3c4"/><path d="M0 620q400-120 800 0t800 0v480H0z" fill="${sea}"/></svg>`;
    const buffer = await sharp(Buffer.from(art)).jpeg().toBuffer();
    const res = await page.request.post(`/api/albums/${album.id}/photos`, { multipart: { photos: { name: `${i}.jpg`, mimeType: 'image/jpeg', buffer } } });
    expect(res.ok()).toBe(true);
  }
}

/** The forecast is made up too: a test's server has no weather service to ask. */
export async function fakeWeather(page: Page) {
  const conditions = [['cloudy', 'Cloudy'], ['rain', 'Rain'], ['clear', 'Sunny'], ['partly-cloudy', 'Sunny spells']] as const;
  const day = (i: number) => {
    const [condition, summary] = conditions[i % 4]!;
    const date = dayFrom(londonToday(), i);
    return { date, condition, summary, tempMax: 9 - (i % 3), tempMin: 3 + (i % 2), precipitationChance: [10, 70, 5, 20][i % 4], precipitationMm: 0, windSpeedMax: 14, sunrise: londonAt('08:05', date).toISOString(), sunset: londonAt('15:55', date).toISOString(), uvIndexMax: 1, outdoorScore: 40 };
  };
  await page.route('**/api/weather', (route) =>
    route.fulfill({
      json: {
        available: true, locationName: 'Sandhaven', units: 'metric', fetchedAt: new Date().toISOString(),
        current: { time: new Date().toISOString(), temperature: 7, feelsLike: 4, condition: 'cloudy', summary: 'Cloudy', windSpeed: 13, humidity: 81, isDay: true },
        hourly: [], daily: [0, 1, 2, 3, 4, 5, 6].map(day), attribution: null,
      },
    }),
  );
}
