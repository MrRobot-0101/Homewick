/**
 * Council bin days: what each council actually asks for.
 *
 * The council list that ships with Homewick (and the helper's own list) only says
 * which of four boxes a council's lookup mentions: postcode, house number, UPRN,
 * web address. That is a hint, not a rule. This file is the reviewed table that
 * turns the hint into rules, shared by the server (which enforces them) and the
 * web app (which asks for exactly the right boxes and explains each one).
 *
 *  - Every council has a capability, keyed by its stable id (the helper's name
 *    for it, e.g. "WyreCouncil").
 *  - `reviewed` capabilities were checked by hand against the pinned helper's
 *    own source for that council (see `REVIEWED_AGAINST`). Everything else is a
 *    `baseline`: derived mechanically from the list, with the old, forgiving
 *    rules, and plainly marked as not individually checked.
 *  - Nothing here claims a council works. `support` says what evidence exists:
 *    'unverified' (the boxes are handled, nothing more), 'fixture_only' (tests
 *    with a stand-in helper agree with the reviewed rules) or 'live_verified'
 *    (a person checked the dates against the council's own site; nobody has yet).
 *
 * Pure functions only: no network, no storage. Example values in this file are
 * invented and belong to no household.
 */
import type { CouncilFailureReason, CouncilFields, CouncilInfo, CouncilConnection, CouncilBinsStatus } from './index.js';

/** The helper release the reviewed rules were checked against. A different installed release is a warning, not a failure. */
export const REVIEWED_AGAINST = '0.173.9';
/** The day the reviewed councils' adapters were read against that release. */
export const REVIEWED_ON = '2026-12-20';

/** Which of the stored/forwarded boxes a value travels in. Matches `CouncilLookupInput`. */
export type CouncilFieldSlot = 'postcode' | 'houseNumber' | 'uprn' | 'url';

/** What a value identifies. Only 'uprn' is a national property reference; the rest belong to one council's own system. */
export type CouncilIdentifierKind = 'postcode' | 'house' | 'uprn' | 'usrn' | 'local_reference' | 'premise_id' | 'pid' | 'url';

/** How a value is checked. 'loose_id' is the old baseline rule (letters and digits, up to 20): used only where a council has not been reviewed. */
export type CouncilValueRule = 'postcode' | 'house' | 'uprn' | 'usrn' | 'ref9' | 'premise_id' | 'pid' | 'loose_id' | 'url';

export interface CouncilHelpLink {
  label: string;
  url: string;
  /** The council's own page (true), or an independent finder (false). */
  official: boolean;
}

export interface CouncilFieldSpec {
  /** Logical name within this council ("uprn", "usrn", "pid"). */
  key: string;
  /** The box it travels in and is stored in. A USRN is carried in `houseNumber`, a PID in `uprn`: the helper has no other slot. */
  slot: CouncilFieldSlot;
  kind: CouncilIdentifierKind;
  rule: CouncilValueRule;
  /** What the box is called on screen. */
  label: string;
  /** A short name for summaries ("UPRN 123…"). */
  shortLabel: string;
  hint?: string;
  /** An invented example for the empty box. */
  placeholder?: string;
  /** Shown when the box is left empty. Lower-case, no full stop: the server puts the box name in front. */
  requiredMessage: string;
  help?: CouncilHelpLink[];
  /** For a saved connection: 'warn' keeps using a value that is looser than today's rule (with a note); the default holds it. */
  legacy?: 'warn' | 'hold';
}

/** One way of identifying a property. Every key listed is required; only those keys are used. */
export interface CouncilInputPath {
  id: string;
  label: string;
  keys: string[];
}

export type CouncilSupport = 'unverified' | 'fixture_only' | 'live_verified';

export interface CouncilReview {
  level: 'reviewed' | 'baseline';
  /** When the adapter's source was read (reviewed councils only). */
  reviewedOn: string | null;
  /** The helper release that was read. */
  against: string;
  /** The day someone compared a real result with the council's own page (one consenting property), or null. */
  liveVerifiedOn: string | null;
  /** One plain sentence on what was (not) checked. */
  basis: string;
}

/** Something that can turn a postcode into the identifier a council needs. None is available today. */
export interface CouncilSearchSpec {
  /** What the search is asked for. */
  needs: ('postcode')[];
  /** The field (key) a chosen result fills in. */
  target: string;
  /**
   * Kinds of resolver that could do it in principle (`builtin` = the council's own built-in provider). A wish list, not
   * availability: whether an address button appears depends on a permitted resolver actually being installed.
   */
  possible: string[];
}

export interface CouncilCapability {
  id: string;
  review: CouncilReview;
  support: CouncilSupport;
  fields: CouncilFieldSpec[];
  /** Alternatives, in order of preference. A lookup needs every key of one path. */
  paths: CouncilInputPath[];
  /** Pass on only the chosen path's values (true), or everything that was given and valid (the old behaviour). */
  chosenPathOnly: boolean;
  /** The main identifier of a property for this council. */
  identifier: CouncilIdentifierKind;
  search: CouncilSearchSpec | null;
  help: CouncilHelpLink[];
  browser: 'none' | 'required';
  /** Plain-language warnings shown beside the form. */
  cautions: string[];
  /**
   * A saved connection that holds a value in one of these boxes (which this council's lookup no longer uses
   * safely) is not refreshed until someone confirms the property again.
   */
  heldSlots: CouncilFieldSlot[];
  heldReason: string;
}

/** Everything the council picker gets for each council: the list entry plus its capability. */
export type CouncilListItem = CouncilInfo & { capability: CouncilCapability };

/* ───────────────────────────────── Postcodes ──────────────────────────────── */

const UK_POSTCODE = /^(GIR0AA|[A-PR-UWYZ][A-HK-Y]?\d[A-Z\d]?\d[ABD-HJLNP-UW-Z]{2})$/;

/** "fy1 1aa", "FY11AA" → "FY1 1AA"; null when it is not shaped like a UK postcode. */
export function normalisePostcode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 16) return null;
  const compact = input.toUpperCase().replace(/[\s.-]+/g, '');
  if (!UK_POSTCODE.test(compact)) return null;
  return `${compact.slice(0, -3)} ${compact.slice(-3)}`;
}

/* ───────────────────────────────── Help links ─────────────────────────────── */

export const FIND_MY_ADDRESS: CouncilHelpLink = { label: 'Find your UPRN on FindMyAddress', url: 'https://www.findmyaddress.co.uk/search', official: false };
export const FIND_MY_STREET: CouncilHelpLink = { label: 'Find your USRN on FindMyStreet', url: 'https://www.findmystreet.co.uk/map', official: false };

/* ─────────────────────────────── Field building ───────────────────────────── */

const POSTCODE_FIELD: CouncilFieldSpec = {
  key: 'postcode',
  slot: 'postcode',
  kind: 'postcode',
  rule: 'postcode',
  label: 'Postcode',
  shortLabel: 'Postcode',
  requiredMessage: 'enter your postcode',
};

const HOUSE_FIELD: CouncilFieldSpec = {
  key: 'houseNumber',
  slot: 'houseNumber',
  kind: 'house',
  rule: 'house',
  label: 'House name or number',
  shortLabel: 'House',
  hint: 'As it is on your front door: "12", "12A", "Flat 2" or "Rose Cottage".',
  requiredMessage: 'enter your house name or number',
};

const BASELINE_UPRN_FIELD: CouncilFieldSpec = {
  key: 'uprn',
  slot: 'uprn',
  kind: 'uprn',
  rule: 'loose_id',
  label: 'UPRN',
  shortLabel: 'UPRN',
  placeholder: '100000000001',
  requiredMessage: 'enter your UPRN',
  help: [FIND_MY_ADDRESS],
};

const URL_FIELD: CouncilFieldSpec = {
  key: 'url',
  slot: 'url',
  kind: 'url',
  rule: 'url',
  label: 'Web address of your bin-day page',
  shortLabel: 'Page',
  requiredMessage: 'paste the web address of your bin-day page',
};

/** The input an entry in the council list gives us; structural, so both the server's and a test's entries fit. */
export interface CouncilCapabilityInput {
  id: string;
  fields: CouncilFields;
  needsBrowser: boolean;
}

/**
 * Councils (not individually reviewed) whose own postcode-to-address list the pinned helper's source shows, and that
 * consume a true UPRN. Whether a button appears also depends on a resolver for the council being live-checked
 * (server/src/modules/home/council/resolvers); this only says what could fill the UPRN box.
 */
export const COUNCIL_LIST_COUNCILS: readonly string[] = ['DoverDistrictCouncil', 'HaringeyCouncil', 'MalvernHillsDC', 'StratfordUponAvonCouncil'];

/**
 * What every council gets until it has been checked by hand: the boxes the list
 * says it has, with the old forgiving rules. Never `reviewed`, never better than 'unverified'.
 * `builtinSearch`: the council has a built-in address search, so the UPRN is picked from a list.
 */
export function baselineCapability(entry: CouncilCapabilityInput, opts: { builtinSearch?: boolean } = {}): CouncilCapability {
  const f = entry.fields;
  const fields: CouncilFieldSpec[] = [];
  if (f.postcode) fields.push(POSTCODE_FIELD);
  const either = f.houseNumber && f.uprn;
  if (f.houseNumber) fields.push({ ...HOUSE_FIELD, requiredMessage: either ? 'enter your house name or number, or your UPRN' : HOUSE_FIELD.requiredMessage });
  if (f.uprn) fields.push(opts.builtinSearch ? { ...BASELINE_UPRN_FIELD, requiredMessage: 'choose your address from the list first' } : BASELINE_UPRN_FIELD);
  if (f.url) fields.push(URL_FIELD);

  const base = [...(f.postcode ? ['postcode'] : []), ...(f.url ? ['url'] : [])];
  let paths: CouncilInputPath[];
  if (opts.builtinSearch) paths = [{ id: 'chosen', label: 'Chosen from the list', keys: [...base, 'uprn'] }];
  else if (either) {
    paths = [
      { id: 'house', label: 'House name or number', keys: [...base, 'houseNumber'] },
      { id: 'uprn', label: 'UPRN', keys: [...base, 'uprn'] },
    ];
  } else {
    paths = [{ id: 'all', label: 'Your details', keys: fields.map((x) => x.key) }];
  }
  // postcode-first order for the screen: the fields were already pushed in that order.
  return {
    id: entry.id,
    review: {
      level: 'baseline',
      reviewedOn: null,
      against: REVIEWED_AGAINST,
      liveVerifiedOn: null,
      basis: "Worked out from the council list only. The helper's own code for this council has not been read, and no result has been compared with the council's site.",
    },
    support: 'unverified',
    fields,
    paths,
    chosenPathOnly: false,
    identifier: f.uprn ? 'uprn' : f.url ? 'url' : f.houseNumber ? 'house' : 'postcode',
    search: opts.builtinSearch ? { needs: ['postcode'], target: 'uprn', possible: ['builtin'] } : f.uprn && COUNCIL_LIST_COUNCILS.includes(entry.id) ? { needs: ['postcode'], target: 'uprn', possible: ['council-address-list'] } : null,
    help: [],
    browser: entry.needsBrowser ? 'required' : 'none',
    cautions: ["Homewick hasn't checked this council's details one by one yet. Compare the dates it finds with your council's own bin calendar before you save."],
    heldSlots: [],
    heldReason: '',
  };
}

/* ───────────────────────────────── Reviewed table ──────────────────────────── */

const reviewed = (basis: string): CouncilReview => ({ level: 'reviewed', reviewedOn: REVIEWED_ON, against: REVIEWED_AGAINST, liveVerifiedOn: null, basis });

const TRUE_UPRN = (extra: Partial<CouncilFieldSpec> = {}): CouncilFieldSpec => ({
  key: 'uprn',
  slot: 'uprn',
  kind: 'uprn',
  rule: 'uprn',
  label: 'UPRN',
  shortLabel: 'UPRN',
  hint: 'The number for your property: digits only, up to 12.',
  placeholder: '100000000001',
  requiredMessage: 'enter your UPRN',
  help: [FIND_MY_ADDRESS],
  ...extra,
});

const WYRE_CHECKER: CouncilHelpLink = { label: "Wyre's own bin collection checker", url: 'https://www.wyre.gov.uk/bincollectionsearch', official: true };
const LICHFIELD_DATES: CouncilHelpLink = {
  label: 'Bin collection dates page (Tamworth’s bins are run by Lichfield District Council)',
  url: 'https://www.lichfielddc.gov.uk/homepage/6/bin-collection-dates',
  official: true,
};
const FENLAND_PAGE: CouncilHelpLink = { label: "Fenland's bin collection page", url: 'https://www.fenland.gov.uk/article/13114/', official: true };
const NEWARK_PAGE: CouncilHelpLink = { label: "Newark and Sherwood's bin collection page", url: 'https://app.newark-sherwooddc.gov.uk/bincollection/', official: true };

const none = { search: null, heldSlots: [] as CouncilFieldSlot[], heldReason: '', identifier: 'uprn' as CouncilIdentifierKind };

/**
 * Councils checked by hand against the pinned helper's own code. Each entry says
 * what that code reads (the helper receives only `postcode`, `number` = house or
 * USRN, `uprn` = UPRN or the council's own ID, and the web address).
 */
const REVIEWED: Record<string, Omit<CouncilCapability, 'id' | 'review' | 'support' | 'browser'> & { basis: string; browser?: 'none' | 'required'; liveVerifiedOn?: string }> = {
  WyreCouncil: {
    ...none,
    // One property, with its owner's say-so, looked up through Homewick's own path with helper 0.173.9: five bin types,
    // every date the same as Wyre's own page for that property. One property on one day; a later change to Wyre's page
    // would not show here until someone looks again.
    liveVerifiedOn: '2026-12-20',
    basis: 'Reads only the UPRN and builds the council address from it; no postcode check.',
    fields: [
      TRUE_UPRN({
        hint: 'The number for your property: digits only, up to 12. Not your postcode, street or house number.',
        help: [FIND_MY_ADDRESS, WYRE_CHECKER],
      }),
    ],
    paths: [{ id: 'uprn', label: 'UPRN', keys: ['uprn'] }],
    chosenPathOnly: true,
    search: { needs: ['postcode'], target: 'uprn', possible: ['licensed-property-search', 'council-address-list'] },
    help: [FIND_MY_ADDRESS, WYRE_CHECKER],
    cautions: [
      'Find your UPRN on FindMyAddress, then check it on Wyre’s own page: the collection days it shows should match what Homewick finds.',
      'A correct UPRN can still come back with no dates if Wyre’s page changes. Homewick says so rather than calling your address wrong.',
    ],
  },
  BlackpoolCouncil: {
    ...none,
    basis: 'Reads the postcode (checked online), then the UPRN, or finds the property by an exact match on the house number or name; it uses the first match.',
    fields: [
      POSTCODE_FIELD,
      TRUE_UPRN(),
      { ...HOUSE_FIELD, hint: 'Exactly as the council writes it: "61" or "Rose Cottage". A flat name such as "Flat 2" may not match.' },
    ],
    paths: [
      { id: 'postcode_uprn', label: 'Postcode and UPRN', keys: ['postcode', 'uprn'] },
      { id: 'postcode_house', label: 'Postcode and house number or name', keys: ['postcode', 'houseNumber'] },
    ],
    chosenPathOnly: true,
    help: [FIND_MY_ADDRESS],
    cautions: [
      'Use the UPRN if you can. With a house number, two streets in one postcode that share a number cannot be told apart, and a flat may not match: check the dates it finds are yours.',
    ],
  },
  CrawleyBoroughCouncil: {
    ...none,
    basis: 'Reads both a UPRN and a USRN (the street number) and sends both to the council; it fails if either is missing.',
    fields: [
      TRUE_UPRN({ hint: 'Your property number: digits only, up to 12.' }),
      {
        key: 'usrn',
        slot: 'houseNumber',
        kind: 'usrn',
        rule: 'usrn',
        label: 'USRN',
        shortLabel: 'USRN',
        hint: 'Your street’s number: digits only, up to 8. It is different from the UPRN.',
        placeholder: '10000001',
        requiredMessage: 'enter your USRN (the number for your street)',
        help: [FIND_MY_STREET],
      },
    ],
    paths: [{ id: 'uprn_usrn', label: 'UPRN and USRN', keys: ['uprn', 'usrn'] }],
    chosenPathOnly: true,
    help: [FIND_MY_ADDRESS, FIND_MY_STREET],
    cautions: ['Crawley needs both numbers. Homewick cannot look the USRN up for you.'],
  },
  GloucesterCityCouncil: {
    ...none,
    basis: 'Drives a web browser: types the postcode, then picks the address whose value is exactly the UPRN. The house number is not read.',
    fields: [POSTCODE_FIELD, TRUE_UPRN({ hint: 'The number for your property: digits only, up to 12. It has to belong to this postcode.' })],
    paths: [{ id: 'postcode_uprn', label: 'Postcode and UPRN', keys: ['postcode', 'uprn'] }],
    chosenPathOnly: true,
    search: { needs: ['postcode'], target: 'uprn', possible: ['licensed-property-search'] },
    help: [FIND_MY_ADDRESS],
    browser: 'required',
    cautions: ['Gloucester’s page only works in a web browser, so this needs the optional browser helper on your server.'],
  },
  TamworthBoroughCouncil: {
    ...none,
    identifier: 'local_reference',
    basis: 'Reads one number and puts it in the address of the Lichfield District Council portal that runs Tamworth’s bins; the list entry describes it as a 9-digit local reference, not a UPRN.',
    fields: [
      {
        key: 'localRef',
        slot: 'uprn',
        kind: 'local_reference',
        rule: 'ref9',
        label: 'Property reference (9 digits)',
        shortLabel: 'Reference',
        hint: 'Not a UPRN. Open the council page below, choose your address, and copy the number after “uprn=” in the page address.',
        placeholder: '100000001',
        requiredMessage: 'enter your 9-digit property reference',
        help: [LICHFIELD_DATES],
        legacy: 'warn',
      },
    ],
    paths: [{ id: 'ref', label: 'Property reference', keys: ['localRef'] }],
    chosenPathOnly: true,
    help: [LICHFIELD_DATES],
    cautions: ['A national UPRN finder will not give you the right number for Tamworth: use the council page.'],
  },
  FenlandDistrictCouncil: {
    ...none,
    identifier: 'premise_id',
    basis: 'Given a postcode it takes the first property the council lists when several match; given only a number it uses it as the council’s own property number directly.',
    fields: [
      {
        key: 'premiseId',
        slot: 'uprn',
        kind: 'premise_id',
        rule: 'premise_id',
        label: 'Fenland property number (PremiseID)',
        shortLabel: 'PremiseID',
        hint: 'Fenland’s own number for your property, not a UPRN.',
        placeholder: '10000',
        requiredMessage: 'enter your Fenland property number',
        help: [FENLAND_PAGE],
      },
    ],
    paths: [{ id: 'premise', label: 'Property number', keys: ['premiseId'] }],
    chosenPathOnly: true,
    search: { needs: ['postcode'], target: 'premiseId', possible: ['council-address-list'] },
    help: [FENLAND_PAGE],
    heldSlots: ['postcode'],
    heldReason: 'This connection was saved with a postcode. Fenland’s system can then pick the first property it finds at that postcode, which may not be yours.',
    cautions: [
      'Homewick will not guess your property from a postcode. It needs Fenland’s own property number, and cannot look it up for you yet. Until it can, add this bin by hand.',
    ],
  },
  NewarkAndSherwoodDC: {
    ...none,
    identifier: 'pid',
    basis: 'Given a property ID it fetches the calendar directly; given a postcode instead it uses the first address if none matches. Homewick only offers the property ID.',
    fields: [
      {
        key: 'pid',
        slot: 'uprn',
        kind: 'pid',
        rule: 'pid',
        label: 'Property ID (PID)',
        shortLabel: 'PID',
        hint: 'The council’s own number for your property, not a UPRN. On the council page, choose your address: the number after “pid=” in the page address is your PID.',
        placeholder: '100000001',
        requiredMessage: 'enter your property ID',
        help: [NEWARK_PAGE],
      },
    ],
    paths: [{ id: 'pid', label: 'Property ID', keys: ['pid'] }],
    chosenPathOnly: true,
    search: { needs: ['postcode'], target: 'pid', possible: ['council-address-list'] },
    help: [NEWARK_PAGE],
    cautions: ['Homewick will not pick a property from a postcode for this council: it could end up with a neighbour’s bins.'],
  },
};

/** Ids of the councils whose rules were checked by hand. */
export const REVIEWED_COUNCIL_IDS: readonly string[] = Object.keys(REVIEWED);

/** The capability for a council: the reviewed one when there is one, else the baseline. */
export function capabilityFor(entry: CouncilCapabilityInput, opts: { builtinSearch?: boolean } = {}): CouncilCapability {
  const r = REVIEWED[entry.id];
  if (!r || opts.builtinSearch) return baselineCapability(entry, opts);
  const { basis, browser, liveVerifiedOn, ...rest } = r;
  return {
    id: entry.id,
    review: { ...reviewed(basis), liveVerifiedOn: liveVerifiedOn ?? null },
    support: liveVerifiedOn ? 'live_verified' : 'fixture_only',
    browser: browser ?? (entry.needsBrowser ? 'required' : 'none'),
    ...rest,
  };
}

/* ──────────────────────────────── Validation ──────────────────────────────── */

export interface CouncilInputValues {
  postcode?: string;
  houseNumber?: string;
  uprn?: string;
  url?: string;
}

export interface CouncilCheckedInput {
  ok: true;
  pathId: string;
  /** Only what will be stored and handed to the helper; every box not in use is ''. */
  values: Record<CouncilFieldSlot, string>;
  /** Plain remarks (used for saved connections that pass only the forgiving rules). */
  notes: string[];
}
export interface CouncilRejectedInput {
  ok: false;
  /** The first problem, as "box: what to do". */
  message: string;
  errors: Partial<Record<CouncilFieldSlot, string>>;
}
export type CouncilValidation = CouncilCheckedInput | CouncilRejectedInput;

// eslint-disable-next-line no-control-regex
const oneLine = (s: unknown): string => (typeof s === 'string' ? s : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const digitsOnly = (s: string) => s.replace(/\s+/g, '');

/** Why a value fails its rule, in a short lower-case phrase; null when it passes. */
function ruleProblem(rule: CouncilValueRule, field: CouncilFieldSpec, raw: string): string | null {
  switch (rule) {
    case 'house':
      if (raw.length > 100) return 'that is too long';
      return /[A-Za-z0-9]/.test(raw) ? null : 'that doesn’t look like a house name or number';
    case 'postcode':
      return normalisePostcode(raw) ? null : "that doesn't look like a UK postcode";
    case 'loose_id':
      return /^[A-Za-z0-9]{1,20}$/.test(digitsOnly(raw)) ? null : 'a UPRN is a number of up to 12 digits';
    default:
      break;
  }
  const v = digitsOnly(raw);
  const name = field.kind === 'uprn' ? 'UPRN' : field.kind === 'usrn' ? 'USRN' : field.kind === 'pid' ? 'property ID' : field.kind === 'premise_id' ? 'property number' : 'reference';
  const max = rule === 'uprn' || rule === 'pid' ? 12 : rule === 'usrn' ? 8 : rule === 'premise_id' ? 10 : 9;
  if (!/^\d+$/.test(v)) {
    if (normalisePostcode(raw)) return `that is a postcode. This council needs ${field.kind === 'uprn' ? 'your UPRN' : `your ${name}`}, not a postcode`;
    return `a ${name} is made of digits only`;
  }
  if (rule === 'ref9') return v.length === 9 ? null : `the ${name} is exactly 9 digits`;
  return v.length <= max ? null : `a ${name} has no more than ${max} digits`;
}

/** Why one value is not acceptable for a field (a short lower-case phrase), or null when it is. For checking a resolver's results. */
export function fieldProblem(field: CouncilFieldSpec, raw: string): string | null {
  const value = oneLine(raw);
  return value === '' ? field.requiredMessage : ruleProblem(field.rule, field, value);
}

export interface ValidateOptions {
  /** The host the pasted web address must be on, for councils that take one. */
  urlHost?: string | null;
  /** A saved connection being reviewed: the forgiving 'loose_id' rule stands in for the strict identifier rules, and a note is made. */
  saved?: boolean;
}

function checkUrl(raw: string, urlHost: string | null | undefined): { value: string } | { error: string } {
  if (raw.length > 2000) return { error: 'that web address is too long' };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { error: 'that is not a complete web address (it should start with https://)' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { error: 'the web address should start with https://' };
  if (/X{4,}/.test(raw)) return { error: 'replace the XXXX part with the details from your own bin-day page' };
  // The helper fetches this from the server, so it has to be the council's own site. No known host → not accepted at all.
  const bare = (h: string) => h.toLowerCase().replace(/^www\./, '');
  if (!urlHost) return { error: "that council's web address can't be checked, so it isn't accepted" };
  if (bare(parsed.hostname) !== bare(urlHost)) return { error: `the web address should be on ${urlHost}` };
  return { value: parsed.href };
}

/**
 * Check what a household typed against the council's capability. Never guesses:
 * a value that fails its rule is refused, a path that is not complete is refused
 * (with the first thing missing), and only the chosen path's boxes are kept.
 */
export function validateCouncilInput(cap: CouncilCapability, input: CouncilInputValues, opts: ValidateOptions = {}): CouncilValidation {
  const errors: Partial<Record<CouncilFieldSlot, string>> = {};
  const given = new Map<string, string>();
  const notes: string[] = [];

  for (const f of cap.fields) {
    const raw = oneLine(input[f.slot]);
    if (!raw) continue;
    if (f.rule === 'url') {
      const checked = checkUrl(raw, opts.urlHost);
      if ('error' in checked) errors[f.slot] = checked.error;
      else given.set(f.key, checked.value);
      continue;
    }
    let problem = ruleProblem(f.rule, f, raw);
    if (problem && opts.saved && f.legacy === 'warn' && /^\d{1,12}$/.test(digitsOnly(raw))) {
      // Saved before the strict rule existed, and plausible: still used, but the household is told.
      problem = null;
      notes.push(`${f.label} was saved before Homewick checked it as closely as it does now.`);
    }
    if (problem) errors[f.slot] = problem;
    else given.set(f.key, f.rule === 'postcode' ? (normalisePostcode(raw) as string) : f.rule === 'house' ? raw : digitsOnly(raw));
  }

  const firstError = () => {
    const order: CouncilFieldSlot[] = ['postcode', 'houseNumber', 'uprn', 'url'];
    const slot = order.find((s) => errors[s]);
    return slot ? `${slot}: ${errors[slot]}` : '';
  };
  if (Object.keys(errors).length > 0) return { ok: false, message: firstError(), errors };

  const byKey = new Map(cap.fields.map((f) => [f.key, f]));
  const complete = cap.paths.find((p) => p.keys.every((k) => given.has(k)));
  if (!complete) {
    // Say what is missing from the path that is closest to done; the first path wins a tie.
    const missingOf = (p: CouncilInputPath) => p.keys.filter((k) => !given.has(k));
    const closest = [...cap.paths].sort((a, b) => missingOf(a).length - missingOf(b).length)[0];
    const key = missingOf(closest)[0];
    const field = byKey.get(key)!;
    errors[field.slot] = field.requiredMessage;
    return { ok: false, message: `${field.slot}: ${field.requiredMessage}`, errors };
  }

  const values: Record<CouncilFieldSlot, string> = { postcode: '', houseNumber: '', uprn: '', url: '' };
  const use = cap.chosenPathOnly ? new Set(complete.keys) : new Set(given.keys());
  for (const f of cap.fields) if (use.has(f.key) && given.has(f.key)) values[f.slot] = given.get(f.key) as string;
  return { ok: true, pathId: complete.id, values, notes };
}

/** The boxes to show for a council: with alternative paths, every box any path uses (the form says "one of"). */
export function fieldsToShow(cap: CouncilCapability): CouncilFieldSpec[] {
  const keys = new Set(cap.paths.flatMap((p) => p.keys));
  return cap.fields.filter((f) => keys.has(f.key));
}

/** Which path the typed values complete right now, or null (for hiding what is not needed and enabling Check). */
export function completedPath(cap: CouncilCapability, input: CouncilInputValues): string | null {
  const have = new Set(cap.fields.filter((f) => oneLine(input[f.slot]) !== '').map((f) => f.key));
  return cap.paths.find((p) => p.keys.every((k) => have.has(k)))?.id ?? null;
}

/** "UPRN 100000000001 · USRN 10000001" from a saved connection, for the card. Adults only: the caller passes blanks otherwise. */
export function describeSavedDetails(cap: CouncilCapability, saved: CouncilInputValues): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  for (const f of cap.fields) {
    if (f.slot === 'url') continue;
    const value = oneLine(saved[f.slot]);
    if (value) out.push({ label: f.shortLabel, value });
  }
  return out;
}

/* ───────────────────────────── Saved connections ──────────────────────────── */

export interface CouncilConnectionReview {
  state: 'ok' | 'reconfirm';
  /** When true Homewick does not ask the council until the property is confirmed again; the saved dates stay in use. */
  held: boolean;
  /** What is wrong, in plain words; '' when ok. */
  message: string;
  /** Plain remarks that do not stop refreshing. */
  notes: string[];
  /** The details to hand the helper (only when not held). */
  values: Record<CouncilFieldSlot, string> | null;
}

/**
 * Is a saved connection still safe to refresh under today's rules?
 *  - Saved values that are merely less strict than today's (Tamworth's 12-digit number) keep refreshing, with a note.
 *  - Saved values the council's lookup can only misuse (Fenland's postcode, a Wyre "UPRN" that is a postcode, a Gloucester
 *    connection with no UPRN) are held: nothing is asked, nothing is replaced, and the household is asked to choose again.
 */
export function reviewSaved(cap: CouncilCapability, saved: CouncilInputValues, urlHost?: string | null): CouncilConnectionReview {
  const held = (message: string): CouncilConnectionReview => ({ state: 'reconfirm', held: true, message, notes: [], values: null });
  const blocked = cap.heldSlots.find((s) => oneLine(saved[s]) !== '');
  if (blocked) return held(cap.heldReason || 'Homewick needs you to confirm which property this is.');
  const checked = validateCouncilInput(cap, saved, { urlHost, saved: true });
  if (!checked.ok) {
    const labels = cap.paths[0].keys.map((k) => cap.fields.find((f) => f.key === k)?.label ?? k).join(' and ');
    return held(`The details saved for this council don’t fit what it needs now (${labels}). Your dates are unchanged. Choose your property again to keep them up to date.`);
  }
  return checked.notes.length > 0
    ? { state: 'reconfirm', held: false, message: 'Please check these details are still right: they were saved before Homewick checked this council as closely as it does now.', notes: checked.notes, values: checked.values }
    : { state: 'ok', held: false, message: '', notes: [], values: checked.values };
}

/* ───────────────────────────── Drift (installed vs bundled) ────────────────── */

export interface CouncilShape {
  id: string;
  fields: CouncilFields;
  needsBrowser: boolean;
}
export interface CouncilDrift {
  /** The bundled list's helper release. */
  bundledVersion: string;
  /** The installed helper's release, when known. */
  installedVersion: string | null;
  /** Ids the installed list has that the bundled one lacks, and the reverse. */
  added: string[];
  removed: string[];
  /** Ids whose boxes or browser need differ. */
  changed: string[];
  /** Reviewed councils that are among the changed or removed (their reviewed rules may no longer fit). */
  reviewedAffected: string[];
}

const sameShape = (a: CouncilShape, b: CouncilShape) =>
  a.needsBrowser === b.needsBrowser && a.fields.postcode === b.fields.postcode && a.fields.houseNumber === b.fields.houseNumber && a.fields.uprn === b.fields.uprn && a.fields.url === b.fields.url;

/** Compare the bundled list with the installed helper's. Null when they agree (and the release is the one reviewed). */
export function compareCouncilLists(bundled: readonly CouncilShape[], installed: readonly CouncilShape[], bundledVersion: string, installedVersion: string | null): CouncilDrift | null {
  const was = new Map(bundled.map((c) => [c.id, c]));
  const now = new Map(installed.map((c) => [c.id, c]));
  const added = [...now.keys()].filter((id) => !was.has(id)).sort();
  const removed = [...was.keys()].filter((id) => !now.has(id)).sort();
  const changed = [...now.keys()].filter((id) => was.has(id) && !sameShape(was.get(id)!, now.get(id)!)).sort();
  const affected = new Set([...changed, ...removed]);
  const reviewedAffected = REVIEWED_COUNCIL_IDS.filter((id) => affected.has(id)).sort();
  if (added.length === 0 && removed.length === 0 && changed.length === 0 && (installedVersion === null || installedVersion === bundledVersion)) return null;
  return { bundledVersion, installedVersion, added, removed, changed, reviewedAffected };
}

/* ──────────────────────────────── Status extras ───────────────────────────── */

/** Where Homewick runs. On Cloud the server's outside access is limited, so the helper's instructions differ. */
export type CouncilHosting = 'self' | 'cloud';

/** What the status adds to `CouncilBinsStatus` (additive: older clients ignore it). */
export interface CouncilStatusExtras {
  hosting: CouncilHosting;
  /** The installed list disagrees with the bundled one (adults and admins only). */
  drift: CouncilDrift | null;
}


/** What a connection adds to `CouncilConnection`. */
export interface CouncilConnectionExtras {
  /** Saved details in words, using this council's own names for them. Blank for children and wall displays. */
  details: { label: string; value: string }[];
  review: Pick<CouncilConnectionReview, 'state' | 'held' | 'message'>;
  /** The council's capability, so the screen can say what is and isn't checked. */
  capability: Pick<CouncilCapability, 'review' | 'support' | 'browser'> | null;
}
export type CouncilConnectionPlus = CouncilConnection & CouncilConnectionExtras;
/** GET /api/bins/council: the status with the additive fields. */
export type CouncilStatusPlus = Omit<CouncilBinsStatus, 'connection'> & CouncilStatusExtras & { connection: CouncilConnectionPlus | null };

/** Failure reasons that mean "fix something on the server", as opposed to "check your details". */
export const SERVER_SIDE_FAILURES: readonly CouncilFailureReason[] = ['not_installed', 'unknown_council', 'needs_browser', 'browser', 'restricted'];

/** One-line support wording for screens and the coverage report. Never says "supported". */
export function supportLabel(support: CouncilSupport): string {
  switch (support) {
    case 'live_verified':
      return 'Dates matched the council’s own site for one test property';
    case 'fixture_only':
      return 'Rules checked; not yet tried on the council’s site';
    default:
      return 'Not checked one by one';
  }
}

/* ───────────────────────── Finding the council from a postcode ───────────────────────── */

/** Distinct answers: the household is told which, never a bare "no". */
export type CouncilIdentifyOutcome =
  /** Exactly one council in the list serves this postcode. */
  | 'found'
  /** The postcode's district is served by more than one list entry (the list has two entries for it): the household picks. */
  | 'several'
  /** The postcode is real, but its council is not one the list covers. */
  | 'not_in_list'
  /** The postcode service does not know this postcode (or did not say which council area it is in). */
  | 'not_found'
  /** Postcode search is switched off on this server. */
  | 'disabled'
  /** A Northern Ireland (BT) postcode, which cannot be looked up on this server. */
  | 'northern_ireland'
  /** The postcode service could not be reached or answered oddly. */
  | 'unavailable';

/** POST /api/bins/council/identify: the postcode goes in the body, never in the address. */
export interface CouncilIdentifyResult {
  outcome: CouncilIdentifyOutcome;
  /** The postcode as normalised ("FY6 0AA"); echoed so a late reply can be matched to what was asked. */
  postcode: string;
  /** The council area's name as the postcode service gives it ("Wyre"), when it said. */
  areaName: string;
  /** The councils that serve it: one for 'found', more for 'several', none otherwise. */
  councils: { id: string; name: string }[];
  /** Plain words for the outcome. */
  message: string;
}
