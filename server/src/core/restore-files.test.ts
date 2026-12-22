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
import { makeVerifiedBackup, sha256File, verifyBackup } from './backup.js';
import { tarEntryHeader } from './export.js';
import { BEFORE_RESTORE, restoreFiles, RestoreRefused } from './restore-files.js';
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
    expect((await restoreFiles({ source: copy, dataDir })).warnings).toEqual([expect.stringMatching(/lists 1 photos, but there is no photos folder/)]);
    await refused(dataDir, /the data folder itself/);
    await expect(restoreFiles({ source: good, dataDir: path.join(root, 'nowhere') })).rejects.toThrow(/no data folder/);
  });
});
