/**
 * Storage and views for the vehicles module: the tables, row ↔ contract mapping, and everything
 * worked out from them (key-date status, finance schedule, mileage, running costs, battery status,
 * tonight's charging plan). Routes, jobs and the registry providers all go through here.
 */
import { hostReaches } from '../../core/reach.js';
import type { FastifyInstance } from 'fastify';
import { entitled } from '../../core/licensing/index.js';
import type {
  VehicleBatteryStatus,
  VehicleCandidate,
  ChargeEntry,
  ChargePlan,
  ChargingSetup,
  VehicleChargingState,
  ChargingStats,
  DvlaLookup,
  DvlaSnapshot,
  VehicleFinance,
  VehicleFinanceHeadline,
  VehicleFinanceView,
  ID,
  IsoDate,
  VehicleKeyDate,
  VehicleKeyDateKind,
  OdometerReading,
  ChargePriceSlot,
  VehicleReplacementView,
  VehicleRunningCosts,
  VehicleServiceEntry,
  ChargingTariffMode,
  FuelEntry,
  FuelFeedStatus,
  FuelPriceFigure,
  FuelPriceMode,
  MotJurisdiction,
  Vehicle,
  VehicleActualSpending,
  VehicleAssumption,
  VehicleAssumptions,
  VehicleDvlaCheck,
  VehicleMotInfo,
  VehicleType,
  VehicleDetail,
  VehicleFuel,
  VehicleSummary,
} from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { addDays, byOwner, localDate, notFound, zonedToUtc } from '../../core/util.js';
import { buildSegments, CHARGE_EFFICIENCY, costPerMile, efficiencyFromLoss, energyNeeded, planCharge, toSlots, typicalHomeRate, type AgileRate, type Tariff } from './charging.js';
import { addMonths, daysBetween, monthOf, monthsUntil, round1, round2 } from './dates.js';
import { allowance, equity, pcpOptions, schedule } from './finance.js';
import { dateReaching, milesAt, projectAt, rate, ROUGH_DAYS, stats as mileageStats, tidy, type Reading } from './mileage.js';
import { FEED_TTL_MS, feedRetryAfterMs as feedRetryAfter, type FeedAverages } from './fuelprices.js';
import { BASIS_LABEL, JURISDICTIONS, looksLikeNiRegistration, motRules, VEHICLE_TYPES } from './mot.js';
import { AGILE_REGIONS, isAgileRegion } from './octopus.js';
import { safeTimezone, stateKeys, vehiclesState } from './state.js';

export const storeMigrations: Migration[] = [
  {
    id: 'vehicles-001-init',
    sql: `
      CREATE TABLE vehicles (
        id TEXT PRIMARY KEY,
        nickname TEXT NOT NULL,
        registration TEXT NOT NULL DEFAULT '',
        make TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        year INTEGER,
        colour TEXT NOT NULL DEFAULT '',
        fuel TEXT NOT NULL DEFAULT 'electric',
        driver_ids TEXT NOT NULL DEFAULT '[]',
        battery_kwh REAL,
        miles_per_kwh REAL,
        charger_kw REAL,
        mpg REAL,
        target_percent INTEGER NOT NULL DEFAULT 80,
        ready_by TEXT NOT NULL DEFAULT '07:00',
        sensor_battery TEXT NOT NULL DEFAULT '',
        sensor_charging TEXT NOT NULL DEFAULT '',
        sensor_range TEXT NOT NULL DEFAULT '',
        sensor_power TEXT NOT NULL DEFAULT '',
        manual_percent REAL,
        manual_charging TEXT,
        manual_at TEXT,
        current_value REAL,
        valued_on TEXT,
        replace_on TEXT,
        replace_budget REAL,
        replace_saved REAL,
        replace_notes TEXT NOT NULL DEFAULT '',
        dvla TEXT,
        notes TEXT NOT NULL DEFAULT '',
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE vehicles_dates (
        id TEXT PRIMARY KEY,
        vehicle_id TEXT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        due_date TEXT,
        repeat_months INTEGER,
        provider TEXT NOT NULL DEFAULT '',
        policy_number TEXT NOT NULL DEFAULT '',
        cost REAL,
        cost_period TEXT NOT NULL DEFAULT 'year',
        interval_miles INTEGER,
        last_done_date TEXT,
        last_done_miles INTEGER,
        remind_days_before TEXT NOT NULL DEFAULT '[]',
        notes TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL
      );
      CREATE INDEX vehicles_dates_by_vehicle ON vehicles_dates (vehicle_id, due_date);
      CREATE TABLE vehicles_services (
        id TEXT PRIMARY KEY,
        vehicle_id TEXT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        miles INTEGER,
        garage TEXT NOT NULL DEFAULT '',
        work TEXT NOT NULL DEFAULT '',
        cost REAL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX vehicles_services_by_vehicle ON vehicles_services (vehicle_id, date);
      CREATE TABLE vehicles_odometer (
        id TEXT PRIMARY KEY,
        vehicle_id TEXT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        miles INTEGER NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX vehicles_odometer_by_vehicle ON vehicles_odometer (vehicle_id, date);
      CREATE TABLE vehicles_finance (
        vehicle_id TEXT PRIMARY KEY REFERENCES vehicles(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        lender TEXT NOT NULL DEFAULT '',
        agreement_number TEXT NOT NULL DEFAULT '',
        start_date TEXT NOT NULL,
        term_months INTEGER NOT NULL,
        monthly_payment REAL NOT NULL,
        payment_day INTEGER NOT NULL,
        deposit REAL,
        apr REAL,
        balloon REAL,
        annual_mileage INTEGER,
        excess_pence REAL,
        start_miles INTEGER,
        notes TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE vehicles_candidates (
        id TEXT PRIMARY KEY,
        vehicle_id TEXT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        link TEXT NOT NULL DEFAULT '',
        price REAL,
        range_miles INTEGER,
        fuel TEXT NOT NULL DEFAULT 'electric',
        monthly_finance REAL,
        miles_per_kwh REAL,
        mpg REAL,
        tax_per_year REAL,
        insurance_per_year REAL,
        notes TEXT NOT NULL DEFAULT '',
        pros TEXT NOT NULL DEFAULT '',
        cons TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE TABLE vehicles_charges (
        id TEXT PRIMARY KEY,
        vehicle_id TEXT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        kwh REAL NOT NULL,
        cost REAL,
        cost_estimated INTEGER NOT NULL DEFAULT 0,
        location TEXT NOT NULL DEFAULT 'home',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX vehicles_charges_by_vehicle ON vehicles_charges (vehicle_id, date);
    `,
  },
  {
    // Adds columns and a table only: nothing existing is changed or removed.
    id: 'vehicles-003-estimates-mot-fuel',
    sql: `
      ALTER TABLE vehicles ADD COLUMN vehicle_type TEXT;
      ALTER TABLE vehicles ADD COLUMN jurisdiction TEXT;
      ALTER TABLE vehicles ADD COLUMN first_registered TEXT;
      ALTER TABLE vehicles ADD COLUMN annual_miles INTEGER;
      ALTER TABLE vehicles ADD COLUMN charging_loss_pct REAL;
      CREATE TABLE vehicles_fuel (
        id TEXT PRIMARY KEY,
        vehicle_id TEXT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        cost REAL NOT NULL,
        litres REAL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX vehicles_fuel_by_vehicle ON vehicles_fuel (vehicle_id, date);
    `,
  },
];

/* ─────────────────────────────────── Rows ─────────────────────────────────── */

export interface VehicleRow {
  id: string;
  nickname: string;
  registration: string;
  make: string;
  model: string;
  year: number | null;
  colour: string;
  fuel: string;
  driver_ids: string;
  battery_kwh: number | null;
  miles_per_kwh: number | null;
  charger_kw: number | null;
  mpg: number | null;
  target_percent: number;
  ready_by: string;
  sensor_battery: string;
  sensor_charging: string;
  sensor_range: string;
  sensor_power: string;
  manual_percent: number | null;
  manual_charging: string | null;
  manual_at: string | null;
  current_value: number | null;
  valued_on: string | null;
  replace_on: string | null;
  replace_budget: number | null;
  replace_saved: number | null;
  replace_notes: string;
  dvla: string | null;
  notes: string;
  archived: number;
  created_at: string;
  /** Null = not chosen (a car, unless DVLA says otherwise). */
  vehicle_type: string | null;
  /** Null = not chosen (from the registration's style). */
  jurisdiction: string | null;
  first_registered: string | null;
  annual_miles: number | null;
  charging_loss_pct: number | null;
}
export interface FuelRow {
  id: string;
  vehicle_id: string;
  date: string;
  cost: number;
  litres: number | null;
  note: string;
  created_at: string;
}
export interface DateRow {
  id: string;
  vehicle_id: string;
  kind: string;
  title: string;
  due_date: string | null;
  repeat_months: number | null;
  provider: string;
  policy_number: string;
  cost: number | null;
  cost_period: string;
  interval_miles: number | null;
  last_done_date: string | null;
  last_done_miles: number | null;
  remind_days_before: string;
  notes: string;
  source: string;
  created_at: string;
}
export interface ServiceRow {
  id: string;
  vehicle_id: string;
  date: string;
  miles: number | null;
  garage: string;
  work: string;
  cost: number | null;
  created_at: string;
}
export interface OdometerRow {
  id: string;
  vehicle_id: string;
  date: string;
  miles: number;
  note: string;
  created_at: string;
}
export interface FinanceRow {
  vehicle_id: string;
  type: string;
  lender: string;
  agreement_number: string;
  start_date: string;
  term_months: number;
  monthly_payment: number;
  payment_day: number;
  deposit: number | null;
  apr: number | null;
  balloon: number | null;
  annual_mileage: number | null;
  excess_pence: number | null;
  start_miles: number | null;
  notes: string;
  updated_at: string;
}
export interface CandidateRow {
  id: string;
  vehicle_id: string;
  name: string;
  link: string;
  price: number | null;
  range_miles: number | null;
  fuel: string;
  monthly_finance: number | null;
  miles_per_kwh: number | null;
  mpg: number | null;
  tax_per_year: number | null;
  insurance_per_year: number | null;
  notes: string;
  pros: string;
  cons: string;
  created_at: string;
}
export interface ChargeRow {
  id: string;
  vehicle_id: string;
  date: string;
  kwh: number;
  cost: number | null;
  cost_estimated: number;
  location: string;
  note: string;
  created_at: string;
}

/* ────────────────────────────── Constants & defaults ───────────────────────────── */

export const FUELS = ['electric', 'petrol', 'diesel', 'hybrid', 'plug-in-hybrid'] as const;
export const KEY_DATE_KINDS = ['mot', 'tax', 'insurance', 'service', 'breakdown', 'warranty', 'battery-warranty', 'custom'] as const;
export const FINANCE_TYPES = ['pcp', 'hp', 'lease', 'loan'] as const;
export const TARIFF_MODES = ['standard', 'overnight', 'agile'] as const;

export const DEFAULT_MILES_PER_KWH = 3.5;
export const DEFAULT_CHARGER_KW = 7.4;
/** UK average, used only when nothing better is known. */
export const DEFAULT_ANNUAL_MILES = 7400;
/** Typical real-world miles per gallon, used for a rough fuel cost until the family gives the car's own figure. */
export const DEFAULT_MPG: Record<string, number> = { petrol: 40, diesel: 50, hybrid: 55 };
const LITRES_PER_GALLON = 4.546;
/** A hand-typed battery level older than this is not trusted for tonight's plan. */
const MANUAL_STALE_MS = 36 * 3_600_000;
const DUE_SOON_DAYS = 30;

export const isPlugIn = (fuel: string): boolean => fuel === 'electric' || fuel === 'plug-in-hybrid';

/**
 * Whether this module sends a key date's reminders itself. True for anything that also falls due
 * by mileage: its date is a projection that moves with every odometer reading.
 */
export const remindsItself = (d: Pick<VehicleKeyDate, 'dueMiles'>): boolean => d.dueMiles !== null;

/** Only these kinds of Home Assistant thing may be read for a car — never locks, people, cameras and so on. */
export const isSensorName = (name: string): boolean => /^(sensor|binary_sensor)\.[a-z0-9_]+$/.test(name);

interface KindMeta {
  title: string;
  repeatMonths: number | null;
  reminders: number[];
  icon: string;
  /** How the agenda words it after the car's name. */
  agenda: string;
  category: 'transport' | 'insurance';
}
export const KIND_META: Record<VehicleKeyDateKind, KindMeta> = {
  mot: { title: 'MOT', repeatMonths: 12, reminders: [30, 14, 3], icon: '🔧', agenda: 'MOT due', category: 'transport' },
  tax: { title: 'Road tax', repeatMonths: 12, reminders: [14, 3], icon: '💷', agenda: 'road tax due', category: 'transport' },
  insurance: { title: 'Insurance', repeatMonths: 12, reminders: [30, 14, 3], icon: '🛡️', agenda: 'insurance renewal', category: 'insurance' },
  service: { title: 'Service', repeatMonths: 12, reminders: [30, 7], icon: '🛠️', agenda: 'service due', category: 'transport' },
  breakdown: { title: 'Breakdown cover', repeatMonths: 12, reminders: [30, 7], icon: '🚨', agenda: 'breakdown cover renewal', category: 'insurance' },
  warranty: { title: 'Warranty', repeatMonths: null, reminders: [30], icon: '📄', agenda: 'warranty ends', category: 'transport' },
  'battery-warranty': { title: 'Battery warranty', repeatMonths: null, reminders: [30], icon: '🔋', agenda: 'battery warranty ends', category: 'transport' },
  custom: { title: '', repeatMonths: null, reminders: [7], icon: '📅', agenda: '', category: 'transport' },
};

/** What is kept for the household's "electricity for charging" set-up. */
export interface StoredSetup {
  mode: ChargingTariffMode;
  standardRate: number | null;
  offPeakStart: string;
  offPeakEnd: string;
  offPeakRate: number | null;
  agileRegion: string | null;
  eveningNotify: boolean;
  eveningNotifyTime: string;
  lowBatteryNudge: boolean;
  lowBatteryPercent: number;
  petrolPence: number;
  dieselPence: number;
  /** Absent in set-ups saved before it existed: then a typed-in rate was meant ("own"), else "household". */
  rateSource?: 'household' | 'own';
  peakStart: string;
  peakEnd: string;
  peakRate: number | null;
  homeChargerKw: number;
  chargingLossPercent: number;
  fuelPriceMode: FuelPriceMode;
  /** When the family last changed their own petrol / diesel figure. */
  petrolUpdatedAt: string | null;
  dieselUpdatedAt: string | null;
}
export const DEFAULT_SETUP: StoredSetup = {
  mode: 'standard',
  standardRate: null,
  offPeakStart: '00:30',
  offPeakEnd: '05:30',
  offPeakRate: null,
  agileRegion: null,
  eveningNotify: false,
  eveningNotifyTime: '18:30',
  lowBatteryNudge: false,
  lowBatteryPercent: 30,
  petrolPence: 140,
  dieselPence: 148,
  peakStart: '16:00',
  peakEnd: '19:00',
  peakRate: null,
  homeChargerKw: DEFAULT_CHARGER_KW,
  chargingLossPercent: 10,
  fuelPriceMode: 'manual',
  petrolUpdatedAt: null,
  dieselUpdatedAt: null,
};

/** The admin's forecourt-feed settings. */
export interface FuelFeedConfig {
  enabled: boolean;
  urls: string[];
  radiusMiles: number;
}
export const DEFAULT_FUEL_FEED: FuelFeedConfig = { enabled: false, urls: [], radiusMiles: 10 };

/** The last fetch of the forecourt feeds. */
export interface FuelFeedCache {
  fetchedAt: string | null;
  attemptedAt: string | null;
  /** Failed fetches in a row, for backing off. */
  failures: number;
  problem: string | null;
  averages: FeedAverages | null;
}
const EMPTY_FUEL_CACHE: FuelFeedCache = { fetchedAt: null, attemptedAt: null, failures: 0, problem: null, averages: null };

export interface AgileCache {
  product: string | null;
  region: string | null;
  fetchedAt: string | null;
  /** Last time a fetch was tried, whether or not it worked. */
  attemptedAt: string | null;
  problem: string | null;
  rates: AgileRate[];
}
const EMPTY_AGILE: AgileCache = { product: null, region: null, fetchedAt: null, attemptedAt: null, problem: null, rates: [] };

const KEY_SETUP = 'setup';
const KEY_AGILE = 'agile';
const KEY_FUEL_FEED = 'fuel.feed';
const KEY_FUEL_CACHE = 'fuel.cache';
/** DVLA's details are called out of date after this long. */
const DVLA_STALE_MS = 14 * 24 * 3_600_000;
/** An adult may ask DVLA about a vehicle by hand once a day. */
export const DVLA_MANUAL_EVERY_MS = 24 * 3_600_000;

/** What is remembered about the last DVLA look-up that did not work (see jobs.ts). */
export interface DvlaAttempt {
  at: string;
  failures: number;
  registration: string;
  /** A fingerprint of the key that was used (never the key itself). */
  key: string;
  /** Why, in plain words. */
  problem?: string;
}

/* ────────────────────────────────── Helpers ────────────────────────────────── */

function jsonArray<T>(text: string, keep: (v: unknown) => v is T): T[] {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter(keep) : [];
  } catch {
    return [];
  }
}
const isString = (v: unknown): v is string => typeof v === 'string';
const isDayCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const oneOf = <T extends string>(list: readonly T[], value: string, fallback: T): T => ((list as readonly string[]).includes(value) ? (value as T) : fallback);

const perYear = (d: Pick<DateRow, 'cost' | 'cost_period' | 'repeat_months'> | undefined): number | null => {
  if (!d || d.cost === null) return null;
  if (d.cost_period === 'month') return round2(d.cost * 12);
  if (d.repeat_months === null) return null;
  return round2((d.cost * 12) / d.repeat_months);
};

/** The snapshot as kept on the vehicle. `gave` stays on the server; a stored snapshot may have none. */
export type StoredDvlaSnapshot = DvlaSnapshot & { gave?: { make: string; colour: string; year: number | null } };

export type Store = ReturnType<typeof createStore>;

export function createStore(app: FastifyInstance) {
  const db = app.db;
  const state = vehiclesState(app);

  const q = {
    vehicles: db.prepare('SELECT * FROM vehicles ORDER BY archived, created_at, rowid'),
    vehicle: db.prepare('SELECT * FROM vehicles WHERE id = ?'),
    dates: db.prepare('SELECT * FROM vehicles_dates WHERE vehicle_id = ? ORDER BY created_at, rowid'),
    date: db.prepare('SELECT * FROM vehicles_dates WHERE id = ? AND vehicle_id = ?'),
    services: db.prepare('SELECT * FROM vehicles_services WHERE vehicle_id = ? ORDER BY date DESC, created_at DESC, rowid DESC'),
    service: db.prepare('SELECT * FROM vehicles_services WHERE id = ? AND vehicle_id = ?'),
    odometer: db.prepare('SELECT * FROM vehicles_odometer WHERE vehicle_id = ? ORDER BY date DESC, miles DESC, rowid DESC'),
    reading: db.prepare('SELECT * FROM vehicles_odometer WHERE id = ? AND vehicle_id = ?'),
    finance: db.prepare('SELECT * FROM vehicles_finance WHERE vehicle_id = ?'),
    candidates: db.prepare('SELECT * FROM vehicles_candidates WHERE vehicle_id = ? ORDER BY created_at, rowid'),
    candidate: db.prepare('SELECT * FROM vehicles_candidates WHERE id = ? AND vehicle_id = ?'),
    charges: db.prepare('SELECT * FROM vehicles_charges WHERE vehicle_id = ? ORDER BY date DESC, created_at DESC, rowid DESC'),
    charge: db.prepare('SELECT * FROM vehicles_charges WHERE id = ? AND vehicle_id = ?'),
    fuel: db.prepare('SELECT * FROM vehicles_fuel WHERE vehicle_id = ? ORDER BY date DESC, created_at DESC, rowid DESC'),
    // The same lists as for one vehicle, for several at once (their ids as a JSON list).
    datesOf: db.prepare('SELECT * FROM vehicles_dates WHERE vehicle_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid'),
    odometerOf: db.prepare('SELECT * FROM vehicles_odometer WHERE vehicle_id IN (SELECT value FROM json_each(?)) ORDER BY date DESC, miles DESC, rowid DESC'),
    financeOf: db.prepare('SELECT * FROM vehicles_finance WHERE vehicle_id IN (SELECT value FROM json_each(?))'),
    chargesOf: db.prepare('SELECT * FROM vehicles_charges WHERE vehicle_id IN (SELECT value FROM json_each(?)) ORDER BY date DESC, created_at DESC, rowid DESC'),
    fuelOf: db.prepare('SELECT * FROM vehicles_fuel WHERE vehicle_id IN (SELECT value FROM json_each(?)) ORDER BY date DESC, created_at DESC, rowid DESC'),
    fuelEntry: db.prepare('SELECT * FROM vehicles_fuel WHERE id = ? AND vehicle_id = ?'),
  };

  const tz = (): string => safeTimezone(app.settings.get().timezone);
  const today = (): IsoDate => localDate(tz(), state.now());
  const adultIds = (): ID[] =>
    app
      .listMembers()
      .filter((m) => m.role === 'admin' || m.role === 'adult')
      .map((m) => m.id);

  /* ───────────────────────────── Electricity set-up ───────────────────────────── */

  const storedSetup = (): StoredSetup => {
    const saved = state.kv.get<Partial<StoredSetup>>(KEY_SETUP) ?? {};
    const merged: StoredSetup = { ...DEFAULT_SETUP, ...saved };
    // A set-up saved before there was a choice: a rate that was typed in was meant to be used.
    merged.rateSource = saved.rateSource ?? (typeof saved.standardRate === 'number' ? 'own' : 'household');
    return merged;
  };
  const saveSetup = (next: StoredSetup): void => state.kv.set(KEY_SETUP, next);
  const fuelFeedConfig = (): FuelFeedConfig => ({ ...DEFAULT_FUEL_FEED, ...(state.kv.get<Partial<FuelFeedConfig>>(KEY_FUEL_FEED) ?? {}) });
  const saveFuelFeedConfig = (next: FuelFeedConfig): void => state.kv.set(KEY_FUEL_FEED, next);
  const fuelCache = (): FuelFeedCache => ({ ...EMPTY_FUEL_CACHE, ...(state.kv.get<Partial<FuelFeedCache>>(KEY_FUEL_CACHE) ?? {}) });
  const saveFuelCache = (next: FuelFeedCache): void => state.kv.set(KEY_FUEL_CACHE, next);
  const agileCache = (): AgileCache => ({ ...EMPTY_AGILE, ...(state.kv.get<Partial<AgileCache>>(KEY_AGILE) ?? {}) });
  const saveAgile = (next: AgileCache): void => state.kv.set(KEY_AGILE, next);

  /** The household's own unit rate, from the renewals module's energy tariff. Never throws. */
  function householdRate(): number | null {
    try {
      const rate = app.services.energy?.electricityUnitRate() ?? null;
      return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : null;
    } catch {
      return null;
    }
  }

  /** The standard (daytime) rate in use: the household's tariff first unless the family chose their own, each falling back to the other. */
  function standardRateOf(s: StoredSetup, household: number | null): number | null {
    return s.rateSource === 'own' ? (s.standardRate ?? household) : (household ?? s.standardRate);
  }

  function tariff(): Tariff {
    const s = storedSetup();
    const cache = agileCache();
    return {
      mode: s.mode,
      standardRate: standardRateOf(s, householdRate()),
      offPeakStart: s.offPeakStart,
      offPeakEnd: s.offPeakEnd,
      offPeakRate: s.offPeakRate,
      peakStart: s.peakStart,
      peakEnd: s.peakEnd,
      peakRate: s.peakRate,
      // Live half-hourly prices are EV charging (Plus): on Free the standard rate stands.
      agile: s.mode === 'agile' && cache.region === s.agileRegion && livePrices() && entitled(app, 'vehicles.evCharging') ? cache.rates : [],
    };
  }

  /** Is the forecourt average fresh enough to use (fetched within two days)? */
  function feedAverages(): FeedAverages | null {
    const feed = fuelFeedConfig();
    const cache = fuelCache();
    if (!feed.enabled || !cache.averages || !cache.fetchedAt) return null;
    return state.now().getTime() - Date.parse(cache.fetchedAt) <= 2 * FEED_TTL_MS ? cache.averages : null;
  }

  /** The petrol or diesel price in use, and where it came from. */
  function fuelPrice(kind: 'petrol' | 'diesel', s: StoredSetup = storedSetup()): FuelPriceFigure {
    const averages = s.fuelPriceMode === 'feed' ? feedAverages() : null;
    const fromFeed = averages?.[kind] ?? null;
    if (fromFeed !== null) return { pence: fromFeed, source: 'feed', updatedAt: fuelCache().fetchedAt };
    const pence = kind === 'petrol' ? s.petrolPence : s.dieselPence;
    const updatedAt = kind === 'petrol' ? s.petrolUpdatedAt : s.dieselUpdatedAt;
    const isDefault = updatedAt === null && pence === DEFAULT_SETUP[kind === 'petrol' ? 'petrolPence' : 'dieselPence'];
    return { pence, source: isDefault ? 'default' : 'manual', updatedAt };
  }

  const livePrices = (): boolean => hostReaches(app.config, 'energy-prices');

  function fuelFeedView(isAdmin: boolean): FuelFeedStatus {
    const feed = fuelFeedConfig();
    const cache = fuelCache();
    const nextTryAt = cache.failures > 0 && cache.attemptedAt ? new Date(Date.parse(cache.attemptedAt) + feedRetryAfter(cache.failures)).toISOString() : null;
    return {
      offered: !app.config.cloud || feed.urls.length > 0,
      enabled: feed.enabled,
      urls: isAdmin ? feed.urls : [],
      radiusMiles: feed.radiusMiles,
      fetchedAt: cache.fetchedAt,
      attemptedAt: cache.attemptedAt,
      problem: isAdmin && feed.enabled && !app.config.cloud ? cache.problem : null,
      nextTryAt: isAdmin && feed.enabled && !app.config.cloud ? nextTryAt : null,
      // Never run against the live feeds yet.
      verified: false,
      averages: cache.averages,
    };
  }

  function setupView(isAdmin = false): ChargingSetup {
    const s = storedSetup();
    const cache = agileCache();
    const household = householdRate();
    const effective = standardRateOf(s, household);
    const mine = cache.region === s.agileRegion && livePrices() ? cache : EMPTY_AGILE;
    const lastRate = mine.rates[mine.rates.length - 1];
    const ready = s.mode === 'standard' ? effective !== null : s.mode === 'overnight' ? effective !== null && s.offPeakRate !== null : isAgileRegion(s.agileRegion) && (mine.rates.length > 0 || effective !== null);
    return {
      ...s,
      rateSource: s.rateSource ?? 'household',
      fuelPrices: { petrol: fuelPrice('petrol', s), diesel: fuelPrice('diesel', s) },
      fuelFeed: fuelFeedView(isAdmin),
      householdRate: household,
      effectiveStandardRate: effective,
      regions: Object.entries(AGILE_REGIONS).map(([code, name]) => ({ code, name })),
      agile: {
        product: mine.product,
        fetchedAt: mine.fetchedAt,
        knownUntil: lastRate ? new Date(lastRate.to).toISOString() : null,
        problem: s.mode !== 'agile' ? null : livePrices() ? cache.problem : 'Half-hourly prices aren’t available on this Homewick yet. Type your own prices in instead.',
      },
      ready,
    };
  }

  /** Prices from now to the end of tomorrow (household time), as far as they are known. */
  function prices(): ChargePriceSlot[] {
    const now = state.now().getTime();
    // Start on the half hour so the chart's first bar is a whole one.
    const from = now - (now % 1_800_000);
    const to = zonedToUtc(tz(), addDays(today(), 2), '00:00').getTime();
    const segments = buildSegments(tariff(), tz(), from, to);
    return segments ? toSlots(segments) : [];
  }

  /* ───────────────────────────────── Vehicles ───────────────────────────────── */

  const rows = (includeArchived: boolean): VehicleRow[] => (q.vehicles.all() as VehicleRow[]).filter((v) => includeArchived || v.archived === 0);
  function row(id: string): VehicleRow {
    const v = q.vehicle.get(id) as VehicleRow | undefined;
    if (!v) throw notFound('No such vehicle');
    return v;
  }

  function parseDvla(text: string | null): DvlaSnapshot | null {
    if (!text) return null;
    try {
      const d = JSON.parse(text) as Partial<DvlaSnapshot>;
      if (typeof d.checkedAt !== 'string') return null;
      return {
        taxStatus: d.taxStatus ?? null,
        taxDueDate: d.taxDueDate ?? null,
        motStatus: d.motStatus ?? null,
        motExpiryDate: d.motExpiryDate ?? null,
        firstRegistered: d.firstRegistered ?? null,
        checkedAt: d.checkedAt,
        typeApproval: d.typeApproval ?? null,
      };
    } catch {
      return null;
    }
  }

  /** The vehicle type and where it is tested, filling in what was not chosen. */
  const vehicleTypeOf = (v: Pick<VehicleRow, 'vehicle_type'>): VehicleType => oneOf(VEHICLE_TYPES, v.vehicle_type ?? '', 'car');
  const jurisdictionOf = (v: Pick<VehicleRow, 'jurisdiction' | 'registration'>): MotJurisdiction =>
    v.jurisdiction ? oneOf(JURISDICTIONS, v.jurisdiction, 'gb') : looksLikeNiRegistration(v.registration) ? 'ni' : 'gb';

  function dvlaCheckOf(v: VehicleRow, snapshot: DvlaSnapshot | null): VehicleDvlaCheck {
    const attempt = state.kv.get<DvlaAttempt>(stateKeys.dvlaAttempt(v.id));
    const asked = state.kv.get<string>(stateKeys.dvlaAsked(v.id));
    const now = state.now().getTime();
    const lastSuccessAt = snapshot?.checkedAt ?? null;
    const failedLater = attempt && attempt.registration === v.registration && (!lastSuccessAt || attempt.at > lastSuccessAt) ? attempt : null;
    const nextManual = asked ? Date.parse(asked) + DVLA_MANUAL_EVERY_MS : 0;
    return {
      lastSuccessAt,
      lastFailureAt: failedLater?.at ?? null,
      problem: failedLater?.problem ?? null,
      stale: Boolean(v.registration) && (failedLater !== null || (lastSuccessAt !== null && now - Date.parse(lastSuccessAt) > DVLA_STALE_MS)),
      nextManualCheckAt: nextManual > now ? new Date(nextManual).toISOString() : null,
    };
  }

  function toVehicle(v: VehicleRow, known: Set<ID>): Vehicle {
    const dvla = parseDvla(v.dvla);
    return {
      id: v.id,
      nickname: v.nickname,
      registration: v.registration,
      make: v.make,
      model: v.model,
      year: v.year,
      colour: v.colour,
      fuel: oneOf(FUELS, v.fuel, 'petrol'),
      // Someone who has since left the household no longer drives it.
      driverIds: jsonArray(v.driver_ids, isString).filter((id) => known.has(id)),
      batteryKwh: v.battery_kwh,
      milesPerKwh: v.miles_per_kwh,
      chargerKw: v.charger_kw,
      mpg: v.mpg,
      targetPercent: v.target_percent,
      readyBy: v.ready_by,
      sensors: { battery: v.sensor_battery, charging: v.sensor_charging, range: v.sensor_range, chargerPower: v.sensor_power },
      currentValue: v.current_value,
      valuedOn: v.valued_on,
      notes: v.notes,
      archived: v.archived === 1,
      dvla,
      createdAt: v.created_at,
      vehicleType: vehicleTypeOf(v),
      jurisdiction: jurisdictionOf(v),
      firstRegistered: v.first_registered,
      annualMiles: v.annual_miles,
      chargingLossPercent: v.charging_loss_pct,
      dvlaCheck: dvlaCheckOf(v, dvla),
    };
  }

  const toReadings = (rows: OdometerRow[]): Reading[] => tidy(rows.map((r) => ({ date: r.date, miles: r.miles })));
  const readingsOf = (vehicleId: string): Reading[] => toReadings(q.odometer.all(vehicleId) as OdometerRow[]);

  /**
   * What hangs off several vehicles, each list read in one go and in the same order as for one vehicle. For the
   * registry, which works through all of them each time a screen asks what is coming up.
   */
  function recordsOf(vehicles: VehicleRow[]) {
    const ids = JSON.stringify(vehicles.map((v) => v.id));
    const odometer = byOwner(q.odometerOf.all(ids) as OdometerRow[], (r) => r.vehicle_id);
    const finance = byOwner(q.financeOf.all(ids) as FinanceRow[], (r) => r.vehicle_id);
    return {
      readings: (id: string): Reading[] => toReadings(odometer(id)),
      dates: byOwner(q.datesOf.all(ids) as DateRow[], (r) => r.vehicle_id),
      finance: (id: string): FinanceRow | null => finance(id)[0] ?? null,
    };
  }
  /** Their logs of charging and fuel, the same way. */
  function logsOf(vehicles: VehicleRow[]) {
    const ids = JSON.stringify(vehicles.map((v) => v.id));
    return {
      charges: byOwner(q.chargesOf.all(ids) as ChargeRow[], (r) => r.vehicle_id),
      fuel: byOwner(q.fuelOf.all(ids) as FuelRow[], (r) => r.vehicle_id),
    };
  }

  /* ────────────────────────────────── Key dates ───────────────────────────────── */

  /**
   * The miles a day to assume while the mileage log is still too short to go by: the car's own figure, the finance
   * allowance, or the UK average. Undefined once the log can be trusted (or has no rate at all).
   */
  function usualPerDay(vehicleId: string, readings: Reading[]): number | undefined {
    const r = rate(readings);
    if (!r || r.spanDays >= ROUGH_DAYS) return undefined;
    const own = (q.vehicle.get(vehicleId) as VehicleRow | undefined)?.annual_miles;
    return (own || financeRow(vehicleId)?.annual_mileage || DEFAULT_ANNUAL_MILES) / 365;
  }

  function toKeyDate(d: DateRow, readings: Reading[], on: IsoDate): VehicleKeyDate {
    const kind = oneOf(KEY_DATE_KINDS, d.kind, 'custom');
    const latest = readings[readings.length - 1];
    const dueMiles = d.interval_miles !== null && d.last_done_miles !== null ? d.last_done_miles + d.interval_miles : null;
    const usual = dueMiles !== null ? usualPerDay(d.vehicle_id, readings) : undefined;
    const nowMiles = latest ? (projectAt(readings, on < latest.date ? latest.date : on, usual) ?? latest.miles) : null;
    const milesLeft = dueMiles !== null && nowMiles !== null ? Math.round(dueMiles - nowMiles) : null;
    const dateByMiles = dueMiles !== null ? dateReaching(readings, dueMiles, usual) : null;
    const effectiveDate = d.due_date && dateByMiles ? (d.due_date < dateByMiles ? d.due_date : dateByMiles) : (d.due_date ?? dateByMiles);
    const daysLeft = effectiveDate ? daysBetween(on, effectiveDate) : null;
    return {
      id: d.id,
      vehicleId: d.vehicle_id,
      kind,
      title: d.title || KIND_META[kind].title || 'Date',
      dueDate: d.due_date,
      repeatMonths: d.repeat_months,
      provider: d.provider,
      policyNumber: d.policy_number,
      cost: d.cost,
      costPeriod: d.cost_period === 'month' ? 'month' : 'year',
      intervalMiles: d.interval_miles,
      lastDoneDate: d.last_done_date,
      lastDoneMiles: d.last_done_miles,
      remindDaysBefore: [...new Set(jsonArray(d.remind_days_before, isDayCount))].sort((a, b) => b - a),
      notes: d.notes,
      source: d.source === 'dvla' ? 'dvla' : d.source === 'calculated' ? 'calculated' : 'manual',
      dueMiles,
      milesLeft,
      dateByMiles,
      effectiveDate,
      daysLeft,
      status: daysLeft === null ? 'unknown' : daysLeft < 0 || (milesLeft !== null && milesLeft <= 0) ? 'overdue' : daysLeft <= DUE_SOON_DAYS ? 'due-soon' : 'ok',
    };
  }

  /** A vehicle's key dates: dated ones soonest first, then the rest. */
  function keyDatesOf(vehicleId: string, readings: Reading[], on: IsoDate, rows = q.dates.all(vehicleId) as DateRow[]): VehicleKeyDate[] {
    return rows
      .map((d) => toKeyDate(d, readings, on))
      .sort((a, b) => (a.effectiveDate ?? '9999').localeCompare(b.effectiveDate ?? '9999') || a.title.localeCompare(b.title));
  }

  /** What the odometer probably said on a day: between two readings, or onwards from the last. Null when the log cannot say. */
  function likelyMiles(vehicleId: string, date: IsoDate): number | null {
    const readings = readingsOf(vehicleId);
    const latest = readings[readings.length - 1];
    const miles = milesAt(readings, date) ?? (latest && date > latest.date ? projectAt(readings, date, usualPerDay(vehicleId, readings)) : null);
    return miles === null ? null : Math.round(miles);
  }

  /* ─────────────────────────────────── Finance ────────────────────────────────── */

  const financeRow = (vehicleId: string): FinanceRow | null => (q.finance.get(vehicleId) as FinanceRow | undefined) ?? null;

  const toFinance = (f: FinanceRow): VehicleFinance => ({
    type: oneOf(FINANCE_TYPES, f.type, 'loan'),
    lender: f.lender,
    agreementNumber: f.agreement_number,
    startDate: f.start_date,
    termMonths: f.term_months,
    monthlyPayment: f.monthly_payment,
    paymentDay: f.payment_day,
    deposit: f.deposit,
    apr: f.apr,
    balloon: f.balloon,
    annualMileage: f.annual_mileage,
    excessPencePerMile: f.excess_pence,
    startMiles: f.start_miles,
    notes: f.notes,
  });

  function financeView(v: VehicleRow, readings: Reading[], on: IsoDate, f: FinanceRow | null = financeRow(v.id)): VehicleFinanceView | null {
    if (!f) return null;
    const finance = toFinance(f);
    const s = schedule(finance, on);
    const latest = readings[readings.length - 1];
    const projected = latest && s.endDate >= latest.date ? projectAt(readings, s.endDate, usualPerDay(v.id, readings)) : null;
    const mileage = allowance(finance, s.endDate, on, projected);
    return {
      ...finance,
      paymentsMade: s.paymentsMade,
      paymentsRemaining: s.paymentsRemaining,
      nextPaymentDate: s.nextPaymentDate,
      endDate: s.endDate,
      daysToEnd: s.daysToEnd,
      paidSoFar: s.paidSoFar,
      remainingToPay: s.remainingToPay,
      totalPayable: s.totalPayable,
      mileage,
      equity: finance.type === 'pcp' ? equity(v.current_value, finance.balloon) : null,
      options: finance.type === 'pcp' ? pcpOptions(finance.balloon, v.current_value, mileage) : [],
    };
  }

  const headlineOf = (f: VehicleFinanceView): VehicleFinanceHeadline => ({
    type: f.type,
    lender: f.lender,
    monthlyPayment: f.monthlyPayment,
    paymentsRemaining: f.paymentsRemaining,
    nextPaymentDate: f.nextPaymentDate,
    endDate: f.endDate,
    daysToEnd: f.daysToEnd,
    balloon: f.type === 'pcp' ? f.balloon : null,
  });

  /* ───────────────────────────── Battery & charging ───────────────────────────── */

  type HaState = { state: string; attributes: Record<string, unknown>; lastChanged: string | null } | null;

  /** Read one Home Assistant sensor. Missing module, not connected, unknown sensor and thrown errors all come back as null. */
  function haState(entityId: string): HaState {
    const name = entityId.trim();
    // Names saved before the rule was tightened are simply not read.
    if (!name || !isSensorName(name)) return null;
    try {
      return app.services.smarthome?.state(name) ?? null;
    } catch {
      return null;
    }
  }
  function haConnected(): boolean {
    try {
      return app.services.smarthome?.connected() ?? false;
    } catch {
      return false;
    }
  }
  const numberOf = (s: HaState): number | null => {
    if (!s) return null;
    const n = Number.parseFloat(s.state);
    return Number.isFinite(n) ? n : null;
  };
  const unitOf = (s: HaState): string => (typeof s?.attributes?.unit_of_measurement === 'string' ? s.attributes.unit_of_measurement.toLowerCase() : '');

  /** Share of the electricity that reaches this car's battery: its own loss figure, else the household's. */
  const efficiencyOf = (v: Pick<VehicleRow, 'charging_loss_pct'>, setup: StoredSetup = storedSetup()): number => efficiencyFromLoss(v.charging_loss_pct ?? setup.chargingLossPercent);
  /** The home charger power for this car: its own figure, else the household's charger. */
  const chargerKwOf = (v: Pick<VehicleRow, 'charger_kw'>, setup: StoredSetup = storedSetup()): number => v.charger_kw ?? setup.homeChargerKw ?? DEFAULT_CHARGER_KW;

  function batteryOf(v: VehicleRow, homeRate: number | null): VehicleBatteryStatus | null {
    if (!isPlugIn(v.fuel)) return null;
    let percent: number | null = null;
    let rangeMiles: number | null = null;
    let charging: VehicleChargingState = 'unknown';
    let chargerPowerKw: number | null = null;
    let updatedAt: string | null = null;
    let source: VehicleBatteryStatus['source'] = 'none';
    let homeAssistant: VehicleBatteryStatus['homeAssistant'] = 'not-set-up';

    if (v.sensor_battery.trim() || v.sensor_charging.trim()) {
      if (!haConnected()) {
        homeAssistant = 'not-connected';
      } else {
        const level = haState(v.sensor_battery);
        const p = numberOf(level);
        if (p !== null && p >= 0 && p <= 100) {
          percent = round1(p);
          source = 'home-assistant';
          updatedAt = level?.lastChanged ?? null;
        }
        const chargeState = haState(v.sensor_charging);
        if (chargeState) charging = readChargingState(chargeState.state, v.sensor_charging);
        const range = haState(v.sensor_range);
        const r = numberOf(range);
        if (r !== null && r >= 0) rangeMiles = Math.round(unitOf(range) === 'km' ? r * 0.621371 : r);
        const power = haState(v.sensor_power);
        const w = numberOf(power);
        if (w !== null && w >= 0) chargerPowerKw = round2(unitOf(power) === 'w' ? w / 1000 : w);
        homeAssistant = percent !== null || charging !== 'unknown' ? 'ok' : 'no-reading';
      }
    }

    let stale = false;
    if (percent === null && v.manual_percent !== null) {
      percent = v.manual_percent;
      source = 'manual';
      updatedAt = v.manual_at;
      stale = v.manual_at === null || state.now().getTime() - Date.parse(v.manual_at) > MANUAL_STALE_MS;
      if (charging === 'unknown' && !stale) charging = oneOf(['charging', 'plugged-in', 'not-charging', 'unknown'] as const, v.manual_charging ?? '', 'unknown');
    }

    let rangeEstimated = false;
    if (rangeMiles === null && percent !== null && v.battery_kwh) {
      rangeMiles = Math.round((percent / 100) * v.battery_kwh * (v.miles_per_kwh ?? DEFAULT_MILES_PER_KWH));
      rangeEstimated = true;
    }

    let toTarget: VehicleBatteryStatus['toTarget'] = null;
    if (percent !== null && v.battery_kwh && percent < v.target_percent) {
      const energy = energyNeeded(v.battery_kwh, percent, v.target_percent, efficiencyOf(v));
      const kw = charging === 'charging' && chargerPowerKw !== null && chargerPowerKw > 0.5 ? chargerPowerKw : chargerKwOf(v);
      toTarget = { targetPercent: v.target_percent, energyKwh: round1(energy), hours: round2(energy / kw), cost: homeRate === null ? null : round2((energy * homeRate) / 100) };
    }

    return { source, percent, rangeMiles, rangeEstimated, charging, chargerPowerKw, updatedAt, stale, homeAssistant, toTarget };
  }

  /** The plan for a vehicle. `over` lets a "what if" change the numbers without saving them. */
  function planFor(v: VehicleRow, battery: VehicleBatteryStatus | null, t: Tariff, over: { current?: number; target?: number; readyBy?: string } = {}): ChargePlan {
    const trusted = battery && battery.percent !== null && !battery.stale ? battery.percent : null;
    const plan = planCharge({
      vehicleId: v.id,
      name: v.nickname,
      plugIn: isPlugIn(v.fuel),
      batteryKwh: v.battery_kwh,
      chargerKw: chargerKwOf(v),
      currentPercent: over.current ?? trusted,
      targetPercent: over.target ?? v.target_percent,
      readyBy: over.readyBy ?? v.ready_by,
      charging: battery?.charging ?? 'unknown',
      tariff: t,
      tz: tz(),
      now: state.now().getTime(),
      efficiency: efficiencyOf(v),
    });
    if (over.current !== undefined || plan.status === 'not-plug-in' || !battery) return plan;
    // Recommendations need a recent reading: say plainly when there is none, or it is too old.
    if (battery.source === 'home-assistant' && battery.percent !== null) return { ...plan, reading: 'live', readingNote: null };
    if (battery.percent !== null && !battery.stale) return { ...plan, reading: 'recent', readingNote: null };
    if (battery.percent !== null && battery.stale) {
      const when = battery.updatedAt ? ` (${Math.round(battery.percent)}%, ${new Date(battery.updatedAt).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz() })})` : '';
      return { ...plan, reading: 'stale', readingNote: `The last battery level typed in${when} is too old to go on, so this assumes a typical top-up. Update the level for a proper plan.` };
    }
    return { ...plan, reading: 'missing', readingNote: 'The battery level is not known, so this assumes a typical top-up. Type in what the car says for a proper plan.' };
  }

  const toCharge = (c: ChargeRow): ChargeEntry => ({
    id: c.id,
    vehicleId: c.vehicle_id,
    date: c.date,
    kwh: c.kwh,
    cost: c.cost,
    costEstimated: c.cost_estimated === 1,
    location: c.location === 'public' ? 'public' : 'home',
    note: c.note,
    createdAt: c.created_at,
  });

  /**
   * Miles a year to assume for a vehicle, whether that rests on anything the family told us, and where
   * it came from: the figure typed in for the car, the mileage log, the finance allowance, or the UK average.
   */
  function annualMiles(readings: Reading[], finance: FinanceRow | null, on: IsoDate, own: number | null = null): { miles: number; known: boolean; source: 'vehicle' | 'mileage-log' | 'finance' | 'default' } {
    if (own && own > 0) return { miles: own, known: true, source: 'vehicle' };
    const log = mileageStats(readings, on);
    if (log.projectedAnnual && !log.rough) return { miles: log.projectedAnnual, known: true, source: 'mileage-log' };
    if (finance?.annual_mileage) return { miles: finance.annual_mileage, known: true, source: 'finance' };
    return { miles: DEFAULT_ANNUAL_MILES, known: false, source: 'default' };
  }

  function chargingStats(v: VehicleRow, charges: ChargeRow[], readings: Reading[], finance: FinanceRow | null, t: Tariff, on: IsoDate, setup?: StoredSetup): ChargingStats | null {
    if (!isPlugIn(v.fuel)) return null;
    const homeRate = typicalHomeRate(t);
    const perMile = homeRate === null ? null : costPerMile(homeRate, v.miles_per_kwh ?? DEFAULT_MILES_PER_KWH, efficiencyOf(v, setup));
    const yearly = annualMiles(readings, finance, on, v.annual_miles);
    const weeklyMiles = Math.round(yearly.miles / 52);

    const byMonth = new Map<string, ChargingStats['months'][number]>();
    for (const c of charges) {
      const month = monthOf(c.date);
      const m = byMonth.get(month) ?? { month, sessions: 0, kwh: 0, cost: 0, homeCost: 0, publicCost: 0 };
      m.sessions++;
      m.kwh += c.kwh;
      m.cost += c.cost ?? 0;
      if (c.location === 'public') m.publicCost += c.cost ?? 0;
      else m.homeCost += c.cost ?? 0;
      byMonth.set(month, m);
    }
    const months = [...byMonth.values()]
      .map((m) => ({ ...m, kwh: round1(m.kwh), cost: round2(m.cost), homeCost: round2(m.homeCost), publicCost: round2(m.publicCost) }))
      .sort((a, b) => b.month.localeCompare(a.month));

    // The average of the last three whole months that have any home charging in the log…
    const thisMonth = monthOf(on);
    const whole = months.filter((m) => m.month < thisMonth && m.month >= monthOf(addMonths(`${thisMonth}-01`, -3)));
    let average: number | null = null;
    let fromLog = false;
    if (whole.length && whole.some((m) => m.homeCost > 0)) {
      const first = whole[whole.length - 1].month;
      const span = Math.max(1, monthsUntil(`${first}-01`, `${thisMonth}-01`));
      average = round2(whole.reduce((sum, m) => sum + m.homeCost, 0) / span);
      fromLog = true;
    } else if (perMile !== null && yearly.known) {
      // …or, with no log to go on, what the mileage suggests.
      average = round2((yearly.miles * perMile) / 100 / 12);
    }

    return {
      homeRate,
      costPerMile: perMile,
      weeklyMiles,
      weeklyCost: perMile === null ? null : round2((weeklyMiles * perMile) / 100),
      months,
      averageMonthlyHomeCost: average,
      averageFromLog: fromLog,
    };
  }

  /* ───────────────────────────── Replacement planning ─────────────────────────── */

  function energyPerYear(fuel: string, miles: number, milesPerKwh: number | null, mpg: number | null, homeRate: number | null, setup: StoredSetup, efficiency = efficiencyFromLoss(setup.chargingLossPercent)): number | null {
    const electric = (): number | null => (homeRate === null ? null : round2((miles * costPerMile(homeRate, milesPerKwh ?? DEFAULT_MILES_PER_KWH, efficiency)) / 100));
    const liquid = (pence: number): number | null => (mpg && mpg > 0 ? round2(((miles / mpg) * LITRES_PER_GALLON * pence) / 100) : null);
    if (fuel === 'electric') return electric();
    if (fuel === 'diesel') return liquid(fuelPrice('diesel', setup).pence);
    if (fuel === 'plug-in-hybrid') return liquid(fuelPrice('petrol', setup).pence) ?? electric();
    return liquid(fuelPrice('petrol', setup).pence);
  }

  /** The car's own miles per gallon, or a typical figure for its fuel where there is one. */
  const mpgOr = (fuel: string, mpg: number | null): number | null => (mpg && mpg > 0 ? mpg : (DEFAULT_MPG[fuel] ?? null));

  /** A rough yearly fuel bill for a car that does not plug in, from its mileage and miles per gallon (its own, or a typical figure). */
  function fuelPerYear(v: VehicleRow, readings: Reading[], finance: FinanceRow | null, on: IsoDate, setup: StoredSetup = storedSetup()): number | null {
    const typical = DEFAULT_MPG[v.fuel];
    if (!typical) return null;
    return energyPerYear(v.fuel, annualMiles(readings, finance, on, v.annual_miles).miles, null, mpgOr(v.fuel, v.mpg), null, setup);
  }

  const total = (...parts: (number | null)[]): number => round2(parts.reduce<number>((sum, p) => sum + (p ?? 0), 0));

  function replacementView(v: VehicleRow, dates: DateRow[], finance: VehicleFinanceView | null, miles: number, homeRate: number | null, setup: StoredSetup, on: IsoDate): VehicleReplacementView {
    const targetDate = v.replace_on ?? finance?.endDate ?? null;
    const monthsLeft = targetDate ? monthsUntil(on, targetDate) : null;
    const stillToSave = v.replace_budget === null ? null : Math.max(0, round2(v.replace_budget - (v.replace_saved ?? 0)));
    const current: VehicleRunningCosts = {
      annualMiles: miles,
      financePerYear: finance && finance.paymentsRemaining > 0 ? round2(finance.monthlyPayment * 12) : 0,
      energyPerYear: energyPerYear(v.fuel, miles, v.miles_per_kwh, mpgOr(v.fuel, v.mpg), homeRate, setup, efficiencyOf(v, setup)),
      taxPerYear: perYear(dates.find((d) => d.kind === 'tax' && d.cost !== null)),
      insurancePerYear: perYear(dates.find((d) => d.kind === 'insurance' && d.cost !== null)),
      totalPerYear: 0,
    };
    current.totalPerYear = total(current.financePerYear, current.energyPerYear, current.taxPerYear, current.insurancePerYear);
    return {
      replaceOn: v.replace_on,
      budget: v.replace_budget,
      savedSoFar: v.replace_saved,
      notes: v.replace_notes,
      targetDate,
      dateFromFinance: v.replace_on === null && targetDate !== null,
      monthsLeft,
      stillToSave,
      // With the date already here (or passed) the whole amount is needed now.
      monthlySaving: stillToSave === null || monthsLeft === null ? null : Math.ceil(stillToSave / Math.max(1, monthsLeft)),
      current,
    };
  }

  function toCandidate(c: CandidateRow, current: VehicleRunningCosts, homeRate: number | null, setup: StoredSetup): VehicleCandidate {
    const fuel = oneOf(FUELS, c.fuel, 'electric');
    const running: VehicleRunningCosts = {
      annualMiles: current.annualMiles,
      financePerYear: c.monthly_finance === null ? null : round2(c.monthly_finance * 12),
      energyPerYear: energyPerYear(fuel, current.annualMiles, c.miles_per_kwh, mpgOr(fuel, c.mpg), homeRate, setup),
      taxPerYear: c.tax_per_year,
      insurancePerYear: c.insurance_per_year,
      totalPerYear: 0,
    };
    running.totalPerYear = total(running.financePerYear, running.energyPerYear, running.taxPerYear, running.insurancePerYear);
    return {
      id: c.id,
      vehicleId: c.vehicle_id,
      name: c.name,
      link: c.link,
      price: c.price,
      rangeMiles: c.range_miles,
      fuel,
      monthlyFinance: c.monthly_finance,
      milesPerKwh: c.miles_per_kwh,
      mpg: c.mpg,
      taxPerYear: c.tax_per_year,
      insurancePerYear: c.insurance_per_year,
      notes: c.notes,
      pros: c.pros,
      cons: c.cons,
      createdAt: c.created_at,
      running,
      differencePerYear: round2(running.totalPerYear - current.totalPerYear),
    };
  }

  /* ───────────────────────── Fuel log, spending, MOT, assumptions ─────────────────────── */

  const toFuel = (f: FuelRow): FuelEntry => ({
    id: f.id,
    vehicleId: f.vehicle_id,
    date: f.date,
    cost: f.cost,
    litres: f.litres,
    pencePerLitre: f.litres && f.litres > 0 ? round1((f.cost * 100) / f.litres) : null,
    note: f.note,
    createdAt: f.created_at,
  });

  /** What was actually spent in the 12 months up to `on`, from the logs only. */
  function spendingOf(charges: ChargeRow[], fuel: FuelRow[], services: ServiceRow[], on: IsoDate): VehicleActualSpending {
    const from = addDays(addMonths(on, -12), 1);
    const inRange = (date: string) => date >= from && date <= on;
    // A home charge with no cost typed in is priced by Homewick: that is an estimate, so it is left out of what was spent.
    const spentCharges = charges.filter((c) => inRange(c.date) && c.cost !== null && c.cost_estimated === 0);
    const spentFuel = fuel.filter((f) => inRange(f.date));
    const spentServices = services.filter((x) => inRange(x.date) && x.cost !== null);
    const sum = (list: { cost: number | null }[]) => round2(list.reduce((t, x) => t + (x.cost ?? 0), 0));
    const charging = sum(spentCharges);
    const fuelSpent = sum(spentFuel);
    const servicing = sum(spentServices);
    return { from, to: on, fuel: fuelSpent, charging, servicing, total: round2(charging + fuelSpent + servicing), entries: spentCharges.length + spentFuel.length + spentServices.length };
  }

  function motOf(v: VehicleRow, dates: DateRow[], dvla: DvlaSnapshot | null, on: IsoDate): VehicleMotInfo {
    const rules = motRules({ jurisdiction: jurisdictionOf(v), vehicleType: vehicleTypeOf(v), firstRegistered: v.first_registered ?? dvla?.firstRegistered ?? null, year: v.year }, on);
    const mot = dates.filter((d) => d.kind === 'mot' && d.due_date).sort((a, b) => (a.due_date ?? '').localeCompare(b.due_date ?? ''))[0];
    const basis: VehicleMotInfo['basis'] = !mot ? 'none' : mot.source === 'dvla' ? 'dvla' : mot.source === 'calculated' ? 'calculated' : 'manual';
    return {
      basis,
      basisLabel: basis === 'none' ? null : BASIS_LABEL[basis],
      dueDate: mot?.due_date ?? null,
      rule: rules.rule,
      firstMotDue: rules.firstMotDue,
      historic: rules.historic,
      checkGuidance: rules.checkGuidance,
      guidance: rules.guidance,
      dvlaStatus: dvla?.motStatus ?? null,
    };
  }

  const SOURCE_LABEL: Record<VehicleAssumption['source'], string> = {
    vehicle: 'Set for this vehicle',
    household: 'The household setting',
    'household-tariff': 'From your energy tariff',
    'mileage-log': 'From your mileage log',
    finance: 'The finance agreement’s allowance',
    'fuel-feed': 'Average forecourt price',
    manual: 'Your own figure',
    default: 'Homewick’s usual figure',
  };
  const assumption = (value: number, source: VehicleAssumption['source']): VehicleAssumption => ({ value, source, label: SOURCE_LABEL[source] });

  function assumptionsOf(v: VehicleRow, readings: Reading[], finance: FinanceRow | null, setup: StoredSetup, on: IsoDate): VehicleAssumptions {
    const plugIn = isPlugIn(v.fuel);
    const engine = v.fuel !== 'electric';
    const miles = annualMiles(readings, finance, on, v.annual_miles);
    const t = tariff();
    const home = typicalHomeRate(t);
    const household = householdRate();
    const rateFromHousehold = t.mode === 'standard' && household !== null && t.standardRate === household && (setup.rateSource !== 'own' || setup.standardRate === null);
    const fuel = engine ? fuelPrice(v.fuel === 'diesel' ? 'diesel' : 'petrol', setup) : null;
    const typicalMpg = DEFAULT_MPG[v.fuel];
    return {
      annualMiles: assumption(miles.miles, miles.source),
      milesPerKwh: plugIn ? (v.miles_per_kwh ? assumption(v.miles_per_kwh, 'vehicle') : assumption(DEFAULT_MILES_PER_KWH, 'default')) : null,
      mpg: engine ? (v.mpg && v.mpg > 0 ? assumption(v.mpg, 'vehicle') : typicalMpg ? assumption(typicalMpg, 'default') : null) : null,
      chargerKw: plugIn
        ? v.charger_kw
          ? assumption(v.charger_kw, 'vehicle')
          : assumption(setup.homeChargerKw, setup.homeChargerKw === DEFAULT_CHARGER_KW ? 'default' : 'household')
        : null,
      chargingLossPercent: plugIn
        ? v.charging_loss_pct !== null
          ? assumption(v.charging_loss_pct, 'vehicle')
          : assumption(setup.chargingLossPercent, setup.chargingLossPercent === DEFAULT_SETUP.chargingLossPercent ? 'default' : 'household')
        : null,
      electricityPence: plugIn && home !== null ? assumption(home, rateFromHousehold ? 'household-tariff' : 'household') : null,
      fuelPence: fuel ? assumption(fuel.pence, fuel.source === 'feed' ? 'fuel-feed' : fuel.source) : null,
    };
  }

  /* ─────────────────────────────────── Views ──────────────────────────────────── */

  interface Shared {
    on: IsoDate;
    known: Set<ID>;
    tariff: Tariff;
    homeRate: number | null;
  }
  const shared = (): Shared => {
    const t = tariff();
    return { on: today(), known: new Set(app.listMembers().map((m) => m.id)), tariff: t, homeRate: typicalHomeRate(t) };
  };

  function summaryOf(v: VehicleRow, s: Shared): VehicleSummary {
    const readings = readingsOf(v.id);
    const battery = batteryOf(v, s.homeRate);
    const finance = financeView(v, readings, s.on);
    const latest = readings[readings.length - 1];
    return {
      ...toVehicle(v, s.known),
      nextDates: keyDatesOf(v.id, readings, s.on)
        .filter((d) => d.effectiveDate !== null)
        .slice(0, 3),
      battery,
      // Tonight's charging plan is EV charging (Plus): on Free the vehicle record shows without it.
      tonight: isPlugIn(v.fuel) && entitled(app, 'vehicles.evCharging') ? planFor(v, battery, s.tariff) : null,
      finance: finance ? headlineOf(finance) : null,
      mileage: latest ? { latestMiles: latest.miles, latestDate: latest.date, projectedAnnual: mileageStats(readings, s.on).projectedAnnual } : null,
    };
  }

  const summaries = (includeArchived: boolean): VehicleSummary[] => {
    const s = shared();
    return rows(includeArchived).map((v) => summaryOf(v, s));
  };

  function detail(id: string): VehicleDetail {
    const v = row(id);
    const s = shared();
    const setup = storedSetup();
    const odometer = q.odometer.all(id) as OdometerRow[];
    const readings = tidy(odometer.map((r) => ({ date: r.date, miles: r.miles })));
    const dateRows = q.dates.all(id) as DateRow[];
    const fRow = financeRow(id);
    const finance = financeView(v, readings, s.on);
    const battery = batteryOf(v, s.homeRate);
    const charges = q.charges.all(id) as ChargeRow[];
    const fuel = q.fuel.all(id) as FuelRow[];
    const services = q.services.all(id) as ServiceRow[];
    const miles = annualMiles(readings, fRow, s.on, v.annual_miles).miles;
    const replacement = replacementView(v, dateRows, finance, miles, s.homeRate, setup, s.on);
    const keyDates = keyDatesOf(id, readings, s.on);
    const vehicle = toVehicle(v, s.known);
    return {
      ...vehicle,
      nextDates: keyDates.filter((d) => d.effectiveDate !== null).slice(0, 3),
      battery,
      // Tonight's charging plan is EV charging (Plus): on Free the vehicle record shows without it.
      tonight: isPlugIn(v.fuel) && entitled(app, 'vehicles.evCharging') ? planFor(v, battery, s.tariff) : null,
      keyDates,
      services: services.map(toService),
      odometer: odometer.map(toReading),
      mileage: mileageStats(readings, s.on),
      finance,
      replacement,
      candidates: (q.candidates.all(id) as CandidateRow[]).map((c) => toCandidate(c, replacement.current, s.homeRate, setup)),
      charges: charges.map(toCharge),
      charging: chargingStats(v, charges, readings, fRow, s.tariff, s.on),
      fuelLog: fuel.map(toFuel),
      assumptions: assumptionsOf(v, readings, fRow, setup, s.on),
      spending: spendingOf(charges, fuel, services, s.on),
      mot: motOf(v, dateRows, vehicle.dvla, s.on),
    };
  }

  const toService = (r: ServiceRow): VehicleServiceEntry => ({ id: r.id, vehicleId: r.vehicle_id, date: r.date, miles: r.miles, garage: r.garage, work: r.work, cost: r.cost, createdAt: r.created_at });
  const toReading = (r: OdometerRow): OdometerReading => ({ id: r.id, vehicleId: r.vehicle_id, date: r.date, miles: r.miles, note: r.note, createdAt: r.created_at });

  /* ────────────────────────────────── DVLA ────────────────────────────────── */

  const snapshotOf = (found: Extract<DvlaLookup, { ok: true }>): StoredDvlaSnapshot => ({
    // What may be filled into the car's details, so that it can be taken out again if the registration was wrong.
    gave: { make: found.make, colour: found.colour, year: found.year },
    taxStatus: found.taxStatus,
    taxDueDate: found.taxDueDate,
    motStatus: found.motStatus,
    motExpiryDate: found.motExpiryDate,
    firstRegistered: found.firstRegistered,
    checkedAt: state.now().toISOString(),
    typeApproval: found.typeApproval ?? null,
  });

  return {
    q,
    tz,
    today,
    adultIds,
    storedSetup,
    saveSetup,
    agileCache,
    saveAgile,
    tariff,
    setupView,
    prices,
    rows,
    row,
    readingsOf,
    likelyMiles,
    recordsOf,
    logsOf,
    keyDatesOf,
    toKeyDate,
    financeRow,
    financeView,
    batteryOf,
    planFor,
    chargingStats,
    fuelPerYear,
    summaries,
    summaryOf,
    shared,
    detail,
    toService,
    toReading,
    toCharge,
    toCandidate,
    toFuel,
    snapshotOf,
    spendingOf,
    fuelPrice,
    fuelFeedConfig,
    saveFuelFeedConfig,
    fuelCache,
    saveFuelCache,
    vehicleTypeOf,
    jurisdictionOf,
    chargerKwOf,
    efficiencyOf,
    parseDvla,
    homeRate: (): number | null => typicalHomeRate(tariff()),
    candidateView(vehicleId: string, candidateId: string): VehicleCandidate {
      const found = detail(vehicleId).candidates.find((c) => c.id === candidateId);
      if (!found) throw notFound('No such car on the shortlist');
      return found;
    },
  };
}

/** What a Home Assistant charging / plug sensor's state means. */
export function readChargingState(raw: string, entityId = ''): VehicleChargingState {
  const s = raw.trim().toLowerCase().replace(/[_-]+/g, ' ');
  // An on/off sensor about the plug or cable says "plugged in", not "charging".
  const plugSensor = /plug|cable|connect/.test(entityId.toLowerCase()) && !/charging/.test(entityId.toLowerCase());
  if (plugSensor && (s === 'on' || s === 'true')) return 'plugged-in';
  if (!s || s === 'unavailable' || s === 'unknown' || s === 'none') return 'unknown';
  if (s.includes('discharg')) return 'not-charging';
  if (/\bnot\b/.test(s) || s.includes('disconnect') || s.includes('unplug') || s === 'off' || s === 'false') return 'not-charging';
  if (s === 'on' || s === 'true' || s.includes('charging')) return 'charging';
  if (/plug|connect|schedul|done|complete|full|wait|ready|paus|suspend|finish|smart/.test(s)) return 'plugged-in';
  return 'not-charging';
}

export { CHARGE_EFFICIENCY };
