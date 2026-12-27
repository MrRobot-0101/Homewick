import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');

export interface TestServer {
  url: string;
  host: string;
  port: number;
  dataDir: string;
  setupCode: string;
  /** Hosts the server tried to reach and was refused. */
  blockedOutbound(): string[];
  log(): string;
  /** Only with `reminders: true`: makes the server send the 16:00 chore reminders for today, with its own code. */
  sendChoreReminders(): Promise<number>;
  stop(): Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

export interface ServerOptions {
  /** Restoring from Settings is switched on, and Homewick is started again when it stops for that, as Docker or systemd would. */
  restoreInApp?: boolean;
  reminders?: boolean;
  /** More settings for the server, as its .env would give them (made-up keys only). */
  env?: Record<string, string>;
}

/** What a Homewick Cloud host gives a household. The gateway address answers nothing, and no licence is delivered, so the household is on Free. */
export const CLOUD_ENV: Record<string, string> = {
  HOMEWICK_CLOUD: '1',
  HOMEWICK_INSTALLATION_ID: '11111111-1111-4111-8111-111111111111',
  HOMEWICK_AI_GATEWAY_URL: 'http://127.0.0.1:9',
  HOMEWICK_AI_GATEWAY_TOKEN: 'e2e-'.repeat(10),
};

/**
 * A real Homewick server on a free port with its own empty, temporary data folder. It serves the built web app
 * (web/dist). Nothing here ever uses an existing data folder: the folder is made fresh and removed on stop.
 */
export async function startServer(options: ServerOptions = {}): Promise<TestServer> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'homewick-e2e-'));
  const port = await freePort();
  const setupCode = 'e2e-setup-code-0000';
  let output = '';
  let child!: ChildProcess;
  let exited = false;
  const run = () => {
    child = spawn(process.execPath, ['--import', 'tsx', '--import', path.join(import.meta.dirname, 'no-outbound.mjs'), options.reminders ? path.join(import.meta.dirname, 'serve.ts') : 'src/index.ts'], {
      cwd: path.join(root, 'server'),
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NODE_ENV: 'production',
        DATA_DIR: dataDir,
        PORT: String(port),
        HOST: '127.0.0.1',
        WEB_DIST: path.join(root, 'web/dist'),
        HOMEWICK_SETUP_TOKEN: setupCode,
        HOMEWICK_DISABLE_JOBS: '1',
        ...(options.restoreInApp ? { HOMEWICK_RESTORE_IN_APP: '1' } : {}),
        TZ: 'Europe/London',
        ...options.env,
      },
      stdio: [options.reminders ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d) => (output += d));
    child.stderr?.on('data', (d) => (output += d));
    child.once('exit', (code) => {
      if (options.restoreInApp && code === 75) run();
      else exited = true;
    });
  };
  run();

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (exited) throw new Error(`The test server stopped while starting:\n${output}`);
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) break;
    } catch {
      /* not listening yet */
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`The test server did not start in time:\n${output}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  return {
    url,
    host: '127.0.0.1',
    port,
    dataDir,
    setupCode,
    blockedOutbound: () => [...output.matchAll(/E2E_BLOCKED_OUTBOUND (\S+)/g)].map((m) => m[1]!),
    log: () => output,
    async sendChoreReminders() {
      if (!options.reminders) throw new Error('Start the server with reminders: true to use this');
      const before = [...output.matchAll(/E2E_REMINDERS_(?:DONE|FAILED)/g)].length;
      child.stdin!.write('chore-reminders\n');
      const until = Date.now() + 30_000;
      for (;;) {
        const seen = [...output.matchAll(/E2E_REMINDERS_(DONE (\d+)|FAILED .*)/g)];
        if (seen.length > before) {
          const last = seen[seen.length - 1]!;
          if (last[2] === undefined) throw new Error(`The reminder run failed: ${last[0]}`);
          return Number(last[2]);
        }
        if (exited || Date.now() > until) throw new Error(`The reminder run did not finish:\n${output}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    async stop() {
      if (!exited) {
        child.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          const t = setTimeout(() => (child.kill('SIGKILL'), resolve()), 8_000);
          child.once('exit', () => (clearTimeout(t), resolve()));
        });
      }
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
