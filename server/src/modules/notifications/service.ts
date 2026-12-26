import { cleanDisplayConfig, DEFAULT_DISPLAY_CONFIG, withAreas } from '../../core/devices.js';
import { moduleForKind } from '../../core/modules.js';
import https from 'node:https';
import webpush from 'web-push';
import type { FastifyInstance } from 'fastify';
import type { AppNotification, ID, ModuleKey, NotificationActionId, NotificationActResult, NotificationOutcome, NotificationPrefs } from '@homewick/shared';
import type { FastifyRequest } from 'fastify';
import { subjectHandler, typesForTopic, type SubjectState } from '../../core/notification-subjects.js';
import type { Services } from '../../core/types.js';
import { guardedLookup } from '../../core/outbound.js';
import { HttpError, httpError, newId, notFound, nowIso } from '../../core/util.js';
import { isPushEndpoint, mayClearRemotely } from './endpoints.js';
import { aboutOf, createStore, toNotification, type NotificationRow, type OpenDelivery, type Store, type SubscriptionRow, type VapidKeys } from './store.js';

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
  /** Buttons to show, as words the service worker knows. Never an address or anything about the thing itself. */
  actions?: NotificationActionId[];
  /** Other notifications to take down: they have been dealt with. */
  clear?: string[];
  /**
   * Set when taking those down is all this push is for. `title` and `body` then say what happened, for a browser that insists
   * on showing something, and for a service worker from before this existed.
   */
  clearOnly?: true;
  /** The member's unread count, for the number on the app's icon. */
  unread?: number;
  /** The member it is for: only they are shown it in full. A wall display's has none. */
  to?: ID;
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
  /** The notification as its member sees it now: what they can do about it, or how it ended. */
  present(row: NotificationRow, cache?: Map<string, unknown>): AppNotification;
  /** Do what a button says. Throws when it cannot be done; the notification then stays. */
  act(req: FastifyRequest, row: NotificationRow, action: NotificationActionId): Promise<NotificationActResult>;
  /** End every waiting notification whose thing has been dealt with. All types, or just these. Returns how many ended. */
  sweep(types?: Iterable<string>, justDone?: { row: NotificationRow; by: ID }): number;
  /** Once, at start-up: take down what was settled just before the last shutdown. */
  clearLeftovers(): void;
  /** Run any sweep and any clearing pushes that are waiting for their moment (tests, shutdown). */
  flush(): void;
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
/** How many of one notification's pushes are on their way at once. */
const PUSHES_AT_ONCE = 6;
/** Changes come in bursts (tick, points, activity): look once they settle. */
const SWEEP_DELAY_MS = 200;
/** A device with Homewick open takes its own notifications down in this time, so it does not need a push for it. */
const CLEAR_DELAY_MS = 8_000;
/** A push is held for a day at most, so older ones are not worth chasing. */
const CLEAR_WITHIN_MS = 48 * 60 * 60_000;
/** A push has to stay well under 4 KB, or the push service refuses it and nothing is cleared. */
const CLEAR_PER_PUSH = 50;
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
    if (sweepTimer) clearTimeout(sweepTimer);
    if (clearTimer) clearTimeout(clearTimer);
    unwatch();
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
    const one = async ({ sub, payload }: (typeof jobs)[number]) => {
      const result = await pushOne(sub, JSON.stringify(payload), urgency, ttl).catch(() => 'failed' as const);
      if (result === 'sent') {
        bookkeeping('delivery', () => {
          const now = nowIso();
          if (!payload.clearOnly) {
            store.recordDelivery(payload.id, sub, now);
            // Settled while this was on its way: the clearing push went round without this device, so it goes again.
            const row = store.anyById(payload.id);
            if (row?.ended_at && (row.outcome === 'done' || row.outcome === 'gone')) clearSoon(row.id);
          }
          for (const id of payload.clear ?? []) store.closeDelivery(id, sub.id, now);
        });
      }
      outcome[result === 'rejected' ? 'failed' : result] += 1;
      outcome.byEndpoint.set(sub.endpoint, result);
    };
    let next = 0;
    const worker = async () => {
      // Nothing new is started once the server is closing.
      while (next < jobs.length && !closed) await one(jobs[next++]!);
    };
    const p = Promise.all(Array.from({ length: Math.min(PUSHES_AT_ONCE, jobs.length) }, worker)).then(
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

  /** The same areas the server lets that screen open (null: all of them). */
  function displayShows(config: string | null, area: ModuleKey): boolean {
    let chosen = DEFAULT_DISPLAY_CONFIG;
    try {
      if (config) chosen = cleanDisplayConfig(JSON.parse(config));
    } catch {
      /* unreadable settings count as the usual ones, as when it signs in */
    }
    const { areas } = withAreas(app, chosen);
    return areas === null || areas.includes(area);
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

    const about = input.about ?? null;
    const created: { memberId: ID; id: ID }[] = [];
    app.db.transaction(() => {
      for (const memberId of recipients) {
        if (prefKey && !store.getPrefs(memberId)[prefKey]) continue;
        const id = store.insertNotification({ memberId, kind: input.kind, title, body, url, dedupeKey, createdAt: now, about, expiresAt: input.expiresAt ?? null });
        if (!id) continue;
        created.push({ memberId, id });
        // "Not logged yet" takes the place of "time for…": one thing never has two notifications waiting.
        if (about) for (const old of store.olderAbout(memberId, about, id)) store.end(old.id, 'replaced', null, now);
      }
    })();
    if (created.length) app.bus.publish('notifications');

    // Payloads must stay well under the ~4 KB push limit once encrypted.
    const payload = (id: string): PushPayload => ({ title: clip(title, 120), body: clip(body, 400), url, kind: input.kind, id });
    const jobs: { sub: SubscriptionRow; payload: PushPayload }[] = [];
    const cache = new Map<string, unknown>();
    const since = new Date(Date.now() - CLEAR_WITHIN_MS).toISOString();
    for (const c of created) {
      const subs = store.memberSubscriptions(c.memberId, now);
      if (!subs.length) continue;
      const actions = store.getPrefs(c.memberId).notificationActions ? actionsFor(about ?? undefined, c.memberId, cache) : [];
      const unread = store.unreadCount(c.memberId);
      for (const sub of subs) {
        // Anything this device still shows that has since been dealt with goes with it. This is the one moment an iPhone allows.
        const clear = store.leftOn(sub.id, since);
        jobs.push({ sub, payload: { ...payload(c.id), to: c.memberId, unread, ...(actions.length ? { actions } : {}), ...(clear.length ? { clear } : {}) } });
      }
    }
    // Wall displays have no member: they only hear household-wide news, and never a repeat of a deduped one.
    if (!targeted && (created.length > 0 || !dedupeKey)) {
      const displayId = created[0]?.id ?? newId();
      const area = moduleForKind(input.kind);
      for (const sub of store.displaySubscriptions(now)) {
        if (area && !displayShows(sub.display_config, area)) continue;
        jobs.push({ sub, payload: payload(displayId) });
      }
    }
    const urgency = input.kind === 'event' || input.kind === 'bin' || input.kind === 'chore' ? 'high' : 'normal';
    return { created, pushed: pushAll(jobs, urgency, Math.min(PUSH_TTL_SECONDS, Math.max(1, Math.floor(opts.ttlSeconds ?? PUSH_TTL_SECONDS)))) };
  }

  /* ───────────── Is it still waiting? ───────────── */

  const passed = (row: NotificationRow, now: string) => row.expires_at !== null && row.expires_at <= now;

  /** Ask the area that owns it. Anything short of a clear answer means it is still waiting. */
  function stateOf(row: NotificationRow, cache: Map<string, unknown>): SubjectState {
    const about = aboutOf(row);
    if (!about) return { open: true };
    const area = moduleForKind(row.kind);
    if (area && !app.moduleEnabled(area)) return { open: false, how: 'gone' };
    return askHandler(about, row.member_id, cache);
  }
  function askHandler(about: NonNullable<NotifyInput['about']>, memberId: ID, cache: Map<string, unknown>): SubjectState {
    try {
      return subjectHandler(app, about.type)?.state(about, memberId, cache) ?? { open: true };
    } catch (err) {
      app.log.warn({ err, subject: about.type }, 'could not tell whether a notification still matters; leaving it');
      return { open: true };
    }
  }

  function actionsFor(about: NotifyInput['about'], memberId: ID, cache = new Map<string, unknown>()): NotificationActionId[] {
    if (!about || !subjectHandler(app, about.type)?.act) return [];
    const state = askHandler(about, memberId, cache);
    return state.open ? (state.actions ?? []) : [];
  }

  function present(row: NotificationRow, cache = new Map<string, unknown>()): AppNotification {
    const base = toNotification(row);
    if (row.ended_at || passed(row, nowIso())) return base.outcome ? base : row.ended_at ? base : { ...base, outcome: 'expired' };
    const about = aboutOf(row);
    if (!about) return base;
    const state = stateOf(row, cache);
    if (!state.open || !state.actions?.length || !subjectHandler(app, about.type)?.act) return base;
    return { ...base, actions: state.actions };
  }

  function sweep(types?: Iterable<string>, justDone?: { row: NotificationRow; by: ID }): number {
    const now = nowIso();
    const cache = new Map<string, unknown>();
    const ended: { row: NotificationRow; outcome: NotificationOutcome; by: ID | null }[] = [];
    for (const type of new Set(types ?? store.waitingTypes())) {
      if (!subjectHandler(app, type)) continue;
      for (const row of store.waiting(type)) {
        const state = stateOf(row, cache);
        if (state.open) continue;
        // The area usually knows who did it. When it does not (a thing that simply left its list), whoever just pressed
        // the button did, for that thing only.
        const same = justDone && row.about_id === justDone.row.about_id && row.about_date === justDone.row.about_date && row.about_slot === justDone.row.about_slot;
        const how = same && state.how === 'gone' ? 'done' : state.how;
        const by = !state.open && state.how === 'done' ? state.by : undefined;
        ended.push({ row, outcome: how, by: how === 'done' ? (by ?? (same ? justDone.by : null)) : null });
      }
    }
    if (!types) for (const row of store.expired(now)) if (!ended.some((e) => e.row.id === row.id)) ended.push({ row, outcome: 'expired', by: null });
    if (!ended.length) return 0;
    const changed: typeof ended = [];
    app.db.transaction(() => {
      for (const e of ended) if (store.end(e.row.id, e.outcome, e.by, now)) changed.push(e);
    })();
    if (!changed.length) return 0;
    app.bus.publish('notifications');
    // Only what somebody dealt with is worth a push. One that ran out of time goes when the device next hears from us.
    for (const e of changed) if (e.outcome !== 'expired') clearSoon(e.row.id);
    return changed.length;
  }

  let sweepTimer: NodeJS.Timeout | null = null;
  const sweepTypes = new Set<string>();
  function runSweep(): void {
    if (sweepTimer) clearTimeout(sweepTimer);
    sweepTimer = null;
    if (closed || !sweepTypes.size) return;
    const types = [...sweepTypes];
    sweepTypes.clear();
    try {
      sweep(types);
    } catch (err) {
      app.log.error({ err }, 'checking which notifications still matter failed');
    }
  }
  const unwatch = app.bus.watch((topic) => {
    if (topic === 'notifications') return;
    // Switching an area off or on, or changing who is in the family, can settle any of them.
    const types = topic === 'settings' || topic === 'members' ? store.waitingTypes() : typesForTopic(app, topic);
    for (const type of types) sweepTypes.add(type);
    if (sweepTypes.size && !sweepTimer) (sweepTimer = setTimeout(runSweep, SWEEP_DELAY_MS)).unref();
  });

  /* ───────────── Taking it down elsewhere ───────────── */

  let clearTimer: NodeJS.Timeout | null = null;
  const toClear = new Set<ID>();
  function clearSoon(id: ID): void {
    toClear.add(id);
    if (!clearTimer) (clearTimer = setTimeout(runClear, CLEAR_DELAY_MS)).unref();
  }
  /** Settled just before Homewick was restarted: the devices still showing those have not been told yet. */
  function clearLeftovers(): void {
    for (const id of store.unclearedSince(new Date(Date.now() - CLEAR_WITHIN_MS).toISOString())) clearSoon(id);
  }
  /** One push per device for everything settled in the last few seconds, and only to devices still showing some of it. */
  function runClear(): void {
    if (clearTimer) clearTimeout(clearTimer);
    clearTimer = null;
    if (closed || !toClear.size) return;
    const ids = [...toClear];
    toClear.clear();
    // A demo server blocks every outside connection, so a push could never leave it.
    if (app.config.demo) return;
    try {
      const now = nowIso();
      const since = new Date(Date.now() - CLEAR_WITHIN_MS).toISOString();
      const byDevice = new Map<string, { sub: OpenDelivery; rows: NotificationRow[] }>();
      for (const id of ids) {
        const row = store.anyById(id);
        if (!row?.ended_at) continue;
        for (const sub of store.openDeliveries(id, since, now)) {
          if (!mayClearRemotely(sub.endpoint)) continue;
          const device = byDevice.get(sub.id) ?? { sub, rows: [] };
          device.rows.push(row);
          byDevice.set(sub.id, device);
        }
      }
      const jobs: { sub: OpenDelivery; payload: PushPayload }[] = [];
      for (const { sub, rows } of byDevice.values()) {
        for (let i = 0; i < rows.length; i += CLEAR_PER_PUSH) jobs.push({ sub, payload: clearPayload(rows.slice(i, i + CLEAR_PER_PUSH), sub.member_id) });
      }
      void pushAll(jobs, 'normal', PUSH_TTL_SECONDS);
    } catch (err) {
      app.log.error({ err }, 'taking settled notifications off other devices failed');
    }
  }
  function clearPayload(rows: NotificationRow[], memberId: ID | null): PushPayload {
    const row = rows[rows.length - 1]!;
    const doer = row.done_by ? app.listMembers().find((m) => m.id === row.done_by)?.name : undefined;
    const title = rows.length > 1 ? 'All sorted' : row.outcome === 'done' ? (doer ? `Done by ${doer}` : 'Done') : 'No longer needed';
    const body = rows.length > 1 ? `${rows.length} things have been dealt with.` : row.title;
    return {
      title: clip(title, 120),
      body: clip(body, 400),
      url: row.url,
      kind: row.kind,
      id: row.id,
      clear: rows.map((r) => r.id),
      clearOnly: true,
      ...(memberId ? { to: memberId, unread: store.unreadCount(memberId) } : {}),
    };
  }

  /* ───────────── Buttons ───────────── */

  /** Presses of one notification's button wait for each other, so a double tap does the thing once. */
  const acting = new Map<ID, Promise<unknown>>();
  async function act(req: FastifyRequest, first: NotificationRow, action: NotificationActionId): Promise<NotificationActResult> {
    const before = acting.get(first.id) ?? Promise.resolve();
    const run = before.catch(() => undefined).then(() => actNow(req, first, action));
    acting.set(first.id, run);
    try {
      return await run;
    } finally {
      if (acting.get(first.id) === run) acting.delete(first.id);
    }
  }
  async function actNow(req: FastifyRequest, first: NotificationRow, action: NotificationActionId): Promise<NotificationActResult> {
    const memberId = req.auth!.memberId!;
    const read = () => {
      const row = store.own(memberId, first.id);
      if (!row) throw notFound('That notification is no longer there');
      return row;
    };
    const settled = (result: NotificationActResult['result']): NotificationActResult => {
      const row = read();
      store.closeForSession(row.id, req.auth!.sessionId, nowIso());
      return { ok: true, result, notification: present(row) };
    };
    const row = read();
    // One that a newer notification took over from is still about something that needs doing, so its button still works.
    if (row.ended_at && row.outcome !== 'expired' && row.outcome !== 'replaced') {
      // Dealt with and then undone on purpose: an old notification does not do it again, but "already" would be untrue.
      if (stateOf(row, new Map()).open) throw httpError(409, 'out_of_date', 'That was undone. Open Homewick to see where things are');
      return settled('already');
    }
    const about = aboutOf(row);
    const handler = about ? subjectHandler(app, about.type) : undefined;
    if (!about || !handler?.act) throw httpError(409, 'no_action', 'Open Homewick to deal with this one');
    if (row.outcome === 'expired' || passed(row, nowIso())) throw httpError(409, 'out_of_date', 'That notification is out of date. Open Homewick to see where things are');
    const state = stateOf(row, new Map());
    if (!state.open) {
      sweep([about.type]);
      if (state.how === 'expired') throw httpError(409, 'out_of_date', 'That notification is out of date. Open Homewick to see where things are');
      return settled('already');
    }
    if (!state.actions?.includes(action)) throw httpError(409, 'no_action', 'Open Homewick to deal with this one');
    try {
      await handler.act(req, about, action);
    } catch (err) {
      // Somebody else got there between the question and the doing: that is a success, not an error.
      const after = err instanceof HttpError ? stateOf(row, new Map()) : null;
      if (after && !after.open && after.how !== 'expired') {
        sweep([about.type]);
        return settled('already');
      }
      throw err;
    }
    sweep([about.type], { row, by: memberId });
    return settled('done');
  }

  const runtime: NotificationsRuntime = {
    store,
    present,
    act,
    sweep,
    clearLeftovers,
    flush() {
      runSweep();
      runClear();
    },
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
