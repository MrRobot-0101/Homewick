import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, InventoryItem, MealRequest, Recipe } from '@homewick/shared';

const push = vi.hoisted(() => ({
  sendNotification: vi.fn(async (..._args: unknown[]) => ({ statusCode: 201, body: '', headers: {} })),
  generateVAPIDKeys: vi.fn(() => ({ publicKey: `B${'k'.repeat(86)}`, privateKey: 'p'.repeat(43) })),
}));
vi.mock('web-push', () => ({ default: push, ...push }));

import { createTestApp, type TestApp } from '../../test/helpers.js';
import { getRuntime } from '../notifications/service.js';
import { runMealNudges } from './index.js';
import { mealsState } from './state.js';

// Today by the real clock, because a notification's own expiry is judged by it. The meals clock is set to this day.
const MON = new Date().toISOString().slice(0, 10);
const NEXT = new Date(Date.parse(`${MON}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const IN_TWO = new Date(Date.parse(`${MON}T00:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10);
let t: TestApp;
let mum: { member: { id: string }; cookie: string };
let kit: { member: { id: string }; cookie: string };

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
const as = async <T = any>(cookie: string, method: Method, url: string, body?: unknown) => {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
};
const feed = async (cookie: string) => (await as<AppNotification[]>(cookie, 'GET', '/api/notifications')).body;
const settle = () => getRuntime(t.app).idle();
const flush = async () => {
  getRuntime(t.app).flush();
  await settle();
};
const setClock = (iso: string) => {
  mealsState(t.app).now = () => new Date(iso);
};

beforeEach(async () => {
  push.sendNotification.mockReset().mockResolvedValue({ statusCode: 201, body: '', headers: {} });
  t = await createTestApp();
  setClock(`${MON}T10:00:00.000Z`);
  mum = await t.addMember({ name: 'Mum', role: 'adult' } as never);
  kit = await t.addMember({ name: 'Kit', role: 'child' } as never);
});
afterEach(() => t.close());

describe('"Kit would like Pizza night"', () => {
  const ask = async () => {
    const res = await as<MealRequest>(kit.cookie, 'POST', '/api/meals/requests', { title: 'Pizza night' });
    expect(res.status).toBe(200);
    await settle();
    return res.body;
  };

  it('has no button and stays until the request is dealt with', async () => {
    await ask();
    const [note] = await feed(mum.cookie);
    expect(note!.title).toBe('Kit would like Pizza night');
    expect(note!.actions).toBeUndefined();
    await flush();
    expect((await feed(mum.cookie))[0]!.outcome).toBeUndefined();
  });

  it.each([
    ['declined', (id: string) => as(mum.cookie, 'POST', `/api/meals/requests/${id}/decline`, {})],
    ['planned', (id: string) => as(mum.cookie, 'POST', `/api/meals/requests/${id}/plan`, { date: MON })],
    ['taken back', (id: string) => as(kit.cookie, 'DELETE', `/api/meals/requests/${id}`)],
  ])('goes when it is %s', async (_how, deal) => {
    const req = await ask();
    expect((await deal(req.id)).status).toBe(200);
    await flush();
    expect((await feed(mum.cookie))[0]).toMatchObject({ title: 'Kit would like Pizza night', outcome: 'gone' });
  });
});

describe('"Take the beef mince out of the freezer"', () => {
  const setUp = async () => {
    const recipes = (await as<Recipe[]>(t.cookie, 'POST', '/api/meals/starter-recipes/add', { keys: ['spag-bol'] })).body;
    const mince = (await as<InventoryItem>(t.cookie, 'POST', '/api/meals/inventory', { name: 'Beef mince', place: 'freezer' })).body;
    const peas = (await as<InventoryItem>(t.cookie, 'POST', '/api/meals/inventory', { name: 'Leftover chilli', place: 'freezer' })).body;
    await as(t.cookie, 'PUT', '/api/meals/plan', { date: MON, recipeId: recipes[0]!.id, cookId: mum.member.id });
    setClock(`${MON}T07:35:00.000Z`);
    expect(await runMealNudges(t.app)).toMatchObject({ defrost: true });
    await settle();
    return { mince, peas };
  };

  it('has no button, names the day, and expires at the end of that day', async () => {
    await setUp();
    const [note] = await feed(mum.cookie);
    expect(note!.title).toBe('Take the beef mince out of the freezer');
    expect(note!.actions).toBeUndefined();
    const stored = getRuntime(t.app).store as unknown as { own(m: string, q: { id: string }): { about_type?: string; about_id?: string; expires_at?: string } | undefined };
    const row = stored.own(mum.member.id, { id: note!.id })!;
    expect(row).toMatchObject({ about_type: 'defrost', about_id: MON, expires_at: `${NEXT}T00:00:00.000Z` });
  });

  it('goes when the thing has left the freezer', async () => {
    const { mince } = await setUp();
    await flush();
    expect((await feed(mum.cookie))[0]!.outcome).toBeUndefined();
    await as(t.cookie, 'POST', `/api/meals/inventory/${mince.id}/move`, { place: 'fridge' });
    await flush();
    expect((await feed(mum.cookie))[0]!.outcome).toBe('gone');
  });

  it('goes when the thing is used up', async () => {
    const { mince } = await setUp();
    await as(t.cookie, 'POST', `/api/meals/inventory/${mince.id}/use`, {});
    await flush();
    expect((await feed(mum.cookie))[0]!.outcome).toBe('gone');
  });

  it('is out of date once the day has passed', async () => {
    await setUp();
    setClock(`${NEXT}T09:00:00.000Z`);
    await flush();
    expect((await feed(mum.cookie))[0]!.outcome).toBe('expired');
  });
});

describe('use-by reminders', () => {
  it('have no "used" button: using it up removes the item and the app can only put it back for a few seconds', async () => {
    const item = (await as<InventoryItem>(t.cookie, 'POST', '/api/meals/inventory', { name: 'Chicken breast', place: 'fridge', expiresOn: IN_TWO, dateKind: 'use-by' })).body;
    await t.app.registry.sendDueReminders(new Date(`${MON}T12:00:00Z`));
    await settle();
    const note = (await feed(t.cookie)).find((n) => n.title.includes('Chicken breast'));
    expect(note).toBeTruthy();
    expect(note!.actions).toBeUndefined();
    // Using it ends the reminder all the same (the area stops listing it).
    await as(t.cookie, 'POST', `/api/meals/inventory/${item.id}/use`, {});
    await flush();
    expect((await feed(t.cookie)).find((n) => n.title.includes('Chicken breast'))!.outcome).toBeTruthy();
  });
});
