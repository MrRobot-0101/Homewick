import type { FastifyInstance } from 'fastify';
import type { HomewickModule } from '../../core/types.js';
import { handleSubject } from '../../core/notification-subjects.js';
import { localTime } from '../../core/util.js';
import { guardRecordsExist } from '../attachments/guard.js';
import { registerTripsPlatform } from './platform.js';
import { registerTripRoutes } from './routes.js';
import { createTripsStore, tripsMigrations, type TripsStore } from './store.js';

const stores = new WeakMap<FastifyInstance, TripsStore>();

/**
 * Tell the adults about passports that would very likely be refused on a trip in the next year.
 * Safe to call as often as you like: each warning carries a key that lets it through once a
 * month, then once a week in the last eight weeks, until the passport is sorted.
 * Returns how many warnings were handed to the notifier.
 */
export async function sendDocumentWarnings(app: FastifyInstance): Promise<number> {
  const store = stores.get(app);
  const notify = app.services.notify;
  if (!store || !notify) return 0;
  const adults = app
    .listMembers()
    .filter((m) => m.role === 'admin' || m.role === 'adult')
    .map((m) => m.id);
  if (!adults.length) return 0;
  let sent = 0;
  for (const problem of store.documentProblems()) {
    try {
      await notify.send({
        kind: 'trip',
        title: `🛂 ${problem.check.title}`,
        body: `${problem.tripName} · ${problem.check.detail}`,
        url: `/trips/${problem.tripId}`,
        memberIds: adults,
        dedupeKey: problem.dedupeKey,
        // One notice per person's document on a trip: the monthly and weekly repeats replace each other.
        about: { type: 'trip-document', id: `${problem.tripId}:${problem.check.memberId}:${problem.check.type}` },
      });
      sent++;
    } catch (err) {
      app.log.error({ err }, 'trips: passport warning failed');
    }
  }
  return sent;
}

/**
 * Holidays and trips: bookings and confirmations, a countdown, a shared day-by-day plan,
 * ideas the children can vote on, packing lists, passport checks and a holiday budget.
 * Topic: `trips`. Money is for adults; everything else is for the whole family.
 *
 * Dates are reported to the household registry (trip starts, balances due, cancellation
 * deadlines, online check-in, passports running out), which sends the reminders. The one
 * job here is the passport warning, because it depends on a rule rather than a date.
 */
const mod: HomewickModule = {
  name: 'trips',
  migrations: tripsMigrations,
  register(app) {
    // Files can only hang off a record that exists (and stay, unseen, while it is in Recently deleted).
    guardRecordsExist(app, 'trips.', { 'trips.trip': 'trips', 'trips.booking': 'trips_bookings' });
    const store = createTripsStore(app);
    stores.set(app, store);
    registerTripRoutes(app, store);
    // Recently deleted and household search (when the household has them).
    registerTripsPlatform(app, store);

    // Someone deleted a trip's event from the calendar: the trip is simply no longer on it.
    app.addHook('onReady', async () => {
      app.services.calendar?.onEventDeleted((eventId) => {
        if (store.forgetEvent(eventId)) {
          app.bus.publish('trips');
          app.bus.publish('agenda');
        }
      });
    });
    // Someone left the family: take them off trips, bookings and ideas (a trip for only them is left for nobody, not everyone).
    app.services.members?.onRemoved(() => {
      if (store.forgetMembers()) {
        app.bus.publish('trips');
        app.bus.publish('agenda');
      }
    });

    // A passport warning ends when the same check no longer finds the problem: the passport or nationality was put right, the trip
    // changed or went by, or it was deleted. It is the very check that sent it, so a failed read is "unsure" and the notice stays.
    handleSubject(app, 'trip-document', {
      topics: ['trips'],
      state(about, memberId, cache) {
        const role = app.listMembers().find((m) => m.id === memberId)?.role;
        if (role !== 'admin' && role !== 'adult') return { open: false, how: 'gone' };
        const found = (cache.get('trip-document') as ReturnType<typeof store.documentProblems> | undefined) ?? store.documentProblems();
        cache.set('trip-document', found);
        return found.some((p) => `${p.tripId}:${p.check.memberId}:${p.check.type}` === about.id) ? { open: true } : { open: false, how: 'done' };
      },
    });

    app.registry.agenda('trips', (from, to) => store.agenda(from, to));
    app.registry.costs('trips', () => store.costs());

    app.scheduler.every(
      'trips-passport-warnings',
      30 * 60_000,
      async () => {
        // Daytime only: nobody wants a passport warning at three in the morning.
        const now = localTime(app.settings.get().timezone);
        if (now < '08:30' || now > '20:00') return;
        await sendDocumentWarnings(app);
      },
      { runAtStart: true },
    );
  },
};

export default mod;
