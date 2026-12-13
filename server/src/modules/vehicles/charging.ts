/**
 * Charging costs and the cheapest time to charge. Pure maths over instants (UTC milliseconds), so
 * windows that cross midnight and nights when the clocks change need no special cases: prices are
 * laid out along the real timeline and wall-clock times are only used to place the tariff's
 * boundaries and to label the answer.
 */
import type { ChargePlan, VehicleChargingState, ChargePriceSlot, ChargingTariffMode } from '@homewick/shared';
import { addDays, localDate, localTime, zonedToUtc } from '../../core/util.js';
import { round1, round2 } from './dates.js';

/** Share of the electricity drawn from the wall that ends up in the battery. */
export const CHARGE_EFFICIENCY = 0.9;
/** When the battery level is not known, plan for a top-up from here to the target. */
export const TYPICAL_START_PERCENT = 30;

const HOUR = 3_600_000;

export interface AgileRate {
  /** UTC ms. */
  from: number;
  to: number;
  /** Pence per kWh inc. VAT. */
  rate: number;
}

export interface Tariff {
  mode: ChargingTariffMode;
  /** Pence per kWh. */
  standardRate: number | null;
  offPeakStart: string;
  offPeakEnd: string;
  offPeakRate: number | null;
  /** An optional dearer peak window (time-of-use tariffs), used with the overnight set-up. */
  peakStart?: string;
  peakEnd?: string;
  peakRate?: number | null;
  agile: AgileRate[];
}

export interface Segment {
  start: number;
  end: number;
  rate: number;
  estimated: boolean;
}

/** The off-peak stretches (as instants) that touch [from, to). A window whose end is not after its start runs into the next day. */
export function offPeakIntervals(tz: string, start: string, end: string, from: number, to: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  if (start === end) return out;
  const last = localDate(tz, new Date(to));
  for (let day = addDays(localDate(tz, new Date(from)), -1); day <= last; day = addDays(day, 1)) {
    const s = zonedToUtc(tz, day, start).getTime();
    const e = zonedToUtc(tz, end > start ? day : addDays(day, 1), end).getTime();
    if (e > from && s < to && e > s) out.push({ start: s, end: e });
  }
  return out;
}

/**
 * The price along [from, to) as back-to-back segments, or null when the tariff does not have
 * enough in it to price anything. Half-hourly prices that are not published yet are stood in for
 * by the standard rate (or, failing that, the average of the known half-hours) and marked estimated.
 */
export function buildSegments(tariff: Tariff, tz: string, from: number, to: number): Segment[] | null {
  if (to <= from) return [];
  if (tariff.mode === 'overnight' && tariff.offPeakRate !== null && tariff.standardRate !== null) {
    const cheap = offPeakIntervals(tz, tariff.offPeakStart, tariff.offPeakEnd, from, to);
    // A dearer peak (16:00–19:00, say) where the tariff has one. The cheap hours win where the two overlap.
    const peakRate = tariff.peakRate ?? null;
    const peak = peakRate !== null && tariff.peakStart && tariff.peakEnd ? offPeakIntervals(tz, tariff.peakStart, tariff.peakEnd, from, to) : [];
    const cuts = new Set<number>([from, to]);
    for (const c of [...cheap, ...peak]) for (const t of [c.start, c.end]) if (t > from && t < to) cuts.add(t);
    const points = [...cuts].sort((a, b) => a - b);
    const out: Segment[] = [];
    for (let i = 0; i < points.length - 1; i++) {
      const mid = (points[i] + points[i + 1]) / 2;
      const inCheap = cheap.some((c) => mid >= c.start && mid < c.end);
      const inPeak = !inCheap && peak.some((c) => mid >= c.start && mid < c.end);
      out.push({ start: points[i], end: points[i + 1], rate: inCheap ? tariff.offPeakRate : inPeak ? peakRate! : tariff.standardRate, estimated: false });
    }
    // Back-to-back stretches at the same price are one stretch.
    return out.reduce<Segment[]>((acc, s) => {
      const last = acc[acc.length - 1];
      if (last && last.end === s.start && last.rate === s.rate && last.estimated === s.estimated) last.end = s.end;
      else acc.push({ ...s });
      return acc;
    }, []);
  }
  if (tariff.mode === 'agile') {
    const known = tariff.agile.filter((r) => r.to > from && r.from < to && r.to > r.from).sort((a, b) => a.from - b.from);
    const average = tariff.agile.length ? tariff.agile.reduce((sum, r) => sum + r.rate, 0) / tariff.agile.length : null;
    const standIn = tariff.standardRate ?? average;
    if (!known.length && standIn === null) return null;
    const out: Segment[] = [];
    let cursor = from;
    const gap = (until: number) => {
      if (until > cursor && standIn !== null) out.push({ start: cursor, end: until, rate: standIn, estimated: true });
      cursor = Math.max(cursor, until);
    };
    for (const r of known) {
      if (r.from > cursor) gap(r.from);
      const start = Math.max(cursor, r.from);
      const end = Math.min(to, r.to);
      if (end > start) {
        out.push({ start, end, rate: r.rate, estimated: false });
        cursor = end;
      }
    }
    gap(to);
    return out;
  }
  // Standard (and an overnight or half-hourly set-up that is not filled in yet): one price all day.
  if (tariff.standardRate === null) return null;
  return [{ start: from, end: to, rate: tariff.standardRate, estimated: false }];
}

/** Pounds to run a charger of `kw` from `start` to `end`. Beyond the last segment the last price carries on. */
export function costOf(segments: Segment[], kw: number, start: number, end: number): { cost: number; estimated: boolean } {
  let pence = 0;
  let estimated = false;
  let covered = start;
  for (const s of segments) {
    const lo = Math.max(start, s.start);
    const hi = Math.min(end, s.end);
    if (hi <= lo) continue;
    pence += ((hi - lo) / HOUR) * kw * s.rate;
    if (s.estimated) estimated = true;
    covered = Math.max(covered, hi);
  }
  const lastSeg = segments[segments.length - 1];
  if (lastSeg && end > covered) {
    pence += ((end - Math.max(covered, lastSeg.end)) / HOUR) * kw * lastSeg.rate;
    estimated = true;
  }
  return { cost: pence / 100, estimated };
}

export interface Window {
  start: number;
  end: number;
  /** Pounds. */
  cost: number;
  estimated: boolean;
  /** It cannot finish by the deadline even starting at once. */
  late: boolean;
}

/**
 * The cheapest unbroken stretch of `hours` between `earliest` and `deadline`.
 * With prices that only change at segment edges, the best start always lines up a window edge
 * with a segment edge, so only those starts need trying. Ties go to the earliest start.
 */
export function cheapestWindow(segments: Segment[], kw: number, hours: number, earliest: number, deadline: number): Window | null {
  if (!segments.length || !(hours > 0) || !(kw > 0)) return null;
  const length = Math.round(hours * HOUR);
  const latestStart = deadline - length;
  if (latestStart < earliest) {
    const { cost, estimated } = costOf(segments, kw, earliest, earliest + length);
    return { start: earliest, end: earliest + length, cost, estimated, late: true };
  }
  const starts = new Set<number>([earliest, latestStart]);
  for (const s of segments) {
    for (const t of [s.start, s.end - length, s.end, s.start - length]) if (t >= earliest && t <= latestStart) starts.add(t);
  }
  let best: Window | null = null;
  for (const start of [...starts].sort((a, b) => a - b)) {
    const { cost, estimated } = costOf(segments, kw, start, start + length);
    if (!best || cost < best.cost - 1e-9) best = { start, end: start + length, cost, estimated, late: false };
  }
  return best;
}

/** Electricity drawn from the wall to lift the battery from one percentage to another, kWh. `efficiency` is the share that reaches the battery. */
export const energyNeeded = (batteryKwh: number, fromPercent: number, toPercent: number, efficiency = CHARGE_EFFICIENCY): number =>
  Math.max(0, ((toPercent - fromPercent) / 100) * batteryKwh) / efficiency;

/** Charging losses as a percentage → the share that reaches the battery (10% lost → 0.9). */
export const efficiencyFromLoss = (lossPercent: number | null | undefined): number =>
  lossPercent === null || lossPercent === undefined || !Number.isFinite(lossPercent) ? CHARGE_EFFICIENCY : Math.min(1, Math.max(0.5, 1 - lossPercent / 100));

/** The next time the clock reads `readyBy` in the household, as an instant. */
export function nextReadyBy(tz: string, now: number, readyBy: string): number {
  const today = localDate(tz, new Date(now));
  const t = zonedToUtc(tz, today, readyBy).getTime();
  return t > now ? t : zonedToUtc(tz, addDays(today, 1), readyBy).getTime();
}

export const money = (pounds: number): string => `£${pounds.toFixed(2)}`;

/**
 * A cost in a sentence: "about £1.84". Half-hourly prices can go below zero, when the supplier
 * pays you to use electricity — that reads "you'd be paid about 42p", never "£-0.42".
 */
export function costPhrase(pounds: number): string {
  if (pounds > -0.005) return `about ${money(Math.max(0, pounds))}`;
  const back = Math.abs(pounds);
  return `you'd be paid about ${back < 1 ? `${Math.round(back * 100)}p` : money(back)}`;
}

/** "3h 20m" / "45m" */
export function duration(hours: number): string {
  const mins = Math.max(1, Math.round(hours * 60));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export interface PlanInput {
  vehicleId: string;
  /** What to call the car in sentences. */
  name: string;
  plugIn: boolean;
  batteryKwh: number | null;
  chargerKw: number;
  /** Null when not known (or too old to trust). */
  currentPercent: number | null;
  targetPercent: number;
  readyBy: string;
  charging: VehicleChargingState;
  tariff: Tariff;
  tz: string;
  now: number;
  /** Share of the electricity that reaches the battery (default 0.9: a tenth lost). */
  efficiency?: number;
}

const empty = (i: PlanInput, status: ChargePlan['status'], headline: string, detail: string | null = null): ChargePlan => ({
  vehicleId: i.vehicleId,
  status,
  headline,
  detail,
  currentPercent: i.currentPercent,
  targetPercent: i.targetPercent,
  energyKwh: 0,
  hours: 0,
  readyBy: null,
  window: null,
  costNow: null,
  saving: null,
  finishesLate: false,
  pricesEstimated: false,
  flatRate: false,
});

/** Work out when to charge. Never throws; says plainly when it cannot tell. */
export function planCharge(i: PlanInput): ChargePlan {
  if (!i.plugIn || !i.batteryKwh || !(i.chargerKw > 0)) {
    return empty(i, 'not-plug-in', i.plugIn ? 'Add the battery size to see charging times and costs' : 'This car does not plug in');
  }
  const known = i.currentPercent !== null;
  const from = known ? i.currentPercent! : Math.min(TYPICAL_START_PERCENT, i.targetPercent);
  if (known && from >= i.targetPercent) {
    return empty(i, 'no-need', `No need to charge — the battery is at ${Math.round(from)}%`, `Your usual target is ${i.targetPercent}%.`);
  }
  const energy = energyNeeded(i.batteryKwh, from, i.targetPercent, i.efficiency);
  const hours = energy / i.chargerKw;

  // Ready by the next 07:00 — unless that is so close that the charge could not fit, in which case mean tomorrow's.
  let deadline = nextReadyBy(i.tz, i.now, i.readyBy);
  if (deadline - i.now < hours * HOUR && deadline - i.now < 2 * HOUR) deadline = nextReadyBy(i.tz, deadline, i.readyBy);

  const horizon = Math.max(deadline, i.now + hours * HOUR);
  const segments = buildSegments(i.tariff, i.tz, i.now, horizon);
  const best = segments ? cheapestWindow(segments, i.chargerKw, hours, i.now, deadline) : null;
  if (!segments || !best) {
    return {
      ...empty(i, 'no-prices', `About ${duration(hours)} on the charger to reach ${i.targetPercent}%`, 'Add what you pay for electricity to see what it costs and the cheapest time to charge.'),
      energyKwh: round1(energy),
      hours: round2(hours),
      readyBy: new Date(deadline).toISOString(),
    };
  }
  const now = costOf(segments, i.chargerKw, i.now, i.now + hours * HOUR);
  const flat = segments.every((s) => Math.abs(s.rate - segments[0].rate) < 1e-9);
  const saving = Math.max(0, round2(now.cost - best.cost));
  const startLabel = localTime(i.tz, new Date(best.start));
  const endLabel = localTime(i.tz, new Date(best.end));
  const cost = round2(best.cost);
  const startsNow = best.start - i.now < 20 * 60_000;
  const startHour = Number(startLabel.slice(0, 2));
  const sameDay = localDate(i.tz, new Date(best.start)) === localDate(i.tz, new Date(i.now));
  const when = sameDay && startHour >= 6 && startHour < 17 ? 'today' : 'tonight';

  // Any stretch before the deadline priced with a stand-in makes the whole answer provisional: the
  // real prices, once out, may well put the cheapest time somewhere else.
  const standIn = segments.some((s) => s.estimated && s.start < deadline);
  const pricesEstimated = best.estimated || standIn;
  const somePublished = segments.some((s) => !s.estimated);
  const about = costPhrase(cost);

  let headline: string;
  if (i.charging === 'charging') {
    headline = flat ? `Charging now — about ${duration(hours)} to reach ${i.targetPercent}%, ${about}` : `Charging now. Cheapest time: ${startLabel}–${endLabel}, ${about}`;
  } else if (best.late) {
    headline = `Plug in now — it needs about ${duration(hours)}, so it will be ready around ${endLabel} (${about})`;
  } else if (flat) {
    const start = i.charging === 'plugged-in' ? 'Plugged in' : 'Plug in whenever suits';
    headline = cost < 0 ? `${start} — about ${duration(hours)} to reach ${i.targetPercent}%, ${about}` : `${start} — about ${duration(hours)} and ${money(cost)} to reach ${i.targetPercent}%`;
  } else if (startsNow) {
    headline = `${i.charging === 'plugged-in' ? 'Plugged in.' : 'Plug in now.'} Cheapest: now until ${endLabel}, ${about}`;
  } else {
    headline = `${i.charging === 'plugged-in' ? 'Plugged in.' : `Plug in ${when}.`} Cheapest: ${startLabel}–${endLabel}, ${about}`;
  }
  // Said up front, not just in the small print — but only when some prices are in (with none at all, the page explains why).
  if (pricesEstimated && somePublished && !flat && !best.late) headline += ' so far — prices for later tonight are not out yet';

  const bits: string[] = [];
  bits.push(known ? `${Math.round(from)}% to ${i.targetPercent}% is about ${round1(energy)} kWh` : `Battery level not known, so this is a typical top-up (${from}% to ${i.targetPercent}%, about ${round1(energy)} kWh)`);
  if (!flat && saving >= 0.01 && !best.late) bits.push(`saves about ${money(saving)} compared with charging straight away`);
  if (pricesEstimated) bits.push("some of tonight's prices are not out yet (they are published after 4pm), so this may change");

  return {
    vehicleId: i.vehicleId,
    status: known ? 'plan' : 'typical',
    headline,
    detail: `${bits.join(' · ')}.`,
    currentPercent: i.currentPercent,
    targetPercent: i.targetPercent,
    energyKwh: round1(energy),
    hours: round2(hours),
    readyBy: new Date(deadline).toISOString(),
    window: {
      start: new Date(best.start).toISOString(),
      end: new Date(best.end).toISOString(),
      startLabel,
      endLabel,
      cost,
      averageRate: energy > 0 ? round2((best.cost * 100) / energy) : 0,
    },
    costNow: round2(now.cost),
    saving,
    finishesLate: best.late,
    pricesEstimated,
    flatRate: flat,
  };
}

/**
 * The pence per kWh a planned home charge usually gets: the standard rate, the off-peak rate, or
 * the average of the cheapest four hours in the half-hourly prices to hand. Never below zero: a
 * night of negative prices is a one-off, not what a charge usually costs.
 */
export function typicalHomeRate(tariff: Tariff): number | null {
  if (tariff.mode === 'overnight' && tariff.offPeakRate !== null) return tariff.offPeakRate;
  if (tariff.mode === 'agile' && tariff.agile.length >= 8) {
    const cheapest = [...tariff.agile].sort((a, b) => a.rate - b.rate).slice(0, 8);
    return Math.max(0, round2(cheapest.reduce((sum, r) => sum + r.rate, 0) / cheapest.length));
  }
  return tariff.standardRate;
}

/** Pence per mile on home charging. */
export const costPerMile = (ratePence: number, milesPerKwh: number, efficiency = CHARGE_EFFICIENCY): number => round2(ratePence / milesPerKwh / efficiency);

/** Segments as the half-hour-ish slots the price chart draws. */
export const toSlots = (segments: Segment[]): ChargePriceSlot[] =>
  segments.map((s) => ({ from: new Date(s.start).toISOString(), to: new Date(s.end).toISOString(), rate: round2(s.rate), estimated: s.estimated }));
