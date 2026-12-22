/** How often a busy house makes open screens fetch the smart home again. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SmartHomeSetup, SmartHomeSummary } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { createTracker } from './commands.js';
import { startFakeHomeAssistant, type FakeHomeAssistant } from './fake/server.js';
import { smarthomeRuntime, type Runtime } from './runtime.js';

vi.setConfig({ testTimeout: 20_000 });
const TOKEN = 'made-up-token';
const METER = 'sensor.smart_meter_electricity_power';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let t: TestApp;
let ha: FakeHomeAssistant;
let rt: Runtime;

/** A set-up house whose screens have just been told everything. Readings wait `readingMs`. */
async function house(readingMs: number): Promise<void> {
  t = await createTestApp();
  ha = await startFakeHomeAssistant({ token: TOKEN });
  rt = smarthomeRuntime(t.app);
  rt.seams.publishMs = 40;
  rt.seams.readingMs = readingMs;
  rt.seams.registryGraceMs = 300;
  expect((await t.api('PUT', '/api/smarthome/connection', { url: ha.url, token: TOKEN })).status).toBe(200);
  expect((await t.api('POST', '/api/smarthome/setup/done')).status).toBe(200);
  await vi.waitFor(() => expect(rt.client?.live).toBe(true), { timeout: 4_000 });
  await wait(300);
  rt.publishNow();
}
const settled = (id: string, state: string) => vi.waitFor(() => expect(rt.client?.states.get(id)?.state).toBe(state), { timeout: 4_000, interval: 5 });

describe('telling browsers about the house', () => {
  afterEach(async () => {
    await t.close();
    await ha.stop();
  });

  it('does not repeat every reading of a chatty meter', async () => {
    await house(60_000);
    const before = rt.published;
    for (let i = 0; i < 20; i++) {
      ha.set(METER, String(500 + i));
      await wait(20);
    }
    await settled(METER, '519');
    await wait(100);
    expect(rt.published).toBe(before);
  });

  it('still passes readings on once their turn comes, in one message', async () => {
    await house(1_000);
    const before = rt.published;
    for (let i = 0; i < 10; i++) ha.set(METER, String(500 + i));
    await vi.waitFor(() => expect(rt.published).toBe(before + 1), { timeout: 3_000 });
    await wait(200);
    expect(rt.published).toBe(before + 1);
  });

  it('says so at once when a light changes, even while a reading is waiting its turn', async () => {
    await house(60_000);
    const before = rt.published;
    ha.set(METER, '777');
    await settled(METER, '777');
    expect(rt.published).toBe(before);
    ha.set('light.reading_lamp', 'on');
    await vi.waitFor(() => expect(rt.published).toBe(before + 1), { timeout: 4_000, interval: 5 });
  });

  it('sends a waiting reading along with whatever is announced first, not again afterwards', async () => {
    await house(300);
    const before = rt.published;
    rt.publishReading();
    rt.publishNow();
    await wait(600);
    expect(rt.published).toBe(before + 1);
  });

  it('says nothing about changes no screen shows', async () => {
    await house(0);
    const before = rt.published;
    const lamp = rt.client!.states.get('light.reading_lamp')!;
    ha.set('light.reading_lamp', lamp.state, { rgb_color: [1, 2, 3] });
    ha.set('scene.movie_night', '2026-12-07T10:00:00+00:00');
    await settled('scene.movie_night', '2026-12-07T10:00:00+00:00');
    await wait(150);
    expect(rt.published).toBe(before);
  });

  it('says so at once when an appliance starts, not while it is only drawing power', async () => {
    await house(60_000);
    const setup = (await t.api<SmartHomeSetup>('GET', '/api/smarthome/setup')).body;
    const a = setup.appliances.find((x) => x.mode === 'power')!;
    const sensor = rt.store.thing(a.sensorId)!.entityId;
    let now = Date.now();
    rt.now = () => new Date(now);
    await wait(100);
    const before = rt.published;
    ha.set(sensor, '1500');
    await settled(sensor, '1500');
    await wait(100);
    expect(rt.published).toBe(before);
    now += 30 * 60_000;
    ha.set(sensor, '1501');
    await vi.waitFor(() => expect(rt.published).toBe(before + 1), { timeout: 4_000 });
    expect((await t.api<SmartHomeSummary>('GET', '/api/smarthome/summary')).body.appliances.find((x) => x.id === a.id)?.state).toBe('running');
  });

  it('tells a wall display whether it has any buttons to ask for', async () => {
    await house(60_000);
    const display = await t.pairDisplay('Kitchen');
    const summary = async () => (await t.app.inject({ method: 'GET', url: '/api/smarthome/summary', headers: { cookie: display.cookie } })).json() as SmartHomeSummary;
    expect((await summary()).controls).toBe(false);
    expect((await t.api('PUT', '/api/smarthome/access/permissions', { ...rt.store.permissions(), display: 'lights_scenes' })).status).toBe(200);
    expect((await summary()).controls).toBe(false);
    const light = rt.store.thingByEntity('light.reading_lamp')!;
    const before = rt.published;
    expect((await t.api('PUT', `/api/smarthome/access/displays/${display.displayLinkId}`, { thingIds: [light.id] })).status).toBe(200);
    expect(rt.published).toBeGreaterThan(before);
    expect((await summary()).controls).toBe(true);
  });
});

describe('a command that settles while someone is asking about it', () => {
  it('is announced, so other screens stop saying "pending"', () => {
    let now = 0;
    const changed = vi.fn();
    const tracker = createTracker({ now: () => now, state: () => null, connected: () => true, refresh: async () => true, changed, windowMs: () => 1_000, refreshMs: () => 1_000 });
    const c = tracker.follow('s', [{ thingId: 't', entityId: 'light.a', name: 'Lamp', what: 'turn on', met: () => false }]);
    expect(tracker.status(c.id, 's')?.outcome).toBe('pending');
    expect(changed).not.toHaveBeenCalled();
    now = 1_000;
    expect(tracker.status(c.id, 's')?.outcome).toBe('unknown');
    expect(changed).toHaveBeenCalledTimes(1);
    tracker.close();
  });
});
