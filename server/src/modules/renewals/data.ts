/**
 * Reference data for renewals and the energy check — the one place to update
 * when a comparison site moves, a rule changes or Ofgem publishes a new cap.
 *
 * Nothing in here is fetched: Homewick has no way to get a personal insurance
 * quote or a whole-of-market energy comparison. These are the well-known
 * places a family would go to compare, plus the published reference figures
 * Homewick uses to sanity-check an energy tariff.
 */
import type { IsoDate, RenewalKind } from '@homewick/shared';

export interface CompareLink {
  label: string;
  url: string;
}

export const RENEWAL_KINDS = [
  'car-insurance',
  'home-insurance',
  'energy',
  'broadband',
  'mobile',
  'mot',
  'car-tax',
  'breakdown-cover',
  'pet-insurance',
  'life-insurance',
  'travel-insurance',
  'tv-licence',
  'boiler-service',
  'subscription',
  'passport',
  'other',
] as const satisfies readonly RenewalKind[];

export interface KindInfo {
  /** How the kind reads mid-sentence: "car insurance". */
  noun: string;
  /**
   * The "shop-around window" opens this many days before the date — the point
   * at which acting gets the best result for this kind of renewal.
   */
  shopFromDays: number;
  /** Default `remindDaysBefore`, soonest last. */
  reminders: number[];
  /** Months between renewals when the family does not say (null would be a one-off). Default 12. */
  repeatMonths?: number;
  links: CompareLink[];
}

/** The shop-around window closes (and "due soon" begins) a week before the date. */
export const DUE_SOON_DAYS = 7;

const GOV = 'https://www.gov.uk';

export const KINDS: Record<RenewalKind, KindInfo> = {
  'car-insurance': {
    noun: 'car insurance',
    // Quotes are typically cheapest roughly three to four weeks before the renewal date.
    shopFromDays: 28,
    reminders: [28, 14, 3],
    links: [
      { label: 'Compare the Market', url: 'https://www.comparethemarket.com/car-insurance/' },
      { label: 'MoneySuperMarket', url: 'https://www.moneysupermarket.com/car-insurance/' },
      { label: 'Confused.com', url: 'https://www.confused.com/car-insurance' },
      { label: 'Go.Compare', url: 'https://www.gocompare.com/car-insurance/' },
    ],
  },
  'home-insurance': {
    noun: 'home insurance',
    shopFromDays: 28,
    reminders: [28, 14, 3],
    links: [
      { label: 'Compare the Market', url: 'https://www.comparethemarket.com/home-insurance/' },
      { label: 'MoneySuperMarket', url: 'https://www.moneysupermarket.com/home-insurance/' },
      { label: 'Confused.com', url: 'https://www.confused.com/home-insurance' },
      { label: 'Go.Compare', url: 'https://www.gocompare.com/home-insurance/' },
    ],
  },
  energy: {
    noun: 'energy deal',
    // Suppliers cannot charge exit fees in the last 49 days of a fixed deal.
    shopFromDays: 49,
    reminders: [49, 28, 7],
    links: [], // filled in from ENERGY_LINKS below
  },
  broadband: {
    noun: 'broadband contract',
    shopFromDays: 30,
    reminders: [30, 14, 3],
    links: [
      { label: 'Uswitch', url: 'https://www.uswitch.com/broadband/' },
      { label: 'MoneySuperMarket', url: 'https://www.moneysupermarket.com/broadband/' },
      { label: 'Compare the Market', url: 'https://www.comparethemarket.com/broadband/' },
    ],
  },
  mobile: {
    noun: 'mobile contract',
    shopFromDays: 30,
    reminders: [30, 14, 3],
    links: [
      { label: 'Uswitch', url: 'https://www.uswitch.com/mobiles/' },
      { label: 'MoneySuperMarket', url: 'https://www.moneysupermarket.com/mobile-phones/' },
    ],
  },
  mot: {
    noun: 'MOT',
    // An MOT can be done up to a month (minus a day) early and keep the same renewal date.
    shopFromDays: 30,
    reminders: [30, 7],
    links: [
      { label: 'GOV.UK: check MOT status', url: `${GOV}/check-mot-status` },
      { label: 'GOV.UK: check MOT history', url: `${GOV}/check-mot-history` },
      { label: 'GOV.UK: getting an MOT', url: `${GOV}/getting-an-mot` },
    ],
  },
  'car-tax': {
    noun: 'vehicle tax',
    shopFromDays: 21,
    reminders: [14, 3],
    links: [
      { label: 'GOV.UK: tax your vehicle', url: `${GOV}/vehicle-tax` },
      { label: 'GOV.UK: check if a vehicle is taxed', url: `${GOV}/check-vehicle-tax` },
    ],
  },
  'breakdown-cover': {
    noun: 'breakdown cover',
    shopFromDays: 21,
    reminders: [21, 7],
    links: [
      { label: 'MoneySuperMarket', url: 'https://www.moneysupermarket.com/breakdown-cover/' },
      { label: 'Compare the Market', url: 'https://www.comparethemarket.com/breakdown-cover/' },
      { label: 'Confused.com', url: 'https://www.confused.com/breakdown-cover' },
    ],
  },
  'pet-insurance': {
    noun: 'pet insurance',
    shopFromDays: 21,
    reminders: [21, 7],
    links: [
      { label: 'Compare the Market', url: 'https://www.comparethemarket.com/pet-insurance/' },
      { label: 'MoneySuperMarket', url: 'https://www.moneysupermarket.com/pet-insurance/' },
      { label: 'Go.Compare', url: 'https://www.gocompare.com/pet-insurance/' },
    ],
  },
  'life-insurance': {
    noun: 'life insurance',
    shopFromDays: 21,
    reminders: [14, 3],
    links: [
      { label: 'Compare the Market', url: 'https://www.comparethemarket.com/life-insurance/' },
      { label: 'MoneySuperMarket', url: 'https://www.moneysupermarket.com/life-insurance/' },
    ],
  },
  'travel-insurance': {
    noun: 'travel insurance',
    shopFromDays: 21,
    reminders: [21, 7],
    links: [
      { label: 'Compare the Market', url: 'https://www.comparethemarket.com/travel-insurance/' },
      { label: 'MoneySuperMarket', url: 'https://www.moneysupermarket.com/travel-insurance/' },
      { label: 'GOV.UK: foreign travel insurance', url: `${GOV}/guidance/foreign-travel-insurance` },
    ],
  },
  'tv-licence': {
    noun: 'TV licence',
    shopFromDays: 21,
    reminders: [14, 3],
    links: [
      { label: 'TV Licensing', url: 'https://www.tvlicensing.co.uk/' },
      { label: 'TV Licensing: check if you need one', url: 'https://www.tvlicensing.co.uk/check-if-you-need-one' },
      { label: 'GOV.UK: TV licence', url: `${GOV}/tv-licence` },
    ],
  },
  'boiler-service': {
    noun: 'boiler service',
    shopFromDays: 21,
    reminders: [28, 7],
    links: [{ label: 'Gas Safe Register: find an engineer', url: 'https://www.gassaferegister.co.uk/' }],
  },
  subscription: {
    noun: 'subscription',
    shopFromDays: 21,
    reminders: [3],
    repeatMonths: 1,
    links: [],
  },
  passport: {
    noun: 'passport',
    shopFromDays: 21,
    // Many countries want months of validity left, so the nudges start early.
    reminders: [180, 90, 30],
    // An adult passport lasts ten years.
    repeatMonths: 120,
    links: [
      { label: 'GOV.UK: renew or replace an adult passport', url: `${GOV}/renew-adult-passport` },
      { label: 'GOV.UK: get a passport for a child', url: `${GOV}/get-a-child-passport` },
    ],
  },
  other: {
    noun: 'renewal',
    shopFromDays: 21,
    reminders: [14, 3],
    links: [],
  },
};

/* ─────────────────────────────────── Energy ─────────────────────────────────── */

export const ENERGY_LINKS: CompareLink[] = [
  { label: 'Ofgem: energy price cap', url: 'https://www.ofgem.gov.uk/energy-price-cap' },
  { label: 'Citizens Advice: compare energy prices', url: 'https://energycompare.citizensadvice.org.uk/' },
  { label: 'Uswitch', url: 'https://www.uswitch.com/gas-electricity/' },
  { label: 'MoneySuperMarket', url: 'https://www.moneysupermarket.com/gas-and-electricity/' },
  { label: 'MoneySavingExpert: Cheap Energy Club', url: 'https://www.moneysavingexpert.com/cheapenergyclub/' },
];
KINDS.energy.links = ENERGY_LINKS;

/**
 * Yearly usage assumed when the family has not entered their own: Ofgem's
 * "typical domestic consumption values" for a medium household (2,700 kWh of
 * electricity and 11,500 kWh of gas a year) — the same figures behind the
 * headline price-cap number.
 */
export const TYPICAL_USAGE = { electricityKwh: 2_700, gasKwh: 11_500 } as const;

export interface PriceCapPeriod {
  /** "Jan–Mar 2026" */
  label: string;
  /** First and last day the figures apply (inclusive). */
  from: IsoDate;
  to: IsoDate;
  /** Pence per kWh / pence per day, including VAT. */
  electricityUnitRate: number;
  electricityStandingCharge: number;
  gasUnitRate: number;
  gasStandingCharge: number;
}

/**
 * Ofgem default tariff cap ("the price cap"), Great Britain average for a
 * customer paying by Direct Debit on a single-rate meter, including VAT.
 * Regional figures differ by a penny or so either way.
 *
 * The cap changes every three months. These rows are only the figures Homewick
 * ships with (the "built-in" seed of the stored reference data in energy.ts):
 * an admin can point Homewick at a price-cap file or type a newer period in on
 * the energy page, and any figure can be corrected by hand. Add a new period
 * at the BOTTOM when Ofgem announces one. The comparison says plainly when the
 * newest period Homewick has has ended.
 *
 * Source for both rows: the rates table on Ofgem's "Energy price cap" page.
 * Each row reproduces the headline typical-household figure when multiplied
 * out with TYPICAL_USAGE (£1,755 and £1,758 a year respectively).
 */
export const PRICE_CAP_SOURCE_URL = 'https://www.ofgem.gov.uk/energy-price-cap';
export const PRICE_CAP_PERIODS: PriceCapPeriod[] = [
  {
    label: 'Oct–Dec 2025',
    from: '2025-10-01',
    to: '2025-12-31',
    electricityUnitRate: 26.35,
    electricityStandingCharge: 53.68,
    gasUnitRate: 6.29,
    gasStandingCharge: 34.03,
  },
  {
    label: 'Jan–Mar 2026',
    from: '2026-01-01',
    to: '2026-03-31',
    electricityUnitRate: 27.69,
    electricityStandingCharge: 54.75,
    gasUnitRate: 5.93,
    gasStandingCharge: 35.09,
  },
];

/**
 * Kept for older callers: a cap period lasts about 91 days. Figures are now marked stale as soon as the
 * day after their period ends (`PriceCapPeriod.to`), which is what the family needs to know.
 */
export const PRICE_CAP_STALE_AFTER_DAYS = 100;

/**
 * The built-in price-cap reference data: the periods above, as Great Britain average figures for a
 * Direct Debit customer. Stored figures (fetched from the admin's file, or typed in by an admin) sit
 * on top of these, figure by figure; these are never changed by the app.
 */
export const PRICE_CAP_REGION_GB = 'gb';
export const PRICE_CAP_PAYMENT_TYPES = ['direct-debit', 'standard-credit', 'prepayment'] as const;
export const PRICE_CAP_PAYMENT_WORDS: Record<(typeof PRICE_CAP_PAYMENT_TYPES)[number], string> = {
  'direct-debit': 'Direct Debit',
  'standard-credit': 'paying on receipt of a bill',
  prepayment: 'prepayment',
};
/** The format name a price-cap file must declare (see `EnergyPriceCapFile` in @homewick/shared). */
export const PRICE_CAP_FILE_FORMAT = 'homewick-energy-price-cap';
/** The format's name before 0.8.7: files that still say it are read the same way. */
export const LEGACY_PRICE_CAP_FILE_FORMAT = 'hearth-energy-price-cap';
/** How often an enabled price-cap file is fetched again. */
export const PRICE_CAP_FETCH_EVERY_MS = 24 * 60 * 60_000;
/** A price-cap file bigger than this is refused (a real one is a few kilobytes). */
export const PRICE_CAP_MAX_BYTES = 512 * 1024;

/** A supplier or hand-entered reference must beat the current tariff by more than this (£/year, after exit fees) to say "switch". */
export const SWITCH_THRESHOLD_POUNDS = 50;

/** Fixed deals can be left without exit fees in their final 49 days. */
export const EXIT_FEE_FREE_DAYS = 49;

/* ─────────────────────────── Octopus Energy public API ──────────────────────── */

export const OCTOPUS_API = 'https://api.octopus.energy/v1';
export const OCTOPUS_SITE = 'https://octopus.energy/';

/** Electricity distribution regions (grid supply point groups) used in tariff codes. */
export const GSP_REGIONS: Record<string, string> = {
  _A: 'Eastern England',
  _B: 'East Midlands',
  _C: 'London',
  _D: 'Merseyside and North Wales',
  _E: 'West Midlands',
  _F: 'North East England',
  _G: 'North West England',
  _H: 'Southern England',
  _J: 'South East England',
  _K: 'South Wales',
  _L: 'South West England',
  _M: 'Yorkshire',
  _N: 'Southern Scotland',
  _P: 'Northern Scotland',
};

/** Name of a price-cap region: 'gb' or an electricity region code. */
export const capRegionName = (region: string): string => (region === PRICE_CAP_REGION_GB ? 'Great Britain average' : (GSP_REGIONS[region] ?? region));

/** Used when the household has no postcode (or it cannot be matched): a mid-priced region. */
export const DEFAULT_GSP_REGION = '_C';
