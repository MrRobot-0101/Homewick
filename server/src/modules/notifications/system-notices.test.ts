import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import type { AppNotification, Member } from '@homewick/shared';
import { createTestApp, TEST_PIN, type TestApp } from '../../test/helpers.js';
import { backupControl } from '../../core/backup.js';
import { storageQuota } from '../attachments/quota.js';
import { getRuntime } from './service.js';

/**
 * The notices about the system itself that end by themselves: a device asking to join, backups that failed, storage
 * nearly full, a planner suggestion. (Google Calendar, the council's bin days, the smart home and the time-to-leave
 * nudge are checked in their own areas' tests.) None of them has a button.
 */

let t: TestApp;
let sam: { member: Member; cookie: string };
let jo: { member: Member; cookie: string };
const PHONE = { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36' };

const as = async <T = any>(cookie: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await t.app.inject({ method, url, headers: { cookie, ...headers }, ...(body !== undefined ? { payload: body as object } : {}) });
  return { status: res.statusCode, body: res.json() as T, res };
};
const feed = async (cookie: string) => (await as<AppNotification[]>(cookie, 'GET', '/api/notifications')).body;
const titled = async (cookie: string, title: string) => (await feed(cookie)).filter((n) => n.title === title);
/** Let the notifications module look at what changed, without waiting for its clock. */
const look = async () => {
  getRuntime(t.app).flush();
  await getRuntime(t.app).idle();
};

beforeEach(async () => {
  t = await createTestApp();
  sam = await t.addMember({ name: 'Sam', role: 'adult' });
  jo = await t.addMember({ name: 'Jo', role: 'admin' });
});
afterEach(() => t.close());

/* ─────────────────────────── A new device is asking to join ─────────────────────────── */

describe('"A new device is asking to join"', () => {
  const TITLE = 'A new device is asking to join';

  /** A phone asks with Sam's name and PIN; returns its request cookie and the request's id. */
  async function ask() {
    const res = await t.app.inject({ method: 'POST', url: '/api/auth/device/request', headers: PHONE, payload: { via: 'sign-in', name: 'Sam', pin: TEST_PIN } });
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    const id = (await t.api<{ requests: { id: string }[] }>('GET', '/api/security/devices')).body.requests.at(-1)!.id;
    await getRuntime(t.app).idle();
    return { cookie, id };
  }

  it('waits for every admin, offers no button, and carries the request\'s own expiry', async () => {
    const { id } = await ask();
    for (const cookie of [t.cookie, jo.cookie]) {
      const [note] = await titled(cookie, TITLE);
      expect(note).toBeDefined();
      expect(note!.outcome).toBeUndefined();
      expect(note!.actions).toBeUndefined();
    }
    expect(await titled(sam.cookie, TITLE)).toEqual([]);
    const row = t.app.db.prepare("SELECT n.expires_at, n.about_type, n.about_id, d.expires_at AS asked_until FROM notifications n, devices d WHERE n.dedupe_key = ? AND d.id = ? LIMIT 1").get(`device-request-${id}`, id) as { expires_at: string; about_type: string; about_id: string; asked_until: string };
    expect(row).toMatchObject({ about_type: 'device-request', about_id: id });
    expect(row.expires_at).toBe(row.asked_until);
    await look();
    expect((await titled(t.cookie, TITLE))[0]!.outcome).toBeUndefined();
  });

  it('ends for every admin once one of them approves it, and still needs the PIN to do so', async () => {
    const { id } = await ask();
    // The notification itself cannot approve anything.
    const [note] = await titled(t.cookie, TITLE);
    expect((await as(t.cookie, 'POST', '/api/notifications/act', { id: note!.id, action: 'done' })).status).toBe(409);
    expect((await as(t.cookie, 'POST', `/api/security/devices/${id}/approve`, {})).status).toBe(400);
    await look();
    expect((await titled(t.cookie, TITLE))[0]!.outcome).toBeUndefined();

    expect((await as(jo.cookie, 'POST', `/api/security/devices/${id}/approve`, { parentPin: TEST_PIN })).status).toBe(200);
    await look();
    for (const cookie of [t.cookie, jo.cookie]) expect((await titled(cookie, TITLE))[0]).toMatchObject({ outcome: 'done', doneBy: jo.member.id });
  });

  it('ends when it is turned down', async () => {
    const { id } = await ask();
    expect((await as(t.cookie, 'POST', `/api/security/devices/${id}/reject`, { parentPin: TEST_PIN })).status).toBe(200);
    await look();
    for (const cookie of [t.cookie, jo.cookie]) expect((await titled(cookie, TITLE))[0]!.outcome).toBe('done');
  });

  it('ends when the phone withdraws its request', async () => {
    const { cookie } = await ask();
    expect((await t.app.inject({ method: 'DELETE', url: '/api/auth/device/request', headers: { ...PHONE, cookie } })).statusCode).toBe(200);
    await look();
    for (const who of [t.cookie, jo.cookie]) expect((await titled(who, TITLE))[0]!.outcome).toBe('expired');
  });

  it('ends when the phone asks again, for the old request only', async () => {
    const first = await ask();
    const second = await t.app.inject({ method: 'POST', url: '/api/auth/device/request', headers: { ...PHONE, cookie: first.cookie }, payload: { via: 'sign-in', name: 'Sam', pin: TEST_PIN } });
    expect(second.statusCode).toBe(200);
    await getRuntime(t.app).idle();
    await look();
    const notes = await titled(t.cookie, TITLE);
    expect(notes).toHaveLength(2);
    expect(notes.filter((n) => n.outcome === undefined)).toHaveLength(1);
  });

  it('ends when its time is up, even though nobody has looked at the list since', async () => {
    const { id } = await ask();
    t.app.db.prepare('UPDATE devices SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
    await look();
    for (const cookie of [t.cookie, jo.cookie]) expect((await titled(cookie, TITLE))[0]!.outcome).toBe('expired');
  });

  it('ends for an admin who is no longer one, and leaves the others', async () => {
    await ask();
    t.app.db.prepare("UPDATE members SET role = 'adult' WHERE id = ?").run(jo.member.id);
    t.app.bus.publish('members');
    await look();
    expect((await titled(jo.cookie, TITLE))[0]!.outcome).toBe('gone');
    expect((await titled(t.cookie, TITLE))[0]!.outcome).toBeUndefined();
  });
});

/* ─────────────────────────── Backups that did not work ─────────────────────────── */

describe('"Last night\'s backup didn\'t work" and "A backup couldn\'t be restored"', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(`${t.app.config.dataDir}/restore-`);
    backupControl(t.app).tempRoot = tmp;
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  /** Make the next backup fail the way a file changing under it would. */
  async function failingRun(kind: 'nightly' | 'manual' = 'nightly') {
    const photos = `${t.app.config.dataDir}/photos/a`;
    fs.mkdirSync(photos, { recursive: true });
    fs.writeFileSync(`${photos}/p.original.jpg`, Buffer.alloc(5000, 7));
    const real = fs.promises.copyFile;
    (fs.promises as { copyFile: typeof real }).copyFile = async (from, to, mode) => {
      await real(from, to, mode);
      if (String(from).endsWith('p.original.jpg')) fs.writeFileSync(to as string, 'tampered');
    };
    try {
      return await backupControl(t.app).run(kind);
    } finally {
      (fs.promises as { copyFile: typeof real }).copyFile = real;
    }
  }

  it('the backup notice stays through more failures and ends at the next verified backup', async () => {
    expect((await failingRun()).state).toBe('failed');
    await look();
    const [note] = await titled(t.cookie, "Last night's backup didn't work");
    expect(note).toBeDefined();
    expect(note!.outcome).toBeUndefined();
    expect(note!.actions).toBeUndefined();
    expect(await titled(sam.cookie, "Last night's backup didn't work")).toEqual([]);

    // A later failure is no better.
    expect((await failingRun('manual')).state).toBe('failed');
    await look();
    expect((await titled(t.cookie, "Last night's backup didn't work"))[0]!.outcome).toBeUndefined();

    // The nightly run has no route to announce itself, so the backup says so when it is done.
    const topics: string[] = [];
    const stop = t.app.bus.watch((topic) => topics.push(topic));
    expect((await backupControl(t.app).run('nightly')).state).toBe('verified');
    stop();
    expect(topics).toContain('settings');
    await look();
    for (const cookie of [t.cookie, jo.cookie]) expect((await titled(cookie, "Last night's backup didn't work"))[0]).toMatchObject({ outcome: 'done' });
  });

  it('the restoration notice ends at the next test that passes', async () => {
    const ctl = backupControl(t.app);
    fs.mkdirSync(`${t.app.config.dataDir}/photos/a`, { recursive: true });
    fs.writeFileSync(`${t.app.config.dataDir}/photos/a/p.original.jpg`, Buffer.alloc(5000, 7));
    expect((await ctl.run('manual')).state).toBe('verified');
    const dir = fs.readdirSync(ctl.dir).find((n) => fs.existsSync(`${ctl.dir}/${n}/manifest.json`))!;
    fs.writeFileSync(`${ctl.dir}/${dir}/photos/a/p.original.jpg`, 'oops');
    expect((await ctl.restoreTest())?.state).toBe('failed');
    await look();
    const title = "A backup couldn't be restored";
    expect((await titled(t.cookie, title))[0]!.outcome).toBeUndefined();
    // A good backup alone does not settle it: the restoration test is what failed.
    expect((await ctl.run('nightly')).state).toBe('verified');
    await look();
    expect((await titled(t.cookie, title))[0]!.outcome).toBeUndefined();

    const topics: string[] = [];
    const stop = t.app.bus.watch((topic) => topics.push(topic));
    expect((await ctl.restoreTest())?.state).toBe('passed');
    stop();
    expect(topics).toContain('settings');
    await look();
    expect((await titled(t.cookie, title))[0]).toMatchObject({ outcome: 'done' });
  });

  it('is not settled by a test that is only running, or by nothing having run yet', async () => {
    t.app.db.prepare("INSERT INTO backup_runs (id, kind, state, started_at) VALUES ('r1', 'nightly', 'failed', '2026-12-01T03:00:00.000Z')").run();
    await t.app.services.notify!.send({ kind: 'system', title: 'Backup trouble', body: 'x', url: '/settings/backups', memberIds: [t.admin.id], about: { type: 'backup', id: 'nightly' } });
    t.app.db.prepare("INSERT INTO backup_runs (id, kind, state, started_at) VALUES ('r2', 'nightly', 'running', '2026-12-02T03:00:00.000Z')").run();
    t.app.bus.publish('settings');
    await look();
    expect((await titled(t.cookie, 'Backup trouble'))[0]!.outcome).toBeUndefined();
    t.app.db.prepare("UPDATE backup_runs SET state = 'verified' WHERE id = 'r2'").run();
    t.app.bus.publish('settings');
    await look();
    expect((await titled(t.cookie, 'Backup trouble'))[0]!.outcome).toBe('done');
  });
});

/* ─────────────────────────── Storage nearly full ─────────────────────────── */

describe('"Storage nearly full"', () => {
  const TITLE = 'Storage nearly full';
  const addFile = (id: string, size: number) =>
    t.app.db.prepare("INSERT INTO attachments (id, owner_type, owner_id, name, mime, size, uploaded_by, created_at) VALUES (?, 'lists', 'x', 'a.pdf', 'application/pdf', ?, ?, ?)").run(id, size, t.admin.id, new Date().toISOString());

  it('ends once files are deleted and the house is under the warning level, not before', async () => {
    const quota = storageQuota(t.app);
    quota.setQuota(1000);
    addFile('f1', 600);
    addFile('f2', 350);
    quota.afterUpload();
    await getRuntime(t.app).idle();
    const [note] = await titled(t.cookie, TITLE);
    expect(note).toBeDefined();
    expect(note!.actions).toBeUndefined();
    expect(await titled(sam.cookie, TITLE)).toEqual([]);

    // Still over 90%: a file that did not help.
    addFile('f3', 10);
    t.app.bus.publish('attachments');
    await look();
    expect((await titled(t.cookie, TITLE))[0]!.outcome).toBeUndefined();

    t.app.db.prepare("DELETE FROM attachments WHERE id IN ('f1', 'f3')").run();
    t.app.bus.publish('attachments');
    await look();
    for (const cookie of [t.cookie, jo.cookie]) expect((await titled(cookie, TITLE))[0]).toMatchObject({ outcome: 'done' });
  });

  it('ends when the limit is raised or taken away', async () => {
    const quota = storageQuota(t.app);
    quota.setQuota(1000);
    addFile('f1', 950);
    quota.afterUpload();
    await getRuntime(t.app).idle();
    quota.setQuota(1_000_000);
    t.app.bus.publish('attachments');
    await look();
    expect((await titled(t.cookie, TITLE))[0]!.outcome).toBe('done');

    quota.setQuota(2000);
    addFile('f2', 900);
    quota.afterUpload();
    await getRuntime(t.app).idle();
    expect((await titled(t.cookie, TITLE)).filter((n) => !n.outcome)).toHaveLength(1);
    quota.setQuota(null);
    t.app.bus.publish('attachments');
    await look();
    expect((await titled(t.cookie, TITLE)).filter((n) => !n.outcome)).toEqual([]);
  });
});

/* ─────────────────────────── Bin days that have not updated ─────────────────────────── */

describe('"Bin days haven\'t updated"', () => {
  const setRow = (alerted: number) =>
    t.app.db
      .prepare(
        `INSERT INTO home_council (id, council_id, council_name, provider, created_at, alerted, failed_days) VALUES (1, 'x', 'Testshire', 'builtin', ?, ?, 3)
         ON CONFLICT(id) DO UPDATE SET alerted = excluded.alerted`,
      )
      .run(new Date().toISOString(), alerted);

  it('stays while it keeps failing, ends at the next success, and ends when the council is disconnected', async () => {
    setRow(1);
    const send = () => t.app.services.notify!.send({ kind: 'system', title: 'Bin trouble', body: 'x', url: '/settings/bins', memberIds: [t.admin.id], about: { type: 'council', id: 'council' } });
    await send();
    t.app.bus.publish('bins');
    await look();
    expect((await titled(t.cookie, 'Bin trouble'))[0]!.outcome).toBeUndefined();
    setRow(0); // what a successful fetch does
    t.app.bus.publish('bins');
    await look();
    expect((await titled(t.cookie, 'Bin trouble'))[0]!.outcome).toBe('done');

    setRow(1);
    await t.app.services.notify!.send({ kind: 'system', title: 'Bin trouble again', body: 'x', url: '/settings/bins', memberIds: [t.admin.id], about: { type: 'council', id: 'council' } });
    t.app.db.prepare('DELETE FROM home_council').run();
    t.app.bus.publish('bins');
    await look();
    expect((await titled(t.cookie, 'Bin trouble again'))[0]!.outcome).toBe('gone');
  });
});

/* ─────────────────────────── A planner suggestion ─────────────────────────── */

describe('a planner suggestion notification', () => {
  const suggest = (id: string, createdAt = new Date().toISOString()) => {
    t.app.db.prepare("INSERT INTO planner_proactive (id, member_id, kind, dedupe_key, title, reason, request, created_at) VALUES (?, ?, 'weekend', ?, 'Saturday looks free', 'Want a plan?', '{}', ?)").run(id, sam.member.id, `wk:${id}`, createdAt);
    return t.app.services.notify!.send({ kind: 'digest', title: `Saturday looks free ${id}`, body: 'Want a plan?', url: '/discover/plan', memberIds: [sam.member.id], about: { type: 'planner', id } });
  };

  beforeEach(async () => {
    // The suggestions are sent as digests, which each person has to switch on.
    expect((await as(sam.cookie, 'PUT', '/api/notifications/prefs', { dailyDigest: true })).status).toBe(200);
  });

  it('ends when the suggestion is put away in the app, by any answer', async () => {
    await suggest('s1');
    await suggest('s2');
    await look();
    const [one] = await titled(sam.cookie, 'Saturday looks free s1');
    expect(one!.outcome).toBeUndefined();
    expect(one!.actions).toBeUndefined();
    expect((await as(sam.cookie, 'POST', '/api/discover/proactive/s1', { action: 'dismiss' })).status).toBe(200);
    expect((await as(sam.cookie, 'POST', '/api/discover/proactive/s2', { action: 'show' })).status).toBe(200);
    await look();
    expect((await titled(sam.cookie, 'Saturday looks free s1'))[0]).toMatchObject({ outcome: 'done' });
    expect((await titled(sam.cookie, 'Saturday looks free s2'))[0]).toMatchObject({ outcome: 'done' });
  });

  it('is not ended by someone else answering theirs, and ends when the suggestion is a week old', async () => {
    await suggest('s1');
    await look();
    expect((await as(t.cookie, 'POST', '/api/discover/proactive/s1', { action: 'dismiss' })).status).toBe(200); // not Alex's: nothing happens
    await look();
    expect((await titled(sam.cookie, 'Saturday looks free s1'))[0]!.outcome).toBeUndefined();
    t.app.db.prepare('UPDATE planner_proactive SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 8 * 86_400_000).toISOString(), 's1');
    t.app.bus.publish('discover');
    await look();
    expect((await titled(sam.cookie, 'Saturday looks free s1'))[0]!.outcome).toBe('expired');
  });
});
