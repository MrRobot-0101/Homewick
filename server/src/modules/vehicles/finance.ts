/** Finance agreements (PCP, HP, lease, loan): the payment schedule and what follows from it. Pure maths. */
import type { VehicleFinance, VehicleFinanceMileage, VehicleFinanceOption, IsoDate } from '@homewick/shared';
import { addMonths, dayInMonth, dayOfMonth, daysBetween, round2 } from './dates.js';

const gbp = (n: number): string => `£${Math.round(n).toLocaleString('en-GB')}`;

/**
 * Every monthly payment date. The first payment is the first `paymentDay` strictly after the start
 * date; the rest follow monthly on the same day (the 31st becomes the month's last day where needed).
 */
export function paymentDates(startDate: IsoDate, termMonths: number, paymentDay: number): IsoDate[] {
  const [y, m] = startDate.split('-').map(Number);
  let first = dayInMonth(y, m, paymentDay);
  if (first <= startDate) first = addMonths(`${startDate.slice(0, 7)}-01`, 1, paymentDay);
  const out: IsoDate[] = [];
  for (let i = 0; i < termMonths; i++) out.push(addMonths(`${first.slice(0, 7)}-01`, i, paymentDay));
  return out;
}

export interface Schedule {
  paymentsMade: number;
  paymentsRemaining: number;
  nextPaymentDate: IsoDate | null;
  firstPaymentDate: IsoDate;
  /** The last monthly payment. */
  endDate: IsoDate;
  daysToEnd: number;
  paidSoFar: number;
  remainingToPay: number;
  totalPayable: number;
}

export function schedule(f: Pick<VehicleFinance, 'type' | 'startDate' | 'termMonths' | 'monthlyPayment' | 'paymentDay' | 'deposit' | 'balloon'>, today: IsoDate): Schedule {
  const dates = paymentDates(f.startDate, f.termMonths, f.paymentDay);
  const made = dates.filter((d) => d <= today).length;
  const remaining = f.termMonths - made;
  const endDate = dates[dates.length - 1];
  return {
    paymentsMade: made,
    paymentsRemaining: remaining,
    nextPaymentDate: remaining > 0 ? dates[made] : null,
    firstPaymentDate: dates[0],
    endDate,
    daysToEnd: daysBetween(today, endDate),
    paidSoFar: round2((f.deposit ?? 0) + made * f.monthlyPayment),
    remainingToPay: round2(remaining * f.monthlyPayment),
    totalPayable: round2((f.deposit ?? 0) + f.termMonths * f.monthlyPayment + (f.type === 'pcp' ? (f.balloon ?? 0) : 0)),
  };
}

/**
 * The mileage allowance against where the odometer is heading.
 * `projectedAtEnd` is the likely odometer reading on the end date (null when it cannot be projected).
 */
export function allowance(
  f: Pick<VehicleFinance, 'startDate' | 'termMonths' | 'annualMileage' | 'excessPencePerMile' | 'startMiles'>,
  endDate: IsoDate,
  today: IsoDate,
  projectedAtEnd: number | null,
): VehicleFinanceMileage | null {
  if (!f.annualMileage) return null;
  const start = f.startMiles ?? 0;
  const total = (f.annualMileage * f.termMonths) / 12;
  const span = Math.max(1, daysBetween(f.startDate, endDate));
  const elapsed = Math.min(span, Math.max(0, daysBetween(f.startDate, today)));
  const excessMiles = projectedAtEnd === null ? null : Math.max(0, Math.round(projectedAtEnd - (start + total)));
  return {
    allowedAtEnd: Math.round(start + total),
    allowedByNow: Math.round(start + (total * elapsed) / span),
    projectedAtEnd: projectedAtEnd === null ? null : Math.round(projectedAtEnd),
    excessMiles,
    excessCharge: excessMiles === null || f.excessPencePerMile === null || f.excessPencePerMile === undefined ? null : round2((excessMiles * f.excessPencePerMile) / 100),
  };
}

/** Valuation minus the final payment: what would be left over towards the next car (negative = worth less than the final payment). */
export const equity = (currentValue: number | null, balloon: number | null): number | null => (currentValue === null || balloon === null ? null : round2(currentValue - balloon));

/** The three things you can do at the end of a PCP, in plain words. */
export function pcpOptions(balloon: number | null, currentValue: number | null, excess: VehicleFinanceMileage | null): VehicleFinanceOption[] {
  const eq = equity(currentValue, balloon);
  const final = balloon === null ? 'the final payment' : `the final payment of ${gbp(balloon)}`;
  const keep =
    eq === null
      ? `Pay ${final} and the car is yours outright. Worth it if the car is worth more than that, or you simply want to keep it.`
      : eq >= 0
        ? `Pay ${final} and the car is yours outright. At your valuation it would be worth about ${gbp(eq)} more than you pay.`
        : `Pay ${final} and the car is yours outright — but at your valuation that is about ${gbp(-eq)} more than the car is worth.`;
  const charge = excess?.excessCharge ? ` At the rate you are driving there could be an excess mileage charge of about ${gbp(excess.excessCharge)}.` : '';
  const handBack = `Give the car back and walk away with nothing more to pay, as long as it is in fair condition and within the agreed mileage.${charge}`;
  const px =
    eq === null
      ? 'A dealer settles the final payment and anything the car is worth above it goes towards your next one. Type in a valuation to see what that might be.'
      : eq > 0
        ? `A dealer settles the final payment and the rest — about ${gbp(eq)} at your valuation — goes towards your next car.`
        : 'A dealer settles the final payment as part of a new deal. At your valuation there would be nothing left over to put towards the next car.';
  return [
    { key: 'keep', title: 'Pay the final payment and keep it', body: keep },
    { key: 'hand-back', title: 'Hand it back', body: handBack },
    { key: 'part-exchange', title: 'Part-exchange it', body: px },
  ];
}

/** The one-line reminder text for a PCP ending. */
export function pcpReminderDetail(nickname: string, balloon: number | null, currentValue: number | null): string {
  const eq = equity(currentValue, balloon);
  const parts = [balloon === null ? `${nickname}: decide what to do` : `${nickname}: final payment ${gbp(balloon)}`, 'Pay it and keep the car, hand it back, or part-exchange'];
  if (eq !== null) parts.push(eq >= 0 ? `about ${gbp(eq)} equity at your valuation` : `worth about ${gbp(-eq)} less than the final payment`);
  return parts.join(' · ');
}

export { dayOfMonth };
