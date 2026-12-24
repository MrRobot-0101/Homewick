import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, ID, Member } from '@homewick/shared';

const push = vi.hoisted(() => ({
  sendNotification: vi.fn(async (..._args: unknown[]) => ({ statusCode: 201, body: '', headers: {} })),
  generateVAPIDKeys: vi.fn(() => ({ publicKey: `B${'k'.repeat(86)}`, privateKey: 'p'.repeat(43) })),
}));
vi.mock('web-push', () => ({ default: push, ...push }));

import { createTestApp, type TestApp } from '../../test/helpers.js';
import { handleSubject, type SubjectState } from '../../core/notification-subjects.js';
import { httpError } from '../../core/util.js';
import { mayClearRemotely } from './endpoints.js';
import { getRuntime, type PushPayload } from './service.js';

/** A made-up area with one kind of thing in it: jobs that are open, done by someone, or gone. */
type Job = { open: boolean; by?: ID; gone?: boolean; onlyFor?: ID[] };

let t: TestApp;
let jobs: Map<string, Job>;
let acted: { id: string; by: ID | null }[];
let trouble: (() => void) | null;
let sam: { member: Member; cookie: string };
let kit: { member: Member; cookie: string };

const HOSTS = { chrome: 'https://fcm.googleapis.com/fcm/send', firefox: 'https://updates.push.services.mozilla.com/wpush/v2', iphone: 'https://web.push.apple.com', edge: 'https://wns2.notify.windows.com/w' };

async function as<T = any>(cookie: string, method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}
const subscribe = (cookie: string, name: string, host: keyof typeof HOSTS = 'chrome') =>
  as(cookie, 'POST', '/api/push/subscriptions', { subscription: { endpoint: `${HOSTS[host]}/${name}`, expirationTime: null, keys: { p256dh: `p-${name}`, auth: `a-${name}` } } });
const feed = async (cookie: string) => (await as<AppNotification[]>(cookie, 'GET', '/api/notifications')).body;
const act = (cookie: string, id: string, action = 'done') => as(cookie, 'POST', '/api/notifications/act', { id, action });
const rt = () => getRuntime(t.app);
const settle = () => rt().idle();
/** Let the areas' news be looked at, and the clearing pushes go, without waiting for the clock. */
const flush = async () => {
  rt().flush();
  await settle();
};
const pushes = () =>
  push.sendNotification.mock.calls.map(([sub, payload]) => ({ to: (sub as { endpoint: string }).endpoint.split('/').pop()!, payload: JSON.parse(payload as string) as PushPayload }));
const sendJob = async (id: string, over: Record<string, unknown> = {}) => {
  await t.app.services.notify!.send({ kind: 'system', title: `Job ${id}`, body: 'Please', url: '/lists', dedupeKey: `job:${id}`, about: { type: 'test-job', id }, ...over });
  await settle();
};
const finish = (id: string, by?: ID) => {
  jobs.set(id, { open: false, by });
  t.app.bus.publish('lists');
};

beforeEach(async () => {
  push.sendNotification.mockReset().mockResolvedValue({ statusCode: 201, body: '', headers: {} });
  t = await createTestApp();
  jobs = new Map();
  acted = [];
  trouble = null;
  handleSubject(t.app, 'test-job', {
    topics: ['lists'],
    state(about, memberId): SubjectState {
      const job = jobs.get(about.id);
      if (about.id === 'broken') throw new Error('cannot tell');
      if (!job || job.gone) return { open: false, how: 'gone' };
      if (!job.open) return { open: false, how: 'done', by: job.by };
      return { open: true, actions: !job.onlyFor || job.onlyFor.includes(memberId) ? ['done'] : [] };
    },
    act(req, about) {
      trouble?.();
      acted.push({ id: about.id, by: req.auth!.memberId });
      finish(about.id);
    },
  });
  sam = await t.addMember({ name: 'Sam', role: 'adult' } as never);
  kit = await t.addMember({ name: 'Kit', role: 'child' } as never);
});
afterEach(() => t.close());

describe('a button on a notification', () => {
  beforeEach(() => void jobs.set('a', { open: true }));

  it('does the thing as the person who pressed it, and ends it for everyone', async () => {
    await sendJob('a');
    const [mine] = await feed(sam.cookie);
    expect(mine).toMatchObject({ actions: ['done'], read: false });
    const res = await act(sam.cookie, mine!.id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, result: 'done', notification: { outcome: 'done', doneBy: sam.member.id, read: true } });
    expect(acted).toEqual([{ id: 'a', by: sam.member.id }]);
    const [theirs] = await feed(kit.cookie);
    expect(theirs).toMatchObject({ outcome: 'done', doneBy: sam.member.id, read: true });
    expect(theirs!.actions).toBeUndefined();
  });

  it('does it once, however many times it is pressed', async () => {
    await sendJob('a');
    const [mine] = await feed(sam.cookie);
    const [theirs] = await feed(kit.cookie);
    const all = await Promise.all([act(sam.cookie, mine!.id), act(sam.cookie, mine!.id), act(sam.cookie, mine!.id)]);
    expect(all.map((r) => r.body.result).sort()).toEqual(['already', 'already', 'done']);
    expect((await act(kit.cookie, theirs!.id)).body.result).toBe('already');
    expect(acted).toHaveLength(1);
  });

  it('does nothing after an undo, and says so instead of "already"', async () => {
    await sendJob('a');
    const [mine] = await feed(sam.cookie);
    const [theirs] = await feed(kit.cookie);
    await act(kit.cookie, theirs!.id);
    expect((await act(sam.cookie, mine!.id)).body.result).toBe('already');
    // Kit takes it back in the app.
    jobs.set('a', { open: true });
    t.app.bus.publish('lists');
    await flush();
    const res = await act(sam.cookie, mine!.id);
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('out_of_date');
    expect(acted.map((a) => a.by)).toEqual([kit.member.id]);
  });

  it('works only on your own notification, and does not say whether someone else’s exists', async () => {
    await sendJob('a');
    const [theirs] = await feed(kit.cookie);
    const wrong = await act(sam.cookie, theirs!.id);
    const missing = await act(sam.cookie, 'no-such-notification');
    expect(wrong.status).toBe(404);
    expect(wrong.body).toEqual(missing.body);
    expect(acted).toEqual([]);
  });

  it('is refused for an action that person may not take, and for words nobody knows', async () => {
    jobs.set('a', { open: true, onlyFor: [sam.member.id] });
    await sendJob('a');
    const [theirs] = await feed(kit.cookie);
    expect(theirs!.actions).toBeUndefined();
    expect((await act(kit.cookie, theirs!.id)).status).toBe(409);
    expect((await act(kit.cookie, theirs!.id, 'renewed')).status).toBe(409);
    expect((await act(kit.cookie, theirs!.id, 'delete-everything')).status).toBe(400);
    expect(acted).toEqual([]);
  });

  it('leaves the notification alone when the thing could not be done', async () => {
    await sendJob('a');
    const [mine] = await feed(sam.cookie);
    trouble = () => {
      throw httpError(403, 'forbidden', 'Ask a grown-up');
    };
    const res = await act(sam.cookie, mine!.id);
    expect(res).toMatchObject({ status: 403, body: { message: 'Ask a grown-up' } });
    expect((await feed(sam.cookie))[0]).toMatchObject({ read: false, actions: ['done'] });
  });

  it('counts as already done when somebody gets there in the same moment', async () => {
    await sendJob('a');
    const [mine] = await feed(sam.cookie);
    trouble = () => {
      jobs.set('a', { open: false, by: kit.member.id });
      throw httpError(409, 'already', 'Too late');
    };
    expect((await act(sam.cookie, mine!.id)).body).toMatchObject({ result: 'already', notification: { doneBy: kit.member.id } });
  });

  it('is refused once out of date', async () => {
    await sendJob('a', { expiresAt: new Date(Date.now() - 1000).toISOString() });
    const [mine] = await feed(sam.cookie);
    expect(mine).toMatchObject({ outcome: 'expired', read: false });
    expect((await act(sam.cookie, mine!.id)).body.error).toBe('out_of_date');
    expect(acted).toEqual([]);
  });

  it('is not sent in the push when that person has buttons turned off, but stays in the app', async () => {
    await subscribe(sam.cookie, 'sam');
    await subscribe(kit.cookie, 'kit');
    await as(sam.cookie, 'PUT', '/api/notifications/prefs', { notificationActions: false });
    await sendJob('a');
    const by = Object.fromEntries(pushes().map((p) => [p.to, p.payload]));
    expect(by.kit!.actions).toEqual(['done']);
    expect(by.sam!.actions).toBeUndefined();
    expect((await feed(sam.cookie))[0]!.actions).toEqual(['done']);
    // What it is about never leaves the server.
    expect(JSON.stringify(by.kit)).not.toContain('test-job');
  });
});

describe('a thing dealt with some other way', () => {
  it('ends its notification for everyone, says who, and counts as read', async () => {
    jobs.set('a', { open: true });
    jobs.set('b', { open: true });
    await sendJob('a');
    await sendJob('b');
    finish('a', kit.member.id);
    await flush();
    const mine = await feed(sam.cookie);
    expect(mine.find((n) => n.title === 'Job a')).toMatchObject({ outcome: 'done', doneBy: kit.member.id, read: true });
    expect(mine.find((n) => n.title === 'Job b')).toMatchObject({ read: false, actions: ['done'] });
    expect((await as(sam.cookie, 'GET', '/api/notifications/unread-count')).body.count).toBe(1);
  });

  it('is left alone when nobody can tell', async () => {
    await sendJob('broken');
    t.app.bus.publish('lists');
    await flush();
    expect((await feed(sam.cookie))[0]).toMatchObject({ read: false });
    expect((await feed(sam.cookie))[0]!.outcome).toBeUndefined();
  });

  it('never comes back if it is undone, and is not sent twice', async () => {
    jobs.set('a', { open: true });
    await sendJob('a');
    finish('a');
    await flush();
    jobs.set('a', { open: true });
    t.app.bus.publish('lists');
    await sendJob('a');
    await flush();
    const mine = await feed(sam.cookie);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.outcome).toBe('done');
  });

  it('a newer notification about the same thing takes the place of the older one', async () => {
    jobs.set('a', { open: true });
    await subscribe(sam.cookie, 'sam', 'iphone');
    await sendJob('a');
    const [first] = await feed(sam.cookie);
    await sendJob('a', { dedupeKey: 'job:a:late', title: 'Job a is late' });
    const mine = await feed(sam.cookie);
    expect(mine.map((n) => n.outcome)).toEqual([undefined, 'replaced']);
    // The new push takes the old one down with it, which is the only kind of clearing an iPhone allows.
    expect(pushes().at(-1)!.payload).toMatchObject({ title: 'Job a is late', clear: [first!.id] });
  });

  it('the button on one that was replaced still does the thing, rather than only looking as if it did', async () => {
    jobs.set('a', { open: true });
    await sendJob('a');
    const [first] = await feed(sam.cookie);
    await sendJob('a', { dedupeKey: 'job:a:late', title: 'Job a is late' });
    expect((await act(sam.cookie, first!.id)).body.result).toBe('done');
    expect(acted).toEqual([{ id: 'a', by: sam.member.id }]);
    expect((await feed(sam.cookie))[0]).toMatchObject({ title: 'Job a is late', outcome: 'done', doneBy: sam.member.id });
    expect((await act(sam.cookie, first!.id)).body.result).toBe('already');
    expect(acted).toHaveLength(1);
  });

  it('one that only ran out of time stays unread and is not worth a push', async () => {
    jobs.set('a', { open: true });
    await subscribe(sam.cookie, 'sam');
    await sendJob('a', { expiresAt: new Date(Date.now() - 1000).toISOString() });
    push.sendNotification.mockClear();
    expect(rt().sweep()).toBeGreaterThan(0);
    await flush();
    expect((await feed(sam.cookie))[0]).toMatchObject({ outcome: 'expired', read: false });
    expect(push.sendNotification).not.toHaveBeenCalled();
  });
});

describe('taking it down on other devices', () => {
  beforeEach(() => {
    jobs.set('a', { open: true });
    jobs.set('b', { open: true });
  });

  it('sends one push per device that still shows it, and never one to an iPhone', async () => {
    await subscribe(sam.cookie, 'sam-chrome', 'chrome');
    await subscribe(sam.cookie, 'sam-iphone', 'iphone');
    await subscribe(kit.cookie, 'kit-firefox', 'firefox');
    await sendJob('a');
    await sendJob('b');
    push.sendNotification.mockClear();
    finish('a', kit.member.id);
    finish('b', kit.member.id);
    await flush();
    const sent = pushes();
    expect(sent.map((p) => p.to).sort()).toEqual(['kit-firefox', 'sam-chrome']);
    for (const p of sent) {
      expect(p.payload.clearOnly).toBe(true);
      expect(p.payload.clear).toHaveLength(2);
      expect(p.payload.unread).toBe(0);
    }
    // Nothing is chased twice.
    push.sendNotification.mockClear();
    t.app.bus.publish('lists');
    await flush();
    expect(push.sendNotification).not.toHaveBeenCalled();
  });

  it('says what happened, for a browser that has to show something', async () => {
    await subscribe(sam.cookie, 'sam');
    await sendJob('a');
    const [mine] = await feed(sam.cookie);
    push.sendNotification.mockClear();
    finish('a', kit.member.id);
    await flush();
    expect(pushes()[0]!.payload).toMatchObject({ id: mine!.id, title: 'Done by Kit', body: 'Job a', clear: [mine!.id] });
  });

  it('an iPhone catches up with its next real notification', async () => {
    await subscribe(sam.cookie, 'sam', 'iphone');
    await sendJob('a');
    const [first] = await feed(sam.cookie);
    finish('a');
    await flush();
    push.sendNotification.mockClear();
    await sendJob('b');
    expect(pushes()).toHaveLength(1);
    expect(pushes()[0]!.payload).toMatchObject({ title: 'Job b', clear: [first!.id], unread: 1 });
    expect(pushes()[0]!.payload.clearOnly).toBeUndefined();
  });

  it('leaves out the device that dealt with it, and one that has taken it down itself', async () => {
    await subscribe(sam.cookie, 'sam');
    await subscribe(kit.cookie, 'kit');
    await sendJob('a');
    const [mine] = await feed(sam.cookie);
    const [theirs] = await feed(kit.cookie);
    push.sendNotification.mockClear();
    await act(sam.cookie, mine!.id);
    expect((await as(kit.cookie, 'POST', '/api/notifications/showing', { ids: [theirs!.id] })).body).toEqual({ close: [theirs!.id] });
    await flush();
    expect(push.sendNotification).not.toHaveBeenCalled();
  });

  it('leaves out a device where it was swept away by hand, without marking it read', async () => {
    await subscribe(sam.cookie, 'sam');
    await sendJob('a');
    const [mine] = await feed(sam.cookie);
    await as(sam.cookie, 'POST', '/api/notifications/closed', { ids: [mine!.id] });
    expect((await feed(sam.cookie))[0]!.read).toBe(false);
    push.sendNotification.mockClear();
    finish('a');
    await flush();
    expect(push.sendNotification).not.toHaveBeenCalled();
  });

  it('still clears what was settled just before a restart', async () => {
    await subscribe(sam.cookie, 'sam');
    await sendJob('a');
    const [mine] = await feed(sam.cookie);
    // As the last run left it: settled, and the push that would have said so never went.
    t.app.db.prepare("UPDATE notifications SET ended_at = ?, outcome = 'done' WHERE id = ?").run(new Date().toISOString(), mine!.id);
    push.sendNotification.mockClear();
    rt().clearLeftovers();
    await flush();
    expect(pushes().map((p) => p.payload.clear)).toEqual([[mine!.id]]);
    push.sendNotification.mockClear();
    rt().clearLeftovers();
    await flush();
    expect(push.sendNotification).not.toHaveBeenCalled();
  });

  it('still clears one that was settled while its own push was on the way', async () => {
    await subscribe(sam.cookie, 'sam');
    let arrive!: () => void;
    push.sendNotification.mockImplementationOnce(() => new Promise((r) => (arrive = () => r({ statusCode: 201, body: '', headers: {} }))));
    jobs.set('slow', { open: true });
    void t.app.services.notify!.send({ kind: 'system', title: 'Job slow', body: 'Please', url: '/lists', dedupeKey: 'job:slow', about: { type: 'test-job', id: 'slow' } });
    await vi.waitFor(() => expect(push.sendNotification).toHaveBeenCalledTimes(1));
    finish('slow');
    // Settled, and the round of clearing pushes has been and gone, before the first push is accepted.
    rt().flush();
    push.sendNotification.mockClear();
    arrive();
    await settle();
    await flush();
    const [mine] = await feed(sam.cookie);
    expect(mine!.outcome).toBe('done');
    expect(pushes().map((p) => p.payload.clear)).toEqual([[mine!.id]]);
  });

  it('splits a great many into pushes small enough to be accepted', async () => {
    await subscribe(sam.cookie, 'sam');
    const names = Array.from({ length: 120 }, (_, i) => `many${i}`);
    for (const name of names) await sendJob(name);
    push.sendNotification.mockClear();
    for (const name of names) finish(name);
    await flush();
    const sent = pushes().map((p) => p.payload);
    expect(sent.map((p) => p.clear!.length)).toEqual([50, 50, 20]);
    expect(new Set(sent.flatMap((p) => p.clear!)).size).toBe(120);
    for (const p of sent) expect(JSON.stringify(p).length).toBeLessThan(3000);
    push.sendNotification.mockClear();
    rt().clearLeftovers();
    await flush();
    expect(push.sendNotification).not.toHaveBeenCalled();
  });

  describe('when somebody else signs in on the same browser', () => {
    const title = 'Job private';
    const mine = () => ({ title, memberIds: [sam.member.id] });
    beforeEach(() => void jobs.set('private', { open: true }));

    it('never sends them what the person before was reminded of', async () => {
      await subscribe(sam.cookie, 'shared');
      await sendJob('private', mine());
      expect(pushes()).toHaveLength(1);
      // The same browser keeps its address and its keys: only the person changes.
      expect((await subscribe(kit.cookie, 'shared')).status).toBe(200);
      push.sendNotification.mockClear();
      finish('private', sam.member.id);
      await flush();
      expect(pushes()).toEqual([]);
      // Nor along with the new person's own next notification.
      jobs.set('own', { open: true });
      await sendJob('own', { memberIds: [kit.member.id] });
      expect(pushes()).toHaveLength(1);
      expect(pushes()[0]!.payload.clear).toBeUndefined();
      expect(JSON.stringify(pushes())).not.toContain(title);
    });

    it('nor when the change happens while the reminder is on its way', async () => {
      await subscribe(sam.cookie, 'shared');
      let arrive!: () => void;
      push.sendNotification.mockImplementationOnce(() => new Promise((ok) => (arrive = () => ok({ statusCode: 201, body: '', headers: {} }))));
      const sending = t.app.services.notify!.send({ kind: 'system', title, body: 'Please', url: '/lists', memberIds: [sam.member.id], about: { type: 'test-job', id: 'private' } });
      await vi.waitFor(() => expect(push.sendNotification).toHaveBeenCalledTimes(1));
      await subscribe(kit.cookie, 'shared');
      arrive();
      await sending;
      await settle();
      push.sendNotification.mockClear();
      finish('private', sam.member.id);
      await flush();
      expect(pushes()).toEqual([]);
    });

    it('but the same person signing in again still has theirs taken down', async () => {
      await subscribe(sam.cookie, 'shared');
      await sendJob('private', mine());
      await subscribe(sam.cookie, 'shared');
      push.sendNotification.mockClear();
      finish('private', kit.member.id);
      await flush();
      expect(pushes()).toHaveLength(1);
      expect(pushes()[0]!.payload).toMatchObject({ clearOnly: true, body: title });
    });
  });

  it('knows which push services may be asked', () => {
    expect(mayClearRemotely(`${HOSTS.chrome}/x`)).toBe(true);
    expect(mayClearRemotely(`${HOSTS.firefox}/x`)).toBe(true);
    expect(mayClearRemotely(`${HOSTS.edge}/x`)).toBe(true);
    expect(mayClearRemotely(`${HOSTS.iphone}/x`)).toBe(false);
    expect(mayClearRemotely('https://api.push.apple.com/x')).toBe(false);
    expect(mayClearRemotely('https://example.org/x')).toBe(false);
  });
});

describe('what a device still shows', () => {
  it('is told to take down what is settled, read, out of date or someone else’s, and to keep the rest', async () => {
    for (const id of ['done', 'read', 'late', 'keep']) jobs.set(id, { open: true });
    await sendJob('done');
    await sendJob('read');
    await sendJob('late', { expiresAt: new Date(Date.now() + 60_000).toISOString() });
    await sendJob('keep');
    const mine = Object.fromEntries((await feed(sam.cookie)).map((n) => [n.title.slice(4), n.id]));
    const theirs = (await feed(kit.cookie))[0]!.id;
    finish('done');
    await flush();
    await as(sam.cookie, 'POST', '/api/notifications/read', { ids: [mine.read] });
    t.app.db.prepare('UPDATE notifications SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1).toISOString(), mine.late);
    const { close } = (await as(sam.cookie, 'POST', '/api/notifications/showing', { ids: [mine.done, mine.read, mine.late, mine.keep, theirs, 'gone-altogether'] })).body;
    expect(close.sort()).toEqual([mine.done, mine.read, mine.late, theirs, 'gone-altogether'].sort());
  });

  it('a wall display follows the thing, not whether one person has read theirs', async () => {
    const display = await t.pairDisplay('Kitchen');
    jobs.set('a', { open: true });
    await sendJob('a');
    const [mine] = await feed(sam.cookie);
    await as(sam.cookie, 'POST', '/api/notifications/read', { ids: [mine!.id] });
    expect((await as(display.cookie, 'POST', '/api/notifications/showing', { ids: [mine!.id] })).body.close).toEqual([]);
    finish('a');
    await flush();
    expect((await as(display.cookie, 'POST', '/api/notifications/showing', { ids: [mine!.id] })).body.close).toEqual([mine!.id]);
  });
});

describe('agenda reminders', () => {
  const soon = () => new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const item = (over = {}) => ({
    id: 'boiler', module: 'house', date: soon(), endDate: null, time: null, title: 'Boiler service', detail: null, icon: '🔧', url: '/house', memberIds: [], adultOnly: true,
    hiddenFrom: [], remindDaysBefore: [7], notifyKind: 'house' as const, ...over,
  });
  const at = () => new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`);

  it('go once the area no longer lists the thing, and never because it could not be read', async () => {
    let list: () => ReturnType<typeof item>[] = () => [item()];
    t.app.registry.agenda('house', () => list());
    await t.app.registry.sendDueReminders(at());
    await settle();
    list = () => {
      throw new Error('database is busy');
    };
    t.app.bus.publish('agenda');
    await flush();
    expect((await feed(sam.cookie))[0]!.outcome).toBeUndefined();
    list = () => [];
    t.app.bus.publish('agenda');
    await flush();
    expect((await feed(sam.cookie))[0]).toMatchObject({ outcome: 'gone', read: true });
  });

  it('go when the thing is moved to another day, or is no longer yours', async () => {
    let current = item({ memberIds: [sam.member.id], adultOnly: false });
    t.app.registry.agenda('house', () => [current]);
    await t.app.registry.sendDueReminders(at());
    current = item({ memberIds: [kit.member.id], adultOnly: false });
    t.app.bus.publish('agenda');
    await flush();
    expect((await feed(sam.cookie))[0]!.outcome).toBe('gone');
  });

  it('offer the area’s own button, run on the item as it is now', async () => {
    let done = false;
    const did = vi.fn(() => {
      done = true;
      t.app.bus.publish('house');
    });
    t.app.registry.agenda('house', () => (done ? [] : [item()]));
    t.app.registry.agendaActions('house', { actions: () => ['done'], route: () => '/api/house/jobs/x/done', act: (_req, i, action) => (did as (...a: unknown[]) => void)(i.id, action) });
    await t.app.registry.sendDueReminders(at());
    const [mine] = await feed(sam.cookie);
    expect(mine!.actions).toEqual(['done']);
    expect((await act(sam.cookie, mine!.id)).body).toMatchObject({ result: 'done', notification: { outcome: 'done', doneBy: sam.member.id } });
    expect(did).toHaveBeenCalledWith('boiler', 'done');
  });

  it('a bill two areas both keep stays with the people it was sent to, whichever area names them', async () => {
    t.app.registry.agenda('renewals', () => [item({ id: 'r1', subject: 'boiler-service', memberIds: [kit.member.id], adultOnly: false })]);
    t.app.registry.agenda('house', () => [item({ subject: 'boiler-service', memberIds: [sam.member.id], adultOnly: false })]);
    await t.app.registry.sendDueReminders(at());
    t.app.bus.publish('agenda');
    await flush();
    const both = [...(await feed(sam.cookie)), ...(await feed(kit.cookie))];
    expect(both.length).toBeGreaterThan(0);
    expect(both.every((n) => n.outcome === undefined)).toBe(true);
  });

  it('offer no button for a bill two areas both keep, which goes only when neither lists it', async () => {
    let renewals = [item({ id: 'r1', subject: 'boiler-service' })];
    let house = [item({ subject: 'boiler-service' })];
    t.app.registry.agenda('house', () => house);
    t.app.registry.agenda('renewals', () => renewals);
    t.app.registry.agendaActions('house', { actions: () => ['done'], route: () => '/api/house/jobs/x/done', act: () => undefined });
    await t.app.registry.sendDueReminders(at());
    expect((await feed(sam.cookie))[0]!.actions).toBeUndefined();
    house = [];
    t.app.bus.publish('agenda');
    await flush();
    expect((await feed(sam.cookie))[0]!.outcome).toBeUndefined();
    renewals = [];
    t.app.bus.publish('agenda');
    await flush();
    expect((await feed(sam.cookie))[0]!.outcome).toBe('gone');
  });
});
