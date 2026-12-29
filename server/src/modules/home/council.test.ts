/**
 * Bin days from the council.
 *
 * Nothing here talks to a council or runs the real helper. The helper path is
 * driven through a stand-in executable written to a temporary folder (a small
 * Node script that plays the part of `python`): it records the arguments,
 * environment and working directory it was started with, and prints / exits /
 * hangs as its scenario file says.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AppNotification,
  Bin,
  BinCollection,
  BinOverride,
  CouncilAddress,
  CouncilBinsStatus,
  CouncilCheckResult,
  CouncilDisconnectResult,
  CouncilInfo,
  UpcomingReminder,
} from '@homewick/shared';
import { cookieFrom, createTestApp, TEST_PIN, type TestApp } from '../../test/helpers.js';
import { providerConfig } from '../../core/config.js';
import { builtinResolvers, type AddressResolver } from './council/resolver.js';
import { gatedResolvers } from './council/resolvers/lists.js';
import type { CouncilListItem, CouncilStatusPlus, HouseholdSettings, WeatherForecast } from '@homewick/shared';
import { councilState } from './council/index.js';
import { HELPER_MODULE, LAUNCHER, buildHelperArgs, classifyHelperFailure, parseHelperOutput } from './council/helper.js';
import { getRuntime } from '../notifications/service.js';
import { councilsFromInputJson, snapshotCouncils, tidyNote } from './council/list.js';
import { binKind, lookFor, suggestBins } from './council/match.js';
import { LookupFailure, normaliseCollections, normaliseDate, normalisePostcode, safeErrorSummary } from './council/types.js';

/** A server whose operator holds an Open-Meteo commercial subscription, so the forecast can come from a stubbed provider. */
const OPEN_METEO_LICENSED = { HOMEWICK_PROVIDER_APPROVALS: 'open-meteo-forecast=OM-TEST,open-meteo-geocoding=OM-TEST', HOMEWICK_OPEN_METEO_API_KEY: 'om-test-key' };

/* ──────────────────────────────── The stand-in ─────────────────────────────── */

interface Scenario {
  /** Answer to the "is the package there?" probe. */
  installed?: boolean;
  /** The folder the probe reports the package in ('' = unknown → the snapshot list is used). */
  packageDir?: string;
  /** What a lookup does; `byCouncil` wins over `run`. */
  run?: Behaviour;
  byCouncil?: Record<string, Behaviour>;
}
interface Behaviour {
  stdout?: string;
  stderr?: string;
  exit?: number;
  /** Never finish (and start a child of its own, to prove the whole tree is stopped). */
  hang?: boolean;
  delayMs?: number;
}
interface Call {
  args: string[];
  /** What Python was given before the program itself: the launcher and its options (Linux). */
  launch: string[] | null;
  env: Record<string, string>;
  cwd: string;
}

const STAND_IN = `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const dir = __dirname;
// On Linux the real Python is first given Homewick's launcher, which then starts the program after "--". This
// stand-in plays both parts: it answers as the launcher would (council-isolation.test.ts runs the real one).
let args = process.argv.slice(2);
const launch = args[0] === '-I' ? args.slice(0, args.indexOf('--')) : null;
if (launch) {
  args = args.slice(launch.length + 2);
  try { fs.writeSync(3, 'isolated (stand-in)\\n'); } catch {}
}
const scenario = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'));
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ args, launch, env: process.env, cwd: process.cwd() }) + '\\n');
if (args[0] === '-c') {
  if (scenario.installed === false) process.exit(1);
  process.stdout.write((scenario.packageDir || '') + '\\n');
  process.exit(0);
}
const b = (scenario.byCouncil && scenario.byCouncil[args[2]]) || scenario.run || {};
if (b.hang) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
  fs.writeFileSync(path.join(dir, 'pids.json'), JSON.stringify([process.pid, child.pid]));
  setInterval(() => {}, 1000);
} else {
  setTimeout(() => {
    if (b.stderr) process.stderr.write(b.stderr);
    if (b.stdout !== undefined) process.stdout.write(b.stdout);
    process.exitCode = b.exit === undefined ? 0 : b.exit;
  }, b.delayMs || 0);
}
`;

let standInDir = '';
function makeStandIn(scenario: Scenario = {}): string {
  standInDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-standin-'));
  const file = path.join(standInDir, 'python');
  fs.writeFileSync(file, STAND_IN, { mode: 0o755 });
  setScenario(scenario);
  return file;
}
function setScenario(scenario: Scenario) {
  fs.writeFileSync(path.join(standInDir, 'scenario.json'), JSON.stringify(scenario));
}
function calls(): Call[] {
  const file = path.join(standInDir, 'calls.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Call);
}
/** Lookups only (not the "is it installed?" probes). */
const lookups = () => calls().filter((c) => c.args[0] === '-m');

/** What the real helper prints: `json.dumps({"bins": [...]}, indent=4)`, dates as DD/MM/YYYY. */
const helperJson = (bins: [type: string, date: string][]) => JSON.stringify({ bins: bins.map(([type, collectionDate]) => ({ type, collectionDate })) }, null, 4) + '\n';

/** Sunday 6 December 2026: recycling and general waste alternate on Thursdays, garden waste on a Monday. */
const USUAL = helperJson([
  ['Recycling', '10/12/2026'],
  ['General Waste', '17/12/2026'],
  ['Recycling', '24/12/2026'],
  ['General Waste', '31/12/2026'],
  ['Garden Waste', '14/12/2026'],
]);

const TRACEBACK = (last: string) => `Traceback (most recent call last):\n  File "collect_data.py", line 139, in <module>\n    run()\n${last}\n`;

/* ────────────────────────────────── Harness ────────────────────────────────── */

/** Sunday 6 December 2026, 14:20 in Bristol (GMT). */
const NOW = '2026-12-06T14:20:00.000Z';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let t: TestApp;
const ENV_KEYS = ['COUNCIL_BINS_PYTHON', 'COUNCIL_BINS_WEBDRIVER', 'COUNCIL_BINS_TIMEOUT_MS', 'ANTHROPIC_API_KEY', 'TICKETMASTER_API_KEY'] as const;
const savedEnv: Record<string, string | undefined> = {};

interface SetUp {
  now?: string;
  /** The stand-in's scenario; `null` = no helper on this server at all. */
  helper?: Scenario | null;
  webdriver?: string;
  timeoutMs?: number;
  edition?: 'free' | 'plus';
  /** Open-Meteo is licensed on this server (so the weather route can really answer from a stubbed provider). */
  weather?: boolean;
}

async function setUp(opts: SetUp = {}) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(opts.now ?? NOW));
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  // Things the helper must never be handed.
  process.env.ANTHROPIC_API_KEY = 'sk-ant-secret-for-the-test';
  process.env.TICKETMASTER_API_KEY = 'tm-secret-for-the-test';
  process.env.COUNCIL_BINS_PYTHON = opts.helper === null ? path.join(os.tmpdir(), 'hearth-no-such-python') : makeStandIn(opts.helper ?? { run: { stdout: USUAL } });
  if (opts.webdriver) process.env.COUNCIL_BINS_WEBDRIVER = opts.webdriver;
  else delete process.env.COUNCIL_BINS_WEBDRIVER;
  if (opts.timeoutMs) process.env.COUNCIL_BINS_TIMEOUT_MS = String(opts.timeoutMs);
  else delete process.env.COUNCIL_BINS_TIMEOUT_MS;
  t = await createTestApp({ edition: opts.edition, ...(opts.weather ? { config: { providers: providerConfig(OPEN_METEO_LICENSED, false) } } : {}) });
  councilState(t.app).random = () => 0.5; // nightly fetch at 03:30, retries 6 h 07 min 30 s later
}

afterEach(async () => {
  await t?.close();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  if (standInDir) fs.rmSync(standInDir, { recursive: true, force: true });
  standInDir = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const advance = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));
const at = (isoTime: string) => vi.setSystemTime(new Date(isoTime));

async function as(cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: res.statusCode, body: res.json() };
}
async function displayCookie(): Promise<string> {
  return (await t.pairDisplay('Hall')).cookie;
}

const status = async () => (await t.api<CouncilStatusPlus>('GET', '/api/bins/council')).body;
const allBins = async () => (await t.api<Bin[]>('GET', '/api/bins')).body;
const upcoming = async (days = 30) => (await t.api<BinCollection[]>('GET', `/api/bins/upcoming?days=${days}`)).body;
const summary = (list: BinCollection[]) =>
  list.map((c) => `${c.date} ${c.bins.map((b) => b.name).join('+')}${c.moved ? ' (moved)' : ''}${c.estimated ? ' (estimated)' : ''}`);
const check = (body: Record<string, unknown>) => t.api<CouncilCheckResult>('POST', '/api/bins/council/check', body);
/** The same, for requests expected to be refused (the body is then an ApiError). */
const checkRaw = (body: Record<string, unknown>) => t.api<any>('POST', '/api/bins/council/check', body);
const save = (body: Record<string, unknown>) => t.api<CouncilStatusPlus>('PUT', '/api/bins/council', body);
const tick = () => councilState(t.app).tick();

/** A UPRN-only council from the list, and one that takes a postcode and house number. */
const ABERDEEN = { councilId: 'AberdeenCityCouncil', uprn: '9051150000' };
const BURY = { councilId: 'BuryCouncil', postcode: 'bl9 0sw', houseNumber: '3' };

/* ─────────────────────────────── The council list ───────────────────────────── */

describe('council bins: the list of councils', () => {
  it('lists every council with the boxes it needs, in name order', async () => {
    await setUp({ webdriver: 'http://selenium:4444' });
    const res = await t.api<CouncilInfo[]>('GET', '/api/bins/council/councils');
    expect(res.status).toBe(200);
    const list = res.body;
    expect(list.length).toBe(351);
    expect(new Set(list.map((c) => c.id)).size).toBe(351);
    expect(list.every((c) => /^[A-Za-z0-9_]+$/.test(c.id) && c.name.length > 0)).toBe(true);

    // No council is built in: every one comes through the optional helper.
    expect(list.filter((c) => c.provider === 'builtin')).toEqual([]);
    const rest = list.map((c) => c.name);
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b, 'en-GB')));

    const by = new Map(list.map((c) => [c.id, c]));
    expect(by.get('AberdeenCityCouncil')).toMatchObject({ name: 'Aberdeen City', provider: 'helper', fields: { postcode: false, houseNumber: false, uprn: true, url: false }, needsBrowser: false });
    expect(by.get('BuryCouncil')!.fields).toEqual({ postcode: true, houseNumber: true, uprn: false, url: false });
    expect(by.get('ArunCouncil')).toMatchObject({ needsBrowser: true, fields: { postcode: true, houseNumber: true } });
    expect(by.get('BromleyBoroughCouncil')).toMatchObject({ fields: { postcode: false, houseNumber: false, uprn: false, url: true }, urlTemplate: 'https://recyclingservices.bromley.gov.uk/waste/XXXXXXX' });
    expect(by.get('GooglePublicCalendarCouncil')!.aliases).toContain('Trafford');
    expect(list.filter((c) => c.needsBrowser).length).toBe(78);
    // The notes keep their links but lose the command-line wording.
    expect(by.get('AberdeenCityCouncil')!.note).toBe('You will need to use [FindMyAddress](https://www.findmyaddress.co.uk/search) to find the UPRN.');
    expect(list.some((c) => /parameter|double quotes|Selenium web ?driver|\bPass the\b/.test(c.note))).toBe(false);

    // Children and displays may read it; nobody without a session.
    const child = await t.addMember({ name: 'Robin', role: 'child' });
    expect((await as(child.cookie, 'GET', '/api/bins/council/councils')).body).toHaveLength(351);
    expect((await as(await displayCookie(), 'GET', '/api/bins/council/councils')).status).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/bins/council/councils' })).statusCode).toBe(401);
  });

  it('lists only the councils that can be looked up from here', async () => {
    await setUp();
    const list = (await t.api<CouncilInfo[]>('GET', '/api/bins/council/councils')).body;
    // 78 of the 351 need a browser, which this server has not got.
    expect(list).toHaveLength(273);
    expect(list.some((c) => c.needsBrowser)).toBe(false);
  });

  it('keeps nothing of the example households from the helper’s own list', () => {
    const doc = {
      PlainCouncil: { wiki_name: 'Plain', url: 'https://plain.example.gov.uk', uprn: '100012345678', skip_get_url: true, wiki_note: 'Pass the UPRN in the uprn parameter, wrapped in double quotes. This parser requires a Selenium webdriver.' },
      SlotCouncil: { wiki_name: 'Slot', url: 'https://slot.example.gov.uk/my-house?uprn=100012345678&postcode=GL10+3BH', uprn: '100012345678', postcode: 'GL10 3BH' },
      TemplateCouncil: {
        wiki_name: 'Template',
        url: 'https://t.example.gov.uk/waste/6087017',
        wiki_command_url_override: 'https://t.example.gov.uk/waste/XXXXXXX',
        web_driver: 'http://selenium:4444',
        wiki_note: 'Follow the instructions [here](https://t.example.gov.uk/waste) then copy the URL and replace the URL in the command.',
      },
      OwnPageCouncil: { wiki_name: 'Own page', url: 'https://o.example.gov.uk/details?uprn=422000033556' },
      LeftoverCouncil: { wiki_name: 'Leftover', url: 'https://l.example.gov.uk/calendar/100031021318/2023-10-17', uprn: '100031021317', skip_get_url: true },
      HouseCouncil: { wiki_name: 'House', url: 'https://h.example.gov.uk/', postcode: 'AB1 2CD', house_number: '12 High Street', paon: '12' },
      'bad-id; rm -rf': { wiki_name: 'Bad', url: 'https://bad.example' },
      NoUrlCouncil: { wiki_name: 'No address', url: 'ftp://nope' },
    };
    const list = councilsFromInputJson(doc);
    expect(list.map((c) => c.id)).toEqual(['HouseCouncil', 'LeftoverCouncil', 'OwnPageCouncil', 'PlainCouncil', 'SlotCouncil', 'TemplateCouncil']);
    const by = new Map(list.map((c) => [c.id, c]));
    expect(by.get('PlainCouncil')).toEqual({
      id: 'PlainCouncil',
      name: 'Plain',
      aliases: [],
      fields: { postcode: false, houseNumber: false, uprn: true, url: false },
      url: 'https://plain.example.gov.uk',
      urlTemplate: null,
      skipGetUrl: true,
      needsBrowser: false,
      note: 'Enter the UPRN in the UPRN box.',
    });
    expect(by.get('SlotCouncil')!.url).toBe('https://slot.example.gov.uk/my-house?uprn={uprn}&postcode={postcode+}');
    expect(by.get('TemplateCouncil')).toMatchObject({ fields: { url: true }, url: '', urlTemplate: 'https://t.example.gov.uk/waste/XXXXXXX', needsBrowser: true });
    expect(by.get('TemplateCouncil')!.note).toBe('Follow the instructions [here](https://t.example.gov.uk/waste) then copy the web address and paste that web address here.');
    expect(by.get('OwnPageCouncil')).toMatchObject({ fields: { url: true }, url: '', urlTemplate: 'https://o.example.gov.uk/details?uprn=XXXXXXXX' });
    expect(by.get('LeftoverCouncil')!.url).toBe('https://l.example.gov.uk/calendar/{uprn}/2023-10-17');
    expect(by.get('HouseCouncil')!.fields).toEqual({ postcode: true, houseNumber: true, uprn: false, url: false });
    const everything = JSON.stringify(list);
    for (const example of ['100012345678', 'GL10', '6087017', '422000033556', '100031021318', 'AB1 2CD', '12 High Street']) expect(everything).not.toContain(example);

    // The committed snapshot went through the same function.
    const snapshot = snapshotCouncils();
    expect(snapshot.length).toBe(351);
    expect(snapshot.some((c) => /(?<![A-Za-z0-9])\d{8,}(?![A-Za-z0-9])/.test(`${c.url} ${c.urlTemplate ?? ''}`))).toBe(false);
    expect(tidyNote('Use house number and postcode. Requires Selenium.')).toBe('Use house number and postcode.');
  });

  it('uses the installed helper’s own list when it can be found on disk, and the snapshot otherwise', async () => {
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-site-packages-'));
    try {
      const pkg = path.join(site, 'uk_bin_collection');
      fs.mkdirSync(path.join(pkg, 'tests'), { recursive: true });
      fs.mkdirSync(path.join(site, 'uk_bin_collection-9.9.9.dist-info'));
      const doc: Record<string, unknown> = { BrandNewCouncil: { wiki_name: 'Brand New', url: 'https://new.example.gov.uk', uprn: '1', skip_get_url: true } };
      for (let i = 0; i < 24; i++) doc[`Filler${i}Council`] = { wiki_name: `Filler ${i}`, url: 'https://filler.example.gov.uk', postcode: 'AA1 1AA' };
      fs.writeFileSync(path.join(pkg, 'tests', 'input.json'), JSON.stringify(doc));

      await setUp({ helper: { packageDir: pkg, run: { stdout: USUAL } } });
      const list = (await t.api<CouncilInfo[]>('GET', '/api/bins/council/councils')).body;
      expect(list.map((c) => c.id)[0]).toBe('BrandNewCouncil');
      expect(list).toHaveLength(25);
      expect((await status()).helper).toEqual({ available: true, version: '9.9.9', browser: false, councils: 25 });
      // A council only the newer helper knows can be looked up; one it has dropped cannot.
      expect((await check({ councilId: 'BrandNewCouncil', uprn: '42' })).body.ok).toBe(true);
      expect(lookups()[0].args.slice(0, 4)).toEqual(['-m', HELPER_MODULE, 'BrandNewCouncil', 'https://new.example.gov.uk']);
      expect((await check(ABERDEEN)).status).toBe(400);

      // A list that will not parse falls back to the snapshot.
      fs.writeFileSync(path.join(pkg, 'tests', 'input.json'), '{ not json');
      advance(DAY);
      expect((await t.api<CouncilInfo[]>('GET', '/api/bins/council/councils')).body).toHaveLength(273);
    } finally {
      fs.rmSync(site, { recursive: true, force: true });
    }
  });
});

/* ───────────────────────────────── The helper ──────────────────────────────── */

describe('council bins: running the helper', () => {
  it('builds the command as plain arguments, never a shell line', async () => {
    await setUp({ webdriver: 'http://selenium:4444' });
    const marker = path.join(standInDir, 'marker');
    const oddNumber = `-x; rm -rf / $(touch ${marker}) \`id\` && ls | "q" 'q'`;
    expect(oddNumber.length).toBeLessThan(100);

    expect((await check({ councilId: 'BuryCouncil', postcode: 'bl90sw', houseNumber: oddNumber })).body.ok).toBe(true);
    advance(5_000);
    expect((await check({ councilId: 'AberdeenCityCouncil', uprn: ' 000123456789 ', postcode: 'ignored', houseNumber: 'ignored', url: 'https://ignored.example' })).body.ok).toBe(true);
    advance(5_000);
    expect((await check({ councilId: 'ArunCouncil', postcode: 'BN16 4DA', houseNumber: '--web_driver=http://evil.example' })).body.ok).toBe(true);
    advance(5_000);
    expect((await check({ councilId: 'StroudDistrictCouncil', postcode: 'gl10 3bh', uprn: '100120512000' })).body.ok).toBe(true);
    advance(5_000);
    expect((await check({ councilId: 'BromleyBoroughCouncil', url: 'https://recyclingservices.bromley.gov.uk/waste/1234567?x=$(id)&y=`id`' })).body.ok).toBe(true);

    const argv = lookups().map((c) => c.args);
    expect(argv).toEqual([
      // postcode tidied; the odd house number is one value after "--number="
      ['-m', 'uk_bin_collection.uk_bin_collection.collect_data', 'BuryCouncil', 'https://www.bury.gov.uk/waste-and-recycling/bin-collection-days-and-alerts', '--postcode=BL9 0SW', `--number=${oddNumber}`, '--skip_get_url'],
      // only the boxes the council uses are passed on
      ['-m', 'uk_bin_collection.uk_bin_collection.collect_data', 'AberdeenCityCouncil', 'https://www.aberdeencity.gov.uk', '--uprn=000123456789', '--skip_get_url'],
      // the browser helper goes only to councils that need one, and a look-alike value stays a value
      ['-m', 'uk_bin_collection.uk_bin_collection.collect_data', 'ArunCouncil', 'https://www1.arun.gov.uk/when-are-my-bins-collected', '--postcode=BN16 4DA', '--number=--web_driver=http://evil.example', '--skip_get_url', '--web_driver=http://selenium:4444'],
      // slots in the council's address are filled from the household's details; this council's page is fetched, so no --skip_get_url
      ['-m', 'uk_bin_collection.uk_bin_collection.collect_data', 'StroudDistrictCouncil', 'https://www.stroud.gov.uk/my-house?uprn=100120512000&postcode=GL10+3BH', '--postcode=GL10 3BH', '--uprn=100120512000'],
      ['-m', 'uk_bin_collection.uk_bin_collection.collect_data', 'BromleyBoroughCouncil', 'https://recyclingservices.bromley.gov.uk/waste/1234567?x=$(id)&y=`id`', '--web_driver=http://selenium:4444'],
    ]);
    expect(fs.existsSync(marker)).toBe(false);

    // The pure function says the same, and refuses anything that is not a plain council name or web address.
    const bury = snapshotCouncils().find((c) => c.id === 'BuryCouncil')!;
    const details = { postcode: 'BL9 0SW', houseNumber: '-n', uprn: '', url: '', addressLabel: '' };
    expect(buildHelperArgs(bury, details, null)).toEqual(['-m', HELPER_MODULE, 'BuryCouncil', bury.url, '--postcode=BL9 0SW', '--number=-n', '--skip_get_url']);
    expect(() => buildHelperArgs({ ...bury, id: 'os; import os' }, details, null)).toThrow();
    expect(() => buildHelperArgs({ ...bury, id: '-h' }, details, null)).toThrow();
    expect(() => buildHelperArgs({ ...bury, url: 'file:///etc/passwd' }, details, null)).toThrow();
    expect(() => buildHelperArgs({ ...bury, url: '--help' }, details, null)).toThrow();
  });

  it('gives the helper a bare environment and a throwaway folder', async () => {
    await setUp();
    await t.api('PATCH', '/api/settings', { timezone: 'Europe/London' });
    expect((await check(ABERDEEN)).body.ok).toBe(true);
    const all = calls();
    expect(all.length).toBeGreaterThanOrEqual(2); // the probe and the lookup
    for (const call of all) {
      expect(Object.keys(call.env).sort()).toEqual(['HOME', 'LANG', 'PATH', 'TMPDIR', 'TZ']);
      expect(JSON.stringify(call.env)).not.toMatch(/secret-for-the-test|ANTHROPIC|TICKETMASTER/);
      expect(call.env.HOME).toBe(call.cwd);
      expect(call.env.TMPDIR).toBe(call.cwd);
      if (process.platform === 'linux') {
        // Never started bare: always through the launcher, which is told where the household's data is.
        expect(call.launch?.slice(0, 5)).toEqual(['-I', '-S', LAUNCHER, '--work', call.cwd]);
        expect(call.launch).toEqual(expect.arrayContaining(['--hide', t.app.config.dataDir]));
      }
      expect(path.basename(call.cwd)).toMatch(/^homewick-council-/);
      expect(fs.existsSync(call.cwd)).toBe(false); // removed afterwards
      expect(call.env.LANG).toBe('C.UTF-8');
    }
    expect(lookups()[0].env.TZ).toBe('Europe/London');
    expect(process.env.ANTHROPIC_API_KEY).toBe('sk-ant-secret-for-the-test'); // it really was there to leak
    expect(calls()[0].args[0]).toBe('-c');
    expect(calls()[0].args[1]).toContain("find_spec('uk_bin_collection')");
  });

  it('reads the list of collections out of whatever the helper prints', async () => {
    expect(parseHelperOutput(USUAL)).toHaveLength(5);
    expect(parseHelperOutput('{"bins":[]}')).toEqual([]);
    expect(parseHelperOutput(`Getting page...\n{'debug': 1}\n[1, 2]\n${USUAL}Done { ok }\n`)).toHaveLength(5);
    expect(parseHelperOutput(`warning: {"bins": [{"type": "Old", "collectionDate": "01/01/2027"}]}\n${USUAL}`)).toHaveLength(5); // the last document wins
    expect(parseHelperOutput(`noise {"bins": [{"type": "Inline", "collectionDate": "10/12/2026"}]} trailing`)).toEqual([{ type: 'Inline', date: '10/12/2026' }]);
    expect(parseHelperOutput('﻿' + USUAL)).toHaveLength(5);
    for (const garbage of ['', '   \n', 'Traceback (most recent call last):', '<html>', '{"bins": ', '{"other": []}', '[]', 'null', '{"bins": "soon"}']) {
      expect([garbage, parseHelperOutput(garbage)]).toEqual([garbage, null]);
    }
    expect(parseHelperOutput('{"bins": [1, "x", null, {"type": "Food"}]}')).toEqual([{ type: 'Food', date: undefined }]);

    // Dates: day first, real calendar days only, nothing from before today, no repeats, soonest first.
    expect(normaliseDate('10/12/2026')).toBe('2026-12-10');
    expect(normaliseDate('1/2/2027')).toBe('2027-02-01');
    expect(normaliseDate('10-12-2026')).toBe('2026-12-10');
    expect(normaliseDate('2026-12-10T07:00:00')).toBe('2026-12-10');
    expect(normaliseDate('2026-12-10')).toBe('2026-12-10');
    for (const bad of ['31/02/2027', '12/31/2026', 'Thursday', '', '10/12/26', '2026-13-01', 20261210, null, undefined]) expect(normaliseDate(bad)).toBeNull();
    expect(
      normaliseCollections(
        [
          { type: '  General \n Waste ', date: '17/12/2026' },
          { type: 'Recycling', date: '10/12/2026' },
          { type: 'recycling', date: '10/12/2026' }, // same bin, same day
          { type: 'Recycling', date: '05/12/2026' }, // yesterday
          { type: 'Recycling', date: '06/12/2026' }, // today counts
          { type: 'Recycling', date: 'soon' },
          { type: '', date: '11/12/2026' },
          { type: 42, date: '12/12/2026' },
          { type: 'x'.repeat(200), date: '13/12/2026' },
        ],
        '2026-12-06',
      ),
    ).toEqual([
      { type: 'Recycling', date: '2026-12-06' },
      { type: 'Recycling', date: '2026-12-10' },
      { type: 'Bin collection', date: '2026-12-11' },
      { type: 'Bin collection', date: '2026-12-12' },
      { type: `${'x'.repeat(79)}…`, date: '2026-12-13' },
      { type: 'General Waste', date: '2026-12-17' },
    ]);

    // And end to end: progress lines before the JSON, a date in the past and a nonsense one among the rows.
    await setUp({
      helper: {
        run: {
          stdout: `Fetching https://example.gov.uk ...\n{"note": "not the list"}\n${helperJson([
            ['Recycling', '24/12/2026'],
            ['Recycling', '10/12/2026'],
            ['Recycling', '10/12/2026'],
            ['General Waste', '03/12/2026'],
            ['General Waste', 'next week'],
            ['General Waste', '17/12/2026'],
          ])}`,
          stderr: '2026-12-06 14:20:00 root INFO something\n',
        },
      },
    });
    const res = await check(ABERDEEN);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      collections: [
        { type: 'Recycling', date: '2026-12-10' },
        { type: 'General Waste', date: '2026-12-17' },
        { type: 'Recycling', date: '2026-12-24' },
      ],
    });
  });

  it('turns every way of failing into plain words', async () => {
    const council = { id: 'AberdeenCityCouncil', needsBrowser: false };
    const browserCouncil = { id: 'ArunCouncil', needsBrowser: true };
    const cases: [string, string][] = [
      ["ModuleNotFoundError: No module named 'uk_bin_collection'", 'not_installed'],
      ['/usr/bin/python3: Error while finding module specification (ModuleNotFoundError: No module named uk_bin_collection)', 'not_installed'],
      ["ModuleNotFoundError: No module named 'pandas'", 'not_installed'],
      ["ModuleNotFoundError: No module named 'AberdeenCityCouncil'", 'unknown_council'],
      ['ValueError: Invalid UPRN. Please check the provided UPRN.', 'address'],
      ['ValueError: Invalid house number. Please check the provided PAON.', 'address'],
      ['ValueError: Exception: Invalid postcode Status: 404', 'address'],
      // "No bin data found" alone is not proof the address is wrong: the page may simply list nothing readable.
      ['ValueError: No bin data found for provided UPRN..', 'no_dates'],
      ['ValueError: No valid collection dates found in API response', 'no_dates'],
      ['ValueError: Invalid UPRN. Please check the provided UPRN. (No bin data found)', 'address'],
      ['requests.exceptions.HTTPError: 429 Client Error: Too Many Requests for url: https://example.gov.uk', 'rate_limit'],
      ['Exception: Address not found', 'address'],
      ["requests.exceptions.ConnectionError: HTTPSConnectionPool(host='example.gov.uk', port=443): Max retries exceeded", 'site'],
      ['requests.exceptions.ReadTimeout: HTTPSConnectionPool(host=…): Read timed out. (read timeout=120)', 'site'],
      ['requests.exceptions.HTTPError: 503 Server Error: Service Unavailable for url: https://example.gov.uk', 'site'],
      ['requests.exceptions.HTTPError: 403 Client Error: Forbidden for url: https://example.gov.uk', 'changed'],
      ["AttributeError: 'NoneType' object has no attribute 'find_all'", 'changed'],
      ['KeyError: \'collections\'', 'changed'],
      ['selenium.common.exceptions.TimeoutException: Message: ', 'changed'],
      ['collect_data.py: error: unrecognized arguments: --whatever', 'changed'],
      // The server's own relay would not carry the request (Homewick Cloud): not an outage at the council.
      ["requests.exceptions.ProxyError: HTTPSConnectionPool(host='example.gov.uk', port=443): Max retries exceeded (Caused by ProxyError('Unable to connect to proxy', OSError('Tunnel connection failed: 403 Forbidden')))", 'restricted'],
      ['', 'changed'],
    ];
    for (const [stderr, reason] of cases) expect([stderr, classifyHelperFailure(TRACEBACK(stderr), council, false)]).toEqual([stderr, reason]);
    const noBrowser = 'selenium.common.exceptions.SessionNotCreatedException: Message: session not created';
    expect(classifyHelperFailure(TRACEBACK(noBrowser), browserCouncil, false)).toBe('needs_browser');
    expect(classifyHelperFailure(TRACEBACK(noBrowser), browserCouncil, true)).toBe('browser');
    expect(classifyHelperFailure("Failed to create WebDriver: HTTPConnectionPool(host='selenium', port=4444): Max retries exceeded", browserCouncil, true)).toBe('browser');

    // Through the routes: a non-zero exit, nothing readable, an empty list, only dates that have passed.
    await setUp({
      helper: {
        byCouncil: {
          AberdeenCityCouncil: { exit: 1, stderr: TRACEBACK('ValueError: Invalid UPRN. Please check the provided UPRN.') },
          LeedsCityCouncil: { exit: 1, stdout: 'partial {"bins": [', stderr: TRACEBACK("requests.exceptions.ConnectionError: HTTPSConnectionPool(host='www.leeds.gov.uk', port=443)") },
          ManchesterCityCouncil: { exit: 0, stdout: '<html><body>Service unavailable</body></html>' },
          BristolCityCouncil: { exit: 0, stdout: '{"bins": []}' },
          BuryCouncil: { exit: 0, stdout: helperJson([['Recycling', '01/12/2026']]) },
          CalderdaleCouncil: { exit: 2, stderr: 'usage: collect_data.py [-h] module URL\ncollect_data.py: error: the following arguments are required: URL\n' },
        },
      },
    });
    const failed = async (body: Record<string, unknown>) => {
      advance(5_000);
      const res = await check(body);
      expect(res.status).toBe(200);
      if (res.body.ok) throw new Error('expected a failure');
      expect(res.body.failure.at).toBe(new Date().toISOString());
      return `${res.body.failure.reason}: ${res.body.failure.message}`;
    };
    expect(await failed(ABERDEEN)).toBe("address: Aberdeen City couldn't find that address. Check the details and try again.");
    expect(await failed({ councilId: 'LeedsCityCouncil', uprn: '1' })).toBe("site: Leeds's website didn't answer. It may be down for a little while.");
    expect(await failed({ councilId: 'ManchesterCityCouncil', uprn: '1' })).toMatch(/^changed: Manchester's website answered, but not in a way Homewick could read\./);
    expect(await failed({ councilId: 'BristolCityCouncil', uprn: '1' })).toBe("no_dates: City of Bristol isn't listing any upcoming collections for this address at the moment.");
    expect(await failed(BURY)).toMatch(/^no_dates: /);
    expect(await failed({ councilId: 'CalderdaleCouncil', postcode: 'HX1 1UJ', uprn: '1' })).toMatch(/^changed: /);
    // Nothing a person reads mentions how it is done.
    for (const reason of ['not_installed', 'unknown_council', 'needs_browser', 'browser', 'timeout', 'site', 'changed', 'address', 'no_dates'] as const) {
      const { failureMessage } = await import('./council/types.js');
      expect(failureMessage(reason, 'Testshire')).not.toMatch(/scrap|module|python|CLI|selenium|stderr|exit|JSON|process/i);
    }
  });

  it('stops a lookup that hangs, and everything it started', async () => {
    await setUp({ timeoutMs: 700, helper: { run: { hang: true } } });
    const started = Date.now();
    const res = await check(ABERDEEN);
    expect(res.body).toMatchObject({ ok: false, failure: { reason: 'timeout', message: "Aberdeen City's website took too long to answer." } });
    const pids = JSON.parse(fs.readFileSync(path.join(standInDir, 'pids.json'), 'utf8')) as number[];
    expect(pids).toHaveLength(2);
    /** Gone, or a zombie waiting to be reaped — either way not running. */
    const stopped = (pid: number) => {
      try {
        return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop()!.startsWith('Z');
      } catch {
        return true;
      }
    };
    for (let i = 0; i < 40 && !pids.every(stopped); i++) await new Promise((r) => setTimeout(r, 50));
    expect(pids.map(stopped)).toEqual([true, true]);
    expect(Date.now() - started).toBeLessThan(60_000);
    // The next lookup is not stuck behind it.
    setScenario({ run: { stdout: USUAL } });
    advance(5_000);
    expect((await check(ABERDEEN)).body.ok).toBe(true);
  });

  it('says so when the helper is not installed, and notices when it is', async () => {
    await setUp({ helper: { installed: false } });
    let s = await status();
    expect(s).toEqual({ builtinCouncils: 0, helper: { available: false, version: null, browser: false, councils: 351 }, connection: null, hosting: 'self', drift: null });
    // Nothing to pick, and a lookup asked for by hand explains itself without being run.
    expect((await t.api<CouncilInfo[]>('GET', '/api/bins/council/councils')).body).toEqual([]);
    const res = await check(ABERDEEN);
    expect(res.body).toEqual({
      ok: false,
      failure: {
        reason: 'not_installed',
        message: "Homewick can't look up bin days for Aberdeen City automatically. You can add them by hand.",
        at: NOW,
      },
    });
    expect((await save({ ...ABERDEEN, createMissing: true })).status).toBe(502);
    expect(lookups()).toHaveLength(0);

    // Installed later: "look again" finds it without a restart (and so does a minute's wait).
    setScenario({ installed: true, run: { stdout: USUAL } });
    expect((await status()).helper.available).toBe(false); // cached
    s = (await t.api<CouncilStatusPlus>('GET', '/api/bins/council?recheck=1')).body;
    expect(s.helper.available).toBe(true);
    advance(5_000);
    expect((await check(ABERDEEN)).body.ok).toBe(true);

    // No Python at that path at all.
    await t.close();
    fs.rmSync(standInDir, { recursive: true, force: true });
    standInDir = '';
    await setUp({ helper: null });
    expect((await status()).helper.available).toBe(false);
    expect((await check(ABERDEEN)).body).toMatchObject({ ok: false, failure: { reason: 'not_installed' } });
  });

  it('asks for the browser helper before trying a council that needs one', async () => {
    await setUp();
    const arun = { councilId: 'ArunCouncil', postcode: 'BN16 4DA', houseNumber: '1' };
    expect((await status()).helper.browser).toBe(false);
    expect((await check(arun)).body).toEqual({
      ok: false,
      failure: { reason: 'needs_browser', message: "Homewick can't look up bin days for Arun automatically. You can add them by hand.", at: NOW },
    });
    expect(lookups()).toHaveLength(0);

    await t.close();
    fs.rmSync(standInDir, { recursive: true, force: true });
    await setUp({ webdriver: 'http://selenium:4444' });
    expect((await status()).helper.browser).toBe(true);
    expect((await check(arun)).body.ok).toBe(true);
    expect(lookups()[0].args.at(-1)).toBe('--web_driver=http://selenium:4444');
    advance(5_000);
    await check(ABERDEEN);
    expect(lookups()[1].args.join(' ')).not.toContain('web_driver');
  });

  it('checks the details before anything is run', async () => {
    await setUp();
    const bad = async (body: Record<string, unknown>) => {
      const res = await checkRaw(body);
      expect([body, res.status, res.body.error]).toEqual([body, 400, 'validation']);
      return res.body.message as string;
    };
    expect(await bad({ councilId: 'NoSuchCouncil', uprn: '1' })).toMatch(/isn't in the list/);
    expect(await bad({ councilId: 'os', uprn: '1' })).toMatch(/isn't in the list/);
    expect(await bad({ councilId: '../../etc/passwd', uprn: '1' })).toMatch(/isn't in the list/);
    expect(await bad({ uprn: '1' })).toMatch(/councilId/);
    expect(await bad({ councilId: 'AberdeenCityCouncil' })).toBe('uprn: enter your UPRN');
    expect(await bad({ councilId: 'AberdeenCityCouncil', uprn: '12; rm -rf' })).toMatch(/^uprn: /);
    expect(await bad({ councilId: 'BuryCouncil', houseNumber: '3' })).toBe('postcode: enter your postcode');
    expect(await bad({ councilId: 'BuryCouncil', postcode: 'not a postcode', houseNumber: '3' })).toBe("postcode: that doesn't look like a UK postcode");
    expect(await bad({ councilId: 'BuryCouncil', postcode: 'BL9 0SW; ls', houseNumber: '3' })).toMatch(/^postcode: /);
    expect(await bad({ councilId: 'BuryCouncil', postcode: 'BL9 0SW' })).toBe('houseNumber: enter your house name or number');
    expect(await bad({ councilId: 'CalderdaleCouncil', postcode: 'HX1 1UJ' })).toBe('houseNumber: enter your house name or number, or your UPRN');
    expect(await bad({ councilId: 'BromleyBoroughCouncil' })).toMatch(/^url: paste/);
    expect(await bad({ councilId: 'BromleyBoroughCouncil', url: 'https://recyclingservices.bromley.gov.uk/waste/XXXXXXX' })).toMatch(/^url: replace the XXXX/);
    expect(await bad({ councilId: 'BromleyBoroughCouncil', url: 'recyclingservices.bromley.gov.uk/waste/1' })).toMatch(/^url: /);
    expect(await bad({ councilId: 'BromleyBoroughCouncil', url: 'file:///etc/passwd' })).toMatch(/^url: /);
    // The helper fetches this address from the server, so it must be the council's own site.
    expect(await bad({ councilId: 'BromleyBoroughCouncil', url: 'http://169.254.169.254/latest/meta-data' })).toBe('url: the web address should be on recyclingservices.bromley.gov.uk');
    expect(await bad({ councilId: 'BromleyBoroughCouncil', url: 'https://recyclingservices.bromley.gov.uk.evil.example/waste/1' })).toMatch(/should be on/);
    expect(lookups()).toHaveLength(0);

    // Either the house number or the UPRN will do where a council takes both; a control character cannot split a value.
    expect((await check({ councilId: 'CalderdaleCouncil', postcode: 'hx11uj', houseNumber: ' 12\tThe\n Mews ' })).body.ok).toBe(true);
    expect(lookups()[0].args).toEqual(['-m', HELPER_MODULE, 'CalderdaleCouncil', expect.stringMatching(/^https:\/\/www\.calderdale\.gov\.uk\//), '--postcode=HX1 1UJ', '--number=12 The Mews', '--skip_get_url']);

    expect(normalisePostcode('aa1 1aa')).toBe('AA1 1AA');
    expect(normalisePostcode('EC1A1BB')).toBe('EC1A 1BB');
    expect(normalisePostcode(' m1  1ae ')).toBe('M1 1AE');
    for (const no of ['', 'AA1', 'AA1 1A', '12345', 'AA1 1AAA', "AA1 1AA'; --", 'Q1 1AA', 42, null]) expect(normalisePostcode(no)).toBeNull();
  });

  it('runs one lookup at a time, with a short pause between checks', async () => {
    await setUp({ helper: { run: { stdout: USUAL, delayMs: 300 } } });
    const first = check(ABERDEEN);
    await new Promise((r) => setTimeout(r, 100));
    const second = await checkRaw(BURY);
    expect([second.status, second.body.error]).toEqual([429, 'busy']);
    expect((await first).body.ok).toBe(true);
    const tooSoon = await checkRaw(BURY);
    expect([tooSoon.status, tooSoon.body.error]).toEqual([429, 'slow_down']);
    advance(3_000);
    expect((await check(BURY)).body.ok).toBe(true);
    expect(lookups().map((c) => c.args[2])).toEqual(['AberdeenCityCouncil', 'BuryCouncil']);
  });
});

/* ──────────────────────────── Checking and saving ──────────────────────────── */

describe('council bins: connecting', () => {
  it('checks without saving anything', async () => {
    await setUp();
    const publish = vi.spyOn(t.app.bus, 'publish');
    const res = await check(ABERDEEN);
    expect(res.body).toEqual({
      ok: true,
      collections: [
        { type: 'Recycling', date: '2026-12-10' },
        { type: 'Garden Waste', date: '2026-12-14' },
        { type: 'General Waste', date: '2026-12-17' },
        { type: 'Recycling', date: '2026-12-24' },
        { type: 'General Waste', date: '2026-12-31' },
      ],
      suggestions: [
        { type: 'Recycling', name: 'Recycling', color: '#1565C0', icon: '♻️', matchBinId: null },
        { type: 'Garden Waste', name: 'Garden Waste', color: '#2E7D32', icon: '🌿', matchBinId: null },
        { type: 'General Waste', name: 'General Waste', color: '#4B5563', icon: '🗑️', matchBinId: null },
      ],
    });
    expect((await status()).connection).toBeNull();
    expect(await allBins()).toEqual([]);
    expect(await upcoming()).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });

  it('saves a connection, making a bin for each of the council’s bins', async () => {
    await setUp();
    const publish = vi.spyOn(t.app.bus, 'publish');
    await check(ABERDEEN);
    const res = await save({ ...ABERDEEN, createMissing: true });
    expect(res.status).toBe(200);
    expect(lookups()).toHaveLength(1); // the check just made is reused: the council is not asked twice
    expect(publish.mock.calls.map(([topic]) => topic)).toEqual(['bins']);

    const bins = await allBins();
    expect(bins.map((b) => ({ ...b, id: 'x' }))).toEqual([
      { id: 'x', name: 'Recycling', color: '#1565C0', icon: '♻️', rrule: '', startDate: '2026-12-10', notes: '', active: true, fromCouncil: true, datesUntil: '2026-12-24', knownDates: ['2026-12-10', '2026-12-24'] },
      { id: 'x', name: 'Garden Waste', color: '#2E7D32', icon: '🌿', rrule: '', startDate: '2026-12-14', notes: '', active: true, fromCouncil: true, datesUntil: '2026-12-14', knownDates: ['2026-12-14'] },
      { id: 'x', name: 'General Waste', color: '#4B5563', icon: '🗑️', rrule: '', startDate: '2026-12-17', notes: '', active: true, fromCouncil: true, datesUntil: '2026-12-31', knownDates: ['2026-12-17', '2026-12-31'] },
    ]);
    expect(res.body.connection).toEqual({
      councilId: 'AberdeenCityCouncil',
      councilName: 'Aberdeen City',
      provider: 'helper',
      postcode: '',
      houseNumber: '',
      uprn: '9051150000',
      url: '',
      addressLabel: '',
      mappings: [
        { type: 'Recycling', binId: bins[0].id },
        { type: 'Garden Waste', binId: bins[1].id },
        { type: 'General Waste', binId: bins[2].id },
      ],
      unmappedTypes: [],
      collections: expect.any(Array),
      lastFetchedAt: NOW,
      lastAttemptAt: NOW,
      lastError: null,
      consecutiveFailures: 0,
      nextRefreshAt: '2026-12-07T03:30:00.000Z', // tomorrow's small hours
      details: [{ label: 'UPRN', value: '9051150000' }],
      review: { state: 'ok', held: false, message: '' },
      capability: { review: expect.objectContaining({ level: 'baseline' }), support: 'unverified', browser: 'none' },
    });
    expect(res.body.connection!.collections).toHaveLength(5);
    expect(summary(await upcoming())).toEqual(['2026-12-10 Recycling', '2026-12-14 Garden Waste', '2026-12-17 General Waste', '2026-12-24 Recycling', '2026-12-31 General Waste']);
    expect(await upcoming()).toEqual(t.app.services.bins!.upcoming(30));

    // Saving with no check beforehand asks the council itself; a failure then saves nothing.
    await t.api('DELETE', '/api/bins/council?keep=0');
    expect(await allBins()).toEqual([]);
    advance(11 * MINUTE);
    expect((await save({ ...BURY, createMissing: true })).body.connection).toMatchObject({ councilId: 'BuryCouncil', postcode: 'BL9 0SW', houseNumber: '3' });
    expect(lookups()).toHaveLength(2);
    await t.api('DELETE', '/api/bins/council?keep=0');
    setScenario({ run: { exit: 1, stderr: TRACEBACK('ValueError: Invalid UPRN. Please check the provided UPRN.') } });
    const refused = await save({ ...ABERDEEN, uprn: '1', createMissing: true });
    expect(refused.status).toBe(502);
    expect(refused.body).toEqual({ error: 'council_address', message: "Aberdeen City couldn't find that address. Check the details and try again. Nothing has been saved." });
    expect((await status()).connection).toBeNull();
    expect(await allBins()).toEqual([]);
  });

  it('asks the council for one save at a time, and only so often for saves and "Fetch now"', async () => {
    await setUp({ helper: { run: { stdout: USUAL, delayMs: 300 } } });
    const both = await Promise.all([save({ ...ABERDEEN, createMissing: true }), save({ ...ABERDEEN, uprn: '1', createMissing: true })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 429]);
    expect(lookups()).toHaveLength(1);
    setScenario({ run: { stdout: USUAL } });
    for (let i = 2; i <= 5; i++) expect((await save({ ...ABERDEEN, uprn: String(i), createMissing: true })).status).toBe(200);
    expect((await save({ ...ABERDEEN, uprn: '6', createMissing: true })).status).toBe(429);
    for (let i = 0; i < 5; i++) expect((await t.api('POST', '/api/bins/council/refresh')).status).toBe(200);
    expect((await t.api('POST', '/api/bins/council/refresh')).status).toBe(429);
    expect(lookups()).toHaveLength(10);
    // The nightly fetch is not one of the presses.
    at('2026-12-07T03:31:00.000Z');
    expect(await tick()).toBe('refreshed');
  });

  it('proposes the family’s own bins by what they are, and does what the family decides', async () => {
    expect(binKind('General Waste')).toBe('general');
    expect(binKind('Non-recyclable refuse')).toBe('general');
    expect(binKind('RESIDUAL 240L')).toBe('general');
    expect(binKind('Household recycling')).toBe('recycling');
    expect(binKind('Mixed dry recycling (cans, plastics, glass)')).toBe('recycling');
    expect(binKind('Garden waste (brown bin)')).toBe('garden');
    expect(binKind('Food caddy')).toBe('food');
    expect(binKind('Glass box')).toBe('glass');
    expect(binKind('Paper/Card')).toBe('paper');
    expect(binKind('Plastic & cans')).toBe('plastic');
    expect(binKind('Plastic bottles recycling')).toBe('recycling');
    expect(binKind('Plastics')).toBe('plastic');
    expect(binKind('Blue Bin')).toBeNull();
    expect(lookFor('EMPTY BINS 240L REFUSE')).toEqual({ name: 'General waste', color: '#4B5563', icon: '🗑️' }); // a works-order name becomes the everyday word
    expect(lookFor('Empty Bin 240L Green (Garden Waste)').name).toBe('Garden waste');
    expect(lookFor('Garden Waste (Brown Bin)').name).toBe('Garden Waste'); // the colour is in the swatch
    expect(lookFor('Recycling (glass)').name).toBe('Recycling (glass)');
    expect(lookFor('WEEKLY ROUND 7').name).toBe('Weekly round 7'); // nothing to go on: the council's words, calmed down
    // Two council bins are never offered the same new name.
    expect(suggestBins(['Empty 240L recycling bin', 'Empty 55L recycling box'], []).map((s) => s.name)).toEqual(['Empty 240L recycling bin', 'Empty 55L recycling box']);
    expect(lookFor('Blue Bin')).toEqual({ name: 'Blue Bin', color: '#1565C0', icon: '🗑️' });
    expect(lookFor('Garden Waste (Brown Bin)')).toMatchObject({ color: '#795548', icon: '🌿' });
    expect(lookFor('Green waste')).toMatchObject({ color: '#2E7D32', icon: '🌿' });
    expect(lookFor('Food caddy').icon).toBe('🍎');
    expect(suggestBins(['Recycling', 'recycling ', 'Recycling (glass)'], [{ id: 'a', name: 'Glass' }, { id: 'b', name: 'Recycling' }]).map((s) => [s.type, s.matchBinId])).toEqual([
      ['recycling ', 'b'],
      ['Recycling (glass)', 'a'],
    ]);

    await setUp();
    const mk = async (input: Record<string, unknown>) => (await t.api<Bin>('POST', '/api/bins', input)).body;
    const rubbish = await mk({ name: 'Rubbish', color: '#263238', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: '2026-12-03' });
    const recycling = await mk({ name: 'Blue recycling bin', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: '2026-12-10' });
    const milk = await mk({ name: 'Milk bottles out', rrule: 'FREQ=WEEKLY;BYDAY=MO', startDate: '2026-12-07' });

    const checked = await check(ABERDEEN);
    if (!checked.body.ok) throw new Error('check failed');
    expect(checked.body.suggestions.map((s) => [s.type, s.matchBinId])).toEqual([
      ['Recycling', recycling.id],
      ['Garden Waste', null],
      ['General Waste', rubbish.id],
    ]);

    // The family confirms one match, makes a new bin with its own look for another, and leaves the third undecided.
    const res = await save({
      ...ABERDEEN,
      mappings: [
        { type: 'Recycling', action: 'existing', binId: recycling.id },
        { type: 'General Waste', action: 'new', name: 'Black bin', color: '#000000', icon: '⚫' },
      ],
    });
    expect(res.status).toBe(200);
    const bins = await allBins();
    expect(bins.map((b) => [b.name, b.fromCouncil ?? false, b.rrule])).toEqual([
      ['Rubbish', false, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH'],
      ['Blue recycling bin', true, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH'],
      ['Milk bottles out', false, 'FREQ=WEEKLY;BYDAY=MO'],
      ['Black bin', true, ''],
    ]);
    expect(bins[3]).toMatchObject({ color: '#000000', icon: '⚫' });
    expect(res.body.connection!.unmappedTypes).toEqual(['Garden Waste']);
    expect(res.body.connection!.mappings).toEqual([
      { type: 'Recycling', binId: recycling.id },
      { type: 'General Waste', binId: bins[3].id },
    ]);

    // Later they decide: garden waste is ignored, and general waste goes with their own Rubbish bin after all.
    const again = await save({
      ...ABERDEEN,
      mappings: [
        { type: 'Garden Waste', action: 'ignore' },
        { type: 'General Waste', action: 'existing', binId: rubbish.id },
      ],
    });
    expect(again.body.connection).toMatchObject({
      unmappedTypes: [],
      mappings: [
        { type: 'Recycling', binId: recycling.id }, // earlier decisions stand
        { type: 'General Waste', binId: rubbish.id },
        { type: 'Garden Waste', binId: null },
      ],
    });
    const after = await allBins();
    expect(after.map((b) => [b.name, b.fromCouncil ?? false, b.datesUntil ?? null])).toEqual([
      ['Rubbish', true, '2026-12-31'],
      ['Blue recycling bin', true, '2026-12-24'],
      ['Milk bottles out', false, null],
      ['Black bin', false, null], // no longer fed: the dates fetched for it are gone
    ]);

    expect((await save({ ...ABERDEEN, mappings: [{ type: 'Recycling', action: 'existing', binId: 'nope' }] })).status).toBe(400);
    expect((await save({ ...ABERDEEN, mappings: [{ type: 'Recycling', action: 'recycle' }] })).status).toBe(400);
    expect((await save({ ...ABERDEEN, mappings: [{ type: 'Recycling', action: 'new', color: 'blue' }] })).status).toBe(400);
    // Deleting a fed bin turns its council bin into one the family ignores.
    await t.api('DELETE', `/api/bins/${recycling.id}`);
    expect((await status()).connection!.mappings[0]).toEqual({ type: 'Recycling', binId: null });
    expect(milk.id).toBeTruthy();
  });

  it('lets only adults connect, check, refresh or disconnect; children and displays can look', async () => {
    await setUp();
    const child = await t.addMember({ name: 'Robin', role: 'child' });
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const display = await displayCookie();

    for (const cookie of [child.cookie, display]) {
      expect((await as(cookie, 'POST', '/api/bins/council/check', ABERDEEN)).status).toBe(403);
      expect((await as(cookie, 'PUT', '/api/bins/council', { ...ABERDEEN, createMissing: true })).status).toBe(403);
      expect((await as(cookie, 'POST', '/api/bins/council/addresses', { councilId: 'AberdeenCityCouncil', postcode: 'AA1 1AA' })).status).toBe(403);
      expect((await as(cookie, 'POST', '/api/bins/council/refresh')).status).toBe(403);
      expect((await as(cookie, 'DELETE', '/api/bins/council')).status).toBe(403);
    }
    expect(lookups()).toHaveLength(0);
    expect((await t.app.inject({ method: 'GET', url: '/api/bins/council' })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'PUT', url: '/api/bins/council', payload: ABERDEEN })).statusCode).toBe(401);

    expect((await as(adult.cookie, 'PUT', '/api/bins/council', { ...BURY, createMissing: true })).status).toBe(200);
    expect((await as(adult.cookie, 'POST', '/api/bins/council/refresh')).status).toBe(200);

    // Everyone sees that bins come from the council and when; only grown-ups see the address.
    const grownUp = (await as(adult.cookie, 'GET', '/api/bins/council')).body as CouncilBinsStatus;
    expect(grownUp.connection).toMatchObject({ councilName: 'Bury', postcode: 'BL9 0SW', houseNumber: '3' });
    for (const cookie of [child.cookie, display]) {
      const seen = (await as(cookie, 'GET', '/api/bins/council')).body as CouncilBinsStatus;
      expect(seen.connection).toMatchObject({ councilName: 'Bury', postcode: '', houseNumber: '', uprn: '', url: '', addressLabel: '', lastError: null });
      expect(seen.connection!.collections).toHaveLength(5);
      expect((await as(cookie, 'GET', '/api/bins/upcoming')).body).toHaveLength(5);
      expect((await as(cookie, 'GET', '/api/bins/council?recheck=1')).status).toBe(200); // ignored, not an error
    }
    expect((await as(adult.cookie, 'DELETE', '/api/bins/council')).status).toBe(200);
    expect((await as(adult.cookie, 'DELETE', '/api/bins/council')).status).toBe(404);
    expect((await as(adult.cookie, 'POST', '/api/bins/council/refresh')).status).toBe(404);
  });
});

/* ───────────────────── Council dates, repeat rules and overrides ───────────────────── */

describe('council bins: how the dates combine', () => {
  it('uses the council’s dates as far as they reach, then the bin’s own repeat, with the family’s changes on top', async () => {
    await setUp();
    const mk = async (input: Record<string, unknown>) => (await t.api<Bin>('POST', '/api/bins', input)).body;
    // The family's own idea of recycling day is Wednesdays, weekly: the council says otherwise.
    const recycling = await mk({ name: 'Recycling', rrule: 'FREQ=WEEKLY;BYDAY=WE', startDate: '2026-12-02' });
    const glass = await mk({ name: 'Glass', rrule: 'FREQ=WEEKLY;INTERVAL=4;BYDAY=FR', startDate: '2026-12-11' });
    await check(ABERDEEN);
    await save({
      ...ABERDEEN,
      mappings: [
        { type: 'Recycling', action: 'existing', binId: recycling.id },
        { type: 'General Waste', action: 'new' },
        { type: 'Garden Waste', action: 'ignore' },
      ],
    });

    expect(summary(await upcoming(45))).toEqual([
      '2026-12-10 Recycling', // council (a Thursday) — the Wednesday rule is not consulted before the 24th
      '2026-12-11 Glass', // not fed by the council: exactly as before
      '2026-12-17 General Waste',
      '2026-12-24 Recycling', // the last date the council has published for recycling
      '2026-12-30 Recycling (estimated)', // after it, the bin's own repeat carries on, flagged as a guess
      '2026-12-31 General Waste', // no repeat of its own: nothing after this
      '2027-01-06 Recycling (estimated)',
      '2027-01-08 Glass',
      '2027-01-13 Recycling (estimated)',
      '2027-01-20 Recycling (estimated)',
    ]);
    const list = await upcoming(45);
    expect(list[0]).toEqual({ date: '2026-12-10', bins: [{ id: recycling.id, name: 'Recycling', color: '#4B5563', icon: '🗑️' }], moved: false }); // no new keys unless true
    expect(Object.keys(list[1])).toEqual(['date', 'bins', 'moved']);

    // The family knows better about Christmas Eve: moved to the 28th. And the first estimated one is cancelled.
    const move = await t.api<BinOverride>('POST', '/api/bins/overrides', { binId: recycling.id, originalDate: '2026-12-24', newDate: '2026-12-28' });
    expect(move.status).toBe(200);
    expect((await t.api('POST', '/api/bins/overrides', { binId: recycling.id, originalDate: '2026-12-30', newDate: null })).status).toBe(200);
    // Only real collections can be changed: the Wednesday the rule would have given is not one.
    expect((await t.api('POST', '/api/bins/overrides', { binId: recycling.id, originalDate: '2026-12-16', newDate: null })).status).toBe(400);
    expect(summary(await upcoming(32))).toEqual([
      '2026-12-10 Recycling',
      '2026-12-11 Glass',
      '2026-12-17 General Waste',
      '2026-12-28 Recycling (moved)',
      '2026-12-31 General Waste',
      '2027-01-06 Recycling (estimated)',
    ]);

    // Next fetch: the council has published further ahead and moved Christmas Eve itself.
    setScenario({
      run: {
        stdout: helperJson([
          ['Recycling', '10/12/2026'],
          ['Recycling', '23/12/2026'],
          ['Recycling', '07/01/2027'],
          ['General Waste', '17/12/2026'],
          ['General Waste', '31/12/2026'],
        ]),
      },
    });
    const refreshed = await t.api<CouncilBinsStatus>('POST', '/api/bins/council/refresh');
    expect(refreshed.body.connection!.lastError).toBeNull();
    // The family's changes referred to collections that no longer exist, so they are dropped rather than left to confuse.
    expect((await t.api<BinOverride[]>('GET', '/api/bins/overrides')).body).toEqual([]);
    expect(summary(await upcoming(45))).toEqual([
      '2026-12-10 Recycling',
      '2026-12-11 Glass',
      '2026-12-17 General Waste',
      '2026-12-23 Recycling',
      '2026-12-31 General Waste',
      '2027-01-07 Recycling',
      '2027-01-08 Glass',
      '2027-01-13 Recycling (estimated)',
      '2027-01-20 Recycling (estimated)',
    ]);

    // A change to a collection the council still lists survives a refresh.
    await t.api('POST', '/api/bins/overrides', { binId: recycling.id, originalDate: '2026-12-23', newDate: '2026-12-22' });
    await t.api('POST', '/api/bins/council/refresh');
    expect(summary(await upcoming(17))).toEqual(['2026-12-10 Recycling', '2026-12-11 Glass', '2026-12-17 General Waste', '2026-12-22 Recycling (moved)']);

    // The repeat on a council-fed bin is optional: it can be taken away (and put back); an ordinary bin must keep one.
    const cleared = await t.api<Bin>('PATCH', `/api/bins/${recycling.id}`, { rrule: '' });
    expect(cleared.body).toMatchObject({ rrule: '', fromCouncil: true, datesUntil: '2027-01-07' });
    expect(summary(await upcoming(45)).filter((s) => s.includes('estimated'))).toEqual([]);
    expect((await t.api('PATCH', `/api/bins/${recycling.id}`, { name: 'Recycling (blue)' })).body.rrule).toBe('');
    expect((await t.api('PATCH', `/api/bins/${recycling.id}`, { rrule: 'FREQ=WEEKLY;BYDAY=WE' })).body.rrule).toBe('FREQ=WEEKLY;BYDAY=WE');
    expect((await t.api('PATCH', `/api/bins/${glass.id}`, { rrule: '' })).status).toBe(400);
    expect((await t.api('POST', '/api/bins', { name: 'Nothing', rrule: '', startDate: '2026-12-10' })).status).toBe(400);
  });

  it('carries the back-up repeat on in step with the last date the council listed', async () => {
    await setUp();
    const mk = async (input: Record<string, unknown>) => (await t.api<Bin>('POST', '/api/bins', input)).body;
    // Set up by hand on the wrong alternate week: every other Thursday from the 3rd (3, 17, 31 Dec, 14 Jan…).
    const recycling = await mk({ name: 'Recycling', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: '2026-12-03' });
    await check(ABERDEEN);
    await save({
      ...ABERDEEN,
      mappings: [
        { type: 'Recycling', action: 'existing', binId: recycling.id },
        { type: 'General Waste', action: 'ignore' },
        { type: 'Garden Waste', action: 'ignore' },
      ],
    });
    // The council says the 10th and 24th. After that the pattern carries on from the 24th — not on the 31st.
    expect(summary(await upcoming(50))).toEqual(['2026-12-10 Recycling', '2026-12-24 Recycling', '2027-01-07 Recycling (estimated)', '2027-01-21 Recycling (estimated)']);
    expect((await allBins())[0]).toMatchObject({ fromCouncil: true, datesUntil: '2026-12-24', knownDates: ['2026-12-10', '2026-12-24'] });
    // Only a date that really is a collection day can be changed.
    expect((await t.api('POST', '/api/bins/overrides', { binId: recycling.id, originalDate: '2026-12-31', newDate: null })).status).toBe(400);
    expect((await t.api('POST', '/api/bins/overrides', { binId: recycling.id, originalDate: '2027-01-07', newDate: '2027-01-08' })).status).toBe(200);

    // The same holds once the council is switched off and the fetched dates are kept: no longer a guess, still in step.
    expect((await t.api('DELETE', '/api/bins/council?keep=1')).status).toBe(200);
    expect(summary(await upcoming(50))).toEqual(['2026-12-10 Recycling', '2026-12-24 Recycling', '2027-01-08 Recycling (moved)', '2027-01-21 Recycling']);

    // A repeat the family starts after the known dates end is taken at its word.
    expect((await t.api('PATCH', `/api/bins/${recycling.id}`, { rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: '2026-12-31' })).status).toBe(200);
    expect(summary(await upcoming(50))).toEqual(['2026-12-10 Recycling', '2026-12-24 Recycling', '2026-12-31 Recycling', '2027-01-14 Recycling']);
  });

  it('shows the council’s dates and the family’s changes for a bin whose own back-up repeat cannot be read', async () => {
    await setUp();
    const mk = async (input: Record<string, unknown>) => (await t.api<Bin>('POST', '/api/bins', input)).body;
    const recycling = await mk({ name: 'Recycling', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: '2026-12-03' });
    await check(ABERDEEN);
    await save({
      ...ABERDEEN,
      mappings: [
        { type: 'Recycling', action: 'existing', binId: recycling.id },
        { type: 'General Waste', action: 'ignore' },
        { type: 'Garden Waste', action: 'ignore' },
      ],
    });
    // One change to a date the council gave, one to a date that only the back-up repeat reaches.
    for (const [originalDate, newDate] of [['2026-12-24', '2026-12-28'], ['2027-01-07', '2027-01-08']]) {
      expect((await t.api('POST', '/api/bins/overrides', { binId: recycling.id, originalDate, newDate })).status).toBe(200);
    }
    const changes = (await t.api('GET', '/api/bins/overrides')).body;
    expect(changes).toHaveLength(2);
    t.app.db.prepare("UPDATE home_bins SET rrule = 'FREQ=WEEKLY;INTERVAL=X;BYDAY=TH' WHERE id = ?").run(recycling.id);

    const known = ['2026-12-10 Recycling', '2026-12-28 Recycling (moved)'];
    expect(summary(await upcoming(50))).toEqual(known);
    // Fetching the council's dates again keeps both changes: the second cannot be judged while the repeat is unreadable.
    await check(ABERDEEN);
    expect((await save({ ...ABERDEEN })).status).toBe(200);
    expect(summary(await upcoming(50))).toEqual(known);
    expect((await t.api('GET', '/api/bins/overrides')).body).toEqual(changes);
    expect((await allBins())[0]).toMatchObject({ fromCouncil: true, knownDates: ['2026-12-10', '2026-12-24'] });
  });

  it('feeds bin-night reminders and the bins service from the council’s dates', async () => {
    await setUp();
    await check(ABERDEEN);
    await save({ ...ABERDEEN, createMissing: true });

    expect(t.app.services.bins!.upcoming(8).map((c) => `${c.date} ${c.bins.map((b) => b.name).join('+')}`)).toEqual(['2026-12-10 Recycling', '2026-12-14 Garden Waste']);
    const reminders = (await t.api<UpcomingReminder[]>('GET', `/api/notifications/upcoming?hours=${14 * 24}`)).body.filter((r) => r.kind === 'bin');
    expect(reminders.map((r) => [r.id, r.fireAt])).toEqual([
      ['bin:2026-12-10', '2026-12-09T19:00:00.000Z'], // the evening before, at the default 19:00
      ['bin:2026-12-14', '2026-12-13T19:00:00.000Z'],
      ['bin:2026-12-17', '2026-12-16T19:00:00.000Z'],
    ]);
    expect(reminders[0].body + reminders[0].title).toContain('Recycling');

    // The council changes a date: the reminder follows without anyone touching it.
    setScenario({ run: { stdout: helperJson([['Recycling', '11/12/2026'], ['General Waste', '17/12/2026']]) } });
    await t.api('POST', '/api/bins/council/refresh');
    const after = (await t.api<UpcomingReminder[]>('GET', `/api/notifications/upcoming?hours=${14 * 24}`)).body.filter((r) => r.kind === 'bin');
    expect(after.map((r) => r.id)).toEqual(['bin:2026-12-11', 'bin:2026-12-17']);
  });

  it('stops using council dates, keeping or dropping what was fetched', async () => {
    await setUp();
    const mk = async (input: Record<string, unknown>) => (await t.api<Bin>('POST', '/api/bins', input)).body;
    const connect = async () => {
      advance(11 * MINUTE);
      const recycling = (await allBins()).find((b) => b.name === 'Recycling') ?? (await mk({ name: 'Recycling', rrule: 'FREQ=WEEKLY;BYDAY=WE', startDate: '2026-12-02' }));
      await save({ ...ABERDEEN, mappings: [{ type: 'Recycling', action: 'existing', binId: recycling.id }, { type: 'General Waste', action: 'new' }, { type: 'Garden Waste', action: 'ignore' }] });
      return recycling;
    };

    // keep=1 (the default): bins stay, with the dates already fetched as one-off dates until they run out.
    const recycling = await connect();
    const publish = vi.spyOn(t.app.bus, 'publish');
    const kept = await t.api<CouncilDisconnectResult>('DELETE', '/api/bins/council');
    expect(kept.status).toBe(200);
    const general = (await allBins()).find((b) => b.name === 'General Waste')!;
    expect(kept.body).toEqual({ ok: true, kept: 2, removed: 0, needSchedule: [{ id: general.id, name: 'General Waste' }] });
    expect(publish.mock.calls.map(([topic]) => topic)).toEqual(['bins']);
    expect((await status()).connection).toBeNull();
    expect((await allBins()).map((b) => [b.name, b.fromCouncil ?? false, b.datesUntil ?? null, b.rrule])).toEqual([
      ['Recycling', false, '2026-12-24', 'FREQ=WEEKLY;BYDAY=WE'],
      ['General Waste', false, '2026-12-31', ''],
    ]);
    expect(summary(await upcoming(40))).toEqual([
      '2026-12-10 Recycling',
      '2026-12-17 General Waste',
      '2026-12-24 Recycling',
      '2026-12-30 Recycling', // its own repeat again after the last known date — no longer "estimated": nothing better is coming
      '2026-12-31 General Waste', // and then nothing: it needs a repeat schedule
      '2027-01-06 Recycling',
      '2027-01-13 Recycling',
    ]);
    expect(await tick()).toBe('no-connection');
    // Giving the kept bin a repeat of its own picks up where the known dates end.
    expect((await t.api<Bin>('PATCH', `/api/bins/${general.id}`, { rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: '2026-12-17' })).status).toBe(200);
    expect(summary(await upcoming(40)).filter((s) => s.includes('General'))).toEqual(['2026-12-17 General Waste', '2026-12-31 General Waste', '2027-01-14 General Waste']);
    await t.api('DELETE', `/api/bins/${general.id}`);

    // keep=0: fetched dates go; a bin with its own repeat returns to it, one without is removed.
    await connect();
    expect((await allBins()).map((b) => b.name)).toEqual(['Recycling', 'General Waste']);
    const dropped = await t.api<CouncilDisconnectResult>('DELETE', '/api/bins/council?keep=0');
    expect(dropped.body).toEqual({ ok: true, kept: 1, removed: 1, needSchedule: [] });
    expect((await allBins()).map((b) => [b.id, b.name, b.fromCouncil ?? false, b.datesUntil ?? null])).toEqual([[recycling.id, 'Recycling', false, null]]);
    expect(summary(await upcoming(14))).toEqual(['2026-12-09 Recycling', '2026-12-16 Recycling']); // Wednesdays again
    expect((await t.api('DELETE', '/api/bins/council?keep=maybe')).status).toBe(404); // nothing connected any more
    await connect();
    expect((await t.api('DELETE', '/api/bins/council?keep=maybe')).status).toBe(400);
  });
});

/* ─────────────────────────────── The nightly job ────────────────────────────── */

describe('council bins: keeping up to date', () => {
  it('fetches once a night in the small hours, local time', async () => {
    await setUp();
    expect(await tick()).toBe('no-connection');
    await check(ABERDEEN);
    await save({ ...ABERDEEN, createMissing: true });
    expect((await status()).connection!.nextRefreshAt).toBe('2026-12-07T03:30:00.000Z');
    expect(lookups()).toHaveLength(1);

    at('2026-12-07T03:29:00.000Z');
    expect(await tick()).toBe('not-due');
    expect(lookups()).toHaveLength(1);
    at('2026-12-07T03:31:00.000Z');
    const publish = vi.spyOn(t.app.bus, 'publish');
    expect(await tick()).toBe('refreshed');
    expect(lookups()).toHaveLength(2);
    expect(publish.mock.calls.map(([topic]) => topic)).toEqual(['bins']);
    expect((await status()).connection).toMatchObject({ lastFetchedAt: '2026-12-07T03:31:00.000Z', nextRefreshAt: '2026-12-08T03:30:00.000Z', lastError: null });
    expect(await tick()).toBe('not-due');

    // The jitter spreads households across 02:00–05:00.
    councilState(t.app).random = () => 0;
    at('2026-12-08T04:00:00.000Z');
    await tick();
    expect((await status()).connection!.nextRefreshAt).toBe('2026-12-09T02:00:00.000Z');
    councilState(t.app).random = () => 0.999;
    at('2026-12-09T02:00:00.000Z');
    await tick();
    expect((await status()).connection!.nextRefreshAt).toMatch(/^2026-12-10T04:59:4/);

    // "Small hours" means the household's clock: in summer 02:00 in London is 01:00 UTC…
    councilState(t.app).random = () => 0;
    at('2027-06-15T12:00:00.000Z');
    // Six months on, the admin's old session has long been signed out (60 days idle): sign in again.
    expect((await t.api('GET', '/api/bins/council')).status).toBe(401);
    const login = await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: t.deviceCookie }, payload: { memberId: t.admin.id, pin: TEST_PIN } });
    const admin = cookieFrom(login, t.deviceCookie);
    const nextRefresh = async () => ((await as(admin, 'GET', '/api/bins/council')).body as CouncilBinsStatus).connection!.nextRefreshAt;
    setScenario({ run: { stdout: helperJson([['Recycling', '17/06/2027']]) } });
    await as(admin, 'POST', '/api/bins/council/refresh');
    expect(await nextRefresh()).toBe('2027-06-16T01:00:00.000Z');
    // …and for a household in Auckland it is the middle of the UTC afternoon.
    await as(admin, 'PATCH', '/api/settings', { timezone: 'Pacific/Auckland' });
    await as(admin, 'POST', '/api/bins/council/refresh');
    expect(await nextRefresh()).toBe('2027-06-16T14:00:00.000Z');
    expect(lookups().at(-1)!.env.TZ).toBe('Pacific/Auckland');
    // A manual fetch in the small hours does not cause a second one an hour later.
    await as(admin, 'PATCH', '/api/settings', { timezone: 'Europe/London' });
    at('2027-06-16T00:30:00.000Z');
    await as(admin, 'POST', '/api/bins/council/refresh');
    expect(await nextRefresh()).toBe('2027-06-17T01:00:00.000Z');
  });

  it('looks again sooner when a bin’s fetched dates have run out', async () => {
    // This council only ever shows the next collection of each bin.
    await setUp({ helper: { run: { stdout: helperJson([['Recycling', '10/12/2026'], ['General Waste', '17/12/2026']]) } } });
    await check(ABERDEEN);
    await save({ ...ABERDEEN, createMissing: true });
    at('2026-12-09T03:31:00.000Z');
    expect(await tick()).toBe('refreshed');
    at('2026-12-09T12:00:00.000Z');
    expect(await tick()).toBe('not-due'); // recycling is tomorrow: still something ahead

    at('2026-12-10T03:31:00.000Z');
    expect(await tick()).toBe('refreshed'); // the nightly fetch: still only today's collection listed
    at('2026-12-10T09:00:00.000Z');
    expect(await tick()).toBe('not-due'); // less than six hours since the last look
    setScenario({ run: { stdout: helperJson([['Recycling', '24/12/2026'], ['General Waste', '17/12/2026']]) } });
    at('2026-12-10T09:32:00.000Z');
    expect(await tick()).toBe('refreshed'); // nothing after today for recycling → looked again, without waiting for the night
    expect(summary(await upcoming(20))).toEqual(['2026-12-17 General Waste', '2026-12-24 Recycling']);
    at('2026-12-10T16:00:00.000Z');
    expect(await tick()).toBe('not-due');
  });

  it('keeps the last known dates through failures, tells the admins once after three days, and recovers', async () => {
    await setUp();
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const pat = await t.addMember({ name: 'Pat', role: 'admin' });
    const notes = async (cookie: string) => ((await as(cookie, 'GET', '/api/notifications')).body as AppNotification[]).filter((n) => n.kind === 'system');
    const settle = async () => {
      await new Promise((r) => setTimeout(r, 20));
      getRuntime(t.app).flush();
    };
    await check(ABERDEEN);
    await save({ ...ABERDEEN, createMissing: true });
    const before = summary(await upcoming());

    // Night 1: the council's site is down.
    setScenario({ run: { exit: 1, stderr: TRACEBACK("requests.exceptions.ConnectionError: HTTPSConnectionPool(host='www.aberdeencity.gov.uk', port=443): Max retries exceeded") } });
    at('2026-12-07T03:31:00.000Z');
    const publish = vi.spyOn(t.app.bus, 'publish');
    expect(await tick()).toBe('failed');
    expect(publish.mock.calls.map(([topic]) => topic)).toEqual(['bins']);
    let c = (await status()).connection!;
    expect(c).toMatchObject({
      lastFetchedAt: NOW, // the last time it worked
      lastAttemptAt: '2026-12-07T03:31:00.000Z',
      lastError: { reason: 'site', message: "Aberdeen City's website didn't answer. It may be down for a little while.", at: '2026-12-07T03:31:00.000Z' },
      consecutiveFailures: 1,
      nextRefreshAt: '2026-12-07T09:38:30.000Z', // about six hours later
    });
    expect(summary(await upcoming())).toEqual(before); // the last known dates are still showing

    // Retries about every six hours: three more failures the same day, no notification yet.
    for (const when of ['2026-12-07T09:39:00.000Z', '2026-12-07T15:47:00.000Z', '2026-12-07T21:55:00.000Z']) {
      at('2026-12-07T09:00:00.000Z' < when ? when : when);
      expect(await tick()).toBe('failed');
    }
    at('2026-12-07T22:30:00.000Z');
    expect(await tick()).toBe('not-due');
    // Day 2.
    at('2026-12-08T04:03:00.000Z');
    expect(await tick()).toBe('failed');
    await settle();
    expect(await notes(t.cookie)).toEqual([]);
    expect((await status()).connection!.consecutiveFailures).toBe(5);

    // Day 3: failures on three days running → one notification, to admins only.
    at('2026-12-09T04:00:00.000Z');
    expect(await tick()).toBe('failed');
    await settle();
    const alexNotes = await notes(t.cookie);
    expect(alexNotes).toHaveLength(1);
    expect(alexNotes[0]).toMatchObject({
      kind: 'system',
      title: "Bin days haven't updated",
      body: "Homewick hasn't been able to get bin days from Aberdeen City for 3 days. The last dates it knew are still showing. Open Settings → Bin days to see what's wrong.",
      url: '/settings/bins',
    });
    expect(await notes(pat.cookie)).toHaveLength(1);
    expect(await notes(sam.cookie)).toEqual([]); // not an admin
    // Days 4 and 5: still failing, still just the one.
    for (const when of ['2026-12-09T10:10:00.000Z', '2026-12-10T04:00:00.000Z', '2026-12-10T10:10:00.000Z', '2026-12-11T04:00:00.000Z']) {
      at(when);
      expect(await tick()).toBe('failed');
    }
    await settle();
    expect(await notes(t.cookie)).toHaveLength(1);
    expect(summary(await upcoming())).toEqual(['2026-12-14 Garden Waste', '2026-12-17 General Waste', '2026-12-24 Recycling', '2026-12-31 General Waste']); // last known, minus what has passed

    // It comes back: the error clears, the nightly rhythm resumes, nobody is told anything.
    setScenario({ run: { stdout: helperJson([['Recycling', '24/12/2026'], ['General Waste', '18/12/2026'], ['Garden Waste', '14/12/2026']]) } });
    at('2026-12-11T10:10:00.000Z');
    expect(await tick()).toBe('refreshed');
    c = (await status()).connection!;
    expect(c).toMatchObject({ lastError: null, consecutiveFailures: 0, lastFetchedAt: '2026-12-11T10:10:00.000Z', nextRefreshAt: '2026-12-12T03:30:00.000Z' });
    expect(summary(await upcoming())).toEqual(['2026-12-14 Garden Waste', '2026-12-18 General Waste', '2026-12-24 Recycling']);
    await settle();
    expect(await notes(t.cookie)).toHaveLength(1);
    // The notice about it went by itself at that success, for both admins, and was never offered a button.
    expect((await notes(t.cookie))[0]).toMatchObject({ outcome: 'done' });
    expect((await notes(pat.cookie))[0]).toMatchObject({ outcome: 'done' });
    expect((await notes(t.cookie))[0]!.actions).toBeUndefined();

    // A fresh run of failures counts from scratch: two days is not enough, the third tells them again.
    setScenario({ run: { hang: false, exit: 1, stderr: TRACEBACK("KeyError: 'rows'") } });
    for (const when of ['2026-12-12T03:31:00.000Z', '2026-12-13T03:31:00.000Z']) {
      at(when);
      expect(await tick()).toBe('failed');
    }
    await settle();
    expect(await notes(t.cookie)).toHaveLength(1);
    at('2026-12-14T03:31:00.000Z');
    expect(await tick()).toBe('failed');
    await settle();
    expect(await notes(t.cookie)).toHaveLength(2);
    expect((await status()).connection!.lastError).toMatchObject({ reason: 'changed' });
    // "Update now" reports the failure without throwing.
    const manual = await t.api<CouncilBinsStatus>('POST', '/api/bins/council/refresh');
    expect(manual.status).toBe(200);
    expect(manual.body.connection!.lastError!.reason).toBe('changed');
    // Seventeen real helper processes are started here (about 1.3 s on a quiet machine), so it is given more
    // than the default five seconds for when the whole suite is running at once.
  }, 15_000);
});

/* ─────────────────────── Provider-specific rules (the seven) ───────────────────── */

/** The helper's arguments after "-m module id url", for the one lookup the stand-in has seen. */
const lastArgs = () => lookups().at(-1)!.args.slice(4);
const nextCheck = () => advance(5_000);
const MAN_PC = 'AA1 1AA';

describe('council bins: rules for the councils the helper reads in its own way', () => {
  it('Wyre: only a UPRN of 1 to 12 digits reaches the helper; a postcode, street text or 13 digits are refused with a reason', async () => {
    await setUp();
    const refused = async (uprn: string) => {
      nextCheck();
      const res = await checkRaw({ councilId: 'WyreCouncil', uprn });
      expect([uprn, res.status, res.body.error]).toEqual([uprn, 400, 'validation']);
      return res.body.message as string;
    };
    expect(await refused('AA1 1AA')).toMatch(/^uprn: that is a postcode/);
    expect(await refused('12 Acorn Road')).toMatch(/^uprn: .*digits only/);
    expect(await refused('1000000000012')).toBe('uprn: a UPRN has no more than 12 digits');
    expect(await refused('')).toBe('uprn: enter your UPRN');
    expect(lookups()).toHaveLength(0);

    nextCheck();
    expect((await check({ councilId: 'WyreCouncil', uprn: ' 0000 0000 0123 ', postcode: MAN_PC, houseNumber: '12' })).body.ok).toBe(true);
    expect(lastArgs()).toEqual(['--uprn=000000000123', '--skip_get_url']); // leading zeros kept, nothing else forwarded
    expect(lookups()[0].args[3]).toBe('https://www.wyre.gov.uk/bins-rubbish-recycling');

    const list = (await t.api<CouncilListItem[]>('GET', '/api/bins/council/councils')).body;
    const wyre = list.find((c) => c.id === 'WyreCouncil')!;
    expect(wyre.capability.fields[0].help!.map((h) => h.url)).toEqual(['https://www.findmyaddress.co.uk/search', 'https://www.wyre.gov.uk/bincollectionsearch']);
  });

  it('Wyre: a correct UPRN with nothing readable is "no dates", never "wrong address"', async () => {
    await setUp({ helper: { byCouncil: { WyreCouncil: { exit: 0, stdout: '{"bins": []}' } } } });
    const res = await check({ councilId: 'WyreCouncil', uprn: '100000000001' });
    expect(res.body).toMatchObject({ ok: false, failure: { reason: 'no_dates' } });
    setScenario({ byCouncil: { WyreCouncil: { exit: 1, stderr: TRACEBACK('ValueError: No bin data found for provided UPRN..') } } });
    nextCheck();
    expect((await check({ councilId: 'WyreCouncil', uprn: '100000000001' })).body).toMatchObject({ ok: false, failure: { reason: 'no_dates' } });
    setScenario({ byCouncil: { WyreCouncil: { exit: 1, stderr: TRACEBACK('ValueError: Invalid UPRN. Please check the provided UPRN.') } } });
    nextCheck();
    expect((await check({ councilId: 'WyreCouncil', uprn: '100000000001' })).body).toMatchObject({ ok: false, failure: { reason: 'address' } });
  });

  it('Blackpool: postcode with a UPRN or with a house number; the UPRN wins when both are given', async () => {
    await setUp();
    const go = async (body: Record<string, unknown>) => {
      nextCheck();
      return check({ councilId: 'BlackpoolCouncil', ...body });
    };
    expect((await go({ postcode: 'aa11aa', houseNumber: 'Flat 2, 14a' })).body.ok).toBe(true);
    expect(lastArgs()).toEqual(['--postcode=AA1 1AA', '--number=Flat 2, 14a', '--skip_get_url']);
    expect((await go({ postcode: MAN_PC, uprn: '100000000001' })).body.ok).toBe(true);
    expect(lastArgs()).toEqual(['--postcode=AA1 1AA', '--uprn=100000000001', '--skip_get_url']);
    expect((await go({ postcode: MAN_PC, uprn: '100000000001', houseNumber: '61' })).body.ok).toBe(true);
    expect(lastArgs()).toEqual(['--postcode=AA1 1AA', '--uprn=100000000001', '--skip_get_url']);
    const before = lookups().length;
    nextCheck();
    expect((await checkRaw({ councilId: 'BlackpoolCouncil', postcode: MAN_PC })).status).toBe(400);
    nextCheck();
    expect((await checkRaw({ councilId: 'BlackpoolCouncil', uprn: '100000000001' })).body.message).toBe('postcode: enter your postcode');
    expect(lookups()).toHaveLength(before);
  });

  it('Crawley: needs both references and sends both', async () => {
    await setUp();
    expect((await checkRaw({ councilId: 'CrawleyBoroughCouncil', uprn: '100000000001' })).body.message).toBe('houseNumber: enter your USRN (the number for your street)');
    nextCheck();
    expect((await checkRaw({ councilId: 'CrawleyBoroughCouncil', uprn: '100000000001', houseNumber: '123456789' })).status).toBe(400);
    expect(lookups()).toHaveLength(0);
    nextCheck();
    expect((await check({ councilId: 'CrawleyBoroughCouncil', uprn: '100000000001', houseNumber: '10000001' })).body.ok).toBe(true);
    expect(lastArgs()).toEqual(['--number=10000001', '--uprn=100000000001', '--skip_get_url']);
  });

  it('Gloucester: postcode and UPRN, the browser helper first, and the house number never sent', async () => {
    await setUp();
    expect((await checkRaw({ councilId: 'GloucesterCityCouncil', postcode: MAN_PC, houseNumber: '111' })).body.message).toMatch(/^uprn: enter your UPRN/);
    nextCheck();
    // No browser helper: it says so in plain words and nothing is started.
    expect((await check({ councilId: 'GloucesterCityCouncil', postcode: MAN_PC, uprn: '100000000001' })).body).toMatchObject({ ok: false, failure: { reason: 'needs_browser' } });
    expect(lookups()).toHaveLength(0);
    await t.close();
    await setUp({ webdriver: 'http://selenium:4444' });
    expect((await check({ councilId: 'GloucesterCityCouncil', postcode: MAN_PC, uprn: '100000000001', houseNumber: '111' })).body.ok).toBe(true);
    expect(lastArgs()).toEqual(['--postcode=AA1 1AA', '--uprn=100000000001', '--skip_get_url', '--web_driver=http://selenium:4444']);
  });

  it('Tamworth: a nine-digit local reference; a UPRN-length number is refused', async () => {
    await setUp();
    expect((await checkRaw({ councilId: 'TamworthBoroughCouncil', uprn: '100000000001' })).body.message).toBe('uprn: the reference is exactly 9 digits');
    expect(lookups()).toHaveLength(0);
    nextCheck();
    expect((await check({ councilId: 'TamworthBoroughCouncil', uprn: '100000001' })).body.ok).toBe(true);
    expect(lastArgs()).toEqual(['--uprn=100000001', '--skip_get_url']);
  });

  it('Fenland: the chosen PremiseID goes straight through and a postcode is never sent or saved', async () => {
    await setUp();
    expect((await checkRaw({ councilId: 'FenlandDistrictCouncil', postcode: MAN_PC })).body.message).toBe('uprn: enter your Fenland property number');
    nextCheck();
    expect((await check({ councilId: 'FenlandDistrictCouncil', uprn: '10000', postcode: MAN_PC })).body.ok).toBe(true);
    expect(lastArgs()).toEqual(['--uprn=10000', '--skip_get_url']);
    const saved = await save({ councilId: 'FenlandDistrictCouncil', uprn: '10000', postcode: MAN_PC, createMissing: true });
    expect(saved.status).toBe(200);
    expect(saved.body.connection).toMatchObject({ councilId: 'FenlandDistrictCouncil', uprn: '10000', postcode: '', review: { state: 'ok', held: false } });
  });

  it('Newark and Sherwood: a confirmed property ID only; a postcode and house number can never reach the first-property fallback', async () => {
    await setUp();
    expect((await checkRaw({ councilId: 'NewarkAndSherwoodDC', postcode: MAN_PC, houseNumber: '3' })).body.message).toBe('uprn: enter your property ID');
    expect(lookups()).toHaveLength(0);
    nextCheck();
    expect((await check({ councilId: 'NewarkAndSherwoodDC', uprn: '100000000001', postcode: MAN_PC, houseNumber: '3' })).body.ok).toBe(true);
    expect(lastArgs()).toEqual(['--uprn=100000000001', '--skip_get_url']);
  });

  it('puts the reviewed rules, labels and the date of the review into the list the screen reads', async () => {
    await setUp({ webdriver: 'http://selenium:4444' });
    const list = (await t.api<CouncilListItem[]>('GET', '/api/bins/council/councils')).body;
    expect(list).toHaveLength(351);
    const reviewed = list.filter((c) => c.capability.review.level === 'reviewed').map((c) => c.id).sort();
    expect(reviewed).toEqual(['BlackpoolCouncil', 'CrawleyBoroughCouncil', 'FenlandDistrictCouncil', 'GloucesterCityCouncil', 'NewarkAndSherwoodDC', 'TamworthBoroughCouncil', 'WyreCouncil']);
    expect(list.filter((c) => c.addressSearch).map((c) => c.id)).toEqual(['WyreCouncil']); // only Wyre's live-checked address list is on
    expect(list.filter((c) => c.capability.support === 'live_verified').map((c) => c.id)).toEqual(['WyreCouncil']);
    expect(list.find((c) => c.id === 'WyreCouncil')!.capability.review).toMatchObject({ reviewedOn: '2026-12-20', against: '0.173.9', liveVerifiedOn: '2026-12-20' });
    expect(list.find((c) => c.id === 'GloucesterCityCouncil')!.capability.browser).toBe('required');
  });
});

/* ───────────────────────────── Address resolution ─────────────────────────── */

describe('council bins: finding the property is separate from fetching the dates', () => {
  const resolver = (over: Partial<AddressResolver> = {}): AddressResolver => ({
    id: 'fake',
    liveCheckedOn: '2026-12-20',
    kind: 'licensed-property-search',
    supplies: 'uprn',
    permitted: () => true,
    resolve: async () => [
      { id: '100000000001', label: '1 Example Road' },
      { id: 'not a uprn', label: 'Broken' },
      { id: '100000000002', label: '2 Example Road' },
      { id: '100000000001', label: 'Repeated' },
      { id: '1000000000012', label: 'Too long' },
    ],
    ...over,
  });
  const councilsNow = async () => (await t.api<CouncilListItem[]>('GET', '/api/bins/council/councils')).body;
  const search = (councilId: string) => t.api<any>('POST', '/api/bins/council/addresses', { councilId, postcode: 'aa11aa' });

  it('offers no address search while no permitted resolver exists, and refuses the request', async () => {
    await setUp();
    councilState(t.app).resolvers.length = 0; // the shipped Wyre list is tested on its own below
    expect((await councilsNow()).some((c) => c.addressSearch)).toBe(false);
    const res = await search('WyreCouncil');
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/can't be searched/);
  });

  it('does not offer a resolver that is not permitted here, or one that supplies the wrong kind of ID', async () => {
    await setUp({ webdriver: 'http://selenium:4444' });
    councilState(t.app).resolvers.length = 0; // the shipped Wyre list is tested on its own below
    const state = councilState(t.app);
    state.resolvers.push(resolver({ permitted: () => false }));
    expect((await councilsNow()).some((c) => c.addressSearch)).toBe(false);
    state.resolvers.length = 0;
    state.resolvers.push(resolver({ supplies: 'pid', kind: 'licensed-property-search' }));
    expect((await councilsNow()).find((c) => c.id === 'WyreCouncil')!.addressSearch).toBe(false);
    // A council that needs two references (Crawley) is not finished by an address list that supplies only one.
    state.resolvers.length = 0;
    state.resolvers.push(resolver());
    const now = await councilsNow();
    expect(now.find((c) => c.id === 'WyreCouncil')!.addressSearch).toBe(true);
    expect(now.find((c) => c.id === 'GloucesterCityCouncil')!.addressSearch).toBe(true);
    expect(now.find((c) => c.id === 'CrawleyBoroughCouncil')!.addressSearch).toBe(false);
    // A council's own number (a PID) is never filled from a national search.
    expect(now.find((c) => c.id === 'NewarkAndSherwoodDC')!.addressSearch).toBe(false);
    expect(now.find((c) => c.id === 'AberdeenCityCouncil')!.addressSearch).toBe(false);
  });

  it('lists only usable, de-duplicated IDs, and the helper fetches the dates for the one chosen, unchanged', async () => {
    await setUp();
    councilState(t.app).resolvers.length = 0; // the shipped Wyre list is tested on its own below
    councilState(t.app).resolvers.push(resolver());
    const found = await search('WyreCouncil');
    expect(found.status).toBe(200);
    expect(found.body).toEqual([
      { id: '100000000001', label: '1 Example Road' },
      { id: '100000000002', label: '2 Example Road' },
    ]);
    nextCheck();
    expect((await check({ councilId: 'WyreCouncil', uprn: found.body[1].id, addressLabel: found.body[1].label })).body.ok).toBe(true);
    expect(lastArgs()).toEqual(['--uprn=100000000002', '--skip_get_url']);
    // The picked ID is held to the same rule as a typed one.
    nextCheck();
    expect((await checkRaw({ councilId: 'WyreCouncil', uprn: 'not a uprn' })).status).toBe(400);
  });

  it('a council’s own address list can supply that council’s own number (Newark), and a failing resolver says why without saving anything', async () => {
    await setUp();
    councilState(t.app).resolvers.length = 0; // the shipped Wyre list is tested on its own below
    const state = councilState(t.app);
    state.resolvers.push(resolver({ kind: 'council-address-list', supplies: 'pid', councils: ['NewarkAndSherwoodDC'], resolve: async () => [{ id: '100000000009', label: 'A property' }] }));
    const list = await councilsNow();
    expect(list.filter((c) => c.addressSearch).map((c) => c.id)).toEqual(['NewarkAndSherwoodDC']);
    const found = await search('NewarkAndSherwoodDC');
    expect(found.body).toEqual([{ id: '100000000009', label: 'A property' }]);
    nextCheck();
    expect((await check({ councilId: 'NewarkAndSherwoodDC', uprn: found.body[0].id })).body.ok).toBe(true);

    state.resolvers.length = 0;
    state.resolvers.push(
      resolver({
        resolve: async () => {
          throw new LookupFailure('site', 'AA1 1AA https://secret.example/?uprn=100000000001');
        },
      }),
    );
    nextCheck();
    const failed = await search('WyreCouncil');
    expect(failed.status).toBe(502);
    expect(failed.body.error).toBe('council_site');
    expect(JSON.stringify(failed.body)).not.toMatch(/AA1|secret|100000000001/);
  });
});

/* ─────────────────────────────── Saved connections ───────────────────────────── */

describe('council bins: connections saved by earlier versions', () => {
  /** Save through the routes (so bins, mappings and dates are real), then make the saved row look like an older version's. */
  async function saved(row: Partial<Record<'council_id' | 'council_name' | 'postcode' | 'house_number' | 'uprn' | 'url', string>>) {
    expect((await save({ ...ABERDEEN, createMissing: true })).status).toBe(200);
    const sets = Object.keys(row).map((k) => `${k} = @${k}`);
    if (sets.length > 0) t.app.db.prepare(`UPDATE home_council SET ${sets.join(', ')} WHERE id = 1`).run(row);
  }

  it('refreshes a connection that is still safe, exactly as before', async () => {
    await setUp();
    await saved({});
    const before = await status();
    advance(DAY);
    expect(await tick()).toBe('refreshed');
    expect(lookups()).toHaveLength(2);
    expect((await status()).connection!.mappings).toEqual(before.connection!.mappings);
  });

  it('Crawley saved with its UPRN and USRN keeps refreshing with both', async () => {
    await setUp();
    await saved({ council_id: 'CrawleyBoroughCouncil', council_name: 'Crawley', uprn: '100000000001', house_number: '10000001' });
    const s = (await status()).connection!;
    expect(s).toMatchObject({ details: [{ label: 'UPRN', value: '100000000001' }, { label: 'USRN', value: '10000001' }], review: { state: 'ok', held: false } });
    advance(DAY);
    expect(await tick()).toBe('refreshed');
    expect(lastArgs()).toEqual(['--number=10000001', '--uprn=100000000001', '--skip_get_url']);
  });

  it('Blackpool saved with all three boxes now asks with the postcode and UPRN only', async () => {
    await setUp();
    await saved({ council_id: 'BlackpoolCouncil', council_name: 'Blackpool', postcode: MAN_PC, house_number: '61', uprn: '100000000001' });
    advance(DAY);
    expect(await tick()).toBe('refreshed');
    expect(lastArgs()).toEqual(['--postcode=AA1 1AA', '--uprn=100000000001', '--skip_get_url']);
  });

  it('Tamworth saved with a UPRN-length number keeps refreshing, and the household is asked to look', async () => {
    await setUp();
    await saved({ council_id: 'TamworthBoroughCouncil', council_name: 'Tamworth Borough', uprn: '100000000001' });
    expect((await status()).connection!.review).toMatchObject({ state: 'reconfirm', held: false });
    advance(DAY);
    expect(await tick()).toBe('refreshed');
    expect(lastArgs()).toEqual(['--uprn=100000000001', '--skip_get_url']);
  });

  it('Fenland saved with a postcode is not refreshed: the dates and bins stay, and nothing is asked', async () => {
    await setUp();
    await saved({ council_id: 'FenlandDistrictCouncil', council_name: 'Fenland', postcode: MAN_PC, uprn: '10000' });
    const before = (await status()).connection!;
    expect(before.review).toMatchObject({ state: 'reconfirm', held: true });
    const binsBefore = await allBins();
    const upcomingBefore = await upcoming();
    advance(DAY);
    const asked = lookups().length;
    expect(await tick()).toBe('failed');
    expect(lookups()).toHaveLength(asked); // the council was not asked
    const after = (await status()).connection!;
    expect(after.lastError).toMatchObject({ reason: 'reconfirm' });
    expect(after.collections).toEqual(before.collections);
    expect(after.mappings).toEqual(before.mappings);
    expect(await allBins()).toEqual(binsBefore);
    expect(await upcoming()).toEqual(upcomingBefore);
    // Choosing the property again clears the hold.
    const fixed = await save({ councilId: 'FenlandDistrictCouncil', uprn: '10000', createMissing: true });
    expect(fixed.status).toBe(200);
    expect(fixed.body.connection).toMatchObject({ postcode: '', review: { state: 'ok', held: false }, lastError: null });
  });

  it('Gloucester saved without a UPRN, and Wyre saved with a postcode as its UPRN, are held rather than guessed', async () => {
    await setUp({ webdriver: 'http://selenium:4444' });
    await saved({ council_id: 'GloucesterCityCouncil', council_name: 'Gloucester', postcode: MAN_PC, house_number: '111', uprn: '' });
    advance(DAY);
    expect(await tick()).toBe('failed');
    expect(lookups()).toHaveLength(1); // only the save's own check
    expect((await status()).connection).toMatchObject({ review: { held: true }, lastError: { reason: 'reconfirm' } });
    t.app.db.prepare("UPDATE home_council SET council_id = 'WyreCouncil', council_name = 'Wyre', postcode = '', house_number = '', uprn = 'AA11AA' WHERE id = 1").run();
    advance(7 * HOUR);
    expect(await tick()).toBe('failed');
    expect(lookups()).toHaveLength(1);
    expect((await status()).connection!.review.message).toMatch(/Your dates are unchanged/);
  });

  it('a failed look-up keeps the previous dates and mappings, and a failed re-save changes nothing', async () => {
    await setUp();
    await saved({});
    const before = (await status()).connection!;
    setScenario({ run: { exit: 1, stderr: TRACEBACK("requests.exceptions.ConnectionError: HTTPSConnectionPool(host='x', port=443)") } });
    advance(DAY);
    expect(await tick()).toBe('failed');
    const after = (await status()).connection!;
    expect(after.lastError).toMatchObject({ reason: 'site' });
    expect(after.collections).toEqual(before.collections);
    expect(after.mappings).toEqual(before.mappings);
    nextCheck();
    const refused = await save({ councilId: 'WyreCouncil', uprn: '100000000001' });
    expect(refused.status).toBe(502);
    expect((await status()).connection).toMatchObject({ councilId: 'AberdeenCityCouncil', mappings: before.mappings });
  });

  it('only the adult who checked can have that check reused by a save', async () => {
    await setUp();
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    expect((await check(ABERDEEN)).body.ok).toBe(true);
    expect(lookups()).toHaveLength(1);
    expect((await as(sam.cookie, 'PUT', '/api/bins/council', { ...ABERDEEN, createMissing: true })).status).toBe(200);
    expect(lookups()).toHaveLength(2); // asked again: the check belonged to someone else
    // Children and displays see neither the address nor the review detail.
    const child = await t.addMember({ name: 'Robin', role: 'child' });
    const seen = (await as(child.cookie, 'GET', '/api/bins/council')).body as CouncilStatusPlus;
    expect(seen.connection).toMatchObject({ uprn: '', details: [] });
    expect(seen.drift).toBeNull();
  });
});

/* ───────────────────────────── Nothing in logs ─────────────────────────────── */

describe('council bins: what reaches a log', () => {
  const SECRETS = ['AA9 9AA', 'AA99AA', '100000000099', 'Acorn Road', 'secret-council.example', 'pid=424242'];

  it('never contains the postcode, property number, street or web address, even when the helper’s error text does', async () => {
    const text = `ValueError: UPRN 100000000099 was not offered for postcode AA9 9AA at 12 Acorn Road. Gloucester returned 3 address(es); see https://secret-council.example/bins?pid=424242`;
    await setUp({ webdriver: 'http://selenium:4444', helper: { run: { exit: 1, stderr: TRACEBACK(text) } } });
    const seen: unknown[] = [];
    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) vi.spyOn(t.app.log, level).mockImplementation(((...a: unknown[]) => void seen.push(a)) as never);
    const res = await check({ councilId: 'GloucesterCityCouncil', postcode: 'AA9 9AA', uprn: '100000000099' });
    expect(res.body).toMatchObject({ ok: false, failure: { reason: 'address' } });
    expect(seen.length).toBeGreaterThan(0); // something was logged: the reason and the council, which is fine
    for (const secret of SECRETS) {
      expect(JSON.stringify(seen), secret).not.toContain(secret);
      expect(JSON.stringify(res.body), secret).not.toContain(secret);
    }
    expect(safeErrorSummary(TRACEBACK(text))).toBe('ValueError');
    expect(safeErrorSummary(TRACEBACK('requests.exceptions.HTTPError: 503 Server Error: Service Unavailable for url: https://secret-council.example/x'))).toBe('requests.exceptions.HTTPError HTTP 503');
    expect(safeErrorSummary('')).toBe('no readable error');
  });

  it('does not log a provider’s unexpected error text either', async () => {
    await setUp();
    const seen: unknown[] = [];
    vi.spyOn(t.app.log, 'warn').mockImplementation(((...a: unknown[]) => void seen.push(a)) as never);
    const state = councilState(t.app);
    state.resolvers.push({
      id: 'x',
      liveCheckedOn: '2026-12-20',
      kind: 'licensed-property-search',
      supplies: 'uprn',
      permitted: () => true,
      resolve: async () => {
        throw new TypeError('Failed to parse URL from https://secret-council.example/?postcode=AA9%209AA');
      },
    });
    nextCheck();
    expect((await t.api('POST', '/api/bins/council/addresses', { councilId: 'WyreCouncil', postcode: 'AA9 9AA' })).status).toBe(502);
    expect(JSON.stringify(seen)).not.toMatch(/secret-council|AA9/);
  });
});

/* ──────────────────────── Failure kinds and where it runs ─────────────────────── */

describe('council bins: telling failures apart', () => {
  it('names a rate limit, an outage, a changed page and a page with no dates differently', async () => {
    await setUp({
      helper: {
        byCouncil: {
          AberdeenCityCouncil: { exit: 1, stderr: TRACEBACK('requests.exceptions.HTTPError: 429 Client Error: Too Many Requests for url: https://example.gov.uk') },
          LeedsCityCouncil: { exit: 1, stderr: TRACEBACK('requests.exceptions.HTTPError: 503 Server Error: Service Unavailable for url: https://example.gov.uk') },
          ManchesterCityCouncil: { exit: 1, stderr: TRACEBACK("AttributeError: 'NoneType' object has no attribute 'find_all'") },
          BristolCityCouncil: { exit: 1, stderr: TRACEBACK('ValueError: No valid collection dates found in API response') },
        },
      },
    });
    const reason = async (body: Record<string, unknown>) => {
      nextCheck();
      const res = await check(body);
      return res.body.ok ? 'ok' : res.body.failure.reason;
    };
    expect(await reason(ABERDEEN)).toBe('rate_limit');
    expect(await reason({ councilId: 'LeedsCityCouncil', uprn: '1' })).toBe('site');
    expect(await reason({ councilId: 'ManchesterCityCouncil', uprn: '1' })).toBe('changed');
    expect(await reason({ councilId: 'BristolCityCouncil', uprn: '1' })).toBe('no_dates');
    const { failureMessage } = await import('./council/types.js');
    expect(failureMessage('rate_limit', 'Aberdeen City')).toBe("Aberdeen City's website asked Homewick to slow down. It will try again later.");
    expect(failureMessage('restricted', 'Aberdeen City')).toBe("Homewick can't look up bin days for Aberdeen City automatically. You can add them by hand.");
    expect(failureMessage('reconfirm', 'Aberdeen City')).toMatch(/choose your property again/);
  });

  it('on Homewick Cloud a missing helper is a restriction, not an install step', async () => {
    await setUp({ helper: null });
    expect((await check(ABERDEEN)).body).toMatchObject({ ok: false, failure: { reason: 'not_installed' } });
    (t.app.config as { cloud: unknown }).cloud = { installationId: '6f1c2a4e-1b2c-4d5e-8f90-123456789abc', licenceFile: 'x', statusFile: 'y' };
    nextCheck();
    expect((await check(ABERDEEN)).body).toMatchObject({ ok: false, failure: { reason: 'restricted' } });
    expect((await status()).hosting).toBe('cloud');
    expect((await save({ ...ABERDEEN, createMissing: true })).body).toMatchObject({ error: 'council_restricted' });
  });

  it('warns an admin when the installed helper’s list differs from the bundled one', async () => {
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-drift-'));
    try {
      const pkg = path.join(site, 'uk_bin_collection');
      fs.mkdirSync(path.join(pkg, 'tests'), { recursive: true });
      fs.mkdirSync(path.join(site, 'uk_bin_collection-9.9.9.dist-info'));
      const doc: Record<string, unknown> = {
        WyreCouncil: { wiki_name: 'Wyre', url: 'https://www.wyre.gov.uk/', postcode: 'AA1 1AA', skip_get_url: true },
        BrandNewCouncil: { wiki_name: 'Brand New', url: 'https://new.example.gov.uk', uprn: '1', skip_get_url: true },
      };
      for (let i = 0; i < 24; i++) doc[`Filler${i}Council`] = { wiki_name: `Filler ${i}`, url: 'https://filler.example.gov.uk', postcode: 'AA1 1AA' };
      fs.writeFileSync(path.join(pkg, 'tests', 'input.json'), JSON.stringify(doc));
      await setUp({ helper: { packageDir: pkg, run: { stdout: USUAL } } });
      const s = await status();
      expect(s.drift).toMatchObject({ bundledVersion: '0.173.9', installedVersion: '9.9.9', added: expect.arrayContaining(['BrandNewCouncil']), changed: ['WyreCouncil'], reviewedAffected: expect.arrayContaining(['WyreCouncil']) });
      expect(s.drift!.removed.length).toBe(350);
      // A drifted council keeps its reviewed rules (with the date and release they were read against); it is not silently re-derived.
      const wyre = (await t.api<CouncilListItem[]>('GET', '/api/bins/council/councils')).body.find((c) => c.id === 'WyreCouncil')!;
      expect(wyre.capability.review.level).toBe('reviewed');
    } finally {
      fs.rmSync(site, { recursive: true, force: true });
    }
  });
});

/* ──────────────────── Independence from the forecast and location ─────────────────── */

describe('council bins: weather, location and bins do not depend on each other', () => {
  const stubForecast = (works = true) => {
    const hours = Array.from({ length: 24 }, (_, h) => `2026-12-06T${String(h).padStart(2, '0')}:00`);
    const body = {
      utc_offset_seconds: 0,
      timezone: 'Europe/London',
      current: { time: '2026-12-06T14:15', temperature_2m: 8, apparent_temperature: 6, relative_humidity_2m: 80, weather_code: 61, wind_speed_10m: 17, is_day: 1 },
      hourly: { time: hours, temperature_2m: hours.map(() => 7), precipitation_probability: hours.map(() => 10), weather_code: hours.map(() => 3), is_day: hours.map(() => 1) },
      daily: {
        time: ['2026-12-06'],
        weather_code: [3],
        temperature_2m_max: [9],
        temperature_2m_min: [3],
        precipitation_probability_max: [20],
        precipitation_sum: [0.2],
        wind_speed_10m_max: [14],
        sunrise: ['2026-12-06T08:00'],
        sunset: ['2026-12-06T16:00'],
        uv_index_max: [0.8],
      },
    };
    const mock = vi.fn(async () => {
      if (!works) throw new TypeError('fetch failed');
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', mock);
    return mock;
  };
  const settings = async () => (await t.api<HouseholdSettings>('GET', '/api/settings')).body;
  const where = (s: HouseholdSettings) => ({ locationName: s.locationName, latitude: s.latitude, longitude: s.longitude, postcode: s.postcode });
  const forecast = async () => (await t.api<WeatherForecast>('GET', '/api/weather')).body;

  it('a failed council check, save or refresh never touches the saved location or the forecast', async () => {
    await setUp({ weather: true, helper: { run: { exit: 1, stderr: TRACEBACK('ValueError: Invalid UPRN. Please check the provided UPRN.') } } });
    stubForecast();
    const home = where(await settings());
    expect(home.locationName).toBe('Bristol');
    const w1 = await forecast();
    expect(w1.available).toBe(true);

    expect((await check(ABERDEEN)).body).toMatchObject({ ok: false });
    nextCheck();
    expect((await save({ ...ABERDEEN, createMissing: true })).status).toBe(502);
    expect((await t.api('POST', '/api/bins/council/refresh')).status).toBe(404);
    expect(where(await settings())).toEqual(home);
    const w2 = await forecast();
    expect(w2.available).toBe(true);
    expect(w2.locationName).toBe('Bristol');

    // Even with a saved connection that is failing every night.
    setScenario({ run: { stdout: USUAL } });
    nextCheck();
    expect((await save({ ...ABERDEEN, createMissing: true })).status).toBe(200);
    setScenario({ run: { exit: 1, stderr: TRACEBACK("requests.exceptions.ConnectionError: HTTPSConnectionPool(host='x', port=443)") } });
    advance(DAY);
    expect(await tick()).toBe('failed');
    expect(where(await settings())).toEqual(home);
    at(NOW);
    expect((await forecast()).available).toBe(true);
  });

  it('changing the forecast area never moves, refreshes or rewrites an existing bin connection', async () => {
    await setUp({ weather: true });
    stubForecast();
    expect((await save({ ...BURY, createMissing: true })).status).toBe(200);
    const before = (await status()).connection!;
    const asked = lookups().length;
    const moved = await t.api<HouseholdSettings>('PATCH', '/api/settings', { locationName: 'Leeds', latitude: 53.8, longitude: -1.55, postcode: 'AA2 2AA' });
    expect(moved.status).toBe(200);
    expect(where(await settings())).toEqual({ locationName: 'Leeds', latitude: 53.8, longitude: -1.55, postcode: 'AA2 2AA' });
    const after = (await status()).connection!;
    expect(after).toEqual(before);
    expect(after).toMatchObject({ postcode: 'BL9 0SW', houseNumber: '3' }); // the bin connection kept its own address
    expect(lookups()).toHaveLength(asked); // and nobody asked the council about the new area
    advance(DAY);
    expect(await tick()).toBe('refreshed');
    expect(lastArgs()).toEqual(expect.arrayContaining(['--postcode=BL9 0SW', '--number=3'])); // still the same property
    expect((await forecast()).locationName).toBe('Leeds');
  });

  it('bin look-ups keep working while the forecast provider is down', async () => {
    await setUp({ weather: true });
    stubForecast(false);
    expect((await forecast()).available).toBe(false);
    expect((await check(ABERDEEN)).body.ok).toBe(true);
    nextCheck();
    expect((await save({ ...ABERDEEN, createMissing: true })).status).toBe(200);
    advance(DAY);
    expect(await tick()).toBe('refreshed');
    expect((await upcoming()).length).toBeGreaterThan(0);
  });

  it('a household with no helper and an unsupported council can still set up and keep bins by hand', async () => {
    await setUp({ helper: null });
    expect((await check(ABERDEEN)).body).toMatchObject({ ok: false, failure: { reason: 'not_installed' } });
    const bin = await t.api<Bin>('POST', '/api/bins', { name: 'Black bin', color: '#263238', icon: '🗑️', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: '2026-12-10' });
    expect(bin.status).toBe(200);
    expect((await upcoming()).length).toBeGreaterThan(0);
    expect((await t.api('PATCH', '/api/settings', { locationName: 'Leeds', latitude: 53.8, longitude: -1.55 })).status).toBe(200);
  });

  it('on the Free edition the council routes are Plus, and bins by hand still work', async () => {
    await setUp({ edition: 'free', helper: null });
    for (const [method, url, body] of [
      ['GET', '/api/bins/council', undefined],
      ['POST', '/api/bins/council/check', ABERDEEN],
      ['PUT', '/api/bins/council', { ...ABERDEEN, createMissing: true }],
      ['POST', '/api/bins/council/addresses', { councilId: 'WyreCouncil', postcode: MAN_PC }],
    ] as const) {
      const res = await t.api<any>(method, url, body);
      expect([method, url, res.status, res.body.error]).toEqual([method, url, 403, 'plus_required']);
    }
    expect(lookups()).toHaveLength(0);
    const bin = await t.api<Bin>('POST', '/api/bins', { name: 'Black bin', color: '#263238', icon: '🗑️', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: '2026-12-10' });
    expect(bin.status).toBe(200);
    expect((await upcoming()).length).toBeGreaterThan(0);
  });
});

/* ───────────────── Postcode first: the council, then the address list ───────────────── */

describe('council bins: finding the council from a postcode', () => {
  const identify = (postcode: string, body: Record<string, unknown> = {}) => t.api<any>('POST', '/api/bins/council/identify', { postcode, ...body });
  /** postcodes.io's shape: the district code is what is used, never the county or the name. */
  const answer = (code: string | null, name = 'Somewhere') =>
    new Response(JSON.stringify({ status: 200, result: { postcode: 'AA1 1AA', admin_district: name, admin_county: 'A County', codes: code ? { admin_district: code, admin_county: 'E10000999' } : {} } }), { status: 200 });
  const stub = (fn: (url: string) => Response | Promise<Response>) => {
    const mock = vi.fn(async (input: unknown) => fn(String(input)));
    vi.stubGlobal('fetch', mock);
    return mock;
  };
  const hosts = (mock: ReturnType<typeof stub>) => mock.mock.calls.map((c) => new URL(String(c[0])).hostname);

  it('finds the one council that serves the postcode, and asks only the postcode service', async () => {
    await setUp();
    const mock = stub(() => answer('E07000128', 'Wyre'));
    const res = await identify('aa11aa');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ outcome: 'found', postcode: 'AA1 1AA', areaName: 'Wyre', councils: [{ id: 'WyreCouncil', name: 'Wyre' }] });
    expect(hosts(mock)).toEqual(['api.postcodes.io']);
    expect(String(mock.mock.calls[0][0])).toBe('https://api.postcodes.io/postcodes/AA1%201AA');
  });

  it('says "several" when the list has two entries for one district, and never guesses a district from a county', async () => {
    await setUp();
    stub(() => answer('E09000009', 'Ealing'));
    const several = await identify('AA1 1AA');
    expect(several.body.outcome).toBe('several');
    expect(several.body.councils.map((c: { id: string }) => c.id).sort()).toEqual(['EalingCouncil', 'LondonBoroughEaling']);
    // A reply with only a county code, or no code, is not turned into a council.
    stub(() => new Response(JSON.stringify({ result: { admin_county: 'A County', codes: { admin_county: 'E10000999' } } }), { status: 200 }));
    expect((await identify('AA1 1AA')).body).toMatchObject({ outcome: 'not_found', councils: [] });
  });

  it('a council that needs a browser is found only where the helper has one', async () => {
    await setUp();
    stub(() => answer('E07000224', 'Arun'));
    const without = (await identify('AA1 1AA')).body;
    expect(without).toMatchObject({ outcome: 'not_in_list', councils: [] });
    expect(without.message).toBeTruthy();
    await t.close();
    await setUp({ webdriver: 'http://selenium:4444' });
    stub(() => answer('E07000224', 'Arun'));
    expect((await identify('AA1 1AA')).body).toMatchObject({ outcome: 'found', councils: [{ id: 'ArunCouncil' }] });
  });

  it('tells "not in the list", "not found", "unavailable" and a bad postcode apart', async () => {
    await setUp();
    stub(() => answer('E07000998', 'Elsewhere'));
    expect((await identify('AA1 1AA')).body).toMatchObject({ outcome: 'not_in_list', areaName: 'Elsewhere', councils: [] });
    stub(() => new Response('{}', { status: 404 }));
    expect((await identify('AA1 1AA')).body.outcome).toBe('not_found');
    stub(() => new Response('oops', { status: 503 }));
    expect((await identify('AA1 1AA')).body.outcome).toBe('unavailable');
    stub(() => {
      throw new TypeError('fetch failed');
    });
    expect((await identify('AA1 1AA')).body.outcome).toBe('unavailable');
    const mock = stub(() => answer('E07000128'));
    expect((await identify('not a postcode')).status).toBe(400);
    expect((await identify('')).status).toBe(400);
    expect(mock).not.toHaveBeenCalled();
  });

  it('says so when postcode search is switched off, and never sends a Northern Ireland postcode', async () => {
    await setUp();
    const mock = stub(() => answer('E07000128'));
    expect((await identify('BT1 1AA')).body).toMatchObject({ outcome: 'northern_ireland', councils: [] });
    expect(mock).not.toHaveBeenCalled();
    expect((await t.api('PATCH', '/api/admin/providers/postcodes-io', { enabled: false })).status).toBe(200);
    expect((await identify('AA1 1AA')).body.outcome).toBe('disabled');
    expect(mock).not.toHaveBeenCalled();
  });

  it('asks the postcode service a few times a minute at most', async () => {
    await setUp();
    const mock = stub(() => answer('E07000128', 'Wyre'));
    for (let i = 0; i < 10; i++) expect((await identify('AA1 1AA')).status).toBe(200);
    const more = await identify('AA1 1AA');
    expect([more.status, more.body.error]).toEqual([429, 'slow_down']);
    expect(mock).toHaveBeenCalledTimes(10);
    advance(MINUTE + 1);
    expect((await identify('AA1 1AA')).status).toBe(200);
  });

  it('is for adults on Plus only, and writes nothing about the household', async () => {
    await setUp();
    const mock = stub(() => answer('E07000128', 'Wyre'));
    const child = await t.addMember({ name: 'Robin', role: 'child' });
    expect((await as(child.cookie, 'POST', '/api/bins/council/identify', { postcode: 'AA1 1AA' })).status).toBe(403);
    expect((await as(await displayCookie(), 'POST', '/api/bins/council/identify', { postcode: 'AA1 1AA' })).status).toBe(403);
    expect((await t.app.inject({ method: 'POST', url: '/api/bins/council/identify', payload: { postcode: 'AA1 1AA' } })).statusCode).toBe(401);
    expect(mock).not.toHaveBeenCalled();
    const before = await t.api<HouseholdSettings>('GET', '/api/settings');
    expect((await identify('AA1 1AA')).status).toBe(200);
    expect((await t.api<HouseholdSettings>('GET', '/api/settings')).body).toEqual(before.body);
  });

  it('is Plus: on the Free edition it is refused before anything is sent', async () => {
    await setUp({ edition: 'free', helper: null });
    const mock = stub(() => answer('E07000128'));
    const res = await identify('AA1 1AA');
    expect([res.status, res.body.error]).toEqual([403, 'plus_required']);
    expect(mock).not.toHaveBeenCalled();
  });

  it('logs only the kind of error, never the postcode or the provider reply', async () => {
    await setUp();
    const seen: unknown[] = [];
    vi.spyOn(t.app.log, 'warn').mockImplementation(((...a: unknown[]) => void seen.push(a)) as never);
    vi.spyOn(t.app.log, 'info').mockImplementation(((...a: unknown[]) => void seen.push(a)) as never);
    stub(() => {
      throw new TypeError('Failed to parse https://api.postcodes.io/postcodes/AA9%209AA secret-reply');
    });
    expect((await identify('AA9 9AA')).body.outcome).toBe('unavailable');
    expect(JSON.stringify(seen)).not.toMatch(/AA9|secret-reply/);
  });
});

describe('council bins: Wyre’s own address list', () => {
  const WYRE_REPLY = [
    { uprn: '100000000001', label: '1 Acorn Road, Examplebury' },
    { uprn: '100000000002', label: '2 Acorn Road, Examplebury' },
  ];
  const reply = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  const stub = (fn: (url: string, init?: RequestInit) => Response | Promise<Response>) => {
    const mock = vi.fn(async (input: unknown, init?: RequestInit) => fn(String(input), init));
    vi.stubGlobal('fetch', mock);
    return mock;
  };
  const search = (postcode = 'fy6 0aa') => t.api<any>('POST', '/api/bins/council/addresses', { councilId: 'WyreCouncil', postcode });
  const wyre = async () => (await t.api<CouncilListItem[]>('GET', '/api/bins/council/councils')).body.find((c) => c.id === 'WyreCouncil')!;

  it('is on, and lists the addresses exactly as the council gives them, asking only www.wyre.gov.uk', async () => {
    await setUp();
    expect((await wyre()).addressSearch).toBe(true);
    const mock = stub(() => reply(WYRE_REPLY));
    const res = await search();
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { id: '100000000001', label: '1 Acorn Road, Examplebury' },
      { id: '100000000002', label: '2 Acorn Road, Examplebury' },
    ]);
    expect(mock).toHaveBeenCalledTimes(1);
    const [url, init] = mock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://www.wyre.gov.uk/singlepoint_ajax/FY6%200AA');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('x-requested-with')).toBe('XMLHttpRequest');
    // Picking one goes through the same check as a typed number.
    nextCheck();
    expect((await check({ councilId: 'WyreCouncil', uprn: res.body[1].id, addressLabel: res.body[1].label })).body.ok).toBe(true);
    expect(lastArgs()).toEqual(['--uprn=100000000002', '--skip_get_url']);
  });

  it('accepts a sparse, numbered address map and keeps each label with its own id', async () => {
    await setUp();
    stub(() => reply({ 4: WYRE_REPLY[1], 1: WYRE_REPLY[0] }));
    const result = await search();
    expect(result.status).toBe(200);
    expect(result.body).toEqual(WYRE_REPLY.map(({ uprn, label }) => ({ id: uprn, label })));
  });

  it('an empty list is an empty answer; anything unexpected is "changed", never a guess', async () => {
    await setUp();
    stub(() => reply([]));
    expect((await search()).body).toEqual([]);
    const bad: [string, unknown][] = [
      ['an object', { uprn: '100000000001', label: 'x' }],
      ['an empty object', {}],
      ['a mixed map', { 1: WYRE_REPLY[0], error: WYRE_REPLY[1] }],
      ['a bad numbered row', { 4: { uprn: 'abc', label: 'Invalid' } }],
      ['too many numbered rows', Object.fromEntries(Array.from({ length: 301 }, (_, i) => [i, WYRE_REPLY[0]]))],
      ['not json', 'oops <html>'],
      ['an extra key', [{ uprn: '100000000001', label: 'x', other: 1 }]],
      ['a missing label', [{ uprn: '100000000001' }]],
      ['a letter in the id', [{ uprn: '10000000000a', label: 'x' }]],
      ['an id too long', [{ uprn: '1000000000001', label: 'x' }]],
      ['an empty id', [{ uprn: '', label: 'x' }]],
      ['a label with a line break', [{ uprn: '100000000001', label: 'x\ny' }]],
      ['a label too long', [{ uprn: '100000000001', label: 'x'.repeat(200) }]],
      ['a label that is a number', [{ uprn: '100000000001', label: 5 }]],
      ['too many addresses', Array.from({ length: 301 }, (_, i) => ({ uprn: String(100000000000 + i), label: `${i} Acorn Road` }))],
    ];
    for (const [what, body] of bad) {
      nextCheck();
      stub(() => reply(body));
      const res = await search();
      expect([what, res.status, res.body.error]).toEqual([what, 502, 'council_changed']);
    }
  });

  it('stops reading a reply that is far too long', async () => {
    await setUp();
    let pulled = 0;
    stub(
      () =>
        new Response(
          new ReadableStream({
            pull(c) {
              if (++pulled > 100) c.close();
              else c.enqueue(new TextEncoder().encode('x'.repeat(100_000)));
            },
          }),
        ),
    );
    expect((await search()).body.error).toBe('council_changed');
    expect(pulled).toBeLessThan(30); // about 1.2 MB of the 10 on offer
  });

  it('says what went wrong for an HTTP error and a timeout, with no retry', async () => {
    await setUp();
    let mock = stub(() => reply('boom', 500));
    expect((await search()).body.error).toBe('council_site');
    expect(mock).toHaveBeenCalledTimes(1);
    nextCheck();
    mock = stub(() => reply('slow down', 429));
    expect((await search()).body.error).toBe('council_rate_limit');
    nextCheck();
    mock = stub(() => {
      throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    });
    expect((await search()).body.error).toBe('council_timeout');
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('logs nothing private when it fails', async () => {
    await setUp();
    const seen: unknown[] = [];
    vi.spyOn(t.app.log, 'warn').mockImplementation(((...a: unknown[]) => void seen.push(a)) as never);
    stub(() => {
      throw new TypeError('Failed to parse https://www.wyre.gov.uk/singlepoint_ajax/FY6%200AA 100000000001');
    });
    expect((await search()).status).toBe(502);
    expect(JSON.stringify(seen)).not.toMatch(/FY6|100000000001|singlepoint/);
  });

  it('is adult-only and Plus-only, and leaves the location and the weather settings alone', async () => {
    await setUp();
    const mock = stub(() => reply(WYRE_REPLY));
    const child = await t.addMember({ name: 'Robin', role: 'child' });
    expect((await as(child.cookie, 'POST', '/api/bins/council/addresses', { councilId: 'WyreCouncil', postcode: 'FY6 0AA' })).status).toBe(403);
    expect(mock).not.toHaveBeenCalled();
    const before = (await t.api<HouseholdSettings>('GET', '/api/settings')).body;
    expect((await search()).status).toBe(200);
    expect((await t.api<HouseholdSettings>('GET', '/api/settings')).body).toEqual(before);
  });

  it('a resolver that has only been built from the helper’s source stays off, whatever else is true of it', async () => {
    await setUp();
    const state = councilState(t.app);
    state.resolvers.length = 0;
    state.resolvers.push({
      id: 'gated',
      kind: 'council-address-list',
      supplies: 'uprn',
      councils: ['WyreCouncil'],
      liveCheckedOn: null,
      permitted: () => true,
      resolve: async () => [{ id: '100000000001', label: '1 Acorn Road' }],
    });
    expect((await wyre()).addressSearch).toBe(false);
    const res = await search();
    expect(res.status).toBe(400);
  });
});

describe('council bins: address lists built from the helper’s source stay off until live-checked', () => {
  const ctxWith = (fn: (url: string, init?: RequestInit) => Response) => {
    const calls: { url: string; init?: RequestInit }[] = [];
    return {
      calls,
      ctx: {
        cloud: false,
        fetch: async (url: string, init?: RequestInit) => {
          calls.push({ url, init });
          return fn(url, init);
        },
      },
    };
  };
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
  const byId = (id: string) => gatedResolvers.find((r) => r.id === id)!;

  it('ships six, each switched off, and none is offered or answers', async () => {
    expect(gatedResolvers.map((r) => r.councils?.[0])).toEqual(['FenlandDistrictCouncil', 'NewarkAndSherwoodDC', 'MalvernHillsDC', 'StratfordUponAvonCouncil', 'HaringeyCouncil', 'DoverDistrictCouncil']);
    expect(gatedResolvers.every((r) => r.liveCheckedOn === null && r.kind === 'council-address-list')).toBe(true);
    expect(builtinResolvers.filter((r) => r.liveCheckedOn !== null).map((r) => r.id)).toEqual(['wyre-singlepoint']);
    await setUp();
    const list = (await t.api<CouncilListItem[]>('GET', '/api/bins/council/councils')).body;
    expect(list.filter((c) => c.addressSearch).map((c) => c.id)).toEqual(['WyreCouncil']);
    for (const id of ['FenlandDistrictCouncil', 'NewarkAndSherwoodDC', 'MalvernHillsDC', 'StratfordUponAvonCouncil', 'HaringeyCouncil', 'DoverDistrictCouncil']) {
      const res = await t.api<any>('POST', '/api/bins/council/addresses', { councilId: id, postcode: 'AA1 1AA' });
      expect([id, res.status]).toEqual([id, 400]);
    }
  });

  it('Fenland: the council’s own property number from its list', async () => {
    const { ctx, calls } = ctxWith(() => json([{ PremiseID: 10001, Address1: '1 Acorn Road', Address2: 'Exampleton\u0000', Street: '' }, { PremiseID: '10002', Address1: '2 Acorn Road' }]));
    expect(await byId('fenland-getaddress').resolve('AA1 1AA', ctx)).toEqual([
      { id: '10001', label: '1 Acorn Road, Exampleton' },
      { id: '10002', label: '2 Acorn Road' },
    ]);
    expect(calls.map((c) => c.url)).toEqual(['https://bins.azurewebsites.net/api/getaddress?postcode=AA1%201AA']);
  });

  it('Malvern Hills, Stratford, Haringey and Dover: UPRNs from the council’s list, asking only that council’s host', async () => {
    const cases: [string, unknown, string, string][] = [
      ['malvern-hills-postcode', { jArray: [{ UPRN: '100000000001', Address_Short: '1 Acorn Road' }] }, 'swict.malvernhills.gov.uk', '1 Acorn Road'],
      ['stratford-postcode', { data: [{ uprn: 100000000001, fullAddress: '1 Acorn Road, Exampleton' }] }, 'api.stratford.gov.uk', '1 Acorn Road, Exampleton'],
      ['haringey-property-search', { data: [{ uprn: '100000000001', name: '1 Acorn Road', id: 'p1' }] }, 'wastecollections.haringey.gov.uk', '1 Acorn Road'],
      ['dover-property-search', { data: [{ uprn: '100000000001', name: '1 Acorn Road', id: 'p1' }] }, 'portal.waste.dover.gov.uk', '1 Acorn Road'],
    ];
    for (const [id, body, host, label] of cases) {
      const { ctx, calls } = ctxWith(() => json(body));
      expect(await byId(id).resolve('AA1 1AA', ctx)).toEqual([{ id: '100000000001', label }]);
      expect(calls.map((c) => new URL(c.url).hostname)).toEqual([host]);
    }
    // The property-search councils are asked with a JSON body naming the postcode.
    const { ctx, calls } = ctxWith(() => json({ data: [] }));
    await byId('haringey-property-search').resolve('AA1 1AA', ctx);
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ councilId: '45', searchQuery: 'AA1 1AA' });
  });

  it('Newark and Sherwood: reads the form tokens, then the property IDs from the links', async () => {
    const page = '<form><input type="hidden" name="a" id="__VIEWSTATE" value="vs+/=" /><input id="__VIEWSTATEGENERATOR" value="gen"><input value="ev" id="__EVENTVALIDATION"></form>';
    const answer = '<a href="collection.aspx?pid=100000009">1 Acorn Road, <b>Exampleton</b></a><a href="/other">Not an address</a><a href="collection.aspx?pid=100000010&amp;x=1">2 Acorn Road</a>';
    const { ctx, calls } = ctxWith((_u, init) => new Response(init?.method === 'POST' ? answer : page, { status: 200 }));
    expect(await byId('newark-sherwood-search').resolve('AA1 1AA', ctx)).toEqual([
      { id: '100000009', label: '1 Acorn Road, Exampleton' },
      { id: '100000010', label: '2 Acorn Road' },
    ]);
    expect(calls.map((c) => new URL(c.url).hostname)).toEqual(['app.newark-sherwooddc.gov.uk', 'app.newark-sherwooddc.gov.uk']);
    const sent = new URLSearchParams(String(calls[1].init?.body));
    expect(sent.get('__VIEWSTATE')).toBe('vs+/=');
    expect(sent.get('ctl00$MainContent$TextBoxSearch')).toBe('AA1 1AA');
    // A page without the tokens is "changed", not a guess.
    const bad = ctxWith(() => new Response('<html></html>', { status: 200 }));
    await expect(byId('newark-sherwood-search').resolve('AA1 1AA', bad.ctx)).rejects.toMatchObject({ reason: 'changed' });
  });

  it('each refuses a reply that is not in the documented shape', async () => {
    for (const r of gatedResolvers.filter((x) => x.id !== 'newark-sherwood-search')) {
      for (const body of [{ nope: 1 }, [{ uprn: 'x' }], 'text']) {
        const { ctx } = ctxWith(() => json(body));
        await expect(r.resolve('AA1 1AA', ctx)).rejects.toBeInstanceOf(LookupFailure);
      }
    }
  });
});
