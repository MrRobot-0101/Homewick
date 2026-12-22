// The checks of a pull request are split over several machines (.github/workflows/ci.yml). Splitting must lose nothing:
// every job counts towards a final job, and every test file belongs to one test command and runs exactly once.
// node --test scripts/ci-checks.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVitest, parseCLI } from 'vitest/node';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');
const script = (file, name) => JSON.parse(read(file)).scripts[name];

// ---- the workflow, read by its indentation (there is no YAML package here) ----

const workflow = read('.github/workflows/ci.yml').replace(/^\s*#.*\n/gm, '');
const [head, jobsText] = workflow.split(/^jobs:\n/m);
const jobs = Object.fromEntries(
  jobsText.split(/^(?=  \S+:\n)/m).filter((text) => text.trim()).map((text) => [/^  (\S+):/.exec(text)[1], text]),
);
const field = (job, name) => new RegExp(`^    ${name}: (.*)$`, 'm').exec(jobs[job])?.[1];
const list = (text) => text.slice(1, -1).split(', ');
const commands = (job) => [...jobs[job].matchAll(/^        run: (?!\|)(.*)$/gm)].map((m) => m[1]);
const nodeVersion = (job) => Number(/^          node-version: (\d+)$/m.exec(jobs[job])[1]);

/** The final jobs, whose names must stay as they are for main's rules, and the Node.js their parts run on. */
const REQUIRED = { 'Typecheck, test and build': 24, 'Server tests on Node.js 22': 22 };
const gates = Object.keys(jobs).filter((job) => field(job, 'needs'));
const gateFor = (name) => gates.find((job) => field(job, 'name') === name);
const partsOf = (name) => list(field(gateFor(name), 'needs'));

/** The commands a job really runs: one for each part it is split into. */
function expanded(job) {
  const shards = /^        shard: (\[.*\])$/m.exec(jobs[job]);
  const each = shards ? list(shards[1]) : [''];
  return each.flatMap((shard) => commands(job).map((run) => run.replaceAll('${{ matrix.shard }}', shard)));
}
const runsFor = (name) => partsOf(name).flatMap(expanded);

test('a change is checked once, and a run on main is never cancelled or dropped', () => {
  assert.match(head, /^on:\n  push:\n    branches: \[main\]\n  pull_request:\n  workflow_dispatch:\n/m);
  assert.match(head, /^  group: ci-\$\{\{ github\.event_name == 'pull_request' && github\.ref \|\| github\.run_id \}\}$/m);
  assert.match(head, /^  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m);
});

test('the two final jobs are there once, and every other job counts towards one of them', () => {
  const names = Object.keys(jobs).map((job) => field(job, 'name'));
  for (const name of Object.keys(REQUIRED)) assert.equal(names.filter((n) => n === name).length, 1, name);
  assert.equal(new Set(names).size, names.length, 'two jobs have the same name');
  assert.equal(gates.length, Object.keys(REQUIRED).length);
  const parts = Object.keys(REQUIRED).flatMap(partsOf);
  assert.deepEqual([...parts].sort(), Object.keys(jobs).filter((job) => !gates.includes(job)).sort());
  for (const [name, node] of Object.entries(REQUIRED)) {
    for (const part of partsOf(name)) assert.equal(nodeVersion(part), node, `${part} runs on another Node.js`);
  }
});

test('nothing in a part can be skipped, or fail without failing the part', () => {
  for (const job of Object.keys(jobs).filter((j) => !gates.includes(j))) {
    assert.doesNotMatch(jobs[job], /^\s*(- )?(if|continue-on-error):|\|\||--passWithNoTests|--pass-with-no-tests/m, job);
  }
});

test('a final job always gives an answer, and passes only when every part passed', () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'homewick-ci-checks-'));
  try {
    for (const gate of gates) {
      // Skipped counts as passed in GitHub's rules, so the gate itself must never be skipped.
      assert.equal(field(gate, 'if'), 'always()');
      assert.match(jobs[gate], /^        shell: node \{0\}$/m);
      assert.match(jobs[gate], /^          PARTS: \$\{\{ toJSON\(needs\) \}\}$/m);
      assert.doesNotMatch(jobs[gate], /continue-on-error/);
      const file = path.join(folder, gate);
      writeFileSync(file, /^        run: \|\n((?:          .*\n)+)/m.exec(jobs[gate])[1].replace(/^ {10}/gm, ''));
      const answer = (...results) => {
        const needs = Object.fromEntries(results.map((result, i) => [`part-${i}`, { result, outputs: {} }]));
        return spawnSync(process.execPath, [file], { env: { ...process.env, PARTS: JSON.stringify(needs) } }).status;
      };
      assert.equal(answer('success', 'success', 'success'), 0);
      for (const bad of ['failure', 'cancelled', 'skipped']) {
        assert.equal(answer('success', bad, 'success'), 1, bad);
        assert.equal(answer(bad), 1, bad);
      }
      assert.equal(answer(), 1, 'no parts at all');
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('every action is pinned to a commit, with its version beside it', () => {
  for (const file of ['ci.yml', 'release.yml']) {
    const uses = read(`.github/workflows/${file}`).match(/^.*\buses:.*$/gm);
    assert.ok(uses.length > 0);
    for (const line of uses) assert.match(line, /uses: [\w./-]+@[0-9a-f]{40} # v\d/);
  }
});

test('splitting the work left no check out', () => {
  // "npm test", which releases and people use, is these two together.
  assert.equal(script('package.json', 'test'), 'npm run test:scripts && npm run test -w server');
  const whole = (name) => [...new Set(runsFor(name).map((run) => run.replace(/ -- --shard=\S+$/, '')))].sort();
  assert.deepEqual(whole('Server tests on Node.js 22'), ['npm ci', 'npm run build', 'npm run test:scripts', 'npm test -w server']);
  assert.deepEqual(whole('Typecheck, test and build'), [
    'node scripts/check-reserved-schema.mjs',
    'npm ci',
    'npm run build',
    'npm run test:e2e',
    'npm run test:scripts',
    'npm run typecheck -w server',
    'npm run typecheck -w web',
    'npm test -w server',
    'npm test -w web',
    'npx playwright install --with-deps --only-shell chromium',
    'npx tsc -p e2e/tsconfig.json',
  ]);
});

// ---- every test file, exactly once ----

const SKIP = new Set(['node_modules', 'dist', '.git', 'test-results', 'playwright-report']);
function testFiles(folder = '') {
  return readdirSync(path.join(ROOT, folder), { withFileTypes: true }).flatMap((entry) => {
    const file = path.posix.join(folder, entry.name);
    if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : testFiles(file);
    return /\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name) ? [file] : [];
  }).sort();
}
const onDisk = testFiles();
const relative = (file) => path.relative(ROOT, file).split(path.sep).join('/');

/** The files one Vitest command runs, worked out by Vitest itself, with the part of the work it was given. */
async function vitestFiles(workspace, command) {
  const { filter, options } = parseCLI(command);
  const vitest = await createVitest('test', { ...options, root: path.join(ROOT, workspace), watch: false }, { logLevel: 'silent' });
  try {
    const specs = await vitest.getRelevantTestSpecifications(filter);
    const Sequencer = vitest.config.sequence.sequencer;
    const chosen = vitest.config.shard ? await new Sequencer(vitest).shard(specs) : specs;
    return chosen.map((spec) => relative(spec.moduleId));
  } finally {
    await vitest.close();
  }
}

const shardOf = (run) => / -- (--shard=\S+)$/.exec(run)?.[1] ?? '';
const plusShard = (base, run) => `${base} ${shardOf(run)}`.trim();

const serverFiles = async (name) => {
  const runs = runsFor(name).filter((run) => run.startsWith('npm test -w server'));
  const parts = [];
  for (const run of runs) parts.push(await vitestFiles('server', plusShard(script('server/package.json', 'test'), run)));
  return parts;
};

for (const name of Object.keys(REQUIRED)) {
  test(`${name}: every server test file runs exactly once`, async () => {
    const parts = await serverFiles(name);
    assert.ok(parts.length > 1, 'the server tests are not split');
    for (const part of parts) assert.ok(part.length > 0, 'a part with nothing to do');
    assert.deepEqual(parts.flat().sort(), onDisk.filter((file) => file.startsWith('server/')));
  });
}

test('every browser test runs exactly once, whichever part it falls in', () => {
  const [program, ...args] = script('package.json', 'test:e2e').split(' ');
  assert.equal(program, 'playwright');
  const cli = path.join(ROOT, 'node_modules/@playwright/test/cli.js');
  const listed = (...extra) => {
    const out = execFileSync(process.execPath, [cli, ...args, '--list', '--reporter=json', ...extra], {
      cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26,
    });
    const specs = (suite) => [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specs)];
    return JSON.parse(out).suites.flatMap(specs).map((spec) => ({ id: spec.id, file: `e2e/tests/${path.basename(spec.file)}` }));
  };
  const all = listed();
  const parts = runsFor('Typecheck, test and build').filter((run) => run.startsWith('npm run test:e2e')).map((run) => listed(shardOf(run)));
  assert.ok(parts.length > 1, 'the browser tests are not split');
  for (const part of parts) assert.ok(part.length > 0, 'a part with nothing to do');
  assert.deepEqual(parts.flat().map((t) => t.id).sort(), all.map((t) => t.id).sort());
  assert.deepEqual([...new Set(all.map((t) => t.file))].sort(), onDisk.filter((file) => file.startsWith('e2e/')));
});

test('every other test file belongs to exactly one test command', async () => {
  assert.equal(script('package.json', 'test:scripts'), 'node --test "scripts/*.test.mjs"');
  assert.equal(script('web/package.json', 'test:scripts'), 'node --import tsx --test "scripts/*.test.ts"');
  const [first, web] = script('web/package.json', 'test').split(' && ');
  assert.equal(first, 'npm run test:scripts');
  const run = [
    ...onDisk.filter((file) => /^scripts\/[^/]+\.test\.mjs$/.test(file)),
    ...onDisk.filter((file) => /^web\/scripts\/[^/]+\.test\.ts$/.test(file)),
    ...(await vitestFiles('web', web)),
  ];
  assert.deepEqual(run.sort(), onDisk.filter((file) => !/^(server|e2e)\//.test(file)));
});
