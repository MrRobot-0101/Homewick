/**
 * Notes with their own visibility, the children's price limit, the archive of presents for people who have
 * left, and the area's use of the household activity log, Recently deleted and search.
 */
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CostItem, DeletedItem, FormerMemberArchive, GiftIdea, Member, MoneyBudgetMonth, OccasionNote, OccasionsSettings, OccasionView, SearchHit } from '@hearth/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { allRoutes, fillPath } from '../../test/scenario-kit.js';
import { occasionCostLines } from './index.js';
import { migrations, occasionsState } from './state.js';

const NOW = '2026-12-07T10:00:00.000Z';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
interface Person {
  member: Member;
  cookie: string;
}

async function as<T = any>(t: TestApp, cookie: string, method: Method, url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T, raw: res.body };
}

async function ok<T = any>(t: TestApp, cookie: string, method: Method, url: string, body?: unknown): Promise<T> {
  const res = await as<T>(t, cookie, method, url, body);
  if (res.status !== 200) throw new Error(`${method} ${url} → ${res.status} ${res.raw}`);
  return res.body;
}

async function displayCookie(t: TestApp): Promise<string> {
  const link = await t.api<{ url: string }>('POST', '/api/auth/display-links', { name: 'Kitchen' });
  const login = await t.app.inject({ method: 'GET', url: link.body.url.replace(/^https?:\/\/[^/]+/, '') });
  const session = login.cookies.find((c) => c.name === 'hearth_session');
  return `hearth_session=${session!.value}`;
}

const member = (id: string) => ({ type: 'member' as const, id });

let t: TestApp;
let alex: Person;
let jo: Person;
let sam: Person;
let kit: Person;
let wall: string;

beforeEach(async () => {
  t = await createTestApp();
  occasionsState(t.app).now = () => new Date(NOW);
  alex = { member: t.admin, cookie: t.cookie };
  jo = await t.addMember({ name: 'Jo', role: 'adult' });
  sam = await t.addMember({ name: 'Sam', role: 'child' });
  kit = await t.addMember({ name: 'Kit', role: 'child' });
  wall = await displayCookie(t);
});

afterEach(async () => {
  await t.close();
});

/* ─────────────────────────────────── Notes ─────────────────────────────────── */

describe('notes: who may read each one', () => {
  async function threeNotes() {
    const everyone = await ok<OccasionNote>(t, alex.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'Carols at six', visibility: 'everyone' });
    const adults = await ok<OccasionNote>(t, alex.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'Stockings in the airing cupboard' });
    const notJo = await ok<OccasionNote>(t, alex.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'Jo’s bike is at Gran’s', visibility: 'adults-except', aboutIds: [jo.member.id] });
    return { everyone, adults, notJo };
  }

  it('is grown-ups only unless said otherwise, and an "all but" note is kept from the person it is about', async () => {
    const { everyone, adults, notJo } = await threeNotes();
    expect(adults.visibility).toBe('adults');
    expect(notJo).toMatchObject({ visibility: 'adults-except', aboutIds: [jo.member.id] });

    const texts = async (cookie: string) => (await ok<OccasionNote[]>(t, cookie, 'GET', '/api/occasions/christmas/notes')).map((n) => n.text).sort();
    expect(await texts(alex.cookie)).toEqual(['Carols at six', 'Jo’s bike is at Gran’s', 'Stockings in the airing cupboard']);
    expect(await texts(jo.cookie)).toEqual(['Carols at six', 'Stockings in the airing cupboard']);
    expect(await texts(sam.cookie)).toEqual(['Carols at six']);
    expect(await texts(wall)).toEqual([]);
    expect((await as(t, '', 'GET', '/api/occasions/christmas/notes')).status).toBe(401);

    // The occasion itself carries the same list (and no hidden text anywhere in it).
    const forJo = await as<OccasionView>(t, jo.cookie, 'GET', '/api/occasions/christmas');
    expect(forJo.raw).not.toContain('bike');
    expect(forJo.body.notesList?.map((n) => n.id).sort()).toEqual([everyone.id, adults.id].sort());
    const forSam = await as(t, sam.cookie, 'GET', '/api/occasions/christmas');
    expect(forSam.raw).not.toContain('Stockings');
    expect(forSam.raw).not.toContain('bike');
    const onWall = await as(t, wall, 'GET', '/api/occasions');
    expect(onWall.raw).not.toContain('Carols');

    // A hidden note answers exactly like one that never existed, for reading, changing and deleting.
    for (const [method, body] of [['PATCH', { text: 'x' }], ['DELETE', undefined]] as const) {
      const real = await as(t, jo.cookie, method, `/api/occasions/notes/${notJo.id}`, body);
      const fake = await as(t, jo.cookie, method, '/api/occasions/notes/nope0000', body);
      expect({ s: real.status, b: real.body }).toEqual({ s: fake.status, b: fake.body });
    }
    // Children and the wall cannot write notes at all.
    expect((await as(t, sam.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'hi', visibility: 'everyone' })).status).toBe(403);
    expect((await as(t, sam.cookie, 'PATCH', `/api/occasions/notes/${everyone.id}`, { text: 'hi' })).status).toBe(403);
    expect((await as(t, wall, 'POST', '/api/occasions/christmas/notes', { text: 'hi' })).status).toBe(403);
  });

  it('validates who a note is kept from, and never hides a note from the person writing it', async () => {
    expect((await as(t, alex.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'x', visibility: 'adults-except' })).status).toBe(400);
    expect((await as(t, alex.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'x', visibility: 'adults-except', aboutIds: ['nobody'] })).status).toBe(400);
    expect((await as(t, alex.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'x', visibility: 'adults-except', aboutIds: [alex.member.id] })).status).toBe(400);
    const both = await ok<OccasionNote>(t, alex.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'y', visibility: 'adults-except', aboutIds: [alex.member.id, jo.member.id] });
    expect(both.aboutIds).toEqual([jo.member.id]);
  });

  it('keeps an occasion’s notes from the people it is about; they cannot write any either', async () => {
    const anniversary = await ok<OccasionView>(t, alex.cookie, 'POST', '/api/occasions', {
      kind: 'anniversary', title: 'Kit’s first school day', date: '2025-09-04', memberIds: [kit.member.id],
    });
    await ok(t, alex.cookie, 'POST', `/api/occasions/${anniversary.id}/notes`, { text: 'Photo book', visibility: 'everyone' });
    expect(await ok(t, kit.cookie, 'GET', `/api/occasions/${anniversary.id}/notes`)).toEqual([]);
    expect((await ok<OccasionNote[]>(t, sam.cookie, 'GET', `/api/occasions/${anniversary.id}/notes`)).map((n) => n.text)).toEqual(['Photo book']);
    const birthday = `birthday-m-${jo.member.id}`;
    await t.api('PATCH', `/api/members/${jo.member.id}`, { birthday: '1985-12-15' });
    expect((await as(t, jo.cookie, 'POST', `/api/occasions/${birthday}/notes`, { text: 'mine' })).status).toBe(400);
  });

  it('turns an opened-up note into a change everybody can see, and writes no note text to the activity log', async () => {
    const { adults, notJo } = await threeNotes();
    await ok(t, alex.cookie, 'PATCH', `/api/occasions/notes/${adults.id}`, { visibility: 'everyone' });
    expect((await ok<OccasionNote[]>(t, sam.cookie, 'GET', '/api/occasions/christmas/notes')).map((n) => n.text)).toContain('Stockings in the airing cupboard');
    // Jo's own activity shows nothing about the note kept from her, and nobody's shows any note's words.
    const lines = async (cookie: string) => JSON.stringify((await ok<{ entries: { recordId: string }[] }>(t, cookie, 'GET', '/api/activity?limit=200')).entries);
    expect(await lines(jo.cookie)).not.toContain(notJo.id);
    expect(await lines(alex.cookie)).toContain(notJo.id);
    for (const cookie of [alex.cookie, jo.cookie, sam.cookie]) {
      const text = await lines(cookie);
      for (const words of ['Carols', 'Stockings', 'bike']) expect(text).not.toContain(words);
    }
    // Sam (a child) sees no line about the grown-ups-only note's creation.
    expect(await lines(sam.cookie)).not.toContain(notJo.id);
  });

  it('keeps the old "notes" field working, as the grown-ups’ note', async () => {
    await ok(t, alex.cookie, 'PATCH', '/api/occasions/christmas', { notes: 'Turkey from Dawsons' });
    expect((await ok<OccasionView>(t, jo.cookie, 'GET', '/api/occasions/christmas')).notes).toBe('Turkey from Dawsons');
    expect((await ok<OccasionView>(t, sam.cookie, 'GET', '/api/occasions/christmas')).notes ?? '').toBe('');
    const list = await ok<OccasionNote[]>(t, alex.cookie, 'GET', '/api/occasions/christmas/notes');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ text: 'Turkey from Dawsons', visibility: 'adults' });
  });
});

describe('migration occasions-003: existing notes become grown-ups only', () => {
  it('copies every non-empty note across as "adults", leaves the old columns alone and drops nothing', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE members (id TEXT PRIMARY KEY)');
    for (const m of migrations.slice(0, 2)) db.exec(m.sql);
    db.prepare("INSERT INTO occasions_overrides (occasion_id, notes) VALUES ('christmas', 'Hide the PS5 in the loft'), ('easter', '  ')").run();
    db.prepare(
      "INSERT INTO occasions_items (id, kind, title, icon, date, notes, created_by, created_at) VALUES ('a1', 'anniversary', 'Wedding', 'ring', '2010-06-12', 'Book the restaurant', 'm1', '2024-01-01T00:00:00.000Z'), ('a2', 'custom', 'Other', 'star', '2010-06-12', '', NULL, '2024-01-01T00:00:00.000Z')",
    ).run();
    const before = db.prepare('SELECT * FROM occasions_overrides ORDER BY occasion_id').all();
    db.exec(migrations.find((m) => m.id === 'occasions-003-notes-settings-archive')!.sql);
    const notes = db.prepare('SELECT occasion_id, text, visibility, about_ids, slot, created_by FROM occasions_notes ORDER BY occasion_id').all();
    expect(notes).toEqual([
      { occasion_id: 'a1', text: 'Book the restaurant', visibility: 'adults', about_ids: '[]', slot: 'main', created_by: 'm1' },
      { occasion_id: 'christmas', text: 'Hide the PS5 in the loft', visibility: 'adults', about_ids: '[]', slot: 'main', created_by: null },
    ]);
    expect(db.prepare('SELECT * FROM occasions_overrides ORDER BY occasion_id').all()).toEqual(before);
    expect(db.prepare('SELECT count(*) AS n FROM occasions_items').get()).toEqual({ n: 2 });
    // Only additions: no DROP, DELETE or UPDATE in the migration.
    expect(migrations.find((m) => m.id === 'occasions-003-notes-settings-archive')!.sql).not.toMatch(/\b(DROP|DELETE|UPDATE)\b/);
  });
});

/* ─────────────────────────── The children's price limit ─────────────────────────── */

describe('settings: the children’s price limit for present ideas', () => {
  it('starts at £500, is changed by grown-ups only, and is what a child’s idea is checked against', async () => {
    expect(await ok<OccasionsSettings>(t, sam.cookie, 'GET', '/api/occasions/settings')).toEqual({ childPriceLimit: 500 });
    expect((await as(t, wall, 'GET', '/api/occasions/settings')).status).toBe(403);
    expect((await as(t, '', 'GET', '/api/occasions/settings')).status).toBe(401);
    expect((await as(t, sam.cookie, 'PUT', '/api/occasions/settings', { childPriceLimit: 9999 })).status).toBe(403);
    expect((await as(t, wall, 'PUT', '/api/occasions/settings', { childPriceLimit: 9999 })).status).toBe(403);
    for (const bad of [-1, 10.5, 10001, 'lots']) expect((await as(t, jo.cookie, 'PUT', '/api/occasions/settings', { childPriceLimit: bad })).status, String(bad)).toBe(400);

    expect(await ok(t, jo.cookie, 'PUT', '/api/occasions/settings', { childPriceLimit: 40 })).toEqual({ childPriceLimit: 40 });
    const idea = (price: number) => as<GiftIdea>(t, sam.cookie, 'POST', '/api/occasions/gifts', { recipient: member(jo.member.id), name: 'Mug', price });
    const tooDear = await idea(40.01);
    expect(tooDear.status).toBe(400);
    expect(tooDear.raw).toContain('£40');
    expect((await idea(40)).status).toBe(200);
    // Grown-ups are not limited by it.
    expect((await as(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: member(jo.member.id), name: 'Bike', price: 400 })).status).toBe(200);

    // The change is in the grown-ups' activity, not the children's.
    const forJo = JSON.stringify(await ok(t, jo.cookie, 'GET', '/api/activity?limit=50'));
    expect(forJo).toContain('price limit');
    expect(JSON.stringify(await ok(t, sam.cookie, 'GET', '/api/activity?limit=50'))).not.toContain('price limit');
  });
});

/* ───────────────────────────── People who have left ───────────────────────────── */

describe('archive: presents for someone who has left are kept, and can be deleted for good', () => {
  async function kitLeaves() {
    const open = await ok<GiftIdea>(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: member(kit.member.id), name: 'Scooter', price: 45, occasionId: 'christmas' });
    const keptFromJo = await ok<GiftIdea>(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: member(kit.member.id), name: 'Drone', price: 80, occasionId: 'christmas', hiddenFrom: [jo.member.id] });
    await ok(t, alex.cookie, 'PUT', '/api/occasions/christmas/budget', { recipient: member(kit.member.id), amount: 150 });
    await ok(t, alex.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'Kit’s scooter is in the shed', visibility: 'adults-except', aboutIds: [kit.member.id] });
    await ok(t, alex.cookie, 'POST', '/api/occasions/christmas/notes', { text: 'Carols at six', visibility: 'everyone' });
    const kitId = kit.member.id;
    expect((await as(t, jo.cookie, 'DELETE', `/api/members/${kitId}`)).status).toBe(403);
    await ok(t, alex.cookie, 'DELETE', `/api/members/${kitId}`);
    return { open, keptFromJo, kitId };
  }

  it('lists them for grown-ups by name (never by the old member id), keeping hidden ones hidden', async () => {
    const { open, keptFromJo, kitId } = await kitLeaves();
    const forAlex = await as<FormerMemberArchive[]>(t, alex.cookie, 'GET', '/api/occasions/archive');
    expect(forAlex.body).toHaveLength(1);
    expect(forAlex.body[0]).toMatchObject({ name: 'Kit', noteCount: 1 });
    expect(forAlex.body[0].gifts.map((g) => g.id).sort()).toEqual([open.id, keptFromJo.id].sort());
    expect(forAlex.raw).not.toContain(kitId);
    const forJo = await ok<FormerMemberArchive[]>(t, jo.cookie, 'GET', '/api/occasions/archive');
    expect(forJo[0].gifts.map((g) => g.name)).toEqual(['Scooter']);
    expect((await as(t, sam.cookie, 'GET', '/api/occasions/archive')).status).toBe(403);
    expect((await as(t, wall, 'GET', '/api/occasions/archive')).status).toBe(403);
    expect((await as(t, '', 'GET', '/api/occasions/archive')).status).toBe(401);
    // Out of every ordinary list and total.
    expect((await ok<GiftIdea[]>(t, alex.cookie, 'GET', '/api/occasions/gifts')).map((g) => g.name)).toEqual([]);
  });

  it('lets a grown-up delete one present for good, but only one they could see', async () => {
    const { open, keptFromJo } = await kitLeaves();
    expect((await as(t, jo.cookie, 'DELETE', `/api/occasions/archive/gifts/${keptFromJo.id}`)).status).toBe(404);
    expect((await as(t, sam.cookie, 'DELETE', `/api/occasions/archive/gifts/${open.id}`)).status).toBe(403);
    expect((await as(t, wall, 'DELETE', `/api/occasions/archive/gifts/${open.id}`)).status).toBe(403);
    await ok(t, jo.cookie, 'DELETE', `/api/occasions/archive/gifts/${open.id}`);
    expect((await as(t, jo.cookie, 'DELETE', `/api/occasions/archive/gifts/${open.id}`)).status).toBe(404);
    // A present for someone still here is not the archive's to delete.
    const live = await ok<GiftIdea>(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: member(sam.member.id), name: 'Kite' });
    expect((await as(t, alex.cookie, 'DELETE', `/api/occasions/archive/gifts/${live.id}`)).status).toBe(404);
    const left = await ok<FormerMemberArchive[]>(t, alex.cookie, 'GET', '/api/occasions/archive');
    expect(left[0].gifts.map((g) => g.name)).toEqual(['Drone']);
  });

  it('lets an admin delete everything kept for them in one go: presents, budgets and notes about them', async () => {
    const { kitId } = await kitLeaves();
    const [entry] = await ok<FormerMemberArchive[]>(t, alex.cookie, 'GET', '/api/occasions/archive');
    expect((await as(t, jo.cookie, 'DELETE', `/api/occasions/archive/${entry.id}`)).status).toBe(403);
    expect((await as(t, sam.cookie, 'DELETE', `/api/occasions/archive/${entry.id}`)).status).toBe(403);
    const res = await ok<{ removed: number }>(t, alex.cookie, 'DELETE', `/api/occasions/archive/${entry.id}`);
    expect(res.removed).toBe(3);
    expect(await ok(t, alex.cookie, 'GET', '/api/occasions/archive')).toEqual([]);
    const db = t.app.db;
    expect(db.prepare('SELECT count(*) AS n FROM occasions_gifts WHERE recipient_id = ?').get(kitId)).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) AS n FROM occasions_budgets WHERE recipient_id = ?').get(kitId)).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) AS n FROM occasions_notes WHERE text LIKE '%scooter%'").get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) AS n FROM occasions_former').get()).toEqual({ n: 0 });
    // Other notes stay.
    expect((await ok<OccasionNote[]>(t, jo.cookie, 'GET', '/api/occasions/christmas/notes')).map((n) => n.text)).toEqual(['Carols at six']);
    expect((await as(t, alex.cookie, 'DELETE', `/api/occasions/archive/${entry.id}`)).status).toBe(404);
    // The record of it is for admins only, and has no name in it.
    const lines = (await ok<{ entries: { recordType: string; summary: string }[] }>(t, alex.cookie, 'GET', '/api/activity?limit=200')).entries.filter((e) => e.recordType === 'occasions.archive');
    expect(lines).toHaveLength(1);
    expect(lines[0].summary).not.toContain('Kit');
    expect(JSON.stringify(await ok(t, jo.cookie, 'GET', '/api/activity?limit=200'))).not.toContain('occasions.archive');
  });
});

/* ───────────────────── Recently deleted, search and the activity log ───────────────────── */

describe('Recently deleted: presents, occasions, wishlist items and date ideas', () => {
  const trashOf = async (cookie: string) => ok<DeletedItem[]>(t, cookie, 'GET', '/api/trash');

  it('keeps a deleted present from the person it was for, and puts it back once', async () => {
    const gift = await ok<GiftIdea>(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: member(jo.member.id), name: 'Kindle', price: 95, occasionId: 'christmas' });
    await ok(t, alex.cookie, 'DELETE', `/api/occasions/gifts/${gift.id}`);
    const [item] = (await trashOf(alex.cookie)).filter((d) => d.recordId === gift.id);
    expect(item).toMatchObject({ module: 'occasions', recordType: 'occasions.gift' });
    expect(JSON.stringify(await trashOf(jo.cookie))).not.toContain(gift.id);
    expect(JSON.stringify(await trashOf(sam.cookie))).not.toContain(gift.id);
    expect((await as(t, jo.cookie, 'POST', `/api/trash/${item.id}/restore`)).status).toBe(404);
    expect((await as(t, sam.cookie, 'POST', `/api/trash/${item.id}/restore`)).status).toBeGreaterThanOrEqual(403);

    await ok(t, alex.cookie, 'POST', `/api/trash/${item.id}/restore`);
    const back = (await ok<GiftIdea[]>(t, alex.cookie, 'GET', '/api/occasions/gifts')).find((g) => g.id === gift.id);
    expect(back).toMatchObject({ name: 'Kindle', price: 95, occasionId: 'christmas' });
    expect((await as(t, alex.cookie, 'POST', `/api/trash/${item.id}/restore`)).status).toBeGreaterThanOrEqual(404);
    // Still hidden from Jo once back.
    expect((await ok<GiftIdea[]>(t, jo.cookie, 'GET', '/api/occasions/gifts')).map((g) => g.id)).not.toContain(gift.id);
  });

  it('will not put back a present for someone who has left (it would be invisible to everyone)', async () => {
    const gift = await ok<GiftIdea>(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: member(kit.member.id), name: 'Yo-yo' });
    await ok(t, alex.cookie, 'DELETE', `/api/occasions/gifts/${gift.id}`);
    await ok(t, alex.cookie, 'DELETE', `/api/members/${kit.member.id}`);
    const item = (await trashOf(alex.cookie)).find((d) => d.recordId === gift.id)!;
    expect((await as(t, alex.cookie, 'POST', `/api/trash/${item.id}/restore`)).status).toBe(400);
  });

  it('puts back an occasion with its notes and presents', async () => {
    const occ = await ok<OccasionView>(t, alex.cookie, 'POST', '/api/occasions', { kind: 'custom', title: 'Jo’s promotion', date: '2027-03-01', repeat: 'once', memberIds: [jo.member.id] });
    await ok(t, alex.cookie, 'POST', `/api/occasions/${occ.id}/notes`, { text: 'The Ivy again?', visibility: 'everyone' });
    const gift = await ok<GiftIdea>(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: member(jo.member.id), name: 'Watch', occasionId: occ.id });
    await ok(t, alex.cookie, 'DELETE', `/api/occasions/${occ.id}`);
    expect((await as(t, alex.cookie, 'GET', `/api/occasions/${occ.id}`)).status).toBe(404);
    const item = (await trashOf(alex.cookie)).find((d) => d.recordId === occ.id)!;
    expect(item.title).toContain('promotion');
    expect(JSON.stringify(await trashOf(sam.cookie))).not.toContain(occ.id);
    await ok(t, alex.cookie, 'POST', `/api/trash/${item.id}/restore`);
    expect((await ok<OccasionNote[]>(t, sam.cookie, 'GET', `/api/occasions/${occ.id}/notes`)).map((n) => n.text)).toEqual(['The Ivy again?']);
    expect((await ok<GiftIdea[]>(t, alex.cookie, 'GET', '/api/occasions/gifts')).find((g) => g.id === gift.id)?.occasionId).toBe(occ.id);
  });

  it('lets a child put back their own wishlist item; date ideas stay with the grown-ups', async () => {
    const wish = await ok<{ id: string }>(t, sam.cookie, 'POST', '/api/occasions/wishlists/items', { title: 'Lego Castle' });
    await ok(t, sam.cookie, 'DELETE', `/api/occasions/wishlists/items/${wish.id}`);
    const item = (await trashOf(sam.cookie)).find((d) => d.recordId === wish.id)!;
    expect(item).toBeTruthy();
    await ok(t, sam.cookie, 'POST', `/api/trash/${item.id}/restore`);
    expect(JSON.stringify(await ok(t, sam.cookie, 'GET', `/api/occasions/wishlists/${sam.member.id}`))).toContain('Lego Castle');

    const idea = await ok<{ id: string }>(t, alex.cookie, 'POST', '/api/occasions/date-ideas', { title: 'Jazz bar' });
    await ok(t, alex.cookie, 'DELETE', `/api/occasions/date-ideas/${idea.id}`);
    expect(JSON.stringify(await trashOf(sam.cookie))).not.toContain(idea.id);
    const di = (await trashOf(jo.cookie)).find((d) => d.recordId === idea.id)!;
    await ok(t, jo.cookie, 'POST', `/api/trash/${di.id}/restore`);
    expect(JSON.stringify(await ok(t, alex.cookie, 'GET', '/api/occasions/date-ideas'))).toContain('Jazz bar');
  });
});

describe('household search and activity', () => {
  it('finds a present for those who may see it, and never for the person it is for, a child or the wall', async () => {
    await ok(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: member(jo.member.id), name: 'Kindle Paperwhite', price: 95 });
    const hits = async (cookie: string) => (await ok<{ hits: SearchHit[] }>(t, cookie, 'GET', '/api/search?q=Paperwhite')).hits.filter((h) => h.module === 'occasions');
    expect((await hits(alex.cookie)).map((h) => h.title)).toEqual([expect.stringContaining('Kindle Paperwhite')]);
    expect(await hits(jo.cookie)).toEqual([]);
    expect(await hits(sam.cookie)).toEqual([]);
    const onWall = await as(t, wall, 'GET', '/api/search?q=Paperwhite');
    expect(onWall.raw.replace(/"q":"[^"]*"/, '')).not.toContain('Paperwhite');
    // Occasions themselves are found by everyone.
    expect((await ok<{ hits: SearchHit[] }>(t, sam.cookie, 'GET', '/api/search?q=Christmas')).hits.some((h) => h.module === 'occasions')).toBe(true);
  });

  it('logs presents without their name or price, out of sight of the person they are for', async () => {
    const gift = await ok<GiftIdea>(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: member(jo.member.id), name: 'Kindle', price: 95 });
    await ok(t, alex.cookie, 'PATCH', `/api/occasions/gifts/${gift.id}`, { status: 'bought' });
    const lines = async (cookie: string) => (await ok<{ entries: { recordId: string | null; summary: string }[] }>(t, cookie, 'GET', '/api/activity?limit=200')).entries.filter((e) => e.recordId === gift.id);
    const forAlex = await lines(alex.cookie);
    expect(forAlex.map((e) => e.summary)).toEqual(['Alex marked a present for Jo as bought', 'Alex added a present idea for Jo']);
    // Random ids and times are left out of what is searched: one can happen to contain "95".
    const words = forAlex.map(({ id: _id, at: _at, memberId: _m, recordId: _r, ...rest }: { id?: string; at?: string; memberId?: string | null; recordId: string | null }) => rest);
    expect(words.length).toBe(2);
    expect(JSON.stringify(words)).not.toMatch(/Kindle|95/);
    expect(await lines(jo.cookie)).toEqual([]);
    expect(await lines(sam.cookie)).toEqual([]);
    expect((await as(t, wall, 'GET', '/api/activity')).raw).not.toContain(gift.id);
  });
});

/* ─────────────────────────────── Money ─────────────────────────────── */

describe('costs: the shared budget, and private budgets kept private', () => {
  it('sends Money one shared line, and prepares a grown-up’s own budget only for those who may know it', async () => {
    await ok(t, alex.cookie, 'PUT', '/api/occasions/christmas/budget', { recipient: member(sam.member.id), amount: 60 });
    await ok(t, alex.cookie, 'PUT', '/api/occasions/christmas/budget', { recipient: member(jo.member.id), amount: 100 });
    await ok(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: member(jo.member.id), name: 'Kindle', price: 30, occasionId: 'christmas', status: 'bought' });

    const lines = occasionCostLines(t.app);
    const priv = lines.filter((c) => c.privateTo);
    expect(priv).toHaveLength(1);
    expect(priv[0]).toMatchObject({ amount: 70, privateTo: { memberIds: [alex.member.id], hiddenFrom: [jo.member.id] } });
    expect(JSON.stringify(priv[0])).not.toContain('Kindle');

    // What Money is sent: the shared line, and for Alex (who may know it) the private line on its own.
    const forAlex = await ok<CostItem[]>(t, alex.cookie, 'GET', '/api/costs');
    expect(forAlex.filter((c) => c.module === 'occasions').map((c) => c.amount)).toEqual([60, 70]);
    // Jo is who it buys presents for: a plan for her presents is left out for her altogether, not even pooled.
    const forJo = await as<CostItem[]>(t, jo.cookie, 'GET', '/api/costs');
    expect(forJo.raw).not.toMatch(/\b70\b|\b100\b/);
    expect(forJo.body.filter((c) => c.category === 'gifts').map((c) => [c.label, c.amount])).toEqual([['Presents — Christmas', 60]]);
    expect(forJo.body.some((c) => c.label === 'Presents' || c.label === 'Private spending')).toBe(false);
    expect((await as(t, sam.cookie, 'GET', '/api/costs')).status).toBe(403);
    // Money: the same — Alex counts £130 of present allowances this month, Jo £60, with no "Presents" line of hers.
    const giftsOf = async (cookie: string) => (await ok<MoneyBudgetMonth>(t, cookie, 'GET', '/api/money/budget')).categories.find((c) => c.id === 'gifts');
    expect((await giftsOf(alex.cookie))!.allowance).toBe(130);
    const joGifts = (await giftsOf(jo.cookie))!;
    expect(joGifts.allowance).toBe(60);
    expect(joGifts.items.map((i) => i.label)).toEqual(['Presents — Christmas']);
  });
});

describe('costs and Money: another grown-up learns nothing about a present kept from them', () => {
  it('has no recipient, item name or single price in any /api/costs or /api/money answer for them', async () => {
    const pat = await t.addMember({ name: 'Pat', role: 'adult' });
    // Alex buys Jo (a grown-up) a Kindle and budgets for Jo's presents; buys Sam a drone, kept from Pat too;
    // and logs both in Money under presents.
    await ok(t, alex.cookie, 'PUT', '/api/occasions/christmas/budget', { recipient: member(jo.member.id), amount: 231.17 });
    await ok(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: member(jo.member.id), name: 'Kindle Oasis', price: 149.93, occasionId: 'christmas', status: 'bought' });
    await ok(t, alex.cookie, 'POST', '/api/occasions/gifts', { recipient: member(sam.member.id), name: 'Racing drone', price: 83.47, occasionId: 'christmas', status: 'bought', hiddenFrom: [pat.member.id] });
    const month = NOW.slice(0, 7);
    await ok(t, alex.cookie, 'POST', '/api/money/spends', { amount: 149.93, category: 'gifts', note: 'Kindle Oasis for Jo' });
    await ok(t, alex.cookie, 'POST', '/api/money/spends', { amount: 83.47, category: 'gifts', note: 'Racing drone for Sam' });

    // Every cost line the area sends either has no privateTo (every grown-up may see it) or carries one.
    for (const c of occasionCostLines(t.app)) {
      if (c.privateTo) expect(c.privateTo.memberIds?.length ?? 0).toBeGreaterThan(0);
    }

    // Pat may know Jo's budget (the occasion shows it to him, and he is in the private line's `memberIds`), so what
    // is left of it (£81.24) is his to see; Alex's own spending and the drone kept from him are not.
    const lines = occasionCostLines(t.app).filter((c) => c.privateTo);
    expect(lines.map((c) => [c.amount, [...(c.privateTo!.memberIds ?? [])].sort(), c.privateTo!.hiddenFrom])).toEqual([[81.24, [alex.member.id, pat.member.id].sort(), [jo.member.id]]]);
    const secrets = (who: 'jo' | 'pat') => (who === 'jo' ? ['Kindle', '149.93', '231.17', '81.24'] : ['Kindle', 'drone', '149.93', '83.47', '231.17']);
    const sweep = async (cookie: string, list: string[]) => {
      const leaked: string[] = [];
      let reached = 0;
      for (const r of allRoutes(t.app)) {
        if (r.method !== 'GET' || !/^\/api\/(costs|money)\b/.test(r.path)) continue;
        const url = `${fillPath(r.path, () => undefined)}?month=${month}&months=12&days=60&from=${NOW.slice(0, 10)}&to=2027-01-31`;
        const res = await as(t, cookie, 'GET', url);
        if (res.status === 200) reached++;
        for (const x of list) if (res.raw.includes(x)) leaked.push(`${url}: ${x}`);
      }
      return { leaked, reached };
    };
    // Jo: the person the Kindle and the budget are for.
    const forJo = await sweep(jo.cookie, secrets('jo'));
    expect(forJo.leaked).toEqual([]);
    expect(forJo.reached).toBeGreaterThan(5);
    // Pat: another grown-up, from whom the drone is kept; and who never sees the budget for Jo's presents on its own.
    const forPat = await sweep(pat.cookie, secrets('pat'));
    expect(forPat.leaked).toEqual([]);
    // Alex, who logged them, still sees his own spending.
    expect(JSON.stringify(await ok(t, alex.cookie, 'GET', `/api/money/spends?month=${month}`))).toContain('Kindle Oasis');
    // The household totals agree for Alex and Pat; Jo's are lower by exactly the plan for her own presents.
    const totals = async (cookie: string) => (await ok<MoneyBudgetMonth>(t, cookie, 'GET', `/api/money/budget?month=${month}`)).totals;
    const [a, p, j] = [await totals(alex.cookie), await totals(pat.cookie), await totals(jo.cookie)];
    expect(p).toEqual(a);
    expect(Math.round((a.allowance - j.allowance) * 100)).toBe(8124);
    // Spending (£233.40 of presents) is more than the allowance, so it replaces it: what is used is the same for all.
    expect(j.spent).toBe(a.spent);
    expect(j.used).toBe(a.used);
    const forecast = async (cookie: string) => (await ok<{ totalCosts: number }>(t, cookie, 'GET', '/api/money/forecast')).totalCosts;
    expect(await forecast(pat.cookie)).toBe(await forecast(alex.cookie));
    expect(Math.round(((await forecast(alex.cookie)) - (await forecast(jo.cookie))) * 100)).toBe(8124);
  });
});
