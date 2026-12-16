import type Database from 'better-sqlite3';
import type { AppNotification, ID, NotificationPrefs } from '@homewick/shared';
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
}

export const toNotification = (r: NotificationRow): AppNotification => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  body: r.body,
  url: r.url,
  createdAt: r.created_at,
  read: r.read_at !== null,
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
      `INSERT OR IGNORE INTO notifications (id, member_id, kind, title, body, url, dedupe_key, created_at, read_at)
       VALUES (@id, @member_id, @kind, @title, @body, @url, @dedupe_key, @created_at, NULL)`,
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
    touchSub: db.prepare('UPDATE push_subscriptions SET last_success_at = ? WHERE id = ?'),
    countSubs: db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions'),

    state: db.prepare('SELECT value FROM notification_state WHERE key = ?'),
    setState: db.prepare(
      'INSERT INTO notification_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    ),
  };
  // A subscription only stays live while the session that created it does: signing out of a device stops its pushes.
  const liveSession = `(s.session_id IS NULL OR EXISTS (SELECT 1 FROM sessions x WHERE x.id = s.session_id AND x.expires_at > @now))`;
  const memberSubs = db.prepare(
    `SELECT s.id, s.endpoint, s.p256dh, s.auth, s.member_id, s.session_id FROM push_subscriptions s WHERE s.member_id = @member_id AND ${liveSession}`,
  );
  const displaySubs = db.prepare(
    `SELECT s.id, s.endpoint, s.p256dh, s.auth, s.member_id, s.session_id FROM push_subscriptions s WHERE s.member_id IS NULL AND ${liveSession}`,
  );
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
      });
      return res.changes > 0 ? id : null;
    },
    list(memberId: ID, limit: number): AppNotification[] {
      return (q.list.all(memberId, limit) as NotificationRow[]).map(toNotification);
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
    displaySubscriptions(now: string): SubscriptionRow[] {
      return displaySubs.all({ now }) as SubscriptionRow[];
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
