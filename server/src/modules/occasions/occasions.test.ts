import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgendaItem,
  CalendarEvent,
  BucketListItem,
  CostItem,
  DateIdea,
  DeletedItem,
  FormerMemberArchive,
  DateNightPlan,
  EventOccurrence,
  GiftIdea,
  Member,
  NearbyEvent,
  OccasionGiftsView,
  OccasionPerson,
  OccasionSearchResult,
  OccasionView,
  Wishlist,
  WishlistItem,
} from '@homewick/shared';
import { runMigrations } from '../../core/db.js';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { dateInYear, daysBetween, easterSunday, isRealDate, nextYearly, nthWeekday, tidyReminders, yearsOn } from './dates.js';
import { findFreeSlots, rankIdeas, suggestIdeas } from './datenights.js';
import { tidyLink } from './gifts.js';
import { tidyOccasions } from './index.js';
import { migrations, occasionsState } from './state.js';

/* ──────────────────────────────── Test plumbing ─────────────────────────────── */

// Monday 7 December 2026, 10:00 in London (GMT). Christmas is 18 days away.
const NOW = '2026-12-07T10:00:00.000Z';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
interface Person {
  member: Member;
  cookie: string;
}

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

/** Add a member and sign them in (the helpers give grown-ups the test PIN). */
async function join(t: TestApp, input: { name: string; role?: 'admin' | 'adult' | 'child'; birthday?: string }): Promise<Person> {
  return t.addMember(input);
}

async function displayCookie(t: TestApp): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

const setClock = (t: TestApp, iso: string) => {
  occasionsState(t.app).now = () => new Date(iso);
};

type Sent = { kind: string; title: string; body: string; url: string; memberIds?: string[]; dedupeKey?: string };
function stubNotify(t: TestApp) {
  const send = vi.fn(async (_input: Sent) => undefined);
  t.app.services.notify = { send: send as never };
  return send;
}

const member = (id: string) => ({ type: 'member' as const, id });
const person = (id: string) => ({ type: 'person' as const, id });

/** Alex (admin), Jo (adult), Sam and Kit (children), and Gran, who is not in the household. */
async function family(t: TestApp) {
  const alex: Person = { member: t.admin, cookie: t.cookie };
  const jo = await join(t, { name: 'Jo', role: 'adult', birthday: '1985-12-15' });
  const sam = await join(t, { name: 'Sam', role: 'child', birthday: '2018-03-14' });
  const kit = await join(t, { name: 'Kit', role: 'child' });
  const gran = (await t.api<OccasionPerson>('POST', '/api/occasions/people', { name: 'Gran', relationship: 'Grandma', birthday: '1950-12-20' })).body;
  return { alex, jo, sam, kit, gran };
}

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  setClock(t, NOW);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

/* ───────────────────────────────── Date maths ───────────────────────────────── */

describe('date maths', () => {
  it('knows a real date from a made-up one', () => {
    expect(isRealDate('2026-12-07')).toBe(true);
    expect(isRealDate('2024-02-29')).toBe(true);
    expect(isRealDate('2026-02-29')).toBe(false);
    expect(isRealDate('2026-13-01')).toBe(false);
    expect(isRealDate('7 December')).toBe(false);
    expect(isRealDate(20261207)).toBe(false);
  });

  it('counts days across month and year ends', () => {
    expect(daysBetween('2026-12-07', '2026-12-25')).toBe(18);
    expect(daysBetween('2026-12-25', '2027-01-01')).toBe(7);
    expect(daysBetween('2026-12-07', '2026-12-01')).toBe(-6);
  });

  it('works out Easter, Mothering Sunday and Father’s Day', () => {
    expect(easterSunday(2026)).toBe('2026-04-05');
    expect(easterSunday(2027)).toBe('2027-03-28');
    expect(easterSunday(2038)).toBe('2038-04-25');
    expect(dateInYear('mothers-day-uk', '2000-01-01', 2026)).toBe('2026-03-15');
    expect(dateInYear('mothers-day-uk', '2000-01-01', 2027)).toBe('2027-03-07');
    expect(dateInYear('fathers-day', '2000-01-01', 2026)).toBe('2026-06-21');
    expect(dateInYear('fathers-day', '2000-01-01', 2027)).toBe('2027-06-20');
    expect(nthWeekday(2026, 6, 0, 1)).toBe('2026-06-07');
  });

  it('finds the next time a yearly date comes round, today included', () => {
    expect(nextYearly('fixed', '2000-12-25', '2026-12-07')).toBe('2026-12-25');
    expect(nextYearly('fixed', '2000-12-25', '2026-12-25')).toBe('2026-12-25');
    expect(nextYearly('fixed', '2000-12-25', '2026-12-26')).toBe('2027-12-25');
    expect(nextYearly('mothers-day-uk', '2000-01-01', '2026-12-07')).toBe('2027-03-07');
    // 29 February is kept on the 28th outside leap years.
    expect(nextYearly('fixed', '2020-02-29', '2026-12-07')).toBe('2027-02-28');
    expect(nextYearly('fixed', '2020-02-29', '2027-03-01')).toBe('2028-02-29');
    // Something that has not started yet first happens on its own date.
    expect(nextYearly('fixed', '2027-06-12', '2026-12-07', '2027-06-12')).toBe('2027-06-12');
  });

  it('counts years sensibly and tidies reminder lists', () => {
    expect(yearsOn('2014-08-02', '2026-08-02')).toBe(12);
    expect(yearsOn('1604-06-01', '2026-06-01')).toBeNull();
    expect(tidyReminders([1, 21, 7, 7, 0, 300, -1, 2.5])).toEqual([21, 7, 1, 0]);
  });

  it('only accepts web links', () => {
    expect(tidyLink('  ')).toBe('');
    expect(tidyLink('https://shop.example/lego')).toBe('https://shop.example/lego');
    expect(tidyLink('shop.example/lego')).toBe('https://shop.example/lego');
    expect(() => tidyLink('javascript:alert(1)')).toThrow();
    expect(() => tidyLink('not a link')).toThrow();
  });
});

/* ────────────────────────────────── Occasions ───────────────────────────────── */

describe('occasions', () => {
  it('has Christmas built in and a birthday for everyone with a date of birth, soonest first', async () => {
    const { jo, sam, gran } = await family(t);
    const list = (await t.api<OccasionView[]>('GET', '/api/occasions')).body;
    expect(list.map((o) => [o.id, o.title, o.nextDate, o.daysUntil, o.yearsLabel])).toEqual([
      [`birthday-m-${jo.member.id}`, "Jo's birthday", '2026-12-15', 8, 'Turning 41'],
      [`birthday-p-${gran.id}`, "Gran's birthday", '2026-12-20', 13, 'Turning 76'],
      ['christmas', 'Christmas', '2026-12-25', 18, null],
      [`birthday-m-${sam.member.id}`, "Sam's birthday", '2027-03-14', 97, 'Turning 9'],
    ]);
    const christmas = list.find((o) => o.id === 'christmas')!;
    expect(christmas).toMatchObject({ kind: 'christmas', icon: '🎄', builtIn: true, repeat: 'yearly', remindDaysBefore: [42, 21, 7, 1] });
    expect(list[0]).toMatchObject({ kind: 'birthday', builtIn: true, memberIds: [jo.member.id], remindDaysBefore: [21, 7, 1, 0], years: 41 });
    expect(list[1]).toMatchObject({ personIds: [gran.id], memberIds: [] });
  });

  it('follows the members: a new birthday appears, a removed one goes, and today counts as today', async () => {
    const { kit, jo } = await family(t);
    await t.api('PATCH', `/api/members/${kit.member.id}`, { birthday: '2020-12-07' });
    await t.api('PATCH', `/api/members/${jo.member.id}`, { birthday: null });
    const list = (await t.api<OccasionView[]>('GET', '/api/occasions')).body;
    expect(list[0]).toMatchObject({ id: `birthday-m-${kit.member.id}`, nextDate: '2026-12-07', daysUntil: 0, yearsLabel: 'Turning 6' });
    expect(list.some((o) => o.id === `birthday-m-${jo.member.id}`)).toBe(false);
    expect((await t.api('GET', `/api/occasions/birthday-m-${jo.member.id}`)).status).toBe(404);
  });

  it('shows no age when the year is not known, and handles 29 February', async () => {
    await join(t, { name: 'Old', birthday: '1604-06-01' });
    await join(t, { name: 'Leap', birthday: '2020-02-29' });
    const nan = await t.api<OccasionPerson>('POST', '/api/occasions/people', { name: 'Nan', birthday: '2000-05-09', birthYearKnown: false });
    const list = (await t.api<OccasionView[]>('GET', '/api/occasions')).body;
    expect(list.find((o) => o.title === "Old's birthday")).toMatchObject({ yearKnown: false, years: null, yearsLabel: null, nextDate: '2027-06-01' });
    expect(list.find((o) => o.title === "Leap's birthday")).toMatchObject({ nextDate: '2027-02-28', yearsLabel: 'Turning 7' });
    expect(list.find((o) => o.id === `birthday-p-${nan.body.id}`)).toMatchObject({ yearKnown: false, yearsLabel: null, nextDate: '2027-05-09' });
  });

  it('adds anniversaries ("12 years"), moving occasions and one-offs', async () => {
    const { alex, jo } = await family(t);
    const wedding = await t.api<OccasionView>('POST', '/api/occasions', { kind: 'anniversary', title: 'Wedding anniversary', date: '2015-08-02', memberIds: [alex.member.id, jo.member.id] });
    expect(wedding.status).toBe(200);
    expect(wedding.body).toMatchObject({ kind: 'anniversary', icon: '💍', nextDate: '2027-08-02', years: 12, yearsLabel: '12 years', remindDaysBefore: [21, 7, 1, 0], builtIn: false });

    const mothers = await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Mother’s Day', dateRule: 'mothers-day-uk', icon: '💐', memberIds: [jo.member.id] });
    expect(mothers.body).toMatchObject({ nextDate: '2027-03-07', daysUntil: 90, yearKnown: false, yearsLabel: null, remindDaysBefore: [7, 1, 0] });

    const party = await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Cousin Mia’s wedding', date: '2027-06-12', repeat: 'once' });
    expect(party.body).toMatchObject({ repeat: 'once', nextDate: '2027-06-12', yearsLabel: null });

    // A one-off that has been and gone drops off the list unless asked for.
    setClock(t, '2027-06-13T10:00:00.000Z');
    const after = (await t.api<OccasionView[]>('GET', '/api/occasions')).body;
    expect(after.some((o) => o.id === party.body.id)).toBe(false);
    const withPast = (await t.api<OccasionView[]>('GET', '/api/occasions?includePast=1')).body;
    expect(withPast[withPast.length - 1]).toMatchObject({ id: party.body.id, nextDate: null, daysUntil: null });
    // …and the anniversary has moved on a year.
    setClock(t, '2027-08-03T10:00:00.000Z');
    expect((await t.api<OccasionView>('GET', `/api/occasions/${wedding.body.id}`)).body).toMatchObject({ nextDate: '2028-08-02', yearsLabel: '13 years' });
  });

  it('validates what it is given', async () => {
    const { gran } = await family(t);
    const bad = async (body: unknown) => (await t.api('POST', '/api/occasions', body)).status;
    expect(await bad({ kind: 'custom', title: 'No date' })).toBe(400);
    expect(await bad({ kind: 'custom', title: '', date: '2027-01-01' })).toBe(400);
    expect(await bad({ kind: 'custom', title: 'Bad date', date: '2027-02-30' })).toBe(400);
    expect(await bad({ kind: 'birthday', title: 'Not allowed', date: '2027-01-01' })).toBe(400);
    expect(await bad({ kind: 'anniversary', title: 'Moving', dateRule: 'easter' })).toBe(400);
    expect(await bad({ kind: 'custom', title: 'Easter once', dateRule: 'easter', repeat: 'once' })).toBe(400);
    expect(await bad({ kind: 'custom', title: 'Stranger', date: '2027-01-01', memberIds: ['nobody'] })).toBe(400);
    expect(await bad({ kind: 'custom', title: 'Reminders', date: '2027-01-01', remindDaysBefore: [400] })).toBe(400);
    expect(await bad({ kind: 'custom', title: 'For Gran', date: '2027-01-01', personIds: [gran.id] })).toBe(200);
    expect((await t.api('POST', '/api/occasions/people', { name: '' })).status).toBe(400);
    expect((await t.api('POST', '/api/occasions/people', { name: 'X', birthday: '1950-02-30' })).status).toBe(400);
  });

  it('lets the family change reminders on built-in occasions but not their dates, and hide Christmas', async () => {
    const { jo } = await family(t);
    const id = `birthday-m-${jo.member.id}`;
    expect((await t.api('PATCH', `/api/occasions/${id}`, { title: 'Party' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/occasions/${id}`, { hidden: true })).status).toBe(400);
    expect((await t.api('DELETE', `/api/occasions/${id}`)).status).toBe(400);
    expect((await t.api('DELETE', '/api/occasions/christmas')).status).toBe(400);
    const patched = await t.api<OccasionView>('PATCH', `/api/occasions/${id}`, { remindDaysBefore: [3, 14, 3], notes: 'Loves lemon cake' });
    expect(patched.body).toMatchObject({ remindDaysBefore: [14, 3], notes: 'Loves lemon cake', title: "Jo's birthday" });

    expect((await t.api<OccasionView>('PATCH', '/api/occasions/christmas', { hidden: true })).body.hidden).toBe(true);
    expect((await t.api<OccasionView[]>('GET', '/api/occasions')).body.some((o) => o.id === 'christmas')).toBe(false);
    expect((await t.api<OccasionView[]>('GET', '/api/occasions?includeHidden=1')).body.some((o) => o.id === 'christmas')).toBe(true);
    expect((await t.api<AgendaItem[]>('GET', '/api/agenda?from=2026-12-01&to=2026-12-31')).body.some((i) => i.title === 'Christmas')).toBe(false);
    await t.api('PATCH', '/api/occasions/christmas', { hidden: false });
    expect((await t.api<OccasionView[]>('GET', '/api/occasions')).body.some((o) => o.id === 'christmas')).toBe(true);
  });

  it('edits and deletes an added occasion; its presents become any-time ideas', async () => {
    const { gran } = await family(t);
    const made = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Gran’s retirement', date: '2027-02-01', repeat: 'once', personIds: [gran.id] })).body;
    const gift = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: person(gran.id), name: 'Garden bench', occasionId: made.id })).body;
    expect(gift).toMatchObject({ occasionId: made.id, year: 2027 });
    await t.api('PUT', `/api/occasions/${made.id}/budget`, { recipient: person(gran.id), amount: 60 });

    const patched = await t.api<OccasionView>('PATCH', `/api/occasions/${made.id}`, { title: 'Gran retires', date: '2027-02-05', icon: '🥂' });
    expect(patched.body).toMatchObject({ title: 'Gran retires', nextDate: '2027-02-05', icon: '🥂' });

    expect((await t.api('DELETE', `/api/occasions/${made.id}`)).body).toEqual({ ok: true });
    expect((await t.api('GET', `/api/occasions/${made.id}`)).status).toBe(404);
    expect((await t.api<GiftIdea[]>('GET', '/api/occasions/gifts?occasionId=none')).body).toMatchObject([{ id: gift.id, occasionId: null, year: null }]);
    expect((await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'occasions')).toEqual([]);
  });

  it('keeps a one-off’s budget and presents with it when it is put off to another year, or brought back', async () => {
    const { gran } = await family(t);
    const made = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Cousin’s wedding', date: '2027-11-14', repeat: 'once', personIds: [gran.id] })).body;
    const bought = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: person(gran.id), name: 'Vase', price: 40, occasionId: made.id, status: 'bought' })).body;
    const idea = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: person(gran.id), name: 'Card', occasionId: made.id })).body;
    await t.api('PUT', `/api/occasions/${made.id}/budget`, { recipient: person(gran.id), amount: 300 });

    for (const date of ['2028-03-20', '2026-12-20', '2027-11-14']) {
      expect((await t.api('PATCH', `/api/occasions/${made.id}`, { date })).status).toBe(200);
      const view = (await t.api<OccasionGiftsView>('GET', `/api/occasions/${made.id}/gifts`)).body;
      expect(view.year, date).toBe(Number(date.slice(0, 4)));
      expect(view.earlierYears, date).toEqual([]);
      expect(view.overall, date).toMatchObject({ budget: 300, spent: 40 });
      expect(view.groups.flatMap((g) => g.gifts.map((x) => x.id)).sort(), date).toEqual([bought.id, idea.id].sort());
    }
  });

  it('puts a present left under another year with its one-off’s date when it is saved', async () => {
    const { gran } = await family(t);
    const made = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Cousin’s wedding', date: '2027-03-20', repeat: 'once', personIds: [gran.id] })).body;
    const bought = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: person(gran.id), name: 'Vase', price: 40, occasionId: made.id, status: 'bought' })).body;
    // As left behind when the date was moved from the year before.
    t.app.db.prepare('UPDATE occasions_gifts SET year = 2026 WHERE id = ?').run(bought.id);
    const shown = async () => (await t.api<OccasionGiftsView>('GET', `/api/occasions/${made.id}/gifts`)).body;
    expect((await shown()).overall).toMatchObject({ spent: 0 });
    // The sheet sends nothing when nothing was changed on it.
    expect((await t.api<GiftIdea>('PATCH', `/api/occasions/gifts/${bought.id}`, {})).body.year).toBe(2027);
    expect((await shown()).overall).toMatchObject({ spent: 40 });
  });

  it('brings a one-off’s presents and budgets to the year of its date when it starts', async () => {
    const { gran } = await family(t);
    const made = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Cousin’s wedding', date: '2027-03-20', repeat: 'once' })).body;
    const vase = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: person(gran.id), name: 'Vase', price: 40, occasionId: made.id, status: 'bought' })).body;
    const rug = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: person(gran.id), name: 'Rug', price: 25, occasionId: made.id, status: 'bought' })).body;
    // As stored when the date was moved from the year before: nothing followed it. The overall budget was set
    // again afterwards. Gran's was not.
    const db = t.app.db;
    db.prepare('UPDATE occasions_gifts SET year = 2026 WHERE id IN (?, ?)').run(vase.id, rug.id);
    const budget = db.prepare('INSERT INTO occasions_budgets (occasion_id, year, recipient_type, recipient_id, amount) VALUES (?, ?, ?, ?, ?)');
    budget.run(made.id, 2026, 'overall', '', 300);
    budget.run(made.id, 2027, 'overall', '', 350);
    budget.run(made.id, 2026, 'person', gran.id, 120);
    // Christmas keeps each year's own.
    budget.run('christmas', 2025, 'overall', '', 200);
    budget.run('christmas', 2026, 'overall', '', 250);
    // So does one that used to come round every year.
    const fair = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Summer fair', date: '2027-06-05', repeat: 'once' })).body;
    for (const [year, amount] of [[2024, 20], [2025, 30]] as const) budget.run(fair.id, year, 'overall', '', amount);
    // And one with a single earlier year, whose presents have been given.
    const party = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Summer party', date: '2027-07-18', repeat: 'once' })).body;
    const mug = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: person(gran.id), name: 'Mug', price: 8, occasionId: party.id, status: 'given' })).body;
    db.prepare('UPDATE occasions_gifts SET year = 2026 WHERE id = ?').run(mug.id);
    budget.run(party.id, 2026, 'overall', '', 50);

    db.prepare("DELETE FROM _migrations WHERE id = 'occasions-008-one-off-years'").run();
    runMigrations(db, migrations);

    const view = (await t.api<OccasionGiftsView>('GET', `/api/occasions/${made.id}/gifts`)).body;
    expect(view.overall).toMatchObject({ budget: 350, spent: 65 });
    expect(view.groups.find((g) => g.recipient.id === gran.id)?.money).toMatchObject({ budget: 120, spent: 65 });
    // Nothing is thrown away: the overall budget it had before stays under its own year.
    const kept = (id: string) => db.prepare('SELECT year, amount FROM occasions_budgets WHERE occasion_id = ? ORDER BY amount').all(id);
    expect(kept(made.id)).toEqual([
      { year: 2027, amount: 120 },
      { year: 2026, amount: 300 },
      { year: 2027, amount: 350 },
    ]);
    const mugYear = () => (db.prepare('SELECT year FROM occasions_gifts WHERE id = ?').get(mug.id) as { year: number }).year;
    expect([kept(party.id), mugYear()]).toEqual([[{ year: 2026, amount: 50 }], 2026]);
    // Nor does putting it back from Recently deleted move it.
    await t.api('DELETE', `/api/occasions/gifts/${mug.id}`);
    const item = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === mug.id)!;
    expect((await t.api('POST', `/api/trash/${item.id}/restore`)).status).toBe(200);
    expect(mugYear()).toBe(2026);
    expect(kept(fair.id)).toEqual([
      { year: 2024, amount: 20 },
      { year: 2025, amount: 30 },
    ]);
    expect(db.prepare("SELECT year, amount FROM occasions_budgets WHERE occasion_id = 'christmas' ORDER BY year").all()).toEqual([
      { year: 2025, amount: 200 },
      { year: 2026, amount: 250 },
    ]);
  });

  it('puts back a one-off’s presents and budgets under the year of its date', async () => {
    const { gran } = await family(t);
    const made = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Cousin’s wedding', date: '2027-03-20', repeat: 'once' })).body;
    const vase = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: person(gran.id), name: 'Vase', price: 40, occasionId: made.id, status: 'bought' })).body;
    await t.api('PUT', `/api/occasions/${made.id}/budget`, { recipient: null, amount: 350 });
    // As they were stored when these went into Recently deleted: under the year before.
    t.app.db.prepare('UPDATE occasions_gifts SET year = 2026 WHERE id = ?').run(vase.id);
    t.app.db.prepare('UPDATE occasions_budgets SET year = 2026 WHERE occasion_id = ?').run(made.id);
    const putBack = async (recordId: string) => {
      const deleted = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === recordId)!;
      expect((await t.api('POST', `/api/trash/${deleted.id}/restore`)).status).toBe(200);
    };
    const shown = async () => (await t.api<OccasionGiftsView>('GET', `/api/occasions/${made.id}/gifts`)).body;

    await t.api('DELETE', `/api/occasions/${made.id}`);
    await putBack(made.id);
    expect((await shown()).overall).toMatchObject({ budget: 350, spent: 40 });

    t.app.db.prepare('UPDATE occasions_gifts SET year = 2026 WHERE id = ?').run(vase.id);
    await t.api('DELETE', `/api/occasions/gifts/${vase.id}`);
    await putBack(vase.id);
    expect((await shown()).overall).toMatchObject({ spent: 40 });
  });

  it('is for adults to set up; children and displays can look', async () => {
    const { sam } = await family(t);
    const display = await displayCookie(t);
    expect((await as(t, sam.cookie, 'POST', '/api/occasions', { kind: 'custom', title: 'Sports day', date: '2027-06-01' })).status).toBe(403);
    expect((await as(t, sam.cookie, 'PATCH', '/api/occasions/christmas', { notes: 'x' })).status).toBe(403);
    expect((await as(t, sam.cookie, 'POST', '/api/occasions/people', { name: 'Friend' })).status).toBe(403);
    expect((await as<OccasionView[]>(t, sam.cookie, 'GET', '/api/occasions')).body.length).toBe(4);
    const seen = await as<OccasionView[]>(t, display, 'GET', '/api/occasions');
    expect(seen.status).toBe(200);
    expect(seen.body.every((o) => o.gifts === null)).toBe(true);
    expect((await as(t, display, 'GET', '/api/occasions/people')).body).toEqual([]);
  });

  it('removes a person along with their birthday, presents and budgets', async () => {
    const { gran } = await family(t);
    const bday = `birthday-p-${gran.id}`;
    await t.api('POST', '/api/occasions/gifts', { recipient: person(gran.id), name: 'Slippers', occasionId: bday });
    await t.api('PUT', `/api/occasions/${bday}/budget`, { recipient: person(gran.id), amount: 30 });
    const renamed = await t.api<OccasionPerson>('PATCH', `/api/occasions/people/${gran.id}`, { name: 'Granny', birthday: '1950-12-21' });
    expect(renamed.body).toMatchObject({ name: 'Granny', birthday: '1950-12-21' });
    expect((await t.api<OccasionView>('GET', `/api/occasions/${bday}`)).body).toMatchObject({ title: "Granny's birthday", nextDate: '2026-12-21' });

    expect((await t.api('DELETE', `/api/occasions/people/${gran.id}`)).body).toEqual({ ok: true });
    expect((await t.api('GET', `/api/occasions/${bday}`)).status).toBe(404);
    expect((await t.api<GiftIdea[]>('GET', '/api/occasions/gifts')).body).toEqual([]);
    expect((await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'occasions')).toEqual([]);
  });
});

/* ────────────────────────── Gift ideas, tracking, budgets ───────────────────── */

describe('gift ideas and budgets', () => {
  it('tracks a present from idea to given and remembers who bought it', async () => {
    const { alex, jo, sam } = await family(t);
    const made = await as<GiftIdea>(t, jo.cookie, 'POST', '/api/occasions/gifts', {
      recipient: member(sam.member.id),
      name: 'Lego space station',
      occasionId: 'christmas',
      price: 54.999,
      shop: 'Toy shop',
      link: 'toys.example/lego',
      notes: 'The big one',
    });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({
      occasionId: 'christmas',
      year: 2026,
      status: 'idea',
      price: 55,
      link: 'https://toys.example/lego',
      buyerId: null,
      createdBy: jo.member.id,
      hideFromChildren: true, // an adult's Christmas idea starts off hidden from the children
      carriedOver: false,
    });
    // Alex marks it bought without saying who: it was Alex.
    const bought = await t.api<GiftIdea>('PATCH', `/api/occasions/gifts/${made.body.id}`, { status: 'bought' });
    expect(bought.body).toMatchObject({ status: 'bought', buyerId: alex.member.id });
    expect((await t.api<GiftIdea>('PATCH', `/api/occasions/gifts/${made.body.id}`, { status: 'wrapped' })).body).toMatchObject({ status: 'wrapped', buyerId: alex.member.id });
    expect((await t.api<GiftIdea>('PATCH', `/api/occasions/gifts/${made.body.id}`, { status: 'given', buyerId: jo.member.id })).body).toMatchObject({ status: 'given', buyerId: jo.member.id });
    expect((await t.api('PATCH', `/api/occasions/gifts/${made.body.id}`, { status: 'lost' })).status).toBe(400);
  });

  it('refuses nonsense', async () => {
    const { alex, sam, gran } = await family(t);
    const bad = async (body: Record<string, unknown>) => (await t.api('POST', '/api/occasions/gifts', { recipient: member(sam.member.id), name: 'Thing', ...body })).status;
    expect(await bad({ name: '' })).toBe(400);
    expect(await bad({ price: -1 })).toBe(400);
    expect(await bad({ occasionId: 'no-such' })).toBe(400);
    expect(await bad({ recipient: member('nobody') })).toBe(400);
    expect(await bad({ recipient: person('nobody') })).toBe(400);
    expect(await bad({ recipient: member(alex.member.id) })).toBe(400); // not for yourself
    expect(await bad({ buyerId: sam.member.id })).toBe(400); // the recipient cannot be the buyer
    expect(await bad({ buyerId: 'nobody' })).toBe(400);
    expect(await bad({ hiddenFrom: ['nobody'] })).toBe(400);
    expect(await bad({ link: 'javascript:alert(1)' })).toBe(400);
    expect(await bad({ recipient: person(gran.id) })).toBe(200);
  });

  it('adds up planned, spent and remaining per person and overall', async () => {
    const { jo, sam, kit, gran } = await family(t);
    const add = (recipient: unknown, name: string, price: number | null, status = 'idea') => t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient, name, price, status, occasionId: 'christmas' });
    await add(member(sam.member.id), 'Lego', 55, 'bought');
    await add(member(sam.member.id), 'Football', 12.5);
    await add(member(sam.member.id), 'Book token', null);
    await add(member(kit.member.id), 'Scooter', 80, 'wrapped');
    await add(person(gran.id), 'Slippers', 24.99, 'given');
    await add(member(jo.member.id), 'Watch', 150, 'bought');

    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: member(sam.member.id), amount: 60 });
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: member(kit.member.id), amount: 60 });
    const view = (await t.api<OccasionGiftsView>('PUT', '/api/occasions/christmas/budget', { recipient: member(jo.member.id), amount: 100 })).body;

    const group = (name: string) => view.groups.find((g) => g.name === name)!;
    expect(view.year).toBe(2026);
    expect(view.groups.map((g) => g.name)).toEqual(['Jo', 'Sam', 'Kit', 'Gran']); // never Alex, who is asking
    expect(group('Sam').money).toEqual({ budget: 60, planned: 67.5, spent: 55, remaining: 5, unpriced: 1 });
    expect(group('Kit').money).toEqual({ budget: 60, planned: 80, spent: 80, remaining: -20, unpriced: 0 });
    expect(group('Gran').money).toEqual({ budget: null, planned: 24.99, spent: 24.99, remaining: null, unpriced: 0 });
    expect(group('Jo').money).toEqual({ budget: 100, planned: 150, spent: 150, remaining: -50, unpriced: 0 });
    // No overall budget yet: the visible people's budgets added up.
    expect(view.overall).toEqual({ budget: 220, planned: 322.49, spent: 309.99, remaining: -89.99, unpriced: 1 });
    expect(view.overallBudget).toBeNull();

    const withOverall = (await t.api<OccasionGiftsView>('PUT', '/api/occasions/christmas/budget', { recipient: null, amount: 400 })).body;
    expect(withOverall.overall).toMatchObject({ budget: 400, remaining: 90.01 });
    expect(withOverall.overallBudget).toBe(400);
    expect(withOverall.occasion.gifts).toMatchObject({ total: 6, toBuy: 2, bought: 4, wrapped: 1, given: 1, budget: 400, spent: 309.99, excludesYou: true });

    // Removing a budget.
    const cleared = (await t.api<OccasionGiftsView>('PUT', '/api/occasions/christmas/budget', { recipient: null, amount: null })).body;
    expect(cleared.overall!.budget).toBe(220);
    expect((await t.api('PUT', '/api/occasions/christmas/budget', { recipient: null, amount: -5 })).status).toBe(400);
    expect((await t.api('PUT', '/api/occasions/no-such/budget', { recipient: null, amount: 5 })).status).toBe(404);
  });

  it('carries unbought ideas over to next year and keeps what was given as history', async () => {
    const { sam } = await family(t);
    const lego = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(sam.member.id), name: 'Lego', occasionId: 'christmas', status: 'given', price: 55 })).body;
    const bike = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(sam.member.id), name: 'Bike', occasionId: 'christmas', price: 180 })).body;

    setClock(t, '2026-12-26T10:00:00.000Z'); // Boxing Day: Christmas now means 2027
    const next = (await t.api<OccasionGiftsView>('GET', '/api/occasions/christmas/gifts')).body;
    expect(next.year).toBe(2027);
    expect(next.earlierYears).toEqual([2026]);
    expect(next.groups.find((g) => g.name === 'Sam')!.gifts).toMatchObject([{ id: bike.id, year: 2026, carriedOver: true }]);
    expect(next.overall).toMatchObject({ planned: 180, spent: 0 });

    const last = (await t.api<OccasionGiftsView>('GET', '/api/occasions/christmas/gifts?year=2026')).body;
    expect(last.year).toBe(2026);
    expect(last.groups.flatMap((g) => g.gifts.map((x) => x.id)).sort()).toEqual([bike.id, lego.id].sort());

    // A new idea now lands in 2027.
    const fresh = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(sam.member.id), name: 'Skates', occasionId: 'christmas' })).body;
    expect(fresh.year).toBe(2027);
  });

  it('lets children add ideas and change only their own; money totals are for adults', async () => {
    const { jo, sam, kit } = await family(t);
    const mine = await as<GiftIdea>(t, sam.cookie, 'POST', '/api/occasions/gifts', { recipient: member(jo.member.id), name: 'Hand-made card', occasionId: `birthday-m-${jo.member.id}`, hideFromChildren: true });
    expect(mine.status).toBe(200);
    expect(mine.body.hideFromChildren).toBe(false); // a child cannot hide something from themselves
    const alexs = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(jo.member.id), name: 'Scarf', price: 30, occasionId: `birthday-m-${jo.member.id}` })).body;

    expect((await as(t, sam.cookie, 'PATCH', `/api/occasions/gifts/${mine.body.id}`, { notes: 'With glitter' })).status).toBe(200);
    expect((await as(t, sam.cookie, 'PATCH', `/api/occasions/gifts/${alexs.id}`, { name: 'Socks' })).status).toBe(403);
    expect((await as(t, sam.cookie, 'DELETE', `/api/occasions/gifts/${alexs.id}`)).status).toBe(403);
    expect((await as(t, kit.cookie, 'DELETE', `/api/occasions/gifts/${mine.body.id}`)).status).toBe(403);
    expect((await as(t, sam.cookie, 'PUT', `/api/occasions/birthday-m-${jo.member.id}/budget`, { recipient: member(jo.member.id), amount: 5 })).status).toBe(403);

    await t.api('PUT', `/api/occasions/birthday-m-${jo.member.id}/budget`, { recipient: member(jo.member.id), amount: 50 });
    const view = (await as<OccasionGiftsView>(t, sam.cookie, 'GET', `/api/occasions/birthday-m-${jo.member.id}/gifts`)).body;
    expect(view.overall).toBeNull();
    expect(view.overallBudget).toBeNull();
    expect(view.groups).toMatchObject([{ name: 'Jo', money: null }]);
    expect(view.groups[0].gifts.map((g) => g.name)).toEqual(['Hand-made card', 'Scarf']);
    expect(view.occasion.gifts).toMatchObject({ total: 2, budget: null, spent: null });
    expect((await as(t, sam.cookie, 'DELETE', `/api/occasions/gifts/${mine.body.id}`)).body).toEqual({ ok: true });
  });

  it('has no overall budget on a birthday and nobody sets the budget for their own presents', async () => {
    const { jo } = await family(t);
    const bday = `birthday-m-${jo.member.id}`;
    expect((await t.api('PUT', `/api/occasions/${bday}/budget`, { recipient: null, amount: 50 })).status).toBe(400);
    expect((await as(t, jo.cookie, 'PUT', `/api/occasions/${bday}/budget`, { recipient: member(jo.member.id), amount: 500 })).status).toBe(400);
    expect((await as(t, jo.cookie, 'PUT', '/api/occasions/christmas/budget', { recipient: member(jo.member.id), amount: 500 })).status).toBe(400);
  });
});

/* ─────────────────────────────────── PRIVACY ────────────────────────────────── */

describe('privacy: nothing about a present reaches the person it is for', () => {
  /** Every GET a signed-in member can reach that could possibly carry something about presents. */
  const routesFor = (who: Person, f: Awaited<ReturnType<typeof family>>, adult: boolean): string[] => {
    const bday = f.jo.member.id === who.member.id ? `birthday-m-${f.jo.member.id}` : `birthday-m-${f.sam.member.id}`;
    const routes = [
      '/api/occasions',
      '/api/occasions?includePast=1&includeHidden=1',
      `/api/occasions/${bday}`,
      `/api/occasions/${bday}/gifts`,
      `/api/occasions/${bday}/gifts?year=2025`,
      '/api/occasions/christmas',
      '/api/occasions/christmas/gifts',
      '/api/occasions/christmas/gifts?year=2025',
      '/api/occasions/gifts',
      '/api/occasions/gifts?occasionId=christmas',
      '/api/occasions/gifts?occasionId=none',
      `/api/occasions/gifts?recipientType=member&recipientId=${who.member.id}`,
      '/api/occasions/gifts?status=bought',
      '/api/occasions/people',
      '/api/occasions/wishlists',
      `/api/occasions/wishlists/${who.member.id}`,
      '/api/occasions/bucket',
      '/api/occasions/search?q=secret',
      '/api/occasions/search?q=wish',
      '/api/agenda?from=2026-12-01&to=2027-12-31',
      '/api/agenda',
      '/api/notifications',
    ];
    if (adult) routes.push('/api/costs', '/api/occasions/date-ideas');
    return routes;
  };

  async function snapshot(who: Person, routes: string[]) {
    const out: Record<string, unknown> = {};
    for (const url of routes) out[url] = await as(t, who.cookie, 'GET', url);
    return out;
  }

  /** Everyone else gets busy planning presents for `target`, in every way the module allows. */
  async function planFor(target: Person, f: Awaited<ReturnType<typeof family>>, buyer: Person, helper: Person) {
    const bday = `birthday-m-${target.member.id}`;
    const ids: string[] = [];
    const add = async (who: Person, body: Record<string, unknown>) => {
      const res = await as<GiftIdea>(t, who.cookie, 'POST', '/api/occasions/gifts', { recipient: member(target.member.id), ...body });
      expect(res.status).toBe(200);
      ids.push(res.body.id);
      return res.body;
    };
    await add(buyer, { name: 'SECRET watch', occasionId: bday, price: 150, status: 'bought', shop: 'Secret shop', notes: 'secret engraving' });
    await add(buyer, { name: 'SECRET jumper', occasionId: bday, price: 40 });
    await add(helper, { name: 'SECRET mug', occasionId: 'christmas', price: 12, status: 'wrapped' });
    await add(buyer, { name: 'SECRET any-time idea' });
    await add(buyer, { name: 'SECRET last year', occasionId: 'christmas', year: 2025, status: 'given', price: 30 });
    // Budgets for their presents.
    expect((await as(t, buyer.cookie, 'PUT', `/api/occasions/${bday}/budget`, { recipient: member(target.member.id), amount: 200 })).status).toBe(200);
    expect((await as(t, buyer.cookie, 'PUT', '/api/occasions/christmas/budget', { recipient: member(target.member.id), amount: 75 })).status).toBe(200);
    // Someone claims a thing from their wishlist.
    const wishlist = (await as<Wishlist>(t, buyer.cookie, 'GET', `/api/occasions/wishlists/${target.member.id}`)).body;
    const claim = await as<GiftIdea>(t, helper.cookie, 'POST', `/api/occasions/wishlists/items/${wishlist.items[0].id}/claim`, { occasionId: bday });
    expect(claim.status).toBe(200);
    ids.push(claim.body.id);
    // Changes and a deletion along the way.
    await as(t, buyer.cookie, 'PATCH', `/api/occasions/gifts/${ids[1]}`, { status: 'bought', price: 45 });
    const gone = await add(buyer, { name: 'SECRET thing we changed our minds about', occasionId: bday });
    await as(t, buyer.cookie, 'DELETE', `/api/occasions/gifts/${gone.id}`);
    return ids;
  }

  it('gives an adult exactly the same answers whether or not presents are planned for them', async () => {
    const f = await family(t);
    setClock(t, '2026-12-08T10:00:00.000Z'); // Jo's birthday is a week away: inside the "still to buy" window
    await as(t, f.jo.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Wish: noise-cancelling headphones', price: 199, want: 3 });
    await as(t, f.jo.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Wish: a good book' });
    // Something Jo is allowed to see, so the lists are not simply empty.
    await as(t, f.jo.cookie, 'POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Kite for Sam', occasionId: 'christmas', price: 15 });
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: null, amount: 300 });

    const routes = routesFor(f.jo, f, true);
    const before = await snapshot(f.jo, routes);
    const ids = await planFor(f.jo, f, f.alex, f.sam);
    const after = await snapshot(f.jo, routes);

    expect(after).toEqual(before);
    expect(JSON.stringify(Object.values(after))).not.toMatch(/SECRET/i); // (the keys are the URLs asked for)
    expect(JSON.stringify(Object.values(after))).not.toMatch(/still to buy for Jo/);

    // Guessing ids gets the same "no such present" as an id that never existed.
    const missing = await as(t, f.jo.cookie, 'GET', '/api/occasions/gifts/does-not-exist');
    for (const id of ids) {
      expect((await as(t, f.jo.cookie, 'PATCH', `/api/occasions/gifts/${id}`, { name: 'peek' })).status).toBe(404);
      expect((await as(t, f.jo.cookie, 'PATCH', `/api/occasions/gifts/${id}`, { name: 'peek' })).body).toEqual((await as(t, f.jo.cookie, 'PATCH', '/api/occasions/gifts/does-not-exist', { name: 'peek' })).body);
      expect((await as(t, f.jo.cookie, 'DELETE', `/api/occasions/gifts/${id}`)).status).toBe(404);
      expect((await as(t, f.jo.cookie, 'GET', `/api/occasions/gifts/${id}`)).status).toBe(missing.status);
    }
    // Jo cannot find out by trying to claim or un-claim their own wishlist item either.
    const mine = (await as<Wishlist>(t, f.jo.cookie, 'GET', `/api/occasions/wishlists/${f.jo.member.id}`)).body;
    expect(mine.items.every((i) => i.claims.length === 0)).toBe(true);
    expect((await as(t, f.jo.cookie, 'POST', `/api/occasions/wishlists/items/${mine.items[0].id}/claim`, {})).status).toBe(400);
    expect((await as(t, f.jo.cookie, 'DELETE', `/api/occasions/wishlists/items/${mine.items[0].id}/claim`)).body).toEqual(
      (await as(t, f.jo.cookie, 'DELETE', `/api/occasions/wishlists/items/${mine.items[1].id}/claim`)).body,
    );

    // …while the people doing the planning see all of it.
    const alexView = (await t.api<OccasionGiftsView>('GET', `/api/occasions/birthday-m-${f.jo.member.id}/gifts`)).body;
    expect(alexView.groups[0].gifts.map((g) => g.name).sort()).toEqual(['SECRET jumper', 'SECRET watch', 'Wish: noise-cancelling headphones']);
    expect(alexView.groups[0].money).toMatchObject({ budget: 200, spent: 195 });
    expect((await t.api<AgendaItem[]>('GET', '/api/agenda?from=2026-12-01&to=2026-12-31')).body.map((i) => i.title)).toContain('1 present still to buy for Jo');
  });

  it('gives a child exactly the same answers whether or not presents are planned for them', async () => {
    const f = await family(t);
    setClock(t, '2027-03-05T10:00:00.000Z'); // nine days before Sam's birthday
    await as(t, f.sam.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Wish: a puppy', want: 3 });
    await as(t, f.sam.cookie, 'POST', '/api/occasions/gifts', { recipient: member(f.kit.member.id), name: 'Sticker book for Kit', occasionId: 'christmas' });

    const routes = routesFor(f.sam, f, false);
    const before = await snapshot(f.sam, routes);
    await planFor(f.sam, f, f.alex, f.jo);
    const after = await snapshot(f.sam, routes);

    expect(after).toEqual(before);
    expect(JSON.stringify(Object.values(after))).not.toMatch(/SECRET/i); // (the keys are the URLs asked for)
    // The sibling, who is not the recipient, can see the ideas that are not hidden from children.
    const kitSees = (await as<GiftIdea[]>(t, f.kit.cookie, 'GET', '/api/occasions/gifts')).body.map((g) => g.name);
    expect(kitSees).toContain('SECRET watch');
    expect(kitSees).not.toContain('SECRET mug'); // an adult's Christmas idea: hidden from all the children by default
  });

  it('keeps the totals shown to the recipient free of their own presents', async () => {
    const f = await family(t);
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Watch', occasionId: 'christmas', price: 150, status: 'bought' });
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Lego', occasionId: 'christmas', price: 55, status: 'bought' });
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: member(f.jo.member.id), amount: 100 });
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: member(f.sam.member.id), amount: 60 });

    const jo = (await as<OccasionGiftsView>(t, f.jo.cookie, 'GET', '/api/occasions/christmas/gifts')).body;
    expect(jo.groups.map((g) => g.name)).toEqual(['Alex', 'Sam', 'Kit']);
    expect(jo.overall).toEqual({ budget: 60, planned: 55, spent: 55, remaining: 5, unpriced: 0 });
    expect(jo.excludesYou).toBe(true);
    expect(jo.occasion.gifts).toMatchObject({ total: 1, bought: 1, budget: 60, spent: 55, excludesYou: true });
    const listed = (await as<OccasionView[]>(t, f.jo.cookie, 'GET', '/api/occasions')).body.find((o) => o.id === 'christmas')!;
    expect(listed.gifts).toMatchObject({ total: 1, spent: 55, budget: 60 });

    // On their own birthday there is no progress at all — not even a zero that could change.
    const own = (await as<OccasionView>(t, f.jo.cookie, 'GET', `/api/occasions/birthday-m-${f.jo.member.id}`)).body;
    expect(own.gifts).toBeNull();
    const ownGifts = (await as<OccasionGiftsView>(t, f.jo.cookie, 'GET', `/api/occasions/birthday-m-${f.jo.member.id}/gifts`)).body;
    expect(ownGifts).toMatchObject({ groups: [], excludesYou: true, occasion: { gifts: null } });
  });

  it('hides an idea from chosen members, and from all the children — including ones who join later', async () => {
    const f = await family(t);
    const fromJo = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Surprise trip', occasionId: 'christmas', hiddenFrom: [f.jo.member.id, t.admin.id, f.sam.member.id], hideFromChildren: false })).body;
    expect(fromJo.hiddenFrom).toEqual([f.jo.member.id]); // not from yourself; the recipient goes without saying
    const fromKids = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: person(f.gran.id), name: 'Santa sack', occasionId: 'christmas', price: 20 })).body;
    expect(fromKids.hideFromChildren).toBe(true);
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: person(f.gran.id), amount: 25 });

    const names = async (who: Person) => (await as<GiftIdea[]>(t, who.cookie, 'GET', '/api/occasions/gifts')).body.map((g) => g.name).sort();
    expect(await names(f.alex)).toEqual(['Santa sack', 'Surprise trip']);
    expect(await names(f.jo)).toEqual(['Santa sack']);
    expect(await names(f.kit)).toEqual(['Surprise trip']);
    expect(await names(f.sam)).toEqual([]);

    // Hidden means hidden everywhere: by id, in sums, in search.
    expect((await as(t, f.jo.cookie, 'PATCH', `/api/occasions/gifts/${fromJo.id}`, { name: 'x' })).status).toBe(404);
    expect((await as(t, f.kit.cookie, 'DELETE', `/api/occasions/gifts/${fromKids.id}`)).status).toBe(404);
    expect((await as<OccasionSearchResult[]>(t, f.jo.cookie, 'GET', '/api/occasions/search?q=surprise')).body).toEqual([]);
    expect((await as<OccasionSearchResult[]>(t, f.kit.cookie, 'GET', '/api/occasions/search?q=santa')).body).toEqual([]);
    expect((await as<OccasionSearchResult[]>(t, f.alex.cookie, 'GET', '/api/occasions/search?q=santa')).body).toMatchObject([{ type: 'gift', title: 'Santa sack', detail: 'For Gran · Christmas' }]);
    const joView = (await as<OccasionGiftsView>(t, f.jo.cookie, 'GET', '/api/occasions/christmas/gifts')).body;
    expect(joView.overall).toMatchObject({ planned: 20, budget: 25 });
    expect(joView.groups.find((g) => g.name === 'Sam')!.gifts).toEqual([]);
    const kitView = (await as<OccasionGiftsView>(t, f.kit.cookie, 'GET', '/api/occasions/christmas/gifts')).body;
    expect(kitView.groups.some((g) => g.name === 'Gran')).toBe(false); // nothing visible for Gran, so no section
    expect(kitView.occasion.gifts).toMatchObject({ total: 1 });

    // A child who joins later is covered by "hide from the children" without anyone editing the idea.
    const baby = await join(t, { name: 'Bea', role: 'child' });
    expect(await names(baby)).toEqual(['Surprise trip']);

    // An adult can un-hide it.
    await t.api('PATCH', `/api/occasions/gifts/${fromKids.id}`, { hideFromChildren: false });
    expect(await names(f.kit)).toEqual(['Santa sack', 'Surprise trip']);
    // Making someone the recipient hides it from them from then on.
    await t.api('PATCH', `/api/occasions/gifts/${fromKids.id}`, { recipient: member(f.kit.member.id) });
    expect(await names(f.kit)).toEqual(['Surprise trip']);
  });

  it('never shows a wall display presents, budgets, wishlists or date nights', async () => {
    const f = await family(t);
    setClock(t, '2026-12-08T10:00:00.000Z');
    const display = await displayCookie(t);
    await as(t, f.jo.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Wish: headphones' });
    await t.api('POST', '/api/occasions/gifts', { recipient: person(f.gran.id), name: 'SECRET slippers', occasionId: `birthday-p-${f.gran.id}`, price: 25 });
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'SECRET watch', occasionId: `birthday-m-${f.jo.member.id}` });
    await t.api('PUT', `/api/occasions/birthday-p-${f.gran.id}/budget`, { recipient: person(f.gran.id), amount: 40 });

    for (const url of ['/api/occasions/gifts', '/api/occasions/christmas/gifts', `/api/occasions/birthday-p-${f.gran.id}/gifts`, '/api/occasions/wishlists', `/api/occasions/wishlists/${f.jo.member.id}`, '/api/occasions/search?q=secret', '/api/occasions/date-ideas', `/api/occasions/date-nights?memberIds=${f.alex.member.id},${f.jo.member.id}`, '/api/costs']) {
      expect((await as(t, display, 'GET', url)).status, url).toBe(403);
    }
    const occasions = await as<OccasionView[]>(t, display, 'GET', '/api/occasions');
    expect(occasions.body.every((o) => o.gifts === null)).toBe(true);
    const agenda = (await as<AgendaItem[]>(t, display, 'GET', '/api/agenda?from=2026-12-01&to=2026-12-31')).body;
    expect(agenda.map((i) => i.title)).toEqual(["Jo's birthday", "Gran's birthday", 'Christmas']);
    expect(JSON.stringify([occasions.body, agenda, (await as(t, display, 'GET', '/api/occasions/bucket')).body])).not.toMatch(/SECRET|still to buy|Wish:/);
    // Displays are read-only here too.
    expect((await as(t, display, 'POST', '/api/occasions/bucket', { title: 'From the wall' })).status).toBe(403);
    expect((await as(t, display, 'POST', '/api/occasions/gifts', { recipient: person(f.gran.id), name: 'x' })).status).toBe(403);
  });

  it('keeps "presents still to buy" away from the recipient and anyone the ideas are hidden from — in the agenda and in reminders', async () => {
    const f = await family(t);
    setClock(t, '2026-12-08T10:00:00.000Z'); // Jo's birthday in 7 days, Gran's in 12, Christmas in 17
    const send = stubNotify(t);
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Watch', occasionId: `birthday-m-${f.jo.member.id}` });
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Jumper', occasionId: `birthday-m-${f.jo.member.id}`, buyerId: f.alex.member.id });
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Already sorted', occasionId: `birthday-m-${f.jo.member.id}`, status: 'bought' });
    await t.api('POST', '/api/occasions/gifts', { recipient: person(f.gran.id), name: 'Slippers', occasionId: `birthday-p-${f.gran.id}`, hiddenFrom: [f.jo.member.id] });

    const all = t.app.registry.allAgenda('2026-12-08', '2026-12-31');
    const toBuy = all.filter((i) => i.id.startsWith('to-buy:'));
    expect(toBuy.map((i) => [i.title, i.detail, i.date, i.adultOnly, i.hiddenFrom, i.remindDaysBefore])).toEqual([
      ['2 presents still to buy for Jo', "Jo's birthday · 15 Dec", '2026-12-15', true, [f.jo.member.id], [14, 7, 3]],
      ['1 present still to buy for Gran', "Gran's birthday · 20 Dec", '2026-12-20', true, [f.jo.member.id], [14, 7, 3]],
    ]);

    const titles = async (who: Person) => (await as<AgendaItem[]>(t, who.cookie, 'GET', '/api/agenda?from=2026-12-08&to=2026-12-31')).body.map((i) => i.title);
    expect(await titles(f.alex)).toEqual(['2 presents still to buy for Jo', "Jo's birthday", '1 present still to buy for Gran', "Gran's birthday", 'Christmas']);
    expect(await titles(f.jo)).toEqual(["Jo's birthday", "Gran's birthday", 'Christmas']);
    expect(await titles(f.sam)).toEqual(["Jo's birthday", "Gran's birthday", 'Christmas']); // adults only

    // 08:30 has passed: today's reminders go out.
    await t.app.registry.sendDueReminders(new Date('2026-12-08T10:00:00.000Z'));
    const sent = send.mock.calls.map(([n]) => n);
    const birthday = sent.find((n) => n.title === "🎂 Jo's birthday")!;
    expect(birthday).toMatchObject({ kind: 'occasion', body: 'In 7 days · Turning 41', url: `/occasions/o/birthday-m-${f.jo.member.id}` });
    expect(birthday.memberIds).toHaveLength(4); // everyone hears about the birthday itself
    const nudge = sent.find((n) => n.title.includes('still to buy'))!;
    expect(nudge).toMatchObject({ kind: 'occasion', title: '🎁 2 presents still to buy for Jo', body: "In 7 days · Jo's birthday · 15 Dec" });
    expect(nudge.memberIds).toEqual([f.alex.member.id]);
    expect(sent.filter((n) => n.title.includes('still to buy'))).toHaveLength(1); // Gran's is 12 days off: not a reminder day
    for (const n of sent) if (n.title.includes('still to buy')) expect(n.memberIds).not.toContain(f.jo.member.id);
  });

  it('only nudges about presents in the last two weeks, and stops when they are bought', async () => {
    const f = await family(t);
    const gift = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Lego', occasionId: 'christmas' })).body;
    const nudges = () => t.app.registry.allAgenda('2026-12-01', '2027-01-31').filter((i) => i.id.startsWith('to-buy:'));
    expect(nudges()).toEqual([]); // 18 days to go
    setClock(t, '2026-12-11T10:00:00.000Z'); // 14 days to go
    expect(nudges()).toMatchObject([{ title: '1 present still to buy for Sam', date: '2026-12-25' }]);
    expect(nudges()[0].hiddenFrom.sort()).toEqual([f.sam.member.id, f.kit.member.id].sort()); // the recipient, and all the children
    await t.api('PATCH', `/api/occasions/gifts/${gift.id}`, { status: 'bought' });
    expect(nudges()).toEqual([]);
  });

  it('reports one cost per budgeted occasion, never a present, and never the budget for an adult’s own presents', async () => {
    const f = await family(t);
    // The shared lines every grown-up sees; an adult's own budget is only ever a private line (below).
    const mine = () => t.app.registry.allCosts().filter((c) => c.module === 'occasions' && !c.privateTo);
    const privateLines = () => t.app.registry.allCosts().filter((c) => c.module === 'occasions' && c.privateTo);
    expect(mine()).toEqual([]);
    const lego = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Lego', occasionId: 'christmas', price: 55 })).body;
    expect(mine()).toEqual([]); // a present alone is not a cost line

    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: member(f.sam.member.id), amount: 60 });
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: person(f.gran.id), amount: 25 });
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: member(f.jo.member.id), amount: 100 });
    expect(mine()).toEqual([
      {
        id: 'budget:christmas:2026',
        module: 'occasions',
        label: 'Presents — Christmas',
        category: 'gifts',
        amount: 85,
        frequency: 'one-off',
        nextDue: '2026-12-25',
        endsOn: null,
        url: '/occasions/o/christmas',
        estimated: false,
        kind: 'allowance', // a limit the family set themselves, not a bill
        subject: null,
        partOf: null,
      },
    ]);
    // The £100 for Jo's own presents: a line only Alex may see, hidden from Jo (Money leaves it out for her altogether).
    expect(privateLines().map((c) => [c.amount, c.kind, c.privateTo])).toEqual([[100, 'allowance', { memberIds: [f.alex.member.id], hiddenFrom: [f.jo.member.id] }]]);
    const alexCosts = (await as<CostItem[]>(t, f.alex.cookie, 'GET', '/api/costs')).body.filter((c) => c.module === 'occasions');
    expect(alexCosts.map((c) => c.amount).sort((a, b) => a - b)).toEqual([85, 100]);
    // What is left: buying Sam's Lego takes £55 off Sam's £60; an overspend on one person never eats another's.
    await t.api('PATCH', `/api/occasions/gifts/${lego.id}`, { status: 'bought' });
    expect(mine().map((c) => c.amount)).toEqual([30]);
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Bike', occasionId: 'christmas', price: 200, status: 'bought' });
    expect(mine().map((c) => c.amount)).toEqual([25]);
    // Jo can read the household costs: the £100 for Jo's own presents must not be recoverable from them.
    const joCosts = (await as<CostItem[]>(t, f.jo.cookie, 'GET', '/api/costs')).body.filter((c) => c.module === 'occasions');
    expect(joCosts.map((c) => c.amount)).toEqual([25]);

    // The family pot for Christmas, less what every adult can see has been bought (Lego and Bike: £255).
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: null, amount: 400 });
    expect(mine().map((c) => c.amount)).toEqual([145]);
    // A present for an adult, or hidden from one, never moves the figure that adult gets. Alex, who may see both, has
    // them taken off, as on the occasion's page.
    const pot = async (cookie: string) => (await as<CostItem[]>(t, cookie, 'GET', '/api/costs')).body.filter((c) => c.module === 'occasions' && c.id === 'budget:christmas:2026').map((c) => c.amount);
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Watch', occasionId: 'christmas', price: 99, status: 'bought' });
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.kit.member.id), name: 'Secret scooter', occasionId: 'christmas', price: 40, status: 'bought', hiddenFrom: [f.jo.member.id] });
    expect(await pot(f.jo.cookie)).toEqual([145]);
    expect(await pot(f.alex.cookie)).toEqual([6]);
    expect((await as<OccasionGiftsView>(t, f.alex.cookie, 'GET', '/api/occasions/christmas/gifts')).body.overall!.remaining).toBe(6);
    // Spent in full: the line goes.
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: null, amount: 200 });
    expect(mine()).toEqual([]);
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: null, amount: 400 });

    // A budget for an adult's birthday stays out altogether; a child's or an added person's is reported.
    await t.api('PUT', `/api/occasions/birthday-m-${f.jo.member.id}/budget`, { recipient: member(f.jo.member.id), amount: 200 });
    await t.api('PUT', `/api/occasions/birthday-m-${f.sam.member.id}/budget`, { recipient: member(f.sam.member.id), amount: 50 });
    await t.api('PUT', `/api/occasions/birthday-p-${f.gran.id}/budget`, { recipient: person(f.gran.id), amount: 30 });
    expect(mine().map((c) => [c.label, c.amount, c.nextDue])).toEqual([
      ['Presents — Gran\'s birthday', 30, '2026-12-20'],
      ['Presents — Sam\'s birthday', 50, '2027-03-14'],
    ]);
    // The pot differs between the grown-ups by now, so it is not one shared line.
    expect(await pot(f.jo.cookie)).toEqual([145]);
  });

  it('hides a receipt attached to a present from the recipient, and removes it with the present', async () => {
    const f = await family(t);
    const gift = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Watch', occasionId: 'christmas', status: 'bought' })).body;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const upload = (cookie: string, ownerId: string) => {
      const boundary = '----occasions';
      const head = (name: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
      const payload = Buffer.concat([
        Buffer.from(head('ownerType', 'occasions.gift') + head('ownerId', ownerId) + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="receipt.png"\r\nContent-Type: image/png\r\n\r\n`),
        png,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return t.app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` } });
    };
    const up = await upload(t.cookie, gift.id);
    expect(up.statusCode).toBe(200);
    const fileId = (up.json() as { id: string }[])[0].id;
    const list = `/api/attachments?ownerType=occasions.gift&ownerId=${gift.id}`;

    expect((await t.api('GET', list)).body).toHaveLength(1);
    expect((await as(t, f.sam.cookie, 'GET', list)).status).toBe(404); // children have no files of an adult's present
    // For Jo the receipt, like the present, does not exist — the same answer as for an id nobody has used.
    const hidden = await as(t, f.jo.cookie, 'GET', list);
    expect(hidden.status).toBe(404);
    expect(hidden.body).toEqual((await as(t, f.jo.cookie, 'GET', '/api/attachments?ownerType=occasions.gift&ownerId=never-existed')).body);
    expect((await as(t, f.jo.cookie, 'GET', `/api/attachments/${fileId}/file`)).status).toBe(404);
    expect((await as(t, f.jo.cookie, 'GET', '/api/attachments/counts?ownerType=occasions.gift')).body).toEqual({});
    expect((await upload(f.jo.cookie, gift.id)).statusCode).toBe(404);

    expect((await t.api('DELETE', `/api/occasions/gifts/${gift.id}`)).status).toBe(200);
    expect((await t.api('GET', `/api/attachments/${fileId}/file`)).status).toBe(404);
  });

  it('keeps a member’s presents and budgets when they leave — archived, out of every list and total', async () => {
    const f = await family(t);
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.kit.member.id), name: 'Scooter', occasionId: 'christmas' });
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Lego', occasionId: 'christmas', buyerId: f.kit.member.id, hiddenFrom: [f.kit.member.id] });
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: member(f.kit.member.id), amount: 60 });
    expect((await t.api('DELETE', `/api/members/${f.kit.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);

    // Straight away, before any tidying: nothing for someone who is not there, and no dangling ids.
    const gifts = (await t.api<GiftIdea[]>('GET', '/api/occasions/gifts')).body;
    expect(gifts).toMatchObject([{ name: 'Lego', buyerId: null, hiddenFrom: [] }]);
    expect((await t.api<OccasionGiftsView>('GET', '/api/occasions/christmas/gifts')).body.overall).toMatchObject({ budget: null });
    // The scooter and Kit's budget are kept (archived), not deleted — and the regular tidy deletes nothing either.
    expect(t.app.db.prepare("SELECT COUNT(*) AS n FROM occasions_gifts WHERE recipient_id = ?").get(f.kit.member.id)).toEqual({ n: 1 });
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM occasions_budgets').get()).toEqual({ n: 1 });
    expect(tidyOccasions(t.app)).toBe(0);
    expect(t.app.registry.allCosts().filter((c) => c.module === 'occasions')).toEqual([]);
    const archive = (await t.api<FormerMemberArchive[]>('GET', '/api/occasions/archive')).body;
    expect(archive).toMatchObject([{ name: 'Kit', gifts: [{ name: 'Scooter', occasion: 'Christmas', status: 'idea' }] }]);
    expect(JSON.stringify(archive)).not.toContain(f.kit.member.id);
  });
});

/* ────────────────────────────────── Wishlists ───────────────────────────────── */

describe('wishlists', () => {
  it('keeps a list per member, the viewer’s own first, most wanted first', async () => {
    const { alex, jo, sam, kit } = await family(t);
    await as(t, jo.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'A good book', want: 1 });
    const headphones = await as<WishlistItem>(t, jo.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Headphones', price: 199, link: 'shop.example/h', want: 3, notes: 'Black' });
    expect(headphones.body).toMatchObject({ memberId: jo.member.id, title: 'Headphones', price: 199, link: 'https://shop.example/h', want: 3, claims: [] });

    const lists = (await as<Wishlist[]>(t, jo.cookie, 'GET', '/api/occasions/wishlists')).body;
    expect(lists.map((l) => [l.memberId, l.canEdit])).toEqual([
      [jo.member.id, true],
      [alex.member.id, false],
      [sam.member.id, true], // an adult can keep a child's list for them
      [kit.member.id, true],
    ]);
    expect(lists[0].items.map((i) => i.title)).toEqual(['Headphones', 'A good book']);
    expect((await as(t, sam.cookie, 'GET', '/api/occasions/wishlists/nobody')).status).toBe(404);
  });

  it('lets people change their own list, and adults a child’s — not another adult’s', async () => {
    const { alex, jo, sam, kit } = await family(t);
    const mine = (await as<WishlistItem>(t, sam.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Roller skates' })).body;
    expect(mine).toMatchObject({ memberId: sam.member.id, want: 2 });
    const forKit = await t.api<WishlistItem>('POST', '/api/occasions/wishlists/items', { title: 'Teddy', memberId: kit.member.id });
    expect(forKit.body.memberId).toBe(kit.member.id);

    expect((await t.api('POST', '/api/occasions/wishlists/items', { title: 'Golf clubs', memberId: jo.member.id })).status).toBe(403);
    expect((await as(t, sam.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Slime', memberId: kit.member.id })).status).toBe(403);
    expect((await as(t, kit.cookie, 'PATCH', `/api/occasions/wishlists/items/${mine.id}`, { title: 'Mine now' })).status).toBe(403);
    expect((await as(t, kit.cookie, 'DELETE', `/api/occasions/wishlists/items/${mine.id}`)).status).toBe(403);
    expect((await as(t, alex.cookie, 'PATCH', `/api/occasions/wishlists/items/${mine.id}`, { price: 35, want: 3 })).body).toMatchObject({ price: 35, want: 3 });
    expect((await as(t, sam.cookie, 'PATCH', `/api/occasions/wishlists/items/${mine.id}`, { want: 5 })).status).toBe(400);
    expect((await as(t, sam.cookie, 'POST', '/api/occasions/wishlists/items', { title: '' })).status).toBe(400);
    expect((await as(t, sam.cookie, 'DELETE', `/api/occasions/wishlists/items/${mine.id}`)).body).toEqual({ ok: true });
    expect((await as(t, sam.cookie, 'DELETE', `/api/occasions/wishlists/items/${mine.id}`)).status).toBe(404);
  });

  it('holds only so many things on one person’s list', async () => {
    const { jo, sam } = await family(t);
    const url = '/api/occasions/wishlists/items';
    const add = t.app.db.prepare("INSERT INTO occasions_wishlist (id, member_id, title, link, price, want, notes, created_at) VALUES (?, ?, 'Thing', '', NULL, 2, '', ?)");
    for (let i = 0; i < 199; i++) add.run(`w${i}`, sam.member.id, new Date().toISOString());
    const last = await as<WishlistItem>(t, sam.cookie, 'POST', url, { title: 'The two hundredth' });
    expect(last.status).toBe(200);
    const more = await as(t, sam.cookie, 'POST', url, { title: 'One too many' });
    expect(more.status).toBe(400);
    expect(more.body.message).toMatch(/wishlist is full/);
    // Other people's lists have their own room.
    expect((await as(t, jo.cookie, 'POST', url, { title: 'Socks' })).status).toBe(200);
    // Taking one off makes room, and putting it back needs that room.
    expect((await as(t, sam.cookie, 'DELETE', `${url}/${last.body.id}`)).status).toBe(200);
    expect((await as(t, sam.cookie, 'POST', url, { title: 'Another' })).status).toBe(200);
    const deleted = (await as<DeletedItem[]>(t, sam.cookie, 'GET', '/api/trash')).body.find((d) => d.recordId === last.body.id)!;
    expect((await as(t, sam.cookie, 'POST', `/api/trash/${deleted.id}/restore`)).status).toBe(400);
  });

  it('leaves a price over the children’s limit off a child’s claim', async () => {
    const { jo, sam } = await family(t);
    const url = '/api/occasions/wishlists/items';
    const dear = (await as<WishlistItem>(t, jo.cookie, 'POST', url, { title: 'Camera', price: 900 })).body;
    const cheap = (await as<WishlistItem>(t, jo.cookie, 'POST', url, { title: 'Pens', price: 4 })).body;
    expect((await as<GiftIdea>(t, sam.cookie, 'POST', `${url}/${dear.id}/claim`, {})).body).toMatchObject({ name: 'Camera', price: null });
    expect((await as<GiftIdea>(t, sam.cookie, 'POST', `${url}/${cheap.id}/claim`, {})).body).toMatchObject({ price: 4 });
    expect((await t.api<GiftIdea>('POST', `${url}/${dear.id}/claim`, {})).status).not.toBe(500);
  });

  it('lets a child named as buyer take back only a present they added', async () => {
    const { jo, kit } = await family(t);
    const url = '/api/occasions/wishlists/items';
    const item = (await as<WishlistItem>(t, jo.cookie, 'POST', url, { title: 'Gloves' })).body;
    const claim = (await t.api<GiftIdea>('POST', `${url}/${item.id}/claim`, {})).body;
    expect((await t.api('PATCH', `/api/occasions/gifts/${claim.id}`, { buyerId: kit.member.id, status: 'bought' })).status).toBe(200);
    const refused = await as(t, kit.cookie, 'DELETE', `${url}/${item.id}/claim`);
    expect(refused.status).toBe(403);
    expect(refused.body.message).toMatch(/grown-up added this present/);
    expect((await t.api<GiftIdea[]>('GET', '/api/occasions/gifts')).body.map((g) => g.id)).toContain(claim.id);
    // Their own claim is still theirs to drop.
    const other = (await as<WishlistItem>(t, jo.cookie, 'POST', url, { title: 'Hat' })).body;
    await as(t, kit.cookie, 'POST', `${url}/${other.id}/claim`, {});
    expect((await as(t, kit.cookie, 'DELETE', `${url}/${other.id}/claim`)).body).toEqual({ ok: true });
  });

  it('leaves a grown-up who is made a child in charge of their own list', async () => {
    const { alex, jo } = await family(t);
    const url = '/api/occasions/wishlists/items';
    const mine = (await as<WishlistItem>(t, jo.cookie, 'POST', url, { title: 'Walking boots', link: 'https://shop.example/boots' })).body;
    const gone = (await as<WishlistItem>(t, jo.cookie, 'POST', url, { title: 'Scarf' })).body;
    expect((await as(t, jo.cookie, 'DELETE', `${url}/${gone.id}`)).status).toBe(200);
    const role = async (next: 'adult' | 'child') => expect((await t.api('PATCH', `/api/members/${jo.member.id}`, { role: next, parentPin: TEST_PIN })).status).toBe(200);

    await role('child');
    expect((await as<Wishlist>(t, alex.cookie, 'GET', `/api/occasions/wishlists/${jo.member.id}`)).body.canEdit).toBe(false);
    expect((await t.api('PATCH', `${url}/${mine.id}`, { link: 'https://elsewhere.example' })).status).toBe(403);
    expect((await t.api('DELETE', `${url}/${mine.id}`)).status).toBe(403);
    expect((await t.api('POST', url, { title: 'Something else', memberId: jo.member.id })).status).toBe(403);
    const deleted = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === gone.id)!;
    expect((await t.api('POST', `/api/trash/${deleted.id}/restore`)).status).toBe(403);
    // Their own changes still work.
    expect((await as(t, jo.cookie, 'PATCH', `${url}/${mine.id}`, { notes: 'Size 6' })).status).toBe(200);

    await role('adult');
    expect((await t.api('PATCH', `${url}/${mine.id}`, { title: 'Wellies' })).status).toBe(403);
  });

  it('lets a grown-up keep the list again for a child who was only a grown-up by mistake', async () => {
    const { sam } = await family(t);
    const role = async (next: 'adult' | 'child') => expect((await t.api('PATCH', `/api/members/${sam.member.id}`, { role: next, parentPin: TEST_PIN })).status).toBe(200);
    await role('adult');
    await role('child');
    expect((await t.api<Wishlist>('GET', `/api/occasions/wishlists/${sam.member.id}`)).body.canEdit).toBe(true);
    expect((await t.api('POST', '/api/occasions/wishlists/items', { title: 'Kite', memberId: sam.member.id })).status).toBe(200);
  });

  it('turns "I’m getting this" into a gift idea that everyone but the owner can see', async () => {
    const { alex, jo, sam, kit } = await family(t);
    const item = (await as<WishlistItem>(t, jo.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Headphones', price: 199, link: 'https://shop.example/h' })).body;
    const bday = `birthday-m-${jo.member.id}`;

    const claimed = await t.api<GiftIdea>('POST', `/api/occasions/wishlists/items/${item.id}/claim`, { occasionId: bday });
    expect(claimed.status).toBe(200);
    expect(claimed.body).toMatchObject({ name: 'Headphones', price: 199, link: 'https://shop.example/h', recipient: member(jo.member.id), buyerId: alex.member.id, occasionId: bday, year: 2026, status: 'idea', wishlistItemId: item.id });

    const seenBy = async (who: Person) => (await as<Wishlist>(t, who.cookie, 'GET', `/api/occasions/wishlists/${jo.member.id}`)).body.items[0].claims;
    expect(await seenBy(sam)).toEqual([{ giftId: claimed.body.id, buyerId: alex.member.id, occasionId: bday, year: 2026, status: 'idea' }]);
    expect(await seenBy(alex)).toHaveLength(1);
    expect(await seenBy(jo)).toEqual([]); // the owner never knows

    // Nobody buys it twice.
    const second = await as(t, kit.cookie, 'POST', `/api/occasions/wishlists/items/${item.id}/claim`, {});
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ error: 'already_claimed', message: 'Alex is already getting this' });
    expect((await t.api('POST', `/api/occasions/wishlists/items/${item.id}/claim`, {})).body.message).toBe('You are already getting this');

    // Progress flows through to the claim; the owner editing or deleting the item learns nothing and breaks nothing.
    await t.api('PATCH', `/api/occasions/gifts/${claimed.body.id}`, { status: 'bought' });
    expect((await seenBy(sam))[0].status).toBe('bought');
    expect((await as<WishlistItem>(t, jo.cookie, 'PATCH', `/api/occasions/wishlists/items/${item.id}`, { notes: 'In black' })).body.claims).toEqual([]);
    expect((await as(t, jo.cookie, 'DELETE', `/api/occasions/wishlists/items/${item.id}`)).body).toEqual({ ok: true });
    expect((await t.api<GiftIdea[]>('GET', '/api/occasions/gifts')).body).toMatchObject([{ id: claimed.body.id, name: 'Headphones', wishlistItemId: null, status: 'bought' }]);
  });

  it('lets the claimer change their mind, and keeps a hidden claim hidden', async () => {
    const { alex, jo, sam, kit } = await family(t);
    const item = (await as<WishlistItem>(t, sam.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Bike' })).body;
    expect((await as(t, kit.cookie, 'DELETE', `/api/occasions/wishlists/items/${item.id}/claim`)).status).toBe(404);

    // Alex claims it for Christmas, hidden from the children (Santa is bringing it).
    const claim = await t.api<GiftIdea>('POST', `/api/occasions/wishlists/items/${item.id}/claim`, { occasionId: 'christmas' });
    expect(claim.body.hideFromChildren).toBe(true);
    const kitSees = (await as<Wishlist>(t, kit.cookie, 'GET', `/api/occasions/wishlists/${sam.member.id}`)).body.items[0];
    expect(kitSees.claims).toEqual([]);
    const joSees = (await as<Wishlist>(t, jo.cookie, 'GET', `/api/occasions/wishlists/${sam.member.id}`)).body.items[0];
    expect(joSees.claims).toHaveLength(1);
    // Kit cannot be told it is taken without giving the secret away, so Kit's own claim is simply accepted.
    expect((await as(t, kit.cookie, 'POST', `/api/occasions/wishlists/items/${item.id}/claim`, {})).status).toBe(200);
    expect((await as<Wishlist>(t, jo.cookie, 'GET', `/api/occasions/wishlists/${sam.member.id}`)).body.items[0].claims).toHaveLength(2);

    expect((await as(t, jo.cookie, 'DELETE', `/api/occasions/wishlists/items/${item.id}/claim`)).status).toBe(404); // Jo has no claim
    expect((await as(t, alex.cookie, 'DELETE', `/api/occasions/wishlists/items/${item.id}/claim`)).body).toEqual({ ok: true });
    expect((await as<Wishlist>(t, jo.cookie, 'GET', `/api/occasions/wishlists/${sam.member.id}`)).body.items[0].claims).toMatchObject([{ buyerId: kit.member.id }]);
  });
});

/* ───────────────────────────────── Date nights ──────────────────────────────── */

const occurrence = (over: Partial<EventOccurrence>): EventOccurrence => ({
  id: 'e',
  title: 'Something',
  description: '',
  location: '',
  categoryId: null,
  memberIds: [],
  allDay: false,
  start: '2026-12-08T19:00:00.000Z',
  end: '2026-12-08T20:00:00.000Z',
  rrule: null,
  exdates: [],
  reminders: [],
  albumId: null, place: null, guestIds: [], booking: null,
  source: 'local',
  feedId: null,
  createdBy: null,
  createdAt: NOW,
  updatedAt: NOW,
  occurrenceId: 'e:1',
  occurrenceStart: over.start ?? '2026-12-08T19:00:00.000Z',
  occurrenceEnd: over.end ?? '2026-12-08T20:00:00.000Z',
  isRecurring: false,
  ...over,
});

const idea = (over: Partial<DateIdea>): DateIdea => ({ id: 'i', title: 'Idea', setting: 'out', suits: 'either', roughCost: null, notes: '', lastDone: null, timesDone: 0, createdBy: null, createdAt: NOW, calendarEventId: null, calendarDate: null, ...over });

describe('date nights: finding free time', () => {
  const tz = 'Europe/London';
  const slots = (events: EventOccurrence[], from = '2026-12-07', to = '2026-12-13', who = ['a', 'b']) => findFreeSlots(events, who, from, to, tz).map((s) => `${s.date} ${s.kind}`);

  it('offers every evening and both weekend days when the calendar is empty', () => {
    expect(slots([])).toEqual([
      '2026-12-07 evening',
      '2026-12-08 evening',
      '2026-12-09 evening',
      '2026-12-10 evening',
      '2026-12-11 evening',
      '2026-12-12 day',
      '2026-12-12 evening',
      '2026-12-13 day',
      '2026-12-13 evening',
    ]);
  });

  it('rules out an evening when any of them has something on, but not for someone else’s event', () => {
    const busyA = occurrence({ memberIds: ['a'], start: '2026-12-08T19:00:00.000Z', end: '2026-12-08T20:00:00.000Z' });
    const busyC = occurrence({ memberIds: ['c'], start: '2026-12-09T19:00:00.000Z', end: '2026-12-09T20:00:00.000Z' });
    const everyone = occurrence({ memberIds: [], start: '2026-12-10T18:30:00.000Z', end: '2026-12-10T19:00:00.000Z' });
    const got = slots([busyA, busyC, everyone], '2026-12-08', '2026-12-10');
    expect(got).toEqual(['2026-12-09 evening']);
  });

  it('uses the edges of the window: before 18:00 or from 23:00 does not count', () => {
    const afternoon = occurrence({ start: '2026-12-08T15:00:00.000Z', end: '2026-12-08T18:00:00.000Z' });
    const late = occurrence({ start: '2026-12-08T23:00:00.000Z', end: '2026-12-08T23:30:00.000Z' });
    expect(slots([afternoon, late], '2026-12-08', '2026-12-08')).toEqual(['2026-12-08 evening']);
    const overlap = occurrence({ start: '2026-12-08T17:00:00.000Z', end: '2026-12-08T18:01:00.000Z' });
    expect(slots([overlap], '2026-12-08', '2026-12-08')).toEqual([]);
  });

  it('works in local time across the clock change (BST)', () => {
    // 19:00 BST on 20 June 2026 is 18:00 UTC.
    const summer = occurrence({ start: '2026-06-20T18:00:00.000Z', end: '2026-06-20T19:00:00.000Z' });
    expect(slots([summer], '2026-06-20', '2026-06-20')).toEqual(['2026-06-20 day']);
    // 17:30–18:30 UTC in June is 18:30–19:30 local: evening taken. The same in December is 17:30–18:30 local: also taken; 16:00–17:00 UTC is not.
    const earlyUtc = occurrence({ start: '2026-06-22T16:00:00.000Z', end: '2026-06-22T17:00:00.000Z' });
    expect(slots([earlyUtc], '2026-06-22', '2026-06-22')).toEqual(['2026-06-22 evening']);
    const laterUtc = occurrence({ start: '2026-06-22T17:00:00.000Z', end: '2026-06-22T17:30:00.000Z' });
    expect(slots([laterUtc], '2026-06-22', '2026-06-22')).toEqual([]);
  });

  it('treats a weekend daytime separately, skips days away, and lists single all-day things', () => {
    const football = occurrence({ memberIds: ['a'], start: '2026-12-12T10:00:00.000Z', end: '2026-12-12T12:00:00.000Z' });
    const away = occurrence({ allDay: true, title: 'Work trip', memberIds: ['b'], start: '2026-12-09', end: '2026-12-10' });
    const inset = occurrence({ allDay: true, title: 'Inset day', start: '2026-12-11', end: '2026-12-11' });
    const birthday = occurrence({ allDay: true, title: "🎂 Sam's birthday", source: 'birthday', memberIds: ['z'], start: '2026-12-13', end: '2026-12-13' });
    const found = findFreeSlots([football, away, inset, birthday], ['a', 'b'], '2026-12-08', '2026-12-13', tz);
    expect(found.map((s) => `${s.date} ${s.kind}`)).toEqual(['2026-12-08 evening', '2026-12-11 evening', '2026-12-12 evening', '2026-12-13 day', '2026-12-13 evening']);
    expect(found.find((s) => s.date === '2026-12-11')!.alsoThatDay).toEqual(['Inset day']);
    expect(found.find((s) => s.date === '2026-12-13')!.alsoThatDay).toEqual([]); // someone else's birthday is not theirs
  });

  it('suggests ideas not done recently first, and different ones for different evenings', () => {
    const ideas = [
      idea({ id: 'recent', lastDone: '2026-12-01', timesDone: 3 }),
      idea({ id: 'never', createdAt: '2026-01-02T00:00:00.000Z' }),
      idea({ id: 'old', lastDone: '2026-03-01', timesDone: 1 }),
      idea({ id: 'older', lastDone: '2025-11-01', timesDone: 1 }),
      idea({ id: 'picnic', suits: 'day', createdAt: '2026-01-01T00:00:00.000Z' }),
    ];
    const ranked = rankIdeas(ideas, '2026-12-07');
    expect(ranked.map((i) => i.id)).toEqual(['picnic', 'never', 'older', 'old', 'recent']);
    const free = [
      { date: '2026-12-08', kind: 'evening' as const, alsoThatDay: [] },
      { date: '2026-12-09', kind: 'evening' as const, alsoThatDay: [] },
      { date: '2026-12-12', kind: 'day' as const, alsoThatDay: [] },
    ];
    expect(suggestIdeas(free, ranked).map((picks) => picks.map((i) => i.id))).toEqual([
      ['never', 'older'],
      ['old', 'recent'],
      ['picnic', 'never'],
    ]);
    expect(suggestIdeas(free, [])).toEqual([[], [], []]);
  });
});

describe('date nights: the list and the plan', () => {
  it('keeps the list of ideas (adults only) and marks them done', async () => {
    const { sam } = await family(t);
    const made = await t.api<DateIdea>('POST', '/api/occasions/date-ideas', { title: 'Film and a takeaway', setting: 'home', roughCost: 25, notes: 'Their pick' });
    expect(made.body).toMatchObject({ title: 'Film and a takeaway', setting: 'home', suits: 'either', roughCost: 25, lastDone: null, timesDone: 0 });
    const walk = (await t.api<DateIdea>('POST', '/api/occasions/date-ideas', { title: 'Long walk and a pub lunch', suits: 'day', lastDone: '2026-10-04' })).body;
    expect(walk).toMatchObject({ setting: 'out', suits: 'day', lastDone: '2026-10-04', timesDone: 1 });

    const done = await t.api<DateIdea>('POST', `/api/occasions/date-ideas/${made.body.id}/done`, {});
    expect(done.body).toMatchObject({ lastDone: '2026-12-07', timesDone: 1 });
    expect((await t.api<DateIdea>('POST', `/api/occasions/date-ideas/${walk.id}/done`, { date: '2026-09-01' })).body).toMatchObject({ lastDone: '2026-10-04', timesDone: 2 });
    expect((await t.api('POST', `/api/occasions/date-ideas/${walk.id}/done`, { date: '2027-01-01' })).status).toBe(400);
    // Not done recently comes first.
    expect((await t.api<DateIdea[]>('GET', '/api/occasions/date-ideas')).body.map((i) => i.title)).toEqual(['Long walk and a pub lunch', 'Film and a takeaway']);

    expect((await t.api<DateIdea>('PATCH', `/api/occasions/date-ideas/${made.body.id}`, { roughCost: 0, lastDone: null })).body).toMatchObject({ roughCost: 0, lastDone: null, timesDone: 0 });
    expect((await t.api('POST', '/api/occasions/date-ideas', { title: '' })).status).toBe(400);
    expect((await t.api('POST', '/api/occasions/date-ideas', { title: 'x', roughCost: -3 })).status).toBe(400);
    expect((await t.api('DELETE', `/api/occasions/date-ideas/${made.body.id}`)).body).toEqual({ ok: true });
    expect((await t.api('DELETE', `/api/occasions/date-ideas/${made.body.id}`)).status).toBe(404);

    for (const [method, url] of [['GET', '/api/occasions/date-ideas'], ['POST', '/api/occasions/date-ideas'], ['GET', '/api/occasions/date-nights?memberIds=a,b']] as const) {
      expect((await as(t, sam.cookie, method, url, method === 'POST' ? { title: 'x' } : undefined)).status).toBe(403);
    }
  });

  it('finds the evenings both people are free from the real calendar', async () => {
    const { alex, jo, sam } = await family(t);
    const event = (body: Record<string, unknown>) => t.api('POST', '/api/events', body);
    expect((await event({ title: 'Choir', start: '2026-12-08T19:30:00.000Z', end: '2026-12-08T21:00:00.000Z', memberIds: [jo.member.id] })).status).toBe(200);
    await event({ title: 'Swimming', start: '2026-12-09T18:30:00.000Z', end: '2026-12-09T19:30:00.000Z', memberIds: [sam.member.id] }); // not one of the two
    await event({ title: 'Parents’ evening', start: '2026-12-10T18:00:00.000Z', end: '2026-12-10T19:00:00.000Z', memberIds: [] }); // everyone
    await event({ title: 'Yoga', start: '2026-12-07T19:00:00.000Z', end: '2026-12-07T20:00:00.000Z', memberIds: [alex.member.id], rrule: 'FREQ=WEEKLY' });
    await t.api('POST', '/api/occasions/date-ideas', { title: 'Film night', setting: 'home' });
    await t.api('POST', '/api/occasions/date-ideas', { title: 'Tapas', lastDone: '2026-12-01' });

    const plan = await t.api<DateNightPlan>('GET', `/api/occasions/date-nights?memberIds=${alex.member.id},${jo.member.id}&days=8`);
    expect(plan.status).toBe(200);
    expect(plan.body).toMatchObject({ memberIds: [alex.member.id, jo.member.id], from: '2026-12-07', to: '2026-12-14', calendarAvailable: true });
    // 10:00 on Monday: tonight is still possible, but Yoga is on (and next Monday too).
    expect(plan.body.slots.map((s) => `${s.date} ${s.kind}`)).toEqual(['2026-12-09 evening', '2026-12-11 evening', '2026-12-12 day', '2026-12-12 evening', '2026-12-13 day', '2026-12-13 evening']);
    const first = plan.body.slots[0];
    expect(first).toMatchObject({ start: '2026-12-09T19:00:00.000Z', end: '2026-12-09T22:00:00.000Z' });
    expect(first.suggestions.map((s) => (s.kind === 'idea' ? s.idea.title : s.event.title))).toEqual(['Film night', 'Tapas']);
    // Jo's birthday on the 15th is outside the window; within it nothing all-day.
    expect(plan.body.slots.every((s) => s.alsoThatDay.length === 0)).toBe(true);
  });

  it('skips today once it is too late, and validates who and how far', async () => {
    const { alex, jo } = await family(t);
    const url = (q: string) => `/api/occasions/date-nights?${q}`;
    setClock(t, '2026-12-07T17:30:00.000Z');
    const plan = (await t.api<DateNightPlan>('GET', url(`memberIds=${alex.member.id},${jo.member.id}&days=2`))).body;
    expect(plan.slots.map((s) => `${s.date} ${s.kind}`)).toEqual(['2026-12-08 evening']);

    expect((await t.api('GET', url(`memberIds=${alex.member.id}`))).status).toBe(400);
    expect((await t.api('GET', url(`memberIds=${alex.member.id},${alex.member.id}`))).status).toBe(400);
    expect((await t.api('GET', url(`memberIds=${alex.member.id},nobody`))).status).toBe(400);
    expect((await t.api('GET', url(`memberIds=${alex.member.id},${jo.member.id}&days=0`))).status).toBe(400);
    expect((await t.api('GET', url(`memberIds=${alex.member.id},${jo.member.id}&days=400`))).status).toBe(400);
    expect((await t.api('GET', url(''))).status).toBe(400);
  });

  it('copes without the calendar or Discover, and mixes in what is on nearby when it can', async () => {
    const { alex, jo } = await family(t);
    const url = `/api/occasions/date-nights?memberIds=${alex.member.id},${jo.member.id}&days=3`;
    const nearbyEvent = (over: Partial<NearbyEvent>): NearbyEvent => ({ id: 'n1', source: 'ticketmaster', title: 'Comedy club', category: 'comedy', venue: 'The Stand', city: 'Bristol', distanceKm: 2, start: '2026-12-08T20:00:00.000Z', date: '2026-12-08', url: 'https://tickets.example/1', imageUrl: null, priceFrom: 18, priceTo: 25, currency: 'GBP', ...over });

    t.app.services.discover = {
      nearbyEvents: async () => [nearbyEvent({}), nearbyEvent({ id: 'n2', title: 'Matinee', start: '2026-12-08T14:00:00.000Z' }), nearbyEvent({ id: 'n3', title: 'Other day', date: '2026-12-20', start: '2026-12-20T20:00:00.000Z' })],
      deals: async () => [],
    };
    const withEvents = (await t.api<DateNightPlan>('GET', url)).body;
    const tuesday = withEvents.slots.find((s) => s.date === '2026-12-08')!;
    expect(tuesday.suggestions).toEqual([{ kind: 'event', event: { id: 'n1', title: 'Comedy club', category: 'comedy', venue: 'The Stand', time: '20:00', url: 'https://tickets.example/1', priceFrom: 18 } }]);
    expect(withEvents.slots.find((s) => s.date === '2026-12-07')!.suggestions).toEqual([]);

    // Discover failing must not break the page.
    t.app.services.discover = {
      nearbyEvents: async () => {
        throw new Error('network down');
      },
      deals: async () => [],
    };
    const failing = await t.api<DateNightPlan>('GET', url);
    expect(failing.status).toBe(200);
    expect(failing.body.slots).toHaveLength(3);

    // No Discover and no calendar at all: every evening looks free, and the plan says it could not check.
    t.app.services.discover = undefined;
    t.app.services.events = undefined;
    const blind = (await t.api<DateNightPlan>('GET', url)).body;
    expect(blind).toMatchObject({ calendarAvailable: false });
    expect(blind.slots.map((s) => s.date)).toEqual(['2026-12-07', '2026-12-08', '2026-12-09']);

    // A calendar that throws is treated the same way.
    t.app.services.events = {
      occurrences: () => {
        throw new Error('boom');
      },
    };
    expect((await t.api<DateNightPlan>('GET', url)).body.calendarAvailable).toBe(false);
  });
});

/* ───────────────────────────────── Bucket list ──────────────────────────────── */

describe('family bucket list', () => {
  it('lets everyone add and vote, children included; most hearts first', async () => {
    const { alex, jo, sam, kit } = await family(t);
    const lights = (await as<BucketListItem>(t, sam.cookie, 'POST', '/api/occasions/bucket', { title: 'See the northern lights', category: 'travel', targetSeason: 'winter', targetYear: 2027 })).body;
    expect(lights).toMatchObject({ title: 'See the northern lights', category: 'travel', suggestedBy: sam.member.id, votes: [sam.member.id], votedByMe: true, targetSeason: 'winter', targetYear: 2027, targetDate: null, doneOn: null });
    const camping = (await t.api<BucketListItem>('POST', '/api/occasions/bucket', { title: 'Camp in the garden', suggestedBy: kit.member.id })).body;
    expect(camping).toMatchObject({ category: 'other', suggestedBy: kit.member.id, votes: [alex.member.id] });

    await as(t, kit.cookie, 'POST', `/api/occasions/bucket/${camping.id}/vote`, { on: true });
    await as(t, kit.cookie, 'POST', `/api/occasions/bucket/${camping.id}/vote`, { on: true }); // twice is still one heart
    const voted = (await as<BucketListItem>(t, jo.cookie, 'POST', `/api/occasions/bucket/${camping.id}/vote`, { on: true })).body;
    expect(voted.votes.sort()).toEqual([alex.member.id, jo.member.id, kit.member.id].sort());
    expect((await t.api<BucketListItem[]>('GET', '/api/occasions/bucket')).body.map((b) => [b.title, b.votes.length, b.votedByMe])).toEqual([
      ['Camp in the garden', 3, true],
      ['See the northern lights', 1, false],
    ]);
    const unvoted = (await t.api<BucketListItem>('POST', `/api/occasions/bucket/${camping.id}/vote`, { on: false })).body;
    expect(unvoted).toMatchObject({ votedByMe: false });
    expect(unvoted.votes).toHaveLength(2);
    expect((await t.api('POST', `/api/occasions/bucket/${camping.id}/vote`, {})).status).toBe(400);
    expect((await as(t, sam.cookie, 'POST', '/api/occasions/bucket', { title: '' })).status).toBe(400);
    expect((await as(t, sam.cookie, 'POST', '/api/occasions/bucket', { title: 'x', category: 'nonsense' })).status).toBe(400);
  });

  it('lets adults change anything and children only what they suggested', async () => {
    const { sam, kit } = await family(t);
    const mine = (await as<BucketListItem>(t, sam.cookie, 'POST', '/api/occasions/bucket', { title: 'Build a den' })).body;
    expect((await as(t, kit.cookie, 'PATCH', `/api/occasions/bucket/${mine.id}`, { title: 'Kit’s den' })).status).toBe(403);
    expect((await as(t, kit.cookie, 'DELETE', `/api/occasions/bucket/${mine.id}`)).status).toBe(403);
    expect((await as<BucketListItem>(t, sam.cookie, 'PATCH', `/api/occasions/bucket/${mine.id}`, { title: 'Build a den in the woods', category: 'outdoors', suggestedBy: kit.member.id })).body).toMatchObject({
      title: 'Build a den in the woods',
      category: 'outdoors',
      suggestedBy: sam.member.id, // a child cannot hand it to someone else
    });
    expect((await t.api<BucketListItem>('PATCH', `/api/occasions/bucket/${mine.id}`, { notes: 'Take string' })).body.notes).toBe('Take string');
    expect((await t.api('PATCH', `/api/occasions/bucket/${mine.id}`, { suggestedBy: 'nobody' })).status).toBe(400);
    expect((await as(t, sam.cookie, 'DELETE', `/api/occasions/bucket/${mine.id}`)).body).toEqual({ ok: true });
    expect((await t.api('GET', '/api/occasions/bucket')).body).toEqual([]);
  });

  it('keeps one target: a date or a season; dated ones show in the agenda with reminders', async () => {
    const { sam } = await family(t);
    const item = (await as<BucketListItem>(t, sam.cookie, 'POST', '/api/occasions/bucket', { title: 'Go to the pantomime', targetDate: '2026-12-19' })).body;
    expect(item).toMatchObject({ targetDate: '2026-12-19', targetSeason: null });
    const agenda = (await t.api<AgendaItem[]>('GET', '/api/agenda?from=2026-12-07&to=2026-12-31')).body;
    expect(agenda.find((i) => i.id === `bucket:${item.id}`)).toMatchObject({ module: 'occasions', date: '2026-12-19', title: 'Go to the pantomime', icon: '⭐', url: '/occasions/bucket', remindDaysBefore: [7, 1], notifyKind: 'occasion', adultOnly: false, hiddenFrom: [] });

    const seasonal = (await t.api<BucketListItem>('PATCH', `/api/occasions/bucket/${item.id}`, { targetSeason: 'summer', targetYear: 2027 })).body;
    expect(seasonal).toMatchObject({ targetDate: null, targetSeason: 'summer', targetYear: 2027 });
    expect((await t.api<AgendaItem[]>('GET', '/api/agenda?from=2026-12-07&to=2027-12-31')).body.some((i) => i.id.startsWith('bucket:'))).toBe(false);
    const dated = (await t.api<BucketListItem>('PATCH', `/api/occasions/bucket/${item.id}`, { targetDate: '2027-01-09' })).body;
    expect(dated).toMatchObject({ targetDate: '2027-01-09', targetSeason: null, targetYear: null });
    expect((await t.api<BucketListItem>('PATCH', `/api/occasions/bucket/${item.id}`, { targetDate: null })).body).toMatchObject({ targetDate: null, targetSeason: null });
    expect((await t.api('PATCH', `/api/occasions/bucket/${item.id}`, { targetDate: '2027-02-30' })).status).toBe(400);
  });

  it('moves things to the done wall with the date, and back again', async () => {
    const { sam } = await family(t);
    const removeFor = vi.fn(() => 2);
    t.app.services.attachments = { removeFor, count: () => 0 };
    const a = (await as<BucketListItem>(t, sam.cookie, 'POST', '/api/occasions/bucket', { title: 'Fly a kite', targetDate: '2026-12-20' })).body;
    const b = (await t.api<BucketListItem>('POST', '/api/occasions/bucket', { title: 'Bake a giant cookie' })).body;
    const c = (await t.api<BucketListItem>('POST', '/api/occasions/bucket', { title: 'Sleep under the stars' })).body;

    const done = await as<BucketListItem>(t, sam.cookie, 'POST', `/api/occasions/bucket/${a.id}/done`, { date: '2026-12-05', notes: 'Windy and brilliant' });
    expect(done.body).toMatchObject({ doneOn: '2026-12-05', doneNotes: 'Windy and brilliant' });
    expect((await t.api<BucketListItem>('POST', `/api/occasions/bucket/${b.id}/done`, {})).body.doneOn).toBe('2026-12-07');
    expect((await t.api('POST', `/api/occasions/bucket/${c.id}/done`, { date: '2026-12-25' })).status).toBe(400);

    expect((await t.api<BucketListItem[]>('GET', '/api/occasions/bucket')).body.map((x) => x.title)).toEqual(['Sleep under the stars', 'Bake a giant cookie', 'Fly a kite']);
    // Done things no longer sit in the agenda.
    expect((await t.api<AgendaItem[]>('GET', '/api/agenda?from=2026-12-07&to=2026-12-31')).body.some((i) => i.id === `bucket:${a.id}`)).toBe(false);

    // Not done after all: the line about how it went is kept, in case it was a slip.
    expect((await t.api<BucketListItem>('DELETE', `/api/occasions/bucket/${a.id}/done`)).body).toMatchObject({ doneOn: null, doneNotes: 'Windy and brilliant' });
    expect((await t.api('DELETE', `/api/occasions/bucket/${a.id}`)).body).toEqual({ ok: true });
    expect(removeFor).not.toHaveBeenCalled(); // its photos wait with it in Recently deleted
    const waiting = (await t.api<DeletedItem[]>('GET', '/api/trash')).body.find((d) => d.recordId === a.id)!;
    expect((await t.api('DELETE', `/api/trash/${waiting.id}`)).status).toBe(200);
    expect(removeFor).toHaveBeenCalledWith('occasions.bucket', a.id); // and go when it is gone for good
    expect((await t.api('POST', '/api/occasions/bucket/no-such/done', {})).status).toBe(404);
  });
});

/* ───────────────────────────── Agenda and search ───────────────────────────── */

describe('agenda and search', () => {
  it('puts every occasion in the agenda for everyone, with its reminders', async () => {
    const { jo, sam, gran } = await family(t);
    await t.api('POST', '/api/occasions', { kind: 'anniversary', title: 'Wedding anniversary', date: '2015-01-10' });
    const agenda = (await as<AgendaItem[]>(t, sam.cookie, 'GET', '/api/agenda?from=2026-12-07&to=2027-03-31')).body.filter((i) => i.module === 'occasions');
    expect(agenda.map((i) => [i.date, i.icon, i.title, i.detail])).toEqual([
      ['2026-12-15', '🎂', "Jo's birthday", 'Turning 41'],
      ['2026-12-20', '🎂', "Gran's birthday", 'Turning 76'],
      ['2026-12-25', '🎄', 'Christmas', null],
      ['2027-01-10', '💍', 'Wedding anniversary', '12 years'],
      ['2027-03-14', '🎂', "Sam's birthday", 'Turning 9'],
    ]);
    expect(agenda[0]).toMatchObject({
      id: `occasion:birthday-m-${jo.member.id}:2026`,
      url: `/occasions/o/birthday-m-${jo.member.id}`,
      memberIds: [],
      adultOnly: false,
      hiddenFrom: [],
      remindDaysBefore: [21, 7, 1, 0],
      notifyKind: 'occasion',
      endDate: null,
      time: null,
    });
    expect(agenda[1].id).toBe(`occasion:birthday-p-${gran.id}:2026`);

    // A range across two years carries both Christmases, each with its own id.
    const two = t.app.registry.allAgenda('2026-12-01', '2027-12-31').filter((i) => i.title === 'Christmas');
    expect(two.map((i) => [i.id, i.date])).toEqual([
      ['occasion:christmas:2026', '2026-12-25'],
      ['occasion:christmas:2027', '2027-12-25'],
    ]);
    // Nothing outside the range.
    expect(t.app.registry.allAgenda('2026-12-16', '2026-12-19').filter((i) => i.module === 'occasions')).toEqual([]);
  });

  it('searches occasions, people, wishlists, the bucket list and date ideas', async () => {
    const { jo, sam } = await family(t);
    await as(t, sam.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Kite with a long tail' });
    await t.api('POST', '/api/occasions/bucket', { title: 'Fly a kite on the Downs' });
    await t.api('POST', '/api/occasions/date-ideas', { title: 'Kite festival for two' });
    await t.api('POST', '/api/occasions/gifts', { recipient: member(sam.member.id), name: 'Stunt kite', occasionId: 'christmas', hideFromChildren: false });

    const types = async (who: Person, q: string) => (await as<OccasionSearchResult[]>(t, who.cookie, 'GET', `/api/occasions/search?q=${q}`)).body.map((r) => r.type);
    expect(await types({ member: t.admin, cookie: t.cookie }, 'KITE')).toEqual(['gift', 'wishlist', 'bucket', 'date-idea']);
    expect(await types(jo, 'kite')).toEqual(['gift', 'wishlist', 'bucket', 'date-idea']);
    expect(await types(sam, 'kite')).toEqual(['wishlist', 'bucket']); // not the present for Sam, not the date idea
    const own = (await as<OccasionSearchResult[]>(t, sam.cookie, 'GET', '/api/occasions/search?q=kite')).body[0];
    expect(own).toMatchObject({ detail: 'On your wishlist', url: `/occasions/wishlists?who=${sam.member.id}` });
    expect(await types(jo, 'gran')).toEqual(['occasion', 'person']);
    expect(await types(jo, 'christ')).toEqual(['occasion']);
    expect(await types(jo, 'k')).toEqual([]); // too short to mean anything
  });
});

/* ─────────────────────────── Fixes after the privacy review ─────────────────────────── */

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
describe('files on presents and a child', () => {
  const inSearch = async (cookie: string) => (await as<{ hits: { title: string }[] }>(t, cookie, 'GET', '/api/search?q=photo')).body.hits.map((h) => h.title);
  const inActivity = async (cookie: string) => (await as<{ entries: { module: string; summary: string }[] }>(t, cookie, 'GET', '/api/activity?limit=100')).body.entries.filter((e) => e.module === 'attachments');
  const inBin = async (cookie: string) => (await as<{ title: string }[]>(t, cookie, 'GET', '/api/trash')).body.map((i) => i.title);
  const firstId = (res: { json(): unknown }) => (res.json() as { id: string }[])[0].id;

  it('are in no search, activity or Recently deleted unless the present is their own idea, lines written earlier included', async () => {
    const f = await family(t);
    const idea = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Scarf' })).body;
    const fileId = firstId(await uploadFile(t.cookie, 'occasions.gift', idea.id));
    // A line as an earlier version wrote it: nobody left out.
    t.app.db.prepare("UPDATE platform_activity SET hidden_from = '[]', adult_only = 0, at = '2026-01-01T09:00:00.000Z' WHERE module = 'attachments'").run();
    expect(await inActivity(f.sam.cookie)).toEqual([]);
    expect(await inSearch(f.sam.cookie)).toEqual([]);
    expect(await inActivity(f.jo.cookie)).toHaveLength(1); // grown-ups' logs are as they were

    expect((await t.api('DELETE', `/api/attachments/${fileId}`)).status).toBe(200);
    t.app.db.prepare("UPDATE platform_trash SET hidden_from = '[]' WHERE record_type = 'attachments.file'").run();
    t.app.db.prepare("UPDATE platform_activity SET hidden_from = '[]' WHERE module = 'attachments'").run();
    expect(await inBin(f.sam.cookie)).toEqual([]);
    expect(await inActivity(f.sam.cookie)).toEqual([]);
    expect(await inBin(t.cookie)).toEqual(['photo.png']);

    // The present goes too: still nothing for the child, while it waits and once it has gone for good.
    expect((await t.api('DELETE', `/api/occasions/gifts/${idea.id}`)).status).toBe(200);
    expect(await inBin(f.sam.cookie)).toEqual([]);
    expect(await inActivity(f.sam.cookie)).toEqual([]);
    expect(await inBin(t.cookie)).toContain('photo.png');
    for (const item of (await t.api<{ id: string }[]>('GET', '/api/trash')).body) await t.api('DELETE', `/api/trash/${item.id}`);
    expect(await inActivity(f.sam.cookie)).toEqual([]);
    expect((await inActivity(t.cookie)).length).toBeGreaterThan(0);
  });

  it('are all there on the child’s own idea, to see, find, delete and put back', async () => {
    // One child and a present for someone outside the household: nobody it has to be kept from.
    const sam = await join(t, { name: 'Sam', role: 'child' });
    const gran = (await t.api<OccasionPerson>('POST', '/api/occasions/people', { name: 'Gran' })).body;
    const mine = (await as<GiftIdea>(t, sam.cookie, 'POST', '/api/occasions/gifts', { recipient: person(gran.id), name: 'Drawing' })).body;
    const fileId = firstId(await uploadFile(sam.cookie, 'occasions.gift', mine.id));
    expect((await as(t, sam.cookie, 'GET', `/api/attachments/${fileId}/file`)).status).toBe(200);
    expect(await inSearch(sam.cookie)).toEqual(['photo.png']);
    expect(await inActivity(sam.cookie)).toHaveLength(1);

    expect((await as(t, sam.cookie, 'DELETE', `/api/attachments/${fileId}`)).status).toBe(200);
    expect(await inActivity(sam.cookie)).toHaveLength(2);
    const [item] = (await as<{ id: string; title: string }[]>(t, sam.cookie, 'GET', '/api/trash')).body;
    expect(item.title).toBe('photo.png');
    expect((await as(t, sam.cookie, 'POST', `/api/trash/${item.id}/restore`)).status).toBe(200);
    expect((await as(t, sam.cookie, 'GET', `/api/attachments/${fileId}`)).status).toBe(200);
  });

  it('are there for the child who added the idea, and not for another child, in a home with two', async () => {
    const f = await family(t);
    const mine = (await as<GiftIdea>(t, f.sam.cookie, 'POST', '/api/occasions/gifts', { recipient: person(f.gran.id), name: 'Drawing' })).body;
    const fileId = firstId(await uploadFile(f.sam.cookie, 'occasions.gift', mine.id));
    expect(await inSearch(f.sam.cookie)).toEqual(['photo.png']);
    expect(await inActivity(f.sam.cookie)).toHaveLength(1);
    expect((await as(t, f.sam.cookie, 'DELETE', `/api/attachments/${fileId}`)).status).toBe(200);
    expect(await inActivity(f.sam.cookie)).toHaveLength(2);
    expect(await inBin(f.kit.cookie)).toEqual([]);
    const [item] = (await as<{ id: string; title: string }[]>(t, f.sam.cookie, 'GET', '/api/trash')).body;
    expect(item.title).toBe('photo.png');
    expect((await as(t, f.sam.cookie, 'POST', `/api/trash/${item.id}/restore`)).status).toBe(200);
    expect(await inActivity(f.sam.cookie)).toHaveLength(3);
    expect(await inSearch(f.kit.cookie)).toEqual([]);
    expect(await inActivity(f.kit.cookie)).toEqual([]);
    expect(await inActivity(t.cookie)).toHaveLength(3);
  });

  it('keep their lines once removed for good as they were stored, and leave out those from before the update', async () => {
    const f = await family(t);
    const idea = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: person(f.gran.id), name: 'Scarf' })).body;
    const wish = (await t.api<{ id: string }>('POST', '/api/occasions/bucket', { title: 'See the sea' })).body;
    for (const [type, id] of [['occasions.gift', idea.id], ['occasions.bucket', wish.id]]) {
      const fileId = firstId(await uploadFile(t.cookie, type, id));
      expect((await t.api('DELETE', `/api/attachments/${fileId}`)).status).toBe(200);
    }
    for (const item of (await t.api<{ id: string }[]>('GET', '/api/trash')).body) expect((await t.api('DELETE', `/api/trash/${item.id}`)).status).toBe(200);
    // The bucket-list photo's two lines; nothing about the receipt.
    expect(await inActivity(f.sam.cookie)).toHaveLength(2);
    expect(await inActivity(t.cookie)).toHaveLength(4);
    t.app.db.prepare("UPDATE platform_activity SET at = '2026-01-01T09:00:00.000Z' WHERE module = 'attachments'").run();
    expect(await inActivity(f.sam.cookie)).toEqual([]);
    expect(await inActivity(t.cookie)).toHaveLength(4);
  });

  it('do not slow a child’s activity log when it holds thousands of lines about them', async () => {
    const f = await family(t);
    const idea = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: person(f.gran.id), name: 'Scarf' })).body;
    await uploadFile(t.cookie, 'occasions.gift', idea.id);
    const db = t.app.db;
    // Many presents, and many lines as an earlier version wrote them.
    db.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
       INSERT INTO occasions_gifts (id, recipient_type, recipient_id, name, created_at, updated_at)
       SELECT 'more-' || i, 'person', ?, 'Idea ' || i, '2026-01-01', '2026-01-01' FROM n`,
    ).run(f.gran.id);
    const columns = (db.prepare('PRAGMA table_info(platform_activity)').all() as { name: string }[]).map((c) => c.name);
    const copied = columns.map((c) => (c === 'id' ? "'copy-' || n.i" : c === 'adult_only' ? '0' : c === 'hidden_from' || c === 'member_ids' ? "'[]'" : c));
    db.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 6000)
       INSERT INTO platform_activity (${columns.join(', ')}) SELECT ${copied.join(', ')} FROM platform_activity, n WHERE module = 'attachments'`,
    );
    const started = performance.now();
    expect(await inActivity(f.sam.cookie)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

function uploadFile(cookie: string, ownerType: string, ownerId: string) {
  const boundary = '----occasions';
  const head = (name: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const payload = Buffer.concat([
    Buffer.from(head('ownerType', ownerType) + head('ownerId', ownerId) + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="photo.png"\r\nContent-Type: image/png\r\n\r\n`),
    PNG,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return t.app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` } });
}

describe('budgets: never visible to, or settable by, anyone they would buy presents for', () => {
  it('gives Jo exactly the same answers everywhere — occasions, costs, agenda and Money — whatever is budgeted for occasions about her', async () => {
    const f = await family(t);
    setClock(t, '2026-12-08T10:00:00.000Z');
    const mothers = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Mother’s Day', dateRule: 'mothers-day-uk', memberIds: [f.jo.member.id] })).body;
    const lunch = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Mum and Gran’s lunch', date: '2027-01-20', memberIds: [f.jo.member.id], personIds: [f.gran.id] })).body;
    // Things Jo may see, so the answers are not simply empty.
    await t.api('PUT', `/api/occasions/${lunch.id}/budget`, { recipient: person(f.gran.id), amount: 30 });
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: member(f.sam.member.id), amount: 50 });

    const routes = [
      '/api/occasions',
      '/api/occasions?includePast=1&includeHidden=1',
      `/api/occasions/${mothers.id}`,
      `/api/occasions/${mothers.id}/gifts`,
      `/api/occasions/${lunch.id}`,
      `/api/occasions/${lunch.id}/gifts`,
      '/api/occasions/christmas',
      '/api/occasions/christmas/gifts',
      '/api/occasions/gifts',
      '/api/occasions/people',
      '/api/occasions/wishlists',
      '/api/occasions/bucket',
      '/api/occasions/date-ideas',
      '/api/occasions/search?q=mother',
      '/api/occasions/search?q=lunch',
      '/api/costs',
      '/api/agenda',
      '/api/agenda?from=2026-12-01&to=2027-12-31',
      '/api/notifications',
      '/api/money/commitments',
      '/api/money/upcoming?days=120',
      '/api/money/running-costs',
      '/api/money/forecast',
      '/api/money/summary',
    ];
    const snapshot = async () => {
      const out: Record<string, unknown> = {};
      for (const url of routes) out[url] = await as(t, f.jo.cookie, 'GET', url);
      return out;
    };
    const before = await snapshot();
    for (const [url, res] of Object.entries(before)) expect((res as { status: number }).status, url).toBe(200);

    // An overall budget for an occasion about Jo alone would be Jo's budget: there is no such thing.
    expect((await t.api('PUT', `/api/occasions/${mothers.id}/budget`, { recipient: null, amount: 60 })).status).toBe(400);
    expect((await t.api<OccasionGiftsView>('PUT', `/api/occasions/${mothers.id}/budget`, { recipient: member(f.jo.member.id), amount: 60 })).body.groups[0].money).toMatchObject({ budget: 60 });
    // Jo gets "no such budget" — the same whether or not one is set — and cannot overwrite anything.
    expect((await as(t, f.jo.cookie, 'PUT', `/api/occasions/${mothers.id}/budget`, { recipient: null, amount: 500 })).status).toBe(404);
    // On an occasion about Jo and Gran the overall budget is for the others to see and set.
    const alexLunch = (await t.api<OccasionGiftsView>('PUT', `/api/occasions/${lunch.id}/budget`, { recipient: null, amount: 100 })).body;
    expect(alexLunch.overallBudget).toBe(100);
    const joPut = await as(t, f.jo.cookie, 'PUT', `/api/occasions/${lunch.id}/budget`, { recipient: null, amount: 500 });
    expect(joPut.status).toBe(404);
    expect((await as(t, f.jo.cookie, 'PUT', `/api/occasions/${lunch.id}/budget`, { recipient: null, amount: null })).status).toBe(404);
    expect((await t.api<OccasionGiftsView>('GET', `/api/occasions/${lunch.id}/gifts`)).body.overallBudget).toBe(100);
    // Presents for her too.
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'SECRET flowers', occasionId: mothers.id, price: 40, status: 'bought' });
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'SECRET lunch voucher', occasionId: lunch.id, price: 25 });

    const after = await snapshot();
    for (const url of routes) expect(after[url], url).toEqual(before[url]);
    expect(JSON.stringify(Object.values(after))).not.toMatch(/SECRET|"amount":(60|100)\b/);

    // The shared household costs carry only what every adult may see: Gran's £30, Sam's £50. The £100 lunch pot (the
    // voucher is only an idea) and the £60 for Jo less the £40 flowers bought go only as lines private to Alex and
    // hidden from Jo, which Money and /api/costs leave out for her altogether (her snapshot above did not change).
    const costs = t.app.registry.allCosts().filter((c) => c.module === 'occasions');
    expect(costs.filter((c) => !c.privateTo).map((c) => [c.label, c.amount, c.kind])).toEqual([
      ['Presents — Christmas', 50, 'allowance'],
      ['Presents — Mum and Gran’s lunch', 30, 'allowance'],
    ]);
    expect(costs.filter((c) => c.privateTo).map((c) => [c.label, c.amount, c.kind, c.privateTo])).toEqual([
      ['Presents — Mum and Gran’s lunch', 100, 'allowance', { memberIds: [f.alex.member.id], hiddenFrom: [f.jo.member.id] }],
      ['Presents — Mother’s Day', 20, 'allowance', { memberIds: [f.alex.member.id], hiddenFrom: [f.jo.member.id] }],
    ]);
  });

  it('still lets every grown-up see the family pot for Christmas, and the couple neither sees nor sets their anniversary’s', async () => {
    const f = await family(t);
    const anniversary = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'anniversary', title: 'Wedding anniversary', date: '2015-01-10', memberIds: [f.alex.member.id, f.jo.member.id] })).body;
    expect((await t.api('PUT', `/api/occasions/${anniversary.id}/budget`, { recipient: null, amount: 80 })).status).toBe(404);
    expect((await as(t, f.jo.cookie, 'PUT', `/api/occasions/${anniversary.id}/budget`, { recipient: null, amount: 80 })).status).toBe(404);
    // Each can still set the other's.
    expect((await t.api('PUT', `/api/occasions/${anniversary.id}/budget`, { recipient: member(f.jo.member.id), amount: 80 })).status).toBe(200);
    expect((await as<OccasionGiftsView>(t, f.jo.cookie, 'GET', `/api/occasions/${anniversary.id}/gifts`)).body.overall).toMatchObject({ budget: null });

    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: null, amount: 300 });
    expect((await as<OccasionGiftsView>(t, f.jo.cookie, 'GET', '/api/occasions/christmas/gifts')).body.overallBudget).toBe(300);
  });

  it('keeps budgets with their year: after Christmas the next one starts afresh and last year’s is kept as history', async () => {
    const f = await family(t);
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: member(f.sam.member.id), amount: 60 });
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: null, amount: 300 });
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Lego', occasionId: 'christmas', price: 20, status: 'given' });
    expect(t.app.registry.allCosts().filter((c) => c.module === 'occasions').map((c) => c.id)).toEqual(['budget:christmas:2026']);

    setClock(t, '2026-12-26T10:00:00.000Z'); // the date has passed
    const next = (await t.api<OccasionGiftsView>('GET', '/api/occasions/christmas/gifts')).body;
    expect(next.year).toBe(2027);
    expect(next.overallBudget).toBeNull();
    expect(next.groups.find((g) => g.name === 'Sam')!.money).toMatchObject({ budget: null });
    expect(next.occasion.gifts).toMatchObject({ budget: null });
    expect(t.app.registry.allCosts().filter((c) => c.module === 'occasions')).toEqual([]);

    const last = (await t.api<OccasionGiftsView>('GET', '/api/occasions/christmas/gifts?year=2026')).body;
    expect(last.overallBudget).toBe(300);
    expect(last.groups.find((g) => g.name === 'Sam')!.money).toMatchObject({ budget: 60, spent: 20 });

    // A new budget is for 2027 and leaves 2026 alone.
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: member(f.sam.member.id), amount: 70 });
    expect((await t.api<OccasionGiftsView>('GET', '/api/occasions/christmas/gifts')).body.groups.find((g) => g.name === 'Sam')!.money).toMatchObject({ budget: 70 });
    expect((await t.api<OccasionGiftsView>('GET', '/api/occasions/christmas/gifts?year=2026')).body.groups.find((g) => g.name === 'Sam')!.money).toMatchObject({ budget: 60 });
  });
});

describe('presents: fixes after review', () => {
  it('moves an idea carried over from last year into this year once it is bought', async () => {
    const f = await family(t);
    const bike = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Bike', occasionId: 'christmas', price: 180 })).body;
    expect(bike.year).toBe(2026);
    setClock(t, '2026-12-26T10:00:00.000Z');
    const bought = (await t.api<GiftIdea>('PATCH', `/api/occasions/gifts/${bike.id}`, { status: 'bought' })).body;
    expect(bought).toMatchObject({ year: 2027, status: 'bought', carriedOver: false });
    const now = (await t.api<OccasionGiftsView>('GET', '/api/occasions/christmas/gifts')).body;
    expect(now.groups.find((g) => g.name === 'Sam')!.gifts.map((g) => g.id)).toEqual([bike.id]);
    expect(now.overall).toMatchObject({ spent: 180 });
    expect(now.occasion.gifts).toMatchObject({ bought: 1, spent: 180 });
    expect((await t.api('GET', '/api/occasions/christmas/gifts?year=2026')).body.groups.flatMap((g: { gifts: GiftIdea[] }) => g.gifts)).toEqual([]);
    // Saying which year it is for still wins.
    const kite = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Kite', occasionId: 'christmas', year: 2026 })).body;
    expect((await t.api<GiftIdea>('PATCH', `/api/occasions/gifts/${kite.id}`, { status: 'given', year: 2026 })).body.year).toBe(2026);
  });

  it('shows children no prices except on their own ideas, and caps what they can put', async () => {
    const f = await family(t);
    const bday = `birthday-m-${f.jo.member.id}`;
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Scarf', price: 30, shop: 'Market', occasionId: bday });
    const own = await as<GiftIdea>(t, f.sam.cookie, 'POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Card', price: 2, occasionId: bday });
    expect(own.body.price).toBe(2);

    const prices = (list: GiftIdea[]) => Object.fromEntries(list.map((g) => [g.name, [g.price, g.shop]]));
    expect(prices((await as<GiftIdea[]>(t, f.sam.cookie, 'GET', '/api/occasions/gifts')).body)).toEqual({ Scarf: [null, 'Market'], Card: [2, ''] });
    const view = (await as<OccasionGiftsView>(t, f.sam.cookie, 'GET', `/api/occasions/${bday}/gifts`)).body;
    expect(prices(view.groups[0].gifts)).toEqual({ Scarf: [null, 'Market'], Card: [2, ''] });
    expect(prices((await as<GiftIdea[]>(t, f.kit.cookie, 'GET', '/api/occasions/gifts')).body)).toEqual({ Scarf: [null, 'Market'], Card: [null, ''] });
    expect(prices((await t.api<GiftIdea[]>('GET', '/api/occasions/gifts')).body)).toEqual({ Scarf: [30, 'Market'], Card: [2, ''] });

    expect((await as(t, f.sam.cookie, 'POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Car', price: 501 })).status).toBe(400);
    expect((await as(t, f.sam.cookie, 'PATCH', `/api/occasions/gifts/${own.body.id}`, { price: 600 })).status).toBe(400);
    expect((await as<GiftIdea>(t, f.sam.cookie, 'PATCH', `/api/occasions/gifts/${own.body.id}`, { price: 450 })).body.price).toBe(450);
  });

  it('hides a re-targeted present (and its receipt) from who it was for, and changing back hides it from the other', async () => {
    const f = await family(t);
    const gift = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Watch', occasionId: `birthday-m-${f.jo.member.id}`, hiddenFrom: [f.kit.member.id] })).body;
    expect((await uploadFile(t.cookie, 'occasions.gift', gift.id)).statusCode).toBe(200);
    const sees = async (who: Person) => (await as<GiftIdea[]>(t, who.cookie, 'GET', '/api/occasions/gifts')).body.map((g) => g.name);
    const receipt = (who: Person) => as(t, who.cookie, 'GET', `/api/attachments?ownerType=occasions.gift&ownerId=${gift.id}`);

    const moved = (await t.api<GiftIdea>('PATCH', `/api/occasions/gifts/${gift.id}`, { recipient: member(f.sam.member.id) })).body;
    expect(moved.hiddenFrom.sort()).toEqual([f.jo.member.id, f.kit.member.id].sort());
    expect(await sees(f.jo)).toEqual([]);
    expect((await receipt(f.jo)).status).toBe(404);
    expect(await sees(f.sam)).toEqual([]);

    const back = (await t.api<GiftIdea>('PATCH', `/api/occasions/gifts/${gift.id}`, { recipient: member(f.jo.member.id) })).body;
    expect(back.hiddenFrom.sort()).toEqual([f.kit.member.id, f.sam.member.id].sort());
    expect(await sees(f.sam)).toEqual([]);
    expect((await receipt(f.sam)).status).toBe(404);
    expect(await sees(f.jo)).toEqual([]);
  });

  it('tells the second person to tap "Bought" that it is already bought', async () => {
    const f = await family(t);
    const gift = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Lego', occasionId: 'christmas' })).body;
    expect((await t.api('PATCH', `/api/occasions/gifts/${gift.id}`, { status: 'bought' })).status).toBe(200);
    const second = await as(t, f.jo.cookie, 'PATCH', `/api/occasions/gifts/${gift.id}`, { status: 'bought' });
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ error: 'already_bought', message: 'Alex has already bought this' });
    // Moving it on (wrapping it) is fine, and so is the full editor, which says who bought it.
    expect((await as(t, f.jo.cookie, 'PATCH', `/api/occasions/gifts/${gift.id}`, { status: 'wrapped' })).status).toBe(200);
    expect((await as(t, f.jo.cookie, 'PATCH', `/api/occasions/gifts/${gift.id}`, { status: 'wrapped', buyerId: f.alex.member.id, notes: 'Under the stairs' })).status).toBe(200);
    // The recipient gets the usual "no such present".
    expect((await as(t, f.sam.cookie, 'PATCH', `/api/occasions/gifts/${gift.id}`, { status: 'bought' })).status).toBe(404);
  });

  it('gives a child the files of their own ideas only; grown-ups those of anything they can see', async () => {
    const f = await family(t);
    const bday = `birthday-m-${f.jo.member.id}`;
    const alexs = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Scarf', occasionId: bday })).body;
    const up = await uploadFile(t.cookie, 'occasions.gift', alexs.id);
    expect(up.statusCode).toBe(200);
    const fileId = (up.json() as { id: string }[])[0].id;

    // Sam can see Alex's present, but has no files of it.
    expect((await as<GiftIdea[]>(t, f.sam.cookie, 'GET', '/api/occasions/gifts')).body.map((g) => g.id)).toContain(alexs.id);
    expect((await as(t, f.sam.cookie, 'GET', `/api/attachments?ownerType=occasions.gift&ownerId=${alexs.id}`)).status).toBe(404);
    expect((await as(t, f.sam.cookie, 'GET', '/api/attachments/counts?ownerType=occasions.gift')).body).toEqual({});
    for (const url of [`/api/attachments/${fileId}`, `/api/attachments/${fileId}/file`, `/api/attachments/${fileId}/thumb`]) {
      expect((await as(t, f.sam.cookie, 'GET', url)).status).toBe(404);
    }
    expect((await as(t, f.sam.cookie, 'DELETE', `/api/attachments/${fileId}`)).status).toBe(404);
    expect((await as(t, f.sam.cookie, 'PATCH', `/api/attachments/${fileId}`, { name: 'mine.png' })).status).toBe(404);
    expect((await uploadFile(f.sam.cookie, 'occasions.gift', alexs.id)).statusCode).toBe(404);
    expect((await t.api('GET', `/api/attachments?ownerType=occasions.gift&ownerId=${alexs.id}`)).body).toHaveLength(1);

    // Sam's own idea: Sam can, Kit cannot, Jo (an adult) can.
    const sams = (await as<GiftIdea>(t, f.sam.cookie, 'POST', '/api/occasions/gifts', { recipient: member(f.alex.member.id), name: 'Drawing' })).body;
    const samUp = await uploadFile(f.sam.cookie, 'occasions.gift', sams.id);
    expect(samUp.statusCode).toBe(200);
    expect((await uploadFile(f.kit.cookie, 'occasions.gift', sams.id)).statusCode).toBe(404);
    expect((await as(t, f.sam.cookie, 'GET', '/api/attachments/counts?ownerType=occasions.gift')).body).toEqual({ [sams.id]: 1 });
    expect((await uploadFile(f.jo.cookie, 'occasions.gift', sams.id)).statusCode).toBe(200);
    expect((await as(t, f.sam.cookie, 'DELETE', `/api/attachments/${(samUp.json() as { id: string }[])[0].id}`)).status).toBe(200);

    // Bucket-list photos: everyone looks; the grown-ups and the child who suggested it change them.
    const alexIdea = (await t.api<BucketListItem>('POST', '/api/occasions/bucket', { title: 'Zip wire' })).body;
    const samIdea = (await as<BucketListItem>(t, f.sam.cookie, 'POST', '/api/occasions/bucket', { title: 'Den' })).body;
    expect((await uploadFile(f.sam.cookie, 'occasions.bucket', alexIdea.id)).statusCode).toBe(403);
    expect((await uploadFile(f.sam.cookie, 'occasions.bucket', samIdea.id)).statusCode).toBe(200);
    expect((await uploadFile(f.kit.cookie, 'occasions.bucket', samIdea.id)).statusCode).toBe(403);
    expect((await uploadFile(f.jo.cookie, 'occasions.bucket', samIdea.id)).statusCode).toBe(200);
    expect((await as(t, f.kit.cookie, 'GET', `/api/attachments?ownerType=occasions.bucket&ownerId=${samIdea.id}`)).body).toHaveLength(2);
  });
});

describe('occasions: fixes after review', () => {
  it('keeps an occasion’s notes from the person it is about and from wall displays', async () => {
    const f = await family(t);
    const display = await displayCookie(t);
    const mothers = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Mother’s Day', dateRule: 'mothers-day-uk', memberIds: [f.jo.member.id], notes: 'Surprise brunch at ten' })).body;
    expect(mothers.notes).toBe('Surprise brunch at ten');
    const notes = async (cookie: string) => {
      const one = (await as<OccasionView>(t, cookie, 'GET', `/api/occasions/${mothers.id}`)).body.notes;
      const listed = (await as<OccasionView[]>(t, cookie, 'GET', '/api/occasions')).body.find((o) => o.id === mothers.id)!.notes;
      return [one, listed];
    };
    expect(await notes(f.jo.cookie)).toEqual(['', '']);
    expect(await notes(display)).toEqual(['', '']);
    expect(await notes(t.cookie)).toEqual(['Surprise brunch at ten', 'Surprise brunch at ten']);
    // A note is for the grown-ups unless someone says otherwise: Sam (a child) does not get it either.
    expect(await notes(f.sam.cookie)).toEqual(['', '']);
    expect((await as<OccasionGiftsView>(t, f.jo.cookie, 'GET', `/api/occasions/${mothers.id}/gifts`)).body.occasion.notes).toBe('');
    expect((await as<OccasionSearchResult[]>(t, f.jo.cookie, 'GET', '/api/occasions/search?q=brunch')).body).toEqual([]);
    expect((await as<OccasionSearchResult[]>(t, f.sam.cookie, 'GET', '/api/occasions/search?q=brunch')).body).toEqual([]);
    expect((await as<OccasionSearchResult[]>(t, t.cookie, 'GET', '/api/occasions/search?q=brunch')).body).toHaveLength(1);
    // Jo editing the occasion cannot wipe (or learn) them.
    await as(t, f.jo.cookie, 'PATCH', `/api/occasions/${mothers.id}`, { notes: '', icon: '🌷' });
    expect((await t.api<OccasionView>('GET', `/api/occasions/${mothers.id}`)).body).toMatchObject({ notes: 'Surprise brunch at ten', icon: '🌷' });
  });

  it('does not put a wedding years ahead in the agenda before its day', async () => {
    await family(t);
    const wedding = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'anniversary', title: 'Our wedding', date: '2028-06-12' })).body;
    expect(wedding.nextDate).toBe('2028-06-12');
    const days = t.app.registry.allAgenda('2026-12-01', '2029-12-31').filter((i) => i.title === 'Our wedding').map((i) => i.date);
    expect(days).toEqual(['2028-06-12', '2029-06-12']);
  });

  it('marks household members’ birthdays as already on the calendar — and nothing else', async () => {
    const f = await family(t);
    setClock(t, '2026-12-08T10:00:00.000Z');
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Watch', occasionId: `birthday-m-${f.jo.member.id}` });
    const items = (await t.api<AgendaItem[]>('GET', '/api/agenda?from=2026-12-08&to=2026-12-31')).body.filter((i) => i.module === 'occasions');
    expect(items.map((i) => [i.title, i.onCalendar])).toEqual([
      ['1 present still to buy for Jo', false],
      ["Jo's birthday", true],
      ["Gran's birthday", false], // an added person: not on the family calendar
      ['Christmas', false],
    ]);
    // The calendar does show Jo's birthday itself.
    const events = (await t.api<EventOccurrence[]>('GET', '/api/events?from=2026-12-15&to=2026-12-15')).body;
    expect(events.some((e) => e.source === 'birthday' && e.title.includes('Jo'))).toBe(true);
  });

  it('keeps an occasion about someone who has left about nobody in particular, not everyone', async () => {
    const f = await family(t);
    const graduation = (await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Kit’s graduation', date: '2027-07-01', memberIds: [f.kit.member.id] })).body;
    expect(graduation.forEveryone).toBe(false);
    expect((await t.api('DELETE', `/api/members/${f.kit.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    tidyOccasions(t.app);
    const after = (await as<OccasionView>(t, f.jo.cookie, 'GET', `/api/occasions/${graduation.id}`)).body;
    expect(after).toMatchObject({ memberIds: [], personIds: [], forEveryone: false });
    expect(after.gifts).toMatchObject({ excludesYou: false });
    expect((await as<OccasionGiftsView>(t, f.jo.cookie, 'GET', `/api/occasions/${graduation.id}/gifts`)).body).toMatchObject({ groups: [], excludesYou: false });
    expect((t.app.db.prepare('SELECT member_ids FROM occasions_items WHERE id = ?').get(graduation.id) as { member_ids: string }).member_ids).toBe('[]');
    // Saving it unchanged from the editor (which sends the empty lists back) keeps it that way.
    expect((await t.api<OccasionView>('PATCH', `/api/occasions/${graduation.id}`, { title: 'Graduation', memberIds: [], personIds: [] })).body.forEveryone).toBe(false);
    // Christmas is about everyone, and an occasion with nobody named still is.
    expect((await t.api<OccasionView>('GET', '/api/occasions/christmas')).body.forEveryone).toBe(true);
    expect((await t.api<OccasionView>('POST', '/api/occasions', { kind: 'custom', title: 'Family day', date: '2027-05-01' })).body.forEveryone).toBe(true);
  });

  it('shows presents for a birthday with no date as any-time ideas, without its budget, until the date is back', async () => {
    const f = await family(t);
    const bday = `birthday-m-${f.sam.member.id}`;
    const gift = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Kite', occasionId: bday })).body;
    await t.api('PUT', `/api/occasions/${bday}/budget`, { recipient: member(f.sam.member.id), amount: 40 });
    await t.api('PATCH', `/api/members/${f.sam.member.id}`, { birthday: null });
    expect((await t.api<GiftIdea[]>('GET', '/api/occasions/gifts?occasionId=none')).body).toMatchObject([{ id: gift.id, occasionId: null, year: null }]);
    // Changing one while the date is missing leaves where it belongs alone.
    expect((await t.api<GiftIdea>('PATCH', `/api/occasions/gifts/${gift.id}`, { notes: 'The red one' })).body).toMatchObject({ occasionId: null, year: null });
    // Put the date back: the presents and the budget are as they were.
    await t.api('PATCH', `/api/members/${f.sam.member.id}`, { birthday: '2018-03-14' });
    const view = (await t.api<OccasionGiftsView>('GET', `/api/occasions/${bday}/gifts`)).body;
    expect(view.groups[0]).toMatchObject({ gifts: [{ id: gift.id, occasionId: bday }], money: { budget: 40 } });

    // The same for an added person.
    const granBday = `birthday-p-${f.gran.id}`;
    const slippers = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: person(f.gran.id), name: 'Slippers', occasionId: granBday })).body;
    await t.api('PUT', `/api/occasions/${granBday}/budget`, { recipient: person(f.gran.id), amount: 25 });
    await t.api('PATCH', `/api/occasions/people/${f.gran.id}`, { birthday: null });
    expect((await t.api<GiftIdea[]>('GET', '/api/occasions/gifts?occasionId=none')).body.map((g) => g.id)).toContain(slippers.id);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM occasions_budgets WHERE occasion_id = ?').get(granBday)).toEqual({ n: 0 });
  });

  it('shows nobody anything new when a member is removed', async () => {
    const f = await family(t);
    const sams = `birthday-m-${f.sam.member.id}`;
    // Presents for Sam hidden from Kit alone, from Kit and Jo, and an idea Kit added (hidden from the children).
    const a = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Hidden from Kit', occasionId: sams, hiddenFrom: [f.kit.member.id] })).body;
    const b = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Hidden from Kit and Jo', occasionId: sams, hiddenFrom: [f.kit.member.id, f.jo.member.id] })).body;
    const c = (await as<GiftIdea>(t, f.kit.cookie, 'POST', '/api/occasions/gifts', { recipient: member(f.jo.member.id), name: 'Kit’s idea for Jo', price: 5, buyerId: f.kit.member.id })).body;
    await t.api('PATCH', `/api/occasions/gifts/${c.id}`, { hideFromChildren: true });
    // Something for Kit, a budget for Kit, Kit's wishlist and a claim on it.
    await t.api('POST', '/api/occasions/gifts', { recipient: member(f.kit.member.id), name: 'For Kit', occasionId: 'christmas' });
    await t.api('PUT', '/api/occasions/christmas/budget', { recipient: member(f.kit.member.id), amount: 20 });
    const wish = (await as<WishlistItem>(t, f.kit.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Slime' })).body;
    await t.api('POST', `/api/occasions/wishlists/items/${wish.id}/claim`, {});

    const seen = async (who: Person) => (await as<GiftIdea[]>(t, who.cookie, 'GET', '/api/occasions/gifts')).body.map((g) => `${g.name}:${g.price}`).sort();
    const before = { sam: await seen(f.sam), jo: await seen(f.jo) };
    expect(before.sam).toEqual(['Slime:null']); // the claim on Kit's wishlist is not hidden from the children
    expect(before.jo).toEqual(['For Kit:null', 'Hidden from Kit:null', 'Slime:null']);

    expect((await t.api('DELETE', `/api/members/${f.kit.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    // Sam (the recipient) and Jo (still on a list) see no more than before; only what was for Kit has gone.
    expect(await seen(f.sam)).toEqual([]);
    expect(await seen(f.jo)).toEqual(['Hidden from Kit:null']);
    const alex = (await t.api<GiftIdea[]>('GET', '/api/occasions/gifts')).body;
    expect(alex.map((g) => g.name).sort()).toEqual(['Hidden from Kit', 'Hidden from Kit and Jo', 'Kit’s idea for Jo']);
    expect(alex.find((g) => g.id === a.id)!.hiddenFrom).toEqual([]);
    expect(alex.find((g) => g.id === b.id)!.hiddenFrom).toEqual([f.jo.member.id]);
    expect(alex.find((g) => g.id === c.id)).toMatchObject({ buyerId: null, createdBy: null, hideFromChildren: true, price: 5 });
    // A child who joins later still cannot see what was hidden from the children.
    const bea = await join(t, { name: 'Bea', role: 'child' });
    expect(await seen(bea)).toEqual(['Hidden from Kit and Jo:null', 'Hidden from Kit:null']);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM occasions_wishlist').get()).toEqual({ n: 0 });
    // Kit's budget is kept with the presents for Kit (archived), counted nowhere.
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM occasions_budgets').get()).toEqual({ n: 1 });
    expect((await t.api<OccasionGiftsView>('GET', '/api/occasions/christmas/gifts')).body.overall).toMatchObject({ budget: null });
  });

  it('clears the ids of someone who has left from the presents that stay', async () => {
    const f = await family(t);
    const idea = (await as<GiftIdea>(t, f.kit.cookie, 'POST', '/api/occasions/gifts', { recipient: member(f.sam.member.id), name: 'Bubbles', buyerId: f.kit.member.id })).body;
    await t.api('PATCH', `/api/occasions/gifts/${idea.id}`, { hiddenFrom: [f.kit.member.id, f.jo.member.id] });
    expect((await t.api('DELETE', `/api/members/${f.kit.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    tidyOccasions(t.app);
    expect(t.app.db.prepare('SELECT buyer_id, created_by, hidden_from FROM occasions_gifts WHERE id = ?').get(idea.id)).toEqual({ buyer_id: null, created_by: null, hidden_from: JSON.stringify([f.jo.member.id]) });
  });
});

describe('date nights, wishlists and the bucket list: fixes after review', () => {
  it('lists a few days with nobody named as "also that day" rather than ruling every evening out', () => {
    const holidays = occurrence({ allDay: true, title: 'School holidays', memberIds: [], start: '2026-12-19', end: '2027-01-03' });
    const found = findFreeSlots([holidays], ['a', 'b'], '2026-12-19', '2026-12-20', 'Europe/London');
    expect(found.map((s) => `${s.date} ${s.kind}`)).toEqual(['2026-12-19 day', '2026-12-19 evening', '2026-12-20 day', '2026-12-20 evening']);
    expect(found[0].alsoThatDay).toEqual(['School holidays']);
    // Named for one of them, it means they are away.
    const away = occurrence({ allDay: true, title: 'Ski trip', memberIds: ['b'], start: '2026-12-19', end: '2026-12-22' });
    expect(findFreeSlots([away], ['a', 'b'], '2026-12-19', '2026-12-20', 'Europe/London')).toEqual([]);
  });

  it('puts a date idea on the calendar as the caller, and forgets it when the entry goes', async () => {
    const f = await family(t);
    const idea = (await t.api<DateIdea>('POST', '/api/occasions/date-ideas', { title: 'Tapas', notes: 'Book a table' })).body;
    expect(idea).toMatchObject({ calendarEventId: null, calendarDate: null });
    const body = { date: '2026-12-09', start: '2026-12-09T19:00:00.000Z', end: '2026-12-09T22:00:00.000Z', memberIds: [f.alex.member.id, f.jo.member.id] };
    expect((await as(t, f.sam.cookie, 'POST', `/api/occasions/date-ideas/${idea.id}/calendar`, body)).status).toBe(403);
    const added = await t.api<DateIdea>('POST', `/api/occasions/date-ideas/${idea.id}/calendar`, body);
    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({ calendarDate: '2026-12-09' });
    const eventId = added.body.calendarEventId!;
    const event = (await t.api<CalendarEvent>('GET', `/api/events/${eventId}`)).body;
    // A reminder the evening before (19:00 on the 8th is 24 hours ahead).
    // The family calendar is read by the children and the wall display: the idea's notes are not copied onto it.
    expect(event).toMatchObject({ title: 'Tapas', description: '', memberIds: [f.alex.member.id, f.jo.member.id], reminders: [1440], createdBy: f.alex.member.id });
    expect((await t.api<DateIdea[]>('GET', '/api/occasions/date-ideas')).body[0]).toMatchObject({ calendarEventId: eventId, calendarDate: '2026-12-09' });
    expect((await t.api('POST', `/api/occasions/date-ideas/${idea.id}/calendar`, { ...body, date: '2026-12-01' })).status).toBe(400);

    // Taking it off removes the entry too.
    expect((await t.api<DateIdea>('DELETE', `/api/occasions/date-ideas/${idea.id}/calendar`)).body).toMatchObject({ calendarEventId: null, calendarDate: null });
    expect((await t.api('GET', `/api/events/${eventId}`)).status).toBe(404);

    // Deleted from the calendar itself: the idea lets go of it.
    const again = (await t.api<DateIdea>('POST', `/api/occasions/date-ideas/${idea.id}/calendar`, body)).body;
    expect((await t.api('DELETE', `/api/events/${again.calendarEventId}`)).status).toBe(200);
    expect((await t.api<DateIdea[]>('GET', '/api/occasions/date-ideas')).body[0]).toMatchObject({ calendarEventId: null, calendarDate: null });
    expect(t.app.db.prepare('SELECT event_id FROM occasions_date_ideas WHERE id = ?').get(idea.id)).toEqual({ event_id: null });
  });

  it('a move the calendar refuses leaves the original entry where it was, still linked', async () => {
    const f = await family(t);
    const idea = (await t.api<DateIdea>('POST', '/api/occasions/date-ideas', { title: 'Tapas' })).body;
    const both = [f.alex.member.id, f.jo.member.id];
    const evening = (date: string) => ({ date, start: `${date}T19:00:00.000Z`, end: `${date}T22:00:00.000Z` });
    const eventId = (await t.api<DateIdea>('POST', `/api/occasions/date-ideas/${idea.id}/calendar`, { ...evening('2026-12-09'), memberIds: both })).body.calendarEventId!;
    expect(eventId).toBeTruthy();
    const tapas = async () => (await t.api<EventOccurrence[]>('GET', '/api/events?from=2026-12-01&to=2026-12-31')).body.filter((e) => e.title === 'Tapas');
    const binned = async () => (await t.api<DeletedItem[]>('GET', '/api/trash')).body.filter((d) => d.recordId === eventId);

    // Jo leaves; moving it with the old list of people is refused...
    expect((await t.api('DELETE', `/api/members/${f.jo.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    const refused = await t.api('POST', `/api/occasions/date-ideas/${idea.id}/calendar`, { ...evening('2026-12-10'), memberIds: both });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
    // ...and nothing has changed: the entry is still on the 9th, not in Recently deleted, and the idea still points at it.
    expect(await binned()).toEqual([]);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${eventId}`)).body).toMatchObject({ id: eventId, start: '2026-12-09T19:00:00.000Z' });
    expect((await tapas()).map((e) => e.id)).toEqual([eventId]);
    expect((await t.api<DateIdea[]>('GET', '/api/occasions/date-ideas')).body[0]).toMatchObject({ calendarEventId: eventId, calendarDate: '2026-12-09' });

    // A move that works leaves exactly one entry, on the new evening, linked.
    const moved = await t.api<DateIdea>('POST', `/api/occasions/date-ideas/${idea.id}/calendar`, { ...evening('2026-12-10'), memberIds: [f.alex.member.id] });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ calendarDate: '2026-12-10' });
    expect((await tapas()).map((e) => [e.id, e.start])).toEqual([[moved.body.calendarEventId, '2026-12-10T19:00:00.000Z']]);
  });

  it('two adds at once on the same idea make one entry', async () => {
    const f = await family(t);
    const idea = (await t.api<DateIdea>('POST', '/api/occasions/date-ideas', { title: 'Bowling' })).body;
    const body = { date: '2026-12-09', start: '2026-12-09T19:00:00.000Z', end: '2026-12-09T22:00:00.000Z', memberIds: [f.alex.member.id, f.jo.member.id] };
    const [a, b] = await Promise.all([
      t.api<DateIdea>('POST', `/api/occasions/date-ideas/${idea.id}/calendar`, body),
      as<DateIdea>(t, f.jo.cookie, 'POST', `/api/occasions/date-ideas/${idea.id}/calendar`, body),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const live = (await t.api<EventOccurrence[]>('GET', '/api/events?from=2026-12-01&to=2026-12-31')).body.filter((e) => e.title === 'Bowling');
    expect(live).toHaveLength(1);
    expect((await t.api<DateIdea[]>('GET', '/api/occasions/date-ideas')).body.find((i) => i.id === idea.id)!.calendarEventId).toBe(live[0].id);
  });

  it('tells the people getting a wishlist item when it changes or goes — never the owner', async () => {
    const f = await family(t);
    const send = stubNotify(t);
    const item = (await as<WishlistItem>(t, f.jo.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Headphones', price: 199 })).body;
    await t.api('POST', `/api/occasions/wishlists/items/${item.id}/claim`, {});
    const unclaimed = (await as<WishlistItem>(t, f.jo.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Socks' })).body;

    await as(t, f.jo.cookie, 'PATCH', `/api/occasions/wishlists/items/${item.id}`, { want: 3 }); // nothing a buyer needs to know
    expect(send).not.toHaveBeenCalled();
    await as(t, f.jo.cookie, 'PATCH', `/api/occasions/wishlists/items/${item.id}`, { title: 'Headphones (black)' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ kind: 'occasion', title: "“Headphones (black)” changed on Jo's wishlist", memberIds: [f.alex.member.id] });
    await as(t, f.jo.cookie, 'PATCH', `/api/occasions/wishlists/items/${unclaimed.id}`, { title: 'Wool socks' });
    expect(send).toHaveBeenCalledTimes(1);
    await as(t, f.jo.cookie, 'DELETE', `/api/occasions/wishlists/items/${item.id}`);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toMatchObject({ title: "“Headphones (black)” is off Jo's wishlist", memberIds: [f.alex.member.id] });
    for (const [n] of send.mock.calls) {
      expect(n.memberIds).not.toContain(f.jo.member.id);
      expect(n.memberIds!.length).toBeGreaterThan(0);
    }
  });

  it('lets only grown-ups and whoever suggested it tick a bucket-list item off or back on, keeping the note', async () => {
    const f = await family(t);
    const mine = (await as<BucketListItem>(t, f.sam.cookie, 'POST', '/api/occasions/bucket', { title: 'Den' })).body;
    const alexs = (await t.api<BucketListItem>('POST', '/api/occasions/bucket', { title: 'Zip wire' })).body;
    expect((await as(t, f.kit.cookie, 'POST', `/api/occasions/bucket/${mine.id}/done`, {})).status).toBe(403);
    expect((await as(t, f.sam.cookie, 'POST', `/api/occasions/bucket/${alexs.id}/done`, {})).status).toBe(403);
    expect((await t.api<BucketListItem>('POST', `/api/occasions/bucket/${alexs.id}/done`, { notes: 'Terrifying' })).body.doneNotes).toBe('Terrifying');
    expect((await as(t, f.sam.cookie, 'DELETE', `/api/occasions/bucket/${alexs.id}/done`)).status).toBe(403);
    expect((await t.api<BucketListItem[]>('GET', '/api/occasions/bucket')).body.find((b) => b.id === alexs.id)).toMatchObject({ doneOn: '2026-12-07', doneNotes: 'Terrifying' });
    expect((await as<BucketListItem>(t, f.sam.cookie, 'POST', `/api/occasions/bucket/${mine.id}/done`, { notes: 'Cosy' })).body.doneOn).toBe('2026-12-07');
    expect((await as<BucketListItem>(t, f.sam.cookie, 'DELETE', `/api/occasions/bucket/${mine.id}/done`)).body).toMatchObject({ doneOn: null, doneNotes: 'Cosy' });
  });

  it('sends reminders for a date a child picked to the grown-ups only, until one of them agrees it', async () => {
    const f = await family(t);
    const send = stubNotify(t);
    const item = (await as<BucketListItem>(t, f.sam.cookie, 'POST', '/api/occasions/bucket', { title: 'Pantomime', targetDate: '2026-12-08' })).body;
    expect(item.targetConfirmed).toBe(false);
    const agendaItem = () => t.app.registry.allAgenda('2026-12-07', '2026-12-31').find((i) => i.id === `bucket:${item.id}`)!;
    expect(agendaItem().memberIds.sort()).toEqual([f.alex.member.id, f.jo.member.id].sort());
    // Everyone still sees it in the agenda, children included.
    expect((await as<AgendaItem[]>(t, f.kit.cookie, 'GET', '/api/agenda?from=2026-12-07&to=2026-12-31')).body.some((i) => i.id === `bucket:${item.id}`)).toBe(true);
    await t.app.registry.sendDueReminders(new Date('2026-12-07T10:00:00.000Z'));
    const reminder = send.mock.calls.map(([n]) => n).find((n) => n.title.includes('Pantomime'))!;
    expect(reminder.memberIds!.sort()).toEqual([f.alex.member.id, f.jo.member.id].sort());

    // A child changing other things keeps it waiting; a grown-up setting the date agrees it.
    expect((await as<BucketListItem>(t, f.sam.cookie, 'PATCH', `/api/occasions/bucket/${item.id}`, { notes: 'Oh no it isn’t' })).body.targetConfirmed).toBe(false);
    expect((await t.api<BucketListItem>('PATCH', `/api/occasions/bucket/${item.id}`, { targetDate: '2026-12-08' })).body.targetConfirmed).toBe(true);
    expect(agendaItem().memberIds).toEqual([]);
    // A grown-up's own date needs nobody's say-so.
    expect((await t.api<BucketListItem>('POST', '/api/occasions/bucket', { title: 'Ice skating', targetDate: '2026-12-20' })).body.targetConfirmed).toBe(true);
  });
});
