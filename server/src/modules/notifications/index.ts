import { z } from 'zod';
import type { AppNotification, NotificationPrefs, PushTestResult, UpcomingReminder } from '@homewick/shared';
import type { HomewickModule } from '../../core/types.js';
import type { AuthContext } from '../../core/types.js';
import { forbidden, nowIso, parse } from '../../core/util.js';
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
      return store.list(memberId, clampInt(req.query.limit, 50, 1, 200));
    });

    app.get('/api/notifications/unread-count', async (req): Promise<{ count: number }> => {
      const memberId = req.auth!.memberId;
      return { count: memberId ? store.unreadCount(memberId) : 0 };
    });

    app.post('/api/notifications/read', async (req) => {
      const memberId = req.auth!.memberId;
      const { ids } = parse(readSchema, req.body ?? {});
      if (!memberId) return { ok: true };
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
      return dueReminders(app, now, new Date(now.getTime() + hours * HOUR), { memberId }).map(
        ({ id, kind, title, body, url, fireAt }): UpcomingReminder => ({ id, kind, title, body, url, fireAt }),
      );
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
    app.scheduler.every('notifications-prune', 6 * HOUR, () => pruneNotifications(app), { runAtStart: true });
  },
};

export default mod;
