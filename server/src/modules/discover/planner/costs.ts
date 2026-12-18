/**
 * What a plan costs the whole party, in integer pence. Three kinds of figure, kept apart:
 *   - confirmed: a listed price from the source, multiplied out exactly;
 *   - estimate: our own arithmetic on assumptions (fuel per mile, a typical lunch, an adult price used for a child);
 *   - unknown: no figure (parking with no listed fee, bus fares, a place with no prices). Never counted as free.
 * A budget is only "within budget" when nothing is unknown and the total fits with room to spare.
 */
import type { PlanCostLine, PlanMoney } from '@homewick/shared';
import { KM_PER_MILE } from './travel.js';
import type { PlannerPlace } from './model.js';

export interface Party {
  adults: number;
  /** Ages of the children going (members with a birthday, guests with an age); -1 when not known. */
  childAges: number[];
}

export const partySize = (p: Party): number => p.adults + p.childAges.length;

export const pounds = (minor: number): string => {
  const whole = minor % 100 === 0;
  return `£${whole ? (minor / 100).toFixed(0) : (minor / 100).toFixed(2)}`;
};

const CHILD_MAX_AGE = 15;

/** Entry for one stop. `stopId` ties the lines to the stop. */
export function entryCost(place: PlannerPlace, party: Party, stopId: string | null): PlanCostLine[] {
  const checkedAt = place.prices[0]?.checkedAt ?? place.lastCheckedAt;
  const base = { stopId, evidenceUrl: place.evidenceUrl, checkedAt };
  if (place.kind === 'at-home') return [{ ...base, label: place.name, amountMinor: 0, status: 'free', basis: 'At home, with what you have' }];
  if (place.event?.priceIncluded) return [{ ...base, label: place.name, amountMinor: 0, status: 'free', basis: 'Included with admission' }];
  if (place.fee === 'free') return [{ ...base, label: place.name, amountMinor: 0, status: 'free', basis: 'Free entry' }];
  const gbp = place.prices.filter((p) => p.currency === 'GBP' && p.basis !== 'parking' && p.basis !== 'vehicle');
  if (!gbp.length) {
    const note = place.fee === 'donation' ? 'Donations welcome; no set price' : 'Price not listed';
    return [{ ...base, label: place.name, amountMinor: place.fee === 'donation' ? 0 : null, status: place.fee === 'donation' ? 'free' : 'unknown', basis: note }];
  }

  const group = gbp.find((p) => p.basis === 'group' && p.groupSize);
  const person = gbp.find((p) => p.basis === 'person');
  const adult = gbp.find((p) => p.basis === 'adult') ?? person;
  const child = gbp.find((p) => p.basis === 'child');
  const n = partySize(party);

  if (group) {
    const units = Math.ceil(n / group.groupSize!);
    const spare = units * group.groupSize! - n;
    const basis = `${n} ${n === 1 ? 'person' : 'people'}: tickets sold in ${group.groupSize === 2 ? 'pairs' : `groups of ${group.groupSize}`}, ${units} × ${pounds(group.amountMinor)}${spare ? ` (${spare} spare)` : ''}`;
    return [{ ...base, label: place.name, amountMinor: units * group.amountMinor, status: 'confirmed', basis }];
  }
  if (!adult) return [{ ...base, label: place.name, amountMinor: null, status: 'unknown', basis: 'Price not listed for this party' }];

  const lines: PlanCostLine[] = [];
  const children = party.childAges.filter((a) => a < 0 || a <= CHILD_MAX_AGE).length;
  const adults = n - children;
  if (adults > 0) lines.push({ ...base, label: `${place.name}: ${adults} ${adults === 1 ? 'adult' : 'adults'}`, amountMinor: adults * adult.amountMinor, status: 'confirmed', basis: `${adults} × ${pounds(adult.amountMinor)}` });
  if (children > 0) {
    if (child) lines.push({ ...base, label: `${place.name}: ${children} ${children === 1 ? 'child' : 'children'}`, amountMinor: children * child.amountMinor, status: 'confirmed', basis: `${children} × ${pounds(child.amountMinor)}` });
    else lines.push({ ...base, label: `${place.name}: ${children} ${children === 1 ? 'child' : 'children'}`, amountMinor: children * adult.amountMinor, status: 'estimate', basis: `No child price listed: ${children} × adult ${pounds(adult.amountMinor)}` });
  }
  return lines;
}

/** A meal stop: listed price per person is a typical spend, so it is an estimate. */
export function mealCost(place: PlannerPlace, party: Party, stopId: string): PlanCostLine {
  const person = place.prices.find((p) => p.currency === 'GBP' && (p.basis === 'person' || p.basis === 'adult'));
  const n = partySize(party);
  const base = { stopId, label: place.name, evidenceUrl: place.evidenceUrl, checkedAt: person?.checkedAt ?? place.lastCheckedAt };
  if (!person) return { ...base, amountMinor: null, status: 'unknown', basis: 'Menu prices not listed' };
  return { ...base, amountMinor: n * person.amountMinor, status: 'estimate', basis: `About ${pounds(person.amountMinor)} each × ${n}` };
}

/** Parking for one car at a stop, when the party drives. */
export function parkingCost(place: PlannerPlace, stopId: string): PlanCostLine | null {
  const base = { stopId, label: `Parking at ${place.name}`, evidenceUrl: place.evidenceUrl, checkedAt: place.lastCheckedAt };
  if (place.parking.available === false) return null;
  const fee = place.prices.find((p) => p.basis === 'parking' && p.currency === 'GBP');
  if (fee) return { ...base, amountMinor: fee.amountMinor, status: 'confirmed', basis: `${pounds(fee.amountMinor)} for the day` };
  if (place.parking.available === null) return { ...base, amountMinor: null, status: 'unknown', basis: 'Parking not known: check nearby car parks' };
  return { ...base, amountMinor: null, status: 'unknown', basis: 'Parking available; charge not listed' };
}

/** Fuel or charging, both ways, from the household's pence-per-mile figure. */
export function fuelCost(totalKm: number, pencePerMile: number): PlanCostLine {
  const miles = totalKm / KM_PER_MILE;
  return {
    label: 'Fuel or charging',
    amountMinor: Math.round(miles * pencePerMile),
    status: 'estimate',
    basis: `About ${Math.round(miles)} miles at ${pencePerMile}p a mile (estimate)`,
    stopId: null,
    evidenceUrl: null,
    checkedAt: null,
  };
}

export function faresCost(party: Party): PlanCostLine {
  return { label: 'Bus or train fares', amountMinor: null, status: 'unknown', basis: `Fares for ${partySize(party)} not known: check with the operator`, stopId: null, evidenceUrl: null, checkedAt: null };
}

/** Totals and the budget verdict. */
export function summarise(lines: PlanCostLine[], budgetMinor: number | null): PlanMoney {
  let confirmed = 0;
  let estimated = 0;
  const unknown: string[] = [];
  for (const l of lines) {
    if (l.status === 'unknown' || l.amountMinor === null) unknown.push(l.label);
    else if (l.status === 'estimate') estimated += l.amountMinor;
    else confirmed += l.amountMinor;
  }
  let withinBudget: PlanMoney['withinBudget'] = null;
  if (budgetMinor !== null) {
    const total = confirmed + estimated;
    if (total > budgetMinor) withinBudget = 'no';
    else if (unknown.length) withinBudget = 'uncertain';
    // Estimates within 10% of the cap are too close to promise.
    else if (estimated > 0 && total > budgetMinor * 0.9) withinBudget = 'uncertain';
    else withinBudget = 'yes';
  }
  return { currency: 'GBP', confirmedMinor: confirmed, estimatedMinor: estimated, unknown, lines, withinBudget };
}

export function moneySentence(m: PlanMoney, budgetMinor: number | null): string {
  const total = m.confirmedMinor + m.estimatedMinor;
  const parts = [`${pounds(total)}${m.estimatedMinor ? ' including estimates' : ''}`];
  if (m.unknown.length) parts.push(`plus ${m.unknown.length === 1 ? 'one cost' : `${m.unknown.length} costs`} not known`);
  if (budgetMinor !== null) {
    if (m.withinBudget === 'yes') parts.push(`within your ${pounds(budgetMinor)}`);
    else if (m.withinBudget === 'uncertain') parts.push(`may fit your ${pounds(budgetMinor)}: check the unknowns`);
    else parts.push(`over your ${pounds(budgetMinor)}`);
  }
  return parts.join(', ');
}

const NUMBER_WORDS = ['no one', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/**
 * How a plan's price is worded for people (and for Ember, which may only repeat it): "£28 for four" when every figure
 * is listed, "About £28 for four" when estimates are in it, "Price not listed" when nothing is known, and, when only
 * part of the day has a figure, what that figure leaves out ("£28 for four, not counting parking at Beach car park").
 */
/**
 * `unnamed`: names that must not appear in the words (places whose listings may not be given to an AI model or read
 * aloud); "parking at <name>" then reads "parking at one stop".
 */
export function priceWords(m: PlanMoney, people: number, unnamed: readonly string[] = []): { text: string; excluded: string[] } {
  const total = m.confirmedMinor + m.estimatedMinor;
  const hide = unnamed.filter((n) => n.length > 0);
  const excluded = m.unknown.slice(0, 20).map((x) => hide.reduce((t, n) => t.split(n).join('one stop'), x));
  const known = total > 0 || m.lines.some((l) => l.amountMinor !== null);
  if (!known) return { text: 'Price not listed', excluded };
  const who = people > 0 ? ` for ${people <= 10 ? NUMBER_WORDS[people] : people}` : '';
  if (total === 0 && !excluded.length && !m.estimatedMinor) return { text: 'Free', excluded };
  let text = `${m.estimatedMinor ? 'About ' : ''}${pounds(total)}${who}`;
  if (excluded.length) {
    const shown = excluded.slice(0, 2).map((x) => x.replace(/^(Parking|Bus or train)/, (w) => w.toLowerCase()));
    text += `, not counting ${shown.join(' or ')}${excluded.length > 2 ? ` and ${excluded.length - 2} more` : ''}`;
  }
  return { text, excluded };
}
