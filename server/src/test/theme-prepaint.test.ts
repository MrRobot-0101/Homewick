/**
 * The small script in web/index.html picks the palette and light/dark before the first paint; once the app
 * has started, web/src/lib/theme.ts takes over. If the two disagreed, people would see a flash of the wrong
 * colours on every start (or a wall display would flash a member's look). This runs the real inline script
 * against stored states and checks it lands where the app's own rules (`resolveAppearance`) do.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveAppearance, type HouseholdAppearance } from '@homewick/shared';

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.resolve(here, '../../../web/index.html'), 'utf8');
const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';

type Store = Record<string, string>;

/** Runs the inline script with this localStorage and system dark setting; returns the attributes it set. */
function storage(store: Store) {
  return {
    get length() {
      return Object.keys(store).length;
    },
    key: (i: number) => Object.keys(store)[i] ?? null,
    getItem: (k: string) => (k in store ? store[k]! : null),
    setItem: (k: string, v: string) => void (store[k] = String(v)),
    removeItem: (k: string) => void delete store[k],
  };
}

function prepaint(store: Store, systemDark = false, session: Store = {}): { palette?: string; theme?: string } {
  const attrs: Record<string, string> = {};
  const window = { matchMedia: (q: string) => ({ matches: q.includes('dark') && systemDark }) };
  const document = { documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) } };
  new Function('localStorage', 'sessionStorage', 'window', 'document', script)(storage(store), storage(session), window, document);
  return { palette: attrs['data-palette'], theme: attrs['data-theme'] };
}

/** What theme.ts would show for a signed-in member on this device (device, then member, then household). */
function app(device: { palette?: string | null; scheme?: string | null }, member: HouseholdAppearance | { palette: null; scheme: null } | null, household: HouseholdAppearance | null, systemDark = false) {
  const r = resolveAppearance([device as never, member, household], { palette: 'woodland', scheme: 'system' });
  return { palette: r.palette, theme: r.scheme === 'system' ? (systemDark ? 'dark' : 'light') : r.scheme };
}

describe('the pre-paint script in index.html', () => {
  it('is there', () => {
    expect(script).toContain('homewick-appearance');
    expect(script).toContain('homewick-palette');
    expect(script).toContain('homewick-theme');
  });

  it('a brand-new device with nothing stored starts on Woodland, following the system', () => {
    expect(prepaint({})).toEqual({ palette: 'woodland', theme: 'light' });
    expect(prepaint({}, true)).toEqual({ palette: 'woodland', theme: 'dark' });
  });

  it('a device that used the app before palettes (sign-in status cached, no appearance) starts on Classic', () => {
    const store = { 'homewick-auth-status': JSON.stringify({ setupComplete: true, householdName: 'The Robinsons' }) };
    expect(prepaint(store)).toEqual({ palette: 'classic', theme: 'light' });
  });

  it('keeps the old device-level theme choice ("homewick-theme" = dark) after the upgrade', () => {
    const store = { 'homewick-theme': 'dark', 'homewick-auth-status': JSON.stringify({ setupComplete: true }) };
    expect(prepaint(store)).toEqual({ palette: 'classic', theme: 'dark' });
    // "auto", which older versions stored, means "no choice": follow the system.
    expect(prepaint({ ...store, 'homewick-theme': 'auto' }, true)).toEqual({ palette: 'classic', theme: 'dark' });
  });

  it('matches the app for every mix of device, member and household choices', () => {
    const households: HouseholdAppearance[] = [
      { palette: 'woodland', scheme: 'system' },
      { palette: 'classic', scheme: 'dark' },
      { palette: 'slate', scheme: 'light' },
    ];
    const members = [null, { palette: null, scheme: null }, { palette: 'lavender', scheme: null }, { palette: null, scheme: 'dark' }, { palette: 'coastal', scheme: 'light' }] as const;
    const devices = [{}, { palette: 'terracotta' }, { scheme: 'light' }, { palette: 'classic', scheme: 'dark' }, { palette: 'nonsense', scheme: 'auto' }];
    let n = 0;
    for (const household of households)
      for (const member of members)
        for (const device of devices)
          for (const dark of [false, true]) {
            const expected = app(device, member as never, household, dark);
            // The cache theme.ts writes: what it resolved for the account, plus the levels it used.
            const fromAccount = resolveAppearance([member as never, household]);
            const store: Store = { 'homewick-appearance': JSON.stringify({ ...fromAccount, levels: { member, household } }) };
            if ('palette' in device) store['homewick-palette'] = String(device.palette);
            if ('scheme' in device) store['homewick-theme'] = String(device.scheme);
            expect(prepaint(store, dark), JSON.stringify({ household, member, device, dark })).toEqual(expected);
            n++;
          }
    expect(n).toBe(150);
  });

  it('a wall display ignores the device keys and starts in its own look', () => {
    const store = {
      'homewick-appearance': JSON.stringify({ palette: 'terracotta', scheme: 'dark', display: true }),
      'homewick-palette': 'lavender',
      'homewick-theme': 'light',
    };
    expect(prepaint(store)).toEqual({ palette: 'terracotta', theme: 'dark' });
  });

  it('renames keys saved before 0.8.7 once, keeping their values, and uses them straight away', () => {
    const store: Store = { 'hearth-theme': 'dark', 'hearth-palette': 'coastal', 'hearth-auth-status': JSON.stringify({ setupComplete: true }), 'hearth.location.granted': '1', 'unrelated': 'x' };
    const session: Store = { 'hearth-pair-code': 'ABCD' };
    expect(prepaint(store, false, session)).toEqual({ palette: 'coastal', theme: 'dark' });
    expect(store).toEqual({ 'homewick-theme': 'dark', 'homewick-palette': 'coastal', 'homewick-auth-status': JSON.stringify({ setupComplete: true }), 'homewick.location.granted': '1', 'unrelated': 'x' });
    expect(session).toEqual({ 'homewick-pair-code': 'ABCD' });
    // A newer value already saved under the new name is never overwritten by an old one.
    const both: Store = { 'hearth-theme': 'light', 'homewick-theme': 'dark' };
    expect(prepaint(both, false)).toMatchObject({ theme: 'dark' });
    expect(both).toEqual({ 'homewick-theme': 'dark' });
  });

  it('a damaged cache never throws: the stylesheet default (Woodland) shows until the app starts', () => {
    expect(prepaint({ 'homewick-appearance': '{not json' })).toEqual({});
    expect(prepaint({ 'homewick-appearance': JSON.stringify({ palette: 'neon', scheme: 'sideways' }) })).toEqual({ palette: 'woodland', theme: 'light' });
  });
});
