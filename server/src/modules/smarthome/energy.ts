/**
 * Energy maths: reading sensors in whatever unit Home Assistant reports, working out
 * "today so far" from a meter that counts up for ever, and the plain-English sentences.
 * All pure functions.
 */
import type { IsoDate, SmartSparkPoint } from '@homewick/shared';
import type { HaState } from './ha.js';

const num = (s: HaState | null | undefined): number | null => {
  if (!s) return null;
  const n = Number(s.state);
  return s.state.trim() !== '' && Number.isFinite(n) ? n : null;
};
const unitOf = (s: HaState): string => (typeof s.attributes.unit_of_measurement === 'string' ? s.attributes.unit_of_measurement : '');

export const numberOf = num;

/** Power in watts. */
export function toWatts(s: HaState | null | undefined): number | null {
  const n = num(s);
  if (n === null || !s) return null;
  const unit = unitOf(s);
  if (unit === 'kW') return n * 1000;
  if (unit === 'MW') return n * 1_000_000;
  if (unit === 'mW') return n / 1000;
  return n;
}

/**
 * kWh in a cubic metre of gas: volume × correction factor (1.02264) × calorific value (≈39.5 MJ/m³) ÷ 3.6.
 * The calorific value on a real bill varies by a per cent or two.
 */
export const KWH_PER_M3_GAS = (1.02264 * 39.5) / 3.6;
const M3_PER_FT3 = 0.0283168;

/** Energy in kWh, from an electricity sensor (kWh/Wh/MWh) or a gas sensor (kWh, m³, ft³, CCF). */
export function toKwh(s: HaState | null | undefined): number | null {
  const n = num(s);
  if (n === null || !s) return null;
  switch (unitOf(s)) {
    case 'Wh':
      return n / 1000;
    case 'MWh':
      return n * 1000;
    case 'GJ':
      return n * 277.778;
    case 'MJ':
      return n * 0.277778;
    case 'm³':
    case 'm3':
      return n * KWH_PER_M3_GAS;
    case 'ft³':
    case 'ft3':
      return n * M3_PER_FT3 * KWH_PER_M3_GAS;
    case 'CCF':
      return n * 100 * M3_PER_FT3 * KWH_PER_M3_GAS;
    default:
      return n;
  }
}

/** A money sensor in pounds (pence are converted). */
export function toPounds(s: HaState | null | undefined): number | null {
  const n = num(s);
  if (n === null || !s) return null;
  const unit = unitOf(s).toLowerCase();
  return unit === 'p' || unit === 'pence' || unit === 'gbx' ? n / 100 : n;
}

/* ───────────── "Today so far" from a meter that never resets ───────────── */

export interface MeterState {
  date: IsoDate;
  /** The reading today's count starts from. */
  base: number;
  last: number;
  lastAt: number;
  /** Use counted before the counter last started again from zero. */
  acc: number;
  /** When `base` was taken (ms): local midnight when Homewick saw the day begin, otherwise when it started watching. */
  since: number;
  fromMidnight: boolean;
}

/** How close to midnight the last reading must be for it to stand in as the midnight reading. */
const MIDNIGHT_SLACK_MS = 45 * 60_000;

/** Feed a reading; returns the new state. `dayStart` is local midnight of `today` (ms). */
export function meterStep(prev: MeterState | null, value: number, today: IsoDate, now: number, dayStart: number): MeterState {
  if (!prev) return { date: today, base: value, last: value, lastAt: now, acc: 0, since: now, fromMidnight: false };
  if (prev.date !== today) {
    // A new day. If we were watching right up to midnight, yesterday's last reading is today's starting point.
    const watched = prev.lastAt >= dayStart - MIDNIGHT_SLACK_MS;
    if (watched) return { date: today, base: value < prev.last ? 0 : prev.last, last: value, lastAt: now, acc: 0, since: dayStart, fromMidnight: true };
    return { date: today, base: value, last: value, lastAt: now, acc: 0, since: now, fromMidnight: false };
  }
  if (value < prev.last - 1e-6) {
    // The counter started again (a meter swap, or a "daily" sensor mislabelled as a meter).
    return { ...prev, acc: prev.acc + (prev.last - prev.base), base: 0, last: value, lastAt: now };
  }
  return { ...prev, last: value, lastAt: now };
}

export const meterToday = (m: MeterState): number => Math.max(0, m.acc + (m.last - m.base));

/* ───────────── Sentences ───────────── */

/** A homely comparison for a power reading in watts. */
export function powerComparison(watts: number): string | null {
  if (!Number.isFinite(watts) || watts < 0) return null;
  if (watts < 100) return 'Barely anything — the house is ticking over.';
  if (watts < 400) return 'Ticking over: about what the fridge, the Wi-Fi and a few lights use.';
  if (watts < 1200) return 'About the same as running a vacuum cleaner.';
  if (watts < 2200) return 'About the same as a hairdryer on full.';
  if (watts >= 8000) return 'About the same as an electric shower running.';
  const kettles = Math.max(1, Math.round(watts / 2500));
  return kettles === 1 ? 'About the same as boiling a kettle.' : `About the same as boiling ${kettles} kettles at once.`;
}

export interface Flows {
  /** Watts generated. */
  solar: number | null;
  /** Watts from the grid (positive) or to it (negative). */
  grid: number | null;
  /** Watts into the battery (positive) or out of it (negative). */
  battery: number | null;
  /** Watts the house is using, when known. */
  house: number | null;
}

/** Below this, a flow is treated as nothing (sensors rarely read exactly zero). */
export const FLOW_FLOOR_W = 40;

export function solarSummary(f: Flows): string {
  const solar = f.solar !== null && f.solar > FLOW_FLOOR_W ? f.solar : 0;
  const importing = f.grid !== null && f.grid > FLOW_FLOOR_W;
  const exporting = f.grid !== null && f.grid < -FLOW_FLOOR_W;
  const charging = f.battery !== null && f.battery > FLOW_FLOOR_W;
  const discharging = f.battery !== null && f.battery < -FLOW_FLOOR_W;

  if (solar > 0 && !importing && (f.grid !== null || f.battery !== null)) {
    const extras = [charging ? 'charging the battery' : null, exporting ? 'sending the spare to the grid' : null].filter(Boolean);
    const helper = discharging ? ' with a little help from the battery' : '';
    const doing = [`covering the house${helper}`, ...extras];
    const listed = doing.length > 2 ? `${doing.slice(0, -1).join(', ')} and ${doing[doing.length - 1]}` : doing.join(' and ');
    return `Running on sunshine: solar is ${listed}.`;
  }
  if (solar > 0 && importing) {
    const house = f.house ?? solar + (f.grid ?? 0) - (f.battery ?? 0);
    const share = house > 0 ? Math.min(99, Math.max(1, Math.round((solar / house) * 100))) : null;
    return share ? `Solar is helping: it is covering about ${share}% of what the house is using, with the rest from the grid.` : 'Solar is helping, with the rest coming from the grid.';
  }
  if (solar > 0) return 'The panels are generating.';
  if (discharging && !importing) return 'Running on the battery.';
  if (discharging) return 'Running on the battery and the grid.';
  if (charging) return 'Running on the grid, and topping up the battery.';
  if (f.grid === null && f.battery === null) return 'No sunshine on the panels at the moment.';
  return 'No sunshine on the panels at the moment — running on the grid.';
}

/* ───────────── Sparkline ───────────── */

/** Average samples into fixed buckets so the line has a steady number of points. */
export function bucketSamples(samples: { ts: number; value: number }[], bucketMs: number, places = 0): SmartSparkPoint[] {
  const out: SmartSparkPoint[] = [];
  let bucket = -1;
  let sum = 0;
  let n = 0;
  const flush = () => {
    if (n) out.push({ t: new Date(bucket * bucketMs).toISOString(), w: roundTo(sum / n, places) });
  };
  for (const s of samples) {
    const b = Math.floor(s.ts / bucketMs);
    if (b !== bucket) {
      flush();
      bucket = b;
      sum = 0;
      n = 0;
    }
    sum += s.value;
    n++;
  }
  flush();
  return out;
}

export const roundTo = (n: number, places: number): number => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};
