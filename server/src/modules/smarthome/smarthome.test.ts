import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppNotification,
  SmartApplianceConfig,
  SmartHomeSetup,
  SmartHomeStatus,
  SmartHomeSummary,
  SmartHomeView,
  SmartSetupThing,
} from '@homewick/shared';
import { createTestApp, TEST_PIN, withoutIdsOrTimes, type TestApp } from '../../test/helpers.js';
import { initialCycle, observeDoor, observePower, observeStateWord, readStateWord, shownState, tickCycle, type CycleTiming } from './appliances.js';
import { createTracker, type SavedCommand } from './commands.js';
import { classify, proposeAppliances, proposeRoles, roleScore } from './discover.js';
import { KWH_PER_M3_GAS, meterStep, meterToday, powerComparison, solarSummary, toKwh, toPounds, toWatts } from './energy.js';
import { RECORD_MAX, startFakeHomeAssistant, type FakeHomeAssistant } from './fake/server.js';
import { DEFAULT_BACKOFF, HaClient, MAX_ANSWER_BYTES, normaliseHaUrl, testHaConnection, websocketUrl, type HaState, type SocketLike } from './ha.js';
import { FAKE_TLS_CERT, FAKE_TLS_KEY } from './fake/tls.js';
import http from 'node:http';
import net from 'node:net';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { runMigrations } from '../../core/db.js';
import { smarthomeRuntime } from './index.js';
import { smarthomeMigrations } from './store.js';
import { getRuntime } from '../notifications/service.js';

/* ──────────────────────────────── Plumbing ─────────────────────────────── */

// Each test starts a fake Home Assistant and a whole Homewick: allow for a busy machine running every suite at once.
vi.setConfig({ testTimeout: 20_000 });

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.super-secret-long-lived-token.c2lnbmF0dXJl';
const ENTITY_ID = /\b(light|switch|sensor|binary_sensor|climate|water_heater|scene|script|person|lock|cover|alarm_control_panel|device_tracker)\.[a-z0-9_]+/;

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

async function as<T = any>(t: TestApp, cookie: string, method: Method, url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T, raw: res.body };
}

async function displayCookie(t: TestApp): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

async function waitFor(check: () => boolean | Promise<boolean>, what = 'condition', timeoutMs = 4_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (await check()) return;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

type Sent = { kind: string; title: string; body: string; url: string; memberIds?: string[]; dedupeKey?: string };

function stubNotify(t: TestApp) {
  const send = vi.fn(async (_input: Sent) => undefined);
  t.app.services.notify = { send: send as never };
  return send;
}

interface House {
  t: TestApp;
  ha: FakeHomeAssistant;
  rt: ReturnType<typeof smarthomeRuntime>;
  sam: { id: string; cookie: string };
  maya: { id: string; cookie: string };
  view(cookie?: string): Promise<SmartHomeView>;
  setup(): Promise<SmartHomeSetup>;
  /** A thing's Homewick id by its name in the set-up. */
  id(name: string): Promise<string>;
  /** Wait until Homewick's cache has caught up with a change made in the fake. */
  settled(entityId: string, state: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * A household (Alex admin, Sam adult, Maya child) connected to the fake house; `done` = set-up reviewed.
 * `people` (default on): the admin matches the three Home Assistant people to them, and each of
 * them switches on "show whether I'm home" themselves — nothing does either automatically.
 */
async function house(opts: { done?: boolean; connect?: boolean; people?: boolean } = {}): Promise<House> {
  const t = await createTestApp();
  const ha = await startFakeHomeAssistant({ token: TOKEN });
  const rt = smarthomeRuntime(t.app);
  rt.seams.pollMs = 120;
  rt.seams.backoffMs = [80];
  rt.seams.publishMs = 150;
  rt.seams.registryGraceMs = 400;
  const sam = await t.addMember({ name: 'Sam', role: 'adult' });
  const maya = await t.addMember({ name: 'Maya', role: 'child' });
  const h: House = {
    t,
    ha,
    rt,
    sam: { id: sam.member.id, cookie: sam.cookie },
    maya: { id: maya.member.id, cookie: maya.cookie },
    view: async (cookie) => (await as<SmartHomeView>(t, cookie ?? t.cookie, 'GET', '/api/smarthome')).body,
    setup: async () => (await t.api<SmartHomeSetup>('GET', '/api/smarthome/setup')).body,
    async id(name) {
      const s = await h.setup();
      const all: { id: string; name: string }[] = [
        ...s.rooms.flatMap((r) => r.things),
        ...s.unassigned,
        ...s.people,
        ...Object.values(s.energyCandidates).flat(),
        ...s.applianceSensors.power,
        ...s.applianceSensors.state,
        ...s.applianceSensors.doors,
      ];
      const found = all.find((x) => x.name === name);
      if (!found) throw new Error(`No thing called ${name}`);
      return found.id;
    },
    settled: (entityId, state) => waitFor(() => rt.client?.states.get(entityId)?.state === state, `${entityId} = ${state}`),
    async close() {
      await t.close();
      await ha.stop();
    },
  };
  if (opts.connect !== false) {
    const res = await t.api('PUT', '/api/smarthome/connection', { url: ha.url, token: TOKEN });
    if (res.status !== 200) throw new Error(`connect failed: ${JSON.stringify(res.body)}`);
    if (opts.people !== false) {
      const people = (await h.setup()).people;
      const who: Record<string, string> = { Alex: t.admin.id, Sam: sam.member.id, Maya: maya.member.id };
      const matched = await t.api('PUT', '/api/smarthome/setup/people', { people: people.map((p) => ({ id: p.id, memberId: who[p.name] ?? null, included: p.included })) });
      if (matched.status !== 200) throw new Error(`people failed: ${JSON.stringify(matched.body)}`);
      for (const cookie of [t.cookie, sam.cookie, maya.cookie]) await as(t, cookie, 'PUT', '/api/smarthome/presence/me', { shown: true });
    }
    if (opts.done !== false) await t.api('POST', '/api/smarthome/setup/done');
  }
  return h;
}

/** A grown-up chooses what a child (or a wall display) may use, by the things' names. */
async function allowChild(h: House, memberId: string, names: string[]) {
  const thingIds = await Promise.all(names.map((n) => h.id(n)));
  const res = await h.t.api('PUT', `/api/smarthome/access/members/${memberId}`, { thingIds });
  if (res.status !== 200) throw new Error(`allow failed: ${JSON.stringify(res.body)}`);
}
async function allowDisplay(h: House, displayId: string, names: string[]) {
  const thingIds = await Promise.all(names.map((n) => h.id(n)));
  const res = await h.t.api('PUT', `/api/smarthome/access/displays/${displayId}`, { thingIds });
  if (res.status !== 200) throw new Error(`allow failed: ${JSON.stringify(res.body)}`);
}
/** A wall display, with its link id. */
async function newDisplay(t: TestApp, name = 'Kitchen'): Promise<{ cookie: string; id: string }> {
  const paired = await t.pairDisplay(name);
  return { cookie: paired.cookie, id: paired.displayLinkId };
}
/** Everything Maya is given in the permission tests. */
const MAYA_THINGS = ['Hallway light', 'Lamp by the sofa', 'Movie night', 'All cosy', 'Good morning', 'Living room', 'Hot water', 'Kitchen spotlights'];

let open: { close(): Promise<void> }[] = [];
const track = <T extends { close(): Promise<void> }>(x: T): T => {
  open.push(x);
  return x;
};
beforeEach(() => {
  open = [];
});
afterEach(async () => {
  for (const x of open) await x.close();
});

const state = (entity_id: string, value: string, attributes: Record<string, unknown> = {}): HaState => ({ entity_id, state: value, attributes, last_changed: '2026-12-07T10:00:00.000Z', last_updated: '2026-12-07T10:00:00.000Z' });

/* ─────────────────────────── Pure: appliance cycles ─────────────────────── */

describe('appliance cycle detection', () => {
  const MIN = 60_000;
  const T0 = Date.parse('2026-12-07T10:00:00.000Z');
  const cfg: CycleTiming = { mode: 'power', startWatts: 10, startMinutes: 2, stopWatts: 5, stopMinutes: 4, nudgeMinutes: 30, doorId: 'door' };

  /** Feed (minute, watts) readings; returns every event with the minute it fired on. */
  function run(readings: [number, number][], s = initialCycle(), timing: CycleTiming = cfg) {
    const events: { type: string; minute: number; at: number }[] = [];
    for (const [minute, watts] of readings) {
      for (const e of observePower(s, timing, watts, T0 + minute * MIN)) events.push({ type: e.type, minute, at: (e.at - T0) / MIN });
    }
    return { s, events };
  }

  it('starts only after the power has stayed up for the start time', () => {
    const { s, events } = run([
      [0, 300],
      [1, 280],
    ]);
    expect(events).toEqual([]);
    expect(shownState(s)).toBe('idle');
    expect(tickCycle(s, cfg, T0 + 2 * MIN).map((e) => e.type)).toEqual(['started']);
    expect(shownState(s)).toBe('running');
    expect(s.startedAt).toBe(T0);
  });

  it('ignores a blip shorter than the start time', () => {
    const { s, events } = run([
      [0, 40],
      [1, 0.5],
      [5, 0.5],
    ]);
    expect(events).toEqual([]);
    expect(shownState(s)).toBe('idle');
  });

  it('does not finish during a pause shorter than the stop time, and finishes once the stop time has passed', () => {
    const { s, events } = run([
      [0, 2000],
      [3, 1800],
      [20, 2], // pause between rinses
      [22, 3],
      [23, 450], // back to work before 4 minutes are up
      [40, 1], // the real end
      [43, 0.5],
    ]);
    expect(events.map((e) => e.type)).toEqual(['started']);
    expect(shownState(s)).toBe('running');
    const end = tickCycle(s, cfg, T0 + 44 * MIN);
    expect(end.map((e) => e.type)).toEqual(['finished']);
    // "Finished at" is when the power dropped, not when Homewick became sure.
    expect(end[0].at).toBe(T0 + 40 * MIN);
    expect(s.finishedAt).toBe(T0 + 40 * MIN);
    expect(shownState(s)).toBe('finished');
  });

  it('has hysteresis: a reading between the stop and start thresholds changes nothing', () => {
    // Running, then idling at 7 W (above stop=5, below start=10): still running.
    const a = run([
      [0, 500],
      [3, 500],
      [10, 7],
      [30, 7],
    ]);
    expect(shownState(a.s)).toBe('running');
    // Idle, then 7 W: never starts.
    const b = run([
      [0, 7],
      [30, 7],
    ]);
    expect(shownState(b.s)).toBe('idle');
    expect(b.events).toEqual([]);
  });

  it('looks at the new level first after a gap in the readings', () => {
    // Offline during a pause, and busy when it is back: still the same wash.
    const s = initialCycle();
    observePower(s, cfg, 2000, T0);
    observePower(s, cfg, 2000, T0 + 2 * MIN);
    observePower(s, cfg, 1, T0 + 10 * MIN);
    expect(observePower(s, cfg, 400, T0 + 20 * MIN)).toEqual([]);
    expect(s).toMatchObject({ phase: 'running', startedAt: T0 });
    // Still quiet when it is back: it finished when the power dropped.
    observePower(s, cfg, 1, T0 + 30 * MIN);
    expect(observePower(s, cfg, 1, T0 + 40 * MIN)).toEqual([expect.objectContaining({ type: 'finished', at: T0 + 30 * MIN })]);
    // A blip before the gap is not the start of a wash.
    const blip = initialCycle();
    observePower(blip, cfg, 2000, T0);
    expect(observePower(blip, cfg, 0, T0 + 10 * MIN)).toEqual([]);
    expect(blip.phase).toBe('idle');
  });

  it('gives each cycle its own id and fires once per cycle', () => {
    const { events, s } = run([
      [0, 500],
      [3, 500],
      [30, 0],
      [35, 0],
      [36, 0],
      [60, 600],
      [63, 600],
      [90, 0],
      [95, 0],
    ], initialCycle(), { ...cfg, doorId: null });
    expect(events.map((e) => e.type)).toEqual(['started', 'finished', 'started', 'finished']);
    expect(s.cycleId).toBe(new Date(T0 + 60 * MIN).toISOString());
  });

  it('keeps showing "finished" while the next load is only just starting, and after a blip', () => {
    const { s } = run([
      [0, 500],
      [3, 500],
      [30, 0],
      [35, 0],
    ]);
    expect(shownState(s)).toBe('finished');
    observePower(s, cfg, 50, T0 + 40 * MIN);
    expect(shownState(s)).toBe('finished');
    observePower(s, cfg, 0, T0 + 41 * MIN);
    expect(s.phase).toBe('finished');
  });

  it('nudges once if the door stays shut, and not at all once it has been opened', () => {
    const a = run([
      [0, 500],
      [3, 500],
      [30, 0],
      [35, 0],
    ]).s;
    expect(tickCycle(a, cfg, T0 + 59 * MIN)).toEqual([]);
    expect(tickCycle(a, cfg, T0 + 61 * MIN).map((e) => e.type)).toEqual(['nudge']);
    expect(tickCycle(a, cfg, T0 + 90 * MIN)).toEqual([]);

    const b = run([
      [0, 500],
      [3, 500],
      [30, 0],
      [35, 0],
    ]).s;
    observeDoor(b, true);
    expect(shownState(b)).toBe('idle');
    expect(tickCycle(b, cfg, T0 + 61 * MIN)).toEqual([]);
    // No door sensor, no nudge.
    const c = run([
      [0, 500],
      [3, 500],
      [30, 0],
      [35, 0],
    ]).s;
    expect(tickCycle(c, { ...cfg, doorId: null }, T0 + 61 * MIN)).toEqual([]);
  });

  it('retires "finished" after twelve hours', () => {
    const { s } = run([
      [0, 500],
      [3, 500],
      [30, 0],
      [35, 0],
    ]);
    tickCycle(s, { ...cfg, doorId: null }, T0 + (30 + 12 * 60) * MIN);
    expect(shownState(s)).toBe('idle');
  });

  it('reads state sensors: running words, finished words, and ignores "unavailable"', () => {
    expect(readStateWord('Running')).toBe('running');
    expect(readStateWord('rinse')).toBe('running');
    expect(readStateWord('End')).toBe('finished');
    expect(readStateWord('cycle complete')).toBe('finished');
    expect(readStateWord('off')).toBe('idle');
    expect(readStateWord('unavailable')).toBeNull();

    const c: CycleTiming = { ...cfg, mode: 'state' };
    const s = initialCycle();
    expect(observeStateWord(s, c, 'finished', T0)).toEqual([]); // nothing was seen running
    expect(observeStateWord(s, c, 'running', T0 + MIN).map((e) => e.type)).toEqual(['started']);
    expect(observeStateWord(s, c, 'unavailable', T0 + 2 * MIN)).toEqual([]);
    expect(shownState(s)).toBe('running');
    expect(observeStateWord(s, c, 'drying', T0 + 3 * MIN)).toEqual([]);
    expect(observeStateWord(s, c, 'finished', T0 + 50 * MIN).map((e) => e.type)).toEqual(['finished']);
    expect(observeStateWord(s, c, 'off', T0 + 55 * MIN)).toEqual([]);
    expect(shownState(s)).toBe('finished');
  });
});

/* ─────────────────────────── Pure: discovery & energy ───────────────────── */

describe('discovery', () => {
  it('keeps family things and leaves the clutter out', () => {
    expect(classify(state('light.kitchen', 'on'), null, true)).toEqual({ kind: 'light', included: true });
    // Plugs are found but left out: the freezer, the fish tank or a heater may be on one.
    expect(classify(state('switch.plug', 'on', { device_class: 'outlet' }), null, true)).toEqual({ kind: 'switch', included: false });
    expect(classify(state('switch.adguard', 'on'), null, false)).toEqual({ kind: 'switch', included: false });
    expect(classify(state('script.anything', 'off'), null, false)).toEqual({ kind: 'script', included: false });
    expect(classify(state('cover.blinds', 'open', { device_class: 'blind' }), null, true)).toBeNull();
    expect(classify(state('camera.drive', 'idle'), null, true)).toBeNull();
    expect(classify(state('automation.x', 'on'), null, true)).toBeNull();
    expect(classify(state('sensor.cpu', '60', { device_class: 'temperature' }), { entity_id: 'sensor.cpu', area_id: null, device_id: null, disabled_by: null, hidden_by: null, entity_category: 'diagnostic', name: null }, true)).toBeNull();
    expect(classify(state('light.x', 'on'), { entity_id: 'light.x', area_id: null, device_id: null, disabled_by: 'user', hidden_by: null, entity_category: null, name: null }, true)).toBeNull();
    // A temperature sensor with no room is found but not shown until someone includes it.
    expect(classify(state('sensor.t', '20', { device_class: 'temperature' }), null, false)).toEqual({ kind: 'temperature', included: false });
    expect(classify(state('lock.front', 'locked'), null, true)).toEqual({ kind: 'lock', included: true });
  });

  it('proposes the whole-house sensors, not the appliance plugs', () => {
    const things = [
      { id: 'a', kind: 'power' as const, name: 'Washing machine power' },
      { id: 'b', kind: 'power' as const, name: 'Smart meter electricity power' },
      { id: 'c', kind: 'power' as const, name: 'Solar power' },
      { id: 'd', kind: 'power' as const, name: 'Grid power' },
      { id: 'e', kind: 'power' as const, name: 'Home battery power' },
      { id: 'f', kind: 'energy' as const, name: 'Smart meter electricity today' },
      { id: 'g', kind: 'energy' as const, name: 'Solar energy today' },
      { id: 'h', kind: 'gas' as const, name: 'Smart meter gas today' },
      { id: 'i', kind: 'battery' as const, name: "Alex's phone battery" },
      { id: 'j', kind: 'battery' as const, name: 'Home battery level' },
      { id: 'k', kind: 'cost' as const, name: 'Smart meter electricity cost today' },
      { id: 'l', kind: 'battery' as const, name: 'Family car battery' },
    ];
    expect(proposeRoles(things)).toEqual({
      electricityPower: 'b',
      electricityToday: 'f',
      electricityCost: 'k',
      gasToday: 'h',
      gasCost: null,
      solarPower: 'c',
      solarToday: 'g',
      batteryLevel: 'j',
      batteryPower: 'e',
      gridPower: 'd',
    });
    expect(roleScore('batteryLevel', things[8])).toBe(0);
  });

  it('proposes appliances, preferring a sensor that says what the machine is doing', () => {
    const found = proposeAppliances([
      { id: 'p1', kind: 'power', name: 'Washing machine power' },
      { id: 'd1', kind: 'door', name: 'Washing machine door' },
      { id: 's1', kind: 'status', name: 'Dishwasher status' },
      { id: 'p2', kind: 'power', name: 'Dishwasher power' },
      { id: 'p3', kind: 'power', name: 'Tumble dryer power' },
    ]);
    expect(found.map((a) => [a.kind, a.mode, a.sensorId, a.doorId])).toEqual([
      ['dishwasher', 'state', 's1', null],
      ['dryer', 'power', 'p3', null],
      ['washer', 'power', 'p1', 'd1'],
    ]);
    expect(found[2].nudgeMinutes).toBe(30);
    expect(found[2].stopWatts).toBeLessThan(found[2].startWatts);
  });
});

describe('energy maths', () => {
  it('reads power, energy, gas and money in their own units', () => {
    expect(toWatts(state('s.a', '1.5', { unit_of_measurement: 'kW' }))).toBe(1500);
    expect(toWatts(state('s.a', '412', { unit_of_measurement: 'W' }))).toBe(412);
    expect(toWatts(state('s.a', 'unavailable'))).toBeNull();
    expect(toKwh(state('s.a', '2500', { unit_of_measurement: 'Wh' }))).toBe(2.5);
    expect(toKwh(state('s.a', '2', { unit_of_measurement: 'm³' }))).toBeCloseTo(2 * KWH_PER_M3_GAS, 6);
    expect(KWH_PER_M3_GAS).toBeGreaterThan(11);
    expect(KWH_PER_M3_GAS).toBeLessThan(11.5);
    expect(toPounds(state('s.a', '172', { unit_of_measurement: 'p' }))).toBe(1.72);
    expect(toPounds(state('s.a', '1.72', { unit_of_measurement: 'GBP' }))).toBe(1.72);
  });

  it("works out today's share of a meter that never resets", () => {
    const day = (d: string) => Date.parse(`${d}T00:00:00.000Z`);
    const at = (d: string, hhmm: string) => Date.parse(`${d}T${hhmm}:00.000Z`);
    // Homewick starts watching at 10:00: it can only count from then.
    let m = meterStep(null, 18000, '2026-12-07', at('2026-12-07', '10:00'), day('2026-12-07'));
    expect(meterToday(m)).toBe(0);
    expect(m.fromMidnight).toBe(false);
    m = meterStep(m, 18003.5, '2026-12-07', at('2026-12-07', '18:00'), day('2026-12-07'));
    expect(meterToday(m)).toBeCloseTo(3.5, 6);
    m = meterStep(m, 18005, '2026-12-07', at('2026-12-07', '23:50'), day('2026-12-07'));
    // Midnight passes while watching: today starts from yesterday's last reading.
    m = meterStep(m, 18005.2, '2026-12-08', at('2026-12-08', '00:05'), day('2026-12-08'));
    expect(m.fromMidnight).toBe(true);
    expect(meterToday(m)).toBeCloseTo(0.2, 6);
    // Homewick was off overnight: do not blame today for yesterday evening.
    const stale = meterStep(meterStep(null, 100, '2026-12-07', at('2026-12-07', '15:00'), day('2026-12-07')), 109, '2026-12-08', at('2026-12-08', '09:00'), day('2026-12-08'));
    expect(meterToday(stale)).toBe(0);
    expect(stale.fromMidnight).toBe(false);
    // The counter starts again from zero part-way through the day.
    let r = meterStep(null, 50, '2026-12-07', at('2026-12-07', '08:00'), day('2026-12-07'));
    r = meterStep(r, 52, '2026-12-07', at('2026-12-07', '09:00'), day('2026-12-07'));
    r = meterStep(r, 0.5, '2026-12-07', at('2026-12-07', '10:00'), day('2026-12-07'));
    expect(meterToday(r)).toBeCloseTo(2.5, 6);
  });

  it('describes power and solar flows in plain words', () => {
    expect(powerComparison(50)).toMatch(/ticking over/);
    expect(powerComparison(2600)).toBe('About the same as boiling a kettle.');
    expect(powerComparison(7400)).toBe('About the same as boiling 3 kettles at once.');
    expect(powerComparison(-200)).toBeNull();
    expect(solarSummary({ solar: 1850, grid: -538, battery: 900, house: 412 })).toBe('Running on sunshine: solar is covering the house, charging the battery and sending the spare to the grid.');
    expect(solarSummary({ solar: 600, grid: 900, battery: 0, house: 1500 })).toMatch(/covering about 40%/);
    expect(solarSummary({ solar: 0, grid: 10, battery: -800, house: 800 })).toBe('Running on the battery.');
    expect(solarSummary({ solar: 0, grid: 700, battery: 0, house: 700 })).toMatch(/running on the grid/);
  });
});

/* ─────────────────────────── The Home Assistant client ──────────────────── */

describe('Home Assistant client', () => {
  it('tidies addresses', () => {
    expect(normaliseHaUrl(' homeassistant.local:8123/ ')).toBe('http://homeassistant.local:8123');
    expect(normaliseHaUrl('ha.example.net', 'https')).toBe('https://ha.example.net');
    expect(normaliseHaUrl('http://ha.example.net', 'https')).toBe('http://ha.example.net');
    expect(normaliseHaUrl('https://ha.example.net/')).toBe('https://ha.example.net');
    // Only the origin is kept: Home Assistant's API is always at the root.
    expect(normaliseHaUrl('http://192.168.1.20:8123/lovelace')).toBe('http://192.168.1.20:8123');
    expect(normaliseHaUrl('https://ha.example.net:8443/some/path?x=1#frag')).toBe('https://ha.example.net:8443');
    expect(normaliseHaUrl('ftp://x')).toBeNull();
    expect(normaliseHaUrl('http://user:pw@host')).toBeNull();
    expect(normaliseHaUrl('')).toBeNull();
    expect(websocketUrl('https://ha.example.net')).toBe('wss://ha.example.net/api/websocket');
    expect(websocketUrl('http://h:8123')).toBe('ws://h:8123/api/websocket');
  });

  it('tests a connection: good, wrong token, not Home Assistant, nothing there', async () => {
    const ha = track({ ...(await startFakeHomeAssistant({ token: TOKEN })), close: async () => undefined });
    try {
      const good = await testHaConnection(ha.url, TOKEN);
      expect(good).toEqual({ ok: true, config: { locationName: 'Hazel Cottage', version: '2026.11.2', temperatureUnit: '°C' } });
      expect(await testHaConnection(ha.url, 'wrong')).toEqual({ ok: false, failure: 'bad_token' });
      const notHa = (async () => new Response('<html>router</html>', { status: 200 })) as unknown as typeof fetch;
      expect(await testHaConnection(ha.url, TOKEN, notHa)).toEqual({ ok: false, failure: 'not_home_assistant' });
    } finally {
      await ha.stop();
    }
    expect(await testHaConnection(ha.url, TOKEN, fetch, 500)).toEqual({ ok: false, failure: 'unreachable' });
  });

  it('loads states and rooms over the socket and hears changes at once', async () => {
    const ha = await startFakeHomeAssistant({ token: TOKEN });
    const changes: string[] = [];
    const client = new HaClient({ url: ha.url, token: TOKEN, onChange: (id, next) => changes.push(`${id}=${next?.state}`) });
    try {
      client.start();
      await waitFor(() => client.registriesLoaded, 'registries');
      expect(client.connected).toBe(true);
      expect(client.live).toBe(true);
      expect(client.states.get('light.kitchen_spotlights')?.state).toBe('on');
      expect(client.areas.map((a) => a.name)).toContain('Kitchen');
      // Area comes from the device when the entity has none of its own.
      expect(client.areaOf('light.kitchen_spotlights')).toBe('kitchen');
      expect(client.areaOf('scene.movie_night')).toBe('living_room');
      expect(client.areaOf('person.alex')).toBeNull();
      expect(client.config?.locationName).toBe('Hazel Cottage');
      changes.length = 0;
      ha.set('binary_sensor.front_door', 'on');
      await waitFor(() => changes.includes('binary_sensor.front_door=on'), 'the event');
      ha.remove('light.garden');
      await waitFor(() => changes.includes('light.garden=undefined'), 'the removal');
      expect(client.states.has('light.garden')).toBe(false);
      expect(client.polls).toBe(0);
    } finally {
      client.stop();
      await ha.stop();
    }
  });

  it('reconnects with backoff after the socket drops, and catches up on what it missed', async () => {
    const ha = await startFakeHomeAssistant({ token: TOKEN });
    const changes: string[] = [];
    const client = new HaClient({ url: ha.url, token: TOKEN, backoffMs: [60, 120], pollMs: 5_000, onChange: (id, next) => changes.push(`${id}=${next?.state}`) });
    try {
      client.start();
      await waitFor(() => client.live, 'first connection');
      expect(client.socketAttempts).toBe(1);
      ha.refuseSockets(true); // Home Assistant restarting: sockets cut and refused
      await waitFor(() => !client.live, 'the drop');
      ha.set('light.hallway', 'on');
      // The immediate REST catch-up sees it even though no socket is open.
      await waitFor(() => changes.includes('light.hallway=on'), 'catch-up over REST');
      expect(client.connected).toBe(true);
      await waitFor(() => client.socketAttempts >= 3, 'retries');
      ha.refuseSockets(false);
      await waitFor(() => client.live, 'the reconnect');
      ha.set('light.hallway', 'off');
      await waitFor(() => changes.includes('light.hallway=off'), 'events again');
    } finally {
      client.stop();
      await ha.stop();
    }
  });

  it('falls back to polling when the socket cannot be used at all', async () => {
    const ha = await startFakeHomeAssistant({ token: TOKEN });
    const changes: string[] = [];
    const client = new HaClient({ url: ha.url, token: TOKEN, socketFactory: null, pollMs: 60, onChange: (id, next, prev) => prev && changes.push(`${id}=${next?.state}`) });
    try {
      client.start();
      await waitFor(() => client.connected, 'first poll');
      expect(client.live).toBe(false);
      expect(client.socketAttempts).toBe(0);
      // Rooms still arrive, through the template endpoint.
      await waitFor(() => client.registriesLoaded, 'areas by template');
      expect(client.areaOf('light.kitchen_spotlights')).toBe('kitchen');
      ha.set('sensor.washing_machine_power', '480');
      await waitFor(() => changes.includes('sensor.washing_machine_power=480'), 'the polled change');
      // A service call is followed by a quick look rather than waiting for the next poll.
      await client.callService('light', 'turn_on', { entity_id: 'light.bathroom' });
      await waitFor(() => changes.includes('light.bathroom=on'), 'the quick look');
    } finally {
      client.stop();
      await ha.stop();
    }
  });

  it('stops when the token is refused (no hammering: the next try is twenty minutes away)', async () => {
    const ha = await startFakeHomeAssistant({ token: TOKEN });
    const client = new HaClient({ url: ha.url, token: 'not-the-token', backoffMs: [30], pollMs: 40 });
    try {
      client.start();
      await waitFor(() => client.linkState === 'bad_token', 'the refusal');
      const attempts = client.socketAttempts;
      const requests = ha.requests.length;
      await new Promise((r) => setTimeout(r, 250));
      expect(client.socketAttempts).toBe(attempts);
      expect(ha.requests.length).toBe(requests);
      expect(client.connected).toBe(false);
    } finally {
      client.stop();
      await ha.stop();
    }
  });

  it('never throws when Home Assistant is simply not there', async () => {
    const ha = await startFakeHomeAssistant({ token: TOKEN });
    const url = ha.url;
    await ha.stop();
    const client = new HaClient({ url, token: TOKEN, backoffMs: [40], pollMs: 60, requestTimeoutMs: 300 });
    try {
      client.start();
      await waitFor(() => client.linkState === 'unreachable', 'unreachable');
      await waitFor(() => client.socketAttempts >= 3, 'retries');
      expect(client.connected).toBe(false);
      await expect(client.callService('light', 'turn_on', { entity_id: 'light.x' })).rejects.toMatchObject({ kind: 'unreachable' });
    } finally {
      client.stop();
    }
  });
});

/* ─────────────────────────── Connecting & the token ─────────────────────── */

describe('the fake Home Assistant', () => {
  /** A raw connection that asks to upgrade. */
  function upgrade(port: number, path = '/api/websocket'): net.Socket {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    socket.on('error', () => undefined);
    return socket;
  }
  /** A masked text frame (mask of zeros) claiming `length` bytes. */
  const frame = (text: string, length = text.length) => {
    const head = Buffer.alloc(14);
    head[0] = 0x81;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(length), 2);
    return Buffer.concat([head, Buffer.from(text)]);
  };
  const closed = (socket: net.Socket) => new Promise<void>((resolve) => socket.once('close', () => resolve()));
  async function fake(opts: { signInMs?: number } = {}) {
    const ha = await startFakeHomeAssistant({ token: TOKEN, ...opts });
    track({ close: () => ha.stop() });
    return ha;
  }
  const answers = async (ha: { url: string }) => (await fetch(`${ha.url}/api/`, { headers: { authorization: `Bearer ${TOKEN}` } })).status;

  it('ignores a message that is not a command', async () => {
    const ha = await fake();
    const socket = upgrade(ha.port);
    let heard = '';
    socket.on('data', (c: Buffer) => (heard += c.toString('latin1')));
    await waitFor(() => heard.includes('auth_required'), 'the greeting');
    socket.write(frame('null'));
    socket.write(frame(JSON.stringify({ type: 'auth', access_token: TOKEN })));
    await waitFor(() => heard.includes('auth_ok'), 'signed in');
    socket.destroy();
  });

  it('drops a connection that sends far too much, or never signs in', async () => {
    const ha = await fake({ signInMs: 300 });
    const big = upgrade(ha.port);
    big.once('data', () => big.write(frame('x', 50_000_000)));
    const started = Date.now();
    await closed(big);
    expect(Date.now() - started).toBeLessThan(250);
    const quiet = upgrade(ha.port);
    quiet.resume();
    await closed(quiet);
    expect(await answers(ha)).toBe(200);
  });

  it('carries on when a refused upgrade is reset', async () => {
    const ha = await fake();
    for (let i = 0; i < 20; i++) {
      const socket = upgrade(ha.port, '/elsewhere');
      socket.once('connect', () => setImmediate(() => socket.resetAndDestroy()));
      await closed(socket);
    }
    expect(await answers(ha)).toBe(200);
  });

  it('keeps only the latest requests', async () => {
    const ha = await fake();
    for (let i = 0; i < RECORD_MAX + 20; i += 40) await Promise.all(Array.from({ length: 40 }, () => answers(ha)));
    expect(ha.requests).toHaveLength(RECORD_MAX);
  });
});

describe('connecting', () => {
  it('refuses a bad token or a dead address and saves nothing', async () => {
    const h = track(await house({ connect: false }));
    const bad = await h.t.api('PUT', '/api/smarthome/connection', { url: h.ha.url, token: 'nope' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('bad_token');
    expect(bad.body.message).toMatch(/did not accept that token/);
    const dead = await h.t.api('PUT', '/api/smarthome/connection', { url: 'http://127.0.0.1:9', token: TOKEN });
    expect(dead.status).toBe(502);
    const silly = await h.t.api('PUT', '/api/smarthome/connection', { url: 'not a url at all', token: TOKEN });
    expect(silly.status).toBe(400);
    const status = await h.t.api<SmartHomeStatus>('GET', '/api/smarthome/status');
    expect(status.body).toMatchObject({ configured: false, state: 'not_set_up', connected: false, address: null });
    expect(h.rt.client).toBeNull();
    // Testing does not save either.
    const test = await h.t.api('POST', '/api/smarthome/connection/test', { url: h.ha.url, token: TOKEN });
    expect(test.body).toMatchObject({ ok: true, houseName: 'Hazel Cottage', version: '2026.11.2' });
    expect(h.rt.configured()).toBe(false);
  });

  it('saves nothing for someone who stops being an admin while Home Assistant is answering', async () => {
    const h = track(await house({ connect: false }));
    const kim = await h.t.addMember({ name: 'Kim', role: 'admin' });
    let waited = false;
    h.rt.seams.fetchImpl = async (input, init) => {
      if (!waited) {
        waited = true;
        expect((await h.t.api('PATCH', `/api/members/${kim.member.id}`, { role: 'adult', parentPin: TEST_PIN })).status).toBe(200);
      }
      return fetch(input, init);
    };
    const res = await as(h.t, kim.cookie, 'PUT', '/api/smarthome/connection', { url: h.ha.url, token: TOKEN });
    expect(waited).toBe(true);
    expect(res.status).toBe(403);
    expect(h.rt.configured()).toBe(false);
    expect((await h.t.api<SmartHomeStatus>('GET', '/api/smarthome/status')).body.address).toBeNull();
  });

  it('only admins can connect, test, review or disconnect', async () => {
    const h = track(await house({ connect: false }));
    for (const cookie of [h.sam.cookie, h.maya.cookie, await displayCookie(h.t)]) {
      expect((await as(h.t, cookie, 'PUT', '/api/smarthome/connection', { url: h.ha.url, token: TOKEN })).status).toBe(403);
      expect((await as(h.t, cookie, 'POST', '/api/smarthome/connection/test', { url: h.ha.url, token: TOKEN })).status).toBe(403);
      expect((await as(h.t, cookie, 'DELETE', '/api/smarthome/connection')).status).toBe(403);
      expect((await as(h.t, cookie, 'GET', '/api/smarthome/setup')).status).toBe(403);
      expect((await as(h.t, cookie, 'POST', '/api/smarthome/setup/done')).status).toBe(403);
      expect((await as(h.t, cookie, 'PUT', '/api/smarthome/setup/permissions', { children: 'lights_heating', display: 'lights_scenes' })).status).toBe(403);
    }
    expect(h.ha.requests).toEqual([]);
  });

  it('connects, proposes a tidy set-up, and shows nothing until an admin has reviewed it', async () => {
    const h = track(await house({ done: false, people: false }));
    const status = (await h.t.api<SmartHomeStatus>('GET', '/api/smarthome/status')).body;
    expect(status).toMatchObject({ configured: true, state: 'connected', connected: true, live: true, houseName: 'Hazel Cottage', address: h.ha.url, setupDone: false });

    const setup = await h.setup();
    expect(setup.rooms.map((r) => r.name)).toEqual(['Living room', 'Kitchen', 'Hallway', 'Main bedroom', "Maya's bedroom", 'Bathroom', 'Utility room', 'Garage', 'Garden']);
    expect(setup.rooms.find((r) => r.name === 'Kitchen')?.icon).toBe('🍳');
    const things = [...setup.rooms.flatMap((r) => r.things), ...setup.unassigned];
    const byName = new Map(things.map((x) => [x.name, x] as [string, SmartSetupThing]));
    // Included by default: lights, heating, light-only scenes, room sensors, doors and windows.
    for (const name of ['Kitchen spotlights', 'Living room', 'Hot water', 'Movie night', 'Living room temperature', 'Front door', 'Kitchen window', 'Front door lock', 'House alarm']) {
      expect(byName.get(name)?.included, name).toBe(true);
    }
    // Found but left out until someone opts in.
    // Plugs, routines and a scene that also unlocks the door are among them.
    for (const name of ['TV plug', 'Coffee machine', 'AdGuard protection', 'Goodnight routine', 'Water the garden', 'Washing machine door', 'Leaving home']) expect(byName.get(name)?.included, name).toBe(false);
    expect(byName.get('Leaving home')).toMatchObject({ grownUpsOnly: true, caution: 'This scene also changes: Front door lock, House alarm and Garage door.' });
    expect(byName.get('Movie night')).toMatchObject({ grownUpsOnly: false, caution: null });
    expect(byName.get('TV plug')).toMatchObject({ grownUpsOnly: true, lamp: false });
    expect(byName.get('Goodnight routine')).toMatchObject({ grownUpsOnly: true });
    // Never offered at all: settings, diagnostics, blinds, cameras, disabled things, automations.
    for (const name of ['Washing machine child lock', 'Router CPU temperature', 'Hallway motion battery', 'Living room blinds', 'Driveway camera', 'Old shed light', 'Porch light at dusk', 'Hallway motion', 'Sun']) {
      expect(byName.has(name), name).toBe(false);
    }
    expect(byName.get('Kitchen window')?.reading).toBe('Open');
    expect(byName.get('Living room')?.reading).toBe('19.4° now, set to 20°');

    const pick = (role: keyof SmartHomeSetup['energy']['roles']) => setup.energyCandidates[role].find((c) => c.id === setup.energy.roles[role])?.name ?? null;
    expect(pick('electricityPower')).toBe('Smart meter electricity power');
    expect(pick('electricityToday')).toBe('Smart meter electricity today');
    expect(pick('electricityCost')).toBe('Smart meter electricity cost today');
    expect(pick('gasToday')).toBe('Smart meter gas today');
    expect(pick('solarPower')).toBe('Solar power');
    expect(pick('batteryLevel')).toBe('Home battery level');
    expect(pick('gridPower')).toBe('Grid power');
    expect(setup.energy.counting.electricityToday).toBe('daily');

    expect(setup.appliances.map((a) => [a.name, a.mode])).toEqual([
      ['Dishwasher', 'state'],
      ['Tumble dryer', 'power'],
      ['Washing machine', 'power'],
    ]);
    // People are never matched to the family by name, even when the names are the same: an admin chooses.
    expect(setup.people.map((p) => [p.name, p.memberId, p.home, p.shared])).toEqual([
      ['Alex', null, null, false],
      ['Maya', null, null, false],
      ['Sam', null, null, false],
    ]);
    expect(setup.permissions).toEqual({ children: 'lights', display: 'view' });

    // Until "done": the dashboard is empty for everyone and nothing can be controlled.
    for (const cookie of [h.t.cookie, h.sam.cookie, h.maya.cookie]) {
      const view = await h.view(cookie);
      expect(view.lights).toEqual([]);
      expect(view.rooms).toEqual([]);
      expect(view.presence).toEqual([]);
      expect(view.energy).toBeNull();
      expect(view.can).toMatchObject({ lights: false, heating: false, scenes: false });
    }
    const kitchen = await h.id('Kitchen spotlights');
    expect((await h.t.api('POST', `/api/smarthome/lights/${kitchen}`, { on: false })).status).toBe(409);
    expect(h.ha.calls).toEqual([]);

    await h.t.api('POST', '/api/smarthome/setup/done');
    expect((await h.view(h.maya.cookie)).lights.length).toBeGreaterThan(5);
  });

  it('never sends the token (or a Home Assistant identifier) to any browser', async () => {
    const h = track(await house());
    const display = await displayCookie(h.t);
    const bodies: string[] = [];
    const routes = ['/api/smarthome', '/api/smarthome/status', '/api/smarthome/summary', '/api/smarthome/setup', '/api/settings', '/api/auth/status'];
    for (const cookie of [h.t.cookie, h.sam.cookie, h.maya.cookie, display]) {
      for (const url of routes) bodies.push((await as(h.t, cookie, 'GET', url)).raw);
    }
    bodies.push((await h.t.api('PUT', '/api/smarthome/connection', { url: h.ha.url, token: TOKEN })).body && JSON.stringify((await h.t.api('GET', '/api/smarthome/status')).body));
    bodies.push(JSON.stringify((await h.t.api('POST', '/api/smarthome/connection/test', { url: h.ha.url })).body));
    bodies.push(JSON.stringify((await h.t.api('PATCH', '/api/settings', { searchRadiusKm: 30 })).body));
    bodies.push(JSON.stringify((await h.t.api('POST', '/api/smarthome/setup/rescan')).body));
    bodies.push(JSON.stringify((await h.t.api('POST', '/api/smarthome/lights/nope', { on: true })).body));
    for (const body of bodies) {
      expect(body).not.toContain(TOKEN);
      expect(body).not.toContain('super-secret');
    }
    // Nothing from this module names a Home Assistant entity, even to admins.
    for (const url of routes.slice(0, 4)) expect((await as(h.t, h.t.cookie, 'GET', url)).raw).not.toMatch(ENTITY_ID);
    // The household settings never hold it (they are returned in full to admins).
    expect(h.t.app.settings.get().integrations.homeAssistantToken).toBe('');
    // Nor the address: it is kept with the token, and the settings' field is never used to connect.
    expect(h.t.app.settings.get().integrations.homeAssistantUrl).toBe('');
    expect(h.rt.store.address()).toBe(h.ha.url);
    // And only the right token ever went to Home Assistant, only in the Authorization header.
    expect(h.ha.requests.every((r) => !r.includes(TOKEN))).toBe(true);
  });

  it('moves a token found in the household settings into its own store', async () => {
    const h = track(await house({ connect: false }));
    h.t.app.settings.patch({ integrations: { homeAssistantUrl: h.ha.url, homeAssistantToken: TOKEN } });
    await h.rt.tick();
    expect(h.t.app.settings.get().integrations.homeAssistantToken).toBe('');
    await waitFor(() => Boolean(h.rt.client?.connected), 'connection from adopted token');
    expect(JSON.stringify((await h.t.api('GET', '/api/settings')).body)).not.toContain(TOKEN);
  });

  it('reuses the saved token only for the same address', async () => {
    const h = track(await house());
    expect((await h.t.api('PUT', '/api/smarthome/connection', { url: h.ha.url })).status).toBe(200);
    const elsewhere = await h.t.api('PUT', '/api/smarthome/connection', { url: 'http://127.0.0.1:1' });
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.body.message).toMatch(/token/);
  });

  it('disconnect forgets the token and stops talking to Home Assistant, keeping the set-up', async () => {
    const h = track(await house());
    expect((await h.t.api('DELETE', '/api/smarthome/connection')).status).toBe(200);
    expect(h.rt.client).toBeNull();
    expect(h.rt.store.token()).toBe('');
    const before = h.ha.requests.length;
    const view = await h.view();
    expect(view.status).toMatchObject({ configured: false, state: 'not_set_up', connected: false });
    // The address is kept for the admin so reconnecting only needs a new token.
    expect(view.status.address).toBe(h.ha.url);
    expect((await h.view(h.sam.cookie)).status.address).toBeNull();
    expect(view.lights).toEqual([]);
    expect(h.t.app.services.smarthome?.connected()).toBe(false);
    expect(h.t.app.services.smarthome?.state('sensor.family_car_battery')).toBeNull();
    await new Promise((r) => setTimeout(r, 200));
    expect(h.ha.requests.length).toBe(before);
    // Reconnecting brings the reviewed set-up straight back.
    await h.t.api('PUT', '/api/smarthome/connection', { url: h.ha.url, token: TOKEN });
    expect((await h.view(h.maya.cookie)).lights.length).toBeGreaterThan(5);
    // "Forget everything" wipes it.
    await h.t.api('DELETE', '/api/smarthome/connection?forget=1', { parentPin: TEST_PIN });
    expect((await h.setup()).rooms).toEqual([]);
    expect(h.t.app.settings.get().integrations.homeAssistantUrl).toBe('');
  });

  it('keeps answering calmly when Home Assistant goes away, and recovers', async () => {
    const h = track(await house());
    h.ha.setDown(true);
    h.ha.refuseSockets(true);
    await waitFor(() => h.rt.client?.linkState === 'unreachable', 'unreachable');
    const view = await h.view();
    expect(view.status).toMatchObject({ configured: true, state: 'unreachable', connected: false });
    expect(view.status.problem).toMatch(/not answering/);
    expect((await h.t.api('GET', '/api/smarthome/summary')).status).toBe(200);
    const light = await h.id('Kitchen spotlights');
    const res = await h.t.api('POST', `/api/smarthome/lights/${light}`, { on: false });
    expect(res.status).toBe(503);
    expect(res.body.message).toMatch(/not answering/);
    await h.rt.tick(); // the periodic job must not throw either
    expect(h.t.app.services.smarthome?.connected()).toBe(false);
    h.ha.setDown(false);
    h.ha.refuseSockets(false);
    await waitFor(() => Boolean(h.rt.client?.live), 'recovery');
    expect((await h.t.api('POST', `/api/smarthome/lights/${light}`, { on: false })).status).toBe(200);
  });

  it('lets go of Home Assistant while the household has the area switched off', async () => {
    const h = track(await house());
    expect(h.t.app.services.smarthome?.connected()).toBe(true);
    h.t.app.settings.patch({ disabledModules: ['smarthome'] } as never);
    // Other modules are told "nothing" straight away…
    expect(h.t.app.services.smarthome?.connected()).toBe(false);
    expect(h.t.app.services.smarthome?.state('sensor.family_car_battery')).toBeNull();
    expect((await h.t.api('GET', '/api/smarthome')).status).toBe(404);
    // …and the connection is dropped on the next tick.
    await h.rt.tick();
    expect(h.rt.client).toBeNull();
    await waitFor(() => h.ha.socketCount() === 0, 'socket closed');
    h.t.app.settings.patch({ disabledModules: [] } as never);
    await h.rt.tick();
    await waitFor(() => Boolean(h.rt.client?.connected), 'reconnect');
    expect(h.t.app.services.smarthome?.connected()).toBe(true);
  });
});

/* ─────────────────────────── The allow-list ─────────────────────────────── */

describe('allow-list', () => {
  it('controls an included light and refuses everything else, without ever calling Home Assistant', async () => {
    const h = track(await house());
    const kitchen = await h.id('Kitchen spotlights');
    const ok = await h.t.api('POST', `/api/smarthome/lights/${kitchen}`, { on: false });
    expect(ok.body).toEqual({ ok: true, changed: 1, confirmed: true, outcome: 'confirmed', commandId: null });
    expect(h.ha.calls).toEqual([{ domain: 'light', service: 'turn_off', data: { entity_id: 'light.kitchen_spotlights' } }]);
    await h.settled('light.kitchen_spotlights', 'off');
    expect((await h.view()).lights.find((l) => l.id === kitchen)?.on).toBe(false);
    h.ha.calls.length = 0;

    // A switch nobody included.
    const adguard = await h.id('AdGuard protection');
    expect((await h.t.api('POST', `/api/smarthome/lights/${adguard}`, { on: false })).status).toBe(404);
    // A lock, a door sensor, an alarm, a power sensor, a person: wrong kind for every control route.
    const lock = await h.id('Front door lock');
    const alarm = await h.id('House alarm');
    const door = await h.id('Front door');
    const meter = await h.id('Smart meter electricity power');
    const person = await h.id('Alex');
    for (const id of [lock, alarm, door, meter, person, 'does-not-exist', 'light.kitchen_spotlights', 'lock.front_door']) {
      for (const [url, body] of [
        [`/api/smarthome/lights/${id}`, { on: true }],
        [`/api/smarthome/scenes/${id}/activate`, {}],
        [`/api/smarthome/heating/${id}`, { on: true }],
        [`/api/smarthome/hot-water/${id}`, { on: true }],
      ] as const) {
        expect((await h.t.api('POST', url, body)).status, `${url}`).toBe(404);
      }
    }
    // A light is not a heating zone, and a heating zone is not a light.
    const zone = await h.id('Living room');
    expect((await h.t.api('POST', `/api/smarthome/heating/${kitchen}`, { on: true })).status).toBe(404);
    expect((await h.t.api('POST', `/api/smarthome/lights/${zone}`, { on: true })).status).toBe(404);
    // There is no general way in.
    for (const url of ['/api/smarthome/services/lock/unlock', '/api/smarthome/call', '/api/smarthome/locks/x', '/api/smarthome/states/lock.front_door', '/api/smarthome/covers/x']) {
      expect((await h.t.api('POST', url, { entity_id: 'lock.front_door' })).status).toBe(404);
      expect((await h.t.api('GET', url)).status).toBe(404);
    }
    expect(h.ha.calls).toEqual([]);
  });

  it('stops controlling a thing the moment it is left out, or its room is hidden', async () => {
    const h = track(await house());
    const lamp = await h.id('Reading lamp');
    expect((await h.t.api('POST', `/api/smarthome/lights/${lamp}`, { on: true })).status).toBe(200);
    await h.t.api('PATCH', `/api/smarthome/things/${lamp}`, { included: false });
    expect((await h.t.api('POST', `/api/smarthome/lights/${lamp}`, { on: false })).status).toBe(404);
    expect((await h.view()).lights.some((l) => l.id === lamp)).toBe(false);

    const setup = await h.setup();
    const garden = setup.rooms.find((r) => r.name === 'Garden')!;
    const gardenLights = garden.things.find((x) => x.name === 'Garden lights')!.id;
    await h.t.api('PATCH', `/api/smarthome/rooms/${garden.id}`, { hidden: true });
    expect((await h.t.api('POST', `/api/smarthome/lights/${gardenLights}`, { on: true })).status).toBe(404);
    const view = await h.view();
    expect(view.rooms.some((r) => r.name === 'Garden')).toBe(false);
    expect(view.lights.some((l) => l.id === gardenLights)).toBe(false);
    expect(h.ha.calls.filter((c) => c.data.entity_id === 'light.garden')).toEqual([]);
  });

  it('adds things that appear later, but leaves them out until an admin includes them', async () => {
    const h = track(await house());
    h.ha.set('light.new_porch', 'on', { friendly_name: 'Porch light', supported_color_modes: ['onoff'] });
    await h.settled('light.new_porch', 'on');
    expect((await h.t.api('POST', '/api/smarthome/setup/rescan')).body).toEqual({ added: 1 });
    const porch = await h.id('Porch light');
    expect((await h.view()).lights.some((l) => l.id === porch)).toBe(false);
    expect((await h.t.api('POST', `/api/smarthome/lights/${porch}`, { on: false })).status).toBe(404);
    await h.t.api('POST', '/api/smarthome/things/include', { ids: [porch], included: true });
    expect((await h.t.api('POST', `/api/smarthome/lights/${porch}`, { on: false })).status).toBe(200);
  });

  it('keeps the family’s names and choices through a re-scan', async () => {
    const h = track(await house());
    const lamp = await h.id('Reading lamp');
    await h.t.api('PATCH', `/api/smarthome/things/${lamp}`, { name: 'Dad’s lamp', icon: '🛋️' });
    await h.t.api('PATCH', `/api/smarthome/things/${await h.id('Garden lights')}`, { included: false });
    h.ha.set('light.reading_lamp', 'on', { friendly_name: 'Reading lamp (old name changed)' });
    await h.settled('light.reading_lamp', 'on');
    await h.t.api('POST', '/api/smarthome/setup/rescan');
    const things = (await h.setup()).rooms.flatMap((r) => r.things);
    expect(things.find((x) => x.id === lamp)).toMatchObject({ name: 'Dad’s lamp', originalName: 'Reading lamp (old name changed)', icon: '🛋️', included: true });
    expect(things.find((x) => x.name === 'Garden lights')?.included).toBe(false);
  });

  it('gives other server modules sensor readings only — never people, controls, or a hidden room', async () => {
    const h = track(await house());
    const svc = h.t.app.services.smarthome!;
    expect(svc.connected()).toBe(true);
    expect(svc.state('sensor.family_car_battery')).toMatchObject({ state: '72', attributes: { unit_of_measurement: '%' } });
    expect(svc.state('binary_sensor.front_door')).toMatchObject({ state: 'off' });
    expect(svc.state('sensor.no_such_thing')).toBeNull();
    // Whereabouts and things that can be operated are never handed out, whatever id is typed.
    for (const id of ['person.alex', 'device_tracker.alex_phone', 'lock.front_door', 'alarm_control_panel.house_alarm', 'light.kitchen_spotlights', 'switch.tv_plug', 'climate.living_room', 'camera.driveway', 'zone.home', 'nonsense']) {
      expect(svc.state(id), id).toBeNull();
    }
    // A room the admin hid: neither what Homewick found there, nor anything else Home Assistant puts there.
    const garden = (await h.setup()).rooms.find((r) => r.name === 'Garden')!;
    expect(svc.state('sensor.garden_temperature')).not.toBeNull();
    await h.t.api('PATCH', `/api/smarthome/rooms/${garden.id}`, { hidden: true });
    expect(svc.state('sensor.garden_temperature')).toBeNull();
    const kitchen = (await h.setup()).rooms.find((r) => r.name === 'Kitchen')!;
    await h.t.api('PATCH', `/api/smarthome/rooms/${kitchen.id}`, { hidden: true });
    expect(svc.state('sensor.kitchen_temperature')).toBeNull();
    expect(svc.state('binary_sensor.back_door')).toBeNull();
    expect(svc.state('sensor.family_car_battery')).not.toBeNull();
  });
});

/* ─────────────────────────── Validation ─────────────────────────────────── */

describe('validating every value', () => {
  it('lights: brightness, colour temperature and unknown fields', async () => {
    const h = track(await house());
    const ceiling = await h.id('Living room ceiling'); // dimmable, 2200–6500 K
    const cabinet = await h.id('Under-cabinet lights'); // on/off only
    const plug = await h.id('TV plug');
    await h.t.api('PATCH', `/api/smarthome/things/${plug}`, { included: true });
    const bad: [string, unknown][] = [
      [ceiling, {}],
      [ceiling, { brightness: 0 }],
      [ceiling, { brightness: 101 }],
      [ceiling, { brightness: 50.5 }],
      [ceiling, { brightness: '50' }],
      [ceiling, { on: 'yes' }],
      [ceiling, { on: false, brightness: 40 }],
      [ceiling, { colourTemp: 1999 }],
      [ceiling, { colourTemp: 7000 }],
      [ceiling, { on: true, entity_id: 'lock.front_door' }],
      [ceiling, { on: true, service: 'unlock' }],
      [ceiling, { rgb_color: [255, 0, 0] }],
      [cabinet, { brightness: 50 }],
      [cabinet, { colourTemp: 3000 }],
      [plug, { brightness: 50 }],
    ];
    for (const [id, body] of bad) expect((await h.t.api('POST', `/api/smarthome/lights/${id}`, body)).status, JSON.stringify(body)).toBe(400);
    expect(h.ha.calls).toEqual([]);

    await h.t.api('POST', `/api/smarthome/lights/${ceiling}`, { brightness: 35, colourTemp: 3000.4 });
    await h.t.api('POST', `/api/smarthome/lights/${plug}`, { on: false });
    expect(h.ha.calls).toEqual([
      { domain: 'light', service: 'turn_on', data: { entity_id: 'light.living_room_ceiling', brightness_pct: 35, color_temp_kelvin: 3000 } },
      { domain: 'switch', service: 'turn_off', data: { entity_id: 'switch.tv_plug' } },
    ]);
    await h.settled('switch.tv_plug', 'off');
    const light = (await h.view()).lights.find((l) => l.id === ceiling)!;
    expect(light).toMatchObject({ on: true, dimmable: true, brightness: 35, colourTemp: { kelvin: 3000, min: 2200, max: 6500 } });
  });

  it('heating: target within the device’s limits, rounded to half degrees; only modes it has', async () => {
    const h = track(await house());
    const living = await h.id('Living room'); // 5–30, off/heat/auto, boost
    const bedroom = await h.id('Main bedroom'); // no presets
    const bad: [string, unknown][] = [
      [living, {}],
      [living, { target: 4.5 }],
      [living, { target: 30.5 }],
      [living, { target: '21' }],
      [living, { target: null }],
      [living, { mode: 'cool' }],
      [living, { on: true, mode: 'heat' }],
      [living, { target: 21, hvac_mode: 'cool' }],
      [bedroom, { boost: true }],
    ];
    for (const [id, body] of bad) expect((await h.t.api('POST', `/api/smarthome/heating/${id}`, body)).status, JSON.stringify(body)).toBe(400);
    expect(h.ha.calls).toEqual([]);

    await h.t.api('POST', `/api/smarthome/heating/${living}`, { target: 21.3 });
    await h.t.api('POST', `/api/smarthome/heating/${living}`, { target: 21.26 });
    await h.t.api('POST', `/api/smarthome/heating/${bedroom}`, { on: false });
    await h.t.api('POST', `/api/smarthome/heating/${bedroom}`, { mode: 'heat', target: 19 });
    expect(h.ha.calls).toEqual([
      { domain: 'climate', service: 'set_temperature', data: { entity_id: 'climate.living_room', temperature: 21.5 } },
      { domain: 'climate', service: 'set_temperature', data: { entity_id: 'climate.living_room', temperature: 21.5 } },
      { domain: 'climate', service: 'set_hvac_mode', data: { entity_id: 'climate.main_bedroom', hvac_mode: 'off' } },
      { domain: 'climate', service: 'set_hvac_mode', data: { entity_id: 'climate.main_bedroom', hvac_mode: 'heat' } },
      { domain: 'climate', service: 'set_temperature', data: { entity_id: 'climate.main_bedroom', temperature: 19 } },
    ]);
    await waitFor(() => h.rt.client?.states.get('climate.main_bedroom')?.attributes.temperature === 19, 'target');
    const zone = (await h.view()).heating.find((z) => z.id === bedroom)!;
    expect(zone).toMatchObject({ on: true, mode: 'heat', target: 19, min: 5, max: 30, step: 0.5, unit: '°C', boost: { available: false, active: false } });
  });

  it('boost lasts an hour and then goes back to how it was', async () => {
    const h = track(await house());
    const living = await h.id('Living room');
    const start = Date.parse('2026-12-07T17:00:00.000Z');
    h.rt.now = () => new Date(start);
    expect((await h.t.api('POST', `/api/smarthome/heating/${living}`, { boost: true })).status).toBe(200);
    await waitFor(() => h.rt.client?.states.get('climate.living_room')?.attributes.preset_mode === 'boost', 'boost');
    expect((await h.view()).heating.find((z) => z.id === living)?.boost).toEqual({ available: true, active: true, until: '2026-12-07T18:00:00.000Z' });
    h.rt.now = () => new Date(start + 59 * 60_000);
    await h.rt.tick();
    expect(h.ha.get('climate.living_room')?.attributes.preset_mode).toBe('boost');
    h.rt.now = () => new Date(start + 61 * 60_000);
    await h.rt.tick();
    expect(h.ha.get('climate.living_room')?.attributes.preset_mode).toBe('none');
    expect(h.ha.calls.map((c) => c.data.preset_mode)).toEqual(['boost', 'none']);
    // Stopping early works too.
    await h.t.api('POST', `/api/smarthome/heating/${living}`, { boost: true });
    await waitFor(() => h.rt.client?.states.get('climate.living_room')?.attributes.preset_mode === 'boost', 'boost again');
    await h.t.api('POST', `/api/smarthome/heating/${living}`, { boost: false });
    expect(h.ha.get('climate.living_room')?.attributes.preset_mode).toBe('none');
  });

  it('hot water and scenes', async () => {
    const h = track(await house());
    const water = await h.id('Hot water');
    expect((await h.t.api('POST', `/api/smarthome/hot-water/${water}`, {})).status).toBe(400);
    expect((await h.t.api('POST', `/api/smarthome/hot-water/${water}`, { on: false, temperature: 90 })).status).toBe(400);
    expect((await h.t.api('POST', `/api/smarthome/hot-water/${water}`, { on: false })).status).toBe(200);
    const movie = await h.id('Movie night');
    expect((await h.t.api('POST', `/api/smarthome/scenes/${movie}/activate`, { transition: 5 })).status).toBe(400);
    expect((await h.t.api('POST', `/api/smarthome/scenes/${movie}/activate`)).status).toBe(200);
    expect(h.ha.calls).toEqual([
      { domain: 'water_heater', service: 'turn_off', data: { entity_id: 'water_heater.hot_water' } },
      { domain: 'scene', service: 'turn_on', data: { entity_id: 'scene.movie_night' } },
    ]);
  });

  it('"all off" turns off lights that are on — never plugs — for a room or the whole house', async () => {
    const h = track(await house());
    const setup = await h.setup();
    const living = setup.rooms.find((r) => r.name === 'Living room')!.id;
    const room = await h.t.api('POST', '/api/smarthome/lights/all-off', { roomId: living });
    expect(room.body).toEqual({ ok: true, changed: 1, confirmed: true, outcome: 'confirmed', commandId: null });
    expect(h.ha.calls).toEqual([{ domain: 'light', service: 'turn_off', data: { entity_id: 'light.living_room_ceiling' } }]);
    await h.settled('light.living_room_ceiling', 'off');
    h.ha.calls.length = 0;
    const all = await h.t.api('POST', '/api/smarthome/lights/all-off', {});
    expect(all.body).toEqual({ ok: true, changed: 2, confirmed: true, outcome: 'confirmed', commandId: null });
    expect(h.ha.calls).toEqual([{ domain: 'light', service: 'turn_off', data: { entity_id: ['light.kitchen_spotlights', 'light.mayas_bedroom'] } }]);
    expect(h.ha.get('switch.tv_plug')?.state).toBe('on');
    await h.settled('light.mayas_bedroom', 'off');
    h.ha.calls.length = 0;
    expect((await h.t.api('POST', '/api/smarthome/lights/all-off', {})).body).toEqual({ ok: true, changed: 0, confirmed: true, outcome: 'confirmed', commandId: null });
    expect(h.ha.calls).toEqual([]);
    expect((await h.t.api('POST', '/api/smarthome/lights/all-off', { roomId: 'nope' })).status).toBe(404);
    expect((await h.t.api('POST', '/api/smarthome/lights/all-off', { everything: true })).status).toBe(400);
  });
});

/* ─────────────────────────── Who may control what ───────────────────────── */

describe('permissions', () => {
  /** Include a plain plug, a plug with a lamp on it, a scene that unlocks the front door, and a routine. */
  async function prepare(h: House) {
    for (const name of ['TV plug', 'Coffee machine', 'Leaving home', 'Goodnight routine']) await h.t.api('PATCH', `/api/smarthome/things/${await h.id(name)}`, { included: true });
    await h.t.api('PATCH', `/api/smarthome/things/${await h.id('Coffee machine')}`, { lamp: true, name: 'Lamp by the sofa' });
  }
  async function matrix(h: House, cookie: string) {
    const light = await h.id('Hallway light');
    const lamp = await h.id('Lamp by the sofa');
    const plug = await h.id('TV plug');
    const zone = await h.id('Living room');
    const water = await h.id('Hot water');
    const scene = await h.id('Movie night');
    const bigScene = await h.id('Leaving home');
    const script = await h.id('Goodnight routine');
    const code = async (url: string, body: unknown) => (await as(h.t, cookie, 'POST', url, body)).status;
    return {
      light: await code(`/api/smarthome/lights/${light}`, { on: true }),
      lamp: await code(`/api/smarthome/lights/${lamp}`, { on: true }),
      plug: await code(`/api/smarthome/lights/${plug}`, { on: true }),
      allOff: await code('/api/smarthome/lights/all-off', {}),
      scene: await code(`/api/smarthome/scenes/${scene}/activate`, {}),
      bigScene: await code(`/api/smarthome/scenes/${bigScene}/activate`, {}),
      script: await code(`/api/smarthome/scenes/${script}/activate`, {}),
      heating: await code(`/api/smarthome/heating/${zone}`, { target: 20.5 }),
      water: await code(`/api/smarthome/hot-water/${water}`, { on: true }),
    };
  }
  const perms = (h: House, children: string, display: string) => h.t.api('PUT', '/api/smarthome/setup/permissions', { children, display });
  /** What a child or a display with the "lights" permission gets: lights and lamps, light-only scenes. Plugs, the big scene and routines do not exist for them. */
  const LIGHTS_GROUP = { light: 200, lamp: 200, plug: 404, allOff: 200, scene: 200, bigScene: 404, script: 404 };
  const NOTHING = { light: 403, lamp: 403, plug: 403, allOff: 403, scene: 403, bigScene: 403, script: 403, heating: 403, water: 403 };

  it('adults can control everything included; routines, plugs and bigger scenes only once opted in', async () => {
    const h = track(await house());
    for (const name of ['TV plug', 'Leaving home', 'Goodnight routine']) {
      expect((await as(h.t, h.sam.cookie, 'POST', `/api/smarthome/${name === 'TV plug' ? 'lights' : 'scenes'}/${await h.id(name)}${name === 'TV plug' ? '' : '/activate'}`, name === 'TV plug' ? { on: true } : {})).status, name).toBe(404);
    }
    await prepare(h);
    expect(await matrix(h, h.sam.cookie)).toEqual({ light: 200, lamp: 200, plug: 200, allOff: 200, scene: 200, bigScene: 200, script: 200, heating: 200, water: 200 });
    expect(h.ha.calls.find((c) => c.domain === 'script')).toEqual({ domain: 'script', service: 'turn_on', data: { entity_id: 'script.goodnight_routine' } });
    expect(h.ha.calls.filter((c) => c.domain === 'scene').map((c) => c.data.entity_id)).toEqual(['scene.movie_night', 'scene.leaving_home']);
    const view = await h.view(h.sam.cookie);
    expect(view.can).toEqual({ lights: true, scenes: true, heating: true, plugs: true, scripts: true, setup: false });
    expect(view.scenes.map((s) => [s.name, s.kind, s.grownUpsOnly])).toEqual(
      expect.arrayContaining([
        ['Movie night', 'scene', false],
        ['Leaving home', 'scene', true],
        ['Goodnight routine', 'script', true],
      ]),
    );
    expect(view.lights.find((l) => l.name === 'TV plug')?.kind).toBe('switch');
    expect(view.lights.find((l) => l.name === 'Lamp by the sofa')?.kind).toBe('light');
  });

  it('changes only the permission that is sent, so an older copy of the other never comes back', async () => {
    const h = track(await house());
    for (const route of ['/api/smarthome/setup/permissions', '/api/smarthome/access/permissions']) {
      await h.t.api('PUT', route, { children: 'lights', display: 'view' });
      expect((await h.t.api('PUT', route, { children: 'none' })).body).toEqual({ children: 'none', display: 'view' });
      expect((await h.t.api('PUT', route, { display: 'lights_scenes' })).body).toEqual({ children: 'none', display: 'lights_scenes' });
    }
  });

  it('children: lights by default; nothing, or lights and heating, when the admin says so; never plugs, routines or bigger scenes', async () => {
    const h = track(await house());
    await prepare(h);
    // Nothing until a grown-up has chosen what this child may use.
    h.ha.calls.length = 0;
    expect(await matrix(h, h.maya.cookie)).toEqual({ ...LIGHTS_GROUP, light: 404, lamp: 404, scene: 404, heating: 403, water: 403 });
    expect(h.ha.calls).toEqual([]);
    expect((await h.view(h.maya.cookie)).can).toEqual({ lights: false, scenes: false, heating: false, plugs: false, scripts: false, setup: false });
    await allowChild(h, h.maya.id, MAYA_THINGS);
    h.ha.calls.length = 0;
    expect(await matrix(h, h.maya.cookie)).toEqual({ ...LIGHTS_GROUP, heating: 403, water: 403 });
    // The lamp on a plug was switched; the plain plug and the scene that unlocks the door were never touched.
    expect(h.ha.calls.some((c) => c.data.entity_id === 'switch.coffee_machine')).toBe(true);
    expect(h.ha.calls.some((c) => JSON.stringify(c.data).includes('tv_plug') || JSON.stringify(c.data).includes('leaving_home') || c.domain === 'script')).toBe(false);
    const view = await h.view(h.maya.cookie);
    expect(view.can).toEqual({ lights: true, scenes: true, heating: false, plugs: false, scripts: false, setup: false });
    expect(view.scenes.map((s) => s.name).sort()).toEqual(['All cosy', 'Good morning', 'Movie night']);
    expect(view.lights.some((l) => l.kind === 'switch')).toBe(false);
    expect(view.lights.some((l) => l.name === 'Lamp by the sofa')).toBe(true);

    await perms(h, 'none', 'view');
    h.ha.calls.length = 0;
    expect(await matrix(h, h.maya.cookie)).toEqual(NOTHING);
    expect(h.ha.calls).toEqual([]);

    await perms(h, 'lights_heating', 'view');
    expect(await matrix(h, h.maya.cookie)).toEqual({ ...LIGHTS_GROUP, heating: 200, water: 200 });
    expect((await h.t.api('PUT', '/api/smarthome/setup/permissions', { children: 'everything', display: 'view' })).status).toBe(400);
  });

  it('the wall display: view only by default; lights and scenes when the admin says so; never heating, plugs or bigger scenes', async () => {
    const h = track(await house());
    await prepare(h);
    const kitchen = await newDisplay(h.t);
    const display_ = kitchen.cookie;
    h.ha.calls.length = 0;
    expect(await matrix(h, display_)).toEqual(NOTHING);
    expect(h.ha.calls).toEqual([]);
    const view = await h.view(display_);
    expect(view.can).toEqual({ lights: false, scenes: false, heating: false, plugs: false, scripts: false, setup: false });
    expect(view.lights.length).toBeGreaterThan(5); // it can still look
    expect(view.lights.every((l) => l.canControl === false)).toBe(true);
    expect(view.scenes.some((s) => s.grownUpsOnly)).toBe(false);
    expect(view.me).toBeNull();

    await perms(h, 'lights_heating', 'lights_scenes');
    // Allowed lights and scenes, but nothing chosen for this display yet: still nothing.
    expect(await matrix(h, display_)).toEqual({ ...LIGHTS_GROUP, light: 404, lamp: 404, scene: 404, heating: 403, water: 403 });
    await allowDisplay(h, kitchen.id, ['Hallway light', 'Lamp by the sofa', 'Movie night']);
    // Ordinary lights straight away; a scene needs someone's PIN on a display.
    expect(await matrix(h, display_)).toEqual({ ...LIGHTS_GROUP, scene: 403, heating: 403, water: 403 });
    expect((await h.view(display_)).can).toEqual({ lights: true, scenes: true, heating: false, plugs: false, scripts: false, setup: false });
    const display = display_;
    // And a display can never change the set-up or anyone's presence switch.
    expect((await as(h.t, display, 'PUT', '/api/smarthome/presence/me', { hidden: true })).status).toBe(403);
  });

  it('reads what a scene does again when it is used: one that starts unlocking the door stops working for children', async () => {
    const h = track(await house());
    const movie = await h.id('Movie night');
    await allowChild(h, h.maya.id, ['Movie night']);
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/scenes/${movie}/activate`, {})).status).toBe(200);
    // Someone edits the scene in Home Assistant so it also unlocks the front door.
    h.ha.set('scene.movie_night', 'unknown', { entity_id: ['light.living_room_ceiling', 'lock.front_door'] });
    await waitFor(() => (h.rt.client?.states.get('scene.movie_night')?.attributes.entity_id as string[]).includes('lock.front_door'), 'scene edited');
    h.ha.calls.length = 0;
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/scenes/${movie}/activate`, {})).status).toBe(404);
    expect((await h.view(h.maya.cookie)).scenes.some((s) => s.id === movie)).toBe(false);
    expect(h.ha.calls).toEqual([]);
    // A grown-up still can, and the set-up says plainly what it now does.
    expect((await as(h.t, h.sam.cookie, 'POST', `/api/smarthome/scenes/${movie}/activate`, {})).status).toBe(200);
    const thing = (await h.setup()).rooms.flatMap((r) => r.things).find((t) => t.id === movie)!;
    expect(thing).toMatchObject({ grownUpsOnly: true, caution: 'This scene also changes: Front door lock.' });

    // A scene whose contents Home Assistant does not list counts as one that does more.
    h.ha.set('scene.movie_night', 'unknown', { entity_id: null });
    await waitFor(() => h.rt.client?.states.get('scene.movie_night')?.attributes.entity_id === null, 'contents gone');
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/scenes/${movie}/activate`, {})).status).toBe(404);
    expect((await h.setup()).rooms.flatMap((r) => r.things).find((t) => t.id === movie)?.caution).toMatch(/cannot see what this scene changes/);

    // A scene of lights and a plug marked as a lamp is still a lights-only scene.
    const plug = await h.id('Coffee machine');
    await h.t.api('PATCH', `/api/smarthome/things/${plug}`, { lamp: true });
    h.ha.set('scene.movie_night', 'unknown', { entity_id: ['light.living_room_ceiling', 'switch.coffee_machine'] });
    await waitFor(() => (h.rt.client?.states.get('scene.movie_night')?.attributes.entity_id as string[] | null)?.length === 2, 'lamp scene');
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/scenes/${movie}/activate`, {})).status).toBe(200);
    // …but not once the plug is no longer marked as a lamp.
    await h.t.api('PATCH', `/api/smarthome/things/${plug}`, { lamp: false });
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/scenes/${movie}/activate`, {})).status).toBe(404);
  });

  it('proposes a scene that does more than lights left out, and never as something a child can use', async () => {
    const h = track(await house({ done: false }));
    const setup = await h.setup();
    const leaving = setup.unassigned.find((t) => t.name === 'Leaving home')!;
    expect(leaving).toMatchObject({ included: false, grownUpsOnly: true });
    // Even once an admin includes it.
    await h.t.api('PATCH', `/api/smarthome/things/${leaving.id}`, { included: true });
    await h.t.api('POST', '/api/smarthome/setup/done');
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/scenes/${leaving.id}/activate`, {})).status).toBe(404);
    expect(h.ha.calls).toEqual([]);
  });

  it('plugs: left out at first, for grown-ups only, and a lamp on a plug behaves as a light', async () => {
    const h = track(await house());
    const tv = await h.id('TV plug');
    const coffee = await h.id('Coffee machine');
    expect((await as(h.t, h.sam.cookie, 'POST', `/api/smarthome/lights/${tv}`, { on: false })).status).toBe(404);
    await h.t.api('POST', '/api/smarthome/things/include', { ids: [tv, coffee], included: true });
    expect((await as(h.t, h.sam.cookie, 'POST', `/api/smarthome/lights/${tv}`, { on: false })).status).toBe(200);
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/lights/${tv}`, { on: true })).status).toBe(404);
    // Marking a lamp: only plugs can be lamps.
    expect((await h.t.api('PATCH', `/api/smarthome/things/${await h.id('Hallway light')}`, { lamp: true })).status).toBe(400);
    expect((await as(h.t, h.sam.cookie, 'PATCH', `/api/smarthome/things/${coffee}`, { lamp: true })).status).toBe(403);
    await h.t.api('PATCH', `/api/smarthome/things/${coffee}`, { lamp: true });
    // A plain plug can never be given to a child; a lamp can.
    expect((await h.t.api('PUT', `/api/smarthome/access/members/${h.maya.id}`, { thingIds: [tv] })).status).toBe(400);
    await allowChild(h, h.maya.id, ['Coffee machine']);
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/lights/${coffee}`, { on: true })).status).toBe(200);
    await h.settled('switch.coffee_machine', 'on');
    // "All off" turns off the lamp, never the plain plug.
    h.ha.set('switch.tv_plug', 'on');
    await h.settled('switch.tv_plug', 'on');
    h.ha.calls.length = 0;
    await as(h.t, h.maya.cookie, 'POST', '/api/smarthome/lights/all-off', {});
    expect(h.ha.calls.filter((c) => c.domain === 'switch')).toEqual([{ domain: 'switch', service: 'turn_off', data: { entity_id: 'switch.coffee_machine' } }]);
    expect(h.ha.get('switch.tv_plug')?.state).toBe('on');
    const setupThing = (await h.setup()).rooms.flatMap((r) => r.things).find((t) => t.id === coffee);
    expect(setupThing).toMatchObject({ lamp: true, grownUpsOnly: false });
  });
});

/* ─────────────────────────── The dashboard ──────────────────────────────── */

describe('the dashboard', () => {
  it('shows rooms, energy, solar, doors and people — with costs for grown-ups only', async () => {
    const h = track(await house());
    const view = await h.view();
    expect(view.status).toMatchObject({ connected: true, setupDone: true });

    const living = view.rooms.find((r) => r.name === 'Living room')!;
    expect(living).toMatchObject({ temperature: 19.4, humidity: 48, lightsOn: 1, lightsTotal: 2, open: [], heatingTarget: 20, hasControls: true, unit: '°C' });
    const kitchen = view.rooms.find((r) => r.name === 'Kitchen')!;
    expect(kitchen).toMatchObject({ temperature: 20.8, lightsOn: 1, lightsTotal: 2, open: ['Kitchen window'] });
    // A room with nothing included is not listed (the utility room only has appliance plugs).
    expect(view.rooms.some((r) => r.name === 'Utility room')).toBe(false);
    // A bedroom with no sensor of its own borrows the thermostat's reading.
    expect(view.rooms.find((r) => r.name === 'Main bedroom')?.temperature).toBe(18.1);

    expect(view.energy).toMatchObject({
      powerNow: 412,
      electricityToday: { kwh: 6.42, cost: 1.72, since: null },
      costSource: 'home_assistant',
    });
    expect(view.energy!.gasToday!.kwh).toBeCloseTo(2.31 * KWH_PER_M3_GAS, 1);
    expect(view.energy!.gasToday!.cost).toBeNull(); // no gas cost sensor, no tariff known
    expect(view.energy!.comparison).toMatch(/vacuum cleaner/);

    expect(view.solar).toMatchObject({ solarNow: 1850, solarToday: 7.9, batteryLevel: 63, batteryState: 'charging', batteryPower: 900, grid: { direction: 'export', watts: 538 } });
    expect(view.solar!.summary).toMatch(/^Running on sunshine/);

    expect(view.openings.map((o) => [o.name, o.stateText, o.open])).toEqual([
      ['Kitchen window', 'Open', true],
      ['Back door', 'Closed', false],
      ['Bedroom window', 'Closed', false],
      ['Front door', 'Closed', false],
      ['Front door lock', 'Locked', false],
      ['Garage door', 'Closed', false],
      ['House alarm', 'Not set', false],
    ]);
    // The washing machine's own door is not one of the house's doors.
    expect(view.openings.some((o) => o.name === 'Washing machine door')).toBe(false);

    expect(view.appliances.map((a) => [a.name, a.state])).toEqual([
      ['Dishwasher', 'idle'],
      ['Tumble dryer', 'idle'],
      ['Washing machine', 'idle'],
    ]);
    expect(view.hotWater[0]).toMatchObject({ name: 'Hot water', on: true, current: 48, target: 55 });
    expect(view.scenes.map((s) => [s.name, s.icon])).toEqual([
      ['All cosy', '🕯️'],
      ['Good morning', '🌅'],
      ['Movie night', '🎬'],
    ]);

    // Children and the display see how much, not how much it costs.
    for (const cookie of [h.maya.cookie, await displayCookie(h.t)]) {
      const theirs = await h.view(cookie);
      expect(theirs.energy).toMatchObject({ powerNow: 412, costToday: null, costSource: null });
      expect(theirs.energy!.electricityToday).toMatchObject({ kwh: 6.42, cost: null });
    }
  });

  it('works out the cost from the household tariff when Home Assistant has no cost sensor', async () => {
    const h = track(await house());
    const setup = await h.setup();
    await h.t.api('PUT', '/api/smarthome/setup/energy', { roles: { electricityCost: null } });
    expect((await h.view()).energy).toMatchObject({ costToday: null, costSource: null });
    h.t.app.services.energy = { electricityUnitRate: () => 25, gasUnitRate: () => 6 };
    const energy = (await h.view()).energy!;
    expect(energy.electricityToday).toMatchObject({ kwh: 6.42, cost: 1.61 }); // 6.42 × 25p = £1.605
    expect(energy.gasToday!.cost).toBeCloseTo((2.31 * KWH_PER_M3_GAS * 6) / 100, 1);
    expect(energy.costSource).toBe('tariff');
    expect(energy.costToday).toBeCloseTo(energy.electricityToday!.cost! + energy.gasToday!.cost!, 2);
    // A tariff service that throws or has no figure never breaks the page.
    h.t.app.services.energy = { electricityUnitRate: () => null, gasUnitRate: () => { throw new Error('boom'); } };
    expect((await h.view()).energy).toMatchObject({ costToday: null });
    // The role only accepts a sensor of the right kind.
    const lamp = setup.rooms.flatMap((r) => r.things).find((x) => x.name === 'Reading lamp')!.id;
    expect((await h.t.api('PUT', '/api/smarthome/setup/energy', { roles: { electricityPower: lamp } })).status).toBe(400);
  });

  it('counts today from a meter that never resets, saying since when', async () => {
    const h = track(await house());
    const meter = await h.id('Electricity meter reading');
    h.rt.now = () => new Date('2026-12-07T10:00:00.000Z');
    await h.t.api('PUT', '/api/smarthome/setup/energy', { roles: { electricityToday: meter, electricityCost: null }, counting: { electricityToday: 'meter' } });
    let e = (await h.view()).energy!;
    expect(e.electricityToday).toEqual({ kwh: 0, cost: null, since: '2026-12-07T10:00:00.000Z' });
    h.rt.now = () => new Date('2026-12-07T12:00:00.000Z');
    h.ha.set('sensor.electricity_meter_reading', '18236.85');
    await h.settled('sensor.electricity_meter_reading', '18236.85');
    e = (await h.view()).energy!;
    expect(e.electricityToday).toEqual({ kwh: 2.25, cost: null, since: '2026-12-07T10:00:00.000Z' });
  });

  it('keeps samples for the sparkline', async () => {
    const h = track(await house());
    const t0 = Date.parse('2026-12-07T10:00:00.000Z');
    for (let i = 0; i < 12; i++) {
      h.rt.now = () => new Date(t0 + i * 60_000);
      h.ha.set('sensor.smart_meter_electricity_power', String(400 + i * 10));
      await h.settled('sensor.smart_meter_electricity_power', String(400 + i * 10));
      await h.rt.tick();
    }
    const spark = (await h.view()).energy!.spark;
    expect(spark.map((p) => p.t)).toEqual(['2026-12-07T10:00:00.000Z', '2026-12-07T10:05:00.000Z', '2026-12-07T10:10:00.000Z']);
    expect(spark[0].w).toBe(420); // average of 400…440
    expect((await h.view()).solar!.spark.length).toBe(3);
  });

  it('presence: who is home, and a switch each member controls for themselves', async () => {
    const h = track(await house());
    const view = await h.view(h.sam.cookie);
    expect(view.presence.map((p) => [p.name, p.home, p.place, p.memberId])).toEqual([
      ['Alex', true, null, h.t.admin.id],
      ['Maya', false, 'School', h.maya.id],
      ['Sam', false, null, h.sam.id],
    ]);
    expect(view.me).toEqual({ presenceShown: true });

    // Sam switches it off: gone for everyone, admin included.
    expect((await as(h.t, h.sam.cookie, 'PUT', '/api/smarthome/presence/me', { shown: false })).status).toBe(200);
    for (const cookie of [h.t.cookie, h.sam.cookie]) {
      expect((await h.view(cookie)).presence.map((p) => p.name)).toEqual(['Alex', 'Maya']);
    }
    expect((await h.view(h.sam.cookie)).me).toEqual({ presenceShown: false });
    expect((await h.view(h.t.cookie)).me).toEqual({ presenceShown: true });
    const summary = (await h.t.api<SmartHomeSummary>('GET', '/api/smarthome/summary')).body;
    expect([...summary.home, ...summary.away].map((p) => p.name)).toEqual(['Alex', 'Maya']);
    // The set-up screen does not give it away either.
    expect((await h.setup()).people.find((p) => p.name === 'Sam')).toMatchObject({ home: null, shared: false });
    // A child controls their own switch too (older pages send `hidden`); nobody can set someone else's.
    expect((await as(h.t, h.maya.cookie, 'PUT', '/api/smarthome/presence/me', { hidden: true })).status).toBe(200);
    expect((await h.view(h.t.cookie)).presence.map((p) => p.name)).toEqual(['Alex']);
    expect((await as(h.t, h.maya.cookie, 'PUT', '/api/smarthome/presence/me', { shown: true, memberId: h.sam.id })).status).toBe(400);
    await as(h.t, h.sam.cookie, 'PUT', '/api/smarthome/presence/me', { shown: true });
    expect((await h.view(h.t.cookie)).presence.map((p) => p.name)).toEqual(['Alex', 'Sam']);
  });

  it('people can be re-matched or left out in set-up', async () => {
    const h = track(await house());
    const setup = await h.setup();
    const alex = setup.people.find((p) => p.name === 'Alex')!;
    const sam = setup.people.find((p) => p.name === 'Sam')!;
    const dup = await h.t.api('PUT', '/api/smarthome/setup/people', {
      people: [
        { id: alex.id, memberId: h.sam.id, included: true },
        { id: sam.id, memberId: h.sam.id, included: true },
      ],
    });
    expect(dup.status).toBe(400);
    expect((await h.t.api('PUT', '/api/smarthome/setup/people', { people: [{ id: sam.id, memberId: 'nobody', included: true }] })).status).toBe(404);
    expect((await h.t.api('PUT', '/api/smarthome/setup/people', { people: [{ id: await h.id('Kitchen spotlights'), memberId: null, included: true }] })).status).toBe(404);
    expect((await h.t.api('PUT', '/api/smarthome/setup/people', { people: [{ id: sam.id, memberId: h.sam.id, included: false }] })).status).toBe(200);
    expect((await h.view()).presence.map((p) => p.name)).toEqual(['Alex', 'Maya']);
  });

  it('gives a short summary for Today, the wall display and Ember', async () => {
    const h = track(await house());
    const s = (await h.t.api<SmartHomeSummary>('GET', '/api/smarthome/summary')).body;
    expect(s).toMatchObject({
      connected: true,
      home: [{ name: 'Alex', memberId: h.t.admin.id }],
      powerNow: 412,
      open: ['Kitchen window'],
      lightsOn: 3,
      heating: 'Heating is on in 2 places · Living room 19.4° → 20°',
    });
    expect(s.headline).toBe('Alex is home · using 412 W · Kitchen window open');
    expect(s.appliances.map((a) => a.state)).toEqual(['idle', 'idle', 'idle']);
    expect(s.solar).toMatch(/sunshine/);
    const fresh = track(await house({ connect: false }));
    expect((await fresh.t.api<SmartHomeSummary>('GET', '/api/smarthome/summary')).body).toMatchObject({ connected: false, headline: '', home: [], open: [], heating: null });
  });

  it('tells browsers about changes at most once per throttle window, and only for things that matter', async () => {
    const h = track(await house());
    h.rt.seams.readingMs = 150;
    await new Promise((r) => setTimeout(r, 200));
    const before = h.rt.published;
    const started = Date.now();
    for (let i = 0; i < 40; i++) {
      h.ha.set('sensor.smart_meter_electricity_power', String(500 + i));
      await new Promise((r) => setTimeout(r, 10));
    }
    await h.settled('sensor.smart_meter_electricity_power', '539');
    await new Promise((r) => setTimeout(r, 200));
    const windows = Math.ceil((Date.now() - started) / 150) + 1;
    expect(h.rt.published - before).toBeGreaterThanOrEqual(2);
    expect(h.rt.published - before).toBeLessThanOrEqual(windows);
    // Something nobody included (and nothing uses) causes no refresh at all.
    const quiet = h.rt.published;
    h.ha.set('switch.adguard_protection', 'off');
    h.ha.set('sensor.router_cpu_temperature', '70');
    await h.settled('switch.adguard_protection', 'off');
    await new Promise((r) => setTimeout(r, 250));
    expect(h.rt.published).toBe(quiet);
  });
});

/* ─────────────────────────── Appliances, end to end ─────────────────────── */

describe('appliances', () => {
  const T0 = Date.parse('2026-12-07T14:00:00.000Z');
  const MIN = 60_000;

  async function washer(h: House) {
    const at = (minute: number) => {
      h.rt.now = () => new Date(T0 + minute * MIN);
    };
    const power = async (minute: number, watts: string) => {
      at(minute);
      h.ha.set('sensor.washing_machine_power', watts);
      await h.settled('sensor.washing_machine_power', watts);
    };
    const tick = async (minute: number) => {
      at(minute);
      await h.rt.tick();
      await h.rt.idle();
    };
    const shown = async () => (await h.view()).appliances.find((a) => a.name === 'Washing machine')!;
    return { power, tick, shown };
  }

  it('notices a wash, rides out a pause, and tells the family once when it finishes', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    const w = await washer(h);

    await w.power(0, '2100');
    expect((await w.shown()).state).toBe('idle'); // not yet sure
    await w.tick(2);
    expect(await w.shown()).toMatchObject({ state: 'running', startedAt: '2026-12-07T14:00:00.000Z', finishedAt: null, powerNow: 2100 });

    await w.power(20, '2.1'); // soaking
    await w.tick(22);
    await w.power(23, '310');
    await w.tick(30);
    expect((await w.shown()).state).toBe('running');
    expect(send).not.toHaveBeenCalled();

    await w.power(32, '0.8'); // the end, at 14:32
    await w.tick(34);
    expect((await w.shown()).state).toBe('running');
    await w.tick(36);
    expect(await w.shown()).toMatchObject({ state: 'finished', finishedAt: '2026-12-07T14:32:00.000Z', startedAt: null });
    expect(send).toHaveBeenCalledTimes(1);
    const sent = send.mock.calls[0][0];
    expect(sent).toMatchObject({ kind: 'smarthome', title: 'The washing machine has finished 🧺', body: 'It finished at 14:32.', url: '/smarthome' });
    expect(sent.memberIds).toBeUndefined(); // everyone
    expect(sent.dedupeKey).toMatch(/^smarthome:appliance:[\w-]+:2026-12-07T14:00:00\.000Z:finished$/);

    // More ticks and idle readings: no second notification.
    await w.tick(40);
    await w.power(41, '0.6');
    await w.tick(50);
    expect(send).toHaveBeenCalledTimes(1);

    // Nobody opens the door for half an hour: one nudge.
    await w.tick(63);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toMatchObject({ title: 'The washing machine still needs emptying 🧺', body: 'It finished at 14:32 and the door has not been opened since.' });
    expect(send.mock.calls[1][0].dedupeKey).toMatch(/:nudge$/);
    await w.tick(120);
    expect(send).toHaveBeenCalledTimes(2);

    // Opening the door clears "finished".
    h.ha.set('binary_sensor.washing_machine_door', 'on');
    await h.settled('binary_sensor.washing_machine_door', 'on');
    expect((await w.shown()).state).toBe('idle');
  });

  it('does not nudge when the machine was emptied, and tells only the people chosen', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    const w = await washer(h);
    const config = (await h.setup()).appliances.find((a) => a.name === 'Washing machine')!;
    const patched = await h.t.api<SmartApplianceConfig>('PATCH', `/api/smarthome/appliances/${config.id}`, { notifyMemberIds: [h.sam.id], stopMinutes: 3 });
    expect(patched.body).toMatchObject({ notifyMemberIds: [h.sam.id], stopMinutes: 3, startWatts: 10, mode: 'power' });

    await w.power(0, '1800');
    await w.tick(3);
    await w.power(40, '0.4');
    await w.tick(43);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].memberIds).toEqual([h.sam.id]);
    h.ha.set('binary_sensor.washing_machine_door', 'on');
    await h.settled('binary_sensor.washing_machine_door', 'on');
    await w.tick(90);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('follows a dishwasher that reports its own state, ignoring a dropped connection', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    const set = async (minute: number, word: string) => {
      h.rt.now = () => new Date(T0 + minute * MIN);
      h.ha.set('sensor.dishwasher_status', word);
      await h.settled('sensor.dishwasher_status', word);
      await h.rt.idle();
    };
    const shown = async () => (await h.view()).appliances.find((a) => a.name === 'Dishwasher')!;
    await set(0, 'running');
    expect(await shown()).toMatchObject({ state: 'running', startedAt: '2026-12-07T14:00:00.000Z', powerNow: null });
    await set(30, 'unavailable');
    expect((await shown()).state).toBe('running');
    await set(31, 'drying');
    await set(75, 'finished');
    expect(await shown()).toMatchObject({ state: 'finished', finishedAt: '2026-12-07T15:15:00.000Z' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ title: 'The dishwasher has finished 🍽️', body: 'It finished at 15:15.' });
    await set(80, 'off');
    expect((await shown()).state).toBe('finished');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('never calls a wash finished because its plug went offline', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    const w = await washer(h);
    await w.power(0, '1900');
    await w.tick(3);
    await w.power(10, 'unavailable');
    await w.tick(60);
    expect((await w.shown()).state).toBe('running');
    expect(send).not.toHaveBeenCalled();
  });

  it('does not call a wash finished when its plug drops out during a pause', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    const w = await washer(h);
    await w.power(0, '1900');
    await w.tick(3);
    await w.power(10, '0.5');
    await w.tick(11);
    await w.power(11, 'unavailable');
    await w.tick(20);
    await w.power(21, '400');
    await w.tick(22);
    expect(await w.shown()).toMatchObject({ state: 'running', startedAt: '2026-12-07T14:00:00.000Z' });
    expect(send).not.toHaveBeenCalled();
  });

  it('survives a restart mid-cycle (the cycle is stored)', async () => {
    const h = track(await house());
    const w = await washer(h);
    await w.power(0, '1900');
    await w.tick(3);
    const stored = h.t.app.db.prepare("SELECT state FROM smarthome_appliances WHERE config LIKE '%Washing machine%'").get() as { state: string };
    expect(JSON.parse(stored.state)).toMatchObject({ phase: 'running', startedAt: T0, cycleId: '2026-12-07T14:00:00.000Z' });
  });

  it('validates appliance set-up and keeps it admin-only', async () => {
    const h = track(await house());
    const setup = await h.setup();
    const power = setup.applianceSensors.power.find((c) => c.name === 'Tumble dryer power')!.id;
    const status = setup.applianceSensors.state.find((c) => c.name === 'Dishwasher status')!.id;
    const door = setup.applianceSensors.doors.find((c) => c.name === 'Washing machine door')!.id;
    const lamp = await h.id('Reading lamp');
    const base = { name: 'Dryer', mode: 'power', sensorId: power };
    const bad: unknown[] = [
      { ...base, sensorId: lamp },
      { ...base, sensorId: status },
      { ...base, mode: 'state' },
      { ...base, doorId: lamp },
      { ...base, startWatts: 5, stopWatts: 20 },
      { ...base, name: '' },
      { ...base, stopMinutes: 500 },
      { ...base, runningStates: 'running' },
      { ...base, entity_id: 'sensor.x' },
    ];
    for (const body of bad) expect((await h.t.api('POST', '/api/smarthome/appliances', body)).status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
    expect((await as(h.t, h.sam.cookie, 'POST', '/api/smarthome/appliances', base)).status).toBe(403);
    const made = await h.t.api<SmartApplianceConfig>('POST', '/api/smarthome/appliances', { ...base, doorId: door, nudgeMinutes: 20 });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ name: 'Dryer', startWatts: 10, startMinutes: 2, stopWatts: 5, stopMinutes: 4, notify: true, nudgeMinutes: 20, doorId: door });
    expect((await h.view()).appliances.map((a) => a.name)).toContain('Dryer');
    // Someone no longer in the family is simply left off the list rather than refusing the save.
    const tidied = await h.t.api<SmartApplianceConfig>('PATCH', `/api/smarthome/appliances/${made.body.id}`, { notifyMemberIds: ['nobody', h.sam.id] });
    expect(tidied.status).toBe(200);
    expect(tidied.body.notifyMemberIds).toEqual([h.sam.id]);
    expect((await h.t.api('DELETE', `/api/smarthome/appliances/${made.body.id}`)).status).toBe(200);
    expect((await h.t.api('DELETE', `/api/smarthome/appliances/${made.body.id}`)).status).toBe(404);
  });
});

/* ─────────────────────────── Door and window alerts ─────────────────────── */

describe('door and window alerts', () => {
  const alerts = (h: House, patch: Record<string, unknown>) =>
    h.t.api('PUT', '/api/smarthome/setup/alerts', { leftOpenMinutes: null, memberIds: [], everyoneLeft: false, bedtimeCheck: false, bedtimeTime: '22:30', ...patch });

  it('says nothing unless asked to', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    h.rt.now = () => new Date(Date.now() + 5 * 3_600_000);
    await h.rt.tick();
    expect(send).not.toHaveBeenCalled();
  });

  it('tells people once when something has been open too long', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    await alerts(h, { leftOpenMinutes: 20, memberIds: [h.sam.id] });
    const opened = Date.parse(h.ha.get('binary_sensor.kitchen_window')!.last_changed);
    h.rt.now = () => new Date(opened + 19 * 60_000);
    await h.rt.tick();
    expect(send).not.toHaveBeenCalled();
    h.rt.now = () => new Date(opened + 21 * 60_000);
    await h.rt.tick();
    await h.rt.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ kind: 'smarthome', title: 'Kitchen window left open', body: 'It has been open for 21 minutes.', memberIds: [h.sam.id] });
    expect(send.mock.calls[0][0].dedupeKey).toMatch(/^smarthome:left-open:/);
    // Closed and opened again: a new opening, a new alert.
    h.ha.set('binary_sensor.kitchen_window', 'off');
    await h.settled('binary_sensor.kitchen_window', 'off');
    h.ha.set('binary_sensor.kitchen_window', 'on');
    await h.settled('binary_sensor.kitchen_window', 'on');
    const again = Date.parse(h.ha.get('binary_sensor.kitchen_window')!.last_changed);
    h.rt.now = () => new Date(again + 25 * 60_000);
    await h.rt.tick();
    expect(send).toHaveBeenCalledTimes(2);
    // An unlocked lock is not "left open"; a door nobody included is not watched.
    h.ha.set('lock.front_door', 'unlocked');
    await h.settled('lock.front_door', 'unlocked');
    h.rt.now = () => new Date(Date.now() + 3 * 3_600_000);
    await h.rt.tick();
    expect(send.mock.calls.map((c) => c[0].title)).toEqual(['Kitchen window left open', 'Kitchen window left open']);
  });

  it('says when everyone has left and something is open — once per departure', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    await alerts(h, { everyoneLeft: true });
    await h.rt.tick();
    expect(send).not.toHaveBeenCalled(); // Alex is home
    h.ha.set('lock.front_door', 'unlocked');
    h.ha.set('person.alex', 'not_home');
    await h.settled('person.alex', 'not_home');
    await h.rt.idle();
    const left = Date.parse(h.ha.get('person.alex')!.last_changed);
    h.rt.now = () => new Date(left + 60_000);
    await h.rt.tick();
    expect(send).not.toHaveBeenCalled(); // might just be at the bins
    h.rt.now = () => new Date(left + 4 * 60_000);
    await h.rt.tick();
    await h.rt.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ title: 'Everyone is out and 2 things are open', body: 'Kitchen window is open, and Front door lock is unlocked.' });
    // Nobody picked: the grown-ups, named — so never a child, and never a wall display.
    expect([...send.mock.calls[0][0].memberIds!].sort()).toEqual([h.t.admin.id, h.sam.id].sort());
  });

  it('leaves someone who hides their presence out of "everyone has left"', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    await alerts(h, { everyoneLeft: true });
    // Alex (the only one home) hides: the others are all out, so as far as Homewick may say, everyone has left.
    await h.t.api('PUT', '/api/smarthome/presence/me', { shown: false });
    h.rt.now = () => new Date(Date.now() + 10 * 60_000);
    await h.rt.tick();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('runs a bedtime check once a night, only when something is open', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    await alerts(h, { bedtimeCheck: true, bedtimeTime: '22:30' });
    h.rt.now = () => new Date('2026-12-07T22:29:00.000Z');
    await h.rt.tick();
    expect(send).not.toHaveBeenCalled();
    h.ha.set('binary_sensor.back_door', 'on');
    await h.settled('binary_sensor.back_door', 'on');
    h.rt.now = () => new Date('2026-12-07T22:31:00.000Z');
    await h.rt.tick();
    await h.rt.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ title: 'Bedtime check: 2 things still open', body: 'Back door and Kitchen window are open. 3 lights are still on.', dedupeKey: 'smarthome:bedtime:2026-12-07' });
    // All shut the next night: silence.
    h.ha.set('binary_sensor.back_door', 'off');
    h.ha.set('binary_sensor.kitchen_window', 'off');
    await h.settled('binary_sensor.kitchen_window', 'off');
    h.rt.now = () => new Date('2026-12-08T22:35:00.000Z');
    await h.rt.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect((await alerts(h, { bedtimeTime: '25:00' })).status).toBe(400);
    expect((await alerts(h, { leftOpenMinutes: 0 })).status).toBe(400);
    // Someone who has left the family is dropped, not refused.
    const saved = await alerts(h, { memberIds: ['nobody', h.sam.id] });
    expect(saved.status).toBe(200);
    expect((await h.setup()).alerts.memberIds).toEqual([h.sam.id]);
  });
});

/* ─────────────────────────── Notices that end by themselves ─────────────── */

describe('smart home notices that end when the thing is dealt with', () => {
  const T0 = Date.parse('2026-12-07T14:00:00.000Z');
  const MIN = 60_000;
  const alerts = (h: House, patch: Record<string, unknown>) =>
    h.t.api('PUT', '/api/smarthome/setup/alerts', { leftOpenMinutes: null, memberIds: [], everyoneLeft: false, bedtimeCheck: false, bedtimeTime: '22:30', ...patch });
  const feed = async (h: House, cookie: string) => (await as<AppNotification[]>(h.t, cookie, 'GET', '/api/notifications')).body;
  /** Let the notifications module look at what changed, without waiting for its clock. */
  const settle = async (h: House) => {
    await h.rt.idle();
    // The area announces a change a moment after it happens (publishSoon); say so now rather than wait for it.
    h.t.app.bus.publish('smarthome');
    getRuntime(h.t.app).flush();
    await getRuntime(h.t.app).idle();
  };
  const only = async (h: House, cookie: string, title: string) => {
    const found = (await feed(h, cookie)).filter((n) => n.title === title);
    expect(found).toHaveLength(1);
    return found[0]!;
  };

  it('a door left open ends when it is shut, stays while there is no signal, and has no button', async () => {
    const h = track(await house());
    await alerts(h, { leftOpenMinutes: 20, memberIds: [h.sam.id] });
    const opened = Date.parse(h.ha.get('binary_sensor.kitchen_window')!.last_changed);
    h.rt.now = () => new Date(opened + 21 * MIN);
    await h.rt.tick();
    await settle(h);
    const note = await only(h, h.sam.cookie, 'Kitchen window left open');
    expect(note.outcome).toBeUndefined();
    expect(note.actions).toBeUndefined();

    // No signal is not the same as shut.
    h.ha.set('binary_sensor.kitchen_window', 'unavailable');
    await h.settled('binary_sensor.kitchen_window', 'unavailable');
    await settle(h);
    expect((await only(h, h.sam.cookie, 'Kitchen window left open')).outcome).toBeUndefined();

    h.ha.set('binary_sensor.kitchen_window', 'on');
    await h.settled('binary_sensor.kitchen_window', 'on');
    await settle(h);
    expect((await only(h, h.sam.cookie, 'Kitchen window left open')).outcome).toBeUndefined();

    h.ha.set('binary_sensor.kitchen_window', 'off');
    await h.settled('binary_sensor.kitchen_window', 'off');
    await settle(h);
    expect(await only(h, h.sam.cookie, 'Kitchen window left open')).toMatchObject({ outcome: 'done' });
  });

  it('is over once the door has been shut and opened again, because that is another opening', async () => {
    const h = track(await house());
    await alerts(h, { leftOpenMinutes: 20, memberIds: [h.sam.id] });
    const opened = Date.parse(h.ha.get('binary_sensor.kitchen_window')!.last_changed);
    h.rt.now = () => new Date(opened + 21 * MIN);
    await h.rt.tick();
    await settle(h);
    const first = await only(h, h.sam.cookie, 'Kitchen window left open');
    // Shut and opened between two looks: the clock the first notice was about has been reset.
    h.ha.set('binary_sensor.kitchen_window', 'off');
    await h.settled('binary_sensor.kitchen_window', 'off');
    h.ha.set('binary_sensor.kitchen_window', 'on');
    await h.settled('binary_sensor.kitchen_window', 'on');
    await settle(h);
    expect((await feed(h, h.sam.cookie)).find((n) => n.id === first.id)!.outcome).toBe('done');
  });

  it('does not end while Home Assistant cannot be reached', async () => {
    const h = track(await house());
    await alerts(h, { leftOpenMinutes: 20, memberIds: [h.sam.id] });
    const opened = Date.parse(h.ha.get('binary_sensor.kitchen_window')!.last_changed);
    h.rt.now = () => new Date(opened + 21 * MIN);
    await h.rt.tick();
    await settle(h);
    h.ha.set('binary_sensor.kitchen_window', 'off');
    await h.settled('binary_sensor.kitchen_window', 'off');
    h.rt.disconnect();
    await settle(h);
    expect((await only(h, h.sam.cookie, 'Kitchen window left open')).outcome).toBeUndefined();
  });

  it('"everyone is out" ends when someone gets home, or when nothing is left open', async () => {
    const h = track(await house());
    await alerts(h, { everyoneLeft: true });
    h.ha.set('lock.front_door', 'unlocked');
    h.ha.set('person.alex', 'not_home');
    await h.settled('person.alex', 'not_home');
    await h.rt.idle();
    const left = Date.parse(h.ha.get('person.alex')!.last_changed);
    h.rt.now = () => new Date(left + 4 * MIN);
    await h.rt.tick();
    await h.rt.tick();
    await settle(h);
    const title = 'Everyone is out and 2 things are open';
    expect((await only(h, h.sam.cookie, title)).outcome).toBeUndefined();

    // Shutting one of two is not enough.
    h.ha.set('binary_sensor.kitchen_window', 'off');
    await h.settled('binary_sensor.kitchen_window', 'off');
    await settle(h);
    expect((await only(h, h.sam.cookie, title)).outcome).toBeUndefined();

    h.ha.set('lock.front_door', 'locked');
    await h.settled('lock.front_door', 'locked');
    await settle(h);
    expect((await only(h, h.sam.cookie, title)).outcome).toBe('done');
    expect((await only(h, h.t.cookie, title)).outcome).toBe('done');
  });

  it('"everyone is out" ends when somebody comes home', async () => {
    const h = track(await house());
    await alerts(h, { everyoneLeft: true });
    h.ha.set('person.alex', 'not_home');
    await h.settled('person.alex', 'not_home');
    await h.rt.idle();
    const left = Date.parse(h.ha.get('person.alex')!.last_changed);
    h.rt.now = () => new Date(left + 4 * MIN);
    await h.rt.tick();
    await h.rt.tick();
    await settle(h);
    const [note] = (await feed(h, h.sam.cookie)).filter((n) => n.title.startsWith('Everyone is out'));
    expect(note!.outcome).toBeUndefined();
    h.ha.set('person.alex', 'home');
    await h.settled('person.alex', 'home');
    await settle(h);
    expect((await feed(h, h.sam.cookie)).find((n) => n.id === note!.id)!.outcome).toBe('done');
  });

  it('the bedtime check ends when everything is shut, and is out of date the next day', async () => {
    const h = track(await house());
    await alerts(h, { bedtimeCheck: true, bedtimeTime: '22:30' });
    h.rt.now = () => new Date('2026-12-07T21:00:00.000Z'); // well before the check, whatever the real time is
    h.ha.set('binary_sensor.back_door', 'on');
    await h.settled('binary_sensor.back_door', 'on');
    h.rt.now = () => new Date('2026-12-07T22:31:00.000Z');
    await h.rt.tick();
    await h.rt.tick();
    await settle(h);
    const title = 'Bedtime check: 2 things still open';
    expect((await only(h, h.sam.cookie, title)).outcome).toBeUndefined();
    h.ha.set('binary_sensor.back_door', 'off');
    h.ha.set('binary_sensor.kitchen_window', 'off');
    await h.settled('binary_sensor.kitchen_window', 'off');
    await h.settled('binary_sensor.back_door', 'off');
    await settle(h);
    expect((await only(h, h.sam.cookie, title)).outcome).toBe('done');
  });

  it('a bedtime check nobody dealt with is out of date by the next day', async () => {
    const h = track(await house());
    await alerts(h, { bedtimeCheck: true, bedtimeTime: '22:30' });
    h.rt.now = () => new Date('2026-12-07T22:31:00.000Z');
    await h.rt.tick();
    await h.rt.tick();
    await settle(h);
    const title = 'Bedtime check: one thing still open';
    expect((await only(h, h.sam.cookie, title)).outcome).toBeUndefined();
    h.rt.now = () => new Date('2026-12-08T07:00:00.000Z');
    h.rt.app.bus.publish('smarthome');
    await settle(h);
    expect((await only(h, h.sam.cookie, title)).outcome).toBe('expired');
  });

  async function washerFinished(h: House) {
    const at = (minute: number) => {
      h.rt.now = () => new Date(T0 + minute * MIN);
    };
    const power = async (minute: number, watts: string) => {
      at(minute);
      h.ha.set('sensor.washing_machine_power', watts);
      await h.settled('sensor.washing_machine_power', watts);
    };
    const tick = async (minute: number) => {
      at(minute);
      await h.rt.tick();
      await h.rt.idle();
    };
    await power(0, '2100');
    await tick(2);
    await power(32, '0.8');
    await tick(34);
    await tick(36);
    return { power, tick };
  }
  const washerTitle = 'The washing machine has finished 🧺';

  it('"finished" ends when the door is opened, for everyone who was told', async () => {
    const h = track(await house());
    await washerFinished(h);
    await settle(h);
    expect((await only(h, h.sam.cookie, washerTitle)).outcome).toBeUndefined();
    expect((await only(h, h.maya.cookie, washerTitle)).outcome).toBeUndefined();
    h.ha.set('binary_sensor.washing_machine_door', 'on');
    await h.settled('binary_sensor.washing_machine_door', 'on');
    await settle(h);
    for (const cookie of [h.sam.cookie, h.maya.cookie, h.t.cookie]) {
      const note = await only(h, cookie, washerTitle);
      expect(note.outcome).toBe('done');
      expect(note.actions).toBeUndefined();
    }
  });

  it('"finished" also ends when the machine is started again, and the nudge goes the same way', async () => {
    const h = track(await house());
    const w = await washerFinished(h);
    await w.tick(63);
    await settle(h);
    const nudge = 'The washing machine still needs emptying 🧺';
    expect((await only(h, h.sam.cookie, nudge)).outcome).toBeUndefined();
    await w.power(70, '2100');
    await w.tick(72);
    await settle(h);
    expect((await only(h, h.sam.cookie, nudge)).outcome).toBe('gone');
    expect((await only(h, h.sam.cookie, washerTitle)).outcome).toBe('gone');
  });

  it('"may still be boosting" ends when the heating stops boosting, not before', async () => {
    const h = track(await house());
    let skew = 0;
    h.rt.now = () => new Date(Date.now() + skew);
    const living = await h.id('Living room');
    await h.t.api('POST', `/api/smarthome/heating/${living}`, { boost: true });
    await waitFor(() => h.rt.client?.states.get('climate.living_room')?.attributes.preset_mode === 'boost', 'boost');
    skew = 61 * 60_000;
    h.ha.failServices(500);
    await h.rt.tick();
    h.ha.failServices(null);
    await h.rt.tick();
    skew = 67 * 60_000;
    await h.rt.tick();
    await settle(h);
    const title = 'Living room may still be boosting';
    expect((await only(h, h.sam.cookie, title)).outcome).toBeUndefined();
    h.ha.set('climate.living_room', 'heat', { ...h.ha.get('climate.living_room')!.attributes, preset_mode: 'none' });
    await waitFor(() => h.rt.client?.states.get('climate.living_room')?.attributes.preset_mode === 'none', 'boost over');
    await settle(h);
    expect((await only(h, h.sam.cookie, title)).outcome).toBe('done');
  });
});

/* ─────────────────────────── Fixes after the security review ────────────── */

/** A plain web server that records every Authorization header it is sent (somewhere the token must never go). */
async function tokenTrap() {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(String(req.headers.authorization ?? ''));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'API running.' }));
  });
  server.on('upgrade', (req, socket) => {
    seen.push(String(req.headers.authorization ?? 'upgrade'));
    socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

describe('the token only ever goes to the address it was saved with', () => {
  it('ignores an address changed in the household settings, even through the settings form with the token masked', async () => {
    const h = track(await house());
    const trap = track(await tokenTrap());
    // The settings form gets the integrations masked and sends them back with a different address.
    const read = await h.t.api<{ integrations: Record<string, unknown> }>('GET', '/api/settings');
    expect(JSON.stringify(read.body)).not.toContain(TOKEN);
    const saved = await h.t.api('PATCH', '/api/settings', { integrations: { ...read.body.integrations, homeAssistantUrl: trap.url } });
    expect(saved.status).toBe(200);
    // Whatever happens next — a tick, a reconnect, a restart of the connection — Homewick stays put.
    await h.rt.tick();
    h.rt.connect();
    await h.rt.tick();
    await waitFor(() => Boolean(h.rt.client?.connected), 'reconnected');
    expect(h.rt.client!.url).toBe(h.ha.url);
    await new Promise((r) => setTimeout(r, 150));
    expect(trap.seen).toEqual([]);
    expect(h.rt.store.token()).toBe(TOKEN);
    expect((await h.t.api<SmartHomeStatus>('GET', '/api/smarthome/status')).body.address).toBe(h.ha.url);
    // Asking the set-up to "reconnect" to the other address without the token is refused before anything is sent.
    for (const url of [trap.url, `${h.ha.url.replace('127.0.0.1', 'localhost')}`]) {
      expect((await h.t.api('PUT', '/api/smarthome/connection', { url })).status).toBe(400);
      expect((await h.t.api('POST', '/api/smarthome/connection/test', { url })).status).toBe(400);
    }
    expect(trap.seen).toEqual([]);
    // The same address with a path on the end is the same address (only the origin is kept).
    expect((await h.t.api('PUT', '/api/smarthome/connection', { url: `${h.ha.url}/lovelace/0?edit=1` })).status).toBe(200);
    expect(h.rt.store.address()).toBe(h.ha.url);
  });

  it('keeps a token only when it comes with a usable address', async () => {
    const h = track(await house({ connect: false }));
    h.t.app.settings.patch({ integrations: { homeAssistantUrl: '', homeAssistantToken: TOKEN } });
    await h.rt.tick();
    expect(h.rt.store.token()).toBe('');
    expect(h.t.app.settings.get().integrations.homeAssistantToken).toBe('');
    h.t.app.settings.patch({ integrations: { homeAssistantUrl: h.ha.url } });
    const { createRuntime } = await import('./runtime.js');
    const rt = createRuntime(h.t.app);
    try {
      expect(rt.configured()).toBe(false);
    } finally {
      rt.close();
    }
  });

  it('takes the address once from the settings for an install made before it was kept with the token', async () => {
    const h = track(await house({ connect: false }));
    h.rt.store.setToken(TOKEN);
    h.t.app.settings.patch({ integrations: { homeAssistantUrl: `${h.ha.url}/` } });
    const { createRuntime } = await import('./runtime.js');
    const rt = createRuntime(h.t.app);
    try {
      expect(rt.store.address()).toBe(h.ha.url);
      expect(h.t.app.settings.get().integrations.homeAssistantUrl).toBe('');
      expect(rt.configured()).toBe(true);
    } finally {
      rt.close();
    }
  });
});

describe('family changes', () => {
  it('a member removed from the family does not break later saves, and stops counting as matched', async () => {
    const h = track(await house());
    await h.t.api('PUT', '/api/smarthome/setup/alerts', { leftOpenMinutes: 10, memberIds: [h.maya.id, h.sam.id], everyoneLeft: false, bedtimeCheck: false, bedtimeTime: '22:30' });
    const setup = await h.setup();
    const washer = setup.appliances[0];
    await h.t.api('PATCH', `/api/smarthome/appliances/${washer.id}`, { notifyMemberIds: [h.maya.id] });
    expect((await h.view(h.sam.cookie)).presence.some((p) => p.name === 'Maya')).toBe(true);

    expect((await h.t.api('DELETE', `/api/members/${h.maya.id}`, { parentPin: TEST_PIN })).status).toBeLessThan(300);

    // Saving the alerts form exactly as it came back works, and drops her.
    const after = await h.setup();
    const res = await h.t.api('PUT', '/api/smarthome/setup/alerts', { ...after.alerts, leftOpenMinutes: 15 });
    expect(res.status).toBe(200);
    expect((await h.setup()).alerts.memberIds).toEqual([h.sam.id]);
    // So does the appliance editor.
    const a = after.appliances.find((x) => x.id === washer.id)!;
    const { id: _id, ...input } = a;
    expect((await h.t.api('PATCH', `/api/smarthome/appliances/${washer.id}`, { ...input, nudgeMinutes: 45 })).status).toBe(200);
    // Her Home Assistant person is no longer anyone's: not shown, and unmatched in the set-up.
    expect((await h.view(h.sam.cookie)).presence.some((p) => p.name === 'Maya')).toBe(false);
    expect((await h.setup()).people.find((p) => p.name === 'Maya')?.memberId).toBeNull();
  });
});

describe('someone leaving the family', () => {
  it('drops their person match, their sharing choice and their place on every list as soon as they are removed', async () => {
    const h = track(await house());
    await as(h.t, h.maya.cookie, 'PUT', '/api/smarthome/presence/me', { shown: false });
    await h.t.api('PUT', '/api/smarthome/setup/alerts', { leftOpenMinutes: 10, memberIds: [h.maya.id, h.sam.id], everyoneLeft: true, bedtimeCheck: false, bedtimeTime: '22:30' });
    const washer = (await h.setup()).appliances[0];
    await h.t.api('PATCH', `/api/smarthome/appliances/${washer.id}`, { notifyMemberIds: [h.maya.id, h.sam.id] });
    const published = h.rt.published;

    expect((await h.t.api('DELETE', `/api/members/${h.maya.id}`, { parentPin: TEST_PIN })).status).toBeLessThan(300);

    // Straight away, without anyone saving anything.
    expect(h.rt.published).toBeGreaterThan(published);
    expect(h.rt.store.presenceShown().has(h.maya.id)).toBe(false);
    expect(h.rt.store.things().some((t) => t.memberId === h.maya.id)).toBe(false);
    expect(h.rt.store.alerts().memberIds).toEqual([h.sam.id]);
    expect(h.rt.store.appliance(washer.id)!.config.notifyMemberIds).toEqual([h.sam.id]);
    const setup = await h.setup();
    expect(setup.people.find((p) => p.name === 'Maya')).toMatchObject({ memberId: null, shared: false });
    for (const cookie of [h.t.cookie, h.sam.cookie]) expect((await h.view(cookie)).presence.some((p) => p.name === 'Maya')).toBe(false);
    // "Everyone has left" no longer waits for, or counts, her Home Assistant person.
    const { trackedPeople } = await import('./alerts.js');
    expect(trackedPeople(h.rt).map((t) => t.name).sort()).toEqual(['Alex', 'Sam']);
  });
});

describe('presence privacy', () => {
  it('shows only people matched to someone in the family', async () => {
    const h = track(await house());
    h.ha.set('person.dad', 'Work', { friendly_name: 'Dad' });
    await h.settled('person.dad', 'Work');
    await h.t.api('POST', '/api/smarthome/setup/rescan');
    const dad = (await h.setup()).people.find((p) => p.name === 'Dad')!;
    expect(dad).toMatchObject({ included: false, memberId: null, shared: false });
    // Even included, an unmatched person is shown to nobody — not to children, not to the admin's dashboard.
    await h.t.api('PUT', '/api/smarthome/setup/people', { people: [{ id: dad.id, memberId: null, included: true }] });
    for (const cookie of [h.t.cookie, h.sam.cookie, h.maya.cookie, await displayCookie(h.t)]) {
      const view = await h.view(cookie);
      expect(view.presence.map((p) => p.name)).not.toContain('Dad');
      expect(view.presence.every((p) => typeof p.memberId === 'string')).toBe(true);
      expect(withoutIdsOrTimes(JSON.stringify((await as(h.t, cookie, 'GET', '/api/smarthome/summary')).body))).not.toContain('Dad');
    }
  });

  it('a match alone shows nothing: whereabouts appear only once that person switches them on', async () => {
    const h = track(await house({ people: false }));
    const people = (await h.setup()).people;
    const maya = people.find((p) => p.name === 'Maya')!;
    // The admin matches Maya (a child) — still nobody, not even the admin, sees where she is.
    expect((await h.t.api('PUT', '/api/smarthome/setup/people', { people: [{ id: maya.id, memberId: h.maya.id, included: true }] })).status).toBe(200);
    expect((await h.setup()).people.find((p) => p.name === 'Maya')).toMatchObject({ memberId: h.maya.id, home: null, shared: false });
    for (const cookie of [h.t.cookie, h.sam.cookie, h.maya.cookie, await displayCookie(h.t)]) {
      expect((await h.view(cookie)).presence).toEqual([]);
      expect(JSON.stringify((await as(h.t, cookie, 'GET', '/api/smarthome/summary')).body)).not.toContain('School');
    }
    expect((await h.view(h.maya.cookie)).me).toEqual({ presenceShown: false });
    // An admin cannot switch it on for her: the switch is always the caller's own.
    await h.t.api('PUT', '/api/smarthome/presence/me', { shown: true });
    expect((await h.view(h.sam.cookie)).presence).toEqual([]);
    // She switches it on herself.
    await as(h.t, h.maya.cookie, 'PUT', '/api/smarthome/presence/me', { shown: true });
    // Where, but not since when: that was not part of what was agreed to.
    expect((await h.view(h.sam.cookie)).presence.map((p) => [p.name, p.place, p.since])).toEqual([['Maya', 'School', null]]);
    // Matched to a different person later, her "yes" does not follow: she chooses again.
    const sam = people.find((p) => p.name === 'Sam')!;
    expect((await h.t.api('PUT', '/api/smarthome/setup/people', { people: [{ id: sam.id, memberId: h.maya.id, included: true }] })).status).toBe(200);
    expect((await h.view(h.sam.cookie)).presence).toEqual([]);
    expect((await h.view(h.maya.cookie)).me).toEqual({ presenceShown: false });
  });

  it('only a grown-up can undo their own match; every change is logged and the other grown-ups told', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    const activity: string[] = [];
    h.t.app.services.activity = { ...h.t.app.services.activity!, record: (e: { summary: string }) => void activity.push(e.summary) } as never;
    const people = (await h.setup()).people;
    const [alex, sam, maya] = ['Alex', 'Sam', 'Maya'].map((n) => people.find((p) => p.name === n)!);
    expect(people.map((p) => [p.name, p.locked]).sort()).toEqual([['Alex', undefined], ['Maya', undefined], ['Sam', true]]);
    const put = (list: { id: string; memberId: string | null }[]) => h.t.api('PUT', '/api/smarthome/setup/people', { people: list.map((p) => ({ ...p, included: true })) });
    const matches = () => Object.fromEntries(h.rt.store.things().filter((x) => x.kind === 'person').map((x) => [x.name, x.memberId]));
    const before = matches();

    // Taking Sam's person, unmatching it, or giving Sam another one: none of these for an admin.
    for (const list of [
      [{ id: sam.id, memberId: h.t.admin.id }],
      [{ id: sam.id, memberId: null }],
      [{ id: alex.id, memberId: h.sam.id }],
      [
        { id: maya.id, memberId: null },
        { id: maya.id, memberId: h.sam.id },
      ],
    ]) {
      expect((await put(list)).status, JSON.stringify(list)).toBeGreaterThanOrEqual(400);
      expect(matches()).toEqual(before);
    }
    expect(activity).toEqual([]);

    // A person who is nobody grown-up's can be matched as before, with a line and a notice.
    expect((await put([{ id: maya.id, memberId: null }])).status).toBe(200);
    expect(activity).toEqual(['Alex removed the match between “Maya” in Home Assistant and Maya']);
    // The child it was matched to is told as well.
    expect(send.mock.calls.map((c) => [c[0].title, c[0].memberIds])).toEqual([['Smart home: who is who has changed', [h.sam.id, h.maya.id]]]);

    // Sam undoes their own; then an admin can match it again.
    for (const cookie of [h.maya.cookie, await displayCookie(h.t)]) expect((await as(h.t, cookie, 'DELETE', '/api/smarthome/presence/match')).status).toBeGreaterThanOrEqual(401);
    expect(await h.view(h.sam.cookie)).toMatchObject({ me: { presenceShown: true }, canReleaseMatch: true });
    expect((await h.view(h.maya.cookie)).canReleaseMatch).toBeUndefined();
    send.mockClear();
    expect((await as(h.t, h.sam.cookie, 'DELETE', '/api/smarthome/presence/match')).status).toBe(200);
    expect(matches()).toMatchObject({ Sam: null });
    expect(h.rt.store.presenceShown().has(h.sam.id)).toBe(false);
    expect(send.mock.calls[0][0].memberIds).toEqual([h.t.admin.id]);
    expect((await put([{ id: sam.id, memberId: h.maya.id }])).status).toBe(200);
  });

  it('lets an admin put a match right until the person has chosen whether to show it, and tells them', async () => {
    const h = track(await house({ people: false, done: true }));
    const send = stubNotify(h.t);
    const sam = (await h.setup()).people.find((p) => p.name === 'Sam')!;
    const move = (memberId: string | null) => h.t.api('PUT', '/api/smarthome/setup/people', { people: [{ id: sam.id, memberId, included: true }] });
    const toldOfLast = () => send.mock.calls.at(-1)![0].memberIds!.slice().sort();

    // Picked for the wrong person, and put right.
    expect((await move(h.sam.id)).status).toBe(200);
    expect((await h.setup()).people.find((p) => p.name === 'Sam')!.locked).toBeUndefined();
    expect((await move(h.maya.id)).status).toBe(200);
    expect(toldOfLast()).toEqual([h.sam.id, h.maya.id].sort());

    // Once they have answered, even with "no", it is theirs.
    expect((await move(h.sam.id)).status).toBe(200);
    await as(h.t, h.sam.cookie, 'PUT', '/api/smarthome/presence/me', { shown: false });
    expect((await h.setup()).people.find((p) => p.name === 'Sam')!.locked).toBe(true);
    expect((await move(h.maya.id)).status).toBe(403);
  });

  it('does not let an admin show a person that was last matched to somebody else', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    const maya = (await h.setup()).people.find((p) => p.name === 'Maya')!;
    const move = (memberId: string | null) => h.t.api('PUT', '/api/smarthome/setup/people', { people: [{ id: maya.id, memberId, included: true }] });
    const show = () => h.t.api('PUT', '/api/smarthome/presence/me', { shown: true });
    const shownNames = async () => (await h.view(h.sam.cookie)).presence.map((p) => p.name);
    await as(h.t, h.maya.cookie, 'PUT', '/api/smarthome/presence/me', { shown: false });

    expect((await move(h.t.admin.id)).status).toBe(200);
    expect(send.mock.calls.flatMap((c) => c[0].memberIds)).toContain(h.maya.id);
    expect((await show()).status).toBe(403);
    // Taking the match off and making it again changes nothing.
    expect((await move(null)).status).toBe(200);
    expect((await move(h.t.admin.id)).status).toBe(200);
    expect((await show()).status).toBe(403);
    expect(await shownNames()).not.toContain('Maya');

    // Given back to the person who had it, they can switch it on.
    expect((await move(h.maya.id)).status).toBe(200);
    expect((await as(h.t, h.maya.cookie, 'PUT', '/api/smarthome/presence/me', { shown: true })).status).toBe(200);
    expect(await shownNames()).toContain('Maya');
  });

  /** A house where the admin picks who “Alex” (the admin’s own person) and “Maya” are, at times of the test’s choosing. */
  async function picking() {
    const h = track(await house({ people: false }));
    const people = (await h.setup()).people;
    const idOf = (name: string) => people.find((p) => p.name === name)!.id;
    let minutes = 0;
    h.rt.now = () => new Date(Date.now() + minutes * 60_000);
    return {
      h,
      later: (n: number) => void (minutes += n),
      pick: async (name: string, memberId: string | null) => expect((await h.t.api('PUT', '/api/smarthome/setup/people', { people: [{ id: idOf(name), memberId, included: true }] })).status).toBe(200),
      show: async (cookie = h.t.cookie) => (await as(h.t, cookie, 'PUT', '/api/smarthome/presence/me', { shown: true })).status,
      notTheirs: async (cookie: string, name: string) => (await as(h.t, cookie, 'POST', '/api/smarthome/presence/not-theirs', { id: idOf(name) })).status,
      questions: async (cookie: string) => ((await h.view(cookie)).matchQuestions ?? []).map((q) => [q.name, q.own]),
      settle: (id: string) => h.t.app.db.prepare('UPDATE members SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 8 * 86_400_000).toISOString(), id),
    };
  }

  it('forgets a wrong pick put right within ten minutes, before the person has chosen', async () => {
    const { h, pick, show, later } = await picking();
    stubNotify(h.t);
    await pick('Alex', h.maya.id);
    later(9);
    await pick('Alex', h.t.admin.id);
    expect(await show()).toBe(200);
  });

  it('keeps a match that was not put right at once, until that person says it is not theirs', async () => {
    const { h, pick, show, later, notTheirs, questions } = await picking();
    const send = stubNotify(h.t);
    await pick('Alex', h.maya.id);
    later(11);
    await pick('Alex', h.t.admin.id);
    const refused = await h.t.api('PUT', '/api/smarthome/presence/me', { shown: true });
    expect([refused.status, refused.body.message]).toEqual([403, expect.stringContaining('Maya, or a grown-up who has been in the family for a week or more, can say so')]);
    // Never the person it is matched to now.
    expect(await notTheirs(h.t.cookie, 'Alex')).toBe(403);
    expect(await questions(h.t.cookie)).toEqual([]);
    expect(await questions(h.maya.cookie)).toEqual([['Alex', true]]);
    expect(await notTheirs(await displayCookie(h.t), 'Alex')).toBeGreaterThanOrEqual(401);
    send.mockClear();
    expect(await notTheirs(h.maya.cookie, 'Alex')).toBe(200);
    expect(send.mock.calls.map((c) => c[0].memberIds)).toEqual([[h.t.admin.id]]);
    expect(await questions(h.maya.cookie)).toEqual([]);
    expect(await show()).toBe(200);
  });

  it('lets a grown-up of a week’s standing agree instead, for the match as it is then', async () => {
    const { h, pick, show, later, notTheirs, questions, settle } = await picking();
    stubNotify(h.t);
    await pick('Alex', h.maya.id);
    later(11);
    await pick('Alex', h.t.admin.id);
    // Added today: not yet.
    expect(await questions(h.sam.cookie)).toEqual([]);
    expect(await notTheirs(h.sam.cookie, 'Alex')).toBe(403);
    settle(h.sam.id);
    expect(await questions(h.sam.cookie)).toEqual([['Alex', false]]);
    expect(await notTheirs(h.sam.cookie, 'Alex')).toBe(200);
    expect(await show()).toBe(200);
    // Moved away and back, it is asked afresh.
    later(11);
    await pick('Alex', null);
    await pick('Alex', h.t.admin.id);
    expect(await show()).toBe(403);
  });

  it('still needs the earlier person’s say after somebody new has been matched in between', async () => {
    const { h, pick, show, later, notTheirs } = await picking();
    stubNotify(h.t);
    await pick('Maya', h.maya.id);
    later(11);
    const temp = await h.t.addMember({ name: 'Temp', role: 'adult' });
    await pick('Maya', temp.member.id);
    later(11);
    await pick('Maya', h.t.admin.id);
    expect(await show()).toBe(403);
    // Temp can only speak for themself.
    expect(await notTheirs(temp.cookie, 'Maya')).toBe(200);
    expect(await notTheirs(temp.cookie, 'Maya')).toBe(403);
    expect((await h.t.api('DELETE', `/api/members/${temp.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect(await show()).toBe(403);
  });

  it('can have matches made before the update corrected, unless the person has switched it on', async () => {
    const h = track(await house({ people: false }));
    const things = h.rt.store.things().filter((x) => x.kind === 'person');
    for (const t of things) h.rt.store.updateThing(t.id, { memberId: ({ Sam: h.sam.id, Maya: h.maya.id } as Record<string, string>)[t.name] ?? null, included: true });
    const adult = await h.t.addMember({ name: 'Kim', role: 'adult' });
    h.rt.store.updateThing(things.find((t) => t.name === 'Alex')!.id, { memberId: adult.member.id });
    h.rt.store.setPresenceShown(adult.member.id, true);
    h.t.app.db.exec("DELETE FROM smarthome_kv WHERE key = 'openMatches'; DELETE FROM _migrations WHERE id = 'smarthome-005-open-matches';");
    runMigrations(h.t.app.db, smarthomeMigrations);
    const locked = (await h.setup()).people.map((p) => [p.name, p.locked ?? false]);
    expect(Object.fromEntries(locked)).toMatchObject({ Sam: false, Maya: false, Alex: true });
    const sam = things.find((t) => t.name === 'Sam')!;
    expect((await h.t.api('PUT', '/api/smarthome/setup/people', { people: [{ id: sam.id, memberId: null, included: true }] })).status).toBe(200);
  });

  it('offers “This isn’t me” for a person that has been left out', async () => {
    const h = track(await house());
    const sam = (await h.setup()).people.find((p) => p.name === 'Sam')!;
    expect((await h.t.api('PUT', '/api/smarthome/setup/people', { people: [{ id: sam.id, memberId: h.sam.id, included: false }] })).status).toBe(200);
    expect(await h.view(h.sam.cookie)).toMatchObject({ canReleaseMatch: true });
    expect((await as(h.t, h.sam.cookie, 'DELETE', '/api/smarthome/presence/match')).status).toBe(200);
  });

  it('keeps a former grown-up’s match, and everyone’s through a fresh set-up', async () => {
    const h = track(await house({ done: true }));
    const sam = (await h.setup()).people.find((p) => p.name === 'Sam')!;
    const move = (id: string, memberId: string | null) => h.t.api('PUT', '/api/smarthome/setup/people', { people: [{ id, memberId, included: true }] });
    expect((await h.t.api('PATCH', `/api/members/${h.sam.id}`, { role: 'child', parentPin: TEST_PIN })).status).toBe(200);
    expect((await move(sam.id, h.t.admin.id)).status).toBe(403);

    expect((await h.t.api('POST', '/api/smarthome/setup/reset', { parentPin: TEST_PIN })).status).toBe(200);
    const again = (await h.setup()).people.find((p) => p.name === 'Sam')!;
    expect(again).toMatchObject({ memberId: h.sam.id, shared: false, locked: true });
    expect((await move(again.id, h.t.admin.id)).status).toBe(403);

    // Removed from the family, there is nobody left to ask.
    expect((await h.t.api('DELETE', `/api/members/${h.sam.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect((await move(again.id, h.t.admin.id)).status).toBe(200);
  });

  it('a household matched by name by an earlier version shows nobody until they switch it on', async () => {
    const h = track(await house({ people: false, done: true }));
    // What 0.8.4 did at first sync: match by name, with nobody choosing.
    const ids: Record<string, string> = { Alex: h.t.admin.id, Sam: h.sam.id, Maya: h.maya.id };
    for (const t of h.rt.store.things().filter((x) => x.kind === 'person')) h.rt.store.updateThing(t.id, { memberId: ids[t.name] ?? null, included: true });
    for (const cookie of [h.t.cookie, h.sam.cookie, h.maya.cookie]) expect((await h.view(cookie)).presence).toEqual([]);
    // The rest of the set-up is untouched.
    expect((await h.view()).lights.length).toBeGreaterThan(5);
    expect(h.rt.store.things().filter((t) => t.kind === 'person').every((t) => t.memberId)).toBe(true);
  });
});

describe('locks, alarms and who is home are for grown-ups', () => {
  const GROWN_UP_WORDS = /Front door lock|House alarm|Nobody is home|Everyone is home|is home|School/;

  it('are never sent to a child or a wall display, in the dashboard, the summary or search', async () => {
    const h = track(await house());
    const display = await displayCookie(h.t);
    for (const cookie of [h.maya.cookie, display]) {
      const view = await h.view(cookie);
      expect(view.presence).toEqual([]);
      expect(view.openings.map((o) => o.kind).filter((k) => k === 'lock' || k === 'alarm')).toEqual([]);
      // Doors and windows themselves are still there.
      expect(view.openings.map((o) => o.name)).toEqual(['Kitchen window', 'Back door', 'Bedroom window', 'Front door', 'Garage door']);
      const summary = (await as<SmartHomeSummary>(h.t, cookie, 'GET', '/api/smarthome/summary')).body;
      expect(summary).toMatchObject({ home: [], away: [] });
      expect(summary.headline).toBe('using 412 W · Kitchen window open');
      expect(JSON.stringify(view) + JSON.stringify(summary)).not.toMatch(GROWN_UP_WORDS);
    }
    // A child's search finds the doors but not the lock or the alarm.
    const hits = async (cookie: string, q: string) => (await as<{ hits: { title: string }[] }>(h.t, cookie, 'GET', `/api/search?q=${encodeURIComponent(q)}`)).body.hits.map((x) => x.title);
    expect(await hits(h.maya.cookie, 'front door')).toEqual(['Front door']);
    expect(await hits(h.maya.cookie, 'alarm')).toEqual([]);
    expect(await hits(h.t.cookie, 'front door')).toEqual(expect.arrayContaining(['Front door', 'Front door lock']));

    // A child keeps their own "show whether I'm home" switch.
    expect((await h.view(h.maya.cookie)).me).toEqual({ presenceShown: true });
  });

  it('grown-ups still see everything', async () => {
    const h = track(await house());
    for (const cookie of [h.t.cookie, h.sam.cookie]) {
      const view = await h.view(cookie);
      expect(view.presence.map((p) => p.name)).toEqual(['Alex', 'Maya', 'Sam']);
      expect(view.openings.map((o) => o.name)).toEqual(expect.arrayContaining(['Front door lock', 'House alarm']));
      const summary = (await as<SmartHomeSummary>(h.t, cookie, 'GET', '/api/smarthome/summary')).body;
      expect(summary.headline).toBe('Alex is home · using 412 W · Kitchen window open');
    }
    // "Nobody is home" is for grown-ups only.
    h.ha.set('person.alex', 'not_home');
    await h.settled('person.alex', 'not_home');
    expect((await h.t.api<SmartHomeSummary>('GET', '/api/smarthome/summary')).body.headline).toMatch(/^Nobody is home/);
    expect((await as<SmartHomeSummary>(h.t, h.maya.cookie, 'GET', '/api/smarthome/summary')).body.headline).not.toMatch(/home/i);
  });

  it('sends door and lock alerts to grown-ups only, even when a child was picked', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    await h.t.api('PUT', '/api/smarthome/setup/alerts', { leftOpenMinutes: null, memberIds: [h.maya.id], everyoneLeft: false, bedtimeCheck: true, bedtimeTime: '22:30' });
    h.rt.now = () => new Date('2026-12-07T22:31:00.000Z');
    await h.rt.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect([...send.mock.calls[0][0].memberIds!].sort()).toEqual([h.t.admin.id, h.sam.id].sort());
  });
});

describe('alert episodes', () => {
  const alerts = (h: House, patch: Record<string, unknown>) =>
    h.t.api('PUT', '/api/smarthome/setup/alerts', { leftOpenMinutes: null, memberIds: [], everyoneLeft: false, bedtimeCheck: false, bedtimeTime: '22:30', ...patch });

  it('"everyone is out" is said once per departure: moving between zones or dropping out is not a new one', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    await alerts(h, { everyoneLeft: true });
    let skew = 0;
    h.rt.now = () => new Date(Date.now() + skew);
    h.ha.set('person.alex', 'not_home');
    await h.settled('person.alex', 'not_home');
    await h.rt.idle();
    skew = 5 * 60_000;
    await h.rt.tick();
    expect(send).toHaveBeenCalledTimes(1);
    // Sam arrives at work (a new zone, a new last_changed), Alex's phone drops out and comes back.
    h.ha.set('person.sam', 'Work');
    await h.settled('person.sam', 'Work');
    h.ha.set('person.alex', 'unavailable');
    await h.settled('person.alex', 'unavailable');
    await h.rt.idle();
    await h.rt.tick();
    h.ha.set('person.alex', 'not_home');
    await h.settled('person.alex', 'not_home');
    await h.rt.idle();
    skew = 15 * 60_000;
    await h.rt.tick();
    expect(send).toHaveBeenCalledTimes(1);
    // Someone comes home and everyone leaves again: that is a new departure.
    h.ha.set('person.maya', 'home');
    await h.settled('person.maya', 'home');
    await h.rt.idle();
    await h.rt.tick();
    h.ha.set('person.maya', 'School');
    await h.settled('person.maya', 'School');
    await h.rt.idle();
    skew = 30 * 60_000;
    await h.rt.tick();
    expect(send).toHaveBeenCalledTimes(2);
    expect(new Set(send.mock.calls.map((c) => c[0].dedupeKey)).size).toBe(2);
    // Never to the child unless chosen.
    for (const [input] of send.mock.calls) expect(input.memberIds).not.toContain(h.maya.id);
  });

  it('"left open" counts from when Homewick first saw it open, through a sensor dropping out', async () => {
    const h = track(await house());
    const send = stubNotify(h.t);
    await alerts(h, { leftOpenMinutes: 20 });
    const opened = Date.parse(h.ha.get('binary_sensor.kitchen_window')!.last_changed);
    h.rt.now = () => new Date(opened + 5 * 60_000);
    await h.rt.tick();
    // The sensor drops out and comes back still open (Home Assistant gives it a new last_changed).
    h.ha.set('binary_sensor.kitchen_window', 'unavailable');
    await h.settled('binary_sensor.kitchen_window', 'unavailable');
    await h.rt.idle();
    h.ha.set('binary_sensor.kitchen_window', 'on');
    await h.settled('binary_sensor.kitchen_window', 'on');
    await h.rt.idle();
    h.rt.now = () => new Date(opened + 21 * 60_000);
    await h.rt.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].body).toBe('It has been open for 21 minutes.');
    // The dashboard says the same "since".
    const window = (await h.view()).openings.find((o) => o.name === 'Kitchen window')!;
    expect(window.since).toBe(new Date(opened).toISOString());
    h.rt.now = () => new Date(opened + 90 * 60_000);
    await h.rt.tick();
    expect(send).toHaveBeenCalledTimes(1);
    // Default recipients: the grown-ups, by name.
    expect([...send.mock.calls[0][0].memberIds!].sort()).toEqual([h.t.admin.id, h.sam.id].sort());
  });
});

describe('when Home Assistant misbehaves', () => {
  it('a refused token is retried every twenty minutes, and commands say why they fail', async () => {
    const h = track(await house({ connect: false }));
    let revoked = false;
    h.rt.seams.fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => (revoked ? new Response('401: Unauthorized', { status: 401 }) : fetch(url, init))) as typeof fetch;
    h.rt.seams.badTokenRetryMs = 400;
    await h.t.api('PUT', '/api/smarthome/connection', { url: h.ha.url, token: TOKEN });
    await h.t.api('POST', '/api/smarthome/setup/done');
    const light = await h.id('Kitchen spotlights');
    revoked = true;
    const first = await as(h.t, h.sam.cookie, 'POST', `/api/smarthome/lights/${light}`, { on: true });
    expect(first.status).toBe(503);
    expect(h.rt.client!.linkState).toBe('bad_token');
    const second = await as(h.t, h.sam.cookie, 'POST', `/api/smarthome/lights/${light}`, { on: true });
    expect(second.status).toBe(503);
    expect(second.body.error).toBe('bad_token');
    expect(second.body.message).toMatch(/access token/);
    expect((await h.t.api<SmartHomeStatus>('GET', '/api/smarthome/status')).body.problem).toMatch(/twenty minutes/);
    // Quiet until the retry is due…
    const attempts = h.rt.client!.socketAttempts;
    await new Promise((r) => setTimeout(r, 150));
    expect(h.rt.client!.socketAttempts).toBe(attempts);
    // …and then back on its own once the token works again.
    revoked = false;
    await waitFor(() => Boolean(h.rt.client?.connected), 'recovered after the retry', 3_000);
    expect((await as(h.t, h.sam.cookie, 'POST', `/api/smarthome/lights/${light}`, { on: true })).status).toBe(200);
  });

  it('a 403 (a proxy in the way) is "not reachable", not a bad token', async () => {
    const ha = await startFakeHomeAssistant({ token: TOKEN });
    try {
      ha.answerRestWith(403);
      expect(await testHaConnection(ha.url, TOKEN)).toEqual({ ok: false, failure: 'unreachable' });
      const client = new HaClient({ url: ha.url, token: TOKEN, socketFactory: null, pollMs: 50 });
      try {
        client.start();
        await waitFor(() => client.linkState === 'unreachable', 'unreachable');
        ha.answerRestWith(null);
        await waitFor(() => client.connected, 'recovered by itself');
      } finally {
        client.stop();
      }
    } finally {
      await ha.stop();
    }
  });

  it('a slow device: "Confirmation pending" (never success), then confirmed from the real state', async () => {
    const h = track(await house({ connect: false }));
    h.rt.seams.requestTimeoutMs = 250;
    h.rt.seams.confirmRefreshMs = 100;
    await h.t.api('PUT', '/api/smarthome/connection', { url: h.ha.url, token: TOKEN });
    await h.t.api('POST', '/api/smarthome/setup/done');
    // Home Assistant is waiting for the devices, which have not changed yet.
    h.ha.slowServices(1_000);
    h.ha.ignoreServices(true);
    const res = await h.t.api('POST', '/api/smarthome/lights/all-off', {});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, changed: 3, confirmed: false, outcome: 'pending' });
    const id = res.body.commandId as string;
    expect((await h.t.api('GET', `/api/smarthome/commands/${id}`)).body).toMatchObject({ id, outcome: 'pending', settledAt: null });
    // Everyone sees it is pending on the lights themselves; only the sender can follow the command.
    expect((await h.view(h.sam.cookie)).lights.find((l) => l.name === 'Kitchen spotlights')?.confirmation).toBe('pending');
    expect((await as(h.t, h.sam.cookie, 'GET', `/api/smarthome/commands/${id}`)).status).toBe(404);
    // The lights do go off: Homewick sees it and settles on "confirmed".
    for (const light of ['light.kitchen_spotlights', 'light.living_room_ceiling', 'light.mayas_bedroom']) if (h.ha.get(light)?.state === 'on') h.ha.set(light, 'off');
    await waitFor(async () => (await h.t.api('GET', `/api/smarthome/commands/${id}`)).body.outcome === 'confirmed', 'confirmed');
    expect((await h.view()).lights.find((l) => l.name === 'Kitchen spotlights')?.confirmation).toBeNull();
  });

  it('a command still pending when Homewick restarts comes back as “couldn’t confirm”, and is not sent again', async () => {
    const h = track(await house({ connect: false }));
    h.rt.seams.requestTimeoutMs = 250;
    h.rt.seams.confirmRefreshMs = 100;
    await h.t.api('PUT', '/api/smarthome/connection', { url: h.ha.url, token: TOKEN });
    await h.t.api('POST', '/api/smarthome/setup/done');
    h.ha.slowServices(1_000);
    h.ha.ignoreServices(true);
    const light = await h.id('Kitchen spotlights');
    const res = await h.t.api('POST', `/api/smarthome/lights/${light}`, { on: false });
    expect(res.body).toMatchObject({ outcome: 'pending' });
    const id = res.body.commandId as string;
    // A small note of it is kept in the database (no secrets: what, which device, who asked).
    const saved = () => {
      const row = h.t.app.db.prepare("SELECT value FROM smarthome_kv WHERE key = 'pendingCommands'").get() as { value: string } | undefined;
      return row ? (JSON.parse(row.value) as SavedCommand[]) : [];
    };
    expect(saved()).toMatchObject([{ id, expect: [{ thingId: light, entityId: 'light.kitchen_spotlights', name: 'Kitchen spotlights', what: 'turn off' }] }]);
    expect(JSON.stringify(saved())).not.toContain(TOKEN);

    // Homewick stops before it is confirmed, and starts again: a new tracker reads the note back.
    const calls = h.ha.calls.length;
    h.rt.commands.close();
    h.rt.commands = createTracker({
      now: () => Date.now(),
      state: (entityId) => h.rt.client?.states.get(entityId) ?? null,
      connected: () => Boolean(h.rt.client?.connected),
      refresh: async () => false,
      changed: () => undefined,
      windowMs: () => h.rt.seams.confirmWindowMs,
      refreshMs: () => h.rt.seams.confirmRefreshMs,
      loadPending: () => h.rt.store.kv<SavedCommand[]>('pendingCommands', () => []),
      savePending: (list) => (list.length ? h.rt.store.setKv('pendingCommands', list) : h.rt.store.removeKv('pendingCommands')),
    });
    const after = (await h.t.api('GET', `/api/smarthome/commands/${id}`)).body;
    expect(after).toMatchObject({ id, outcome: 'unknown', message: 'Homewick restarted before it could confirm whether Kitchen spotlights did turn off. Check it before trying again.' });
    expect(after.settledAt).not.toBeNull();
    expect((await h.view()).lights.find((l) => l.id === light)?.confirmation).toBe('unknown');
    // Only the person who sent it can follow it, as before; the note is cleared; nothing was sent again.
    expect((await as(h.t, h.sam.cookie, 'GET', `/api/smarthome/commands/${id}`)).status).toBe(404);
    expect(saved()).toEqual([]);
    expect(h.ha.calls.length).toBe(calls);
  });

  it('a slow device that never changes is "unsuccessful"; one that goes quiet is "unknown" — and neither is sent again', async () => {
    const h = track(await house({ connect: false }));
    h.rt.seams.requestTimeoutMs = 200;
    h.rt.seams.confirmRefreshMs = 100;
    h.rt.seams.confirmWindowMs = 700;
    await h.t.api('PUT', '/api/smarthome/connection', { url: h.ha.url, token: TOKEN });
    await h.t.api('POST', '/api/smarthome/setup/done');
    h.ha.slowServices(600);
    h.ha.ignoreServices(true);
    const zone = await h.id('Living room');
    const heat = await h.t.api('POST', `/api/smarthome/heating/${zone}`, { target: 22.5 });
    expect(heat.body).toMatchObject({ outcome: 'pending', confirmed: false });
    await waitFor(async () => (await h.t.api('GET', `/api/smarthome/commands/${heat.body.commandId}`)).body.outcome !== 'pending', 'settled', 4_000);
    const settled = (await h.t.api('GET', `/api/smarthome/commands/${heat.body.commandId}`)).body;
    expect(settled).toMatchObject({ outcome: 'unsuccessful', message: 'Living room did not change to 22.5°.' });
    expect((await h.view()).heating.find((z) => z.id === zone)?.confirmation).toBe('unsuccessful');
    expect(h.ha.calls.filter((c) => c.domain === 'climate')).toHaveLength(1);

    const light = await h.id('Hallway light');
    const on = await h.t.api('POST', `/api/smarthome/lights/${light}`, { on: true });
    expect(on.body.outcome).toBe('pending');
    h.ha.set('light.hallway', 'unavailable');
    await waitFor(async () => (await h.t.api('GET', `/api/smarthome/commands/${on.body.commandId}`)).body.outcome !== 'pending', 'settled', 4_000);
    expect((await h.t.api('GET', `/api/smarthome/commands/${on.body.commandId}`)).body).toMatchObject({ outcome: 'unknown' });
    expect(h.ha.calls.filter((c) => c.domain === 'light')).toHaveLength(1);
  });

  it('something the device does not support: says so plainly', async () => {
    const h = track(await house());
    h.ha.failServices(400);
    const res = await h.t.api('POST', `/api/smarthome/lights/${await h.id('Kitchen spotlights')}`, { on: false });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('That device does not support this');
  });

  it('an https certificate this computer does not trust is named as the problem, never accepted', async () => {
    const server = https.createServer({ key: FAKE_TLS_KEY, cert: FAKE_TLS_CERT }, (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'API running.' }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect(await testHaConnection(url, TOKEN)).toEqual({ ok: false, failure: 'untrusted_certificate' });
      const h = track(await house({ connect: false }));
      const res = await h.t.api('POST', '/api/smarthome/connection/test', { url, token: TOKEN });
      expect(res.body).toMatchObject({ ok: false });
      expect(res.body.message).toMatch(/certificate is not one this computer trusts.*http address.*NODE_EXTRA_CA_CERTS/);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('a boost is put back even if its room was hidden meanwhile — once: heating is never sent again automatically', async () => {
    const h = track(await house());
    const sent = stubNotify(h.t);
    let skew = 0;
    h.rt.now = () => new Date(Date.now() + skew);
    const living = await h.id('Living room');
    expect((await h.t.api('POST', `/api/smarthome/heating/${living}`, { boost: true })).status).toBe(200);
    await waitFor(() => h.rt.client?.states.get('climate.living_room')?.attributes.preset_mode === 'boost', 'boost');
    const room = (await h.setup()).rooms.find((r) => r.name === 'Living room')!;
    await h.t.api('PATCH', `/api/smarthome/rooms/${room.id}`, { hidden: true });
    // An hour on, Home Assistant refuses the attempt. Homewick remembers it, but does not send it again.
    skew = 61 * 60_000;
    h.ha.failServices(500);
    await h.rt.tick();
    expect(Object.keys(h.rt.boosts())).toEqual([living]);
    h.ha.failServices(null);
    await h.rt.tick();
    await h.rt.tick();
    const reverts = () => h.ha.calls.filter((c) => c.data.preset_mode === 'none').length;
    expect(reverts()).toBe(1);
    expect(h.ha.get('climate.living_room')?.attributes.preset_mode).toBe('boost');
    // After a few minutes Homewick stops waiting and asks the grown-ups to check the heating themselves.
    skew = 67 * 60_000;
    await h.rt.tick();
    await h.rt.idle();
    expect(h.rt.boosts()).toEqual({});
    expect(reverts()).toBe(1);
    const told = sent.mock.calls.map((c) => c[0]).find((n) => n.title === 'Living room may still be boosting');
    expect(told?.memberIds?.sort()).toEqual([h.t.admin.id, h.sam.id].sort());
    // Had it gone through, the record would simply be gone.
    await h.t.api('PATCH', `/api/smarthome/rooms/${room.id}`, { hidden: false });
    skew = 0;
    await h.t.api('POST', `/api/smarthome/heating/${living}`, { boost: true });
    await waitFor(() => h.rt.client?.states.get('climate.living_room')?.attributes.preset_mode === 'boost', 'boost');
    skew = 61 * 60_000;
    await h.rt.tick();
    expect(h.ha.get('climate.living_room')?.attributes.preset_mode).toBe('none');
    expect(h.rt.boosts()).toEqual({});
    // A boost Home Assistant already ended by itself is simply forgotten, with no call.
    await h.t.api('PATCH', `/api/smarthome/rooms/${room.id}`, { hidden: false });
    skew = 0;
    await h.t.api('POST', `/api/smarthome/heating/${living}`, { boost: true });
    await waitFor(() => h.rt.client?.states.get('climate.living_room')?.attributes.preset_mode === 'boost', 'boost again');
    h.ha.set('climate.living_room', 'heat', { preset_mode: 'none' });
    await waitFor(() => h.rt.client?.states.get('climate.living_room')?.attributes.preset_mode === 'none', 'ended by itself');
    const calls = h.ha.calls.length;
    skew = 61 * 60_000;
    await h.rt.tick();
    expect(h.rt.boosts()).toEqual({});
    expect(h.ha.calls.length).toBe(calls);
  });
});

/** A WebSocket stand-in that speaks just enough of Home Assistant's protocol, driven by fake timers. */
class FakeSocket implements SocketLike {
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  closed = false;
  constructor(private readonly dropAfterSignIn: () => boolean) {
    queueMicrotask(() => this.deliver({ type: 'auth_required' }));
  }
  private deliver(msg: unknown) {
    if (!this.closed) this.onmessage?.({ data: JSON.stringify(msg) });
  }
  send(data: string) {
    const msg = JSON.parse(data) as { id?: number; type: string };
    queueMicrotask(() => {
      if (msg.type === 'auth') return this.deliver({ type: 'auth_ok' });
      this.deliver({ id: msg.id, type: 'result', success: true, result: msg.type === 'subscribe_events' ? null : [] });
      if (msg.type === 'get_states' && this.dropAfterSignIn()) queueMicrotask(() => this.drop());
    });
  }
  drop() {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.({});
  }
  close() {
    this.closed = true;
  }
}

describe('Home Assistant client timings (production values, fake clock)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('backs off properly when Home Assistant signs in and drops straight away; starts again only after a minute of calm', async () => {
    vi.useFakeTimers();
    let flaky = true;
    const sockets: { at: number; socket: FakeSocket }[] = [];
    const fetchImpl = (async (url: string | URL | Request) => new Response(String(url).endsWith('/api/states') ? '[]' : '{}', { status: 200 })) as typeof fetch;
    const client = new HaClient({
      url: 'http://ha.test:8123',
      token: TOKEN,
      fetchImpl,
      socketFactory: () => {
        const socket = new FakeSocket(() => flaky);
        sockets.push({ at: Date.now(), socket });
        return socket;
      },
    });
    const started = Date.now();
    client.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const gaps = sockets.slice(1).map((s, i) => s.at - sockets[i].at);
    // Not about once a second for ever: 1 s, 2 s, 5 s, 10 s, 30 s, then a minute at a time.
    expect(gaps.slice(0, 7)).toEqual([...DEFAULT_BACKOFF, 60_000]);
    expect(sockets.length).toBeLessThan(20);
    expect(sockets[0].at).toBe(started);

    // Home Assistant settles: a connection that stays up for a minute earns a quick retry next time.
    flaky = false;
    const before = sockets.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets.length).toBe(before + 1);
    expect(client.live).toBe(true);
    await vi.advanceTimersByTimeAsync(61_000);
    const steady = sockets.at(-1)!;
    steady.socket.drop();
    const droppedAt = Date.now();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets.length).toBe(before + 2);
    expect(sockets.at(-1)!.at - droppedAt).toBe(1_000);
    client.stop();
  });

  it('a refused token: one try every twenty minutes, nothing in between', async () => {
    vi.useFakeTimers();
    let requests = 0;
    const fetchImpl = (async () => {
      requests++;
      return new Response('401: Unauthorized', { status: 401 });
    }) as unknown as typeof fetch;
    const client = new HaClient({ url: 'http://ha.test:8123', token: TOKEN, fetchImpl, socketFactory: null });
    client.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(client.linkState).toBe('bad_token');
    const after = requests;
    await vi.advanceTimersByTimeAsync(19 * 60_000);
    expect(requests).toBe(after);
    await vi.advanceTimersByTimeAsync(60_000 + 100);
    expect(requests).toBe(after + 1);
    expect(client.linkState).toBe('bad_token');
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(requests).toBe(after + 2);
    client.stop();
  });

  it('a failing status handler (a database hiccup) never breaks the connection or escapes', async () => {
    vi.useFakeTimers();
    const logged: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => new Response(String(url).endsWith('/api/states') ? '[]' : '{}', { status: 200 })) as typeof fetch;
    const sockets: FakeSocket[] = [];
    const client = new HaClient({
      url: 'http://ha.test:8123',
      token: TOKEN,
      fetchImpl,
      socketFactory: () => {
        const s = new FakeSocket(() => false);
        sockets.push(s);
        return s;
      },
      onStatus: () => {
        throw new Error('SQLITE_BUSY');
      },
      onChange: () => {
        throw new Error('SQLITE_BUSY');
      },
      log: (m) => logged.push(m),
    });
    client.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(client.live).toBe(true);
    expect(sockets.length).toBe(1);
    sockets[0].drop(); // the close handler reports the drop too
    await vi.advanceTimersByTimeAsync(2_000);
    expect(client.live).toBe(true);
    expect(logged.some((m) => m.includes('could not record a status change'))).toBe(true);
    client.stop();
  });
});

describe('appliance state words', () => {
  it('only known running words start a cycle; unknown words neither start nor end one', () => {
    const MIN = 60_000;
    const c: CycleTiming = { mode: 'state', startWatts: 10, startMinutes: 2, stopWatts: 5, stopMinutes: 4, nudgeMinutes: null, doorId: null };
    expect(readStateWord('on')).toBeNull(); // Miele: switched on, not running
    expect(readStateWord('programmed')).toBeNull();
    expect(readStateWord('error')).toBeNull(); // Home Connect
    expect(readStateWord('In use')).toBe('running');
    expect(readStateWord('run')).toBe('running');
    expect(readStateWord('on', { binary: true })).toBe('running');
    const s = initialCycle();
    expect(observeStateWord(s, c, 'on', 0)).toEqual([]);
    expect(observeStateWord(s, c, 'in_use', MIN).map((e) => e.type)).toEqual(['started']);
    expect(observeStateWord(s, c, 'error', 2 * MIN)).toEqual([]); // not "finished"
    expect(observeStateWord(s, c, 'programmed', 3 * MIN)).toEqual([]);
    expect(shownState(s)).toBe('running');
    expect(observeStateWord(s, c, 'end_programmed', 40 * MIN).map((e) => e.type)).toEqual(['finished']);
    // With the admin's own ticks, those states mean running and anything else (but a pause) means not.
    const ticked = { ...c, runningStates: ['Main wash', 'rinse_hold'] };
    const t = initialCycle();
    expect(observeStateWord(t, ticked, 'main wash', 0).map((e) => e.type)).toEqual(['started']);
    expect(observeStateWord(t, ticked, 'paused', MIN)).toEqual([]);
    expect(observeStateWord(t, ticked, 'unavailable', 2 * MIN)).toEqual([]);
    expect(observeStateWord(t, ticked, 'rinse_hold', 3 * MIN)).toEqual([]);
    expect(observeStateWord(t, ticked, 'standby_mode', 30 * MIN).map((e) => e.type)).toEqual(['finished']);
  });

  it('offers the sensor’s own states in the appliance editor and saves the ticks', async () => {
    const h = track(await house());
    const setup = await h.setup();
    const status = setup.applianceSensors.state.find((c) => c.name === 'Dishwasher status')!;
    expect(status.states).toEqual(['off', 'running', 'drying', 'finished']);
    const dishwasher = setup.appliances.find((a) => a.kind === 'dishwasher')!;
    expect(dishwasher.runningStates).toEqual([]);
    const saved = await h.t.api<SmartApplianceConfig>('PATCH', `/api/smarthome/appliances/${dishwasher.id}`, { runningStates: ['running', 'drying', 'running'] });
    expect(saved.body.runningStates).toEqual(['running', 'drying']);
    const send = stubNotify(h.t);
    h.ha.set('sensor.dishwasher_status', 'running');
    await h.settled('sensor.dishwasher_status', 'running');
    h.ha.set('sensor.dishwasher_status', 'drying');
    await h.settled('sensor.dishwasher_status', 'drying');
    expect((await h.view()).appliances.find((a) => a.id === dishwasher.id)?.state).toBe('running');
    h.ha.set('sensor.dishwasher_status', 'off');
    await h.settled('sensor.dishwasher_status', 'off');
    await h.rt.idle();
    expect(send.mock.calls.map((c) => c[0].title)).toEqual(['The dishwasher has finished 🍽️']);
  });
});

/* ─────────────────────── Production safeguards ─────────────────────── */

/** `as`, with extra headers (a step-up token). */
async function asWith<T = any>(t: TestApp, cookie: string, headers: Record<string, string>, method: Method, url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie, ...headers }, ...(body !== undefined ? { payload: body as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

describe('allow-lists for children and wall displays', () => {
  it('only grown-ups choose; a child only ever uses what was chosen for them', async () => {
    const h = track(await house());
    const hall = await h.id('Hallway light');
    const kitchen = await h.id('Kitchen spotlights');
    const kd = await newDisplay(h.t);
    // Who may choose: admins and adults; never a child, a display, or someone signed out.
    expect((await as(h.t, h.sam.cookie, 'PUT', `/api/smarthome/access/members/${h.maya.id}`, { thingIds: [hall] })).status).toBe(200);
    expect((await as(h.t, h.maya.cookie, 'PUT', `/api/smarthome/access/members/${h.maya.id}`, { thingIds: [kitchen] })).status).toBe(403);
    expect((await as(h.t, kd.cookie, 'PUT', `/api/smarthome/access/displays/${kd.id}`, { thingIds: [kitchen] })).status).toBe(403);
    expect((await h.t.app.inject({ method: 'PUT', url: `/api/smarthome/access/members/${h.maya.id}`, payload: { thingIds: [kitchen] } })).statusCode).toBe(401);
    expect((await as(h.t, h.maya.cookie, 'GET', '/api/smarthome/access')).status).toBe(403);
    expect((await as(h.t, kd.cookie, 'GET', '/api/smarthome/access')).status).toBe(403);
    // Lists are for children and displays only; a grown-up already has everything.
    expect((await h.t.api('PUT', `/api/smarthome/access/members/${h.sam.id}`, { thingIds: [hall] })).status).toBe(400);

    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/lights/${hall}`, { on: true })).status).toBe(200);
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/lights/${kitchen}`, { on: false })).status).toBe(404);
    const view = await h.view(h.maya.cookie);
    expect(view.lights.find((l) => l.id === hall)?.canControl).toBe(true);
    expect(view.lights.find((l) => l.id === kitchen)?.canControl).toBe(false);
    // "All off" only touches her own lights.
    h.ha.calls.length = 0;
    await as(h.t, h.maya.cookie, 'POST', '/api/smarthome/lights/all-off', {});
    expect(h.ha.calls.map((c) => c.data.entity_id)).toEqual(['light.hallway']);
    expect(h.ha.get('light.kitchen_spotlights')?.state).toBe('on');

    // The access page lists every child and display, and what can be offered to each.
    const access = (await as(h.t, h.sam.cookie, 'GET', '/api/smarthome/access')).body;
    expect(access.children).toEqual([{ memberId: h.maya.id, name: 'Maya', thingIds: [hall] }]);
    expect(access.displays).toEqual([{ displayId: kd.id, name: 'Kitchen', thingIds: [] }]);
    const choice = (name: string) => access.choices.find((c: { name: string }) => c.name === name);
    expect(choice('Living room')).toMatchObject({ kind: 'heating', forChildren: true, forDisplays: false });
    expect(choice('Movie night')).toMatchObject({ kind: 'scene', forChildren: true, forDisplays: true });
    expect(choice('TV plug')).toBeUndefined();
    // A display can never be given heating.
    expect((await h.t.api('PUT', `/api/smarthome/access/displays/${kd.id}`, { thingIds: [await h.id('Living room')] })).status).toBe(400);
    expect((await h.t.api('PUT', '/api/smarthome/access/displays/nope', { thingIds: [] })).status).toBe(404);
  });

  it('heating for a child needs both the household permission and the zone on their list', async () => {
    const h = track(await house());
    const zone = await h.id('Living room');
    await h.t.api('PUT', '/api/smarthome/access/permissions', { children: 'lights_heating', display: 'view' });
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/heating/${zone}`, { target: 20 })).status).toBe(404);
    await allowChild(h, h.maya.id, ['Living room']);
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/heating/${zone}`, { target: 20 })).status).toBe(200);
    expect((await as(h.t, h.sam.cookie, 'PUT', '/api/smarthome/access/permissions', { children: 'lights', display: 'view' })).status).toBe(200);
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/heating/${zone}`, { target: 20 })).status).toBe(403);
    expect((await as(h.t, h.maya.cookie, 'PUT', '/api/smarthome/access/permissions', { children: 'lights_heating', display: 'view' })).status).toBe(403);
  });

  it('a child removed from the family loses their list; a deleted display link is no longer offered', async () => {
    const h = track(await house());
    await allowChild(h, h.maya.id, ['Hallway light']);
    const kd = await newDisplay(h.t);
    await allowDisplay(h, kd.id, ['Hallway light']);
    expect((await h.t.api('DELETE', `/api/members/${h.maya.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect(h.rt.store.allowList(`member:${h.maya.id}`).size).toBe(0);
    await h.t.api('DELETE', `/api/auth/display-links/${kd.id}`, { parentPin: TEST_PIN });
    const access = (await h.t.api('GET', '/api/smarthome/access')).body;
    expect(access.children).toEqual([]);
    expect(access.displays).toEqual([]);
  });

  it('on a wall display, ordinary lights need nothing more; a scene needs a PIN from someone allowed to use it', async () => {
    const h = track(await house());
    const kd = await newDisplay(h.t);
    await h.t.api('PUT', '/api/smarthome/access/permissions', { children: 'lights', display: 'lights_scenes' });
    await allowDisplay(h, kd.id, ['Hallway light', 'Movie night']);
    const hall = await h.id('Hallway light');
    const movie = await h.id('Movie night');
    expect((await as(h.t, kd.cookie, 'POST', `/api/smarthome/lights/${hall}`, { on: true })).status).toBe(200);
    const bare = await as(h.t, kd.cookie, 'POST', `/api/smarthome/scenes/${movie}/activate`, {});
    expect(bare.status).toBe(403);
    expect(bare.body.error).toBe('step_up_required');
    expect(h.ha.calls.some((c) => c.domain === 'scene')).toBe(false);
    // A child with a PIN, but whose own list does not include the scene: refused.
    const finn = await h.t.addMember({ name: 'Finn', role: 'child', pin: '7351' });
    const childToken = await h.t.stepUp(kd.cookie, finn.member.id, '7351');
    expect((await asWith(h.t, kd.cookie, childToken, 'POST', `/api/smarthome/scenes/${movie}/activate`, {})).status).toBe(403);
    // A grown-up: done, and the log says who.
    const spy = vi.spyOn(h.t.app.services.activity!, 'record');
    const samToken = await h.t.stepUp(kd.cookie, h.sam.id);
    expect((await asWith(h.t, kd.cookie, samToken, 'POST', `/api/smarthome/scenes/${movie}/activate`, {})).status).toBe(200);
    expect(spy.mock.calls.map((c) => c[0]).find((e) => e.recordId === movie)).toMatchObject({ summary: 'Sam ran Movie night', adultOnly: true, actor: { memberId: h.sam.id, viaDisplay: true } });
    // The token is used up.
    expect((await asWith(h.t, kd.cookie, samToken, 'POST', `/api/smarthome/scenes/${movie}/activate`, {})).status).toBe(403);
    const view = await h.view(kd.cookie);
    expect(view.scenes.find((s) => s.id === movie)).toMatchObject({ canControl: true, needsPin: true });
    // Only the people who may run it are offered in the PIN dialog: the grown-ups, not Finn.
    const offered = view.scenes.find((s) => s.id === movie)!.pinMemberIds!;
    expect(offered).toContain(h.sam.id);
    expect(offered).not.toContain(finn.member.id);
    // Once Finn's own list has it, he is offered too.
    await allowChild(h, finn.member.id, ['Movie night']);
    expect((await h.view(kd.cookie)).scenes.find((s) => s.id === movie)!.pinMemberIds).toContain(finn.member.id);
  });
});

describe('safe heating ranges', () => {
  it('a child cannot boost where the family has set a highest temperature; grown-ups can', async () => {
    const h = track(await house());
    const living = await h.id('Living room');
    await h.t.api('PUT', '/api/smarthome/access/permissions', { children: 'lights_heating', display: 'view' });
    expect((await h.t.api('PUT', `/api/smarthome/access/members/${h.maya.id}`, { thingIds: [living] })).status).toBe(200);
    const boost = async () => (await h.view(h.maya.cookie)).heating.find((z) => z.id === living)!.boost;

    // A lowest temperature alone does not stop it.
    await h.t.api('PUT', `/api/smarthome/access/heating/${living}`, { min: 16, max: null });
    expect((await boost()).blocked).toBeUndefined();
    await h.t.api('PUT', `/api/smarthome/access/heating/${living}`, { min: null, max: 21 });
    expect((await boost()).blocked).toBe(true);
    expect((await h.view(h.sam.cookie)).heating.find((z) => z.id === living)!.boost.blocked).toBeUndefined();

    h.ha.calls.length = 0;
    const refused = await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/heating/${living}`, { boost: true, target: 20 });
    expect(refused.status).toBe(403);
    expect(h.ha.calls).toEqual([]);
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/heating/${living}`, { target: 20 })).status).toBe(200);
    expect((await as(h.t, h.sam.cookie, 'POST', `/api/smarthome/heating/${living}`, { boost: true })).status).toBe(200);
    await waitFor(() => h.rt.client?.states.get('climate.living_room')?.attributes.preset_mode === 'boost', 'boost');
    // Stopping one only brings the heating down again, so that is still theirs to do.
    expect((await as(h.t, h.maya.cookie, 'POST', `/api/smarthome/heating/${living}`, { boost: false })).status).toBe(200);
  });

  it('grown-ups set a range; nobody can go outside it, and switching on brings the target inside', async () => {
    const h = track(await house());
    const living = await h.id('Living room');
    const maya = await h.id("Maya's bedroom");
    expect((await as(h.t, h.maya.cookie, 'PUT', `/api/smarthome/access/heating/${living}`, { min: 16, max: 21 })).status).toBe(403);
    expect((await as(h.t, h.sam.cookie, 'PUT', `/api/smarthome/access/heating/${living}`, { min: 16, max: 40 })).status).toBe(400);
    expect((await as(h.t, h.sam.cookie, 'PUT', `/api/smarthome/access/heating/${living}`, { min: 22, max: 18 })).status).toBe(400);
    expect((await as(h.t, h.sam.cookie, 'PUT', `/api/smarthome/access/heating/${living}`, { min: 16, max: 21 })).body).toEqual({ min: 16, max: 21 });
    for (const cookie of [h.t.cookie, h.sam.cookie]) {
      const res = await as(h.t, cookie, 'POST', `/api/smarthome/heating/${living}`, { target: 23 });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/between 16° and 21°/);
    }
    expect((await h.t.api('POST', `/api/smarthome/heating/${living}`, { target: 21 })).status).toBe(200);
    expect((await h.view()).heating.find((z) => z.id === living)).toMatchObject({ min: 16, max: 21, safeRange: { min: 16, max: 21 } });

    // Maya's bedroom is off with its target at 18°; the range is 19–21: switching on sets 19° too.
    await h.t.api('PUT', `/api/smarthome/access/heating/${maya}`, { min: 19, max: 21 });
    h.ha.calls.length = 0;
    expect((await h.t.api('POST', `/api/smarthome/heating/${maya}`, { on: true })).status).toBe(200);
    expect(h.ha.calls.map((c) => [c.service, c.data.hvac_mode ?? c.data.temperature])).toEqual([
      ['set_hvac_mode', 'heat'],
      ['set_temperature', 19],
    ]);
    // Clearing the range.
    expect((await h.t.api('PUT', `/api/smarthome/access/heating/${living}`, { min: null, max: null })).status).toBe(200);
    expect((await h.t.api('POST', `/api/smarthome/heating/${living}`, { target: 23 })).status).toBe(200);
  });
});

describe('rooms while Home Assistant is slow or refuses its lists', () => {
  it('keeps everything in its room, hidden rooms included, and reads the rooms again when they arrive', async () => {
    const h = track(await house());
    const rooms = () => Object.fromEntries(h.rt.store.things().map((t) => [t.entityId, t.roomId]));
    const before = rooms();
    const bedroom = h.rt.store.thingByEntity('climate.mayas_bedroom')!;
    h.rt.store.updateRoom(bedroom.roomId!, { hidden: true });
    expect(h.rt.visible(bedroom)).toBe(false);

    h.rt.seams.pollMs = 60_000;
    h.ha.refuseRegistries(true);
    h.rt.connect();
    await waitFor(() => Boolean(h.rt.client?.hasLoaded), 'states');
    await new Promise((r) => setTimeout(r, h.rt.seams.registryGraceMs + 100));
    await h.rt.tick();
    expect(rooms()).toMatchObject(before);
    expect(h.rt.visible(h.rt.store.thingByEntity('climate.mayas_bedroom')!)).toBe(false);

    // Moved in Home Assistant meanwhile: picked up once the lists can be read.
    const moved = h.ha.house.entries.find((e) => e.entity_id === 'climate.mayas_bedroom')!;
    moved.area_id = h.ha.house.areas[0]!.area_id;
    h.ha.refuseRegistries(false);
    h.ha.dropSockets();
    const first = h.rt.store.rooms().find((r) => r.areaId === moved.area_id)!.id;
    await waitFor(() => h.rt.store.thingByEntity('climate.mayas_bedroom')!.roomId === first, 'the new room', 8_000);
  });
});

describe('a saved range the thermostat no longer reaches', () => {
  it('lets a child only turn the zone off until a grown-up sets the range again', async () => {
    const h = track(await house());
    const living = await h.id('Living room');
    await h.t.api('PUT', '/api/smarthome/access/permissions', { children: 'lights_heating', display: 'view' });
    await allowChild(h, h.maya.id, ['Living room']);
    await h.t.api('PUT', `/api/smarthome/access/heating/${living}`, { min: 16, max: 18 });
    h.ha.set('climate.living_room', 'heat', { min_temp: 19 });
    await waitFor(() => h.rt.client?.states.get('climate.living_room')?.attributes.min_temp === 19, 'new limits');
    h.ha.calls.length = 0;
    const asChild = (body: object) => as(h.t, h.maya.cookie, 'POST', `/api/smarthome/heating/${living}`, body);
    for (const body of [{ target: 25 }, { mode: 'heat' }]) {
      const res = await asChild(body);
      expect(res.status, JSON.stringify(body)).toBe(403);
      expect(res.body.message).toMatch(/Ask a grown-up/);
    }
    expect(h.ha.calls).toEqual([]);
    expect((await asChild({ on: false })).status).toBe(200);
    expect((await as(h.t, h.sam.cookie, 'POST', `/api/smarthome/heating/${living}`, { target: 22 })).status).toBe(200);
  });
});

describe('turning heating on when the thermostat gives no target', () => {
  it('sets a temperature inside the family’s safe range', async () => {
    const h = track(await house());
    const living = await h.id('Living room');
    await h.t.api('PUT', `/api/smarthome/access/heating/${living}`, { min: 16, max: 18 });
    h.ha.set('climate.living_room', 'off', { temperature: null });
    await h.settled('climate.living_room', 'off');
    h.ha.calls.length = 0;
    expect((await h.t.api('POST', `/api/smarthome/heating/${living}`, { on: true })).status).toBe(200);
    expect(h.ha.calls.map((c) => [c.service, c.data.hvac_mode ?? c.data.temperature])).toEqual([
      ['set_hvac_mode', 'heat'],
      ['set_temperature', 18],
    ]);
  });
});

describe('lights on a look-only wall display', () => {
  it('need a PIN from someone who may use them, once per change', async () => {
    const h = track(await house());
    const kd = await newDisplay(h.t);
    await h.t.api('PUT', '/api/smarthome/access/permissions', { children: 'none', display: 'lights_scenes' });
    await allowDisplay(h, kd.id, ['Hallway light']);
    const hall = await h.id('Hallway light');
    expect((await h.t.api('PATCH', `/api/auth/display-links/${kd.id}`, { config: { allowTicks: false } })).status).toBe(200);
    h.ha.set('light.hallway', 'on');
    await h.settled('light.hallway', 'on');
    h.ha.calls.length = 0;

    const finn = await h.t.addMember({ name: 'Finn', role: 'child', pin: '7351' });
    const childToken = await h.t.stepUp(kd.cookie, finn.member.id, '7351');
    expect((await asWith(h.t, kd.cookie, childToken, 'POST', `/api/smarthome/lights/${hall}`, { on: false })).status).toBe(403);
    const again = await h.t.stepUp(kd.cookie, finn.member.id, '7351');
    expect((await asWith(h.t, kd.cookie, again, 'POST', '/api/smarthome/lights/all-off', {})).status).toBe(403);
    expect(h.ha.calls).toEqual([]);

    const samToken = await h.t.stepUp(kd.cookie, h.sam.id);
    expect((await asWith(h.t, kd.cookie, samToken, 'POST', `/api/smarthome/lights/${hall}`, { on: false })).status).toBe(200);
    expect((await asWith(h.t, kd.cookie, samToken, 'POST', `/api/smarthome/lights/${hall}`, { on: true })).status).toBe(403);
    expect(h.ha.calls).toHaveLength(1);
  });
});

describe('the demo’s simulated house', () => {
  it('stays connected to it whatever Home Assistant details are typed into the settings', async () => {
    const t = await createTestApp({ config: { demo: true } });
    track({ close: () => t.close() });
    const rt = smarthomeRuntime(t.app);
    const address = rt.store.address();
    expect(address).toMatch(/^http:\/\/127\.0\.0\.1:/);
    await t.api('PATCH', '/api/settings', { integrations: { homeAssistantUrl: 'http://127.0.0.1:1', homeAssistantToken: 'something-else' } });
    await rt.tick();
    expect(rt.store.address()).toBe(address);
    expect(rt.store.token()).not.toBe('something-else');
  });
});

describe('two people at once', () => {
  it('the same light pressed by two people at the same moment gives one outcome and one call', async () => {
    const h = track(await house());
    h.ha.slowServices(300);
    const hall = await h.id('Hallway light');
    const [a, b] = await Promise.all([as(h.t, h.t.cookie, 'POST', `/api/smarthome/lights/${hall}`, { on: true }), as(h.t, h.sam.cookie, 'POST', `/api/smarthome/lights/${hall}`, { on: true })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body).toEqual(b.body);
    expect(h.ha.calls.filter((c) => c.data.entity_id === 'light.hallway')).toHaveLength(1);
    // Opposite wishes at the same moment: the first goes through, the other is told to wait — no race.
    h.ha.calls.length = 0;
    const [c, d] = await Promise.all([as(h.t, h.t.cookie, 'POST', `/api/smarthome/lights/${hall}`, { on: false }), as(h.t, h.sam.cookie, 'POST', `/api/smarthome/lights/${hall}`, { on: true })]);
    expect([c.status, d.status]).toEqual([200, 409]);
    expect(d.body.error).toBe('busy');
    expect(d.body.message).toMatch(/Someone else is changing Hallway light/);
    expect(h.ha.calls).toHaveLength(1);
    await h.settled('light.hallway', 'off');
    // Once it has finished, the next change goes ahead.
    expect((await as(h.t, h.sam.cookie, 'POST', `/api/smarthome/lights/${hall}`, { on: true })).status).toBe(200);
  });
});

describe('retries', () => {
  it('a light is tried once more after a passing failure; heating, plugs and anything else never are', async () => {
    const h = track(await house());
    h.rt.seams.retryDelayMs = 20;
    const hall = await h.id('Hallway light');
    h.ha.failNextServices(1, 502);
    expect((await h.t.api('POST', `/api/smarthome/lights/${hall}`, { on: true })).status).toBe(200);
    expect(h.ha.calls.filter((c) => c.domain === 'light')).toHaveLength(2);
    // Only once.
    h.ha.calls.length = 0;
    h.ha.failNextServices(2, 502);
    expect((await h.t.api('POST', `/api/smarthome/lights/${hall}`, { on: false })).status).toBe(502);
    expect(h.ha.calls).toHaveLength(2);
    // Heating and plugs: one attempt only.
    for (const [url, body] of [
      [`/api/smarthome/heating/${await h.id('Living room')}`, { target: 20 }],
      [`/api/smarthome/hot-water/${await h.id('Hot water')}`, { on: false }],
    ] as const) {
      h.ha.calls.length = 0;
      h.ha.failNextServices(1, 502);
      expect((await h.t.api('POST', url, body)).status).toBe(502);
      expect(h.ha.calls).toHaveLength(1);
    }
    const tv = await h.id('TV plug');
    await h.t.api('PATCH', `/api/smarthome/things/${tv}`, { included: true });
    h.ha.calls.length = 0;
    h.ha.failNextServices(1, 502);
    expect((await h.t.api('POST', `/api/smarthome/lights/${tv}`, { on: false })).status).toBe(502);
    expect(h.ha.calls).toHaveLength(1);
    // A refusal that is not passing (the device cannot do it) is not retried even for a light.
    h.ha.calls.length = 0;
    h.ha.failServices(400);
    expect((await h.t.api('POST', `/api/smarthome/lights/${hall}`, { on: true })).status).toBe(400);
    expect(h.ha.calls).toHaveLength(1);
  });
});

describe('history', () => {
  it('keeps 48 hours by default, chosen non-sensitive sensors for longer, and never doors, locks or people', async () => {
    const h = track(await house());
    const setup = await h.setup();
    expect(setup.history).toEqual({ hours: 48, longerDays: 30, longer: [] });
    const names = (setup.historyCandidates ?? []).map((c) => c.name);
    expect(names).toContain('Living room temperature');
    expect(names).not.toContain('Front door lock');
    const temp = await h.id('Living room temperature');
    const lock = await h.id('Front door lock');
    expect((await h.t.api('PUT', '/api/smarthome/setup/history', { hours: 48, longerDays: 30, longer: [lock] })).status).toBe(400);
    expect((await h.t.api('PUT', '/api/smarthome/setup/history', { hours: 72, longerDays: 30, longer: [] })).status).toBe(400);
    expect((await as(h.t, h.sam.cookie, 'PUT', '/api/smarthome/setup/history', { hours: 24, longerDays: 30, longer: [] })).status).toBe(403);
    expect((await h.t.api('PUT', '/api/smarthome/setup/history', { hours: 24, longerDays: 7, longer: [temp] })).status).toBe(200);

    // A tick samples the chosen sensor; old readings go after their own window.
    const now = Date.now();
    h.rt.now = () => new Date(now);
    await h.rt.tick();
    const day = 24 * 3_600_000;
    h.rt.store.addSample(`thing:${temp}`, now - 6 * day, 18);
    h.rt.store.addSample(`thing:${temp}`, now - 8 * day, 17);
    h.rt.store.addSample('power', now - 2 * day, 500);
    h.rt.store.addSample('power', now - 3_600_000, 400);
    h.rt.pruneHistory();
    expect(h.rt.store.samples(`thing:${temp}`, 0).map((x) => x.value)).toEqual([18, 19.4]);
    // House power is not kept for longer: the two-day-old reading went, the recent ones stayed.
    expect(h.rt.store.samples('power', 0).map((x) => x.value)).not.toContain(500);
    expect(h.rt.store.samples('power', 0).map((x) => x.value)).toContain(400);

    const hist = await as(h.t, h.sam.cookie, 'GET', `/api/smarthome/history/${temp}`);
    expect(hist.status).toBe(200);
    expect(hist.body).toMatchObject({ id: temp, name: 'Living room temperature', unit: '°C', keptHours: 168 });
    expect(hist.body.points.map((p: { v: number }) => p.v)).toEqual([18, 19.4]);
    expect((await as(h.t, h.maya.cookie, 'GET', `/api/smarthome/history/${temp}`)).status).toBe(403);
    expect((await as(h.t, (await newDisplay(h.t)).cookie, 'GET', `/api/smarthome/history/${temp}`)).status).toBe(403);
    expect((await as(h.t, h.sam.cookie, 'GET', `/api/smarthome/history/${lock}`)).status).toBe(404);
  });
});

describe('averaged history', () => {
  it('keeps the decimals of a temperature over a long stretch', async () => {
    const h = track(await house());
    const temp = await h.id('Living room temperature');
    await h.t.api('PUT', '/api/smarthome/setup/history', { hours: 48, longerDays: 30, longer: [temp] });
    const now = Date.now();
    h.rt.now = () => new Date(now);
    for (let i = 0; i < 320; i++) h.rt.store.addSample(`thing:${temp}`, now - i * 5 * 60_000, 19.4);
    const hist = await as(h.t, h.sam.cookie, 'GET', `/api/smarthome/history/${temp}`);
    expect(new Set(hist.body.points.map((p: { v: number }) => p.v))).toEqual(new Set([19.4]));
  });
});

describe('stale and unavailable', () => {
  it('says when a reading is old, and when something is not responding', async () => {
    const h = track(await house());
    let view = await h.view();
    const living = view.rooms.find((r) => r.name === 'Living room')!;
    expect(living).toMatchObject({ stale: false });
    expect(living.readingAt).toEqual(expect.any(String));
    h.rt.now = () => new Date(Date.now() + 4 * 3_600_000);
    view = await h.view();
    expect(view.rooms.find((r) => r.name === 'Living room')).toMatchObject({ stale: true });
    expect(view.heating.find((z) => z.name === 'Living room')).toMatchObject({ stale: true });
    h.ha.set('light.hallway', 'unavailable');
    await h.settled('light.hallway', 'unavailable');
    expect((await h.view()).lights.find((l) => l.name === 'Hallway light')).toMatchObject({ available: false });
    const res = await h.t.api('POST', `/api/smarthome/lights/${await h.id('Hallway light')}`, { on: true });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Hallway light is not responding at the moment');
  });
});

describe('what the summary says when something cannot be heard', () => {
  const set = async (h: House, id: string, state: string) => {
    h.ha.set(id, state);
    await h.settled(id, state);
  };
  const headline = async (h: House) => (await h.t.api<SmartHomeSummary>('GET', '/api/smarthome/summary')).body;

  it('does not call a door with no signal closed', async () => {
    const h = track(await house());
    await set(h, 'binary_sensor.kitchen_window', 'off');
    expect((await headline(h)).headline).toContain('all closed');
    await set(h, 'binary_sensor.back_door', 'unavailable');
    const silent = (await headline(h)).headline;
    expect(silent).toContain('no signal from Back door');
    expect(silent).not.toContain('all closed');
  });

  it('does not say that nobody or everyone is home when someone cannot be found', async () => {
    const h = track(await house());
    for (const who of ['alex', 'maya', 'sam']) await set(h, `person.${who}`, 'not_home');
    expect((await headline(h)).headline).toMatch(/^Nobody is home/);
    await set(h, 'person.alex', 'unavailable');
    expect((await headline(h)).headline).not.toContain('Nobody is home');
    for (const who of ['maya', 'sam']) await set(h, `person.${who}`, 'home');
    expect((await headline(h)).headline).not.toContain('Everyone is home');
  });

  it('does not call the heating off while part of it is not responding', async () => {
    const h = track(await house());
    for (const id of ['climate.living_room', 'climate.main_bedroom', 'climate.mayas_bedroom']) await set(h, id, 'off');
    expect((await headline(h)).heating).toBe('The heating is off');
    await set(h, 'climate.living_room', 'unavailable');
    expect((await headline(h)).heating).toBe('Some heating is not responding');
  });
});

describe('platform hooks', () => {
  it('health: reported as it changes, never with the token or the address', async () => {
    const h = track(await house({ connect: false }));
    const report = vi.spyOn(h.t.app.services.health!, 'report');
    await h.t.api('PUT', '/api/smarthome/connection', { url: h.ha.url, token: TOKEN });
    await waitFor(() => report.mock.calls.some((c) => c[1].status === 'ok'), 'ok reported');
    h.ha.setDown(true);
    h.ha.dropSockets();
    await waitFor(() => report.mock.calls.some((c) => c[1].status === 'error'), 'error reported');
    for (const [name, s] of report.mock.calls) {
      expect(name).toBe('homeassistant');
      expect(s.verified).toBe(false);
      expect(JSON.stringify(s)).not.toContain(TOKEN);
      expect(JSON.stringify(s)).not.toContain(h.ha.url);
    }
    const list = await h.t.api('GET', '/api/admin/integrations');
    expect(JSON.stringify(list.body)).not.toContain(TOKEN);
    await h.t.api('DELETE', '/api/smarthome/connection');
    expect(report.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'off' });
  });

  it('activity: control changes and allow-list changes for grown-ups only; nothing about presence', async () => {
    const h = track(await house());
    const spy = vi.spyOn(h.t.app.services.activity!, 'record');
    await as(h.t, h.sam.cookie, 'POST', `/api/smarthome/lights/${await h.id('Hallway light')}`, { on: true });
    await allowChild(h, h.maya.id, ['Hallway light']);
    await as(h.t, h.sam.cookie, 'PUT', '/api/smarthome/presence/me', { shown: false });
    h.ha.set('person.sam', 'not_home');
    const entries = spy.mock.calls.map((c) => c[0]);
    expect(entries.map((e) => e.summary)).toEqual(['Sam turned on Hallway light', 'Alex changed what Maya can use in the smart home']);
    expect(entries.every((e) => e.adultOnly === true && e.module === 'smarthome')).toBe(true);
    expect(entries[1].changes).toEqual([{ field: 'Maya can use', from: 'nothing', to: 'Hallway light' }]);
    expect(JSON.stringify(entries)).not.toMatch(ENTITY_ID);
    // Children never see these lines.
    const forMaya = await as(h.t, h.maya.cookie, 'GET', '/api/activity');
    expect(JSON.stringify(forMaya.body)).not.toContain('Hallway light');
  });

  it('search: rooms and devices, as the viewer may see them', async () => {
    const h = track(await house());
    for (const name of ['TV plug', 'Goodnight routine']) await h.t.api('PATCH', `/api/smarthome/things/${await h.id(name)}`, { included: true });
    const find = async (cookie: string, q: string) => ((await as(h.t, cookie, 'GET', `/api/search?q=${encodeURIComponent(q)}`)).body.hits ?? []).filter((x: { module: string }) => x.module === 'smarthome');
    const kitchen = await find(h.sam.cookie, 'kitchen');
    expect(kitchen.map((x: { title: string; type: string }) => [x.title, x.type])).toEqual(expect.arrayContaining([['Kitchen', 'room'], ['Kitchen spotlights', 'device']]));
    expect(kitchen.find((x: { title: string }) => x.title === 'Kitchen spotlights').url).toMatch(/^\/smarthome\?room=/);
    expect((await find(h.sam.cookie, 'tv plug')).length).toBe(1);
    expect((await find(h.maya.cookie, 'tv plug')).length).toBe(0);
    expect((await find(h.maya.cookie, 'goodnight')).length).toBe(0);
    expect((await find(h.sam.cookie, 'goodnight')).length).toBe(1);
    // People (presence) are never searchable.
    expect((await find(h.t.cookie, 'sam')).length).toBe(0);
    expect(JSON.stringify(await find(h.t.cookie, 'light'))).not.toMatch(ENTITY_ID);
  });

  it('trash: a deleted appliance can be put back as it was, by an admin', async () => {
    const h = track(await house());
    const appliances = (await h.setup()).appliances;
    expect(appliances.length).toBeGreaterThan(0);
    const a = appliances[0];
    expect((await h.t.api('DELETE', `/api/smarthome/appliances/${a.id}`)).status).toBe(200);
    expect((await h.setup()).appliances.some((x) => x.id === a.id)).toBe(false);
    const trash = (await h.t.api('GET', '/api/trash')).body as { id: string; recordId: string; title: string }[];
    const item = trash.find((x) => x.recordId === a.id)!;
    expect(item.title).toBe(a.name);
    // Grown-ups who are not admins do not see it.
    expect(((await as(h.t, h.sam.cookie, 'GET', '/api/trash')).body as { recordId: string }[]).some((x) => x.recordId === a.id)).toBe(false);
    expect((await h.t.api('POST', `/api/trash/${item.id}/restore`)).status).toBe(200);
    expect((await h.setup()).appliances.find((x) => x.id === a.id)).toEqual(a);
  });

  it('no response — settings, errors, health, access, history or commands — carries the token', async () => {
    const h = track(await house());
    const kd = await newDisplay(h.t);
    const temp = await h.id('Living room temperature');
    await h.t.api('PUT', '/api/smarthome/setup/history', { hours: 48, longerDays: 30, longer: [temp] });
    h.ha.setDown(true);
    const bodies: string[] = [];
    for (const cookie of [h.t.cookie, h.sam.cookie, h.maya.cookie, kd.cookie]) {
      for (const url of ['/api/smarthome', '/api/smarthome/status', '/api/smarthome/summary', '/api/smarthome/setup', '/api/smarthome/access', `/api/smarthome/history/${temp}`, '/api/settings', '/api/admin/integrations', '/api/activity']) {
        bodies.push((await as(h.t, cookie, 'GET', url)).raw);
      }
      bodies.push((await as(h.t, cookie, 'POST', `/api/smarthome/lights/${await h.id('Hallway light')}`, { on: true })).raw);
      bodies.push((await as(h.t, cookie, 'POST', '/api/smarthome/connection/test', { url: h.ha.url })).raw);
    }
    for (const b of bodies) {
      expect(b).not.toContain(TOKEN);
      expect(b).not.toContain(TOKEN.slice(-12));
    }
  });
});

describe('an answer far bigger than any house needs', () => {
  it('is given up on part way, not held in memory', async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(97);
    let pulled = 0;
    const fetchImpl = (async () =>
      new Response(
        new ReadableStream({
          pull(c) {
            if (pulled >= 80) return c.close();
            pulled++;
            c.enqueue(chunk);
          },
        }),
      )) as typeof fetch;
    expect(await testHaConnection('http://ha.example:8123', TOKEN, fetchImpl)).toEqual({ ok: false, failure: 'refused' });
    expect(pulled).toBeLessThanOrEqual(MAX_ANSWER_BYTES / chunk.length + 3);
  });
});

describe('a very large house', () => {
  it('is read in good time, the first time and when every name has changed', async () => {
    const h = track(await house({ connect: false }));
    const at = new Date().toISOString();
    const states = new Map<string, HaState>(
      Array.from({ length: 4000 }, (_, i) => [`light.lamp_${i}`, { entity_id: `light.lamp_${i}`, state: 'off', attributes: { friendly_name: `Lamp ${i}` }, last_changed: at, last_updated: at }]),
    );
    h.rt.client = { hasLoaded: true, registriesLoaded: true, areasKnown: true, areas: [], states, areaOf: () => null, entry: () => null, config: null, stop: () => undefined } as unknown as HaClient;
    let started = Date.now();
    expect(h.rt.sync()).toBe(4000);
    expect(Date.now() - started).toBeLessThan(4_000);
    for (const s of states.values()) s.attributes = { friendly_name: `${String(s.attributes.friendly_name)} (new)` };
    started = Date.now();
    expect(h.rt.sync()).toBe(0);
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(h.rt.store.thingByEntity('light.lamp_7')!.name).toBe('Lamp 7 (new)');
    h.rt.client = null;
  }, 120_000);
});
