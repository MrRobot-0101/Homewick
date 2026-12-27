/**
 * The energy check: the household's tariff (typed in from a bill) held up
 * against reference tariffs — the Ofgem price cap, one supplier's published
 * prices when they can be fetched, and a quote the family types in.
 *
 * It is a sanity check, not a market comparison: Homewick never sees the whole
 * market and says so in every message it writes.
 */
import { hostReaches } from '../../core/reach.js';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  EnergyCapFigure,
  EnergyComparison,
  EnergyPaymentType,
  EnergyPriceCapChange,
  EnergyPriceCapOverview,
  EnergyPriceCapRate,
  EnergyReference,
  EnergyTariff,
  IsoDate,
} from '@homewick/shared';
import { addDays, badRequest, forbidden, localDate, parse } from '../../core/util.js';
import { daysBetween, isRealDate } from './advice.js';
import {
  capRegionName,
  DEFAULT_GSP_REGION,
  ENERGY_LINKS,
  EXIT_FEE_FREE_DAYS,
  OCTOPUS_SITE,
  PRICE_CAP_FETCH_EVERY_MS,
  LEGACY_PRICE_CAP_FILE_FORMAT,
  PRICE_CAP_FILE_FORMAT,
  PRICE_CAP_MAX_BYTES,
  PRICE_CAP_PAYMENT_TYPES,
  PRICE_CAP_PAYMENT_WORDS,
  PRICE_CAP_PERIODS,
  PRICE_CAP_REGION_GB,
  PRICE_CAP_SOURCE_URL,
  SWITCH_THRESHOLD_POUNDS,
  TYPICAL_USAGE,
  type PriceCapPeriod,
} from './data.js';
import { fetchSupplierTariffs, isGspRegion, lookupRegion, postcodeParts, type SupplierTariff } from './octopus.js';
import { renewalsChanged } from './costs.js';
import { renewalsState, safeTimezone } from './state.js';
import { HttpStatusError, parsePublicUrl, safeRequest, UnsafeUrlError } from '../discover/safeFetch.js';

/* ──────────────────────────────── Pure maths ───────────────────────────────── */

export interface Rates {
  electricityUnitRate: number;
  electricityStandingCharge: number;
  gasUnitRate: number | null;
  gasStandingCharge: number | null;
}
export interface Usage {
  electricityKwh: number;
  gasKwh: number;
}

const pounds = (n: number): number => Math.round(n * 100) / 100;

/** One fuel for a year, in pounds: unit rate × kWh + standing charge × 365 (rates in pence). */
export const fuelCost = (unitRate: number, standingCharge: number, kwh: number): number => (unitRate * kwh + standingCharge * 365) / 100;

export const hasGas = (r: Pick<Rates, 'gasUnitRate' | 'gasStandingCharge'>): boolean => r.gasUnitRate !== null && r.gasStandingCharge !== null;

/** Estimated yearly cost in pounds. Electricity only unless `withGas` and the rates include gas. */
export function annualCost(rates: Rates, usage: Usage, withGas: boolean): number {
  let total = fuelCost(rates.electricityUnitRate, rates.electricityStandingCharge, usage.electricityKwh);
  if (withGas && hasGas(rates)) total += fuelCost(rates.gasUnitRate!, rates.gasStandingCharge!, usage.gasKwh);
  return pounds(total);
}

/**
 * The cap period in force on `today`, else the newest one that has started; null if the table is empty.
 * `stale` once the period has ended: from the day after `to`, those are not today's figures.
 */
export function priceCapFor(today: IsoDate, periods: PriceCapPeriod[] = PRICE_CAP_PERIODS): { period: PriceCapPeriod; stale: boolean } | null {
  const started = periods.filter((p) => p.from <= today).sort((a, b) => a.from.localeCompare(b.from));
  const period = started[started.length - 1] ?? [...periods].sort((a, b) => a.from.localeCompare(b.from))[0];
  if (!period) return null;
  return { period, stale: today > period.to };
}

/** A reference before it has been priced against the household. */
export interface ReferenceSource extends Rates {
  id: string;
  name: string;
  source: EnergyReference['source'];
  asOf: IsoDate | null;
  url: string | null;
  /** Set on price-cap figures whose period has ended: the period they were for ("Jan–Mar 2026"). */
  staleSince?: string;
  /** Price cap: the last day of its period, and which region / payment type the figures are for. */
  periodTo?: IsoDate | null;
  basis?: string | null;
  /** Price-cap figures for a period that has not begun: its first day. Shown, but not the cap to compare with yet. */
  startsOn?: IsoDate;
}

export interface ComparisonInput {
  tariff: EnergyTariff | null;
  sources: ReferenceSource[];
  today: IsoDate;
  checkedAt: string | null;
  /** False where the price cap does not apply (outside Great Britain). */
  capApplies?: boolean;
}

const gbp = (n: number): string => `£${Math.round(Math.abs(n)).toLocaleString('en-GB')}`;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = (date: IsoDate): string => `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
const inDays = (n: number): string => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);

const NOT_WHOLE_MARKET = 'It only checks the references listed here, not the whole market.';

/** The price cap's period end, staleness, basis and start, carried onto its reference (nothing for other references). */
const capExtras = (s: ReferenceSource): Pick<EnergyReference, 'periodTo' | 'stale' | 'basis' | 'startsOn'> =>
  s.source === 'price-cap' ? { periodTo: s.periodTo ?? null, stale: Boolean(s.staleSince), basis: s.basis ?? null, ...(s.startsOn ? { startsOn: s.startsOn } : {}) } : {};

/** Work out costs, savings and a verdict. Pure: the same inputs always give the same answer. */
export function compareEnergy({ tariff, sources, today, checkedAt, capApplies = true }: ComparisonInput): EnergyComparison {
  const compareLinks = ENERGY_LINKS.map((l) => ({ ...l }));
  const available = Boolean(tariff && tariff.electricityUnitRate !== null && tariff.electricityStandingCharge !== null);

  if (!tariff || !available) {
    // Nothing to compare against yet: show what each reference would cost a typical home.
    const usage: Usage = { ...TYPICAL_USAGE };
    return {
      available: false,
      tariff,
      currentAnnualCost: null,
      references: sources.map((s) => ({
        id: s.id,
        name: s.name,
        source: s.source,
        electricityUnitRate: s.electricityUnitRate,
        electricityStandingCharge: s.electricityStandingCharge,
        gasUnitRate: s.gasUnitRate,
        gasStandingCharge: s.gasStandingCharge,
        annualCost: annualCost(s, usage, true),
        saving: 0,
        asOf: s.asOf,
        url: s.url,
        ...capExtras(s),
      })),
      verdict: 'stay',
      message: 'Add your unit rates and standing charges from a recent bill and Homewick will show how your tariff compares.',
      compareLinks,
      checkedAt,
    };
  }

  const current: Rates = {
    electricityUnitRate: tariff.electricityUnitRate!,
    electricityStandingCharge: tariff.electricityStandingCharge!,
    gasUnitRate: tariff.gasUnitRate,
    gasStandingCharge: tariff.gasStandingCharge,
  };
  const withGas = hasGas(current);
  const usage: Usage = {
    electricityKwh: tariff.annualElectricityKwh ?? TYPICAL_USAGE.electricityKwh,
    gasKwh: tariff.annualGasKwh ?? TYPICAL_USAGE.gasKwh,
  };
  const currentAnnualCost = annualCost(current, usage, withGas);
  const currentGas = withGas ? fuelCost(current.gasUnitRate!, current.gasStandingCharge!, usage.gasKwh) : 0;

  const fixedDaysLeft = tariff.type === 'fixed' && tariff.fixedUntil ? daysBetween(today, tariff.fixedUntil) : null;
  // Leaving a fix costs nothing in its last 49 days, or once it has ended.
  const exitFee = fixedDaysLeft !== null && fixedDaysLeft <= EXIT_FEE_FREE_DAYS ? 0 : tariff.exitFee;

  const references: EnergyReference[] = sources.map((s) => {
    // A reference with no gas price is compared on electricity alone: the gas half of the bill is assumed to stay as it is.
    const cost = withGas && !hasGas(s) ? pounds(annualCost(s, usage, false) + currentGas) : annualCost(s, usage, withGas);
    return {
      id: s.id,
      name: s.name,
      source: s.source,
      electricityUnitRate: s.electricityUnitRate,
      electricityStandingCharge: s.electricityStandingCharge,
      gasUnitRate: s.gasUnitRate,
      gasStandingCharge: s.gasStandingCharge,
      annualCost: cost,
      saving: pounds(currentAnnualCost - cost - exitFee),
      asOf: s.asOf,
      url: s.url,
      ...capExtras(s),
    };
  });

  const cap = references.find((r) => r.source === 'price-cap' && !r.startsOn) ?? null;
  const stalePeriod = sources.find((s) => s.source === 'price-cap' && s.staleSince)?.staleSince ?? null;
  const capStale = stalePeriod !== null;
  const best = references.filter((r) => r.source !== 'price-cap').sort((a, b) => b.saving - a.saving)[0] ?? null;
  const usageNote = tariff.annualElectricityKwh === null && (!withGas || tariff.annualGasKwh === null) ? 'typical' : 'your';

  let verdict: EnergyComparison['verdict'] = 'stay';
  const sentences: string[] = [];

  if (best && best.saving > SWITCH_THRESHOLD_POUNDS) {
    verdict = 'switch';
    const fees = exitFee > 0 ? `, after ${gbp(exitFee)} in exit fees` : '';
    sentences.push(
      best.source === 'manual'
        ? `${best.name} would cost about ${gbp(best.saving)} a year less than your current tariff at ${usageNote} usage${fees}.`
        : `${best.name} is about ${gbp(best.saving)} a year cheaper than your current tariff at ${usageNote} usage${fees}.`,
    );
    sentences.push('Prices move and Homewick does not see the whole market, so check the figures before you switch.');
  } else if (fixedDaysLeft !== null && fixedDaysLeft < 0) {
    verdict = 'check';
    sentences.push(`Your fixed deal ended on ${longDate(tariff.fixedUntil!)}, so you are probably on your supplier’s standard variable tariff now.`);
    sentences.push('Update your rates here, then see what a new deal would cost on a comparison site.');
  } else if (fixedDaysLeft !== null && fixedDaysLeft <= EXIT_FEE_FREE_DAYS) {
    verdict = 'check';
    sentences.push(`Your fixed deal ends ${inDays(fixedDaysLeft)}, on ${longDate(tariff.fixedUntil!)}, and you can already leave without exit fees.`);
    sentences.push('Compare now rather than rolling onto the standard variable tariff — Homewick does not see the whole market, so use a comparison site.');
  } else if (cap && Math.round(currentAnnualCost - cap.annualCost) >= 1) {
    verdict = 'check';
    const over = gbp(currentAnnualCost - cap.annualCost);
    sentences.push(`You are paying about ${over} a year more than the ${capStale ? 'last price cap Homewick knows about' : 'Ofgem price cap'} would cost at ${usageNote} usage.`);
    sentences.push(
      exitFee > 0
        ? `Leaving now would cost ${gbp(exitFee)} in exit fees, so weigh that up before asking your supplier or a comparison site for something better.`
        : 'It is worth asking your supplier, or looking at a comparison site, for something better.',
    );
  } else if (capStale && !best) {
    // Only an out-of-date cap to go by: never sound sure.
    sentences.push(`Homewick’s price cap figures are for ${stalePeriod}, which has ended, so it cannot tell whether your tariff is still good value.`);
    sentences.push('Check the current cap on Ofgem’s site or a comparison site (an admin can update Homewick’s figures on this page).');
  } else if (references.some((r) => !r.startsOn)) {
    sentences.push('Nothing Homewick can see clearly beats your current tariff, so there is no need to do anything.');
    sentences.push(NOT_WHOLE_MARKET);
  } else {
    sentences.push('Homewick has nothing to compare your tariff with at the moment — a comparison site will show what is on offer.');
  }

  if (stalePeriod && !(verdict === 'stay' && !best)) {
    sentences.push(`The price cap figures Homewick has are for ${stalePeriod} and are out of date — check the current cap on Ofgem’s site (an admin can update Homewick’s figures on this page).`);
  } else if (!capApplies) {
    sentences.push('The Ofgem price cap covers Great Britain only, so it is not shown.');
  }

  return { available: true, tariff, currentAnnualCost, references, verdict, message: sentences.join(' '), compareLinks, checkedAt };
}

/* ──────────────────────────── Price-cap reference data ──────────────────────────── */

/**
 * The cap is stored reference data, not a constant: Homewick's built-in periods (data.ts) are the seed,
 * a fetched price-cap file adds or replaces figures, and an admin can type any single figure in over
 * either. A row is one period × region × payment type.
 */
export const CAP_FIGURES: EnergyCapFigure[] = ['electricityUnitRate', 'electricityStandingCharge', 'gasUnitRate', 'gasStandingCharge'];

export interface CapFigures {
  electricityUnitRate: number;
  electricityStandingCharge: number;
  gasUnitRate: number | null;
  gasStandingCharge: number | null;
}

/** What is kept for a row on top of the built-in seed. */
export interface StoredCapRow {
  periodFrom: IsoDate;
  periodTo: IsoDate;
  label: string;
  region: string;
  paymentType: EnergyPaymentType;
  fetched?: CapFigures & { at: string };
  manual?: Partial<Record<EnergyCapFigure, number>>;
  manualAt?: string;
}

export const capRowId = (periodFrom: IsoDate, region: string, paymentType: EnergyPaymentType): string => `${periodFrom}|${region}|${paymentType}`;

/** "Jan–Mar 2026" from the period's first and last day. */
export function capPeriodLabel(from: IsoDate, to: IsoDate): string {
  const m = (d: IsoDate) => MONTHS[Number(d.slice(5, 7)) - 1].slice(0, 3);
  return from.slice(0, 4) === to.slice(0, 4) ? `${m(from)}–${m(to)} ${to.slice(0, 4)}` : `${m(from)} ${from.slice(0, 4)}–${m(to)} ${to.slice(0, 4)}`;
}

/** The calendar quarter a date falls in: the period one set of price-cap figures runs for. */
export function quarterOf(date: IsoDate): { from: IsoDate; to: IsoDate } {
  const year = date.slice(0, 4);
  const q = Math.floor((Number(date.slice(5, 7)) - 1) / 3);
  return { from: `${year}-${['01', '04', '07', '10'][q]}-01`, to: `${year}-${['03-31', '06-30', '09-30', '12-31'][q]}` };
}

/** Built-in seed rows: the shipped periods, Great Britain average, Direct Debit. */
export function builtInCapRows(periods: PriceCapPeriod[] = PRICE_CAP_PERIODS): Record<string, StoredCapRow & { builtIn: CapFigures }> {
  const out: Record<string, StoredCapRow & { builtIn: CapFigures }> = {};
  for (const p of periods) {
    out[capRowId(p.from, PRICE_CAP_REGION_GB, 'direct-debit')] = {
      periodFrom: p.from,
      periodTo: p.to,
      label: p.label,
      region: PRICE_CAP_REGION_GB,
      paymentType: 'direct-debit',
      builtIn: { electricityUnitRate: p.electricityUnitRate, electricityStandingCharge: p.electricityStandingCharge, gasUnitRate: p.gasUnitRate, gasStandingCharge: p.gasStandingCharge },
    };
  }
  return out;
}

/** The figures a row would have without hand-typed ones: fetched if there are any, else built-in. */
const baseFigures = (fetched: CapFigures | undefined, builtIn: CapFigures | undefined): CapFigures | null => fetched ?? builtIn ?? null;

/**
 * Merge the seed with what is stored into the rows Homewick uses, newest period first. A row whose
 * electricity figures are incomplete (a typed-in period with only gas, say) is left out.
 */
export function mergeCapRows(stored: Record<string, StoredCapRow>, today: IsoDate, periods: PriceCapPeriod[] = PRICE_CAP_PERIODS): EnergyPriceCapRate[] {
  const seed = builtInCapRows(periods);
  const out: EnergyPriceCapRate[] = [];
  for (const id of new Set([...Object.keys(seed), ...Object.keys(stored)])) {
    const s = stored[id];
    const b = seed[id];
    const meta = s ?? b!;
    const base = baseFigures(s?.fetched, b?.builtIn);
    const manual = s?.manual ?? {};
    const pick = (f: EnergyCapFigure): number | null => (typeof manual[f] === 'number' ? manual[f]! : base ? base[f] : null);
    const eu = pick('electricityUnitRate');
    const es = pick('electricityStandingCharge');
    if (eu === null || es === null) continue;
    let gu = pick('gasUnitRate');
    let gs = pick('gasStandingCharge');
    if (gu === null || gs === null) gu = gs = null;
    const overridden = CAP_FIGURES.filter((f) => typeof manual[f] === 'number');
    const times = [s?.fetched?.at, overridden.length ? s?.manualAt : undefined].filter((t): t is string => Boolean(t)).sort();
    out.push({
      id,
      periodFrom: meta.periodFrom,
      periodTo: meta.periodTo,
      label: meta.label,
      region: meta.region,
      regionName: capRegionName(meta.region),
      paymentType: meta.paymentType,
      electricityUnitRate: eu,
      electricityStandingCharge: es,
      gasUnitRate: gu,
      gasStandingCharge: gs,
      source: overridden.length ? 'manual' : s?.fetched ? 'fetched' : 'built-in',
      overridden,
      updatedAt: times[times.length - 1] ?? null,
      stale: today > meta.periodTo,
    });
  }
  const payOrder = (p: EnergyPaymentType) => PRICE_CAP_PAYMENT_TYPES.indexOf(p);
  return out.sort(
    (a, b) =>
      b.periodFrom.localeCompare(a.periodFrom) ||
      Number(b.region === PRICE_CAP_REGION_GB) - Number(a.region === PRICE_CAP_REGION_GB) ||
      a.region.localeCompare(b.region) ||
      payOrder(a.paymentType) - payOrder(b.paymentType),
  );
}

const PAY_WORDS_SHORT: Record<EnergyPaymentType, string> = { 'direct-debit': 'Direct Debit', 'standard-credit': 'pay on receipt of bill', prepayment: 'prepayment' };
export const capBasis = (r: Pick<EnergyPriceCapRate, 'regionName' | 'paymentType'>): string => `${r.regionName}, ${PAY_WORDS_SHORT[r.paymentType]}`;

/**
 * The cap row for this household on `today`: the newest period that has started (else the earliest
 * known), then the closest match in it — its region and payment type, then the GB average for that
 * payment type, then Direct Debit. `note` says in plain words when it had to fall back.
 */
export function chooseCapRow(
  rates: EnergyPriceCapRate[],
  today: IsoDate,
  region: string,
  paymentType: EnergyPaymentType,
): { row: EnergyPriceCapRate; note: string | null } | null {
  if (!rates.length) return null;
  const started = rates.filter((r) => r.periodFrom <= today).map((r) => r.periodFrom).sort();
  const periodFrom = started[started.length - 1] ?? rates.map((r) => r.periodFrom).sort()[0];
  const inPeriod = rates.filter((r) => r.periodFrom === periodFrom);
  const tries: [string, EnergyPaymentType][] = [
    [region, paymentType],
    [PRICE_CAP_REGION_GB, paymentType],
    [region, 'direct-debit'],
    [PRICE_CAP_REGION_GB, 'direct-debit'],
  ];
  let row: EnergyPriceCapRate | undefined;
  for (const [r, p] of tries) if ((row = inPeriod.find((x) => x.region === r && x.paymentType === p))) break;
  row ??= inPeriod[0];
  const misses: string[] = [];
  if (row.region !== region && region !== PRICE_CAP_REGION_GB) misses.push(capRegionName(region));
  if (row.paymentType !== paymentType) misses.push(PRICE_CAP_PAYMENT_WORDS[paymentType]);
  const note = misses.length ? `${capBasis(row)} — Homewick has no ${row.label} figures for ${misses.join(' or ')}.` : capBasis(row);
  return { row, note };
}

/* The price-cap file (format documented on EnergyPriceCapFile in @homewick/shared). */

const capRate = z.number().finite().min(0.5).max(200);
const capStanding = z.number().finite().min(0).max(300);
const fileRateSchema = z.object({
  region: z.string().refine((r) => r === PRICE_CAP_REGION_GB || isGspRegion(r)),
  paymentType: z.enum(PRICE_CAP_PAYMENT_TYPES),
  electricity: z.object({ unitRate: capRate, standingCharge: capStanding }),
  gas: z.object({ unitRate: capRate, standingCharge: capStanding }).nullish(),
});
const filePeriodSchema = z
  .object({ from: z.string().refine(isRealDate), to: z.string().refine(isRealDate), label: z.string().trim().min(1).max(40).optional(), rates: z.array(z.unknown()).max(500) })
  .refine((p) => p.from <= p.to && daysBetween(p.from, p.to) <= 400);
const fileSchema = z.object({ format: z.enum([PRICE_CAP_FILE_FORMAT, LEGACY_PRICE_CAP_FILE_FORMAT]), version: z.literal(1), periods: z.array(z.unknown()).max(100) });

export interface ParsedCapRow {
  periodFrom: IsoDate;
  periodTo: IsoDate;
  label: string;
  region: string;
  paymentType: EnergyPaymentType;
  figures: CapFigures;
}

/**
 * Read a price-cap file. Rows (and periods) that do not make sense are skipped and counted; throws
 * with a plain message when the file is not the documented format or has no usable rows.
 */
export function parseCapFile(body: unknown): { rows: ParsedCapRow[]; skipped: number } {
  const top = fileSchema.safeParse(body);
  if (!top.success) throw new Error(`That is not a Homewick price-cap file (it needs "format": "${PRICE_CAP_FILE_FORMAT}", "version": 1 and a list of periods)`);
  const rows: ParsedCapRow[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const rawPeriod of top.data.periods) {
    const period = filePeriodSchema.safeParse(rawPeriod);
    if (!period.success) {
      skipped += Array.isArray((rawPeriod as { rates?: unknown })?.rates) ? Math.max(1, (rawPeriod as { rates: unknown[] }).rates.length) : 1;
      continue;
    }
    const p = period.data;
    for (const rawRate of p.rates) {
      const rate = fileRateSchema.safeParse(rawRate);
      const id = rate.success ? capRowId(p.from, rate.data.region, rate.data.paymentType) : '';
      if (!rate.success || seen.has(id)) {
        skipped++;
        continue;
      }
      seen.add(id);
      const r = rate.data;
      rows.push({
        periodFrom: p.from,
        periodTo: p.to,
        label: p.label ?? capPeriodLabel(p.from, p.to),
        region: r.region,
        paymentType: r.paymentType,
        figures: {
          electricityUnitRate: twoDp(r.electricity.unitRate),
          electricityStandingCharge: twoDp(r.electricity.standingCharge),
          gasUnitRate: r.gas ? twoDp(r.gas.unitRate) : null,
          gasStandingCharge: r.gas ? twoDp(r.gas.standingCharge) : null,
        },
      });
    }
  }
  if (!rows.length) throw new Error(skipped ? `None of the ${skipped} rows in the file could be used` : 'The file has no price-cap figures in it');
  return { rows, skipped };
}

/** A public http(s) address, nothing else: no file:, no credentials, no home-network or local names, no private address literals. */
export function isCapFeedUrl(value: string): boolean {
  try {
    parsePublicUrl(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Fetch and read a price-cap file. The request goes through the guarded fetch (`discover/safeFetch.ts`):
 * public addresses only, checked again on every redirect and connected to as checked, a 10 second limit
 * and a PRICE_CAP_MAX_BYTES cap on what is read.
 */
export async function fetchCapFile(url: string): Promise<{ rows: ParsedCapRow[]; skipped: number }> {
  if (!isCapFeedUrl(url)) throw new Error('The price-cap address must be a public web address starting with https:// or http://');
  let text: string;
  try {
    text = (await safeRequest(url, { maxBytes: PRICE_CAP_MAX_BYTES, timeoutMs: 10_000, accept: 'application/json' })).text;
  } catch (err) {
    if (err instanceof HttpStatusError) throw new Error(`The price-cap address answered with an error (${err.status})`);
    if (err instanceof UnsafeUrlError) throw new Error('The price-cap address must be a public web address, not one on your own network');
    const message = err instanceof Error ? err.message : '';
    if (message === 'Response is too large') throw new Error('The price-cap file is too big');
    if (message === 'Timed out' || (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'))) throw new Error('The price-cap address took too long to answer');
    throw new Error('Could not reach the price-cap address');
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error('The price-cap file is not valid JSON');
  }
  return parseCapFile(body);
}

/* ────────────────────────────────── Storage ────────────────────────────────── */

const KEY_TARIFF = 'energy.tariff';
const KEY_MANUAL = 'energy.manual';
const KEY_SUPPLIER = 'energy.supplier';
const regionKey = (outward: string) => `energy.region.${outward}`;
const KEY_CAP_ROWS = 'energy.cap.rows';
const KEY_CAP_HISTORY = 'energy.cap.history';
const KEY_CAP_SETTINGS = 'energy.cap.settings';
const KEY_CAP_FEED = 'energy.cap.feed';
const CAP_HISTORY_MAX = 200;
/** Figures from the file are kept for periods that ended no longer ago than this, and that start no further ahead. */
const CAP_KEEP_DAYS = 2 * 366;
/** The most periods × regions × ways of paying kept from the file. */
export const CAP_FETCHED_MAX = 1_000;

interface CapSettings {
  feedUrl: string;
  feedEnabled: boolean;
  paymentType: EnergyPaymentType;
  /** null = from the household postcode (cached region lookup), else GB average. */
  region: string | null;
}
const CAP_SETTINGS_DEFAULT: CapSettings = { feedUrl: '', feedEnabled: false, paymentType: 'direct-debit', region: null };
interface CapFeedStatus {
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastCount: number | null;
}
const CAP_FEED_EMPTY: CapFeedStatus = { lastAttemptAt: null, lastSuccessAt: null, lastError: null, lastCount: null };

const capRegion = z.string().refine((r) => r === PRICE_CAP_REGION_GB || isGspRegion(r), 'choose a region from the list');
const capSettingsSchema = z.object({
  feedUrl: z
    .string()
    .trim()
    .max(500)
    .refine((u) => u === '' || isCapFeedUrl(u), 'enter a web address starting with https://')
    .optional(),
  feedEnabled: z.boolean().optional(),
  paymentType: z.enum(PRICE_CAP_PAYMENT_TYPES).optional(),
  region: capRegion.nullable().optional(),
});
const capOverrideFigure = (schema: z.ZodTypeAny) => schema.nullable().optional();
const capOverrideSchema = z
  .object({
    periodFrom: z.string().refine(isRealDate, 'expected a date like 2027-01-01'),
    periodTo: z.string().refine(isRealDate, 'expected a date like 2027-03-31').optional(),
    label: z.string().trim().min(1).max(40).optional(),
    region: capRegion.optional(),
    paymentType: z.enum(PRICE_CAP_PAYMENT_TYPES).optional(),
    electricityUnitRate: capOverrideFigure(z.number().finite().min(1, 'enter the unit rate in pence per kWh').max(200, 'that looks too high — enter pence per kWh')),
    electricityStandingCharge: capOverrideFigure(z.number().finite().min(0).max(300, 'that looks too high — enter pence per day')),
    gasUnitRate: capOverrideFigure(z.number().finite().min(0.5, 'enter the unit rate in pence per kWh').max(200, 'that looks too high — enter pence per kWh')),
    gasStandingCharge: capOverrideFigure(z.number().finite().min(0).max(300, 'that looks too high — enter pence per day')),
  })
  .refine((o) => !o.periodTo || o.periodTo >= o.periodFrom, { message: 'the period must end after it starts', path: ['periodTo'] });

/** Supplier prices are refetched after a day; a forced refresh is allowed after ten minutes. */
export const SUPPLIER_TTL_MS = 24 * 60 * 60_000;
export const SUPPLIER_MIN_REFRESH_MS = 10 * 60_000;
/** After a fetch that failed, the button may try again this soon: the connection is often back by then. */
const SUPPLIER_FAILED_PAUSE_MS = 60_000;
/** Older than this and cached supplier prices are no longer shown at all. */
export const SUPPLIER_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** After a failed fetch, leave the supplier alone for a while. */
export const SUPPLIER_RETRY_MS = 30 * 60_000;
const REGION_TTL_MS = 90 * 24 * 60 * 60_000;

type StoredTariff = Omit<EnergyTariff, 'updatedAt'>;

const EMPTY_TARIFF: StoredTariff = {
  supplier: '',
  tariffName: '',
  type: 'variable',
  fixedUntil: null,
  electricityUnitRate: null,
  electricityStandingCharge: null,
  gasUnitRate: null,
  gasStandingCharge: null,
  annualElectricityKwh: null,
  annualGasKwh: null,
  exitFee: 0,
};

interface StoredManual extends Rates {
  name: string;
  asOf: IsoDate | null;
  url: string | null;
  /** True when these are the current price-cap figures, typed in to replace the bundled ones. */
  isPriceCap: boolean;
  /** Price-cap figures: the first day of the quarter they are for, when the form asked. */
  periodFrom?: IsoDate | null;
}

interface StoredSupplier {
  region: string;
  tariffs: SupplierTariff[];
}

/* ───────────────────────────────── Validation ──────────────────────────────── */

const isoDate = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
const twoDp = (n: number) => Math.round(n * 100) / 100;
/** Pence per kWh. Under 1p means someone has typed pounds. */
const unitRate = z.number().finite().min(1, 'enter the unit rate in pence per kWh, for example 24.5').max(200, 'that looks too high — enter pence per kWh').transform(twoDp);
/** Pence per day: zero (some tariffs have none) or a real-world figure. */
const standingCharge = z
  .number()
  .finite()
  .min(0, 'cannot be negative')
  .max(500, 'that looks too high — enter pence per day')
  .refine((v) => v === 0 || v >= 5, 'enter the standing charge in pence per day, for example 53.8')
  .transform(twoDp);
const kwh = z.number().finite().min(1, 'enter yearly usage in kWh').max(200_000, 'that looks too high for a home').transform(Math.round);

const tariffSchema = z
  .object({
    supplier: z.string().trim().max(80),
    tariffName: z.string().trim().max(120),
    type: z.enum(['fixed', 'variable']),
    fixedUntil: isoDate.nullable(),
    electricityUnitRate: unitRate.nullable(),
    electricityStandingCharge: standingCharge.nullable(),
    gasUnitRate: unitRate.nullable(),
    gasStandingCharge: standingCharge.nullable(),
    annualElectricityKwh: kwh.nullable(),
    annualGasKwh: kwh.nullable(),
    exitFee: z.number().finite().min(0, 'cannot be negative').max(2_000).transform(twoDp),
  })
  .partial();

const manualSchema = z.object({
  name: z.string().trim().min(1, 'give the quote a name, such as the supplier and tariff').max(80),
  electricityUnitRate: unitRate,
  electricityStandingCharge: standingCharge,
  gasUnitRate: unitRate.nullable().optional(),
  gasStandingCharge: standingCharge.nullable().optional(),
  asOf: isoDate.nullable().optional(),
  url: z
    .string()
    .trim()
    .url('expected a web address starting https://')
    .max(500)
    .refine((u) => /^https?:\/\//i.test(u), 'expected a web address starting https://')
    .nullable()
    .optional(),
  isPriceCap: z.boolean().optional(),
  periodFrom: isoDate.nullable().optional(),
});

function requirePairs(r: { electricityUnitRate: number | null; electricityStandingCharge: number | null; gasUnitRate: number | null; gasStandingCharge: number | null }) {
  if ((r.electricityUnitRate === null) !== (r.electricityStandingCharge === null)) {
    throw badRequest('Enter both the electricity unit rate and the standing charge');
  }
  if ((r.gasUnitRate === null) !== (r.gasStandingCharge === null)) {
    throw badRequest('Enter both the gas unit rate and the standing charge, or leave both empty if you have no gas');
  }
}

/* ────────────────────────────────── Service ────────────────────────────────── */

export interface EnergyService {
  tariff(): EnergyTariff | null;
  comparison(): EnergyComparison;
  /** The stored price-cap reference data and the row used for this household. */
  priceCap(): EnergyPriceCapOverview;
  /** Fetch the configured price-cap file now. Never throws; resolves false (and records why) on failure. */
  fetchPriceCap(): Promise<boolean>;
  /**
   * Fetch supplier prices if the cached ones are older than `maxAgeMs`.
   * Never throws; resolves true when fresh prices were stored.
   */
  refreshSupplier(maxAgeMs: number): Promise<boolean>;
}

export function registerEnergy(app: FastifyInstance): EnergyService {
  const state = renewalsState(app);
  const { kv } = state;
  let inFlight: Promise<boolean> | null = null;
  let lastFailureAt = 0;

  const today = (): IsoDate => localDate(safeTimezone(app.settings.get().timezone), state.now());

  /** The price cap and GB suppliers' tariffs do not apply in Northern Ireland or abroad. */
  const inGreatBritain = (): boolean => {
    const s = app.settings.get();
    return s.country === 'GB' && s.bankHolidayRegion !== 'northern-ireland';
  };

  function tariff(): EnergyTariff | null {
    const stored = kv.get<Partial<StoredTariff>>(KEY_TARIFF);
    return stored ? { ...EMPTY_TARIFF, ...stored.value, updatedAt: stored.updatedAt } : null;
  }

  /* Price-cap reference data. */

  const capSettings = (): CapSettings => ({ ...CAP_SETTINGS_DEFAULT, ...(kv.get<Partial<CapSettings>>(KEY_CAP_SETTINGS)?.value ?? {}) });
  const capStored = (): Record<string, StoredCapRow> => kv.get<Record<string, StoredCapRow>>(KEY_CAP_ROWS)?.value ?? {};
  const capHistory = (): EnergyPriceCapChange[] => kv.get<EnergyPriceCapChange[]>(KEY_CAP_HISTORY)?.value ?? [];
  const capFeed = (): CapFeedStatus => ({ ...CAP_FEED_EMPTY, ...(kv.get<Partial<CapFeedStatus>>(KEY_CAP_FEED)?.value ?? {}) });
  const capRates = (on: IsoDate = today()): EnergyPriceCapRate[] => mergeCapRows(capStored(), on);

  function addCapHistory(changes: EnergyPriceCapChange[]): void {
    if (!changes.length) return;
    kv.set(KEY_CAP_HISTORY, [...changes, ...capHistory()].slice(0, CAP_HISTORY_MAX), state.now().toISOString());
  }

  /** The household's region for the cap: chosen on the energy page, else the cached postcode lookup (no network here), else GB. */
  function capRegionFor(): string {
    const chosen = capSettings().region;
    if (chosen) return chosen;
    const parts = postcodeParts(app.settings.get().postcode ?? '');
    if (!parts) return PRICE_CAP_REGION_GB;
    const cached = kv.get<string>(regionKey((parts.full ?? parts.outward).replace(' ', '')));
    return cached && isGspRegion(cached.value) ? cached.value : PRICE_CAP_REGION_GB;
  }

  function currentCap(on: IsoDate): { row: EnergyPriceCapRate; note: string | null } | null {
    return chooseCapRow(capRates(on), on, capRegionFor(), capSettings().paymentType);
  }

  function priceCap(): EnergyPriceCapOverview {
    const on = today();
    const settings = capSettings();
    const region = capRegionFor();
    const rates = capRates(on);
    const chosen = chooseCapRow(rates, on, region, settings.paymentType);
    const feed = capFeed();
    const stale = chosen ? chosen.row.stale : true;
    return {
      appliesHere: inGreatBritain(),
      current: chosen?.row ?? null,
      currentNote: chosen?.note ?? null,
      stale,
      staleMessage: !chosen
        ? 'Homewick has no price-cap figures. An admin can type the current ones in from Ofgem’s website.'
        : stale
          ? `Homewick’s newest price-cap figures are for ${chosen.row.label}, which ended on ${longDate(chosen.row.periodTo)}. Check the current cap on Ofgem’s website; an admin can type the new figures in.`
          : null,
      region,
      regionName: capRegionName(region),
      paymentType: settings.paymentType,
      rates,
      history: capHistory(),
      feed: { url: settings.feedUrl, enabled: settings.feedEnabled, ...feed },
      sourceUrl: PRICE_CAP_SOURCE_URL,
    };
  }

  /** A row without its fetched figures: typed-in ones stay, and a row with nothing left goes. */
  function dropFetched(stored: Record<string, StoredCapRow>, id: string): void {
    delete stored[id].fetched;
    if (!Object.keys(stored[id].manual ?? {}).length) delete stored[id];
  }

  /**
   * Store fetched rows, writing a history line for each figure that changed. Synchronous, so atomic.
   * Returns how many rows of the file were kept: periods long past or far ahead are left out.
   */
  function applyFetchedCap(rows: ParsedCapRow[], at: string): number {
    const stored = capStored();
    const seed = builtInCapRows();
    const changes: EnergyPriceCapChange[] = [];
    const earliest = addDays(today(), -CAP_KEEP_DAYS);
    const latest = addDays(today(), CAP_KEEP_DAYS);
    const near = rows.filter((r) => r.periodTo >= earliest && r.periodFrom <= latest);
    for (const r of near) {
      const id = capRowId(r.periodFrom, r.region, r.paymentType);
      const prev = stored[id];
      const before = baseFigures(prev?.fetched, seed[id]?.builtIn);
      for (const f of CAP_FIGURES) {
        const from = before ? before[f] : null;
        if (from !== r.figures[f]) changes.push({ at, by: null, source: 'fetched', rateId: id, label: r.label, field: f, from, to: r.figures[f] });
      }
      stored[id] = { ...(prev ?? {}), periodFrom: r.periodFrom, periodTo: r.periodTo, label: r.label, region: r.region, paymentType: r.paymentType, fetched: { ...r.figures, at } };
    }
    // Old periods go; if there are still too many, this file's own come first, newest first.
    for (const [id, row] of Object.entries(stored)) if (row.fetched && row.periodTo < earliest) dropFetched(stored, id);
    const inFile = new Set(near.map((r) => capRowId(r.periodFrom, r.region, r.paymentType)));
    Object.entries(stored)
      .filter(([, row]) => row.fetched)
      .sort(([a, x], [b, y]) => Number(inFile.has(b)) - Number(inFile.has(a)) || y.periodFrom.localeCompare(x.periodFrom))
      .slice(CAP_FETCHED_MAX)
      .forEach(([id]) => dropFetched(stored, id));
    kv.set(KEY_CAP_ROWS, stored, at);
    addCapHistory(changes);
    return near.length;
  }

  /** The file they came from is no longer the one set: its figures go, typed-in and built-in ones stay. */
  function forgetFetchedCap(): void {
    const stored = capStored();
    for (const [id, row] of Object.entries(stored)) if (row.fetched) dropFetched(stored, id);
    kv.set(KEY_CAP_ROWS, stored, state.now().toISOString());
  }

  let capInFlight: { url: string; done: Promise<boolean> } | null = null;
  async function fetchPriceCap(): Promise<boolean> {
    const url = capSettings().feedUrl;
    if (!url) return false;
    if (capInFlight?.url === url) return capInFlight.done;
    const done = (async () => {
      const startedAt = state.now().toISOString();
      /** The address was changed or removed while this one was being read: what it says no longer counts. */
      const superseded = () => state.closed || capSettings().feedUrl !== url;
      try {
        const file = await fetchCapFile(url);
        if (superseded()) return false;
        const at = state.now().toISOString();
        const kept = applyFetchedCap(file.rows, at);
        const skipped = file.skipped;
        kv.set(KEY_CAP_FEED, { lastAttemptAt: startedAt, lastSuccessAt: at, lastError: null, lastCount: kept } satisfies CapFeedStatus, at);
        app.services.health?.report('energy-reference', {
          label: 'Energy price cap figures',
          status: skipped || !kept ? 'warning' : 'ok',
          ok: true,
          verified: false,
          message: !kept
            ? 'The price-cap file has no figures for recent or coming periods'
            : skipped
              ? `Read ${kept} price-cap figures; ${skipped} could not be used`
              : `Read ${kept} price-cap figures`,
          detail: { rows: kept, skipped },
        });
        renewalsChanged(app);
        return true;
      } catch (err) {
        if (superseded()) return false;
        const message = err instanceof Error ? err.message : 'Could not read the price-cap file';
        const prev = capFeed();
        kv.set(KEY_CAP_FEED, { ...prev, lastAttemptAt: startedAt, lastError: message } satisfies CapFeedStatus, state.now().toISOString());
        app.log.warn({ err: message }, 'energy: price-cap fetch failed; keeping the figures Homewick already has');
        app.services.health?.report('energy-reference', {
          label: 'Energy price cap figures',
          status: 'error',
          ok: false,
          verified: false,
          message: `${message}. Homewick is still using the figures it has.`,
          detail: { lastSuccessAt: prev.lastSuccessAt },
        });
        renewalsChanged(app);
        return false;
      } finally {
        if (capInFlight?.url === url) capInFlight = null;
      }
    })();
    capInFlight = { url, done };
    return done;
  }

  app.scheduler.every(
    'renewals-price-cap',
    PRICE_CAP_FETCH_EVERY_MS,
    async () => {
      const s = capSettings();
      if (!s.feedEnabled || !s.feedUrl) return;
      const last = capFeed().lastAttemptAt;
      if (last && state.now().getTime() - new Date(last).getTime() < PRICE_CAP_FETCH_EVERY_MS - 60_000) return;
      await fetchPriceCap();
    },
    { runAtStart: true },
  );

  function sources(): { list: ReferenceSource[]; checkedAt: string | null } {
    const on = today();
    const list: ReferenceSource[] = [];
    const manual = kv.get<StoredManual>(KEY_MANUAL)?.value ?? null;
    const gb = inGreatBritain();

    // (1) The price cap: the family's own up-to-date figures if they have typed them in as a reference,
    // else Homewick's stored reference data (built-in, fetched or corrected by an admin). Typed-in figures are
    // for the quarter chosen with them, else the one they were entered in: until it begins the stored data stays
    // the cap, and after it ends a newer stored period takes over, once it has started.
    const stored = gb ? currentCap(on) : null;
    const typedFor = manual?.isPriceCap ? (manual.periodFrom ?? manual.asOf) : null;
    const typed = typedFor ? quarterOf(typedFor) : null;
    const typedEnded = typed !== null && on > typed.to;
    const startsOn = typed !== null && on < typed.from ? typed.from : null;
    const replaced = typedEnded && stored !== null && stored.row.periodFrom <= on && stored.row.periodTo > typed.to;
    const cap = !manual?.isPriceCap || replaced || startsOn ? stored : null;
    if (cap) {
      const row = cap.row;
      list.push({
        id: 'price-cap',
        name: `Ofgem price cap (${row.label})`,
        source: 'price-cap',
        electricityUnitRate: row.electricityUnitRate,
        electricityStandingCharge: row.electricityStandingCharge,
        gasUnitRate: row.gasUnitRate,
        gasStandingCharge: row.gasStandingCharge,
        asOf: row.periodFrom,
        url: PRICE_CAP_SOURCE_URL,
        periodTo: row.periodTo,
        basis: capBasis(row),
        ...(row.stale ? { staleSince: row.label } : {}),
      });
    }

    // (2) One supplier's published tariffs, when they have been fetched recently enough to trust.
    const supplier = kv.get<StoredSupplier>(KEY_SUPPLIER);
    let checkedAt: string | null = null;
    if (gb && supplier && state.now().getTime() - new Date(supplier.updatedAt).getTime() <= SUPPLIER_MAX_AGE_MS) {
      checkedAt = supplier.updatedAt;
      const asOf = localDate(safeTimezone(app.settings.get().timezone), new Date(supplier.updatedAt));
      for (const t of supplier.value.tariffs ?? []) {
        list.push({
          id: t.id,
          name: t.name,
          source: 'supplier',
          electricityUnitRate: t.electricityUnitRate,
          electricityStandingCharge: t.electricityStandingCharge,
          gasUnitRate: t.gasUnitRate,
          gasStandingCharge: t.gasStandingCharge,
          asOf,
          url: OCTOPUS_SITE,
        });
      }
    }

    // (3) A reference typed in by the family: a quote, or the current cap figures.
    if (manual && !replaced) {
      list.push({
        id: 'manual',
        name: manual.name,
        source: manual.isPriceCap ? 'price-cap' : 'manual',
        electricityUnitRate: manual.electricityUnitRate,
        electricityStandingCharge: manual.electricityStandingCharge,
        gasUnitRate: manual.gasUnitRate,
        gasStandingCharge: manual.gasStandingCharge,
        asOf: manual.asOf,
        url: manual.url ?? (manual.isPriceCap ? PRICE_CAP_SOURCE_URL : null),
        ...(typedEnded ? { periodTo: typed.to, staleSince: capPeriodLabel(typed.from, typed.to) } : {}),
        ...(startsOn ? { startsOn } : {}),
      });
    }
    return { list, checkedAt };
  }

  function comparison(): EnergyComparison {
    const { list, checkedAt } = sources();
    return compareEnergy({ tariff: tariff(), sources: list, today: today(), checkedAt, capApplies: inGreatBritain() });
  }

  /** The household's electricity region, from the cached lookup or a fresh one; the default when unknown. */
  async function region(): Promise<string> {
    const parts = postcodeParts(app.settings.get().postcode ?? '');
    if (!parts) return DEFAULT_GSP_REGION;
    const key = regionKey((parts.full ?? parts.outward).replace(' ', ''));
    const cached = kv.get<string>(key);
    if (cached && isGspRegion(cached.value) && state.now().getTime() - new Date(cached.updatedAt).getTime() <= REGION_TTL_MS) return cached.value;
    try {
      const found = await lookupRegion(parts.full ?? parts.outward);
      if (found && !state.closed) {
        kv.set(key, found, state.now().toISOString());
        return found;
      }
    } catch (err) {
      app.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'energy: could not look up the electricity region');
    }
    return cached && isGspRegion(cached.value) ? cached.value : DEFAULT_GSP_REGION;
  }

  async function refreshSupplier(maxAgeMs: number): Promise<boolean> {
    if (!inGreatBritain() || !hostReaches(app.config, 'energy-prices')) return false;
    const cached = kv.get<StoredSupplier>(KEY_SUPPLIER);
    const nowMs = state.now().getTime();
    if (cached && nowMs - new Date(cached.updatedAt).getTime() < maxAgeMs) return false;
    if (inFlight) return inFlight;
    // A failed fetch stores no prices to age, so it has a short pause of its own.
    if (lastFailureAt && nowMs - lastFailureAt < SUPPLIER_FAILED_PAUSE_MS) return false;
    inFlight = (async () => {
      try {
        const snapshot = await fetchSupplierTariffs(await region(), state.now());
        if (state.closed) return false;
        if (!snapshot) {
          lastFailureAt = state.now().getTime();
          app.log.info('energy: supplier tariffs are unavailable right now; carrying on without them');
          return false;
        }
        lastFailureAt = 0;
        kv.set(KEY_SUPPLIER, { region: snapshot.region, tariffs: snapshot.tariffs } satisfies StoredSupplier, state.now().toISOString());
        renewalsChanged(app);
        return true;
      } catch (err) {
        lastFailureAt = state.now().getTime();
        app.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'energy: supplier refresh failed');
        return false;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  /** Top up supplier prices without holding a page load up. Skipped when background work is off (tests, seeding). */
  function refreshInBackground(): void {
    if (app.config.disableJobs || state.closed) return;
    if (!tariff()) return; // nobody is using the energy check yet
    if (lastFailureAt && state.now().getTime() - lastFailureAt < SUPPLIER_RETRY_MS) return;
    void refreshSupplier(SUPPLIER_TTL_MS);
  }

  app.addHook('preClose', async () => {
    state.closed = true;
    if (inFlight) await Promise.race([inFlight, new Promise((resolve) => setTimeout(resolve, 1_000).unref())]);
  });

  /* ───────────────────────────────── Routes ───────────────────────────────── */

  // Grown-ups only: children and wall displays get 403 (the web never asks for them).
  app.get('/api/energy/tariff', { config: { adult: true } }, async (): Promise<EnergyTariff | null> => tariff());

  app.put('/api/energy/tariff', { config: { adult: true } }, async (req): Promise<EnergyTariff> => {
    const patch = parse(tariffSchema, req.body);
    const current = tariff();
    const next: StoredTariff = { ...EMPTY_TARIFF };
    for (const key of Object.keys(EMPTY_TARIFF) as (keyof StoredTariff)[]) {
      const value = patch[key] !== undefined ? patch[key] : current ? current[key] : EMPTY_TARIFF[key];
      (next as Record<string, unknown>)[key] = value;
    }
    if (next.type === 'variable') next.fixedUntil = null;
    requirePairs(next);
    kv.set(KEY_TARIFF, next, state.now().toISOString());
    renewalsChanged(app);
    refreshInBackground();
    return tariff()!;
  });

  app.get('/api/energy/comparison', { config: { adult: true } }, async (): Promise<EnergyComparison> => {
    refreshInBackground();
    return comparison();
  });

  app.post('/api/energy/comparison/refresh', { config: { adult: true } }, async (): Promise<EnergyComparison> => {
    await refreshSupplier(SUPPLIER_MIN_REFRESH_MS);
    return comparison();
  });

  app.get('/api/energy/references', { config: { adult: true } }, async (): Promise<EnergyReference[]> => comparison().references);

  app.put('/api/energy/references/manual', { config: { adult: true } }, async (req): Promise<EnergyReference> => {
    const input = parse(manualSchema, req.body);
    const period = input.isPriceCap && input.periodFrom ? quarterOf(input.periodFrom) : null;
    if (period && period.from > addDays(quarterOf(today()).to, 1)) throw badRequest('periodFrom: choose this quarter or the next one');
    const stored: StoredManual = {
      name: input.name,
      electricityUnitRate: input.electricityUnitRate,
      electricityStandingCharge: input.electricityStandingCharge,
      gasUnitRate: input.gasUnitRate ?? null,
      gasStandingCharge: input.gasStandingCharge ?? null,
      // A quote is only as good as the day it was given.
      asOf: input.asOf ?? today(),
      url: input.url ?? null,
      isPriceCap: input.isPriceCap ?? false,
      periodFrom: period?.from ?? null,
    };
    requirePairs(stored);
    kv.set(KEY_MANUAL, stored, state.now().toISOString());
    renewalsChanged(app);
    return comparison().references.find((r) => r.id === 'manual')!;
  });

  app.delete('/api/energy/references/manual', { config: { adult: true } }, async (): Promise<{ ok: true }> => {
    kv.remove(KEY_MANUAL);
    renewalsChanged(app);
    return { ok: true };
  });

  /* Price-cap reference data. */

  const NO_FILE_ON_CLOUD = 'Homewick Cloud can’t read a price file. Figures can be typed in.';
  /** Where the figures come from, and how that is going, is for an admin; and on Homewick Cloud, only one who set it up before. */
  const shownTo = (req: FastifyRequest): EnergyPriceCapOverview => {
    const cap = priceCap();
    const offered = req.auth?.role === 'admin' && (!app.config.cloud || !!cap.feed.url);
    // On Homewick Cloud a saved address can only be switched off or removed.
    if (offered && app.config.cloud) return { ...cap, feed: { ...cap.feed, lastAttemptAt: null, lastError: null, offered } };
    return offered ? { ...cap, feed: { ...cap.feed, offered } } : { ...cap, feed: { url: '', enabled: false, ...CAP_FEED_EMPTY, offered } };
  };

  app.get('/api/energy/price-cap', { config: { adult: true } }, async (req): Promise<EnergyPriceCapOverview> => shownTo(req));

  // Region and payment type are the household's own choice (any grown-up); the file address is admin-only.
  app.put('/api/energy/price-cap/settings', { config: { adult: true } }, async (req): Promise<EnergyPriceCapOverview> => {
    const input = parse(capSettingsSchema, req.body);
    if ((input.feedUrl !== undefined || input.feedEnabled !== undefined) && req.auth?.role !== 'admin') {
      throw forbidden('Only an admin can change where Homewick gets the price cap from');
    }
    if (app.config.cloud && ((input.feedUrl && input.feedUrl !== capSettings().feedUrl) || (input.feedEnabled && !capSettings().feedEnabled))) throw badRequest(NO_FILE_ON_CLOUD);
    const next: CapSettings = { ...capSettings() };
    if (input.feedUrl !== undefined) next.feedUrl = input.feedUrl;
    if (input.feedEnabled !== undefined) next.feedEnabled = input.feedEnabled;
    if (input.paymentType !== undefined) next.paymentType = input.paymentType;
    if (input.region !== undefined) next.region = input.region;
    if (next.feedEnabled && !next.feedUrl) throw badRequest('Enter the price-cap file’s web address before switching automatic updates on');
    const urlChanged = next.feedUrl !== capSettings().feedUrl;
    kv.set(KEY_CAP_SETTINGS, next, state.now().toISOString());
    if (urlChanged) {
      kv.set(KEY_CAP_FEED, CAP_FEED_EMPTY, state.now().toISOString());
      forgetFetchedCap();
    }
    if (input.feedEnabled === false || (input.feedUrl !== undefined && !next.feedUrl)) {
      const uses = next.feedUrl ? 'keeps the figures it has' : 'uses its own and typed-in figures';
      app.services.health?.report('energy-reference', { label: 'Energy price cap figures', status: 'off', ok: true, verified: false, message: `Automatic price-cap updates are off; Homewick ${uses}` });
    }
    renewalsChanged(app);
    return shownTo(req);
  });

  app.post('/api/energy/price-cap/fetch', { config: { admin: true } }, async (req): Promise<EnergyPriceCapOverview> => {
    if (app.config.cloud) throw badRequest(NO_FILE_ON_CLOUD);
    if (!capSettings().feedUrl) throw badRequest('Enter the price-cap file’s web address first');
    await fetchPriceCap();
    return shownTo(req);
  });

  app.put('/api/energy/price-cap/override', { config: { admin: true } }, async (req): Promise<EnergyPriceCapOverview> => {
    const input = parse(capOverrideSchema, req.body);
    const region = input.region ?? PRICE_CAP_REGION_GB;
    const paymentType = input.paymentType ?? 'direct-debit';
    const id = capRowId(input.periodFrom, region, paymentType);
    const stored = capStored();
    const seed = builtInCapRows();
    const prev = stored[id];
    const known = prev ?? seed[id];
    const periodTo = input.periodTo ?? known?.periodTo;
    if (!periodTo) throw badRequest('Enter the last day of the period too');
    if (periodTo < input.periodFrom) throw badRequest('The period must end after it starts');
    const label = input.label ?? known?.label ?? capPeriodLabel(input.periodFrom, periodTo);
    const before = mergeCapRows(stored, today()).find((r) => r.id === id) ?? null;
    const manual = { ...(prev?.manual ?? {}) };
    for (const f of CAP_FIGURES) {
      const v = input[f];
      if (v === undefined) continue;
      if (v === null) delete manual[f];
      else manual[f] = twoDp(v as number);
    }
    const at = state.now().toISOString();
    const next: StoredCapRow = { ...(prev ?? {}), periodFrom: input.periodFrom, periodTo, label, region, paymentType, manual, manualAt: at };
    const after = mergeCapRows({ ...stored, [id]: next }, today()).find((r) => r.id === id) ?? null;
    if (!after) throw badRequest('Enter at least the electricity unit rate and standing charge for a new period');
    // Gas comes as a pair: one figure on its own would be dropped silently.
    const gasHalf = (typeof manual.gasUnitRate === 'number') !== (typeof manual.gasStandingCharge === 'number');
    const baseHasGas = baseFigures(prev?.fetched, seed[id]?.builtIn)?.gasUnitRate != null;
    if (gasHalf && !baseHasGas) throw badRequest('Enter both gas figures, or neither');
    if (!Object.keys(manual).length && !prev?.fetched && !seed[id]) delete stored[id];
    else stored[id] = next;
    kv.set(KEY_CAP_ROWS, stored, at);
    const by = req.auth?.memberId ?? null;
    addCapHistory(
      CAP_FIGURES.filter((f) => (before ? before[f] : null) !== after[f]).map((f) => ({ at, by, source: 'manual' as const, rateId: id, label, field: f, from: before ? before[f] : null, to: after[f] })),
    );
    renewalsChanged(app);
    return shownTo(req);
  });

  app.delete('/api/energy/price-cap/override', { config: { admin: true } }, async (req): Promise<EnergyPriceCapOverview> => {
    const q = parse(
      z.object({ periodFrom: z.string().refine(isRealDate, 'expected a date'), region: capRegion.optional(), paymentType: z.enum(PRICE_CAP_PAYMENT_TYPES).optional() }),
      req.query,
    );
    const id = capRowId(q.periodFrom, q.region ?? PRICE_CAP_REGION_GB, q.paymentType ?? 'direct-debit');
    const stored = capStored();
    const prev = stored[id];
    if (!prev?.manual || !Object.keys(prev.manual).length) return shownTo(req);
    const before = mergeCapRows(stored, today()).find((r) => r.id === id) ?? null;
    const at = state.now().toISOString();
    const seed = builtInCapRows();
    if (!prev.fetched && !seed[id]) delete stored[id];
    else stored[id] = { ...prev, manual: {}, manualAt: undefined };
    kv.set(KEY_CAP_ROWS, stored, at);
    const after = mergeCapRows(stored, today()).find((r) => r.id === id) ?? null;
    const by = req.auth?.memberId ?? null;
    addCapHistory(
      CAP_FIGURES.filter((f) => (before ? before[f] : null) !== (after ? after[f] : null)).map((f) => ({
        at,
        by,
        source: 'manual' as const,
        rateId: id,
        label: prev.label,
        field: f,
        from: before ? before[f] : null,
        to: after ? after[f] : null,
      })),
    );
    renewalsChanged(app);
    return shownTo(req);
  });

  return { tariff, comparison, priceCap, fetchPriceCap, refreshSupplier };
}
