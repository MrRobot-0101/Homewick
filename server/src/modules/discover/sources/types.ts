/**
 * Discover sources: ONE adapter interface for event sources and offer sources.
 * ==========================================================================
 *
 * Adding a source is one file plus one registry line:
 *
 *   1. Write `sources/<kind>/<id>.ts` exporting a `SourceAdapter` (see `sources/events/icsfeeds.ts`
 *      for a worked example of an events source, `SourceAdapter<SourcedEvent>`). Offer sources are
 *      `SourceAdapter<SourcedOffer>` with `kind: 'offers'` (the offers area defines `SourcedOffer`).
 *   2. Add it to the list in `sources/registry.ts` (events) or `sources/offers/index.ts` (offers).
 *
 * The framework (`runner.ts`, `state.ts`, `routes.ts`) then gives the source, with no more code:
 *   - scheduling: every `SYNC_INTERVAL_MINUTES` (6 h) or the adapter's `minIntervalMinutes` if longer, one source
 *     at a time, from the `discover-sources` job (paused while the Discover area is switched off);
 *   - retry with exponential back-off after a failure (15 min, 30 min, 1 h … capped at the sync interval),
 *     and a longer wait on HTTP 429 / Retry-After; a daily call cap (`dailyCallLimit`) if the API has one;
 *   - per-source state: enabled/disabled, last success, last error, consecutive failures, back-off,
 *     next run, API calls today and in total, items found, duplicates removed, the last 20 runs;
 *   - integration health (`app.services.health.report('discover-<id>', …)`) on every success and failure,
 *     with `verified` taken from the adapter;
 *   - the admin page and routes: list, enable/disable, enter a key (masked, never sent back), "Sync now";
 *   - a cursor (ETag, Last-Modified or anything the adapter wants) kept between runs for incremental fetches.
 *
 * What the adapter does: fetch, parse and map. Nothing else. It must:
 *   - use `ctx.fetch` for EVERY request (SSRF guard, size and time limits, honest User-Agent, polite delay,
 *     and the API-call count all come from it). Never call global `fetch`.
 *   - return only what the source really says. No invented events, offers, prices or dates; no AI.
 *     Leave a field null/absent when the source does not give it.
 *   - throw on failure (`SourceError` for a clear message; `ctx.fetch` already throws `HttpStatusError`).
 *     Partial results are fine: return what was read and set `complete: false`.
 *   - set `complete: true` only when the result is the source's FULL listing for the window. The events
 *     ingest uses complete runs to notice events that disappeared (possible cancellations); an incomplete
 *     run never marks anything as gone.
 *   - never log or return the API key (it is in `ctx.key`; put it in a header or query string only).
 *
 * Kinds and ingest. The runner hands each successful result to the ingest registered for the adapter's
 * kind (`runner.setIngest(kind, fn)`): events → `events/ingest.ts` (normalise, categorise, de-duplicate,
 * cancellation detection); offers → the offers area's ingest. An ingest returns `IngestResult` counts,
 * which the runner stores for the admin page.
 *
 * Testing an adapter: call `adapter.fetch(ctx)` with `testContext({ fetch: fixtureFetch({...}) })` from
 * `sources/testing.ts`, using real responses saved as dated fixtures in `sources/fixtures/`.
 */

import type { DiscoverSourceKind, DiscoverSourceMethod, IsoDate, LocalEventStatus } from '@homewick/shared';

/** Minutes between scheduled collections for every source (a source may ask for longer). */
export const SYNC_INTERVAL_MINUTES = 6 * 60;
/** How far ahead sources are asked for: twelve months. */
export const WINDOW_MONTHS = 12;

export interface SourceFetchOptions {
  /** Default 'application/json, text/html;q=0.9, *\/*;q=0.8'. */
  accept?: string;
  /** Extra headers (API key header, etc.). `user-agent` is always Homewick's own. */
  headers?: Record<string, string>;
  /** Conditional GET: send `If-None-Match` / `If-Modified-Since`. A 304 comes back as `status: 304`. */
  etag?: string | null;
  lastModified?: string | null;
  /** Default 3 MB. */
  maxBytes?: number;
  /** Default 20 s. */
  timeoutMs?: number;
}

export interface SourceResponse {
  status: number;
  text: string;
  finalUrl: string;
  contentType: string;
  etag: string | null;
  lastModified: string | null;
}

/** The only way an adapter reaches the internet. Counts each call; waits `minRequestGapMs` between calls. */
export type SourceFetch = (url: string, opts?: SourceFetchOptions) => Promise<SourceResponse>;

export interface SourceContext {
  fetch: SourceFetch;
  /** Where "near" means: the household's Discover home (Settings location by default). Null when unset. */
  home: { latitude: number; longitude: number; label: string } | null;
  radiusKm: number;
  /** Preferred towns and areas (may be empty = everywhere in range). */
  areas: string[];
  /** Household timezone (Europe/London). */
  timezone: string;
  /** The collection window: today to +12 months, household-local dates, inclusive. */
  window: { from: IsoDate; to: IsoDate; fromUtc: Date; toUtc: Date };
  /** What the adapter returned as `cursor` last time (an ETag, a timestamp, JSON…), or null. */
  cursor: string | null;
  /** The API key when `needsKey` is set (never log it). */
  key: string | null;
  /** The admin's lines for `configSpec` (feed URLs, organiser ids…), trimmed and non-empty. [] when none. */
  config: string[];
  now: Date;
  /** Logs without request URLs (they may carry keys). */
  log: (message: string, detail?: Record<string, unknown>) => void;
}

export interface SourceResult<TItem> {
  items: TItem[];
  /** Calls made. Optional: `ctx.fetch` counts them for you; set it only if you made calls another way. */
  apiCalls?: number;
  /** Nothing changed since the cursor (e.g. HTTP 304): the stored items stay as they are. */
  notModified?: boolean;
  /** Stored and handed back as `ctx.cursor` next time. Undefined = keep the old cursor; null = clear it. */
  cursor?: string | null;
  /** The items are the source's complete listing for the window (see the notes above). */
  complete?: boolean;
  /** A note for the admin page ("3 pages read; 12 events had no date and were skipped"). */
  note?: string;
  /** Set when the source was asked only for this circle: a listing outside it cannot be expected back. */
  area?: SourceArea;
}

export interface SourceArea {
  latitude: number;
  longitude: number;
  radiusKm: number;
}

export interface SourceKeySpec {
  /**
   * Where the key lives. A name in `settings.integrations` (e.g. 'ticketmasterApiKey') is read from there;
   * any other name is stored by Discover itself (`discover_sources.secret`), entered on the admin page.
   */
  setting: string;
  label: string;
  /** Where to get one, plainly ("Free key from https://www.skiddle.com/api/join.php"). */
  help: string;
}

export interface SourceConfigSpec {
  /** "Feed addresses (one per line)". */
  label: string;
  help: string;
  placeholder?: string;
  /** Most lines accepted. Default 20. */
  maxLines?: number;
  /** Each line must be an http(s) URL. */
  urls?: boolean;
  /** The source has nothing to do until at least one line is entered. */
  required?: boolean;
}

export interface SourceAdapter<TItem = unknown> {
  /** Stable, lowercase, url-safe: 'ticketmaster', 'skiddle'. Never change it once shipped. */
  id: string;
  label: string;
  kind: DiscoverSourceKind;
  method: DiscoverSourceMethod;
  homepage: string;
  /** What the terms and robots.txt say, and when it was checked ("robots.txt allows /events (checked 2026-12-07)"). */
  terms: string;
  needsKey?: SourceKeySpec;
  /** Lines an admin enters on the admin page (e.g. community ICS/RSS feed URLs). Passed as `ctx.config`. */
  configSpec?: SourceConfigSpec;
  /**
   * Set by the server operator instead (licensed feeds: the Skiddle affiliate feeds, Awin): the key and lines
   * come from the server environment (core/config.ts `providers`) and are passed as `ctx.key` / `ctx.config`.
   * Never shown on the admin page or sent to the browser.
   */
  operator?: (p: import('../../../core/config.js').ProviderConfig) => { key?: string | null; lines?: string[] };
  /** Never run more often than this, whatever the schedule or an admin's "Sync now" (minimum 5). */
  minIntervalMinutes: number;
  /** Polite gap between this source's requests within one run. Default 1000 ms. */
  minRequestGapMs?: number;
  /** A documented daily quota (Ticketmaster: 5000). The runner stops at 90% of it. */
  dailyCallLimit?: number;
  enabledByDefault: boolean;
  /** Has this adapter been run against the real service (not only fixtures)? Shown honestly in health. */
  verified: boolean;
  /** Ranking when the same event comes from several sources: higher wins for the canonical fields. */
  priority?: number;
  /**
   * For a source whose lines are addresses: which stored listings (by their id) still belong to one of them. The rest
   * are removed when the lines are saved and at each run.
   */
  stillListed?: (config: string[]) => (sourceEventId: string) => boolean;
  fetch(ctx: SourceContext): Promise<SourceResult<TItem>>;
}

/** A failure with a message fit for the admin page. */
export class SourceError extends Error {
  constructor(
    message: string,
    /** Retry no sooner than this many minutes (e.g. the site asked us to slow down). */
    readonly retryAfterMinutes?: number,
  ) {
    super(message);
    this.name = 'SourceError';
  }
}

/** What an ingest reports back to the runner for one successful run. */
export interface IngestResult {
  /** Items handed in. */
  found: number;
  added: number;
  updated: number;
  unchanged: number;
  /** Newly marked cancelled or postponed (status fields, title markers, or gone from two complete runs). */
  cancelled: number;
  /** Items merged into an existing item from another source in this run. */
  duplicatesRemoved: number;
}

export interface IngestMeta {
  sourceId: string;
  label: string;
  priority: number;
  complete: boolean;
  notModified: boolean;
  at: Date;
  window: SourceContext['window'];
  /**
   * The items are exactly what this source may still show: any stored listing of the source not among them is
   * removed at once (not counted as missing). For the Cloud regional catalogue, whose items may only be kept for as
   * long as the catalogue's provider allows.
   */
  exact?: boolean;
  /** The circle the source was asked for, when it was: see `SourceResult.area`. */
  area?: SourceArea;
}

/** May take its time: the runner waits, and runs nothing else from any source until it is done. */
export type Ingest<TItem = unknown> = (items: TItem[], meta: IngestMeta) => IngestResult | Promise<IngestResult>;

/* ──────────────────────────── The events item ─────────────────────────── */

/**
 * One event as a source describes it. Times:
 *   - all-day: `start` (and `end`, inclusive last day) are IsoDate "YYYY-MM-DD";
 *   - timed: either local wall-clock "YYYY-MM-DDTHH:mm" (in `timezone`, default the household's) or an
 *     instant with an offset/Z ("2026-12-12T19:30:00Z"). Prefer what the source actually gives.
 */
export interface SourcedEvent {
  /** Stable id within the source (their event id, or the event page URL). */
  sourceEventId: string;
  title: string;
  description?: string | null;
  allDay: boolean;
  start: string;
  end?: string | null;
  timezone?: string | null;
  venue?: string | null;
  address?: string | null;
  town?: string | null;
  postcode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /** Official event page on the source. */
  url: string;
  bookingUrl?: string | null;
  /** Only when the source's terms let us show it; otherwise leave it out. */
  imageUrl?: string | null;
  priceMin?: number | null;
  priceMax?: number | null;
  currency?: string | null;
  /** The source says it is free (or a price of 0). */
  free?: boolean | null;
  priceText?: string | null;
  status?: LocalEventStatus | null;
  /** The source's own labels (genre, type, tags): used for categorising. */
  tags?: string[];
  organiser?: string | null;
  /** When the source says it last changed the event. */
  updatedAt?: string | null;
  /** Youngest age the source says it is for (18 for "adults only"), only when the source says so. */
  ageMin?: number | null;
  /* Dated classes and sessions only (the regional catalogue). */
  session?: boolean;
  publisherCredit?: { name: string; url: string; licenceUrl: string };
  /** Every start time that day, "HH:mm" household-local. */
  times?: string[];
}

export type EventSourceAdapter = SourceAdapter<SourcedEvent> & { kind: 'events' };
