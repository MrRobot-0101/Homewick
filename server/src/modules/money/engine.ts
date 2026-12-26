/**
 * The heart of the money module: one list of every regular or expected cost in the household
 * ("commitments"), wherever it lives —
 *
 *   - the family's own regular payments (direct debits, standing orders, subscriptions),
 *   - savings goals with a monthly contribution,
 *   - renewals with a price and the energy tariff estimate (through the renewals module's hooks),
 *   - whatever the other modules report into the household registry.
 *
 * Every cost counts once. A cost is left out of the totals when
 *   - a regular payment is "linked" to it (the payment stands in for it),
 *   - it is the same real-world bill as a cost in another area (same `subject`, about the same
 *     amount): one is counted and the other says "Counted once — also in …",
 *   - it is part of another cost that already includes it (`partOf`: car charging inside the
 *     electricity estimate), or
 *   - the family marked it "do not count".
 * Costs that only look alike are not merged; they are flagged so the summary can ask.
 * Known price changes are applied on their date.
 */
import type { CostFrequency, CostKind, MoneyCommitment, MoneyCommitmentDetail, MoneyCommitmentKind, IsoDate, Member, RegularPaymentKind, MoneyPriceChange } from '@homewick/shared';
import { nowIso } from '../../core/util.js';
import { ENERGY_COST_ID, renewalsHooks, type RenewalCost } from '../renewals/costs.js';
import { addDays, addMonths, dayOfMonth, daysBetween, FREQUENCY_WORDS, instalment, monthEnd, monthNumber, monthOf, nextOccurrence, toPence, toPounds, PER_YEAR, FREQUENCIES, waitingStart, type Schedule } from './maths.js';
import {
  BUILTIN_IDS,
  ESSENTIAL_CATEGORIES,
  goalRef,
  jsonStrings,
  paymentIdOf,
  paymentRef,
  refOf,
  renewalIdOf,
  renewalRef,
  type CategoryRow,
  type GoalRow,
  type IncomeRow,
  type MoneyState,
  type PaymentRow,
  type PrefsRow,
  type PriceChangeRow,
} from './store.js';

const SOURCE_LABELS: Record<string, string> = {
  money: 'Money',
  renewals: 'Renewals',
  house: 'Our home',
  vehicles: 'Vehicles',
  pets: 'Pets',
  trips: 'Trips',
  occasions: 'Occasions',
  meals: 'Meals',
  smarthome: 'Smart home',
};
export const sourceLabel = (module: string): string => SOURCE_LABELS[module] ?? module.charAt(0).toUpperCase() + module.slice(1);

/** When the same bill is recorded in two areas, the one from the area earlier in this list is the one counted. */
const MODULE_ORDER = ['renewals', 'house', 'vehicles', 'pets', 'trips', 'occasions', 'meals', 'smarthome'];
const moduleRank = (module: string): number => {
  const i = MODULE_ORDER.indexOf(module);
  return i === -1 ? MODULE_ORDER.length : i;
};
/** A bill or contract is a better record of a cost than a plan, a spending limit or an estimate of it. */
const KIND_RANK: Record<CostKind, number> = { committed: 0, planned: 1, allowance: 2, estimated: 3 };
const COST_KINDS = new Set<string>(Object.keys(KIND_RANK));

/** Two records of one bill: within this much of each other (of the larger) when both name the same bill… */
export const SAME_BILL_TOLERANCE = 0.1;
/** …and this close for costs that merely share a category, which are only ever flagged, never merged. */
export const LOOKALIKE_TOLERANCE = 0.05;
const within = (a: number, b: number, tolerance: number): boolean => a > 0 && b > 0 && Math.abs(a - b) <= tolerance * Math.max(a, b);

/** A subscription is due a "still worth it?" look once it has gone this long without one. */
export const REVIEW_AFTER_DAYS = 365;

export const isFrequency = (v: string): v is CostFrequency => (FREQUENCIES as readonly string[]).includes(v);

/** A known price change still to come, in the commitment's own per-payment pence. */
export interface Rise {
  row: PriceChangeRow;
  /** Price before / after, per payment. */
  oldPence: number;
  newPence: number;
}

/** A commitment as the module works with it (pence, with its schedule). */
export interface Cmt {
  ref: string;
  kind: MoneyCommitmentKind;
  module: string;
  sourceId: string | null;
  label: string;
  category: string;
  /** Per payment, as it stands today. */
  pence: number;
  frequency: CostFrequency;
  schedule: Schedule;
  nextDue: IsoDate | null;
  endsOn: IsoDate | null;
  url: string;
  /** Normalised to a month and a year, in pence (0 for a one-off). A yearly price paid in instalments adds up to the yearly price. */
  monthly: number;
  yearly: number;
  /** How firm it is: a bill or contract, Homewick's estimate, something intended, or a spending limit the family set. */
  costKind: CostKind;
  estimated: boolean;
  /** The real-world bill it is ("car-insurance", "broadband"…), when its area says so. */
  subject: string | null;
  essential: boolean;
  ignored: boolean;
  /** The ref of the regular payment that stands in for this cost (so it is not counted itself). */
  coveredBy: string | null;
  /** The ref of the cost that already includes this one (so it is a breakdown line, not counted itself). */
  partOf: string | null;
  /** The ref of the cost counted instead of this one, because both are the same bill. */
  duplicateOf: string | null;
  /** The family said this is a different bill from the one it resembles. */
  separate: boolean;
  /** The ref of a counted cost this one looks like but was not merged with — for the family to decide. */
  lookalike: string | null;
  /** A one-off from another area whose date has passed and which is still to pay: counted as due now. */
  overdue: boolean;
  /** For a payment that has not begun: the date of its first payment. */
  startsOn: IsoDate | null;
  /** For a savings goal: what is still to save, which its contributions never add up to more than. */
  capPence: number | null;
  /**
   * Only these grown-ups may see it on its own line (a present someone is keeping private); everyone
   * else sees it only inside a combined "Presents" figure. Null for an ordinary cost.
   */
  privateTo: PrivateTo | null;
  memberIds: string[];
  subscription: boolean;
  paymentKind: RegularPaymentKind | null;
  account: string | null;
  contractEnd: IsoDate | null;
  noticeDays: number | null;
  cancelUrl: string | null;
  trialEnds: IsoDate | null;
  lastReviewed: IsoDate | null;
  /** The date the "not looked at for a year" clock runs from; null when unknown. */
  reviewFrom: IsoDate | null;
  /** For a regular payment: the ref it stands in for. */
  linkedRef: string | null;
  rises: Rise[];
  /** The stored price (payment amount, or the renewal's price) in pence, and what one payment is of it. */
  pricePence: number;
  factor: number;
  renewal: RenewalCost['renewal'];
}

/** Who may see a private cost on its own line (from `CostItem.privateTo`). */
export interface PrivateTo {
  memberIds: string[];
  hiddenFrom: string[];
}
/** May this grown-up see a cost on its own line? Ordinary costs: always. */
export function visibleTo(privateTo: PrivateTo | null | undefined, viewer: string | null | undefined): boolean {
  if (!privateTo) return true;
  if (!viewer) return false;
  if (privateTo.hiddenFrom.includes(viewer)) return false;
  return privateTo.memberIds.length === 0 || privateTo.memberIds.includes(viewer);
}
/**
 * Only Occasions keeps costs private (present budgets). A pointer to one is given only to someone who has it in their
 * own list: one that is not there may be kept from them, even after it has stopped being reported.
 */
export const canBePrivate = (ref: string): boolean => ref.startsWith('occasions:');
/** Its last payment date has passed. */
export const hasEnded = (c: { endsOn: IsoDate | null }, on: IsoDate): boolean => c.endsOn !== null && c.endsOn < on;
/** The words a cost kept private from the viewer is shown under (always inside a combined figure). */
export const PRIVATE_LABEL = 'Presents';
export const PRIVATE_REF = 'private:presents';
/** The neutral line the person a surprise is FOR sees money already committed to it under (never "Presents"). */
export const SURPRISE_LABEL = 'Private spending';
export const SURPRISE_REF = 'private:spending';
export const SURPRISE_CATEGORY = 'other';

/**
 * How a cost reaches one viewer (the same rule as core's `costsFor`):
 *  - `shown`: on its own line;
 *  - `presents`: kept private from them (another grown-up's present), pooled into one "Presents" figure;
 *  - `surprise`: the viewer is who it is a surprise for (`hiddenFrom`) and the money is committed or spent:
 *    pooled under a neutral "Private spending" line in "Everything else", so their totals still add up;
 *  - `out`: the viewer is who it is for and it is only a plan or an allowance: left out altogether.
 */
export type PrivateReach = 'shown' | 'presents' | 'surprise' | 'out';
export function reachOf(privateTo: PrivateTo | null | undefined, kind: CostKind | undefined, viewer: string | null | undefined): PrivateReach {
  if (visibleTo(privateTo, viewer)) return 'shown';
  if (!viewer || !privateTo!.hiddenFrom.includes(viewer)) return 'presents';
  return kind === 'planned' || kind === 'allowance' ? 'out' : 'surprise';
}

/** A free trial still running on `on`: nothing is paid yet, so it is not current spending. */
export const inTrial = (c: Pick<Cmt, 'trialEnds'>, on: IsoDate): boolean => c.trialEnds !== null && on < c.trialEnds;

const ORDINALS = ['th', 'st', 'nd', 'rd'];
const ordinal = (n: number): string => {
  const v = n % 100;
  return `${n}${ORDINALS[(v - 20) % 10] ?? ORDINALS[v] ?? ORDINALS[0]}`;
};
const pounds2 = (pence: number): string => `£${(pence / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/**
 * Words in a name that say who it is with ("Octopus Energy direct debit" → octopus; "BT broadband" → bt).
 * Words that say what kind of bill it is (insurance, mobile, service, contract…) are left out: two bills
 * that are both "insurance" are not from the same supplier. Short names in capitals (BT, EE, O2) count.
 */
const NOISE = new Set([
  ...['the', 'and', 'for', 'direct', 'debit', 'dd', 'standing', 'order', 'payment', 'monthly', 'yearly', 'annual', 'bill', 'plan', 'my', 'our', 'ltd', 'limited', 'plc', 'uk', 'co'],
  ...['insurance', 'assurance', 'insurer', 'cover', 'policy', 'premium', 'buildings', 'contents', 'life', 'home', 'house', 'car', 'cars', 'vehicle', 'pet', 'pets', 'travel', 'breakdown'],
  ...['mobile', 'phone', 'sim', 'broadband', 'internet', 'fibre', 'energy', 'electricity', 'electric', 'gas', 'dual', 'fuel', 'water', 'tv', 'licence', 'license'],
  ...['service', 'services', 'servicing', 'boiler', 'contract', 'subscription', 'membership', 'renewal', 'account', 'fee', 'fees', 'charge', 'tax', 'mot', 'loan', 'card', 'rent'],
]);
export function nameWords(...texts: (string | null | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const t of texts) {
    for (const word of (t ?? '').split(/[^A-Za-z0-9]+/)) {
      const w = word.toLowerCase();
      if ((w.length >= 3 || /^[A-Z][A-Z0-9]$/.test(word)) && !NOISE.has(w)) out.add(w);
    }
  }
  return out;
}
const sharesWord = (a: Set<string>, b: Set<string>): boolean => [...a].some((w) => b.has(w));
/** What a bill is for, from its name: "Home insurance" → home; "Life insurance" → life. */
const KIND_WORDS: Record<string, string> = { home: 'home', house: 'home', buildings: 'home', contents: 'home', life: 'life', car: 'car', motor: 'car', vehicle: 'car', pet: 'pet', dog: 'pet', cat: 'pet', travel: 'travel', breakdown: 'breakdown', mobile: 'mobile', phone: 'mobile', broadband: 'broadband', internet: 'broadband', energy: 'energy', gas: 'energy', electricity: 'energy', water: 'water', tv: 'tv', boiler: 'boiler' };
const kindsOf = (text: string): Set<string> => new Set(text.toLowerCase().split(/[^a-z]+/).flatMap((w) => (KIND_WORDS[w] ? [KIND_WORDS[w]] : [])));
/** Two names that say they are for different things ("Home insurance", "Life insurance") are not one bill. */
const differentKinds = (a: string, b: string): boolean => {
  const [x, y] = [kindsOf(a), kindsOf(b)];
  return x.size > 0 && y.size > 0 && ![...x].some((k) => y.has(k));
};

/**
 * Why two costs look like one bill, in plain words: "same supplier, £35.00 vs £35.50 a month, both on the 3rd".
 * Amounts are compared as a month of each (or the whole of a one-off).
 */
export function sameCostReason(a: Cmt, b: Cmt): string {
  const parts: string[] = [];
  if (sharesWord(nameWords(a.label, a.renewal?.provider), nameWords(b.label, b.renewal?.provider))) parts.push('same supplier');
  else if (a.subject && a.subject === b.subject) parts.push(`both ${a.subject.replace(/-/g, ' ')}`);
  else if (a.category === b.category) parts.push('same kind of cost');
  const oneOff = a.frequency === 'one-off' || b.frequency === 'one-off';
  const [x, y] = oneOff ? [a.pence, b.pence] : [a.monthly, b.monthly];
  parts.push(x === y ? `both ${pounds2(x)}${oneOff ? '' : ' a month'}` : `${pounds2(x)} vs ${pounds2(y)}${oneOff ? '' : ' a month'}`);
  const day = (c: Cmt) => (c.nextDue && (c.frequency === 'monthly' || c.frequency === 'quarterly' || c.frequency === 'yearly') ? dayOfMonth(c.nextDue) : null);
  const [da, db] = [day(a), day(b)];
  if (da !== null && da === db) parts.push(`both on the ${ordinal(da)}`);
  else if (a.nextDue && a.nextDue === b.nextDue) parts.push('both due the same day');
  return parts.join(', ');
}

export type LeftOut = 'linked' | 'duplicate' | 'part' | 'ignored';
/** Why a cost is left out of every total; null when it counts. */
export const leftOutOf = (c: Pick<Cmt, 'coveredBy' | 'duplicateOf' | 'partOf' | 'ignored'>): LeftOut | null =>
  c.coveredBy ? 'linked' : c.duplicateOf ? 'duplicate' : c.partOf ? 'part' : c.ignored ? 'ignored' : null;
export const isCounted = (c: Pick<Cmt, 'coveredBy' | 'duplicateOf' | 'partOf' | 'ignored'>): boolean => leftOutOf(c) === null;

/** What a commitment comes to over a year at a given price (its own per-payment pence, or its stored price). Exact for instalments. */
export function yearlyAt(c: Pick<Cmt, 'frequency' | 'factor'>, pence: number, pricePence: number): number {
  const perYear = PER_YEAR[c.frequency];
  return c.factor !== 1 ? Math.round(pricePence * c.factor * perYear) : pence * perYear;
}

export const noticeByOf = (c: Pick<Cmt, 'contractEnd' | 'noticeDays'>): IsoDate | null => (c.contractEnd && c.noticeDays !== null ? addDays(c.contractEnd, -c.noticeDays) : null);

export interface Engine {
  state: MoneyState;
  today(): IsoDate;
  knownMembers(): Map<string, Member>;
  adultIds(): string[];
  categories(includeArchived?: boolean): CategoryRow[];
  /** A usable category id: the one given when it exists, else "other". */
  categoryOr(id: string): string;
  incomes(includeArchived?: boolean): IncomeRow[];
  payments(includeArchived?: boolean): PaymentRow[];
  goals(includeArchived?: boolean): GoalRow[];
  goalSaved(): Map<string, number>;
  /** Apply price changes whose day has come. Cheap when there are none. */
  settle(): void;
  /** Every commitment, including hidden and ignored ones. */
  all(): Cmt[];
  /** Only the costs Money itself owns (regular payments and savings goals) — never asks the registry. */
  own(): Cmt[];
  /** False while a free trial is still running on `date`. */
  payable(c: Cmt, date: IsoDate): boolean;
  /** The ones that count towards totals. */
  counted(): Cmt[];
  /** What one payment of a commitment is on a given date, with known changes applied (or not, to measure them). */
  amountAt(c: Cmt, date: IsoDate, withRises?: boolean): number;
  /** Per-payment pence once every known change has happened. */
  finalPence(c: Cmt): number;
  /** Yearly pence on a date / once every known change has happened. */
  yearlyOn(c: Cmt, date: IsoDate): number;
  finalYearly(c: Cmt): number;
  /** Pass the full list when you already have it (saves reading everything again for linked costs). */
  view(c: Cmt, list?: Cmt[]): MoneyCommitment;
  detail(c: Cmt, list?: Cmt[]): MoneyCommitmentDetail;
  find(ref: string): Cmt | undefined;
  changesFor(ref: string): PriceChangeRow[];
  priceChangeView(c: Cmt, row: PriceChangeRow, oldPricePence: number | null): MoneyPriceChange;
  /** Set the stored price of a payment or renewal (pence, in its own price unit). */
  setPrice(c: Cmt, pricePence: number): void;
  /** Tell every client that money (and what is coming up) changed. */
  changed(alsoRenewals?: boolean): void;
  /** Hear about every change to what Money is built from (its own data, renewals, the energy tariff). */
  onChanged(listener: () => void): void;
  /** True while Money itself is reading the household registry. */
  readingRegistry(): boolean;
}

export function createEngine(state: MoneyState): Engine {
  const { app, db } = state;
  const q = {
    categories: db.prepare('SELECT * FROM money_categories ORDER BY archived, sort, created_at, rowid'),
    incomes: db.prepare('SELECT * FROM money_incomes ORDER BY archived, created_at, rowid'),
    payments: db.prepare('SELECT * FROM money_payments ORDER BY archived, name COLLATE NOCASE, rowid'),
    goals: db.prepare('SELECT * FROM money_goals ORDER BY archived, created_at, rowid'),
    goalSaved: db.prepare('SELECT goal_id, SUM(amount_pence) AS total FROM money_goal_contributions GROUP BY goal_id'),
    prefs: db.prepare('SELECT * FROM money_cost_prefs'),
    pending: db.prepare('SELECT * FROM money_price_changes WHERE applied = 0 ORDER BY effective_date, created_at, rowid'),
    due: db.prepare('SELECT * FROM money_price_changes WHERE applied = 0 AND effective_date <= ? ORDER BY effective_date, created_at, rowid'),
    changesFor: db.prepare('SELECT * FROM money_price_changes WHERE ref = ? ORDER BY effective_date DESC, created_at DESC, rowid DESC'),
    markApplied: db.prepare('UPDATE money_price_changes SET applied = 1, old_pence = ? WHERE id = ?'),
    setPaymentAmount: db.prepare('UPDATE money_payments SET amount_pence = ?, updated_at = ? WHERE id = ?'),
    paymentAmount: db.prepare('SELECT amount_pence FROM money_payments WHERE id = ?'),
  };
  // The renewals table belongs to the renewals module, which this module's owner also looks after.
  const renewalPrice = () => db.prepare('SELECT price FROM renewals WHERE id = ?');
  const setRenewalPrice = () => db.prepare('UPDATE renewals SET price = ? WHERE id = ?');

  const today = () => state.today();
  const knownMembers = () => new Map(app.listMembers().map((m) => [m.id, m]));
  const adultIds = () =>
    app
      .listMembers()
      .filter((m) => m.role === 'admin' || m.role === 'adult')
      .map((m) => m.id);

  const categories = (includeArchived = false) => (q.categories.all() as CategoryRow[]).filter((c) => includeArchived || c.archived === 0);
  const categoryOr = (id: string) => (BUILTIN_IDS.has(id) || (q.categories.all() as CategoryRow[]).some((c) => c.id === id) ? id : 'other');
  const incomes = (includeArchived = false) => (q.incomes.all() as IncomeRow[]).filter((r) => includeArchived || r.archived === 0);
  const payments = (includeArchived = false) => (q.payments.all() as PaymentRow[]).filter((r) => includeArchived || r.archived === 0);
  const goals = (includeArchived = false) => (q.goals.all() as GoalRow[]).filter((r) => includeArchived || r.archived === 0);
  const goalSaved = () => new Map((q.goalSaved.all() as { goal_id: string; total: number }[]).map((r) => [r.goal_id, r.total]));

  const changeListeners: (() => void)[] = [];
  function tellListeners(): void {
    for (const listener of changeListeners) {
      try {
        listener();
      } catch (err) {
        app.log.error({ err }, 'money: a change listener failed');
      }
    }
  }
  function changed(alsoRenewals = false): void {
    app.bus.publish('money');
    app.bus.publish('agenda');
    if (alsoRenewals) app.bus.publish('renewals');
    tellListeners();
  }

  /** Store a new price on the thing a ref points at. Returns the price it replaced (pence), or null if the thing has gone. */
  function storePrice(ref: string, pence: number): number | null {
    const paymentId = paymentIdOf(ref);
    if (paymentId) {
      const row = q.paymentAmount.get(paymentId) as { amount_pence: number } | undefined;
      if (!row) return null;
      q.setPaymentAmount.run(pence, nowIso(), paymentId);
      return row.amount_pence;
    }
    const renewalId = renewalIdOf(ref);
    if (renewalId) {
      try {
        const row = renewalPrice().get(renewalId) as { price: number | null } | undefined;
        if (!row) return null;
        setRenewalPrice().run(toPounds(pence), renewalId);
        return row.price === null ? null : toPence(row.price);
      } catch {
        return null; // the renewals module is not installed
      }
    }
    return null;
  }

  function settle(): void {
    const due = q.due.all(today()) as PriceChangeRow[];
    if (due.length === 0) return;
    let renewalsTouched = false;
    db.transaction(() => {
      for (const row of due) {
        const old = storePrice(row.ref, row.new_pence);
        q.markApplied.run(old ?? row.old_pence, row.id);
        if (renewalIdOf(row.ref)) renewalsTouched = true;
      }
    })();
    changed(renewalsTouched);
  }

  interface Reading {
    on: IsoDate;
    knownIds: (ids: string[]) => string[];
    cat: (id: string) => string;
    risesFor: (ref: string, pricePence: number, factor: number) => Rise[];
  }
  function reading(): Reading {
    settle();
    const on = today();
    const members = knownMembers();
    const knownIds = (ids: string[]) => ids.filter((id) => members.has(id));
    const categoryIds = new Set((q.categories.all() as CategoryRow[]).map((c) => c.id));
    const cat = (id: string) => (categoryIds.has(id) ? id : 'other');
    const pending = new Map<string, PriceChangeRow[]>();
    for (const row of q.pending.all() as PriceChangeRow[]) {
      const list = pending.get(row.ref);
      if (list) list.push(row);
      else pending.set(row.ref, [row]);
    }
    const risesFor = (ref: string, pricePence: number, factor: number): Rise[] => {
      let previous = pricePence;
      return (pending.get(ref) ?? []).map((row) => {
        const rise: Rise = { row, oldPence: Math.round(previous * factor), newPence: Math.round(row.new_pence * factor) };
        previous = row.new_pence;
        return rise;
      });
    };

    return { on, knownIds, cat, risesFor };
  }

  const NOT_LEFT_OUT = { partOf: null, duplicateOf: null, separate: false, lookalike: null, overdue: false, startsOn: null, capPence: null, privateTo: null };

  /** The costs Money itself owns: regular payments and savings goals. */
  function ownWith({ on, knownIds, cat, risesFor }: Reading): Cmt[] {
    const out: Cmt[] = [];
    for (const p of payments()) {
      const frequency = isFrequency(p.frequency) ? p.frequency : 'monthly';
      const schedule: Schedule = { frequency, anchor: p.anchor_date, anchorDay: p.payment_day, endsOn: p.ends_on, start: p.starts_on };
      const ref = paymentRef(p.id);
      const linkedRef = p.linked_module && p.linked_id ? refOf(p.linked_module, p.linked_id) : null;
      const category = cat(p.category);
      out.push({
        ref,
        kind: 'payment',
        module: 'money',
        sourceId: p.id,
        label: p.name,
        category,
        pence: p.amount_pence,
        frequency,
        schedule,
        nextDue: nextOccurrence(schedule, on),
        endsOn: p.ends_on,
        url: `/money/costs/${encodeURIComponent(ref)}`,
        monthly: Math.round((p.amount_pence * PER_YEAR[frequency]) / 12),
        yearly: p.amount_pence * PER_YEAR[frequency],
        costKind: 'committed',
        estimated: false,
        subject: null,
        essential: p.essential === 1,
        ignored: false,
        coveredBy: null,
        ...NOT_LEFT_OUT,
        startsOn: waitingStart(frequency, p.starts_on, p.start_noted ?? p.updated_at, on),
        memberIds: knownIds(jsonStrings(p.member_ids)),
        subscription: p.kind === 'subscription' || category === 'subscriptions',
        paymentKind: p.kind as RegularPaymentKind,
        account: p.account || null,
        contractEnd: p.contract_end,
        noticeDays: p.notice_days,
        cancelUrl: p.cancel_url,
        trialEnds: p.trial_ends,
        lastReviewed: p.last_reviewed,
        reviewFrom: p.last_reviewed ?? p.created_at.slice(0, 10),
        linkedRef,
        rises: risesFor(ref, p.amount_pence, 1),
        pricePence: p.amount_pence,
        factor: 1,
        renewal: null,
      });
    }

    /* Savings goals with a monthly contribution, until they are reached. */
    const saved = goalSaved();
    for (const g of goals()) {
      if (!g.monthly_pence || g.monthly_pence <= 0) continue;
      const remaining = g.target_pence - (saved.get(g.id) ?? 0);
      if (remaining <= 0) continue;
      const ref = goalRef(g.id);
      out.push({
        ref,
        kind: 'goal',
        module: 'money',
        sourceId: g.id,
        label: `Saving for ${g.name}`,
        category: 'savings',
        pence: g.monthly_pence,
        frequency: 'monthly',
        schedule: { frequency: 'monthly', anchor: null, endsOn: g.target_date },
        nextDue: null,
        endsOn: g.target_date,
        url: `/money/goals/${g.id}`,
        // Contributions stop once the target is reached, so they never come to more than what is left to save.
        monthly: Math.min(g.monthly_pence, remaining),
        yearly: Math.min(g.monthly_pence * 12, remaining),
        costKind: 'committed',
        estimated: false,
        subject: null,
        essential: false,
        ignored: false,
        coveredBy: null,
        ...NOT_LEFT_OUT,
        capPence: remaining,
        memberIds: [],
        subscription: false,
        paymentKind: null,
        account: null,
        contractEnd: null,
        noticeDays: null,
        cancelUrl: null,
        trialEnds: null,
        lastReviewed: null,
        reviewFrom: null,
        linkedRef: null,
        rises: [],
        pricePence: g.monthly_pence,
        factor: 1,
        renewal: null,
      });
    }

    return out;
  }
  const own = () => ownWith(reading());

  const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);
  /** A cost's "only these grown-ups" (null when it is an ordinary cost, or names nobody). */
  function privateOf(v: { memberIds?: unknown; hiddenFrom?: unknown } | null | undefined): PrivateTo | null {
    if (!v || typeof v !== 'object') return null;
    const p = { memberIds: ids(v.memberIds), hiddenFrom: ids(v.hiddenFrom) };
    return p.memberIds.length || p.hiddenFrom.length ? p : null;
  }

  /** Above 0 while Money is reading the registry (Money's own report is not wanted then). */
  let registryDepth = 0;

  function all(): Cmt[] {
    const r = reading();
    const { on, knownIds, cat, risesFor } = r;
    const out = ownWith(r);
    const prefs = new Map((q.prefs.all() as PrefsRow[]).map((p) => [p.ref, p]));
    // "These are different bills" also holds for Money's own payments (the same payment typed in twice is only ever asked about).
    for (const c of out) if (prefs.get(c.ref)?.separate === 1) c.separate = true;
    // A payment stands in for the cost it is linked to — until the payment itself has ended.
    const coveredBy = new Map<string, string>();
    for (const c of out) if (c.linkedRef && !(c.endsOn && c.endsOn < on) && !coveredBy.has(c.linkedRef)) coveredBy.set(c.linkedRef, c.ref);

    /* Renewals (with the renewal behind each) and everything the other modules report. */
    const fromModules: RenewalCost[] = [];
    try {
      // Renewals are read directly (for the renewal behind each cost), so respect the area being switched off.
      if (app.moduleEnabled('renewals')) fromModules.push(...renewalsHooks(app).allCosts());
    } catch (err) {
      app.log.error({ err }, 'money: could not read renewal costs');
    }
    registryDepth++;
    try {
      for (const item of app.registry.allCosts()) {
        if (item.module === 'money' || item.module === 'renewals') continue;
        fromModules.push({ item, renewal: null, factor: 1 });
      }
    } finally {
      registryDepth--;
    }
    for (const { item, renewal, factor } of fromModules) {
      const pence = toPence(item.amount);
      if (!(pence > 0) || !isFrequency(item.frequency)) continue;
      const ref = refOf(item.module, item.id);
      const pref = prefs.get(ref);
      const category = cat(item.category);
      // A one-off another area still reports after its date has not been paid: it is due now.
      const overdue = item.frequency === 'one-off' && item.nextDue !== null && item.nextDue < on;
      const schedule: Schedule = {
        frequency: item.frequency,
        anchor: overdue ? on : item.nextDue,
        endsOn: overdue ? null : item.endsOn,
        // A yearly bill next due more than a year away has nothing due before then: a new car's first MOT
        // (three years after it was registered) is not charged a year early by counting back from it.
        ...(item.frequency === 'yearly' && item.nextDue && item.nextDue > addMonths(on, 12) ? { start: item.nextDue } : {}),
      };
      const costKind: CostKind = item.kind && COST_KINDS.has(item.kind) ? item.kind : item.estimated ? 'estimated' : 'committed';
      const isRenewal = item.module === 'renewals' && renewal !== null;
      const pricePence = isRenewal && renewal.price !== null ? toPence(renewal.price) : pence;
      // A renewal's date is the end of its term — except a monthly rolling one, which has no term to speak of.
      const contractEnd = isRenewal && renewal.repeatMonths !== 1 ? renewal.renewalDate : null;
      const subscription = category === 'subscriptions';
      const shape = { frequency: item.frequency, factor: isRenewal ? factor : 1 };
      const yearly = yearlyAt(shape, pence, pricePence);
      out.push({
        ref,
        kind: isRenewal ? 'renewal' : item.module === 'renewals' && item.id === ENERGY_COST_ID ? 'energy' : 'module',
        module: item.module,
        sourceId: isRenewal ? renewal.id : null,
        label: item.label,
        category,
        pence,
        frequency: item.frequency,
        schedule,
        nextDue: overdue ? item.nextDue : nextOccurrence(schedule, on),
        endsOn: item.endsOn,
        url: item.url,
        monthly: Math.round(yearly / 12),
        yearly,
        costKind,
        estimated: item.estimated || costKind === 'estimated',
        subject: item.subject ?? null,
        essential: pref && pref.essential !== null ? pref.essential === 1 : ESSENTIAL_CATEGORIES.has(category),
        ignored: pref?.ignored === 1,
        coveredBy: coveredBy.get(ref) ?? null,
        ...NOT_LEFT_OUT,
        partOf: item.partOf ?? null,
        separate: pref?.separate === 1,
        overdue,
        memberIds: knownIds(pref ? jsonStrings(pref.member_ids) : []),
        subscription,
        paymentKind: null,
        account: null,
        contractEnd,
        noticeDays: isRenewal ? (pref?.notice_days ?? null) : null,
        cancelUrl: pref?.cancel_url ?? null,
        trialEnds: null,
        lastReviewed: pref?.last_reviewed ?? null,
        reviewFrom: pref?.last_reviewed ?? (isRenewal ? renewal.createdAt.slice(0, 10) : null),
        linkedRef: null,
        rises: isRenewal ? risesFor(ref, pricePence, factor) : [],
        pricePence,
        factor: isRenewal ? factor : 1,
        renewal: isRenewal ? renewal : null,
        privateTo: privateOf(item.privateTo),
      });
    }
    countOnce(out, prefs, on);
    return out;
  }

  /**
   * Find the costs that are the same thing as another one, so each is counted once.
   *
   *  1. "Part of": a cost whose area says it is included in another (which must be in the list).
   *  2. The family's word: "this is the same as that" (kept in the cost prefs).
   *  3. The same bill in two areas: same `subject`, different areas, within 10% of each other over a
   *     year — one is kept (a payment is linked to it > it is a firm bill > it has a payment date > its area comes first) and
   *     the rest point at it. Bills an area splits up (gas and electricity) are compared as a whole.
   *  4. What is left is only flagged (`lookalike`), never merged: the same subject with amounts
   *     further apart, and — where an area gives no subject — the same category from different
   *     areas within 5% a month.
   */
  function countOnce(list: Cmt[], prefs: Map<string, PrefsRow>, on: IsoDate): void {
    const byRef = new Map(list.map((c) => [c.ref, c]));
    for (const c of list) if (c.partOf && (c.partOf === c.ref || !byRef.has(c.partOf))) c.partOf = null;
    for (const c of list) {
      const sameAs = prefs.get(c.ref)?.same_as;
      if (!sameAs || sameAs === c.ref || c.separate || c.partOf) continue;
      const other = byRef.get(sameAs);
      if (other && other.duplicateOf !== c.ref) c.duplicateOf = sameAs;
    }

    const live = (c: Cmt) => !(c.endsOn && c.endsOn < on);
    const open = (c: Cmt) => !c.ignored && !c.separate && !c.partOf && !c.duplicateOf && c.kind !== 'goal' && live(c);
    /** What is compared: a year of it, or the whole of a one-off. */
    const size = (c: Cmt) => (c.frequency === 'one-off' ? c.pence : c.yearly);
    // A copy that knows when the money goes out beats one that does not, so "next 30 days" keeps the payment.
    const rank = (c: Cmt): [number, number, number, number] => [c.coveredBy ? 0 : 1, KIND_RANK[c.costKind], c.nextDue ? 0 : 1, moduleRank(c.module)];
    const better = (a: Cmt, b: Cmt): number => {
      const [ra, rb] = [rank(a), rank(b)];
      return ra[0] - rb[0] || ra[1] - rb[1] || ra[2] - rb[2] || ra[3] - rb[3] || a.module.localeCompare(b.module) || a.ref.localeCompare(b.ref);
    };

    const bySubject = new Map<string, Cmt[]>();
    for (const c of list) {
      if (!c.subject || c.module === 'money' || !open(c)) continue;
      const group = bySubject.get(c.subject);
      if (group) group.push(c);
      else bySubject.set(c.subject, [c]);
    }
    for (const group of bySubject.values()) {
      if (new Set(group.map((c) => c.module)).size < 2) continue;
      // Pair off single records of the bill, closest amounts first; a set never holds two from one area.
      const sets = group.map((c) => [c]);
      const setOf = (c: Cmt) => sets.find((s) => s.includes(c))!;
      // Closest first: the nearest dates (one MOT matches the car whose MOT is due that day, not the other
      // car's at the same price), then the nearest amounts, then a fixed order. Each record pairs once.
      const days = (a: Cmt, b: Cmt) => (a.nextDue && b.nextDue ? Math.abs(daysBetween(a.nextDue, b.nextDue)) : a.nextDue || b.nextDue ? 100_000 : 50_000);
      const pairs: { a: Cmt; b: Cmt; gap: number; days: number }[] = [];
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) {
          const [a, b] = [group[i], group[j]];
          if (a.module !== b.module && within(size(a), size(b), SAME_BILL_TOLERANCE)) pairs.push({ a, b, gap: Math.abs(size(a) - size(b)) / Math.max(size(a), size(b)), days: days(a, b) });
        }
      }
      pairs.sort((x, y) => x.days - y.days || x.gap - y.gap || better(x.a, y.a) || better(x.b, y.b) || x.a.ref.localeCompare(y.a.ref) || x.b.ref.localeCompare(y.b.ref));
      for (const { a, b } of pairs) {
        const [sa, sb] = [setOf(a), setOf(b)];
        if (sa === sb || sa.some((x) => sb.some((y) => y.module === x.module))) continue;
        sa.push(...sb);
        sets.splice(sets.indexOf(sb), 1);
      }
      const singles: Cmt[] = [];
      for (const set of sets) {
        if (set.length === 1) {
          singles.push(set[0]);
          continue;
        }
        set.sort(better);
        for (const other of set.slice(1)) other.duplicateOf = set[0].ref;
      }
      // What did not pair off, area by area: a bill one area keeps in parts is the same bill if the parts add up to it.
      const areas = new Map<string, Cmt[]>();
      for (const c of singles) areas.set(c.module, [...(areas.get(c.module) ?? []), c]);
      if (areas.size < 2) continue;
      const total = (cs: Cmt[]) => cs.reduce((sum, c) => sum + size(c), 0);
      const biggest = (cs: Cmt[]) => cs.slice().sort((a, b) => size(b) - size(a) || better(a, b))[0];
      const ordered = [...areas.values()].sort((x, y) => better(x.slice().sort(better)[0], y.slice().sort(better)[0]));
      const kept = ordered[0];
      for (const others of ordered.slice(1)) {
        if (within(total(kept), total(others), SAME_BILL_TOLERANCE)) for (const c of others) c.duplicateOf = biggest(kept).ref;
        else biggest(others).lookalike = biggest(kept).ref;
      }
    }

    // No subject to go by: the same category from two areas at nearly the same monthly figure is worth asking about;
    // so is the same supplier at a similar figure, and the same payment typed into Money twice.
    const loose = list.filter((c) => open(c) && !c.coveredBy && !c.lookalike && c.frequency !== 'one-off' && c.monthly > 0 && !(c.kind === 'payment' && c.linkedRef && byRef.has(c.linkedRef)));
    const words = new Map(loose.map((c) => [c.ref, nameWords(c.label, c.renewal?.provider)]));
    const dayOf = (c: Cmt) => (c.nextDue ? dayOfMonth(c.nextDue) : null);
    for (let i = 0; i < loose.length; i++) {
      for (let j = i + 1; j < loose.length; j++) {
        const [a, b] = [loose[i], loose[j]];
        if (a.lookalike || b.lookalike || (a.subject && b.subject) || differentKinds(a.label, b.label)) continue;
        const sameSupplier = sharesWord(words.get(a.ref)!, words.get(b.ref)!);
        let alike: boolean;
        if (a.module === b.module) {
          // Within one area only Money's own payments can be entered twice by mistake: the same name or the
          // same supplier at nearly the same figure, or the same figure on the same day in the same category.
          if (a.kind !== 'payment' || b.kind !== 'payment') continue;
          const sameName = a.label.trim().toLowerCase() === b.label.trim().toLowerCase();
          alike =
            ((sameName || sameSupplier) && within(a.monthly, b.monthly, SAME_BILL_TOLERANCE)) ||
            (a.category === b.category && a.frequency === b.frequency && dayOf(a) !== null && dayOf(a) === dayOf(b) && within(a.monthly, b.monthly, LOOKALIKE_TOLERANCE / 2));
        } else {
          alike = (a.category === b.category && within(a.monthly, b.monthly, LOOKALIKE_TOLERANCE)) || (sameSupplier && within(a.monthly, b.monthly, SAME_BILL_TOLERANCE));
        }
        if (!alike) continue;
        // The one to stop counting, if they are the same: never Money's own payment (that is what really leaves the account).
        const [keep, stop] =
          a.module === b.module ? (a.ref.localeCompare(b.ref) <= 0 ? [a, b] : [b, a]) : a.module === 'money' ? [a, b] : b.module === 'money' ? [b, a] : better(a, b) <= 0 ? [a, b] : [b, a];
        stop.lookalike = keep.ref;
      }
    }
  }

  const counted = () => all().filter(isCounted);

  function amountAt(c: Cmt, date: IsoDate, withRises = true): number {
    let pence = c.pence;
    let price = c.pricePence;
    for (const rise of withRises ? c.rises : []) {
      if (rise.row.effective_date > date) break;
      pence = rise.newPence;
      price = rise.row.new_pence;
    }
    // A yearly price paid in instalments: the instalments of any twelve months add up to the yearly price exactly.
    const perYear = PER_YEAR[c.frequency];
    if (c.factor !== 1 && perYear > 0) return instalment(yearlyAt(c, pence, price), perYear, Math.floor(monthNumber(date) / (12 / perYear)));
    return pence;
  }
  const finalPence = (c: Cmt) => (c.rises.length ? c.rises[c.rises.length - 1].newPence : c.pence);
  function yearlyOn(c: Cmt, date: IsoDate): number {
    let yearly = c.yearly;
    for (const rise of c.rises) {
      if (rise.row.effective_date > date) break;
      yearly = yearlyAt(c, rise.newPence, rise.row.new_pence);
    }
    return c.capPence === null ? yearly : Math.min(yearly, c.capPence);
  }
  const finalYearly = (c: Cmt) => {
    const last = c.rises[c.rises.length - 1];
    return last ? yearlyAt(c, last.newPence, last.row.new_pence) : c.yearly;
  };

  function priceChangeView(c: Cmt, row: PriceChangeRow, oldPricePence: number | null): MoneyPriceChange {
    const difference = oldPricePence === null ? null : row.new_pence - oldPricePence;
    const perYear = PER_YEAR[c.frequency];
    return {
      id: row.id,
      ref: c.ref,
      effectiveDate: row.effective_date,
      oldAmount: oldPricePence === null ? null : toPounds(oldPricePence),
      newAmount: toPounds(row.new_pence),
      difference: difference === null ? null : toPounds(difference),
      percent: difference === null || !oldPricePence ? null : Math.round((difference / oldPricePence) * 1000) / 10,
      yearlyImpact: difference === null || perYear === 0 ? null : toPounds(Math.round(difference * c.factor * perYear)),
      note: row.note,
      upcoming: row.applied === 0,
      source: 'tracked',
    };
  }

  function view(c: Cmt, list?: Cmt[]): MoneyCommitment {
    const on = today();
    let previous = c.pricePence;
    const rises = c.rises.map((rise) => {
      const v = priceChangeView(c, rise.row, previous);
      previous = rise.row.new_pence;
      return v;
    });
    const everything = list ?? all();
    const byRef = new Map(everything.map((x) => [x.ref, x]));
    const linked = c.linkedRef ? byRef.get(c.linkedRef) : undefined;
    const pointer = (ref: string | null) => {
      const other = ref ? byRef.get(ref) : undefined;
      return other ? { ref: other.ref, label: other.label, sourceLabel: sourceLabel(other.module), url: other.url } : null;
    };
    const duplicateOf = pointer(c.duplicateOf);
    const partOf = pointer(c.partOf);
    return {
      ref: c.ref,
      kind: c.kind,
      module: c.module,
      sourceLabel: sourceLabel(c.module),
      sourceId: c.sourceId,
      label: c.label,
      category: c.category,
      amount: toPounds(c.pence),
      frequency: c.frequency,
      monthly: toPounds(c.monthly),
      yearly: toPounds(c.yearly),
      nextDue: c.nextDue,
      endsOn: c.endsOn,
      url: c.url,
      costKind: c.costKind,
      estimated: c.estimated,
      subject: c.subject,
      essential: c.essential,
      ignored: c.ignored,
      leftOut: leftOutOf(c),
      duplicateOf: duplicateOf && c.duplicateOf ? duplicateOf : null,
      alsoIn: everything.filter((x) => x.duplicateOf === c.ref).map((x) => ({ ref: x.ref, label: x.label, sourceLabel: sourceLabel(x.module), url: x.url })),
      separate: c.separate,
      lookalike: leftOutOf(c) === null ? pointer(c.lookalike) : null,
      partOf: partOf ? { ref: partOf.ref, label: partOf.label, url: partOf.url } : null,
      parts: everything
        .filter((x) => x.partOf === c.ref)
        .map((x) => ({ ref: x.ref, label: x.label, monthly: toPounds(x.monthly), amount: toPounds(x.pence), frequency: x.frequency, estimated: x.estimated, url: x.url })),
      overdue: c.overdue,
      startsOn: c.startsOn,
      memberIds: c.memberIds,
      subscription: c.subscription,
      paymentKind: c.paymentKind,
      account: c.account,
      contractEnd: c.contractEnd,
      noticeDays: c.noticeDays,
      noticeBy: noticeByOf(c),
      cancelUrl: c.cancelUrl,
      trialEnds: c.trialEnds,
      inTrial: inTrial(c, on),
      lastReviewed: c.lastReviewed,
      // Nothing to look at again once it has ended, or before it has started.
      reviewDue: c.subscription && !hasEnded(c, on) && c.startsOn === null && c.reviewFrom !== null && addDays(c.reviewFrom, REVIEW_AFTER_DAYS) <= on,
      price: toPounds(c.pricePence),
      priceUnit: c.renewal ? (c.renewal.pricePeriod === 'month' ? 'a month' : c.renewal.repeatMonths !== null && c.renewal.repeatMonths <= 12 ? 'a year' : 'each time') : c.frequency === 'one-off' ? 'each time' : FREQUENCY_WORDS[c.frequency],
      linkedTo: c.linkedRef && (linked || !canBePrivate(c.linkedRef)) ? { ref: c.linkedRef, label: linked?.label ?? 'Something that is no longer there', url: linked?.url ?? '/money/costs', missing: !linked } : null,
      rises,
      yearlyAfterRises: toPounds(finalYearly(c)),
    };
  }

  const changesFor = (ref: string) => q.changesFor.all(ref) as PriceChangeRow[];

  function detail(c: Cmt, list?: Cmt[]): MoneyCommitmentDetail {
    const history: MoneyPriceChange[] = changesFor(c.ref)
      .filter((row) => row.applied === 1)
      .map((row) => priceChangeView(c, row, row.old_pence));
    // A renewal keeps its own record of what was paid each time it was renewed: show that too rather than asking twice.
    if (c.renewal) {
      const perYear = PER_YEAR[c.frequency];
      for (const h of c.renewal.history) {
        if (h.price === null) continue;
        const old = h.saving === null ? null : h.price + h.saving;
        const difference = old === null ? null : toPence(h.price) - toPence(old);
        history.push({
          id: `renewed-${h.id}`,
          ref: c.ref,
          effectiveDate: h.date,
          oldAmount: old === null ? null : toPounds(toPence(old)),
          newAmount: toPounds(toPence(h.price)),
          difference: difference === null ? null : toPounds(difference),
          percent: difference === null || !old ? null : Math.round((difference / toPence(old)) * 1000) / 10,
          yearlyImpact: difference === null || perYear === 0 ? null : toPounds(Math.round(difference * c.factor * perYear)),
          note: h.provider ? `Renewed with ${h.provider}` : 'Renewed',
          upcoming: false,
          source: 'renewed',
        });
      }
      history.sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate));
    }
    const payer = c.coveredBy ? (list ?? all()).find((x) => x.ref === c.coveredBy) : undefined;
    return {
      ...view(c, list),
      history,
      paidBy: payer ? { ref: payer.ref, label: payer.label, amount: toPounds(payer.pence), frequency: payer.frequency } : null,
      // What a payment stands in for changes price through that payment — it is what leaves the account.
      trackable: (c.kind === 'payment' || c.kind === 'renewal') && !payer,
    };
  }

  const find = (ref: string) => all().find((c) => c.ref === ref);

  function setPrice(c: Cmt, pricePence: number): void {
    storePrice(c.ref, pricePence);
  }

  // Tidy up what Money keeps against a renewal when it is deleted…
  renewalsHooks(app).onDeleted((id) => {
    const ref = renewalRef(id);
    db.prepare('DELETE FROM money_price_changes WHERE ref = ?').run(ref);
    db.prepare('DELETE FROM money_cost_prefs WHERE ref = ? OR same_as = ?').run(ref, ref);
    db.prepare("UPDATE money_payments SET linked_module = NULL, linked_id = NULL WHERE linked_module = 'renewals' AND linked_id = ?").run(id);
    changed();
  });
  // …and when its price is settled over there (renewed, or typed in), forget the changes that were
  // still waiting to be applied: they were about the old price. After a
  // renewal, one dated later than `upTo` is for a term still to come and stays.
  renewalsHooks(app).onPriceSet((id, upTo) => {
    const gone = db.prepare('DELETE FROM money_price_changes WHERE ref = ? AND applied = 0 AND effective_date <= ?').run(renewalRef(id), upTo ?? '9999-12-31');
    if (gone.changes > 0) app.bus.publish('agenda');
  });
  renewalsHooks(app).onChanged(tellListeners);
  // A renewal put back from Recently deleted gets back what Money held about it, and the regular payment that
  // stood in for it is linked to it again (otherwise the bill would be counted twice: once as each).
  renewalsHooks(app).keepWith('money', {
    capture(id) {
      const ref = renewalRef(id);
      return {
        changes: db.prepare('SELECT * FROM money_price_changes WHERE ref = ?').all(ref),
        prefs: db.prepare('SELECT * FROM money_cost_prefs WHERE ref = ? OR same_as = ?').all(ref, ref),
        payments: (db.prepare("SELECT id FROM money_payments WHERE linked_module = 'renewals' AND linked_id = ?").all(id) as { id: string }[]).map((r) => r.id),
      };
    },
    restore(id, kept) {
      const k = kept as { changes?: PriceChangeRow[]; prefs?: PrefsRow[]; payments?: string[] };
      const insertChange = db.prepare(
        'INSERT OR IGNORE INTO money_price_changes (id, ref, effective_date, old_pence, new_pence, note, applied, created_at) VALUES (@id, @ref, @effective_date, @old_pence, @new_pence, @note, @applied, @created_at)',
      );
      for (const row of k.changes ?? []) insertChange.run(row);
      const insertPrefs = db.prepare(
        `INSERT OR IGNORE INTO money_cost_prefs (ref, essential, ignored, notice_days, cancel_url, member_ids, last_reviewed, updated_at, separate, same_as)
         VALUES (@ref, @essential, @ignored, @notice_days, @cancel_url, @member_ids, @last_reviewed, @updated_at, @separate, @same_as)`,
      );
      for (const row of k.prefs ?? []) insertPrefs.run(row);
      const relink = db.prepare("UPDATE money_payments SET linked_module = 'renewals', linked_id = ? WHERE id = ? AND linked_module IS NULL");
      for (const paymentId of k.payments ?? []) relink.run(id, paymentId);
      changed();
    },
  });

  return {
    state,
    today,
    knownMembers,
    adultIds,
    categories,
    categoryOr,
    incomes,
    payments,
    goals,
    goalSaved,
    settle,
    all,
    own,
    payable: (c, date) => !(c.trialEnds && date < c.trialEnds),
    counted,
    amountAt,
    finalPence,
    yearlyOn,
    finalYearly,
    view,
    detail,
    find,
    changesFor,
    priceChangeView,
    setPrice,
    changed,
    onChanged: (listener) => void changeListeners.push(listener),
    readingRegistry: () => registryDepth > 0,
  };
}

/** The day of the month a schedule really falls on, for display. */
export const paymentDayOf = (row: { payment_day: number | null; anchor_date: string | null; frequency: string }): number | null => {
  if (row.frequency !== 'monthly' && row.frequency !== 'quarterly' && row.frequency !== 'yearly') return null;
  return row.payment_day ?? (row.anchor_date ? dayOfMonth(row.anchor_date) : null);
};
