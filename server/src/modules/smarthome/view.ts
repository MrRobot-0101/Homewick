/**
 * What each person sees: the dashboard, the short summary, and (for admins) the set-up.
 * Everything is built from the allow-list and the live cache, and filtered for the viewer
 * here on the server — a child's view simply does not contain costs, a hidden person is
 * simply not in the list.
 */
import type {
  ID,
  SmartAppliance,
  SmartEnergyNow,
  SmartEnergyRole,
  SmartEnergyUse,
  SmartHomeSetup,
  SmartHomeSummary,
  SmartHomeView,
  SmartPresence,
  SmartRoom,
  SmartScene,
  SmartSetupCandidate,
  SmartSetupThing,
  SmartSolar,
} from '@homewick/shared';
import type { AuthContext } from '../../core/types.js';
import { boostBlocked, heatingRange } from './access.js';
import { listOf, openSince } from './alerts.js';
import { shownState } from './appliances.js';
import { ENERGY_ROLES, ROLE_KINDS } from './discover.js';
import { bucketSamples, FLOW_FLOOR_W, numberOf, powerComparison, roundTo, solarSummary, toWatts } from './energy.js';
import { formatWatts, isAvailable, readHeating, readHotWater, readLight, readOpening, readPerson, readingText } from './read.js';
import { reportedAt, type HaState } from './ha.js';
import { HISTORY_KINDS, type Runtime } from './runtime.js';
import type { Thing } from './store.js';

const SPARK_HOURS = 6;
const SPARK_BUCKET_MS = 5 * 60_000;

const isGrown = (auth: AuthContext) => auth.role === 'admin' || auth.role === 'adult';

/** Locks, alarm panels and who is home are for grown-ups: children and wall displays are never sent them. */
export const GROWN_UPS_ONLY_KINDS: readonly Thing['kind'][] = ['lock', 'alarm', 'person'];
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
/** When a state was last reported, as an ISO time. */
const reportedIso = (s: HaState | null | undefined): string | null => iso(reportedAt(s));

function emptyView(rt: Runtime, auth: AuthContext): SmartHomeView {
  return {
    status: rt.status(auth),
    can: rt.can(auth),
    me: null,
    presence: [],
    energy: null,
    rooms: [],
    heating: [],
    hotWater: [],
    lights: [],
    scenes: [],
    appliances: [],
    openings: [],
    solar: null,
  };
}

/** Signed flows in watts, using the family's choice of which way round each sensor reads. */
function flows(rt: Runtime) {
  const energy = rt.store.energy();
  const solar = toWatts(rt.stateOf(rt.roleThing('solarPower')));
  const gridRaw = toWatts(rt.stateOf(rt.roleThing('gridPower')));
  const batteryRaw = toWatts(rt.stateOf(rt.roleThing('batteryPower')));
  const grid = gridRaw === null ? null : energy.gridPositiveIsExport ? -gridRaw : gridRaw;
  const battery = batteryRaw === null ? null : energy.batteryPositiveIsDischarging ? -batteryRaw : batteryRaw;
  const meterState = rt.stateOf(rt.roleThing('electricityPower'));
  const metered = toWatts(meterState);
  // Without a whole-house sensor, what the house uses is what comes in minus what goes into the battery.
  const derived = solar !== null && grid !== null ? Math.max(0, solar + grid - (battery ?? 0)) : null;
  return { solar, grid, battery, house: metered ?? derived, meterState: metered !== null ? meterState : null };
}

function spark(rt: Runtime, series: string) {
  return bucketSamples(rt.store.samples(series, rt.now().getTime() - SPARK_HOURS * 3_600_000), SPARK_BUCKET_MS);
}

function buildEnergy(rt: Runtime, auth: AuthContext): SmartEnergyNow | null {
  const f = flows(rt);
  const showCost = isGrown(auth);
  const services = rt.app.services.energy;
  let costSource: SmartEnergyNow['costSource'] = null;

  const use = (role: 'electricityToday' | 'gasToday', costRole: 'electricityCost' | 'gasCost', rate: () => number | null | undefined): SmartEnergyUse | null => {
    const today = rt.today(role);
    if (!today) return null;
    let cost: number | null = null;
    if (showCost) {
      const sensor = rt.today(costRole);
      if (sensor) {
        cost = sensor.value;
        costSource = 'home_assistant';
      } else {
        let pence: number | null | undefined = null;
        try {
          pence = rate();
        } catch {
          pence = null;
        }
        if (typeof pence === 'number' && Number.isFinite(pence) && pence > 0) {
          cost = (today.value * pence) / 100;
          costSource ??= 'tariff';
        }
      }
    }
    return { kwh: roundTo(today.value, 2), cost: cost === null ? null : roundTo(cost, 2), since: iso(today.since) };
  };

  const electricityToday = use('electricityToday', 'electricityCost', () => services?.electricityUnitRate());
  const gasToday = use('gasToday', 'gasCost', () => services?.gasUnitRate());
  if (f.house === null && !electricityToday && !gasToday) return null;
  const costs = [electricityToday?.cost, gasToday?.cost].filter((c): c is number => typeof c === 'number');
  return {
    powerNow: f.house === null ? null : Math.round(f.house),
    comparison: f.house === null ? null : powerComparison(f.house),
    electricityToday,
    gasToday,
    costToday: costs.length ? roundTo(costs.reduce((a, b) => a + b, 0), 2) : null,
    costSource: costs.length ? costSource : null,
    spark: spark(rt, 'power'),
    powerAt: reportedIso(f.meterState),
    stale: rt.isStale(f.meterState),
  };
}

function buildSolar(rt: Runtime): SmartSolar | null {
  const f = flows(rt);
  const level = numberOf(rt.stateOf(rt.roleThing('batteryLevel')));
  const today = rt.today('solarToday');
  if (f.solar === null && today === null && level === null && f.battery === null) return null;
  const batteryState = f.battery === null ? null : f.battery > FLOW_FLOOR_W ? 'charging' : f.battery < -FLOW_FLOOR_W ? 'discharging' : 'idle';
  return {
    solarNow: f.solar === null ? null : Math.max(0, Math.round(f.solar)),
    solarToday: today ? roundTo(today.value, 1) : null,
    batteryLevel: level === null ? null : Math.min(100, Math.max(0, Math.round(level))),
    batteryState,
    batteryPower: f.battery === null ? null : Math.abs(Math.round(f.battery)),
    grid: f.grid === null ? null : { direction: f.grid > FLOW_FLOOR_W ? 'import' : f.grid < -FLOW_FLOOR_W ? 'export' : 'idle', watts: Math.abs(Math.round(f.grid)) },
    summary: solarSummary(f),
    spark: spark(rt, 'solar'),
  };
}

function buildAppliances(rt: Runtime): SmartAppliance[] {
  return rt.store.appliances().map((a) => {
    const sensor = rt.store.thing(a.config.sensorId);
    const s = rt.stateOf(sensor);
    const state = shownState(a.state);
    const watts = a.config.mode === 'power' ? toWatts(s) : null;
    return {
      id: a.id,
      name: a.config.name,
      icon: a.config.icon,
      kind: a.config.kind,
      state: !isAvailable(s) && state === 'idle' ? 'unknown' : state,
      startedAt: state === 'running' ? iso(a.state.startedAt) : null,
      finishedAt: state === 'finished' ? iso(a.state.finishedAt) : null,
      powerNow: watts === null ? null : Math.round(watts),
    };
  });
}

/**
 * Whether someone's match with a Home Assistant person is theirs to undo, with "This isn't me": a grown-up, or a
 * former grown-up.
 */
export function keepsOwnMatch(rt: Runtime, memberId: ID): boolean {
  const member = rt.members().find((m) => m.id === memberId);
  return Boolean(member) && (member!.role !== 'child' || rt.store.wasGrownUp(memberId));
}

/**
 * Those, other than the person matched now, who held this Home Assistant person before and are still in the family.
 * Empty once another grown-up has agreed that it is not theirs.
 */
export function earlierHolders(rt: Runtime, t: Pick<Thing, 'entityId' | 'memberId'>): ID[] {
  if (!t.memberId || rt.store.agreedFor(t.entityId) === t.memberId) return [];
  const family = new Set(rt.members().map((m) => m.id));
  return rt.store.holders(t.entityId).filter((id) => id !== t.memberId && family.has(id));
}

/** What `memberId` can answer about who held a Home Assistant person before the admin it is matched to now. */
function matchQuestions(rt: Runtime, memberId: ID | null): NonNullable<SmartHomeView['matchQuestions']> {
  const me = rt.members().find((m) => m.id === memberId);
  if (!me) return [];
  const admins = new Set(rt.members().filter((m) => m.role === 'admin').map((m) => m.id));
  const settled = Boolean(rt.app.services.members?.settledGrownUp?.(me.id));
  return rt.store.things().flatMap((t) => {
    if (t.kind !== 'person' || !t.memberId || !admins.has(t.memberId)) return [];
    const earlier = earlierHolders(rt, t);
    const own = earlier.includes(me.id);
    if (!earlier.length || (!own && (me.id === t.memberId || !settled))) return [];
    return [{ id: t.id, name: t.name, memberId: t.memberId, earlier, own }];
  });
}

/**
 * Only people matched to someone in the household are ever shown, and only once that person has switched it on themselves.
 * What they agreed to show is whether they are in, or where: not since when.
 */
function buildPresence(rt: Runtime, memberIds: Set<ID>): SmartPresence[] {
  const shown = rt.store.presenceShown();
  return rt.store
    .things()
    .filter((t): t is Thing & { memberId: ID } => t.kind === 'person' && rt.visible(t) && t.memberId !== null && memberIds.has(t.memberId) && shown.has(t.memberId))
    .map((t) => ({ id: t.id, name: t.name, memberId: t.memberId, ...readPerson(rt.stateOf(t)), since: null }))
    .sort((a, b) => Number(b.home === true) - Number(a.home === true) || a.name.localeCompare(b.name));
}

export function buildView(rt: Runtime, auth: AuthContext): SmartHomeView {
  const view = emptyView(rt, auth);
  // Until an admin has reviewed the proposal, nothing about the house is shown to anyone.
  if (!view.status.configured || !view.status.setupDone) return view;

  const store = rt.store;
  const unit = rt.client?.config?.temperatureUnit ?? '°C';
  const members = new Set(rt.members().map((m) => m.id));
  const grownUpScene = new Map<ID, boolean>();
  const sceneForGrownUps = (t: Thing) => {
    if (!grownUpScene.has(t.id)) grownUpScene.set(t.id, rt.sceneScope(t).grownUpsOnly);
    return grownUpScene.get(t.id)!;
  };
  // Plain plugs, routines and scenes that do more than lights simply do not exist for children and displays,
  // and nor do locks, alarm panels or who is home.
  const grown = isGrown(auth);
  const shown = (t: Thing): boolean => {
    if (!grown && GROWN_UPS_ONLY_KINDS.includes(t.kind)) return false;
    if (t.kind === 'switch') return t.lamp || view.can.plugs;
    if (t.kind === 'script') return view.can.scripts;
    if (t.kind === 'scene') return view.can.scripts || !sceneForGrownUps(t);
    return true;
  };
  const things = store.things().filter((t) => rt.visible(t) && shown(t));
  const boosts = rt.boosts();
  const byKind = (...kinds: Thing['kind'][]) => things.filter((t) => kinds.includes(t.kind));
  const since = openSince(rt);

  // What this viewer may change, and how the last change someone asked for is going.
  const control = (t: Thing) => ({ canControl: rt.mayUse(auth, t), confirmation: rt.commands.latestFor(t.id) });
  view.lights = byKind('light', 'switch').map((t) => ({ ...readLight(t, rt.stateOf(t)), ...control(t) }));
  view.heating = byKind('heating').map((t) => {
    const s = rt.stateOf(t);
    const zone = readHeating(t, s, unit, boosts[t.id]);
    const range = heatingRange(rt, t, zone);
    const boost = boostBlocked(rt, auth, t) ? { ...zone.boost, blocked: true } : zone.boost;
    return { ...zone, boost, min: range.min, max: range.max, safeRange: range.safe, updatedAt: reportedIso(s), stale: rt.isStale(s), ...control(t) };
  });
  view.hotWater = byKind('hot_water').map((t) => ({ ...readHotWater(t, rt.stateOf(t), unit), ...control(t) }));
  view.openings = byKind('door', 'window', 'garage', 'lock', 'alarm')
    .map((t) => readOpening(t, rt.stateOf(t)))
    .map((o) => (o.open && since[o.id] !== undefined ? { ...o, since: new Date(since[o.id]).toISOString() } : o))
    .sort((a, b) => Number(b.open) - Number(a.open) || a.name.localeCompare(b.name));
  // On a wall display, a scene needs someone's PIN (it can change several lights at once).
  const pin = auth.role === 'display';
  // …and only the people who may run it themselves are offered.
  const people = pin ? rt.members() : [];
  const pinFor = (t: Thing) =>
    pin ? { needsPin: true, pinMemberIds: people.filter((m) => rt.mayUse({ sessionId: auth.sessionId, role: m.role, memberId: m.id }, t)).map((m) => m.id) } : { needsPin: false };
  view.scenes = [
    ...byKind('scene').map((t): SmartScene => ({ id: t.id, name: t.name, icon: t.icon, roomId: t.roomId, kind: 'scene', grownUpsOnly: sceneForGrownUps(t), ...control(t), ...pinFor(t) })),
    ...byKind('script').map((t): SmartScene => ({ id: t.id, name: t.name, icon: t.icon, roomId: t.roomId, kind: 'script', grownUpsOnly: true, ...control(t), ...pinFor(t) })),
  ];
  view.presence = grown ? buildPresence(rt, members) : [];
  view.appliances = buildAppliances(rt);
  view.energy = buildEnergy(rt, auth);
  view.solar = buildSolar(rt);

  // Everyone matched to a Home Assistant person keeps their own "show whether I'm home" switch.
  // Someone who can undo their match is offered that even when the person is left out, and so is anyone whose
  // person Home Assistant no longer has.
  const own = auth.memberId !== null && members.has(auth.memberId) && keepsOwnMatch(rt, auth.memberId);
  if (auth.memberId && members.has(auth.memberId) && store.things().some((t) => t.kind === 'person' && (own || rt.visible(t) || !t.present) && t.memberId === auth.memberId)) {
    view.me = { presenceShown: store.presenceShown().has(auth.memberId) };
    if (keepsOwnMatch(rt, auth.memberId)) view.canReleaseMatch = true;
  }
  const questions = matchQuestions(rt, auth.memberId);
  if (questions.length) view.matchQuestions = questions;

  const rooms: SmartRoom[] = [];
  for (const room of store.rooms()) {
    if (room.hidden) continue;
    const mine = things.filter((t) => t.roomId === room.id && t.kind !== 'person');
    if (!mine.length) continue;
    let readingState: HaState | null = null;
    const reading = (kind: 'temperature' | 'humidity'): number | null => {
      for (const t of mine) {
        if (t.kind !== kind) continue;
        const s = rt.stateOf(t);
        const n = numberOf(s);
        if (n !== null) {
          if (kind === 'temperature' || !readingState) readingState = s;
          return roundTo(n, kind === 'temperature' ? 1 : 0);
        }
      }
      return null;
    };
    const zones = view.heating.filter((z) => z.roomId === room.id);
    const lights = view.lights.filter((l) => l.roomId === room.id && l.kind === 'light');
    const anythingToShow = mine.some((t) => ['light', 'switch', 'heating', 'hot_water', 'scene', 'temperature', 'humidity', 'door', 'window', 'garage', 'lock'].includes(t.kind));
    if (!anythingToShow) continue;
    rooms.push({
      id: room.id,
      name: room.name,
      icon: room.icon,
      temperature: reading('temperature') ?? zones.find((z) => z.current !== null)?.current ?? null,
      humidity: reading('humidity'),
      unit,
      lightsOn: lights.filter((l) => l.on).length,
      lightsTotal: lights.length,
      open: view.openings.filter((o) => o.roomId === room.id && o.open && o.kind !== 'lock' && o.kind !== 'alarm').map((o) => o.name),
      heatingTarget: zones.find((z) => z.on && z.target !== null)?.target ?? null,
      hasControls: mine.some((t) => ['light', 'switch', 'heating', 'hot_water', 'scene'].includes(t.kind)),
      readingAt: reportedIso(readingState),
      stale: rt.isStale(readingState),
    });
  }
  view.rooms = rooms;
  return view;
}

export function buildSummary(rt: Runtime, auth: AuthContext): SmartHomeSummary {
  const view = buildView(rt, auth);
  const ready = view.status.configured && view.status.setupDone;
  const home = view.presence.filter((p) => p.home === true).map((p) => ({ name: p.name, memberId: p.memberId }));
  const away = view.presence.filter((p) => p.home === false).map((p) => ({ name: p.name, memberId: p.memberId }));
  const open = view.openings.filter((o) => o.open && o.kind !== 'alarm').map((o) => o.name);
  const lightsOn = view.lights.filter((l) => l.kind === 'light' && l.on).length;
  const on = view.heating.filter((z) => z.on);
  const first = on.find((z) => z.current !== null && z.target !== null) ?? on[0];
  const heating = !view.heating.length
    ? null
    : !on.length
      ? view.heating.some((z) => !z.available)
        ? 'Some heating is not responding'
        : 'The heating is off'
      : `Heating is on in ${on.length === 1 ? on[0].name : `${on.length} places`}${first && on.length > 1 ? ` · ${first.name}` : ''}${first && first.current !== null && first.target !== null ? ` ${first.current}° → ${first.target}°` : ''}`;

  const bits: string[] = [];
  if (view.presence.length) {
    // "Everyone" and "Nobody" only when it is known where each of them is.
    const all = view.presence.length;
    bits.push(home.length === all ? 'Everyone is home' : away.length === all ? 'Nobody is home' : home.length ? `${listOf(home.map((p) => p.name))} ${home.length === 1 ? 'is' : 'are'} home` : '');
  }
  if (view.energy?.powerNow != null) bits.push(`using ${formatWatts(view.energy.powerNow)}`);
  const doors = view.openings.filter((o) => o.kind !== 'alarm');
  const silent = doors.filter((o) => !o.available).map((o) => o.name);
  if (open.length) bits.push(`${open.length === 1 ? open[0] : `${open.length} things`} open`);
  // No signal is not the same as shut.
  if (silent.length) bits.push(`no signal from ${silent.length === 1 ? silent[0] : `${silent.length} things`}`);
  else if (doors.length && !open.length) bits.push('all closed');
  for (const a of view.appliances) if (a.state === 'running') bits.push(`${a.name} running`);

  return {
    connected: view.status.connected,
    headline: ready ? bits.filter(Boolean).join(' · ') : '',
    home,
    away,
    powerNow: view.energy?.powerNow ?? null,
    open,
    lightsOn,
    appliances: view.appliances.map(({ id, name, icon, state, finishedAt }) => ({ id, name, icon, state, finishedAt })),
    heating,
    solar: view.solar?.summary ?? null,
    controls: view.lights.some((l) => l.canControl) || view.scenes.some((x) => x.canControl),
  };
}

/* ───────────── Set-up (admin) ───────────── */

/** "This scene also changes: Front door lock and House alarm." */
export function sceneCaution(changes: string[] | null): string {
  if (!changes) return 'Homewick cannot see what this scene changes, so only grown-ups can use it.';
  const names = [...new Set(changes)];
  const shown = names.length > 6 ? [...names.slice(0, 5), `${names.length - 5} more`] : names;
  return `This scene also changes: ${listOf(shown)}.`;
}

/** The states a "what is the appliance doing" sensor can report, when it lists them. */
function statesOf(rt: Runtime, t: Thing): string[] | undefined {
  const raw = rt.stateOf(t)?.attributes.options;
  if (!Array.isArray(raw)) return undefined;
  const list = raw.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 60).slice(0, 40);
  return list.length ? list : undefined;
}

export function buildSetup(rt: Runtime, auth: AuthContext): SmartHomeSetup {
  rt.members(); // a member removed since the last look no longer counts as matched
  const store = rt.store;
  const unit = rt.client?.config?.temperatureUnit ?? '°C';
  const rooms = store.rooms();
  const roomName = new Map(rooms.map((r) => [r.id, r.name]));
  const all = store.things();

  const setupThing = (t: Thing): SmartSetupThing => {
    const scope = t.kind === 'scene' ? rt.sceneScope(t) : null;
    return {
      id: t.id,
      kind: t.kind,
      name: t.name,
      originalName: t.originalName,
      icon: t.icon,
      roomId: t.roomId,
      included: t.included,
      reading: readingText(t, rt.stateOf(t), unit),
      present: t.present,
      lamp: t.kind === 'switch' && t.lamp,
      grownUpsOnly: t.kind === 'script' || (t.kind === 'switch' && !t.lamp) || Boolean(scope?.grownUpsOnly),
      caution: scope?.grownUpsOnly ? sceneCaution(scope.changes) : null,
    };
  };
  const candidate = (t: Thing): SmartSetupCandidate => ({ id: t.id, name: t.name, roomName: t.roomId ? (roomName.get(t.roomId) ?? null) : null, reading: readingText(t, rt.stateOf(t), unit) });

  // The review screen is about things with a place on the dashboard; meters and people have their own steps.
  const reviewKinds: Thing['kind'][] = ['light', 'switch', 'heating', 'hot_water', 'scene', 'script', 'temperature', 'humidity', 'door', 'window', 'garage', 'lock', 'alarm'];
  const reviewable = all.filter((t) => reviewKinds.includes(t.kind) && t.present);
  const energy = store.energy();
  const shown = store.presenceShown();

  const energyCandidates = {} as Record<SmartEnergyRole, SmartSetupCandidate[]>;
  for (const role of ENERGY_ROLES) {
    energyCandidates[role] = all.filter((t) => ROLE_KINDS[role].includes(t.kind) && (t.present || energy.roles[role] === t.id)).map(candidate);
  }

  return {
    status: rt.status(auth),
    rooms: rooms
      .map((r) => ({ id: r.id, name: r.name, icon: r.icon, hidden: r.hidden, things: reviewable.filter((t) => t.roomId === r.id).map(setupThing) }))
      .filter((r) => r.things.length),
    unassigned: reviewable.filter((t) => !t.roomId || !roomName.has(t.roomId)).map(setupThing),
    energy,
    energyCandidates,
    people: all
      .filter((t) => t.kind === 'person' && t.present)
      .map((t) => {
        // Whether someone is home is not shown here either until they have switched it on themselves.
        const shared = Boolean(t.memberId && shown.has(t.memberId));
        const locked = Boolean(t.memberId && t.memberId !== auth.memberId && keepsOwnMatch(rt, t.memberId) && !store.matchOpen(t.memberId));
        return { id: t.id as ID, name: t.name, included: t.included, memberId: t.memberId, home: shared ? readPerson(rt.stateOf(t)).home : null, shared, ...(locked ? { locked } : {}) };
      }),
    appliances: store.appliances().map((a) => ({ id: a.id, ...a.config })),
    applianceSensors: {
      power: all.filter((t) => t.kind === 'power' && t.present).map(candidate),
      state: all.filter((t) => t.kind === 'status' && t.present).map((t) => ({ ...candidate(t), ...(statesOf(rt, t) ? { states: statesOf(rt, t) } : {}) })),
      doors: all.filter((t) => t.kind === 'door' && t.present).map(candidate),
    },
    alerts: store.alerts(),
    permissions: store.permissions(),
    history: store.history(),
    historyCandidates: all.filter((t) => HISTORY_KINDS.includes(t.kind) && t.present && rt.allowed(t)).map(candidate),
  };
}
