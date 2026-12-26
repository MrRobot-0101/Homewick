/**
 * Calendar module: categories, events (with recurrence, exceptions and
 * virtual birthdays), subscribed ICS feeds, .ics import and the household's
 * public ICS export.
 *
 *   time.ts         timezone / range maths
 *   recurrence.ts   RRULE validation, expansion and series splitting
 *   occurrences.ts  events → concrete occurrences, birthdays
 *   store.ts        tables and queries
 *   hooks.ts        in-process "a local event changed" hook for sync modules
 *   events.ts       category + event routes, `services.events`
 *   ics.ts          parsing (node-ical) and generating (ical-generator) iCalendar
 *   net.ts          SSRF-guarded feed download
 *   feeds.ts        feed, import and export routes; hourly re-sync
 */
import type { HomewickModule } from '../../core/types.js';
import { registerEvents } from './events.js';
import { registerFeeds } from './feeds.js';
import { calendarHooks } from './hooks.js';
import { migrations } from './store.js';

const HOUR = 3_600_000;
const PAUSE_MS = 100;

const mod: HomewickModule = {
  name: 'calendar',
  migrations,
  register(app) {
    const { store } = calendarHooks(app);
    registerEvents(app, store);
    registerFeeds(app, store);
    // Repeats saved before their end was kept (or worked out in another time zone) are gone through in short steps,
    // with a pause between them so that everyone else is served. Never part of starting up.
    app.scheduler.every(
      'calendar-repeat-ends',
      HOUR,
      async () => {
        for (;;) {
          const began = Date.now();
          if (!app.db.open || !store.workOutCountEnds(app.settings.get().timezone)) return;
          // Never busy for more than half the time.
          await new Promise((resolve) => setTimeout(resolve, Math.max(PAUSE_MS, Date.now() - began)).unref());
        }
      },
      { runAtStart: true },
    );
  },
};

export default mod;
