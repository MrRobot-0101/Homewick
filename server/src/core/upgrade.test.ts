/**
 * Updating by pulling a new image (core/upgrade.ts): as the server starts, before any migration, it backs up
 * a household an older version last ran on, refuses to migrate if that backup fails, and refuses data a newer
 * version has updated. Uses real data folders (the SQLite backup API needs a file database).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import type { BackupOverview, UpdateNotice } from '@homewick/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { cookieFrom, createTestApp, TEST_PIN } from '../test/helpers.js';
import { appVersion, backupMigrations, planRetention, scanBackups, verifyBackup } from './backup.js';
import { loadConfig } from './config.js';
import { openDb, runMigrations } from './db.js';
import type { Migration } from './types.js';
import {
  compareVersions,
  planStartup,
  prepareStartup,
  readVersionRecord,
  recordStartup,
  releaseNotesUrl,
  shortVersion,
  UpgradeRefused,
  updateNotice,
  VERSION_KEY,
  type VersionRecord,
} from './upgrade.js';

const dirs: string[] = [];
const apps: FastifyInstance[] = [];
const CURRENT = appVersion();
const SHORT = shortVersion(CURRENT);
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-up-'));
  dirs.push(dir);
  return dir;
}

/** A database file on its own, without the app: for checking the steps one at a time. */
const fileDb = (dataDir: string) => openDb(loadConfig({ dataDir, dbFile: path.join(dataDir, 'homewick.db') }));

const cookieOf = (res: { cookies: { name: string; value: string }[] }) => cookieFrom(res);

async function open(dataDir: string, extra: { allowDowngrade?: boolean } = {}): Promise<FastifyInstance> {
  const app = await buildApp({ dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web'), ...extra });
  apps.push(app);
  return app;
}

async function close(app: FastifyInstance): Promise<void> {
  apps.splice(apps.indexOf(app), 1);
  await app.close();
}

/** A household with an admin and a pet, then stopped. */
async function household(): Promise<{ dataDir: string; cookie: string; adminId: string }> {
  const dataDir = tmp();
  const app = await open(dataDir);
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { householdName: 'Update Family', member: { name: 'Alex', pin: TEST_PIN }, locationName: 'Bristol', latitude: 51.45, longitude: -2.58, timezone: 'Europe/London' },
  });
  expect(setup.statusCode).toBe(200);
  const cookie = cookieOf(setup);
  const pet = await app.inject({ method: 'POST', url: '/api/pets', headers: { cookie }, payload: { name: 'Biscuit', species: 'dog' } });
  expect(pet.statusCode).toBeLessThan(300);
  await close(app);
  return { dataDir, cookie, adminId: (setup.json() as { member: { id: string } }).member.id };
}

/** Pretend the household was last run by `version` (null: by 0.4 or earlier, which recorded nothing). */
function lastRunBy(dataDir: string, version: string | null, backup: string | null = null): void {
  const db = new Database(path.join(dataDir, 'homewick.db'));
  if (version === null) db.prepare('DELETE FROM backup_settings WHERE key = ?').run(VERSION_KEY);
  else {
    const record: VersionRecord = { version, previous: null, updatedAt: new Date().toISOString(), backup, seenBy: [] };
    db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(VERSION_KEY, JSON.stringify(record));
  }
  db.close();
}

function stored(dataDir: string): { record: VersionRecord | null; migrations: number; runs: { kind: string; state: string; name: string; message: string }[] } {
  const db = new Database(path.join(dataDir, 'homewick.db'), { readonly: true });
  try {
    return {
      record: readVersionRecord(db),
      migrations: (db.prepare('SELECT COUNT(*) AS n FROM _migrations').get() as { n: number }).n,
      runs: db.prepare('SELECT kind, state, name, message FROM backup_runs ORDER BY started_at').all() as { kind: string; state: string; name: string; message: string }[],
    };
  } finally {
    db.close();
  }
}

const backupsOf = (dataDir: string) => scanBackups(path.join(dataDir, 'backups'));

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close().catch(() => undefined);
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.BACKUP_DIR;
});

describe('versions', () => {
  it('compares dotted versions as numbers and shortens 0.N.0 to 0.N', () => {
    expect(compareVersions('0.4.0', '0.5.0')).toBeLessThan(0);
    expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0);
    expect(compareVersions('0.5', '0.5.0')).toBe(0);
    expect(compareVersions('unknown', '0.5.0')).toBeNull();
    expect(shortVersion('0.5.0')).toBe('0.5');
    expect(shortVersion('1.2.3')).toBe('1.2.3');
    expect(CURRENT).toMatch(/^\d+\.\d+\.\d+(-(alpha|beta|rc)\.\d+)?$/);
  });

  it('puts a pre-release before the release it leads up to, and orders alpha < beta < rc by number', () => {
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0-rc.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-alpha.9', '1.0.0-beta.1')).toBeLessThan(0);
    expect(compareVersions('1.0.0-beta.9', '1.0.0-rc.1')).toBeLessThan(0);
    expect(compareVersions('1.0.0-rc.10', '1.0.0-rc.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-rc.1', '1.0.0-rc.1')).toBe(0);
    // Newer than every earlier release, older than every later one.
    expect(compareVersions('1.0.0-alpha.1', '0.9.8')).toBeGreaterThan(0);
    expect(compareVersions('0.9.9-rc.1', '0.9.8')).toBeGreaterThan(0);
    expect(compareVersions('0.9.9-rc.1', '0.9.9')).toBeLessThan(0);
    expect(compareVersions('1.0.0-rc.1', '1.0.1')).toBeLessThan(0);
    // Not a version Homewick publishes: unknown, as before.
    expect(compareVersions('1.0.0-dev.1', '1.0.0')).toBeNull();
    expect(compareVersions('1.0.0-rc', '1.0.0')).toBeNull();
    expect(shortVersion('1.0.0-rc.1')).toBe('1.0.0-rc.1');
  });
});

describe('starting on a household', () => {
  it('first run: no backup, and the version is recorded with no notice', async () => {
    const { dataDir, cookie } = await household();
    expect(await backupsOf(dataDir)).toEqual([]);
    const s = stored(dataDir);
    expect(s.record).toMatchObject({ version: CURRENT, previous: null, backup: null });
    expect(s.runs).toEqual([]);

    const app = await open(dataDir);
    const res = await app.inject({ method: 'GET', url: '/api/admin/update-notice', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ notice: null });
  });

  it('the same version again: no backup, and the record is left as it was', async () => {
    const { dataDir } = await household();
    const before = stored(dataDir).record;
    await close(await open(dataDir));
    await close(await open(dataDir));
    expect(await backupsOf(dataDir)).toEqual([]);
    expect(stored(dataDir).record).toEqual(before);
  });

  it('an older version last ran: a verified, labelled backup is made before migrating, and admins are told once', async () => {
    const { dataDir, cookie, adminId } = await household();
    lastRunBy(dataDir, '0.3.0');
    const app = await open(dataDir);

    const backups = await backupsOf(dataDir);
    expect(backups).toHaveLength(1);
    const b = backups[0]!;
    expect(b.manifest.kind).toBe('pre-upgrade');
    expect(b.manifest.label).toBe(`Before updating to ${SHORT}`);
    expect(b.verifiedAt).not.toBeNull();
    expect((await verifyBackup(path.join(dataDir, 'backups', b.name))).ok).toBe(true);
    expect(b.manifest.tables.pets).toBe(1);
    // The copy is the household as the older version left it.
    const copy = new Database(path.join(dataDir, 'backups', b.name, 'homewick.db'), { readonly: true });
    expect(readVersionRecord(copy)?.version).toBe('0.3.0');
    copy.close();

    const s = stored(dataDir);
    expect(s.record).toMatchObject({ version: CURRENT, previous: '0.3.0', backup: b.name, seenBy: [] });
    expect(s.runs).toEqual([expect.objectContaining({ kind: 'pre-upgrade', state: 'verified', name: b.name })]);
    expect(s.runs[0]!.message).toContain(`Before updating to ${SHORT}`);

    // Settings → Backups lists it with its label.
    const overview = (await app.inject({ method: 'GET', url: '/api/admin/backups', headers: { cookie } })).json() as BackupOverview;
    expect(overview.kept).toEqual([expect.objectContaining({ name: b.name, kind: 'pre-upgrade', state: 'verified', label: `Before updating to ${SHORT}` })]);

    // Today: "Updated to …", saying a backup was made, until this admin closes it.
    const notice = (await app.inject({ method: 'GET', url: '/api/admin/update-notice', headers: { cookie } })).json() as { notice: UpdateNotice | null };
    expect(notice.notice).toMatchObject({ version: SHORT, from: '0.3', backupName: b.name });
    expect(notice.notice!.notesUrl).toContain(`/v${SHORT}/CHANGELOG.md#${SHORT.replace(/\./g, '')}`);
    const closed = await app.inject({ method: 'POST', url: '/api/admin/update-notice/dismiss', headers: { cookie }, payload: {} });
    expect(closed.json()).toEqual({ notice: null });
    expect(stored(dataDir).record!.seenBy).toEqual([adminId]);
    expect((await app.inject({ method: 'GET', url: '/api/admin/update-notice', headers: { cookie } })).json()).toEqual({ notice: null });

    // Starting the same version again makes no second backup.
    await close(app);
    await close(await open(dataDir));
    expect(await backupsOf(dataDir)).toHaveLength(1);
  });

  it('only admins can see or close the notice', async () => {
    const t = await createTestApp();
    try {
      const { cookie } = await t.addMember({ name: 'Sam', role: 'adult' });
      for (const [method, url] of [['GET', '/api/admin/update-notice'], ['POST', '/api/admin/update-notice/dismiss']] as const) {
        expect((await t.app.inject({ method, url, headers: { cookie }, payload: method === 'POST' ? {} : undefined })).statusCode).toBe(403);
        expect((await t.app.inject({ method, url, payload: method === 'POST' ? {} : undefined })).statusCode).toBe(401);
      }
    } finally {
      await t.close();
    }
  });

  it('a household from before versions were recorded: backs up only when there are database updates to apply', async () => {
    const dataDir = tmp();
    const backupDir = path.join(dataDir, 'backups');
    const base: Migration[] = [...backupMigrations, { id: 't-001', sql: `CREATE TABLE t_things (id TEXT PRIMARY KEY, name TEXT); INSERT INTO t_things VALUES ('a', 'Kettle');` }];
    const later: Migration[] = [...base, { id: 't-002', sql: 'ALTER TABLE t_things ADD COLUMN colour TEXT;' }];
    // The backup tables a real 0.4 database has, with no version recorded.
    const db = fileDb(dataDir);
    runMigrations(db, base);

    // No database updates to apply: nothing to back up.
    let prepared = await prepareStartup({ db, dataDir, backupDir, migrations: base, log: quiet });
    expect(prepared.plan).toMatchObject({ kind: 'upgrade', backup: false, pending: [] });
    expect(prepared.backup).toBeNull();

    // A database update to apply: the backup is made BEFORE it, so the copy does not have it.
    prepared = await prepareStartup({ db, dataDir, backupDir, migrations: later, log: quiet });
    expect(prepared.plan).toMatchObject({ kind: 'upgrade', backup: true, pending: ['t-002'] });
    const name = prepared.backup!.manifest.name;
    expect(prepared.backup!.manifest.migrations).not.toContain('t-002');
    expect(prepared.backup!.manifest.label).toBe(`Before updating to ${SHORT}`);
    runMigrations(db, later);
    recordStartup(db, prepared);
    expect(readVersionRecord(db)).toMatchObject({ version: CURRENT, previous: 'unknown', backup: name });
    expect(updateNotice(readVersionRecord(db), 'someone')).toMatchObject({ version: SHORT, from: null, backupName: name });
    const copy = new Database(path.join(backupDir, name, 'homewick.db'), { readonly: true });
    expect((copy.prepare('PRAGMA table_info(t_things)').all() as { name: string }[]).map((c) => c.name)).toEqual(['id', 'name']);
    copy.close();
    db.close();
  });

  it('a failed backup: nothing is migrated and the server refuses to start', async () => {
    const dataDir = tmp();
    const db = fileDb(dataDir);
    const base: Migration[] = [...backupMigrations, { id: 't-001', sql: 'CREATE TABLE t_things (id TEXT PRIMARY KEY)' }];
    runMigrations(db, base);
    db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?)').run(VERSION_KEY, JSON.stringify({ version: '0.3.0', previous: null, updatedAt: '', backup: null, seenBy: [] }));
    // The backup folder cannot be made: a file is in its way.
    const blocked = path.join(dataDir, 'not-a-folder');
    fs.writeFileSync(blocked, 'x');
    const migrations = [...base, { id: 't-002', sql: 'CREATE TABLE t_new (id TEXT)' }];
    await expect(prepareStartup({ db, dataDir, backupDir: blocked, migrations, log: quiet })).rejects.toThrow(UpgradeRefused);
    await expect(prepareStartup({ db, dataDir, backupDir: blocked, migrations, log: quiet })).rejects.toThrow(/could not make the backup it takes before updating this household's data from 0\.3/);
    expect(db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 't_new'`).get()).toBeUndefined();
    expect(readVersionRecord(db)?.version).toBe('0.3.0');
    db.close();
  });

  it('a failed backup through buildApp: the household is left exactly as it was', async () => {
    const { dataDir } = await household();
    lastRunBy(dataDir, '0.3.0');
    const before = stored(dataDir);
    const blocked = path.join(tmp(), 'not-a-folder');
    fs.writeFileSync(blocked, 'x');
    process.env.BACKUP_DIR = blocked;
    await expect(open(dataDir)).rejects.toThrow(UpgradeRefused);
    expect(stored(dataDir)).toEqual(before);
  });

  it('a failed backup exits the server with a non-zero code and says why', () => {
    const dataDir = tmp();
    const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const tsx = [path.join(serverDir, 'node_modules', '.bin', 'tsx'), path.join(serverDir, '..', 'node_modules', '.bin', 'tsx')].find((p) => fs.existsSync(p))!;
    // A household that an older version last ran on.
    const db = fileDb(dataDir);
    runMigrations(db, backupMigrations);
    db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?)').run(VERSION_KEY, JSON.stringify({ version: '0.3.0', previous: null, updatedAt: '', backup: null, seenBy: [] }));
    db.close();
    const blocked = path.join(dataDir, 'not-a-folder');
    fs.writeFileSync(blocked, 'x');
    const env: NodeJS.ProcessEnv = { ...process.env, DATA_DIR: dataDir, BACKUP_DIR: blocked, HEARTH_DISABLE_JOBS: '1', PORT: '0', HOST: '127.0.0.1', WEB_DIST: path.join(dataDir, 'no-web') };
    delete env.VITEST;
    delete env.NODE_ENV;
    delete env.HEARTH_DEMO;
    const res = spawnSync(tsx, ['src/index.ts'], { cwd: serverDir, env, encoding: 'utf8', timeout: 60_000 });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('has not started: it could not make the backup');
    const after = new Database(path.join(dataDir, 'homewick.db'), { readonly: true });
    expect((after.prepare('SELECT COUNT(*) AS n FROM _migrations').get() as { n: number }).n).toBe(backupMigrations.length);
    after.close();
  }, 70_000);

  it('a newer version last ran: refuses to start, names the backup to restore, and changes nothing', async () => {
    const { dataDir } = await household();
    lastRunBy(dataDir, '9.9.0', 'hearth-backup-2026-12-07-101500');
    const before = stored(dataDir);
    const err = await open(dataDir).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpgradeRefused);
    expect((err as Error).message).toContain(`Homewick ${SHORT} has not started: this household's data was last used by Homewick 9.9, which is newer`);
    expect((err as Error).message).toContain('hearth-backup-2026-12-07-101500');
    expect((err as Error).message).toContain('HOMEWICK_TAG');
    expect(stored(dataDir)).toEqual(before);
    expect(await backupsOf(dataDir)).toEqual([]);
  });

  it('a newer version last ran, with HEARTH_ALLOW_DOWNGRADE: starts, and keeps the newer version on record', async () => {
    const { dataDir } = await household();
    lastRunBy(dataDir, '9.9.0');
    const app = await open(dataDir, { allowDowngrade: true });
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    expect(stored(dataDir).record?.version).toBe('9.9.0');
    expect(await backupsOf(dataDir)).toEqual([]);
  });

  it('plans: a new database, the same, an older and a newer version', () => {
    const dataDir = tmp();
    const db = fileDb(dataDir);
    const m: Migration[] = [{ id: 'backup-001-init', sql: 'CREATE TABLE backup_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)' }];
    expect(planStartup(db, m, '0.5.0')).toMatchObject({ kind: 'first-run', backup: false });
    runMigrations(db, m);
    expect(planStartup(db, m, '0.5.0')).toMatchObject({ kind: 'upgrade', backup: false });
    const set = (v: string) =>
      db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(VERSION_KEY, JSON.stringify({ version: v }));
    set('0.5.0');
    expect(planStartup(db, m, '0.5.0')).toMatchObject({ kind: 'same', backup: false });
    set('0.4.0');
    expect(planStartup(db, m, '0.5.0')).toMatchObject({ kind: 'upgrade', backup: true });
    set('0.6.0');
    expect(planStartup(db, m, '0.5.0')).toMatchObject({ kind: 'downgrade', backup: false });
    db.close();
  });

  it('plans with pre-releases: they are versions like any other, with a backup before and a refusal after', () => {
    const dataDir = tmp();
    const db = fileDb(dataDir);
    const m: Migration[] = [{ id: 'backup-001-init', sql: 'CREATE TABLE backup_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)' }];
    runMigrations(db, m);
    const set = (v: string) =>
      db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(VERSION_KEY, JSON.stringify({ version: v }));
    // A pre-release starting on stable data is an update: backed up first, and recorded (not "unversioned").
    set('0.9.8');
    expect(planStartup(db, m, '1.0.0-beta.1')).toMatchObject({ kind: 'upgrade', backup: true });
    // The same pre-release again, and the next one.
    set('1.0.0-beta.1');
    expect(planStartup(db, m, '1.0.0-beta.1')).toMatchObject({ kind: 'same', backup: false });
    expect(planStartup(db, m, '1.0.0-beta.2')).toMatchObject({ kind: 'upgrade', backup: true });
    // Going back to stable (or to an earlier pre-release) on data a pre-release has used is refused, like any downgrade.
    expect(planStartup(db, m, '0.9.8')).toMatchObject({ kind: 'downgrade', backup: false });
    expect(planStartup(db, m, '1.0.0-alpha.2')).toMatchObject({ kind: 'downgrade', backup: false });
    // The stable release after a release candidate is an update.
    set('1.0.0-rc.2');
    expect(planStartup(db, m, '1.0.0')).toMatchObject({ kind: 'upgrade', backup: true });
    expect(planStartup(db, m, '1.0.0-rc.1')).toMatchObject({ kind: 'downgrade' });
    db.close();
  });
});

describe('retention', () => {
  it('keeps the newest backups made before an update, apart from the nightly and weekly copies', () => {
    const day = (d: number, h = 2) => `2026-12-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:30:00.000Z`;
    const backups = [
      ...Array.from({ length: 20 }, (_, i) => ({ name: `n${i + 1}`, createdAt: day(i + 1), verified: true, kind: 'nightly' as const })),
      { name: 'pre-a', createdAt: day(2, 10), verified: true, kind: 'pre-upgrade' as const },
      { name: 'pre-b', createdAt: day(9, 10), verified: true, kind: 'pre-upgrade' as const },
      { name: 'pre-c', createdAt: day(15, 10), verified: true, kind: 'pre-upgrade' as const },
    ];
    const { keep } = planRetention(backups, 7, 0, 'Europe/London');
    expect(keep.has('pre-c')).toBe(true);
    expect(keep.has('pre-b')).toBe(true);
    expect(keep.has('pre-a')).toBe(false);
    // A backup made before an update does not take the place of that day's nightly backup.
    expect(keep.has('n15')).toBe(true);
    expect([...keep].filter((n) => n.startsWith('n'))).toHaveLength(7);
  });
});

describe('release notes link', () => {
  it('goes to the changelog, in the demo too', () => {
    expect(releaseNotesUrl('0.6', {})).toBe('https://github.com/MrRobot-0101/Homewick/blob/v0.6/CHANGELOG.md#06');
    expect(releaseNotesUrl('0.6', { HEARTH_DEMO: '1' })).toBe('https://github.com/MrRobot-0101/Homewick/blob/v0.6/CHANGELOG.md#06');
  });
});
