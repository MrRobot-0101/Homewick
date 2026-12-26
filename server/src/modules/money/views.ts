/**
 * The read-only pictures Money draws from the commitments: what leaves the account in the coming
 * weeks, subscriptions, contracts and price rises, monthly running costs, the twelve-month
 * forecast, and the summary with its alerts.
 */
import type {
  CostKind,
  IsoDate,
  MoneyAlert,
  MoneyCalendarItem,
  MoneyCommitment,
  MoneyContractsView,
  MoneyForecast,
  MoneyForecastMonth,
  MoneySubscriptionsView,
  MoneySummary,
  MoneyUpcomingPayment,
  MoneyUpcomingPayments,
  RunningCosts,
} from '@homewick/shared';
import { isCalendarDay, badRequest } from '../../core/util.js';
import { baseFor, type Budget } from './budget.js';
import {
  hasEnded,
  inTrial,
  isCounted,
  leftOutOf,
  noticeByOf,
  PRIVATE_LABEL,
  PRIVATE_REF,
  reachOf,
  sameCostReason,
  sourceLabel,
  SURPRISE_CATEGORY,
  SURPRISE_LABEL,
  SURPRISE_REF,
  visibleTo,
  type Cmt,
  type Engine,
  type PrivateReach,
} from './engine.js';
import type { Goals } from './goals.js';
import { addDays, addToMonth, daysBetween, FREQUENCY_WORDS, gbp, monthEnd, monthOf, monthStart, monthlyPence, occurrences, toPence, toPounds, yearlyPence } from './maths.js';
import type { CategoryRow } from './store.js';

/** A payment this size or more (in pence), or any yearly one, is "big": it gets a reminder and a highlight. */
export const BIG_PAYMENT_PENCE = 100_00;
export const isBig = (pence: number, frequency: string): boolean => pence >= BIG_PAYMENT_PENCE || frequency === 'yearly';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "1 April" (with the year when it is not this one). */
export function dayMonth(date: IsoDate, today: IsoDate): string {
  const text = `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
  return date.slice(0, 4) === today.slice(0, 4) ? text : `${text} ${date.slice(0, 4)}`;
}
const inDays = (n: number): string => (n <= 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);

/** The grown-up a picture is drawn for (private presents are combined for everyone else). Null: nobody in particular. */
export type Viewer = string | null | undefined;

/**
 * One stand-in for costs the viewer may not see on their own (presents someone is keeping private):
 * their regular ones as one monthly figure, or their one-offs as one figure on the earliest date.
 * Totals are unchanged and no label of theirs is shown.
 */
export function combinePrivate(hidden: Cmt[], oneOff: boolean, surprise = false): Cmt | null {
  if (hidden.length === 0) return null;
  const first = hidden[0];
  const sum = (pick: (c: Cmt) => number) => hidden.reduce((total, c) => total + pick(c), 0);
  const date = oneOff ? (hidden.map((c) => c.schedule.anchor).filter((d): d is string => Boolean(d)).sort()[0] ?? null) : null;
  const monthly = sum((c) => c.monthly);
  return {
    ...first,
    ref: `${surprise ? SURPRISE_REF : PRIVATE_REF}${oneOff ? ':once' : ''}`,
    kind: 'module',
    module: first.module,
    sourceId: null,
    label: surprise ? SURPRISE_LABEL : PRIVATE_LABEL,
    category: surprise ? SURPRISE_CATEGORY : 'gifts',
    pence: oneOff ? sum((c) => c.pence) : monthly,
    frequency: oneOff ? 'one-off' : 'monthly',
    schedule: { frequency: oneOff ? 'one-off' : 'monthly', anchor: date },
    nextDue: date,
    endsOn: null,
    url: '/money/budget',
    monthly: oneOff ? 0 : monthly,
    yearly: oneOff ? 0 : sum((c) => c.yearly),
    estimated: false,
    subject: null,
    coveredBy: null,
    partOf: null,
    duplicateOf: null,
    lookalike: null,
    overdue: hidden.some((c) => c.overdue),
    startsOn: null,
    capPence: null,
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
    pricePence: oneOff ? sum((c) => c.pence) : monthly,
    factor: 1,
    renewal: null,
    privateTo: null,
  };
}

/**
 * What the viewer sees of a list: every cost they may see, with the rest combined into "Presents" — except
 * for the person a surprise is for (`reachOf`): its plan or allowance is left out, and money committed to it is
 * combined into a neutral "Private spending" line.
 */
export function maskFor(list: Cmt[], viewer: Viewer): Cmt[] {
  if (list.every((c) => visibleTo(c.privateTo, viewer))) return list;
  const shown = list.filter((c) => visibleTo(c.privateTo, viewer));
  const counted = list.filter((c) => isCounted(c) && !visibleTo(c.privateTo, viewer));
  const pooled = (reach: PrivateReach) => counted.filter((c) => reachOf(c.privateTo, c.costKind, viewer) === reach);
  const combined = (['presents', 'surprise'] as const).flatMap((reach) => {
    const cs = pooled(reach);
    return [combinePrivate(cs.filter((c) => c.frequency !== 'one-off'), false, reach === 'surprise'), combinePrivate(cs.filter((c) => c.frequency === 'one-off'), true, reach === 'surprise')];
  });
  return [...shown, ...combined].filter((c): c is Cmt => c !== null);
}

export interface Views {
  upcoming(days: number, viewer?: Viewer): MoneyUpcomingPayments;
  subscriptions(viewer?: Viewer): MoneySubscriptionsView;
  contracts(viewer?: Viewer): MoneyContractsView;
  runningCosts(viewer?: Viewer): RunningCosts;
  forecast(months: number, viewer?: Viewer): MoneyForecast;
  summary(viewer?: Viewer): MoneySummary;
  calendar(from: IsoDate, to: IsoDate, viewer?: Viewer): MoneyCalendarItem[];
}

export function registerViews(engine: Engine, budget: Budget, goals: Goals): Views {
  const { app } = engine.state;

  /** Dated payments of one commitment within a window, with the price in force on each date. */
  function paymentsOf(c: Cmt, from: IsoDate, to: IsoDate): { date: IsoDate; pence: number }[] {
    return occurrences(c.schedule, from, to)
      .filter((date) => engine.payable(c, date))
      .map((date) => ({ date, pence: engine.amountAt(c, date) }));
  }

  function upcoming(days: number, viewer?: Viewer): MoneyUpcomingPayments {
    const from = engine.today();
    const to = addDays(from, days);
    const raw: (Omit<MoneyUpcomingPayment, 'runningTotal' | 'amount'> & { pence: number })[] = [];
    let undatedCount = 0;
    let undatedMonthly = 0;
    // Presents someone else is keeping private: one combined line, on the first of their dates (for the person a
    // surprise is for, a neutral "Private spending" line, with its plans and allowances left out: `reachOf`).
    const hidden: { date: IsoDate; pence: number; overdue: boolean; surprise: boolean }[] = [];
    for (const c of engine.counted()) {
      const reach = reachOf(c.privateTo, c.costKind, viewer);
      if (reach === 'out') continue;
      if (reach !== 'shown') {
        if (c.schedule.anchor) for (const p of paymentsOf(c, from, to)) hidden.push({ ...p, overdue: c.overdue, surprise: reach === 'surprise' });
        else if (c.frequency !== 'one-off' && !(c.endsOn && c.endsOn < from)) {
          undatedCount++;
          undatedMonthly += c.monthly;
        }
        continue;
      }
      if (!c.schedule.anchor) {
        if (c.frequency !== 'one-off' && !(c.endsOn && c.endsOn < from)) {
          undatedCount++;
          undatedMonthly += c.monthly;
        }
        continue;
      }
      for (const { date, pence } of paymentsOf(c, from, to)) {
        raw.push({
          ref: c.ref,
          date,
          label: c.label,
          pence,
          category: c.category,
          module: c.module,
          sourceLabel: sourceLabel(c.module),
          url: c.url,
          estimated: c.estimated,
          costKind: c.costKind,
          overdue: c.overdue,
          big: isBig(pence, c.frequency),
        });
      }
    }
    for (const surprise of [false, true]) {
      const pool = hidden.filter((h) => h.surprise === surprise);
      if (!pool.length) continue;
      raw.push({
        ref: surprise ? SURPRISE_REF : PRIVATE_REF,
        date: pool.map((h) => h.date).sort()[0],
        label: surprise ? SURPRISE_LABEL : PRIVATE_LABEL,
        pence: pool.reduce((sum, h) => sum + h.pence, 0),
        category: surprise ? SURPRISE_CATEGORY : 'gifts',
        module: 'money',
        sourceLabel: sourceLabel('money'),
        url: '/money/budget',
        estimated: false,
        costKind: surprise ? 'committed' : 'allowance',
        overdue: pool.some((h) => h.overdue),
        big: false,
      });
    }
    raw.sort((a, b) => a.date.localeCompare(b.date) || b.pence - a.pence || a.label.localeCompare(b.label));
    let running = 0;
    const byDay = new Map<IsoDate, { total: number; count: number }>();
    const items: MoneyUpcomingPayment[] = raw.map(({ pence, ...rest }) => {
      running += pence;
      const day = byDay.get(rest.date) ?? { total: 0, count: 0 };
      day.total += pence;
      day.count++;
      byDay.set(rest.date, day);
      return { ...rest, amount: toPounds(pence), runningTotal: toPounds(running) };
    });
    const payDays: MoneyUpcomingPayments['payDays'] = [];
    for (const row of engine.incomes()) {
      const income = budget.incomeView(row);
      for (const date of occurrences({ frequency: income.frequency, anchor: row.anchor_date, anchorDay: row.pay_day, start: row.starts_on }, from, to)) {
        payDays.push({ date, label: row.label, amount: income.amount, memberId: income.memberId });
      }
    }
    payDays.sort((a, b) => a.date.localeCompare(b.date));
    return {
      from,
      to,
      days,
      total: toPounds(running),
      items,
      biggestDays: [...byDay.entries()]
        .map(([date, d]) => ({ date, total: toPounds(d.total), count: d.count }))
        .sort((a, b) => b.total - a.total || a.date.localeCompare(b.date))
        .slice(0, 3),
      payDays,
      undated: { count: undatedCount, monthly: toPounds(undatedMonthly) },
    };
  }

  function subscriptions(viewer?: Viewer): MoneySubscriptionsView {
    const list = engine.all().filter((c) => visibleTo(c.privateTo, viewer));
    const items = list
      .filter((c) => c.subscription && isCounted(c) && c.frequency !== 'one-off' && !hasEnded(c, engine.today()) && visibleTo(c.privateTo, viewer))
      .map((c) => engine.view(c, list))
      .sort((a, b) => Number(b.reviewDue) - Number(a.reviewDue) || b.monthly - a.monthly || a.label.localeCompare(b.label));
    // A free trial still running, or a first payment still to come, costs nothing yet: listed, but not in what subscriptions cost now.
    const paying = items.filter((i) => !i.inTrial && !i.startsOn);
    const trials = items.filter((i) => i.inTrial);
    const later = items.filter((i) => !i.inTrial && i.startsOn);
    return {
      monthlyTotal: toPounds(paying.reduce((sum, i) => sum + toPence(i.monthly), 0)),
      yearlyTotal: toPounds(paying.reduce((sum, i) => sum + toPence(i.yearly), 0)),
      items,
      reviewDue: items.filter((i) => i.reviewDue).length,
      trials: { count: trials.length, monthlyAfter: toPounds(trials.reduce((sum, i) => sum + toPence(i.monthly), 0)) },
      notStarted: { count: later.length, monthlyAfter: toPounds(later.reduce((sum, i) => sum + toPence(i.monthly), 0)) },
    };
  }

  function contracts(viewer?: Viewer): MoneyContractsView {
    const today = engine.today();
    const list = engine.all().filter((c) => visibleTo(c.privateTo, viewer));
    const tracked = list.filter((c) => (c.kind === 'payment' || c.kind === 'renewal') && isCounted(c) && visibleTo(c.privateTo, viewer));
    /** What needs a look first: the nearest of a price change, a notice deadline or a contract end still ahead. */
    const urgency = (c: Cmt): string => {
      const dates = [c.rises[0]?.row.effective_date, noticeByOf(c), c.contractEnd].filter((d): d is string => Boolean(d) && d! >= today);
      return dates.sort()[0] ?? '9999-12-31';
    };
    const items = tracked
      .slice()
      .sort((a, b) => urgency(a).localeCompare(urgency(b)) || a.label.localeCompare(b.label))
      .map((c) => engine.detail(c, list));
    const rises = items
      .flatMap((i) => i.rises.map((r) => ({ ...r, label: i.label, url: `/money/costs/${encodeURIComponent(i.ref)}` })))
      .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
    // Ended and not yet started ones are listed, but are not part of what a year costs.
    const paying = tracked.filter((c) => !hasEnded(c, today) && c.startsOn === null);
    const yearlyNow = paying.reduce((sum, c) => sum + c.yearly, 0);
    const yearlyAfter = paying.reduce((sum, c) => sum + engine.finalYearly(c), 0);
    return { items, rises, yearlyImpact: toPounds(yearlyAfter - yearlyNow), yearlyNow: toPounds(yearlyNow), yearlyAfter: toPounds(yearlyAfter) };
  }

  function runningCosts(viewer?: Viewer): RunningCosts {
    const today = engine.today();
    const list = maskFor(engine.all(), viewer);
    const byRef = new Map(list.map((c) => [c.ref, c]));
    const categories = new Map(engine.categories(true).map((c) => [c.id, c]));
    const live = (c: Cmt) => !hasEnded(c, today);
    const counted = list.filter(isCounted);
    // A free trial still running is not a running cost yet: it is listed apart, with the day it starts.
    const trials = counted.filter((c) => c.frequency !== 'one-off' && live(c) && inTrial(c, today));
    const regular = counted.filter((c) => c.frequency !== 'one-off' && live(c) && !inTrial(c, today) && c.startsOn === null);
    // Nor is one whose first payment is still to come.
    const later = counted.filter((c) => c.frequency !== 'one-off' && live(c) && !inTrial(c, today) && c.startsOn !== null);
    const total = (cs: Cmt[]) => cs.reduce((sum, c) => sum + c.monthly, 0);
    const ofKind = (kind: CostKind) => total(regular.filter((c) => c.costKind === kind));

    const byCategory = new Map<string, { monthly: number; count: number }>();
    const bySource = new Map<string, { monthly: number; count: number }>();
    for (const c of regular) {
      const cat = byCategory.get(c.category) ?? { monthly: 0, count: 0 };
      cat.monthly += c.monthly;
      cat.count++;
      byCategory.set(c.category, cat);
      const src = bySource.get(c.module) ?? { monthly: 0, count: 0 };
      src.monthly += c.monthly;
      src.count++;
      bySource.set(c.module, src);
    }
    const view = (c: Cmt): MoneyCommitment => engine.view(c, list);
    const pointer = (ref: string | null) => {
      const other = ref ? byRef.get(ref) : undefined;
      return other ? { ref: other.ref, label: other.label, sourceLabel: sourceLabel(other.module), url: other.url } : null;
    };
    const oneOffs = counted.filter((c) => c.frequency === 'one-off');
    return {
      monthlyTotal: toPounds(total(regular)),
      yearlyTotal: toPounds(regular.reduce((sum, c) => sum + c.yearly, 0)),
      essentialMonthly: toPounds(total(regular.filter((c) => c.essential))),
      niceToHaveMonthly: toPounds(total(regular.filter((c) => !c.essential))),
      committedMonthly: toPounds(ofKind('committed')),
      estimatedMonthly: toPounds(ofKind('estimated')),
      plannedMonthly: toPounds(ofKind('planned')),
      allowanceMonthly: toPounds(ofKind('allowance')),
      byCategory: [...byCategory.entries()]
        .map(([id, v]) => ({ category: id, name: categories.get(id)?.name ?? 'Everything else', emoji: categories.get(id)?.emoji ?? '📦', monthly: toPounds(v.monthly), count: v.count }))
        .sort((a, b) => b.monthly - a.monthly),
      bySource: [...bySource.entries()].map(([module, v]) => ({ module, label: sourceLabel(module), monthly: toPounds(v.monthly), count: v.count })).sort((a, b) => b.monthly - a.monthly),
      items: regular
        .slice()
        .sort((a, b) => b.monthly - a.monthly || a.label.localeCompare(b.label))
        .map(view),
      // Still to pay: an overdue one first, then by date.
      oneOffs: oneOffs
        .filter((c) => c.schedule.anchor !== null && (c.overdue || c.schedule.anchor >= today))
        .sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.schedule.anchor!.localeCompare(b.schedule.anchor!) || a.label.localeCompare(b.label))
        .map(view),
      undated: oneOffs
        .filter((c) => c.schedule.anchor === null)
        .sort((a, b) => b.pence - a.pence || a.label.localeCompare(b.label))
        .map(view),
      trials: trials.sort((a, b) => (a.trialEnds ?? '').localeCompare(b.trialEnds ?? '') || a.label.localeCompare(b.label)).map(view),
      notStarted: later.sort((a, b) => a.startsOn!.localeCompare(b.startsOn!) || a.label.localeCompare(b.label)).map(view),
      notCounted: list
        .filter((c) => !isCounted(c))
        .map((c) => {
          const reason = leftOutOf(c)!;
          return {
            ref: c.ref,
            label: c.label,
            reason,
            monthly: toPounds(c.monthly),
            amount: toPounds(c.pence),
            frequency: c.frequency,
            url: c.url,
            countedAs: pointer(reason === 'linked' ? c.coveredBy : reason === 'duplicate' ? c.duplicateOf : reason === 'part' ? c.partOf : null),
          };
        }),
    };
  }

  function forecast(count: number, viewer?: Viewer): MoneyForecast {
    const today = engine.today();
    const first = monthOf(today);
    const months = Array.from({ length: count }, (_, i) => addToMonth(first, i));
    const index = new Map(months.map((m, i) => [m, i]));
    const from = monthStart(first);
    const to = monthEnd(months[months.length - 1]);
    const categories = new Map<string, CategoryRow>(engine.categories(true).map((c) => [c.id, c]));

    const costs = months.map(() => 0);
    const byKind: Record<CostKind, number[]> = { committed: months.map(() => 0), estimated: months.map(() => 0), planned: months.map(() => 0), allowance: months.map(() => 0) };
    const income = months.map(() => 0);
    const byCategory = months.map(() => new Map<string, number>());
    // One-offs by category and month: they use up that month's limit and no other's.
    const oneOffs = months.map(() => new Map<string, number>());
    const notable: MoneyForecastMonth['notable'][] = months.map(() => []);
    let risesImpact = 0;
    let category = '';
    const add = (i: number, c: Cmt, pence: number) => {
      costs[i] += pence;
      byKind[c.costKind][i] += pence;
      byCategory[i].set(category, (byCategory[i].get(category) ?? 0) + pence);
      if (c.frequency === 'one-off') oneOffs[i].set(category, (oneOffs[i].get(category) ?? 0) + pence);
    };

    for (const c of engine.counted()) {
      // A plan for a surprise for the viewer is left out; money committed to one is counted, under "Everything else".
      const reach = reachOf(c.privateTo, c.costKind, viewer);
      if (reach === 'out') continue;
      category = reach === 'surprise' ? SURPRISE_CATEGORY : c.category;
      if (c.schedule.anchor) {
        // A dated cost lands on its real dates: a yearly bill in its month, a weekly one four or five times.
        for (const { date, pence } of paymentsOf(c, from, to)) {
          const i = index.get(monthOf(date));
          if (i === undefined) continue;
          add(i, c, pence);
          risesImpact += pence - engine.amountAt(c, date, false);
          // Someone else's private present is in the figures, never named.
          if (!visibleTo(c.privateTo, viewer)) continue;
          if (c.overdue) notable[i].push({ ref: c.ref, label: c.label, amount: toPounds(pence), date: c.nextDue, reason: 'overdue', costKind: c.costKind });
          else if (c.frequency === 'yearly' || c.frequency === 'quarterly' || c.frequency === 'one-off') {
            notable[i].push({ ref: c.ref, label: c.label, amount: toPounds(pence), date, reason: c.frequency, costKind: c.costKind });
          }
        }
      } else if (c.frequency !== 'one-off') {
        // No date known: spread it evenly, a month's worth each month, until it ends — and a savings
        // goal only until what is left to save has been put by.
        let toSave = c.capPence;
        months.forEach((m, i) => {
          const start = monthStart(m);
          if (c.endsOn && c.endsOn < start) return;
          if (c.trialEnds && c.trialEnds > monthEnd(m)) return;
          let pence = c.kind === 'goal' ? c.pence : Math.round(engine.yearlyOn(c, start) / 12);
          if (toSave !== null) {
            pence = Math.min(pence, toSave);
            toSave -= pence;
          }
          if (pence <= 0) return;
          add(i, c, pence);
          if (c.kind !== 'goal') risesImpact += pence - c.monthly;
        });
      }
      if (!visibleTo(c.privateTo, viewer)) continue;
      for (const rise of c.rises) {
        const i = index.get(monthOf(rise.row.effective_date));
        if (i !== undefined) notable[i].push({ ref: c.ref, label: c.label, amount: toPounds(rise.newPence), date: rise.row.effective_date, reason: 'price-change', costKind: c.costKind });
      }
      if (c.endsOn) {
        const i = index.get(monthOf(c.endsOn));
        if (i !== undefined && c.frequency !== 'one-off') notable[i].push({ ref: c.ref, label: c.label, amount: toPounds(c.pence), date: c.endsOn, reason: 'ends', costKind: c.costKind });
      }
    }

    for (const row of engine.incomes()) {
      const v = budget.incomeView(row);
      if (row.anchor_date) {
        for (const date of occurrences({ frequency: v.frequency, anchor: row.anchor_date, anchorDay: row.pay_day, start: row.starts_on }, from, to)) {
          const i = index.get(monthOf(date));
          if (i !== undefined) income[i] += row.amount_pence;
        }
      } else {
        months.forEach((_, i) => (income[i] += monthlyPence(row.amount_pence, v.frequency)));
      }
    }

    // Everyday spending: the part of each category's monthly limit not already taken by the costs in it.
    const base = baseFor(budget.currentBase(), viewer).categories;
    const everyday = months.map((_, i) =>
      base.reduce((sum, c) => {
        if (c.limit === null) return sum;
        // This month's budget already holds this month's one-offs: take them out, then put in the month's own.
        const thisMonths = c.items.reduce((total, x) => total + (x.oneOff ? x.pence : 0), 0);
        const regular = c.committed + (c.planned ?? 0) + c.expected - thisMonths;
        return sum + Math.max(0, c.limit - regular - (oneOffs[i].get(c.id) ?? 0));
      }, 0),
    );
    // What has really been spent so far this month, from the spending log.
    const spentNow = budget.month(undefined, viewer).totals.spent;

    const average = count ? Math.round(costs.reduce((a, b) => a + b, 0) / count) : 0;
    const sorted = costs.slice().sort((a, b) => a - b);
    const typical = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0;
    const totals = new Map<string, number>();
    for (const m of byCategory) for (const [id, pence] of m) totals.set(id, (totals.get(id) ?? 0) + pence);

    const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
    return {
      months: months.map((month, i) => ({
        month,
        income: toPounds(income[i]),
        costs: toPounds(costs[i]),
        committed: toPounds(byKind.committed[i]),
        estimated: toPounds(byKind.estimated[i]),
        planned: toPounds(byKind.planned[i]),
        allowance: toPounds(byKind.allowance[i]),
        actual: i === 0 ? spentNow : null,
        everyday: toPounds(everyday[i]),
        net: toPounds(income[i] - costs[i] - everyday[i]),
        // Clearly dearer than a typical (median) month: a fifth more, and by at least £50.
        expensive: costs[i] > typical * 1.2 && costs[i] - typical >= 50_00,
        byCategory: [...byCategory[i].entries()].map(([category, pence]) => ({ category, amount: toPounds(pence) })).sort((a, b) => b.amount - a.amount),
        notable: notable[i].sort((a, b) => b.amount - a.amount).slice(0, 8),
      })),
      totalIncome: toPounds(sum(income)),
      totalCosts: toPounds(sum(costs)),
      totalEveryday: toPounds(sum(everyday)),
      totalNet: toPounds(sum(income) - sum(costs) - sum(everyday)),
      averageMonthlyCosts: toPounds(average),
      byCategory: [...totals.entries()]
        .map(([id, pence]) => ({ category: id, name: categories.get(id)?.name ?? 'Everything else', emoji: categories.get(id)?.emoji ?? '📦', total: toPounds(pence) }))
        .sort((a, b) => b.total - a.total),
      risesImpact: toPounds(risesImpact),
    };
  }

  function alerts(month: ReturnType<Budget['month']>, viewer: Viewer): MoneyAlert[] {
    const today = engine.today();
    const out: MoneyAlert[] = [];
    const everything = engine.all().filter((c) => visibleTo(c.privateTo, viewer));
    const byRef = new Map(everything.map((c) => [c.ref, c]));
    const list = everything.filter(isCounted);
    const costUrl = (c: Cmt) => `/money/costs/${encodeURIComponent(c.ref)}`;

    // Two costs that may be one bill, which Homewick would not merge by itself: ask, once each.
    for (const c of list) {
      const like = c.lookalike ? byRef.get(c.lookalike) : undefined;
      // When a regular payment stands in for the other one, that payment is what is counted for it.
      const other = like?.coveredBy ? byRef.get(like.coveredBy) : like;
      if (!like || !other || !isCounted(other)) continue;
      const sameBill = c.subject !== null && c.subject === like.subject;
      const reason = sameCostReason(c, other);
      out.push({
        id: `same-${c.ref}`,
        kind: 'lookalike',
        severity: 'warning',
        title: 'These might be the same bill',
        detail: `${c.label} (${sourceLabel(c.module)}) and ${other.label} (${sourceLabel(other.module)}): ${reason}${
          sameBill ? ' — the same kind of bill at different prices' : ''
        }. Both are counted for now. If they are one bill, count it once; if not, say so and this goes away.`,
        url: costUrl(c),
        date: null,
        sameCost: { ref: c.ref, sameAs: like.ref, label: c.label, otherLabel: other.label, otherSource: sourceLabel(other.module), reason },
      });
    }

    for (const c of list) {
      const rise = c.rises[0];
      if (rise && rise.row.effective_date <= addDays(today, 90)) {
        const days = daysBetween(today, rise.row.effective_date);
        const up = rise.newPence > rise.oldPence;
        const perYear = yearlyPence(rise.newPence - rise.oldPence, c.frequency);
        out.push({
          id: `rise-${rise.row.id}`,
          kind: 'price-rise',
          severity: up && days <= 30 ? 'warning' : 'info',
          title: `${c.label} goes ${up ? 'up' : 'down'} on ${dayMonth(rise.row.effective_date, today)}`,
          detail: `${gbp(rise.oldPence)} → ${gbp(rise.newPence)} ${FREQUENCY_WORDS[c.frequency]}${perYear ? ` · about ${gbp(Math.abs(perYear))} ${up ? 'more' : 'less'} a year` : ''}`,
          url: costUrl(c),
          date: rise.row.effective_date,
        });
      }
      const noticeBy = noticeByOf(c);
      if (noticeBy && noticeBy >= today && noticeBy <= addDays(today, 45)) {
        const days = daysBetween(today, noticeBy);
        out.push({
          id: `notice-${c.ref}`,
          kind: 'notice-deadline',
          severity: days <= 14 ? 'warning' : 'info',
          title: `Last day to give notice on ${c.label}: ${dayMonth(noticeBy, today)}`,
          detail: `The contract ends on ${dayMonth(c.contractEnd!, today)} and needs ${c.noticeDays} days' notice — ${inDays(days)}.`,
          url: costUrl(c),
          date: noticeBy,
        });
      } else if (c.kind === 'payment' && c.contractEnd && !noticeBy && c.contractEnd >= today && c.contractEnd <= addDays(today, 60)) {
        out.push({
          id: `contract-${c.ref}`,
          kind: 'contract-ending',
          severity: 'info',
          title: `${c.label} contract ends on ${dayMonth(c.contractEnd, today)}`,
          detail: 'A good moment to check the price and look around before it rolls on.',
          url: costUrl(c),
          date: c.contractEnd,
        });
      }
      if (c.trialEnds && c.trialEnds >= today && c.trialEnds <= addDays(today, 14)) {
        out.push({
          id: `trial-${c.ref}`,
          kind: 'trial-ending',
          severity: 'warning',
          title: `Free trial of ${c.label} ends ${inDays(daysBetween(today, c.trialEnds))}`,
          detail: `Then it is ${gbp(c.pence)} ${FREQUENCY_WORDS[c.frequency]}. Cancel before ${dayMonth(c.trialEnds, today)} if you do not want it.`,
          url: '/money/subscriptions',
          date: c.trialEnds,
        });
      }
    }

    for (const cat of month.categories) {
      if (cat.limit === null || cat.limit <= 0) continue;
      // "Nearly used up" is about money really going out (bills and what was logged), never a plan or an
      // estimate held against the limit — the meal plan's food budget is not spending.
      const actual = cat.committed + cat.planned + cat.spent;
      if (cat.over) {
        out.push({
          id: `over-${cat.id}`,
          kind: 'over-budget',
          severity: 'warning',
          title: `${cat.name} is over budget`,
          detail: `${gbp(toPence(cat.used))} used of ${gbp(toPence(cat.limit))} this month — ${gbp(toPence(-cat.left!))} over.`,
          url: '/money/budget',
          date: null,
        });
      } else if (actual >= cat.limit * 0.9 && month.daysLeft > 3) {
        out.push({
          id: `nearly-${cat.id}`,
          kind: 'nearly-over-budget',
          severity: 'info',
          title: `${cat.name} is nearly used up`,
          detail: `${gbp(toPence(cat.limit - actual))} left of ${gbp(toPence(cat.limit))} with ${month.daysLeft} days of the month to go.`,
          url: '/money/budget',
          date: null,
        });
      }
    }
    if (month.totals.income > 0 && month.totals.left < 0) {
      out.push({
        id: 'overspent',
        kind: 'overspent',
        severity: 'warning',
        title: 'More is going out than coming in this month',
        detail: `Costs and spending come to ${gbp(toPence(month.totals.used))} against ${gbp(toPence(month.totals.income))} coming in.`,
        url: '/money/budget',
        date: null,
      });
    }

    for (const g of goals.list()) {
      if (g.status !== 'behind' && g.status !== 'overdue') continue;
      out.push({
        id: `goal-${g.id}`,
        kind: 'goal-behind',
        severity: 'info',
        title: g.status === 'overdue' ? `${g.emoji} ${g.name} has passed its target date` : `${g.emoji} ${g.name} is falling behind`,
        detail:
          g.status === 'overdue'
            ? `${gbp(toPence(g.remaining))} still to save. Move the date or top it up.`
            : `${gbp(toPence(g.saved))} saved; a steady pace would be at ${gbp(toPence(g.expectedByNow ?? 0))} by now. About ${gbp(toPence(g.neededPerMonth ?? 0))} a month gets there.`,
        url: `/money/goals/${g.id}`,
        date: g.targetDate,
      });
    }

    const stale = list.filter((c) => c.subscription && engine.view(c, list).reviewDue);
    if (stale.length) {
      const yearly = stale.reduce((sum, c) => sum + c.yearly, 0);
      out.push({
        id: 'review-due',
        kind: 'review-due',
        severity: 'info',
        title: stale.length === 1 ? `Is ${stale[0].label} still worth it?` : `${stale.length} subscriptions have not been looked at for a year`,
        detail: `${stale.length === 1 ? 'It costs' : 'Together they cost'} about ${gbp(yearly)} a year. A quick look takes a minute.`,
        url: '/money/subscriptions',
        date: null,
      });
    }

    const rank = (a: MoneyAlert) => (a.severity === 'warning' ? 0 : 1);
    return out.sort((a, b) => rank(a) - rank(b) || (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.title.localeCompare(b.title));
  }

  function summary(viewer?: Viewer): MoneySummary {
    const today = engine.today();
    const month = budget.month(undefined, viewer);
    const next = upcoming(30, viewer);
    // Seven days with today as the first, so a weekly payment is in it once.
    const week = addDays(today, 6);
    const within7 = next.items.filter((i) => i.date <= week);
    const goalList = goals.list();
    const pence = (items: MoneyUpcomingPayment[]) => items.reduce((sum, i) => sum + toPence(i.amount), 0);
    return {
      month: month.month,
      income: month.totals.income,
      used: month.totals.used,
      committed: month.totals.committed,
      estimated: month.totals.estimated,
      planned: month.totals.planned,
      allowance: month.totals.allowance,
      spent: month.totals.spent,
      left: month.totals.left,
      saved: toPounds(goalList.reduce((sum, g) => sum + toPence(g.saved), 0)),
      next7: { total: toPounds(pence(within7)), count: within7.length },
      next30: { total: next.total, count: next.items.length },
      nextPayments: next.items.slice(0, 5),
      alerts: alerts(month, viewer),
      setUp: month.totals.income > 0 || month.totals.used > 0 || goalList.length > 0 || engine.payments().length > 0 || engine.incomes().length > 0,
    };
  }

  const wholeNumber = (raw: string | undefined, fallback: number, min: number, max: number, name: string): number => {
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${name}: expected a whole number from ${min} to ${max}`);
    return n;
  };

  /**
   * Every dated payment Money counts in a window, routine monthly ones included, for the calendar's
   * optional "Bills" layer. (The household agenda only carries the rarer ones, so they do not crowd it out.)
   */
  function calendar(from: IsoDate, to: IsoDate, viewer?: Viewer): MoneyCalendarItem[] {
    const out: MoneyCalendarItem[] = [];
    const hidden = new Map<string, { date: IsoDate; pence: number; surprise: boolean }>();
    for (const c of engine.counted()) {
      if (!c.schedule.anchor) continue;
      const reach = reachOf(c.privateTo, c.costKind, viewer);
      if (reach === 'out') continue;
      for (const { date, pence } of paymentsOf(c, from, to)) {
        if (reach !== 'shown') {
          const key = `${date}|${reach}`;
          const day = hidden.get(key) ?? { date, pence: 0, surprise: reach === 'surprise' };
          day.pence += pence;
          hidden.set(key, day);
          continue;
        }
        out.push({
          date,
          ref: c.ref,
          label: c.label,
          amount: toPounds(pence),
          costKind: c.costKind,
          estimated: c.estimated,
          routine: c.frequency !== 'yearly' && c.frequency !== 'quarterly' && c.frequency !== 'one-off',
          url: `/money/costs/${encodeURIComponent(c.ref)}`,
        });
      }
    }
    for (const { date, pence, surprise } of hidden.values()) {
      out.push({ date, ref: surprise ? SURPRISE_REF : PRIVATE_REF, label: surprise ? SURPRISE_LABEL : PRIVATE_LABEL, amount: toPounds(pence), costKind: surprise ? 'committed' : 'allowance', estimated: false, routine: false, url: '/money/budget' });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount || a.label.localeCompare(b.label));
  }

  const viewerOf = (req: { auth: { memberId: string | null } | null }): Viewer => req.auth?.memberId ?? null;

  app.get('/api/money/upcoming', { config: { adult: true } }, async (req) => upcoming(wholeNumber((req.query as { days?: string }).days, 60, 1, 120, 'days'), viewerOf(req)));
  app.get('/api/money/subscriptions', { config: { adult: true } }, async (req) => subscriptions(viewerOf(req)));
  app.get('/api/money/contracts', { config: { adult: true } }, async (req) => contracts(viewerOf(req)));
  app.get('/api/money/running-costs', { config: { adult: true } }, async (req) => runningCosts(viewerOf(req)));
  app.get('/api/money/forecast', { config: { adult: true } }, async (req) => forecast(wholeNumber((req.query as { months?: string }).months, 12, 1, 24, 'months'), viewerOf(req)));
  app.get('/api/money/summary', { config: { adult: true } }, async (req) => summary(viewerOf(req)));
  app.get('/api/money/calendar', { config: { adult: true } }, async (req): Promise<MoneyCalendarItem[]> => {
    const q = req.query as { from?: string; to?: string };
    const from = q.from ?? engine.today();
    if (!isCalendarDay(from)) throw badRequest('from and to must be dates (YYYY-MM-DD), with to on or after from');
    const to = q.to ?? addDays(from, 42);
    if (!isCalendarDay(to) || to < from) throw badRequest('from and to must be dates (YYYY-MM-DD), with to on or after from');
    if (daysBetween(from, to) > 400) throw badRequest('That range is too long');
    return calendar(from, to, viewerOf(req));
  });

  return { upcoming, subscriptions, contracts, runningCosts, forecast, summary, calendar };
}
