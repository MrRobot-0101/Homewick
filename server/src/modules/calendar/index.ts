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

const mod: HomewickModule = {
  name: 'calendar',
  migrations,
  register(app) {
    const { store } = calendarHooks(app);
    registerEvents(app, store);
    registerFeeds(app, store);
  },
};

export default mod;
