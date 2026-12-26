import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { List, ListItem, ListWithItems } from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { AISLES, AISLE_KEYWORD_COUNT, aisleFor } from './aisles.js';
import { previewOf } from './notifier.js';
import { mergeQuantity, parseQuantity } from './quantity.js';
import { textKey } from './text.js';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

describe('lists module', () => {
  let t: TestApp;
  let shopping: List;
  let todo: List;

  beforeEach(async () => {
    t = await createTestApp();
    const lists = (await t.api<List[]>('GET', '/api/lists')).body;
    shopping = lists.find((l) => l.type === 'shopping')!;
    todo = lists.find((l) => l.type === 'todo')!;
  });
  afterEach(async () => {
    vi.useRealTimers();
    await t.close();
  });

  /** Call the API with somebody else's session cookie. */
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

  const add = async (listId: string, input: Record<string, unknown> | string) => {
    const res = await t.api<ListItem>('POST', `/api/lists/${listId}/items`, typeof input === 'string' ? { text: input } : input);
    expect(res.status).toBe(200);
    return res.body;
  };
  const get = async (listId: string) => (await t.api<ListWithItems>('GET', `/api/lists/${listId}`)).body;

  async function displaySession() {
    return as((await t.pairDisplay('Hall')).cookie);
  }

  it('puts a deleted list and a removed item back using only the columns the tables have', async () => {
    const made = (await t.api<List>('POST', '/api/lists', { name: 'Packing' })).body;
    const item = await add(made.id, 'Socks');
    expect((await t.api('DELETE', `/api/lists/${made.id}/items/${item.id}`)).status).toBe(200);
    expect((await t.api('DELETE', `/api/lists/${made.id}`)).status).toBe(200);
    const rows = t.app.db.prepare("SELECT id, record_type, snapshot FROM platform_trash WHERE record_type IN ('lists.list', 'lists.item')").all() as { id: string; record_type: string; snapshot: string }[];
    expect(rows).toHaveLength(2);
    const tamper = (row: { id: string; snapshot: string }, pick: (s: any) => Record<string, unknown>) => {
      const snapshot = JSON.parse(row.snapshot);
      pick(snapshot)['no_such_column'] = 1;
      pick(snapshot)['name) SELECT 1; --'] = 'x';
      t.app.db.prepare('UPDATE platform_trash SET snapshot = ? WHERE id = ?').run(JSON.stringify(snapshot), row.id);
    };
    const listRow = rows.find((r) => r.record_type === 'lists.list')!;
    const itemRow = rows.find((r) => r.record_type === 'lists.item')!;
    tamper(listRow, (s) => s.list);
    expect((await t.api('POST', `/api/trash/${listRow.id}/restore`)).status).toBe(200);
    expect((await get(made.id)).name).toBe('Packing');
    tamper(itemRow, (s) => s.item);
    expect((await t.api('POST', `/api/trash/${itemRow.id}/restore`)).status).toBe(200);
    expect((await get(made.id)).items.map((i) => i.text)).toContain('Socks');
  });

  /* ───────────────────────────── Lists ───────────────────────────── */

  it('seeds a shopping list and a to-do list once', async () => {
    const lists = (await t.api<List[]>('GET', '/api/lists')).body;
    expect(lists.map((l) => [l.name, l.type, l.icon])).toEqual([
      ['Shopping', 'shopping', '🛒'],
      ['To-do', 'todo', '✅'],
    ]);
    for (const l of lists) {
      expect(l).toMatchObject({ archived: false, itemCount: 0, openCount: 0 });
      expect(l.id).toMatch(/^[0-9a-f]{14}$/);
      expect(l.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(new Date(l.createdAt).toISOString()).toBe(l.createdAt);
    }
    expect(lists[0].sortOrder).toBeLessThan(lists[1].sortOrder);

    // Deleting a seeded list is permanent: nothing re-creates it on the next request.
    expect((await t.api('DELETE', `/api/lists/${todo.id}`)).status).toBe(200);
    expect((await t.api<List[]>('GET', '/api/lists')).body.map((l) => l.name)).toEqual(['Shopping']);
  });

  it('creates, updates, archives and deletes lists', async () => {
    const created = await t.api<List>('POST', '/api/lists', { name: '  Holiday packing ' });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ name: 'Holiday packing', type: 'custom', icon: '📝', archived: false, itemCount: 0, openCount: 0 });
    expect(created.body.sortOrder).toBeGreaterThan(todo.sortOrder);

    const second = await t.api<List>('POST', '/api/lists', { name: 'Big shop', type: 'shopping', icon: '🥕', color: '#112233', sortOrder: -5 });
    expect(second.body).toMatchObject({ type: 'shopping', icon: '🥕', color: '#112233', sortOrder: -5 });
    expect((await t.api<List[]>('GET', '/api/lists')).body.map((l) => l.name)).toEqual(['Big shop', 'Shopping', 'To-do', 'Holiday packing']);

    const patched = await t.api<List>('PATCH', `/api/lists/${created.body.id}`, { name: 'Packing', icon: '🧳', color: '#abcdef' });
    expect(patched.body).toMatchObject({ id: created.body.id, name: 'Packing', icon: '🧳', color: '#abcdef', type: 'custom' });

    const archived = await t.api<List>('PATCH', `/api/lists/${created.body.id}`, { archived: true });
    expect(archived.body.archived).toBe(true);
    expect((await t.api<List[]>('GET', '/api/lists')).body.map((l) => l.name)).not.toContain('Packing');
    expect((await t.api<List[]>('GET', '/api/lists?includeArchived=1')).body.map((l) => l.name)).toContain('Packing');
    // An archived list can still be opened directly.
    expect((await t.api<ListWithItems>('GET', `/api/lists/${created.body.id}`)).body).toMatchObject({ name: 'Packing', archived: true, items: [] });

    await add(created.body.id, 'Passports');
    expect((await t.api('DELETE', `/api/lists/${created.body.id}`)).body).toEqual({ ok: true });
    expect((await t.api('GET', `/api/lists/${created.body.id}`)).status).toBe(404);
    expect((await t.api<List[]>('GET', '/api/lists?includeArchived=1')).body.map((l) => l.name)).not.toContain('Packing');
  });

  it('validates list input and 404s unknown lists', async () => {
    expect((await t.api('POST', '/api/lists', {})).status).toBe(400);
    expect((await t.api('POST', '/api/lists', { name: '   ' })).status).toBe(400);
    expect((await t.api('POST', '/api/lists', { name: 'x', type: 'groceries' })).status).toBe(400);
    const badColour = await t.api('POST', '/api/lists', { name: 'x', color: 'green' });
    expect(badColour.status).toBe(400);
    expect(badColour.body.error).toBe('validation');
    expect((await t.api('PATCH', `/api/lists/${todo.id}`, { name: '' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/lists/${todo.id}`, { archived: 'yes' })).status).toBe(400);

    for (const [method, url, body] of [
      ['GET', '/api/lists/nope', undefined],
      ['PATCH', '/api/lists/nope', { name: 'x' }],
      ['DELETE', '/api/lists/nope', undefined],
      ['POST', '/api/lists/nope/items', { text: 'x' }],
      ['PATCH', '/api/lists/nope/items/x', { done: true }],
      ['DELETE', '/api/lists/nope/items/x', undefined],
      ['POST', '/api/lists/nope/clear-done', undefined],
      ['POST', '/api/lists/nope/reorder', { itemIds: [] }],
      ['GET', '/api/lists/nope/suggestions?q=a', undefined],
    ] as const) {
      const res = await t.api(method, url, body);
      expect([method, url, res.status]).toEqual([method, url, 404]);
      expect(res.body.error).toBe('not_found');
    }
  });

  it('computes itemCount and openCount', async () => {
    const a = await add(todo.id, 'Book dentist');
    await add(todo.id, 'Renew passport');
    await add(todo.id, 'Post parcel');
    await t.api('PATCH', `/api/lists/${todo.id}/items/${a.id}`, { done: true });

    const fromIndex = (await t.api<List[]>('GET', '/api/lists')).body.find((l) => l.id === todo.id)!;
    expect(fromIndex).toMatchObject({ itemCount: 3, openCount: 2 });
    expect(await get(todo.id)).toMatchObject({ itemCount: 3, openCount: 2 });
    expect((await t.api<List>('PATCH', `/api/lists/${todo.id}`, { name: 'Jobs' })).body).toMatchObject({ itemCount: 3, openCount: 2 });
    expect((await t.api<List[]>('GET', '/api/lists')).body.find((l) => l.id === shopping.id)).toMatchObject({ itemCount: 0, openCount: 0 });
  });

  /* ───────────────────────────── Items ───────────────────────────── */

  it('creates, updates and deletes items', async () => {
    const sam = await t.addMember({ name: 'Sam' });
    const item = await add(todo.id, { text: '  Book   the dentist ', notes: 'Ask about braces', assigneeId: sam.member.id, dueDate: '2026-12-24', section: 'This week' });
    expect(item).toMatchObject({
      listId: todo.id,
      text: 'Book the dentist',
      quantity: '',
      section: 'This week',
      notes: 'Ask about braces',
      done: false,
      doneBy: null,
      doneAt: null,
      assigneeId: sam.member.id,
      dueDate: '2026-12-24',
      sortOrder: 0,
      createdBy: t.admin.id,
    });
    expect(new Date(item.createdAt).toISOString()).toBe(item.createdAt);

    // To-do lists get no aisle and keep numbers in the text.
    const plain = await add(todo.id, '2 emails to school');
    expect(plain).toMatchObject({ text: '2 emails to school', quantity: '', section: '', sortOrder: 1 });

    const patched = await t.api<ListItem>('PATCH', `/api/lists/${todo.id}/items/${item.id}`, {
      text: 'Book the orthodontist',
      quantity: 2,
      notes: '',
      assigneeId: null,
      dueDate: null,
      section: '',
      sortOrder: 7,
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      id: item.id,
      text: 'Book the orthodontist',
      quantity: '2',
      notes: '',
      assigneeId: null,
      dueDate: null,
      section: '',
      sortOrder: 7,
      createdBy: t.admin.id,
    });
    // Untouched fields survive a partial update.
    const partial = await t.api<ListItem>('PATCH', `/api/lists/${todo.id}/items/${item.id}`, { notes: 'Thursday' });
    expect(partial.body).toMatchObject({ text: 'Book the orthodontist', quantity: '2', notes: 'Thursday', sortOrder: 7 });

    expect((await get(todo.id)).items.map((i) => i.text)).toEqual(['2 emails to school', 'Book the orthodontist']);

    expect((await t.api('DELETE', `/api/lists/${todo.id}/items/${item.id}`)).body).toEqual({ ok: true, trashId: expect.any(String) });
    expect((await t.api('DELETE', `/api/lists/${todo.id}/items/${item.id}`)).status).toBe(404);
    expect((await get(todo.id)).items.map((i) => i.id)).toEqual([plain.id]);
  });

  it('validates items and scopes them to their list', async () => {
    const url = `/api/lists/${todo.id}/items`;
    expect((await t.api('POST', url, {})).status).toBe(400);
    expect((await t.api('POST', url)).status).toBe(400);
    expect((await t.api('POST', url, { text: '  ' })).status).toBe(400);
    expect((await t.api('POST', url, { text: 'x'.repeat(201) })).status).toBe(400);
    expect((await t.api('POST', url, { text: 'x', done: 'yes' })).status).toBe(400);
    expect((await t.api('POST', url, { text: 'x', dueDate: 'tomorrow' })).status).toBe(400);
    expect((await t.api('POST', url, { text: 'x', dueDate: '2026-02-30' })).status).toBe(400);
    expect((await t.api('POST', url, { text: 'x', quantity: 'q'.repeat(41) })).status).toBe(400);
    const noSuchMember = await t.api('POST', url, { text: 'x', assigneeId: 'nobody' });
    expect(noSuchMember.status).toBe(400);
    expect(noSuchMember.body.error).toBe('validation');
    expect((await get(todo.id)).items).toEqual([]);

    const item = await add(todo.id, 'Real thing');
    expect((await t.api('PATCH', `${url}/${item.id}`, { text: '' })).status).toBe(400);
    expect((await t.api('PATCH', `${url}/${item.id}`, { assigneeId: 'nobody' })).status).toBe(400);
    expect((await t.api('PATCH', `${url}/${item.id}`, { sortOrder: 'first' })).status).toBe(400);
    expect((await t.api('PATCH', `${url}/missing`, { done: true })).status).toBe(404);
    // The item exists, but not on this list.
    expect((await t.api('PATCH', `/api/lists/${shopping.id}/items/${item.id}`, { done: true })).status).toBe(404);
    expect((await t.api('DELETE', `/api/lists/${shopping.id}/items/${item.id}`)).status).toBe(404);
    expect((await get(todo.id)).items[0]).toMatchObject({ text: 'Real thing', done: false });
  });

  it('puts new items at the end of the open items', async () => {
    const a = await add(todo.id, 'A');
    const b = await add(todo.id, 'B');
    const c = await add(todo.id, 'C');
    expect([a.sortOrder, b.sortOrder, c.sortOrder]).toEqual([0, 1, 2]);
    await t.api('PATCH', `/api/lists/${todo.id}/items/${c.id}`, { done: true });
    const d = await add(todo.id, 'D');
    expect(d.sortOrder).toBe(2); // after B, the last open item
    const open = (await get(todo.id)).items.filter((i) => !i.done).map((i) => i.text);
    expect(open).toEqual(['A', 'B', 'D']);
    expect((await add(todo.id, { text: 'Urgent', sortOrder: -1 })).sortOrder).toBe(-1);
    expect((await get(todo.id)).items[0].text).toBe('Urgent');
  });

  it('records who ticked an item and clears it when unticked', async () => {
    const sam = await t.addMember({ name: 'Sam' });
    const asSam = as(sam.cookie);
    const item = await add(todo.id, 'Put the bins out');
    const url = `/api/lists/${todo.id}/items/${item.id}`;

    const ticked = (await t.api<ListItem>('PATCH', url, { done: true })).body;
    expect(ticked).toMatchObject({ done: true, doneBy: t.admin.id });
    expect(new Date(ticked.doneAt!).toISOString()).toBe(ticked.doneAt);

    // Ticking again (or editing something else) does not steal the credit.
    const again = (await asSam<ListItem>('PATCH', url, { done: true, notes: 'green one' })).body;
    expect(again).toMatchObject({ done: true, doneBy: t.admin.id, doneAt: ticked.doneAt, notes: 'green one' });

    const unticked = (await asSam<ListItem>('PATCH', url, { done: false })).body;
    expect(unticked).toMatchObject({ done: false, doneBy: null, doneAt: null });

    const reticked = (await asSam<ListItem>('PATCH', url, { done: true })).body;
    expect(reticked).toMatchObject({ done: true, doneBy: sam.member.id });

    const bornDone = await add(todo.id, { text: 'Already sorted', done: true });
    expect(bornDone).toMatchObject({ done: true, doneBy: t.admin.id });
    expect(bornDone.doneAt).toBeTruthy();
  });

  /* ───────────────────────────── Shopping ───────────────────────────── */

  it('assigns a supermarket aisle on shopping lists when no section is given', async () => {
    const expected: [string, string][] = [
      ['Bananas', 'Fruit & veg'],
      ['Sourdough loaf', 'Bakery'],
      ['Semi-skimmed MILK', 'Dairy & eggs'],
      ['Chicken thighs', 'Meat & fish'],
      ['Fish fingers', 'Frozen'],
      ['Tinned tomatoes', 'Cupboard'],
      ['Orange juice', 'Drinks'],
      ['Toilet rolls', 'Household'],
      ['Toothpaste', 'Toiletries'],
      ['Nappies', 'Baby'],
      ['Cat food', 'Pets'],
      ['Thingamajig', 'Other'],
    ];
    for (const [text, aisle] of expected) expect([text, (await add(shopping.id, text)).section]).toEqual([text, aisle]);

    // A section the person chose is kept, and survives a rename.
    const chosen = await add(shopping.id, { text: 'Oat milk', section: 'Free from' });
    expect(chosen.section).toBe('Free from');
    const renamedChosen = await t.api<ListItem>('PATCH', `/api/lists/${shopping.id}/items/${chosen.id}`, { text: 'Oat bars' });
    expect(renamedChosen.body.section).toBe('Free from');

    // An automatic aisle follows the text when it changes…
    const auto = await add(shopping.id, 'Apples');
    expect(auto.section).toBe('Fruit & veg');
    const renamed = await t.api<ListItem>('PATCH', `/api/lists/${shopping.id}/items/${auto.id}`, { text: 'Apple juice' });
    expect(renamed.body).toMatchObject({ text: 'Apple juice', section: 'Drinks' });
    // …until someone moves it, and a blank section hands it back to the aisle map.
    const moved = await t.api<ListItem>('PATCH', `/api/lists/${shopping.id}/items/${auto.id}`, { section: 'Lunchboxes' });
    expect(moved.body.section).toBe('Lunchboxes');
    expect((await t.api<ListItem>('PATCH', `/api/lists/${shopping.id}/items/${auto.id}`, { text: 'Apple pie' })).body.section).toBe('Lunchboxes');
    expect((await t.api<ListItem>('PATCH', `/api/lists/${shopping.id}/items/${auto.id}`, { section: '' })).body.section).toBe('Bakery');
  });

  it('knows a decent number of items, tolerant of case, plurals and accents', () => {
    expect(AISLE_KEYWORD_COUNT).toBeGreaterThan(150);
    expect(AISLES).toHaveLength(12);
    const cases: [string, string][] = [
      ['tomato', 'Fruit & veg'],
      ['TOMATOES', 'Fruit & veg'],
      ['Berries', 'Fruit & veg'],
      ['loaves', 'Bakery'],
      ['yogurts', 'Dairy & eggs'],
      ['Crème fraîche', 'Dairy & eggs'],
      ['egg', 'Dairy & eggs'],
      ['Easter eggs', 'Cupboard'],
      ['peanut butter', 'Cupboard'],
      ['red onion chutney', 'Cupboard'],
      ['chicken soup', 'Cupboard'],
      ['frozen chicken breasts', 'Frozen'],
      ['ice cream', 'Frozen'],
      ['sun cream', 'Toiletries'],
      ['kitchen roll', 'Household'],
      ['bread rolls', 'Bakery'],
      ['baby spinach', 'Fruit & veg'],
      ['baby wipes', 'Baby'],
      ['hot dogs', 'Meat & fish'],
      ['tinned dog food', 'Pets'],
      ['washing-up liquid', 'Household'],
      ['constructor', 'Other'],
      ['', 'Other'],
    ];
    for (const [text, aisle] of cases) expect([text, aisleFor(text)]).toEqual([text, aisle]);
    expect(textKey('  Free-range   EGGS ')).toBe(textKey('free range egg'));
  });

  it('pulls a quantity out of the text on shopping lists', async () => {
    expect(await add(shopping.id, '2 milk')).toMatchObject({ text: 'milk', quantity: '2', section: 'Dairy & eggs' });
    expect(await add(shopping.id, '500g mince')).toMatchObject({ text: 'mince', quantity: '500g', section: 'Meat & fish' });
    expect(await add(shopping.id, 'Bananas x6')).toMatchObject({ text: 'Bananas', quantity: '6' });
    expect(await add(shopping.id, '2 tins of chopped tomatoes')).toMatchObject({ text: 'chopped tomatoes', quantity: '2 tins', section: 'Cupboard' });
    expect(await add(shopping.id, '4 pints semi-skimmed')).toMatchObject({ text: 'semi-skimmed', quantity: '4 pints' });
    // An explicit quantity wins and leaves the text alone; a blank one counts as not given.
    expect(await add(shopping.id, { text: '3 pizzas', quantity: '1 box' })).toMatchObject({ text: '3 pizzas', quantity: '1 box' });
    expect(await add(shopping.id, { text: '3 lemons', quantity: '' })).toMatchObject({ text: 'lemons', quantity: '3' });
    // Numbers that are part of the name stay put.
    expect(await add(shopping.id, '7up')).toMatchObject({ text: '7up', quantity: '', section: 'Drinks' });
    expect(await add(shopping.id, '4 cheese pizza')).toMatchObject({ text: '4 cheese pizza', quantity: '' });
    // Editing the name of a shopping item parses it too.
    const eggs = await add(shopping.id, 'Eggs');
    const edited = await t.api<ListItem>('PATCH', `/api/lists/${shopping.id}/items/${eggs.id}`, { text: '12 eggs' });
    expect(edited.body).toMatchObject({ text: 'eggs', quantity: '12' });
  });

  it('parses and merges quantities sensibly', () => {
    const parsed: [string, string, string][] = [
      ['2 milk', '2', 'milk'],
      ['2x milk', '2', 'milk'],
      ['2 x milk', '2', 'milk'],
      ['milk x2', '2', 'milk'],
      ['milk x 2', '2', 'milk'],
      ['Milk (2)', '2', 'Milk'],
      ['eggs, 12', '12', 'eggs'],
      ['500g mince', '500g', 'mince'],
      ['mince 500g', '500g', 'mince'],
      ['1.5 KG potatoes', '1.5kg', 'potatoes'],
      ['2l coke', '2L', 'coke'],
      ['2 litres of milk', '2L', 'milk'],
      ['1 pint milk', '1 pint', 'milk'],
      ['2 x 400g chopped tomatoes', '2 x 400g', 'chopped tomatoes'],
      ['3 bunches of bananas', '3 bunches', 'bananas'],
      ['2 cans coke', '2 cans', 'coke'],
      ['6 pack beer', '6 pack', 'beer'],
      ['1/2 cucumber', '1/2', 'cucumber'],
      ['2-3 onions', '2-3', 'onions'],
      ['2 pot noodles', '2', 'pot noodles'],
    ];
    for (const [input, quantity, text] of parsed) expect([input, parseQuantity(input)]).toEqual([input, { text, quantity }]);
    for (const input of ['milk', '7up', '7 up', '2 in 1 shampoo', '4 cheese pizza', '50/50 bread', '00 flour', '100 teabags', '1st class stamps', '2', '2 kg', ''])
      expect([input, parseQuantity(input)]).toEqual([input, null]);

    const merged: [string, string, string][] = [
      ['', '', '2'],
      ['2', '', '3'],
      ['', '2', '3'],
      ['2', '3', '5'],
      ['500g', '750g', '1.25kg'],
      ['1L', '500ml', '1.5L'],
      ['2 tins', '1 tin', '3 tins'],
      ['1 pint', '1 pint', '2 pints'],
      ['', '500g', '500g'],
      ['500g', '', '500g'],
      ['2', '500g', '2 + 500g'],
      ['a few', 'a few', 'a few'],
      ['2 x 500g', '500g', '1.5kg'],
    ];
    for (const [a, b, out] of merged) expect([a, b, mergeQuantity(a, b)]).toEqual([a, b, out]);
    expect(mergeQuantity('x'.repeat(30), 'y'.repeat(30)).length).toBeLessThanOrEqual(40);
  });

  it('merges a duplicate into the open item instead of listing it twice', async () => {
    const first = await add(shopping.id, 'Milk');
    const second = await add(shopping.id, 'milk');
    expect(second).toMatchObject({ id: first.id, text: 'Milk', quantity: '2' });
    const third = await add(shopping.id, { text: '2 MILK ', notes: 'the green one' });
    expect(third).toMatchObject({ id: first.id, quantity: '4', notes: 'the green one' });
    expect((await get(shopping.id)).items).toHaveLength(1);

    // Plurals are the same thing; weights add up.
    const eggs = await add(shopping.id, 'Eggs');
    expect(await add(shopping.id, 'egg')).toMatchObject({ id: eggs.id, quantity: '2' });
    const mince = await add(shopping.id, '500g mince');
    expect(await add(shopping.id, '750g mince')).toMatchObject({ id: mince.id, quantity: '1.25kg' });
    // Different things stay separate.
    expect((await add(shopping.id, 'Oat milk')).id).not.toBe(first.id);
    expect(await get(shopping.id)).toMatchObject({ itemCount: 4, openCount: 4 });

    // Once it has been bought, adding it again starts a fresh line.
    await t.api('PATCH', `/api/lists/${shopping.id}/items/${first.id}`, { done: true });
    const fresh = await add(shopping.id, 'Milk');
    expect(fresh.id).not.toBe(first.id);
    expect(fresh).toMatchObject({ quantity: '', done: false });
    expect(await get(shopping.id)).toMatchObject({ itemCount: 5, openCount: 4 });

    // Other kinds of list never merge.
    const a = await add(todo.id, 'Call Gran');
    const b = await add(todo.id, 'Call Gran');
    expect(b.id).not.toBe(a.id);
    expect(b.quantity).toBe('');
  });

  /* ─────────────────── Reorder, clear-done, suggestions ─────────────────── */

  it('reorders items', async () => {
    const [a, b, c, d] = [await add(todo.id, 'A'), await add(todo.id, 'B'), await add(todo.id, 'C'), await add(todo.id, 'D')];
    const url = `/api/lists/${todo.id}/reorder`;

    const full = await t.api<ListWithItems>('POST', url, { itemIds: [d.id, b.id, a.id, c.id] });
    expect(full.status).toBe(200);
    expect(full.body).toMatchObject({ id: todo.id, itemCount: 4 });
    expect(full.body.items.map((i) => i.text)).toEqual(['D', 'B', 'A', 'C']);
    expect(full.body.items.map((i) => i.sortOrder)).toEqual([0, 1, 2, 3]);
    expect((await get(todo.id)).items.map((i) => i.text)).toEqual(['D', 'B', 'A', 'C']);

    // Naming only some items shuffles them among the places they already hold.
    const partial = await t.api<ListWithItems>('POST', url, { itemIds: [c.id, d.id] });
    expect(partial.body.items.map((i) => i.text)).toEqual(['C', 'B', 'A', 'D']);

    expect((await t.api('POST', url, { itemIds: [a.id, 'ghost'] })).status).toBe(400);
    expect((await t.api('POST', url, { itemIds: [a.id, a.id] })).status).toBe(400);
    expect((await t.api('POST', url, { itemIds: 'abc' })).status).toBe(400);
    expect((await t.api('POST', url, {})).status).toBe(400);
    const other = await add(shopping.id, 'Bread');
    expect((await t.api('POST', url, { itemIds: [other.id] })).status).toBe(400);
    expect((await get(todo.id)).items.map((i) => i.text)).toEqual(['C', 'B', 'A', 'D']);
    expect((await t.api<ListWithItems>('POST', url, { itemIds: [] })).body.items.map((i) => i.text)).toEqual(['C', 'B', 'A', 'D']);
  });

  it('clears done items', async () => {
    const items = [await add(shopping.id, 'Bread'), await add(shopping.id, 'Butter'), await add(shopping.id, 'Jam')];
    await t.api('PATCH', `/api/lists/${shopping.id}/items/${items[0].id}`, { done: true });
    await t.api('PATCH', `/api/lists/${shopping.id}/items/${items[2].id}`, { done: true });
    const other = await add(todo.id, { text: 'Elsewhere', done: true });

    expect((await t.api('POST', `/api/lists/${shopping.id}/clear-done`)).body).toEqual({ removed: 2 });
    expect(await get(shopping.id)).toMatchObject({ itemCount: 1, openCount: 1 });
    expect((await get(shopping.id)).items.map((i) => i.text)).toEqual(['Butter']);
    expect((await t.api('POST', `/api/lists/${shopping.id}/clear-done`)).body).toEqual({ removed: 0 });
    // Only that list is touched.
    expect((await get(todo.id)).items.map((i) => i.id)).toEqual([other.id]);
  });

  it('suggests previously used items, most used first, even after they are cleared', async () => {
    const buy = async (text: string, times: number) => {
      for (let i = 0; i < times; i++) {
        const item = await add(shopping.id, text);
        await t.api('PATCH', `/api/lists/${shopping.id}/items/${item.id}`, { done: true });
      }
    };
    await buy('Mince', 2);
    await buy('Milk', 4);
    await buy('Mint sauce', 1);
    await buy('Semi-skimmed milk', 3);
    await buy('Bread', 5);
    await add(shopping.id, '2 mini rolls'); // remembered without its quantity
    expect((await t.api('POST', `/api/lists/${shopping.id}/clear-done`)).body.removed).toBe(15);

    const suggest = async (q: string, listId = shopping.id) => (await t.api<string[]>('GET', `/api/lists/${listId}/suggestions?q=${encodeURIComponent(q)}`)).body;

    expect(await suggest('mi')).toEqual(['Milk', 'Semi-skimmed milk', 'Mince', 'mini rolls', 'Mint sauce']);
    expect(await suggest('MIL')).toEqual(['Milk', 'Semi-skimmed milk']);
    expect(await suggest('ilk')).toEqual(['Milk', 'Semi-skimmed milk']); // substring
    expect(await suggest('sauce')).toEqual(['Mint sauce']);
    expect(await suggest('zzz')).toEqual([]);
    // Nothing typed yet: the favourites.
    expect(await suggest('')).toEqual(['Bread', 'Milk', 'Semi-skimmed milk', 'Mince', 'mini rolls', 'Mint sauce']);
    expect((await t.api<string[]>('GET', `/api/lists/${shopping.id}/suggestions`)).body[0]).toBe('Bread');

    // Merging a duplicate counts as another use; the latest spelling is what gets suggested.
    await add(shopping.id, 'mince');
    await add(shopping.id, 'MINCE');
    await add(shopping.id, 'minces');
    expect(await suggest('min')).toEqual(['minces', 'mini rolls', 'Mint sauce']);
    // Renaming an item remembers the new name.
    const typo = await add(shopping.id, 'Minstrals');
    await t.api('PATCH', `/api/lists/${shopping.id}/items/${typo.id}`, { text: 'Minstrels' });
    expect((await suggest('minstr')).sort()).toEqual(['Minstrals', 'Minstrels']);

    // History is per list, and capped at twelve.
    expect(await suggest('mi', todo.id)).toEqual([]);
    for (let i = 0; i < 15; i++) await add(todo.id, `Chore number ${i}`);
    const capped = await suggest('chore', todo.id);
    expect(capped).toHaveLength(12);
    expect(new Set(capped).size).toBe(12);
  });

  /* ───────────────────────────── Access ───────────────────────────── */

  it('lets a wall display tick, add and remove items but not manage lists', async () => {
    const display = await displaySession();
    const item = await add(shopping.id, 'Milk');
    const itemUrl = `/api/lists/${shopping.id}/items/${item.id}`;

    expect((await display<List[]>('GET', '/api/lists')).body).toHaveLength(2);
    expect((await display<ListWithItems>('GET', `/api/lists/${shopping.id}`)).body.items).toHaveLength(1);

    const ticked = await display<ListItem>('PATCH', itemUrl, { done: true });
    expect(ticked.status).toBe(200);
    expect(ticked.body).toMatchObject({ done: true, doneBy: null });
    expect(ticked.body.doneAt).toBeTruthy();
    expect((await display<ListItem>('PATCH', itemUrl, { done: false })).body).toMatchObject({ done: false, doneBy: null, doneAt: null });

    const added = await display<ListItem>('POST', `/api/lists/${shopping.id}/items`, { text: 'Bread' });
    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({ text: 'Bread', createdBy: null, section: 'Bakery' });
    expect((await display('DELETE', `/api/lists/${shopping.id}/items/${added.body.id}`)).status).toBe(200);

    expect((await display('DELETE', `/api/lists/${shopping.id}`)).status).toBe(403);
    expect((await display('POST', '/api/lists', { name: 'Display list' })).status).toBe(403);
    expect((await display('PATCH', `/api/lists/${shopping.id}`, { name: 'Hacked' })).status).toBe(403);
    expect((await display('POST', `/api/lists/${shopping.id}/clear-done`)).status).toBe(403);
    expect((await display('POST', `/api/lists/${shopping.id}/reorder`, { itemIds: [item.id] })).status).toBe(403);
    expect((await t.api<List[]>('GET', '/api/lists')).body.map((l) => l.name)).toEqual(['Shopping', 'To-do']);

    const anonymous = await t.app.inject({ method: 'GET', url: '/api/lists' });
    expect(anonymous.statusCode).toBe(401);
  });

  it('lets children use lists like everyone else', async () => {
    const kid = await t.addMember({ name: 'Robin', role: 'child' });
    const asKid = as(kid.cookie);
    const item = await asKid<ListItem>('POST', `/api/lists/${todo.id}/items`, { text: 'Tidy room' });
    expect(item.body.createdBy).toBe(kid.member.id);
    expect((await asKid<ListItem>('PATCH', `/api/lists/${todo.id}/items/${item.body.id}`, { done: true })).body.doneBy).toBe(kid.member.id);
    expect((await asKid<List>('POST', '/api/lists', { name: 'Christmas wishes' })).status).toBe(200);
  });

  it('keeps items when the member who touched them is removed', async () => {
    const sam = await t.addMember({ name: 'Sam' });
    const item = (await as(sam.cookie)<ListItem>('POST', `/api/lists/${todo.id}/items`, { text: 'Fix bike', assigneeId: sam.member.id })).body;
    await as(sam.cookie)('PATCH', `/api/lists/${todo.id}/items/${item.id}`, { done: true });
    expect((await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect((await get(todo.id)).items[0]).toMatchObject({ text: 'Fix bike', done: true, doneBy: null, assigneeId: null, createdBy: null });
  });

  /* ─────────────────── Limits, notices and putting things back ─────────────────── */

  /** Rows straight into the tables: thousands of requests would only test the clock. */
  const fill = (listId: string, n: number, over: Record<string, unknown> = {}) => {
    const insert = t.app.db.prepare(
      `INSERT INTO list_items (id, list_id, text, text_key, done, assignee_id, due_date, sort_order, created_at)
       VALUES (@id, @list_id, @text, @text, 0, @assignee_id, @due_date, @n, '2026-01-01T00:00:00.000Z')`,
    );
    t.app.db.transaction(() => {
      for (let i = 0; i < n; i++) insert.run({ id: `${listId}-${String(over.assignee_id ?? '')}-${i}`, list_id: listId, text: `filler ${i}`, assignee_id: null, due_date: null, n: i, ...over });
    })();
  };

  it('keeps a list, the number of lists and the remembered names to a size', async () => {
    const milk = await add(shopping.id, 'Milk');
    fill(shopping.id, 4999);
    const full = await t.api('POST', `/api/lists/${shopping.id}/items`, { text: 'One more' });
    expect(full.status).toBe(400);
    expect(full.body.message).toBe('This list is full. Clear the ticked items to make room.');
    // Topping up something already there adds no line, so it still works.
    expect((await add(shopping.id, 'Milk')).id).toBe(milk.id);

    const remember = t.app.db.prepare('INSERT INTO list_item_history (list_id, text_key, text, uses, last_used_at) VALUES (?, ?, ?, 1, ?)');
    t.app.db.transaction(() => {
      for (let i = 0; i < 1000; i++) remember.run(todo.id, `old ${i}`, `old ${i}`, new Date(Date.UTC(2020, 0, 1) + i * 60_000).toISOString());
    })();
    await add(todo.id, 'Newest');
    const kept = (t.app.db.prepare('SELECT text_key FROM list_item_history WHERE list_id = ?').all(todo.id) as { text_key: string }[]).map((r) => r.text_key);
    expect(kept).toHaveLength(1000);
    expect(kept).toContain('newest');
    expect(kept).not.toContain('old 0');

    for (let i = 0; i < 198; i++) expect((await t.api('POST', '/api/lists', { name: `List ${i}` })).status).toBe(200);
    expect((await t.api('POST', '/api/lists', { name: 'Too many' })).status).toBe(400);
  });

  it('shows everybody their own jobs on Today, however many somebody else has', async () => {
    const sam = await t.addMember({ name: 'Sam' });
    fill(todo.id, 205, { assignee_id: t.admin.id, due_date: '2026-01-01' });
    await add(todo.id, { text: 'Feed the cat', assigneeId: sam.member.id, dueDate: '2026-06-01' });
    const agenda = (await t.api<{ title: string }[]>('GET', '/api/agenda?from=2026-05-25&to=2026-06-05')).body;
    expect(agenda.map((i) => i.title)).toContain('Feed the cat');
  });

  it('tells a person about a few jobs from one sender in a while, not an endless run', async () => {
    const sam = await t.addMember({ name: 'Sam' });
    const kit = await t.addMember({ name: 'Kit', role: 'child' });
    const send = vi.fn(async (_input: Record<string, unknown>) => {});
    t.app.services.notify = { send };
    const display = await displaySession();
    vi.useFakeTimers({ toFake: ['Date'] });
    const jobs = () => send.mock.calls.map((c) => c[0]).filter((n) => String(n.title).includes('gave you a job'));
    const give = async (who: typeof display, to: string, n: number) => {
      for (let i = 0; i < n; i++) expect((await who('POST', `/api/lists/${todo.id}/items`, { text: `Job ${i}`, assigneeId: to })).status).toBe(200);
    };

    await give(as(sam.cookie), kit.member.id, 14);
    expect(jobs()).toHaveLength(10);
    await give(display, kit.member.id, 8);
    expect(jobs()).toHaveLength(15);
    // Somebody else is still told, and so is this person a while later.
    await give(as(sam.cookie), t.admin.id, 1);
    expect(jobs()).toHaveLength(16);
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await give(as(sam.cookie), kit.member.id, 1);
    expect(jobs()).toHaveLength(17);
  });

  it('has Today look again when a list with a dated job goes, changes or comes back', async () => {
    const made = (await t.api<List>('POST', '/api/lists', { name: 'Garden' })).body;
    const job = await add(made.id, { text: 'Cut the hedge', assigneeId: t.admin.id, dueDate: '2030-05-01' });
    const publish = vi.spyOn(t.app.bus, 'publish');
    const told = async (run: () => Promise<unknown>) => {
      publish.mockClear();
      await run();
      return publish.mock.calls.some((c) => c[0] === 'agenda');
    };
    const trashed = () => (t.app.db.prepare('SELECT id FROM platform_trash ORDER BY rowid DESC LIMIT 1').get() as { id: string }).id;

    expect(await told(() => t.api('PATCH', `/api/lists/${made.id}`, { archived: true }))).toBe(true);
    expect(await told(() => t.api('PATCH', `/api/lists/${made.id}`, { archived: false }))).toBe(true);
    expect(await told(() => t.api('PATCH', `/api/lists/${made.id}`, { type: 'shopping' }))).toBe(true);
    expect(await told(() => t.api('PATCH', `/api/lists/${made.id}`, { type: 'todo', name: 'Outside' }))).toBe(true);
    await t.api('DELETE', `/api/lists/${made.id}/items/${job.id}`);
    const itemEntry = trashed();
    expect(await told(() => t.api('POST', `/api/trash/${itemEntry}/restore`))).toBe(true);
    expect(await told(() => t.api('DELETE', `/api/lists/${made.id}`))).toBe(true);
    const listEntry = trashed();
    expect(await told(() => t.api('POST', `/api/trash/${listEntry}/restore`))).toBe(true);
  });

  it('keeps the notes a wall display cannot see', async () => {
    const display = await displaySession();
    const item = await add(todo.id, { text: 'Parents evening', notes: 'Room 4, ask for the form' });
    const url = `/api/lists/${todo.id}/items/${item.id}`;
    const notes = async () => (await get(todo.id)).items[0]!.notes;

    expect((await display('PATCH', url, { notes: 'Gone' })).status).toBe(403);
    expect(await notes()).toBe('Room 4, ask for the form');
    // A blank is what the display was sent: the rest of the change applies.
    expect((await display('PATCH', url, { notes: '', done: true })).status).toBe(200);
    expect(await notes()).toBe('Room 4, ask for the form');
    // Where there are none yet, it may write some.
    const bare = await add(todo.id, 'Bins');
    expect((await display('PATCH', `/api/lists/${todo.id}/items/${bare.id}`, { notes: 'Green one' })).status).toBe(200);
    expect((await get(todo.id)).items.find((i) => i.id === bare.id)!.notes).toBe('Green one');
  });

  it('keeps what "clear ticked" took off, to be put back in one go', async () => {
    const kid = await t.addMember({ name: 'Robin', role: 'child' });
    const one = await add(todo.id, { text: 'Tidy room', notes: 'Under the bed too', assigneeId: kid.member.id });
    const two = await add(todo.id, 'Feed fish');
    await add(todo.id, 'Still to do');
    for (const i of [one, two]) await as(kid.cookie)('PATCH', `/api/lists/${todo.id}/items/${i.id}`, { done: true });
    expect((await as(kid.cookie)('POST', `/api/lists/${todo.id}/clear-done`)).body).toEqual({ removed: 2 });
    expect((await get(todo.id)).items.map((i) => i.text)).toEqual(['Still to do']);

    const entries = (await t.api<{ id: string; title: string }[]>('GET', '/api/trash')).body;
    expect(entries.map((e) => e.title)).toEqual(['2 ticked things (from To-do)']);
    expect((await t.api('POST', `/api/trash/${entries[0]!.id}/restore`)).status).toBe(200);
    const back = (await get(todo.id)).items;
    expect(back.map((i) => i.text).sort()).toEqual(['Feed fish', 'Still to do', 'Tidy room']);
    expect(back.find((i) => i.id === one.id)).toMatchObject({ done: true, doneBy: kid.member.id, notes: 'Under the bed too', assigneeId: kid.member.id });
  });

  /* ─────────────────── Service, realtime, notifications ─────────────────── */

  it('exposes non-archived lists with their items to other modules', async () => {
    await add(shopping.id, 'Milk');
    await add(shopping.id, 'Bread');
    const hidden = (await t.api<List>('POST', '/api/lists', { name: 'Old', archived: true })).body;
    const all = t.app.services.lists!.all();
    expect(all.map((l) => l.name)).toEqual(['Shopping', 'To-do']);
    expect(all.find((l) => l.id === hidden.id)).toBeUndefined();
    expect(all[0]).toMatchObject({ itemCount: 2, openCount: 2 });
    expect(all[0].items.map((i) => i.text)).toEqual(['Milk', 'Bread']);
    expect(all[1].items).toEqual([]);
  });

  it('publishes the lists topic after every mutation and never for reads', async () => {
    const publish = vi.spyOn(t.app.bus, 'publish');
    const published = () => {
      // The activity log and Recently deleted announce their own topics; this test is about lists.
      const topics = publish.mock.calls.map((c) => c[0]).filter((topic) => topic !== 'activity' && topic !== 'trash');
      publish.mockClear();
      return topics;
    };

    await t.api('GET', '/api/lists');
    await t.api('GET', `/api/lists/${shopping.id}`);
    await t.api('GET', `/api/lists/${shopping.id}/suggestions?q=m`);
    expect(published()).toEqual([]);

    const list = (await t.api<List>('POST', '/api/lists', { name: 'Temp' })).body;
    expect(published()).toEqual(['lists']);
    await t.api('PATCH', `/api/lists/${list.id}`, { name: 'Temp 2' });
    expect(published()).toEqual(['lists']);
    const item = await add(list.id, 'One');
    expect(published()).toEqual(['lists']);
    await t.api('PATCH', `/api/lists/${list.id}/items/${item.id}`, { done: true });
    expect(published()).toEqual(['lists']);
    await t.api('POST', `/api/lists/${list.id}/reorder`, { itemIds: [item.id] });
    expect(published()).toEqual(['lists']);
    await t.api('POST', `/api/lists/${list.id}/clear-done`);
    expect(published()).toEqual(['lists']);
    const again = await add(list.id, 'Two');
    await t.api('DELETE', `/api/lists/${list.id}/items/${again.id}`);
    expect(published()).toEqual(['lists', 'lists']);
    await t.api('DELETE', `/api/lists/${list.id}`);
    expect(published()).toEqual(['lists']);

    // Rejected requests change nothing and say nothing.
    await t.api('POST', '/api/lists', {});
    await t.api('DELETE', '/api/lists/nope');
    expect(published()).toEqual([]);
  });

  it('tells everyone else once when a member adds a run of items', async () => {
    const sam = await t.addMember({ name: 'Sam' });
    const asSam = as(sam.cookie);
    const send = vi.fn(async (_input: Record<string, unknown>) => {});
    t.app.services.notify = { send };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    const things = ['Milk', 'Eggs', 'Bread', 'Butter', 'Jam', 'Tea bags', 'Apples', 'Rice', 'Pasta', 'Cheese'];
    for (const text of things) {
      expect((await asSam('POST', `/api/lists/${shopping.id}/items`, { text })).status).toBe(200);
      await vi.advanceTimersByTimeAsync(3_000); // still typing
    }
    expect(send).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({
      kind: 'list',
      title: 'Sam added 10 things to Shopping',
      body: 'Milk, Eggs, Bread and 7 more',
      url: `/lists/${shopping.id}`,
      exceptMemberId: sam.member.id,
    });
    expect(send.mock.calls[0][0].dedupeKey).toContain(shopping.id);

    // A later, separate addition is its own notification; different lists and people are not mixed up.
    await asSam('POST', `/api/lists/${shopping.id}/items`, { text: 'Bananas' });
    await t.api('POST', `/api/lists/${todo.id}/items`, { text: 'Book MOT' });
    await t.api('POST', `/api/lists/${todo.id}/items`, { text: 'Water plants' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(3);
    const sent = send.mock.calls.slice(1).map((c) => c[0]);
    expect(sent).toContainEqual(
      expect.objectContaining({ title: 'Sam added 1 thing to Shopping', body: 'Bananas', exceptMemberId: sam.member.id, url: `/lists/${shopping.id}` }),
    );
    expect(sent).toContainEqual(
      expect.objectContaining({ title: 'Alex added 2 things to To-do', body: 'Book MOT and Water plants', exceptMemberId: t.admin.id, url: `/lists/${todo.id}` }),
    );
    expect(new Set(send.mock.calls.map((c) => c[0].dedupeKey)).size).toBe(3);
  });

  it('does not notify about edits, ticks, display additions or things removed straight away', async () => {
    const send = vi.fn(async (_input: Record<string, unknown>) => {});
    t.app.services.notify = { send };
    const display = await displaySession();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const existing = await add(todo.id, 'Existing');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(send).toHaveBeenCalledTimes(1);
    send.mockClear();

    await t.api('PATCH', `/api/lists/${todo.id}/items/${existing.id}`, { done: true, text: 'Edited' });
    await display('POST', `/api/lists/${shopping.id}/items`, { text: 'From the wall' });
    const oops = await add(todo.id, 'Oops');
    await t.api('DELETE', `/api/lists/${todo.id}/items/${oops.id}`);
    const doomed = (await t.api<List>('POST', '/api/lists', { name: 'Doomed' })).body;
    await add(doomed.id, 'Gone with the list');
    await t.api('DELETE', `/api/lists/${doomed.id}`);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(send).not.toHaveBeenCalled();
  });

  it('carries on when notifications are unavailable or failing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    t.app.services.notify = undefined;
    expect((await t.api('POST', `/api/lists/${shopping.id}/items`, { text: 'Milk' })).status).toBe(200);
    await vi.advanceTimersByTimeAsync(300_000);

    const send = vi.fn(async () => {
      throw new Error('push service down');
    });
    t.app.services.notify = { send };
    expect((await t.api('POST', `/api/lists/${shopping.id}/items`, { text: 'Bread' })).status).toBe(200);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await t.api('GET', `/api/lists/${shopping.id}`)).status).toBe(200);
  });

  it('words the notification preview', () => {
    expect(previewOf(['Milk'])).toBe('Milk');
    expect(previewOf(['Milk', 'Eggs'])).toBe('Milk and Eggs');
    expect(previewOf(['Milk', 'Eggs', 'Bread'])).toBe('Milk, Eggs and Bread');
    expect(previewOf(['Milk', 'Eggs', 'Bread', 'Jam'])).toBe('Milk, Eggs, Bread and 1 more');
  });
});
