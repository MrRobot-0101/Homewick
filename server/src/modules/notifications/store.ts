import type Database from 'better-sqlite3';
import type { AppNotification, ID, NotificationOutcome, NotificationPrefs } from '@homewick/shared';
import type { NotificationAbout } from '../../core/notification-subjects.js';
import type { Migration } from '../../core/types.js';
import { newId } from '../../core/util.js';

export const migrations: Migration[] = [
  {
    id: 'notifications-001-init',
    sql: `
      CREATE TABLE notifications (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        url TEXT NOT NULL,
        dedupe_key TEXT,
        created_at TEXT NOT NULL,
        read_at TEXT
      );
      CREATE INDEX notifications_member_created ON notifications (member_id, created_at DESC);
      CREATE UNIQUE INDEX notifications_member_dedupe ON notifications (member_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

      CREATE TABLE notification_prefs (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        prefs TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE push_subscriptions (
        id TEXT PRIMARY KEY,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
        session_id TEXT,
        user_agent TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_success_at TEXT
      );
      CREATE INDEX push_subscriptions_member ON push_subscriptions (member_id);

      CREATE TABLE push_vapid (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        public_key TEXT NOT NULL,
        private_key TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE notification_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    // The unread badge, which every open app asks for, counts only unread notifications.
    id: 'notifications-002-unread-index',
    sql: `CREATE INDEX IF NOT EXISTS notifications_unread ON notifications (member_id) WHERE read_at IS NULL;`,
  },
  {
    // What each notification is about and how it ended (core/notification-subjects.ts), and which devices were sent it.
    // Everything is optional, so an older version can still write its own rows.
    id: 'notifications-003-about',
    sql: `
      ALTER TABLE notifications ADD COLUMN about_type TEXT;
      ALTER TABLE notifications ADD COLUMN about_id TEXT;
      ALTER TABLE notifications ADD COLUMN about_date TEXT;
      ALTER TABLE notifications ADD COLUMN about_slot TEXT;
      ALTER TABLE notifications ADD COLUMN expires_at TEXT;
      ALTER TABLE notifications ADD COLUMN ended_at TEXT;
      ALTER TABLE notifications ADD COLUMN outcome TEXT;
      ALTER TABLE notifications ADD COLUMN done_by TEXT;
      CREATE INDEX notifications_waiting ON notifications (about_type) WHERE ended_at IS NULL AND about_type IS NOT NULL;
      CREATE INDEX notifications_expiring ON notifications (expires_at) WHERE ended_at IS NULL AND expires_at IS NOT NULL;

      CREATE TABLE notification_deliveries (
        notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
        subscription_id TEXT NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
        sent_at TEXT NOT NULL,
        closed_at TEXT,
        PRIMARY KEY (notification_id, subscription_id)
      ) WITHOUT ROWID;
      CREATE INDEX notification_deliveries_open ON notification_deliveries (subscription_id) WHERE closed_at IS NULL;
    `,
  },
];

/* ───────────────────────────── Preferences ───────────────────────────── */

export const DEFAULT_PREFS: NotificationPrefs = {
  eventReminders: true,
  binReminders: true,
  binReminderTime: '19:00',
  choreReminders: true,
  listChanges: true,
  dailyDigest: false,
  dailyDigestTime: '07:30',
  leaveNowReminders: true,
  placeReminders: true,
  assistantBriefings: true,
  renewalReminders: true,
  occasionReminders: true,
  petReminders: true,
  medicineReminders: true,
  tripReminders: true,
  houseReminders: true,
  moneyReminders: true,
  vehicleReminders: true,
  mealReminders: true,
  smartHomeAlerts: true,
  notificationActions: true,
};

const BOOLEAN_PREFS = [
  'eventReminders',
  'binReminders',
  'choreReminders',
  'listChanges',
  'dailyDigest',
  'leaveNowReminders',
  'placeReminders',
  'assistantBriefings',
  'renewalReminders',
  'occasionReminders',
  'petReminders',
  'medicineReminders',
  'tripReminders',
  'houseReminders',
  'moneyReminders',
  'vehicleReminders',
  'mealReminders',
  'smartHomeAlerts',
  'notificationActions',
] as const;
const TIME_PREFS = ['binReminderTime', 'dailyDigestTime'] as const;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Merge stored (possibly older / partial / hand-edited) prefs over the defaults, dropping anything malformed. */
export function normalisePrefs(stored: unknown): NotificationPrefs {
  const out: NotificationPrefs = { ...DEFAULT_PREFS };
  if (!stored || typeof stored !== 'object') return out;
  const src = stored as Record<string, unknown>;
  for (const k of BOOLEAN_PREFS) if (typeof src[k] === 'boolean') out[k] = src[k] as boolean;
  for (const k of TIME_PREFS) if (typeof src[k] === 'string' && HHMM.test(src[k] as string)) out[k] = src[k] as string;
  return out;
}

export interface NotificationRow {
  id: string;
  member_id: string;
  kind: AppNotification['kind'];
  title: string;
  body: string;
  url: string;
  dedupe_key: string | null;
  created_at: string;
  read_at: string | null;
  about_type: string | null;
  about_id: string | null;
  about_date: string | null;
  about_slot: string | null;
  expires_at: string | null;
  ended_at: string | null;
  outcome: NotificationOutcome | null;
  done_by: string | null;
}

/** What a stored notification is about, or null for one that is only news. */
export function aboutOf(r: NotificationRow): NotificationAbout | null {
  if (!r.about_type || !r.about_id) return null;
  return { type: r.about_type, id: r.about_id, ...(r.about_date ? { date: r.about_date } : {}), ...(r.about_slot ? { slot: r.about_slot } : {}) };
}

/** A device that was sent a notification and, as far as is known, still shows it. */
export interface OpenDelivery extends SubscriptionRow {
  notification_id: string;
}

export const toNotification = (r: NotificationRow): AppNotification => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  body: r.body,
  url: r.url,
  createdAt: r.created_at,
  read: r.read_at !== null,
  ...(r.outcome ? { outcome: r.outcome } : {}),
  ...(r.outcome === 'done' ? { doneBy: r.done_by } : {}),
});

export interface SubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  member_id: string | null;
  session_id: string | null;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

/** More than one person's phones, tablets and computers: the ones heard from longest ago make way. */
const MAX_SUBSCRIPTIONS_PER_MEMBER = 20;
/** A browser has one at a time; an old one can linger until the push service says it has gone. */
const MAX_SUBSCRIPTIONS_PER_SESSION = 3;

/** A wall display's subscription, with what the screen is set to show. */
export interface DisplaySubscriptionRow extends SubscriptionRow {
  display_config: string | null;
}

/** All SQL for the module, prepared once. */
export function createStore(db: Database.Database) {
  const q = {
    prefs: db.prepare('SELECT prefs FROM notification_prefs WHERE member_id = ?'),
    allPrefs: db.prepare('SELECT member_id, prefs FROM notification_prefs'),
    upsertPrefs: db.prepare(
      `INSERT INTO notification_prefs (member_id, prefs, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (member_id) DO UPDATE SET prefs = excluded.prefs, updated_at = excluded.updated_at`,
    ),

    insert: db.prepare(
      `INSERT OR IGNORE INTO notifications (id, member_id, kind, title, body, url, dedupe_key, created_at, read_at, about_type, about_id, about_date, about_slot, expires_at)
       VALUES (@id, @member_id, @kind, @title, @body, @url, @dedupe_key, @created_at, NULL, @about_type, @about_id, @about_date, @about_slot, @expires_at)`,
    ),
    byId: db.prepare('SELECT * FROM notifications WHERE member_id = ? AND id = ?'),
    anyById: db.prepare('SELECT * FROM notifications WHERE id = ?'),
    waiting: db.prepare('SELECT * FROM notifications WHERE about_type = ? AND ended_at IS NULL'),
    waitingTypes: db.prepare('SELECT DISTINCT about_type AS type FROM notifications WHERE about_type IS NOT NULL AND ended_at IS NULL'),
    expired: db.prepare('SELECT * FROM notifications WHERE expires_at <= ? AND ended_at IS NULL'),
    older: db.prepare(
      `SELECT * FROM notifications WHERE member_id = @member_id AND about_type = @about_type AND about_id = @about_id
         AND about_date IS @about_date AND about_slot IS @about_slot AND ended_at IS NULL AND id <> @id`,
    ),
    // Whatever has been dealt with is no longer unread. One that only ran out of time still is: nobody saw to it.
    end: db.prepare(
      `UPDATE notifications SET ended_at = @now, outcome = @outcome, done_by = @done_by,
         read_at = CASE WHEN @outcome = 'expired' THEN read_at ELSE COALESCE(read_at, @now) END
       WHERE id = @id AND ended_at IS NULL`,
    ),
    list: db.prepare('SELECT * FROM notifications WHERE member_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?'),
    unread: db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE member_id = ? AND read_at IS NULL'),
    readAll: db.prepare('UPDATE notifications SET read_at = ? WHERE member_id = ? AND read_at IS NULL'),
    readOne: db.prepare('UPDATE notifications SET read_at = ? WHERE member_id = ? AND id = ? AND read_at IS NULL'),
    prune: db.prepare('DELETE FROM notifications WHERE created_at < ?'),

    vapid: db.prepare('SELECT public_key, private_key FROM push_vapid WHERE id = 1'),
    insertVapid: db.prepare('INSERT OR IGNORE INTO push_vapid (id, public_key, private_key, created_at) VALUES (1, ?, ?, ?)'),

    upsertSub: db.prepare(
      `INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, member_id, session_id, user_agent, created_at, updated_at)
       VALUES (@id, @endpoint, @p256dh, @auth, @member_id, @session_id, @user_agent, @now, @now)
       ON CONFLICT (endpoint) DO UPDATE SET
         p256dh = excluded.p256dh, auth = excluded.auth, member_id = excluded.member_id,
         session_id = excluded.session_id, user_agent = excluded.user_agent, updated_at = excluded.updated_at`,
    ),
    subByEndpoint: db.prepare('SELECT id, endpoint, p256dh, auth, member_id, session_id FROM push_subscriptions WHERE endpoint = ?'),
    deleteSubByEndpoint: db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?'),
    deleteSub: db.prepare('DELETE FROM push_subscriptions WHERE id = ?'),
    capMemberSubs: db.prepare(
      `DELETE FROM push_subscriptions WHERE id IN
         (SELECT id FROM push_subscriptions WHERE member_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT -1 OFFSET ${MAX_SUBSCRIPTIONS_PER_MEMBER})`,
    ),
    capSessionSubs: db.prepare(
      `DELETE FROM push_subscriptions WHERE id IN
         (SELECT id FROM push_subscriptions WHERE session_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT -1 OFFSET ${MAX_SUBSCRIPTIONS_PER_SESSION})`,
    ),
    touchSub: db.prepare('UPDATE push_subscriptions SET last_success_at = ? WHERE id = ?'),
    countSubs: db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions'),

    state: db.prepare('SELECT value FROM notification_state WHERE key = ?'),
    setState: db.prepare(
      'INSERT INTO notification_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    ),
  };
  // A subscription only stays live while the session that created it does: signing out of a device stops its pushes.
  // Its device must be trusted too: approved, and confirmed by its admin where that is still asked for.
  const liveSession = `(s.session_id IS NULL OR EXISTS (SELECT 1 FROM sessions x JOIN devices v ON v.id = x.device_id
    WHERE x.id = s.session_id AND x.expires_at > @now AND v.status = 'approved' AND NOT (v.requested_via = 'migrated' AND v.decided_at IS NULL)))`;
  const memberSubs = db.prepare(
    `SELECT s.id, s.endpoint, s.p256dh, s.auth, s.member_id, s.session_id FROM push_subscriptions s WHERE s.member_id = @member_id AND ${liveSession}`,
  );
  const displaySubs = db.prepare(
    `SELECT s.id, s.endpoint, s.p256dh, s.auth, s.member_id, s.session_id,
        (SELECT l.config FROM sessions x JOIN display_links l ON l.id = x.display_link_id WHERE x.id = s.session_id) AS display_config
       FROM push_subscriptions s WHERE s.member_id IS NULL AND ${liveSession}`,
  );
  const deliveries = {
    // A wall display can be sent a notification with no stored row behind it: there is nothing to follow then. Nor is
    // there if somebody else has signed in on that browser since it was sent.
    add: db.prepare(
      `INSERT INTO notification_deliveries (notification_id, subscription_id, sent_at)
       SELECT @notification_id, @subscription_id, @now
        WHERE EXISTS (SELECT 1 FROM notifications WHERE id = @notification_id)
          AND EXISTS (SELECT 1 FROM push_subscriptions WHERE id = @subscription_id AND member_id IS @member_id)
       ON CONFLICT (notification_id, subscription_id) DO UPDATE SET sent_at = excluded.sent_at, closed_at = NULL`,
    ),
    // Dealt with, but still on this device's screen as far as is known.
    leftOn: db.prepare(
      `SELECT d.notification_id AS id FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
        WHERE d.subscription_id = ? AND d.closed_at IS NULL AND n.ended_at IS NOT NULL AND d.sent_at > ? ORDER BY d.sent_at DESC LIMIT 50`,
    ),
    uncleared: db.prepare(
      `SELECT DISTINCT d.notification_id AS id FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
        WHERE d.closed_at IS NULL AND d.sent_at > ? AND n.ended_at IS NOT NULL AND n.outcome <> 'expired'`,
    ),
    openFor: db.prepare(
      `SELECT s.id, s.endpoint, s.p256dh, s.auth, s.member_id, s.session_id, d.notification_id
         FROM notification_deliveries d JOIN push_subscriptions s ON s.id = d.subscription_id
        WHERE d.notification_id = @notification_id AND d.closed_at IS NULL AND d.sent_at > @since AND ${liveSession}`,
    ),
    // What a browser was sent belongs to whoever was using it then. Whoever signs in next must not be told about it.
    forgetOther: db.prepare(
      `DELETE FROM notification_deliveries
        WHERE subscription_id IN (SELECT id FROM push_subscriptions WHERE endpoint = @endpoint AND member_id IS NOT @member_id)`,
    ),
    close: db.prepare('UPDATE notification_deliveries SET closed_at = ? WHERE notification_id = ? AND subscription_id = ? AND closed_at IS NULL'),
    closeForSession: db.prepare(
      `UPDATE notification_deliveries SET closed_at = ? WHERE notification_id = ? AND closed_at IS NULL
         AND subscription_id IN (SELECT id FROM push_subscriptions WHERE session_id = ?)`,
    ),
  };
  const pruneOrphanSubs = db.prepare(
    `DELETE FROM push_subscriptions WHERE session_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM sessions x WHERE x.id = push_subscriptions.session_id AND x.expires_at > ?)`,
  );

  return {
    /* prefs */
    getPrefs(memberId: ID): NotificationPrefs {
      const row = q.prefs.get(memberId) as { prefs: string } | undefined;
      if (!row) return { ...DEFAULT_PREFS };
      try {
        return normalisePrefs(JSON.parse(row.prefs));
      } catch {
        return { ...DEFAULT_PREFS };
      }
    },
    setPrefs(memberId: ID, prefs: NotificationPrefs, now: string): void {
      q.upsertPrefs.run(memberId, JSON.stringify(prefs), now);
    },

    /* feed */
    /** Returns the stored row id, or null when `dedupeKey` already exists for this member. */
    insertNotification(input: {
      memberId: ID;
      kind: AppNotification['kind'];
      title: string;
      body: string;
      url: string;
      dedupeKey: string | null;
      createdAt: string;
      about?: NotificationAbout | null;
      expiresAt?: string | null;
    }): string | null {
      const id = newId();
      const res = q.insert.run({
        id,
        member_id: input.memberId,
        kind: input.kind,
        title: input.title,
        body: input.body,
        url: input.url,
        dedupe_key: input.dedupeKey,
        created_at: input.createdAt,
        about_type: input.about?.type ?? null,
        about_id: input.about?.id ?? null,
        about_date: input.about?.date ?? null,
        about_slot: input.about?.slot ?? null,
        expires_at: input.expiresAt ?? null,
      });
      return res.changes > 0 ? id : null;
    },
    list(memberId: ID, limit: number): NotificationRow[] {
      return q.list.all(memberId, limit) as NotificationRow[];
    },
    /** One of this member's own. Anyone else's reads as not there. */
    own(memberId: ID, id: ID): NotificationRow | null {
      return (q.byId.get(memberId, id) as NotificationRow | undefined) ?? null;
    },
    anyById(id: ID): NotificationRow | null {
      return (q.anyById.get(id) as NotificationRow | undefined) ?? null;
    },

    /* waiting and ended */
    waiting(type: string): NotificationRow[] {
      return q.waiting.all(type) as NotificationRow[];
    },
    waitingTypes(): string[] {
      return (q.waitingTypes.all() as { type: string }[]).map((r) => r.type);
    },
    expired(now: string): NotificationRow[] {
      return q.expired.all(now) as NotificationRow[];
    },
    /** Earlier notifications to the same person about the same thing, still waiting. */
    olderAbout(memberId: ID, about: NotificationAbout, exceptId: ID): NotificationRow[] {
      return q.older.all({ member_id: memberId, about_type: about.type, about_id: about.id, about_date: about.date ?? null, about_slot: about.slot ?? null, id: exceptId }) as NotificationRow[];
    },
    /** False when it had already ended. */
    end(id: ID, outcome: NotificationOutcome, doneBy: ID | null, now: string): boolean {
      return q.end.run({ id, outcome, done_by: doneBy, now }).changes > 0;
    },

    /* what each device shows */
    /** `sub` as it was when the push was sent: it may belong to somebody else by the time the push is accepted. */
    recordDelivery(notificationId: ID, sub: { id: string; member_id: ID | null }, now: string): void {
      deliveries.add.run({ notification_id: notificationId, subscription_id: sub.id, member_id: sub.member_id, now });
    },
    leftOn(subscriptionId: string, since: string): ID[] {
      return (deliveries.leftOn.all(subscriptionId, since) as { id: ID }[]).map((r) => r.id);
    },
    /** Settled, but some device may still show it. */
    unclearedSince(since: string): ID[] {
      return (deliveries.uncleared.all(since) as { id: ID }[]).map((r) => r.id);
    },
    openDeliveries(notificationId: ID, since: string, now: string): OpenDelivery[] {
      return deliveries.openFor.all({ notification_id: notificationId, since, now }) as OpenDelivery[];
    },
    closeDelivery(notificationId: ID, subscriptionId: string, now: string): void {
      deliveries.close.run(now, notificationId, subscriptionId);
    },
    /** This browser no longer shows it. */
    closeForSession(notificationId: ID, sessionId: string, now: string): void {
      deliveries.closeForSession.run(now, notificationId, sessionId);
    },
    unreadCount(memberId: ID): number {
      return (q.unread.get(memberId) as { n: number }).n;
    },
    markAllRead(memberId: ID, now: string): number {
      return q.readAll.run(now, memberId).changes;
    },
    markRead(memberId: ID, ids: ID[], now: string): number {
      let changed = 0;
      db.transaction(() => {
        for (const id of ids) changed += q.readOne.run(now, memberId, id).changes;
      })();
      return changed;
    },
    pruneNotifications(before: string): number {
      return q.prune.run(before).changes;
    },

    /* push */
    getVapid(): VapidKeys | null {
      const row = q.vapid.get() as { public_key: string; private_key: string } | undefined;
      return row ? { publicKey: row.public_key, privateKey: row.private_key } : null;
    },
    saveVapid(keys: VapidKeys, now: string): void {
      q.insertVapid.run(keys.publicKey, keys.privateKey, now);
    },
    upsertSubscription(input: {
      endpoint: string;
      p256dh: string;
      auth: string;
      memberId: ID | null;
      sessionId: string | null;
      userAgent: string;
      now: string;
    }): void {
      db.transaction(() => {
        deliveries.forgetOther.run({ endpoint: input.endpoint, member_id: input.memberId });
        q.upsertSub.run({
          id: newId(),
          endpoint: input.endpoint,
          p256dh: input.p256dh,
          auth: input.auth,
          member_id: input.memberId,
          session_id: input.sessionId,
          user_agent: input.userAgent,
          now: input.now,
        });
        if (input.sessionId) q.capSessionSubs.run(input.sessionId);
        if (input.memberId) q.capMemberSubs.run(input.memberId);
      })();
    },
    deleteSubscriptionByEndpoint(endpoint: string): number {
      return q.deleteSubByEndpoint.run(endpoint).changes;
    },
    subscriptionByEndpoint(endpoint: string): SubscriptionRow | null {
      return (q.subByEndpoint.get(endpoint) as SubscriptionRow | undefined) ?? null;
    },
    deleteSubscription(id: string): void {
      q.deleteSub.run(id);
    },
    touchSubscription(id: string, now: string): void {
      q.touchSub.run(now, id);
    },
    memberSubscriptions(memberId: ID, now: string): SubscriptionRow[] {
      return memberSubs.all({ member_id: memberId, now }) as SubscriptionRow[];
    },
    displaySubscriptions(now: string): DisplaySubscriptionRow[] {
      return displaySubs.all({ now }) as DisplaySubscriptionRow[];
    },
    pruneOrphanSubscriptions(now: string): number {
      return pruneOrphanSubs.run(now).changes;
    },
    subscriptionCount(): number {
      return (q.countSubs.get() as { n: number }).n;
    },

    /* state */
    getState(key: string): string | null {
      return (q.state.get(key) as { value: string } | undefined)?.value ?? null;
    },
    setState(key: string, value: string): void {
      q.setState.run(key, value);
    },
  };
}

export type Store = ReturnType<typeof createStore>;
