import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgendaItem, CostItem, HouseholdSettings, MemberPrefs } from '@homewick/shared';
import { createTestApp, type TestApp } from '../test/helpers.js';
import { cleanModuleKeys, jobModule, moduleForKind, moduleForPath } from './modules.js';

const agendaItem = (over: Partial<AgendaItem> = {}): AgendaItem => ({
  id: 'a1',
  module: 'pets',
  date: '2030-01-10',
  endDate: null,
  time: null,
  title: 'Vet',
  detail: null,
  icon: '🐶',
  url: '/pets',
  memberIds: [],
  adultOnly: false,
  hiddenFrom: [],
  remindDaysBefore: [],
  notifyKind: 'pet',
  ...over,
});

const cost = (over: Partial<CostItem> = {}): CostItem => ({
  id: 'c1',
  module: 'pets',
  label: 'Pet insurance',
  category: 'pets',
  amount: 12,
  frequency: 'monthly',
  nextDue: null,
  endsOn: null,
  url: '/pets',
  estimated: false,
  ...over,
});

describe('background jobs of switched-off areas', () => {
  it('knows which area a job belongs to from its name', () => {
    expect(jobModule('vehicles-prices')).toBe('vehicles');
    expect(jobModule('smarthome-tick')).toBe('smarthome');
    expect(jobModule('meals-nudges')).toBe('meals');
    expect(jobModule('agenda-reminders')).toBeNull();
    expect(jobModule('notifications-prune')).toBeNull();
    expect(jobModule('council-bins')).toBeNull();
  });
});

describe('switchable areas', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  it('maps paths and notification kinds to areas', () => {
    expect(moduleForPath('/api/pets')).toBe('pets');
    expect(moduleForPath('/api/pets/abc/feeds')).toBe('pets');
    expect(moduleForPath('/api/petstore')).toBeNull();
    expect(moduleForPath('/api/energy/comparison')).toBe('renewals');
    expect(moduleForPath('/api/events')).toBeNull();
    expect(moduleForKind('pet')).toBe('pets');
    expect(moduleForKind('event')).toBeNull();
    expect(cleanModuleKeys(['pets', 'pets', 'nope', 3])).toEqual(['pets']);
  });

  it('everything is on by default', async () => {
    const s = await t.api<HouseholdSettings>('GET', '/api/settings');
    expect(s.body.disabledModules).toEqual([]);
    expect(t.app.moduleEnabled('pets')).toBe(true);
    expect(t.app.moduleEnabled('calendar')).toBe(true);
  });

  it('a switched-off area answers 404, leaves the registry and stays quiet — and comes back intact', async () => {
    t.app.registry.agenda('pets', () => [agendaItem()]);
    t.app.registry.costs('pets', () => [cost()]);
    const list = await t.api('POST', '/api/lists', { name: 'Shopping' });
    expect(list.status).toBe(200);

    const off = await t.api<HouseholdSettings>('PATCH', '/api/settings', { disabledModules: ['pets', 'lists', 'made-up'] });
    expect(off.body.disabledModules).toEqual(['pets', 'lists']);

    expect((await t.api('GET', '/api/lists')).status).toBe(404);
    expect((await t.api('GET', '/api/agenda?from=2030-01-01&to=2030-01-31')).body).toEqual([]);
    expect((await t.api('GET', '/api/costs')).body).toEqual([]);

    await t.app.services.notify!.send({ kind: 'pet', title: 'Feed Biscuit', body: '', url: '/pets' });
    await t.app.services.notify!.send({ kind: 'event', title: 'Dentist', body: '', url: '/calendar' });
    const inbox = await t.api<{ items?: { title: string }[] } | { title: string }[]>('GET', '/api/notifications');
    const titles = JSON.stringify(inbox.body);
    expect(titles).not.toContain('Feed Biscuit');
    expect(titles).toContain('Dentist');

    await t.api('PATCH', '/api/settings', { disabledModules: [] });
    const lists = await t.api<{ name: string }[]>('GET', '/api/lists');
    expect(lists.status).toBe(200);
    expect(lists.body.map((l) => l.name)).toContain('Shopping');
    expect((await t.api<AgendaItem[]>('GET', '/api/agenda?from=2030-01-01&to=2030-01-31')).body).toHaveLength(1);
  });

  it('only an admin can switch areas off', async () => {
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const res = await t.app.inject({ method: 'PATCH', url: '/api/settings', headers: { cookie: child.cookie }, payload: { disabledModules: ['money'] } });
    expect(res.statusCode).toBe(403);
  });
});

describe('member layout preferences', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  it('starts with defaults, saves per member and ignores junk', async () => {
    const first = await t.api<MemberPrefs>('GET', '/api/me/prefs');
    expect(first.body).toEqual({ favourites: ['lists', 'chores'], todayHidden: [], todayShown: [], todayOrder: [], todaySizes: {}, appearance: { palette: null, scheme: null } });

    const saved = await t.api<MemberPrefs>('PUT', '/api/me/prefs', { favourites: ['meals', 'meals', 'bogus', 'pets'], todayHidden: ['bins'] });
    expect(saved.body.favourites).toEqual(['meals', 'pets']);
    expect(saved.body.todayHidden).toEqual(['bins']);
    expect((await t.api<MemberPrefs>('PUT', '/api/me/prefs', { todayShown: ['money', 'money'] })).body).toMatchObject({ todayShown: ['money'], todayHidden: ['bins'] });

    const other = await t.addMember({ name: 'Sam', role: 'adult' });
    const theirs = await t.app.inject({ method: 'GET', url: '/api/me/prefs', headers: { cookie: other.cookie } });
    expect(theirs.json()).toEqual({ favourites: ['lists', 'chores'], todayHidden: [], todayShown: [], todayOrder: [], todaySizes: {}, appearance: { palette: null, scheme: null } });

    expect((await t.api('PUT', '/api/me/prefs', { todayHidden: ['<script>'] })).status).toBe(400);
    expect((await t.api('PUT', '/api/me/prefs', { nonsense: true })).status).toBe(400);
  });
});
