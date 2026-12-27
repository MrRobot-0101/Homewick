/**
 * Integration health: how each outside service Homewick talks to is doing. It is a record for whoever runs the server;
 * what a household is told comes from it, in plain words, through modules/integrations.
 *
 * Areas call `app.services.health?.report(name, { status, ok, message, verified, detail })` on every
 * success and failure. Core keeps the last state per integration in `integration_health` (status,
 * last success, last error and its message). Credentials are never stored: messages and details are
 * scrubbed of anything that looks like a key, token or password, and of the household's own secret
 * values, before they are written.
 *
 * `list()` gives the services in use here (IN_USE): what they last reported, or `unknown` when set up but not heard
 * from yet. Anything not in use is left out, whatever the table still holds about it.
 * `GET /api/admin/integrations` answers the same, only where server diagnostics are switched on.
 *
 * Remote access (Pangolin or any reverse proxy): Homewick cannot test the tunnel. It reports only what it
 * can see — whether requests arrive with a forwarded https host matching PUBLIC_URL, and when one last did.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { IntegrationHealth, IntegrationStatus, ProviderId } from '@homewick/shared';
import { diagnosticsRoute } from './diagnostics.js';
import { entitled } from './licensing/index.js';
import type { Migration, PlatformServices } from './types.js';
import { nowIso } from './util.js';

export const healthMigrations: Migration[] = [
  {
    id: 'health-001-init',
    sql: `CREATE TABLE integration_health (
      name TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      status TEXT NOT NULL,
      message TEXT,
      last_success_at TEXT,
      last_error_at TEXT,
      last_error_message TEXT,
      last_report_at TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      detail TEXT NOT NULL DEFAULT '{}'
    );`,
  },
];

type Detail = Record<string, string | number | boolean | null>;
type Report = Parameters<NonNullable<PlatformServices['health']>['report']>[1];

const STATUSES: readonly IntegrationStatus[] = ['ok', 'warning', 'error', 'off', 'unknown'];

/** Friendly names for the integrations Homewick knows about. Anything else shows the label it reported. */
export const INTEGRATION_LABELS: Record<string, string> = {
  weather: 'Weather',
  geocode: 'Town and postcode search',
  places: 'Address search (OpenStreetMap)',
  'map-tiles': 'Map tiles',
  'bank-holidays': 'Bank holidays (GOV.UK)',
  'council-bins': 'Bin days from the council',
  anthropic: 'Ember (Anthropic)',
  push: 'Phone notifications (web push)',
  homeassistant: 'Home Assistant',
  gcal: 'Google Calendar',
  dvla: 'DVLA vehicle look-up',
  'fuel-prices': 'Fuel prices',
  'energy-reference': 'Energy price reference data',
  ticketmaster: 'Nearby events (Ticketmaster)',
  'deal-feeds': 'Deal feeds',
  pangolin: 'Remote access',
};

const SECRET_KEY = /(pass(word)?|secret|token|api[-_]?key|apikey|^key$|_key$|-key$|^pin(code|hash)?$|[_-]pin$|^pin[_-]|auth|cookie|session|credential|bearer)/i;
const SECRET_PATTERNS: RegExp[] = [
  /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi,
  /\b(sk-ant-|sk-|ghp_|gho_|xox[abp]-|ya29\.)[A-Za-z0-9._-]{6,}/g,
  /\b(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*)/g, // JWTs (Home Assistant tokens)
  /([?&;\s]|^)((access_|refresh_|id_)?token|api[-_]?key|apikey|key|secret|client_secret|password|pin|code)=([^&\s"']+)/gi,
  /(["']?(?:(?:access_|refresh_|id_)?token|api[-_]?key|client_secret|secret|password|private_key|authorization)["']?)\s*:\s*(?:"[^"]*"|'[^']*')/gi,
  /\/\/[^/\s:@]+:[^/\s@]+@/g, // user:password@host in addresses
  /\b(AIza[0-9A-Za-z_-]{30,}|gsk_[A-Za-z0-9]{10,}|sk_(?:live|test)_[A-Za-z0-9]{8,}|rk_(?:live|test)_[A-Za-z0-9]{8,}|1\/\/[0-9A-Za-z_-]{20,})/g, // provider keys and Google refresh tokens
  /(\/\/)[^/\s@]{8,}@/g, // https://<token>@host
  /([?&;\s]|^)(x-api-key|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|secret|password|passwd|pwd|authorization|token)\s*[=:]\s*(?!••)(?:(?:Token|Key|Bearer|Basic)\s+)?[^&\s"',;]{3,}/gi, // key=value and header echoes in any text
  /([?&;\s]|^)(appid|app[-_]?id|auth|signature|x-amz-signature|sig)=[^&\s"',;]+/gi,
  /\/(?:apikey|api[-_]key|token|key|secret|private[-_][A-Za-z0-9_-]+|webhook|hook)\/[A-Za-z0-9_-]{8,}/gi, // a secret in a URL path
  /\/private-[A-Za-z0-9_-]{8,}\//gi, // Google's private calendar address
];

/** Remove anything that looks like a credential from free text. `known` are the household's own secret values. */
export function scrubSecrets(text: string, known: string[] = []): string {
  let out = text;
  for (const value of known) {
    if (value && value.length >= 6) out = out.split(value).join('••••');
  }
  out = out.replace(SECRET_PATTERNS[0], (_m, kind: string) => `${kind} ••••`);
  out = out.replace(SECRET_PATTERNS[1], '••••');
  out = out.replace(SECRET_PATTERNS[2], '••••');
  out = out.replace(SECRET_PATTERNS[3], (_m, lead: string, name: string) => `${lead}${name}=••••`);
  out = out.replace(SECRET_PATTERNS[4], (_m, name: string) => `${name}: "••••"`);
  out = out.replace(SECRET_PATTERNS[5], '//••••@');
  out = out.replace(SECRET_PATTERNS[6], '••••');
  out = out.replace(SECRET_PATTERNS[7], '//••••@');
  out = out.replace(SECRET_PATTERNS[8], (_m, lead: string, name: string) => `${lead}${name}=••••`);
  out = out.replace(SECRET_PATTERNS[9], (_m, lead: string, name: string) => `${lead}${name}=••••`);
  out = out.replace(SECRET_PATTERNS[10], (m) => `${m.slice(0, m.lastIndexOf('/') + 1)}••••`);
  out = out.replace(SECRET_PATTERNS[11], '/private-••••/');
  return out.length > 400 ? `${out.slice(0, 397)}…` : out;
}

function scrubDetail(detail: unknown, known: string[]): Detail {
  const out: Detail = {};
  if (!detail || typeof detail !== 'object') return out;
  for (const [k, v] of Object.entries(detail as Record<string, unknown>).slice(0, 30)) {
    if (SECRET_KEY.test(k)) continue;
    if (v === null || typeof v === 'number' || typeof v === 'boolean') out[k.slice(0, 60)] = v;
    else if (typeof v === 'string') out[k.slice(0, 60)] = scrubSecrets(v, known).slice(0, 200);
  }
  return out;
}

interface Row {
  name: string;
  label: string;
  status: string;
  message: string | null;
  last_success_at: string | null;
  last_error_at: string | null;
  last_error_message: string | null;
  last_report_at: string;
  verified: number;
  detail: string;
}

const tableHas = (app: FastifyInstance, table: string, where = '1'): boolean => {
  try {
    const t = app.db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
    if (!t) return false;
    return !!app.db.prepare(`SELECT 1 FROM ${table} WHERE ${where} LIMIT 1`).get();
  } catch {
    return false;
  }
};

const homeSet = (app: FastifyInstance) => app.settings.get().latitude != null && app.settings.get().longitude != null;
const active = (app: FastifyInstance, ...ids: ProviderId[]) => ids.some((id) => app.providers.permits(id));

/**
 * When each service is in use here: switched on, set up, and part of an area this household has on. Only these are
 * ever listed. The table keeps the last thing every service reported, for good, so a row on its own means nothing: it
 * may be about something since removed, switched off or withdrawn. Areas add their own with `applies()`.
 * `silent`: listed as "not heard from yet" before its first report.
 */
const IN_USE: Record<string, { module?: string; silent?: boolean; when(app: FastifyInstance): boolean }> = {
  weather: { silent: true, when: (app) => homeSet(app) && active(app, 'met-norway', 'open-meteo-forecast') },
  geocode: { when: (app) => active(app, 'open-meteo-geocoding', 'postcodes-io', 'postcodes-io-places') },
  places: { when: (app) => active(app, 'osm-nominatim') },
  'map-tiles': { when: (app) => active(app, 'osm-tiles') || !!process.env.HOMEWICK_MAP_TILE_URL },
  'bank-holidays': { silent: true, when: (app) => app.settings.get().country === 'GB' && active(app, 'gov-uk-bank-holidays') },
  'council-bins': { silent: true, when: (app) => tableHas(app, 'home_council') && entitled(app, 'bins.councilIntegration') },
  // A provider added in Settings → Ember AI keeps its own key (ember_providers). On Homewick Cloud Ember is not the household's to set up.
  anthropic: {
    silent: true,
    when: (app) => !app.config.cloud && (!!app.settings.get().integrations.anthropicApiKey || tableHas(app, 'ember_providers', "kind = 'anthropic' AND enabled = 1 AND api_key != ''")),
  },
  push: { silent: true, when: (app) => tableHas(app, 'push_subscriptions') },
  // Smart home keeps its own address and token (smarthome_kv); the old settings field is usually blank.
  homeassistant: {
    module: 'smarthome',
    silent: true,
    when: (app) => !!app.settings.get().integrations.homeAssistantUrl || tableHas(app, 'smarthome_kv', "key = 'token' AND value NOT IN ('\"\"', '')"),
  },
  gcal: { silent: true, when: (app) => ((!!app.settings.get().integrations.googleClientId && !!app.settings.get().integrations.googleClientSecret) || tableHas(app, 'gcal_accounts')) && entitled(app, 'calendar.googleSync') },
  dvla: { module: 'vehicles', silent: true, when: (app) => !!app.settings.get().integrations.dvlaApiKey },
  'fuel-prices': { module: 'vehicles', when: () => true },
  'octopus-agile': { module: 'vehicles', when: () => true },
  'energy-reference': { module: 'renewals', when: () => true },
  ticketmaster: { module: 'discover', when: (app) => active(app, 'ticketmaster') },
  'deal-feeds': { module: 'discover', when: (app) => app.settings.get().integrations.dealFeeds.length > 0 },
  pangolin: { silent: true, when: (app) => !app.config.cloud && !!app.config.publicUrl },
};

const SILENT = "Set up, but Homewick hasn't heard from it yet";

/** Hosts a forwarded request may legitimately name for PUBLIC_URL (lower-case, no port for 443). */
function publicHost(publicUrl: string): string | null {
  try {
    const u = new URL(publicUrl);
    return u.host.toLowerCase();
  } catch {
    return null;
  }
}

export interface HealthService extends NonNullable<PlatformServices['health']> {
  list(): IntegrationHealth[];
  get(name: string): IntegrationHealth | null;
}

export function registerHealth(app: FastifyInstance): HealthService {
  const select = app.db.prepare('SELECT * FROM integration_health WHERE name = ?');
  const selectAll = app.db.prepare('SELECT * FROM integration_health');
  const upsert = app.db.prepare(
    `INSERT INTO integration_health (name, label, status, message, last_success_at, last_error_at, last_error_message, last_report_at, verified, detail)
     VALUES (@name, @label, @status, @message, @last_success_at, @last_error_at, @last_error_message, @last_report_at, @verified, @detail)
     ON CONFLICT(name) DO UPDATE SET label = excluded.label, status = excluded.status, message = excluded.message,
       last_success_at = excluded.last_success_at, last_error_at = excluded.last_error_at,
       last_error_message = excluded.last_error_message, last_report_at = excluded.last_report_at,
       verified = excluded.verified, detail = excluded.detail`,
  );

  /** Secrets kept in their own columns, as [sql, JSON-encoded?]. Tables that do not exist on this install are skipped. */
  const COLUMN_SECRETS: [string, boolean][] = [
    ['SELECT api_key AS v FROM ember_providers', false],
    ['SELECT value AS v FROM smarthome_kv WHERE key = \'token\'', true],
    ['SELECT refresh_token AS v FROM gcal_accounts', false],
    ['SELECT access_token AS v FROM gcal_accounts', false],
    ['SELECT secret AS v FROM discover_sources', false],
  ];
  let secretsCache: { at: number; values: string[] } | null = null;

  /** The household's own secret values, so they can be cut out of any message. Looked up at most every 10 seconds: health reports are frequent. */
  function knownSecrets(): string[] {
    if (secretsCache && Date.now() - secretsCache.at < 10_000) return secretsCache.values;
    const out: unknown[] = [];
    try {
      const i = app.settings.get().integrations;
      const c = app.config;
      out.push(i.ticketmasterApiKey, i.anthropicApiKey, i.googleClientSecret, i.googleClientId, i.dvlaApiKey, i.homeAssistantToken);
      out.push(c.anthropicApiKey, c.ticketmasterApiKey, c.googleClientSecret, c.googleClientId, c.dvlaApiKey, c.aiGateway?.token, c.providers?.openMeteoApiKey, c.providers?.awinApiKey, ...(c.providers?.skiddleFeedUrls ?? []));
    } catch {
      /* settings not ready yet */
    }
    for (const [sql, json] of COLUMN_SECRETS) {
      try {
        for (const r of app.db.prepare(sql).all() as { v: unknown }[]) {
          if (typeof r.v !== 'string') continue;
          if (!json) {
            out.push(r.v);
            continue;
          }
          try {
            out.push(JSON.parse(r.v));
          } catch {
            out.push(r.v);
          }
          out.push(r.v);
        }
      } catch {
        /* that table is not on this install */
      }
    }
    const values = [...new Set(out.filter((s): s is string => typeof s === 'string' && s.length >= 6))];
    secretsCache = { at: Date.now(), values };
    return values;
  }

  /** Last write per integration, so a chatty service (a poll every few seconds) doesn't write every time. */
  const lastWrite = new Map<string, { key: string; at: number }>();

  function report(name: string, s: Report): void {
    try {
      const id = String(name).trim().toLowerCase().slice(0, 40);
      if (!id) return;
      const status: IntegrationStatus = STATUSES.includes(s?.status) ? s.status : 'unknown';
      const ok = s.ok ?? (status === 'ok' ? true : status === 'error' ? false : undefined);
      const known = knownSecrets();
      const message = s.message ? scrubSecrets(String(s.message), known) : null;
      const detail = scrubDetail(s.detail, known);
      const verified = s.verified === true ? 1 : 0;
      const prev = select.get(id) as Row | undefined;
      const now = nowIso();
      const label = (s.label && scrubSecrets(String(s.label), known).slice(0, 80)) || prev?.label || INTEGRATION_LABELS[id] || id;

      const key = JSON.stringify([label, status, ok, message, verified, detail]);
      const last = lastWrite.get(id);
      if (prev && last && last.key === key && Date.now() - last.at < 60_000) return;

      upsert.run({
        name: id,
        label,
        status,
        message,
        last_success_at: ok === true ? now : (prev?.last_success_at ?? null),
        last_error_at: ok === false ? now : (prev?.last_error_at ?? null),
        last_error_message: ok === false ? message : (prev?.last_error_message ?? null),
        last_report_at: now,
        verified,
        detail: JSON.stringify(detail),
      });
      lastWrite.set(id, { key, at: Date.now() });
    } catch (err) {
      // Health reporting must never break the caller.
      app.log.warn({ err, integration: name }, 'could not record integration health');
    }
  }

  function fromRow(r: Row): IntegrationHealth {
    let detail: Detail = {};
    try {
      detail = JSON.parse(r.detail) as Detail;
    } catch {
      /* keep empty */
    }
    if (r.last_error_message && r.status !== 'error' && r.last_error_at) detail.lastProblem = r.last_error_message;
    detail.lastHeardAt = r.last_report_at;
    return {
      name: r.name,
      label: r.label,
      status: (STATUSES as readonly string[]).includes(r.status) ? (r.status as IntegrationStatus) : 'unknown',
      message: r.message,
      lastSuccessAt: r.last_success_at,
      lastErrorAt: r.last_error_at,
      verified: r.verified === 1,
      detail,
    };
  }

  const vouched = new Map<string, () => boolean>();
  function applies(name: string, inUse: () => boolean): void {
    vouched.set(name, inUse);
  }

  function inUse(name: string): boolean {
    try {
      const known = Object.hasOwn(IN_USE, name) ? IN_USE[name]! : null;
      if (known) return (!known.module || app.moduleEnabled(known.module)) && known.when(app);
      return vouched.get(name)?.() ?? false;
    } catch {
      return false;
    }
  }

  function list(): IntegrationHealth[] {
    const rows = new Map((selectAll.all() as Row[]).map((r) => [r.name, fromRow(r)]));
    const out: IntegrationHealth[] = [];
    for (const h of rows.values()) if (h.status !== 'off' && inUse(h.name)) out.push(h);
    for (const [name, k] of Object.entries(IN_USE)) {
      const said = rows.get(name);
      if (k.silent && (!said || said.status === 'off') && inUse(name)) out.push({ ...blank(name), message: SILENT });
    }
    const rank: Record<IntegrationStatus, number> = { error: 0, warning: 1, unknown: 2, ok: 3, off: 4 };
    return out.sort((a, b) => rank[a.status] - rank[b.status] || a.label.localeCompare(b.label));
  }

  const blank = (name: string): IntegrationHealth => ({
    name,
    label: INTEGRATION_LABELS[name] ?? name,
    status: 'unknown',
    message: null,
    lastSuccessAt: null,
    lastErrorAt: null,
    verified: false,
    detail: {},
  });

  const get = (name: string) => list().find((h) => h.name === name) ?? null;

  /* ── Remote access: what the server can see of requests arriving through the proxy ── */
  // When something seen here was last recorded: one time for all of it.
  let lastProxyAt = 0;
  app.addHook('onRequest', async (req: FastifyRequest) => {
    const expected = app.config.publicUrl ? publicHost(app.config.publicUrl) : null;
    // The entry the nearest proxy added (the last), as Fastify reads it.
    const fwdHost = (String(req.headers['x-forwarded-host'] ?? '').split(',').pop() ?? '').trim().toLowerCase();
    if (!fwdHost) return;
    const peer = String(req.socket.remoteAddress ?? '').replace(/^::ffff:/i, '');
    if (!app.proxyTrust.trusts(req.socket.remoteAddress)) {
      // Proxy headers from a connection Homewick does not believe: ignored (core/proxy.ts). Say so, once a minute at most,
      // and only when one of the household's own trusted devices came through it: anyone who can reach the port can
      // send these headers, and the advice below must never name a stranger's machine as "your proxy".
      if (!req.homewickDevice) return;
      if (Date.now() - lastProxyAt < 60_000) return;
      lastProxyAt = Date.now();
      app.log.warn(`Ignored X-Forwarded-* headers from ${peer}, which HOMEWICK_TRUST_PROXY does not list. If that is your reverse proxy, add its address (see "Reverse proxies" in docs/SECURITY.md).`);
      report('pangolin', {
        status: 'warning',
        ok: false,
        message: `One of your trusted devices reached Homewick through a proxy at ${peer.slice(0, 60)} that Homewick does not trust, so it cannot tell who is connecting or whether they use https. Add it to HOMEWICK_TRUST_PROXY if it is your reverse proxy.`,
        verified: false,
        detail: { publicHost: expected ?? '', untrustedProxy: peer.slice(0, 60) },
      });
      return;
    }
    if (!expected) return;
    const fwdProto = (String(req.headers['x-forwarded-proto'] ?? '').split(',').pop() ?? '').trim().toLowerCase();
    const matches = fwdHost === expected && fwdProto === 'https';
    // At most one write a minute.
    if (Date.now() - lastProxyAt < 60_000) return;
    lastProxyAt = Date.now();
    if (matches) {
      report('pangolin', {
        status: 'ok',
        ok: true,
        message: `Requests are arriving through ${expected} over https`,
        verified: false,
        detail: { publicHost: expected, lastForwardedAt: nowIso() },
      });
    } else {
      report('pangolin', {
        status: 'warning',
        ok: false,
        message:
          fwdProto !== 'https'
            ? `A request came through the proxy without https (as ${fwdHost}). Check the proxy forwards https.`
            : `A request came through the proxy as ${fwdHost}, which doesn't match PUBLIC_URL (${expected}).`,
        verified: false,
        detail: { publicHost: expected, seenHost: fwdHost.slice(0, 100), seenProto: fwdProto.slice(0, 10) },
      });
    }
  });

  // Everything above, as recorded: for whoever runs the server, when they have switched it on (core/diagnostics.ts).
  app.get('/api/admin/integrations', diagnosticsRoute(app), async (): Promise<IntegrationHealth[]> => list());

  const service: HealthService = { report, list, get, applies };
  app.services.health = service;
  return service;
}
