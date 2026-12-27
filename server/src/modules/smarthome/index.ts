import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hostReaches } from '../../core/reach.js';
import { z } from 'zod';
import type {
  ID,
  SearchHit,
  SmartApplianceConfig,
  SmartEnergyRole,
  SmartHistory,
  SmartHistorySettings,
  SmartHomeConnectionTest,
  SmartHomeSetup,
  SmartHomeStatus,
  SmartHomeSummary,
  SmartHomeView,
} from '@homewick/shared';
import type { HomewickModule } from '../../core/types.js';
import { isMaskedSecret } from '../../core/settings.js';
import { badRequest, forbidden, httpError, notFound, parse } from '../../core/util.js';
import { registerAccess } from './access.js';
import { initialCycle, type CycleState } from './appliances.js';
import { registerControl } from './control.js';
import { bucketSamples } from './energy.js';
import { createLog, whoOf, type Log } from './log.js';
import { ENERGY_ROLES, POWER_DEFAULTS, ROLE_KINDS } from './discover.js';
import { assertPublicHaAddress, haFetch } from './public-only.js';
import { addressToUse, createAddressWarning, sameOrigin, whereIs } from './address.js';
import { normaliseHaUrl, testHaConnection, type HaFailure } from './ha.js';
import { createRuntime, HISTORY_KINDS, type Runtime } from './runtime.js';
import { startSimulatedHouse } from './demo.js';
import { smarthomeMigrations, type Appliance } from './store.js';
import { buildSetup, buildSummary, buildView, earlierHolders, GROWN_UPS_ONLY_KINDS, keepsOwnMatch } from './view.js';

export { smarthomeRuntime } from './runtime.js';

const FAILURE_WORDS: Record<HaFailure, string> = {
  unreachable: 'Homewick could not reach that address. Check it is right, that Home Assistant is running, and that the address works from the computer Homewick runs on.',
  bad_token: 'Home Assistant did not accept that token. Copy the whole token again (it is very long) or create a new one.',
  not_home_assistant: 'Something answered at that address, but it does not look like Home Assistant. Check the address and the port (usually 8123).',
  refused: 'Home Assistant answered with an error. Try again in a moment.',
  untrusted_certificate:
    'Home Assistant’s certificate is not one this computer trusts — use the http address on your home network, or add your certificate with NODE_EXTRA_CA_CERTS. An old certificate with a short key (RSA below 2048 bits) has to be replaced instead.',
};

const connectionInput = z.object({ url: z.string().trim().min(1).max(300), token: z.string().trim().min(1).max(4000).optional() }).strict();

const emoji = z.string().trim().min(1).max(16);
const thingPatch = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    icon: emoji.optional(),
    included: z.boolean().optional(),
    roomId: z.string().min(1).max(40).nullable().optional(),
    lamp: z.boolean().optional(),
  })
  .strict();
const includeInput = z.object({ ids: z.array(z.string().min(1).max(40)).min(1).max(1000), included: z.boolean() }).strict();
const roomPatch = z.object({ name: z.string().trim().min(1).max(60).optional(), icon: emoji.optional(), hidden: z.boolean().optional() }).strict();

const roleIds = Object.fromEntries(ENERGY_ROLES.map((r) => [r, z.string().min(1).max(40).nullable().optional()])) as Record<SmartEnergyRole, z.ZodOptional<z.ZodNullable<z.ZodString>>>;
const countingIds = Object.fromEntries(ENERGY_ROLES.map((r) => [r, z.enum(['daily', 'meter']).optional()])) as Record<SmartEnergyRole, z.ZodOptional<z.ZodEnum<{ daily: 'daily'; meter: 'meter' }>>>;
const energyInput = z
  .object({
    roles: z.object(roleIds).strict(),
    counting: z.object(countingIds).strict().optional(),
    batteryPositiveIsDischarging: z.boolean().optional(),
    gridPositiveIsExport: z.boolean().optional(),
  })
  .strict();

const peopleInput = z.object({ people: z.array(z.object({ id: z.string().min(1).max(40), memberId: z.string().min(1).max(40).nullable(), included: z.boolean() }).strict()).max(200) }).strict();

const memberIds = z.array(z.string().min(1).max(40)).max(50);
const alertsInput = z
  .object({
    leftOpenMinutes: z.number().int().min(1).max(1440).nullable(),
    memberIds,
    everyoneLeft: z.boolean(),
    bedtimeCheck: z.boolean(),
    bedtimeTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 22:30'),
  })
  .strict();

// Only the one that was changed is sent: a page's copy of the other may be out of date.
const permissionsInput = z.object({ children: z.enum(['none', 'lights', 'lights_heating']), display: z.enum(['view', 'lights_scenes']) }).strict().partial();

const historyInput = z
  .object({
    hours: z.number().int().min(1).max(48),
    longerDays: z.union([z.literal(7), z.literal(30), z.literal(90)]),
    longer: z.array(z.string().min(1).max(40)).max(100),
  })
  .strict();

/** A match put right this soon, before the person has made any choice, leaves no record of them as an earlier holder. */
const QUICK_CORRECTION_MS = 10 * 60_000;

/** What a reading is measured in, for the history chart. */
const HISTORY_UNIT: Partial<Record<string, string>> = { humidity: '%', battery: '%', power: 'W', energy: 'kWh', gas: 'kWh' };

/** An appliance's fields, without defaults: a change (PATCH) must only touch what it names. */
const applianceFields = {
  name: z.string().trim().min(1).max(40),
  icon: emoji,
  kind: z.enum(['washer', 'dryer', 'dishwasher', 'other']),
  mode: z.enum(['power', 'state']),
  sensorId: z.string().min(1).max(40),
  startWatts: z.number().min(0.5).max(10_000),
  startMinutes: z.number().min(0).max(60),
  stopWatts: z.number().min(0.1).max(10_000),
  stopMinutes: z.number().min(0).max(120),
  notify: z.boolean(),
  notifyMemberIds: memberIds,
  runningStates: z.array(z.string().trim().min(1).max(60)).max(40),
  doorId: z.string().min(1).max(40).nullable(),
  nudgeMinutes: z.number().int().min(5).max(720).nullable(),
};

/** A new (or fully merged) appliance: anything not given takes its default. */
const applianceInput = z
  .object({
    ...applianceFields,
    icon: applianceFields.icon.default('🧺'),
    kind: applianceFields.kind.default('other'),
    startWatts: applianceFields.startWatts.default(POWER_DEFAULTS.startWatts),
    startMinutes: applianceFields.startMinutes.default(POWER_DEFAULTS.startMinutes),
    stopWatts: applianceFields.stopWatts.default(POWER_DEFAULTS.stopWatts),
    stopMinutes: applianceFields.stopMinutes.default(POWER_DEFAULTS.stopMinutes),
    notify: applianceFields.notify.default(true),
    notifyMemberIds: applianceFields.notifyMemberIds.default([]),
    runningStates: applianceFields.runningStates.default([]),
    doorId: applianceFields.doorId.default(null),
    nudgeMinutes: applianceFields.nudgeMinutes.default(null),
  })
  .strict();

/** A change to an appliance. No defaults here: Zod 4 fills defaults in even for optional fields, which would reset them. */
const appliancePatch = z.object(applianceFields).partial().strict();

function registerRoutes(app: FastifyInstance, rt: Runtime, log: Log): void {
  const store = rt.store;

  /** Why a connection did not work, in words that fit where Homewick is running. */
  const failureWords = (failure: HaFailure): string =>
    failure === 'untrusted_certificate' && app.config.cloud
      ? 'Home Assistant’s certificate is not one Homewick Cloud trusts. Use an https address with a certificate from a public provider, such as your Nabu Casa address.'
      : FAILURE_WORDS[failure];

  // An admin sees the saved address even after disconnecting, so reconnecting only needs a token.
  const addressWarning = createAddressWarning(() => rt.publishNow());
  const statusFor = async (req: FastifyRequest, waitForLookup = false): Promise<SmartHomeStatus> => {
    const own = !app.config.cloud && !app.config.demo;
    const warning = own && req.auth!.role === 'admin' && rt.configured() ? await addressWarning(store.address(), waitForLookup) : null;
    return { ...rt.status(req.auth!), ...(warning ? { addressWarning: warning } : {}) };
  };

  /**
   * Keep only people who are still in the family. Someone removed from the family must not
   * make every later save fail; they are simply dropped from the list.
   */
  const knownMembers = (ids: string[]): string[] => {
    const known = new Set(rt.members().map((m) => m.id));
    return [...new Set(ids)].filter((id) => known.has(id));
  };

  /* ───────────── Reading (everyone signed in, displays included) ───────────── */

  app.get('/api/smarthome', async (req): Promise<SmartHomeView> => {
    const view = buildView(rt, req.auth!);
    view.status = await statusFor(req);
    return view;
  });
  app.get('/api/smarthome/status', async (req): Promise<SmartHomeStatus> => statusFor(req));
  app.get('/api/smarthome/summary', async (req): Promise<SmartHomeSummary> => buildSummary(rt, req.auth!));

  /**
   * A member's own "show whether I'm home" switch. Off until they switch it on — like Location,
   * nobody can switch it on for someone else. (`hidden` is what older pages send.) An admin cannot switch it on for a
   * Home Assistant person that was matched to somebody else in the family before, until that person or another
   * grown-up has agreed that it is not theirs (POST presence/not-theirs).
   */
  app.put('/api/smarthome/presence/me', async (req) => {
    const body = parse(z.union([z.object({ shown: z.boolean() }).strict(), z.object({ hidden: z.boolean() }).strict()]), req.body);
    const memberId = req.auth!.memberId;
    if (!memberId) throw forbidden('Only a family member can change this');
    const shown = 'shown' in body ? body.shown : !body.hidden;
    if (shown && req.auth!.role === 'admin') {
      const taken = store.things().find((t) => t.kind === 'person' && t.memberId === memberId && earlierHolders(rt, t).length > 0);
      if (taken) {
        const name = app.getMember(earlierHolders(rt, taken)[0]!).name;
        throw forbidden(`“${taken.name}” in Home Assistant was matched to ${name} before you, so an admin can’t switch this on for it. If it is not ${name}’s, ${name}, or a grown-up who has been in the family for a week or more, can say so on their own Smart home page.`);
      }
    }
    store.transaction(() => {
      store.setPresenceShown(memberId, shown);
      store.setMatchOpen(memberId, false);
    });
    rt.publishNow();
    return { shown };
  });

  /* ───────────── Who a Home Assistant person is ───────────── */

  /** Every change of who a person is goes in the activity log. The other grown-ups are told, and anyone it touches. */
  function tellMatch(req: FastifyRequest, thing: { id: ID; name: string }, from: ID | null, to: ID | null): void {
    const who = whoOf(app, req);
    const nameOf = (id: ID | null) => rt.members().find((m) => m.id === id)?.name ?? 'Not one of the family';
    const summary = to ? `matched “${thing.name}” in Home Assistant to ${nameOf(to)}` : `removed the match between “${thing.name}” in Home Assistant and ${nameOf(from)}`;
    log(who, { action: 'updated', recordType: 'smarthome.person', recordId: thing.id, summary, changes: [{ field: `Who “${thing.name}” is`, from: nameOf(from), to: nameOf(to) }] });
    const others = rt.members().filter((m) => (m.role !== 'child' || m.id === from || m.id === to) && m.id !== who.memberId).map((m) => m.id);
    // An empty list would mean everyone.
    if (others.length) void app.services.notify?.send({ kind: 'system', title: 'Smart home: who is who has changed', body: `${who.name} ${summary}.`, url: '/smarthome', memberIds: others }).catch(() => undefined);
  }

  /** "This isn't me": a grown-up undoes their own match. Nobody needs to be asked. */
  app.delete('/api/smarthome/presence/match', async (req) => {
    const memberId = req.auth!.memberId;
    if (!memberId || !keepsOwnMatch(rt, memberId)) throw forbidden('A grown-up looks after who is who');
    const mine = store.things().filter((t) => t.kind === 'person' && t.memberId === memberId);
    if (!mine.length) throw notFound('You are not matched to anyone in Home Assistant');
    store.transaction(() => {
      for (const t of mine) {
        store.updateThing(t.id, { memberId: null });
        store.rememberHolder(t.entityId, memberId);
        store.noteMatch(t.entityId, null, rt.now().getTime());
      }
      store.setMatchOpen(memberId, false);
      store.setPresenceShown(memberId, false);
      store.dropKeptMatches(memberId);
    });
    for (const t of mine) tellMatch(req, t, memberId, null);
    rt.publishNow();
    return { ok: true as const };
  });

  /**
   * "It isn't mine" or "it isn't theirs": someone a Home Assistant person was matched to before says it is not theirs,
   * or a grown-up of at least a week's standing agrees so. Never the person it is matched to now.
   */
  app.post('/api/smarthome/presence/not-theirs', async (req) => {
    const { id } = parse(z.object({ id: z.string().min(1).max(40) }).strict(), req.body);
    const memberId = req.auth!.memberId;
    const thing = store.thing(id);
    const before = thing?.kind === 'person' ? earlierHolders(rt, thing) : [];
    if (!memberId || !thing?.memberId || !before.length) throw notFound('There is nothing to answer about that person');
    const own = before.includes(memberId);
    if (!own && (memberId === thing.memberId || !app.services.members?.settledGrownUp?.(memberId))) {
      throw forbidden('Someone it was matched to before, or another grown-up who has been in the family for a week or more, can say this');
    }
    if (own) store.dropHolder(thing.entityId, memberId);
    else store.agree(thing.entityId, thing.memberId);
    const who = whoOf(app, req);
    const owner = app.getMember(thing.memberId).name;
    const summary = own ? `said “${thing.name}” in Home Assistant is not theirs` : `agreed that “${thing.name}” in Home Assistant is ${owner}’s`;
    log(who, { action: 'updated', recordType: 'smarthome.person', recordId: thing.id, summary });
    const told = [...new Set([thing.memberId, ...before])].filter((m) => m !== memberId);
    if (told.length) void app.services.notify?.send({ kind: 'system', title: 'Smart home: who is who', body: `${who.name} ${summary}.`, url: '/smarthome', memberIds: told }).catch(() => undefined);
    rt.publishNow();
    return { ok: true as const };
  });

  /* ───────────── Connection (admin) ───────────── */

  // Home Assistant details typed into the household settings become the connection too (see `runtime.ts`),
  // so the same rule about the address applies there.
  app.addHook('preHandler', async (req) => {
    if (app.config.cloud || app.config.demo || req.method !== 'PATCH' || req.routeOptions.url !== '/api/settings' || req.auth?.role !== 'admin') return;
    const sent = (req.body as { integrations?: Record<string, unknown> } | null)?.integrations;
    if (!sent || typeof sent !== 'object') return;
    const before = app.settings.get().integrations;
    const newToken = typeof sent.homeAssistantToken === 'string' && !isMaskedSecret(sent.homeAssistantToken) ? sent.homeAssistantToken : before.homeAssistantToken;
    const typed = typeof sent.homeAssistantUrl === 'string' ? sent.homeAssistantUrl : before.homeAssistantUrl;
    const url = normaliseHaUrl(typed, 'http');
    if (!newToken || !url || (typed === before.homeAssistantUrl && newToken === before.homeAssistantToken)) return;
    const use = await addressToUse(typed, url, store.address(), newToken === before.homeAssistantToken);
    if (use !== url) sent.homeAssistantUrl = use;
  });

  /** Work out which address and token a connect/test request means. The saved token is only reused for the same address. */
  async function resolveConnection(raw: unknown): Promise<{ url: string; token: string; madeHttps: boolean }> {
    const body = parse(connectionInput, raw);
    if (!hostReaches(app.config, 'home-assistant') && !store.address()) throw badRequest('Home Assistant isn’t available on this Homewick. It needs Homewick on your own server.');
    let url = normaliseHaUrl(body.url, app.config.cloud ? 'https' : 'http');
    if (!url) throw badRequest(`That does not look like an address. It should be something like ${app.config.cloud ? 'https://your-home.ui.nabu.casa' : 'http://homeassistant.local:8123'}`);
    const typed = url;
    if (app.config.cloud) assertPublicHaAddress(url);
    else url = await addressToUse(body.url, url, store.address(), !body.token);
    const madeHttps = url !== typed;
    if (body.token) return { url, token: body.token, madeHttps };
    // The saved token only ever goes to the address it was saved with.
    const saved = store.token();
    if (!saved || !sameOrigin(url, store.address())) throw badRequest('Paste the long-lived access token as well');
    return { url, token: saved, madeHttps };
  }

  /** As `failureWords`, saying which address was tried where that is not quite the one typed. */
  async function testWords(failure: HaFailure, url: string, madeHttps: boolean): Promise<string> {
    if (failure !== 'unreachable' || !madeHttps) return failureWords(failure);
    // Only the saved https address is used for a home name typed without it.
    const why =
      (await whereIs(url)) === 'home'
        ? 'If your Home Assistant now uses http, paste the access token again as well.'
        : 'An address on the internet has to use https, like your Nabu Casa one.';
    return `Homewick tried ${url} and could not reach it. ${why} Check it is right and that Home Assistant is running.`;
  }

  app.post('/api/smarthome/connection/test', { config: { admin: true } }, async (req): Promise<SmartHomeConnectionTest> => {
    const { url, token, madeHttps } = await resolveConnection(req.body);
    const result = await testHaConnection(url, token, haFetch(app, rt.seams));
    if (!result.ok) return { ok: false, message: await testWords(result.failure, url, madeHttps), houseName: null, version: null };
    return { ok: true, message: result.config.locationName ? `Connected to “${result.config.locationName}”.` : 'Connected to Home Assistant.', houseName: result.config.locationName, version: result.config.version };
  });

  app.put('/api/smarthome/connection', { config: { admin: true } }, async (req): Promise<SmartHomeStatus> => {
    const { url, token, madeHttps } = await resolveConnection(req.body);
    const result = await testHaConnection(url, token, haFetch(app, rt.seams));
    if (!result.ok) throw httpError(result.failure === 'unreachable' ? 502 : 400, result.failure, await testWords(result.failure, url, madeHttps));
    // Home Assistant can take a while to answer: the caller must still be an admin when it is saved.
    app.homewickAuth.checkStillAllowed(req);
    // The address and the token are kept together in this module's own table; the household
    // settings' fields stay empty (Homewick never connects to an address typed in there).
    app.settings.patch({ integrations: { homeAssistantUrl: '', homeAssistantToken: '' } });
    store.setAddress(url);
    store.setToken(token);
    if (result.config.locationName) store.setKv('houseName', result.config.locationName);
    rt.connect();
    if (await rt.whenLoaded(8_000)) {
      try {
        rt.sync();
      } catch (err) {
        app.log.error({ err: err instanceof Error ? err.message : 'error' }, 'smarthome: could not read the house');
      }
    }
    app.bus.publish('settings');
    rt.publishNow();
    return statusFor(req, true);
  });

  /** Disconnect: forget the token and stop talking to Home Assistant. `?forget=1` also forgets the set-up, which takes the admin's PIN. */
  app.delete('/api/smarthome/connection', { config: { admin: true } }, async (req) => {
    const forget = (req.query as { forget?: string }).forget === '1';
    const body = parse(z.object({ parentPin: z.string().max(12).optional() }), req.body ?? {});
    if (forget) app.homewickAuth.confirmParent(req, body.parentPin);
    const wasConnected = store.token() !== '';
    rt.disconnect();
    store.setToken('');
    app.settings.patch({ integrations: { homeAssistantToken: '', homeAssistantUrl: '' } });
    if (forget) {
      store.setAddress('');
      store.wipeSetup();
    }
    // Under Settings, not Smart home: the line stays in the log when the Smart home area is switched off.
    if (forget || wasConnected) {
      app.services.activity?.record({
        module: 'admin',
        action: forget ? 'home-assistant-forgotten' : 'home-assistant-disconnected',
        recordType: 'integration',
        recordId: null,
        summary: forget ? 'Disconnected Home Assistant and deleted its set-up' : 'Disconnected Home Assistant',
        actor: req,
        adminOnly: true,
      });
    }
    rt.reportHealth(true);
    app.bus.publish('settings');
    rt.publishNow();
    return { ok: true as const };
  });

  /* ───────────── Set-up (admin) ───────────── */

  app.get('/api/smarthome/setup', { config: { admin: true } }, async (req): Promise<SmartHomeSetup> => {
    const setup = buildSetup(rt, req.auth!);
    setup.status = await statusFor(req);
    return setup;
  });

  /** Look at the house again: new things are added (left out until included), vanished ones are marked. */
  app.post('/api/smarthome/setup/rescan', { config: { admin: true } }, async () => {
    if (!rt.client?.connected) throw httpError(503, 'unreachable', 'Home Assistant is not answering at the moment — try again shortly');
    const added = rt.sync();
    rt.publishNow();
    return { added };
  });

  /** Throw the set-up away and propose a fresh one. It deletes what was chosen, so it takes the admin's PIN. */
  app.post('/api/smarthome/setup/reset', { config: { admin: true } }, async (req) => {
    if (!rt.client?.connected) throw httpError(503, 'unreachable', 'Home Assistant is not answering at the moment — try again shortly');
    const body = parse(z.object({ parentPin: z.string().max(12).optional() }), req.body ?? {});
    app.homewickAuth.confirmParent(req, body.parentPin);
    store.wipeSetup();
    app.services.activity?.record({
      module: 'admin',
      action: 'home-assistant-setup-reset',
      recordType: 'integration',
      recordId: null,
      summary: 'Deleted the Home Assistant set-up and started it again',
      actor: req,
      adminOnly: true,
    });
    const added = rt.sync();
    rt.publishNow();
    return { added };
  });

  /** The admin has looked the proposal over: from now on the family sees the dashboard. */
  app.post('/api/smarthome/setup/done', { config: { admin: true } }, async (req): Promise<SmartHomeStatus> => {
    if (!rt.configured()) throw httpError(409, 'not_set_up', 'Connect to Home Assistant first');
    store.setKv('setupDone', true);
    rt.publishNow();
    return statusFor(req);
  });

  app.patch<{ Params: { id: string } }>('/api/smarthome/things/:id', { config: { admin: true } }, async (req) => {
    const thing = store.thing(req.params.id);
    if (!thing) throw notFound('No such thing');
    const body = parse(thingPatch, req.body);
    if (body.roomId && !store.room(body.roomId)) throw notFound('No such room');
    if (body.lamp !== undefined && thing.kind !== 'switch') throw badRequest('Only a plug can be marked as having a lamp on it');
    store.updateThing(thing.id, {
      ...(body.name !== undefined ? { name: body.name, renamed: body.name !== thing.originalName } : {}),
      ...(body.icon !== undefined ? { icon: body.icon } : {}),
      ...(body.included !== undefined ? { included: body.included } : {}),
      ...(body.roomId !== undefined ? { roomId: body.roomId, roomChosen: true } : {}),
      ...(body.lamp !== undefined ? { lamp: body.lamp } : {}),
    });
    rt.publishNow();
    return { ok: true as const };
  });

  app.post('/api/smarthome/things/include', { config: { admin: true } }, async (req) => {
    const body = parse(includeInput, req.body);
    const things = body.ids.map((id) => store.thing(id));
    if (things.some((t) => !t)) throw notFound('No such thing');
    store.transaction(() => {
      for (const t of things) store.updateThing(t!.id, { included: body.included });
    });
    rt.publishNow();
    return { ok: true as const, changed: things.length };
  });

  app.patch<{ Params: { id: string } }>('/api/smarthome/rooms/:id', { config: { admin: true } }, async (req) => {
    const room = store.room(req.params.id);
    if (!room) throw notFound('No such room');
    const body = parse(roomPatch, req.body);
    store.updateRoom(room.id, { ...body, ...(body.name !== undefined ? { renamed: true } : {}) });
    rt.publishNow();
    return { ok: true as const };
  });

  app.put('/api/smarthome/setup/energy', { config: { admin: true } }, async (req) => {
    const body = parse(energyInput, req.body);
    const current = store.energy();
    const roles = { ...current.roles };
    for (const role of ENERGY_ROLES) {
      const id = body.roles[role];
      if (id === undefined) continue;
      if (id !== null) {
        const thing = store.thing(id);
        if (!thing || !ROLE_KINDS[role].includes(thing.kind)) throw badRequest('That sensor cannot be used for this');
      }
      roles[role] = id;
    }
    const counting = { ...current.counting, ...body.counting };
    for (const role of ENERGY_ROLES) if (!roles[role]) delete counting[role];
    const next = {
      roles,
      counting,
      batteryPositiveIsDischarging: body.batteryPositiveIsDischarging ?? current.batteryPositiveIsDischarging,
      gridPositiveIsExport: body.gridPositiveIsExport ?? current.gridPositiveIsExport,
    };
    store.setKv('energy', next);
    // A different sensor means the old day count no longer applies.
    store.setKv(
      'meters',
      Object.fromEntries(Object.entries(store.kv<Record<string, unknown>>('meters', () => ({}))).filter(([role]) => roles[role as SmartEnergyRole] === current.roles[role as SmartEnergyRole])),
    );
    rt.resetMeters();
    rt.publishNow();
    return next;
  });

  app.put('/api/smarthome/setup/people', { config: { admin: true } }, async (req) => {
    const body = parse(peopleInput, req.body);
    rt.members();
    const claimed = new Set<string>();
    const listed = new Set<string>();
    for (const p of body.people) {
      if (listed.has(p.id)) throw badRequest('Each person can only be listed once');
      listed.add(p.id);
      const thing = store.thing(p.id);
      if (!thing || thing.kind !== 'person') throw notFound('No such person');
      if (p.memberId) {
        app.getMember(p.memberId);
        if (claimed.has(p.memberId)) throw badRequest('Each family member can only be matched to one person');
        claimed.add(p.memberId);
      }
    }
    const changes = store
      .things()
      .filter((t) => t.kind === 'person')
      .flatMap((thing) => {
        const asked = body.people.find((p) => p.id === thing.id);
        const to = asked ? asked.memberId : thing.memberId && claimed.has(thing.memberId) ? null : thing.memberId;
        return to === thing.memberId ? [] : [{ thing, from: thing.memberId, to }];
      });
    for (const { thing, from } of changes) {
      // A match nobody has answered yet can still be put right.
      if (!from || from === req.auth!.memberId || !keepsOwnMatch(rt, from) || store.matchOpen(from)) continue;
      const name = app.getMember(from).name;
      throw forbidden(`“${thing.name}” is matched to ${name}. Only ${name} can undo that, with “This isn’t me” on the Smart home page.`);
    }
    store.transaction(() => {
      const shown = store.presenceShown();
      const admins = new Set(rt.members().filter((m) => m.role === 'admin').map((m) => m.id));
      // Who held each person that moves. An admin who never switched presence on for it does not count as a holder.
      const now = rt.now().getTime();
      // Picked by mistake and put right at once: they never really held it.
      const slip = (entityId: string, from: ID) => store.matchOpen(from) && store.matchedSince(entityId, from, now - QUICK_CORRECTION_MS);
      for (const c of changes) if (c.from && !slip(c.thing.entityId, c.from) && (!admins.has(c.from) || shown.has(c.from))) store.rememberHolder(c.thing.entityId, c.from);
      for (const c of changes) store.noteMatch(c.thing.entityId, c.to, now);
      for (const c of changes) if (c.from) store.setMatchOpen(c.from, false);
      for (const c of changes) if (c.to) store.setMatchOpen(c.to, true);
      // Anyone else holding a member that has just been given to another person lets go of it.
      for (const t of store.things()) if (t.kind === 'person' && t.memberId && claimed.has(t.memberId) && !body.people.some((p) => p.id === t.id)) store.updateThing(t.id, { memberId: null });
      for (const p of body.people) {
        const before = store.thing(p.id)!.memberId;
        // A new match is a different Home Assistant person: whoever is affected chooses again
        // whether to show it, rather than their earlier "yes" following them to someone else's phone.
        if (before !== p.memberId) {
          if (before) store.setPresenceShown(before, false);
          if (p.memberId) store.setPresenceShown(p.memberId, false);
        }
        store.updateThing(p.id, { memberId: p.memberId, included: p.included });
        if (p.memberId) store.dropKeptMatches(p.memberId);
      }
    });
    for (const c of changes) tellMatch(req, c.thing, c.from, c.to);
    rt.publishNow();
    return { ok: true as const };
  });

  app.put('/api/smarthome/setup/alerts', { config: { admin: true } }, async (req) => {
    const body = parse(alertsInput, req.body);
    body.memberIds = knownMembers(body.memberIds);
    store.setKv('alerts', body);
    rt.publishNow();
    return body;
  });

  app.put('/api/smarthome/setup/permissions', { config: { admin: true } }, async (req) => {
    const before = store.permissions();
    const body = { ...before, ...parse(permissionsInput, req.body) };
    store.setKv('permissions', body);
    if (before.children !== body.children || before.display !== body.display) {
      log(whoOf(app, req), { action: 'updated', recordType: 'smarthome.permissions', recordId: null, summary: 'changed what children and wall displays may control in the smart home' });
    }
    rt.publishNow();
    return body;
  });

  /* ───────────── History (how long readings are kept) ───────────── */

  app.put('/api/smarthome/setup/history', { config: { admin: true } }, async (req): Promise<SmartHistorySettings> => {
    const body = parse(historyInput, req.body);
    for (const id of body.longer) {
      const t = store.thing(id);
      if (!t) throw notFound('No such thing');
      if (!HISTORY_KINDS.includes(t.kind)) throw badRequest(`${t.name} cannot be kept for longer: doors, windows, locks, alarms, people and anything that is switched never are`);
    }
    const before = store.history();
    const next: SmartHistorySettings = { hours: body.hours, longerDays: body.longerDays, longer: [...new Set(body.longer)] };
    store.setKv('history', next);
    rt.pruneHistory();
    const names = (list: ID[]) => list.map((id) => store.thing(id)?.name ?? '').filter(Boolean).join(', ') || 'nothing';
    log(whoOf(app, req), {
      action: 'updated',
      recordType: 'smarthome.history',
      recordId: null,
      summary: 'changed how long the smart home keeps its readings',
      changes: [
        ...(before.hours !== next.hours ? [{ field: 'Readings kept', from: `${before.hours} hours`, to: `${next.hours} hours` }] : []),
        ...(before.longerDays !== next.longerDays ? [{ field: 'Kept for longer', from: `${before.longerDays} days`, to: `${next.longerDays} days` }] : []),
        ...(names(before.longer) !== names(next.longer) ? [{ field: 'Kept for longer', from: names(before.longer), to: names(next.longer) }] : []),
      ],
    });
    rt.publishNow();
    return next;
  });

  /** The readings kept for one sensor (grown-ups only). */
  app.get<{ Params: { id: string }; Querystring: { hours?: string } }>('/api/smarthome/history/:id', { config: { adult: true } }, async (req): Promise<SmartHistory> => {
    const thing = store.thing(req.params.id);
    const energy = store.energy().roles;
    const series = !thing ? null : thing.id === energy.electricityPower ? 'power' : thing.id === energy.solarPower ? 'solar' : `thing:${thing.id}`;
    if (!thing || !series || !rt.allowed(thing) || !(HISTORY_KINDS.includes(thing.kind) || series !== `thing:${thing.id}`)) throw notFound('No such sensor');
    const kept = rt.keptHours(series);
    const asked = Number(req.query.hours);
    const hours = Number.isFinite(asked) && asked > 0 ? Math.min(asked, kept) : kept;
    const now = rt.now().getTime();
    const samples = store.samples(series, now - hours * 3_600_000);
    const bucket = Math.max(5 * 60_000, Math.ceil((hours * 3_600_000) / 300 / 60_000) * 60_000);
    const unit = thing.kind === 'temperature' || thing.kind === 'heating' ? (rt.client?.config?.temperatureUnit ?? '°C') : (HISTORY_UNIT[thing.kind] ?? '');
    // Watts are whole numbers; a temperature or a kWh reading keeps its decimals when averaged.
    const places = series === 'power' || series === 'solar' || thing.kind === 'power' ? 0 : thing.kind === 'energy' || thing.kind === 'gas' ? 3 : 2;
    return { id: thing.id, name: thing.name, unit, keptHours: kept, points: (samples.length > 300 ? bucketSamples(samples, bucket, places) : samples.map((x) => ({ t: new Date(x.ts).toISOString(), w: x.value }))).map((p) => ({ t: p.t, v: p.w })) };
  });

  /* ───────────── Appliances (admin) ───────────── */

  function checkAppliance(config: Appliance['config']): void {
    const sensor = store.thing(config.sensorId);
    if (!sensor || sensor.kind !== (config.mode === 'power' ? 'power' : 'status')) {
      throw badRequest(config.mode === 'power' ? 'Choose a power sensor to watch' : 'Choose a sensor that says what the appliance is doing');
    }
    if (config.doorId) {
      const door = store.thing(config.doorId);
      if (!door || door.kind !== 'door') throw badRequest('Choose a door sensor');
    }
    if (config.mode === 'power' && config.stopWatts > config.startWatts) throw badRequest('The “finished below” figure must not be higher than the “running above” figure');
    config.notifyMemberIds = knownMembers(config.notifyMemberIds);
    config.runningStates = [...new Set(config.runningStates)];
  }

  app.post('/api/smarthome/appliances', { config: { admin: true } }, async (req): Promise<SmartApplianceConfig> => {
    const config = parse(applianceInput, req.body);
    checkAppliance(config);
    const created = store.addAppliance(config);
    rt.publishNow();
    return { id: created.id, ...created.config };
  });

  app.patch<{ Params: { id: string } }>('/api/smarthome/appliances/:id', { config: { admin: true } }, async (req): Promise<SmartApplianceConfig> => {
    const existing = store.appliance(req.params.id);
    if (!existing) throw notFound('No such appliance');
    const patch = parse(appliancePatch, req.body);
    const config = parse(applianceInput, { ...existing.config, ...patch });
    checkAppliance(config);
    store.updateAppliance(existing.id, config);
    // Watching a different sensor starts from a clean slate.
    if (config.sensorId !== existing.config.sensorId || config.mode !== existing.config.mode) {
      const fresh = store.appliance(existing.id)!;
      fresh.state = initialCycle();
      store.saveApplianceState(fresh);
    }
    rt.publishNow();
    return { id: existing.id, ...config };
  });

  app.delete<{ Params: { id: string } }>('/api/smarthome/appliances/:id', { config: { admin: true } }, async (req) => {
    const appliance = store.appliance(req.params.id);
    if (!appliance) throw notFound('No such appliance');
    store.deleteAppliance(appliance.id);
    // Kept in Recently deleted for a while: putting it back restores its settings (and a cycle in progress).
    app.services.trash?.put({
      recordType: 'smarthome.appliance',
      recordId: appliance.id,
      title: appliance.config.name,
      snapshot: { id: appliance.id, config: appliance.config, state: appliance.state },
      actor: req,
      adminOnly: true,
    });
    log(whoOf(app, req), { action: 'deleted', recordType: 'smarthome.appliance', recordId: appliance.id, summary: `removed ${appliance.config.name} from the smart home's appliances` });
    rt.publishNow();
    return { ok: true as const };
  });
}

/** Search, and putting a deleted appliance back. */
function registerPlatform(app: FastifyInstance, rt: Runtime): void {
  const store = rt.store;
  const SEARCH_KINDS: Partial<Record<string, string>> = {
    light: 'Light',
    switch: 'Plug',
    heating: 'Heating',
    hot_water: 'Hot water',
    scene: 'Scene',
    script: 'Routine',
    temperature: 'Temperature',
    humidity: 'Humidity',
    door: 'Door',
    window: 'Window',
    garage: 'Garage door',
    lock: 'Lock',
    alarm: 'Alarm',
  };

  // Rooms and things by name, as the viewer would see them on the dashboard. Never people (presence),
  // never a reading or a state (just what and where), never anything a child or display may not see.
  app.services.search?.provider('smarthome', (q, viewer): SearchHit[] => {
    if (!rt.enabled() || !rt.configured() || !rt.setupDone() || viewer.role === 'display') return [];
    const term = q.trim().toLowerCase();
    if (!term) return [];
    const grown = viewer.role === 'admin' || viewer.role === 'adult';
    const auth = { sessionId: '', role: viewer.role, memberId: viewer.memberId };
    const can = rt.can(auth);
    const rooms = store.rooms().filter((r) => !r.hidden);
    const roomName = new Map(rooms.map((r) => [r.id, r.name]));
    const hits: SearchHit[] = [];
    for (const t of store.things()) {
      const label = SEARCH_KINDS[t.kind];
      if (!label || !rt.visible(t) || !t.name.toLowerCase().includes(term)) continue;
      // Plain plugs, routines and scenes that do more than lights are for grown-ups only.
      const grownUpsOnly = (t.kind === 'switch' && !t.lamp) || t.kind === 'script' || (t.kind === 'scene' && rt.sceneScope(t).grownUpsOnly);
      if (grownUpsOnly && !(grown && (t.kind === 'switch' ? can.plugs : can.scripts))) continue;
      if (!grown && GROWN_UPS_ONLY_KINDS.includes(t.kind)) continue;
      const room = t.roomId ? roomName.get(t.roomId) : undefined;
      hits.push({
        module: 'smarthome',
        type: 'device',
        id: t.id,
        title: t.name,
        subtitle: room ? `${t.kind === 'switch' && t.lamp ? 'Lamp' : label} · ${room}` : t.kind === 'switch' && t.lamp ? 'Lamp' : label,
        url: t.roomId && room ? `/smarthome?room=${encodeURIComponent(t.roomId)}` : '/smarthome',
        ...(grownUpsOnly ? { adultOnly: true } : {}),
      });
    }
    for (const r of rooms) {
      if (!r.name.toLowerCase().includes(term)) continue;
      if (!store.things().some((t) => t.roomId === r.id && rt.visible(t) && t.kind !== 'person' && (grown || !GROWN_UPS_ONLY_KINDS.includes(t.kind)))) continue;
      hits.push({ module: 'smarthome', type: 'room', id: r.id, title: r.name, subtitle: 'Room in the smart home', url: `/smarthome?room=${encodeURIComponent(r.id)}` });
    }
    return hits;
  });

  app.services.trash?.handler('smarthome.appliance', {
    module: 'smarthome',
    restore(snapshot, by) {
      if (by.role !== 'admin') throw httpError(403, 'forbidden', 'Only an admin can put an appliance back');
      const snap = snapshot as { id: ID; config: Appliance['config']; state: CycleState };
      store.restoreAppliance(snap.id, snap.config, snap.state);
      rt.publishNow();
    },
  });
}

/**
 * Smart home: a friendly, curated, safe front for the family's Home Assistant.
 * See `runtime.ts` (connection and live state), `control.ts` (the only ways to change
 * anything) and `view.ts` (what each person sees). Topic: `smarthome`.
 */
const mod: HomewickModule = {
  name: 'smarthome',
  migrations: smarthomeMigrations,
  async register(app) {
    const rt = createRuntime(app);

    app.services.smarthome = {
      connected: () => rt.enabled() && Boolean(rt.client?.connected),
      /**
       * For other server modules (the car's battery sensor): a sensor's live reading. Only
       * `sensor.` and `binary_sensor.` readings are ever given out — never a person, a phone's
       * whereabouts or anything that can be operated — and nothing in a room the admin hid.
       */
      state(entityId) {
        const c = rt.enabled() ? rt.client : null;
        if (!c?.connected || typeof entityId !== 'string') return null;
        const domain = entityId.slice(0, entityId.indexOf('.'));
        if (domain !== 'sensor' && domain !== 'binary_sensor') return null;
        const known = rt.store.thingByEntity(entityId);
        if (known?.kind === 'person') return null;
        // Hidden by the admin: the room Homewick has it in, or the room Home Assistant has it in.
        const area = c.areaOf(entityId);
        const rooms = [known?.roomId ? rt.store.room(known.roomId) : null, area ? rt.store.rooms().find((r) => r.areaId === area) : null];
        if (rooms.some((r) => r?.hidden)) return null;
        const s = c.states.get(entityId);
        return s ? { state: s.state, attributes: s.attributes, lastChanged: s.last_changed ?? null } : null;
      },
    };

    const log = createLog(app);
    registerRoutes(app, rt, log);
    registerControl(app, rt, log);
    registerAccess(app, rt, log);
    registerPlatform(app, rt);

    // A former grown-up keeps their own say over which Home Assistant person they are.
    app.services.members?.onRoleChanged?.((memberId, { from, to }) => {
      if ((from === 'child') !== (to === 'child')) rt.store.setWasGrownUp(memberId, to === 'child' && Boolean(app.services.members?.isFormerGrownUp?.(memberId)));
    });

    // Someone removed from the family is no longer shown, tracked or told anything.
    app.services.members?.onRemoved((memberId) => {
      rt.store.forgetMember(memberId);
      rt.publishNow();
    });

    // Keeps running while the area is off: the tick is what drops the Home Assistant connection.
    app.scheduler.every('smarthome-tick', 30_000, () => rt.tick(), { runWhenOff: true });
    app.addHook('onClose', async () => rt.close());

    // A demo server talks to its own simulated house (./demo.ts) and never to a real one.
    if (app.config.demo) await startSimulatedHouse(app, rt);
    // Tests and seeding start without background work; the routes connect explicitly.
    else if (!app.config.disableJobs) rt.connect();
  },
};

export default mod;
