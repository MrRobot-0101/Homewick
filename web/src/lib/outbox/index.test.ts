import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The outbox while people come and go. (The queue's own rules are tested in server/src/test/outbox.test.ts.) */

const change = (text: string) => ({
  method: 'POST' as const,
  path: '/api/lists/l1/items',
  body: { text },
  label: `Add “${text}” to Shopping`,
  topic: 'lists' as const,
  effect: { type: 'chore.tick' as const, choreId: text, title: text, date: '2026-12-01' as never, assigneeId: null, done: true, doneBy: null },
});

/** Requests made, each waiting for the test to answer it. */
let requests: { headers: Record<string, string>; answer(status: number, body?: unknown): void }[];

beforeEach(() => {
  vi.resetModules();
  requests = [];
  vi.stubGlobal('fetch', (_url: string, init: { headers: Record<string, string> }) =>
    new Promise<Response>((resolve) => requests.push({ headers: init.headers, answer: (status, body = {}) => resolve(Response.json(body, { status })) })),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  const { outbox } = await import('./index');
  const storage = await import('./storage');
  outbox.setOwner('anna');
  return { outbox, storage, kept: async () => (await storage.loadEntries()).map((e) => e.label) };
}
const sent = (n: number) => vi.waitFor(() => expect(requests).toHaveLength(n));
const settle = () => new Promise((r) => setTimeout(r, 30));

describe('a change on its way when its maker signs out', () => {
  it('is not written back once discarded', async () => {
    const { outbox, kept } = await open();
    const done = outbox.send(change('Milk'));
    await sent(1);
    outbox.setOwner(null);
    await outbox.discardOwner('anna');
    requests[0]!.answer(401, { error: 'unauthenticated' });
    await done;
    await settle();
    expect(await kept()).toEqual([]);
  });

  it('is not written back when another tab discarded it', async () => {
    const { outbox, storage, kept } = await open();
    const done = outbox.send(change('Milk'));
    await sent(1);
    await storage.removeEntries((await storage.loadEntries()).map((e) => e.id));
    requests[0]!.answer(503);
    await done;
    await settle();
    expect(await kept()).toEqual([]);
  });
});

describe('whose changes are sent', () => {
  it('says on each request whose change it is, so the server can refuse it under another sign-in', async () => {
    const { outbox } = await open();
    void outbox.send(change('Milk'));
    await sent(1);
    expect(requests[0]!.headers['X-Homewick-Change-Owner']).toBe('anna');
  });

  it('stops as soon as somebody else is signed in, and keeps the rest for their maker', async () => {
    const { outbox, kept } = await open();
    void outbox.send(change('Milk'));
    void outbox.send(change('Eggs'));
    await sent(1);
    outbox.setOwner('ben');
    requests[0]!.answer(200, { id: 'i1' });
    await settle();
    expect(requests).toHaveLength(1);
    expect(await kept()).toEqual(['Add “Eggs” to Shopping']);
    outbox.setOwner('anna');
    await sent(2);
    expect(requests[1]!.headers['X-Homewick-Change-Owner']).toBe('anna');
  });

  it('keeps a change the server refuses because somebody else is signed in', async () => {
    const { outbox, kept } = await open();
    const done = outbox.send(change('Milk'));
    await sent(1);
    requests[0]!.answer(401, { error: 'signed_in_changed', message: 'Someone else is signed in on this device now.' });
    expect(await done).toBeNull();
    expect(await kept()).toEqual(['Add “Milk” to Shopping']);
  });

  it('keeps a change handed over for someone no longer signed in, without sending it', async () => {
    const { outbox, kept } = await open();
    outbox.setOwner('ben');
    expect(await outbox.send(change('Milk'), 'anna')).toBeNull();
    await settle();
    expect(requests).toHaveLength(0);
    expect(await kept()).toEqual(['Add “Milk” to Shopping']);
  });

  it('sends queued changes of the same person after they sign in again', async () => {
    const { outbox } = await open();
    const done = outbox.send(change('Milk'));
    await sent(1);
    requests[0]!.answer(401, { error: 'unauthenticated' });
    await done;
    outbox.setOwner(null);
    outbox.setOwner('anna');
    await sent(2);
  });
});
