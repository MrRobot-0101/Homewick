/**
 * Offline edits to list items: an edit says what the fields looked like when it was made (`base`),
 * and never quietly overwrites a field someone else has changed since (409 edit_conflict).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EditConflictError, List, ListItem, ListWithItems } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';

describe('list item edit conflicts', () => {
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
    await t.close();
  });

  const add = async (listId: string, input: Record<string, unknown>) => (await t.api<ListItem>('POST', `/api/lists/${listId}/items`, input)).body;
  const patch = (listId: string, itemId: string, body: unknown) => t.api('PATCH', `/api/lists/${listId}/items/${itemId}`, body);
  const itemOf = async (listId: string, itemId: string) => (await t.api<ListWithItems>('GET', `/api/lists/${listId}`)).body.items.find((i) => i.id === itemId);

  it('applies an edit whose base still matches', async () => {
    const item = await add(todo.id, { text: 'Ring the plumber' });
    const res = await patch(todo.id, item.id, { text: 'Ring the plumber about the boiler', base: { text: 'Ring the plumber' } });
    expect(res.status).toBe(200);
    expect((res.body as ListItem).text).toBe('Ring the plumber about the boiler');
  });

  it('keeps the newer change and explains the clash when two people edit the same field', async () => {
    const item = await add(todo.id, { text: 'Book swimming', notes: '' });
    // Someone else renames it while this phone is offline…
    await patch(todo.id, item.id, { text: 'Book swimming lessons' });
    // …then the phone's edit, made against the old name, arrives.
    const res = await patch(todo.id, item.id, { text: 'Book swimming for Saturday', notes: 'Leisure centre', base: { text: 'Book swimming', notes: '' } });
    expect(res.status).toBe(409);
    const body = res.body as EditConflictError;
    expect(body.error).toBe('edit_conflict');
    expect(body.message).toMatch(/changed by someone else/);
    expect(body.conflict).toMatchObject({ recordType: 'list.item', recordId: item.id });
    expect(body.conflict.fields).toEqual([{ field: 'text', base: 'Book swimming', yours: 'Book swimming for Saturday', theirs: 'Book swimming lessons' }]);
    expect((body.conflict.current as ListItem).text).toBe('Book swimming lessons');
    // Nothing of the clashing edit applied, not even the field that did not clash.
    const now = await itemOf(todo.id, item.id);
    expect(now).toMatchObject({ text: 'Book swimming lessons', notes: '' });
  });

  it('does not treat a tick, or a change to another field, as a clash', async () => {
    const item = await add(shopping.id, { text: 'Bread', quantity: '1' });
    await patch(shopping.id, item.id, { done: true });
    await patch(shopping.id, item.id, { notes: 'Seeded' });
    const res = await patch(shopping.id, item.id, { quantity: '2', base: { quantity: '1' } });
    expect(res.status).toBe(200);
    expect(await itemOf(shopping.id, item.id)).toMatchObject({ quantity: '2', notes: 'Seeded', done: true });
  });

  it('lets a tick through whatever happened to the text', async () => {
    const item = await add(todo.id, { text: 'Fix the gate' });
    await patch(todo.id, item.id, { text: 'Fix the side gate' });
    const res = await patch(todo.id, item.id, { done: true });
    expect(res.status).toBe(200);
    expect((res.body as ListItem).done).toBe(true);
  });

  it('accepts the same change made twice', async () => {
    const item = await add(todo.id, { text: 'Call Gran', assigneeId: null });
    await patch(todo.id, item.id, { assigneeId: t.admin.id });
    const res = await patch(todo.id, item.id, { assigneeId: t.admin.id, base: { assigneeId: null } });
    expect(res.status).toBe(200);
  });

  it('applies an edit without a base as before (older apps)', async () => {
    const item = await add(todo.id, { text: 'Tax the car' });
    await patch(todo.id, item.id, { text: 'Tax the van' });
    const res = await patch(todo.id, item.id, { text: 'Tax the car today' });
    expect(res.status).toBe(200);
    expect((res.body as ListItem).text).toBe('Tax the car today');
  });

  it('answers 404 for an item someone else deleted', async () => {
    const item = await add(todo.id, { text: 'Return library books' });
    await t.api('DELETE', `/api/lists/${todo.id}/items/${item.id}`);
    const res = await patch(todo.id, item.id, { text: 'Return books', base: { text: 'Return library books' } });
    expect(res.status).toBe(404);
  });

  it('lets the person apply their version on purpose by sending it again without a base', async () => {
    const item = await add(todo.id, { text: 'Paint fence' });
    await patch(todo.id, item.id, { text: 'Paint the fence green' });
    expect((await patch(todo.id, item.id, { text: 'Paint the fence blue', base: { text: 'Paint fence' } })).status).toBe(409);
    expect((await patch(todo.id, item.id, { text: 'Paint the fence blue' })).status).toBe(200);
    expect((await itemOf(todo.id, item.id))!.text).toBe('Paint the fence blue');
  });
});
