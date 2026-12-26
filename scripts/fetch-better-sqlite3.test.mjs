// The image takes better-sqlite3's prebuilt binary only when it has the checksum kept in the repository.
// node --test scripts/fetch-better-sqlite3.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { binaryName, fetchBinary, readSums } from './fetch-better-sqlite3.mjs';

const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');
/** Node's module version for each Node major the image may use. */
const ABI = { 22: '127', 24: '137' };

test('the repository has a checksum for both platforms, for the locked version and the image’s Node', () => {
  const { version } = JSON.parse(read('package-lock.json')).packages['node_modules/better-sqlite3'];
  const [, major] = /^ARG NODE_IMAGE=node:(\d+)-/m.exec(read('Dockerfile'));
  const sums = readSums(read('server/better-sqlite3.sha256'));
  assert.deepEqual([...sums.keys()].sort(), ['arm64', 'x64'].map((cpu) => binaryName(version, ABI[major], cpu)));
});

test('the Dockerfile fetches it with that check and in no other way', () => {
  const dockerfile = read('Dockerfile').replace(/^#.*\n/gm, '');
  assert.match(dockerfile, /node \/mnt\/fetch-better-sqlite3\.mjs \/mnt\/better-sqlite3\.sha256 "\$\{cpu\}"/);
  assert.doesNotMatch(dockerfile, /prebuild-install/);
  // When it is compiled instead, it is by the script that only compiles.
  assert.match(dockerfile, /cd node_modules\/better-sqlite3 && npm run build-release\b/);
  assert.doesNotMatch(dockerfile, /npm (rebuild|install|ci)[^&|;\n]* better-sqlite3/);
});

/** A made-up package folder and release archive. */
function made() {
  const root = mkdtempSync(join(tmpdir(), 'homewick-binary-'));
  const dir = join(root, 'package');
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '1.2.3' }));
  mkdirSync(join(root, 'files', 'build', 'Release'), { recursive: true });
  writeFileSync(join(root, 'files', 'build', 'Release', 'better_sqlite3.node'), 'binary');
  execFileSync('tar', ['-czf', join(root, 'release.tar.gz'), '-C', join(root, 'files'), 'build']);
  const archive = readFileSync(join(root, 'release.tar.gz'));
  const sum = createHash('sha256').update(archive).digest('hex');
  const options = (cpu, file = archive) => ({
    dir,
    cpu,
    abi: '137',
    sums: `# a comment\n${sum}  ${binaryName('1.2.3', '137', 'x64')}\n`,
    get: async () => new Response(file),
    pauses: [0],
    log: () => undefined,
  });
  const unpacked = () => existsSync(join(dir, 'build', 'Release', 'better_sqlite3.node'));
  return { root, options, unpacked, archive };
}

test('the expected file is unpacked, and any other stops the build before anything is unpacked', async () => {
  const { root, options, unpacked, archive } = made();
  try {
    await assert.rejects(fetchBinary(options('x64', Buffer.concat([archive, Buffer.from('more')]))), /is not the file .* expects.*\n.*expected [0-9a-f]{64}\n.*got +[0-9a-f]{64}/);
    assert.equal(unpacked(), false);
    assert.equal(await fetchBinary(options('x64')), true);
    assert.equal(unpacked(), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('no checksum for a released platform stops the build and says what to add', async () => {
  const { root, options, unpacked } = made();
  try {
    await assert.rejects(fetchBinary(options('arm64')), /no checksum for better-sqlite3-v1\.2\.3-node-v137-linux-arm64\.tar\.gz.*sha256sum/);
    assert.equal(unpacked(), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a download that cannot be had, or another platform, leaves it to be compiled', async () => {
  const { root, options, unpacked } = made();
  try {
    let tries = 0;
    const failing = async () => {
      tries += 1;
      return new Response('', { status: 502 });
    };
    assert.equal(await fetchBinary({ ...options('x64'), get: failing }), false);
    assert.equal(tries, 2);
    assert.equal(await fetchBinary({ ...options('arm'), get: () => assert.fail('nothing is fetched') }), false);
    assert.equal(unpacked(), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the release build takes no build layers from a cache', () => {
  assert.doesNotMatch(read('.github/workflows/release.yml'), /^\s*cache-(from|to):/m);
});
