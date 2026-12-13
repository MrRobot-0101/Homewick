/**
 * Demo mode, the parts that must hold with the flag OFF: the data-folder rules, and that a normal
 * server is exactly as before (no demo flag, no simulated labels, no network guard, the real sources).
 * The demo-on behaviour is in demo-mode.test.ts (its own process: the guard lasts for the process).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { createTestApp } from '../test/helpers.js';
import { DEMO_MARKER, DemoDataDirError, demoEnabled, isDemoDataDir, isEmptyDir, isLoopbackHost, networkGuardActive, prepareDemoDataDir } from './demo.js';

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-demo-unit-'));
const made: string[] = [];
const dir = (): string => {
  const d = tmp();
  made.push(d);
  return d;
};

afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('demo data folder', () => {
  it('marks new demo folders .homewick-demo, and still recognises one marked .hearth-demo before 0.8.7', () => {
    expect(DEMO_MARKER).toBe('.homewick-demo');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-demo-legacy-'));
    try {
      fs.writeFileSync(path.join(d, '.hearth-demo'), '{}');
      expect(isDemoDataDir(d)).toBe(true);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('marks an empty (or missing) folder and accepts it from then on', () => {
    const d = path.join(dir(), 'fresh');
    expect(isEmptyDir(d)).toBe(true);
    prepareDemoDataDir(d);
    expect(isDemoDataDir(d)).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(d, DEMO_MARKER), 'utf8'))).toMatchObject({ demo: true });
    fs.writeFileSync(path.join(d, 'hearth.db'), '');
    expect(() => prepareDemoDataDir(d)).not.toThrow();
  });

  it('refuses a folder that already holds data and is not marked as a demo', () => {
    const d = dir();
    fs.writeFileSync(path.join(d, 'hearth.db'), 'a real household');
    expect(() => prepareDemoDataDir(d)).toThrow(DemoDataDirError);
    expect(isDemoDataDir(d)).toBe(false);
  });

  it('a demo server will not open a real household folder (and never gets as far as the network guard)', async () => {
    const d = dir();
    fs.writeFileSync(path.join(d, 'hearth.db'), 'a real household');
    await expect(buildApp({ demo: true, dataDir: d, dbFile: path.join(d, 'hearth.db'), disableJobs: true, webDist: path.join(d, 'no-web') })).rejects.toThrow(DemoDataDirError);
    expect(fs.readFileSync(path.join(d, 'hearth.db'), 'utf8')).toBe('a real household');
    expect(fs.existsSync(path.join(d, DEMO_MARKER))).toBe(false);
    expect(networkGuardActive()).toBe(false);
  });

  it('checks the database’s own folder too, when it lives elsewhere', async () => {
    const empty = dir();
    const real = dir();
    fs.writeFileSync(path.join(real, 'hearth.db'), 'a real household');
    await expect(buildApp({ demo: true, dataDir: empty, dbFile: path.join(real, 'hearth.db'), disableJobs: true })).rejects.toThrow(DemoDataDirError);
    expect(fs.readFileSync(path.join(real, 'hearth.db'), 'utf8')).toBe('a real household');
    expect(networkGuardActive()).toBe(false);
  });
});

describe('loopback', () => {
  it.each(['localhost', '127.0.0.1', '127.8.9.1', '::1', '[::1]', '::ffff:127.0.0.1', '0.0.0.0', 'api.localhost', undefined])('%s is this machine', (h) => {
    expect(isLoopbackHost(h)).toBe(true);
  });
  it.each(['example.com', 'api.open-meteo.com', '192.168.1.2', '10.0.0.5', '8.8.8.8', '::ffff:8.8.8.8', 'localhost.example.com'])('%s is outside', (h) => {
    expect(isLoopbackHost(h)).toBe(false);
  });
});

describe('demo off: nothing changes', () => {
  it('the flag is only HEARTH_DEMO=1', () => {
    expect(demoEnabled({})).toBe(false);
    expect(demoEnabled({ HEARTH_DEMO: '0' })).toBe(false);
    expect(demoEnabled({ HEARTH_DEMO: 'true' })).toBe(false);
    expect(demoEnabled({ HEARTH_DEMO: '1' })).toBe(true);
  });

  it('a normal server shows no demo labels, keeps the real network and the real sources', async () => {
    const outside: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        outside.push(String(input instanceof URL ? input.href : typeof input === 'string' ? input : (input as Request).url));
        throw new TypeError('network blocked in tests');
      }),
    );
    const stubbed = globalThis.fetch;
    const t = await createTestApp();
    try {
      expect(t.app.config.demo).toBe(false);
      expect(networkGuardActive()).toBe(false);
      expect(globalThis.fetch).toBe(stubbed);
      expect(isDemoDataDir(t.app.config.dataDir)).toBe(false);

      const status = (await t.api('GET', '/api/auth/status')).body;
      expect(status).not.toHaveProperty('demo');
      expect(status).not.toHaveProperty('demoGuide');
      expect((await t.api('GET', '/api/smarthome/status')).body).not.toHaveProperty('simulated');
      expect((await t.api('GET', '/api/assistant/status')).body).not.toHaveProperty('simulated');

      const sources = (await t.api<{ sources: { id: string; label: string }[] }>('GET', '/api/discover/admin/sources')).body.sources;
      expect(sources.length).toBeGreaterThan(0);
      expect(sources.map((s) => s.id)).not.toContain('demo-events');
      expect(sources.map((s) => s.label)).not.toContain('Simulated');

      // The weather still goes to the real forecast service (here refused by the test stub), not a fixture.
      await t.api('GET', '/api/weather');
      expect(outside.some((u) => u.includes('api.met.no'))).toBe(true);

      // Place search too: the made-up demo places are not offered, and the real services are asked.
      expect((await t.api('GET', '/api/geocode?q=Larkmoor')).body).toEqual([]);
      expect(outside.some((u) => u.startsWith('https://geocoding-api.open-meteo.com/v1/search?name=Larkmoor'))).toBe(true);
      await t.api('GET', '/api/geocode?q=LK4%207WB');
      expect(outside.some((u) => u.startsWith('https://api.postcodes.io/postcodes/LK47WB'))).toBe(true);
    } finally {
      await t.close();
    }
  });
});
