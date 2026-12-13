/**
 * The demo entrypoint (HOMEWICK_DEMO=1): a small supervisor around the
 * ordinary server, for a demo household only.
 *
 *   1. Refuses to run unless HOMEWICK_DEMO=1, and refuses a data folder that is neither empty nor
 *      marked as a demo folder (the server and the seed check this too).
 *   2. Seeds the showcase household into an EMPTY data folder (`seed.ts --profile showcase`).
 *      HOMEWICK_DEMO_SETUP=1 skips the seed, so the welcome and first-run set-up screens show instead.
 *   3. Starts the server (`index.ts`) and passes stop signals on to it.
 *   4. Every HOMEWICK_DEMO_RESET_HOURS hours (default 6, on the clock from midnight in TZ, default
 *      Europe/London: 00:00, 06:00, 12:00, 18:00) it stops the server, empties the demo data folder,
 *      seeds it again and starts the server. HOMEWICK_DEMO_RESET_HOURS=0 turns the resets off.
 *
 *   cd server && HOMEWICK_DEMO=1 DATA_DIR=/tmp/homewick-preview node --import tsx src/preview.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './core/config.js';
import { DEMO_MARKER, isDemoDataDir, isEmptyDir } from './core/demo.js';
import { demoResetHours, nextDemoResetAt } from './core/demo-household.js';
import { envValue } from './core/env.js';
import { DB_FILE_NAME, LEGACY_DB_FILE_NAME } from './core/datafile.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = path.extname(fileURLToPath(import.meta.url)) || '.ts';
const log = (message: string) => console.log(`[preview] ${message}`);

/** Should the seed run on this folder? Only when it is empty, or a demo folder whose seed never got as far as the database. */
export function needsSeed(dataDir: string): boolean {
  if (isEmptyDir(dataDir)) return true;
  return isDemoDataDir(dataDir) && ![DB_FILE_NAME, LEGACY_DB_FILE_NAME].some((f) => fs.existsSync(path.join(dataDir, f)));
}

/** Empty a demo data folder for the regular reset. Refuses anything not marked as a demo folder. */
export function wipeDemoDataDir(dataDir: string): void {
  const resolved = path.resolve(dataDir);
  if (resolved === path.parse(resolved).root) throw new Error('Refusing to empty the root folder');
  if (!isDemoDataDir(resolved)) throw new Error(`Refusing to empty ${resolved}: it is not marked as a demo folder (${DEMO_MARKER})`);
  for (const entry of fs.readdirSync(resolved)) fs.rmSync(path.join(resolved, entry), { recursive: true, force: true });
}

/** Run a sibling script with the same Node and loader flags this one was started with. */
function runScript(name: string, args: string[] = []): ChildProcess {
  return spawn(process.execPath, [...process.execArgv, path.join(here, `${name}${ext}`), ...args], { stdio: 'inherit', env: process.env });
}

const exitOf = (child: ChildProcess): Promise<number> =>
  new Promise((resolve) => child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0))));

async function seedIfNeeded(dataDir: string): Promise<void> {
  if (envValue('HOMEWICK_DEMO_SETUP') === '1') {
    log('HOMEWICK_DEMO_SETUP=1: not seeding, so the welcome and set-up screens show.');
    return;
  }
  if (!needsSeed(dataDir)) {
    log('The demo household is already there.');
    return;
  }
  log('Seeding the showcase demo household…');
  const code = await exitOf(runScript('seed', ['--profile', 'showcase']));
  if (code !== 0) log(`The seed finished with code ${code}; see above. Starting anyway.`);
}

async function main(): Promise<void> {
  if (envValue('HOMEWICK_DEMO') !== '1') {
    console.error('[preview] The preview runs the demo household only: set HOMEWICK_DEMO=1.');
    process.exit(1);
  }
  const dataDir = loadConfig().dataDir;
  if (!isEmptyDir(dataDir) && !isDemoDataDir(dataDir)) {
    console.error(`[preview] Refusing to start: ${dataDir} holds data that is not a demo household. The preview only ever uses its own empty volume.`);
    process.exit(1);
  }
  const tz = process.env.TZ || 'Europe/London';
  const everyHours = demoResetHours();
  log(`Homewick private preview — demo household, integrations simulated. Data: ${dataDir}`);

  let server: ChildProcess | null = null;
  let stopping = false;
  let resetting = false;

  const start = (): void => {
    server = runScript('index');
    const child = server;
    void exitOf(child).then((code) => {
      if (resetting || child !== server) return;
      log(`The server stopped (code ${code}).`);
      process.exit(stopping ? 0 : code || 1);
    });
  };

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      stopping = true;
      if (server && server.exitCode === null) server.kill(signal);
      else process.exit(0);
      setTimeout(() => process.exit(0), 8_000).unref();
    });
  }

  await seedIfNeeded(dataDir);
  start();

  if (everyHours === null) log('Resets are off (HOMEWICK_DEMO_RESET_HOURS=0): the demo data stays until the volume is emptied.');
  else {
    const schedule = (): void => {
      const at = nextDemoResetAt(tz, everyHours, new Date());
      log(`The demo resets every ${everyHours} hour${everyHours === 1 ? '' : 's'} (${tz}): next at ${at.toISOString()}.`);
      setTimeout(async () => {
        if (stopping) return;
        resetting = true;
        log('Reset: stopping the server, emptying the demo folder and seeding again.');
        const child = server;
        if (child && child.exitCode === null) {
          child.kill('SIGTERM');
          await exitOf(child);
        }
        try {
          wipeDemoDataDir(dataDir);
          // The folder is empty again; the server marks it as a demo folder when it starts, the seed before that.
          await seedIfNeeded(dataDir);
        } catch (err) {
          log(`Reset failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        resetting = false;
        if (!stopping) start();
        schedule();
      }, Math.max(1_000, at.getTime() - Date.now()));
    };
    schedule();
  }
}

// Run only when started directly (the tests import the helpers above).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
