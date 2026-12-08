import { cleanModuleKeys, jobModule, prefsMigrations, registerModules } from './core/modules.js';
import { layoutMigrations, registerLayouts } from './core/layouts.js';
import { createRegistry, registerRegistry } from './core/registry.js';
import { healthMigrations, registerHealth } from './core/health.js';
import { backupDirFor, backupMigrations, registerBackup } from './core/backup.js';
import { prepareStartup, recordStartup, registerUpdateNotice, type PreparedStartup } from './core/upgrade.js';
import { registerExport } from './core/export.js';
import { onboardingMigrations, registerOnboarding } from './core/onboarding.js';
import { createPlatform, platformMigrations, registerPlatform } from './core/platform/index.js';
import { idempotencyMigrations, registerIdempotency } from './core/idempotency.js';
import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import type { ApiError, HouseholdSettings, SettingsPatch } from '@hearth/shared';
import { loadConfig, type Config } from './core/config.js';
import { installNetworkGuard, prepareDemoDataDir } from './core/demo.js';
import { openDb, runMigrations } from './core/db.js';
import { createBus } from './core/bus.js';
import { createSettingsStore, sanitiseSettings, settingsMigrations, appearanceMigrations, withoutMaskedSecrets } from './core/settings.js';
import { authMigrations, registerAuth } from './core/auth.js';
import { settingsForViewer } from './core/devices.js';
import { HttpError } from './core/util.js';
import type { Scheduler } from './core/types.js';
import './core/types.js';
import { modules } from './modules/index.js';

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
  const app = Fastify({
    logger: process.env.NODE_ENV === 'test' || process.env.VITEST ? false : { level: process.env.LOG_LEVEL ?? 'info' },
    trustProxy: true,
    bodyLimit: 2 * 1024 * 1024,
  });

  const db = openDb(config);
  const migrations = [...settingsMigrations, ...authMigrations, ...appearanceMigrations, ...prefsMigrations, ...layoutMigrations, ...healthMigrations, ...backupMigrations, ...onboardingMigrations, ...platformMigrations, ...idempotencyMigrations, ...modules.flatMap((m) => m.migrations ?? [])];
  // Before any migration: back up first if an older version last ran on this data, and never open data a newer
  // version has updated (core/upgrade.ts). A refusal leaves the database exactly as it was.
  let startup: PreparedStartup | null = null;
  if (config.upgradeCheck) {
    try {
      startup = await prepareStartup({ db, dataDir: config.dataDir, backupDir: backupDirFor(config.dataDir), migrations, log: app.log, allowDowngrade: config.allowDowngrade });
    } catch (err) {
      db.close();
      throw err;
    }
  }
  try {
    runMigrations(db, migrations);
  } catch (err) {
    if (startup?.backup) app.log.error(`A database update failed. The backup made just before it is ${startup.backup.manifest.name}: see "Going back to the previous version" in docs/INSTALL.md.`);
    db.close();
    throw err;
  }
  if (startup) recordStartup(db, startup);

  const bus = createBus();
  const timers: NodeJS.Timeout[] = [];
  const scheduler: Scheduler = {
    every(name, ms, fn, opts) {
      if (config.disableJobs) return;
      const area = jobModule(name);
      const run = async () => {
        if (area && !opts?.runWhenOff && !app.moduleEnabled(area)) return;
        try {
          await fn();
        } catch (err) {
          app.log.error({ err, job: name }, 'background job failed');
        }
      };
      const t = setInterval(run, ms);
      t.unref();
      timers.push(t);
      if (opts?.runAtStart) setTimeout(run, 2_000).unref();
    },
  };

  app.decorate('config', config);
  app.decorate('db', db);
  app.decorate('bus', bus);
  app.decorate('settings', createSettingsStore(db, config));
  app.decorate('scheduler', scheduler);
  app.decorate('services', {});
  app.decorate('registry', createRegistry(app));

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 40 * 1024 * 1024, files: 50 } });

  app.setErrorHandler((err, _req, reply) => {
    let status = 500;
    let body: ApiError = { error: 'internal', message: 'Something went wrong' };
    if (err instanceof HttpError) {
      status = err.statusCode;
      body = { ...err.details, error: err.code, message: err.message };
    } else if (err instanceof ZodError) {
      status = 400;
      const first = err.issues[0];
      body = { error: 'validation', message: first ? `${first.path.join('.') || 'body'}: ${first.message}` : 'Invalid input' };
    } else if (typeof (err as { statusCode?: number }).statusCode === 'number' && (err as { statusCode: number }).statusCode < 500) {
      status = (err as { statusCode: number }).statusCode;
      body = { error: 'bad_request', message: (err as Error).message };
    } else {
      app.log.error(err);
    }
    reply.status(status).send(body);
  });

  registerAuth(app);
  // Request ids for the offline outbox: after sign-in checks, before any route (core/idempotency.ts).
  registerIdempotency(app);
  bus.attach(app);

  app.get('/api/health', { config: { public: true } }, async () => ({ ok: true, name: 'hearth' }));

  // A wall display gets its own panels and nothing private (core/devices.ts).
  app.get('/api/settings', async (req): Promise<HouseholdSettings> => settingsForViewer(req, app.settings.get()));
  app.patch('/api/settings', { config: { admin: true } }, async (req): Promise<HouseholdSettings> => {
    const body = (req.body ?? {}) as SettingsPatch;
    if (typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'validation', 'Expected an object');
    const patch = withoutMaskedSecrets(body);
    if ('disabledModules' in patch) patch.disabledModules = cleanModuleKeys(patch.disabledModules);
    const next = app.settings.patch(patch);
    for (const topic of ['settings', 'weather', 'holidays', 'discover', 'agenda'] as const) bus.publish(topic);
    return sanitiseSettings(next, true);
  });

  registerModules(app);
  registerLayouts(app);
  registerRegistry(app);
  registerHealth(app);
  registerBackup(app);
  registerUpdateNotice(app);
  registerExport(app);
  registerOnboarding(app);
  // Activity log, recently deleted and search exist before any module registers.
  registerPlatform(app, createPlatform(app));

  for (const m of modules) await m.register(app);

  // Serve the built web app (production / Docker). In dev, Vite serves it and proxies /api here.
  if (fs.existsSync(path.join(config.webDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: config.webDist, wildcard: false });
    const index = fs.readFileSync(path.join(config.webDist, 'index.html'));
    app.setNotFoundHandler((req, reply) => {
      const p = req.url.split('?')[0];
      if (req.method !== 'GET' || p.startsWith('/api/') || p.startsWith('/media/') || p.startsWith('/ical/') || /\.[a-z0-9]+$/i.test(p)) {
        return reply.status(404).send({ error: 'not_found', message: 'Not found' } satisfies ApiError);
      }
      return reply.type('text/html').send(index);
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'not_found', message: 'Not found' } satisfies ApiError));
  }

  app.addHook('onClose', async () => {
    timers.forEach(clearInterval);
    bus.close();
    db.close();
  });

  return app;
}
