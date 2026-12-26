/**
 * The medicines module's part in the household platform: the activity log, Recently deleted and search.
 *
 * Privacy, here as everywhere in the module (see store.ts):
 *   - every line, item and hit carries `memberIds` = the people who may see that person's medicines, so the
 *     platform shows it to nobody else (never a wall display, never an admin who was not chosen);
 *   - activity lines never name the medicine, its strength, dose, notes or reasons: "Jamie logged a dose for
 *     Sam". Even if a carer is later removed, nothing they can still read says what the medicine was;
 *   - search matches medicine names only for people who can see them, and the hit is restricted the same way.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ID, Member, SearchHit, SessionRole } from '@homewick/shared';
import type { Actor, PlatformServices } from '../../core/types.js';
import { httpError, notFound } from '../../core/util.js';
import type { DoseRow, MedicineRow, MedicineStore, PersonRow } from './store.js';

type ActivityEntry = Parameters<NonNullable<PlatformServices['activity']>['record']>[0];

export const TRASH_MEDICINE = 'medicines.medicine';

export interface MedicineSnapshot {
  medicine: MedicineRow;
  doses: DoseRow[];
}

/** "Alex", or "Someone". */
export function whoIs(store: MedicineStore, req: FastifyRequest): string {
  return store.memberName(req.auth?.memberId ?? null) ?? 'Someone';
}

/** "for themself" when it is the actor's own, else "for Sam". Never the medicine. */
export function forWhom(owner: Member, actorId: ID | null): string {
  return owner.id === actorId ? 'for themself' : `for ${owner.name}`;
}

export function createMedicinesPlatform(app: FastifyInstance, store: MedicineStore) {
  const db = app.db;

  /** A line in the activity log, seen only by the people who may see the owner's medicines (or the one it is about). Never throws. */
  function record(owner: Member, actor: Actor, entry: Omit<ActivityEntry, 'module' | 'actor' | 'memberIds' | 'adultOnly' | 'adminOnly' | 'hiddenFrom' | 'changes'>, about?: MedicineRow): void {
    try {
      app.services.activity?.record({ module: 'medicines', ...entry, actor, memberIds: store.audience(owner, about) });
    } catch (err) {
      app.log.warn({ err }, 'medicines: could not write to the activity log');
    }
  }

  function snapshot(id: ID): MedicineSnapshot {
    const medicine = store.medicineRow(id);
    if (!medicine) throw notFound('No such medicine');
    return { medicine, doses: db.prepare('SELECT * FROM medicines_doses WHERE medicine_id = ?').all(id) as DoseRow[] };
  }

  /** Put a deleted medicine where only the people who could see it can find it. */
  function trash(owner: Member, s: MedicineSnapshot, actor: Actor): void {
    app.services.trash?.put({
      recordType: TRASH_MEDICINE,
      recordId: s.medicine.id,
      title: `${owner.name}'s ${s.medicine.name}`,
      snapshot: s,
      actor,
      memberIds: store.audience(owner, s.medicine),
    });
  }

  const columns = new Map<string, string[]>();
  function put(table: string, row: Record<string, unknown>): void {
    let cols = columns.get(table);
    if (!cols) {
      cols = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
      columns.set(table, cols);
    }
    const keep = cols.filter((c) => c in row);
    db.prepare(`INSERT INTO ${table} (${keep.join(', ')}) VALUES (${keep.map((c) => `@${c}`).join(', ')})`).run(Object.fromEntries(keep.map((c) => [c, row[c] ?? null])));
  }

  function restore(s: MedicineSnapshot, by: { role: SessionRole; memberId: ID | null }): void {
    const owner = store.memberById(s.medicine.member_id);
    // Asked again now, not as it was when deleted: someone no longer a carer cannot put it back.
    if (!owner || !store.canManage(by, owner, s.medicine)) throw notFound('That is no longer in Recently deleted');
    if (store.medicineRow(s.medicine.id)) throw httpError(409, 'exists', `${s.medicine.name} is already back`);
    put('medicines', s.medicine as unknown as Record<string, unknown>);
    for (const d of s.doses) put('medicines_doses', d as unknown as Record<string, unknown>);
  }

  /** Medicine names, for the people who can see them. Hits carry the same restriction for core's own check. */
  function search(q: string, viewer: { role: SessionRole; memberId: ID | null }): SearchHit[] {
    const needle = q.trim().toLowerCase();
    if (needle.length < 2 || viewer.role === 'display') return [];
    const hits: SearchHit[] = [];
    for (const owner of store.visiblePeople(viewer)) {
      for (const r of store.medicinesFor(viewer, owner)) {
        if (!r.name.toLowerCase().includes(needle)) continue;
        hits.push({
          module: 'medicines',
          type: 'medicine',
          id: r.id,
          title: r.name,
          subtitle: `${owner.id === viewer.memberId ? 'Your' : `${owner.name}'s`} medicine${r.active ? '' : ' · paused'}`,
          url: `/medicines/person/${encodeURIComponent(owner.id)}`,
          memberIds: store.audience(owner, r),
        });
      }
    }
    return hits.slice(0, 30);
  }

  function register(): void {
    app.services.trash?.handler(TRASH_MEDICINE, {
      module: 'medicines',
      // A deleted medicine follows who may see it now, not who could when it was deleted: someone who is no longer a
      // carer no longer sees it, and a new one does.
      membersNow(snap) {
        const { medicine } = snap as MedicineSnapshot;
        const owner = store.memberById(medicine.member_id);
        return owner ? store.audience(owner, medicine) : [];
      },
      membersNowDecide: true,
      logName(snap) {
        return `a medicine for ${store.memberName((snap as MedicineSnapshot).medicine.member_id) ?? 'someone'}`;
      },
      restore(snap, by) {
        restore(snap as MedicineSnapshot, by);
        app.bus.publish('medicines');
      },
    });
    app.services.search?.provider('medicines', (q, viewer) => search(q, viewer));
  }

  /** The settings row, ready to write (defaults filled in). */
  function personRowFor(memberId: ID): PersonRow {
    return (
      store.personRow(memberId) ?? { member_id: memberId, carer_ids: '[]', child_may_log: 0, show_names: 0, follow_up_minutes: 30, updated_at: new Date(0).toISOString(), updated_by: null }
    );
  }

  return { record, snapshot, trash, register, search, personRowFor };
}

export type MedicinesPlatform = ReturnType<typeof createMedicinesPlatform>;
