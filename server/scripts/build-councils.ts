/**
 * Rebuilds server/src/modules/home/council/councils.json — the list of councils
 * shown in Settings → Bin days when no helper is installed on the server.
 *
 * The list comes from the uk-bin-collection package (MIT, © Robert Bradley,
 * https://github.com/robbrad/UKBinCollectionData): its `tests/input.json` has
 * one entry per council. This script only READS that JSON file; it never runs
 * the package.
 *
 * Run it again whenever you want the snapshot to match a newer release:
 *
 *   # 1. get the package somewhere (any machine with Python; nothing is run)
 *   python3 -m venv /tmp/ukbcd
 *   /tmp/ukbcd/bin/pip install --require-hashes --no-deps --only-binary :all: -r server/council-helper/requirements.txt
 *   # 2. from the repository root
 *   npx tsx server/scripts/build-councils.ts /tmp/ukbcd/lib/python3.13/site-packages/uk_bin_collection/tests/input.json
 *   #    (python3.13 = whichever Python version made the venv)
 *
 * (or download uk_bin_collection/tests/input.json from the GitHub repository
 * and pass that path). The package version is read from the `*.dist-info`
 * folder next to it when there is one; pass it as a second argument otherwise.
 *
 * The example addresses in input.json are NOT copied: the script refuses to
 * write the file if any example UPRN or postcode survives in a web address.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { councilsFromInputJson } from '../src/modules/home/council/list.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.resolve(here, '../src/modules/home/council/councils.json');

const [inputPath, versionArg] = process.argv.slice(2);
if (!inputPath) {
  console.error('usage: npx tsx server/scripts/build-councils.ts <path to uk_bin_collection/tests/input.json> [version]');
  process.exit(2);
}

const doc = JSON.parse(fs.readFileSync(inputPath, 'utf8')) as Record<string, Record<string, unknown>>;
const councils = councilsFromInputJson(doc);

/** "0.173.9" from …/site-packages/uk_bin_collection-0.173.9.dist-info, when the file sits in an installed package. */
function installedVersion(): string | null {
  const sitePackages = path.resolve(path.dirname(inputPath), '../..');
  try {
    for (const name of fs.readdirSync(sitePackages)) {
      const m = /^uk_bin_collection-(.+)\.dist-info$/.exec(name);
      if (m) return m[1];
    }
  } catch {
    /* not an installed package */
  }
  return null;
}

/* Nothing of the example household may survive where it could be mistaken for the family's own details. */
const leaks: string[] = [];
for (const council of councils) {
  const raw = doc[council.id] ?? {};
  const addresses = `${council.url} ${council.urlTemplate ?? ''}`.toLowerCase();
  const everything = JSON.stringify(council).toLowerCase();
  const uprn = typeof raw.uprn === 'string' ? raw.uprn.trim() : '';
  const postcode = typeof raw.postcode === 'string' ? raw.postcode.trim().toLowerCase() : '';
  const house = typeof raw.house_number === 'string' ? raw.house_number.trim().toLowerCase() : '';
  if (uprn.length >= 5 && everything.includes(uprn.toLowerCase())) leaks.push(`${council.id}: example UPRN`);
  if (postcode) {
    for (const spelling of [postcode, postcode.replace(' ', ''), postcode.replace(' ', '+'), postcode.replace(' ', '%20')]) {
      if (addresses.includes(spelling)) leaks.push(`${council.id}: example postcode in a web address`);
    }
  }
  if (house.length >= 6 && addresses.includes(encodeURIComponent(house).toLowerCase())) leaks.push(`${council.id}: example house number in a web address`);
  if (/(?<![a-z0-9])\d{8,}(?![a-z0-9])/.test(addresses)) leaks.push(`${council.id}: a long number is left in a web address`);
}
if (leaks.length) {
  console.error(`Refusing to write ${target}:\n  ${leaks.join('\n  ')}`);
  process.exit(1);
}

const out = {
  source: 'uk-bin-collection (MIT, © Robert Bradley) — https://github.com/robbrad/UKBinCollectionData — uk_bin_collection/tests/input.json',
  version: versionArg ?? installedVersion() ?? 'unknown',
  generatedBy: 'server/scripts/build-councils.ts',
  count: councils.length,
  councils,
};
fs.writeFileSync(target, `${JSON.stringify(out, null, 1)}\n`);

const count = (pick: (c: (typeof councils)[number]) => boolean) => councils.filter(pick).length;
console.log(`${councils.length} councils (helper ${out.version}) → ${path.relative(process.cwd(), target)}`);
console.log(
  `  postcode ${count((c) => c.fields.postcode)} · house number ${count((c) => c.fields.houseNumber)} · UPRN ${count((c) => c.fields.uprn)} · own web address ${count((c) => c.fields.url)} · need a browser ${count((c) => c.needsBrowser)}`,
);
