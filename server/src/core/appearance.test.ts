/**
 * Palettes and appearance: the contrast of every palette, the order choices are resolved in, the
 * upgrade rule (existing households keep Classic, new ones start on Woodland), and who may change what.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONTRAST_RULES,
  PALETTE_IDS,
  PALETTE_TOKENS,
  PALETTES,
  contrastProblems,
  contrastRatio,
  paletteCss,
  resolveAppearance,
  type AuthStatus,
  type DisplayInfo,
  type DisplayLink,
  type HouseholdSettings,
  type MemberPrefs,
} from '@homewick/shared';
import { buildApp } from '../app.js';
import { createTestApp, TEST_PIN, cookieFrom, type TestApp } from '../test/helpers.js';
import { displayCookie } from '../test/scenario-kit.js';
import { cleanDisplayConfig, DEFAULT_DISPLAY_CONFIG } from './devices.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const KIT = {
  woodland: { primary: '#123D30', background: '#F5F1E8', text: '#21372D', muted: '#526459', accent: '#B5D47A' },
  coastal: { primary: '#244E70', background: '#EEF5F7', text: '#203A4B', muted: '#4C6270', accent: '#86C8CF' },
  terracotta: { primary: '#873F30', background: '#FBF1E9', text: '#462E28', muted: '#70574D', accent: '#E6BA83' },
  lavender: { primary: '#594674', background: '#F5F0FA', text: '#382C4A', muted: '#665873', accent: '#C9B7E6' },
  slate: { primary: '#34465A', background: '#F0F3F6', text: '#293746', muted: '#53616E', accent: '#A7BBCB' },
} as const;

/* ───────────────────────────── Palettes ───────────────────────────── */

describe('palettes', () => {
  it('has six palettes, each with every token as a 6-digit hex colour, light and dark', () => {
    expect(PALETTE_IDS).toEqual(['woodland', 'coastal', 'terracotta', 'lavender', 'slate', 'classic']);
    for (const id of PALETTE_IDS) {
      for (const scheme of ['light', 'dark'] as const) {
        for (const t of PALETTE_TOKENS) expect(PALETTES[id][scheme][t], `${id} ${scheme} ${t}`).toMatch(/^#[0-9A-F]{6}$/);
      }
    }
  });

  it.each(PALETTE_IDS.flatMap((id) => (['light', 'dark'] as const).map((scheme) => [id, scheme] as const)))('%s %s passes every contrast rule (WCAG AA)', (id, scheme) => {
    expect(contrastProblems(id, scheme, PALETTES[id][scheme])).toEqual([]);
  });

  it('checks the pairs the brief asks for', () => {
    const has = (fg: string, bg: string, min: number) => CONTRAST_RULES.some(([f, bgs, m]) => f === fg && bgs.includes(bg as never) && m >= min);
    expect(has('text', 'bg', 4.5)).toBe(true);
    expect(has('text-2', 'bg', 4.5)).toBe(true);
    expect(has('text-3', 'surface', 4.5)).toBe(true);
    expect(has('text-on-accent', 'accent', 4.5)).toBe(true);
    expect(has('focus', 'surface', 3)).toBe(true);
    expect(has('border-strong', 'surface', 3)).toBe(true);
    for (const s of ['success', 'warning', 'danger', 'info']) expect(has(s, 'surface', 4.5)).toBe(true);
  });

  it('takes the five Homewick light palettes from the brand kit', () => {
    for (const [id, k] of Object.entries(KIT) as [keyof typeof KIT, (typeof KIT)[keyof typeof KIT]][]) {
      const light = PALETTES[id].light;
      expect(light.accent).toBe(k.primary);
      expect(light.bg).toBe(k.background);
      expect(light.text).toBe(k.text);
      expect(light['text-2']).toBe(k.muted);
      expect(light['accent-2']).toBe(k.accent);
    }
  });

  it('keeps Classic recognisably the original Homewick palette', () => {
    const c = PALETTES.classic;
    expect([c.light.bg, c.light.surface, c.light.text, c.light['text-2']]).toEqual(['#F6F1E9', '#FFFDF9', '#1E2430', '#5B6170']);
    expect([c.dark.bg, c.dark.surface, c.dark.text, c.dark.accent]).toEqual(['#14161B', '#1D2027', '#F2EDE4', '#F0703C']);
    // The old light accent failed white button text (3.85:1); the new one is the old hover orange.
    expect(contrastRatio('#FFFAF4', '#D9542B')).toBeLessThan(4.5);
    expect(c.light.accent).toBe('#C2441F');
  });

  it('dark variants are dark and keep their hue family', () => {
    for (const id of PALETTE_IDS) {
      expect(contrastRatio(PALETTES[id].dark.bg, '#000000'), id).toBeLessThan(1.3);
      expect(contrastRatio(PALETTES[id].dark.text, PALETTES[id].dark.bg), id).toBeGreaterThan(12);
    }
  });

  it('web/src/styles/palettes.css is generated from palettes.ts and up to date (npm run palettes -w web)', () => {
    expect(fs.readFileSync(path.join(repo, 'web/src/styles/palettes.css'), 'utf8')).toBe(paletteCss());
  });

  it('no other stylesheet defines palette colour tokens', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.css') && e.name !== 'palettes.css') {
          const css = fs.readFileSync(p, 'utf8');
          for (const t of PALETTE_TOKENS) if (new RegExp(`(^|[;{\\s])--${t}\\s*:`, 'm').test(css)) offenders.push(`${path.relative(repo, p)} sets --${t}`);
        }
      }
    };
    walk(path.join(repo, 'web/src'));
    expect(offenders).toEqual([]);
  });
});

/* ───────────────────────────── Resolution order ───────────────────────────── */

describe('resolveAppearance', () => {
  const household = { palette: 'slate', scheme: 'light' } as const;
  it('device beats member beats household beats the install default, per attribute', () => {
    expect(resolveAppearance([{ palette: 'coastal', scheme: null }, { palette: 'lavender', scheme: 'dark' }, household])).toEqual({ palette: 'coastal', scheme: 'dark' });
    expect(resolveAppearance([{ palette: null, scheme: null }, { palette: 'lavender', scheme: null }, household])).toEqual({ palette: 'lavender', scheme: 'light' });
    expect(resolveAppearance([null, null, household])).toEqual(household);
    expect(resolveAppearance([null, null, null])).toEqual({ palette: 'woodland', scheme: 'system' });
  });
  it('skips values it does not know (a newer version, a typo)', () => {
    expect(resolveAppearance([{ palette: 'neon' as never, scheme: 'auto' as never }, household])).toEqual(household);
  });
});

/* ───────────────────────────── Upgrade rule ───────────────────────────── */

describe('household default on upgrade', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  const fresh = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-appearance-'));
    dirs.push(d);
    return { dbFile: path.join(d, 'hearth.db'), dataDir: d, disableJobs: true, webDist: path.join(d, 'no-web') };
  };
  const setup = (app: Awaited<ReturnType<typeof buildApp>>) =>
    app.inject({ method: 'POST', url: '/api/auth/setup', payload: { householdName: 'The Test Family', member: { name: 'Sam', pin: TEST_PIN } } });

  it('a new installation starts on Woodland, before and after setup', async () => {
    const config = fresh();
    const app = await buildApp(config);
    expect((await app.inject({ method: 'GET', url: '/api/auth/status' })).json<AuthStatus>().appearance).toEqual({ palette: 'woodland', scheme: 'system' });
    const res = await setup(app);
    expect(res.statusCode).toBe(200);
    const settings = (await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: cookieFrom(res) } })).json<HouseholdSettings>();
    expect(settings.appearance).toEqual({ palette: 'woodland', scheme: 'system' });
    // A device the household has not approved is not told the household's choice.
    expect((await app.inject({ method: 'GET', url: '/api/auth/status' })).json<AuthStatus>().appearance).toBeUndefined();
    await app.close();
    // Restarting changes nothing.
    const again = await buildApp(config);
    expect((await again.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie: cookieFrom(res) } })).json<AuthStatus>().appearance?.palette).toBe('woodland');
    await again.close();
  });

  it('a household that existed before palettes keeps Classic, and an admin can still change it', async () => {
    const config = fresh();
    const app = await buildApp(config);
    const res = await setup(app);
    const cookie = cookieFrom(res);
    // Turn the clock back: the household as an older version left it (no appearance, migration not run).
    const row = app.db.prepare("SELECT value FROM settings WHERE key = 'household'").get() as { value: string };
    const old = JSON.parse(row.value) as Record<string, unknown>;
    delete old.appearance;
    app.db.prepare("UPDATE settings SET value = ? WHERE key = 'household'").run(JSON.stringify(old));
    app.db.prepare("DELETE FROM _migrations WHERE id = 'core-settings-002-appearance'").run();
    await app.close();

    const upgraded = await buildApp(config);
    const status = (await upgraded.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie } })).json<AuthStatus>();
    expect(status.appearance).toEqual({ palette: 'classic', scheme: 'system' });
    const settings = (await upgraded.inject({ method: 'GET', url: '/api/settings', headers: { cookie } })).json<HouseholdSettings>();
    expect(settings.appearance?.palette).toBe('classic');
    expect(settings.householdName).toBe('The Test Family');
    const patched = await upgraded.inject({ method: 'PATCH', url: '/api/settings', headers: { cookie }, payload: { appearance: { palette: 'woodland' } } });
    expect(patched.json<HouseholdSettings>().appearance).toEqual({ palette: 'woodland', scheme: 'system' });
    await upgraded.close();
  });

  it('an existing household with no saved settings row at all also keeps Classic', async () => {
    const config = fresh();
    const app = await buildApp(config);
    const cookie = cookieFrom(await setup(app));
    app.db.prepare("DELETE FROM settings WHERE key = 'household'").run();
    app.db.prepare("DELETE FROM _migrations WHERE id = 'core-settings-002-appearance'").run();
    await app.close();
    const upgraded = await buildApp(config);
    expect((await upgraded.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie } })).json<AuthStatus>().appearance?.palette).toBe('classic');
    await upgraded.close();
  });
});

/* ───────────────────────────── Who may change what ───────────────────────────── */

describe('appearance permissions', () => {
  let t: TestApp;
  afterEach(async () => t?.close());

  const as = (cookie: string, method: 'GET' | 'PUT' | 'PATCH', url: string, payload?: object) => t.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

  it('each member sets their own look; unknown values are cleaned to "follow the household"', async () => {
    t = await createTestApp();
    const kid = await t.addMember({ name: 'Robin', role: 'child' });
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });

    const start = (await as(kid.cookie, 'GET', '/api/me/prefs')).json<MemberPrefs>();
    expect(start.appearance).toEqual({ palette: null, scheme: null });

    const set = await as(kid.cookie, 'PUT', '/api/me/prefs', { appearance: { palette: 'lavender', scheme: 'dark' } });
    expect(set.statusCode).toBe(200);
    expect(set.json<MemberPrefs>().appearance).toEqual({ palette: 'lavender', scheme: 'dark' });
    // Partial change keeps the other half; other prefs untouched.
    const partial = (await as(kid.cookie, 'PUT', '/api/me/prefs', { appearance: { scheme: 'light' } })).json<MemberPrefs>();
    expect(partial.appearance).toEqual({ palette: 'lavender', scheme: 'light' });
    expect(partial.favourites).toEqual(['lists', 'chores']);
    // Someone else's choice is their own.
    expect((await as(adult.cookie, 'GET', '/api/me/prefs')).json<MemberPrefs>().appearance).toEqual({ palette: null, scheme: null });

    const unknown = (await as(kid.cookie, 'PUT', '/api/me/prefs', { appearance: { palette: 'neon', scheme: 'sepia' } })).json<MemberPrefs>();
    expect(unknown.appearance).toEqual({ palette: null, scheme: null });
    const cleared = await as(kid.cookie, 'PUT', '/api/me/prefs', { appearance: { palette: null, scheme: null } });
    expect(cleared.json<MemberPrefs>().appearance).toEqual({ palette: null, scheme: null });
    expect((await as(kid.cookie, 'PUT', '/api/me/prefs', { appearance: { colour: 'red' } })).statusCode).toBe(400);
  });

  it('only admins set the household default, and bad values are refused', async () => {
    t = await createTestApp();
    const kid = await t.addMember({ name: 'Robin', role: 'child' });
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    expect((await as(kid.cookie, 'PATCH', '/api/settings', { appearance: { palette: 'slate' } })).statusCode).toBe(403);
    expect((await as(adult.cookie, 'PATCH', '/api/settings', { appearance: { palette: 'slate' } })).statusCode).toBe(403);

    const ok = await t.api<HouseholdSettings>('PATCH', '/api/settings', { appearance: { palette: 'terracotta', scheme: 'dark' } });
    expect(ok.status).toBe(200);
    expect(ok.body.appearance).toEqual({ palette: 'terracotta', scheme: 'dark' });
    expect((await t.api('PATCH', '/api/settings', { appearance: { palette: 'neon' } })).status).toBe(400);
    expect((await t.api('PATCH', '/api/settings', { appearance: { scheme: 'auto' } })).status).toBe(400);
    expect((await t.api('PATCH', '/api/settings', { appearance: 'dark' })).status).toBe(400);
    // Everyone (and the sign-in screen) can read it.
    expect((await as(kid.cookie, 'GET', '/api/settings')).json<HouseholdSettings>().appearance).toEqual({ palette: 'terracotta', scheme: 'dark' });
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie: t.deviceCookie } })).json<AuthStatus>().appearance).toEqual({ palette: 'terracotta', scheme: 'dark' });
  });

  it('wall displays have their own look, set by admins only, and never a member’s', async () => {
    t = await createTestApp();
    const adult = await t.addMember({ name: 'Jo', role: 'adult' });
    await t.api('PATCH', '/api/settings', { appearance: { palette: 'coastal' } });
    await as(t.cookie, 'PUT', '/api/me/prefs', { appearance: { palette: 'lavender' } });
    const display = await displayCookie(t, 'Kitchen');
    const link = (await t.api<DisplayLink[]>('GET', '/api/auth/display-links')).body.find((l) => l.name === 'Kitchen')!;

    // Nothing chosen: the household palette, the household's display theme.
    let info = (await as(display, 'GET', '/api/auth/display')).json<DisplayInfo>();
    expect([info.palette, info.theme]).toEqual(['coastal', 'auto']);

    // The household's display default, then the display's own choice.
    await t.api('PATCH', '/api/settings', { display: { palette: 'slate', theme: 'dark' } });
    info = (await as(display, 'GET', '/api/auth/display')).json<DisplayInfo>();
    expect([info.palette, info.theme]).toEqual(['slate', 'dark']);
    expect((await as(adult.cookie, 'PATCH', `/api/auth/display-links/${link.id}`, { config: { palette: 'terracotta' } })).statusCode).toBe(403);
    const own = await t.api<DisplayLink>('PATCH', `/api/auth/display-links/${link.id}`, { config: { palette: 'terracotta', theme: 'light' } });
    expect(own.status).toBe(200);
    expect(own.body.config).toMatchObject({ palette: 'terracotta', theme: 'light', allowTicks: true });
    info = (await as(display, 'GET', '/api/auth/display')).json<DisplayInfo>();
    expect([info.palette, info.theme]).toEqual(['terracotta', 'light']);
    // The display's settings carry its resolved look, so the display reads one place.
    const seen = (await as(display, 'GET', '/api/settings')).json<HouseholdSettings>();
    expect([seen.display.palette, seen.display.theme]).toEqual(['terracotta', 'light']);
    // A display has no personal look.
    expect((await as(display, 'PUT', '/api/me/prefs', { appearance: { palette: 'woodland' } })).statusCode).toBe(403);
    expect((await as(display, 'PATCH', '/api/settings', { display: { palette: 'woodland' } })).statusCode).toBe(403);
    // Unknown values follow the household again rather than failing.
    const back = await t.api<DisplayLink>('PATCH', `/api/auth/display-links/${link.id}`, { config: { palette: 'neon', theme: null } });
    expect([back.body.config?.palette, back.body.config?.theme]).toEqual([null, null]);
    expect((await t.api('PATCH', '/api/settings', { display: { palette: 'neon' } })).status).toBe(400);
  });

  it('cleanDisplayConfig keeps, clears and ignores palette and theme', () => {
    expect(cleanDisplayConfig({})).toEqual(DEFAULT_DISPLAY_CONFIG);
    const base = cleanDisplayConfig({ palette: 'slate', theme: 'dark' });
    expect([base.palette, base.theme]).toEqual(['slate', 'dark']);
    expect(cleanDisplayConfig({ allowTicks: false }, base)).toMatchObject({ palette: 'slate', theme: 'dark', allowTicks: false });
    expect(cleanDisplayConfig({ palette: null }, base)).toMatchObject({ palette: null, theme: 'dark' });
    expect(cleanDisplayConfig({ palette: 'neon', theme: 'auto' }, base)).toMatchObject({ palette: null, theme: 'auto' });
    // A display stored by an older version has neither key.
    expect(cleanDisplayConfig({ panels: null, allowTicks: true }, { ...DEFAULT_DISPLAY_CONFIG, palette: undefined as never, theme: undefined as never })).toMatchObject({ palette: null, theme: null });
  });
});
