/**
 * Built-in backups: a verified copy of the database and files, retention, the restoration test,
 * and the admin overview. Uses a real data folder (the SQLite backup API needs a file database).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import type { BackupOverview } from '@homewick/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { cookieFrom, deviceOnly, pairDisplayOn, TEST_PIN } from '../test/helpers.js';
import { backupControl, backupDefaults, dueNight, planRetention, scanBackups, verifyBackup } from './backup.js';

const dirs: string[] = [];
const apps: FastifyInstance[] = [];

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-bk-'));
  dirs.push(dir);
  return dir;
}

const cookieOf = (res: { cookies: { name: string; value: string }[] }, extra = '') => cookieFrom(res, extra);

async function household() {
  const dataDir = tmp();
  const app = await buildApp({ dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web') });
  apps.push(app);
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { householdName: 'Backup Family', member: { name: 'Alex', pin: TEST_PIN }, locationName: 'Bristol', latitude: 51.45, longitude: -2.58, timezone: 'Europe/London' },
  });
  expect(setup.statusCode).toBe(200);
  const cookie = cookieOf(setup);
  const api = async <T = any>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, as = cookie) => {
    const res = await app.inject({ method, url, payload: payload as object, headers: { cookie: as } });
    return { status: res.statusCode, body: res.json() as T };
  };
  // Some household data and files.
  await api('POST', '/api/lists', { name: 'Holiday packing', kind: 'todo' });
  fs.mkdirSync(path.join(dataDir, 'photos', 'album1'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'photos', 'album1', 'p1.original.jpg'), Buffer.alloc(5000, 7));
  fs.mkdirSync(path.join(dataDir, 'attachments', 'x'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'attachments', 'x', 'receipt.pdf'), Buffer.from('%PDF-1.4 receipt'));
  // Restoration tests unpack into this household's own temporary folder, never the shared one.
  backupControl(app).tempRoot = tmp();
  return { app, dataDir, api, cookie };
}

afterEach(async () => {
  vi.useRealTimers();
  for (const app of apps.splice(0)) await app.close().catch(() => undefined);
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('built-in backups', () => {
  it('waits for setup before the first managed nightly copy and tests it on the next due tick', async () => {
    const dataDir = tmp();
    const setupToken = crypto.randomUUID();
    vi.stubEnv('HOMEWICK_CLOUD', '1');
    vi.stubEnv('HOMEWICK_INSTALLATION_ID', crypto.randomUUID());
    vi.stubEnv('HOMEWICK_SETUP_TOKEN', setupToken);
    vi.stubEnv('HOMEWICK_AI_GATEWAY_URL', 'https://ai.example.test');
    vi.stubEnv('HOMEWICK_AI_GATEWAY_TOKEN', 'x'.repeat(48));
    vi.stubEnv('BACKUP_ENABLED', '0');
    vi.stubEnv('BACKUP_TIME', '00:00');
    try {
      const app = await buildApp({ dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web') });
      apps.push(app);
      const ctl = backupControl(app);
      ctl.tempRoot = tmp();
      expect(app.config.cloud).toBeTruthy();
      await ctl.tick();
      expect(app.db.prepare('SELECT state FROM backup_runs').all()).toEqual([]);
      expect(app.db.prepare('SELECT state FROM backup_restore_tests').all()).toEqual([]);
      const setup = await app.inject({
        method: 'POST', url: '/api/auth/setup',
        payload: { householdName: 'Test Family', member: { name: 'Alex', pin: TEST_PIN }, setupToken },
      });
      expect(setup.statusCode).toBe(200);
      await ctl.tick();
      await ctl.tick();
      expect(app.db.prepare('SELECT kind, state FROM backup_runs').all()).toEqual([{ kind: 'nightly', state: 'verified' }]);
      expect(app.db.prepare('SELECT state FROM backup_restore_tests').all()).toEqual([{ state: 'passed' }]);
      expect((await scanBackups(ctl.dir))[0]!.manifest.tables.members).toBe(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps reporting a memberless restore when managed backup history already exists', async () => {
    const dataDir = tmp();
    const app = await buildApp({
      dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web'),
      setupToken: crypto.randomUUID(),
      cloud: { installationId: crypto.randomUUID(), licenceFile: path.join(dataDir, 'licence'), statusFile: path.join(dataDir, 'status.json') },
    });
    apps.push(app);
    const ctl = backupControl(app);
    ctl.tempRoot = tmp();
    expect((await ctl.run('manual')).state).toBe('verified');
    await ctl.tick(new Date('2026-12-29T14:00:00Z'));
    expect(app.db.prepare("SELECT state FROM backup_runs WHERE kind = 'nightly'").get()).toEqual({ state: 'verified' });
    expect(app.db.prepare('SELECT state FROM backup_restore_tests').get()).toEqual({ state: 'failed' });
  });

  it('makes a verified backup with the database, files and a manifest', async () => {
    const { app, dataDir } = await household();
    const ctl = backupControl(app);
    expect(ctl.dir).toBe(path.join(dataDir, 'backups'));
    const run = await ctl.run('manual');
    expect(run.state).toBe('verified');
    expect(run.fileCount).toBe(2);
    const [b] = await scanBackups(ctl.dir);
    expect(b!.verifiedAt).toBeTruthy();
    const folder = path.join(ctl.dir, b!.name);
    expect(fs.existsSync(path.join(folder, 'homewick.db'))).toBe(true);
    expect(fs.readFileSync(path.join(folder, 'attachments', 'x', 'receipt.pdf'), 'utf8')).toBe('%PDF-1.4 receipt');
    expect(b!.manifest.migrations).toContain('backup-001-init');
    expect(b!.manifest.tables.members).toBe(1);
    expect(b!.manifest.appVersion).toMatch(/\d+\.\d+/);
    expect(b!.manifest.files.map((f) => f.path).sort()).toEqual(['attachments/x/receipt.pdf', 'photos/album1/p1.original.jpg']);
    // The copy is a complete database, without -wal/-shm.
    const copy = new Database(path.join(folder, 'homewick.db'), { readonly: true });
    expect((copy.prepare('SELECT COUNT(*) AS n FROM lists WHERE name = ?').get('Holiday packing') as { n: number }).n).toBe(1);
    copy.close();
    expect(fs.existsSync(path.join(folder, 'homewick.db-wal'))).toBe(false);
  });

  it('verification catches a corrupted or tampered copy', async () => {
    const { app } = await household();
    const ctl = backupControl(app);
    await ctl.run('manual');
    const [b] = await scanBackups(ctl.dir);
    const folder = path.join(ctl.dir, b!.name);
    expect((await verifyBackup(folder)).ok).toBe(true);

    // A damaged photo.
    const photo = path.join(folder, 'photos', 'album1', 'p1.original.jpg');
    fs.writeFileSync(photo, Buffer.alloc(5000, 9));
    let v = await verifyBackup(folder);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain("doesn't match its checksum");
    fs.writeFileSync(photo, Buffer.alloc(5000, 7));

    // A missing document.
    fs.rmSync(path.join(folder, 'attachments', 'x', 'receipt.pdf'));
    v = await verifyBackup(folder);
    expect(v.problems.join(' ')).toContain('missing');
    fs.writeFileSync(path.join(folder, 'attachments', 'x', 'receipt.pdf'), '%PDF-1.4 receipt');

    // A damaged database file.
    const dbFile = path.join(folder, 'homewick.db');
    const bytes = fs.readFileSync(dbFile);
    bytes.fill(0x41, 4096, 8192);
    fs.writeFileSync(dbFile, bytes);
    v = await verifyBackup(folder);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toMatch(/checksum|integrity|opened|rows/);
  });

  it('a backup that fails verification is removed and never reported as successful', async () => {
    const { app, api } = await household();
    const ctl = backupControl(app);
    // Make every copy differ from its source: a file that changes between checksum and copy.
    const photo = path.join(app.config.dataDir, 'photos', 'album1', 'p1.original.jpg');
    const realCopy = fs.promises.copyFile;
    (fs.promises as { copyFile: typeof realCopy }).copyFile = async (from, to, mode) => {
      await realCopy(from, to, mode);
      if (String(from) === photo) fs.writeFileSync(to as string, 'tampered');
    };
    try {
      const run = await ctl.run('manual');
      expect(run.state).toBe('failed');
      expect(run.message).toContain("didn't check out");
    } finally {
      (fs.promises as { copyFile: typeof realCopy }).copyFile = realCopy;
    }
    expect(await scanBackups(ctl.dir)).toEqual([]);
    const o = (await api<BackupOverview>('GET', '/api/admin/backups')).body;
    expect(o.lastVerified).toBeNull();
    expect(o.health).toBe('error');
    expect(o.lastAttempt?.state).toBe('failed');
  });

  it('hard-links unchanged files from the previous backup', async () => {
    const { app } = await household();
    const ctl = backupControl(app);
    await ctl.run('manual');
    // Make the first one yesterday's, so retention keeps both.
    const [first] = await scanBackups(ctl.dir);
    const mf = path.join(ctl.dir, first!.name, 'manifest.json');
    fs.writeFileSync(mf, JSON.stringify({ ...JSON.parse(fs.readFileSync(mf, 'utf8')), createdAt: new Date(Date.now() - 86_400_000).toISOString() }));
    await ctl.run('manual');
    const [newer, older] = await scanBackups(ctl.dir);
    expect(older!.name).toBe(first!.name);
    const rel = ['photos', 'album1', 'p1.original.jpg'];
    const a = fs.statSync(path.join(ctl.dir, newer!.name, ...rel));
    const b = fs.statSync(path.join(ctl.dir, older!.name, ...rel));
    expect(a.ino).toBe(b.ino);
  });

  it('reads the keep counts from the environment, including BACKUP_KEEP_WEEKLY=0', () => {
    expect(backupDefaults({}).keepWeekly).toBe(4);
    expect(backupDefaults({}).keepNightly).toBe(7);
    expect(backupDefaults({ BACKUP_KEEP_WEEKLY: '0' }).keepWeekly).toBe(0);
    expect(backupDefaults({ BACKUP_KEEP_WEEKLY: '' }).keepWeekly).toBe(4);
    expect(backupDefaults({ BACKUP_KEEP_WEEKLY: '53' }).keepWeekly).toBe(4);
    expect(backupDefaults({ BACKUP_KEEP_NIGHTLY: '3' }).keepNightly).toBe(3);
    // At least one nightly copy is always kept (as in Settings → Backups).
    expect(backupDefaults({ BACKUP_KEEP_NIGHTLY: '0' }).keepNightly).toBe(7);
    expect(backupDefaults({ BACKUP_KEEP_NIGHTLY: ' ' }).keepNightly).toBe(7);
  });

  it('retention keeps N nightly and N weekly copies and always the newest', () => {
    const backups = [];
    // 40 daily backups at 02:30 UTC ending 2026-12-07.
    for (let i = 0; i < 40; i++) {
      const d = new Date(Date.UTC(2026, 11, 7 - i, 2, 30));
      backups.push({ name: `b${i}`, createdAt: d.toISOString(), verified: true });
    }
    const { keep, weekly } = planRetention(backups, 7, 4, 'Europe/London');
    // 7 newest days...
    for (let i = 0; i < 7; i++) expect(keep.has(`b${i}`)).toBe(true);
    // ...plus the newest of each of the 4 most recent weeks (Mon 7 Dec is a new week).
    expect(weekly.size).toBe(4);
    expect([...weekly]).toEqual(['b0', 'b1', 'b8', 'b15']);
    expect(keep.size).toBe(9);
    expect(keep.has('b39')).toBe(false);
    // Unverified ones are never kept by the rules; the newest verified one always is.
    const plan2 = planRetention([{ name: 'bad', createdAt: '2026-12-08T02:00:00Z', verified: false }, ...backups.slice(0, 1)], 0, 0, 'Europe/London');
    expect([...plan2.keep]).toEqual(['b0']);
  });

  it('"Back up now" keeps the earlier backup from the same day', () => {
    const nightly = { name: 'night', createdAt: '2026-12-12T02:30:00Z', verified: true, kind: 'nightly' as const };
    const morning = { name: 'manual-1', createdAt: '2026-12-12T10:00:00Z', verified: true, kind: 'manual' as const };
    const later = { name: 'manual-2', createdAt: '2026-12-12T16:01:00Z', verified: true, kind: 'manual' as const };
    expect([...planRetention([nightly, morning], 7, 4, 'Europe/London').keep].sort()).toEqual(['manual-1', 'night']);
    // Pressed again later: the first and the newest of the day stay.
    const plan = planRetention([later, morning, nightly], 7, 4, 'Europe/London');
    expect(plan.keep.has('night')).toBe(true);
    expect(plan.keep.has('manual-2')).toBe(true);
    // Twice by hand on a day with no nightly backup: both stay.
    expect([...planRetention([later, morning], 7, 4, 'Europe/London').keep].sort()).toEqual(['manual-1', 'manual-2']);
  });

  it('prunes old backups from disk by the rules, leaving other files alone', async () => {
    const { app, api } = await household();
    const ctl = backupControl(app);
    await api('PUT', '/api/admin/backups/settings', { keepNightly: 1, keepWeekly: 1, parentPin: TEST_PIN });
    await ctl.run('manual');
    // Pretend the first backup was made a fortnight ago.
    const [first] = await scanBackups(ctl.dir);
    const mf = path.join(ctl.dir, first!.name, 'manifest.json');
    const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
    m.createdAt = new Date(Date.now() - 14 * 86_400_000).toISOString();
    fs.writeFileSync(mf, JSON.stringify(m));
    fs.writeFileSync(path.join(ctl.dir, 'my-notes.txt'), 'not a backup');
    await new Promise((r) => setTimeout(r, 1100));
    await ctl.run('manual');
    const left = await scanBackups(ctl.dir);
    expect(left).toHaveLength(1);
    expect(left[0]!.name).not.toBe(first!.name);
    expect(fs.existsSync(path.join(ctl.dir, 'my-notes.txt'))).toBe(true);
  });

  it('a household restored from a backup does not report that backup as interrupted', async () => {
    const { app, cookie } = await household();
    const ctl = backupControl(app);
    await ctl.run('manual');
    await ctl.run('manual');
    const [newest] = await scanBackups(ctl.dir);
    const folder = path.join(ctl.dir, newest!.name);
    const copy = new Database(path.join(folder, 'homewick.db'), { readonly: true });
    const states = (copy.prepare('SELECT state FROM backup_runs').all() as { state: string }[]).map((r) => r.state);
    copy.close();
    expect(states).toEqual(['verified']); // the earlier run is kept; the one being copied is not logged as running
    // Restore it into a fresh data folder, as docs/BACKUP.md says, and open the Backups page there.
    const restoredDir = tmp();
    fs.copyFileSync(path.join(folder, 'homewick.db'), path.join(restoredDir, 'homewick.db'));
    const restored = await buildApp({ dataDir: restoredDir, dbFile: path.join(restoredDir, 'homewick.db'), disableJobs: true, webDist: path.join(restoredDir, 'no-web') });
    apps.push(restored);
    const admin = (restored.db.prepare(`SELECT id FROM members WHERE role = 'admin'`).get() as { id: string }).id;
    // The same browser (its trusted-device cookie is in the restored database) signs in again.
    const login = await restored.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOnly(cookie) }, payload: { memberId: admin, pin: TEST_PIN } });
    const o = (await restored.inject({ method: 'GET', url: '/api/admin/backups', headers: { cookie: cookieOf(login, deviceOnly(cookie)) } })).json() as BackupOverview;
    expect(o.healthMessage).not.toContain('stopped before');
    expect(o.lastAttempt?.state).not.toBe('failed');
  });

  it('the restoration test restores into a temporary folder, runs migrations and records the result', async () => {
    const { app, api } = await household();
    const ctl = backupControl(app);
    // Its own temporary folder (not the machine's shared one, and without changing TMPDIR for anything else),
    // so tests running at the same time can't confuse the leftovers check.
    const tmpRoot = tmp();
    ctl.tempRoot = tmpRoot;
    const stale = fs.mkdtempSync(path.join(tmpRoot, 'hearth-restore-test-'));
    fs.writeFileSync(path.join(stale, 'homewick.db'), 'left over by a test that was cut short');
    const longAgo = new Date(Date.now() - 2 * 3_600_000);
    fs.utimesSync(stale, longAgo, longAgo);
    expect(await ctl.restoreTest()).toBeNull(); // nothing to test yet
    await ctl.run('manual');
    const test = await ctl.restoreTest();
    expect(test?.state).toBe('passed');
    expect(test?.message).toContain('integrity check');
    const o = (await api<BackupOverview>('GET', '/api/admin/backups')).body;
    expect(o.lastPassedRestoreTest?.id).toBe(test!.id);
    expect(o.health).toBe('ok');
    // Nothing is left behind in the temporary folder, and an old leftover from an interrupted test is cleared.
    expect(fs.readdirSync(tmpRoot)).toEqual([]);

    // A damaged backup fails its restoration test.
    const [b] = await scanBackups(ctl.dir);
    fs.writeFileSync(path.join(ctl.dir, b!.name, 'photos', 'album1', 'p1.original.jpg'), 'oops');
    const bad = await ctl.restoreTest();
    expect(bad?.state).toBe('failed');
    const o2 = (await api<BackupOverview>('GET', '/api/admin/backups')).body;
    expect(o2.health).toBe('warning');
    expect(o2.healthMessage).toContain('restoration test failed');
    expect(fs.readdirSync(tmpRoot)).toEqual([]);
  });

  it('the nightly tick backs up once after the set time, then tests a restore weekly', async () => {
    const { app } = await household();
    const ctl = backupControl(app);
    const day = (hhmm: string) => new Date(`2026-12-07T${hhmm}:00Z`); // GMT in December
    await ctl.tick(day('01:00'));
    expect(await scanBackups(ctl.dir)).toHaveLength(0);
    await ctl.tick(day('02:40'));
    // started_at is real time, so the "already done today" check uses today's real date; force today's date path:
    const runs = app.db.prepare('SELECT * FROM backup_runs').all() as { kind: string; state: string }[];
    expect(runs.some((r) => r.kind === 'nightly' && r.state === 'verified')).toBe(true);
    const tests = app.db.prepare('SELECT * FROM backup_restore_tests').all() as { state: string }[];
    expect(tests.map((t) => t.state)).toEqual(['passed']);
  });

  it('a nightly backup runs only once a day', async () => {
    const { app } = await household();
    const ctl = backupControl(app);
    const now = new Date();
    await app.inject({ method: 'GET', url: '/api/health' });
    app.db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?)').run('settings', JSON.stringify({ time: '00:00' }));
    await ctl.tick(now);
    await ctl.tick(now);
    const runs = app.db.prepare(`SELECT * FROM backup_runs WHERE kind = 'nightly'`).all();
    expect(runs).toHaveLength(1);
  });

  it('a nightly backup missed late in the day is still made after midnight, and the next night has its own', async () => {
    const { app } = await household();
    const ctl = backupControl(app);
    app.db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?)').run('settings', JSON.stringify({ time: '23:59' }));
    vi.useFakeTimers({ toFake: ['Date'] });
    const nightlyAfterTick = async (iso: string) => {
      vi.setSystemTime(new Date(iso));
      await ctl.tick(new Date());
      return (app.db.prepare(`SELECT COUNT(*) AS n FROM backup_runs WHERE kind = 'nightly'`).get() as { n: number }).n;
    };
    expect(await nightlyAfterTick('2026-12-07T23:50:00Z')).toBe(0); // not yet, and the night before is long past
    expect(await nightlyAfterTick('2026-12-08T00:00:00Z')).toBe(1);
    expect(await nightlyAfterTick('2026-12-08T00:10:00Z')).toBe(1);
    expect(await nightlyAfterTick('2026-12-08T23:59:00Z')).toBe(2);
    expect(await nightlyAfterTick('2026-12-09T00:09:00Z')).toBe(2);
  });

  it('knows which night is due', () => {
    const at = (iso: string, time: string) => dueNight(time, 'Europe/London', new Date(iso));
    expect(at('2026-12-07T02:30:00Z', '02:30')).toBe('2026-12-07');
    expect(at('2026-12-07T01:00:00Z', '02:30')).toBeNull();
    expect(at('2026-12-07T11:59:00Z', '23:59')).toBe('2026-12-06');
    expect(at('2026-12-07T12:00:00Z', '23:59')).toBeNull();
    // Household time: 00:10 in summer is 23:10 the day before in UTC.
    expect(at('2026-06-07T23:10:00Z', '23:00')).toBe('2026-06-07');
  });

  it('lists only folders with the names Homewick gives backups, and leaves the others alone', async () => {
    const { app, api } = await household();
    const ctl = backupControl(app);
    await ctl.run('manual');
    const [b] = await scanBackups(ctl.dir);
    const copyAs = (name: string) => fs.cpSync(path.join(ctl.dir, b!.name), path.join(ctl.dir, name), { recursive: true });
    const others = [`${b!.name};echo hello`, `${b!.name} (copy)`, 'homewick-backup-$(date)', 'hearth-backup-mine'];
    for (const name of [...others, `${b!.name}-2`, 'hearth-backup-2020-01-01-000000']) copyAs(name);
    const listed = [b!.name, `${b!.name}-2`, 'hearth-backup-2020-01-01-000000'].sort();
    expect((await scanBackups(ctl.dir)).map((x) => x.name).sort()).toEqual(listed);
    const o = (await api<BackupOverview>('GET', '/api/admin/backups')).body;
    expect(o.kept.map((k) => k.name).sort()).toEqual(listed);
    await ctl.prune();
    for (const name of others) expect(fs.existsSync(path.join(ctl.dir, name)), name).toBe(true);
  });

  it('reads only ordinary files of a sensible size from a backup folder', async () => {
    const { app } = await household();
    const ctl = backupControl(app);
    await ctl.run('manual');
    const [b] = await scanBackups(ctl.dir);
    const made = (n: number, file: string, replace: (file: string) => void) => {
      const name = `homewick-backup-2020-01-0${n}-000000`;
      fs.cpSync(path.join(ctl.dir, b!.name), path.join(ctl.dir, name), { recursive: true });
      replace(path.join(ctl.dir, name, file));
      return name;
    };
    const linked = (file: string) => {
      const aside = path.join(tmp(), path.basename(file));
      fs.renameSync(file, aside);
      fs.symlinkSync(aside, file);
    };
    const verifiedLink = made(1, 'verified.json', linked);
    const verifiedHuge = made(2, 'verified.json', (file) => fs.appendFileSync(file, ' '.repeat(70_000)));
    made(3, 'manifest.json', linked);
    if (process.platform !== 'win32') {
      made(4, 'protected.json', (file) => expect(spawnSync('mkfifo', [file]).status).toBe(0));
    }

    const listed = await scanBackups(ctl.dir);
    expect(listed.map((x) => x.name).sort()).toEqual([b!.name, verifiedLink, verifiedHuge].sort());
    expect(listed.filter((x) => x.verifiedAt).map((x) => x.name)).toEqual([b!.name]);

    // The same when a backup is checked through: only an ordinary file is opened as the database.
    if (process.platform !== 'win32') {
      const database = path.join(ctl.dir, b!.name, 'homewick.db');
      fs.rmSync(database);
      expect(spawnSync('mkfifo', [database]).status).toBe(0);
      expect((await verifyBackup(path.join(ctl.dir, b!.name))).problems.join(' ')).toContain('not an ordinary file');
    }
  });

  it('leaves out a folder whose dates can’t be read, and carries on listing and tidying the rest', async () => {
    const { app, api } = await household();
    const ctl = backupControl(app);
    await ctl.run('manual');
    const [b] = await scanBackups(ctl.dir);
    const edit = (file: string, change: object) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...change }));
    const odd: [name: string, file: string, change: object][] = [
      ['homewick-backup-2020-01-01-000000', 'manifest.json', { createdAt: 'x' }],
      ['homewick-backup-2020-01-02-000000', 'manifest.json', { createdAt: '' }],
      ['homewick-backup-2020-01-03-000000', 'manifest.json', { label: { not: 'words' } }],
    ];
    for (const [name, file, change] of odd) {
      fs.cpSync(path.join(ctl.dir, b!.name), path.join(ctl.dir, name), { recursive: true });
      edit(path.join(ctl.dir, name, file), change);
    }
    // A date of checking that can't be read: listed, but not counted as checked.
    const unchecked = 'homewick-backup-2020-01-04-000000';
    fs.cpSync(path.join(ctl.dir, b!.name), path.join(ctl.dir, unchecked), { recursive: true });
    edit(path.join(ctl.dir, unchecked, 'verified.json'), { verifiedAt: 'x' });

    const listed = await scanBackups(ctl.dir);
    expect(listed.map((x) => x.name).sort()).toEqual([unchecked, b!.name].sort());
    expect(listed.find((x) => x.name === unchecked)!.verifiedAt).toBeNull();
    const res = await api<BackupOverview>('GET', '/api/admin/backups');
    expect(res.status).toBe(200);
    expect(res.body.lastVerified!.name).toBe(b!.name);
    await ctl.prune();
    for (const [name] of odd) expect(fs.existsSync(path.join(ctl.dir, name)), name).toBe(true);
  });

  it('switched off: no nightly backups, and the overview says other backups cannot be checked', async () => {
    const { app, api } = await household();
    const res = await api<BackupOverview>('PUT', '/api/admin/backups/settings', { enabled: false, parentPin: TEST_PIN });
    expect(res.status).toBe(200);
    expect(res.body.health).toBe('off');
    expect(res.body.healthMessage).toContain("can't check backups made another way");
    await backupControl(app).tick(new Date());
    expect(app.db.prepare('SELECT * FROM backup_runs').all()).toHaveLength(0);
    expect((await api('PUT', '/api/admin/backups/settings', { keepNightly: 0 })).status).toBe(400);
    expect((await api('PUT', '/api/admin/backups/settings', { time: '25:00' })).status).toBe(400);
  });

  it('backup routes are admin-only', async () => {
    const { app, api, cookie: adminCookie } = await household();
    const adult = await api<{ id: string }>('POST', '/api/members', { parentPin: TEST_PIN, name: 'Sam', role: 'adult', pin: TEST_PIN });
    const child = await api<{ id: string }>('POST', '/api/members', { parentPin: TEST_PIN, name: 'Kid', role: 'child' });
    for (const [m, pin] of [[adult.body, TEST_PIN], [child.body, undefined]] as const) {
      const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOnly(adminCookie) }, payload: { memberId: m.id, ...(pin ? { pin } : {}) } });
      expect(login.statusCode).toBe(200);
      const cookie = cookieOf(login, deviceOnly(adminCookie));
      for (const [method, url] of [
        ['GET', '/api/admin/backups'],
        ['POST', '/api/admin/backups/run'],
        ['POST', '/api/admin/backups/restore-test'],
        ['PUT', '/api/admin/backups/settings'],
      ] as const) {
        const res = await app.inject({ method, url, headers: { cookie }, payload: method === 'PUT' ? { enabled: false } : undefined });
        expect(res.statusCode).toBe(403);
      }
    }
    const display = await pairDisplayOn(app, adminCookie, 'Hall');
    expect((await app.inject({ method: 'GET', url: '/api/admin/backups', headers: { cookie: display } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/admin/backups/run', headers: { cookie: display } })).statusCode).toBe(403);
    const anon = await app.inject({ method: 'GET', url: '/api/admin/backups' });
    expect(anon.statusCode).toBe(401);
  });
});

describe('what goes into a backup, and what stays', () => {
  it('has the files of photos added while the database was being copied', async () => {
    const { app, dataDir } = await household();
    const copyDb = app.db.backup.bind(app.db);
    vi.spyOn(app.db, 'backup').mockImplementation(async (to: string) => {
      const done = await copyDb(to);
      fs.writeFileSync(path.join(dataDir, 'photos', 'album1', 'p2.original.jpg'), Buffer.alloc(100, 2));
      return done;
    });
    const ctl = backupControl(app);
    expect((await ctl.run('manual')).state).toBe('verified');
    const [b] = await scanBackups(ctl.dir);
    expect(b!.manifest.files.map((f) => f.path)).toContain('photos/album1/p2.original.jpg');
    expect(fs.existsSync(path.join(ctl.dir, b!.name, 'photos', 'album1', 'p2.original.jpg'))).toBe(true);
  });

  it('leaves where people are now out of the copy', async () => {
    const { app } = await household();
    const { id } = app.db.prepare('SELECT id FROM members').get() as { id: string };
    app.db.prepare('INSERT INTO location_last (member_id, latitude, longitude, place_id, recorded_at, received_at) VALUES (?, 51.234567, -2.345678, NULL, ?, ?)').run(id, '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z');
    const ctl = backupControl(app);
    expect((await ctl.run('manual')).state).toBe('verified');
    const [b] = await scanBackups(ctl.dir);
    const copy = new Database(path.join(ctl.dir, b!.name, 'homewick.db'), { readonly: true });
    expect((copy.prepare('SELECT COUNT(*) AS n FROM location_last').get() as { n: number }).n).toBe(0);
    copy.close();
    expect((app.db.prepare('SELECT COUNT(*) AS n FROM location_last').get() as { n: number }).n).toBe(1);
  });

  it('leaves the held public places out of the copy: they are fetched again', async () => {
    const { app } = await household();
    app.db.prepare("INSERT INTO planner_places (id, provider, cell, body, fetched_at, expires_at) VALUES ('r:gctf:a:1', 'a', 'gctf', '{}', 'x', '2999-01-01T00:00:00Z')").run();
    app.db.prepare("INSERT INTO planner_regional (cell, etag) VALUES ('gctf', 'v1')").run();
    // A home's own OpenStreetMap places, a few megabytes of them, fetched a moment ago.
    const put = app.db.prepare("INSERT INTO planner_places (id, provider, cell, body, fetched_at, expires_at) VALUES (?, 'osm-overpass', 'local', ?, 'x', '2999-01-01T00:00:00Z')");
    for (let i = 0; i < 500; i++) put.run(`osm-overpass:node/${i}`, 'x'.repeat(8000));
    app.db.prepare("INSERT OR IGNORE INTO discover_sources (id) VALUES ('osm-places')").run();
    app.db.prepare("UPDATE discover_sources SET last_attempt_at = 'x', last_success_at = 'x', next_run_at = 'y' WHERE id = 'osm-places'").run();
    const ctl = backupControl(app);
    expect((await ctl.run('manual')).state).toBe('verified');
    const [b] = await scanBackups(ctl.dir);
    const copy = new Database(path.join(ctl.dir, b!.name, 'homewick.db'), { readonly: true });
    for (const table of ['planner_places', 'planner_regional']) expect((copy.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
    // So the household's own source fetches again after a restore.
    expect(copy.prepare("SELECT last_attempt_at, last_success_at, next_run_at FROM discover_sources WHERE id = 'osm-places'").get()).toEqual({ last_attempt_at: null, last_success_at: null, next_run_at: null });
    // And the room the places took is given back.
    const bytes = (db: Database.Database) => (db.pragma('page_count', { simple: true }) as number) * (db.pragma('page_size', { simple: true }) as number);
    expect(bytes(app.db) - bytes(copy)).toBeGreaterThan(3_000_000);
    copy.close();
    expect((app.db.prepare('SELECT COUNT(*) AS n FROM planner_places').get() as { n: number }).n).toBe(501);
    expect(app.db.prepare("SELECT last_success_at FROM discover_sources WHERE id = 'osm-places'").get()).toEqual({ last_success_at: 'x' });
  });

  it('keeps the backup just made, whatever dates the other folders give', async () => {
    const { app } = await household();
    const ctl = backupControl(app);
    await ctl.run('manual');
    const [first] = await scanBackups(ctl.dir);
    for (let i = 0; i < 11; i++) {
      const createdAt = new Date(Date.UTC(2040, 0, 2 + i * 8, 2)).toISOString();
      const to = path.join(ctl.dir, `homewick-backup-${createdAt.slice(0, 10)}-020000`);
      fs.cpSync(path.join(ctl.dir, first!.name), to, { recursive: true });
      const manifest = JSON.parse(fs.readFileSync(path.join(to, 'manifest.json'), 'utf8')) as object;
      fs.writeFileSync(path.join(to, 'manifest.json'), JSON.stringify({ ...manifest, createdAt }));
    }
    const run = await ctl.run('manual');
    expect(run.state).toBe('verified');
    expect((await scanBackups(ctl.dir)).map((b) => b.name)).toContain(run.name);
  });

  it('runs one restoration test at a time, however many are asked for at once', async () => {
    const { app } = await household();
    const ctl = backupControl(app);
    await ctl.run('manual');
    const asked = await Promise.allSettled([ctl.restoreTest(), ctl.restoreTest(), ctl.restoreTest()]);
    expect(asked.map((a) => a.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    expect((app.db.prepare('SELECT COUNT(*) AS n FROM backup_restore_tests').get() as { n: number }).n).toBe(1);
  });
});
