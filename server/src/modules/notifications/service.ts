import { moduleForKind } from '../../core/modules.js';
import https from 'node:https';
import webpush from 'web-push';
import type { FastifyInstance } from 'fastify';
import type { AppNotification, ID, NotificationPrefs } from '@homewick/shared';
import type { Services } from '../../core/types.js';
import { guardedLookup } from '../../core/outbound.js';
import { newId, nowIso } from '../../core/util.js';
import { isPushEndpoint } from './endpoints.js';
import { createStore, type Store, type SubscriptionRow, type VapidKeys } from './store.js';

export type NotifyInput = Parameters<NonNullable<Services['notify']>['send']>[0];

/** Which preference switch gates each kind when the caller does not name one. `system` and `security` are always delivered. */
const PREF_BY_KIND: Record<AppNotification['kind'], keyof NotificationPrefs | null> = {
  event: 'eventReminders',
  bin: 'binReminders',
  chore: 'choreReminders',
  list: 'listChanges',
  digest: 'dailyDigest',
  renewal: 'renewalReminders',
  occasion: 'occasionReminders',
  pet: 'petReminders',
  medicine: 'medicineReminders',
  trip: 'tripReminders',
  house: 'houseReminders',
  money: 'moneyReminders',
  vehicle: 'vehicleReminders',
  meal: 'mealReminders',
  smarthome: 'smartHomeAlerts',
  system: null,
  // Device requests are always delivered to admins: a security decision is waiting.
  security: null,
};

/** What the service worker receives in a push message. */
export interface PushPayload {
  title: string;
  body: string;
  url: string;
  kind: AppNotification['kind'];
  id: string;
}

/** One subscription's push: accepted, gone (404/410, deleted), credentials refused (401/403) or another failure. */
export type PushResult = 'sent' | 'pruned' | 'rejected' | 'failed';

export interface PushOutcome {
  sent: number;
  /** Subscriptions the push service reported as gone (404/410); they have been deleted. */
  pruned: number;
  /** Includes credentials refused. */
  failed: number;
  /** Each subscription's result, by its address. */
  byEndpoint: Map<string, PushResult>;
}

export interface DispatchResult {
  /** One stored notification per recipient that passed prefs + dedupe. */
  created: { memberId: ID; id: ID }[];
  /** Settles when every push attempt has finished. Never rejects. */
  pushed: Promise<PushOutcome>;
}

export interface DispatchOptions {
  /** How long the push service may hold the message for an offline device. A reminder that has gone stale should not arrive late. */
  ttlSeconds?: number;
}

export interface NotificationsRuntime {
  store: Store;
  publicKey: string;
  /** Store + push. Synchronous for the database part; the returned `pushed` promise tracks delivery. */
  dispatch(input: NotifyInput, opts?: DispatchOptions): DispatchResult;
  /** The cross-module service: never throws, does not wait for the push services. */
  send(input: NotifyInput): Promise<void>;
  /** Resolves once every in-flight push has settled (tests, shutdown). */
  idle(): Promise<void>;
}

const runtimes = new WeakMap<FastifyInstance, NotificationsRuntime>();

/** The module's per-app state; available once the module has registered. */
export function getRuntime(app: FastifyInstance): NotificationsRuntime {
  const rt = runtimes.get(app);
  if (!rt) throw new Error('notifications module is not registered on this app');
  return rt;
}

const PUSH_TTL_SECONDS = 24 * 60 * 60;
const PUSH_TIMEOUT_MS = 10_000;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * VAPID "subject": a contact URL the push services can use. Overridable with
 * VAPID_SUBJECT; otherwise the public https URL when there is one. (Apple
 * rejects localhost subjects, hence the neutral mailto fallback.)
 */
function vapidSubject(app: FastifyInstance): string {
  const fromEnv = process.env.VAPID_SUBJECT?.trim();
  if (fromEnv && /^(mailto:|https:\/\/)/.test(fromEnv)) return fromEnv;
  const pub = app.config.publicUrl;
  if (pub.startsWith('https://') && !/^https:\/\/localhost([:/]|$)/.test(pub)) return pub;
  return 'mailto:homewick@homewick.invalid';
}

/**
 * Homewick Cloud households have no direct internet access: the engine gives each one a relay to a push-only proxy
 * on the host (`HOMEWICK_PUSH_PROXY=http://<gateway>:<port>`), which allows only the browser makers' push services
 * on port 443. Push uses it when set; nothing else does. Only a plain http:// proxy address with a port is accepted:
 * anything else is ignored (and logged), so a mistyped value cannot point pushes somewhere unexpected.
 */
export function pushProxy(raw = process.env.HOMEWICK_PUSH_PROXY): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' || !u.hostname || !u.port || u.username || u.password || (u.pathname !== '/' && u.pathname !== '')) return null;
    return `http://${u.host}`;
  } catch {
    return null;
  }
}

function loadOrCreateVapid(store: Store): VapidKeys {
  const existing = store.getVapid();
  if (existing) return existing;
  store.saveVapid(webpush.generateVAPIDKeys(), nowIso());
  // Re-read so that two processes racing on first boot agree on the winner.
  return store.getVapid()!;
}

export function createRuntime(app: FastifyInstance): NotificationsRuntime {
  const store = createStore(app.db);
  const vapid = loadOrCreateVapid(store);
  const subject = vapidSubject(app);
  const inFlight = new Set<Promise<unknown>>();
  let closed = false;
  const idle = async () => {
    while (inFlight.size) await Promise.allSettled([...inFlight]);
  };
  // Let in-flight pushes settle (briefly) before the database closes underneath them; after that they must not touch it.
  app.addHook('preClose', async () => {
    await Promise.race([idle(), new Promise((resolve) => setTimeout(resolve, 2_000).unref())]);
    closed = true;
  });
  const hostOf = (endpoint: string) => {
    try {
      return new URL(endpoint).host;
    } catch {
      return 'unknown';
    }
  };
  const bookkeeping = (what: string, fn: () => void) => {
    if (closed) return;
    try {
      fn();
    } catch (err) {
      app.log.warn({ err }, `push bookkeeping failed: ${what}`);
    }
  };

  // Pushes are only ever sent over connections whose address was checked: the push service's name must resolve to public addresses.
  const agent = new https.Agent({ lookup: guardedLookup as never });
  // Through the host's push relay instead (Homewick Cloud): it resolves the name and applies the same public-address rule.
  const proxy = pushProxy();
  if (process.env.HOMEWICK_PUSH_PROXY?.trim() && !proxy) app.log.warn('HOMEWICK_PUSH_PROXY is not an http://host:port address; sending push directly');

  async function pushOne(sub: SubscriptionRow, payload: string, urgency: 'normal' | 'high', ttl: number): Promise<PushResult> {
    // A subscription saved before addresses were limited to the browser makers' push services is dropped, never sent to.
    if (!isPushEndpoint(sub.endpoint)) {
      bookkeeping('prune', () => store.deleteSubscription(sub.id));
      return 'pruned';
    }
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
        vapidDetails: { subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        TTL: ttl,
        urgency,
        timeout: PUSH_TIMEOUT_MS,
        ...(proxy ? { proxy } : { agent }),
      });
      bookkeeping('touch', () => store.touchSubscription(sub.id, nowIso()));
      return 'sent';
    } catch (err) {
      const status = (err as { statusCode?: number } | null)?.statusCode;
      if (status === 404 || status === 410) {
        // The browser unsubscribed or the subscription expired: forget it.
        bookkeeping('prune', () => store.deleteSubscription(sub.id));
        return 'pruned';
      }
      app.log.warn({ err, status, endpoint: hostOf(sub.endpoint) }, 'web push failed');
      // 401/403: the push service refused this server's key for the subscription (made with an older key). The device
      // can fix that by subscribing again; anything else is the server's connection or the push service.
      return status === 401 || status === 403 ? 'rejected' : 'failed';
    }
  }

  function pushAll(jobs: { sub: SubscriptionRow; payload: PushPayload }[], urgency: 'normal' | 'high', ttl: number): Promise<PushOutcome> {
    const outcome: PushOutcome = { sent: 0, pruned: 0, failed: 0, byEndpoint: new Map() };
    if (!jobs.length) return Promise.resolve(outcome);
    const p = Promise.all(
      jobs.map(async ({ sub, payload }) => {
        const result = await pushOne(sub, JSON.stringify(payload), urgency, ttl).catch(() => 'failed' as const);
        outcome[result === 'rejected' ? 'failed' : result] += 1;
        outcome.byEndpoint.set(sub.endpoint, result);
      }),
    ).then(
      () => outcome,
      () => outcome,
    );
    void p.then((o) => {
      if (closed || o.sent + o.failed === 0) return;
      // Health for Settings → Integrations: push services (Google, Mozilla, Apple) answering or not.
      bookkeeping('health', () =>
        app.services.health?.report('push', {
          status: o.failed === 0 ? 'ok' : o.sent === 0 ? 'error' : 'warning',
          ok: o.sent > 0,
          message:
            o.failed === 0
              ? `Notifications delivered to ${o.sent} device${o.sent === 1 ? '' : 's'}`
              : o.sent === 0
                ? `Notifications couldn't be delivered to ${o.failed} device${o.failed === 1 ? '' : 's'}. Check the server can reach the internet.`
                : `Some notifications couldn't be delivered (${o.failed} of ${o.sent + o.failed} devices).`,
          verified: false,
          detail: { sent: o.sent, failed: o.failed, removed: o.pruned },
        }),
      );
    });
    inFlight.add(p);
    void p.finally(() => inFlight.delete(p));
    return p;
  }

  function dispatch(input: NotifyInput, opts: DispatchOptions = {}): DispatchResult {
    const title = clip(String(input.title ?? '').trim() || 'Homewick', 200);
    const body = clip(String(input.body ?? '').trim(), 1000);
    const url = String(input.url ?? '').trim() || '/';
    const dedupeKey = input.dedupeKey ? String(input.dedupeKey) : null;
    const prefKey = input.pref ?? PREF_BY_KIND[input.kind] ?? null;
    const now = nowIso();

    const known = app.listMembers().map((m) => m.id);
    const targeted = Boolean(input.memberIds && input.memberIds.length > 0);
    const wanted = targeted ? new Set(input.memberIds) : null;
    const recipients = known.filter((id) => (!wanted || wanted.has(id)) && id !== input.exceptMemberId);

    const created: { memberId: ID; id: ID }[] = [];
    app.db.transaction(() => {
      for (const memberId of recipients) {
        if (prefKey && !store.getPrefs(memberId)[prefKey]) continue;
        const id = store.insertNotification({ memberId, kind: input.kind, title, body, url, dedupeKey, createdAt: now });
        if (id) created.push({ memberId, id });
      }
    })();
    if (created.length) app.bus.publish('notifications');

    // Payloads must stay well under the ~4 KB push limit once encrypted.
    const payload = (id: string): PushPayload => ({ title: clip(title, 120), body: clip(body, 400), url, kind: input.kind, id });
    const jobs: { sub: SubscriptionRow; payload: PushPayload }[] = [];
    for (const c of created) {
      for (const sub of store.memberSubscriptions(c.memberId, now)) jobs.push({ sub, payload: payload(c.id) });
    }
    // Wall displays have no member: they only hear household-wide news, and never a repeat of a deduped one.
    if (!targeted && (created.length > 0 || !dedupeKey)) {
      const displayId = created[0]?.id ?? newId();
      for (const sub of store.displaySubscriptions(now)) jobs.push({ sub, payload: payload(displayId) });
    }
    const urgency = input.kind === 'event' || input.kind === 'bin' || input.kind === 'chore' ? 'high' : 'normal';
    return { created, pushed: pushAll(jobs, urgency, Math.min(PUSH_TTL_SECONDS, Math.max(1, Math.floor(opts.ttlSeconds ?? PUSH_TTL_SECONDS)))) };
  }

  const runtime: NotificationsRuntime = {
    store,
    publicKey: vapid.publicKey,
    dispatch,
    async send(input) {
      try {
        // An area the household has switched off stays quiet.
        const area = moduleForKind(input.kind);
        if (area && !app.moduleEnabled(area)) return;
        dispatch(input);
      } catch (err) {
        app.log.error({ err, kind: input?.kind }, 'notify.send failed');
      }
    },
    idle,
  };
  runtimes.set(app, runtime);
  return runtime;
}
