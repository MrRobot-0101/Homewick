/**
 * Deleting things (audit 0.8.5): children can't delete the grown-ups' events or whole family lists, and deleted
 * list things and single dates of a repeating event go to Recently deleted, with an id for an Undo button.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActivityEntry, CalendarEvent, DeletedItem, EventOccurrence, List, ListItem, ListWithItems } from '@homewick/shared';
import { createTestApp, type TestApp } from './helpers.js';

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

const as = (cookie: string) => async <T = any>(method: Method, url: string, body?: unknown) => {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined && { payload: body as object }) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T };
};

const event = async (input: Record<string, unknown>, by = t.api) => {
  const res = await by<CalendarEvent>('POST', '/api/events', { start: '2027-01-10T18:00:00.000Z', end: '2027-01-10T19:00:00.000Z', ...input });
  expect(res.status).toBe(200);
  return res.body;
};

describe('who may delete an event', () => {
  it('stops a child deleting the grown-ups’ events or a whole-family event, but not their own', async () => {
    const tom = await t.addMember({ name: 'Tom' });
    const finn = await t.addMember({ name: 'Finn', role: 'child' });
    const asFinn = as(finn.cookie);
    const kate = await t.addMember({ name: 'Kate' });
    const dateNight = await event({ title: 'Date night', memberIds: [kate.member.id, tom.member.id] });
    const family = await event({ title: 'Family walk' });
    const football = await event({ title: 'Football', memberIds: [finn.member.id] });
    const own = await event({ title: 'Sleepover' }, asFinn);

    const refused = await asFinn<{ message: string }>('DELETE', `/api/events/${dateNight.id}`);
    expect(refused.status).toBe(403);
    expect(refused.body.message).toMatch(/grown-up/);
    expect((await asFinn('DELETE', `/api/events/${family.id}`)).status).toBe(403);
    expect((await t.api('GET', `/api/events/${dateNight.id}`)).status).toBe(200);

    expect((await asFinn('DELETE', `/api/events/${football.id}`)).status).toBe(200);
    expect((await asFinn('DELETE', `/api/events/${own.id}`)).status).toBe(200);
    // Grown-ups can delete anything.
    expect((await as(tom.cookie)('DELETE', `/api/events/${family.id}`)).status).toBe(200);
  });

  it('answers with the Recently deleted id so the toast can undo', async () => {
    const e = await event({ title: 'Dentist' });
    const res = await t.api<{ ok: boolean; trashId: string }>('DELETE', `/api/events/${e.id}`);
    expect(res.body.trashId).toEqual(expect.any(String));
    expect((await t.api('POST', `/api/trash/${res.body.trashId}/restore`)).status).toBe(200);
    expect((await t.api('GET', `/api/events/${e.id}`)).status).toBe(200);
  });

  it('keeps a single date taken out of a series in Recently deleted, and puts it back', async () => {
    const e = await event({ title: 'School run', start: '2027-01-04T08:30:00.000Z', end: '2027-01-04T09:00:00.000Z', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' });
    const day = '2027-01-06T08:30:00.000Z';
    const res = await t.api<{ trashId: string }>('DELETE', `/api/events/${e.id}?scope=one&occurrenceStart=${encodeURIComponent(day)}`);
    expect(res.status).toBe(200);
    const occ = async () => (await t.api<EventOccurrence[]>('GET', '/api/events?from=2027-01-04&to=2027-01-08')).body.map((o) => o.occurrenceStart);
    expect(await occ()).not.toContain(day);

    const trash = (await t.api<DeletedItem[]>('GET', '/api/trash')).body;
    expect(trash.find((i) => i.id === res.body.trashId)?.title).toMatch(/^School run \(Wed 6 Jan/);
    expect((await t.api('POST', `/api/trash/${res.body.trashId}/restore`)).status).toBe(200);
    expect(await occ()).toContain(day);
  });

  it('puts back "this and following" too', async () => {
    const e = await event({ title: 'Swimming', start: '2027-01-04T17:00:00.000Z', end: '2027-01-04T18:00:00.000Z', rrule: 'FREQ=WEEKLY;BYDAY=MO' });
    const from = '2027-01-18T17:00:00.000Z';
    const res = await t.api<{ trashId: string }>('DELETE', `/api/events/${e.id}?scope=following&occurrenceStart=${encodeURIComponent(from)}`);
    const count = async () => (await t.api<EventOccurrence[]>('GET', '/api/events?from=2027-01-01&to=2027-02-28')).body.length;
    expect(await count()).toBe(2);
    expect((await t.api('POST', `/api/trash/${res.body.trashId}/restore`)).status).toBe(200);
    expect(await count()).toBe(8);
  });
});

describe('deleting lists and things on them', () => {
  const lists = async () => (await t.api<List[]>('GET', '/api/lists')).body;

  it('only lets a grown-up delete a whole list', async () => {
    const finn = await t.addMember({ name: 'Finn', role: 'child' });
    const packing = (await t.api<List>('POST', '/api/lists', { name: 'Holiday packing' })).body;
    const refused = await as(finn.cookie)<{ message: string }>('DELETE', `/api/lists/${packing.id}`);
    expect(refused.status).toBe(403);
    expect((await lists()).map((l) => l.name)).toContain('Holiday packing');
    expect((await t.api('DELETE', `/api/lists/${packing.id}`)).status).toBe(200);
  });

  it('keeps a deleted thing in Recently deleted and Activity, and Undo puts it back', async () => {
    const shopping = (await lists()).find((l) => l.type === 'shopping')!;
    const finn = await t.addMember({ name: 'Finn', role: 'child' });
    const item = (await t.api<ListItem>('POST', `/api/lists/${shopping.id}/items`, { text: '6 eggs', notes: 'free range' })).body;

    const res = await as(finn.cookie)<{ trashId: string }>('DELETE', `/api/lists/${shopping.id}/items/${item.id}`);
    expect(res.status).toBe(200);
    expect(res.body.trashId).toEqual(expect.any(String));
    expect((await t.api<ListWithItems>('GET', `/api/lists/${shopping.id}`)).body.items).toHaveLength(0);

    const trash = (await as(finn.cookie)<DeletedItem[]>('GET', '/api/trash')).body;
    expect(trash.map((i) => i.title)).toContain('eggs (from Shopping)');
    const log = (await t.api<{ entries: ActivityEntry[] }>('GET', '/api/activity')).body;
    expect(JSON.stringify(log)).toContain('Finn took “eggs” off Shopping');

    // The child who deleted it can put it back, just as it was.
    expect((await as(finn.cookie)('POST', `/api/trash/${res.body.trashId}/restore`)).status).toBe(200);
    expect((await t.api<ListWithItems>('GET', `/api/lists/${shopping.id}`)).body.items[0]).toMatchObject({ id: item.id, text: 'eggs', quantity: '6', notes: 'free range' });
  });
});
