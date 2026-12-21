import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findReserved, scan } from './check-reserved-schema.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const script = path.join(here, 'check-reserved-schema.mjs');
const values = (sql) => findReserved(sql).map((h) => h.value);

describe('findReserved', () => {
  it('finds reserved table names in CREATE, ALTER and DROP, in any case and quoting', () => {
    assert.deepEqual(values('CREATE TABLE linked_households (id TEXT)'), ['linked_households']);
    assert.deepEqual(values('create table if not exists LH_members (id TEXT)'), ['LH_members']);
    assert.deepEqual(values('ALTER TABLE "relay_requests" ADD COLUMN x TEXT'), ['relay_requests']);
    assert.deepEqual(values('DROP TABLE IF EXISTS `link_codes`'), ['link_codes']);
    assert.deepEqual(values('CREATE VIRTUAL TABLE link_search USING fts5(x)'), ['link_search']);
  });
  it('finds reserved indexes, views, triggers and references', () => {
    assert.deepEqual(values('CREATE UNIQUE INDEX IF NOT EXISTS lh_idx ON pets (id)'), ['lh_idx']);
    assert.deepEqual(values('CREATE INDEX pets_idx ON relay_log (id)'), ['relay_log']);
    assert.deepEqual(values('CREATE VIEW linked_view AS SELECT 1'), ['linked_view']);
    assert.deepEqual(values('CREATE TRIGGER link_t AFTER INSERT ON pets BEGIN SELECT 1; END'), ['link_t']);
    assert.deepEqual(values('household_id TEXT REFERENCES linked_households(id)'), ['linked_households']);
  });
  it('finds reserved migration ids', () => {
    for (const id of ['links-001-init', 'linked-001-init', 'link-001', 'lh-002-x', 'relay-003-y', 'Links-001']) {
      assert.deepEqual(values(`{ id: '${id}', sql: '' }`), [id]);
    }
    assert.deepEqual(values('{ id: "links-001-init" }'), ['links-001-init']);
  });
  it('reports line numbers', () => {
    assert.equal(findReserved('a\nb\nCREATE TABLE lh_x (id TEXT)')[0].line, 3);
  });
  it('leaves ordinary names alone', () => {
    const ok = [
      "{ id: 'home-006-council-notice', sql: `CREATE TABLE home_council_notice (x TEXT)` }",
      'CREATE TABLE places (id TEXT); CREATE INDEX places_link ON places (id)',
      'CREATE TABLE linkage_notes (id TEXT)',
      'CREATE TABLE relayed (id TEXT)',
      'CREATE TABLE household_links (id TEXT)',
      "{ id: 'calendar-002-linked', sql: '' }",
      'INSERT INTO t VALUES (1) ON CONFLICT(id) DO NOTHING',
      'FOREIGN KEY (a) REFERENCES pets(id) ON DELETE CASCADE',
    ];
    for (const sql of ok) assert.deepEqual(findReserved(sql), [], sql);
  });
});

describe('the stable tree', () => {
  it('has no reserved names', () => {
    assert.deepEqual(scan(repo), []);
  });
  it('command line exits 0 on the stable tree', () => {
    const r = spawnSync(process.execPath, [script, repo], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  });
  it('really reads the migrations (a known one is seen when the check is run on a sample)', () => {
    // Guards against the check silently scanning nothing: the real notices module is scanned and finds nothing,
    // but the same text with a reserved table name is caught.
    const fs = readRepoFile('server/src/modules/home/council/notices.ts');
    assert.match(fs, /CREATE TABLE home_council_notice/);
    assert.deepEqual(findReserved(fs), []);
    assert.equal(findReserved(fs.replace('home_council_notice', 'linked_council_notice')).length >= 1, true);
  });
});

describe('a tree with reserved names', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'reserved-'));
  mkdirSync(path.join(root, 'server/src/modules/x'), { recursive: true });
  mkdirSync(path.join(root, 'server/src/test'), { recursive: true });
  mkdirSync(path.join(root, 'packages/shared/src'), { recursive: true });
  writeFileSync(path.join(root, 'server/src/modules/x/store.ts'), "export const m = [{ id: 'links-001-init', sql: `CREATE TABLE linked_households (id TEXT);` }];\n");
  writeFileSync(path.join(root, 'server/src/modules/x/store.test.ts'), 'CREATE TABLE linked_in_a_test (id TEXT)');
  writeFileSync(path.join(root, 'server/src/test/helper.ts'), 'CREATE TABLE relay_in_test_dir (id TEXT)');
  writeFileSync(path.join(root, 'packages/shared/src/index.ts'), 'export {};\n');

  it('reports each one with its file and line, and ignores tests', () => {
    const hits = scan(root);
    assert.deepEqual(hits.map((h) => [h.file, h.value]).sort(), [
      ['server/src/modules/x/store.ts', 'linked_households'],
      ['server/src/modules/x/store.ts', 'links-001-init'],
    ]);
  });
  it('command line exits 1 and names them', () => {
    const r = spawnSync(process.execPath, [script, root], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /server\/src\/modules\/x\/store\.ts:1: reserved schema name "linked_households"/);
    assert.match(r.stderr, /reserved migration id "links-001-init"/);
  });
  it('fails (rather than passing) when the folders to scan are missing', () => {
    const empty = mkdtempSync(path.join(tmpdir(), 'reserved-empty-'));
    const r = spawnSync(process.execPath, [script, empty], { encoding: 'utf8' });
    assert.equal(r.status, 1);
  });
});

import { readFileSync } from 'node:fs';
function readRepoFile(rel) {
  return readFileSync(path.join(repo, rel), 'utf8');
}
