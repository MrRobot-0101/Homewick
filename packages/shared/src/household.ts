/**
 * Building blocks shared by the "household" modules (occasions, pets, trips, house, money,
 * vehicles, meals, smart home). Core owns these; modules feed them through `app.registry`.
 */
import type { AppNotification, ID, IsoDate } from './index.js';

/** How often a cost recurs. `one-off` items count once, in the month of `nextDue`. */
export type CostFrequency = 'weekly' | 'fortnightly' | 'four-weekly' | 'monthly' | 'quarterly' | 'yearly' | 'one-off';

export type CostCategory =
  | 'housing' // mortgage, rent, council tax
  | 'utilities' // energy, water, broadband, phone
  | 'insurance'
  | 'transport' // car finance, fuel, charging, tax, MOT, servicing
  | 'food'
  | 'subscriptions'
  | 'pets'
  | 'children'
  | 'holidays'
  | 'gifts'
  | 'savings'
  | 'debt'
  | 'other';

/**
 * What sort of figure a cost is. Money keeps these apart so that a guess is never shown as a bill:
 *  - `committed`  a bill or contract the family is tied to (mortgage, insurance, a booked balance)
 *  - `estimated`  worked out by Homewick, not typed in (energy from usage, home charging, upkeep)
 *  - `planned`    something the family intends but could still change (a project, an optional final payment)
 *  - `allowance`  a spending limit the family set for themselves (weekly food, presents). Real spending
 *                 logged in that category is counted INSTEAD of it, never on top of it.
 * What was actually spent is not a CostItem at all: it is logged in Money.
 */
export type CostKind = 'committed' | 'estimated' | 'planned' | 'allowance';

/**
 * One regular or expected household cost, reported by the module that owns it
 * (`app.registry.costs(module, () => CostItem[])`). The money module adds them all up.
 * GET /api/costs (adults only) → CostItem[]
 */
export interface CostItem {
  /** Unique within the module, stable across calls. */
  id: string;
  /** Module name, e.g. "vehicles". */
  module: string;
  label: string;
  category: CostCategory;
  /** Pounds (major currency units), always positive. */
  amount: number;
  frequency: CostFrequency;
  /** Next payment date, when known. */
  nextDue: IsoDate | null;
  /** Last payment date for costs that stop (a loan, a fixed-term contract). */
  endsOn: IsoDate | null;
  /** In-app path to the thing itself, e.g. "/vehicles/abc". */
  url: string;
  /** True when the figure is an estimate rather than something the family typed in. */
  estimated: boolean;
  /**
   * What sort of figure this is. A provider may leave it out: core fills it in
   * (`estimated` when `estimated` is true, otherwise `committed`), so readers of /api/costs always get it.
   */
  kind?: CostKind;
  /**
   * The real-world thing this pays for, when it is one a family might also have recorded in another
   * area: 'car-insurance', 'car-tax', 'mot', 'breakdown-cover', 'home-insurance', 'pet-insurance',
   * 'life-insurance', 'travel-insurance', 'energy', 'water', 'broadband', 'mobile', 'tv-licence',
   * 'council-tax', 'mortgage', 'boiler-service'. Two costs from different areas with the same subject
   * are probably the same bill; Money asks the family which one to count. Leave out when there is none.
   */
  subject?: string | null;
  /**
   * "<module>:<id>" of another cost that already includes this one (home charging is part of the
   * electricity bill). While that cost is being reported, this one is shown as a breakdown and left
   * out of totals; core clears the field when the other cost is not there, so it then counts normally.
   */
  partOf?: string | null;
  /**
   * Who may see this cost on its own line (its label, date and amount), when not every grown-up may:
   * presents someone is keeping private. `memberIds` = only these grown-ups; `hiddenFrom` = never these.
   * Money still counts it in every total, but shows it to anyone else only inside an aggregated
   * "Presents" figure (no label, no recipient, no single price). Leave out for an ordinary cost.
   */
  privateTo?: Pick<Visibility, 'memberIds' | 'hiddenFrom'> | null;
}

/**
 * One dated thing worth knowing about, reported by the module that owns it
 * (`app.registry.agenda(module, (from, to) => AgendaItem[])`): a vet appointment, an MOT,
 * a holiday starting, a warranty running out, an anniversary.
 * GET /api/agenda?from=YYYY-MM-DD&to=YYYY-MM-DD → AgendaItem[] (filtered for the viewer, sorted by date)
 *
 * Core also sends the reminders: for each entry in `remindDaysBefore`, one notification that many
 * days ahead (0 = on the day), to `memberIds` (or all adults when `adultOnly`, or everyone),
 * never to anyone in `hiddenFrom`. Modules therefore do NOT need their own job for date-based reminders.
 */
export interface AgendaItem {
  /** Unique within the module, stable across calls. */
  id: string;
  module: string;
  date: IsoDate;
  /** Last day, for things that span days (a trip). */
  endDate: IsoDate | null;
  /** "HH:mm" local, when it has a time. */
  time: string | null;
  title: string;
  /** One short line of context, e.g. "Biscuit · Riverside Vets". */
  detail: string | null;
  /** A single emoji. */
  icon: string;
  /** In-app path to open. */
  url: string;
  /** Who it concerns; empty = the whole household. */
  memberIds: ID[];
  /** Hidden from children and wall displays. */
  adultOnly: boolean;
  /** Members who must never see it (a present for them). */
  hiddenFrom: ID[];
  /** Days before `date` to send a reminder; empty = none. */
  remindDaysBefore: number[];
  /** Notification kind (and therefore which preference switch) for those reminders. */
  notifyKind: AppNotification['kind'];
  /**
   * The calendar event that shows this same thing, when the family has put it on the calendar
   * ("Add to calendar" on a trip or a vet appointment). Core checks the event still exists and
   * clears the field when it does not, so readers of /api/agenda can trust it.
   */
  eventId?: ID | null;
  /**
   * True when the family calendar already shows this (it has a live `eventId`, or the module says so:
   * a family member's birthday). Screens that list the calendar and the agenda side by side show such an
   * item once. Core always fills it in.
   */
  onCalendar?: boolean;
  /**
   * Which real-world bill or deadline this is, using the same words as `CostItem.subject`
   * ('car-insurance', 'mot', 'broadband'…). When two areas report the same subject on the same day
   * (the car's MOT in Vehicles and in Renewals), core shows it and reminds about it once.
   */
  subject?: string | null;
  /** Other areas that reported the same thing on the same day (filled in by core when it merges them). */
  alsoIn?: string[];
}

/* ───────────────────────── Platform: visibility, activity, recently deleted, search, health ───────────────────────── */

/**
 * Who may see a record surfaced outside its own area (activity log, recently deleted, search).
 * Core applies it for every viewer; an area still filters its own lists as before.
 *  - `adultOnly`  never shown to children or wall displays
 *  - `adminOnly`  only family admins
 *  - `hiddenFrom` members who must not see it (the person a surprise is for)
 *  - `memberIds`  when set, only these members (a private record), plus nobody else
 */
export interface Visibility {
  adultOnly?: boolean;
  adminOnly?: boolean;
  hiddenFrom?: ID[];
  memberIds?: ID[];
}

/** One line of the household activity log. `changes` hold display-safe text only, never secrets. */
export interface ActivityEntry {
  id: ID;
  at: string;
  /** Null when the wall display or Homewick itself did it. */
  memberId: ID | null;
  viaDisplay: boolean;
  module: string;
  action: string;
  recordType: string;
  recordId: ID | null;
  summary: string;
  changes: { field: string; from: string | null; to: string | null }[];
  url: string | null;
  /** Done by someone who has since left the household (their id is gone; shown as "Former member"). */
  formerMember?: boolean;
}

/** Something deleted that can still be put back, until `purgeAt`. */
export interface DeletedItem {
  id: ID;
  module: string;
  recordType: string;
  recordId: ID;
  title: string;
  deletedAt: string;
  deletedBy: ID | null;
  purgeAt: string;
}

/** One search result. `url` opens it in the app. */
export interface SearchHit extends Visibility {
  module: string;
  type: string;
  id: ID;
  title: string;
  subtitle?: string | null;
  url: string;
  date?: IsoDate | null;
}

export type IntegrationStatus = 'ok' | 'warning' | 'error' | 'off' | 'unknown';

/** How a connected service is doing, for the admin's Integrations page. Never carries credentials. */
export interface IntegrationHealth {
  name: string;
  label: string;
  status: IntegrationStatus;
  message: string | null;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  /** Stand-in tested only, never checked against the real service. */
  verified: boolean;
  detail: Record<string, string | number | boolean | null>;
}

/** GET /api/activity?limit=&before=&module=&memberId= — newest first. Pass `nextCursor` as `before` for the next page. */
export interface ActivityPage {
  entries: ActivityEntry[];
  nextCursor: string | null;
}

/** GET /api/search?q= — every hit the viewer may see, best match first. */
export interface SearchResults {
  q: string;
  hits: SearchHit[];
}

/** How long the activity log and recently deleted keep things (GET|PUT /api/platform/retention, admins change it). */
export interface PlatformRetention {
  /** Days the activity log is kept (30–3650, default 365). */
  activityDays: number;
  /** Days a deleted thing can still be put back (1–365, default 30). */
  trashDays: number;
}
