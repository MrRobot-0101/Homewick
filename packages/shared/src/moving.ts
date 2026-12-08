/**
 * Moving house mode — API contract. Part of "Our home" (module `house`, topic `house`): a guided, dated
 * plan from the offer being accepted to the first week in the new home, a change-of-address list built
 * from the providers the family has already recorded, and quotes compared side by side (the quotes are
 * Our home's project quotes: see `HouseProject.jobKind` and `HouseProjectQuote` in house.ts).
 *
 * Grown-ups only, like the rest of Our home, with one exception: `GET /api/house/moving/family`, which
 * children and the wall display may read once the family has chosen to share the move. It carries the
 * moving day and the steps marked for the whole family, and never an address, a price or a supplier.
 *
 * Routes (all under /api/house):
 *   GET    moving                                   → MovingState
 *   POST   moving (MoveInput)                       → MoveView        (409 `move_exists` while another move is not finished)
 *   PATCH  moving/:id (MovePatch)                   → MoveView        (`active: false` switches the mode off; the plan is kept)
 *   DELETE moving/:id                               → { ok: true }    (Recently deleted can put it back)
 *   POST   moving/:id/finish (MoveFinishInput)      → MovingState     (hands over to the "Getting settled" checklist)
 *   POST   moving/:id/steps (MoveStepInput)         → MoveView        (a step of the family's own)
 *   PATCH  moving/:id/steps/:stepId (MoveStepPatch) → MoveView
 *   DELETE moving/:id/steps/:stepId                 → MoveView
 *   POST   moving/:id/addresses {name}              → MoveView        (a line of the family's own on the change-of-address list)
 *   PATCH  moving/:id/addresses/:key (MoveAddressPatch) → MoveView
 *   DELETE moving/:id/addresses/:key                → MoveView        (lines the family added only)
 *   GET    moving/family                            → MoveFamilyView  (everyone signed in, displays too; 404 when not shared)
 *
 * Quotes for the move: POST /api/house/projects with `jobKind` and `moveId`, then the project quote routes.
 * Dated steps go on the household agenda (Today, the wall display, Ember) with reminders while the mode is on.
 */
import type { HouseQuoteJob } from './house.js';
import type { ID, IsoDate, IsoDateTime } from './index.js';

/** Buying (solicitor, survey, mortgage offer, exchange, completion) or renting (referencing, tenancy, deposit). */
export type MoveKind = 'buying' | 'renting';

/** Where a step sits in the move. */
export type MoveStage = 'legal' | 'ready' | 'day' | 'after';

/** active = switched on; paused = switched off for now (kept, but quiet); finished = moved in. */
export type MoveStatus = 'active' | 'paused' | 'finished';

export interface MoveStep {
  id: ID;
  /** The starter step it came from; null for a step the family added. */
  key: string | null;
  title: string;
  /** One or two plain sentences of why or how; empty for the family's own steps. */
  hint: string;
  stage: MoveStage;
  /** When it is due: set by hand, or worked out from the move's dates. Null until there is a date to work from. */
  dueDate: IsoDate | null;
  /** The date was set by hand, so it stays put when the move's dates change. */
  dateFixed: boolean;
  /** Days from today to `dueDate` (negative once it has passed). */
  daysLeft: number | null;
  done: boolean;
  doneAt: IsoDateTime | null;
  /** Fine for the whole family: shown to children and on the wall display when the move is shared. */
  family: boolean;
  /** Days before `dueDate` to remind. */
  remindDaysBefore: number[];
  /** In-app path that helps get it done. */
  url: string | null;
  /** The "Getting settled" line this step shares its tick with (ticking one ticks the other). */
  checklistId: string | null;
  /** The kind of quote that helps with this step (compare removals firms, conveyancers…). */
  quoteJob: HouseQuoteJob | null;
  /** Added by the family. */
  custom: boolean;
  notes: string;
}

/** Where a line on the change-of-address list came from. */
export interface MoveAddressSource {
  area: 'renewals' | 'money' | 'house' | 'suggested' | 'custom';
  /** "Car insurance — Ford Focus", "Direct debit", "Broadband". */
  label: string;
  /** In-app path to the record. */
  url: string | null;
}

/** Someone to tell about the new address. */
export interface MoveAddressLine {
  /** Stable: the provider's name in lower case for lines built from Homewick, the line's id for the family's own. */
  key: string;
  /** Who to tell: "Octopus Energy", "Your bank". */
  name: string;
  sources: MoveAddressSource[];
  done: boolean;
  doneAt: IsoDateTime | null;
  /** The family said this one does not need telling. */
  skipped: boolean;
  custom: boolean;
}

/** A quote comparison that belongs to the move (a project with `jobKind`). */
export interface MoveJob {
  projectId: ID;
  name: string;
  jobKind: HouseQuoteJob;
  quotes: number;
  /** The cheapest quote on the comparison's basis. */
  cheapest: { from: string; termTotal: number; averageMonthly: number | null } | null;
  chosen: { from: string; termTotal: number; averageMonthly: number | null } | null;
  basis: 'total' | 'monthly';
}

export interface Move {
  id: ID;
  kind: MoveKind;
  status: MoveStatus;
  /** The new address. Grown-ups only: never on the agenda, the wall display or the family view. */
  newAddress: string;
  /** When the offer was accepted (or the tenancy agreed): the legal steps are dated from it. */
  offerDate: IsoDate | null;
  /** Exchange of contracts, once known (buying). Until then it is assumed two weeks before moving day. */
  exchangeDate: IsoDate | null;
  /** Completion and moving day (or the day the keys are collected). */
  movingDay: IsoDate | null;
  /** Show moving day and the family steps to the children and on the wall display. */
  shareWithFamily: boolean;
  notes: string;
  createdAt: IsoDateTime;
  finishedAt: IsoDateTime | null;
  /** Set when finished: the day the family moved in. */
  movedInOn: IsoDate | null;
}

export interface MoveView extends Move {
  /** Soonest first; steps with no date after those with one. */
  steps: MoveStep[];
  /** Days from today to moving day. */
  daysLeft: number | null;
  progress: { done: number; total: number };
  /** The first step not yet done (by date). */
  next: MoveStep | null;
  /** Who to tell about the new address, built from Renewals, Money and Our home plus the usual suspects. */
  addresses: MoveAddressLine[];
  /** Quote comparisons for this move. */
  jobs: MoveJob[];
}

/** GET /api/house/moving */
export interface MovingState {
  /** The move under way (switched on or off); null when there is none. */
  move: MoveView | null;
  /** Moves already finished, newest first. */
  finished: Move[];
}

export interface MoveInput {
  kind: MoveKind;
  offerDate?: IsoDate | null;
  exchangeDate?: IsoDate | null;
  movingDay?: IsoDate | null;
  newAddress?: string;
  /** Default false: the children and the wall display see nothing until the family is ready to tell them. */
  shareWithFamily?: boolean;
  notes?: string;
}
export interface MovePatch extends Partial<Omit<MoveInput, 'kind'>> {
  /** Switch moving house mode on or off. */
  active?: boolean;
}
export interface MoveFinishInput {
  /** Default: moving day, or today when there is none (or it is still to come). */
  movedInOn?: IsoDate;
}

export interface MoveStepInput {
  title: string;
  dueDate?: IsoDate | null;
  notes?: string;
  family?: boolean;
  remindDaysBefore?: number[];
}
export interface MoveStepPatch {
  title?: string;
  /**
   * A date set by hand. On the exchange or moving-day step this moves the move's own date, and every step
   * worked out from it moves too. Null puts a starter step back on its worked-out date.
   */
  dueDate?: IsoDate | null;
  done?: boolean;
  notes?: string;
  family?: boolean;
  remindDaysBefore?: number[];
}
export interface MoveAddressPatch {
  done?: boolean;
  skipped?: boolean;
}

/** GET /api/house/moving/family — what everyone in the house may see once the move is shared. */
export interface MoveFamilyView {
  movingDay: IsoDate | null;
  daysLeft: number | null;
  steps: { id: ID; title: string; dueDate: IsoDate | null; done: boolean }[];
}
