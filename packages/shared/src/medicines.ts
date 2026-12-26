/**
 * Medicines — API contract. Keeping track of the medicines people in the household take.
 * Owned by the medicines module: its request/response types live in this file only.
 *
 * Realtime topic: `medicines`. Notification kind: `medicine` (switch: `medicineReminders`).
 *
 * Homewick keeps track; it never gives dosing advice. Every limit (the gap between as-needed doses, the
 * most in 24 hours) is typed in by a person from the label or the prescription, and applies to everyone.
 *
 * Who may see a person's medicines (THE rule; the server enforces it on every route, search hit, activity
 * line, notification and Recently deleted item, and a medicine someone may not see answers 404 as if it did
 * not exist):
 *   - a grown-up's: that grown-up, and the grown-ups they choose as carers (`MedicineSettings.carerIds`).
 *     Admins are NOT carers by default: this is health information, and an admin sees it only when chosen;
 *   - a child's: the child and every grown-up in the household;
 *   - never a wall display; never Ember, briefings or the household agenda.
 * Who may do what, among those who can see:
 *   - grown-ups add, change, delete, refill and log doses;
 *   - a child logs their own doses only when a grown-up has allowed it (`childMayLog`), never with `override`;
 *   - only the person themself (a grown-up) changes their carers; any grown-up changes a child's settings;
 *   - undo: only the most recent log of a medicine, within `UNDO_MINUTES`, by whoever logged it or a grown-up
 *     who can see it. An undone log stays on the record, marked undone, and gives back what it took from stock.
 *
 * Routes (all under /api/medicines; never for a wall display)
 *   GET    /api/medicines                                   → MedicinesOverview   (everyone whose medicines you can see)
 *   GET    /api/medicines/today                             → MedicinesToday
 *   GET    /api/medicines/export[?memberId=]                → MedicinesExport     (your own, or someone you can see)
 *   GET    /api/medicines/people/:memberId                  → MedicinePerson
 *   PUT    /api/medicines/people/:memberId/settings         MedicineSettingsInput → MedicinePerson
 *   POST   /api/medicines/people/:memberId/medicines (adult) MedicineInput → Medicine
 *   GET    /api/medicines/:id                               → Medicine
 *   PATCH  /api/medicines/:id                       (adult) Partial<MedicineInput> → Medicine
 *   DELETE /api/medicines/:id                       (adult) → { ok: true }   (to Recently deleted)
 *   POST   /api/medicines/:id/log                           MedicineLogInput → Medicine
 *             409 `already_logged` (a scheduled dose already logged), `too_soon` / `too_many` (as needed, with
 *             `nextAllowedAt`), `double_tap`; 403 for a child who may not log, or an override by a child.
 *   POST   /api/medicines/:id/refill               (adult) MedicineRefillInput → Medicine
 *   POST   /api/medicines/logs/:logId/undo                  → Medicine
 */
import type { ID, IsoDate, IsoDateTime } from './index.js';

/** A short window, as in the pets area: after this a log stays (a grown-up can still refill or note it). */
export const MEDICINE_UNDO_MINUTES = 10;
/** The default delay before the single "not logged yet" follow-up. */
export const MEDICINE_FOLLOW_UP_MINUTES = 30;
/** The note the screens carry, word for word. */
export const MEDICINE_NOTE = "Homewick keeps track; it doesn't give medical advice. Follow the label and your pharmacist or doctor.";

/** `daily`: at set times, every day or on chosen weekdays. `as-needed`: when needed (PRN), within the limits typed in. */
export type MedicineSchedule = 'daily' | 'as-needed';
export type MedicineStatus = 'active' | 'upcoming' | 'finished' | 'paused';
export type MedicineLogStatus = 'taken' | 'skipped' | 'undone';

export interface MedicineLog {
  id: ID;
  medicineId: ID;
  /** Household-local day. */
  date: IsoDate;
  /** The scheduled "HH:mm" this log is for; null for as needed. */
  time: string | null;
  status: MedicineLogStatus;
  /** When it was taken (or skipped). */
  at: IsoDateTime;
  /** When it was logged, and by whom (null: someone who has since left). */
  loggedAt: IsoDateTime;
  loggedBy: ID | null;
  note: string;
  /** Logged past the as-needed limits on purpose, with the reason given. */
  override: boolean;
  overrideReason: string;
  undoneAt: IsoDateTime | null;
  undoneBy: ID | null;
  /** The viewer may undo this log now (the most recent one, within the window). */
  canUndo: boolean;
}

export interface Medicine {
  id: ID;
  /** Whose medicine it is. */
  memberId: ID;
  name: string;
  /** Strength or form, free text: "10 mg tablet". */
  strength: string;
  /** The dose, free text: "1 tablet". */
  dose: string;
  /** "With food". Free text. */
  instructions: string;
  /** Prescriber or pharmacy note. */
  prescriber: string;
  schedule: MedicineSchedule;
  /** "HH:mm" for `daily` (at least one). Empty for as needed. */
  times: string[];
  /** 0 = Sunday … 6 = Saturday; empty = every day. Only for `daily`. */
  weekdays: number[];
  /** As needed: hours to leave between doses, from the label; null = not said. */
  minHoursBetween: number | null;
  /** As needed: the most doses in any 24 hours, from the label; null = not said. */
  maxPer24h: number | null;
  startDate: IsoDate;
  endDate: IsoDate | null;
  /** Doses on hand; null = not counted. */
  stock: number | null;
  /** Say "running low" once when stock falls to this; null = never. */
  lowStockAt: number | null;
  lowStock: boolean;
  active: boolean;
  status: MedicineStatus;
  /** As needed: the earliest moment the limits allow the next dose; null = now (or no limits). */
  nextAllowedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  /** The most recent logs, newest first (up to 10), undone ones included. */
  recentLogs: MedicineLog[];
}

export type MedicineInput = Pick<Medicine, 'name'> &
  Partial<
    Pick<
      Medicine,
      'strength' | 'dose' | 'instructions' | 'prescriber' | 'schedule' | 'times' | 'weekdays' | 'minHoursBetween' | 'maxPer24h' | 'startDate' | 'endDate' | 'stock' | 'lowStockAt' | 'active'
    >
  >;

export interface MedicineLogInput {
  /** Default `taken`. `skipped` is for a scheduled dose only. */
  status?: 'taken' | 'skipped';
  /** Which scheduled time ("HH:mm"); needed when the medicine has more than one today. */
  time?: string | null;
  /** When it was taken: now, or earlier today. */
  at?: IsoDateTime;
  /** The day of the scheduled dose being logged. Refused (409 `out_of_date`) once it is another day. */
  date?: IsoDate;
  note?: string;
  /** As needed, past the gap or the 24-hour most: only the person themself (a grown-up) or a grown-up carer, with a reason. */
  override?: boolean;
  reason?: string;
}

export interface MedicineRefillInput {
  /** "I picked up a refill: +N" doses. */
  add: number;
}

/** Per person. */
export interface MedicineSettings {
  /** A grown-up's chosen carers (grown-ups who may see and look after their medicines). Empty for a child, unless `keptPrivate`. */
  carerIds: ID[];
  /** A child may log their own doses (set by a grown-up). Always false for a grown-up (they always can). */
  childMayLog: boolean;
  /** Notifications may name the medicine. Default off: "Time for Sam's medicine". */
  showNamesInNotifications: boolean;
  /** Minutes after a scheduled time for the one "not logged yet" follow-up. */
  followUpMinutes: number;
  /**
   * A child who had medicines as a grown-up: only they and their chosen carers see them. Present only while true;
   * the person themself may send `false` to let every grown-up see them.
   */
  keptPrivate?: boolean;
  /**
   * Sent to the person themself only, while true: a child has some medicines added while they were a grown-up, seen
   * only by them and the carers they chose then. They may send `keptPrivate: false` to let every grown-up see them.
   */
  somePrivate?: boolean;
}
export type MedicineSettingsInput = Partial<Omit<MedicineSettings, 'somePrivate'>> & {
  /** Add or remove one carer; the rest of the list stays as the server has it. */
  carer?: { id: ID; on: boolean };
};

export interface MedicinePerson {
  memberId: ID;
  settings: MedicineSettings;
  /** The viewer may add, change, refill and delete this person's medicines. */
  canManage: boolean;
  /** The viewer may log this person's doses. */
  canLog: boolean;
  /** The viewer may log past the as-needed limits (with a reason). */
  canOverride: boolean;
  /** The viewer may change this person's settings (a grown-up's carers: only them). */
  canChangeSettings: boolean;
  medicines: Medicine[];
}

export interface MedicinesOverview {
  /** The viewer first, then others by name. */
  people: MedicinePerson[];
}

export type MedicineDoseState = 'upcoming' | 'due' | 'late' | 'taken' | 'skipped';

export interface MedicineDoseDue {
  medicineId: ID;
  memberId: ID;
  name: string;
  strength: string;
  dose: string;
  instructions: string;
  time: string;
  state: MedicineDoseState;
  log: MedicineLog | null;
}

export interface MedicineAsNeeded {
  medicineId: ID;
  memberId: ID;
  name: string;
  strength: string;
  dose: string;
  instructions: string;
  /** Null = now. */
  nextAllowedAt: IsoDateTime | null;
  /** Taken in the last 24 hours. */
  takenLast24h: number;
  maxPer24h: number | null;
  lastTakenAt: IsoDateTime | null;
}

export interface MedicinesTodayPerson {
  memberId: ID;
  canLog: boolean;
  canOverride: boolean;
  doses: MedicineDoseDue[];
  asNeeded: MedicineAsNeeded[];
}

export interface MedicinesToday {
  date: IsoDate;
  people: MedicinesTodayPerson[];
  /** Scheduled doses still to log (due or late) across everyone the viewer can see. */
  outstanding: number;
}

/** GET /api/medicines/export: one person's medicines and every log, for keeping. */
export interface MedicinesExport {
  format: 'homewick-medicines';
  formatVersion: 1;
  exportedAt: IsoDateTime;
  memberId: ID;
  memberName: string;
  note: string;
  settings: MedicineSettings;
  medicines: (Omit<Medicine, 'recentLogs'> & { logs: MedicineLog[] })[];
}
