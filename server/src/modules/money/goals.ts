/**
 * Savings goals: a target, an optional date, and a log of what has been put in (or taken out).
 * A goal with a monthly contribution counts as a `savings` cost in the budget until it is reached.
 */
import { z } from 'zod';
import type { IsoDate, SavingsGoal, SavingsGoalContribution, SavingsGoalDetail } from '@homewick/shared';
import { badRequest, httpError, newId, notFound, nowIso, parse } from '../../core/util.js';
import type { Engine } from './engine.js';
import { keepDeleted, logActivity, moneyChange, nameOf, textChange } from './hooks.js';
import { gbp, goalProgress, toPence, toPounds } from './maths.js';
import { amount, amountOrZero, checkMembers, isoDate, memberId, note } from './schemas.js';
import type { ContributionRow, GoalRow } from './store.js';

const goalFields = {
  name: z.string().trim().min(1, 'give it a name').max(60),
  target: amount,
  emoji: z.string().trim().min(1).max(8),
  targetDate: isoDate.nullable(),
  monthlyContribution: amountOrZero.nullable(),
  startDate: isoDate,
  archived: z.boolean(),
};
const createSchema = z
  .object({ ...goalFields, startingAmount: amountOrZero })
  .partial()
  .required({ name: true, target: true });
const patchSchema = z.object(goalFields).partial();
const contributionSchema = z.object({
  /** Negative = money taken out. */
  amount: z
    .number()
    .finite()
    .min(-10_000_000)
    .max(10_000_000)
    .refine((n) => Math.round(n * 100) !== 0, 'must not be £0'),
  date: isoDate.optional(),
  memberId: memberId.nullable().optional(),
  note: note.optional(),
});

export interface Goals {
  list(includeArchived?: boolean): SavingsGoal[];
}

export function registerGoals(engine: Engine): Goals {
  const { app, db } = engine.state;
  const q = {
    get: db.prepare('SELECT * FROM money_goals WHERE id = ?'),
    insert: db.prepare(
      `INSERT INTO money_goals (id, name, emoji, target_pence, target_date, monthly_pence, start_date, archived, reached_on, created_at)
       VALUES (@id, @name, @emoji, @target_pence, @target_date, @monthly_pence, @start_date, @archived, @reached_on, @created_at)`,
    ),
    update: db.prepare(
      `UPDATE money_goals SET name = @name, emoji = @emoji, target_pence = @target_pence, target_date = @target_date, monthly_pence = @monthly_pence,
         start_date = @start_date, archived = @archived, reached_on = @reached_on WHERE id = @id`,
    ),
    remove: db.prepare('DELETE FROM money_goals WHERE id = ?'),
    contributions: db.prepare('SELECT * FROM money_goal_contributions WHERE goal_id = ? ORDER BY date DESC, created_at DESC, rowid DESC'),
    contribution: db.prepare('SELECT * FROM money_goal_contributions WHERE id = ? AND goal_id = ?'),
    insertContribution: db.prepare(
      'INSERT INTO money_goal_contributions (id, goal_id, date, amount_pence, member_id, note, created_at) VALUES (@id, @goal_id, @date, @amount_pence, @member_id, @note, @created_at)',
    ),
    removeContribution: db.prepare('DELETE FROM money_goal_contributions WHERE id = ?'),
    savedFor: db.prepare('SELECT COALESCE(SUM(amount_pence), 0) AS total FROM money_goal_contributions WHERE goal_id = ?'),
    setReached: db.prepare('UPDATE money_goals SET reached_on = ? WHERE id = ?'),
  };

  const getRow = (id: string): GoalRow => {
    const row = q.get.get(id) as GoalRow | undefined;
    if (!row) throw notFound('No such savings goal');
    return row;
  };
  const savedFor = (id: string): number => (q.savedFor.get(id) as { total: number }).total;

  function view(r: GoalRow, saved: number, today: IsoDate): SavingsGoal {
    const p = goalProgress({ target: r.target_pence, saved, startDate: r.start_date, targetDate: r.target_date, today });
    return {
      id: r.id,
      name: r.name,
      emoji: r.emoji,
      target: toPounds(r.target_pence),
      targetDate: r.target_date,
      monthlyContribution: r.monthly_pence === null ? null : toPounds(r.monthly_pence),
      startDate: r.start_date,
      archived: r.archived === 1,
      createdAt: r.created_at,
      saved: toPounds(saved),
      percent: p.percent,
      remaining: toPounds(p.remaining),
      neededPerMonth: p.neededPerMonth === null ? null : toPounds(p.neededPerMonth),
      expectedByNow: p.expectedByNow === null ? null : toPounds(p.expectedByNow),
      status: p.status,
      reachedAt: r.reached_on,
    };
  }
  const contributionView = (c: ContributionRow): SavingsGoalContribution => ({ id: c.id, date: c.date, amount: toPounds(c.amount_pence), memberId: c.member_id, note: c.note });

  function detail(id: string): SavingsGoalDetail {
    const row = getRow(id);
    return { ...view(row, savedFor(id), engine.today()), contributions: (q.contributions.all(id) as ContributionRow[]).map(contributionView) };
  }

  function list(includeArchived = false): SavingsGoal[] {
    const saved = engine.goalSaved();
    const today = engine.today();
    return engine.goals(includeArchived).map((r) => view(r, saved.get(r.id) ?? 0, today));
  }

  /** Note the day a goal is first reached (and un-note it if money is taken back out), and tell the grown-ups. */
  function checkReached(id: string): void {
    const row = getRow(id);
    const reached = savedFor(id) >= row.target_pence;
    if (reached && !row.reached_on) {
      q.setReached.run(engine.today(), id);
      void app.services.notify
        ?.send({
          kind: 'money',
          title: `${row.emoji} You reached your savings goal`,
          body: `${row.name}: ${gbp(row.target_pence)} saved. Well done, all of you.`,
          url: `/money/goals/${id}`,
          memberIds: engine.adultIds(),
          dedupeKey: `money:goal-reached:${id}`,
        })
        .catch((err: unknown) => app.log.warn({ err }, 'money: could not send the goal notification'));
    } else if (!reached && row.reached_on) {
      q.setReached.run(null, id);
    }
  }

  app.get('/api/money/goals', { config: { adult: true } }, async (req): Promise<SavingsGoal[]> => {
    const flag = (req.query as { includeArchived?: string }).includeArchived;
    return list(flag === '1' || flag === 'true');
  });

  app.post('/api/money/goals', { config: { adult: true } }, async (req): Promise<SavingsGoalDetail> => {
    const input = parse(createSchema, req.body);
    const today = engine.today();
    if (input.targetDate && input.startDate && input.targetDate < input.startDate) throw badRequest('targetDate: the target date must be after the start');
    const row: GoalRow = {
      id: newId(),
      name: input.name,
      emoji: input.emoji ?? '🎯',
      target_pence: toPence(input.target),
      target_date: input.targetDate ?? null,
      monthly_pence: input.monthlyContribution ? toPence(input.monthlyContribution) : null,
      start_date: input.startDate ?? today,
      archived: input.archived ? 1 : 0,
      reached_on: null,
      created_at: nowIso(),
    };
    db.transaction(() => {
      q.insert.run(row);
      if (input.startingAmount && toPence(input.startingAmount) > 0) {
        q.insertContribution.run({ id: newId(), goal_id: row.id, date: row.start_date, amount_pence: toPence(input.startingAmount), member_id: null, note: 'Already saved', created_at: nowIso() });
      }
    })();
    checkReached(row.id);
    logActivity(app, req, { action: 'created', recordType: 'money.goal', recordId: row.id, summary: `${nameOf(app, req)} started saving for ${row.name} (${gbp(row.target_pence)})`, url: `/money/goals/${row.id}` });
    engine.changed();
    return detail(row.id);
  });

  app.get('/api/money/goals/:id', { config: { adult: true } }, async (req): Promise<SavingsGoalDetail> => detail((req.params as { id: string }).id));

  app.patch('/api/money/goals/:id', { config: { adult: true } }, async (req): Promise<SavingsGoalDetail> => {
    const current = getRow((req.params as { id: string }).id);
    const patch = parse(patchSchema, req.body);
    const next: GoalRow = {
      ...current,
      name: patch.name ?? current.name,
      emoji: patch.emoji ?? current.emoji,
      target_pence: patch.target === undefined ? current.target_pence : toPence(patch.target),
      target_date: patch.targetDate === undefined ? current.target_date : patch.targetDate,
      monthly_pence: patch.monthlyContribution === undefined ? current.monthly_pence : patch.monthlyContribution ? toPence(patch.monthlyContribution) : null,
      start_date: patch.startDate ?? current.start_date,
      archived: patch.archived === undefined ? current.archived : patch.archived ? 1 : 0,
    };
    if (next.target_date && next.target_date < next.start_date) throw badRequest('targetDate: the target date must be after the start');
    q.update.run(next);
    checkReached(current.id);
    logActivity(app, req, {
      action: next.archived !== current.archived ? (next.archived ? 'archived' : 'restored') : 'updated',
      recordType: 'money.goal',
      recordId: next.id,
      summary: `${nameOf(app, req)} ${next.archived !== current.archived ? (next.archived ? 'put away' : 'brought back') : 'changed'} the savings goal ${next.name}`,
      changes: [textChange('Name', current.name, next.name), moneyChange('Target', current.target_pence, next.target_pence), textChange('Target date', current.target_date, next.target_date), moneyChange('Each month', current.monthly_pence, next.monthly_pence)],
      url: `/money/goals/${next.id}`,
    });
    engine.changed();
    return detail(current.id);
  });

  app.delete('/api/money/goals/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const row = getRow((req.params as { id: string }).id);
    const contributions = q.contributions.all(row.id) as ContributionRow[];
    q.remove.run(row.id); // its contributions go with it (ON DELETE CASCADE)
    // Recently deleted keeps the goal with every contribution, so putting it back restores exactly what was saved.
    keepDeleted(app, req, { recordType: 'money.goal', recordId: row.id, title: `Savings goal: ${row.name}`, snapshot: { goal: row, contributions } });
    logActivity(app, req, { action: 'deleted', recordType: 'money.goal', recordId: row.id, summary: `${nameOf(app, req)} deleted the savings goal ${row.name}`, url: '/money/goals' });
    engine.changed();
    return { ok: true };
  });

  app.post('/api/money/goals/:id/contributions', { config: { adult: true } }, async (req): Promise<SavingsGoalDetail> => {
    const goal = getRow((req.params as { id: string }).id);
    const input = parse(contributionSchema, req.body);
    const pence = toPence(input.amount);
    if (pence < 0 && savedFor(goal.id) + pence < 0) throw badRequest('amount: that is more than has been saved');
    const who = input.memberId === undefined ? req.auth!.memberId : input.memberId;
    if (who) checkMembers([who], engine.knownMembers(), false, 'memberId');
    const contributionId = newId();
    q.insertContribution.run({ id: contributionId, goal_id: goal.id, date: input.date ?? engine.today(), amount_pence: pence, member_id: who ?? null, note: input.note ?? '', created_at: nowIso() });
    checkReached(goal.id);
    logActivity(app, req, {
      action: pence < 0 ? 'withdrawn' : 'saved',
      recordType: 'money.goal',
      recordId: goal.id,
      summary: pence < 0 ? `${nameOf(app, req)} took ${gbp(-pence)} out of ${goal.name}` : `${nameOf(app, req)} put ${gbp(pence)} towards ${goal.name}`,
      url: `/money/goals/${goal.id}`,
    });
    engine.changed();
    return detail(goal.id);
  });

  app.delete('/api/money/goals/:id/contributions/:contributionId', { config: { adult: true } }, async (req): Promise<SavingsGoalDetail> => {
    const { id, contributionId } = req.params as { id: string; contributionId: string };
    const goal = getRow(id);
    const row = q.contribution.get(contributionId, goal.id) as ContributionRow | undefined;
    if (!row) throw notFound('No such entry');
    q.removeContribution.run(row.id);
    checkReached(goal.id);
    const what = `${gbp(Math.abs(row.amount_pence))} ${row.amount_pence < 0 ? 'taken out of' : 'put towards'} ${goal.name}`;
    keepDeleted(app, req, { recordType: 'money.contribution', recordId: row.id, title: `Savings entry: ${what}`, snapshot: row });
    logActivity(app, req, { action: 'deleted', recordType: 'money.goal', recordId: goal.id, summary: `${nameOf(app, req)} removed a savings entry: ${what}`, url: `/money/goals/${goal.id}` });
    engine.changed();
    return detail(goal.id);
  });

  app.services.trash?.handler('money.goal', {
    module: 'money',
    restore(snapshot) {
      const snap = snapshot as { goal: GoalRow; contributions: ContributionRow[] };
      q.insert.run(snap.goal);
      for (const c of snap.contributions ?? []) q.insertContribution.run(c);
      engine.changed();
    },
  });

  app.services.trash?.handler('money.contribution', {
    module: 'money',
    restore(snapshot) {
      const row = snapshot as ContributionRow;
      if (!q.get.get(row.goal_id)) throw httpError(409, 'goal_gone', 'Put the savings goal back first');
      q.insertContribution.run(row);
      checkReached(row.goal_id);
      engine.changed();
    },
  });

  return { list };
}
