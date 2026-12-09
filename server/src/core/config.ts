import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');

export interface Config {
  port: number;
  host: string;
  /** Directory holding hearth.db and uploaded media. */
  dataDir: string;
  /** ":memory:" in tests. */
  dbFile: string;
  /** Built web app to serve (web/dist). Ignored when missing. */
  webDist: string;
  /** External base URL (e.g. https://hearth.example.net) used in invite/ICS links. Empty = derive from request. */
  publicUrl: string;
  /** Disable background jobs (tests, seeding). */
  disableJobs: boolean;
  /**
   * Check, before any migration, which version last ran on this database (core/upgrade.ts): back up before
   * updating it, refuse to start an older version on newer data. Off only for the restoration test's
   * throwaway copy.
   */
  upgradeCheck: boolean;
  /**
   * HEARTH_ALLOW_DOWNGRADE=1: start even though this database was last used by a newer version. Only for
   * someone who knows the newer version changed nothing this one cannot read; restoring the backup made
   * before the update is the safe way back (docs/INSTALL.md, "Going back to the previous version").
   */
  allowDowngrade: boolean;
  /**
   * Demo mode (HEARTH_DEMO=1): the synthetic showcase household. Refuses a data folder that is not
   * empty or marked as a demo, blocks every outbound connection and simulates the integrations (core/demo.ts).
   */
  demo: boolean;
  /**
   * Optional (HEARTH_SETUP_TOKEN): the first-run setup asks for it, so someone who finds a new, empty
   * household's address before its owner cannot set it up as theirs. Empty = not asked.
   */
  setupToken: string;
  /**
   * HEARTH_TRUST_PROXY: the reverse proxies whose X-Forwarded-* headers are believed (core/proxy.ts).
   * Empty = the default, "loopback" (this machine only). Checked when the server starts: a value it cannot use stops it.
   */
  trustProxy: string;
  /** Fallbacks for integration keys when not set in Settings. */
  ticketmasterApiKey: string;
  anthropicApiKey: string;
  anthropicModel: string;
  /**
   * Bin days from the council — the optional uk-bin-collection helper (modules/home/council).
   * `councilBinsPython`: the Python that has the helper installed; empty = try
   * /opt/council-bins/bin/python (where the Docker image puts it), then python3.
   */
  councilBinsPython: string;
  /** Selenium address (e.g. http://selenium:4444) for the councils whose site needs a real browser. Empty = none. */
  councilBinsWebdriver: string;
  /** How long one lookup through the helper may take before it is stopped. */
  councilBinsTimeoutMs: number;
  /**
   * Which licence signing keys this server asks to trust (core/licensing/keys.ts). HOMEWICK_LICENCE_TRUST=staging
   * asks for the licensing service's staging keys instead of its production keys (never both). It is honoured
   * only in private development and CI: not when NODE_ENV=production, and not without the private keys file.
   */
  licenceTrust: 'production' | 'staging';
  /** Tests only, through buildApp overrides: trust these keys instead (never read from the environment). */
  licenceTestKeys?: { kid: string; x: string }[];
  /** Tests only: the clock the licence service uses. */
  licenceClock?: () => number;
}

/** A positive whole number from the environment, or the fallback. */
function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const env = process.env;
  const dataDir = path.resolve(env.DATA_DIR ?? path.join(repoRoot, 'data'));
  return {
    port: Number(env.PORT ?? 4000),
    host: env.HOST ?? '0.0.0.0',
    dataDir,
    dbFile: path.join(dataDir, 'hearth.db'),
    webDist: path.resolve(env.WEB_DIST ?? path.join(repoRoot, 'web/dist')),
    publicUrl: (env.PUBLIC_URL ?? '').replace(/\/$/, ''),
    disableJobs: env.HEARTH_DISABLE_JOBS === '1',
    upgradeCheck: true,
    allowDowngrade: env.HEARTH_ALLOW_DOWNGRADE === '1',
    demo: env.HEARTH_DEMO === '1',
    setupToken: env.HEARTH_SETUP_TOKEN ?? '',
    trustProxy: (env.HEARTH_TRUST_PROXY ?? '').trim(),
    ticketmasterApiKey: env.TICKETMASTER_API_KEY ?? '',
    anthropicApiKey: env.ANTHROPIC_API_KEY ?? '',
    anthropicModel: env.ANTHROPIC_MODEL ?? '',
    councilBinsPython: (env.COUNCIL_BINS_PYTHON ?? '').trim(),
    councilBinsWebdriver: (env.COUNCIL_BINS_WEBDRIVER ?? '').trim(),
    councilBinsTimeoutMs: positiveInt(env.COUNCIL_BINS_TIMEOUT_MS, 120_000),
    licenceTrust: env.HOMEWICK_LICENCE_TRUST === 'staging' ? 'staging' : 'production',
    ...overrides,
  };
}
