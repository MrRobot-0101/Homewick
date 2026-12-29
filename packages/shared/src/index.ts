import type { EmberPendingAction, EmberStatus } from './ember.js';
/**
 * Homewick shared API contract.
 *
 * This file is the single source of truth for every JSON shape that crosses
 * the wire between server and clients. Server modules must return exactly
 * these shapes; web features must consume exactly these shapes.
 *
 * Conventions
 * - IDs are opaque strings.
 * - `IsoDateTime` is a UTC instant: "2026-12-06T18:30:00.000Z".
 * - `IsoDate` is a calendar day in the household timezone: "2026-12-06".
 * - Timed events use IsoDateTime for start/end; all-day events use IsoDate
 *   for start/end, with `end` INCLUSIVE (a one-day event has start === end).
 * - Errors: non-2xx responses carry `ApiError`.
 */

import type { AppearanceChoice, HouseholdAppearance, PaletteId } from './palettes.js';
import type { DisplaySeasonal, SeasonalAppearance } from './seasons.js';
import type { DayLayouts, DisplayLayoutPlan, DisplayPlace, DisplayScheduleEntry, PanelSizes, WidgetSize } from './widgets.js';

export type ID = string;
export type IsoDateTime = string;
export type IsoDate = string;

export interface ApiError {
  error: string; // machine code, e.g. "not_found", "validation", "forbidden"
  message: string; // human readable
}

/* ───────────────────────────── Auth & members ───────────────────────────── */

export type Role = 'admin' | 'adult' | 'child';
/** Session role: a member role, or a paired wall display. */
export type SessionRole = Role | 'display';

export interface Member {
  id: ID;
  name: string;
  /** Hex colour used for this person everywhere, e.g. "#E0654A". */
  color: string;
  /** A single emoji used as the avatar. */
  avatar: string;
  role: Role;
  birthday: IsoDate | null;
  hasPin: boolean;
  createdAt: IsoDateTime;
  /** A child who was a grown-up here before: an admin sends a PIN reset link, as for a grown-up. */
  wasGrownUp?: boolean;
}

export interface MemberInput {
  name: string;
  color?: string;
  avatar?: string;
  role?: Role;
  birthday?: IsoDate | null;
  /** PIN: 6–12 digits for grown-ups, 4–12 for children. Omit to leave unchanged; null removes it (children only). */
  pin?: string | null;
  /** PATCH of your own PIN when you already have one: the PIN you have now. */
  currentPin?: string;
}

/** GET /api/auth/status (public) */
export interface AuthStatus {
  /** False until the first-run setup has created the household. */
  setupComplete: boolean;
  /** Blank on a device the household has not approved: nothing about the household is sent to it. */
  householdName: string;
  /**
   * This browser's standing with the household. Until it is `approved`, `members` is empty, `session` is
   * null and no household information is sent (see "Trusted devices" in docs/SECURITY.md).
   */
  device: DeviceTrust;
  session: Session | null;
  /** Members shown on the "who are you?" login screen. Empty before setup. */
  members: (Pick<Member, 'id' | 'name' | 'color' | 'avatar' | 'hasPin'> & {
    /**
     * False when this person cannot be chosen here: a grown-up (or, when the household asks for it,
     * a child) who has not set a PIN yet. They sign in with a link from an admin instead.
     */
    canSignIn?: boolean;
  })[];
  /** The household's default palette and light/dark choice, so sign-in screens already look right. */
  appearance?: HouseholdAppearance;
  /** Before setup only: first-run setup asks for a setup code (HOMEWICK_SETUP_TOKEN). Never says what it is. */
  setupCodeRequired?: boolean;
  /** Before setup only: a Homewick Cloud household, whose setup code is in the welcome email. */
  cloud?: boolean;
  /**
   * True only on a demo server (HOMEWICK_DEMO=1): the synthetic showcase household, with every
   * integration simulated. Absent on a real install.
   */
  demo?: boolean;
  /** Demo server only: who is who in the sample household, their PINs, and when the data next resets. */
  demoGuide?: DemoGuide;
}

/** The sign-in page's note on a demo server (HOMEWICK_DEMO=1). Never sent by a real install. */
export interface DemoGuide {
  people: { memberId: ID; name: string; role: Role; /** null = no PIN, a tap signs in */ pin: string | null; about: string }[];
  /** Hours between resets; null when the data is never reset. */
  resetEveryHours: number | null;
  nextResetAt: IsoDateTime | null;
  /** The time zone the reset times are counted in. */
  timezone: string;
}

export interface Session {
  role: SessionRole;
  /** Null for display sessions. */
  member: Member | null;
  /**
   * True for a grown-up signed in from before PINs were required: they must set one before anything
   * else (the server refuses other changes with `403 pin_required`).
   */
  mustSetPin?: boolean;
  /**
   * A grown-up whose PIN may not meet the current rules (at least 6 digits, not easy to guess):
   * `confirm` = enter it once so Homewick can check it (it was saved before the rules changed);
   * `change` = it is too short or too easy and must be replaced. Until then the server refuses changes
   * and grown-up areas with `403 pin_update_required`.
   */
  pinUpdate?: 'confirm' | 'change';
  /** For a wall display: which display link this is. */
  display?: { id: ID; name: string } | null;
}

/** POST /api/auth/setup (public, only before setup) */
export interface SetupInput {
  householdName: string;
  member: MemberInput; // becomes the admin
  locationName?: string;
  latitude?: number;
  longitude?: number;
  postcode?: string;
  timezone?: string;
}

/** POST /api/auth/login (public) */
export interface LoginInput {
  memberId: ID;
  pin?: string;
}

/** POST /api/auth/invites (admin) → Invite */
export interface Invite {
  code: string;
  /** Absolute URL to open on the new phone: `${origin}/join?code=…`. */
  url: string;
  /** If set, the invite logs in as this existing member; else creates one. */
  memberId: ID | null;
  /** "Someone new": the role the admin chose for them (the person joining cannot change it). Null for a link to an existing member. */
  role?: 'adult' | 'child' | null;
  expiresAt: IsoDateTime;
}

/** POST /api/auth/join (public) */
export interface JoinInput {
  code: string;
  /** Required when the invite is not bound to an existing member. */
  member?: MemberInput;
  /** Optional PIN to set for an existing member. */
  pin?: string;
}

/** POST /api/auth/join → the session (on a trusted device) or the device's request, waiting for a parent. */
export interface JoinResult {
  session: Session | null;
  device: DeviceTrust;
}

/* ───────────────────────────── PINs and trusted devices ───────────────────────────── */

/** PIN lengths the server accepts. Grown-ups' PINs must also not be easy to guess. */
export const PIN_RULES = { grownUpMin: 6, childMin: 4, max: 12 } as const;

/** POST /api/auth/pin-upgrade: confirm (and, if needed, replace) a PIN saved under the old rules. */
export interface PinUpgradeInput {
  currentPin: string;
  /** Needed when the current PIN does not meet the rules (the server answers `409 new_pin_needed`). */
  newPin?: string;
}

export type DeviceStatus = 'pending' | 'approved' | 'rejected' | 'revoked' | 'expired';
/** How a device asked to join (or, for older devices, how it came to be trusted). */
export type DeviceRequestVia = 'code' | 'sign-in' | 'invite' | 'display-link' | 'setup' | 'recovery' | 'migrated' | 'demo' | 'start';

/** This browser's standing with the household (in `AuthStatus`). */
export interface DeviceTrust {
  /** `none`: it has not asked. `pending`: waiting for a parent. `approved`: trusted. */
  status: 'none' | DeviceStatus;
  kind?: 'member' | 'display';
  via?: DeviceRequestVia;
  /** While pending: when the request lapses. */
  expiresAt?: IsoDateTime | null;
}

/** `GET /api/stream/device`: how this device's own request stands. Sent at once, repeated while it waits, and sent last when it is answered or runs out. */
export interface DeviceWaitMessage {
  status: DeviceTrust['status'];
}

/**
 * POST /api/auth/device/request (no session): ask the household to trust this browser.
 * `code` shows a short pairing code that a parent types in on their own device;
 * `sign-in` proves who is asking with their name and PIN, and the household's admins are asked to approve.
 */
export type DeviceRequestInput =
  | { via: 'code'; kind?: 'member' | 'display' }
  | { via: 'sign-in'; name: string; pin: string };
export interface DeviceRequestResult {
  device: DeviceTrust;
  /** `code` requests only: show this to a parent. Shown once; it lapses with the request. */
  pairCode?: string;
}

/**
 * POST /api/security/devices/pair on Homewick Cloud, when the code came from start.homewick.app: the display is
 * approved and waits for its ticket. The parent's browser hands `ticket` to `origin`/api/claim with the code; the
 * household never contacts the start site itself.
 */
export interface StartPairing {
  start: { deviceId: ID; ticket: string; householdName: string; origin: string };
}

/** A device in Settings → Trusted devices (admins). Never carries tokens or full addresses. */
export interface TrustedDevice {
  id: ID;
  kind: 'member' | 'display';
  /** The name a parent gave it, else what it is ("Chrome on Android"). */
  name: string;
  /** "Chrome on Android", "Safari on iPhone". */
  device: string;
  type: 'phone' | 'tablet' | 'computer' | 'app' | 'display';
  status: DeviceStatus;
  via: DeviceRequestVia;
  /** Who asked (a pairing code has nobody until a parent says who it is for). */
  requestedBy: Pick<Member, 'id' | 'name'> | null;
  requestedAt: IsoDateTime;
  /** Pending requests: when they lapse. */
  expiresAt: IsoDateTime | null;
  /** Approximate location: only whether the request came from the home network or the internet. */
  network: 'home' | 'internet' | null;
  approvedAt: IsoDateTime | null;
  /** The parent who approved, rejected or revoked it. */
  decidedBy: Pick<Member, 'id' | 'name'> | null;
  /** A wall display set up by someone since removed from the family: their name. */
  setUpByName?: string;
  decidedAt: IsoDateTime | null;
  lastActiveAt: IsoDateTime | null;
  /** For a wall display: its display settings. */
  displayLinkId: ID | null;
  /** Who is signed in on it now. */
  signedIn: Pick<Member, 'id' | 'name'>[];
  /** The device asking. */
  current: boolean;
  /**
   * A request made by joining with a "someone new" invite: the role the admin chose for that person.
   * Turning the request down also removes them from the family.
   */
  joining?: { role: Role };
}

/** GET /api/security/devices (admins). */
export interface TrustedDevicesView {
  /** Approved devices, newest activity first, then revoked and rejected ones from the last 30 days. */
  devices: TrustedDevice[];
  /** Requests waiting for a parent. */
  requests: TrustedDevice[];
}

/** POST /api/security/devices/pair (admins): approve the device showing this code. */
export interface PairDeviceInput {
  code: string;
  /** The parent's own PIN, entered now. */
  parentPin: string;
  kind: 'member' | 'display';
  name?: string;
  /** For a wall display: which display settings it uses; omit to make new ones called `name`. */
  displayLinkId?: ID | null;
}

/** POST /api/auth/display-links (admin) → DisplayLink */
export interface DisplayLink {
  id: ID;
  name: string;
  /** No longer used: wall displays pair with a code (Settings → Trusted devices). Always blank. */
  url: string;
  createdAt: IsoDateTime;
  /** This display's own choices; null fields follow the household defaults. */
  config?: DisplayDeviceConfig;
  /** When a display paired with this link last asked for anything; null if never opened. */
  lastSeenAt?: IsoDateTime | null;
  /** How many screens are signed in with this link. */
  sessions?: number;
  /** The areas it may read at the moment (from `config`, its panels and the household's areas), for showing to admins. */
  areas?: ModuleKey[];
}

/** One wall display's own configuration (PATCH /api/auth/display-links/:id, admin). */
export interface DisplayDeviceConfig {
  /**
   * Panels for this display, top to bottom. Null = the household's list (Settings → Wall display).
   * Kept from before saved layouts: used only while `layoutId` is null.
   */
  panels: DisplayPanel[] | null;
  /**
   * A saved layout this display always shows (`DisplayLayout.id`). Null or missing = follow the household
   * default, including its time-of-day changes (or `panels` above, when this display has its own list).
   */
  layoutId?: ID | null;
  /** Lists pinned on this display. Null = the household's choice. */
  pinnedListIds: ID[] | null;
  /** Areas this display may use. Null = worked out from `place`, or every area the household has switched on. */
  areas: ModuleKey[] | null;
  /**
   * Where the screen is, used while `areas` is null: what it may read follows from this and the panels it shows
   * (`areasForPlace`). Null or missing = never asked (paired before this question): every area.
   */
  place?: DisplayPlace | null;
  /** Anyone may tick off chores and list items here without picking who they are. */
  allowTicks: boolean;
  /** Sensitive actions (medicines, money, restricted smart-home controls) after someone enters their PIN. */
  allowStepUp: boolean;
  /** This display's palette. Null = the household's wall-display palette. Never a member's personal choice. */
  palette: PaletteId | null;
  /** Light, dark, or "auto" (dark at night). Null = the household's wall-display setting. */
  theme: DisplaySettings['theme'] | null;
  /** This display's own seasonal appearance. Null or missing = the household's. */
  seasonal?: DisplaySeasonal | null;
}

/** GET /api/auth/display (display sessions): which display this is and what it may do. */
export interface DisplayInfo {
  id: ID;
  name: string;
  /** The effective configuration (household defaults filled in). Panels: the layout showing right now. */
  panels: DisplayPanel[];
  /** Sizes of those panels (medium where not listed). */
  panelSizes?: PanelSizes;
  /** Everything this display can show over the day: its base layout and time-of-day changes. */
  layout?: DisplayLayoutPlan;
  pinnedListIds: ID[];
  areas: ModuleKey[];
  allowTicks: boolean;
  allowStepUp: boolean;
  /** The palette and theme this display uses (its own, else the household's wall-display defaults). */
  palette: PaletteId;
  theme: DisplaySettings['theme'];
}

/** POST /api/auth/step-up: a member identifies themselves for one sensitive action (see ARCHITECTURE.md). */
export interface StepUpInput {
  memberId: ID;
  pin: string;
}
export interface StepUpGrant {
  /** Send as the `X-Homewick-Step-Up` header on the one request it is for. Single use. */
  token: string;
  expiresAt: IsoDateTime;
  member: Pick<Member, 'id' | 'name' | 'role'>;
}

/** A signed-in phone, browser or wall display (GET /api/auth/devices). */
export interface DeviceSession {
  id: ID;
  kind: 'phone' | 'browser' | 'display' | 'app';
  /** Who it belongs to; null for a wall display. */
  memberId: ID | null;
  /** For a wall display, its display link. */
  displayLinkId: ID | null;
  displayName: string | null;
  /** "Chrome on Android", "Safari on iPhone", "Homewick app on Android". */
  device: string;
  signedInAt: IsoDateTime;
  lastSeenAt: IsoDateTime;
  /** When it will be signed out if not used (null for wall displays: they follow their link). */
  expiresAt: IsoDateTime | null;
  /** This is the device asking. */
  current: boolean;
  /** Only the person signed in here has ever used this device (set by GET /api/auth/devices). */
  onlyTheirs?: boolean;
}

/** POST /api/members/:id/reset-pin (admin): a one-time link that lets someone choose a new PIN. */
export interface PinResetLink {
  url: string;
  code: string;
  expiresAt: IsoDateTime;
}

/* ──────────────────────────────── Settings ──────────────────────────────── */

export interface SchoolHoliday {
  name: string; // "Christmas holidays"
  start: IsoDate;
  end: IsoDate; // inclusive
}

export type DisplayPanel =
  | 'clock'
  | 'weather'
  | 'today'
  | 'upcoming'
  | 'bins'
  | 'chores'
  | 'lists'
  | 'photos'
  | 'suggestions'
  | 'nearby'
  /** Tonight's meal (meals). */
  | 'dinner'
  /** The smart home at a glance: who is in, heating, anything left open (smarthome). */
  | 'home'
  /** Today's feeding and walks, to tick off (pets). */
  | 'pets';

export interface DisplaySettings {
  /** "auto" = light in the daytime, dark during night hours (not the device's own setting). */
  theme: 'auto' | 'light' | 'dark';
  /**
   * The wall displays' palette. Null = the household's palette (`appearance.palette`).
   * For a wall display's own session this is its effective palette, never null.
   */
  palette?: PaletteId | null;
  /** "HH:mm" local. Between nightStart and nightEnd the display dims. */
  nightStart: string;
  nightEnd: string;
  slideshowSeconds: number;
  /** Photos drift slowly while they are up. Off unless switched on: it keeps the screen redrawing all day. */
  photoMovement?: boolean;
  /** A paired display during the night hours: "board" = the dimmed board, "clock" = a dim clock on black (a touch shows the board). Missing: "board". */
  nightView?: 'board' | 'clock';
  /** Artwork behind the panels at certain times of year. For a wall display's own session: what it uses. Missing: off. */
  seasonal?: SeasonalAppearance;
  /** Panels shown, in order top to bottom: the household default layout. */
  panels: DisplayPanel[];
  /** Sizes for the household default layout's panels (medium where not listed). Missing in older settings: all medium. */
  panelSizes?: PanelSizes;
  /** Switch the household default to a saved layout at certain times of day. Missing or empty: never. */
  schedule?: DisplayScheduleEntry[];
  /** Show a saved layout instead of the household default on school days, weekends or holidays. Missing or empty: never. */
  dayLayouts?: DayLayouts;
  /**
   * Read-only, filled in by the server: what this viewer's display shows over the day (for a wall display, its
   * own layout or the household's; for a member, the household default with its schedule). Ignored when sent.
   */
  layout?: DisplayLayoutPlan;
  /** Read-only, for a wall display's own session: true when nobody may tick things off there without a PIN. Ignored when sent. */
  lookOnly?: boolean;
  /** List IDs pinned to the display (e.g. the shopping list). */
  pinnedListIds: ID[];
  /** "HH:mm" local. From this time the dinner panel looks ahead to tomorrow's meal. Default "20:00". */
  dinnerRollover?: string;
}

/** Sign-in rules an admin chooses (Settings → Family). Grown-ups always need a PIN. */
export interface SecuritySettings {
  /** Children must have a PIN too. */
  childPinsRequired: boolean;
}

export interface IntegrationSettings {
  /** Ticketmaster Discovery API key (free) for nearby events. */
  ticketmasterApiKey: string;
  /** Anthropic API key enabling AI-written suggestions. Optional. */
  anthropicApiKey: string;
  /** RSS/Atom feed URLs scanned for deals. */
  dealFeeds: string[];
  /** Google OAuth "Web application" client ID, enabling two-way Google Calendar sync. Optional. */
  googleClientId: string;
  /** The matching client secret. */
  googleClientSecret: string;
  /** DVLA Vehicle Enquiry Service API key (free) for looking up a vehicle's tax and MOT dates. Optional. */
  dvlaApiKey: string;
  /** Address of the family's Home Assistant, e.g. "http://homeassistant.local:8123". Optional. */
  homeAssistantUrl: string;
  /** A Home Assistant long-lived access token. */
  homeAssistantToken: string;
}

export interface HouseholdSettings {
  householdName: string;
  locationName: string;
  latitude: number | null;
  longitude: number | null;
  postcode: string;
  /** IANA timezone, e.g. "Europe/London". */
  timezone: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  bankHolidayRegion: 'england-and-wales' | 'scotland' | 'northern-ireland';
  weekStartsOn: 0 | 1;
  units: 'metric' | 'imperial';
  timeFormat: '12h' | '24h';
  /** How far to look for nearby events and days out. */
  searchRadiusKm: number;
  /** Free-text interests steering suggestions: "musicals", "walking", "castles". */
  interests: string[];
  schoolHolidays: SchoolHoliday[];
  /**
   * Hide the pictures on event and deal cards, which load straight from outside websites. Off unless an admin
   * chooses otherwise. Always present in responses, and always true for a wall display, which never shows them.
   */
  hideOutsidePictures?: boolean;
  display: DisplaySettings;
  /**
   * Never sent: keys and addresses are blank for everyone. See `GET /api/integrations`.
   */
  integrations: IntegrationSettings;
  /** Areas of Homewick this household has switched off (Settings → Areas of Homewick). Admins change it; everyone can read it. */
  disabledModules: ModuleKey[];
  /** Sign-in rules. Always present in server responses. */
  security?: SecuritySettings;
  /**
   * The household's default palette and light/dark choice (admins change it). Everyone who has not
   * chosen their own look gets it; wall displays have their own (`display`). Always present in responses.
   */
  appearance?: HouseholdAppearance;
  /**
   * `providedByCloud`: a Homewick Cloud household. `calendarLinks` and `homeAssistant`: new ones can be connected from
   * here (always, on a server of your own). The rest is told to admins only; what is connected and how it is doing is
   * `GET /api/integrations`.
   */
  integrationStatus: { ticketmaster: boolean; ai: boolean; dealFeeds: number; providedByCloud: boolean; calendarLinks?: boolean; homeAssistant?: boolean; recipeImport?: boolean; energyPrices?: boolean };
}

/**
 * The areas of Homewick a household can switch off. Today, Calendar, Ember and Settings are always on.
 * A switched-off area answers 404 on its routes, reports nothing to the agenda or costs,
 * sends no notifications and disappears from navigation, Today and the wall display. Its data is kept.
 */
export type ModuleKey =
  | 'lists'
  | 'chores'
  | 'meals'
  | 'photos'
  | 'discover'
  | 'occasions'
  | 'trips'
  | 'pets'
  | 'medicines'
  | 'house'
  | 'smarthome'
  | 'vehicles'
  | 'money'
  | 'renewals';

/**
 * One member's personal layout choices.
 * GET /api/me/prefs → MemberPrefs      PUT /api/me/prefs (Partial<MemberPrefs>) → MemberPrefs
 * Wall displays have none (GET returns the defaults, PUT is refused).
 */
export interface MemberPrefs {
  /** Areas pinned to the phone's tab bar (first two) and the top of the menu. At most 4. */
  favourites: ModuleKey[];
  /** Ids of Today cards this member has hidden. */
  todayHidden: string[];
  /** Ids of Today cards that are off by default and this member has switched on. */
  todayShown: string[];
  /** Today card ids in this member's order; cards not listed follow in their default order. */
  todayOrder: string[];
  /**
   * Sizes this member chose for Today cards (card id → size). Cards not listed keep their default size
   * (`WIDGETS[].today.defaultSize`). Missing from prefs saved before sizes existed: read as `{}`.
   */
  todaySizes: Record<string, WidgetSize>;
  /** This member's own palette and light/dark choice; null fields follow the household default. */
  appearance: AppearanceChoice;
}

/** PATCH /api/settings body: deep-partial of HouseholdSettings (minus integrationStatus). */
export type SettingsPatch = {
  [K in keyof Omit<HouseholdSettings, 'integrationStatus' | 'display' | 'integrations' | 'security' | 'appearance'>]?: HouseholdSettings[K];
} & {
  appearance?: Partial<HouseholdAppearance>;
  display?: Partial<DisplaySettings>;
  integrations?: Partial<IntegrationSettings>;
  security?: Partial<SecuritySettings>;
};

/* ─────────────────────────── Calendar & events ──────────────────────────── */

export interface Category {
  id: ID;
  name: string;
  color: string; // hex
  icon: string; // emoji
  sortOrder: number;
}
export type CategoryInput = Partial<Omit<Category, 'id'>> & { name: string };

export interface CalendarEvent {
  id: ID;
  title: string;
  description: string;
  location: string;
  categoryId: ID | null;
  /** Who this involves. Empty = whole family. */
  memberIds: ID[];
  /**
   * Those of `memberIds` named only because the event is also on a calendar of theirs: being named that way does not
   * let a child change or delete it. Left out when nobody is.
   */
  seeOnlyIds?: ID[];
  allDay: boolean;
  /** IsoDateTime when timed, IsoDate when allDay. */
  start: string;
  /** IsoDateTime when timed, IsoDate (inclusive) when allDay. */
  end: string;
  /** RFC 5545 RRULE value without the "RRULE:" prefix or DTSTART, e.g. "FREQ=WEEKLY;BYDAY=TU". Null = one-off. */
  rrule: string | null;
  /** Occurrence starts (same format as `start`) excluded from the series. */
  exdates: string[];
  /** Minutes before start to remind. For all-day events, minutes before 09:00 local on the day (so 900 = 6pm the evening before). */
  reminders: number[];
  /** Album of photos attached to this event, if any. */
  albumId: ID | null;
  /**
   * The exact place, when one was picked on the map. `location` stays the words people see (the place's name, or
   * its address); this adds where it really is. Null for a typed location, and always for feed and birthday events.
   */
  place: EventPlace | null;
  /** People coming who aren't in the household, from the household's saved guests (see `Guest`). */
  guestIds: ID[];
  /**
   * A group booking: what it costs and who pays what. Null when the event isn't one (the "Group booking" tick is
   * off). Grown-ups only: always null for children and wall displays, as trip costs are.
   */
  booking: GroupBooking | null;
  /**
   * "local" for events made in Homewick; "feed" for read-only events imported from a subscribed calendar;
   * "birthday" for read-only virtual yearly events generated from member birthdays (id `birthday-<memberId>`).
   */
  source: 'local' | 'feed' | 'birthday';
  feedId: ID | null;
  createdBy: ID | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/**
 * Who may delete a calendar event: grown-ups always; a child only an event they made or one they are named on
 * (so a child can't remove the grown-ups' plans or a whole-family event). Being named in `seeOnlyIds` does not count.
 * The server enforces the same rule.
 */
export function mayDeleteEvent(e: Pick<CalendarEvent, 'createdBy' | 'memberIds' | 'seeOnlyIds'>, viewer: { role: SessionRole; memberId: ID | null }): boolean {
  if (viewer.role === 'admin' || viewer.role === 'adult') return true;
  if (viewer.role !== 'child' || !viewer.memberId) return false;
  if (e.createdBy === viewer.memberId) return true;
  return e.memberIds.includes(viewer.memberId) && !e.seeOnlyIds?.includes(viewer.memberId);
}

/** One concrete occurrence of an event within a queried range. */
export interface EventOccurrence extends CalendarEvent {
  /** Stable key: `${id}:${occurrenceStart}`. */
  occurrenceId: string;
  occurrenceStart: string;
  occurrenceEnd: string;
  isRecurring: boolean;
}

export type EventInput = Partial<
  Pick<
    CalendarEvent,
    'description' | 'location' | 'categoryId' | 'memberIds' | 'allDay' | 'rrule' | 'reminders' | 'albumId' | 'place' | 'guestIds'
  >
> &
  Pick<CalendarEvent, 'title' | 'start' | 'end'> & {
    /** Null turns the group booking off (its shares are removed). Grown-ups only: a child's request may not set it. */
    booking?: GroupBookingInput | null;
  };

/* ─────────────────────────── Places, guests and shared costs ─────────────────────────── */

/** An exact place, chosen from a map search or by dropping a pin. */
export interface EventPlace {
  /** What people call it, e.g. "Center Parcs Longleat Forest". For a dropped pin, the nearest address or "Pinned place". */
  name: string;
  /** The full address on one line, e.g. "Center Parcs, Warminster, BA12 7PU, United Kingdom". May be empty for a pin. */
  address: string;
  /** WGS84, rounded to 6 decimal places (about 10 cm) by the server. */
  lat: number;
  lon: number;
  /** "search": a result from the place search. "pin": placed or moved by hand on the map. */
  source: 'search' | 'pin';
  /** The OpenStreetMap object a search result came from, e.g. "way/24365411". Null for a pin. */
  osmRef: string | null;
}

/**
 * GET /api/places/search?q=<text> → PlaceSearchResult[] (signed-in members, not displays; at most 8, best first).
 * Searches the place-search provider (OpenStreetMap Nominatim) for a name or address, preferring the household's
 * country. Searches only when asked (never as people type), at most one request a second for the whole server, cached.
 * 503 { error, code: 'provider-off' } while the provider is switched off or not allowed on this server.
 *
 * GET /api/places/reverse?lat=&lon= → PlaceSearchResult | null: the nearest address to a dropped pin. Same rules.
 *
 * GET /api/map/status → MapStatus: whether search and the map can be shown, and the credit to show.
 * GET /api/map/tiles/:z/:x/:y.png → a 256 px map tile, fetched by this server from the map-tile provider and cached,
 * so the household's address and the person's IP never reach the provider. 404 while maps are off.
 */
export interface PlaceSearchResult {
  name: string;
  address: string;
  lat: number;
  lon: number;
  osmRef: string | null;
  /** A short kind in words, e.g. "Holiday park", "Train station", "House". Empty when unknown. */
  kind: string;
}

export interface MapStatus {
  /** Place search can run (provider on and allowed). */
  search: boolean;
  /** Map tiles can be shown. False until an admin switches the map provider on (Settings → Integrations). */
  tiles: boolean;
  /** Credits to show on the map and under search results, e.g. "© OpenStreetMap contributors". */
  attribution: { text: string; url: string }[];
  /** Highest zoom the tile provider serves. */
  maxZoom: number;
}

/**
 * Someone who isn't in the household but comes along to things: grandparents, friends, a child's best mate.
 * Saved for the household so they can be picked again and included in shared costs. A name only: no contact details.
 *
 *   GET    /api/guests              (adults and children; not displays)  → Guest[] (by name)
 *   POST   /api/guests              (adult, GuestInput)                  → Guest
 *   PATCH  /api/guests/:id          (adult, Partial<GuestInput>)         → Guest
 *   DELETE /api/guests/:id          (adult)                              → { ok: true }
 * Removing a guest takes them off every event. Their shares in costs stay as history, with `guestId` null and the
 * name kept. Realtime topic "guests" (and "events" / "trips" when those change).
 */
export interface Guest {
  id: ID;
  /** "Nan", "The Smiths", "Ava (Sam's friend)". 1–60 characters, unique in the household ignoring case. */
  name: string;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}
export type GuestInput = Pick<Guest, 'name'>;

/** One person's part of a shared cost: a household member or a saved guest. */
export interface BookingShare {
  /** Exactly one of `memberId` / `guestId` is set, except for a removed guest's share (both null). */
  memberId: ID | null;
  guestId: ID | null;
  /** The person's name when the share was last saved, so history still reads after someone is removed. */
  name: string;
  /** Their part, in pounds (2 decimal places). */
  amount: number;
  /** They have paid their part. */
  paid: boolean;
  paidAt: IsoDateTime | null;
}

/**
 * How a cost is split. "equal": the server divides the total evenly, giving leftover pennies to the first people.
 * "custom": each amount is set by hand and they must add up to the total, to the penny.
 */
export interface CostSplit {
  split: 'equal' | 'custom';
  shares: BookingShare[];
  /** When everyone should have paid by. Null when not said. */
  dueBy: IsoDate | null;
  /** Worked out by the server. */
  paidTotal: number;
  outstanding: number;
}

/** A group booking on a calendar event: the whole cost, who booked it, and each person's share. */
export interface GroupBooking extends CostSplit {
  /** Total in pounds, 0.01 to 1,000,000. */
  total: number;
  /** The household member who paid up front and is owed the shares. Null when not said. */
  bookedBy: ID | null;
}

export interface BookingShareInput {
  memberId?: ID | null;
  guestId?: ID | null;
  /** Only for a removed person's share, kept as history: both ids null, the name as it was shown. Ignored otherwise. */
  name?: string;
  /** Required for "custom"; ignored for "equal". */
  amount?: number;
  paid?: boolean;
}
export interface CostSplitInput {
  split: 'equal' | 'custom';
  /** 1–50 people, each at most once. */
  shares: BookingShareInput[];
  dueBy?: IsoDate | null;
}
export interface GroupBookingInput extends CostSplitInput {
  total: number;
  bookedBy?: ID | null;
}

/** A subscribed external calendar (ICS URL), re-imported periodically. */
export interface CalendarFeed {
  id: ID;
  name: string;
  url: string;
  categoryId: ID | null;
  memberIds: ID[];
  lastSyncedAt: IsoDateTime | null;
  lastError: string | null;
  eventCount: number;
}
export type CalendarFeedInput = Pick<CalendarFeed, 'name' | 'url'> & Partial<Pick<CalendarFeed, 'categoryId' | 'memberIds'>>;

/** GET /api/calendar/export → links for subscribing from Google Calendar etc. */
export interface CalendarExportInfo {
  /** Absolute https/http URL of the household ICS feed (secret token in path); null while an admin has turned it off. */
  icsUrl: string | null;
  /** Same feed with the webcal:// scheme (webcals:// when the address is https); null while turned off. */
  webcalUrl: string | null;
}

/* ─────────────────────────── Google Calendar sync ───────────────────────── */
/*
 * Each adult can connect their own Google account and keep chosen Google
 * calendars in step with Homewick (routes under /api/gcal, realtime topic
 * `feeds`). Tokens never leave the server.
 *
 * Events that arrive from a "two-way" calendar, while the member has switched on
 * "Also send Homewick changes to Google", are ordinary `source: "local"` events
 * (editable; edits go back to Google). Otherwise (switch off, or an
 * "import-only" calendar) they are `source: "feed"` with `feedId: null`
 * (read-only in Homewick). Homewick never writes to Google with the switch off.
 */

export type GoogleSyncDirection = 'two-way' | 'import-only';

/** One Google calendar a member keeps in step with Homewick. */
export interface GoogleCalendarLink {
  id: ID;
  /** Google's id for the calendar (often an email address). */
  googleCalendarId: string;
  name: string;
  /** Category given to events that arrive from this calendar. */
  categoryId: ID | null;
  /** Who events from this calendar belong to in Homewick. Empty = whole family. */
  memberIds: ID[];
  direction: GoogleSyncDirection;
  /** Events made in Homewick that involve this member are sent to this calendar. At most one per member; needs "two-way". */
  pushTarget: boolean;
  /** With `pushTarget`: also send events that are for the whole family (nobody named on them). */
  pushFamilyEvents: boolean;
  /** False when Google only lets this account read the calendar — it can only be "import-only". */
  writable: boolean;
  lastSyncedAt: IsoDateTime | null;
  lastError: string | null;
  /** Homewick events currently tied to this calendar. */
  eventCount: number;
}

/** GET /api/gcal/status — for the calling member. */
export interface GoogleSyncStatus {
  /** True once an admin has saved a Google client ID and secret. */
  configured: boolean;
  /** True for adults and admins; children and wall displays cannot connect an account. */
  canConnect: boolean;
  connected: boolean;
  /** The connected Google account. */
  email: string | null;
  /** Google has withdrawn Homewick's access (password change, access removed, 7-day test expiry): connect again. */
  needsReconnect: boolean;
  /** The "Authorised redirect URI" an admin must register with Google for this Homewick address. */
  redirectUri: string;
  links: GoogleCalendarLink[];
  /** Changes made in Homewick that are still waiting to reach Google. */
  pendingChanges: number;
  /**
   * "Also send Homewick changes to Google". Off unless the member turns it on: until then every linked
   * calendar only comes INTO Homewick and its events are read-only there.
   */
  sendToGoogle?: boolean;
  /** How far back and ahead the import reaches. */
  importRange?: GoogleImportRange;
  /** Recent clashes (the same event changed in both places), newest first, until dismissed. */
  conflicts?: GoogleSyncConflict[];
  /** When any of the member's calendars last synced successfully. */
  lastSyncedAt?: IsoDateTime | null;
}

/** Whole months back and ahead that a Google import covers (defaults 3 and 12). */
export interface GoogleImportRange {
  pastMonths: number;
  futureMonths: number;
}

/**
 * The same event was changed (or deleted) in Homewick and in Google before they caught up.
 * Rule: the most recent change wins, whole; `kept` says whose version that was.
 */
export interface GoogleSyncConflict {
  id: ID;
  /** The Homewick event, when it still exists. */
  eventId: ID | null;
  title: string;
  kept: 'google' | 'hearth';
  /** 'changed': edited on both sides. 'deleted': deleted on one side while edited on the other. */
  kind: 'changed' | 'deleted';
  at: IsoDateTime;
}

/** PUT /api/gcal/options (adult) → GoogleSyncStatus. Months: past 0–24, future 1–36. */
export interface GoogleSyncOptionsInput {
  sendToGoogle?: boolean;
  /**
   * Required (true) to switch sending ON: the member has seen GET /api/gcal/send-preview and agreed. Without it
   * the server refuses with 409 `confirm_required`. Not needed to switch it off.
   */
  confirmSendToGoogle?: boolean;
  importPastMonths?: number;
  importFutureMonths?: number;
}

/** POST /api/gcal/import (adult, optional `Partial<GoogleImportRange>` body) → this. Safe to repeat: nothing is doubled. */
export interface GoogleImportResult {
  /** New events brought into Homewick. */
  added: number;
  /** Google events looked at. */
  checked: number;
  /** Calendars that could not be read, with the reason. */
  failed: string[];
  status: GoogleSyncStatus;
}

/** GET /api/gcal/calendars → the connected account's Google calendars. */
export interface GoogleCalendarInfo {
  id: string;
  name: string;
  /** The account's own main calendar. */
  primary: boolean;
  accessRole: 'owner' | 'writer' | 'reader' | 'freeBusyReader';
  /** Homewick can add and change events here (owner or writer). */
  writable: boolean;
  /** Google's colour for the calendar (hex), when it gives one. */
  color: string | null;
}

export type GoogleCalendarLinkInput = Pick<GoogleCalendarLink, 'googleCalendarId'> &
  Partial<Pick<GoogleCalendarLink, 'categoryId' | 'memberIds' | 'direction' | 'pushTarget' | 'pushFamilyEvents'>>;

/**
 * PUT /api/gcal/links body: the complete set of calendars to keep in step.
 * Calendars left out are unlinked (events that came from them leave Homewick;
 * Google is not touched). `memberIds` defaults to the connecting member.
 */
export interface GoogleLinksInput {
  links: GoogleCalendarLinkInput[];
  /**
   * While sending to Google is on, a change that lets more events leave Homewick (a calendar newly taking new
   * Homewick events, or newly taking whole-family events) is refused (409 `confirm_required`) unless this is true:
   * the member has seen GET /api/gcal/send-preview for it and agreed.
   */
  confirmSend?: boolean;
}

/**
 * GET /api/gcal/send-preview (adult; optional `?calendar=<googleCalendarId>&family=1` to ask about a calendar that
 * is not yet the one for new Homewick events). What would leave Homewick for the member's Google calendar:
 * the same rule the sync uses, applied to upcoming events now.
 */
export interface GoogleSendPreview {
  /** The calendar new Homewick events would go to; null when none is chosen (then only edits to Google's own events go back). */
  target: { googleCalendarId: string; name: string; wholeFamily: boolean } | null;
  /** Upcoming Homewick events that match the rule, soonest first (at most 50). `others`: other family members the event includes. */
  events: { id: ID; title: string; start: string; end: string; allDay: boolean; repeats: boolean; others: number }[];
  /** How many upcoming events match in all. */
  total: number;
  /** How far ahead "upcoming" looks, in months. */
  months: number;
  /** The member's calendars set to both ways. */
  twoWayCalendars: string[];
}

/** POST /api/gcal/connect body. `page: "setup"` comes back to the setup guide. */
export interface GoogleConnectInput {
  page?: 'calendars' | 'setup';
}

/* ────────────────────────────────── Lists ───────────────────────────────── */

export type ListType = 'todo' | 'shopping' | 'custom';

export interface List {
  id: ID;
  name: string;
  type: ListType;
  icon: string; // emoji
  color: string; // hex
  sortOrder: number;
  archived: boolean;
  itemCount: number;
  openCount: number;
  createdAt: IsoDateTime;
}
export type ListInput = Partial<Pick<List, 'type' | 'icon' | 'color' | 'sortOrder' | 'archived'>> & { name: string };

export interface ListItem {
  id: ID;
  listId: ID;
  text: string;
  /** Free text: "2", "500g". */
  quantity: string;
  /** Grouping heading: an aisle for shopping ("Dairy"), or any section name. Empty = ungrouped. */
  section: string;
  notes: string;
  done: boolean;
  doneBy: ID | null;
  doneAt: IsoDateTime | null;
  assigneeId: ID | null;
  dueDate: IsoDate | null;
  sortOrder: number;
  createdBy: ID | null;
  createdAt: IsoDateTime;
}
export type ListItemInput = Partial<
  Pick<ListItem, 'quantity' | 'section' | 'notes' | 'done' | 'assigneeId' | 'dueDate' | 'sortOrder'>
> & { text: string };

export interface ListWithItems extends List {
  items: ListItem[];
}

/* ────────────────────────────────── Chores ──────────────────────────────── */

/** How many days back a tick can be made or undone: by a child or at the wall display, and by a grown-up. */
export const CHORE_CHILD_LOOKBACK_DAYS = 7;
export const CHORE_ADULT_LOOKBACK_DAYS = 31;

export interface Chore {
  id: ID;
  title: string;
  icon: string; // emoji
  /** Points awarded on completion (for the leaderboard / pocket money). */
  points: number;
  /** Who can be assigned. With rotation "rotate" the assignee cycles through this list per occurrence. */
  assigneeIds: ID[];
  rotation: 'fixed' | 'rotate' | 'anyone';
  /** RRULE value (no prefix). Null = a one-off chore on startDate. */
  rrule: string | null;
  startDate: IsoDate;
  active: boolean;
  createdAt: IsoDateTime;
}
export type ChoreInput = Partial<Pick<Chore, 'icon' | 'points' | 'assigneeIds' | 'rotation' | 'rrule' | 'startDate' | 'active'>> & {
  title: string;
};

/** A chore due on a specific day. */
export interface ChoreOccurrence {
  /** `${choreId}:${date}` */
  id: string;
  choreId: ID;
  title: string;
  icon: string;
  points: number;
  date: IsoDate;
  /** Who is expected to do it (null when rotation is "anyone"). */
  assigneeId: ID | null;
  done: boolean;
  doneBy: ID | null;
  doneAt: IsoDateTime | null;
}

export interface LeaderboardEntry {
  memberId: ID;
  points: number;
  completed: number;
}

/* ────────────────────────────────── Photos ──────────────────────────────── */

export interface Album {
  id: ID;
  title: string;
  description: string;
  /** Rough date of the trip/occasion, used for ordering. */
  date: IsoDate | null;
  eventId: ID | null;
  coverPhotoId: ID | null;
  /** Thumb URL of the cover (or first photo); null when empty. */
  coverUrl: string | null;
  photoCount: number;
  createdBy: ID | null;
  createdAt: IsoDateTime;
  /**
   * A private album: only the grown-up who made it can see it (never children, other members or the wall
   * display). When they leave the family it passes to the admins. Absent/false = the whole family's.
   */
  private?: boolean;
  /**
   * Private albums only, off by default: the owner's downloads of originals they added keep their location (GPS) and other
   * camera details. Everywhere else, and in every shared album, the location is always removed.
   */
  keepLocation?: boolean;
  /** A private album whose owner has left the family: the admins see it, and nobody's downloads keep a location. */
  ownerless?: boolean;
}
export type AlbumInput = Partial<Pick<Album, 'description' | 'date' | 'eventId' | 'coverPhotoId' | 'private' | 'keepLocation'>> & { title: string };

export interface Photo {
  id: ID;
  albumId: ID;
  caption: string;
  width: number;
  height: number;
  takenAt: IsoDateTime | null;
  /** Shown in the wall display slideshow. */
  favorite: boolean;
  uploadedBy: ID | null;
  createdAt: IsoDateTime;
  /** Same-origin URLs (cookie-authenticated). */
  thumbUrl: string; // ~400px
  /** ~1280px, for a screen or panel that does not need the full 1920. Missing from an older server. */
  mediumUrl?: string;
  displayUrl: string; // ~1920px
  originalUrl: string;
  /**
   * Only from /api/photos/memories: the day the picture is a memory of (the day it was taken, or else its album's
   * date), and the earlier year whose week it was found in. Missing from an older server.
   */
  memoryDate?: IsoDate;
  memoryYear?: number;
}

export interface AlbumWithPhotos extends Album {
  photos: Photo[];
}

/* ───────────────────────── Home: weather, bins, holidays ────────────────── */

export type WeatherCondition =
  | 'clear'
  | 'partly-cloudy'
  | 'cloudy'
  | 'fog'
  | 'drizzle'
  | 'rain'
  | 'heavy-rain'
  | 'snow'
  | 'sleet'
  | 'thunder';

export interface WeatherNow {
  time: IsoDateTime;
  temperature: number;
  feelsLike: number;
  condition: WeatherCondition;
  /** Short human label: "Light rain". */
  summary: string;
  windSpeed: number;
  humidity: number;
  isDay: boolean;
}

export interface WeatherHour {
  time: IsoDateTime;
  temperature: number;
  condition: WeatherCondition;
  /** 0–100, or null when the provider did not supply a probability. */
  precipitationChance: number | null;
  isDay: boolean;
}

export interface WeatherDay {
  date: IsoDate;
  condition: WeatherCondition;
  summary: string;
  tempMax: number;
  tempMin: number;
  /** 0–100, or null when the provider did not supply a probability. */
  precipitationChance: number | null;
  precipitationMm: number;
  windSpeedMax: number;
  sunrise: IsoDateTime;
  sunset: IsoDateTime;
  uvIndexMax: number;
  /** 0–100: how good the day is for being outdoors. */
  outdoorScore: number;
}

export interface WeatherForecast {
  /** False when no location is configured or the provider is unreachable and nothing is cached. */
  available: boolean;
  /**
   * True when the forecast couldn't be updated for over three hours: `fetchedAt` says when it is from, and `current`
   * is null (it was only true then). Past a day (or once its days are over) `available` is false as well, and only
   * `fetchedAt` is kept, so the page can say since when it couldn't update. Absent when the forecast is up to date.
   */
  stale?: boolean;
  locationName: string;
  units: 'metric' | 'imperial';
  fetchedAt: IsoDateTime | null;
  current: WeatherNow | null;
  /** Next 24 hours. */
  hourly: WeatherHour[];
  /** Today + up to 9 days. */
  daily: WeatherDay[];
  /** Who the forecast came from, to be shown with it (the provider's licence asks for this). Null when unavailable. */
  attribution?: { text: string; url: string; licence?: string } | null;
}

export interface Bin {
  id: ID;
  name: string; // "Recycling"
  color: string; // hex of the actual bin lid
  icon: string; // emoji
  /**
   * RRULE value (no prefix), e.g. "FREQ=WEEKLY;INTERVAL=2;BYDAY=TH". Empty only
   * for a bin whose dates come (or came) from the council and that has no
   * repeat schedule of its own.
   */
  rrule: string;
  /** First collection date; anchors the interval. */
  startDate: IsoDate;
  notes: string;
  active: boolean;
  /**
   * True while this bin's dates come from the household's council connection
   * (see "Council bin days" below). Such a bin may have an empty `rrule`: the
   * repeat rule is then only an optional fallback for when the council's dates run out.
   * Omitted for ordinary hand-entered bins.
   */
  fromCouncil?: boolean;
  /**
   * The last collection date known from the council (or kept from it after the
   * connection was removed). Up to this date the fetched dates are used as they
   * are; after it the repeat rule takes over, if there is one. Omitted when the
   * bin has no such dates.
   */
  datesUntil?: IsoDate;
  /**
   * Those known dates from today onwards, soonest first (what `datesUntil` is
   * the last of). Lets a screen list this bin's coming collections without
   * guessing from the repeat rule. Omitted when the bin has no such dates.
   */
  knownDates?: IsoDate[];
}
export type BinInput = Partial<Pick<Bin, 'color' | 'icon' | 'notes' | 'active'>> & Pick<Bin, 'name' | 'rrule' | 'startDate'>;

/** One-off change: a collection moved (bank holiday) or cancelled. */
export interface BinOverride {
  id: ID;
  binId: ID;
  originalDate: IsoDate;
  /** Null = cancelled. */
  newDate: IsoDate | null;
}

export interface BinCollection {
  date: IsoDate;
  /** `moved`: present (and true) on each bin that an override moved to this date. */
  bins: (Pick<Bin, 'id' | 'name' | 'color' | 'icon'> & { moved?: boolean })[];
  /** True when the date was moved by an override (of any bin on it). */
  moved: boolean;
  /**
   * Present (and true) when at least one bin on this date is a guess: the bin
   * gets its dates from the council, the council has not published this far
   * ahead yet, and the date comes from the bin's own repeat rule instead.
   */
  estimated?: boolean;
  /**
   * Things to tell the household about this day, never a change of date made from a bank holiday alone:
   * `bank_holiday` (a caution), `council_moved` (an official council notice moved a collection here: see `originalDate`),
   * `council_unclear` (the council has published changes Homewick cannot apply with confidence).
   */
  notes?: CollectionNote[];
  /** Set once someone has put these bins out (today or tomorrow's collection only): who, and when. Left out until then. */
  putOut?: { by: ID | null; at: string } | null;
}

export interface CollectionNote {
  kind: 'bank_holiday' | 'council_moved' | 'council_unclear';
  /** Plain words, ready to show. */
  text: string;
  /** The council's official page, when there is one (never for hand-entered bins). */
  url: string | null;
  /** `council_moved`: the date the council's property page still shows. */
  originalDate?: IsoDate;
  /** The bins the note is about (names), when only some of those on the day are affected. */
  binNames?: string[];
  /** When the notice was read, for council notices. */
  readAt?: string;
}

export interface Holiday {
  date: IsoDate;
  /** For school holidays spanning several days, the last day (inclusive); else equals date. */
  endDate: IsoDate;
  name: string;
  type: 'bank' | 'school';
}

/* ─────────────────────────────── Discover ───────────────────────────────── */

export type NearbyEventCategory =
  | 'musical'
  | 'theatre'
  | 'music'
  | 'comedy'
  | 'family'
  | 'sport'
  | 'festival'
  | 'film'
  | 'other';

export interface NearbyEvent {
  id: string;
  source: string; // "ticketmaster"
  title: string;
  category: NearbyEventCategory;
  venue: string;
  city: string;
  distanceKm: number | null;
  start: IsoDateTime;
  /** Local date of the event for grouping. */
  date: IsoDate;
  url: string;
  imageUrl: string | null;
  priceFrom: number | null;
  priceTo: number | null;
  currency: string;
}

export type DealKind = 'night-away' | 'day-out' | 'dining' | 'theatre' | 'other';

export interface Deal {
  id: string;
  source: string; // feed title or provider name
  title: string;
  kind: DealKind;
  description: string;
  price: number | null;
  wasPrice: number | null;
  currency: string;
  url: string;
  imageUrl: string | null;
  location: string;
  publishedAt: IsoDateTime | null;
  expiresAt: IsoDateTime | null;
}

export type SuggestionKind = 'day-out' | 'evening' | 'night-away' | 'at-home' | 'event' | 'deal';
export type SuggestionAudience = 'family' | 'couple' | 'kids' | 'anyone';

export type SuggestionFocus = 'all' | 'home' | 'shops';

export interface Suggestion {
  /** Source-specific guidance, separate from household calendar availability. */
  planning?: { cost?: string; saving?: string; source?: string; availability: string };
  id: string;
  kind: SuggestionKind;
  audience: SuggestionAudience;
  title: string;
  description: string;
  /** Why now: "Sunny and 19° on Saturday and nobody has plans". */
  reason: string;
  /** The day this is suggested for, if any. */
  date: IsoDate | null;
  /** Emoji representing the idea. */
  icon: string;
  imageUrl: string | null;
  links: { label: string; url: string }[];
  /** Present when the suggestion wraps a nearby event or deal. */
  nearbyEventId: string | null;
  dealId: string | null;
  /** Higher is better; results are returned sorted by score descending. */
  score: number;
  /** "rules" for the built-in engine, "ai" when written by the AI integration. */
  generatedBy: 'rules' | 'ai';
}

/** GET /api/discover/free-days */
export interface FreeDay {
  date: IsoDate;
  /** Nothing timed between 09:00 and 18:00 and no all-day events. */
  free: boolean;
  isWeekend: boolean;
  holiday: string | null;
  eventCount: number;
}

/* ───────────────────────────── Notifications ────────────────────────────── */

export interface NotificationPrefs {
  eventReminders: boolean;
  binReminders: boolean;
  /** "HH:mm" local time the evening before a bin collection. */
  binReminderTime: string;
  choreReminders: boolean;
  listChanges: boolean;
  dailyDigest: boolean;
  /** "HH:mm" local. */
  dailyDigestTime: string;
  /** "Time to leave" nudges computed from the member's last known location. */
  leaveNowReminders: boolean;
  /** Arrive/leave-a-place reminders. */
  placeReminders: boolean;
  /** Scheduled updates written by the assistant. */
  assistantBriefings: boolean;
  /** Renewal dates coming up (insurance, MOT, energy deal ending) and better-price alerts. */
  renewalReminders: boolean;
  /** Birthdays, anniversaries and present deadlines. */
  occasionReminders: boolean;
  /** Feeding, medication, vet visits and vaccinations. */
  petReminders: boolean;
  /** People's medicines: a scheduled dose, one "not logged yet" follow-up, running low. */
  medicineReminders: boolean;
  /** Trips coming up, payment deadlines and passports to check. */
  tripReminders: boolean;
  /** Servicing, warranties, the mortgage deal and other upkeep of the house. */
  houseReminders: boolean;
  /** Payments going out, budgets and price rises. */
  moneyReminders: boolean;
  /** MOT, tax, servicing, finance and charging. */
  vehicleReminders: boolean;
  /** Meal plan nudges and food about to go off. */
  mealReminders: boolean;
  /** Alerts from the smart home (washing finished, a door left open). */
  smartHomeAlerts: boolean;
  /** Show buttons such as "Done" on notifications, where the phone or browser can. The same buttons are always in the app. */
  notificationActions: boolean;
}

/**
 * What a button on a notification does. The server decides which ones a notification offers, and works out for itself
 * what the notification is about: a button only ever sends the notification's id and one of these words.
 */
export type NotificationActionId = 'done' | 'fed' | 'given' | 'taken' | 'renewed' | 'used';

/** The words on each button. Kept short, and never naming the thing: a lock screen is seen by other people. */
export const NOTIFICATION_ACTION_LABELS: Record<NotificationActionId, string> = {
  done: 'Done',
  fed: 'Fed',
  given: 'Given',
  taken: 'Taken',
  renewed: 'Renewed',
  used: 'Used it',
};

/**
 * How a notification stopped mattering:
 *  - done: somebody did it.
 *  - gone: it was deleted, moved, given to someone else or switched off.
 *  - replaced: a newer notification about the same thing took its place.
 *  - expired: its time passed. It stays unread, since nobody dealt with it.
 */
export type NotificationOutcome = 'done' | 'gone' | 'replaced' | 'expired';

/** Stored in-app notification (also what gets pushed). */
export interface AppNotification {
  id: ID;
  kind:
    | 'event'
    | 'bin'
    | 'chore'
    | 'list'
    | 'digest'
    | 'renewal'
    | 'occasion'
    | 'pet'
    | 'medicine'
    | 'trip'
    | 'house'
    | 'money'
    | 'vehicle'
    | 'meal'
    | 'smarthome'
    | 'system'
    | 'security';
  title: string;
  body: string;
  /** In-app path to open, e.g. "/calendar?date=2026-12-06". */
  url: string;
  createdAt: IsoDateTime;
  read: boolean;
  /** What this person can do about it from here, right now. Absent or empty: nothing but open it. */
  actions?: NotificationActionId[];
  /** Set once it no longer needs anyone. */
  outcome?: NotificationOutcome;
  /** Who did it, when that is known (`outcome` is `done`). */
  doneBy?: ID | null;
}

/** POST /api/notifications/act. */
export interface NotificationActInput {
  id: ID;
  action: NotificationActionId;
}

export interface NotificationActResult {
  ok: true;
  /** `done`: this did it. `already`: it had been dealt with before this; nothing was changed. */
  result: 'done' | 'already';
  notification: AppNotification;
}

/**
 * POST /api/notifications/showing: the notifications a device still has on its screen. The answer is the ones it
 * should take down: dealt with, read, out of date, or meant for someone else who used this browser.
 */
export interface NotificationsShowingInput {
  ids: ID[];
}
export interface NotificationsShowingResult {
  close: string[];
}

/** A reminder due in the future; native apps schedule these as local notifications. */
export interface UpcomingReminder {
  /** Stable across calls so native clients can dedupe. */
  id: string;
  kind: AppNotification['kind'];
  title: string;
  body: string;
  url: string;
  fireAt: IsoDateTime;
}

/**
 * What happened to a test push (POST /api/notifications/test), for the device that asked when it sends its address:
 *  - sent: the push service accepted it.
 *  - missing: the server has no live record of this device (it signed out, or the record was removed).
 *  - expired: the push service says this device's subscription has gone; the record has been removed.
 *  - rejected: the push service refused the server's credentials for this subscription (it was made with an older key).
 *  - failed: the server couldn't reach the push service, or it gave another error.
 *  - demo: a demo server never sends notifications.
 */
export type PushTestOutcome = 'sent' | 'missing' | 'expired' | 'rejected' | 'failed' | 'demo';

export interface PushTestResult {
  ok: true;
  /** Devices the push service accepted the test for. */
  devices: number;
  /** Devices it could not be delivered to. */
  failed: number;
  /** Only when the request named this device's address. */
  thisDevice?: PushTestOutcome;
}

/* ──────────────────────────────── Realtime ──────────────────────────────── */

/**
 * Topics published on the SSE stream (GET /api/stream). The web client
 * invalidates every TanStack Query whose key starts with the topic.
 */
export type Topic =
  | 'members'
  | 'settings'
  | 'categories'
  | 'events'
  | 'guests'
  | 'feeds'
  | 'lists'
  | 'chores'
  | 'albums'
  | 'weather'
  | 'bins'
  | 'holidays'
  | 'discover'
  | 'notifications'
  | 'assistant'
  | 'places'
  | 'locations'
  | 'renewals'
  | 'occasions'
  | 'pets'
  | 'medicines'
  | 'trips'
  | 'house'
  | 'money'
  | 'vehicles'
  | 'meals'
  | 'smarthome'
  | 'attachments'
  | 'agenda'
  | 'activity'
  | 'trash'
  | 'licence';

export interface StreamMessage {
  topic: Topic;
}

/* ─────────────────────────────── Assistant ──────────────────────────────── */
/*
 * The household assistant is called "Ember": a small, warm, quick-witted flame
 * who lives in the hearth. Server and web each hard-code the name.
 */

/** GET /api/assistant/status. `enabled` is kept for older apps: Ember is available and has an AI model to chat with. */
export interface AssistantStatus extends EmberStatus {
  enabled: boolean;
}

/** Something the assistant did on the user's behalf, shown as a tappable chip under its reply. */
export interface AssistantAction {
  /** `pick`: something Ember suggests, shown as a card the app draws from its own data (never Ember's words). */
  kind: 'event' | 'list' | 'chore' | 'reminder' | 'link' | 'pick';
  /** "Added Dentist to Tuesday 3pm" */
  label: string;
  /** In-app path (or absolute URL for kind "link"). */
  url: string;
  /** Only for kind `pick`. */
  pick?: EmberPick;
}

/**
 * "Ember picks, app shows" (0.9.3). Ember chooses from candidates and says why in its own words; the card is drawn by
 * the app. An event card is the Discover listing itself, read live by id (so a listing that has expired from the
 * provider's permitted cache shows as gone, and nothing of a restricted listing is kept in the chat). A place card
 * carries the open-data facts it shows (OpenStreetMap, food hygiene ratings, Wikidata), which may be kept.
 */
export interface EmberPick {
  type: 'event' | 'place' | 'plan';
  /** Discover event id (type `event`). */
  eventId?: ID;
  /**
   * The showing Ember chose (type `event`, 0.9.4): the local day, and that day's start times from the listing (the
   * first is the one suggested). The card shows this showing rather than the listing's first; an empty `times` means
   * the listing gives no time for that day. Ignored by the card when the day is outside the listing's dates.
   */
  showing?: { date: IsoDate; times: string[] } | null;
  place?: EmberPickPlace;
  /** A Plan my day option (type `plan`, 0.9.4): its times and costs as the planner worked them out. */
  plan?: EmberPickPlan;
  /** Ember's reason, in its own words (never a listing's description). */
  why: string | null;
}

/**
 * One planned option as a card under Ember's reply (0.9.4): every time and £ figure Ember may mention about a plan is
 * on it. A stop from a listing whose provider allows only picks (Data Thistle) carries its Discover event id and no
 * title: the card draws that listing itself, verbatim with its credit.
 */
export interface EmberPickPlan {
  planId: ID;
  optionId: ID;
  /** The option's title, or null when it is named after a picks-only listing (the stop's own card names it). */
  title: string | null;
  date: IsoDate;
  leaveAt: string;
  returnAt: string;
  /** "£12.40", "£0" */
  total: string;
  totalIncludesEstimates: boolean;
  unknownCosts: number;
  stops: { start: string; end: string; kind: 'activity' | 'meal' | 'break'; title: string | null; eventId: ID | null; showing: string | null; cost: string | null; hoursNote: string | null }[];
}

export interface EmberPickPlace {
  name: string;
  /** "Café", "Museum"… */
  kind: string;
  town: string | null;
  distance: string | null;
  /** "Free", "£5 per person", "Price not listed" */
  price: string;
  /** Opening hours on the day asked about, when known ("10:00–16:00"), or "Closed". */
  hours: string | null;
  hygiene: { rating: string; date: string; url: string } | null;
  notable: string | null;
  facilities: string[];
  url: string | null;
  /** Data credits to show with the card. */
  credits: string[];
}

export interface ChatMessage {
  id: ID;
  conversationId: ID;
  role: 'user' | 'assistant';
  /** Markdown-lite text: paragraphs, **bold**, and "- " bullet lists only. */
  text: string;
  actions: AssistantAction[];
  createdAt: IsoDateTime;
}

export interface Conversation {
  id: ID;
  title: string;
  preview: string;
  updatedAt: IsoDateTime;
}

export interface ConversationWithMessages extends Conversation {
  messages: ChatMessage[];
}

/** POST /api/assistant/chat body */
export interface ChatInput {
  /** Omit to start a new conversation. */
  conversationId?: ID;
  message: string;
}

/**
 * POST /api/assistant/chat responds with `text/event-stream`; each frame is
 * `data: <AssistantStreamEvent JSON>\n\n`. Order: start, then any mix of
 * delta/tool/action, then exactly one done or error.
 */
export type AssistantStreamEvent =
  | { type: 'start'; conversationId: ID; userMessage: ChatMessage }
  | { type: 'delta'; text: string }
  /** The assistant is using a tool: "Checking the calendar…" */
  | { type: 'tool'; label: string }
  | { type: 'action'; action: AssistantAction }
  /** Ember wants to do something significant: it happens only if the person taps Confirm (POST /api/assistant/pending/:id/confirm). */
  | { type: 'confirm'; pending: EmberPendingAction }
  | { type: 'done'; message: ChatMessage }
  /** `discard`: take what was shown of this reply off the screen (the person's role or access changed part-way). */
  | { type: 'error'; message: string; discard?: boolean };

export type BriefingKind = 'morning' | 'evening' | 'weekly';

/** A scheduled update written for one member (or the whole household when memberId is null, for the wall display). */
export interface Briefing {
  id: ID;
  kind: BriefingKind;
  memberId: ID | null;
  /** Same markdown-lite as ChatMessage.text. */
  text: string;
  /** One short sentence suitable for a push notification / display ticker. */
  headline: string;
  generatedBy: 'rules' | 'ai';
  createdAt: IsoDateTime;
}

/** Per-member assistant preferences: GET/PUT /api/assistant/prefs */
export interface AssistantPrefs {
  morningBriefing: boolean;
  /** "HH:mm" local */
  morningTime: string;
  eveningBriefing: boolean;
  eveningTime: string;
  /** Sunday-evening look at the week ahead. */
  weeklyPreview: boolean;
  /** Let Ember proactively nudge (e.g. "rain at 3 — take a coat to football"). */
  proactiveNudges: boolean;
}

/* ──────────────────────────────── Location ──────────────────────────────── */

export type PlaceKind = 'home' | 'school' | 'work' | 'shop' | 'other';

/** A saved place with a geofence. */
export interface Place {
  id: ID;
  name: string;
  kind: PlaceKind;
  icon: string; // emoji
  address: string;
  latitude: number;
  longitude: number;
  /** Geofence radius in metres. */
  radiusM: number;
}
export type PlaceInput = Partial<Pick<Place, 'kind' | 'icon' | 'address' | 'radiusM'>> & Pick<Place, 'name' | 'latitude' | 'longitude'>;

export type TravelMode = 'drive' | 'walk' | 'cycle' | 'transit';

/** Per-member, strictly opt-in: GET/PUT /api/location/prefs */
export interface LocationPrefs {
  /** Master switch. When false the server discards any location it is sent for this member. */
  sharing: boolean;
  /** Let other family members see which saved place I am at (never raw coordinates for children viewing). */
  visibleToFamily: boolean;
  travelMode: TravelMode;
  /**
   * Who receives my location. 'nobody' = used only for my own reminders (same as `visibleToFamily: false`).
   * Only the member themself can change this. Only they can turn sharing on, unless they are a child: then
   * only an admin can (PUT /api/location/children/:id).
   */
  shareWith?: LocationShareWith;
  /** With `shareWith: 'chosen'`: the people who receive it. */
  shareWithMemberIds?: ID[];
  /** Show a coarse "At home" / "Out" (nothing more) on the wall display. Off unless turned on. */
  showOnDisplay?: boolean;
  /** Sharing is paused until then: nothing is stored or shown. */
  pausedUntil?: IsoDateTime | null;
  /** Read-only: 'on', 'paused' or 'off'. */
  state?: LocationSharingState;
  /** Read-only: exactly who receives it right now, and how much they see. Empty unless `state` is 'on'. */
  recipients?: LocationRecipient[];
  /** Read-only: when Homewick last received a position from me. */
  lastSharedAt?: IsoDateTime | null;
  /** Read-only: the most hours a position is kept (set by an admin). */
  keptForHours?: number;
  /** Read-only: a child whose sharing is off. Only an admin can turn it on for them. */
  needsParent?: boolean;
}

/** GET /api/location/children · PUT /api/location/children/:id `{ sharing }` (admins). Never where anyone is. */
export interface ChildLocationSharing {
  memberId: ID;
  name: string;
  sharing: boolean;
  state: LocationSharingState;
  shareWith: LocationShareWith;
  /** They were a grown-up in this household before: only they can turn their sharing on. */
  ownSay?: boolean;
}

export type LocationShareWith = 'everyone' | 'adults' | 'chosen' | 'nobody';
export type LocationSharingState = 'on' | 'paused' | 'off';

/** Someone who receives a member's location. */
export interface LocationRecipient {
  memberId: ID;
  /** 'map': the position and the place (grown-ups); 'place': only the place label (children). */
  sees: 'map' | 'place';
}

/** PUT /api/location/prefs body: only the caller's own prefs. */
export type LocationPrefsInput = Partial<Pick<LocationPrefs, 'sharing' | 'visibleToFamily' | 'travelMode' | 'shareWith' | 'shareWithMemberIds' | 'showOnDisplay'>> & {
  /** Pause sharing for this many minutes (up to 7 days); 0 or null resumes. */
  pauseMinutes?: number | null;
  /** Add one person to the chosen people, or take one off. */
  chosen?: { id: ID; on: boolean };
  /** Who the app was acting for: refused if someone else is signed in by the time it arrives. */
  forMember?: ID;
};

/** GET /api/location/settings (signed-in members) · PUT (admins). */
export interface LocationAdminSettings {
  /** The longest a position is kept, in hours (1–168, default 24). */
  retentionHours: number;
}

/** POST /api/location body, sent by the phone. */
export interface LocationUpdate {
  latitude: number;
  longitude: number;
  accuracyM?: number;
  recordedAt?: IsoDateTime;
  /** Who the app was acting for: refused if someone else is signed in by the time it arrives. */
  forMember?: ID;
}

/** Last known whereabouts of a member who shares. */
export interface MemberLocation {
  memberId: ID;
  /** The saved place they are within, if any. */
  placeId: ID | null;
  /** "At School", "Near home (1.2 km)", "Out and about". */
  label: string;
  /** Only present for the member themself and for admins/adults. */
  latitude: number | null;
  longitude: number | null;
  recordedAt: IsoDateTime;
}

/** "When <member> arrives at/leaves <place>, remind them …" */
export interface PlaceReminder {
  id: ID;
  /** Who it is for; null = whoever gets there first. */
  memberId: ID | null;
  placeId: ID;
  trigger: 'arrive' | 'leave';
  text: string;
  /** Optional list to open (e.g. the shopping list when arriving at the supermarket). */
  listId: ID | null;
  /** False = fire once then deactivate. */
  repeat: boolean;
  active: boolean;
  lastFiredAt: IsoDateTime | null;
  createdBy: ID | null;
}
export type PlaceReminderInput = Partial<Pick<PlaceReminder, 'memberId' | 'listId' | 'repeat' | 'active'>> &
  Pick<PlaceReminder, 'placeId' | 'trigger' | 'text'>;

/** GET /api/geocode?q= */
export interface GeocodeResult {
  name: string; // "Larkmoor, England, United Kingdom"
  latitude: number;
  longitude: number;
  /** Demo mode only: a made-up place, not a real one. Absent on a real install. */
  simulated?: true;
}

/**
 * What a place search found, and if it found nothing, why. `GET /api/geocode/lookup?q=` always answers 200 with this
 * (apart from signing in), so the page can tell "nothing there" from "could not ask".
 * - ok: `results` has at least one place.
 * - no-match: the provider answered and knows nothing by that name.
 * - invalid: the words typed cannot be searched (too short or long, or a street address: only a town or postcode is ever sent).
 * - disabled: this server is not allowed to ask (provider off, not licensed here, or Northern Ireland postcodes).
 * - offline / timeout / throttled / unavailable: the provider could not be reached, was too slow, asked us to slow down, or failed.
 * Only `ok` and `no-match` are ever remembered; the rest are tried afresh next time.
 */
export type GeocodeStatus = 'ok' | 'no-match' | 'invalid' | 'disabled' | 'offline' | 'timeout' | 'throttled' | 'unavailable';
/** What kind of search it was: a full postcode, the outward half ("BS1"), or a place name. */
export type GeocodeKind = 'postcode' | 'outcode' | 'place';
export interface GeocodeOutcome {
  status: GeocodeStatus;
  results: GeocodeResult[];
  kind: GeocodeKind | null;
  /** A plain sentence for the person, in the app's own words. Empty when status is ok. */
  message: string;
  /** For `throttled`: roughly how long to wait. */
  retryAfterSeconds?: number;
}

/** GET /api/location/travel?eventId=&occurrenceStart= — estimate for the caller. */
export interface TravelEstimate {
  available: boolean;
  distanceKm: number | null;
  minutes: number | null;
  mode: TravelMode;
  /** When to set off to arrive 5 minutes early. */
  leaveAt: IsoDateTime | null;
}

/* ─────────────────────────── Renewals & bills ───────────────────────────── */

export type RenewalKind =
  | 'car-insurance'
  | 'home-insurance'
  | 'energy'
  | 'broadband'
  | 'mobile'
  | 'mot'
  | 'car-tax'
  | 'breakdown-cover'
  | 'pet-insurance'
  | 'life-insurance'
  | 'travel-insurance'
  | 'tv-licence'
  | 'boiler-service'
  | 'subscription'
  | 'passport'
  | 'other';

/** Something the household must renew, re-quote or review on a date. */
export interface Renewal {
  id: ID;
  kind: RenewalKind;
  /** "Car insurance — Ford Focus" */
  title: string;
  provider: string;
  /** The date it renews / expires / the fixed deal ends. */
  renewalDate: IsoDate;
  /** Months between renewals (12 = yearly, 1 = monthly); null = one-off. */
  repeatMonths: number | null;
  /** What it costs now, per `pricePeriod`. Null when unknown. */
  price: number | null;
  pricePeriod: 'year' | 'month';
  currency: string; // "GBP"
  autoRenews: boolean;
  /** Days before renewalDate to remind, e.g. [28, 7, 1]. Defaults depend on kind. */
  remindDaysBefore: number[];
  /** Who looks after it (gets the reminders). Empty = all adults. */
  memberIds: ID[];
  notes: string;
  archived: boolean;
  createdAt: IsoDateTime;
}
export type RenewalInput = Partial<
  Pick<Renewal, 'provider' | 'repeatMonths' | 'price' | 'pricePeriod' | 'currency' | 'autoRenews' | 'remindDaysBefore' | 'memberIds' | 'notes' | 'archived'>
> &
  Pick<Renewal, 'kind' | 'title' | 'renewalDate'>;

export type RenewalStage =
  /** Far off. */
  | 'ok'
  /** Inside the window where shopping around gets the best price. */
  | 'shop-around'
  /** Within a week. */
  | 'due-soon'
  /** Date has passed and it hasn't been marked renewed. */
  | 'overdue';

export interface RenewalHistoryEntry {
  id: ID;
  /** The renewal date that was completed. */
  date: IsoDate;
  provider: string;
  price: number | null;
  /** Saving against the previous price for the same period, when both are known (positive = cheaper). */
  saving: number | null;
  recordedAt: IsoDateTime;
}

/** What the API returns: the renewal plus computed guidance. */
export interface RenewalView extends Renewal {
  daysLeft: number;
  stage: RenewalStage;
  /** Plain advice for this kind at this stage: "Insurers usually quote cheapest 3–4 weeks before renewal — today is a good day to compare." */
  tip: string;
  /** Places to compare prices for this kind (comparison sites, official services). */
  compareLinks: { label: string; url: string }[];
  history: RenewalHistoryEntry[];
  /** Only in the answer to "renewed": the term named in `renewing` had been marked already, so nothing was saved. */
  alreadyRenewed?: boolean;
}

/** POST /api/renewals/:id/renewed body — "done it": records history and rolls the date forward by repeatMonths. */
export interface RenewedInput {
  provider?: string;
  price?: number | null;
  /** Override the next renewal date (otherwise renewalDate + repeatMonths; a one-off is archived). */
  nextRenewalDate?: IsoDate;
  /**
   * The renewal date on screen when "renewed" was pressed. When given and the renewal has already moved past
   * it (a double tap, two adults at once, a retry), nothing changes and the current state comes back.
   */
  renewing?: IsoDate;
}

/** The household's current energy deal, entered by hand from a bill. */
export interface EnergyTariff {
  supplier: string;
  tariffName: string;
  type: 'fixed' | 'variable';
  /** End of a fixed deal; null for variable. */
  fixedUntil: IsoDate | null;
  /** Pence per kWh / pence per day, including VAT. Null when the home has no gas (or no figure yet). */
  electricityUnitRate: number | null;
  electricityStandingCharge: number | null;
  gasUnitRate: number | null;
  gasStandingCharge: number | null;
  /** Yearly usage in kWh (from a bill). Null = use typical-household figures. */
  annualElectricityKwh: number | null;
  annualGasKwh: number | null;
  /** Total exit fees for leaving early, in pounds. */
  exitFee: number;
  updatedAt: IsoDateTime | null;
}
export type EnergyTariffInput = Partial<Omit<EnergyTariff, 'updatedAt'>>;

/** A tariff to compare against: the regulator's price cap, or a supplier's published tariff. */
export interface EnergyReference {
  id: string;
  /** "Ofgem price cap (Jan–Mar 2027)" / "Octopus Flexible" */
  name: string;
  source: 'price-cap' | 'supplier' | 'manual';
  electricityUnitRate: number;
  electricityStandingCharge: number;
  gasUnitRate: number | null;
  gasStandingCharge: number | null;
  /** Estimated yearly cost in pounds at the household's usage. */
  annualCost: number;
  /** currentAnnualCost − annualCost − exit fees (positive = cheaper than now). */
  saving: number;
  asOf: IsoDate | null;
  url: string | null;
  /** Price cap only: the last day of the cap period these figures are for. */
  periodTo?: IsoDate | null;
  /** Price cap only: the period has ended, so these are not today's figures. */
  stale?: boolean;
  /** Price cap only: typed-in figures for a period that has not begun, and its first day. Not compared with until then. */
  startsOn?: IsoDate;
  /** Price cap only: which region and payment type the figures are for ("Great Britain average, Direct Debit"). */
  basis?: string | null;
}

/** GET /api/energy/comparison */
export interface EnergyComparison {
  /** False until a tariff with at least electricity rates has been entered. */
  available: boolean;
  tariff: EnergyTariff | null;
  /** Estimated yearly cost of the current tariff, pounds. */
  currentAnnualCost: number | null;
  references: EnergyReference[];
  /** "stay" = nothing clearly better; "check" = worth comparing (deal ending soon or a reference is cheaper); "switch" = a reference beats it by a clear margin after exit fees. */
  verdict: 'stay' | 'check' | 'switch';
  /** One or two plain sentences explaining the verdict. */
  message: string;
  compareLinks: { label: string; url: string }[];
  checkedAt: IsoDateTime | null;
}

/* ───────────────────────────── Council bin days ─────────────────────────── */
/*
 * Bin days fetched automatically from the household's local council. Two kinds
 * of provider sit behind the same routes: `builtin` (written into Homewick, works
 * with nothing extra installed) and `helper` (the optional community-maintained
 * uk-bin-collection program, which covers ~350 councils). One connection per
 * household. Dates fetched for a bin are authoritative for as long as they
 * reach; see `Bin.fromCouncil`, `Bin.datesUntil` and `BinCollection.estimated`.
 */

/** Which boxes a council's lookup uses. When both `houseNumber` and `uprn` are set, either one is enough. */
export interface CouncilFields {
  postcode: boolean;
  houseNumber: boolean;
  uprn: boolean;
  /** The household pastes the web address of their own bin-day page (see `urlTemplate`). */
  url: boolean;
}

/** One council in the picker. GET /api/bins/council/councils */
export interface CouncilInfo {
  id: string;
  /** "Exampletown" */
  name: string;
  /** Other words people may search by: the long official name, areas it also covers. */
  aliases: string[];
  /** `builtin` works out of the box; `helper` needs the optional helper installed on the server. */
  provider: 'builtin' | 'helper';
  /** The address can be picked from a list after typing the postcode (POST /api/bins/council/addresses). */
  addressSearch: boolean;
  fields: CouncilFields;
  /** With `fields.url`: the shape of the address to paste, e.g. "https://…/property/XXXXXXXX". */
  urlTemplate: string | null;
  /** Needs the optional browser helper as well (`helper` councils only). */
  needsBrowser: boolean;
  /** The provider's own guidance for this council. Plain text with markdown-style [links](https://…). */
  note: string;
}

/** POST /api/bins/council/addresses → the addresses at a postcode (built-in councils with `addressSearch`). */
export interface CouncilAddressSearchInput {
  councilId: string;
  postcode: string;
}
export interface CouncilAddress {
  /** What identifies the address to the council (its UPRN). Goes into `uprn` when checking or saving. */
  id: string;
  /** "12 Example Road, Exampletown" */
  label: string;
}

/** One collection as the council lists it. `type` is the council's own name for the bin. */
export interface CouncilCollection {
  type: string;
  date: IsoDate;
}

export type CouncilFailureReason =
  /** This council needs the optional helper, which is not installed on the server. */
  | 'not_installed'
  /** The installed helper does not know this council (it is older than the list). */
  | 'unknown_council'
  /** This council needs the browser helper and none is configured. */
  | 'needs_browser'
  /** The browser helper is configured but could not be used. */
  | 'browser'
  | 'timeout'
  /** The council's website did not answer. */
  | 'site'
  /** The council's website answered in a way that was not understood (it has probably changed). */
  | 'changed'
  /** The address was not found or the details were not accepted. */
  | 'address'
  /** The lookup worked but listed no upcoming collections. */
  | 'no_dates'
  /** The council's website asked Homewick to slow down. */
  | 'rate_limit'
  /** Homewick Cloud limits the websites a household's server can reach, so this council can't be asked from here. */
  | 'restricted'
  /** The saved property can't be confidently identified under today's rules: nothing was asked, nothing was replaced. */
  | 'reconfirm';

export interface CouncilFailure {
  reason: CouncilFailureReason;
  /** Plain words, ready to show. */
  message: string;
  at: IsoDateTime;
}

/** The address details for a lookup. Only the boxes the council uses (`CouncilInfo.fields`) need filling in. */
export interface CouncilLookupInput {
  councilId: string;
  postcode?: string;
  houseNumber?: string;
  uprn?: string;
  url?: string;
  /** The label of the address picked from POST /api/bins/council/addresses, kept for display. */
  addressLabel?: string;
}

/** How one of the council's bins could become a Homewick bin: a tidy name, colour and icon, and an existing bin that looks like the same thing. */
export interface CouncilBinSuggestion {
  type: string;
  name: string;
  color: string;
  icon: string;
  matchBinId: ID | null;
}

/** POST /api/bins/council/check (nothing is saved). */
export type CouncilCheckResult =
  | { ok: true; collections: CouncilCollection[]; suggestions: CouncilBinSuggestion[] }
  | { ok: false; failure: CouncilFailure };

/** What to do with one of the council's bins. */
export type CouncilBinMappingInput =
  | { type: string; action: 'existing'; binId: ID }
  | { type: string; action: 'new'; name?: string; color?: string; icon?: string }
  | { type: string; action: 'ignore' };

/** PUT /api/bins/council */
export interface CouncilConnectionInput extends CouncilLookupInput {
  mappings?: CouncilBinMappingInput[];
  /** Make a new Homewick bin (name, colour and icon guessed) for every council bin that has no entry in `mappings`. */
  createMissing?: boolean;
}

export interface CouncilBinMapping {
  type: string;
  /** Null = the family chose to ignore this one. */
  binId: ID | null;
}

export interface CouncilConnection {
  councilId: string;
  councilName: string;
  provider: 'builtin' | 'helper';
  /** The address details as entered. Blank for children and wall displays. */
  postcode: string;
  houseNumber: string;
  uprn: string;
  url: string;
  addressLabel: string;
  mappings: CouncilBinMapping[];
  /** Council bins seen in the latest fetch that nobody has decided about yet. */
  unmappedTypes: string[];
  /** Upcoming collections from the latest successful fetch, soonest first. */
  collections: CouncilCollection[];
  /** Last successful fetch. */
  lastFetchedAt: IsoDateTime | null;
  lastAttemptAt: IsoDateTime | null;
  /** Set while the most recent attempt failed; the last known dates stay in use. */
  lastError: CouncilFailure | null;
  consecutiveFailures: number;
  nextRefreshAt: IsoDateTime | null;
}

/** GET /api/bins/council */
export interface CouncilBinsStatus {
  /** How many councils work with nothing extra installed. */
  builtinCouncils: number;
  /** The optional helper program. Only `provider: 'helper'` councils need it. */
  helper: {
    available: boolean;
    version: string | null;
    /** A browser helper is configured for the councils that need one. */
    browser: boolean;
    /** How many councils the helper covers. */
    councils: number;
  };
  connection: CouncilConnection | null;
}

/** DELETE /api/bins/council[?keep=1|0] */
export interface CouncilDisconnectResult {
  ok: true;
  /** Bins that stay, with the dates already fetched as one-off dates until they run out. */
  kept: number;
  /** Bins removed because they had no repeat schedule of their own (only with keep=0). */
  removed: number;
  /** Kept bins with no repeat schedule: they go quiet after their last known date unless one is added. */
  needSchedule: Pick<Bin, 'id' | 'name'>[];
}

/* ───────────────────────────── Household modules ──────────────────────────── */
// Each of these has its own file so that modules can evolve their contracts independently.
export * from './council.js';
export * from './household.js';
export * from './admin.js';
export * from './attachments.js';
export * from './occasions.js';
export * from './pets.js';
export * from './medicines.js';
export * from './trips.js';
export * from './house.js';
export * from './moving.js';
export * from './money.js';
export * from './vehicles.js';
export * from './providers.js';
export * from './meals.js';
export * from './smarthome.js';
export * from './discover.js';
export * from './brand.js';
export * from './palettes.js';
export * from './a11y.js';
export * from './offline.js';
export * from './widgets.js';
export * from './seasons.js';
export * from './ember.js';
export * from './ember-disclaimer.js';
export * from './licence.js';
export * from './planner.js';
export * from './integrations.js';
