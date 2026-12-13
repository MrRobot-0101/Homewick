/**
 * The pets module's part in the household platform: recently deleted (pets, medicines, vet visits,
 * insurance policies), household search, and the wording of activity lines.
 *
 * Privacy, here as everywhere in the module: no notes of any kind (vet notes, outcomes, health notes,
 * dose notes, correction reasons) leave the area through a snapshot title, a search hit or an activity
 * line. Medicine and insurance are for grown-ups outside the pets screens.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ID, SearchHit, SessionRole } from '@homewick/shared';
import type { PlatformServices } from '../../core/types.js';
import { forbidden, httpError } from '../../core/util.js';
import { shortDay } from './logic.js';
import { isAdultViewer, type AppointmentRow, type InsuranceRow, type MedRow, type PetRow, type PetStore } from './store.js';

type ActivityEntry = Parameters<NonNullable<PlatformServices['activity']>['record']>[0];

/** Record a line in the household activity log (when the platform has one). Never throws. */
export function recordActivity(app: FastifyInstance, req: FastifyRequest | null, entry: Omit<ActivityEntry, 'module' | 'actor'> & { actor?: ActivityEntry['actor'] }): void {
  try {
    app.services.activity?.record({ module: 'pets', ...entry, actor: entry.actor ?? req ?? { memberId: null } });
  } catch (err) {
    app.log.warn({ err }, 'pets: could not write to the activity log');
  }
}

/** "Alex", or "The wall display" for a display session. */
export function whoIs(store: PetStore, req: FastifyRequest): string {
  if (req.auth?.role === 'display') return 'The wall display';
  return store.memberName(req.auth?.memberId ?? null) ?? 'Someone';
}

/* ──────────────────────────────── Recently deleted ──────────────────────────────── */

export const TRASH = {
  pet: 'pets.pet',
  medication: 'pets.medication',
  appointment: 'pets.appointment',
  insurance: 'pets.insurance',
} as const;

type Row = Record<string, unknown>;

export interface PetSnapshot {
  pet: PetRow;
  meals: Row[];
  feeds: Row[];
  meds: Row[];
  doses: Row[];
  appointments: Row[];
  records: Row[];
  insurance: Row[];
  costs: Row[];
  weights: Row[];
  health: Row[];
  rota: Row[];
  swaps: Row[];
  walks: Row[];
}
export interface MedicationSnapshot {
  med: MedRow;
  doses: Row[];
}
export interface AppointmentSnapshot {
  appointment: AppointmentRow;
}
export interface InsuranceSnapshot {
  policy: InsuranceRow;
}

export function createPetsPlatform(app: FastifyInstance, store: PetStore) {
  const db = app.db;
  const all = (sql: string, ...args: unknown[]): Row[] => db.prepare(sql).all(...args) as Row[];

  /** Everything that belongs to a pet, so deleting it can be undone completely. */
  function snapshotPet(id: ID): PetSnapshot {
    const pet = store.petRow(id);
    return {
      pet,
      meals: all('SELECT * FROM pets_meals WHERE pet_id = ?', id),
      feeds: all('SELECT * FROM pets_feeds WHERE pet_id = ?', id),
      meds: all('SELECT * FROM pets_meds WHERE pet_id = ?', id),
      doses: all('SELECT * FROM pets_doses WHERE pet_id = ?', id),
      appointments: all('SELECT * FROM pets_appointments WHERE pet_id = ?', id),
      records: all('SELECT * FROM pets_records WHERE pet_id = ?', id),
      insurance: all('SELECT * FROM pets_insurance WHERE pet_id = ?', id),
      costs: all('SELECT * FROM pets_costs WHERE pet_id = ?', id),
      weights: all('SELECT * FROM pets_weights WHERE pet_id = ?', id),
      health: all('SELECT * FROM pets_health WHERE pet_id = ?', id),
      rota: all('SELECT * FROM pets_walk_rota WHERE pet_id = ?', id),
      swaps: all('SELECT * FROM pets_walk_swaps WHERE pet_id = ?', id),
      walks: all('SELECT * FROM pets_walks WHERE pet_id = ?', id),
    };
  }
  const snapshotMedication = (id: ID): MedicationSnapshot => ({ med: store.medRow(id), doses: all('SELECT * FROM pets_doses WHERE med_id = ?', id) });

  /* Putting rows back. Column names come from the table itself, never from the snapshot. */
  const columns = new Map<string, Set<string>>();
  function columnsOf(table: string): Set<string> {
    let set = columns.get(table);
    if (!set) {
      set = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
      columns.set(table, set);
    }
    return set;
  }
  function put(table: string, row: Row): void {
    const cols = Object.keys(row).filter((c) => columnsOf(table).has(c));
    db.prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`).run(Object.fromEntries(cols.map((c) => [c, row[c] ?? null])));
  }
  const exists = (table: string, id: unknown): boolean => typeof id === 'string' && Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id));
  const known = (): Set<ID> => store.knownMembers();
  /** Someone named in the record may have left since: the record stays, naming nobody. */
  const person = (id: unknown, people: Set<ID>): ID | null => (typeof id === 'string' && people.has(id) ? id : null);
  const slotIds = (): Set<ID> => new Set(store.slots().map((s) => s.id));

  function needAdult(by: { role: SessionRole }): void {
    if (!isAdultViewer({ role: by.role, memberId: null })) throw forbidden('Only a grown-up can put this back');
  }
  function needPet(petId: unknown): PetRow {
    const pet = typeof petId === 'string' ? (db.prepare('SELECT * FROM pets WHERE id = ?').get(petId) as PetRow | undefined) : undefined;
    if (!pet) throw httpError(409, 'pet_gone', 'Its pet has been deleted — put the pet back first');
    return pet;
  }

  function putDoses(doses: Row[], people: Set<ID>): void {
    for (const d of doses) put('pets_doses', { ...d, given_by: person(d.given_by, people) });
  }

  function putAppointments(appointments: Row[]): void {
    // The calendar event went when the visit was deleted: it comes back without one ("Add to calendar" again),
    // so a restore never makes a second event. Follow-up links are put back once every visit is in.
    for (const a of appointments) put('pets_appointments', { ...a, event_id: null, follow_up_of: null });
    for (const a of appointments) {
      if (exists('pets_appointments', a.follow_up_of)) db.prepare('UPDATE pets_appointments SET follow_up_of = ? WHERE id = ?').run(a.follow_up_of, a.id);
    }
  }

  function restorePet(s: PetSnapshot): void {
    if (exists('pets', s.pet.id)) throw httpError(409, 'exists', `${s.pet.name} is already back`);
    const people = known();
    const slots = slotIds();
    db.transaction(() => {
      put('pets', s.pet as unknown as Row);
      for (const m of s.meals) put('pets_meals', m);
      for (const f of s.feeds) put('pets_feeds', { ...f, fed_by: person(f.fed_by, people) });
      for (const m of s.meds) put('pets_meds', { ...m, giver_id: person(m.giver_id, people) });
      putDoses(s.doses, people);
      putAppointments(s.appointments);
      for (const r of s.records) put('pets_records', r);
      for (const i of s.insurance) put('pets_insurance', i);
      for (const c of s.costs) put('pets_costs', c);
      for (const w of s.weights) put('pets_weights', w);
      for (const h of s.health) put('pets_health', h);
      for (const r of s.rota) if (slots.has(r.slot_id as string)) put('pets_walk_rota', { ...r, member_id: person(r.member_id, people) });
      for (const r of s.swaps) if (slots.has(r.slot_id as string)) put('pets_walk_swaps', { ...r, member_id: person(r.member_id, people) });
      for (const w of s.walks) put('pets_walks', { ...w, walked_by: person(w.walked_by, people), slot_id: slots.has(w.slot_id as string) ? w.slot_id : null });
    })();
  }

  function restoreMedication(s: MedicationSnapshot): void {
    needPet(s.med.pet_id);
    if (exists('pets_meds', s.med.id)) throw httpError(409, 'exists', `${s.med.name} is already back`);
    const people = known();
    db.transaction(() => {
      put('pets_meds', { ...(s.med as unknown as Row), giver_id: person(s.med.giver_id, people) });
      putDoses(s.doses, people);
    })();
  }

  function restoreAppointment(s: AppointmentSnapshot): void {
    needPet(s.appointment.pet_id);
    if (exists('pets_appointments', s.appointment.id)) throw httpError(409, 'exists', 'That vet visit is already back');
    putAppointments([s.appointment as unknown as Row]);
  }

  function restoreInsurance(s: InsuranceSnapshot): void {
    needPet(s.policy.pet_id);
    if (exists('pets_insurance', s.policy.id)) throw httpError(409, 'exists', 'That policy is already back');
    put('pets_insurance', s.policy as unknown as Row);
  }

  const files = () => app.services.attachments;
  const changed = (): void => {
    app.bus.publish('pets');
    app.bus.publish('agenda');
  };

  /** Register the handlers and the search provider (once every platform service is in place). */
  function register(): void {
    const trash = app.services.trash;
    if (trash) {
      trash.handler(TRASH.pet, {
        module: 'pets',
        restore(snapshot, by) {
          needAdult(by);
          restorePet(snapshot as PetSnapshot);
          changed();
        },
        purge(snapshot) {
          const s = snapshot as PetSnapshot;
          files()?.removeFor('pets.pet', s.pet.id);
          for (const r of s.records) files()?.removeFor('pets.record', r.id as string);
          for (const a of s.appointments) files()?.removeFor('pets.appointment', a.id as string);
          for (const i of s.insurance) files()?.removeFor('pets.insurance', i.id as string);
        },
      });
      trash.handler(TRASH.medication, {
        module: 'pets',
        restore(snapshot, by) {
          needAdult(by);
          restoreMedication(snapshot as MedicationSnapshot);
          changed();
        },
      });
      trash.handler(TRASH.appointment, {
        module: 'pets',
        restore(snapshot, by) {
          needAdult(by);
          restoreAppointment(snapshot as AppointmentSnapshot);
          changed();
        },
        purge(snapshot) {
          files()?.removeFor('pets.appointment', (snapshot as AppointmentSnapshot).appointment.id);
        },
      });
      trash.handler(TRASH.insurance, {
        module: 'pets',
        restore(snapshot, by) {
          needAdult(by);
          restoreInsurance(snapshot as InsuranceSnapshot);
          changed();
        },
        purge(snapshot) {
          files()?.removeFor('pets.insurance', (snapshot as InsuranceSnapshot).policy.id);
        },
      });
    }
    app.services.search?.provider('pets', (q, viewer) => search(q, viewer));
  }

  /* ─────────────────────────────────── Search ─────────────────────────────────── */

  /**
   * Pets by name, breed or kind; vet visits by reason or practice (never their notes); medicines for
   * grown-ups only. Children and the wall display see the same pets and visits the pets area shows them.
   */
  function search(q: string, viewer: { role: SessionRole; memberId: ID | null }): SearchHit[] {
    const needle = q.trim().toLowerCase();
    if (needle.length < 2) return [];
    const has = (...texts: (string | null | undefined)[]): boolean => texts.some((t) => (t ?? '').toLowerCase().includes(needle));
    const adult = isAdultViewer(viewer);
    const hits: SearchHit[] = [];
    const pets = db.prepare('SELECT * FROM pets ORDER BY archived, name').all() as PetRow[];
    const byId = new Map(pets.map((p) => [p.id, p]));
    for (const p of pets) {
      if (!has(p.name, p.breed, p.species.replace('-', ' '))) continue;
      hits.push({
        module: 'pets',
        type: 'pet',
        id: p.id,
        title: p.name,
        subtitle: [p.breed || p.species.replace('-', ' '), p.archived ? 'no longer with the family' : ''].filter(Boolean).join(' · '),
        url: `/pets/${p.id}`,
      });
    }
    if (adult) {
      for (const m of db.prepare('SELECT * FROM pets_meds ORDER BY active DESC, name').all() as MedRow[]) {
        const p = byId.get(m.pet_id);
        if (!p || !has(m.name)) continue;
        hits.push({ module: 'pets', type: 'medication', id: m.id, title: m.name, subtitle: `${p.name}'s medicine${m.active ? '' : ' · paused'}`, url: `/pets/${p.id}/medication`, adultOnly: true });
      }
    }
    for (const a of db.prepare('SELECT * FROM pets_appointments ORDER BY date DESC').all() as AppointmentRow[]) {
      const p = byId.get(a.pet_id);
      if (!p || p.archived || !has(a.reason, a.vet, `${p.name} vet`)) continue;
      hits.push({
        module: 'pets',
        type: 'appointment',
        id: a.id,
        title: `${p.name} at the vet`,
        subtitle: [a.reason, a.vet, shortDay(a.date)].filter(Boolean).join(' · '),
        url: `/pets/${p.id}/vet`,
        date: a.date,
      });
    }
    return hits.slice(0, 30);
  }

  return { snapshotPet, snapshotMedication, register, search };
}

export type PetsPlatform = ReturnType<typeof createPetsPlatform>;
