/**
 * Restoring a backup that is protected with a passphrase from Settings → Backups: it asks for the passphrase or the
 * recovery key, a wrong one changes nothing, nothing readable is ever left on the backup disk, what was typed is
 * never written down, and a power cut at any moment loses nothing.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import type { ActivityPage, BackupOverview, BackupProtectionSet } from '@homewick/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { cookieFrom, TEST_PIN } from '../test/helpers.js';
import { backupControl, scanBackups } from './backup.js';
import { PROTECTION_KEY, protectedNames, readProtectedHeader, readProtection, unlock } from './backup-protection.js';
import { applyPendingRestore, openProtected, readHistory, restoreRoot, stageRestore, undoInterruptedRestore } from './restore.js';
import { restoreFiles, RestoreRefused, undoInterruptedSwap } from './restore-files.js';
import { VERSION_KEY } from './upgrade.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

const FIRST = 'copper kettle windy harbour';
const SECOND = 'violet ladder morning ferry';
const PHOTO = path.join('photos', 'album1', 'p1.original.jpg');
const RESTORE = '/api/admin/backups/restore';
const log = { info: () => undefined, warn: () => undefined, error: () => undefined };

let root: string;
let live: string; // the household now, stopped
let backups: string; // its backup disk
let first: { name: string; recoveryKey: string }; // made with FIRST; `live` uses SECOND now
let cookie: string;
let adminId: string;
let migrations: string[];
let n = 0;
const apps: FastifyInstance[] = [];
const folder = () => {
  const d = path.join(root, `t${++n}`);
  fs.mkdirSync(d);
  return d;
};
const copyOf = (dir: string) => {
  const to = path.join(folder(), 'copy');
  fs.cpSync(dir, to, { recursive: true });
  return to;
};
const db = (dir: string) => path.join(dir, 'homewick.db');

async function start(dataDir: string, backupDir: string): Promise<{ app: FastifyInstance; restarts: () => number }> {
  vi.stubEnv('BACKUP_DIR', backupDir);
  const app = await buildApp({ dataDir, dbFile: db(dataDir), disableJobs: true, webDist: path.join(dataDir, 'no-web'), restoreInApp: true });
  apps.push(app);
  let restarts = 0;
  backupControl(app).restart = () => void restarts++;
  return { app, restarts: () => restarts };
}
const stop = async (app: FastifyInstance) => {
  apps.splice(apps.indexOf(app), 1);
  await app.close();
};
const send = async <T = any>(app: FastifyInstance, method: 'GET' | 'POST', url: string, payload?: unknown, as = cookie) => {
  const res = await app.inject({ method, url, payload: payload as object, headers: { cookie: as } });
  return { status: res.statusCode, body: res.json() as T };
};
const memberName = (dir: string) => {
  const d = new Database(db(dir));
  try {
    return (d.prepare('SELECT name FROM members').get() as { name: string }).name;
  } finally {
    d.close();
  }
};

/** Every file under `dir` with a checksum, without what restoring keeps for itself. */
function snapshot(dir: string, ignore: RegExp = /^restore(\/|$)/): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const rel = path.relative(dir, path.join(e.parentPath, e.name));
    if (!ignore.test(rel)) out[rel] = e.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, rel))).digest('hex') : 'folder';
  }
  return out;
}
/** Every small file under `dir`, for looking for things that must not be there. */
const texts = (dir: string) =>
  fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath, e.name), 'latin1')).join('\n');

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-open-'));
  live = folder();
  backups = folder();
  const { app } = await start(live, backups);
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { householdName: 'Protected Family', member: { name: 'Then', pin: TEST_PIN }, locationName: 'Bristol', latitude: 51.45, longitude: -2.58, timezone: 'Europe/London' },
  });
  cookie = cookieFrom(setup);
  adminId = (app.db.prepare('SELECT id FROM members').get() as { id: string }).id;
  migrations = (app.db.prepare('SELECT id FROM _migrations').all() as { id: string }[]).map((r) => r.id);
  fs.mkdirSync(path.join(live, path.dirname(PHOTO)), { recursive: true });
  fs.writeFileSync(path.join(live, PHOTO), 'the photo then '.repeat(10_000));
  fs.mkdirSync(path.join(live, 'attachments'), { recursive: true });
  fs.writeFileSync(path.join(live, 'attachments', 'a1.file'), 'a receipt');
  const set = (passphrase: string) => send<BackupProtectionSet>(app, 'POST', '/api/admin/backups/protection', { passphrase, parentPin: TEST_PIN });
  const { recoveryKey } = (await set(FIRST)).body;
  expect(await backupControl(app).run('manual')).toMatchObject({ state: 'verified' });
  first = { name: (await scanBackups(backups))[0]!.name, recoveryKey };
  // Since then: another name, another photo and another passphrase.
  app.db.prepare("UPDATE members SET name = 'Now'").run();
  await set(SECOND);
  await stop(app);
  fs.writeFileSync(path.join(live, PHOTO), 'the photo now');
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const a of apps.splice(0)) await a.close().catch(() => undefined);
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('restoring a protected backup from Settings', () => {
  it('needs its passphrase or recovery key: none, a wrong one or today’s changes nothing', async () => {
    const [dataDir, backupDir] = [copyOf(live), copyOf(backups)];
    const { app, restarts } = await start(dataDir, backupDir);
    const disk = snapshot(backupDir);
    const none = await send(app, 'POST', RESTORE, { name: first.name, parentPin: TEST_PIN });
    expect([none.status, none.body.error]).toEqual([400, 'passphrase_required']);
    for (const passphrase of ['not this one at all', SECOND]) {
      const wrong = await send(app, 'POST', RESTORE, { name: first.name, parentPin: TEST_PIN, passphrase });
      expect([wrong.status, wrong.body.error], passphrase).toEqual([403, 'wrong_passphrase']);
      expect(wrong.body.message).toBe("That isn't this backup's passphrase or recovery key. Nothing has been changed.");
    }
    // The PIN comes first: without it nobody can try passphrases.
    expect((await send(app, 'POST', RESTORE, { name: first.name, passphrase: FIRST })).body.error).toBe('parent_pin_required');
    await new Promise((r) => setTimeout(r, 700));
    expect(restarts()).toBe(0);
    expect(fs.existsSync(restoreRoot(dataDir))).toBe(false);
    expect(snapshot(backupDir)).toEqual(disk);
    expect((await send<BackupOverview>(app, 'GET', '/api/admin/backups')).body).toMatchObject({ running: null, homeRestore: { restoresUsed: 0 } });
    expect((await send<ActivityPage>(app, 'GET', '/api/activity?limit=50')).body.entries.filter((e) => e.action === 'restore-asked')).toEqual([]);
  });

  it.each(['passphrase', 'recovery key'])('is carried out at the next start with the %s, and leaves nothing readable behind', async (which) => {
    const [dataDir, backupDir] = [copyOf(live), copyOf(backups)];
    const { app } = await start(dataDir, backupDir);
    const disk = snapshot(backupDir);
    const typed = which === 'passphrase' ? FIRST : first.recoveryKey.toLowerCase().replaceAll('-', ' ');
    const asked = await send(app, 'POST', RESTORE, { name: first.name, parentPin: TEST_PIN, passphrase: typed });
    expect([asked.status, asked.body.restore?.state]).toEqual([200, 'pending']);

    // While it waits: the record holds neither what was typed nor the key it opens, and the readable copy is beside the data, for its owner only.
    const pending = JSON.parse(fs.readFileSync(path.join(restoreRoot(dataDir), 'pending.json'), 'utf8')) as { opened: string };
    expect(Object.keys(pending).sort()).toEqual(['backupName', 'id', 'opened', 'requestedAt', 'requestedBy']);
    expect(Object.keys((pending as unknown as { requestedBy: object }).requestedBy)).toEqual(['id', 'name']);
    expect(fs.statSync(path.join(restoreRoot(dataDir), pending.opened)).mode & 0o777).toBe(0o700);
    const key = (await unlock((await readProtectedHeader(path.join(backupDir, first.name)))!, typed))!.key;
    const everything = `${texts(dataDir)}\n${JSON.stringify(app.db.prepare('SELECT * FROM platform_activity').all())}`;
    for (const secret of [typed, first.recoveryKey, FIRST, SECOND]) expect(everything.includes(secret)).toBe(false);
    for (const enc of ['hex', 'base64'] as const) expect(fs.readFileSync(path.join(restoreRoot(dataDir), 'pending.json'), 'utf8')).not.toContain(key.toString(enc));
    expect(snapshot(backupDir)).toEqual(disk);
    await stop(app);

    const { app: restored } = await start(dataDir, backupDir);
    expect((restored.db.prepare('SELECT name FROM members').get() as { name: string }).name).toBe('Then');
    expect(fs.readFileSync(path.join(dataDir, PHOTO), 'utf8')).toMatch(/^the photo then/);
    expect(fs.readFileSync(path.join(dataDir, 'attachments', 'a1.file'), 'utf8')).toBe('a receipt');
    expect(fs.readdirSync(restoreRoot(dataDir)).sort()).toEqual(['history.json', expect.stringMatching(/^rollback-/)]);
    expect(snapshot(backupDir)).toEqual(disk);

    // New backups go on with the passphrase in use now, and the page says so.
    expect(await unlock(readProtectionOf(restored), SECOND)).not.toBeNull();
    expect(await unlock(readProtectionOf(restored), FIRST)).toBeNull();
    expect(readHistory(dataDir)[0]).toMatchObject({ state: 'restored', message: expect.stringMatching(/New backups are still protected with the passphrase in use before the restore\./) });
    // The key that came with the backup is gone from the file, not only from the table.
    await stop(restored);
    expect(fs.readFileSync(db(dataDir)).includes(Buffer.from(key.toString('base64')))).toBe(false);
  });

  it('gives the files back to whoever could read them, from Settings and with the command', async () => {
    const disk = copyOf(backups);
    for (const f of [`${db('.')}.enc`, `${PHOTO}.enc`]) fs.chmodSync(path.join(disk, first.name, f), 0o640);
    const modes = (dir: string) => [db(dir), path.join(dir, PHOTO)].map((f) => (fs.statSync(f).mode & 0o777).toString(8));
    const opened = await openProtected(path.join(disk, first.name), copyOf(live), FIRST);
    expect(modes((opened as { folder: string }).folder)).toEqual(['640', '640']);
    const dataDir = copyOf(live);
    await restoreFiles({ source: path.join(disk, first.name), dataDir, askPassphrase: async () => FIRST });
    expect(modes(dataDir)).toEqual(['640', '640']);
  });

  /** Puts an ordinary backup of the same name where the protected one was, with what is in it now readable. */
  async function replaceWithPlain(dataDir: string, backupDir: string, name: string): Promise<void> {
    const at = path.join(backupDir, name);
    const opened = await openProtected(at, dataDir, SECOND);
    const from = (opened as { folder: string }).folder;
    const manifest = JSON.parse(fs.readFileSync(path.join(from, 'manifest.json'), 'utf8')) as { database: { sha256: string } };
    fs.rmSync(at, { recursive: true });
    fs.cpSync(from, at, { recursive: true });
    fs.writeFileSync(path.join(at, 'verified.json'), JSON.stringify({ verifiedAt: new Date().toISOString(), sha256: manifest.database.sha256 }));
    fs.rmSync(from, { recursive: true });
  }

  it.each(['noted by name', 'made before names were noted'])('asks before restoring one that is no longer protected, %s', async (which) => {
    const [dataDir, backupDir] = [copyOf(live), copyOf(backups)];
    const { app, restarts } = await start(dataDir, backupDir);
    expect(protectedNames(app.db)).toContain(first.name);
    expect(await backupControl(app).run('manual')).toMatchObject({ state: 'verified' });
    const name = (await scanBackups(backupDir))[0]!.name;
    expect(protectedNames(app.db)).toContain(name);
    if (which !== 'noted by name') app.db.prepare("DELETE FROM backup_settings WHERE key = 'protected-backups'").run();
    await replaceWithPlain(dataDir, backupDir, name);

    const asked = await send(app, 'POST', RESTORE, { name, parentPin: TEST_PIN });
    expect([asked.status, asked.body.error]).toEqual([409, 'was_protected']);
    expect(asked.body.message).toMatch(/the copy in the backup folder is not protected/);
    await new Promise((r) => setTimeout(r, 700));
    expect(restarts()).toBe(0);
    const agreed = await send(app, 'POST', RESTORE, { name, parentPin: TEST_PIN, unprotected: true });
    expect([agreed.status, agreed.body.restore?.state]).toEqual([200, 'pending']);
  });

  it('does not test a plain copy of a backup that was made protected', async () => {
    const [dataDir, backupDir] = [copyOf(live), copyOf(backups)];
    const { app } = await start(dataDir, backupDir);
    expect(await backupControl(app).run('manual')).toMatchObject({ state: 'verified' });
    await replaceWithPlain(dataDir, backupDir, (await scanBackups(backupDir))[0]!.name);
    // The only other backup was made with the earlier passphrase, so there is nothing left to test.
    expect(await backupControl(app).restoreTest()).toBeNull();
  });

  it('refuses one whose date outside does not match what is inside', async () => {
    const [dataDir, backupDir] = [copyOf(live), copyOf(backups)];
    const { app, restarts } = await start(dataDir, backupDir);
    const file = path.join(backupDir, first.name, 'protected.json');
    const header = JSON.parse(fs.readFileSync(file, 'utf8')) as object;
    fs.writeFileSync(file, JSON.stringify({ ...header, createdAt: '2040-01-01T02:00:00.000Z' }));
    const asked = await send(app, 'POST', RESTORE, { name: first.name, parentPin: TEST_PIN, passphrase: FIRST });
    expect([asked.status, asked.body.error]).toEqual([409, 'not_restorable']);
    expect(asked.body.message).toMatch(/doesn't match what is inside it/);
    expect(fs.readdirSync(restoreRoot(dataDir))).toEqual([]);
    expect(restarts()).toBe(0);
  });

  it('says so when backups are not protected any more', async () => {
    const [dataDir, backupDir] = [copyOf(live), copyOf(backups)];
    const { app } = await start(dataDir, backupDir);
    await send(app, 'POST', '/api/admin/backups/protection/off', { parentPin: TEST_PIN });
    await send(app, 'POST', RESTORE, { name: first.name, parentPin: TEST_PIN, passphrase: FIRST });
    await stop(app);
    const { app: restored } = await start(dataDir, backupDir);
    expect(readProtection(restored.db)).toBeNull();
    expect(readHistory(dataDir)[0]!.message).toMatch(/New backups are still not protected with a passphrase\./);
  });

  it('is in the activity log for admins, once, whether it works or not', async () => {
    const [dataDir, backupDir] = [copyOf(live), copyOf(backups)];
    const actions = (app: FastifyInstance) =>
      (app.db.prepare("SELECT action, summary, member_id AS member, admin_only AS admins FROM platform_activity WHERE action LIKE '%restore%' ORDER BY at, id").all() as { action: string; summary: string; member: string; admins: number }[]);
    const { app } = await start(dataDir, backupDir);
    await send(app, 'POST', RESTORE, { name: first.name, parentPin: TEST_PIN, passphrase: FIRST });
    expect(actions(app)).toEqual([{ action: 'restore-asked', summary: `Asked to restore the backup ${first.name}`, member: adminId, admins: 1 }]);
    await stop(app);
    const failed = copyOf(dataDir);
    const { app: restored } = await start(dataDir, backupDir);
    expect(actions(restored)).toEqual([{ action: 'backup-restored', summary: `Restored the backup ${first.name}`, member: adminId, admins: 1 }]);
    // The copy is damaged before the restart: the household stays as it was, and so does its log.
    const { opened } = JSON.parse(fs.readFileSync(path.join(restoreRoot(failed), 'pending.json'), 'utf8')) as { opened: string };
    fs.truncateSync(path.join(restoreRoot(failed), opened, 'homewick.db'), 5000);
    const { app: same } = await start(failed, backupDir);
    expect(actions(same).map((a) => a.action)).toEqual(['restore-asked']);
    expect(readHistory(failed)[0]).toMatchObject({ state: 'failed' });
    expect(fs.readdirSync(restoreRoot(failed))).toEqual(['history.json']);
  });

  it('from an older Homewick: the backup made before updating it is protected with today’s passphrase', async () => {
    const [dataDir, backupDir] = [copyOf(live), copyOf(backups)];
    const { app } = await start(dataDir, backupDir);
    await send(app, 'POST', RESTORE, { name: first.name, parentPin: TEST_PIN, passphrase: FIRST });
    await stop(app);
    const { opened } = JSON.parse(fs.readFileSync(path.join(restoreRoot(dataDir), 'pending.json'), 'utf8')) as { opened: string };
    // As a backup from an older version would be: not yet updated, and with no passphrase set.
    const copy = path.join(restoreRoot(dataDir), opened);
    const older = new Database(db(copy));
    older.prepare('DELETE FROM backup_settings WHERE key = ?').run(PROTECTION_KEY);
    older.prepare("UPDATE backup_settings SET value = json_set(value, '$.version', '0.9.1') WHERE key = ?").run(VERSION_KEY);
    older.close();
    const file = path.join(copy, 'manifest.json');
    const m = JSON.parse(fs.readFileSync(file, 'utf8')) as { database: object; tables: Record<string, number> };
    Object.assign(m.database, { sha256: crypto.createHash('sha256').update(fs.readFileSync(db(copy))).digest('hex'), bytes: fs.statSync(db(copy)).size });
    m.tables.backup_settings! -= 1;
    fs.writeFileSync(file, JSON.stringify(m));

    const { app: restored } = await start(dataDir, backupDir);
    expect(readHistory(dataDir)[0]).toMatchObject({ state: 'restored' });
    const made = (await scanBackups(backupDir)).filter((b) => b.name !== first.name);
    expect(made.map((b) => [b.manifest.kind, b.keyId])).toEqual([['pre-upgrade', readProtectionOf(restored).keyId]]);
    expect(texts(backupDir)).not.toContain('SQLite format 3');
  });
});

const readProtectionOf = (app: FastifyInstance) => {
  const p = readProtection(app.db)!;
  return { keyId: p.id, slots: p.slots };
};

/* ───────────────────────────── Damage ───────────────────────────── */

describe('a protected backup that is damaged or tampered with', () => {
  const flip = (file: string, at: number) => {
    const b = fs.readFileSync(file);
    b[at] = b[at]! ^ 0xff;
    fs.writeFileSync(file, b);
  };
  const DAMAGE: Record<string, (dir: string) => void> = {
    'the database is cut short': (d) => fs.truncateSync(`${db(d)}.enc`, 70_000),
    'the database is empty': (d) => fs.truncateSync(`${db(d)}.enc`, 0),
    'the database is missing': (d) => fs.rmSync(`${db(d)}.enc`),
    'a bit of the database flipped': (d) => flip(`${db(d)}.enc`, 80_000),
    'a photo is missing': (d) => fs.rmSync(path.join(d, `${PHOTO}.enc`)),
    'a photo is cut short': (d) => fs.truncateSync(path.join(d, `${PHOTO}.enc`), 65_600),
    'a bit of a photo flipped': (d) => flip(path.join(d, `${PHOTO}.enc`), 100),
    'a document is passed off as a photo': (d) => fs.copyFileSync(path.join(d, 'attachments', 'a1.file.enc'), path.join(d, `${PHOTO}.enc`)),
    'the manifest is missing': (d) => fs.rmSync(path.join(d, 'manifest.json.enc')),
    'the manifest is empty': (d) => fs.truncateSync(path.join(d, 'manifest.json.enc'), 0),
    'a bit of the manifest flipped': (d) => flip(path.join(d, 'manifest.json.enc'), 60),
    'a photo is a link to somewhere else': (d) => {
      const elsewhere = path.join(folder(), 'private.enc');
      fs.renameSync(path.join(d, `${PHOTO}.enc`), elsewhere);
      fs.symlinkSync(elsewhere, path.join(d, `${PHOTO}.enc`));
    },
    'the lock on the key has been changed': (d) => {
      const file = path.join(d, 'protected.json');
      const h = JSON.parse(fs.readFileSync(file, 'utf8')) as { slots: { wrapped: string }[] };
      for (const s of h.slots) s.wrapped = Buffer.alloc(48, 7).toString('base64');
      fs.writeFileSync(file, JSON.stringify(h));
    },
    'its header is damaged': (d) => fs.truncateSync(path.join(d, 'protected.json'), 40),
    'its header is missing': (d) => fs.rmSync(path.join(d, 'protected.json')),
  };

  it('is refused when asked for: nothing changes and nothing readable is left', async () => {
    const [dataDir, backupDir] = [copyOf(live), folder()];
    const names = Object.keys(DAMAGE).map((_, i) => `homewick-backup-2026-11-${String(i + 1).padStart(2, '0')}-023000`);
    for (const [i, damage] of Object.values(DAMAGE).entries()) {
      fs.cpSync(path.join(backups, first.name), path.join(backupDir, names[i]!), { recursive: true });
      damage(path.join(backupDir, names[i]!));
    }
    const { app, restarts } = await start(dataDir, backupDir);
    for (const [i, what] of Object.keys(DAMAGE).entries()) {
      const res = await send(app, 'POST', RESTORE, { name: names[i], parentPin: TEST_PIN, passphrase: FIRST });
      expect([403, 404, 409], `${what}: ${JSON.stringify(res.body)}`).toContain(res.status);
      expect(res.body.message, what).toMatch(/^That (backup |isn't this backup's)/);
      expect(fs.existsSync(restoreRoot(dataDir)) ? fs.readdirSync(restoreRoot(dataDir)) : [], what).toEqual([]);
    }
    await new Promise((r) => setTimeout(r, 700));
    expect(restarts()).toBe(0);
    expect((app.db.prepare('SELECT name FROM members').get() as { name: string }).name).toBe('Now');
  });

  it('is refused by the restore command too, as a folder and as a .tar.gz: the data stays exactly as it was', async () => {
    const dataDir = copyOf(live);
    const before = snapshot(dataDir, /^$/);
    const restore = (source: string) => restoreFiles({ source, dataDir, askPassphrase: async (wrong) => (wrong ? null : FIRST) });
    const pack = (dir: string) => {
      const file = path.join(folder(), 'backup.tar.gz');
      expect(spawnSync('tar', ['-czf', file, '-C', dir, '.']).status).toBe(0);
      return file;
    };
    for (const [what, damage] of Object.entries(DAMAGE)) {
      const dir = copyOf(path.join(backups, first.name));
      damage(dir);
      for (const source of [dir, pack(dir)]) {
        await expect(restore(source), what).rejects.toThrow(RestoreRefused);
        expect(snapshot(dataDir, /^$/), what).toEqual(before);
      }
    }
    // The archive itself: cut short, and with a few bytes changed.
    const whole = pack(path.join(backups, first.name));
    const short = path.join(folder(), 'short.tar.gz');
    fs.writeFileSync(short, fs.readFileSync(whole).subarray(0, Math.floor(fs.statSync(whole).size * 0.6)));
    const changed = path.join(folder(), 'changed.tar.gz');
    fs.copyFileSync(whole, changed);
    flip(changed, Math.floor(fs.statSync(whole).size / 2));
    for (const source of [short, changed]) {
      await expect(restore(source)).rejects.toThrow(RestoreRefused);
      expect(snapshot(dataDir, /^$/)).toEqual(before);
    }
    expect((await restore(whole)).kept).not.toBeNull();
  });

  it('is refused when there is no room, before anything is written', async () => {
    const dataDir = copyOf(live);
    vi.spyOn(fs, 'statfsSync').mockReturnValue({ bavail: 100, bsize: 4096 } as fs.StatsFs);
    expect(await openProtected(path.join(backups, first.name), dataDir, FIRST)).toMatchObject({ ok: false, message: expect.stringMatching(/There isn't room to restore that backup/) });
    expect(fs.existsSync(restoreRoot(dataDir))).toBe(false);
  });

  it('changes nothing if the decrypted copy is damaged, missing or not named properly at the restart', async () => {
    const cases: ((dataDir: string, opened: string) => void)[] = [
      (_, o) => fs.truncateSync(db(o), 5000),
      (_, o) => fs.rmSync(path.join(o, PHOTO)),
      (_, o) => fs.rmSync(o, { recursive: true }),
      (d) => {
        const file = path.join(restoreRoot(d), 'pending.json');
        fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), opened: '../photos' }));
      },
    ];
    for (const [i, damage] of cases.entries()) {
      const { dataDir, opened } = await staged();
      damage(dataDir, opened);
      const before = snapshot(dataDir);
      expect(await apply(dataDir), String(i)).toBeNull();
      expect(snapshot(dataDir)).toEqual(before);
      expect(readHistory(dataDir)[0]).toMatchObject({ state: 'failed' });
      expect(fs.readdirSync(restoreRoot(dataDir))).toEqual(['history.json']);
    }
  });
});

/** A household with a restore of the protected backup asked for, as it is when Homewick starts again. */
let made: string | null = null;
async function staged(): Promise<{ dataDir: string; opened: string }> {
  if (!made) {
    made = copyOf(live);
    const o = await openProtected(path.join(backups, first.name), made, FIRST);
    if (!o?.ok) throw new Error('not opened');
    stageRestore(made, first.name, { id: adminId, name: 'Now' }, o.folder);
  }
  const dataDir = copyOf(made);
  const { opened } = JSON.parse(fs.readFileSync(path.join(restoreRoot(dataDir), 'pending.json'), 'utf8')) as { opened: string };
  return { dataDir, opened: path.join(restoreRoot(dataDir), opened) };
}
const apply = (dataDir: string) => applyPendingRestore({ dataDir, dbFile: db(dataDir), backupDir: backups, knownMigrations: migrations, cloud: false, enabled: true, log });

/* ───────────────────────────── Power ───────────────────────────── */

type AnyFn = (...args: any[]) => unknown;
const WRITES: [object: Record<string, AnyFn>, names: string[]][] = [
  [fs as never, ['renameSync', 'rmSync', 'rmdirSync', 'mkdirSync', 'mkdtempSync', 'writeFileSync']],
  [fs.promises as never, ['rename', 'rm', 'mkdir', 'copyFile', 'writeFile', 'mkdtemp', 'open']],
];
/** Run `job`, and cut the power at the `at`th change to the disk. Returns whether it came to that. */
async function cutPowerAt(at: number, job: () => unknown): Promise<boolean> {
  let left = at;
  const undo = WRITES.flatMap(([object, names]) =>
    names.map((name) => {
      const real = object[name]!;
      object[name] = (...args) => {
        if (left-- > 0) return real.apply(object, args);
        throw new Error('the power is off');
      };
      return () => (object[name] = real);
    }),
  );
  try {
    await job();
  } catch {
    /* the power went */
  } finally {
    undo.forEach((u) => u());
  }
  return left < 0;
}

describe('when the power fails', () => {
  it('while the backup is being decrypted, the next start removes the copy and changes nothing else', async () => {
    for (let at = 0, cut = true; cut; at++) {
      const dataDir = copyOf(live);
      const before = snapshot(dataDir);
      cut = await cutPowerAt(at, () => openProtected(path.join(backups, first.name), dataDir, FIRST));
      expect(await apply(dataDir)).toBeNull();
      expect(snapshot(dataDir), String(at)).toEqual(before);
      if (fs.existsSync(restoreRoot(dataDir))) expect(fs.readdirSync(restoreRoot(dataDir)), String(at)).toEqual([]);
    }
  });

  it('at any moment of the restore command, the next start finds the old data or the new, never a mixture', async () => {
    const goal = copyOf(live);
    await restoreFiles({ source: path.join(backups, first.name), dataDir: goal, askPassphrase: async () => FIRST });
    const mine = /^(\.restore-|before-restore-)/;
    const [before, after] = [snapshot(live, mine), snapshot(goal, mine)];
    const disk = snapshot(backups);
    const ends = new Set<string>();
    for (let at = 0, cut = true; cut; at++) {
      const dataDir = copyOf(live);
      cut = await cutPowerAt(at, () => restoreFiles({ source: path.join(backups, first.name), dataDir, askPassphrase: async () => FIRST }));
      undoInterruptedSwap(dataDir, log);
      const now = snapshot(dataDir, mine);
      ends.add(now[PHOTO] === before[PHOTO] ? 'old' : 'new');
      expect(now, `power cut at ${at}`).toEqual(now[PHOTO] === before[PHOTO] ? before : after);
    }
    expect([...ends].sort()).toEqual(['new', 'old']);
    expect(snapshot(backups)).toEqual(disk);
  });

  it('at any moment of the restore, the household is put back and no decrypted copy stays', async () => {
    let moments = 0;
    for (let at = 0, cut = true; cut; at++) {
      const { dataDir } = await staged();
      const before = snapshot(dataDir);
      cut = await cutPowerAt(at, () => apply(dataDir));
      if (!cut) break;
      moments++;
      // The next start, itself cut short once, and then one that is not.
      await cutPowerAt(2, () => undoInterruptedRestore(dataDir, db(dataDir), log));
      undoInterruptedRestore(dataDir, db(dataDir), log);
      const carriedOut = await apply(dataDir);
      if (carriedOut) expect(at, 'only a request that had not been taken up yet is still carried out').toBe(0);
      else {
        expect(snapshot(dataDir), `power cut at ${at}`).toEqual(before);
        expect(memberName(dataDir)).toBe('Now');
        expect(readHistory(dataDir)[0]!.state).toBe('failed');
      }
      expect(fs.readdirSync(restoreRoot(dataDir)).filter((f) => f.startsWith('opened-') || f === 'applying.json').length, String(at)).toBe(carriedOut ? 1 : 0);
    }
    expect(moments).toBeGreaterThan(10);
  });
});
