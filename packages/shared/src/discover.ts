/*
 * Discover: local events, sources and live ICS feeds (the `discover` module).
 *
 * Shared by two areas of work: events (sources framework, events, feeds, the Discover shell) and
 * offers (memberships, offers, offer feeds). Add new types at the end of your own section.
 */

import type { ID, IsoDate, IsoDateTime } from './index.js';

/* ─────────────────────────── Sources (framework) ───────────────────────── */

export type DiscoverSourceKind = 'events' | 'offers' | 'places';

/** How a source is read, for the admin page. */
export type DiscoverSourceMethod = 'api' | 'feed' | 'structured-data' | 'manual';

export interface DiscoverSourceRun {
  startedAt: IsoDateTime;
  finishedAt: IsoDateTime;
  ok: boolean;
  /** 'schedule' | 'manual' | 'start' */
  trigger: string;
  apiCalls: number;
  items: number;
  added: number;
  updated: number;
  cancelled: number;
  duplicatesRemoved: number;
  notModified: boolean;
  error: string | null;
}

export interface DiscoverSourceStatus {
  id: string;
  label: string;
  kind: DiscoverSourceKind;
  method: DiscoverSourceMethod;
  homepage: string;
  /** What the site's terms and robots.txt allow, in plain words. */
  terms: string;
  enabled: boolean;
  enabledByDefault: boolean;
  /** The source needs an API key that an admin enters here. */
  needsKey: boolean;
  keyLabel: string | null;
  keyHelp: string | null;
  /** A masked key ("••••••••abcd") or '' — the key itself never leaves the server. */
  keyMask: string;
  /** Lines an admin enters (community feed addresses…), when the source takes any. */
  configLabel: string | null;
  configHelp: string | null;
  configPlaceholder: string | null;
  config: string[];
  /** Configured and able to run (enabled, and the key is present when one is needed). */
  ready: boolean;
  /** Checked against the real service from a live fetch (not only with recorded fixtures). */
  verified: boolean;
  status: 'ok' | 'warning' | 'error' | 'off' | 'unknown';
  message: string | null;
  minIntervalMinutes: number;
  lastAttemptAt: IsoDateTime | null;
  lastSuccessAt: IsoDateTime | null;
  lastErrorAt: IsoDateTime | null;
  lastError: string | null;
  consecutiveFailures: number;
  backoffUntil: IsoDateTime | null;
  nextRunAt: IsoDateTime | null;
  apiCallsToday: number;
  apiCallsTotal: number;
  dailyCallLimit: number | null;
  /** Items in the last successful run. */
  itemsFound: number;
  /** Items currently stored from this source (upcoming, not removed). */
  itemsStored: number;
  /** Items from this source merged into an event another source had already found (all time). */
  duplicatesRemoved: number;
  runs: DiscoverSourceRun[];
  /** False when the source's data provider is not licensed to run on this server (core/providers). */
  licensed?: boolean;
  /** The provider registry entry this source belongs to (null for demo sources). */
  providerId?: string | null;
  /**
   * Never available on this kind of server (e.g. OpenStreetMap places on Homewick Cloud): nothing an admin can
   * switch on or set up, so the page shows the reason instead of a switch.
   */
  unavailableHere?: boolean;
}

export interface DiscoverSourcesOverview {
  sources: DiscoverSourceStatus[];
  /** Minutes between scheduled collections (each source may ask for longer). */
  syncIntervalMinutes: number;
  /** Upcoming events stored (not cancelled), all sources together after de-duplication. */
  upcomingEvents: number;
  duplicatesRemoved: number;
  apiCallsToday: number;
  /** AI calls made by routine collection: always 0 (everything is rules-based). */
  aiCalls: number;
  running: string[];
}

export interface DiscoverSourcePatch {
  enabled?: boolean;
  /** A new API key; '' removes it; a masked value keeps the saved key. */
  key?: string;
  /** Replaces the source's lines (see `configLabel`). */
  config?: string[];
}

/* ─────────────────────────────── Local events ──────────────────────────── */

export type LocalEventCategory =
  | 'food-drink'
  | 'markets-crafts'
  | 'music'
  | 'comedy-theatre'
  | 'car-shows'
  | 'fireworks-illuminations'
  | 'christmas-seasonal'
  | 'festivals-carnivals'
  | 'outdoor'
  | 'family'
  | 'sports-exhibitions'
  | 'community'
  | 'cinema'
  | 'workshops'
  | 'free'
  | 'date-night';

export type LocalEventStatus = 'scheduled' | 'cancelled' | 'postponed' | 'rescheduled';

export interface LocalEventSourceLink {
  sourceId: string;
  label: string;
  url: string;
}

/** A publisher whose open data a listing comes from: shown wherever the listing is. */
export interface PublisherCredit {
  name: string;
  /** The publisher's page about the data. */
  url: string;
  /** CC BY 4.0. */
  licenceUrl: string;
}

export interface LocalEvent {
  id: ID;
  /** Stable calendar identifier: "<hash>@homewick" ("@hearth" for ones made before 0.8.7). */
  uid: string;
  title: string;
  description: string;
  allDay: boolean;
  /** UTC instant of the start (for all-day events, local midnight of the first day). */
  start: IsoDateTime;
  end: IsoDateTime | null;
  /** Europe/London (household) local dates, inclusive. */
  startDate: IsoDate;
  endDate: IsoDate;
  /** Local "HH:mm", null for all-day events or when the time is not known. */
  startTime: string | null;
  endTime: string | null;
  venue: string;
  address: string;
  town: string;
  postcode: string;
  latitude: number | null;
  longitude: number | null;
  distanceKm: number | null;
  /** True when the distance was measured from the town centre, not the venue. */
  distanceApprox: boolean;
  categories: LocalEventCategory[];
  free: boolean;
  dateNight: boolean;
  priceMin: number | null;
  priceMax: number | null;
  currency: string;
  /** The source's own wording, when it gives one ("£12.50, concessions £10"). */
  priceText: string | null;
  /** Official event page. */
  url: string;
  bookingUrl: string | null;
  /** Only set when the source permits showing its image. */
  imageUrl: string | null;
  status: LocalEventStatus;
  statusNote: string | null;
  sources: LocalEventSourceLink[];
  /** Youngest age the source says the event is for (18 for "adults only"), when it says. */
  ageMin?: number | null;
  /**
   * Credits a provider's terms require next to its listings (provider ids, e.g. 'datathistle'), shown with the
   * event. Empty for the household's own sources.
   */
  credits?: string[];
  /** A dated class or session (What's On lists these on their own). */
  session?: boolean;
  /** Publishers to credit, with their links. */
  publisherCredits?: PublisherCredit[];
  /** Every start time that day ("HH:mm"), for a session that runs more than once. */
  times?: string[];
  firstSeenAt: IsoDateTime;
  updatedAt: IsoDateTime;
  sequence: number;
  /** For the person asking. */
  saved: boolean;
  hidden: boolean;
  /** Household calendar event made from this one, when someone added it. */
  calendarEventId: ID | null;
  /**
   * Grouped lists only (`group: true`): the same film, class or show listed at other venues or on other days, nearest
   * first (or soonest first, with `lead: 'earliest'`). This event is the lead listing.
   */
  alsoAt?: LocalEventShowing[];
  /** Grouped lists only: format or screening tags in this listing's title ("IMAX", "Subtitled"), when there are any. */
  format?: string | null;
}

/** Another listing of a grouped event (see `LocalEvent.alsoAt`). */
export interface LocalEventShowing {
  id: ID;
  /** This listing's own title, with its format tag ("North Star (Subtitled)"). */
  title: string;
  /** Format or screening tags found in the title ("IMAX", "Subtitled"), when there are any. */
  format: string | null;
  venue: string;
  town: string;
  startDate: IsoDate;
  endDate: IsoDate;
  startTime: string | null;
  endTime: string | null;
  allDay: boolean;
  distanceKm: number | null;
  distanceApprox: boolean;
  free: boolean;
  priceMin: number | null;
  priceMax: number | null;
  currency: string;
  /** This listing's own source credit and links. */
  sources: LocalEventSourceLink[];
  credits: string[];
  url: string;
  bookingUrl: string | null;
  status: LocalEventStatus;
  saved: boolean;
  calendarEventId: ID | null;
  publisherCredits?: PublisherCredit[];
  times?: string[];
}

export type LocalEventWhen = 'all' | 'this-weekend' | 'next-weekend' | 'this-month';

export interface LocalEventQuery {
  /** Classes and sessions: left out unless asked for (saved ones are always in the saved list). */
  sessions?: 'only' | 'hide';
  from?: IsoDate;
  to?: IsoDate;
  when?: LocalEventWhen;
  category?: LocalEventCategory;
  q?: string;
  free?: boolean;
  maxDistanceKm?: number;
  /** Total budget for the party (`people` people), in pounds. */
  budget?: number;
  people?: number;
  area?: string;
  saved?: boolean;
  includeHidden?: boolean;
  includeCancelled?: boolean;
  /** One card per title: other venues and days of the same thing go under `alsoAt` (and `total` counts cards). */
  group?: boolean;
  /** With `group`: which showing leads a card. 'earliest' for a by-date list (and the cards sort by that time), 'nearest' (the default) for a by-category list. */
  lead?: 'earliest' | 'nearest';
  limit?: number;
}

export interface LocalEventPage {
  events: LocalEvent[];
  total: number;
  /** The household-local range the list covers. */
  from: IsoDate;
  to: IsoDate;
  /** How many classes and sessions match the other filters. */
  sessions?: number;
}

export interface DiscoverHome {
  label: string;
  latitude: number | null;
  longitude: number | null;
  /** True when it is the household's own location from Settings. */
  fromHousehold: boolean;
}

/** Household Discover settings (adults change them). */
export interface DiscoverPrefs {
  home: DiscoverHome;
  radiusKm: number;
  /** Preferred towns and areas; empty = everywhere within the radius. */
  areas: string[];
  /** Categories shown in Discover and the household feed. */
  categories: LocalEventCategory[];
}

export interface DiscoverPrefsInput {
  /** null = use the household location from Settings. */
  home?: { label: string; latitude: number; longitude: number } | null;
  radiusKm?: number;
  areas?: string[];
  categories?: LocalEventCategory[];
}

/** One person's own feed choices (their personalised ICS feed and "For me" filter). */
export interface DiscoverMemberPrefs {
  categories: LocalEventCategory[];
  areas: string[];
  radiusKm: number | null;
  /** Leave out events whose lowest price is above this (pounds per person). */
  maxPrice: number | null;
  onlyFree: boolean;
  includeSaved: boolean;
}

export interface DiscoverFeedLink {
  key: string;
  label: string;
  /** Absolute when the server knows its address, else a path ("/ical/discover/…"). */
  url: string;
}

export interface DiscoverFeedsInfo {
  household: DiscoverFeedLink[];
  categories: DiscoverFeedLink[];
  /** The caller's own personalised feed, or null until they create it. */
  personal: DiscoverFeedLink | null;
  personalCreatedAt: IsoDateTime | null;
  /** Feeds other areas add (offers): same token, same rules. */
  extra: DiscoverFeedLink[];
  /** True while an admin has turned the household links off (household, categories and extra are then empty). */
  householdOff?: boolean;
}

/**
 * Settings → Private calendar links (admins only, on every plan): what Discover's secret feed links exist, without
 * making any. Switching a link off, or replacing one that is live, works on every plan; making a new one needs
 * Discover's local listings (Plus).
 */
export interface DiscoverFeedLinksView {
  canCreate: boolean;
  household: { on: boolean; createdAt: IsoDateTime | null; links: DiscoverFeedLink[] };
  /** Each person's live personal link. The address is only included for the admin's own. */
  personal: { memberId: string; name: string; createdAt: IsoDateTime; mine: boolean; url: string | null }[];
}

export interface DiscoverAreaInfo {
  name: string;
  latitude: number;
  longitude: number;
  /** The group the town is listed under in the preferred-areas picker. */
  group: string;
  /** How to name the group in the settings, when the server knows better than the page (the demo's areas). */
  groupLabel?: string;
}

export interface AddLocalEventToCalendarInput {
  categoryId?: ID | null;
  memberIds?: ID[];
  /** Copy the event as all-day even when it has a time. */
  allDay?: boolean;
}

export interface CalendarLayerEvent {
  id: ID;
  title: string;
  start: IsoDateTime;
  end: IsoDateTime | null;
  startDate: IsoDate;
  endDate: IsoDate;
  allDay: boolean;
  status: LocalEventStatus;
  town: string;
  url: string;
}

/* ─────────────────────────── Offers & memberships ──────────────────────── */

/** What sort of membership it is (free text is fine for anything else: use 'other'). */
export type MembershipType = 'discount-card' | 'attraction-pass' | 'loyalty' | 'subscription' | 'other';

/** A ready-made membership the family can pick (a discount card…); adding one needs no code. */
export interface MembershipPreset {
  key: string;
  name: string;
  type: MembershipType;
  provider: string;
  website: string;
  /** What it is for, in a line. */
  about: string;
}

export interface Membership {
  id: ID;
  name: string;
  type: MembershipType;
  provider: string;
  /** The preset it came from ('blue-light-card'), or null for one the family typed in. */
  presetKey: string | null;
  /** Who holds it. */
  holderIds: ID[];
  expiresOn: IsoDate | null;
  notes: string;
  /** Not expired. */
  active: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface MembershipInput {
  name: string;
  type?: MembershipType;
  provider?: string;
  presetKey?: string | null;
  holderIds?: ID[];
  expiresOn?: IsoDate | null;
  notes?: string;
}

export interface MembershipsInfo {
  memberships: Membership[];
  presets: MembershipPreset[];
}

export type OfferKind =
  | 'free-tickets'
  | 'discounted-tickets'
  | 'member-event'
  | 'ballot'
  | 'ticket-release'
  | 'theme-park'
  | 'restaurant'
  | 'spa'
  | 'hotel'
  | 'two-for-one'
  | 'last-minute'
  | 'seasonal'
  | 'cinema-theatre'
  | 'day-out';

/** 'verified': read from the provider's own listing (or confirmed by a person). 'needs-checking': not yet. */
export type OfferVerification = 'verified' | 'needs-checking';

/**
 * Is it a genuine saving? 'confirmed' (verified) only against a standard price Homewick read live from the
 * attraction's own page in the last 14 days; 'not-verified' = a saving against a price the household entered or
 * imported (or a live price that is now old); 'not-checked' = "Needs confirmation – standard price not checked";
 * 'no-saving' = the standard price checked is no higher than the offer.
 */
export type OfferSavingStatus = 'confirmed' | 'not-verified' | 'not-checked' | 'no-saving';

export interface OfferSavingCheck {
  status: OfferSavingStatus;
  /** The checked standard price (per person or per the offer's unit), when there is one. */
  standardPrice: number | null;
  /** Where that price came from, and when. */
  standardPriceSource: string | null;
  standardPriceUrl: string | null;
  checkedAt: IsoDateTime | null;
  /** Plain words for the card ("Saves £4 a person (18%) against … read live from the attraction's own website; last checked 7 Dec"). */
  note: string;
}

export type OfferOrigin = 'source' | 'email' | 'link' | 'manual';

export interface Offer {
  id: ID;
  /** Stable calendar identifier: "<hash>@homewick" ("@hearth" for ones made before 0.8.7). */
  uid: string;
  title: string;
  description: string;
  /** Who is offering it (Wowcher, a discount club, the attraction). */
  provider: string;
  kinds: OfferKind[];
  origin: OfferOrigin;
  sourceId: string;
  sourceLabel: string;
  /** Redemption or booking link. */
  url: string;
  imageUrl: string | null;
  venue: string;
  town: string;
  latitude: number | null;
  longitude: number | null;
  distanceKm: number | null;
  /** True when the distance was measured from the town centre (or the provider's region), not the venue. */
  distanceApprox: boolean;
  /** The provider's own "was"/standard price (as the provider states it). */
  standardPrice: number | null;
  discountedPrice: number | null;
  currency: string;
  /** Saving as a whole percentage, from the two prices above (or as the provider states it). */
  percentSaved: number | null;
  /** 'person' | 'group': what one price buys. */
  pricePer: 'person' | 'group' | null;
  /** People one price covers when it is per group ("for 2"). */
  groupSize: number | null;
  /** Cost for two people, when the prices allow it. */
  totalForTwo: number | null;
  priceText: string | null;
  free: boolean;
  /** Last day the offer can be bought or claimed. */
  expiresOn: IsoDate | null;
  /** Dates it can be used or booked for. */
  bookFrom: IsoDate | null;
  bookUntil: IsoDate | null;
  /** For member events and ballots for a dated event. */
  eventStart: IsoDate | null;
  eventEnd: IsoDate | null;
  /** Ballot closing day. */
  ballotClosesOn: IsoDate | null;
  /** When tickets go on sale (UTC instant), for ticket releases. */
  releaseAt: IsoDateTime | null;
  /** Membership the offer needs ('blue-light-card'), or null for anyone. */
  membershipKey: string | null;
  membershipName: string | null;
  /** The household holds that membership and it has not expired (true when none is needed). */
  eligible: boolean;
  restrictions: string;
  verification: OfferVerification;
  /** When the offer was last read from its source, or confirmed by a person. */
  lastVerifiedAt: IsoDateTime | null;
  verifiedByName: string | null;
  saving: OfferSavingCheck;
  /** True when a member-only code is stored (adults see the code itself; nobody else learns more). */
  hasCode: boolean;
  /** Only for grown-ups signed in to the app; null for everyone else, and never in feeds or search. */
  code: string | null;
  /** Further than the usual radius but within the travelling distance, with a big saving. */
  exceptional: boolean;
  status: 'active' | 'expired' | 'withdrawn';
  saved: boolean;
  hidden: boolean;
  firstSeenAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export type OfferSection = 'all' | 'exclusive' | 'free-tickets';

export interface OfferQuery {
  section?: OfferSection;
  kind?: OfferKind;
  q?: string;
  /** Minimum percentage saved. */
  minPercent?: number;
  /** Only offers the household can use with its memberships (or that need none). */
  eligibleOnly?: boolean;
  maxDistanceKm?: number;
  /** Total budget for `people` people (default 2), pounds. */
  budget?: number;
  people?: number;
  /** Offers usable on or before this day / from this day. */
  from?: IsoDate;
  to?: IsoDate;
  verifiedOnly?: boolean;
  saved?: boolean;
  includeHidden?: boolean;
  includeExpired?: boolean;
  limit?: number;
}

export interface OfferPage {
  offers: Offer[];
  total: number;
}

/** What an import found, for a person to check before anything is saved. */
export interface OfferDraft {
  title: string;
  description: string;
  provider: string;
  url: string;
  kinds: OfferKind[];
  standardPrice: number | null;
  discountedPrice: number | null;
  percentSaved: number | null;
  pricePer: 'person' | 'group' | null;
  groupSize: number | null;
  priceText: string | null;
  free: boolean;
  expiresOn: IsoDate | null;
  bookFrom: IsoDate | null;
  bookUntil: IsoDate | null;
  eventStart: IsoDate | null;
  eventEnd: IsoDate | null;
  ballotClosesOn: IsoDate | null;
  releaseAt: IsoDateTime | null;
  membershipKey: string | null;
  restrictions: string;
  /** A code found in the email; kept for grown-ups only. */
  code: string | null;
  town: string;
  venue: string;
  /** What was read and from where ("Read from the page's schema.org data", "Not fetched: …"). */
  notes: string[];
  origin: 'email' | 'link' | 'manual';
}

export interface OfferEmailImportInput {
  /** The email as text, or a raw .eml file's contents. */
  text: string;
}

export interface OfferLinkImportInput {
  url: string;
}

export interface OfferLinkImportResult {
  draft: OfferDraft;
  /** Whether Homewick read the page (only for sites whose terms allow it). */
  fetched: boolean;
  reason: string;
}

export interface OfferInput {
  title: string;
  description?: string;
  provider?: string;
  url?: string;
  kinds?: OfferKind[];
  standardPrice?: number | null;
  discountedPrice?: number | null;
  /** The provider's own "25% off"; a figure worked out from the two prices comes first. */
  percentSaved?: number | null;
  pricePer?: 'person' | 'group' | null;
  groupSize?: number | null;
  priceText?: string | null;
  free?: boolean;
  expiresOn?: IsoDate | null;
  bookFrom?: IsoDate | null;
  bookUntil?: IsoDate | null;
  eventStart?: IsoDate | null;
  eventEnd?: IsoDate | null;
  ballotClosesOn?: IsoDate | null;
  releaseAt?: IsoDateTime | null;
  membershipKey?: string | null;
  restrictions?: string;
  code?: string | null;
  town?: string;
  venue?: string;
  origin?: 'email' | 'link' | 'manual';
  /** The person has checked the details against the offer itself: saved as verified. */
  confirmed?: boolean;
}

/** A public standard price, for the genuine-saving check. */
export interface OfferPriceCheck {
  id: ID;
  /** What it is the price of ("Sandcastle Waterpark, adult day ticket online"). */
  label: string;
  /** Words that find the offers it applies to ("sandcastle"). */
  keywords: string[];
  price: number;
  url: string;
  /** 'household' (typed in) | 'link' | 'email' | 'live:<attraction>' (read from the attraction's own page). */
  origin: string;
  checkedAt: IsoDateTime;
  checkedByName: string | null;
}

export interface OfferPriceCheckInput {
  label: string;
  keywords: string[];
  price: number;
  url?: string;
  origin?: 'household' | 'link' | 'email';
}

/** Household offer settings (adults change them). */
export interface OfferPrefs {
  /** How far the family will travel for an exceptional deal (km). */
  travelKm: number;
  /** "Exceptional" means at least this percentage saved. */
  exceptionalPercent: number;
  /** Optional calendar layers in the household calendar, all off by default. */
  layers: { memberEvents: boolean; expiries: boolean; ballots: boolean; releases: boolean };
}

export type OfferPrefsInput = Partial<Omit<OfferPrefs, 'layers'>> & { layers?: Partial<OfferPrefs['layers']> };

/** Offer dates for the calendar layers and feeds (never codes). */
export interface OfferCalendarItem {
  id: ID;
  offerId: ID;
  layer: 'member-events' | 'expiries' | 'ballots' | 'releases';
  title: string;
  startDate: IsoDate;
  endDate: IsoDate;
  /** UTC instant when the item has a time (ticket releases). */
  at: IsoDateTime | null;
  url: string;
}
