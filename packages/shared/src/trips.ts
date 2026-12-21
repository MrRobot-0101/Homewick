/**
 * Holidays and trips — API contract.
 * Owned by the trips module: its request/response types live in this file only.
 *
 * Who can do what
 * - Everyone signed in can read trips, bookings, the itinerary, ideas and packing lists.
 * - Money is for adults: costs, payments and budgets are `null` / empty for children and wall displays,
 *   and the budget routes refuse them.
 * - Children can add ideas, heart them, and add / tick things on their own or the shared packing list.
 * - Wall displays are read-only and never see booking references, contact details, notes or links.
 * - Idea costs are for adults too: children cannot see or set them.
 *
 * The calendar link belongs to the server: it creates, moves and deletes the trip's event on the
 * family calendar (through the calendar's own routes, as the person asking), and drops the link
 * when someone deletes the event from the calendar.
 *
 * Routes (topic `trips`)
 *   GET    /api/trips                                   → TripSummary[]
 *   GET    /api/trips/next                              → TripNextView
 *   GET    /api/trips/countries                         → TripCountry[]
 *   GET    /api/trips/packing-templates                 → TripPackingTemplate[]
 *   POST   /api/trips                    (adult, TripInput)            → TripDetail
 *   GET    /api/trips/:id                               → TripDetail
 *   PATCH  /api/trips/:id                (adult, Partial<TripInput>)   → TripDetail
 *   DELETE /api/trips/:id                (adult)                       → { ok: true }   (its calendar event goes too)
 *   POST   /api/trips/:id/calendar       (adult)                       → TripDetail   (puts the trip on the family calendar)
 *   DELETE /api/trips/:id/calendar       (adult)                       → TripDetail   (takes it off again)
 *
 *   POST   /api/trips/:id/bookings              (adult, TripBookingInput)          → TripBooking
 *   PATCH  /api/trips/:id/bookings/:bookingId   (adult, Partial<TripBookingInput>) → TripBooking
 *   DELETE /api/trips/:id/bookings/:bookingId   (adult)                            → { ok: true }
 *
 *   POST   /api/trips/:id/plan                  (adult, TripPlanItemInput)          → TripPlanItem
 *   PATCH  /api/trips/:id/plan/:itemId          (adult, Partial<TripPlanItemInput>) → TripPlanItem
 *   DELETE /api/trips/:id/plan/:itemId          (adult)                             → { ok: true }
 *
 *   POST   /api/trips/:id/ideas                 (TripIdeaInput)            → TripIdea
 *   PATCH  /api/trips/:id/ideas/:ideaId         (Partial<TripIdeaInput>; adults, or the child who added it) → TripIdea
 *   DELETE /api/trips/:id/ideas/:ideaId         (same)                     → { ok: true }
 *   POST   /api/trips/:id/ideas/:ideaId/heart   ({ on?: boolean } — omitted = toggle) → TripIdea
 *   POST   /api/trips/:id/ideas/:ideaId/promote (adult, TripIdeaPromoteInput) → TripPlanItem
 *
 *   POST   /api/trips/:id/packing               (TripPackingItemInput)     → TripPackingItem
 *   POST   /api/trips/:id/packing/apply         (TripPackingApplyInput)    → { added: number }
 *   PATCH  /api/trips/:id/packing/:itemId       (Partial<TripPackingItemInput> & { packed?: boolean }) → TripPackingItem
 *   DELETE /api/trips/:id/packing/:itemId                                  → { ok: true }
 *
 *   GET    /api/trips/:id/budget                (adult)                    → TripBudgetView
 *   PUT    /api/trips/:id/budget                (adult, TripBudgetInput)   → TripBudgetView
 *   POST   /api/trips/:id/spends                (adult, TripSpendInput)    → TripSpend
 *   PATCH  /api/trips/:id/spends/:spendId       (adult, Partial<TripSpendInput>) → TripSpend
 *   DELETE /api/trips/:id/spends/:spendId       (adult)                    → { ok: true }
 *
 *   GET    /api/trips/travellers                → TripTraveller[] (adults: everyone; children: themselves; displays: none)
 *   PUT    /api/trips/travellers/:memberId      (adult, TripTravellerInput) → TripTraveller
 *   GET    /api/trips/documents                 → TravelDocumentView[] (adults: everyone's; children: their own; displays: none)
 *   POST   /api/trips/documents                 (adult, TravelDocumentInput)          → TravelDocumentView
 *   PATCH  /api/trips/documents/:docId          (adult, Partial<TravelDocumentInput>) → TravelDocumentView
 *   DELETE /api/trips/documents/:docId          (adult)                               → { ok: true }
 *
 * Files: booking confirmations are attachments with ownerType "trips.booking" and the booking id.
 */
import type { CostSplit, CostSplitInput, ID, IsoDate, IsoDateTime } from './index.js';

/* ─────────────────────────────────── Trips ─────────────────────────────────── */

export type TripStatus = 'idea' | 'planned' | 'booked' | 'done';

/** Where a trip sits relative to today: no dates yet / just an idea, still to come, happening now, or over. */
export type TripPhase = 'idea' | 'upcoming' | 'now' | 'past';

export interface Trip {
  id: ID;
  name: string;
  /** Town, resort or region, e.g. "Albufeira". */
  destination: string;
  /** Country name as shown to people, e.g. "Portugal". Empty when not said. */
  country: string;
  /** Null while the dates are undecided. */
  startDate: IsoDate | null;
  /** Last day (inclusive). Null exactly when `startDate` is. */
  endDate: IsoDate | null;
  /** Who is going. Empty = the whole family. */
  memberIds: ID[];
  /** A single emoji. */
  emoji: string;
  /** Hex cover colour. */
  color: string;
  /** Blank for wall displays. */
  notes: string;
  status: TripStatus;
  /**
   * The family-calendar event that shows this trip, while it is still there. Read-only: use
   * POST / DELETE /api/trips/:id/calendar. The server keeps the event in step with the trip.
   */
  calendarEventId: ID | null;
  /**
   * IANA time zone where the trip happens (e.g. "America/New_York"), used for "Day N" and today's
   * plan while away. Null = the household's own time zone.
   */
  timezone: string | null;
  createdBy: ID | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export type TripInput = Partial<Pick<Trip, 'destination' | 'country' | 'startDate' | 'endDate' | 'memberIds' | 'emoji' | 'color' | 'notes' | 'status' | 'timezone'>> &
  Pick<Trip, 'name'>;

export interface TripPackingProgress {
  total: number;
  packed: number;
  /** The viewer's own list (their items plus nothing shared); null for displays or when they have no items. */
  mine: { total: number; packed: number } | null;
}

/** A payment or cancellation deadline on a booking. Adults only. */
export interface TripDeadline {
  kind: 'balance' | 'cancel';
  bookingId: ID;
  /** Booking title, e.g. "Villa Sol". */
  title: string;
  /** Pounds still to pay (balance) — null for a cancellation deadline. */
  amount: number | null;
  /** Null when there is a balance but no date was given. */
  date: IsoDate | null;
  /** Days from today; negative = overdue. Null with no date. */
  daysLeft: number | null;
}

export interface TripBudgetTotals {
  /** Sum of the budget lines. */
  planned: number;
  /** Total cost of bookings. */
  committed: number;
  /** Logged spending. */
  spent: number;
  /** planned − committed − spent (can be negative). */
  remaining: number;
}

export interface TripSummary extends Trip {
  phase: TripPhase;
  /** "Sleeps" until it starts (0 once it has started); null without dates or when past. */
  daysUntil: number | null;
  /** Nights away; null without dates. */
  nights: number | null;
  /** 1-based day of the trip while it is happening, by the date where the trip is; otherwise null. */
  dayNumber: number | null;
  /** While the trip is happening: today's date where the trip is (its time zone). Otherwise null. */
  localToday: IsoDate | null;
  /**
   * The travellers resolved to real members: everyone when nobody was named, otherwise the named
   * people still in the family (empty if all of them have since been removed).
   */
  travellerIds: ID[];
  /**
   * True when particular people were named and none of them is still in the family (or every one was
   * taken off): nobody is going yet. Shown as "No travellers yet"; never read as "everyone".
   */
  unassigned?: boolean;
  bookingCount: number;
  packing: TripPackingProgress;
  /** Unpaid balances and coming cancellation deadlines, soonest first. Always empty for children and displays. */
  deadlines: TripDeadline[];
  /** Passport / document checks that need a look (never the "fine" ones). Adults see everyone's, children their own, displays none. */
  documentWarnings: TripDocumentCheck[];
  /** Null for children and displays. */
  budget: TripBudgetTotals | null;
}

/** GET /api/trips/next — the trip happening now, else the soonest planned or booked one. */
export interface TripNextView {
  today: IsoDate;
  trip: TripSummary | null;
  /** "Today on holiday": today's plan while the trip is happening; otherwise empty. */
  todayEntries: TripDayEntry[];
}

export interface TripDetail extends TripSummary {
  bookings: TripBooking[];
  /** Day by day: bookings placed on their days plus the added plan items. */
  itinerary: TripDay[];
  planItems: TripPlanItem[];
  ideas: TripIdea[];
  packing: TripPackingProgress & { items: TripPackingItem[] };
  /** Every traveller's check, including the ones that are fine. Filtered for the viewer like `documentWarnings`. */
  documents: TripDocumentReport;
}

/* ───────────────────────────────── Bookings ────────────────────────────────── */

export type TripBookingType = 'flight' | 'accommodation' | 'car-hire' | 'train' | 'ferry' | 'transfer' | 'activity' | 'insurance' | 'other';

export interface TripBooking {
  id: ID;
  tripId: ID;
  type: TripBookingType;
  /** What it is, e.g. "Flight to Faro" or "Villa Sol". Filled in from the type and provider when left blank. */
  title: string;
  /** Airline, hotel, hire company, insurer… */
  provider: string;
  /** Booking reference. Blank for wall displays. */
  reference: string;
  /** Departure / check-in / pick-up / start of cover. */
  startDate: IsoDate | null;
  /** "HH:mm" local to wherever it happens. For accommodation: check-in from. */
  startTime: string | null;
  /** Arrival / check-out / drop-off / end of cover. */
  endDate: IsoDate | null;
  /** For accommodation: check-out by. */
  endTime: string | null;
  /** Address or place. */
  place: string;
  /** Flights, trains, ferries, transfers: where from (e.g. "LGW") and where to. */
  fromPlace: string;
  toPlace: string;
  /** Flight number, train or sailing, e.g. "EZY8431". */
  flightNumber: string;
  /** Flights: how many hours before departure online check-in opens (24, 48, 720…). Null = no reminder. */
  checkInOpensHours: number | null;
  /** Who it is for. Empty = everyone on the trip. */
  memberIds: ID[];
  /** Total cost in pounds. Null when not entered — and always null for children and displays. */
  cost: number | null;
  /** Amount paid so far, pounds. Null for children and displays. */
  paid: number | null;
  /** cost − paid, never negative. Null when there is no cost, and for children and displays. */
  balance: number | null;
  /** When the balance has to be paid. Null for children and displays. */
  balanceDueDate: IsoDate | null;
  /**
   * The cost split between people (the trip's members and saved guests), each with their part and a paid tick.
   * Null when it isn't split (the "Split the cost" tick is off), and always for children and displays. Needs `cost`:
   * the shares add up to it.
   */
  costSplit: CostSplit | null;
  /** Last day to cancel without losing money. Null for children and displays. */
  cancelBy: IsoDate | null;
  /** Blank for wall displays. */
  contactPhone: string;
  /** "Manage my booking" link. Blank for wall displays. */
  contactUrl: string;
  notes: string;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export type TripBookingInput = Partial<
  Pick<
    TripBooking,
    | 'title'
    | 'provider'
    | 'reference'
    | 'startDate'
    | 'startTime'
    | 'endDate'
    | 'endTime'
    | 'place'
    | 'fromPlace'
    | 'toPlace'
    | 'flightNumber'
    | 'checkInOpensHours'
    | 'memberIds'
    | 'cost'
    | 'paid'
    | 'balanceDueDate'
    | 'cancelBy'
    | 'contactPhone'
    | 'contactUrl'
    | 'notes'
  >
> &
  Pick<TripBooking, 'type'> & {
    /** Null stops splitting the cost. Needs a cost on the booking. */
    costSplit?: CostSplitInput | null;
  };

/* ───────────────────────────────── Itinerary ───────────────────────────────── */

export interface TripPlanItem {
  id: ID;
  tripId: ID;
  date: IsoDate;
  /** "HH:mm" or null for "some time that day". */
  time: string | null;
  title: string;
  place: string;
  /** Blank for wall displays. */
  notes: string;
  /** Blank for wall displays. */
  url: string;
  /** The idea this was promoted from, if any. */
  ideaId: ID | null;
  createdBy: ID | null;
  createdAt: IsoDateTime;
}

export type TripPlanItemInput = Partial<Pick<TripPlanItem, 'time' | 'place' | 'notes' | 'url'>> & Pick<TripPlanItem, 'date' | 'title'>;

export type TripDayEntryKind = 'depart' | 'arrive' | 'check-in' | 'check-out' | 'pick-up' | 'drop-off' | 'starts' | 'ends' | 'plan';

/** One line of a day: either a moment of a booking (a flight leaving, a check-in) or an added plan item. */
export interface TripDayEntry {
  /** Stable key, unique within the trip. */
  key: string;
  source: 'booking' | 'plan';
  kind: TripDayEntryKind;
  bookingId: ID | null;
  bookingType: TripBookingType | null;
  planItemId: ID | null;
  time: string | null;
  /** A single emoji. */
  icon: string;
  title: string;
  /** One short line, e.g. "EZY8431 · arrives 14:05". */
  detail: string | null;
  place: string;
  url: string | null;
  notes: string;
}

export interface TripDay {
  date: IsoDate;
  /** 1-based day of the trip; null for a day before or after the trip dates. */
  dayNumber: number | null;
  entries: TripDayEntry[];
}

/* ─────────────────────────────── Activity ideas ────────────────────────────── */

export interface TripIdea {
  id: ID;
  tripId: ID;
  title: string;
  /** Blank for wall displays. */
  url: string;
  /** Rough cost in pounds, for the whole family. Null for children and wall displays (and only adults can set it). */
  cost: number | null;
  /** Blank for wall displays. */
  notes: string;
  /** Members who want to do it. */
  hearts: ID[];
  /** Set once it has been put on a day of the itinerary. */
  plannedDate: IsoDate | null;
  planItemId: ID | null;
  createdBy: ID | null;
  createdAt: IsoDateTime;
}

export type TripIdeaInput = Partial<Pick<TripIdea, 'url' | 'cost' | 'notes'>> & Pick<TripIdea, 'title'>;

export interface TripIdeaPromoteInput {
  date: IsoDate;
  time?: string | null;
}

/* ───────────────────────────────── Packing ─────────────────────────────────── */

export type TripPackingCategory = 'clothes' | 'toiletries' | 'documents' | 'tech' | 'health' | 'kids' | 'gear' | 'food' | 'other';

export interface TripPackingItem {
  id: ID;
  tripId: ID;
  /** Whose list it is on; null = the shared family list. */
  memberId: ID | null;
  name: string;
  category: TripPackingCategory;
  quantity: number;
  packed: boolean;
  packedBy: ID | null;
  sortOrder: number;
  createdBy: ID | null;
  createdAt: IsoDateTime;
}

export type TripPackingItemInput = Partial<Pick<TripPackingItem, 'memberId' | 'category' | 'quantity'>> & Pick<TripPackingItem, 'name'>;

export type TripPackingTemplateId = 'beach' | 'city' | 'ski' | 'camping' | 'baby' | 'uk-weekend';

export interface TripPackingTemplateItem {
  name: string;
  category: TripPackingCategory;
  /** `each` = one per traveller's own list; `shared` = once, on the family list. */
  scope: 'each' | 'shared';
  quantity: number;
}

export interface TripPackingTemplate {
  id: TripPackingTemplateId;
  name: string;
  emoji: string;
  description: string;
  items: TripPackingTemplateItem[];
}

/** Start a list from a built-in template, or copy the list from another trip. Existing items are never duplicated. */
export interface TripPackingApplyInput {
  template?: TripPackingTemplateId;
  fromTripId?: ID;
  /** Whose lists get the per-person items (default: everyone going). Children can only name themselves. */
  memberIds?: ID[];
}

/* ───────────────────────── Passports & travel documents ────────────────────── */

export type TravelDocumentType = 'passport' | 'ghic' | 'driving-licence' | 'visa' | 'other';

export type TravelDocumentStatus = 'ok' | 'renew-soon' | 'expired' | 'unknown';

export interface TravelDocument {
  id: ID;
  memberId: ID;
  type: TravelDocumentType;
  /** Free text for visas and others, e.g. "ESTA". Blank for the rest. */
  label: string;
  /** Passports: issuing country (default "United Kingdom"). Visas / travel authorisations: the country it is for. */
  country: string;
  issueDate: IsoDate | null;
  expiryDate: IsoDate | null;
  notes: string;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface TravelDocumentView extends TravelDocument {
  /** Days until it expires (negative = expired); null with no expiry date. */
  daysLeft: number | null;
  /** `renew-soon` = under nine months left on a passport, under three on anything else. */
  status: TravelDocumentStatus;
}

export type TravelDocumentInput = Partial<Pick<TravelDocument, 'label' | 'country' | 'issueDate' | 'expiryDate' | 'notes'>> & Pick<TravelDocument, 'memberId' | 'type'>;

/**
 * Which passport rule of thumb applies to a destination:
 * - `home`: within the UK — no passport needed.
 * - `cta`: Ireland, Isle of Man, Channel Islands — no passport by law, but carriers usually want photo ID.
 * - `schengen`: issued less than 10 years before arrival AND valid at least 3 months after leaving (UK passports).
 * - `six-months`: at least 6 months left on the day you arrive.
 * - `validity`: a set time left, counted from arrival or departure (Turkey: 150 days from arrival).
 * - `stay`: valid for the length of the stay.
 * These are the rules for British passports. Outside the UK, the Common Travel Area and Schengen they are
 * rules Homewick cannot be sure of, so a passport that passes is only ever said to "meet the usual rule" —
 * check GOV.UK before booking. A country Homewick does not recognise has no rule at all (see
 * `TripDocumentReport.known`), and there is no general six-month rule.
 */
export type TripPassportRule = 'home' | 'cta' | 'schengen' | 'six-months' | 'validity' | 'stay';

export interface TripCountry {
  name: string;
  rule: TripPassportRule;
  /** Other names Homewick reads as this country: islands, regions, short forms ("Tenerife", "Majorca" → Spain). */
  aliases: string[];
}

/** `problem` = very likely to be refused; `check` = worth a look; `missing` = no passport details saved. */
export type TripDocumentCheckLevel = 'ok' | 'check' | 'problem' | 'missing';

export interface TripDocumentCheck {
  memberId: ID;
  /** Which document the line is about. */
  type: TravelDocumentType;
  level: TripDocumentCheckLevel;
  /** Short and specific, e.g. "Sam's passport runs out before you get home". */
  title: string;
  /** The reasoning in a sentence or two, always worded as something to check. */
  detail: string;
  documentId: ID | null;
  expiryDate: IsoDate | null;
}

export interface TripDocumentReport {
  /** Null when the trip has no country, no dates yet, or a country Homewick does not recognise. */
  rule: TripPassportRule | null;
  /** False when a country was given that Homewick does not recognise ("Tenerife" is; "Narnia" is not). */
  known: boolean;
  /** The country Homewick matched the trip's country to (an island or region gives its country); null when none. */
  matchedCountry: string | null;
  /** The rule in plain words, e.g. "Most of Europe: issued in the last 10 years and valid for 3 months after you leave". */
  ruleSummary: string;
  /** Extra guidance for the destination (travel authorisations, photo ID…). */
  note: string | null;
  /** gov.uk foreign travel advice for the country (or its index page). */
  adviceUrl: string;
  checks: TripDocumentCheck[];
  /** When Homewick's rule table was last reviewed (shown beside the checks), and where it comes from. */
  rulesReviewed?: IsoDate;
  rulesSource?: string;
}

/**
 * A traveller's nationality, as far as entry rules go. GOV.UK writes entry requirements for British
 * passport holders; Homewick's table covers Irish and EU / EEA / Swiss citizens only where they travel
 * freely, and nobody else (those get "we couldn't check this").
 */
export type TravellerNationality = 'british' | 'irish' | 'eu' | 'other';

/** GET /api/trips/travellers — adults see everyone, children themselves, displays nobody. Never a passport number. */
export interface TripTraveller {
  memberId: ID;
  /** Null = not said: the passport's issuing country is used, else the check says it could not tell. */
  nationality: TravellerNationality | null;
  updatedAt: IsoDateTime | null;
}

/** PUT /api/trips/travellers/:memberId (adult). */
export interface TripTravellerInput {
  nationality: TravellerNationality | null;
}

/* ────────────────────────────────── Budget ─────────────────────────────────── */

export type TripBudgetCategory = 'travel' | 'accommodation' | 'food' | 'activities' | 'spending' | 'other';

export interface TripBudgetLine {
  category: TripBudgetCategory;
  /** The budget for this category, pounds. */
  planned: number;
  /** Cost of bookings in this category. */
  committed: number;
  /** Logged spending in this category. */
  spent: number;
  /** planned − committed − spent. */
  remaining: number;
}

export interface TripSpend {
  id: ID;
  tripId: ID;
  date: IsoDate;
  /** Pounds. */
  amount: number;
  category: TripBudgetCategory;
  paidBy: ID | null;
  note: string;
  /** What was paid in the local currency, when entered that way. */
  foreignAmount: number | null;
  /** e.g. "EUR". */
  foreignCurrency: string | null;
  /** Units of foreign currency per £1 used for the conversion. */
  rate: number | null;
  createdAt: IsoDateTime;
}

/** Give `amount` in pounds, or `foreignAmount` with `rate` (and the server works out the pounds). */
export type TripSpendInput = Partial<Pick<TripSpend, 'date' | 'amount' | 'category' | 'paidBy' | 'note' | 'foreignAmount' | 'foreignCurrency' | 'rate'>>;

export interface TripBudgetView {
  tripId: ID;
  /** One line per category, always all six, in a fixed order. */
  lines: TripBudgetLine[];
  totals: TripBudgetTotals;
  /** Of the bookings' cost, how much has been paid and how much is still owed. */
  bookingsPaid: number;
  bookingsOwed: number;
  /** Days of the trip still to come (the whole trip beforehand, 0 afterwards); null without dates. */
  daysLeft: number | null;
  /** remaining ÷ daysLeft; null when there are no days left or no dates. */
  perDay: number | null;
  /** Average logged spending per day so far while away; null before the trip. */
  spentPerDay: number | null;
  /** The holiday currency and the rate last used, remembered for the quick "spent" form. */
  currency: string | null;
  rate: number | null;
  /** Newest first. */
  spends: TripSpend[];
}

export interface TripBudgetInput {
  /** Categories left out keep their figure. */
  lines?: { category: TripBudgetCategory; planned: number }[];
  currency?: string | null;
  rate?: number | null;
}
