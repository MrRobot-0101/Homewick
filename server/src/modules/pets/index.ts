import type { FastifyInstance } from 'fastify';
import type { HomewickModule } from '../../core/types.js';
import { guardRecordsExist } from '../attachments/guard.js';
import { createPetJobs } from './jobs.js';
import { createPetsPlatform } from './platform.js';
import { registerRoutes } from './routes.js';
import { petMigrations } from './schema.js';
import { registerSubjects } from './subjects.js';
import { createPetStore, type PetStore } from './store.js';

interface PetsRuntime {
  store: PetStore;
  runJobs: () => Promise<number>;
}
const runtimes = new WeakMap<FastifyInstance, PetsRuntime>();

/** The module's per-app state (the store with its replaceable clock, and the reminder job) — for tests. */
export function petsRuntime(app: FastifyInstance): PetsRuntime {
  const rt = runtimes.get(app);
  if (!rt) throw new Error('pets module is not registered on this app');
  return rt;
}

/**
 * Pets: who they are, what they eat and when, medicines, the vet, vaccinations, insurance,
 * weight and health history, and the dog-walking rota. Topic `pets`; notification kind `pet`.
 *
 * Everything dated (vet visits, boosters, flea and worming days, insurance renewal, birthdays)
 * is reported to the household agenda, which sends those reminders; what the pets cost goes to
 * the cost registry. Only time-of-day nudges (a feed, a dose, a walk) run from this module's own job.
 */
const mod: HomewickModule = {
  name: 'pets',
  migrations: petMigrations,
  register(app) {
    // Files can only hang off a record that exists (and stay, unseen, while it is in Recently deleted).
    guardRecordsExist(app, 'pets.', { 'pets.pet': 'pets', 'pets.appointment': 'pets_appointments', 'pets.insurance': 'pets_insurance', 'pets.record': 'pets_records' });
    const store = createPetStore(app);
    const platform = createPetsPlatform(app, store);
    const actions = registerRoutes(app, store, platform);
    registerSubjects(app, store, actions);
    const runJobs = createPetJobs(app, store);
    runtimes.set(app, { store, runJobs });

    app.registry.agenda('pets', (from, to) => store.agenda(from, to));
    app.registry.costs('pets', () => store.costs());

    app.scheduler.every('pets-nudges', 60_000, runJobs, { runAtStart: true });

    // Someone deleted a vet visit's event from the calendar: the visit forgets it, so "Add to calendar" is offered again.
    // (The calendar module may register after this one, so subscribe once everything is in place.)
    app.addHook('onReady', async () => {
      // Recently deleted and household search (platform services, which may be missing in a bare test app).
      platform.register();
      // Someone left the family: nothing here may point at them any more. History stays (who fed or walked
      // becomes "someone"; a dose they gave keeps their id in `given_by_member` and reads "Former member");
      // their rota walks and swaps stay planned as "Nobody yet"; a medicine they usually gave goes back to all
      // the grown-ups; they come off every pet's list of children allowed to record medicine. The foreign
      // keys do the same; this makes it explicit and tells open screens straight away.
      app.services.members?.onRemoved((memberId) => {
        const tidy = app.db.transaction(() => {
          for (const [table, column] of [
            ['pets_feeds', 'fed_by'],
            ['pets_doses', 'given_by'],
            ['pets_meds', 'giver_id'],
            ['pets_walks', 'walked_by'],
            ['pets_walk_rota', 'member_id'],
            ['pets_walk_swaps', 'member_id'],
          ] as const) {
            app.db.prepare(`UPDATE ${table} SET ${column} = NULL WHERE ${column} = ?`).run(memberId);
          }
          for (const p of app.db.prepare(`SELECT id, medicate_ids FROM pets WHERE medicate_ids LIKE ?`).all(`%${JSON.stringify(memberId)}%`) as { id: string; medicate_ids: string }[]) {
            const ids = (JSON.parse(p.medicate_ids) as string[]).filter((id) => id !== memberId);
            app.db.prepare('UPDATE pets SET medicate_ids = ? WHERE id = ?').run(JSON.stringify(ids), p.id);
          }
        });
        tidy();
        app.bus.publish('pets');
        app.bus.publish('agenda');
      });
      app.services.calendar?.onEventDeleted((eventId) => {
        const res = app.db.prepare('UPDATE pets_appointments SET event_id = NULL WHERE event_id = ?').run(eventId);
        if (res.changes) {
          app.bus.publish('pets');
          app.bus.publish('agenda');
        }
      });
    });
  },
};

export default mod;
