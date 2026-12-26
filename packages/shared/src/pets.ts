/**
 * Pets — API contract.
 * Owned by the pets module: its request/response types live in this file only.
 *
 * Realtime topic: `pets` (dated changes also publish `agenda`). Notification kind: `pet`.
 * Attachment owner types: "pets.pet" (photos, documents), "pets.record" (vaccination cards),
 * "pets.insurance" (policy documents), "pets.appointment" (invoices, discharge notes).
 *
 * Who may do what
 * - Everyone signed in (wall displays included) can look. Children and displays never see prices
 *   (insurance price/excess, appointment cost, regular costs); displays get no insurance at all.
 * - Wall displays never see notes of any kind (pet, appointment, outcome, record, health, weight,
 *   dose, walk), the microchip number or the vet's address. They do see the vet's name and phone.
 * - Files: "pets.appointment" and "pets.insurance" files are for grown-ups only; children can look at
 *   (not change) "pets.pet" and "pets.record" files.
 * - Adults edit everything.
 * - Children may mark a meal fed or a walk walked when the pet allows it (`Pet.childrenCan`; default
 *   yes), and a dose given only when a grown-up has allowed that child by name (`childrenCan.medicateIds`),
 *   for today or yesterday only (grown-ups: up to 14 days back).
 * - Medicine safety applies to everyone, grown-ups included: the limits a grown-up typed in from the
 *   vet's instructions (`minHoursBetween`, `maxPerDose`, `maxDoses` in `maxDosesHours`), one record per
 *   scheduled dose (a grown-up may knowingly add another, still within the limits), and a guard against
 *   a double tap. Homewick never suggests a dose or an interval of its own. Every check and the insert run
 *   in one database transaction, so two phones at the same moment cannot both record a dose.
 * - Recorded doses are never deleted: a grown-up can correct or void one with a reason, and the original
 *   stays on the log as corrected or voided.
 * - Wall displays may mark "Fed" and "Walked" (and take back a tick made on the display) for pets
 *   that allow children to. A dose on the wall display needs the giver's PIN (step-up header): it is
 *   then theirs, with their own rights and the same limits.
 *
 * Routes (all under /api/pets)
 *   GET    /api/pets[?includeArchived=1]                 → Pet[]
 *   POST   /api/pets                       (adult)       PetInput → Pet
 *   GET    /api/pets/today                               → PetsToday       ← the compact "today for the pets"
 *   GET    /api/pets/:id                                 → PetProfile      ← everything about one pet
 *   PATCH  /api/pets/:id                   (adult)       Partial<PetInput> → Pet
 *   DELETE /api/pets/:id                   (adult)       → { ok: true }
 *
 *   GET    /api/pets/feeding[?date=]                     → PetFeed[]       (every pet's meals for a day, default today)
 *   POST   /api/pets/:id/meals             (adult)       PetMealInput → PetMeal
 *   PATCH  /api/pets/meals/:mealId         (adult)       Partial<PetMealInput> → PetMeal
 *   DELETE /api/pets/meals/:mealId         (adult)
 *   POST   /api/pets/meals/:mealId/fed     (display too) PetMarkInput → PetFeed   (idempotent: a second tap returns who already fed)
 *   DELETE /api/pets/meals/:mealId/fed[?date=] (display too) → PetFeed
 *
 *   POST   /api/pets/:id/medications       (adult)       PetMedicationInput → PetMedication
 *   PATCH  /api/pets/medications/:medId    (adult)       Partial<PetMedicationInput> → PetMedication
 *   DELETE /api/pets/medications/:medId    (adult)
 *   POST   /api/pets/medications/:medId/given  (display with step-up) PetDoseInput → PetMedication
 *            400 `dose_limit` (breaks the vet's limits: nobody can override) · 400 `quantity_needed`
 *            409 `already_given` / `double_tap` (a grown-up may resend with `override: true`)
 *   DELETE /api/pets/doses/:doseId                       → PetMedication  (taken back: kept on the log as voided)
 *   POST   /api/pets/doses/:doseId/void   (adult)       PetDoseVoidInput → PetMedication
 *   POST   /api/pets/doses/:doseId/correct (adult)      PetDoseCorrectionInput → PetMedication
 *
 *   GET    /api/pets/appointments[?from=&to=]            → PetAppointment[] (all pets, soonest first)
 *   POST   /api/pets/:id/appointments      (adult)       PetAppointmentInput → PetAppointment
 *   PATCH  /api/pets/appointments/:apptId  (adult)       Partial<PetAppointmentInput> → PetAppointment
 *   DELETE /api/pets/appointments/:apptId  (adult)       (its calendar event goes too)
 *   POST   /api/pets/appointments/:apptId/calendar (adult) → PetAppointment  ("Add to calendar": the server makes the event)
 *   DELETE /api/pets/appointments/:apptId/calendar (adult) → PetAppointment  ("Take off the calendar")
 *
 *   POST   /api/pets/:id/records           (adult)       PetRecordInput → PetRecord
 *   PATCH  /api/pets/records/:recordId     (adult)       Partial<PetRecordInput> → PetRecord
 *   DELETE /api/pets/records/:recordId     (adult)
 *
 *   POST   /api/pets/:id/insurance         (adult)       PetInsuranceInput → PetInsurance
 *   PATCH  /api/pets/insurance/:policyId   (adult)       Partial<PetInsuranceInput> → PetInsurance
 *   DELETE /api/pets/insurance/:policyId   (adult)
 *
 *   POST   /api/pets/:id/costs             (adult)       PetCostInput → PetCost
 *   PATCH  /api/pets/costs/:costId         (adult)       Partial<PetCostInput> → PetCost
 *   DELETE /api/pets/costs/:costId         (adult)
 *
 *   POST   /api/pets/:id/weights           (adult)       PetWeightInput → PetWeight
 *   PATCH  /api/pets/weights/:weightId     (adult)       Partial<PetWeightInput> → PetWeight
 *   DELETE /api/pets/weights/:weightId     (adult)
 *   POST   /api/pets/:id/health            (adult)       PetHealthNoteInput → PetHealthNote
 *   PATCH  /api/pets/health/:noteId        (adult)       Partial<PetHealthNoteInput> → PetHealthNote
 *   DELETE /api/pets/health/:noteId        (adult)
 *
 *   GET    /api/pets/walks/slots                         → PetWalkSlot[]
 *   PUT    /api/pets/walks/slots           (adult)       PetWalkSlotsInput → PetWalkSlot[]
 *   GET    /api/pets/walks/week[?start=]                 → PetWalkWeek     (seven days from `start`, default today)
 *   PUT    /api/pets/:id/walks/rota        (adult)       PetWalkRotaInput → PetWalkRotaEntry[]
 *   POST   /api/pets/:id/walks/swap                      PetWalkSwapInput → PetWalkDue
 *   POST   /api/pets/:id/walks             (display too) PetWalkInput → PetWalkDue
 *   PATCH  /api/pets/walks/:walkId                       { minutes?, note? } → PetWalkDue
 *   DELETE /api/pets/walks/:walkId         (display too) → { ok: true }
 */
import type { CostFrequency } from './household.js';
import type { ID, IsoDate, IsoDateTime } from './index.js';

/* ─────────────────────────────────── Pets ─────────────────────────────────── */

export type PetSpecies = 'dog' | 'cat' | 'rabbit' | 'guinea-pig' | 'hamster' | 'bird' | 'fish' | 'reptile' | 'horse' | 'other';
export type PetSex = 'male' | 'female' | 'unknown';

export interface PetVet {
  name: string;
  phone: string;
  address: string;
}

/** What children (and the wall display) may tick off for this pet. */
export interface PetChildPermissions {
  feed: boolean;
  walk: boolean;
  /** Master switch for medicine; only the children named in `medicateIds` may record a dose. */
  medicate: boolean;
  /** The children a grown-up has allowed, by name, to record this pet's medicine. Empty when `medicate` is off. */
  medicateIds: ID[];
}

export interface Pet {
  id: ID;
  name: string;
  species: PetSpecies;
  breed: string;
  dateOfBirth: IsoDate | null;
  sex: PetSex;
  /** Null = not known / not said. */
  neutered: boolean | null;
  /** Colour and markings, free text. */
  markings: string;
  /** A single emoji used as the avatar. */
  emoji: string;
  /** Hex colour used for this pet everywhere. */
  color: string;
  microchip: string;
  vet: PetVet;
  notes: string;
  /** Whether the walking schedule is switched on for this pet (default: on for dogs). */
  walks: boolean;
  childrenCan: PetChildPermissions;
  /** No longer with the family: kept for the memories, left out of today, reminders and costs. */
  archived: boolean;
  createdAt: IsoDateTime;
  /** Worked out by the server: "4 years", "7 months", "9 weeks". Null without a date of birth. */
  ageText: string | null;
  /** Most recent weight, when one has been logged. */
  latestWeightKg: number | null;
}

export type PetInput = Pick<Pet, 'name'> &
  Partial<Pick<Pet, 'species' | 'breed' | 'dateOfBirth' | 'sex' | 'neutered' | 'markings' | 'emoji' | 'color' | 'microchip' | 'notes' | 'walks' | 'archived'>> & {
    vet?: Partial<PetVet>;
    childrenCan?: Partial<PetChildPermissions>;
  };

/* ───────────────────────────────── Feeding ────────────────────────────────── */

export interface PetMeal {
  id: ID;
  petId: ID;
  /** "Breakfast", "Tea". */
  name: string;
  /** "HH:mm" local. */
  time: string;
  food: string;
  /** Free text: "1 scoop", "40 g". */
  amount: string;
  /** Paused meals are kept but not asked for. */
  active: boolean;
}
export type PetMealInput = Pick<PetMeal, 'name' | 'time'> & Partial<Pick<PetMeal, 'food' | 'amount' | 'active'>>;

/** fed · upcoming (not time yet) · due (time reached) · late (30 minutes or more past its time, or an earlier day). */
export type PetFeedState = 'fed' | 'upcoming' | 'due' | 'late';

/** One meal on one day, and whether it has been given. */
export interface PetFeed {
  mealId: ID;
  petId: ID;
  petName: string;
  petEmoji: string;
  date: IsoDate;
  name: string;
  time: string;
  food: string;
  amount: string;
  state: PetFeedState;
  /** Null when ticked on the wall display without saying who. */
  fedBy: ID | null;
  fedAt: IsoDateTime | null;
  /** Whether the person asking may tick it (or take their tick back). */
  canMark: boolean;
}

/** Body for "Fed": everything optional. `memberId` says who did it (adults and displays only; default = you). */
export interface PetMarkInput {
  date?: IsoDate;
  memberId?: ID | null;
}

/* ──────────────────────────────── Medication ──────────────────────────────── */

/** daily = at set times every day · every-n-days · monthly = every 1–12 months (flea, worming) · as-needed = no schedule, just a log. */
export type PetMedSchedule = 'daily' | 'every-n-days' | 'monthly' | 'as-needed';
export type PetMedStatus = 'active' | 'upcoming' | 'finished' | 'paused';

export interface PetMedication {
  id: ID;
  petId: ID;
  name: string;
  /** "1 tablet", "0.5 ml". */
  dose: string;
  instructions: string;
  schedule: PetMedSchedule;
  /** "HH:mm" times for a daily medicine (at least one). Empty otherwise. */
  times: string[];
  /** For `every-n-days`. */
  intervalDays: number | null;
  /** For `monthly`: every this many months. */
  intervalMonths: number | null;
  startDate: IsoDate;
  /** Last day of the course; null = ongoing. */
  endDate: IsoDate | null;
  /** Who usually gives it; they get the reminders (otherwise all adults do). */
  giverId: ID | null;
  /** How many doses' worth are left in the box; null = not counted. */
  stock: number | null;
  /** Remind to reorder when stock falls to this; null = no reminder. */
  lowStockAt: number | null;
  /**
   * Kept for older callers: `maxDoses` when its window is 24 hours, otherwise null. Sending it sets
   * `maxDoses` with a 24-hour window.
   */
  maxPerDay: number | null;
  /** Hours to leave between doses, from the vet's instructions; null = not said. Applies to everyone. */
  minHoursBetween: number | null;
  /** What a quantity counts: "tablet", "ml", "pipette". Free text; '' = not said. */
  unit: string;
  /** How much one dose usually is (in `unit`), as the vet said; null = not said (Homewick never guesses). */
  doseQuantity: number | null;
  /** The most that may be given in one dose (in `unit`); null = not said. */
  maxPerDose: number | null;
  /** Rolling limit: at most this many doses in any `maxDosesHours` hours; null = not said. */
  maxDoses: number | null;
  maxDosesHours: number | null;
  /** True when any limit above is set. Without one, the app says "follow your vet's instructions". */
  hasLimits: boolean;
  /** Worked out by the server: the earliest moment the limits allow the next dose; null = now, or no limits. */
  nextAllowedAt: IsoDateTime | null;
  /** False = paused. */
  active: boolean;
  createdAt: IsoDateTime;
  /* Worked out by the server */
  status: PetMedStatus;
  /** Next date a dose is due (for a daily medicine: today, or its start date). Null when finished, paused or as-needed. */
  nextDue: IsoDate | null;
  /** Days until `nextDue`; negative = overdue. */
  dueInDays: number | null;
  lowStock: boolean;
  /** The most recent doses given, newest first (up to 10). */
  recentDoses: PetDose[];
}

export type PetMedicationInput = Pick<PetMedication, 'name'> &
  Partial<
    Pick<
      PetMedication,
      | 'dose'
      | 'instructions'
      | 'schedule'
      | 'times'
      | 'intervalDays'
      | 'intervalMonths'
      | 'startDate'
      | 'endDate'
      | 'giverId'
      | 'stock'
      | 'lowStockAt'
      | 'maxPerDay'
      | 'minHoursBetween'
      | 'unit'
      | 'doseQuantity'
      | 'maxPerDose'
      | 'maxDoses'
      | 'maxDosesHours'
      | 'active'
    >
  >;

/** given = counts · voided = struck off with a reason · corrected = replaced by the record in `correction.replacedBy`. */
export type PetDoseStatus = 'given' | 'voided' | 'corrected';

/** One dose that was given. */
export interface PetDose {
  id: ID;
  medicationId: ID;
  petId: ID;
  /** The day it was for. */
  date: IsoDate;
  /** The "HH:mm" slot of a daily medicine; null for date-based and as-needed doses. */
  time: string | null;
  /** Null when given on the wall display without a name, or by someone who has since left (`byFormerMember`). */
  givenBy: ID | null;
  /** True when the person who gave it has left the family: show "Former member". */
  byFormerMember: boolean;
  /** When it was given. */
  givenAt: IsoDateTime;
  /** When it was put on the log (later than `givenAt` for a dose recorded afterwards). */
  recordedAt: IsoDateTime;
  /** How much (in the medicine's `unit`); null = not said. */
  quantity: number | null;
  note: string;
  status: PetDoseStatus;
  /** True when a grown-up knowingly recorded this as an extra dose for a time already given. */
  override: boolean;
  /** This record replaced an earlier one (a correction). */
  corrects: ID | null;
  /** The viewer may take this tick back. */
  canTakeBack?: boolean;
  /** For a voided or corrected record: who did it, when and why. */
  correction: { at: IsoDateTime; by: ID | null; reason: string; replacedBy: ID | null } | null;
}

/** Void a recorded dose (grown-ups): it stays on the log, struck off, and no longer counts. */
export interface PetDoseVoidInput {
  reason: string;
}
/** Correct a recorded dose (grown-ups): the original stays on the log as corrected; a new record replaces it. */
export interface PetDoseCorrectionInput {
  reason: string;
  quantity?: number | null;
  givenAt?: IsoDateTime;
  memberId?: ID | null;
  note?: string;
}

/** given · upcoming · due (time reached / due today) · late (an hour or more past its time) · overdue (a date-based dose from an earlier day). */
export type PetDoseState = 'given' | 'upcoming' | 'due' | 'late' | 'overdue';

/** One dose to give on a day (or already given). */
export interface PetDoseDue {
  medicationId: ID;
  petId: ID;
  petName: string;
  petEmoji: string;
  name: string;
  dose: string;
  instructions: string;
  /** The day it is due (earlier than the day asked about when overdue). */
  date: IsoDate;
  time: string | null;
  giverId: ID | null;
  state: PetDoseState;
  /** Set once given. */
  doseId: ID | null;
  givenBy: ID | null;
  /** The person who gave it has since left the family ("Former member"). */
  givenByFormer: boolean;
  givenAt: IsoDateTime | null;
  /** How much was given, once given. */
  quantity: number | null;
  /** The medicine's unit and usual quantity per dose (null = not said). */
  unit: string;
  doseQuantity: number | null;
  /** The medicine has a most-per-dose but no usual quantity: ask how much was given. */
  askQuantity: boolean;
  /**
   * On a wall display: the people who may record this dose with their PIN (the grown-ups, and the children
   * a grown-up has named for this pet). Absent elsewhere.
   */
  giverIds?: ID[];
  canMark: boolean;
}

/**
 * Body for "Given". `time` picks the slot of a daily medicine (default: the earliest one not yet given,
 * with the double-tap guard). Leave `date` out for today (the household's today).
 */
export interface PetDoseInput {
  date?: IsoDate;
  time?: string | null;
  memberId?: ID | null;
  note?: string;
  /** How much was given (in the medicine's unit). Defaults to the medicine's usual quantity. */
  quantity?: number | null;
  /** When it was actually given, for a dose recorded afterwards. Default: now (today), or the slot's time. */
  givenAt?: IsoDateTime;
  /** Grown-ups only: record it even though this dose has already been given (never past the limits). */
  override?: boolean;
}

/* ────────────────────────────── Vet appointments ──────────────────────────── */

export interface PetAppointment {
  id: ID;
  petId: ID;
  petName: string;
  petEmoji: string;
  date: IsoDate;
  /** "HH:mm" local; null = no time given. */
  time: string | null;
  reason: string;
  /** Practice or vet's name; defaults to the pet's usual vet. */
  vet: string;
  notes: string;
  /** True once the family has said how it went. */
  done: boolean;
  outcome: string;
  /** Pounds. Always null for children and wall displays. */
  cost: number | null;
  followUpDate: IsoDate | null;
  /** Set when this visit was booked as the follow-up of an earlier one ("Book the follow-up"). */
  followUpOf: ID | null;
  /**
   * For a visit with a `followUpDate`: the appointment that answers it — one booked as its follow-up, or
   * one not yet done within 7 days either side of the follow-up date. Null while it still needs booking.
   */
  followUpBookedAs: ID | null;
  /**
   * The calendar event that shows this visit. Read-only: the server makes, moves and removes it
   * (POST/DELETE …/calendar, and whenever the date, time, reason or vet change). Null once the event
   * has been deleted from the calendar, so "Add to calendar" can be offered again.
   */
  eventId: ID | null;
  createdAt: IsoDateTime;
}
export type PetAppointmentInput = Pick<PetAppointment, 'date'> &
  Partial<Pick<PetAppointment, 'time' | 'reason' | 'vet' | 'notes' | 'done' | 'outcome' | 'cost' | 'followUpDate' | 'followUpOf'>>;

/* ─────────────────────── Vaccinations & treatments record ─────────────────── */

export type PetRecordKind = 'vaccination' | 'treatment' | 'other';

export interface PetRecord {
  id: ID;
  petId: ID;
  kind: PetRecordKind;
  /** "Annual booster", "Rabies", "Worming tablet". */
  name: string;
  dateGiven: IsoDate;
  nextDue: IsoDate | null;
  vet: string;
  batch: string;
  notes: string;
  createdAt: IsoDateTime;
  /** True when a later record of the same name exists for this pet: its `nextDue` no longer counts. */
  superseded: boolean;
  /** Days until `nextDue` (negative = overdue); null when there is none or it is superseded. */
  dueInDays: number | null;
}
export type PetRecordInput = Pick<PetRecord, 'name' | 'dateGiven'> & Partial<Pick<PetRecord, 'kind' | 'nextDue' | 'vet' | 'batch' | 'notes'>>;

/* ───────────────────────────── Insurance & costs ──────────────────────────── */

export interface PetInsurance {
  id: ID;
  petId: ID;
  provider: string;
  policyNumber: string;
  /** The renewal date as typed in. */
  renewalDate: IsoDate | null;
  /** The next time it comes round (rolled forward a year at a time once the typed date has passed). */
  nextRenewalDate: IsoDate | null;
  daysUntilRenewal: number | null;
  /** Pounds per `pricePeriod`. Null for children. */
  price: number | null;
  pricePeriod: 'year' | 'month';
  /** Pounds per claim. Null for children. */
  excess: number | null;
  claimsPhone: string;
  /** What is covered, free text. */
  cover: string;
  notes: string;
  createdAt: IsoDateTime;
}
export type PetInsuranceInput = Pick<PetInsurance, 'provider'> &
  Partial<Pick<PetInsurance, 'policyNumber' | 'renewalDate' | 'price' | 'pricePeriod' | 'excess' | 'claimsPhone' | 'cover' | 'notes'>>;

export type PetCostKind = 'food' | 'grooming' | 'pet-plan' | 'boarding' | 'training' | 'other';

/**
 * A regular cost of keeping the pet. Adults only; reported to the money module.
 * A one-off needs a date (`nextDue`) and stops being reported once that day has gone.
 */
export interface PetCost {
  id: ID;
  petId: ID;
  kind: PetCostKind;
  label: string;
  /** Pounds per `frequency`. */
  amount: number;
  frequency: CostFrequency;
  nextDue: IsoDate | null;
  /** The next payment on or after today. `nextDue` stays the date typed in, which the dates that follow count from. */
  nextPayment?: IsoDate | null;
  notes: string;
  createdAt: IsoDateTime;
}
export type PetCostInput = Pick<PetCost, 'label' | 'amount'> & Partial<Pick<PetCost, 'kind' | 'frequency' | 'nextDue' | 'notes'>>;

/* ─────────────────────────── Weight & health history ──────────────────────── */

export interface PetWeight {
  id: ID;
  petId: ID;
  date: IsoDate;
  kg: number;
  note: string;
}
export type PetWeightInput = Pick<PetWeight, 'kg'> & Partial<Pick<PetWeight, 'date' | 'note'>>;

/** The latest weight against the one before it. */
export interface PetWeightTrend {
  latestKg: number;
  latestDate: IsoDate;
  previousKg: number;
  previousDate: IsoDate;
  changeKg: number;
  /** Percent of the previous weight, one decimal place. */
  changePct: number;
  /** "steady" when the change is under 2%. */
  direction: 'up' | 'down' | 'steady';
}

export type PetHealthType = 'illness' | 'injury' | 'check-up' | 'grooming' | 'dental' | 'behaviour' | 'other';

export interface PetHealthNote {
  id: ID;
  petId: ID;
  date: IsoDate;
  type: PetHealthType;
  title: string;
  notes: string;
  createdAt: IsoDateTime;
}
export type PetHealthNoteInput = Pick<PetHealthNote, 'title'> & Partial<Pick<PetHealthNote, 'date' | 'type' | 'notes'>>;

/* ────────────────────────────────── Walks ─────────────────────────────────── */

/** A time of day for walks, shared by every pet: "Morning 07:30". */
export interface PetWalkSlot {
  id: ID;
  name: string;
  /** "HH:mm" local. */
  time: string;
}
/** The complete list, in any order (the server sorts by time). Leave `id` out for a new slot; slots left out are removed. */
export interface PetWalkSlotsInput {
  slots: (Pick<PetWalkSlot, 'name' | 'time'> & { id?: ID })[];
}

/** Who usually walks this pet in this slot on this weekday. */
export interface PetWalkRotaEntry {
  petId: ID;
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number;
  slotId: ID;
  /** Null when the person who had it has left the family: the walk stays on the plan as "Nobody yet". */
  memberId: ID | null;
}
/** Set one or more cells of a pet's rota. `memberId: null` clears the cell. */
export interface PetWalkRotaInput {
  entries: { weekday: number; slotId: ID; memberId: ID | null }[];
}

/** A walk that happened. */
export interface PetWalk {
  id: ID;
  petId: ID;
  date: IsoDate;
  /** Null for an extra walk outside the rota. */
  slotId: ID | null;
  walkedBy: ID | null;
  walkedAt: IsoDateTime;
  minutes: number | null;
  note: string;
}

/** walked · upcoming · due (slot time reached) · late (an hour or more past, or an earlier day). */
export type PetWalkState = 'walked' | 'upcoming' | 'due' | 'late';

/** One walk on one day: planned on the rota, handed to someone else, or simply done. */
export interface PetWalkDue {
  petId: ID;
  petName: string;
  petEmoji: string;
  date: IsoDate;
  /** Null for an extra walk outside the rota (always `walked`). */
  slotId: ID | null;
  slotName: string;
  /** Slot time, or for an extra walk the time it was logged. */
  time: string;
  /** Who is walking (after any swap). Null when nobody was down for it. */
  walkerId: ID | null;
  /** True when someone other than the usual person has taken this one. */
  swapped: boolean;
  state: PetWalkState;
  walk: PetWalk | null;
  canMark: boolean;
}

export interface PetWalkInput {
  /** Leave out for today (the household's today). */
  date?: IsoDate;
  /** Which slot was walked; leave out (or null) for an extra walk. */
  slotId?: ID | null;
  memberId?: ID | null;
  minutes?: number | null;
  note?: string;
}

/** Hand one walk on one day to someone else. Passing the usual walker puts it back. */
export interface PetWalkSwapInput {
  date: IsoDate;
  slotId: ID;
  memberId: ID;
}

export interface PetWalkStats {
  /** Days in a row with at least one walk, counting today (or up to yesterday if today's has not happened yet). */
  streakDays: number;
  /** Walks in the last seven days, today included. */
  walksThisWeek: number;
  /** Who walked in the last 30 days, most walks first. */
  last30Days: { memberId: ID | null; count: number }[];
}

/** GET /api/pets/walks/week */
export interface PetWalkWeek {
  start: IsoDate;
  slots: PetWalkSlot[];
  /** Pets with walking switched on. */
  pets: Pick<Pet, 'id' | 'name' | 'emoji' | 'color'>[];
  rota: PetWalkRotaEntry[];
  days: { date: IsoDate; weekday: number; walks: PetWalkDue[] }[];
}

/* ───────────────────────────── Profile and today ──────────────────────────── */

/** GET /api/pets/:id — everything about one pet. */
export interface PetProfile {
  pet: Pet;
  meals: PetMeal[];
  /** Today's meals. */
  feedsToday: PetFeed[];
  medications: PetMedication[];
  /** Doses due today, plus date-based ones that are overdue. */
  dosesToday: PetDoseDue[];
  /** Soonest first for those to come, then the past newest first. */
  appointments: PetAppointment[];
  /** Newest first. */
  records: PetRecord[];
  /** Empty for wall displays. */
  insurance: PetInsurance[];
  /** Empty for children and wall displays. */
  costs: PetCost[];
  /** Oldest first (ready to chart). */
  weights: PetWeight[];
  weightTrend: PetWeightTrend | null;
  /** Newest first. */
  health: PetHealthNote[];
  walkSlots: PetWalkSlot[];
  walkRota: PetWalkRotaEntry[];
  walksToday: PetWalkDue[];
  /** The last 30 walks, newest first. */
  recentWalks: PetWalk[];
  walkStats: PetWalkStats;
}

/** GET /api/pets/today — feeds, doses and walks for today across every pet, in time order. */
export interface PetsToday {
  date: IsoDate;
  pets: Pick<Pet, 'id' | 'name' | 'emoji' | 'color' | 'species'>[];
  feeds: PetFeed[];
  doses: PetDoseDue[];
  walks: PetWalkDue[];
  /** Vet appointments today. */
  appointments: PetAppointment[];
  /** How many things still need doing today (not fed, not given, not walked). */
  outstanding: number;
  /** One friendly line: "2 feeds, 1 walk and 1 dose still to do" / "All done for today". */
  summary: string;
}
