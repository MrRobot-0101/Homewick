import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DB_FILE_NAME } from './datafile.js';
import { checkRenamedEnv, envValue } from './env.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '../../..');

export interface Config {
  port: number;
  host: string;
  /** Directory holding homewick.db and uploaded media. */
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
   * HOMEWICK_ALLOW_DOWNGRADE=1: start even though this database was last used by a newer version. Only for
   * someone who knows the newer version changed nothing this one cannot read; restoring the backup made
   * before the update is the safe way back (docs/INSTALL.md, "Going back to the previous version").
   */
  allowDowngrade: boolean;
  /**
   * Demo mode (HOMEWICK_DEMO=1): the synthetic showcase household. Refuses a data folder that is not
   * empty or marked as a demo, blocks every outbound connection and simulates the integrations (core/demo.ts).
   */
  demo: boolean;
  /**
   * Optional (HOMEWICK_SETUP_TOKEN): the first-run setup asks for it, so someone who finds a new, empty
   * household's address before its owner cannot set it up as theirs. Empty = not asked.
   */
  setupToken: string;
  /**
   * With no HOMEWICK_SETUP_TOKEN, a new, empty household makes a setup code of its own when the server starts and
   * prints it in the log; the first-run page asks for it. True on a real server; off in the test suite (which sets
   * households up without one) and on a demo server (its sample household is made by the seed script).
   */
  setupCodeAuto: boolean;
  /**
   * HOMEWICK_TRUST_PROXY: the reverse proxies whose X-Forwarded-* headers are believed (core/proxy.ts).
   * Empty = the default, "loopback" (this machine only). Checked when the server starts: a value it cannot use stops it.
   */
  trustProxy: string;
  /** Fallbacks for integration keys when not set in Settings. */
  ticketmasterApiKey: string;
  /** This server's own Google "OAuth client" for Google Calendar (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET): both or neither. */
  googleClientId: string;
  googleClientSecret: string;
  /** DVLA Vehicle Enquiry Service key (DVLA_API_KEY). */
  dvlaApiKey: string;
  /** Settings → Integrations → Server diagnostics, and the routes behind it (HOMEWICK_DIAGNOSTICS=1). Self-hosted only: never on Homewick Cloud or the public demo. */
  diagnostics: boolean;
  /** Homewick Cloud only (HOMEWICK_CLOUD_CONNECTIONS): the optional connections offered there. See core/reach.ts. */
  cloudConnections: string[];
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
  /** Do not run the helper at all on a system that cannot fully shut it away from the household's data. Off by default. */
  councilBinsRequireIsolation: boolean;
  /**
   * Which licence signing keys this server asks to trust (core/licensing/keys.ts). HOMEWICK_LICENCE_TRUST=staging
   * asks for the licensing service's staging keys instead of its production keys (never both). It is honoured
   * only in private development and CI: not when NODE_ENV=production, and not without the private keys file.
   */
  licenceTrust: 'production' | 'staging';
  /**
   * Homewick Cloud only (HOMEWICK_AI_GATEWAY_URL and HOMEWICK_AI_GATEWAY_TOKEN, both set): Ember uses the
   * Homewick Cloud AI gateway with this household's own credential, and nobody can change that in the app
   * (modules/assistant/providers/cloud.ts, docs/cloud/ember-gateway-contract.md). Null on a self-hosted
   * server. The token is never stored, returned, logged or exported.
   */
  aiGateway: AiGatewayConfig | null;
  /** Tests only, through buildApp overrides: trust these keys instead (never read from the environment). */
  licenceTestKeys?: { kid: string; x: string }[];
  /** Tests only: the clock the licence service uses. */
  licenceClock?: () => number;
  /**
   * Homewick Cloud (managed hosting) only, HOMEWICK_CLOUD=1. The Cloud engine sets this household's installation
   * ID (HOMEWICK_INSTALLATION_ID) and keeps its signed Cloud licence in a file (HOMEWICK_CLOUD_LICENCE_FILE,
   * default <DATA_DIR>/cloud/licence); Homewick reports its licence state to HOMEWICK_CLOUD_STATUS_FILE (default
   * <DATA_DIR>/cloud/status.json). HOMEWICK_CLOUD_RESTORE=1 lets an admin restore a local backup (the host restarts Homewick on exit code 75). Null = self-hosted. See docs/cloud/integration.md.
   */
  cloud: { installationId: string; licenceFile: string; statusFile: string; restore?: boolean } | null;
  /**
   * HOMEWICK_RESTORE_IN_APP=1 on a self-hosted server: an admin can restore a backup from Settings → Backups. That stops
   * Homewick (exit code 75), so whoever sets it says that Docker, systemd or the like starts it again.
   */
  restoreInApp: boolean;
  /** Third-party data providers: licensing posture, operator approvals and server-only credentials (core/providers). */
  providers: ProviderConfig;
}

export interface ProviderConfig {
  /**
   * Is this server run commercially? Always on Homewick Cloud; HOMEWICK_COMMERCIAL=1 says so for a self-hosted
   * server that is (a business running it for others, say). Providers without a commercial licence stay off.
   */
  commercial: boolean;
  /** Contact for the User-Agent that identifies Homewick to providers (HOMEWICK_PROVIDER_CONTACT). */
  contact: string;
  /**
   * Operator approvals, provider id → reference (HOMEWICK_PROVIDER_APPROVALS="awin=AWIN-123,skiddle-affiliate=SK-9").
   * A reference records the agreement that allows a provider; without one an agreement-required provider stays off.
   */
  approvals: Record<string, string>;
  /** Open-Meteo commercial subscription key (HOMEWICK_OPEN_METEO_API_KEY). Never sent to the browser. */
  openMeteoApiKey: string;
  /** Awin publisher API key (HOMEWICK_AWIN_API_KEY) and the approved advertisers' feed ids (HOMEWICK_AWIN_FEED_IDS). */
  awinApiKey: string;
  awinFeedIds: string[];
  /** Skiddle affiliate XML feed addresses issued under the affiliate agreement (HOMEWICK_SKIDDLE_FEED_URLS). */
  skiddleFeedUrls: string[];
}

/** "a=1, b=2" (commas or new lines) → { a: '1', b: '2' }. Ids are lower case; empty references are ignored. */
export function parseApprovals(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (raw ?? '').split(/[,\n]/)) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const id = part.slice(0, i).trim().toLowerCase();
    const ref = part.slice(i + 1).trim();
    if (/^[a-z0-9-]{2,40}$/.test(id) && /^[\x21-\x7e][\x20-\x7e]{1,199}$/.test(ref)) out[id] = ref;
  }
  return out;
}

const listOf = (raw: string | undefined): string[] =>
  [...new Set((raw ?? '').split(/[\s,]+/).map((v) => v.trim()).filter(Boolean))];

/** The Google client from the environment. Half a pair is no use to anyone, so it counts as neither. */
export function googleClient(env: NodeJS.ProcessEnv): { googleClientId: string; googleClientSecret: string } {
  const googleClientId = (env.GOOGLE_CLIENT_ID ?? '').trim();
  const googleClientSecret = (env.GOOGLE_CLIENT_SECRET ?? '').trim();
  return googleClientId && googleClientSecret ? { googleClientId, googleClientSecret } : { googleClientId: '', googleClientSecret: '' };
}

export function providerConfig(env: NodeJS.ProcessEnv, cloud: boolean): ProviderConfig {
  return {
    commercial: cloud || env.HOMEWICK_COMMERCIAL === '1',
    contact: (env.HOMEWICK_PROVIDER_CONTACT ?? '').trim() || 'https://homewick.app/',
    approvals: parseApprovals(env.HOMEWICK_PROVIDER_APPROVALS),
    openMeteoApiKey: (env.HOMEWICK_OPEN_METEO_API_KEY ?? '').trim(),
    awinApiKey: (env.HOMEWICK_AWIN_API_KEY ?? '').trim(),
    awinFeedIds: listOf(env.HOMEWICK_AWIN_FEED_IDS).filter((v) => /^\d{1,10}$/.test(v)),
    skiddleFeedUrls: listOf(env.HOMEWICK_SKIDDLE_FEED_URLS),
  };
}

export interface AiGatewayConfig {
  /** Base URL of the gateway, without a trailing slash. */
  url: string;
  /** This household's gateway credential (never the real Anthropic key). */
  token: string;
}

/**
 * A host that can only be inside Homewick Cloud's own network: a single-word Docker service name
 * (e.g. tenant-bridge-gateway), localhost, or a loopback or private IP (10/8, 172.16/12, 192.168/16,
 * 127/8, fc00::/7, ::1). Anything else must use https.
 */
export function isPrivateGatewayHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost') return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (host.includes(':')) return host === '::1' || /^f[cd][0-9a-f]{0,2}:/.test(host);
  // A single label: a name only the local network (Docker's DNS) can answer for.
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(host) && !/^\d+$/.test(host);
}

/**
 * The Homewick Cloud AI gateway settings, or null when neither is set (self-hosted). A half-set or
 * unusable pair stops the server: a Cloud household must never quietly start without its managed AI.
 * Errors name the variable, never its value.
 */
export function parseAiGateway(rawUrl: string | undefined, rawToken: string | undefined): AiGatewayConfig | null {
  const urlText = (rawUrl ?? '').trim();
  const token = (rawToken ?? '').trim();
  if (!urlText && !token) return null;
  if (!urlText || !token) throw new Error('HOMEWICK_AI_GATEWAY_URL and HOMEWICK_AI_GATEWAY_TOKEN must be set together (Homewick Cloud only). Leave both unset on a self-hosted server.');
  let url: URL;
  try {
    url = new URL(urlText);
  } catch {
    throw new Error('HOMEWICK_AI_GATEWAY_URL is not a valid address.');
  }
  // Plain http only inside the host: the gateway on Homewick Cloud's private Docker network, or this machine.
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isPrivateGatewayHost(url.hostname)))
    throw new Error('HOMEWICK_AI_GATEWAY_URL must start with https://, unless it is a private address (a single-word host name, localhost or a private IP).');
  if (url.username || url.password) throw new Error('HOMEWICK_AI_GATEWAY_URL must not contain a user name or password: the credential goes in HOMEWICK_AI_GATEWAY_TOKEN.');
  if (url.search || url.hash) throw new Error('HOMEWICK_AI_GATEWAY_URL must not have a query or fragment.');
  if (!/^[\x21-\x7e]{32,512}$/.test(token)) throw new Error('HOMEWICK_AI_GATEWAY_TOKEN must be 32 to 512 visible characters, with no spaces.');
  return { url: `${url.origin}${url.pathname.replace(/\/+$/, '')}`, token };
}

/** A positive whole number from the environment, or the fallback. */
function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const env = process.env;
  checkRenamedEnv(env);
  // A data folder given in code (tests, the restoration test) brings its own database path with it.
  const dataDir = path.resolve(overrides.dataDir ?? env.DATA_DIR ?? path.join(repoRoot, 'data'));
  return {
    port: Number(env.PORT ?? 4000),
    host: env.HOST ?? '0.0.0.0',
    dataDir,
    dbFile: path.join(dataDir, DB_FILE_NAME),
    webDist: path.resolve(env.WEB_DIST ?? path.join(repoRoot, 'web/dist')),
    publicUrl: (env.PUBLIC_URL ?? '').replace(/\/$/, ''),
    disableJobs: envValue('HOMEWICK_DISABLE_JOBS', env) === '1',
    upgradeCheck: true,
    allowDowngrade: envValue('HOMEWICK_ALLOW_DOWNGRADE', env) === '1',
    demo: envValue('HOMEWICK_DEMO', env) === '1',
    setupToken: envValue('HOMEWICK_SETUP_TOKEN', env) ?? '',
    setupCodeAuto: env.NODE_ENV !== 'test' && !env.VITEST && envValue('HOMEWICK_DEMO', env) !== '1',
    trustProxy: (envValue('HOMEWICK_TRUST_PROXY', env) ?? '').trim(),
    ticketmasterApiKey: (env.TICKETMASTER_API_KEY ?? '').trim(),
    ...googleClient(env),
    dvlaApiKey: (env.DVLA_API_KEY ?? '').trim(),
    diagnostics: (env.HOMEWICK_DIAGNOSTICS ?? '').trim() === '1' && env.HOMEWICK_CLOUD !== '1' && envValue('HOMEWICK_DEMO', env) !== '1',
    cloudConnections: env.HOMEWICK_CLOUD === '1' ? listOf(env.HOMEWICK_CLOUD_CONNECTIONS).map((v) => v.toLowerCase()) : [],
    anthropicApiKey: (env.ANTHROPIC_API_KEY ?? '').trim(),
    anthropicModel: env.ANTHROPIC_MODEL ?? '',
    councilBinsPython: (env.COUNCIL_BINS_PYTHON ?? '').trim(),
    councilBinsWebdriver: (env.COUNCIL_BINS_WEBDRIVER ?? '').trim(),
    councilBinsTimeoutMs: positiveInt(env.COUNCIL_BINS_TIMEOUT_MS, 120_000),
    councilBinsRequireIsolation: (env.COUNCIL_BINS_REQUIRE_ISOLATION ?? '').trim() === '1',
    licenceTrust: env.HOMEWICK_LICENCE_TRUST === 'staging' ? 'staging' : 'production',
    cloud: cloudConfig(env, dataDir),
    restoreInApp: (env.HOMEWICK_RESTORE_IN_APP ?? '').trim() === '1',
    providers: providerConfig(env, env.HOMEWICK_CLOUD === '1'),
    aiGateway: 'aiGateway' in overrides ? null : parseAiGateway(env.HOMEWICK_AI_GATEWAY_URL, env.HOMEWICK_AI_GATEWAY_TOKEN),
    ...overrides,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Managed Cloud settings, or null when self-hosted. A Cloud household without a valid installation ID does not start. */
export function cloudConfig(env: NodeJS.ProcessEnv, dataDir: string): Config['cloud'] {
  if (env.HOMEWICK_CLOUD !== '1') return null;
  const installationId = (env.HOMEWICK_INSTALLATION_ID ?? '').trim().toLowerCase();
  if (!UUID.test(installationId)) throw new Error('HOMEWICK_CLOUD=1 needs HOMEWICK_INSTALLATION_ID, this household\'s installation ID (a UUID).');
  // A Cloud household is on the internet from the start, so its first-run setup must ask for the code from the welcome email.
  if ((envValue('HOMEWICK_SETUP_TOKEN', env) ?? '').length < 16) throw new Error('HOMEWICK_CLOUD=1 needs HOMEWICK_SETUP_TOKEN (or the older HEARTH_SETUP_TOKEN), a setup code of at least 16 characters.');
  // Cloud households use only the managed AI gateway: never a household's own key, even one saved before moving to Cloud.
  if (!(env.HOMEWICK_AI_GATEWAY_URL ?? '').trim() || !(env.HOMEWICK_AI_GATEWAY_TOKEN ?? '').trim()) {
    throw new Error('HOMEWICK_CLOUD=1 needs HOMEWICK_AI_GATEWAY_URL and HOMEWICK_AI_GATEWAY_TOKEN: a Cloud household uses only the managed AI gateway.');
  }
  return {
    installationId,
    licenceFile: path.resolve((env.HOMEWICK_CLOUD_LICENCE_FILE ?? '').trim() || path.join(dataDir, 'cloud', 'licence')),
    statusFile: path.resolve((env.HOMEWICK_CLOUD_STATUS_FILE ?? '').trim() || path.join(dataDir, 'cloud', 'status.json')),
    // Restoring restarts Homewick, so it is only offered once the host says it restarts it (exit code 75).
    restore: env.HOMEWICK_CLOUD_RESTORE === '1',
  };
}
