/**
 * Restoring a backup by hand. The first part runs the commands in docs/BACKUP.md and docs/INSTALL.md exactly as
 * written there, on a real household, with stand-ins for `docker`, `systemctl`, `sudo` and `chown`: a good backup
 * comes back, and a bad one leaves every file as it was. The second part is `restoreFiles` itself.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { TEST_PIN } from '../test/helpers.js';
import { authMigrations } from './auth.js';
import { makeVerifiedBackup, sha256File, verifyBackup } from './backup.js';
import { noteProtected } from './backup-protection.js';
import { runMigrations } from './db.js';
import { tarEntryHeader } from './export.js';
import { BEFORE_RESTORE, CARRIED, forTerminal, restoreFiles, RestoreRefused } from './restore-files.js';
import { settingsMigrations } from './settings.js';
import { VERSION_KEY } from './upgrade.js';

// Each documented command starts Homewick's command line for real, which is slow on a busy machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TAR = 'homewick-2026-12-06.tar.gz';
const BUILT_IN = 'homewick-backup-2026-12-07-023112';
const OWN = 'homewick-backup-2026-12-20-023000';
const PHOTO = path.join('photos', 'album1', 'p1.original.jpg');

let root: string; // everything below
let good: string; // a data folder as it was when the backup was made
let builtIn: string; // the same household as one of Homewick's own backups
let live: string; // the household now
let dataDir: string; // a copy of it for each test, to restore into
let n = 0;
/** A new, empty folder. */
const folder = () => {
  const d = path.join(root, `t${++n}`);
  fs.mkdirSync(d);
  return d;
};

/** Every path under `dir`, with a checksum of each file. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const full = path.join(e.parentPath, e.name);
    out[path.relative(dir, full)] = e.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') : 'folder';
  }
  return out;
}

const household = (dataDir: string): string => {
  const db = new Database(path.join(dataDir, 'homewick.db'), { readonly: true });
  try {
    return (db.prepare('SELECT name FROM members').get() as { name: string }).name;
  } finally {
    db.close();
  }
};

async function makeHousehold(name: string): Promise<string> {
  const dataDir = folder();
  const app = await buildApp({ dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web') });
  try {
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { householdName: 'Restore Family', member: { name, pin: TEST_PIN }, locationName: 'Bristol', latitude: 51.45, longitude: -2.58, timezone: 'Europe/London' },
    });
    expect(setup.statusCode).toBe(200);
    fs.mkdirSync(path.join(dataDir, path.dirname(PHOTO)), { recursive: true });
    fs.writeFileSync(path.join(dataDir, PHOTO), `${name}'s photo`);
    if (name === 'Before') await makeVerifiedBackup({ db: app.db, dataDir, backupDir: path.dirname(builtIn), kind: 'manual', localStamp: BUILT_IN.slice(-17) });
  } finally {
    await app.close();
  }
  return dataDir;
}

const tarOf = (dir: string, file: string, ...args: string[]) => expect(spawnSync('tar', ['czf', file, ...args, '-C', dir, '.']).status).toBe(0);

/** An uncompressed .tar of `dir` with one more entry, which `tar` itself would not write. type: 0 file, 1 hard link, 2 link. */
function tarWith(dir: string, file: string, name: string, type: '0' | '1' | '2', target = ''): void {
  const plain = `${file}.plain`;
  expect(spawnSync('tar', ['cf', plain, '-C', dir, '.']).status).toBe(0);
  const data = type === '0' ? Buffer.from('planted') : Buffer.alloc(0);
  const h = tarEntryHeader(name, data.length);
  h.write(type, 156, 1, 'ascii');
  h.write(target, 157, 100, 'utf8');
  h.write('        ', 148, 8, 'ascii');
  h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  const body = Buffer.alloc(data.length ? 512 : 0);
  data.copy(body);
  fs.writeFileSync(file, Buffer.concat([h, body, fs.readFileSync(plain)]));
  fs.rmSync(plain);
}

/** Backups that must not be restored, made at `file`. */
const BAD: Record<string, (file: string) => void> = {
  'a file cut short': (file) => {
    tarOf(good, file);
    fs.truncateSync(file, Math.floor(fs.statSync(file).size / 2));
  },
  'an empty file': (file) => fs.writeFileSync(file, ''),
  'a wrong file name': () => undefined,
  'an archive with no database': (file) => tarOf(path.join(good, 'photos'), file),
  'an archive with an entry outside it': (file) => tarWith(good, file, '../planted.txt', '0'),
};

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-by-hand-'));
  builtIn = path.join(folder(), BUILT_IN);
  good = await makeHousehold('Before');
  live = await makeHousehold('Now');
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

beforeEach(() => {
  // The household as it is now, with Homewick's own backups inside its data folder.
  dataDir = folder();
  fs.cpSync(live, dataDir, { recursive: true });
  fs.cpSync(builtIn, path.join(dataDir, 'backups', OWN), { recursive: true });
});

/* ───────────────────────────── The documented commands ───────────────────────────── */

/** The shell commands under a heading of a docs page (and its sub-heading, if named), in order. */
function commands(doc: string, heading: string, sub?: string): string[] {
  let text = fs.readFileSync(path.join(SERVER, '../docs', doc), 'utf8');
  for (const h of [`\n${heading}\n`, ...(sub ? [`\n${sub}\n`] : [])]) {
    expect(text).toContain(h);
    text = text.slice(text.indexOf(h) + h.length);
    const level = h.trim().split(' ')[0]!;
    text = text.split(new RegExp(`\\n#{1,${level.length}} `))[0]!;
  }
  return [...text.matchAll(/```sh\n([\s\S]*?)```/g)].map((m) => m[1]!);
}

/**
 * Run a block as a person would paste it, with `archives` as the folder their backup file is in. The stand-ins
 * only stop, start and change owners on paper; everything else (tar, find, cp, node) is real.
 */
function paste(block: string, archives: string): { output: string; calls: string } {
  const bin = folder();
  const calls = path.join(bin, 'calls');
  fs.writeFileSync(calls, '');
  const standIn = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  standIn('systemctl', `echo "$@" >> '${calls}'`);
  standIn('chown', `echo "chown $@" >> '${calls}'`);
  standIn('sudo', 'exec "$@"');
  // `docker compose run … homewick <command>`: the command, run in the server's folder, with the container's paths.
  standIn(
    'docker',
    `if [ "$2" != run ]; then echo "$2 $3" >> '${calls}'; exit 0; fi
while [ "$1" != homewick ]; do shift; done
[ "$2 $3" = "sh -c" ] || exit 99
cd '${SERVER}'
export DATA_DIR='${dataDir}'
exec sh -c "$(printf '%s' "$4" | sed -e 's#/backups/#${path.dirname(builtIn)}/#g' -e 's#/backup/#${archives}/#g' -e 's#/data#${dataDir}#g')"`,
  );
  const script = block
    .replaceAll(`/var/lib/homewick/data/backups/${BUILT_IN}`, builtIn)
    .replaceAll('/var/lib/homewick/data', dataDir)
    .replaceAll('/opt/homewick/server', SERVER)
    .replaceAll('/home/pi/', `${archives}/`)
    .replaceAll('homewick-backup-2026-12-08-101500', BUILT_IN);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, DATA_DIR: undefined, HOMEWICK_CLOUD: undefined };
  const r = spawnSync('sh', ['-c', script], { cwd: archives, encoding: 'utf8', env });
  return { output: r.stdout + r.stderr, calls: fs.readFileSync(calls, 'utf8') };
}

const RESTORING: [route: string, block: () => string][] = [
  ['Docker', () => commands('BACKUP.md', '## Restoring', '### Docker')[0]!],
  ['Node.js', () => commands('BACKUP.md', '## Restoring', '### Node.js and systemd')[0]!],
];

describe('the documented restore commands', () => {
  for (const [route, block] of RESTORING) {
    it(`${route}: a good .tar.gz comes back, and Homewick's own backups and the replaced data are kept`, async () => {
      const archives = folder();
      tarOf(good, path.join(archives, TAR));
      const own = snapshot(path.join(dataDir, 'backups'));
      const { output, calls } = paste(block(), archives);
      expect(output).toContain('Restored. Family members: 1.');
      expect(household(dataDir)).toBe('Before');
      expect(fs.readFileSync(path.join(dataDir, PHOTO), 'utf8')).toBe("Before's photo");
      expect(snapshot(path.join(dataDir, 'backups'))).toEqual(own);
      const kept = fs.readdirSync(dataDir).filter((f) => f.startsWith(BEFORE_RESTORE));
      expect(kept).toHaveLength(1);
      expect(output).toContain(kept[0]);
      expect(household(path.join(dataDir, kept[0]!))).toBe('Now');
      // Stopped first, owner put right, started last.
      expect(calls).toMatch(/^stop homewick\nchown -R \S+ \S+\nstart homewick\n$/);
      // And Homewick starts on it.
      const app = await buildApp({ dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web') });
      await app.close();
    });

    for (const [what, make] of Object.entries(BAD)) {
      it(`${route}: ${what} changes nothing`, () => {
        const archives = folder();
        make(path.join(archives, TAR));
        const before = snapshot(dataDir);
        const { output, calls } = paste(block(), archives);
        expect(snapshot(dataDir)).toEqual(before);
        expect(output).toContain('Nothing was restored, and your data is as it was.');
        expect(fs.existsSync(path.join(root, 'planted.txt'))).toBe(false);
        expect(calls).toMatch(/start homewick\n$/); // back up on the old data
      });
    }
  }

  it('Docker: a folder made without stopping Homewick is restored, and one with no database changes nothing', () => {
    const archives = folder();
    const block = commands('BACKUP.md', '## Restoring', '### Docker')[1]!;
    fs.mkdirSync(path.join(archives, 'latest'));
    const before = snapshot(dataDir);
    paste(block, archives);
    expect(snapshot(dataDir)).toEqual(before);
    fs.cpSync(good, path.join(archives, 'latest'), { recursive: true });
    paste(block, archives);
    expect(household(dataDir)).toBe('Before');
  });

  const ownBackup: [string, () => string][] = [
    ['Docker', () => commands('BACKUP.md', '## Restoring a built-in backup', '### Docker')[0]!],
    ['Node.js', () => commands('BACKUP.md', '## Restoring a built-in backup', '### Node.js and systemd')[0]!],
    ['going back to the previous version', () => commands('INSTALL.md', '### Going back to the previous version').find((b) => b.includes(' restore '))!],
  ];
  for (const [what, block] of ownBackup) {
    it(`one of Homewick's own backups, ${what}: restored without its manifest`, () => {
      paste(block(), folder());
      expect(household(dataDir)).toBe('Before');
      expect(fs.existsSync(path.join(dataDir, 'manifest.json'))).toBe(false);
      expect(fs.existsSync(path.join(dataDir, 'backups', OWN, 'manifest.json'))).toBe(true);
    });
  }

  it('no page tells anyone to empty the data folder', () => {
    const docs = path.join(SERVER, '../docs');
    for (const f of fs.readdirSync(docs).filter((x) => x.endsWith('.md'))) expect(fs.readFileSync(path.join(docs, f), 'utf8'), f).not.toMatch(/find \S+ -mindepth/);
  });
});

/* ───────────────────────────── restoreFiles ───────────────────────────── */

describe('restoreFiles', () => {
  const refused = async (source: string, message: RegExp, opts: { ignoreManifest?: boolean } = {}) => {
    const before = snapshot(dataDir);
    const err = await restoreFiles({ source, dataDir, ...opts }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RestoreRefused);
    expect((err as Error).message).toMatch(message);
    expect(snapshot(dataDir)).toEqual(before);
  };

  it('refuses links and entries that could reach outside the backup', async () => {
    const dir = folder();
    const outside = path.join(root, 'outside.txt');
    fs.writeFileSync(outside, 'private');
    const file = path.join(dir, 'x.tar');
    tarWith(good, file, '/planted.txt', '0');
    await refused(file, /points outside/);
    tarWith(good, file, 'attachments', '2', root);
    await refused(file, /has a link .*attachments/);
    tarWith(good, file, 'stolen.txt', '1', '../../outside.txt');
    await refused(file, /points outside|can't be unpacked/); // tar itself may leave the ../ out of its list
    expect(fs.statSync(outside).nlink).toBe(1);
    const copy = path.join(dir, 'copy');
    fs.cpSync(good, copy, { recursive: true });
    fs.symlinkSync(outside, path.join(copy, 'photos', 'link.jpg'));
    await refused(copy, /has a link .*photos\/link\.jpg/);
  });

  it('counts the size of every entry, however its owner is named, before unpacking', async () => {
    const owner = ['--owner=Sam and Jo/1 2 3:1000', '--group=home users:1000'];
    const file = path.join(folder(), 'x.tar.gz');
    tarOf(good, file, ...owner);
    expect((await restoreFiles({ source: file, dataDir })).members).toBe(1);

    // A file of nothing but a gap, larger than the space that is free: it takes no room until it is unpacked.
    const copy = folder();
    fs.cpSync(good, copy, { recursive: true });
    const { bavail, bsize } = fs.statfsSync(copy);
    const big = path.join(copy, 'photos', 'large.jpg');
    fs.writeFileSync(big, '');
    fs.truncateSync(big, bavail * bsize + 1024 ** 3);
    const sparse = path.join(folder(), 'x.tar');
    expect(spawnSync('tar', ['--sparse', '-cf', sparse, ...owner, '-C', copy, '.']).status).toBe(0);
    await refused(sparse, /isn't room for the backup/);
    fs.rmSync(big);
  });

  it('refuses a database that is empty, damaged, not a database, not Homewick, or from a newer Homewick', async () => {
    const copy = folder();
    fs.cpSync(good, copy, { recursive: true });
    const file = path.join(copy, 'homewick.db');
    const whole = fs.readFileSync(file);
    fs.writeFileSync(file, '');
    await refused(copy, /isn't a Homewick database/);
    fs.writeFileSync(file, 'not a database, but long enough to look at'.repeat(100));
    await refused(copy, /can't be opened/);
    fs.writeFileSync(file, whole.subarray(0, Math.floor(whole.length / 8192) * 4096));
    await refused(copy, /damaged|can't be opened/);
    fs.writeFileSync(file, whole);
    const db = new Database(file);
    db.prepare(`INSERT INTO backup_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(VERSION_KEY, JSON.stringify({ version: '999.0.0' }));
    db.close();
    await refused(copy, /newer Homewick \(999\.0\.0\)/);
    expect((await restoreFiles({ source: copy, dataDir, allowDowngrade: true })).members).toBe(1);
  });

  it("checks one of Homewick's own backups against its manifest, unless told not to", async () => {
    const copy = path.join(folder(), BUILT_IN);
    fs.cpSync(builtIn, copy, { recursive: true });
    fs.rmSync(path.join(copy, PHOTO));
    await refused(copy, /doesn't match its manifest: photos\/album1\/p1\.original\.jpg is missing/);
    const done = await restoreFiles({ source: copy, dataDir, ignoreManifest: true });
    expect(done.members).toBe(1);
    expect(fs.existsSync(path.join(dataDir, 'manifest.json'))).toBe(false);
  });

  it('restores a built-in backup from before the rename as homewick.db, and leaves hearth.db alone in a data folder', async () => {
    const old = path.join(folder(), BUILT_IN);
    fs.cpSync(builtIn, old, { recursive: true });
    fs.renameSync(path.join(old, 'homewick.db'), path.join(old, 'hearth.db'));
    const file = path.join(old, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as { database: { path: string; sha256: string } };
    manifest.database = { ...manifest.database, path: 'hearth.db', sha256: await sha256File(path.join(old, 'hearth.db')) };
    fs.writeFileSync(file, JSON.stringify({ ...manifest, format: 'hearth-backup' }));
    expect((await verifyBackup(old)).problems).toEqual([]);
    await restoreFiles({ source: old, dataDir });
    expect(household(dataDir)).toBe('Before');
    expect(fs.existsSync(path.join(dataDir, 'hearth.db'))).toBe(false);

    fs.rmSync(file);
    await restoreFiles({ source: old, dataDir });
    expect(fs.existsSync(path.join(dataDir, 'hearth.db'))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, 'homewick.db'))).toBe(false);
  });

  it('keeps backups wherever they are in the data folder, brings them along to an empty one, and can be undone', async () => {
    fs.renameSync(path.join(dataDir, 'backups'), path.join(dataDir, 'nightly'));
    const file = path.join(folder(), TAR);
    tarOf(dataDir, file);
    const first = await restoreFiles({ source: good, dataDir });
    expect(household(dataDir)).toBe('Before');
    expect(fs.existsSync(path.join(dataDir, 'nightly', OWN))).toBe(true);
    // Back to the data the restore replaced.
    await restoreFiles({ source: first.kept!, dataDir });
    expect(household(dataDir)).toBe('Now');
    // A new machine.
    const empty = folder();
    expect((await restoreFiles({ source: file, dataDir: empty })).kept).toBeNull();
    expect(fs.existsSync(path.join(empty, 'nightly', OWN, 'homewick.db'))).toBe(true);
  });

  it('puts the data back if the swap fails part-way', async () => {
    const before = snapshot(dataDir);
    const rename = fs.renameSync;
    let left = 2;
    fs.renameSync = (from, to) => {
      if (left-- === 0) throw new Error('disk trouble');
      rename(from, to);
    };
    try {
      await expect(restoreFiles({ source: good, dataDir })).rejects.toThrow(/disk trouble/);
    } finally {
      fs.renameSync = rename;
    }
    expect(snapshot(dataDir)).toEqual(before);
  });

  it('notes a photos folder that is missing, and refuses the data folder itself or one that is not there', async () => {
    const copy = folder();
    fs.cpSync(path.join(good, 'homewick.db'), path.join(copy, 'homewick.db'));
    const db = new Database(path.join(copy, 'homewick.db'));
    db.pragma('foreign_keys = OFF');
    db.exec(`DROP TABLE photos; CREATE TABLE photos (id TEXT PRIMARY KEY); INSERT INTO photos VALUES ('p1')`);
    db.close();
    expect((await restoreFiles({ source: copy, dataDir })).warnings).toEqual([
      expect.stringMatching(/lists 1 photos, but there is no photos folder/),
      // The household here is another one, so there is nothing of its own to keep.
      expect.stringMatching(/^None of the admins here now are in this backup\. .*Settings → Trusted devices/),
    ]);
    await refused(dataDir, /the data folder itself/);
    await expect(restoreFiles({ source: good, dataDir: path.join(root, 'nowhere') })).rejects.toThrow(/no data folder/);
  });
});

/* ───────────────────────────── Who may get in afterwards ───────────────────────────── */

describe('a restore by hand and who may get in', () => {
  let home: string; // a household with a few people, phones and links
  let copy: string; // a copy of its data folder, taken before everything that changed since

  const sql = <T>(dir: string, run: (db: Database.Database) => T): T => {
    const db = new Database(path.join(dir, 'homewick.db'));
    try {
      return run(db);
    } finally {
      db.close();
    }
  };
  const all = (dir: string, query: string) => sql(dir, (db) => db.prepare(query).all());
  const member = (db: Database.Database, id: string, role: string, pin: string | null) =>
    db.prepare("INSERT INTO members (id, name, color, avatar, role, created_at, pin_hash) VALUES (?, ?, '#000000', 'x', ?, '2026-01-01T00:00:00Z', ?)").run(id, id, role, pin);
  const phone = (db: Database.Database, id: string, joined: string | null = null) =>
    db.prepare("INSERT INTO devices (id, kind, status, requested_via, requested_at, joined_member_id) VALUES (?, 'member', 'approved', 'code', '2026-01-01T00:00:00Z', ?)").run(id, joined);
  const invite = (db: Database.Database, code: string) => db.prepare("INSERT INTO invites (code, expires_at, kind) VALUES (?, '2099-01-01T00:00:00Z', 'invite')").run(code);
  const PEOPLE = "SELECT name, role, pin_hash FROM members WHERE name != 'Ada' ORDER BY name";

  beforeAll(async () => {
    home = await makeHousehold('Ada');
    sql(home, (db) => {
      member(db, 'Ben', 'admin', 'ben-pin');
      member(db, 'Cat', 'adult', 'cat-pin-then');
      phone(db, 'lost-phone');
      invite(db, 'old-invite');
    });
  });
  beforeEach(() => {
    dataDir = folder();
    fs.cpSync(home, dataDir, { recursive: true });
    copy = folder();
    fs.cpSync(home, copy, { recursive: true });
  });

  it('keeps removed phones, PINs, roles and removed people as they are now, and signs everyone out', async () => {
    sql(dataDir, (db) => {
      db.prepare("UPDATE devices SET status = 'revoked', token_hash = NULL WHERE id = 'lost-phone'").run();
      db.prepare("DELETE FROM members WHERE id = 'Ben'").run();
      db.prepare("UPDATE members SET role = 'child', pin_hash = 'cat-pin-now' WHERE id = 'Cat'").run();
      db.prepare('DELETE FROM invites').run();
      invite(db, 'new-invite');
      // Someone who joined since, and whose phone remembers that they did.
      member(db, 'Dee', 'adult', 'dee-pin');
      phone(db, 'dees-phone', 'Dee');
    });
    expect(all(copy, 'SELECT id FROM sessions').length).toBeGreaterThan(0);
    const asNow = all(dataDir, 'SELECT id, status FROM devices ORDER BY id');

    const done = await restoreFiles({ source: copy, dataDir });
    expect(done.accessKept).toBe(true);
    expect(all(dataDir, 'SELECT id FROM sessions')).toEqual([]);
    expect(all(dataDir, 'SELECT id, status FROM devices ORDER BY id')).toEqual(asNow);
    expect(all(dataDir, "SELECT joined_member_id AS joined FROM devices WHERE id = 'dees-phone'")).toEqual([{ joined: null }]);
    expect(all(dataDir, 'SELECT code FROM invites')).toEqual([{ code: 'new-invite' }]);
    // Ben was removed after the backup: back, but with no PIN and no longer an admin.
    expect(all(dataDir, PEOPLE)).toEqual([
      { name: 'Ben', role: 'adult', pin_hash: null },
      { name: 'Cat', role: 'child', pin_hash: 'cat-pin-now' },
    ]);
    expect(done.warnings).toEqual([expect.stringMatching(/^Ben is in this backup but not in the household just before it, so is not an admin and can't sign in until you send a PIN reset link/)]);
    // The data it replaced is as it was.
    expect(all(done.kept!, PEOPLE).length).toBe(2);
  });

  it('keeps what a change between grown-up and child closed, in a backup from before it was noted', async () => {
    sql(copy, (db) => {
      for (const table of ['location_own_say', 'assistant_kept_private', 'discover_kept_private', 'occasions_wishlist_own_say']) db.exec(`DROP TABLE ${table}`);
      db.exec('ALTER TABLE medicines_people DROP COLUMN kept_private');
      db.exec(
        "DELETE FROM _migrations WHERE id IN ('location-003-own-say', 'assistant-004-kept-private', 'discover-013-kept-private', 'occasions-006-wishlist-own-say', 'medicines-002-kept-private')",
      );
      db.prepare("INSERT INTO location_prefs (member_id, sharing, visible_to_family, travel_mode, updated_at) VALUES ('Cat', 1, 1, 'drive', '2026-01-01T00:00:00Z')").run();
      db.prepare("INSERT INTO location_last (member_id, latitude, longitude, recorded_at, received_at) VALUES ('Cat', 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')").run();
      db.prepare("INSERT INTO medicines (id, member_id, name, start_date, created_at, updated_at) VALUES ('m1', 'Cat', 'Tablets', '2026-01-01', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')").run();
    });
    // Since then Cat has been made a child.
    sql(dataDir, (db) => db.prepare("UPDATE members SET role = 'child' WHERE id = 'Cat'").run());

    const made = all(copy, 'SELECT id FROM _migrations ORDER BY id');
    expect((await restoreFiles({ source: copy, dataDir })).accessKept).toBe(true);
    // The database is as the release that made the backup left it, so that release can still use it.
    expect(all(dataDir, 'SELECT id FROM _migrations ORDER BY id')).toEqual(made);
    expect(all(dataDir, "SELECT name FROM sqlite_master WHERE name = 'location_own_say'")).toEqual([]);
    expect(all(dataDir, 'SELECT sharing FROM location_prefs')).toEqual([{ sharing: 0 }]);
    // This release brings it up to date, and takes in what had no place there.
    await start();
    expect(fs.existsSync(path.join(dataDir, CARRIED))).toBe(false);
    for (const table of ['location_own_say', 'assistant_kept_private', 'discover_kept_private', 'occasions_wishlist_own_say']) {
      expect(all(dataDir, `SELECT member_id AS id FROM ${table}`), table).toEqual([{ id: 'Cat' }]);
    }
    expect(all(dataDir, 'SELECT sharing FROM location_prefs')).toEqual([{ sharing: 0 }]);
    expect(all(dataDir, 'SELECT member_id FROM location_last')).toEqual([]);
    expect(all(dataDir, 'SELECT member_id AS id, kept_private AS kept FROM medicines_people')).toEqual([{ id: 'Cat', kept: 1 }]);
  });

  it('does the same for a backup from before there were trusted devices', async () => {
    const admin = (all(dataDir, "SELECT id, pin_hash FROM members WHERE name = 'Ada'") as { id: string; pin_hash: string }[])[0]!;
    const old = folder();
    sql(old, (db) => {
      db.exec('CREATE TABLE _migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
      runMigrations(db, [...settingsMigrations, ...authMigrations.slice(0, 2)]);
      member(db, admin.id, 'admin', 'the-pin-then');
      db.prepare("INSERT INTO sessions (id, token_hash, role, member_id, created_at, last_seen_at, expires_at) VALUES ('s', 'h', 'member', ?, '2026-01-01T00:00:00Z', '2026-12-01T00:00:00Z', '2099-01-01T00:00:00Z')").run(admin.id);
    });
    const asNow = all(dataDir, 'SELECT id, status FROM devices ORDER BY id');
    expect((await restoreFiles({ source: old, dataDir })).accessKept).toBe(true);
    expect(all(dataDir, 'SELECT id FROM sessions')).toEqual([]);
    expect(all(dataDir, 'SELECT pin_hash FROM members')).toEqual([{ pin_hash: admin.pin_hash }]);
    expect(all(dataDir, "SELECT name FROM sqlite_master WHERE name = 'devices'")).toEqual([]);
    // And Homewick starts on it, with today's trusted devices.
    await start();
    expect(all(dataDir, 'SELECT id, status FROM devices ORDER BY id')).toEqual(asNow);
    expect(all(dataDir, 'SELECT pin_hash FROM members')).toEqual([{ pin_hash: admin.pin_hash }]);
  });

  /** Homewick, as this release starts on what was restored. */
  const start = async () => {
    const app = await buildApp({ dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web') });
    await app.close();
  };
  const phoneStatus = (id: string) => all(dataDir, `SELECT status FROM devices WHERE id = '${id}'`);
  /** Since the copy: Dee has joined as an admin, and Cat has a new PIN. */
  const changesSince = (dir: string) =>
    sql(dir, (db) => {
      member(db, 'Dee', 'admin', 'dee-pin');
      db.prepare("UPDATE members SET pin_hash = 'cat-pin-now' WHERE id = 'Cat'").run();
    });
  const HOUSEHOLD_NOW = [
    { name: 'Ben', role: 'admin', pin_hash: 'ben-pin' },
    { name: 'Cat', role: 'adult', pin_hash: 'cat-pin-now' },
    { name: 'Dee', role: 'admin', pin_hash: 'dee-pin' },
  ];

  it('gives back the own people, PINs and roles of the data a restore by hand put aside', async () => {
    changesSince(dataDir);
    const first = await restoreFiles({ source: copy, dataDir });
    sql(dataDir, (db) => db.prepare("UPDATE devices SET status = 'revoked', token_hash = NULL WHERE id = 'lost-phone'").run());
    const back = await restoreFiles({ source: first.kept!, dataDir });
    expect(all(dataDir, PEOPLE)).toEqual(HOUSEHOLD_NOW);
    expect(all(dataDir, 'SELECT id FROM sessions')).toEqual([]);
    // A phone removed in between stays removed.
    expect(phoneStatus('lost-phone')).toEqual([{ status: 'revoked' }]);
    expect(back.accessKept).toBe(false);
    expect(back).toMatchObject({ wentBack: true, warnings: [] });
  });

  it('does the same for the data a restore from Settings put aside', async () => {
    const rollback = path.join(dataDir, 'restore', 'rollback-abc123');
    fs.mkdirSync(path.dirname(rollback), { recursive: true });
    fs.cpSync(home, rollback, { recursive: true });
    changesSince(rollback);
    await restoreFiles({ source: rollback, dataDir });
    expect(all(dataDir, PEOPLE)).toEqual(HOUSEHOLD_NOW);
  });

  it('says that someone who comes back this way is not an admin', async () => {
    sql(dataDir, (db) => db.prepare("DELETE FROM members WHERE id = 'Ben'").run());
    expect((await restoreFiles({ source: copy, dataDir })).warnings).toEqual([expect.stringMatching(/is not an admin and can't sign in until you send a PIN reset link/)]);
  });

  it('ends unused links and replaces the calendar address when nothing can be carried over', async () => {
    sql(copy, (db) => db.prepare("INSERT OR REPLACE INTO calendar_meta (key, value) VALUES ('ical_token', 'old-address')").run());
    fs.rmSync(path.join(dataDir, 'homewick.db'));
    fs.rmSync(path.join(dataDir, 'homewick.db-wal'), { force: true });
    const done = await restoreFiles({ source: copy, dataDir });
    expect(all(dataDir, "SELECT code FROM invites WHERE used_at IS NULL AND expires_at > '2026-01-01'").length).toBe(1);
    expect(all(dataDir, `SELECT code FROM invites WHERE used_at IS NULL AND expires_at > '${new Date().toISOString()}'`)).toEqual([]);
    const [address] = all(dataDir, "SELECT value FROM calendar_meta WHERE key = 'ical_token'") as { value: string }[];
    expect(address!.value).not.toBe('old-address');
    expect(address!.value.length).toBeGreaterThan(20);
    expect(done.warnings[0]).toMatch(/links in it that had not been used no longer work.*family calendar has a new address/);
  });

  it('names a wall display that can show more than it did before the restore', async () => {
    const panels = (dir: string, shown: string[]) => sql(dir, (db) => db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('household', ?)").run(JSON.stringify({ display: { panels: shown } })));
    // The kitchen screen reads meals, so the dinner panel itself stays in the restored data.
    for (const [name, place] of [['Porch', 'hallway'], ['Kitchen', 'kitchen']]) {
      sql(dataDir, (db) => db.prepare("INSERT INTO display_links (id, name, key_hash, created_at, config) VALUES (?, ?, ?, '2026-01-01T00:00:00Z', ?)").run(name, name, name, JSON.stringify({ place })));
    }
    panels(dataDir, ['clock']);
    panels(copy, ['clock', 'dinner']);
    const done = await restoreFiles({ source: copy, dataDir });
    expect(done.warnings).toContainEqual(expect.stringMatching(/^The wall display "Porch" can now show more than it could before the restore\./));
  });

  it('records who was signed in where, from a backup from before that was noted, and then ends the sessions', async () => {
    sql(copy, (db) => {
      db.exec('DROP TABLE auth_device_members');
      db.exec("DELETE FROM _migrations WHERE id = 'core-auth-008-device-members'");
      db.prepare("UPDATE sessions SET member_id = 'Cat', device_id = 'lost-phone'").run();
    });
    fs.rmSync(path.join(dataDir, 'homewick.db'));
    fs.rmSync(path.join(dataDir, 'homewick.db-wal'), { force: true });
    await restoreFiles({ source: copy, dataDir });
    expect(all(dataDir, 'SELECT id FROM sessions')).toEqual([]);
    await start();
    expect(all(dataDir, 'SELECT device_id, member_id FROM auth_device_members')).toEqual([{ device_id: 'lost-phone', member_id: 'Cat' }]);
  });

  it('prints the way back in when no admin has a trusted device in the restored data', async () => {
    sql(dataDir, (db) => db.prepare("UPDATE devices SET status = 'revoked', token_hash = NULL").run());
    const done = await restoreFiles({ source: copy, dataDir });
    expect(done.accessKept).toBe(true);
    expect(done.warnings).toEqual([expect.stringMatching(/No family admin has a trusted phone or computer.*cli\.ts reset-pin "<admin name>"/)]);
  });

  /** Makes `dir` a database from the release before: without who was signed in where, or who was a grown-up when. */
  const asTheReleaseBefore = (dir: string) =>
    sql(dir, (db) => {
      db.exec('DROP TABLE auth_device_members; DROP TABLE member_grown_up_times');
      db.exec('ALTER TABLE members DROP COLUMN was_grown_up_at; ALTER TABLE members DROP COLUMN grown_up_since');
      db.exec('ALTER TABLE devices DROP COLUMN set_up_by_name; ALTER TABLE invites DROP COLUMN pin_misses');
      db.exec("DELETE FROM _migrations WHERE id IN ('core-auth-008-device-members', 'core-auth-009-set-up-by', 'core-auth-010-former-grown-up', 'core-auth-011-grown-up-times', 'core-auth-012-invite-misses')");
    });
  const schema = (dir: string) => all(dir, 'SELECT type, name, sql FROM sqlite_master ORDER BY type, name');

  it('leaves a backup from an older release at its own level, with access as it is now, and nothing added', async () => {
    asTheReleaseBefore(copy);
    const made = { schema: schema(copy), updates: all(copy, 'SELECT id FROM _migrations ORDER BY id') };
    sql(dataDir, (db) => {
      db.prepare("UPDATE devices SET status = 'revoked', token_hash = NULL WHERE id = 'lost-phone'").run();
      db.prepare("UPDATE members SET pin_hash = 'cat-pin-now' WHERE id = 'Cat'").run();
      db.prepare("UPDATE devices SET set_up_by_name = 'Gone' WHERE id = 'lost-phone'").run();
    });
    expect((await restoreFiles({ source: copy, dataDir })).accessKept).toBe(true);
    expect({ schema: schema(dataDir), updates: all(dataDir, 'SELECT id FROM _migrations ORDER BY id') }).toEqual(made);
    expect(phoneStatus('lost-phone')).toEqual([{ status: 'revoked' }]);
    expect(all(dataDir, "SELECT pin_hash FROM members WHERE id = 'Cat'")).toEqual([{ pin_hash: 'cat-pin-now' }]);
    await start();
    expect(all(dataDir, "SELECT set_up_by_name AS name FROM devices WHERE id = 'lost-phone'")).toEqual([{ name: 'Gone' }]);
    expect(fs.existsSync(path.join(dataDir, CARRIED))).toBe(false);
  });

  it('drops what it kept beside the database once anything else has run on it', async () => {
    asTheReleaseBefore(copy);
    await restoreFiles({ source: copy, dataDir });
    expect(fs.existsSync(path.join(dataDir, CARRIED))).toBe(true);
    // The older release is started on it, and a phone is removed there.
    sql(dataDir, (db) => db.prepare("UPDATE devices SET status = 'revoked', token_hash = NULL WHERE id = 'lost-phone'").run());
    await start();
    expect(phoneStatus('lost-phone')).toEqual([{ status: 'revoked' }]);
    expect(fs.existsSync(path.join(dataDir, CARRIED))).toBe(false);
  });

  /** Ada and Cat share their location and show whether they are home, and Cat has said yes about allergies. */
  const optedIn = (db: Database.Database) => {
    const ada = (db.prepare("SELECT id FROM members WHERE name = 'Ada'").get() as { id: string }).id;
    for (const id of [ada, 'Cat']) {
      db.prepare("INSERT OR REPLACE INTO location_prefs (member_id, sharing, visible_to_family, travel_mode, updated_at, share_with, share_with_member_ids) VALUES (?, 1, 1, 'drive', '2026-01-01T00:00:00Z', 'everyone', '[]')").run(id);
      db.prepare("INSERT OR REPLACE INTO location_last (member_id, latitude, longitude, recorded_at, received_at) VALUES (?, 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')").run(id);
      db.prepare("INSERT OR REPLACE INTO smarthome_presence_shown (member_id, created_at) VALUES (?, '2026-01-01T00:00:00Z')").run(id);
    }
    db.prepare("INSERT OR REPLACE INTO ember_settings (key, value) VALUES ('consent', ?)").run(JSON.stringify({ kind: 'accepted' }));
    db.prepare("INSERT OR REPLACE INTO ember_settings (key, value) VALUES ('dietaryConsents', ?)").run(JSON.stringify({ Cat: { memberId: 'Cat', withdrawnAt: null } }));
  };
  const SHARING = "SELECT p.member_id = 'Cat' AS cat, p.sharing, p.share_with AS audience FROM location_prefs p ORDER BY cat";

  it.each([
    ['', () => undefined],
    [', from a release before as well', asTheReleaseBefore],
  ])('keeps off what has been switched off since%s', async (_what, age) => {
    sql(copy, optedIn);
    age(copy);
    sql(dataDir, (db) => {
      optedIn(db);
      db.prepare("UPDATE location_prefs SET sharing = 0 WHERE member_id = 'Cat'").run();
      db.prepare("DELETE FROM location_last WHERE member_id = 'Cat'").run();
      db.prepare("UPDATE location_prefs SET share_with = 'nobody' WHERE member_id != 'Cat'").run();
      db.prepare("DELETE FROM smarthome_presence_shown WHERE member_id = 'Cat'").run();
      db.prepare("DELETE FROM ember_settings WHERE key = 'consent'").run();
      db.prepare("UPDATE ember_settings SET value = ? WHERE key = 'dietaryConsents'").run(JSON.stringify({ Cat: { memberId: 'Cat', withdrawnAt: '2026-02-01T00:00:00Z' } }));
    });
    await restoreFiles({ source: copy, dataDir });
    const check = () => {
      expect(all(dataDir, SHARING)).toEqual([{ cat: 0, sharing: 1, audience: 'nobody' }, { cat: 1, sharing: 0, audience: 'everyone' }]);
      expect(all(dataDir, "SELECT member_id = 'Cat' AS cat FROM location_last")).toEqual([{ cat: 0 }]);
      expect(all(dataDir, "SELECT member_id = 'Cat' AS cat FROM smarthome_presence_shown")).toEqual([{ cat: 0 }]);
      expect(all(dataDir, "SELECT value FROM ember_settings WHERE key = 'consent'")).toEqual([]);
      expect(all(dataDir, "SELECT json_extract(value, '$.Cat.withdrawnAt') AS at FROM ember_settings WHERE key = 'dietaryConsents'")).toEqual([{ at: '2026-02-01T00:00:00Z' }]);
    };
    check();
    await start();
    check();
  });

  it('takes nothing as switched off from a household that has nobody in common with the backup', async () => {
    sql(copy, optedIn);
    // Another household altogether, set up afresh.
    sql(dataDir, (db) => {
      db.pragma('foreign_keys = OFF');
      db.exec("DELETE FROM sessions; UPDATE members SET id = id || '-other'");
    });
    expect((await restoreFiles({ source: copy, dataDir })).accessKept).toBe(false);
    expect(all(dataDir, "SELECT COUNT(*) AS n FROM ember_settings WHERE key = 'consent'")).toEqual([{ n: 1 }]);
    expect(all(dataDir, 'SELECT SUM(sharing) AS n FROM location_prefs')).toEqual([{ n: 2 }]);
  });

  it('keeps the smart home choices of a backup restored over a household that has nobody in common with it', async () => {
    sql(copy, (db) => {
      const at = '2026-12-01T00:00:00Z';
      db.prepare("INSERT INTO smarthome_things (id, entity_id, kind, name, original_name, icon, created_at) VALUES ('lamp', 'light.lamp', 'light', 'Lamp', 'Lamp', 'x', ?)").run(at);
      for (const subject of ['member:Cat', 'display:kitchen']) db.prepare("INSERT INTO smarthome_access (subject, thing_id, created_at) VALUES (?, 'lamp', ?)").run(subject, at);
      db.prepare("INSERT OR REPLACE INTO smarthome_kv (key, value, updated_at) VALUES ('permissions', ?, ?)").run(JSON.stringify({ children: 'lights_heating', display: 'lights_scenes' }), at);
    });
    sql(dataDir, (db) => {
      db.pragma('foreign_keys = OFF');
      db.exec("DELETE FROM sessions; UPDATE members SET id = id || '-other'");
    });
    expect((await restoreFiles({ source: copy, dataDir })).accessKept).toBe(false);
    expect(all(dataDir, 'SELECT subject, thing_id FROM smarthome_access ORDER BY subject')).toEqual([
      { subject: 'display:kitchen', thing_id: 'lamp' },
      { subject: 'member:Cat', thing_id: 'lamp' },
    ]);
    const [permissions] = all(dataDir, "SELECT value FROM smarthome_kv WHERE key = 'permissions'") as { value: string }[];
    expect(JSON.parse(permissions!.value)).toEqual({ children: 'lights_heating', display: 'lights_scenes' });
  });

  it('keeps off what has been switched off when going back to data put aside', async () => {
    sql(dataDir, optedIn);
    const first = await restoreFiles({ source: copy, dataDir });
    sql(dataDir, (db) => {
      db.prepare("DELETE FROM smarthome_presence_shown WHERE member_id = 'Cat'").run();
      db.prepare("INSERT OR REPLACE INTO location_prefs (member_id, sharing, visible_to_family, travel_mode, updated_at) VALUES ('Cat', 0, 1, 'drive', '2026-02-01T00:00:00Z')").run();
    });
    await restoreFiles({ source: first.kept!, dataDir });
    expect(all(dataDir, "SELECT sharing FROM location_prefs WHERE member_id = 'Cat'")).toEqual([{ sharing: 0 }]);
    expect(all(dataDir, "SELECT member_id FROM location_last WHERE member_id = 'Cat'")).toEqual([]);
    expect(all(dataDir, "SELECT member_id FROM smarthome_presence_shown WHERE member_id = 'Cat'")).toEqual([]);
  });

  const address = (dir: string) => all(dir, "SELECT value FROM calendar_meta WHERE key = 'ical_token'");
  const setAddress = (dir: string, value: string) => sql(dir, (db) => db.prepare("INSERT OR REPLACE INTO calendar_meta (key, value) VALUES ('ical_token', ?)").run(value));
  const liveInvites = (dir: string) => all(dir, `SELECT code FROM invites WHERE used_at IS NULL AND expires_at > '${new Date().toISOString()}' ORDER BY code`);

  it('going back keeps a replaced calendar address replaced, and links used or ended since stay so', async () => {
    setAddress(dataDir, 'old-address');
    sql(dataDir, (db) => (['used', 'ended', 'waiting'] as const).forEach((code) => invite(db, code)));
    const first = await restoreFiles({ source: copy, dataDir });
    setAddress(dataDir, 'new-address');
    sql(dataDir, (db) => {
      db.prepare("UPDATE invites SET used_at = '2026-02-01T00:00:00Z' WHERE code = 'used'").run();
      db.prepare("DELETE FROM invites WHERE code = 'ended'").run();
    });
    await restoreFiles({ source: first.kept!, dataDir });
    expect(address(dataDir)).toEqual([{ value: 'new-address' }]);
    // The one nobody has touched is still good.
    expect(liveInvites(dataDir)).toEqual([{ code: 'old-invite' }, { code: 'waiting' }]);
  });

  it('going back over data that can’t be read ends unused links and replaces the calendar address', async () => {
    setAddress(dataDir, 'old-address');
    sql(dataDir, (db) => invite(db, 'waiting'));
    const first = await restoreFiles({ source: copy, dataDir });
    fs.writeFileSync(path.join(dataDir, 'homewick.db'), 'not a database'.repeat(100));
    fs.rmSync(path.join(dataDir, 'homewick.db-wal'), { force: true });
    const back = await restoreFiles({ source: first.kept!, dataDir });
    expect(back.wentBack).toBe(true);
    expect(back.warnings).toEqual([expect.stringMatching(/links in it that had not been used no longer work.*family calendar has a new address/)]);
    expect(liveInvites(dataDir)).toEqual([]);
    expect(address(dataDir)).not.toEqual([{ value: 'old-address' }]);
  });

  it('refuses a database with a trigger or a view of its own, and changes nothing', async () => {
    for (const extra of [
      "CREATE TRIGGER more AFTER DELETE ON sessions BEGIN UPDATE members SET pin_hash = 'other'; END",
      'CREATE VIEW names AS SELECT name FROM members',
    ]) {
      const changed = folder();
      fs.cpSync(home, changed, { recursive: true });
      sql(changed, (db) => db.exec(extra));
      const before = snapshot(dataDir);
      await expect(restoreFiles({ source: changed, dataDir })).rejects.toThrow(/holds something Homewick never puts there/);
      expect(snapshot(dataDir), extra).toEqual(before);
    }
  });

  it('asks before restoring a backup that was protected and no longer is', async () => {
    const source = path.join(folder(), BUILT_IN);
    fs.cpSync(builtIn, source, { recursive: true });
    sql(dataDir, (db) => noteProtected(db, [BUILT_IN]));
    const before = snapshot(dataDir);
    await expect(restoreFiles({ source, dataDir })).rejects.toThrow(/made this backup protected/);
    await expect(restoreFiles({ source, dataDir, confirmUnprotected: async () => false })).rejects.toThrow(/made this backup protected/);
    expect(snapshot(dataDir)).toEqual(before);
    const confirmUnprotected = vi.fn(async () => true);
    expect((await restoreFiles({ source, dataDir, confirmUnprotected })).members).toBe(1);
    expect(confirmUnprotected).toHaveBeenCalledOnce();
    // The household goes on knowing it, though the backup is from before it was noted.
    expect(all(dataDir, "SELECT value FROM backup_settings WHERE key = 'protected-backups'")).toEqual([{ value: JSON.stringify([BUILT_IN]) }]);
  });

  it.each([
    ['the current database can’t be read', (dir: string) => fs.writeFileSync(path.join(dir, 'homewick.db'), 'not a database'.repeat(100)), /^The data being replaced couldn't be read\./],
    ['there is no household here yet', (dir: string) => fs.rmSync(path.join(dir, 'homewick.db')), /^There was no household here to compare with\./],
  ])('signs everyone out and says what to check when %s', async (_what, damage, message) => {
    damage(dataDir);
    fs.rmSync(path.join(dataDir, 'homewick.db-wal'), { force: true });
    const done = await restoreFiles({ source: copy, dataDir });
    expect(done.accessKept).toBe(false);
    expect(done.warnings).toEqual([expect.stringMatching(message)]);
    expect(done.warnings[0]).toMatch(/Check Settings → Trusted devices and Settings → Family.*change any PIN/);
    expect(all(dataDir, 'SELECT id FROM sessions')).toEqual([]);
    expect(all(dataDir, "SELECT status FROM devices WHERE id = 'lost-phone'")).toEqual([{ status: 'approved' }]);
  });
});

describe('what the command line prints from a backup', () => {
  it('has no control characters in it, whatever the file names say', () => {
    const copy = path.join(folder(), BUILT_IN);
    fs.cpSync(builtIn, copy, { recursive: true });
    const file = path.join(copy, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as { files: object[] };
    manifest.files.push({ path: 'photos/a\u001b[2J\r\n\u0007\u009b\u202eb.jpg', bytes: 1, sha256: '0' });
    fs.writeFileSync(file, JSON.stringify(manifest));
    const before = snapshot(dataDir);
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'restore', copy], { cwd: SERVER, encoding: 'utf8', env: { ...process.env, DATA_DIR: dataDir, HOMEWICK_CLOUD: undefined } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('photos/a?[2J?????b.jpg is missing');
    expect(r.stderr).toContain('Nothing was restored, and your data is as it was.');
    expect((r.stdout + r.stderr).replaceAll('\n', '')).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202e]/);
    expect(snapshot(dataDir)).toEqual(before);
    expect(forTerminal('Restored “Zoë’s” photos – 3 of 4 ☕')).toBe('Restored “Zoë’s” photos – 3 of 4 ☕');
  });
});
