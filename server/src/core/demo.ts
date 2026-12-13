/**
 * Demo mode (`HOMEWICK_DEMO=1`): the synthetic showcase household for previews and screenshots.
 *
 * Isolation is by design, not by convention:
 *  - the server refuses to start on a data folder that is neither empty nor marked as a demo
 *    (the marker file is written by the seed, or here when the folder is empty);
 *  - every outbound connection is refused in-process: `fetch`, raw sockets and DNS look-ups
 *    to anything but this machine (loopback) fail with `DemoNetworkBlockedError`. The few
 *    read-only feeds the pages need (weather, bank holidays) are answered locally from fixed,
 *    fictional data instead (`demo-fixtures.ts`);
 *  - Home Assistant, Discover and Ember are swapped for simulated versions in their modules.
 *
 * With the flag off nothing here runs: `buildApp` only calls into this file when `config.demo`.
 */
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { demoFixture } from './demo-fixtures.js';
import { envValue } from './env.js';

/** The words shown wherever the demo is visible. */
export const DEMO_LABEL = 'Demo household — integrations are simulated';
/** The file that marks a data folder as holding demo data only. Real installs never write or read it. */
export const DEMO_MARKER = '.homewick-demo';
/** The marker's name before 0.8.7: a demo folder marked with it is still recognised. */
export const LEGACY_DEMO_MARKER = '.hearth-demo';

export const demoEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => envValue('HOMEWICK_DEMO', env) === '1';

export class DemoDataDirError extends Error {
  constructor(dir: string) {
    super(
      `Demo mode refuses to use ${dir}: it already holds data and is not marked as a demo folder (${DEMO_MARKER}). ` +
        'Point DATA_DIR at an empty folder for the demo. A real household is never opened in demo mode.',
    );
    this.name = 'DemoDataDirError';
  }
}

export class DemoNetworkBlockedError extends Error {
  readonly code = 'DEMO_OFFLINE';
  constructor(readonly host: string) {
    super(`Demo household: integrations are simulated, so Homewick does not contact ${host || 'outside services'}.`);
    this.name = 'DemoNetworkBlockedError';
  }
}

export const isDemoDataDir = (dir: string): boolean => fs.existsSync(path.join(dir, DEMO_MARKER)) || fs.existsSync(path.join(dir, LEGACY_DEMO_MARKER));

/** Missing, or present with nothing in it. */
export function isEmptyDir(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw err;
  }
}

/** Write the marker (creating the folder if needed). */
export function markDemoDataDir(dir: string, profile = 'showcase'): void {
  fs.mkdirSync(dir, { recursive: true });
  const body = JSON.stringify({ demo: true, profile, markedAt: new Date().toISOString(), note: 'Synthetic demo data only. Safe to delete.' }, null, 2);
  fs.writeFileSync(path.join(dir, DEMO_MARKER), `${body}\n`, { mode: 0o644 });
}

/**
 * Make sure `dir` may hold demo data: already marked, or empty (then it is marked now).
 * Throws `DemoDataDirError` for anything else, before a database is opened there.
 */
export function prepareDemoDataDir(dir: string): void {
  if (isDemoDataDir(dir)) return;
  if (!isEmptyDir(dir)) throw new DemoDataDirError(dir);
  markDemoDataDir(dir);
}

/* ───────────────────────────── The network guard ───────────────────────────── */

/** This machine only. Anything else is "outside". */
export function isLoopbackHost(host: string | undefined | null): boolean {
  if (!host) return true; // no host = a local socket path or the default (localhost)
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  // "Any address" (what a server listens on) also means this machine when connected to.
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0:0:0:0:0:0:0:1' || h === '::' || h === '0.0.0.0') return true;
  if (h.startsWith('::ffff:')) return isLoopbackHost(h.slice(7));
  return net.isIPv4(h) && h.startsWith('127.');
}

let installed = false;
const blocked: string[] = [];

/** True once the guard is in place in this process. Code that would leave the process (a helper program) checks it. */
export const networkGuardActive = (): boolean => installed;
/** Hosts refused so far (newest last), for tests and the logs. */
export const blockedHosts = (): readonly string[] => blocked;

/** Throw when the guard is active: for work done outside this process (child programs), which the guard cannot see. */
export function assertOutsideAllowed(what: string): void {
  if (installed) throw new DemoNetworkBlockedError(what);
}

function refuse(host: string): DemoNetworkBlockedError {
  blocked.push(host);
  if (blocked.length > 200) blocked.shift();
  return new DemoNetworkBlockedError(host);
}

function hostOfConnectArgs(args: unknown[]): string | null {
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (first && typeof first === 'object') {
    const o = first as { host?: string; hostname?: string; path?: string };
    if (o.path) return null; // a local socket
    return o.host ?? o.hostname ?? 'localhost';
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return null; // a local socket path
  return typeof args[1] === 'string' ? args[1] : 'localhost';
}

/**
 * Refuse every connection that would leave this machine, for the rest of the process.
 * Idempotent. Loopback stays open: the server itself, the simulated Home Assistant, health checks.
 */
export function installNetworkGuard(): void {
  if (installed) return;
  installed = true;

  const realFetch = globalThis.fetch;
  const guardedFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      return realFetch(input, init);
    }
    if (isLoopbackHost(url.hostname)) return realFetch(input, init);
    const local = demoFixture(url);
    if (local) return local;
    throw refuse(url.hostname);
  };
  globalThis.fetch = guardedFetch as typeof fetch;

  // Second line: raw sockets (http/https agents, TLS, web push, SDKs that bring their own client).
  const realConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const host = hostOfConnectArgs(args);
    if (host !== null && !isLoopbackHost(host)) {
      const err = refuse(host);
      process.nextTick(() => this.destroy(err));
      return this;
    }
    return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;

  // Third line: DNS. A look-up is itself traffic, and SSRF guards resolve names before fetching.
  const realLookup = dns.lookup;
  // An address written as numbers needs no look-up (the server listening on its LAN address, say): the socket
  // guard above still decides whether it may be connected to.
  const needsQuery = (hostname: string): boolean => net.isIP(String(hostname).replace(/^\[|\]$/g, '')) === 0 && !isLoopbackHost(hostname);
  dns.lookup = function guardedLookup(hostname: string, ...rest: unknown[]) {
    const cb = rest[rest.length - 1] as (err: Error | null, ...a: unknown[]) => void;
    if (needsQuery(hostname)) {
      const err = refuse(hostname);
      process.nextTick(() => cb(err));
      return {} as never;
    }
    return (realLookup as (...a: unknown[]) => unknown).call(dns, hostname, ...rest);
  } as typeof dns.lookup;
  const realPromiseLookup = dns.promises.lookup;
  dns.promises.lookup = (async (hostname: string, ...rest: unknown[]) => {
    if (needsQuery(hostname)) throw refuse(hostname);
    return (realPromiseLookup as (...a: unknown[]) => Promise<unknown>).call(dns.promises, hostname, ...rest);
  }) as typeof dns.promises.lookup;
  for (const name of ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveTxt', 'resolveMx', 'resolveSrv', 'resolveCname'] as const) {
    const real = dns.promises[name] as (...a: unknown[]) => Promise<unknown>;
    (dns.promises as unknown as Record<string, unknown>)[name] = async (hostname: string, ...rest: unknown[]) => {
      if (needsQuery(hostname)) throw refuse(hostname);
      return real.call(dns.promises, hostname, ...rest);
    };
  }
  // `import { lookup } from 'node:dns/promises'` holds its own binding: bring those up to date too.
  syncBuiltinESMExports();
}
