/**
 * Rebuilds server/src/modules/home/council/lad.json: which council (the helper's id) serves each local-authority
 * district, keyed by the district's GSS code (e.g. "E07000128"). It is what lets Homewick name the council from a
 * postcode: postcodes.io says which district a postcode is in, this file says which council that is.
 *
 * Source: the `LAD24CD` field of the uk-bin-collection package's `tests/input.json` (MIT, © Robert Bradley). Only that
 * one field and the council ids are read; the example addresses in the file are never touched. The package is never run.
 *
 *   npx tsx server/scripts/build-council-lad.ts <path to uk_bin_collection/tests/input.json> [version]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.resolve(here, '../src/modules/home/council/lad.json');
const [inputPath, versionArg] = process.argv.slice(2);
if (!inputPath) {
  console.error('usage: npx tsx server/scripts/build-council-lad.ts <path to input.json> [version]');
  process.exit(2);
}
const doc = JSON.parse(fs.readFileSync(inputPath, 'utf8')) as Record<string, Record<string, unknown>>;
const GSS = /^[EWSN]\d{8}$/;
const byCode: Record<string, string[]> = {};
const without: string[] = [];
for (const id of Object.keys(doc).sort()) {
  const code = doc[id]?.LAD24CD;
  if (typeof code === 'string' && GSS.test(code.trim())) (byCode[code.trim()] ??= []).push(id);
  else without.push(id);
}
const sorted = Object.fromEntries(Object.keys(byCode).sort().map((c) => [c, byCode[c]]));
const shared = Object.entries(sorted).filter(([, ids]) => ids.length > 1);
const out = {
  source: 'uk-bin-collection (MIT, © Robert Bradley) — uk_bin_collection/tests/input.json, field LAD24CD',
  version: versionArg ?? 'unknown',
  generatedBy: 'server/scripts/build-council-lad.ts',
  councilCount: Object.keys(doc).length,
  withCode: Object.keys(doc).length - without.length,
  withoutCode: without,
  byCode: sorted,
};
fs.writeFileSync(target, `${JSON.stringify(out, null, 1)}\n`);
console.log(`${out.withCode} of ${out.councilCount} councils have a code (${Object.keys(sorted).length} distinct codes); without: ${without.join(', ')}`);
console.log(`codes shared by more than one council: ${shared.map(([c, ids]) => `${c}=${ids.join('+')}`).join('; ')}`);
