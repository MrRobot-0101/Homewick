/** How Plan my day writes days, times and prices: "Sat 19 Dec", the household's 12 or 24 hour choice, "£28 for four". */
import type { IsoDate, PlanMoney, PlanRequest, PlanSummary } from '@homewick/shared';
import { formatStored } from '../../../lib/storedDate';

/** "Sat 19 Dec". Never year-month-day. */
export function planDay(date: IsoDate): string {
  return formatStored(date, 'EEE d MMM');
}

/** "14:30", or "2:30 pm" when the household chose 12-hour times. */
export function clockLabel(hhmm: string, timeFormat: '12h' | '24h' = '24h'): string {
  if (timeFormat !== '12h' || !/^\d{2}:\d{2}$/.test(hhmm)) return hhmm;
  const h = Number(hhmm.slice(0, 2));
  return `${h % 12 === 0 ? 12 : h % 12}:${hhmm.slice(3)} ${h < 12 ? 'am' : 'pm'}`;
}

/** A plan title without its leading weekday ("Saturday: Aquarium" becomes "Aquarium"), since the day is shown beside it. */
export const titleWithoutDay = (title: string): string => title.replace(/^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day: /, '');

/**
 * The plan to offer under "Continue your plan": the most recently touched draft or shared plan that is not yet in the past.
 * The server only lists plans this person may open, so nothing here widens that.
 */
export function draftToContinue(plans: PlanSummary[], today: IsoDate): PlanSummary | null {
  return plans.filter((p) => (p.status === 'draft' || p.status === 'shared') && p.date >= today).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
}

/** Older Ember cards carry just "£28"; newer ones carry the whole phrase ("£28 for four", "About £28 for four", "Price not listed"). */
export const planTotalLabel = (total: string): string => (/^£[\d.,]+$/.test(total) ? `${total} for everyone` : total);

/** Everyone the plan prices: the people going plus guests. */
export const headCount = (r: Pick<PlanRequest, 'memberIds' | 'guests'>): number => r.memberIds.length + r.guests.adults + r.guests.children;

const NUMBER_WORDS = ['no one', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const poundsText = (minor: number) => `£${(minor / 100).toFixed(minor % 100 ? 2 : 0)}`;

/** The same wording the server gives Ember's cards: "£28 for four", "About £28 for four", "Price not listed", and what a part-known total leaves out. */
export function priceLabel(m: PlanMoney, people: number): string {
  const total = m.confirmedMinor + m.estimatedMinor;
  if (!(total > 0 || m.lines.some((l) => l.amountMinor !== null))) return 'Price not listed';
  if (total === 0 && !m.unknown.length && !m.estimatedMinor) return 'Free';
  let text = `${m.estimatedMinor ? 'About ' : ''}${poundsText(total)}${people > 0 ? ` for ${people <= 10 ? NUMBER_WORDS[people] : people}` : ''}`;
  if (m.unknown.length) {
    const shown = m.unknown.slice(0, 2).map((x) => x.replace(/^(Parking|Bus or train)/, (w) => w.toLowerCase()));
    text += `, not counting ${shown.join(' or ')}${m.unknown.length > 2 ? ` and ${m.unknown.length - 2} more` : ''}`;
  }
  return text;
}
