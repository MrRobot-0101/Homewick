import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CANONICAL_REPOSITORY, compareVersions, decide, highestStable, isNewestStable, olderStables, parseVersion } from './release-tags.mjs';

const TAGS = ['v0.9.6', 'v0.9.7', 'v0.9.8', 'demo-0.8.6-a2f8c72', 'v1.0.0-beta.1'];
const base = { versionFile: '0.9.9\n', repository: CANONICAL_REPOSITORY, existingTags: [...TAGS, 'v0.9.9'], onMain: true };
const run = (over) => decide({ tag: 'v0.9.9', ...base, ...over });
const refuses = (over, pattern) => assert.throws(() => run(over), pattern);

describe('stable releases', () => {
  it('the newest stable moves latest', () => {
    assert.deepEqual(run({}), { version: '0.9.9', prerelease: false, latest: true, tags: ['0.9.9', 'latest'] });
  });
  it('re-running the newest stable (equal) still moves latest', () => {
    const r = run({ tag: 'v0.9.8', versionFile: '0.9.8', existingTags: TAGS });
    assert.equal(r.latest, true);
  });
  it('an older stable publishes its own tag only', () => {
    const r = run({ tag: 'v0.9.7', versionFile: '0.9.7', existingTags: TAGS });
    assert.deepEqual(r, { version: '0.9.7', prerelease: false, latest: false, tags: ['0.9.7'] });
  });
  it('compares numbers, not strings: 0.10 is newer than 0.9.8', () => {
    assert.equal(run({ tag: 'v0.10', versionFile: '0.10', existingTags: [...TAGS, 'v0.10'] }).latest, true);
    assert.equal(run({ tag: 'v0.9.10', versionFile: '0.9.10', existingTags: [...TAGS, 'v0.9.10'] }).latest, true);
    assert.equal(run({ tag: 'v0.9.9', existingTags: [...TAGS, 'v0.9.9', 'v0.10.0'] }).latest, false);
  });
  it('two-part and three-part versions are the same number (0.9 equals 0.9.0)', () => {
    assert.equal(run({ tag: 'v0.9.0', versionFile: '0.9.0', existingTags: ['v0.9', 'v0.9.0'] }).latest, true);
    assert.equal(run({ tag: 'v0.9', versionFile: '0.9', existingTags: ['v0.9.0', 'v0.9'] }).latest, true);
    assert.equal(run({ tag: 'v0.9', versionFile: '0.9', existingTags: ['v0.9.1', 'v0.9'] }).latest, false);
  });
  it('the first ever stable release moves latest', () => {
    assert.equal(run({ existingTags: ['v0.9.9'] }).latest, true);
  });
  it('a newer pre-release already tagged does not hold back a stable release', () => {
    assert.equal(run({ existingTags: ['v0.9.8', 'v0.9.9', 'v1.0.0-rc.1'] }).latest, true);
  });
  it('is refused when the tag is not on the default branch', () => {
    refuses({ onMain: false }, /not on the default branch/);
  });
  it('is refused when the tag list does not contain the tag (tags not fetched)', () => {
    refuses({ existingTags: ['v0.9.8'] }, /does not include v0\.9\.9/);
    refuses({ existingTags: [] }, /does not include/);
  });
});

describe('pre-releases', () => {
  const pre = (v, over = {}) => run({ tag: `v${v}`, versionFile: v, existingTags: [...TAGS, `v${v}`], ...over });
  for (const v of ['1.0.0-alpha.1', '1.0.0-beta.2', '0.9.9-rc.1', '1.0.0-rc.10']) {
    it(`${v} publishes only its own tag`, () => {
      assert.deepEqual(pre(v), { version: v, prerelease: true, latest: false, tags: [v] });
    });
  }
  it('is a pre-release even when no stable release exists', () => {
    assert.equal(pre('1.0.0-beta.1', { existingTags: ['v1.0.0-beta.1'] }).latest, false);
  });
  it('is a pre-release of an older line too, and never latest', () => {
    assert.equal(pre('0.9.5-rc.1').latest, false);
  });
  it('may be tagged off the default branch', () => {
    assert.equal(pre('1.0.0-alpha.2', { onMain: false }).prerelease, true);
  });
});

describe('malformed or unsafe input', () => {
  for (const v of ['1', '1.2.3.4', '01.2.3', '1.02.3', '1.2.03', '1.2.3+abc', '1.2.3-rc.1+abc', '1.2.3-rc', '1.2.3-rc.01', '1.2.3-rc.0', '1.2.3-dev.1', '1.2.3-beta', '1.2-rc.1', '1.2.3-RC.1', '1.2.3-rc.1.2', 'v1.2.3', '1.2.3-', '', 'latest']) {
    it(`rejects version "${v}"`, () => refuses({ tag: `v${v}`, versionFile: v }, /not a release version/));
  }
  it('rejects a tag that does not match VERSION', () => {
    refuses({ tag: 'v0.9.8' }, /does not match VERSION/);
    refuses({ tag: '0.9.9' }, /does not match VERSION/);
    refuses({ tag: 'v0.9' }, /does not match VERSION/);
    refuses({ tag: 'v0.9.9-rc.1' }, /does not match VERSION/);
  });
  it('refuses any repository other than the canonical one', () => {
    refuses({ repository: 'MrRobot-0101/homewick' }, /only published from/);
    refuses({ repository: 'someone/Homewick' }, /only published from/);
    refuses({ repository: 'MrRobot-0101/Homewick-private' }, /only published from/);
    refuses({ repository: '' }, /No repository/);
    assert.throws(() => decide({ tag: 'v1.0.0-rc.1', versionFile: '1.0.0-rc.1', repository: 'someone/fork', existingTags: [], onMain: true }), /only published from/);
  });
  it('fails closed when any input is missing', () => {
    refuses({ tag: undefined }, /No tag/);
    refuses({ versionFile: undefined }, /VERSION file/);
    refuses({ existingTags: undefined }, /existing tags/);
    refuses({ onMain: undefined }, /default branch was not given/);
    refuses({ onMain: 'true' }, /default branch was not given/);
    refuses({ repository: undefined }, /No repository/);
  });
});

describe('version ordering', () => {
  it('orders numbers numerically', () => {
    assert.ok(compareVersions('0.10.0', '0.9.9') > 0);
    assert.ok(compareVersions('0.9.8', '0.9.10') < 0);
    assert.equal(compareVersions('1.0', '1.0.0'), 0);
  });
  it('orders -rc.10 above -rc.9, and alpha < beta < rc < stable', () => {
    assert.ok(compareVersions('1.0.0-rc.10', '1.0.0-rc.9') > 0);
    assert.ok(compareVersions('1.0.0-alpha.9', '1.0.0-beta.1') < 0);
    assert.ok(compareVersions('1.0.0-beta.9', '1.0.0-rc.1') < 0);
    assert.ok(compareVersions('1.0.0-rc.9', '1.0.0') < 0);
    assert.ok(compareVersions('1.0.0-rc.1', '0.9.9') > 0);
  });
  it('highestStable ignores pre-releases, other tags and malformed tags', () => {
    assert.equal(highestStable(['v0.9.8', 'v0.9.10', 'v1.0.0-rc.1', 'demo-0.8.6', 'v1', 'v2.0.0.1', 'latest', 'V3.0.0']), '0.9.10');
    assert.equal(highestStable([]), null);
    assert.equal(highestStable(['v1.0.0-beta.1']), null);
  });
  it('isNewestStable goes by the list it is given, which must hold the version', () => {
    assert.equal(isNewestStable('0.9.8', ['v0.9.8']), true);
    assert.equal(isNewestStable('0.9.8', ['v0.9.8', 'v0.9.9']), false);
    assert.throws(() => isNewestStable('0.9.8', ['v0.9.9']), /does not include v0\.9\.8/);
  });
  it('olderStables lists what came before, newest first', () => {
    const tags = ['v0.9.8', 'v0.9.10', 'v0.9.9', 'v1.0.0-rc.1', 'v1.0.0', 'demo-0.8.6'];
    assert.deepEqual(olderStables('1.0.0', tags), ['0.9.10', '0.9.9', '0.9.8']);
    assert.deepEqual(olderStables('1.0.0-rc.2', tags), ['0.9.10', '0.9.9', '0.9.8']);
    assert.deepEqual(olderStables('0.9.8', tags), []);
  });
  it('parseVersion rejects non-strings', () => {
    assert.equal(parseVersion(undefined), null);
    assert.equal(parseVersion(1), null);
  });
});

describe('command line', () => {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'release-tags.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'release-tags-'));
  const files = { version: path.join(dir, 'VERSION'), tags: path.join(dir, 'tags.txt') };
  writeFileSync(files.version, '0.9.9\n');
  writeFileSync(files.tags, 'v0.9.8\nv0.9.9\n');
  const args = (...extra) => [script, '--tag', 'v0.9.9', '--version-file', files.version, '--tags-file', files.tags, '--repository', CANONICAL_REPOSITORY, '--on-main', 'true', ...extra];

  it('prints key=value lines on success', () => {
    const out = execFileSync(process.execPath, args(), { encoding: 'utf8' });
    assert.equal(out, 'version=0.9.9\nprerelease=false\nlatest=true\ntags=0.9.9,latest\n');
  });
  it('prints nothing to stdout, one error line and exits 1 on failure', () => {
    const r = spawnSync(process.execPath, [script, '--tag', 'v0.9.9', '--version-file', files.version, '--tags-file', files.tags, '--repository', 'someone/fork', '--on-main', 'true'], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^::error::Releases are only published from /);
  });
  it('fails when an input is missing or unreadable', () => {
    for (const drop of ['--tag', '--version-file', '--tags-file', '--repository', '--on-main']) {
      const a = args();
      const i = a.indexOf(drop);
      a.splice(i, 2);
      const r = spawnSync(process.execPath, a, { encoding: 'utf8' });
      assert.equal(r.status, 1, drop);
      assert.equal(r.stdout, '', drop);
    }
    const a = args();
    a[a.indexOf('--tags-file') + 1] = path.join(dir, 'missing.txt');
    const r = spawnSync(process.execPath, a, { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
  });
});
