// Checks package-lock.json. npm can write a lock file that leaves out a package something else needs (seen while
// updating the build tools: the server's own `glob` went missing). `npm audit` then finds nothing wrong, and
// Homewick does not start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** Every package in the lock file, by where it is installed ("" is the root, "server" a workspace). */
const { packages } = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));

/** Where `name` is found from the package at `from`, looking in each folder above it as Node does. */
function find(from, name) {
  for (let dir = from; ; dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '') {
    const at = `${dir && `${dir}/`}node_modules/${name}`;
    if (packages[at]) return at;
    if (!dir) return null;
  }
}

/** The packages that must be there for `entry` to work. Optional ones may be missing. */
const needs = (entry) => [
  ...Object.keys(entry.dependencies ?? {}),
  ...Object.keys(entry.devDependencies ?? {}),
  ...Object.keys(entry.peerDependencies ?? {}).filter((name) => !entry.peerDependenciesMeta?.[name]?.optional),
];

const older = (version, than) => {
  const [a, b] = [version, than].map((v) => v.split('-')[0].split('.').map(Number));
  const i = a.findIndex((n, at) => n !== b[at]);
  return i !== -1 && a[i] < b[i];
};

test('every package the lock file needs is in the lock file', () => {
  const missing = Object.entries(packages).flatMap(([from, entry]) => needs(entry).filter((name) => !find(from, name)).map((name) => `${from || 'the root'} needs ${name}`));
  assert.deepEqual(missing, []);
});

test('the build and test tools are not older than the versions that fixed their known vulnerabilities', () => {
  const fixedIn = { vite: '6.4.6', vitest: '4.1.12', '@vitest/mocker': '4.1.12' };
  const found = Object.entries(packages).map(([at, entry]) => [at.slice(at.lastIndexOf('node_modules/') + 13), entry.version, at]);
  for (const [name, version] of Object.entries(fixedIn)) {
    const copies = found.filter(([n, , at]) => n === name && at.includes('node_modules/'));
    assert.ok(copies.length > 0, `${name} is not in the lock file`);
    assert.deepEqual(copies.filter(([, v]) => older(v, version)).map(([, v, at]) => `${at} ${v}`), [], `${name} must be ${version} or newer`);
  }
  // The offline (PWA) build tool asks for an old glob; "overrides" in package.json gives it the fixed one.
  const glob = packages[find(find('web', 'workbox-build'), 'glob')].version;
  assert.ok(!older(glob, '14.0.8'), `workbox-build uses glob ${glob}`);
});
