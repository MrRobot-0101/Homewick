/** HTTP routes for the vehicles module. Adults only, enforced here (not just in the app). */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  ChargeEntry,
  ChargePlan,
  ChargePriceSlot,
  ChargingSetup,
  DvlaLookup,
  DvlaStatus,
  FuelEntry,
  ID,
  OdometerReading,
  VehicleCandidate,
  VehicleDetail,
  VehicleKeyDate,
  VehicleServiceEntry,
  VehicleSummary,
} from '@homewick/shared';
import { addDays, badRequest, forbidden, httpError, newId, notFound, nowIso, parse } from '../../core/util.js';
import { handleSubject } from '../../core/notification-subjects.js';
import { pickSameBill } from '../../core/same-bill.js';
import { SUBJECT } from './registry.js';
import { roundOf } from './jobs.js';
import { addMonths, dayOfMonth, isClockTime, isRealDate, round2 } from './dates.js';
import { normaliseRegistration } from './dvla.js';
import { safeFeedUrl, SUGGESTED_FEEDS } from './fuelprices.js';
import type { Jobs } from './jobs.js';
import { JURISDICTIONS, registrationDate, VEHICLE_TYPES } from './mot.js';
import { isAgileRegion } from './octopus.js';
import { RECORD, type EntrySnapshot, type Platform } from './platform.js';
import { stateKeys, vehiclesState } from './state.js';
import {
  DVLA_MANUAL_EVERY_MS,
  DEFAULT_MILES_PER_KWH,
  FINANCE_TYPES,
  FUELS,
  isPlugIn,
  isSensorName,
  KEY_DATE_KINDS,
  KIND_META,
  TARIFF_MODES,
  type CandidateRow,
  type ChargeRow,
  type DateRow,
  type FuelRow,
  type OdometerRow,
  type ServiceRow,
  type Store,
  type VehicleRow,
} from './store.js';

/* ───────────────────────────────── Validation ──────────────────────────────── */

const isoDate = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
const clock = z.string().refine(isClockTime, 'expected a time like 07:00');
const money = (max = 1_000_000) => z.number().finite().min(0, 'cannot be negative').max(max);
const text = (max: number) => z.string().trim().max(max);
/**
 * A Home Assistant name such as "sensor.polestar_battery". Empty = not used. Only sensors: the
 * car's page shows whatever these point at, so they must not be able to point at a lock, a person
 * or a camera.
 */
const sensor = z
  .string()
  .trim()
  .toLowerCase()
  .max(120)
  .refine((s) => s === '' || isSensorName(s), 'Home Assistant names for a car look like sensor.polestar_battery (only names starting sensor. or binary_sensor. can be used)');
const link = z
  .string()
  .trim()
  .max(500)
  .refine((s) => s === '' || /^https?:\/\/\S+$/i.test(s), 'expected a web address starting http:// or https://');

const vehicleFields = {
  nickname: z.string().trim().min(1, 'give it a name').max(60),
  registration: text(12),
  make: text(60),
  model: text(60),
  year: z.number().int().min(1900).max(2100).nullable(),
  colour: text(40),
  fuel: z.enum(FUELS),
  driverIds: z.array(z.string().min(1)).max(20),
  batteryKwh: z.number().finite().min(1, 'expected the usable battery size in kWh').max(250).nullable(),
  milesPerKwh: z.number().finite().min(0.5).max(10).nullable(),
  chargerKw: z.number().finite().min(1).max(50).nullable(),
  mpg: z.number().finite().min(5).max(300).nullable(),
  targetPercent: z.number().int().min(20, 'the target should be between 20 and 100').max(100, 'the target should be between 20 and 100'),
  readyBy: clock,
  sensors: z.object({ battery: sensor, charging: sensor, range: sensor, chargerPower: sensor }).partial(),
  currentValue: money(10_000_000).nullable(),
  valuedOn: isoDate.nullable(),
  notes: text(4000),
  archived: z.boolean(),
  vehicleType: z.enum(VEHICLE_TYPES),
  jurisdiction: z.enum(JURISDICTIONS),
  /** "2023-06-14" from the V5C, or "2023-06". */
  firstRegistered: z
    .string()
    .trim()
    .refine((v) => registrationDate(v) !== null, 'expected the date of first registration, like 2023-06-14 (or just 2023-06)')
    .nullable(),
  annualMiles: z.number().int('whole miles a year, please').min(100, 'expected miles a year, such as 8000').max(100_000).nullable(),
  chargingLossPercent: z.number().finite().min(0, 'between 0 and 40').max(40, 'between 0 and 40').nullable(),
};
const vehiclePatch = z.object(vehicleFields).partial();
const vehicleCreate = vehiclePatch.extend({ nickname: vehicleFields.nickname, motDue: isoDate.nullable().optional(), taxDue: isoDate.nullable().optional() });

const dateFields = {
  kind: z.enum(KEY_DATE_KINDS),
  title: text(80),
  dueDate: isoDate.nullable(),
  repeatMonths: z.number().int('expected a whole number of months').min(1).max(120).nullable(),
  provider: text(80),
  policyNumber: text(60),
  cost: money(100_000).nullable(),
  costPeriod: z.enum(['year', 'month']),
  intervalMiles: z.number().int().min(500, 'expected a number of miles, such as 18000').max(200_000).nullable(),
  lastDoneDate: isoDate.nullable(),
  lastDoneMiles: z.number().int().min(0).max(2_000_000).nullable(),
  remindDaysBefore: z.array(z.number().int().min(0).max(120, 'reminders can be up to 120 days before')).max(6),
  notes: text(2000),
};
const dateCreate = z.object(dateFields).partial().extend({ kind: dateFields.kind });
const datePatch = z.object(dateFields).partial();
const dateDone = z.object({
  /** The due date on the screen when "done" was tapped: a mismatch means someone else got there first. */
  dueDate: isoDate.nullable().optional(),
  doneOn: isoDate.optional(),
  miles: z.number().int().min(0).max(2_000_000).nullable().optional(),
  cost: money(100_000).nullable().optional(),
  nextDate: isoDate.nullable().optional(),
  garage: text(80).optional(),
  work: text(2000).optional(),
  /** Insurance, breakdown cover…: who it is with now, when that changed at renewal. */
  provider: text(80).optional(),
  /** The family has been asked "is this right?" about the mileage, and said yes. */
  confirmed: z.boolean().optional(),
});

const serviceFields = {
  date: isoDate,
  miles: z.number().int().min(0).max(2_000_000).nullable(),
  garage: text(80),
  work: text(2000),
  cost: money(100_000).nullable(),
};
const serviceCreate = z.object(serviceFields).partial().extend({ date: serviceFields.date, confirmed: z.boolean().optional() });
const servicePatch = z.object(serviceFields).partial().extend({ confirmed: z.boolean().optional() });

const odometerCreate = z.object({
  miles: z.number().int('whole miles, please').min(0).max(2_000_000),
  date: isoDate.optional(),
  note: text(200).optional(),
  /** The family has been asked "is this right?" about a reading far above the last one, and said yes. */
  confirmed: z.boolean().optional(),
});
/** More than this many miles a day since the last reading is nearly always an extra digit. */
const MOST_MILES_A_DAY = 300;

const financeBody = z.object({
  type: z.enum(FINANCE_TYPES),
  lender: text(80).optional(),
  agreementNumber: text(60).optional(),
  startDate: isoDate,
  termMonths: z.number().int('expected a whole number of months').min(1).max(120),
  monthlyPayment: z.number().finite().gt(0, 'expected the monthly payment in pounds').max(100_000),
  paymentDay: z.number().int().min(1).max(31).optional(),
  deposit: money().nullable().optional(),
  apr: z.number().finite().min(0).max(100).nullable().optional(),
  balloon: money().nullable().optional(),
  annualMileage: z.number().int().min(1000, 'expected miles a year, such as 8000').max(100_000).nullable().optional(),
  excessPencePerMile: z.number().finite().min(0).max(500).nullable().optional(),
  startMiles: z.number().int().min(0).max(2_000_000).nullable().optional(),
  notes: text(2000).optional(),
});

const replacementBody = z.object({ replaceOn: isoDate.nullable(), budget: money(10_000_000).nullable(), savedSoFar: money(10_000_000).nullable(), notes: text(4000) }).partial();

const candidateFields = {
  name: z.string().trim().min(1, 'give it a name').max(100),
  link,
  price: money(10_000_000).nullable(),
  rangeMiles: z.number().int().min(0).max(2000).nullable(),
  fuel: z.enum(FUELS),
  monthlyFinance: money(100_000).nullable(),
  milesPerKwh: z.number().finite().min(0.5).max(10).nullable(),
  mpg: z.number().finite().min(5).max(300).nullable(),
  taxPerYear: money(10_000).nullable(),
  insurancePerYear: money(50_000).nullable(),
  notes: text(4000),
  pros: text(2000),
  cons: text(2000),
};
const candidateCreate = z.object(candidateFields).partial().extend({ name: candidateFields.name });
const candidatePatch = z.object(candidateFields).partial();

const chargeFields = {
  kwh: z.number().finite().gt(0, 'expected the kWh added').max(500),
  /** The family has been asked "is this right?" about a charge bigger than the battery, and said yes. */
  confirmed: z.boolean(),
  date: isoDate,
  cost: money(1000).nullable(),
  location: z.enum(['home', 'public']),
  note: text(200),
};
const chargeCreate = z.object(chargeFields).partial().extend({ kwh: chargeFields.kwh });
const chargePatch = z.object(chargeFields).partial();

const batteryBody = z.object({
  percent: z.number().finite().min(0, 'between 0 and 100').max(100, 'between 0 and 100').nullable(),
  charging: z.enum(['charging', 'plugged-in', 'not-charging', 'unknown']).optional(),
});

const rate = z.number().finite().min(0, 'cannot be negative').max(200, 'expected pence per kWh, such as 24.5');
const setupBody = z
  .object({
    mode: z.enum(TARIFF_MODES),
    standardRate: rate.nullable(),
    rateSource: z.enum(['household', 'own']),
    offPeakStart: clock,
    offPeakEnd: clock,
    offPeakRate: rate.nullable(),
    peakStart: clock,
    peakEnd: clock,
    peakRate: rate.nullable(),
    homeChargerKw: z.number().finite().min(1, 'expected the charger power in kW, such as 7.4').max(50),
    chargingLossPercent: z.number().finite().min(0, 'between 0 and 40').max(40, 'between 0 and 40'),
    fuelPriceMode: z.enum(['manual', 'feed']),
    agileRegion: z.string().refine(isAgileRegion, 'pick a region from the list').nullable(),
    eveningNotify: z.boolean(),
    eveningNotifyTime: clock,
    lowBatteryNudge: z.boolean(),
    lowBatteryPercent: z.number().int().min(5).max(90),
    petrolPence: z.number().finite().min(50, 'expected pence per litre, such as 140').max(500),
    dieselPence: z.number().finite().min(50, 'expected pence per litre, such as 148').max(500),
  })
  .partial();

const fuelFeedBody = z.object({
  enabled: z.boolean(),
  urls: z
    .array(z.string().trim().max(500).refine(safeFeedUrl, 'each feed must be an https:// web address on the retailer’s own site (not on your home network)'))
    .max(30, 'up to 30 feeds')
    .optional(),
  radiusMiles: z.number().int().min(1).max(100).optional(),
});

const fuelFields = {
  cost: z.number().finite().gt(0, 'expected what it cost, in pounds').max(1000),
  date: isoDate,
  litres: z.number().finite().gt(0, 'expected the litres').max(500).nullable(),
  note: text(200),
};
const fuelCreate = z.object(fuelFields).partial().extend({ cost: fuelFields.cost });
const fuelPatch = z.object(fuelFields).partial();

const keyBody = z.object({ apiKey: z.string().trim().min(8, 'that looks too short to be a DVLA key').max(200) });
const lookupBody = z.object({ registration: z.string().trim().min(1).max(12) });

const isAdult = (req: FastifyRequest): boolean => req.auth?.role === 'admin' || req.auth?.role === 'adult';
const ADULT = { config: { adult: true } } as const;
const ADMIN = { config: { admin: true } } as const;

const params = (req: FastifyRequest): Record<string, string> => req.params as Record<string, string>;
const orNull = <T>(value: T | null | undefined, fallback: T | null): T | null => (value === undefined ? fallback : value);
const miles = (n: number): string => `${n.toLocaleString('en-GB')} miles`;
/** The first registration as typed ("2023-06-14" or "2023-06"), refused when it is still to come. */
const notFutureRegistration = (value: string | null, today: string): string | null => {
  if (!value) return null;
  const reg = registrationDate(value);
  if (!reg) throw badRequest('firstRegistered: expected the date of first registration, like 2023-06-14');
  if (reg.date > today) throw badRequest('firstRegistered: the first registration cannot be in the future');
  return value;
};

/** What changed on a vehicle, for the activity log. Plain facts only: nothing from Home Assistant, no notes. */
const VEHICLE_CHANGE_FIELDS: [keyof VehicleRow, string][] = [
  ['nickname', 'Name'],
  ['registration', 'Registration'],
  ['make', 'Make'],
  ['model', 'Model'],
  ['year', 'Year'],
  ['colour', 'Colour'],
  ['fuel', 'Fuel'],
  ['vehicle_type', 'Type of vehicle'],
  ['jurisdiction', 'Registered in'],
  ['first_registered', 'First registered'],
  ['annual_miles', 'Miles a year'],
  ['battery_kwh', 'Battery, kWh'],
  ['miles_per_kwh', 'Miles per kWh'],
  ['charger_kw', 'Charger, kW'],
  ['charging_loss_pct', 'Charging losses, %'],
  ['mpg', 'Miles per gallon'],
  ['target_percent', 'Charge to, %'],
  ['ready_by', 'Ready by'],
  ['current_value', 'Value'],
];
function vehicleChanges(before: VehicleRow, after: VehicleRow): { field: string; from: string | null; to: string | null }[] {
  const text = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));
  const out = VEHICLE_CHANGE_FIELDS.filter(([k]) => text(before[k]) !== text(after[k])).map(([k, field]) => ({ field, from: text(before[k]), to: text(after[k]) }));
  if (before.driver_ids !== after.driver_ids) out.push({ field: 'Who drives it', from: null, to: null });
  if (before.notes !== after.notes) out.push({ field: 'Notes', from: null, to: null });
  return out;
}

const niceDate = (date: string): string => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export function registerRoutes(app: FastifyInstance, store: Store, jobs: Jobs, platform: Platform): void {
  const db = app.db;
  const state = vehiclesState(app);
  const isAdmin = (req: FastifyRequest): boolean => req.auth?.role === 'admin';

  const w = {
    insertVehicle: db.prepare(
      `INSERT INTO vehicles (id, nickname, registration, make, model, year, colour, fuel, driver_ids, battery_kwh, miles_per_kwh, charger_kw, mpg, target_percent, ready_by,
         sensor_battery, sensor_charging, sensor_range, sensor_power, current_value, valued_on, notes, archived, created_at,
         vehicle_type, jurisdiction, first_registered, annual_miles, charging_loss_pct)
       VALUES (@id, @nickname, @registration, @make, @model, @year, @colour, @fuel, @driver_ids, @battery_kwh, @miles_per_kwh, @charger_kw, @mpg, @target_percent, @ready_by,
         @sensor_battery, @sensor_charging, @sensor_range, @sensor_power, @current_value, @valued_on, @notes, @archived, @created_at,
         @vehicle_type, @jurisdiction, @first_registered, @annual_miles, @charging_loss_pct)`,
    ),
    updateVehicle: db.prepare(
      `UPDATE vehicles SET nickname = @nickname, registration = @registration, make = @make, model = @model, year = @year, colour = @colour, fuel = @fuel,
         driver_ids = @driver_ids, battery_kwh = @battery_kwh, miles_per_kwh = @miles_per_kwh, charger_kw = @charger_kw, mpg = @mpg, target_percent = @target_percent,
         ready_by = @ready_by, sensor_battery = @sensor_battery, sensor_charging = @sensor_charging, sensor_range = @sensor_range, sensor_power = @sensor_power,
         current_value = @current_value, valued_on = @valued_on, notes = @notes, archived = @archived, dvla = @dvla,
         vehicle_type = @vehicle_type, jurisdiction = @jurisdiction, first_registered = @first_registered, annual_miles = @annual_miles, charging_loss_pct = @charging_loss_pct
       WHERE id = @id`,
    ),
    deleteVehicle: db.prepare('DELETE FROM vehicles WHERE id = ?'),
    setBattery: db.prepare('UPDATE vehicles SET manual_percent = ?, manual_charging = ?, manual_at = ? WHERE id = ?'),
    setReplacement: db.prepare('UPDATE vehicles SET replace_on = ?, replace_budget = ?, replace_saved = ?, replace_notes = ? WHERE id = ?'),
    insertDate: db.prepare(
      `INSERT INTO vehicles_dates (id, vehicle_id, kind, title, due_date, repeat_months, provider, policy_number, cost, cost_period, interval_miles, last_done_date, last_done_miles,
         remind_days_before, notes, source, created_at)
       VALUES (@id, @vehicle_id, @kind, @title, @due_date, @repeat_months, @provider, @policy_number, @cost, @cost_period, @interval_miles, @last_done_date, @last_done_miles,
         @remind_days_before, @notes, @source, @created_at)`,
    ),
    updateDate: db.prepare(
      `UPDATE vehicles_dates SET kind = @kind, title = @title, due_date = @due_date, repeat_months = @repeat_months, provider = @provider, policy_number = @policy_number,
         cost = @cost, cost_period = @cost_period, interval_miles = @interval_miles, last_done_date = @last_done_date, last_done_miles = @last_done_miles,
         remind_days_before = @remind_days_before, notes = @notes, source = @source
       WHERE id = @id`,
    ),
    deleteDate: db.prepare('DELETE FROM vehicles_dates WHERE id = ?'),
    insertService: db.prepare('INSERT INTO vehicles_services (id, vehicle_id, date, miles, garage, work, cost, created_at) VALUES (@id, @vehicle_id, @date, @miles, @garage, @work, @cost, @created_at)'),
    updateService: db.prepare('UPDATE vehicles_services SET date = @date, miles = @miles, garage = @garage, work = @work, cost = @cost WHERE id = @id'),
    deleteService: db.prepare('DELETE FROM vehicles_services WHERE id = ?'),
    services: db.prepare('SELECT id FROM vehicles_services WHERE vehicle_id = ?'),
    insertReading: db.prepare('INSERT INTO vehicles_odometer (id, vehicle_id, date, miles, note, created_at) VALUES (@id, @vehicle_id, @date, @miles, @note, @created_at)'),
    updateReading: db.prepare('UPDATE vehicles_odometer SET miles = ?, note = ? WHERE id = ?'),
    deleteReading: db.prepare('DELETE FROM vehicles_odometer WHERE id = ?'),
    upsertFinance: db.prepare(
      `INSERT INTO vehicles_finance (vehicle_id, type, lender, agreement_number, start_date, term_months, monthly_payment, payment_day, deposit, apr, balloon, annual_mileage,
         excess_pence, start_miles, notes, updated_at)
       VALUES (@vehicle_id, @type, @lender, @agreement_number, @start_date, @term_months, @monthly_payment, @payment_day, @deposit, @apr, @balloon, @annual_mileage,
         @excess_pence, @start_miles, @notes, @updated_at)
       ON CONFLICT(vehicle_id) DO UPDATE SET type = excluded.type, lender = excluded.lender, agreement_number = excluded.agreement_number, start_date = excluded.start_date,
         term_months = excluded.term_months, monthly_payment = excluded.monthly_payment, payment_day = excluded.payment_day, deposit = excluded.deposit, apr = excluded.apr,
         balloon = excluded.balloon, annual_mileage = excluded.annual_mileage, excess_pence = excluded.excess_pence, start_miles = excluded.start_miles, notes = excluded.notes,
         updated_at = excluded.updated_at`,
    ),
    deleteFinance: db.prepare('DELETE FROM vehicles_finance WHERE vehicle_id = ?'),
    insertCandidate: db.prepare(
      `INSERT INTO vehicles_candidates (id, vehicle_id, name, link, price, range_miles, fuel, monthly_finance, miles_per_kwh, mpg, tax_per_year, insurance_per_year, notes, pros, cons, created_at)
       VALUES (@id, @vehicle_id, @name, @link, @price, @range_miles, @fuel, @monthly_finance, @miles_per_kwh, @mpg, @tax_per_year, @insurance_per_year, @notes, @pros, @cons, @created_at)`,
    ),
    updateCandidate: db.prepare(
      `UPDATE vehicles_candidates SET name = @name, link = @link, price = @price, range_miles = @range_miles, fuel = @fuel, monthly_finance = @monthly_finance,
         miles_per_kwh = @miles_per_kwh, mpg = @mpg, tax_per_year = @tax_per_year, insurance_per_year = @insurance_per_year, notes = @notes, pros = @pros, cons = @cons
       WHERE id = @id`,
    ),
    deleteCandidate: db.prepare('DELETE FROM vehicles_candidates WHERE id = ?'),
    moveLastDone: db.prepare("UPDATE vehicles_dates SET last_done_date = @date, last_done_miles = @miles WHERE vehicle_id = @vehicle_id AND kind = 'service' AND last_done_date = @was_date AND last_done_miles = @was_miles"),
    insertCharge: db.prepare(
      'INSERT INTO vehicles_charges (id, vehicle_id, date, kwh, cost, cost_estimated, location, note, created_at) VALUES (@id, @vehicle_id, @date, @kwh, @cost, @cost_estimated, @location, @note, @created_at)',
    ),
    updateCharge: db.prepare('UPDATE vehicles_charges SET date = @date, kwh = @kwh, cost = @cost, cost_estimated = @cost_estimated, location = @location, note = @note WHERE id = @id'),
    deleteCharge: db.prepare('DELETE FROM vehicles_charges WHERE id = ?'),
    insertFuel: db.prepare('INSERT INTO vehicles_fuel (id, vehicle_id, date, cost, litres, note, created_at) VALUES (@id, @vehicle_id, @date, @cost, @litres, @note, @created_at)'),
    updateFuel: db.prepare('UPDATE vehicles_fuel SET date = @date, cost = @cost, litres = @litres, note = @note WHERE id = @id'),
    deleteFuel: db.prepare('DELETE FROM vehicles_fuel WHERE id = ?'),
  };

  /** A deleted log entry goes to "Recently deleted"; true when it was kept there (its files then wait for the purge). */
  function trashEntry<T extends { id: string }>(req: FastifyRequest, kind: 'service' | 'charge' | 'fuel' | 'odometer', v: VehicleRow, row: T, title: string): boolean {
    return platform.trash(req, RECORD[kind], row.id, title, { vehicleId: v.id, nickname: v.nickname, row } satisfies EntrySnapshot<T>);
  }

  /**
   * Tell every client the vehicles changed; `dated` when something on the agenda may have moved; `costs` (unless
   * the change is one Money does not add up) so that an open Money page reads its figures again.
   */
  const changed = (dated = false, costs = true): void => {
    app.bus.publish('vehicles');
    if (dated) app.bus.publish('agenda');
    if (costs && app.moduleEnabled('money')) app.bus.publish('money');
  };

  function checkDrivers(ids: ID[]): ID[] {
    const known = new Set(app.listMembers().map((m) => m.id));
    const unique = [...new Set(ids)];
    for (const id of unique) if (!known.has(id)) throw badRequest('driverIds: that person is not in this household');
    return unique;
  }

  /**
   * The Home Assistant sensor names decide what the car's page reads out of the smart home, so
   * only an admin may set or change them. Sending them back unchanged is fine for any adult.
   */
  function sensorsFor(req: FastifyRequest, wanted: Partial<Record<'battery' | 'charging' | 'range' | 'chargerPower', string>> | undefined, current: Pick<VehicleRow, 'sensor_battery' | 'sensor_charging' | 'sensor_range' | 'sensor_power'>) {
    const next = {
      sensor_battery: wanted?.battery ?? current.sensor_battery,
      sensor_charging: wanted?.charging ?? current.sensor_charging,
      sensor_range: wanted?.range ?? current.sensor_range,
      sensor_power: wanted?.chargerPower ?? current.sensor_power,
    };
    const differs = next.sensor_battery !== current.sensor_battery || next.sensor_charging !== current.sensor_charging || next.sensor_range !== current.sensor_range || next.sensor_power !== current.sensor_power;
    if (differs && req.auth?.role !== 'admin') throw forbidden('Only an admin can choose which Home Assistant sensors a car reads from');
    return next;
  }

  const noFuture = (date: string, what: string): string => {
    if (date > store.today()) throw badRequest(`${what} cannot be in the future`);
    return date;
  };

  /**
   * Add (or correct) an odometer reading. Readings must never go backwards: one that is lower than
   * an earlier reading, or higher than a later one, is refused with a plain explanation.
   * With `quiet`, an inconsistent reading is skipped instead (used when a service is logged).
   */
  function recordReading(vehicleId: string, date: string, reading: number, note: string, quiet = false): OdometerRow | null {
    const all = store.q.odometer.all(vehicleId) as OdometerRow[]; // newest first
    const before = all.find((r) => r.date < date);
    const after = [...all].reverse().find((r) => r.date > date);
    const problem =
      before && reading < before.miles
        ? `That is lower than the ${miles(before.miles)} recorded on ${niceDate(before.date)}. Check the figure, or delete the earlier reading if it was wrong.`
        : after && reading > after.miles
          ? `That is higher than the ${miles(after.miles)} recorded later, on ${niceDate(after.date)}. Check the figure or the date.`
          : null;
    if (problem) {
      if (quiet) return null;
      throw badRequest(problem);
    }
    const sameDay = all.find((r) => r.date === date);
    if (sameDay) {
      w.updateReading.run(reading, note || sameDay.note, sameDay.id);
      return { ...sameDay, miles: reading, note: note || sameDay.note };
    }
    const row: OdometerRow = { id: newId(), vehicle_id: vehicleId, date, miles: reading, note, created_at: nowIso() };
    w.insertReading.run(row);
    return row;
  }

  /**
   * Ask "is this right?" about a reading far above the last one before it. Nothing to ask when the log already holds
   * that figure for that day. `without` leaves out a reading that is about to be replaced.
   */
  function checkReading(vehicleId: string, date: string, reading: number, confirmed: boolean | undefined, { status = 409, without }: { status?: number; without?: string } = {}): void {
    if (confirmed) return;
    const all = (store.q.odometer.all(vehicleId) as OdometerRow[]).filter((r) => r.id !== without); // newest first
    if (all.some((r) => r.date === date && r.miles === reading)) return;
    const before = all.find((r) => r.date < date);
    if (!before) return;
    const days = Math.max(1, Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${before.date}T00:00:00Z`)) / 86_400_000));
    const extra = reading - before.miles;
    if (extra / days <= MOST_MILES_A_DAY) return;
    throw httpError(
      status,
      'check_reading',
      `That would mean ${miles(extra)} since ${niceDate(before.date)} — about ${Math.round(extra / days).toLocaleString('en-GB')} miles a day. Check the number on the odometer: an extra digit is easy to type.`,
    );
  }

  /** Remember (or forget) that the family removed a date DVLA would otherwise put back. */
  function setDismissed(vehicleId: string, kind: string, dismissed: boolean): void {
    if (kind !== 'tax' && kind !== 'mot') return;
    const key = stateKeys.dismissed(vehicleId);
    const kinds = new Set(state.kv.get<string[]>(key) ?? []);
    if (dismissed) kinds.add(kind);
    else kinds.delete(kind);
    if (kinds.size) state.kv.set(key, [...kinds]);
    else state.kv.remove(key);
  }
  const forgetDvla = (vehicleId: string): void => {
    state.kv.remove(stateKeys.dismissed(vehicleId));
    state.kv.remove(stateKeys.dvlaAttempt(vehicleId));
    state.kv.remove(stateKeys.dvlaAsked(vehicleId));
  };

  const keyDateView = (vehicleId: string, dateId: string): VehicleKeyDate => {
    const row = store.q.date.get(dateId, vehicleId) as DateRow | undefined;
    if (!row) throw notFound('No such date');
    return store.toKeyDate(row, store.readingsOf(vehicleId), store.today());
  };

  /* ─────────────────────────── Electricity for charging ─────────────────────────── */

  app.get('/api/vehicles/charging/setup', ADULT, async (req): Promise<ChargingSetup> => {
    void jobs.refreshAgile();
    void jobs.refreshFuelPrices();
    return store.setupView(isAdmin(req));
  });

  app.put('/api/vehicles/charging/setup', ADULT, async (req): Promise<ChargingSetup> => {
    const patch = parse(setupBody, req.body);
    const before = store.storedSetup();
    const next = { ...before, ...patch };
    // Typing a price of your own (without saying otherwise) means "use this one", as it always has.
    if (patch.rateSource === undefined && patch.standardRate !== undefined) next.rateSource = patch.standardRate === null ? 'household' : 'own';
    if (next.mode === 'agile' && !isAgileRegion(next.agileRegion)) throw badRequest('agileRegion: pick your region so Homewick can fetch the right prices');
    if (next.mode === 'overnight' && next.offPeakStart === next.offPeakEnd) throw badRequest('offPeakEnd: the cheaper window needs a start and an end that differ');
    if (next.mode === 'overnight' && next.peakRate !== null && next.peakStart === next.peakEnd) throw badRequest('peakEnd: the peak needs a start and an end that differ');
    // Remember when the family's own fuel figures were last changed, to show how fresh they are.
    const now = state.now().toISOString();
    if (patch.petrolPence !== undefined && patch.petrolPence !== before.petrolPence) next.petrolUpdatedAt = now;
    if (patch.dieselPence !== undefined && patch.dieselPence !== before.dieselPence) next.dieselUpdatedAt = now;
    store.saveSetup(next);
    const changes = (
      [
        ['How you pay', before.mode, next.mode],
        ['Price used', before.rateSource ?? 'household', next.rateSource ?? 'household'],
        ['Petrol, pence a litre', String(before.petrolPence), String(next.petrolPence)],
        ['Diesel, pence a litre', String(before.dieselPence), String(next.dieselPence)],
        ['Home charger, kW', String(before.homeChargerKw), String(next.homeChargerKw)],
        ['Charging losses, %', String(before.chargingLossPercent), String(next.chargingLossPercent)],
      ] as const
    )
      .filter(([, a, b]) => a !== b)
      .map(([field, from, to]) => ({ field, from, to }));
    if (changes.length) platform.record(req, 'updated', 'vehicles.setup', null, 'Changed the electricity and fuel set-up for the cars', { changes, url: '/vehicles/charging' });
    changed();
    // Fetch prices in the background; everyone is told when they arrive.
    void jobs.refreshAgile();
    void jobs.refreshFuelPrices();
    return store.setupView(isAdmin(req));
  });

  app.post('/api/vehicles/charging/refresh', ADULT, async (req): Promise<ChargingSetup> => {
    await jobs.refreshAgile(true);
    return store.setupView(isAdmin(req));
  });

  /* ───────────────────────────── Forecourt fuel prices ───────────────────────────── */

  app.put('/api/vehicles/charging/fuel-feed', ADMIN, async (req): Promise<ChargingSetup> => {
    const input = parse(fuelFeedBody, req.body);
    const before = store.fuelFeedConfig();
    const urls = input.urls === undefined ? before.urls : [...new Set(input.urls.filter(Boolean))];
    if (input.enabled && urls.length === 0) throw badRequest(`urls: add at least one price feed (for example ${SUGGESTED_FEEDS[0]})`);
    store.saveFuelFeedConfig({ enabled: input.enabled, urls, radiusMiles: input.radiusMiles ?? before.radiusMiles });
    // A different list of feeds starts again: no backing off from the old one's failures.
    if (urls.join('\n') !== before.urls.join('\n')) store.saveFuelCache({ ...store.fuelCache(), failures: 0, problem: null });
    if (!input.enabled) {
      try {
        app.services.health?.report('fuel-prices', { label: 'Forecourt fuel prices', status: 'off', message: 'Switched off. Your own petrol and diesel prices are used.', verified: false });
      } catch (err) {
        app.log.error({ err }, 'vehicles: could not report fuel price health');
      }
    }
    if (before.enabled !== input.enabled) platform.record(req, 'updated', 'vehicles.setup', null, input.enabled ? 'Switched on forecourt fuel prices' : 'Switched off forecourt fuel prices', { url: '/vehicles/charging' });
    changed();
    void jobs.refreshFuelPrices(input.enabled && urls.join('\n') !== before.urls.join('\n'));
    return store.setupView(true);
  });

  app.post('/api/vehicles/charging/fuel-feed/refresh', ADMIN, async (): Promise<ChargingSetup> => {
    await jobs.refreshFuelPrices(true);
    return store.setupView(true);
  });

  app.get('/api/vehicles/charging/prices', ADULT, async (): Promise<ChargePriceSlot[]> => {
    void jobs.refreshAgile();
    return store.prices();
  });

  /* ─────────────────────────────────── DVLA ─────────────────────────────────── */

  const dvlaKey = (): string => app.settings.get().integrations.dvlaApiKey ?? '';
  const dvlaStatus = (): DvlaStatus => ({ configured: Boolean(dvlaKey()) });

  app.get('/api/vehicles/dvla/status', ADULT, async (): Promise<DvlaStatus> => dvlaStatus());

  const dvlaHealth = (status: 'unknown' | 'off', message: string) => {
    try {
      app.services.health?.report('dvla', { label: 'DVLA vehicle look-up', status, message, verified: false });
    } catch (err) {
      app.log.error({ err }, 'vehicles: could not report DVLA health');
    }
  };

  app.put('/api/vehicles/dvla/key', ADMIN, async (req): Promise<DvlaStatus> => {
    const { apiKey } = parse(keyBody, req.body);
    app.settings.patch({ integrations: { dvlaApiKey: apiKey } });
    dvlaHealth('unknown', 'A key has been saved. It is checked the first time a vehicle is looked up.');
    platform.record(req, 'updated', 'vehicles.dvla', null, 'Set up the DVLA look-up', { url: '/vehicles' });
    app.bus.publish('settings');
    changed();
    return dvlaStatus();
  });

  app.delete('/api/vehicles/dvla/key', ADMIN, async (req): Promise<DvlaStatus> => {
    app.settings.patch({ integrations: { dvlaApiKey: '' } });
    dvlaHealth('off', 'No DVLA key. Tax and MOT dates are typed in by hand.');
    platform.record(req, 'updated', 'vehicles.dvla', null, 'Removed the DVLA key', { url: '/vehicles' });
    app.bus.publish('settings');
    changed();
    return dvlaStatus();
  });

  app.post('/api/vehicles/dvla/lookup', ADULT, async (req): Promise<DvlaLookup> => {
    const { registration } = parse(lookupBody, req.body);
    return jobs.dvla.lookup(registration);
  });

  app.post('/api/vehicles/:id/dvla/refresh', ADULT, async (req): Promise<VehicleDetail> => {
    const { id } = params(req);
    store.row(id);
    // At most once a day per vehicle by hand, unless an admin asks (DVLA is a shared, rate-limited service).
    const asked = state.kv.get<string>(stateKeys.dvlaAsked(id));
    const next = asked ? Date.parse(asked) + DVLA_MANUAL_EVERY_MS : 0;
    if (!isAdmin(req) && next > state.now().getTime()) {
      const when = new Date(next).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: store.tz() });
      throw httpError(429, 'dvla_recently_checked', `This car was checked with DVLA in the last day. It can be checked again from ${when} — or an admin can check it now.`);
    }
    // Asking by hand also brings back a tax or MOT date that was deleted earlier; an admin asking gets a fresh answer.
    const found = await jobs.refreshDvla(id, { manual: true, fresh: isAdmin(req), actor: req });
    if (!found.ok) throw httpError(422, `dvla_${found.reason.replace(/-/g, '_')}`, found.message);
    return found.cleared ? { ...store.detail(id), dvlaCleared: found.cleared } : store.detail(id);
  });

  /* ───────────────────────────────── Vehicles ───────────────────────────────── */

  // Grown-ups only, the lists included: children and wall displays are refused (403), and the web app never asks for them.
  app.get('/api/vehicles', ADULT, async (req): Promise<VehicleSummary[]> => {
    const flag = (req.query as { includeArchived?: unknown }).includeArchived;
    void jobs.refreshAgile();
    return store.summaries(flag === '1' || flag === 'true');
  });

  app.get('/api/vehicles/summary', ADULT, async (): Promise<VehicleSummary[]> => {
    void jobs.refreshAgile();
    return store.summaries(false);
  });

  app.post('/api/vehicles', ADULT, async (req): Promise<VehicleDetail> => {
    const input = parse(vehicleCreate, req.body);
    const fuel = input.fuel ?? 'electric';
    const plugIn = isPlugIn(fuel);
    const today = store.today();
    const setup = store.storedSetup();
    const row = {
      id: newId(),
      nickname: input.nickname,
      registration: normaliseRegistration(input.registration ?? ''),
      make: input.make ?? '',
      model: input.model ?? '',
      year: input.year ?? null,
      colour: input.colour ?? '',
      fuel,
      driver_ids: JSON.stringify(checkDrivers(input.driverIds ?? [])),
      battery_kwh: plugIn ? (input.batteryKwh ?? null) : null,
      miles_per_kwh: plugIn ? (input.milesPerKwh ?? DEFAULT_MILES_PER_KWH) : null,
      // The household's home charger is the starting figure (7.4 kW unless changed).
      charger_kw: plugIn ? (input.chargerKw ?? setup.homeChargerKw) : null,
      mpg: fuel === 'electric' ? null : (input.mpg ?? null),
      target_percent: input.targetPercent ?? 80,
      ready_by: input.readyBy ?? '07:00',
      ...sensorsFor(req, input.sensors, { sensor_battery: '', sensor_charging: '', sensor_range: '', sensor_power: '' }),
      current_value: input.currentValue ?? null,
      valued_on: input.currentValue === null || input.currentValue === undefined ? null : (input.valuedOn ?? today),
      notes: input.notes ?? '',
      archived: input.archived ? 1 : 0,
      created_at: nowIso(),
      vehicle_type: input.vehicleType ?? null,
      jurisdiction: input.jurisdiction ?? null,
      first_registered: notFutureRegistration(input.firstRegistered ?? null, today),
      annual_miles: input.annualMiles ?? null,
      charging_loss_pct: plugIn ? (input.chargingLossPercent ?? null) : null,
    };
    db.transaction(() => {
      w.insertVehicle.run(row);
      for (const [kind, due] of [
        ['mot', input.motDue],
        ['tax', input.taxDue],
      ] as const) {
        if (!due) continue;
        w.insertDate.run(newDateRow(row.id, { kind, dueDate: due }));
      }
      // No MOT date given: work out the first one from the first registration, where the rules allow.
      jobs.syncCalculatedMot(row.id);
    })();
    platform.record(req, 'created', RECORD.vehicle, row.id, `Added ${row.nickname}`);
    changed(true);
    return store.detail(row.id);
  });

  app.get('/api/vehicles/:id', ADULT, async (req): Promise<VehicleDetail> => {
    void jobs.refreshAgile();
    return store.detail(params(req).id);
  });

  app.patch('/api/vehicles/:id', ADULT, async (req): Promise<VehicleDetail> => {
    const current = store.row(params(req).id);
    const patch = parse(vehiclePatch, req.body);
    const fuel = patch.fuel ?? current.fuel;
    const plugIn = isPlugIn(fuel);
    const registration = patch.registration === undefined ? current.registration : normaliseRegistration(patch.registration);
    const valueChanged = patch.currentValue !== undefined && patch.currentValue !== current.current_value;
    const currentValue = orNull(patch.currentValue, current.current_value);
    const next: VehicleRow = {
      ...current,
      nickname: patch.nickname ?? current.nickname,
      registration,
      make: patch.make ?? current.make,
      model: patch.model ?? current.model,
      year: orNull(patch.year, current.year),
      colour: patch.colour ?? current.colour,
      fuel,
      driver_ids: patch.driverIds === undefined ? current.driver_ids : JSON.stringify(checkDrivers(patch.driverIds)),
      battery_kwh: orNull(patch.batteryKwh, current.battery_kwh),
      // A car that has just become one that plugs in gets the usual starting figures.
      miles_per_kwh: orNull(patch.milesPerKwh, current.miles_per_kwh) ?? (plugIn ? DEFAULT_MILES_PER_KWH : null),
      charger_kw: orNull(patch.chargerKw, current.charger_kw) ?? (plugIn ? store.storedSetup().homeChargerKw : null),
      mpg: orNull(patch.mpg, current.mpg),
      target_percent: patch.targetPercent ?? current.target_percent,
      ready_by: patch.readyBy ?? current.ready_by,
      ...sensorsFor(req, patch.sensors, current),
      current_value: currentValue,
      valued_on: currentValue === null ? null : patch.valuedOn !== undefined ? (patch.valuedOn ?? store.today()) : valueChanged ? store.today() : current.valued_on,
      notes: patch.notes ?? current.notes,
      archived: patch.archived === undefined ? current.archived : patch.archived ? 1 : 0,
      // What DVLA said was about the old registration.
      dvla: registration === current.registration ? current.dvla : null,
      vehicle_type: patch.vehicleType === undefined ? current.vehicle_type : patch.vehicleType,
      jurisdiction: patch.jurisdiction === undefined ? current.jurisdiction : patch.jurisdiction,
      first_registered: patch.firstRegistered === undefined ? current.first_registered : notFutureRegistration(patch.firstRegistered, store.today()),
      annual_miles: orNull(patch.annualMiles, current.annual_miles),
      charging_loss_pct: plugIn ? orNull(patch.chargingLossPercent, current.charging_loss_pct) : null,
    };
    db.transaction(() => {
      // A new registration may be a private plate on the same car: everything stays until DVLA says otherwise.
      if (registration !== current.registration) jobs.rememberLookedUp(current);
      w.updateVehicle.run(next);
      if (registration !== current.registration) forgetDvla(next.id); // a different registration is a different car to DVLA
      jobs.syncCalculatedMot(next.id);
    })();
    const changes = vehicleChanges(current, next);
    if (changes.length) {
      const summary =
        next.archived !== current.archived ? (next.archived ? `Moved ${next.nickname} to cars no longer ours` : `${next.nickname} is back with the current cars`) : `Changed ${next.nickname}’s details`;
      platform.record(req, next.archived !== current.archived ? (next.archived ? 'archived' : 'unarchived') : 'updated', RECORD.vehicle, next.id, summary, { changes });
    }
    changed(true);
    return store.detail(next.id);
  });

  app.delete('/api/vehicles/:id', ADULT, async (req): Promise<{ ok: true }> => {
    const v = store.row(params(req).id);
    const snapshot = platform.vehicleSnapshot(v.id);
    const serviceIds = snapshot.services.map((s) => s.id);
    const dateIds = snapshot.dates.map((d) => d.id);
    w.deleteVehicle.run(v.id); // everything hanging off it goes too (ON DELETE CASCADE)
    forgetDvla(v.id);
    for (const id of dateIds) state.kv.remove(stateKeys.reminded(id));
    // Kept in "Recently deleted": its files stay until it is finally removed. Without that, they go now.
    const kept = platform.trash(req, RECORD.vehicle, v.id, v.nickname, snapshot);
    if (!kept) {
      try {
        app.services.attachments?.removeFor(RECORD.vehicle, v.id);
        for (const id of serviceIds) app.services.attachments?.removeFor(RECORD.service, id);
      } catch (err) {
        app.log.error({ err }, 'vehicles: could not remove attached files');
      }
    }
    platform.record(req, 'deleted', RECORD.vehicle, v.id, `Deleted ${v.nickname}`, { url: null });
    changed(true);
    return { ok: true };
  });

  app.put('/api/vehicles/:id/battery', ADULT, async (req): Promise<VehicleDetail> => {
    const v = store.row(params(req).id);
    const input = parse(batteryBody, req.body);
    if (!isPlugIn(v.fuel)) throw badRequest('This car does not plug in');
    if (input.percent === null) w.setBattery.run(null, null, null, v.id);
    else w.setBattery.run(Math.round(input.percent), input.charging ?? 'unknown', state.now().toISOString(), v.id);
    changed(false, false);
    return store.detail(v.id);
  });

  app.get('/api/vehicles/:id/plan', ADULT, async (req): Promise<ChargePlan> => {
    const v = store.row(params(req).id);
    const query = req.query as { current?: string; target?: string; readyBy?: string };
    const num = (raw: string | undefined, name: string, min: number): number | undefined => {
      if (raw === undefined || raw === '') return undefined;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < min || n > 100) throw badRequest(`${name}: expected a percentage between ${min} and 100`);
      return n;
    };
    if (query.readyBy !== undefined && !isClockTime(query.readyBy)) throw badRequest('readyBy: expected a time like 07:00');
    const tariff = store.tariff();
    const battery = store.batteryOf(v, null);
    return store.planFor(v, battery, tariff, { current: num(query.current, 'current', 0), target: num(query.target, 'target', 1), readyBy: query.readyBy });
  });

  /* ───────────────────────────────── Key dates ───────────────────────────────── */

  function newDateRow(vehicleId: string, input: z.infer<typeof dateCreate>): DateRow {
    const meta = KIND_META[input.kind];
    if (input.kind === 'custom' && !input.title) throw badRequest('title: say what the date is for');
    return {
      id: newId(),
      vehicle_id: vehicleId,
      kind: input.kind,
      title: input.title ?? '',
      due_date: input.dueDate ?? null,
      repeat_months: input.repeatMonths === undefined ? meta.repeatMonths : input.repeatMonths,
      provider: input.provider ?? '',
      policy_number: input.policyNumber ?? '',
      cost: input.cost === undefined || input.cost === null ? null : round2(input.cost),
      cost_period: input.costPeriod ?? 'year',
      interval_miles: input.intervalMiles ?? null,
      last_done_date: input.lastDoneDate ?? null,
      last_done_miles: input.lastDoneMiles ?? null,
      remind_days_before: JSON.stringify(input.remindDaysBefore ?? meta.reminders),
      notes: input.notes ?? '',
      source: 'manual',
      created_at: nowIso(),
    };
  }

  app.post('/api/vehicles/:id/dates', ADULT, async (req): Promise<VehicleKeyDate> => {
    const v = store.row(params(req).id);
    const row = newDateRow(v.id, parse(dateCreate, req.body));
    w.insertDate.run(row);
    setDismissed(v.id, row.kind, false);
    changed(true);
    return keyDateView(v.id, row.id);
  });

  app.patch('/api/vehicles/:id/dates/:dateId', ADULT, async (req): Promise<VehicleKeyDate> => {
    const { id, dateId } = params(req);
    const current = store.q.date.get(dateId, id) as DateRow | undefined;
    if (!current) throw notFound('No such date');
    const patch = parse(datePatch, req.body);
    const kind = patch.kind ?? current.kind;
    const title = patch.title ?? current.title;
    if (kind === 'custom' && !title) throw badRequest('title: say what the date is for');
    const next: DateRow = {
      ...current,
      kind,
      title,
      due_date: orNull(patch.dueDate, current.due_date),
      repeat_months: orNull(patch.repeatMonths, current.repeat_months),
      provider: patch.provider ?? current.provider,
      policy_number: patch.policyNumber ?? current.policy_number,
      cost: patch.cost === undefined ? current.cost : patch.cost === null ? null : round2(patch.cost),
      cost_period: patch.costPeriod ?? current.cost_period,
      interval_miles: orNull(patch.intervalMiles, current.interval_miles),
      last_done_date: orNull(patch.lastDoneDate, current.last_done_date),
      last_done_miles: orNull(patch.lastDoneMiles, current.last_done_miles),
      remind_days_before: patch.remindDaysBefore === undefined ? current.remind_days_before : JSON.stringify(patch.remindDaysBefore),
      notes: patch.notes ?? current.notes,
      // A date someone has changed by hand is theirs, not DVLA's.
      source: patch.dueDate !== undefined && patch.dueDate !== current.due_date ? 'manual' : current.source,
    };
    w.updateDate.run(next);
    changed(true);
    return keyDateView(id, dateId);
  });

  app.delete('/api/vehicles/:id/dates/:dateId', ADULT, async (req): Promise<{ ok: true }> => {
    const { id, dateId } = params(req);
    const row = store.q.date.get(dateId, id) as DateRow | undefined;
    if (!row) throw notFound('No such date');
    w.deleteDate.run(dateId);
    state.kv.remove(stateKeys.reminded(dateId));
    // DVLA knows about tax and the MOT: without this the weekly check would quietly put the date back.
    if (!(store.q.dates.all(id) as DateRow[]).some((d) => d.kind === row.kind)) setDismissed(id, row.kind, true);
    const v = store.row(id);
    platform.record(req, 'deleted', 'vehicles.date', dateId, `Removed a ${store.toKeyDate(row, [], store.today()).title} date from ${v.nickname}`, { url: `/vehicles/${id}` });
    changed(true);
    return { ok: true };
  });

  /** "Done": note what it cost, log a service or MOT in the history, and move on to the next date. */
  function markDateDone(req: FastifyRequest, id: string, dateId: string, input: z.infer<typeof dateDone>): VehicleKeyDate {
    const current = store.q.date.get(dateId, id) as DateRow | undefined;
    if (!current) throw notFound('No such date');
    // Two people with the same screen open must not roll the date on twice.
    if (input.dueDate !== undefined && input.dueDate !== current.due_date) {
      throw httpError(409, 'already_done', 'This has changed since you opened it — someone may already have marked it as done. Have another look before trying again.');
    }
    const doneOn = noFuture(input.doneOn ?? store.today(), 'The date it was done');
    let next: string | null;
    if (input.nextDate) {
      if (input.nextDate <= doneOn) throw badRequest('nextDate: the next date must be after the day it was done');
      next = input.nextDate;
    } else if (current.repeat_months === null) {
      throw badRequest('This one does not repeat — give the next date, or delete it if it is finished with');
    } else if (current.kind === 'service' || !current.due_date) {
      // Service intervals run from the day the work was done.
      next = addMonths(doneOn, current.repeat_months);
    } else {
      // Renewals keep their anniversary, however early or late they were sorted out.
      next = current.due_date;
      const anchor = dayOfMonth(current.due_date);
      while (next <= doneOn) next = addMonths(next, current.repeat_months, anchor);
      if (next === current.due_date) next = addMonths(next, current.repeat_months, anchor);
    }
    const logged = current.kind === 'service' || current.kind === 'mot';
    const given = input.miles ?? null;
    // 422 here, not 409: a 409 from "done" means someone else has already marked it.
    if (given !== null) checkReading(id, doneOn, given, input.confirmed, { status: 422 });
    // A service that also falls due by miles needs to know where it was done. Without a figure, the log says roughly.
    let doneMiles = given;
    if (doneMiles === null && current.kind === 'service' && current.interval_miles !== null) {
      doneMiles = store.likelyMiles(id, doneOn);
      if (doneMiles === null) throw badRequest('miles: add what the odometer said, so Homewick knows when the next service is due by miles');
    }
    let notLogged = false;
    db.transaction(() => {
      w.updateDate.run({
        ...current,
        due_date: next,
        cost: input.cost === undefined ? current.cost : input.cost === null ? null : round2(input.cost),
        last_done_date: doneOn,
        last_done_miles: doneMiles ?? (current.kind === 'service' ? null : current.last_done_miles),
        provider: input.provider !== undefined && input.provider.trim() ? input.provider.trim() : current.provider,
        source: 'manual',
      });
      if (logged) {
        w.insertService.run({
          id: newId(),
          vehicle_id: id,
          date: doneOn,
          miles: given,
          garage: input.garage ?? current.provider,
          work: input.work || (current.kind === 'mot' ? 'MOT' : 'Service'),
          cost: input.cost === undefined || input.cost === null ? null : round2(input.cost),
          created_at: nowIso(),
        });
      }
      // Only a figure the family gave goes into the log.
      if (given !== null) notLogged = !recordReading(id, doneOn, given, current.kind === 'mot' ? 'MOT' : current.kind === 'service' ? 'Service' : '', true);
    })();
    const view = keyDateView(id, dateId);
    const nickname = store.row(id).nickname;
    platform.record(req, 'completed', 'vehicles.date', dateId, `Marked ${view.title} as done for ${nickname}`, { url: `/vehicles/${id}` });
    // The same bill kept in Renewals (the car insurance, the MOT) moves on to the same date, so it stops nagging.
    if (SUBJECT[current.kind] && current.due_date && next) {
      const cost = input.cost === undefined ? current.cost : input.cost;
      const vehicles = store.q.vehicles.all() as VehicleRow[];
      const otherDates = vehicles
        .filter((v) => !v.archived)
        .flatMap((v) => store.q.dates.all(v.id) as DateRow[])
        .flatMap((d) => (d.id !== current.id && SUBJECT[d.kind] === SUBJECT[current.kind] && d.due_date ? [d.due_date] : []));
      app.services.renewals?.followRenewal?.({ subject: SUBJECT[current.kind], from: current.due_date, to: next, price: cost !== null && current.cost_period !== 'month' ? round2(cost) : null, hint: nickname, otherDates, cars: vehicles.map((v) => v.nickname) });
    }
    changed(true);
    return notLogged ? { ...view, readingNotLogged: true } : view;
  }

  app.post('/api/vehicles/:id/dates/:dateId/done', ADULT, async (req): Promise<VehicleKeyDate> => {
    const { id, dateId } = params(req);
    return markDateDone(req, id, dateId, parse(dateDone, req.body ?? {}));
  });

  /**
   * A button on a reminder for a key date: "Done" for a plain renewal date that is close (the MOT, tax, insurance, a warranty
   * that repeats). Never for a service, which counts from the day the work was done and, with no mileage given, would switch
   * the mileage reminder off, nor for anything that also falls due by miles, where a tap would leave it still due.
   */
  const dateOwner = db.prepare('SELECT vehicle_id FROM vehicles_dates WHERE id = ?');
  const NEAR_DAYS = 30;
  const tapDone = (d: DateRow | undefined, date: string): d is DateRow & { due_date: string } =>
    !!d && d.kind !== 'service' && d.due_date === date && d.repeat_months !== null && d.interval_miles === null && date <= addDays(store.today(), NEAR_DAYS);
  const dateRowOf = (item: { id: string }): { row: DateRow | undefined; vehicleId: string | undefined } => {
    const dateId = item.id.startsWith('date:') ? item.id.slice(5) : '';
    const vehicleId = (dateOwner.get(dateId) as { vehicle_id: string } | undefined)?.vehicle_id;
    return { row: vehicleId ? (store.q.date.get(dateId, vehicleId) as DateRow | undefined) : undefined, vehicleId };
  };
  app.registry.agendaActions('vehicles', {
    route: () => '/api/vehicles/x/dates/x/done',
    actions(item, memberId) {
      const role = app.listMembers().find((m) => m.id === memberId)?.role;
      if (role !== 'admin' && role !== 'adult') return [];
      return tapDone(dateRowOf(item).row, item.date) ? ['done'] : [];
    },
    act(req, item, action) {
      if (action !== 'done') throw badRequest('That cannot be done from here');
      if (req.auth?.role !== 'admin' && req.auth?.role !== 'adult') throw forbidden('Only a grown-up can do that');
      const { row, vehicleId } = dateRowOf(item);
      if (!vehicleId || !tapDone(row, item.date)) throw notFound('That is no longer waiting');
      // The date the reminder was about, so a second tap or one for an old date is turned away rather than rolling the next one.
      return markDateDone(req, vehicleId, row.id, { dueDate: item.date });
    },
  });

  /**
   * Notices for mileage-driven dates are about one round of the work: they end when it is done, its date is changed, or it
   * is removed. The round is told apart by the date and when it was last done, as the reminder job does.
   */
  handleSubject(app, 'vehicle-date', {
    topics: ['vehicles'],
    state(about, memberId) {
      const role = app.listMembers().find((m) => m.id === memberId)?.role;
      if (role !== 'admin' && role !== 'adult') return { open: false, how: 'gone' };
      const owner = dateOwner.get(about.id) as { vehicle_id: string } | undefined;
      const row = owner ? (store.q.date.get(about.id, owner.vehicle_id) as DateRow | undefined) : undefined;
      if (!owner || !row || (store.q.vehicles.all() as { id: string; archived: number }[]).some((v) => v.id === owner.vehicle_id && v.archived === 1)) return { open: false, how: 'gone' };
      if (roundOf(row) !== about.date) return { open: false, how: (row.last_done_date ?? '-') !== (about.date ?? '').split('|')[1] ? 'done' : 'gone' };
      return { open: true };
    },
  });


  // A renewal of the same bill marked in Renewals moves the car's date on too (the other way round from above).
  app.services.vehicles = {
    followRenewal(e) {
      const kinds = Object.keys(SUBJECT).filter((k) => SUBJECT[k] === e.subject);
      if (!kinds.length) return false;
      const rows: (DateRow & { nickname: string })[] = [];
      for (const v of store.q.vehicles.all() as VehicleRow[]) {
        if (v.archived) continue;
        for (const d of store.q.dates.all(v.id) as DateRow[]) if (kinds.includes(d.kind) && d.repeat_months !== null) rows.push({ ...d, nickname: v.nickname });
      }
      const found = pickSameBill(rows, e, (d) => d.due_date, (d) => d.nickname, (store.q.vehicles.all() as VehicleRow[]).map((v) => v.nickname));
      if (!found) return false;
      const { nickname: _name, ...row } = found;
      w.updateDate.run({ ...row, due_date: e.to, cost: e.price !== null && row.cost_period !== 'month' ? round2(e.price) : row.cost, last_done_date: store.today() < e.to ? store.today() : row.last_done_date, source: 'manual' });
      changed(true);
      return true;
    },
  };

  /* ─────────────────────────────── Service history ────────────────────────────── */

  app.post('/api/vehicles/:id/services', ADULT, async (req): Promise<VehicleServiceEntry> => {
    const v = store.row(params(req).id);
    const input = parse(serviceCreate, req.body);
    const row: ServiceRow = {
      id: newId(),
      vehicle_id: v.id,
      date: noFuture(input.date, 'A service'),
      miles: input.miles ?? null,
      garage: input.garage ?? '',
      work: input.work ?? '',
      cost: input.cost === undefined || input.cost === null ? null : round2(input.cost),
      created_at: nowIso(),
    };
    if (row.miles !== null) checkReading(v.id, row.date, row.miles, input.confirmed);
    let notLogged = false;
    db.transaction(() => {
      w.insertService.run(row);
      if (row.miles !== null) notLogged = !recordReading(v.id, row.date, row.miles, 'Service', true);
    })();
    changed(true);
    return { ...store.toService(row), ...(notLogged ? { readingNotLogged: true } : {}) };
  });

  app.patch('/api/vehicles/:id/services/:serviceId', ADULT, async (req): Promise<VehicleServiceEntry> => {
    const { id, serviceId } = params(req);
    const current = store.q.service.get(serviceId, id) as ServiceRow | undefined;
    if (!current) throw notFound('No such service');
    const patch = parse(servicePatch, req.body);
    const next: ServiceRow = {
      ...current,
      date: patch.date === undefined ? current.date : noFuture(patch.date, 'A service'),
      miles: orNull(patch.miles, current.miles),
      garage: patch.garage ?? current.garage,
      work: patch.work ?? current.work,
      cost: patch.cost === undefined ? current.cost : patch.cost === null ? null : round2(patch.cost),
    };
    // A new figure or day is carried over to the mileage log, and to the service date that was counted from it.
    const moved = next.miles !== current.miles || next.date !== current.date;
    const readings = store.q.odometer.all(id) as OdometerRow[];
    const shared = (store.q.services.all(id) as ServiceRow[]).some((s) => s.id !== serviceId && s.date === current.date && s.miles === current.miles);
    // The reading this entry put in the log, if it is still as it left it and no other entry relies on it.
    const own = moved && !shared ? readings.find((r) => r.date === current.date && r.miles === current.miles && (r.note === 'Service' || r.note === 'MOT')) : undefined;
    if (moved && next.miles !== null) checkReading(id, next.date, next.miles, patch.confirmed, { without: own?.id });
    let notLogged = false;
    db.transaction(() => {
      w.updateService.run(next);
      if (!moved) return;
      if (own) w.deleteReading.run(own.id);
      if (next.miles === null) return;
      // A reading already there for that day is left as it is: the family may have typed it.
      const there = (store.q.odometer.all(id) as OdometerRow[]).find((r) => r.date === next.date);
      notLogged = there ? there.miles !== next.miles : !recordReading(id, next.date, next.miles, own?.note ?? (next.work === 'MOT' ? 'MOT' : 'Service'), true);
      if (current.miles !== null && !shared) w.moveLastDone.run({ vehicle_id: id, date: next.date, miles: next.miles, was_date: current.date, was_miles: current.miles });
    })();
    changed(moved);
    return { ...store.toService(next), ...(notLogged ? { readingNotLogged: true } : {}) };
  });

  app.delete('/api/vehicles/:id/services/:serviceId', ADULT, async (req): Promise<{ ok: true }> => {
    const { id, serviceId } = params(req);
    const row = store.q.service.get(serviceId, id) as ServiceRow | undefined;
    if (!row) throw notFound('No such service');
    const v = store.row(id);
    w.deleteService.run(serviceId);
    // Kept in "Recently deleted": the receipts stay until it is finally removed.
    if (!trashEntry(req, 'service', v, row, `${v.nickname}: ${row.work || 'service'} on ${niceDate(row.date)}`)) {
      try {
        app.services.attachments?.removeFor(RECORD.service, serviceId);
      } catch (err) {
        app.log.error({ err }, 'vehicles: could not remove attached files');
      }
    }
    platform.record(req, 'deleted', RECORD.service, serviceId, `Deleted a service history entry for ${v.nickname}`, { url: `/vehicles/${id}` });
    changed();
    return { ok: true };
  });

  /* ─────────────────────────────────── Mileage ────────────────────────────────── */

  app.post('/api/vehicles/:id/odometer', ADULT, async (req): Promise<OdometerReading> => {
    const v = store.row(params(req).id);
    const input = parse(odometerCreate, req.body);
    const date = noFuture(input.date ?? store.today(), 'A reading');
    // Lower readings are refused; a reading far above the last one is questioned the same way.
    checkReading(v.id, date, input.miles, input.confirmed);
    const row = recordReading(v.id, date, input.miles, input.note ?? '')!;
    changed(true);
    return store.toReading(row);
  });

  app.delete('/api/vehicles/:id/odometer/:readingId', ADULT, async (req): Promise<{ ok: true }> => {
    const { id, readingId } = params(req);
    const row = store.q.reading.get(readingId, id) as OdometerRow | undefined;
    if (!row) throw notFound('No such reading');
    const v = store.row(id);
    w.deleteReading.run(readingId);
    trashEntry(req, 'odometer', v, row, `${v.nickname}: ${miles(row.miles)} on ${niceDate(row.date)}`);
    platform.record(req, 'deleted', RECORD.odometer, readingId, `Deleted a mileage reading for ${v.nickname}`, { url: `/vehicles/${id}` });
    changed(true);
    return { ok: true };
  });

  /* ─────────────────────────────────── Finance ────────────────────────────────── */

  app.put('/api/vehicles/:id/finance', ADULT, async (req): Promise<VehicleDetail> => {
    const v = store.row(params(req).id);
    const input = parse(financeBody, req.body);
    w.upsertFinance.run({
      vehicle_id: v.id,
      type: input.type,
      lender: input.lender ?? '',
      agreement_number: input.agreementNumber ?? '',
      start_date: input.startDate,
      term_months: input.termMonths,
      monthly_payment: round2(input.monthlyPayment),
      payment_day: input.paymentDay ?? dayOfMonth(input.startDate),
      deposit: input.deposit ?? null,
      apr: input.apr ?? null,
      balloon: input.balloon ?? null,
      annual_mileage: input.annualMileage ?? null,
      excess_pence: input.excessPencePerMile ?? null,
      start_miles: input.startMiles ?? null,
      notes: input.notes ?? '',
      updated_at: nowIso(),
    });
    platform.record(req, 'updated', 'vehicles.finance', v.id, `Updated the finance for ${v.nickname}`, { url: `/vehicles/${v.id}` });
    changed(true);
    return store.detail(v.id);
  });

  app.delete('/api/vehicles/:id/finance', ADULT, async (req): Promise<VehicleDetail> => {
    const v = store.row(params(req).id);
    if (store.financeRow(v.id)) platform.record(req, 'deleted', 'vehicles.finance', v.id, `Removed the finance for ${v.nickname}`, { url: `/vehicles/${v.id}` });
    w.deleteFinance.run(v.id);
    changed(true);
    return store.detail(v.id);
  });

  /* ───────────────────────────── Replacement planning ─────────────────────────── */

  app.put('/api/vehicles/:id/replacement', ADULT, async (req): Promise<VehicleDetail> => {
    const v = store.row(params(req).id);
    const input = parse(replacementBody, req.body);
    w.setReplacement.run(orNull(input.replaceOn, v.replace_on), orNull(input.budget, v.replace_budget), orNull(input.savedSoFar, v.replace_saved), input.notes ?? v.replace_notes, v.id);
    changed(false, false);
    return store.detail(v.id);
  });

  app.post('/api/vehicles/:id/candidates', ADULT, async (req): Promise<VehicleCandidate> => {
    const v = store.row(params(req).id);
    const input = parse(candidateCreate, req.body);
    const row: CandidateRow = {
      id: newId(),
      vehicle_id: v.id,
      name: input.name,
      link: input.link ?? '',
      price: input.price ?? null,
      range_miles: input.rangeMiles ?? null,
      fuel: input.fuel ?? 'electric',
      monthly_finance: input.monthlyFinance ?? null,
      miles_per_kwh: input.milesPerKwh ?? null,
      mpg: input.mpg ?? null,
      tax_per_year: input.taxPerYear ?? null,
      insurance_per_year: input.insurancePerYear ?? null,
      notes: input.notes ?? '',
      pros: input.pros ?? '',
      cons: input.cons ?? '',
      created_at: nowIso(),
    };
    w.insertCandidate.run(row);
    changed(false, false);
    return store.candidateView(v.id, row.id);
  });

  app.patch('/api/vehicles/:id/candidates/:candidateId', ADULT, async (req): Promise<VehicleCandidate> => {
    const { id, candidateId } = params(req);
    const current = store.q.candidate.get(candidateId, id) as CandidateRow | undefined;
    if (!current) throw notFound('No such car on the shortlist');
    const patch = parse(candidatePatch, req.body);
    const next: CandidateRow = {
      ...current,
      name: patch.name ?? current.name,
      link: patch.link ?? current.link,
      price: orNull(patch.price, current.price),
      range_miles: orNull(patch.rangeMiles, current.range_miles),
      fuel: patch.fuel ?? current.fuel,
      monthly_finance: orNull(patch.monthlyFinance, current.monthly_finance),
      miles_per_kwh: orNull(patch.milesPerKwh, current.miles_per_kwh),
      mpg: orNull(patch.mpg, current.mpg),
      tax_per_year: orNull(patch.taxPerYear, current.tax_per_year),
      insurance_per_year: orNull(patch.insurancePerYear, current.insurance_per_year),
      notes: patch.notes ?? current.notes,
      pros: patch.pros ?? current.pros,
      cons: patch.cons ?? current.cons,
    };
    w.updateCandidate.run(next);
    changed(false, false);
    return store.candidateView(id, candidateId);
  });

  app.delete('/api/vehicles/:id/candidates/:candidateId', ADULT, async (req): Promise<{ ok: true }> => {
    const { id, candidateId } = params(req);
    if (!store.q.candidate.get(candidateId, id)) throw notFound('No such car on the shortlist');
    w.deleteCandidate.run(candidateId);
    changed(false, false);
    return { ok: true };
  });

  /* ───────────────────────────────── Charging log ─────────────────────────────── */

  /** A home charge logged without a cost is priced at the usual home rate, and marked as an estimate. */
  function priced(kwh: number, cost: number | null | undefined, location: string): { cost: number | null; cost_estimated: number } {
    if (cost !== null && cost !== undefined) return { cost: round2(cost), cost_estimated: 0 };
    const homeRate = location === 'home' ? store.homeRate() : null;
    return homeRate === null ? { cost: null, cost_estimated: 0 } : { cost: round2((kwh * homeRate) / 100), cost_estimated: 1 };
  }

  /** A charge bigger than the battery can take (allowing for what is lost on the way) gets an "is this right?". */
  function checkCharge(v: VehicleRow, kwh: number, confirmed: boolean | undefined): void {
    if (confirmed) return;
    const most = v.battery_kwh ? v.battery_kwh * 1.25 : 150;
    if (kwh <= most) return;
    throw httpError(
      409,
      'check_charge',
      v.battery_kwh
        ? `${kwh.toLocaleString('en-GB')} kWh is more than ${v.nickname}'s battery holds (${v.battery_kwh.toLocaleString('en-GB')} kWh). Check the number on the charger or the app.`
        : `${kwh.toLocaleString('en-GB')} kWh is more than most car batteries hold. Check the number on the charger or the app.`,
    );
  }

  app.post('/api/vehicles/:id/charges', ADULT, async (req): Promise<ChargeEntry> => {
    const v = store.row(params(req).id);
    const input = parse(chargeCreate, req.body);
    checkCharge(v, input.kwh, input.confirmed);
    const location = input.location ?? 'home';
    const row: ChargeRow = {
      id: newId(),
      vehicle_id: v.id,
      date: noFuture(input.date ?? store.today(), 'A charge'),
      kwh: Math.round(input.kwh * 100) / 100,
      ...priced(input.kwh, input.cost, location),
      location,
      note: input.note ?? '',
      created_at: nowIso(),
    };
    w.insertCharge.run(row);
    changed();
    return store.toCharge(row);
  });

  app.patch('/api/vehicles/:id/charges/:chargeId', ADULT, async (req): Promise<ChargeEntry> => {
    const { id, chargeId } = params(req);
    const current = store.q.charge.get(chargeId, id) as ChargeRow | undefined;
    if (!current) throw notFound('No such charge');
    const patch = parse(chargePatch, req.body);
    const kwh = patch.kwh ?? current.kwh;
    if (patch.kwh !== undefined && patch.kwh !== current.kwh) checkCharge(store.row(id), kwh, patch.confirmed);
    const location = patch.location ?? current.location;
    // An estimated cost follows the kWh at the rate it was first worked out at (today's rate only when there is none
    // to keep, or the place changed). One that was typed in stays unless it is changed.
    const keepRate = current.cost_estimated === 1 && (patch.cost === undefined || patch.cost === null) && location === current.location && current.cost !== null;
    const cost = patch.cost !== undefined ? patch.cost : current.cost_estimated ? null : current.cost;
    const next: ChargeRow = {
      ...current,
      date: patch.date === undefined ? current.date : noFuture(patch.date, 'A charge'),
      kwh: Math.round(kwh * 100) / 100,
      ...(keepRate ? { cost: round2((current.cost! * kwh) / current.kwh), cost_estimated: 1 } : priced(kwh, cost, location)),
      location,
      note: patch.note ?? current.note,
    };
    w.updateCharge.run(next);
    changed();
    return store.toCharge(next);
  });

  app.delete('/api/vehicles/:id/charges/:chargeId', ADULT, async (req): Promise<{ ok: true }> => {
    const { id, chargeId } = params(req);
    const row = store.q.charge.get(chargeId, id) as ChargeRow | undefined;
    if (!row) throw notFound('No such charge');
    const v = store.row(id);
    w.deleteCharge.run(chargeId);
    trashEntry(req, 'charge', v, row, `${v.nickname}: ${row.kwh} kWh charge on ${niceDate(row.date)}`);
    platform.record(req, 'deleted', RECORD.charge, chargeId, `Deleted a charge for ${v.nickname}`, { url: `/vehicles/${id}` });
    changed();
    return { ok: true };
  });

  /* ──────────────────────────── Fuel (fill-ups) log ──────────────────────────── */

  app.post('/api/vehicles/:id/fuel', ADULT, async (req): Promise<FuelEntry> => {
    const v = store.row(params(req).id);
    const input = parse(fuelCreate, req.body);
    const row: FuelRow = {
      id: newId(),
      vehicle_id: v.id,
      date: noFuture(input.date ?? store.today(), 'A fill-up'),
      cost: round2(input.cost),
      litres: input.litres === undefined || input.litres === null ? null : Math.round(input.litres * 100) / 100,
      note: input.note ?? '',
      created_at: nowIso(),
    };
    w.insertFuel.run(row);
    changed();
    return store.toFuel(row);
  });

  app.patch('/api/vehicles/:id/fuel/:fuelId', ADULT, async (req): Promise<FuelEntry> => {
    const { id, fuelId } = params(req);
    const current = store.q.fuelEntry.get(fuelId, id) as FuelRow | undefined;
    if (!current) throw notFound('No such fill-up');
    const patch = parse(fuelPatch, req.body);
    const next: FuelRow = {
      ...current,
      date: patch.date === undefined ? current.date : noFuture(patch.date, 'A fill-up'),
      cost: patch.cost === undefined ? current.cost : round2(patch.cost),
      litres: patch.litres === undefined ? current.litres : patch.litres === null ? null : Math.round(patch.litres * 100) / 100,
      note: patch.note ?? current.note,
    };
    w.updateFuel.run(next);
    changed();
    return store.toFuel(next);
  });

  app.delete('/api/vehicles/:id/fuel/:fuelId', ADULT, async (req): Promise<{ ok: true }> => {
    const { id, fuelId } = params(req);
    const row = store.q.fuelEntry.get(fuelId, id) as FuelRow | undefined;
    if (!row) throw notFound('No such fill-up');
    const v = store.row(id);
    w.deleteFuel.run(fuelId);
    trashEntry(req, 'fuel', v, row, `${v.nickname}: fill-up on ${niceDate(row.date)}`);
    platform.record(req, 'deleted', RECORD.fuel, fuelId, `Deleted a fill-up for ${v.nickname}`, { url: `/vehicles/${id}` });
    changed();
    return { ok: true };
  });
}
