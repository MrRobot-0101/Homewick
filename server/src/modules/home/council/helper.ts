/**
 * The optional council helper: the community-maintained Python package
 * uk-bin-collection (MIT, © Robert Bradley,
 * https://github.com/robbrad/UKBinCollectionData), run as a child process.
 *
 * What Homewick relies on, read from the package's source (0.173.9):
 *
 *  - `uk_bin_collection/uk_bin_collection/collect_data.py` — the program.
 *    Positional `module` (the council's class file name) and `URL`; options
 *    `-p/--postcode`, `-n/--number`, `-u/--uprn`, `-s/--skip_get_url`,
 *    `-w/--web_driver`. It ends with `print(app.run())`.
 *  - `get_bin_data.py` — `output_json` is `json.dumps(bin_data_dict,
 *    sort_keys=False, indent=4)`, so stdout carries
 *    `{ "bins": [ { "type": "...", "collectionDate": "DD/MM/YYYY" } ] }`
 *    (`common.py`: `date_format = "%d/%m/%Y"`; `tests/output.schema` agrees).
 *    Logging goes to a StreamHandler, i.e. stderr — but council classes and
 *    `common.py` also `print()` now and then, so stdout can have other lines
 *    before the JSON.
 *  - Failure is an uncaught Python exception: a traceback on stderr and exit
 *    status 1 (2 for a bad command line). There is no error JSON.
 *
 * How it is run here:
 *
 *  - never through a shell: the program and its arguments go to `spawn` as an
 *    array. (`spawn`, not `execFile`: only `spawn` honours `detached`, which is
 *    what makes the child a process-group leader so the whole tree — a browser
 *    driver, say — can be stopped on timeout.)
 *  - `module` must be a council from the list and match /^[A-Za-z0-9_]+$/
 *    (collect_data.py passes it straight to `importlib.import_module`), the
 *    URL must be http(s), and every other value travels as `--name=value`, so
 *    one that starts with "-" cannot be read as a switch;
 *  - the child gets PATH, HOME, TMPDIR, LANG and TZ and nothing else — none of
 *    Homewick's keys — and an empty temporary folder as its working directory,
 *    its HOME and its temporary folder;
 *  - on Linux it is started by `server/council-helper/launch.py`, which first
 *    gives up access to everything but Python, the helper's packages and that
 *    temporary folder (Landlock). The helper runs as the same user as Homewick,
 *    so without this it could read the database, and Homewick's own environment
 *    through /proc. Where the kernel has no Landlock, or one too old to stop
 *    files being emptied (before Linux 6.2), the helper still runs and the log
 *    says so, unless COUNCIL_BINS_REQUIRE_ISOLATION=1;
 *  - it is stopped after `COUNCIL_BINS_TIMEOUT_MS`, and if it prints more than
 *    a few megabytes.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { CouncilFailureReason } from '@homewick/shared';
import { COUNCIL_ID, helperUrl, type CouncilEntry } from './list.js';
import { LookupFailure, safeErrorSummary, type LookupDetails, type RawCollection } from './types.js';
import { dataProxyEnv } from '../../../core/data-proxy.js';
import { networkGuardActive } from '../../../core/demo.js';

export const HELPER_MODULE = 'uk_bin_collection.uk_bin_collection.collect_data';

/** Where the Docker image puts the helper (see the Dockerfile's COUNCIL_BINS build argument). */
export const DOCKER_HELPER_PYTHON = '/opt/council-bins/bin/python';

/** Shuts the helper away from the household's data, then becomes it. */
export const LAUNCHER = fileURLToPath(new URL('../../../../council-helper/launch.py', import.meta.url));

/** The launcher's exit status when it was told to insist on isolation and could not have it. */
const EXIT_NOT_ISOLATED = 77;

/**
 * Is the package there? `find_spec` on a top-level name only searches the
 * path — it does not import (run) the package. The folder it prints lets us
 * read the package's council list and version straight from disk.
 */
export const PROBE_SCRIPT =
  "import importlib.util,sys; s=importlib.util.find_spec('uk_bin_collection'); " +
  "print(next(iter(s.submodule_search_locations or []), '') if s else ''); sys.exit(0 if s else 1)";

const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const KEEP_STDERR_BYTES = 64 * 1024;
/** Looking for the document among other lines: only this much of the end is searched, and only so much parsed in all. */
const SEARCH_TAIL_CHARS = 1024 * 1024;
const SEARCH_PARSE_CHARS = 16 * 1024 * 1024;
/** How long a stopped run may take to close before it is given up on. */
const STOP_GRACE_MS = 2_000;
const PROBE_TIMEOUT_MS = 20_000;

export interface HelperSettings {
  /** COUNCIL_BINS_PYTHON; '' = try the Docker location, then python3. */
  python: string;
  /** COUNCIL_BINS_WEBDRIVER; '' = no browser helper. */
  webdriver: string;
  timeoutMs: number;
  /** Files and folders the helper must never reach, wherever its Python is installed (the data and backup folders). */
  hide?: string[];
  /** COUNCIL_BINS_REQUIRE_ISOLATION: do not run the helper at all where it cannot be fully shut away. */
  requireIsolation?: boolean;
}

export interface HelperProbe {
  available: boolean;
  /** The Python that has the package. */
  python: string | null;
  version: string | null;
  /** The package's own council list on disk, when it could be located. */
  inputJson: string | null;
  checkedAt: number;
}

export interface Helper {
  /** Is the helper installed? Cached; `force` looks again. */
  probe(force?: boolean): Promise<HelperProbe>;
  /** The browser helper address, or null when none (or nothing usable) is configured. */
  webdriver(): string | null;
  /** Look a council up. Resolves the rows the helper printed; rejects with a `LookupFailure`. */
  run(council: CouncilEntry, details: LookupDetails, timezone: string): Promise<RawCollection[]>;
  /** Stop anything still running (server shutdown). */
  close(): void;
}

/* ───────────────────────────────── Arguments ───────────────────────────────── */

/**
 * The exact argument list for one lookup. Throws a `LookupFailure('changed')`
 * if the council id or the address could be anything other than plain data.
 */
export function buildHelperArgs(council: CouncilEntry, details: LookupDetails, webdriver: string | null): string[] {
  if (!COUNCIL_ID.test(council.id)) throw new LookupFailure('unknown_council', 'council id is not a plain name');
  const url = helperUrl(council, details);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new LookupFailure('address', 'no usable web address');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new LookupFailure('address', 'web address is not http(s)');

  const args = ['-m', HELPER_MODULE, council.id, url];
  if (council.fields.postcode && details.postcode) args.push(`--postcode=${details.postcode}`);
  if (council.fields.houseNumber && details.houseNumber) args.push(`--number=${details.houseNumber}`);
  if (council.fields.uprn && details.uprn) args.push(`--uprn=${details.uprn}`);
  if (council.skipGetUrl) args.push('--skip_get_url');
  if (council.needsBrowser && webdriver) args.push(`--web_driver=${webdriver}`);
  return args;
}

/**
 * PATH, HOME, TMPDIR, LANG, TZ — and nothing else of the server's environment, except the data relay when one is set
 * (HOMEWICK_DATA_PROXY, Homewick Cloud): then `HTTPS_PROXY`/`https_proxy`, which Python `requests` honours, with
 * `NO_PROXY` keeping the browser helper (`webdriver`) and loopback direct.
 */
export function helperEnv(home: string, timezone: string, webdriver: string | null = null): NodeJS.ProcessEnv {
  let browserHost = '';
  try {
    browserHost = webdriver ? new URL(webdriver).hostname.replace(/^\[|\]$/g, '') : '';
  } catch {
    /* not an address: nothing to keep direct */
  }
  return {
    PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: home,
    TMPDIR: home,
    LANG: 'C.UTF-8',
    TZ: timezone || 'Europe/London',
    ...dataProxyEnv([browserHost]),
  };
}

/* ────────────────────────────────── Output ─────────────────────────────────── */

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function binsOf(doc: unknown): RawCollection[] | null {
  if (!isRecord(doc) || !Array.isArray(doc.bins)) return null;
  return doc.bins.filter(isRecord).map((b) => ({ type: b.type, date: b.collectionDate }));
}

/**
 * The rows in the helper's stdout, or null when there is no `{"bins": [...]}`
 * document in it. Other lines (progress messages, warnings) may come before
 * or after the JSON; the last complete document wins.
 */
export function parseHelperOutput(stdout: string): RawCollection[] | null {
  const text = stdout.replace(/^﻿/, '').trim();
  if (!text) return null;
  try {
    const whole = binsOf(JSON.parse(text));
    if (whole) return whole;
  } catch {
    /* not pure JSON: look for the document inside */
  }
  // Candidate starts: every "{" that opens a line, then every '{"bins"' anywhere. Latest first.
  const tail = text.slice(-SEARCH_TAIL_CHARS);
  const starts = new Set<number>();
  for (const m of tail.matchAll(/^[ \t]*\{/gm)) starts.add(m.index + m[0].length - 1);
  for (const m of tail.matchAll(/\{\s*"bins"\s*:/g)) starts.add(m.index);
  const ends: number[] = [];
  for (let i = tail.lastIndexOf('}'); i >= 0 && ends.length < 40; i = i === 0 ? -1 : tail.lastIndexOf('}', i - 1)) ends.push(i);
  let left = SEARCH_PARSE_CHARS;
  for (const start of [...starts].sort((a, b) => b - a).slice(0, 40)) {
    for (const end of ends) {
      if (end <= start) break;
      left -= end + 1 - start;
      if (left < 0) return null;
      try {
        const bins = binsOf(JSON.parse(tail.slice(start, end + 1)));
        if (bins) return bins;
      } catch {
        /* keep looking */
      }
    }
  }
  return null;
}

/**
 * Why a run that exited non-zero failed, from what it wrote. The helper has no
 * error codes — only Python tracebacks — so this goes by the exception text.
 */
export function classifyHelperFailure(output: string, council: Pick<CouncilEntry, 'id' | 'needsBrowser'>, browserConfigured: boolean): CouncilFailureReason {
  const text = output.slice(-8000);
  const missing = /No module named '?([A-Za-z0-9_.]+)'?/.exec(text);
  if (missing) return missing[1] === council.id ? 'unknown_council' : 'not_installed';
  if (/unrecognized arguments|the following arguments are required|usage: .*collect_data/i.test(text)) return 'changed';

  if (
    /SessionNotCreatedException|Failed to create WebDriver|Unable to obtain driver|cannot find Chrome binary|chrome not reachable|ChromeDriverManager|webdriver_manager|DevToolsActivePort|Could not reach host|MaxRetryError[^\n]*(?:\/session|:4444|wd\/hub)|(?:ConnectionRefused|NewConnection)Error[^\n]*:4444/i.test(
      text,
    )
  ) {
    return council.needsBrowser && !browserConfigured ? 'needs_browser' : 'browser';
  }
  if (
    /Invalid UPRN|Invalid USRN|Invalid house number|Invalid postcode|Postcode not found|postcode (?:is )?(?:not (?:found|valid|recognised)|invalid)|address(?:es)? (?:was |were )?not found|no address(?:es)? (?:found|match)|(?:could not|couldn't|unable to|cannot|failed to) (?:find|locate|match)[^\n]{0,40}(?:address|property|postcode|uprn|house)|no matching (?:address|property)|was not offered for postcode|has no collection information for|requires a (?:UPRN|postcode|house)/i.test(
      text,
    )
  ) {
    return 'address';
  }
  // The server's own way out (the data relay on Homewick Cloud) would not carry the request: not the council's fault,
  // and not something the household can fix by trying again.
  if (/ProxyError|Tunnel connection failed|Cannot connect to proxy/i.test(text)) return 'restricted';
  // The site asked to be asked less often: its own reason, not an outage.
  if (/\b429\b[^\n]{0,30}(?:Error|Too Many)|(?:status(?: code)?|HTTP)\W{0,3}429\b|Too Many Requests|rate[ -]?limit/i.test(text)) return 'rate_limit';
  if (/(?:Client Error|HTTPError)[^\n]*\b(?:401|403|404|410)\b|\b(?:401|403|404|410) Client Error/i.test(text)) return 'changed';
  if (
    /ConnectionError|ConnectTimeout|ReadTimeout|MaxRetryError|NameResolutionError|NewConnectionError|Temporary failure in name resolution|Name or service not known|SSLError|ConnectionResetError|RemoteDisconnected|ChunkedEncodingError|TimeoutError|timed out|Connection refused|\b5\d\d (?:Client|Server) Error/i.test(
      text,
    )
  ) {
    return 'site';
  }
  // "No bin data found" is what some helper code says when the page loaded but held no dates. That is not proof the
  // address is wrong (the council may list nothing right now, or have changed its page), so it is not called an invalid address.
  if (/No bin data found|No valid collection dates found|No collection data found/i.test(text)) return 'no_dates';
  return 'changed';
}

/* ─────────────────────────────── Running things ────────────────────────────── */

interface RunResult {
  /** Null when the process could not be started at all. */
  code: number | null;
  stdout: string;
  stderr: string;
  spawnError: NodeJS.ErrnoException | null;
  timedOut: boolean;
  overflowed: boolean;
  /** What the launcher said: "isolated (…)", "partly (…)", "open (why)", or null when it said nothing or was not used. */
  isolation: string | null;
}

const notStarted = (spawnError: NodeJS.ErrnoException): RunResult => ({
  code: null,
  stdout: '',
  stderr: '',
  spawnError,
  timedOut: false,
  overflowed: false,
  isolation: null,
});

/** Stop a child and everything it started. */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    // Negative pid = the whole process group (the child leads one: it was spawned detached).
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

export function createHelper(settings: HelperSettings, log: (message: string, detail?: string, level?: 'info' | 'warn') => void = () => {}): Helper {
  const running = new Set<ChildProcess>();
  let probed: HelperProbe | null = null;
  let probing: Promise<HelperProbe> | null = null;
  let saidIsolation = '';

  /** Landlock is a Linux feature; elsewhere (a developer's Mac or PC) the helper is started directly. */
  function launchArgs(workDir: string, python: string, args: string[]): string[] {
    if (process.platform !== 'linux') return args;
    const hide = (settings.hide ?? []).flatMap((p) => ['--hide', p]);
    return ['-I', '-S', LAUNCHER, '--work', workDir, ...hide, ...(settings.requireIsolation ? ['--require'] : []), '--', python, ...args];
  }

  /** False when the helper may not be used because it could not be fully shut away. Says so once, and again if it changes. */
  function acceptIsolation(isolation: string | null): boolean {
    const isolated = isolation?.startsWith('isolated') ?? false;
    const allowed = isolated || !settings.requireIsolation;
    const detail = isolation ?? (process.platform === 'linux' ? 'open (the launcher did not answer)' : 'open (only Linux can do this)');
    if (detail !== saidIsolation) {
      saidIsolation = detail;
      if (isolated) log("council helper is shut away from the household's data", detail, 'info');
      else if (allowed && detail.startsWith('partly')) log("council helper runs, but this system can only partly shut it away from the household's data (see docs/SECURITY.md)", detail);
      else if (allowed) log("council helper runs, but this system cannot shut it away from the household's data (see docs/SECURITY.md)", detail);
      else log('council helper not used: this system cannot fully shut it away and COUNCIL_BINS_REQUIRE_ISOLATION is on', detail);
    }
    return allowed;
  }

  function runProcess(python: string, args: string[], timeoutMs: number, timezone: string): Promise<RunResult> {
    return new Promise((resolve) => {
      // A demo server never starts the helper: it would go online by itself, out of reach of the demo's
      // network guard (core/demo.ts). To the caller it looks exactly like a helper that is not installed.
      if (networkGuardActive()) {
        const spawnError = Object.assign(new Error('Not available in the demo household'), { code: 'ENOENT' }) as NodeJS.ErrnoException;
        resolve(notStarted(spawnError));
        return;
      }
      let workDir: string;
      try {
        workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-council-'));
      } catch (err) {
        resolve(notStarted(err as NodeJS.ErrnoException));
        return;
      }
      const result: RunResult = { code: null, stdout: '', stderr: '', spawnError: null, timedOut: false, overflowed: false, isolation: null };
      const out: Buffer[] = [];
      let outBytes = 0;
      let errText = '';
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let grace: NodeJS.Timeout | undefined;

      let child: ChildProcess | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (grace) clearTimeout(grace);
        if (child) {
          running.delete(child);
          killTree(child); // anything it left running must be gone before its folder is cleared away
        }
        result.stdout = Buffer.concat(out).toString('utf8');
        result.stderr = errText;
        result.isolation = result.isolation?.trim() || null;
        fs.rm(workDir, { recursive: true, force: true }, () => resolve(result));
      };

      try {
        child = spawn(python, launchArgs(workDir, python, args), {
          cwd: workDir,
          env: helperEnv(workDir, timezone, webdriver()),
          shell: false,
          detached: process.platform !== 'win32',
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe', 'pipe'], // the fourth is the launcher's one line about isolation
        });
      } catch (err) {
        // e.g. an argument Node refuses outright
        result.spawnError = err as NodeJS.ErrnoException;
        finish();
        return;
      }
      const started = child;
      running.add(started);
      /** Stop the run. Something that moved out of its process group can hold the pipes open: they are not waited for. */
      const stop = () => {
        killTree(started);
        grace ??= setTimeout(() => {
          for (const pipe of started.stdio) (pipe as Readable | null)?.destroy();
          finish();
        }, STOP_GRACE_MS);
      };
      timer = setTimeout(() => {
        result.timedOut = true;
        stop();
      }, timeoutMs);

      started.stdout?.on('data', (chunk: Buffer) => {
        outBytes += chunk.length;
        if (outBytes > MAX_STDOUT_BYTES) {
          if (!result.overflowed) {
            result.overflowed = true;
            stop();
          }
          return;
        }
        out.push(chunk);
      });
      started.stderr?.on('data', (chunk: Buffer) => {
        errText = (errText + chunk.toString('utf8')).slice(-KEEP_STDERR_BYTES);
      });
      const said = started.stdio[3] as Readable | null;
      said?.on('data', (chunk: Buffer) => {
        result.isolation = ((result.isolation ?? '') + chunk.toString('utf8')).slice(0, 200);
      });
      said?.on('error', () => {});
      started.on('error', (err: NodeJS.ErrnoException) => {
        result.spawnError = err;
        finish();
      });
      started.on('close', (code) => {
        result.code = code;
        finish();
      });
    });
  }

  function webdriver(): string | null {
    const value = settings.webdriver.trim();
    if (!value) return null;
    try {
      const u = new URL(value);
      return u.protocol === 'http:' || u.protocol === 'https:' ? value : null;
    } catch {
      return null;
    }
  }

  /** Version and council list of the package found at `packageDir`, read from disk only. */
  function describeInstall(packageDir: string): Pick<HelperProbe, 'version' | 'inputJson'> {
    let version: string | null = null;
    let inputJson: string | null = null;
    try {
      if (!packageDir || !path.isAbsolute(packageDir)) return { version, inputJson };
      const candidate = path.join(packageDir, 'tests', 'input.json');
      if (fs.statSync(candidate, { throwIfNoEntry: false })?.isFile()) inputJson = candidate;
      for (const name of fs.readdirSync(path.dirname(packageDir))) {
        const m = /^uk_bin_collection-([0-9][0-9A-Za-z.+!-]*)\.dist-info$/.exec(name);
        if (m) version = m[1];
      }
    } catch {
      /* the folder could not be read: fall back to the snapshot list */
    }
    return { version, inputJson };
  }

  async function probeNow(): Promise<HelperProbe> {
    const candidates = settings.python ? [settings.python] : [DOCKER_HELPER_PYTHON, 'python3'];
    for (const python of candidates) {
      // An absolute path that is not there is not worth starting a process for.
      if (path.isAbsolute(python) && !fs.existsSync(python)) continue;
      const res = await runProcess(python, ['-c', PROBE_SCRIPT], PROBE_TIMEOUT_MS, 'UTC');
      if (res.spawnError || res.timedOut) continue;
      if (res.code !== 0 && res.code !== EXIT_NOT_ISOLATED) continue; // this Python does not have the package
      if (!acceptIsolation(res.isolation)) continue;
      const packageDir = res.stdout.trim().split(/\r?\n/).pop() ?? '';
      return { available: true, python, ...describeInstall(packageDir), checkedAt: Date.now() };
    }
    return { available: false, python: null, version: null, inputJson: null, checkedAt: Date.now() };
  }

  async function probe(force = false): Promise<HelperProbe> {
    if (probed && !force) return probed;
    if (!probing) {
      probing = probeNow()
        .then((p) => (probed = p))
        .finally(() => {
          probing = null;
        });
    }
    return probing;
  }

  async function run(council: CouncilEntry, details: LookupDetails, timezone: string): Promise<RawCollection[]> {
    const state = await probe();
    if (!state.available || !state.python) throw new LookupFailure('not_installed');
    const browser = webdriver();
    if (council.needsBrowser && !browser) throw new LookupFailure('needs_browser');

    const args = buildHelperArgs(council, details, browser);
    const res = await runProcess(state.python, args, settings.timeoutMs, timezone);

    if (res.spawnError) {
      probed = null; // it was there a moment ago: look again next time
      throw new LookupFailure('not_installed', `could not start (${res.spawnError.code ?? 'error'})`);
    }
    if (!acceptIsolation(res.isolation)) {
      probed = null;
      throw new LookupFailure('not_installed', 'could not be fully shut away from the household data');
    }
    if (res.timedOut) throw new LookupFailure('timeout', `stopped after ${Math.round(settings.timeoutMs / 1000)}s`);
    if (res.overflowed) throw new LookupFailure('changed', 'printed far more than a list of collections');

    // Only the kind of error ever reaches a log: the text quotes the postcode, property number, street or web address.
    const lastLine = safeErrorSummary(res.stderr);
    if (res.code !== 0) {
      const reason = classifyHelperFailure(`${res.stdout.slice(-2000)}\n${res.stderr}`, council, browser !== null);
      if (reason === 'not_installed') probed = null;
      log(`council helper exited with status ${res.code} for ${council.id}`, lastLine);
      throw new LookupFailure(reason, lastLine);
    }
    const rows = parseHelperOutput(res.stdout);
    if (!rows) {
      log(`council helper printed nothing readable for ${council.id}`, lastLine);
      throw new LookupFailure('changed', 'no list of collections in the output');
    }
    return rows;
  }

  return {
    probe,
    webdriver,
    run,
    close() {
      for (const child of running) killTree(child);
      running.clear();
    },
  };
}
