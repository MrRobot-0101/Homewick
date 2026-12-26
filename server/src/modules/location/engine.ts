/**
 * The location engine: everything the routes, the cross-module service and the
 * "time to leave" job do, backed by this module's own tables.
 *
 * Privacy rules enforced here:
 * - nothing is stored for a member unless their `sharing` pref is on;
 * - only the LAST known position is kept (one row per member, overwritten);
 * - turning sharing off deletes that row immediately, and so does moving between grown-up and child;
 * - children and wall displays never receive anybody else's coordinates.
 */
import type { FastifyInstance } from 'fastify';
import type {
  ChildLocationSharing,
  EventOccurrence,
  ID,
  LocationAdminSettings,
  LocationPrefs,
  LocationPrefsInput,
  LocationRecipient,
  LocationShareWith,
  LocationSharingState,
  LocationUpdate,
  MemberLocation,
  Place,
  PlaceInput,
  PlaceKind,
  PlaceReminder,
  PlaceReminderInput,
  TravelEstimate,
  TravelMode,
} from '@homewick/shared';
import type { Actor, AuthContext, Migration } from '../../core/types.js';
import { badRequest, forbidden, isIsoDate, localDate, localTime, newId, notFound } from '../../core/util.js';
import {
  MAX_ACCURACY_M,
  MODE_PHRASE,
  describeWhereabouts,
  formatMinutes,
  geocodeCandidates,
  haversineM,
  leaveAtFor,
  matchPlaceByName,
  normaliseText,
  resolvePlace,
} from './geo.js';
import {
  LEAVE_LOOKAHEAD_MS,
  destinationKey,
  planLeaveNow,
  travelTo,
  type LeaveMember,
  type LeaveNudge,
  type ResolvedDestination,
} from './leave.js';
import { entitled } from '../../core/licensing/index.js';

/** On its own, so that a restore by hand can add it to an older backup (core/restore-files.ts). */
export const ownSayMigrations: Migration[] = [
  {
    // A former grown-up keeps their own say: only they turn sharing on.
    id: 'location-003-own-say',
    sql: `
      CREATE TABLE location_own_say (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL
      );
    `,
  },
];

export const migrations: Migration[] = [
  {
    id: 'location-001-init',
    sql: `
      CREATE TABLE location_prefs (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        sharing INTEGER NOT NULL DEFAULT 0,
        visible_to_family INTEGER NOT NULL DEFAULT 1,
        travel_mode TEXT NOT NULL DEFAULT 'drive',
        updated_at TEXT NOT NULL
      );
      -- One row per sharing member: the last known position only, never a history.
      CREATE TABLE location_last (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        accuracy_m REAL,
        place_id TEXT,
        recorded_at TEXT NOT NULL,
        received_at TEXT NOT NULL
      );
      CREATE TABLE places (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'other',
        icon TEXT NOT NULL DEFAULT '📍',
        address TEXT NOT NULL DEFAULT '',
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        radius_m INTEGER NOT NULL DEFAULT 150,
        created_at TEXT NOT NULL
      );
      CREATE TABLE place_reminders (
        id TEXT PRIMARY KEY,
        member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
        place_id TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE,
        trigger_on TEXT NOT NULL,
        text TEXT NOT NULL,
        list_id TEXT,
        repeats INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        last_fired_at TEXT,
        created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX place_reminders_place ON place_reminders(place_id, trigger_on, active);
      CREATE TABLE location_geocode_cache (
        query TEXT PRIMARY KEY,
        found INTEGER NOT NULL,
        name TEXT,
        latitude REAL,
        longitude REAL,
        precise INTEGER NOT NULL DEFAULT 1,
        fetched_at TEXT NOT NULL
      );
      CREATE TABLE location_leave_sent (
        key TEXT PRIMARY KEY,
        sent_at TEXT NOT NULL
      );
      CREATE TABLE location_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    // Who receives each person's location, a pause, and a coarse wall-display line that is off unless
    // chosen. Existing choices carry over: "visible to family" becomes "everyone" (and, as before, the
    // wall display, now only as "At home" / "Out"); hidden becomes "nobody".
    id: 'location-002-audience-pause-retention',
    sql: `
      ALTER TABLE location_prefs ADD COLUMN share_with TEXT NOT NULL DEFAULT 'everyone';
      ALTER TABLE location_prefs ADD COLUMN share_with_member_ids TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE location_prefs ADD COLUMN show_on_display INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE location_prefs ADD COLUMN paused_until TEXT;
      UPDATE location_prefs SET
        share_with = CASE WHEN visible_to_family = 1 THEN 'everyone' ELSE 'nobody' END,
        show_on_display = visible_to_family;
      -- Household-wide location settings an admin chooses (how long a position may be kept).
      CREATE TABLE location_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  ...ownSayMigrations,
];

/* ───────────────────────────── Tunables ───────────────────────────── */

export const DEFAULT_PREFS: LocationPrefs = { sharing: false, visibleToFamily: true, travelMode: 'drive' };
/** The longest a position is kept unless an admin chooses otherwise, and the limits they can choose within. */
export const DEFAULT_RETENTION_HOURS = 24;
export const MIN_RETENTION_HOURS = 1;
export const MAX_RETENTION_HOURS = 168;
/** The longest anyone can pause sharing for in one go. */
export const MAX_PAUSE_MINUTES = 7 * 24 * 60;
export const DEFAULT_RADIUS_M = 150;
/** Fixes recorded longer ago than this are too old to act on. */
export const STALE_FIX_MS = 15 * 60_000;
/** Positions older than this are not shown or used. */
export const POSITION_MAX_AGE_MS = 12 * 60 * 60_000;
/** A repeating reminder fires at most once in this period. */
export const REMINDER_COOLDOWN_MS = 6 * 60 * 60_000;
/** If we last heard from someone at a place longer ago than this, we cannot say they have only just left. */
export const LEAVE_MAX_GAP_MS = 2 * 60 * 60_000;
const GEOCODE_HIT_TTL_MS = 90 * 24 * 60 * 60_000;
const GEOCODE_MISS_TTL_MS = 3 * 60 * 60_000;
/** Only the town was found: looked up again sooner than a venue that was pinned down. */
const GEOCODE_VAGUE_TTL_MS = 24 * 60 * 60_000;
/** A look-up that could not be completed (no internet, a slow or busy service) is tried again after this. */
const GEOCODE_RETRY_MS = 5 * 60_000;
const GEOCODE_CACHE_MAX = 2000;
/** The most new places the minute job looks up in one go; the rest wait for a later minute. */
export const LOOKUPS_PER_RUN = 5;
/** The search answered: a match, no match, or text it never searches. Anything else is no answer at all. */
const ANSWERED = new Set(['ok', 'no-match', 'invalid']);
const LEAVE_SENT_KEEP_MS = 2 * 24 * 60 * 60_000;

export const KIND_ICON: Record<PlaceKind, string> = { home: '🏠', school: '🏫', work: '💼', shop: '🛒', other: '📍' };

/* ─────────────────────────────── Rows ─────────────────────────────── */

interface PrefsRow {
  member_id: string;
  sharing: number;
  visible_to_family: number;
  travel_mode: TravelMode;
  share_with: string;
  share_with_member_ids: string;
  show_on_display: number;
  paused_until: string | null;
}

/** What is stored for a member (the read-only parts of LocationPrefs are worked out from it). */
interface StoredPrefs {
  sharing: boolean;
  travelMode: TravelMode;
  shareWith: LocationShareWith;
  shareWithMemberIds: ID[];
  showOnDisplay: boolean;
  pausedUntil: string | null;
}
interface LastRow {
  member_id: string;
  latitude: number;
  longitude: number;
  accuracy_m: number | null;
  place_id: string | null;
  recorded_at: string;
  received_at: string;
}
interface PlaceRow {
  id: string;
  name: string;
  kind: PlaceKind;
  icon: string;
  address: string;
  latitude: number;
  longitude: number;
  radius_m: number;
}
interface ReminderRow {
  id: string;
  member_id: string | null;
  place_id: string;
  trigger_on: 'arrive' | 'leave';
  text: string;
  list_id: string | null;
  repeats: number;
  active: number;
  last_fired_at: string | null;
  created_by: string | null;
}
interface GeocodeRow {
  query: string;
  found: number;
  name: string | null;
  latitude: number | null;
  longitude: number | null;
  precise: number;
  fetched_at: string;
}

const SHARE_WITH: readonly LocationShareWith[] = ['everyone', 'adults', 'chosen', 'nobody'];
/** Who receives the location of someone who starts sharing without choosing (before 0.8.5: everyone). */
export const NEW_SHARER_AUDIENCE: LocationShareWith = 'adults';

function idList(text: string): ID[] {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0))] : [];
  } catch {
    return [];
  }
}

const toStored = (r: PrefsRow | undefined): StoredPrefs =>
  r
    ? {
        sharing: Boolean(r.sharing),
        travelMode: r.travel_mode,
        shareWith: (SHARE_WITH as readonly string[]).includes(r.share_with) ? (r.share_with as LocationShareWith) : r.visible_to_family ? 'everyone' : 'nobody',
        shareWithMemberIds: idList(r.share_with_member_ids),
        showOnDisplay: Boolean(r.show_on_display),
        pausedUntil: r.paused_until,
      }
    : // Someone who has never set this: grown-ups only until they choose. Everyone who has saved a choice keeps it.
      { sharing: false, travelMode: DEFAULT_PREFS.travelMode, shareWith: NEW_SHARER_AUDIENCE, shareWithMemberIds: [], showOnDisplay: false, pausedUntil: null };

/** On, paused (until a time still to come) or off. */
function stateOf(p: StoredPrefs, now: Date): LocationSharingState {
  if (!p.sharing) return 'off';
  return p.pausedUntil && Date.parse(p.pausedUntil) > now.getTime() ? 'paused' : 'on';
}

const toPlace = (r: PlaceRow): Place => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  icon: r.icon,
  address: r.address,
  latitude: r.latitude,
  longitude: r.longitude,
  radiusM: r.radius_m,
});

const toReminder = (r: ReminderRow): PlaceReminder => ({
  id: r.id,
  memberId: r.member_id,
  placeId: r.place_id,
  trigger: r.trigger_on,
  text: r.text,
  listId: r.list_id,
  repeat: Boolean(r.repeats),
  active: Boolean(r.active),
  lastFiredAt: r.last_fired_at,
  createdBy: r.created_by,
});

const isAdult = (auth: AuthContext) => auth.role === 'admin' || auth.role === 'adult';

export type LocationEngine = ReturnType<typeof createLocationEngine>;

export function createLocationEngine(app: FastifyInstance) {
  const db = app.db;
  const q = {
    prefs: db.prepare('SELECT * FROM location_prefs WHERE member_id = ?'),
    upsertPrefs: db.prepare(
      `INSERT INTO location_prefs (member_id, sharing, visible_to_family, travel_mode, share_with, share_with_member_ids, show_on_display, paused_until, updated_at)
       VALUES (@member_id, @sharing, @visible_to_family, @travel_mode, @share_with, @share_with_member_ids, @show_on_display, @paused_until, @updated_at)
       ON CONFLICT(member_id) DO UPDATE SET sharing = excluded.sharing, visible_to_family = excluded.visible_to_family, travel_mode = excluded.travel_mode,
         share_with = excluded.share_with, share_with_member_ids = excluded.share_with_member_ids, show_on_display = excluded.show_on_display,
         paused_until = excluded.paused_until, updated_at = excluded.updated_at`,
    ),
    allPrefs: db.prepare('SELECT * FROM location_prefs'),
    stopSharing: db.prepare('UPDATE location_prefs SET sharing = 0, paused_until = NULL, updated_at = ? WHERE member_id = ?'),
    ownSay: db.prepare('SELECT 1 FROM location_own_say WHERE member_id = ?'),
    addOwnSay: db.prepare('INSERT OR REPLACE INTO location_own_say (member_id, created_at) VALUES (?, ?)'),
    dropOwnSay: db.prepare('DELETE FROM location_own_say WHERE member_id = ?'),
    last: db.prepare('SELECT * FROM location_last WHERE member_id = ?'),
    sharingLast: db.prepare(
      `SELECT l.*, p.visible_to_family, p.travel_mode, p.share_with, p.share_with_member_ids, p.show_on_display, p.paused_until
       FROM location_last l JOIN location_prefs p ON p.member_id = l.member_id WHERE p.sharing = 1`,
    ),
    pruneLast: db.prepare('DELETE FROM location_last WHERE recorded_at < ?'),
    setting: db.prepare('SELECT value FROM location_settings WHERE key = ?'),
    putSetting: db.prepare('INSERT INTO location_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    upsertLast: db.prepare(
      `INSERT INTO location_last (member_id, latitude, longitude, accuracy_m, place_id, recorded_at, received_at) VALUES (@member_id, @latitude, @longitude, @accuracy_m, @place_id, @recorded_at, @received_at)
       ON CONFLICT(member_id) DO UPDATE SET latitude = excluded.latitude, longitude = excluded.longitude, accuracy_m = excluded.accuracy_m, place_id = excluded.place_id, recorded_at = excluded.recorded_at, received_at = excluded.received_at`,
    ),
    deleteLast: db.prepare('DELETE FROM location_last WHERE member_id = ?'),
    allLast: db.prepare('SELECT * FROM location_last'),
    setLastPlace: db.prepare('UPDATE location_last SET place_id = ? WHERE member_id = ?'),

    places: db.prepare('SELECT * FROM places ORDER BY created_at, rowid'),
    place: db.prepare('SELECT * FROM places WHERE id = ?'),
    placeCount: db.prepare('SELECT COUNT(*) AS n FROM places'),
    insertPlace: db.prepare(
      `INSERT INTO places (id, name, kind, icon, address, latitude, longitude, radius_m, created_at) VALUES (@id, @name, @kind, @icon, @address, @latitude, @longitude, @radius_m, @created_at)`,
    ),
    updatePlace: db.prepare(
      `UPDATE places SET name = @name, kind = @kind, icon = @icon, address = @address, latitude = @latitude, longitude = @longitude, radius_m = @radius_m WHERE id = @id`,
    ),
    deletePlace: db.prepare('DELETE FROM places WHERE id = ?'),

    reminders: db.prepare('SELECT * FROM place_reminders ORDER BY created_at, rowid'),
    reminder: db.prepare('SELECT * FROM place_reminders WHERE id = ?'),
    remindersToFire: db.prepare(
      `SELECT * FROM place_reminders WHERE place_id = ? AND trigger_on = ? AND active = 1 AND (member_id = ? OR member_id IS NULL) ORDER BY created_at, rowid`,
    ),
    insertReminder: db.prepare(
      `INSERT INTO place_reminders (id, member_id, place_id, trigger_on, text, list_id, repeats, active, last_fired_at, created_by, created_at)
       VALUES (@id, @member_id, @place_id, @trigger_on, @text, @list_id, @repeats, @active, NULL, @created_by, @created_at)`,
    ),
    updateReminder: db.prepare(
      `UPDATE place_reminders SET member_id = @member_id, place_id = @place_id, trigger_on = @trigger_on, text = @text, list_id = @list_id, repeats = @repeats, active = @active WHERE id = @id`,
    ),
    markFired: db.prepare('UPDATE place_reminders SET last_fired_at = ?, active = ? WHERE id = ?'),
    forgetFired: db.prepare('UPDATE place_reminders SET last_fired_at = NULL WHERE id = ?'),
    deleteReminder: db.prepare('DELETE FROM place_reminders WHERE id = ?'),

    geocode: db.prepare('SELECT * FROM location_geocode_cache WHERE query = ?'),
    pruneGeocode: db.prepare('DELETE FROM location_geocode_cache WHERE fetched_at < CASE WHEN found = 0 THEN ? WHEN precise = 0 THEN ? ELSE ? END'),
    capGeocode: db.prepare('DELETE FROM location_geocode_cache WHERE query NOT IN (SELECT query FROM location_geocode_cache ORDER BY fetched_at DESC LIMIT ?)'),
    putGeocode: db.prepare(
      `INSERT INTO location_geocode_cache (query, found, name, latitude, longitude, precise, fetched_at) VALUES (@query, @found, @name, @latitude, @longitude, @precise, @fetched_at)
       ON CONFLICT(query) DO UPDATE SET found = excluded.found, name = excluded.name, latitude = excluded.latitude, longitude = excluded.longitude, precise = excluded.precise, fetched_at = excluded.fetched_at`,
    ),

    leaveSent: db.prepare('SELECT key FROM location_leave_sent'),
    putLeaveSent: db.prepare('INSERT OR IGNORE INTO location_leave_sent (key, sent_at) VALUES (?, ?)'),
    pruneLeaveSent: db.prepare('DELETE FROM location_leave_sent WHERE sent_at < ?'),

    meta: db.prepare('SELECT value FROM location_meta WHERE key = ?'),
    putMeta: db.prepare('INSERT OR REPLACE INTO location_meta (key, value) VALUES (?, ?)'),
  };

  /* ───────────────────────────── Settings ───────────────────────────── */

  /** How long a position may be kept, in hours (an admin's choice; 24 unless changed). */
  function retentionHours(): number {
    const row = q.setting.get('retention_hours') as { value: string } | undefined;
    const n = row ? Number(row.value) : NaN;
    return Number.isFinite(n) ? Math.min(MAX_RETENTION_HOURS, Math.max(MIN_RETENTION_HOURS, Math.round(n))) : DEFAULT_RETENTION_HOURS;
  }

  function getSettings(): LocationAdminSettings {
    return { retentionHours: retentionHours() };
  }

  function setSettings(patch: Partial<LocationAdminSettings>, actor: Actor, now = new Date()): LocationAdminSettings {
    const before = retentionHours();
    if (patch.retentionHours !== undefined) q.putSetting.run('retention_hours', String(Math.round(patch.retentionHours)));
    const after = retentionHours();
    prune(now);
    if (after !== before) {
      safely(() =>
        app.services.activity?.record({
          module: 'location',
          action: 'updated',
          recordType: 'location.settings',
          recordId: null,
          summary: `Positions are now kept for at most ${hoursText(after)}`,
          changes: [{ field: 'Kept for at most', from: hoursText(before), to: hoursText(after) }],
          url: '/settings/location',
          actor,
          adultOnly: true,
        }),
      );
      app.bus.publish('locations');
    }
    return getSettings();
  }

  /** Forget every position older than the household allows. Returns how many went. */
  function prune(now = new Date()): number {
    const cutoff = new Date(now.getTime() - retentionHours() * 3_600_000).toISOString();
    const removed = q.pruneLast.run(cutoff).changes;
    if (removed > 0) app.bus.publish('locations');
    return removed;
  }

  /* ───────────────────────────── Prefs ───────────────────────────── */

  function storedPrefs(memberId: ID): StoredPrefs {
    return toStored(q.prefs.get(memberId) as PrefsRow | undefined);
  }

  /**
   * Exactly who receives a member's location right now, and how much each sees. Grown-ups see the
   * position; children only ever the place label. Nobody while sharing is off or paused.
   */
  function recipientsOf(ownerId: ID, p: StoredPrefs, now: Date): LocationRecipient[] {
    if (stateOf(p, now) !== 'on') return [];
    const out: LocationRecipient[] = [];
    for (const m of app.listMembers()) {
      if (m.id === ownerId) continue;
      const grownUp = m.role === 'admin' || m.role === 'adult';
      const receives =
        p.shareWith === 'everyone' ? true : p.shareWith === 'adults' ? grownUp : p.shareWith === 'chosen' ? p.shareWithMemberIds.includes(m.id) : false;
      if (receives) out.push({ memberId: m.id, sees: grownUp ? 'map' : 'place' });
    }
    return out;
  }

  /** May this viewer see the owner's location at all? ('coarse' = the wall display's "At home" / "Out"). */
  function access(auth: AuthContext, ownerId: ID, p: StoredPrefs, now: Date): 'full' | 'label' | 'coarse' | null {
    if (stateOf(p, now) !== 'on') return null;
    if (auth.memberId !== null && auth.memberId === ownerId) return 'full';
    // The wall display is seen by everyone in the house (and visitors): only for "everyone", only if chosen.
    if (auth.role === 'display' || !auth.memberId) return p.showOnDisplay && p.shareWith === 'everyone' ? 'coarse' : null;
    const mine = recipientsOf(ownerId, p, now).find((r) => r.memberId === auth.memberId);
    if (!mine) return null;
    return mine.sees === 'map' && isAdult(auth) ? 'full' : 'label';
  }

  /** A member's own prefs, with who receives their location and when Homewick last heard from them. */
  function getPrefs(memberId: ID, now = new Date()): LocationPrefs {
    const p = storedPrefs(memberId);
    const last = q.last.get(memberId) as LastRow | undefined;
    return {
      sharing: p.sharing,
      visibleToFamily: p.shareWith !== 'nobody',
      travelMode: p.travelMode,
      shareWith: p.shareWith,
      shareWithMemberIds: p.shareWithMemberIds.filter((id) => app.listMembers().some((m) => m.id === id)),
      showOnDisplay: p.showOnDisplay,
      pausedUntil: stateOf(p, now) === 'paused' ? p.pausedUntil : null,
      state: stateOf(p, now),
      recipients: recipientsOf(memberId, p, now),
      lastSharedAt: last?.received_at ?? null,
      keptForHours: retentionHours(),
      ...(isChild(memberId) && !hasOwnSay(memberId) && !p.sharing ? { needsParent: true } : {}),
    };
  }

  const isChild = (memberId: ID): boolean => app.listMembers().find((m) => m.id === memberId)?.role === 'child';
  /** A former grown-up: nobody else may turn their sharing on. */
  const hasOwnSay = (memberId: ID): boolean => Boolean(q.ownSay.get(memberId));

  /**
   * Someone moved between grown-up and child. Sharing that was agreed under the old role does not carry over: it is
   * switched off and the stored position deleted. They and the admins are told.
   */
  function roleChanged(memberId: ID, from: string, to: string, now = new Date()): void {
    if ((from === 'child') === (to === 'child')) return;
    const wasOn = storedPrefs(memberId).sharing;
    db.transaction(() => {
      if (to === 'child' && app.services.members?.isFormerGrownUp?.(memberId)) q.addOwnSay.run(memberId, now.toISOString());
      else q.dropOwnSay.run(memberId);
      q.stopSharing.run(now.toISOString(), memberId);
      q.deleteLast.run(memberId);
    })();
    app.bus.publish('locations');
    if (!wasOn) return;
    const parentDecides = to === 'child' && !hasOwnSay(memberId);
    const tell = (memberIds: ID[], body: string) =>
      void app.services.notify?.send({ kind: 'system', title: 'Location sharing is off', body, url: '/settings/location', memberIds }).catch(() => undefined);
    tell([memberId], `Your role in the family changed, so location sharing was switched off. ${parentDecides ? 'A parent or guardian can turn it on again.' : 'You can turn it on again in Settings → Location.'}`);
    const admins = app.listMembers().filter((m) => m.role === 'admin' && m.id !== memberId).map((m) => m.id);
    const name = app.listMembers().find((m) => m.id === memberId)?.name ?? 'Someone';
    // An empty list would mean everyone.
    if (admins.length) tell(admins, `${name}’s role in the family changed, so their location sharing was switched off.${parentDecides ? ' You can turn it on again in Settings → Location.' : ''}`);
  }
  const actorId = (a: Actor): ID | null => ('auth' in a ? (a.auth?.memberId ?? null) : a.memberId);

  const AUDIENCE_TEXT: Record<LocationShareWith, string> = {
    everyone: 'everyone in the family',
    adults: 'the grown-ups',
    chosen: 'chosen people',
    nobody: 'nobody else',
  };

  function audienceText(p: StoredPrefs): string {
    if (p.shareWith !== 'chosen') return AUDIENCE_TEXT[p.shareWith];
    const names = p.shareWithMemberIds.map((id) => app.listMembers().find((m) => m.id === id)?.name).filter((n): n is string => Boolean(n));
    return names.length ? names.join(', ') : AUDIENCE_TEXT.nobody;
  }

  /**
   * Change the caller's OWN prefs. Nobody, an admin included, can switch on another grown-up's sharing.
   * Turning sharing off, or pausing it, deletes the stored position at once.
   *
   * Children (0.9.1): a child's sharing is off until an admin turns it on for them (`setChildSharing`), and a
   * child cannot turn it on themselves. The child can always turn it off, pause it and choose who receives it.
   * The exception is a former grown-up (`roleChanged`; the rule is core's): only they turn theirs on.
   */
  function setPrefs(memberId: ID, patch: LocationPrefsInput, actor: Actor = { memberId }, now = new Date(), byAdmin = false): LocationPrefs {
    const before = storedPrefs(memberId);
    if (patch.sharing === true && !before.sharing && !byAdmin && isChild(memberId) && !hasOwnSay(memberId)) throw forbidden('A parent or guardian can turn on location sharing for you');
    const next: StoredPrefs = { ...before };
    if (patch.sharing !== undefined) next.sharing = patch.sharing;
    if (patch.travelMode !== undefined) next.travelMode = patch.travelMode;
    if (patch.showOnDisplay !== undefined) next.showOnDisplay = patch.showOnDisplay;
    if (patch.shareWith !== undefined) next.shareWith = patch.shareWith;
    else if (patch.visibleToFamily !== undefined) next.shareWith = patch.visibleToFamily ? (before.shareWith === 'nobody' ? 'everyone' : before.shareWith) : 'nobody';
    if (patch.shareWithMemberIds !== undefined) {
      const known = new Set(app.listMembers().map((m) => m.id));
      const ids = [...new Set(patch.shareWithMemberIds)];
      if (ids.some((id) => !known.has(id))) throw badRequest('shareWithMemberIds: one of those people is not in the family');
      next.shareWithMemberIds = ids.filter((id) => id !== memberId);
    }
    // One person ticked or unticked, applied to the list as it is now.
    if (patch.chosen) {
      const { id, on } = patch.chosen;
      if (on && !app.listMembers().some((m) => m.id === id)) throw badRequest('chosen: that person is not in the family');
      const others = next.shareWithMemberIds.filter((x) => x !== id);
      next.shareWithMemberIds = on && id !== memberId ? [...others, id] : others;
    }
    if (patch.pauseMinutes !== undefined) {
      const minutes = patch.pauseMinutes ?? 0;
      next.pausedUntil = minutes > 0 ? new Date(now.getTime() + Math.min(minutes, MAX_PAUSE_MINUTES) * 60_000).toISOString() : null;
    }
    // Switching on (or off) always starts unpaused.
    if (patch.sharing !== undefined && patch.sharing !== before.sharing) next.pausedUntil = null;
    if (!next.sharing) next.pausedUntil = null;

    const wasState = stateOf(before, now);
    const nowState = stateOf(next, now);
    db.transaction(() => {
      q.upsertPrefs.run({
        member_id: memberId,
        sharing: next.sharing ? 1 : 0,
        visible_to_family: next.shareWith !== 'nobody' ? 1 : 0,
        travel_mode: next.travelMode,
        share_with: next.shareWith,
        share_with_member_ids: JSON.stringify(next.shareWithMemberIds),
        show_on_display: next.showOnDisplay ? 1 : 0,
        paused_until: next.pausedUntil,
        updated_at: now.toISOString(),
      });
      if (nowState !== 'on') q.deleteLast.run(memberId);
    })();
    app.bus.publish('locations');
    logSharingChange(memberId, before, next, wasState, nowState, actor, now);
    return getPrefs(memberId, now);
  }

  /** GET /api/location/children (admins): each child and whether they share. Never where anyone is. */
  function childSharing(now = new Date()): ChildLocationSharing[] {
    return app
      .listMembers()
      .filter((m) => m.role === 'child')
      .map((m) => {
        const p = storedPrefs(m.id);
        return { memberId: m.id, name: m.name, sharing: p.sharing, state: stateOf(p, now), shareWith: p.shareWith, ...(hasOwnSay(m.id) ? { ownSay: true } : {}) };
      });
  }

  /**
   * An admin turns one child's sharing on or off: the parents' and guardians' decision. Only ever for a child.
   * The child is told (a notification, and the line in the activity log), sees the sharing sign in the app, and
   * can turn it off again themselves. Their phone still asks its own permission before it sends a position.
   */
  function setChildSharing(childId: ID, on: boolean, actor: Actor, now = new Date()): ChildLocationSharing[] {
    const child = app.listMembers().find((m) => m.id === childId);
    if (!child) throw notFound('No such person');
    if (child.role !== 'child') throw badRequest('Only a child\'s sharing can be turned on for them. Grown-ups choose for themselves.');
    const before = storedPrefs(childId);
    if (on && !before.sharing && hasOwnSay(childId)) throw forbidden(`Only ${child.name} can turn on their location sharing`);
    if (before.sharing !== on) {
      setPrefs(childId, { sharing: on }, actor, now, true);
      const by = app.listMembers().find((m) => m.id === actorId(actor))?.name ?? 'A parent or guardian';
      void app.services.notify
        ?.send({
          kind: 'system',
          title: on ? 'Location sharing is on' : 'Location sharing is off',
          body: on ? `${by} turned on location sharing for you. You can turn it off in Settings → Location.` : `${by} turned off location sharing for you.`,
          url: '/settings/location',
          memberIds: [childId],
        })
        .catch(() => undefined);
    }
    return childSharing(now);
  }

  /**
   * One line in the activity log when sharing is switched on, off, paused or resumed, or who receives it
   * changes. Never where anyone is. Seen only by the person and by those who receive (or received) it.
   */
  function logSharingChange(memberId: ID, before: StoredPrefs, next: StoredPrefs, was: LocationSharingState, now: LocationSharingState, actor: Actor, at: Date): void {
    const activity = app.services.activity;
    if (!activity) return;
    const name = app.listMembers().find((m) => m.id === memberId)?.name ?? 'Someone';
    // An admin deciding for a child is named, so the line says who did it.
    const who = actorId(actor);
    const other = who && who !== memberId ? (app.listMembers().find((m) => m.id === who)?.name ?? null) : null;
    const audienceChanged = audienceText(before) !== audienceText(next);
    const displayChanged = before.showOnDisplay !== next.showOnDisplay;
    let summary: string | null = null;
    if (was !== now) {
      if (other) summary = now === 'off' ? `${other} turned off location sharing for ${name}` : `${other} turned on location sharing for ${name}, with ${audienceText(next)}`;
      else if (now === 'on' && was === 'off') summary = `${name} turned on location sharing with ${audienceText(next)}`;
      else if (now === 'on') summary = `${name} resumed location sharing with ${audienceText(next)}`;
      else if (now === 'paused') summary = `${name} paused location sharing until ${localTime(app.settings.get().timezone, new Date(next.pausedUntil!))}`;
      else summary = `${name} turned off location sharing`;
    } else if (next.sharing && (audienceChanged || displayChanged)) {
      summary = audienceChanged ? `${name} now shares their location with ${audienceText(next)}` : `${name} ${next.showOnDisplay ? 'now shows' : 'no longer shows'} "At home" or "Out" on the wall display`;
    }
    if (!summary) return;
    const changes: { field: string; from: string | null; to: string | null }[] = [];
    if (was !== now) changes.push({ field: 'Sharing', from: was, to: now });
    if (audienceChanged) changes.push({ field: 'Shared with', from: audienceText(before), to: audienceText(next) });
    if (displayChanged) changes.push({ field: 'Wall display', from: before.showOnDisplay ? 'At home / Out' : 'Not shown', to: next.showOnDisplay ? 'At home / Out' : 'Not shown' });
    // The person, and whoever receives (or received) it. Never the wall display.
    const asIfOn = (p: StoredPrefs): StoredPrefs => ({ ...p, sharing: true, pausedUntil: null });
    const memberIds = [
      memberId,
      ...(was !== 'off' ? recipientsOf(memberId, asIfOn(before), at).map((r) => r.memberId) : []),
      ...(now !== 'off' ? recipientsOf(memberId, asIfOn(next), at).map((r) => r.memberId) : []),
    ];
    safely(() =>
      activity.record({
        module: 'location',
        action: was !== now ? (now === 'off' ? 'disabled' : now === 'paused' ? 'paused' : 'enabled') : 'updated',
        recordType: 'location.sharing',
        recordId: memberId,
        summary,
        changes,
        url: '/settings/location',
        actor,
        memberIds: [...new Set(memberIds)],
      }),
    );
  }

  /** Someone has left the family: they can no longer be on anyone's "chosen people". */
  function forgetMember(removedId: ID): void {
    const rows = q.allPrefs.all() as PrefsRow[];
    for (const row of rows) {
      const ids = idList(row.share_with_member_ids);
      if (!ids.includes(removedId)) continue;
      db.prepare('UPDATE location_prefs SET share_with_member_ids = ? WHERE member_id = ?').run(JSON.stringify(ids.filter((id) => id !== removedId)), row.member_id);
    }
    app.bus.publish('locations');
  }

  /* ───────────────────────────── Places ───────────────────────────── */

  /** The first time anyone needs the places, seed "Home" from the household location (once only). */
  function ensureHomePlace(): void {
    if (q.meta.get('home_seeded')) return;
    if ((q.placeCount.get() as { n: number }).n > 0) {
      q.putMeta.run('home_seeded', '1');
      return;
    }
    const s = app.settings.get();
    if (s.latitude === null || s.longitude === null) return;
    db.transaction(() => {
      q.insertPlace.run({
        id: newId(),
        name: 'Home',
        kind: 'home',
        icon: KIND_ICON.home,
        address: [s.locationName, s.postcode].filter(Boolean).join(', '),
        latitude: s.latitude,
        longitude: s.longitude,
        radius_m: DEFAULT_RADIUS_M,
        created_at: new Date().toISOString(),
      });
      q.putMeta.run('home_seeded', '1');
    })();
    reindexPositions();
    app.bus.publish('places');
  }

  function listPlaces(): Place[] {
    ensureHomePlace();
    return (q.places.all() as PlaceRow[]).map(toPlace);
  }

  function getPlace(id: ID): Place {
    const row = q.place.get(id) as PlaceRow | undefined;
    if (!row) throw notFound('No such place');
    return toPlace(row);
  }

  /**
   * After places change, quietly re-work which place each stored position is
   * at so labels stay right. No reminders fire: nobody actually moved.
   */
  function reindexPositions(): void {
    const places = (q.places.all() as PlaceRow[]).map(toPlace);
    for (const row of q.allLast.all() as LastRow[]) {
      const place = resolvePlace({ latitude: row.latitude, longitude: row.longitude, accuracyM: row.accuracy_m }, places, row.place_id);
      if ((place?.id ?? null) !== row.place_id) q.setLastPlace.run(place?.id ?? null, row.member_id);
    }
  }

  function placesChanged(): void {
    reindexPositions();
    app.bus.publish('places');
    app.bus.publish('locations');
  }

  function createPlace(input: PlaceInput): Place {
    ensureHomePlace();
    const kind = input.kind ?? 'other';
    const id = newId();
    q.insertPlace.run({
      id,
      name: input.name,
      kind,
      icon: input.icon || KIND_ICON[kind],
      address: input.address ?? '',
      latitude: input.latitude,
      longitude: input.longitude,
      radius_m: Math.round(input.radiusM ?? DEFAULT_RADIUS_M),
      created_at: new Date().toISOString(),
    });
    placesChanged();
    return getPlace(id);
  }

  function updatePlace(id: ID, patch: Partial<PlaceInput>): Place {
    const current = getPlace(id);
    q.updatePlace.run({
      id,
      name: patch.name ?? current.name,
      kind: patch.kind ?? current.kind,
      icon: patch.icon || current.icon,
      address: patch.address ?? current.address,
      latitude: patch.latitude ?? current.latitude,
      longitude: patch.longitude ?? current.longitude,
      radius_m: Math.round(patch.radiusM ?? current.radiusM),
    });
    placesChanged();
    return getPlace(id);
  }

  function deletePlace(id: ID): void {
    getPlace(id);
    q.deletePlace.run(id); // reminders for it go too (ON DELETE CASCADE)
    q.putMeta.run('home_seeded', '1'); // never resurrect a Home that was deliberately removed
    placesChanged();
  }

  /* ─────────────────────────── Place reminders ─────────────────────────── */

  /**
   * A reminder that fires when someone arrives is a second way to learn where they are, so it follows the same rule as
   * the family map: it is only seen to fire (and only fires) for people the member shares their location with.
   * Their own reminders are theirs; "whoever gets there first" reminders count the person who arrived.
   */
  function sharesWith(memberId: ID, viewerId: ID, now: Date): boolean {
    return recipientsOf(memberId, storedPrefs(memberId), now).some((r) => r.memberId === viewerId);
  }

  /** Is this person allowed to know that the reminder has fired (when, and whether a one-off has been used up)? */
  function seesFiring(auth: AuthContext, r: ReminderRow, now: Date): boolean {
    if (!auth.memberId) return false;
    if (r.member_id !== null && r.member_id === auth.memberId) return true;
    if (r.created_by !== auth.memberId) return false;
    return r.member_id === null || sharesWith(r.member_id, auth.memberId, now);
  }

  function reminderFor(auth: AuthContext, r: ReminderRow, now = new Date()): PlaceReminder {
    const out = toReminder(r);
    if (seesFiring(auth, r, now)) return out;
    // A used-up one-off still reads as waiting, so the switch-off does not give the arrival away.
    return { ...out, lastFiredAt: null, active: out.active || (!r.repeats && r.last_fired_at !== null) };
  }

  function listReminders(auth: AuthContext): PlaceReminder[] {
    if (!auth.memberId) return [];
    const now = new Date();
    const all = (q.reminders.all() as ReminderRow[]).map((r) => reminderFor(auth, r, now));
    return isAdult(auth) ? all : all.filter((r) => r.memberId === auth.memberId || r.memberId === null);
  }

  function getReminderRow(id: ID): ReminderRow {
    const row = q.reminder.get(id) as ReminderRow | undefined;
    if (!row) throw notFound('No such reminder');
    return row;
  }

  /** Children may only have reminders for themselves; adults may set them for anyone (or "whoever gets there first"). */
  function checkTarget(auth: AuthContext, memberId: ID | null): void {
    if (memberId !== null) app.getMember(memberId);
    if (!isAdult(auth) && memberId !== auth.memberId) throw forbidden('You can only set place reminders for yourself');
  }

  function checkList(listId: ID | null): void {
    if (!listId) return;
    const lists = safely(() => app.services.lists?.all());
    if (lists && !lists.some((l) => l.id === listId)) throw badRequest('That list no longer exists');
  }

  function createReminder(auth: AuthContext, input: PlaceReminderInput): PlaceReminder {
    if (!auth.memberId) throw forbidden();
    const memberId = input.memberId === undefined ? auth.memberId : input.memberId;
    checkTarget(auth, memberId);
    getPlace(input.placeId);
    checkList(input.listId ?? null);
    const id = newId();
    q.insertReminder.run({
      id,
      member_id: memberId,
      place_id: input.placeId,
      trigger_on: input.trigger,
      text: input.text,
      list_id: input.listId ?? null,
      repeats: input.repeat ? 1 : 0,
      active: input.active === false ? 0 : 1,
      created_by: auth.memberId,
      created_at: new Date().toISOString(),
    });
    app.bus.publish('places');
    return reminderFor(auth, getReminderRow(id));
  }

  function checkOwnership(auth: AuthContext, row: ReminderRow): void {
    if (!auth.memberId) throw forbidden();
    if (!isAdult(auth) && row.member_id !== auth.memberId) throw forbidden('That reminder belongs to someone else');
  }

  function updateReminder(auth: AuthContext, id: ID, patch: Partial<PlaceReminderInput>): PlaceReminder {
    const row = getReminderRow(id);
    checkOwnership(auth, row);
    const memberId = patch.memberId === undefined ? row.member_id : patch.memberId;
    if (memberId !== row.member_id) checkTarget(auth, memberId);
    if (patch.placeId !== undefined && patch.placeId !== row.place_id) getPlace(patch.placeId);
    if (patch.listId !== undefined && patch.listId !== row.list_id) checkList(patch.listId);
    const placeId = patch.placeId ?? row.place_id;
    const triggerOn = patch.trigger ?? row.trigger_on;
    const repeats = patch.repeat === undefined ? row.repeats : patch.repeat ? 1 : 0;
    // When it last fired belongs to the person it was for. It also starts afresh when someone who may not see it
    // changes what is being watched.
    const seen = seesFiring(auth, row, new Date());
    const rewatched = placeId !== row.place_id || triggerOn !== row.trigger_on || repeats !== row.repeats || patch.active !== undefined;
    const startAfresh = memberId !== row.member_id || (!seen && rewatched);
    const keptActive = !seen && startAfresh ? Number(reminderFor(auth, row).active) : row.active;
    db.transaction(() => {
      q.updateReminder.run({
        id,
        member_id: memberId,
        place_id: placeId,
        trigger_on: triggerOn,
        text: patch.text ?? row.text,
        list_id: patch.listId === undefined ? row.list_id : patch.listId,
        repeats,
        active: patch.active === undefined ? keptActive : patch.active ? 1 : 0,
      });
      if (startAfresh) q.forgetFired.run(id);
    })();
    app.bus.publish('places');
    return reminderFor(auth, getReminderRow(id));
  }

  function deleteReminder(auth: AuthContext, id: ID): void {
    checkOwnership(auth, getReminderRow(id));
    q.deleteReminder.run(id);
    app.bus.publish('places');
  }

  /**
   * Fire the reminders waiting on this member arriving at / leaving this place.
   * One-shot reminders switch themselves off; repeating ones rest for six hours.
   * A reminder with no member goes to whoever triggers it first.
   */
  async function fireReminders(memberId: ID, place: Place, trigger: 'arrive' | 'leave', now: Date): Promise<void> {
    const notify = app.services.notify;
    if (!notify) return; // nothing could be delivered: keep the reminders for later
    if (!entitled(app, 'location.reminders')) return; // Plus: kept, not fired
    const due = (q.remindersToFire.all(place.id, trigger, memberId) as ReminderRow[])
      .filter((r) => !r.repeats || !r.last_fired_at || now.getTime() - Date.parse(r.last_fired_at) >= REMINDER_COOLDOWN_MS)
      // Someone else's reminder only fires for a person who shares their location with whoever set it.
      .filter((r) => r.created_by === null || r.created_by === memberId || sharesWith(memberId, r.created_by, now));
    if (!due.length) return;

    const firedAt = now.toISOString();
    db.transaction(() => {
      for (const r of due) q.markFired.run(firedAt, r.repeats ? 1 : 0, r.id);
    })();
    // The live stream is not told: it reaches every grown-up, and a tick at this moment would say that someone just arrived.

    const lists = due.some((r) => r.list_id) ? safely(() => app.services.lists?.all()) : undefined;
    const where = trigger === 'arrive' ? `You've arrived at ${place.name}` : `You've left ${place.name}`;
    for (const r of due) {
      const list = r.list_id ? lists?.find((l) => l.id === r.list_id) : undefined;
      // Keep the link unless we positively know the list has gone.
      const listId = r.list_id && (list || !lists) ? r.list_id : null;
      try {
        await notify.send({
          kind: listId ? 'list' : 'system',
          title: `${place.icon} ${r.text}`,
          body: list ? `${where} — tap to open ${list.name}.` : `${where}.`,
          url: listId ? `/lists/${listId}` : '/',
          memberIds: [memberId],
          pref: 'placeReminders',
          dedupeKey: `place-reminder:${r.id}:${firedAt}`,
        });
      } catch (err) {
        app.log.warn({ err, reminder: r.id }, 'place reminder could not be sent');
      }
    }
  }

  /* ───────────────────────────── Positions ───────────────────────────── */

  function toLocation(row: LastRow, places: Place[], withCoordinates: boolean): MemberLocation {
    const at = row.place_id ? (places.find((p) => p.id === row.place_id) ?? null) : null;
    return {
      memberId: row.member_id,
      placeId: at?.id ?? null,
      // Someone who only gets the place is not told how far from it either.
      label: describeWhereabouts(row, at, places, app.settings.get().units, withCoordinates),
      latitude: withCoordinates ? row.latitude : null,
      longitude: withCoordinates ? row.longitude : null,
      recordedAt: row.recorded_at,
    };
  }

  /** Recent enough to show or act on: within twelve hours, and never past what the household keeps. */
  const isFresh = (row: LastRow, now: Date) => now.getTime() - Date.parse(row.recorded_at) <= Math.min(POSITION_MAX_AGE_MS, retentionHours() * 3_600_000);

  /** The member's own stored position (with coordinates), whatever its age. */
  function ownLocation(memberId: ID): MemberLocation | null {
    const row = q.last.get(memberId) as LastRow | undefined;
    return row ? toLocation(row, listPlaces(), true) : null;
  }

  /**
   * Take a fix from a member's phone. Discarded unless they have opted in;
   * ignored when hopelessly vague, old, or older than what we already hold.
   * Otherwise it replaces their last known position, and any place they have
   * arrived at or left triggers the matching reminders.
   */
  async function recordFix(memberId: ID, update: LocationUpdate, now = new Date()): Promise<{ location: MemberLocation | null }> {
    // Off or paused: thrown away, never stored.
    if (stateOf(storedPrefs(memberId), now) !== 'on') return { location: null };
    prune(now);

    const previous = q.last.get(memberId) as LastRow | undefined;
    const nowMs = now.getTime();
    const sentMs = update.recordedAt ? Date.parse(update.recordedAt) : nowMs;
    const recordedMs = Number.isFinite(sentMs) ? Math.min(sentMs, nowMs) : nowMs; // a phone clock running fast is not the future
    const tooVague = update.accuracyM !== undefined && update.accuracyM > MAX_ACCURACY_M;
    const tooOld = nowMs - recordedMs > STALE_FIX_MS || (previous !== undefined && recordedMs < Date.parse(previous.recorded_at));
    if (tooVague || tooOld) return { location: ownLocation(memberId) };

    const places = listPlaces();
    const previousPlace = previous?.place_id ? (places.find((p) => p.id === previous.place_id) ?? null) : null;
    const place = resolvePlace({ latitude: update.latitude, longitude: update.longitude, accuracyM: update.accuracyM }, places, previousPlace?.id ?? null);
    const row: LastRow = {
      member_id: memberId,
      latitude: update.latitude,
      longitude: update.longitude,
      accuracy_m: update.accuracyM ?? null,
      place_id: place?.id ?? null,
      recorded_at: new Date(recordedMs).toISOString(),
      received_at: now.toISOString(),
    };
    q.upsertLast.run(row);
    app.bus.publish('locations');

    // The very first fix after opting in is only a starting point: we cannot know they have just arrived.
    if (previous && (previousPlace?.id ?? null) !== (place?.id ?? null)) {
      const sawThemThereRecently = recordedMs - Date.parse(previous.recorded_at) <= LEAVE_MAX_GAP_MS;
      if (previousPlace && sawThemThereRecently) await fireReminders(memberId, previousPlace, 'leave', now);
      if (place) await fireReminders(memberId, place, 'arrive', now);
    }

    return { location: toLocation(row, places, true) };
  }

  /**
   * Who is where, as far as this viewer may know: members see themselves in
   * full; the people someone shares with see them (grown-ups with the
   * position, children only the place label); the wall display only a coarse
   * "At home" / "Out", and only for people who share with everyone and chose
   * to appear there.
   */
  function family(auth: AuthContext, now = new Date()): MemberLocation[] {
    prune(now);
    const rows = (q.sharingLast.all() as (LastRow & PrefsRow)[]).filter((r) => isFresh(r, now));
    if (!rows.length) return [];
    const places = listPlaces();
    const order = new Map(app.listMembers().map((m, i) => [m.id, i]));
    const out: MemberLocation[] = [];
    for (const row of rows) {
      const level = access(auth, row.member_id, toStored({ ...row, sharing: 1 }), now);
      if (!level) continue;
      if (level === 'coarse') {
        const at = row.place_id ? places.find((p) => p.id === row.place_id) : undefined;
        out.push({ memberId: row.member_id, placeId: null, label: at?.kind === 'home' ? 'At home' : 'Out', latitude: null, longitude: null, recordedAt: row.recorded_at });
        continue;
      }
      out.push(toLocation(row, places, level === 'full'));
    }
    return out.sort((a, b) => (order.get(a.memberId) ?? 0) - (order.get(b.memberId) ?? 0));
  }

  /** Service: last known location of a sharing member (server-side callers get coordinates). */
  function lastKnown(memberId: ID, now = new Date()): MemberLocation | null {
    if (stateOf(storedPrefs(memberId), now) !== 'on') return null;
    const row = q.last.get(memberId) as LastRow | undefined;
    if (!row || !isFresh(row, now)) return null;
    return toLocation(row, listPlaces(), true);
  }

  /* ─────────────────────────────── Travel ─────────────────────────────── */

  /** Look-ups that got no full answer, held for a few minutes only so that they are soon tried again. */
  const unsettled = new Map<string, { until: number; found: ResolvedDestination | null }>();

  /** Forget place look-ups that are out of date, and never keep more than a few thousand. */
  function pruneLookups(now = new Date()): void {
    const before = (ttl: number) => new Date(now.getTime() - ttl).toISOString();
    q.pruneGeocode.run(before(GEOCODE_MISS_TTL_MS), before(GEOCODE_VAGUE_TTL_MS), before(GEOCODE_HIT_TTL_MS));
    q.capGeocode.run(GEOCODE_CACHE_MAX);
    for (const [key, held] of unsettled) if (held.until <= now.getTime()) unsettled.delete(key);
  }

  /**
   * Turn an event's free-text location into coordinates: a saved place whose
   * name matches, else the geocoder (answers — including "no idea" — are
   * cached in our own table so the minute job does not keep asking). No
   * answer at all is not kept. `budget` limits how many new places are looked up.
   */
  async function resolveDestination(text: string, now = new Date(), budget?: { left: number }): Promise<ResolvedDestination | null> {
    const key = normaliseText(text);
    if (!key) return null;

    const place = matchPlaceByName(text, listPlaces());
    if (place) return { name: place.name, latitude: place.latitude, longitude: place.longitude, placeId: place.id, radiusM: place.radiusM, precise: true };

    const cached = q.geocode.get(key) as GeocodeRow | undefined;
    const ttl = !cached?.found ? GEOCODE_MISS_TTL_MS : cached.precise ? GEOCODE_HIT_TTL_MS : GEOCODE_VAGUE_TTL_MS;
    if (cached && now.getTime() - Date.parse(cached.fetched_at) <= ttl) {
      return cached.found && cached.latitude !== null && cached.longitude !== null
        ? { name: cached.name ?? text, latitude: cached.latitude, longitude: cached.longitude, placeId: null, radiusM: null, precise: Boolean(cached.precise) }
        : null;
    }

    const held = unsettled.get(key);
    if (held && now.getTime() < held.until) return held.found;

    const geocode = app.services.geocode;
    if (!geocode) return null; // not cached: the geocoder may simply not be up yet
    if (budget) {
      if (budget.left <= 0) return null; // not cached: looked up on a later run
      budget.left -= 1;
    }

    const settings = app.settings.get();
    const home = settings.latitude !== null && settings.longitude !== null ? { latitude: settings.latitude, longitude: settings.longitude } : null;
    let found: ResolvedDestination | null = null;
    let unanswered = false;
    for (const candidate of geocodeCandidates(text)) {
      let results: Awaited<ReturnType<typeof geocode.search>> = [];
      try {
        if (geocode.lookup) {
          const outcome = await geocode.lookup(candidate.query);
          results = outcome.results;
          if (!ANSWERED.has(outcome.status)) unanswered = true;
        } else results = (await geocode.search(candidate.query)) ?? [];
      } catch (err) {
        unanswered = true;
        app.log.warn({ err }, 'geocoding failed');
      }
      const usable = results.filter((r) => Number.isFinite(r.latitude) && Number.isFinite(r.longitude));
      if (!usable.length) continue;
      // Several towns share a name: prefer the one nearest home.
      const best = home ? usable.reduce((a, b) => (haversineM(home, b) < haversineM(home, a) ? b : a)) : usable[0];
      found = { name: best.name, latitude: best.latitude, longitude: best.longitude, placeId: null, radiusM: null, precise: candidate.precise };
      break;
    }

    // A better match may still be there: use what was found for now, and ask again soon.
    if (unanswered) {
      unsettled.set(key, { until: now.getTime() + GEOCODE_RETRY_MS, found });
      return found;
    }
    unsettled.delete(key);
    q.putGeocode.run({
      query: key,
      found: found ? 1 : 0,
      name: found?.name ?? null,
      latitude: found?.latitude ?? null,
      longitude: found?.longitude ?? null,
      precise: found && !found.precise ? 0 : 1,
      fetched_at: now.toISOString(),
    });
    return found;
  }

  /** A sharing member's fresh position in the shape the travel maths wants. */
  function travellerFor(memberId: ID, now: Date): LeaveMember | null {
    const prefs = storedPrefs(memberId);
    if (stateOf(prefs, now) !== 'on') return null;
    const row = q.last.get(memberId) as LastRow | undefined;
    if (!row || !isFresh(row, now)) return null;
    return { memberId, latitude: row.latitude, longitude: row.longitude, placeId: row.place_id, mode: prefs.travelMode };
  }

  /** Service: minutes for a member to reach a free-text destination, or null when unknown. */
  async function travelMinutes(memberId: ID, destination: string, now = new Date()): Promise<number | null> {
    const traveller = travellerFor(memberId, now);
    if (!traveller) return null;
    const dest = await resolveDestination(destination, now);
    if (!dest) return null;
    return travelTo(traveller, dest)?.minutes ?? null;
  }

  function findOccurrence(eventId: ID, occurrenceStart: string | undefined, now: Date): EventOccurrence | null {
    const events = app.services.events;
    if (!events) return null;
    try {
      if (occurrenceStart) {
        if (isIsoDate(occurrenceStart)) {
          return events.occurrences(occurrenceStart, occurrenceStart).find((o) => o.id === eventId && o.occurrenceStart === occurrenceStart) ?? null;
        }
        const at = Date.parse(occurrenceStart);
        if (!Number.isFinite(at)) return null;
        return (
          events
            .occurrences(new Date(at - 60_000).toISOString(), new Date(at + 60_000).toISOString())
            .find((o) => o.id === eventId && !o.allDay && Date.parse(o.occurrenceStart) === at) ?? null
        );
      }
      // No occurrence named: the next (or current) one.
      const horizon = new Date(now.getTime() + 90 * 24 * 60 * 60_000);
      return events.occurrences(now.toISOString(), horizon.toISOString()).find((o) => o.id === eventId) ?? null;
    } catch (err) {
      app.log.warn({ err }, 'could not look up event for travel estimate');
      return null;
    }
  }

  /** Travel estimate for the caller to an event, from their last known position. */
  async function travelForEvent(memberId: ID | null, eventId: ID, occurrenceStart: string | undefined, now = new Date()): Promise<TravelEstimate> {
    const mode = memberId ? storedPrefs(memberId).travelMode : DEFAULT_PREFS.travelMode;
    const unknown: TravelEstimate = { available: false, distanceKm: null, minutes: null, mode, leaveAt: null };
    if (!memberId) return unknown;
    const traveller = travellerFor(memberId, now);
    if (!traveller) return unknown;
    const occ = findOccurrence(eventId, occurrenceStart, now);
    if (!occ || !occ.location?.trim()) return unknown;
    const dest = await resolveDestination(occ.location, now);
    if (!dest) return unknown;
    const travel = travelTo(traveller, dest);
    if (!travel) return unknown;
    const startMs = occ.allDay ? NaN : Date.parse(occ.occurrenceStart);
    return {
      available: true,
      distanceKm: travel.distanceKm,
      minutes: travel.minutes,
      mode,
      leaveAt: Number.isFinite(startMs) ? leaveAtFor(startMs, travel.minutes).toISOString() : null,
    };
  }

  /* ─────────────────────────── "Time to leave" ─────────────────────────── */

  function leaveMessage(nudge: LeaveNudge): { title: string; body: string; url: string } {
    const s = app.settings.get();
    const start = new Date(nudge.start);
    let time = localTime(s.timezone, start);
    if (s.timeFormat === '12h') {
      const [h, m] = time.split(':').map(Number);
      time = `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
    }
    return {
      title: `Time to leave for ${nudge.title}`,
      body: `About ${formatMinutes(nudge.minutes)} ${MODE_PHRASE[nudge.mode]} — it starts at ${time}.`,
      url: `/calendar?date=${localDate(s.timezone, start)}`,
    };
  }

  /**
   * The minute job: nudge every sharing member whose moment to set off for an
   * upcoming event has come. Returns what was sent (handy for tests).
   */
  async function runLeaveNow(now = new Date()): Promise<LeaveNudge[]> {
    q.pruneLeaveSent.run(new Date(now.getTime() - LEAVE_SENT_KEEP_MS).toISOString());
    const notify = app.services.notify;
    const events = app.services.events;
    if (!notify || !events) return [];

    const members: LeaveMember[] = (q.sharingLast.all() as (LastRow & { travel_mode: TravelMode })[])
      .filter((r) => isFresh(r, now))
      .map((r) => ({ memberId: r.member_id, latitude: r.latitude, longitude: r.longitude, placeId: r.place_id, mode: r.travel_mode }));
    if (!members.length) return [];

    const ids = new Set(members.map((m) => m.memberId));
    const occurrences = events
      .occurrences(now.toISOString(), new Date(now.getTime() + LEAVE_LOOKAHEAD_MS).toISOString())
      .filter((o) => !o.allDay && o.location?.trim() && (o.memberIds.length === 0 || o.memberIds.some((id) => ids.has(id))));
    if (!occurrences.length) return [];

    const destinations = new Map<string, ResolvedDestination | null>();
    const budget = { left: LOOKUPS_PER_RUN };
    // The family's own events first, then the soonest, so a busy subscribed calendar cannot keep them waiting.
    const inTurn = [...occurrences].sort((a, b) => Number(a.source !== 'local') - Number(b.source !== 'local') || Date.parse(a.occurrenceStart) - Date.parse(b.occurrenceStart));
    for (const occ of inTurn) {
      const key = destinationKey(occ.location);
      if (!destinations.has(key)) destinations.set(key, await resolveDestination(occ.location, now, budget));
    }

    const alreadySent = new Set((q.leaveSent.all() as { key: string }[]).map((r) => r.key));
    const nudges = planLeaveNow({ now, members, occurrences, destinations, alreadySent });
    for (const nudge of nudges) {
      q.putLeaveSent.run(nudge.key, now.toISOString());
      try {
        // Once the event has started there is nothing left to leave for.
        await notify.send({ kind: 'event', ...leaveMessage(nudge), memberIds: [nudge.memberId], pref: 'leaveNowReminders', dedupeKey: nudge.key, expiresAt: nudge.start });
      } catch (err) {
        app.log.warn({ err, key: nudge.key }, 'time-to-leave nudge could not be sent');
      }
    }
    return nudges;
  }

  return {
    getPrefs,
    setPrefs,
    childSharing,
    setChildSharing,
    roleChanged,
    getSettings,
    setSettings,
    prune,
    pruneLookups,
    forgetMember,
    recordFix,
    family,
    lastKnown,
    listPlaces,
    createPlace,
    updatePlace,
    deletePlace,
    listReminders,
    createReminder,
    updateReminder,
    deleteReminder,
    resolveDestination,
    travelMinutes,
    travelForEvent,
    runLeaveNow,
  };
}

/** "1 hour", "24 hours", "7 days". */
function hoursText(h: number): string {
  if (h % 24 === 0 && h >= 48) return `${h / 24} days`;
  return h === 1 ? '1 hour' : `${h} hours`;
}

/** Another module's service misbehaving must never break ours. */
function safely<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
