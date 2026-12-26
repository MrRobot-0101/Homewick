/**
 * Chores — the housework rota.
 *
 * Data model
 *  - `chores`            one row per chore definition.
 *  - `chore_completions` a ledger of ticked-off occurrences. Each row
 *    snapshots the points (and title) at completion time, so editing or
 *    deleting a chore later never rewrites leaderboard history.
 *
 * Occurrence ids
 *  - `${choreId}:${date}` for every chore, EXCEPT
 *  - `${choreId}:${date}:${memberId}` for a `fixed` chore with two or more
 *    assignees, where each assignee gets their own occurrence ("everyone
 *    tidies their own room"). Those occurrences are completed independently;
 *    the complete/undo routes take an optional `assigneeId` to say which one.
 *
 * Deleting a chore
 *  - The chore row is removed, so it disappears from every schedule (past and
 *    future). Its completion rows are deliberately kept: points already earned
 *    stay on the leaderboard.
 *
 * Leaderboard ranges are matched against the occurrence's due date (the day
 * the chore was for), so a week's leaderboard always equals the ticks visible
 * in that week's schedule, even if Sunday's chore was ticked on Monday.
 */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { CHORE_ADULT_LOOKBACK_DAYS, CHORE_CHILD_LOOKBACK_DAYS, type Chore, type ChoreOccurrence, type ID, type IsoDate, type LeaderboardEntry, type Member } from '@homewick/shared';
import type { AuthContext, HomewickModule } from '../../core/types.js';
import { addDays, badRequest, forbidden, httpError, isCalendarDay, localDate, newId, notFound, nowIso, parse } from '../../core/util.js';
import { handleSubject, type SubjectState } from '../../core/notification-subjects.js';
import { daysBetween, dueDates, dueOn, isRealDate, normaliseRRule, type DueDate } from './recurrence.js';
import { choresPlatform } from './platform.js';

/** Longest range the HTTP schedule route will expand (inclusive of both ends). */
const MAX_SCHEDULE_DAYS = 120;
/** Hard ceiling for in-process callers of the service, which silently clamps instead of failing. */
const MAX_SERVICE_DAYS = 366;
const DEFAULT_ICON = '🧹';

interface ChoreRow {
  id: string;
  title: string;
  icon: string;
  points: number;
  assignee_ids: string;
  rotation: Chore['rotation'];
  rrule: string | null;
  start_date: string;
  active: number;
  created_at: string;
}

interface CompletionRow {
  id: number;
  chore_id: string;
  date: string;
  /** '' for a chore-wide tick, or the assignee's member id for per-assignee (`fixed`) ticks. */
  slot: string;
  done_by: string | null;
  done_at: string;
  points: number;
  title: string;
}

/** One expected tick for a chore on a day. */
interface Slot {
  assigneeId: ID | null;
  /** Storage key in `chore_completions.slot`. */
  key: string;
  /** True when the chore has several per-assignee occurrences that day. */
  multi: boolean;
  /** First (or only) slot of the day; inherits chore-wide ticks made before the chore became per-assignee. */
  first: boolean;
}

const isoDate = z.string().refine(isRealDate, 'Expected a date like 2026-12-06');

const fields = {
  title: z.string().trim().min(1, 'Give the chore a name').max(80),
  icon: z.string().trim().min(1).max(16),
  points: z.number().int().min(0).max(100),
  assigneeIds: z.array(z.string().min(1)).max(50),
  rotation: z.enum(['fixed', 'rotate', 'anyone']),
  rrule: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().max(500).nullable()),
  startDate: isoDate.refine((d) => isCalendarDay(d), 'Pick a start date between 1900 and 2200'),
  active: z.boolean(),
};

const createSchema = z.object({
  title: fields.title,
  icon: fields.icon.optional(),
  points: fields.points.optional(),
  assigneeIds: fields.assigneeIds.optional(),
  rotation: fields.rotation.optional(),
  rrule: fields.rrule.optional(),
  startDate: fields.startDate.optional(),
  active: fields.active.optional(),
});
const patchSchema = createSchema.partial();

const completeSchema = z.object({
  date: isoDate,
  /** Who did it. Defaults to the signed-in member. */
  memberId: z.string().min(1).nullish(),
  /** Which per-assignee occurrence is being ticked (only meaningful for multi-assignee `fixed` chores). */
  assigneeId: z.string().min(1).nullish(),
});
type CompleteInput = z.infer<typeof completeSchema>;
const undoQuery = z.object({ date: isoDate, assigneeId: z.string().min(1).optional() });
const rangeQuery = z.object({ from: isoDate.optional(), to: isoDate.optional() });

/** How far back a tick may be for: a week for children and the wall display (the week view), a month for grown-ups correcting the record. */

/** How far either side of today the rota can be asked about. */
const SCHEDULE_YEARS = 10;
const RANGE_MESSAGE = `pick a date within ${SCHEDULE_YEARS} years of today`;

const byText = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);

function register(app: FastifyInstance): void {
  const db = app.db;
  const q = {
    all: db.prepare('SELECT * FROM chores ORDER BY created_at, title'),
    active: db.prepare('SELECT * FROM chores WHERE active = 1'),
    one: db.prepare('SELECT * FROM chores WHERE id = ?'),
    insert: db.prepare(
      `INSERT INTO chores (id, title, icon, points, assignee_ids, rotation, rrule, start_date, active, created_at)
       VALUES (@id, @title, @icon, @points, @assignee_ids, @rotation, @rrule, @start_date, @active, @created_at)`,
    ),
    update: db.prepare(
      `UPDATE chores SET title = @title, icon = @icon, points = @points, assignee_ids = @assignee_ids,
         rotation = @rotation, rrule = @rrule, start_date = @start_date, active = @active WHERE id = @id`,
    ),
    remove: db.prepare('DELETE FROM chores WHERE id = ?'),
    completionsInRange: db.prepare('SELECT * FROM chore_completions WHERE date >= ? AND date <= ? ORDER BY done_at, id'),
    completionsOn: db.prepare('SELECT * FROM chore_completions WHERE chore_id = ? AND date = ? ORDER BY done_at, id'),
    insertCompletion: db.prepare(
      `INSERT OR IGNORE INTO chore_completions (chore_id, date, slot, done_by, done_at, points, title)
       VALUES (@chore_id, @date, @slot, @done_by, @done_at, @points, @title)`,
    ),
    deleteCompletion: db.prepare('DELETE FROM chore_completions WHERE id = ?'),
    leaderboard: db.prepare(
      `SELECT done_by AS memberId, COALESCE(SUM(points), 0) AS points, COUNT(*) AS completed
         FROM chore_completions
        WHERE done_by IS NOT NULL AND date >= ? AND date <= ?
        GROUP BY done_by`,
    ),
  };

  const today = (): IsoDate => localDate(app.settings.get().timezone);
  const inRota = (date: string): boolean => {
    const t = today();
    const year = Number(t.slice(0, 4));
    return isCalendarDay(date, `${year - SCHEDULE_YEARS}${t.slice(4)}`, `${year + SCHEDULE_YEARS}${t.slice(4)}`);
  };
  const platform = choresPlatform(app);

  /* ───────────────────────────── Chore rows ───────────────────────────── */

  const parseIds = (json: string): string[] => {
    try {
      const v: unknown = JSON.parse(json);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };

  /** Row → API shape. Assignees who have since left the household are dropped. */
  const toChore = (r: ChoreRow, memberIds: Set<string>): Chore => ({
    id: r.id,
    title: r.title,
    icon: r.icon,
    points: r.points,
    assigneeIds: parseIds(r.assignee_ids).filter((id) => memberIds.has(id)),
    rotation: r.rotation,
    rrule: r.rrule,
    startDate: r.start_date,
    active: Boolean(r.active),
    createdAt: r.created_at,
  });

  const memberIdSet = (): Set<string> => new Set(app.listMembers().map((m) => m.id));

  function getChore(id: string): Chore {
    const row = q.one.get(id) as ChoreRow | undefined;
    if (!row) throw notFound('No such chore');
    return toChore(row, memberIdSet());
  }

  /** De-duplicate (keeping order) and make sure every assignee is a real member. */
  function cleanAssignees(ids: string[]): string[] {
    const known = memberIdSet();
    const out: string[] = [];
    for (const id of ids) {
      if (!known.has(id)) throw badRequest('assigneeIds: no such family member');
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }

  function cleanRRule(value: string | null, startDate: IsoDate): string | null {
    if (value === null) return null;
    try {
      return normaliseRRule(value, startDate);
    } catch (err) {
      throw badRequest(`rrule: ${(err as Error).message}`);
    }
  }

  /* ───────────────────────────── Occurrences ───────────────────────────── */

  /** Who is expected to tick the chore on its `index`-th occurrence. */
  function slotsFor(chore: Chore, index: number): Slot[] {
    const ids = chore.assigneeIds;
    if (chore.rotation === 'anyone' || ids.length === 0) return [{ assigneeId: null, key: '', multi: false, first: true }];
    if (chore.rotation === 'rotate') return [{ assigneeId: ids[index % ids.length], key: '', multi: false, first: true }];
    const multi = ids.length > 1;
    return ids.map((id, i) => ({ assigneeId: id, key: id, multi, first: i === 0 }));
  }

  /**
   * The completion that ticks a slot. Tolerant of the chore having been edited
   * since (rotation or assignees changed), so old ticks keep showing as done.
   */
  function matchCompletion(rows: CompletionRow[] | undefined, slot: Slot): CompletionRow | undefined {
    if (!rows || rows.length === 0) return undefined;
    const exact = rows.find((r) => r.slot === slot.key);
    if (exact) return exact;
    if (slot.multi) return slot.first ? rows.find((r) => r.slot === '') : undefined;
    return rows.find((r) => r.slot === '') ?? rows[0];
  }

  function toOccurrence(chore: Chore, date: IsoDate, slot: Slot, done: CompletionRow | undefined): ChoreOccurrence {
    return {
      id: slot.multi ? `${chore.id}:${date}:${slot.assigneeId}` : `${chore.id}:${date}`,
      choreId: chore.id,
      title: chore.title,
      icon: chore.icon,
      // Once ticked, show what was actually awarded rather than today's value.
      points: done ? done.points : chore.points,
      date,
      assigneeId: slot.assigneeId,
      done: Boolean(done),
      doneBy: done ? done.done_by : null,
      doneAt: done ? done.done_at : null,
    };
  }

  function schedule(from: IsoDate, to: IsoDate): ChoreOccurrence[] {
    if (!isRealDate(from) || !isRealDate(to) || to < from || !inRota(from) || !inRota(to)) return [];
    if (daysBetween(from, to) > MAX_SERVICE_DAYS) to = addDays(from, MAX_SERVICE_DAYS);

    const members = memberIdSet();
    const chores = (q.active.all() as ChoreRow[]).map((r) => toChore(r, members));
    if (chores.length === 0) return [];

    const completions = new Map<string, CompletionRow[]>();
    for (const row of q.completionsInRange.all(from, to) as CompletionRow[]) {
      const key = `${row.chore_id}|${row.date}`;
      const list = completions.get(key);
      if (list) list.push(row);
      else completions.set(key, [row]);
    }

    const out: { occ: ChoreOccurrence; order: number }[] = [];
    for (const chore of chores) {
      for (const due of dueDates(chore.rrule, chore.startDate, from, to)) {
        const rows = completions.get(`${chore.id}|${due.date}`);
        slotsFor(chore, due.index).forEach((slot, order) => {
          out.push({ occ: toOccurrence(chore, due.date, slot, matchCompletion(rows, slot)), order });
        });
      }
    }
    out.sort(
      (a, b) =>
        (a.occ.date < b.occ.date ? -1 : a.occ.date > b.occ.date ? 1 : 0) ||
        byText(a.occ.title, b.occ.title) ||
        (a.occ.choreId < b.occ.choreId ? -1 : a.occ.choreId > b.occ.choreId ? 1 : 0) ||
        a.order - b.order,
    );
    return out.map((x) => x.occ);
  }

  /** A 400 when `date` is further back than this person may change: the same for ticking and for undoing. */
  function requireRecent(auth: AuthContext, date: IsoDate, what: 'tick off' | 'change'): void {
    const grownUp = auth.role === 'admin' || auth.role === 'adult';
    if (date < addDays(today(), -(grownUp ? CHORE_ADULT_LOOKBACK_DAYS : CHORE_CHILD_LOOKBACK_DAYS))) {
      throw badRequest(grownUp ? 'date: that is too long ago to change' : `date: that is too long ago to ${what} here. Ask a grown-up`);
    }
  }

  /** The chore's due date record on `date`, or a 400 when it does not occur then. */
  function requireDue(chore: Chore, date: IsoDate): DueDate {
    const due = dueOn(chore.rrule, chore.startDate, date);
    if (!due) throw badRequest(`"${chore.title}" is not due on ${date}`);
    return due;
  }

  const completionsOn = (choreId: string, date: IsoDate) => q.completionsOn.all(choreId, date) as CompletionRow[];

  function notifyAdults(chore: Chore, date: IsoDate, slot: Slot, doer: Member, points: number): void {
    const adults = app
      .listMembers()
      .filter((m) => m.role !== 'child' && m.id !== doer.id)
      .map((m) => m.id);
    if (adults.length === 0) return;
    const pointsText = points === 1 ? '1 point' : `${points} points`;
    // Fire and forget: a notification problem must never fail the tick itself.
    void Promise.resolve()
      .then(() =>
        app.services.notify?.send({
          kind: 'chore',
          title: `${doer.name} finished a chore`,
          body: `${chore.icon} ${chore.title}${points > 0 ? ` · ${pointsText}` : ''}`,
          url: '/chores',
          memberIds: adults,
          exceptMemberId: doer.id,
          dedupeKey: `chore-done:${chore.id}:${date}:${slot.key}:${doer.id}`,
        }),
      )
      .catch((err: unknown) => app.log.warn({ err }, 'chore completion notification failed'));
  }

  /**
   * Tick off one turn of a chore. The route and a notification's button both come through here, so every rule (who may tick
   * what, how far back, whose turn) is the same. `body.date` and `body.assigneeId` are always explicit for the button.
   */
  function completeChore(req: FastifyRequest, id: string, body: CompleteInput): ChoreOccurrence {
    const auth = req.auth as AuthContext;
    const chore = getChore(id);

    if (auth.role === 'child' && body.memberId && body.memberId !== auth.memberId) {
      throw forbidden('You can only tick off chores as yourself');
    }
    const members = app.listMembers();
    if (body.memberId && !members.some((m) => m.id === body.memberId)) throw badRequest('memberId: no such family member');
    if (!chore.active) throw badRequest(`"${chore.title}" is paused at the moment`);

    if (body.date > today()) throw badRequest('date: that day has not happened yet');
    requireRecent(auth, body.date, 'tick off');
    const due = requireDue(chore, body.date);
    const slots = slotsFor(chore, due.index);
    const rows = completionsOn(chore.id, body.date);
    const actor = body.memberId ?? auth.memberId;

    let slot: Slot | undefined;
    if (slots.length === 1) {
      slot = slots[0];
    } else if (body.assigneeId) {
      slot = slots.find((s) => s.assigneeId === body.assigneeId);
      if (!slot) throw badRequest('assigneeId: that person is not assigned to this chore');
    } else {
      slot = slots.find((s) => s.assigneeId === actor);
      if (!slot) {
        const open = slots.filter((s) => !matchCompletion(rows, s));
        if (open.length === 0) slot = slots[0];
        else if (open.length === 1) slot = open[0];
        else throw badRequest('Say whose turn you are ticking off (assigneeId)');
      }
    }

    const existing = matchCompletion(rows, slot);
    if (existing) return toOccurrence(chore, body.date, slot, existing);
    if (auth.role === 'child' && slot.assigneeId && slot.assigneeId !== auth.memberId) {
      throw forbidden("That is someone else's turn. Ask a grown-up to tick it off");
    }

    // A wall display that doesn't say who did it credits the person it was assigned to.
    const doneBy = actor ?? slot.assigneeId;
    const inserted = q.insertCompletion.run({
      chore_id: chore.id,
      date: body.date,
      slot: slot.key,
      done_by: doneBy,
      done_at: nowIso(),
      points: chore.points,
      title: chore.title,
    });
    app.bus.publish('chores');
    if (inserted.changes) platform.completed(req, chore, doneBy, body.date, chore.points);

    const doer = doneBy ? members.find((m) => m.id === doneBy) : undefined;
    if (doer?.role === 'child') notifyAdults(chore, body.date, slot, doer, chore.points);

    return toOccurrence(chore, body.date, slot, matchCompletion(completionsOn(chore.id, body.date), slot));
  }

  /* ─────────────────────────────── Routes ─────────────────────────────── */

  app.get('/api/chores', async (): Promise<Chore[]> => {
    const members = memberIdSet();
    return (q.all.all() as ChoreRow[]).map((r) => toChore(r, members));
  });

  app.post('/api/chores', { config: { adult: true } }, async (req): Promise<Chore> => {
    const body = parse(createSchema, req.body);
    const assigneeIds = cleanAssignees(body.assigneeIds ?? []);
    const startDate = body.startDate ?? today();
    const row: ChoreRow = {
      id: newId(),
      title: body.title,
      icon: body.icon ?? DEFAULT_ICON,
      points: body.points ?? 1,
      assignee_ids: JSON.stringify(assigneeIds),
      rotation: body.rotation ?? (assigneeIds.length > 0 ? 'fixed' : 'anyone'),
      rrule: cleanRRule(body.rrule ?? null, startDate),
      start_date: startDate,
      active: body.active === false ? 0 : 1,
      created_at: nowIso(),
    };
    q.insert.run(row);
    app.bus.publish('chores');
    platform.created(req, row);
    return getChore(row.id);
  });

  app.patch<{ Params: { id: string } }>('/api/chores/:id', { config: { adult: true } }, async (req): Promise<Chore> => {
    const row = q.one.get(req.params.id) as ChoreRow | undefined;
    if (!row) throw notFound('No such chore');
    const body = parse(patchSchema, req.body ?? {});
    const startDate = body.startDate ?? row.start_date;
    // Re-check the rule whenever it or the start date moves: together they decide which days exist.
    const rrule =
      body.rrule === undefined && body.startDate === undefined ? row.rrule : cleanRRule(body.rrule === undefined ? row.rrule : body.rrule, startDate);
    q.update.run({
      id: row.id,
      title: body.title ?? row.title,
      icon: body.icon ?? row.icon,
      points: body.points ?? row.points,
      assignee_ids: body.assigneeIds ? JSON.stringify(cleanAssignees(body.assigneeIds)) : row.assignee_ids,
      rotation: body.rotation ?? row.rotation,
      rrule,
      start_date: startDate,
      active: body.active === undefined ? row.active : body.active ? 1 : 0,
    });
    app.bus.publish('chores');
    const after = getChore(row.id);
    platform.updated(req, row, after);
    return after;
  });

  app.delete<{ Params: { id: string } }>('/api/chores/:id', { config: { adult: true } }, async (req) => {
    const existing = q.one.get(req.params.id) as ChoreRow | undefined;
    if (!existing) throw notFound('No such chore');
    // Completions stay behind on purpose: earned points remain on the leaderboard.
    q.remove.run(req.params.id);
    app.bus.publish('chores');
    platform.deleted(req, { ...existing });
    return { ok: true };
  });

  app.get('/api/chores/schedule', async (req): Promise<ChoreOccurrence[]> => {
    const range = parse(rangeQuery, req.query);
    const from = range.from ?? today();
    if (!inRota(from)) throw badRequest(`from: ${RANGE_MESSAGE}`);
    const to = range.to ?? addDays(from, 6);
    if (!inRota(to)) throw badRequest(`to: ${RANGE_MESSAGE}`);
    if (to < from) throw badRequest('to: must not be before from');
    if (daysBetween(from, to) > MAX_SCHEDULE_DAYS) throw badRequest(`Ask for at most ${MAX_SCHEDULE_DAYS} days at a time`);
    return schedule(from, to);
  });

  app.get('/api/chores/leaderboard', async (req): Promise<LeaderboardEntry[]> => {
    const range = parse(rangeQuery, req.query);
    const from = range.from ?? '0000-01-01';
    const to = range.to ?? '9999-12-31';
    if (to < from) throw badRequest('to: must not be before from');
    const totals = new Map<string, { points: number; completed: number }>();
    for (const r of q.leaderboard.all(from, to) as { memberId: string; points: number; completed: number }[]) {
      totals.set(r.memberId, { points: r.points, completed: r.completed });
    }
    return app
      .listMembers()
      .map((m) => ({ name: m.name, entry: { memberId: m.id, points: totals.get(m.id)?.points ?? 0, completed: totals.get(m.id)?.completed ?? 0 } }))
      .sort((a, b) => b.entry.points - a.entry.points || byText(a.name, b.name))
      .map((x) => x.entry);
  });

  app.post<{ Params: { id: string } }>(
    '/api/chores/:id/complete',
    { config: { displayWritable: true } },
    async (req): Promise<ChoreOccurrence> => {
      getChore(req.params.id); // no such chore is reported before anything about the body
      return completeChore(req, req.params.id, parse(completeSchema, req.body));
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/chores/:id/complete',
    { config: { displayWritable: true } },
    async (req): Promise<ChoreOccurrence> => {
      const auth = req.auth as AuthContext;
      const chore = getChore(req.params.id);
      const query = parse(undoQuery, req.query);
      if (!inRota(query.date)) throw badRequest(`date: ${RANGE_MESSAGE}`);
      requireRecent(auth, query.date, 'change');
      const due = requireDue(chore, query.date);
      const slots = slotsFor(chore, due.index);
      let rows = completionsOn(chore.id, query.date);

      let slot: Slot | undefined;
      if (slots.length === 1) {
        slot = slots[0];
      } else if (query.assigneeId) {
        slot = slots.find((s) => s.assigneeId === query.assigneeId);
        if (!slot) throw badRequest('assigneeId: that person is not assigned to this chore');
      } else {
        const done = slots.filter((s) => matchCompletion(rows, s));
        const own = slots.find((s) => s.assigneeId === auth.memberId);
        if (own && done.includes(own)) slot = own;
        else if (done.length === 1) slot = done[0];
        else if (done.length === 0) slot = own ?? slots[0];
        else throw badRequest('Say whose tick you are undoing (assigneeId)');
      }

      let removed = false;
      for (let hit = matchCompletion(rows, slot); hit; hit = matchCompletion(rows, slot)) {
        if (auth.role === 'child' && hit.done_by !== auth.memberId) throw forbidden('You can only undo chores you ticked off yourself');
        q.deleteCompletion.run(hit.id);
        removed = true;
        rows = completionsOn(chore.id, query.date);
      }
      if (removed) {
        app.bus.publish('chores');
        platform.undone(req, chore, query.date);
      }
      return toOccurrence(chore, query.date, slot, undefined);
    },
  );

  /* ─────────────────────── Notifications about chores ─────────────────────── */

  /**
   * One person's turn at a chore on a day, as things are now: the slot (or why there is none) and its tick. Only reads.
   * `slot` is the member whose turn it was when the reminder was written, so a chore handed to someone else, made
   * "anyone", paused, deleted or no longer due that day all come out as `gone`.
   */
  function turnOf(choreId: string, date: IsoDate, assigneeId: string): { chore: Chore; slot: Slot; done: CompletionRow | undefined } | null {
    const row = q.one.get(choreId) as ChoreRow | undefined;
    if (!row || !isRealDate(date)) return null;
    const chore = toChore(row, memberIdSet());
    if (!chore.active) return null;
    const due = dueOn(chore.rrule, chore.startDate, date);
    if (!due) return null;
    const slot = slotsFor(chore, due.index).find((s) => s.assigneeId === assigneeId);
    if (!slot) return null;
    return { chore, slot, done: matchCompletion(completionsOn(chore.id, date), slot) };
  }

  /** A notification is only ever about the day it was written: afterwards it has run out, whatever happened to the chore. */
  const dayState = (date: string | undefined): 'today' | 'past' | 'other' => (!date ? 'other' : date === today() ? 'today' : date < today() ? 'past' : 'other');

  // "Your turn: Hoover" at four o'clock. One button, and only for the one person whose turn it is.
  handleSubject(app, 'chore', {
    topics: ['chores'],
    state(about, memberId): SubjectState {
      const day = dayState(about.date);
      if (day === 'past') return { open: false, how: 'expired' };
      if (day === 'other' || !about.slot || about.slot !== memberId || !app.listMembers().some((m) => m.id === memberId)) return { open: false, how: 'gone' };
      const turn = turnOf(about.id, about.date!, about.slot);
      if (!turn) return { open: false, how: 'gone' };
      if (turn.done) return { open: false, how: 'done', by: turn.done.done_by };
      return { open: true, actions: ['done'] };
    },
    act(req, about) {
      // The day and the person come from what the server wrote down, never from the request, and never from "now".
      if (dayState(about.date) !== 'today' || !about.slot) throw httpError(409, 'out_of_date', 'That reminder is out of date. Open Homewick to see where things are');
      // A chore that has been handed on since is not ticked for somebody else: the route would take its only turn whoever it is.
      if (!turnOf(about.id, about.date!, about.slot)) throw httpError(409, 'out_of_date', 'That chore is no longer yours today. Open Homewick to see where things are');
      completeChore(req, about.id, { date: about.date!, assigneeId: about.slot });
    },
  });

  // "3 chores still to do today": nothing to press, it simply goes once all of that person's own turns are done.
  handleSubject(app, 'chores-day', {
    topics: ['chores'],
    state(about, memberId): SubjectState {
      const day = dayState(about.date);
      if (day === 'past') return { open: false, how: 'expired' };
      if (day === 'other' || about.id !== memberId || !app.listMembers().some((m) => m.id === memberId)) return { open: false, how: 'gone' };
      const mine = schedule(about.date!, about.date!).filter((c) => c.assigneeId === memberId);
      if (mine.some((c) => !c.done)) return { open: true };
      return mine.length ? { open: false, how: 'done', by: mine[mine.length - 1]!.doneBy } : { open: false, how: 'gone' };
    },
  });

  app.services.chores = { schedule };
}

const mod: HomewickModule = {
  name: 'chores',
  migrations: [
    {
      id: 'chores-001-init',
      sql: `
        CREATE TABLE chores (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          icon TEXT NOT NULL,
          points INTEGER NOT NULL DEFAULT 1,
          assignee_ids TEXT NOT NULL DEFAULT '[]',
          rotation TEXT NOT NULL DEFAULT 'anyone',
          rrule TEXT,
          start_date TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
        -- A ledger: no foreign key to chores, so history survives a chore being deleted.
        CREATE TABLE chore_completions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          chore_id TEXT NOT NULL,
          date TEXT NOT NULL,
          slot TEXT NOT NULL DEFAULT '',
          done_by TEXT REFERENCES members(id) ON DELETE SET NULL,
          done_at TEXT NOT NULL,
          points INTEGER NOT NULL,
          title TEXT NOT NULL,
          UNIQUE (chore_id, date, slot)
        );
        CREATE INDEX chore_completions_date ON chore_completions (date);
        CREATE INDEX chore_completions_done_by ON chore_completions (done_by);
      `,
    },
  ],
  register,
};

export default mod;
