import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, BinCollection, ChoreOccurrence, EventOccurrence, Member, NotificationPrefs, UpcomingReminder } from '@homewick/shared';

const push = vi.hoisted(() => ({
  sendNotification: vi.fn(async (..._args: unknown[]) => ({ statusCode: 201, body: '', headers: {} })),
  generateVAPIDKeys: vi.fn(() => ({ publicKey: `B${'k'.repeat(86)}`, privateKey: 'p'.repeat(43) })),
}));
vi.mock('web-push', () => ({ default: push, ...push }));

import { createTestApp, type TestApp } from '../../test/helpers.js';
import { dueReminders, getRuntime, pruneNotifications, runReminderTick } from './index.js';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

let t: TestApp;
let sam: { member: Member; cookie: string };
let kit: { member: Member; cookie: string };

/** Authenticated request as any member. */
async function as<T = any>(cookie: string, method: Method, url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T };
}

const subscription = (name: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, expirationTime: null, keys: { p256dh: `p256-${name}`, auth: `auth-${name}` } });
const subscribe = (cookie: string, name: string) => as(cookie, 'POST', '/api/push/subscriptions', { subscription: subscription(name) });
const feed = async (cookie: string) => (await as<AppNotification[]>(cookie, 'GET', '/api/notifications')).body;
const setPrefs = (cookie: string, prefs: Partial<NotificationPrefs>) => as<NotificationPrefs>(cookie, 'PUT', '/api/notifications/prefs', prefs);
const send = (input: Parameters<NonNullable<TestApp['app']['services']['notify']>['send']>[0]) => t.app.services.notify!.send(input);
const settle = () => getRuntime(t.app).idle();

/** What each push call carried: the endpoint and the decoded payload. */
const pushes = () =>
  push.sendNotification.mock.calls.map(([sub, payload]) => ({
    endpoint: (sub as { endpoint: string }).endpoint,
    payload: JSON.parse(payload as string) as { title: string; body: string; url: string; kind: string; id: string },
  }));
const pushedTo = () => pushes().map((p) => p.endpoint.split('/').pop()).sort();

function occurrence(over: Partial<EventOccurrence> & Pick<EventOccurrence, 'id' | 'title' | 'start'>): EventOccurrence {
  const start = over.occurrenceStart ?? over.start;
  const end = over.end ?? over.start;
  return {
    description: '',
    location: '',
    categoryId: null,
    memberIds: [],
    allDay: false,
    end,
    rrule: null,
    exdates: [],
    reminders: [],
    albumId: null, place: null, guestIds: [], booking: null,
    source: 'local',
    feedId: null,
    createdBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    occurrenceId: `${over.id}:${start}`,
    occurrenceStart: start,
    occurrenceEnd: over.occurrenceEnd ?? end,
    isRecurring: false,
    ...over,
  };
}

/** Stub the calendar service: returns the occurrences whose (UTC) day overlaps the asked-for range. */
function stubEvents(list: EventOccurrence[]) {
  const occurrences = vi.fn((from: string, to: string) =>
    list.filter((o) => o.occurrenceEnd.slice(0, 10) >= from.slice(0, 10) && o.occurrenceStart.slice(0, 10) <= to.slice(0, 10)),
  );
  t.app.services.events = { occurrences };
  return occurrences;
}
function stubBins(list: BinCollection[]) {
  const upcoming = vi.fn((_days: number) => list);
  t.app.services.bins = { upcoming };
  return upcoming;
}
function stubChores(list: ChoreOccurrence[]) {
  const schedule = vi.fn((from: string, to: string) => list.filter((c) => c.date >= from && c.date <= to));
  t.app.services.chores = { schedule };
  return schedule;
}
const collection = (date: string, names: string[], moved = false): BinCollection => ({
  date,
  moved,
  bins: names.map((name, i) => ({ id: `bin${i}`, name, color: '#3E8E5A', icon: '♻️' })),
});
const chore = (title: string, date: string, assigneeId: string | null, done = false): ChoreOccurrence => ({
  id: `${title}:${date}`,
  choreId: title,
  title,
  icon: '🧹',
  points: 1,
  date,
  assigneeId,
  done,
  doneBy: null,
  doneAt: null,
});

beforeEach(async () => {
  push.sendNotification.mockReset();
  push.sendNotification.mockImplementation(async () => ({ statusCode: 201, body: '', headers: {} }));
  push.generateVAPIDKeys.mockClear();
  t = await createTestApp();
  sam = await t.addMember({ name: 'Sam', role: 'adult' });
  kit = await t.addMember({ name: 'Kit', role: 'child' });
  // Start every test from a household with nothing scheduled.
  stubEvents([]);
  stubBins([]);
  stubChores([]);
});

afterEach(async () => {
  await t.close();
  vi.restoreAllMocks();
});

describe('who a push is for', () => {
  it('names the member it was sent to', async () => {
    await subscribe(sam.cookie, 'sams-phone');
    await send({ kind: 'system', title: 'For Sam', body: '', url: '/', memberIds: [sam.member.id] });
    await settle();
    expect(pushes().map((p) => (p.payload as { to?: string }).to)).toEqual([sam.member.id]);
  });
});

describe('push keys and subscriptions', () => {
  it('generates VAPID keys once and serves the public key', async () => {
    const first = await t.api('GET', '/api/push/key');
    const again = await as(sam.cookie, 'GET', '/api/push/key');
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ publicKey: `B${'k'.repeat(86)}` });
    expect(again.body).toEqual(first.body);
    expect(push.generateVAPIDKeys).toHaveBeenCalledTimes(1);
    const stored = t.app.db.prepare('SELECT public_key FROM push_vapid').all();
    expect(stored).toEqual([{ public_key: first.body.publicKey }]);
  });

  it('stores a subscription per member, upserts by endpoint and removes it on request', async () => {
    expect((await subscribe(t.cookie, 'alex-phone')).status).toBe(200);
    expect((await subscribe(t.cookie, 'alex-phone')).status).toBe(200); // same device again: no duplicate
    await subscribe(sam.cookie, 'sam-phone');
    const rows = t.app.db.prepare('SELECT endpoint, member_id FROM push_subscriptions ORDER BY endpoint').all();
    expect(rows).toEqual([
      { endpoint: subscription('alex-phone').endpoint, member_id: t.admin.id },
      { endpoint: subscription('sam-phone').endpoint, member_id: sam.member.id },
    ]);

    // The same browser signing in as someone else moves the subscription to them.
    await subscribe(sam.cookie, 'alex-phone');
    expect(t.app.db.prepare('SELECT member_id FROM push_subscriptions WHERE endpoint = ?').get(subscription('alex-phone').endpoint)).toEqual({
      member_id: sam.member.id,
    });

    const gone = await as(sam.cookie, 'DELETE', '/api/push/subscriptions', { endpoint: subscription('alex-phone').endpoint });
    expect(gone.status).toBe(200);
    const viaQuery = await as(sam.cookie, 'DELETE', `/api/push/subscriptions?endpoint=${encodeURIComponent(subscription('sam-phone').endpoint)}`);
    expect(viaQuery.status).toBe(200);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get()).toEqual({ n: 0 });
  });

  it('only accepts addresses on the browser makers\' push services', async () => {
    const keys = { p256dh: 'a', auth: 'b' };
    for (const endpoint of [
      'https://10.0.0.5:8443/internal/admin?x=1',
      'https://127.0.0.1/x',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/x',
      'https://push.example.test/send/x',
      'https://fcm.googleapis.com.evil.example/x',
      'https://evil.example/fcm.googleapis.com',
      'https://fcm.googleapis.com:8443/x',
      'https://user:pass@fcm.googleapis.com/x',
      'https://push.apple.com/x', // the bare domain is not a push host: only names under it are
    ]) {
      const res = await t.api('POST', '/api/push/subscriptions', { subscription: { endpoint, keys } });
      expect(res.status, endpoint).toBe(400);
    }
    for (const endpoint of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/abc',
      'https://wns2-par02p.notify.windows.com/w/?token=abc',
      'https://fcm.googleapis.com:443/fcm/send/def',
    ]) {
      expect((await t.api('POST', '/api/push/subscriptions', { subscription: { endpoint, keys } })).status, endpoint).toBe(200);
    }
  });

  it('keeps a subscription with its owner: someone who only knows the address cannot replace or remove it', async () => {
    await subscribe(t.cookie, 'alex-phone');
    const endpoint = subscription('alex-phone').endpoint;
    // Another member with a different secret cannot take the address over...
    const taken = await as(sam.cookie, 'POST', '/api/push/subscriptions', { subscription: { endpoint, keys: { p256dh: 'mine', auth: 'not-the-same' } } });
    expect(taken.status).toBe(403);
    // ...nor delete it.
    expect((await as(sam.cookie, 'DELETE', '/api/push/subscriptions', { endpoint })).status).toBe(200);
    expect(t.app.db.prepare('SELECT member_id, p256dh FROM push_subscriptions WHERE endpoint = ?').get(endpoint)).toEqual({ member_id: t.admin.id, p256dh: 'p256-alex-phone' });
    // The owner can update and remove it.
    expect((await as(t.cookie, 'POST', '/api/push/subscriptions', { subscription: { endpoint, keys: { p256dh: 'new', auth: 'newer' } } })).status).toBe(200);
    expect((await as(t.cookie, 'DELETE', '/api/push/subscriptions', { endpoint })).status).toBe(200);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get()).toEqual({ n: 0 });
  });

  it('never sends to a stored address that is not a push service, and forgets it', async () => {
    t.app.db
      .prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, member_id, session_id, user_agent, created_at, updated_at) VALUES ('old1', 'https://10.0.0.5:8443/internal', 'p', 'a', ?, NULL, '', 'x', 'x')")
      .run(t.admin.id);
    await subscribe(t.cookie, 'alex-phone');
    await send({ kind: 'system', title: 'Hello', body: 'There', url: '/' });
    await settle();
    expect(pushedTo()).toEqual(['alex-phone']);
    expect(t.app.db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE id = 'old1'").get()).toEqual({ n: 0 });
  });

  it('accepts a host only when it is written plainly', async () => {
    const save = (endpoint: string) => as(sam.cookie, 'POST', '/api/push/subscriptions', { subscription: { ...subscription('x'), endpoint } });
    for (const endpoint of ['https://192.168.1.10%2enotify.windows.com/x', 'https://push.example%2enotify.windows.com/x', 'https://push.example;a.notify.windows.com/x', 'https://fcm.googleapis.com\\x']) {
      expect((await save(endpoint)).status, endpoint).toBe(400);
    }
    expect((await save('https://wns2-db5p.notify.windows.com/w/?token=BQYAAA%2bBz%3d')).status).toBe(200);
    expect((await save('https://web.push.apple.com:443/QOb')).status).toBe(200);
  });

  it('keeps a limited number of subscriptions for one browser and for one person', async () => {
    const mine = () => (t.app.db.prepare('SELECT endpoint FROM push_subscriptions WHERE member_id = ?').all(sam.member.id) as { endpoint: string }[]).map((r) => r.endpoint.split('/').pop());
    for (const name of ['one', 'two', 'three', 'four', 'five']) expect((await subscribe(sam.cookie, name)).status).toBe(200);
    expect(mine().sort()).toEqual(['five', 'four', 'three']);

    const insert = t.app.db.prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, member_id, created_at, updated_at) VALUES (?, ?, 'p', 'a', ?, ?, ?)");
    for (let i = 0; i < 30; i++) {
      const at = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
      insert.run(`old${i}`, `https://fcm.googleapis.com/fcm/send/old${i}`, sam.member.id, at, at);
    }
    await subscribe(sam.cookie, 'six');
    expect(mine()).toHaveLength(20);
    expect(mine()).toContain('six');
    expect(mine()).not.toContain('old0');
  });

  it('sends a few pushes at a time, and all of them in the end', async () => {
    const insert = t.app.db.prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, member_id, created_at, updated_at) VALUES (?, ?, 'p', 'a', ?, '2026-01-01', '2026-01-01')");
    for (let i = 0; i < 15; i++) insert.run(`s${i}`, `https://fcm.googleapis.com/fcm/send/s${i}`, sam.member.id);
    const waiting: (() => void)[] = [];
    let most = 0;
    push.sendNotification.mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        most = Math.max(most, waiting.length);
      });
      return { statusCode: 201, body: '', headers: {} };
    });
    await send({ kind: 'system', title: 'Many', body: '', url: '/', memberIds: [sam.member.id] });
    for (let i = 0; i < 100 && push.sendNotification.mock.calls.length < 15; i++) {
      await new Promise((r) => setImmediate(r));
      waiting.splice(0).forEach((done) => done());
    }
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    waiting.splice(0).forEach((done) => done());
    await settle();
    expect(push.sendNotification).toHaveBeenCalledTimes(15);
    expect(most).toBe(6);
  });

  it('sends nothing to a browser whose device is not trusted and confirmed', async () => {
    await subscribe(sam.cookie, 'sam-phone');
    const device = (t.app.db.prepare('SELECT x.device_id AS id FROM sessions x JOIN push_subscriptions s ON s.session_id = x.id').get() as { id: string }).id;
    const set = (status: string, via: string, decided: string | null) => t.app.db.prepare('UPDATE devices SET status = ?, requested_via = ?, decided_at = ? WHERE id = ?').run(status, via, decided, device);
    const reaches = async () => {
      push.sendNotification.mockClear();
      await send({ kind: 'system', title: 'News', body: '', url: '/', memberIds: [sam.member.id] });
      await settle();
      return pushedTo().length === 1;
    };
    set('approved', 'migrated', null);
    expect(await reaches()).toBe(false);
    set('pending', 'migrated', null);
    expect(await reaches()).toBe(false);
    set('approved', 'migrated', '2026-01-01T00:00:00.000Z');
    expect(await reaches()).toBe(true);
  });

  it('rejects malformed subscriptions', async () => {
    const insecure = await t.api('POST', '/api/push/subscriptions', { subscription: { endpoint: 'http://fcm.googleapis.com/x', keys: { p256dh: 'a', auth: 'b' } } });
    expect(insecure.status).toBe(400);
    const noKeys = await t.api('POST', '/api/push/subscriptions', { subscription: { endpoint: 'https://fcm.googleapis.com/x' } });
    expect(noKeys.status).toBe(400);
    expect((await t.api('DELETE', '/api/push/subscriptions', {})).status).toBe(400);
  });
});

describe('notify.send', () => {
  it('stores one notification per member and pushes { title, body, url, kind, id } to their devices', async () => {
    await subscribe(t.cookie, 'alex-phone');
    await subscribe(t.cookie, 'alex-laptop');
    await subscribe(sam.cookie, 'sam-phone');
    const publish = vi.spyOn(t.app.bus, 'publish');

    await send({ kind: 'system', title: 'Boiler service booked', body: 'Thursday morning', url: '/calendar?date=2026-12-10' });
    await settle();

    for (const who of [t.cookie, sam.cookie, kit.cookie]) {
      const items = await feed(who);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ kind: 'system', title: 'Boiler service booked', body: 'Thursday morning', url: '/calendar?date=2026-12-10', read: false });
      expect(Object.keys(items[0]).sort()).toEqual(['body', 'createdAt', 'id', 'kind', 'read', 'title', 'url']);
    }
    expect(publish).toHaveBeenCalledWith('notifications');

    expect(pushedTo()).toEqual(['alex-laptop', 'alex-phone', 'sam-phone']);
    const alexId = (await feed(t.cookie))[0].id;
    const samId = (await feed(sam.cookie))[0].id;
    for (const p of pushes()) {
      expect(Object.keys(p.payload).sort()).toEqual(['body', 'id', 'kind', 'title', 'to', 'unread', 'url']);
      expect(p.payload).toMatchObject({ title: 'Boiler service booked', body: 'Thursday morning', url: '/calendar?date=2026-12-10', kind: 'system' });
      expect(p.payload.id).toBe(p.endpoint.endsWith('sam-phone') ? samId : alexId);
    }
    // VAPID details travel with every call rather than as global state.
    const options = push.sendNotification.mock.calls[0][2] as { vapidDetails: { publicKey: string; subject: string } };
    expect(options.vapidDetails.publicKey).toBe(`B${'k'.repeat(86)}`);
    expect(options.vapidDetails.subject).toMatch(/^(mailto:|https:)/);
  });

  it('targets only the named members and never the member who caused it', async () => {
    await subscribe(t.cookie, 'alex');
    await subscribe(sam.cookie, 'sam');
    await subscribe(kit.cookie, 'kit');

    await send({ kind: 'system', title: 'Just for two', body: '', url: '/', memberIds: [sam.member.id, kit.member.id, 'no-such-member'] });
    await settle();
    expect(await feed(t.cookie)).toHaveLength(0);
    expect(await feed(sam.cookie)).toHaveLength(1);
    expect(await feed(kit.cookie)).toHaveLength(1);
    expect(pushedTo()).toEqual(['kit', 'sam']);

    push.sendNotification.mockClear();
    await send({ kind: 'system', title: 'Sam added milk', body: '', url: '/lists', exceptMemberId: sam.member.id });
    await send({ kind: 'system', title: 'Only Sam, by Sam', body: '', url: '/lists', memberIds: [sam.member.id], exceptMemberId: sam.member.id });
    await send({ kind: 'system', title: 'Empty list means everyone', body: '', url: '/', memberIds: [], exceptMemberId: null });
    await settle();
    expect((await feed(t.cookie)).map((n) => n.title)).toEqual(['Empty list means everyone', 'Sam added milk']);
    expect((await feed(sam.cookie)).map((n) => n.title)).toEqual(['Empty list means everyone', 'Just for two']);
    expect((await feed(kit.cookie)).map((n) => n.title)).toEqual(['Empty list means everyone', 'Sam added milk', 'Just for two']);
    expect(pushes().filter((p) => p.payload.title === 'Sam added milk').map((p) => p.endpoint.split('/').pop()).sort()).toEqual(['alex', 'kit']);
  });

  it("respects each recipient's preferences, by kind or by the named pref", async () => {
    await subscribe(t.cookie, 'alex');
    await subscribe(sam.cookie, 'sam');
    await setPrefs(sam.cookie, { listChanges: false, placeReminders: false });
    await setPrefs(t.cookie, { eventReminders: false });

    await send({ kind: 'list', title: 'Milk added', body: '', url: '/lists' }); // listChanges
    await send({ kind: 'event', title: 'Swimming soon', body: '', url: '/calendar' }); // eventReminders
    await send({ kind: 'digest', title: 'Your day', body: '', url: '/' }); // dailyDigest: off by default
    await send({ kind: 'system', title: 'Arrived at school', body: '', url: '/', pref: 'placeReminders' });
    await send({ kind: 'system', title: 'Always delivered', body: '', url: '/' });
    await settle();

    expect((await feed(t.cookie)).map((n) => n.title).sort()).toEqual(['Always delivered', 'Arrived at school', 'Milk added']);
    expect((await feed(sam.cookie)).map((n) => n.title).sort()).toEqual(['Always delivered', 'Swimming soon']);
    expect(pushes().filter((p) => p.endpoint.endsWith('/sam')).map((p) => p.payload.title).sort()).toEqual(['Always delivered', 'Swimming soon']);
    expect(pushes().some((p) => p.payload.title === 'Your day')).toBe(false);
  });

  it('is idempotent per recipient for a dedupeKey', async () => {
    await subscribe(t.cookie, 'alex');
    await subscribe(sam.cookie, 'sam');
    const publish = vi.spyOn(t.app.bus, 'publish');

    await send({ kind: 'bin', title: 'Bins tonight', body: '', url: '/', dedupeKey: 'bin:2026-12-10', memberIds: [t.admin.id] });
    await send({ kind: 'bin', title: 'Bins tonight', body: '', url: '/', dedupeKey: 'bin:2026-12-10', memberIds: [t.admin.id] });
    await settle();
    expect(await feed(t.cookie)).toHaveLength(1);
    expect(pushedTo()).toEqual(['alex']);
    expect(publish).toHaveBeenCalledTimes(1);

    // The key is per recipient: Sam has not had this one yet, Alex is not told twice.
    await send({ kind: 'bin', title: 'Bins tonight', body: '', url: '/', dedupeKey: 'bin:2026-12-10' });
    await settle();
    expect(await feed(t.cookie)).toHaveLength(1);
    expect(await feed(sam.cookie)).toHaveLength(1);
    expect(pushedTo()).toEqual(['alex', 'sam']);

    // No key, no dedupe.
    await send({ kind: 'bin', title: 'Bins tonight', body: '', url: '/', memberIds: [t.admin.id] });
    await send({ kind: 'bin', title: 'Bins tonight', body: '', url: '/', memberIds: [t.admin.id] });
    expect(await feed(t.cookie)).toHaveLength(3);
  });

  it('prunes subscriptions the push service says are gone, keeps the rest, and never throws', async () => {
    await subscribe(t.cookie, 'expired');
    await subscribe(t.cookie, 'missing');
    await subscribe(t.cookie, 'flaky');
    await subscribe(t.cookie, 'healthy');
    push.sendNotification.mockImplementation(async (sub: unknown) => {
      const endpoint = (sub as { endpoint: string }).endpoint;
      if (endpoint.endsWith('expired')) throw Object.assign(new Error('Gone'), { statusCode: 410 });
      if (endpoint.endsWith('missing')) throw Object.assign(new Error('Not found'), { statusCode: 404 });
      if (endpoint.endsWith('flaky')) throw Object.assign(new Error('Server error'), { statusCode: 500 });
      return { statusCode: 201, body: '', headers: {} };
    });

    await expect(send({ kind: 'system', title: 'Hello', body: '', url: '/', memberIds: [t.admin.id] })).resolves.toBeUndefined();
    await settle();

    const left = (t.app.db.prepare('SELECT endpoint FROM push_subscriptions ORDER BY endpoint').all() as { endpoint: string }[]).map((r) => r.endpoint.split('/').pop());
    expect(left).toEqual(['flaky', 'healthy']);
    expect(await feed(t.cookie)).toHaveLength(1); // the in-app notification is stored regardless

    push.sendNotification.mockImplementation(async () => {
      throw new Error('getaddrinfo ENOTFOUND push.example.test');
    });
    await expect(send({ kind: 'system', title: 'Offline', body: '', url: '/' })).resolves.toBeUndefined();
    await settle();
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get()).toEqual({ n: 2 });
    // Garbage input is logged, not thrown.
    await expect(send(undefined as never)).resolves.toBeUndefined();
  });

  it('stops pushing to a device once its member signs out there', async () => {
    await subscribe(sam.cookie, 'sam-phone');
    await as(sam.cookie, 'POST', '/api/auth/logout');
    await send({ kind: 'system', title: 'After logout', body: '', url: '/' });
    await settle();
    expect(pushedTo()).toEqual([]);
    expect(pruneNotifications(t.app).subscriptions).toBe(1);
  });

  it('sends household-wide news to wall displays but never member-targeted pushes', async () => {
    const display = (await t.pairDisplay('Kitchen')).cookie;

    expect((await subscribe(display, 'wall')).status).toBe(200);
    expect(t.app.db.prepare('SELECT member_id FROM push_subscriptions').get()).toEqual({ member_id: null });
    await subscribe(t.cookie, 'alex');

    await send({ kind: 'system', title: 'For Alex', body: '', url: '/', memberIds: [t.admin.id] });
    await settle();
    expect(pushedTo()).toEqual(['alex']);

    push.sendNotification.mockClear();
    await send({ kind: 'system', title: 'For everyone', body: '', url: '/' });
    await settle();
    expect(pushedTo()).toEqual(['alex', 'wall']);

    // A display has no feed of its own and cannot change anything else.
    expect((await as(display, 'GET', '/api/notifications')).body).toEqual([]);
    expect((await as(display, 'GET', '/api/notifications/unread-count')).body).toEqual({ count: 0 });
    expect((await as(display, 'GET', '/api/notifications/upcoming')).body).toEqual([]);
    expect((await as(display, 'PUT', '/api/notifications/prefs', { dailyDigest: true })).status).toBe(403);
    expect((await as(display, 'POST', '/api/notifications/test')).status).toBe(403);
  });

  it('keeps news of an area off a wall display that is not set up to show it', async () => {
    await subscribe((await t.pairDisplay('Kitchen')).cookie, 'kitchen');
    await subscribe((await t.pairDisplay('Porch', { areas: ['chores'] })).cookie, 'porch');
    await send({ kind: 'list', title: 'Things were added', body: 'Milk', url: '/lists' });
    await settle();
    expect(pushedTo()).toEqual(['kitchen']);

    push.sendNotification.mockClear();
    await send({ kind: 'chore', title: 'A chore', body: '', url: '/chores' });
    await send({ kind: 'system', title: 'For the house', body: '', url: '/' });
    await settle();
    expect(pushedTo()).toEqual(['kitchen', 'kitchen', 'porch', 'porch']);
  });
});

describe('feed', () => {
  it('is not to be kept by the device when it mentions a medicine, a place or the smart home', async () => {
    const insert = t.app.db.prepare('INSERT INTO notifications (id, member_id, kind, title, body, url, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const cacheControl = async () => (await t.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: t.cookie } })).headers['cache-control'];
    insert.run('n1', t.admin.id, 'system', 'Welcome', '', '/', null, '2026-12-01T10:00:00.000Z');
    expect(await cacheControl()).toBeUndefined();
    insert.run('n2', t.admin.id, 'system', 'Buy bread', 'You’ve arrived at the shop.', '/', 'place-reminder:r1:2026', '2026-12-02T10:00:00.000Z');
    expect(await cacheControl()).toBe('no-store');
    t.app.db.prepare('DELETE FROM notifications WHERE id = ?').run('n2');
    insert.run('n3', t.admin.id, 'medicine', 'Time for your tablet', '', '/', null, '2026-12-03T10:00:00.000Z');
    expect(await cacheControl()).toBe('no-store');
    t.app.db.prepare('DELETE FROM notifications WHERE id = ?').run('n3');
    insert.run('n4', t.admin.id, 'smarthome', 'Everyone is out and something is open', 'Back door is open.', '/smarthome', 'smarthome:everyone-left:2026', '2026-12-04T10:00:00.000Z');
    expect(await cacheControl()).toBe('no-store');
  });

  it('lists the caller’s notifications newest first, counts unread and marks read', async () => {
    const insert = t.app.db.prepare('INSERT INTO notifications (id, member_id, kind, title, body, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (let i = 1; i <= 5; i++) insert.run(`n${i}`, t.admin.id, 'system', `Note ${i}`, '', '/', `2026-12-0${i}T10:00:00.000Z`);
    insert.run('s1', sam.member.id, 'system', 'For Sam', '', '/', '2026-12-03T10:00:00.000Z');

    const all = await t.api<AppNotification[]>('GET', '/api/notifications');
    expect(all.body.map((n) => n.id)).toEqual(['n5', 'n4', 'n3', 'n2', 'n1']);
    expect((await t.api<AppNotification[]>('GET', '/api/notifications?limit=2')).body.map((n) => n.id)).toEqual(['n5', 'n4']);
    expect((await t.api('GET', '/api/notifications/unread-count')).body).toEqual({ count: 5 });

    const publish = vi.spyOn(t.app.bus, 'publish');
    // "s1" belongs to Sam: Alex cannot mark it.
    expect((await t.api('POST', '/api/notifications/read', { ids: ['n5', 'n2', 's1'] })).status).toBe(200);
    expect(publish).toHaveBeenCalledWith('notifications');
    expect((await t.api('GET', '/api/notifications/unread-count')).body).toEqual({ count: 3 });
    expect((await t.api<AppNotification[]>('GET', '/api/notifications')).body.filter((n) => n.read).map((n) => n.id)).toEqual(['n5', 'n2']);
    expect((await as(sam.cookie, 'GET', '/api/notifications/unread-count')).body).toEqual({ count: 1 });

    expect((await t.api('POST', '/api/notifications/read', {})).status).toBe(200); // omit ids = everything
    expect((await t.api('GET', '/api/notifications/unread-count')).body).toEqual({ count: 0 });
    expect((await as(sam.cookie, 'GET', '/api/notifications/unread-count')).body).toEqual({ count: 1 });
  });

  it('defaults to the latest 50', async () => {
    for (let i = 0; i < 55; i++) await send({ kind: 'system', title: `Note ${i}`, body: '', url: '/', memberIds: [t.admin.id] });
    const list = (await t.api<AppNotification[]>('GET', '/api/notifications')).body;
    expect(list).toHaveLength(50);
    expect(list[0].title).toBe('Note 54');
    expect((await t.api<AppNotification[]>('GET', '/api/notifications?limit=500')).body).toHaveLength(55);
  });

  it('sends the caller a test push', async () => {
    await subscribe(sam.cookie, 'sam-phone');
    await subscribe(t.cookie, 'alex-phone');
    const res = await as(sam.cookie, 'POST', '/api/notifications/test');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, devices: 1, failed: 0 });
    expect(pushedTo()).toEqual(['sam-phone']);
    expect(pushes()[0].payload.kind).toBe('system');
    expect(await feed(sam.cookie)).toHaveLength(1);
    expect(await feed(t.cookie)).toHaveLength(0);
  });

  it('says what happened to the test on the device that asked', async () => {
    await subscribe(sam.cookie, 'sam-phone');
    const endpoint = subscription('sam-phone').endpoint;
    const test = async (ep: string) => (await as(sam.cookie, 'POST', '/api/notifications/test', { endpoint: ep })).body;

    expect(await test(endpoint)).toEqual({ ok: true, devices: 1, failed: 0, thisDevice: 'sent' });
    // A device the server has no record of (here: never saved) is "missing", so the page can set it up again.
    expect((await test('https://fcm.googleapis.com/fcm/send/other')).thisDevice).toBe('missing');

    // The push service refused the key the subscription was made with: the device can subscribe again.
    push.sendNotification.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { statusCode: 403 }));
    expect(await test(endpoint)).toEqual({ ok: true, devices: 0, failed: 1, thisDevice: 'rejected' });

    // The server couldn't reach the push service.
    push.sendNotification.mockRejectedValueOnce(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }));
    expect(await test(endpoint)).toEqual({ ok: true, devices: 0, failed: 1, thisDevice: 'failed' });

    // The push service says the subscription has gone: it is removed and reported as expired.
    push.sendNotification.mockRejectedValueOnce(Object.assign(new Error('gone'), { statusCode: 410 }));
    expect(await test(endpoint)).toEqual({ ok: true, devices: 0, failed: 0, thisDevice: 'expired' });
    expect((await test(endpoint)).thisDevice).toBe('missing');
  });

  it('prunes notifications after about 60 days', async () => {
    const insert = t.app.db.prepare('INSERT INTO notifications (id, member_id, kind, title, body, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const now = new Date('2026-12-06T12:00:00.000Z');
    const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
    insert.run('old', t.admin.id, 'system', 'Old', '', '/', daysAgo(61));
    insert.run('edge', t.admin.id, 'system', 'Nearly old', '', '/', daysAgo(59));
    insert.run('new', t.admin.id, 'system', 'New', '', '/', daysAgo(1));
    expect(pruneNotifications(t.app, now).notifications).toBe(1);
    expect((await feed(t.cookie)).map((n) => n.id)).toEqual(['new', 'edge']);
  });
});

describe('preferences', () => {
  const defaults: NotificationPrefs = {
    eventReminders: true,
    binReminders: true,
    binReminderTime: '19:00',
    choreReminders: true,
    listChanges: true,
    dailyDigest: false,
    dailyDigestTime: '07:30',
    leaveNowReminders: true,
    placeReminders: true,
    assistantBriefings: true,
    renewalReminders: true,
    occasionReminders: true,
    petReminders: true,
    medicineReminders: true,
    tripReminders: true,
    houseReminders: true,
    moneyReminders: true,
    vehicleReminders: true,
    mealReminders: true,
    smartHomeAlerts: true,
      notificationActions: true,
  };

  it('starts from sensible defaults and saves per member', async () => {
    expect((await t.api('GET', '/api/notifications/prefs')).body).toEqual(defaults);

    const saved = await setPrefs(t.cookie, { ...defaults, binReminderTime: '20:15', dailyDigest: true });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ ...defaults, binReminderTime: '20:15', dailyDigest: true });

    const partial = await setPrefs(t.cookie, { choreReminders: false });
    expect(partial.body).toEqual({ ...defaults, binReminderTime: '20:15', dailyDigest: true, choreReminders: false });
    expect((await t.api('GET', '/api/notifications/prefs')).body).toEqual(partial.body);
    expect((await as(sam.cookie, 'GET', '/api/notifications/prefs')).body).toEqual(defaults);
  });

  it('rejects malformed values', async () => {
    expect((await setPrefs(t.cookie, { binReminderTime: '7pm' })).status).toBe(400);
    expect((await setPrefs(t.cookie, { dailyDigestTime: '24:00' })).status).toBe(400);
    expect((await setPrefs(t.cookie, { eventReminders: 'yes' as never })).status).toBe(400);
    expect((await t.api('GET', '/api/notifications/prefs')).body).toEqual(defaults);
  });
});

describe('dueReminders', () => {
  const ids = (list: { id: string; memberId: string }[], memberId: string) => list.filter((r) => r.memberId === memberId).map((r) => r.id);

  it('fires event reminders at each of the event’s reminder offsets, for the event’s members', async () => {
    const dentist = occurrence({ id: 'e1', title: 'Dentist', start: '2026-06-10T14:30:00.000Z', end: '2026-06-10T15:00:00.000Z', location: 'High Street Dental', memberIds: [sam.member.id], reminders: [30, 1440] });
    const picnic = occurrence({ id: 'e2', title: 'Family picnic', start: '2026-06-10T14:30:00.000Z', reminders: [30] });
    const quiet = occurrence({ id: 'e3', title: 'No reminders', start: '2026-06-10T14:30:00.000Z', reminders: [] });
    stubEvents([dentist, picnic, quiet]);
    await setPrefs(kit.cookie, { eventReminders: false });

    const due = dueReminders(t.app, '2026-06-10T13:59:00.000Z', '2026-06-10T14:00:00.000Z');
    expect(ids(due, sam.member.id)).toEqual(['event:e1:2026-06-10T14:30:00.000Z:30', 'event:e2:2026-06-10T14:30:00.000Z:30']);
    expect(ids(due, t.admin.id)).toEqual(['event:e2:2026-06-10T14:30:00.000Z:30']); // not on the dentist trip
    expect(ids(due, kit.member.id)).toEqual([]); // switched event reminders off
    const samDentist = due.find((r) => r.memberId === sam.member.id && r.id.startsWith('event:e1'))!;
    expect(samDentist).toMatchObject({
      kind: 'event',
      pref: 'eventReminders',
      title: 'Dentist in 30 minutes',
      body: 'Today at 15:30 · High Street Dental', // 14:30Z is 15:30 in London in June
      url: '/calendar?date=2026-06-10&event=e1&occ=2026-06-10T14%3A30%3A00.000Z',
      fireAt: '2026-06-10T14:00:00.000Z',
    });

    // The window is half-open (from, to]: the next minute must not fire it again.
    expect(dueReminders(t.app, '2026-06-10T14:00:00.000Z', '2026-06-10T14:01:00.000Z')).toEqual([]);
    expect(dueReminders(t.app, '2026-06-10T14:00:00.000Z', '2026-06-10T14:00:00.000Z')).toEqual([]);

    // The day-before reminder goes only to Sam.
    const dayBefore = dueReminders(t.app, '2026-06-09T14:29:00.000Z', '2026-06-09T14:30:00.000Z');
    expect(dayBefore).toHaveLength(1);
    expect(dayBefore[0]).toMatchObject({ memberId: sam.member.id, id: 'event:e1:2026-06-10T14:30:00.000Z:1440', title: 'Dentist tomorrow', body: 'Tomorrow at 15:30 · High Street Dental' });

    // Restricting to one member.
    expect(dueReminders(t.app, '2026-06-10T13:59:00.000Z', '2026-06-10T14:00:00.000Z', { memberId: t.admin.id }).map((r) => r.memberId)).toEqual([t.admin.id]);
  });

  it('times all-day reminders from 09:00 local on the day, keeping wall-clock time across a clock change', async () => {
    // Clocks go forward in London at 01:00 UTC on Sunday 29 March 2026.
    const sportsDay = occurrence({ id: 'a1', title: 'Sports day', allDay: true, start: '2026-03-30', end: '2026-03-30', reminders: [0, 900], memberIds: [t.admin.id] });
    const clocksChange = occurrence({ id: 'a2', title: 'Grandma visits', allDay: true, start: '2026-03-29', end: '2026-03-31', reminders: [900], memberIds: [t.admin.id] });
    const winter = occurrence({ id: 'a3', title: 'Inset day', allDay: true, start: '2026-01-15', end: '2026-01-15', reminders: [0], memberIds: [t.admin.id] });
    stubEvents([sportsDay, clocksChange, winter]);

    const due = dueReminders(t.app, '2026-03-28T00:00:00.000Z', '2026-03-31T00:00:00.000Z');
    expect(due.map((r) => [r.id, r.fireAt])).toEqual([
      ['event:a2:2026-03-29:900', '2026-03-28T18:00:00.000Z'], // 18:00 GMT the evening before (not 17:00)
      ['event:a1:2026-03-30:900', '2026-03-29T17:00:00.000Z'], // 18:00 BST the evening before
      ['event:a1:2026-03-30:0', '2026-03-30T08:00:00.000Z'], // 09:00 BST on the day
    ]);
    expect(due[0]).toMatchObject({ title: 'Grandma visits tomorrow', body: 'Until Tue 31 Mar', url: expect.stringMatching(/^\/calendar\?date=2026-03-29&event=/) });
    expect(due[1]).toMatchObject({ title: 'Sports day tomorrow', body: 'All day' });
    expect(due[2]).toMatchObject({ title: 'Sports day today', body: 'All day' });

    const january = dueReminders(t.app, '2026-01-15T08:59:59.000Z', '2026-01-15T09:00:00.000Z');
    expect(january.map((r) => r.fireAt)).toEqual(['2026-01-15T09:00:00.000Z']); // 09:00 GMT
  });

  it('reminds about bins at each member’s chosen time the evening before, in Europe/London', async () => {
    stubBins([collection('2026-07-02', ['Recycling', 'Food waste']), collection('2026-01-15', ['General waste'], true)]);
    await setPrefs(sam.cookie, { binReminderTime: '20:30' });
    await setPrefs(kit.cookie, { binReminders: false });

    const summer = dueReminders(t.app, '2026-07-01T00:00:00.000Z', '2026-07-02T00:00:00.000Z');
    expect(summer.map((r) => [r.memberId, r.id, r.fireAt])).toEqual([
      [t.admin.id, 'bin:2026-07-02', '2026-07-01T18:00:00.000Z'], // 19:00 BST on Wednesday evening
      [sam.member.id, 'bin:2026-07-02', '2026-07-01T19:30:00.000Z'], // 20:30 BST
    ]);
    expect(summer[0]).toMatchObject({ kind: 'bin', pref: 'binReminders', title: 'Bins tonight: Recycling + Food waste', url: '/' });
    expect(summer[0].body).toContain('Thursday');

    // Nothing on the collection day itself, nor two evenings before.
    expect(dueReminders(t.app, '2026-07-02T00:00:00.000Z', '2026-07-03T00:00:00.000Z')).toEqual([]);
    expect(dueReminders(t.app, '2026-06-30T00:00:00.000Z', '2026-07-01T00:00:00.000Z')).toEqual([]);

    const winter = dueReminders(t.app, '2026-01-14T18:59:00.000Z', '2026-01-14T19:00:00.000Z');
    expect(winter.map((r) => [r.memberId, r.fireAt])).toEqual([[t.admin.id, '2026-01-14T19:00:00.000Z']]); // 19:00 GMT
    expect(winter[0].title).toBe('Bins tonight: General waste');
    expect(winter[0].body).toContain('moved');
  });

  it('names the bins that have moved when only some on that day have', async () => {
    const day = collection('2026-07-02', ['Recycling', 'Food waste'], true);
    day.bins[0]!.moved = true;
    stubBins([day]);
    const due = dueReminders(t.app, '2026-07-01T00:00:00.000Z', '2026-07-02T00:00:00.000Z');
    expect(due[0]!.body).toBe("Put them out ready for tomorrow's collection (Thursday). Recycling has moved this time.");
  });

  it('nudges members at 16:00 local about their own chores still to do that day', async () => {
    stubChores([
      chore('Feed the cat', '2026-07-01', kit.member.id),
      chore('Tidy bedroom', '2026-07-01', kit.member.id),
      chore('Already done', '2026-07-01', kit.member.id, true),
      chore('Hoover the lounge', '2026-07-01', sam.member.id),
      chore('Anyone can do this', '2026-07-01', null),
      chore('Tomorrow’s job', '2026-07-02', t.admin.id),
    ]);

    const due = dueReminders(t.app, '2026-07-01T14:59:00.000Z', '2026-07-01T15:00:00.000Z'); // 16:00 BST
    expect(due.map((r) => [r.memberId, r.id, r.fireAt]).sort()).toEqual(
      [
        [kit.member.id, 'chore:2026-07-01', '2026-07-01T15:00:00.000Z'],
        [sam.member.id, 'chore:2026-07-01', '2026-07-01T15:00:00.000Z'],
      ].sort(),
    );
    const kits = due.find((r) => r.memberId === kit.member.id)!;
    expect(kits).toMatchObject({ kind: 'chore', pref: 'choreReminders', title: '2 chores still to do today', body: 'Feed the cat and Tidy bedroom', url: '/chores' });
    expect(due.find((r) => r.memberId === sam.member.id)!.title).toBe('Still to do today: Hoover the lounge');

    expect(dueReminders(t.app, '2026-07-01T15:00:00.000Z', '2026-07-01T15:59:00.000Z')).toEqual([]);
    await setPrefs(kit.cookie, { choreReminders: false });
    expect(dueReminders(t.app, '2026-07-01T14:59:00.000Z', '2026-07-01T15:00:00.000Z').map((r) => r.memberId)).toEqual([sam.member.id]);
  });

  it('builds an optional daily digest of the member’s day', async () => {
    stubEvents([
      occurrence({ id: 'd1', title: 'Swimming', start: '2026-07-01T08:00:00.000Z', end: '2026-07-01T09:00:00.000Z' }),
      occurrence({ id: 'd2', title: 'Non-uniform day', allDay: true, start: '2026-07-01', end: '2026-07-01' }),
      occurrence({ id: 'd3', title: 'Sam’s meeting', start: '2026-07-01T10:00:00.000Z', memberIds: [sam.member.id] }),
    ]);
    stubChores([chore('Water the plants', '2026-07-01', t.admin.id)]);
    stubBins([collection('2026-07-01', ['Garden waste']), collection('2026-07-02', ['Recycling'])]);

    // Off by default.
    expect(dueReminders(t.app, '2026-07-01T00:00:00.000Z', '2026-07-01T12:00:00.000Z').filter((r) => r.kind === 'digest')).toEqual([]);

    await setPrefs(t.cookie, { dailyDigest: true });
    const digests = dueReminders(t.app, '2026-07-01T00:00:00.000Z', '2026-07-01T12:00:00.000Z').filter((r) => r.kind === 'digest');
    expect(digests).toHaveLength(1);
    expect(digests[0]).toMatchObject({
      memberId: t.admin.id,
      id: 'digest:2026-07-01',
      pref: 'dailyDigest',
      title: 'Today — Wednesday 1 July',
      fireAt: '2026-07-01T06:30:00.000Z', // 07:30 BST
      url: '/',
    });
    expect(digests[0].body.split('\n')).toEqual(['All day: Non-uniform day', '09:00 Swimming', 'Chore: Water the plants', 'Bin day: Garden waste', 'Bins out tonight: Recycling']);

    // Already put out: nothing left to say about them.
    stubBins([collection('2026-07-01', ['Garden waste']), { ...collection('2026-07-02', ['Recycling']), putOut: { by: null, at: '2026-07-01T05:00:00.000Z' } }]);
    const later = dueReminders(t.app, '2026-07-01T00:00:00.000Z', '2026-07-01T12:00:00.000Z').find((r) => r.kind === 'digest');
    expect(later?.body).toContain('Bin day: Garden waste');
    expect(later?.body).not.toContain('Bins out tonight');

    await setPrefs(t.cookie, { dailyDigestTime: '06:45' });
    expect(dueReminders(t.app, '2026-07-01T05:44:00.000Z', '2026-07-01T05:45:00.000Z').map((r) => r.id)).toEqual(['digest:2026-07-01']);
  });

  it('carries on when another module’s service throws', async () => {
    t.app.services.events = {
      occurrences: () => {
        throw new Error('calendar is broken');
      },
    };
    stubBins([collection('2026-07-02', ['Recycling'])]);
    const due = dueReminders(t.app, '2026-07-01T17:59:00.000Z', '2026-07-01T18:00:00.000Z', { memberId: t.admin.id });
    expect(due.map((r) => r.id)).toEqual(['bin:2026-07-02']);
  });
});

describe('GET /api/notifications/upcoming', () => {
  it('returns what will fire for the caller in the next hours, with stable ids', async () => {
    const now = Date.now();
    const inThreeHours = new Date(Math.floor(now / 60_000) * 60_000 + 3 * 3_600_000).toISOString();
    const inTwoDays = new Date(now + 50 * 3_600_000).toISOString();
    stubEvents([
      occurrence({ id: 'u1', title: 'School play', start: inThreeHours, reminders: [30], memberIds: [] }),
      occurrence({ id: 'u2', title: 'Sam only', start: inThreeHours, reminders: [30], memberIds: [sam.member.id] }),
      occurrence({ id: 'u3', title: 'Far away', start: inTwoDays, reminders: [10], memberIds: [] }),
      occurrence({ id: 'u4', title: 'Already reminded', start: inThreeHours, reminders: [600], memberIds: [] }),
    ]);

    const res = await t.api<UpcomingReminder[]>('GET', '/api/notifications/upcoming?hours=24');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({
      id: `event:u1:${inThreeHours}:30`,
      kind: 'event',
      title: 'School play in 30 minutes',
      fireAt: new Date(Date.parse(inThreeHours) - 30 * 60_000).toISOString(),
    });
    expect(Object.keys(res.body[0]).sort()).toEqual(['body', 'fireAt', 'id', 'kind', 'title', 'url']);

    // Stable across calls; per caller; bounded by ?hours=.
    expect((await t.api<UpcomingReminder[]>('GET', '/api/notifications/upcoming?hours=24')).body).toEqual(res.body);
    expect((await as<UpcomingReminder[]>(sam.cookie, 'GET', '/api/notifications/upcoming?hours=24')).body.map((r) => r.title).sort()).toEqual(['Sam only in 30 minutes', 'School play in 30 minutes']);
    expect((await t.api<UpcomingReminder[]>('GET', '/api/notifications/upcoming?hours=1')).body).toEqual([]);
    expect((await t.api<UpcomingReminder[]>('GET', '/api/notifications/upcoming?hours=72')).body.map((r) => r.id)).toEqual([`event:u1:${inThreeHours}:30`, `event:u3:${inTwoDays}:10`]);
    // Default window is 48 hours.
    expect((await t.api<UpcomingReminder[]>('GET', '/api/notifications/upcoming')).body).toHaveLength(1);
  });
});

describe('the minute job', () => {
  it('sends what became due since the last tick, once, and survives restarts', async () => {
    await subscribe(t.cookie, 'alex');
    stubEvents([occurrence({ id: 'm1', title: 'Football', start: '2026-06-10T16:00:00.000Z', reminders: [60], memberIds: [t.admin.id] })]);
    stubBins([collection('2026-06-11', ['Recycling', 'Food waste'])]);
    await setPrefs(sam.cookie, { binReminders: false });
    await setPrefs(kit.cookie, { binReminders: false });

    // First ever tick only looks back a minute.
    expect(await runReminderTick(t.app, new Date('2026-06-10T14:50:00.000Z'))).toEqual([]);

    // Football reminder is due at 15:00Z.
    const due = await runReminderTick(t.app, new Date('2026-06-10T15:00:20.000Z'));
    await settle();
    expect(due.map((r) => r.id)).toEqual(['event:m1:2026-06-10T16:00:00.000Z:60']);
    expect((await feed(t.cookie)).map((n) => n.title)).toEqual(['Football at 17:00']);
    expect(pushes().map((p) => p.payload.title)).toEqual(['Football at 17:00']);

    // Ticking again does not repeat it. The last tick is written down whenever something was sent (and every ten
    // minutes otherwise), so a quiet minute does not write to the database.
    expect(await runReminderTick(t.app, new Date('2026-06-10T15:01:20.000Z'))).toEqual([]);
    expect(t.app.db.prepare(`SELECT value FROM notification_state WHERE key = 'reminders.lastTick'`).get()).toEqual({ value: '2026-06-10T15:00:20.000Z' });

    // Even if the saved instant is lost (crash between sending and saving), dedupe keys stop a repeat.
    t.app.db.prepare(`UPDATE notification_state SET value = '2026-06-10T14:59:00.000Z' WHERE key = 'reminders.lastTick'`).run();
    await runReminderTick(t.app, new Date('2026-06-10T15:02:00.000Z'));
    await settle();
    expect(await feed(t.cookie)).toHaveLength(1);
    expect(push.sendNotification).toHaveBeenCalledTimes(1);

    // Down for 40 minutes over 19:00 BST (18:00Z): the bin reminder is caught up on restart.
    await runReminderTick(t.app, new Date('2026-06-10T17:45:00.000Z'));
    const afterRestart = await runReminderTick(t.app, new Date('2026-06-10T18:25:00.000Z'));
    await settle();
    expect(afterRestart.map((r) => [r.memberId, r.id])).toEqual([[t.admin.id, 'bin:2026-06-11']]);
    expect((await feed(t.cookie))[0]).toMatchObject({ kind: 'bin', title: 'Bins tonight: Recycling + Food waste' });
    expect(await feed(sam.cookie)).toEqual([]);
  });

  it('caps catch-up after a long outage at two hours', async () => {
    stubEvents([
      occurrence({ id: 'old', title: 'Long gone', start: '2026-06-10T09:00:00.000Z', reminders: [0], memberIds: [t.admin.id] }),
      occurrence({ id: 'stale', title: 'Began a while ago', start: '2026-06-10T13:00:00.000Z', reminders: [0], memberIds: [t.admin.id] }), // began 60 minutes ago: not worth sending
      occurrence({ id: 'recent', title: 'Just missed', start: '2026-06-10T13:50:00.000Z', reminders: [0], memberIds: [t.admin.id] }),
    ]);
    await runReminderTick(t.app, new Date('2026-06-10T06:00:00.000Z'));
    const due = await runReminderTick(t.app, new Date('2026-06-10T14:00:00.000Z')); // eight hours later
    expect(due.map((r) => r.id)).toEqual(['event:recent:2026-06-10T13:50:00.000Z:0']);
    expect((await feed(t.cookie)).map((n) => n.title)).toEqual(['Just missed started at 14:50']);
  });
});

describe('push relay (HOMEWICK_PUSH_PROXY)', () => {
  it('accepts only a plain http://host:port address', async () => {
    const { pushProxy } = await import('./service.js');
    expect(pushProxy('http://172.29.240.33:18393')).toBe('http://172.29.240.33:18393');
    expect(pushProxy(' http://relay.local:18393/ ')).toBe('http://relay.local:18393');
    expect(pushProxy(undefined)).toBeNull();
    expect(pushProxy('')).toBeNull();
    expect(pushProxy('https://172.29.240.33:18393')).toBeNull();
    expect(pushProxy('http://172.29.240.33')).toBeNull();
    expect(pushProxy('http://user:pw@172.29.240.33:18393')).toBeNull();
    expect(pushProxy('http://172.29.240.33:18393/path')).toBeNull();
    expect(pushProxy('socks5://172.29.240.33:1080')).toBeNull();
    expect(pushProxy('not a url')).toBeNull();
  });

  it('sends through the relay when set, and directly (guarded agent) when not', async () => {
    await subscribe(sam.cookie, 'sam');
    await send({ kind: 'system', title: 'Direct', body: '', url: '/', memberIds: [sam.member.id] });
    await settle();
    const direct = push.sendNotification.mock.calls.at(-1)![2] as { proxy?: string; agent?: unknown };
    expect(direct.proxy).toBeUndefined();
    expect(direct.agent).toBeDefined();
    await t.close();

    process.env.HOMEWICK_PUSH_PROXY = 'http://172.29.240.33:18393';
    try {
      t = await createTestApp();
      const ren = await t.addMember({ name: 'Ren', role: 'adult' });
      await subscribe(ren.cookie, 'ren');
      await send({ kind: 'system', title: 'Relayed', body: '', url: '/', memberIds: [ren.member.id] });
      await settle();
      const relayed = push.sendNotification.mock.calls.at(-1)![2] as { proxy?: string; agent?: unknown };
      expect(relayed.proxy).toBe('http://172.29.240.33:18393');
      expect(relayed.agent).toBeUndefined();
    } finally {
      delete process.env.HOMEWICK_PUSH_PROXY;
    }
  });
});
