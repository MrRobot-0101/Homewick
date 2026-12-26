/**
 * Google Calendar import and (optional) two-way sync.
 *
 * Each adult can connect their own Google account (OAuth authorization-code
 * flow) and bring chosen Google calendars into Homewick (by default 3 months
 * back to 12 months ahead). Homewick only writes to Google once that adult
 * switches on "Also send Homewick changes to Google". Samsung Calendar
 * and Google Calendar on an Android phone both show the Google account's
 * calendars, so this covers both.
 *
 *   google.ts    the only code that talks to Google (plain fetch, injectable)
 *   mapping.ts   Google event ⇄ Homewick event (times, all-day, repeat rules)
 *   store.ts     accounts + tokens, linked calendars, event ↔ Google event rows
 *   sync.ts      the engine: pull with sync tokens, queued push, conflicts — read its header
 *   routes.ts    /api/gcal/*
 *   state.ts     per-app state; tests script `fetch` and the clock through it
 *
 * Needs a Google OAuth client (Settings → Integrations) and an https address
 * for Homewick: see docs/INTEGRATIONS.md.
 */
import type { HomewickModule } from '../../core/types.js';
import { calendarHooks } from '../calendar/hooks.js';
import { revokeToken } from './google.js';
import { registerRoutes } from './routes.js';
import { gcalState, initState, type GcalState } from './state.js';
import { createGcalStore, migrations } from './store.js';
import { createEngine } from './sync.js';

export { gcalState };

/** How often each linked calendar is checked for changes made at Google. */
const PULL_EVERY_MS = 5 * 60_000;

const mod: HomewickModule = {
  name: 'gcal',
  migrations,
  register(app) {
    const calendar = calendarHooks(app);
    const store = createGcalStore(app.db);
    const world: Pick<GcalState, 'fetch' | 'now'> = {
      // Looked up on every call so a test (or anything else) replacing the global is honoured.
      fetch: (input, init) => globalThis.fetch(input, init),
      now: () => Date.now(),
    };
    const state = initState(app, { store, engine: undefined as never, ...world });
    state.engine = createEngine(app, store, calendar.store, state);

    // Make every member's Google events match their "send to Google" switch. Connections made before the
    // switch existed start with it off, so their events become read-only here until they turn it on.
    try {
      for (const account of store.accounts()) state.engine.applySendMode(account.id);
    } catch (err) {
      app.log.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'gcal could not apply send settings at start-up');
    }

    calendar.onLocalChange((changes) => state.engine.noteLocalChanges(changes));
    // A date changed on its own at Google goes when its series is deleted there, so the series has to stay for it.
    calendar.holdSeries((id) => store.eventLinksOfEvent(id).some((r) => r.recurringEventId !== null && !r.cancelled && !r.mirror));
    registerRoutes(app, state, calendar.store);

    // A grown-up made a child: their connection stops at once, in both directions.
    app.services.members?.onRoleChanged?.((memberId, { to }) => {
      if (to === 'child') state.engine.endForChild(memberId);
    });

    // A member about to be removed: while their ties are still there, their calendars are unlinked (someone else who
    // follows the same events takes over), and Google is told to forget their token (the row and the tokens go with
    // the member). Telling Google is best effort, never waited for: removing someone never depends on it.
    app.services.members?.beforeRemoved?.((memberId) => {
      const account = store.accountOf(memberId);
      if (!account) return;
      const links = store.linksOf(account.id);
      for (const link of links) state.engine.unlink(link, false);
      if (links.length > 0) app.bus.publish('events');
      return revokeToken(state.fetch, account.refreshToken).then((ok) => {
        if (!ok) app.log.warn('gcal: Google did not confirm forgetting the token of a member who was removed');
      });
    });

    // A member removed: their Google account and links went with them (the tokens are gone from here).
    // Read-only events that came only from their calendars are kept as ordinary Homewick events, not left
    // stranded as read-only copies of a calendar nobody follows any more.
    const strandedEvents = app.db.prepare(
      `SELECT id FROM calendar_events WHERE source = 'feed' AND feed_id IS NULL AND id NOT IN (SELECT event_id FROM gcal_event_links)`,
    );
    app.services.members?.onRemoved(() => {
      const ids = (strandedEvents.all() as { id: string }[]).map((r) => r.id);
      if (!ids.length) return;
      const tz = app.settings.get().timezone;
      calendar.store.transaction(() => {
        for (const id of ids) {
          const e = calendar.store.event(id);
          if (e) calendar.store.saveEvent({ ...e, source: 'local' }, tz);
        }
      });
      app.bus.publish('events');
      app.bus.publish('feeds');
    });

    app.scheduler.every('gcal-sync', PULL_EVERY_MS, () => state.engine.syncAll(), { runAtStart: true });
    app.addHook('onClose', async () => state.engine.close());
  },
};

export default mod;
