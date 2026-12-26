/**
 * Visitors may be near a wall display, so it is never sent the notes the family writes: its panels do not show them,
 * and its browser cannot fetch them either. One test for each place that has such notes; everyone else still gets them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addDays, localDate } from './util.js';
import { createTestApp, type TestApp } from '../test/helpers.js';

const NOTE = 'Tell nobody about the surprise';
let t: TestApp;
let wall: string;
let today: string;
beforeEach(async () => {
  t = await createTestApp();
  wall = (await t.pairDisplay('Hall')).cookie;
  today = localDate('Europe/London');
});
afterEach(() => t.close());

const make = async <T = { id: string }>(method: 'POST' | 'PUT' | 'PATCH', url: string, body: object): Promise<T> => {
  const res = await t.api<T>(method, url, body);
  expect(res.status, `${url}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body;
};
const send = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) => t.app.inject({ method, url, headers: { cookie: wall }, payload });

/** The admin's answer has the note; the display's has the same record (its name) without it. */
async function keptFromTheWall(url: string, name: string): Promise<void> {
  expect(JSON.stringify((await t.api('GET', url)).body), url).toContain(NOTE);
  const res = await send('GET', url);
  expect(res.statusCode, url).toBe(200);
  expect(res.body, url).toContain(name);
  expect(res.body, url).not.toContain(NOTE);
}

describe('notes a wall display is never sent', () => {
  it('on the bucket list', async () => {
    await make('POST', '/api/occasions/bucket', { title: 'See the seals', notes: NOTE, targetDate: addDays(today, 5) });
    await keptFromTheWall('/api/occasions/bucket', 'See the seals');
    // Nor in what is coming up, or the day's summary.
    for (const url of [`/api/agenda?from=${today}&to=${addDays(today, 10)}`, '/api/assistant/briefing']) {
      const res = await send('GET', url);
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).not.toContain(NOTE);
    }
    expect((await send('GET', '/api/occasions/search?q=surprise')).statusCode).toBe(403);
    expect((await send('GET', '/api/search?q=surprise')).statusCode).toBe(403);
  });

  it('on a bucket-list item that has been done', async () => {
    const { id } = await make('POST', '/api/occasions/bucket', { title: 'See the seals' });
    await make('POST', `/api/occasions/bucket/${id}/done`, { notes: NOTE });
    await keptFromTheWall('/api/occasions/bucket', 'See the seals');
  });

  it('on a list’s items', async () => {
    const list = await make('POST', '/api/lists', { name: 'Jobs' });
    await make('POST', `/api/lists/${list.id}/items`, { text: 'Hide the parcel', notes: NOTE });
    await keptFromTheWall(`/api/lists/${list.id}`, 'Hide the parcel');
  });

  it('when it ticks, tops up or tries to change the note of a list’s item, and the note is kept', async () => {
    const list = await make('POST', '/api/lists', { name: 'Shopping', type: 'shopping' });
    const item = await make('POST', `/api/lists/${list.id}/items`, { text: 'Cake', notes: NOTE });
    const url = `/api/lists/${list.id}/items/${item.id}`;
    const answers = [
      await send('POST', `/api/lists/${list.id}/items`, { text: 'Cake' }), // already on the list: topped up
      await send('PATCH', url, { notes: 'Mine', base: { notes: 'An older note' } }), // a note is there already
      await send('PATCH', url, { done: true }),
    ];
    expect(answers.map((r) => r.statusCode)).toEqual([200, 403, 200]);
    for (const res of answers) expect(res.body).not.toContain(NOTE);
    expect((await t.api('GET', `/api/lists/${list.id}`)).body.items[0]).toMatchObject({ notes: NOTE, done: true });
  });

  it('and an edit from the wall answers the same whatever the note says', async () => {
    const list = await make('POST', '/api/lists', { name: 'Jobs' });
    const item = await make('POST', `/api/lists/${list.id}/items`, { text: 'Hide the parcel', notes: NOTE });
    const url = `/api/lists/${list.id}/items/${item.id}`;
    const edits = [
      { notes: NOTE, base: { notes: 'Not what it says' } },
      { notes: 'Not what it says', base: { notes: NOTE } },
      { notes: 'Something else', base: { notes: '' } },
    ];
    const answers = [];
    for (const edit of edits) answers.push(await send('PATCH', url, edit));
    expect(answers.map((r) => r.statusCode)).toEqual([403, 403, 403]);
    expect(new Set(answers.map((r) => r.body)).size).toBe(1);
    expect((await t.api('GET', `/api/lists/${list.id}`)).body.items[0]).toMatchObject({ notes: NOTE });
  });

  it('on the bins', async () => {
    await make('POST', '/api/bins', { name: 'Recycling', rrule: 'FREQ=WEEKLY', startDate: today, notes: NOTE });
    await keptFromTheWall('/api/bins', 'Recycling');
  });

  it('on what is in the kitchen', async () => {
    await make('POST', '/api/meals/inventory', { name: 'Trifle', place: 'fridge', dateKind: 'use-by', expiresOn: addDays(today, 1), notes: NOTE });
    for (const url of ['/api/meals/inventory', '/api/meals/today', '/api/meals/use-it-up']) await keptFromTheWall(url, 'Trifle');
  });

  it('on a planned meal', async () => {
    await make('PUT', '/api/meals/plan', { date: today, slot: 'dinner', title: 'Fish pie', note: NOTE });
    for (const url of ['/api/meals/plan', '/api/meals/week', '/api/meals/today']) await keptFromTheWall(url, 'Fish pie');
  });

  it('on a meal someone asked for', async () => {
    await make('POST', '/api/meals/requests', { title: 'Pancakes', note: NOTE });
    for (const url of ['/api/meals/requests', '/api/meals/week']) await keptFromTheWall(url, 'Pancakes');
  });

  it('on a photo album', async () => {
    const { id } = await make('POST', '/api/albums', { title: 'Seaside', description: NOTE });
    for (const url of ['/api/albums', `/api/albums/${id}`]) await keptFromTheWall(url, 'Seaside');
  });
});
