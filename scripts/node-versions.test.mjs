// The image, the workflows and the guides must agree on which Node.js Homewick runs on, and the oldest version that
// homes without Docker may use must stay tested: node --test scripts/node-versions.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const all = (text, pattern) => [...text.matchAll(pattern)].map((m) => Number(m[1]));

const [image, councilImage] = all(read('Dockerfile'), /^ARG (?:COUNCIL_BINS_)?NODE_IMAGE=node:(\d+)-/gm);
const oldest = Number(/^>=(\d+)$/.exec(JSON.parse(read('package.json')).engines.node)[1]);

test('both images use the same Node.js, one that gets security fixes until April 2028 or later', () => {
  assert.equal(councilImage, image);
  assert.ok(image >= 24, `the image is on Node.js ${image}`);
});

test('a release is tested on the Node.js its image runs on', () => {
  const versions = all(read('.github/workflows/release.yml'), /node-version: (\d+)/g);
  assert.ok(versions.length > 0);
  assert.deepEqual([...new Set(versions)], [image]);
});

test('every change is tested on the Node.js of the image and on the oldest one Homewick allows', () => {
  const versions = all(read('.github/workflows/ci.yml'), /node-version: (\d+)/g);
  assert.ok(versions.includes(image), `ci.yml does not test Node.js ${image}`);
  assert.ok(versions.includes(oldest), `ci.yml does not test Node.js ${oldest}`);
});

test('Node.js 22 stays allowed for homes that run Homewick without Docker', () => {
  assert.equal(oldest, 22);
});

test('the installed database component is one with ready-made files for Node.js 24', () => {
  const { version } = JSON.parse(read('package-lock.json')).packages['node_modules/better-sqlite3'];
  assert.ok(Number(version.split('.')[0]) >= 12, `better-sqlite3 ${version} has none, so installing it needs a compiler`);
});

test('the install guide installs the Node.js the image uses', () => {
  assert.ok(read('docs/INSTALL.md').includes(`https://deb.nodesource.com/setup_${image}.x`));
});
