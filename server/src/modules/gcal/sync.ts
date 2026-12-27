/**
 * The sync engine: keeps linked Google calendars and Homewick in step.
 *
 * Pull (Google → Homewick). The first listing of a calendar is the import: every
 * event from `importPastMonths` back to `importFutureMonths` ahead (3 and 12
 * unless the member changes them). After that `events.list` with the calendar's
 * sync token returns what changed since last time, wherever it is in time
 * (410 = token too old → list the window again and reconcile). Re-running the
 * import ("Import again") lists the window once more and goes through the same
 * matching, so it never doubles anything. Each change is written straight through the calendar module's
 * store, which does NOT announce it — so nothing that came from Google is ever
 * sent back to Google (no echo).
 *
 * Push (Homewick → Google) happens ONLY when the member has switched on "Also
 * send Homewick changes to Google" (`gcal_accounts.send_to_google`, off by
 * default) AND the calendar is set to "both ways". Without it every linked
 * calendar is read into Homewick only and its events are read-only there, so no
 * edit is ever silently kept from Google. With it, the calendar module announces every edit a person
 * makes. Each affected `gcal_event_links` row is marked `pending`; a single
 * background worker sends them (insert / patch / delete), retrying with
 * backoff when Google is busy or unreachable. The HTTP response of the edit
 * never waits for Google.
 *
 * How an event is represented
 *  - from a two-way calendar: an ordinary `source: "local"` Homewick event plus a
 *    mapping row (origin "google");
 *  - from an import-only calendar: `source: "feed"`, `feedId: null` — read-only
 *    in Homewick through the same check that protects subscribed calendars;
 *  - made in Homewick and sent to Google: the Homewick event plus a mapping row per
 *    Google calendar it was sent to (origin "hearth").
 *
 * Which Homewick events go to Google
 *  - an event that came from Google stays on the calendar it came from;
 *  - an event made in Homewick goes to the push-target calendar of every
 *    connected member it names (and, for calendars with "whole-family events"
 *    switched on, when it names nobody);
 *  - an occurrence split off a repeating series follows its series.
 *
 * Duplicates. A Google event already known through another linked calendar or
 * account (same calendar id + event id, or the same iCalUID — an invitation
 * both parents hold) is attached to the existing Homewick event as a "mirror"
 * row: followed, never written to. Events Homewick created carry
 * `extendedProperties.private.homewickId` (`hearthId` before 0.8.7, still read) and a signature (mark.ts), and
 * events from Google keep their iCalUID as the Homewick event's `uid`, so reconnecting an account re-attaches
 * instead of duplicating. An id without a good signature is only believed when the rest of the event matches too.
 *
 * Conflicts: last writer wins. When an event was changed on both sides
 * between two syncs, Google's `updated` is compared with Homewick's `updatedAt`
 * and the newer change replaces the other, whole. A deletion at Google wins over an
 * unsent Homewick edit; an unsent Homewick deletion loses to a newer Google edit
 * (the event comes back) and wins over an older one. A change at Google to
 * fields Homewick does not carry (guests, colour) is not a clash. Every clash is
 * written to `gcal_conflicts` (which version was kept) and shown to the member
 * in Settings → Calendars until they dismiss it. Conflicts can only happen
 * while sending to Google is on.
 *
 * Repeating events. See mapping.ts for rules. A changed single occurrence at
 * Google (an "exception") becomes a detached one-off Homewick event tied to its
 * series (`seriesId`/`seriesStart`) with that date excluded from the series; a
 * cancelled occurrence becomes an excluded date. "Just this one" edits made in
 * Homewick reach Google as an excluded date on the series plus a separate
 * one-off event on the same calendar.
 *
 * Deleting and putting back. When someone deletes a Google-linked event in
 * Homewick, its ties to Google are moved to `gcal_deleted_links` rather than
 * forgotten. While it sits in "Recently deleted", sync does not bring Google's
 * copy back in as a new event. Restoring it (same Homewick id) re-ties it to the
 * same Google event, so the next sync matches it instead of adding a second
 * copy. If Homewick had also deleted Google's copy (only possible while sending
 * to Google is on), a fresh copy is sent to the same calendar — only while
 * sending is still on; otherwise nothing goes to Google.
 */
import { googleClientOf } from './client.js';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ID, IntegrationStatus } from '@homewick/shared';
import { entitled } from '../../core/licensing/index.js';
import { handleSubject } from '../../core/notification-subjects.js';
import { nowIso, newId, zonedToUtc, addDays } from '../../core/util.js';
import type { LocalEventChange } from '../calendar/hooks.js';
import { occurrencesOf, startFloatOf } from '../calendar/occurrences.js';
import { TooMuchRepeating, lastOccurrence, rehearseRepeat, withRepeatBudget } from '../calendar/recurrence.js';
import type { EventRecord, Store as CalendarStore } from '../calendar/store.js';
import { DAY, parseRange, toIso } from '../calendar/time.js';
import {
  GoogleApiError,
  TooMuchAtGoogle,
  deleteEvent,
  getEvent,
  insertEvent,
  isQuota,
  isTransient,
  listEvents,
  patchEvent,
  refreshAccessToken,
  type ClientCredentials,
  type EventPage,
  type GoogleEvent,
  type GoogleEventBody,
  revokeToken,
} from './google.js';
import { createMarks } from './mark.js';
import { changedFields, fingerprint, forInsert, fromGoogle, originalStartOf, sameContent, toGoogle, type Draft } from './mapping.js';
import type { GcalState } from './state.js';
import { DELETED_MEMORY_DAYS, IMPORT_FUTURE_DEFAULT, IMPORT_FUTURE_MAX, IMPORT_PAST_DEFAULT, IMPORT_PAST_MAX, type Account, type EventLink, type GcalStore, type Link } from './store.js';

/** Google has withdrawn access for this account: the member has to connect again. */
export class ReconnectNeeded extends Error {
  constructor() {
    super('Google needs connecting again');
    this.name = 'ReconnectNeeded';
  }
}

/** No Google client ID / secret is saved in Settings. */
export class NotConfigured extends Error {
  constructor() {
    super('Google Calendar sync has not been set up');
    this.name = 'NotConfigured';
  }
}

/** Refresh the access token when it has less than this left. */
const EXPIRY_MARGIN_MS = 60_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 3_600_000;

export const RECONNECT_MESSAGE = 'Google has stopped letting Homewick in. Connect Google Calendar again to carry on syncing.';

/** How far back and ahead an import reaches, in whole months. */
export interface ImportRange {
  pastMonths: number;
  futureMonths: number;
}

/** What an import found. */
export interface ImportOutcome {
  /** New events brought into Homewick (matches with events Homewick already had are not counted). */
  added: number;
  /** Google events looked at. */
  checked: number;
  /** Calendars that could not be read, with why. */
  failed: string[];
}

/**
 * The rule for an event made in Homewick and a member's "New Homewick events go here" calendar: events that
 * include that member (whoever else they include), and, with "Whole-family events too", events with nobody
 * picked. Pure, so the sync (`queueSave`) and the preview shown before sending is switched on cannot drift apart.
 */
export function ruleMatches(e: Pick<EventRecord, 'memberIds'>, target: Pick<Link, 'pushTarget' | 'direction' | 'pushFamily'>, memberId: ID): boolean {
  if (!target.pushTarget || target.direction !== 'two-way') return false;
  return e.memberIds.length === 0 ? target.pushFamily : e.memberIds.includes(memberId);
}

/**
 * Does this Homewick event go to `target` (by the rule above) the next time it is added or changed in Homewick?
 * `rows` are the event's ties to Google calendars as they are now. An event that came from a Google calendar
 * (any tie not made by the rule) stays where it came from, and an event already on one of the target account's
 * calendars is not sent a second copy.
 */
export function sendsByRule(
  e: Pick<EventRecord, 'memberIds' | 'source'>,
  rows: readonly Pick<EventLink, 'byRule' | 'accountId'>[],
  target: Pick<Link, 'pushTarget' | 'direction' | 'pushFamily' | 'accountId'>,
  memberId: ID,
): boolean {
  if (e.source !== 'local') return false;
  if (!rows.every((r) => r.byRule)) return false;
  if (rows.some((r) => r.accountId === target.accountId)) return false;
  return ruleMatches(e, target, memberId);
}

/** At most this many events are listed in a preview (the count covers them all). */
export const SEND_PREVIEW_LIMIT = 50;

/** What switching on sending to Google (or choosing a calendar for new Homewick events) would let leave Homewick. */
export interface SendPreview {
  /** The calendar new Homewick events would go to, if there is one. */
  target: { googleCalendarId: string; name: string; wholeFamily: boolean } | null;
  /** Upcoming Homewick events that match the rule now, soonest first (at most SEND_PREVIEW_LIMIT). */
  events: { id: ID; title: string; start: string; end: string; allDay: boolean; repeats: boolean; others: number }[];
  /** How many upcoming events match in all. */
  total: number;
  /** How far ahead "upcoming" looks, in months (the member's import range). */
  months: number;
  /** The member's calendars set to both ways: changes made in Homewick to their events go back to them. */
  twoWayCalendars: string[];
}

/** The same day of the month `months` away, or that month's last day when it has no such day (31 May back 3: 28 Feb). */
function monthsAway(from: number, months: number): Date {
  const out = new Date(from);
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, lastDay));
  return out;
}

/** A whole number of months within limits; anything unusable becomes the default. */
export function clampMonths(value: unknown, fallback: number, max: number, min: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

export interface Engine {
  /** Told by the calendar module about edits people make; queues what has to go to Google. */
  noteLocalChanges(changes: LocalEventChange[]): void;
  /** Start sending queued changes in the background (returns at once). */
  kick(): void;
  /** Send queued changes whose time has come and wait for the queue to go quiet. */
  drain(): Promise<void>;
  /** Resolves when no push is in flight. */
  idle(): Promise<void>;
  /** A usable access token for the account, refreshed when it is about to run out. */
  accessToken(accountId: ID, force?: boolean): Promise<string>;
  /** Run a Google call with the account's token, refreshing once if Google says it has expired. */
  withToken<T>(accountId: ID, fn: (token: string) => Promise<T>): Promise<T>;
  /** Fetch and apply what changed on one linked calendar. Failures are recorded on the link, never thrown. */
  pullLink(linkId: ID): Promise<void>;
  /** Send queued changes, then pull every calendar of one account. */
  syncAccount(accountId: ID): Promise<void>;
  syncAll(): Promise<void>;
  /** Stop syncing a calendar. Returns how many Homewick events were removed. */
  unlink(link: Link, removeEvents: boolean): number;
  /**
   * Forget a member's Google connection: its calendars are unlinked and its tokens deleted. Google is not touched
   * (the caller asks it to revoke the token). Returns how many Homewick events were removed.
   */
  disconnect(account: Account, removeEvents: boolean): number;
  /** Someone who is now a child keeps no Google connection: it ends, and they and the admins are told. */
  endForChild(memberId: ID): void;
  /** A link's settings changed: carry its category / people / direction over to the events that came from it. */
  relink(before: Link, after: Link): void;
  /** Stop background timers (app shutdown). */
  close(): void;
  /** Does Homewick write to this calendar (two-way AND the owner's "send to Google" switch is on)? */
  writes(link: Link): boolean;
  /** The member's "send to Google" switch changed: make their Google events editable or read-only to match. */
  applySendMode(accountId: ID): boolean;
  /**
   * Which upcoming Homewick events would go to this member's Google calendar once sending is on (or once
   * `target` is the calendar for new Homewick events). Uses `sendsByRule`, the sync's own rule.
   */
  previewSend(accountId: ID, target?: { googleCalendarId: string; pushFamily: boolean } | null): SendPreview;
  /**
   * Bring in a member's linked calendars again over the import window. Safe to repeat: events Homewick already
   * has (same Google event id, or the same iCalUID through another calendar) are matched, never doubled.
   */
  importAccount(accountId: ID, range?: ImportRange): Promise<ImportOutcome>;
}

const unique = <T>(list: T[]): T[] => [...new Set(list)];

/** An id Google accepts for a new event: base32hex characters only (a–v, 0–9). */
const newGoogleEventId = (): string => crypto.randomBytes(16).toString('hex');

const isGone = (err: unknown): boolean => err instanceof GoogleApiError && (err.status === 404 || err.status === 410);
const isStatus = (err: unknown, status: number): boolean => err instanceof GoogleApiError && err.status === status;

/** A sentence for the settings page about why a calendar could not be synced. */
function friendly(err: unknown): string {
  if (err instanceof ReconnectNeeded) return RECONNECT_MESSAGE;
  if (err instanceof TooMuchRepeating || err instanceof TooMuchAtGoogle) return err.message;
  if (err instanceof NotConfigured) return 'Google Calendar sync is not set up on this Homewick any more.';
  if (err instanceof GoogleApiError) {
    if (err.status === 404) return 'Google says this calendar no longer exists.';
    if (err.status === 403 && !isTransient(err)) return 'Google would not allow that — check you can still open this calendar in Google Calendar.';
    if (isTransient(err)) return 'Google is busy right now. Homewick will try again shortly.';
    return 'Google didn’t accept a request. Homewick will try again; if it goes on, connect Google Calendar again.';
  }
  if (isTransient(err)) return "Homewick couldn't reach Google. It will try again shortly.";
  return 'Something went wrong while syncing. Homewick will try again shortly.';
}

export function createEngine(app: FastifyInstance, gs: GcalStore, cal: CalendarStore, state: Pick<GcalState, 'fetch' | 'now'>): Engine {
  const tz = (): string => app.settings.get().timezone;
  const now = (): number => state.now();
  const stamp = (): string => new Date(now()).toISOString();
  const marks = createMarks(cal, now);
  marks.prepare();

  function creds(): ClientCredentials {
    const client = googleClientOf(app);
    if (!client) throw new NotConfigured();
    return client;
  }

  /**
   * Does Homewick write to this Google calendar? Only when the calendar is set to sync both ways AND its
   * owner has switched on "Also send Homewick changes to Google". Otherwise the calendar is read into
   * Homewick only, and its events are read-only there (so no edit is silently left behind).
   */
  function writes(link: Link): boolean {
    if (link.direction !== 'two-way') return false;
    return gs.account(link.accountId)?.sendToGoogle === true;
  }

  /** Sending to Google is part of Plus. Without it, changes wait here and go when Plus is back. */
  const maySend = (): boolean => entitled(app, 'calendar.googleSync');

  /** How an event that came from this calendar is held in Homewick: editable only when edits can go back. */
  const sourceFor = (link: Link): 'local' | 'feed' => (writes(link) ? 'local' : 'feed');

  /* ───────────────────────────── Conflicts ───────────────────────────── */

  /**
   * Has Google's copy changed since Homewick and Google last agreed? Compared on the fields that cross
   * (title, times, place, notes, repeat), so a change Homewick does not carry (guests, colour) is no clash.
   */
  function googleChanged(m: EventLink, draft: Draft | null): boolean {
    if (!draft || m.synced === null) return true;
    return asAtGoogle(m, draft) !== m.synced;
  }

  /** Google's copy, read as `draft`, in the form kept as "last agreed". */
  function asAtGoogle(m: Pick<EventLink, 'linkId' | 'googleEventId'>, draft: Draft): string {
    const skip = new Set(draft.rrule ? instanceDates(m.linkId, m.googleEventId) : []);
    const exdates = unique([...draft.exdates, ...skip]).sort();
    return fingerprint(toGoogle({ ...draft, exdates }, tz(), skip));
  }

  /** Keep a note of a clash so the member can see what happened and which version was kept. */
  function noteConflict(accountId: ID, eventId: ID | null, title: string, kept: 'google' | 'hearth', kind: 'changed' | 'deleted'): void {
    try {
      gs.addConflict({ accountId, eventId, title: title || 'An event', kept, kind, at: stamp() });
      app.bus.publish('feeds');
    } catch (err) {
      app.log.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'gcal conflict could not be noted');
    }
  }

  /* ─────────────────────────────── Health ─────────────────────────────── */

  const memberName = (memberId: ID): string => app.listMembers().find((m) => m.id === memberId)?.name ?? 'someone';
  /** Google connections are a grown-up's: nothing is read from or sent to Google for a child. */
  const isChild = (memberId: ID): boolean => app.listMembers().find((m) => m.id === memberId)?.role === 'child';

  /**
   * Tell the admin's Integrations page how Google Calendar is doing. `err` is null after a success.
   * Never carries tokens; `verified` stays false because this has only been run against a stand-in.
   */
  function reportHealth(err: unknown): void {
    const health = app.services.health;
    if (!health) return;
    try {
      const accounts = gs.accounts();
      const links = gs.links();
      let lastSyncedAt: string | null = null;
      for (const l of links) if (l.lastSyncedAt && (!lastSyncedAt || l.lastSyncedAt > lastSyncedAt)) lastSyncedAt = l.lastSyncedAt;
      let status: IntegrationStatus = 'ok';
      let message: string | null = accounts.length ? null : 'Set up, but nobody has connected a Google account yet.';
      if (err !== null) {
        if (err instanceof ReconnectNeeded) {
          status = 'error';
          message = 'Google needs reconnecting.';
        } else if (err instanceof NotConfigured) {
          status = 'error';
          message = 'There is no Google client on this server (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).';
        } else if (isQuota(err)) {
          status = 'warning';
          message = "Google's usage limit for this Homewick has been reached for now. Homewick will try again later.";
        } else if (isTransient(err)) {
          status = 'warning';
          message = "Homewick couldn't reach Google. It will try again shortly.";
        } else {
          status = 'error';
          message = friendly(err);
        }
      }
      const needing = accounts.filter((a) => a.needsReconnect);
      if (needing.length) {
        status = 'error';
        message = `Google needs reconnecting for ${needing.map((a) => memberName(a.memberId)).join(', ')}. They can connect again in Settings → Calendars.`;
      }
      health.report('gcal', {
        status,
        ok: err === null,
        message,
        verified: false,
        detail: {
          connectedAccounts: accounts.length,
          linkedCalendars: links.length,
          sendingToGoogle: accounts.filter((a) => a.sendToGoogle).length,
          needsReconnect: needing.length,
          lastSyncedAt,
        },
      });
    } catch {
      /* health reporting must never break syncing */
    }
  }

  /* ─────────────────────────────── Tokens ─────────────────────────────── */

  const refreshing = new Map<ID, Promise<string>>();

  /**
   * "Google Calendar needs connecting again" ends when the person connects again (the same account is kept and its flag
   * cleared) or disconnects. No button: connecting means going through Google's own sign-in in a browser.
   */
  handleSubject(app, 'gcal-account', {
    topics: ['feeds'],
    state(about, memberId) {
      const account = gs.account(about.id);
      if (!account || account.memberId !== memberId) return { open: false, how: 'gone' };
      return account.needsReconnect ? { open: true } : { open: false, how: 'done', by: memberId };
    },
  });

  function markNeedsReconnect(account: Account): void {
    gs.setNeedsReconnect(account.id, RECONNECT_MESSAGE);
    app.bus.publish('feeds');
    reportHealth(new ReconnectNeeded());
    try {
      const sent = app.services.notify?.send({
        kind: 'system',
        title: 'Google Calendar needs connecting again',
        body: 'Homewick can no longer reach your Google Calendar, so changes have stopped syncing. Open Settings → Calendars to connect it again.',
        url: '/settings/calendars',
        memberIds: [account.memberId],
        dedupeKey: `gcal-reconnect:${account.id}:${now()}`,
        about: { type: 'gcal-account', id: account.id },
      });
      Promise.resolve(sent).catch((err) => app.log.warn({ err }, 'gcal reconnect notification failed'));
    } catch (err) {
      app.log.warn({ err }, 'gcal reconnect notification failed');
    }
  }

  async function refresh(account: Account): Promise<string> {
    const c = creds();
    try {
      const token = await refreshAccessToken(state.fetch, c, account.refreshToken);
      gs.setAccess(account.id, token.accessToken, now() + token.expiresIn * 1000);
      if (token.refreshToken) gs.setRefresh(account.id, token.refreshToken);
      return token.accessToken;
    } catch (err) {
      // `unauthorized_client`: the connection was made with a different Google client from the one this server has now.
      if (err instanceof GoogleApiError && (err.reason === 'invalid_grant' || err.reason === 'unauthorized_client')) {
        // Only the first failure flips the flag (and notifies); later callers just see it set.
        const current = gs.account(account.id);
        if (current && !current.needsReconnect) markNeedsReconnect(current);
        throw new ReconnectNeeded();
      }
      throw err;
    }
  }

  async function accessToken(accountId: ID, force = false): Promise<string> {
    const account = gs.account(accountId);
    if (!account || account.needsReconnect || isChild(account.memberId)) throw new ReconnectNeeded();
    if (!force && account.accessToken && account.accessExpiresAt - EXPIRY_MARGIN_MS > now()) return account.accessToken;
    let running = refreshing.get(accountId);
    if (!running) {
      running = refresh(account).finally(() => refreshing.delete(accountId));
      refreshing.set(accountId, running);
    }
    return running;
  }

  async function withToken<T>(accountId: ID, fn: (token: string) => Promise<T>): Promise<T> {
    const token = await accessToken(accountId);
    try {
      return await fn(token);
    } catch (err) {
      if (!isStatus(err, 401)) throw err;
      return fn(await accessToken(accountId, true));
    }
  }

  /* ──────────────────────────── Homewick → Google ─────────────────────────── */

  /** The Google-side fields of a Homewick event as they should be on the calendar behind mapping row `m`. */
  function bodyFor(e: EventRecord, m: Pick<EventLink, 'linkId' | 'googleEventId'>): GoogleEventBody {
    const skip = new Set<string>();
    if (e.rrule) for (const row of gs.instancesOf(m.linkId, m.googleEventId)) if (row.originalStart) skip.add(row.originalStart);
    return toGoogle(e, tz(), skip);
  }

  /** Does an event made in Homewick belong on this member's push-target calendar? */
  function qualifies(e: Pick<EventRecord, 'memberIds'>, link: Link, account: Account): boolean {
    return writes(link) && ruleMatches(e, link, account.memberId);
  }

  function markPending(m: EventLink, pending: 'upsert' | 'delete'): void {
    gs.updateEventLink({ ...m, pending, pendingSince: stamp(), attempts: 0, nextAttemptAt: 0, lastError: null });
  }

  /**
   * An event put back from "Recently deleted" (same id): tie it to its Google events again, as they were.
   * Returns true when something was queued for Google.
   */
  function reattach(e: EventRecord): boolean {
    const gone = gs.deletedOfEvent(e.id);
    let queued = false;
    for (const d of gone) {
      gs.dropDeleted(d.id);
      const link = gs.link(d.linkId);
      if (!link || gs.eventLinkByGoogle(d.linkId, d.googleEventId)) continue;
      if (!d.googleGone || d.link.cancelled) {
        // Google still has it (or it is a cancelled-date marker): the same tie again, nothing to send.
        gs.insertEventLink({ ...d.link, eventId: e.id, pending: null, pendingSince: null });
        // It comes back editable or read-only as the calendar is now (sending may have been switched since).
        if (!d.link.mirror && !d.link.cancelled && d.link.origin === 'google') {
          const current = cal.event(e.id);
          const source = sourceFor(link);
          if (current && current.source !== source) cal.saveEvent({ ...current, source }, tz());
        }
        continue;
      }
      // Google's copy was deleted along with it. A fresh copy goes back to the same calendar, but only
      // while this calendar is being sent Homewick's changes. (Split-off dates follow their series below.)
      if (d.link.mirror || d.link.recurringEventId || e.source !== 'local' || !writes(link)) continue;
      gs.insertEventLink({
        eventId: e.id,
        linkId: link.id,
        accountId: link.accountId,
        googleCalendarId: link.googleCalendarId,
        googleEventId: newGoogleEventId(),
        origin: 'hearth',
        byRule: d.link.byRule,
        pending: 'upsert',
        pendingSince: stamp(),
      });
      queued = true;
    }
    return queued;
  }

  function queueSave(saved: EventRecord, parentId: ID | undefined): boolean {
    const reattached = reattach(saved);
    const e = reattached || gs.eventLinksOfEvent(saved.id).length ? (cal.event(saved.id) ?? saved) : saved;
    if (e.source !== 'local') return reattached;
    let queued = reattached;
    let rows = gs.eventLinksOfEvent(e.id).filter((r) => !r.cancelled);

    for (const m of rows) {
      if (m.mirror) continue;
      const link = gs.link(m.linkId);
      const account = gs.account(m.accountId);
      if (!link || !account || !writes(link)) continue;
      // Put there because of who the event is for — and they are no longer on it.
      const leaves = m.byRule && link.pushTarget && !qualifies(e, link, account);
      if (leaves && m.etag === null) gs.deleteEventLink(m.id);
      else markPending(m, leaves ? 'delete' : 'upsert');
      queued = true;
    }

    const add = (link: Link, byRule: boolean): void => {
      gs.insertEventLink({
        eventId: e.id,
        linkId: link.id,
        accountId: link.accountId,
        googleCalendarId: link.googleCalendarId,
        googleEventId: newGoogleEventId(),
        origin: 'hearth',
        byRule,
        pending: 'upsert',
        pendingSince: stamp(),
      });
      queued = true;
    };

    // Something split off a repeating series goes wherever its series lives.
    if (rows.length === 0 && parentId) {
      for (const parent of gs.eventLinksOfEvent(parentId)) {
        if (parent.cancelled || parent.mirror || parent.recurringEventId) continue;
        const link = gs.link(parent.linkId);
        if (link && writes(link)) add(link, parent.byRule);
      }
      rows = gs.eventLinksOfEvent(e.id);
    }

    // An event that is only ever on calendars "because of who it is for" is re-checked on every edit
    // (`sendsByRule`, also what the preview before switching sending on lists).
    for (const target of gs.pushTargets().filter(writes)) {
      const account = gs.account(target.accountId);
      if (account && sendsByRule(e, rows, target, account.memberId)) add(target, true);
    }
    return queued;
  }

  function queueDelete(e: EventRecord): boolean {
    let queued = false;
    gs.pruneDeleted(new Date(now() - DELETED_MEMORY_DAYS * DAY).toISOString());
    for (const m of gs.eventLinksOfEvent(e.id)) {
      const link = gs.link(m.linkId);
      // Never reached Google: nothing to tell it or remember.
      if (!link || (m.etag === null && !m.cancelled)) {
        gs.deleteEventLink(m.id);
        continue;
      }
      // Markers, followed copies and calendars Homewick doesn't send to: Google keeps its copy. Remember the tie,
      // so the event can be put back without sync adding a second copy (and sync doesn't bring it back meanwhile).
      if (m.cancelled || m.mirror || !writes(link)) {
        gs.rememberDeleted(m, false, stamp());
        continue;
      }
      markPending(m, 'delete');
      queued = true;
    }
    return queued;
  }

  function noteLocalChanges(changes: LocalEventChange[]): void {
    if (!gs.hasAccounts()) return;
    const queued = gs.transaction(() => {
      let any = false;
      for (const change of changes) {
        any = (change.kind === 'deleted' ? queueDelete(change.event) : queueSave(change.event, change.parentId)) || any;
      }
      return any;
    });
    if (queued) kick();
  }

  /** After a change that came from Google: bring the event's other Google copies (a family event on both parents' calendars) into line. */
  function propagate(eventId: ID, exceptRowId: ID | null): boolean {
    let queued = false;
    for (const m of gs.eventLinksOfEvent(eventId)) {
      if (m.id === exceptRowId || m.cancelled || m.mirror) continue;
      const link = gs.link(m.linkId);
      if (!link || !writes(link)) continue;
      markPending(m, 'upsert');
      queued = true;
    }
    return queued;
  }

  /* ─────────────────────────── The push worker ─────────────────────────── */

  let running: Promise<void> | null = null;
  let again = false;
  let retryTimer: NodeJS.Timeout | null = null;
  let closed = false;

  function scheduleRetry(): void {
    if (closed || app.config.disableJobs) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    // With nothing that could be sent now, the five-minute sync looks again soon enough.
    if (!maySend() || !googleClientOf(app)) return;
    const at = gs.nextDueAt();
    if (at === null) return;
    retryTimer = setTimeout(kick, Math.min(Math.max(at - now(), 1_000), RETRY_MAX_MS));
    retryTimer.unref();
  }

  function kick(): void {
    if (closed || !maySend()) return;
    if (running) {
      again = true;
      return;
    }
    running = (async () => {
      // Let the request that caused this finish first.
      await new Promise<void>((resolve) => setImmediate(resolve));
      do {
        again = false;
        await drainOnce();
      } while (again && !closed);
    })()
      .catch((err) => app.log.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'gcal push worker failed'))
      .finally(() => {
        running = null;
        try {
          scheduleRetry();
        } catch {
          /* the database has gone (shutdown) */
        }
      });
  }

  async function idle(): Promise<void> {
    while (running) await running;
  }

  async function drain(): Promise<void> {
    await idle();
    kick();
    await idle();
  }

  async function drainOnce(): Promise<void> {
    const attempted = new Set<ID>();
    const blocked = new Set<ID>(); // accounts that cannot be used this round
    let eventsChanged = false;
    for (;;) {
      if (closed) return;
      const batch = gs.due(now()).filter((m) => !attempted.has(m.id) && !blocked.has(m.accountId));
      if (batch.length === 0) break;
      for (const row of batch) {
        attempted.add(row.id);
        if (blocked.has(row.accountId)) continue;
        eventsChanged = (await pushOne(row.id, blocked)) || eventsChanged;
      }
    }
    // Sending can find that a copy has gone and hand its event to another.
    eventsChanged = (await readTakenOver()) || eventsChanged;
    if (eventsChanged) app.bus.publish('events');
  }

  /** Send one queued change. Returns true when it ended up changing Homewick's own events. */
  async function pushOne(rowId: ID, blocked: Set<ID>): Promise<boolean> {
    const m = gs.eventLink(rowId);
    if (!m || !m.pending) return false;
    const link = gs.link(m.linkId);
    const account = gs.account(m.accountId);
    if (!link || !account) {
      gs.deleteEventLink(m.id);
      return false;
    }
    if (account.needsReconnect) {
      blocked.add(account.id);
      return false;
    }
    if (!writes(link)) {
      // Sending to Google was switched off after this was queued: it stays in Homewick.
      standDown(m);
      return false;
    }
    try {
      const changed = m.pending === 'delete' ? await pushDelete(m, link, account) : await pushUpsert(m, link, account);
      reportHealth(null);
      return changed;
    } catch (err) {
      if (err instanceof ReconnectNeeded || err instanceof NotConfigured) {
        blocked.add(account.id);
        if (err instanceof NotConfigured) reportHealth(err);
        return false;
      }
      reportHealth(err);
      const current = gs.eventLink(rowId);
      if (!current) return false;
      if (isTransient(err)) {
        const attempts = current.attempts + 1;
        const wait = Math.min(RETRY_BASE_MS * 2 ** Math.min(attempts - 1, 12), RETRY_MAX_MS);
        gs.updateEventLink({ ...current, attempts, nextAttemptAt: now() + wait, lastError: friendly(err) });
        return false;
      }
      // Google refused outright: do not keep asking. The next edit to the event tries again.
      const title = cal.event(current.eventId)?.title;
      const reason = err instanceof GoogleApiError ? err.message : 'unexpected error';
      if (current.pending === 'delete') gs.deleteEventLink(current.id);
      else gs.updateEventLink({ ...current, pending: null, attempts: 0, nextAttemptAt: 0, lastError: reason.slice(0, 300) });
      gs.linkFailed(link.id, `Google didn’t accept ${title ? `"${title}"` : 'a change'}.${current.pending === 'delete' ? '' : ' Edit the event to try again.'}`.slice(0, 300));
      app.bus.publish('feeds');
      app.log.warn(err instanceof GoogleApiError ? { status: err.status, reason: err.message.slice(0, 300) } : { err: err instanceof Error ? err.message : 'unknown' }, 'gcal push failed');
      return false;
    }
  }

  /** Record what Google now holds after a successful insert/patch. */
  function settle(rowId: ID, link: Link, account: Account, g: GoogleEvent, sent: GoogleEventBody): void {
    const current = gs.eventLink(rowId);
    if (!current) {
      // Deleted in Homewick while the request was in flight (the row went with it): take the stray copy back out.
      void withToken(account.id, (t) => deleteEvent(state.fetch, t, link.googleCalendarId, g.id)).catch(() => undefined);
      return;
    }
    const next: EventLink = {
      ...current,
      etag: g.etag ?? current.etag ?? '',
      googleUpdated: g.updated ?? current.googleUpdated,
      icalUid: g.iCalUID ?? current.icalUid,
      synced: fingerprint(sent),
      attempts: 0,
      nextAttemptAt: 0,
      lastError: null,
    };
    if (current.pending === 'upsert') {
      const latest = cal.event(current.eventId);
      // Edited again while this was being sent? Then it stays queued for another round.
      if (latest && fingerprint(bodyFor(latest, current)) === fingerprint(sent)) next.pending = null;
      else again = true;
    } else if (current.pending === 'delete') {
      again = true;
    }
    gs.updateEventLink(next);
  }

  async function pushUpsert(m: EventLink, link: Link, account: Account): Promise<boolean> {
    const e = cal.event(m.eventId);
    if (!e) {
      // The event has gone without the calendar saying so; treat it as deleted.
      if (m.etag === null) {
        gs.deleteEventLink(m.id);
        return false;
      }
      gs.updateEventLink({ ...m, pending: 'delete', pendingSince: stamp() });
      return pushDelete({ ...m, pending: 'delete', pendingSince: stamp() }, link, account);
    }
    const body = bodyFor(e, m);
    const calendarId = link.googleCalendarId;
    // A copy Homewick made is signed whenever it is written, so one sent before copies were signed gains its mark
    // with its next update.
    const mark = m.origin === 'hearth' ? { extendedProperties: { private: marks.propertiesFor(e.id, calendarId, m.googleEventId) } } : {};

    if (m.etag === null) {
      let created: GoogleEvent;
      try {
        created = await withToken(account.id, (t) =>
          insertEvent(state.fetch, t, calendarId, { id: m.googleEventId, ...forInsert(body), extendedProperties: { private: marks.propertiesFor(e.id, calendarId, m.googleEventId) } }),
        );
      } catch (err) {
        if (!isStatus(err, 409)) throw err;
        // It is already there: an earlier attempt got through but its reply was lost.
        created = await withToken(account.id, (t) => patchEvent(state.fetch, t, calendarId, m.googleEventId, { ...body, ...mark }));
      }
      settle(m.id, link, account, created, body);
      return false;
    }

    const changes = changedFields(m.synced, body);
    if (!changes) {
      // Only Homewick's own fields changed (category, people, reminders…): nothing for Google.
      const current = gs.eventLink(m.id);
      if (current && current.pending === 'upsert') gs.updateEventLink({ ...current, pending: null, attempts: 0, nextAttemptAt: 0, lastError: null });
      return false;
    }
    try {
      const updated = await withToken(account.id, (t) => patchEvent(state.fetch, t, calendarId, m.googleEventId, { ...changes, ...mark }, m.etag));
      settle(m.id, link, account, updated, body);
      return false;
    } catch (err) {
      if (isGone(err)) return removedAtGoogle(m);
      if (!isStatus(err, 412)) throw err;
    }

    // 412: the event changed at Google since we last saw it. Last writer wins.
    let remote: GoogleEvent;
    try {
      remote = await withToken(account.id, (t) => getEvent(state.fetch, t, calendarId, m.googleEventId));
    } catch (err) {
      if (isGone(err)) return removedAtGoogle(m);
      throw err;
    }
    if (remote.status === 'cancelled') return removedAtGoogle(m);
    const latest = cal.event(m.eventId) ?? e;
    const remoteDraft = fromGoogle(remote, tz());
    // Only a change to what Homewick carries is a clash; anything else (guests, colour) is left alone.
    const clash = googleChanged(m, remoteDraft);
    if (clash && Date.parse(remote.updated ?? '') > Date.parse(latest.updatedAt)) {
      return gs.transaction(() => {
        const current = gs.eventLink(m.id);
        return current ? applyItems(link, account, [remote]) : false;
      });
    }
    if (clash) noteConflict(m.accountId, latest.id, latest.title, 'hearth', 'changed');
    // With no clash, only what was changed here goes. With one, Homewick's version replaces Google's: every field that
    // differs from it. Either way a field that already matches (formatted notes, say) is not written over.
    const send: Partial<GoogleEventBody> | null = !clash ? changes : remoteDraft ? changedFields(asAtGoogle(m, remoteDraft), body) : { ...body };
    // A repeat Homewick cannot show is not cleared because Homewick has none.
    if (send && send.recurrence === null && remote.recurrence?.length && !remoteDraft?.rrule) delete send.recurrence;
    let written = remote;
    if (send) {
      try {
        // With no clash, only onto the copy just read.
        written = await withToken(account.id, (t) => patchEvent(state.fetch, t, calendarId, m.googleEventId, { ...send, ...mark }, clash ? undefined : remote.etag));
      } catch (err) {
        if (isStatus(err, 412)) return false; // changed again meanwhile: it stays queued for the next round
        throw err;
      }
    }
    settle(m.id, link, account, written, body);
    return false;
  }

  /**
   * A change waiting for Google will not be sent after all (sending was switched off). A deletion stays in
   * Homewick only: Google keeps its copy, and the tie is remembered in case the event is put back.
   */
  function standDown(m: EventLink): void {
    if (m.pending === 'delete' && !cal.event(m.eventId)) gs.rememberDeleted(m, false, stamp());
    else gs.updateEventLink({ ...m, pending: null, attempts: 0, nextAttemptAt: 0, lastError: null });
  }

  /** Google's copy is gone. If the Homewick event was deleted (it may be put back), remember the tie; otherwise just drop it. */
  function forgetSent(m: EventLink): void {
    if (!gs.link(m.linkId)) return; // disconnected while Google was answering
    if (cal.event(m.eventId)) gs.deleteEventLink(m.id);
    else gs.rememberDeleted(m, true, stamp());
  }

  async function pushDelete(m: EventLink, link: Link, account: Account): Promise<boolean> {
    if (m.etag === null) {
      gs.deleteEventLink(m.id);
      return false;
    }
    const calendarId = link.googleCalendarId;
    try {
      await withToken(account.id, (t) => deleteEvent(state.fetch, t, calendarId, m.googleEventId, m.etag));
      forgetSent(m);
      return false;
    } catch (err) {
      if (isGone(err)) {
        forgetSent(m);
        return false;
      }
      if (!isStatus(err, 412)) throw err;
    }
    // Changed at Google since we last saw it.
    let remote: GoogleEvent;
    try {
      remote = await withToken(account.id, (t) => getEvent(state.fetch, t, calendarId, m.googleEventId));
    } catch (err) {
      if (!isGone(err)) throw err;
      forgetSent(m);
      return false;
    }
    if (remote.status === 'cancelled') {
      forgetSent(m);
      return false;
    }
    const remoteDraft = fromGoogle(remote, tz());
    const clash = googleChanged(m, remoteDraft);
    const title = remoteDraft?.title ?? remote.summary ?? 'An event';
    if (Date.parse(remote.updated ?? '') > Date.parse(m.pendingSince ?? '')) {
      // Edited at Google after it was deleted here: the newer change wins and the event comes back.
      if (clash) noteConflict(m.accountId, null, title, 'google', 'deleted');
      return gs.transaction(() => {
        if (!gs.link(link.id)) return false; // disconnected while Google was answering
        gs.deleteEventLink(m.id);
        return applyItems(link, account, [remote]);
      });
    }
    if (clash) noteConflict(m.accountId, null, title, 'hearth', 'deleted');
    await withToken(account.id, (t) => deleteEvent(state.fetch, t, calendarId, m.googleEventId));
    forgetSent(m);
    return false;
  }

  /** Google says the event behind row `m` no longer exists: it goes from Homewick too. */
  function removedAtGoogle(m: EventLink): boolean {
    return gs.transaction(() => {
      const current = gs.eventLink(m.id);
      if (!current) return false;
      if (current.mirror) {
        gs.deleteEventLink(current.id);
        return false;
      }
      return takenOver(current) || removeLocal(current.eventId, current.id);
    });
  }

  /* ──────────────────────────── Google → Homewick ─────────────────────────── */

  /**
   * `heir`, a followed copy of the same event, takes over from `m`. With `relist` its calendar is then listed from the
   * start again, so that the copy that now counts is read afresh; without it, its next pull says what became of the copy.
   * A change still waiting to be sent stays in Homewick, and goes on to Google where the heir can send it there.
   */
  function handOver(m: EventLink, heir: EventLink, heirLink: Link, e: EventRecord, relist: boolean): void {
    const source = sourceFor(heirLink);
    const sameCalendar = heirLink.googleCalendarId === m.googleCalendarId;
    const events = [e];
    // Dates changed or cancelled on their own are known through `m`'s calendar only: they move across.
    for (const row of gs.instancesOf(m.linkId, m.googleEventId)) {
      gs.deleteEventLink(row.id);
      if (gs.eventLinkByGoogle(heirLink.id, row.googleEventId)) continue;
      const { id: _id, createdAt: _createdAt, ...kept } = row;
      gs.insertEventLink({
        ...kept,
        linkId: heirLink.id,
        accountId: heirLink.accountId,
        googleCalendarId: heirLink.googleCalendarId,
        ...(row.cancelled || (sameCalendar && row.pending) ? {} : { etag: '', googleUpdated: null }),
        pending: sameCalendar ? row.pending : null,
      });
      const moved = row.cancelled ? null : cal.event(row.eventId);
      if (moved) events.push(moved);
    }
    for (const x of events) if (x.source !== source) cal.saveEvent({ ...x, source }, tz());
    const waiting = m.pending === 'upsert';
    // On the same Google calendar the heir is the same Google event, so it is held to what was last agreed with Google:
    // the waiting change is then sent, or gives way to a newer one there, as it would have been.
    const send = waiting && sameCalendar && writes(heirLink);
    gs.updateEventLink({
      ...heir,
      mirror: false,
      // A copy marked unread is written from Google when listed, which a waiting change must not be.
      ...(relist && !waiting ? { etag: '', googleUpdated: null } : {}),
      ...(waiting && sameCalendar
        ? { etag: m.etag, googleUpdated: m.googleUpdated, synced: m.synced }
        : { synced: fingerprint(bodyFor(e, heir)) }),
      ...(send ? { pending: m.pending, pendingSince: m.pendingSince, attempts: 0, nextAttemptAt: 0 } : {}),
    });
    if (relist) gs.setSyncToken(heirLink.id, null);
    if (send) kick();
  }

  /**
   * Google says the event behind `m` has gone from that calendar. When someone else holds it on another calendar of
   * theirs (an invitation two people have), it stays as theirs, and the person whose copy went comes off it.
   */
  function takenOver(m: EventLink): boolean {
    if (m.origin !== 'google') return false;
    const e = cal.event(m.eventId);
    const heir = gs.eventLinksOfEvent(m.eventId).find((r) => r.mirror && !r.cancelled && r.googleCalendarId !== m.googleCalendarId);
    const heirLink = heir ? gs.link(heir.linkId) : null;
    if (!e || !heir || !heirLink) return false;
    const gone = (gs.link(m.linkId)?.memberIds ?? []).filter((id) => !heirLink.memberIds.includes(id));
    // A change still waiting to be sent stays in Homewick, so Google's copy is not read over it.
    const waiting = [m, ...gs.instancesOf(m.linkId, m.googleEventId)].some((r) => r.pending === 'upsert');
    // The heir's calendar is not listed afresh: that would miss its cancellation if it is on the way for a date beyond
    // the import window. The one event is read instead, once this has been saved (`readTakenOver`).
    handOver(m, heir, heirLink, e, false);
    if (!waiting) gs.readAgain(heir.id);
    gs.deleteEventLink(m.id);
    const now = cal.event(e.id)!;
    let memberIds = now.memberIds.filter((id) => !gone.includes(id));
    // Nobody named means everyone.
    if (memberIds.length === 0 && now.memberIds.length > 0) memberIds = liveMembers(heirLink.memberIds);
    if (JSON.stringify(memberIds) !== JSON.stringify(now.memberIds)) cal.saveEvent({ ...now, memberIds, updatedAt: stamp() }, tz());
    return true;
  }

  /**
   * Remove a Homewick event because Google says it is gone. `sourceRowId` is the
   * mapping the news came through; the event's other Google copies are queued
   * for deletion, and occurrences detached from it go too.
   */
  function removeLocal(eventId: ID, sourceRowId: ID | null): boolean {
    const e = cal.event(eventId);
    const drop = (id: ID): void => {
      for (const m of gs.eventLinksOfEvent(id)) {
        const link = gs.link(m.linkId);
        const tellGoogle = m.id !== sourceRowId && !m.cancelled && !m.mirror && m.etag !== null && link !== null && writes(link) && !m.recurringEventId;
        if (tellGoogle) {
          markPending(m, 'delete');
          kick();
        } else gs.deleteEventLink(m.id);
      }
    };
    if (e) for (const d of cal.detached(e.id)) drop(d.id);
    drop(eventId);
    if (!e) return false;
    cal.deleteDetached(e.id);
    cal.deleteEvent(e.id);
    return true;
  }

  const draftOf = (e: EventRecord): Draft => ({
    title: e.title,
    description: e.description,
    location: e.location,
    allDay: e.allDay,
    start: e.start,
    end: e.end,
    rrule: e.rrule,
    exdates: e.exdates,
    tz: e.tz,
  });

  const validStamp = (value: string | undefined): string | null => {
    const ms = Date.parse(value ?? '');
    return Number.isNaN(ms) ? null : toIso(ms);
  };

  /** Dates of a series that Google holds as separate changed/cancelled occurrences. */
  const instanceDates = (linkId: ID, googleEventId: string): string[] =>
    gs.instancesOf(linkId, googleEventId).flatMap((r) => (r.originalStart ? [r.originalStart] : []));

  interface Instance {
    master: EventRecord;
    originalStart: string;
  }

  /** "Nobody named" means everyone, so a merge of two audiences is everyone if either is. */
  function widen(a: ID[], b: ID[]): ID[] {
    if (a.length === 0 || b.length === 0) return [];
    return unique([...a, ...b]);
  }

  const liveMembers = (ids: ID[]): ID[] => {
    const known = new Set(app.listMembers().map((mem) => mem.id));
    return ids.filter((id) => known.has(id));
  };

  /** Overwrite a mapped Homewick event with what Google holds. Returns true when its content changed. */
  function writeFromGoogle(link: Link, m: EventLink, e: EventRecord, g: GoogleEvent, draft: Draft): boolean {
    const exdates = draft.rrule ? unique([...draft.exdates, ...instanceDates(link.id, g.id)]).sort() : [];
    const next: EventRecord = { ...e, ...draft, exdates };
    if (m.origin === 'google') next.source = sourceFor(link);
    const changed = !sameContent(draftOf(e), draftOf(next)) || next.source !== e.source;
    if (changed) {
      next.updatedAt = stamp();
      cal.saveEvent(next, tz());
    }
    gs.updateEventLink({
      ...m,
      etag: g.etag ?? m.etag ?? '',
      googleUpdated: g.updated ?? m.googleUpdated,
      icalUid: g.iCalUID ?? m.icalUid,
      synced: fingerprint(bodyFor(next, m)),
      pending: null,
      pendingSince: null,
      attempts: 0,
      nextAttemptAt: 0,
      lastError: null,
    });
    if (changed && propagate(e.id, m.id)) kick();
    return changed;
  }

  /** A changed Google event that Homewick already has. */
  function updateMapped(link: Link, account: Account, m: EventLink, g: GoogleEvent, draft: Draft, inst: Instance | null): boolean {
    const remoteMs = Date.parse(g.updated ?? '');
    if (m.pending === 'delete') {
      const clash = googleChanged(m, draft);
      if (remoteMs > Date.parse(m.pendingSince ?? '')) {
        // Edited at Google after it was deleted here: the newer change wins, the event comes back.
        if (clash) noteConflict(m.accountId, null, draft.title, 'google', 'deleted');
        gs.deleteEventLink(m.id);
        return adoptOrCreate(link, account, g, draft, inst);
      }
      if (clash) noteConflict(m.accountId, null, draft.title, 'hearth', 'deleted');
      gs.updateEventLink({ ...m, etag: g.etag ?? m.etag });
      return false;
    }
    const e = cal.event(m.eventId);
    if (!e) {
      gs.deleteEventLink(m.id);
      return adoptOrCreate(link, account, g, draft, inst);
    }
    if (m.pending === 'upsert' && googleChanged(m, draft)) {
      if (Date.parse(e.updatedAt) > remoteMs) {
        // Changed on both sides and Homewick's change is the newer: it will overwrite Google's, whole.
        noteConflict(m.accountId, e.id, e.title, 'hearth', 'changed');
        gs.updateEventLink({ ...m, etag: g.etag ?? m.etag, googleUpdated: g.updated ?? m.googleUpdated, synced: asAtGoogle(m, draft) });
        return false;
      }
      noteConflict(m.accountId, e.id, draft.title, 'google', 'changed');
    } else if (m.pending === 'upsert') {
      // Google's copy only changed in ways Homewick does not carry (guests, colour…): no clash, Homewick's edit goes as planned.
      gs.updateEventLink({ ...m, etag: g.etag ?? m.etag, googleUpdated: g.updated ?? m.googleUpdated });
      return false;
    }
    return writeFromGoogle(link, m, e, g, draft);
  }

  /** Same title, and the same start and end (to the second: Google does not keep fractions). */
  function looksTheSame(e: EventRecord, draft: Draft): boolean {
    const second = (value: string): number => Math.floor(Date.parse(value) / 1000);
    const sameTime = (a: string, b: string): boolean => (e.allDay ? a === b : second(a) === second(b));
    return e.title.trim().slice(0, 200) === draft.title && e.allDay === draft.allDay && Boolean(e.rrule) === Boolean(draft.rrule) && sameTime(e.start, draft.start) && sameTime(e.end, draft.end);
  }

  /**
   * The Homewick event a Google event is Homewick's own copy of, if it is one: it carries the event's id and
   * Homewick's signature (mark.ts). A copy without a signature is only taken back when it is older than signing, sits on a calendar this member syncs both ways (Homewick only ever
   * sends to those) and still has the event's title and times. Anything else comes in as a new event.
   */
  function madeFrom(link: Link, g: GoogleEvent, draft: Draft): EventRecord | null {
    const claimed = g.extendedProperties?.private?.homewickId ?? g.extendedProperties?.private?.hearthId;
    // One date of a repeating event is never the event itself.
    if (typeof claimed !== 'string' || !claimed || g.recurringEventId) return null;
    const e = cal.event(claimed);
    if (!e) return null;
    if (marks.signed(g, link.googleCalendarId, e.id)) return e;
    // Google sets `created` itself. A day's slack for clocks that disagree.
    if (Date.parse(g.created ?? '') > marks.since() + DAY) return null;
    return link.direction === 'two-way' && looksTheSame(e, draft) ? e : null;
  }

  /** A Google event with no mapping on this calendar yet: tie it to an event Homewick already has, or make a new one. */
  function adoptOrCreate(link: Link, account: Account, g: GoogleEvent, draft: Draft, inst: Instance | null): boolean {
    const base = {
      linkId: link.id,
      accountId: link.accountId,
      googleCalendarId: link.googleCalendarId,
      googleEventId: g.id,
      icalUid: g.iCalUID ?? null,
      etag: g.etag ?? '',
      googleUpdated: g.updated ?? null,
      recurringEventId: inst ? (g.recurringEventId ?? null) : null,
      originalStart: inst?.originalStart ?? null,
    };

    // 1. The very same Google event, already known through another linked calendar or account.
    const same = gs.eventLinksAnywhere(link.googleCalendarId, g.id).find((r) => r.linkId !== link.id && !r.cancelled && cal.event(r.eventId));
    if (same) {
      gs.insertEventLink({ ...base, eventId: same.eventId, origin: 'google', mirror: true });
      return false;
    }

    // A local event with this calendar UID that has no tie, and may be this Google event's.
    const uid = g.iCalUID ? (inst ? `${g.iCalUID}#${inst.originalStart}` : g.iCalUID) : null;
    const untied = uid ? cal.localsByUid(uid).filter((e) => gs.eventLinksOfEvent(e.id).length === 0) : [];
    const takeUp = (known: EventRecord): boolean => {
      const row = gs.insertEventLink({ ...base, eventId: known.id, origin: 'google' });
      const linked: EventRecord = inst ? { ...known, seriesId: inst.master.id, seriesStart: inst.originalStart } : known;
      const changed = writeFromGoogle(link, row, linked, g, draft);
      if (!changed && inst && (known.seriesId !== linked.seriesId || known.seriesStart !== linked.seriesStart)) cal.saveEvent(linked, tz());
      return changed;
    };

    // Last tied to this same calendar: it is this one's again, whatever has been changed since.
    const tiedBefore = untied.find((e) => gs.wasTiedTo(e.id, link.googleCalendarId));
    if (tiedBefore) return takeUp(tiedBefore);

    // 2. The same event on a different calendar — an invitation two family members both hold.
    if (g.iCalUID && !inst) {
      const twin = gs.eventLinksByUid(g.iCalUID).find((r) => r.linkId !== link.id && !r.recurringEventId && cal.event(r.eventId));
      if (twin) {
        gs.insertEventLink({ ...base, eventId: twin.eventId, origin: 'google', mirror: true });
        const e = cal.event(twin.eventId)!;
        const memberIds = widen(e.memberIds, liveMembers(link.memberIds));
        if (JSON.stringify(memberIds) === JSON.stringify(e.memberIds)) return false;
        // Holding the same invitation is enough to be shown on the event, not to change or delete it.
        const seeOnlyIds = unique([...(e.seeOnlyIds ?? []), ...memberIds.filter((id) => !e.memberIds.includes(id))]);
        cal.saveEvent({ ...e, memberIds, seeOnlyIds }, tz());
        return true;
      }
    }

    // 3. A Homewick event this Google event was made from, whose tie was lost (the account was disconnected and connected again).
    const own = madeFrom(link, g, draft);
    if (own && own.source === 'local' && !gs.eventLinksOfEvent(own.id).some((r) => r.accountId === account.id && !r.cancelled)) {
      const row = gs.insertEventLink({ ...base, eventId: own.id, origin: 'hearth', byRule: link.pushTarget });
      if (Date.parse(g.updated ?? '') > Date.parse(own.updatedAt)) return writeFromGoogle(link, row, own, g, draft);
      // Homewick's copy is the newer one: send it across whole.
      if (writes(link)) {
        markPending({ ...row, synced: null }, 'upsert');
        kick();
      }
      return false;
    }

    // 4. A local event with the same calendar UID and the same title and times: imported from a file earlier, or kept
    // when the account was disconnected. A UID on its own does not make it the same event.
    const alike = untied.find((e) => looksTheSame(e, draft));
    if (alike) {
      if (!alike.createdBy || !isChild(alike.createdBy)) return takeUp(alike);
      // One a child brought in is now on a grown-up's calendar: it is held as anything else from that calendar is.
      const handed: EventRecord = {
        ...alike,
        createdBy: account.memberId,
        categoryId: inst ? inst.master.categoryId : link.categoryId,
        memberIds: inst ? inst.master.memberIds : liveMembers(link.memberIds),
        seeOnlyIds: inst?.master.seeOnlyIds ?? [],
      };
      cal.saveEvent(handed, tz());
      cal.setCreator(handed.id, account.memberId);
      takeUp(handed);
      return true;
    }

    // 5. New to Homewick.
    const created = stamp();
    const e: EventRecord = {
      id: newId(),
      ...draft,
      categoryId: inst ? inst.master.categoryId : link.categoryId,
      memberIds: inst ? inst.master.memberIds : liveMembers(link.memberIds),
      seeOnlyIds: inst?.master.seeOnlyIds,
      // The phone's own calendar app already reminds about these; Homewick stays quiet unless someone adds a reminder here.
      reminders: [],
      albumId: null,
      place: null,
      guestIds: [],
      booking: null,
      source: sourceFor(link),
      feedId: null,
      createdBy: account.memberId,
      createdAt: validStamp(g.created) ?? created,
      updatedAt: validStamp(g.updated) ?? created,
      uid,
      seriesId: inst?.master.id ?? null,
      seriesStart: inst?.originalStart ?? null,
    };
    cal.saveEvent(e, tz());
    gs.insertEventLink({ ...base, eventId: e.id, origin: 'google', synced: fingerprint(bodyFor(e, base)) });
    return true;
  }

  function applyOne(link: Link, account: Account, g: GoogleEvent, inst: Instance | null): boolean {
    let m = gs.eventLinkByGoogle(link.id, g.id);
    if (g.status === 'cancelled') {
      if (!m) {
        // Deleted in Homewick (waiting in "Recently deleted") and now at Google too.
        const d = gs.deletedByGoogle(link.id, g.id);
        if (d && !d.googleGone && !d.link.cancelled) gs.markDeletedGone(d.id);
        return false;
      }
      if (m.cancelled) return false;
      if (m.mirror) {
        gs.deleteEventLink(m.id);
        return false;
      }
      if (takenOver(m)) return true;
      // Deleted at Google while an edit made in Homewick was still on its way: the deletion wins.
      if (m.pending === 'upsert') {
        const e = cal.event(m.eventId);
        if (e) noteConflict(m.accountId, null, e.title, 'google', 'deleted');
      }
      return removeLocal(m.eventId, m.id);
    }
    const draft = fromGoogle(g, tz());
    if (!draft) return false;
    if (m?.cancelled) {
      // An occurrence that had been cancelled is back.
      gs.deleteEventLink(m.id);
      m = null;
    }
    if (!m) {
      // Someone deleted this event (or its whole series) in Homewick: it stays deleted unless they put it back.
      if (gs.deletedByGoogle(link.id, g.id) || (g.recurringEventId && gs.deletedByGoogle(link.id, g.recurringEventId))) return false;
      return adoptOrCreate(link, account, g, draft, inst);
    }
    if (g.etag && g.etag === m.etag) return false; // exactly what we last saw or sent
    if (m.mirror) {
      gs.updateEventLink({ ...m, etag: g.etag ?? m.etag, googleUpdated: g.updated ?? m.googleUpdated });
      return false;
    }
    return updateMapped(link, account, m, g, draft, inst);
  }

  /**
   * The occurrences of one repeating event that were changed or cancelled on their own. However many there are, the
   * series is read once and saved once.
   */
  function applyInstances(link: Link, account: Account, seriesId: string, instances: GoogleEvent[]): boolean {
    const masterRow = gs.eventLinkByGoogle(link.id, seriesId);
    const master = masterRow && !masterRow.cancelled ? cal.event(masterRow.eventId) : null;
    let changed = false;
    if (!masterRow || !master) {
      // Its series is not on this calendar's books (it ended before the sync window): a changed occurrence stands alone.
      for (const g of instances) changed = applyOne(link, account, g, null) || changed;
      return changed;
    }
    if (masterRow.mirror) return false; // followed through another calendar, which sees the same occurrence
    const skipped = new Set<string>();
    for (const g of instances) {
      const originalStart = originalStartOf(g, master, tz());
      if (!originalStart) continue;
      skipped.add(originalStart);
      if (g.status !== 'cancelled') {
        changed = applyOne(link, account, g, { master, originalStart }) || changed;
        continue;
      }
      const existing = gs.eventLinkByGoogle(link.id, g.id);
      if (existing && !existing.cancelled) {
        if (existing.mirror) gs.deleteEventLink(existing.id);
        else changed = removeLocal(existing.eventId, existing.id) || changed;
      }
      if (!existing || !existing.cancelled) {
        gs.insertEventLink({
          eventId: master.id,
          linkId: link.id,
          accountId: link.accountId,
          googleCalendarId: link.googleCalendarId,
          googleEventId: g.id,
          origin: 'google',
          etag: g.etag ?? '',
          recurringEventId: g.recurringEventId ?? null,
          originalStart,
          cancelled: true,
        });
      }
    }

    // Either way the series itself skips these dates now.
    const fresh = cal.event(master.id);
    if (fresh?.rrule) {
      const exdates = unique([...fresh.exdates, ...skipped]);
      if (exdates.length > fresh.exdates.length) {
        cal.saveEvent({ ...fresh, exdates: exdates.sort(), updatedAt: stamp() }, tz());
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Which connection a change is taken in as. A followed copy on the same calendar as one whose own connection has
   * stopped stands in for it, so the event does not go stale until that person connects again.
   */
  function takenInAs(link: Link, account: Account, googleEventId: string): [Link, Account] {
    if (gs.eventLinkByGoogle(link.id, googleEventId)?.mirror) {
      for (const r of gs.eventLinksAnywhere(link.googleCalendarId, googleEventId)) {
        if (r.mirror || r.cancelled) continue;
        const owner = gs.account(r.accountId);
        const theirs = gs.link(r.linkId);
        if (owner?.needsReconnect && theirs) return [theirs, owner];
      }
    }
    return [link, account];
  }

  /** Apply a batch of Google events to Homewick. Series first, so their single occurrences find them. */
  function applyItems(link: Link, account: Account, items: GoogleEvent[]): boolean {
    // "Working from home" markers are not events anyone wants on a family calendar.
    const usable = items.filter((g) => g.eventType !== 'workingLocation');
    let changed = false;
    const bySeries = new Map<string, GoogleEvent[]>();
    for (const g of usable) {
      if (!g.recurringEventId) changed = applyOne(...takenInAs(link, account, g.id), g, null) || changed;
      else {
        const instances = bySeries.get(g.recurringEventId);
        if (instances) instances.push(g);
        else bySeries.set(g.recurringEventId, [g]);
      }
    }
    for (const [seriesId, instances] of bySeries) changed = applyInstances(...takenInAs(link, account, seriesId), seriesId, instances) || changed;
    return changed;
  }

  /** Has this event finished before the sync window starts (so Google no longer lists it)? */
  function endedBefore(e: EventRecord, cutoffMs: number): boolean {
    const household = tz();
    if (e.rrule) {
      try {
        const last = lastOccurrence(e.rrule, startFloatOf(e, household), e.countBound);
        return last !== null && last + 2 * DAY < cutoffMs;
      } catch {
        return false;
      }
    }
    const endMs = e.allDay ? zonedToUtc(household, addDays(e.end, 1)).getTime() : Date.parse(e.end);
    return endMs < cutoffMs + DAY;
  }

  /**
   * After starting again from scratch: anything Homewick still ties to this
   * calendar that Google did not list (and that is recent enough to have been
   * listed) was deleted at Google while the sync token was stale.
   */
  function reconcile(link: Link, items: GoogleEvent[], cutoffMs: number, untilMs: number): boolean {
    const listed = new Set(items.map((g) => g.id));
    let changed = false;
    for (const m of gs.eventLinksOfLink(link.id)) {
      if (listed.has(m.googleEventId) || m.cancelled || m.etag === null || m.recurringEventId || m.pending) continue;
      const e = cal.event(m.eventId);
      if (!e) {
        gs.deleteEventLink(m.id);
        continue;
      }
      // Outside the window Google was asked about, so not being listed says nothing.
      if (endedBefore(e, cutoffMs) || startsAfter(e, untilMs)) continue;
      if (m.mirror) gs.deleteEventLink(m.id);
      else if (gs.eventLink(m.id)) changed = (takenOver(m) || removeLocal(e.id, m.id)) || changed;
    }
    return changed;
  }

  /** Does this event start after the end of the window Google was asked about? */
  function startsAfter(e: EventRecord, untilMs: number): boolean {
    const startMs = e.allDay ? zonedToUtc(tz(), e.start).getTime() : Date.parse(e.start);
    return Number.isFinite(startMs) && startMs >= untilMs;
  }

  /**
   * The import window: from `pastMonths` back to `futureMonths` ahead (the member's choice, 3 and 12 unless
   * changed). Only the first, full listing is limited to it: once Homewick holds a sync token, Google reports
   * every later change to the calendar, whenever the event is.
   */
  function importWindow(account: Pick<Account, 'importPastMonths' | 'importFutureMonths'>, range?: ImportRange): { from: number; until: number } {
    const past = clampMonths(range?.pastMonths ?? account.importPastMonths, IMPORT_PAST_DEFAULT, IMPORT_PAST_MAX, 0);
    const future = clampMonths(range?.futureMonths ?? account.importFutureMonths, IMPORT_FUTURE_DEFAULT, IMPORT_FUTURE_MAX, 1);
    const from = monthsAway(now(), -past);
    const until = monthsAway(now(), future);
    return { from: from.getTime(), until: until.getTime() };
  }

  /**
   * Working out repeats is limited for each listing, as it is for a subscribed calendar: past the limit this throws,
   * before anything has been written, and what is here stays as it was.
   */
  function countRepeats(items: GoogleEvent[]): void {
    withRepeatBudget(() => {
      for (const g of items) {
        const draft = fromGoogle(g, tz());
        if (draft?.rrule) rehearseRepeat(draft.rrule, startFloatOf(draft, tz()), now());
      }
    });
  }

  /** Note why a calendar could not be synced. One with too much to work through is left for a day. */
  function linkFailed(linkId: ID, err: unknown, why: string): void {
    gs.linkFailed(linkId, why);
    if (err instanceof TooMuchRepeating || err instanceof TooMuchAtGoogle) gs.setRetryAt(linkId, now() + DAY);
  }

  /**
   * A followed copy that has taken over is read afresh: what changed on it while it was only followed was not taken,
   * and its calendar does not report that again. One that cannot be read now is tried again after a later sync.
   */
  async function readTakenOver(): Promise<boolean> {
    let changed = false;
    for (const row of gs.toReadAgain()) {
      const link = gs.link(row.linkId);
      const account = gs.account(row.accountId);
      if (!link || !account || account.needsReconnect) continue;
      const calendarId = link.googleCalendarId;
      try {
        const g = await withToken(account.id, (t) => getEvent(state.fetch, t, calendarId, row.googleEventId)).catch((err): GoogleEvent => {
          if (!isGone(err)) throw err;
          return { id: row.googleEventId, status: 'cancelled' };
        });
        // Dates of a series changed or cancelled on their own come with a listing, not with the series itself.
        let dates: GoogleEvent[] = [];
        if (g.recurrence?.length && g.status !== 'cancelled') {
          const { from, until } = importWindow(account);
          const listed = await withToken(account.id, (t) => listEvents(state.fetch, t, calendarId, { timeMin: new Date(from).toISOString(), timeMax: new Date(until).toISOString() }));
          dates = listed.items.filter((x) => x.recurringEventId === g.id);
        }
        countRepeats([g]);
        const current = gs.link(row.linkId);
        const owner = current ? gs.account(current.accountId) : null;
        if (!current || !owner) continue; // unlinked while we were fetching
        changed =
          gs.transaction(() => {
            const m = gs.eventLink(row.id);
            if (!m || !gs.readDone(m.id)) return false;
            if (g.status === 'cancelled') return applyOne(current, owner, g, null);
            const draft = fromGoogle(g, tz());
            const series = draft ? updateMapped(current, owner, m, g, draft, null) : false;
            return (dates.length > 0 && applyInstances(current, owner, g.id, dates)) || series;
          }) || changed;
      } catch (err) {
        app.log.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'gcal could not read an event that changed hands');
      }
    }
    return changed;
  }

  const pulling = new Map<ID, Promise<void>>();

  async function doPull(linkId: ID): Promise<void> {
    const link = gs.link(linkId);
    const account = link ? gs.account(link.accountId) : null;
    if (!link || !account || account.needsReconnect) return;
    const errorBefore = link.lastError;
    let changed = false;
    let failed: string | null = null;
    try {
      creds();
      const calendarId = link.googleCalendarId;
      const { from: cutoff, until } = importWindow(account);
      const fromStart = (): Promise<EventPage> =>
        withToken(account.id, (t) => listEvents(state.fetch, t, calendarId, { timeMin: new Date(cutoff).toISOString(), timeMax: new Date(until).toISOString() }));
      let page: EventPage;
      let full = !link.syncToken;
      if (link.syncToken) {
        const syncToken = link.syncToken;
        try {
          page = await withToken(account.id, (t) => listEvents(state.fetch, t, calendarId, { syncToken }));
        } catch (err) {
          if (!isStatus(err, 410) && !(err instanceof TooMuchAtGoogle)) throw err;
          // The token is too old for Google to say what changed, or too much has changed to read: start again.
          gs.setSyncToken(link.id, null);
          full = true;
          page = await fromStart();
        }
      } else {
        page = await fromStart();
      }
      countRepeats(page.items);
      const current = gs.link(linkId);
      const owner = current ? gs.account(current.accountId) : null;
      if (!current || !owner) return; // unlinked while we were fetching
      changed = gs.transaction(() => {
        let any = applyItems(current, owner, page.items);
        if (full) any = reconcile(current, page.items, cutoff, until) || any;
        // Asked to list from the start again while this was being fetched: that still has to happen.
        gs.linkSynced(current.id, !full && !current.syncToken ? null : page.nextSyncToken, stamp());
        gs.setRetryAt(current.id, 0);
        return any;
      });
      reportHealth(null);
    } catch (err) {
      if (!(err instanceof ReconnectNeeded)) {
        failed = friendly(err);
        if (gs.link(linkId)) linkFailed(linkId, err, failed);
        if (!(err instanceof GoogleApiError) && !isTransient(err) && !(err instanceof NotConfigured)) {
          app.log.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'gcal pull failed');
        }
      }
      reportHealth(err);
    }
    changed = (await readTakenOver()) || changed;
    if (changed) app.bus.publish('events');
    if (changed || failed !== errorBefore) app.bus.publish('feeds');
  }

  function pullLink(linkId: ID): Promise<void> {
    let run = pulling.get(linkId);
    if (!run) {
      run = doPull(linkId)
        .catch((err) => app.log.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'gcal pull failed'))
        .finally(() => pulling.delete(linkId));
      pulling.set(linkId, run);
    }
    return run;
  }

  async function syncAccount(accountId: ID): Promise<void> {
    await drain();
    for (const link of gs.linksOf(accountId)) await pullLink(link.id);
    await idle();
  }

  async function syncAll(): Promise<void> {
    gs.pruneStates(now());
    // A connection still held for a child (after an update or a restore) ends here.
    for (const account of gs.accounts()) if (isChild(account.memberId)) endForChild(account.memberId);
    // Nobody connected: nothing to do. (Connected, but no Google client on this server any more: nothing is asked of
    // Google either, and each calendar says why it has stopped.)
    if (!gs.accounts().length) return idle();
    await drain();
    for (const account of gs.accounts()) {
      if (account.needsReconnect) continue;
      // A calendar being left alone waits its turn here; a grown-up pressing "Sync now" still tries it.
      for (const link of gs.linksOf(account.id)) if (gs.retryAt(link.id) <= now()) await pullLink(link.id);
    }
    await idle();
  }

  /* ─────────────────────────── Link housekeeping ────────────────────────── */

  /** Those of `ids` named on the event are shown on it without being able to change or delete it. */
  function seeOnly(eventId: ID, ids: ID[]): void {
    const e = cal.event(eventId);
    if (!e) return;
    const added = e.memberIds.filter((id) => ids.includes(id) && !e.seeOnlyIds?.includes(id));
    if (added.length) cal.saveEvent({ ...e, seeOnlyIds: [...(e.seeOnlyIds ?? []), ...added] }, tz());
  }

  function unlink(link: Link, removeEvents: boolean): number {
    return gs.transaction(() => {
      let removed = 0;
      // Series before their changed dates, which go with a series that is handed over.
      const rows = gs.eventLinksOfLink(link.id).sort((a, b) => Number(a.recurringEventId !== null) - Number(b.recurringEventId !== null));
      for (const row of rows) {
        const m = gs.eventLink(row.id);
        if (!m || m.cancelled || m.mirror || m.origin !== 'google') continue; // events made in Homewick always stay
        const e = cal.event(m.eventId);
        if (!e) continue;
        // Still visible through another linked calendar: that one takes over.
        const heir = gs.eventLinksOfEvent(e.id).find((r) => r.id !== m.id && r.mirror && !r.cancelled && r.linkId !== link.id);
        const heirLink = heir ? gs.link(heir.linkId) : null;
        if (heir && heirLink) {
          handOver(m, heir, heirLink, e, true);
          // Who this calendar put on the event stays on it, but the other grown-up never chose them to change it.
          if (heirLink.accountId !== m.accountId) seeOnly(e.id, link.memberIds.filter((id) => !heirLink.memberIds.includes(id)));
          continue;
        }
        if (removeEvents) {
          for (const d of cal.detached(e.id)) gs.deleteEventLinksOfEvent(d.id);
          gs.deleteEventLinksOfEvent(e.id);
          cal.deleteDetached(e.id);
          if (cal.deleteEvent(e.id)) removed += 1;
        } else if (e.source === 'feed') {
          // Kept as an ordinary Homewick event from here on.
          cal.saveEvent({ ...e, source: 'local' }, tz());
        }
      }
      gs.deleteLink(link.id); // its remaining rows go with it
      return removed;
    });
  }

  function disconnect(account: Account, removeEvents: boolean): number {
    let removed = 0;
    const links = gs.linksOf(account.id);
    for (const link of links) removed += unlink(link, removeEvents);
    gs.deleteAccount(account.id);
    gs.deleteStatesOf(account.memberId);
    app.bus.publish('feeds');
    if (links.length > 0) app.bus.publish('events');
    return removed;
  }

  function endForChild(memberId: ID): void {
    gs.deleteStatesOf(memberId); // a "Connect" still under way cannot be finished
    const account = gs.accountOf(memberId);
    if (!account) return;
    disconnect(account, false);
    void revokeToken(state.fetch, account.refreshToken).then((ok) => {
      if (!ok) app.log.warn('gcal: Google did not confirm forgetting the token of a member who is now a child');
    });
    const line = `${memberName(memberId)} is now a child, so their Google Calendar was disconnected. Events already copied stay.`;
    app.services.activity?.record({ module: 'gcal', action: 'deleted', recordType: 'gcal.connection', recordId: memberId, summary: line, url: '/settings/calendars', actor: { memberId: null }, adultOnly: true });
    const told = app.listMembers().filter((m) => m.id === memberId || m.role === 'admin').map((m) => m.id);
    void Promise.resolve(
      app.services.notify?.send({ kind: 'system', title: 'Google Calendar disconnected', body: line, url: '/settings/calendars', memberIds: told, dedupeKey: `gcal-child:${account.id}` }),
    ).catch((err) => app.log.warn({ err }, 'gcal disconnection notification failed'));
  }

  function relink(before: Link, after: Link): void {
    const retag = before.categoryId !== after.categoryId || JSON.stringify(before.memberIds) !== JSON.stringify(after.memberIds);
    const wasWriting = before.direction === 'two-way' && gs.account(before.accountId)?.sendToGoogle === true;
    const redirect = wasWriting !== writes(after);
    if (!retag && !redirect) return;
    const source = sourceFor(after);
    const stopped = redirect && !writes(after);
    gs.transaction(() => {
      for (const m of gs.eventLinksOfLink(after.id)) {
        if (m.cancelled || m.mirror || m.origin !== 'google') {
          // Nothing more is sent to a calendar Homewick no longer writes to.
          if (stopped && m.pending) standDown(m);
          continue;
        }
        const e = cal.event(m.eventId);
        if (!e) continue;
        const next: EventRecord = { ...e, source };
        // Only events still carrying the calendar's old settings follow the new ones; hand-changed events keep theirs.
        if (e.categoryId === before.categoryId) next.categoryId = after.categoryId;
        if (JSON.stringify(e.memberIds) === JSON.stringify(liveMembers(before.memberIds))) next.memberIds = liveMembers(after.memberIds);
        if (next.source !== e.source || next.categoryId !== e.categoryId || JSON.stringify(next.memberIds) !== JSON.stringify(e.memberIds)) cal.saveEvent(next, tz());
        if (stopped && m.pending) standDown(m);
      }
    });
  }

  function applySendMode(accountId: ID): boolean {
    let changed = false;
    gs.transaction(() => {
      for (const link of gs.linksOf(accountId)) {
        const source = sourceFor(link);
        const writing = writes(link);
        for (const m of gs.eventLinksOfLink(link.id)) {
          // Changes still waiting to go are dropped: they stay in Homewick only.
          if (!writing && m.pending) {
            standDown(m);
            if (m.pending === 'delete' && !cal.event(m.eventId)) continue;
          }
          if (m.cancelled || m.mirror || m.origin !== 'google') continue;
          const e = cal.event(m.eventId);
          if (e && e.source !== source) {
            cal.saveEvent({ ...e, source }, tz());
            changed = true;
          }
        }
      }
    });
    if (changed) app.bus.publish('events');
    return changed;
  }

  function previewSend(accountId: ID, override?: { googleCalendarId: string; pushFamily: boolean } | null): SendPreview {
    const account = gs.account(accountId);
    const months = clampMonths(account?.importFutureMonths, IMPORT_FUTURE_DEFAULT, IMPORT_FUTURE_MAX, 1);
    const empty: SendPreview = { target: null, events: [], total: 0, months, twoWayCalendars: [] };
    if (!account) return empty;
    const links = gs.linksOf(accountId);
    const twoWayCalendars = links.filter((l) => l.direction === 'two-way').map((l) => l.name);
    // The calendar that would take new Homewick events: the one asked about, or the one chosen now.
    const chosen = override ? links.find((l) => l.googleCalendarId === override.googleCalendarId) : links.find((l) => l.pushTarget && l.direction === 'two-way');
    if (!chosen || chosen.direction !== 'two-way') return { ...empty, twoWayCalendars };
    const target: Link = override ? { ...chosen, pushTarget: true, pushFamily: override.pushFamily } : chosen;

    const from = new Date(now());
    const until = monthsAway(now(), months);
    const range = parseRange(tz(), from.toISOString(), until.toISOString(), true);
    const matches: { e: EventRecord; start: string; end: string }[] = [];
    for (const e of cal.localEvents()) {
      if (!sendsByRule(e, gs.eventLinksOfEvent(e.id).filter((r) => !r.cancelled), target, account.memberId)) continue;
      const next = occurrencesOf(e, range, tz(), 1)[0];
      if (next) matches.push({ e, start: next.occurrenceStart, end: next.occurrenceEnd });
    }
    matches.sort((a, b) => startFloatOf({ ...a.e, start: a.start }, tz()) - startFloatOf({ ...b.e, start: b.start }, tz()) || a.e.title.localeCompare(b.e.title));
    return {
      target: { googleCalendarId: target.googleCalendarId, name: target.name, wholeFamily: target.pushFamily },
      events: matches.slice(0, SEND_PREVIEW_LIMIT).map(({ e, start, end }) => ({
        id: e.id,
        title: e.title,
        start,
        end,
        allDay: e.allDay,
        repeats: Boolean(e.rrule),
        others: e.memberIds.filter((id) => id !== account.memberId).length,
      })),
      total: matches.length,
      months,
      twoWayCalendars,
    };
  }

  async function importLink(link: Link, account: Account, range: ImportRange | undefined, out: ImportOutcome): Promise<boolean> {
    const { from, until } = importWindow(account, range);
    const page = await withToken(account.id, (t) =>
      listEvents(state.fetch, t, link.googleCalendarId, { timeMin: new Date(from).toISOString(), timeMax: new Date(until).toISOString() }),
    );
    countRepeats(page.items);
    const current = gs.link(link.id);
    const owner = gs.account(account.id);
    if (!current || !owner) return false;
    const brought = (): number => gs.eventLinksOfLink(current.id).filter((r) => !r.cancelled && !r.mirror && r.origin === 'google').length;
    const before = brought();
    // A pull may have applied something newer while this listing was on its way: never step back to an older copy.
    const fresh = page.items.filter((g) => {
      const known = gs.eventLinkByGoogle(current.id, g.id);
      if (!known?.googleUpdated || !g.updated) return true;
      return Date.parse(g.updated) > Date.parse(known.googleUpdated) || (g.etag !== undefined && g.etag !== known.etag && Date.parse(g.updated) === Date.parse(known.googleUpdated));
    });
    const changed = gs.transaction(() => {
      const any = applyItems(current, owner, fresh);
      // A calendar that has never synced can carry on from this listing.
      if (!current.syncToken && page.nextSyncToken) gs.linkSynced(current.id, page.nextSyncToken, stamp());
      gs.setRetryAt(current.id, 0);
      return any;
    });
    out.added += Math.max(0, brought() - before);
    out.checked += page.items.length;
    return changed;
  }

  async function importAccount(accountId: ID, range?: ImportRange): Promise<ImportOutcome> {
    const account = gs.account(accountId);
    if (!account || account.needsReconnect) throw new ReconnectNeeded();
    creds();
    await drain();
    const out: ImportOutcome = { added: 0, checked: 0, failed: [] };
    let changed = false;
    for (const link of gs.linksOf(accountId)) {
      // One listing per calendar at a time: wait for a pull already running, and make pulls wait for this.
      const running = pulling.get(link.id);
      if (running) await running;
      let release: () => void = () => undefined;
      const lock = new Promise<void>((resolve) => (release = resolve));
      pulling.set(link.id, lock);
      try {
        changed = (await importLink(link, account, range, out)) || changed;
      } catch (err) {
        if (err instanceof ReconnectNeeded) throw err;
        const why = friendly(err);
        if (gs.link(link.id)) linkFailed(link.id, err, why);
        out.failed.push(`${link.name}: ${why}`);
        reportHealth(err);
      } finally {
        if (pulling.get(link.id) === lock) pulling.delete(link.id);
        release();
      }
    }
    if (out.failed.length === 0) reportHealth(null);
    if (changed) app.bus.publish('events');
    app.bus.publish('feeds');
    await idle();
    return out;
  }

  return {
    noteLocalChanges,
    kick,
    drain,
    idle,
    accessToken,
    withToken,
    pullLink,
    syncAccount,
    syncAll,
    unlink,
    disconnect,
    endForChild,
    relink,
    writes,
    applySendMode,
    previewSend,
    importAccount,
    close() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
    },
  };
}
