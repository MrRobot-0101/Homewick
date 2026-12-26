/**
 * Reading side of the medicines module, and THE privacy rule. Every route, search hit, activity line,
 * notification and Recently deleted item decides who may see a medicine through `canSee` here.
 *
 *   - A grown-up's medicines: that grown-up, plus the grown-ups they chose as carers. An admin is not a carer
 *     unless chosen (the strictest pattern in the app: like private shared expenses and presents, being an
 *     admin gives no way round it). The household export leaves medicines out for the same reason.
 *   - A child's medicines: the child and every grown-up.
 *   - A child who had medicines as a grown-up (someone whose role was changed): the grown-up's rule still applies
 *     until they choose otherwise themselves.
 *   - A wall display: nothing, ever.
 * Anything a viewer may not see answers 404, exactly as if it did not exist.
 */
import type { FastifyInstance } from 'fastify';
import type {
  ID,
  IsoDate,
  Medicine,
  MedicineAsNeeded,
  MedicineDoseDue,
  MedicineLog,
  MedicinePerson,
  MedicineSchedule,
  MedicineSettings,
  MedicineStatus,
  MedicinesOverview,
  MedicinesToday,
  MedicinesTodayPerson,
  Member,
  SessionRole,
} from '@homewick/shared';
import { MEDICINE_FOLLOW_UP_MINUTES, MEDICINE_UNDO_MINUTES } from '@homewick/shared';
import { localDate, localTime, notFound } from '../../core/util.js';
import { doseState, jsonList, limitsOf, nextAllowedAt, scheduledOn } from './logic.js';

export interface Viewer {
  role: SessionRole;
  memberId: ID | null;
}

export interface MedicineRow {
  id: string;
  member_id: string;
  name: string;
  strength: string;
  dose: string;
  instructions: string;
  prescriber: string;
  schedule: string;
  times: string;
  weekdays: string;
  min_hours_between: number | null;
  max_per_24h: number | null;
  start_date: string;
  end_date: string | null;
  stock: number | null;
  low_stock_at: number | null;
  low_stock_sent: number;
  active: number;
  created_at: string;
  created_by: string | null;
  updated_at: string;
}

export interface DoseRow {
  id: string;
  medicine_id: string;
  member_id: string;
  date: string;
  slot: string;
  slot_time: string | null;
  status: string;
  taken_at: string;
  logged_at: string;
  logged_by: string | null;
  note: string;
  override: number;
  override_reason: string;
  took_stock: number;
  undone_at: string | null;
  undone_by: string | null;
}

export interface PersonRow {
  member_id: string;
  carer_ids: string;
  child_may_log: number;
  show_names: number;
  follow_up_minutes: number;
  updated_at: string;
  updated_by: string | null;
  kept_private?: number;
  released_at?: string | null;
}

export const isGrownUp = (role: SessionRole | Member['role']): boolean => role === 'admin' || role === 'adult';
const DAY_MS = 86_400_000;

function safeTimezone(tz: unknown): string {
  if (typeof tz !== 'string' || !tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

export type MedicineStore = ReturnType<typeof createMedicineStore>;

export function createMedicineStore(app: FastifyInstance) {
  const db = app.db;
  /** The clock, for everything time-dependent. Tests replace `now`. */
  const clock = { now: (): Date => new Date() };
  const tz = (): string => safeTimezone(app.settings.get().timezone);
  const today = (): IsoDate => localDate(tz(), clock.now());
  const nowTime = (): string => localTime(tz(), clock.now());

  const q = {
    medicines: db.prepare('SELECT * FROM medicines ORDER BY created_at, rowid'),
    medicinesOf: db.prepare('SELECT * FROM medicines WHERE member_id = ? ORDER BY active DESC, name COLLATE NOCASE, created_at, rowid'),
    medicine: db.prepare('SELECT * FROM medicines WHERE id = ?'),
    person: db.prepare('SELECT * FROM medicines_people WHERE member_id = ?'),
    keepPrivate: db.prepare(
      'INSERT INTO medicines_people (member_id, kept_private, updated_at) VALUES (?, 1, ?) ON CONFLICT(member_id) DO UPDATE SET kept_private = 1',
    ),
    release: db.prepare('UPDATE medicines_people SET kept_private = 0 WHERE member_id = ?'),
    /** The person's own choice: every grown-up may see what was private to them. */
    letAllSee: db.prepare(
      'INSERT INTO medicines_people (member_id, released_at, updated_at) VALUES (@id, @at, @at) ON CONFLICT(member_id) DO UPDATE SET kept_private = 0, released_at = @at',
    ),
    people: db.prepare('SELECT * FROM medicines_people'),
    dose: db.prepare('SELECT * FROM medicines_doses WHERE id = ?'),
    recentDoses: db.prepare('SELECT * FROM medicines_doses WHERE medicine_id = ? ORDER BY logged_at DESC, rowid DESC LIMIT 10'),
    allDoses: db.prepare('SELECT * FROM medicines_doses WHERE medicine_id = ? ORDER BY taken_at, rowid'),
    /** Taken doses that count (undone ones left out), oldest first. */
    takenDoses: db.prepare(`SELECT * FROM medicines_doses WHERE medicine_id = ? AND status = 'taken' ORDER BY taken_at, rowid`),
    /** The logs still standing for one day. */
    dayLogs: db.prepare(`SELECT * FROM medicines_doses WHERE date = ? AND status IN ('taken', 'skipped') ORDER BY taken_at, rowid`),
    /** The latest log still standing for a medicine (the only one that can be undone). */
    latestLog: db.prepare(`SELECT * FROM medicines_doses WHERE medicine_id = ? AND status IN ('taken', 'skipped') ORDER BY logged_at DESC, rowid DESC LIMIT 1`),
  };

  /* ───────────────────────────── People and the rule ───────────────────────────── */

  const members = (): Member[] => app.listMembers();
  const memberById = (id: ID | null | undefined): Member | null => (id ? (members().find((m) => m.id === id) ?? null) : null);
  const memberName = (id: ID | null | undefined): string | null => memberById(id)?.name ?? null;
  const adultIds = (): ID[] => members().filter((m) => isGrownUp(m.role)).map((m) => m.id);

  function personRow(memberId: ID): PersonRow | null {
    return (q.person.get(memberId) as PersonRow | undefined) ?? null;
  }

  const keptPrivate = (memberId: ID): boolean => personRow(memberId)?.kept_private === 1;
  /** Whether the grown-up's rule applies to this person: only they and the carers they choose. */
  const ownRule = (member: Member): boolean => isGrownUp(member.role) || keptPrivate(member.id);

  /**
   * Their role changed. All the medicines of someone who was a grown-up from the start stay private to them when they
   * are made a child. For someone who was a child first, only what was added as a grown-up does (`addedAsGrownUp`).
   */
  function roleChanged(memberId: ID, from: Member['role'], to: Member['role']): void {
    if ((from === 'child') === (to === 'child')) return;
    if (to !== 'child') q.release.run(memberId);
    else if (app.services.members?.grownUpTimes?.(memberId).some((t) => t.since === '') && q.medicinesOf.all(memberId).length) q.keepPrivate.run(memberId, clock.now().toISOString());
  }

  /** A child's medicine that was added while they were a grown-up, and that they have not since let every grown-up see. */
  function addedAsGrownUp(member: Member, row: Pick<MedicineRow, 'created_at'>): boolean {
    if (isGrownUp(member.role)) return false;
    const times = app.services.members?.grownUpTimes?.(member.id) ?? [];
    if (!times.length) return false;
    const released = personRow(member.id)?.released_at ?? '';
    return times.some((t) => t.until > released && row.created_at >= t.since && row.created_at < t.until);
  }
  /** Whether a child has any such medicine. */
  const hasAddedAsGrownUp = (member: Member): boolean => !ownRule(member) && (q.medicinesOf.all(member.id) as MedicineRow[]).some((r) => addedAsGrownUp(member, r));

  /** The grown-ups this person has chosen who are still grown-ups in the family. */
  function chosenCarers(member: Member): ID[] {
    const adults = new Set(adultIds());
    return jsonList<string>(personRow(member.id)?.carer_ids ?? '[]', 'string').filter((id) => id !== member.id && adults.has(id));
  }

  /** A person's settings as they stand: carers are grown-ups still in the family (never the person themself). */
  function settingsOf(member: Member): MedicineSettings {
    const row = personRow(member.id);
    const grownUp = isGrownUp(member.role);
    return {
      carerIds: ownRule(member) ? chosenCarers(member) : [],
      childMayLog: !grownUp && row?.child_may_log === 1,
      showNamesInNotifications: row?.show_names === 1,
      followUpMinutes: row?.follow_up_minutes ?? MEDICINE_FOLLOW_UP_MINUTES,
      ...(!grownUp && keptPrivate(member.id) ? { keptPrivate: true } : {}),
    };
  }

  /** Everyone who may see this person's medicines, or one of them (for notifications and the platform's Visibility). */
  function audience(member: Member, row?: Pick<MedicineRow, 'created_at'>): ID[] {
    if (ownRule(member)) return [member.id, ...settingsOf(member).carerIds];
    if (row && addedAsGrownUp(member, row)) return [member.id, ...chosenCarers(member)];
    return [...new Set([member.id, ...adultIds()])];
  }

  /** THE rule for a person. */
  function canSee(viewer: Viewer, member: Member): boolean {
    if (viewer.role === 'display' || !viewer.memberId) return false;
    if (viewer.memberId === member.id) return true;
    const me = memberById(viewer.memberId);
    if (!me || !isGrownUp(me.role)) return false;
    if (!ownRule(member)) return true;
    return settingsOf(member).carerIds.includes(viewer.memberId);
  }
  /** THE rule for one medicine: the person's, and for one added while they were a grown-up, only them and their carers. */
  const canSeeMedicine = (viewer: Viewer, member: Member, row: Pick<MedicineRow, 'created_at'>): boolean =>
    canSee(viewer, member) && (viewer.memberId === member.id || !addedAsGrownUp(member, row) || chosenCarers(member).includes(viewer.memberId!));
  /** Add, change, refill and delete: grown-ups who can see. */
  const canManage = (viewer: Viewer, member: Member, row?: Pick<MedicineRow, 'created_at'>): boolean =>
    (row ? canSeeMedicine(viewer, member, row) : canSee(viewer, member)) && isGrownUp(viewer.role);
  /**
   * Log a dose: grown-ups who can see; a child only their own, when a grown-up has allowed it or the medicine is still
   * private to them. Without a medicine: whether they may log any.
   */
  function canLog(viewer: Viewer, member: Member, row?: Pick<MedicineRow, 'created_at'>): boolean {
    if (!(row ? canSeeMedicine(viewer, member, row) : canSee(viewer, member))) return false;
    if (isGrownUp(viewer.role)) return true;
    if (viewer.memberId !== member.id) return false;
    if (keptPrivate(member.id) || settingsOf(member).childMayLog) return true;
    return row ? addedAsGrownUp(member, row) : hasAddedAsGrownUp(member);
  }
  /** Log past the as-needed limits: the person themself if a grown-up, or a grown-up carer. Never a child. */
  const canOverride = (viewer: Viewer, member: Member): boolean => canSee(viewer, member) && isGrownUp(viewer.role);
  /** A grown-up's settings (who their carers are) are theirs alone, and so are private ones; a child's are for any grown-up. */
  const canChangeSettings = (viewer: Viewer, member: Member): boolean =>
    canSee(viewer, member) && (ownRule(member) ? viewer.memberId === member.id : isGrownUp(viewer.role));

  /** The people whose medicines this viewer can see: themself first, then by name. */
  function visiblePeople(viewer: Viewer): Member[] {
    return members()
      .filter((m) => canSee(viewer, m))
      .sort((a, b) => (a.id === viewer.memberId ? -1 : b.id === viewer.memberId ? 1 : a.name.localeCompare(b.name)));
  }

  /** A person whose medicines the viewer may see, or 404. */
  function personFor(viewer: Viewer, memberId: ID): Member {
    const m = memberById(memberId);
    if (!m || !canSee(viewer, m)) throw notFound('No such person');
    return m;
  }

  const medicineRow = (id: ID): MedicineRow | null => (q.medicine.get(id) as MedicineRow | undefined) ?? null;

  /** A medicine the viewer may see, with its owner, or 404. */
  function medicineFor(viewer: Viewer, id: ID): { row: MedicineRow; owner: Member } {
    const row = medicineRow(id);
    const owner = row ? memberById(row.member_id) : null;
    if (!row || !owner || !canSeeMedicine(viewer, owner, row)) throw notFound('No such medicine');
    return { row, owner };
  }

  /* ───────────────────────────────── Mappers ───────────────────────────────── */

  const scheduleOf = (r: MedicineRow): MedicineSchedule => (r.schedule === 'as-needed' ? 'as-needed' : 'daily');
  const timesOf = (r: MedicineRow): string[] => (scheduleOf(r) === 'daily' ? jsonList<string>(r.times, 'string').sort() : []);
  const weekdaysOf = (r: MedicineRow): number[] => (scheduleOf(r) === 'daily' ? jsonList<number>(r.weekdays, 'number').sort() : []);

  function statusOf(r: MedicineRow, on: IsoDate): MedicineStatus {
    if (r.active !== 1) return 'paused';
    if (r.end_date && r.end_date < on) return 'finished';
    if (r.start_date > on) return 'upcoming';
    return 'active';
  }

  /** When the limits next allow an as-needed dose; null when they do now (or there are none). */
  function nextAllowed(r: MedicineRow): string | null {
    if (scheduleOf(r) !== 'as-needed') return null;
    const limits = limitsOf(r);
    if (!limits.minHoursBetween && !limits.maxDoses) return null;
    const now = clock.now().getTime();
    const others = takenTimes(r.id).filter((t) => t <= now);
    const next = nextAllowedAt(limits, others, now);
    return next > now ? new Date(next).toISOString() : null;
  }
  const takenTimes = (medicineId: ID): number[] =>
    (q.takenDoses.all(medicineId) as DoseRow[]).map((d) => Date.parse(d.taken_at)).filter((t) => Number.isFinite(t));

  /** May this viewer undo this log now? Only the most recent log, within the window, by its logger or a grown-up who can see. */
  function mayUndo(viewer: Viewer, d: DoseRow, owner: Member): boolean {
    if (d.status !== 'taken' && d.status !== 'skipped') return false;
    if (clock.now().getTime() - Date.parse(d.logged_at) > MEDICINE_UNDO_MINUTES * 60_000) return false;
    const latest = q.latestLog.get(d.medicine_id) as DoseRow | undefined;
    if (!latest || latest.id !== d.id) return false;
    if (!canSee(viewer, owner)) return false;
    return isGrownUp(viewer.role) || (d.logged_by !== null && d.logged_by === viewer.memberId);
  }

  const known = (): Set<ID> => new Set(members().map((m) => m.id));
  function toLog(d: DoseRow, viewer: Viewer, owner: Member, people: Set<ID> = known()): MedicineLog {
    const status = d.status === 'skipped' ? 'skipped' : d.status === 'undone' ? 'undone' : 'taken';
    return {
      id: d.id,
      medicineId: d.medicine_id,
      date: d.date,
      time: d.slot_time,
      status,
      at: d.taken_at,
      loggedAt: d.logged_at,
      loggedBy: d.logged_by && people.has(d.logged_by) ? d.logged_by : null,
      note: d.note,
      override: d.override === 1,
      overrideReason: d.override_reason,
      undoneAt: d.undone_at,
      undoneBy: d.undone_by && people.has(d.undone_by) ? d.undone_by : null,
      canUndo: mayUndo(viewer, d, owner),
    };
  }

  function toMedicine(r: MedicineRow, viewer: Viewer, owner: Member, on: IsoDate = today()): Medicine {
    const people = known();
    return {
      id: r.id,
      memberId: r.member_id,
      name: r.name,
      strength: r.strength,
      dose: r.dose,
      instructions: r.instructions,
      prescriber: r.prescriber,
      schedule: scheduleOf(r),
      times: timesOf(r),
      weekdays: weekdaysOf(r),
      minHoursBetween: scheduleOf(r) === 'as-needed' ? r.min_hours_between : null,
      maxPer24h: scheduleOf(r) === 'as-needed' ? r.max_per_24h : null,
      startDate: r.start_date,
      endDate: r.end_date,
      stock: r.stock,
      lowStockAt: r.low_stock_at,
      lowStock: r.stock !== null && r.low_stock_at !== null && r.stock <= r.low_stock_at,
      active: r.active === 1,
      status: statusOf(r, on),
      nextAllowedAt: nextAllowed(r),
      createdAt: r.created_at,
      recentLogs: (q.recentDoses.all(r.id) as DoseRow[]).map((d) => toLog(d, viewer, owner, people)),
    };
  }

  const medicine = (viewer: Viewer, id: ID): Medicine => {
    const { row, owner } = medicineFor(viewer, id);
    return toMedicine(row, viewer, owner);
  };

  /** A person's medicines that the viewer may see. */
  const medicinesFor = (viewer: Viewer, member: Member): MedicineRow[] => (q.medicinesOf.all(member.id) as MedicineRow[]).filter((r) => canSeeMedicine(viewer, member, r));

  function person(viewer: Viewer, member: Member): MedicinePerson {
    const on = today();
    return {
      memberId: member.id,
      // Only the person themself is told that some are private to them: to anyone else those do not exist.
      settings: { ...settingsOf(member), ...(viewer.memberId === member.id && hasAddedAsGrownUp(member) ? { somePrivate: true } : {}) },
      canManage: canManage(viewer, member),
      canLog: canLog(viewer, member),
      canOverride: canOverride(viewer, member),
      canChangeSettings: canChangeSettings(viewer, member),
      medicines: medicinesFor(viewer, member).map((r) => toMedicine(r, viewer, member, on)),
    };
  }

  const overview = (viewer: Viewer): MedicinesOverview => ({ people: visiblePeople(viewer).map((m) => person(viewer, m)) });

  /* ─────────────────────────────────── Today ─────────────────────────────────── */

  /** Today's scheduled doses and as-needed medicines of one person (as anyone allowed to see them would). */
  function todayFor(viewer: Viewer, member: Member, on: IsoDate, now: string, logs: DoseRow[]): MedicinesTodayPerson {
    const settings = settingsOf(member);
    const people = known();
    const doses: MedicineDoseDue[] = [];
    const asNeeded: MedicineAsNeeded[] = [];
    const nowMs = clock.now().getTime();
    for (const r of medicinesFor(viewer, member)) {
      if (statusOf(r, on) !== 'active') continue;
      const base = { medicineId: r.id, memberId: member.id, name: r.name, strength: r.strength, dose: r.dose, instructions: r.instructions };
      if (scheduleOf(r) === 'daily') {
        if (!scheduledOn({ start_date: r.start_date, end_date: r.end_date, weekdays: weekdaysOf(r) }, on)) continue;
        for (const time of timesOf(r)) {
          const log = logs.find((d) => d.medicine_id === r.id && d.slot === time) ?? null;
          const logged = log ? (log.status === 'skipped' ? 'skipped' : 'taken') : null;
          doses.push({ ...base, time, state: doseState(logged, time, now, settings.followUpMinutes), log: log ? toLog(log, viewer, member, people) : null });
        }
      } else {
        const taken = takenTimes(r.id).filter((t) => t <= nowMs);
        asNeeded.push({
          ...base,
          nextAllowedAt: nextAllowed(r),
          takenLast24h: taken.filter((t) => nowMs - t < DAY_MS).length,
          maxPer24h: r.max_per_24h,
          lastTakenAt: taken.length ? new Date(Math.max(...taken)).toISOString() : null,
        });
      }
    }
    doses.sort((a, b) => a.time.localeCompare(b.time) || a.name.localeCompare(b.name));
    return { memberId: member.id, canLog: canLog(viewer, member), canOverride: canOverride(viewer, member), doses, asNeeded };
  }

  function todayView(viewer: Viewer): MedicinesToday {
    const on = today();
    const now = nowTime();
    const logs = q.dayLogs.all(on) as DoseRow[];
    const people = visiblePeople(viewer)
      .map((m) => todayFor(viewer, m, on, now, logs))
      .filter((p) => p.doses.length || p.asNeeded.length);
    const outstanding = people.reduce((n, p) => n + p.doses.filter((d) => d.state === 'due' || d.state === 'late').length, 0);
    return { date: on, people, outstanding };
  }

  /** Every person's scheduled doses today, for the reminder job (no viewer: the job decides who hears). */
  function dueToday(): { member: Member; settings: MedicineSettings; row: MedicineRow; time: string; logged: boolean }[] {
    const on = today();
    const logs = q.dayLogs.all(on) as DoseRow[];
    const out: { member: Member; settings: MedicineSettings; row: MedicineRow; time: string; logged: boolean }[] = [];
    const byId = new Map(members().map((m) => [m.id, m]));
    for (const r of q.medicines.all() as MedicineRow[]) {
      const member = byId.get(r.member_id);
      if (!member || scheduleOf(r) !== 'daily' || statusOf(r, on) !== 'active') continue;
      if (!scheduledOn({ start_date: r.start_date, end_date: r.end_date, weekdays: weekdaysOf(r) }, on)) continue;
      const settings = settingsOf(member);
      for (const time of timesOf(r)) out.push({ member, settings, row: r, time, logged: logs.some((d) => d.medicine_id === r.id && d.slot === time) });
    }
    return out;
  }

  return {
    clock,
    q,
    tz,
    today,
    nowTime,
    members,
    memberById,
    memberName,
    adultIds,
    personRow,
    ownRule,
    keptPrivate,
    addedAsGrownUp,
    hasAddedAsGrownUp,
    canSeeMedicine,
    medicinesFor,
    roleChanged,
    settingsOf,
    audience,
    canSee,
    canManage,
    canLog,
    canOverride,
    canChangeSettings,
    visiblePeople,
    personFor,
    medicineRow,
    medicineFor,
    scheduleOf,
    timesOf,
    weekdaysOf,
    statusOf,
    takenTimes,
    nextAllowed,
    toLog,
    toMedicine,
    medicine,
    person,
    overview,
    todayView,
    dueToday,
  };
}
