import { cleanModuleKeys, jobModule, prefsMigrations, registerModules } from './core/modules.js';
import { layoutMigrations, registerLayouts } from './core/layouts.js';
import { createRegistry, registerRegistry } from './core/registry.js';
import { healthMigrations, registerHealth } from './core/health.js';
import { appVersion, backupDirFor, backupMigrations, registerBackup, restoresInApp } from './core/backup.js';
import { prepareStartup, recordStartup, registerUpdateNotice, type PreparedStartup } from './core/upgrade.js';
import { registerUpdateCheck } from './core/update-check.js';
import { applyPendingRestore, finishRestore, protectionBefore, revertRestore, undoInterruptedRestore } from './core/restore.js';
import { carriedByRestore, takeInCarried, undoInterruptedSwap } from './core/restore-files.js';
import { registerExport } from './core/export.js';
import { onboardingMigrations, registerOnboarding } from './core/onboarding.js';
import { createPlatform, platformMigrations, registerPlatform } from './core/platform/index.js';
import { idempotencyMigrations, registerIdempotency } from './core/idempotency.js';
import { jobAllowed, licensingMigrations, registerLicensing } from './core/licensing/index.js';
import { providerMigrations, registerProviders } from './core/providers/service.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import type { ApiError, HouseholdSettings, SettingsPatch } from '@homewick/shared';
import { loadConfig, type Config } from './core/config.js';
import { parseTrustProxy, redactLogUrl } from './core/proxy.js';
import { installNetworkGuard, prepareDemoDataDir } from './core/demo.js';
import { registerDemoGuard } from './core/demo-guard.js';
import { openDb, optimiseDb, runMigrations } from './core/db.js';
import { DB_FILE_NAME, prepareDatabaseFile } from './core/datafile.js';
import { legacyEnvUse } from './core/env.js';
import { createBus } from './core/bus.js';
import { createSettingsStore, refuseNewServiceKeys, sanitiseSettings, settingsMigrations, appearanceMigrations, withoutMaskedSecrets } from './core/settings.js';
import { authMigrations, registerAuth } from './core/auth.js';
import { settingsForViewer, watchDisplayAreas } from './core/devices.js';
import { HttpError, httpError } from './core/util.js';
import { webFileCacheControl, webFileOptions } from './core/web-files.js';
import type { Scheduler } from './core/types.js';
import './core/types.js';
import { modules } from './modules/index.js';

/**
 * The content security policy for the web app's own pages. The page has one small script written into it (it sets
 * the colours before the first paint): that script is allowed by its hash, worked out from the page as built, so
 * it keeps working when the page changes and nothing else written into a page can ever run.
 */
/** Homewick Cloud pages also talk to start.homewick.app (a parent hands a wall display its ticket there; core/trust.ts). */
export function pageSecurityPolicy(indexHtml: string, opts: { cloud?: boolean } = {}): string {
  const hashes = [...indexHtml.matchAll(/<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => `'sha256-${crypto.createHash('sha256').update(m[1] ?? '', 'utf8').digest('base64')}'`);
  return [
    "default-src 'self'",
    `script-src ${["'self'", ...hashes].join(' ')}`,
    // Components set sizes and colours with style attributes.
    "style-src 'self' 'unsafe-inline'",
    // Photos and avatars (blob:, data:) and cover pictures from event and offer listings (https:).
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "media-src 'self' blob: data:",
    opts.cloud ? "connect-src 'self' https://start.homewick.app" : "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** A %-escape of a character that never needs one (RFC 3986 unreserved: letters, digits, - . _ ~). */
const ESCAPED_UNRESERVED = /%(?:3[0-9]|4[1-9a-f]|5[0-9a]|6[1-9a-f]|7[0-9a]|2[de]|5f|7e)/i;

/** How long what is sent with a request has to arrive when nobody is signed in: a few lines, for signing in or joining. */
export const SIGNED_OUT_BODY_MS = 60_000;

/**
 * Reads that hold health data, what was said to Ember, or where someone is: answered with `Cache-Control: no-store`.
 * So is "Places near you", whose sources limit how long their places may be kept.
 * The web app's offline cache leaves the same addresses out (web/src/pwa/cachePolicy.ts); this covers older apps
 * still running an earlier service worker, and anything between the browser and Homewick.
 */
const NEVER_STORED: RegExp[] = [
  /^\/api\/medicines(\/|$)/,
  /^\/api\/assistant\/(?!(status|prefs)$)/,
  /^\/api\/admin\/ember\/children(\/|$)/,
  /^\/api\/location(\/(?!prefs$)|$)/,
  /^\/api\/(places|place-reminders)(\/|$)/,
  // Reads that gather from those areas, address and area searches, and the smart home (who is in).
  /^\/api\/(search|trash|geocode)(\/|$)/,
  /^\/api\/smarthome(\/(?!status$)|$)/,
  /^\/api\/discover\/planner\/areas$/,
  /^\/api\/discover\/places(\/|$)/,
  // The activity log (sign-ins and devices, who logged a dose), and the reminders still to come.
  /^\/api\/activity(\/|$)/,
  /^\/api\/notifications\/upcoming$/,
];
export const neverStored = (pathname: string): boolean => NEVER_STORED.some((re) => re.test(pathname));

export async function buildApp(overrides: Partial<Config> = {}): Promise<FastifyInstance> {
  const config = loadConfig(overrides);
  if (config.demo) {
    // Before anything touches the folder or the network: a demo never opens a real household's data
    // and never talks to the outside world (core/demo.ts).
    prepareDemoDataDir(config.dataDir);
    // The database may live elsewhere (DB_FILE): its folder must be a demo folder too.
    if (config.dbFile !== ':memory:' && path.resolve(path.dirname(config.dbFile)) !== path.resolve(config.dataDir)) prepareDemoDataDir(path.dirname(config.dbFile));
    installNetworkGuard();
  }
  // Forwarded headers are believed only from the proxies HOMEWICK_TRUST_PROXY lists (core/proxy.ts); a value
  // that cannot be used stops the server here, before it listens.
  const proxyTrust = parseTrustProxy(config.trustProxy);
  const app = Fastify({
    logger:
      process.env.NODE_ENV === 'test' || process.env.VITEST
        ? false
        : {
            level: process.env.LOG_LEVEL ?? 'info',
            // Feed addresses, invite codes and the codes in sign-in links are never written to the log (core/proxy.ts).
            serializers: { req: (req: { method: string; url: string }) => ({ method: req.method, url: redactLogUrl(req.url) }) },
          },
    trustProxy: (address: string) => proxyTrust.trusts(address),
    bodyLimit: 2 * 1024 * 1024,
    // A request has half an hour to arrive in full (a large video over a slow home connection), then its
    // connection is closed: nobody can hold one open for ever by sending a request a byte at a time.
    requestTimeout: 30 * 60_000,
    // Not a line for every request: a wall display and a few phones make tens of thousands a day, which fills a
    // Raspberry Pi's card with logs nobody reads. Failed and slow requests are still logged (below).
    logController: new LogController({ disableRequestLogging: true }),
  });
  app.addHook('onResponse', async (req, reply) => {
    const ms = reply.elapsedTime;
    if (reply.statusCode >= 500) req.log.error({ req, statusCode: reply.statusCode, ms: Math.round(ms) }, 'request failed');
    else if (ms > 3_000 && !(req.url.split('?')[0] ?? '').startsWith('/api/stream')) req.log.warn({ req, statusCode: reply.statusCode, ms: Math.round(ms) }, 'slow request');
  });
  // The half hour above is for a signed-in member's upload. Anyone else is given a minute. This hook comes before the
  // sign-in check, so it covers refused requests too; who is asking is looked at when the minute is up.
  app.addHook('onRequest', async (req) => {
    const sending = Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined;
    if (!sending || req.raw.complete !== false) return;
    const timer = setTimeout(() => {
      if (!req.auth && !req.raw.complete) req.raw.socket.destroy();
    }, SIGNED_OUT_BODY_MS);
    timer.unref();
    req.raw.once('close', () => clearTimeout(timer));
  });
  // One spelling per address. The router decodes %-escapes before it matches a route, but the sign-in,
  // licensing and area checks read the address as sent, so "/%61pi/members" would reach /api/members
  // without them. No browser or app escapes a letter, digit, "-", ".", "_" or "~", and a "#" never belongs
  // in a request, so either one is refused before anything else looks at the request.
  app.addHook('onRequest', async (req) => {
    const target = req.raw.url ?? req.url;
    // A request names a path on this server ("/api/…"). The other forms HTTP allows (a whole address, as sent
    // to a forwarding proxy, or "*") are never sent by a browser, the app or a reverse proxy, and the checks
    // below read the path as written, so they are refused here.
    if (!target.startsWith('/')) throw httpError(400, 'bad_address', 'That address isn’t written the usual way.');
    const q = target.indexOf('?');
    const pathname = q === -1 ? target : target.slice(0, q);
    if (pathname.includes('#') || ESCAPED_UNRESERVED.test(pathname)) throw httpError(400, 'bad_address', 'That address isn’t written the usual way.');
  });
  // Every API route as registered, so a test can check each one against the licensing rules (core/licensing).
  const routeTable: { method: string; url: string }[] = [];
  app.addHook('onRoute', (r) => {
    for (const method of [r.method].flat()) if (r.url.startsWith('/api/')) routeTable.push({ method: String(method), url: r.url });
  });
  app.decorate('routeTable', routeTable);
  const jobTable: string[] = [];
  // Every background job by name (recorded even when jobs are disabled), for the same audit.
  app.decorate('jobTable', jobTable as readonly string[]);

  // First of all, whatever the settings: a restore that was cut short may have left the household's data moved aside.
  undoInterruptedSwap(config.dataDir, app.log);
  undoInterruptedRestore(config.dataDir, config.dbFile, app.log);
  // What a restore by hand kept for this release, if nothing has run on the database since (core/restore-files.ts).
  // Looked at before anything opens or copies it.
  const carried = config.dbFile === path.join(config.dataDir, DB_FILE_NAME) ? carriedByRestore(config.dataDir, app.log) : null;

  // An install from before the rename has hearth.db: copy it to homewick.db (and check the copy) before anything
  // opens the database. Refuses, changing nothing, when it can't be sure which file is the household's (core/datafile.ts).
  if (config.dbFile === path.join(config.dataDir, DB_FILE_NAME)) {
    const state = await prepareDatabaseFile(config.dataDir, { log: app.log, appVersion: appVersion() });
    // Said once, on the very first start: an existing install whose data volume was not attached looks just like this.
    if (state === 'fresh' && !config.demo) {
      app.log.warn(
        `No household data in ${config.dataDir} yet, so this is a new household. If you expected an existing one, stop Homewick now: ` +
          'its data folder or volume is not attached (see "Switching to the 0.8.7 compose.yaml" in docs/INSTALL.md).',
      );
    }
  }
  const { legacy: legacyEnv } = legacyEnvUse();
  if (legacyEnv.length) app.log.info(`Using ${legacyEnv.join(', ')}: these older names still work; the HOMEWICK_ names are preferred (see .env.example).`);

  const migrations = [...settingsMigrations, ...authMigrations, ...appearanceMigrations, ...prefsMigrations, ...layoutMigrations, ...healthMigrations, ...backupMigrations, ...onboardingMigrations, ...platformMigrations, ...idempotencyMigrations, ...licensingMigrations, ...providerMigrations, ...modules.flatMap((m) => m.migrations ?? [])];
  // A restore an admin asked for is carried out now, before the database opens (core/restore.ts).
  const restoring = await applyPendingRestore({
    dataDir: config.dataDir,
    dbFile: config.dbFile,
    backupDir: backupDirFor(config.dataDir),
    knownMigrations: migrations.map((m) => m.id),
    cloud: Boolean(config.cloud),
    enabled: Boolean(config.cloud) || restoresInApp(config),
    log: app.log,
  });
  const giveUpRestore = async (err: unknown) => {
    if (!restoring) return;
    app.log.error({ err }, `The restored backup ${restoring.backupName} could not be opened; putting the previous data back`);
    revertRestore(restoring, (err as Error)?.message ?? String(err), app.log);
  };
  const db = openDb(config);
  // Before any migration: back up first if an older version last ran on this data, and never open data a newer
  // version has updated (core/upgrade.ts). A refusal leaves the database exactly as it was.
  let startup: PreparedStartup | null = null;
  if (config.upgradeCheck) {
    try {
      startup = await prepareStartup({ db, dataDir: config.dataDir, backupDir: backupDirFor(config.dataDir), migrations, log: app.log, allowDowngrade: config.allowDowngrade, cloud: !!config.cloud, ...(restoring && { protection: () => protectionBefore(restoring) }) });
    } catch (err) {
      db.close();
      await giveUpRestore(err);
      throw err;
    }
  }
  try {
    runMigrations(db, migrations);
    optimiseDb(db, true);
  } catch (err) {
    if (startup?.backup) app.log.error(`A database update failed. The backup made just before it is ${startup.backup.manifest.name}: see "Going back to the previous version" in docs/INSTALL.md.`);
    db.close();
    await giveUpRestore(err);
    throw err;
  }
  if (carried && !restoring) {
    try {
      takeInCarried(db, carried);
    } catch (err) {
      app.log.error({ err }, 'What the restore by hand kept for this release could not be taken in. Check Settings → Trusted devices and Settings → Family.');
    }
  }
  if (startup) recordStartup(db, startup);
  if (restoring) {
    try {
      finishRestore(db, restoring);
      app.log.warn(`Restored ${restoring.backupName} for ${restoring.requestedBy.name}; everyone was signed out`);
    } catch (err) {
      db.close();
      await giveUpRestore(err);
      throw err;
    }
  }

  const bus = createBus();
  const timers: NodeJS.Timeout[] = [];
  const firstRuns: NodeJS.Timeout[] = [];
  const scheduler: Scheduler = {
    every(name, ms, fn, opts) {
      jobTable.push(name);
      if (config.disableJobs) return;
      const area = jobModule(name);
      // A job that is still running when its next turn comes (a slow calendar feed, an outside service timing out)
      // is not started a second time: the turn is skipped.
      let running = false;
      const run = async () => {
        if (running) return;
        if (area && !opts?.runWhenOff && !app.moduleEnabled(area)) return;
        // A Plus job is paused while this edition does not include it (its settings are kept).
        if (!jobAllowed(app, name)) return;
        running = true;
        try {
          await fn();
        } catch (err) {
          app.log.error({ err, job: name }, 'background job failed');
        } finally {
          running = false;
        }
      };
      const t = setInterval(run, ms);
      t.unref();
      timers.push(t);
      // Jobs that run at start are spread over the first half-minute rather than all firing together.
      if (opts?.runAtStart) firstRuns.push(setTimeout(run, 2_000 + Math.floor(Math.random() * 28_000)).unref());
    },
  };

  app.decorate('config', config);
  app.decorate('proxyTrust', proxyTrust);
  app.decorate('db', db);
  app.decorate('bus', bus);
  app.decorate('settings', createSettingsStore(db, config, (message) => app.log.warn(message)));
  app.decorate('scheduler', scheduler);
  app.decorate('services', {});
  app.decorate('registry', createRegistry(app));

  await app.register(cookie);
  // Every route that takes files gets these: up to 50 files, and only a few short pieces of text beside them
  // (an attachment's owner and label are all that the app sends).
  await app.register(multipart, { limits: { fileSize: 40 * 1024 * 1024, files: 50, fields: 10, fieldSize: 4 * 1024, parts: 70 } });
  // A file that follows one text field too many is still handed out, already closed. Passing over it lets the
  // limit's own answer come next, instead of a broken upload.
  app.addHook('preHandler', async (req) => {
    if (!req.isMultipart?.()) return;
    const parts = req.parts.bind(req);
    req.parts = async function* (options) {
      for await (const part of parts(options)) if (part.type !== 'file' || !part.file.destroyed) yield part;
    };
  });

  app.setErrorHandler((err, _req, reply) => {
    let status = 500;
    let body: ApiError = { error: 'internal', message: 'Something went wrong' };
    if (err instanceof HttpError) {
      status = err.statusCode;
      body = { ...err.details, error: err.code, message: err.message };
      if (typeof err.details?.retryAfterSeconds === 'number') reply.header('Retry-After', String(err.details.retryAfterSeconds));
    } else if (err instanceof ZodError) {
      status = 400;
      const first = err.issues[0];
      body = { error: 'validation', message: first ? `${first.path.join('.') || 'body'}: ${first.message}` : 'Invalid input' };
    } else if (['FST_FIELDS_LIMIT', 'FST_PARTS_LIMIT'].includes((err as { code?: string }).code ?? '')) {
      status = 413;
      body = { error: 'too_large', message: 'There is too much in that upload. Try sending just the files.' };
    } else if (typeof (err as { statusCode?: number }).statusCode === 'number' && (err as { statusCode: number }).statusCode < 500) {
      status = (err as { statusCode: number }).statusCode;
      body = { error: 'bad_request', message: (err as Error).message };
    } else {
      app.log.error(err);
    }
    reply.status(status).send(body);
  });

  registerAuth(app);
  // The public demo: what a visitor may not do, refused here whatever the app shows (core/demo-guard.ts).
  registerDemoGuard(app);
  // Editions and Plus capabilities: after the sign-in guard, before a replayed offline change is answered
  // from the idempotency cache, so a replay is checked like a new request (core/licensing).
  registerLicensing(app);
  // Third-party data providers: decided before any module can reach one (core/providers).
  registerProviders(app);
  // Request ids for the offline outbox: after sign-in checks, before any route (core/idempotency.ts).
  registerIdempotency(app);
  bus.attach(app);

  // The API name stays "hearth" for now: Android apps from before 0.8.7 only connect to a server that answers it.
  // The web app (display recovery) and the Android app from 0.8.7 accept "homewick" as well, so it can change once
  // those are in use.
  app.get('/api/health', { config: { public: true } }, async () => ({ ok: true, name: 'hearth' }));

  // A wall display gets its own panels and nothing private (core/devices.ts).
  app.get('/api/settings', async (req): Promise<HouseholdSettings> => settingsForViewer(req, app.settings.get()));
  app.patch('/api/settings', { config: { admin: true } }, async (req): Promise<HouseholdSettings> => {
    const raw = (req.body ?? {}) as SettingsPatch & { parentPin?: unknown };
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'validation', 'Expected an object');
    const { parentPin, ...body } = raw;
    // Household security settings (child PINs) are a parent's decision, confirmed with their PIN now.
    if (body.security !== undefined) app.homewickAuth.confirmParent(req, parentPin);
    const patch = withoutMaskedSecrets(body);
    refuseNewServiceKeys(patch, Boolean(config.cloud), app.settings.get().integrations.dealFeeds);
    if ('disabledModules' in patch) patch.disabledModules = cleanModuleKeys(patch.disabledModules);
    const aiKeyBefore = app.settings.get().integrations.anthropicApiKey;
    const recordAreas = patch.display ? watchDisplayAreas(app, req) : null;
    const next = app.settings.patch(patch);
    recordAreas?.();
    // The Smart home area takes a Home Assistant address and token typed here as its new connection: leave a line.
    if (patch.integrations?.homeAssistantToken && next.integrations.homeAssistantUrl) {
      app.services.activity?.record({ module: 'admin', action: 'home-assistant-settings', recordType: 'integration', recordId: null, summary: 'Entered new Home Assistant details in Settings', actor: req, adminOnly: true });
    }
    if (next.security?.childPinsRequired) app.homewickAuth.endChildSessionsWithoutPin();
    // Ember's Anthropic service uses this key unless it has its own: a new key is a change of service. Never the key itself.
    if (next.integrations.anthropicApiKey !== aiKeyBefore) {
      const summary = next.integrations.anthropicApiKey ? 'Changed the Anthropic key Ember can use' : 'Removed the Anthropic key Ember can use';
      app.services.activity?.record({ module: 'admin', action: 'ai-service-key', recordType: 'ai-service', recordId: null, summary, url: '/settings/integrations', actor: req, adminOnly: true });
    }
    for (const topic of ['settings', 'weather', 'holidays', 'discover', 'agenda'] as const) bus.publish(topic);
    return sanitiseSettings(next, true);
  });

  registerModules(app);
  registerLayouts(app);
  registerRegistry(app);
  registerHealth(app);
  registerBackup(app);
  registerUpdateNotice(app);
  registerUpdateCheck(app);
  registerExport(app);
  registerOnboarding(app);
  // Activity log, recently deleted and search exist before any module registers.
  registerPlatform(app, createPlatform(app));
  // In the restored data, whose log knows nothing of it.
  if (restoring) {
    app.services.activity?.record({
      module: 'admin', action: 'backup-restored', recordType: 'household', recordId: null, summary: `Restored the backup ${restoring.backupName}`,
      url: '/settings/backups', actor: { memberId: restoring.requestedBy.id, viaDisplay: false }, adminOnly: true,
    });
  }

  for (const m of modules) await m.register(app);

  // Serve the built web app (production / Docker). In dev, Vite serves it and proxies /api here.
  let pagePolicy = pageSecurityPolicy('', { cloud: Boolean(config.cloud) });
  if (fs.existsSync(path.join(config.webDist, 'index.html'))) {
    await app.register(fastifyStatic, webFileOptions(config.webDist));
    const index = fs.readFileSync(path.join(config.webDist, 'index.html'));
    pagePolicy = pageSecurityPolicy(index.toString('utf8'), { cloud: Boolean(config.cloud) });
    app.setNotFoundHandler((req, reply) => {
      const p = req.url.split('?')[0];
      if (req.method !== 'GET' || p.startsWith('/api/') || p.startsWith('/media/') || p.startsWith('/ical/') || /\.[a-z0-9]+$/i.test(p)) {
        return reply.status(404).send({ error: 'not_found', message: 'Not found' } satisfies ApiError);
      }
      return reply.type('text/html').header('cache-control', webFileCacheControl('index.html')).send(index);
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'not_found', message: 'Not found' } satisfies ApiError));
  }

  // What browsers are told about every answer: never guess a file's type, never show Homewick inside another
  // site's frame (so nobody can dress a page up to trick a parent into clicking through a PIN-confirmed action),
  // never pass this household's addresses on to other sites, and run only Homewick's own scripts. Files people
  // uploaded set their own, stricter policy (modules/attachments, modules/photos): those are left as they are.
  const strictHttps = /^https:\/\//i.test(config.publicUrl ?? '');
  app.addHook('onSend', async (req, reply) => {
    if (!reply.hasHeader('x-content-type-options')) reply.header('x-content-type-options', 'nosniff');
    if (!reply.hasHeader('referrer-policy')) reply.header('referrer-policy', 'same-origin');
    if (!reply.hasHeader('x-frame-options')) reply.header('x-frame-options', 'DENY');
    // Only where the operator has said the household lives at an https address: a browser that has seen this
    // will not fall back to plain http for it.
    if (strictHttps && req.protocol === 'https' && !reply.hasHeader('strict-transport-security')) reply.header('strict-transport-security', 'max-age=15552000');
    const p = req.url.split('?')[0] ?? '';
    // The most private reads are never kept by a browser, a proxy or the app's offline cache (web/src/pwa/cachePolicy.ts).
    if (req.method === 'GET' && neverStored(p) && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    // "Not changed" has no contents, so nothing about how they are packed: a cache would copy that onto what it holds.
    if (reply.statusCode === 304) reply.removeHeader('content-encoding');
    if (reply.hasHeader('content-security-policy')) return;
    if (p.startsWith('/api/') || p.startsWith('/ical/')) reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    // Uploaded files are answered by their own modules; the page, its scripts and the service worker get the page policy.
    else if (!p.startsWith('/media/')) reply.header('content-security-policy', pagePolicy);
  });

  // Before the server waits for its open connections to end: a phone's or wall display's live stream never ends by itself.
  app.addHook('preClose', async () => {
    timers.forEach(clearInterval);
    firstRuns.forEach(clearTimeout);
    bus.close();
  });
  app.addHook('onClose', async () => {
    optimiseDb(db);
    db.close();
  });

  return app;
}
