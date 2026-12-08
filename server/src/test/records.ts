/**
 * Test fixtures for files: a bare, real record of an owner type with a chosen id, so the owning area's
 * "files only hang off records that exist" guard lets its files through. Rows are written straight into the
 * area's tables (only the columns they cannot do without), with a parent record where one is needed.
 */
import type { FastifyInstance } from 'fastify';

const now = () => new Date().toISOString();

/** Rows an owner type needs, parent first. `id` is the record's own id. */
function rowsFor(ownerType: string, id: string): [string, Record<string, unknown>][] {
  const at = now();
  const pet = `pet-of-${id}`;
  const trip = `trip-of-${id}`;
  const vehicle = `vehicle-of-${id}`;
  switch (ownerType) {
    case 'pets.pet':
      return [['pets', { id, name: 'Rex', created_at: at }]];
    case 'pets.record':
      return [['pets', { id: pet, name: 'Rex', created_at: at }], ['pets_records', { id, pet_id: pet, name: 'Rabies', date_given: '2026-01-01', created_at: at }]];
    case 'pets.appointment':
      return [['pets', { id: pet, name: 'Rex', created_at: at }], ['pets_appointments', { id, pet_id: pet, date: '2027-01-10', created_at: at }]];
    case 'pets.insurance':
      return [['pets', { id: pet, name: 'Rex', created_at: at }], ['pets_insurance', { id, pet_id: pet, provider: 'Petplan', created_at: at }]];
    case 'trips.trip':
      return [['trips', { id, name: 'Cornwall', created_at: at, updated_at: at }]];
    case 'trips.booking':
      return [['trips', { id: trip, name: 'Cornwall', created_at: at, updated_at: at }], ['trips_bookings', { id, trip_id: trip, type: 'accommodation', created_at: at, updated_at: at }]];
    case 'meals.recipe':
      return [['meals_recipes', { id, title: 'Soup', created_at: at, updated_at: at }]];
    case 'money.payment':
      return [['money_payments', { id, name: 'Rent', amount_pence: 90000, created_at: at, updated_at: at }]];
    case 'vehicles.vehicle':
      return [['vehicles', { id, nickname: 'The Niro', created_at: at }]];
    case 'vehicles.service':
      return [['vehicles', { id: vehicle, nickname: 'The Niro', created_at: at }], ['vehicles_services', { id, vehicle_id: vehicle, date: '2026-06-01', created_at: at }]];
    case 'renewals.renewal':
      return [['renewals', { id, kind: 'other', title: 'Broadband', renewal_date: '2027-03-01', anchor_day: 1, created_at: at }]];
    default:
      throw new Error(`realRecord: no fixture for ${ownerType}`);
  }
}

/** Make sure a record of `ownerType` with this id exists (idempotent). Returns the id. */
export function realRecord(app: FastifyInstance, ownerType: string, id: string): string {
  for (const [table, row] of rowsFor(ownerType, id)) {
    const cols = Object.keys(row);
    app.db.prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`).run(row);
  }
  return id;
}
