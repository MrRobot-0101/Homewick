/**
 * Standard repayment-mortgage arithmetic, with monthly compounding. Pure functions, no clock,
 * no database. These are estimates: lenders charge interest daily and round in their own ways,
 * so their figures will differ by a few pounds.
 */
import type { HouseAllowanceYear, HouseFixStage, IsoDate } from '@homewick/shared';
import { addMonths, daysBetween } from './common.js';

/** Monthly interest rate as a fraction, from an annual percentage. */
const monthlyRate = (annualRatePct: number): number => annualRatePct / 1200;

/** The level monthly payment that clears `principal` over `months` at `annualRatePct`. */
export function monthlyPayment(principal: number, annualRatePct: number, months: number): number {
  if (principal <= 0 || months <= 0) return 0;
  const r = monthlyRate(annualRatePct);
  if (r === 0) return principal / months;
  return (principal * r) / (1 - Math.pow(1 + r, -months));
}

/** Interest for one month on a balance (what an interest-only mortgage costs each month). */
export const monthlyInterest = (balance: number, annualRatePct: number): number => balance * monthlyRate(annualRatePct);

/** Run `months` monthly payments: what is still owed and the interest paid on the way. */
export function amortise(balance: number, annualRatePct: number, payment: number, months: number): { balance: number; interest: number } {
  const r = monthlyRate(annualRatePct);
  let owed = balance;
  let interest = 0;
  for (let i = 0; i < months && owed > 0.005; i++) {
    const charge = owed * r;
    interest += charge;
    owed = Math.max(0, owed + charge - payment);
  }
  return { balance: owed, interest };
}

const CLEARED = 1;

/**
 * How long a balance takes to clear at a fixed payment, and the interest paid in total.
 * Null when the payment does not even cover the interest (it would never clear).
 */
export function payoff(balance: number, annualRatePct: number, payment: number, maxMonths = 1200): { months: number; interest: number } | null {
  if (balance <= 0) return { months: 0, interest: 0 };
  const r = monthlyRate(annualRatePct);
  if (payment <= balance * r + 0.005) return null;
  let owed = balance;
  let interest = 0;
  let months = 0;
  // Under a pound left counts as cleared: a payment rounded to the penny otherwise leaves a few
  // pence over and the answer comes out a month long.
  while (owed > CLEARED && months < maxMonths) {
    const charge = owed * r;
    interest += charge;
    owed = owed + charge - payment;
    months++;
  }
  return owed > CLEARED ? null : { months, interest };
}

/** Loan-to-value, per cent, to one decimal place. */
export function loanToValue(balance: number | null, propertyValue: number | null): number | null {
  if (balance === null || !propertyValue || propertyValue <= 0) return null;
  return Math.round((balance / propertyValue) * 1000) / 10;
}

/** About six months: when most lenders will let you reserve the next rate. */
export const FIX_WINDOW_DAYS = 183;
export const FIX_SOON_DAYS = 60;

export function fixStage(fixedEnds: IsoDate | null, today: IsoDate): { stage: HouseFixStage; daysLeft: number | null } {
  if (!fixedEnds) return { stage: 'none', daysLeft: null };
  const daysLeft = daysBetween(today, fixedEnds);
  return { stage: daysLeft < 0 ? 'ended' : daysLeft <= FIX_SOON_DAYS ? 'soon' : daysLeft <= FIX_WINDOW_DAYS ? 'window' : 'ok', daysLeft };
}

/**
 * The overpayment allowance year that contains `today`: from 1 January, or from the anniversary
 * of the mortgage starting (when that is how the lender counts it and the start date is known).
 */
export function allowanceYear(kind: HouseAllowanceYear, startDate: IsoDate | null, today: IsoDate): { start: IsoDate; end: IsoDate } {
  const year = Number(today.slice(0, 4));
  if (kind === 'anniversary' && startDate && startDate <= today) {
    // Every year is counted from the original start date, never from the year before: a mortgage
    // begun on 29 February has years starting 28 Feb, 28 Feb, 28 Feb, 29 Feb, and each one ends
    // the day before the next begins, so no day falls between two years.
    let n = year - Number(startDate.slice(0, 4));
    if (addMonths(startDate, n * 12) > today) n -= 1;
    return { start: addMonths(startDate, n * 12), end: addDaysIso(addMonths(startDate, (n + 1) * 12), -1) };
  }
  return { start: `${year}-01-01`, end: `${year}-12-31` };
}

function addDaysIso(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/* ───────────────────────────── Homewick's balance estimate ───────────────────────────── */

export interface BalanceEstimateInput {
  /** The lender's last figure (or the original loan on the day the mortgage started). Taken as the balance at the end of that day. */
  start: { date: IsoDate; balance: number };
  /** Annual rate, per cent. */
  rate: number;
  /** After the fixed deal ends, the rate it moves to (when known). */
  fixedEnds: IsoDate | null;
  followOnRate: number | null;
  repayment: 'repayment' | 'interest-only';
  /** The family's monthly payment; null = work out the level payment (repayment) or the interest (interest-only). */
  monthlyPayment: number | null;
  /** Day of the month the payment goes out, 1–31 (clamped to short months). */
  paymentDay: number;
  termEnds: IsoDate | null;
  /** Regular payments ticked off as paid: one in a month replaces the assumed payment for that month. */
  payments: { date: IsoDate; amount: number }[];
  overpayments: { date: IsoDate; amount: number }[];
  today: IsoDate;
}

export interface BalanceEstimate {
  balance: number;
  /** Monthly payments counted since the start, and how many of those were ticked off rather than assumed. */
  months: number;
  logged: number;
  /** Overpayments taken off since the start. */
  overpaid: number;
  interest: number;
}

const monthOf = (date: IsoDate) => date.slice(0, 7);

/**
 * What is owed today, worked out by Homewick: from the lender's last figure, one month at a time — interest
 * on what is owed (monthly compounding), then that month's payment (the one ticked off as paid, else the
 * usual one) — with overpayments taken off on the day they were made. Null when it cannot be worked out
 * (a repayment mortgage with no payment and no end date). An estimate: lenders charge interest daily.
 */
export function estimateBalance(i: BalanceEstimateInput): BalanceEstimate | null {
  let owed = i.start.balance;
  let interest = 0;
  let overpaid = 0;
  let months = 0;
  let logged = 0;
  const paid = new Map<string, number>();
  for (const p of i.payments) if (p.date > i.start.date) paid.set(monthOf(p.date), (paid.get(monthOf(p.date)) ?? 0) + p.amount);
  const extras = i.overpayments.filter((o) => o.date > i.start.date && o.date <= i.today).sort((a, b) => a.date.localeCompare(b.date));
  let next = 0;
  const takeOverpaymentsUpTo = (date: IsoDate) => {
    while (next < extras.length && extras[next].date <= date) {
      const amount = Math.min(owed, extras[next].amount);
      owed -= amount;
      overpaid += amount;
      next++;
    }
  };

  // The first payment after the start, then each month after it.
  let n = 0;
  const firstMonth = `${i.start.date.slice(0, 7)}-01`;
  for (let guard = 0; guard < 1_300; guard++) {
    const monthStart = addMonths(firstMonth, n++);
    const last = new Date(Date.UTC(Number(monthStart.slice(0, 4)), Number(monthStart.slice(5, 7)), 0)).getUTCDate();
    const due = `${monthStart.slice(0, 8)}${String(Math.min(i.paymentDay, last)).padStart(2, '0')}`;
    if (due <= i.start.date) continue;
    if (due > i.today) break;
    if (i.termEnds && due > i.termEnds) break;
    takeOverpaymentsUpTo(due);
    if (owed <= 0.005) break;
    const rate = i.fixedEnds && due > i.fixedEnds && i.followOnRate !== null ? i.followOnRate : i.rate;
    const charge = monthlyInterest(owed, rate);
    let payment = paid.get(monthOf(due));
    if (payment !== undefined) logged++;
    else if (i.monthlyPayment !== null) payment = i.monthlyPayment;
    else if (i.repayment === 'interest-only') payment = charge;
    else if (i.termEnds) payment = monthlyPayment(owed, rate, Math.max(1, monthsLeftFrom(due, i.termEnds)));
    else return null;
    interest += charge;
    owed = Math.max(0, owed + charge - payment);
    months++;
  }
  takeOverpaymentsUpTo(i.today);
  const round2 = (x: number) => Math.round(x * 100) / 100;
  return { balance: round2(owed), months, logged, overpaid: round2(overpaid), interest: round2(interest) };
}

/** Payments still to make after `from`, up to and including `to` (whole months, at least 1 when `to` is later). */
function monthsLeftFrom(from: IsoDate, to: IsoDate): number {
  if (to <= from) return 0;
  const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + (Number(to.slice(5, 7)) - Number(from.slice(5, 7)));
  return Math.max(1, months + 1);
}

/**
 * A warning about this year's overpayments against the allowance, or null when all is well.
 * `limit` null with overpayments made = the allowance is not known.
 */
export function allowanceWarning(limit: number | null, used: number, pct: number | null): string | null {
  const gbp = (n: number) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(Math.round(n * 100) / 100) ? 0 : 2, maximumFractionDigits: 2 })}`;
  if (limit === null) {
    return used > 0 && pct === null
      ? 'Homewick does not know your overpayment allowance. Most lenders allow about 10% of the balance a year without a charge: add yours to be warned before you go over.'
      : null;
  }
  if (used > limit + 0.005) return `This year's overpayments (${gbp(used)}) are ${gbp(used - limit)} over the ${gbp(limit)} allowance. Your lender may charge an early repayment charge on the extra — check with them.`;
  if (limit > 0 && used >= limit * 0.9) return `Only ${gbp(limit - used)} of this year's ${gbp(limit)} overpayment allowance is left.`;
  return null;
}
