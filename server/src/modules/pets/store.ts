/**
 * Reading side of the pets module: rows → the shapes in `@homewick/shared` (pets.ts), filtered for
 * whoever is asking, plus the registry providers (agenda, costs). Writes live in routes.ts.
 */
import type { FastifyInstance } from 'fastify';
import type {
  AgendaItem,
  CostFrequency,
  CostItem,
  ID,
  IsoDate,
  Pet,
  PetAppointment,
  PetCost,
  PetCostKind,
  PetDose,
  PetDoseDue,
  PetFeed,
  PetHealthNote,
  PetHealthType,
  PetInsurance,
  PetMeal,
  PetMedSchedule,
  PetMedStatus,
  PetMedication,
  PetProfile,
  PetRecord,
  PetRecordKind,
  PetSex,
  PetSpecies,
  PetWalk,
  PetWalkDue,
  PetWalkRotaEntry,
  PetWalkSlot,
  PetWalkStats,
  PetWalkWeek,
  PetWeight,
  PetsToday,
  SessionRole,
} from '@homewick/shared';
import { addDays, byOwner, localDate, localTime, notFound, weekday } from '../../core/util.js';
import {
  SPECIES,
  ageText,
  birthdaysBetween,
  CHILD_BACKDATE_DAYS,
  daysBetween,
  dueDatesBetween,
  feedState,
  gbp,
  inCourse,
  listText,
  nextAllowedAt,
  nextDueDate,
  rollYearly,
  timedDoseState,
  walkState,
  walkStreak,
  weightTrend,
  type DoseLimits,
} from './logic.js';
import { nextOccurrence } from '../money/maths.js';

/* ─────────────────────────────────── Rows ─────────────────────────────────── */

export interface PetRow {
  id: string;
  name: string;
  species: string;
  breed: string;
  date_of_birth: string | null;
  sex: string;
  neutered: number | null;
  markings: string;
  emoji: string;
  color: string;
  microchip: string;
  vet_name: string;
  vet_phone: string;
  vet_address: string;
  notes: string;
  walks: number;
  child_feed: number;
  child_walk: number;
  child_medicate: number;
  /** JSON array of the children allowed to record this pet's medicine. */
  medicate_ids: string;
  archived: number;
  created_at: string;
}
export interface MealRow {
  id: string;
  pet_id: string;
  name: string;
  time: string;
  food: string;
  amount: string;
  active: number;
  created_at: string;
}
export interface FeedRow {
  id: string;
  meal_id: string;
  pet_id: string;
  date: string;
  fed_by: string | null;
  fed_at: string;
  via_display: number;
}
export interface MedRow {
  id: string;
  pet_id: string;
  name: string;
  dose: string;
  instructions: string;
  schedule: string;
  times: string;
  interval_days: number | null;
  interval_months: number | null;
  start_date: string;
  end_date: string | null;
  giver_id: string | null;
  stock: number | null;
  low_stock_at: number | null;
  max_per_day: number | null;
  min_hours_between: number | null;
  unit: string;
  dose_quantity: number | null;
  max_per_dose: number | null;
  max_doses: number | null;
  max_doses_hours: number | null;
  active: number;
  created_at: string;
}
export interface DoseRow {
  id: string;
  med_id: string;
  pet_id: string;
  date: string;
  /** Uniqueness key: "HH:mm" or '' for the one record of a scheduled dose; something unique for anything else. */
  slot: string;
  /** The "HH:mm" a daily dose was for. */
  slot_time: string | null;
  given_by: string | null;
  /** Who gave it, kept after they leave (no foreign key). */
  given_by_member: string | null;
  /** Who ticked it (null when that is not recorded). */
  recorded_by: string | null;
  given_at: string;
  recorded_at: string | null;
  quantity: number | null;
  note: string;
  took_stock: number;
  status: string;
  override: number;
  corrects: string | null;
  replaced_by: string | null;
  changed_at: string | null;
  changed_by: string | null;
  change_reason: string;
}
export interface AppointmentRow {
  id: string;
  pet_id: string;
  date: string;
  time: string | null;
  reason: string;
  vet: string;
  notes: string;
  done: number;
  outcome: string;
  cost: number | null;
  follow_up_date: string | null;
  follow_up_of: string | null;
  event_id: string | null;
  created_at: string;
}
export interface RecordRow {
  id: string;
  pet_id: string;
  kind: string;
  name: string;
  date_given: string;
  next_due: string | null;
  vet: string;
  batch: string;
  notes: string;
  created_at: string;
}
export interface InsuranceRow {
  id: string;
  pet_id: string;
  provider: string;
  policy_number: string;
  renewal_date: string | null;
  price: number | null;
  price_period: string;
  excess: number | null;
  claims_phone: string;
  cover: string;
  notes: string;
  created_at: string;
}
export interface CostRow {
  id: string;
  pet_id: string;
  kind: string;
  label: string;
  amount: number;
  frequency: string;
  next_due: string | null;
  notes: string;
  created_at: string;
}
export interface WeightRow {
  id: string;
  pet_id: string;
  date: string;
  kg: number;
  note: string;
  created_at: string;
}
export interface HealthRow {
  id: string;
  pet_id: string;
  date: string;
  type: string;
  title: string;
  notes: string;
  created_at: string;
}
export interface SlotRow {
  id: string;
  name: string;
  time: string;
}
export interface RotaRow {
  pet_id: string;
  weekday: number;
  slot_id: string;
  /** Null once the member it named has left: the walk stays planned, with nobody on it yet. */
  member_id: string | null;
}
export interface SwapRow {
  pet_id: string;
  date: string;
  slot_id: string;
  member_id: string | null;
}
export interface WalkRow {
  id: string;
  pet_id: string;
  date: string;
  slot_id: string | null;
  walked_by: string | null;
  walked_at: string;
  minutes: number | null;
  note: string;
  via_display: number;
}

/* ───────────────────────────────── Viewer ─────────────────────────────────── */

export interface Viewer {
  role: SessionRole;
  memberId: ID | null;
}
export const isAdultViewer = (v: Viewer): boolean => v.role === 'admin' || v.role === 'adult';
/** Wall displays hang in the hallway: no notes, no microchip number, no vet address. */
const isDisplay = (v: Viewer): boolean => v.role === 'display';
/** For jobs and providers, which see everything. */
export const SYSTEM_VIEWER: Viewer = { role: 'admin', memberId: null };

export type TickKind = 'feed' | 'walk' | 'medicate';

/** The children a grown-up has allowed by name to record this pet's medicine. */
export function medicateIds(pet: Pick<PetRow, 'child_medicate' | 'medicate_ids'>): ID[] {
  if (pet.child_medicate !== 1) return [];
  try {
    const v: unknown = JSON.parse(pet.medicate_ids ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** May this viewer tick this kind of thing off for this pet? (Not: may they undo someone else's tick.) */
export function mayTick(viewer: Viewer, pet: PetRow, kind: TickKind): boolean {
  if (isAdultViewer(viewer)) return true;
  // Medicine: only a child a grown-up has named, never the wall display (it would need the step-up PIN).
  if (kind === 'medicate') return viewer.role === 'child' && viewer.memberId !== null && medicateIds(pet).includes(viewer.memberId);
  return kind === 'feed' ? pet.child_feed === 1 : pet.child_walk === 1;
}

/**
 * May this viewer take a tick back? Grown-ups any. A child only while they may still record this pet's medicine, and
 * only a dose from today or yesterday that they gave and ticked themself, not one a grown-up has corrected.
 */
export function mayTakeBackDose(viewer: Viewer, pet: PetRow, dose: Pick<DoseRow, 'given_by' | 'recorded_by' | 'date' | 'corrects'>, today: IsoDate): boolean {
  if (isAdultViewer(viewer)) return true;
  if (!mayTick(viewer, pet, 'medicate')) return false;
  return dose.given_by === viewer.memberId && (dose.recorded_by ?? dose.given_by) === viewer.memberId && !dose.corrects && dose.date >= addDays(today, -CHILD_BACKDATE_DAYS);
}

/** May this viewer change or undo this walk? Only grown-ups for one from before yesterday. */
export const mayChangeWalk = (viewer: Viewer, walk: Pick<WalkRow, 'walked_by' | 'via_display' | 'date'>, today: IsoDate): boolean =>
  mayUndo(viewer, walk.walked_by, walk.via_display === 1) && (isAdultViewer(viewer) || walk.date >= addDays(today, -CHILD_BACKDATE_DAYS));

/** A dose that still counts (not voided, not replaced by a correction). */
export const doseCounts = (d: Pick<DoseRow, 'status'>): boolean => d.status === 'given';

/** The vet's limits on a medicine, as typed in by a grown-up. */
export const limitsOf = (m: Pick<MedRow, 'min_hours_between' | 'max_doses' | 'max_doses_hours'>): DoseLimits => ({
  minHoursBetween: m.min_hours_between,
  maxDoses: m.max_doses,
  maxDosesHours: m.max_doses_hours,
});
export const hasLimits = (m: Pick<MedRow, 'min_hours_between' | 'max_doses' | 'max_doses_hours' | 'max_per_dose'>): boolean =>
  Boolean(m.min_hours_between) || Boolean(m.max_doses && m.max_doses_hours) || m.max_per_dose !== null;

/** A visit within this many days of a follow-up date answers it (unless it is already done). */
export const FOLLOW_UP_WINDOW_DAYS = 7;

/**
 * Which appointment answers `a`'s follow-up: one booked as its follow-up, or failing that one still to
 * happen within a week either side of the follow-up date. `siblings` = the same pet's appointments.
 */
export function followUpAnswer(a: Pick<AppointmentRow, 'id' | 'follow_up_date'>, siblings: AppointmentRow[]): ID | null {
  if (!a.follow_up_date) return null;
  const booked = siblings.find((b) => b.id !== a.id && b.follow_up_of === a.id);
  if (booked) return booked.id;
  const near = siblings.find((b) => b.id !== a.id && b.done !== 1 && Math.abs(daysBetween(a.follow_up_date!, b.date)) <= FOLLOW_UP_WINDOW_DAYS);
  return near?.id ?? null;
}

/** May this viewer take back a tick made by `by` (via the display or not)? */
export function mayUndo(viewer: Viewer, by: ID | null, viaDisplay: boolean): boolean {
  if (isAdultViewer(viewer)) return true;
  if (viewer.role === 'display') return viaDisplay;
  return by !== null && by === viewer.memberId;
}

const oneOf = <T extends string>(allowed: readonly T[], value: string, fallback: T): T => ((allowed as readonly string[]).includes(value) ? (value as T) : fallback);
const SCHEDULES: readonly PetMedSchedule[] = ['daily', 'every-n-days', 'monthly', 'as-needed'];
const RECORD_KINDS: readonly PetRecordKind[] = ['vaccination', 'treatment', 'other'];
const COST_KINDS: readonly PetCostKind[] = ['food', 'grooming', 'pet-plan', 'boarding', 'training', 'other'];
const HEALTH_TYPES: readonly PetHealthType[] = ['illness', 'injury', 'check-up', 'grooming', 'dental', 'behaviour', 'other'];
const FREQUENCIES: readonly CostFrequency[] = ['weekly', 'fortnightly', 'four-weekly', 'monthly', 'quarterly', 'yearly', 'one-off'];
const SEXES: readonly PetSex[] = ['male', 'female', 'unknown'];

export function parseTimes(text: string): string[] {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').sort() : [];
  } catch {
    return [];
  }
}

function safeTimezone(tz: unknown): string {
  if (typeof tz !== 'string' || !tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

/* ─────────────────────────────────── Store ────────────────────────────────── */

export type PetStore = ReturnType<typeof createPetStore>;

export function createPetStore(app: FastifyInstance) {
  const db = app.db;
  /** The clock, for everything time-dependent. Tests replace `now`. */
  const clock = { now: (): Date => new Date() };
  const tz = (): string => safeTimezone(app.settings.get().timezone);
  const today = (): IsoDate => localDate(tz(), clock.now());
  const nowTime = (): string => localTime(tz(), clock.now());

  const q = {
    pets: db.prepare('SELECT * FROM pets ORDER BY archived, created_at, rowid'),
    pet: db.prepare('SELECT * FROM pets WHERE id = ?'),
    latestWeights: db.prepare(
      `SELECT w.pet_id, w.kg FROM pets_weights w
        WHERE w.rowid = (SELECT x.rowid FROM pets_weights x WHERE x.pet_id = w.pet_id ORDER BY x.date DESC, x.created_at DESC, x.rowid DESC LIMIT 1)`,
    ),
    meals: db.prepare('SELECT * FROM pets_meals ORDER BY time, created_at, rowid'),
    mealsFor: db.prepare('SELECT * FROM pets_meals WHERE pet_id = ? ORDER BY time, created_at, rowid'),
    meal: db.prepare('SELECT * FROM pets_meals WHERE id = ?'),
    feedsOn: db.prepare('SELECT * FROM pets_feeds WHERE date = ?'),
    feed: db.prepare('SELECT * FROM pets_feeds WHERE meal_id = ? AND date = ?'),
    meds: db.prepare('SELECT * FROM pets_meds ORDER BY created_at, rowid'),
    medsFor: db.prepare('SELECT * FROM pets_meds WHERE pet_id = ? ORDER BY active DESC, created_at, rowid'),
    med: db.prepare('SELECT * FROM pets_meds WHERE id = ?'),
    /** The doses that count on a day (voided and corrected records left out). */
    dosesOn: db.prepare(`SELECT * FROM pets_doses WHERE date = ? AND status = 'given' ORDER BY given_at, rowid`),
    /** Every dose of a medicine that still counts, oldest first. */
    countingDoses: db.prepare(`SELECT * FROM pets_doses WHERE med_id = ? AND status = 'given' ORDER BY given_at, rowid`),
    dosesOfMed: db.prepare('SELECT * FROM pets_doses WHERE med_id = ? ORDER BY given_at, rowid'),
    dose: db.prepare('SELECT * FROM pets_doses WHERE id = ?'),
    doseAt: db.prepare('SELECT * FROM pets_doses WHERE med_id = ? AND date = ? AND slot = ?'),
    recentDoses: db.prepare('SELECT * FROM pets_doses WHERE med_id = ? ORDER BY given_at DESC, rowid DESC LIMIT 10'),
    lastDatedDoses: db.prepare(`SELECT med_id, MAX(date) AS date FROM pets_doses WHERE status = 'given' GROUP BY med_id`),
    appointments: db.prepare('SELECT * FROM pets_appointments ORDER BY date, time, created_at'),
    appointmentsFor: db.prepare('SELECT * FROM pets_appointments WHERE pet_id = ? ORDER BY date, time, created_at'),
    appointment: db.prepare('SELECT * FROM pets_appointments WHERE id = ?'),
    records: db.prepare('SELECT * FROM pets_records ORDER BY date_given DESC, created_at DESC, rowid DESC'),
    recordsFor: db.prepare('SELECT * FROM pets_records WHERE pet_id = ? ORDER BY date_given DESC, created_at DESC, rowid DESC'),
    record: db.prepare('SELECT * FROM pets_records WHERE id = ?'),
    insurance: db.prepare('SELECT * FROM pets_insurance ORDER BY created_at, rowid'),
    insuranceFor: db.prepare('SELECT * FROM pets_insurance WHERE pet_id = ? ORDER BY created_at, rowid'),
    policy: db.prepare('SELECT * FROM pets_insurance WHERE id = ?'),
    costs: db.prepare('SELECT * FROM pets_costs ORDER BY created_at, rowid'),
    costsFor: db.prepare('SELECT * FROM pets_costs WHERE pet_id = ? ORDER BY created_at, rowid'),
    cost: db.prepare('SELECT * FROM pets_costs WHERE id = ?'),
    weightsFor: db.prepare('SELECT * FROM pets_weights WHERE pet_id = ? ORDER BY date, created_at, rowid'),
    weight: db.prepare('SELECT * FROM pets_weights WHERE id = ?'),
    healthFor: db.prepare('SELECT * FROM pets_health WHERE pet_id = ? ORDER BY date DESC, created_at DESC, rowid DESC'),
    healthNote: db.prepare('SELECT * FROM pets_health WHERE id = ?'),
    slots: db.prepare('SELECT * FROM pets_walk_slots ORDER BY time, name'),
    rota: db.prepare('SELECT * FROM pets_walk_rota ORDER BY weekday, slot_id'),
    rotaFor: db.prepare('SELECT * FROM pets_walk_rota WHERE pet_id = ? ORDER BY weekday, slot_id'),
    swapsBetween: db.prepare('SELECT * FROM pets_walk_swaps WHERE date >= ? AND date <= ?'),
    walksBetween: db.prepare('SELECT * FROM pets_walks WHERE date >= ? AND date <= ? ORDER BY walked_at, rowid'),
    walk: db.prepare('SELECT * FROM pets_walks WHERE id = ?'),
    recentWalks: db.prepare('SELECT * FROM pets_walks WHERE pet_id = ? ORDER BY date DESC, walked_at DESC, rowid DESC LIMIT 30'),
    walkDates: db.prepare('SELECT DISTINCT date FROM pets_walks WHERE pet_id = ? ORDER BY date DESC LIMIT 800'),
    walkers: db.prepare('SELECT walked_by AS memberId, COUNT(*) AS count FROM pets_walks WHERE pet_id = ? AND date >= ? GROUP BY walked_by ORDER BY count DESC'),
    walkCount: db.prepare('SELECT COUNT(*) AS n FROM pets_walks WHERE pet_id = ? AND date >= ?'),
  };

  /* ───────────────────────────── Lookups ───────────────────────────── */

  const petRow = (id: string): PetRow => {
    const row = q.pet.get(id) as PetRow | undefined;
    if (!row) throw notFound('No such pet');
    return row;
  };
  function need<T>(row: unknown, what: string): T {
    if (!row) throw notFound(what);
    return row as T;
  }
  const mealRow = (id: string) => need<MealRow>(q.meal.get(id), 'No such meal');
  const medRow = (id: string) => need<MedRow>(q.med.get(id), 'No such medicine');
  const doseRow = (id: string) => need<DoseRow>(q.dose.get(id), 'No such dose');
  const appointmentRow = (id: string) => need<AppointmentRow>(q.appointment.get(id), 'No such appointment');
  const recordRow = (id: string) => need<RecordRow>(q.record.get(id), 'No such record');
  const policyRow = (id: string) => need<InsuranceRow>(q.policy.get(id), 'No such policy');
  const costRow = (id: string) => need<CostRow>(q.cost.get(id), 'No such cost');
  const weightRow = (id: string) => need<WeightRow>(q.weight.get(id), 'No such weight');
  const healthRow = (id: string) => need<HealthRow>(q.healthNote.get(id), 'No such note');
  const walkRow = (id: string) => need<WalkRow>(q.walk.get(id), 'No such walk');

  const allPetRows = (): PetRow[] => q.pets.all() as PetRow[];
  const activePetRows = (): PetRow[] => allPetRows().filter((p) => p.archived === 0);
  const adultIds = (): ID[] =>
    app
      .listMembers()
      .filter((m) => m.role === 'admin' || m.role === 'adult')
      .map((m) => m.id);
  const memberName = (id: ID | null): string | null => (id ? (app.listMembers().find((m) => m.id === id)?.name ?? null) : null);
  const knownMembers = (): Set<ID> => new Set(app.listMembers().map((m) => m.id));
  /** Who gave a dose, in words: their name, "a former member" once they have left, or "someone" (the wall display). */
  const giverText = (d: Pick<DoseRow, 'given_by' | 'given_by_member'>): string =>
    memberName(d.given_by ?? d.given_by_member) ?? (d.given_by_member ? 'a former member' : 'someone');
  const childIds = (): Set<ID> => new Set(app.listMembers().filter((m) => m.role === 'child').map((m) => m.id));

  /* ────────────────────────────── Mappers ───────────────────────────── */

  function toPet(row: PetRow, latestKg: number | null, on: IsoDate, viewer: Viewer, children: Set<ID> = childIds()): Pet {
    const wall = isDisplay(viewer);
    return {
      id: row.id,
      name: row.name,
      species: oneOf<PetSpecies>(SPECIES, row.species, 'other'),
      breed: row.breed,
      dateOfBirth: row.date_of_birth,
      sex: oneOf<PetSex>(SEXES, row.sex, 'unknown'),
      neutered: row.neutered === null ? null : row.neutered === 1,
      markings: row.markings,
      emoji: row.emoji,
      color: row.color,
      microchip: wall ? '' : row.microchip,
      vet: { name: row.vet_name, phone: row.vet_phone, address: wall ? '' : row.vet_address },
      notes: wall ? '' : row.notes,
      walks: row.walks === 1,
      childrenCan: {
        feed: row.child_feed === 1,
        walk: row.child_walk === 1,
        medicate: row.child_medicate === 1,
        // Only children still in the family.
        medicateIds: medicateIds(row).filter((id) => children.has(id)),
      },
      archived: row.archived === 1,
      createdAt: row.created_at,
      ageText: ageText(row.date_of_birth, on),
      latestWeightKg: latestKg,
    };
  }

  const toMeal = (r: MealRow): PetMeal => ({ id: r.id, petId: r.pet_id, name: r.name, time: r.time, food: r.food, amount: r.amount, active: r.active === 1 });

  /** `known`: the members still in the family (for "Former member"). */
  const toDose = (r: DoseRow, viewer: Viewer, known: Set<ID>, pet: PetRow): PetDose => {
    const status = r.status === 'voided' || r.status === 'corrected' ? r.status : 'given';
    const wall = isDisplay(viewer);
    return {
      id: r.id,
      medicationId: r.med_id,
      petId: r.pet_id,
      date: r.date,
      time: r.slot_time ?? (/^\d\d:\d\d$/.test(r.slot) ? r.slot : null),
      givenBy: r.given_by && known.has(r.given_by) ? r.given_by : null,
      byFormerMember: Boolean(r.given_by_member) && !known.has(r.given_by_member!),
      givenAt: r.given_at,
      recordedAt: r.recorded_at ?? r.given_at,
      quantity: r.quantity,
      note: wall ? '' : r.note,
      status,
      canTakeBack: status === 'given' && mayTakeBackDose(viewer, pet, r, today()),
      override: r.override === 1,
      corrects: r.corrects,
      correction:
        status === 'given'
          ? null
          : { at: r.changed_at ?? r.given_at, by: r.changed_by, reason: wall ? '' : r.change_reason, replacedBy: r.replaced_by },
    };
  };

  /** When the vet's gap or rolling limit next allows a dose; null when it does now (or there are none). */
  function nextAllowed(m: MedRow): string | null {
    const limits = limitsOf(m);
    if (!limits.minHoursBetween && !(limits.maxDoses && limits.maxDosesHours)) return null;
    const now = clock.now().getTime();
    const others = (q.countingDoses.all(m.id) as DoseRow[]).map((d) => Date.parse(d.given_at)).filter((t) => Number.isFinite(t) && t <= now);
    const next = nextAllowedAt(limits, others, now);
    return next > now ? new Date(next).toISOString() : null;
  }

  function toMedication(r: MedRow, lastDated: IsoDate | null, on: IsoDate, viewer: Viewer, known: Set<ID> = knownMembers()): PetMedication {
    const schedule = oneOf<PetMedSchedule>(SCHEDULES, r.schedule, 'daily');
    const timing = { schedule, intervalDays: r.interval_days, intervalMonths: r.interval_months, startDate: r.start_date, endDate: r.end_date };
    const dated = schedule === 'every-n-days' || schedule === 'monthly';
    let nextDue: IsoDate | null = null;
    if (r.active === 1) {
      if (dated) nextDue = nextDueDate(timing, lastDated);
      else if (schedule === 'daily' && (!r.end_date || r.end_date >= on)) nextDue = r.start_date > on ? r.start_date : on;
    }
    let status: PetMedStatus = 'active';
    if (r.active !== 1) status = 'paused';
    // A flea or worming treatment missed at the end of its course stays current until it is given (or paused).
    else if (dated ? nextDue === null : r.end_date && r.end_date < on) status = 'finished';
    // An early first dose of a flea or worming treatment starts the course early.
    else if (r.start_date > on && (!dated || nextDue === r.start_date)) status = 'upcoming';
    if (status === 'finished') nextDue = null;
    return {
      id: r.id,
      petId: r.pet_id,
      name: r.name,
      dose: r.dose,
      instructions: r.instructions,
      schedule,
      times: schedule === 'daily' ? parseTimes(r.times) : [],
      intervalDays: schedule === 'every-n-days' ? r.interval_days : null,
      intervalMonths: schedule === 'monthly' ? (r.interval_months ?? 1) : null,
      startDate: r.start_date,
      endDate: r.end_date,
      giverId: r.giver_id,
      stock: r.stock,
      lowStockAt: r.low_stock_at,
      maxPerDay: r.max_doses_hours === 24 ? r.max_doses : null,
      minHoursBetween: r.min_hours_between,
      unit: r.unit ?? '',
      doseQuantity: r.dose_quantity,
      maxPerDose: r.max_per_dose,
      maxDoses: r.max_doses,
      maxDosesHours: r.max_doses_hours,
      hasLimits: hasLimits(r),
      nextAllowedAt: nextAllowed(r),
      active: r.active === 1,
      createdAt: r.created_at,
      status,
      nextDue,
      dueInDays: nextDue ? daysBetween(on, nextDue) : null,
      lowStock: r.stock !== null && r.low_stock_at !== null && r.stock <= r.low_stock_at,
      recentDoses: (q.recentDoses.all(r.id) as DoseRow[]).map((d) => toDose(d, viewer, known, petRow(r.pet_id))),
    };
  }

  /** The stored calendar link, unless its event has since gone from the calendar. */
  const liveEvent = (id: string | null): ID | null => (id && (app.services.calendar?.eventExists(id) ?? true) ? id : null);

  /** `siblings`: every appointment of the same pet (for the follow-up rule). */
  function toAppointment(r: AppointmentRow, pet: PetRow, viewer: Viewer, siblings: AppointmentRow[]): PetAppointment {
    const wall = isDisplay(viewer);
    return {
      id: r.id,
      petId: r.pet_id,
      petName: pet.name,
      petEmoji: pet.emoji,
      date: r.date,
      time: r.time,
      reason: r.reason,
      vet: r.vet,
      notes: wall ? '' : r.notes,
      done: r.done === 1,
      outcome: wall ? '' : r.outcome,
      cost: isAdultViewer(viewer) ? r.cost : null,
      followUpDate: r.follow_up_date,
      followUpOf: r.follow_up_of,
      followUpBookedAs: followUpAnswer(r, siblings),
      eventId: liveEvent(r.event_id),
      createdAt: r.created_at,
    };
  }

  /** Records of one pet (newest first) → views; only the newest of each name still has a live "next due". */
  function toRecords(rows: RecordRow[], on: IsoDate, viewer: Viewer): PetRecord[] {
    const seen = new Set<string>();
    return rows.map((r) => {
      const key = `${r.pet_id}:${r.name.trim().toLowerCase()}`;
      const superseded = seen.has(key);
      seen.add(key);
      return {
        id: r.id,
        petId: r.pet_id,
        kind: oneOf<PetRecordKind>(RECORD_KINDS, r.kind, 'other'),
        name: r.name,
        dateGiven: r.date_given,
        nextDue: r.next_due,
        vet: r.vet,
        batch: r.batch,
        notes: isDisplay(viewer) ? '' : r.notes,
        createdAt: r.created_at,
        superseded,
        dueInDays: r.next_due && !superseded ? daysBetween(on, r.next_due) : null,
      };
    });
  }

  function toInsurance(r: InsuranceRow, viewer: Viewer, on: IsoDate): PetInsurance {
    const next = r.renewal_date ? rollYearly(r.renewal_date, on) : null;
    const adult = isAdultViewer(viewer);
    return {
      id: r.id,
      petId: r.pet_id,
      provider: r.provider,
      policyNumber: r.policy_number,
      renewalDate: r.renewal_date,
      nextRenewalDate: next,
      daysUntilRenewal: next ? daysBetween(on, next) : null,
      price: adult ? r.price : null,
      pricePeriod: r.price_period === 'month' ? 'month' : 'year',
      excess: adult ? r.excess : null,
      claimsPhone: r.claims_phone,
      cover: r.cover,
      notes: r.notes,
      createdAt: r.created_at,
    };
  }

  /** The stored date is the first payment typed in; a regular cost moves on from it, as the money pages do. */
  function nextPaymentOf(r: CostRow): IsoDate | null {
    const on = today();
    if (!r.next_due || r.next_due >= on) return r.next_due;
    const frequency = oneOf<CostFrequency>(FREQUENCIES, r.frequency, 'monthly');
    return nextOccurrence({ frequency, anchor: r.next_due }, on) ?? r.next_due;
  }
  const toCost = (r: CostRow): PetCost => ({
    id: r.id,
    petId: r.pet_id,
    kind: oneOf<PetCostKind>(COST_KINDS, r.kind, 'other'),
    label: r.label,
    amount: r.amount,
    frequency: oneOf<CostFrequency>(FREQUENCIES, r.frequency, 'monthly'),
    nextDue: r.next_due,
    nextPayment: nextPaymentOf(r),
    notes: r.notes,
    createdAt: r.created_at,
  });
  const toWeight = (r: WeightRow, viewer: Viewer = SYSTEM_VIEWER): PetWeight => ({ id: r.id, petId: r.pet_id, date: r.date, kg: r.kg, note: isDisplay(viewer) ? '' : r.note });
  const toHealth = (r: HealthRow, viewer: Viewer = SYSTEM_VIEWER): PetHealthNote => ({
    id: r.id,
    petId: r.pet_id,
    date: r.date,
    type: oneOf<PetHealthType>(HEALTH_TYPES, r.type, 'other'),
    title: r.title,
    notes: isDisplay(viewer) ? '' : r.notes,
    createdAt: r.created_at,
  });
  const toSlot = (r: SlotRow): PetWalkSlot => ({ id: r.id, name: r.name, time: r.time });
  const toRota = (r: RotaRow): PetWalkRotaEntry => ({ petId: r.pet_id, weekday: r.weekday, slotId: r.slot_id, memberId: r.member_id });
  const toWalk = (r: WalkRow, viewer: Viewer = SYSTEM_VIEWER): PetWalk => ({
    id: r.id,
    petId: r.pet_id,
    date: r.date,
    slotId: r.slot_id,
    walkedBy: r.walked_by,
    walkedAt: r.walked_at,
    minutes: r.minutes,
    note: isDisplay(viewer) ? '' : r.note,
  });

  /* ─────────────────────────────── Pets ─────────────────────────────── */

  function latestWeights(): Map<ID, number> {
    return new Map((q.latestWeights.all() as { pet_id: string; kg: number }[]).map((r) => [r.pet_id, r.kg]));
  }
  function pets(includeArchived: boolean, viewer: Viewer): Pet[] {
    const kg = latestWeights();
    const on = today();
    const children = childIds();
    return allPetRows()
      .filter((p) => includeArchived || p.archived === 0)
      .map((p) => toPet(p, kg.get(p.id) ?? null, on, viewer, children));
  }
  const pet = (id: string, viewer: Viewer): Pet => toPet(petRow(id), latestWeights().get(id) ?? null, today(), viewer);

  /* ────────────────────────────── Feeding ───────────────────────────── */

  function feedsOn(date: IsoDate, viewer: Viewer, onlyPet?: ID): PetFeed[] {
    const petsById = new Map(activePetRows().map((p) => [p.id, p]));
    const fed = new Map((q.feedsOn.all(date) as FeedRow[]).map((f) => [f.meal_id, f]));
    const on = today();
    const now = nowTime();
    const out: PetFeed[] = [];
    for (const meal of q.meals.all() as MealRow[]) {
      const p = petsById.get(meal.pet_id);
      if (!p || meal.active !== 1 || (onlyPet && meal.pet_id !== onlyPet)) continue;
      const f = fed.get(meal.id);
      out.push({
        mealId: meal.id,
        petId: p.id,
        petName: p.name,
        petEmoji: p.emoji,
        date,
        name: meal.name,
        time: meal.time,
        food: meal.food,
        amount: meal.amount,
        state: feedState(Boolean(f), date, meal.time, on, now),
        fedBy: f?.fed_by ?? null,
        fedAt: f?.fed_at ?? null,
        canMark: f ? mayUndo(viewer, f.fed_by, f.via_display === 1) : mayTick(viewer, p, 'feed'),
      });
    }
    return out.sort((a, b) => a.time.localeCompare(b.time) || a.petName.localeCompare(b.petName));
  }
  /** One meal on one day (also for paused meals and archived pets, so a tick can always be answered). */
  function feedOf(mealId: ID, date: IsoDate, viewer: Viewer): PetFeed {
    const meal = mealRow(mealId);
    const p = petRow(meal.pet_id);
    const f = q.feed.get(mealId, date) as FeedRow | undefined;
    return {
      mealId: meal.id,
      petId: p.id,
      petName: p.name,
      petEmoji: p.emoji,
      date,
      name: meal.name,
      time: meal.time,
      food: meal.food,
      amount: meal.amount,
      state: feedState(Boolean(f), date, meal.time, today(), nowTime()),
      fedBy: f?.fed_by ?? null,
      fedAt: f?.fed_at ?? null,
      canMark: f ? mayUndo(viewer, f.fed_by, f.via_display === 1) : mayTick(viewer, p, 'feed'),
    };
  }

  /* ───────────────────────────── Medication ─────────────────────────── */

  function lastDatedDoses(): Map<ID, IsoDate> {
    return new Map((q.lastDatedDoses.all() as { med_id: string; date: string }[]).map((r) => [r.med_id, r.date]));
  }
  function medicationsFor(petId: ID, viewer: Viewer): PetMedication[] {
    const last = lastDatedDoses();
    const on = today();
    const known = knownMembers();
    return (q.medsFor.all(petId) as MedRow[]).map((m) => toMedication(m, last.get(m.id) ?? null, on, viewer, known));
  }
  const medication = (id: ID, viewer: Viewer): PetMedication => toMedication(medRow(id), lastDatedDoses().get(id) ?? null, today(), viewer);

  /** Doses to give today (given ones included), plus date-based doses that are overdue. In time order, untimed ones last. */
  function dosesToday(viewer: Viewer, onlyPet?: ID): PetDoseDue[] {
    const on = today();
    const now = nowTime();
    const petsById = new Map(activePetRows().map((p) => [p.id, p]));
    // The first record that counts for each medicine and time ('' for a date-based dose) on the day.
    const given = new Map<string, DoseRow>();
    for (const d of q.dosesOn.all(on) as DoseRow[]) {
      const key = `${d.med_id}|${d.slot_time ?? ''}`;
      if (!given.has(key)) given.set(key, d);
    }
    const last = lastDatedDoses();
    const known = knownMembers();
    const people = app.listMembers();
    const givers = (p: PetRow): ID[] => {
      const named = medicateIds(p);
      return people.filter((x) => x.role !== 'child' || named.includes(x.id)).map((x) => x.id);
    };
    const out: PetDoseDue[] = [];
    for (const m of q.meds.all() as MedRow[]) {
      const p = petsById.get(m.pet_id);
      if (!p || m.active !== 1 || (onlyPet && m.pet_id !== onlyPet)) continue;
      // A wall display offers the dose only to people who may give it (the step-up asks one of them for a PIN).
      const giverIds = viewer.role === 'display' ? givers(p) : undefined;
      const base = {
        ...(giverIds ? { giverIds } : {}),
        medicationId: m.id,
        petId: p.id,
        petName: p.name,
        petEmoji: p.emoji,
        name: m.name,
        dose: m.dose,
        instructions: m.instructions,
        giverId: m.giver_id,
        unit: m.unit ?? '',
        doseQuantity: m.dose_quantity,
        askQuantity: m.max_per_dose !== null && m.dose_quantity === null,
      };
      const entry = (date: IsoDate, time: string | null, state: PetDoseDue['state'], d: DoseRow | undefined): PetDoseDue => ({
        ...base,
        date,
        time,
        state,
        doseId: d?.id ?? null,
        givenBy: d?.given_by && known.has(d.given_by) ? d.given_by : null,
        givenByFormer: Boolean(d?.given_by_member) && !known.has(d!.given_by_member!),
        givenAt: d?.given_at ?? null,
        quantity: d?.quantity ?? null,
        // A wall display can offer a dose: whoever gives it says who they are with their PIN, and the server
        // then checks their own rights. Taking a dose back is for phones.
        canMark: d ? mayTakeBackDose(viewer, p, d, on) : viewer.role === 'display' || mayTick(viewer, p, 'medicate'),
      });
      if (m.schedule === 'daily') {
        if (!inCourse({ startDate: m.start_date, endDate: m.end_date }, on)) continue;
        for (const time of parseTimes(m.times)) {
          const d = given.get(`${m.id}|${time}`);
          out.push(entry(on, time, timedDoseState(Boolean(d), on, time, on, now), d));
        }
      } else if (m.schedule === 'every-n-days' || m.schedule === 'monthly') {
        const d = given.get(`${m.id}|`);
        if (d) {
          out.push(entry(on, null, 'given', d));
          continue;
        }
        const due = nextDueDate(
          { schedule: m.schedule, intervalDays: m.interval_days, intervalMonths: m.interval_months, startDate: m.start_date, endDate: m.end_date },
          last.get(m.id) ?? null,
        );
        if (due && due <= on) out.push(entry(due, null, due === on ? 'due' : 'overdue', undefined));
      }
    }
    return out.sort((a, b) => (a.time ?? '99:99').localeCompare(b.time ?? '99:99') || a.petName.localeCompare(b.petName) || a.name.localeCompare(b.name));
  }

  /* ───────────────────────────── Appointments ───────────────────────── */

  /** Those still to come soonest first, then the rest newest first. */
  function sortAppointments(list: PetAppointment[], on: IsoDate): PetAppointment[] {
    const ahead = list.filter((a) => !a.done && a.date >= on);
    const past = list.filter((a) => a.done || a.date < on).reverse();
    return [...ahead, ...past];
  }
  function appointmentsFor(petId: ID, viewer: Viewer): PetAppointment[] {
    const p = petRow(petId);
    const rows = q.appointmentsFor.all(petId) as AppointmentRow[];
    return sortAppointments(
      rows.map((r) => toAppointment(r, p, viewer, rows)),
      today(),
    );
  }
  /** Every appointment, grouped by pet. */
  function appointmentsByPet(): Map<ID, AppointmentRow[]> {
    const out = new Map<ID, AppointmentRow[]>();
    for (const r of q.appointments.all() as AppointmentRow[]) {
      const list = out.get(r.pet_id);
      if (list) list.push(r);
      else out.set(r.pet_id, [r]);
    }
    return out;
  }
  /** The appointments of pets still with the family in a date range, soonest first. */
  function appointmentsBetween(from: IsoDate | null, to: IsoDate | null, viewer: Viewer): PetAppointment[] {
    const petsById = new Map(activePetRows().map((p) => [p.id, p]));
    const byPet = appointmentsByPet();
    return (q.appointments.all() as AppointmentRow[])
      .filter((r) => (!from || r.date >= from) && (!to || r.date <= to) && petsById.has(r.pet_id))
      .map((r) => toAppointment(r, petsById.get(r.pet_id)!, viewer, byPet.get(r.pet_id) ?? []));
  }
  const appointment = (id: ID, viewer: Viewer): PetAppointment => {
    const r = appointmentRow(id);
    return toAppointment(r, petRow(r.pet_id), viewer, q.appointmentsFor.all(r.pet_id) as AppointmentRow[]);
  };

  /* ─────────────────────── Records, insurance, costs ─────────────────── */

  const recordsFor = (petId: ID, viewer: Viewer = SYSTEM_VIEWER): PetRecord[] => toRecords(q.recordsFor.all(petId) as RecordRow[], today(), viewer);
  const record = (id: ID, viewer: Viewer): PetRecord => {
    const r = recordRow(id);
    return recordsFor(r.pet_id, viewer).find((x) => x.id === id)!;
  };
  const insuranceFor = (petId: ID, viewer: Viewer): PetInsurance[] =>
    viewer.role === 'display' ? [] : (q.insuranceFor.all(petId) as InsuranceRow[]).map((r) => toInsurance(r, viewer, today()));
  const policy = (id: ID, viewer: Viewer): PetInsurance => toInsurance(policyRow(id), viewer, today());
  const costsFor = (petId: ID, viewer: Viewer): PetCost[] => (isAdultViewer(viewer) ? (q.costsFor.all(petId) as CostRow[]).map(toCost) : []);

  /* ──────────────────────────────── Walks ───────────────────────────── */

  const slots = (): PetWalkSlot[] => (q.slots.all() as SlotRow[]).map(toSlot);

  /** Planned and done walks for each day in [from, to], keyed by date. */
  function walksBetween(from: IsoDate, to: IsoDate, viewer: Viewer, onlyPet?: ID): Map<IsoDate, PetWalkDue[]> {
    const walkers = activePetRows().filter((p) => p.walks === 1 && (!onlyPet || p.id === onlyPet));
    const slotById = new Map(slots().map((s) => [s.id, s]));
    const rota = q.rota.all() as RotaRow[];
    const swaps = q.swapsBetween.all(from, to) as SwapRow[];
    const walks = q.walksBetween.all(from, to) as WalkRow[];
    const on = today();
    const now = nowTime();
    const zone = tz();
    const out = new Map<IsoDate, PetWalkDue[]>();

    for (let date = from; date <= to; date = addDays(date, 1)) {
      const day = weekday(date);
      const list: PetWalkDue[] = [];
      for (const p of walkers) {
        const planned = new Map<ID, { walkerId: ID | null; usual: ID | null }>();
        for (const r of rota) if (r.pet_id === p.id && r.weekday === day && slotById.has(r.slot_id)) planned.set(r.slot_id, { walkerId: r.member_id, usual: r.member_id });
        for (const s of swaps) {
          if (s.pet_id !== p.id || s.date !== date || !slotById.has(s.slot_id)) continue;
          planned.set(s.slot_id, { walkerId: s.member_id, usual: planned.get(s.slot_id)?.usual ?? null });
        }
        const done = walks.filter((w) => w.pet_id === p.id && w.date === date);
        for (const w of done) if (w.slot_id && slotById.has(w.slot_id) && !planned.has(w.slot_id)) planned.set(w.slot_id, { walkerId: null, usual: null });

        for (const [slotId, plan] of planned) {
          const slot = slotById.get(slotId)!;
          const w = done.find((x) => x.slot_id === slotId);
          list.push({
            petId: p.id,
            petName: p.name,
            petEmoji: p.emoji,
            date,
            slotId,
            slotName: slot.name,
            time: slot.time,
            walkerId: plan.walkerId,
            swapped: plan.walkerId !== plan.usual && plan.walkerId !== null,
            state: walkState(Boolean(w), date, slot.time, on, now),
            walk: w ? toWalk(w, viewer) : null,
            canMark: w ? mayChangeWalk(viewer, w, on) : mayTick(viewer, p, 'walk'),
          });
        }
        for (const w of done) {
          if (w.slot_id && slotById.has(w.slot_id)) continue;
          list.push({
            petId: p.id,
            petName: p.name,
            petEmoji: p.emoji,
            date,
            slotId: null,
            slotName: 'Extra walk',
            time: localTime(zone, new Date(w.walked_at)),
            walkerId: w.walked_by,
            swapped: false,
            state: 'walked',
            walk: toWalk(w, viewer),
            canMark: mayChangeWalk(viewer, w, on),
          });
        }
      }
      out.set(
        date,
        list.sort((a, b) => a.time.localeCompare(b.time) || a.petName.localeCompare(b.petName)),
      );
    }
    return out;
  }
  const walksOn = (date: IsoDate, viewer: Viewer, onlyPet?: ID): PetWalkDue[] => walksBetween(date, date, viewer, onlyPet).get(date) ?? [];

  /** The view of one slot (or one extra walk) after a change. */
  function walkDue(petId: ID, date: IsoDate, slotId: ID | null, walkId: ID | null, viewer: Viewer): PetWalkDue {
    const found = walksOn(date, viewer, petId).find((w) => (slotId ? w.slotId === slotId : w.walk?.id === walkId));
    if (found) return found;
    // Walking switched off, or a cleared cell: describe it plainly rather than fail.
    const p = petRow(petId);
    const slot = slots().find((s) => s.id === slotId);
    return {
      petId,
      petName: p.name,
      petEmoji: p.emoji,
      date,
      slotId: slot?.id ?? null,
      slotName: slot?.name ?? 'Extra walk',
      time: slot?.time ?? nowTime(),
      walkerId: null,
      swapped: false,
      state: slot ? walkState(false, date, slot.time, today(), nowTime()) : 'upcoming',
      walk: null,
      canMark: mayTick(viewer, p, 'walk'),
    };
  }

  function walkStats(petId: ID): PetWalkStats {
    const on = today();
    const dates = (q.walkDates.all(petId) as { date: string }[]).map((r) => r.date);
    return {
      streakDays: walkStreak(dates, on),
      walksThisWeek: (q.walkCount.get(petId, addDays(on, -6)) as { n: number }).n,
      last30Days: q.walkers.all(petId, addDays(on, -29)) as { memberId: ID | null; count: number }[],
    };
  }

  function walkWeek(start: IsoDate, viewer: Viewer): PetWalkWeek {
    const byDay = walksBetween(start, addDays(start, 6), viewer);
    const walkers = activePetRows().filter((p) => p.walks === 1);
    const ids = new Set(walkers.map((p) => p.id));
    return {
      start,
      slots: slots(),
      pets: walkers.map((p) => ({ id: p.id, name: p.name, emoji: p.emoji, color: p.color })),
      rota: (q.rota.all() as RotaRow[]).filter((r) => ids.has(r.pet_id)).map(toRota),
      days: [...byDay].map(([date, walks]) => ({ date, weekday: weekday(date), walks })),
    };
  }

  /* ─────────────────────────── Profile and today ─────────────────────── */

  function profile(id: ID, viewer: Viewer): PetProfile {
    const row = petRow(id);
    const on = today();
    const weights = (q.weightsFor.all(id) as WeightRow[]).map((w) => toWeight(w, viewer));
    const active = row.archived === 0;
    return {
      pet: toPet(row, weights.length ? weights[weights.length - 1].kg : null, on, viewer),
      meals: (q.mealsFor.all(id) as MealRow[]).map(toMeal),
      feedsToday: active ? feedsOn(on, viewer, id) : [],
      medications: medicationsFor(id, viewer),
      dosesToday: active ? dosesToday(viewer, id) : [],
      appointments: appointmentsFor(id, viewer),
      records: recordsFor(id, viewer),
      insurance: insuranceFor(id, viewer),
      costs: costsFor(id, viewer),
      weights,
      weightTrend: weightTrend(weights),
      health: (q.healthFor.all(id) as HealthRow[]).map((h) => toHealth(h, viewer)),
      walkSlots: slots(),
      walkRota: (q.rotaFor.all(id) as RotaRow[]).map(toRota),
      walksToday: active ? walksOn(on, viewer, id) : [],
      recentWalks: (q.recentWalks.all(id) as WalkRow[]).map((w) => toWalk(w, viewer)),
      walkStats: walkStats(id),
    };
  }

  function todayView(viewer: Viewer): PetsToday {
    const on = today();
    const feeds = feedsOn(on, viewer);
    const doses = dosesToday(viewer);
    const walks = walksOn(on, viewer);
    const left = {
      feed: feeds.filter((f) => f.state !== 'fed').length,
      walk: walks.filter((w) => w.state !== 'walked').length,
      dose: doses.filter((d) => d.state !== 'given').length,
    };
    const outstanding = left.feed + left.walk + left.dose;
    const parts = [
      left.feed ? `${left.feed} ${left.feed === 1 ? 'feed' : 'feeds'}` : '',
      left.walk ? `${left.walk} ${left.walk === 1 ? 'walk' : 'walks'}` : '',
      left.dose ? `${left.dose} ${left.dose === 1 ? 'dose' : 'doses'}` : '',
    ].filter(Boolean);
    const planned = feeds.length + doses.length + walks.length;
    return {
      date: on,
      pets: activePetRows().map((p) => ({ id: p.id, name: p.name, emoji: p.emoji, color: p.color, species: oneOf<PetSpecies>(SPECIES, p.species, 'other') })),
      feeds,
      doses,
      walks,
      appointments: appointmentsBetween(on, on, viewer).filter((a) => !a.done),
      outstanding,
      summary: outstanding ? `${listText(parts)} still to do` : planned ? 'All done for today' : 'Nothing planned for the pets today',
    };
  }

  /* ───────────────────────── Registry providers ──────────────────────── */

  function agenda(from: IsoDate, to: IsoDate): AgendaItem[] {
    const on = today();
    const adults = adultIds();
    const out: AgendaItem[] = [];
    const base = { module: 'pets', endDate: null, time: null, adultOnly: false, hiddenFrom: [] as ID[], notifyKind: 'pet' as const };
    const petsById = new Map(activePetRows().map((p) => [p.id, p]));
    const inRange = (date: string | null): date is string => Boolean(date) && date! >= from && date! <= to;

    // Vet appointments, and follow-ups that nobody has booked yet.
    const byPet = appointmentsByPet();
    const appts = (q.appointments.all() as AppointmentRow[]).filter((a) => petsById.has(a.pet_id));
    for (const a of appts) {
      const p = petsById.get(a.pet_id)!;
      if (a.done !== 1 && inRange(a.date)) {
        out.push({
          ...base,
          id: `appointment:${a.id}`,
          date: a.date,
          time: a.time,
          title: `${p.name} at the vet`,
          detail: [a.reason, a.vet].filter(Boolean).join(' · ') || null,
          icon: '🩺',
          url: `/pets/${p.id}/vet`,
          memberIds: [],
          remindDaysBefore: [1, 0],
          eventId: a.event_id,
        });
      }
      if (a.done === 1 && inRange(a.follow_up_date) && !followUpAnswer(a, byPet.get(a.pet_id) ?? [])) {
        out.push({
          ...base,
          id: `follow-up:${a.id}`,
          date: a.follow_up_date,
          title: `${p.name}: follow-up visit due`,
          detail: a.reason ? `After: ${a.reason}` : 'Time to book the vet again',
          icon: '🩺',
          url: `/pets/${p.id}/vet?book=${a.id}`,
          memberIds: adults,
          remindDaysBefore: [7, 0],
        });
      }
    }

    // Vaccinations and treatments coming due (only the newest record of each name counts).
    const records = byOwner(q.records.all() as RecordRow[], (r) => r.pet_id);
    for (const p of petsById.values()) {
      for (const r of toRecords(records(p.id), on, SYSTEM_VIEWER)) {
        if (r.superseded || !inRange(r.nextDue)) continue;
        out.push({
          ...base,
          id: `record:${r.id}`,
          date: r.nextDue,
          title: `${p.name}: ${r.name} due`,
          detail: [r.kind === 'vaccination' ? 'Vaccination' : r.kind === 'treatment' ? 'Treatment' : '', r.vet || p.vet_name].filter(Boolean).join(' · ') || null,
          icon: r.kind === 'vaccination' ? '💉' : '🧴',
          url: `/pets/${p.id}/vet`,
          memberIds: adults,
          remindDaysBefore: [30, 7, 0],
        });
      }
    }

    // Date-based medicines (flea, worming, every-few-days) and the end of a course. Daily doses have their own job.
    const last = lastDatedDoses();
    for (const m of q.meds.all() as MedRow[]) {
      const p = petsById.get(m.pet_id);
      if (!p || m.active !== 1) continue;
      const to_ = m.giver_id ? [m.giver_id] : adults;
      if (m.schedule === 'every-n-days' || m.schedule === 'monthly') {
        const timing = { schedule: m.schedule as PetMedSchedule, intervalDays: m.interval_days, intervalMonths: m.interval_months, startDate: m.start_date, endDate: m.end_date };
        const longGap = m.schedule === 'monthly' || (m.interval_days ?? 1) >= 7;
        for (const date of dueDatesBetween(timing, last.get(m.id) ?? null, from, to)) {
          out.push({
            ...base,
            id: `medication:${m.id}:${date}`,
            date,
            title: `${p.name}: ${m.name}`,
            detail: [m.dose, memberName(m.giver_id)].filter(Boolean).join(' · ') || null,
            icon: '💊',
            url: `/pets/${p.id}/medication`,
            memberIds: to_,
            remindDaysBefore: longGap ? [1, 0] : [0],
          });
        }
      }
      if (m.schedule === 'daily' && inRange(m.end_date) && m.end_date! >= on) {
        out.push({
          ...base,
          id: `course-end:${m.id}`,
          date: m.end_date!,
          title: `${p.name}: last day of ${m.name}`,
          // Shown beside the date and "in 5 days": no "today", and no second copy of the date.
          detail: 'The last dose of the course',
          icon: '💊',
          url: `/pets/${p.id}/medication`,
          memberIds: to_,
          remindDaysBefore: [0],
        });
      }
    }

    // Insurance renewals: for the grown-ups.
    for (const r of q.insurance.all() as InsuranceRow[]) {
      const p = petsById.get(r.pet_id);
      if (!p || !r.renewal_date) continue;
      const date = rollYearly(r.renewal_date, from > on ? from : on);
      if (!inRange(date)) continue;
      out.push({
        ...base,
        id: `insurance:${r.id}`,
        date,
        title: `${p.name}'s insurance renews`,
        detail: [r.provider, r.price !== null ? `${gbp(r.price)} a ${r.price_period === 'month' ? 'month' : 'year'}` : ''].filter(Boolean).join(' · ') || null,
        icon: '🛡️',
        url: `/pets/${p.id}/money`,
        memberIds: [],
        adultOnly: true,
        // The same words as the cost, so a policy also kept in Renewals is shown and reminded once.
        subject: 'pet-insurance',
        remindDaysBefore: [30, 14, 3],
      });
    }

    // Birthdays.
    for (const p of petsById.values()) {
      if (!p.date_of_birth) continue;
      for (const b of birthdaysBetween(p.date_of_birth, from, to)) {
        out.push({
          ...base,
          id: `birthday:${p.id}:${b.date.slice(0, 4)}`,
          date: b.date,
          title: `${p.name} turns ${b.age}`,
          detail: 'Happy birthday',
          icon: '🎂',
          url: `/pets/${p.id}`,
          memberIds: [],
          remindDaysBefore: [0],
        });
      }
    }
    return out;
  }

  function costs(): CostItem[] {
    const on = today();
    const petsById = new Map(activePetRows().map((p) => [p.id, p]));
    const out: CostItem[] = [];
    for (const r of q.insurance.all() as InsuranceRow[]) {
      const p = petsById.get(r.pet_id);
      if (!p || r.price === null || r.price <= 0) continue;
      const yearly = r.price_period !== 'month';
      // Renewals may hold the same policy: the shared subject and category let Money count it once.
      out.push({
        id: `insurance:${r.id}`,
        module: 'pets',
        label: `${p.name}'s insurance${r.provider ? ` (${r.provider})` : ''}`,
        category: 'insurance',
        amount: r.price,
        frequency: yearly ? 'yearly' : 'monthly',
        nextDue: yearly && r.renewal_date ? rollYearly(r.renewal_date, on) : null,
        endsOn: null,
        url: `/pets/${p.id}/money`,
        estimated: false,
        kind: 'committed',
        subject: 'pet-insurance',
      });
    }
    for (const r of q.costs.all() as CostRow[]) {
      const p = petsById.get(r.pet_id);
      if (!p || !(r.amount > 0)) continue;
      // A one-off counts once, on its date; once that day has gone (or with no date at all) it is history.
      if (r.frequency === 'one-off' && (!r.next_due || r.next_due < on)) continue;
      out.push({
        id: `cost:${r.id}`,
        module: 'pets',
        label: `${p.name}: ${r.label}`,
        category: 'pets',
        amount: r.amount,
        frequency: oneOf<CostFrequency>(FREQUENCIES, r.frequency, 'monthly'),
        nextDue: r.next_due,
        endsOn: null,
        url: `/pets/${p.id}/money`,
        estimated: false,
        // A pet plan is a contract; food, grooming and the rest are what the family expects to spend.
        kind: r.kind === 'pet-plan' ? 'committed' : 'estimated',
      });
    }
    return out;
  }

  return {
    clock,
    q,
    today,
    nowTime,
    tz,
    adultIds,
    memberName,
    giverText,
    knownMembers,
    // rows
    petRow,
    mealRow,
    medRow,
    doseRow,
    appointmentRow,
    recordRow,
    policyRow,
    costRow,
    weightRow,
    healthRow,
    walkRow,
    activePetRows,
    // views
    pets,
    pet,
    toMeal,
    toCost,
    toWeight,
    toHealth,
    toRota,
    feedsOn,
    feedOf,
    medication,
    medicationsFor,
    dosesToday,
    appointment,
    appointmentsFor,
    appointmentsBetween,
    record,
    recordsFor,
    policy,
    insuranceFor,
    costsFor,
    slots,
    walksOn,
    walkDue,
    walkWeek,
    walkStats,
    profile,
    todayView,
    agenda,
    costs,
  };
}
