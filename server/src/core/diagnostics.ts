import type { FastifyInstance } from 'fastify';
import { notFound } from './util.js';

/**
 * Server diagnostics: what each outside service last reported, provider terms, collection runs. They are for whoever
 * runs the server, not for the household, so the routes only exist where that person has switched them on
 * (HOMEWICK_DIAGNOSTICS=1). Never on Homewick Cloud, nor on the demo.
 */
export const diagnosticsRoute = (app: FastifyInstance) => ({
  config: { admin: true },
  preHandler: async () => {
    if (!app.config.diagnostics || app.config.cloud || app.config.demo) throw notFound('No such page');
  },
});
