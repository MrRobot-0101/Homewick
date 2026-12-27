/**
 * Home management ("Our home": the building, its contents, upkeep and paperwork) — API contract.
 * Owned by the house module: its request/response types live in this file only.
 *
 * Everything here is for adults (children and wall displays get 403) EXCEPT
 * `GET /api/house/emergency`, which anyone signed in — a child, the wall display — may read,
 * so that in an emergency anyone can find the stopcock. Entries marked `adultsOnly`
 * (where the spare keys are) are left out for them.
 *
 * Money is in pounds. Dates are household-local `IsoDate`s. Topic: `house`.
 * Files hang off records through the attachments feature with these owner types:
 *   house.item · house.mortgage · house.reading · house.project · house.quote · house.utility · house.job
 *
 * Routes (all under /api/house):
 *   GET    summary                                   → HouseSummary
 *   GET    settings · PATCH settings                 → HouseSettings
 *   POST   rooms {name} · rooms/remove {name}        → HouseSettings               (one room on or off the list)
 *   POST   rooms/rename {from, to}                   → HouseSettings               (renames it on items and projects too)
 *   GET    checklist                                 → HouseChecklistItem[]
 *   POST   checklist {title}                         → HouseChecklistItem          (a custom line)
 *   PATCH  checklist/:id {done}                      → HouseChecklistItem
 *   DELETE checklist/:id                             → { ok: true }                (custom lines only)
 *
 *   GET    items[?room=&category=&q=]                → HouseInventory
 *   POST   items · GET items/:id · PATCH items/:id · DELETE items/:id               (HouseItemInput → HouseItem)
 *
 *   GET    jobs                                      → HouseJob[]
 *   GET    jobs/templates                            → HouseJobTemplate[]
 *   POST   jobs · GET jobs/:id · PATCH jobs/:id · DELETE jobs/:id                   (HouseJobInput → HouseJob)
 *   POST   jobs/:id/done (HouseJobDoneInput)         → HouseJob                    (records history, rolls the date on)
 *   DELETE jobs/:id/history/:entryId                 → HouseJob                    (undoing the latest "done" puts the date back)
 *
 *   GET    mortgage                                  → HouseMortgageOverview
 *   PUT    mortgage/property (HousePropertyInput)    → HouseMortgageOverview
 *   POST   mortgage/parts · PATCH mortgage/parts/:id · DELETE mortgage/parts/:id    (HouseMortgageInput → HouseMortgageView)
 *   GET    mortgage/parts/:id                        → HouseMortgageView
 *   POST   mortgage/parts/:id/balances (HouseMortgageBalanceInput)        → HouseMortgageView
 *   DELETE mortgage/parts/:id/balances/:entryId                           → HouseMortgageView
 *   POST   mortgage/parts/:id/overpayments (HouseMortgageOverpaymentInput) → HouseMortgageView
 *   DELETE mortgage/parts/:id/overpayments/:entryId                       → HouseMortgageView
 *   POST   mortgage/parts/:id/payments (HouseMortgagePaymentInput)        → HouseMortgageView   (a regular payment made)
 *   DELETE mortgage/parts/:id/payments/:entryId                           → HouseMortgageView
 *   GET    mortgage/parts/:id/estimate?rate=&extraMonthly=&lumpSum=       → HouseMortgageEstimate
 *
 *   GET    utilities                                 → HouseUtility[]
 *   POST   utilities · PATCH utilities/:id · DELETE utilities/:id                   (HouseUtilityInput → HouseUtility)
 *   GET    meters                                    → HouseMeter[]
 *   POST   meters · GET meters/:id · PATCH meters/:id · DELETE meters/:id           (HouseMeterInput → HouseMeter)
 *   POST   meters/:id/readings (HouseReadingInput)   → HouseMeter                  (`alreadySaved` on a repeat)
 *   PATCH  meters/:id/readings/:readingId (HouseReadingPatch) → HouseMeter     (a new value is saved as a correction)
 *   DELETE meters/:id/readings/:readingId            → HouseMeter
 *
 *   GET    contacts                                  → HouseContact[]
 *   POST   contacts · PATCH contacts/:id · DELETE contacts/:id                      (HouseContactInput → HouseContact)
 *   GET    emergency                                 → HouseEmergencyInfo          (everyone signed in, displays too)
 *   PUT    emergency/address {address}               → HouseEmergencyInfo
 *   POST   emergency/numbers · PATCH emergency/numbers/:id · DELETE emergency/numbers/:id   (HouseEmergencyNumberInput)
 *   POST   emergency/places · PATCH emergency/places/:id · DELETE emergency/places/:id      (HousePlaceInput)
 *
 *   GET    projects                                  → HouseProject[]
 *   POST   projects · GET projects/:id · PATCH projects/:id · DELETE projects/:id   (HouseProjectInput → HouseProject)
 *   POST   projects/:id/tasks {title} · PATCH projects/:id/tasks/:taskId {title?, done?} · DELETE …   → HouseProject
 *   POST   projects/:id/quotes (HouseProjectQuoteInput) · PATCH …/:quoteId · DELETE …                 → HouseProject
 *   POST   projects/:id/quotes/:quoteId/choose       → HouseProject                (the winner: the only accepted quote)
 *   POST   projects/:id/spending (HouseProjectSpendInput) · PATCH …/:spendId · DELETE …               → HouseProject
 *
 *   Moving house (types in moving.ts): GET moving · POST moving · PATCH/DELETE moving/:id · POST moving/:id/finish ·
 *   steps and the change-of-address list under moving/:id · GET moving/family (children and the wall display too)
 */
import type { ID, IsoDate, IsoDateTime } from './index.js';

/* ───────────────────────────────── Settings ───────────────────────────────── */

export interface HouseSettings {
  /** The family's own list of rooms, in the order they like. Starts with sensible UK defaults. */
  rooms: string[];
  /** The day the family moved in, when they have said. */
  movedInOn: IsoDate | null;
  /** Send a monthly "take your meter readings" reminder (only when there are meters). */
  meterReminder: boolean;
  /** Day of the month for that reminder, 1–28. */
  meterReminderDay: number;
  /** The "Getting settled" checklist has been put away. */
  checklistDismissed: boolean;
  /**
   * How much of the home's address the wall display shows on the emergency page (everyone walking past
   * can read it). Default 'hidden'. Grown-ups and children signed in on their own devices see it in full.
   */
  displayAddress: HouseDisplayAddress;
}
export type HouseDisplayAddress = 'hidden' | 'street' | 'postcode' | 'full';
export type HouseSettingsInput = Partial<HouseSettings>;

/** One line of the "Getting settled" checklist for a new home. */
export interface HouseChecklistItem {
  id: string;
  title: string;
  /** One line of why or how; empty for the family's own lines. */
  hint: string;
  /** In-app path that helps get it done, when there is one. */
  url: string | null;
  done: boolean;
  doneAt: IsoDateTime | null;
  /** Added by the family (can be deleted). */
  custom: boolean;
}

/* ───────────────────────────────── Inventory ──────────────────────────────── */

export type HouseItemCategory = 'appliance' | 'electronics' | 'furniture' | 'tool' | 'valuables' | 'other';
/** none = no warranty date; ending = 30 days or fewer left. */
export type HouseWarrantyStatus = 'none' | 'active' | 'ending' | 'expired';

export interface HouseItem {
  id: ID;
  name: string;
  /** One of the family's rooms, or null when not said. */
  room: string | null;
  category: HouseItemCategory;
  brand: string;
  model: string;
  serialNumber: string;
  purchaseDate: IsoDate | null;
  /** What it cost, in pounds. */
  price: number | null;
  retailer: string;
  warrantyEnds: IsoDate | null;
  /** Where the instruction manual is ("kitchen drawer", a web address…). */
  manualLocation: string;
  notes: string;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  warrantyStatus: HouseWarrantyStatus;
  /** Days until the warranty ends (negative once it has); null without a date. */
  warrantyDaysLeft: number | null;
}

/** Only `name` is needed to add something. */
export interface HouseItemInput {
  name: string;
  room?: string | null;
  category?: HouseItemCategory;
  brand?: string;
  model?: string;
  serialNumber?: string;
  purchaseDate?: IsoDate | null;
  price?: number | null;
  retailer?: string;
  warrantyEnds?: IsoDate | null;
  manualLocation?: string;
  notes?: string;
}

export interface HouseValueGroup {
  /** Room name or category; null = no room given. */
  key: string | null;
  count: number;
  /** Sum of the prices that were noted. */
  value: number;
}

export interface HouseInventory {
  /** After the room / category / search filters. */
  items: HouseItem[];
  /** Whole-inventory figures (not affected by the filters) — handy for contents insurance. */
  totals: {
    count: number;
    /** How many have a price. */
    priced: number;
    value: number;
    byRoom: HouseValueGroup[];
    byCategory: HouseValueGroup[];
  };
  rooms: string[];
}

/* ──────────────────────────────── Maintenance ─────────────────────────────── */

export type HouseJobStatus = 'overdue' | 'soon' | 'ok' | 'unscheduled' | 'done';
export type HouseJobDoneBy = 'us' | 'tradesperson';

/** One time a job was done. */
export interface HouseJobDone {
  id: ID;
  date: IsoDate;
  cost: number | null;
  /** Who did it, in the family's words ("Sam", "British Gas engineer"). */
  who: string;
  contactId: ID | null;
  contactName: string | null;
  notes: string;
}

export interface HouseJob {
  id: ID;
  title: string;
  /** A single emoji. */
  icon: string;
  /** Which starter template it came from, if any. */
  templateKey: string | null;
  /** Comes round every this many months; null = a one-off job. */
  intervalMonths: number | null;
  lastDone: IsoDate | null;
  nextDue: IsoDate | null;
  doneBy: HouseJobDoneBy;
  /** The tradesperson who usually does it. */
  contactId: ID | null;
  contactName: string | null;
  /** What it usually costs each time, in pounds. */
  typicalCost: number | null;
  notes: string;
  /** Days before `nextDue` to send a reminder. */
  remindDaysBefore: number[];
  /** A finished one-off. */
  archived: boolean;
  /** Count its usual cost in the household budget. Switch off when the same thing is already in Renewals. */
  inBudget: boolean;
  createdAt: IsoDateTime;
  /** soon = due within 30 days; unscheduled = no date yet; done = a finished one-off. */
  status: HouseJobStatus;
  daysLeft: number | null;
  /** Newest first. */
  history: HouseJobDone[];
}

export interface HouseJobInput {
  title: string;
  icon?: string;
  /** Start from a starter template: its interval, reminders and notes are used unless given here. */
  templateKey?: string | null;
  intervalMonths?: number | null;
  lastDone?: IsoDate | null;
  /** Left out: worked out from `lastDone` + interval, or left unscheduled. */
  nextDue?: IsoDate | null;
  doneBy?: HouseJobDoneBy;
  contactId?: ID | null;
  typicalCost?: number | null;
  notes?: string;
  remindDaysBefore?: number[];
  archived?: boolean;
  /** Default true. */
  inBudget?: boolean;
}

export interface HouseJobDoneInput {
  /** Default: today. */
  date?: IsoDate;
  cost?: number | null;
  who?: string;
  contactId?: ID | null;
  notes?: string;
  /** Override the next date instead of rolling on by the interval. */
  nextDue?: IsoDate | null;
}

/** A ready-made job the family can switch on. */
export interface HouseJobTemplate {
  key: string;
  title: string;
  icon: string;
  intervalMonths: number;
  doneBy: HouseJobDoneBy;
  typicalCost: number | null;
  /** Why it matters, in a sentence. */
  why: string;
  remindDaysBefore: number[];
  /** Month (1–12) it is best done in, for seasonal jobs. */
  bestMonth: number | null;
  /** Already on the family's list. */
  active: boolean;
}

/* ───────────────────────────────── Mortgage ───────────────────────────────── */

export type HouseMortgageRateType = 'fixed' | 'tracker' | 'variable';
export type HouseMortgageRepayment = 'repayment' | 'interest-only';
/** When the yearly overpayment allowance starts again: 1 January, or the anniversary of the mortgage starting. */
export type HouseAllowanceYear = 'calendar' | 'anniversary';
/** window = within about 6 months of the fix ending (time to look at deals); soon = 60 days or fewer. */
export type HouseFixStage = 'none' | 'ok' | 'window' | 'soon' | 'ended';

/**
 * A balance in the log. 'statement' = what the lender said (from a statement or their app, with its date);
 * 'estimate' = a figure Homewick worked out itself (older versions logged one after each overpayment).
 * Only statement figures are ever shown as the lender's.
 */
export interface HouseMortgageBalance {
  id: ID;
  date: IsoDate;
  balance: number;
  note: string;
  source: 'statement' | 'estimate';
}
/** Money paid off on top of the regular payments. Actual spending: never part of the regular cost. */
export interface HouseMortgageOverpayment {
  id: ID;
  date: IsoDate;
  amount: number;
  note: string;
}
/** A regular monthly payment the family has ticked off as paid (kept apart from overpayments). */
export interface HouseMortgagePayment {
  id: ID;
  date: IsoDate;
  amount: number;
  note: string;
}
export interface HouseMortgagePaymentInput {
  /** Default: today. */
  date?: IsoDate;
  /** Default: the part's monthly payment. */
  amount?: number;
  note?: string;
}

/** One mortgage, or one part of a mortgage taken in parts. */
export interface HouseMortgage {
  id: ID;
  /** What the family calls it ("Main mortgage", "Extension loan"). */
  name: string;
  lender: string;
  accountRef: string;
  startDate: IsoDate | null;
  originalLoan: number | null;
  /** Annual interest rate, per cent. */
  interestRate: number | null;
  rateType: HouseMortgageRateType;
  repaymentType: HouseMortgageRepayment;
  /** When the fixed (or tracker) deal ends. */
  fixedEnds: IsoDate | null;
  /** The rate the lender moves you to afterwards (its standard variable rate), per cent, if known. */
  followOnRate: number | null;
  monthlyPayment: number | null;
  /** Day of the month the payment leaves, 1–31. */
  paymentDay: number | null;
  termEnds: IsoDate | null;
  /** How much can be overpaid each year without a charge, per cent of the balance (usually 10). */
  overpaymentAllowancePct: number | null;
  allowanceYear: HouseAllowanceYear;
  /** Early repayment charge notes ("3% until Dec 2028, then 1%"). */
  ercNotes: string;
  productFee: number | null;
  brokerName: string;
  brokerPhone: string;
  brokerEmail: string;
  notes: string;
  createdAt: IsoDateTime;
}

export interface HouseMortgageView extends HouseMortgage {
  /** The lender's figure: the newest statement balance (the original loan when none has been entered). */
  balance: number | null;
  balanceDate: IsoDate | null;
  /**
   * Homewick's estimate of what is owed today, worked out from the lender's last figure, the interest rate
   * (monthly compounding), the regular payments and any overpayments since. Never the lender's figure:
   * always label it "Homewick's estimate". Null when there is not enough to work it out (see `estimateNote`).
   */
  estimatedBalance: number | null;
  estimatedBalanceDate: IsoDate | null;
  /** How the estimate was reached, or what is missing, in plain words. */
  estimateNote: string | null;
  /** Newest first. */
  balances: HouseMortgageBalance[];
  /** Newest first. */
  overpayments: HouseMortgageOverpayment[];
  /** Regular payments ticked off as paid, newest first. */
  payments: HouseMortgagePayment[];
  fixDaysLeft: number | null;
  fixStage: HouseFixStage;
  /** Whole months left on the term. */
  termMonthsLeft: number | null;
  /** The term's end date has passed and something is still owed: time to speak to the lender. */
  termEnded: boolean;
  allowance: {
    yearStart: IsoDate;
    yearEnd: IsoDate;
    /** Pounds that can be overpaid this allowance year; null when no allowance % or balance is known. */
    limit: number | null;
    used: number;
    remaining: number | null;
    /** A plain-words warning when this year's overpayments are close to or over the allowance (or it is not known). */
    warning: string | null;
  };
}

export interface HouseMortgageInput {
  name?: string;
  lender?: string;
  accountRef?: string;
  startDate?: IsoDate | null;
  originalLoan?: number | null;
  /** Shortcut when adding: logs this as today's balance. Use the balance routes afterwards. */
  balance?: number | null;
  interestRate?: number | null;
  rateType?: HouseMortgageRateType;
  repaymentType?: HouseMortgageRepayment;
  fixedEnds?: IsoDate | null;
  followOnRate?: number | null;
  monthlyPayment?: number | null;
  paymentDay?: number | null;
  termEnds?: IsoDate | null;
  overpaymentAllowancePct?: number | null;
  allowanceYear?: HouseAllowanceYear;
  ercNotes?: string;
  productFee?: number | null;
  brokerName?: string;
  brokerPhone?: string;
  brokerEmail?: string;
  notes?: string;
}

export interface HouseMortgageBalanceInput {
  /** Default: today. */
  date?: IsoDate;
  balance: number;
  note?: string;
}
export interface HouseMortgageOverpaymentInput {
  /** Default: today. */
  date?: IsoDate;
  amount: number;
  note?: string;
  /**
   * No longer used: an overpayment is taken off Homewick's estimate, and the lender's own balance is only ever
   * what the family enters from a statement. Accepted and ignored so older clients keep working.
   */
  adjustBalance?: boolean;
}

export interface HouseProperty {
  /** What the home is worth now (the family's own figure or the last valuation). */
  value: number | null;
  valuedOn: IsoDate | null;
  purchasePrice: number | null;
  purchaseDate: IsoDate | null;
}
export type HousePropertyInput = Partial<HouseProperty>;

export interface HouseMortgageOverview {
  property: HouseProperty;
  parts: HouseMortgageView[];
  totals: {
    /** Sum of the lender's figures (each part's newest statement balance). */
    balance: number | null;
    /** Sum of Homewick's estimates for today; null unless every part with a balance has one. */
    estimatedBalance: number | null;
    monthlyPayment: number | null;
    /** Loan-to-value, per cent (balance ÷ property value); null when either is unknown. */
    ltv: number | null;
    /** Property value minus what is owed. */
    equity: number | null;
  };
  /** The part whose fixed rate ends soonest (ended ones included until they are updated). */
  nextFixEnd: { partId: ID; name: string; date: IsoDate; daysLeft: number; stage: HouseFixStage } | null;
}

/**
 * Estimates only — standard repayment-mortgage arithmetic with monthly compounding. A lender's
 * own figures will differ a little (daily interest, fees, exact dates).
 */
export interface HouseMortgageEstimate {
  /** False when there is not enough to work with (no balance, rate or term). */
  available: boolean;
  /** Why not, in plain words, when not available: what is missing, or that the term has ended with money still owed. */
  missing: string | null;
  /** What the payment could become at the comparison rate. Null when no `rate` was asked for. */
  comparison: {
    /** Per cent. */
    rate: number;
    /** When the new rate is assumed to start: the day the fix ends, or today if there is no fix (or it has ended). */
    from: IsoDate;
    /** Estimated balance on that day. */
    balanceThen: number;
    monthsLeftThen: number;
    payment: number;
    currentPayment: number | null;
    /** payment − currentPayment (positive = more each month). */
    difference: number | null;
  } | null;
  /** What paying extra would do, assuming today's rate for the whole term. Null when nothing extra was asked for or it cannot be worked out. */
  overpayment: {
    extraMonthly: number;
    lumpSum: number;
    /** With no overpayments. */
    baselineMonths: number;
    baselineInterest: number;
    months: number;
    interest: number;
    monthsSaved: number;
    interestSaved: number;
    /** The year's overpayments this would make, against the allowance; null when no allowance is known. */
    overAllowanceBy: number | null;
  } | null;
}

/* ─────────────────────────── Utilities & meter readings ───────────────────── */

export type HouseUtilityKind =
  | 'energy' // gas and electricity from one supplier
  | 'electricity'
  | 'gas'
  | 'water'
  | 'broadband'
  | 'council-tax'
  | 'tv-licence'
  | 'home-insurance'
  | 'phone'
  | 'other';
export type HousePaymentMethod = 'direct-debit' | 'card' | 'standing-order' | 'on-bill' | 'prepay' | 'other';

export interface HouseUtility {
  id: ID;
  kind: HouseUtilityKind;
  /** Who it is with ("Octopus Energy", "Bristol City Council"). */
  supplier: string;
  accountNumber: string;
  /** Tariff or plan name. */
  tariff: string;
  phone: string;
  website: string;
  paymentMethod: HousePaymentMethod | null;
  cost: number | null;
  costPeriod: 'month' | 'year';
  /** Day of the month it is paid, 1–31. */
  paymentDay: number | null;
  contractEnds: IsoDate | null;
  /** Count it in the household budget (off when the same bill is already in Renewals). */
  inBudget: boolean;
  /**
   * The real-world bill this is, in the words the cost registry uses (`CostItem.subject`: 'energy',
   * 'water', 'broadband', 'mobile', 'tv-licence', 'council-tax', 'home-insurance'); null for "other".
   * Money uses it to count a bill once when it is also in Renewals.
   */
  subject: string | null;
  notes: string;
  createdAt: IsoDateTime;
  /** Days until the contract ends; null without a date. */
  contractDaysLeft: number | null;
  /** What it works out at per month. */
  monthlyCost: number | null;
}

export interface HouseUtilityInput {
  kind: HouseUtilityKind;
  supplier?: string;
  accountNumber?: string;
  tariff?: string;
  phone?: string;
  website?: string;
  paymentMethod?: HousePaymentMethod | null;
  cost?: number | null;
  costPeriod?: 'month' | 'year';
  paymentDay?: number | null;
  contractEnds?: IsoDate | null;
  inBudget?: boolean;
  notes?: string;
}

export type HouseMeterKind = 'electricity' | 'gas' | 'water';

/** Where a reading came from. */
export type HouseReadingSource = 'manual' | 'photo' | 'smart-meter' | 'supplier' | 'estimate';
/**
 * reading = an ordinary reading; meter-change = the first reading of a new (or reset) meter, so it may be
 * lower than the one before; correction = replaces a reading that was wrong (the original is kept, marked).
 */
export type HouseReadingKind = 'reading' | 'meter-change' | 'correction';

export interface HouseReading {
  id: ID;
  /** Household-local day it was read. */
  date: IsoDate;
  /** "HH:mm" household-local. Readings saved before times were kept show 12:00. */
  time: string;
  value: number;
  note: string;
  source: HouseReadingSource;
  kind: HouseReadingKind;
  /** Serial number of the meter it was read from, when known (it changes when the meter is swapped). */
  serial: string;
  /** For a correction: the reading it replaced. */
  corrects: ID | null;
  /** Set once this reading has been corrected: when, by whom, and the reading that replaced it. */
  correctedAt: IsoDateTime | null;
  correctedBy: ID | null;
  correctedByReading: ID | null;
  /** Who saved it (null for readings from before this was kept, or from Homewick itself). */
  createdBy: ID | null;
  createdAt: IsoDateTime;
  /** Where a correction sorts among readings of the same day and time: that of the reading it corrected. Absent: `createdAt`. */
  sortAt?: IsoDateTime;
  /** Used since the reading before; null for the first reading, a meter change, or when the number went down. */
  usage: number | null;
  /** Days since the reading before. */
  days: number | null;
  /** usage ÷ days. */
  perDay: number | null;
}

export interface HouseMeter {
  id: ID;
  kind: HouseMeterKind;
  /** Only needed when there are two of a kind ("Garage", "Night rate"). */
  name: string;
  serial: string;
  /** MPAN (electricity) or MPRN (gas) — the supply number on the bill. */
  supplyNumber: string;
  /** Where it is in the house. */
  location: string;
  /** "kWh", "m³", "ft³", "units". */
  unit: string;
  notes: string;
  createdAt: IsoDateTime;
  /** Newest first. Only readings that stand: corrected ones are in `corrected`. */
  readings: HouseReading[];
  /** Readings that were later corrected, kept for the record (newest first). Never counted in usage. */
  corrected: HouseReading[];
  latest: HouseReading | null;
  /** Average over the last year of readings (or all of them when there is less). */
  averagePerDay: number | null;
  /** Rough cost a day at the household's energy tariff, when Renewals knows it; pounds. */
  estimatedCostPerDay: number | null;
  /** Days since the last reading; null when there is none. */
  daysSinceReading: number | null;
  /**
   * Only on the answer to POST …/readings: true when the same number had already been saved for this meter
   * a few minutes either side, so nothing new was added (a double tap, or two people reading the same meter).
   */
  alreadySaved?: boolean;
}

export interface HouseMeterInput {
  kind: HouseMeterKind;
  name?: string;
  serial?: string;
  supplyNumber?: string;
  location?: string;
  unit?: string;
  notes?: string;
}

/**
 * POST /api/house/meters/:id/readings. A number lower than the reading before is refused (400 `lower_than_before`)
 * unless `kind` is 'meter-change' or 'correction'. The same number for the same meter within
 * 30 minutes of a saved reading is not saved twice: the answer has `alreadySaved: true`.
 */
export interface HouseReadingInput {
  /** Default: today. */
  date?: IsoDate;
  /** "HH:mm" household-local. Default: now when the date is today, else 12:00. */
  time?: string;
  value: number;
  note?: string;
  /** Default 'manual'. */
  source?: HouseReadingSource;
  /** Default 'reading'. */
  kind?: HouseReadingKind;
  /** For a correction: the reading it replaces. Default: the reading just before this one. */
  corrects?: ID;
  /** For a meter change: the new meter's serial number (also saved on the meter). */
  newSerial?: string;
}
/**
 * PATCH /api/house/meters/:id/readings/:readingId. A note on its own is edited in place; a new value, day or time
 * is saved as a correction: the original stays, marked corrected by whom and when.
 */
export type HouseReadingPatch = Partial<Pick<HouseReadingInput, 'date' | 'time' | 'value' | 'note' | 'source'>>;

/* ───────────────────────────────── Contacts ───────────────────────────────── */

/** A tradesperson the family trusts (or is trying out). */
export interface HouseContact {
  id: ID;
  name: string;
  /** "Plumber", "Electrician", "Gas engineer"… free text with suggestions. */
  trade: string;
  company: string;
  phone: string;
  email: string;
  website: string;
  notes: string;
  /** 1–5 stars. */
  rating: number | null;
  lastUsed: IsoDate | null;
  /** null = not said yet. */
  wouldUseAgain: boolean | null;
  createdAt: IsoDateTime;
}

export interface HouseContactInput {
  name: string;
  trade?: string;
  company?: string;
  phone?: string;
  email?: string;
  website?: string;
  notes?: string;
  rating?: number | null;
  lastUsed?: IsoDate | null;
  wouldUseAgain?: boolean | null;
}

/** A number to ring when something goes wrong. */
export interface HouseEmergencyNumber {
  id: ID;
  label: string;
  /** May be empty for a starter line still to be filled in (the water supplier). */
  number: string;
  note: string;
  /** Hidden from children and the wall display. */
  adultsOnly: boolean;
  /** One of the UK national numbers Homewick starts with. */
  builtIn: boolean;
}
export interface HouseEmergencyNumberInput {
  label: string;
  number?: string;
  note?: string;
  /** Left out on a new line: grown-ups only when the label sounds private (alarm, code, key, safe, password, PIN). */
  adultsOnly?: boolean;
}

/** "Where things are": the stopcock, the fuse box, the spare keys. */
export interface HousePlace {
  id: ID;
  label: string;
  /** Where it is, in the family's words. Empty until filled in. */
  where: string;
  /** What it is for, shown under the label of the starter lines. */
  hint: string;
  /** Hidden from children and the wall display (spare keys). */
  adultsOnly: boolean;
  builtIn: boolean;
}
export interface HousePlaceInput {
  label: string;
  where?: string;
  /** Left out on a new line: grown-ups only when the label sounds private (alarm, code, key, safe, password, PIN). */
  adultsOnly?: boolean;
}

/**
 * The page anyone in the house can read. Adults get every line, including starter lines still
 * waiting to be filled in. Children and wall displays get only lines that are filled in and
 * not marked `adultsOnly`.
 */
export interface HouseEmergencyInfo {
  /** True on a demo server: the numbers are examples and the page must not offer to call them. */
  demo?: boolean;
  /** The home's address, to read out to the emergency services. */
  address: string;
  numbers: HouseEmergencyNumber[];
  places: HousePlace[];
}

/* ───────────────────────────────── Projects ───────────────────────────────── */

export type HouseProjectStatus = 'idea' | 'planning' | 'quoted' | 'in-progress' | 'done';

export interface HouseProjectTask {
  id: ID;
  title: string;
  done: boolean;
}
/**
 * What a set of quotes is for, when a project is really a comparison of suppliers (the removals firm,
 * the conveyancer, broadband for the new home). Null on an ordinary home project.
 */
export type HouseQuoteJob = 'removals' | 'conveyancing' | 'survey' | 'broadband' | 'insurance' | 'energy' | 'custom';

export interface HouseProjectQuote {
  id: ID;
  contactId: ID | null;
  /** The tradesperson or firm, as typed (filled from the contact when one is linked). */
  from: string;
  /** What is paid up front or once (the whole price for a one-off job), in pounds. */
  amount: number;
  date: IsoDate | null;
  accepted: boolean;
  notes: string;
  /** A regular charge on top (broadband, insurance paid monthly), per `regularPeriod`; null when there is none. */
  regular: number | null;
  regularPeriod: 'month' | 'year';
  /** Length of the contract in months; null when not said. */
  termMonths: number | null;
  /** The last day the price stands. */
  validUntil: IsoDate | null;
  /**
   * Everything over the contract: `amount` plus the regular charge for `termMonths`. With a regular charge
   * but no contract length, the first year is used (`termAssumed`).
   */
  termTotal: number;
  /** termTotal spread over the months it covers; null for a one-off price with no contract length. */
  averageMonthly: number | null;
  /** No contract length was given, so a year was assumed for the total. */
  termAssumed: boolean;
}

/** How a project's quotes compare. */
export interface HouseQuoteComparison {
  /** 'total' for one-off prices; 'monthly' (the average a month over each contract) when any quote has a regular charge. */
  basis: 'total' | 'monthly';
  /** The cheapest quote on that basis; null when none can be compared. */
  cheapestId: ID | null;
  /** The quote the family chose (the accepted one, when exactly one is). */
  chosenId: ID | null;
  /** How much the dearest comparable quote is above the cheapest on the same basis; null with fewer than two. */
  spread: number | null;
  /** One plain sentence on how they were compared, or what is missing. */
  note: string;
}
export interface HouseProjectSpend {
  id: ID;
  date: IsoDate;
  amount: number;
  description: string;
}

export interface HouseProject {
  id: ID;
  name: string;
  /** Set when the project is a comparison of quotes for one job; null for an ordinary home project. */
  jobKind: HouseQuoteJob | null;
  /** The move it is part of (moving house mode), if any. */
  moveId: ID | null;
  room: string | null;
  status: HouseProjectStatus;
  budget: number | null;
  startDate: IsoDate | null;
  targetDate: IsoDate | null;
  description: string;
  notes: string;
  createdAt: IsoDateTime;
  tasks: HouseProjectTask[];
  quotes: HouseProjectQuote[];
  /** Newest first. */
  spending: HouseProjectSpend[];
  spent: number;
  /** Sum of the accepted quotes. */
  quoted: number;
  /** budget − spent; null without a budget. */
  remaining: number | null;
  /** What is still expected to be spent: (accepted quotes, else the budget) − spent, never below 0. */
  plannedSpend: number;
  /** The quotes side by side; null until there is at least one. */
  comparison: HouseQuoteComparison | null;
}

export interface HouseProjectInput {
  name: string;
  /** Only when creating: what the quotes are for. */
  jobKind?: HouseQuoteJob | null;
  /** Only when creating: the move it belongs to. */
  moveId?: ID | null;
  room?: string | null;
  status?: HouseProjectStatus;
  budget?: number | null;
  startDate?: IsoDate | null;
  targetDate?: IsoDate | null;
  description?: string;
  notes?: string;
}
export interface HouseProjectQuoteInput {
  contactId?: ID | null;
  from?: string;
  /** Up front or once; 0 when everything is in the regular charge. */
  amount: number;
  date?: IsoDate | null;
  accepted?: boolean;
  notes?: string;
  regular?: number | null;
  /** Default 'month'. */
  regularPeriod?: 'month' | 'year';
  termMonths?: number | null;
  validUntil?: IsoDate | null;
}
export interface HouseProjectSpendInput {
  /** Default: today. */
  date?: IsoDate;
  amount: number;
  description?: string;
}

/* ───────────────────────────────── Summary ────────────────────────────────── */

export type HouseAttentionKind = 'maintenance' | 'warranty' | 'mortgage' | 'meter' | 'utility' | 'project' | 'moving';

/** Something on the overview's "needs attention" list. */
export interface HouseAttentionItem {
  /** Stable, e.g. "job:abc". */
  id: string;
  kind: HouseAttentionKind;
  /** overdue = the date has passed; soon = coming up; info = a nudge. */
  severity: 'overdue' | 'soon' | 'info';
  /** now = late or due within a fortnight (or a nudge); later = worth knowing, such as a deal ending in five months. */
  horizon: 'now' | 'later';
  icon: string;
  title: string;
  detail: string;
  date: IsoDate | null;
  daysLeft: number | null;
  /** In-app path. */
  url: string;
}

/** GET /api/house/summary — the overview page, and later the Today card and Ember. */
export interface HouseSummary {
  /** Most pressing first. */
  attention: HouseAttentionItem[];
  nextMaintenance: { id: ID; title: string; icon: string; nextDue: IsoDate; daysLeft: number } | null;
  mortgage: {
    lender: string;
    /** The lender's figure (statement). */
    balance: number | null;
    /** Homewick's estimate for today. */
    estimatedBalance: number | null;
    monthlyPayment: number | null;
    interestRate: number | null;
    ltv: number | null;
    fixedEnds: IsoDate | null;
    fixDaysLeft: number | null;
    fixStage: HouseFixStage;
  } | null;
  counts: {
    items: number;
    /** Sum of the noted prices. */
    inventoryValue: number;
    jobs: number;
    jobsOverdue: number;
    utilities: number;
    meters: number;
    contacts: number;
    projectsActive: number;
  };
  /** Utilities and bills per month, from the providers that have a cost. */
  monthlyBills: number;
  /** Typical maintenance cost over a year. */
  yearlyMaintenance: number;
  checklist: { total: number; done: number; dismissed: boolean };
  /** Moving house mode, when there is a move that is not finished. */
  moving: {
    id: ID;
    /** False while the family has switched the mode off (nothing on the agenda, no reminders). */
    active: boolean;
    movingDay: IsoDate | null;
    daysLeft: number | null;
    done: number;
    total: number;
  } | null;
}

/* ─────────────────────── Energy price-cap reference data ──────────────────── */
/*
 * Ofgem's price cap, kept as reference data with its history. It is NOT the household's own tariff
 * (`EnergyTariff`, typed in from a bill): screens always keep the two apart. Homewick ships the known
 * figures; an admin can point it at a maintained JSON file (`EnergyPriceCapFile`) and correct any
 * single figure by hand. Grown-ups only (children and wall displays get 403).
 *
 *   GET    /api/energy/price-cap                                   → EnergyPriceCapOverview
 *   PUT    /api/energy/price-cap/settings (EnergyPriceCapSettingsInput, admin) → EnergyPriceCapOverview
 *   POST   /api/energy/price-cap/fetch (admin)                     → EnergyPriceCapOverview (fetches the file now)
 *   PUT    /api/energy/price-cap/override (EnergyPriceCapOverrideInput, admin) → EnergyPriceCapOverview
 *   DELETE /api/energy/price-cap/override?periodFrom=&region=&paymentType= (admin) → EnergyPriceCapOverview
 */
export type EnergyPaymentType = 'direct-debit' | 'standard-credit' | 'prepayment';
/** One of the four figures of a cap row. Pence per kWh / pence per day, including VAT. */
export type EnergyCapFigure = 'electricityUnitRate' | 'electricityStandingCharge' | 'gasUnitRate' | 'gasStandingCharge';

export interface EnergyPriceCapRate {
  /** "<periodFrom>|<region>|<paymentType>", e.g. "2026-01-01|gb|direct-debit". */
  id: string;
  periodFrom: IsoDate;
  periodTo: IsoDate;
  /** "Jan–Mar 2026" */
  label: string;
  /** 'gb' = Great Britain average; otherwise an electricity region code such as "_L". */
  region: string;
  regionName: string;
  paymentType: EnergyPaymentType;
  electricityUnitRate: number;
  electricityStandingCharge: number;
  gasUnitRate: number | null;
  gasStandingCharge: number | null;
  /** 'built-in' = shipped with Homewick; 'fetched' = from the configured file; 'manual' = at least one figure typed in by an admin. */
  source: 'built-in' | 'fetched' | 'manual';
  /** Figures an admin has typed in over the built-in or fetched ones. */
  overridden: EnergyCapFigure[];
  updatedAt: IsoDateTime | null;
  /** The period has ended: these are not today's cap. */
  stale: boolean;
}

/** One change to the reference data, for the history list. */
export interface EnergyPriceCapChange {
  at: IsoDateTime;
  /** Who typed it in; null for a fetch. */
  by: ID | null;
  source: 'fetched' | 'manual';
  rateId: string;
  label: string;
  field: EnergyCapFigure;
  from: number | null;
  to: number | null;
}

export interface EnergyPriceCapOverview {
  /** False outside Great Britain (the cap does not apply). */
  appliesHere: boolean;
  /** The row used for this household today (its region and payment type, else the GB average). */
  current: EnergyPriceCapRate | null;
  /** Plain words about which row that is, e.g. "Great Britain average — no figures for South West England yet". */
  currentNote: string | null;
  /** No cap period covers today: the newest figures Homewick has are out of date. */
  stale: boolean;
  staleMessage: string | null;
  region: string;
  regionName: string;
  paymentType: EnergyPaymentType;
  /** Every period Homewick knows, newest first. */
  rates: EnergyPriceCapRate[];
  /** Newest first (up to 200). */
  history: EnergyPriceCapChange[];
  feed: {
    /** Shown to an admin where a price file can be read from here; otherwise everything else in `feed` is empty. */
    offered?: boolean;
    /** Empty when none is set. Never a secret: a plain web address. */
    url: string;
    enabled: boolean;
    lastAttemptAt: IsoDateTime | null;
    lastSuccessAt: IsoDateTime | null;
    lastError: string | null;
    /** Rows read on the last good fetch. */
    lastCount: number | null;
  };
  /** Where to check the figures by hand. */
  sourceUrl: string;
}

export interface EnergyPriceCapSettingsInput {
  feedUrl?: string;
  feedEnabled?: boolean;
  paymentType?: EnergyPaymentType;
  /** An electricity region code ("_L") or 'gb'; null = work it out from the household postcode. */
  region?: string | null;
}

/** Type in figures for one period (null removes a typed-in figure, going back to the built-in or fetched one). */
export interface EnergyPriceCapOverrideInput {
  periodFrom: IsoDate;
  /** Needed for a period Homewick does not know yet. */
  periodTo?: IsoDate;
  label?: string;
  /** Default 'gb'. */
  region?: string;
  /** Default 'direct-debit'. */
  paymentType?: EnergyPaymentType;
  electricityUnitRate?: number | null;
  electricityStandingCharge?: number | null;
  gasUnitRate?: number | null;
  gasStandingCharge?: number | null;
}

/**
 * The file an admin can point Homewick at (Settings on the energy page), served as JSON over http(s):
 *
 *   { "format": "homewick-energy-price-cap", "version": 1, "source": "Ofgem", "publishedAt": "2026-11-25",
 *     "periods": [ { "from": "2027-01-01", "to": "2027-03-31", "label": "Jan–Mar 2027",
 *       "rates": [ { "region": "gb", "paymentType": "direct-debit",
 *                    "electricity": { "unitRate": 27.1, "standingCharge": 53.2 },
 *                    "gas": { "unitRate": 6.1, "standingCharge": 33.9 } } ] } ] }
 *
 * Pence including VAT. `region` is "gb" or a region code "_A"…"_P"; `gas` may be left out. Rows that do not
 * make sense are skipped (and counted); a file with none that do is refused and the old figures are kept.
 */
export interface EnergyPriceCapFile {
  /** 'hearth-energy-price-cap' in files made before 0.8.7, still accepted. */
  format: 'homewick-energy-price-cap' | 'hearth-energy-price-cap';
  version: 1;
  source?: string;
  publishedAt?: string;
  periods: {
    from: IsoDate;
    to: IsoDate;
    label?: string;
    rates: {
      region: string;
      paymentType: EnergyPaymentType;
      electricity: { unitRate: number; standingCharge: number };
      gas?: { unitRate: number; standingCharge: number } | null;
    }[];
  }[];
}
