/**
 * The mortgage: one or more parts, each with a dated balance log and a record of overpayments.
 * Works out loan-to-value, how long is left on the fix, what the payment could become at another
 * rate and what overpaying would save. Documents are attachments on "house.mortgage".
 */
import { z } from 'zod';
import type {
  AgendaItem,
  CostItem,
  HouseMortgageBalance,
  HouseMortgageEstimate,
  HouseMortgageOverpayment,
  HouseMortgageOverview,
  HouseMortgagePayment,
  HouseMortgageView,
  HouseProperty,
  IsoDate,
} from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { addDays, badRequest, newId, notFound, nowIso, parse } from '../../core/util.js';
import {
  ADULT,
  agendaItem,
  idParam,
  inRange,
  insertRow,
  longDate,
  memberOf,
  money,
  monthsUntil,
  parseQuery,
  nextDayOfMonth,
  toColumns,
  updateRow,
  wholeMonthsBetween,
  zDate,
  zDayOfMonth,
  zMoney,
  zPercent,
  zText,
  type HouseCtx,
} from './common.js';
import { allowanceWarning, allowanceYear, amortise, estimateBalance, fixStage, loanToValue, monthlyInterest, monthlyPayment, payoff } from './mortgage-maths.js';
import { changesOf, gbp, keepDeleted, logActivity, removeFiles, removeFilesLater, text } from './platform.js';

export const mortgageMigrations: Migration[] = [
  {
    id: 'house-005-mortgage',
    sql: `
      CREATE TABLE house_mortgages (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT 'Mortgage',
        lender TEXT NOT NULL DEFAULT '',
        account_ref TEXT NOT NULL DEFAULT '',
        start_date TEXT,
        original_loan REAL,
        interest_rate REAL,
        rate_type TEXT NOT NULL DEFAULT 'fixed',
        repayment_type TEXT NOT NULL DEFAULT 'repayment',
        fixed_ends TEXT,
        follow_on_rate REAL,
        monthly_payment REAL,
        payment_day INTEGER,
        term_ends TEXT,
        overpayment_allowance_pct REAL,
        allowance_year TEXT NOT NULL DEFAULT 'calendar',
        erc_notes TEXT NOT NULL DEFAULT '',
        product_fee REAL,
        broker_name TEXT NOT NULL DEFAULT '',
        broker_phone TEXT NOT NULL DEFAULT '',
        broker_email TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE TABLE house_mortgage_balances (
        id TEXT PRIMARY KEY,
        mortgage_id TEXT NOT NULL REFERENCES house_mortgages(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        balance REAL NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX house_mortgage_balances_by_part ON house_mortgage_balances (mortgage_id, date);
      CREATE TABLE house_mortgage_overpayments (
        id TEXT PRIMARY KEY,
        mortgage_id TEXT NOT NULL REFERENCES house_mortgages(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        amount REAL NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX house_mortgage_overpayments_by_part ON house_mortgage_overpayments (mortgage_id, date);
    `,
  },
  {
    // The lender's figures kept apart from Homewick's own: every balance so far was typed in by the family,
    // except the ones older versions logged by themselves after an overpayment, which were Homewick's sums.
    // Regular payments get their own log, apart from overpayments. Nothing is dropped or deleted.
    id: 'house-011-mortgage-payments',
    sql: `
      ALTER TABLE house_mortgage_balances ADD COLUMN source TEXT NOT NULL DEFAULT 'statement';
      UPDATE house_mortgage_balances SET source = 'estimate' WHERE note = 'After overpayment';
      CREATE TABLE house_mortgage_payments (
        id TEXT PRIMARY KEY,
        mortgage_id TEXT NOT NULL REFERENCES house_mortgages(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        amount REAL NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_by TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX house_mortgage_payments_by_part ON house_mortgage_payments (mortgage_id, date);
    `,
  },
];

interface PartRow {
  id: string;
  name: string;
  lender: string;
  account_ref: string;
  start_date: string | null;
  original_loan: number | null;
  interest_rate: number | null;
  rate_type: string;
  repayment_type: string;
  fixed_ends: string | null;
  follow_on_rate: number | null;
  monthly_payment: number | null;
  payment_day: number | null;
  term_ends: string | null;
  overpayment_allowance_pct: number | null;
  allowance_year: string;
  erc_notes: string;
  product_fee: number | null;
  broker_name: string;
  broker_phone: string;
  broker_email: string;
  notes: string;
  created_at: string;
}
interface LogRow {
  id: string;
  mortgage_id: string;
  date: string;
  balance: number;
  amount: number;
  note: string;
  source?: string;
  created_at: string;
}

const COLUMNS = {
  name: 'name',
  lender: 'lender',
  accountRef: 'account_ref',
  startDate: 'start_date',
  originalLoan: 'original_loan',
  interestRate: 'interest_rate',
  rateType: 'rate_type',
  repaymentType: 'repayment_type',
  fixedEnds: 'fixed_ends',
  followOnRate: 'follow_on_rate',
  monthlyPayment: 'monthly_payment',
  paymentDay: 'payment_day',
  termEnds: 'term_ends',
  overpaymentAllowancePct: 'overpayment_allowance_pct',
  allowanceYear: 'allowance_year',
  ercNotes: 'erc_notes',
  productFee: 'product_fee',
  brokerName: 'broker_name',
  brokerPhone: 'broker_phone',
  brokerEmail: 'broker_email',
  notes: 'notes',
};

const partSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    lender: zText(80),
    accountRef: zText(60),
    startDate: zDate.nullable(),
    originalLoan: zMoney.nullable(),
    balance: zMoney.nullable(),
    interestRate: zPercent.nullable(),
    rateType: z.enum(['fixed', 'tracker', 'variable']),
    repaymentType: z.enum(['repayment', 'interest-only']),
    fixedEnds: zDate.nullable(),
    followOnRate: zPercent.nullable(),
    monthlyPayment: zMoney.nullable(),
    paymentDay: zDayOfMonth.nullable(),
    termEnds: zDate.nullable(),
    overpaymentAllowancePct: zPercent.nullable(),
    allowanceYear: z.enum(['calendar', 'anniversary']),
    ercNotes: zText(600),
    productFee: zMoney.nullable(),
    brokerName: zText(80),
    brokerPhone: zText(40),
    brokerEmail: zText(120),
    notes: zText(2000),
  })
  .partial();
const balanceSchema = z.object({ date: zDate.optional(), balance: zMoney, note: zText(200).optional() });
const paymentSchema = z.object({ date: zDate.optional(), amount: zMoney.refine((n) => n > 0, 'expected an amount above zero').optional(), note: zText(200).optional() });
/** Most lenders let you overpay this much of the balance each year without a charge. */
export const DEFAULT_ALLOWANCE_PCT = 10;
const overpaymentSchema = z.object({
  date: zDate.optional(),
  amount: zMoney.refine((n) => n > 0, 'expected an amount above zero'),
  note: zText(200).optional(),
  adjustBalance: z.boolean().optional(),
});
const propertySchema = z.object({ value: zMoney.nullable(), valuedOn: zDate.nullable(), purchasePrice: zMoney.nullable(), purchaseDate: zDate.nullable() }).partial();

const EMPTY_PROPERTY: HouseProperty = { value: null, valuedOn: null, purchasePrice: null, purchaseDate: null };

const sum = (values: (number | null)[]): number | null => {
  const known = values.filter((v): v is number => v !== null);
  return known.length ? money(known.reduce((a, b) => a + b, 0)) : null;
};

/**
 * The estimate itself, as a pure function of a part and today's date (so it can be tested exactly).
 * `rate` = the comparison rate to try; `extraMonthly` / `lumpSum` = the overpayment "what if".
 */
export const TERM_ENDED = 'The term has ended with a balance still owed — speak to your lender about what happens next.';

export function estimate(part: HouseMortgageView, today: IsoDate, ask: { rate: number | null; extraMonthly: number; lumpSum: number }): HouseMortgageEstimate {
  const interestOnly = part.repaymentType === 'interest-only';
  // Today's balance: Homewick's estimate when it has one (the lender's last figure may be months old).
  const balance = part.estimatedBalance ?? part.balance;
  const missing: string[] = [];
  if (balance === null) missing.push('the balance');
  if (!part.termEnds && !interestOnly) missing.push('the date the term ends');
  if (balance === null || (!part.termEnds && !interestOnly)) {
    return { available: false, missing: `Add ${missing.join(' and ')} to see estimates.`, comparison: null, overpayment: null };
  }
  // Past the end of the term with money still owed: there is no "rest of the term" to spread a
  // payment over, so no sum here would mean anything. That is a conversation with the lender.
  if (part.termEnds && part.termEnds <= today && balance > 0) {
    return { available: false, missing: TERM_ENDED, comparison: null, overpayment: null };
  }
  const monthsLeft = part.termEnds ? monthsUntil(today, part.termEnds) : 0;
  const rate = part.interestRate;
  // What is paid now: the family's own figure, or worked out from the balance, rate and term.
  const payment = part.monthlyPayment ?? (rate === null ? null : interestOnly ? monthlyInterest(balance, rate) : monthlyPayment(balance, rate, monthsLeft));

  let comparison: HouseMortgageEstimate['comparison'] = null;
  if (ask.rate !== null) {
    const from = part.fixedEnds && part.fixedEnds > today ? part.fixedEnds : today;
    const monthsBefore = wholeMonthsBetween(today, from);
    // Until then the balance carries on falling at today's rate and payment (when both are known).
    const balanceThen = interestOnly || rate === null || payment === null ? balance : amortise(balance, rate, payment, monthsBefore).balance;
    const monthsLeftThen = Math.max(0, monthsLeft - monthsBefore);
    const next = interestOnly ? monthlyInterest(balanceThen, ask.rate) : monthlyPayment(balanceThen, ask.rate, monthsLeftThen);
    comparison = {
      rate: ask.rate,
      from,
      balanceThen: money(balanceThen),
      monthsLeftThen,
      payment: money(next),
      currentPayment: payment === null ? null : money(payment),
      difference: payment === null ? null : money(next - payment),
    };
  }

  let overpayment: HouseMortgageEstimate['overpayment'] = null;
  if ((ask.extraMonthly > 0 || ask.lumpSum > 0) && !interestOnly && rate !== null && payment !== null) {
    const baseline = payoff(balance, rate, payment);
    const faster = payoff(Math.max(0, balance - ask.lumpSum), rate, payment + ask.extraMonthly);
    if (baseline && faster) {
      const yearly = ask.extraMonthly * 12 + ask.lumpSum;
      overpayment = {
        extraMonthly: ask.extraMonthly,
        lumpSum: ask.lumpSum,
        baselineMonths: baseline.months,
        baselineInterest: money(baseline.interest),
        months: faster.months,
        interest: money(faster.interest),
        monthsSaved: baseline.months - faster.months,
        interestSaved: money(baseline.interest - faster.interest),
        // Against what is still free this allowance year, not the whole allowance.
        overAllowanceBy: part.allowance.remaining === null ? null : money(Math.max(0, yearly - part.allowance.remaining)),
      };
    }
  }

  const need = rate === null ? 'Add the interest rate to see what overpaying would save.' : null;
  return { available: true, missing: need, comparison, overpayment };
}

export interface MortgageStore {
  overview(): HouseMortgageOverview;
  agenda(from: IsoDate, to: IsoDate): AgendaItem[];
  costs(): CostItem[];
}

export function registerMortgage(ctx: HouseCtx): MortgageStore {
  const { app, db } = ctx;

  const property = (): HouseProperty => ({ ...EMPTY_PROPERTY, ...(ctx.kvGet<Partial<HouseProperty>>('property') ?? {}) });

  function toView(r: PartRow, today: IsoDate): HouseMortgageView {
    const balanceRows = db.prepare('SELECT * FROM house_mortgage_balances WHERE mortgage_id = ? ORDER BY date DESC, created_at DESC, rowid DESC').all(r.id) as LogRow[];
    const overRows = db.prepare('SELECT * FROM house_mortgage_overpayments WHERE mortgage_id = ? ORDER BY date DESC, created_at DESC, rowid DESC').all(r.id) as LogRow[];
    const payRows = db.prepare('SELECT * FROM house_mortgage_payments WHERE mortgage_id = ? ORDER BY date DESC, created_at DESC, rowid DESC').all(r.id) as LogRow[];
    const balances: HouseMortgageBalance[] = balanceRows.map((b) => ({ id: b.id, date: b.date, balance: b.balance, note: b.note, source: b.source === 'estimate' ? 'estimate' : 'statement' }));
    const overpayments: HouseMortgageOverpayment[] = overRows.map((o) => ({ id: o.id, date: o.date, amount: o.amount, note: o.note }));
    const payments: HouseMortgagePayment[] = payRows.map((o) => ({ id: o.id, date: o.date, amount: o.amount, note: o.note }));
    // Only what the lender said is ever shown as the balance; Homewick's sums are the estimate below.
    const statements = balances.filter((b) => b.source === 'statement');
    const latest = statements[0] ?? null;
    const fix = fixStage(r.fixed_ends, today);
    const allowanceKind = r.allowance_year === 'anniversary' ? 'anniversary' : 'calendar';
    const year = allowanceYear(allowanceKind, r.start_date, today);
    // The allowance is a share of what was owed when the allowance year began.
    // Nothing logged that early: a mortgage that began during this allowance year started at the
    // original loan; otherwise the earliest figure we hold is the nearest thing.
    const oldest = statements.length ? statements[statements.length - 1].balance : null;
    const beganThisYear = r.start_date !== null && r.start_date >= year.start;
    const atYearStart = statements.find((b) => b.date <= year.start)?.balance ?? (beganThisYear ? (r.original_loan ?? oldest) : (oldest ?? r.original_loan));
    const limit = r.overpayment_allowance_pct !== null && atYearStart != null ? money((atYearStart * r.overpayment_allowance_pct) / 100) : null;
    const used = money(overpayments.filter((o) => o.date >= year.start && o.date <= year.end).reduce((s, o) => s + o.amount, 0));
    const balance = latest ? latest.balance : r.original_loan;
    const balanceDate = latest ? latest.date : r.original_loan !== null ? r.start_date : null;
    const est = homewickEstimate(
      r,
      latest ? { date: latest.date, balance: latest.balance, fromLoan: false } : r.original_loan !== null && r.start_date ? { date: r.start_date, balance: r.original_loan, fromLoan: true } : null,
      payments,
      overpayments,
      today,
    );
    return {
      id: r.id,
      name: r.name,
      lender: r.lender,
      accountRef: r.account_ref,
      startDate: r.start_date,
      originalLoan: r.original_loan,
      interestRate: r.interest_rate,
      rateType: r.rate_type === 'tracker' ? 'tracker' : r.rate_type === 'variable' ? 'variable' : 'fixed',
      repaymentType: r.repayment_type === 'interest-only' ? 'interest-only' : 'repayment',
      fixedEnds: r.fixed_ends,
      followOnRate: r.follow_on_rate,
      monthlyPayment: r.monthly_payment,
      paymentDay: r.payment_day,
      termEnds: r.term_ends,
      overpaymentAllowancePct: r.overpayment_allowance_pct,
      allowanceYear: allowanceKind,
      ercNotes: r.erc_notes,
      productFee: r.product_fee,
      brokerName: r.broker_name,
      brokerPhone: r.broker_phone,
      brokerEmail: r.broker_email,
      notes: r.notes,
      createdAt: r.created_at,
      balance,
      balanceDate,
      estimatedBalance: est.balance,
      estimatedBalanceDate: est.balance === null ? null : today,
      estimateNote: est.note,
      balances,
      overpayments,
      payments,
      fixDaysLeft: fix.daysLeft,
      fixStage: fix.stage,
      termMonthsLeft: r.term_ends ? monthsUntil(today, r.term_ends) : null,
      termEnded: r.term_ends !== null && r.term_ends <= today && ((est.balance ?? balance) ?? 0) > 0,
      allowance: {
        yearStart: year.start,
        yearEnd: year.end,
        limit,
        used,
        remaining: limit === null ? null : money(Math.max(0, limit - used)),
        warning: allowanceWarning(limit, used, r.overpayment_allowance_pct),
      },
    };
  }

  /** Homewick's estimate of today's balance, with a sentence on how it was reached (or what is missing). */
  function homewickEstimate(
    r: PartRow,
    start: { date: IsoDate; balance: number; fromLoan: boolean } | null,
    payments: HouseMortgagePayment[],
    overpayments: HouseMortgageOverpayment[],
    today: IsoDate,
  ): { balance: number | null; note: string | null } {
    if (!start) return { balance: null, note: 'Add a balance from a statement (or the loan and the day it started) and Homewick will estimate what is owed now.' };
    if (start.date > today) return { balance: null, note: null };
    if (r.interest_rate === null) return { balance: null, note: 'Add the interest rate and Homewick will estimate what is owed now.' };
    const out = estimateBalance({
      start: { date: start.date, balance: start.balance },
      rate: r.interest_rate,
      fixedEnds: r.fixed_ends,
      followOnRate: r.follow_on_rate,
      repayment: r.repayment_type === 'interest-only' ? 'interest-only' : 'repayment',
      monthlyPayment: r.monthly_payment,
      paymentDay: r.payment_day ?? Number(start.date.slice(8, 10)),
      termEnds: r.term_ends,
      payments,
      overpayments,
      today,
    });
    if (!out) return { balance: null, note: 'Add the monthly payment (or when the term ends) and Homewick will estimate what is owed now.' };
    const parts: string[] = [];
    if (out.months) {
      const assumed = out.months - out.logged;
      parts.push(
        `${out.months} monthly payment${out.months === 1 ? '' : 's'}` +
          (out.logged && assumed ? ` (${out.logged} ticked off as paid, ${assumed} assumed)` : out.logged ? ' (all ticked off as paid)' : ' (assumed paid as usual)'),
      );
    }
    if (out.overpaid) parts.push(`${gbp(out.overpaid)} of overpayments`);
    const from = start.fromLoan ? `the ${gbp(start.balance)} borrowed on ${longDate(start.date)}` : `the lender's figure on ${longDate(start.date)}`;
    const note = parts.length
      ? `Homewick's estimate, from ${from}, with ${parts.join(' and ')} and interest charged monthly at ${r.interest_rate}%. Your lender's statement is the real figure.`
      : start.fromLoan
        ? `Same as the ${gbp(start.balance)} borrowed: nothing paid since ${longDate(start.date)}.`
        : `Same as your lender's figure: nothing paid since ${longDate(start.date)}.`;
    return { balance: out.balance, note };
  }

  const rows = (): PartRow[] => db.prepare('SELECT * FROM house_mortgages ORDER BY created_at, rowid').all() as PartRow[];
  const getRow = (id: string): PartRow => {
    const row = db.prepare('SELECT * FROM house_mortgages WHERE id = ?').get(id) as PartRow | undefined;
    if (!row) throw notFound('No such mortgage');
    return row;
  };
  const one = (id: string): HouseMortgageView => toView(getRow(id), ctx.today());

  function overview(): HouseMortgageOverview {
    const today = ctx.today();
    const parts = rows().map((r) => toView(r, today));
    const prop = property();
    const balance = sum(parts.map((p) => p.balance));
    const withFix = parts.filter((p) => p.fixedEnds !== null).sort((a, b) => a.fixedEnds!.localeCompare(b.fixedEnds!));
    const next = withFix[0];
    return {
      property: prop,
      parts,
      totals: {
        balance,
        estimatedBalance: parts.some((p) => p.balance !== null && p.estimatedBalance === null) ? null : sum(parts.map((p) => p.estimatedBalance)),
        monthlyPayment: sum(parts.map((p) => p.monthlyPayment)),
        ltv: loanToValue(balance, prop.value),
        equity: balance !== null && prop.value !== null ? money(prop.value - balance) : null,
      },
      nextFixEnd: next ? { partId: next.id, name: next.name, date: next.fixedEnds!, daysLeft: next.fixDaysLeft!, stage: next.fixStage } : null,
    };
  }

  const changed = () => {
    app.bus.publish('house');
    app.bus.publish('agenda');
    ctx.costsChanged();
  };
  /** A balance or overpayment moved: no dates change, but what Money adds up might. */
  const logChanged = () => {
    app.bus.publish('house');
    ctx.costsChanged();
  };
  /** A figure from the lender (a statement, their app, the offer). */
  const logBalance = (mortgageId: string, date: IsoDate, balance: number, note: string) =>
    insertRow(db, 'house_mortgage_balances', { id: newId(), mortgage_id: mortgageId, date, balance: money(balance), note, source: 'statement', created_at: nowIso() });
  const partName = (r: Pick<PartRow, 'name' | 'lender'>) => (r.name && r.name !== 'Mortgage' ? r.name : r.lender ? `the ${r.lender} mortgage` : 'the mortgage');

  app.get('/api/house/mortgage', ADULT, async (): Promise<HouseMortgageOverview> => overview());

  app.put('/api/house/mortgage/property', ADULT, async (req): Promise<HouseMortgageOverview> => {
    const patch = parse(propertySchema, req.body);
    const next = { ...property(), ...patch };
    // A new value with no date is taken as today's figure.
    if (patch.value !== undefined && patch.value !== null && patch.valuedOn === undefined) next.valuedOn = ctx.today();
    ctx.kvSet('property', next);
    app.bus.publish('house');
    return overview();
  });

  app.post('/api/house/mortgage/parts', ADULT, async (req): Promise<HouseMortgageView> => {
    const input = parse(partSchema, req.body ?? {});
    const id = newId();
    const { balance, ...rest } = input;
    db.transaction(() => {
      insertRow(db, 'house_mortgages', {
        ...toColumns(
          {
            ...rest,
            name: rest.name ?? (rows().length ? `Mortgage part ${rows().length + 1}` : 'Mortgage'),
            allowanceYear: rest.allowanceYear ?? (rest.startDate ? 'anniversary' : 'calendar'),
            // The usual allowance unless the family says otherwise (they can change it, or clear it).
            overpaymentAllowancePct: rest.overpaymentAllowancePct === undefined ? DEFAULT_ALLOWANCE_PCT : rest.overpaymentAllowancePct,
          },
          COLUMNS,
        ),
        id,
        created_at: nowIso(),
      });
      if (balance != null) logBalance(id, ctx.today(), balance, '');
    })();
    logActivity(ctx, req, { action: 'created', recordType: 'house.mortgage', recordId: id, summary: `added ${partName(getRow(id))}`, url: '/house/mortgage' });
    changed();
    return one(id);
  });

  app.get('/api/house/mortgage/parts/:id', ADULT, async (req): Promise<HouseMortgageView> => one(idParam(req)));

  app.patch('/api/house/mortgage/parts/:id', ADULT, async (req): Promise<HouseMortgageView> => {
    const current = getRow(idParam(req));
    const { balance, ...patch } = parse(partSchema, req.body);
    const before = one(current.id);
    db.transaction(() => {
      updateRow(db, 'house_mortgages', current.id, toColumns(patch, COLUMNS));
      if (balance != null) logBalance(current.id, ctx.today(), balance, '');
    })();
    const after = one(current.id);
    const changes = changesOf(before, after, {
      lender: ['Lender', text],
      interestRate: ['Rate (%)', text],
      fixedEnds: ['Deal ends', text],
      monthlyPayment: ['Monthly payment', gbp],
      termEnds: ['Term ends', text],
      overpaymentAllowancePct: ['Overpayment allowance (%)', text],
      balance: ["Lender's balance", gbp],
    });
    if (changes.length) logActivity(ctx, req, { action: 'updated', recordType: 'house.mortgage', recordId: current.id, summary: `updated ${partName(getRow(current.id))}`, changes, url: '/house/mortgage' });
    changed();
    return after;
  });

  app.delete('/api/house/mortgage/parts/:id', ADULT, async (req): Promise<{ ok: true }> => {
    const row = getRow(idParam(req));
    const child = (table: string) => db.prepare(`SELECT * FROM ${table} WHERE mortgage_id = ?`).all(row.id) as Record<string, string | number | null>[];
    const snapshot = { part: row, balances: child('house_mortgage_balances'), overpayments: child('house_mortgage_overpayments'), payments: child('house_mortgage_payments') };
    db.prepare('DELETE FROM house_mortgages WHERE id = ?').run(row.id); // its logs go with it
    const kept = keepDeleted(ctx, req, { recordType: 'house.mortgage', recordId: row.id, title: row.name !== 'Mortgage' ? row.name : row.lender ? `${row.lender} mortgage` : 'Mortgage', snapshot });
    removeFilesLater(ctx, kept, 'house.mortgage', [row.id]);
    logActivity(ctx, req, { action: 'deleted', recordType: 'house.mortgage', recordId: row.id, summary: `removed ${partName(row)}`, url: '/house/mortgage' });
    changed();
    return { ok: true };
  });

  // Back with every balance, payment and overpayment it had, once.
  app.services.trash?.handler('house.mortgage', {
    module: 'house',
    restore(snapshot) {
      const s = snapshot as { part: PartRow; balances: Record<string, string | number | null>[]; overpayments: Record<string, string | number | null>[]; payments: Record<string, string | number | null>[] };
      insertRow(db, 'house_mortgages', s.part as unknown as Record<string, string | number | null>);
      for (const b of s.balances) insertRow(db, 'house_mortgage_balances', b);
      for (const o of s.overpayments) insertRow(db, 'house_mortgage_overpayments', o);
      for (const p of s.payments ?? []) insertRow(db, 'house_mortgage_payments', p);
      changed();
    },
    purge(snapshot) {
      removeFiles(ctx, 'house.mortgage', [(snapshot as { part: PartRow }).part.id]);
    },
  });

  app.post('/api/house/mortgage/parts/:id/balances', ADULT, async (req): Promise<HouseMortgageView> => {
    const part = getRow(idParam(req));
    const input = parse(balanceSchema, req.body);
    const date = input.date ?? ctx.today();
    if (date > ctx.today()) throw badRequest('date: a balance cannot be dated in the future');
    logBalance(part.id, date, input.balance, input.note ?? '');
    logActivity(ctx, req, { action: 'updated', recordType: 'house.mortgage', recordId: part.id, summary: `noted the lender's balance for ${partName(part)}`, changes: [{ field: "Lender's balance", from: null, to: `${gbp(input.balance)} on ${date}` }], url: '/house/mortgage' });
    logChanged();
    return one(part.id);
  });

  app.delete('/api/house/mortgage/parts/:id/balances/:entryId', ADULT, async (req): Promise<HouseMortgageView> => {
    const part = getRow(idParam(req));
    const gone = db.prepare('DELETE FROM house_mortgage_balances WHERE id = ? AND mortgage_id = ?').run(idParam(req, 'entryId'), part.id);
    if (!gone.changes) throw notFound('No such balance');
    logChanged();
    return one(part.id);
  });

  app.post('/api/house/mortgage/parts/:id/overpayments', ADULT, async (req): Promise<HouseMortgageView> => {
    const part = getRow(idParam(req));
    const input = parse(overpaymentSchema, req.body);
    const today = ctx.today();
    const date = input.date ?? today;
    if (date > today) throw badRequest('date: an overpayment cannot be dated in the future');
    // Kept apart from the regular payments, and never turned into a "balance": it comes off Homewick's
    // estimate, and the lender's own figure is whatever the family next enters from a statement.
    insertRow(db, 'house_mortgage_overpayments', { id: newId(), mortgage_id: part.id, date, amount: money(input.amount), note: input.note ?? '', created_at: nowIso() });
    logActivity(ctx, req, { action: 'created', recordType: 'house.mortgage', recordId: part.id, summary: `logged a ${gbp(money(input.amount))} overpayment on ${partName(part)}`, url: '/house/mortgage' });
    logChanged();
    return one(part.id);
  });

  app.delete('/api/house/mortgage/parts/:id/overpayments/:entryId', ADULT, async (req): Promise<HouseMortgageView> => {
    const part = getRow(idParam(req));
    const entry = db.prepare('SELECT * FROM house_mortgage_overpayments WHERE id = ? AND mortgage_id = ?').get(idParam(req, 'entryId'), part.id) as LogRow | undefined;
    if (!entry) throw notFound('No such overpayment');
    db.prepare('DELETE FROM house_mortgage_overpayments WHERE id = ?').run(entry.id);
    logActivity(ctx, req, { action: 'deleted', recordType: 'house.mortgage', recordId: part.id, summary: `removed a ${gbp(entry.amount)} overpayment from ${partName(part)}`, url: '/house/mortgage' });
    logChanged();
    return one(part.id);
  });

  /** A regular payment made (ticked off). Kept apart from overpayments; Homewick's estimate uses it for that month. */
  app.post('/api/house/mortgage/parts/:id/payments', ADULT, async (req): Promise<HouseMortgageView> => {
    const part = getRow(idParam(req));
    const input = parse(paymentSchema, req.body ?? {});
    const today = ctx.today();
    const date = input.date ?? today;
    if (date > today) throw badRequest('date: a payment cannot be dated in the future');
    const amount = input.amount ?? part.monthly_payment;
    if (amount == null) throw badRequest('amount: how much was paid? (or add the monthly payment to the mortgage)');
    // Ticked off twice in a row (a double tap, two grown-ups at once): one payment.
    const same = db.prepare('SELECT 1 FROM house_mortgage_payments WHERE mortgage_id = ? AND date = ? AND amount = ?').get(part.id, date, money(amount));
    if (!same) {
      insertRow(db, 'house_mortgage_payments', { id: newId(), mortgage_id: part.id, date, amount: money(amount), note: input.note ?? '', created_by: memberOf(req), created_at: nowIso() });
      logActivity(ctx, req, { action: 'created', recordType: 'house.mortgage', recordId: part.id, summary: `ticked off a ${gbp(money(amount))} payment on ${partName(part)}`, url: '/house/mortgage' });
      logChanged();
    }
    return one(part.id);
  });

  app.delete('/api/house/mortgage/parts/:id/payments/:entryId', ADULT, async (req): Promise<HouseMortgageView> => {
    const part = getRow(idParam(req));
    const entry = db.prepare('SELECT * FROM house_mortgage_payments WHERE id = ? AND mortgage_id = ?').get(idParam(req, 'entryId'), part.id) as LogRow | undefined;
    if (!entry) throw notFound('No such payment');
    db.prepare('DELETE FROM house_mortgage_payments WHERE id = ?').run(entry.id);
    logActivity(ctx, req, { action: 'deleted', recordType: 'house.mortgage', recordId: part.id, summary: `removed a ${gbp(entry.amount)} payment from ${partName(part)}`, url: '/house/mortgage' });
    logChanged();
    return one(part.id);
  });

  app.get('/api/house/mortgage/parts/:id/estimate', ADULT, async (req): Promise<HouseMortgageEstimate> => {
    const q = parseQuery(req.query, ['rate', 'extraMonthly', 'lumpSum']);
    const number = (name: string, raw: string | undefined, max: number): number | null => {
      if (raw === undefined || raw === '') return null;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > max) throw badRequest(`${name}: expected a number between 0 and ${max}`);
      return n;
    };
    const today = ctx.today();
    return estimate(toView(getRow(idParam(req)), today), today, {
      rate: number('rate', q.rate, 30),
      extraMonthly: number('extraMonthly', q.extraMonthly, 1_000_000) ?? 0,
      lumpSum: number('lumpSum', q.lumpSum, 100_000_000) ?? 0,
    });
  });

  function agenda(from: IsoDate, to: IsoDate): AgendaItem[] {
    const out: AgendaItem[] = [];
    for (const r of rows()) {
      const who = [r.lender, r.name !== 'Mortgage' ? r.name : ''].filter(Boolean).join(' · ');
      const deal = r.rate_type === 'fixed' ? 'fixed rate' : 'deal';
      if (inRange(r.fixed_ends, from, to)) {
        out.push(
          agendaItem({
            id: `fix-end:${r.id}`,
            date: r.fixed_ends,
            title: `Mortgage ${deal} ends`,
            detail: [who, 'start looking at new deals — most lenders let you lock a rate up to 6 months ahead'].filter(Boolean).join(' · '),
            icon: '🏦',
            url: '/house/mortgage',
            // Core looks 120 days ahead; the 180-day nudge is its own item below.
            remindDaysBefore: [120, 90, 60, 30, 7],
          }),
        );
      }
      const windowOpens = r.fixed_ends ? addDays(r.fixed_ends, -180) : null;
      if (inRange(windowOpens, from, to)) {
        out.push(
          agendaItem({
            id: `fix-window:${r.id}`,
            date: windowOpens,
            title: 'Time to look at new mortgage deals',
            detail: [who, `your ${deal} ends on ${longDate(r.fixed_ends!)} — most lenders let you lock a rate up to 6 months ahead`].filter(Boolean).join(' · '),
            icon: '🏦',
            url: '/house/mortgage',
            remindDaysBefore: [0],
          }),
        );
      }
      if (inRange(r.term_ends, from, to)) {
        // An interest-only mortgage is not paid off at the end of its term: the whole balance falls due.
        if (r.repayment_type === 'interest-only') {
          out.push(
            agendaItem({
              id: `term-end:${r.id}`,
              date: r.term_ends,
              title: 'Interest-only mortgage term ends — balance due',
              detail: [who, 'the whole balance has to be repaid or refinanced — talk to your lender or a broker in good time'].filter(Boolean).join(' · '),
              icon: '🏦',
              url: '/house/mortgage',
              remindDaysBefore: [120, 30],
            }),
          );
        } else {
          out.push(agendaItem({ id: `term-end:${r.id}`, date: r.term_ends, title: 'Mortgage paid off', detail: who || null, icon: '🎉', url: '/house/mortgage' }));
        }
      }
    }
    return out;
  }

  function costs(): CostItem[] {
    const today = ctx.today();
    return rows().flatMap((r): CostItem[] => {
      if (r.monthly_payment === null || r.monthly_payment <= 0) return [];
      // Past the end of the term the payment only stops once nothing is owed.
      const termOver = r.term_ends !== null && r.term_ends < today;
      if (termOver && !((toView(r, today).balance ?? 0) > 0)) return [];
      const endsOn = termOver ? null : r.term_ends;
      const nextDue = r.payment_day ? nextDayOfMonth(today, r.payment_day) : null;
      return [
        {
          id: `mortgage:${r.id}`,
          module: 'house',
          label: ['Mortgage', r.lender || (r.name !== 'Mortgage' ? r.name : '')].filter(Boolean).join(' — '),
          category: 'housing',
          amount: r.monthly_payment,
          frequency: 'monthly',
          // No payment falls after the last one.
          nextDue: nextDue && endsOn && nextDue > endsOn ? null : nextDue,
          endsOn,
          url: '/house/mortgage',
          estimated: false,
          kind: 'committed',
          subject: 'mortgage',
        },
      ];
    });
  }

  return { overview, agenda, costs };
}
