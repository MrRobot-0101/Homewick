/**
 * Family occasions and wishlists — API contract.
 * Owned by the occasions module: its request/response types live in this file only.
 *
 * Five things live here: occasions (birthdays, anniversaries, Christmas, anything else with a date),
 * gift ideas with budgets, wishlists, date-night ideas matched to free evenings, and the family bucket list.
 *
 * THE PRIVACY RULE (enforced by the server on every route, including counts and totals):
 *   - nobody ever receives anything about a present where they are the recipient;
 *   - a present can also be hidden from other chosen members, or from all the children;
 *   - the owner of a wishlist never learns that something on it has been claimed, or by whom;
 *   - wall displays never receive presents, budgets or wishlists at all.
 * A present the viewer may not see behaves exactly as if it did not exist (404, left out of every sum).
 *
 * Who can use what: everyone except wall displays. Children see occasions, wishlists and the bucket list,
 * and the gift ideas the rule above allows; budgets, money totals and date nights are for adults.
 * Money is pounds (major units).
 */
import type { ID, IsoDate, IsoDateTime, NearbyEventCategory } from './index.js';

/* ───────────────────────────────── Occasions ───────────────────────────────── */

export type OccasionKind = 'birthday' | 'anniversary' | 'christmas' | 'custom';

/**
 * How the date is worked out each year. `fixed` = the same day and month as `date`.
 * The others move: Mothering Sunday (UK, three weeks before Easter), Father's Day (third Sunday of June), Easter Sunday.
 */
export type OccasionDateRule = 'fixed' | 'mothers-day-uk' | 'fathers-day' | 'easter';

/**
 * One occasion with its next date worked out for today.
 *
 * Ids: `birthday-m-<memberId>` (made automatically for every member with a birthday), `birthday-p-<personId>`
 * (an added person with a birthday), `christmas` (built in), or an opaque id for ones the family added.
 *
 * GET  /api/occasions[?includePast=1][&includeHidden=1]  → OccasionView[] (next date soonest first; finished one-offs last)
 * GET  /api/occasions/:id                                → OccasionView
 * POST /api/occasions            (adult, OccasionInput)  → OccasionView
 * PATCH /api/occasions/:id       (adult, OccasionPatch)  → OccasionView
 * DELETE /api/occasions/:id      (adult; not for built-in ones) → { ok: true }
 */
export interface OccasionView {
  id: ID;
  kind: OccasionKind;
  title: string;
  /** A single emoji. */
  icon: string;
  /**
   * The first / original date: date of birth, wedding day, the day of a one-off.
   * When `yearKnown` is false only the day and month mean anything.
   */
  date: IsoDate;
  /** False when the family did not give a year (so no age or "12 years" is shown). */
  yearKnown: boolean;
  dateRule: OccasionDateRule;
  repeat: 'yearly' | 'once';
  /** Household members it is about (the birthday person, the couple, Mum on Mother's Day). See `forEveryone`. */
  memberIds: ID[];
  /** Added people it is about. */
  personIds: ID[];
  /**
   * True when it is about the whole household (Christmas, or one added with nobody named).
   * False when it is about particular people — even when those people have since left the household,
   * so `memberIds` and `personIds` can both be empty without it meaning "everyone".
   */
  forEveryone: boolean;
  /** Days before the date to remind everyone (0 = on the day). */
  remindDaysBefore: number[];
  /**
   * The occasion's first note the viewer may see ('' when none): see `notesList` and `OccasionNote` for who
   * sees what. Always '' for a wall display and for a member the occasion is about, so notes can hold surprise
   * plans. Sending `notes` in OccasionInput / OccasionPatch sets the occasion's main note (grown-ups only by
   * default; it keeps whatever visibility it was given); '' removes it.
   */
  notes: string;
  /** Birthdays and Christmas are made by Homewick: they cannot be deleted, and a birthday's date is changed on the person. */
  builtIn: boolean;
  /** Switched off by the family (only Christmas can be). Hidden ones are left out unless `includeHidden=1`. */
  hidden: boolean;
  /** The next time it happens, today included. Null for a one-off that has passed. */
  nextDate: IsoDate | null;
  /** Whole days until `nextDate` (0 = today). Null when there is no next date. */
  daysUntil: number | null;
  /** Age they turn / years married on `nextDate`. Null when unknown or it makes no sense. */
  years: number | null;
  /** Ready-made words for `years`: "Turning 8", "12 years". */
  yearsLabel: string | null;
  /**
   * How the presents are coming along, counting only presents the viewer is allowed to see.
   * Null for wall displays, and on the viewer's own birthday.
   */
  gifts: OccasionGiftProgress | null;
  /**
   * Every note on the occasion that the viewer may see, oldest first (`notes` above is just the first one's
   * text, kept for older screens). Never any for a wall display or for someone the occasion is about.
   */
  notesList?: OccasionNote[];
}

/* ──────────────────────────────── Occasion notes ─────────────────────────────── */

/**
 * Who may read a note:
 *  - `everyone`       every family member (children too);
 *  - `adults`         grown-ups only (the default: notes often hold surprise plans);
 *  - `adults-except`  grown-ups except the people it is about (`aboutIds`): "Sam's present is in the loft".
 * Whatever the setting, a note is never shown to a wall display, nor to anyone the occasion itself is about
 * (a birthday's notes are kept from the birthday person), nor to anyone in `aboutIds`.
 */
export type OccasionNoteVisibility = 'everyone' | 'adults' | 'adults-except';

/**
 * GET    /api/occasions/:id/notes             → OccasionNote[] (only the ones the viewer may see)
 * POST   /api/occasions/:id/notes  (adult, OccasionNoteInput)          → OccasionNote
 * PATCH  /api/occasions/notes/:noteId (adult, Partial<OccasionNoteInput>) → OccasionNote
 * DELETE /api/occasions/notes/:noteId (adult) → { ok: true }
 * A note the viewer may not see behaves as if it did not exist (404).
 */
export interface OccasionNote {
  id: ID;
  occasionId: ID;
  text: string;
  visibility: OccasionNoteVisibility;
  /** Household members it is about (they never see it). Only used with `adults-except`; otherwise []. */
  aboutIds: ID[];
  createdBy: ID | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface OccasionNoteInput {
  text: string;
  /** Default `adults`. */
  visibility?: OccasionNoteVisibility;
  /** Needed for `adults-except`. */
  aboutIds?: ID[];
}

/* ──────────────────────────────── Occasions settings ─────────────────────────── */

/**
 * GET /api/occasions/settings → OccasionsSettings (any family member)
 * PUT /api/occasions/settings (adult, Partial<OccasionsSettings>) → OccasionsSettings
 */
export interface OccasionsSettings {
  /**
   * The most a child may put as the price of their own present idea, in whole pounds (default 500).
   * A planning limit only: it does not let anyone spend anything.
   */
  childPriceLimit: number;
}

/* ─────────────────────────── Presents of people who have left ─────────────────── */

/**
 * When someone leaves the household, the presents planned for them (and the notes about them) are kept
 * here rather than deleted, out of every list and total. Grown-ups who could see a present can see it here and
 * delete it for good; an admin can delete everything kept for that person in one go (a privacy request).
 * Never contains the old member id.
 *
 * GET    /api/occasions/archive                (adult) → FormerMemberArchive[]
 * DELETE /api/occasions/archive/gifts/:giftId  (adult) → { ok: true }            ("Delete for good")
 * DELETE /api/occasions/archive/:id            (admin) → { removed: number }     (everything for that person)
 */
export interface FormerMemberArchive {
  /** The archive's own id (not the member id). */
  id: ID;
  /** Their name when they left ("Former member" if it was not known). */
  name: string;
  removedAt: IsoDateTime;
  gifts: ArchivedGift[];
  /** Notes kept that were about them (their birthday's notes, and notes kept from them). */
  noteCount: number;
}

export interface ArchivedGift {
  id: ID;
  name: string;
  /** The occasion's title when it still exists ("Christmas"), else null. */
  occasion: string | null;
  year: number | null;
  /** Pounds. */
  price: number | null;
  status: GiftStatus;
  createdAt: IsoDateTime;
}

export interface OccasionGiftProgress {
  /** Ideas and presents for the coming date. */
  total: number;
  /** Still only an idea. */
  toBuy: number;
  /** Bought, wrapped or given. */
  bought: number;
  wrapped: number;
  given: number;
  /** True when the viewer may be getting presents for this occasion: the numbers never include those. */
  excludesYou: boolean;
  /** Adults only (null for children): the budget the viewer can see, and what has been spent against it. */
  budget: number | null;
  spent: number | null;
}

export interface OccasionInput {
  kind: 'anniversary' | 'custom';
  title: string;
  /** Required unless `dateRule` is one of the moving ones. */
  date?: IsoDate;
  yearKnown?: boolean;
  dateRule?: OccasionDateRule;
  /** Default 'yearly'. */
  repeat?: 'yearly' | 'once';
  icon?: string;
  memberIds?: ID[];
  personIds?: ID[];
  /** Default 21, 7, 1, 0 for anniversaries; 7, 1, 0 otherwise. */
  remindDaysBefore?: number[];
  notes?: string;
}

/**
 * For built-in occasions only `remindDaysBefore`, `notes` and (Christmas) `hidden` can change.
 */
export type OccasionPatch = Partial<Omit<OccasionInput, 'kind'>> & { hidden?: boolean };

/**
 * Someone outside the household the family buys for or remembers: a grandparent, a friend, a teacher.
 * A person with a birthday gets a birthday occasion automatically.
 *
 * GET /api/occasions/people → OccasionPerson[] · POST (adult, OccasionPersonInput) → OccasionPerson
 * PATCH /api/occasions/people/:id (adult) → OccasionPerson · DELETE /api/occasions/people/:id (adult; their presents go too) → { ok: true }
 */
export interface OccasionPerson {
  id: ID;
  name: string;
  /** "Grandma", "Friend", "Teacher"… free text. */
  relationship: string;
  birthday: IsoDate | null;
  /** False when only the day and month are known. */
  birthYearKnown: boolean;
  notes: string;
  createdAt: IsoDateTime;
}

export interface OccasionPersonInput {
  name: string;
  relationship?: string;
  birthday?: IsoDate | null;
  birthYearKnown?: boolean;
  notes?: string;
}

/* ───────────────────────────── Gift ideas & budgets ─────────────────────────── */

/** Who a present is for: a household member or an added person. */
export interface GiftRecipient {
  type: 'member' | 'person';
  id: ID;
}

export type GiftStatus = 'idea' | 'bought' | 'wrapped' | 'given';

/**
 * One present, from idea to given.
 *
 * GET    /api/occasions/gifts[?occasionId=|none][&recipientType=&recipientId=][&year=][&status=] → GiftIdea[] (only what the viewer may see)
 * POST   /api/occasions/gifts       (GiftIdeaInput)          → GiftIdea
 * PATCH  /api/occasions/gifts/:id   (Partial<GiftIdeaInput>) → GiftIdea
 * DELETE /api/occasions/gifts/:id                            → { ok: true }
 * Children can change and delete only the ideas they added themselves.
 */
export interface GiftIdea {
  id: ID;
  /** Null = an idea for any time, not tied to an occasion yet. */
  occasionId: ID | null;
  /** Which year's occasion it is for (2026 = Christmas 2026). Null when `occasionId` is null. */
  year: number | null;
  recipient: GiftRecipient;
  name: string;
  notes: string;
  /**
   * Pounds. Always null for a child, except on ideas they added themselves
   * (a child may price only their own ideas, up to the household's limit: `OccasionsSettings.childPriceLimit`).
   */
  price: number | null;
  shop: string;
  link: string;
  /** Who is buying it. */
  buyerId: ID | null;
  status: GiftStatus;
  /** Members who must not see it, as well as the recipient. */
  hiddenFrom: ID[];
  /** Hidden from every child in the household, including any who join later. */
  hideFromChildren: boolean;
  /** The wishlist item this came from, when someone said "I'm getting this". */
  wishlistItemId: ID | null;
  createdBy: ID | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  /** True for an idea left over from an earlier year that is being shown against the coming one. */
  carriedOver: boolean;
}

export interface GiftIdeaInput {
  recipient: GiftRecipient;
  name: string;
  occasionId?: ID | null;
  /** Default: the year of the occasion's next date. */
  year?: number | null;
  notes?: string;
  price?: number | null;
  shop?: string;
  link?: string;
  buyerId?: ID | null;
  status?: GiftStatus;
  hiddenFrom?: ID[];
  /** Default: true when an adult adds an idea for Christmas, otherwise false. */
  hideFromChildren?: boolean;
}

/** Adults only. Sums cover only presents the viewer may see. */
export interface GiftMoney {
  budget: number | null;
  /** Everything with a price: ideas and bought alike. */
  planned: number;
  /** Bought, wrapped or given. */
  spent: number;
  /** `budget - spent`; null without a budget. Negative when over. */
  remaining: number | null;
  /** How many presents have no price yet. */
  unpriced: number;
}

export interface GiftRecipientGroup {
  recipient: GiftRecipient;
  name: string;
  gifts: GiftIdea[];
  /** Null for children. */
  money: GiftMoney | null;
}

/**
 * Everything the viewer may see about the presents for one occasion in one year, grouped by who they are for.
 * The viewer is never one of the groups.
 *
 * GET /api/occasions/:id/gifts[?year=] → OccasionGiftsView
 * PUT /api/occasions/:id/budget (adult, GiftBudgetInput) → OccasionGiftsView
 */
export interface OccasionGiftsView {
  occasion: OccasionView;
  year: number;
  /** Earlier years with presents on record (that the viewer may see), newest first. */
  earlierYears: number[];
  groups: GiftRecipientGroup[];
  /** The whole occasion, for adults. Null for children. `budget` is the overall budget, or the visible people's budgets added up. */
  overall: GiftMoney | null;
  /** The overall budget itself when one has been set (adults only); null when `overall.budget` is people's budgets added up, or there is none. */
  overallBudget: number | null;
  /** True when the viewer may be getting presents here, so the page can say "not counting anything for you". */
  excludesYou: boolean;
}

/**
 * A budget is never visible to, or settable by, anyone it would buy presents for:
 *  - nobody sets (or sees) the budget for their own presents;
 *  - an occasion about exactly one member and nobody else (a birthday, Mother's Day for Mum) has no overall
 *    budget at all — set the budget for that person instead;
 *  - the overall budget of an occasion about particular members (an anniversary) is hidden from, and refused
 *    to, those members as if it did not exist (404);
 *  - budgets belong to one year's occasion: last year's stay with last year.
 */
export interface GiftBudgetInput {
  /** Null = the overall budget for the occasion (see above). Never the caller themselves. */
  recipient: GiftRecipient | null;
  /** Pounds; null removes the budget. */
  amount: number | null;
}

/* ───────────────────────────────── Wishlists ───────────────────────────────── */

/** How much they want it: 1 = would be nice, 2 = would love it, 3 = top of the list. */
export type WishlistWant = 1 | 2 | 3;

/**
 * GET    /api/occasions/wishlists                  → Wishlist[] (one per member, the viewer's own first)
 * GET    /api/occasions/wishlists/:memberId        → Wishlist
 * POST   /api/occasions/wishlists/items   (WishlistItemInput)          → WishlistItem
 * PATCH  /api/occasions/wishlists/items/:id (Partial<WishlistItemInput>) → WishlistItem
 * DELETE /api/occasions/wishlists/items/:id        → { ok: true }
 * POST   /api/occasions/wishlists/items/:id/claim  (WishlistClaimInput) → GiftIdea   ("I'm getting this")
 * DELETE /api/occasions/wishlists/items/:id/claim  → { ok: true }                    (the caller changes their mind)
 * People change their own list; adults can also keep a child's list for them.
 */
export interface WishlistItem {
  id: ID;
  memberId: ID;
  title: string;
  link: string;
  /** Pounds. */
  price: number | null;
  want: WishlistWant;
  notes: string;
  createdAt: IsoDateTime;
  /**
   * Who is getting it, as far as the viewer may know. ALWAYS empty for the list's owner
   * (and for anyone the present is hidden from).
   */
  claims: WishlistClaim[];
}

export interface WishlistClaim {
  giftId: ID;
  buyerId: ID | null;
  occasionId: ID | null;
  year: number | null;
  status: GiftStatus;
}

export interface Wishlist {
  memberId: ID;
  /** True when the viewer may add to and change this list. */
  canEdit: boolean;
  items: WishlistItem[];
}

export interface WishlistItemInput {
  title: string;
  /** Whose list; default the caller's own. */
  memberId?: ID;
  link?: string;
  price?: number | null;
  want?: WishlistWant;
  notes?: string;
}

export interface WishlistClaimInput {
  occasionId?: ID | null;
  hiddenFrom?: ID[];
  hideFromChildren?: boolean;
}

/* ──────────────────────────────── Date nights ──────────────────────────────── */

/**
 * The couple's (or anyone's) list of things to do together. Adults only.
 *
 * GET /api/occasions/date-ideas → DateIdea[] · POST (DateIdeaInput) → DateIdea
 * PATCH /api/occasions/date-ideas/:id → DateIdea · DELETE /api/occasions/date-ideas/:id → { ok: true }
 * POST /api/occasions/date-ideas/:id/done ({ date?: IsoDate }) → DateIdea   (default today)
 */
export interface DateIdea {
  id: ID;
  title: string;
  setting: 'home' | 'out';
  /** When it works: an evening, a daytime, or either. */
  suits: 'evening' | 'day' | 'either';
  /** Rough cost in pounds for everyone together; 0 = free; null = no idea. */
  roughCost: number | null;
  notes: string;
  lastDone: IsoDate | null;
  timesDone: number;
  createdBy: ID | null;
  createdAt: IsoDateTime;
  /** The family calendar entry it has been put on, while that entry still exists. */
  calendarEventId: ID | null;
  /** The day of that entry. Null when it is not on the calendar. */
  calendarDate: IsoDate | null;
}

/**
 * POST /api/occasions/date-ideas/:id/calendar (DateIdeaCalendarInput) → DateIdea
 *   Puts it on the family calendar as the caller (with a reminder the evening before). Doing it again moves it.
 * DELETE /api/occasions/date-ideas/:id/calendar → DateIdea   (takes it off the calendar again)
 */
export interface DateIdeaCalendarInput {
  date: IsoDate;
  start: IsoDateTime;
  end: IsoDateTime;
  /** Who is going (they are named on the calendar entry). */
  memberIds?: ID[];
}

export type DateIdeaInput = Partial<Pick<DateIdea, 'setting' | 'suits' | 'roughCost' | 'notes' | 'lastDone'>> & { title: string };

/** Something on nearby that could make the evening (from the Discover area, when it is set up). */
export interface DateNearbyEvent {
  id: string;
  title: string;
  category: NearbyEventCategory;
  venue: string;
  /** "HH:mm" local. */
  time: string;
  url: string;
  priceFrom: number | null;
}

export type DateSuggestion = { kind: 'idea'; idea: DateIdea } | { kind: 'event'; event: DateNearbyEvent };

/** A stretch of time when everyone picked has nothing in the calendar. */
export interface DateSlot {
  date: IsoDate;
  /** `evening` = 18:00–23:00; `day` = 10:00–17:00 on a Saturday or Sunday. */
  kind: 'evening' | 'day';
  /** A sensible start and end for the calendar entry. */
  start: IsoDateTime;
  end: IsoDateTime;
  /** All-day things in the calendar that day, to judge by eye ("School inset day"). */
  alsoThatDay: string[];
  suggestions: DateSuggestion[];
}

/**
 * GET /api/occasions/date-nights?memberIds=a,b[&days=28] → DateNightPlan (adults only; two or more members)
 */
export interface DateNightPlan {
  memberIds: ID[];
  from: IsoDate;
  to: IsoDate;
  /** False when the calendar could not be read: every evening then looks free, so say so. */
  calendarAvailable: boolean;
  slots: DateSlot[];
}

/* ──────────────────────────────── Bucket list ──────────────────────────────── */

export type BucketCategory = 'adventure' | 'days-out' | 'travel' | 'outdoors' | 'food' | 'make' | 'learn' | 'at-home' | 'other';
export type BucketSeason = 'spring' | 'summer' | 'autumn' | 'winter';

/**
 * Something the family wants to do together. Everyone can add and vote, children included.
 * Photos of the day are attachments with owner type "occasions.bucket".
 *
 * GET /api/occasions/bucket → BucketListItem[] (not done first, most hearts first; then done, newest first)
 * POST /api/occasions/bucket (BucketListInput) → BucketListItem
 * PATCH /api/occasions/bucket/:id → BucketListItem · DELETE /api/occasions/bucket/:id → { ok: true }
 *   (adults, or the child who suggested it)
 * POST /api/occasions/bucket/:id/vote ({ on: boolean }) → BucketListItem   (the caller's own heart)
 * POST /api/occasions/bucket/:id/done ({ date?: IsoDate, notes?: string }) → BucketListItem
 * DELETE /api/occasions/bucket/:id/done → BucketListItem   (not done after all; the note is kept)
 *   (both: adults, or the child who suggested it)
 */
export interface BucketListItem {
  id: ID;
  title: string;
  category: BucketCategory;
  suggestedBy: ID | null;
  /** Always '' for a wall display, like `doneNotes`. */
  notes: string;
  /** A day to aim for; shows in the agenda. */
  targetDate: IsoDate | null;
  /**
   * False while a date a child picked waits for a grown-up to agree it: until then its reminders go to the
   * adults only. A grown-up confirms by setting `targetDate` (the same day will do).
   */
  targetConfirmed: boolean;
  /** Or just a season ("summer 2027"). */
  targetSeason: BucketSeason | null;
  targetYear: number | null;
  /** Members who gave it a heart. */
  votes: ID[];
  votedByMe: boolean;
  doneOn: IsoDate | null;
  /** A line about how it went. */
  doneNotes: string;
  createdAt: IsoDateTime;
}

export type BucketListInput = Partial<Pick<BucketListItem, 'category' | 'notes' | 'targetDate' | 'targetSeason' | 'targetYear' | 'suggestedBy'>> & {
  title: string;
};

/* ─────────────────────────────────── Search ────────────────────────────────── */

/**
 * GET /api/occasions/search?q= → OccasionSearchResult[] — occasions, people, wishlist items, bucket-list items,
 * and the presents and date ideas the viewer is allowed to see. Never anything the privacy rule hides.
 */
export interface OccasionSearchResult {
  type: 'occasion' | 'person' | 'gift' | 'wishlist' | 'bucket' | 'date-idea';
  id: ID;
  title: string;
  detail: string;
  /** In-app path. */
  url: string;
}
