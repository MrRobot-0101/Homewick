/** Money maths for shared costs, in whole pence so nothing drifts. Pure: no React, no network. */
import { parseTypedNumber } from '../../lib/typedNumber';

export const toPence = (pounds: number): number => Math.round(pounds * 100);
export const toPounds = (pence: number): number => pence / 100;

/** "12", "12.5", "12,50", "£1,200.50" → pounds. Null when blank, NaN when it is not a sum of money. */
export function parsePounds(text: string): number | null {
  const n = parseTypedNumber(text);
  if (n === null) return null;
  // Not below nothing, and no more than pounds and pence.
  return n >= 0 && Math.round(n * 100) / 100 === n ? n : Number.NaN;
}

/**
 * Split a total evenly between people. Leftover pennies go to the first people, one each:
 * £100 between 3 is £33.34, £33.33, £33.33.
 */
export function equalShares(totalPence: number, people: number): number[] {
  if (people <= 0) return [];
  const base = Math.floor(totalPence / people);
  const extra = totalPence - base * people;
  return Array.from({ length: people }, (_, i) => base + (i < extra ? 1 : 0));
}

/** £ amount with pence always shown: "£33.34". */
export function poundsText(pence: number): string {
  const sign = pence < 0 ? '−' : '';
  return `${sign}£${(Math.abs(pence) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "£120" or "£120.50": pence only when there are some. */
export function poundsShort(pence: number): string {
  const whole = pence % 100 === 0;
  const sign = pence < 0 ? '−' : '';
  return `${sign}£${(Math.abs(pence) / 100).toLocaleString('en-GB', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** For a custom split: how far the amounts are from the total. Positive: still to share. Negative: too much. */
export function customGap(totalPence: number, amountsPence: number[]): number {
  return totalPence - amountsPence.reduce((a, b) => a + b, 0);
}

/** The words under a custom split: "£20.00 left to share" / "£5.00 too much" / null when it adds up. */
export function gapText(gapPence: number): string | null {
  if (gapPence === 0) return null;
  return gapPence > 0 ? `${poundsText(gapPence)} left to share` : `${poundsText(-gapPence)} too much`;
}

/** "£120 of £480 paid · £360 to go". */
export function paidSummary(paidPence: number, totalPence: number): string {
  const togo = totalPence - paidPence;
  return togo <= 0 ? `All ${poundsShort(totalPence)} paid` : `${poundsShort(paidPence)} of ${poundsShort(totalPence)} paid · ${poundsShort(togo)} to go`;
}
