/**
 * Homewick Cloud backups and restores: the daily seven-day backups, the backup allowance, the admin-only
 * restore of a local backup (PIN, one at a time, rate-limited), verification and rollback, what a restore
 * never changes (Cloud licence, installation identity, security configuration), and that self-hosted
 * households are unchanged. The "restart" is simulated: the test closes the app and builds it again on the
 * same data folder, as the host's restart policy would. Licences are signed with a per-process test key.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import type { BackupOverview, Member } from '@homewick/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { cookieFrom, deviceOnly, pairDisplayOn, pinFor, TEST_PIN } from '../test/helpers.js';
import { cloudLicence, TEST_KEYS } from '../test/licence-fixtures.js';
import { backupControl, CLOUD_MANUAL_PER_DAY, makeVerifiedBackup, scanBackups, sha256File } from './backup.js';
import { applyPendingRestore, readHistory, RESTORES_PER_DAY, restoreRoot, stageRestore, unknownSchema } from './restore.js';
import type { CloudOptions } from './licensing/service.js';

const HOUSE = '0b5e8c1a-7d2f-4e3a-9c1b-2a3d4e5f6a7b';
const dirs: string[] = [];
const apps: FastifyInstance[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-restore-'));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  vi.useRealTimers();
  for (const a of apps.splice(0)) await a.close().catch(() => undefined);
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

interface House {
  app: FastifyInstance;
  dataDir: string;
  cloud: CloudOptions | undefined;
  cookie: string;
  adminId: string;
  restarts: number;
}

async function start(dataDir: string, cloud: CloudOptions | undefined): Promise<FastifyInstance> {
  const app = await buildApp({
    dataDir,
    dbFile: path.join(dataDir, 'homewick.db'),
    disableJobs: true,
    webDist: path.join(dataDir, 'no-web'),
    licenceTestKeys: TEST_KEYS,
    ...(cloud ? { cloud } : {}),
  });
  apps.push(app);
  backupControl(app).tempRoot = tmp();
  return app;
}

async function household(opts: { cloud?: boolean; restore?: boolean } = {}): Promise<House> {
  const dataDir = tmp();
  const cloud: CloudOptions | undefined =
    opts.cloud === false
      ? undefined
      : { installationId: HOUSE, licenceFile: path.join(dataDir, 'cloud', 'licence'), statusFile: path.join(dataDir, 'cloud', 'status.json'), restore: opts.restore ?? true };
  if (cloud) {
    fs.mkdirSync(path.dirname(cloud.licenceFile), { recursive: true });
    fs.writeFileSync(cloud.licenceFile, `${cloudLicence(HOUSE)}\n`);
  }
  const app = await start(dataDir, cloud);
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { householdName: 'Restore Family', member: { name: 'Sam', pin: TEST_PIN }, locationName: 'Leeds', latitude: 53.8, longitude: -1.55, timezone: 'Europe/London' },
  });
  expect(setup.statusCode).toBe(200);
  app.entitlements.refresh();
  const cookie = cookieFrom(setup);
  const adminId = (app.db.prepare(`SELECT id FROM members WHERE role = 'admin'`).get() as { id: string }).id;
  fs.mkdirSync(path.join(dataDir, 'photos', 'album'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'photos', 'album', 'beach.jpg'), Buffer.alloc(4000, 3));
  const h: House = { app, dataDir, cloud, cookie, adminId, restarts: 0 };
  if (cloud) backupControl(app).restart = () => void h.restarts++;
  return h;
}

const api = async (h: House, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, cookie = h.cookie) => {
  const res = await h.app.inject({ method, url, payload: payload as object, headers: { cookie } });
  return { status: res.statusCode, body: res.json() as any };
};
const lists = (app: FastifyInstance) => (app.db.prepare('SELECT name FROM lists ORDER BY name').all() as { name: string }[]).map((r) => r.name);
const waitForRestart = () => new Promise((r) => setTimeout(r, 700));

/** What the host does after exit code 75: start Homewick again on the same data. */
async function restart(h: House): Promise<House> {
  await h.app.close();
  apps.splice(apps.indexOf(h.app), 1);
  const app = await start(h.dataDir, h.cloud);
  backupControl(app).restart = () => void h.restarts++;
  return { ...h, app };
}

/** The admin's new sign-in: a restore signs everyone out. */
async function signedIn(h: House): Promise<string> {
  const res = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOnly(h.cookie) }, payload: { memberId: h.adminId, pin: TEST_PIN } });
  expect(res.statusCode).toBe(200);
  return `${deviceOnly(h.cookie)}; ${cookieFrom(res)}`;
}

async function signIn(h: House, pin = TEST_PIN, memberId = h.adminId): Promise<number> {
  return (await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOnly(h.cookie) }, payload: { memberId, pin } })).statusCode;
}

describe('Homewick Cloud: daily backups', () => {
  it('backs up daily and keeps seven days; the admin cannot switch that off or change it', async () => {
    const h = await household();
    const o = (await api(h, 'GET', '/api/admin/backups')).body as BackupOverview;
    expect(o.settings).toMatchObject({ enabled: true, keepNightly: 7, keepWeekly: 0 });
    expect(o.managed).toMatchObject({ keepDays: 7, restoresPerDay: RESTORES_PER_DAY, manualPerDay: CLOUD_MANUAL_PER_DAY, pendingRestore: null });
    const put = await api(h, 'PUT', '/api/admin/backups/settings', { enabled: false });
    expect([put.status, put.body.error]).toEqual([409, 'managed_by_cloud']);
    expect(backupControl(h.app).settings().enabled).toBe(true);
  });

  it('removes backups older than seven days, but never the newest verified one', async () => {
    const h = await household();
    const ctl = backupControl(h.app);
    for (let i = 0; i < 3; i++) expect((await ctl.run('nightly')).state).toBe('verified');
    // Age the two oldest by ten days.
    const [, ...older] = await scanBackups(ctl.dir);
    for (const b of older) {
      const file = path.join(ctl.dir, b.name, 'manifest.json');
      const m = JSON.parse(fs.readFileSync(file, 'utf8'));
      m.createdAt = new Date(Date.now() - 10 * 86_400_000).toISOString();
      fs.writeFileSync(file, JSON.stringify(m));
    }
    await ctl.prune();
    expect((await scanBackups(ctl.dir)).length).toBe(1);
    // Even when the only backup is old, it stays.
    const [only] = await scanBackups(ctl.dir);
    const file = path.join(ctl.dir, only!.name, 'manifest.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), createdAt: new Date(Date.now() - 30 * 86_400_000).toISOString() }));
    await ctl.prune();
    expect((await scanBackups(ctl.dir)).length).toBe(1);
  });

  it('stays within the backup allowance by removing the oldest, and says so plainly when the data is too big', async () => {
    const h = await household();
    const ctl = backupControl(h.app);
    expect((await ctl.run('nightly')).state).toBe('verified');
    const one = (await api(h, 'GET', '/api/admin/backups')).body.totalBytes as number;
    // Room for the first backup and a little more: a changed photo each time pushes the oldest out.
    ctl.quotaBytes = one + 12_000;
    // Four days apart, so that no backup of the last three days is in the way.
    vi.useFakeTimers({ toFake: ['Date'] });
    const began = Date.now();
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(began + (i + 1) * 4 * 86_400_000);
      fs.writeFileSync(path.join(h.dataDir, 'photos', 'album', `new-${i}.jpg`), Buffer.alloc(1000, i + 10));
      expect((await ctl.run('nightly')).state).toBe('verified');
      const onDisk = await scanBackups(ctl.dir);
      let used = 0;
      const seen = new Set<string>();
      for (const b of onDisk) {
        for (const f of [...b.manifest.files.map((x) => x.path), 'homewick.db', 'manifest.json', 'README.txt', 'verified.json']) {
          const st = fs.statSync(path.join(ctl.dir, b.name, f));
          if (!seen.has(`${st.dev}:${st.ino}`)) used += st.size;
          seen.add(`${st.dev}:${st.ino}`);
        }
      }
      expect(used).toBeLessThanOrEqual(ctl.quotaBytes);
      expect(onDisk[0]!.manifest.files.some((f) => f.path === `photos/album/new-${i}.jpg`)).toBe(true);
      expect(onDisk).toHaveLength(1); // two copies of the database would not fit
    }
    // An allowance smaller than the household's data: no backup, a clear reason, the existing backup kept.
    const before = (await scanBackups(ctl.dir)).map((b) => b.name);
    ctl.quotaBytes = 1024 * 1024;
    fs.writeFileSync(path.join(h.dataDir, 'photos', 'album', 'huge.jpg'), Buffer.alloc(1100 * 1024, 1));
    const failed = await ctl.run('nightly');
    expect(failed.state).toBe('failed');
    expect(failed.message).toMatch(/larger than its backup allowance/);
    expect((await scanBackups(ctl.dir)).map((b) => b.name)).toEqual(before);
  });

  it('limits backups started by hand', async () => {
    const h = await household();
    const insert = h.app.db.prepare(`INSERT INTO backup_runs (id, kind, state, started_at) VALUES (?, 'manual', 'verified', ?)`);
    for (let i = 0; i < CLOUD_MANUAL_PER_DAY; i++) insert.run(`m${i}`, new Date().toISOString());
    const res = await api(h, 'POST', '/api/admin/backups/run');
    expect([res.status, res.body.error]).toEqual([429, 'rate_limited']);
  });
});

describe('Homewick Cloud: the backup allowance keeps the last three days', () => {
  const at = (iso: string) => vi.setSystemTime(new Date(iso));
  const photo = (h: House, name: string, bytes: number, fill: number) => fs.writeFileSync(path.join(h.dataDir, 'photos', 'album', name), Buffer.alloc(bytes, fill));
  const names = async (h: House) => (await scanBackups(backupControl(h.app).dir)).map((b) => b.name);
  /** The day of each backup on disk, newest first. */
  const days = async (h: House) => (await names(h)).map((n) => n.slice('homewick-backup-'.length, 'homewick-backup-2026-06-01'.length));
  const used = async (h: House) => {
    const dir = backupControl(h.app).dir;
    const seen = new Map<number, number>();
    for (const name of await names(h)) {
      for (const f of fs.readdirSync(path.join(dir, name), { recursive: true }) as string[]) {
        const st = fs.statSync(path.join(dir, name, f));
        if (st.isFile()) seen.set(st.ino, st.size);
      }
    }
    return [...seen.values()].reduce((a, b) => a + b, 0);
  };
  /** About what one more backup of an unchanged household takes: its database. */
  const database = (h: House) => Number(h.app.db.pragma('page_count', { simple: true })) * Number(h.app.db.pragma('page_size', { simple: true }));
  const notices = (h: House, key: string) => h.app.db.prepare('SELECT title, body FROM notifications WHERE dedupe_key LIKE ?').all(`${key}:%`) as { title: string; body: string }[];
  const run = async (h: House, iso: string) => {
    at(iso);
    return backupControl(h.app).run('nightly');
  };
  async function began(): Promise<House> {
    vi.useFakeTimers({ toFake: ['Date'] });
    at('2026-06-01T12:00:00Z');
    return household();
  }
  /** One backup on each of the 8th, 9th and 10th, then no room for a fourth. */
  async function threeDays(): Promise<House> {
    const h = await began();
    for (const day of ['08', '09', '10']) expect((await run(h, `2026-06-${day}T03:00:00Z`)).state).toBe('verified');
    backupControl(h.app).quotaBytes = (await used(h)) + database(h) / 2;
    return h;
  }

  it('refuses a backup rather than remove one of the last three days, and tells admins once', async () => {
    const h = await threeDays();
    const before = await names(h);
    for (const time of ['09:00', '15:00']) {
      const failed = await run(h, `2026-06-10T${time}:00Z`);
      expect(failed.state).toBe('failed');
      expect(failed.message).toMatch(/last three days are kept.*Recently deleted.*Homewick Cloud support\.$/);
      expect(await names(h)).toEqual(before);
    }
    expect(notices(h, 'backup-failed')).toHaveLength(1);
    expect(notices(h, 'backup-removed-early')).toHaveLength(0);
    const o = (await backupControl(h.app).overview()) as BackupOverview;
    expect(o.health).toBe('error');
    expect(o.healthMessage).toMatch(/last three days are kept/);
  });

  it('says so to the household when its data no longer fits the allowance: it will not mend itself tonight', async () => {
    const h = await threeDays();
    backupControl(h.app).quotaBytes = 1024;
    expect((await run(h, '2026-06-11T03:00:00Z')).state).toBe('failed');
    const o = (await backupControl(h.app).overview()) as BackupOverview;
    for (const said of [o.healthMessage, o.lastAttempt?.message, notices(h, 'backup-failed')[0]?.body]) expect(said).toMatch(/is larger than its backup allowance .*support\.$/);
  });

  it('puts a technical failure in plain words for the household, and keeps the reason to the server', async () => {
    const h = await threeDays();
    const ctl = backupControl(h.app);
    ctl.tempRoot = '/proc/no-such-folder';
    expect((await ctl.restoreTest())?.message).toMatch(/no-such-folder/);
    // A file where the backups folder should be.
    fs.renameSync(ctl.dir, `${ctl.dir}-away`);
    fs.writeFileSync(ctl.dir, '');
    const failed = await run(h, '2026-06-11T03:00:00Z');
    expect(failed.state).toBe('failed');
    expect(failed.message).toMatch(/ENOTDIR|EEXIST/);
    const sent = JSON.stringify([await ctl.overview(), h.app.db.prepare('SELECT title, body FROM notifications').all()]);
    expect(sent).toContain('The last backup didn’t finish.');
    expect(sent).toContain('The last check of a backup didn’t finish.');
    expect(sent).not.toMatch(/no-such-folder|ENOENT|ENOTDIR|EEXIST/);
  });

  it('removes a backup once it is older than that, and says it went early', async () => {
    const h = await threeDays();
    expect((await run(h, '2026-06-11T03:00:00Z')).state).toBe('verified');
    expect(await days(h)).toEqual(['2026-06-11', '2026-06-10', '2026-06-09']);
    expect(notices(h, 'backup-removed-early')).toHaveLength(1);
  });

  it('tells admins once while backups keep going early, and again only after a week with none', async () => {
    const h = await threeDays();
    const room = backupControl(h.app).quotaBytes!;
    for (const day of ['11', '12', '13', '14']) expect((await run(h, `2026-06-${day}T03:00:00Z`)).state).toBe('verified');
    expect(await days(h)).toEqual(['2026-06-14', '2026-06-13', '2026-06-12']);
    expect(notices(h, 'backup-removed-early')).toHaveLength(1);
    backupControl(h.app).quotaBytes = room * 10;
    for (let day = 15; day <= 22; day++) expect((await run(h, `2026-06-${day}T03:00:00Z`)).state).toBe('verified');
    expect(notices(h, 'backup-removed-early')).toHaveLength(1);
    backupControl(h.app).quotaBytes = room;
    expect((await run(h, '2026-06-23T03:00:00Z')).state).toBe('verified');
    expect(notices(h, 'backup-removed-early')).toHaveLength(2);
  });

  it('keeps a backup from each of the last three days after several updates in one day', async () => {
    const h = await began();
    const beforeUpdate = async (iso: string) => {
      at(iso);
      const stamp = iso.slice(0, 19).replace('T', '-').replace(/:/g, '');
      await makeVerifiedBackup({ db: h.app.db, dataDir: h.dataDir, backupDir: backupControl(h.app).dir, kind: 'pre-upgrade', localStamp: stamp });
    };
    for (const day of ['07', '08']) expect((await run(h, `2026-06-${day}T03:00:00Z`)).state).toBe('verified');
    await beforeUpdate('2026-06-08T12:00:00Z');
    expect((await run(h, '2026-06-09T03:00:00Z')).state).toBe('verified');
    await beforeUpdate('2026-06-09T12:00:00Z');
    await beforeUpdate('2026-06-09T15:00:00Z');
    backupControl(h.app).quotaBytes = (await used(h)) - database(h) * 1.5;
    expect((await run(h, '2026-06-10T03:00:00Z')).state).toBe('verified');
    expect([...new Set(await days(h))]).toEqual(['2026-06-10', '2026-06-09', '2026-06-08']);
  });

  it('starts again by itself after days with no room, when only one backup fits', async () => {
    const h = await began();
    expect((await run(h, '2026-06-10T03:00:00Z')).state).toBe('verified');
    backupControl(h.app).quotaBytes = (await used(h)) + 1000;
    for (const day of ['11', '12']) expect((await run(h, `2026-06-${day}T03:00:00Z`)).state).toBe('failed');
    expect(await days(h)).toEqual(['2026-06-10']);
    expect((await run(h, '2026-06-13T03:00:00Z')).state).toBe('verified');
    expect(await days(h)).toEqual(['2026-06-13']);
  });

  it('removes an earlier backup of the same day, but never that day’s newest', async () => {
    const h = await began();
    for (const day of ['08', '09', '10']) expect((await run(h, `2026-06-${day}T03:00:00Z`)).state).toBe('verified');
    backupControl(h.app).quotaBytes = (await used(h)) + database(h) * 1.5;
    expect((await run(h, '2026-06-10T09:00:00Z')).state).toBe('verified');
    const [second] = await names(h);
    expect((await run(h, '2026-06-10T15:00:00Z')).state).toBe('verified');
    expect((await days(h)).filter((d) => d === '2026-06-10')).toHaveLength(2);
    expect(await names(h)).toContain(second);
    expect(await days(h)).toContain('2026-06-09');
    expect(await days(h)).toContain('2026-06-08');
  });

  it('counts days in the household’s time zone', async () => {
    for (const [timezone, kept] of [
      ['Europe/London', true],
      ['Atlantic/Azores', false],
    ] as const) {
      const h = await began();
      // 00:30 on the 8th in London, 23:30 on the 7th in the Azores.
      for (const iso of ['2026-06-07T23:30:00Z', '2026-06-09T12:00:00Z']) expect((await run(h, iso)).state).toBe('verified');
      const [, early] = await names(h);
      h.app.settings.patch({ timezone });
      backupControl(h.app).quotaBytes = (await used(h)) + database(h) / 2;
      const next = await run(h, '2026-06-10T12:00:00Z');
      expect(next.state, timezone).toBe(kept ? 'failed' : 'verified');
      expect((await names(h)).includes(early!), timezone).toBe(kept);
    }
  });

  it('leaves a backup that shares nearly everything, when removing another is enough', async () => {
    const h = await began();
    photo(h, 'shared.jpg', 2_000_000, 1);
    expect((await run(h, '2026-06-05T03:00:00Z')).state).toBe('verified');
    photo(h, 'large.jpg', 6_000_000, 2);
    expect((await run(h, '2026-06-06T03:00:00Z')).state).toBe('verified');
    fs.rmSync(path.join(h.dataDir, 'photos', 'album', 'large.jpg'));
    expect((await run(h, '2026-06-07T03:00:00Z')).state).toBe('verified');
    const [newest, withLarge, older] = await names(h);
    photo(h, 'new.jpg', 3_000_000, 3);
    // Room is short by about 3 MB: the older backup alone would free only its database.
    backupControl(h.app).quotaBytes = (await used(h)) + database(h);
    expect((await run(h, '2026-06-10T03:00:00Z')).state).toBe('verified');
    const left = await names(h);
    expect(left.slice(1)).toEqual([newest, older]);
    expect(left).not.toContain(withLarge);
  });

  it('keeps the last three days when a backup comes out larger than expected, and tells admins', async () => {
    const h = await began();
    photo(h, 'edited.jpg', 3_000_000, 1);
    for (const day of ['08', '09']) expect((await run(h, `2026-06-${day}T03:00:00Z`)).state).toBe('verified');
    // The same size with other contents: it looks unchanged until it is copied.
    photo(h, 'edited.jpg', 3_000_000, 2);
    backupControl(h.app).quotaBytes = (await used(h)) + database(h) * 1.5;
    expect((await run(h, '2026-06-10T03:00:00Z')).state).toBe('verified');
    expect(await days(h)).toEqual(['2026-06-10', '2026-06-09', '2026-06-08']);
    expect(await used(h)).toBeGreaterThan(backupControl(h.app).quotaBytes!);
    expect(notices(h, 'backup-over-allowance')).toHaveLength(1);
  });
});

describe('Homewick Cloud: restoring a local backup', () => {
  async function prepared() {
    let h = await household();
    await api(h, 'POST', '/api/lists', { name: 'Before' });
    const ctl = backupControl(h.app);
    expect((await ctl.run('nightly')).state).toBe('verified');
    const [backup] = await scanBackups(ctl.dir);
    // After the backup: more data, a new photo, a wall display, a changed licence record.
    await api(h, 'POST', '/api/lists', { name: 'After' });
    fs.writeFileSync(path.join(h.dataDir, 'photos', 'album', 'later.jpg'), Buffer.alloc(100, 9));
    const display = await pairDisplayOn(h.app, h.cookie, 'Kitchen');
    h.app.db.prepare(`INSERT INTO licence_state (key, value) VALUES ('restore_marker', 'kept') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
    return { h, backup: backup!.name, display };
  }

  it('needs an admin and their PIN, and only names a local backup', async () => {
    const { h, backup, display } = await prepared();
    // A wall display, an adult and a child are refused before anything is checked.
    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: TEST_PIN }, display)).status).toBe(403);
    for (const role of ['adult', 'child'] as const) {
      const pin = role === 'child' ? '583014' : pinFor(role)!;
      const made = await api(h, 'POST', '/api/members', { name: `P-${role}`, role, color: '#336699', avatar: '🙂', pin, parentPin: TEST_PIN });
      expect(made.status).toBe(200);
      const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOnly(h.cookie) }, payload: { memberId: (made.body as Member).id, pin } });
      expect(login.statusCode).toBe(200);
      const res = await api(h, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: pin }, cookieFrom(login, deviceOnly(h.cookie)));
      expect(res.status).toBe(403);
    }
    // The admin, without or with the wrong PIN.
    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup })).body.error).toBe('parent_pin_required');
    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: '000000' })).status).toBe(401); // a wrong PIN, counted towards the sign-in lockout
    // Only a backup's folder name: no paths, nothing that is not in the backup folder.
    for (const name of ['../hearth.db', '/etc/passwd', 'b2://bucket/house', 'hearth-backup-2020-01-01-000000/..']) {
      expect((await api(h, 'POST', '/api/admin/backups/restore', { name, parentPin: TEST_PIN })).status).toBe(400);
    }
    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: 'hearth-backup-2020-01-01-000000', parentPin: TEST_PIN })).status).toBe(404);
    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: TEST_PIN, url: 'https://example.com' })).status).toBe(400);
    expect(h.restarts).toBe(0);
    expect(readHistory(h.dataDir)).toEqual([]);
  });

  it('looks the admin up again once the backup has been checked, and stages nothing if they no longer are one', async () => {
    const { h, backup } = await prepared();
    // The role changes after the PIN is confirmed, while the backup is still being checked.
    const confirm = h.app.homewickAuth.confirmParent;
    h.app.homewickAuth.confirmParent = (req, pin) => {
      const who = confirm(req, pin);
      h.app.db.prepare("UPDATE members SET role = 'adult' WHERE id = ?").run(who.id);
      return who;
    };
    const res = await api(h, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: TEST_PIN });
    expect(res.status).toBe(403);
    expect(fs.existsSync(path.join(h.dataDir, 'restore', 'pending.json'))).toBe(false);
    await waitForRestart();
    expect(h.restarts).toBe(0);
  });

  it('restores the backup, keeps the replaced data, and keeps the licence, identity and security settings', async () => {
    const { h: before, backup } = await prepared();
    const pinHash = (before.app.db.prepare('SELECT pin_hash FROM members WHERE id = ?').get(before.adminId) as { pin_hash: string }).pin_hash;
    const displays = before.app.db.prepare('SELECT id, key_hash FROM display_links ORDER BY id').all();
    const devices = before.app.db.prepare('SELECT id, status FROM devices ORDER BY id').all();
    const used = before.app.db.prepare('SELECT device_id, member_id FROM auth_device_members ORDER BY 1, 2').all();
    expect(used.length).toBeGreaterThan(0);
    const licenceRows = () => before.app.db.prepare(`SELECT * FROM licence_state WHERE key != 'clock_high_water' ORDER BY key`).all();
    const licence = licenceRows();
    const tokens = before.app.db.prepare('SELECT jti FROM licence_tokens ORDER BY jti').all();

    const res = await api(before, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: TEST_PIN });
    expect(res.status).toBe(200);
    expect(res.body.restore).toMatchObject({ backupName: backup, state: 'pending', requestedBy: 'Sam' });
    await waitForRestart();
    expect(before.restarts).toBe(1);
    // While it waits for the restart: no second restore, no backup.
    expect((await api(before, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: TEST_PIN })).status).toBe(409);
    expect((await api(before, 'POST', '/api/admin/backups/run')).status).toBe(409);
    expect(((await api(before, 'GET', '/api/admin/backups')).body as BackupOverview).running).toBe('restore');

    const h = await restart(before);
    // The household as it was at the backup.
    expect(lists(h.app)).toContain('Before');
    expect(lists(h.app)).not.toContain('After');
    expect(fs.existsSync(path.join(h.dataDir, 'photos', 'album', 'beach.jpg'))).toBe(true);
    expect(fs.existsSync(path.join(h.dataDir, 'photos', 'album', 'later.jpg'))).toBe(false);
    // What a restore never changes.
    expect((h.app.db.prepare('SELECT pin_hash FROM members WHERE id = ?').get(h.adminId) as { pin_hash: string }).pin_hash).toBe(pinHash);
    expect(h.app.db.prepare('SELECT id, key_hash FROM display_links ORDER BY id').all()).toEqual(displays);
    expect(h.app.db.prepare('SELECT device_id, member_id FROM auth_device_members ORDER BY 1, 2').all()).toEqual(used);
    expect(h.app.db.prepare('SELECT id, status FROM devices ORDER BY id').all()).toEqual(devices);
    expect(h.app.db.prepare(`SELECT * FROM licence_state WHERE key != 'clock_high_water' ORDER BY key`).all()).toEqual(licence);
    expect(licence).toContainEqual({ key: 'restore_marker', value: 'kept' });
    expect(h.app.db.prepare('SELECT jti FROM licence_tokens ORDER BY jti').all()).toEqual(tokens);
    expect((h.app.db.prepare(`SELECT value FROM licence_state WHERE key = 'installation_id'`).get() as { value: string }).value).toBe(HOUSE);
    expect(h.app.entitlements.edition()).toBe('cloud');
    // Everyone signs in again; the admin's PIN still works.
    expect((await api(h, 'GET', '/api/admin/backups')).status).toBe(401);
    expect(await signIn(h)).toBe(200);
    // The data it replaced is kept for going back.
    const rollbacks = fs.readdirSync(restoreRoot(h.dataDir)).filter((n) => n.startsWith('rollback-'));
    expect(rollbacks).toHaveLength(1);
    const old = new Database(path.join(restoreRoot(h.dataDir), rollbacks[0]!, 'homewick.db'), { readonly: true });
    expect((old.prepare(`SELECT COUNT(*) AS n FROM lists WHERE name = 'After'`).get() as { n: number }).n).toBe(1);
    old.close();
    expect(fs.existsSync(path.join(restoreRoot(h.dataDir), rollbacks[0]!, 'photos', 'album', 'later.jpg'))).toBe(true);
    expect(readHistory(h.dataDir)[0]).toMatchObject({ backupName: backup, state: 'restored' });
  }, 30_000); // a whole household is made, backed up and restored: over 5 seconds on a busy machine

  it('does not bring back a way in that was taken away since the backup', async () => {
    let h = await household();
    // At the time of the backup: a second admin, and the family calendar's first private address.
    const ex = await api(h, 'POST', '/api/members', { name: 'Ex', role: 'admin', color: '#336699', avatar: '🙂', pin: pinFor('admin')!, parentPin: TEST_PIN });
    expect(ex.status).toBe(200);
    const exId = (ex.body as Member).id;
    // Also at the time of the backup: a grown-up who has been made a child since.
    const teen = await api(h, 'POST', '/api/members', { name: 'Teen', role: 'adult', color: '#336699', avatar: '🙂', pin: pinFor('adult')!, parentPin: TEST_PIN });
    const teenId = (teen.body as Member).id;
    const pipId = (await api(h, 'POST', '/api/members', { name: 'Pip', role: 'child', color: '#336699', avatar: '🙂', pin: '583014', parentPin: TEST_PIN })).body.id as string;
    const setToken = h.app.db.prepare(`INSERT INTO calendar_meta (key, value) VALUES ('ical_token', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
    setToken.run('address-at-backup-time');
    const ctl = backupControl(h.app);
    expect((await ctl.run('nightly')).state).toBe('verified');
    const [backup] = await scanBackups(ctl.dir);
    // Since then: Ex was removed, and the address was replaced.
    expect((await api(h, 'DELETE', `/api/members/${exId}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect((await api(h, 'DELETE', `/api/members/${pipId}`, { parentPin: TEST_PIN })).status).toBe(200);
    setToken.run('address-now');
    expect((await api(h, 'PATCH', `/api/members/${teenId}`, { role: 'child', parentPin: TEST_PIN })).status).toBe(200);
    // And somebody had been guessing a PIN.
    h.app.db.prepare("INSERT INTO auth_pin_limits (key, fails, first_at, last_at, level, lock_until, day_fails, day_start, blocked_until) VALUES ('m:someone|d:tablet', 0, 1, 1, 3, 0, 12, 1, 0)").run();

    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup!.name, parentPin: TEST_PIN })).status).toBe(200);
    await waitForRestart();
    h = await restart(h);
    // The old address does not work again.
    expect((h.app.db.prepare("SELECT value FROM calendar_meta WHERE key = 'ical_token'").get() as { value: string }).value).toBe('address-now');
    // Ex's records are back, but not their way in: no PIN, and not an admin.
    expect(h.app.db.prepare('SELECT role, pin_hash FROM members WHERE id = ?').get(exId)).toEqual({ role: 'adult', pin_hash: null });
    const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOnly(h.cookie) }, payload: { memberId: exId, pin: pinFor('admin')! } });
    expect(login.statusCode).not.toBe(200);
    expect(readHistory(h.dataDir)[0]!.message).toMatch(/(Ex, Pip|Pip, Ex) had been removed since this backup and are back, but can't sign in until you send a PIN reset link/);
    // Still marked as someone who was a grown-up, so their PIN stays their own.
    expect(h.app.getMember(teenId)).toMatchObject({ role: 'child', wasGrownUp: true });
    // Wrong-PIN counts are as they were just before the restore.
    expect((h.app.db.prepare("SELECT day_fails FROM auth_pin_limits WHERE key = 'm:someone|d:tablet'").get() as { day_fails: number }).day_fails).toBe(12);
    // Children may sign in without a PIN here, but not one who had been removed: a PIN reset link lets them back.
    for (const pin of [undefined, '583014']) {
      const child = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOnly(h.cookie) }, payload: { memberId: pipId, ...(pin && { pin }) } });
      expect([400, 401, 403]).toContain(child.statusCode);
    }
    // A PIN reset link lets them back.
    const again = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOnly(h.cookie) }, payload: { memberId: h.adminId, pin: TEST_PIN } });
    const link = await api(h, 'POST', `/api/members/${pipId}/reset-pin`, { parentPin: TEST_PIN }, `${deviceOnly(h.cookie)}; ${cookieFrom(again)}`);
    expect(link.status).toBe(200);
    const code = new URL((link.body as { url: string }).url).searchParams.get('code');
    const joined = await h.app.inject({ method: 'POST', url: '/api/auth/join', headers: { cookie: deviceOnly(h.cookie) }, payload: { code, pin: '739164' } });
    expect(joined.statusCode, joined.body).toBe(200);
  });

  it('keeps what a change between grown-up and child closed', async () => {
    let h = await household();
    const add = async (name: string, role: 'adult' | 'child') => {
      const made = await api(h, 'POST', '/api/members', { name, role, color: '#336699', avatar: '🙂', pin: role === 'child' ? '583014' : pinFor(role)!, parentPin: TEST_PIN });
      expect(made.status).toBe(200);
      return (made.body as Member).id;
    };
    const role = async (id: string, next: 'adult' | 'child') => expect((await h.app.inject({ method: 'PATCH', url: `/api/members/${id}`, headers: { cookie: h.cookie }, payload: { role: next, parentPin: TEST_PIN } })).statusCode).toBe(200);
    // At the time of the backup: Jo is a grown-up with medicines; Kim and Max are children. All share where they are.
    const jo = await add('Jo', 'adult');
    const kim = await add('Kim', 'child');
    const max = await add('Max', 'child');
    for (const id of [jo, kim, max]) {
      h.app.db.prepare("INSERT INTO location_prefs (member_id, sharing, visible_to_family, travel_mode, updated_at) VALUES (?, 1, 1, 'drive', '2026-12-01T00:00:00Z')").run(id);
      h.app.db.prepare("INSERT INTO location_last (member_id, latitude, longitude, recorded_at, received_at) VALUES (?, 0, 0, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run(id);
    }
    h.app.db.prepare("INSERT INTO medicines (id, member_id, name, start_date, created_at, updated_at) VALUES ('m1', ?, 'Tablets', '2026-12-01', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run(jo);
    const ctl = backupControl(h.app);
    expect((await ctl.run('nightly')).state).toBe('verified');
    const [backup] = await scanBackups(ctl.dir);
    // Since then: Jo was made a child, Kim a grown-up and then a child again, and Max a grown-up.
    await role(jo, 'child');
    await role(kim, 'adult');
    await role(kim, 'child');
    await role(max, 'adult');
    const notes = () =>
      ['location_own_say', 'assistant_kept_private', 'discover_kept_private', 'occasions_wishlist_own_say'].map((table) => [
        table,
        (h.app.db.prepare(`SELECT member_id AS id FROM ${table} ORDER BY member_id`).all() as { id: string }[]).map((r) => r.id),
      ]);
    const asNow = notes();
    for (const [table, ids] of asNow) expect(ids, table as string).toContain(jo);

    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup!.name, parentPin: TEST_PIN })).status).toBe(200);
    await waitForRestart();
    h = await restart(h);
    expect(readHistory(h.dataDir)[0]).toMatchObject({ state: 'restored' });
    expect(notes()).toEqual(asNow);
    expect(h.app.db.prepare('SELECT member_id AS id FROM location_prefs WHERE sharing = 1').all()).toEqual([]);
    expect(h.app.db.prepare('SELECT member_id AS id FROM location_last').all()).toEqual([]);
    expect(h.app.db.prepare('SELECT member_id AS id, kept_private AS kept FROM medicines_people').all()).toEqual([{ id: jo, kept: 1 }]);
    const former = JSON.parse((h.app.db.prepare("SELECT value FROM smarthome_kv WHERE key = 'formerGrownUps'").get() as { value: string }).value) as string[];
    expect(former).toContain(jo);
  }, 30_000);

  it('gives nobody a grown-up’s own say who was only a grown-up by mistake', async () => {
    let h = await household();
    const added = await api(h, 'POST', '/api/members', { name: 'Kim', role: 'child', color: '#336699', avatar: '🙂', parentPin: TEST_PIN });
    const kim = (added.body as Member).id;
    const made = await api(h, 'POST', '/api/members', { name: 'Finn', role: 'adult', color: '#336699', avatar: '🙂', parentPin: TEST_PIN });
    const finn = (made.body as Member).id;
    const role = async (id: string, next: 'adult' | 'child') => expect((await h.app.inject({ method: 'PATCH', url: `/api/members/${id}`, headers: { cookie: h.cookie }, payload: { role: next, parentPin: TEST_PIN } })).statusCode).toBe(200);
    // At the time of the backup both are grown-ups, by mistake.
    await role(kim, 'adult');
    const ctl = backupControl(h.app);
    expect((await ctl.run('nightly')).state).toBe('verified');
    const [backup] = await scanBackups(ctl.dir);
    await role(kim, 'child');
    await role(finn, 'child');

    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup!.name, parentPin: TEST_PIN })).status).toBe(200);
    await waitForRestart();
    h = await restart(h);
    expect(readHistory(h.dataDir)[0]).toMatchObject({ state: 'restored' });
    for (const table of ['location_own_say', 'assistant_kept_private', 'occasions_wishlist_own_say']) {
      expect(h.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    }
    for (const id of [kim, finn]) expect(h.app.getMember(id).wasGrownUp).toBeUndefined();
    expect(h.app.services.members!.grownUpTimes!(kim)).toHaveLength(1);
  }, 30_000);

  it('leaves the childhood of someone who grew up here readable, while their own say stays theirs', async () => {
    let h = await household();
    const made = await api(h, 'POST', '/api/members', { name: 'Kit', role: 'child', color: '#336699', avatar: '🙂', pin: '739164', parentPin: TEST_PIN });
    const kit = (made.body as Member).id;
    const role = async (next: 'adult' | 'child') => expect((await h.app.inject({ method: 'PATCH', url: `/api/members/${kit}`, headers: { cookie: h.cookie }, payload: { role: next, parentPin: TEST_PIN } })).statusCode).toBe(200);
    h.app.db.prepare("INSERT INTO medicines (id, member_id, name, start_date, created_at, updated_at) VALUES ('m1', ?, 'Tablets', '2020-01-01', '2020-01-01T00:00:00Z', '2020-01-01T00:00:00Z')").run(kit);
    // At the time of the backup Kit is a grown-up who has signed in as one.
    await role('adult');
    const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOnly(h.cookie) }, payload: { memberId: kit, pin: '739164' } });
    expect(login.statusCode).toBe(200);
    const ctl = backupControl(h.app);
    expect((await ctl.run('nightly')).state).toBe('verified');
    const [backup] = await scanBackups(ctl.dir);
    await role('child');

    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup!.name, parentPin: TEST_PIN })).status).toBe(200);
    await waitForRestart();
    h = await restart(h);
    expect(readHistory(h.dataDir)[0]).toMatchObject({ state: 'restored' });
    expect(h.app.getMember(kit)).toMatchObject({ role: 'child', wasGrownUp: true });
    expect(h.app.db.prepare('SELECT used_as_grown_up_at IS NOT NULL AS used FROM members WHERE id = ?').get(kit)).toEqual({ used: 1 });
    expect(h.app.db.prepare('SELECT member_id AS id FROM location_own_say').all()).toEqual([{ id: kit }]);
    for (const table of ['assistant_kept_private', 'discover_kept_private']) expect(h.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    expect(h.app.db.prepare('SELECT COUNT(*) AS n FROM medicines_people WHERE kept_private = 1').get()).toEqual({ n: 0 });
  }, 30_000);

  it('keeps a phone trusted when the person who joined with it did so after the backup', async () => {
    let { h, backup } = await prepared();
    h.app.db.prepare("INSERT INTO members (id, name, color, avatar, role, created_at) VALUES ('later', 'Later', '#000000', 'x', 'child', '2026-12-01T00:00:00Z')").run();
    h.app.db.prepare("INSERT INTO devices (id, kind, status, requested_via, requested_at, joined_member_id) VALUES ('later-phone', 'member', 'approved', 'code', '2026-12-01T00:00:00Z', 'later')").run();
    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: TEST_PIN })).status).toBe(200);
    await waitForRestart();
    h = await restart(h);
    expect(readHistory(h.dataDir)[0]).toMatchObject({ state: 'restored' });
    expect(h.app.db.prepare("SELECT status, joined_member_id AS joined FROM devices WHERE id = 'later-phone'").get()).toEqual({ status: 'approved', joined: null });
  }, 30_000);

  it('does not turn location, presence or a consent back on that has been switched off since', async () => {
    let h = await household();
    const jo = (await api(h, 'POST', '/api/members', { name: 'Jo', role: 'adult', color: '#336699', avatar: '🙂', pin: pinFor('adult')!, parentPin: TEST_PIN })).body.id as string;
    const value = (key: string, v: unknown) => h.app.db.prepare('INSERT OR REPLACE INTO ember_settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(v));
    h.app.db.prepare("INSERT INTO location_prefs (member_id, sharing, visible_to_family, travel_mode, share_with, updated_at) VALUES (?, 1, 1, 'drive', 'everyone', '2026-12-01T00:00:00Z')").run(jo);
    h.app.db.prepare("INSERT INTO location_last (member_id, latitude, longitude, recorded_at, received_at) VALUES (?, 0, 0, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run(jo);
    h.app.db.prepare("INSERT INTO smarthome_presence_shown (member_id, created_at) VALUES (?, '2026-12-01T00:00:00Z')").run(jo);
    value('consent', { kind: 'accepted' });
    value('dietaryConsents', { [jo]: { memberId: jo, withdrawnAt: null } });
    const people = (h.app.db.prepare('SELECT id FROM members WHERE id != ?').all(jo) as { id: string }[]).map((r) => r.id);
    const carers = (ids: string[]) => h.app.db.prepare("INSERT OR REPLACE INTO medicines_people (member_id, carer_ids, updated_at) VALUES (?, ?, '2026-12-01T00:00:00Z')").run(jo, JSON.stringify(ids));
    carers([people[0]!, 'other']);
    const ctl = backupControl(h.app);
    expect((await ctl.run('nightly')).state).toBe('verified');
    const [backup] = await scanBackups(ctl.dir);
    // Since then, all of it has been switched off.
    h.app.db.prepare('UPDATE location_prefs SET sharing = 0 WHERE member_id = ?').run(jo);
    h.app.db.prepare('DELETE FROM location_last WHERE member_id = ?').run(jo);
    h.app.db.prepare('DELETE FROM smarthome_presence_shown WHERE member_id = ?').run(jo);
    h.app.db.prepare("DELETE FROM ember_settings WHERE key = 'consent'").run();
    value('dietaryConsents', { [jo]: { memberId: jo, withdrawnAt: '2026-12-02T00:00:00Z' } });
    carers([people[0]!, 'new']);

    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup!.name, parentPin: TEST_PIN })).status).toBe(200);
    await waitForRestart();
    h = await restart(h);
    expect(readHistory(h.dataDir)[0]).toMatchObject({ state: 'restored', message: expect.stringMatching(/switched off stay off/) });
    expect(h.app.db.prepare('SELECT sharing FROM location_prefs WHERE member_id = ?').get(jo)).toEqual({ sharing: 0 });
    for (const table of ['location_last', 'smarthome_presence_shown']) expect(h.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    expect(h.app.db.prepare("SELECT value FROM ember_settings WHERE key = 'consent'").get()).toBeUndefined();
    const { at } = h.app.db.prepare("SELECT json_extract(value, ?) AS at FROM ember_settings WHERE key = 'dietaryConsents'").get(`$."${jo}".withdrawnAt`) as { at: string };
    expect(at).toBe('2026-12-02T00:00:00Z');
    // A carer taken off since does not come back; one who is still chosen stays.
    expect(JSON.parse((h.app.db.prepare('SELECT carer_ids AS ids FROM medicines_people WHERE member_id = ?').get(jo) as { ids: string }).ids)).toEqual([people[0]]);
  }, 30_000);

  it('does not widen again what a child, a wall display, Ember or a shared file may use', async () => {
    let h = await household();
    const person = async (name: string, role: 'adult' | 'child') =>
      (await api(h, 'POST', '/api/members', { name, role, color: '#336699', avatar: '🙂', ...(role === 'adult' && { pin: pinFor('adult')! }), parentPin: TEST_PIN })).body.id as string;
    const jo = await person('Jo', 'adult');
    const kit = await person('Kit', 'child');
    await pairDisplayOn(h.app, h.cookie, 'Kitchen');
    const display = (h.app.db.prepare('SELECT id FROM display_links').get() as { id: string }).id;
    const at = '2026-12-01T00:00:00Z';
    const run = (sql: string, ...args: unknown[]) => h.app.db.prepare(sql).run(...args);
    const setting = (table: string, key: string, v: unknown) => run(`INSERT OR REPLACE INTO ${table} (key, value${table === 'smarthome_kv' ? ', updated_at' : ''}) VALUES (?, ?${table === 'smarthome_kv' ? `, '${at}'` : ''})`, key, JSON.stringify(v));
    const one = <T>(sql: string, ...args: unknown[]) => h.app.db.prepare(sql).get(...args) as T;

    // At the time of the backup: all of it allowed.
    for (const id of ['lamp', 'light']) run("INSERT INTO smarthome_things (id, entity_id, kind, name, original_name, icon, created_at) VALUES (?, ?, 'light', ?, ?, 'x', ?)", id, `light.${id}`, id, id, at);
    for (const subject of [`member:${kit}`, `display:${display}`]) for (const id of ['lamp', 'light']) run('INSERT INTO smarthome_access (subject, thing_id, created_at) VALUES (?, ?, ?)', subject, id, at);
    setting('smarthome_kv', 'permissions', { children: 'lights_heating', display: 'lights_scenes' });
    run('INSERT INTO ember_member_access (member_id, enabled, updated_at) VALUES (?, 1, ?)', jo, at);
    const provider = (id: string) => run("INSERT INTO ember_providers (id, kind, label, location, base_url, api_key, created_at, updated_at) VALUES (?, 'openai', 'x', 'cloud', '', 'made-up', ?, ?)", id, at, at);
    provider('kept');
    provider('removed');
    setting('ember_settings', 'config', { enabled: true, tools: { money: true, smarthome: false, disabled: [] }, privacy: { allowCloud: true } });
    run('INSERT INTO medicines_people (member_id, child_may_log, show_names, updated_at) VALUES (?, 1, 1, ?)', kit, at);
    run("INSERT INTO attachments (id, owner_type, owner_id, name, mime, size, has_thumb, created_at, children_can_see) VALUES ('f1', 'trips.booking', 'b1', 'ticket.pdf', 'application/pdf', 1, 0, ?, 1)", at);
    fs.mkdirSync(path.join(h.dataDir, 'attachments'), { recursive: true });
    fs.writeFileSync(path.join(h.dataDir, 'attachments', 'f1.file'), 'x');
    // 'home' and 'nearby' are of areas a kitchen screen reads only while a panel of theirs is on it.
    await api(h, 'PATCH', '/api/settings', { display: { panels: ['clock', 'photos', 'home'] } });
    const layout = (await api(h, 'POST', '/api/display/layouts', { name: 'Evening', panels: ['clock', 'dinner', 'nearby'] })).body.id as string;
    const ctl = backupControl(h.app);
    expect((await ctl.run('nightly')).state).toBe('verified');
    const [backup] = await scanBackups(ctl.dir);

    // Since then, each has been taken back.
    run("DELETE FROM smarthome_access WHERE thing_id = 'light'");
    setting('smarthome_kv', 'permissions', { children: 'lights', display: 'view' });
    run('UPDATE ember_member_access SET enabled = 0 WHERE member_id = ?', jo);
    run("DELETE FROM ember_providers WHERE id = 'removed'");
    setting('ember_settings', 'config', { enabled: false, tools: { money: false, smarthome: false, disabled: ['money.summary'] }, privacy: { allowCloud: false } });
    setting('ember_settings', 'safety', { childRestricted: ['violence'] });
    run('UPDATE medicines_people SET child_may_log = 0, show_names = 0 WHERE member_id = ?', kit);
    run("UPDATE attachments SET children_can_see = 0 WHERE id = 'f1'");
    await api(h, 'PATCH', '/api/settings', { display: { panels: ['clock'] } });
    await api(h, 'PATCH', `/api/display/layouts/${layout}`, { panels: ['clock'] });

    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup!.name, parentPin: TEST_PIN })).status).toBe(200);
    await waitForRestart();
    h = await restart(h);
    expect(readHistory(h.dataDir)[0]).toMatchObject({ state: 'restored' });
    expect(h.app.db.prepare('SELECT subject, thing_id FROM smarthome_access ORDER BY subject').all()).toEqual([
      { subject: `display:${display}`, thing_id: 'lamp' },
      { subject: `member:${kit}`, thing_id: 'lamp' },
    ]);
    const json = <T>(sql: string) => JSON.parse(one<{ value: string }>(sql).value) as T;
    expect(json("SELECT value FROM smarthome_kv WHERE key = 'permissions'")).toEqual({ children: 'lights', display: 'view' });
    expect(one('SELECT enabled FROM ember_member_access WHERE member_id = ?', jo)).toEqual({ enabled: 0 });
    expect(h.app.db.prepare('SELECT id, enabled FROM ember_providers ORDER BY id').all()).toEqual([
      { id: 'kept', enabled: 1 },
      { id: 'removed', enabled: 0 },
    ]);
    expect(json("SELECT value FROM ember_settings WHERE key = 'config'")).toMatchObject({ enabled: false, tools: { money: false, disabled: ['money.summary'] }, privacy: { allowCloud: false } });
    expect(json("SELECT value FROM ember_settings WHERE key = 'safety'")).toMatchObject({ childRestricted: ['violence'] });
    expect(one('SELECT child_may_log, show_names FROM medicines_people WHERE member_id = ?', kit)).toEqual({ child_may_log: 0, show_names: 0 });
    expect(one("SELECT children_can_see FROM attachments WHERE id = 'f1'")).toEqual({ children_can_see: 0 });
    // Panels are those of the backup, without the areas no wall display may read now.
    expect(json<{ display: { panels: string[] } }>("SELECT value FROM settings WHERE key = 'household'").display.panels).toEqual(['clock', 'photos']);
    expect(JSON.parse(one<{ panels: string }>('SELECT panels FROM display_layouts WHERE id = ?', layout).panels)).toEqual(['clock', 'dinner']);
    const [screen] = (await api(h, 'GET', '/api/auth/display-links', undefined, (await signedIn(h)))).body as { areas: string[] }[];
    expect(screen!.areas).not.toContain('smarthome');
    expect(screen!.areas).not.toContain('discover');
  }, 30_000);

  it.each([
    ['with no wall display', false, ['clock', 'photos', 'home']],
    ['with a kitchen screen that still reads those areas', true, ['clock', 'photos', 'dinner']],
  ])('brings back display layouts, panels, sizes and times as they were in the backup, %s', async (_what, screen, panels) => {
    let h = await household();
    if (screen) await pairDisplayOn(h.app, h.cookie, 'Kitchen');
    const layout = (await api(h, 'POST', '/api/display/layouts', { name: 'Evening', panels: ['clock', 'dinner'], panelSizes: { dinner: 'large' } })).body.id as string;
    const times = { schedule: [{ from: '18:00', to: '21:00', layoutId: layout }], dayLayouts: { weekend: layout } };
    expect((await api(h, 'PATCH', '/api/settings', { display: { panels, panelSizes: { photos: 'large' }, ...times } })).status).toBe(200);
    const shown = () => {
      const { display } = JSON.parse((h.app.db.prepare("SELECT value FROM settings WHERE key = 'household'").get() as { value: string }).value) as { display: Record<string, unknown> };
      return { panels: display.panels, panelSizes: display.panelSizes, schedule: display.schedule, dayLayouts: display.dayLayouts, layouts: h.app.db.prepare('SELECT * FROM display_layouts ORDER BY id').all() };
    };
    const then = shown();
    expect(then).toMatchObject({ panels, panelSizes: { photos: 'large' }, ...times });
    const ctl = backupControl(h.app);
    expect((await ctl.run('nightly')).state).toBe('verified');
    const [backup] = await scanBackups(ctl.dir);

    // Since then the layout has been removed and the panels changed.
    expect((await api(h, 'DELETE', `/api/display/layouts/${layout}`)).status).toBe(200);
    await api(h, 'PATCH', '/api/settings', { display: { panels: ['clock'], panelSizes: {} } });

    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup!.name, parentPin: TEST_PIN })).status).toBe(200);
    await waitForRestart();
    h = await restart(h);
    expect(readHistory(h.dataDir)[0]).toMatchObject({ state: 'restored' });
    expect(shown()).toEqual(then);
  }, 30_000);

  it.each([
    ['made since the backup', false],
    ['that showed more in the backup', true],
  ])('keeps a screen on the layout %s where it would otherwise read more, and names one that has none to keep', async (_what, inBackup) => {
    let h = await household();
    for (const name of ['Kitchen', 'Stairs', 'Porch']) await pairDisplayOn(h.app, h.cookie, name);
    const id = (name: string) => (h.app.db.prepare('SELECT id FROM display_links WHERE name = ?').get(name) as { id: string }).id;
    const screen = async (name: string, config: object) => expect((await api(h, 'PATCH', `/api/auth/display-links/${id(name)}`, { config, parentPin: TEST_PIN })).status).toBe(200);
    for (const name of ['Stairs', 'Porch']) await screen(name, { place: 'hallway' });
    await api(h, 'PATCH', '/api/settings', { display: { panels: ['clock', 'chores', 'dinner'] } });
    const hall = async (panels: string[]) => (await api(h, 'POST', '/api/display/layouts', { name: 'Hall', panels })).body.id as string;
    let layout = inBackup ? await hall(['clock', 'dinner']) : '';
    const ctl = backupControl(h.app);
    expect((await ctl.run('nightly')).state).toBe('verified');
    const [backup] = await scanBackups(ctl.dir);

    // Since then one hallway screen has been given a layout of its own, and everything else shows less.
    if (inBackup) await api(h, 'PATCH', `/api/display/layouts/${layout}`, { panels: ['clock', 'bins'] });
    else layout = await hall(['clock', 'bins']);
    await screen('Stairs', { layoutId: layout });
    await api(h, 'PATCH', '/api/settings', { display: { panels: ['clock'] } });

    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup!.name, parentPin: TEST_PIN })).status).toBe(200);
    await waitForRestart();
    h = await restart(h);
    const areas = async () => Object.fromEntries(((await api(h, 'GET', '/api/auth/display-links', undefined, await signedIn(h))).body as { name: string; areas: string[] }[]).map((d) => [d.name, d.areas]));
    expect((await areas()).Stairs).toEqual(['lists']);
    expect(JSON.parse((h.app.db.prepare('SELECT panels FROM display_layouts WHERE id = ?').get(layout) as { panels: string }).panels)).toEqual(['clock', 'bins']);
    const [restored] = readHistory(h.dataDir);
    expect(restored!.message).toContain('The wall display "Porch" can now show more than it could before the restore.');
    expect(restored!.message).not.toContain('Stairs');
  }, 30_000);

  it('keeps a Google Calendar connection no wider than it is now', async () => {
    let h = await household();
    const person = async (name: string) => (await api(h, 'POST', '/api/members', { name, role: 'adult', color: '#336699', avatar: '🙂', pin: pinFor('adult')!, parentPin: TEST_PIN })).body.id as string;
    const [jo, kim, lee] = [await person('Jo'), await person('Kim'), await person('Lee')];
    const at = '2026-12-01T00:00:00Z';
    const run = (sql: string, ...args: unknown[]) => h.app.db.prepare(sql).run(...args);
    const account = (id: string, member: string, email: string, token: string, send: number) =>
      run("INSERT INTO gcal_accounts (id, member_id, email, refresh_token, created_at, send_to_google) VALUES (?, ?, ?, ?, ?, ?)", id, member, email, token, at, send);
    const link = (id: string, accountId: string) => run("INSERT INTO gcal_links (id, account_id, google_calendar_id, created_at, push_target) VALUES (?, ?, ?, ?, 1)", id, accountId, `${id}@example.com`, at);
    account('a-jo', jo, 'jo@example.com', 'old-token', 1);
    account('a-kim', kim, 'kim@example.com', 'kim-token', 1);
    account('a-lee', lee, 'lee@example.com', 'lee-token', 0);
    link('home', 'a-jo');
    link('work', 'a-jo');
    run("INSERT INTO calendar_events (id, title, start_at, end_at, start_ms, end_ms, source, created_at, updated_at) VALUES ('e1', 'Meeting', '2026-12-10T09:00:00Z', '2026-12-10T10:00:00Z', 0, 1, 'feed', ?, ?)", at, at);
    run("INSERT INTO gcal_event_links (id, event_id, link_id, account_id, google_calendar_id, google_event_id, origin, created_at) VALUES ('t1', 'e1', 'work', 'a-jo', 'work@example.com', 'g1', 'google', ?)", at);
    const ctl = backupControl(h.app);
    expect((await ctl.run('nightly')).state).toBe('verified');
    const [backup] = await scanBackups(ctl.dir);

    // Since then: Jo connected the same account afresh, stopped sending and unticked a calendar; Kim disconnected; Lee moved account.
    run("UPDATE gcal_accounts SET refresh_token = 'new-token', send_to_google = 0 WHERE id = 'a-jo'");
    run("DELETE FROM gcal_links WHERE id = 'work'");
    run("DELETE FROM gcal_accounts WHERE id = 'a-kim'");
    run("UPDATE gcal_accounts SET email = 'other@example.com', refresh_token = 'other-token' WHERE id = 'a-lee'");

    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup!.name, parentPin: TEST_PIN })).status).toBe(200);
    await waitForRestart();
    h = await restart(h);
    expect(readHistory(h.dataDir)[0]).toMatchObject({ state: 'restored' });
    expect(h.app.db.prepare('SELECT id, refresh_token AS token, send_to_google AS send, needs_reconnect AS reconnect FROM gcal_accounts ORDER BY id').all()).toEqual([
      { id: 'a-jo', token: 'new-token', send: 0, reconnect: 0 },
      { id: 'a-kim', token: '', send: 0, reconnect: 1 },
      { id: 'a-lee', token: '', send: 0, reconnect: 1 },
    ]);
    expect(h.app.db.prepare('SELECT id, push_target AS push FROM gcal_links').all()).toEqual([{ id: 'home', push: 1 }]);
    // The unticked calendar's events stay, as ordinary events that can be changed.
    expect(h.app.db.prepare("SELECT source FROM calendar_events WHERE id = 'e1'").get()).toEqual({ source: 'local' });
  }, 30_000);

  /** Puts a trigger into the copy of the database in a backup, with the checksums to match. */
  async function addTrigger(folder: string): Promise<void> {
    const file = path.join(folder, 'homewick.db');
    const copy = new Database(file);
    copy.exec("CREATE TRIGGER more AFTER DELETE ON sessions BEGIN UPDATE members SET pin_hash = 'other'; END");
    copy.close();
    const database = { path: 'homewick.db', sha256: await sha256File(file), bytes: fs.statSync(file).size };
    const edit = (name: string, change: (v: any) => object) => fs.writeFileSync(path.join(folder, name), JSON.stringify(change(JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')))));
    edit('manifest.json', (m) => ({ ...m, database: { ...m.database, ...database } }));
    edit('verified.json', (v) => ({ ...v, sha256: database.sha256 }));
  }

  it('refuses a backup whose database holds a trigger of its own, when asked and again when it is carried out', async () => {
    let { h, backup } = await prepared();
    const folder = path.join(backupControl(h.app).dir, backup);
    // A new household's own database holds nothing that would be refused.
    expect(unknownSchema(h.app.db)).toEqual([]);
    // The copy changes between the request and the restart.
    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: TEST_PIN })).status).toBe(200);
    await addTrigger(folder);
    await waitForRestart();
    h = await restart(h);
    expect(readHistory(h.dataDir)[0]).toMatchObject({ state: 'failed', message: expect.stringMatching(/holds something Homewick never puts there/) });
    const again = await api(h, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: TEST_PIN });
    expect([again.status, again.body.error, again.body.message]).toEqual([409, 'not_restorable', expect.stringMatching(/holds something Homewick never puts there/)]);
  }, 30_000);

  it('limits restores to three a day, counted outside the database', async () => {
    const { h, backup } = await prepared();
    for (let i = 0; i < RESTORES_PER_DAY; i++) {
      stageRestore(h.dataDir, backup, { id: h.adminId, name: 'Sam' });
      fs.rmSync(path.join(restoreRoot(h.dataDir), 'pending.json'));
    }
    const res = await api(h, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: TEST_PIN });
    expect([res.status, res.body.error]).toEqual([429, 'rate_limited']);
    expect(h.restarts).toBe(0);
  });

  it('refuses a backup that does not verify, and one made by a newer Homewick', async () => {
    const { h, backup } = await prepared();
    const ctl = backupControl(h.app);
    const photo = path.join(ctl.dir, backup, 'photos', 'album', 'beach.jpg');
    const good = fs.readFileSync(photo);
    fs.writeFileSync(photo, Buffer.alloc(4000, 4));
    const damaged = await api(h, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: TEST_PIN });
    expect([damaged.status, damaged.body.error]).toEqual([409, 'not_restorable']);
    fs.writeFileSync(photo, good);
    const manifest = path.join(ctl.dir, backup, 'manifest.json');
    fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), appVersion: '99.0.0' }));
    const newer = await api(h, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: TEST_PIN });
    expect([newer.status, newer.body.error]).toEqual([409, 'not_restorable']);
    expect(newer.body.message).toMatch(/newer Homewick/);
    expect(h.restarts).toBe(0);
  });

  it('refuses a restore that would lock out the admin asking for it', async () => {
    const { h, backup } = await prepared();
    const pin = pinFor('admin')!;
    const made = await api(h, 'POST', '/api/members', { name: 'Jo', role: 'admin', color: '#663399', avatar: '🙂', pin, parentPin: TEST_PIN });
    expect(made.status).toBe(200);
    const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOnly(h.cookie) }, payload: { memberId: (made.body as Member).id, pin } });
    const res = await api(h, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: pin }, cookieFrom(login, deviceOnly(h.cookie)));
    expect([res.status, res.body.error]).toEqual([409, 'not_restorable']);
    expect(res.body.message).toMatch(/weren't in the household/);
  });

  it('checks the backup again at restart, and leaves the household as it was if it no longer verifies', async () => {
    const { h: before, backup } = await prepared();
    expect((await api(before, 'POST', '/api/admin/backups/restore', { name: backup, parentPin: TEST_PIN })).status).toBe(200);
    // Damaged between the request and the restart.
    fs.writeFileSync(path.join(backupControl(before.app).dir, backup, 'photos', 'album', 'beach.jpg'), Buffer.alloc(4000, 5));
    const h = await restart(before);
    expect(lists(h.app)).toEqual(expect.arrayContaining(['Before', 'After']));
    expect(readHistory(h.dataDir)[0]).toMatchObject({ backupName: backup, state: 'failed' });
    expect(fs.readdirSync(restoreRoot(h.dataDir)).filter((n) => n.startsWith('rollback-'))).toEqual([]);
    // Sessions are untouched when nothing was restored.
    expect((await api(h, 'GET', '/api/admin/backups')).status).toBe(200);
  });

  it('puts the previous data back after a restore that stopped part-way', async () => {
    const { h: before, backup } = await prepared();
    await before.app.close();
    apps.splice(apps.indexOf(before.app), 1);
    stageRestore(before.dataDir, backup, { id: before.adminId, name: 'Sam' });
    // The first half runs (data moved aside, backup copied in), then the server "dies" before finishing.
    const migrations = (new Database(path.join(before.dataDir, 'homewick.db'), { readonly: true }).prepare('SELECT id FROM _migrations').all() as { id: string }[]).map((r) => r.id);
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const applied = await applyPendingRestore({ dataDir: before.dataDir, dbFile: path.join(before.dataDir, 'homewick.db'), backupDir: path.join(before.dataDir, 'backups'), knownMigrations: migrations, cloud: true, enabled: true, log });
    expect(applied).not.toBeNull();
    expect(fs.existsSync(path.join(restoreRoot(before.dataDir), 'applying.json'))).toBe(true);
    const app = await start(before.dataDir, before.cloud);
    expect(lists(app)).toEqual(expect.arrayContaining(['Before', 'After']));
    expect(fs.existsSync(path.join(before.dataDir, 'photos', 'album', 'later.jpg'))).toBe(true);
    expect(readHistory(before.dataDir)[0]).toMatchObject({ state: 'failed' });
    expect(readHistory(before.dataDir)[0]!.message).toMatch(/put back/);
  });
});

describe('a Cloud host that has not switched restoring on (HOMEWICK_CLOUD_RESTORE unset)', () => {
  it('keeps daily backups but offers no restore, stages nothing and never restarts', async () => {
    const h = await household({ restore: false });
    expect((await backupControl(h.app).run('nightly')).state).toBe('verified');
    const o = (await api(h, 'GET', '/api/admin/backups')).body as BackupOverview;
    expect(o.managed).toMatchObject({ restoreAvailable: false, keepDays: 7 });
    expect(o.settings).toMatchObject({ enabled: true, keepNightly: 7, keepWeekly: 0 });
    const [backup] = await scanBackups(backupControl(h.app).dir);
    const name = backup!.name;
    const r = await api(h, 'POST', '/api/admin/backups/restore', { name, parentPin: TEST_PIN });
    expect([r.status, r.body.error]).toEqual([409, 'restore_unavailable']);
    expect(fs.existsSync(path.join(h.dataDir, 'restore', 'pending.json'))).toBe(false);
    expect(h.restarts).toBe(0);
  });
});

describe('self-hosted households are unchanged', () => {
  it('has no restore, keeps its own settings, and starts normally even if a restore marker appears', async () => {
    const h = await household({ cloud: false });
    const o = (await api(h, 'GET', '/api/admin/backups')).body as BackupOverview;
    expect(o.managed).toBeNull();
    expect(o.settings).toMatchObject({ enabled: true, keepNightly: 7, keepWeekly: 4 });
    expect((await api(h, 'PUT', '/api/admin/backups/settings', { keepWeekly: 2, parentPin: TEST_PIN })).status).toBe(200);
    const ctl = backupControl(h.app);
    expect((await ctl.run('manual')).state).toBe('verified');
    const [b] = await scanBackups(ctl.dir);
    expect((await api(h, 'POST', '/api/admin/backups/restore', { name: b!.name, parentPin: TEST_PIN })).status).toBe(404);
    // Backups by hand are not limited.
    for (let i = 0; i < CLOUD_MANUAL_PER_DAY + 1; i++) expect((await ctl.run('manual')).state).toBe('verified');
    // A marker placed by hand is ignored: restoring from Settings is off unless the owner switched it on.
    await api(h, 'POST', '/api/lists', { name: 'Kept' });
    stageRestore(h.dataDir, b!.name, { id: h.adminId, name: 'Sam' });
    const again = await restart(h);
    expect(lists(again.app)).toContain('Kept');
  });
});
