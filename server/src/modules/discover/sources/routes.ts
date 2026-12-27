import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DiscoverSourcesOverview, DiscoverSourceStatus } from '@homewick/shared';
import { isMaskedSecret } from '../../../core/settings.js';
import { diagnosticsRoute } from '../../../core/diagnostics.js';
import { badRequest, httpError, notFound, parse } from '../../../core/util.js';
import { parsePublicUrl } from '../safeFetch.js';
import type { SourceRunner } from './runner.js';
import { SYNC_INTERVAL_MINUTES } from './types.js';

/**
 * Admin routes for Discover sources (admins only; keys are never returned, only a mask).
 *   GET   /api/discover/admin/sources           → DiscoverSourcesOverview
 *   PATCH /api/discover/admin/sources/:id       { enabled?, key?, config? } → DiscoverSourceStatus
 *   POST  /api/discover/admin/sources/:id/sync  → DiscoverSourceStatus (runs it now, within its minimum interval)
 *   POST  /api/discover/admin/sync              → DiscoverSourcesOverview (every enabled source)
 */

const idParams = z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, 'Not a source id') });
const patchBody = z
  .object({
    enabled: z.boolean().optional(),
    key: z.string().max(400).optional(),
    config: z.array(z.string().max(500)).max(50).optional(),
  })
  .strict();

/** Addresses as typed, tidied and each once. A "Subscribe" link often starts webcal://, which is the same address over https. */
export const feedAddresses = (lines: string[]): string[] => [...new Set(lines.map((l) => l.trim().replace(/^webcals?:\/\//i, 'https://')).filter(Boolean))];

export function registerSourceRoutes(app: FastifyInstance, runner: SourceRunner, extras: () => { upcomingEvents: number }, adapters: () => import('./types.js').SourceAdapter[]) {
  const overview = (): DiscoverSourcesOverview => {
    const sources = adapters().map((a) => runner.status(a));
    return {
      sources,
      syncIntervalMinutes: SYNC_INTERVAL_MINUTES,
      upcomingEvents: extras().upcomingEvents,
      duplicatesRemoved: sources.reduce((n, s) => n + s.duplicatesRemoved, 0),
      apiCallsToday: sources.reduce((n, s) => n + s.apiCallsToday, 0),
      aiCalls: 0,
      running: runner.runningIds(),
    };
  };
  const one = (id: string): DiscoverSourceStatus => {
    const a = runner.adapter(id);
    if (!a) throw notFound('No such source');
    return runner.status(a);
  };

  // For whoever runs the server (core/diagnostics.ts). A household's own choices are in modules/integrations.
  const admin = diagnosticsRoute(app);
  app.get('/api/discover/admin/sources', admin, async () => overview());

  app.patch('/api/discover/admin/sources/:id', admin, async (req) => {
    const { id } = parse(idParams, req.params);
    const body = parse(patchBody, req.body ?? {});
    const a = runner.adapter(id);
    if (!a) throw notFound('No such source');
    if (body.key !== undefined) {
      if (!a.needsKey) throw badRequest('key: this source does not use a key');
      if (runner.keyInSettings(a)) throw badRequest('key: this key is set on the server');
      if (!isMaskedSecret(body.key)) runner.setKey(id, body.key);
    }
    if (body.config !== undefined) {
      const spec = a.configSpec;
      if (!spec) throw badRequest('config: this source has nothing to set up');
      const lines = spec.urls ? feedAddresses(body.config) : [...new Set(body.config.map((l) => l.trim()).filter(Boolean))];
      if (lines.length > (spec.maxLines ?? 20)) throw badRequest(`config: at most ${spec.maxLines ?? 20} lines`);
      if (spec.urls) {
        for (const line of lines) {
          try {
            parsePublicUrl(line);
          } catch (err) {
            throw badRequest(`config: "${line.slice(0, 80)}" is not a public web address (${err instanceof Error ? err.message : 'invalid'})`);
          }
        }
      }
      runner.setConfig(id, lines);
    }
    if (body.enabled === true && !app.providers.sourcePermitted(id)) {
      throw httpError(409, 'provider_not_permitted', 'This source can’t be switched on here.');
    }
    if (body.enabled !== undefined) runner.setEnabled(id, body.enabled);
    app.bus.publish('discover');
    return one(id);
  });

  app.post('/api/discover/admin/sources/:id/sync', admin, async (req) => {
    const { id } = parse(idParams, req.params);
    if (!runner.adapter(id)) throw notFound('No such source');
    await settle(runner.syncNow(id));
    return one(id);
  });

  app.post('/api/discover/admin/sync', admin, async () => {
    await settle(runner.syncNow());
    return overview();
  });

  /**
   * Wait for a manual sync, but not for ever: a slow source (one that reads many pages, 1.5 s
   * apart) carries on in the background and the page shows it as running; live updates follow when done.
   */
  async function settle(run: Promise<unknown>): Promise<void> {
    const done = run.then(
      () => app.bus.publish('discover'),
      (err) => app.log.warn({ err }, 'discover manual sync failed'),
    );
    await Promise.race([done, new Promise((r) => setTimeout(r, MANUAL_WAIT_MS).unref())]);
  }
}

/** How long a "Sync now" request waits before answering with the source still running. */
export const MANUAL_WAIT_MS = 20_000;
