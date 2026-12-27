/**
 * Vehicles — API contract.
 * Owned by the vehicles module: its request/response types live in this file only.
 *
 * Everything here is for adults: children and wall displays get 403 from every route (the list
 * routes included), and signed-out callers 401. The web app never asks as a child.
 *
 * Money is in pounds unless a field says pence (unit rates are pence per kWh, as on a bill).
 * Distances are miles. Battery sizes are usable kWh.
 *
 *   GET    /api/vehicles[?includeArchived=1]          → VehicleSummary[]
 *   GET    /api/vehicles/summary                      → VehicleSummary[]   (current vehicles only; for Today and Ember)
 *   POST   /api/vehicles            (VehicleInput)    → VehicleDetail
 *   GET    /api/vehicles/:id                          → VehicleDetail
 *   PATCH  /api/vehicles/:id        (Partial<VehicleInput>) → VehicleDetail
 *   DELETE /api/vehicles/:id                          → { ok: true }
 *   PUT    /api/vehicles/:id/battery (VehicleBatteryInput)  → VehicleDetail   (battery level typed in by hand)
 *   GET    /api/vehicles/:id/plan[?current=&target=&readyBy=HH:mm] → ChargePlan  (a "what if" without saving anything)
 *
 *   POST   /api/vehicles/:id/dates  (VehicleKeyDateInput)    → VehicleKeyDate
 *   PATCH  /api/vehicles/:id/dates/:dateId            → VehicleKeyDate
 *   DELETE /api/vehicles/:id/dates/:dateId            → { ok: true }
 *   POST   /api/vehicles/:id/dates/:dateId/done (VehicleKeyDateDoneInput) → VehicleKeyDate   (rolls it on to the next date)
 *
 *   POST   /api/vehicles/:id/services (VehicleServiceInput)  → VehicleServiceEntry   · PATCH|DELETE …/services/:serviceId
 *   POST   /api/vehicles/:id/odometer (VehicleOdometerInput) → OdometerReading · DELETE …/odometer/:readingId
 *   PUT    /api/vehicles/:id/finance  (VehicleFinanceInput)  → VehicleDetail  · DELETE …/finance → VehicleDetail
 *   PUT    /api/vehicles/:id/replacement (VehicleReplacementInput) → VehicleDetail
 *   POST   /api/vehicles/:id/candidates (VehicleCandidateInput) → VehicleCandidate   · PATCH|DELETE …/candidates/:candidateId
 *   POST   /api/vehicles/:id/charges  (ChargeInput)   → ChargeEntry    · PATCH|DELETE …/charges/:chargeId
 *
 *   GET    /api/vehicles/charging/setup               → ChargingSetup
 *   PUT    /api/vehicles/charging/setup (ChargingSetupInput) → ChargingSetup
 *   POST   /api/vehicles/charging/refresh             → ChargingSetup   (fetch half-hourly prices again; never fails)
 *   GET    /api/vehicles/charging/prices              → ChargePriceSlot[]     (now → the end of tomorrow, as far as known)
 *
 *   PUT    /api/vehicles/charging/fuel-feed (FuelFeedInput)  (admin) → ChargingSetup   (the optional forecourt-price feeds)
 *   POST   /api/vehicles/charging/fuel-feed/refresh  (admin) → ChargingSetup   (fetch forecourt prices now; never fails)
 *
 *   POST   /api/vehicles/:id/fuel (FuelInput)        → FuelEntry      · PATCH|DELETE …/fuel/:fuelId   (petrol/diesel log)
 *
 *   GET    /api/vehicles/dvla/status                  → DvlaStatus
 *   PUT    /api/vehicles/dvla/key   { apiKey }  (admin) → DvlaStatus   · DELETE /api/vehicles/dvla/key (admin) → DvlaStatus
 *   POST   /api/vehicles/dvla/lookup { registration } → DvlaLookup     (never fails: `ok: false` says why)
 *   POST   /api/vehicles/:id/dvla/refresh             → VehicleDetail  (422 with the reason when the lookup did not work;
 *                                                     429 `dvla_recently_checked` when an adult asks again within a day —
 *                                                     admins may always ask)
 *
 * Deleted vehicles and log entries (service history, charges, fuel, odometer readings) go to the
 * household's "Recently deleted" and can be put back from there.
 *
 * Files: owner types "vehicles.vehicle" (V5C, insurance certificate, finance agreement) and
 * "vehicles.service" (an invoice on a service-history entry), via the attachments feature.
 */
import type { ID, IsoDate, IsoDateTime } from './index.js';

export type VehicleFuel = 'electric' | 'petrol' | 'diesel' | 'hybrid' | 'plug-in-hybrid';

/** What sort of vehicle it is, for the MOT rules. A light van is a goods vehicle up to 3,500 kg. */
export type VehicleType = 'car' | 'van' | 'motorcycle' | 'motorhome' | 'other';

/** Where the vehicle is registered and tested: Great Britain (DVSA) or Northern Ireland (DVA). */
export type MotJurisdiction = 'gb' | 'ni';

/**
 * Names of the car's sensors in Home Assistant ("sensor.polestar_battery_charge_level"). Empty = not used.
 * Only `sensor.` and `binary_sensor.` names are accepted, and only an admin may change them (403 otherwise).
 */
export interface VehicleSensors {
  battery: string;
  /** Charging state or "plugged in" sensor. */
  charging: string;
  range: string;
  /** The charger's power sensor (optional). */
  chargerPower: string;
}

/** What DVLA said the last time it was asked. */
export interface DvlaSnapshot {
  taxStatus: string | null;
  taxDueDate: IsoDate | null;
  motStatus: string | null;
  motExpiryDate: IsoDate | null;
  /** "2023-06" */
  firstRegistered: string | null;
  checkedAt: IsoDateTime;
  /** DVLA's type approval category ("M1" car, "N1" light van, "L3" motorcycle), when it gave one. */
  typeApproval?: string | null;
}

/** How the DVLA look-ups for one vehicle are going. */
export interface VehicleDvlaCheck {
  /** The last look-up that worked (the same as `dvla.checkedAt`). */
  lastSuccessAt: IsoDateTime | null;
  /** The last look-up that did not work, when it is more recent than the last success. */
  lastFailureAt: IsoDateTime | null;
  /** Why it did not work, in plain words. */
  problem: string | null;
  /** What DVLA said is more than a fortnight old, or the last look-up failed. */
  stale: boolean;
  /** When an adult may ask again by hand (at most once a day; admins may always ask). Null = now. */
  nextManualCheckAt: IsoDateTime | null;
}

export interface Vehicle {
  id: ID;
  nickname: string;
  /** Upper case, no spaces: "AB12CDE". Empty when not given. */
  registration: string;
  make: string;
  model: string;
  year: number | null;
  colour: string;
  fuel: VehicleFuel;
  /** Main driver(s). */
  driverIds: ID[];
  /** Usable battery, kWh (cars that plug in). */
  batteryKwh: number | null;
  /** Miles per kWh. */
  milesPerKwh: number | null;
  /** Home charger power, kW. */
  chargerKw: number | null;
  /** Miles per gallon (cars with an engine). */
  mpg: number | null;
  /** Charge to this percentage by default. */
  targetPercent: number;
  /** "HH:mm" the car should be ready by. */
  readyBy: string;
  sensors: VehicleSensors;
  /** What the car is worth now, when the family has typed in a valuation. */
  currentValue: number | null;
  valuedOn: IsoDate | null;
  notes: string;
  /** Sold or gone: kept for the record, no reminders or costs. */
  archived: boolean;
  dvla: DvlaSnapshot | null;
  createdAt: IsoDateTime;
  /** For the MOT rules. Default "car" (DVLA's type approval fills it in when it was not chosen). */
  vehicleType: VehicleType;
  /** Default Great Britain, or Northern Ireland for an NI-style registration. */
  jurisdiction: MotJurisdiction;
  /** First registered: "2023-06-14" from the V5C, or "2023-06" as DVLA gives it. */
  firstRegistered: string | null;
  /** Miles a year the family expects; null = work it out from the mileage log. */
  annualMiles: number | null;
  /** Share of the electricity lost while charging, per cent; null = the household figure (10% unless changed). */
  chargingLossPercent: number | null;
  dvlaCheck: VehicleDvlaCheck;
}

export type VehicleInput = Partial<
  Pick<
    Vehicle,
    | 'registration'
    | 'make'
    | 'model'
    | 'year'
    | 'colour'
    | 'fuel'
    | 'driverIds'
    | 'batteryKwh'
    | 'milesPerKwh'
    | 'chargerKw'
    | 'mpg'
    | 'targetPercent'
    | 'readyBy'
    | 'currentValue'
    | 'valuedOn'
    | 'notes'
    | 'archived'
    | 'vehicleType'
    | 'jurisdiction'
    | 'firstRegistered'
    | 'annualMiles'
    | 'chargingLossPercent'
  >
> & {
  nickname: string;
  sensors?: Partial<VehicleSensors>;
  /** When creating: key dates to add straight away (from a DVLA look-up). */
  motDue?: IsoDate | null;
  taxDue?: IsoDate | null;
};

/* ───────────────────────────── Battery & charging status ───────────────────────────── */

export type VehicleChargingState = 'charging' | 'plugged-in' | 'not-charging' | 'unknown';

export interface VehicleBatteryStatus {
  /** Where the figures came from. */
  source: 'home-assistant' | 'manual' | 'none';
  percent: number | null;
  rangeMiles: number | null;
  /** True when the range was worked out from the battery size rather than read from the car. */
  rangeEstimated: boolean;
  charging: VehicleChargingState;
  /** Live charger power, when a sensor reports it. */
  chargerPowerKw: number | null;
  updatedAt: IsoDateTime | null;
  /** A hand-typed level that is more than a day and a half old. */
  stale: boolean;
  /** "not-set-up": no sensor names entered; "not-connected": Home Assistant is not linked or not answering; "no-reading": linked but the sensors gave nothing. */
  homeAssistant: 'not-set-up' | 'not-connected' | 'no-reading' | 'ok';
  /** Getting from here to the usual target. Null when the level is unknown or already there. */
  toTarget: { targetPercent: number; energyKwh: number; hours: number; cost: number | null } | null;
}

export interface VehicleBatteryInput {
  /** 0–100; null forgets the hand-typed level. */
  percent: number | null;
  charging?: VehicleChargingState;
}

/** One stretch of time at one price. */
export interface ChargePriceSlot {
  from: IsoDateTime;
  to: IsoDateTime;
  /** Pence per kWh including VAT. */
  rate: number;
  /** True when the real price is not published yet and a stand-in was used. */
  estimated: boolean;
}

export interface ChargeWindow {
  start: IsoDateTime;
  end: IsoDateTime;
  /** "01:30" / "05:00" in household time. */
  startLabel: string;
  endLabel: string;
  /** Pounds. */
  cost: number;
  /** Average pence per kWh over the window. */
  averageRate: number;
}

/**
 * The cheapest time to charge between now and the "ready by" time.
 * `status`: "plan" (worked out from the known battery level), "typical" (battery level not known:
 * a typical 30% → target top-up), "no-need" (already at the target), "no-prices" (no electricity
 * price entered yet), "not-plug-in" (the car does not plug in or has no battery size).
 */
export interface ChargePlan {
  vehicleId: ID;
  status: 'plan' | 'typical' | 'no-need' | 'no-prices' | 'not-plug-in';
  /** One plain line: "Plug in tonight. Cheapest: 01:30–05:00, about £2.10". */
  headline: string;
  detail: string | null;
  currentPercent: number | null;
  targetPercent: number;
  /** Energy drawn from the wall (includes charging losses), kWh. */
  energyKwh: number;
  hours: number;
  readyBy: IsoDateTime | null;
  window: ChargeWindow | null;
  /** What the same charge would cost starting straight away, pounds. */
  costNow: number | null;
  /** costNow − window.cost, pounds (0 on a flat rate). */
  saving: number | null;
  /** It cannot finish by the ready-by time even starting now. */
  finishesLate: boolean;
  /** Some of the prices used were stand-ins (tomorrow's half-hourly prices come out after 4pm). */
  pricesEstimated: boolean;
  /** The price is the same whenever you charge. */
  flatRate: boolean;
  /**
   * The battery reading the plan rests on: "live" (from the car), "recent" (typed in lately),
   * "stale" (typed in too long ago to trust, so a typical top-up is assumed) or "missing".
   * Absent on a "what if" with a level given.
   */
  reading?: 'live' | 'recent' | 'stale' | 'missing';
  /** One plain sentence about a stale or missing reading. */
  readingNote?: string | null;
}

/* ───────────────────────────────── Key dates ───────────────────────────────── */

export type VehicleKeyDateKind = 'mot' | 'tax' | 'insurance' | 'service' | 'breakdown' | 'warranty' | 'battery-warranty' | 'custom';

export interface VehicleKeyDate {
  id: ID;
  vehicleId: ID;
  kind: VehicleKeyDateKind;
  /** "MOT", "Road tax", or the family's own words for a custom date. */
  title: string;
  dueDate: IsoDate | null;
  /** How often it comes round; null = once. */
  repeatMonths: number | null;
  provider: string;
  policyNumber: string;
  cost: number | null;
  costPeriod: 'year' | 'month';
  /** Servicing by mileage: "every 18,000 miles". */
  intervalMiles: number | null;
  lastDoneDate: IsoDate | null;
  lastDoneMiles: number | null;
  remindDaysBefore: number[];
  notes: string;
  /**
   * Where the date came from: "dvla" (a DVLA look-up), "calculated" (an MOT worked out from the
   * first registration and the rules), "manual" (entered by the family).
   */
  source: 'manual' | 'dvla' | 'calculated';
  /** Odometer reading at which it falls due (lastDoneMiles + intervalMiles). */
  dueMiles: number | null;
  milesLeft: number | null;
  /** When the mileage is likely to be reached, from the mileage log. */
  dateByMiles: IsoDate | null;
  /** Whichever comes first of `dueDate` and `dateByMiles`. */
  effectiveDate: IsoDate | null;
  daysLeft: number | null;
  status: 'overdue' | 'due-soon' | 'ok' | 'unknown';
  /** Only in the answer to "done": the mileage did not fit the mileage log, so it was not added there. */
  readingNotLogged?: boolean;
}

export type VehicleKeyDateInput = Partial<
  Pick<VehicleKeyDate, 'title' | 'dueDate' | 'repeatMonths' | 'provider' | 'policyNumber' | 'cost' | 'costPeriod' | 'intervalMiles' | 'lastDoneDate' | 'lastDoneMiles' | 'remindDaysBefore' | 'notes'>
> & { kind: VehicleKeyDateKind };

export interface VehicleKeyDateDoneInput {
  /** The person has been asked "is this right?" about the mileage (422 `check_reading`) and said yes. */
  confirmed?: boolean;
  /**
   * The due date shown when "done" was tapped. When it no longer matches (someone else marked it
   * done first) the server answers 409 `already_done` and changes nothing. Leave out to skip the check.
   */
  dueDate?: IsoDate | null;
  /** When it was done (default today). */
  doneOn?: IsoDate;
  /** Odometer at the time (servicing). */
  miles?: number | null;
  /** What it cost this time; becomes the figure for next time. */
  cost?: number | null;
  /** The next date, when it is not simply `repeatMonths` on. */
  nextDate?: IsoDate | null;
  /** Servicing: also add a line to the service history. */
  garage?: string;
  work?: string;
  /** Who it is with now (insurance, breakdown cover…), when that changed at renewal. */
  provider?: string;
}

export interface VehicleServiceEntry {
  id: ID;
  vehicleId: ID;
  date: IsoDate;
  miles: number | null;
  garage: string;
  work: string;
  cost: number | null;
  createdAt: IsoDateTime;
  /** Only in the answer to a save: the mileage did not fit the mileage log, so it was not added there. */
  readingNotLogged?: boolean;
}
export type VehicleServiceInput = Partial<Pick<VehicleServiceEntry, 'miles' | 'garage' | 'work' | 'cost'>> & {
  date: IsoDate;
  /** The person has been asked "is this right?" about the mileage (409 `check_reading`) and said yes. */
  confirmed?: boolean;
};

/* ────────────────────────────────── Mileage ────────────────────────────────── */

export interface OdometerReading {
  id: ID;
  vehicleId: ID;
  date: IsoDate;
  miles: number;
  note: string;
  createdAt: IsoDateTime;
}
export interface VehicleOdometerInput {
  miles: number;
  /** Default today. */
  date?: IsoDate;
  note?: string;
  /** Yes, a reading far above the last one is right (otherwise 409 `check_reading` asks). */
  confirmed?: boolean;
}

export interface VehicleMileageStats {
  latest: { date: IsoDate; miles: number } | null;
  /** Where the odometer probably is today. */
  estimatedNow: number | null;
  milesPerDay: number | null;
  /** Miles a year at the recent rate. */
  projectedAnnual: number | null;
  /** True when it rests on less than a month of readings. */
  rough: boolean;
  /** The last 12 calendar months, oldest first. `miles` is null for months before the first reading. */
  months: { month: string; miles: number | null }[];
  years: { year: number; miles: number }[];
}

/* ────────────────────────────────── Finance ────────────────────────────────── */

export type VehicleFinanceType = 'pcp' | 'hp' | 'lease' | 'loan';

export interface VehicleFinance {
  type: VehicleFinanceType;
  lender: string;
  agreementNumber: string;
  startDate: IsoDate;
  termMonths: number;
  monthlyPayment: number;
  /** Day of the month the payment goes out (1–31). The first payment is the first such day after the start date. */
  paymentDay: number;
  deposit: number | null;
  /** Percent. */
  apr: number | null;
  /** Optional final payment (PCP: the guaranteed future value). */
  balloon: number | null;
  /** Miles a year allowed by the agreement. */
  annualMileage: number | null;
  excessPencePerMile: number | null;
  /** Odometer when the agreement started (default 0). */
  startMiles: number | null;
  notes: string;
}
export type VehicleFinanceInput = Pick<VehicleFinance, 'type' | 'startDate' | 'termMonths' | 'monthlyPayment'> & Partial<Omit<VehicleFinance, 'type' | 'startDate' | 'termMonths' | 'monthlyPayment'>>;

export interface VehicleFinanceMileage {
  /** Odometer reading the agreement allows by the end. */
  allowedAtEnd: number;
  /** Odometer reading the agreement allows by today (pro rata). */
  allowedByNow: number;
  /** Likely odometer at the end, from the mileage log; null without enough readings. */
  projectedAtEnd: number | null;
  /** Miles over (0 when under); null when it cannot be projected. */
  excessMiles: number | null;
  /** Pounds. */
  excessCharge: number | null;
}

export interface VehicleFinanceOption {
  key: 'keep' | 'hand-back' | 'part-exchange';
  title: string;
  body: string;
}

export interface VehicleFinanceView extends VehicleFinance {
  paymentsMade: number;
  paymentsRemaining: number;
  nextPaymentDate: IsoDate | null;
  /** The last monthly payment; a PCP's final payment falls due then too. */
  endDate: IsoDate;
  daysToEnd: number;
  /** Deposit plus the monthly payments so far. */
  paidSoFar: number;
  /** Monthly payments still to come (not counting an optional final payment). */
  remainingToPay: number;
  /** Deposit + every monthly payment (+ the final payment, for the "keep it" total). */
  totalPayable: number;
  mileage: VehicleFinanceMileage | null;
  /** Valuation − final payment, when both are known (PCP). */
  equity: number | null;
  /** PCP only: the three choices at the end, in plain words. */
  options: VehicleFinanceOption[];
}

/** The line shown on cards. */
export interface VehicleFinanceHeadline {
  type: VehicleFinanceType;
  lender: string;
  monthlyPayment: number;
  paymentsRemaining: number;
  nextPaymentDate: IsoDate | null;
  endDate: IsoDate;
  daysToEnd: number;
  balloon: number | null;
}

/* ───────────────────────────── Replacement planning ───────────────────────────── */

export interface VehicleReplacementPlan {
  /** When the family expects to replace it; null = follow the finance end date. */
  replaceOn: IsoDate | null;
  /** Budget or deposit target, pounds. */
  budget: number | null;
  savedSoFar: number | null;
  notes: string;
}
export type VehicleReplacementInput = Partial<VehicleReplacementPlan>;

export interface VehicleRunningCosts {
  /** Miles a year the figures assume. */
  annualMiles: number;
  financePerYear: number | null;
  /** Electricity or fuel. */
  energyPerYear: number | null;
  taxPerYear: number | null;
  insurancePerYear: number | null;
  /** The sum of whatever is known. */
  totalPerYear: number;
}

export interface VehicleReplacementView extends VehicleReplacementPlan {
  /** `replaceOn`, or the finance end date. */
  targetDate: IsoDate | null;
  dateFromFinance: boolean;
  monthsLeft: number | null;
  /** budget − savedSoFar (never negative). */
  stillToSave: number | null;
  /** Pounds a month to get there in time. */
  monthlySaving: number | null;
  /** What this vehicle costs to run now. */
  current: VehicleRunningCosts;
}

export interface VehicleCandidate {
  id: ID;
  vehicleId: ID;
  name: string;
  link: string;
  price: number | null;
  rangeMiles: number | null;
  fuel: VehicleFuel;
  monthlyFinance: number | null;
  milesPerKwh: number | null;
  mpg: number | null;
  taxPerYear: number | null;
  insurancePerYear: number | null;
  notes: string;
  pros: string;
  cons: string;
  createdAt: IsoDateTime;
  running: VehicleRunningCosts;
  /** running.totalPerYear − the current vehicle's (negative = cheaper to run). */
  differencePerYear: number;
}
export type VehicleCandidateInput = Partial<Omit<VehicleCandidate, 'id' | 'vehicleId' | 'createdAt' | 'running' | 'differencePerYear' | 'name'>> & { name: string };

/* ───────────────────────────── Charging costs & log ───────────────────────────── */

export type ChargingTariffMode = 'standard' | 'overnight' | 'agile';

/** Petrol and diesel prices: the family's own figures, or the average from forecourt price feeds. */
export type FuelPriceMode = 'manual' | 'feed';

/** One fuel price as used for the running costs. */
export interface FuelPriceFigure {
  /** Pence per litre. */
  pence: number;
  /** "manual" typed in, "feed" from forecourt prices, "default" Homewick's starting figure. */
  source: 'manual' | 'feed' | 'default';
  /** When the figure was typed in or fetched. */
  updatedAt: IsoDateTime | null;
}

/**
 * The optional forecourt price feeds (the CMA's interim fuel-price scheme: each retailer publishes
 * a JSON file of its sites with `prices: { E10, E5, B7, SDV }` in pence). Switched on by an admin.
 */
export interface FuelFeedStatus {
  /** Forecourt feeds can be read from here (not on Homewick Cloud, unless they were set up before). */
  offered?: boolean;
  enabled: boolean;
  /** The feed addresses. Only admins are sent them; everyone else gets []. */
  urls: string[];
  /** Sites within this many miles of home count as "near home". */
  radiusMiles: number;
  fetchedAt: IsoDateTime | null;
  attemptedAt: IsoDateTime | null;
  /** A plain sentence when the last fetch did not work. */
  problem: string | null;
  /** Not before this time after failures (backing off). */
  nextTryAt: IsoDateTime | null;
  /** Never yet checked against the real feeds: the UI says "not yet checked". */
  verified: boolean;
  /** The averages from the last good fetch. */
  averages: { petrol: number | null; diesel: number | null; stations: number; area: 'near-home' | 'national' } | null;
}

export interface FuelFeedInput {
  enabled: boolean;
  urls?: string[];
  radiusMiles?: number;
}
/** "Electricity for charging": one set-up for the household. */
export interface ChargingSetup {
  mode: ChargingTariffMode;
  /** Pence per kWh, typed in. Null = use the rate from the household's energy tariff, when there is one. */
  standardRate: number | null;
  /** The household energy tariff's unit rate, when the renewals module has one. */
  householdRate: number | null;
  /** The standard rate actually used (typed in, else the household's). */
  effectiveStandardRate: number | null;
  /** Cheaper overnight window ("HH:mm"); may cross midnight. */
  offPeakStart: string;
  offPeakEnd: string;
  offPeakRate: number | null;
  /** Octopus Agile region letter, "A"–"P". */
  agileRegion: string | null;
  /** Tell the adults each evening when tonight's cheapest window is. */
  eveningNotify: boolean;
  eveningNotifyTime: string;
  /** Nudge when the battery is low and the car is not plugged in (needs Home Assistant). */
  lowBatteryNudge: boolean;
  lowBatteryPercent: number;
  /** Pence per litre, for comparing running costs (the family's own figures). */
  petrolPence: number;
  dieselPence: number;
  /**
   * Whose standard rate to use: "household" (the energy tariff under Renewals & bills, falling back to
   * `standardRate`) or "own" (`standardRate`, falling back to the household's).
   */
  rateSource: 'household' | 'own';
  /** An optional dearer peak window on a time-of-use tariff ("HH:mm"); `peakRate` null = none. */
  peakStart: string;
  peakEnd: string;
  peakRate: number | null;
  /** The home charger's power, kW: the starting figure for each car (7.4 unless changed). */
  homeChargerKw: number;
  /** Share of the electricity lost while charging, per cent (10 unless changed); a car may have its own. */
  chargingLossPercent: number;
  /** Petrol and diesel: the figures in use, where they came from and when. */
  fuelPriceMode: FuelPriceMode;
  fuelPrices: { petrol: FuelPriceFigure; diesel: FuelPriceFigure };
  fuelFeed: FuelFeedStatus;
  regions: { code: string; name: string }[];
  agile: {
    /** "AGILE-24-10-01" */
    product: string | null;
    fetchedAt: IsoDateTime | null;
    /** Prices are known up to here. */
    knownUntil: IsoDateTime | null;
    /** A plain sentence when prices could not be fetched. */
    problem: string | null;
  };
  /** True when there is enough here to cost a charge. */
  ready: boolean;
}

export type ChargingSetupInput = Partial<
  Pick<
    ChargingSetup,
    | 'mode'
    | 'standardRate'
    | 'offPeakStart'
    | 'offPeakEnd'
    | 'offPeakRate'
    | 'agileRegion'
    | 'eveningNotify'
    | 'eveningNotifyTime'
    | 'lowBatteryNudge'
    | 'lowBatteryPercent'
    | 'petrolPence'
    | 'dieselPence'
    | 'rateSource'
    | 'peakStart'
    | 'peakEnd'
    | 'peakRate'
    | 'homeChargerKw'
    | 'chargingLossPercent'
    | 'fuelPriceMode'
  >
>;

export interface ChargeEntry {
  id: ID;
  vehicleId: ID;
  date: IsoDate;
  kwh: number;
  /** Pounds. */
  cost: number | null;
  /** True when Homewick worked the cost out from the home rate. */
  costEstimated: boolean;
  location: 'home' | 'public';
  note: string;
  createdAt: IsoDateTime;
}
/** `confirmed`: yes, a charge bigger than the battery is right (otherwise 409 `check_charge` asks). */
export type ChargeInput = Partial<Pick<ChargeEntry, 'date' | 'cost' | 'location' | 'note'>> & { kwh: number; confirmed?: boolean };

/** A fill-up of petrol or diesel: what was actually spent. */
export interface FuelEntry {
  id: ID;
  vehicleId: ID;
  date: IsoDate;
  /** Pounds. */
  cost: number;
  litres: number | null;
  /** cost ÷ litres, when both are known. */
  pencePerLitre: number | null;
  note: string;
  createdAt: IsoDateTime;
}
export type FuelInput = Partial<Pick<FuelEntry, 'date' | 'litres' | 'note'>> & { cost: number };

export interface ChargingStats {
  /** The pence per kWh a planned home charge usually gets. */
  homeRate: number | null;
  /** Pence per mile on home charging. */
  costPerMile: number | null;
  weeklyMiles: number;
  /** Pounds for a typical week's driving. */
  weeklyCost: number | null;
  /** Newest first. */
  months: { month: string; sessions: number; kwh: number; cost: number; homeCost: number; publicCost: number }[];
  /** Average monthly home-charging cost from the log (or estimated from mileage when there is no log). */
  averageMonthlyHomeCost: number | null;
  averageFromLog: boolean;
}

/* ─────────────────────────────────── DVLA ─────────────────────────────────── */

export interface DvlaStatus {
  /** Whether a DVLA key has been saved. The key itself is never returned. */
  configured: boolean;
}

export type DvlaFailure = 'no-key' | 'bad-registration' | 'not-found' | 'key-rejected' | 'busy' | 'unavailable';

export type DvlaLookup =
  | {
      ok: true;
      registration: string;
      make: string;
      colour: string;
      fuel: VehicleFuel | null;
      year: number | null;
      taxStatus: string | null;
      taxDueDate: IsoDate | null;
      motStatus: string | null;
      motExpiryDate: IsoDate | null;
      firstRegistered: string | null;
      /** For a car too new to have had an MOT: three years after first registration (the month is known, the day is not). */
      firstMotEstimate: IsoDate | null;
      /** DVLA's type approval category, e.g. "M1". */
      typeApproval?: string | null;
      /** What that suggests the vehicle is, for the MOT rules. */
      vehicleType?: VehicleType | null;
    }
  | { ok: false; reason: DvlaFailure; message: string };

/* ───────────────────────────────── Views ───────────────────────────────── */

export interface VehicleSummary extends Vehicle {
  /** The soonest few key dates that have a date. */
  nextDates: VehicleKeyDate[];
  /** Null for cars that do not plug in. */
  battery: VehicleBatteryStatus | null;
  /** Tonight's charging plan; null for cars that do not plug in. */
  tonight: ChargePlan | null;
  finance: VehicleFinanceHeadline | null;
  mileage: { latestMiles: number; latestDate: IsoDate; projectedAnnual: number | null } | null;
}

/** Where a figure used in the estimates came from. */
export type EstimateSource = 'vehicle' | 'household' | 'household-tariff' | 'mileage-log' | 'finance' | 'fuel-feed' | 'manual' | 'default';

export interface VehicleAssumption {
  value: number;
  source: EstimateSource;
  /** "From your mileage log", "Homewick's usual figure", "From your energy tariff". */
  label: string;
}

/** The figures behind every estimate for this vehicle, and where each came from. Null where it does not apply. */
export interface VehicleAssumptions {
  annualMiles: VehicleAssumption;
  milesPerKwh: VehicleAssumption | null;
  mpg: VehicleAssumption | null;
  chargerKw: VehicleAssumption | null;
  chargingLossPercent: VehicleAssumption | null;
  /** Pence per kWh a home charge usually gets. */
  electricityPence: VehicleAssumption | null;
  /** Pence per litre. */
  fuelPence: VehicleAssumption | null;
}

/** What was actually spent on the vehicle, from what has been logged (never an estimate). Pounds. */
export interface VehicleActualSpending {
  /** The 12 months up to today. */
  from: IsoDate;
  to: IsoDate;
  fuel: number;
  charging: number;
  /** Services, MOTs and repairs from the service history. */
  servicing: number;
  total: number;
  /** How many logged entries it rests on. */
  entries: number;
}

/** The MOT, the rule that applies and where the date came from. */
export interface VehicleMotInfo {
  /** "dvla" From DVLA · "calculated" Worked out from first registration · "manual" Entered by you · "none" no date yet. */
  basis: 'dvla' | 'calculated' | 'manual' | 'none';
  basisLabel: string | null;
  /** The MOT key date's due date, if there is one. */
  dueDate: IsoDate | null;
  /** The rule in plain words for this vehicle. */
  rule: string;
  /** The first MOT worked out from the first registration, when the rules allow it. */
  firstMotDue: IsoDate | null;
  /** 40 years old or more: may not need an MOT (conditions apply). */
  historic: boolean;
  /** Homewick is not sure for this kind of vehicle: check the official guidance. */
  checkGuidance: boolean;
  guidance: { label: string; url: string }[];
  /** What DVLA last said ("Valid", "Not valid", "No details held by DVLA"). */
  dvlaStatus: string | null;
}

export interface VehicleDetail extends Omit<VehicleSummary, 'finance' | 'mileage'> {
  keyDates: VehicleKeyDate[];
  /** Newest first. */
  services: VehicleServiceEntry[];
  /** Newest first. */
  odometer: OdometerReading[];
  mileage: VehicleMileageStats;
  finance: VehicleFinanceView | null;
  replacement: VehicleReplacementView;
  candidates: VehicleCandidate[];
  /** Newest first. */
  charges: ChargeEntry[];
  charging: ChargingStats | null;
  /** Newest first (petrol, diesel and hybrid cars). */
  fuelLog: FuelEntry[];
  assumptions: VehicleAssumptions;
  /** What was actually spent in the last 12 months, from the logs. */
  spending: VehicleActualSpending;
  mot: VehicleMotInfo;
  /** Only in the reply to a DVLA check: what was cleared, in words, because the new registration is another car. */
  dvlaCleared?: string;
}
