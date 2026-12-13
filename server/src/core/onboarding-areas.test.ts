/**
 * "Which areas to use" (the last guided-setup step, Settings → Areas of Homewick): switching an area off
 * hides it everywhere — its routes, search, Ember's tools, the wall display, the agenda — and keeps
 * its data; switching it back on brings everything back.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HouseholdSettings, ModuleKey } from '@homewick/shared';
import { createTestApp, type TestApp } from '../test/helpers.js';
import { displayCookie } from '../test/scenario-kit.js';
import { MODULE_KEYS } from './modules.js';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

/** One read route per area. */
const PROBE: Record<ModuleKey, string> = {
  lists: '/api/lists',
  chores: '/api/chores',
  meals: '/api/meals/recipes',
  photos: '/api/albums',
  discover: '/api/discover/deals',
  occasions: '/api/occasions',
  trips: '/api/trips',
  pets: '/api/pets',
  medicines: '/api/medicines',
  house: '/api/house/items',
  smarthome: '/api/smarthome/status',
  vehicles: '/api/vehicles',
  money: '/api/money/payments',
  renewals: '/api/renewals',
};

const setOff = (keys: ModuleKey[]) => t.api<HouseholdSettings>('PATCH', '/api/settings', { disabledModules: keys });

describe('switching areas off and on', () => {
  it('every area answers "switched off" on its routes while off, and comes back', async () => {
    for (const key of MODULE_KEYS) {
      await setOff([key]);
      const res = await t.api('GET', PROBE[key]);
      expect(res.status, key).toBe(404);
      expect(res.body.error, key).toBe('module_off');
    }
    await setOff([]);
    for (const key of MODULE_KEYS) {
      const res = await t.api('GET', PROBE[key]);
      expect(res.body?.error, key).not.toBe('module_off');
    }
  });

  it('keeps the data while off', async () => {
    const pet = await t.api('POST', '/api/pets', { name: 'Biscuit', species: 'dog' });
    expect(pet.status).toBe(200);
    const list = await t.api('POST', '/api/lists', { name: 'Garden jobs', type: 'todo' });
    await setOff(['pets', 'lists']);
    expect((await t.api('GET', `/api/pets/${pet.body.id}`)).status).toBe(404);
    await setOff([]);
    expect((await t.api('GET', '/api/pets')).body.map((p: { name: string }) => p.name)).toContain('Biscuit');
    expect((await t.api('GET', `/api/lists/${list.body.id}`)).body.name).toBe('Garden jobs');
  });

  it('search leaves out a switched-off area', async () => {
    const search = t.app.services.search;
    if (!search) return; // platform search not present in this build
    search.provider('pets', () => [{ module: 'pets', type: 'pet', id: 'p1', title: 'Biscuit the dog', url: '/pets/p1' }]);
    const hits = async () => JSON.stringify((await t.api('GET', '/api/search?q=Biscuit')).body);
    expect(await hits()).toContain('Biscuit the dog');
    await setOff(['pets']);
    expect(await hits()).not.toContain('Biscuit the dog');
    await setOff([]);
    expect(await hits()).toContain('Biscuit the dog');
  });

  it("Ember isn't offered a switched-off area's tools", async () => {
    const { toolsFor } = await import('../modules/assistant/tools.js');
    const names = () => toolsFor({ app: t.app, role: 'admin' } as never).map((x) => x.name);
    const before = names();
    const petTools = before.filter((n) => /pet/.test(n));
    expect(petTools.length).toBeGreaterThan(0);
    await setOff(['pets']);
    expect(names().filter((n) => /pet/.test(n))).toEqual([]);
    await setOff([]);
    expect(names()).toEqual(before);
  });

  it("the wall display loses the area's panels and gets them back", async () => {
    await t.api('PATCH', '/api/settings', { display: { panels: ['clock', 'pets', 'chores', 'lists'] } });
    const display = await displayCookie(t);
    const panels = async () => {
      const res = await t.app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: display } });
      const s = res.json() as HouseholdSettings;
      return { panels: s.display.panels, off: s.disabledModules };
    };
    expect((await panels()).panels).toEqual(['clock', 'pets', 'chores', 'lists']);
    await setOff(['pets', 'chores']);
    const off = await panels();
    expect(off.panels).toEqual(['clock', 'lists']);
    expect(off.off).toEqual(expect.arrayContaining(['pets', 'chores']));
    await setOff([]);
    expect((await panels()).panels).toEqual(['clock', 'pets', 'chores', 'lists']);
  });

  it('everyone can see which areas are off (the web hides them from navigation and Today)', async () => {
    await setOff(['money']);
    const child = await t.addMember({ name: 'Kid', role: 'child' });
    const res = await t.app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: child.cookie } });
    expect((res.json() as HouseholdSettings).disabledModules).toEqual(['money']);
  });
});
