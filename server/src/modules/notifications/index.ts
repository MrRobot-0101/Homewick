import { z } from 'zod';
import type { AppNotification, NotificationActResult, NotificationPrefs, NotificationsShowingResult, PushTestResult, UpcomingReminder } from '@homewick/shared';
import { NOTIFICATION_ACTION_LABELS, type NotificationActionId } from '@homewick/shared';
import type { HomewickModule } from '../../core/types.js';
import type { AuthContext } from '../../core/types.js';
import { forbidden, notFound, nowIso, parse } from '../../core/util.js';
import { createRuntime } from './service.js';
import { isPushEndpoint } from './endpoints.js';
import { migrations, type SubscriptionRow } from './store.js';
import { dueReminders, pruneNotifications, runReminderTick } from './reminders.js';

export { dueReminders, runReminderTick, pruneNotifications } from './reminders.js';
export { getRuntime } from './service.js';
export { DEFAULT_PREFS } from './store.js';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time like 19:00');

const prefsSchema = z
  .object({
    eventReminders: z.boolean(),
    binReminders: z.boolean(),
    binReminderTime: hhmm,
    choreReminders: z.boolean(),
    listChanges: z.boolean(),
    dailyDigest: z.boolean(),
    dailyDigestTime: hhmm,
    leaveNowReminders: z.boolean(),
    placeReminders: z.boolean(),
    assistantBriefings: z.boolean(),
    renewalReminders: z.boolean(),
    occasionReminders: z.boolean(),
    petReminders: z.boolean(),
    medicineReminders: z.boolean(),
    tripReminders: z.boolean(),
    houseReminders: z.boolean(),
    moneyReminders: z.boolean(),
    vehicleReminders: z.boolean(),
    mealReminders: z.boolean(),
    smartHomeAlerts: z.boolean(),
    notificationActions: z.boolean(),
  })
  .partial();

const subscribeSchema = z.object({
  subscription: z.object({
    endpoint: z
      .string()
      .url()
      .max(2048)
      .refine((u) => u.startsWith('https://'), 'Push endpoints must be https')
      .refine(isPushEndpoint, 'That is not a browser push service address'),
    expirationTime: z.number().nullable().optional(),
    keys: z.object({ p256dh: z.string().min(1).max(512), auth: z.string().min(1).max(512) }),
  }),
});

/** A subscription is its owner's: the member it was saved for, or the very session that saved it. */
const ownsSubscription = (sub: SubscriptionRow, auth: AuthContext): boolean => (sub.member_id !== null && sub.member_id === auth.memberId) || sub.session_id === auth.sessionId;

const endpointSchema = z.object({ endpoint: z.string().min(1).max(2048) });
const testSchema = z.object({ endpoint: z.string().min(1).max(2048).optional() });
const readSchema = z.object({ ids: z.array(z.string().min(1).max(64)).max(500).optional() });

const actionId = z.enum(Object.keys(NOTIFICATION_ACTION_LABELS) as [NotificationActionId, ...NotificationActionId[]]);
const actSchema = z
  .object({ id: z.string().min(1).max(64).optional(), key: z.string().min(1).max(300).optional(), action: actionId })
  .refine((b) => Boolean(b.id) !== Boolean(b.key), 'Say which notification: id or key');
const showingSchema = z.object({ ids: z.array(z.string().min(1).max(64)).max(100).optional(), keys: z.array(z.string().min(1).max(300)).max(100).optional() });

const clampInt = (raw: unknown, fallback: number, min: number, max: number): number => {
  const n = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const HOUR = 3_600_000;

const mod: HomewickModule = {
  name: 'notifications',
  migrations,
  register(app) {
    const rt = createRuntime(app);
    const { store } = rt;

    app.services.notify = { send: (input) => rt.send(input) };

    /* ───────────── Push subscriptions ───────────── */

    app.get('/api/push/key', async (): Promise<{ publicKey: string }> => ({ publicKey: rt.publicKey }));

    // A touch wall display may subscribe too (it has no member, so it only hears household-wide news).
    app.post('/api/push/subscriptions', { config: { displayWritable: true } }, async (req) => {
      const { subscription } = parse(subscribeSchema, req.body);
      // A subscription belongs to the person or session that made it. Taking over an address that is already on
      // file for someone else needs the same secret the browser gave when it subscribed (the same browser signing
      // in as another person has it; someone who has only seen the address does not).
      const existing = store.subscriptionByEndpoint(subscription.endpoint);
      if (existing && !ownsSubscription(existing, req.auth!) && existing.auth !== subscription.keys.auth) {
        throw forbidden('That device is already set up for someone else');
      }
      store.upsertSubscription({
        endpoint: subscription.endpoint,
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
        memberId: req.auth!.memberId,
        sessionId: req.auth!.sessionId,
        userAgent: String(req.headers['user-agent'] ?? '').slice(0, 200),
        now: nowIso(),
      });
      return { ok: true };
    });

    // `{ endpoint }` in the body per the contract; also accepted as ?endpoint= for clients that cannot send a DELETE body.
    app.delete<{ Querystring: { endpoint?: string } }>('/api/push/subscriptions', { config: { displayWritable: true } }, async (req) => {
      const { endpoint } = parse(endpointSchema, { ...(req.query ?? {}), ...((req.body as object | null) ?? {}) });
      // Only the owner can remove a subscription; for anyone else it quietly does nothing (no hint whether it exists).
      const existing = store.subscriptionByEndpoint(endpoint);
      if (existing && ownsSubscription(existing, req.auth!)) store.deleteSubscriptionByEndpoint(endpoint);
      return { ok: true };
    });

    /* ───────────── Feed ───────────── */

    app.get<{ Querystring: { limit?: string } }>('/api/notifications', async (req): Promise<AppNotification[]> => {
      const memberId = req.auth!.memberId;
      if (!memberId) return [];
      const cache = new Map<string, unknown>();
      return store.list(memberId, clampInt(req.query.limit, 50, 1, 200)).map((row) => rt.present(row, cache));
    });

    // One notification, for the bar shown when it is tapped on a phone that has no room for buttons.
    app.get<{ Params: { id: string } }>('/api/notifications/item/:id', async (req): Promise<AppNotification> => {
      const memberId = req.auth!.memberId;
      const row = memberId ? store.own(memberId, { id: req.params.id }) : null;
      if (!row) throw notFound('That notification is no longer there');
      return rt.present(row);
    });

    // A button on a notification. It names the notification and one word; what that means is worked out here, as the
    // person who is signed in, and only for a notification that was sent to them.
    app.post('/api/notifications/act', async (req): Promise<NotificationActResult> => {
      const { id, key, action } = parse(actSchema, req.body);
      const memberId = req.auth!.memberId;
      const row = memberId ? store.own(memberId, { id, key }) : null;
      if (!row) throw notFound('That notification is no longer there');
      return rt.act(req, row, action);
    });

    // A device says which notifications it still shows and is told which to take down. A wall display may ask too.
    app.post('/api/notifications/showing', { config: { displayWritable: true } }, async (req): Promise<NotificationsShowingResult> => {
      const { ids = [], keys = [] } = parse(showingSchema, req.body ?? {});
      const { memberId, sessionId } = req.auth!;
      const now = nowIso();
      const over = (row: { ended_at: string | null; read_at: string | null; expires_at: string | null }) => Boolean(row.ended_at || row.read_at || (row.expires_at && row.expires_at <= now));
      const close: string[] = [];
      for (const id of new Set(ids)) {
        const row = memberId ? store.own(memberId, { id }) : store.anyById(id);
        // Not theirs: it was left behind by whoever used this browser before. A display's may have no record at all.
        // A display follows the thing, not one person: whether they have read theirs is their own business.
        if (row ? over(memberId ? row : { ...row, read_at: null }) : memberId) {
          close.push(id);
          store.closeForSession(id, sessionId, now);
        }
      }
      for (const key of memberId ? new Set(keys) : []) {
        const row = store.own(memberId!, { key });
        if (row && over(row)) close.push(key);
      }
      return { close };
    });

    // Swept off the screen by hand. It stays unread, but there is no need to chase it on that device later.
    app.post('/api/notifications/closed', { config: { displayWritable: true } }, async (req) => {
      const { ids = [] } = parse(showingSchema, req.body ?? {});
      const now = nowIso();
      for (const id of new Set(ids)) store.closeForSession(id, req.auth!.sessionId, now);
      return { ok: true };
    });

    app.get('/api/notifications/unread-count', async (req): Promise<{ count: number }> => {
      const memberId = req.auth!.memberId;
      return { count: memberId ? store.unreadCount(memberId) : 0 };
    });

    app.post('/api/notifications/read', async (req) => {
      const memberId = req.auth!.memberId;
      const { ids } = parse(readSchema, req.body ?? {});
      if (!memberId) return { ok: true };
      for (const id of ids ?? []) store.closeForSession(id, req.auth!.sessionId, nowIso());
      const changed = ids ? store.markRead(memberId, ids, nowIso()) : store.markAllRead(memberId, nowIso());
      if (changed) app.bus.publish('notifications');
      return { ok: true };
    });

    /* ───────────── Preferences ───────────── */

    app.get('/api/notifications/prefs', async (req): Promise<NotificationPrefs> => {
      const memberId = req.auth!.memberId;
      return memberId ? store.getPrefs(memberId) : store.getPrefs('');
    });

    app.put('/api/notifications/prefs', async (req): Promise<NotificationPrefs> => {
      const patch = parse(prefsSchema, req.body ?? {});
      const memberId = req.auth!.memberId!; // displays are read-only here, so there is always a member
      const next: NotificationPrefs = { ...store.getPrefs(memberId), ...patch };
      store.setPrefs(memberId, next, nowIso());
      app.bus.publish('notifications');
      return next;
    });

    /* ───────────── Reminders ───────────── */

    app.get<{ Querystring: { hours?: string } }>('/api/notifications/upcoming', async (req): Promise<UpcomingReminder[]> => {
      const memberId = req.auth!.memberId;
      if (!memberId) return [];
      const hours = clampInt(req.query.hours, 48, 1, 14 * 24);
      const now = new Date();
      const buttons = store.getPrefs(memberId).notificationActions;
      const cache = new Map<string, unknown>();
      return dueReminders(app, now, new Date(now.getTime() + hours * HOUR), { memberId }).map(({ id, kind, title, body, url, fireAt, about }): UpcomingReminder => {
        const actions = buttons ? rt.actionsFor(about, memberId, cache) : [];
        return { id, kind, title, body, url, fireAt, ...(actions.length ? { actions } : {}) };
      });
    });

    // The page sends this device's address so it can be told what happened to its own push, and put it right.
    app.post('/api/notifications/test', async (req): Promise<PushTestResult> => {
      const memberId = req.auth!.memberId!;
      const { endpoint } = parse(testSchema, req.body ?? {});
      // A demo server blocks every outside connection, so a push could never leave it.
      if (app.config.demo) return { ok: true, devices: 0, failed: 0, ...(endpoint ? { thisDevice: 'demo' as const } : {}) };
      const known = endpoint ? store.memberSubscriptions(memberId, nowIso()).some((s) => s.endpoint === endpoint) : false;
      const { pushed } = rt.dispatch({
        kind: 'system',
        title: 'Homewick is all set',
        body: 'This is a test. Reminders will reach this device like this one did.',
        url: '/settings/notifications',
        memberIds: [memberId],
      });
      const outcome = await pushed;
      const result: PushTestResult = { ok: true, devices: outcome.sent, failed: outcome.failed };
      if (endpoint) {
        const own = known ? outcome.byEndpoint.get(endpoint) : undefined;
        result.thisDevice = !own ? 'missing' : own === 'pruned' ? 'expired' : own;
      }
      return result;
    });

    /* ───────────── Jobs ───────────── */

    app.scheduler.every('notifications-reminders', 60_000, () => runReminderTick(app), { runAtStart: true });
    // The areas say when something changes; this catches what only time changes (a day ending, an event starting).
    let started = false;
    app.scheduler.every(
      'notifications-sweep',
      5 * 60_000,
      () => {
        if (!started) rt.clearLeftovers();
        started = true;
        rt.sweep();
      },
      { runAtStart: true },
    );
    app.scheduler.every('notifications-prune', 6 * HOUR, () => pruneNotifications(app), { runAtStart: true });
  },
};

export default mod;
