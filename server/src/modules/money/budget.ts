/**
 * The joint monthly budget: money in, budget categories with a monthly limit, the costs from
 * everywhere in Homewick (regular ones normalised to a month, one-offs in the month they are due),
 * and the quick "spent" log.
 *
 * Each category keeps its costs apart by how firm they are. Bills and contracts and planned costs
 * are added up; a spending limit set elsewhere (Meals' weekly food budget) and Homewick's estimates
 * are what the month is expected to cost, and real spending logged in the category replaces them
 * rather than adding to them:  used = committed + planned + max(allowance + estimated, spent).
 *
 * Months roll by themselves. The budget of the current month is worked out live and saved every
 * time anything changes, so that an earlier month can be looked back at as it stood at its end.
 * Spending is always read live from the log, so a forgotten receipt can still be added to last month.
 */
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import type { CostKind, MoneyBudgetCategory, MoneyBudgetMonth, MoneyBudgetMonthSummary, MoneyIncome, IsoDate, MoneyCategory, MoneySpend } from '@homewick/shared';
import { badRequest, newId, notFound, nowIso, parse } from '../../core/util.js';
import { inTrial, PRIVATE_LABEL, PRIVATE_REF, reachOf, SURPRISE_CATEGORY, SURPRISE_LABEL, SURPRISE_REF, type Engine, type PrivateTo } from './engine.js';
import { keepDeleted, logActivity, moneyChange, nameOf, textChange } from './hooks.js';
import { addDays, daysBetween, gbp, isMonth, monthEnd, monthOf, monthStart, monthlyPence, nextOccurrence, toPence, toPounds, waitingStart } from './maths.js';
import { amount, amountOrZero, checkMembers, dayInMonth, isoDate, memberId, note, regularFrequency, rescheduleFrom, scheduleFrom, startOf } from './schemas.js';
import { BUILTIN_IDS, type CategoryRow, type IncomeRow, type SpendRow } from './store.js';

/** The part of a month's budget that does not depend on the spending log (this is what is saved). */
export interface BudgetBase {
  income: { id: string; memberId: string | null; label: string; pence: number }[];
  categories: {
    id: string;
    name: string;
    emoji: string;
    builtin: boolean;
    limit: number | null;
    committed: number;
    /**
     * allowance + estimated. Budgets saved before the kinds were kept apart have only this (and count
     * it all as estimated); newer ones also have the three below.
     */
    expected: number;
    planned?: number;
    allowance?: number;
    estimated?: number;
    items: { ref: string; label: string; pence: number; estimated: boolean; kind?: CostKind; oneOff?: boolean; overdue?: boolean; url: string; privateTo?: PrivateTo | null }[];
  }[];
}

type BudgetItem = BudgetBase['categories'][number]['items'][number];
type BudgetCategory = BudgetBase['categories'][number];
const kindOf = (i: BudgetItem): CostKind => i.kind ?? (i.estimated ? 'estimated' : 'committed');

/** A category's items as one viewer sees them: anything private to someone else is combined into one "Presents" line,
 *  and what is committed to a surprise for the viewer into one neutral "Private spending" line. */
function itemsFor(items: BudgetItem[], viewer: string | null | undefined): BudgetItem[] {
  const shown: BudgetItem[] = [];
  const pools = new Map<'presents' | 'surprise', BudgetItem[]>();
  for (const i of items) {
    const reach = reachOf(i.privateTo, kindOf(i), viewer);
    if (reach === 'shown') shown.push(i);
    else if (reach !== 'out') pools.set(reach, [...(pools.get(reach) ?? []), i]);
  }
  if (pools.size === 0) return items;
  for (const [reach, hidden] of pools) {
    const pence = hidden.reduce((sum, i) => sum + i.pence, 0);
    const kind = hidden.every((i) => i.kind === hidden[0].kind) ? hidden[0].kind : reach === 'surprise' ? 'committed' : 'allowance';
    shown.push({
      ref: reach === 'surprise' ? SURPRISE_REF : PRIVATE_REF,
      label: reach === 'surprise' ? SURPRISE_LABEL : PRIVATE_LABEL,
      pence,
      estimated: hidden.every((i) => i.estimated),
      kind,
      oneOff: hidden.every((i) => i.oneOff),
      overdue: hidden.some((i) => i.overdue),
      url: '/money/budget',
    });
  }
  return shown.sort((a, b) => b.pence - a.pence || a.label.localeCompare(b.label));
}

/**
 * A budget base as one viewer may see it (`reachOf`): a plan or allowance kept as a surprise for them is taken out of
 * its category's figures altogether, and money committed to a surprise for them moves to "Everything else" (it is
 * pooled there as "Private spending"), so nothing in "Presents" gives it away. Everyone else's base is unchanged.
 */
export function baseFor(base: BudgetBase, viewer: string | null | undefined): BudgetBase {
  // One cost can come as several items, each for different grown-ups with their own figure (occasion budgets). Someone
  // with none of their own (they joined after a month was saved) has it counted once, not once for each.
  const seen = new Set<string>(base.categories.flatMap((c) => c.items.filter((i) => reachOf(i.privateTo, kindOf(i), viewer) === 'shown').map((i) => i.ref)));
  const spare = new Set<BudgetItem>();
  for (const i of base.categories.flatMap((c) => c.items)) {
    if (!i.privateTo || reachOf(i.privateTo, kindOf(i), viewer) === 'shown') continue;
    if (seen.has(i.ref)) spare.add(i);
    else if (reachOf(i.privateTo, kindOf(i), viewer) !== 'out') seen.add(i.ref);
  }
  const reach = (i: BudgetItem) => (spare.has(i) ? 'out' : reachOf(i.privateTo, kindOf(i), viewer));
  const affected = (i: BudgetItem) => reach(i) === 'out' || reach(i) === 'surprise';
  if (!viewer || !base.categories.some((c) => c.items.some(affected))) return base;
  const categories: BudgetCategory[] = base.categories.map((c) => ({ ...c, items: [...c.items] }));
  const target = categories.find((c) => c.id === SURPRISE_CATEGORY);
  const take = (c: BudgetCategory, i: BudgetItem, sign: 1 | -1) => {
    const b = kindOf(i);
    const pence = sign * i.pence;
    if (b === 'committed') c.committed += pence;
    else if (b === 'planned') c.planned = (c.planned ?? 0) + pence;
    // Budgets saved before the kinds were kept apart count allowances and estimates only in `expected`.
    else if (c.allowance === undefined && c.estimated === undefined) c.expected += pence;
    else {
      c[b] = (c[b] ?? 0) + pence;
      c.expected += pence;
    }
  };
  for (const c of categories) {
    for (const i of c.items.filter(affected)) {
      const surprise = reach(i) === 'surprise';
      if (surprise && (c === target || !target)) continue;
      c.items.splice(c.items.indexOf(i), 1);
      take(c, i, -1);
      if (surprise && target) {
        target.items.push(i);
        take(target, i, 1);
      }
    }
  }
  return { ...base, categories };
}

/**
 * Add the spending log to a budget base and work out what is used and left. Pure. A category's spending
 * never goes below £0: refunds take spending off, but cannot make a category pay the family.
 * `viewer`: costs private to someone else are shown to them only combined, as "Presents".
 */
export function finishBudget(base: BudgetBase, spent: Map<string, number>, month: string, today: IsoDate, hasBudget: boolean, viewer?: string | null): MoneyBudgetMonth {
  base = baseFor(base, viewer);
  const categories: MoneyBudgetCategory[] = base.categories
    .map((c) => {
      const spentPence = Math.max(0, spent.get(c.id) ?? 0);
      const planned = c.planned ?? 0;
      const allowance = c.allowance ?? 0;
      const estimated = c.estimated ?? c.expected;
      // A spending limit or an estimate is what the month is expected to cost: real spending replaces it, never adds to it.
      const used = c.committed + planned + Math.max(allowance + estimated, spentPence);
      const left = c.limit === null ? null : c.limit - used;
      return {
        id: c.id,
        name: c.name,
        emoji: c.emoji,
        builtin: c.builtin,
        limit: c.limit === null ? null : toPounds(c.limit),
        committed: toPounds(c.committed),
        planned: toPounds(planned),
        allowance: toPounds(allowance),
        estimated: toPounds(estimated),
        expected: toPounds(allowance + estimated),
        spent: toPounds(spentPence),
        used: toPounds(used),
        left: left === null ? null : toPounds(left),
        over: left !== null && left < 0,
        items: itemsFor(c.items, viewer).map((i) => ({
          ref: i.ref,
          label: i.label,
          monthly: toPounds(i.pence),
          estimated: i.estimated,
          costKind: i.kind ?? (i.estimated ? 'estimated' : 'committed'),
          oneOff: i.oneOff ?? false,
          overdue: i.overdue ?? false,
          url: i.url,
        })),
      };
    })
    // A category nobody uses (no limit, no costs, no spending) is only noise.
    .filter((c) => c.limit !== null || c.used > 0 || c.spent > 0);
  const sum = (pick: (c: MoneyBudgetCategory) => number) => categories.reduce((total, c) => total + toPence(pick(c)), 0);
  const income = base.income.reduce((total, i) => total + i.pence, 0);
  const used = sum((c) => c.used);
  const isCurrent = month === monthOf(today);
  return {
    month,
    isCurrent,
    hasBudget,
    income: base.income.map((i) => ({ id: i.id, memberId: i.memberId, label: i.label, monthly: toPounds(i.pence) })),
    categories,
    totals: {
      income: toPounds(income),
      budgeted: toPounds(sum((c) => c.limit ?? 0)),
      committed: toPounds(sum((c) => c.committed)),
      planned: toPounds(sum((c) => c.planned)),
      allowance: toPounds(sum((c) => c.allowance)),
      estimated: toPounds(sum((c) => c.estimated)),
      expected: toPounds(sum((c) => c.expected)),
      spent: toPounds(sum((c) => c.spent)),
      used: toPounds(used),
      left: toPounds(income - used),
    },
    daysLeft: isCurrent ? daysBetween(today, monthEnd(month)) + 1 : 0,
  };
}

const categorySchema = z.object({
  name: z.string().trim().min(1, 'give it a name').max(40),
  emoji: z.string().trim().min(1).max(8).optional(),
  monthlyLimit: amountOrZero.nullable().optional(),
});
const categoryPatchSchema = categorySchema.partial().extend({ archived: z.boolean().optional() });

const incomeFields = {
  memberId: memberId.nullable(),
  label: z.string().trim().min(1, 'say what it is').max(60),
  amount,
  frequency: regularFrequency,
  payDay: dayInMonth.nullable(),
  nextDate: isoDate.nullable(),
  notes: note,
  archived: z.boolean(),
};
const incomeSchema = z.object({ ...incomeFields }).partial().required({ label: true, amount: true });
const incomePatchSchema = z.object(incomeFields).partial();

/** Pounds, either way: negative is a refund (money back). Never £0. */
const signedAmount = z
  .number({ error: (iss) => (iss.input === undefined ? undefined : 'expected an amount in pounds') })
  .finite()
  .min(-10_000_000, 'can be at most £10 million')
  .max(10_000_000, 'can be at most £10 million')
  .refine((v) => Math.round(v * 100) !== 0, 'must be at least 1p (or a refund of at least 1p)');
const spendFields = {
  amount: signedAmount,
  category: z.string().min(1).max(40),
  date: isoDate,
  memberId: memberId.nullable(),
  note,
  private: z.boolean(),
};
const spendSchema = z.object(spendFields).partial().required({ amount: true, category: true });
const spendPatchSchema = z.object(spendFields).partial();

/** Only presents can be kept private (other spending is the family's shared business). */
export const PRIVATE_CATEGORY = 'gifts';

export interface Budget {
  /** This month's budget (or an earlier one, as it stood), as `viewer` sees it. */
  month(month?: string, viewer?: string | null): MoneyBudgetMonth;
  /** Save this month's budget as it stands now (it is what the month will be remembered as). */
  saveSnapshot(): void;
  incomeView(row: IncomeRow): MoneyIncome;
  /** Pounds-free budget base of the current month. */
  currentBase(): BudgetBase;
}

export function registerBudget(engine: Engine): Budget {
  const { app, db } = engine.state;
  const q = {
    category: db.prepare('SELECT * FROM money_categories WHERE id = ?'),
    insertCategory: db.prepare('INSERT INTO money_categories (id, name, emoji, builtin, limit_pence, archived, sort, created_at) VALUES (@id, @name, @emoji, 0, @limit_pence, 0, @sort, @created_at)'),
    updateCategory: db.prepare('UPDATE money_categories SET name = @name, emoji = @emoji, limit_pence = @limit_pence, archived = @archived WHERE id = @id'),
    deleteCategory: db.prepare('DELETE FROM money_categories WHERE id = ?'),
    maxSort: db.prepare('SELECT COALESCE(MAX(sort), 0) AS n FROM money_categories'),
    categoryInUse: db.prepare(
      `SELECT (SELECT COUNT(*) FROM money_spends WHERE category = @id) + (SELECT COUNT(*) FROM money_payments WHERE category = @id) AS n`,
    ),
    income: db.prepare('SELECT * FROM money_incomes WHERE id = ?'),
    insertIncome: db.prepare(
      `INSERT INTO money_incomes (id, member_id, label, amount_pence, frequency, pay_day, anchor_date, notes, archived, created_at, starts_on, start_noted)
       VALUES (@id, @member_id, @label, @amount_pence, @frequency, @pay_day, @anchor_date, @notes, @archived, @created_at, @starts_on, @start_noted)`,
    ),
    updateIncome: db.prepare(
      `UPDATE money_incomes SET member_id = @member_id, label = @label, amount_pence = @amount_pence, frequency = @frequency, pay_day = @pay_day,
         anchor_date = @anchor_date, notes = @notes, archived = @archived, starts_on = @starts_on, start_noted = @start_noted WHERE id = @id`,
    ),
    deleteIncome: db.prepare('DELETE FROM money_incomes WHERE id = ?'),
    spend: db.prepare('SELECT * FROM money_spends WHERE id = ?'),
    spendsBetween: db.prepare('SELECT * FROM money_spends WHERE date >= ? AND date <= ? ORDER BY date DESC, created_at DESC, rowid DESC'),
    spentBetween: db.prepare('SELECT category, SUM(amount_pence) AS total FROM money_spends WHERE date >= ? AND date <= ? GROUP BY category'),
    spendMonths: db.prepare('SELECT DISTINCT substr(date, 1, 7) AS month FROM money_spends'),
    insertSpend: db.prepare(
      `INSERT INTO money_spends (id, date, amount_pence, category, member_id, note, created_at, created_by, private)
       VALUES (@id, @date, @amount_pence, @category, @member_id, @note, @created_at, @created_by, @private)`,
    ),
    updateSpend: db.prepare(
      'UPDATE money_spends SET date = @date, amount_pence = @amount_pence, category = @category, member_id = @member_id, note = @note, created_by = @created_by, private = @private WHERE id = @id',
    ),
    deleteSpend: db.prepare('DELETE FROM money_spends WHERE id = ?'),
    snapshot: db.prepare('SELECT * FROM money_months WHERE month = ?'),
    snapshots: db.prepare('SELECT month FROM money_months'),
    saveSnapshot: db.prepare(
      `INSERT INTO money_months (month, snapshot, saved_on) VALUES (?, ?, ?)
       ON CONFLICT(month) DO UPDATE SET snapshot = excluded.snapshot, saved_on = excluded.saved_on`,
    ),
  };

  const categoryView = (r: CategoryRow): MoneyCategory => ({
    id: r.id,
    name: r.name,
    emoji: r.emoji,
    builtin: r.builtin === 1,
    monthlyLimit: r.limit_pence === null ? null : toPounds(r.limit_pence),
    archived: r.archived === 1,
    sort: r.sort,
  });
  const getCategory = (id: string): CategoryRow => {
    const row = q.category.get(id) as CategoryRow | undefined;
    if (!row) throw notFound('No such category');
    return row;
  };

  function incomeView(r: IncomeRow): MoneyIncome {
    const frequency = (regularFrequency.safeParse(r.frequency).success ? r.frequency : 'monthly') as MoneyIncome['frequency'];
    const members = engine.knownMembers();
    return {
      id: r.id,
      memberId: r.member_id && members.has(r.member_id) ? r.member_id : null,
      label: r.label,
      amount: toPounds(r.amount_pence),
      frequency,
      payDay: frequency === 'monthly' || frequency === 'quarterly' || frequency === 'yearly' ? r.pay_day : null,
      nextDate: nextOccurrence({ frequency, anchor: r.anchor_date, anchorDay: r.pay_day, start: r.starts_on }, engine.today()),
      startsOn: waitingStart(frequency, r.starts_on, r.start_noted ?? r.created_at, engine.today()),
      monthly: toPounds(monthlyPence(r.amount_pence, frequency)),
      notes: r.notes,
      archived: r.archived === 1,
    };
  }
  const getIncome = (id: string): IncomeRow => {
    const row = q.income.get(id) as IncomeRow | undefined;
    if (!row) throw notFound('No such income');
    return row;
  };

  /** A private spend is seen in detail only by the grown-up who logged it. */
  const seesSpend = (r: SpendRow, viewer: string | null | undefined): boolean => r.private !== 1 || (r.created_by !== null && r.created_by === viewer);
  const spendView = (r: SpendRow): MoneySpend => ({
    id: r.id,
    date: r.date,
    amount: toPounds(r.amount_pence),
    category: r.category,
    memberId: r.member_id,
    note: r.note,
    createdAt: r.created_at,
    private: r.private === 1,
    editable: true,
  });
  /** The spend, if `viewer` may see it in detail; "No such entry" otherwise (it never says a private one exists). */
  const getSpend = (id: string, viewer: string | null | undefined): SpendRow => {
    const row = q.spend.get(id) as SpendRow | undefined;
    if (!row || !seesSpend(row, viewer)) throw notFound('No such entry');
    return row;
  };
  const spentIn = (month: string) =>
    new Map((q.spentBetween.all(monthStart(month), monthEnd(month)) as { category: string; total: number }[]).map((r) => [r.category, r.total]));
  const categoryName = (id: string) => engine.categories(true).find((c) => c.id === id)?.name ?? 'Everything else';
  const spendTitle = (r: SpendRow) => (r.private === 1 ? `Present spending (${gbp(Math.abs(r.amount_pence))})` : `${r.amount_pence < 0 ? 'Refund of ' : ''}${gbp(Math.abs(r.amount_pence))} on ${categoryName(r.category)}${r.note ? ` — ${r.note}` : ''}`);
  const onlyFor = (r: SpendRow): string[] | undefined => (r.private === 1 ? (r.created_by ? [r.created_by] : ['nobody']) : undefined);

  // Recently deleted: a spend comes back exactly as it was (same id, so it can never come back twice).
  app.services.trash?.handler('money.spend', {
    module: 'money',
    restore(snapshot) {
      const row = snapshot as SpendRow;
      // The family's own category may have been removed since: the spend then comes back under "Everything else".
      q.insertSpend.run(q.category.get(row.category) ? row : { ...row, category: 'other' });
      engine.changed();
    },
  });

  /* ───────────────────────────── Working it out ───────────────────────────── */

  function currentBase(): BudgetBase {
    const today = engine.today();
    const month = monthOf(today);
    const first = monthStart(month);
    const rows = engine.categories(true);
    const byId = new Map(
      rows.map((r) => [
        r.id,
        {
          id: r.id,
          name: r.name,
          emoji: r.emoji,
          builtin: r.builtin === 1,
          limit: r.archived ? null : r.limit_pence,
          committed: 0,
          planned: 0,
          allowance: 0,
          estimated: 0,
          expected: 0,
          items: [] as BudgetBase['categories'][number]['items'],
        },
      ]),
    );
    const last = monthEnd(month);
    for (const c of engine.counted()) {
      let pence: number;
      if (c.frequency === 'one-off') {
        // A one-off counts once, in the month it falls due (an overdue one, still to pay, is due now).
        if (!c.schedule.anchor || monthOf(c.schedule.anchor) !== month) continue;
        pence = c.pence;
      } else {
        if (c.endsOn && c.endsOn < first) continue;
        // A free trial still running is not current spending (the forecast has it from the day it is paid for);
        // nor is anything before a new payment's first date.
        if (inTrial(c, today)) continue;
        if (c.startsOn && c.startsOn > last) continue;
        pence = c.monthly;
      }
      if (pence <= 0) continue;
      const cat = byId.get(c.category) ?? byId.get('other');
      if (!cat) continue;
      if (c.costKind === 'planned') cat.planned! += pence;
      else if (c.costKind === 'allowance') cat.allowance! += pence;
      else if (c.costKind === 'estimated') cat.estimated! += pence;
      else cat.committed += pence;
      cat.items.push({ ref: c.ref, label: c.label, pence, estimated: c.estimated, kind: c.costKind, oneOff: c.frequency === 'one-off', overdue: c.overdue, url: c.url, privateTo: c.privateTo });
    }
    for (const cat of byId.values()) {
      cat.expected = cat.allowance! + cat.estimated!;
      cat.items.sort((a, b) => b.pence - a.pence || a.label.localeCompare(b.label));
    }
    return {
      // Pay that starts after this month is not money in yet.
      income: engine
        .incomes()
        .map((r) => ({ r, v: incomeView(r) }))
        .filter(({ v }) => !(v.startsOn && v.startsOn > last))
        .map(({ r, v }) => ({ id: r.id, memberId: v.memberId, label: r.label, pence: monthlyPence(r.amount_pence, v.frequency) })),
      categories: rows.map((r) => byId.get(r.id)!),
    };
  }

  let saving = false;
  function saveSnapshot(): void {
    if (saving) return;
    saving = true;
    try {
      const today = engine.today();
      q.saveSnapshot.run(monthOf(today), JSON.stringify(currentBase()), today);
    } finally {
      saving = false;
    }
  }
  // Whatever changes (a payment, a renewal, the energy tariff…), this month is remembered as it now stands,
  // so a change late on the last day of the month is not lost from it.
  engine.onChanged(() => {
    if (!app.moduleEnabled('money')) return;
    try {
      saveSnapshot();
    } catch (err) {
      app.log.error({ err }, 'money: could not save this month\'s budget');
    }
  });

  function month(wanted?: string, viewer?: string | null): MoneyBudgetMonth {
    const today = engine.today();
    const current = monthOf(today);
    const m = wanted ?? current;
    if (m > current) throw badRequest('That month has not started yet — the forecast looks ahead');
    if (m === current) {
      const base = currentBase();
      q.saveSnapshot.run(current, JSON.stringify(base), today);
      return finishBudget(base, spentIn(current), current, today, true, viewer);
    }
    const saved = q.snapshot.get(m) as { snapshot: string } | undefined;
    let base: BudgetBase | null = null;
    if (saved) {
      try {
        base = JSON.parse(saved.snapshot) as BudgetBase;
      } catch {
        base = null;
      }
    }
    const spent = spentIn(m);
    if (!base) {
      // Nothing was saved for that month: show what was spent, against today's category names.
      const rows = engine.categories(true);
      base = { income: [], categories: rows.map((r) => ({ id: r.id, name: r.name, emoji: r.emoji, builtin: r.builtin === 1, limit: null, committed: 0, planned: 0, allowance: 0, estimated: 0, expected: 0, items: [] })) };
      return finishBudget(base, spent, m, today, false, viewer);
    }
    // Spending logged since against a category the saved month did not have yet.
    const known = new Set(base.categories.map((c) => c.id));
    for (const r of engine.categories(true)) {
      if (!known.has(r.id) && spent.has(r.id)) base.categories.push({ id: r.id, name: r.name, emoji: r.emoji, builtin: r.builtin === 1, limit: null, committed: 0, planned: 0, allowance: 0, estimated: 0, expected: 0, items: [] });
    }
    return finishBudget(base, spent, m, today, true, viewer);
  }

  /* ───────────────────────────────── Routes ───────────────────────────────── */

  app.get('/api/money/categories', { config: { adult: true } }, async (req): Promise<MoneyCategory[]> => {
    const flag = (req.query as { includeArchived?: string }).includeArchived;
    return engine.categories(flag === '1' || flag === 'true').map(categoryView);
  });

  app.post('/api/money/categories', { config: { adult: true } }, async (req): Promise<MoneyCategory> => {
    const input = parse(categorySchema, req.body);
    const clash = engine.categories(true).find((c) => c.name.toLowerCase() === input.name.toLowerCase());
    if (clash && clash.archived === 0) throw badRequest('name: there is already a category called that');
    if (clash) {
      // Bring an archived one back rather than making a twin.
      q.updateCategory.run({ ...clash, emoji: input.emoji ?? clash.emoji, limit_pence: input.monthlyLimit == null ? clash.limit_pence : toPence(input.monthlyLimit), archived: 0 });
      engine.changed();
      return categoryView(getCategory(clash.id));
    }
    const row: CategoryRow = {
      id: newId(),
      name: input.name,
      emoji: input.emoji ?? '💷',
      builtin: 0,
      limit_pence: input.monthlyLimit == null ? null : toPence(input.monthlyLimit),
      archived: 0,
      sort: (q.maxSort.get() as { n: number }).n + 1,
      created_at: nowIso(),
    };
    q.insertCategory.run(row);
    engine.changed();
    return categoryView(row);
  });

  app.patch('/api/money/categories/:id', { config: { adult: true } }, async (req): Promise<MoneyCategory> => {
    const current = getCategory((req.params as { id: string }).id);
    const patch = parse(categoryPatchSchema, req.body);
    if (current.builtin === 1 && patch.archived) throw badRequest('The built-in categories cannot be archived — leave the limit empty instead');
    q.updateCategory.run({
      id: current.id,
      name: patch.name ?? current.name,
      emoji: patch.emoji ?? current.emoji,
      limit_pence: patch.monthlyLimit === undefined ? current.limit_pence : patch.monthlyLimit === null ? null : toPence(patch.monthlyLimit),
      archived: patch.archived === undefined ? current.archived : patch.archived ? 1 : 0,
    });
    engine.changed();
    return categoryView(getCategory(current.id));
  });

  app.delete('/api/money/categories/:id', { config: { adult: true } }, async (req): Promise<{ ok: true; archived: boolean }> => {
    const current = getCategory((req.params as { id: string }).id);
    if (current.builtin === 1 || BUILTIN_IDS.has(current.id)) throw badRequest('The built-in categories cannot be deleted');
    const inUse = (q.categoryInUse.get({ id: current.id }) as { n: number }).n > 0;
    // Spending already logged against it must keep its name, so it is put away rather than removed.
    if (inUse) q.updateCategory.run({ ...current, archived: 1 });
    else q.deleteCategory.run(current.id);
    engine.changed();
    return { ok: true, archived: inUse };
  });

  app.get('/api/money/incomes', { config: { adult: true } }, async (req): Promise<MoneyIncome[]> => {
    const flag = (req.query as { includeArchived?: string }).includeArchived;
    return engine.incomes(flag === '1' || flag === 'true').map(incomeView);
  });

  app.post('/api/money/incomes', { config: { adult: true } }, async (req): Promise<MoneyIncome> => {
    const input = parse(incomeSchema, req.body);
    const frequency = input.frequency ?? 'monthly';
    if (input.memberId) checkMembers([input.memberId], engine.knownMembers(), true, 'memberId');
    const { anchor, day } = scheduleFrom(frequency, input.nextDate, input.payDay, engine.today());
    const row: IncomeRow = {
      id: newId(),
      member_id: input.memberId ?? null,
      label: input.label,
      amount_pence: toPence(input.amount),
      frequency,
      pay_day: day,
      anchor_date: anchor,
      notes: input.notes ?? '',
      archived: input.archived ? 1 : 0,
      created_at: nowIso(),
      starts_on: startOf(frequency, anchor, day, engine.today(), addDays(engine.today(), 1)),
      start_noted: engine.today(),
    };
    q.insertIncome.run(row);
    engine.changed();
    return incomeView(row);
  });

  app.patch('/api/money/incomes/:id', { config: { adult: true } }, async (req): Promise<MoneyIncome> => {
    const current = getIncome((req.params as { id: string }).id);
    const patch = parse(incomePatchSchema, req.body);
    if (patch.memberId) checkMembers([patch.memberId], engine.knownMembers(), true, 'memberId');
    const today = engine.today();
    const freq = patch.frequency ?? current.frequency;
    // The form has no date for monthly pay and sends none: that leaves the month it starts in alone.
    const waiting = waitingStart(current.frequency, current.starts_on, current.start_noted ?? current.created_at, today);
    const nextDate = waiting && freq === 'monthly' && patch.nextDate === null ? undefined : patch.nextDate;
    const { anchor, day } = rescheduleFrom(
      { frequency: current.frequency, anchor: current.anchor_date, day: current.pay_day, startsOn: waiting },
      { frequency: patch.frequency, nextDate, day: patch.payDay },
      today,
    );
    const sameDates = anchor === current.anchor_date && freq === current.frequency;
    const next: IncomeRow = {
      ...current,
      member_id: patch.memberId === undefined ? current.member_id : patch.memberId,
      label: patch.label ?? current.label,
      amount_pence: patch.amount === undefined ? current.amount_pence : toPence(patch.amount),
      frequency: freq,
      pay_day: day,
      anchor_date: anchor,
      starts_on: sameDates ? current.starts_on : startOf(freq, anchor, day, today, addDays(today, 1)),
      start_noted: sameDates || (waiting && nextDate === undefined) ? current.start_noted : today,
      notes: patch.notes ?? current.notes,
      archived: patch.archived === undefined ? current.archived : patch.archived ? 1 : 0,
    };
    q.updateIncome.run(next);
    engine.changed();
    return incomeView(next);
  });

  app.delete('/api/money/incomes/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    q.deleteIncome.run(getIncome((req.params as { id: string }).id).id);
    engine.changed();
    return { ok: true };
  });

  app.get('/api/money/budget', { config: { adult: true } }, async (req): Promise<MoneyBudgetMonth> => {
    const wanted = (req.query as { month?: string }).month;
    if (wanted !== undefined && !isMonth(wanted)) throw badRequest('month: expected a month like 2026-12');
    return month(wanted, req.auth!.memberId);
  });

  app.get('/api/money/budget/months', { config: { adult: true } }, async (req): Promise<MoneyBudgetMonthSummary[]> => {
    const current = monthOf(engine.today());
    const months = new Set<string>([current]);
    for (const r of q.snapshots.all() as { month: string }[]) months.add(r.month);
    for (const r of q.spendMonths.all() as { month: string }[]) months.add(r.month);
    return [...months]
      .filter((m) => isMonth(m) && m <= current)
      .sort((a, b) => b.localeCompare(a))
      .slice(0, 36)
      .map((m) => {
        const b = month(m, req.auth!.memberId);
        return { month: m, income: b.totals.income, used: b.totals.used, spent: b.totals.spent, left: b.totals.left, hasBudget: b.hasBudget };
      });
  });

  app.get('/api/money/spends', { config: { adult: true } }, async (req): Promise<MoneySpend[]> => {
    const query = req.query as { month?: string; category?: string };
    const m = query.month ?? monthOf(engine.today());
    if (!isMonth(m)) throw badRequest('month: expected a month like 2026-12');
    const viewer = req.auth!.memberId;
    const rows = (q.spendsBetween.all(monthStart(m), monthEnd(m)) as SpendRow[]).filter((r) => !query.category || r.category === query.category);
    const out = rows.filter((r) => seesSpend(r, viewer)).map(spendView);
    // Other grown-ups' private present spending: one combined line, with no note, person, date or single price.
    const hidden = rows.filter((r) => !seesSpend(r, viewer));
    if (hidden.length) {
      out.push({
        id: `presents-${m}`,
        date: monthStart(m),
        amount: toPounds(hidden.reduce((sum, r) => sum + r.amount_pence, 0)),
        category: PRIVATE_CATEGORY,
        memberId: null,
        note: '',
        createdAt: '',
        private: true,
        editable: false,
        combined: hidden.length,
      });
    }
    return out;
  });

  app.post('/api/money/spends', { config: { adult: true } }, async (req): Promise<MoneySpend> => {
    const input = parse(spendSchema, req.body);
    const category = getCategory(input.category);
    if (category.archived === 1) throw badRequest('category: that category has been put away — choose another');
    const who = input.memberId === undefined ? req.auth!.memberId : input.memberId;
    if (who) checkMembers([who], engine.knownMembers(), true, 'memberId');
    const isPrivate = category.id === PRIVATE_CATEGORY ? (input.private ?? true) : false;
    if (input.private && category.id !== PRIVATE_CATEGORY) throw badRequest('private: only present spending can be kept private');
    const row: SpendRow = {
      id: newId(),
      date: input.date ?? engine.today(),
      amount_pence: toPence(input.amount),
      category: category.id,
      member_id: who ?? null,
      note: input.note ?? '',
      created_at: nowIso(),
      created_by: req.auth!.memberId,
      private: isPrivate && req.auth!.memberId ? 1 : 0,
    };
    q.insertSpend.run(row);
    logSpend(req, 'created', row, row.amount_pence < 0 ? `${nameOf(app, req)} logged a refund of ${gbp(-row.amount_pence)}` : `${nameOf(app, req)} logged ${gbp(row.amount_pence)} on ${categoryName(row.category)}`);
    engine.changed();
    return spendView(row);
  });

  function logSpend(req: FastifyRequest, action: string, row: SpendRow, summary: string, changes?: Parameters<typeof logActivity>[2]['changes']): void {
    // Present spending kept private is logged for the person who logged it, and nobody else.
    logActivity(app, req, {
      action,
      recordType: 'money.spend',
      recordId: row.id,
      summary: row.private === 1 && action !== 'deleted' ? summary.replace(/ on .*$/, ' on presents') : summary,
      changes,
      url: '/money/budget',
      onlyFor: onlyFor(row),
    });
  }

  app.patch('/api/money/spends/:id', { config: { adult: true } }, async (req): Promise<MoneySpend> => {
    const viewer = req.auth!.memberId;
    const current = getSpend((req.params as { id: string }).id, viewer);
    const patch = parse(spendPatchSchema, req.body);
    if (patch.category !== undefined) getCategory(patch.category);
    if (patch.memberId) checkMembers([patch.memberId], engine.knownMembers(), true, 'memberId');
    const category = patch.category ?? current.category;
    // Only the person who logged it decides whether it is private (an old entry nobody logged can be claimed).
    if (patch.private !== undefined && current.created_by !== null && current.created_by !== viewer && (patch.private ? 1 : 0) !== current.private) {
      throw badRequest('private: only the person who logged this can change that');
    }
    if (patch.private && category !== PRIVATE_CATEGORY) throw badRequest('private: only present spending can be kept private');
    const isPrivate = category !== PRIVATE_CATEGORY ? 0 : patch.private === undefined ? current.private : patch.private && viewer ? 1 : 0;
    const next: SpendRow = {
      ...current,
      date: patch.date ?? current.date,
      amount_pence: patch.amount === undefined ? current.amount_pence : toPence(patch.amount),
      category,
      member_id: patch.memberId === undefined ? current.member_id : patch.memberId,
      note: patch.note ?? current.note,
      created_by: current.created_by ?? (isPrivate ? viewer : null),
      private: isPrivate,
    };
    q.updateSpend.run(next);
    // Made private: what was written about it before follows.
    if (next.private === 1 && current.private !== 1) app.services.activity?.restrict?.({ module: 'money', recordIds: [next.id] }, { memberIds: onlyFor(next) });
    logSpend(req, 'updated', next, `${nameOf(app, req)} changed ${gbp(Math.abs(next.amount_pence))} on ${categoryName(next.category)}`, [
      moneyChange('Amount', current.amount_pence, next.amount_pence),
      textChange('Category', categoryName(current.category), categoryName(next.category)),
      textChange('Date', current.date, next.date),
      ...(current.private === 1 || next.private === 1 ? [] : [textChange('Note', current.note, next.note)]),
    ]);
    engine.changed();
    return spendView(next);
  });

  app.delete('/api/money/spends/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const row = getSpend((req.params as { id: string }).id, req.auth!.memberId);
    q.deleteSpend.run(row.id);
    keepDeleted(app, req, { recordType: 'money.spend', recordId: row.id, title: spendTitle(row), snapshot: row, onlyFor: onlyFor(row) });
    logSpend(req, 'deleted', row, row.private === 1 ? `${nameOf(app, req)} removed some present spending` : `${nameOf(app, req)} removed ${spendTitle(row)}`);
    engine.changed();
    return { ok: true };
  });

  return { month, saveSnapshot, incomeView, currentBase };
}
