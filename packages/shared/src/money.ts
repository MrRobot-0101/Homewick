/**
 * Household finances ("Money") — API contract.
 * Owned by the money module: its request/response types live in this file only.
 *
 * Everything under /api/money is for adults only (children and wall displays get 403).
 * All amounts are pounds with at most two decimals (the server keeps whole pence).
 * Homewick never connects to a bank: every figure is typed in by the family or reported by
 * another part of Homewick through the household registry (`CostItem`).
 */
import type { ID, IsoDate, IsoDateTime } from './index.js';
import type { CostCategory, CostFrequency, CostKind } from './household.js';

/** How often money comes in or a regular payment goes out (never "one-off"). */
export type RegularCostFrequency = Exclude<CostFrequency, 'one-off'>;

/**
 * A cost anywhere in Homewick: `"<module>:<CostItem.id>"`, e.g. "money:pay-abc" (a regular payment),
 * "money:goal-abc" (a savings goal's monthly contribution), "renewals:abc", "vehicles:finance-abc".
 */
export type MoneyCostRef = string;

/* ───────────────────────────── Budget categories ───────────────────────────── */

/**
 * A budget category. The built-in ones are the `CostCategory` list (their id is the category name);
 * the family adds its own variable ones (groceries, fuel, eating out, fun, clothes…).
 * GET /api/money/categories[?includeArchived=1] → MoneyCategory[]
 * POST /api/money/categories (MoneyCategoryInput) · PATCH /api/money/categories/:id · DELETE /api/money/categories/:id
 * (built-in ones cannot be deleted; a family one with spending against it is archived instead)
 */
export interface MoneyCategory {
  id: string;
  name: string;
  emoji: string;
  /** True for the built-in `CostCategory` ones. */
  builtin: boolean;
  /** Monthly budget in pounds; null = no limit set. */
  monthlyLimit: number | null;
  archived: boolean;
  sort: number;
}
export interface MoneyCategoryInput {
  name: string;
  emoji?: string;
  monthlyLimit?: number | null;
}
export type MoneyCategoryPatch = Partial<MoneyCategoryInput> & { archived?: boolean };

/* ─────────────────────────────────── Income ────────────────────────────────── */

/**
 * Money coming in (take-home pay, benefits, rent received).
 * GET /api/money/incomes → MoneyIncome[] · POST (MoneyIncomeInput) · PATCH /api/money/incomes/:id · DELETE /api/money/incomes/:id
 */
export interface MoneyIncome {
  id: ID;
  /** Whose it is; null = the household's. */
  memberId: ID | null;
  /** "Salary", "Child benefit". */
  label: string;
  /** Take-home amount each time it is paid. */
  amount: number;
  frequency: RegularCostFrequency;
  /** Day of the month it arrives (1–31), for monthly, quarterly and yearly income. */
  payDay: number | null;
  /** The next pay date, when Homewick can work it out. */
  nextDate: IsoDate | null;
  /** The first pay date, while it is still to come (nothing is counted before that month). */
  startsOn?: IsoDate | null;
  /** Normalised to a month. */
  monthly: number;
  notes: string;
  archived: boolean;
}
export interface MoneyIncomeInput {
  memberId?: ID | null;
  label: string;
  amount: number;
  frequency?: RegularCostFrequency;
  payDay?: number | null;
  /** A known pay date (needed for weekly, fortnightly and four-weekly pay to land on the right days). */
  nextDate?: IsoDate | null;
  notes?: string;
  archived?: boolean;
}

/* ────────────────────────────── Regular payments ───────────────────────────── */

export type RegularPaymentKind = 'direct-debit' | 'standing-order' | 'subscription' | 'card' | 'other';

/**
 * A regular payment only Money knows about: a direct debit, standing order or subscription.
 * GET /api/money/payments[?includeArchived=1] → RegularPayment[] · POST (RegularPaymentInput)
 * GET /api/money/payments/:id · PATCH /api/money/payments/:id · DELETE /api/money/payments/:id
 * POST /api/money/payments/:id/reviewed → RegularPayment ("still worth it" — stamps lastReviewed with today)
 */
export interface RegularPayment {
  id: ID;
  name: string;
  kind: RegularPaymentKind;
  /** A MoneyCategory id. */
  category: string;
  /** What leaves the account each time. */
  amount: number;
  frequency: CostFrequency;
  /** Day of the month it is taken (1–31), for monthly, quarterly and yearly payments. */
  paymentDay: number | null;
  /** The next date it is taken (worked out from the last date given); null when no date is known. */
  nextDate: IsoDate | null;
  /** Which account it leaves from: "Joint account". */
  account: string;
  /** Who it is for / who uses it; empty = the whole household. */
  memberIds: ID[];
  /** End of the minimum term. The payment carries on after it unless `endsOn` is set. */
  contractEnd: IsoDate | null;
  /** Days of notice needed to leave at the end of the contract. */
  noticeDays: number | null;
  /** Last payment date, for payments that stop (a loan, a fixed plan). */
  endsOn: IsoDate | null;
  cancelUrl: string | null;
  notes: string;
  /** Essential (true) or nice-to-have (false). */
  essential: boolean;
  /** When a free trial ends and paying starts. */
  trialEnds: IsoDate | null;
  /** When someone last decided it is still worth having. */
  lastReviewed: IsoDate | null;
  /**
   * The cost elsewhere in Homewick that this payment is the same thing as (a renewal, the mortgage
   * reported by Our home…). That one is then left out of every total so it counts once.
   */
  linked: { module: string; id: string } | null;
  /**
   * The first payment, for a payment that has not begun yet (nothing is shown or reminded before it).
   * Set by the server when the next date given is more than one payment away; null otherwise.
   */
  startsOn: IsoDate | null;
  archived: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  /** Normalised to a month / a year (0 for a one-off). */
  monthly: number;
  yearly: number;
}
export interface RegularPaymentInput {
  name: string;
  amount: number;
  kind?: RegularPaymentKind;
  category?: string;
  frequency?: CostFrequency;
  paymentDay?: number | null;
  nextDate?: IsoDate | null;
  account?: string;
  memberIds?: ID[];
  contractEnd?: IsoDate | null;
  noticeDays?: number | null;
  endsOn?: IsoDate | null;
  cancelUrl?: string | null;
  notes?: string;
  essential?: boolean;
  trialEnds?: IsoDate | null;
  lastReviewed?: IsoDate | null;
  linked?: { module: string; id: string } | null;
  archived?: boolean;
}
/** PATCH body. When `amount` changes the old price is kept in the price history unless `keepHistory` is false. */
export type RegularPaymentPatch = Partial<RegularPaymentInput> & { keepHistory?: boolean };

/* ───────────────────── Every regular cost, wherever it lives ───────────────── */

export type MoneyCommitmentKind =
  /** A regular payment kept in Money. */
  | 'payment'
  /** A renewal with a price. */
  | 'renewal'
  /** The energy tariff's estimated cost. */
  | 'energy'
  /** A savings goal's monthly contribution. */
  | 'goal'
  /** Reported by another part of Homewick (Our home, Vehicles, Pets, Trips, Occasions, Meals…). */
  | 'module';

/** Another cost, pointed at from this one ("counted once — also in Vehicles"). */
export interface MoneyCostPointer {
  ref: MoneyCostRef;
  label: string;
  /** "Renewals", "Vehicles", "Our home"… */
  sourceLabel: string;
  url: string;
}

/**
 * Why a cost is left out of every total:
 *  - `linked`     a regular payment in Money stands in for it
 *  - `duplicate`  it is the same bill as a cost in another area, which is counted instead
 *  - `part`       it is part of another cost that already includes it (car charging in the electricity bill)
 *  - `ignored`    the family said "do not count this"
 */
export type MoneyLeftOut = 'linked' | 'duplicate' | 'part' | 'ignored';

/** A price change: one that has happened (history) or one that is known to be coming. */
export interface MoneyPriceChange {
  id: ID;
  ref: MoneyCostRef;
  effectiveDate: IsoDate;
  /** Per payment for regular payments; per the renewal's own price period for renewals. */
  oldAmount: number | null;
  newAmount: number;
  /** newAmount − oldAmount (positive = dearer); null when the old price is not known. */
  difference: number | null;
  percent: number | null;
  /** What it does to the cost over a year (positive = dearer). */
  yearlyImpact: number | null;
  note: string;
  /** True while the date is still ahead. */
  upcoming: boolean;
  /** "tracked" = entered in Money; "renewed" = taken from the renewal's own "renewed" history. */
  source: 'tracked' | 'renewed';
  /** Only in the answer to recording a change: whether it became the price now. */
  priceUpdated?: boolean;
}
/**
 * POST /api/money/price-changes → MoneyPriceChange. Give exactly one of newAmount, increaseAmount or increasePercent
 * (the last two may be negative for a price cut). A date in the past or today is recorded as history and
 * updates the price now, unless a later change is on record; a future date is applied automatically on the day.
 * DELETE /api/money/price-changes/:id → { ok: true }
 */
export interface MoneyPriceChangeInput {
  /** A regular payment ("money:pay-…") or a renewal ("renewals:…"). */
  ref: MoneyCostRef;
  effectiveDate: IsoDate;
  newAmount?: number;
  increaseAmount?: number;
  increasePercent?: number;
  /** Only for filling in history: what it cost before (default: the price now). */
  oldAmount?: number;
  note?: string;
}

/**
 * One regular or expected cost, from anywhere in Homewick, as Money counts it.
 * GET /api/money/commitments → MoneyCommitment[] (biggest monthly cost first)
 * GET /api/money/commitments/detail?ref= → MoneyCommitmentDetail
 * PUT /api/money/commitments/prefs?ref= (MoneyCommitmentPrefsInput) → MoneyCommitment — for costs Money does not own
 * POST /api/money/commitments/reviewed?ref= → MoneyCommitment ("still worth it" for any subscription — stamps lastReviewed with today)
 */
export interface MoneyCommitment {
  ref: MoneyCostRef;
  kind: MoneyCommitmentKind;
  /** Module that reported it. */
  module: string;
  /** "Money", "Renewals", "Vehicles"… */
  sourceLabel: string;
  /** Id of the regular payment / renewal / goal behind it, for editing; null otherwise. */
  sourceId: ID | null;
  label: string;
  /** A MoneyCategory id. */
  category: string;
  amount: number;
  frequency: CostFrequency;
  /** Normalised to a month / a year (0 for a one-off). */
  monthly: number;
  yearly: number;
  nextDue: IsoDate | null;
  endsOn: IsoDate | null;
  /** In-app path to the thing itself. */
  url: string;
  /** True when the figure is an estimate rather than something the family typed in. */
  estimated: boolean;
  /** How firm the figure is: a bill or contract, Homewick's estimate, something planned, or a spending limit. */
  costKind: CostKind;
  /** The real-world bill it is ("car-insurance", "broadband"…), when its area says so. */
  subject: string | null;
  essential: boolean;
  /** The family said "do not count this". */
  ignored: boolean;
  /** Why it is left out of every total; null when it counts. */
  leftOut: MoneyLeftOut | null;
  /** The same bill recorded in another area, which is counted instead of this one ("Counted once — also in …"). */
  duplicateOf: MoneyCostPointer | null;
  /** Records of this same bill in other areas, left out because this one is counted. */
  alsoIn: MoneyCostPointer[];
  /** The family said this is a different bill from the one it looks like, so both count. */
  separate: boolean;
  /**
   * A counted cost in another area that looks like this one (same bill at a quite different price, or the
   * same kind of cost at nearly the same figure) but was not merged: the family is asked which to count.
   */
  lookalike: MoneyCostPointer | null;
  /** The cost that already includes this one; this one is then a breakdown line, never counted itself. */
  partOf: { ref: MoneyCostRef; label: string; url: string } | null;
  /** Breakdown lines inside this cost ("of which car charging about £53 a month"). */
  parts: { ref: MoneyCostRef; label: string; monthly: number; amount: number; frequency: CostFrequency; estimated: boolean; url: string }[];
  /** A one-off whose date has passed and that is still to pay: counted as due now. */
  overdue: boolean;
  /** For a regular payment that has not begun: its first payment date. */
  startsOn: IsoDate | null;
  memberIds: ID[];
  /** Recurring subscription (shown on the Subscriptions page). */
  subscription: boolean;
  /** Payment details, for regular payments only. */
  paymentKind: RegularPaymentKind | null;
  account: string | null;
  contractEnd: IsoDate | null;
  noticeDays: number | null;
  /** Last day to give notice (contractEnd − noticeDays). */
  noticeBy: IsoDate | null;
  cancelUrl: string | null;
  trialEnds: IsoDate | null;
  /**
   * A free trial is still running today: nothing is paid yet, so it is left out of this month's budget and
   * the running-cost totals, and only reaches the forecast from the day it turns into a paid subscription.
   */
  inTrial?: boolean;
  lastReviewed: IsoDate | null;
  /** True for a subscription nobody has looked at in a year. */
  reviewDue: boolean;
  /** For a regular payment: the cost it stands in for (which is therefore not counted separately). */
  linkedTo: { ref: MoneyCostRef; label: string; url: string; /** The cost is not there any more (deleted, or its area is switched off). */ missing: boolean } | null;
  /**
   * The price that price changes are entered against, and what it is for in words ("a month", "a year",
   * "each time"). For a regular payment this is `amount`; for a renewal it is the renewal's own price.
   */
  price: number;
  priceUnit: string;
  /** Known price changes still to come, soonest first. */
  rises: MoneyPriceChange[];
  /** Yearly cost once every known change has happened. */
  yearlyAfterRises: number;
}
export interface MoneyCommitmentDetail extends MoneyCommitment {
  /** Past price changes, newest first (includes the renewal's own "renewed" history). */
  history: MoneyPriceChange[];
  /** For a renewal or other cost that a regular payment stands in for: that payment. */
  paidBy: { ref: MoneyCostRef; label: string; amount: number; frequency: CostFrequency } | null;
  /** True when price changes can be tracked on it (regular payments and renewals). */
  trackable: boolean;
}
/** Extra facts Money keeps about a cost it does not own (a renewal, or something another module reports). */
export interface MoneyCommitmentPrefsInput {
  essential?: boolean | null;
  ignored?: boolean;
  /** Renewals only. */
  noticeDays?: number | null;
  cancelUrl?: string | null;
  memberIds?: ID[];
  lastReviewed?: IsoDate | null;
  /** "These are two different bills": count this one even though it looks like a cost in another area. */
  separate?: boolean;
  /** "This is the same as that one": stop counting this, the cost at `sameAs` is counted instead. null clears it. */
  sameAs?: MoneyCostRef | null;
}

/* ─────────────────────────────── Monthly budget ────────────────────────────── */

/** One cost inside a budget category, as it counts this month. */
export interface MoneyBudgetItem {
  ref: MoneyCostRef;
  label: string;
  /** What it adds to this month: a month's worth of a regular cost, or the whole of a one-off due now. */
  monthly: number;
  estimated: boolean;
  costKind: CostKind;
  /** A one-off due this month (or overdue), not a regular cost. */
  oneOff: boolean;
  /** A one-off whose date has passed and that is still to pay. */
  overdue: boolean;
  url: string;
}
export interface MoneyBudgetCategory {
  id: string;
  name: string;
  emoji: string;
  builtin: boolean;
  /** Monthly limit; null = none set. */
  limit: number | null;
  /** Bills and contracts (and savings contributions): regular ones normalised to a month, plus one-offs due now. */
  committed: number;
  /** Intended costs due this month (a project, an optional final payment). */
  planned: number;
  /** Spending limits the family set elsewhere (Meals' weekly food budget, Occasions' present budgets). */
  allowance: number;
  /** Homewick's estimates (energy use, home charging). */
  estimated: number;
  /** allowance + estimated: what logged spending replaces (never adds to). */
  expected: number;
  /** Logged spending this month — what was actually spent. */
  spent: number;
  /** committed + planned + whichever is larger of expected and spent. */
  used: number;
  /** limit − used; null without a limit. */
  left: number | null;
  over: boolean;
  items: MoneyBudgetItem[];
}
/**
 * GET /api/money/budget[?month=YYYY-MM] → MoneyBudgetMonth (default: this month).
 * A past month shows the budget as it stood at the end of that month, with spending always live.
 * GET /api/money/budget/months → MoneyBudgetMonthSummary[] (newest first; months with a saved budget or any spending)
 */
export interface MoneyBudgetMonth {
  /** "YYYY-MM" */
  month: string;
  isCurrent: boolean;
  /** False for a past month Homewick has no saved budget for (only the spending log is shown). */
  hasBudget: boolean;
  income: { id: ID; memberId: ID | null; label: string; monthly: number }[];
  categories: MoneyBudgetCategory[];
  totals: {
    income: number;
    /** Sum of the category limits. */
    budgeted: number;
    committed: number;
    planned: number;
    allowance: number;
    estimated: number;
    expected: number;
    spent: number;
    /** Sum of every category's `used`. */
    used: number;
    /** income − used: what is left over to save. */
    left: number;
  };
  /** Days left in the month including today (0 for a past month). */
  daysLeft: number;
}
export interface MoneyBudgetMonthSummary {
  month: string;
  income: number;
  used: number;
  spent: number;
  left: number;
  hasBudget: boolean;
}

/**
 * The quick "spent" log for variable categories.
 * GET /api/money/spends?month=YYYY-MM[&category=] → MoneySpend[] (newest first)
 * POST /api/money/spends (MoneySpendInput) → MoneySpend · PATCH /api/money/spends/:id · DELETE /api/money/spends/:id
 */
export interface MoneySpend {
  id: ID;
  date: IsoDate;
  /** Negative for a refund (money back), which takes it off the category's spending. */
  amount: number;
  /** A MoneyCategory id. */
  category: string;
  memberId: ID | null;
  note: string;
  createdAt: IsoDateTime;
  /**
   * Kept private by the grown-up who logged it (present spending is, by default): only they see its
   * note, who spent it and its amount. Everyone else sees it only inside the combined "Presents" line.
   */
  private?: boolean;
  /** False for the combined line, and for anything the viewer may not change. */
  editable?: boolean;
  /**
   * Set only on the one combined line that stands for other grown-ups' private present spending in the
   * month: how many entries it adds up (its amount is their total; it has no note, person or real id).
   */
  combined?: number;
}
export interface MoneySpendInput {
  /** Pounds; negative for a refund. Never £0. */
  amount: number;
  category: string;
  /** Default: today. */
  date?: IsoDate;
  /** Default: whoever is signed in. */
  memberId?: ID | null;
  note?: string;
  /** Default: true for presents ("gifts"), false for everything else. Only the person who logged it can change it. */
  private?: boolean;
}

/* ────────────────────────────── Upcoming payments ──────────────────────────── */

export interface MoneyUpcomingPayment {
  ref: MoneyCostRef;
  date: IsoDate;
  label: string;
  amount: number;
  category: string;
  module: string;
  sourceLabel: string;
  url: string;
  estimated: boolean;
  costKind: CostKind;
  /** A one-off whose date has passed and that is still to pay (dated today). */
  overdue: boolean;
  /** Everything due from today up to and including this payment. */
  runningTotal: number;
  /** Large (£100 or more) or yearly. */
  big: boolean;
}
/** GET /api/money/upcoming[?days=60] → MoneyUpcomingPayments (days 1–120) */
export interface MoneyUpcomingPayments {
  from: IsoDate;
  to: IsoDate;
  days: number;
  total: number;
  items: MoneyUpcomingPayment[];
  /** The days most leaves the account, biggest first (up to 3). */
  biggestDays: { date: IsoDate; total: number; count: number }[];
  /** Pay days in the same window. */
  payDays: { date: IsoDate; label: string; amount: number; memberId: ID | null }[];
  /** Regular costs with no known date, which therefore cannot be shown on the timeline. */
  undated: { count: number; monthly: number };
}

/* ──────────────────────────────── Subscriptions ────────────────────────────── */

/** GET /api/money/subscriptions → MoneySubscriptionsView */
export interface MoneySubscriptionsView {
  monthlyTotal: number;
  yearlyTotal: number;
  items: MoneyCommitment[];
  /** How many have not been reviewed in a year. */
  reviewDue: number;
  /** Free trials still running (in `items`, but not in the totals): what they will cost a month once they turn into paid ones. */
  trials?: { count: number; monthlyAfter: number };
  /** First payment still to come (in `items`, but not in the totals). */
  notStarted?: { count: number; monthlyAfter: number };
}

/* ─────────────────────── Contracts and price-increase tracking ─────────────── */

/** GET /api/money/contracts → MoneyContractsView */
export interface MoneyContractsView {
  /** Regular payments and renewals, the ones needing attention first. */
  items: MoneyCommitmentDetail[];
  /** Every upcoming change, soonest first. */
  rises: (MoneyPriceChange & { label: string; url: string })[];
  /** What all the upcoming changes add to a year's costs. */
  yearlyImpact: number;
  yearlyNow: number;
  yearlyAfter: number;
}

/* ─────────────────────── Shared expenses and who owes what ─────────────────── */

export type ExpenseSplitMode = 'equal' | 'amounts' | 'shares';
/**
 * GET /api/money/expenses[?limit=] → SharedExpensesView
 * POST /api/money/expenses (SharedExpenseInput) → SharedExpense · PATCH /api/money/expenses/:id · DELETE /api/money/expenses/:id
 * POST /api/money/expenses/settle (SettleUpInput) → SharedExpense (a repayment)
 * Receipts: attachments with ownerType "money.expense".
 */
export interface SharedExpense {
  id: ID;
  date: IsoDate;
  description: string;
  amount: number;
  paidBy: ID;
  splitMode: ExpenseSplitMode;
  /** Each person's part of it, adding up exactly to `amount`. */
  shares: { memberId: ID; amount: number }[];
  /** True for a repayment recorded with "settle up" (paidBy paid the one person in `shares`). */
  repayment: boolean;
  note: string;
  createdAt: IsoDateTime;
  /** Only the people sharing it (and whoever logged it) see what it was; it still counts in everyone's balances. */
  private?: boolean;
}
export interface SharedExpenseInput {
  description: string;
  amount: number;
  paidBy: ID;
  /** Default: today. */
  date?: IsoDate;
  /** Default: "equal" between all the adults. */
  splitMode?: ExpenseSplitMode;
  /**
   * Who shares it. `equal`: member ids only. `amounts`: each person's pounds (must add up to `amount`).
   * `shares`: each person's weight (2 and 1 = two thirds and one third).
   */
  split?: { memberId: ID; value?: number }[];
  note?: string;
  /** Keep the description between the people sharing it (a present for another grown-up). Default false. */
  private?: boolean;
}
export interface SettleUpInput {
  from: ID;
  to: ID;
  amount: number;
  date?: IsoDate;
  note?: string;
}
export interface SharedExpensesView {
  expenses: SharedExpense[];
  /** One row per adult: what they paid, what their share was, and the difference (positive = they are owed). */
  balances: { memberId: ID; paid: number; share: number; balance: number }[];
  /** The fewest repayments that settle everything. Empty when all square. */
  repayments: { from: ID; to: ID; amount: number }[];
  total: number;
  /** Private expenses between other grown-ups, left out of `expenses` for this viewer (they still count in `total` and balances). */
  privateCount?: number;
}

/* ──────────────────────────────── Savings goals ────────────────────────────── */

export type SavingsGoalStatus = 'reached' | 'ahead' | 'on-track' | 'behind' | 'no-date' | 'overdue';
/**
 * GET /api/money/goals[?includeArchived=1] → SavingsGoal[] · POST (SavingsGoalInput) · GET /api/money/goals/:id → SavingsGoalDetail
 * PATCH /api/money/goals/:id · DELETE /api/money/goals/:id
 * POST /api/money/goals/:id/contributions (SavingsGoalContributionInput) → SavingsGoalDetail
 * DELETE /api/money/goals/:id/contributions/:contributionId → SavingsGoalDetail
 */
export interface SavingsGoal {
  id: ID;
  name: string;
  emoji: string;
  target: number;
  targetDate: IsoDate | null;
  /** Planned monthly contribution; counted as a `savings` cost in the budget while the goal is open. */
  monthlyContribution: number | null;
  /** When saving started (the day the goal was made unless changed). */
  startDate: IsoDate;
  archived: boolean;
  createdAt: IsoDateTime;
  saved: number;
  /** 0–100. */
  percent: number;
  remaining: number;
  /** "You need £X a month to get there"; null without a target date or once reached. */
  neededPerMonth: number | null;
  /** Where a steady pace from startDate to targetDate would be today; null without a target date. */
  expectedByNow: number | null;
  status: SavingsGoalStatus;
  /** When the target was first reached. */
  reachedAt: IsoDate | null;
}
export interface SavingsGoalInput {
  name: string;
  target: number;
  emoji?: string;
  targetDate?: IsoDate | null;
  monthlyContribution?: number | null;
  startDate?: IsoDate;
  /** Already saved when the goal is created (recorded as the first contribution). */
  startingAmount?: number;
  archived?: boolean;
}
export interface SavingsGoalContribution {
  id: ID;
  date: IsoDate;
  /** Negative = money taken out. */
  amount: number;
  memberId: ID | null;
  note: string;
}
export interface SavingsGoalContributionInput {
  amount: number;
  date?: IsoDate;
  memberId?: ID | null;
  note?: string;
}
export interface SavingsGoalDetail extends SavingsGoal {
  contributions: SavingsGoalContribution[];
}

/* ───────────────────────────── Monthly running costs ───────────────────────── */

/** GET /api/money/running-costs → RunningCosts */
export interface RunningCosts {
  monthlyTotal: number;
  yearlyTotal: number;
  essentialMonthly: number;
  niceToHaveMonthly: number;
  /** The monthly total by how firm it is (they add up to it). */
  committedMonthly: number;
  estimatedMonthly: number;
  plannedMonthly: number;
  allowanceMonthly: number;
  byCategory: { category: string; name: string; emoji: string; monthly: number; count: number }[];
  bySource: { module: string; label: string; monthly: number; count: number }[];
  /** Every regular cost that is counted, biggest first. */
  items: MoneyCommitment[];
  /** One-off costs still to come, soonest first, overdue ones (still to pay) first of all — not part of the monthly figure. */
  oneOffs: MoneyCommitment[];
  /** One-off costs with no date yet ("No date yet"). */
  undated: MoneyCommitment[];
  /** Free trials still running: not part of any figure above until the day they start being paid for. */
  trials?: MoneyCommitment[];
  /** Regular costs whose first payment is still to come: not part of any figure above until then. */
  notStarted?: MoneyCommitment[];
  /** Costs left out: marked "do not count", covered by a regular payment, the same bill as another, or part of another. */
  notCounted: {
    ref: MoneyCostRef;
    label: string;
    reason: MoneyLeftOut;
    monthly: number;
    /** A one-off's whole amount (monthly is 0 for those). */
    amount: number;
    frequency: CostFrequency;
    url: string;
    /** For `duplicate`, `part` and `linked`: the cost that is counted instead. */
    countedAs: MoneyCostPointer | null;
  }[];
}

/* ──────────────────────────────── Annual forecast ──────────────────────────── */

export interface MoneyForecastMonth {
  /** "YYYY-MM" */
  month: string;
  income: number;
  /** Regular and one-off costs landing in this month (committed + estimated + planned + allowance). */
  costs: number;
  /** …of which bills and contracts (firm). */
  committed: number;
  /** …of which Homewick's estimates. */
  estimated: number;
  /** …of which planned (could still change). */
  planned: number;
  /** …of which spending limits set elsewhere (the weekly food budget). */
  allowance: number;
  /** Spending actually logged in the month so far; null for months not started yet. */
  actual: number | null;
  /** Everyday spending planned in the budget (category limits not already taken by costs). */
  everyday: number;
  /** income − costs − everyday. */
  net: number;
  /** Clearly dearer than a typical month. */
  expensive: boolean;
  byCategory: { category: string; amount: number }[];
  /** What makes this month different: yearly and quarterly payments, one-offs, price changes starting. */
  notable: { ref: MoneyCostRef; label: string; amount: number; date: IsoDate | null; reason: 'yearly' | 'quarterly' | 'one-off' | 'price-change' | 'ends' | 'overdue'; costKind: CostKind }[];
}
/** GET /api/money/forecast[?months=12] → MoneyForecast (starts with the current calendar month) */
export interface MoneyForecast {
  months: MoneyForecastMonth[];
  totalIncome: number;
  totalCosts: number;
  totalEveryday: number;
  totalNet: number;
  averageMonthlyCosts: number;
  byCategory: { category: string; name: string; emoji: string; total: number }[];
  /** Extra cost over the period from known price changes. */
  risesImpact: number;
}

/* ─────────────────────────────── Summary / alerts ──────────────────────────── */

export interface MoneyAlert {
  id: string;
  kind: 'price-rise' | 'contract-ending' | 'notice-deadline' | 'over-budget' | 'nearly-over-budget' | 'goal-behind' | 'trial-ending' | 'review-due' | 'overspent' | 'lookalike';
  severity: 'info' | 'warning';
  title: string;
  detail: string;
  /** In-app path. */
  url: string;
  date: IsoDate | null;
  /**
   * For `lookalike` ("These look like the same cost"): the one tap that stops counting one of them —
   * PUT /api/money/commitments/prefs?ref=<ref> with { sameAs } — and the other way out, { separate: true }.
   */
  sameCost?: {
    ref: MoneyCostRef;
    sameAs: MoneyCostRef;
    label: string;
    otherLabel: string;
    otherSource: string;
    /** Why they look alike, in plain words: "same supplier, £35.00 vs £35.50 a month, both on the 3rd". */
    reason?: string;
  };
}
/** GET /api/money/summary → MoneySummary (for the overview, the Today card for adults, and Ember) */
export interface MoneySummary {
  /** "YYYY-MM" */
  month: string;
  /** Money in this month. */
  income: number;
  /** Everything counted this month: committed + planned + whichever is larger of (allowance + estimated) and spent. */
  used: number;
  /** Bills and contracts this month (and savings contributions). */
  committed: number;
  /** Homewick's estimates this month. */
  estimated: number;
  /** Planned costs due this month. */
  planned: number;
  /** Spending limits set elsewhere (the weekly food budget) this month. */
  allowance: number;
  /** Logged spending this month — what was actually spent. */
  spent: number;
  /** income − everything used. */
  left: number;
  /** Money set aside in savings goals so far. */
  saved: number;
  next7: { total: number; count: number };
  next30: { total: number; count: number };
  /** The next few payments (up to 5). */
  nextPayments: MoneyUpcomingPayment[];
  alerts: MoneyAlert[];
  /** False until there is any income, payment, spending or goal — the overview then shows how to start. */
  setUp: boolean;
}

/** Built-in category ids, for clients that want to tell them apart. */
export type BuiltinMoneyCategory = CostCategory;

/* ───────────────────────── Counting a bill once: the audit trail ─────────────────────────── */

/**
 * Every "these are the same bill" / "these are different bills" decision, so it can be undone.
 * Homewick never merges on its own when it is not sure: it suggests (MoneyAlert kind "lookalike") and the
 * family decides. Merging only ever points one record at the other (the canonical one is kept where it
 * lives); nothing is copied or deleted, so undoing it puts things back exactly.
 * GET /api/money/merges → MoneyMergeEntry[] (newest first) · POST /api/money/merges/:id/undo → MoneyMergeEntry
 */
export interface MoneyMergeEntry {
  id: ID;
  at: IsoDateTime;
  /** Who decided; null when they have since left the household. */
  memberId: ID | null;
  /** `merged`: counted once (ref now points at otherRef). `separated`: kept apart. `unmerged`: counted separately again. */
  action: 'merged' | 'separated' | 'unmerged';
  ref: MoneyCostRef;
  label: string;
  otherRef: MoneyCostRef | null;
  otherLabel: string | null;
  /** Set once it has been undone. */
  undoneAt: IsoDateTime | null;
  undoneBy: ID | null;
  /** False once undone, or when a later decision about the same cost has replaced it. */
  canUndo: boolean;
}

/**
 * Bills on the calendar (adults only, off by default): every dated payment Money counts, routine monthly
 * ones included — the main agenda only carries the rarer ones.
 * GET /api/money/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD → MoneyCalendarItem[] (by date)
 */
export interface MoneyCalendarItem {
  date: IsoDate;
  ref: MoneyCostRef;
  label: string;
  amount: number;
  costKind: CostKind;
  estimated: boolean;
  /** A weekly or monthly payment (not on the main agenda). */
  routine: boolean;
  url: string;
}
