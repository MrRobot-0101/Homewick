/**
 * Backups protected with a passphrase: nothing readable is left on the backup disk, everything that runs with nobody
 * there still works, and a backup opens with the passphrase or the recovery key and with nothing else.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { backupPassphraseProblem, type BackupOverview, type BackupProtectionSet } from '@homewick/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { cookieFrom, TEST_PIN } from '../test/helpers.js';
import { backupControl, scanBackups, verifyBackup } from './backup.js';
import { DamagedFile, decryptFile, decryptTo, encryptFile, newProtection, PROTECTION_KEY, readProtectedHeader, readProtection, saveProtection, unlock } from './backup-protection.js';
import { restoreFiles, RestoreRefused } from './restore-files.js';
import { VERSION_KEY } from './upgrade.js';

vi.setConfig({ testTimeout: 60_000 });

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PASSPHRASE = 'copper kettle windy harbour';
const PHOTO = path.join('photos', 'album1', 'p1.original.jpg');
const SECRET_LIST = 'Surprise party for Granny';
const EARLIER_PASSPHRASE = expect.stringMatching(/^New backups will use the passphrase and recovery key that were in use when this backup was made\./);

const dirs: string[] = [];
const apps: FastifyInstance[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-protect-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const app of apps.splice(0)) await app.close().catch(() => undefined);
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function start(dataDir: string): Promise<FastifyInstance> {
  const app = await buildApp({ dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web') });
  apps.push(app);
  backupControl(app).tempRoot = tmp();
  return app;
}
async function stop(app: FastifyInstance): Promise<void> {
  apps.splice(apps.indexOf(app), 1);
  await app.close();
}

/** A household with a list and two files, whose backups go to a disk of their own. */
async function household() {
  const dataDir = tmp();
  const backupDir = tmp();
  vi.stubEnv('BACKUP_DIR', backupDir);
  const app = await start(dataDir);
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { householdName: 'Protected Family', member: { name: 'Alex', pin: TEST_PIN }, locationName: 'Bristol', latitude: 51.45, longitude: -2.58, timezone: 'Europe/London' },
  });
  expect(setup.statusCode).toBe(200);
  const cookie = cookieFrom(setup);
  const api = async <T = any>(method: 'GET' | 'POST', url: string, payload?: unknown, as = cookie) => {
    const res = await app.inject({ method, url, payload: payload as object, headers: { cookie: as } });
    return { status: res.statusCode, body: res.json() as T };
  };
  await api('POST', '/api/lists', { name: SECRET_LIST, kind: 'todo' });
  fs.mkdirSync(path.join(dataDir, path.dirname(PHOTO)), { recursive: true });
  fs.writeFileSync(path.join(dataDir, PHOTO), 'the photo itself '.repeat(20_000)); // several chunks
  fs.mkdirSync(path.join(dataDir, 'attachments'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'attachments', 'empty.file'), '');
  return { app, dataDir, backupDir, api, ctl: backupControl(app) };
}

const files = (dir: string) => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
const snapshot = (dir: string) => Object.fromEntries(files(dir).map((f) => [f, crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]));
const answer = (...typed: (string | null)[]) => async () => (typed.length ? typed.shift()! : null);
const listsIn = (dataDir: string) => {
  const db = new Database(path.join(dataDir, 'homewick.db'), { readonly: true });
  try {
    return (db.prepare('SELECT name FROM lists').all() as { name: string }[]).map((r) => r.name);
  } finally {
    db.close();
  }
};
const refused = async (dataDir: string, run: () => Promise<unknown>, message: RegExp) => {
  const before = snapshot(dataDir);
  const err = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(RestoreRefused);
  expect((err as Error).message).toMatch(message);
  expect(snapshot(dataDir)).toEqual(before);
  expect(fs.readdirSync(dataDir).filter((n) => n.startsWith('.restore-'))).toEqual([]);
};

describe('encrypted files', () => {
  const key = { id: 'k', key: crypto.randomBytes(32) };
  const read = async (file: string, rel = 'photos/a', k = key) => {
    const parts: Buffer[] = [];
    for await (const c of decryptFile(k, file, rel)) parts.push(c);
    return Buffer.concat(parts);
  };

  it('come back exactly, at every size around the edge of a chunk', async () => {
    const dir = tmp();
    for (const size of [0, 1, 65_535, 65_536, 65_537, 131_072, 200_000]) {
      const plain = crypto.randomBytes(size);
      fs.writeFileSync(path.join(dir, `${size}`), plain);
      await encryptFile(key, path.join(dir, `${size}`), path.join(dir, `${size}.enc`), 'photos/a');
      expect((await read(path.join(dir, `${size}.enc`))).equals(plain), String(size)).toBe(true);
    }
  });

  it('are refused when changed, cut short at any point, put in another order, renamed or opened with another key', async () => {
    const dir = tmp();
    const file = path.join(dir, 'f.enc');
    fs.writeFileSync(path.join(dir, 'f'), crypto.randomBytes(3 * 65_536));
    await encryptFile(key, path.join(dir, 'f'), file, 'photos/a');
    const whole = fs.readFileSync(file);
    const head = 40;
    const chunk = 65_536 + 16;
    const bad = (bytes: Buffer) => {
      fs.writeFileSync(file, bytes);
      return expect(read(file)).rejects.toBeInstanceOf(DamagedFile);
    };
    const flipped = (at: number) => {
      const b = Buffer.from(whole);
      b[at]! ^= 1;
      return b;
    };
    for (const at of [0, 20, head, head + chunk + 5, whole.length - 1]) await bad(flipped(at));
    for (const length of [0, 10, head, head + 5, head + chunk, head + 2 * chunk, whole.length - 1]) await bad(whole.subarray(0, length));
    await bad(Buffer.concat([whole, Buffer.from('more')]));
    await bad(Buffer.concat([whole.subarray(0, head), whole.subarray(head + chunk, head + 2 * chunk), whole.subarray(head, head + chunk), whole.subarray(head + 2 * chunk)]));
    fs.writeFileSync(file, whole);
    await expect(read(file, 'photos/b')).rejects.toBeInstanceOf(DamagedFile);
    await expect(read(file, 'photos/a', { id: 'k', key: crypto.randomBytes(32) })).rejects.toBeInstanceOf(DamagedFile);
    await expect(read(file)).resolves.toHaveLength(3 * 65_536);
  });

  it('take little memory, however big the file', async () => {
    const dir = tmp();
    const big = path.join(dir, 'big');
    fs.writeFileSync(big, '');
    fs.truncateSync(big, 96 * 1024 * 1024);
    // In a process of its own with 24 MB of JavaScript memory. Buffers live outside that, so their peak is measured.
    const script = `
      import { encryptFile, digestEncrypted } from ${JSON.stringify(path.join(SERVER, 'src/core/backup-protection.ts'))};
      const key = { id: 'k', key: Buffer.alloc(32, 7) };
      const before = process.memoryUsage().rss;
      await encryptFile(key, process.argv[1], process.argv[1] + '.enc', 'photos/a');
      const { bytes } = await digestEncrypted(key, process.argv[1] + '.enc', 'photos/a');
      console.log(JSON.stringify({ bytes, grew: process.resourceUsage().maxRSS * 1024 - before }));`;
    const r = spawnSync(process.execPath, ['--max-old-space-size=24', '--import', 'tsx', '--input-type=module', '-e', script, big], { cwd: SERVER, encoding: 'utf8' });
    expect(r.stderr).toBe('');
    const { bytes, grew } = JSON.parse(r.stdout) as { bytes: number; grew: number };
    expect(bytes).toBe(96 * 1024 * 1024);
    expect(grew).toBeLessThan(64 * 1024 * 1024);
  });
});

describe('the permissions of a decrypted file', () => {
  it('are those of the encrypted one, within the umask, and always let its owner write it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-mode-'));
    const before = process.umask(0o027);
    try {
      const k = { id: 'mode', key: crypto.randomBytes(32) };
      const [plain, sealed] = [path.join(dir, 'plain'), path.join(dir, 'sealed')];
      fs.writeFileSync(plain, 'the database');
      await encryptFile(k, plain, sealed, 'homewick.db');
      // A share or a USB disk may say anyone can read and write every file.
      for (const [given, wanted] of [[0o777, 0o640], [0o400, 0o600]] as const) {
        fs.chmodSync(sealed, given);
        const out = path.join(dir, `out-${given}`);
        await decryptTo(k, sealed, out, 'homewick.db', true);
        expect(fs.statSync(out).mode & 0o777, given.toString(8)).toBe(wanted);
      }
    } finally {
      process.umask(before);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the passphrase and the recovery key', () => {
  it('each open the backup key, however they are typed, and nothing else does', async () => {
    const { protection, recoveryKey } = await newProtection('Café kettle windy harbour');
    const header = { keyId: protection.id, slots: protection.slots };
    const opens = async (typed: string) => (await unlock(header, typed))?.key.equals(protection.key) ?? false;
    expect(await opens('Café kettle windy harbour')).toBe(true);
    expect(await opens('  Cafe\u0301 kettle windy harbour ')).toBe(true); // the same letters, as another keyboard sends them
    expect(recoveryKey).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(await opens(recoveryKey)).toBe(true);
    expect(await opens(recoveryKey.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l'))).toBe(true);
    for (const wrong of ['café kettle windy harbour', '', 'x', recoveryKey.slice(0, -1), recoveryKey.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))]) expect(await opens(wrong), wrong).toBe(false);
  });

  it('a passphrase that would be guessed quickly is refused', () => {
    for (const bad of ['', 'short', '           a', '123456789012', '2024 2025 2026', 'aaaaaaaaaaaaaaa', 'abababababababab']) expect(backupPassphraseProblem(bad), bad).toBeTruthy();
    expect(backupPassphraseProblem(PASSPHRASE)).toBeNull();
  });

  it('a header cannot ask for all the memory there is', async () => {
    const { protection } = await newProtection(PASSPHRASE);
    const slots = protection.slots.map((s) => ({ ...s, N: 2 ** 24 }));
    await expect(unlock({ keyId: protection.id, slots }, PASSPHRASE)).rejects.toThrow(/more memory/);
  });
});

describe('protected backups', () => {
  it('are off until an admin sets a passphrase, confirmed with their PIN', async () => {
    const { api, app, ctl, backupDir } = await household();
    expect((await api<BackupOverview>('GET', '/api/admin/backups')).body.protection).toEqual({ on: false, since: null });
    expect((await ctl.run('manual')).state).toBe('verified');
    const [plain] = await scanBackups(backupDir);
    expect(fs.existsSync(path.join(backupDir, plain!.name, 'homewick.db'))).toBe(true);

    const url = '/api/admin/backups/protection';
    expect((await api('POST', url, { passphrase: PASSPHRASE })).status).toBe(403);
    expect((await api('POST', url, { passphrase: PASSPHRASE, parentPin: '000000' })).status).toBe(401);
    expect((await api('POST', url, { passphrase: 'short', parentPin: TEST_PIN })).status).toBe(400);
    expect((await api('POST', url, { passphrase: PASSPHRASE, parentPin: TEST_PIN }, '')).status).toBe(401);
    expect(readProtection(app.db)).toBeNull();

    const set = await api<BackupProtectionSet>('POST', url, { passphrase: PASSPHRASE, parentPin: TEST_PIN });
    expect(set.status).toBe(200);
    expect(set.body.overview.protection).toEqual({ on: true, since: expect.any(String) });
    expect(set.body.overview.kept.map((b) => b.protection)).toEqual(['no']);
    // Neither secret is kept, and the recovery key is not shown again.
    const stored = (app.db.prepare('SELECT value FROM backup_settings WHERE key = ?').get(PROTECTION_KEY) as { value: string }).value;
    const later = JSON.stringify((await api('GET', '/api/admin/backups')).body);
    for (const secret of [PASSPHRASE, set.body.recoveryKey, set.body.recoveryKey.replaceAll('-', '')]) {
      expect(stored).not.toContain(secret);
      expect(later).not.toContain(secret);
    }
    expect(later).not.toContain((JSON.parse(stored) as { key: string }).key);

    expect((await api('POST', `${url}/off`, {})).status).toBe(403);
    expect(readProtection(app.db)).not.toBeNull();
    expect((await api<BackupOverview>('POST', `${url}/off`, { parentPin: TEST_PIN })).body.protection).toEqual({ on: false, since: null });
    expect(readProtection(app.db)).toBeNull();
  });

  it('leave nothing readable on the backup disk, at any moment', async () => {
    const { ctl, dataDir, backupDir } = await household();
    await ctl.protect(PASSPHRASE);
    // Every file written to the backup folder while the backup is made and checked, a deleted one included.
    const seen = new Set<string>();
    let watching = true;
    const watch = (async () => {
      while (watching) {
        try {
          for (const f of files(backupDir)) seen.add(path.basename(f));
        } catch {
          /* a folder was put in place while it was being looked at */
        }
        await new Promise((r) => setImmediate(r));
      }
    })();
    const run = await ctl.run('manual');
    watching = false;
    await watch;
    expect(run.state).toBe('verified');
    expect(run.fileCount).toBe(2);
    expect([...seen].filter((f) => !f.endsWith('.enc')).sort()).toEqual(['README.txt', 'protected.json', 'verified.json']);
    const [b] = await scanBackups(backupDir);
    const folder = path.join(backupDir, b!.name);
    expect(files(folder).map((f) => path.relative(folder, f)).sort()).toEqual(
      ['README.txt', 'attachments/empty.file.enc', 'homewick.db.enc', 'manifest.json.enc', 'photos/album1/p1.original.jpg.enc', 'protected.json', 'verified.json'].sort(),
    );
    const everything = Buffer.concat(files(folder).map((f) => fs.readFileSync(f)));
    for (const clue of [SECRET_LIST, 'Alex', 'the photo itself', 'SQLite format 3', 'pin_hash', PASSPHRASE]) expect(everything.includes(clue), clue).toBe(false);
    // Nor a copy left behind beside the data.
    expect(fs.readdirSync(dataDir).filter((n) => n.startsWith('.backup-work-'))).toEqual([]);
  });

  it('are checked: a damaged or missing file is found, and so is one the server has no key for', async () => {
    const { ctl, app, backupDir, dataDir } = await household();
    await ctl.protect(PASSPHRASE);
    await ctl.run('manual');
    const [b] = await scanBackups(backupDir);
    const folder = path.join(backupDir, b!.name);
    const open = { key: readProtection(app.db)!, workIn: dataDir };
    expect(await verifyBackup(folder, open)).toMatchObject({ ok: true, problems: [], checked: { files: 2 } });
    expect((await verifyBackup(folder)).problems.join()).toMatch(/needs its passphrase or recovery key/);
    for (const name of [`${PHOTO}.enc`, 'homewick.db.enc', 'manifest.json.enc']) {
      const file = path.join(folder, name);
      const whole = fs.readFileSync(file);
      const bytes = Buffer.from(whole);
      bytes[bytes.length - 20]! ^= 1;
      fs.writeFileSync(file, bytes);
      expect((await verifyBackup(folder, open)).ok, name).toBe(false);
      fs.rmSync(file);
      expect((await verifyBackup(folder, open)).problems.join(), name).toMatch(/missing|opened/);
      fs.writeFileSync(file, whole);
    }
    expect((await verifyBackup(folder, open)).ok).toBe(true);
  });

  it('share unchanged photos with the backup before, but never with one kept another way', async () => {
    const { ctl, backupDir } = await household();
    const inode = (name: string, suffix: string) => fs.statSync(path.join(backupDir, name, `${PHOTO}${suffix}`)).ino;
    const plain = (await ctl.run('manual')).name!;
    await ctl.protect(PASSPHRASE);
    // Looked at as each is made: only the first and the newest of a day are kept.
    const first = inode((await ctl.run('manual')).name!, '.enc');
    const second = (await ctl.run('manual')).name!;
    expect(inode(second, '.enc')).toBe(first);
    await ctl.protect('another passphrase entirely');
    const third = (await ctl.run('manual')).name!;
    expect(inode(third, '.enc')).not.toBe(first);
    ctl.unprotect();
    const last = await ctl.run('manual');
    expect(last.state).toBe('verified');
    expect(fs.readFileSync(path.join(backupDir, last.name!, PHOTO), 'utf8')).toContain('the photo itself');
    expect(fs.existsSync(path.join(backupDir, plain))).toBe(true);
  });

  it('need nobody there: the nightly backup, the weekly restoration test and retention carry on', async () => {
    const { ctl, api, backupDir, dataDir } = await household();
    await ctl.protect(PASSPHRASE);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-10T03:00:00Z') });
    try {
      for (const day of [10, 11, 18]) {
        vi.setSystemTime(new Date(`2026-06-${day}T03:00:00Z`));
        await ctl.tick(new Date());
      }
      const o = (await api<BackupOverview>('GET', '/api/admin/backups')).body;
      expect(o.health).toBe('ok');
      expect(o.kept.map((b) => [b.kind, b.state, b.protection])).toEqual(Array(3).fill(['nightly', 'verified', 'yes']));
      expect(o.lastRestoreTest).toMatchObject({ state: 'passed', backupName: o.kept[0]!.name, startedAt: expect.stringContaining('2026-06-18') });
      expect(o.lastRestoreTest!.message).toContain('2 files matched');
    } finally {
      vi.useRealTimers();
    }
    expect(fs.readdirSync(ctl.tempRoot!)).toEqual([]);
    expect(fs.readdirSync(dataDir).filter((n) => n.startsWith('.backup-work-'))).toEqual([]);
    const names = (await scanBackups(backupDir)).map((b) => b.name);
    expect(names).toHaveLength(3);
  });

  it('made with an earlier passphrase stay listed, and are not mistaken for ones the server can test', async () => {
    const { ctl, api } = await household();
    await ctl.protect(PASSPHRASE);
    await ctl.run('manual');
    await ctl.protect('another passphrase entirely');
    const o = (await api<BackupOverview>('GET', '/api/admin/backups')).body;
    expect(o.kept.map((b) => [b.state, b.protection])).toEqual([['verified', 'earlier']]);
    expect(await ctl.restoreTest()).toBeNull();
    const refusedTest = await api('POST', '/api/admin/backups/restore-test', {});
    expect(refusedTest.status).toBe(400);
    expect(JSON.stringify(refusedTest.body)).toContain('earlier passphrase');
    await ctl.run('manual');
    expect((await ctl.restoreTest())!.state).toBe('passed');
  });

  it('a setting that cannot be read stops the backup instead of making a readable one', async () => {
    const { ctl, app, api, backupDir } = await household();
    app.db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?)').run(PROTECTION_KEY, '{"id":"x"}');
    const run = await ctl.run('nightly');
    expect(run).toMatchObject({ state: 'failed', message: expect.stringContaining('Set the passphrase again') });
    expect(fs.readdirSync(backupDir)).toEqual([]);
    expect((await api<BackupOverview>('GET', '/api/admin/backups')).body.protection).toEqual({ on: true, since: null });
  });

  it('are what an update makes first, and the update goes ahead with nobody there', async () => {
    const { app, dataDir, backupDir, ctl } = await household();
    await ctl.protect(PASSPHRASE);
    app.db.prepare(`UPDATE backup_settings SET value = json_set(value, '$.version', '0.3.0') WHERE key = ?`).run(VERSION_KEY);
    await stop(app);
    fs.mkdirSync(path.join(dataDir, '.backup-work-cutoff')); // a backup that was cut off by the update
    await start(dataDir);
    const [b] = await scanBackups(backupDir);
    expect(b).toMatchObject({ verifiedAt: expect.any(String), manifest: { kind: 'pre-upgrade', label: expect.stringContaining('Before updating to') } });
    expect(b!.keyId).toBeTruthy();
    expect(files(path.join(backupDir, b!.name)).some((f) => f.endsWith('homewick.db'))).toBe(false);
    expect(fs.readdirSync(dataDir).filter((n) => n.startsWith('.backup-work-'))).toEqual([]);
    // The command docs/INSTALL.md gives for finding it when Homewick does not start.
    const command = /sh -c '(grep [^']*pre-upgrade[^']*)'/.exec(fs.readFileSync(path.join(SERVER, '../docs/INSTALL.md'), 'utf8'))![1]!;
    const found = spawnSync('sh', ['-c', command.replaceAll('/backups/', `${backupDir}/`)], { encoding: 'utf8' });
    expect(found.stdout.trim()).toBe(path.join(backupDir, b!.name, 'protected.json'));
  });

  it('Homewick Cloud has no passphrase to set, and ignores one that came with the data', async () => {
    const { app, dataDir, backupDir, ctl } = await household();
    await ctl.protect(PASSPHRASE);
    app.db.prepare(`UPDATE backup_settings SET value = json_set(value, '$.version', '0.3.0') WHERE key = ?`).run(VERSION_KEY);
    await stop(app);
    vi.stubEnv('HOMEWICK_CLOUD', '1');
    vi.stubEnv('HOMEWICK_INSTALLATION_ID', crypto.randomUUID());
    vi.stubEnv('HOMEWICK_SETUP_TOKEN', 'a-setup-code-of-enough-characters');
    vi.stubEnv('HOMEWICK_AI_GATEWAY_URL', 'https://ai.example.test');
    vi.stubEnv('HOMEWICK_AI_GATEWAY_TOKEN', 'x'.repeat(48));
    const cloud = await start(dataDir);
    expect((await backupControl(cloud).overview()).protection).toBeNull();
    expect((await backupControl(cloud).run('manual')).state).toBe('verified');
    const made = await scanBackups(backupDir);
    expect(made.map((b) => [b.manifest.kind, b.keyId])).toEqual([['manual', null], ['pre-upgrade', null]]);
  });
});

describe('restoring a protected backup', () => {
  /** A protected backup of a household, and another household to restore it into. */
  async function made() {
    const h = await household();
    const recoveryKey = await h.ctl.protect(PASSPHRASE);
    const name = (await h.ctl.run('manual')).name!;
    await stop(h.app);
    const dataDir = tmp();
    fs.writeFileSync(path.join(dataDir, 'homewick.db'), 'what is there now');
    return { source: path.join(h.backupDir, name), recoveryKey, dataDir };
  }

  it('with the passphrase or the recovery key, from the folder or a .tar.gz, and it stays protected afterwards', async () => {
    const { source, recoveryKey, dataDir } = await made();
    const tar = path.join(tmp(), 'copy.tar.gz');
    expect(spawnSync('tar', ['czf', tar, '-C', source, '.']).status).toBe(0);
    // The first replaces data that can't be read, so nobody can tell which passphrase was in use; the second, the first.
    const unreadable = expect.stringMatching(/^The data being replaced couldn't be read\. /);
    for (const [from, typed, warnings] of [[source, PASSPHRASE, [EARLIER_PASSPHRASE, unreadable]], [tar, recoveryKey, []]] as const) {
      const done = await restoreFiles({ source: from, dataDir, askPassphrase: answer('not it at all', typed) });
      expect(done).toMatchObject({ members: 1, warnings });
      expect(listsIn(dataDir)).toContain(SECRET_LIST);
      expect(fs.readFileSync(path.join(dataDir, PHOTO), 'utf8')).toBe('the photo itself '.repeat(20_000));
      expect(fs.readFileSync(path.join(dataDir, 'attachments', 'empty.file'))).toHaveLength(0);
      expect(fs.readdirSync(dataDir).filter((n) => !n.startsWith('before-restore-')).sort()).toEqual(['attachments', 'homewick.db', 'photos']);
    }
    const app = await start(dataDir);
    expect(readProtection(app.db)).not.toBeNull();
    const again = await backupControl(app).run('manual');
    expect((await readProtectedHeader(path.join(backupControl(app).dir, again.name!)))?.name).toBe(again.name);
  });

  it('with a wrong passphrase, or none, changes nothing', async () => {
    const { source, dataDir } = await made();
    const tar = path.join(tmp(), 'copy.tar.gz');
    expect(spawnSync('tar', ['czf', tar, '-C', source, '.']).status).toBe(0);
    for (const from of [source, tar]) {
      await refused(dataDir, () => restoreFiles({ source: from, dataDir, askPassphrase: answer('wrong', '', 'still wrong', PASSPHRASE) }), /isn't this backup's passphrase/);
      await refused(dataDir, () => restoreFiles({ source: from, dataDir, askPassphrase: answer(null) }), /is needed to restore it/);
      await refused(dataDir, () => restoreFiles({ source: from, dataDir }), /is needed to restore it/);
    }
  });

  it('that is damaged changes nothing, and a readable file slipped into it is not restored', async () => {
    const { source, dataDir } = await made();
    const ask = () => answer(PASSPHRASE);
    const with_ = (change: (copy: string) => void) => {
      const copy = path.join(tmp(), path.basename(source));
      fs.cpSync(source, copy, { recursive: true });
      change(copy);
      return copy;
    };
    const spoil = (file: string) => fs.truncateSync(file, fs.statSync(file).size - 1);
    const badPhoto = with_((c) => spoil(path.join(c, `${PHOTO}.enc`)));
    await refused(dataDir, () => restoreFiles({ source: badPhoto, dataDir, askPassphrase: ask() }), /damaged: photos\/album1/);
    await refused(dataDir, () => restoreFiles({ source: with_((c) => spoil(path.join(c, 'homewick.db.enc'))), dataDir, ignoreManifest: true, askPassphrase: ask() }), /damaged: homewick\.db/);
    await refused(dataDir, () => restoreFiles({ source: with_((c) => fs.rmSync(path.join(c, 'manifest.json.enc'))), dataDir, askPassphrase: ask() }), /manifest is missing/);
    await refused(dataDir, () => restoreFiles({ source: with_((c) => fs.rmSync(path.join(c, `${PHOTO}.enc`))), dataDir, askPassphrase: ask() }), /p1\.original\.jpg is missing/);
    await refused(dataDir, () => restoreFiles({ source: with_((c) => fs.writeFileSync(path.join(c, 'protected.json'), '{')), dataDir, askPassphrase: ask() }), /protected\.json is damaged/);
    const newer = with_((c) => fs.writeFileSync(path.join(c, 'protected.json'), JSON.stringify({ format: 'homewick-protected-backup', formatVersion: 2 })));
    await refused(dataDir, () => restoreFiles({ source: newer, dataDir, askPassphrase: ask() }), /newer Homewick/);

    const planted = with_((c) => fs.writeFileSync(path.join(c, 'photos', 'planted.jpg'), 'not ours'));
    await restoreFiles({ source: planted, dataDir, askPassphrase: ask() });
    expect(files(path.join(dataDir, 'photos')).map((f) => path.basename(f))).toEqual(['p1.original.jpg']);

    // The rest of a backup with a damaged photo can still be had, by asking for it.
    const done = await restoreFiles({ source: badPhoto, dataDir, ignoreManifest: true, askPassphrase: ask() });
    expect(done.warnings.join()).toMatch(/p1\.original\.jpg .*left out/);
    expect(listsIn(dataDir)).toContain(SECRET_LIST);
  });

  it('an older backup that is not protected needs no passphrase, and says new ones will not be protected', async () => {
    const h = await household();
    const plain = (await h.ctl.run('manual')).name!;
    await h.ctl.protect(PASSPHRASE);
    await stop(h.app);
    const asked = vi.fn(answer(null));
    const done = await restoreFiles({ source: path.join(h.backupDir, plain), dataDir: h.dataDir, askPassphrase: asked });
    expect(asked).not.toHaveBeenCalled();
    expect(done.warnings.join()).toMatch(/new ones will not be/);
  });

  it('says so when new backups will go back to a passphrase that has since been changed or switched off', async () => {
    const h = await household();
    await h.ctl.protect(PASSPHRASE);
    const name = (await h.ctl.run('manual')).name!;
    await stop(h.app);
    const byHand = path.join(tmp(), 'copy');
    fs.cpSync(h.dataDir, byHand, { recursive: true });
    const restore = (source: string) => restoreFiles({ source, dataDir: h.dataDir, askPassphrase: answer(PASSPHRASE) });
    const change = async (how: (ctl: typeof h.ctl) => unknown) => {
      const app = await start(h.dataDir);
      await how(backupControl(app));
      await stop(app);
    };
    // Nothing has changed, so there is nothing to say.
    expect((await restore(byHand)).warnings).toEqual([]);

    await change((ctl) => ctl.protect('another passphrase entirely'));
    const changed = await restore(byHand);
    expect(changed.warnings).toEqual([EARLIER_PASSPHRASE]);
    // What it says is so: the next backup opens with the first passphrase, and not with the one set since.
    await change(async (ctl) => {
      const header = (await readProtectedHeader(path.join(h.backupDir, (await ctl.run('manual')).name!)))!;
      expect(await unlock(header, PASSPHRASE)).not.toBeNull();
      expect(await unlock(header, 'another passphrase entirely')).toBeNull();
    });
    // Going back to the data that was replaced brings the later passphrase back, and says that too.
    expect((await restore(changed.kept!)).warnings).toEqual([EARLIER_PASSPHRASE]);

    await change((ctl) => ctl.unprotect());
    expect((await restore(path.join(h.backupDir, name))).warnings).toEqual([EARLIER_PASSPHRASE]);
  });

  it('says so when the backup brings a different key under the id of the one in use', async () => {
    const h = await household();
    await h.ctl.protect(PASSPHRASE);
    await stop(h.app);
    const copy = path.join(tmp(), 'copy');
    fs.cpSync(h.dataDir, copy, { recursive: true });
    const db = new Database(path.join(copy, 'homewick.db'));
    const mine = readProtection(db)!;
    saveProtection(db, { ...mine, key: Buffer.alloc(mine.key.length, 7) });
    db.close();
    const done = await restoreFiles({ source: copy, dataDir: h.dataDir });
    expect(done.warnings).toEqual([EARLIER_PASSPHRASE]);
  });

  it('from the command line, reads the passphrase from what is piped in and never repeats it', async () => {
    const { source, dataDir } = await made();
    const cli = (input: string) =>
      spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'restore', source], { cwd: SERVER, encoding: 'utf8', input, env: { ...process.env, DATA_DIR: dataDir, HOMEWICK_CLOUD: undefined } });
    const before = snapshot(dataDir);
    for (const input of ['', 'wrong wrong wrong\n']) {
      const r = cli(input);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('Nothing was restored, and your data is as it was.');
      expect(snapshot(dataDir)).toEqual(before);
    }
    const r = cli(`${PASSPHRASE}\n`);
    expect(r.stdout).toContain('Restored. Family members: 1.');
    expect(r.stdout + r.stderr).not.toContain(PASSPHRASE);
    expect(listsIn(dataDir)).toContain(SECRET_LIST);
  });
});

it('switching off overwrites the key in the database file', async () => {
  const file = path.join(tmp(), 'x.db');
  const db = new Database(file);
  db.exec('CREATE TABLE backup_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const { protection } = await newProtection(PASSPHRASE);
  saveProtection(db, protection);
  expect(fs.readFileSync(file).includes(protection.key.toString('base64'))).toBe(true);
  saveProtection(db, null);
  db.close();
  expect(fs.readFileSync(file).includes(protection.key.toString('base64'))).toBe(false);
});
