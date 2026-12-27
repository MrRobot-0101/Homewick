/**
 * The smart home runtime: owns the connection to Home Assistant and everything that happens
 * when a state changes — keeping the allow-list in step with what the house has, watching
 * appliance cycles, counting today's energy, raising alerts, and telling browsers that there
 * is something new to show: at most once every two seconds, and for readings (watts,
 * temperatures) at most once a minute.
 *
 * Nothing here may throw into a request or a job: Home Assistant being off, slow or wrong
 * is an ordinary state of affairs.
 */
import type { FastifyInstance } from 'fastify';
import type { ID, IntegrationStatus, Member, SmartEnergyRole, SmartHomeCan, SmartHomeStatus } from '@homewick/shared';
import type { AuthContext } from '../../core/types.js';
import { forbidden, httpError, localDate, localTime, zonedToUtc } from '../../core/util.js';
import { subjectOf } from './access.js';
import { evaluateAlerts, registerSmartNotices } from './alerts.js';
import { visibleChange, type ChangeContext } from './changes.js';
import { createTracker, type SavedCommand, type Tracker } from './commands.js';
import { finishedMessage, nudgeMessage, observeDoor, observePower, observeStateWord, seenPower, shownState, tickCycle, type CycleEvent } from './appliances.js';
import { classify, countsDaily, domainOf, iconFor, nameOf, proposeAppliances, proposeRoles, roomIcon, sceneContents } from './discover.js';
import { meterStep, numberOf, toKwh, toPounds, toWatts, type MeterState } from './energy.js';
import { haFetch } from './public-only.js';
import { HaClient, HaError, normaliseHaUrl, type HaState, type SocketFactory } from './ha.js';
import { createStore, type Appliance, type Store, type Thing } from './store.js';
import { entitled } from '../../core/licensing/index.js';

/** Which Home Assistant domain each controllable kind belongs to. Kinds not listed can never be controlled. */
const KIND_DOMAIN: Partial<Record<Thing['kind'], string>> = {
  light: 'light',
  switch: 'switch',
  heating: 'climate',
  hot_water: 'water_heater',
  scene: 'scene',
  script: 'script',
};

/** The only services Homewick will ever call, with the only fields it will ever send. */
const SERVICES: Record<string, Record<string, string[]>> = {
  light: { turn_on: ['brightness_pct', 'color_temp_kelvin'], turn_off: [] },
  switch: { turn_on: [], turn_off: [] },
  climate: { set_temperature: ['temperature'], set_hvac_mode: ['hvac_mode'], set_preset_mode: ['preset_mode'], turn_on: [], turn_off: [] },
  water_heater: { turn_on: [], turn_off: [] },
  scene: { turn_on: [] },
  script: { turn_on: [] },
};

/** Roles whose reading is a running total that may need "today's share" worked out. */
const COUNTED_ROLES: SmartEnergyRole[] = ['electricityToday', 'gasToday', 'solarToday', 'electricityCost', 'gasCost'];

export const BOOST_MINUTES = 60;

const ADDRESS_REFUSED =
  'Homewick Cloud only connects to Home Assistant over https, so the saved http address is no longer used. An admin needs to make a new access token in Home Assistant, delete the old one, and connect again with the https address.';

/** Kinds whose readings may be kept for longer than the default. Never doors, windows, locks, alarms, people or cameras. */
export const HISTORY_KINDS: Thing['kind'][] = ['temperature', 'humidity', 'power', 'energy', 'gas', 'battery', 'heating'];
/** A reading older than this may no longer be right. */
export const STALE_MS = 3 * 3_600_000;
/** How often readings of things kept for longer are stored. */
const LONG_SAMPLE_MS = 5 * 60_000;

export interface Boost {
  until: number;
  /** The preset to go back to. */
  previous: string;
  /** When Homewick sent the one "back to how it was"; it is never sent twice (heating is not retried). */
  revertSentAt?: number;
}

export interface Seams {
  fetchImpl?: typeof fetch;
  socketFactory?: SocketFactory | null;
  pollMs?: number;
  backoffMs?: number[];
  stableMs?: number;
  badTokenRetryMs?: number;
  requestTimeoutMs?: number;
  /** Minimum gap between 'smarthome' publishes. */
  publishMs: number;
  /** Minimum gap before a publish that is only about readings (watts, temperatures). */
  readingMs: number;
  /** How long to wait for Home Assistant's room list before proposing a set-up without it. */
  registryGraceMs: number;
  /** How long a timed-out command is watched before it is called unsuccessful or unknown. */
  confirmWindowMs: number;
  /** How often a pending command's devices are read again. */
  confirmRefreshMs: number;
  /** A light's one retry after a passing failure waits this long. */
  retryDelayMs: number;
}

export interface Runtime {
  app: FastifyInstance;
  store: Store;
  seams: Seams;
  /** The clock. Tests replace it. */
  now: () => Date;
  client: HaClient | null;
  /** How many times 'smarthome' has been published (tests). */
  published: number;
  timezone(): string;
  /** False while the household has switched the Smart home area off: no connection is held then. */
  enabled(): boolean;
  configured(): boolean;
  setupDone(): boolean;
  /** (Re)start the connection from the saved address and token. */
  connect(): void;
  disconnect(): void;
  /** Resolves once states (and, if they come in time, rooms) have been read; false on timeout. */
  whenLoaded(timeoutMs: number): Promise<boolean>;
  status(auth: AuthContext): SmartHomeStatus;
  /** What this viewer may do: the household's groups, narrowed to their allow-list for children and displays. */
  can(auth: AuthContext): SmartHomeCan;
  /** The household's groups alone (before any allow-list). */
  groupCan(auth: AuthContext): SmartHomeCan;
  /** The things a child or wall display has been allowed; null for grown-ups (not restricted by a list). */
  allowListFor(auth: AuthContext): Set<ID> | null;
  /** Commands whose outcome is still being confirmed. */
  commands: Tracker;
  /** Tell the admin's Integrations page how Home Assistant is doing (only when that changes). */
  reportHealth(force?: boolean): void;
  /** Live state of a thing; null when unknown. */
  stateOf(thing: Thing | null | undefined): HaState | null;
  /** Shown on the dashboard: included, and not in a hidden room. */
  visible(thing: Thing): boolean;
  /** On the allow-list: visible, or chosen as an energy sensor or an appliance's sensor. */
  allowed(thing: Thing): boolean;
  /** A light, or a plug an admin has marked as having a lamp on it. */
  lightLike(thing: Thing): boolean;
  /**
   * What a scene or routine may do. Routines, and scenes that change anything but lights (or
   * whose contents Homewick cannot read), are for grown-ups only. `changes` lists the names of
   * what else a scene changes, for the set-up screen; null when it cannot be read.
   */
  sceneScope(thing: Thing): { grownUpsOnly: boolean; changes: string[] | null };
  /** Whether this viewer may use this particular thing (and so whether it exists for them at all). */
  mayUse(auth: AuthContext, thing: Thing): boolean;
  /** The family as it is now; also lets the store notice that someone has been removed. */
  members(): Member[];
  roleThing(role: SmartEnergyRole): Thing | null;
  /** Today's share of a counted role, in the sensor's own terms after `convert`. */
  today(role: SmartEnergyRole): { value: number; since: number | null } | null;
  /** Forget the in-memory day counts (after the energy sensors were changed). */
  resetMeters(): void;
  boosts(): Record<ID, Boost>;
  setBoost(thingId: ID, boost: Boost | null): void;
  /** Bring rooms and things in step with Home Assistant. Returns how many new things were found. */
  sync(): number;
  /**
   * Call a Home Assistant service for things on the allow-list. Throws friendly HttpErrors.
   * Resolves false when the instruction went out but Home Assistant had not answered in time
   * (a slow device): it has usually worked, and the next state update settles the page.
   */
  call(things: Thing[], service: string, data?: Record<string, unknown>, opts?: { evenIfHidden?: boolean }): Promise<boolean>;
  /** Seconds-old readings are fresh; this says whether a state is too old to trust. */
  isStale(s: HaState | null | undefined): boolean;
  /** Periodic work: time-based transitions, samples, alerts. */
  tick(): Promise<void>;
  /** How many hours of readings are kept for a sample series ("power", "solar", "thing:<id>"). */
  keptHours(series: string): number;
  /** Drop readings older than their series is kept for. */
  pruneHistory(): void;
  /** Tell browsers something changed, straight away unless they were told in the last `publishMs`. */
  publishSoon(): void;
  /** The same for a reading that moved: it waits for `readingMs`, or goes along with whatever is published first. */
  publishReading(): void;
  publishNow(): void;
  /** Resolves when notifications queued by state changes have been handed over (tests). */
  idle(): Promise<void>;
  close(): void;
}

const runtimes = new WeakMap<FastifyInstance, Runtime>();

/** The module's runtime for an app — throws if the module has not registered on it. */
export function smarthomeRuntime(app: FastifyInstance): Runtime {
  const rt = runtimes.get(app);
  if (!rt) throw new Error('smarthome module is not registered on this app');
  return rt;
}

export function createRuntime(app: FastifyInstance): Runtime {
  const store = createStore(app.db);
  let closed = false;
  let lastPublish = 0;
  let publishTimer: NodeJS.Timeout | null = null;
  let readingTimer: NodeJS.Timeout | null = null;
  let firstLoadedAt: number | null = null;
  let syncedOnce = false;
  /** The last sync knew which room each thing is in. */
  let syncedWithRooms = false;
  let unknownSeen = false;
  let lastSampleAt = 0;
  let lastPruneAt = 0;
  let lastSyncAt = 0;
  let meters: Partial<Record<SmartEnergyRole, MeterState>> | null = null;
  let metersDirty = false;
  let work: Promise<unknown> = Promise.resolve();
  const loadedWaiters = new Set<() => void>();

  const log = (message: string) => app.log.info(message);
  const queue = (fn: () => Promise<unknown>) => {
    work = work.then(fn).catch((err) => app.log.error({ err: err instanceof Error ? err.message : 'error' }, 'smarthome: background work failed'));
  };

  /** What an address typed without one means. */
  const typedScheme = () => (app.config.cloud ? 'https' : 'http');
  /** Homewick Cloud connects over https only, so a saved http address is not used there. */
  const addressRefused = () => Boolean(app.config.cloud) && store.address().startsWith('http:');

  /**
   * The token and the address it belongs to live together in this module's own table, and
   * Homewick only ever connects to that address. The household settings' address field is
   * ignored for connecting: it can be changed without the token being typed again, and the
   * saved token must never be sent anywhere else.
   *
   * If a token turns up in the household settings (an older build, a seed script) it was typed
   * by someone together with the address beside it, so the two are moved here as a pair and
   * both fields are blanked. A token is kept only with a usable address beside it. Returns true
   * when something was moved.
   */
  function adoptSettingsToken(): boolean {
    const { homeAssistantToken: found, homeAssistantUrl } = app.settings.get().integrations;
    // A demo only ever talks to its own simulated house, whatever is typed into the settings.
    if (!found || app.config.demo) return false;
    const url = normaliseHaUrl(homeAssistantUrl ?? '', typedScheme());
    if (url) {
      store.setToken(found);
      store.setAddress(url);
    }
    app.settings.patch({ integrations: { homeAssistantToken: '', homeAssistantUrl: '' } });
    return Boolean(url);
  }

  /** Installs from before the address was kept with the token: take the settings' address once. */
  function adoptLegacyAddress(): void {
    if (!store.token() || store.address()) return;
    const url = normaliseHaUrl(app.settings.get().integrations.homeAssistantUrl ?? '', typedScheme());
    if (url) store.setAddress(url);
    app.settings.patch({ integrations: { homeAssistantUrl: '' } });
  }

  function loadMeters(): Partial<Record<SmartEnergyRole, MeterState>> {
    return (meters ??= { ...store.kv<Partial<Record<SmartEnergyRole, MeterState>>>('meters', () => ({})) });
  }

  function usedIds(): Set<ID> {
    const ids = new Set<ID>();
    for (const id of Object.values(store.energy().roles)) if (id) ids.add(id);
    for (const a of store.appliances()) {
      ids.add(a.config.sensorId);
      if (a.config.doorId) ids.add(a.config.doorId);
    }
    return ids;
  }

  function loaded(): boolean {
    const c = rt.client;
    if (!c || !c.hasLoaded) return false;
    if (c.registriesLoaded) return true;
    return firstLoadedAt !== null && Date.now() - firstLoadedAt >= rt.seams.registryGraceMs;
  }

  function clearTimers(): void {
    if (publishTimer) clearTimeout(publishTimer);
    if (readingTimer) clearTimeout(readingTimer);
    publishTimer = readingTimer = null;
  }

  function onStatus(): void {
    if (closed) return;
    try {
      statusChanged();
    } catch (err) {
      app.log.error({ err: err instanceof Error ? err.message : 'error' }, 'smarthome: could not record a status change');
    }
  }

  function statusChanged(): void {
    const c = rt.client;
    if (c?.hasLoaded && firstLoadedAt === null) firstLoadedAt = Date.now();
    if (c?.config?.locationName && store.kv<string | null>('houseName', () => null) !== c.config.locationName) store.setKv('houseName', c.config.locationName);
    if (c?.hasLoaded && c.registriesLoaded && (!syncedOnce || unknownSeen || (c.areasKnown && !syncedWithRooms))) {
      try {
        rt.sync();
      } catch (err) {
        app.log.error({ err: err instanceof Error ? err.message : 'error' }, 'smarthome: could not read the house');
      }
    }
    if (loaded()) {
      for (const done of loadedWaiters) done();
      loadedWaiters.clear();
    }
    rt.reportHealth();
    rt.publishSoon();
  }

  let lastHealth = '';
  let lastLiveRefresh = Date.now();

  /* ───────────── Appliances ───────────── */

  function applianceEvents(a: Appliance, events: CycleEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'started' || !a.config.notify) continue;
      const finishedAt = ev.type === 'finished' ? ev.at : (a.state.finishedAt ?? ev.at);
      const time = localTime(rt.timezone(), new Date(finishedAt));
      const msg = ev.type === 'finished' ? finishedMessage(a.config, time) : nudgeMessage(a.config, time);
      const memberIds = a.config.notifyMemberIds;
      queue(async () => {
        await app.services.notify?.send({
          kind: 'smarthome',
          title: msg.title,
          body: msg.body,
          url: '/smarthome',
          ...(memberIds.length ? { memberIds } : {}),
          dedupeKey: `smarthome:appliance:${a.id}:${ev.cycleId}:${ev.type}`,
          about: { type: 'smarthome', id: `appliance:${a.id}`, slot: `${ev.cycleId}|${ev.type}` },
        });
      });
    }
  }

  /** Returns whether what the family sees of the appliance changed (not just the bookkeeping of its cycle). */
  function feedAppliance(a: Appliance, fn: () => CycleEvent[] | void): boolean {
    const seen = () => `${shownState(a.state)}|${a.state.startedAt}|${a.state.finishedAt}`;
    const before = JSON.stringify(a.state);
    const seenBefore = seen();
    const events = fn() ?? [];
    if (JSON.stringify(a.state) !== before) store.saveApplianceState(a);
    applianceEvents(a, events);
    return seen() !== seenBefore;
  }

  function isOpenState(thing: Thing, s: HaState): boolean {
    const domain = domainOf(thing.entityId);
    if (domain === 'binary_sensor') return s.state === 'on';
    if (domain === 'cover') return s.state === 'open' || s.state === 'opening' || s.state === 'closing';
    return false;
  }

  /* ───────────── State changes ───────────── */

  const changeContext: ChangeContext = {
    get unit() {
      return rt.client?.config?.temperatureUnit ?? '°C';
    },
    isStale: (s) => rt.isStale(s),
    personShown: (t) => t.memberId !== null && store.presenceShown().has(t.memberId),
  };

  function onChange(entityId: string, next: HaState | null, prev: HaState | null): void {
    if (closed) return;
    const thing = store.thingByEntity(entityId);
    if (!thing) {
      if (!prev && next) unknownSeen = true;
      return;
    }
    rt.commands.check();
    const now = rt.now().getTime();
    const allowed = rt.allowed(thing);
    let applianceChanged = false;

    if (next) {
      for (const a of store.appliances()) {
        if (a.config.sensorId === thing.id) {
          const changed = feedAppliance(a, () => {
            if (a.config.mode === 'state') return observeStateWord(a.state, a.config, next.state, now, domainOf(entityId) === 'binary_sensor');
            const watts = toWatts(next);
            return watts === null ? [] : observePower(a.state, a.config, watts, now);
          });
          applianceChanged ||= changed;
        }
        if (a.config.doorId === thing.id) applianceChanged = feedAppliance(a, () => observeDoor(a.state, isOpenState(thing, next))) || applianceChanged;
      }
      stepMeters(thing.id);
    }

    if (allowed && (thing.kind === 'person' || thing.kind === 'door' || thing.kind === 'window' || thing.kind === 'garage' || thing.kind === 'lock')) {
      queue(() => evaluateAlerts(rt));
    }
    const change = allowed ? visibleChange(thing, prev, next, changeContext) : null;
    if (applianceChanged || change === 'now') rt.publishSoon();
    else if (change === 'reading') rt.publishReading();
  }

  /** Update the day meters fed by a thing (or all of them when `thingId` is omitted). */
  function stepMeters(thingId?: ID): void {
    const energy = store.energy();
    const tz = rt.timezone();
    const now = rt.now();
    const today = localDate(tz, now);
    const dayStart = zonedToUtc(tz, today, '00:00').getTime();
    const all = loadMeters();
    for (const role of COUNTED_ROLES) {
      const id = energy.roles[role];
      if (!id || (thingId && id !== thingId) || energy.counting[role] !== 'meter') continue;
      const s = rt.stateOf(store.thing(id));
      const value = role.endsWith('Cost') ? toPounds(s) : toKwh(s);
      if (value === null) continue;
      all[role] = meterStep(all[role] ?? null, value, today, now.getTime(), dayStart);
      metersDirty = true;
    }
  }

  const rt: Runtime = {
    app,
    store,
    seams: { publishMs: 2_000, readingMs: 60_000, registryGraceMs: 5_000, confirmWindowMs: 30_000, confirmRefreshMs: 3_000, retryDelayMs: 400 },
    now: () => new Date(),
    client: null,
    published: 0,

    timezone: () => app.settings.get().timezone || 'Europe/London',
    enabled: () => (typeof app.moduleEnabled === 'function' ? app.moduleEnabled('smarthome') : true) && entitled(app, 'integrations.homeAssistant'),
    configured: () => Boolean(store.address() && store.token()),
    setupDone: () => store.kv<boolean>('setupDone', () => false),

    connect() {
      rt.disconnect();
      adoptSettingsToken();
      if (closed || !rt.configured() || !rt.enabled() || addressRefused()) return;
      firstLoadedAt = null;
      syncedOnce = false;
      syncedWithRooms = false;
      rt.client = new HaClient({
        url: store.address(),
        token: store.token(),
        fetchImpl: haFetch(app, rt.seams),
        // The live socket cannot be pinned to a checked address, so on Cloud Home Assistant is polled instead.
        socketFactory: rt.seams.socketFactory !== undefined ? rt.seams.socketFactory : app.config.cloud ? null : undefined,
        pollMs: rt.seams.pollMs,
        backoffMs: rt.seams.backoffMs,
        stableMs: rt.seams.stableMs,
        badTokenRetryMs: rt.seams.badTokenRetryMs,
        requestTimeoutMs: rt.seams.requestTimeoutMs,
        onChange,
        onStatus,
        log,
      });
      rt.client.start();
    },

    disconnect() {
      rt.client?.stop();
      rt.client = null;
    },

    whenLoaded(timeoutMs) {
      if (loaded()) return Promise.resolve(true);
      return new Promise((resolve) => {
        const started = Date.now();
        // Rooms may never come (a locked-down install); poll so the grace period can end the wait.
        const poll = setInterval(() => {
          if (loaded() || Date.now() - started >= timeoutMs || closed) finish();
        }, 100);
        const finish = () => {
          clearInterval(poll);
          loadedWaiters.delete(finish);
          resolve(loaded());
        };
        loadedWaiters.add(finish);
      });
    },

    status(auth) {
      const configured = rt.configured();
      const c = rt.client;
      const state: SmartHomeStatus['state'] = !configured ? 'not_set_up' : addressRefused() ? 'unreachable' : (c?.linkState ?? 'connecting');
      const problem = configured && addressRefused()
        ? ADDRESS_REFUSED
        : state === 'unreachable'
          ? c?.lastFailure === 'untrusted_certificate'
            ? app.config.cloud
              ? 'Home Assistant’s certificate is not one Homewick Cloud trusts. Use an https address with a certificate from a public provider, such as your Nabu Casa address.'
              : 'Home Assistant’s certificate is not one this computer trusts. Use its http address on your home network, or see the Home Assistant guide.'
            : 'Home Assistant is not answering. Homewick will keep trying — check that it is switched on and that Homewick can reach it.'
          : state === 'bad_token'
            ? 'Home Assistant no longer accepts the access token. An admin needs to create a new one and reconnect. Homewick tries again every twenty minutes.'
            : null;
      return {
        configured,
        state,
        connected: state === 'connected',
        live: Boolean(c?.live),
        houseName: configured ? (c?.config?.locationName ?? store.kv<string | null>('houseName', () => null)) : null,
        address: auth.role === 'admin' && store.address() ? store.address() : null,
        setupDone: configured && rt.setupDone(),
        lastUpdated: c?.lastHeard ? new Date(c.lastHeard).toISOString() : null,
        // Why, and what to do about it, is for an admin.
        problem: problem && auth.role !== 'admin' ? 'The smart home isn’t answering just now.' : problem,
        thingCount: configured ? store.things().filter((t) => rt.visible(t)).length : 0,
        // Demo server only: the house is the simulated one in ./demo.ts.
        ...(app.config.demo ? { simulated: true } : {}),
      };
    },

    can(auth) {
      const group = rt.groupCan(auth);
      const list = rt.allowListFor(auth);
      if (!list) return group;
      // Children and displays: only what has been chosen for them, so "can" says whether there is anything at all.
      const mine = [...list].map((id) => store.thing(id)).filter((t): t is Thing => Boolean(t) && rt.visible(t!));
      const lights = group.lights && mine.some((t) => rt.lightLike(t));
      const scenes = group.scenes && mine.some((t) => t.kind === 'scene' && !rt.sceneScope(t).grownUpsOnly);
      const heating = group.heating && mine.some((t) => t.kind === 'heating' || t.kind === 'hot_water');
      return { ...group, lights, scenes, heating };
    },

    allowListFor(auth) {
      if (auth.role === 'admin' || auth.role === 'adult') return null;
      const subject = subjectOf(app, auth);
      return subject ? store.allowList(subject) : new Set();
    },

    groupCan(auth) {
      const ready = rt.configured() && rt.setupDone();
      const p = store.permissions();
      const grown = auth.role === 'admin' || auth.role === 'adult';
      // Children and displays only ever get the "lights" group: lights, lamps on plugs, and
      // scenes that change nothing but lights. Plain plugs, routines and bigger scenes are for grown-ups.
      const lights = ready && (grown || (auth.role === 'child' && p.children !== 'none') || (auth.role === 'display' && p.display === 'lights_scenes'));
      return {
        lights,
        scenes: lights,
        heating: ready && (grown || (auth.role === 'child' && p.children === 'lights_heating')),
        plugs: ready && grown,
        scripts: ready && grown,
        setup: auth.role === 'admin',
      };
    },

    lightLike: (thing) => thing.kind === 'light' || (thing.kind === 'switch' && thing.lamp),

    sceneScope(thing) {
      if (thing.kind !== 'scene') return { grownUpsOnly: true, changes: null };
      const contents = sceneContents(rt.stateOf(thing));
      if (!contents) return { grownUpsOnly: true, changes: null };
      const others = contents.filter((id) => {
        if (domainOf(id) === 'light') return false;
        const known = store.thingByEntity(id);
        return !(known && known.kind === 'switch' && known.lamp && domainOf(id) === 'switch');
      });
      const nameFor = (id: string) => {
        const known = store.thingByEntity(id);
        if (known) return known.name;
        const s = rt.client?.states.get(id);
        return s ? nameOf(s) : nameOf({ entity_id: id, state: '', attributes: {}, last_changed: '', last_updated: '' });
      };
      return { grownUpsOnly: others.length > 0, changes: others.map(nameFor) };
    },

    mayUse(auth, thing) {
      const can = rt.groupCan(auth);
      if (!rt.visible(thing)) return false;
      const list = rt.allowListFor(auth);
      if (list && !list.has(thing.id)) return false;
      switch (thing.kind) {
        case 'light':
          return can.lights;
        case 'switch':
          return thing.lamp ? can.lights : can.plugs;
        case 'heating':
        case 'hot_water':
          return can.heating;
        case 'scene':
          return rt.sceneScope(thing).grownUpsOnly ? can.scripts : can.scenes;
        case 'script':
          return can.scripts;
        default:
          return false;
      }
    },

    members() {
      const list = app.listMembers();
      store.membersAre(list.map((m) => m.id));
      return list;
    },

    stateOf(thing) {
      return thing ? (rt.client?.states.get(thing.entityId) ?? null) : null;
    },

    visible(thing) {
      if (!thing.included) return false;
      return !(thing.roomId && store.room(thing.roomId)?.hidden);
    },

    allowed(thing) {
      return rt.visible(thing) || usedIds().has(thing.id);
    },

    roleThing(role) {
      const id = store.energy().roles[role];
      return id ? store.thing(id) : null;
    },

    today(role) {
      const thing = rt.roleThing(role);
      const s = rt.stateOf(thing);
      const value = role.endsWith('Cost') ? toPounds(s) : toKwh(s);
      if (value === null) return null;
      if (store.energy().counting[role] !== 'meter') return { value, since: null };
      stepMeters(thing!.id);
      const m = loadMeters()[role];
      if (!m) return null;
      return { value: Math.max(0, m.acc + (m.last - m.base)), since: m.fromMidnight ? null : m.since };
    },

    resetMeters() {
      meters = null;
      metersDirty = false;
    },

    isStale(s) {
      if (!s || s.state === 'unavailable' || s.state === 'unknown') return false;
      const at = [s.last_reported, s.last_updated].map((t) => (t ? Date.parse(t) : NaN)).filter(Number.isFinite);
      return at.length > 0 && rt.now().getTime() - Math.max(...at) > STALE_MS;
    },

    commands: null as unknown as Tracker,

    reportHealth(force = false) {
      const health = app.services.health;
      if (!health) return;
      const c = rt.client;
      let status: IntegrationStatus;
      let message: string;
      if (!rt.configured()) {
        status = 'off';
        message = 'Not connected';
      } else if (!rt.enabled()) {
        status = 'off';
        message = 'The Smart home area is switched off';
      } else if (addressRefused()) {
        status = 'error';
        message = ADDRESS_REFUSED;
      } else if (!c || c.linkState === 'connecting') {
        status = 'unknown';
        message = 'Connecting…';
      } else if (c.linkState === 'connected') {
        status = c.live ? 'ok' : 'warning';
        message = c.live ? 'Connected, with live updates' : 'Connected, but checking every 20 seconds instead of live updates';
      } else {
        status = 'error';
        message = rt.status({ sessionId: '', role: 'admin', memberId: null }).problem ?? 'Home Assistant is not answering';
      }
      const key = `${status}|${message}`;
      if (!force && key === lastHealth) return;
      lastHealth = key;
      try {
        health.report('homeassistant', {
          label: 'Home Assistant',
          status,
          ok: status === 'ok' || status === 'warning' ? true : status === 'error' ? false : undefined,
          message,
          // Only ever tested against a stand-in Home Assistant in development.
          verified: false,
          detail: { live: Boolean(c?.live), version: c?.config?.version ?? null, things: rt.configured() ? store.things().filter((t) => rt.visible(t)).length : 0 },
        });
      } catch {
        /* the overview is a nicety */
      }
    },

    boosts: () => store.kv<Record<ID, Boost>>('boosts', () => ({})),
    setBoost(thingId, boost) {
      const all = { ...rt.boosts() };
      if (boost) all[thingId] = boost;
      else delete all[thingId];
      store.setKv('boosts', all);
    },

    sync() {
      const c = rt.client;
      if (!c || !c.hasLoaded) return 0;
      let added = 0;
      store.transaction(() => {
        const rooms = new Map(store.rooms().map((r) => [r.areaId, r]));
        c.areas.forEach((a, i) => {
          const existing = rooms.get(a.area_id);
          if (!existing) rooms.set(a.area_id, store.addRoom(a.area_id, a.name.slice(0, 60), roomIcon(a.name), i));
          else if (!existing.renamed && existing.name !== a.name) store.updateRoom(existing.id, { name: a.name.slice(0, 60) });
        });
        const proposing = !rt.setupDone();
        const family = new Set(rt.members().map((m) => m.id));
        const seen = new Set<string>();
        // Looked up once: every write makes the store read the whole table again when next asked.
        const known = new Map(store.things().map((t) => [t.entityId, t]));
        for (const s of c.states.values()) {
          const areaId = c.areaOf(s.entity_id);
          const room = areaId ? (rooms.get(areaId) ?? null) : null;
          const existing = known.get(s.entity_id);
          if (existing) {
            seen.add(s.entity_id);
            const name = nameOf(s);
            const patch: Parameters<Store['updateThing']>[1] = {};
            if (existing.originalName !== name) {
              patch.originalName = name;
              if (!existing.renamed) patch.name = name;
            }
            // With a late or refused list each thing stays in its room, hidden rooms included.
            const roomKnown = c.areasKnown && (!areaId || room !== null);
            if (roomKnown && !existing.roomChosen && existing.roomId !== (room?.id ?? null)) patch.roomId = room?.id ?? null;
            if (!existing.present) patch.present = true;
            if (Object.keys(patch).length) store.updateThing(existing.id, patch);
            continue;
          }
          const found = classify(s, c.entry(s.entity_id), Boolean(room));
          if (!found) continue;
          seen.add(s.entity_id);
          const name = nameOf(s);
          // Once the family has reviewed the set-up, nothing new appears until an admin includes it.
          const kept = found.kind === 'person' ? store.takeKeptMatch(s.entity_id) : null;
          const memberId = kept && family.has(kept) && !store.things().some((t) => t.memberId === kept) ? kept : null;
          // After a fresh set-up they choose again whether to show it, whatever was switched on in between.
          if (memberId) store.setPresenceShown(memberId, false);
          store.addThing({ entityId: s.entity_id, kind: found.kind, name, icon: iconFor(found.kind, name), roomId: room?.id ?? null, included: proposing && found.included, memberId });
          added++;
        }
        for (const t of store.things()) if (t.present && !seen.has(t.entityId)) store.updateThing(t.id, { present: false });

        if (!store.kv<boolean>('proposed', () => false) && store.things().length) {
          const named = store.things().map((t) => ({ id: t.id, kind: t.kind, name: t.originalName }));
          const roles = proposeRoles(named);
          const counting: Partial<Record<SmartEnergyRole, 'daily' | 'meter'>> = {};
          for (const role of COUNTED_ROLES) {
            const t = roles[role] ? store.thing(roles[role]!) : null;
            if (t) counting[role] = role.endsWith('Cost') || countsDaily(t.originalName) ? 'daily' : 'meter';
          }
          store.setKv('energy', { ...store.energy(), roles, counting });
          for (const a of proposeAppliances(named)) store.addAppliance(a);
          // People are never matched to the family by name: an admin chooses who is who, and each
          // person then decides for themselves whether the family may see if they are home.
          store.setKv('proposed', true);
        }
      });
      syncedOnce = true;
      syncedWithRooms = c.areasKnown;
      unknownSeen = false;
      lastSyncAt = Date.now();
      return added;
    },

    async call(things, service, data = {}, opts = {}) {
      if (!things.length) return true;
      const domain = domainOf(things[0].entityId);
      const fields = SERVICES[domain]?.[service];
      if (!fields) throw forbidden('Homewick cannot do that');
      for (const t of things) {
        // A thing that has been left out (or whose room is hidden) may only be put back as it
        // was (the end of a boost) — never newly operated.
        const reachable = opts.evenIfHidden ? Boolean(store.thing(t.id)) : rt.visible(t);
        if (!reachable || KIND_DOMAIN[t.kind] !== domain || domainOf(t.entityId) !== domain) throw forbidden('Homewick cannot do that');
      }
      for (const key of Object.keys(data)) if (!fields.includes(key)) throw forbidden('Homewick cannot do that');
      const c = rt.client;
      const badToken = () => httpError(503, 'bad_token', 'Home Assistant is not accepting Homewick’s access token at the moment — an admin needs to reconnect');
      if (c?.linkState === 'bad_token') throw badToken();
      if (!c || !c.connected) throw httpError(503, 'unreachable', 'Home Assistant is not answering at the moment — try again shortly');
      const payload = { entity_id: things.length === 1 ? things[0].entityId : things.map((t) => t.entityId), ...data };
      try {
        try {
          await c.callService(domain, service, payload);
        } catch (err) {
          // A light may be tried once more after a passing failure where Home Assistant clearly did not
          // act (it could not be reached, or answered with a server error). Nothing else is ever retried:
          // not locks, garage doors, heating or plugs — and not a timeout, which may already have worked.
          const passing = err instanceof HaError && (err.kind === 'unreachable' || (err.kind === 'refused' && err.status >= 500));
          if (domain !== 'light' || !passing || !c.connected) throw err;
          await new Promise((r) => setTimeout(r, rt.seams.retryDelayMs));
          await c.callService(domain, service, payload);
        }
      } catch (err) {
        if (err instanceof HaError && err.kind === 'timeout') {
          // Home Assistant waits for the device before answering; a slow one is not a failure — nor a success.
          rt.publishSoon();
          return false;
        }
        if (err instanceof HaError && err.kind !== 'refused') rt.reportHealth();
        if (err instanceof HaError && (err.kind === 'unreachable' || err.kind === 'untrusted_certificate')) throw httpError(503, 'unreachable', 'Home Assistant is not answering at the moment — try again shortly');
        if (err instanceof HaError && err.kind === 'bad_token') throw badToken();
        if (err instanceof HaError && err.status === 400) throw httpError(400, 'unsupported', 'That device does not support this');
        throw httpError(502, 'refused', 'Home Assistant could not do that');
      }
      rt.publishSoon();
      return true;
    },

    async tick() {
      if (closed) return;
      // Switched off by the household: let go of Home Assistant until it is switched back on.
      if (!rt.enabled()) {
        if (rt.client) rt.disconnect();
        return;
      }
      if ((adoptSettingsToken() && rt.configured()) || (!rt.client && rt.configured())) rt.connect();
      const c = rt.client;
      if (!c) return;
      const now = rt.now().getTime();

      // A late or refused room list must not hold the first proposal up for ever.
      if (c.hasLoaded && (!syncedOnce || (unknownSeen && Date.now() - lastSyncAt > 10 * 60_000)) && loaded()) {
        try {
          rt.sync();
          rt.publishSoon();
        } catch (err) {
          app.log.error({ err: err instanceof Error ? err.message : 'error' }, 'smarthome: could not read the house');
        }
      }
      if (!c.connected) return;

      let changed = false;
      for (const a of store.appliances()) {
        // No reading, no verdict: an unplugged plug must not "finish" a wash.
        const s = rt.stateOf(store.thing(a.config.sensorId));
        if (!s || (a.config.mode === 'power' ? numberOf(s) === null : s.state === 'unavailable' || s.state === 'unknown')) continue;
        changed =
          feedAppliance(a, () => {
            const events = tickCycle(a.state, a.config, now);
            if (a.config.mode === 'power') seenPower(a.state, now);
            return events;
          }) || changed;
      }

      // Boosts that have run their hour. The record is only forgotten once the heating is back
      // as it was (or Home Assistant no longer says "boost"): a failed or unconfirmed revert is
      // tried again on the next tick, and a zone hidden in the meantime is still put back.
      for (const [thingId, boost] of Object.entries(rt.boosts())) {
        if (now < boost.until) continue;
        const thing = store.thing(thingId);
        if (!thing) {
          rt.setBoost(thingId, null);
          changed = true;
          continue;
        }
        const s = rt.stateOf(thing);
        if (s && isAvailableState(s) && s.attributes.preset_mode !== 'boost') {
          rt.setBoost(thingId, null);
          changed = true;
          continue;
        }
        if (boost.revertSentAt !== undefined) {
          // Sent once and not (yet) showing: heating is never sent again automatically. Give it a few
          // minutes to show, then stop waiting and tell the grown-ups to check it themselves.
          if (now - boost.revertSentAt >= Math.max(rt.seams.confirmWindowMs, 5 * 60_000)) {
            rt.setBoost(thingId, null);
            changed = true;
            boostNotEnded(thing);
          }
          continue;
        }
        if (!s || !isAvailableState(s) || !c.connected) continue; // not sent yet: wait until it can be
        rt.setBoost(thingId, { ...boost, revertSentAt: now });
        const reverted = await rt.call([thing], 'set_preset_mode', { preset_mode: boost.previous }, { evenIfHidden: true }).catch(() => false);
        if (reverted) {
          rt.setBoost(thingId, null);
          changed = true;
        }
      }

      stepMeters();
      if (metersDirty) {
        store.setKv('meters', loadMeters());
        metersDirty = false;
      }

      if (now - lastSampleAt >= 55_000) {
        lastSampleAt = now;
        const minute = Math.floor(now / 60_000) * 60_000;
        const power = toWatts(rt.stateOf(rt.roleThing('electricityPower')));
        if (power !== null) store.addSample('power', minute, power);
        const solar = toWatts(rt.stateOf(rt.roleThing('solarPower')));
        if (solar !== null) store.addSample('solar', minute, solar);
        // Things the family chose to keep for longer: one reading every five minutes.
        const slot = Math.floor(now / LONG_SAMPLE_MS) * LONG_SAMPLE_MS;
        for (const id of store.history().longer) {
          const t = store.thing(id);
          if (!t || !HISTORY_KINDS.includes(t.kind) || !rt.allowed(t)) continue;
          const v = historyValue(t, rt.stateOf(t));
          if (v !== null) store.addSample(`thing:${t.id}`, slot, v);
        }
        if (now - lastPruneAt > 3_600_000) {
          lastPruneAt = now;
          rt.pruneHistory();
        }
      }
      // Live updates do not carry "still reporting, same value": look at everything quietly now and then.
      if (c.live && Date.now() - lastLiveRefresh > 15 * 60_000) {
        lastLiveRefresh = Date.now();
        void c.poll();
      }

      await evaluateAlerts(rt);
      if (changed) rt.publishSoon();
    },

    keptHours(series) {
      const h = store.history();
      const longer = new Set(h.longer.filter((id) => {
        const t = store.thing(id);
        return Boolean(t && HISTORY_KINDS.includes(t.kind));
      }));
      const thingId = series.startsWith('thing:') ? series.slice(6) : series === 'power' ? store.energy().roles.electricityPower : series === 'solar' ? store.energy().roles.solarPower : null;
      return thingId && longer.has(thingId) ? h.longerDays * 24 : h.hours;
    },

    pruneHistory() {
      const now = rt.now().getTime();
      store.pruneSamples((series) => {
        // A thing no longer kept for longer has no default history of its own: it goes after the default window.
        return now - rt.keptHours(series) * 3_600_000;
      });
    },

    publishSoon() {
      if (closed || publishTimer) return;
      const wait = rt.seams.publishMs - (Date.now() - lastPublish);
      if (wait <= 0) return rt.publishNow();
      publishTimer = setTimeout(() => rt.publishNow(), wait);
      publishTimer.unref();
    },

    publishReading() {
      if (closed || publishTimer || readingTimer) return;
      const wait = rt.seams.readingMs - (Date.now() - lastPublish);
      if (wait <= 0) return rt.publishNow();
      readingTimer = setTimeout(() => rt.publishNow(), wait);
      readingTimer.unref();
    },

    publishNow() {
      if (closed) return;
      // Browsers read everything again, so whatever was waiting its turn is covered.
      clearTimers();
      lastPublish = Date.now();
      rt.published++;
      app.bus.publish('smarthome');
    },

    idle: () => work.then(() => undefined),

    close() {
      closed = true;
      rt.commands.close();
      clearTimers();
      rt.disconnect();
    },
  };

  rt.commands = createTracker({
    now: () => Date.now(),
    state: (entityId) => rt.client?.states.get(entityId) ?? null,
    connected: () => Boolean(rt.client?.connected),
    refresh: (entityId) => rt.client?.refreshState(entityId) ?? Promise.resolve(false),
    changed: () => rt.publishSoon(),
    windowMs: () => rt.seams.confirmWindowMs,
    refreshMs: () => rt.seams.confirmRefreshMs,
    loadPending: () => store.kv<SavedCommand[]>('pendingCommands', () => []),
    savePending: (list) => (list.length ? store.setKv('pendingCommands', list) : store.removeKv('pendingCommands')),
  });

  function isAvailableState(s: HaState): boolean {
    return s.state !== 'unavailable' && s.state !== 'unknown';
  }

  /** The number kept for a thing's history: its reading, or a heating zone's room temperature. */
  function historyValue(t: Thing, s: HaState | null): number | null {
    if (!s || !isAvailableState(s)) return null;
    if (t.kind === 'heating') {
      const v = s.attributes.current_temperature;
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    }
    if (t.kind === 'power') return toWatts(s);
    if (t.kind === 'energy' || t.kind === 'gas') return toKwh(s);
    return numberOf(s);
  }

  /** The hour's boost could not be ended and Homewick will not send it again: the grown-ups check it. */
  function boostNotEnded(thing: Thing): void {
    const members = rt.members().filter((m) => m.role === 'admin' || m.role === 'adult').map((m) => m.id);
    if (!members.length) return;
    queue(async () => {
      await app.services.notify?.send({
        kind: 'smarthome',
        title: `${thing.name} may still be boosting`,
        body: 'Homewick asked the heating to stop boosting but could not confirm it did. Homewick does not try again on its own: please check the heating.',
        url: '/smarthome',
        memberIds: members,
        dedupeKey: `smarthome:boost-not-ended:${thing.id}:${Math.floor(rt.now().getTime() / 3_600_000)}`,
        about: { type: 'smarthome', id: `boost:${thing.id}` },
      });
    });
  }

  registerSmartNotices(app, () => runtimes.get(app));
  runtimes.set(app, rt);
  adoptSettingsToken();
  adoptLegacyAddress();
  return rt;
}
