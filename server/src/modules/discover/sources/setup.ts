import type { FastifyInstance } from 'fastify';
import { allSources } from './registry.js';
import { demoSources } from './demo.js';
import { createSourceRunner, TICK_MINUTES, type HomeContext, type SourceRunner } from './runner.js';
import { registerSourceRoutes } from './routes.js';

/**
 * Wires the sources framework into the discover module: the runner, the admin routes and the
 * `discover-sources` job (every 15 minutes it runs whichever sources are due; each source itself
 * runs every 6 hours at most, see `types.ts`). Paused while the Discover area is switched off.
 */
export function setupSources(app: FastifyInstance, o: { homeContext: () => HomeContext; upcomingEvents: () => number }): SourceRunner {
  // A demo server has only its simulated sample sources (./demo.ts): no real listing is ever read.
  const adapters = app.config.demo ? demoSources : allSources;
  const runner = createSourceRunner(app, { adapters, homeContext: o.homeContext });
  registerSourceRoutes(app, runner, () => ({ upcomingEvents: o.upcomingEvents() }), adapters);
  app.scheduler.every('discover-sources', TICK_MINUTES * 60_000, () => runner.tick('schedule'), { runAtStart: true });
  return runner;
}
