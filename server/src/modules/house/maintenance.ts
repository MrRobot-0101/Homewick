/**
 * Household maintenance: jobs that come round (the boiler service, gutters, alarm tests) and
 * one-offs. "Done" keeps a history line and rolls the next date forward.
 */
import { z } from 'zod';
import type { AgendaItem, CostItem, HouseJob, HouseJobDone, HouseJobStatus, HouseJobTemplate, IsoDate } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import type { FastifyRequest } from 'fastify';
import type { AgendaActions } from '../../core/registry.js';
import { addDays, badRequest, forbidden, httpError, newId, notFound, nowIso, parse } from '../../core/util.js';
import { pickSameBill } from '../../core/same-bill.js';
import {
  ADULT,
  addMonths,
  agendaItem,
  isGrownUp,
  NEAR_DAYS,
  daysBetween,
  idParam,
  inRange,
  insertRow,
  jsonNumbers,
  money,
  pounds,
  tidyReminders,
  toColumns,
  updateRow,
  zDate,
  zMoney,
  zName,
  zReminders,
  zText,
  type HouseCtx,
} from './common.js';
import { changesOf, gbp, keepDeleted, logActivity, removeFiles, removeFilesLater, text, yesNo } from './platform.js';

export const maintenanceMigrations: Migration[] = [
  {
    id: 'house-004-jobs',
    sql: `
      CREATE TABLE house_jobs (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT '🔧',
        template_key TEXT,
        interval_months INTEGER,
        last_done TEXT,
        next_due TEXT,
        done_by TEXT NOT NULL DEFAULT 'us',
        contact_id TEXT,
        typical_cost REAL,
        notes TEXT NOT NULL DEFAULT '',
        remind_days_before TEXT NOT NULL DEFAULT '[14,1]',
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX house_jobs_by_due ON house_jobs (archived, next_due);
      CREATE TABLE house_job_history (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES house_jobs(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        cost REAL,
        who TEXT NOT NULL DEFAULT '',
        contact_id TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX house_job_history_by_job ON house_job_history (job_id, date);
    `,
  },
  {
    // A per-job budget switch, and enough on each "done" line to put the job back as it was.
    id: 'house-009-job-budget-undo',
    sql: `
      ALTER TABLE house_jobs ADD COLUMN in_budget INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE house_job_history ADD COLUMN moved INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE house_job_history ADD COLUMN prev_next_due TEXT;
      ALTER TABLE house_job_history ADD COLUMN prev_archived INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE house_job_history ADD COLUMN rolled_to TEXT;
    `,
  },
];

/** A job counts as "due soon" from this many days out. */
export const JOB_SOON_DAYS = 30;
const DEFAULT_REMINDERS = [14, 1];

type Template = Omit<HouseJobTemplate, 'active'>;

/** Starter jobs for a UK home. Keys are stable: jobs remember which template they came from. */
export const JOB_TEMPLATES: Template[] = [
  {
    key: 'boiler-service',
    title: 'Boiler service',
    icon: '🔥',
    intervalMonths: 12,
    doneBy: 'tradesperson',
    typicalCost: 90,
    why: 'Keeps it safe and efficient, and most boiler warranties are only valid with a yearly service by a Gas Safe registered engineer.',
    remindDaysBefore: [30, 14, 1],
    bestMonth: null,
  },
  {
    key: 'gas-safety',
    title: 'Gas safety check',
    icon: '🧯',
    intervalMonths: 12,
    doneBy: 'tradesperson',
    typicalCost: 60,
    why: 'Not a legal must for owners as it is for landlords, but a yearly look at the hob, fire and pipework by a Gas Safe engineer is recommended. It is often done with the boiler service.',
    remindDaysBefore: DEFAULT_REMINDERS,
    bestMonth: null,
  },
  {
    key: 'smoke-alarms',
    title: 'Test smoke and CO alarms',
    icon: '🚨',
    intervalMonths: 1,
    doneBy: 'us',
    typicalCost: null,
    why: 'Press the test button on every alarm. Change the batteries once a year and replace the alarms themselves after ten.',
    remindDaysBefore: [0],
    bestMonth: null,
  },
  {
    key: 'boiler-pressure',
    title: 'Check the boiler pressure',
    icon: '🧭',
    intervalMonths: 3,
    doneBy: 'us',
    typicalCost: null,
    why: 'The gauge should sit between 1 and 2 bar when the heating is cold. Top it up with the filling loop if it has dropped.',
    remindDaysBefore: [0],
    bestMonth: null,
  },
  {
    key: 'bleed-radiators',
    title: 'Bleed the radiators',
    icon: '🌡️',
    intervalMonths: 12,
    doneBy: 'us',
    typicalCost: null,
    why: 'Lets trapped air out so they heat evenly. Best done just before the heating goes back on.',
    remindDaysBefore: [7, 0],
    bestMonth: 10,
  },
  {
    key: 'gutters',
    title: 'Clear the gutters',
    icon: '🍂',
    intervalMonths: 12,
    doneBy: 'us',
    typicalCost: null,
    why: 'Once the leaves are down. Blocked gutters overflow down the walls and cause damp.',
    remindDaysBefore: DEFAULT_REMINDERS,
    bestMonth: 11,
  },
  {
    key: 'chimney-sweep',
    title: 'Chimney sweep',
    icon: '🧹',
    intervalMonths: 12,
    doneBy: 'tradesperson',
    typicalCost: 70,
    why: 'Once a year if you have an open fire or a wood burner, before you start lighting it again.',
    remindDaysBefore: DEFAULT_REMINDERS,
    bestMonth: 9,
  },
  {
    key: 'eicr',
    title: 'Electrical safety check (EICR)',
    icon: '⚡',
    intervalMonths: 120,
    doneBy: 'tradesperson',
    typicalCost: 200,
    why: 'A registered electrician checks the wiring and fuse box. Recommended every ten years for a home you own, and when you move in if there is no recent report.',
    remindDaysBefore: [30, 7],
    bestMonth: null,
  },
  {
    key: 'ev-charger',
    title: 'Service the EV charger',
    icon: '🔌',
    intervalMonths: 12,
    doneBy: 'tradesperson',
    typicalCost: 80,
    why: 'A yearly look-over keeps it safe, and some makers ask for it to keep the warranty.',
    remindDaysBefore: DEFAULT_REMINDERS,
    bestMonth: null,
  },
  {
    key: 'descale',
    title: 'Descale shower heads and taps',
    icon: '🚿',
    intervalMonths: 3,
    doneBy: 'us',
    typicalCost: null,
    why: 'Hard water furs them up. Soak in descaler or white vinegar; it also keeps the water flowing cleanly.',
    remindDaysBefore: [0],
    bestMonth: null,
  },
  {
    key: 'appliance-filters',
    title: 'Clean the washing machine and dishwasher filters',
    icon: '🧺',
    intervalMonths: 3,
    doneBy: 'us',
    typicalCost: null,
    why: 'Stops smells and blockages, and helps both machines last.',
    remindDaysBefore: [0],
    bestMonth: null,
  },
  {
    key: 'roof-loft',
    title: 'Check the roof and loft',
    icon: '🏠',
    intervalMonths: 12,
    doneBy: 'us',
    typicalCost: null,
    why: 'Look for slipped tiles from the ground and damp patches in the loft — once a year, and after any big storm.',
    remindDaysBefore: [7, 0],
    bestMonth: 3,
  },
  {
    key: 'septic-tank',
    title: 'Empty the septic tank',
    icon: '🚽',
    intervalMonths: 12,
    doneBy: 'tradesperson',
    typicalCost: 200,
    why: 'Only if the house has one. Most need emptying about once a year.',
    remindDaysBefore: DEFAULT_REMINDERS,
    bestMonth: null,
  },
  {
    key: 'garden-spring',
    title: 'Garden: spring jobs',
    icon: '🌱',
    intervalMonths: 12,
    doneBy: 'us',
    typicalCost: null,
    why: 'First mow, feed the lawn, prune the roses, and check fences and the shed roof after winter.',
    remindDaysBefore: [7, 0],
    bestMonth: 3,
  },
  {
    key: 'garden-autumn',
    title: 'Garden: autumn jobs',
    icon: '🍁',
    intervalMonths: 12,
    doneBy: 'us',
    typicalCost: null,
    why: 'Rake the leaves, last mow, put the furniture away and turn off the outside tap before the first frost.',
    remindDaysBefore: [7, 0],
    bestMonth: 10,
  },
];
const templateFor = (key: string | null): Template | undefined => (key ? JOB_TEMPLATES.find((t) => t.key === key) : undefined);

/* ─────────────────────────────── Date rules (pure) ──────────────────────────── */

/** The first of `month` (1–12) that falls on or after `from`. */
export function nextFirstOfMonth(from: IsoDate, month: number): IsoDate {
  const year = Number(from.slice(0, 4));
  const candidate = `${year}-${String(month).padStart(2, '0')}-01`;
  return candidate >= from ? candidate : `${year + 1}-${String(month).padStart(2, '0')}-01`;
}

/**
 * When a job is next due after being done on `doneOn`.
 * Ordinary jobs come round `intervalMonths` after the day they were actually done. Yearly seasonal
 * jobs (gutters in November) go back to the start of their season rather than drifting: the next
 * first-of-the-month that is at least six months away.
 */
export function nextDueAfter(doneOn: IsoDate, intervalMonths: number | null, bestMonth: number | null = null): IsoDate | null {
  if (!intervalMonths) return null;
  if (bestMonth && intervalMonths === 12) return nextFirstOfMonth(addMonths(doneOn, 6), bestMonth);
  return addMonths(doneOn, intervalMonths);
}

/** Where a job stands today. */
export function jobStatus(nextDue: IsoDate | null, archived: boolean, today: IsoDate): { status: HouseJobStatus; daysLeft: number | null } {
  if (archived) return { status: 'done', daysLeft: null };
  if (!nextDue) return { status: 'unscheduled', daysLeft: null };
  const daysLeft = daysBetween(today, nextDue);
  return { status: daysLeft < 0 ? 'overdue' : daysLeft <= JOB_SOON_DAYS ? 'soon' : 'ok', daysLeft };
}

/* ─────────────────────────────────── Storage ────────────────────────────────── */

interface JobRow {
  id: string;
  title: string;
  icon: string;
  template_key: string | null;
  interval_months: number | null;
  last_done: string | null;
  next_due: string | null;
  done_by: string;
  contact_id: string | null;
  typical_cost: number | null;
  notes: string;
  remind_days_before: string;
  archived: number;
  in_budget: number;
  created_at: string;
}
/** Two identical "done"s this close together are one visit, not two. */
const REPEAT_WINDOW_MS = 2 * 60_000;

interface HistoryRow {
  id: string;
  job_id: string;
  date: string;
  cost: number | null;
  who: string;
  contact_id: string | null;
  notes: string;
  created_at: string;
  /** 1 when marking this done moved the job's dates on (an older visit filled in later does not). */
  moved: number;
  /** What the job's next date and "put away" flag were just before, so undoing can put them back. */
  prev_next_due: string | null;
  prev_archived: number;
  /** The next date this line set. Undo only restores while the job still holds it. */
  rolled_to: string | null;
}

const COLUMNS = {
  title: 'title',
  icon: 'icon',
  templateKey: 'template_key',
  intervalMonths: 'interval_months',
  lastDone: 'last_done',
  nextDue: 'next_due',
  doneBy: 'done_by',
  contactId: 'contact_id',
  typicalCost: 'typical_cost',
  notes: 'notes',
  archived: 'archived',
  inBudget: 'in_budget',
};

const fields = {
  title: zName(120),
  icon: z.string().trim().min(1).max(8),
  templateKey: z.string().max(40).nullable(),
  intervalMonths: z.number().int('expected a whole number of months').min(1).max(240).nullable(),
  lastDone: zDate.nullable(),
  nextDue: zDate.nullable(),
  doneBy: z.enum(['us', 'tradesperson']),
  contactId: z.string().min(1).max(40).nullable(),
  typicalCost: zMoney.nullable(),
  notes: zText(2000),
  remindDaysBefore: zReminders,
  archived: z.boolean(),
  inBudget: z.boolean(),
};
// With a template the title can be left to the template.
const createSchema = z.object(fields).partial();
const patchSchema = z.object(fields).partial();
const doneSchema = z.object({
  date: zDate.optional(),
  cost: zMoney.nullable().optional(),
  who: zText(80).optional(),
  contactId: z.string().min(1).max(40).nullable().optional(),
  notes: zText(1000).optional(),
  nextDue: zDate.nullable().optional(),
});

export interface MaintenanceStore {
  all(): HouseJob[];
  agenda(from: IsoDate, to: IsoDate): AgendaItem[];
  /** The "Done" button on a reminder for a job that is due soon. */
  agendaActions: AgendaActions;
  costs(): CostItem[];
  /** Typical spend over a year across the recurring jobs. */
  yearlyCost(): number;
}

/** What a recurring job costs over a year. */
export const yearlyJobCost = (typicalCost: number | null, intervalMonths: number | null): number =>
  typicalCost && intervalMonths ? money((typicalCost * 12) / intervalMonths) : 0;

/** One job as a household cost, or null when there is nothing to report. Exported for tests. */
export function jobCost(r: Pick<JobRow, 'id' | 'title' | 'template_key' | 'interval_months' | 'next_due' | 'typical_cost'>): CostItem | null {
  const cost = r.typical_cost;
  if (!cost || cost <= 0) return null;
  const base = {
    id: `job:${r.id}`,
    module: 'house',
    label: r.title,
    category: 'housing' as const,
    endsOn: null,
    url: `/house/maintenance?job=${r.id}`,
    estimated: true,
    kind: 'estimated' as const,
    // The yearly boiler service is something Renewals may hold too (as a service plan).
    subject: r.template_key === 'boiler-service' ? 'boiler-service' : null,
  };
  const every = r.interval_months;
  // A one-off only counts once it has a date.
  if (every === null) return r.next_due ? { ...base, amount: cost, frequency: 'one-off', nextDue: r.next_due } : null;
  if (every === 1) return { ...base, amount: cost, frequency: 'monthly', nextDue: r.next_due };
  if (every === 3) return { ...base, amount: cost, frequency: 'quarterly', nextDue: r.next_due };
  if (every === 12) return { ...base, amount: cost, frequency: 'yearly', nextDue: r.next_due };
  // Rarer than yearly with a date: the real bill on the real day (a ten-yearly check is £200 then, not £20 a year).
  if (every > 12 && r.next_due) return { ...base, amount: cost, frequency: 'one-off', nextDue: r.next_due };
  // Anything else is spread over the year, so there is no single payment to put a date on.
  return { ...base, amount: yearlyJobCost(cost, every), frequency: 'yearly', nextDue: null };
}

export function registerMaintenance(ctx: HouseCtx): MaintenanceStore {
  const { app, db } = ctx;

  const contactNames = (): Map<string, string> =>
    new Map((db.prepare('SELECT id, name FROM house_contacts').all() as { id: string; name: string }[]).map((c) => [c.id, c.name]));

  function toJob(r: JobRow, history: HistoryRow[], names: Map<string, string>, today: IsoDate): HouseJob {
    const s = jobStatus(r.next_due, r.archived === 1, today);
    const contactId = r.contact_id && names.has(r.contact_id) ? r.contact_id : null;
    return {
      id: r.id,
      title: r.title,
      icon: r.icon,
      templateKey: r.template_key,
      intervalMonths: r.interval_months,
      lastDone: r.last_done,
      nextDue: r.next_due,
      doneBy: r.done_by === 'tradesperson' ? 'tradesperson' : 'us',
      contactId,
      contactName: contactId ? names.get(contactId)! : null,
      typicalCost: r.typical_cost,
      notes: r.notes,
      remindDaysBefore: tidyReminders(jsonNumbers(r.remind_days_before)),
      archived: r.archived === 1,
      inBudget: r.in_budget === 1,
      createdAt: r.created_at,
      status: s.status,
      daysLeft: s.daysLeft,
      history: history.map(
        (h): HouseJobDone => ({
          id: h.id,
          date: h.date,
          cost: h.cost,
          who: h.who,
          contactId: h.contact_id && names.has(h.contact_id) ? h.contact_id : null,
          contactName: h.contact_id ? (names.get(h.contact_id) ?? null) : null,
          notes: h.notes,
        }),
      ),
    };
  }

  /** Overdue and soonest first, then unscheduled, finished one-offs last. */
  function all(): HouseJob[] {
    const rows = db.prepare('SELECT * FROM house_jobs ORDER BY archived, next_due IS NULL, next_due, title COLLATE NOCASE').all() as JobRow[];
    if (!rows.length) return [];
    const byJob = new Map<string, HistoryRow[]>();
    for (const h of db.prepare('SELECT * FROM house_job_history ORDER BY date DESC, created_at DESC').all() as HistoryRow[]) {
      const list = byJob.get(h.job_id);
      if (list) list.push(h);
      else byJob.set(h.job_id, [h]);
    }
    const names = contactNames();
    const today = ctx.today();
    return rows.map((r) => toJob(r, byJob.get(r.id) ?? [], names, today));
  }

  const getRow = (id: string): JobRow => {
    const row = db.prepare('SELECT * FROM house_jobs WHERE id = ?').get(id) as JobRow | undefined;
    if (!row) throw notFound('No such job');
    return row;
  };
  const one = (id: string): HouseJob => {
    const row = getRow(id);
    const history = db.prepare('SELECT * FROM house_job_history WHERE job_id = ? ORDER BY date DESC, created_at DESC').all(id) as HistoryRow[];
    return toJob(row, history, contactNames(), ctx.today());
  };
  const checkContact = (id: string | null | undefined): void => {
    if (id && !db.prepare('SELECT 1 FROM house_contacts WHERE id = ?').get(id)) throw badRequest('contactId: no such tradesperson');
  };
  const changed = () => {
    app.bus.publish('house');
    app.bus.publish('agenda');
    ctx.costsChanged();
  };

  app.get('/api/house/jobs', ADULT, async (): Promise<HouseJob[]> => all());

  app.get('/api/house/jobs/templates', ADULT, async (): Promise<HouseJobTemplate[]> => {
    const active = new Set((db.prepare('SELECT template_key FROM house_jobs WHERE template_key IS NOT NULL AND archived = 0').all() as { template_key: string }[]).map((r) => r.template_key));
    return JOB_TEMPLATES.map((t) => ({ ...t, active: active.has(t.key) }));
  });

  app.post('/api/house/jobs', ADULT, async (req): Promise<HouseJob> => {
    const input = parse(createSchema, req.body);
    const template = templateFor(input.templateKey ?? null);
    if (input.templateKey && !template) throw badRequest('templateKey: no such starter job');
    const title = input.title ?? template?.title;
    if (!title) throw badRequest('title: give the job a name');
    checkContact(input.contactId);

    const intervalMonths = input.intervalMonths === undefined ? (template?.intervalMonths ?? null) : input.intervalMonths;
    const today = ctx.today();
    let nextDue = input.nextDue;
    if (nextDue === undefined) {
      if (input.lastDone) nextDue = nextDueAfter(input.lastDone, intervalMonths, template?.bestMonth ?? null);
      // A starter job with no history: seasonal ones wait for their season; the rest are pencilled in
      // for a fortnight's time, since nobody knows when they were last done.
      else if (template) nextDue = template.bestMonth ? nextFirstOfMonth(today, template.bestMonth) : addDays(today, 14);
      else nextDue = null;
    }

    const id = newId();
    insertRow(db, 'house_jobs', {
      ...toColumns(
        {
          title,
          icon: input.icon ?? template?.icon ?? '🔧',
          templateKey: template?.key ?? null,
          intervalMonths,
          lastDone: input.lastDone ?? null,
          nextDue,
          doneBy: input.doneBy ?? template?.doneBy ?? 'us',
          contactId: input.contactId ?? null,
          typicalCost: input.typicalCost === undefined ? (template?.typicalCost ?? null) : input.typicalCost === null ? null : money(input.typicalCost),
          notes: input.notes ?? '',
          archived: input.archived ?? false,
          inBudget: input.inBudget ?? true,
        },
        COLUMNS,
      ),
      id,
      remind_days_before: JSON.stringify(tidyReminders(input.remindDaysBefore ?? template?.remindDaysBefore ?? DEFAULT_REMINDERS)),
      created_at: nowIso(),
    });
    logActivity(ctx, req, { action: 'created', recordType: 'house.job', recordId: id, summary: `added “${title}” to the upkeep jobs`, url: `/house/maintenance?job=${id}` });
    changed();
    return one(id);
  });

  app.get('/api/house/jobs/:id', ADULT, async (req): Promise<HouseJob> => one(idParam(req)));

  app.patch('/api/house/jobs/:id', ADULT, async (req): Promise<HouseJob> => {
    const current = getRow(idParam(req));
    const patch = parse(patchSchema, req.body);
    checkContact(patch.contactId);
    const cols = toColumns({ ...patch, typicalCost: patch.typicalCost == null ? patch.typicalCost : money(patch.typicalCost) }, COLUMNS);
    if (patch.remindDaysBefore) cols.remind_days_before = JSON.stringify(tidyReminders(patch.remindDaysBefore));
    const before = one(current.id);
    updateRow(db, 'house_jobs', current.id, cols);
    const after = one(current.id);
    const changes = changesOf(before, after, {
      title: ['Job', text],
      nextDue: ['Next due', text],
      intervalMonths: ['Every (months)', text],
      typicalCost: ['Usual cost', gbp],
      contactName: ['Who does it', text],
      inBudget: ['In the budget', yesNo],
      archived: ['Put away', yesNo],
    });
    if (changes.length) logActivity(ctx, req, { action: 'updated', recordType: 'house.job', recordId: current.id, summary: `updated “${after.title}”`, changes, url: `/house/maintenance?job=${current.id}` });
    changed();
    return after;
  });

  app.delete('/api/house/jobs/:id', ADULT, async (req): Promise<{ ok: true }> => {
    const row = getRow(idParam(req));
    const history = db.prepare('SELECT * FROM house_job_history WHERE job_id = ?').all(row.id) as HistoryRow[];
    db.prepare('DELETE FROM house_jobs WHERE id = ?').run(row.id); // history goes with it
    const kept = keepDeleted(ctx, req, { recordType: 'house.job', recordId: row.id, title: row.title, snapshot: { job: row, history } });
    removeFilesLater(ctx, kept, 'house.job', [row.id]);
    logActivity(ctx, req, { action: 'deleted', recordType: 'house.job', recordId: row.id, summary: `removed “${row.title}” from the upkeep jobs`, url: '/house/maintenance' });
    changed();
    return { ok: true };
  });

  /** "Done": keep a history line, then roll the date on (or put a one-off away). */
  function markJobDone(req: FastifyRequest, id: string, input: z.infer<typeof doneSchema>, seenDue?: IsoDate | null): HouseJob {
    const current = getRow(id);
    // A reminder names the date it was about: if the job has moved on since (done by someone else, a second press), nothing rolls.
    if (seenDue !== undefined && seenDue !== current.next_due) throw httpError(409, 'already_done', 'This has changed since it was sent — someone may already have marked it as done.');
    const today = ctx.today();
    const date = input.date ?? today;
    if (date > today) throw badRequest('date: that is in the future — change the next due date instead');
    const contactId = input.contactId === undefined ? current.contact_id : input.contactId;
    checkContact(contactId);

    // The same visit sent twice in quick succession (a double tap, two adults at once, a phone retrying)
    // is logged once: the second gets back what the first did.
    const cost = input.cost == null ? null : money(input.cost);
    const last = db.prepare('SELECT * FROM house_job_history WHERE job_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(current.id) as HistoryRow | undefined;
    if (
      last &&
      Date.now() - Date.parse(last.created_at) < REPEAT_WINDOW_MS &&
      last.date === date &&
      last.cost === cost &&
      last.notes === (input.notes ?? '') &&
      last.who === (input.who ?? '')
    ) {
      return one(current.id);
    }

    // Filling in an older visit after a newer one is history only: it does not move the dates.
    const isLatest = !current.last_done || date >= current.last_done;
    const cols: Record<string, string | number | null> = {};
    if (isLatest) {
      cols.last_done = date;
      if (input.nextDue !== undefined) cols.next_due = input.nextDue;
      else cols.next_due = nextDueAfter(date, current.interval_months, templateFor(current.template_key)?.bestMonth ?? null);
      if (current.interval_months === null && input.nextDue == null) cols.archived = 1;
    }

    db.transaction(() => {
      insertRow(db, 'house_job_history', {
        id: newId(),
        job_id: current.id,
        date,
        cost,
        who: input.who ?? '',
        contact_id: contactId ?? null,
        notes: input.notes ?? '',
        created_at: nowIso(),
        moved: isLatest ? 1 : 0,
        prev_next_due: current.next_due,
        prev_archived: current.archived,
        rolled_to: isLatest ? ((cols.next_due as string | null | undefined) ?? null) : null,
      });
      updateRow(db, 'house_jobs', current.id, cols);
      // The tradesperson's "last used" keeps itself up to date.
      if (contactId) db.prepare('UPDATE house_contacts SET last_used = ? WHERE id = ? AND (last_used IS NULL OR last_used < ?)').run(date, contactId, date);
    })();
    logActivity(ctx, req, {
      action: 'completed',
      recordType: 'house.job',
      recordId: current.id,
      summary: `marked “${current.title}” done`,
      changes: isLatest && cols.next_due !== undefined && cols.next_due !== current.next_due ? [{ field: 'Next due', from: current.next_due, to: (cols.next_due as string | null) ?? null }] : undefined,
      url: `/house/maintenance?job=${current.id}`,
    });
    changed();
    // The boiler service kept in Renewals too moves on to the same date, so it stops nagging.
    const nextDue = cols.next_due as string | null | undefined;
    if (current.template_key === 'boiler-service' && current.next_due && nextDue && nextDue > current.next_due) {
      app.services.renewals?.followRenewal?.({ subject: 'boiler-service', from: current.next_due, to: nextDue, price: current.interval_months === 12 && cost ? cost : null });
    }
    return one(current.id);
  }

  app.post('/api/house/jobs/:id/done', ADULT, async (req): Promise<HouseJob> => markJobDone(req, idParam(req), parse(doneSchema, req.body ?? {})));

  /** A job that is due within a month and still has the date the reminder was about. */
  const tapJob = (item: AgendaItem): JobRow | null => {
    if (!item.id.startsWith('job:')) return null;
    const row = db.prepare('SELECT * FROM house_jobs WHERE id = ?').get(item.id.slice(4)) as JobRow | undefined;
    return row && row.archived === 0 && row.next_due === item.date && item.date <= addDays(ctx.today(), NEAR_DAYS) ? row : null;
  };
  const agendaActions: AgendaActions = {
    actions: (item, memberId) => (isGrownUp(ctx, memberId) && tapJob(item) ? ['done'] : []),
    route: () => '/api/house/jobs/x/done',
    act(req, item, action) {
      if (action !== 'done') throw badRequest('That cannot be done from here');
      if (req.auth?.role !== 'admin' && req.auth?.role !== 'adult') throw forbidden('Only a grown-up can do that');
      const row = tapJob(item);
      if (!row) throw notFound('That is no longer waiting');
      return markJobDone(req, row.id, {}, item.date);
    },
  };

  // …and the other way: the boiler service marked renewed in Renewals moves the upkeep job on.
  app.services.house = {
    followRenewal(e) {
      if (e.subject !== 'boiler-service') return false;
      const rows = db.prepare("SELECT * FROM house_jobs WHERE archived = 0 AND template_key = 'boiler-service'").all() as JobRow[];
      const job = pickSameBill(rows, e, (r) => r.next_due, (r) => r.title);
      if (!job) return false;
      updateRow(db, 'house_jobs', job.id, { next_due: e.to });
      changed();
      return true;
    },
  };

  /**
   * Undo a "done". When it is the line that last moved the job's dates on, and nobody has changed
   * the next date since, the job goes back to how it was: the old next date, and a one-off that
   * had been put away comes back. Otherwise only the history (and "last done") changes.
   */
  app.delete('/api/house/jobs/:id/history/:entryId', ADULT, async (req): Promise<HouseJob> => {
    const job = getRow(idParam(req));
    const entry = db.prepare('SELECT * FROM house_job_history WHERE id = ? AND job_id = ?').get(idParam(req, 'entryId'), job.id) as HistoryRow | undefined;
    if (!entry) throw notFound('No such history line');
    const lastMove = db.prepare('SELECT id FROM house_job_history WHERE job_id = ? AND moved = 1 ORDER BY created_at DESC, rowid DESC LIMIT 1').get(job.id) as { id: string } | undefined;
    const undo = entry.moved === 1 && lastMove?.id === entry.id && job.next_due === entry.rolled_to;
    db.transaction(() => {
      db.prepare('DELETE FROM house_job_history WHERE id = ?').run(entry.id);
      const latest = db.prepare('SELECT MAX(date) AS d FROM house_job_history WHERE job_id = ?').get(job.id) as { d: string | null };
      updateRow(db, 'house_jobs', job.id, undo ? { last_done: latest.d, next_due: entry.prev_next_due, archived: entry.prev_archived } : { last_done: latest.d });
    })();
    changed();
    return one(job.id);
  });

  app.services.trash?.handler('house.job', {
    module: 'house',
    restore(snapshot) {
      const { job, history } = snapshot as { job: JobRow; history: HistoryRow[] };
      // A tradesperson removed in the meantime is simply not linked any more.
      const known = (id: string | null) => (id && db.prepare('SELECT 1 FROM house_contacts WHERE id = ?').get(id) ? id : null);
      insertRow(db, 'house_jobs', { ...(job as unknown as Record<string, string | number | null>), contact_id: known(job.contact_id) });
      for (const h of history) insertRow(db, 'house_job_history', { ...(h as unknown as Record<string, string | number | null>), contact_id: known(h.contact_id) });
      changed();
    },
    purge(snapshot) {
      removeFiles(ctx, 'house.job', [(snapshot as { job: JobRow }).job.id]);
    },
  });

  function agenda(from: IsoDate, to: IsoDate): AgendaItem[] {
    const rows = db.prepare('SELECT * FROM house_jobs WHERE archived = 0 AND next_due BETWEEN ? AND ?').all(from, to) as JobRow[];
    const names = contactNames();
    return rows
      .filter((r) => inRange(r.next_due, from, to))
      .map((r) => {
        const who = r.contact_id && names.has(r.contact_id) ? names.get(r.contact_id)! : r.done_by === 'tradesperson' ? 'book someone in' : null;
        return agendaItem({
          id: `job:${r.id}`,
          date: r.next_due!,
          title: `${r.title} due`,
          detail: [who, r.typical_cost ? `usually about ${pounds(r.typical_cost)}` : null].filter(Boolean).join(' · ') || null,
          icon: r.icon,
          url: `/house/maintenance?job=${r.id}`,
          subject: r.template_key === 'boiler-service' ? 'boiler-service' : null,
          remindDaysBefore: tidyReminders(jsonNumbers(r.remind_days_before)),
        });
      });
  }

  /**
   * Maintenance is always an estimate ("usually about £90"). What Money is told has to be something
   * that really happens: the real amount on the real date where there is one, and where a cost is
   * spread over the year instead (£100 every six months → £200 a year) no date at all.
   */
  function costs(): CostItem[] {
    const rows = db.prepare('SELECT * FROM house_jobs WHERE archived = 0 AND in_budget = 1 AND typical_cost > 0').all() as JobRow[];
    return rows.map((r): CostItem | null => jobCost(r)).filter((c): c is CostItem => c !== null);
  }

  const yearlyCost = (): number => {
    const rows = db.prepare('SELECT typical_cost, interval_months FROM house_jobs WHERE archived = 0').all() as { typical_cost: number | null; interval_months: number | null }[];
    return money(rows.reduce((sum, r) => sum + yearlyJobCost(r.typical_cost, r.interval_months), 0));
  };

  return { all, agenda, agendaActions, costs, yearlyCost };
}
