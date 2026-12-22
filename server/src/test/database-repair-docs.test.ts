/**
 * Mending a database with a damaged index. The guide's repair commands are run as written there, with the household's
 * folder swapped in, and whoever Homewick will not start for is sent to them.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backupMigrations } from '../core/backup.js';
import { loadConfig } from '../core/config.js';
import { prepareDatabaseFile } from '../core/datafile.js';
import { openDb, runMigrations } from '../core/db.js';
import { prepareStartup, VERSION_KEY } from '../core/upgrade.js';

vi.setConfig({ testTimeout: 60_000 });

const root = path.resolve(__dirname, '../../..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const TITLE = 'If the database fails its check';
const section = read('docs/BACKUP.md').split(`### ${TITLE}\n`)[1]?.split(/\n##+ /)[0] ?? '';
/** The two repair commands: Docker's, then the Node.js one. */
const scripts = [...section.matchAll(/ node -e '([^']+)'/g)].map((m) => m[1]!);
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-mend-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const repair = (script: string, name = 'homewick.db') =>
  spawnSync(process.execPath, ['-e', script.replace(/"[^"]*\/homewick\.db"/, JSON.stringify(path.join(dir, name)))], { cwd: path.join(root, 'server'), encoding: 'utf8' });

/** A database an older version last ran on, with an index that no longer matches its table. */
function damaged(name: string): string {
  const file = path.join(dir, name);
  const db = openDb(loadConfig({ dataDir: dir, dbFile: file }));
  runMigrations(db, backupMigrations);
  db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?)').run(VERSION_KEY, JSON.stringify({ version: '0.3.0' }));
  db.unsafeMode();
  db.exec("CREATE TABLE t_people (name TEXT, color TEXT); INSERT INTO t_people VALUES ('Alex', 'teal'); CREATE INDEX t_check ON t_people (name)");
  db.pragma('writable_schema = ON');
  db.prepare("UPDATE sqlite_master SET sql = 'CREATE INDEX t_check ON t_people (color)' WHERE name = 't_check'").run();
  db.close();
  return file;
}

describe('mending a database with a damaged index', () => {
  it('is a command for Docker and one for Node.js', () => {
    expect(scripts).toHaveLength(2);
    expect(section).toContain('`hearth.db`');
  });

  it.each([0, 1])('mends it, whichever name the file has (command %i)', (i) => {
    for (const name of ['homewick.db', 'hearth.db']) {
      const file = damaged(name);
      const before = new Database(file, { readonly: true });
      expect(before.pragma('integrity_check', { simple: true })).not.toBe('ok');
      before.close();
      expect(repair(scripts[i]!, name).stdout).toBe('ok\n');
      const after = new Database(file, { readonly: true });
      expect(after.pragma('integrity_check', { simple: true })).toBe('ok');
      after.close();
    }
  });

  it.each([0, 1])('never says ok, or makes a file, when the database is not there (command %i)', (i) => {
    const res = repair(scripts[i]!);
    expect(res.status).not.toBe(0);
    expect(res.stdout).toBe('');
    expect(res.stderr).toContain('unable to open database file');
    expect(section).toContain('`unable to open database file`');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('is where an update that will not start sends people, in the log and in the install guide', async () => {
    const db = new Database(damaged('homewick.db'));
    const migrations = [...backupMigrations, { id: 't-002', sql: 'CREATE TABLE t_new (id TEXT)' }];
    const err = (await prepareStartup({ db, dataDir: dir, backupDir: path.join(dir, 'backups'), migrations, log: quiet }).catch((e: unknown) => e)) as Error;
    db.close();
    expect(err.message).toContain('failed its integrity check');
    expect(err.message).toContain(`"${TITLE}" in docs/BACKUP.md`);
    expect(err.message).not.toContain('free some space');

    const updating = read('docs/INSTALL.md').split('\n## Updating\n')[1]?.split('\n### Removing old versions')[0] ?? '';
    expect(updating).toContain('(BACKUP.md#if-the-database-fails-its-check)');
  });

  it('is where a damaged hearth.db sends people', async () => {
    damaged('hearth.db');
    const err = (await prepareDatabaseFile(dir, { log: quiet, appVersion: '0.9.9' }).catch((e: unknown) => e)) as Error;
    expect(err.message).toContain(`hearth.db in ${dir} failed SQLite's integrity check`);
    expect(err.message).toContain(`"${TITLE}" in docs/BACKUP.md`);
  });
});
