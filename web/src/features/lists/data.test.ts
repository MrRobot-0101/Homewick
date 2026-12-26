import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** List changes waiting their turn while people come and go on one browser. */

let requests: { method: string; answer(status: number, body?: unknown): void }[];

beforeEach(() => {
  vi.resetModules();
  requests = [];
  vi.stubGlobal('fetch', (_url: string, init: { method: string }) =>
    new Promise<Response>((resolve) => requests.push({ method: init.method, answer: (status, body = {}) => resolve(Response.json(body, { status })) })),
  );
});
afterEach(() => vi.unstubAllGlobals());

const settle = () => new Promise((r) => setTimeout(r, 30));
const sent = (n: number) => vi.waitFor(() => expect(requests).toHaveLength(n));

async function open() {
  const owner = await import('../../lib/sessionOwner');
  const { outbox } = await import('../../lib/outbox');
  const storage = await import('../../lib/outbox/storage');
  const data = await import('./data');
  const signIn = (who: string | null) => {
    outbox.setOwner(who);
    owner.setSessionOwner(who);
  };
  signIn('anna');
  return { owner, outbox, data, signIn, kept: async () => (await storage.loadEntries()).map((e) => `${e.owner}: ${(e.body as { text: string }).text}`) };
}

describe('items still waiting their turn', () => {
  it('are never sent as the next person, and wait for their own', async () => {
    const { data, signIn, kept } = await open();
    void data.addItem('l1', { text: 'Milk' }, 'anna').saved;
    void data.addItem('l1', { text: 'Eggs' }, 'anna').saved;
    await sent(1);
    signIn('ben');
    requests[0]!.answer(200, { id: 'i1' });
    await settle();
    expect(requests).toHaveLength(1);
    expect(await kept()).toEqual(['anna: Eggs']);
    signIn('anna');
    await sent(2);
  });

  it('go with the rest of their maker’s unsent changes when they sign out', async () => {
    const { owner, outbox, data, signIn, kept } = await open();
    void data.addItem('l1', { text: 'Milk' }, 'anna').saved;
    void data.addItem('l1', { text: 'Eggs' }, 'anna').saved;
    await sent(1);
    signIn(null);
    owner.dropUnsent('anna');
    await outbox.discardOwner('anna');
    signIn('ben');
    requests[0]!.answer(401, { error: 'unauthenticated' });
    await settle();
    expect(requests).toHaveLength(1);
    expect(await kept()).toEqual([]);
  });

  it('that cannot be kept for later (clearing ticked items) are not sent by anyone else', async () => {
    const { data, signIn } = await open();
    void data.addItem('l1', { text: 'Milk' }, 'anna').saved;
    const cleared = data.clearDone('l1');
    await sent(1);
    signIn('ben');
    requests[0]!.answer(200, { id: 'i1' });
    expect(await cleared).toBeNull();
    await settle();
    expect(requests).toHaveLength(1);
  });
});

describe('adding by name on a shopping list', () => {
  const row = (id: string, done: boolean) => ({ id, listId: 'l1', text: 'Milk', quantity: '', section: '', notes: '', done, doneBy: null, doneAt: null, assigneeId: null, dueDate: null, sortOrder: 0, createdBy: null, createdAt: '' });
  const list = (items: ReturnType<typeof row>[]) => ({ id: 'l1', name: 'Shopping', type: 'shopping' as const, icon: '', color: '', sortOrder: 0, archived: false, itemCount: items.length, openCount: 0, createdAt: '', items });

  it('brings back the ticked one only when none is waiting to be bought', async () => {
    const { data } = await open();
    data.addOrRevive(list([row('old', true)]), 'milk', 'anna');
    await sent(1);
    expect(requests[0]!.method).toBe('PATCH');
    requests[0]!.answer(200, row('old', false));
    data.addOrRevive(list([row('old', true), row('new', false)]), 'milk', 'anna');
    await sent(2);
    // Added, so that the server tops up the open one.
    expect(requests[1]!.method).toBe('POST');
  });
});
