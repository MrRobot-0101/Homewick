import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgendaItem,
  CostItem,
  Pet,
  PetAppointment,
  PetFeed,
  PetInsurance,
  PetMeal,
  PetMedication,
  PetProfile,
  PetRecord,
  PetWalkDue,
  PetWalkSlot,
  PetWalkWeek,
  PetsToday,
} from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN, withoutIdsOrTimes } from '../../test/helpers.js';
import { petsRuntime } from './index.js';
import {
  addMonths,
  ageText,
  birthdaysBetween,
  chaseAfter,
  movedSlots,
  daysBetween,
  dueDatesBetween,
  feedState,
  isRealDate,
  nextDueDate,
  rollYearly,
  timedDoseState,
  walkState,
  walkStreak,
  weightTrend,
} from './logic.js';

/* ──────────────────────────────── Test plumbing ─────────────────────────────── */

// Monday 7 December 2026, 10:00 in London (GMT).
const TODAY = '2026-12-07';
const at = (time: string, date = TODAY) => `${date}T${time}:00.000Z`;

const plusDays = (days: number, from = TODAY): string => {
  const d = new Date(`${from}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
async function as<T = any>(t: TestApp, cookie: string, method: Method, url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T };
}

async function displayCookie(t: TestApp): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

type Sent = { kind: string; title: string; body: string; url: string; memberIds?: string[]; dedupeKey?: string };
function stubNotify(t: TestApp) {
  const send = vi.fn(async (_input: Sent) => undefined);
  t.app.services.notify = { send: send as never };
  return send;
}

const setClock = (t: TestApp, iso: string) => {
  petsRuntime(t.app).store.clock.now = () => new Date(iso);
};
const runJobs = (t: TestApp) => petsRuntime(t.app).runJobs();

const addPet = async (t: TestApp, input: Record<string, unknown> = {}) => (await t.api<Pet>('POST', '/api/pets', { name: 'Biscuit', species: 'dog', ...input })).body;
const profile = async (t: TestApp, id: string, cookie = t.cookie) => (await as<PetProfile>(t, cookie, 'GET', `/api/pets/${id}`)).body;
const agenda = (t: TestApp, from: string, to: string) => t.app.registry.allAgenda(from, to).filter((i) => i.module === 'pets');

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  setClock(t, at('10:00'));
});
afterEach(async () => {
  await t.close();
});

/* ──────────────────────────────────── Logic ─────────────────────────────────── */

describe('pets: date and number helpers', () => {
  it('rejects dates that do not exist', () => {
    expect(isRealDate('2026-02-28')).toBe(true);
    expect(isRealDate('2026-02-30')).toBe(false);
    expect(isRealDate('2026-2-3')).toBe(false);
    expect(isRealDate(20260203)).toBe(false);
  });

  it('adds months without running past the end of a short month', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
  });

  it('describes an age the way a person would', () => {
    expect(ageText('2022-06-01', TODAY)).toBe('4 years');
    expect(ageText('2022-12-08', TODAY)).toBe('3 years'); // birthday is tomorrow
    expect(ageText('2025-03-07', TODAY)).toBe('1 year 9 months');
    expect(ageText('2025-12-07', TODAY)).toBe('1 year');
    expect(ageText('2026-05-01', TODAY)).toBe('7 months');
    expect(ageText('2026-10-05', TODAY)).toBe('9 weeks');
    expect(ageText('2026-12-02', TODAY)).toBe('5 days');
    expect(ageText('2026-12-06', TODAY)).toBe('1 day');
    expect(ageText('2027-01-01', TODAY)).toBeNull();
    expect(ageText(null, TODAY)).toBeNull();
  });

  it('finds birthdays in a range, keeping a leap-day birthday in February', () => {
    expect(birthdaysBetween('2022-12-20', '2026-12-01', '2027-12-31')).toEqual([
      { date: '2026-12-20', age: 4 },
      { date: '2027-12-20', age: 5 },
    ]);
    expect(birthdaysBetween('2024-02-29', '2027-02-01', '2027-03-31')).toEqual([{ date: '2027-02-28', age: 3 }]);
    // The day they were born is not a birthday.
    expect(birthdaysBetween('2026-12-10', '2026-12-01', '2026-12-31')).toEqual([]);
  });

  it('moves a logged time only to a new time with nothing logged, and only a little late reminder before midnight', () => {
    expect(movedSlots(['08:00'], ['09:00'], ['08:00'])).toEqual([['08:00', '09:00']]);
    expect(movedSlots(['08:00', '20:00'], ['09:00', '21:00'], ['20:00', '08:00'])).toEqual([['08:00', '09:00'], ['20:00', '21:00']]);
    expect(movedSlots(['08:00', '20:00'], ['20:00'], ['08:00'])).toEqual([]);
    expect(movedSlots(['08:00'], ['08:00', '12:00'], ['08:00'])).toEqual([]);
    expect([chaseAfter('08:00', 30), chaseAfter('23:45', 30), chaseAfter('23:58', 30), chaseAfter('23:52', 30)]).toEqual([30, 10, 30, 30]);
  });

  it('rolls a yearly date forward to the next time it comes round', () => {
    expect(rollYearly('2027-03-01', TODAY)).toBe('2027-03-01');
    expect(rollYearly('2026-12-07', TODAY)).toBe('2026-12-07');
    expect(rollYearly('2026-03-01', TODAY)).toBe('2027-03-01');
    expect(rollYearly('2020-02-29', TODAY)).toBe('2027-02-28');
  });

  it('works out when a date-based medicine is next due', () => {
    const fleas = { schedule: 'monthly' as const, intervalDays: null, intervalMonths: 1, startDate: '2026-12-01', endDate: null };
    expect(nextDueDate(fleas, null)).toBe('2026-12-01');
    // Given late: the next one is a month after it was actually given.
    expect(nextDueDate(fleas, '2026-12-05')).toBe('2027-01-05');
    const worming = { ...fleas, intervalMonths: 3 };
    expect(nextDueDate(worming, '2026-12-01')).toBe('2027-03-01');
    const drops = { schedule: 'every-n-days' as const, intervalDays: 3, intervalMonths: null, startDate: '2026-12-01', endDate: '2026-12-08' };
    expect(nextDueDate(drops, '2026-12-04')).toBe('2026-12-07');
    expect(nextDueDate(drops, '2026-12-07')).toBeNull(); // the 10th is after the course ends
    expect(nextDueDate({ ...drops, schedule: 'daily' }, null)).toBeNull();
    expect(dueDatesBetween(drops, null, '2026-12-01', '2026-12-31')).toEqual(['2026-12-01', '2026-12-04', '2026-12-07']);
    expect(dueDatesBetween(fleas, '2026-12-05', '2027-01-01', '2027-03-31')).toEqual(['2027-01-05', '2027-02-05', '2027-03-05']);
  });

  it('knows when a meal, dose or walk is due, late or done', () => {
    expect(feedState(false, TODAY, '07:30', TODAY, '07:00')).toBe('upcoming');
    expect(feedState(false, TODAY, '07:30', TODAY, '07:30')).toBe('due');
    expect(feedState(false, TODAY, '07:30', TODAY, '07:59')).toBe('due');
    expect(feedState(false, TODAY, '07:30', TODAY, '08:00')).toBe('late');
    expect(feedState(true, TODAY, '07:30', TODAY, '08:00')).toBe('fed');
    expect(feedState(false, plusDays(-1), '23:00', TODAY, '00:05')).toBe('late');
    expect(feedState(false, plusDays(1), '07:30', TODAY, '23:00')).toBe('upcoming');
    expect(timedDoseState(false, TODAY, '08:00', TODAY, '08:59')).toBe('due');
    expect(timedDoseState(false, TODAY, '08:00', TODAY, '09:00')).toBe('late');
    expect(walkState(true, TODAY, '17:30', TODAY, '12:00')).toBe('walked');
  });

  it('compares the latest weight with the one before', () => {
    expect(weightTrend([{ date: '2026-10-01', kg: 12 }])).toBeNull();
    expect(
      weightTrend([
        { date: '2026-09-01', kg: 11 },
        { date: '2026-10-01', kg: 12 },
        { date: '2026-11-01', kg: 12.9 },
      ]),
    ).toEqual({ latestKg: 12.9, latestDate: '2026-11-01', previousKg: 12, previousDate: '2026-10-01', changeKg: 0.9, changePct: 7.5, direction: 'up' });
    expect(
      weightTrend([
        { date: '2026-10-01', kg: 12 },
        { date: '2026-11-01', kg: 11.9 },
      ])?.direction,
    ).toBe('steady');
    expect(
      weightTrend([
        { date: '2026-10-01', kg: 12 },
        { date: '2026-11-01', kg: 11 },
      ])?.direction,
    ).toBe('down');
  });

  it('counts a walking streak up to today, or yesterday if today has not happened yet', () => {
    expect(walkStreak([], TODAY)).toBe(0);
    expect(walkStreak([TODAY, plusDays(-1), plusDays(-2), plusDays(-4)], TODAY)).toBe(3);
    expect(walkStreak([plusDays(-1), plusDays(-2)], TODAY)).toBe(2);
    expect(walkStreak([plusDays(-2), plusDays(-3)], TODAY)).toBe(0);
    expect(daysBetween('2026-12-07', '2027-01-07')).toBe(31);
  });
});

/* ──────────────────────────────────── Pets ──────────────────────────────────── */

describe('pets: profiles', () => {
  it('creates a pet with sensible defaults and works out its age', async () => {
    const res = await t.api<Pet>('POST', '/api/pets', { name: '  Biscuit ', species: 'dog', dateOfBirth: '2022-06-01', vet: { name: 'Riverside Vets' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      name: 'Biscuit',
      species: 'dog',
      emoji: '🐶',
      sex: 'unknown',
      neutered: null,
      walks: true,
      archived: false,
      ageText: '4 years',
      latestWeightKg: null,
      vet: { name: 'Riverside Vets', phone: '', address: '' },
      childrenCan: { feed: true, walk: true, medicate: false },
    });

    const cat = await addPet(t, { name: 'Mog', species: 'cat' });
    expect(cat.walks).toBe(false);
    expect(cat.emoji).toBe('🐱');
    // The family can switch walking on for any pet.
    const walked = await t.api<Pet>('PATCH', `/api/pets/${cat.id}`, { walks: true, vet: { phone: '0117 496 0000' }, childrenCan: { medicate: true } });
    expect(walked.body).toMatchObject({ walks: true, vet: { name: '', phone: '0117 496 0000' }, childrenCan: { feed: true, walk: true, medicate: true } });

    const list = await t.api<Pet[]>('GET', '/api/pets');
    expect(list.body.map((p) => p.name)).toEqual(['Biscuit', 'Mog']);
  });

  it('validates what it is given', async () => {
    expect((await t.api('POST', '/api/pets', { name: '  ' })).status).toBe(400);
    expect((await t.api('POST', '/api/pets', { name: 'Rex', species: 'dragon' })).status).toBe(400);
    expect((await t.api('POST', '/api/pets', { name: 'Rex', dateOfBirth: '2026-02-30' })).status).toBe(400);
    expect((await t.api('POST', '/api/pets', { name: 'Rex', color: 'red' })).status).toBe(400);
    expect((await t.api('GET', '/api/pets/nope')).status).toBe(404);
  });

  it('lets everyone look but only grown-ups edit', async () => {
    const pet = await addPet(t);
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);

    expect((await as(t, child.cookie, 'GET', '/api/pets')).body).toHaveLength(1);
    expect((await as(t, display, 'GET', `/api/pets/${pet.id}`)).status).toBe(200);
    expect((await as(t, child.cookie, 'POST', '/api/pets', { name: 'Rex' })).status).toBe(403);
    expect((await as(t, child.cookie, 'PATCH', `/api/pets/${pet.id}`, { name: 'Rex' })).status).toBe(403);
    expect((await as(t, child.cookie, 'DELETE', `/api/pets/${pet.id}`)).status).toBe(403);
    expect((await as(t, display, 'POST', '/api/pets', { name: 'Rex' })).status).toBe(403);
    expect((await as(t, child.cookie, 'POST', `/api/pets/${pet.id}/meals`, { name: 'Tea', time: '17:00' })).status).toBe(403);
    expect((await as(t, child.cookie, 'POST', `/api/pets/${pet.id}/weights`, { kg: 12 })).status).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/api/pets' })).statusCode).toBe(401);
  });

  it('archives a pet out of today, the agenda and the costs, and deletes everything with it', async () => {
    const pet = await addPet(t, { dateOfBirth: '2022-12-20' });
    await t.api('POST', `/api/pets/${pet.id}/meals`, { name: 'Breakfast', time: '07:30' });
    await t.api('POST', `/api/pets/${pet.id}/costs`, { label: 'Food', amount: 40 });
    const rec = await t.api<PetRecord>('POST', `/api/pets/${pet.id}/records`, { name: 'Booster', dateGiven: '2026-01-10', nextDue: '2027-01-10' });
    expect(agenda(t, TODAY, plusDays(60)).length).toBeGreaterThan(0);
    expect(t.app.registry.allCosts().filter((c) => c.module === 'pets')).toHaveLength(1);

    await t.api('PATCH', `/api/pets/${pet.id}`, { archived: true });
    expect((await t.api<Pet[]>('GET', '/api/pets')).body).toHaveLength(0);
    expect((await t.api<Pet[]>('GET', '/api/pets?includeArchived=1')).body).toHaveLength(1);
    expect((await t.api<PetsToday>('GET', '/api/pets/today')).body.feeds).toHaveLength(0);
    expect(agenda(t, TODAY, plusDays(60))).toHaveLength(0);
    expect(t.app.registry.allCosts().filter((c) => c.module === 'pets')).toHaveLength(0);

    const removeFor = vi.fn(() => 0);
    t.app.services.attachments = { removeFor, count: () => 0 };
    expect((await t.api('DELETE', `/api/pets/${pet.id}`)).body).toEqual({ ok: true });
    // Recently deleted keeps the files until the pet is removed for good.
    expect(removeFor).not.toHaveBeenCalled();
    expect((await t.api('GET', `/api/pets/${pet.id}`)).status).toBe(404);
    for (const table of ['pets_meals', 'pets_costs', 'pets_records']) {
      expect((t.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
    }
    const item = (await t.api<{ id: string; recordType: string }[]>('GET', '/api/trash')).body.find((i) => i.recordType === 'pets.pet')!;
    expect((await t.api('DELETE', `/api/trash/${item.id}`)).status).toBe(200);
    expect(removeFor).toHaveBeenCalledWith('pets.pet', pet.id);
    expect(removeFor).toHaveBeenCalledWith('pets.record', rec.body.id);
  });
});

/* ─────────────────────────────────── Feeding ────────────────────────────────── */

describe('pets: feeding', () => {
  async function withMeals() {
    const pet = await addPet(t);
    const breakfast = (await t.api<PetMeal>('POST', `/api/pets/${pet.id}/meals`, { name: 'Breakfast', time: '07:30', food: 'Kibble', amount: '1 scoop' })).body;
    const tea = (await t.api<PetMeal>('POST', `/api/pets/${pet.id}/meals`, { name: 'Tea', time: '17:00' })).body;
    return { pet, breakfast, tea };
  }

  it('shows today as fed / not yet, in time order', async () => {
    const { pet, breakfast } = await withMeals();
    const feeds = (await t.api<PetFeed[]>('GET', '/api/pets/feeding')).body;
    expect(feeds.map((f) => [f.name, f.state])).toEqual([
      ['Breakfast', 'late'],
      ['Tea', 'upcoming'],
    ]);
    expect(feeds[0]).toMatchObject({ petId: pet.id, petName: 'Biscuit', petEmoji: '🐶', food: 'Kibble', amount: '1 scoop', fedBy: null, fedAt: null, canMark: true, date: TODAY });

    const fed = await t.api<PetFeed>('POST', `/api/pets/meals/${breakfast.id}/fed`);
    expect(fed.body).toMatchObject({ state: 'fed', fedBy: t.admin.id, fedAt: at('10:00') });
    expect((await profile(t, pet.id)).feedsToday.map((f) => f.state)).toEqual(['fed', 'upcoming']);
    // Yesterday is its own day.
    expect((await t.api<PetFeed[]>('GET', `/api/pets/feeding?date=${plusDays(-1)}`)).body.map((f) => f.state)).toEqual(['late', 'late']);
    expect((await t.api('GET', '/api/pets/feeding?date=tomorrow')).status).toBe(400);
  });

  it('stops a double feed: the first tick wins and the second person is shown who it was', async () => {
    const { breakfast } = await withMeals();
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const first = await as<PetFeed>(t, sam.cookie, 'POST', `/api/pets/meals/${breakfast.id}/fed`);
    expect(first.body.fedBy).toBe(sam.member.id);

    setClock(t, at('10:20'));
    const second = await t.api<PetFeed>('POST', `/api/pets/meals/${breakfast.id}/fed`);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ state: 'fed', fedBy: sam.member.id, fedAt: at('10:00') });
    expect((t.app.db.prepare('SELECT COUNT(*) AS n FROM pets_feeds').get() as { n: number }).n).toBe(1);
  });

  it('lets children and the wall display mark "Fed" unless a grown-up has switched that off', async () => {
    const { pet, breakfast, tea } = await withMeals();
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);

    const byChild = await as<PetFeed>(t, mia.cookie, 'POST', `/api/pets/meals/${breakfast.id}/fed`);
    expect(byChild.body).toMatchObject({ state: 'fed', fedBy: mia.member.id, canMark: true });
    // A child cannot say somebody else did it.
    expect((await as(t, mia.cookie, 'POST', `/api/pets/meals/${tea.id}/fed`, { memberId: t.admin.id })).status).toBe(403);

    // The display may say who is standing there, or nothing at all.
    const byDisplay = await as<PetFeed>(t, display, 'POST', `/api/pets/meals/${tea.id}/fed`, { memberId: mia.member.id });
    expect(byDisplay.body).toMatchObject({ state: 'fed', fedBy: mia.member.id, canMark: true });
    expect((await as(t, display, 'POST', `/api/pets/meals/${tea.id}/fed`, { memberId: 'nobody' })).status).toBe(400);

    await t.api('DELETE', `/api/pets/meals/${breakfast.id}/fed`);
    await t.api('DELETE', `/api/pets/meals/${tea.id}/fed`);
    await t.api('PATCH', `/api/pets/${pet.id}`, { childrenCan: { feed: false } });
    expect((await as(t, mia.cookie, 'POST', `/api/pets/meals/${breakfast.id}/fed`)).status).toBe(403);
    expect((await as(t, display, 'POST', `/api/pets/meals/${breakfast.id}/fed`)).status).toBe(403);
    expect((await as<PetFeed[]>(t, mia.cookie, 'GET', '/api/pets/feeding')).body.every((f) => f.canMark === false)).toBe(true);
    // Everything else stays read-only for the display.
    expect((await as(t, display, 'PATCH', `/api/pets/meals/${breakfast.id}`, { name: 'Brekkie' })).status).toBe(403);
  });

  it('only lets the person who ticked it (or a grown-up) undo it', async () => {
    const { breakfast, tea } = await withMeals();
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const tom = await t.addMember({ name: 'Tom', role: 'child' });
    const display = await displayCookie(t);

    await as(t, mia.cookie, 'POST', `/api/pets/meals/${breakfast.id}/fed`);
    expect((await as(t, tom.cookie, 'DELETE', `/api/pets/meals/${breakfast.id}/fed`)).status).toBe(403);
    expect((await as(t, display, 'DELETE', `/api/pets/meals/${breakfast.id}/fed`)).status).toBe(403);
    expect((await as<PetFeed[]>(t, tom.cookie, 'GET', '/api/pets/feeding')).body[0].canMark).toBe(false);
    const undone = await as<PetFeed>(t, mia.cookie, 'DELETE', `/api/pets/meals/${breakfast.id}/fed`);
    expect(undone.body).toMatchObject({ state: 'late', fedBy: null });

    // A tick made on the display can be taken back on the display.
    await as(t, display, 'POST', `/api/pets/meals/${tea.id}/fed`);
    expect((await as(t, mia.cookie, 'DELETE', `/api/pets/meals/${tea.id}/fed`)).status).toBe(403);
    expect((await as<PetFeed>(t, display, 'DELETE', `/api/pets/meals/${tea.id}/fed`)).body.state).toBe('upcoming');
    // Undoing something that is not ticked is harmless.
    expect((await t.api('DELETE', `/api/pets/meals/${tea.id}/fed`)).status).toBe(200);
  });

  it('refuses ticks for the future or the distant past, and paused meals drop out of today', async () => {
    const { breakfast, tea } = await withMeals();
    expect((await t.api('POST', `/api/pets/meals/${breakfast.id}/fed`, { date: plusDays(1) })).status).toBe(400);
    expect((await t.api('POST', `/api/pets/meals/${breakfast.id}/fed`, { date: plusDays(-30) })).status).toBe(400);
    expect((await t.api<PetFeed>('POST', `/api/pets/meals/${breakfast.id}/fed`, { date: plusDays(-1) })).body).toMatchObject({ date: plusDays(-1), state: 'fed' });
    expect((await t.api('POST', '/api/pets/meals/nope/fed')).status).toBe(404);
    expect((await t.api('POST', `/api/pets/${breakfast.petId}/meals`, { name: 'Lunch', time: '25:00' })).status).toBe(400);

    await t.api('PATCH', `/api/pets/meals/${tea.id}`, { active: false });
    expect((await t.api<PetFeed[]>('GET', '/api/pets/feeding')).body.map((f) => f.name)).toEqual(['Breakfast']);
    await t.api('DELETE', `/api/pets/meals/${breakfast.id}`);
    expect((await t.api<PetFeed[]>('GET', '/api/pets/feeding')).body).toEqual([]);
  });

  it('nudges once when a meal is still unmarked half an hour after its time', async () => {
    const { pet, breakfast, tea } = await withMeals();
    const send = stubNotify(t);

    setClock(t, at('07:45'));
    expect(await runJobs(t)).toBe(0);
    setClock(t, at('08:00'));
    expect(await runJobs(t)).toBe(1);
    expect(send.mock.calls[0][0]).toMatchObject({
      kind: 'pet',
      title: '🐶 Has Biscuit been fed?',
      body: 'Breakfast (07:30) has not been marked as fed yet.',
      url: '/pets',
      dedupeKey: `pets:feed:${pet.id}:${breakfast.id}:${TODAY}`,
    });
    setClock(t, at('08:01'));
    expect(await runJobs(t)).toBe(0);

    // Tea was marked in time: no nudge. And a server that was off all morning does not send stale ones.
    await t.api('POST', `/api/pets/meals/${tea.id}/fed`);
    setClock(t, at('17:45'));
    expect(await runJobs(t)).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);

    // Next day, a fresh nudge with a fresh key.
    setClock(t, at('08:05', plusDays(1)));
    expect(await runJobs(t)).toBe(1);
    expect(send.mock.calls[1][0].dedupeKey).toBe(`pets:feed:${pet.id}:${breakfast.id}:${plusDays(1)}`);
  });
});

/* ────────────────────────────────── Medication ──────────────────────────────── */

describe('pets: medication', () => {
  it('needs a sensible schedule', async () => {
    const pet = await addPet(t);
    const url = `/api/pets/${pet.id}/medications`;
    expect((await t.api('POST', url, { name: 'Metacam', schedule: 'daily', times: [] })).status).toBe(400);
    expect((await t.api('POST', url, { name: 'Drops', schedule: 'every-n-days' })).status).toBe(400);
    expect((await t.api('POST', url, { name: 'Metacam', startDate: '2026-12-10', endDate: '2026-12-01' })).status).toBe(400);
    expect((await t.api('POST', url, { name: 'Metacam', times: ['8am'] })).status).toBe(400);
    expect((await t.api('POST', url, { name: 'Metacam', giverId: 'nobody' })).status).toBe(400);

    const ok = await t.api<PetMedication>('POST', url, { name: 'Metacam', dose: '1 tablet', times: ['20:00', '08:00', '08:00'] });
    expect(ok.body).toMatchObject({ schedule: 'daily', times: ['08:00', '20:00'], startDate: TODAY, endDate: null, status: 'active', nextDue: TODAY, dueInDays: 0, stock: null, lowStock: false });
    // Switching to a daily medicine with no times is still refused.
    const monthly = await t.api<PetMedication>('POST', url, { name: 'Flea drops', schedule: 'monthly' });
    expect(monthly.body).toMatchObject({ schedule: 'monthly', intervalMonths: 1, times: [] });
    expect((await t.api('PATCH', `/api/pets/medications/${monthly.body.id}`, { schedule: 'daily', times: [] })).status).toBe(400);
  });

  it('ticks off daily doses slot by slot and counts the stock down', async () => {
    const pet = await addPet(t);
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', dose: '1 tablet', times: ['08:00', '20:00'], stock: 5, lowStockAt: 3 })).body;
    const send = stubNotify(t);

    let p = await profile(t, pet.id);
    expect(p.dosesToday.map((d) => [d.time, d.state])).toEqual([
      ['08:00', 'late'],
      ['20:00', 'upcoming'],
    ]);

    // No time given: the earliest slot not yet ticked.
    const first = await t.api<PetMedication>('POST', `/api/pets/medications/${med.id}/given`);
    expect(first.body.stock).toBe(4);
    expect(first.body.recentDoses[0]).toMatchObject({ date: TODAY, time: '08:00', givenBy: t.admin.id, givenAt: at('10:00') });
    expect(send).not.toHaveBeenCalled();
    // Ticking the same slot again is refused (grown-ups too), saying who gave it and when; the stock is untouched.
    const again = await t.api('POST', `/api/pets/medications/${med.id}/given`, { time: '08:00' });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: 'already_given' });
    expect(again.body.message).toContain('Given by Alex at 10:00');
    expect((await profile(t, pet.id)).medications[0].stock).toBe(4);
    expect((await t.api('POST', `/api/pets/medications/${med.id}/given`, { time: '09:00' })).status).toBe(400);

    const second = await t.api<PetMedication>('POST', `/api/pets/medications/${med.id}/given`, { time: '20:00', note: 'In cheese' });
    expect(second.body).toMatchObject({ stock: 3, lowStock: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ kind: 'pet', title: '💊 Running low on Metacam', body: 'Only 3 left for Biscuit — time to reorder.', memberIds: [t.admin.id] });
    expect((await t.api('POST', `/api/pets/medications/${med.id}/given`)).status).toBe(409); // nothing left to tick today

    p = await profile(t, pet.id);
    expect(p.dosesToday.map((d) => d.state)).toEqual(['given', 'given']);
    // Undo puts the tablet back in the box; the record stays on the log, taken back.
    const undone = await t.api<PetMedication>('DELETE', `/api/pets/doses/${p.dosesToday[1].doseId}`);
    expect(undone.body.stock).toBe(4);
    expect(undone.body.recentDoses.find((d) => d.id === p.dosesToday[1].doseId)).toMatchObject({ status: 'voided', correction: { reason: 'Taken back', by: t.admin.id } });
    expect((await profile(t, pet.id)).dosesToday.map((d) => d.state)).toEqual(['given', 'upcoming']);
  });

  it('keeps medicine for grown-ups unless the pet allows children, and never the display', async () => {
    const pet = await addPet(t);
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', times: ['08:00'] })).body;
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);

    expect((await as(t, mia.cookie, 'POST', `/api/pets/medications/${med.id}/given`)).status).toBe(403);
    expect((await as(t, display, 'POST', `/api/pets/medications/${med.id}/given`)).status).toBe(403);
    expect((await profile(t, pet.id, mia.cookie)).dosesToday[0].canMark).toBe(false);

    await t.api('PATCH', `/api/pets/${pet.id}`, { childrenCan: { medicate: true } });
    const given = await as<PetMedication>(t, mia.cookie, 'POST', `/api/pets/medications/${med.id}/given`);
    expect(given.status).toBe(200);
    expect(given.body.recentDoses[0].givenBy).toBe(mia.member.id);
    expect((await as(t, display, 'POST', `/api/pets/medications/${med.id}/given`)).status).toBe(403);

    const tom = await t.addMember({ name: 'Tom', role: 'child' });
    expect((await as(t, tom.cookie, 'DELETE', `/api/pets/doses/${given.body.recentDoses[0].id}`)).status).toBe(403);
    expect((await as(t, mia.cookie, 'DELETE', `/api/pets/doses/${given.body.recentDoses[0].id}`)).status).toBe(200);
  });

  it('puts flea and worming days in the agenda and moves on once given', async () => {
    const pet = await addPet(t);
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const med = (
      await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Flea drops', dose: '1 pipette', schedule: 'monthly', startDate: '2026-12-05', giverId: sam.member.id })
    ).body;
    expect(med).toMatchObject({ status: 'active', nextDue: '2026-12-05', dueInDays: -2 });

    // Overdue: shown today, but the agenda does not move it.
    expect((await profile(t, pet.id)).dosesToday).toMatchObject([{ name: 'Flea drops', date: '2026-12-05', time: null, state: 'overdue', giverId: sam.member.id }]);
    const before = agenda(t, '2026-12-01', '2027-02-28');
    expect(before.map((i) => i.date)).toEqual(['2026-12-05', '2027-01-05', '2027-02-05']);
    expect(before[0]).toMatchObject({
      id: `medication:${med.id}:2026-12-05`,
      title: 'Biscuit: Flea drops',
      detail: '1 pipette · Sam',
      icon: '💊',
      url: `/pets/${pet.id}/medication`,
      memberIds: [sam.member.id],
      remindDaysBefore: [1, 0],
      notifyKind: 'pet',
      adultOnly: false,
    });

    const given = await t.api<PetMedication>('POST', `/api/pets/medications/${med.id}/given`);
    expect(given.body).toMatchObject({ nextDue: '2027-01-07', dueInDays: 31 });
    expect(agenda(t, '2026-12-01', '2027-02-28').map((i) => i.date)).toEqual(['2027-01-07', '2027-02-07']);
    expect((await profile(t, pet.id)).dosesToday).toMatchObject([{ state: 'given', date: TODAY }]);

    // A short course every other day reminds on the day only, to all the grown-ups when nobody is named.
    const drops = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Ear drops', schedule: 'every-n-days', intervalDays: 2, startDate: plusDays(1), endDate: plusDays(5) })).body;
    expect(drops).toMatchObject({ status: 'upcoming', nextDue: plusDays(1) });
    const items = agenda(t, TODAY, plusDays(30)).filter((i) => i.id.startsWith(`medication:${drops.id}`));
    expect(items.map((i) => i.date)).toEqual([plusDays(1), plusDays(3), plusDays(5)]);
    expect(items[0].remindDaysBefore).toEqual([0]);
    expect(items[0].memberIds.sort()).toEqual([t.admin.id, sam.member.id].sort());
  });

  it('says when a course finishes and marks it finished afterwards', async () => {
    const pet = await addPet(t);
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Antibiotics', times: ['08:00'], startDate: plusDays(-3), endDate: plusDays(2) })).body;
    expect(agenda(t, TODAY, plusDays(10))).toMatchObject([{ id: `course-end:${med.id}`, date: plusDays(2), title: 'Biscuit: last day of Antibiotics', remindDaysBefore: [0] }]);
    // Never "finishes today" beside "in 2 days".
    expect(agenda(t, TODAY, plusDays(10))[0].detail).toBe('The last dose of the course');

    setClock(t, at('10:00', plusDays(3)));
    expect((await profile(t, pet.id)).medications[0]).toMatchObject({ status: 'finished', nextDue: null });
    expect((await profile(t, pet.id)).dosesToday).toEqual([]);

    const paused = await t.api<PetMedication>('PATCH', `/api/pets/medications/${med.id}`, { active: false, endDate: null });
    expect(paused.body).toMatchObject({ status: 'paused', nextDue: null });
  });

  it('logs as-needed doses without a schedule', async () => {
    const pet = await addPet(t);
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Calming tablet', schedule: 'as-needed' })).body;
    expect(med.nextDue).toBeNull();
    await t.api('POST', `/api/pets/medications/${med.id}/given`);
    setClock(t, at('15:00'));
    const again = await t.api<PetMedication>('POST', `/api/pets/medications/${med.id}/given`, { note: 'Fireworks' });
    expect(again.body.recentDoses).toHaveLength(2);
    expect(again.body.recentDoses[0]).toMatchObject({ time: null, note: 'Fireworks' });
    expect((await profile(t, pet.id)).dosesToday).toEqual([]);
  });

  it('reminds at the time of a dose, chases an hour later, and nudges once about an overdue treatment', async () => {
    const pet = await addPet(t);
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', dose: '1 tablet', instructions: 'With food', times: ['18:00'], giverId: sam.member.id })).body;
    const send = stubNotify(t);

    setClock(t, at('17:59'));
    expect(await runJobs(t)).toBe(0);
    setClock(t, at('18:00'));
    expect(await runJobs(t)).toBe(1);
    expect(send.mock.calls[0][0]).toMatchObject({
      title: "💊 Time for Biscuit's Metacam",
      body: '1 tablet · With food',
      url: `/pets/${pet.id}/medication`,
      memberIds: [sam.member.id],
      dedupeKey: `pets:dose:${med.id}:${TODAY}:18:00`,
    });
    setClock(t, at('18:30'));
    expect(await runJobs(t)).toBe(0);
    setClock(t, at('19:05'));
    expect(await runJobs(t)).toBe(1);
    expect(send.mock.calls[1][0].dedupeKey).toBe(`pets:dose-late:${med.id}:${TODAY}:18:00`);
    expect(send.mock.calls[1][0].memberIds?.sort()).toEqual([t.admin.id, sam.member.id].sort());

    // Given: nothing more the next evening until its time.
    await t.api('DELETE', `/api/pets/medications/${med.id}`);
    const fleas = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Flea drops', schedule: 'monthly', startDate: plusDays(-1) })).body;
    send.mockClear();
    setClock(t, at('12:00'));
    expect(await runJobs(t)).toBe(0); // one day late: the agenda reminder was yesterday, leave it a day
    setClock(t, at('08:00', plusDays(1)));
    expect(await runJobs(t)).toBe(0); // too early in the morning
    setClock(t, at('09:30', plusDays(1)));
    expect(await runJobs(t)).toBe(1);
    expect(send.mock.calls[0][0]).toMatchObject({ title: "💊 Biscuit's Flea drops is overdue", dedupeKey: `pets:dose-overdue:${fleas.id}:${plusDays(-1)}` });
    setClock(t, at('09:30', plusDays(2)));
    await runJobs(t);
    expect(send.mock.calls.at(-1)![0].dedupeKey).toBe(`pets:dose-overdue:${fleas.id}:${plusDays(-1)}`); // the same key: notify drops the repeat
  });
});

/* ────────────────────── Vet appointments, records, insurance ─────────────────── */

describe('pets: vet appointments', () => {
  it('lists what is coming up, then history, and reports them to the agenda', async () => {
    const pet = await addPet(t, { vet: { name: 'Riverside Vets' } });
    const url = `/api/pets/${pet.id}/appointments`;
    const booster = (await t.api<PetAppointment>('POST', url, { date: plusDays(10), time: '09:40', reason: 'Booster' })).body;
    const old = (await t.api<PetAppointment>('POST', url, { date: plusDays(-40), reason: 'Limp', done: true, outcome: 'Rest for a week', cost: 62.5 })).body;
    await t.api('POST', url, { date: plusDays(3), reason: 'Nail trim', vet: 'Paws & Claws' });
    expect(booster).toMatchObject({ vet: 'Riverside Vets', done: false, cost: null, petName: 'Biscuit', eventId: null });

    expect((await profile(t, pet.id)).appointments.map((a) => a.reason)).toEqual(['Nail trim', 'Booster', 'Limp']);
    expect((await t.api<PetAppointment[]>('GET', `/api/pets/appointments?from=${TODAY}&to=${plusDays(30)}`)).body.map((a) => a.reason)).toEqual(['Nail trim', 'Booster']);
    expect((await t.api('GET', '/api/pets/appointments?from=soon')).status).toBe(400);

    const items = agenda(t, TODAY, plusDays(30));
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({
      id: `appointment:${booster.id}`,
      date: plusDays(10),
      time: '09:40',
      title: 'Biscuit at the vet',
      detail: 'Booster · Riverside Vets',
      icon: '🩺',
      url: `/pets/${pet.id}/vet`,
      memberIds: [],
      adultOnly: false,
      remindDaysBefore: [1, 0],
      notifyKind: 'pet',
    });
    expect(agenda(t, plusDays(-60), plusDays(-1))).toEqual([]); // a finished visit is history, not agenda
    expect(old.cost).toBe(62.5);
    expect((await t.api('POST', url, { date: 'next week' })).status).toBe(400);
    expect((await t.api('POST', url, { date: plusDays(1), cost: -5 })).status).toBe(400);
  });

  it('records how it went, hides the bill from children, and chases the follow-up until one is booked', async () => {
    const pet = await addPet(t);
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    const appt = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(-2), reason: 'Itchy ears' })).body;

    // The calendar link is the server's own: an `eventId` sent by a client is ignored.
    const done = await t.api<PetAppointment>('PATCH', `/api/pets/appointments/${appt.id}`, { done: true, outcome: 'Ear drops for a week', cost: 48.999, followUpDate: plusDays(12), eventId: 'evt1' });
    expect(done.body).toMatchObject({ done: true, outcome: 'Ear drops for a week', cost: 49, followUpDate: plusDays(12), eventId: null, followUpBookedAs: null });

    expect((await profile(t, pet.id, mia.cookie)).appointments[0]).toMatchObject({ outcome: 'Ear drops for a week', cost: null });
    expect((await profile(t, pet.id, display)).appointments[0].cost).toBeNull();
    expect((await as<PetAppointment[]>(t, mia.cookie, 'GET', '/api/pets/appointments')).body[0].cost).toBeNull();

    expect(agenda(t, TODAY, plusDays(30))).toMatchObject([
      { id: `follow-up:${appt.id}`, date: plusDays(12), title: 'Biscuit: follow-up visit due', detail: 'After: Itchy ears', memberIds: [t.admin.id], remindDaysBefore: [7, 0] },
    ]);
    // Booking a visit near the follow-up date answers it.
    const check = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(13), reason: 'Ear check' })).body;
    expect((await profile(t, pet.id)).appointments.find((a) => a.id === appt.id)?.followUpBookedAs).toBe(check.id);
    expect(agenda(t, TODAY, plusDays(30)).map((i) => i.title)).toEqual(['Biscuit at the vet']);

    const removeFor = vi.fn(() => 0);
    t.app.services.attachments = { removeFor, count: () => 0 };
    expect((await t.api('DELETE', `/api/pets/appointments/${appt.id}`)).status).toBe(200);
    expect(removeFor).not.toHaveBeenCalled(); // kept until it is purged from Recently deleted
    const item = (await t.api<{ id: string; recordType: string }[]>('GET', '/api/trash')).body.find((i) => i.recordType === 'pets.appointment')!;
    expect((await t.api('DELETE', `/api/trash/${item.id}`)).status).toBe(200);
    expect(removeFor).toHaveBeenCalledWith('pets.appointment', appt.id);
  });

  it('shows vet visits in /api/agenda for children and displays too', async () => {
    const pet = await addPet(t);
    await t.api('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(1), reason: 'Check-up' });
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const res = await as<AgendaItem[]>(t, mia.cookie, 'GET', `/api/agenda?from=${TODAY}&to=${plusDays(7)}`);
    expect(res.body.filter((i) => i.module === 'pets').map((i) => i.title)).toEqual(['Biscuit at the vet']);
  });
});

describe('pets: vaccinations and treatments', () => {
  it('reminds 30 and 7 days before the next one is due and on the day, counting only the newest of each', async () => {
    const pet = await addPet(t, { vet: { name: 'Riverside Vets' } });
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    await t.addMember({ name: 'Mia', role: 'child' });
    const url = `/api/pets/${pet.id}/records`;
    const first = (await t.api<PetRecord>('POST', url, { name: 'Annual booster', dateGiven: '2025-12-20', nextDue: '2026-12-20', batch: 'A123' })).body;
    expect(first).toMatchObject({ kind: 'vaccination', vet: 'Riverside Vets', superseded: false, dueInDays: 13 });

    expect(agenda(t, TODAY, plusDays(400))).toMatchObject([
      { id: `record:${first.id}`, date: '2026-12-20', title: 'Biscuit: Annual booster due', detail: 'Vaccination · Riverside Vets', icon: '💉', remindDaysBefore: [30, 7, 0], adultOnly: false },
    ]);
    expect(agenda(t, TODAY, plusDays(400))[0].memberIds.sort()).toEqual([t.admin.id, sam.member.id].sort());

    // This year's jab replaces last year's reminder.
    const second = (await t.api<PetRecord>('POST', url, { name: ' annual BOOSTER ', dateGiven: '2026-12-07', nextDue: '2027-12-07' })).body;
    const records = (await profile(t, pet.id)).records;
    expect(records.map((r) => [r.dateGiven, r.superseded, r.dueInDays])).toEqual([
      ['2026-12-07', false, 365],
      ['2025-12-20', true, null],
    ]);
    expect(agenda(t, TODAY, plusDays(400)).map((i) => i.id)).toEqual([`record:${second.id}`]);

    const worming = (await t.api<PetRecord>('POST', url, { kind: 'treatment', name: 'Worming tablet', dateGiven: '2026-11-01', nextDue: '2027-02-01' })).body;
    expect(agenda(t, TODAY, plusDays(90))).toMatchObject([{ id: `record:${worming.id}`, icon: '🧴', detail: 'Treatment · Riverside Vets' }]);

    expect((await t.api('POST', url, { name: 'Rabies', dateGiven: '2026-12-01', nextDue: '2026-11-01' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/pets/records/${worming.id}`, { nextDue: '2026-10-01' })).status).toBe(400);
    expect((await t.api<PetRecord>('PATCH', `/api/pets/records/${worming.id}`, { nextDue: null, notes: 'Changed brand' })).body).toMatchObject({ nextDue: null, dueInDays: null, notes: 'Changed brand' });
    expect((await t.api('POST', url, { name: '', dateGiven: '2026-12-01' })).status).toBe(400);

    const removeFor = vi.fn(() => 0);
    t.app.services.attachments = { removeFor, count: () => 0 };
    await t.api('DELETE', `/api/pets/records/${second.id}`);
    expect(removeFor).toHaveBeenCalledWith('pets.record', second.id);
    // With this year's record gone, last year's is the live one again.
    expect((await profile(t, pet.id)).records.find((r) => r.id === first.id)).toMatchObject({ superseded: false, dueInDays: 13 });
  });
});

describe('pets: insurance and costs', () => {
  it('rolls the renewal forward, reminds the grown-ups, and keeps prices from children and displays', async () => {
    const pet = await addPet(t);
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    const policy = (
      await t.api<PetInsurance>('POST', `/api/pets/${pet.id}/insurance`, {
        provider: 'Petplan',
        policyNumber: 'PP-123',
        renewalDate: '2026-01-15',
        price: 384.5,
        excess: 99,
        claimsPhone: '0345 000 0000',
        cover: 'Lifetime, £7,000 a year',
      })
    ).body;
    expect(policy).toMatchObject({ renewalDate: '2026-01-15', nextRenewalDate: '2027-01-15', daysUntilRenewal: 39, price: 384.5, pricePeriod: 'year', excess: 99 });

    const items = agenda(t, TODAY, plusDays(60));
    expect(items).toMatchObject([
      { id: `insurance:${policy.id}`, date: '2027-01-15', title: "Biscuit's insurance renews", detail: 'Petplan · £384.50 a year', icon: '🛡️', adultOnly: true, remindDaysBefore: [30, 14, 3], url: `/pets/${pet.id}/money` },
    ]);
    // Core keeps adult-only items from children and the wall display.
    for (const cookie of [mia.cookie, display]) {
      const seen = await as<AgendaItem[]>(t, cookie, 'GET', `/api/agenda?from=${TODAY}&to=${plusDays(60)}`);
      expect(seen.body.filter((i) => i.module === 'pets')).toEqual([]);
    }

    const forChild = (await profile(t, pet.id, mia.cookie)).insurance;
    expect(forChild).toMatchObject([{ provider: 'Petplan', policyNumber: 'PP-123', claimsPhone: '0345 000 0000', price: null, excess: null }]);
    expect((await profile(t, pet.id, display)).insurance).toEqual([]);

    expect((await as(t, mia.cookie, 'POST', `/api/pets/${pet.id}/insurance`, { provider: 'X' })).status).toBe(403);
    expect((await t.api('POST', `/api/pets/${pet.id}/insurance`, { provider: '' })).status).toBe(400);
    const monthly = await t.api<PetInsurance>('PATCH', `/api/pets/insurance/${policy.id}`, { price: 32, pricePeriod: 'month', renewalDate: null });
    expect(monthly.body).toMatchObject({ price: 32, pricePeriod: 'month', nextRenewalDate: null, daysUntilRenewal: null });
    expect(agenda(t, TODAY, plusDays(400))).toEqual([]);
  });

  it('tells the money module what the pets cost', async () => {
    const pet = await addPet(t);
    const policy = (await t.api<PetInsurance>('POST', `/api/pets/${pet.id}/insurance`, { provider: 'Petplan', renewalDate: '2027-01-15', price: 384.5 })).body;
    const food = (await t.api('POST', `/api/pets/${pet.id}/costs`, { kind: 'food', label: 'Food', amount: 42.499, frequency: 'monthly' })).body;
    await t.api('POST', `/api/pets/${pet.id}/costs`, { kind: 'grooming', label: 'Groomer', amount: 45, frequency: 'quarterly', nextDue: plusDays(20) });
    await t.api('POST', `/api/pets/${pet.id}/insurance`, { provider: 'No price yet' });
    expect(food.amount).toBe(42.5);

    const costs = (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'pets');
    // The policy is the same real-world bill Renewals may hold: insurance, committed, subject 'pet-insurance'.
    expect(costs).toEqual([
      {
        id: `insurance:${policy.id}`,
        module: 'pets',
        label: "Biscuit's insurance (Petplan)",
        category: 'insurance',
        amount: 384.5,
        frequency: 'yearly',
        nextDue: '2027-01-15',
        endsOn: null,
        url: `/pets/${pet.id}/money`,
        estimated: false,
        kind: 'committed',
        subject: 'pet-insurance',
        partOf: null,
      },
      { id: `cost:${food.id}`, module: 'pets', label: 'Biscuit: Food', category: 'pets', amount: 42.5, frequency: 'monthly', nextDue: null, endsOn: null, url: `/pets/${pet.id}/money`, estimated: true, kind: 'estimated', subject: null, partOf: null },
      expect.objectContaining({ label: 'Biscuit: Groomer', amount: 45, frequency: 'quarterly', nextDue: plusDays(20), kind: 'estimated' }),
    ]);

    // Costs are for grown-ups only.
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    expect((await profile(t, pet.id, mia.cookie)).costs).toEqual([]);
    expect((await profile(t, pet.id)).costs).toHaveLength(2);
    expect((await as(t, mia.cookie, 'POST', `/api/pets/${pet.id}/costs`, { label: 'Treats', amount: 5 })).status).toBe(403);
    expect((await t.api('POST', `/api/pets/${pet.id}/costs`, { label: 'Treats', amount: 0 })).status).toBe(400);
    expect((await t.api('POST', `/api/pets/${pet.id}/costs`, { label: 'Treats', amount: 5, frequency: 'daily' })).status).toBe(400);

    await t.api('PATCH', `/api/pets/costs/${food.id}`, { amount: 50, frequency: 'four-weekly' });
    await t.api('DELETE', `/api/pets/insurance/${policy.id}`);
    const after = t.app.registry.allCosts().filter((c) => c.module === 'pets');
    expect(after.map((c) => [c.label, c.amount, c.frequency])).toEqual([
      ['Biscuit: Food', 50, 'four-weekly'],
      ['Biscuit: Groomer', 45, 'quarterly'],
    ]);
  });
});

/* ───────────────────────────── Weight and health ────────────────────────────── */

describe('pets: weight and health history', () => {
  it('keeps a weight log in date order with a trend', async () => {
    const pet = await addPet(t);
    const url = `/api/pets/${pet.id}/weights`;
    await t.api('POST', url, { kg: 12.9, date: '2026-11-01' });
    await t.api('POST', url, { kg: 12, date: '2026-10-01' });
    const latest = (await t.api('POST', url, { kg: 13.456, note: 'At the vet' })).body;
    expect(latest).toMatchObject({ kg: 13.46, date: TODAY, note: 'At the vet' });

    const p = await profile(t, pet.id);
    expect(p.weights.map((w) => w.kg)).toEqual([12, 12.9, 13.46]);
    expect(p.weightTrend).toMatchObject({ latestKg: 13.46, previousKg: 12.9, changeKg: 0.56, changePct: 4.3, direction: 'up' });
    expect(p.pet.latestWeightKg).toBe(13.46);
    expect((await t.api<Pet[]>('GET', '/api/pets')).body[0].latestWeightKg).toBe(13.46);

    expect((await t.api('POST', url, { kg: 0 })).status).toBe(400);
    expect((await t.api('POST', url, { kg: 12, date: plusDays(1) })).status).toBe(400);
    expect((await t.api('PATCH', `/api/pets/weights/${latest.id}`, { kg: 13.1 })).body.kg).toBe(13.1);
    await t.api('DELETE', `/api/pets/weights/${latest.id}`);
    expect((await profile(t, pet.id)).pet.latestWeightKg).toBe(12.9);
  });

  it('keeps health notes newest first', async () => {
    const pet = await addPet(t);
    const url = `/api/pets/${pet.id}/health`;
    await t.api('POST', url, { title: 'Limping after the park', type: 'injury', date: '2026-11-20', notes: 'Front left paw' });
    const groom = (await t.api('POST', url, { title: 'Full groom' })).body;
    expect(groom).toMatchObject({ type: 'other', date: TODAY, notes: '' });
    expect((await profile(t, pet.id)).health.map((h) => h.title)).toEqual(['Full groom', 'Limping after the park']);
    expect((await t.api('POST', url, { title: 'X', type: 'mood' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/pets/health/${groom.id}`, { type: 'grooming' })).body.type).toBe('grooming');
    expect((await t.api('DELETE', `/api/pets/health/${groom.id}`)).status).toBe(200);
    expect((await t.api('DELETE', `/api/pets/health/${groom.id}`)).status).toBe(404);
  });
});

/* ──────────────────────────────────── Walks ─────────────────────────────────── */

describe('pets: walking rota', () => {
  const monday = 1; // TODAY is a Monday

  async function withRota() {
    const pet = await addPet(t);
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    await t.api('PUT', `/api/pets/${pet.id}/walks/rota`, {
      entries: [
        { weekday: monday, slotId: 'morning', memberId: t.admin.id },
        { weekday: monday, slotId: 'evening', memberId: mia.member.id },
        { weekday: 2, slotId: 'morning', memberId: sam.member.id },
      ],
    });
    return { pet, sam, mia };
  }

  it('starts with morning, lunchtime and evening, which grown-ups can change', async () => {
    const slots = (await t.api<PetWalkSlot[]>('GET', '/api/pets/walks/slots')).body;
    expect(slots).toEqual([
      { id: 'morning', name: 'Morning', time: '07:30' },
      { id: 'lunch', name: 'Lunchtime', time: '12:30' },
      { id: 'evening', name: 'Evening', time: '17:30' },
    ]);
    const { pet } = await withRota();

    const next = await t.api<PetWalkSlot[]>('PUT', '/api/pets/walks/slots', {
      slots: [{ id: 'morning', name: 'Before school', time: '07:00' }, { id: 'lunch', name: 'Lunchtime', time: '12:30' }, { name: 'Bedtime', time: '21:00' }],
    });
    expect(next.body.map((s) => [s.name, s.time])).toEqual([
      ['Before school', '07:00'],
      ['Lunchtime', '12:30'],
      ['Bedtime', '21:00'],
    ]);
    // The evening slot went, and its rota cell with it.
    expect((await profile(t, pet.id)).walkRota.map((r) => r.slotId)).toEqual(['morning', 'morning']);

    expect((await t.api('PUT', '/api/pets/walks/slots', { slots: [] })).status).toBe(400);
    expect((await t.api('PUT', '/api/pets/walks/slots', { slots: [{ id: 'nope', name: 'X', time: '10:00' }] })).status).toBe(400);
    expect((await t.api('PUT', '/api/pets/walks/slots', { slots: [{ name: 'X', time: '10am' }] })).status).toBe(400);
    const mia = (await t.api('GET', '/api/members')).body.find((m: { name: string }) => m.name === 'Mia');
    expect(mia).toBeTruthy();
  });

  it('shows who is walking today and marks a walk once', async () => {
    const { pet, sam, mia } = await withRota();
    let walks = (await t.api<PetsToday>('GET', '/api/pets/today')).body.walks;
    expect(walks.map((w) => [w.slotName, w.time, w.walkerId, w.state])).toEqual([
      ['Morning', '07:30', t.admin.id, 'late'],
      ['Evening', '17:30', mia.member.id, 'upcoming'],
    ]);

    const done = await as<PetWalkDue>(t, sam.cookie, 'POST', `/api/pets/${pet.id}/walks`, { slotId: 'morning', minutes: 35, note: 'Round the park' });
    expect(done.body).toMatchObject({ state: 'walked', walkerId: t.admin.id, walk: { walkedBy: sam.member.id, minutes: 35, note: 'Round the park', walkedAt: at('10:00') } });
    // A second tap does not make a second walk.
    const again = await t.api<PetWalkDue>('POST', `/api/pets/${pet.id}/walks`, { slotId: 'morning' });
    expect(again.body.walk?.id).toBe(done.body.walk!.id);
    expect(again.body.walk?.walkedBy).toBe(sam.member.id);

    // A slot nobody was down for, and an extra walk with no slot at all.
    await t.api('POST', `/api/pets/${pet.id}/walks`, { slotId: 'lunch' });
    setClock(t, at('14:10'));
    const extra = await t.api<PetWalkDue>('POST', `/api/pets/${pet.id}/walks`, { minutes: 10 });
    expect(extra.body).toMatchObject({ slotId: null, slotName: 'Extra walk', time: '14:10', state: 'walked', walkerId: t.admin.id });
    walks = (await profile(t, pet.id)).walksToday;
    expect(walks.map((w) => [w.slotName, w.state])).toEqual([
      ['Morning', 'walked'],
      ['Lunchtime', 'walked'],
      ['Extra walk', 'walked'],
      ['Evening', 'upcoming'],
    ]);

    const patched = await as<PetWalkDue>(t, sam.cookie, 'PATCH', `/api/pets/walks/${done.body.walk!.id}`, { minutes: 40 });
    expect(patched.body.walk?.minutes).toBe(40);
    expect((await as(t, mia.cookie, 'PATCH', `/api/pets/walks/${done.body.walk!.id}`, { minutes: 5 })).status).toBe(403);
    expect((await t.api('POST', `/api/pets/${pet.id}/walks`, { slotId: 'midnight' })).status).toBe(400);
    expect((await t.api('POST', `/api/pets/${pet.id}/walks`, { minutes: 0 })).status).toBe(400);

    const stats = (await profile(t, pet.id)).walkStats;
    expect(stats).toMatchObject({ streakDays: 1, walksThisWeek: 3 });
    expect(stats.last30Days).toEqual([
      { memberId: t.admin.id, count: 2 },
      { memberId: sam.member.id, count: 1 },
    ]);
  });

  it('lets children and the display mark "Walked" when the pet allows it, and undo only their own', async () => {
    const { pet, mia } = await withRota();
    const display = await displayCookie(t);

    const byMia = await as<PetWalkDue>(t, mia.cookie, 'POST', `/api/pets/${pet.id}/walks`, { slotId: 'evening' });
    expect(byMia.body).toMatchObject({ state: 'walked', canMark: true, walk: { walkedBy: mia.member.id } });
    expect((await as(t, mia.cookie, 'POST', `/api/pets/${pet.id}/walks`, { slotId: 'lunch', memberId: t.admin.id })).status).toBe(403);
    const byDisplay = await as<PetWalkDue>(t, display, 'POST', `/api/pets/${pet.id}/walks`, { slotId: 'morning' });
    expect(byDisplay.body).toMatchObject({ state: 'walked', canMark: true, walk: { walkedBy: null } });

    expect((await as(t, display, 'DELETE', `/api/pets/walks/${byMia.body.walk!.id}`)).status).toBe(403);
    expect((await as(t, mia.cookie, 'DELETE', `/api/pets/walks/${byDisplay.body.walk!.id}`)).status).toBe(403);
    expect((await as(t, display, 'DELETE', `/api/pets/walks/${byDisplay.body.walk!.id}`)).status).toBe(200);
    expect((await as(t, mia.cookie, 'DELETE', `/api/pets/walks/${byMia.body.walk!.id}`)).status).toBe(200);

    await t.api('PATCH', `/api/pets/${pet.id}`, { childrenCan: { walk: false } });
    expect((await as(t, mia.cookie, 'POST', `/api/pets/${pet.id}/walks`, { slotId: 'evening' })).status).toBe(403);
    expect((await as(t, display, 'POST', `/api/pets/${pet.id}/walks`, { slotId: 'evening' })).status).toBe(403);
    // The rota itself is for grown-ups; the display can never swap.
    expect((await as(t, mia.cookie, 'PUT', `/api/pets/${pet.id}/walks/rota`, { entries: [{ weekday: 1, slotId: 'lunch', memberId: mia.member.id }] })).status).toBe(403);
    expect((await as(t, display, 'POST', `/api/pets/${pet.id}/walks/swap`, { date: TODAY, slotId: 'evening', memberId: mia.member.id })).status).toBe(403);
  });

  it('swaps one walk on one day and tells whoever picks it up', async () => {
    const { pet, sam, mia } = await withRota();
    const tom = await t.addMember({ name: 'Tom', role: 'child' });
    const send = stubNotify(t);

    // Mia gives away her own evening walk.
    const swapped = await as<PetWalkDue>(t, mia.cookie, 'POST', `/api/pets/${pet.id}/walks/swap`, { date: TODAY, slotId: 'evening', memberId: sam.member.id });
    expect(swapped.body).toMatchObject({ walkerId: sam.member.id, swapped: true, state: 'upcoming' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({
      kind: 'pet',
      title: "🐾 You're walking Biscuit today",
      body: 'Mia has put you down for the evening walk (17:30).',
      memberIds: [sam.member.id],
    });

    // Tom cannot hand someone else's walk to a third person, but can take it on himself.
    expect((await as(t, tom.cookie, 'POST', `/api/pets/${pet.id}/walks/swap`, { date: TODAY, slotId: 'evening', memberId: mia.member.id })).status).toBe(403);
    const taken = await as<PetWalkDue>(t, tom.cookie, 'POST', `/api/pets/${pet.id}/walks/swap`, { date: TODAY, slotId: 'evening', memberId: tom.member.id });
    expect(taken.body.walkerId).toBe(tom.member.id);
    expect(send).toHaveBeenCalledTimes(1); // nobody to tell: he did it himself

    // Next Monday is untouched; putting the usual walker back clears the swap.
    const week = (await t.api<PetWalkWeek>('GET', `/api/pets/walks/week?start=${TODAY}`)).body;
    expect(week.days).toHaveLength(7);
    expect(week.days[0].walks.map((w) => [w.slotId, w.walkerId, w.swapped])).toEqual([
      ['morning', t.admin.id, false],
      ['evening', tom.member.id, true],
    ]);
    expect(week.days[1]).toMatchObject({ date: plusDays(1), weekday: 2, walks: [{ slotId: 'morning', walkerId: sam.member.id }] });
    expect(week.days[2].walks).toEqual([]);
    expect(week.pets).toEqual([{ id: pet.id, name: 'Biscuit', emoji: '🐶', color: expect.any(String) }]);
    expect(week.rota).toHaveLength(3);
    expect((await t.api<PetWalkWeek>('GET', `/api/pets/walks/week?start=${plusDays(7)}`)).body.days[0].walks[1]).toMatchObject({ walkerId: mia.member.id, swapped: false });

    const back = await t.api<PetWalkDue>('POST', `/api/pets/${pet.id}/walks/swap`, { date: TODAY, slotId: 'evening', memberId: mia.member.id });
    expect(back.body).toMatchObject({ walkerId: mia.member.id, swapped: false });
    expect((t.app.db.prepare('SELECT COUNT(*) AS n FROM pets_walk_swaps').get() as { n: number }).n).toBe(0);

    expect((await t.api('POST', `/api/pets/${pet.id}/walks/swap`, { date: plusDays(-1), slotId: 'evening', memberId: sam.member.id })).status).toBe(400);
    await t.api('POST', `/api/pets/${pet.id}/walks`, { slotId: 'evening' });
    expect((await t.api('POST', `/api/pets/${pet.id}/walks/swap`, { date: TODAY, slotId: 'evening', memberId: sam.member.id })).status).toBe(400);
  });

  it('only plans walks for pets with walking switched on', async () => {
    const { pet } = await withRota();
    const cat = await addPet(t, { name: 'Mog', species: 'cat' });
    await t.api('PUT', `/api/pets/${cat.id}/walks/rota`, { entries: [{ weekday: monday, slotId: 'lunch', memberId: t.admin.id }] });
    expect((await t.api<PetsToday>('GET', '/api/pets/today')).body.walks.map((w) => w.petName)).toEqual(['Biscuit', 'Biscuit']);
    await t.api('PATCH', `/api/pets/${cat.id}`, { walks: true });
    expect((await t.api<PetsToday>('GET', '/api/pets/today')).body.walks.map((w) => w.petName)).toEqual(['Biscuit', 'Mog', 'Biscuit']);
    await t.api('PATCH', `/api/pets/${pet.id}`, { walks: false });
    expect((await t.api<PetWalkWeek>('GET', '/api/pets/walks/week')).body.pets.map((p) => p.name)).toEqual(['Mog']);
    // Clearing a cell.
    await t.api('PUT', `/api/pets/${cat.id}/walks/rota`, { entries: [{ weekday: monday, slotId: 'lunch', memberId: null }] });
    expect((await t.api<PetsToday>('GET', '/api/pets/today')).body.walks).toEqual([]);
    expect((await t.api('PUT', `/api/pets/${cat.id}/walks/rota`, { entries: [{ weekday: 7, slotId: 'lunch', memberId: null }] })).status).toBe(400);
    expect((await t.api('PUT', `/api/pets/${cat.id}/walks/rota`, { entries: [{ weekday: 1, slotId: 'lunch', memberId: 'nobody' }] })).status).toBe(400);
  });

  it('reminds the walker a quarter of an hour before, once, naming every dog', async () => {
    const { pet, mia } = await withRota();
    const poppy = await addPet(t, { name: 'Poppy' });
    await t.api('PUT', `/api/pets/${poppy.id}/walks/rota`, { entries: [{ weekday: monday, slotId: 'evening', memberId: mia.member.id }] });
    const send = stubNotify(t);

    setClock(t, at('17:00'));
    expect(await runJobs(t)).toBe(0);
    setClock(t, at('17:15'));
    expect(await runJobs(t)).toBe(1);
    expect(send.mock.calls[0][0]).toMatchObject({
      kind: 'pet',
      title: '🐾 Walk time soon',
      body: 'Your turn to walk Biscuit and Poppy at 17:30 (evening).',
      memberIds: [mia.member.id],
      dedupeKey: `pets:walk:${TODAY}:evening:${mia.member.id}`,
    });
    setClock(t, at('17:20'));
    expect(await runJobs(t)).toBe(0);

    // Already walked: nothing to remind about.
    setClock(t, at('07:00', plusDays(7)));
    await t.api('POST', `/api/pets/${pet.id}/walks`, { slotId: 'morning' });
    setClock(t, at('07:20', plusDays(7)));
    expect(await runJobs(t)).toBe(0);
  });
});

/* ──────────────────────────────────── Today ─────────────────────────────────── */

describe('pets: today', () => {
  it('sums up what is left to do', async () => {
    expect((await t.api<PetsToday>('GET', '/api/pets/today')).body).toMatchObject({ date: TODAY, pets: [], feeds: [], doses: [], walks: [], appointments: [], outstanding: 0, summary: 'Nothing planned for the pets today' });

    const pet = await addPet(t, { dateOfBirth: '2022-12-07' });
    const meal = (await t.api<PetMeal>('POST', `/api/pets/${pet.id}/meals`, { name: 'Breakfast', time: '07:30' })).body;
    await t.api('POST', `/api/pets/${pet.id}/meals`, { name: 'Tea', time: '17:00' });
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', times: ['08:00'] })).body;
    await t.api('PUT', `/api/pets/${pet.id}/walks/rota`, { entries: [{ weekday: 1, slotId: 'evening', memberId: t.admin.id }] });
    await t.api('POST', `/api/pets/${pet.id}/appointments`, { date: TODAY, time: '16:00', reason: 'Check-up' });

    const display = await displayCookie(t);
    const today = (await as<PetsToday>(t, display, 'GET', '/api/pets/today')).body;
    expect(today).toMatchObject({ outstanding: 4, summary: '2 feeds, 1 walk and 1 dose still to do', pets: [{ id: pet.id, name: 'Biscuit', emoji: '🐶', species: 'dog' }] });
    expect(today.appointments).toMatchObject([{ reason: 'Check-up', time: '16:00', cost: null }]);
    expect(today.doses[0].canMark).toBe(true); // offered on the display, but giving it needs the person's PIN (step-up)
    expect(today.feeds[0].canMark).toBe(true);

    await t.api('POST', `/api/pets/meals/${meal.id}/fed`);
    await t.api('POST', `/api/pets/medications/${med.id}/given`);
    expect((await t.api<PetsToday>('GET', '/api/pets/today')).body.summary).toBe('1 feed and 1 walk still to do');
    await t.api('POST', `/api/pets/${pet.id}/walks`, { slotId: 'evening' });
    const tea = (await t.api<PetFeed[]>('GET', '/api/pets/feeding')).body[1];
    await t.api('POST', `/api/pets/meals/${tea.mealId}/fed`);
    expect((await t.api<PetsToday>('GET', '/api/pets/today')).body).toMatchObject({ outstanding: 0, summary: 'All done for today' });

    // And it is the dog's birthday.
    expect(agenda(t, TODAY, TODAY).find((i) => i.icon === '🎂')).toMatchObject({ title: 'Biscuit turns 4', date: TODAY, remindDaysBefore: [0] });
  });

  it('uses the household clock, not the server one, across midnight and summer time', async () => {
    const pet = await addPet(t);
    const meal = (await t.api<PetMeal>('POST', `/api/pets/${pet.id}/meals`, { name: 'Supper', time: '23:30' })).body;
    // 23:40 on 30 June in London is 22:40 UTC.
    setClock(t, '2026-06-30T22:40:00.000Z');
    const fed = await t.api<PetFeed>('POST', `/api/pets/meals/${meal.id}/fed`);
    expect(fed.body).toMatchObject({ date: '2026-06-30', state: 'fed' });
    // Half an hour later it is 1 July in London (still 30 June in UTC): a new day, not fed yet.
    setClock(t, '2026-06-30T23:10:00.000Z');
    expect((await t.api<PetsToday>('GET', '/api/pets/today')).body).toMatchObject({ date: '2026-07-01', feeds: [{ state: 'upcoming', fedBy: null }] });
  });
});

/* ───────────────────────────── After the review ─────────────────────────────── */

const BOUNDARY = 'PETSTESTBOUNDARY';
async function upload(t: TestApp, cookie: string, ownerType: string, ownerId: string) {
  const payload = Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="ownerType"\r\n\r\n${ownerType}\r\n`),
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="ownerId"\r\n\r\n${ownerId}\r\n`),
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="invoice.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
    Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF'),
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
  const res = await t.app.inject({ method: 'POST', url: '/api/attachments', headers: { cookie, 'content-type': `multipart/form-data; boundary=${BOUNDARY}` }, payload });
  return { status: res.statusCode, body: res.json() as { id: string }[] };
}

describe('pets: files on records (the real attachments module)', () => {
  it('keeps vet invoices and policy documents from children, and lets them look at but not change records', async () => {
    const pet = await addPet(t);
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const appt = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(-3), done: true, cost: 120 })).body;
    const policy = (await t.api<PetInsurance>('POST', `/api/pets/${pet.id}/insurance`, { provider: 'Petplan', price: 300 })).body;
    const record = (await t.api<PetRecord>('POST', `/api/pets/${pet.id}/records`, { name: 'Booster', dateGiven: plusDays(-10) })).body;

    for (const [type, id] of [
      ['pets.appointment', appt.id],
      ['pets.insurance', policy.id],
    ] as const) {
      const file = (await upload(t, t.cookie, type, id)).body[0];
      const listed = await as(t, mia.cookie, 'GET', `/api/attachments?ownerType=${type}&ownerId=${id}`);
      // Grown-ups only by default: refused, or (since per-file sharing) an empty list — never the file.
      expect(listed.status === 403 || (listed.status === 200 && Array.isArray(listed.body) && listed.body.length === 0), type).toBe(true);
      expect((await as(t, mia.cookie, 'GET', `/api/attachments/${file.id}/file`)).status, type).toBe(403);
      expect((await upload(t, mia.cookie, type, id)).status, type).toBe(403);
      expect((await as(t, mia.cookie, 'DELETE', `/api/attachments/${file.id}`)).status, type).toBe(403);
    }

    const card = (await upload(t, t.cookie, 'pets.record', record.id)).body[0];
    expect((await as<unknown[]>(t, mia.cookie, 'GET', `/api/attachments?ownerType=pets.record&ownerId=${record.id}`)).body).toHaveLength(1);
    expect((await as(t, mia.cookie, 'GET', `/api/attachments/${card.id}/file`)).status).toBe(200);
    expect((await upload(t, mia.cookie, 'pets.record', record.id)).status).toBe(403);
    expect((await as(t, mia.cookie, 'DELETE', `/api/attachments/${card.id}`)).status).toBe(403);
    expect(t.app.services.attachments!.count('pets.record', record.id)).toBe(1);
  });
});

describe('pets: what the wall display sees', () => {
  it('shows no notes, no microchip number and no vet address — but the vet name and phone stay', async () => {
    const pet = await addPet(t, {
      microchip: 'CHIP-985112',
      notes: 'PETNOTE alarm code 1234',
      vet: { name: 'Riverside Vets', phone: '0117 555 0142', address: '1 VETADDR Road' },
      walks: true,
    });
    const display = await displayCookie(t);
    await t.api('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(-20), reason: 'Stitches', notes: 'APPTNOTE', done: true, outcome: 'OUTCOMENOTE' });
    await t.api('POST', `/api/pets/${pet.id}/appointments`, { date: TODAY, time: '16:00', reason: 'Booster', notes: 'APPTNOTE2' });
    await t.api('POST', `/api/pets/${pet.id}/records`, { name: 'Booster', dateGiven: plusDays(-300), nextDue: plusDays(65), notes: 'RECNOTE' });
    await t.api('POST', `/api/pets/${pet.id}/health`, { title: 'Limp', notes: 'HEALTHNOTE' });
    await t.api('POST', `/api/pets/${pet.id}/weights`, { kg: 12, note: 'WEIGHTNOTE' });
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Calming', schedule: 'as-needed' })).body;
    await t.api('POST', `/api/pets/medications/${med.id}/given`, { note: 'DOSENOTE' });
    await t.api('POST', `/api/pets/${pet.id}/walks`, { note: 'WALKNOTE' });

    const secrets = ['CHIP-985112', 'PETNOTE', 'VETADDR', 'APPTNOTE', 'OUTCOMENOTE', 'RECNOTE', 'HEALTHNOTE', 'WEIGHTNOTE', 'DOSENOTE', 'WALKNOTE'];
    const urls = ['/api/pets', '/api/pets?includeArchived=1', '/api/pets/today', `/api/pets/${pet.id}`, '/api/pets/appointments', '/api/pets/walks/week'];
    for (const url of urls) {
      const res = await as(t, display, 'GET', url);
      expect(res.status, url).toBe(200);
      const text = JSON.stringify(res.body);
      expect(secrets.filter((s) => text.includes(s)), url).toEqual([]);
    }
    const seen = await profile(t, pet.id, display);
    expect(seen.pet.vet).toEqual({ name: 'Riverside Vets', phone: '0117 555 0142', address: '' });

    // Everyone else still sees it all.
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const forChild = JSON.stringify(await profile(t, pet.id, mia.cookie));
    for (const s of ['CHIP-985112', 'PETNOTE', 'VETADDR', 'APPTNOTE', 'OUTCOMENOTE', 'RECNOTE', 'HEALTHNOTE']) expect(forChild).toContain(s);
  });
});

describe('pets: follow-up visits', () => {
  const followUps = () => agenda(t, TODAY, plusDays(400)).filter((i) => i.id.startsWith('follow-up:'));

  it('only counts a visit booked as the follow-up, or one still to come within a week of its date', async () => {
    const pet = await addPet(t);
    const stitches = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(-5), reason: 'Stitches', done: true, followUpDate: plusDays(9) })).body;
    expect(followUps()).toMatchObject([{ id: `follow-up:${stitches.id}`, date: plusDays(9), url: `/pets/${pet.id}/vet?book=${stitches.id}` }]);

    // The annual booster, months away, is not the follow-up.
    const booster = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(200), reason: 'Annual booster' })).body;
    expect(followUps()).toHaveLength(1);
    // Nor is a nail clip logged as done yesterday.
    const nails = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(-1), reason: 'Nail clip', done: true })).body;
    expect(followUps()).toHaveLength(1);
    // Nor another pet's visit on the very day.
    const mog = await addPet(t, { name: 'Mog', species: 'cat' });
    await t.api('POST', `/api/pets/${mog.id}/appointments`, { date: plusDays(9), reason: 'Check' });
    expect(followUps()).toHaveLength(1);
    // A visit eight days after the follow-up date is too far off to count…
    const late = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(17), reason: 'Check' })).body;
    expect(followUps()).toHaveLength(1);
    // …but moved to within a week, it does.
    await t.api('PATCH', `/api/pets/appointments/${late.id}`, { date: plusDays(15) });
    expect(followUps()).toEqual([]);
    expect((await profile(t, pet.id)).appointments.find((a) => a.id === stitches.id)?.followUpBookedAs).toBe(late.id);
    for (const id of [booster.id, nails.id, late.id]) await t.api('DELETE', `/api/pets/appointments/${id}`);
    expect(followUps()).toHaveLength(1);
  });

  it('is answered by "Book the follow-up", whenever that visit is and however it went', async () => {
    const pet = await addPet(t);
    const mog = await addPet(t, { name: 'Mog', species: 'cat' });
    const stitches = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(-5), reason: 'Stitches', done: true, followUpDate: plusDays(9) })).body;
    const mogs = (await t.api<PetAppointment>('POST', `/api/pets/${mog.id}/appointments`, { date: plusDays(-5), reason: 'Check' })).body;

    expect((await t.api('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(30), followUpOf: mogs.id })).status).toBe(400);
    expect((await t.api('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(30), followUpOf: 'nope' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/pets/appointments/${stitches.id}`, { followUpOf: stitches.id })).status).toBe(400);

    const booked = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(30), reason: 'Stitches out', followUpOf: stitches.id })).body;
    expect(booked.followUpOf).toBe(stitches.id);
    expect(followUps()).toEqual([]);
    expect((await profile(t, pet.id)).appointments.find((a) => a.id === stitches.id)?.followUpBookedAs).toBe(booked.id);
    await t.api('PATCH', `/api/pets/appointments/${booked.id}`, { done: true, outcome: 'Healed' });
    expect(followUps()).toEqual([]);
    // Deleting the booking brings the reminder back.
    await t.api('DELETE', `/api/pets/appointments/${booked.id}`);
    expect(followUps()).toHaveLength(1);
  });
});

describe('pets: vet visits on the calendar', () => {
  type Ev = { id: string; title: string; allDay: boolean; start: string; end: string; location: string };
  const event = async (id: string) => t.api<Ev>('GET', `/api/events/${id}`);
  const apptOf = async (petId: string, id: string) => (await profile(t, petId)).appointments.find((a) => a.id === id)!;

  it('makes the event on the server, in the household time zone, once, and keeps it in step', async () => {
    const pet = await addPet(t, { vet: { name: 'Riverside Vets' } });
    // A summer date: London is an hour ahead of UTC, whatever the server's own clock says.
    const appt = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: '2027-06-10', time: '09:00', reason: 'Booster', eventId: 'smuggled' })).body;
    expect(appt.eventId).toBeNull();

    const added = await t.api<PetAppointment>('POST', `/api/pets/appointments/${appt.id}/calendar`);
    expect(added.status).toBe(200);
    const eventId = added.body.eventId!;
    expect((await event(eventId)).body).toMatchObject({ title: 'Biscuit at the vet — Booster', allDay: false, start: '2027-06-10T08:00:00.000Z', end: '2027-06-10T08:30:00.000Z', location: 'Riverside Vets' });
    // A second tap changes nothing.
    expect((await t.api<PetAppointment>('POST', `/api/pets/appointments/${appt.id}/calendar`)).body.eventId).toBe(eventId);
    expect((await t.api<unknown[]>('GET', '/api/events?from=2027-06-01&to=2027-06-30')).body).toHaveLength(1);

    // The agenda item names the event, so screens show it once.
    expect(agenda(t, '2027-06-01', '2027-06-30')[0]).toMatchObject({ id: `appointment:${appt.id}`, eventId });
    const seen = (await t.api<AgendaItem[]>('GET', '/api/agenda?from=2027-06-01&to=2027-06-30')).body.find((i) => i.module === 'pets')!;
    expect(seen).toMatchObject({ eventId, onCalendar: true });

    // The link cannot be set by hand.
    expect((await t.api<PetAppointment>('PATCH', `/api/pets/appointments/${appt.id}`, { eventId: 'nope' })).body.eventId).toBe(eventId);

    // Moving the visit moves the event; a new reason retitles it; dropping the time makes it all day.
    await t.api('PATCH', `/api/pets/appointments/${appt.id}`, { date: '2027-06-12', time: '15:30' });
    expect((await event(eventId)).body).toMatchObject({ start: '2027-06-12T14:30:00.000Z', end: '2027-06-12T15:00:00.000Z' });
    await t.api('PATCH', `/api/pets/appointments/${appt.id}`, { reason: 'Booster and nails', vet: 'Paws & Claws' });
    expect((await event(eventId)).body).toMatchObject({ title: 'Biscuit at the vet — Booster and nails', location: 'Paws & Claws' });
    await t.api('PATCH', `/api/pets/appointments/${appt.id}`, { time: null });
    expect((await event(eventId)).body).toMatchObject({ allDay: true, start: '2027-06-12', end: '2027-06-12' });

    // "Take off the calendar".
    const off = await t.api<PetAppointment>('DELETE', `/api/pets/appointments/${appt.id}/calendar`);
    expect(off.body.eventId).toBeNull();
    expect((await event(eventId)).status).toBe(404);

    // Children cannot put things on the calendar from here.
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    expect((await as(t, mia.cookie, 'POST', `/api/pets/appointments/${appt.id}/calendar`)).status).toBe(403);
  });

  it('forgets an event deleted from the calendar, so it can be added again', async () => {
    const pet = await addPet(t);
    const appt = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(9), reason: 'Teeth' })).body;
    const eventId = (await t.api<PetAppointment>('POST', `/api/pets/appointments/${appt.id}/calendar`)).body.eventId!;
    expect((await event(eventId)).body).toMatchObject({ allDay: true, start: plusDays(9), end: plusDays(9) });

    expect((await t.api('DELETE', `/api/events/${eventId}`)).status).toBe(200);
    expect((await apptOf(pet.id, appt.id)).eventId).toBeNull();
    expect((t.app.db.prepare('SELECT event_id FROM pets_appointments WHERE id = ?').get(appt.id) as { event_id: string | null }).event_id).toBeNull();

    const again = (await t.api<PetAppointment>('POST', `/api/pets/appointments/${appt.id}/calendar`)).body.eventId!;
    expect(again).not.toBe(eventId);
    expect((await event(again)).status).toBe(200);

    // A link whose event vanished some other way reads as no link, and moving the visit drops it.
    t.app.db.prepare('DELETE FROM calendar_events WHERE id = ?').run(again);
    expect((await apptOf(pet.id, appt.id)).eventId).toBeNull();
    expect((await t.api('PATCH', `/api/pets/appointments/${appt.id}`, { date: plusDays(10) })).status).toBe(200);
    expect((t.app.db.prepare('SELECT event_id FROM pets_appointments WHERE id = ?').get(appt.id) as { event_id: string | null }).event_id).toBeNull();
  });

  it('takes the event off the calendar when the visit, or the pet, is deleted', async () => {
    const pet = await addPet(t);
    const one = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(3), time: '10:00', reason: 'Jab' })).body;
    const first = (await t.api<PetAppointment>('POST', `/api/pets/appointments/${one.id}/calendar`)).body.eventId!;
    await t.api('DELETE', `/api/pets/appointments/${one.id}`);
    expect((await event(first)).status).toBe(404);

    const a = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(4), reason: 'Teeth' })).body;
    const b = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(40), time: '11:15', reason: 'Booster' })).body;
    const ids = [];
    for (const x of [a, b]) ids.push((await t.api<PetAppointment>('POST', `/api/pets/appointments/${x.id}/calendar`)).body.eventId!);
    // Someone else's event on the calendar is left alone.
    const party = (await t.api<Ev>('POST', '/api/events', { title: 'Party', allDay: true, start: plusDays(4), end: plusDays(4) })).body;

    expect((await t.api('DELETE', `/api/pets/${pet.id}`)).status).toBe(200);
    for (const id of ids) expect((await event(id)).status).toBe(404);
    expect((await event(party.id)).status).toBe(200);
  });

  const binned = async () => (await t.api<{ recordType: string }[]>('GET', '/api/trash')).body.filter((d) => d.recordType === 'calendar.event');
  const visitEvents = async () => (await t.api<Ev[]>('GET', '/api/events?from=2027-06-01&to=2027-06-30')).body;

  it('a date change while the visit is going on the calendar moves the one event, with nothing left in Recently deleted', async () => {
    const pet = await addPet(t);
    const appt = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: '2027-06-10', reason: 'Booster' })).body;
    const [added, moved] = await Promise.all([
      t.api<PetAppointment>('POST', `/api/pets/appointments/${appt.id}/calendar`),
      t.api<PetAppointment>('PATCH', `/api/pets/appointments/${appt.id}`, { date: '2027-06-12' }),
    ]);
    expect([added.status, moved.status]).toEqual([200, 200]);
    const eventId = added.body.eventId!;
    expect((await visitEvents()).map((e) => [e.id, e.start])).toEqual([[eventId, '2027-06-12']]);
    expect((await apptOf(pet.id, appt.id)).eventId).toBe(eventId);
    expect(await binned()).toEqual([]);
  });

  it('two adds at once make one event, with nothing left in Recently deleted', async () => {
    const pet = await addPet(t);
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const appt = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: '2027-06-10', reason: 'Booster' })).body;
    const [mine, theirs] = await Promise.all([
      t.api<PetAppointment>('POST', `/api/pets/appointments/${appt.id}/calendar`),
      as<PetAppointment>(t, jo.cookie, 'POST', `/api/pets/appointments/${appt.id}/calendar`),
    ]);
    expect([mine.status, theirs.status]).toEqual([200, 200]);
    expect(theirs.body.eventId).toBe(mine.body.eventId);
    expect((await visitEvents()).map((e) => e.id)).toEqual([mine.body.eventId]);
    expect(await binned()).toEqual([]);
  });
});

describe('pets: pets no longer with the family', () => {
  it('leaves their visits out of the appointment list, today and the agenda', async () => {
    const pet = await addPet(t);
    const mog = await addPet(t, { name: 'Mog', species: 'cat' });
    await t.api('POST', `/api/pets/${pet.id}/appointments`, { date: TODAY, time: '16:00', reason: 'Check' });
    await t.api('POST', `/api/pets/${mog.id}/appointments`, { date: TODAY, time: '17:00', reason: 'Jab' });
    await t.api('PATCH', `/api/pets/${pet.id}`, { archived: true });

    expect((await t.api<PetAppointment[]>('GET', '/api/pets/appointments')).body.map((a) => a.petName)).toEqual(['Mog']);
    expect((await t.api<PetsToday>('GET', '/api/pets/today')).body.appointments.map((a) => a.petName)).toEqual(['Mog']);
    expect(agenda(t, TODAY, plusDays(7)).map((i) => i.title)).toEqual(['Mog at the vet']);
    // Their own page still has the history.
    expect((await profile(t, pet.id)).appointments).toHaveLength(1);
  });
});

describe('pets: when someone leaves the family', () => {
  it('keeps their walks on the plan as "Nobody yet", still to do', async () => {
    const pet = await addPet(t);
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const monday = weekdayOfToday();
    await t.api('PUT', `/api/pets/${pet.id}/walks/rota`, {
      entries: [
        { weekday: monday, slotId: 'evening', memberId: sam.member.id },
        { weekday: monday, slotId: 'morning', memberId: jo.member.id },
      ],
    });
    // Sam had also taken tomorrow's morning walk.
    await t.api('POST', `/api/pets/${pet.id}/walks/swap`, { date: plusDays(1), slotId: 'morning', memberId: sam.member.id });

    expect((await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);

    const today = (await t.api<PetsToday>('GET', '/api/pets/today')).body;
    expect(today.walks.map((w) => [w.slotId, w.walkerId])).toEqual([
      ['morning', jo.member.id],
      ['evening', null],
    ]);
    expect(today.summary).toBe('2 walks still to do');
    const week = (await t.api<PetWalkWeek>('GET', `/api/pets/walks/week?start=${TODAY}`)).body;
    expect(week.rota).toContainEqual({ petId: pet.id, weekday: monday, slotId: 'evening', memberId: null });
    expect(week.days[1].walks.find((w) => w.slotId === 'morning')).toMatchObject({ walkerId: null, swapped: false, state: 'upcoming' });
    // A grown-up gives the walk to someone else.
    await t.api('PUT', `/api/pets/${pet.id}/walks/rota`, { entries: [{ weekday: monday, slotId: 'evening', memberId: jo.member.id }] });
    expect((await t.api<PetsToday>('GET', '/api/pets/today')).body.walks.map((w) => w.walkerId)).toEqual([jo.member.id, jo.member.id]);
  });
});

/** 0 = Sunday … 6 = Saturday, for TODAY. */
const weekdayOfToday = () => new Date(`${TODAY}T12:00:00Z`).getUTCDay();

describe('pets: limits for children and the wall display', () => {
  it('lets children and the display tick today and yesterday only; grown-ups two weeks', async () => {
    const pet = await addPet(t);
    const meal = (await t.api<PetMeal>('POST', `/api/pets/${pet.id}/meals`, { name: 'Breakfast', time: '07:30' })).body;
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    const fed = (cookie: string, date: string) => as(t, cookie, 'POST', `/api/pets/meals/${meal.id}/fed`, { date });
    expect((await fed(mia.cookie, plusDays(-1))).status).toBe(200);
    expect((await fed(mia.cookie, plusDays(-2))).status).toBe(400);
    expect((await fed(display, plusDays(-2))).status).toBe(400);
    expect((await as(t, display, 'POST', `/api/pets/${pet.id}/walks`, { date: plusDays(-3) })).status).toBe(400);
    expect((await as(t, mia.cookie, 'DELETE', `/api/pets/meals/${meal.id}/fed?date=${plusDays(-5)}`)).status).toBe(400);
    expect((await fed(t.cookie, plusDays(-14))).status).toBe(200);
    expect((await fed(t.cookie, plusDays(-15))).status).toBe(400);
    // Leaving the date out means the household's today.
    expect((await as<PetFeed>(t, mia.cookie, 'POST', `/api/pets/meals/${meal.id}/fed`, {})).body.date).toBe(TODAY);
  });

  it('keeps a child (and a grown-up) to the label of an as-needed medicine', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const pet = await addPet(t, { childrenCan: { medicate: true } });
    const give = (cookie: string, medId: string) => as<PetMedication>(t, cookie, 'POST', `/api/pets/medications/${medId}/given`, {});

    const gap = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Calming', schedule: 'as-needed', minHoursBetween: 4, maxPerDay: 9 })).body;
    expect(gap).toMatchObject({ minHoursBetween: 4, maxPerDay: 9 });
    expect((await give(mia.cookie, gap.id)).status).toBe(200);
    setClock(t, at('11:00'));
    const tooSoon = await give(mia.cookie, gap.id);
    expect(tooSoon.status).toBe(400);
    expect(JSON.stringify(tooSoon.body)).toContain('3 hours');
    expect((await give(t.cookie, gap.id)).status).toBe(400); // the vet's gap holds for grown-ups too
    expect((await give(t.cookie, gap.id)).body).toMatchObject({ error: 'dose_limit' });
    setClock(t, at('14:30'));
    expect((await give(mia.cookie, gap.id)).status).toBe(200);

    setClock(t, at('10:00'));
    const cap = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Ear drops', schedule: 'as-needed', maxPerDay: 2 })).body;
    expect((await give(mia.cookie, cap.id)).status).toBe(200);
    setClock(t, at('12:00'));
    expect((await give(mia.cookie, cap.id)).status).toBe(200);
    setClock(t, at('18:00'));
    expect((await give(mia.cookie, cap.id)).status).toBe(400);

    // With nothing on the label, only a double tap is stopped.
    setClock(t, at('10:00'));
    const free = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Treat paste', schedule: 'as-needed' })).body;
    expect((await give(mia.cookie, free.id)).status).toBe(200);
    setClock(t, at('10:02'));
    expect((await give(mia.cookie, free.id)).status).toBe(409);
    expect((await give(mia.cookie, free.id)).body).toMatchObject({ error: 'double_tap', message: expect.stringContaining('Given by Mia at 10:00 — 2 minutes ago') });
    setClock(t, at('10:30'));
    expect((await give(mia.cookie, free.id)).status).toBe(200);

    // Limits now belong to every medicine (the old "a day" is a rolling 24 hours).
    const daily = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Pill', times: ['08:00'], maxPerDay: 3 })).body;
    expect(daily).toMatchObject({ maxPerDay: 3, maxDoses: 3, maxDosesHours: 24, hasLimits: true });
    expect((await t.api('POST', `/api/pets/${pet.id}/medications`, { name: 'X', schedule: 'as-needed', maxPerDay: 0 })).status).toBe(400);
  });
});

describe('pets: medicine stock and early doses', () => {
  it('only puts a dose back in the box if it came out of it', async () => {
    const pet = await addPet(t);
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Pill', times: ['08:00', '20:00'], stock: 1 })).body;
    const first = (await t.api<PetMedication>('POST', `/api/pets/medications/${med.id}/given`, { time: '08:00' })).body;
    expect(first.stock).toBe(0);
    const second = (await t.api<PetMedication>('POST', `/api/pets/medications/${med.id}/given`, { time: '20:00' })).body;
    expect(second.stock).toBe(0);
    const evening = second.recentDoses.find((d) => d.time === '20:00')!;
    expect((await t.api<PetMedication>('DELETE', `/api/pets/doses/${evening.id}`)).body.stock).toBe(0);
    const morning = second.recentDoses.find((d) => d.time === '08:00')!;
    expect((await t.api<PetMedication>('DELETE', `/api/pets/doses/${morning.id}`)).body.stock).toBe(1);
  });

  it('counts a flea treatment given before it was due, and moves the next one from that day', async () => {
    const pet = await addPet(t);
    const flea = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Flea drops', schedule: 'monthly', intervalMonths: 1, startDate: plusDays(2) })).body;
    expect(flea).toMatchObject({ status: 'upcoming', nextDue: plusDays(2) });
    const given = (await t.api<PetMedication>('POST', `/api/pets/medications/${flea.id}/given`, {})).body;
    expect(given).toMatchObject({ status: 'active', nextDue: '2027-01-07', dueInDays: 31 });
    expect(agenda(t, TODAY, plusDays(40)).filter((i) => i.id.startsWith('medication:')).map((i) => i.date)).toEqual(['2027-01-07']);
    // A dose from an old course, long before the start, is not counted.
    expect(nextDueDate({ schedule: 'monthly', intervalDays: null, intervalMonths: 1, startDate: '2026-12-09', endDate: null }, '2026-06-01')).toBe('2026-12-09');
  });
});

describe('pets: costs after the review', () => {
  it('counts a one-off once, on its date, and needs that date', async () => {
    const pet = await addPet(t);
    const url = `/api/pets/${pet.id}/costs`;
    await t.api('POST', url, { label: 'Kennels last summer', amount: 300, frequency: 'one-off', nextDue: plusDays(-150), kind: 'boarding' });
    const dental = (await t.api('POST', url, { label: 'Dental', amount: 250, frequency: 'one-off', nextDue: plusDays(20) })).body;
    expect((await t.api('POST', url, { label: 'No date', amount: 50, frequency: 'one-off' })).status).toBe(400);
    const food = (await t.api('POST', url, { label: 'Food', amount: 20 })).body;
    expect((await t.api('PATCH', `/api/pets/costs/${food.id}`, { frequency: 'one-off' })).status).toBe(400);

    const costs = t.app.registry.allCosts().filter((c) => c.module === 'pets');
    expect(costs.map((c) => c.label)).toEqual(['Biscuit: Dental', 'Biscuit: Food']);
    expect(costs[0]).toMatchObject({ frequency: 'one-off', nextDue: plusDays(20) });
    // On the day after, it is history.
    setClock(t, at('10:00', plusDays(21)));
    expect(t.app.registry.allCosts().filter((c) => c.module === 'pets').map((c) => c.label)).toEqual(['Biscuit: Food']);
    expect(dental.frequency).toBe('one-off');
  });
});

describe('pets: vaccinations that are overdue', () => {
  it('reminds on the day itself, and says how overdue one is', async () => {
    const pet = await addPet(t);
    const sent = stubNotify(t);
    await t.api('POST', `/api/pets/${pet.id}/records`, { name: 'Kennel cough', dateGiven: plusDays(-365), nextDue: TODAY });
    const old = (await t.api<PetRecord>('POST', `/api/pets/${pet.id}/records`, { name: 'Leptospirosis', dateGiven: plusDays(-400), nextDue: plusDays(-35) })).body;
    expect(old.dueInDays).toBe(-35);
    await t.app.registry.sendDueReminders(new Date(at('10:00')));
    expect(sent.mock.calls.map(([n]) => n.title)).toContain('💉 Biscuit: Kennel cough due');
  });
});

describe('pets: tidying up after someone leaves', () => {
  it('keeps the history readable and points nothing at the person who left', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const pet = await addPet(t, { childrenCan: { medicate: true } });
    const meal = (await t.api<PetMeal>('POST', `/api/pets/${pet.id}/meals`, { name: 'Breakfast', time: '07:30' })).body;
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Pill', times: ['08:00'], giverId: sam.member.id })).body;
    await as(t, sam.cookie, 'POST', `/api/pets/meals/${meal.id}/fed`, {});
    await as(t, sam.cookie, 'POST', `/api/pets/medications/${med.id}/given`, {});
    await as(t, sam.cookie, 'POST', `/api/pets/${pet.id}/walks`, { slotId: 'morning' });
    await t.api('PUT', `/api/pets/${pet.id}/walks/rota`, { entries: [{ weekday: weekdayOfToday(), slotId: 'evening', memberId: sam.member.id }] });
    await t.api('POST', `/api/pets/${pet.id}/walks/swap`, { date: plusDays(1), slotId: 'lunch', memberId: sam.member.id });

    const published: string[] = [];
    const publish = t.app.bus.publish.bind(t.app.bus);
    t.app.bus.publish = ((topic: Parameters<typeof publish>[0]) => (published.push(topic), publish(topic))) as typeof publish;
    expect((await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect(published).toEqual(expect.arrayContaining(['pets', 'agenda']));

    const left = (sql: string) => (t.app.db.prepare(sql).get(sam.member.id) as { n: number }).n;
    for (const [table, column] of [
      ['pets_feeds', 'fed_by'],
      ['pets_doses', 'given_by'],
      ['pets_meds', 'giver_id'],
      ['pets_walks', 'walked_by'],
      ['pets_walk_rota', 'member_id'],
      ['pets_walk_swaps', 'member_id'],
    ]) {
      expect(left(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`), table).toBe(0);
    }
    // The history is still there, by "someone"; the plan is still there, with nobody on it yet.
    const p = await profile(t, pet.id);
    expect(p.feedsToday[0]).toMatchObject({ state: 'fed', fedBy: null });
    // Who gave the dose is kept: it reads "Former member", not "someone".
    expect(p.medications[0]).toMatchObject({ giverId: null, recentDoses: [expect.objectContaining({ givenBy: null, byFormerMember: true })] });
    expect(p.dosesToday[0]).toMatchObject({ state: 'given', givenBy: null, givenByFormer: true });
    expect(p.pet.childrenCan.medicateIds).toEqual([]);
    expect(p.recentWalks).toMatchObject([{ walkedBy: null, slotId: 'morning' }]);
    expect(p.walkRota).toEqual([{ petId: pet.id, weekday: weekdayOfToday(), slotId: 'evening', memberId: null }]);
    expect(p.walksToday.find((w) => w.slotId === 'evening')).toMatchObject({ walkerId: null, state: 'upcoming' });
  });
});

/* ───────────────────────── Medicine safety (production readiness) ───────────────────────── */

describe('pets: medicine safety applies to everyone', () => {
  const give = (cookie: string, medId: string, body: Record<string, unknown> = {}) => as(t, cookie, 'POST', `/api/pets/medications/${medId}/given`, body);
  const newMed = async (petId: string, body: Record<string, unknown>) => (await t.api<PetMedication>('POST', `/api/pets/${petId}/medications`, body)).body;

  it('never fills in a dose, a time or a limit of its own', async () => {
    const pet = await addPet(t);
    // A daily medicine needs its times from the family; nothing is assumed.
    expect((await t.api('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam' })).status).toBe(400);
    const med = await newMed(pet.id, { name: 'Calming', schedule: 'as-needed' });
    expect(med).toMatchObject({ unit: '', doseQuantity: null, maxPerDose: null, minHoursBetween: null, maxDoses: null, maxDosesHours: null, hasLimits: false, nextAllowedAt: null });
    // Limits must make sense together.
    expect((await t.api('POST', `/api/pets/${pet.id}/medications`, { name: 'X', schedule: 'as-needed', maxDoses: 2 })).status).toBe(400);
    expect((await t.api('POST', `/api/pets/${pet.id}/medications`, { name: 'X', schedule: 'as-needed', doseQuantity: 3, maxPerDose: 2 })).status).toBe(400);
    // Without limits only the double tap is stopped — for grown-ups too.
    expect((await give(t.cookie, med.id)).status).toBe(200);
    const tap = await give(t.cookie, med.id);
    expect(tap.status).toBe(409);
    expect(tap.body).toMatchObject({ error: 'double_tap' });
    expect(tap.body.message).toContain('Given by Alex at 10:00');
    // A grown-up who really means it can say so.
    expect((await give(t.cookie, med.id, { override: true })).status).toBe(200);
  });

  it('holds grown-ups to the gap between doses and the rolling limit, and says when the next is allowed', async () => {
    const pet = await addPet(t);
    const med = await newMed(pet.id, { name: 'Painkiller', schedule: 'as-needed', minHoursBetween: 4, maxDoses: 2, maxDosesHours: 24 });
    expect(med).toMatchObject({ hasLimits: true, maxPerDay: 2 });
    expect((await give(t.cookie, med.id)).status).toBe(200);
    setClock(t, at('12:00'));
    const early = await give(t.cookie, med.id, { override: true }); // override never gets past the vet's limits
    expect(early.status).toBe(400);
    expect(early.body.error).toBe('dose_limit');
    expect(early.body.message).toMatch(/4 hours between doses.*next dose can be given in 2 hours \(from 14:00\)/);
    expect(early.body.message).toContain('the last one was given by Alex at 10:00');
    // A tap moments later breaks the vet's gap too: say that (no override can help), not "is this another dose?".
    setClock(t, at('10:03'));
    expect((await give(t.cookie, med.id)).body).toMatchObject({ error: 'dose_limit' });
    setClock(t, at('12:00'));
    expect((await profile(t, pet.id)).medications[0].nextAllowedAt).toBe(at('14:00'));
    setClock(t, at('14:00'));
    expect((await give(t.cookie, med.id)).status).toBe(200);
    // Two in 24 hours: the third waits until 24 hours after the first.
    setClock(t, at('20:00'));
    const third = await give(t.cookie, med.id);
    expect(third.status).toBe(400);
    expect(third.body.message).toContain('at most 2 doses of Painkiller in 24 hours');
    expect((await profile(t, pet.id)).medications[0].nextAllowedAt).toBe(at('10:00', plusDays(1)));
    setClock(t, at('10:00', plusDays(1)));
    expect((await give(t.cookie, med.id)).status).toBe(200);
  });

  it('records how much was given and refuses more than the most in one dose', async () => {
    const pet = await addPet(t);
    const fixed = await newMed(pet.id, { name: 'Metacam', unit: 'ml', doseQuantity: 1.5, maxPerDose: 2, times: ['08:00', '20:00'] });
    const given = (await give(t.cookie, fixed.id, { time: '08:00' })).body as PetMedication;
    expect(given.recentDoses[0]).toMatchObject({ quantity: 1.5, givenBy: t.admin.id, givenAt: at('10:00'), recordedAt: at('10:00'), status: 'given' });
    const tooMuch = await give(t.cookie, fixed.id, { time: '20:00', quantity: 3 });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toContain('at most 2 ml');

    // A most-per-dose with no usual amount: the screen asks, and the server will not guess.
    const ask = await newMed(pet.id, { name: 'Drops', schedule: 'as-needed', unit: 'drop', maxPerDose: 4 });
    expect((await profile(t, pet.id)).medications.find((m) => m.id === ask.id)).toMatchObject({ doseQuantity: null, maxPerDose: 4 });
    const missing = await give(t.cookie, ask.id);
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe('quantity_needed');
    expect((await give(t.cookie, ask.id, { quantity: 3 })).status).toBe(200);
    const daily = await newMed(pet.id, { name: 'Tablet', times: ['18:00'], maxPerDose: 1 });
    expect((await profile(t, pet.id)).dosesToday.find((d) => d.medicationId === daily.id)).toMatchObject({ askQuantity: true, unit: '' });
  });

  it('gives each scheduled dose once: "Given by Sam at 08:02", unless a grown-up knowingly adds another within the limits', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const pet = await addPet(t, { childrenCan: { medicate: true } });
    const med = await newMed(pet.id, { name: 'Metacam', times: ['08:00', '20:00'], minHoursBetween: 6 });
    setClock(t, at('08:02'));
    expect((await give(sam.cookie, med.id, { time: '08:00' })).status).toBe(200);
    setClock(t, at('08:30'));
    for (const cookie of [t.cookie, mia.cookie]) {
      const res = await give(cookie, med.id, { time: '08:00' });
      expect(res.status).toBe(409);
      expect(res.body.message).toContain('Given by Sam at 08:02');
    }
    expect((await profile(t, pet.id, mia.cookie)).dosesToday[0]).toMatchObject({ state: 'given', givenBy: sam.member.id, givenAt: at('08:02') });
    // A child cannot override; a grown-up can, but still not inside the 6-hour gap.
    expect((await give(mia.cookie, med.id, { time: '08:00', override: true })).status).toBe(403);
    expect((await give(t.cookie, med.id, { time: '08:00', override: true })).status).toBe(400);
    setClock(t, at('14:05'));
    const extra = await give(t.cookie, med.id, { time: '08:00', override: true });
    expect(extra.status).toBe(200);
    expect((extra.body as PetMedication).recentDoses[0]).toMatchObject({ override: true, time: '08:00' });
    // The 20:00 dose is still its own.
    expect((await profile(t, pet.id)).dosesToday.map((d) => [d.time, d.state])).toEqual([
      ['08:00', 'given'],
      ['20:00', 'upcoming'],
    ]);

    // A monthly treatment given yesterday is not due again today.
    const flea = await newMed(pet.id, { name: 'Flea drops', schedule: 'monthly', startDate: plusDays(-1) });
    expect((await give(sam.cookie, flea.id, { date: plusDays(-1) })).status).toBe(200);
    const twice = await give(t.cookie, flea.id);
    expect(twice.status).toBe(409);
    expect(twice.body.message).toContain(`Given by Sam on ${'Sun 6 Dec'}`);
  });

  it('takes the dose that is due at a month end as the next one, not the last one again', async () => {
    const pet = await addPet(t);
    setClock(t, at('09:00', '2027-01-31'));
    const flea = await newMed(pet.id, { name: 'Flea drops', schedule: 'monthly', startDate: '2027-01-31' });
    expect((await give(t.cookie, flea.id)).status).toBe(200);
    // A month after 31 January is 28 February.
    setClock(t, at('09:00', '2027-02-27'));
    expect((await give(t.cookie, flea.id)).status).toBe(409);
    setClock(t, at('09:00', '2027-02-28'));
    expect((await profile(t, pet.id)).dosesToday.map((d) => d.state)).toEqual(['due']);
    expect((await give(t.cookie, flea.id)).status).toBe(200);
  });

  it('moves today’s given dose with its time, so it is not asked for again', async () => {
    const pet = await addPet(t);
    const med = await newMed(pet.id, { name: 'Metacam', times: ['08:00', '20:00'] });
    expect((await give(t.cookie, med.id, { time: '08:00' })).status).toBe(200);
    expect((await t.api('PATCH', `/api/pets/medications/${med.id}`, { times: ['11:00', '20:00'] })).status).toBe(200);
    expect((await profile(t, pet.id)).dosesToday.map((d) => [d.time, d.state])).toEqual([
      ['11:00', 'given'],
      ['20:00', 'upcoming'],
    ]);
    expect((await give(t.cookie, med.id, { time: '11:00' })).status).toBe(409);
  });

  it('chases a late-evening dose and feed just before midnight', async () => {
    const pet = await addPet(t);
    await newMed(pet.id, { name: 'Metacam', times: ['23:15'] });
    await t.api('POST', `/api/pets/${pet.id}/meals`, { name: 'Supper', time: '23:40' });
    const send = stubNotify(t);
    setClock(t, at('23:15'));
    expect(await runJobs(t)).toBe(1);
    setClock(t, at('23:54'));
    expect(await runJobs(t)).toBe(0);
    setClock(t, at('23:55'));
    expect(await runJobs(t)).toBe(2);
    expect(send.mock.calls.map((c) => c[0].title).join(' | ')).toContain('has not been marked');
    expect(send.mock.calls.map((c) => c[0].title).join(' | ')).toContain('Has Biscuit been fed?');
  });

  it('lets only one of several phones pressing at the same moment record the dose', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const kim = await t.addMember({ name: 'Kim', role: 'adult' });
    const pet = await addPet(t);
    const med = await newMed(pet.id, { name: 'Metacam', times: ['08:00'], stock: 10 });
    const cookies = [t.cookie, sam.cookie, kim.cookie, t.cookie, sam.cookie, kim.cookie];
    const results = await Promise.all(cookies.map((c) => give(c, med.id, { time: '08:00' })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
    const after = (await profile(t, pet.id)).medications[0];
    expect(after.stock).toBe(9);
    expect(after.recentDoses.filter((d) => d.status === 'given')).toHaveLength(1);

    // As-needed with "1 in 24 hours": the same.
    const once = await newMed(pet.id, { name: 'Sedative', schedule: 'as-needed', maxDoses: 1, maxDosesHours: 24 });
    const burst = await Promise.all(cookies.map((c) => give(c, once.id, { override: true })));
    expect(burst.filter((r) => r.status === 200)).toHaveLength(1);
    expect((t.app.db.prepare(`SELECT COUNT(*) AS n FROM pets_doses WHERE med_id = ? AND status = 'given'`).get(once.id) as { n: number }).n).toBe(1);
  });

  it('lets a grown-up record a dose given earlier, checked against the doses around it', async () => {
    const pet = await addPet(t);
    const med = await newMed(pet.id, { name: 'Calming', schedule: 'as-needed', minHoursBetween: 8 });
    expect((await give(t.cookie, med.id, { date: plusDays(-1) })).status).toBe(400); // when, exactly?
    expect((await give(t.cookie, med.id, { givenAt: at('22:00', plusDays(-1)) })).status).toBe(200);
    // 04:00 today is only six hours after that.
    const close = await give(t.cookie, med.id, { givenAt: at('04:00') });
    expect(close.status).toBe(400);
    expect((await give(t.cookie, med.id, { givenAt: at('11:00') })).status).toBe(400); // not yet
    expect((await give(t.cookie, med.id, { givenAt: at('07:00') })).status).toBe(200);
    // A dose slipped in before an existing one must keep the gap to it as well.
    expect((await give(t.cookie, med.id, { givenAt: at('17:00', plusDays(-1)) })).status).toBe(400);
    const p = (await profile(t, pet.id)).medications[0];
    expect(p.recentDoses.map((d) => [d.givenAt, d.recordedAt])).toEqual([
      [at('07:00'), at('10:00')],
      [at('22:00', plusDays(-1)), at('10:00')],
    ]);
  });
});

describe('pets: correcting and voiding a recorded dose', () => {
  const activity = async (cookie = t.cookie) =>
    ((await as<{ entries: { module: string; action: string; summary: string; changes: unknown[] }[] }>(t, cookie, 'GET', '/api/activity?limit=100')).body.entries ?? []).filter((e) => e.module === 'pets');

  it('keeps the original visible as voided or corrected, with who, when and why', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const pet = await addPet(t);
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', unit: 'ml', doseQuantity: 1, maxPerDose: 2, times: ['08:00'], stock: 5 })).body;
    const first = (await as<PetMedication>(t, sam.cookie, 'POST', `/api/pets/medications/${med.id}/given`, { time: '08:00', note: 'In cheese' })).body.recentDoses[0];

    // Correct: Sam actually gave 1.5 ml at 08:10.
    const fixed = await t.api<PetMedication>('POST', `/api/pets/doses/${first.id}/correct`, { reason: 'Gave a bit more', quantity: 1.5, givenAt: at('08:10') });
    expect(fixed.status).toBe(200);
    const original = fixed.body.recentDoses.find((d) => d.id === first.id)!;
    const replacement = fixed.body.recentDoses.find((d) => d.id !== first.id)!;
    expect(original).toMatchObject({ id: first.id, status: 'corrected', quantity: 1, correction: { by: t.admin.id, reason: 'Gave a bit more', replacedBy: replacement.id } });
    expect(replacement).toMatchObject({ status: 'given', corrects: first.id, quantity: 1.5, givenAt: at('08:10'), givenBy: sam.member.id, time: '08:00', note: 'In cheese' });
    expect(fixed.body.stock).toBe(4); // still one dose out of the box
    // A correction keeps to the limits too, and the original cannot be changed twice.
    expect((await t.api('POST', `/api/pets/doses/${replacement.id}/correct`, { reason: 'x', quantity: 5 })).status).toBe(400);
    expect((await t.api('POST', `/api/pets/doses/${first.id}/void`, { reason: 'again' })).status).toBe(409);
    expect((await t.api('POST', `/api/pets/doses/${replacement.id}/correct`, { reason: '' })).status).toBe(400);
    // The slot is still taken by the correction.
    expect((await t.api('POST', `/api/pets/medications/${med.id}/given`, { time: '08:00' })).status).toBe(409);

    // Void: it was never given after all. The tablet goes back, the slot opens, and the record stays.
    const voided = await t.api<PetMedication>('POST', `/api/pets/doses/${replacement.id}/void`, { reason: 'Spat it out' });
    expect(voided.body.stock).toBe(5);
    expect(voided.body.recentDoses.find((d) => d.id === replacement.id)).toMatchObject({ status: 'voided', correction: { reason: 'Spat it out' } });
    expect((await profile(t, pet.id)).dosesToday[0].state).not.toBe('given');
    expect((await t.api('POST', `/api/pets/medications/${med.id}/given`, { time: '08:00' })).status).toBe(200);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM pets_doses').get()).toEqual({ n: 3 });

    // The activity log has a line for each, with the medicine's name but never the note or the reason.
    const lines = await activity();
    const text = JSON.stringify(lines);
    expect(lines.map((l) => l.action)).toEqual(expect.arrayContaining(['completed', 'corrected', 'voided']));
    expect(text).toContain('Metacam');
    expect(text).not.toMatch(/cheese|Spat it out|bit more/i);
  });

  it('is for grown-ups only, and the wall display never sees the reason', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const pet = await addPet(t, { childrenCan: { medicate: true } });
    const display = await displayCookie(t);
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Pill', times: ['08:00'] })).body;
    const dose = (await as<PetMedication>(t, mia.cookie, 'POST', `/api/pets/medications/${med.id}/given`, {})).body.recentDoses[0];
    for (const cookie of [mia.cookie, display]) {
      expect((await as(t, cookie, 'POST', `/api/pets/doses/${dose.id}/void`, { reason: 'x' })).status).toBe(403);
      expect((await as(t, cookie, 'POST', `/api/pets/doses/${dose.id}/correct`, { reason: 'x' })).status).toBe(403);
    }
    const signedOut = await t.app.inject({ method: 'POST', url: `/api/pets/doses/${dose.id}/void`, payload: { reason: 'x' } });
    expect(signedOut.statusCode).toBe(401);
    // Mia can take back her own tick (it stays on the log).
    expect((await as(t, mia.cookie, 'DELETE', `/api/pets/doses/${dose.id}`)).status).toBe(200);
    await t.api('POST', `/api/pets/medications/${med.id}/given`, { note: 'Hidden in ham' });
    const latest = (await profile(t, pet.id)).medications[0].recentDoses[0];
    await t.api('POST', `/api/pets/doses/${latest.id}/void`, { reason: 'Vomited' });
    const wall = JSON.stringify(await profile(t, pet.id, display));
    expect(wall).not.toMatch(/Vomited|Hidden in ham|Taken back/);
  });
});

describe('pets: medicine permission is per child', () => {
  it('lets only the children a grown-up has named record medicine', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const tom = await t.addMember({ name: 'Tom', role: 'child' });
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const pet = await addPet(t);
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Pill', schedule: 'as-needed' })).body;
    expect((await t.api('PATCH', `/api/pets/${pet.id}`, { childrenCan: { medicate: true, medicateIds: [sam.member.id] } })).status).toBe(400);
    const updated = await t.api<Pet>('PATCH', `/api/pets/${pet.id}`, { childrenCan: { medicate: true, medicateIds: [mia.member.id] } });
    expect(updated.body.childrenCan).toMatchObject({ medicate: true, medicateIds: [mia.member.id] });
    expect((await as(t, tom.cookie, 'POST', `/api/pets/medications/${med.id}/given`, {})).status).toBe(403);
    expect((await as(t, mia.cookie, 'POST', `/api/pets/medications/${med.id}/given`, {})).status).toBe(200);
    // A child who joins later is not included until a grown-up says so.
    const zoe = await t.addMember({ name: 'Zoe', role: 'child' });
    setClock(t, at('12:00'));
    expect((await as(t, zoe.cookie, 'POST', `/api/pets/medications/${med.id}/given`, {})).status).toBe(403);
    // Switching it off clears the list.
    expect((await t.api<Pet>('PATCH', `/api/pets/${pet.id}`, { childrenCan: { medicate: false } })).body.childrenCan.medicateIds).toEqual([]);
    expect((await as(t, mia.cookie, 'POST', `/api/pets/medications/${med.id}/given`, {})).status).toBe(403);
  });

  it('on a wall display, offers a dose only to the grown-ups and the children named for that pet', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child', pin: '5172' });
    const tom = await t.addMember({ name: 'Tom', role: 'child', pin: '6283' });
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const pet = await addPet(t, { childrenCan: { medicate: true, medicateIds: [mia.member.id] } });
    await t.api('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', times: ['08:00'] });
    const display = await displayCookie(t);
    const [dose] = (await as<PetsToday>(t, display, 'GET', '/api/pets/today')).body.doses;
    expect([...dose.giverIds!].sort()).toEqual([t.admin.id, sam.member.id, mia.member.id].sort());
    expect(dose.giverIds).not.toContain(tom.member.id);
    // Phones are told nothing of it (they never ask who is giving it).
    expect((await t.api<PetsToday>('GET', '/api/pets/today')).body.doses[0].giverIds).toBeUndefined();
    // And the list matches what the server allows: Tom's PIN does not get the dose recorded.
    const tomToken = await t.stepUp(display, tom.member.id, '6283');
    const refused = await t.app.inject({ method: 'POST', url: `/api/pets/medications/${dose.medicationId}/given`, headers: { cookie: display, ...tomToken }, payload: { time: '08:00' } });
    expect(refused.statusCode).toBe(403);
  });
});

describe('pets: recently deleted', () => {
  type Item = { id: string; recordType: string; title: string };
  const trash = async (cookie = t.cookie) => (await as<Item[]>(t, cookie, 'GET', '/api/trash')).body;
  const putBack = (id: string, cookie = t.cookie) => as(t, cookie, 'POST', `/api/trash/${id}/restore`);

  it('puts a whole pet back — medicine log, visits, insurance — without a second calendar event or a second cost', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const pet = await addPet(t, { childrenCan: { medicate: true } });
    await t.api('POST', `/api/pets/${pet.id}/meals`, { name: 'Breakfast', time: '07:30' });
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', times: ['08:00'] })).body;
    await as(t, mia.cookie, 'POST', `/api/pets/medications/${med.id}/given`, {});
    const visit = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(5), time: '09:00', reason: 'Booster' })).body;
    await t.api('POST', `/api/pets/appointments/${visit.id}/calendar`);
    await t.api('POST', `/api/pets/${pet.id}/insurance`, { provider: 'Petplan', price: 20, pricePeriod: 'month' });
    const costs = () => t.app.registry.allCosts().filter((c) => c.module === 'pets');
    expect(costs()).toHaveLength(1);
    const events = () => (t.app.db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get() as { n: number }).n;
    expect(events()).toBe(1);

    expect((await t.api('DELETE', `/api/pets/${pet.id}`)).status).toBe(200);
    expect(costs()).toHaveLength(0);
    expect(events()).toBe(0);
    // Only grown-ups see it, and only they can put it back.
    expect((await trash(mia.cookie)).filter((i) => i.recordType.startsWith('pets.'))).toEqual([]);
    const item = (await trash()).find((i) => i.recordType === 'pets.pet')!;
    expect(item.title).toContain('Biscuit');
    expect((await putBack(item.id, mia.cookie)).status).toBe(404);
    expect((await putBack(item.id)).status).toBe(200);

    const p = await profile(t, pet.id);
    expect(p.meals).toHaveLength(1);
    expect(p.medications[0].recentDoses[0]).toMatchObject({ givenBy: mia.member.id, status: 'given' });
    expect(p.appointments[0]).toMatchObject({ id: visit.id, eventId: null }); // "Add to calendar" again if wanted
    expect(p.pet.childrenCan.medicateIds).toEqual([mia.member.id]);
    expect(costs()).toHaveLength(1);
    expect(events()).toBe(0);
    expect((await putBack(item.id)).status).toBe(404);
  });

  it('puts back a medicine, a vet visit or a policy on its own, once', async () => {
    const pet = await addPet(t);
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', times: ['08:00'] })).body;
    await t.api('POST', `/api/pets/medications/${med.id}/given`, {});
    const visit = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(5), notes: 'Lump on leg' })).body;
    const policy = (await t.api<PetInsurance>('POST', `/api/pets/${pet.id}/insurance`, { provider: 'Petplan', price: 20 })).body;
    await t.api('DELETE', `/api/pets/medications/${med.id}`);
    await t.api('DELETE', `/api/pets/appointments/${visit.id}`);
    await t.api('DELETE', `/api/pets/insurance/${policy.id}`);
    const items = await trash();
    expect(items.map((i) => i.recordType).sort()).toEqual(['pets.appointment', 'pets.insurance', 'pets.medication']);
    expect(JSON.stringify(items)).not.toContain('Lump');
    for (const i of items) expect((await putBack(i.id)).status).toBe(200);
    const p = await profile(t, pet.id);
    expect(p.medications[0].recentDoses).toHaveLength(1);
    expect(p.appointments[0].notes).toBe('Lump on leg');
    expect(p.insurance).toHaveLength(1);
    expect(t.app.registry.allCosts().filter((c) => c.module === 'pets')).toHaveLength(1);

    // A medicine whose pet has gone waits for the pet.
    await t.api('DELETE', `/api/pets/medications/${med.id}`);
    await t.api('DELETE', `/api/pets/${pet.id}`);
    const medItem = (await trash()).find((i) => i.recordType === 'pets.medication')!;
    expect((await putBack(medItem.id)).status).toBe(409);
  });
});

describe('pets: search and the activity log', () => {
  it('finds pets, visits and (for grown-ups) medicines, never notes', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    const pet = await addPet(t, { breed: 'Spaniel' });
    await t.api('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', times: ['08:00'] });
    await t.api('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(3), reason: 'Booster', vet: 'Riverside', notes: 'Secret lump' });
    type Hit = { type: string; title: string; subtitle: string | null; url: string };
    const search = async (cookie: string, q: string) => (await as<{ hits: Hit[] }>(t, cookie, 'GET', `/api/search?q=${encodeURIComponent(q)}`)).body.hits.filter((h) => h.url.startsWith('/pets'));

    expect((await search(t.cookie, 'spaniel')).map((h) => h.title)).toEqual(['Biscuit']);
    expect((await search(t.cookie, 'metacam')).map((h) => [h.type, h.subtitle])).toEqual([['medication', "Biscuit's medicine"]]);
    expect(await search(mia.cookie, 'metacam')).toEqual([]);
    expect((await search(mia.cookie, 'booster')).map((h) => h.title)).toEqual(['Biscuit at the vet']);
    expect(await search(t.cookie, 'lump')).toEqual([]);
    expect((await as(t, display, 'GET', '/api/search?q=biscuit')).status).toBe(403);
  });

  it('logs doses with the medicine name for the family, and keeps medicine changes and notes from children', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const pet = await addPet(t);
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', dose: '1 tablet', times: ['08:00'], instructions: 'For arthritis' })).body;
    await t.api('POST', `/api/pets/medications/${med.id}/given`, { note: 'Limping today' });
    await t.api('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(3), reason: 'Lameness', notes: 'X-ray needed', cost: 300 });
    const read = async (cookie: string) => ((await as<{ entries: { module: string; summary: string; changes: unknown[] }[] }>(t, cookie, 'GET', '/api/activity?limit=100')).body.entries ?? []).filter((e) => e.module === 'pets');
    const adult = await read(t.cookie);
    expect(adult.map((e) => e.summary)).toEqual(expect.arrayContaining(['Alex gave Biscuit Metacam', "Alex added Metacam to Biscuit's medicines"]));
    const child = await read(mia.cookie);
    expect(child.map((e) => e.summary)).toContain('Alex gave Biscuit Metacam');
    expect(child.map((e) => e.summary)).not.toContain("Alex added Metacam to Biscuit's medicines");
    // What the log says, not its ids or timestamps (a time ending .300Z is not the vet bill).
    const all = JSON.stringify(adult.map((e) => [e.summary, e.changes]));
    expect(withoutIdsOrTimes(all)).not.toMatch(/Limping|arthritis|X-ray|Lameness|300/);
  });
});

describe('pets: vet notes stay private', () => {
  it('keeps every kind of note off the wall display; the calendar event has the visit notes only', async () => {
    const display = await displayCookie(t);
    const pet = await addPet(t, { notes: 'Bites the postman' });
    const visit = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: TODAY, time: '15:00', reason: 'Check-up', notes: 'Suspected tumour' })).body;
    await t.api('PATCH', `/api/pets/appointments/${visit.id}`, { outcome: 'Biopsy booked' });
    const eventId = (await t.api<PetAppointment>('POST', `/api/pets/appointments/${visit.id}/calendar`)).body.eventId!;
    const event = (await t.api<{ description: string; title: string }>('GET', `/api/events/${eventId}`)).body;
    expect(event.description).toBe('Suspected tumour');
    expect(JSON.stringify(event)).not.toMatch(/Biopsy|postman/);
    for (const url of [
      '/api/pets/today',
      `/api/pets/${pet.id}`,
      '/api/pets/appointments',
      `/api/agenda?from=${TODAY}&to=${plusDays(7)}`,
      '/api/pets',
      `/api/events?from=${TODAY}&to=${plusDays(7)}`,
      `/api/events/${eventId}`,
    ]) {
      const res = await as(t, display, 'GET', url);
      expect(res.status, url).toBe(200);
      expect(JSON.stringify(res.body), url).not.toMatch(/tumour|Biopsy|postman/);
    }
  });

  it('puts the visit notes on its calendar event and keeps them in step when the visit changes', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const pet = await addPet(t);
    const visit = (await t.api<PetAppointment>('POST', `/api/pets/${pet.id}/appointments`, { date: plusDays(3), reason: 'Jabs', notes: 'Bring the vaccination card' })).body;
    const eventId = (await t.api<PetAppointment>('POST', `/api/pets/appointments/${visit.id}/calendar`)).body.eventId!;
    const description = async (cookie = t.cookie) => (await as<{ description: string }>(t, cookie, 'GET', `/api/events/${eventId}`)).body.description;
    expect(await description()).toBe('Bring the vaccination card');

    // Only the notes changed: the event follows.
    expect((await t.api('PATCH', `/api/pets/appointments/${visit.id}`, { notes: 'Bring the card and a muzzle' })).status).toBe(200);
    expect(await description()).toBe('Bring the card and a muzzle');
    // The family sees them on the calendar, as they do on the visit.
    expect(await description(mia.cookie)).toBe('Bring the card and a muzzle');
    // Cleared on the visit, cleared on the event.
    await t.api('PATCH', `/api/pets/appointments/${visit.id}`, { notes: '' });
    expect(await description()).toBe('');
  });
});

describe('pets: a dose from the wall display', () => {
  it('needs the PIN of whoever gives it, and then follows their own rights and the same limits', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const mia = await t.addMember({ name: 'Mia', role: 'child', pin: '2468' });
    const tom = await t.addMember({ name: 'Tom', role: 'child', pin: '1357' });
    const pet = await addPet(t);
    await t.api('PATCH', `/api/pets/${pet.id}`, { childrenCan: { medicate: true, medicateIds: [mia.member.id] } });
    const display = await displayCookie(t);
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', times: ['08:00', '20:00'] })).body;
    const url = `/api/pets/medications/${med.id}/given`;
    const post = async (headers: Record<string, string>, body: Record<string, unknown>) => {
      const res = await t.app.inject({ method: 'POST', url, headers: { cookie: display, ...headers }, payload: body });
      return { status: res.statusCode, body: res.json() };
    };
    // The display offers the dose, but without a PIN nothing happens.
    expect((await profile(t, pet.id, display)).dosesToday[0].canMark).toBe(true);
    const bare = await post({}, { time: '08:00' });
    expect(bare.status).toBe(403);
    expect(bare.body.error).toBe('step_up_required');
    // Nor does the wall learn whether a medicine exists before someone has said who they are.
    const ghost = await t.app.inject({ method: 'POST', url: '/api/pets/medications/no-such-med/given', headers: { cookie: display }, payload: {} });
    expect([ghost.statusCode, ghost.json().error]).toEqual([403, 'step_up_required']);
    // Tom has not been allowed; Mia has.
    expect((await post(await t.stepUp(display, tom.member.id, '1357'), { time: '08:00' })).status).toBe(403);
    const byMia = await post(await t.stepUp(display, mia.member.id, '2468'), { time: '08:00' });
    expect(byMia.status).toBe(200);
    expect((byMia.body as PetMedication).recentDoses[0]).toMatchObject({ givenBy: mia.member.id, time: '08:00' });
    // The token is used up, and the slot is taken for Sam too.
    const again = await post(await t.stepUp(display, sam.member.id), { time: '08:00' });
    expect(again.status).toBe(409);
    expect(again.body.message).toContain('Given by Mia at 10:00');
    const lines = (await t.api<{ entries: { module: string; summary: string }[] }>('GET', '/api/activity?limit=50')).body.entries.filter((e) => e.module === 'pets');
    expect(lines.map((l) => l.summary)).toContain('Mia gave Biscuit Metacam on the wall display');
  });
});

describe('pets: taking things back', () => {
  const give = (cookie: string, medId: string, body: Record<string, unknown> = {}) => as<PetMedication>(t, cookie, 'POST', `/api/pets/medications/${medId}/given`, body);
  const undo = (cookie: string, doseId: string) => as<{ message?: string }>(t, cookie, 'DELETE', `/api/pets/doses/${doseId}`);
  const latest = (res: { body: PetMedication }) => res.body.recentDoses.find((d) => d.status === 'given')!;

  async function home() {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const pet = await addPet(t, { childrenCan: { medicate: true } });
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Pill', times: ['08:00'], stock: 10, startDate: plusDays(-5) })).body;
    return { mia, pet, med };
  }

  it('lets a child undo their own tick while they may still record that medicine', async () => {
    const { mia, pet, med } = await home();
    const mine = latest(await give(mia.cookie, med.id));
    expect(mine.canTakeBack).toBe(true);
    await t.api('PATCH', `/api/pets/${pet.id}`, { childrenCan: { medicate: false } });
    expect((await profile(t, pet.id, mia.cookie)).medications[0]!.recentDoses[0]!.canTakeBack).toBe(false);
    expect((await undo(mia.cookie, mine.id)).status).toBe(403);
    await t.api('PATCH', `/api/pets/${pet.id}`, { childrenCan: { medicate: true, medicateIds: [mia.member.id] } });
    expect((await undo(mia.cookie, mine.id)).status).toBe(200);
  });

  it('leaves to a grown-up an old dose, one a grown-up recorded, and one a grown-up corrected', async () => {
    const { mia, pet, med } = await home();
    const forMia = latest(await give(t.cookie, med.id, { memberId: mia.member.id }));
    expect((await undo(mia.cookie, forMia.id)).status).toBe(403);
    expect((await profile(t, pet.id, mia.cookie)).dosesToday[0]).toMatchObject({ state: 'given', canMark: false });
    await t.api('DELETE', `/api/pets/doses/${forMia.id}`);

    const own = latest(await give(mia.cookie, med.id));
    const fixed = await t.api<PetMedication>('POST', `/api/pets/doses/${own.id}/correct`, { reason: 'It was a bit later', givenAt: at('09:00') });
    expect((await undo(mia.cookie, latest(fixed).id)).status).toBe(403);
    await t.api('DELETE', `/api/pets/doses/${latest(fixed).id}`);

    const today = latest(await give(mia.cookie, med.id));
    setClock(t, at('10:00', plusDays(2)));
    expect((await undo(mia.cookie, today.id)).status).toBe(403);
    expect((await t.api('DELETE', `/api/pets/doses/${today.id}`)).status).toBe(200);
  });

  it('leaves a walk from before yesterday to a grown-up', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    const pet = await addPet(t);
    const mine = (await as<PetWalkDue>(t, mia.cookie, 'POST', `/api/pets/${pet.id}/walks`, { slotId: 'morning' })).body.walk!;
    const wall = (await as<PetWalkDue>(t, display, 'POST', `/api/pets/${pet.id}/walks`, { slotId: 'lunch' })).body.walk!;
    setClock(t, at('10:00', plusDays(2)));
    expect((await as(t, mia.cookie, 'PATCH', `/api/pets/walks/${mine.id}`, { note: 'Changed' })).status).toBe(403);
    expect((await as(t, mia.cookie, 'DELETE', `/api/pets/walks/${mine.id}`)).status).toBe(403);
    expect((await as(t, display, 'DELETE', `/api/pets/walks/${wall.id}`)).status).toBe(403);
    expect((await as<PetWalkWeek>(t, mia.cookie, 'GET', `/api/pets/walks/week?start=${TODAY}`)).body.days[0]!.walks.map((w) => w.canMark)).toEqual([false, false]);
    expect((await t.api('PATCH', `/api/pets/walks/${mine.id}`, { note: 'Long way round' })).status).toBe(200);
    expect((await t.api('DELETE', `/api/pets/walks/${wall.id}`)).status).toBe(200);
  });
});

describe('pets: extra walks and swaps', () => {
  it('counts one extra walk for a double press, and stops a child or the display at ten a day', async () => {
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const display = await displayCookie(t);
    const pet = await addPet(t);
    const extra = (cookie: string, body: Record<string, unknown> = {}) => as<PetWalkDue>(t, cookie, 'POST', `/api/pets/${pet.id}/walks`, body);
    const count = () => (t.app.db.prepare('SELECT COUNT(*) AS n FROM pets_walks').get() as { n: number }).n;

    const first = await extra(mia.cookie, { minutes: 10 });
    const again = await extra(mia.cookie, { minutes: 10 });
    expect(again.body.walk!.id).toBe(first.body.walk!.id);
    expect(count()).toBe(1);
    for (let i = 1; i < 10; i++) expect((await extra(mia.cookie, { note: `Round ${i}` })).status).toBe(200);
    expect((await extra(mia.cookie, { note: 'One more' })).status).toBe(409);
    expect((await extra(display, {})).status).toBe(409);
    expect(count()).toBe(10);
    expect((await extra(t.cookie, { note: 'A grown-up can' })).status).toBe(200);
  });

  it('lets a child hand a walk they took on back to the usual walker only', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const tom = await t.addMember({ name: 'Tom', role: 'child' });
    const pet = await addPet(t);
    await t.api('PUT', `/api/pets/${pet.id}/walks/rota`, { entries: [{ weekday: 1, slotId: 'evening', memberId: sam.member.id }] });
    const swap = (cookie: string, memberId: string, slotId = 'evening') => as<PetWalkDue>(t, cookie, 'POST', `/api/pets/${pet.id}/walks/swap`, { date: TODAY, slotId, memberId });

    for (const slotId of ['evening', 'lunch']) {
      expect((await swap(mia.cookie, mia.member.id, slotId)).status).toBe(200);
      expect((await swap(mia.cookie, tom.member.id, slotId)).status).toBe(403);
      // Pressing "me" again changes nothing.
      expect((await swap(mia.cookie, mia.member.id, slotId)).status).toBe(200);
      expect((await swap(mia.cookie, tom.member.id, slotId)).status).toBe(403);
    }
    // Handing it back to the usual walker is fine.
    expect((await swap(mia.cookie, sam.member.id)).body).toMatchObject({ walkerId: sam.member.id, swapped: false });
    // One a grown-up gave them is theirs to pass on.
    expect((await swap(t.cookie, mia.member.id)).status).toBe(200);
    expect((await swap(mia.cookie, mia.member.id)).status).toBe(200);
    expect((await swap(mia.cookie, tom.member.id)).body).toMatchObject({ walkerId: tom.member.id });
  });
});

describe('pets: a course that has ended', () => {
  it('keeps a missed last treatment current until it is given', async () => {
    const pet = await addPet(t);
    const med = (await t.api<PetMedication>('POST', `/api/pets/${pet.id}/medications`, { name: 'Wormer', schedule: 'every-n-days', intervalDays: 14, startDate: plusDays(-14), endDate: TODAY })).body;
    await t.api('POST', `/api/pets/medications/${med.id}/given`, { date: plusDays(-14) });
    setClock(t, at('10:00', plusDays(3)));
    const before = await profile(t, pet.id);
    expect(before.medications[0]).toMatchObject({ status: 'active', nextDue: TODAY });
    expect(before.dosesToday).toMatchObject([{ state: 'overdue', date: TODAY }]);

    await t.api('POST', `/api/pets/medications/${med.id}/given`);
    expect((await profile(t, pet.id)).medications[0]).toMatchObject({ status: 'finished', nextDue: null });
  });
});

describe('pets: a regular cost', () => {
  it('shows the next payment from today, and keeps the date typed in', async () => {
    const pet = await addPet(t);
    const add = (label: string, frequency: string, nextDue: string) => t.api('POST', `/api/pets/${pet.id}/costs`, { label, amount: 12, frequency, nextDue });
    await add('Insurance', 'monthly', '2026-09-30');
    await add('Groomer', 'weekly', '2026-12-01');
    await add('Deposit', 'one-off', '2026-11-02');
    await add('Plan', 'yearly', '2027-03-05');
    const costs = (await profile(t, pet.id)).costs;
    expect(Object.fromEntries(costs.map((c) => [c.label, [c.nextDue, c.nextPayment]]))).toEqual({
      Insurance: ['2026-09-30', '2026-12-30'],
      Groomer: ['2026-12-01', '2026-12-08'],
      Deposit: ['2026-11-02', '2026-11-02'],
      Plan: ['2027-03-05', '2027-03-05'],
    });
  });
});
