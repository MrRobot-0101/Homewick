/**
 * A manual, low-frequency check that ONE council's lookup still works, using a property whose owner has agreed to it.
 *
 *   HOMEWICK_SMOKE_OK=1 npx tsx server/scripts/council-smoke-check.ts \
 *       --council WyreCouncil --properties ~/council-smoke-properties.json --confirm-permitted
 *
 * This is NOT part of the tests and nothing runs it automatically (not CI, not the nightly job). Homewick's tests
 * use a stand-in helper and never contact a council; this is the one place a real request is made, so it is
 * deliberately awkward to run by accident:
 *
 *  - it needs HOMEWICK_SMOKE_OK=1 and --confirm-permitted, and refuses to run when CI is set;
 *  - it checks one council per run (never a list, never "all");
 *  - the property comes from a local file you keep OUTSIDE the repository, listing only approved test
 *    properties, one per council: { "WyreCouncil": { "uprn": "…" }, "BlackpoolCouncil": { "postcode": "…", "uprn": "…" } }.
 *    Real people's addresses, postcodes and UPRNs must never be written into the repository, an issue or a log;
 *  - it refuses to ask the same council again within seven days unless --force (the date is kept in
 *    ~/.homewick-council-smoke.json, which holds council ids and dates only);
 *  - the details go through the same per-council rules the app uses (packages/shared/src/council.ts), so a value the
 *    app would refuse is refused here too;
 *  - it prints the council, whether it worked, how many collections and bin types came back, and the first date.
 *    It never prints the property, the postcode or anything the council sent beyond bin names and dates;
 *  - the helper is shut away as the server does it (the data folder, backups, .env files and the properties file are
 *    hidden from it), it says how well that worked, and COUNCIL_BINS_REQUIRE_ISOLATION=1 applies here too.
 *
 * What a pass shows: the helper still understood that council's website for that property today. It does not
 * show the dates are right. Compare the first date with the council's own page, by eye, and only then record the
 * council as checked (set `liveVerifiedOn` in packages/shared/src/council.ts with a note of who looked and when).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { capabilityFor, validateCouncilInput, type CouncilInputValues } from '@homewick/shared';
import { backupDirFor } from '../src/core/backup.js';
import { loadConfig } from '../src/core/config.js';
import { createHelper } from '../src/modules/home/council/helper.js';
import { snapshotCouncils } from '../src/modules/home/council/list.js';
import { LookupFailure, failureMessage, normaliseCollections } from '../src/modules/home/council/types.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const COOLDOWN_DAYS = 7;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);
const stop = (message: string): never => {
  console.error(message);
  process.exit(2);
};

if (process.env.CI) stop('Refusing to run in CI: this contacts a real council website.');
if (process.env.HOMEWICK_SMOKE_OK !== '1' || !flag('confirm-permitted')) {
  stop('Set HOMEWICK_SMOKE_OK=1 and pass --confirm-permitted, to say you are allowed to ask this council about this property. See the notes at the top of this file.');
}
const councilId = arg('council');
const propertiesFile = arg('properties');
if (!councilId || !propertiesFile) stop('usage: --council <id> --properties <file outside the repository> --confirm-permitted [--python <path>] [--webdriver <url>] [--force]');

const entry = snapshotCouncils().find((c) => c.id === councilId);
if (!entry) stop(`${councilId} is not in the bundled list`);
const resolvedFile = path.resolve(propertiesFile as string);
const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
if (resolvedFile.startsWith(repoRoot + path.sep)) stop('Keep the properties file outside the repository.');

const approved = JSON.parse(fs.readFileSync(resolvedFile, 'utf8')) as Record<string, CouncilInputValues>;
const values = approved[councilId as string];
if (!values) stop(`${councilId} has no approved test property in that file`);

const statePath = path.join(os.homedir(), '.homewick-council-smoke.json');
const state: Record<string, string> = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {};
const last = state[councilId as string] ? Date.parse(state[councilId as string]) : 0;
if (!flag('force') && Date.now() - last < COOLDOWN_DAYS * DAY_MS) stop(`${councilId} was checked on ${state[councilId as string].slice(0, 10)}; wait ${COOLDOWN_DAYS} days between checks (or --force).`);

const cap = capabilityFor(entry!);
const host = entry!.urlTemplate ? new URL(entry!.urlTemplate).hostname : null;
const checked = validateCouncilInput(cap, values, { urlHost: host });
if (!checked.ok) stop(`The approved property does not fit this council's rules: ${checked.message.split(':')[0]} box.`);
const details = { ...(checked as Extract<typeof checked, { ok: true }>).values, addressLabel: '' };

const config = loadConfig();
const helper = createHelper(
  {
    python: arg('python') ?? config.councilBinsPython,
    webdriver: arg('webdriver') ?? config.councilBinsWebdriver,
    timeoutMs: 120_000,
    requireIsolation: config.councilBinsRequireIsolation,
    hide: [config.dataDir, backupDirFor(config.dataDir), path.join(repoRoot, '.env'), path.join(repoRoot, 'server', '.env'), resolvedFile],
  },
  (message, detail) => console.log(detail ? `${message}: ${detail}` : message),
);
const today = new Date().toISOString().slice(0, 10);
try {
  const probe = await helper.probe();
  if (!probe.available) stop('The council helper is not installed here, or may not be used (see any line above, and docs/INTEGRATIONS.md).');
  const rows = normaliseCollections(await helper.run(entry!, details, 'Europe/London'), today);
  state[councilId as string] = new Date().toISOString();
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  console.log(`${councilId}: the helper read ${rows.length} upcoming collection(s) of ${new Set(rows.map((r) => r.type)).size} bin type(s); first date ${rows[0]?.date ?? 'none'}.`);
  console.log('Now compare that date with the council\'s own page by eye. This check does not prove the dates are right.');
  process.exitCode = rows.length > 0 ? 0 : 1;
} catch (err) {
  state[councilId as string] = new Date().toISOString();
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  const reason = err instanceof LookupFailure ? err.reason : 'changed';
  console.log(`${councilId}: FAILED (${reason}). ${failureMessage(reason, entry!.name)}`);
  process.exitCode = 1;
} finally {
  helper.close();
}
