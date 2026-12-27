import type { ProxyTrust } from './proxy.js';
import type Database from 'better-sqlite3';
import type { NotificationAbout } from './notification-subjects.js';
import type { FastifyInstance } from 'fastify';
import type {
  SavedKeyId,
  AppNotification,
  Briefing,
  ListWithItems,
  RenewalView,
  MemberLocation,
  BinCollection,
  ChoreOccurrence,
  Deal,
  EventOccurrence,
  GeocodeOutcome,
  GeocodeResult,
  Holiday,
  HouseholdSettings,
  ID,
  IsoDate,
  Member,
  NearbyEvent,
  NotificationPrefs,
  SessionRole,
  SettingsPatch,
  Topic,
  WeatherForecast,
  SearchHit,
  Visibility,
  IntegrationStatus,
} from '@homewick/shared';
import type { FastifyRequest } from 'fastify';
import type { Config } from './config.js';
import type { Registry } from './registry.js';

export interface Migration {
  /** Globally unique and never changed once shipped, e.g. "events-001-init". */
  id: string;
  sql: string;
}

/** A feature module: owns its tables, routes and background jobs. */
export interface HomewickModule {
  name: string;
  migrations?: Migration[];
  register(app: FastifyInstance): Promise<void> | void;
}

export interface AuthContext {
  sessionId: string;
  role: SessionRole;
  /** Null for display sessions. */
  memberId: ID | null;
}

/**
 * Cross-module services. A module assigns its entry inside `register()`;
 * consumers must read `app.services.x` lazily (inside handlers/jobs, never at
 * register time) and tolerate it being undefined.
 */
export interface Services extends PlatformServices {
  /**
   * Family members. When an admin removes someone, every area that names people (travellers, who walks
   * the dog, who a present is for) is told here and tidies its own records. (Set by core auth.)
   */
  members?: {
    onRemoved(listener: (memberId: ID) => void): void;
    /**
     * Runs just before the member's row is deleted (and with it anything that cascades, such as linked
     * accounts), so a listener can still read it: for example to revoke a Google token. A listener that
     * throws or rejects is logged and cannot stop the removal; a returned promise is not waited for.
     */
    beforeRemoved?(listener: (memberId: ID) => void | Promise<unknown>): void;
    /** Called after someone's role changed (the new role is saved), for areas whose rules depend on who is a child. */
    onRoleChanged?(listener: (memberId: ID, change: { from: Member['role']; to: Member['role'] }) => void): void;
    /** A child now who was a grown-up here first and used Homewick as one: only they keep a grown-up's own say. */
    isFormerGrownUp?(memberId: ID): boolean;
    /** When a child now was a grown-up ('' = from the start): what they made themselves then stays private to them. */
    grownUpTimes?(memberId: ID): { since: string; until: string }[];
    /** A grown-up now, who has been one here (or in the family) for 7 days or more. */
    settledGrownUp?(memberId: ID): boolean;
  };
  events?: {
    /** Expanded occurrences overlapping [from, to]. Accepts IsoDate or IsoDateTime bounds. */
    occurrences(from: string, to: string): EventOccurrence[];
  };
  /**
   * For records that have been put on the family calendar ("Add to calendar" on a trip, a vet
   * appointment, a date night). The record keeps the event's id; this keeps the two honest.
   * (Set by the calendar module.)
   */
  calendar?: {
    /** Is there still a calendar event with this id? */
    eventExists(eventId: ID): boolean;
    /** Be told when someone deletes an event from the calendar, so a record can drop its link to it. */
    onEventDeleted(listener: (eventId: ID) => void): void;
  };
  chores?: {
    schedule(from: IsoDate, to: IsoDate): ChoreOccurrence[];
  };
  bins?: {
    /** Collections from today (household-local) for the next `days` days, soonest first. */
    upcoming(days: number): BinCollection[];
  };
  holidays?: {
    between(from: IsoDate, to: IsoDate): Promise<Holiday[]>;
    /** Bank holidays (this household's region) from the saved copy only, no fetching: [] when there is no data or the household is not in the UK. */
    bankHolidaysSaved?(from: IsoDate, to: IsoDate): { date: IsoDate; name: string }[];
    /** The last day the saved copy can speak for; null when there is none. Outside the UK there are none to wait for: always. */
    bankHolidaysKnownTo?(): IsoDate | null;
  };
  weather?: {
    forecast(): Promise<WeatherForecast>;
  };
  geocode?: {
    /** Place-name / postcode search. Resolves [] on failure. */
    search(query: string): Promise<GeocodeResult[]>;
    /** The same search, saying why when it found nothing. */
    lookup?(query: string): Promise<GeocodeOutcome>;
  };
  discover?: {
    nearbyEvents(from: IsoDate, to: IsoDate): Promise<NearbyEvent[]>;
    deals(): Promise<Deal[]>;
  };
  location?: {
    /** Last known location of a sharing member, or null. */
    lastKnown(memberId: ID): MemberLocation | null;
    /** Estimated travel for a member to a free-text location / saved place name. Null when unknown. */
    travelMinutes(memberId: ID, destination: string): Promise<number | null>;
    /** The place reminders as this grown-up is shown them: when one fired only where they may know that. */
    remindersFor?(viewerId: ID): { id: ID; lastFiredAt: string | null; active: boolean }[];
  };
  lists?: {
    all(): ListWithItems[];
  };
  assistant?: {
    /** Latest briefing for a member (null = household briefing). */
    latestBriefing(memberId: ID | null): Briefing | null;
  };
  attachments?: {
    /** Delete every file attached to a record (call when the record itself is deleted). Returns how many went. */
    removeFor(ownerType: string, ownerId: ID): number;
    /** How many files are attached to a record. */
    count(ownerType: string, ownerId: ID): number;
    /**
     * Record-level access for one owner type ("occasions.gift"), or every type starting with a prefix that
     * ends in "." ("money."): return false and the
     * files behave as if they did not exist for that viewer (lists, counts, download, upload, rename, delete).
     * For records that are private to some people — the attachments module itself only knows adults-only prefixes.
     * `access` is 'read' for looking and 'write' for adding, renaming or removing a file; return false for
     * 'write' to make a record's files read-only for that viewer.
     * Children can never change files unless `childrenMayChange` is set AND the check allows it for the
     * record (their own bucket-list photo, say); grown-ups can change the files of anything they can see.
     * `onlyFor` names the only people a record belongs to, when it is private to some (a private expense);
     * null otherwise. Activity and Recently deleted keep a line about its files to those people.
     * `checkEarlierLines` asks `check` again when a child reads the activity log, so that lines already written about
     * a record's files are shown only while the child may see them.
     * `recordSeenBy` says who may see the record itself, where its files are for fewer people than that: lines about
     * the files are hidden from those the record is kept from, and otherwise name who may see the files.
     * Optional so that tests can stub this service; call it as `app.services.attachments?.guard?.(…)`.
     */
    guard?(
      prefix: string,
      check: (ownerType: string, ownerId: ID, viewer: { role: SessionRole; memberId: ID | null }, access: 'read' | 'write') => boolean,
      opts?: {
        checkEarlierLines?: boolean;
        childrenMayChange?: boolean;
        onlyFor?: (ownerType: string, ownerId: ID) => ID[] | null;
        recordSeenBy?: (ownerType: string, ownerId: ID, viewer: { role: SessionRole; memberId: ID | null }) => boolean;
      },
    ): void;
  };
  energy?: {
    /** What the household pays for electricity, pence per kWh including VAT; null until a tariff has been entered. (Set by the renewals module.) */
    electricityUnitRate(): number | null;
    /** The same for gas; null when there is no gas or no figure. */
    gasUnitRate(): number | null;
  };
  smarthome?: {
    /** True when Home Assistant is set up and currently reachable. */
    connected(): boolean;
    /** Latest known state of a Home Assistant entity, from the live cache; null when unknown or not connected. */
    state(entityId: string): { state: string; attributes: Record<string, unknown>; lastChanged: string | null } | null;
  };
  money?: {
    /**
     * The family's own regular payments that are still running, by name: who gets paid. Never a private
     * one. For lists of providers (the moving-house change-of-address list); no amounts. (Set by the money module.)
     */
    payees(): { id: ID; name: string; kind: string; url: string }[];
  };
  renewals?: {
    /**
     * Active renewals due within `days` (overdue ones included), soonest first.
     * With `memberId`, only those that member looks after (or that all adults share).
     */
    upcoming(days: number, memberId?: ID | null): RenewalView[];
    /** The same bill was renewed in another area: roll the matching renewal on too (see `RenewedElsewhere`). */
    followRenewal?(e: RenewedElsewhere): boolean;
  };
  /** Vehicles: a renewal of the same bill (car insurance, MOT, tax, breakdown cover) moves the car's date on. */
  vehicles?: { followRenewal(e: RenewedElsewhere): boolean };
  /** Our home: a renewal of the boiler service moves the upkeep job on. */
  house?: { followRenewal(e: RenewedElsewhere): boolean };
  notify?: {
    /**
     * Store an in-app notification and push it to subscribed devices.
     * `memberIds` omitted/empty = everyone. `dedupeKey` makes the call idempotent.
     */
    send(input: {
      kind: AppNotification['kind'];
      title: string;
      body: string;
      url: string;
      memberIds?: ID[];
      /** Member who caused it; they are not notified. */
      exceptMemberId?: ID | null;
      dedupeKey?: string;
      /**
       * Which NotificationPrefs switch gates this for each recipient. Defaults by kind:
       * event→eventReminders, bin→binReminders, chore→choreReminders, list→listChanges, digest→dailyDigest, system→always.
       */
      pref?: keyof NotificationPrefs;
      /**
       * The thing this is about, so the notification can offer a button and can disappear once the thing is dealt with
       * in any other way. The type must have a handler (core/notification-subjects.ts). A newer notification about
       * the same thing replaces an older one still waiting.
       */
      about?: NotificationAbout;
      /** After this it is out of date: devices take it down when they next can. ISO instant. */
      expiresAt?: string;
    }): Promise<void>;
  };
}

/**
 * One real-world bill kept in two areas — car insurance in Vehicles and in Renewals, the boiler service in
 * Our home and in Renewals — is the same bill when it has the same `subject` (the word Money uses to show it
 * once) and falls due on about the same day. When one is renewed, the area that renewed it tells the
 * others, which move their copy on to the same next date, so neither keeps nagging nor double-counts.
 * The other copy follows only when exactly one record matches (`hint`, a car's name, picks between two).
 * Returns whether something followed.
 */
export interface RenewedElsewhere {
  subject: string;
  /** The date that was due, before renewing. */
  from: IsoDate;
  /** The next date it is due. */
  to: IsoDate;
  /** What it costs a year now, when that was given. */
  price: number | null;
  hint?: string;
  /** The dates of the other records of this subject in the area where it was renewed. */
  otherDates?: IsoDate[];
  /** The names of the family's cars, when the area where it was renewed knows them. */
  cars?: string[];
}

/** Who did something: a request (its signed-in member or wall display), or stated outright (jobs, Homewick itself). */
export type Actor = FastifyRequest | { memberId: ID | null; viaDisplay?: boolean };

/**
 * Platform services. Core creates these before modules register, but modules call them with `?.`
 * (`app.services.activity?.record(…)`) so tests that build a bare app keep working.
 */
export interface PlatformServices {
  /** The household activity log. Write a line for meaningful changes; never put secrets in `summary`/`changes`. */
  activity?: {
    record(
      entry: {
        module: string;
        /** 'created' | 'updated' | 'deleted' | 'restored' | 'completed' | … */
        action: string;
        recordType: string;
        recordId: ID | null;
        /** Plain words, safe for everyone the visibility allows: "Kate marked the boiler service done". */
        summary: string;
        /** Before/after, already turned into display-safe text. Leave sensitive fields out. */
        changes?: { field: string; from: string | null; to: string | null }[];
        url?: string | null;
        actor: Actor;
      } & Visibility,
    ): void;
    /**
     * A record has been made more private: the lines already written about it (by record id, or by the page they link
     * to) are shown to nobody that `to` leaves out. Only ever narrows who sees a line.
     */
    restrict?(about: { module: string; recordIds?: ID[]; url?: string }, to: Visibility): void;
    /** One more say on stored lines of a record type, asked each time the log is read. Only ever leaves lines out. */
    screen?(recordType: string, check: (viewer: { role: SessionRole; memberId: ID | null }, recordId: ID | null, at: string) => boolean): void;
  };
  /** Recently deleted: keep a deleted record for a while so it can be put back. */
  trash?: {
    /** Register how to put a record type back (re-insert from the snapshot) and how to finally remove it. */
    handler(
      recordType: string,
      h: {
        module: string;
        restore(snapshot: unknown, by: { role: SessionRole; memberId: ID | null }): void | Promise<void>;
        /** Final clean-up when the item is purged (files, say). Rows are already gone. */
        purge?(snapshot: unknown): void | Promise<void>;
        /**
         * For an area whose audience can change: who may see the item as things stand now. Asked on top of who
         * could when it was deleted, so it only narrows (but see `membersNowDecide`). Null: no further limit.
         */
        membersNow?(snapshot: unknown): ID[] | null;
        /** `membersNow` takes the place of the people named when it was deleted, instead of narrowing them. */
        membersNowDecide?: boolean;
        /** What the activity log calls the item when it is put back, where the title says more than the log may. */
        logName?(snapshot: unknown): string;
      },
    ): void;
    /**
     * Call right after deleting. `snapshot` must hold everything `restore` needs (child rows included).
     * Returns the Recently deleted item's id (for an Undo button), or null if it could not be kept.
     */
    put(
      item: {
        recordType: string;
        recordId: ID;
        title: string;
        snapshot: unknown;
        actor: Actor;
        /** Children who can see it may put it back too (their own list, say). Default: grown-ups only. */
        childrenMayRestore?: boolean;
      } & Visibility,
    ): ID | null;
    /**
     * Go through what is waiting of one record type, for a privacy deletion. `change` answers null to remove
     * an item for good, a new snapshot to keep instead, or undefined to leave it.
     */
    forget?(recordType: string, change: (snapshot: unknown) => unknown): Promise<void>;
  };
  /** Household-wide search. A provider filters by its own rules; core then applies each hit's Visibility. */
  search?: {
    provider(module: string, fn: (q: string, viewer: { role: SessionRole; memberId: ID | null }) => SearchHit[] | Promise<SearchHit[]>): void;
  };
  /** Integration health for the admin overview. Call on every success and failure of an outside service. */
  health?: {
    /** Say when a name is worth listing: its feature is switched on and set up here, now. A name nobody vouches for is never listed. */
    applies?(name: string, inUse: () => boolean): void;
    /** `name` is stable ("homeassistant", "dvla", "gcal", "octopus", "council-bins", "anthropic", "push", …). */
    report(
      name: string,
      s: { label?: string; status: IntegrationStatus; message?: string | null; ok?: boolean; verified?: boolean; detail?: Record<string, string | number | boolean | null> },
    ): void;
  };
}

export interface SettingsStore {
  /** Full settings including secrets (server-side use). */
  get(): HouseholdSettings;
  patch(patch: SettingsPatch): HouseholdSettings;
  /** Service keys saved in the app by an earlier version (never the keys themselves). */
  savedKeys(): SavedKeyId[];
}

export interface Bus {
  /** Tell every connected client that data under `topic` changed. */
  publish(topic: Topic): void;
  /**
   * Close the live streams of these sessions: they were signed out, their device was revoked, or what they may see
   * changed (a stream keeps the role and areas it started with; the page opens a new one with today's).
   */
  drop?(sessionIds: string[]): void;
  /** Hear every topic inside the server, straight after it is announced. Keep it quick. Returns a function that stops it. */
  watch(fn: (topic: Topic) => void): () => void;
}

export interface Scheduler {
  /** Run `fn` every `ms`. No-op when jobs are disabled (tests). Errors are logged, never thrown. */
  /**
   * Run `fn` every `ms`. A job named "<area>-…" (e.g. "vehicles-prices") is skipped while that area is
   * switched off, so a resting area makes no calls to outside services; pass `runWhenOff` for a job
   * that must keep running to wind things down.
   */
  every(name: string, ms: number, fn: () => unknown | Promise<unknown>, opts?: { runAtStart?: boolean; runWhenOff?: boolean }): void;
}

declare module 'fastify' {
  interface FastifyInstance {
    config: Config;
    /** Which reverse proxies' X-Forwarded-* headers are believed (HOMEWICK_TRUST_PROXY, core/proxy.ts). */
    proxyTrust: ProxyTrust;
    db: Database.Database;
    bus: Bus;
    settings: SettingsStore;
    scheduler: Scheduler;
    services: Services;
    /** Household registry: modules report costs and upcoming dated items here. See core/registry.ts. */
    registry: Registry;
    /** Every API route (method and URL pattern), for the licensing route audit test. */
    routeTable: readonly { method: string; url: string }[];
    /** Every background job name, for the same audit. */
    jobTable: readonly string[];
    /** False when the household has switched this area off (Settings → Areas of Homewick). Unknown names are always on. */
    moduleEnabled(key: string): boolean;
    /** Editions and Plus capabilities (core/licensing). */
    entitlements: import('./licensing/service.js').EntitlementService;
    /** Third-party data providers: licence gating and admin switches (core/providers). Ask before any outbound request. */
    providers: import('./providers/service.js').ProviderService;
    /** Look up a member (throws 404 when missing). */
    getMember(id: ID): Member;
    listMembers(): Member[];
  }
  interface FastifyRequest {
    /** Set for every authenticated request; null on public routes without a session. */
    auth: AuthContext | null;
    /** A grown-up's session that is still waiting for its PIN to be checked or replaced: show nothing private. */
    homewickPinUpdate: boolean;
  }
  interface FastifyContextConfig {
    /** No session required. */
    public?: boolean;
    /** Answers even while its area is switched off (seeing and ending what still depends on it). */
    whileOff?: boolean;
    /** Admin members only. */
    admin?: boolean;
    /** Admins and adults only (no children, no displays). */
    adult?: boolean;
    /** Allow wall-display sessions to call this non-GET route (ticking items off on a touch display). */
    displayWritable?: boolean;
    /** Asked by a device in the background: it does not count as using the session. */
    passive?: boolean;
  }
}
