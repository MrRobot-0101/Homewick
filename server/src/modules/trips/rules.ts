/**
 * Passport and travel-document rules of thumb, and the calendar maths behind them.
 * Pure functions only — no database, no clock — so every rule can be tested with plain dates.
 *
 * These are guidance taken from GOV.UK foreign travel advice, which is written for British passport
 * holders: a small, dated table (RULES_REVIEWED) of destinations, each linked to its GOV.UK entry
 * requirements page. Irish and EU / EEA / Swiss citizens are covered only where they travel freely.
 * Entry rules change and vary by country and nationality, so every result is worded as something to
 * check, and anything the table does not cover says plainly that it could not be checked.
 */
import type { IsoDate, TravelDocumentStatus, TravelDocumentType, TravellerNationality, TripCountry, TripDocumentCheckLevel, TripPassportRule } from '@homewick/shared';

/* ───────────────────────────────── Date maths ──────────────────────────────── */

const DAY = 86_400_000;

/** A real calendar day in YYYY-MM-DD form (rejects 2026-02-30). */
export function isRealDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
}

/**
 * Add calendar months, keeping the day of the month and clamping to the end of a shorter month:
 * 31 Aug + 6 months = 28 Feb (29 in a leap year). Negative values go backwards.
 */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const [y, m, d] = date.split('-').map(Number);
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = index - year * 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

/** Add calendar years (29 Feb lands on 28 Feb in a non-leap year). */
export const addYears = (date: IsoDate, years: number): IsoDate => addMonths(date, years * 12);

/** "3 March 2027". */
export function longDate(date: IsoDate): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}

/* ──────────────────────────────── Country table ────────────────────────────── */

/**
 * When the table below was last reviewed against GOV.UK foreign travel advice, and where it comes from.
 * Shown to people beside every passport check. Update the date whenever the table is checked again.
 */
export const RULES_REVIEWED: IsoDate = '2026-12-07';
export const RULES_SOURCE = 'GOV.UK foreign travel advice (entry requirements)';

/** How long a passport has to stay valid, counted from the day you arrive or the day you leave. */
export interface Validity {
  months?: number;
  days?: number;
  from: 'arrival' | 'departure';
}

/**
 * A traveller's nationality, as far as entry rules go. GOV.UK writes its entry requirements for British
 * passport holders, so the table is mostly about them; Irish and EU / EEA / Swiss citizens are covered only
 * where they can travel freely (inside the EU, the EEA and Switzerland). Anything else is not in the table.
 */
export type NationalityGroup = TravellerNationality;

/** What a non-British passport holder needs, where the table knows: `free` = a valid passport (or EU ID card) for the stay. */
type OtherRule = 'free';

interface CountryEntry {
  name: string;
  /** The rule for British passport holders. */
  rule: TripPassportRule;
  /** Slug of the gov.uk foreign travel advice page; omitted where there is none (the UK itself). */
  slug?: string;
  aliases?: string[];
  note?: string;
  /** For `six-months` and `validity`: the period the passport has to cover. */
  validity?: Validity;
  /** Rules for Irish and EU / EEA / Swiss citizens, where the table has them. */
  others?: Partial<Record<'irish' | 'eu', OtherRule>>;
}

const SCHENGEN_NOTE =
  'Border checks in Europe now take fingerprints and a photo (the Entry/Exit System), and a travel authorisation called ETIAS is being brought in — check GOV.UK for whether you need one yet.';

const FREE: CountryEntry['others'] = { irish: 'free', eu: 'free' };
const schengen = (name: string, slug: string, aliases?: string[]): CountryEntry => ({ name, rule: 'schengen', slug, aliases, note: SCHENGEN_NOTE, others: FREE });
const sixMonths = (name: string, slug: string, aliases?: string[], note?: string): CountryEntry => ({
  name,
  rule: 'six-months',
  slug,
  aliases,
  note,
  validity: { months: 6, from: 'arrival' },
});
const validity = (name: string, slug: string, period: Validity, aliases?: string[], note?: string): CountryEntry => ({ name, rule: 'validity', slug, aliases, note, validity: period });
const stay = (name: string, slug: string, aliases?: string[], note?: string): CountryEntry => ({ name, rule: 'stay', slug, aliases, note });

const CTA_NOTE = 'British and Irish citizens do not need a passport by law, but most airlines and ferry companies ask for photo ID — check what yours accepts, especially for children.';

/**
 * The small table the checks run on — deliberately short, and every entry links to its GOV.UK entry
 * requirements page (its source). A place that is not listed (by name or alias) is NOT given a default
 * rule: Homewick says it could not check, and points to GOV.UK. There is no "six months everywhere" rule:
 * six months is listed only for the countries that ask for it.
 *
 * Reviewed on RULES_REVIEWED from GOV.UK guidance as known then; it could not be checked live while this
 * was written, so every result is worded as something to check, with the link.
 */
const COUNTRIES: CountryEntry[] = [
  {
    name: 'United Kingdom',
    rule: 'home',
    aliases: ['uk', 'great britain', 'britain', 'england', 'scotland', 'wales', 'northern ireland', 'n ireland', 'n. ireland', 'ni', 'gb', 'united kingdom of great britain and northern ireland'],
  },
  { name: 'Ireland', rule: 'cta', slug: 'ireland', aliases: ['republic of ireland', 'eire', 'éire', 'southern ireland'], note: CTA_NOTE, others: { eu: 'free' } },
  { name: 'Isle of Man', rule: 'cta', note: CTA_NOTE },
  { name: 'Jersey', rule: 'cta', note: CTA_NOTE },
  { name: 'Guernsey', rule: 'cta', note: CTA_NOTE, aliases: ['channel islands', 'alderney', 'sark'] },

  // Schengen area (and Cyprus), where GOV.UK gives the same rule for British passports.
  schengen('Austria', 'austria'),
  schengen('Belgium', 'belgium'),
  schengen('Bulgaria', 'bulgaria'),
  schengen('Croatia', 'croatia'),
  schengen('Cyprus', 'cyprus'),
  schengen('Czechia', 'czech-republic', ['czech republic']),
  schengen('Denmark', 'denmark'),
  schengen('Estonia', 'estonia'),
  schengen('Finland', 'finland'),
  schengen('France', 'france', ['corsica', 'corse']),
  schengen('Germany', 'germany'),
  schengen('Greece', 'greece', ['crete', 'corfu', 'rhodes', 'kos', 'zante', 'zakynthos', 'santorini', 'mykonos', 'kefalonia', 'cephalonia', 'skiathos', 'greek islands']),
  schengen('Hungary', 'hungary'),
  schengen('Iceland', 'iceland'),
  schengen('Italy', 'italy', ['sardinia', 'sicily', 'sardegna', 'sicilia']),
  schengen('Latvia', 'latvia'),
  schengen('Liechtenstein', 'liechtenstein'),
  schengen('Lithuania', 'lithuania'),
  schengen('Luxembourg', 'luxembourg'),
  schengen('Malta', 'malta', ['gozo']),
  schengen('Netherlands', 'netherlands', ['the netherlands', 'holland']),
  schengen('Norway', 'norway'),
  schengen('Poland', 'poland'),
  schengen('Portugal', 'portugal', ['madeira', 'algarve', 'azores']),
  schengen('Romania', 'romania'),
  schengen('Slovakia', 'slovakia'),
  schengen('Slovenia', 'slovenia'),
  schengen('Spain', 'spain', [
    'canary islands',
    'canaries',
    'balearic islands',
    'balearics',
    'tenerife',
    'lanzarote',
    'fuerteventura',
    'gran canaria',
    'la palma',
    'la gomera',
    'majorca',
    'mallorca',
    'menorca',
    'minorca',
    'ibiza',
    'formentera',
  ]),
  schengen('Sweden', 'sweden'),
  schengen('Switzerland', 'switzerland'),
  schengen('Andorra', 'andorra'),
  schengen('Monaco', 'monaco'),
  schengen('San Marino', 'san-marino'),
  schengen('Vatican City', 'italy', ['vatican']),

  // Countries that ask for six months on a British passport on the day you arrive.
  sixMonths('Egypt', 'egypt'),
  sixMonths('India', 'india', ['goa'], 'You usually need a visa (or e-Visa) before you travel.'),
  sixMonths('Indonesia', 'indonesia', ['bali']),
  sixMonths('Israel', 'israel'),
  sixMonths('Jordan', 'jordan'),
  sixMonths('Kenya', 'kenya'),
  sixMonths('Malaysia', 'malaysia'),
  sixMonths('Singapore', 'singapore'),
  sixMonths('Sri Lanka', 'sri-lanka'),
  sixMonths('Thailand', 'thailand', ['phuket']),
  sixMonths('United Arab Emirates', 'united-arab-emirates', ['uae', 'dubai', 'abu dhabi']),
  sixMonths('Vietnam', 'vietnam'),

  // A set time left on the passport.
  validity('Turkey', 'turkey', { days: 150, from: 'arrival' }, ['türkiye', 'turkiye']),
  validity('South Africa', 'south-africa', { days: 30, from: 'departure' }, [], 'You usually also need at least two blank pages in your passport.'),
  validity('New Zealand', 'new-zealand', { months: 3, from: 'departure' }, [], 'You usually need an NZeTA before you travel — check before you book.'),

  // Places where a British passport has to cover the stay (other paperwork may apply).
  stay('United States', 'usa', ['usa', 'us', 'america', 'united states of america', 'florida', 'new york', 'orlando'], 'Most visitors need an ESTA travel authorisation before flying — apply on the official US government site, and save it under Passports and documents.'),
  stay('Canada', 'canada', [], 'Flying in usually needs an eTA travel authorisation — check before you book.'),
  stay('Australia', 'australia', [], 'You need a visa or an eVisitor / ETA before you travel — check which applies.'),
  stay('Gibraltar', 'gibraltar', [], 'Gibraltar is a British Overseas Territory but has its own border — take your passport.'),
  stay('Mexico', 'mexico', ['cancun']),
  stay('Japan', 'japan'),
];

const norm = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const BY_NAME = new Map<string, CountryEntry>();
for (const c of COUNTRIES) {
  BY_NAME.set(norm(c.name), c);
  for (const alias of c.aliases ?? []) BY_NAME.set(norm(alias), c);
}

export const ADVICE_INDEX = 'https://www.gov.uk/foreign-travel-advice';

/** The countries Homewick knows a rule for, A–Z (the web offers these as a pick-list). */
export function countryList(): TripCountry[] {
  return COUNTRIES.map((c) => ({ name: c.name, rule: c.rule, aliases: [...(c.aliases ?? [])] })).sort((a, b) => a.name.localeCompare(b.name));
}

export interface CountryRule {
  /** Null when no country was given, or one Homewick does not recognise. */
  rule: TripPassportRule | null;
  /** False when a country was given that is not in the table (by name or alias). */
  known: boolean;
  /** The table's name for it ("Spain" for "Tenerife"); null when none. */
  country: string | null;
  summary: string;
  note: string | null;
  adviceUrl: string;
  validity: Validity | null;
  /** Rules for Irish and EU / EEA / Swiss passport holders, where the table has them. */
  others: Partial<Record<'irish' | 'eu', OtherRule>>;
}

const CANT_BE_SURE = 'Homewick can’t be sure — check the entry requirements on GOV.UK before you book.';
/** The words every "we could not check" advisory starts with. */
export const COULD_NOT_CHECK = 'We couldn’t check this — see the official entry requirements';

/** "6 months", "150 days". */
export function periodText(v: Validity): string {
  if (v.days) return `${v.days} ${v.days === 1 ? 'day' : 'days'}`;
  const m = v.months ?? 0;
  return `${m} ${m === 1 ? 'month' : 'months'}`;
}
const anchorText = (v: Validity): string => (v.from === 'arrival' ? 'from the day you arrive' : 'after the day you leave');

/** The day a passport has to last until, under a validity rule, for a trip. */
export function validUntil(v: Validity, trip: { startDate: IsoDate; endDate: IsoDate }): IsoDate {
  const from = v.from === 'arrival' ? trip.startDate : trip.endDate;
  if (v.days) return new Date(Date.parse(`${from}T00:00:00Z`) + v.days * DAY).toISOString().slice(0, 10);
  return addMonths(from, v.months ?? 0);
}

function summaryFor(entry: CountryEntry): string {
  switch (entry.rule) {
    case 'home':
      return 'No passport needed for a trip within the UK.';
    case 'cta':
      return 'British and Irish citizens need no passport by law, but take photo ID.';
    case 'schengen':
      return 'Most of Europe, for British passports: issued less than 10 years before the day you arrive, and valid for at least 3 months after the day you leave.';
    case 'six-months':
    case 'validity':
      return `${entry.name}, for British passports: usually valid for at least ${periodText(entry.validity!)} ${anchorText(entry.validity!)}. ${CANT_BE_SURE}`;
    case 'stay':
      return `${entry.name}, for British passports: usually valid for the whole of your stay. ${CANT_BE_SURE}`;
  }
}

/** Which rule set applies to a destination country, by name or alias ("Tenerife" → Spain). */
export function ruleForCountry(country: string): CountryRule {
  const key = norm(country);
  if (!key) return { rule: null, known: false, country: null, summary: 'Add the country to check passports for this trip.', note: null, adviceUrl: ADVICE_INDEX, validity: null, others: {} };
  const entry = BY_NAME.get(key);
  if (!entry) {
    return {
      rule: null,
      known: false,
      country: null,
      summary: `${COULD_NOT_CHECK}. Homewick has no entry rules for “${country.trim()}” — choose the country it is in.`,
      note: null,
      adviceUrl: ADVICE_INDEX,
      validity: null,
      others: {},
    };
  }
  return {
    rule: entry.rule,
    known: true,
    country: entry.name,
    summary: summaryFor(entry),
    note: entry.note ?? null,
    adviceUrl: entry.slug ? `${ADVICE_INDEX}/${entry.slug}/entry-requirements` : ADVICE_INDEX,
    validity: entry.validity ?? null,
    others: { ...(entry.others ?? {}) },
  };
}

/** Countries whose citizens travel freely within the EU, the EEA and Switzerland. */
const EU_EEA_SWISS = new Set(
  [
    'Austria', 'Belgium', 'Bulgaria', 'Croatia', 'Cyprus', 'Czechia', 'Denmark', 'Estonia', 'Finland', 'France', 'Germany', 'Greece', 'Hungary',
    'Iceland', 'Italy', 'Latvia', 'Liechtenstein', 'Lithuania', 'Luxembourg', 'Malta', 'Netherlands', 'Norway', 'Poland', 'Portugal', 'Romania',
    'Slovakia', 'Slovenia', 'Spain', 'Sweden', 'Switzerland',
  ],
);

/** Which nationality group a passport's issuing country puts its holder in; null when blank. */
export function groupOfCountry(issuedBy: string): NationalityGroup | null {
  const key = norm(issuedBy);
  if (!key) return null;
  if (['british', 'uk citizen', 'british citizen'].includes(key)) return 'british';
  if (key === 'irish') return 'irish';
  const entry = BY_NAME.get(key);
  if (!entry) return 'other';
  if (entry.name === 'United Kingdom') return 'british';
  if (entry.name === 'Ireland') return 'irish';
  return EU_EEA_SWISS.has(entry.name) ? 'eu' : 'other';
}

export const NATIONALITY_LABEL: Record<NationalityGroup, string> = {
  british: 'British',
  irish: 'Irish',
  eu: 'EU, EEA or Swiss',
  other: 'another nationality',
};

/* ──────────────────────────────── Passport check ───────────────────────────── */

export interface PassportFacts {
  /** Issuing country; blank = not said. */
  issuedBy: string;
  issueDate: IsoDate | null;
  expiryDate: IsoDate | null;
}

export interface CheckResult {
  level: TripDocumentCheckLevel;
  /** Machine-readable reason, for tests and for telling warnings apart. */
  code:
    | 'ok'
    | 'usual-rule'
    | 'missing'
    | 'no-expiry'
    | 'expired-before-return'
    | 'three-months'
    | 'ten-years'
    | 'no-issue-date'
    | 'six-months'
    | 'six-months-return'
    | 'validity'
    | 'unknown-country'
    | 'no-nationality'
    | 'nationality-mismatch'
    | 'not-in-table'
    /** No passport needed (British or Irish citizens in the Common Travel Area): no line is shown. */
    | 'not-needed';
  title: string;
  detail: string;
}

/** The rules a passport is checked against: everything but `home`, plus a place Homewick does not recognise. */
export type PassportRuleToCheck = 'cta' | 'schengen' | 'six-months' | 'validity' | 'stay' | 'unknown';

export interface PassportCheckOptions {
  /** The country's name, for the wording ("Turkey"); or, for `unknown`, the place as typed. */
  country?: string;
  /** For `six-months` (default 6 months from arrival) and `validity`. */
  validity?: Validity | null;
  /**
   * The traveller's nationality as saved for them (undefined = not asked, and the passport's issuing
   * country decides). When both are known and disagree, Homewick will not guess which rules apply.
   */
  nationality?: NationalityGroup | null;
  /** Rules for Irish and EU / EEA / Swiss citizens. Defaults to free travel for `schengen`, none otherwise. */
  others?: Partial<Record<'irish' | 'eu', OtherRule>>;
}

/** Whose rules apply: the passport's issuing country and the saved nationality, when they agree. */
export function nationalityFor(saved: NationalityGroup | null | undefined, passport: PassportFacts | null): { group: NationalityGroup | null; mismatch: boolean } {
  const fromPassport = passport ? groupOfCountry(passport.issuedBy) : null;
  const fromTraveller = saved ?? null;
  if (fromPassport && fromTraveller && fromPassport !== fromTraveller) return { group: null, mismatch: true };
  return { group: fromPassport ?? fromTraveller, mismatch: false };
}

/** A "we could not check" line: always the same opening words, then why. */
const advisory = (code: CheckResult['code'], name: string, why: string): CheckResult => ({
  level: 'check',
  code,
  title: `${name}: we couldn’t check this — see the official entry requirements`,
  detail: why,
});

/**
 * Check one traveller's passport against a trip.
 * Outside Schengen the result is never a bare "looks fine": the best it says is that the passport
 * meets the usual rule Homewick knows, and to check GOV.UK. Whenever the destination or nationality is
 * not in the table, or something needed is missing, it says it could not check — never that it is fine.
 */
export function checkPassport(
  rule: PassportRuleToCheck,
  passport: PassportFacts | null,
  trip: { startDate: IsoDate; endDate: IsoDate },
  name: string,
  opts: PassportCheckOptions = {},
): CheckResult {
  const where = opts.country?.trim() || 'this country';
  const who = nationalityFor(opts.nationality, passport);
  const others = opts.others ?? (rule === 'schengen' ? FREE! : {});

  // British and Irish citizens need no passport within the Common Travel Area.
  if (rule === 'cta' && !who.mismatch && (who.group === 'british' || who.group === 'irish')) {
    return { level: 'ok', code: 'not-needed', title: `${name} doesn’t need a passport for ${where}`, detail: CTA_NOTE };
  }
  if (!passport) {
    if (rule === 'cta' && who.group === null) {
      return advisory('no-nationality', name, `Add ${name}’s nationality under Passports and documents: British and Irish citizens need no passport here by law, but other people usually do.`);
    }
    return {
      level: 'missing',
      code: 'missing',
      title: `No passport details saved for ${name}`,
      detail: `${COULD_NOT_CHECK}, or add the issue and expiry dates so Homewick can check them against this trip.`,
    };
  }
  if (!passport.expiryDate) {
    return { level: 'missing', code: 'no-expiry', title: `${name}’s passport has no expiry date saved`, detail: `${COULD_NOT_CHECK}, or add the expiry date so Homewick can check it against this trip.` };
  }
  const expiry = passport.expiryDate;
  const expires = longDate(expiry);

  // The one thing that is certain everywhere: it has to last until you are home.
  if (expiry < trip.endDate) {
    const before = expiry < trip.startDate ? 'before you leave' : 'before you get home';
    return {
      level: 'problem',
      code: 'expired-before-return',
      title: `${name}’s passport runs out ${before}`,
      detail: `It expires on ${expires}. It needs renewing before this trip — allow several weeks, more in spring and summer.`,
    };
  }

  if (rule === 'unknown') {
    return advisory('unknown-country', name, `Homewick has no entry rules for “${where}”. Choose the country it is in so Homewick can check ${name}’s passport (valid until ${expires}), or check GOV.UK.`);
  }
  if (who.mismatch) {
    return advisory(
      'nationality-mismatch',
      name,
      `${name}’s saved nationality and the country that issued the passport saved for them don’t match, so Homewick can’t tell which rules apply. Check which passport they are travelling on.`,
    );
  }
  if (who.group === null) {
    return advisory('no-nationality', name, `Add ${name}’s nationality, or the country that issued their passport, under Passports and documents — entry rules depend on it.`);
  }

  if (who.group !== 'british') {
    const other = who.group === 'other' ? undefined : others[who.group];
    if (other === 'free') return { level: 'ok', code: 'ok', title: `${name}’s passport looks fine for this trip`, detail: `Valid until ${expires}. ${NATIONALITY_LABEL[who.group]} citizens can travel here on a valid passport or national identity card.` };
    return advisory('not-in-table', name, `Homewick’s rules for ${where} only cover British passports, and ${name} has ${who.group === 'other' ? 'another nationality' : `an ${NATIONALITY_LABEL[who.group]} passport`}.`);
  }

  const usual: CheckResult = {
    level: 'ok',
    code: 'usual-rule',
    title: `${name}’s passport meets the usual rule Homewick knows for ${opts.country?.trim() || 'this country'}`,
    detail: `Valid until ${expires}. Check the entry requirements on GOV.UK before you book — rules change.`,
  };

  if (rule === 'cta') return { level: 'ok', code: 'not-needed', title: `${name} doesn’t need a passport for ${where}`, detail: CTA_NOTE };

  if (rule === 'schengen') {
    const needsUntil = addMonths(trip.endDate, 3);
    if (expiry < needsUntil) {
      return {
        level: 'problem',
        code: 'three-months',
        title: `${name}’s passport runs out too soon for this trip`,
        detail: `Most of Europe wants a British passport valid for at least 3 months after the day you leave — so until ${longDate(needsUntil)}. This one expires on ${expires}. Renew it before you go, and check the rules on GOV.UK.`,
      };
    }
    if (!passport.issueDate) {
      return advisory(
        'no-issue-date',
        name,
        `Add the issue date of ${name}’s passport: for most of Europe a British passport must also have been issued less than 10 years before the day you arrive. Some older passports have extra months that do not count.`,
      );
    }
    // "Less than 10 years before the date you arrive": the tenth anniversary of issue must still be ahead on arrival day.
    if (addYears(passport.issueDate, 10) <= trip.startDate) {
      return {
        level: 'problem',
        code: 'ten-years',
        title: `${name}’s passport is too old for this trip`,
        detail: `It was issued on ${longDate(passport.issueDate)}, which is 10 years or more before you arrive. Most of Europe will not accept it even though it has not expired. Renew it before you go, and check the rules on GOV.UK.`,
      };
    }
    return { level: 'ok', code: 'ok', title: `${name}’s passport looks fine for this trip`, detail: `Valid until ${expires}. Check the entry requirements on GOV.UK before you go — rules change.` };
  }

  if (rule === 'six-months') {
    const period: Validity = opts.validity ?? { months: 6, from: 'arrival' };
    const onArrival = validUntil(period, trip);
    if (expiry < onArrival) {
      return {
        level: 'problem',
        code: 'six-months',
        title: `${name}’s passport runs out too soon for this trip`,
        detail: `${where} usually asks for at least ${periodText(period)} left on a British passport on the day you arrive. This one expires on ${expires}, before ${longDate(onArrival)}. Renew it before you go, and check the rules on GOV.UK.`,
      };
    }
    // Six months on arrival but not on the way home: some airlines and borders count from the return.
    const onReturn = validUntil({ ...period, from: 'departure' }, trip);
    if (expiry < onReturn) {
      return {
        level: 'check',
        code: 'six-months-return',
        title: `Check ${name}’s passport`,
        detail: `It has ${periodText(period)} left when you arrive, but expires on ${expires}, less than ${periodText(period)} after you get back. Some airlines count from the return — check the entry requirements on GOV.UK.`,
      };
    }
    return usual;
  }

  if (rule === 'validity') {
    if (!opts.validity) return advisory('not-in-table', name, `Homewick doesn’t have the passport validity rule for ${where}.`);
    const needsUntil = validUntil(opts.validity, trip);
    if (expiry < needsUntil) {
      return {
        level: 'problem',
        code: 'validity',
        title: `${name}’s passport runs out too soon for this trip`,
        detail: `${where} usually asks for a British passport valid for at least ${periodText(opts.validity)} ${anchorText(opts.validity)} — so until ${longDate(needsUntil)}. This one expires on ${expires}. Renew it before you go, and check the rules on GOV.UK.`,
      };
    }
    return usual;
  }

  // `stay`: it lasts the trip, which was checked above. No six-month rule is assumed here.
  return usual;
}

/* ───────────────────────────── Document shelf life ─────────────────────────── */

/** Months before a passport expires at which Homewick nudges the adults (renewing takes weeks, and many trips need spare months). */
export const PASSPORT_NUDGE_MONTHS = [9, 6, 3] as const;

const RENEW_SOON_DAYS: Record<TravelDocumentType, number> = { passport: 274, ghic: 90, 'driving-licence': 90, visa: 30, other: 60 };

export function documentStatus(type: TravelDocumentType, expiryDate: IsoDate | null, today: IsoDate): { daysLeft: number | null; status: TravelDocumentStatus } {
  if (!expiryDate) return { daysLeft: null, status: 'unknown' };
  const daysLeft = daysBetween(today, expiryDate);
  if (daysLeft < 0) return { daysLeft, status: 'expired' };
  return { daysLeft, status: daysLeft < RENEW_SOON_DAYS[type] ? 'renew-soon' : 'ok' };
}
