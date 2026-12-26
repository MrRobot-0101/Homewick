/**
 * Storage for the money module: migrations, row shapes and the prepared statements.
 * Amounts are whole pence; lists are JSON text; dates are "YYYY-MM-DD".
 */
import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import type { CostCategory, IsoDate } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { localDate } from '../../core/util.js';

export const BUILTIN_CATEGORIES: { id: CostCategory; name: string; emoji: string }[] = [
  { id: 'housing', name: 'Housing', emoji: '🏠' },
  { id: 'utilities', name: 'Bills and utilities', emoji: '💡' },
  { id: 'insurance', name: 'Insurance', emoji: '🛡️' },
  { id: 'transport', name: 'Cars and transport', emoji: '🚗' },
  { id: 'food', name: 'Food and groceries', emoji: '🛒' },
  { id: 'subscriptions', name: 'Subscriptions', emoji: '📺' },
  { id: 'pets', name: 'Pets', emoji: '🐾' },
  { id: 'children', name: 'Children', emoji: '🧒' },
  { id: 'holidays', name: 'Holidays', emoji: '✈️' },
  { id: 'gifts', name: 'Presents', emoji: '🎁' },
  { id: 'savings', name: 'Savings', emoji: '🐷' },
  { id: 'debt', name: 'Loans and cards', emoji: '💳' },
  { id: 'other', name: 'Everything else', emoji: '📦' },
];
export const BUILTIN_IDS = new Set<string>(BUILTIN_CATEGORIES.map((c) => c.id));

/** Categories whose costs are essential unless the family says otherwise. */
export const ESSENTIAL_CATEGORIES = new Set<string>(['housing', 'utilities', 'insurance', 'transport', 'food', 'children', 'debt', 'pets']);

const sqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;

export const moneyMigrations: Migration[] = [
  {
    id: 'money-001-init',
    sql: `
      CREATE TABLE money_categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        emoji TEXT NOT NULL DEFAULT '💷',
        builtin INTEGER NOT NULL DEFAULT 0,
        limit_pence INTEGER,
        archived INTEGER NOT NULL DEFAULT 0,
        sort INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      ${BUILTIN_CATEGORIES.map(
        (c, i) => `INSERT INTO money_categories (id, name, emoji, builtin, sort, created_at) VALUES (${sqlText(c.id)}, ${sqlText(c.name)}, ${sqlText(c.emoji)}, 1, ${i}, '2026-01-01T00:00:00.000Z');`,
      ).join('\n      ')}

      CREATE TABLE money_incomes (
        id TEXT PRIMARY KEY,
        member_id TEXT,
        label TEXT NOT NULL,
        amount_pence INTEGER NOT NULL,
        frequency TEXT NOT NULL DEFAULT 'monthly',
        pay_day INTEGER,
        anchor_date TEXT,
        notes TEXT NOT NULL DEFAULT '',
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE money_payments (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'direct-debit',
        category TEXT NOT NULL DEFAULT 'other',
        amount_pence INTEGER NOT NULL,
        frequency TEXT NOT NULL DEFAULT 'monthly',
        -- The day of the month it really falls on (31 → 28 Feb → 31 Mar).
        payment_day INTEGER,
        -- Any one date it is taken on; later dates are worked out from it.
        anchor_date TEXT,
        account TEXT NOT NULL DEFAULT '',
        member_ids TEXT NOT NULL DEFAULT '[]',
        contract_end TEXT,
        notice_days INTEGER,
        ends_on TEXT,
        cancel_url TEXT,
        notes TEXT NOT NULL DEFAULT '',
        essential INTEGER NOT NULL DEFAULT 1,
        trial_ends TEXT,
        last_reviewed TEXT,
        linked_module TEXT,
        linked_id TEXT,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Price history and known future changes, for regular payments ("money:pay-…") and renewals ("renewals:…").
      CREATE TABLE money_price_changes (
        id TEXT PRIMARY KEY,
        ref TEXT NOT NULL,
        effective_date TEXT NOT NULL,
        old_pence INTEGER,
        new_pence INTEGER NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        -- 1 once the new price is the current one.
        applied INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX money_price_changes_by_ref ON money_price_changes (ref, effective_date);

      -- What Money remembers about costs it does not own (renewals, other modules' costs).
      CREATE TABLE money_cost_prefs (
        ref TEXT PRIMARY KEY,
        essential INTEGER,
        ignored INTEGER NOT NULL DEFAULT 0,
        notice_days INTEGER,
        cancel_url TEXT,
        member_ids TEXT NOT NULL DEFAULT '[]',
        last_reviewed TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE money_spends (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        amount_pence INTEGER NOT NULL,
        category TEXT NOT NULL,
        member_id TEXT,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX money_spends_by_date ON money_spends (date);

      -- The budget as it stood in each month, so earlier months can be looked back at.
      CREATE TABLE money_months (
        month TEXT PRIMARY KEY,
        snapshot TEXT NOT NULL,
        saved_on TEXT NOT NULL
      );

      CREATE TABLE money_expenses (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        description TEXT NOT NULL,
        amount_pence INTEGER NOT NULL,
        paid_by TEXT NOT NULL,
        split_mode TEXT NOT NULL DEFAULT 'equal',
        shares TEXT NOT NULL DEFAULT '[]',
        repayment INTEGER NOT NULL DEFAULT 0,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX money_expenses_by_date ON money_expenses (date);

      CREATE TABLE money_goals (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        emoji TEXT NOT NULL DEFAULT '🎯',
        target_pence INTEGER NOT NULL,
        target_date TEXT,
        monthly_pence INTEGER,
        start_date TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0,
        reached_on TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE money_goal_contributions (
        id TEXT PRIMARY KEY,
        goal_id TEXT NOT NULL REFERENCES money_goals(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        amount_pence INTEGER NOT NULL,
        member_id TEXT,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX money_goal_contributions_by_goal ON money_goal_contributions (goal_id, date);
    `,
  },
  {
    id: 'money-002-count-once',
    sql: `
      -- The first payment of a payment that has not begun yet (nothing is paid before it).
      ALTER TABLE money_payments ADD COLUMN starts_on TEXT;
      -- "These are two different bills" (1), and "this is the same as that one" (the ref counted instead).
      ALTER TABLE money_cost_prefs ADD COLUMN separate INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE money_cost_prefs ADD COLUMN same_as TEXT;
    `,
  },
  {
    // Only adds columns and a table. Present spending already logged by a known grown-up becomes private to
    // them (it only narrows who sees the details; amounts and totals are untouched).
    id: 'money-003-privacy-and-merges',
    sql: `
      -- Who logged a spend (only they see a private one in detail) and whether it is private.
      ALTER TABLE money_spends ADD COLUMN created_by TEXT;
      ALTER TABLE money_spends ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
      UPDATE money_spends SET created_by = member_id WHERE created_by IS NULL;
      UPDATE money_spends SET private = 1 WHERE category = 'gifts' AND created_by IS NOT NULL;

      -- A shared expense kept between the people sharing it.
      ALTER TABLE money_expenses ADD COLUMN created_by TEXT;
      ALTER TABLE money_expenses ADD COLUMN private INTEGER NOT NULL DEFAULT 0;

      -- Every "same bill" / "different bills" decision, so it can be undone.
      CREATE TABLE money_merge_log (
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        member_id TEXT,
        action TEXT NOT NULL,
        ref TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        other_ref TEXT,
        other_label TEXT,
        -- The cost's same_as / separate before the decision, to put back on undo.
        before_same_as TEXT,
        before_separate INTEGER NOT NULL DEFAULT 0,
        undone_at TEXT,
        undone_by TEXT
      );
      CREATE INDEX money_merge_log_by_ref ON money_merge_log (ref, at);
    `,
  },
  {
    // The first pay day of pay that has not begun yet (nothing comes in before it).
    id: 'money-004-income-starts',
    sql: 'ALTER TABLE money_incomes ADD COLUMN starts_on TEXT;',
  },
  {
    // A present budget's own line is named after its budget ("…:m-<member id>", "…:o"). Links and choices stored under
    // numbered names ("…:m0", "…:o1") move to these. The numbers run over the budgets as stored: the grown-ups' own
    // by member id, then the overall one. Needs the Occasions tables, which come first.
    id: 'money-005-present-budget-names',
    sql: `
      CREATE TEMP TABLE money_budget_names AS
        WITH own AS (
          SELECT b.occasion_id || ':' || b.year AS line, b.recipient_id AS member_id,
                 ROW_NUMBER() OVER (PARTITION BY b.occasion_id, b.year ORDER BY b.recipient_id) - 1 AS n
          FROM occasions_budgets b JOIN members m ON m.id = b.recipient_id
          WHERE b.recipient_type = 'member' AND m.role <> 'child'
        )
        SELECT 'budget:' || line || ':m' || n AS was, 'budget:' || line || ':m-' || member_id AS name FROM own
        UNION ALL
        SELECT 'budget:' || b.occasion_id || ':' || b.year || ':o' || (SELECT COUNT(*) FROM own WHERE own.line = b.occasion_id || ':' || b.year),
               'budget:' || b.occasion_id || ':' || b.year || ':o'
        FROM occasions_budgets b WHERE b.recipient_type = 'overall';

      UPDATE money_payments SET linked_id = (SELECT name FROM money_budget_names WHERE was = linked_id)
        WHERE linked_module = 'occasions' AND linked_id IN (SELECT was FROM money_budget_names);
      UPDATE OR IGNORE money_cost_prefs SET ref = (SELECT 'occasions:' || name FROM money_budget_names WHERE 'occasions:' || was = ref)
        WHERE ref IN (SELECT 'occasions:' || was FROM money_budget_names);
      UPDATE money_cost_prefs SET same_as = (SELECT 'occasions:' || name FROM money_budget_names WHERE 'occasions:' || was = same_as)
        WHERE same_as IN (SELECT 'occasions:' || was FROM money_budget_names);
      UPDATE money_merge_log SET ref = (SELECT 'occasions:' || name FROM money_budget_names WHERE 'occasions:' || was = ref)
        WHERE ref IN (SELECT 'occasions:' || was FROM money_budget_names);
      UPDATE money_merge_log SET other_ref = (SELECT 'occasions:' || name FROM money_budget_names WHERE 'occasions:' || was = other_ref)
        WHERE other_ref IN (SELECT 'occasions:' || was FROM money_budget_names);
      UPDATE money_merge_log SET before_same_as = (SELECT 'occasions:' || name FROM money_budget_names WHERE 'occasions:' || was = before_same_as)
        WHERE before_same_as IN (SELECT 'occasions:' || was FROM money_budget_names);

      DROP TABLE money_budget_names;
    `,
  },
  {
    // The day a first date was given, which "not started yet" is judged from. For rows already there, the
    // day they were last saved (pay has only the day it was added).
    id: 'money-006-start-noted',
    sql: `
      ALTER TABLE money_payments ADD COLUMN start_noted TEXT;
      ALTER TABLE money_incomes ADD COLUMN start_noted TEXT;
      UPDATE money_payments SET start_noted = substr(updated_at, 1, 10) WHERE starts_on IS NOT NULL;
      UPDATE money_incomes SET start_noted = substr(created_at, 1, 10) WHERE starts_on IS NOT NULL;
    `,
  },
];

/* ───────────────────────────────── Row shapes ──────────────────────────────── */

export interface CategoryRow {
  id: string;
  name: string;
  emoji: string;
  builtin: number;
  limit_pence: number | null;
  archived: number;
  sort: number;
  created_at: string;
}
export interface IncomeRow {
  id: string;
  member_id: string | null;
  label: string;
  amount_pence: number;
  frequency: string;
  pay_day: number | null;
  anchor_date: string | null;
  notes: string;
  archived: number;
  created_at: string;
  starts_on: string | null;
  start_noted: string | null;
}
export interface PaymentRow {
  id: string;
  name: string;
  kind: string;
  category: string;
  amount_pence: number;
  frequency: string;
  payment_day: number | null;
  anchor_date: string | null;
  account: string;
  member_ids: string;
  contract_end: string | null;
  notice_days: number | null;
  ends_on: string | null;
  cancel_url: string | null;
  notes: string;
  essential: number;
  trial_ends: string | null;
  last_reviewed: string | null;
  linked_module: string | null;
  linked_id: string | null;
  archived: number;
  created_at: string;
  updated_at: string;
  starts_on: string | null;
  start_noted: string | null;
}
export interface PriceChangeRow {
  id: string;
  ref: string;
  effective_date: string;
  old_pence: number | null;
  new_pence: number;
  note: string;
  applied: number;
  created_at: string;
}
export interface PrefsRow {
  ref: string;
  essential: number | null;
  ignored: number;
  notice_days: number | null;
  cancel_url: string | null;
  member_ids: string;
  last_reviewed: string | null;
  updated_at: string;
  separate: number;
  same_as: string | null;
}
export interface SpendRow {
  id: string;
  date: string;
  amount_pence: number;
  category: string;
  member_id: string | null;
  note: string;
  created_at: string;
  created_by: string | null;
  private: number;
}
export interface ExpenseRow {
  id: string;
  date: string;
  description: string;
  amount_pence: number;
  paid_by: string;
  split_mode: string;
  shares: string;
  repayment: number;
  note: string;
  created_at: string;
  created_by: string | null;
  private: number;
}
export interface MergeRow {
  id: string;
  at: string;
  member_id: string | null;
  action: string;
  ref: string;
  label: string;
  other_ref: string | null;
  other_label: string | null;
  before_same_as: string | null;
  before_separate: number;
  undone_at: string | null;
  undone_by: string | null;
}
export interface GoalRow {
  id: string;
  name: string;
  emoji: string;
  target_pence: number;
  target_date: string | null;
  monthly_pence: number | null;
  start_date: string;
  archived: number;
  reached_on: string | null;
  created_at: string;
}
export interface ContributionRow {
  id: string;
  goal_id: string;
  date: string;
  amount_pence: number;
  member_id: string | null;
  note: string;
  created_at: string;
}

export function jsonStrings(text: string): string[] {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/* ─────────────────────────────── Per-app state ─────────────────────────────── */

export interface MoneyState {
  app: FastifyInstance;
  db: Database.Database;
  /** The clock; tests replace it. */
  now: () => Date;
  /** Household-local today. */
  today(): IsoDate;
}

const states = new WeakMap<FastifyInstance, MoneyState>();

export function initMoneyState(app: FastifyInstance): MoneyState {
  const state: MoneyState = {
    app,
    db: app.db,
    now: () => new Date(),
    today() {
      let tz = app.settings.get().timezone;
      try {
        new Intl.DateTimeFormat('en-GB', { timeZone: tz });
      } catch {
        tz = 'UTC';
      }
      return localDate(tz, state.now());
    },
  };
  states.set(app, state);
  return state;
}

/** The module's state for an app (tests use it to set the clock). */
export function moneyState(app: FastifyInstance): MoneyState {
  const state = states.get(app);
  if (!state) throw new Error('money module is not registered on this app');
  return state;
}

/** Refs of the costs Money owns. */
export const paymentRef = (id: string): string => `money:pay-${id}`;
export const goalRef = (id: string): string => `money:goal-${id}`;
export const renewalRef = (id: string): string => `renewals:${id}`;
export const refOf = (module: string, id: string): string => `${module}:${id}`;
/** "money:pay-abc" → the payment id; null for any other ref. */
export const paymentIdOf = (ref: string): string | null => (ref.startsWith('money:pay-') ? ref.slice('money:pay-'.length) : null);
export const renewalIdOf = (ref: string): string | null => (ref.startsWith('renewals:') ? ref.slice('renewals:'.length) : null);

/**
 * Take a person who has left the household off Money's current records. Amounts never change:
 * spending, savings contributions and shared expenses keep their figures (the person becomes
 * "someone"; a shared-expense balance against them stays until it is settled).
 */
export function removeMember(db: Database.Database, memberId: string): void {
  const dropFrom = (table: string, key: string) => {
    const rows = db.prepare(`SELECT ${key} AS k, member_ids FROM ${table} WHERE member_ids LIKE ?`).all(`%${JSON.stringify(memberId)}%`) as { k: string; member_ids: string }[];
    const update = db.prepare(`UPDATE ${table} SET member_ids = ? WHERE ${key} = ?`);
    for (const r of rows) update.run(JSON.stringify(jsonStrings(r.member_ids).filter((id) => id !== memberId)), r.k);
  };
  db.transaction(() => {
    db.prepare('UPDATE money_incomes SET member_id = NULL WHERE member_id = ?').run(memberId);
    db.prepare('UPDATE money_spends SET member_id = NULL WHERE member_id = ?').run(memberId);
    // Their private present spending stays counted in every total (inside "Presents"); nobody else sees its details.
    db.prepare('UPDATE money_spends SET created_by = NULL WHERE created_by = ?').run(memberId);
    db.prepare('UPDATE money_expenses SET created_by = NULL WHERE created_by = ?').run(memberId);
    db.prepare('UPDATE money_merge_log SET member_id = NULL WHERE member_id = ?').run(memberId);
    db.prepare('UPDATE money_merge_log SET undone_by = NULL WHERE undone_by = ?').run(memberId);
    db.prepare('UPDATE money_goal_contributions SET member_id = NULL WHERE member_id = ?').run(memberId);
    dropFrom('money_payments', 'id');
    dropFrom('money_cost_prefs', 'ref');
  })();
}
