/**
 * The demo seed end to end, run as people run it (`tsx src/seed.ts`), on throwaway folders:
 * the showcase household seeds with no failures, the family household seeds on an edition without Homewick Plus,
 * and the seed refuses a folder holding real data.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { DEMO_MARKER } from './core/demo.js';
import { pinProblem, verifyPin } from './core/pins.js';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tsx = path.join(serverDir, 'node_modules', '.bin', 'tsx');
const tsxBin = fs.existsSync(tsx) ? tsx : path.join(serverDir, '..', 'node_modules', '.bin', 'tsx');
const made: string[] = [];

function seed(dataDir: string, args: string[] = []) {
  const env: NodeJS.ProcessEnv = { ...process.env, DATA_DIR: dataDir, HEARTH_DISABLE_JOBS: '1' };
  delete env.HEARTH_DEMO;
  delete env.HOMEWICK_DEMO;
  delete env.HOMEWICK_SEED_PROFILE;
  delete env.HOMEWICK_UMASK;
  delete env.VITEST;
  delete env.NODE_ENV;
  const res = spawnSync(tsxBin, ['src/seed.ts', ...args], { cwd: serverDir, env, encoding: 'utf8', timeout: 170_000 });
  return { code: res.status, out: `${res.stdout}\n${res.stderr}` };
}

const folder = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-seed-test-'));
  made.push(d);
  return d;
};

afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

describe('seed --profile family', () => {
  it('ends without a failure when only Homewick Plus and Ember parts are left out, with PINs of its own and closed files', () => {
    const dir = path.join(folder(), 'data');
    const { code, out } = seed(dir);
    expect(code, out.slice(-3000)).toBe(0);
    expect(out).toMatch(/\d+ steps completed, \d+ skipped, 0 failed/);
    expect(out).not.toMatch(/\d+ warnings?:/);
    expect(out).toContain('Left out, as part of Homewick Plus or with Ember off:');
    expect(out).toContain('skipped: Ember briefing');

    // The grown-ups get PINs made for this household, printed once: not the ones the demo sign-in page lists.
    const printed = [...out.matchAll(/(Kate|Tom) \((?:admin|adult)\) +PIN (\d+)/g)].map((m) => [m[1]!, m[2]!] as const);
    expect(printed.map(([name]) => name)).toEqual(['Kate', 'Tom']);
    const db = new Database(path.join(dir, 'homewick.db'), { readonly: true });
    for (const [name, pin] of printed) {
      expect(['482613', '719352']).not.toContain(pin);
      expect(pinProblem(pin, 'adult')).toBeNull();
      expect(out.match(new RegExp(`\\b${pin}\\b`, 'g'))).toHaveLength(1);
      const row = db.prepare('SELECT pin_hash FROM members WHERE name = ?').get(name) as { pin_hash: string };
      expect(verifyPin(pin, row.pin_hash)).toBe(true);
    }
    db.close();

    // Only the server's own user and group can read what was made.
    if (process.platform !== 'win32') {
      for (const name of ['homewick.db', DEMO_MARKER, 'photos']) expect(fs.statSync(path.join(dir, name)).mode & 0o007, name).toBe(0);
    }
  }, 360_000);
});

describe('seed --profile showcase', () => {
  it('seeds a fresh folder with no failures, marks it as a demo and prints the demo PINs', () => {
    const dir = path.join(folder(), 'data');
    const { code, out } = seed(dir, ['--profile', 'showcase']);
    expect(code, out.slice(-3000)).toBe(0);
    expect(out).toMatch(/\d+ steps completed, 0 skipped, 0 failed/);
    for (const step of ['Smart home (simulated)', 'Discover samples (simulated)', 'Ember conversation (simulated)']) expect(out).toContain(`done:    ${step}`);
    expect(out).toContain('Kate (admin)  PIN 482613');
    expect(out).toContain('Tom (adult)   PIN 719352');
    expect(fs.existsSync(path.join(dir, DEMO_MARKER))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'homewick.db'))).toBe(true);
    // Fictional household only: none of the old real-looking places survive.
    expect(out).not.toMatch(/Bristol|0117/);

    // A second run leaves the household exactly as it is.
    const again = seed(dir, ['--profile', 'showcase']);
    expect(again.code).toBe(0);
    expect(again.out).toContain('leaving it exactly as it is');
  }, 360_000);

  it('refuses a folder that already holds data and is not marked as a demo, changing nothing', () => {
    const dir = folder();
    fs.writeFileSync(path.join(dir, 'hearth.db'), 'a real household');
    const before = fs.readdirSync(dir).sort();
    const { code, out } = seed(dir, ['--profile', 'showcase']);
    expect(code).toBe(1);
    expect(out).toContain('Not seeding');
    expect(fs.readdirSync(dir).sort()).toEqual(before);
    expect(fs.readFileSync(path.join(dir, 'hearth.db'), 'utf8')).toBe('a real household');
  }, 60_000);

  it('rejects an unknown profile', () => {
    const { code, out } = seed(folder(), ['--profile', 'nope']);
    expect(code).toBe(1);
    expect(out).toContain('Unknown profile');
  }, 60_000);
});
