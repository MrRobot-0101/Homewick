/** Hiding every listing of a grouped card is one request, so a lost connection cannot leave it half hidden. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addDays, localDate } from '../../../core/util.js';
import { createTestApp, type TestApp } from '../../../test/helpers.js';
import { noInternet } from '../../../test/scenario-kit.js';
import type { IngestMeta, SourcedEvent } from '../sources/types.js';
import { createEventIngest } from './ingest.js';
import { localEventsOf } from './setup.js';

const TZ = 'Europe/London';
const today = () => localDate(TZ);
const meta = (): IngestMeta => ({
  sourceId: 'icsfeeds',
  label: 'icsfeeds',
  priority: 1,
  complete: true,
  notModified: false,
  at: new Date(),
  window: { from: today(), to: addDays(today(), 366), fromUtc: new Date(`${today()}T00:00:00Z`), toUtc: new Date(`${addDays(today(), 367)}T00:00:00Z`) },
});
const film = (id: string, venue: string, day: number, hour: number, title = 'North Star'): SourcedEvent => ({
  sourceEventId: id,
  title,
  allDay: false,
  start: `${addDays(today(), day)}T${String(hour).padStart(2, '0')}:00:00Z`,
  end: null,
  venue,
  town: 'Larkmoor',
  latitude: 52.2,
  longitude: -1.2,
  currency: 'GBP',
  url: `https://cinema.example/${id}`,
  tags: ['Cinema', 'Film'],
});

let t: TestApp;
beforeEach(async () => {
  noInternet();
  t = await createTestApp({ edition: 'plus' });
  await t.api('PUT', '/api/discover/prefs', { home: { label: 'Larkmoor', latitude: 52.2, longitude: -1.2 } });
  const le = localEventsOf(t.app)!;
  createEventIngest({ store: le.service.store, timezone: le.service.tz }).ingest([film('a', 'Odeon', 3, 18), film('b', 'Picturehouse', 2, 14), film('c', 'Odeon', 5, 11, 'North Star (Subtitled)')], meta());
});
afterEach(async () => t.close());

const cards = async (cookie: string, query = 'group=true') => {
  const res = await t.app.inject({ method: 'GET', url: `/api/discover/local?${query}`, headers: { cookie } });
  expect(res.statusCode).toBe(200);
  return res.json().events as { id: string; title: string; venue: string; alsoAt?: { id: string; title: string; format: string | null }[] }[];
};

describe('lead and bulk hide', () => {
  it('leads with the earliest showing by date and the nearest by category', async () => {
    const byDate = await cards(t.cookie, 'group=true&lead=earliest');
    expect(byDate).toHaveLength(1);
    expect(byDate[0].venue).toBe('Picturehouse');
    expect(byDate[0].alsoAt!.map((s) => s.title)).toEqual(['North Star', 'North Star (Subtitled)']);
    expect(byDate[0].alsoAt![1].format).toBe('Subtitled');
  });

  it('hides all listings in one request and brings them back with Undo', async () => {
    const [card] = await cards(t.cookie);
    const ids = [card.id, ...card.alsoAt!.map((s) => s.id)];
    expect(ids).toHaveLength(3);
    const hide = await t.api('PUT', '/api/discover/local/hidden', { ids, on: true });
    expect(hide.status).toBe(200);
    expect(await cards(t.cookie)).toHaveLength(0);
    expect((await t.api('PUT', '/api/discover/local/hidden', { ids, on: false })).status).toBe(200);
    expect(await cards(t.cookie)).toHaveLength(1);
  });

  it('changes nothing when one id is unknown', async () => {
    const [card] = await cards(t.cookie);
    const res = await t.api('PUT', '/api/discover/local/hidden', { ids: [card.id, 'nosuchevent1'], on: true });
    expect(res.status).toBe(404);
    expect(await cards(t.cookie)).toHaveLength(1);
  });

  it('is each person\'s own mark, and a wall display cannot make it', async () => {
    const [card] = await cards(t.cookie);
    const ids = [card.id, ...card.alsoAt!.map((s) => s.id)];
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const child = await t.addMember({ name: 'Kit', role: 'child', birthday: '2016-01-01' });
    const display = await t.pairDisplay();
    const put = (cookie: string) => t.app.inject({ method: 'PUT', url: '/api/discover/local/hidden', headers: { cookie }, payload: { ids, on: true } });
    expect((await put(display.cookie)).statusCode).toBe(403);
    expect((await put(child.cookie)).statusCode).toBe(200);
    expect(await cards(child.cookie)).toHaveLength(0);
    // Hiding is per person: the admin and the other adult still see it.
    expect(await cards(t.cookie)).toHaveLength(1);
    expect(await cards(adult.cookie)).toHaveLength(1);
    expect((await put(adult.cookie)).statusCode).toBe(200);
  });
});

describe('a busy month', () => {
  it('is shown whole in the calendar layer and the month view, and still cut in the long list', async () => {
    const le = localEventsOf(t.app)!;
    const many = Array.from({ length: 520 }, (_, i) => film(`m${i}`, 'Odeon', 1 + (i % 20), 12, `Picture number${i}`));
    createEventIngest({ store: le.service.store, timezone: le.service.tz }).ingest(many, meta());
    const get = async (url: string) => (await t.app.inject({ method: 'GET', url, headers: { cookie: t.cookie } })).json();
    const range = `from=${today()}&to=${addDays(today(), 30)}`;
    const layer = await get(`/api/discover/layer?${range}`);
    expect(layer.length).toBeGreaterThan(520);
    expect((await get(`/api/discover/local?${range}`)).events).toHaveLength(layer.length);
    expect((await get('/api/discover/local')).events).toHaveLength(500);
  }, 30_000);
});
