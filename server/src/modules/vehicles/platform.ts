/**
 * The vehicles module's part in the household-wide platform: the activity log, "Recently deleted",
 * search and tidying up after someone leaves the household. Everything here is grown-ups only, the
 * same as the area itself, and is called with `?.` so the module works with or without the platform.
 */
import type { FastifyInstance } from 'fastify';
import type { ID, SearchHit, SessionRole } from '@homewick/shared';
import type { Actor } from '../../core/types.js';
import { httpError } from '../../core/util.js';
import { normaliseRegistration } from './dvla.js';
import { stateKeys, vehiclesState } from './state.js';
import type { CandidateRow, ChargeRow, DateRow, FinanceRow, FuelRow, OdometerRow, ServiceRow, Store, VehicleRow } from './store.js';

/** Everything needed to put a deleted vehicle back exactly as it was. */
export interface VehicleSnapshot {
  vehicle: VehicleRow;
  dates: DateRow[];
  services: ServiceRow[];
  odometer: OdometerRow[];
  finance: FinanceRow | null;
  candidates: CandidateRow[];
  charges: ChargeRow[];
  fuel: FuelRow[];
  /** Tax / MOT dates the family had deleted, so DVLA does not put them back. */
  dismissed: string[];
}

/** One deleted log entry (a service, a charge, a fill-up or an odometer reading). */
export interface EntrySnapshot<T> {
  vehicleId: ID;
  nickname: string;
  row: T;
}

export const RECORD = {
  vehicle: 'vehicles.vehicle',
  service: 'vehicles.service',
  charge: 'vehicles.charge',
  fuel: 'vehicles.fuel',
  odometer: 'vehicles.odometer',
} as const;

const TABLE: Record<Exclude<keyof typeof RECORD, 'vehicle'>, string> = {
  service: 'vehicles_services',
  charge: 'vehicles_charges',
  fuel: 'vehicles_fuel',
  odometer: 'vehicles_odometer',
};

const isGrownUp = (role: SessionRole): boolean => role === 'admin' || role === 'adult';

export interface Platform {
  /** A line in the household activity log, for grown-ups only (like everything about the cars). */
  record(actor: Actor, action: string, recordType: string, recordId: ID | null, summary: string, opts?: { changes?: { field: string; from: string | null; to: string | null }[]; url?: string | null }): void;
  /** Keep a deleted record for "Recently deleted". True when the platform took it (so attached files must wait for the purge). */
  trash(actor: Actor, recordType: string, recordId: ID, title: string, snapshot: unknown): boolean;
  /** Everything that hangs off a vehicle, for its snapshot. */
  vehicleSnapshot(id: ID): VehicleSnapshot;
}

export function createPlatform(app: FastifyInstance, store: Store): Platform {
  const state = vehiclesState(app);

  const platform: Platform = {
    record(actor, action, recordType, recordId, summary, opts = {}) {
      try {
        app.services.activity?.record({ module: 'vehicles', action, recordType, recordId, summary, changes: opts.changes, url: opts.url ?? (recordId && recordType === RECORD.vehicle ? `/vehicles/${recordId}` : null), actor, adultOnly: true });
      } catch (err) {
        app.log.error({ err }, 'vehicles: could not write to the activity log');
      }
    },
    trash(actor, recordType, recordId, title, snapshot) {
      const trash = app.services.trash;
      if (!trash) return false;
      try {
        trash.put({ recordType, recordId, title, snapshot, actor, adultOnly: true });
        return true;
      } catch (err) {
        app.log.error({ err }, 'vehicles: could not keep the deleted record');
        return false;
      }
    },
    vehicleSnapshot(id) {
      const vehicle = store.row(id);
      return {
        vehicle,
        dates: store.q.dates.all(id) as DateRow[],
        services: store.q.services.all(id) as ServiceRow[],
        odometer: store.q.odometer.all(id) as OdometerRow[],
        finance: store.financeRow(id),
        candidates: store.q.candidates.all(id) as CandidateRow[],
        charges: store.q.charges.all(id) as ChargeRow[],
        fuel: store.q.fuel.all(id) as FuelRow[],
        dismissed: state.kv.get<string[]>(stateKeys.dismissed(id)) ?? [],
      };
    },
  };
  return platform;
}

/** Register the trash handlers, the search provider and the member-removal listener. Safe to call again (tests). */
export function registerPlatform(app: FastifyInstance, store: Store, platform: Platform): void {
  const db = app.db;
  const state = vehiclesState(app);

  /** Insert a row taken from this table earlier, using only the columns the table has now. Returns rows inserted. */
  function insertRow(table: string, row: Record<string, unknown>, orIgnore = false): number {
    const columns = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    const keys = Object.keys(row).filter((k) => columns.has(k));
    return db.prepare(`INSERT ${orIgnore ? 'OR IGNORE ' : ''}INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((k) => `@${k}`).join(', ')})`).run(Object.fromEntries(keys.map((k) => [k, row[k]]))).changes;
  }
  const changed = () => {
    app.bus.publish('vehicles');
    app.bus.publish('agenda');
    // What comes back may be a cost Money adds up.
    if (app.moduleEnabled('money')) app.bus.publish('money');
  };
  const removeFiles = (ownerType: string, id: ID) => {
    try {
      app.services.attachments?.removeFor(ownerType, id);
    } catch (err) {
      app.log.error({ err }, 'vehicles: could not remove attached files');
    }
  };

  const trash = app.services.trash;
  if (trash) {
    trash.handler(RECORD.vehicle, {
      module: 'vehicles',
      restore(raw) {
        const snap = raw as VehicleSnapshot;
        if (!snap?.vehicle?.id) throw httpError(400, 'bad_snapshot', 'That cannot be put back.');
        if (db.prepare('SELECT 1 FROM vehicles WHERE id = ?').get(snap.vehicle.id)) throw httpError(409, 'already_restored', `${snap.vehicle.nickname} is already back.`);
        db.transaction(() => {
          insertRow('vehicles', snap.vehicle as unknown as Record<string, unknown>);
          for (const d of snap.dates ?? []) insertRow('vehicles_dates', d as unknown as Record<string, unknown>, true);
          for (const r of snap.services ?? []) insertRow('vehicles_services', r as unknown as Record<string, unknown>, true);
          for (const r of snap.odometer ?? []) insertRow('vehicles_odometer', r as unknown as Record<string, unknown>, true);
          if (snap.finance) insertRow('vehicles_finance', snap.finance as unknown as Record<string, unknown>, true);
          for (const r of snap.candidates ?? []) insertRow('vehicles_candidates', r as unknown as Record<string, unknown>, true);
          for (const r of snap.charges ?? []) insertRow('vehicles_charges', r as unknown as Record<string, unknown>, true);
          for (const r of snap.fuel ?? []) insertRow('vehicles_fuel', r as unknown as Record<string, unknown>, true);
          if (snap.dismissed?.length) state.kv.set(stateKeys.dismissed(snap.vehicle.id), snap.dismissed);
        })();
        // The activity line ("… put back …") is written by Recently deleted itself.
        changed();
      },
      purge(raw) {
        const snap = raw as VehicleSnapshot;
        if (!snap?.vehicle?.id) return;
        removeFiles(RECORD.vehicle, snap.vehicle.id);
        state.kv.remove(stateKeys.dvlaFormer(snap.vehicle.id));
        for (const s of snap.services ?? []) removeFiles(RECORD.service, s.id);
      },
    });

    for (const kind of Object.keys(TABLE) as (keyof typeof TABLE)[]) {
      trash.handler(RECORD[kind], {
        module: 'vehicles',
        restore(raw) {
          const snap = raw as EntrySnapshot<{ id: string; date: string } & Record<string, unknown>>;
          if (!snap?.row?.id) throw httpError(400, 'bad_snapshot', 'That cannot be put back.');
          if (!db.prepare('SELECT 1 FROM vehicles WHERE id = ?').get(snap.vehicleId)) throw httpError(409, 'vehicle_gone', `${snap.nickname} has been deleted. Put the car back first.`);
          if (kind === 'odometer' && db.prepare('SELECT 1 FROM vehicles_odometer WHERE vehicle_id = ? AND date = ? AND id != ?').get(snap.vehicleId, snap.row.date, snap.row.id)) {
            throw httpError(409, 'reading_exists', 'There is already a reading for that day.');
          }
          // Put back once: restoring twice must not count the money twice.
          if (insertRow(TABLE[kind], snap.row, true) === 0) return;
          changed();
        },
        purge(raw) {
          const snap = raw as EntrySnapshot<{ id: string }>;
          if (kind === 'service' && snap?.row?.id) removeFiles(RECORD.service, snap.row.id);
        },
      });
    }
  }

  app.services.search?.provider('vehicles', (query, viewer): SearchHit[] => {
    if (!isGrownUp(viewer.role) || !app.moduleEnabled('vehicles')) return [];
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const reg = normaliseRegistration(query);
    return store
      .rows(true)
      .filter((v) => {
        const words = [v.nickname, v.make, v.model, `${v.make} ${v.model}`].map((w) => w.toLowerCase());
        return words.some((w) => w.includes(q)) || (reg.length >= 2 && v.registration.includes(reg));
      })
      .slice(0, 20)
      .map((v) => ({
        module: 'vehicles',
        type: 'vehicle',
        id: v.id,
        title: v.nickname,
        subtitle: [[v.make, v.model].filter(Boolean).join(' '), v.registration, v.archived ? 'no longer ours' : ''].filter(Boolean).join(' · ') || null,
        url: `/vehicles/${v.id}`,
        adultOnly: true,
      }));
  });

  // Someone leaving the household no longer drives the car. Everything else about the car stays.
  app.services.members?.onRemoved((memberId) => {
    try {
      for (const v of store.rows(true)) {
        let ids: unknown;
        try {
          ids = JSON.parse(v.driver_ids);
        } catch {
          continue;
        }
        if (!Array.isArray(ids) || !ids.includes(memberId)) continue;
        db.prepare('UPDATE vehicles SET driver_ids = ? WHERE id = ?').run(JSON.stringify(ids.filter((id) => id !== memberId)), v.id);
      }
      app.bus.publish('vehicles');
    } catch (err) {
      app.log.error({ err }, 'vehicles: could not tidy up after a member left');
    }
  });
}
