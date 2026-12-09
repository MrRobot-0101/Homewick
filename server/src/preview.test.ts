import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { markDemoDataDir } from './core/demo.js';
import { needsSeed, wipeDemoDataDir } from './preview.js';
import { DEFAULT_RESET_HOURS, demoGuide, demoResetHours, nextDemoResetAt } from './core/demo-household.js';

const made: string[] = [];
const folder = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-preview-test-'));
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('reset schedule', () => {
  it('is every 6 hours unless told otherwise, and ignores the old nightly switch', () => {
    expect(DEFAULT_RESET_HOURS).toBe(6);
    expect(demoResetHours({})).toBe(6);
    expect(demoResetHours({ HEARTH_DEMO_RESET: '0' })).toBe(6);
    expect(demoResetHours({ HEARTH_DEMO_RESET_HOURS: '0' })).toBeNull();
    expect(demoResetHours({ HEARTH_DEMO_RESET_HOURS: 'off' })).toBeNull();
    expect(demoResetHours({ HEARTH_DEMO_RESET_HOURS: '3' })).toBe(3);
    expect(demoResetHours({ HEARTH_DEMO_RESET_HOURS: '99' })).toBe(6);
    expect(demoResetHours({ HEARTH_DEMO_RESET_HOURS: 'soon' })).toBe(6);
  });

  it('falls on 00:00, 06:00, 12:00 and 18:00 London time', () => {
    const next = (iso: string) => nextDemoResetAt('Europe/London', 6, new Date(iso)).toISOString();
    expect(next('2026-12-07T02:00:00Z')).toBe('2026-12-07T06:00:00.000Z');
    expect(next('2026-12-07T06:00:00Z')).toBe('2026-12-07T12:00:00.000Z');
    expect(next('2026-12-07T15:00:00Z')).toBe('2026-12-07T18:00:00.000Z');
    expect(next('2026-12-07T19:30:00Z')).toBe('2026-12-08T00:00:00.000Z');
    // British Summer Time: 12:00 BST is 11:00 UTC.
    expect(next('2026-07-01T09:00:00Z')).toBe('2026-07-01T11:00:00.000Z');
  });
});

describe('the sign-in note', () => {
  const members = [
    { id: 'm1', name: 'Kate', role: 'admin' as const },
    { id: 'm2', name: 'Tom', role: 'adult' as const },
    { id: 'm3', name: 'Maya', role: 'child' as const },
    { id: 'm4', name: 'Someone new', role: 'adult' as const },
  ];

  it('lists the sample people still there, with their PINs, and the next reset', () => {
    const g = demoGuide(members, { TZ: 'Europe/London' }, new Date('2026-12-07T15:00:00Z'));
    expect(g.people.map((p) => [p.name, p.pin])).toEqual([['Kate', '482613'], ['Tom', '719352'], ['Maya', null]]);
    expect(g.people[0].memberId).toBe('m1');
    expect(g).toMatchObject({ resetEveryHours: 6, nextResetAt: '2026-12-07T18:00:00.000Z', timezone: 'Europe/London' });
  });

  it('says when resets are off', () => {
    expect(demoGuide(members, { HEARTH_DEMO_RESET_HOURS: '0' })).toMatchObject({ resetEveryHours: null, nextResetAt: null });
  });
});

describe('seeding on first start only', () => {
  it('seeds an empty or missing folder', () => {
    expect(needsSeed(path.join(folder(), 'missing'))).toBe(true);
    expect(needsSeed(folder())).toBe(true);
  });
  it('seeds a demo folder whose seed never made the database, but not one that has it', () => {
    const d = folder();
    markDemoDataDir(d);
    expect(needsSeed(d)).toBe(true);
    fs.writeFileSync(path.join(d, 'hearth.db'), '');
    expect(needsSeed(d)).toBe(false);
  });
  it('never seeds a folder with someone else’s data', () => {
    const d = folder();
    fs.writeFileSync(path.join(d, 'hearth.db'), 'real');
    expect(needsSeed(d)).toBe(false);
  });
});

describe('emptying the demo folder', () => {
  it('empties a marked demo folder', () => {
    const d = folder();
    markDemoDataDir(d);
    fs.writeFileSync(path.join(d, 'hearth.db'), '');
    fs.mkdirSync(path.join(d, 'photos'));
    wipeDemoDataDir(d);
    expect(fs.readdirSync(d)).toEqual([]);
  });
  it('refuses a folder that is not marked as a demo, and the root', () => {
    const d = folder();
    fs.writeFileSync(path.join(d, 'hearth.db'), 'real');
    expect(() => wipeDemoDataDir(d)).toThrow(/not marked as a demo/);
    expect(fs.readFileSync(path.join(d, 'hearth.db'), 'utf8')).toBe('real');
    expect(() => wipeDemoDataDir('/')).toThrow(/root/);
  });
});
