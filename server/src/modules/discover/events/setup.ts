import type { FastifyInstance } from 'fastify';
import type { SourceRunner } from '../sources/runner.js';
import type { IngestMeta, IngestResult, SourcedEvent } from '../sources/types.js';
import { createEventIngest } from './ingest.js';
import { registerEventRoutes, type ExtraFeed } from './routes.js';
import { createEventService, type EventService } from './service.js';

export interface LocalEvents {
  service: EventService;
  /** Add a feed at /ical/discover/<household token>/<key>.ics (used by the offers area). */
  registerFeed(feed: ExtraFeed): void;
  attach(runner: SourceRunner): void;
  /** The events ingest, for sources that are not run by the sources runner (the Cloud regional catalogue). */
  ingest(items: SourcedEvent[], meta: IngestMeta): IngestResult;
}

const byApp = new WeakMap<FastifyInstance, LocalEvents>();

/** The local-events area of this app (for Ember tools and the offers area). Undefined before registration. */
export function localEventsOf(app: FastifyInstance): LocalEvents | undefined {
  return byApp.get(app);
}

export function setupLocalEvents(app: FastifyInstance): LocalEvents {
  const service = createEventService(app);
  const ingest = createEventIngest({ store: service.store, timezone: service.tz });
  try {
    ingest.splitPerformances();
  } catch (err) {
    app.log.warn({ err }, 'could not separate the performances stored as one event');
  }
  const routes = registerEventRoutes(app, service);
  const api: LocalEvents = {
    service,
    registerFeed: (feed) => routes.registerFeed(feed),
    ingest: (items, meta) => ingest.ingest(items, meta),
    attach(runner) {
      // A collection can be thousands of listings: taken in batches, so the server goes on answering meanwhile.
      runner.setIngest('events', (items, meta) => ingest.ingestInBatches(items as SourcedEvent[], meta), (sourceId) => service.store.countStoredForSource(sourceId, service.today()));
      runner.setRemover('events', (sourceId, keep) => ingest.removeListings(sourceId, keep));
      runner.afterRuns((outcomes) => {
        // Expired clean-up: events that finished before yesterday go (with their listings and marks).
        const removed = ingest.cleanUp(service.today());
        const changed = outcomes.some((o) => o.result && o.result.added + o.result.updated + o.result.cancelled + o.result.duplicatesRemoved > 0);
        if (removed || changed) app.bus.publish('discover');
      });
    },
  };
  byApp.set(app, api);
  return api;
}
