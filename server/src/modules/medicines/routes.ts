/**
 * The medicines module's routes. Reading goes through the store (store.ts, which holds the privacy rule);
 * this file validates, checks who is asking, writes, and tells everyone (`medicines`).
 *
 * Logging a dose takes turns per medicine (`keyedQueue`) and runs its checks and the insert in one IMMEDIATE
 * transaction, with a UNIQUE (medicine, day, time) key underneath: two taps at once record one dose, take one
 * from stock, and the second hears 409 `already_logged`.
 */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ID, IsoDate, Medicine, MedicinePerson, MedicinesExport, MedicinesOverview, MedicinesToday, Member } from '@homewick/shared';
import { MEDICINE_NOTE, MEDICINE_UNDO_MINUTES } from '@homewick/shared';
import { HttpError, badRequest, forbidden, httpError, keyedQueue, localDate, localTime, newId, notFound, nowIso, parse } from '../../core/util.js';
import { CLOCK_SKEW_MS, DOUBLE_TAP_MINUTES, TIME_RE, isRealDate, limitProblem, limitsOf, movedSlots, nextAllowedAt, scheduledOn, shortDay, waitText } from './logic.js';
import { carersOf, lowStockNotice } from './jobs.js';
import { forWhom, whoIs, type MedicinesPlatform } from './platform.js';
import { isGrownUp, type DoseRow, type MedicineRow, type MedicineStore, type Viewer } from './store.js';

/* ───────────────────────────────── Validation ──────────────────────────────── */

const isoDate = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
const time = z.string().regex(TIME_RE, 'expected a time like 08:00');
const text = (max: number) => z.string().trim().max(max);
const isoInstant = z.string().refine((v) => /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v)), 'expected a date and time');

const medicineFields = {
  name: z.string().trim().min(1, 'give the medicine a name').max(100),
  strength: text(80),
  dose: text(80),
  instructions: text(500),
  prescriber: text(300),
  schedule: z.enum(['daily', 'as-needed']),
  times: z.array(time).max(12, 'twelve times a day is the most'),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7),
  minHoursBetween: z.number().finite().min(0.25, 'at least a quarter of an hour').max(168).nullable(),
  maxPer24h: z.number().int().min(1, 'at least one').max(48).nullable(),
  startDate: isoDate,
  endDate: isoDate.nullable(),
  stock: z.number().int().min(0, 'cannot be negative').max(100_000).nullable(),
  lowStockAt: z.number().int().min(0, 'cannot be negative').max(100_000).nullable(),
  active: z.boolean(),
};
const medicineCreate = z.object(medicineFields).partial().required({ name: true });
const medicinePatch = z.object(medicineFields).partial();

const logSchema = z.object({
  status: z.enum(['taken', 'skipped']).optional(),
  time: time.nullish(),
  at: isoInstant.optional(),
  /** The day of the scheduled dose being logged: it is taken while that is still today. */
  date: isoDate.optional(),
  note: text(300).optional(),
  override: z.boolean().optional(),
  reason: text(300).optional(),
});
const refillSchema = z.object({ add: z.number().int().min(1, 'at least one').max(10_000) });
const settingsSchema = z
  .object({
    carerIds: z.array(z.string().min(1).max(40)).max(20),
    /** Add or remove one carer; the rest of the list stays as it is. */
    carer: z.object({ id: z.string().min(1).max(40), on: z.boolean() }),
    childMayLog: z.boolean(),
    showNamesInNotifications: z.boolean(),
    followUpMinutes: z.number().int().min(5, 'at least 5 minutes').max(240, 'four hours at most'),
    /** Only ever false: the person lets every grown-up see medicines that were private to them. */
    keptPrivate: z.literal(false),
  })
  .partial();

/* ────────────────────────────────── Helpers ────────────────────────────────── */

const idOf = (req: FastifyRequest, key = 'id'): string => (req.params as Record<string, string>)[key];
const viewerOf = (req: FastifyRequest): Viewer => ({ role: req.auth!.role, memberId: req.auth!.memberId });
const tidyTimes = (times: string[]): string[] => [...new Set(times)].sort();
const tidyDays = (days: number[]): number[] => [...new Set(days)].sort();

/** What the notifications module needs from the routes: the one way a dose is logged, and the queue that keeps it to one at a time. */
export interface MedicineLogging {
  /** The app's own "log a dose", for `id`, with `body` as the person's input. `onDate` refuses (409 `out_of_date`) unless it is still that day. */
  logDose(req: FastifyRequest, id: string, body: unknown, onDate?: IsoDate): Promise<Medicine>;
  /** Work for one medicine waits for the work before it, exactly as a tap in the app does. */
  oneAtATime: ReturnType<typeof keyedQueue>;
}

export function registerRoutes(app: FastifyInstance, store: MedicineStore, platform: MedicinesPlatform): MedicineLogging {
  const db = app.db;
  const changed = (): void => app.bus.publish('medicines');
  const oneAtATime = keyedQueue();
  const clockText = (iso: string): string => localTime(store.tz(), new Date(iso));

  // Health information never reaches a wall display, whatever the display is set up to show.
  app.addHook('onRequest', async (req) => {
    const path = req.url.split('?')[0] ?? '';
    if ((path === '/api/medicines' || path.startsWith('/api/medicines/')) && req.auth?.role === 'display') {
      throw forbidden('Medicines are never shown on the wall display');
    }
  });

  /** Grown-ups who can see manage; anyone else who can see is told plainly. */
  function needManage(viewer: Viewer, owner: Member, row?: MedicineRow): void {
    if (!store.canManage(viewer, owner, row)) throw forbidden('Only a grown-up can change medicines');
  }

  function checkMedicine(m: { schedule: string; times: string[]; start_date: string; end_date: string | null; stock: number | null; low_stock_at: number | null }): void {
    if (m.schedule === 'daily' && m.times.length === 0) throw badRequest('times: add at least one time of day');
    if (m.end_date && m.end_date < m.start_date) throw badRequest('endDate: the last day is before the first');
  }

  /** The stock line was crossed going down: true once, until a refill (or a stock edit) takes it back above. */
  const aboveLine = (stock: number | null, line: number | null): boolean => line === null || stock === null || stock > line;

  /* ─────────────────────────────────── Reading ─────────────────────────────────── */

  app.get('/api/medicines', async (req): Promise<MedicinesOverview> => store.overview(viewerOf(req)));
  app.get('/api/medicines/today', async (req): Promise<MedicinesToday> => store.todayView(viewerOf(req)));
  app.get('/api/medicines/people/:memberId', async (req): Promise<MedicinePerson> => {
    const viewer = viewerOf(req);
    return store.person(viewer, store.personFor(viewer, idOf(req, 'memberId')));
  });
  app.get('/api/medicines/:id', async (req): Promise<Medicine> => store.medicine(viewerOf(req), idOf(req)));

  /** One person's medicines and every log, to keep: your own, or someone whose medicines you can see. */
  app.get('/api/medicines/export', async (req, reply): Promise<MedicinesExport> => {
    const viewer = viewerOf(req);
    const asked = (req.query as { memberId?: string }).memberId;
    const owner = store.personFor(viewer, asked || viewer.memberId || '');
    const rows = store.medicinesFor(viewer, owner);
    const out: MedicinesExport = {
      format: 'homewick-medicines',
      formatVersion: 1,
      exportedAt: nowIso(),
      memberId: owner.id,
      memberName: owner.name,
      note: MEDICINE_NOTE,
      settings: store.settingsOf(owner),
      medicines: rows.map((r) => {
        const { recentLogs: _recent, ...m } = store.toMedicine(r, viewer, owner);
        return { ...m, logs: (store.q.allDoses.all(r.id) as DoseRow[]).map((d) => store.toLog(d, viewer, owner)) };
      }),
    };
    const day = localDate(store.tz(), store.clock.now());
    reply.header('content-disposition', `attachment; filename="homewick-medicines-${day}.json"`);
    reply.header('cache-control', 'no-store');
    return out;
  });

  /* ─────────────────────────────────── Settings ─────────────────────────────────── */

  app.put('/api/medicines/people/:memberId/settings', async (req): Promise<MedicinePerson> => {
    const viewer = viewerOf(req);
    const owner = store.personFor(viewer, idOf(req, 'memberId'));
    const input = parse(settingsSchema, req.body ?? {});
    // Letting every grown-up see what is private is the person's own choice, a child's included.
    const letAllSee = input.keptPrivate === false && viewer.memberId === owner.id && (store.keptPrivate(owner.id) || store.hasAddedAsGrownUp(owner));
    if (!store.canChangeSettings(viewer, owner) && !(letAllSee && Object.keys(input).length === 1)) {
      throw forbidden(store.ownRule(owner) ? `Only ${owner.name} can choose who sees their medicines` : 'Only a grown-up can change this');
    }
    const grownUp = isGrownUp(owner.role);
    const { carer } = input;
    const current = carer ? store.settingsOf(owner).carerIds : [];
    const carerIds = carer ? (carer.on ? [...new Set([...current, carer.id])] : current.filter((id) => id !== carer.id)) : input.carerIds;
    if (carerIds !== undefined) {
      if (!store.ownRule(owner) && carerIds.length) throw badRequest("carerIds: every grown-up can already see a child's medicines");
      for (const id of carerIds) {
        const m = store.memberById(id);
        if (!m || !isGrownUp(m.role) || id === owner.id) throw badRequest('carerIds: carers must be other grown-ups in the family');
      }
    }
    if (input.childMayLog !== undefined && grownUp && input.childMayLog) throw badRequest('childMayLog: grown-ups always log their own doses');
    if (input.childMayLog && !isGrownUp(viewer.role)) throw forbidden('Only a grown-up can let a child log their own doses');
    const before = store.settingsOf(owner);
    const row = platform.personRowFor(owner.id);
    const next = {
      member_id: owner.id,
      carer_ids: carerIds !== undefined ? JSON.stringify([...new Set(carerIds)]) : row.carer_ids,
      child_may_log: input.childMayLog !== undefined ? (input.childMayLog ? 1 : 0) : row.child_may_log,
      show_names: input.showNamesInNotifications !== undefined ? (input.showNamesInNotifications ? 1 : 0) : row.show_names,
      follow_up_minutes: input.followUpMinutes ?? row.follow_up_minutes,
      updated_at: nowIso(),
      updated_by: viewer.memberId,
    };
    db.prepare(
      `INSERT INTO medicines_people (member_id, carer_ids, child_may_log, show_names, follow_up_minutes, updated_at, updated_by)
       VALUES (@member_id, @carer_ids, @child_may_log, @show_names, @follow_up_minutes, @updated_at, @updated_by)
       ON CONFLICT(member_id) DO UPDATE SET carer_ids = excluded.carer_ids, child_may_log = excluded.child_may_log, show_names = excluded.show_names,
         follow_up_minutes = excluded.follow_up_minutes, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    ).run(next);
    if (letAllSee) store.q.letAllSee.run({ id: owner.id, at: nowIso() });
    changed();
    const after = store.settingsOf(owner);
    const what = [
      before.carerIds.join() !== after.carerIds.join() || before.keptPrivate !== after.keptPrivate || letAllSee ? 'who can see them' : '',
      before.childMayLog !== after.childMayLog ? (after.childMayLog ? 'let them log their own doses' : 'stopped them logging their own doses') : '',
      before.showNamesInNotifications !== after.showNamesInNotifications ? 'how reminders read' : '',
      before.followUpMinutes !== after.followUpMinutes ? 'when the follow-up reminder goes' : '',
    ].filter(Boolean);
    if (what.length) {
      platform.record(owner, req, {
        action: 'updated',
        recordType: 'settings',
        recordId: owner.id,
        summary: `${whoIs(store, req)} changed medicine settings ${forWhom(owner, viewer.memberId)}`,
        url: '/medicines',
      });
    }
    return store.person(viewer, owner);
  });

  /* ─────────────────────────────────── Medicines ─────────────────────────────────── */

  app.post('/api/medicines/people/:memberId/medicines', { config: { adult: true } }, async (req): Promise<Medicine> => {
    const viewer = viewerOf(req);
    const owner = store.personFor(viewer, idOf(req, 'memberId'));
    needManage(viewer, owner);
    const input = parse(medicineCreate, req.body);
    const schedule = input.schedule ?? 'daily';
    const daily = schedule === 'daily';
    const now = nowIso();
    const row: MedicineRow = {
      id: newId(),
      member_id: owner.id,
      name: input.name,
      strength: input.strength ?? '',
      dose: input.dose ?? '',
      instructions: input.instructions ?? '',
      prescriber: input.prescriber ?? '',
      schedule,
      times: JSON.stringify(daily ? tidyTimes(input.times ?? []) : []),
      weekdays: JSON.stringify(daily ? tidyDays(input.weekdays ?? []) : []),
      min_hours_between: daily ? null : (input.minHoursBetween ?? null),
      max_per_24h: daily ? null : (input.maxPer24h ?? null),
      start_date: input.startDate ?? store.today(),
      end_date: input.endDate ?? null,
      stock: input.stock ?? null,
      low_stock_at: input.lowStockAt ?? null,
      low_stock_sent: 0,
      active: input.active === false ? 0 : 1,
      created_at: now,
      created_by: viewer.memberId,
      updated_at: now,
    };
    checkMedicine({ ...row, times: JSON.parse(row.times) as string[] });
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO medicines (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`).run(row);
    changed();
    platform.record(owner, req, { action: 'created', recordType: 'medicine', recordId: row.id, summary: `${whoIs(store, req)} added a medicine ${forWhom(owner, viewer.memberId)}`, url: '/medicines' }, row);
    return store.medicine(viewer, row.id);
  });

  app.patch('/api/medicines/:id', { config: { adult: true } }, (req) =>
    oneAtATime(idOf(req), async (): Promise<Medicine> => {
      const viewer = viewerOf(req);
      const { row, owner } = store.medicineFor(viewer, idOf(req));
      needManage(viewer, owner, row);
      const p = parse(medicinePatch, req.body);
      const schedule = p.schedule ?? (row.schedule === 'as-needed' ? 'as-needed' : 'daily');
      const daily = schedule === 'daily';
      const keep = <T,>(v: T | undefined, old: T): T => (v === undefined ? old : v);
      const stock = keep(p.stock, row.stock);
      const line = keep(p.lowStockAt, row.low_stock_at);
      const next = {
        name: p.name ?? row.name,
        strength: keep(p.strength, row.strength),
        dose: keep(p.dose, row.dose),
        instructions: keep(p.instructions, row.instructions),
        prescriber: keep(p.prescriber, row.prescriber),
        schedule,
        times: JSON.stringify(daily ? tidyTimes(p.times ?? store.timesOf(row)) : []),
        weekdays: JSON.stringify(daily ? tidyDays(p.weekdays ?? store.weekdaysOf(row)) : []),
        min_hours_between: daily ? null : keep(p.minHoursBetween, row.min_hours_between),
        max_per_24h: daily ? null : keep(p.maxPer24h, row.max_per_24h),
        start_date: p.startDate ?? row.start_date,
        end_date: keep(p.endDate, row.end_date),
        stock,
        low_stock_at: line,
        // Stock set back above the line (or the line taken away): the next time it runs low is news again.
        low_stock_sent: aboveLine(stock, line) ? 0 : row.low_stock_sent,
        active: p.active === undefined ? row.active : p.active ? 1 : 0,
        updated_at: nowIso(),
      };
      checkMedicine({ ...next, times: JSON.parse(next.times) as string[] });
      db.transaction(() => {
        db.prepare(`UPDATE medicines SET ${Object.keys(next).map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`).run({ ...next, id: row.id });
        // A dose already logged today moves with its time, so it is not asked for again.
        const date = store.today();
        const logged = (store.q.dayLogs.all(date) as DoseRow[]).filter((d) => d.medicine_id === row.id);
        for (const [from, to] of movedSlots(store.timesOf(row), JSON.parse(next.times) as string[], logged.map((d) => d.slot))) {
          db.prepare(`UPDATE medicines_doses SET slot = ?, slot_time = ? WHERE medicine_id = ? AND date = ? AND slot = ? AND status IN ('taken', 'skipped')`).run(to, to, row.id, date, from);
        }
      }).immediate();
      changed();
      platform.record(owner, req, { action: 'updated', recordType: 'medicine', recordId: row.id, summary: `${whoIs(store, req)} changed a medicine ${forWhom(owner, viewer.memberId)}`, url: '/medicines' }, row);
      return store.medicine(viewer, row.id);
    }),
  );

  app.delete('/api/medicines/:id', { config: { adult: true } }, (req) =>
    oneAtATime(idOf(req), async (): Promise<{ ok: true }> => {
      const viewer = viewerOf(req);
      const { row, owner } = store.medicineFor(viewer, idOf(req));
      needManage(viewer, owner, row);
      const snapshot = platform.snapshot(row.id);
      db.prepare('DELETE FROM medicines WHERE id = ?').run(row.id);
      platform.trash(owner, snapshot, req);
      changed();
      platform.record(owner, req, { action: 'deleted', recordType: 'medicine', recordId: row.id, summary: `${whoIs(store, req)} deleted a medicine ${forWhom(owner, viewer.memberId)}`, url: '/medicines' }, row);
      return { ok: true };
    }),
  );

  app.post('/api/medicines/:id/refill', { config: { adult: true } }, (req) =>
    oneAtATime(idOf(req), async (): Promise<Medicine> => {
      const viewer = viewerOf(req);
      const { row: found, owner } = store.medicineFor(viewer, idOf(req));
      needManage(viewer, owner, found);
      const { add } = parse(refillSchema, req.body);
      db.transaction(() => {
        const row = store.medicineRow(idOf(req))!;
        const stock = (row.stock ?? 0) + add;
        db.prepare('UPDATE medicines SET stock = ?, low_stock_sent = ?, updated_at = ? WHERE id = ?').run(stock, aboveLine(stock, row.low_stock_at) ? 0 : row.low_stock_sent, nowIso(), row.id);
      }).immediate();
      changed();
      platform.record(owner, req, { action: 'updated', recordType: 'medicine', recordId: idOf(req), summary: `${whoIs(store, req)} added a refill ${forWhom(owner, viewer.memberId)}`, url: '/medicines' }, found);
      return store.medicine(viewer, idOf(req));
    }),
  );

  /* ─────────────────────────────────── Logging a dose ─────────────────────────────────── */

  /** "logged by Jamie at 08:02". */
  function loggedText(d: DoseRow): string {
    const who = store.memberName(d.logged_by) ?? 'someone';
    return `${d.status === 'skipped' ? 'marked skipped' : 'taken'} at ${clockText(d.taken_at)}, logged by ${who}`;
  }

  /** When it was taken: as said (earlier today, never in the future), or now. */
  function whenTaken(at: string | undefined): string {
    const now = store.clock.now();
    if (!at) return now.toISOString();
    const t = new Date(at);
    if (t.getTime() > now.getTime() + CLOCK_SKEW_MS) throw badRequest('at: that time has not happened yet');
    if (localDate(store.tz(), t) !== store.today()) throw badRequest('at: a dose can be logged for today only');
    return (t.getTime() > now.getTime() ? now : t).toISOString();
  }

  /** "7.53pm": children are told the time the way they say it. */
  const twelveHour = (iso: string): string => {
    const [h, m] = clockText(iso).split(':').map(Number);
    return `${h % 12 === 0 ? 12 : h % 12}${m ? `.${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
  };

  function limitError(row: MedicineRow, at: number, taken: number[], child = false): HttpError | null {
    const limits = limitsOf(row);
    const problem = limitProblem(limits, taken, at);
    if (!problem) return null;
    const now = store.clock.now().getTime();
    const next = nextAllowedAt(limits, taken, Math.max(at, now));
    const nextIso = new Date(next).toISOString();
    const day = localDate(store.tz(), new Date(next));
    const when = `${clockText(nextIso)}${day !== store.today() ? ` on ${shortDay(day)}` : ''}`;
    const wait = next > now ? ` (in ${waitText(next - now)})` : '';
    if (child) {
      // A child gets the answer, not the arithmetic.
      const childWhen = `${twelveHour(nextIso)}${day !== store.today() ? ` on ${shortDay(day)}` : ''}`;
      return new HttpError(409, problem.kind === 'gap' ? 'too_soon' : 'too_many', `Not yet. You can have more at ${childWhen}. Tell a grown-up if you feel poorly.`, { nextAllowedAt: nextIso });
    }
    if (problem.kind === 'gap') {
      return new HttpError(409, 'too_soon', `The label says ${row.min_hours_between} hours between doses. The next dose is allowed at ${when}${wait}.`, { nextAllowedAt: nextIso });
    }
    return new HttpError(409, 'too_many', `The label says at most ${row.max_per_24h} in 24 hours, and this would be ${problem.count}. The next dose is allowed at ${when}${wait}.`, { nextAllowedAt: nextIso });
  }

  /**
   * Log one dose. This is the app's own route and a notification's button alike. A dose is always logged for today, so a
   * caller that is acting on something it wrote down earlier says which day that was in `onDate`: if it is no longer that
   * day, nothing is logged.
   */
  async function logDose(req: FastifyRequest, id: string, body: unknown, onDate?: IsoDate): Promise<Medicine> {
    const viewer = viewerOf(req);
    const { row: first, owner } = store.medicineFor(viewer, id);
    if (!store.canLog(viewer, owner, first)) throw forbidden('Ask a grown-up to log this. A grown-up can let you log your own doses in Medicines.');
    const input = parse(logSchema, body ?? {});
    const status = input.status ?? 'taken';
    if (input.override && !store.canOverride(viewer, owner)) throw forbidden('Only a grown-up can log a dose past the limits');
    if (input.override && !input.reason) throw badRequest('reason: say why this dose is being logged past the limits');
    const state = store.statusOf(first, store.today());
    if (state !== 'active') throw httpError(409, 'not_active', state === 'paused' ? 'This medicine is paused' : state === 'finished' ? 'This course has finished' : 'This course has not started yet');
    const daily = store.scheduleOf(first) === 'daily';
    if (!daily && status === 'skipped') throw badRequest('status: only a scheduled dose can be skipped');
    const date = store.today();
    if (onDate !== undefined && onDate !== date) throw httpError(409, 'out_of_date', 'That was for another day. Open Homewick to see where things are');
    if (input.date !== undefined && input.date !== date) throw httpError(409, 'out_of_date', 'That was for another day. Check today’s list and log it again');
    let slotTime: string | null = null;
    if (daily) {
      const times = store.timesOf(first);
      if (!scheduledOn({ start_date: first.start_date, end_date: first.end_date, weekdays: store.weekdaysOf(first) }, date)) throw badRequest('This medicine is not taken today');
      if (input.time) {
        if (!times.includes(input.time)) throw badRequest(`time: there is no ${input.time} dose`);
        slotTime = input.time;
      } else if (times.length === 1) slotTime = times[0]!;
      else throw badRequest(`time: say which dose (${times.join(', ')})`);
    }
    const takenAt = whenTaken(input.at);
    const at = Date.parse(takenAt);

    const done = db
      .transaction(() => {
        const row = store.medicineRow(id); // fresh, inside the transaction
        if (!row) throw notFound('No such medicine');
        const doseId = newId();
        const nowIso_ = store.clock.now().toISOString();
        let override = false;
        if (daily) {
          const existing = db.prepare('SELECT * FROM medicines_doses WHERE medicine_id = ? AND date = ? AND slot = ?').get(row.id, date, slotTime) as DoseRow | undefined;
          if (existing && (existing.status === 'taken' || status === 'skipped')) {
            throw httpError(409, 'already_logged', `The ${slotTime} dose was already ${loggedText(existing)}.`);
          }
          // It was marked skipped, and has been taken after all: the skip makes way (it stays on the record).
          if (existing) {
            db.prepare(`UPDATE medicines_doses SET status = 'undone', slot = ?, undone_at = ?, undone_by = ? WHERE id = ?`).run(`x:${existing.id}`, nowIso_, viewer.memberId, existing.id);
          }
        } else {
          const taken = store.takenTimes(row.id);
          const problem = limitError(row, at, taken, viewer.role === 'child');
          if (problem && !input.override) throw problem;
          const tap = taken.find((t) => Math.abs(t - at) < DOUBLE_TAP_MINUTES * 60_000);
          if (tap !== undefined && !input.override && !problem) {
            throw httpError(409, 'double_tap', `A dose was logged at ${clockText(new Date(tap).toISOString())}, a moment ago. Is this really another one?`);
          }
          override = Boolean(input.override && (problem || tap !== undefined));
        }
        const takes = status === 'taken' && row.stock !== null && row.stock > 0;
        try {
          db.prepare(
            `INSERT INTO medicines_doses (id, medicine_id, member_id, date, slot, slot_time, status, taken_at, logged_at, logged_by, note, override, override_reason, took_stock)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(doseId, row.id, row.member_id, date, daily ? slotTime : `n:${doseId}`, slotTime, status, takenAt, nowIso_, viewer.memberId, input.note ?? '', override ? 1 : 0, override ? (input.reason ?? '') : '', takes ? 1 : 0);
        } catch (err) {
          if ((err as { code?: string }).code?.startsWith('SQLITE_CONSTRAINT')) throw httpError(409, 'already_logged', `The ${slotTime ?? ''} dose has already been logged.`.replace('  ', ' '));
          throw err;
        }
        let left: number | null = null;
        let crossedLow = false;
        if (takes) {
          left = row.stock! - 1;
          crossedLow = row.low_stock_at !== null && left <= row.low_stock_at && row.low_stock_sent !== 1;
          db.prepare('UPDATE medicines SET stock = ?, low_stock_sent = ? WHERE id = ?').run(left, crossedLow ? 1 : row.low_stock_sent, row.id);
        }
        return { doseId, row, left, crossedLow, override };
      })
      .immediate();

    if (done.crossedLow && done.left !== null) {
      const n = lowStockNotice(owner, store.settingsOf(owner), done.row, done.left, carersOf(store, owner, done.row), done.doseId);
      void app.services.notify?.send({ kind: 'medicine', title: n.title, body: n.body, url: n.url, memberIds: n.memberIds, dedupeKey: n.dedupeKey, about: n.about }).catch(() => undefined);
    }
    changed();
    platform.record(owner, req, {
      action: status === 'taken' ? 'completed' : 'skipped',
      recordType: 'dose',
      recordId: done.doseId,
      summary: `${whoIs(store, req)} logged a ${status === 'skipped' ? 'skipped ' : ''}dose ${forWhom(owner, viewer.memberId)}${done.override ? ', past the limits' : ''}`,
      url: '/medicines',
    }, done.row);
    return store.medicine(viewer, id);
  }

  app.post('/api/medicines/:id/log', (req) => oneAtATime(idOf(req), () => logDose(req, idOf(req), req.body)));

  /** Undo the most recent log of a medicine, within the window. It stays on the record, marked undone. */
  app.post('/api/medicines/logs/:logId/undo', async (req): Promise<Medicine> => {
    const viewer = viewerOf(req);
    const found = store.q.dose.get(idOf(req, 'logId')) as DoseRow | undefined;
    if (!found) throw notFound('No such log');
    const { row: medicine, owner } = store.medicineFor(viewer, found.medicine_id);
    return oneAtATime(found.medicine_id, async () => {
      db.transaction(() => {
        const d = store.q.dose.get(found.id) as DoseRow;
        if (d.status !== 'taken' && d.status !== 'skipped') throw httpError(409, 'already_undone', 'That log has already been undone');
        const latest = store.q.latestLog.get(d.medicine_id) as DoseRow | undefined;
        if (!latest || latest.id !== d.id) throw httpError(409, 'not_latest', 'Only the most recent log can be undone');
        if (store.clock.now().getTime() - Date.parse(d.logged_at) > MEDICINE_UNDO_MINUTES * 60_000) {
          throw httpError(409, 'undo_expired', `A log can be undone for ${MEDICINE_UNDO_MINUTES} minutes after it was made`);
        }
        if (!isGrownUp(viewer.role) && d.logged_by !== viewer.memberId) throw forbidden('Only the person who logged it, or a grown-up, can undo this');
        db.prepare(`UPDATE medicines_doses SET status = 'undone', slot = ?, undone_at = ?, undone_by = ? WHERE id = ?`).run(`x:${d.id}`, store.clock.now().toISOString(), viewer.memberId, d.id);
        // Back above the line: the next time it runs low is news again.
        if (d.took_stock === 1) {
          db.prepare('UPDATE medicines SET stock = stock + 1, low_stock_sent = CASE WHEN low_stock_at IS NULL OR stock + 1 > low_stock_at THEN 0 ELSE low_stock_sent END WHERE id = ? AND stock IS NOT NULL').run(d.medicine_id);
        }
      }).immediate();
      changed();
      platform.record(owner, req, { action: 'undone', recordType: 'dose', recordId: found.id, summary: `${whoIs(store, req)} undid a dose log ${forWhom(owner, viewer.memberId)}`, url: '/medicines' }, medicine);
      return store.medicine(viewer, found.medicine_id);
    });
  });

  return { logDose, oneAtATime };
}
