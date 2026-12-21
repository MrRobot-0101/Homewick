/**
 * Writes docs/reports/council-coverage.md and council-coverage.json: one row for every council in the bundled
 * list (and, with --installed, how an installed helper's own list differs).
 *
 *   npx tsx server/scripts/council-coverage.ts [--installed path/to/uk_bin_collection/tests/input.json]
 *
 * It contains no addresses: the invented values below are used only to try Homewick's own input handling, and
 * only the outcome is written. It makes NO network requests and starts no helper.
 *
 * Read the "Fixture" and "Live" columns honestly. A fixture result means Homewick's rules accept the details a
 * council's helper consumes and refuse the combinations listed; it says nothing about the council's website.
 * "Live" is "Not done" unless someone has compared a real result with the council's own page (one consenting property).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { capabilityFor, compareCouncilLists, supportLabel, validateCouncilInput, type CouncilCapability, type CouncilFieldSpec, type CouncilInputValues } from '@homewick/shared';
import { buildHelperArgs } from '../src/modules/home/council/helper.js';
import { builtinResolvers } from '../src/modules/home/council/resolver.js';
import { councilsFromInputJson, snapshotCouncils, snapshotVersion, type CouncilEntry } from '../src/modules/home/council/list.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, '../../docs/reports');

/** Invented values that satisfy each rule. They identify no property. */
const GOOD: Record<CouncilFieldSpec['rule'], string> = {
  postcode: 'AA1 1AA',
  house: '12A',
  uprn: '100000000001',
  usrn: '10000001',
  ref9: '100000001',
  premise_id: '10000',
  pid: '100000000001',
  loose_id: '100000000001',
  url: '',
};
/** Values a strict rule must refuse. */
const BAD: Partial<Record<CouncilFieldSpec['rule'], string[]>> = {
  uprn: ['AA1 1AA', '1000000000012', '12 Acorn Road'],
  usrn: ['123456789', 'AA1 1AA'],
  ref9: ['100000000001', '10000000'],
  premise_id: ['AA1 1AA', '12345678901'],
  pid: ['AA1 1AA', '1000000000012'],
  postcode: ['not a postcode'],
};

/** What address list, if any, feeds the picker for this council. */
function addressListOf(id: string, searchable: boolean): string {
  const r = builtinResolvers.find((x) => x.councils?.includes(id));
  if (r?.liveCheckedOn) return `on: the council's own list (${r.id}), live-checked ${r.liveCheckedOn}`;
  if (r) return `built from the helper's source, switched off until it is tried on the council's site (${r.id})`;
  return searchable ? 'none available yet' : 'not applicable or not possible (see paths)';
}

interface Row {
  id: string;
  name: string;
  review: 'reviewed' | 'not individually reviewed';
  reviewedOn: string | null;
  support: string;
  identifier: string;
  paths: string[];
  needsBrowser: boolean;
  needsUrl: boolean;
  addressList: string;
  fixture: string;
  invalidChecked: number;
  ambiguity: string;
  live: string;
}

function valuesFor(cap: CouncilCapability, keys: string[], urlTemplate: string | null): CouncilInputValues {
  const v: CouncilInputValues = {};
  for (const k of keys) {
    const f = cap.fields.find((x) => x.key === k)!;
    v[f.slot] = f.rule === 'url' ? (urlTemplate ?? '').replace(/X{4,}/g, '123456') : GOOD[f.rule];
  }
  return v;
}

function row(e: CouncilEntry): Row {
  const cap = capabilityFor(e);
  const host = e.urlTemplate ? new URL(e.urlTemplate).hostname : null;
  let accepted = 0;
  let refused = 0;
  const problems: string[] = [];

  for (const p of cap.paths) {
    // The details a council consumes: accepted, and turned into helper arguments.
    const ok = validateCouncilInput(cap, valuesFor(cap, p.keys, e.urlTemplate), { urlHost: host });
    if (!ok.ok) problems.push(`path ${p.id} refused its own valid details`);
    else {
      try {
        buildHelperArgs(e, { ...ok.values, addressLabel: '' }, 'http://selenium:4444');
        accepted++;
      } catch {
        problems.push(`path ${p.id}: no helper arguments`);
      }
    }
    // Each box left out, in turn: refused.
    for (const k of p.keys) {
      const remaining = p.keys.filter((x) => x !== k);
      const without = valuesFor(cap, remaining, e.urlTemplate);
      // Another path might still be complete; only a form with no complete path must be refused.
      const stillComplete = cap.paths.some((q) => q.keys.every((x) => remaining.includes(x)));
      const res = validateCouncilInput(cap, without, { urlHost: host });
      if (!stillComplete) {
        if (res.ok) problems.push(`path ${p.id} accepted without ${k}`);
        else refused++;
      }
    }
  }
  for (const f of cap.fields) {
    for (const bad of BAD[f.rule] ?? []) {
      if (cap.review.level === 'baseline' && f.rule !== 'postcode') continue; // the old, forgiving rule for unreviewed councils
      const path = cap.paths.find((p) => p.keys.includes(f.key))!;
      const res = validateCouncilInput(cap, { ...valuesFor(cap, path.keys, e.urlTemplate), [f.slot]: bad }, { urlHost: host });
      if (res.ok) problems.push(`${f.key} accepted ${JSON.stringify(bad.length > 4 ? 'a bad value' : bad)}`);
      else refused++;
    }
  }

  const reviewed = cap.review.level === 'reviewed';
  const housePath = cap.paths.some((p) => p.keys.includes('houseNumber') && !cap.fields.find((f) => f.key === 'houseNumber' && f.kind === 'usrn'));
  const idKind: Record<string, string> = { uprn: 'UPRN', usrn: 'USRN', local_reference: 'local 9-digit reference', premise_id: 'PremiseID', pid: 'PID', house: 'house name or number', url: 'web address', postcode: 'postcode' };
  return {
    id: e.id,
    name: e.name,
    review: reviewed ? 'reviewed' : 'not individually reviewed',
    reviewedOn: cap.review.reviewedOn,
    support: supportLabel(cap.support),
    identifier: reviewed ? idKind[cap.identifier] : `${idKind[cap.identifier]} (as the list says; not checked)`,
    paths: cap.paths.map((p) => `${p.label}: ${p.keys.map((k) => cap.fields.find((f) => f.key === k)!.label).join(' + ')}`),
    needsBrowser: cap.browser === 'required',
    needsUrl: e.fields.url,
    addressList: addressListOf(e.id, !!cap.search),
    fixture:
      problems.length > 0
        ? `FAILED: ${problems.join('; ')}`
        : reviewed
          ? `reviewed rules: ${accepted} valid path(s) accepted, ${refused} invalid combination(s) refused (and per-council regression tests in council.test.ts)`
          : `input handling only: ${accepted} path(s) accepted, ${refused} invalid combination(s) refused. Nothing about the council's behaviour was tested`,
    invalidChecked: refused,
    ambiguity: housePath
      ? 'A house name or number can match more than one property (flats, a number shared by two streets). Homewick cannot see which one the helper picked: compare the dates it finds with the council\'s own calendar.'
      : e.fields.url
        ? 'None: the household supplies the page address.'
        : 'None possible from Homewick\'s side: an identifier is typed, never matched.',
    live: cap.review.liveVerifiedOn
      ? `Done ${cap.review.liveVerifiedOn}: one consenting property, every date the same as the council's own page.`
      : reviewed
        ? 'Not done. Needs a consenting test property and a person to compare the dates with the council\'s site.'
        : 'Not done.',
  };
}

const bundled = snapshotCouncils();
const rows = bundled.map(row);
const reviewedCount = rows.filter((r) => r.review === 'reviewed').length;
const failed = rows.filter((r) => r.fixture.startsWith('FAILED'));

const arg = process.argv.indexOf('--installed');
let driftSection = '';
let driftJson: unknown = null;
if (arg > 0 && process.argv[arg + 1]) {
  const installed = councilsFromInputJson(JSON.parse(fs.readFileSync(process.argv[arg + 1], 'utf8')));
  const drift = compareCouncilLists(bundled, installed, snapshotVersion(), null);
  driftJson = drift ?? { agrees: true, installedCouncils: installed.length };
  driftSection = drift
    ? `\n## Installed helper against the bundled list\n\n- Added in the installed list: ${drift.added.join(', ') || 'none'}\n- Missing from the installed list: ${drift.removed.join(', ') || 'none'}\n- Asking for different details: ${drift.changed.join(', ') || 'none'}\n- Reviewed councils affected: ${drift.reviewedAffected.join(', ') || 'none'}\n`
    : `\n## Installed helper against the bundled list\n\nThe list given (${installed.length} councils) agrees with the bundled one in every council's boxes and browser need.\n`;
}

const liveCount = bundled.filter((e) => capabilityFor(e).review.liveVerifiedOn !== null).length;
const md: string[] = [];
md.push('# Council bin days: coverage report', '');
md.push(`Generated by \`server/scripts/council-coverage.ts\` from the bundled list (helper ${snapshotVersion()}, ${bundled.length} councils). It contains no addresses and was made without any network request.`, '');
md.push('**How to read it.** "Fixture" means Homewick\'s own rules accept what a council\'s helper consumes and refuse the invalid combinations listed. It does not mean the council\'s website works. "Live" says whether anyone has compared a real result with the council\'s own page, which needs a consenting test property; where it says "Done" that was one property on one day. A council is never called supported here.', '');
md.push('## Summary', '');
md.push('| | Councils |', '|---|---|');
md.push(`| In the bundled list | ${rows.length} |`);
md.push(`| Reviewed by hand against the helper's code (0.173.9) | ${reviewedCount} |`);
md.push(`| Not individually reviewed (derived from the list) | ${rows.length - reviewedCount} |`);
md.push(`| Need the browser helper | ${rows.filter((r) => r.needsBrowser).length} |`);
md.push(`| Need the household to paste their own page address | ${rows.filter((r) => r.needsUrl).length} |`);
md.push(`| With a council address list switched on (the picker is offered) | ${rows.filter((r) => r.addressList.startsWith('on:')).length} |`);
md.push(`| With a council address list built but switched off | ${rows.filter((r) => r.addressList.startsWith('built')).length} |`);
md.push(`| Checked against the council's own website (one test property) | ${liveCount} |`);
md.push(`| Fixture checks that failed | ${failed.length} |`, '');
md.push('The browser and web-address groups overlap with the others (a council can be in several). Of the 351, 227 list a field called `uprn`, but only some of those are true UPRNs; for the unreviewed ones the list is the only evidence.', '');
md.push('## What a household with no address list does', '');
md.push('Every council can be set up by typing the identifier it consumes (each box says where to find it) or, always, by adding the bins by hand. An address button appears only where the council\'s own address list has been tried on the council\'s site (see the table below and `council-address-lists.md`). Ambiguous matches cannot be detected by Homewick for house-number councils; the check screen asks the household to compare the dates found with their council\'s own calendar before saving.', '');
md.push('## Reviewed councils', '');
md.push('| Council | Identifier | Input paths | Browser | Fixture | Live |', '|---|---|---|---|---|---|');
for (const r of rows.filter((x) => x.review === 'reviewed')) md.push(`| ${r.name} (\`${r.id}\`) | ${r.identifier} | ${r.paths.join('<br>')} | ${r.needsBrowser ? 'yes' : 'no'} | ${r.fixture} | ${r.live} |`);
md.push('', 'Reviewed on 2026-12-20 against `uk-bin-collection` 0.173.9. What each adapter reads is recorded in `packages/shared/src/council.ts`.', '');
md.push('## All councils', '');
md.push('| Council | Review | Identifier | Input paths | Browser | Page address | Fixture | Live |', '|---|---|---|---|---|---|---|---|');
for (const r of rows) md.push(`| ${r.name} (\`${r.id}\`) | ${r.review} | ${r.identifier} | ${r.paths.join('<br>')} | ${r.needsBrowser ? 'yes' : ''} | ${r.needsUrl ? 'yes' : ''} | ${r.fixture.startsWith('FAILED') ? r.fixture : r.review === 'reviewed' ? 'reviewed rules' : 'input handling only'} | not done |`);
md.push(driftSection);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'council-coverage.md'), md.join('\n') + '\n');
fs.writeFileSync(
  path.join(outDir, 'council-coverage.json'),
  JSON.stringify({ helperRelease: snapshotVersion(), total: rows.length, reviewed: reviewedCount, liveVerified: liveCount, addressLists: rows.filter((r) => r.addressList.startsWith('on:')).length, drift: driftJson, councils: rows }, null, 2) + '\n',
);
console.log(`wrote ${rows.length} councils (${reviewedCount} reviewed) to ${outDir}${failed.length ? `; ${failed.length} FAILED fixture checks` : ''}`);
process.exit(failed.length ? 1 : 0);
