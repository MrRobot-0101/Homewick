import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgendaItem, CostItem } from '@homewick/shared';
import { cookieFrom, createTestApp, TEST_PIN, type TestApp } from '../test/helpers.js';
import { costsFor, mergeSameThing } from './registry.js';
import { addDays, localDate } from './util.js';

const item = (over: Partial<AgendaItem>): AgendaItem => ({
  id: 'a',
  module: 'x',
  date: '2027-01-10',
  endDate: null,
  time: null,
  title: 'Vet check-up',
  detail: 'Biscuit',
  icon: '🐾',
  url: '/pets/1',
  memberIds: [],
  adultOnly: false,
  hiddenFrom: [],
  remindDaysBefore: [],
  notifyKind: 'pet',
  ...over,
});

const cost = (over: Partial<CostItem>): CostItem => ({
  id: 'c',
  module: 'x',
  label: 'Car finance',
  category: 'transport',
  amount: 250,
  frequency: 'monthly',
  nextDue: null,
  endsOn: null,
  url: '/vehicles/1',
  estimated: false,
  ...over,
});

describe('household registry', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  async function child() {
    const m = await t.api('POST', '/api/members', { parentPin: TEST_PIN, name: 'Kit', role: 'child' });
    const login = await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: t.deviceCookie }, payload: { memberId: m.body.id } });
    return { id: m.body.id as string, cookie: cookieFrom(login, t.deviceCookie) };
  }

  it('merges agenda providers, sorts, and survives a provider that throws', async () => {
    t.app.registry.agenda('pets', () => [item({ id: 'late', date: '2027-01-20' }), item({ id: 'early', date: '2027-01-05', time: '09:00' })]);
    t.app.registry.agenda('broken', () => {
      throw new Error('boom');
    });
    t.app.registry.agenda('trips', () => [item({ id: 'trip', date: '2026-12-28', endDate: '2027-01-03', title: 'Skiing' }), item({ id: 'outside', date: '2027-03-01' })]);
    const res = await t.api('GET', '/api/agenda?from=2027-01-01&to=2027-01-31');
    expect(res.status).toBe(200);
    expect(res.body.map((i: AgendaItem) => `${i.module}:${i.id}`)).toEqual(['trips:trip', 'pets:early', 'pets:late']);
    expect((await t.api('GET', '/api/agenda?from=2027-02-01&to=2027-01-01')).status).toBe(400);
  });

  it('refuses dates that do not exist, or outside the years Homewick keeps', async () => {
    for (const q of [
      'from=2027-01-01&to=9999-99-99',
      'from=9999-12-01&to=9999-12-31',
      'from=2027-02-30&to=2027-03-10',
      'from=2027-13-01',
      'from=nope',
      'from=1899-12-01&to=1899-12-31',
      'to=2027-02-31',
    ]) {
      expect((await t.api('GET', `/api/agenda?${q}`)).status, q).toBe(400);
    }
    for (const q of ['from=2200-12-20', 'from=2200-12-01&to=2200-12-31', 'from=1900-01-01&to=1900-01-31']) {
      expect((await t.api('GET', `/api/agenda?${q}`)).status, q).toBe(200);
    }
  });

  it('hides adult-only items from children and gifts from their recipient', async () => {
    const kid = await child();
    t.app.registry.agenda('money', () => [item({ id: 'bill', adultOnly: true }), item({ id: 'gift', hiddenFrom: [kid.id] }), item({ id: 'open' })]);
    const asKid = await t.app.inject({ method: 'GET', url: '/api/agenda?from=2027-01-01&to=2027-01-31', headers: { cookie: kid.cookie } });
    expect(asKid.json().map((i: AgendaItem) => i.id)).toEqual(['open']);
    const asAdmin = await t.api('GET', '/api/agenda?from=2027-01-01&to=2027-01-31');
    expect(asAdmin.body.map((i: AgendaItem) => i.id).sort()).toEqual(['bill', 'gift', 'open']);
  });

  it('gives a wall display only the areas its own setup allows', async () => {
    t.app.registry.agenda('pets', () => [item({ id: 'vet', module: 'pets' })]);
    t.app.registry.agenda('vehicles', () => [item({ id: 'mot', title: 'MOT' })]);
    t.app.registry.agenda('chores', () => [item({ id: 'bins', title: 'Bins out' })]);
    t.app.registry.agenda('core-thing', () => [item({ id: 'other', title: 'Not an area' })]);
    const displayOf = async (name: string) => {
      const paired = await t.pairDisplay(name);
      return { id: paired.displayLinkId, cookie: paired.cookie };
    };
    const hall = await displayOf('Hall');
    const kitchen = await displayOf('Kitchen');
    expect((await t.api('PATCH', `/api/auth/display-links/${kitchen.id}`, { config: { areas: ['chores'] } })).status).toBe(200);
    const ids = async (cookie?: string) =>
      (cookie ? (await t.app.inject({ method: 'GET', url: '/api/agenda?from=2027-01-01&to=2027-01-31', headers: { cookie } })).json() : (await t.api('GET', '/api/agenda?from=2027-01-01&to=2027-01-31')).body)
        .map((i: AgendaItem) => i.id)
        .sort();
    // Members and a display with no areas of its own see every area that is on.
    expect(await ids()).toEqual(['bins', 'mot', 'other', 'vet']);
    expect(await ids(hall.cookie)).toEqual(['bins', 'mot', 'other', 'vet']);
    // The kitchen display may use chores only: pets and vehicles are left out, like their own routes refuse it.
    expect(await ids(kitchen.cookie)).toEqual(['bins', 'other']);
    expect((await t.app.inject({ method: 'GET', url: '/api/pets', headers: { cookie: kitchen.cookie } })).statusCode).toBe(403);
    // Back to the household's areas.
    await t.api('PATCH', `/api/auth/display-links/${kitchen.id}`, { parentPin: TEST_PIN, config: { areas: null } });
    expect(await ids(kitchen.cookie)).toEqual(['bins', 'mot', 'other', 'vet']);
  });

  it('adds up costs for adults only and drops nonsense amounts', async () => {
    const kid = await child();
    t.app.registry.costs('vehicles', () => [cost({}), cost({ id: 'zero', amount: 0 }), cost({ id: 'nan', amount: Number.NaN })]);
    t.app.registry.costs('pets', () => [cost({ id: 'ins', label: 'Pet insurance', category: 'pets', amount: 22 })]);
    const res = await t.api('GET', '/api/costs');
    // Order follows module registration, which is not part of the contract.
    expect(res.body.map((c: CostItem) => `${c.module}:${c.id}`).sort()).toEqual(['pets:ins', 'vehicles:c']);
    const asKid = await t.app.inject({ method: 'GET', url: '/api/costs', headers: { cookie: kid.cookie } });
    expect(asKid.statusCode).toBe(403);
  });

  it('trusts a link to a calendar event only while the event exists', async () => {
    const event = await t.api<{ id: string }>('POST', '/api/events', { title: 'Biscuit at the vet', start: '2027-01-10T10:00:00.000Z', end: '2027-01-10T10:30:00.000Z', allDay: false });
    expect(event.status).toBeLessThan(300);
    t.app.registry.agenda('pets', () => [
      item({ id: 'linked', eventId: event.body.id }),
      item({ id: 'stale', eventId: 'no-such-event' }),
      item({ id: 'plain' }),
      item({ id: 'birthday', onCalendar: true }),
    ]);
    const read = async () => Object.fromEntries((await t.api<AgendaItem[]>('GET', '/api/agenda?from=2027-01-01&to=2027-01-31')).body.map((a) => [a.id, a]));
    let all = await read();
    expect(all.linked).toMatchObject({ eventId: event.body.id, onCalendar: true });
    expect(all.stale).toMatchObject({ eventId: null, onCalendar: false });
    expect(all.plain).toMatchObject({ eventId: null, onCalendar: false });
    expect(all.birthday).toMatchObject({ eventId: null, onCalendar: true });

    const gone: string[] = [];
    t.app.services.calendar!.onEventDeleted((id) => gone.push(id));
    expect((await t.api('DELETE', `/api/events/${event.body.id}`)).status).toBeLessThan(300);
    expect(gone).toEqual([event.body.id]);
    all = await read();
    expect(all.linked).toMatchObject({ eventId: null, onCalendar: false });
  });

  it('says what sort of figure each cost is, and keeps "part of" only while the other cost is there', async () => {
    t.app.registry.costs('vehicles', () => [
      cost({ id: 'finance' }),
      cost({ id: 'charging', estimated: true, partOf: 'renewals:energy-tariff' }),
      cost({ id: 'balloon', frequency: 'one-off', kind: 'planned' }),
      cost({ id: 'self', partOf: 'vehicles:self' }),
    ]);
    t.app.registry.costs('meals', () => [cost({ id: 'weekly-food', category: 'food', kind: 'allowance' })]);
    const byId = () => Object.fromEntries(t.app.registry.allCosts().map((c) => [`${c.module}:${c.id}`, c]));

    let all = byId();
    expect(all['vehicles:finance']).toMatchObject({ kind: 'committed', estimated: false, subject: null, partOf: null });
    expect(all['vehicles:charging']).toMatchObject({ kind: 'estimated', estimated: true, partOf: null }); // no electricity cost reported yet
    expect(all['vehicles:balloon']!.kind).toBe('planned');
    expect(all['vehicles:self']!.partOf).toBeNull();
    expect(all['meals:weekly-food']!.kind).toBe('allowance');

    t.app.registry.costs('renewals', () => [cost({ id: 'energy-tariff', category: 'utilities', kind: 'estimated', subject: 'energy' })]);
    all = byId();
    expect(all['vehicles:charging']!.partOf).toBe('renewals:energy-tariff');
    expect(all['renewals:energy-tariff']).toMatchObject({ estimated: true, subject: 'energy' });
  });

  it('sends each reminder once, to the right people', async () => {
    const kid = await child();
    const tz = t.app.settings.get().timezone;
    const noon = new Date(`${localDate(tz)}T12:00:00Z`);
    const today = localDate(tz, noon);
    t.app.registry.agenda('occasions', () => [
      item({ id: 'gift', date: addDays(today, 7), title: 'Buy a present for Kit', hiddenFrom: [kid.id], remindDaysBefore: [7, 1], notifyKind: 'occasion' }),
      item({ id: 'mot', date: addDays(today, 3), title: 'MOT', adultOnly: true, remindDaysBefore: [14], notifyKind: 'vehicle' }),
      item({ id: 'walk', date: today, title: 'Vet at 4', remindDaysBefore: [0], memberIds: [kid.id] }),
    ]);
    expect(await t.app.registry.sendDueReminders(noon)).toBe(2);
    expect(await t.app.registry.sendDueReminders(noon)).toBe(2); // asked again, but deduped below
    const mine = await t.api('GET', '/api/notifications');
    const titles = (mine.body.items ?? mine.body).map((n: { title: string }) => n.title);
    expect(titles.filter((x: string) => x.includes('Buy a present for Kit'))).toHaveLength(1);
    expect(titles.some((x: string) => x.includes('MOT'))).toBe(false);
    const theirs = await t.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: kid.cookie } });
    const kidBody = theirs.json();
    const kidTitles = (kidBody.items ?? kidBody).map((n: { title: string }) => n.title);
    expect(kidTitles.some((x: string) => x.includes('Vet at 4'))).toBe(true);
    expect(kidTitles.some((x: string) => x.includes('present'))).toBe(false);
  });

  it('shows and reminds once when two areas report the same bill on the same day', async () => {
    const kid = await child();
    const tz = t.app.settings.get().timezone;
    const noon = new Date(`${localDate(tz)}T12:00:00Z`);
    const today = localDate(tz, noon);
    const due = addDays(today, 7);
    t.app.registry.agenda('renewals', () => [
      item({ id: 'r-mot', date: due, title: 'MOT — the Octavia', subject: 'mot', adultOnly: true, remindDaysBefore: [14, 7], notifyKind: 'vehicle' }),
      item({ id: 'r-bb', date: due, title: 'Broadband contract ends', subject: 'broadband', remindDaysBefore: [7] }),
    ]);
    t.app.registry.agenda('vehicles', () => [
      item({ id: 'v-mot', date: due, title: 'Octavia: MOT due', subject: 'mot', remindDaysBefore: [30, 7], notifyKind: 'vehicle' }),
      // A second car's MOT the same day is a different thing, reported by the same area: it stays.
      item({ id: 'v-mot2', date: due, title: 'Niro: MOT due', subject: 'mot', remindDaysBefore: [7], notifyKind: 'vehicle' }),
    ]);
    t.app.registry.agenda('house', () => [item({ id: 'h-bb', date: addDays(due, 1), title: 'Broadband contract ends', subject: 'broadband', remindDaysBefore: [7] })]);

    const all = t.app.registry.allAgenda(today, addDays(today, 30));
    const mots = all.filter((i) => i.subject === 'mot');
    expect(mots.map((i) => i.id).sort()).toEqual(['v-mot', 'v-mot2']);
    const octavia = mots.find((i) => i.id === 'v-mot')!;
    // The area the car belongs to wins; privacy tightens; reminders are the union.
    expect(octavia).toMatchObject({ module: 'vehicles', adultOnly: true, alsoIn: ['renewals'], remindDaysBefore: [30, 14, 7] });
    // Different days are not merged.
    expect(all.filter((i) => i.subject === 'broadband')).toHaveLength(2);
    // The child no longer sees the Octavia MOT (Renewals said grown-ups only), but still sees the Niro's.
    const kidSees = t.app.registry.allAgenda(today, addDays(today, 30), { role: 'child', memberId: kid.id });
    expect(kidSees.filter((i) => i.subject === 'mot').map((i) => i.id)).toEqual(['v-mot2']);

    // One reminder for the Octavia's MOT, not two.
    await t.app.registry.sendDueReminders(noon);
    await t.app.registry.sendDueReminders(noon);
    const mine = await t.api('GET', '/api/notifications');
    const titles: string[] = (mine.body.items ?? mine.body).map((n: { title: string }) => n.title);
    expect(titles.filter((x) => x.includes('MOT')).sort()).toEqual([expect.stringContaining('Niro'), expect.stringContaining('Octavia')]);
  });

  it('waits until the morning before sending', async () => {
    const tz = t.app.settings.get().timezone;
    const today = localDate(tz);
    t.app.registry.agenda('pets', () => [item({ date: today, remindDaysBefore: [0] })]);
    expect(await t.app.registry.sendDueReminders(new Date(`${today}T03:00:00Z`))).toBe(0);
  });
});

describe('private costs in /api/costs', () => {
  const base = { module: 'occasions', category: 'gifts' as const, frequency: 'one-off' as const, endsOn: null, url: '/occasions', estimated: false, kind: 'committed' as const };
  const items: CostItem[] = [
    { ...base, id: 'g1', label: 'Lego Titanic for Jo', amount: 87.65, nextDue: '2026-12-20', privateTo: { memberIds: ['alex'] } },
    { ...base, id: 'g2', label: 'Bike helmet for Jo', amount: 30.1, nextDue: '2026-12-11', privateTo: { memberIds: ['alex'] } },
    { ...base, id: 'g3', label: 'Perfume for Alex', amount: 45.2, nextDue: '2026-12-15', privateTo: { hiddenFrom: ['alex'] } },
    { ...base, id: 'b1', module: 'house', category: 'utilities', frequency: 'monthly', label: 'Broadband', amount: 35, nextDue: '2026-12-03', privateTo: null },
  ];
  const total = (list: CostItem[]) => Math.round(list.reduce((sum, c) => sum + c.amount * 100, 0));

  it('shows the owner every line, and everyone else one Presents figure with the same total', () => {
    const alex = costsFor(items, 'alex');
    expect(alex.map((c) => c.id).sort()).toEqual(['b1', 'g1', 'g2', 'private-other-one-off-committed']);
    expect(alex.find((c) => c.id.startsWith('private'))).toMatchObject({ label: 'Private spending', amount: 45.2, nextDue: '2026-12-01' });

    const sam = costsFor(items, 'sam');
    const text = JSON.stringify(sam);
    for (const secret of ['Lego', 'Titanic', 'helmet', 'Jo', '87.65', '30.1', '2026-12-20', '2026-12-11']) expect(text).not.toContain(secret);
    // Sam may see the perfume (hidden only from Alex) on its own line, and Alex's two presents only as one figure.
    expect(sam.filter((c) => c.category === 'gifts').map((c) => c.label).sort()).toEqual(['Perfume for Alex', 'Presents']);
    expect(sam.find((c) => c.label === 'Presents')).toMatchObject({ amount: 117.75, nextDue: '2026-12-01' });

    // A surprise for Alex: Alex sees it only as neutral "Private spending", never as presents.
    expect(JSON.stringify(alex)).not.toContain('Perfume');
    expect(alex.filter((c) => c.category === 'gifts').map((c) => c.id).sort()).toEqual(['g1', 'g2']);
    expect(alex.find((c) => c.label === 'Private spending')).toMatchObject({ category: 'other', amount: 45.2 });
    for (const who of ['alex', 'sam', 'kate']) expect(total(costsFor(items, who))).toBe(total(items));
  });

  it('leaves a surprise budget out altogether for the person it is for', () => {
    const budget: CostItem = { ...base, id: 'b-alex', label: 'Christmas budget for Alex', amount: 70, kind: 'allowance', nextDue: '2026-12-25', privateTo: { hiddenFrom: ['alex'] } };
    const alex = costsFor([...items, budget], 'alex');
    expect(alex.some((c) => c.amount === 70 || /Christmas|budget/.test(c.label))).toBe(false);
    expect(alex.filter((c) => c.kind === 'allowance')).toEqual([]);
    // Everyone else sees it on its own line (it is only hidden from Alex).
    expect(costsFor([...items, budget], 'sam').find((c) => c.id === 'b-alex')).toBeTruthy();
  });
});

describe('one thing told by two areas, when a caller does not want one of them', () => {
  const thing = (module: string, extra: Partial<AgendaItem> = {}): AgendaItem => ({
    id: module, module, date: '2027-01-10', endDate: null, time: null, title: `From ${module}`, detail: null, icon: '', url: '/',
    memberIds: [], adultOnly: false, hiddenFrom: [], remindDaysBefore: [], notifyKind: 'renewal', subject: 'car-insurance', ...extra,
  });

  it('keeps the other area’s line, with privacy as tight as before', () => {
    const items = [thing('money', { adultOnly: true }), thing('renewals')];
    expect(mergeSameThing(items).map((i) => i.module)).toEqual(['money']);
    expect(mergeSameThing(items, new Set(['money']))).toMatchObject([{ module: 'renewals', title: 'From renewals', adultOnly: true }]);
    expect(mergeSameThing([thing('money')], new Set(['money'])).map((i) => i.module)).toEqual(['money']);
  });
});
