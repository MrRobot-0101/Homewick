/*
 * Plan my day (Homewick 0.9.0): the planner contract.
 *
 * One deterministic planner on the household server turns a request ("Saturday, two of us, £60 all in, no more
 * than 45 minutes each way, home by five") into up to three feasible plans with a timeline and an itemised cost.
 * Ember may help to read the request and to word the answer, but every place, time, price and distance in a plan
 * comes from the server's own data and arithmetic. Money is always integer minor units (pence).
 */
import type { ID, IsoDate, IsoDateTime } from './index.js';

/** "HH:mm", household-local. */
export type ClockTime = string;

export type PlanTravelMode = 'car' | 'public-transport' | 'walk' | 'cycle';

/**
 * Every planning mode changes real constraints, ranking or behaviour (see `server/src/modules/planner/modes.ts`).
 * Grouped in the UI: a few visible chips and a More menu.
 */
export type PlanMode =
  // Discovery
  | 'surprise-me'
  | 'try-something-new'
  | 'hidden-gems'
  | 'worth-the-drive'
  | 'new-to-the-area'
  // Company
  | 'date-night'
  | 'family-time'
  | 'everyone-wins'
  | 'meet-halfway'
  | 'special-occasion'
  | 'bring-the-dog'
  // Time
  | 'make-the-most-of-today'
  | 'something-tonight'
  | 'got-an-hour'
  | 'perfect-timing'
  | 'magic-window'
  // Money
  | 'on-a-budget'
  | 'free-days-out'
  | 'deal-hunter'
  | 'last-chance'
  // Weather and energy
  | 'rainy-day'
  | 'plan-b'
  | 'take-it-easy'
  | 'stay-at-home'
  // Going further
  | 'road-trip'
  | 'while-were-there'
  | 'weekend-away'
  | 'mystery-day-out'
  | 'big-day-out'
  // Memories
  | 'been-there-before'
  | 'remember-when'
  | 'our-year-together';

export type PlanModeGroup = 'discovery' | 'company' | 'time' | 'money' | 'weather' | 'further' | 'memories';

export interface PlanModeInfo {
  mode: PlanMode;
  label: string;
  group: PlanModeGroup;
  /** One short line on what it changes. */
  hint: string;
  /** Shown as a chip; the rest live in More. */
  primary: boolean;
  /** Needs a grown-up (date night, special occasion…). */
  adultsOnly: boolean;
}

/** Where the day starts. Never a live location: an approximate area someone chose. */
export interface PlanOrigin {
  kind: 'home' | 'area' | 'trip';
  label: string;
  /** Rounded to about 1 km before it is stored or used. */
  latitude: number;
  longitude: number;
  /** For a trip base, the trip it belongs to (permission-checked). */
  tripId?: ID | null;
}

export interface PlanRequirements {
  dog: boolean;
  stepFree: boolean;
  lessWalking: boolean;
  indoorOnly: boolean;
  avoidCrowds: boolean;
  /** Include a meal stop (lunch or dinner, by the window). Default true for windows over 4 hours. */
  meal: boolean | null;
}

export interface PlanRequest {
  /** The household's own words, when the request came as a sentence. Kept with the draft, never sent to a Cloud service. */
  text: string | null;
  date: IsoDate;
  /** The free window, household-local. */
  window: { start: ClockTime; end: ClockTime };
  /** People from the household who are going. */
  memberIds: ID[];
  /** Others coming along (not members). */
  guests: { adults: number; children: number; childAges: number[] };
  /** All in, for the whole party, pence. Null = no budget given. */
  budgetMinor: number | null;
  /** Longest acceptable journey each way, minutes. Null = the household default. */
  maxTravelMinutes: number | null;
  transport: PlanTravelMode;
  origin: PlanOrigin;
  /** Meet halfway: the other party's approximate area. */
  meetArea: PlanOrigin | null;
  requirements: PlanRequirements;
  /** Categories or place ids to leave out. Never relaxed automatically. */
  exclusions: string[];
  modes: PlanMode[];
  /** "Something different": prefer places the household has not been. */
  novelty: 'familiar' | 'balanced' | 'new';
}

/** What the planner assumed, so people can see it and change it. */
export interface PlanAssumption {
  key: 'date' | 'window' | 'people' | 'budget' | 'travel' | 'transport' | 'origin' | 'requirements' | 'novelty' | 'meal';
  label: string;
  value: string;
  source: 'you' | 'profile' | 'settings' | 'calendar' | 'default';
  /** The part of `value` the person said themselves, when the rest came from their profile. */
  said?: string;
}

/** Asked only when the answer changes the result materially. */
export interface PlanQuestion {
  key: PlanAssumption['key'];
  question: string;
  options: { label: string; patch: Partial<PlanRequest> }[];
}

export type CostStatus = 'confirmed' | 'estimate' | 'unknown' | 'free';

export interface PlanCostLine {
  label: string;
  /** Pence; null when unknown. Unknown is never treated as free. */
  amountMinor: number | null;
  status: CostStatus;
  /** "2 adults × £14.50", "4 tickets sold in pairs = 2 pairs", "38 miles at 18p a mile". */
  basis: string;
  stopId: ID | null;
  evidenceUrl: string | null;
  checkedAt: IsoDateTime | null;
}

export interface PlanMoney {
  currency: 'GBP';
  confirmedMinor: number;
  estimatedMinor: number;
  /** Lines whose cost could not be found. */
  unknown: string[];
  lines: PlanCostLine[];
  /**
   * Against the budget: `yes` only when everything is confirmed or estimated and the total fits; `uncertain` when
   * something is unknown or estimates make it close; `no` when it does not fit; null when there is no budget.
   */
  withinBudget: 'yes' | 'uncertain' | 'no' | null;
}

export interface PlanTravelLeg {
  minutes: number;
  km: number;
  mode: PlanTravelMode;
  /** `estimate`: straight-line distance with a detour factor and average speed. Never a guarantee. */
  basis: 'route' | 'estimate';
}

export interface PlanStopDetails {
  openingHours: string | null;
  /** "Open 10:00–16:00 on Saturday", "Hours not known: check before you go". */
  hoursNote: string;
  parking: string | null;
  access: string | null;
  dogs: string | null;
  indoor: boolean | null;
  website: string | null;
  bookingUrl: string | null;
  directionsUrl: string | null;
  evidenceUrl: string | null;
  attribution: string | null;
  source: string;
  lastCheckedAt: IsoDateTime | null;
  freshness: 'fresh' | 'stale' | 'unknown';
  /** Provider rights: may this stop's details go to an AI provider or be read aloud? */
  aiAllowed: boolean;
  speechAllowed: boolean;
  /** The show named in this stop's "check the time" line may be named to an AI provider. Left out: it may not. */
  showAiAllowed?: boolean;
  /**
   * The Discover listing this stop is (0.9.4): its event id, so the app can show the provider's own card (title,
   * times, price and credit, verbatim) wherever the plan appears. Null for places and ideas.
   */
  eventId?: ID | null;
}

export interface PlanStop {
  /** Stable within a plan across edits and versions. */
  id: ID;
  kind: 'activity' | 'meal' | 'break' | 'home';
  placeId: string | null;
  title: string;
  category: string | null;
  start: ClockTime;
  end: ClockTime;
  travelFromPrevious: PlanTravelLeg | null;
  town: string | null;
  latitude: number | null;
  longitude: number | null;
  locked: boolean;
  details: PlanStopDetails;
  /** What someone should still check ("Check today's flying display time with the park"). */
  checks: string[];
  /** Hidden until revealed in a mystery day out (adults can reveal everything). */
  hidden: boolean;
}

export interface PlanWeather {
  summary: string;
  rainChance: number | null;
  /** Forecasts older than 6 hours, or more than 7 days ahead, are marked stale. */
  stale: boolean;
}

export interface PlanOption {
  id: ID;
  title: string;
  /** Plain words: "You both enjoy wildlife and this fits before your 5 pm plans." Never a private calendar title or anyone's feedback. */
  reason: string;
  /** The reason was built from what the people going like. It stays on the household server: it is never sent to an AI provider. */
  reasonFromTaste?: boolean;
  leaveAt: ClockTime;
  returnAt: ClockTime;
  stops: PlanStop[];
  money: PlanMoney;
  weather: PlanWeather | null;
  /** An indoor alternative for the main stop, when the plan is outdoors. `aiAllowed` left out: an AI provider is not told its name. */
  rainyAlternative: { placeId: string; title: string; aiAllowed?: boolean } | null;
  /** What still needs checking, most important first. */
  checks: string[];
  /** Things that make the plan uncertain (estimated travel, unknown parking, stale forecast). */
  uncertainty: string[];
  /** familiar / related / new, for the 70/20/10 mix. */
  novelty: 'familiar' | 'related' | 'new';
}

export interface PlanNoFit {
  reason: string;
  /** The smallest useful change, for the household to decide (never applied automatically). */
  suggestions: { label: string; patch: Partial<PlanRequest> }[];
  /** Clearly labelled fallbacks: leads, saved ideas or an at-home plan. */
  fallbacks: { kind: 'lead' | 'saved' | 'at-home'; title: string; note: string }[];
}

export type PlanStatus = 'draft' | 'shared' | 'confirmed' | 'cancelled' | 'done';

export interface PlanVoteSummary {
  yes: number;
  maybe: number;
  no: number;
  /** How many people the plan is shared with (owner included). */
  of: number;
  /** The viewer's own vote. Never who else said no. */
  mine: 'yes' | 'maybe' | 'no' | null;
}

export interface PlanCalendarState {
  /** One calendar entry per confirmed plan; null until confirmed. */
  eventId: ID | null;
  confirmedVersion: number | null;
  /** Something changed since the last confirmation that the calendar does not show yet. */
  outOfDate: boolean;
}

export interface Plan {
  id: ID;
  /** Increases with every saved change. Edits send it back (optimistic concurrency): a stale version is refused. */
  version: number;
  status: PlanStatus;
  ownerId: ID;
  sharedWith: ID[];
  title: string;
  request: PlanRequest;
  assumptions: PlanAssumption[];
  questions: PlanQuestion[];
  options: PlanOption[];
  chosenOptionId: ID | null;
  noFit: PlanNoFit | null;
  votes: Record<ID, PlanVoteSummary>;
  calendar: PlanCalendarState;
  canUndo: boolean;
  /** The last version the household confirmed, kept when a later edit fails. */
  lastConfirmed: PlanOption | null;
  /** Everything the plan relied on was checked at this time. */
  checkedAt: IsoDateTime;
  /** Where the data came from, for the source note at the bottom of a plan. */
  sources: { id: string; label: string; attribution: string | null }[];
  /** What the person looking has said about how it went (only ever their own answer), or null when they have not. */
  myFeedback?: { outcome: PlanFeedbackOutcome; verdict: PlanFeedbackVerdict | null; reasons: PlanFeedbackReason[]; memory: string } | null;
  /** Whether "How did it go?" applies, once the day has come: not for a plan cancelled with its Cancel button. */
  feedbackOpen?: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export type PlanRequestPatch = Partial<Omit<PlanRequest, 'requirements' | 'origin' | 'transport'>> & {
  requirements?: Partial<PlanRequirements>;
  /** null goes back to home, or to the usual way of getting there. */
  origin?: PlanRequest['origin'] | null;
  transport?: PlanRequest['transport'] | null;
};

export interface PlanStartInput {
  /** A sentence ("Saturday, two of us, £60 all in…") or the short form, or both (the form wins where both say something). */
  text?: string;
  request?: PlanRequestPatch;
  /** Save straight away as a private draft. */
  save?: boolean;
}

export interface PlanPreview {
  /** Not saved yet (null) or the saved draft. */
  planId: ID | null;
  plan: Plan;
}

export type PlanEditKind =
  | 'swap-lunch'
  | 'less-walking'
  | 'cheaper'
  | 'bring-the-dog'
  | 'rain'
  | 'swap-stop'
  | 'remove-stop'
  | 'lock'
  | 'unlock'
  | 'choose'
  | 'reveal'
  | 'request';

export interface PlanEditInput {
  kind: PlanEditKind;
  /** The plan version this edit was made against. */
  version: number;
  optionId?: ID;
  stopId?: ID;
  /** For `swap-stop`: a specific replacement from the alternatives list. */
  placeId?: string;
  /** For `request`: change the request and replan, keeping locked stops. */
  request?: PlanRequestPatch;
}

export interface PlanEditResult {
  plan: Plan;
  changed: boolean;
  /** "Swapped lunch to Windmill Corner Kitchen. Saves £6." or "No other lunch fits before 2 pm, so the plan is unchanged." */
  message: string;
}

export interface PlanAlternatives {
  stopId: ID;
  alternatives: { placeId: string; title: string; note: string }[];
}

export interface PlanShareInput {
  version: number;
  memberIds: ID[];
}

export interface PlanVoteInput {
  optionId: ID;
  vote: 'yes' | 'maybe' | 'no';
}

/** Preview of what confirming would put on the calendar, after rechecking availability and sources. */
export interface PlanConfirmPreview {
  version: number;
  optionId: ID;
  entry: { title: string; start: IsoDateTime; end: IsoDateTime; location: string; memberIds: ID[]; description: string };
  /** Problems found on the recheck. Blocking ones stop confirmation until the plan is changed or someone accepts. */
  problems: { message: string; blocking: boolean }[];
  /** A token the confirm call must send back: makes the write idempotent and ties it to this preview. */
  confirmKey: string;
}

export interface PlanConfirmInput {
  version: number;
  optionId: ID;
  confirmKey: string;
  /** Accept the non-blocking problems shown in the preview. */
  acceptWarnings?: boolean;
}

export type PlanFeedbackOutcome = 'went' | 'didnt-go' | 'cancelled';
export type PlanFeedbackVerdict = 'would-return' | 'been-before' | 'never-suggest-again' | 'liked-it' | 'not-for-us';
export type PlanFeedbackReason = 'too-expensive' | 'too-far' | 'too-busy' | 'weather' | 'too-tiring' | 'not-our-thing' | 'closed' | 'other';

export interface PlanFeedbackInput {
  outcome: PlanFeedbackOutcome;
  /** For the verdict, reasons, memory and album: left out keeps what was said before; null or "" takes it back. */
  verdict?: PlanFeedbackVerdict | null;
  reasons?: PlanFeedbackReason[];
  /** Optional memory, kept with the plan for Remember when (never shared automatically). */
  memory?: string;
  /** Permission-checked album to link (only its id is stored). */
  albumId?: ID | null;
}

export interface PlanSummary {
  id: ID;
  title: string;
  status: PlanStatus;
  date: IsoDate;
  ownerId: ID;
  sharedWith: ID[];
  updatedAt: IsoDateTime;
  /** Waiting for the viewer's feedback (outing has passed, confirmed, no answer yet). */
  feedbackDue: boolean;
}

/* ───────────────────────── What Ember knows about me ───────────────────────── */

export interface TasteExplicit {
  interests: string[];
  foodLikes: string[];
  foodDislikes: string[];
  /** Usual spend per outing for the whole party, pence. */
  usualSpendMinor: number | null;
  transport: PlanTravelMode | null;
  maxTravelMinutes: number | null;
  crowds: 'avoid' | 'dont-mind' | null;
  energy: 'easy' | 'moderate' | 'active' | null;
  /** Comfortable walking, km. */
  walkingKm: number | null;
  /** Chosen by the member; never inferred. */
  accessNeeds: ('step-free' | 'seating' | 'quiet-space' | 'accessible-toilet' | 'short-walks')[];
  pets: boolean | null;
  preferredCompany: ('family' | 'couple' | 'friends' | 'solo')[];
  /** Names only ("National Trust"). Never numbers or log-ins. */
  memberships: string[];
  routines: string[];
  seasonal: ('spring' | 'summer' | 'autumn' | 'winter')[];
}

export interface InferredTopic {
  topic: string;
  label: string;
  /** Words, not percentages. */
  strength: 'light' | 'some' | 'strong';
  from: ('opened' | 'saved' | 'calendar' | 'feedback' | 'plans')[];
  pinned: boolean;
  lastSeen: IsoDate | null;
}

export interface TasteProfile {
  memberId: ID;
  /** Learning switched on for this member (and allowed by the household). */
  learning: boolean;
  /** Household setting: learning allowed at all. */
  householdLearning: boolean;
  pausedUntil: IsoDate | null;
  explicit: TasteExplicit;
  inferred: InferredTopic[];
  /** Topics the member told Ember to forget; kept so they are not learned again from the same history. */
  forgotten: string[];
  /** Temporary settings for one trip or plan (never become the profile). */
  temporary: { label: string; until: IsoDate }[];
  /** When the inferred history was last cleared. Older history is not used again. */
  resetAt: IsoDateTime | null;
  /** Shown under "How long this is kept". */
  retention: string;
  onboarded: boolean;
  /** Demo only: the learned topics are fixed samples; nothing is learned from visitors. */
  sample?: boolean;
  /** A child nobody has turned learning on for: only an admin can (Discover settings). Learning is off until then. */
  needsParent?: boolean;
}

/** GET /api/discover/planner/children (admins): each child and whether an admin has turned learning on for them. */
export interface ChildLearning {
  memberId: ID;
  name: string;
  /** Off unless an admin turned it on. Off also removes what was learned and stops suggestions for that child. */
  learning: boolean;
}

export type TasteExplicitInput = Partial<TasteExplicit>;

export interface TasteAction {
  action: 'pin' | 'unpin' | 'forget' | 'correct' | 'pause' | 'resume' | 'reset' | 'learning-on' | 'learning-off';
  topic?: string;
  /** For `correct`: the right strength, or `none` to remove. */
  strength?: InferredTopic['strength'] | 'none';
  /** For `pause`: until this date. */
  until?: IsoDate;
}

/* ───────────────────────────── Proactive ───────────────────────────── */

export type ProactiveKind = 'weekend' | 'dry-spell' | 'favourite-announced' | 'saved-expiring' | 'weather-backup';

export interface ProactiveSuggestion {
  id: ID;
  kind: ProactiveKind;
  title: string;
  reason: string;
  request: Partial<PlanRequest>;
  createdAt: IsoDateTime;
}

export interface ProactiveSettings {
  /** Household: in-app suggestions on Today and Discover. */
  enabled: boolean;
  /** Per member. */
  frequency: 'off' | 'weekly' | 'fortnightly';
  quietStart: ClockTime;
  quietEnd: ClockTime;
  muted: ProactiveKind[];
  /** Also send through existing notifications (off by default). */
  notify: boolean;
}

export interface ProactiveActionInput {
  action: 'show' | 'cheaper' | 'another-weekend' | 'dismiss' | 'stop';
}

/* ───────────────────────────── Challenges ───────────────────────────── */

export type ChallengeTemplate = 'twelve-dates' | 'explore-your-county' | 'ten-free-outings' | 'seasonal-adventures' | 'milestones' | 'custom';

export interface Challenge {
  id: ID;
  template: ChallengeTemplate;
  title: string;
  /** Household challenges are shared; personal ones only their owner sees. */
  scope: 'household' | 'personal';
  ownerId: ID;
  target: number;
  /** Counted from confirmed outings ("We went") and manual ticks only. */
  progress: number;
  /** Whether this viewer may hide, show again or undo entries (the server decides; a child may not on household ones). */
  canManage?: boolean;
  /** What counts, in words. */
  rule: string;
  startDate: IsoDate;
  endDate: IsoDate | null;
  dismissed: boolean;
  completedAt: IsoDate | null;
  entries: { id: ID; title: string; date: IsoDate; source: 'outing' | 'manual' }[];
}

export interface ChallengeInput {
  template: ChallengeTemplate;
  title?: string;
  scope?: 'household' | 'personal';
  target?: number;
  startDate?: IsoDate;
  endDate?: IsoDate | null;
}

/* ───────────────────────────── Regional catalogue ───────────────────────────── */

export interface RegionalStatus {
  mode: 'off' | 'shadow' | 'on';
  configured: boolean;
  lastSuccessAt: IsoDateTime | null;
  lastError: string | null;
  cells: number;
  items: number;
}

/** Discover's view of the regional catalogue's events (Homewick Cloud), for the Events list. */
export interface CatalogueEventsStatus {
  /** The catalogue is set up and switched on here. False on self-hosted servers, and in shadow mode. */
  active: boolean;
  /** The household has a home position (coordinates) to look near. */
  hasHome: boolean;
  /** The household's location name, when it has one. */
  locationName: string | null;
  /** When the catalogue last answered for this household's areas. */
  lastSuccessAt: IsoDateTime | null;
  /** Upcoming catalogue events now in Discover. */
  events: number;
  /** Providers whose terms require a credit where their listings appear (e.g. 'datathistle'). */
  credits: string[];
}

export interface PlannerSettings {
  /** Household: planner learning allowed. */
  learning: boolean;
  /** Household: Ember may read requests and word plans with the AI model (when Ember AI is set up). */
  modelAssist: boolean;
  proactive: boolean;
  /** Default longest journey each way, minutes. */
  defaultMaxTravelMinutes: number;
  defaultTransport: PlanTravelMode;
  /** Fuel or charging estimate, pence per mile (from Vehicles when set). */
  pencePerMile: number;
  /** A manually chosen leisure allowance per month, pence. Never read from bank data. */
  monthlyAllowanceMinor: number | null;
}

/* ───────── Places near you ───────── */

/** The one group a place is shown under in "Places near you". */
export type PlaceGroup = 'cinema-theatre' | 'museums' | 'outdoors' | 'sport' | 'indoor-fun' | 'food' | 'shops' | 'clubs';

export const PLACE_GROUPS: readonly PlaceGroup[] = ['cinema-theatre', 'museums', 'outdoors', 'sport', 'indoor-fun', 'food', 'shops', 'clubs'];

export const PLACE_GROUP_LABEL: Record<PlaceGroup, string> = {
  'cinema-theatre': 'Cinemas and theatres',
  museums: 'Museums and attractions',
  outdoors: 'Parks, playgrounds and beaches',
  sport: 'Swimming and sport',
  'indoor-fun': 'Indoor fun',
  food: 'Cafés and restaurants',
  shops: 'Markets and shops',
  clubs: 'Clubs, classes and more',
};

/** Today's opening, only when the hours can be read for certain. Times are household local "HH:mm". */
export type PlaceOpening =
  | { state: 'open'; closes: string | null }
  | { state: 'opens-later'; opens: string }
  | { state: 'closed-now' }
  | { state: 'closed-today' };

export interface NearbyPlace {
  id: ID;
  name: string;
  group: PlaceGroup;
  /** Plain words for what it is ("Museum", "Cinema", "Café"). */
  kind: string;
  town: string | null;
  distanceKm: number;
  /** True when the source only knows the area, not the spot. */
  distanceApprox: boolean;
  opening: PlaceOpening | null;
  /**
   * The hours on the day "best for you now" is about, or today in "nearest first": open or closed then, listed but not to be relied on (for a bank
   * holiday, or for any other reason), or not listed at all. `open-air`: none listed for somewhere that has none by
   * nature, such as a park or a beach, so there is nothing to check.
   */
  plannedHours: 'open' | 'closed' | 'holiday' | 'unsure' | 'unlisted' | 'open-air';
  /** Null when not known. */
  price: 'free' | 'paid' | 'donation' | null;
  indoor: boolean | null;
  wheelchair: 'yes' | 'limited' | 'no' | null;
  dogs: 'yes' | 'leashed' | 'no' | null;
  /** Only facilities the source says the place has. */
  facilities: string[];
  hygiene: { rating: string; date: string; url: string; /** The credit the rating's source asks for. */ credit: string } | null;
  /** https only. */
  website: string | null;
  mapUrl: string;
  /** The source, and the credit it asks for. */
  provider: string;
  /** More than one name when records from several sources were put together. */
  source: string;
  attribution: string | null;
  /** Each source's credit, with the page it links to. */
  credits: { text: string; url: string | null }[];
  /** At most three plain reasons it is where it is in "best for you now". */
  reasons: string[];
  /** One of the places picked for the top of the page. */
  recommended: boolean;
}

/**
 * Why the list is as it is: `free-plan` (places need Homewick Plus), `no-home` (no home position), `off` (no places
 * source is switched on), `not-covered` (the catalogue has nothing for this area), `not-yet` (still being collected),
 * `failing` (nothing usable is held and the last try to get places did not work),
 * `ok` otherwise (the filters or the distance may still leave nothing).
 */
export type NearbyPlacesStatus = 'ok' | 'free-plan' | 'no-home' | 'off' | 'not-covered' | 'not-yet' | 'failing';

export interface NearbyPlacesPage {
  status: NearbyPlacesStatus;
  places: NearbyPlace[];
  /** How many match the filters, across every page. */
  total: number;
  offset: number;
  /** The distance looked within. */
  radiusKm: number;
  /** Homewick Cloud (places come from its catalogue). */
  cloud: boolean;
  checkedAt: string;
  /** The day "best for you now" was worked out for: from the evening, tomorrow. */
  goodFor: 'today' | 'tomorrow';
}

/** One outside source of places, sessions or facts about them, for the page "Where places come from". */
export type PlaceDataSource = 'sample' | 'osm' | 'os-greenspace' | 'overture' | 'openactive' | 'food-hygiene' | 'wikidata' | 'datathistle';

export interface PlaceDataSources {
  /** Only what this household holds information from now, or has switched on. */
  sources: PlaceDataSource[];
  /** Some of it came through Homewick Cloud's regional catalogue. */
  catalogue: boolean;
}

/** A place the person asking has hidden with "Not for us", with the credit its sources ask for. */
export type HiddenPlace = Pick<NearbyPlace, 'id' | 'name' | 'kind' | 'town' | 'provider' | 'source' | 'attribution' | 'credits'>;
