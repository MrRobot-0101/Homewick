import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, GiftIdea, Wishlist, WishlistItem } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { getRuntime } from '../notifications/service.js';

let t: TestApp;
let owner: { member: { id: string }; cookie: string };
let bystander: { member: { id: string }; cookie: string };
let item: WishlistItem;

const as = async <T = any>(cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
};
const feed = async (cookie: string) => (await as<AppNotification[]>(cookie, 'GET', '/api/notifications')).body.filter((n) => n.kind === 'occasion');
const flush = async () => {
  getRuntime(t.app).flush();
  await getRuntime(t.app).idle();
};
const edit = async (title: string) => {
  await as(owner.cookie, 'PATCH', `/api/occasions/wishlists/items/${item.id}`, { title });
  await getRuntime(t.app).idle();
};

beforeEach(async () => {
  t = await createTestApp();
  owner = await t.addMember({ name: 'Robin', role: 'adult' });
  bystander = await t.addMember({ name: 'Jo', role: 'adult' });
  item = (await as<WishlistItem>(owner.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Lego set' })).body;
  // The admin says they are getting it.
  const claim = await as<GiftIdea>(t.cookie, 'POST', `/api/occasions/wishlists/items/${item.id}/claim`, { occasionId: 'christmas' });
  expect(claim.status).toBe(200);
});
afterEach(() => t.close());

describe('news that a wishlist item changed', () => {
  it('reaches only the person getting it, never the owner or anyone else', async () => {
    await edit('Lego castle');
    expect(await feed(owner.cookie)).toEqual([]);
    expect(await feed(bystander.cookie)).toEqual([]);
    const [mine] = await feed(t.cookie);
    expect(mine).toMatchObject({ title: expect.stringContaining('Lego castle') });
    expect(mine!.actions).toBeUndefined();
    // The owner cannot reach it by trying either.
    expect((await as(owner.cookie, 'POST', '/api/notifications/act', { id: mine!.id, action: 'done' })).status).toBe(404);
  });

  it('is replaced by a newer change to the same item', async () => {
    await edit('Lego castle');
    // (The key of each change includes the time, so two in the same millisecond would count as one.)
    await new Promise((r) => setTimeout(r, 5));
    await edit('Lego castle, the big one');
    const live = (await feed(t.cookie)).filter((n) => !n.outcome);
    expect(live).toHaveLength(1);
    expect(live[0]!.title).toContain('the big one');
  });

  it('is sent only a few times in ten minutes, however often the item is edited', async () => {
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const send = vi.spyOn(t.app.services.notify!, 'send');
    for (let i = 0; i < 10; i++) {
      now += 1_000;
      await edit(`Lego castle ${i}`);
    }
    expect(send).toHaveBeenCalledTimes(3);
    now += 10 * 60_000;
    await edit('Lego castle, later');
    expect(send).toHaveBeenCalledTimes(4);
    clock.mockRestore();
  });

  it('goes when the item is deleted', async () => {
    await edit('Lego castle');
    await as(owner.cookie, 'DELETE', `/api/occasions/wishlists/items/${item.id}`);
    await flush();
    const mine = await feed(t.cookie);
    expect(mine.filter((n) => n.title.includes('changed')).every((n) => n.outcome === 'gone')).toBe(true);
  });

  it('goes when the person stops getting it', async () => {
    await edit('Lego castle');
    expect((await feed(t.cookie))[0]!.outcome).toBeUndefined();
    await as(t.cookie, 'DELETE', `/api/occasions/wishlists/items/${item.id}/claim`);
    await flush();
    expect((await feed(t.cookie))[0]!.outcome).toBe('gone');
    const lists = (await as<Wishlist[]>(owner.cookie, 'GET', '/api/occasions/wishlists')).body;
    expect(JSON.stringify(lists)).not.toContain('claims":[{');
  });
});
