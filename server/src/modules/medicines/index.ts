import type { FastifyInstance } from 'fastify';
import type { HomewickModule } from '../../core/types.js';
import { createMedicineJobs } from './jobs.js';
import { createMedicinesPlatform, TRASH_MEDICINE } from './platform.js';
import { registerRoutes } from './routes.js';
import { medicineMigrations } from './schema.js';
import { registerSubjects } from './subjects.js';
import { createMedicineStore, type MedicineStore } from './store.js';

interface MedicinesRuntime {
  store: MedicineStore;
  runJobs: () => Promise<number>;
}
const runtimes = new WeakMap<FastifyInstance, MedicinesRuntime>();

/** The module's per-app state (the store with its replaceable clock, and the reminder job) — for tests. */
export function medicinesRuntime(app: FastifyInstance): MedicinesRuntime {
  const rt = runtimes.get(app);
  if (!rt) throw new Error('medicines module is not registered on this app');
  return rt;
}

/**
 * Medicines: keeping track of the medicines people in the household take — what, when, taken or skipped,
 * how many are left — with reminders. Topic `medicines`; notification kind `medicine`.
 *
 * Health information, so it stays with the people it belongs to (store.ts has the rule): nothing goes to the
 * household agenda, the costs registry, the wall display, Ember or briefings, and the household export
 * leaves it out. Homewick never gives dosing advice.
 */
const mod: HomewickModule = {
  name: 'medicines',
  migrations: medicineMigrations,
  register(app) {
    const store = createMedicineStore(app);
    const platform = createMedicinesPlatform(app, store);
    const logging = registerRoutes(app, store, platform);
    registerSubjects(app, store, logging);
    const runJobs = createMedicineJobs(app, store);
    runtimes.set(app, { store, runJobs });

    app.scheduler.every('medicines-reminders', 60_000, runJobs, { runAtStart: true });

    app.addHook('onReady', async () => {
      // Recently deleted and household search (platform services, which may be missing in a bare test app).
      platform.register();
      app.services.members?.onRoleChanged?.((memberId, { from, to }) => {
        store.roleChanged(memberId, from, to);
        app.bus.publish('medicines');
      });
      // Someone left the family: their medicines and logs go with them (ON DELETE CASCADE), and they come off
      // every carer list. A log they made for someone else keeps their id and reads as a former member.
      app.services.members?.onRemoved((memberId) => {
        // Deleted ones too: nothing of theirs waits in Recently deleted.
        if (app.services.trash) {
          const gone = app.db.prepare(`DELETE FROM platform_trash WHERE record_type = ? AND json_extract(snapshot, '$.medicine.member_id') = ?`).run(TRASH_MEDICINE, memberId);
          if (gone.changes) app.bus.publish('trash');
        }
        const rows = app.db.prepare('SELECT member_id, carer_ids FROM medicines_people WHERE carer_ids LIKE ?').all(`%${JSON.stringify(memberId)}%`) as { member_id: string; carer_ids: string }[];
        for (const r of rows) {
          const ids = (JSON.parse(r.carer_ids) as string[]).filter((id) => id !== memberId);
          app.db.prepare('UPDATE medicines_people SET carer_ids = ? WHERE member_id = ?').run(JSON.stringify(ids), r.member_id);
        }
        app.bus.publish('medicines');
      });
    });
  },
};

export default mod;
