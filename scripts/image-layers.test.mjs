// Keeps updates small: an ordinary release must change only the last layers of the image, the ones holding Homewick
// itself, and not the server's packages or the council helper below them (see "How the image is laid out" in the
// Dockerfile). node --test scripts/image-layers.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

/** The build stages: each instruction on one line, without the comments. */
const stages = {};
let current = [];
for (const line of readFileSync(join(root, 'Dockerfile'), 'utf8').replace(/^#.*\n/gm, '').replace(/\\\n\s*/g, ' ').split('\n').filter(Boolean)) {
  const from = /^FROM .* AS (\S+)$/.exec(line);
  if (from) current = stages[from[1]] = [];
  current.push(line);
}
const steps = (stage, kind) => stages[stage].filter((line) => line.startsWith(kind));

test('only the first stage reads the package files that hold the version, and the rest get them without it', () => {
  assert.ok(steps('manifests', 'COPY').some((line) => line.includes('package-lock.json')));
  for (const stage of ['build', 'server-packages']) {
    const beforeInstall = stages[stage].slice(0, stages[stage].findIndex((line) => line.includes('npm ci ')));
    assert.deepEqual(beforeInstall.filter((line) => line.startsWith('COPY')), ['COPY --from=manifests /app ./'], stage);
  }
  assert.deepEqual(steps('prod-deps', 'COPY'), ['COPY --from=server-packages /image/app ./']);
});

test('the version number is taken out of every package file, and nothing else is', () => {
  const dir = mkdtempSync(join(tmpdir(), 'homewick-manifests-'));
  try {
    const files = steps('manifests', 'COPY').flatMap((line) => line.split(' ').slice(1, -1));
    for (const file of files) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      cpSync(join(root, file), join(dir, file));
    }
    const script = /^RUN node -e '(.*)'$/.exec(steps('manifests', 'RUN')[0])[1];
    execFileSync(process.execPath, ['-e', script], { cwd: dir });

    const { version, workspaces } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    assert.deepEqual(files.toSorted(), ['package-lock.json', 'package.json', ...workspaces.map((w) => `${w}/package.json`)].toSorted());
    for (const file of files) {
      const [before, after] = [root, dir].map((at) => JSON.parse(readFileSync(join(at, file), 'utf8')));
      const own = file === 'package-lock.json' ? [before, ...['', ...workspaces].map((w) => before.packages[w])] : [before];
      for (const part of own) {
        assert.equal(part.version, version, file);
        part.version = '0.0.0';
      }
      assert.deepEqual(after, before, file);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the layers below Homewick's own files are the same every time they are built", () => {
  // The packages and the helper come from stages that end by giving every file the fixed date.
  const fixed = /find \/image -exec touch -h -d "\$\{LAYER_DATE\}" \{\} \+$/;
  for (const stage of ['prod-deps', 'council-bins']) assert.match(steps(stage, 'RUN').at(-1), fixed, stage);
  assert.match(steps('runtime-base-1', 'RUN').at(-1), /-exec touch -h -d "\$\{LAYER_DATE\}" \{\} \+$/);
  assert.deepEqual(steps('runtime-base-1', 'COPY'), ['COPY --from=council-bins /image/ /']);
  // Nothing else makes a layer there: "WORKDIR /app" before the packages would make the folder with today's date.
  assert.equal(stages.runtime[1], 'COPY --from=prod-deps /image/ /');
  assert.deepEqual(steps('runtime', 'RUN'), []);
  // Without its own ARG line a stage would see no date at all, and "touch" would stop the build or use today's.
  assert.match(readFileSync(join(root, 'Dockerfile'), 'utf8').split(/^FROM /m)[0], /^ARG LAYER_DATE=20\d\d-\d\d-\d\dT00:00:00Z$/m);
  for (const stage of ['prod-deps', 'council-bins', 'runtime-base-1']) assert.ok(stages[stage].includes('ARG LAYER_DATE'), stage);
});

test('the release version comes after everything that makes a layer', () => {
  const version = stages.runtime.findIndex((line) => line.startsWith('ARG HOMEWICK_VERSION'));
  const lastCopy = stages.runtime.findLastIndex((line) => /^(COPY|RUN|ADD)/.test(line));
  assert.ok(version > lastCopy);
  for (const [stage, lines] of Object.entries(stages)) if (stage !== 'runtime') assert.equal(lines.some((line) => /HOMEWICK_(VERSION|REVISION)/.test(line)), false, stage);
});

test('the image has the parts of the server that are used when it runs', () => {
  const copied = steps('runtime', 'COPY').flatMap((line) => line.split(' ').filter((word) => !word.startsWith('--')).slice(1, -1));
  for (const path of ['package.json', 'tsconfig.base.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'packages', 'server', 'web/package.json']) {
    assert.ok(copied.includes(path), path);
    assert.ok(existsSync(join(root, path)), path);
  }
});
