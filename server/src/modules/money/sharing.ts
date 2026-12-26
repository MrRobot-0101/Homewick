/**
 * Shared expenses and who owes what: log what someone paid and how it is split, keep running
 * balances between the grown-ups, and work out the fewest repayments that settle everything.
 */
import { z } from 'zod';
import type { ExpenseSplitMode, SharedExpense, SharedExpensesView } from '@homewick/shared';
import { badRequest, newId, notFound, nowIso, parse } from '../../core/util.js';
import type { Engine } from './engine.js';
import { keepDeleted, logActivity, moneyChange, nameOf, textChange } from './hooks.js';
import { gbp, simplifyDebts, splitByWeights, splitEqually, toPence, toPounds } from './maths.js';
import { amount, checkMembers, isoDate, memberId, note } from './schemas.js';
import type { ExpenseRow } from './store.js';

const SPLIT_MODES = ['equal', 'amounts', 'shares'] as const satisfies readonly ExpenseSplitMode[];

const expenseFields = {
  description: z.string().trim().min(1, 'say what it was for').max(120),
  amount,
  paidBy: memberId,
  date: isoDate,
  splitMode: z.enum(SPLIT_MODES),
  split: z
    .array(z.object({ memberId, value: z.number().finite().min(0).max(10_000_000).optional() }))
    .min(1, 'choose at least one person')
    .max(30),
  note,
  private: z.boolean(),
};
const createSchema = z.object(expenseFields).partial().required({ description: true, amount: true, paidBy: true });
const patchSchema = z.object(expenseFields).partial();
const settleSchema = z.object({ from: memberId, to: memberId, amount, date: isoDate.optional(), note: note.optional() });

interface Share {
  memberId: string;
  pence: number;
}

/**
 * Work out each person's part of an expense in whole pence, adding up exactly to the total.
 * Pure. Throws a plain-English message when the split does not make sense.
 */
export function sharesFor(total: number, mode: ExpenseSplitMode, split: { memberId: string; value?: number }[]): Share[] {
  const ids = split.map((s) => s.memberId);
  if (new Set(ids).size !== ids.length) throw badRequest('split: each person can only appear once');
  if (mode === 'equal') {
    const parts = splitEqually(total, split.length);
    return split.map((s, i) => ({ memberId: s.memberId, pence: parts[i] }));
  }
  if (mode === 'amounts') {
    const parts = split.map((s) => toPence(s.value ?? 0));
    const sum = parts.reduce((a, b) => a + b, 0);
    if (sum !== total) throw badRequest(`split: the amounts add up to £${toPounds(sum).toFixed(2)}, not £${toPounds(total).toFixed(2)}`);
    return split.map((s, i) => ({ memberId: s.memberId, pence: parts[i] })).filter((s) => s.pence > 0);
  }
  const weights = split.map((s) => s.value ?? 0);
  if (!(weights.reduce((a, b) => a + b, 0) > 0)) throw badRequest('split: give at least one person a share');
  const parts = splitByWeights(total, weights);
  return split.map((s, i) => ({ memberId: s.memberId, pence: parts[i] })).filter((s) => s.pence > 0);
}

/** Net position of everyone involved: what they paid minus their share (positive = they are owed). Pure. */
export function balancesOf(expenses: { paidBy: string; pence: number; shares: Share[] }[]): Map<string, { paid: number; share: number }> {
  const out = new Map<string, { paid: number; share: number }>();
  const entry = (id: string) => {
    let e = out.get(id);
    if (!e) out.set(id, (e = { paid: 0, share: 0 }));
    return e;
  };
  for (const e of expenses) {
    entry(e.paidBy).paid += e.pence;
    for (const s of e.shares) entry(s.memberId).share += s.pence;
  }
  return out;
}

/** Returns whether a viewer may see an expense (a private one only for the people in it), for its files. */
export function registerSharing(engine: Engine): {
  seesExpense(id: string, viewer: string | null): boolean;
  /** The people a private expense is between; null for one that is not private (or is not there). */
  privateTo(id: string): string[] | null;
} {
  const { app, db } = engine.state;
  const q = {
    all: db.prepare('SELECT * FROM money_expenses ORDER BY date DESC, created_at DESC, rowid DESC'),
    get: db.prepare('SELECT * FROM money_expenses WHERE id = ?'),
    insert: db.prepare(
      `INSERT INTO money_expenses (id, date, description, amount_pence, paid_by, split_mode, shares, repayment, note, created_at, created_by, private)
       VALUES (@id, @date, @description, @amount_pence, @paid_by, @split_mode, @shares, @repayment, @note, @created_at, @created_by, @private)`,
    ),
    update: db.prepare(
      `UPDATE money_expenses SET date = @date, description = @description, amount_pence = @amount_pence, paid_by = @paid_by, split_mode = @split_mode,
         shares = @shares, note = @note, private = @private WHERE id = @id`,
    ),
    remove: db.prepare('DELETE FROM money_expenses WHERE id = ?'),
  };

  const parseShares = (text: string): Share[] => {
    try {
      const parsed: unknown = JSON.parse(text);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((s): s is Share => typeof s === 'object' && s !== null && typeof (s as Share).memberId === 'string' && Number.isInteger((s as Share).pence));
    } catch {
      return [];
    }
  };

  const view = (r: ExpenseRow): SharedExpense => ({
    id: r.id,
    date: r.date,
    description: r.description,
    amount: toPounds(r.amount_pence),
    paidBy: r.paid_by,
    splitMode: (SPLIT_MODES as readonly string[]).includes(r.split_mode) ? (r.split_mode as ExpenseSplitMode) : 'equal',
    shares: parseShares(r.shares).map((s) => ({ memberId: s.memberId, amount: toPounds(s.pence) })),
    repayment: r.repayment === 1,
    note: r.note,
    createdAt: r.created_at,
    private: r.private === 1,
  });

  /** Who a private expense is between: whoever paid, everyone sharing it, and whoever logged it. */
  const peopleIn = (r: ExpenseRow): string[] => [...new Set([r.paid_by, ...parseShares(r.shares).map((s) => s.memberId), ...(r.created_by ? [r.created_by] : [])])];
  const seesExpense = (r: ExpenseRow, viewer: string | null | undefined): boolean => r.private !== 1 || (viewer !== null && viewer !== undefined && peopleIn(r).includes(viewer));

  /** The expense, if `viewer` may see it; "No such expense" otherwise. */
  const getRow = (id: string, viewer: string | null | undefined): ExpenseRow => {
    const row = q.get.get(id) as ExpenseRow | undefined;
    if (!row || !seesExpense(row, viewer)) throw notFound('No such expense');
    return row;
  };

  app.services.trash?.handler('money.expense', {
    module: 'money',
    restore(snapshot) {
      q.insert.run(snapshot as ExpenseRow);
      engine.changed();
    },
    purge(snapshot) {
      const id = (snapshot as { id?: string } | null)?.id;
      if (id) app.services.attachments?.removeFor('money.expense', id);
    },
  });

  /** Who shares it by default: all the grown-ups. */
  const everyone = () => engine.adultIds().map((id) => ({ memberId: id }));

  function overview(limit: number, viewer: string | null): SharedExpensesView {
    const rows = q.all.all() as ExpenseRow[];
    // Everyone's balances count every expense; what a private one was for is only listed for the people in it.
    const listed = rows.filter((r) => seesExpense(r, viewer));
    const net = balancesOf(rows.map((r) => ({ paidBy: r.paid_by, pence: r.amount_pence, shares: parseShares(r.shares) })));
    // Every grown-up gets a row, even with nothing against their name yet; someone who has left keeps theirs while money is outstanding.
    const members = engine.knownMembers();
    const ids = new Set(engine.adultIds());
    for (const [id, e] of net) if (e.paid !== e.share) ids.add(id);
    const balances = [...ids].map((id) => {
      const e = net.get(id) ?? { paid: 0, share: 0 };
      return { memberId: id, paid: toPounds(e.paid), share: toPounds(e.share), balance: toPounds(e.paid - e.share) };
    });
    balances.sort((a, b) => (members.get(a.memberId)?.name ?? '').localeCompare(members.get(b.memberId)?.name ?? ''));
    const repayments = simplifyDebts(new Map([...net].map(([id, e]) => [id, e.paid - e.share]))).map((t) => ({ from: t.from, to: t.to, amount: toPounds(t.pence) }));
    return {
      expenses: listed.slice(0, limit).map(view),
      balances,
      repayments,
      total: toPounds(rows.filter((r) => r.repayment === 0).reduce((sum, r) => sum + r.amount_pence, 0)),
      privateCount: rows.length - listed.length,
    };
  }

  app.get('/api/money/expenses', { config: { adult: true } }, async (req): Promise<SharedExpensesView> => {
    const raw = Number((req.query as { limit?: string }).limit);
    return overview(Number.isInteger(raw) && raw > 0 ? Math.min(raw, 1000) : 200, req.auth!.memberId);
  });

  app.post('/api/money/expenses', { config: { adult: true } }, async (req): Promise<SharedExpense> => {
    const input = parse(createSchema, req.body);
    const members = engine.knownMembers();
    checkMembers([input.paidBy], members, true, 'paidBy');
    const mode = input.splitMode ?? 'equal';
    const split = input.split ?? everyone();
    checkMembers(
      split.map((s) => s.memberId),
      members,
      true,
      'split',
    );
    const total = toPence(input.amount);
    const row: ExpenseRow = {
      id: newId(),
      date: input.date ?? engine.today(),
      description: input.description,
      amount_pence: total,
      paid_by: input.paidBy,
      split_mode: mode,
      shares: JSON.stringify(sharesFor(total, mode, split)),
      repayment: 0,
      note: input.note ?? '',
      created_at: nowIso(),
      created_by: req.auth!.memberId,
      private: input.private ? 1 : 0,
    };
    q.insert.run(row);
    logActivity(app, req, {
      action: 'created',
      recordType: 'money.expense',
      recordId: row.id,
      summary: row.private ? `${nameOf(app, req)} logged a private shared expense` : `${nameOf(app, req)} logged ${row.description}: ${gbp(total)}`,
      url: '/money/shared',
      onlyFor: row.private ? peopleIn(row) : undefined,
    });
    engine.changed();
    return view(row);
  });

  app.post('/api/money/expenses/settle', { config: { adult: true } }, async (req): Promise<SharedExpense> => {
    const input = parse(settleSchema, req.body);
    if (input.from === input.to) throw badRequest('to: choose two different people');
    // Someone who has left the household can still be settled with while money is outstanding against their name.
    const net = balancesOf((q.all.all() as ExpenseRow[]).map((r) => ({ paidBy: r.paid_by, pence: r.amount_pence, shares: parseShares(r.shares) })));
    const members = engine.knownMembers();
    const outstanding = (id: string) => !members.has(id) && net.has(id) && net.get(id)!.paid !== net.get(id)!.share;
    checkMembers([input.from, input.to].filter((id) => !outstanding(id)), members, true, 'from');
    const total = toPence(input.amount);
    const row: ExpenseRow = {
      id: newId(),
      date: input.date ?? engine.today(),
      description: 'Repayment',
      amount_pence: total,
      paid_by: input.from,
      split_mode: 'amounts',
      shares: JSON.stringify([{ memberId: input.to, pence: total }] satisfies Share[]),
      repayment: 1,
      note: input.note ?? '',
      created_at: nowIso(),
      created_by: req.auth!.memberId,
      private: 0,
    };
    q.insert.run(row);
    logActivity(app, req, { action: 'created', recordType: 'money.expense', recordId: row.id, summary: `${nameOf(app, req)} recorded a repayment of ${gbp(total)}`, url: '/money/shared' });
    engine.changed();
    return view(row);
  });

  app.patch('/api/money/expenses/:id', { config: { adult: true } }, async (req): Promise<SharedExpense> => {
    const current = getRow((req.params as { id: string }).id, req.auth!.memberId);
    const patch = parse(patchSchema, req.body);
    const members = engine.knownMembers();
    // People already in it stay allowed, so it can be corrected after one of them has left the household.
    const already = new Set([current.paid_by, ...parseShares(current.shares).map((s) => s.memberId)]);
    if (patch.paidBy && !already.has(patch.paidBy)) checkMembers([patch.paidBy], members, true, 'paidBy');
    const total = patch.amount === undefined ? current.amount_pence : toPence(patch.amount);
    let shares = parseShares(current.shares);
    let mode = current.split_mode;
    if (current.repayment === 1) {
      // A repayment only ever goes to one person: keep them, follow the amount.
      if (patch.split || patch.splitMode) throw badRequest('A repayment cannot be split — delete it and log an expense instead');
      shares = shares.slice(0, 1).map((s) => ({ ...s, pence: total }));
    } else if (patch.split || patch.splitMode || patch.amount !== undefined) {
      mode = patch.splitMode ?? current.split_mode;
      // Without a new split, the same people share the new amount (custom amounts cannot be guessed).
      const split = patch.split ?? (mode === 'equal' || patch.splitMode === 'equal' ? shares.map((s) => ({ memberId: s.memberId })) : null);
      if (!split) throw badRequest('split: say how the new amount is shared');
      checkMembers(
        split.map((s) => s.memberId).filter((id) => !already.has(id)),
        members,
        true,
        'split',
      );
      shares = sharesFor(total, mode as ExpenseSplitMode, split);
    }
    const next: ExpenseRow = {
      ...current,
      date: patch.date ?? current.date,
      description: patch.description ?? current.description,
      amount_pence: total,
      paid_by: patch.paidBy ?? current.paid_by,
      split_mode: mode,
      shares: JSON.stringify(shares),
      note: patch.note ?? current.note,
      private: patch.private === undefined ? current.private : patch.private ? 1 : 0,
    };
    q.update.run(next);
    // Made private: what was written about it before follows.
    if (next.private === 1 && current.private !== 1) app.services.activity?.restrict?.({ module: 'money', recordIds: [next.id] }, { memberIds: peopleIn(next) });
    const hide = current.private === 1 || next.private === 1;
    logActivity(app, req, {
      action: 'updated',
      recordType: 'money.expense',
      recordId: next.id,
      summary: hide ? `${nameOf(app, req)} changed a private shared expense` : `${nameOf(app, req)} changed ${next.description}`,
      changes: [moneyChange('Amount', current.amount_pence, next.amount_pence), ...(hide ? [] : [textChange('What for', current.description, next.description)])],
      url: '/money/shared',
      onlyFor: hide ? [...new Set([...peopleIn(current), ...peopleIn(next)])] : undefined,
    });
    engine.changed();
    return view(next);
  });

  app.delete('/api/money/expenses/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const row = getRow((req.params as { id: string }).id, req.auth!.memberId);
    q.remove.run(row.id);
    const onlyFor = row.private === 1 ? peopleIn(row) : undefined;
    if (app.services.trash) keepDeleted(app, req, { recordType: 'money.expense', recordId: row.id, title: row.private === 1 ? `Private expense (${gbp(row.amount_pence)})` : `${row.description} (${gbp(row.amount_pence)})`, snapshot: row, onlyFor });
    else app.services.attachments?.removeFor('money.expense', row.id);
    logActivity(app, req, { action: 'deleted', recordType: 'money.expense', recordId: row.id, summary: row.private === 1 ? `${nameOf(app, req)} deleted a private shared expense` : `${nameOf(app, req)} deleted ${row.description}`, url: '/money/shared', onlyFor });
    engine.changed();
    return { ok: true };
  });

  return {
    seesExpense(id, viewer) {
      const row = q.get.get(id) as ExpenseRow | undefined;
      return !!row && seesExpense(row, viewer);
    },
    privateTo(id) {
      const row = q.get.get(id) as ExpenseRow | undefined;
      return row && row.private === 1 ? peopleIn(row) : null;
    },
  };
}
