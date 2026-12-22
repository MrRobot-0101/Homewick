import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repo, 'web/scripts/precompress.mjs');
const text = 'const a = "Homewick";\n'.repeat(500);
const compressed = ['assets/index-AbCd1234.js', 'assets/index-AbCd1234.css', 'sw.js', 'manifest.webmanifest', 'icon.svg'];
const left = { 'index.html': text, 'assets/inter-AbCd1234.woff2': text, 'icons/icon.png': text, 'assets/tiny-AbCd1234.js': 'export {}' };

describe('compressing the built web app', () => {
  let dir;
  const file = (name) => path.join(dir, name);
  const run = () => spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'homewick-precompress-'));
    for (const folder of ['assets', 'icons']) mkdirSync(file(folder));
    for (const name of compressed) writeFileSync(file(name), text);
    for (const [name, data] of Object.entries(left)) writeFileSync(file(name), data);
    // From an earlier, larger version of a file that is now too small to compress.
    writeFileSync(file('assets/tiny-AbCd1234.js.br'), 'old');
    const done = run();
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /Compressed 5 files/);
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('writes copies that hold exactly the same file, and keeps the file', () => {
    for (const name of compressed) {
      assert.equal(readFileSync(file(name), 'utf8'), text, name);
      assert.equal(brotliDecompressSync(readFileSync(file(`${name}.br`))).toString('utf8'), text, name);
      assert.equal(gunzipSync(readFileSync(file(`${name}.gz`))).toString('utf8'), text, name);
    }
  });
  it('leaves out the page, pictures, fonts and very small files, and removes an old copy', () => {
    for (const name of Object.keys(left)) for (const ending of ['.br', '.gz']) assert.equal(existsSync(file(name + ending)), false, name + ending);
  });
  it('can be run again without compressing its own copies', () => {
    assert.match(run().stdout, /Compressed 5 files/);
    assert.equal(existsSync(file('sw.js.br.br')) || existsSync(file('sw.js.gz.br')), false);
  });
  it('is part of the build', () => {
    assert.match(JSON.parse(readFileSync(path.join(repo, 'web/package.json'), 'utf8')).scripts.build, /vite build && node scripts\/precompress\.mjs/);
  });
});
