/**
 * Home improvements and renovation projects: a checklist of tasks, quotes from tradespeople,
 * a spending log against the budget. Photos and documents are attachments on "house.project";
 * a quote's paperwork on "house.quote".
 *
 * A project can also be a comparison of quotes for one job (`job_kind`: removals, conveyancing,
 * broadband for the new home…), often as part of a move (`move_id`, see moving.ts). Quotes may carry a
 * regular charge and a contract length, so they are compared on what they cost over the contract.
 * Only the one-off part of a chosen quote counts as planned spending: a monthly charge is counted once
 * the family adds the provider to Renewals or the bills, so it is never counted twice.
 */
import { z } from 'zod';
import type { AgendaItem, CostItem, HouseProject, HouseProjectQuote, HouseProjectStatus, HouseQuoteComparison, HouseQuoteJob, IsoDate } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { badRequest, newId, notFound, nowIso, parse } from '../../core/util.js';
import { ADULT, agendaItem, idParam, inRange, insertRow, money, pounds, toColumns, updateRow, zDate, zMoney, zName, zText, type HouseCtx } from './common.js';
import { changesOf, gbp, keepDeleted, logActivity, removeFiles, removeFilesLater, text } from './platform.js';

export const projectsMigrations: Migration[] = [
  {
    id: 'house-008-projects',
    sql: `
      CREATE TABLE house_projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        room TEXT,
        status TEXT NOT NULL DEFAULT 'idea',
        budget REAL,
        start_date TEXT,
        target_date TEXT,
        description TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE TABLE house_project_tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES house_projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE house_project_quotes (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES house_projects(id) ON DELETE CASCADE,
        contact_id TEXT,
        from_name TEXT NOT NULL DEFAULT '',
        amount REAL NOT NULL,
        date TEXT,
        accepted INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE TABLE house_project_spending (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES house_projects(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        amount REAL NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    // Quote comparisons: what a project's quotes are for, the move it belongs to, and quotes with a
    // regular charge and a contract length. Every new column may be empty, so older rows read as before.
    id: 'house-012-quote-comparison',
    sql: `
      ALTER TABLE house_projects ADD COLUMN job_kind TEXT;
      ALTER TABLE house_projects ADD COLUMN move_id TEXT;
      ALTER TABLE house_project_quotes ADD COLUMN regular REAL;
      ALTER TABLE house_project_quotes ADD COLUMN regular_period TEXT NOT NULL DEFAULT 'month';
      ALTER TABLE house_project_quotes ADD COLUMN term_months INTEGER;
      ALTER TABLE house_project_quotes ADD COLUMN valid_until TEXT;
    `,
  },
];

export const PROJECT_STATUSES = ['idea', 'planning', 'quoted', 'in-progress', 'done'] as const;
export const QUOTE_JOBS = ['removals', 'conveyancing', 'survey', 'broadband', 'insurance', 'energy', 'custom'] as const satisfies readonly HouseQuoteJob[];
/** What each kind of job is called when the family starts comparing quotes for it. */
export const QUOTE_JOB_NAMES: Record<HouseQuoteJob, string> = {
  removals: 'Removals',
  conveyancing: 'Solicitor or conveyancer',
  survey: 'Survey',
  broadband: 'Broadband',
  insurance: 'Home insurance',
  energy: 'Energy',
  custom: 'Quotes',
};
/** Projects that are really happening (their dates and money count). */
const isActive = (status: string): boolean => status === 'planning' || status === 'quoted' || status === 'in-progress';

interface ProjectRow {
  id: string;
  name: string;
  room: string | null;
  status: string;
  budget: number | null;
  start_date: string | null;
  target_date: string | null;
  description: string;
  notes: string;
  created_at: string;
  job_kind: string | null;
  move_id: string | null;
}
interface TaskRow {
  id: string;
  project_id: string;
  title: string;
  done: number;
}
interface QuoteRow {
  id: string;
  project_id: string;
  contact_id: string | null;
  from_name: string;
  amount: number;
  date: string | null;
  accepted: number;
  notes: string;
  regular: number | null;
  regular_period: string | null;
  term_months: number | null;
  valid_until: string | null;
}
interface SpendRow {
  id: string;
  project_id: string;
  date: string;
  amount: number;
  description: string;
}

const COLUMNS = { name: 'name', room: 'room', status: 'status', budget: 'budget', startDate: 'start_date', targetDate: 'target_date', description: 'description', notes: 'notes' };
const QUOTE_COLUMNS = {
  contactId: 'contact_id',
  from: 'from_name',
  amount: 'amount',
  date: 'date',
  accepted: 'accepted',
  notes: 'notes',
  regular: 'regular',
  regularPeriod: 'regular_period',
  termMonths: 'term_months',
  validUntil: 'valid_until',
};
const SPEND_COLUMNS = { date: 'date', amount: 'amount', description: 'description' };

const projectFields = {
  name: zName(120),
  room: z.string().trim().max(40).nullable(),
  status: z.enum(PROJECT_STATUSES),
  budget: zMoney.nullable(),
  startDate: zDate.nullable(),
  targetDate: zDate.nullable(),
  description: zText(2000),
  notes: zText(4000),
};
const projectCreate = z
  .object({ ...projectFields, jobKind: z.enum(QUOTE_JOBS).nullable(), moveId: z.string().min(1).max(40).nullable() })
  .partial()
  .required({ name: true });
const projectPatch = z.object(projectFields).partial();
const taskCreate = z.object({ title: zName(200) });
const taskPatch = z.object({ title: zName(200), done: z.boolean() }).partial();
const quoteFields = {
  contactId: z.string().min(1).max(40).nullable(),
  from: zText(80),
  amount: zMoney,
  date: zDate.nullable(),
  accepted: z.boolean(),
  notes: zText(1000),
  regular: zMoney.nullable(),
  regularPeriod: z.enum(['month', 'year']),
  termMonths: z.number().int().min(1, 'at least a month').max(600, 'at most 50 years').nullable(),
  validUntil: zDate.nullable(),
};
const quoteCreate = z.object(quoteFields).partial().required({ amount: true });
const quotePatch = z.object(quoteFields).partial();
const spendFields = { date: zDate, amount: zMoney.refine((n) => n > 0, 'expected an amount above zero'), description: zText(200) };
const spendCreate = z.object(spendFields).partial().required({ amount: true });
const spendPatch = z.object(spendFields).partial();

/**
 * The money side of a project (pure): what has gone, what was agreed, what is left of the budget,
 * and what is still expected to be spent — the accepted quotes when there are any, otherwise the budget.
 */
export function projectMoney(budget: number | null, acceptedQuotes: number[], spending: number[]): { spent: number; quoted: number; remaining: number | null; plannedSpend: number } {
  const spent = money(spending.reduce((a, b) => a + b, 0));
  const quoted = money(acceptedQuotes.reduce((a, b) => a + b, 0));
  const expected = quoted > 0 ? quoted : (budget ?? 0);
  return { spent, quoted, remaining: budget === null ? null : money(budget - spent), plannedSpend: money(Math.max(0, expected - spent)) };
}

/**
 * What a quote comes to over its contract (pure). The regular charge is counted for the contract's
 * months; with a regular charge and no length given, for a year (`termAssumed`). A one-off price with
 * no length has no monthly average.
 */
export function quoteTotals(amount: number, regular: number | null, period: 'month' | 'year', termMonths: number | null): { termTotal: number; averageMonthly: number | null; termAssumed: boolean } {
  const perMonth = regular && regular > 0 ? (period === 'year' ? regular / 12 : regular) : 0;
  const assumed = perMonth > 0 && !termMonths;
  const months = termMonths ?? (assumed ? 12 : null);
  const termTotal = money(amount + perMonth * (months ?? 0));
  return { termTotal, averageMonthly: months ? money(termTotal / months) : null, termAssumed: assumed };
}

type Comparable = Pick<HouseProjectQuote, 'id' | 'accepted' | 'regular' | 'termTotal' | 'averageMonthly'>;

/**
 * Side by side (pure). One-off prices compare on their totals; as soon as any quote has a regular
 * charge they compare on the average a month over each contract, so a 12-month and a 24-month deal are
 * weighed fairly. Ties go to the quote listed first. Null with no quotes.
 */
export function compareQuotes(quotes: Comparable[]): HouseQuoteComparison | null {
  if (!quotes.length) return null;
  const basis: 'total' | 'monthly' = quotes.some((q) => (q.regular ?? 0) > 0) ? 'monthly' : 'total';
  const value = (q: Comparable): number | null => (basis === 'total' ? q.termTotal : q.averageMonthly);
  const comparable = quotes.filter((q) => value(q) !== null);
  let cheapest: Comparable | null = null;
  let dearest: Comparable | null = null;
  for (const q of comparable) {
    if (!cheapest || value(q)! < value(cheapest)!) cheapest = q;
    if (!dearest || value(q)! > value(dearest)!) dearest = q;
  }
  const accepted = quotes.filter((q) => q.accepted);
  const missing = quotes.length - comparable.length;
  const note =
    basis === 'total'
      ? quotes.length === 1
        ? 'One quote so far. Two or three make a fair comparison.'
        : 'Compared on the total price.'
      : missing
        ? `Compared on the average a month over each contract. ${missing === 1 ? 'One quote has' : `${missing} quotes have`} no contract length or regular charge, so ${missing === 1 ? 'it is' : 'they are'} left out.`
        : 'Compared on the average a month over each contract, so different contract lengths compare fairly.';
  return {
    basis,
    cheapestId: cheapest?.id ?? null,
    chosenId: accepted.length === 1 ? accepted[0]!.id : null,
    spread: comparable.length >= 2 && cheapest && dearest ? money(value(dearest)! - value(cheapest)!) : null,
    note,
  };
}

export interface ProjectsStore {
  all(): HouseProject[];
  agenda(from: IsoDate, to: IsoDate): AgendaItem[];
  costs(): CostItem[];
}

export function registerProjects(ctx: HouseCtx): ProjectsStore {
  const { app, db } = ctx;

  function group<T extends { project_id: string }>(rows: T[]): Map<string, T[]> {
    const map = new Map<string, T[]>();
    for (const r of rows) {
      const list = map.get(r.project_id);
      if (list) list.push(r);
      else map.set(r.project_id, [r]);
    }
    return map;
  }

  function toQuote(q: QuoteRow): HouseProjectQuote {
    const period = q.regular_period === 'year' ? 'year' : 'month';
    return {
      id: q.id,
      contactId: q.contact_id,
      from: q.from_name,
      amount: q.amount,
      date: q.date,
      accepted: q.accepted === 1,
      notes: q.notes,
      regular: q.regular,
      regularPeriod: period,
      termMonths: q.term_months,
      validUntil: q.valid_until,
      ...quoteTotals(q.amount, q.regular, period, q.term_months),
    };
  }

  function toProject(r: ProjectRow, tasks: TaskRow[], quotes: QuoteRow[], spending: SpendRow[]): HouseProject {
    const m = projectMoney(
      r.budget,
      quotes.filter((q) => q.accepted === 1).map((q) => q.amount),
      spending.map((s) => s.amount),
    );
    const views = quotes.map(toQuote);
    return {
      id: r.id,
      name: r.name,
      jobKind: (QUOTE_JOBS as readonly string[]).includes(r.job_kind ?? '') ? (r.job_kind as HouseQuoteJob) : null,
      moveId: r.move_id ?? null,
      room: r.room || null,
      status: (PROJECT_STATUSES as readonly string[]).includes(r.status) ? (r.status as HouseProjectStatus) : 'idea',
      budget: r.budget,
      startDate: r.start_date,
      targetDate: r.target_date,
      description: r.description,
      notes: r.notes,
      createdAt: r.created_at,
      tasks: tasks.map((t) => ({ id: t.id, title: t.title, done: t.done === 1 })),
      quotes: views,
      spending: spending.map((s) => ({ id: s.id, date: s.date, amount: s.amount, description: s.description })),
      ...m,
      comparison: compareQuotes(views),
    };
  }

  const TASKS = 'SELECT * FROM house_project_tasks ORDER BY created_at, rowid';
  const QUOTES = 'SELECT * FROM house_project_quotes ORDER BY accepted DESC, amount, created_at';
  const SPENDING = 'SELECT * FROM house_project_spending ORDER BY date DESC, created_at DESC';

  /** In progress first, then quoted, planning, ideas; finished ones last. */
  function all(): HouseProject[] {
    const rows = db.prepare('SELECT * FROM house_projects ORDER BY created_at DESC').all() as ProjectRow[];
    if (!rows.length) return [];
    const tasks = group(db.prepare(TASKS).all() as TaskRow[]);
    const quotes = group(db.prepare(QUOTES).all() as QuoteRow[]);
    const spending = group(db.prepare(SPENDING).all() as SpendRow[]);
    const rank: Record<string, number> = { 'in-progress': 0, quoted: 1, planning: 2, idea: 3, done: 4 };
    return rows.map((r) => toProject(r, tasks.get(r.id) ?? [], quotes.get(r.id) ?? [], spending.get(r.id) ?? [])).sort((a, b) => rank[a.status] - rank[b.status]);
  }
  const getRow = (id: string): ProjectRow => {
    const row = db.prepare('SELECT * FROM house_projects WHERE id = ?').get(id) as ProjectRow | undefined;
    if (!row) throw notFound('No such project');
    return row;
  };
  const one = (id: string): HouseProject => {
    const where = (query: string) => query.replace(' ORDER BY', ' WHERE project_id = ? ORDER BY');
    return toProject(getRow(id), db.prepare(where(TASKS)).all(id) as TaskRow[], db.prepare(where(QUOTES)).all(id) as QuoteRow[], db.prepare(where(SPENDING)).all(id) as SpendRow[]);
  };

  const changed = () => {
    app.bus.publish('house');
    app.bus.publish('agenda');
    ctx.costsChanged();
  };
  const checkDates = (start: string | null, target: string | null) => {
    if (start && target && target < start) throw badRequest('targetDate: the target date cannot be before the start');
  };
  /** Delete one child row of a project, or 404. */
  const removeChild = (table: string, projectId: string, id: string, what: string) => {
    const gone = db.prepare(`DELETE FROM ${table} WHERE id = ? AND project_id = ?`).run(id, projectId);
    if (!gone.changes) throw notFound(what);
  };
  const mustHave = (table: string, projectId: string, id: string, what: string) => {
    if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND project_id = ?`).get(id, projectId)) throw notFound(what);
  };

  app.get('/api/house/projects', ADULT, async (): Promise<HouseProject[]> => all());

  app.post('/api/house/projects', ADULT, async (req): Promise<HouseProject> => {
    const input = parse(projectCreate, req.body);
    checkDates(input.startDate ?? null, input.targetDate ?? null);
    if (input.moveId && !db.prepare('SELECT 1 FROM house_moves WHERE id = ?').get(input.moveId)) throw badRequest('moveId: no such move');
    const id = newId();
    insertRow(db, 'house_projects', {
      ...toColumns({ ...input, room: input.room || null, budget: input.budget == null ? null : money(input.budget) }, COLUMNS),
      job_kind: input.jobKind ?? null,
      move_id: input.moveId ?? null,
      id,
      created_at: nowIso(),
    });
    logActivity(ctx, req, {
      action: 'created',
      recordType: 'house.project',
      recordId: id,
      summary: input.jobKind ? `started comparing quotes for “${input.name}”` : `started a home project, “${input.name}”`,
      url: `/house/projects/${id}`,
    });
    changed();
    return one(id);
  });

  app.get('/api/house/projects/:id', ADULT, async (req): Promise<HouseProject> => one(idParam(req)));

  app.patch('/api/house/projects/:id', ADULT, async (req): Promise<HouseProject> => {
    const current = getRow(idParam(req));
    const patch = parse(projectPatch, req.body);
    checkDates(patch.startDate === undefined ? current.start_date : patch.startDate, patch.targetDate === undefined ? current.target_date : patch.targetDate);
    const before = one(current.id);
    updateRow(db, 'house_projects', current.id, toColumns({ ...patch, room: patch.room === undefined ? undefined : patch.room || null, budget: patch.budget == null ? patch.budget : money(patch.budget) }, COLUMNS));
    const after = one(current.id);
    const changes = changesOf(before, after, { name: ['Name', text], status: ['Stage', text], budget: ['Budget', gbp], startDate: ['Starts', text], targetDate: ['Finish by', text], room: ['Room', text] });
    if (changes.length) logActivity(ctx, req, { action: after.status === 'done' && before.status !== 'done' ? 'completed' : 'updated', recordType: 'house.project', recordId: current.id, summary: after.status === 'done' && before.status !== 'done' ? `finished “${after.name}”` : `updated “${after.name}”`, changes, url: `/house/projects/${current.id}` });
    changed();
    return after;
  });

  app.delete('/api/house/projects/:id', ADULT, async (req): Promise<{ ok: true }> => {
    const row = getRow(idParam(req));
    const childRows = (table: string) => db.prepare(`SELECT * FROM ${table} WHERE project_id = ?`).all(row.id) as Record<string, string | number | null>[];
    const snapshot = { project: row, tasks: childRows('house_project_tasks'), quotes: childRows('house_project_quotes'), spending: childRows('house_project_spending') };
    const quoteIds = snapshot.quotes.map((q) => String(q.id));
    db.prepare('DELETE FROM house_projects WHERE id = ?').run(row.id); // tasks, quotes and spending go with it
    const kept = keepDeleted(ctx, req, { recordType: 'house.project', recordId: row.id, title: row.name, snapshot });
    removeFilesLater(ctx, kept, 'house.project', [row.id]);
    removeFilesLater(ctx, kept, 'house.quote', quoteIds);
    logActivity(ctx, req, { action: 'deleted', recordType: 'house.project', recordId: row.id, summary: `removed the home project “${row.name}”`, url: '/house/projects' });
    changed();
    return { ok: true };
  });

  // A project comes back with its tasks, quotes and spending, each exactly once (core refuses a second restore).
  app.services.trash?.handler('house.project', {
    module: 'house',
    restore(snapshot) {
      const s = snapshot as { project: ProjectRow; tasks: Record<string, string | number | null>[]; quotes: Record<string, string | number | null>[]; spending: Record<string, string | number | null>[] };
      insertRow(db, 'house_projects', s.project as unknown as Record<string, string | number | null>);
      const known = (id: unknown) => (typeof id === 'string' && db.prepare('SELECT 1 FROM house_contacts WHERE id = ?').get(id) ? id : null);
      for (const t of s.tasks) insertRow(db, 'house_project_tasks', t);
      for (const q of s.quotes) insertRow(db, 'house_project_quotes', { ...q, contact_id: known(q.contact_id) });
      for (const x of s.spending) insertRow(db, 'house_project_spending', x);
      changed();
    },
    purge(snapshot) {
      const s = snapshot as { project: ProjectRow; quotes: { id: string }[] };
      removeFiles(ctx, 'house.project', [s.project.id]);
      removeFiles(ctx, 'house.quote', s.quotes.map((q) => q.id));
    },
  });

  /* ───────── Tasks ───────── */

  app.post('/api/house/projects/:id/tasks', ADULT, async (req): Promise<HouseProject> => {
    const project = getRow(idParam(req));
    const { title } = parse(taskCreate, req.body);
    insertRow(db, 'house_project_tasks', { id: newId(), project_id: project.id, title, done: 0, created_at: nowIso() });
    app.bus.publish('house');
    return one(project.id);
  });
  app.patch('/api/house/projects/:id/tasks/:taskId', ADULT, async (req): Promise<HouseProject> => {
    const project = getRow(idParam(req));
    const taskId = idParam(req, 'taskId');
    mustHave('house_project_tasks', project.id, taskId, 'No such task');
    updateRow(db, 'house_project_tasks', taskId, toColumns(parse(taskPatch, req.body), { title: 'title', done: 'done' }));
    app.bus.publish('house');
    return one(project.id);
  });
  app.delete('/api/house/projects/:id/tasks/:taskId', ADULT, async (req): Promise<HouseProject> => {
    const project = getRow(idParam(req));
    removeChild('house_project_tasks', project.id, idParam(req, 'taskId'), 'No such task');
    app.bus.publish('house');
    return one(project.id);
  });

  /* ───────── Quotes ───────── */

  /**
   * A linked tradesperson's name fills in "from" when there is nothing there: on a new quote with
   * no name given, or on an edit when the stored name is empty. A name the family typed is never
   * overwritten just because the quote was linked to a contact afterwards.
   */
  function quoteColumns(input: z.infer<typeof quotePatch>, storedFrom: string | null = null): Record<string, string | number | null> {
    const cols = toColumns(
      { ...input, amount: input.amount === undefined ? undefined : money(input.amount), regular: input.regular == null ? input.regular : money(input.regular) },
      QUOTE_COLUMNS,
    );
    if (input.contactId) {
      const contact = db.prepare('SELECT name, company FROM house_contacts WHERE id = ?').get(input.contactId) as { name: string; company: string } | undefined;
      if (!contact) throw badRequest('contactId: no such tradesperson');
      // `from` left out of an edit means "leave the name alone"; sent blank means "there is none".
      const blank = input.from === undefined ? !storedFrom : !input.from;
      if (blank) cols.from_name = contact.company || contact.name;
    }
    return cols;
  }

  /** A comparison has one winner: choosing a quote there un-chooses the others. Ordinary projects may accept several. */
  function onlyChoice(project: { id: string; job_kind: string | null }, quoteId: string): void {
    if (!project.job_kind) return;
    db.prepare('UPDATE house_project_quotes SET accepted = 0 WHERE project_id = ? AND id <> ?').run(project.id, quoteId);
  }

  app.post('/api/house/projects/:id/quotes', ADULT, async (req): Promise<HouseProject> => {
    const project = getRow(idParam(req));
    const input = parse(quoteCreate, req.body);
    const id = newId();
    db.transaction(() => {
      insertRow(db, 'house_project_quotes', { ...quoteColumns(input), id, project_id: project.id, created_at: nowIso() });
      if (input.accepted) onlyChoice(project, id);
    })();
    changed();
    return one(project.id);
  });
  app.patch('/api/house/projects/:id/quotes/:quoteId', ADULT, async (req): Promise<HouseProject> => {
    const project = getRow(idParam(req));
    const quoteId = idParam(req, 'quoteId');
    mustHave('house_project_quotes', project.id, quoteId, 'No such quote');
    const stored = db.prepare('SELECT from_name FROM house_project_quotes WHERE id = ?').get(quoteId) as { from_name: string };
    const input = parse(quotePatch, req.body);
    db.transaction(() => {
      updateRow(db, 'house_project_quotes', quoteId, quoteColumns(input, stored.from_name));
      if (input.accepted) onlyChoice(project, quoteId);
    })();
    changed();
    return one(project.id);
  });
  /** The family's choice: this quote is accepted and every other quote for the project is not. */
  app.post('/api/house/projects/:id/quotes/:quoteId/choose', ADULT, async (req): Promise<HouseProject> => {
    const project = getRow(idParam(req));
    const quoteId = idParam(req, 'quoteId');
    mustHave('house_project_quotes', project.id, quoteId, 'No such quote');
    db.transaction(() => {
      db.prepare('UPDATE house_project_quotes SET accepted = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE project_id = ?').run(quoteId, project.id);
      // A choice made means the project has moved on to "quoted", unless it was already further along.
      if (project.status === 'idea' || project.status === 'planning') db.prepare("UPDATE house_projects SET status = 'quoted' WHERE id = ?").run(project.id);
    })();
    const after = one(project.id);
    const chosen = after.quotes.find((q) => q.id === quoteId)!;
    logActivity(ctx, req, { action: 'updated', recordType: 'house.project', recordId: project.id, summary: `chose ${chosen.from || 'a quote'} for “${after.name}”`, url: `/house/projects/${project.id}` });
    changed();
    return after;
  });

  app.delete('/api/house/projects/:id/quotes/:quoteId', ADULT, async (req): Promise<HouseProject> => {
    const project = getRow(idParam(req));
    const quoteId = idParam(req, 'quoteId');
    removeChild('house_project_quotes', project.id, quoteId, 'No such quote');
    app.services.attachments?.removeFor('house.quote', quoteId);
    changed();
    return one(project.id);
  });

  /* ───────── Spending ───────── */

  app.post('/api/house/projects/:id/spending', ADULT, async (req): Promise<HouseProject> => {
    const project = getRow(idParam(req));
    const input = parse(spendCreate, req.body);
    insertRow(db, 'house_project_spending', {
      ...toColumns({ ...input, amount: money(input.amount), date: input.date ?? ctx.today() }, SPEND_COLUMNS),
      id: newId(),
      project_id: project.id,
      created_at: nowIso(),
    });
    changed();
    return one(project.id);
  });
  app.patch('/api/house/projects/:id/spending/:spendId', ADULT, async (req): Promise<HouseProject> => {
    const project = getRow(idParam(req));
    const spendId = idParam(req, 'spendId');
    mustHave('house_project_spending', project.id, spendId, 'No such spending line');
    const patch = parse(spendPatch, req.body);
    updateRow(db, 'house_project_spending', spendId, toColumns({ ...patch, amount: patch.amount === undefined ? undefined : money(patch.amount) }, SPEND_COLUMNS));
    changed();
    return one(project.id);
  });
  app.delete('/api/house/projects/:id/spending/:spendId', ADULT, async (req): Promise<HouseProject> => {
    const project = getRow(idParam(req));
    removeChild('house_project_spending', project.id, idParam(req, 'spendId'), 'No such spending line');
    changed();
    return one(project.id);
  });

  /* ───────── Registry ───────── */

  const movePaused = (moveId: string | null): boolean =>
    moveId !== null && (db.prepare('SELECT status FROM house_moves WHERE id = ?').get(moveId) as { status: string } | undefined)?.status === 'paused';

  function agenda(from: IsoDate, to: IsoDate): AgendaItem[] {
    const out: AgendaItem[] = [];
    for (const p of all()) {
      if (p.status === 'done') continue;
      const url = `/house/projects/${p.id}`;
      // A price that runs out matters only while nothing has been chosen, and not while its move is switched off.
      if (!p.quotes.some((q) => q.accepted) && !movePaused(p.moveId)) {
        for (const q of p.quotes) {
          if (!inRange(q.validUntil, from, to)) continue;
          out.push(agendaItem({ id: `quote-valid:${q.id}`, date: q.validUntil, title: `${q.from || 'A quote'}: price runs out`, detail: p.name, icon: '🧾', url, remindDaysBefore: [3] }));
        }
      }
      // A comparison's dates belong to the move it is part of: its steps are on the agenda already.
      if (!isActive(p.status) || p.jobKind) continue;
      const detail = [p.room, p.budget !== null ? `budget ${pounds(p.budget)}` : null].filter(Boolean).join(' · ') || null;
      if (p.status !== 'in-progress' && inRange(p.startDate, from, to)) {
        out.push(agendaItem({ id: `project-start:${p.id}`, date: p.startDate, title: `${p.name} starts`, detail, icon: '🛠️', url, remindDaysBefore: [7, 1] }));
      }
      if (inRange(p.targetDate, from, to)) {
        out.push(agendaItem({ id: `project-target:${p.id}`, date: p.targetDate, title: `${p.name}: target finish`, detail, icon: '🏁', url, remindDaysBefore: [7] }));
      }
    }
    return out;
  }

  /** What is still to be spent on projects that are under way and have a date. */
  function costs(): CostItem[] {
    const today = ctx.today();
    return all()
      .filter((p) => isActive(p.status) && p.plannedSpend > 0 && (p.startDate || p.targetDate))
      .map((p) => {
        // The money goes out from when the work starts; once it has started, by the target date.
        const due = p.startDate && p.startDate >= today ? p.startDate : (p.targetDate ?? p.startDate!);
        return {
          id: `project:${p.id}`,
          module: 'house',
          label: `${p.name} (home project)`,
          category: 'housing' as const,
          amount: p.plannedSpend,
          frequency: 'one-off' as const,
          nextDue: due < today ? today : due,
          endsOn: null,
          url: `/house/projects/${p.id}`,
          estimated: true,
          // Money the family means to spend, not a bill: Money keeps it apart from the regular costs.
          kind: 'planned' as const,
        };
      });
  }

  return { all, agenda, costs };
}
