/**
 * Restoring when things go wrong. Whatever is wrong with the backup, the disk or the power, the household's data as it
 * is now must survive, file for file. Both ways of restoring are tested: from Settings → Backups (core/restore.ts) and
 * by hand (core/restore-files.ts).
 *
 * A power cut is played out in this process: from a chosen moment on, every change to the disk fails, so nothing that
 * runs afterwards (tidying up included) gets anything more done. Then Homewick "starts" again.
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import type { BackupOverview } from '@homewick/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { cookieFrom, TEST_PIN } from '../test/helpers.js';
import { backupControl, makeVerifiedBackup, restoreCommand, sha256File, type Manifest } from './backup.js';
import { loadConfig } from './config.js';
import { BEFORE_RESTORE, restoreFiles, RestoreRefused, undoInterruptedSwap } from './restore-files.js';
import { applyPendingRestore, readHistory, restoreRoot, stageRestore, undoInterruptedRestore } from './restore.js';
import { RestoreStuck } from './restore-undo.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NAME = 'homewick-backup-2026-12-07-023112';
const PHOTO = path.join('photos', 'album1', 'p1.original.jpg');
const log = { info: () => undefined, warn: () => undefined, error: () => undefined };

let root: string;
let backup: string; // one of Homewick's own backups, of the household "Before"
let live: string; // the household now
let adminId: string;
let cookie: string; // the admin's, signed in on `live` and so on every copy of it
let migrations: string[];
let n = 0;
const apps: FastifyInstance[] = [];
const folder = () => {
  const d = path.join(root, `t${++n}`);
  fs.mkdirSync(d);
  return d;
};
const copyOf = (dir: string, to = path.join(folder(), 'copy')) => {
  fs.cpSync(dir, to, { recursive: true });
  return to;
};

/** Every path under `dir` with a checksum of each file, without what restoring itself keeps there. */
function snapshot(dir: string, ignore: RegExp = /^restore(\/|$)/): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const full = path.join(e.parentPath, e.name);
    const rel = path.relative(dir, full);
    if (!ignore.test(rel)) out[rel] = e.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') : 'folder';
  }
  return out;
}

async function start(dataDir: string, restoreInApp = true): Promise<FastifyInstance> {
  const app = await buildApp({ dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web'), restoreInApp });
  apps.push(app);
  return app;
}
const stop = async (app: FastifyInstance) => {
  apps.splice(apps.indexOf(app), 1);
  await app.close();
};

const writePhoto = (dir: string, text: string) => {
  fs.mkdirSync(path.join(dir, path.dirname(PHOTO)), { recursive: true });
  fs.writeFileSync(path.join(dir, PHOTO), text.repeat(400));
};

/** Change a backup's manifest. */
const manifest = (dir: string, change: (m: Manifest) => unknown) => {
  const file = path.join(dir, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest;
  const next = change(m);
  fs.writeFileSync(file, JSON.stringify(next && typeof next === 'object' ? next : m));
};
/** Make the manifest (and the mark that it was checked) agree with a database that has been tampered with. */
async function passOff(dir: string): Promise<void> {
  const file = path.join(dir, 'homewick.db');
  const sha256 = await sha256File(file);
  manifest(dir, (m) => void Object.assign(m.database, { sha256, bytes: fs.statSync(file).size }));
  fs.writeFileSync(path.join(dir, 'verified.json'), JSON.stringify({ verifiedAt: new Date().toISOString(), sha256 }));
}
function flip(file: string, at: number): void {
  const b = fs.readFileSync(file);
  b[at] = b[at]! ^ 0xff;
  fs.writeFileSync(file, b);
}
const db = (dir: string) => path.join(dir, 'homewick.db');
/** Every row of every table but the sign-ins, which a restore never brings back. */
function rows(dir: string): Record<string, unknown[]> {
  const d = new Database(db(dir), { readonly: true });
  try {
    const tables = d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name != 'sessions' ORDER BY name").all() as { name: string }[];
    return Object.fromEntries(tables.map((t) => [t.name, d.prepare(`SELECT * FROM "${t.name}"`).all()]));
  } finally {
    d.close();
  }
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-damage-'));
  live = folder();
  const app = await start(live);
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { householdName: 'Restore Family', member: { name: 'Sam', pin: TEST_PIN }, locationName: 'Bristol', latitude: 51.45, longitude: -2.58, timezone: 'Europe/London' },
  });
  expect(setup.statusCode).toBe(200);
  cookie = cookieFrom(setup);
  adminId = (app.db.prepare('SELECT id FROM members').get() as { id: string }).id;
  migrations = (app.db.prepare('SELECT id FROM _migrations').all() as { id: string }[]).map((r) => r.id);
  app.db.pragma('foreign_keys = OFF');
  app.db.prepare("INSERT INTO photos (id, album_id, width, height, created_at, original_ext, original_mime) VALUES ('p1', 'album1', 1, 1, '2026-12-01T00:00:00Z', 'jpg', 'image/jpeg')").run();
  writePhoto(live, 'the photo at the time of the backup');
  fs.mkdirSync(path.join(live, 'attachments'), { recursive: true });
  fs.writeFileSync(path.join(live, 'attachments', 'a1.file'), 'a receipt');
  const backups = folder();
  await makeVerifiedBackup({ db: app.db, dataDir: live, backupDir: backups, kind: 'manual', localStamp: NAME.slice(-17) });
  backup = path.join(backups, NAME);
  // Since then: a renamed member, a changed photo and a new one.
  app.db.prepare("UPDATE members SET name = 'Now'").run();
  await stop(app);
  writePhoto(live, 'the photo as it is now');
  fs.writeFileSync(path.join(live, 'photos', 'album1', 'new.original.jpg'), 'taken since the backup');
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const a of apps.splice(0)) await a.close().catch(() => undefined);
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/* ───────────────────────────── Damaged backups ───────────────────────────── */

/** What can be wrong with a backup folder. Each still has its verified.json, as if it had been good once. */
const DAMAGE: Record<string, (dir: string) => unknown> = {
  'the database is cut short': (d) => fs.truncateSync(db(d), Math.floor(fs.statSync(db(d)).size / 2)),
  'the database is empty': (d) => fs.truncateSync(db(d), 0),
  'the database is missing': (d) => fs.rmSync(db(d)),
  'a bit of the database flipped': (d) => flip(db(d), 40_000),
  'pages of the database are damaged, though the checksum was made after that': async (d) => {
    const b = fs.readFileSync(db(d));
    for (let page = 2; page < b.length / 4096 && page < 60; page += 2) b.fill(0x5a, page * 4096, page * 4096 + 512);
    fs.writeFileSync(db(d), b);
    await passOff(d);
  },
  'the database is somebody else’s': async (d) => {
    fs.rmSync(db(d));
    const other = new Database(db(d));
    other.exec('CREATE TABLE recipes (id INTEGER)');
    other.close();
    await passOff(d);
    manifest(d, (m) => void (m.tables = {}));
  },
  'the database is from a newer Homewick, though the manifest says otherwise': async (d) => {
    const x = new Database(db(d));
    x.prepare("INSERT INTO _migrations (id, applied_at) VALUES ('future-001', '2030-01-01')").run();
    const count = (x.prepare('SELECT COUNT(*) AS n FROM _migrations').get() as { n: number }).n;
    x.close();
    await passOff(d);
    manifest(d, (m) => void (m.tables._migrations = count));
  },
  'a photo is missing': (d) => fs.rmSync(path.join(d, PHOTO)),
  'all photos are missing': (d) => fs.rmSync(path.join(d, 'photos'), { recursive: true }),
  'a photo is empty': (d) => fs.truncateSync(path.join(d, PHOTO), 0),
  'a bit of a photo flipped': (d) => flip(path.join(d, PHOTO), 100),
  'the manifest is empty': (d) => fs.truncateSync(path.join(d, 'manifest.json'), 0),
  'the manifest is missing': (d) => fs.rmSync(path.join(d, 'manifest.json')),
  'the manifest is cut short': (d) => fs.truncateSync(path.join(d, 'manifest.json'), 300),
  'the manifest is for another backup': (d) => manifest(d, (m) => void Object.assign(m.database, { sha256: '0'.repeat(64) })),
  'the manifest has other row counts': (d) => manifest(d, (m) => void (m.tables.members = 7)),
  'the manifest has no list of files': (d) => manifest(d, (m) => ({ ...m, files: undefined })),
  'the manifest has a file with no path': (d) => manifest(d, (m) => ({ ...m, files: [null] })),
  'the manifest has no database': (d) => manifest(d, (m) => ({ ...m, database: null })),
  'the manifest has no date': (d) => manifest(d, (m) => ({ ...m, createdAt: undefined })),
  'the manifest has no table counts': (d) => manifest(d, (m) => ({ ...m, tables: undefined })),
  'the manifest says sizes that are not numbers': (d) => manifest(d, (m) => ({ ...m, totals: { files: 'x', bytes: null } })),
  'the manifest names a file outside the backup': (d) => {
    fs.writeFileSync(path.join(path.dirname(d), 'planted.txt'), 'planted');
    const sha256 = crypto.createHash('sha256').update('planted').digest('hex');
    manifest(d, (m) => void m.files.push({ path: 'photos/../../planted.txt', bytes: 7, sha256 }));
  },
  'the manifest names a file over the database': async (d) => {
    const sha256 = await sha256File(db(d));
    manifest(d, (m) => void m.files.push({ path: 'photos/../homewick.db', bytes: fs.statSync(db(d)).size, sha256 }));
  },
  'the manifest names a file that is not a photo or a document': (d) => {
    fs.mkdirSync(path.join(d, 'restore'));
    fs.writeFileSync(path.join(d, 'restore', 'pending.json'), '{}');
    manifest(d, (m) => void m.files.push({ path: 'restore/pending.json', bytes: 2, sha256: crypto.createHash('sha256').update('{}').digest('hex') }));
  },
  'a photo is a link to somewhere else': (d) => {
    const elsewhere = path.join(folder(), 'private.jpg');
    fs.renameSync(path.join(d, PHOTO), elsewhere);
    fs.symlinkSync(elsewhere, path.join(d, PHOTO));
  },
  'the photo folder is a link': (d) => {
    const elsewhere = path.join(folder(), 'photos');
    fs.renameSync(path.join(d, 'photos'), elsewhere);
    fs.symlinkSync(elsewhere, path.join(d, 'photos'));
  },
};

describe('restoring from Settings: a backup that is damaged, incomplete or tampered with', () => {
  it('is refused when asked for: nothing changes, nothing restarts, and the Backups page still works', async () => {
    const dataDir = copyOf(live);
    const app = await start(dataDir);
    let restarts = 0;
    backupControl(app).restart = () => void restarts++;
    const names: string[] = [];
    for (const [i, damage] of Object.values(DAMAGE).entries()) {
      const name = `homewick-backup-2026-11-${String(i + 1).padStart(2, '0')}-023000`;
      await damage(copyOf(backup, path.join(dataDir, 'backups', name)));
      names.push(name);
    }
    const what = Object.keys(DAMAGE);
    for (const [i, name] of names.entries()) {
      const res = await app.inject({ method: 'POST', url: '/api/admin/backups/restore', headers: { cookie }, payload: { name, parentPin: TEST_PIN } });
      expect([404, 409], `${what[i]}: ${res.body}`).toContain(res.statusCode);
      expect(res.json().message, what[i]).toMatch(/^That backup /);
    }
    expect((await app.inject({ url: '/api/admin/backups', headers: { cookie } })).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 700));
    expect(restarts).toBe(0);
    expect(fs.existsSync(restoreRoot(dataDir))).toBe(false);
    expect((app.db.prepare('SELECT name FROM members').get() as { name: string }).name).toBe('Now');
  });

  for (const [what, damage] of Object.entries(DAMAGE)) {
    it(`changes nothing if, by the time Homewick has restarted, ${what}`, async () => {
      const { dataDir, backupDir } = staged();
      await damage(path.join(backupDir, NAME));
      const before = snapshot(dataDir);
      expect(await apply(dataDir, backupDir)).toBeNull();
      expect(snapshot(dataDir)).toEqual(before);
      expect(readHistory(dataDir)[0]).toMatchObject({ state: 'failed', message: expect.stringMatching(/^That backup/) });
      expect(fs.readdirSync(restoreRoot(dataDir))).toEqual(['history.json']);
    });
  }

  it('ignores a request it can’t read', async () => {
    for (const text of ['', '{', 'null', '{"backupName":"x"}', JSON.stringify({ id: 'x', backupName: '../../etc', requestedBy: { name: 'x' } })]) {
      const { dataDir, backupDir } = staged();
      fs.writeFileSync(path.join(restoreRoot(dataDir), 'pending.json'), text);
      const before = snapshot(dataDir);
      expect(await apply(dataDir, backupDir)).toBeNull();
      expect(snapshot(dataDir)).toEqual(before);
    }
  });
});

/**
 * A household with a restore of `backup` asked for, as it is when Homewick starts again. After a clean stop
 * (`cleanStop`) there is only the database, here without documents either. Otherwise Homewick was cut off before, so
 * there is a write-ahead file too, which is part of the household's data.
 */
function staged(cleanStop = false): { dataDir: string; backupDir: string } {
  const dataDir = copyOf(live);
  if (cleanStop) fs.rmSync(path.join(dataDir, 'attachments'), { recursive: true });
  else fs.writeFileSync(path.join(dataDir, 'homewick.db-wal'), 'the last few changes');
  const backupDir = folder();
  copyOf(backup, path.join(backupDir, NAME));
  stageRestore(dataDir, NAME, { id: adminId, name: 'Sam' });
  return { dataDir, backupDir };
}
const apply = (dataDir: string, backupDir: string) => applyPendingRestore({ dataDir, dbFile: db(dataDir), backupDir, knownMigrations: migrations, cloud: false, enabled: true, log });

/* ───────────────────────────── Disk and power ───────────────────────────── */

type AnyFn = (...args: any[]) => unknown;
const WRITES: [object: Record<string, AnyFn>, names: string[]][] = [
  [fs as never, ['renameSync', 'rmSync', 'rmdirSync', 'mkdirSync', 'mkdtempSync', 'writeFileSync', 'lchownSync']],
  [fs.promises as never, ['rename', 'rm', 'mkdir', 'copyFile', 'cp', 'writeFile', 'mkdtemp']],
];

/** Run `job`, and cut the power at the `at`th change to the disk. Returns whether it came to that. */
async function cutPowerAt(at: number, job: () => unknown): Promise<boolean> {
  let left = at;
  const undo: (() => void)[] = [];
  for (const [object, names] of WRITES) {
    for (const name of names) {
      const real = object[name]!;
      object[name] = (...args) => {
        if (left-- > 0) return real(...args);
        throw new Error('the power is off');
      };
      undo.push(() => (object[name] = real));
    }
  }
  try {
    await job();
  } catch {
    /* the power went */
  } finally {
    undo.forEach((u) => u());
  }
  return left < 0;
}

/** Cut the power during `job` just after the household's database has been moved away: the data folder looks empty. */
async function cutPowerWhenEmpty(make: () => string, job: (dataDir: string) => unknown): Promise<string> {
  for (let at = 0; ; at++) {
    const dataDir = make();
    expect(await cutPowerAt(at, () => job(dataDir)), 'the database was never moved').toBe(true);
    if (!fs.existsSync(db(dataDir))) return dataDir;
  }
}

describe('restoring from Settings: when the disk or the power fails', () => {
  it.each([['Homewick had been cut off before', false], ['Homewick had stopped cleanly', true]])('a power cut at any moment, and another while putting things right, loses nothing (%s)', async (_, cleanStop) => {
    let cut = true;
    let moments = 0;
    for (let at = 0; cut; at++) {
      const { dataDir, backupDir } = staged(cleanStop);
      const before = snapshot(dataDir);
      cut = await cutPowerAt(at, () => apply(dataDir, backupDir));
      if (cut) moments++;
      for (let again = 0, cutAgain = true; cutAgain; again++) {
        const dir = copyOf(dataDir);
        cutAgain = await cutPowerAt(again, () => undoInterruptedRestore(dir, db(dir), log));
        undoInterruptedRestore(dir, db(dir), log); // the next start
        // Only finishRestore, once the restored household has started, makes a restore final.
        expect(snapshot(dir), `power cut at ${at}, then at ${again}`).toEqual(before);
        expect(fs.existsSync(path.join(restoreRoot(dir), 'applying.json'))).toBe(false);
      }
    }
    expect(moments).toBeGreaterThan(12); // it did stop in the middle of things
  });

  it('a power cut while the restored household is open leaves nothing of it beside the household’s own database', async () => {
    const { dataDir, backupDir } = staged(true);
    const before = snapshot(dataDir);
    expect(before).not.toHaveProperty('homewick.db-wal');
    expect(await apply(dataDir, backupDir)).not.toBeNull();
    // It is opened as Homewick opens it, and its first changes are still in the write-ahead file.
    const restored = new Database(db(dataDir));
    restored.pragma('journal_mode = WAL');
    restored.prepare("UPDATE members SET name = 'From the backup'").run();
    const cut = copyOf(dataDir);
    restored.close();
    expect(fs.statSync(path.join(cut, 'homewick.db-wal')).size).toBeGreaterThan(0);

    undoInterruptedRestore(cut, db(cut), log);
    expect(snapshot(cut)).toEqual(before);
    const own = new Database(db(cut));
    expect(own.prepare('SELECT name FROM members').get()).toEqual({ name: 'Now' });
    own.close();
  });

  it('says that nothing was changed when the power went before anything was moved', async () => {
    const { dataDir, backupDir } = staged();
    const before = snapshot(dataDir);
    expect(await cutPowerAt(1, () => apply(dataDir, backupDir))).toBe(true); // the request is taken away, and no more
    expect(readHistory(dataDir)[0]!.state).toBe('pending');
    expect(await apply(dataDir, backupDir)).toBeNull();
    expect(readHistory(dataDir)).toEqual([expect.objectContaining({ state: 'failed', message: expect.stringMatching(/nothing was changed/) })]);
    expect(snapshot(dataDir)).toEqual(before);
  });

  it('a start after a power cut puts the household back, even with restoring switched off since', async () => {
    const dataDir = await cutPowerWhenEmpty(() => {
      const s = staged();
      fs.rmSync(path.join(s.dataDir, 'homewick.db-wal'));
      return s.dataDir;
    }, (d) => apply(d, path.dirname(backup)));
    const app = await start(dataDir, false);
    expect((app.db.prepare('SELECT name FROM members').get() as { name: string }).name).toBe('Now');
    expect(fs.readFileSync(path.join(dataDir, PHOTO))).toEqual(fs.readFileSync(path.join(live, PHOTO)));
    expect(readHistory(dataDir)[0]).toMatchObject({ state: 'failed', message: expect.stringMatching(/put back/) });
  });

  it('a restore cut short in 0.9.11 or earlier, which kept no list, is undone without deleting what had not been moved', () => {
    const cases: [string, (dataDir: string, rollback: string) => void][] = [
      ['only the database had been moved', (d, r) => fs.renameSync(db(d), db(r))],
      ['the backup had been copied in', (d, r) => {
        for (const f of ['homewick.db', 'homewick.db-wal', 'photos', 'attachments']) fs.renameSync(path.join(d, f), path.join(r, f));
        fs.copyFileSync(db(backup), db(d));
        fs.writeFileSync(path.join(d, 'homewick.db-shm'), 'of the restored copy');
        fs.cpSync(path.join(backup, 'photos'), path.join(d, 'photos'), { recursive: true });
      }],
    ];
    for (const [what, stopAt] of cases) {
      const { dataDir } = staged();
      const before = snapshot(dataDir);
      const rollback = path.join(restoreRoot(dataDir), 'rollback-old');
      fs.mkdirSync(rollback);
      stopAt(dataDir, rollback);
      // The data folder has moved since, so the full path in the record is no longer right.
      fs.writeFileSync(path.join(restoreRoot(dataDir), 'applying.json'), JSON.stringify({ id: 'old', backupName: NAME, requestedAt: '2026-12-08T00:00:00Z', requestedBy: { id: adminId, name: 'Sam' }, rollback: '/somewhere/else/restore/rollback-old' }));
      undoInterruptedRestore(dataDir, db(dataDir), log);
      expect(snapshot(dataDir), what).toEqual(before);
    }
  });

  it('does not start, and touches nothing, when it can’t tell where the household’s data is', async () => {
    for (const note of ['', JSON.stringify({ rollback: '..' }), JSON.stringify({ rollback: 'rollback-gone', had: ['homewick.db'] })]) {
      const { dataDir } = staged();
      fs.renameSync(db(dataDir), path.join(dataDir, 'moved-somewhere.db'));
      fs.writeFileSync(path.join(restoreRoot(dataDir), 'applying.json'), note);
      const before = snapshot(dataDir, /^$/);
      await expect(start(dataDir)).rejects.toThrow(RestoreStuck);
      expect(snapshot(dataDir, /^$/)).toEqual(before);
    }
  });

  it('refuses before the restart when there isn’t room, and puts everything back if the disk fills up after all', async () => {
    const { dataDir, backupDir } = staged();
    const before = snapshot(dataDir);
    const statfs = vi.spyOn(fs, 'statfsSync').mockReturnValue({ bavail: 100, bsize: 4096 } as fs.StatsFs);
    expect(await apply(dataDir, backupDir)).toBeNull();
    expect(readHistory(dataDir)[0]!.message).toMatch(/There isn't room to restore that backup.* can be used\.$/);
    expect(snapshot(dataDir)).toEqual(before);
    // What earlier restores left behind is named, since nobody else would know it is there.
    fs.mkdirSync(path.join(restoreRoot(dataDir), 'rollback-earlier'));
    fs.writeFileSync(path.join(restoreRoot(dataDir), 'rollback-earlier', 'homewick.db'), 'x'.repeat(3_000_000));
    stageRestore(dataDir, NAME, { id: adminId, name: 'Sam' });
    expect(await apply(dataDir, backupDir)).toBeNull();
    expect(readHistory(dataDir)[0]!.message).toMatch(/Data replaced by earlier restores takes up (2\.9|3(\.0)?) MB\. It is in the restore folder/);
    statfs.mockRestore();

    stageRestore(dataDir, NAME, { id: adminId, name: 'Sam' });
    const copyFile = fs.promises.copyFile;
    let copies = 0;
    vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (from, to, mode) => {
      if (++copies === 2) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      await copyFile(from, to, mode);
    });
    expect(await apply(dataDir, backupDir)).toBeNull();
    expect(readHistory(dataDir)[0]!.message).toMatch(/put back as it was: the disk is full/);
    expect(snapshot(dataDir)).toEqual(before);
  });

  it('puts everything back when part of the data folder is a disk of its own and can’t be moved', async () => {
    const { dataDir, backupDir } = staged();
    const before = snapshot(dataDir);
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from) === path.join(dataDir, 'photos')) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      rename(from, to);
    });
    expect(await apply(dataDir, backupDir)).toBeNull();
    vi.restoreAllMocks();
    expect(snapshot(dataDir)).toEqual(before);
    expect(readHistory(dataDir)[0]!.message).toMatch(/a disk or folder of its own.*"If photos are on a disk of their own" in docs\/BACKUP\.md/);
  });
});

/* ───────────────────────────── A self-hosted household ───────────────────────────── */

describe('restoring from Settings on a self-hosted server', () => {
  async function household(restoreInApp: boolean) {
    const dataDir = copyOf(live);
    copyOf(backup, path.join(dataDir, 'backups', NAME));
    const app = await start(dataDir, restoreInApp);
    return { app, dataDir };
  }
  const overview = async (app: FastifyInstance) => (await app.inject({ url: '/api/admin/backups', headers: { cookie } })).json() as BackupOverview;

  it('is off unless the server says something starts Homewick again', () => {
    const at = (value?: string) => {
      vi.stubEnv('HOMEWICK_RESTORE_IN_APP', value);
      try {
        return loadConfig({ dataDir: root }).restoreInApp;
      } finally {
        vi.unstubAllEnvs();
      }
    };
    expect([at(undefined), at(''), at('0'), at('yes'), at('1')]).toEqual([false, false, false, false, true]);
  });

  it('while off: no restore, only the exact commands, and a request left behind is dropped', async () => {
    const { app, dataDir } = await household(false);
    const o = await overview(app);
    expect(o.managed).toBeNull();
    expect(o.homeRestore).toMatchObject({ restoreAvailable: false, lastRestore: null });
    expect(o.homeRestore!.command).toBe(restoreCommand(path.join(dataDir, 'backups'), dataDir));
    expect((await app.inject({ method: 'POST', url: '/api/admin/backups/restore', headers: { cookie }, payload: { name: NAME, parentPin: TEST_PIN } })).statusCode).toBe(404);
    stageRestore(dataDir, NAME, { id: adminId, name: 'Sam' });
    await stop(app);
    const again = await start(dataDir, false);
    expect((again.db.prepare('SELECT name FROM members').get() as { name: string }).name).toBe('Now');
    expect(readHistory(dataDir)[0]).toMatchObject({ state: 'failed', message: expect.stringMatching(/isn't switched on/) });
    await stop(again);
    // So switching it on later does not carry out an old request.
    const on = await start(dataDir);
    expect((on.db.prepare('SELECT name FROM members').get() as { name: string }).name).toBe('Now');
  });

  it('is never offered on the demo', async () => {
    const { restoresInApp } = await import('./backup.js');
    expect(restoresInApp({ cloud: null, demo: true, restoreInApp: true })).toBe(false);
    expect(restoresInApp({ cloud: null, demo: false, restoreInApp: true })).toBe(true);
  });

  it('while on: needs the admin’s PIN, restores, keeps the replaced data for 7 days, and can be undone by hand', async () => {
    const { app, dataDir } = await household(true);
    let restarts = 0;
    backupControl(app).restart = () => void restarts++;
    const ask = (parentPin?: string) => app.inject({ method: 'POST', url: '/api/admin/backups/restore', headers: { cookie }, payload: { name: NAME, parentPin } });
    expect((await ask()).json().error).toBe('parent_pin_required');
    expect((await ask('000000')).statusCode).toBe(401);
    expect(restarts).toBe(0);
    expect((await overview(app)).homeRestore).toMatchObject({ restoreAvailable: true, restoresUsed: 0, keepDays: 7 });
    expect((await ask(TEST_PIN)).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 700));
    expect(restarts).toBe(1);
    expect((await overview(app)).running).toBe('restore');
    await stop(app);

    const restored = await start(dataDir);
    expect((restored.db.prepare('SELECT name FROM members').get() as { name: string }).name).toBe('Sam');
    expect(restored.db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
    expect(fs.readFileSync(path.join(dataDir, PHOTO))).toEqual(fs.readFileSync(path.join(backup, PHOTO)));
    const [done] = readHistory(dataDir);
    expect(done).toMatchObject({ state: 'restored', message: expect.stringMatching(/kept for 7 days in .*rollback-/) });
    expect(done!.message).not.toMatch(/Cloud/);
    await stop(restored);

    // Another restore does not take the first one's place: only 7 days do.
    const rollback = path.join(restoreRoot(dataDir), fs.readdirSync(restoreRoot(dataDir)).find((f) => f.startsWith('rollback-'))!);
    stageRestore(dataDir, NAME, { id: adminId, name: 'Sam' });
    await stop(await start(dataDir));
    await stop(await start(dataDir));
    expect(fs.existsSync(db(rollback))).toBe(true);
    // Back to the data as it was, with the restore command.
    const back = await restoreFiles({ source: rollback, dataDir });
    expect(back.members).toBe(1);
    expect(fs.readFileSync(path.join(dataDir, PHOTO))).toEqual(fs.readFileSync(path.join(live, PHOTO)));
    const kept = path.join(back.kept!, 'restore', path.basename(rollback));
    expect(fs.existsSync(kept)).toBe(true);

    fs.mkdirSync(restoreRoot(dataDir), { recursive: true });
    const old = path.join(restoreRoot(dataDir), 'rollback-old');
    fs.mkdirSync(old);
    fs.utimesSync(old, new Date(Date.now() - 8 * 86_400_000), new Date(Date.now() - 8 * 86_400_000));
    await stop(await start(dataDir));
    expect(fs.existsSync(old)).toBe(false);
  });

  it('refuses without stopping Homewick when the photos or documents are on another disk', async () => {
    const { app, dataDir } = await household(true);
    let restarts = 0;
    backupControl(app).restart = () => void restarts++;
    const ask = async () => app.inject({ method: 'POST', url: '/api/admin/backups/restore', headers: { cookie }, payload: { name: NAME, parentPin: TEST_PIN } });
    const statSync = fs.statSync;
    for (const dir of ['photos', 'attachments']) {
      vi.spyOn(fs, 'statSync').mockImplementation(((p: fs.PathLike, o?: fs.StatSyncOptions) => {
        const st = statSync(p, o);
        if (st && String(p) === path.join(dataDir, dir)) st.dev = Number(st.dev) + 1;
        return st;
      }) as typeof fs.statSync);
      const res = await ask();
      vi.restoreAllMocks();
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toMatch(new RegExp(`^The ${dir} folder is on a disk of its own.*"If photos are on a disk of their own" in docs/BACKUP.md`));
    }
    // A link to a disk that isn't attached.
    fs.renameSync(path.join(dataDir, 'photos'), path.join(dataDir, 'elsewhere'));
    fs.symlinkSync(path.join(dataDir, 'not-attached'), path.join(dataDir, 'photos'));
    expect((await ask()).json().message).toMatch(/^The photos folder is on a disk of its own/);
    await new Promise((r) => setTimeout(r, 700));
    expect(restarts).toBe(0);
    expect(fs.existsSync(restoreRoot(dataDir))).toBe(false);
    // A link to a folder on the same disk can be moved like any other.
    fs.rmSync(path.join(dataDir, 'photos'));
    fs.symlinkSync(path.join(dataDir, 'elsewhere'), path.join(dataDir, 'photos'));
    expect((await ask()).statusCode).toBe(200);
  });

  it('deletes the replaced data after 7 days without a restart, with nightly backups off, but not while a restore waits', async () => {
    const { app, dataDir } = await household(true);
    const day = 86_400_000;
    const make = (name: string, days: number) => {
      const dir = path.join(restoreRoot(dataDir), name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'homewick.db'), 'the household before');
      fs.utimesSync(dir, new Date(Date.now() - days * day), new Date(Date.now() - days * day));
      return dir;
    };
    const old = make('rollback-old', 8);
    const newer = [make('rollback-a', 6), make('rollback-b', 0)];
    expect((await app.inject({ method: 'PUT', url: '/api/admin/backups/settings', headers: { cookie }, payload: { enabled: false, parentPin: TEST_PIN } })).statusCode).toBe(200);
    stageRestore(dataDir, NAME, { id: adminId, name: 'Sam' });
    await backupControl(app).tick();
    expect(fs.existsSync(old)).toBe(true);
    fs.rmSync(path.join(restoreRoot(dataDir), 'pending.json'));
    await backupControl(app).tick();
    expect([old, ...newer].map((d) => fs.existsSync(d))).toEqual([false, true, true]);
    await backupControl(app).tick(new Date(Date.now() + 2 * day));
    expect(newer.map((d) => fs.existsSync(d))).toEqual([false, true]);
  });

  it('really stops, with an exit code that Docker and systemd start it again for, while a phone is connected', async () => {
    const { app, dataDir } = await household(true);
    await stop(app);
    const env = { ...process.env, DATA_DIR: dataDir, PORT: '0', HOST: '127.0.0.1', LOG_LEVEL: 'info', NODE_ENV: 'production', HOMEWICK_RESTORE_IN_APP: '1', HOMEWICK_DISABLE_JOBS: '1', VITEST: undefined, BACKUP_DIR: undefined };
    const run = () => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: SERVER, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      const port = new Promise<number>((resolve, reject) => {
        const read = (b: Buffer) => {
          out += b.toString();
          const m = /listening at http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
          if (m) resolve(Number(m[1]));
        };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        child.on('exit', () => reject(new Error(out)));
      });
      const exit = new Promise<number | null>((resolve) => child.on('exit', resolve));
      return { child, port, exit };
    };
    const first = run();
    try {
      const at = `http://127.0.0.1:${await first.port}`;
      const stream = http.get(`${at}/api/stream`, { headers: { cookie } });
      stream.on('error', () => undefined);
      const connected = await new Promise<http.IncomingMessage>((resolve) => stream.on('response', resolve));
      connected.on('error', () => undefined).resume();
      expect(connected.statusCode).toBe(200);
      const res = await fetch(`${at}/api/admin/backups/restore`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: NAME, parentPin: TEST_PIN }) });
      expect(res.status, await res.text()).toBe(200);
      expect(await first.exit).toBe(75);
    } finally {
      first.child.kill('SIGKILL');
    }
    const second = run(); // the restart policy
    try {
      await second.port;
      expect(readHistory(dataDir)[0]).toMatchObject({ state: 'restored' });
    } finally {
      second.child.kill('SIGKILL');
      await second.exit;
    }
  });

  it('compose.yaml and the systemd service switch it on beside their restart policy, and the guides say how', () => {
    const read = (f: string) => fs.readFileSync(path.join(SERVER, '..', f), 'utf8');
    const compose = read('compose.yaml');
    expect(compose).toMatch(/\n {4}restart: unless-stopped\n/);
    expect(compose).toContain('\n      HOMEWICK_RESTORE_IN_APP: "${HOMEWICK_RESTORE_IN_APP:-1}"\n');
    const service = read('deploy/homewick.service');
    expect(service).toMatch(/\nRestart=on-failure\n/);
    expect(service).toMatch(/\nEnvironment=HOMEWICK_RESTORE_IN_APP=1\n(?:[\s\S]*\n)?EnvironmentFile=/); // .env can switch it off
    for (const f of ['.env.example', 'docs/BACKUP.md', 'docs/INSTALL.md']) expect(read(f), f).toContain('HOMEWICK_RESTORE_IN_APP=1'.slice(0, f === 'docs/INSTALL.md' ? 23 : undefined));
    // The commands the app shows are the ones in the guide.
    expect(read('docs/BACKUP.md')).toContain(`\n${restoreCommand('/backups', '/data', true).replace('{backup}', NAME)}\n`);
  });

  it('writes commands that a shell reads as they are meant, whatever the folders are called', () => {
    const odd = "/mnt/Sam's disk/$(touch x)";
    for (const container of [true, false]) {
      const command = restoreCommand(`${odd}/backups`, `${odd}/data`, container, 'homewick').replace('{backup}', NAME);
      const script = `docker() { while [ "$1" != sh ] && [ $# -gt 0 ]; do shift; done; [ "$2" = -c ] && eval "$3"; :; }; sudo() { "$@"; }; env() { shift; "$@"; }; cd() { :; }; systemctl() { :; }; node() { printf '%s\\n' "$5"; }; chown() { printf '%s\\n' "$3"; }\n${command}`;
      const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', cwd: folder() });
      expect(r.stdout.trim().split('\n'), r.stderr).toEqual([`${odd}/backups/${NAME}`, `${odd}/data`]);
    }
  });
});

/* ───────────────────────────── By hand ───────────────────────────── */

describe('restoring by hand', () => {
  let dataDir: string;
  let before: Record<string, string>;
  let good: string; // a copy of a data folder, without a manifest
  const whole = /^$/;
  const refused = async (source: string, message: RegExp) => {
    const err = await restoreFiles({ source, dataDir }).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RestoreRefused);
    expect((err as Error).message).toMatch(message);
    expect(snapshot(dataDir, whole)).toEqual(before);
  };
  const tarOf = (dir: string, ...args: string[]) => {
    const file = path.join(folder(), 'homewick.tar.gz');
    expect(spawnSync('tar', ['czf', file, ...args, '-C', dir, '.']).status).toBe(0);
    return file;
  };
  /** The data folder as a restore of `source` that nothing goes wrong with leaves it. */
  const restoredFrom = async (source: string) => {
    const target = copyOf(live);
    await restoreFiles({ source, dataDir: target });
    return snapshot(target, new RegExp(`^${BEFORE_RESTORE}`));
  };
  beforeAll(() => {
    good = copyOf(backup);
    for (const f of ['manifest.json', 'verified.json', 'README.txt']) fs.rmSync(path.join(good, f));
  });
  beforeEach(() => {
    dataDir = copyOf(live);
    before = snapshot(dataDir, whole);
  });

  it('a .tar.gz cut short anywhere is refused', async () => {
    const file = tarOf(good);
    const bytes = fs.readFileSync(file);
    for (const size of [1, 10, 100, bytes.length * 0.1, bytes.length * 0.5, bytes.length * 0.9, bytes.length - 9, bytes.length - 1]) {
      fs.writeFileSync(file, bytes.subarray(0, Math.floor(size)));
      await refused(file, /can't be unpacked/);
    }
  });

  it('a .tar.gz with a flipped byte is refused, or the byte made no difference', async () => {
    const file = tarOf(good);
    const bytes = fs.readFileSync(file);
    const wanted = await restoredFrom(file);
    let refusals = 0;
    for (let i = 0; i < 40; i++) {
      const b = Buffer.from(bytes);
      const at = i < 12 ? i : Math.floor((i / 40) * bytes.length);
      b[at] = b[at]! ^ 0x55;
      fs.writeFileSync(file, b);
      const target = copyOf(live);
      const done = await restoreFiles({ source: file, dataDir: target }).then(() => true, (err: unknown) => {
        expect(err).toBeInstanceOf(RestoreRefused);
        return false;
      });
      if (done) expect(snapshot(target, new RegExp(`^${BEFORE_RESTORE}`))).toEqual(wanted);
      else {
        refusals++;
        expect(snapshot(target, whole)).toEqual(before);
      }
    }
    expect(refusals).toBeGreaterThan(25);
  });

  it('a damaged copy of one of Homewick’s own backups is refused, as a folder and as an archive', async () => {
    // Nothing is wrong with the files themselves in these, so they are restored. What they replace is kept, as always.
    const sound = [
      'the manifest is missing', // an ordinary copy of a data folder
      'the manifest names a file over the database', // the manifest is only compared with, never copied by
      'the database is from a newer Homewick, though the manifest says otherwise', // Homewick says so when it starts
    ];
    for (const [what, damage] of Object.entries(DAMAGE)) {
      const copy = copyOf(backup);
      await damage(copy);
      for (const source of [copy, tarOf(copy)]) {
        if (!sound.includes(what)) {
          await refused(source, /./);
          continue;
        }
        const target = copyOf(live);
        const { kept } = await restoreFiles({ source, dataDir: target });
        expect(snapshot(kept!, whole), what).toEqual(before);
        expect(rows(target), what).toEqual(rows(copy));
      }
    }
  });

  it('an archive that would unpack to more than there is room for is refused before it is unpacked', async () => {
    const copy = copyOf(good);
    const bomb = path.join(copy, 'photos', 'bomb.jpg');
    fs.writeFileSync(bomb, '');
    fs.truncateSync(bomb, 2 ** 40); // a terabyte of nothing, in a file of a few hundred kilobytes
    const file = tarOf(copy, '--sparse');
    expect(fs.statSync(file).size).toBeLessThan(5_000_000);
    await refused(file, /There isn't room.*It needs about/);
    await refused(copy, /There isn't room.*It needs about/);
    // And when the disk fills up all the same.
    vi.spyOn(fs.promises, 'cp').mockRejectedValue(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }));
    await refused(good, /There isn't room/);
  });

  it('says how many photos and documents are missing or empty, and restores the rest', async () => {
    const copy = copyOf(good);
    fs.truncateSync(path.join(copy, PHOTO), 0);
    const done = await restoreFiles({ source: copy, dataDir });
    expect(done.warnings).toEqual([expect.stringMatching(/^1 of the 1 photos .* is not in the backup or is empty/)]);
    expect(snapshot(done.kept!, whole)).toEqual(before);
  });

  it('says what to do when the photos are a disk of their own, which can’t be moved', async () => {
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from) === path.join(dataDir, 'photos')) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      rename(from, to);
    });
    await refused(good, /EBUSY.*"If photos are on a disk of their own" in docs\/BACKUP\.md/);
    expect(fs.readFileSync(path.join(SERVER, '..', 'docs/BACKUP.md'), 'utf8')).toContain('\n### If photos are on a disk of their own\n');
  });

  it('a file where a folder belongs is refused', async () => {
    const copy = copyOf(good);
    fs.rmSync(path.join(copy, 'photos'), { recursive: true });
    fs.writeFileSync(path.join(copy, 'photos'), 'not a folder');
    await refused(copy, /photos in that backup is a file/);
  });

  it('notes of a restore inside the backup can’t reach anything outside it, or start another restore', async () => {
    const victim = folder();
    fs.writeFileSync(path.join(victim, 'homewick.db'), 'somebody’s');
    const copy = copyOf(good);
    const rel = path.relative(copy, victim);
    for (const kept of [rel, '..', `${BEFORE_RESTORE}/../${rel}`]) {
      fs.writeFileSync(path.join(copy, '.restore-swap.json'), JSON.stringify({ kept, staging: '.restore-x', leaving: ['homewick.db'], arriving: ['photos'] }));
      await refused(copy, /made while a restore was under way/);
    }
    fs.rmSync(path.join(copy, '.restore-swap.json'));
    fs.mkdirSync(path.join(copy, 'restore'));
    fs.writeFileSync(path.join(copy, 'restore', 'applying.json'), JSON.stringify({ rollback: victim }));
    await refused(copy, /made while a restore was under way/);
    fs.rmSync(path.join(copy, 'restore', 'applying.json'));
    fs.writeFileSync(path.join(copy, 'restore', 'pending.json'), JSON.stringify({ id: 'x', backupName: NAME, requestedBy: { id: 'x', name: 'x' } }));
    await restoreFiles({ source: copy, dataDir });
    expect(fs.existsSync(path.join(dataDir, 'restore', 'pending.json'))).toBe(false);
    expect(fs.readFileSync(path.join(victim, 'homewick.db'), 'utf8')).toBe('somebody’s');
  });

  it('a power cut at any moment, and another while putting things right, leaves the old data or the new, never a mixture', async () => {
    const wanted = await restoredFrom(good);
    const ignore = new RegExp(`^(${BEFORE_RESTORE}|\\.restore-)`);
    let cut = true;
    let undone = 0;
    let finished = 0;
    for (let at = 0; cut; at++) {
      const dir = copyOf(live);
      cut = await cutPowerAt(at, () => restoreFiles({ source: good, dataDir: dir }));
      for (let again = 0, cutAgain = true; cutAgain; again++) {
        const next = copyOf(dir);
        cutAgain = await cutPowerAt(again, () => undoInterruptedSwap(next, log));
        undoInterruptedSwap(next, log); // the next start
        const now = snapshot(next, ignore);
        const isNew = now['homewick.db'] === wanted['homewick.db'];
        expect(now, `power cut at ${at}, then at ${again}`).toEqual(isNew ? wanted : before);
        if (isNew) {
          finished++;
          const kept = fs.readdirSync(next).filter((f) => f.startsWith(BEFORE_RESTORE));
          expect(kept).toHaveLength(1);
          expect(snapshot(path.join(next, kept[0]!), whole)).toEqual(before);
        } else undone++;
      }
    }
    expect(undone).toBeGreaterThan(20);
    expect(finished).toBeGreaterThan(0);
  });

  it('undoes an earlier restore that was cut short before it starts, so what it keeps is the household’s own data', async () => {
    // By hand…
    const byHand = await cutPowerWhenEmpty(() => copyOf(live), (d) => restoreFiles({ source: good, dataDir: d }));
    const done = await restoreFiles({ source: good, dataDir: byHand });
    expect(snapshot(done.kept!, /^\.restore-/)).toEqual(before);
    // …and from Settings.
    const data = snapshot(staged().dataDir);
    const other = await cutPowerWhenEmpty(() => staged().dataDir, (d) => apply(d, path.dirname(backup)));
    expect(snapshot((await restoreFiles({ source: good, dataDir: other })).kept!)).toEqual(data);
  });

  it.skipIf(process.getuid?.() !== 0)('run as root, gives the files to the owner of the data folder', async () => {
    fs.chownSync(dataDir, 1000, 1000);
    const done = await restoreFiles({ source: tarOf(good), dataDir });
    for (const f of ['', 'homewick.db', PHOTO]) expect(fs.statSync(path.join(dataDir, f)).uid, f).toBe(1000);
    expect(fs.statSync(done.kept!).uid).toBe(1000);
  });
});
