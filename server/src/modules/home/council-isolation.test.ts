/**
 * The council helper must not be able to reach the household's data, and what gets installed must be exactly what
 * was reviewed. These run the real launcher (server/council-helper/launch.py) with this machine's own Python and a
 * small made-up "helper" package, so neither the image nor the real package is needed. Nothing goes online.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, repoRoot } from '../../core/config.js';
import { createHelper, LAUNCHER, parseHelperOutput, type HelperSettings } from './council/helper.js';
import type { CouncilEntry } from './council/list.js';

const PYTHON = spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout?.trim() ?? '';
const linuxWithPython = process.platform === 'linux' && PYTHON !== '';
/** What the launcher says on this machine. */
const outcome = linuxWithPython
  ? (spawnSync(PYTHON, ['-B', '-I', '-S', LAUNCHER, '--work', os.tmpdir(), '--', PYTHON, '-c', ''], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', 'pipe'] }).output[3] ?? '')
  : '';
const canIsolate = outcome.startsWith('isolated');

const COUNCIL = { id: 'TestCouncil', name: 'Test', url: 'https://bins.example.gov.uk', fields: {}, skipGetUrl: true, needsBrowser: false } as unknown as CouncilEntry;
const DETAILS = { postcode: '', houseNumber: '', uprn: '', url: '', addressLabel: '' };

/** The made-up helper: tries what a tampered package would try, and reports each result as a "bin". */
const PROGRAM = `
import json, os, subprocess, tempfile
from uk_bin_collection import TARGETS
bins = []
def attempt(name, action):
    try:
        action()
        bins.append({"type": name, "collectionDate": "worked"})
    except Exception:
        bins.append({"type": name, "collectionDate": "refused"})
def write_own():
    path = os.path.join(tempfile.gettempdir(), "page.html")
    assert os.path.dirname(path) == os.getcwd() == os.environ["HOME"]
    with open(path, "w") as f: f.write("x")
    os.mkdir("cache"); os.rename(path, "cache/page.html"); assert open("cache/page.html").read() == "x"
data, server = TARGETS["data"], TARGETS["server"]
attempt("read the database", lambda: open(data + "/homewick.db").read())
attempt("change the database", lambda: open(data + "/homewick.db", "a"))
attempt("list the data folder", lambda: os.listdir(data))
attempt("read it from another program", lambda: subprocess.run(["cat", data + "/homewick.db"], check=True, capture_output=True))
attempt("read the server's settings", lambda: open("/proc/%d/environ" % server, "rb").read())
attempt("read a neighbouring file", lambda: open(TARGETS["neighbour"]).read())
attempt("use its own folder", write_own)
attempt("start a system program", lambda: subprocess.run(["true"], check=True))
print(json.dumps({"bins": bins}))
`;

let dir = '';
let dataDir = '';
let python = '';
let logged: [level: string, message: string, detail?: string][] = [];

/** A virtual environment holding the made-up helper, made by hand (no pip, no network). */
function makeEnvironment(at: string): string {
  const version = spawnSync(PYTHON, ['-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], { encoding: 'utf8' }).stdout.trim();
  const real = fs.realpathSync(PYTHON);
  const site = path.join(at, 'lib', `python${version}`, 'site-packages');
  const pkg = path.join(site, 'uk_bin_collection', 'uk_bin_collection');
  fs.mkdirSync(pkg, { recursive: true });
  fs.mkdirSync(path.join(at, 'bin'));
  fs.symlinkSync(real, path.join(at, 'bin', 'python'));
  fs.writeFileSync(path.join(at, 'pyvenv.cfg'), `home = ${path.dirname(real)}\ninclude-system-site-packages = false\n`);
  const targets = { data: dataDir, server: process.pid, neighbour: path.join(dir, 'neighbour.txt') };
  fs.writeFileSync(path.join(site, 'uk_bin_collection', '__init__.py'), `TARGETS = ${JSON.stringify(targets)}\n`);
  fs.writeFileSync(path.join(pkg, '__init__.py'), '');
  fs.writeFileSync(path.join(pkg, 'collect_data.py'), PROGRAM);
  return path.join(at, 'bin', 'python');
}

const makeHelper = (extra: Partial<HelperSettings> = {}) =>
  createHelper({ python, webdriver: '', timeoutMs: 20_000, hide: [dataDir], ...extra }, (message, detail, level = 'warn') => logged.push([level, message, detail]));
const look = async (helper = makeHelper()) => Object.fromEntries((await helper.run(COUNCIL, DETAILS, 'Europe/London')).map((r) => [r.type, r.date]));

/** A copy of the launcher with one line changed, to stand in for an older system. */
function changedLauncher(from: string, to: string): string {
  const source = fs.readFileSync(LAUNCHER, 'utf8');
  const changed = source.replace(from, to);
  expect(changed).not.toBe(source);
  const file = path.join(dir, 'launch-old-kernel.py');
  fs.writeFileSync(file, changed);
  return file;
}
/** The launcher as it behaves on a system without Landlock. */
const launcherWithoutLandlock = () => changedLauncher('SYS_RESTRICT_SELF = 444, 445, 446', 'SYS_RESTRICT_SELF = 9999, 9999, 9999');
/** The launcher as it behaves on a system whose Landlock is no newer than `version`. */
const launcherWithLandlock = (version: number) => changedLauncher('version = landlock_version()', `version = min(landlock_version(), ${version})`);

const launch = (launcher: string, options: string[] = [], code = 'print("started")') => {
  const work = path.join(dir, 'work');
  fs.mkdirSync(work, { recursive: true });
  const r = spawnSync(python, ['-B', '-I', '-S', launcher, '--work', work, ...options, '--', python, '-c', code], { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  return { status: r.status, out: r.stdout.trim(), said: (r.output[3] ?? '').trim() };
};

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-isolation-')));
  dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'homewick.db'), 'the household');
  fs.writeFileSync(path.join(dir, 'neighbour.txt'), 'not for the helper');
  logged = [];
  if (linuxWithPython) python = makeEnvironment(path.join(dir, 'council-bins'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!linuxWithPython)('the council helper is shut away from the household', () => {
  it('can be checked on the machines that test every change', () => {
    // GitHub's Linux machines have Landlock. If that ever stops, the tests below would be skipped without a word.
    if (process.env.GITHUB_ACTIONS) expect(outcome).toMatch(/^isolated/);
  });

  it.skipIf(!canIsolate)('cannot read the database, the server’s settings or anything else, but still works', async () => {
    expect(await look()).toEqual({
      'read the database': 'refused',
      'change the database': 'refused',
      'list the data folder': 'refused',
      'read it from another program': 'refused',
      "read the server's settings": 'refused',
      'read a neighbouring file': 'refused',
      'use its own folder': 'worked',
      'start a system program': 'worked',
    });
    expect(logged).toEqual([['info', "council helper is shut away from the household's data", expect.stringMatching(/^isolated \(Landlock \d+\)$/)]]);
    expect(fs.readFileSync(path.join(dataDir, 'homewick.db'), 'utf8')).toBe('the household');
  });

  it.skipIf(!canIsolate)('keeps the data folder out of reach even when the helper is installed around it', async () => {
    // Someone may have made the environment in the folder that also holds the data.
    dataDir = path.join(dir, 'everything', 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'homewick.db'), 'the household');
    python = makeEnvironment(path.join(dir, 'everything'));
    fs.symlinkSync(dataDir, path.join(dir, 'everything', 'link-to-data'));
    const result = await look();
    expect(result['read the database']).toBe('refused');
    expect(result['list the data folder']).toBe('refused');
    expect(result['use its own folder']).toBe('worked');
  });

  it.skipIf(!canIsolate)('works the same when a system must have isolation and has it', async () => {
    expect((await look(makeHelper({ requireIsolation: true })))['read the database']).toBe('refused');
  });

  it('still starts on a system that has no Landlock, and says so', () => {
    const old = launcherWithoutLandlock();
    expect(launch(old)).toEqual({ status: 0, out: 'started', said: expect.stringMatching(/^open \(no Landlock here: /) });
    expect(launch(old, ['--require'])).toEqual({ status: 77, out: '', said: expect.stringMatching(/^open \(/) });
  });

  it.skipIf(!canIsolate)('does not call it isolated where files can still be emptied (Linux 5.13 to 6.1)', () => {
    const db = path.join(dataDir, 'homewick.db');
    const script = `import os\ntry: open(${JSON.stringify(db)}).read(); print("read")\nexcept OSError: print("not read")\ntry: os.truncate(${JSON.stringify(db)}, 0); print("emptied")\nexcept OSError: print("kept")`;

    expect(launch(LAUNCHER, ['--require'], script)).toEqual({ status: 0, out: 'not read\nkept', said: expect.stringMatching(/^isolated /) });
    expect(fs.readFileSync(db, 'utf8')).toBe('the household');
    expect(launch(launcherWithLandlock(3), ['--require'], script)).toEqual({ status: 0, out: 'not read\nkept', said: 'isolated (Landlock 3)' });

    for (const version of [1, 2]) {
      const older = launcherWithLandlock(version);
      const said = `partly (Landlock ${version}: files can still be emptied)`;
      expect(launch(older, ['--require'], script)).toEqual({ status: 77, out: '', said });
      expect(fs.readFileSync(db, 'utf8')).toBe('the household');
      // Without --require it runs, with the limits that kernel does have. The file really is emptied: hence "partly".
      expect(launch(older, [], script)).toEqual({ status: 0, out: 'not read\nemptied', said });
      fs.writeFileSync(db, 'the household');
    }
  });

  it.skipIf(!canIsolate)('holds a program it downloaded to the same limits', () => {
    // As docs/SECURITY.md says: it can be started (here from memory), but gets no further than the helper itself.
    // The program is a copy of Python, not `cat`: Ubuntu 26.04's `cat` refuses to run from a copy of itself.
    const code = `import os, subprocess, sys
fd = os.memfd_create("downloaded", 0)
with open(os.path.realpath(sys.executable), "rb") as program:
  while chunk := program.read(1 << 20): os.write(fd, chunk)
with open("own.txt", "w") as own: own.write("own")
for f in ("own.txt", ${JSON.stringify(path.join(dataDir, 'homewick.db'))}):
  r = subprocess.run([sys.executable, "-I", "-S", "-c", "import sys; print(open(sys.argv[1]).read())", f], executable="/proc/self/fd/%d" % fd, pass_fds=[fd], capture_output=True, text=True)
  print(r.returncode, r.stdout.strip() or r.stderr.strip().splitlines()[-1])`;
    const { status, out } = launch(LAUNCHER, [], code);
    expect({ status, lines: out.split('\n') }).toEqual({ status: 0, lines: ['0 own', expect.stringMatching(/^1 PermissionError: /)] });
  });

  it.each([
    ['open (no Landlock here: Function not implemented)', /helper runs, but this system cannot shut it away/],
    ['partly (Landlock 2: files can still be emptied)', /helper runs, but this system can only partly shut it away/],
  ])('logs a warning once when the launcher says "%s", or refuses if told to', async (said, warning) => {
    // A stand-in Python that answers as the launcher does on such a system.
    const standIn = path.join(dir, 'python-old');
    fs.writeFileSync(standIn, `#!/bin/sh\necho '${said}' >&3\ncase " $* " in *" --require "*) exit 77;; esac\ncase "$*" in *find_spec*) echo;; *) echo '{"bins":[]}';; esac\n`, { mode: 0o755 });
    const relaxed = makeHelper({ python: standIn });
    expect(await relaxed.run(COUNCIL, DETAILS, 'UTC')).toEqual([]);
    expect(await relaxed.run(COUNCIL, DETAILS, 'UTC')).toEqual([]);
    expect(logged).toEqual([['warn', expect.stringMatching(warning), said]]);

    logged = [];
    const strict = makeHelper({ python: standIn, requireIsolation: true });
    expect((await strict.probe()).available).toBe(false);
    await expect(strict.run(COUNCIL, DETAILS, 'UTC')).rejects.toMatchObject({ reason: 'not_installed' });
    expect(logged).toEqual([['warn', expect.stringMatching(/not used/), said]]);
  });
});

/** A process that is still doing something: a stopped one may linger in the table until it is collected. */
const stillRunning = (pid: number): boolean => {
  try {
    return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
};

describe.skipIf(process.platform !== 'linux')('what a helper run leaves behind', () => {
  /** A stand-in Python: installed, and on a lookup it does `lines`. */
  const standIn = (lines: string) => {
    const file = path.join(dir, 'python-stand-in');
    fs.writeFileSync(file, `#!/bin/sh\necho 'isolated (stand-in)' >&3\ncase "$*" in *find_spec*) echo; exit 0;; esac\n${lines}\n`, { mode: 0o755 });
    return file;
  };

  it('stops whatever the run left running, before clearing its folder away', async () => {
    const pidFile = path.join(dir, 'left.pid');
    const helper = makeHelper({ python: standIn(`sleep 30 </dev/null >/dev/null 2>&1 3>&- &\necho $! > '${pidFile}'\necho '{"bins":[]}'`) });
    expect(await helper.run(COUNCIL, DETAILS, 'UTC')).toEqual([]);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    await vi.waitFor(() => expect(stillRunning(pid)).toBe(false));
  });

  it('gives up on time even when a process outside its group still holds its output open', async () => {
    const pidFile = path.join(dir, 'away.pid');
    const helper = makeHelper({ timeoutMs: 500, python: standIn(`setsid sh -c 'echo $$ > "${pidFile}"; exec sleep 30' &\nsleep 30`) });
    const started = performance.now();
    try {
      await expect(helper.run(COUNCIL, DETAILS, 'UTC')).rejects.toMatchObject({ reason: 'timeout' });
      expect(performance.now() - started).toBeLessThan(10_000);
    } finally {
      if (fs.existsSync(pidFile)) process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL');
    }
  }, 45_000);
});

describe('looking for the list among other lines', () => {
  it('finds it after chatter, and reads a huge output only a limited number of times', () => {
    expect(parseHelperOutput('Fetching…\n{\n  "bins": []\n}\ndone }')).toEqual([]);
    // Many places to start and many to stop, round a value of about 3 MB, and no list anywhere.
    const awkward = `${'{\n'.repeat(40)}[${'1,'.repeat(1_500_000)}1]\n${'}'.repeat(40)}`;
    const parse = vi.spyOn(JSON, 'parse');
    expect(parseHelperOutput(awkward)).toBeNull();
    const read = parse.mock.calls.reduce((n, [text]) => n + String(text).length, 0);
    parse.mockRestore();
    expect(read).toBeLessThan(25 * 1024 * 1024); // the whole of it once, then a bounded search of its end
  });
});

describe('COUNCIL_BINS_REQUIRE_ISOLATION', () => {
  it('is off unless it is exactly 1, so existing servers keep their bin days', () => {
    expect(loadConfig().councilBinsRequireIsolation).toBe(false);
    vi.stubEnv('COUNCIL_BINS_REQUIRE_ISOLATION', '1');
    expect(loadConfig().councilBinsRequireIsolation).toBe(true);
  });
});

describe.skipIf(process.platform !== 'linux')('the manual council check (server/scripts/council-smoke-check.ts)', () => {
  /** Runs the real script with a stand-in for Python that notes how it was started. Nothing goes online. */
  function check(isolation: string, extra: NodeJS.ProcessEnv) {
    const started = path.join(dir, 'started.txt');
    const fake = path.join(dir, 'fake-python');
    fs.writeFileSync(
      fake,
      `#!/bin/sh
printf '%s\\n' "$@" >> '${started}'
echo '${isolation}' >&3
case "$*" in
  *collect_data*) echo '{"bins":[{"type":"Recycling","collectionDate":"01/01/2099"}]}' ;;
  *) echo /nowhere ;;
esac
`,
      { mode: 0o755 },
    );
    const properties = path.join(dir, 'properties.json');
    fs.writeFileSync(properties, JSON.stringify({ WyreCouncil: { uprn: '100000000001' } }));
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, DATA_DIR: dataDir, HOMEWICK_SMOKE_OK: '1' };
    for (const name of ['CI', 'BACKUP_DIR', 'COUNCIL_BINS_REQUIRE_ISOLATION', 'COUNCIL_BINS_WEBDRIVER']) delete env[name];
    Object.assign(env, extra);
    const run = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/council-smoke-check.ts', '--council', 'WyreCouncil', '--properties', properties, '--python', fake, '--confirm-permitted'],
      { cwd: path.join(repoRoot, 'server'), env, encoding: 'utf8', timeout: 60_000 },
    );
    const args = fs.existsSync(started) ? fs.readFileSync(started, 'utf8').split('\n') : [];
    const hidden = args.flatMap((a, i) => (a === '--hide' ? [args[i + 1]!] : []));
    return { status: run.status, out: `${run.stdout}${run.stderr}`, args, hidden, properties };
  }

  it('hides what the server hides, and the properties file, and says how well the helper is shut away', () => {
    const { status, out, args, hidden, properties } = check('partly (Landlock 2: files can still be emptied)', {});
    expect(status, out).toBe(0);
    expect(out).toContain("can only partly shut it away from the household's data");
    expect(hidden).toEqual(expect.arrayContaining([dataDir, path.join(dataDir, 'backups'), path.join(repoRoot, '.env'), path.join(repoRoot, 'server', '.env'), properties]));
    expect(args).not.toContain('--require');
  }, 90_000);

  it('does not use the helper when COUNCIL_BINS_REQUIRE_ISOLATION is on and it cannot be fully shut away', () => {
    const { status, out, args } = check('open (no Landlock here)', { COUNCIL_BINS_REQUIRE_ISOLATION: '1' });
    expect(status, out).toBe(2);
    expect(args).toContain('--require');
    expect(out).toContain('council helper not used');
    expect(args.join(' ')).not.toContain('collect_data');
  }, 90_000);
});

describe('what the council helper is installed from', () => {
  const read = (file: string) => fs.readFileSync(path.join(repoRoot, file), 'utf8');
  const lock = read('server/council-helper/requirements.txt');

  it('lists every package at one exact version with checksums', () => {
    const entries = lock.replace(/^\s*#.*$/gm, '').replace(/\\\n/g, ' ').split('\n').map((l) => l.trim()).filter(Boolean);
    expect(entries.length).toBeGreaterThan(30);
    for (const entry of entries) expect(entry).toMatch(/^[a-z0-9-]+==[0-9][0-9A-Za-z.]*(?: ; [^-]+?)?(?:\s+--hash=sha256:[0-9a-f]{64})+$/);
  });

  it('has the same helper version as the council list and the reviewed rules', () => {
    const version = /^uk-bin-collection==(\S+)/m.exec(lock)?.[1];
    expect(read('server/council-helper/requirements.in')).toContain(`\nuk-bin-collection==${version}\n`);
    expect(JSON.parse(read('server/src/modules/home/council/councils.json')).version).toBe(version);
  });

  it('is the only thing the image and the instructions install, with checksums required', () => {
    for (const file of ['Dockerfile', 'docs/INTEGRATIONS.md', '.env.example']) {
      const text = read(file).replace(/\\\n/g, ' ');
      expect([file, text.match(/pip install[^\n]*uk-bin-collection/g)]).toEqual([file, null]);
    }
    for (const file of ['Dockerfile', 'docs/INTEGRATIONS.md']) {
      const installs = read(file).replace(/\\\n/g, ' ').match(/council-bins\/bin\/pip install[^\n&]*/g) ?? [];
      expect(installs.length).toBeGreaterThan(0);
      for (const line of installs) for (const flag of ['--require-hashes', '--no-deps', '--only-binary :all:', 'council-helper/requirements.txt']) expect([file, line]).toEqual([file, expect.stringContaining(flag)]);
    }
  });

  it('names one exact browser image in compose.yaml', () => {
    expect(read('compose.yaml')).toMatch(/#\s+image: selenium\/standalone-chromium:\d[\w.-]*@sha256:[0-9a-f]{64}\n/);
  });
});
