/** What the guide promises of every backup: SQLite's full integrity check, without holding the server up while it runs. */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../test/helpers.js';
import { makeVerifiedBackup, sha256File, verifyBackup } from './backup.js';

let t: TestApp;
let folder: string;
beforeEach(async () => {
  t = await createTestApp();
  const dataDir = t.app.config.dataDir;
  const backupDir = path.join(dataDir, 'backups');
  const made = await makeVerifiedBackup({ db: t.app.db, dataDir, backupDir, kind: 'manual', localStamp: '2026-12-10-023000' });
  folder = path.join(backupDir, made.manifest.name);
});
afterEach(() => t.close());

const dbPath = () => path.join(folder, 'homewick.db');

/** Make the manifest agree with the database file again, as it would if the household's own database were like this. */
async function agreeWithFile(): Promise<void> {
  const file = path.join(folder, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.database.sha256 = await sha256File(dbPath());
  manifest.database.bytes = fs.statSync(dbPath()).size;
  fs.writeFileSync(file, JSON.stringify(manifest));
}

/** An index that no longer matches its table: filled with names, then said to be of colours. */
function damageAnIndex(): void {
  const db = new Database(dbPath());
  db.unsafeMode();
  db.exec('CREATE INDEX members_check ON members (name)');
  db.pragma('writable_schema = ON');
  db.prepare("UPDATE sqlite_master SET sql = 'CREATE INDEX members_check ON members (color)' WHERE name = 'members_check'").run();
  db.close();
}

describe('checking a backup', () => {
  it('finds an index that does not match its table, which the quick check misses', async () => {
    damageAnIndex();
    await agreeWithFile();
    const db = new Database(dbPath(), { readonly: true });
    expect(db.pragma('quick_check', { simple: true })).toBe('ok');
    db.close();

    const found = await verifyBackup(folder);
    expect(found.ok).toBe(false);
    expect(found.problems).toEqual([expect.stringMatching(/failed its integrity check \(.*members_check/)]);
  });

  it('runs the full check away from the thread that answers requests', async () => {
    const here = vi.spyOn(Database.prototype, 'pragma');
    try {
      expect(await verifyBackup(folder)).toMatchObject({ ok: true, problems: [] });
      expect(here.mock.calls.filter(([what]) => /integrity_check|quick_check/.test(what))).toEqual([]);
    } finally {
      here.mockRestore();
    }
  });

  it('says a file that is not a database cannot be opened', async () => {
    fs.writeFileSync(dbPath(), 'not a database at all, just some words that go on for a while');
    await agreeWithFile();
    const found = await verifyBackup(folder);
    expect(found.ok).toBe(false);
    expect(found.problems).toEqual([expect.stringMatching(/can't be opened/)]);
  });
});
