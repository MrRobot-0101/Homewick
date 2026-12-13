import type { FastifyInstance } from 'fastify';
import type { HomewickModule } from '../../core/types.js';
import { guardRecordsExist } from '../attachments/guard.js';
import { createJobs, type Jobs } from './jobs.js';
import { createPlatform, registerPlatform, type Platform } from './platform.js';
import { agendaItems, costItems } from './registry.js';
import { registerRoutes } from './routes.js';
import { initState, stateMigrations } from './state.js';
import { createStore, storeMigrations, type Store } from './store.js';

const handles = new WeakMap<FastifyInstance, { store: Store; jobs: Jobs; platform: Platform }>();

/** The module's store and jobs for an app (tests drive the jobs directly). */
export function vehiclesModule(app: FastifyInstance): { store: Store; jobs: Jobs; platform: Platform } {
  const h = handles.get(app);
  if (!h) throw new Error('vehicles module is not registered on this app');
  return h;
}

/**
 * Vehicles: the family's cars — key dates (MOT, tax, insurance, servicing), mileage, finance
 * (PCP and friends), replacement planning, and for cars that plug in: battery and charging
 * status, what charging costs and the cheapest time to do it. Adults only. Topic: `vehicles`.
 *
 * Outside services, all optional and all failing soft: DVLA's Vehicle Enquiry Service (with the
 * family's own free key), Octopus Agile's public half-hourly prices, forecourt fuel price feeds (if an admin switches them on), and Home Assistant (through
 * the smart-home module) for the car's battery level. Polestar itself is never called.
 */
const mod: HomewickModule = {
  name: 'vehicles',
  migrations: [...storeMigrations, ...stateMigrations],
  register(app) {
    // Files can only hang off a record that exists (and stay, unseen, while it is in Recently deleted).
    guardRecordsExist(app, 'vehicles.', { 'vehicles.vehicle': 'vehicles', 'vehicles.service': 'vehicles_services' });
    initState(app);
    const store = createStore(app);
    const jobs = createJobs(app, store);
        const platform = createPlatform(app, store);
    handles.set(app, { store, jobs, platform });
    registerRoutes(app, store, jobs, platform);
    // "Recently deleted", search and tidying up after someone leaves (all optional platform services).
    registerPlatform(app, store, platform);

    app.registry.agenda('vehicles', (from, to) => agendaItems(store, from, to));
    app.registry.costs('vehicles', () => costItems(store));

    // Half-hourly prices: looked at every quarter of an hour, fetched only when due (after 4pm for tomorrow's).
    app.scheduler.every('vehicles-prices', 15 * 60_000, () => jobs.refreshAgile(), { runAtStart: true });
    // DVLA: looked at a few times a day; each vehicle is asked about once a week.
    app.scheduler.every('vehicles-dvla', 6 * 3_600_000, () => jobs.refreshDvlaAll(), { runAtStart: true });
    // Forecourt fuel prices, when an admin has switched them on: fetched at most once a day, backing off after failures.
    app.scheduler.every('vehicles-fuel', 60 * 60_000, () => jobs.refreshFuelPrices(), { runAtStart: true });
    // Reminders for work that falls due by mileage (the dated ones are sent by the household's own reminder job).
    app.scheduler.every('vehicles-reminders', 20 * 60_000, () => jobs.mileageReminders(), { runAtStart: true });
    // The evening "plug in tonight" message, once a day from the time the family chose.
    app.scheduler.every('vehicles-evening', 10 * 60_000, () => jobs.eveningRun());
  },
};

export default mod;
