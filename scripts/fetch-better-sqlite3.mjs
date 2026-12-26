// Fetches better-sqlite3's prebuilt binary for the image, and unpacks it only when its SHA-256 is the one kept in
// server/better-sqlite3.sha256. The Dockerfile runs it in node_modules/better-sqlite3:
//   node fetch-better-sqlite3.mjs <checksum file> <x64|arm64>
// A checksum that differs, or none for this file, stops the build. A download that cannot be had does not: the next
// stage then compiles better-sqlite3 from the source in the package, which package-lock.json pins.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const RELEASES = 'https://github.com/WiseLibs/better-sqlite3/releases/download';
/** The platforms the image is released for. Any other is compiled. */
const CHECKED = ['x64', 'arm64'];
const PAUSES_S = [5, 15, 30];

/** The checksum file: "<sha256>  <file name>" a line, with "#" comments. */
export const readSums = (text) =>
  new Map(
    text
      .split('\n')
      .map((line) => /^([0-9a-f]{64}) {2}(\S+)$/.exec(line.trim()))
      .filter(Boolean)
      .map(([, sum, name]) => [name, sum]),
  );

export const binaryName = (version, abi, cpu) => `better-sqlite3-v${version}-node-v${abi}-linux-${cpu}.tar.gz`;

/** Unpack the checked binary into `dir`. Returns false when it is left to be compiled; throws to stop the build. */
export async function fetchBinary({ dir, sums, cpu, abi = process.versions.modules, get = fetch, pauses = PAUSES_S, log = console.log }) {
  if (!CHECKED.includes(cpu)) return false;
  const { version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const name = binaryName(version, abi, cpu);
  const url = `${RELEASES}/v${version}/${name}`;
  const expected = readSums(sums).get(name);
  if (!expected) {
    throw new Error(`server/better-sqlite3.sha256 has no checksum for ${name}. Download ${url}, check it, and add the line that sha256sum prints for it.`);
  }
  let file = null;
  for (let i = 0; !file && i <= pauses.length; i++) {
    try {
      const res = await get(url);
      if (!res.ok) throw new Error(`the answer was ${res.status}`);
      file = Buffer.from(await res.arrayBuffer());
    } catch (err) {
      log(`Could not fetch ${name}: ${err.message}`);
      if (i < pauses.length) await new Promise((r) => setTimeout(r, pauses[i] * 1000));
    }
  }
  if (!file) return false;
  const actual = createHash('sha256').update(file).digest('hex');
  if (actual !== expected) {
    throw new Error(
      `${name} is not the file server/better-sqlite3.sha256 expects.\n  expected ${expected}\n  got      ${actual}\n` +
        'Do not replace the checksum until you know why the release file changed.',
    );
  }
  const work = mkdtempSync(join(tmpdir(), 'better-sqlite3-'));
  try {
    writeFileSync(join(work, name), file);
    execFileSync('tar', ['-xzf', join(work, name), '-C', dir]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  log(`Unpacked ${name}, checksum as expected`);
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [sumsFile, cpu] = process.argv.slice(2);
  try {
    await fetchBinary({ dir: process.cwd(), sums: readFileSync(sumsFile, 'utf8'), cpu });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
