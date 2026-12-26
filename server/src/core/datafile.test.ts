/**
 * The database file's rename, hearth.db → homewick.db (core/datafile.ts), the older backup names, and the
 * renamed environment variables (core/env.ts). Every test works on throwaway folders.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { loadConfig } from './config.js';
import { backupControl, scanBackups, verifyBackup, type Manifest } from './backup.js';
import { checkRestorable } from './restore.js';
import { DatabaseFileError, DB_FILE_NAME, DB_MIGRATION_RECORD, LEGACY_DB_FILE_NAME, prepareDatabaseFile } from './datafile.js';
import { envValue, legacyEnvUse } from './env.js';
import { TEST_PIN } from '../test/helpers.js';

const dirs: string[] = [];
const apps: FastifyInstance[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-datafile-'));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close().catch(() => undefined);
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const quiet = { info: () => undefined, warn: () => undefined };
const opts = { log: quiet, appVersion: '0.9.0' };
const legacyOf = (d: string) => path.join(d, LEGACY_DB_FILE_NAME);
const targetOf = (d: string) => path.join(d, DB_FILE_NAME);

async function start(dataDir: string, dbFile?: string): Promise<FastifyInstance> {
  const app = await buildApp({ dataDir, ...(dbFile ? { dbFile } : {}), disableJobs: true, webDist: path.join(dataDir, 'no-web') });
  apps.push(app);
  return app;
}

async function stop(app: FastifyInstance): Promise<void> {
  await app.close();
  apps.splice(apps.indexOf(app), 1);
}

/** A household as a version from before the rename left it: everything in hearth.db, plus a photo. */
async function legacyHousehold(): Promise<string> {
  const dataDir = tmp();
  const app = await start(dataDir, legacyOf(dataDir));
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { householdName: 'Old Name Family', member: { name: 'Robin', pin: TEST_PIN }, locationName: 'York', latitude: 53.96, longitude: -1.08, timezone: 'Europe/London' },
  });
  expect(setup.statusCode).toBe(200);
  fs.mkdirSync(path.join(dataDir, 'photos', 'album'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'photos', 'album', 'pier.jpg'), Buffer.alloc(3000, 7));
  await stop(app);
  expect(fs.existsSync(targetOf(dataDir))).toBe(false);
  return dataDir;
}

const householdName = (app: FastifyInstance) => app.settings.get().householdName;
/** Add a family member by copying the first one under a new id and name. */
function addMember(db: Database.Database, id: string, name: string): void {
  db.exec('CREATE TEMP TABLE copy_member AS SELECT * FROM members LIMIT 1');
  db.prepare('UPDATE copy_member SET id = ?, name = ?').run(id, name);
  db.exec('INSERT INTO members SELECT * FROM copy_member; DROP TABLE copy_member');
}
const members = (file: string) => {
  const db = new Database(file, { readonly: true });
  try {
    return (db.prepare('SELECT name FROM members ORDER BY name').all() as { name: string }[]).map((r) => r.name);
  } finally {
    db.close();
  }
};

describe('the database file', () => {
  it('is homewick.db on a new install, with nothing else made', async () => {
    const dataDir = tmp();
    expect(await prepareDatabaseFile(dataDir, opts)).toBe('fresh');
    expect(fs.readdirSync(dataDir)).toEqual([]);
    const app = await start(dataDir);
    expect(app.config.dbFile).toBe(targetOf(dataDir));
    expect(fs.existsSync(targetOf(dataDir))).toBe(true);
    expect(fs.existsSync(legacyOf(dataDir))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, DB_MIGRATION_RECORD))).toBe(false);
    expect(loadConfig({ dataDir }).dbFile).toBe(targetOf(dataDir));
  });

  it('copies an existing hearth.db to homewick.db, checks the copy, and leaves hearth.db in place', async () => {
    const dataDir = await legacyHousehold();
    const before = fs.readFileSync(legacyOf(dataDir));
    const app = await start(dataDir);
    expect(householdName(app)).toBe('Old Name Family');
    expect(fs.existsSync(path.join(dataDir, 'photos', 'album', 'pier.jpg'))).toBe(true);
    await stop(app);

    // hearth.db is byte for byte what the earlier version left; nothing was deleted.
    expect(fs.readFileSync(legacyOf(dataDir)).equals(before)).toBe(true);
    expect(members(targetOf(dataDir))).toEqual(['Robin']);
    const record = JSON.parse(fs.readFileSync(path.join(dataDir, DB_MIGRATION_RECORD), 'utf8'));
    expect(record).toMatchObject({ from: 'hearth.db', to: 'homewick.db', legacy: { bytes: before.length } });
    expect(record.tables.members).toBe(1);
    expect(record.migrations.length).toBeGreaterThan(10);
    expect(fs.readdirSync(dataDir).filter((n) => n.includes('copying'))).toEqual([]);
  });

  it('keeps using homewick.db on every later start, without copying again', async () => {
    const dataDir = await legacyHousehold();
    await stop(await start(dataDir));
    const record = fs.readFileSync(path.join(dataDir, DB_MIGRATION_RECORD), 'utf8');
    for (let i = 0; i < 3; i++) {
      const app = await start(dataDir);
      addMember(app.db, `m${i}`, `Later ${i}`);
      await stop(app);
      expect(await prepareDatabaseFile(dataDir, opts)).toBe('current-after-copy');
    }
    expect(members(targetOf(dataDir))).toEqual(['Later 0', 'Later 1', 'Later 2', 'Robin']);
    expect(members(legacyOf(dataDir))).toEqual(['Robin']);
    expect(fs.readFileSync(path.join(dataDir, DB_MIGRATION_RECORD), 'utf8')).toBe(record);
  });

  it('copies changes that were still in hearth.db-wal when the earlier version stopped', async () => {
    const dataDir = await legacyHousehold();
    // An earlier version that stopped without folding its write-ahead log into hearth.db.
    const crashed = tmp();
    const live = new Database(legacyOf(dataDir));
    live.pragma('journal_mode = WAL');
    live.pragma('wal_autocheckpoint = 0');
    addMember(live, 'wal1', 'Only In Wal');
    for (const f of fs.readdirSync(dataDir)) if (f.startsWith(LEGACY_DB_FILE_NAME)) fs.copyFileSync(path.join(dataDir, f), path.join(crashed, f));
    live.close();
    expect(fs.statSync(`${legacyOf(crashed)}-wal`).size).toBeGreaterThan(0);

    expect(await prepareDatabaseFile(crashed, opts)).toBe('copied');
    expect(members(targetOf(crashed))).toEqual(['Only In Wal', 'Robin']);
    expect(fs.existsSync(legacyOf(crashed))).toBe(true);
  });

  it('refuses to choose when both files are there with no record of a copy, and changes nothing', async () => {
    const dataDir = await legacyHousehold();
    // e.g. a new, empty homewick.db made beside the household's hearth.db
    new Database(targetOf(dataDir)).close();
    const files = fs.readdirSync(dataDir).sort();
    const legacy = fs.readFileSync(legacyOf(dataDir));
    await expect(prepareDatabaseFile(dataDir, opts)).rejects.toThrow(DatabaseFileError);
    await expect(buildApp({ dataDir, disableJobs: true, webDist: path.join(dataDir, 'no-web') })).rejects.toThrow(/can't tell which holds your household/);
    expect(fs.readdirSync(dataDir).sort()).toEqual(files);
    expect(fs.readFileSync(legacyOf(dataDir)).equals(legacy)).toBe(true);
  });

  it('refuses when hearth.db has been used again since the copy, and copies afresh once homewick.db is moved aside', async () => {
    const dataDir = await legacyHousehold();
    await stop(await start(dataDir));
    // Going back to the earlier version, which carries on in hearth.db.
    const old = await start(dataDir, legacyOf(dataDir));
    addMember(old.db, 'back', 'Added After Going Back');
    await stop(old);

    await expect(prepareDatabaseFile(dataDir, opts)).rejects.toThrow(/has changed since it was copied.*Everyone is then signed out.*check them afterwards/);
    expect(members(targetOf(dataDir))).toEqual(['Robin']);

    fs.renameSync(targetOf(dataDir), path.join(dataDir, 'homewick.db.old'));
    const app = await start(dataDir);
    expect(members(targetOf(dataDir))).toEqual(['Added After Going Back', 'Robin']);
    expect(fs.existsSync(path.join(dataDir, 'homewick.db.old'))).toBe(true);
    await stop(app);
  });

  it('signs everyone out when hearth.db is copied a second time, and says to check who can get in', async () => {
    const dataDir = await legacyHousehold();
    const count = (file: string) => {
      const db = new Database(file, { readonly: true });
      try {
        return (db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n;
      } finally {
        db.close();
      }
    };
    const signedIn = count(legacyOf(dataDir));
    expect(signedIn).toBeGreaterThan(0);
    const warnings: string[] = [];
    const log = { info: () => undefined, warn: (m: string) => void warnings.push(m) };

    // The first copy is the update itself: nobody is signed out.
    expect(await prepareDatabaseFile(dataDir, { ...opts, log })).toBe('copied');
    expect(count(targetOf(dataDir))).toBe(signedIn);
    expect(warnings.join(' ')).not.toContain('signed out');

    // homewick.db is moved aside, so hearth.db, as it was back then, is copied again.
    fs.renameSync(targetOf(dataDir), path.join(dataDir, 'homewick.db.old'));
    expect(await prepareDatabaseFile(dataDir, { ...opts, log })).toBe('copied');
    expect(count(targetOf(dataDir))).toBe(0);
    expect(members(targetOf(dataDir))).toEqual(['Robin']);
    expect(count(legacyOf(dataDir))).toBe(signedIn);
    expect(warnings.at(-1)).toMatch(/everyone was signed out.*Trusted devices.*change any PIN/);
    expect(await prepareDatabaseFile(dataDir, opts)).toBe('current-after-copy');
  });

  it('refuses a damaged hearth.db, and makes no homewick.db', async () => {
    const dataDir = await legacyHousehold();
    const fd = fs.openSync(legacyOf(dataDir), 'r+');
    fs.writeSync(fd, Buffer.alloc(4096, 0xff), 0, 4096, 4096 * 2);
    fs.closeSync(fd);
    await expect(prepareDatabaseFile(dataDir, opts)).rejects.toThrow();
    expect(fs.existsSync(targetOf(dataDir))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, DB_MIGRATION_RECORD))).toBe(false);
    expect(fs.readdirSync(dataDir).filter((n) => n.includes('copying'))).toEqual([]);
  });

  it('clears a copy that was cut short and copies again', async () => {
    const dataDir = await legacyHousehold();
    fs.writeFileSync(path.join(dataDir, '.homewick.db.copying'), 'half a copy');
    expect(await prepareDatabaseFile(dataDir, opts)).toBe('copied');
    expect(members(targetOf(dataDir))).toEqual(['Robin']);
    expect(fs.existsSync(path.join(dataDir, '.homewick.db.copying'))).toBe(false);
  });
});

describe('backups from before the rename', () => {
  /** Turn a new backup into one exactly as an earlier version names it: hearth-backup-…/hearth.db, format "hearth-backup". */
  function makeLegacy(backupDir: string, name: string): string {
    const legacyName = name.replace(/^homewick-backup-/, 'hearth-backup-');
    const dir = path.join(backupDir, legacyName);
    fs.renameSync(path.join(backupDir, name), dir);
    fs.renameSync(path.join(dir, 'homewick.db'), path.join(dir, 'hearth.db'));
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Manifest;
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...manifest, format: 'hearth-backup', name: legacyName, database: { ...manifest.database, path: 'hearth.db' } }, null, 2));
    return legacyName;
  }

  it('are listed, verified, restorable and pass the restoration test beside new ones', async () => {
    const dataDir = tmp();
    const app = await start(dataDir);
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { householdName: 'Backup Family', member: { name: 'Jo', pin: TEST_PIN }, locationName: 'Hull', latitude: 53.74, longitude: -0.33, timezone: 'Europe/London' },
    });
    expect(setup.statusCode).toBe(200);
    backupControl(app).tempRoot = tmp();
    const first = await backupControl(app).run('manual');
    expect(first.state).toBe('verified');
    const backupDir = path.join(dataDir, 'backups');
    expect(first.name).toMatch(/^homewick-backup-/);
    expect(fs.existsSync(path.join(backupDir, first.name!, 'homewick.db'))).toBe(true);
    const legacyName = makeLegacy(backupDir, first.name!);

    // A new backup is still made, and hard-links unchanged files to the older one without trouble.
    const second = await backupControl(app).run('manual');
    expect(second.state).toBe('verified');
    const listed = (await scanBackups(backupDir)).map((b) => b.name);
    expect(listed).toEqual([second.name, legacyName]);
    expect((await verifyBackup(path.join(backupDir, legacyName))).ok).toBe(true);
    const migrations = (app.db.prepare('SELECT id FROM _migrations').all() as { id: string }[]).map((r) => r.id);
    expect((await checkRestorable(path.join(backupDir, legacyName), migrations, dataDir)).ok).toBe(true);

    const tested = await app.inject({ method: 'POST', url: '/api/admin/backups/restore-test', headers: { cookie: setup.cookies.map((c) => `${c.name}=${c.value}`).join('; ') } });
    expect(tested.statusCode).toBe(200);
  });
});

describe('renamed environment variables', () => {
  it('prefers the HOMEWICK_ name and falls back to the older HEARTH_ name', () => {
    expect(envValue('HOMEWICK_SETUP_TOKEN', { HEARTH_SETUP_TOKEN: 'old-name-token-123' })).toBe('old-name-token-123');
    expect(envValue('HOMEWICK_SETUP_TOKEN', { HOMEWICK_SETUP_TOKEN: 'new-name-token-123', HEARTH_SETUP_TOKEN: 'new-name-token-123' })).toBe('new-name-token-123');
    expect(envValue('HOMEWICK_TRUST_PROXY', {})).toBeUndefined();
    expect(legacyEnvUse({ HEARTH_TRUST_PROXY: '10.0.0.1' })).toEqual({ legacy: ['HEARTH_TRUST_PROXY'], conflicts: [] });
  });

  it('reads the older names into the server settings', () => {
    const saved = { ...process.env };
    try {
      process.env.HEARTH_SETUP_TOKEN = 'a-setup-code-of-length';
      process.env.HEARTH_TRUST_PROXY = '172.30.57.10';
      process.env.HEARTH_DISABLE_JOBS = '1';
      const c = loadConfig({ dataDir: tmp() });
      expect(c).toMatchObject({ setupToken: 'a-setup-code-of-length', trustProxy: '172.30.57.10', disableJobs: true });
    } finally {
      process.env = saved;
    }
  });

  it('refuses to start when the two names disagree', () => {
    const saved = { ...process.env };
    try {
      process.env.HEARTH_TRUST_PROXY = '172.30.57.10';
      process.env.HOMEWICK_TRUST_PROXY = '172.30.57.11';
      expect(() => loadConfig({ dataDir: tmp() })).toThrow(/HOMEWICK_TRUST_PROXY and HEARTH_TRUST_PROXY are both set/);
    } finally {
      process.env = saved;
    }
  });
});
