import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findPrevious, labelProblem, LIMITS, packageVersion } from './release-smoke.mjs';

// What a household does with a running image needs Docker, so it is not tested here: the release workflow runs it.

describe('choosing the release to update from', () => {
  const tags = ['v0.9.7', 'v0.9.8', 'v0.9.9', 'v0.9.10', 'v1.0.0-rc.1', 'v1.1.0', 'demo-0.8.6-a2f8c72'];
  const find = (version, published, variant = '') => findPrevious({ version, existingTags: tags, variant, exists: async (t) => published.includes(t) });
  it('is the newest older stable release', async () => {
    assert.equal(await find('0.9.10', ['0.9.8', '0.9.9', '0.9.10']), '0.9.9');
    assert.equal(await find('1.0.0-rc.1', ['0.9.9', '0.9.10', '1.0.0-rc.1']), '0.9.10');
  });
  it('is the same variant', async () => {
    assert.equal(await find('0.9.9', ['0.9.8', '0.9.8-council'], '-council'), '0.9.8-council');
  });
  it('skips a tag whose release never produced an image', async () => {
    assert.equal(await find('0.9.10', ['0.9.8']), '0.9.8');
  });
  it('is null for the first release, but an error when older releases have no image', async () => {
    assert.equal(await find('0.9.7', []), null);
    await assert.rejects(find('0.9.9', []), /No image was found/);
  });
});

describe('what the image says about itself', () => {
  const labels = { 'org.opencontainers.image.version': '0.9.9', 'org.opencontainers.image.revision': 'abc' };
  it('must be this version, and this commit when one is given', () => {
    assert.equal(labelProblem(labels, { version: '0.9.9' }), null);
    assert.equal(labelProblem(labels, { version: '0.9.9', revision: 'abc' }), null);
    assert.match(labelProblem(labels, { version: '0.9.10' }), /version 0\.9\.9, not 0\.9\.10/);
    assert.match(labelProblem(labels, { version: '0.9.9', revision: 'def' }), /built from abc, not def/);
    assert.match(labelProblem(null, { version: '0.9.9' }), /version unknown/);
  });
  it('a two-part version is a three-part package version', () => {
    assert.equal(packageVersion('1.0'), '1.0.0');
    assert.equal(packageVersion('1.0.1'), '1.0.1');
    assert.equal(packageVersion('1.0.0-rc.1'), '1.0.0-rc.1');
  });
});

describe('the limits on the container', () => {
  it('are the ones compose.yaml sets', () => {
    const compose = readFileSync(new URL('../compose.yaml', import.meta.url), 'utf8');
    const list = (key) => (new RegExp(`^    ${key}: \\[(.*)\\]$`, 'm').exec(compose)?.[1] ?? '').split(', ');
    assert.deepEqual(LIMITS, [...list('cap_drop').flatMap((c) => ['--cap-drop', c]), ...list('cap_add').flatMap((c) => ['--cap-add', c])]);
  });
});

describe('the docker commands it runs', () => {
  // Stands in for Docker 28.0, which GitHub's machines have: "image inspect" has no --platform option there.
  const FAKE_DOCKER = `#!/usr/bin/env node
const args = process.argv.slice(2);
require('node:fs').appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + '\\n');
if (args[0] === 'image' && args[1] === 'inspect' && args.some((a) => a.startsWith('--platform'))) {
  console.error('unknown flag: --platform');
  process.exit(1);
}
if (args[0] === 'port') console.log('127.0.0.1:' + process.env.FAKE_PORT);
else if (args.includes('{{json .Config.Labels}}')) console.log(process.env.FAKE_LABELS);
else if (args[0] === 'inspect') console.log('running healthy');
else console.log('ok');
`;

  it('work without "image inspect --platform", and the started image must be this version', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'homewick-fake-docker-'));
    const server = createServer((req, res) => res.end('{"ok":true}')).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      writeFileSync(join(dir, 'docker'), FAKE_DOCKER);
      chmodSync(join(dir, 'docker'), 0o755);
      const image = 'ghcr.io/example/homewick-server@sha256:abc';
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL('./release-smoke.mjs', import.meta.url)), '--image', image, '--version', '0.9.10', '--platform', 'linux/arm64'],
        {
          env: {
            ...process.env,
            PATH: `${dir}${delimiter}${process.env.PATH}`,
            FAKE_LOG: join(dir, 'log'),
            FAKE_PORT: String(server.address().port),
            FAKE_LABELS: '{"org.opencontainers.image.version":"0.9.9"}',
          },
        },
      );
      let stderr = '';
      child.stderr.on('data', (d) => (stderr += d));
      const [code] = await once(child, 'close');
      assert.equal(code, 1);
      assert.match(stderr, /::error::The image says it is version 0\.9\.9, not 0\.9\.10/);

      const calls = readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      for (const name of ['pull', 'run']) {
        const call = calls.find((c) => c[0] === name);
        assert.equal(call[call.indexOf('--platform') + 1], 'linux/arm64', name);
        assert.ok(call.includes(image), name);
      }
      const run = calls.find((c) => c[0] === 'run');
      // As compose.yaml: restoring from Settings relies on Docker starting Homewick again.
      const compose = readFileSync(new URL('../compose.yaml', import.meta.url), 'utf8');
      assert.equal(run[run.indexOf('--restart') + 1], /^    restart: (.+)$/m.exec(compose)[1]);
      assert.match(compose, /HOMEWICK_RESTORE_IN_APP: "\$\{HOMEWICK_RESTORE_IN_APP:-1\}"/);
      assert.deepEqual(run.slice(run.indexOf('--cap-drop')).slice(0, LIMITS.length), LIMITS);
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
